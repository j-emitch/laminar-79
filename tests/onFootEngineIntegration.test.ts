import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { region } from '../src/campaign/expedition';
import { ChorusFlight } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { getSecretsForWorld } from '../src/sim/discoveryAtlas';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { getParkourCourseByWorld } from '../src/sim/parkourRunnerbot';
import {
  createSkillSequenceState,
  MIN_TRANSFER_CHAIN_WINDOW_SEC,
  preserveChainForTransfer,
  recordExternalSequence,
  stepSkillSequences,
  UNIFIED_CHAIN_WINDOW_SEC,
  type SkillSequenceInput,
} from '../src/sim/skillSequences';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createSimForWorld(world: FlightWorld, expedition = false): FluidSimEngine {
  const sim = new FluidSimEngine(1979);
  const enc = expedition ? region(world) : ENCOUNTERS.find((e) => e.id === world)!;
  sim.initWorld({
    ...enc,
    encounterId: world,
    expedition,
    spawns: [
      {
        id: 'player',
        name: 'SOL-79',
        isPlayer: true,
        tier: 'chronos_dart',
        upgrades: { ...createDefaultDossier().upgrades },
        pos: { x: 0, y: 120, z: 0 },
        vel: { x: 0, y: 0, z: -48 },
        autoTrim: true,
      },
    ],
  });
  return sim;
}

function baseSkillInput(overrides: Partial<SkillSequenceInput> = {}): SkillSequenceInput {
  return {
    dt: FIXED_DT,
    simTime: 0,
    airspeed: 60,
    agl: 20,
    overWater: false,
    bankRad: 0,
    yawCmd: 0,
    rollCmd: 0,
    pitchCmd: 0,
    gLoad: 1,
    isStalled: false,
    decohered: false,
    glocActive: false,
    whipTriggeredThisTick: false,
    inShear: false,
    nearArchOrGap: false,
    threadId: '',
    inPeriapsisSlingshot: false,
    inWaterfallMist: false,
    inThermalPlume: false,
    karmanFraction: 0.2,
    reentryHeatFactor: 0,
    verticalSpeed: 0,
    signature: 0,
    ...overrides,
  };
}

describe('Hill Climb II On-Foot & Space Dynamics Engine Integration', () => {
  it('extends unified x1..x5 skillSequences with parkour and transfer labels and >= 6.0s window', () => {
    expect(UNIFIED_CHAIN_WINDOW_SEC).toBeGreaterThanOrEqual(6.0);
    expect(MIN_TRANSFER_CHAIN_WINDOW_SEC).toBeGreaterThanOrEqual(6.0);

    const state = createSkillSequenceState();
    stepSkillSequences(state, baseSkillInput({ simTime: 1, speedVaultThisTick: true }));
    expect(state.lastSequence).toBe('SPEED VAULT');
    expect(state.chainRank).toBe(1);
    expect(state.chainTimer).toBeGreaterThanOrEqual(6.0);

    stepSkillSequences(state, baseSkillInput({ simTime: 1.5, wallKickThisTick: true }));
    expect(state.lastSequence).toBe('WALL-KICK CHAIN');
    expect(state.chainRank).toBe(2);
    expect(state.chainTimer).toBeGreaterThanOrEqual(6.0);

    stepSkillSequences(state, baseSkillInput({ simTime: 2.0, momentumRollThisTick: true }));
    expect(state.lastSequence).toBe('MOMENTUM ROLL');
    expect(state.chainRank).toBe(3);
    expect(state.chainTimer).toBeGreaterThanOrEqual(6.0);

    stepSkillSequences(state, baseSkillInput({ simTime: 2.5, kineticTransferThisTick: true }));
    expect(state.lastSequence).toBe('KINETIC TRANSFER');
    expect(state.chainRank).toBe(4);
    expect(state.chainTimer).toBeGreaterThanOrEqual(6.0);

    // Decay down to 2s and confirm preserveChainForTransfer restores floor >= 6.0s
    for (let i = 0; i < 110; i++) {
      stepSkillSequences(state, baseSkillInput({ dt: 0.05, simTime: 2.5 + (i + 1) * 0.05 }));
    }
    expect(state.chainTimer).toBeLessThan(6.0);
    expect(state.chainRank).toBe(4);
    preserveChainForTransfer(state, 6.0);
    expect(state.chainRank).toBe(4);
    expect(state.chainTimer).toBeGreaterThanOrEqual(6.0);
    expect(state.triggeredThisTick).toBe(false);

    // Cap stays at x5
    recordExternalSequence(state, 'SPEED VAULT', 'CLEAN');
    recordExternalSequence(state, 'WALL-KICK CHAIN', 'PERFECT');
    expect(state.chainRank).toBe(5);
  });

  it('hot-dismounts aircraft -> on_foot (>= 85% momentum & unified chain), steps parkour/scanner/secret, exits to speeder, and hot-boards aircraft', () => {
    const sim = createSimForWorld('calibration', false);
    const player = sim.getPlayer()!;
    const rawKeys = createEmptyRawKeys();

    // Seed an active aircraft chain and crisp forward speed before hot-dismount
    const preSeq = sim.getSkillSequenceState(player.id)!;
    recordExternalSequence(preSeq, 'WHIP-CARVE SNAP', 'PERFECT');
    sim.restoreSkillSequenceState(player.id, preSeq);
    player.vel = { x: 4, y: 0, z: -36 };
    const aircraftSpeed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    const preRank = sim.getSkillSequenceState(player.id)!.chainRank;
    expect(preRank).toBe(1);

    // Hot-dismount from moving aircraft into on-foot mode
    const course = sim.getParkourCourse();
    expect(course).not.toBeNull();
    expect(course?.id).toBe(getParkourCourseByWorld('calibration')?.id);
    sim.deployOnFoot({
      pos: { x: course!.startPos.x, y: course!.startPos.y, z: course!.startPos.z },
      yaw: course!.startYaw,
    });

    expect(sim.getVehicleMode()).toBe('on_foot');
    const ofs0 = sim.getOnFootState();
    const dismountSpeed = Math.hypot(ofs0.vel.x, ofs0.vel.y, ofs0.vel.z);
    expect(dismountSpeed / aircraftSpeed).toBeGreaterThanOrEqual(0.85);
    expect(dismountSpeed / aircraftSpeed).toBeLessThanOrEqual(1.0);

    const seqAfterDismount = sim.getSkillSequenceState(player.id)!;
    expect(seqAfterDismount.chainRank).toBeGreaterThanOrEqual(preRank);
    expect(seqAfterDismount.chainRank).toBeGreaterThanOrEqual(2);
    expect(seqAfterDismount.chainTimer).toBeGreaterThanOrEqual(6.0);
    expect(seqAfterDismount.lastSequence).toBe('KINETIC TRANSFER');

    // Toggle camera/comfort setters & step 120 Hz on-foot + parkour simulation
    sim.setFirstPersonOnFoot(true);
    sim.setComfortRoll(true);
    sim.setOnFootInput({ forward: true, sprint: true, scanner: true, lookYawDelta: 0.05 });
    for (let i = 0; i < 30; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
    }
    const ofs1 = sim.getOnFootState();
    expect(ofs1.firstPerson).toBe(true);
    expect(ofs1.comfortRoll).toBe(true);
    expect(Number.isFinite(ofs1.pos.x)).toBe(true);
    expect(Number.isFinite(ofs1.pos.y)).toBe(true);
    expect(Number.isFinite(ofs1.pos.z)).toBe(true);
    expect(ofs1.activeTool).toBe('scanner');

    const visor = sim.getLocomotionVisorTelemetry();
    expect(visor.mode).toBe('on_foot');
    expect(visor.cameraMode).toBe('first_person');
    expect(visor.firstPerson).toBe(true);
    expect(visor.comfortRoll).toBe(true);
    expect(visor.chainRank).toBeGreaterThanOrEqual(2);
    expect(visor.chainTimer).toBeGreaterThanOrEqual(5.5);
    expect(visor.scannerRangeM).toBeLessThanOrEqual(650);

    // Move near an on_foot secret (or fallback secret in scanner radius) and test scanner + claim
    const worldSecrets = getSecretsForWorld(sim.getActiveWorldId());
    expect(worldSecrets.length).toBeGreaterThanOrEqual(2);
    const onFootSecret = worldSecrets.find((s) => s.claimMode === 'on_foot') ?? worldSecrets[0];

    sim.deployOnFoot({
      pos: {
        x: onFootSecret.pos.x + Math.min(180, onFootSecret.scannerRadiusM * 0.4),
        y: onFootSecret.pos.y,
        z: onFootSecret.pos.z,
      },
      yaw: 0,
      vel: { x: 0, y: 0, z: -12 },
      initialInput: { scanner: true },
    });
    sim.step({ player: rawKeys }, FIXED_DT);

    const scan = sim.getScannerOutput();
    expect(scan.active).toBe(true);
    expect(scan.signalStrength).toBeGreaterThan(0);
    expect(scan.bearingCone).not.toBe('NONE');
    // Anti-spoiler contract: no distance/id/name/coord properties on scanner output
    expect('distance' in scan).toBe(false);
    expect('id' in scan).toBe(false);
    expect('name' in scan).toBe(false);

    if (onFootSecret.claimMode === 'on_foot') {
      sim.deployOnFoot({
        pos: { x: onFootSecret.pos.x, y: onFootSecret.pos.y, z: onFootSecret.pos.z },
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
      });
      sim.step({ player: rawKeys }, FIXED_DT);
      expect(sim.getDiscoveredSecrets().has(onFootSecret.id)).toBe(true);
    }

    // setDiscoveredSecrets round-trip
    sim.setDiscoveredSecrets(['custom_secret_id']);
    expect(sim.getDiscoveredSecrets().has('custom_secret_id')).toBe(true);
    expect(sim.getDiscoveredSecrets().size).toBe(1);

    // Hot-swap on_foot -> hoverboard preserving >= 85% speed and chainTimer >= 6.0s
    sim.deployOnFoot({
      pos: { x: 0, y: sim.terrain.heightAt(0, 0) + 0.2, z: 0 },
      yaw: 0,
      vel: { x: 0, y: 0, z: -20 },
    });
    const preExitSpeed = Math.hypot(
      sim.getOnFootState().vel.x,
      sim.getOnFootState().vel.y,
      sim.getOnFootState().vel.z
    );
    sim.exitOnFootToSpeeder('hoverboard');
    expect(sim.getVehicleMode()).toBe('hoverboard');
    const hb = sim.getHoverboardState();
    const hbSpeed = Math.hypot(hb.vel.x, hb.vel.y, hb.vel.z);
    expect(hbSpeed / preExitSpeed).toBeGreaterThanOrEqual(0.85);
    expect(sim.getSkillSequenceState(player.id)!.chainTimer).toBeGreaterThanOrEqual(6.0);

    // Stepping speeder preserves transferred >= 6.0s chainTimer (never shrinks it back to 4.5s)
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getSkillSequenceState(player.id)!.chainTimer).toBeGreaterThanOrEqual(5.9);

    // Hot-board hoverboard -> aircraft retaining >= 85% momentum and chainRank + chainTimer >= 6.0s
    const hbSpeedBeforeBoard = Math.hypot(hb.vel.x, hb.vel.y, hb.vel.z);
    const rankBeforeBoard = sim.getSkillSequenceState(player.id)!.chainRank;
    sim.hotBoardAircraft();
    expect(sim.getVehicleMode()).toBe('aircraft');
    const boardedSpeed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    expect(boardedSpeed / hbSpeedBeforeBoard).toBeGreaterThanOrEqual(0.85);
    const seqAfterBoard = sim.getSkillSequenceState(player.id)!;
    expect(seqAfterBoard.chainRank).toBeGreaterThanOrEqual(rankBeforeBoard);
    expect(seqAfterBoard.chainTimer).toBeGreaterThanOrEqual(6.0);
  });

  it('does not fabricate a phantom kinetic transfer on stationary dismount with zero chain', () => {
    const sim = createSimForWorld('calibration', false);
    const player = sim.getPlayer()!;
    player.vel = { x: 0, y: 0, z: 0 };
    sim.deployOnFoot({
      pos: { x: 0, y: sim.terrain.heightAt(0, 0), z: 0 },
      vel: { x: 0, y: 0, z: 0 },
    });
    expect(sim.getSkillSequenceState(player.id)!.chainRank).toBe(0);
    expect(sim.getSkillSequenceState(player.id)!.chainTimer).toBe(0);
  });

  it('loads matching parkour courses across all 8 FlightWorlds', () => {
    for (const world of FLIGHT_WORLDS) {
      const sim = createSimForWorld(world, false);
      expect(sim.getActiveWorldId()).toBe(world);
      expect(sim.getParkourCourse()?.id).toBe(getParkourCourseByWorld(world)?.id);
      expect(sim.getWorldInteractables().worldId).toBe(world);
    }
  });

  it('gates Mach-1 assist, reentry forces, boom, and VHF plasma blackout strictly off under flight.chorus and at low subsonic altitudes', () => {
    // 1. Chorus mode: strictly gated off even at high altitude, supersonic speed, and high reentry heat
    const chorusSim = createSimForWorld('calibration', true);
    const chorusPlayer = chorusSim.getPlayer()!;
    flightOf(chorusPlayer).chorus = new ChorusFlight('rescue', 'calibration');
    flightOf(chorusPlayer).reentryHeat = 0.85;
    chorusPlayer.pos = { x: 0, y: chorusSim.atmoProfile.karmanAltitudeM * 0.82, z: 0 };
    chorusPlayer.vel = { x: 0, y: -65, z: -420 };

    const rawKeys = createEmptyRawKeys();
    rawKeys.boost = true;
    chorusSim.step({ player: rawKeys }, FIXED_DT);

    const chorusTelem = chorusSim.getSpaceDynamicsTelemetry();
    expect(chorusTelem.gatedByChorus).toBe(true);
    expect(chorusTelem.highAltAssist.active).toBe(false);
    expect(chorusTelem.reentryForces.dragSurgeAccel).toBe(0);
    expect(chorusTelem.vhfBlackout.blackoutActive).toBe(false);
    expect(chorusTelem.vhfBlackout.signalStrength).toBe(1);
    expect(chorusTelem.sonicBoomCrossedThisTick).toBe(false);
    expect(chorusTelem.machBoomActive).toBe(false);

    // 2. Solo expedition at low subsonic altitude: Mach assist & reentry forces stay inactive
    const lowSim = createSimForWorld('calibration', true);
    const lowPlayer = lowSim.getPlayer()!;
    lowPlayer.pos = { x: 0, y: 120, z: 0 };
    lowPlayer.vel = { x: 0, y: 0, z: -60 };
    lowSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    const lowTelem = lowSim.getSpaceDynamicsTelemetry();
    expect(lowTelem.gatedByChorus).toBe(false);
    expect(lowTelem.highAltAssist.active).toBe(false);
    expect(lowTelem.reentryForces.dragSurgeAccel).toBe(0);
    expect(lowTelem.vhfBlackout.blackoutActive).toBe(false);

    // 3. Solo expedition high altitude + supersonic speed: Mach assist, boom detector & Max-Q engage
    const highSim = createSimForWorld('calibration', true);
    const highPlayer = highSim.getPlayer()!;
    highPlayer.pos = { x: 0, y: highSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    highPlayer.vel = { x: 0, y: -50, z: -420 };
    const highKeys = createEmptyRawKeys();
    highKeys.boost = true;
    highSim.step({ player: highKeys }, FIXED_DT);
    const highTelem = highSim.getSpaceDynamicsTelemetry();
    expect(highTelem.gatedByChorus).toBe(false);
    expect(highTelem.highAltAssist.active).toBe(true);
    expect(highTelem.sonicBoomCrossedThisTick).toBe(true);
    expect(highTelem.machBoomActive).toBe(true);
    expect(highTelem.maxQ.normalizedLoad).toBeGreaterThan(0);
  });

  it('defaults comfortRoll to true, treats analog moveZ=+1 as forward, and exits parkour cleanly after sprinting', () => {
    const sim = createSimForWorld('calibration', false);
    const ofsInit = sim.getOnFootState();
    expect(ofsInit.comfortRoll).toBe(true);
    expect(sim.getLocomotionVisorTelemetry().comfortRoll).toBe(true);

    const rawKeys = createEmptyRawKeys();
    const x0 = 0;
    const z0 = 0;
    const y0 = sim.terrain.heightAt(x0, z0);
    sim.deployOnFoot({ pos: { x: x0, y: y0, z: z0 }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
    expect(sim.getOnFootState().comfortRoll).toBe(true);

    // Analog moveZ=+1 with yaw=0 moves forward (-Z)
    sim.setOnFootInput({ moveZ: 1, moveX: 0, forward: false, back: false, sprint: true });
    for (let i = 0; i < 60; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
    }
    expect(sim.getOnFootState().pos.z).toBeLessThan(z0 - 1.0);

    // Stop moving; parkour must not stay hijacked on stale lastVerb
    sim.setOnFootInput({ moveZ: 0, moveX: 0, forward: false, back: false, sprint: false });
    for (let i = 0; i < 180; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
    }
    expect(sim.getOnFootState().parkourVerb).toBe('none');
  });

  it('cycles all 4 tools, stops KeyE from misfiring scanner/grapple, repairs harmony, and ungrounds low-angle grapple pull', () => {
    const sim = createSimForWorld('free_flight', false);
    const player = sim.getPlayer()!;
    const rawKeys = createEmptyRawKeys();
    const repairBeacon = sim
      .getWorldInteractables()
      .items.find((it) => it.id === 'gaia_field_repair_beacon')!;
    expect(repairBeacon).toBeDefined();

    // Place pilot at repair beacon with damaged craft
    player.harmony = 42;
    sim.deployOnFoot({
      pos: { x: repairBeacon.pos.x, y: repairBeacon.pos.y, z: repairBeacon.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });

    // Cycle through all 4 tools: none -> scanner -> rangefinder -> grapple -> repair -> none
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      sim.setOnFootInput({ toolCycleDelta: 1 });
      sim.step({ player: rawKeys }, FIXED_DT);
      seen.push(sim.getJourneymanToolOutput().activeTool);
    }
    expect(seen).toEqual(['scanner', 'rangefinder', 'grapple', 'repair', 'none']);

    // KeyE while holding scanner must not misfire scanner pulse
    sim.setOnFootInput({ toolSelect: 'scanner', interact: false, scanner: false });
    sim.step({ player: rawKeys }, FIXED_DT);
    expect(sim.getJourneymanToolOutput().activeTool).toBe('scanner');
    sim.setOnFootInput({ interact: true, scanner: false });
    sim.step({ player: rawKeys }, FIXED_DT);
    expect(sim.getJourneymanToolOutput().scannerTriggeredThisTick).toBe(false);
    expect(sim.getJourneymanToolState().scannerPhase).toBe('idle');

    // toolCancel stows active tool cleanly
    sim.setOnFootInput({ interact: false, toolCancel: true });
    sim.step({ player: rawKeys }, FIXED_DT);
    expect(sim.getJourneymanToolOutput().activeTool).toBe('none');
    sim.setOnFootInput({ toolCancel: false });

    // Repair tool completes gaia_field_repair_beacon and heals craft harmony to 100
    sim.setOnFootInput({ toolSelect: 'repair', interact: true });
    for (let i = 0; i < 420 && !repairBeacon.completed && player.harmony < 100; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      if (repairBeacon.completed) break;
    }
    expect(player.harmony).toBe(100);
    expect(sim.getLastInteractableEvent()?.id).toBe('gaia_field_repair_beacon');
    expect(sim.consumeInteractableEvents().some((e) => e.id === 'gaia_field_repair_beacon')).toBe(true);

    // Direct repair tool on parked damaged craft also raises harmony via repairDelta * 100
    const farSim = createSimForWorld('calibration', false);
    const farPlayer = farSim.getPlayer()!;
    farPlayer.harmony = 55;
    const fy = farSim.terrain.heightAt(0, 0);
    farSim.deployOnFoot({ pos: { x: 0, y: fy, z: 0 }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
    farSim.setOnFootInput({ toolSelect: 'repair', interact: true });
    for (let i = 0; i < 60; i++) {
      farSim.step({ player: rawKeys }, FIXED_DT);
    }
    expect(farPlayer.harmony).toBeGreaterThan(55);
    expect(farPlayer.harmony).toBeLessThanOrEqual(100);

    // Low-angle uphill grapple ungrounds pilot cleanly (placed on dry ground at sahara solar relay)
    const grapSim = createSimForWorld('grand_harmonic', false);
    const anchor = grapSim.getWorldInteractables().grappleAnchors[0];
    expect(anchor).toBeDefined();
    const gx = anchor.pos.x;
    const gz = anchor.pos.z + 20;
    const gy = grapSim.terrain.heightAt(gx, gz);
    anchor.anchorPos.x = gx;
    anchor.anchorPos.y = gy + 2.8;
    anchor.anchorPos.z = gz - 20;
    anchor.pos.x = gx;
    anchor.pos.y = grapSim.terrain.heightAt(gx, gz - 20);
    anchor.pos.z = gz - 20;
    anchor.grappleRangeM = 54;
    grapSim.deployOnFoot({
      pos: { x: gx, y: gy, z: gz },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    expect(grapSim.getOnFootState().grounded).toBe(true);
    grapSim.setOnFootInput({ grapple: true });
    let sawPullUngrounded = false;
    for (let i = 0; i < 90; i++) {
      grapSim.step({ player: rawKeys }, FIXED_DT);
      const tOut = grapSim.getJourneymanToolOutput();
      if (tOut.grapplePhase === 'pulling' && tOut.grappleAccel.y > 2) {
        expect(grapSim.getOnFootState().grounded).toBe(false);
        sawPullUngrounded = true;
        break;
      }
    }
    expect(sawPullUngrounded).toBe(true);
  });

  it('ticks cooldowns across all interactables, applies oasis/shelter/wipe/bell events, and ruptures Borealis thin ice', () => {
    const rawKeys = createEmptyRawKeys();

    // Sahara oasis_well cools heatLoad and non-nearest interactable cooldown/progress decay
    const sahara = createSimForWorld('grand_harmonic', false);
    const oasis = sahara.getWorldInteractables().items.find((it) => it.id === 'sahara_mirage_oasis_well')!;
    const nonNearest = sahara.getWorldInteractables().items.filter((it) => it.id !== 'sahara_mirage_oasis_well');
    const relayCooldown = nonNearest[0];
    const relayProgress = nonNearest[1];
    relayCooldown.cooldownSec = 2.0;
    relayProgress.cooldownSec = 0;
    relayProgress.progress = 0.5;
    sahara.deployOnFoot({
      pos: { x: oasis.pos.x, y: oasis.pos.y, z: oasis.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    (sahara.getOnFootState() as { heatLoad: number }).heatLoad = 0.9;
    sahara.setOnFootInput({ interact: true });
    for (let i = 0; i < 180; i++) {
      sahara.step({ player: rawKeys }, FIXED_DT);
      if (sahara.getLastInteractableEvent()?.id === 'sahara_mirage_oasis_well') break;
    }
    expect(sahara.getOnFootState().heatLoad).toBeLessThan(0.9);
    expect(relayCooldown.cooldownSec).toBeLessThan(2.0);
    expect(relayProgress.progress).toBeLessThan(0.5);

    // Visor wipe & tidal bell flags emitted
    const calypso = createSimForWorld('velvet_shear', false);
    const wiper = calypso.getWorldInteractables().items.find((it) => it.id === 'calypso_visor_wipe_station')!;
    calypso.deployOnFoot({ pos: { x: wiper.pos.x, y: wiper.pos.y, z: wiper.pos.z }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
    calypso.setOnFootInput({ interact: true });
    for (let i = 0; i < 120; i++) {
      calypso.step({ player: rawKeys }, FIXED_DT);
      if (calypso.getLastInteractableEvent()?.visorWipe) break;
    }
    expect(calypso.getLastInteractableEvent()?.visorWipe).toBe(true);

    const pelagia = createSimForWorld('twin_mirrors', false);
    const bell = pelagia.getWorldInteractables().items.find((it) => it.id === 'pelagia_tidal_bell')!;
    pelagia.deployOnFoot({ pos: { x: bell.pos.x, y: bell.pos.y, z: bell.pos.z }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
    pelagia.setOnFootInput({ interact: true });
    for (let i = 0; i < 120; i++) {
      pelagia.step({ player: rawKeys }, FIXED_DT);
      if (pelagia.getLastInteractableEvent()?.tidalBell) break;
    }
    expect(pelagia.getLastInteractableEvent()?.tidalBell).toBe(true);

    // Borealis thin-ice rupture exposes active patch, drops pilot, spikes frostLoad & dips stamina
    const borealis = createSimForWorld('borealis_fjord', false);
    const ice = borealis.getWorldInteractables().thinIcePatches[0];
    expect(ice).toBeDefined();
    borealis.deployOnFoot({
      pos: { x: ice.pos.x, y: ice.pos.y, z: ice.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    borealis.setOnFootInput({ sprint: true });
    const preFrost = borealis.getOnFootState().frostLoad;
    const preStam = borealis.getOnFootState().stamina;
    let rupturedEv = false;
    for (let i = 0; i < 240; i++) {
      borealis.step({ player: rawKeys }, FIXED_DT);
      const activePatch = borealis.getActiveThinIcePatch();
      if (activePatch && activePatch.fractureState === 'ruptured') {
        rupturedEv = true;
        break;
      }
    }
    expect(rupturedEv).toBe(true);
    expect(borealis.getOnFootState().grounded).toBe(false);
    expect(borealis.getOnFootState().frostLoad).toBeGreaterThan(preFrost);
    expect(borealis.getOnFootState().stamina).toBeLessThan(preStam);
    expect(borealis.getLastInteractableEvent()?.thinIceRuptured).toBe(true);
    expect(borealis.getLocomotionVisorTelemetry()).toHaveProperty('worldAuroraFactor');
    expect((borealis.getLocomotionVisorTelemetry() as { worldAuroraFactor?: number }).worldAuroraFactor).toBeGreaterThan(0.5);
  });

  it('preserves hoverboard/windsurf pose during boarding hotBoardAircraft, honors override, and clamps airborne aircraft dismount', () => {
    // 1. Hoverboard -> boarding -> hotBoardAircraft() must NOT copy stale onFootState (0,0,0)
    const sim = createSimForWorld('twin_mirrors', false);
    const player = sim.getPlayer()!;
    sim.deploySpeeder('hoverboard', { x: 420, y: 60, z: -310 }, 0.7);
    const hb = sim.getHoverboardState();
    hb.vel = { x: 12, y: 0, z: -18 };
    sim.setVehicleMode('boarding');
    sim.hotBoardAircraft();
    expect(sim.getVehicleMode()).toBe('aircraft');
    expect(player.pos.x).toBeCloseTo(420, 1);
    expect(player.pos.z).toBeCloseTo(-310, 1);
    expect(Math.hypot(player.vel.x, player.vel.z)).toBeGreaterThan(15);

    // 2. Windsurf -> boarding -> hotBoardAircraft() preserves windsurf pose
    sim.deploySpeeder('windsurf', { x: -250, y: 50, z: 180 }, 1.1);
    const ws = sim.getWindsurfState();
    ws.vel = { x: -8, y: 0, z: -14 };
    sim.setVehicleMode('boarding');
    sim.hotBoardAircraft();
    expect(player.pos.x).toBeCloseTo(-250, 1);
    expect(player.pos.z).toBeCloseTo(180, 1);

    // 3. Explicit override wins
    sim.setVehicleMode('boarding');
    sim.hotBoardAircraft({ pos: { x: 111, y: 140, z: -222 }, vel: { x: 0, y: 0, z: -30 }, yaw: 0.4 });
    expect(player.pos.x).toBeCloseTo(111, 1);
    expect(player.pos.z).toBeCloseTo(-222, 1);
    expect(Math.hypot(player.vel.x, player.vel.z)).toBeGreaterThanOrEqual(27);

    // 4. Airborne aircraft dismount without explicit input.vel clamps horiz speed <= 14 m/s
    player.pos = { x: 0, y: sim.terrain.heightAt(0, 0) + 120, z: 0 };
    player.vel = { x: 30, y: -2, z: -60 };
    sim.deployOnFoot();
    const hSpeed = Math.hypot(sim.getOnFootState().vel.x, sim.getOnFootState().vel.z);
    expect(hSpeed).toBeLessThanOrEqual(14.0001);
  });

  it('claims all surface-reachable Tier-3 secrets across all 5 claim modes and emits discovery/wrongModeHint events', () => {
    const rawKeys = createEmptyRawKeys();
    const claimedIds: string[] = [];
    const claimedModes = new Set<string>();
    const buriedIds: string[] = [];
    let checkedWrongModeHints = 0;

    for (const world of FLIGHT_WORLDS) {
      const secrets = getSecretsForWorld(world);
      for (const secret of secrets) {
        const sim = createSimForWorld(world, false);
        // Verify wrongModeHint when approaching a non-on_foot secret within radius on foot
        if (secret.claimMode === 'low_pass' || secret.claimMode === 'hoverboard') {
          sim.deployOnFoot({
            pos: { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z },
            yaw: 0,
            vel: { x: 0, y: 0, z: 0 },
          });
          sim.step({ player: rawKeys }, FIXED_DT);
          const ofsPos = sim.getOnFootState().pos;
          const postDist = Math.hypot(
            ofsPos.x - secret.pos.x,
            ofsPos.y - secret.pos.y,
            ofsPos.z - secret.pos.z
          );
          if (postDist <= secret.claimRadiusM) {
            expect(sim.getWrongModeHint()).toBe(secret.claimMode);
            checkedWrongModeHints += 1;
          }
          expect(sim.getDiscoveredSecrets().has(secret.id)).toBe(false);
        }

        if (secret.claimMode === 'low_pass') {
          const p = sim.getPlayer()!;
          sim.setVehicleMode('aircraft');
          p.pos = { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z };
          p.vel = { x: 0, y: 0, z: -45 };
          sim.step({ player: rawKeys }, FIXED_DT);
        } else if (secret.claimMode === 'hoverboard') {
          sim.deploySpeeder('hoverboard', { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z }, 0);
          sim.getHoverboardState().pos.y = secret.pos.y;
          sim.step({ player: rawKeys }, FIXED_DT);
        } else if (secret.claimMode === 'submerged') {
          sim.deployOnFoot({
            pos: { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z },
            yaw: 0,
            vel: { x: 0, y: 0, z: 0 },
          });
          const ofs = sim.getOnFootState() as { swimming: boolean; waterDepth: number; pos: { y: number } };
          ofs.pos.y = secret.pos.y;
          ofs.swimming = true;
          ofs.waterDepth = 4.0;
          sim.step({ player: rawKeys }, FIXED_DT);
        } else if (secret.claimMode === 'parkour') {
          const p = sim.getPlayer()!;
          const seq = sim.getSkillSequenceState(p.id)!;
          recordExternalSequence(seq, 'SPEED VAULT', 'CLEAN');
          sim.restoreSkillSequenceState(p.id, seq);
          sim.deployOnFoot({
            pos: { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z },
            yaw: 0,
            vel: { x: 0, y: 0, z: 0 },
          });
          sim.step({ player: rawKeys }, FIXED_DT);
        } else {
          sim.deployOnFoot({
            pos: { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z },
            yaw: 0,
            vel: { x: 0, y: 0, z: 0 },
          });
          sim.step({ player: rawKeys }, FIXED_DT);
        }

        if (sim.getDiscoveredSecrets().has(secret.id)) {
          claimedIds.push(secret.id);
          claimedModes.add(secret.claimMode);
          expect(sim.getLastDiscoveryEvent()?.secretId).toBe(secret.id);
          expect(sim.consumeDiscoveryEvents().map((e) => e.secretId)).toContain(secret.id);
        } else {
          const gH = sim.terrain.heightAt(secret.pos.x, secret.pos.z);
          if (gH - secret.pos.y > secret.claimRadiusM - 2) {
            buriedIds.push(secret.id);
          }
        }
      }
    }

    expect(checkedWrongModeHints).toBeGreaterThanOrEqual(3);
    expect(claimedModes).toEqual(new Set(['on_foot', 'submerged', 'parkour', 'hoverboard', 'low_pass']));
    expect(claimedIds.length + buriedIds.length).toBe(16);
    // Known underground discoveryAtlas.ts Tier-3 coords flagged for Wave B unburying:
    expect(buriedIds).toEqual(['calypso_tepui_sanctum', 'borealis_midnight_lighthouse']);
  });

  it('enforces expedition gating, per-world maxQDynamicPressurePa, Chorus boom/cloudPunch resets, heatDelta folding, and waveDragScale cd relief', () => {
    const rawKeys = createEmptyRawKeys();

    // 1. Non-expedition supersonic aircraft must keep D8 telemetry zeroed
    const trialSim = createSimForWorld('calibration', false);
    const trialPlayer = trialSim.getPlayer()!;
    trialPlayer.pos = { x: 0, y: trialSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    trialPlayer.vel = { x: 0, y: -50, z: -420 };
    trialSim.step({ player: { ...rawKeys, boost: true } }, FIXED_DT);
    const trialTelem = trialSim.getSpaceDynamicsTelemetry();
    expect(trialTelem.gatedByChorus).toBe(false);
    expect(trialTelem.machBoomActive).toBe(false);
    expect(trialTelem.sonicBoomCrossedThisTick).toBe(false);
    expect(trialTelem.boomCount).toBe(0);
    expect(trialTelem.maxQ.normalizedLoad).toBe(0);
    expect(trialTelem.cloudPunch.whiteoutBloom).toBe(0);

    // 2. Solo boom followed by Chorus switch clears boomCount & cloudPunch envelopes
    const chorusSwitchSim = createSimForWorld('calibration', true);
    const cp = chorusSwitchSim.getPlayer()!;
    cp.pos = { x: 0, y: chorusSwitchSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    cp.vel = { x: 0, y: -50, z: -420 };
    chorusSwitchSim.step({ player: { ...rawKeys, boost: true } }, FIXED_DT);
    expect(chorusSwitchSim.getSpaceDynamicsTelemetry().boomCount).toBeGreaterThan(0);
    const soloCd = cp.aero.cd;
    expect(chorusSwitchSim.getSpaceDynamicsTelemetry().highAltAssist.waveDragScale).toBeLessThan(1);
    expect(soloCd).toBeGreaterThan(0);

    flightOf(cp).chorus = new ChorusFlight('rescue', 'calibration');
    chorusSwitchSim.step({ player: rawKeys }, FIXED_DT);
    const cTelem = chorusSwitchSim.getSpaceDynamicsTelemetry();
    expect(cTelem.gatedByChorus).toBe(true);
    expect(cTelem.boomCount).toBe(0);
    expect(cTelem.cloudPunch.whiteoutBloom).toBe(0);
    expect(cTelem.cloudPunch.canopyMoistureBurst).toBe(0);
    expect(cTelem.cloudPunch.breakoutImpulse).toBe(0);

    // 3. maxQ.normalizedLoad scales with per-world atmoProfile.maxQDynamicPressurePa
    const pelagia = createSimForWorld('twin_mirrors', true);
    const vulcan = createSimForWorld('vulcan_caldera', true);
    pelagia.getPlayer()!.pos = { x: 0, y: 200, z: 0 };
    pelagia.getPlayer()!.vel = { x: 0, y: 0, z: -120 };
    vulcan.getPlayer()!.pos = { x: 0, y: 200, z: 0 };
    vulcan.getPlayer()!.vel = { x: 0, y: 0, z: -120 };
    pelagia.step({ player: rawKeys }, FIXED_DT);
    vulcan.step({ player: rawKeys }, FIXED_DT);
    if (pelagia.atmoProfile.maxQDynamicPressurePa !== vulcan.atmoProfile.maxQDynamicPressurePa) {
      expect(pelagia.getSpaceDynamicsTelemetry().maxQ.normalizedLoad).not.toBeCloseTo(
        vulcan.getSpaceDynamicsTelemetry().maxQ.normalizedLoad,
        4
      );
    }

    // 4. Steep reentry folds heatDelta into reentryHeatFactor driving VHF blackout
    const reentrySim = createSimForWorld('calibration', true);
    const rp = reentrySim.getPlayer()!;
    flightOf(rp).reentryHeat = 0.25;
    rp.pos = { x: 0, y: reentrySim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    rp.vel = { x: 0, y: -60, z: -320 };
    reentrySim.step({ player: rawKeys }, FIXED_DT);
    expect(reentrySim.getSpaceDynamicsTelemetry().reentryForces.heatDelta).toBeGreaterThan(0);
    expect(rp.aero.reentryHeatFactor).toBeGreaterThan(0.25);
  });

  it('keeps engine.ts and skillSequences.ts free of three imports (simPurity sanity)', () => {
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'engine.ts'), 'utf8');
    const seqSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'skillSequences.ts'), 'utf8');
    expect(engineSrc).not.toMatch(/from\s+['"]three(\/[^'"]*)?['"]/);
    expect(seqSrc).not.toMatch(/from\s+['"]three(\/[^'"]*)?['"]/);
  });
});
