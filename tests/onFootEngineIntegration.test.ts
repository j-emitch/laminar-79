import { sampleDockSurface } from '../src/sim/surface/shoreDocksData';
import { getGroundRampsForBiome } from '../src/sim/surface/groundRampsData';
import { sampleRenderedInnerGridHeight, sampleSurfaceMaterial } from '../src/sim/surface/surfacePhysicsData';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { region } from '../src/campaign/expedition';
import { ChorusFlight } from '../src/sim/chorus';
import { RouteGuide } from '../src/hud/routeGuide';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { getSecretsForWorld } from '../src/sim/discoveryAtlas';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { qClone, qFromAxisAngle, qMul } from '../src/sim/math';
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
import { CRAFT_SPECS } from '../src/sim/craftSpecs';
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
  it('ducks beneath the Borealis floe and keeps swimming while pressing up against it', () => {
    const sim = createSimForWorld('borealis_fjord', true);
    const raw = createEmptyRawKeys();
    const slab = sim.getParkourPhysicsPieces().find(p => p.id === 'bf_berg_2')!.obb;
    sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
    sim.deployOnFoot({
      pos: { x: -41, y: 19.1, z: -147.8 }, yaw: 0, vel: { x: 0, y: 0, z: 0 },
      preserveParkedCraftPos: true,
    });
    const pilot = sim.getOnFootState();
    let low = Infinity;
    for (let i = 0; i < 480; i++) {
      const before = pilot.pos.y;
      sim.setOnFootInput({
        forward: true, sprint: true, jump: i > 300, crouchOrSlide: i > 200 && i < 280,
      });
      sim.step({ player: raw }, FIXED_DT);
      expect(Math.abs(pilot.pos.y - before)).toBeLessThan(0.04);
      if (pilot.pos.z < -150) {
        expect(pilot.swimming).toBe(true);
        expect(pilot.pos.y + 1.55).toBeLessThanOrEqual(slab.cy - slab.hy + 1e-6);
        low = Math.min(low, pilot.pos.y);
      }
    }
    expect(pilot.pos.z).toBeLessThan(-161);
    expect(low).toBeLessThan(pilot.pos.y - 0.4);
  });

  it('carries a sprint across the sandbar into a scored spring launch at different slide timings', () => {
    for (const slideAt of [2.75, 3.2]) {
      const sim = createSimForWorld('twin_mirrors', true);
      const course = sim.getParkourCourse()!;
      const raw = createEmptyRawKeys();
      sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
      sim.deployOnFoot({
        pos: { ...course.startPos }, yaw: course.startYaw, vel: { x: 0, y: 0, z: 0 },
        preserveParkedCraftPos: true,
      });
      const pilotId = sim.getPlayer()!.id;
      const moves = new Set<string>();
      for (let tick = 0; tick < 6 / FIXED_DT; tick++) {
        sim.setOnFootInput({ forward: true, sprint: true, crouchOrSlide: tick * FIXED_DT >= slideAt });
        sim.step({ player: raw }, FIXED_DT);
        const move = sim.getSkillSequenceState(pilotId)?.lastSequence;
        if (move) moves.add(move);
      }
      const pilot = sim.getOnFootState();
      expect([...moves]).toEqual(['HYDRO SKIP', 'SPRING LAUNCH']);
      expect(sim.getSkillSequenceState(pilotId)?.chainRank).toBe(2);
      expect(course.startPos.z - pilot.pos.z).toBeGreaterThan(45);
      expect(pilot.vel.y).toBeGreaterThan(0);
      expect(-pilot.vel.z).toBeGreaterThan(9);
    }
  });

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

    // Move near an inner-mid secret (Sortie mode excludes requiresCrownPad outer frontier secrets)
    const worldSecrets = getSecretsForWorld(sim.getActiveWorldId());
    expect(worldSecrets.length).toBeGreaterThanOrEqual(2);
    const onFootSecret =
      worldSecrets.find((s) => s.claimMode === 'on_foot' && !s.requiresCrownPad) ??
      worldSecrets.find((s) => !s.requiresCrownPad) ??
      worldSecrets[0];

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

    // Borealis thin-ice stays walkable ice during warning/cracking, then plunges on exact rupture tick
    const borealis = createSimForWorld('borealis_fjord', false);
    const ice = borealis.getWorldInteractables().thinIcePatches[0];
    expect(ice).toBeDefined();
    borealis.deployOnFoot({
      pos: { x: ice.pos.x, y: ice.pos.y, z: ice.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    expect(borealis.getOnFootState().grounded).toBe(true);
    expect(borealis.getOnFootState().surfaceKind).toBe('ice');
    expect(borealis.getOnFootState().swimming).toBe(false);
    borealis.setOnFootInput({ sprint: true });
    const preFrost = borealis.getOnFootState().frostLoad;
    const preStam = borealis.getOnFootState().stamina;
    let sawWalkableIceWarning = false;
    let sawWalkableIceCracking = false;
    let rupturedEv = false;
    for (let i = 0; i < 240; i++) {
      borealis.step({ player: rawKeys }, FIXED_DT);
      const activePatch = borealis.getActiveThinIcePatch();
      const ofsIce = borealis.getOnFootState();
      if (activePatch && activePatch.fractureState === 'warning') {
        expect(ofsIce.grounded).toBe(true);
        expect(ofsIce.swimming).toBe(false);
        expect(ofsIce.surfaceKind).toBe('ice');
        sawWalkableIceWarning = true;
      } else if (activePatch && activePatch.fractureState === 'cracking') {
        expect(ofsIce.grounded).toBe(true);
        expect(ofsIce.swimming).toBe(false);
        expect(ofsIce.surfaceKind).toBe('ice');
        sawWalkableIceCracking = true;
      } else if (activePatch && activePatch.fractureState === 'ruptured') {
        rupturedEv = true;
        break;
      }
    }
    expect(sawWalkableIceWarning).toBe(true);
    expect(sawWalkableIceCracking).toBe(true);
    expect(rupturedEv).toBe(true);
    expect(borealis.getOnFootState().grounded).toBe(false);
    expect(borealis.getOnFootState().swimming).toBe(true);
    expect(borealis.getOnFootState().pos.y).toBeLessThan(ice.waterHeight - 0.5);
    expect(borealis.getOnFootState().surfaceKind).toBe('water');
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
        const sim = createSimForWorld(world, true);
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
            const expectedHint = secret.altClaimModes?.length
              ? [secret.claimMode, ...secret.altClaimModes].join(' / ')
              : secret.claimMode;
            expect(sim.getWrongModeHint()).toBe(expectedHint);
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
          const coursePieces = sim.getParkourCourse()?.pieces ?? [];
          const approachPieces = sim.getSecretApproachPieces();
          expect(approachPieces.length).toBeGreaterThanOrEqual(3);
          const courseIds = new Set(coursePieces.map((p) => p.id));
          for (const pc of approachPieces) {
            expect(courseIds.has(pc.id)).toBe(false);
            expect(Math.hypot(pc.obb.cx - secret.pos.x, pc.obb.cz - secret.pos.z)).toBeLessThanOrEqual(30);
          }
          const rail = approachPieces.find((p) => p.kind === 'vault_rail')!;
          expect(rail).toBeDefined();
          const distToSecret = Math.hypot(rail.obb.cx - secret.pos.x, rail.obb.cz - secret.pos.z);
          expect(distToSecret).toBeLessThanOrEqual(secret.claimRadiusM);
          const startX = rail.x + Math.sin(rail.yaw) * 1.4;
          const startZ = rail.z + Math.cos(rail.yaw) * 1.4;
          const startY = sim.terrain.heightAt(startX, startZ);
          sim.deployOnFoot({
            pos: { x: startX, y: startY, z: startZ },
            yaw: rail.yaw,
            vel: { x: -Math.sin(rail.yaw) * 7.5, y: 0, z: -Math.cos(rail.yaw) * 7.5 },
            preserveParkedCraftPos: true,
            initialInput: { forward: true, sprint: true, jump: true },
          });
          let sawVaultVerb = false;
          for (let tick = 0; tick < 60; tick++) {
            sim.step({ player: rawKeys }, FIXED_DT);
            const verb = sim.getOnFootState().parkourVerb;
            if (verb === 'speed_vault' || verb === 'kong_vault') {
              sawVaultVerb = true;
            }
            if (sawVaultVerb && sim.getDiscoveredSecrets().has(secret.id)) {
              break;
            }
          }
          expect(sawVaultVerb).toBe(true);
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
    expect(buriedIds).toEqual([]);
    expect(claimedIds).toHaveLength(16);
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

  it('syncs dock height, stride cadence and touchdown on the elevated start deck', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);
    const course = sim.getParkourCourse()!;
    const deck = course.pieces.find((p) => p.id === 'cal_deck_start')!;
    expect(deck).toBeDefined();

    // Deploy directly onto cal_deck_start (above tarn water)
    sim.deployOnFoot({
      pos: { x: deck.x, y: deck.deckY, z: deck.z + 8 },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
      preserveParkedCraftPos: true,
    });
    sim.setOnFootInput({ forward: false, sprint: false, jump: false });
    sim.step({ player: rawKeys }, FIXED_DT);
    const idleOfs = sim.getOnFootState();
    expect(idleOfs.grounded).toBe(true);
    expect(idleOfs.surfaceKind).toBe('dock');
    expect(idleOfs.waterDepth).toBe(0);
    expect(Math.abs(idleOfs.pos.y - idleOfs.groundHeight)).toBeLessThan(0.05);
    expect(idleOfs.wading).toBe(false);
    expect(idleOfs.swimming).toBe(false);

    // Sprint 1s (120 ticks) along cal_deck_start (avoiding vault rail at z=56)
    sim.deployOnFoot({
      pos: { x: deck.x, y: deck.deckY, z: deck.z + 10 },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    sim.setOnFootInput({ forward: true, sprint: true, jump: false });
    let maxWalkPhase = 0;
    let previousPhase = sim.getOnFootState().walkPhase;
    let advanced = 0;
    for (let i = 0; i < 120; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const phase = sim.getOnFootState().walkPhase;
      advanced += (phase - previousPhase + Math.PI * 2) % (Math.PI * 2);
      previousPhase = phase;
      if (sim.getOnFootState().walkPhase > maxWalkPhase) {
        maxWalkPhase = sim.getOnFootState().walkPhase;
      }
    }
    const sprintOfs = sim.getOnFootState();
    expect(sprintOfs.grounded).toBe(true);
    expect(sprintOfs.surfaceKind).toBe('dock');
    expect(sprintOfs.waterDepth).toBe(0);
    expect(Math.abs(sprintOfs.pos.y - sprintOfs.groundHeight)).toBeLessThan(0.05);
    // Phase wraps every two steps. Check the whole second, so a second
    // integrator ticking the same stride on deck cannot silently pass.
    expect(advanced / Math.PI).toBeGreaterThan(2.5);
    expect(advanced / Math.PI).toBeLessThan(3.6);
    expect(maxWalkPhase).toBeGreaterThan(4.0);

    // Jump and land back on elevated deck -> lastLandingSeq increments
    sim.deployOnFoot({
      pos: { x: deck.x, y: deck.deckY, z: deck.z + 4 },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    const seqBefore = sim.getOnFootState().lastLandingSeq ?? 0;
    sim.setOnFootInput({ jump: true });
    sim.step({ player: rawKeys }, FIXED_DT);
    sim.setOnFootInput({ jump: false });
    let landed = false;
    for (let i = 0; i < 180; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      if ((sim.getOnFootState().lastLandingSeq ?? 0) > seqBefore && sim.getOnFootState().grounded) {
        landed = true;
        break;
      }
    }
    expect(landed).toBe(true);
    expect(sim.getOnFootState().surfaceKind).toBe('dock');
  });

  it('populates live footContactL/R & footLockL/R on slopes, handTargetL/R & contactLockL/R during vault/vine, and headLookTarget', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);

    // 1. Find a genuine sloped dry terrain spot on Aurelia
    let slopeX = 0;
    let slopeZ = 0;
    let foundSlope = false;
    for (let x = -250; x <= 250 && !foundSlope; x += 25) {
      for (let z = -250; z <= 250 && !foundSlope; z += 25) {
        const w = sim.terrain.waterHeightAt(x, z);
        const h = sim.terrain.heightAt(x, z);
        if (w > h - 1.0) continue;
        const hx = sim.terrain.heightAt(x + 0.5, z) - sim.terrain.heightAt(x - 0.5, z);
        if (Math.abs(hx) > 0.08 && Math.abs(hx) < 0.45) {
          slopeX = x;
          slopeZ = z;
          foundSlope = true;
        }
      }
    }
    expect(foundSlope).toBe(true);
    const slopeY = sim.terrain.heightAt(slopeX, slopeZ);
    sim.deployOnFoot({ pos: { x: slopeX, y: slopeY, z: slopeZ }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
    sim.step({ player: rawKeys }, FIXED_DT);
    const ofsSlope = sim.getOnFootState();
    expect(ofsSlope.grounded).toBe(true);
    expect(ofsSlope.footLockL).toBeGreaterThan(0);
    expect(ofsSlope.footLockR).toBeGreaterThan(0);
    expect(Math.abs(ofsSlope.footContactL.y - ofsSlope.footContactR.y)).toBeGreaterThan(0.005);
    expect(Math.hypot(ofsSlope.headLookTarget.x, ofsSlope.headLookTarget.y, ofsSlope.headLookTarget.z)).toBeGreaterThan(1e-3);

    // 2. Live vault contactLock & handTarget on cal_vault_rail_1
    const course = sim.getParkourCourse()!;
    const rail = course.pieces.find((p) => p.kind === 'vault_rail')!;
    const deck = course.pieces.find((p) => p.id === 'cal_deck_start')!;
    expect(rail).toBeDefined();
    sim.deployOnFoot({
      pos: { x: rail.x, y: deck.deckY, z: rail.z + 2.0 },
      yaw: 0,
      vel: { x: 0, y: 0, z: -7.5 },
      initialInput: { forward: true, sprint: true, jump: true },
    });
    let sawVaultHandLock = false;
    for (let i = 0; i < 60; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const ofsV = sim.getOnFootState();
      if (ofsV.parkourVerb === 'speed_vault' || ofsV.parkourVerb === 'kong_vault') {
        expect(ofsV.contactLockL).toBeGreaterThan(0);
        expect(Number.isFinite(ofsV.handTargetL.x)).toBe(true);
        expect(Number.isFinite(ofsV.handTargetL.y)).toBe(true);
        expect(Number.isFinite(ofsV.handTargetL.z)).toBe(true);
        sawVaultHandLock = true;
        break;
      }
    }
    expect(sawVaultHandLock).toBe(true);

    // 3. Live vine_swing contactLock & handTarget on a world with a vine_anchor
    let sawVineHandLock = false;
    for (const w of FLIGHT_WORLDS) {
      const wSim = createSimForWorld(w, false);
      const vine = wSim.getParkourCourse()?.pieces.find((p) => p.kind === 'vine_anchor');
      if (!vine) continue;
      wSim.deployOnFoot({
        pos: { x: vine.x, y: vine.deckY - vine.ropeLength - 0.6, z: vine.z + 0.4 },
        yaw: 0,
        vel: { x: 0, y: 0, z: -5.0 },
        initialInput: { forward: true, jump: true },
      });
      for (let i = 0; i < 20; i++) {
        wSim.step({ player: rawKeys }, FIXED_DT);
        const ofsVine = wSim.getOnFootState();
        if (ofsVine.parkourVerb === 'vine_swing') {
          expect(ofsVine.contactLockL).toBeGreaterThan(0);
          expect(ofsVine.contactLockR).toBeGreaterThan(0);
          expect(ofsVine.vineAnchorId).toBe(vine.id);
          expect(Math.hypot(ofsVine.handTargetL.x - vine.x, ofsVine.handTargetL.y - vine.deckY, ofsVine.handTargetL.z - vine.z)).toBeLessThan(vine.ropeLength + 2.0);
          sawVineHandLock = true;
          break;
        }
      }
      if (sawVineHandLock) break;
    }
    expect(sawVineHandLock).toBe(true);
  });

  it('closes the flat-ground sprint_ramp loophole for parkour secrets and gates requiresCrownPad secrets in Sortie mode', () => {
    const rawKeys = createEmptyRawKeys();

    // 1. Flat-ground sprint_ramp > 60m from any parkour piece must NOT claim a 'parkour' secret;
    //    for secrets now paired with grounded mini-parkour approaches, verify pieces sit within 60m
    //    and remain strictly separate from timed courses.
    const aurelia = createSimForWorld('calibration', true);
    const parkourSecret = getSecretsForWorld('calibration').find((s) => s.claimMode === 'parkour')!;
    expect(parkourSecret).toBeDefined();
    const allPieces = [
      ...aurelia.getParkourCourse()!.pieces,
      ...aurelia.getSecretApproachPieces(),
    ];
    const minPieceDist = Math.min(
      ...allPieces.map((p) => Math.hypot(p.obb.cx - parkourSecret.pos.x, p.obb.cz - parkourSecret.pos.z))
    );
    if (minPieceDist > 60) {
      aurelia.deployOnFoot({
        pos: { x: parkourSecret.pos.x, y: parkourSecret.pos.y, z: parkourSecret.pos.z + 6 },
        yaw: 0,
        vel: { x: 0, y: 0, z: -6.0 },
        initialInput: { forward: true, sprint: true },
      });
      let sawSprintRamp = false;
      for (let i = 0; i < 60; i++) {
        aurelia.step({ player: rawKeys }, FIXED_DT);
        if (aurelia.getOnFootState().parkourVerb === 'sprint_ramp') sawSprintRamp = true;
      }
      expect(sawSprintRamp).toBe(true);
      expect(aurelia.getDiscoveredSecrets().has(parkourSecret.id)).toBe(false);
    } else {
      expect(aurelia.getSecretApproachPieces().length).toBeGreaterThanOrEqual(3);
      const courseDist = Math.min(
        ...aurelia
          .getParkourCourse()!
          .pieces.map((p) => Math.hypot(p.obb.cx - parkourSecret.pos.x, p.obb.cz - parkourSecret.pos.z))
      );
      expect(courseDist).toBeGreaterThan(60);
    }

    // 2. Sortie (expedition=false, terrain.extended=false) ignores requiresCrownPad secrets in scanner & claim; Expedition sees them
    const borealisCrown = getSecretsForWorld('borealis_fjord').find((s) => s.requiresCrownPad)!;
    expect(borealisCrown).toBeDefined();

    const sortie = createSimForWorld('borealis_fjord', false);
    expect(sortie.terrain.extended).toBe(false);
    sortie.deployOnFoot({
      pos: { x: borealisCrown.pos.x, y: sortie.terrain.heightAt(borealisCrown.pos.x, borealisCrown.pos.z), z: borealisCrown.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    sortie.step({ player: rawKeys }, FIXED_DT);
    expect(sortie.getScannerOutput().active).toBe(false);
    expect(sortie.getScannerOutput().signalStrength).toBe(0);
    expect(sortie.getDiscoveredSecrets().has(borealisCrown.id)).toBe(false);

    // Same check on aircraft scanner in Sortie
    sortie.setVehicleMode('aircraft');
    const sp = sortie.getPlayer()!;
    sp.pos = { x: borealisCrown.pos.x, y: borealisCrown.pos.y + 20, z: borealisCrown.pos.z };
    sp.vel = { x: 0, y: 0, z: -45 };
    sortie.step({ player: rawKeys }, FIXED_DT);
    expect(sortie.getScannerOutput().active).toBe(false);
    expect(sortie.getDiscoveredSecrets().has(borealisCrown.id)).toBe(false);

    // Expedition mode (terrain.extended=true) still detects the same crown-pad secret
    const expedition = createSimForWorld('borealis_fjord', true);
    expect(expedition.terrain.extended).toBe(true);
    expedition.deployOnFoot({
      pos: { x: borealisCrown.pos.x, y: expedition.terrain.heightAt(borealisCrown.pos.x, borealisCrown.pos.z), z: borealisCrown.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    expedition.step({ player: rawKeys }, FIXED_DT);
    expect(expedition.getScannerOutput().active).toBe(true);
    expect(expedition.getScannerOutput().signalStrength).toBeGreaterThan(0);
  });

  it('wires grounded mini-parkour approach pieces for all 4 parkour Tier-3 secrets strictly separate from timed courses', () => {
    const rawKeys = createEmptyRawKeys();
    const expected: readonly { world: FlightWorld; secretId: string }[] = [
      { world: 'calibration', secretId: 'aurelia_glacier_chime' },
      { world: 'roche_slingshot', secretId: 'orion_perigee_prism' },
      { world: 'velvet_shear', secretId: 'calypso_cenote_harp' },
      { world: 'borealis_fjord', secretId: 'borealis_frost_orrery' },
    ];

    for (const { world, secretId } of expected) {
      const sim = createSimForWorld(world, true);
      const secret = getSecretsForWorld(world).find((s) => s.id === secretId)!;
      expect(secret).toBeDefined();
      expect(secret.claimMode).toBe('parkour');

      const coursePieces = sim.getParkourCourse()?.pieces ?? [];
      const approachPieces = sim.getSecretApproachPieces();
      expect(approachPieces.length).toBeGreaterThanOrEqual(3);
      const courseIds = new Set(coursePieces.map((p) => p.id));
      for (const pc of approachPieces) {
        expect(courseIds.has(pc.id)).toBe(false);
        expect(Math.hypot(pc.obb.cx - secret.pos.x, pc.obb.cz - secret.pos.z)).toBeLessThanOrEqual(30);
        const gY = sim.terrain.heightAt(pc.x, pc.z);
        expect(pc.deckY).toBeGreaterThanOrEqual(gY - 0.1);
        expect(pc.foundationBottomY).toBeLessThanOrEqual(gY - 2.0);
        const wY = sim.terrain.waterHeightAt(pc.x, pc.z);
        expect(wY <= -500 || gY > wY).toBe(true);
      }

      // Standing on the approach ledge syncs support surface (never water / airborne)
      const ledge = approachPieces.find((p) => p.kind === 'ledge')!;
      expect(ledge).toBeDefined();
      sim.deployOnFoot({
        pos: { x: ledge.x, y: ledge.deckY, z: ledge.z },
        yaw: ledge.yaw,
        vel: { x: 0, y: 0, z: 0 },
      });
      sim.step({ player: rawKeys }, FIXED_DT);
      expect(sim.getOnFootState().grounded).toBe(true);
      expect(sim.getOnFootState().surfaceKind).not.toBe('water');
      expect(Math.abs(sim.getOnFootState().pos.y - ledge.deckY)).toBeLessThan(0.15);
    }

    // Worlds without 'parkour' secrets return empty approach lists
    for (const w of ['twin_mirrors', 'grand_harmonic', 'vulcan_caldera', 'free_flight'] as const) {
      const sim = createSimForWorld(w, true);
      expect(sim.getSecretApproachPieces()).toEqual([]);
    }
  });

  it('persists applyReentryTestState across subsequent sim.step() ticks, keeps seatG<=6 & zero G-LOC, and clears on initWorld', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', true);
    const pPre = sim.getPlayer()!;
    // Seed hostile pre-test trim, angular spin, and active G-LOC state to confirm reset.
    pPre.controls.trimPitch = 0.7;
    pPre.omega = { x: 1.5, y: 0.8, z: -2.0 };
    pPre.aero.glocActive = true;
    pPre.aero.blackoutFactor = 1.0;

    sim.applyReentryTestState({
      karmanFraction: 0.75,
      heatFactor: 0.88,
      machNumber: 5.5,
      vhfBlackout: true,
    });
    expect(pPre.controls.trimPitch).toBe(0);
    expect(pPre.omega.x).toBe(0);
    expect(pPre.aero.glocActive).toBe(false);
    expect(pPre.aero.blackoutFactor).toBe(0);
    expect(Math.hypot(pPre.vel.x, pPre.vel.y, pPre.vel.z)).toBeLessThanOrEqual(320.1);
    expect(pPre.vel.y).toBeLessThan(-10);

    for (let i = 0; i < 60; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const stepP = sim.getPlayer()!;
      expect(Math.abs(stepP.flight?.pilotG ?? stepP.aero.gLoad)).toBeLessThanOrEqual(6.0);
      expect(stepP.aero.glocActive).toBe(false);
      expect(stepP.aero.blackoutFactor).toBe(0);
    }
    const p = sim.getPlayer()!;
    const tel = sim.getSpaceDynamicsTelemetry();
    expect(tel.machNumber).toBeCloseTo(5.5, 2);
    expect(p.aero.machNumber).toBeCloseTo(5.5, 2);
    expect(p.aero.reentryHeatFactor).toBeCloseTo(0.88, 2);
    expect(p.aero.karmanFraction).toBeCloseTo(0.75, 2);
    expect(p.aero.entryCorridor).toBe('STEEP');
    expect(tel.vhfBlackout.blackoutActive).toBe(true);
    expect(tel.vhfBlackout.signalStrength).toBe(0);

    // OPTIMAL corridor preview stays gentle, unblacked-out, and within 1..5G
    sim.applyReentryTestState({
      karmanFraction: 0.72,
      heatFactor: 0.35,
      machNumber: 3.2,
      vhfBlackout: false,
      speedDir: { x: 0, y: -14 / 115, z: -1 },
    });
    for (let i = 0; i < 30; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
    }
    expect(sim.getPlayer()!.aero.entryCorridor).toBe('OPTIMAL');
    expect(Math.abs(sim.getPlayer()!.flight?.pilotG ?? sim.getPlayer()!.aero.gLoad)).toBeLessThanOrEqual(6.0);
    expect(sim.getPlayer()!.aero.glocActive).toBe(false);

    // Re-initializing world clears the test hook automatically
    const enc = region('calibration');
    sim.initWorld({
      ...enc,
      encounterId: 'calibration',
      expedition: true,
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
    sim.step({ player: rawKeys }, FIXED_DT);
    expect(sim.getSpaceDynamicsTelemetry().machNumber).toBeLessThan(1.0);
    expect(sim.getSpaceDynamicsTelemetry().vhfBlackout.blackoutActive).toBe(false);
    expect(sim.getPlayer()!.aero.reentryHeatFactor).toBeLessThan(0.1);
  });

  it('keeps airborne vaults over cal_vault_rail_1 on surfaceKind=dock with aglM<=1.5 and exposes widened findSupportingParkourPieceAt', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);
    const course = sim.getParkourCourse()!;
    const deck = course.pieces.find((p) => p.id === 'cal_deck_start')!;
    const rail = course.pieces.find((p) => p.id === 'cal_vault_rail_1')!;
    expect(deck).toBeDefined();
    expect(rail).toBeDefined();

    // Widened 0.85m vertical capture window and optional maxAboveM support lookup
    expect(sim.findSupportingParkourPieceAt(deck.x, deck.deckY - 0.72, deck.z + 8)?.id).toBe(deck.id);
    expect(sim.getSupportDeckTopY()).toBeCloseTo(deck.deckY, 3);
    expect(sim.findSupportingParkourPieceAt(deck.x, deck.deckY + 2.2, deck.z + 8)).toBeNull();
    expect(sim.findSupportingParkourPieceAt(deck.x, deck.deckY + 2.2, deck.z + 8, 3.0)?.id).toBe(deck.id);

    sim.deployOnFoot({
      pos: { x: rail.x, y: deck.deckY, z: rail.z + 2.0 },
      yaw: 0,
      vel: { x: 0, y: 0, z: -7.5 },
      preserveParkedCraftPos: true,
      initialInput: { forward: true, sprint: true, jump: true },
    });

    let sawAirborneVaultOverPier = false;
    for (let i = 0; i < 60; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const ofs = sim.getOnFootState();
      if (!ofs.grounded && (ofs.parkourVerb === 'speed_vault' || ofs.parkourVerb === 'kong_vault')) {
        sawAirborneVaultOverPier = true;
        const aglM = ofs.pos.y - ofs.groundHeight;
        expect(ofs.surfaceKind).toBe('dock');
        expect(ofs.waterDepth).toBe(0);
        expect(aglM).toBeGreaterThanOrEqual(-0.01);
        expect(aglM).toBeLessThanOrEqual(1.5);
      }
    }
    expect(sawAirborneVaultOverPier).toBe(true);
  });

  it('wires solo 6-DOF RCS orbitJets/jetFlow above 0.92*karman and unlocks SHALLOW skip-rebound vs Chorus 0', () => {
    // 1. Solo SHALLOW skip-rebound (heat in [0.10, 0.15) band AND >= 0.15) vs Chorus 0
    const soloSim = createSimForWorld('calibration', true);
    const sp = soloSim.getPlayer()!;
    flightOf(sp).reentryHeat = 0.12;
    sp.pos = { x: 0, y: soloSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    sp.vel = { x: 0, y: -4, z: -120 };
    const shallowPitch = Math.atan2(-4, 120);
    const shallowQ = qFromAxisAngle({ x: 1, y: 0, z: 0 }, shallowPitch);
    sp.quat = qClone(shallowQ);
    sp.prevQuat = qClone(shallowQ);
    soloSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(sp.aero.entryCorridor).toBe('SHALLOW');
    expect(soloSim.getSpaceDynamicsTelemetry().reentryForces.skipLiftAccel).toBeGreaterThan(0);

    const chorusSim = createSimForWorld('calibration', true);
    const cp = chorusSim.getPlayer()!;
    flightOf(cp).chorus = new ChorusFlight('rescue', 'calibration');
    flightOf(cp).reentryHeat = 0.12;
    cp.pos = { x: 0, y: chorusSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    cp.vel = { x: 0, y: -4, z: -120 };
    cp.quat = qClone(shallowQ);
    cp.prevQuat = qClone(shallowQ);
    chorusSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(chorusSim.getSpaceDynamicsTelemetry().reentryForces.skipLiftAccel).toBe(0);
    expect(cp.aero.reentryHeatFactor).toBe(0);

    // 2. Solo 6-DOF RCS routes Space+stick/lever through manualJets and mirrors orbitJets/jetFlow
    const rcsSim = createSimForWorld('calibration', true);
    const rp = rcsSim.getPlayer()!;
    rp.pos = { x: 0, y: rcsSim.atmoProfile.karmanAltitudeM * 0.95, z: 0 };
    rp.vel = { x: 0, y: 0, z: -40 };
    const rcsKeys = { ...createEmptyRawKeys(), signature: true, yawRight: true, throttleUp: true };
    rcsSim.step({ player: rcsKeys }, FIXED_DT);
    const soloFlight = flightOf(rp) as { orbitJets?: boolean; jetFlow?: { x: number; y: number; z: number } };
    expect(soloFlight.orbitJets).toBe(true);
    expect(soloFlight.jetFlow?.x).toBeGreaterThan(0);
    expect(soloFlight.jetFlow?.z).toBeGreaterThan(0);

    // Releasing Space clears orbitJets and zeroes jetFlow immediately
    rcsSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(soloFlight.orbitJets).toBe(false);
    expect(soloFlight.jetFlow).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('requires a real parkour verb within 6s at aurelia_glacier_chime instead of stationary proximity', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', true);
    const secret = getSecretsForWorld('calibration').find((s) => s.id === 'aurelia_glacier_chime')!;
    expect(secret).toBeDefined();

    // Stationary 0 m/s right on aurelia_glacier_chime emits wrongModeHint='parkour'
    sim.deployOnFoot({
      pos: { x: secret.pos.x, y: secret.pos.y, z: secret.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    sim.step({ player: rawKeys }, FIXED_DT);
    expect(sim.getDiscoveredSecrets().has(secret.id)).toBe(false);
    expect(sim.getWrongModeHint()).toBe('parkour');

    // Vaulting sec_cal_chime_rail unlocks the 6s verb window and claims aurelia_glacier_chime
    const rail = sim.getSecretApproachPieces().find((p) => p.kind === 'vault_rail')!;
    expect(rail).toBeDefined();
    const startX = rail.x + Math.sin(rail.yaw) * 2.4;
    const startZ = rail.z + Math.cos(rail.yaw) * 2.4;
    const deck = sim.getSecretApproachPieces().find((p) => p.id === 'sec_cal_chime_approach_deck');
    const startY = deck ? deck.deckY : sim.terrain.heightAt(startX, startZ);
    sim.deployOnFoot({
      pos: { x: startX, y: startY, z: startZ },
      yaw: rail.yaw,
      vel: { x: -Math.sin(rail.yaw) * 7.5, y: 0, z: -Math.cos(rail.yaw) * 7.5 },
      initialInput: { forward: true, sprint: true, jump: true },
    });
    let sawVault = false;
    for (let i = 0; i < 60; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const verb = sim.getOnFootState().parkourVerb;
      if (verb === 'speed_vault' || verb === 'kong_vault') sawVault = true;
      if (sawVault && sim.getDiscoveredSecrets().has(secret.id)) break;
    }
    expect(sawVault).toBe(true);
    expect(sim.getDiscoveredSecrets().has(secret.id)).toBe(true);
    expect(sim.getWrongModeHint()).toBeNull();
  });

  it('surfaces missing-tool hints from findNearestInteractable and visor telemetry and suppresses handheld repair at field_repair_beacon', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);
    const scannerItem = sim.getWorldInteractables().items.find((it) => it.requiresTool === 'scanner')!;
    expect(scannerItem).toBeDefined();

    sim.deployOnFoot({
      pos: { x: scannerItem.pos.x, y: scannerItem.pos.y, z: scannerItem.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    sim.step({ player: rawKeys }, FIXED_DT);
    const nearMissing = sim.getNearestInteractable();
    expect(nearMissing.found).toBe(true);
    expect(nearMissing.requiredToolMissing).toBe(true);
    expect(nearMissing.requiredToolHint).toBe('[1] EQUIP SCANNER');
    const visorMissing = sim.getLocomotionVisorTelemetry();
    expect(visorMissing.requiredToolMissing).toBe(true);
    expect(visorMissing.requiredToolHint).toBe('[1] EQUIP SCANNER');
    expect(visorMissing.interactPrompt).toContain('[1] EQUIP SCANNER');

    // Equipping the required scanner clears the missing-tool hint
    sim.setOnFootInput({ toolSelect: 'scanner' });
    sim.step({ player: rawKeys }, FIXED_DT);
    expect(sim.getNearestInteractable().requiredToolMissing).toBe(false);
    expect(sim.getNearestInteractable().requiredToolHint).toBe('');
    expect(sim.getLocomotionVisorTelemetry().requiredToolMissing).toBe(false);

    // Suppress handheld repair while interacting with field_repair_beacon
    const gaia = createSimForWorld('free_flight', false);
    const gp = gaia.getPlayer()!;
    gp.harmony = 40;
    const beacon = gaia.getWorldInteractables().items.find((it) => it.id === 'gaia_field_repair_beacon')!;
    expect(beacon).toBeDefined();
    gaia.deployOnFoot({
      pos: { x: beacon.pos.x, y: beacon.pos.y, z: beacon.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    gaia.setOnFootInput({ toolSelect: 'repair', interact: true });
    gaia.step({ player: rawKeys }, FIXED_DT);
    expect(gaia.getJourneymanToolOutput().repairDelta).toBe(0);
  });

  it('propagates parkour deck slide into ofs.parkourVerb, visor telemetry, onFootAux.poseKind, and onFootAux.sliding', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);
    const deck = sim.getParkourCourse()!.pieces.find((p) => p.id === 'cal_deck_start')!;
    expect(deck).toBeDefined();

    // Start sprinting on cal_deck_start (avoiding vault rail) with crouchOrSlide released so the next tick sees downPressed
    sim.deployOnFoot({
      pos: { x: deck.x, y: deck.deckY, z: deck.z + 10 },
      yaw: 0,
      vel: { x: 0, y: 0, z: -7.5 },
      initialInput: { forward: true, sprint: true, crouchOrSlide: false },
    });
    sim.step({ player: rawKeys }, FIXED_DT);

    // Trigger slide via rising edge on crouchOrSlide
    sim.setOnFootInput({ forward: true, sprint: true, crouchOrSlide: true });
    sim.step({ player: rawKeys }, FIXED_DT);

    const internal = sim as unknown as {
      parkourState: { mode: string };
      onFootAux: { poseKind: string; sliding: boolean };
    };
    expect(internal.parkourState.mode).toBe('slide');
    expect(sim.getOnFootState().parkourVerb).toBe('slide');
    expect(sim.getLocomotionVisorTelemetry().parkourVerb).toBe('slide');
    expect(sim.getLocomotionVisorTelemetry().verbLabel).toBe('SLIDE');
    expect(internal.onFootAux.poseKind).toBe('sliding');
    expect(internal.onFootAux.sliding).toBe(true);

    // Hold crouch past slide threshold then release; parkourVerb clears back to 'none'
    for (let i = 0; i < 40; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
    }
    sim.setOnFootInput({ forward: false, sprint: false, crouchOrSlide: false });
    for (let i = 0; i < 10; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
    }
    expect(sim.getOnFootState().parkourVerb).toBe('none');
    expect(internal.onFootAux.sliding).toBe(false);
  });

  it('preserves boost under solo KeyN + Space via manualJets(..., true) and exposes reentryForces.gLoadHint on spaceTelemetry', () => {
    // 1. Solo RCS above 0.92 * karman preserves boostRequested when Space (signature) and KeyN/boost are both held
    const soloRcsSim = createSimForWorld('calibration', true);
    const sp = soloRcsSim.getPlayer()!;
    sp.pos = { x: 0, y: soloRcsSim.atmoProfile.karmanAltitudeM * 0.95, z: 0 };
    sp.vel = { x: 0, y: 0, z: -40 };
    const rcsBoostKeys = {
      ...createEmptyRawKeys(),
      signature: true,
      boost: true,
      yawRight: true,
      throttleUp: true,
    };
    soloRcsSim.step({ player: rcsBoostKeys }, FIXED_DT);
    const soloFlight = flightOf(sp) as { orbitJets?: boolean; jetFlow?: { x: number; y: number; z: number } };
    expect(soloFlight.orbitJets).toBe(true);
    expect(soloFlight.jetFlow?.x).toBeGreaterThan(0);
    expect(soloFlight.jetFlow?.z).toBeGreaterThan(0);
    expect(sp.controls.boostRequested).toBe(true);

    // 2. Solo reentry populates reentryForces.gLoadHint > 0 on getSpaceDynamicsTelemetry(); Chorus keeps it 0
    const reentrySim = createSimForWorld('calibration', true);
    const rp = reentrySim.getPlayer()!;
    flightOf(rp).reentryHeat = 0.65;
    rp.pos = { x: 0, y: reentrySim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    rp.vel = { x: 0, y: -55, z: -320 };
    reentrySim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(reentrySim.getSpaceDynamicsTelemetry().reentryForces.gLoadHint).toBeGreaterThan(0);

    const chorusReentrySim = createSimForWorld('calibration', true);
    const cp = chorusReentrySim.getPlayer()!;
    flightOf(cp).chorus = new ChorusFlight('rescue', 'calibration');
    flightOf(cp).reentryHeat = 0.65;
    cp.pos = { x: 0, y: chorusReentrySim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    cp.vel = { x: 0, y: -55, z: -320 };
    chorusReentrySim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(chorusReentrySim.getSpaceDynamicsTelemetry().reentryForces.gLoadHint).toBe(0);
  });

  it('excludes category=hazard thin ice from [E] interaction, completion, and discovery awards', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('borealis_fjord', false);
    const thinIce = sim
      .getWorldInteractables()
      .items.find((it) => it.category === 'hazard' && it.id === 'borealis_thin_ice_1')!;
    expect(thinIce).toBeDefined();

    sim.deployOnFoot({
      pos: { x: thinIce.pos.x, y: thinIce.pos.y, z: thinIce.pos.z },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
    });
    sim.setOnFootInput({ interact: true, sprint: false });
    const preDiscoveries = sim.getDiscoveredSecrets().size;

    for (let i = 0; i < 60; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const near = sim.getNearestInteractable();
      if (near.item?.category === 'hazard') {
        expect(near.canInteract).toBe(false);
        expect(near.actionVerb).toBe('');
      }
      expect(sim.getLocomotionVisorTelemetry().interactPrompt).not.toContain('[E]');
      expect(thinIce.completed).toBe(false);
      // stepThinIcePatches mirrors foot-weight fractureLoad into item.progress; [E] adds zero extra progress.
      expect(thinIce.progress).toBeCloseTo(thinIce.fractureLoad, 8);
    }

    const events = sim.consumeInteractableEvents();
    for (const ev of events) {
      if (ev.id === thinIce.id) {
        expect(ev.thinIceFractureState).toBeDefined();
      }
    }
    expect(sim.getDiscoveredSecrets().size).toBe(preDiscoveries);
    expect(thinIce.completed).toBe(false);
    expect(thinIce.progress).toBeCloseTo(thinIce.fractureLoad, 8);
  });

  it('exposes zero-GC getActiveVinePendulum() and onFootAux.activeVine only during active on_foot vine_swing', () => {
    const rawKeys = createEmptyRawKeys();
    let testedVine = false;
    for (const w of FLIGHT_WORLDS) {
      const sim = createSimForWorld(w, false);
      const vine = sim.getParkourCourse()?.pieces.find((p) => p.kind === 'vine_anchor');
      if (!vine) continue;
      const internal = sim as unknown as {
        onFootAux: { activeVine?: { pieceId: string; theta: number; dirX: number; dirZ: number } | null };
      };
      sim.deployOnFoot({
        pos: { x: vine.x, y: vine.deckY - vine.ropeLength - 0.6, z: vine.z + 0.4 },
        yaw: 0,
        vel: { x: 0, y: 0, z: -5.0 },
        initialInput: { forward: true, jump: true },
      });
      expect(sim.getActiveVinePendulum()).toBeNull();
      expect(internal.onFootAux.activeVine ?? null).toBeNull();

      let firstRef: { pieceId: string; theta: number; dirX: number; dirZ: number } | null = null;
      let secondRef: { pieceId: string; theta: number; dirX: number; dirZ: number } | null = null;
      for (let i = 0; i < 30; i++) {
        sim.step({ player: rawKeys }, FIXED_DT);
        const active = sim.getActiveVinePendulum();
        if (active !== null) {
          expect(active.pieceId).toBe(vine.id);
          expect(Number.isFinite(active.theta)).toBe(true);
          expect(Number.isFinite(active.dirX)).toBe(true);
          expect(Number.isFinite(active.dirZ)).toBe(true);
          expect(Math.hypot(active.dirX, active.dirZ)).toBeGreaterThan(0.5);
          expect(internal.onFootAux.activeVine).toBe(active);
          if (!firstRef) {
            firstRef = active;
          } else {
            secondRef = active;
            break;
          }
        }
      }
      expect(firstRef).not.toBeNull();
      expect(secondRef).toBe(firstRef);

      // Leaving on_foot masks the getter to null immediately
      sim.setVehicleMode('aircraft');
      expect(sim.getActiveVinePendulum()).toBeNull();

      // Re-deploying on foot resets active vine back to null
      sim.deployOnFoot({
        pos: { x: 0, y: sim.terrain.heightAt(0, 0), z: 0 },
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
      });
      expect(sim.getActiveVinePendulum()).toBeNull();
      expect(internal.onFootAux.activeVine ?? null).toBeNull();
      testedVine = true;
      break;
    }
    expect(testedVine).toBe(true);
  });

  it('claims windsurf-compatible hoverboard shrine while emitting spoiler-free wrongModeHint for submerged secrets', () => {
    const hoverSecret = getSecretsForWorld('twin_mirrors').find(
      (s) => s.id === 'pelagia_western_seamount_shrine'
    )!;
    const subSecret = getSecretsForWorld('twin_mirrors').find(
      (s) => s.id === 'pelagia_sunken_astrolabe'
    )!;
    expect(hoverSecret.claimMode).toBe('hoverboard');
    expect(hoverSecret.altClaimModes).toEqual(['windsurf']);
    expect(subSecret.claimMode).toBe('submerged');

    const sim = createSimForWorld('twin_mirrors', true);
    sim.deploySpeeder('windsurf', { x: hoverSecret.pos.x, y: hoverSecret.pos.y, z: hoverSecret.pos.z }, 0);
    sim.getWindsurfState().pos = { ...hoverSecret.pos };
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getWrongModeHint()).toBeNull();
    expect(sim.getDiscoveredSecrets().has(hoverSecret.id)).toBe(true);

    sim.deploySpeeder('windsurf', { x: subSecret.pos.x, y: subSecret.pos.y, z: subSecret.pos.z }, 0);
    sim.getWindsurfState().pos = { ...subSecret.pos };
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getWrongModeHint()).toBe('submerged');
    expect(sim.getDiscoveredSecrets().has(subSecret.id)).toBe(false);

    // Riding far from any secret clears wrongModeHint back to null
    sim.deploySpeeder('windsurf', { x: 0, y: 10, z: 0 }, 0);
    sim.getWindsurfState().pos = { x: 0, y: 10, z: 0 };
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getWrongModeHint()).toBeNull();

    // Sortie (expedition=false) suppresses requiresCrownPad claiming and hints in windsurf mode
    const sortie = createSimForWorld('twin_mirrors', false);
    expect(hoverSecret.requiresCrownPad).toBe(true);
    sortie.deploySpeeder('windsurf', { x: hoverSecret.pos.x, y: hoverSecret.pos.y, z: hoverSecret.pos.z }, 0);
    sortie.getWindsurfState().pos = { ...hoverSecret.pos };
    sortie.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sortie.getWrongModeHint()).toBeNull();
    expect(sortie.getDiscoveredSecrets().has(hoverSecret.id)).toBe(false);
  });

  it('preserves parked craft position when deployOnFoot receives preserveParkedCraftPos: true', () => {
    const sim = createSimForWorld('calibration', true);
    const groundY = sim.terrain.heightAt(12, -20);
    const parkPos = { x: 12, y: groundY + 1.2, z: -20 };
    const footPos = { x: 20, y: sim.terrain.heightAt(20, -10), z: -10 };

    sim.parkPlayerCraftAt(parkPos, 0.4, false);
    sim.deployOnFoot({
      pos: footPos,
      yaw: 0.4,
      vel: { x: 0, y: 0, z: 0 },
      preserveParkedCraftPos: true,
    });
    expect(sim.getParkedCraftPos().x).toBeCloseTo(parkPos.x, 6);
    expect(sim.getParkedCraftPos().y).toBeCloseTo(parkPos.y, 6);
    expect(sim.getParkedCraftPos().z).toBeCloseTo(parkPos.z, 6);
    expect(sim.getPlayer()!.pos.x).toBeCloseTo(parkPos.x, 6);
    expect(sim.getPlayer()!.pos.y).toBeCloseTo(parkPos.y, 6);
    expect(sim.getPlayer()!.pos.z).toBeCloseTo(parkPos.z, 6);
    expect(sim.getOnFootState().pos.x).toBeCloseTo(footPos.x, 6);
    expect(sim.getOnFootState().pos.z).toBeCloseTo(footPos.z, 6);

    // Without preserveParkedCraftPos, deploying from aircraft re-parks at the deploy origin as before
    const simDefault = createSimForWorld('calibration', true);
    simDefault.parkPlayerCraftAt(parkPos, 0.4, false);
    simDefault.deployOnFoot({
      pos: footPos,
      yaw: 0.4,
      vel: { x: 0, y: 0, z: 0 },
    });
    expect(simDefault.getParkedCraftPos().x).toBeCloseTo(footPos.x, 6);
    expect(simDefault.getParkedCraftPos().z).toBeCloseTo(footPos.z, 6);
  });

  it('requires >= 2.0m player submersion to claim submerged secrets and emits wrongModeHint while surface-swimming', () => {
    const rawKeys = createEmptyRawKeys();
    const cases: Array<{ world: FlightWorld; id: string }> = [
      { world: 'twin_mirrors', id: 'pelagia_sunken_astrolabe' },
      { world: 'free_flight', id: 'gaia_pelagic_vault' },
    ];

    for (const { world, id } of cases) {
      const sim = createSimForWorld(world, true);
      const secret = getSecretsForWorld(world).find((s) => s.id === id)!;
      expect(secret.claimMode).toBe('submerged');
      const waterH = sim.terrain.waterHeightAt(secret.pos.x, secret.pos.z);
      const groundH = sim.terrain.heightAt(secret.pos.x, secret.pos.z);
      expect(waterH - groundH).toBeGreaterThanOrEqual(8);

      // Surface swim (< 2.0m submersion) despite deep seabed must NOT claim and must emit wrongModeHint='submerged'
      sim.deployOnFoot({
        pos: { x: secret.pos.x, y: waterH - 0.5, z: secret.pos.z },
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
      });
      sim.setOnFootInput({ crouchOrSlide: false, jump: false, forward: false, sprint: false });
      for (let i = 0; i < 90; i++) {
        sim.step({ player: rawKeys }, FIXED_DT);
      }
      const surfaceOfs = sim.getOnFootState();
      expect(surfaceOfs.swimming).toBe(true);
      expect(waterH - surfaceOfs.pos.y).toBeLessThan(2.0);
      expect(sim.getDiscoveredSecrets().has(id)).toBe(false);
      expect(sim.getWrongModeHint()).toBe('submerged');

      // Active free-dive (crouchOrSlide held) reaching >= 2.0m submersion claims the secret cleanly
      sim.setOnFootInput({ crouchOrSlide: true, jump: false, forward: false, sprint: false });
      let claimedAtSubmersion = 0;
      for (let i = 0; i < 240; i++) {
        sim.step({ player: rawKeys }, FIXED_DT);
        if (sim.getDiscoveredSecrets().has(id)) {
          claimedAtSubmersion = waterH - sim.getOnFootState().pos.y;
          break;
        }
      }
      expect(sim.getDiscoveredSecrets().has(id)).toBe(true);
      expect(claimedAtSubmersion).toBeGreaterThanOrEqual(2.0);
      expect(sim.getWrongModeHint()).toBeNull();
    }

    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'engine.ts'), 'utf8');
    expect(engineSrc).not.toContain('as unknown as SecretClaimMode');
  });

  it('defaults STEEP reentry test vy=-58, gates engine reentry at 95 m/s, holds unforced STEEP >= 6 frames without G-LOC, and keeps SHALLOW below STEEP', () => {
    const rawKeys = createEmptyRawKeys();
    const alignPrograde = (sim: FluidSimEngine, vy: number, speed: number) => {
      const p = sim.getPlayer()!;
      const vz = -Math.sqrt(speed * speed - vy * vy);
      p.vel = { x: 0, y: vy, z: vz };
      const pitchRad = Math.atan2(vy, Math.abs(vz));
      const q = qMul(
        qFromAxisAngle({ x: 0, y: 1, z: 0 }, 0),
        qFromAxisAngle({ x: 1, y: 0, z: 0 }, pitchRad)
      );
      p.quat = q;
      p.prevQuat = qClone(q);
      p.omega = { x: 0, y: 0, z: 0 };
      p.controls.trimPitch = 0;
      p.controls._holdEngaged = false;
    };

    // 1. applyReentryTestState default STEEP entry vy = -58
    const testSim = createSimForWorld('calibration', true);
    testSim.applyReentryTestState({
      karmanFraction: 0.72,
      heatFactor: 0.78,
      machNumber: 3.2,
      vhfBlackout: false,
    });
    expect(testSim.getPlayer()!.vel.y).toBeCloseTo(-58, 1);

    // 2. Engine reentry guard matches spaceDynamics.ts speedRamp (95 m/s), Chorus untouched
    const belowSim = createSimForWorld('calibration', true);
    flightOf(belowSim.getPlayer()!).reentryHeat = 0.78;
    belowSim.getPlayer()!.pos = { x: 0, y: belowSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    alignPrograde(belowSim, -34, 94);
    belowSim.step({ player: rawKeys }, FIXED_DT);
    expect(belowSim.getSpaceDynamicsTelemetry().reentryForces.dragSurgeAccel).toBe(0);

    const bandSim = createSimForWorld('calibration', true);
    flightOf(bandSim.getPlayer()!).reentryHeat = 0.78;
    bandSim.getPlayer()!.pos = { x: 0, y: bandSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    alignPrograde(bandSim, -34, 102);
    bandSim.step({ player: rawKeys }, FIXED_DT);
    expect(bandSim.getSpaceDynamicsTelemetry().reentryForces.dragSurgeAccel).toBeGreaterThan(0);

    const chorusBandSim = createSimForWorld('calibration', true);
    flightOf(chorusBandSim.getPlayer()!).chorus = new ChorusFlight('rescue', 'calibration');
    flightOf(chorusBandSim.getPlayer()!).reentryHeat = 0.78;
    chorusBandSim.getPlayer()!.pos = { x: 0, y: chorusBandSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
    alignPrograde(chorusBandSim, -34, 102);
    chorusBandSim.step({ player: rawKeys }, FIXED_DT);
    expect(chorusBandSim.getSpaceDynamicsTelemetry().reentryForces.dragSurgeAccel).toBe(0);
    expect(chorusBandSim.getSpaceDynamicsTelemetry().reentryForces.skipLiftAccel).toBe(0);

    // 3. Unforced STEEP holds 4.0-5.8G for >= 6 consecutive frames (0 G-LOC) and SHALLOW rebounds strictly below STEEP across all 8 worlds
    for (const world of FLIGHT_WORLDS) {
      const steepSim = createSimForWorld(world, true);
      const sp = steepSim.getPlayer()!;
      flightOf(sp).reentryHeat = 0.78;
      sp.pos = { x: 0, y: steepSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
      alignPrograde(steepSim, -34, 155);
      let consec = 0;
      let maxConsec = 0;
      let steepPeakG = 0;
      let steepGloc = false;
      for (let i = 0; i < 60; i++) {
        steepSim.step({ player: rawKeys }, FIXED_DT);
        const g = sp.flight?.pilotG ?? sp.aero.gLoad;
        steepPeakG = Math.max(steepPeakG, g);
        if (sp.aero.glocActive) steepGloc = true;
        if (g >= 4.0 && g <= 5.8) {
          consec++;
          maxConsec = Math.max(maxConsec, consec);
        } else {
          consec = 0;
        }
      }
      expect(maxConsec, `${world} STEEP consecutive 4.0-5.8G frames`).toBeGreaterThanOrEqual(6);
      expect(steepGloc, `${world} STEEP gloc`).toBe(false);

      const shallowSim = createSimForWorld(world, true);
      const lp = shallowSim.getPlayer()!;
      flightOf(lp).reentryHeat = 0.35;
      lp.pos = { x: 0, y: shallowSim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
      alignPrograde(shallowSim, -4, 155);
      let shallowPeakG = 0;
      let shallowGloc = false;
      let skip0 = 0;
      for (let i = 0; i < 12; i++) {
        shallowSim.step({ player: rawKeys }, FIXED_DT);
        const g = lp.flight?.pilotG ?? lp.aero.gLoad;
        if (i === 0) skip0 = shallowSim.getSpaceDynamicsTelemetry().reentryForces.skipLiftAccel;
        shallowPeakG = Math.max(shallowPeakG, g);
        if (lp.aero.glocActive) shallowGloc = true;
      }
      expect(skip0, `${world} SHALLOW skipLiftAccel`).toBeGreaterThan(0);
      expect(lp.vel.y - -4, `${world} SHALLOW deltaVy`).toBeGreaterThan(0);
      expect(shallowGloc, `${world} SHALLOW gloc`).toBe(false);
      expect(shallowPeakG, `${world} SHALLOW peakG < STEEP peakG`).toBeLessThan(steepPeakG);
    }
  });

  it('zeroes parked-craft aero wake fields and airspeed in parkPlayerCraftAt', () => {
    const sim = createSimForWorld('calibration', true);
    const p = sim.getPlayer()!;
    p.aero.surfaceWakeIntensity = 0.85;
    p.aero.surfaceWakeKind = 'water';
    p.aero.downwashSpeedMs = 42.5;
    p.aero.condensationIntensity = 0.6;
    p.aero.airspeed = 110;

    sim.parkPlayerCraftAt({ x: 10, y: 20, z: 30 }, 0.5, false);

    expect(p.aero.surfaceWakeIntensity).toBe(0);
    expect(p.aero.surfaceWakeKind).toBe('none');
    expect(p.aero.downwashSpeedMs).toBe(0);
    expect(p.aero.condensationIntensity).toBe(0);
    expect(p.aero.airspeed).toBe(0);
  });

  it('keeps 30s wave-phase elevated-deck deploy + crouch grounded on surfaceKind=dock (0/301 misses) and speeder pier support synced', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);
    const course = sim.getParkourCourse()!;
    const deck = course.pieces.find((p) => p.id === 'cal_deck_start')!;
    expect(deck).toBeDefined();

    // Direct belowTol check preserves maxAboveM as arg 4 and widens downward capture via arg 5
    expect(sim.findSupportingParkourPieceAt(deck.x, deck.deckY - 1.65, deck.z + 8)).toBeNull();
    expect(sim.findSupportingParkourPieceAt(deck.x, deck.deckY - 1.65, deck.z + 8, undefined, 2.0)?.id).toBe(deck.id);

    let misses = 0;
    for (let i = 0; i <= 300; i++) {
      const phaseSec = i * 0.1;
      const troughOffset = 0.85 + 1.05 * (0.5 + 0.5 * Math.sin(phaseSec * 1.1)); // 0.85..1.90 m below deckY
      sim.deployOnFoot({
        pos: { x: deck.x, y: deck.deckY - troughOffset, z: deck.z + 8 },
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
        initialInput: { crouchOrSlide: true, forward: false, back: false, left: false, right: false, jump: false, sprint: false },
      });
      sim.step({ player: rawKeys }, FIXED_DT);
      const ofs = sim.getOnFootState();
      if (ofs.surfaceKind !== 'dock' || !ofs.grounded || Math.abs(ofs.pos.y - deck.deckY) > 0.08) {
        misses += 1;
      }
    }
    expect(misses).toBe(0);

    // Speeder deploy and step over elevated parkour pier report surfaceKind='dock' & isOverWater=false
    sim.deploySpeeder('hoverboard', { x: deck.x, y: deck.deckY - 1.4, z: deck.z + 8 }, 0);
    expect(sim.getHoverboardState().surfaceKind).toBe('dock');
    expect(sim.getHoverboardState().isOverWater).toBe(false);
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getHoverboardState().surfaceKind).toBe('dock');
    expect(sim.getHoverboardState().isOverWater).toBe(false);

    sim.deploySpeeder('windsurf', { x: deck.x, y: deck.deckY - 1.4, z: deck.z + 8 }, 0);
    expect(sim.getWindsurfState().surfaceKind).toBe('dock');
    expect(sim.getWindsurfState().isOverWater).toBe(false);
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getWindsurfState().surfaceKind).toBe('dock');
    expect(sim.getWindsurfState().isOverWater).toBe(false);
  });

  it('retains >=85% horizontal velocity and preserves flow chains across all 12/12 mode-pair kinetic hot-swaps', () => {
    type PlayableMode = 'aircraft' | 'hoverboard' | 'windsurf' | 'on_foot';
    const modes: readonly PlayableMode[] = ['aircraft', 'hoverboard', 'windsurf', 'on_foot'];
    const pairs: Array<[PlayableMode, PlayableMode]> = [];
    for (const from of modes) {
      for (const to of modes) {
        if (from !== to) pairs.push([from, to]);
      }
    }
    expect(pairs).toHaveLength(12);

    const anchor = { x: 0, y: 120, z: 0 };
    const srcVel = { x: 0, y: 0, z: -20 };

    for (const [from, to] of pairs) {
      const sim = createSimForWorld('calibration', true);
      const p = sim.getPlayer()!;
      const groundY = sim.terrain.heightAt(anchor.x, anchor.z);
      const pos = { x: anchor.x, y: groundY + 1.0, z: anchor.z };

      // Seed source mode with 20 m/s forward velocity and (for speeders) active trick combo
      if (from === 'aircraft') {
        p.pos = { ...pos };
        p.vel = { ...srcVel };
        p.quat = qFromAxisAngle({ x: 0, y: 1, z: 0 }, 0);
        sim.setVehicleMode('aircraft');
      } else if (from === 'hoverboard') {
        sim.deploySpeeder('hoverboard', pos, 0);
        const hb = sim.getHoverboardState();
        hb.vel.x = srcVel.x;
        hb.vel.y = 0;
        hb.vel.z = srcVel.z;
        hb.trickCombo = 3;
        hb.trickTimer = 3.5;
        hb.trickLabel = 'CARVE SLINGSHOT';
      } else if (from === 'windsurf') {
        sim.deploySpeeder('windsurf', pos, 0);
        const ws = sim.getWindsurfState();
        ws.vel.x = srcVel.x;
        ws.vel.y = 0;
        ws.vel.z = srcVel.z;
        ws.trickCombo = 3;
        ws.trickTimer = 3.5;
        ws.trickLabel = 'FOIL JIBE';
      } else {
        sim.deployOnFoot({ pos, yaw: 0, vel: { ...srcVel } });
      }

      const prevRank = p.aero.flowChainRank ?? 0;
      const actualSrcHoriz =
        from === 'aircraft'
          ? Math.hypot(p.vel.x, p.vel.z)
          : from === 'hoverboard'
            ? Math.hypot(sim.getHoverboardState().vel.x, sim.getHoverboardState().vel.z)
            : from === 'windsurf'
              ? Math.hypot(sim.getWindsurfState().vel.x, sim.getWindsurfState().vel.z)
              : Math.hypot(sim.getOnFootState().vel.x, sim.getOnFootState().vel.z);

      // Execute target transition
      let outHoriz = 0;
      if (to === 'on_foot') {
        sim.deployOnFoot();
        const ofs = sim.getOnFootState();
        outHoriz = Math.hypot(ofs.vel.x, ofs.vel.z);
      } else if (to === 'aircraft') {
        sim.hotBoardAircraft();
        outHoriz = Math.hypot(p.vel.x, p.vel.z);
      } else if (from === 'on_foot') {
        sim.exitOnFootToSpeeder(to);
        const st = to === 'hoverboard' ? sim.getHoverboardState() : sim.getWindsurfState();
        outHoriz = Math.hypot(st.vel.x, st.vel.z);
      } else {
        const curVel =
          from === 'aircraft'
            ? p.vel
            : from === 'hoverboard'
              ? sim.getHoverboardState().vel
              : sim.getWindsurfState().vel;
        sim.deploySpeeder(to, pos, 0, { vel: { ...curVel }, fromMode: from, preserveFlow: true });
        const st = to === 'hoverboard' ? sim.getHoverboardState() : sim.getWindsurfState();
        outHoriz = Math.hypot(st.vel.x, st.vel.z);
        if (from === 'hoverboard' || from === 'windsurf') {
          expect(st.trickCombo, `${from}->${to} trickCombo`).toBeGreaterThanOrEqual(3);
          expect(st.trickTimer, `${from}->${to} trickTimer`).toBeGreaterThanOrEqual(6.0);
          expect(st.trickLabel, `${from}->${to} trickLabel`).toBeTruthy();
        }
      }

      expect(sim.getVehicleMode(), `${from}->${to} mode`).toBe(to);
      expect(outHoriz, `${from}->${to} retained speed`).toBeGreaterThanOrEqual(actualSrcHoriz * 0.85);
      expect(p.aero.flowChainRank ?? 0, `${from}->${to} chainRank`).toBeGreaterThanOrEqual(Math.max(1, prevRank));
      expect(p.aero.flowChainTimer ?? 0, `${from}->${to} chainTimer`).toBeGreaterThanOrEqual(6.0);
    }

    // Clamping, opposite-heading projection, and preserveFlow=false checks
    const clampSim = createSimForWorld('calibration', true);
    clampSim.deploySpeeder('hoverboard', { x: 0, y: 120, z: 0 }, 0, {
      vel: { x: 0, y: 0, z: -80 },
      fromMode: 'aircraft',
      preserveFlow: true,
    });
    expect(Math.hypot(clampSim.getHoverboardState().vel.x, clampSim.getHoverboardState().vel.z)).toBeCloseTo(38, 4);

    clampSim.deploySpeeder('windsurf', { x: 0, y: 120, z: 0 }, 0, {
      vel: { x: 0, y: 0, z: 25 },
      fromMode: 'aircraft',
      preserveFlow: true,
    });
    expect(clampSim.getWindsurfState().vel.z).toBeCloseTo(-22.5, 4);

    clampSim.deploySpeeder('windsurf', { x: 0, y: 120, z: 0 }, 0, {
      vel: { x: 0, y: 0, z: -80 },
      fromMode: 'aircraft',
      preserveFlow: true,
    });
    expect(Math.hypot(clampSim.getWindsurfState().vel.x, clampSim.getWindsurfState().vel.z)).toBeCloseTo(34, 4);

    clampSim.deploySpeeder('hoverboard', { x: 0, y: 120, z: 0 }, 0, {
      vel: { x: 0, y: 0, z: -25 },
      fromMode: 'aircraft',
      preserveFlow: false,
    });
    expect(Math.hypot(clampSim.getHoverboardState().vel.x, clampSim.getHoverboardState().vel.z)).toBe(0);
    expect(clampSim.getHoverboardState().trickCombo).toBe(0);
  });

  it('syncs player mass, wingArea, wingspan, cloned inertia, and aeroModel in setPlayerCraftTier', () => {
    const sim = new FluidSimEngine(1979);
    const enc = region('calibration');
    sim.initWorld({
      ...enc,
      encounterId: 'calibration',
      expedition: true,
      spawns: [
        {
          id: 'player',
          name: 'SOL-79',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: { ...createDefaultDossier().upgrades },
          pos: { x: 0, y: 120, z: 0 },
          vel: { x: 0, y: 0, z: -48 },
          autoTrim: true,
        },
      ],
    });
    const p = sim.getPlayer()!;
    const spec = CRAFT_SPECS.chronos_dart;
    expect(p.tier).toBe('sol_drifter');
    expect(p.mass).toBe(CRAFT_SPECS.sol_drifter.mass);

    sim.setPlayerCraftTier('chronos_dart');
    expect(p.tier).toBe('chronos_dart');
    expect(p.mass).toBe(spec.mass);
    expect(p.wingArea).toBe(spec.wingArea);
    expect(p.wingspan).toBe(spec.wingspan);
    expect(p.inertia).toEqual(spec.inertia);
    expect(p.inertia).not.toBe(spec.inertia);
    // Confirm trim and aero model rebuilt cleanly (step stays finite, non-NaN)
    sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(Number.isFinite(p.aero.gLoad)).toBe(true);
    expect(Number.isFinite(p.aero.cl)).toBe(true);
  });

  it('preserves getParkedCraftPos() unchanged after on_foot -> hoverboard and on_foot -> windsurf exits', () => {
    for (const targetSpeeder of ['hoverboard', 'windsurf'] as const) {
      const sim = createSimForWorld('calibration', true);
      const parkPos = { x: 18, y: sim.terrain.heightAt(18, -24) + 1.1, z: -24 };
      const footPos = { x: -42, y: sim.terrain.heightAt(-42, 36), z: 36 };

      sim.parkPlayerCraftAt(parkPos, 0.65, false);
      sim.deployOnFoot({
        pos: footPos,
        yaw: 0.25,
        vel: { x: 0, y: 0, z: -8 },
        preserveParkedCraftPos: true,
      });

      const beforePos = { ...sim.getParkedCraftPos() };
      expect(beforePos.x).toBe(parkPos.x);
      expect(beforePos.y).toBe(parkPos.y);
      expect(beforePos.z).toBe(parkPos.z);

      sim.exitOnFootToSpeeder(targetSpeeder);
      expect(sim.getVehicleMode()).toBe(targetSpeeder);

      const afterPos = sim.getParkedCraftPos();
      expect(afterPos.x, `${targetSpeeder} parked x`).toBe(beforePos.x);
      expect(afterPos.y, `${targetSpeeder} parked y`).toBe(beforePos.y);
      expect(afterPos.z, `${targetSpeeder} parked z`).toBe(beforePos.z);

      // Speeder deploys at the pilot's on-foot location, not the parked aircraft origin.
      const speederPos =
        targetSpeeder === 'hoverboard' ? sim.getHoverboardState().pos : sim.getWindsurfState().pos;
      expect(speederPos.x, `${targetSpeeder} deploy x`).toBeCloseTo(footPos.x, 4);
      expect(speederPos.z, `${targetSpeeder} deploy z`).toBeCloseTo(footPos.z, 4);
    }
  });

  it('holds 8/8 SHALLOW (sol_drifter, f1..f6, [2.3, 3.0]G, dVy>0) and STEEP (chronos_dart, f1..f8, [4.3, 5.6]G) reentry corridors with zero G-LOC', () => {
    const rawKeys = createEmptyRawKeys();
    const makeTierSim = (world: FlightWorld, tier: 'sol_drifter' | 'chronos_dart') => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        ...region(world),
        encounterId: world,
        expedition: true,
        spawns: [
          {
            id: 'player',
            name: 'SOL-79',
            isPlayer: true,
            tier,
            upgrades: { ...createDefaultDossier().upgrades },
            pos: { x: 0, y: 120, z: 0 },
            vel: { x: 0, y: 0, z: -48 },
            autoTrim: true,
          },
        ],
      });
      return sim;
    };

    for (const world of FLIGHT_WORLDS) {
      // SHALLOW: sol_drifter, heatFactor 0.35, 0.72*karman, no explicit speedDir, f1..f6
      const shallowSim = makeTierSim(world, 'sol_drifter');
      shallowSim.applyReentryTestState({
        karmanFraction: 0.72,
        heatFactor: 0.35,
        machNumber: 4.5,
      });
      const sp = shallowSim.getPlayer()!;
      const vy0 = sp.vel.y;
      expect(vy0, `${world} SHALLOW init vy`).toBeCloseTo(-4.5, 4);
      for (let f = 1; f <= 6; f++) {
        shallowSim.step({ player: rawKeys }, FIXED_DT);
        const g = sp.aero.gLoad;
        expect(sp.aero.entryCorridor, `${world} SHALLOW f${f} corridor`).toBe('SHALLOW');
        expect(sp.aero.glocActive, `${world} SHALLOW f${f} gloc`).toBe(false);
        expect(g, `${world} SHALLOW f${f} gLoad`).toBeGreaterThanOrEqual(2.3);
        expect(g, `${world} SHALLOW f${f} gLoad`).toBeLessThanOrEqual(3.0);
      }
      expect(sp.vel.y - vy0, `${world} SHALLOW deltaVy`).toBeGreaterThan(0);

      // STEEP: chronos_dart, heatFactor 0.88, 0.75*karman, M=5.5, vhfBlackout, f1..f8
      const steepSim = makeTierSim(world, 'chronos_dart');
      steepSim.applyReentryTestState({
        karmanFraction: 0.75,
        heatFactor: 0.88,
        machNumber: 5.5,
        vhfBlackout: true,
      });
      const tp = steepSim.getPlayer()!;
      for (let f = 1; f <= 8; f++) {
        steepSim.step({ player: rawKeys }, FIXED_DT);
        const g = tp.flight?.pilotG ?? tp.aero.gLoad;
        expect(tp.aero.entryCorridor, `${world} STEEP f${f} corridor`).toBe('STEEP');
        expect(tp.aero.glocActive, `${world} STEEP f${f} gloc`).toBe(false);
        expect(g, `${world} STEEP f${f} gLoad`).toBeGreaterThanOrEqual(4.3);
        expect(g, `${world} STEEP f${f} gLoad`).toBeLessThanOrEqual(5.6);
      }
    }
  });

  it('unifies sprint_ramp badge and sprinting poseKind thresholds at 5.5 m/s in engine.ts', () => {
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'engine.ts'), 'utf8');
    expect(engineSrc).toContain(
      "po.activeVerb === 'sprint_ramp' && po.horizSpeed >= 5.5 ? 'sprint_ramp' : 'none';"
    );
    expect(engineSrc).toContain("} else if (po.horizSpeed >= 5.5) {\n        this.onFootAux.poseKind = 'sprinting';");
  });

  it('keeps engine.ts and skillSequences.ts free of three imports (simPurity sanity)', () => {
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'engine.ts'), 'utf8');
    const seqSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'skillSequences.ts'), 'utf8');
    expect(engineSrc).not.toMatch(/from\s+['"]three(\/[^'"]*)?['"]/);
    expect(seqSrc).not.toMatch(/from\s+['"]three(\/[^'"]*)?['"]/);
  });

  it('enforces parked-craft hull exclusion cylinder (3.9m/4.2m), preserves [E] repair at 5.4m, and allows overhead clearance', () => {
    const rawKeys = createEmptyRawKeys();
    for (const [tier, expectedR] of [
      ['sol_drifter', 3.9],
      ['velvet_saucer', 3.9],
      ['stardust', 4.2],
      ['chronos_dart', 4.2],
    ] as const) {
      const sim = createSimForWorld('calibration', false);
      sim.setPlayerCraftTier(tier);
      expect(sim.getParkedCraftExclusionRadius()).toBe(0);

      const px = 40;
      const pz = 40;
      const py = sim.terrain.heightAt(px, pz) + 0.5;
      sim.parkPlayerCraftAt({ x: px, y: py, z: pz }, 0, false);
      expect(sim.getParkedCraftExclusionRadius()).toBe(expectedR);

      // Spawn inside hull at 2.0m with inward + tangential velocity -> pushed to expectedR, inward cancelled, tangent kept.
      sim.deployOnFoot({
        pos: { x: px + 2.0, y: py, z: pz },
        yaw: 0,
        vel: { x: -4.0, y: 0, z: 3.0 },
        preserveParkedCraftPos: true,
      });
      sim.setOnFootInput({ forward: false, back: false, left: false, right: false, sprint: false, jump: false });
      sim.step({ player: rawKeys }, FIXED_DT);
      const ofs = sim.getOnFootState();
      const dist = Math.hypot(ofs.pos.x - px, ofs.pos.z - pz);
      expect(dist, `${tier} push-out radius`).toBeGreaterThanOrEqual(expectedR - 1e-4);
      expect(dist, `${tier} push-out exactness`).toBeLessThanOrEqual(expectedR + 0.05);
      // Inward radial velocity cancelled; tangential (+Z) velocity remains positive.
      const nx = (ofs.pos.x - px) / dist;
      const nz = (ofs.pos.z - pz) / dist;
      const vRadial = ofs.vel.x * nx + ofs.vel.z * nz;
      expect(vRadial, `${tier} inward radial vel cancelled`).toBeGreaterThanOrEqual(-1e-6);
      expect(ofs.vel.z, `${tier} tangential vel kept`).toBeGreaterThan(2.0);

      // Exact center spawn (dx=dz=0) pushes deterministically outward without NaN.
      sim.deployOnFoot({
        pos: { x: px, y: py, z: pz },
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
        preserveParkedCraftPos: true,
      });
      sim.step({ player: rawKeys }, FIXED_DT);
      const centerOfs = sim.getOnFootState();
      expect(Number.isFinite(centerOfs.pos.x)).toBe(true);
      expect(Number.isFinite(centerOfs.pos.z)).toBe(true);
      expect(Math.hypot(centerOfs.pos.x - px, centerOfs.pos.z - pz)).toBeCloseTo(expectedR, 3);

      // Overhead vertical band (y > cp.y + 3.2) is NOT blocked by exclusion cylinder.
      sim.deployOnFoot({
        pos: { x: px + 1.0, y: py + 4.0, z: pz },
        yaw: 0,
        vel: { x: 0, y: 0, z: 0 },
        preserveParkedCraftPos: true,
      });
      sim.step({ player: rawKeys }, FIXED_DT);
      expect(Math.hypot(sim.getOnFootState().pos.x - px, sim.getOnFootState().pos.z - pz)).toBeLessThan(1.5);
    }

    // [E] handheld repair at 5.4m from parked craft stays outside hull exclusion and restores harmony.
    const repairSim = createSimForWorld('calibration', false);
    repairSim.setPlayerCraftTier('chronos_dart');
    const rpx = 60;
    const rpz = 60;
    const rpy = repairSim.terrain.heightAt(rpx, rpz) + 0.5;
    repairSim.parkPlayerCraftAt({ x: rpx, y: rpy, z: rpz }, 0, false);
    const p = repairSim.getPlayer()!;
    p.harmony = 40;
    repairSim.deployOnFoot({
      pos: { x: rpx + 5.4, y: repairSim.terrain.heightAt(rpx + 5.4, rpz), z: rpz },
      yaw: Math.PI / 2,
      vel: { x: 0, y: 0, z: 0 },
      preserveParkedCraftPos: true,
    });
    repairSim.setOnFootInput({
      forward: false,
      back: false,
      left: false,
      right: false,
      sprint: false,
      jump: false,
      interact: true,
      toolSelect: 'repair',
    });
    for (let i = 0; i < 60; i++) {
      repairSim.step({ player: rawKeys }, FIXED_DT);
    }
    const rDist = Math.hypot(repairSim.getOnFootState().pos.x - rpx, repairSim.getOnFootState().pos.z - rpz);
    expect(rDist).toBeCloseTo(5.4, 2);
    expect(p.harmony).toBeGreaterThan(40);
  });

  it('exposes zero-GC getWallRunPlane(), resets flowSample.density in parkPlayerCraftAt(), and exposes getOnFootEvents()', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);

    // parkPlayerCraftAt() resets thin high-altitude flowSample.density back to sea-level (>= 0.5).
    const player = sim.getPlayer()!;
    player.flowSample.density = 0.04;
    sim.parkPlayerCraftAt({ x: 10, y: 20, z: 30 }, 0.25, false);
    expect(player.flowSample.density).toBeCloseTo(Math.max(0.5, sim.gravity.system.seaLevelDensity ?? 1.225), 6);

    // getWallRunPlane() inactive & zeroed when not wall-running.
    const planeRef0 = sim.getWallRunPlane();
    expect(planeRef0.active).toBe(false);
    expect(planeRef0.normalX).toBe(0);
    expect(planeRef0.normalZ).toBe(0);

    // Trigger a real wall-run along cal_ice_wall_east (park craft well clear of course).
    const wall = sim.getParkourCourse()!.pieces.find((pc) => pc.id === 'cal_ice_wall_east')!;
    const deck = sim.getParkourCourse()!.pieces.find((pc) => pc.id === 'cal_deck_start')!;
    sim.parkPlayerCraftAt({ x: deck.x + 80, y: deck.deckY, z: deck.z + 80 }, 0, false);
    // Approach wall east face grazing slightly into -X/+Z->-Z (yaw slightly right toward east wall at x=202.4).
    const startX = wall.x - 1.1;
    const startZ = wall.z + 7.0;
    sim.deployOnFoot({
      pos: { x: startX, y: deck.deckY + 0.6, z: startZ },
      yaw: -0.52,
      vel: { x: 4.5, y: 1.5, z: -8.0 },
      preserveParkedCraftPos: true,
      initialInput: { forward: true, sprint: true, jump: true },
    });
    let sawActiveWallRunPlane = false;
    let sameRef = true;
    for (let i = 0; i < 80; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const plane = sim.getWallRunPlane();
      if (plane !== planeRef0) sameRef = false;
      if (plane.active) {
        sawActiveWallRunPlane = true;
        expect(Math.hypot(plane.normalX, plane.normalZ)).toBeCloseTo(1, 3);
        expect(Math.hypot(plane.dirX, plane.dirZ)).toBeCloseTo(1, 3);
        expect(Number.isFinite(plane.faceX)).toBe(true);
        expect(Number.isFinite(plane.faceZ)).toBe(true);
        break;
      }
    }
    expect(sameRef).toBe(true);
    expect(sawActiveWallRunPlane).toBe(true);

    // getOnFootEvents() exposes live typed landing event.
    sim.deployOnFoot({
      pos: { x: deck.x, y: deck.deckY + 2.0, z: deck.z + 10 },
      yaw: 0,
      vel: { x: 0, y: -5.0, z: 0 },
      preserveParkedCraftPos: true,
    });
    let sawLanding = false;
    for (let i = 0; i < 80; i++) {
      sim.step({ player: rawKeys }, FIXED_DT);
      const ev = sim.getOnFootEvents();
      if (ev.landedThisTick) {
        sawLanding = true;
        expect(ev.impactSpeedMps).toBeGreaterThan(0);
        break;
      }
    }
    expect(sawLanding).toBe(true);
  });

  it('propagates pre-reach contactLockL/R and handTargetL/R before verb latch when !inWater and zeroes them in water or when absent', () => {
    const rawKeys = createEmptyRawKeys();
    const sim = createSimForWorld('calibration', false);
    const internal = sim as unknown as {
      _parkourOut: {
        activePieceId: string;
        contactLockL: number;
        contactLockR: number;
        handTargetLX: number;
        handTargetLY: number;
        handTargetLZ: number;
        handTargetRX: number;
        handTargetRY: number;
        handTargetRZ: number;
      };
      parkourState: { mode: string };
    };

    // 1. Dry terrain approach to a vault_rail before verb latch (activePieceId === '', mode === 'ground')
    let rail: ReturnType<typeof sim.getSecretApproachPieces>[number] | undefined;
    let railSim = sim;
    let startX = 0;
    let startY = 0;
    let startZ = 0;
    for (const w of FLIGHT_WORLDS) {
      const wSim = createSimForWorld(w, false);
      const wInt = wSim as unknown as typeof internal;
      const candidates = [
        ...wSim.getSecretApproachPieces(),
        ...(wSim.getParkourCourse()?.pieces ?? []),
      ].filter((p) => p.kind === 'vault_rail');
      for (const cand of candidates) {
        const cx = cand.x + Math.sin(cand.yaw) * 1.45;
        const cz = cand.z + Math.cos(cand.yaw) * 1.45;
        const cy = wSim.terrain.heightAt(cx, cz);
        wSim.deployOnFoot({
          pos: { x: cx, y: cy, z: cz },
          yaw: cand.yaw,
          vel: { x: -Math.sin(cand.yaw) * 6.0, y: 0, z: -Math.cos(cand.yaw) * 6.0 },
          preserveParkedCraftPos: true,
          initialInput: { forward: true, sprint: true, jump: false },
        });
        wSim.step({ player: rawKeys }, FIXED_DT);
        const wPo = wInt._parkourOut;
        if (wPo.activePieceId === '' && wInt.parkourState.mode === 'ground' && wPo.contactLockL > 0) {
          rail = cand;
          railSim = wSim;
          startX = cx;
          startY = cy;
          startZ = cz;
          const ofsPre = wSim.getOnFootState();
          expect(wPo.contactLockR).toBe(0);
          expect(ofsPre.contactLockL).toBeCloseTo(wPo.contactLockL, 6);
          expect(ofsPre.contactLockR).toBe(0);
          expect(ofsPre.handTargetL.x).toBeCloseTo(wPo.handTargetLX, 6);
          expect(ofsPre.handTargetL.y).toBeCloseTo(wPo.handTargetLY, 6);
          expect(ofsPre.handTargetL.z).toBeCloseTo(wPo.handTargetLZ, 6);
          break;
        }
      }
      if (rail) break;
    }
    expect(rail).toBeDefined();

    // 2. Airborne vine pre-reach propagates both L and R targets/locks before latch
    let sawVinePreReach = false;
    for (const w of FLIGHT_WORLDS) {
      const wSim = createSimForWorld(w, false);
      const vine = wSim.getParkourCourse()?.pieces.find((p) => p.kind === 'vine_anchor');
      if (!vine) continue;
      const wInt = wSim as unknown as typeof internal;
      const ay = vine.obb.cy - vine.obb.hy + 0.04;
      const L = Math.max(2.0, vine.ropeLength);
      const probeY = ay - 2.4;
      for (const zOff of [L + 2.2, L + 1.8, L + 2.6]) {
        wSim.deployOnFoot({
          pos: { x: vine.x, y: probeY, z: vine.z + zOff },
          yaw: 0,
          vel: { x: 0, y: 2.0, z: -2.0 },
          preserveParkedCraftPos: true,
          initialInput: { forward: true, jump: true },
        });
        wSim.step({ player: rawKeys }, FIXED_DT);
        const wPo = wInt._parkourOut;
        const wOfs = wSim.getOnFootState();
        if (wPo.activePieceId === '' && wPo.contactLockL > 0 && wPo.contactLockR > 0) {
          expect(wOfs.contactLockL).toBeCloseTo(wPo.contactLockL, 6);
          expect(wOfs.contactLockR).toBeCloseTo(wPo.contactLockR, 6);
          expect(wOfs.handTargetL.x).toBeCloseTo(wPo.handTargetLX, 6);
          expect(wOfs.handTargetL.y).toBeCloseTo(wPo.handTargetLY, 6);
          expect(wOfs.handTargetL.z).toBeCloseTo(wPo.handTargetLZ, 6);
          expect(wOfs.handTargetR.x).toBeCloseTo(wPo.handTargetRX, 6);
          expect(wOfs.handTargetR.y).toBeCloseTo(wPo.handTargetRY, 6);
          expect(wOfs.handTargetR.z).toBeCloseTo(wPo.handTargetRZ, 6);
          sawVinePreReach = true;
          break;
        }
      }
      if (sawVinePreReach) break;
    }
    expect(sawVinePreReach).toBe(true);

    // 3. In water (wading/swimming) zeroes contactLockL/R even near a parkour rail
    const waterInt = railSim as unknown as typeof internal;
    const ofsWater = railSim.getOnFootState() as { wading: boolean; swimming: boolean; pos: { x: number; y: number; z: number } };
    railSim.deployOnFoot({
      pos: { x: startX, y: startY, z: startZ },
      yaw: rail!.yaw,
      vel: { x: -Math.sin(rail!.yaw) * 6.0, y: 0, z: -Math.cos(rail!.yaw) * 6.0 },
      preserveParkedCraftPos: true,
      initialInput: { forward: true, sprint: true, jump: false },
    });
    const origWaterHeightAt = railSim.terrain.waterHeightAt.bind(railSim.terrain);
    railSim.terrain.waterHeightAt = () => startY + 0.5;
    try {
      railSim.step({ player: rawKeys }, FIXED_DT);
      expect(ofsWater.wading || ofsWater.swimming).toBe(true);
      expect(railSim.getOnFootState().contactLockL).toBe(0);
      expect(railSim.getOnFootState().contactLockR).toBe(0);
    } finally {
      railSim.terrain.waterHeightAt = origWaterHeightAt;
    }

    // 4. Open ground with po.contactLockL/R === 0 zeroes ofs.contactLockL/R
    railSim.deployOnFoot({
      pos: { x: 500, y: railSim.terrain.heightAt(500, 500), z: 500 },
      yaw: 0,
      vel: { x: 0, y: 0, z: 0 },
      preserveParkedCraftPos: true,
      initialInput: { forward: false, sprint: false, jump: false },
    });
    railSim.step({ player: rawKeys }, FIXED_DT);
    expect(waterInt._parkourOut.contactLockL).toBe(0);
    expect(waterInt._parkourOut.contactLockR).toBe(0);
    expect(railSim.getOnFootState().contactLockL).toBe(0);
    expect(railSim.getOnFootState().contactLockR).toBe(0);
  });
});

it('a held quick turn rotates once on the starting deck', () => {
  const sim = createSimForWorld('calibration', true);
  const course = sim.getParkourCourse()!;
  sim.deployOnFoot({ pos: { ...course.startPos }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
  const keys = createEmptyRawKeys();
  for (let i = 0; i < 8; i++) sim.step({ player: keys }, FIXED_DT);
  sim.setOnFootInput({ quickTurn: true });
  let last = sim.getOnFootState().yaw;
  let total = 0;
  for (let i = 0; i < 45; i++) {
    sim.step({ player: keys }, FIXED_DT);
    const yaw = sim.getOnFootState().yaw;
    const delta = yaw - last;
    total += Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)));
    last = yaw;
  }
  expect(total).toBeCloseTo(Math.PI, 4);
  expect(Math.cos(last)).toBeCloseTo(-1, 4);
});

it.each(FLIGHT_WORLDS)('plants both boots on the raised pads and ramps in %s', world => {
  const sim = createSimForWorld(world, true);
  const keys = createEmptyRawKeys();
  const biome = sim.terrain.config.biome;
  const docks = sim.getLandingDocks();
  const surface = (x: number, z: number) =>
    sampleSurfaceMaterial(biome, sim.terrain, sim.climate.config, docks, x, z, 0);
  const checked = new Set<string>();
  sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
  for (const { x, z } of [...docks.map(d => d.pos), ...getGroundRampsForBiome(biome)]) {
    const s = surface(x, z);
    if (!s.isRamp && s.kind !== 'dock') continue;
    sim.deployOnFoot({
      pos: { x, z, y: s.groundHeight }, yaw: -3.11,
      vel: { x: 0, y: 0, z: 0 }, preserveParkedCraftPos: true,
    });
    for (let tick = 0; tick < 5; tick++) sim.step({ player: keys }, FIXED_DT);
    const state = sim.getOnFootState();
    if (!state.grounded || Math.abs(state.pos.y - s.groundHeight) > 0.05) continue;
    expect(Math.min(state.footLockL, state.footLockR)).toBeGreaterThan(0);
    for (const foot of [state.footContactL, state.footContactR]) {
      expect(foot.y).toBeCloseTo(surface(foot.x, foot.z).groundHeight, 5);
    }
    checked.add(s.isRamp ? 'ramp' : 'dock');
  }
  expect(checked).toEqual(new Set(['ramp', 'dock']));
});

it('keeps the Pelagia pad and its sloped ends clear of the kicker', () => {
  const sim = createSimForWorld('twin_mirrors', true);
  const docks = sim.getLandingDocks();
  const pad = docks.find(d => d.id === 'pelagia_motu_pad')!;
  const c = Math.cos(pad.yawRad), s = Math.sin(pad.yawRad);
  for (let x = -12; x <= 12; x += 3) {
    for (let z = -25; z <= 25; z += 2) {
      const px = pad.pos.x + c * x + s * z;
      const pz = pad.pos.z - s * x + c * z;
      const surface = sampleSurfaceMaterial(
        sim.terrain.config.biome, sim.terrain, sim.climate.config, docks, px, pz, 0
      );
      expect(surface.isRamp).toBe(false);
      const deck = sampleDockSurface(docks, px, pz)!;
      // The ends slope into the sand. Only the flat area is entirely above it.
      if (deck.deckY === pad.deckY) expect(surface.kind).toBe('dock');
      expect(surface.effectiveSurfaceY).toBeCloseTo(Math.max(deck.deckY, sim.terrain.heightAt(px, pz)), 5);
    }
  }
});

it.each([true, false])('runs up the Gaia powder shoulder without a stop or a vertical snap (slide = %s)', slide => {
  const sim = createSimForWorld('free_flight', true);
  const course = sim.getParkourCourse()!;
  const keys = createEmptyRawKeys();
  sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
  sim.deployOnFoot({
    pos: { ...course.startPos }, vel: { x: 0, y: 0, z: 0 },
    yaw: course.startYaw, preserveParkedCraftPos: true,
  });
  const rider = sim.getOnFootState();
  let minSpeed = Infinity;
  let maxRise = 0;
  let crossed = false;
  for (let i = 0; i < 460; i++) {
    const t = i * FIXED_DT;
    const y = rider.pos.y;
    sim.setOnFootInput({
      forward: true, sprint: true, jump: t >= 1.4 && t < 1.8,
      crouchOrSlide: slide && t >= 3 && t < 3.5,
    });
    sim.step({ player: keys }, FIXED_DT);
    if (t >= 3 && t < 3.5) {
      minSpeed = Math.min(minSpeed, Math.hypot(rider.vel.x, rider.vel.z));
      maxRise = Math.max(maxRise, rider.pos.y - y);
      crossed ||= rider.surfaceKind === 'snow' && rider.grounded;
    }
  }
  expect(crossed).toBe(true);
  expect(minSpeed).toBeGreaterThan(5.5);
  expect(maxRise).toBeLessThan(.105);
  expect(rider.pos.z).toBeGreaterThan(-115);
});

it.each(['hoverboard', 'windsurf'] as const)('keeps %s above the actual triangles at the Gaia salt lip', kind => {
  const sim = createSimForWorld('free_flight', true);
  const x = 491.51, z = -134.4;
  const floor = sampleRenderedInnerGridHeight(sim.terrain, x, z);
  expect(floor - sim.terrain.heightAt(x, z)).toBeGreaterThan(1.3);
  sim.deploySpeeder(kind, { x, y: 33.36, z }, .42);
  const rider = kind === 'hoverboard' ? sim.getHoverboardState() : sim.getWindsurfState();
  expect(rider.pos.y).toBeGreaterThan(floor);
  rider.vel.x = -13;
  rider.vel.z = -32;
  const keys = createEmptySpeederControl();
  let min = Infinity;
  for (let k = 0; k < 80; k++) {
    sim.stepSpeeder(keys, FIXED_DT);
    const p = rider.pos;
    min = Math.min(min, p.y - sampleRenderedInnerGridHeight(sim.terrain, p.x, p.z));
  }
  expect(min).toBeGreaterThan(.09);
});

it('carries horizontal and vertical velocity across fast board changes on an airborne line', () => {
  const sim = createSimForWorld('grand_harmonic', true);
  sim.deploySpeeder('hoverboard', { x: 340, y: 73, z: 10 }, 0);
  const hb = sim.getHoverboardState();
  hb.pos.y += 4;
  hb.vel.z = -42;
  hb.vel.y = 4;
  const takeoffY = hb.pos.y;
  sim.exitOnFootToSpeeder('windsurf');
  const ws = sim.getWindsurfState();
  expect(ws.pos.y).toBeCloseTo(takeoffY, 6);
  expect(-ws.vel.z).toBeGreaterThan(42 * .85);
  expect(ws.vel.y).toBeGreaterThan(4 * .85);
  sim.exitOnFootToSpeeder('hoverboard');
  expect(-sim.getHoverboardState().vel.z).toBeGreaterThan(42 * .85 * .85);
});

it.each([false, true])('launches off a shallow skip into the Pelagia spring (hold slide = %s)', hold => {
  const sim = createSimForWorld('twin_mirrors', true);
  const course = sim.getParkourCourse()!;
  const keys = createEmptyRawKeys();
  sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
  sim.deployOnFoot({
    pos: { ...course.startPos }, vel: { x: 0, y: 0, z: 0 },
    yaw: course.startYaw, preserveParkedCraftPos: true,
  });
  const rider = sim.getOnFootState();
  let skimSpeed = 0;
  let jumped = false;
  for (let i = 0; i < 720; i++) {
    const t = i * FIXED_DT;
    sim.setOnFootInput({
      forward: t < 4.5, sprint: t < 4, left: t >= 3.4 && t < 3.55,
      jump: (t >= 1.4 && t < 1.8) || (t >= 3.4 && t < 4),
      crouchOrSlide: t >= 3 && t < (hold ? 4 : 3.4),
    });
    sim.step({ player: keys }, FIXED_DT);
    const speed = Math.hypot(rider.vel.x, rider.vel.z);
    if (rider.hydroSkipping) skimSpeed = speed;
    if (!jumped && skimSpeed > 0 && !rider.grounded) {
      jumped = true;
      expect(speed).toBeGreaterThan(skimSpeed + 0.6);
      expect(speed).toBeLessThanOrEqual(10.2);
      expect(rider.vel.x).toBeLessThan(-0.9);
      expect(sim.getSkillSequenceState('player')).toMatchObject({
        lastSequence: 'HYDRO SKIP', timingGrade: 'PERFECT', chainRank: 1,
      });
    }
    if (jumped && rider.parkourVerb !== 'springboard') {
      expect(sim.getOnFootPoseKind()).toBe('airborne_fall');
      expect(rider.parkourVerb).not.toBe('hydro_skip');
    }
    if (rider.parkourVerb === 'springboard') break;
  }
  expect(jumped).toBe(true);
  expect(rider.vel.y).toBeGreaterThan(10);
  expect(sim.getSkillSequenceState('player')).toMatchObject({
    lastSequence: 'SPRING LAUNCH', chainRank: 2,
  });
});

it('stops a grounded Orion sprint at the rail and accepts two successive timed vaults', () => {
  function approach(lag: number) {
    const sim = createSimForWorld('roche_slingshot', true);
    const course = sim.getParkourCourse()!;
    const guide = new RouteGuide(course);
    sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
    sim.deployOnFoot({
      pos: { ...course.startPos }, vel: { x: 0, y: 0, z: 0 }, yaw: course.startYaw, preserveParkedCraftPos: true,
    });
    const body = sim.getOnFootState();
    const keys = createEmptyRawKeys();
    const verbs = new Set<string>();
    let press = -100;
    for (let tick = 0; tick < 600; tick++) {
      guide.update(body.pos.x, body.pos.z, body.yaw, false, {
        runnerY: body.pos.y, speedMps: Math.hypot(body.vel.x, body.vel.z),
        grounded: body.grounded, parkourVerb: body.parkourVerb,
      });
      if (guide.action === 'Vault' && guide.timing === 'now' && tick - press > 60) press = tick + lag;
      sim.setOnFootInput({ forward: true, sprint: true, jump: tick >= press && tick - press <= 30 });
      sim.step({ player: keys }, FIXED_DT);
      if (body.parkourVerb?.endsWith('_vault')) verbs.add(body.parkourVerb);
    }
    return { z: body.pos.z, speed: Math.hypot(body.vel.x, body.vel.z), verbs: [...verbs] };
  }
  const stopped = approach(Infinity);
  expect(stopped.z).toBeGreaterThan(-56);
  expect(stopped.z).toBeLessThan(-55);
  expect(stopped.speed).toBeCloseTo(0);
  expect(stopped.verbs).toEqual([]);
  const delayed = approach(30); // 250 ms to see the cue and respond
  expect(delayed.verbs).toEqual(['speed_vault', 'kong_vault']);
  expect(delayed.z).toBeLessThan(-72);
  expect(delayed.speed).toBeGreaterThan(7);
});

it('plants into either direction from a real running jump, with a single perfect link', () => {
  for (const side of [-1, 0, 1]) {
    const sim = createSimForWorld('calibration', true);
    const course = sim.getParkourCourse()!;
    const keys = createEmptyRawKeys();
    sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
    sim.deployOnFoot({
      pos: { ...course.startPos }, vel: { x: 0, y: 0, z: 0 },
      yaw: course.startYaw, preserveParkedCraftPos: true,
    });
    const foot = sim.getOnFootState();
    let press = Infinity;
    let contact = false;
    for (let i = 0; i < 240; i++) {
      if (foot.vel.y < -3 && foot.pos.y - course.startPos.y < .32) press = Math.min(i, press);
      const cut = i >= press && i - press < 17;
      const incoming = foot.vel.y;
      sim.setOnFootInput({
        forward: true, sprint: true, jump: (i >= 54 && i < 76) || cut,
        left: cut && side < 0, right: cut && side > 0,
      });
      sim.step({ player: keys }, FIXED_DT);
      if (incoming >= -3 || foot.vel.y <= 0) continue;
      contact = true;
      expect(sim.getOnFootEvents().jumpedThisTick).toBe(true);
      const seq = sim.getSkillSequenceState('player');
      if (side === 0) {
        expect(seq?.lastSequence).not.toBe('REBOUND');
        expect(foot.vel.x).toBeCloseTo(0);
      } else {
        expect(seq).toMatchObject({ lastSequence: 'REBOUND', timingGrade: 'PERFECT', chainRank: 1 });
        expect(foot.vel.x * side).toBeGreaterThan(5);
        expect(Math.hypot(foot.vel.x, foot.vel.z)).toBeGreaterThan(9);
      }
      break;
    }
    expect(contact).toBe(true);
  }
});

it.each(['calibration', 'velvet_shear'] as const)('links vaults through the gap or spring on %s', world => {
  const sim = createSimForWorld(world, true);
  const course = sim.getParkourCourse()!;
  const guide = new RouteGuide(course);
  const keys = createEmptyRawKeys();
  sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
  sim.deployOnFoot({
    pos: { ...course.startPos }, vel: { x: 0, y: 0, z: 0 },
    yaw: course.startYaw, preserveParkedCraftPos: true,
  });
  const rider = sim.getOnFootState();
  let start = -120;
  let hold = 0;
  const moves: string[] = [];
  let launched = false;
  for (let i = 0; i < (world === 'calibration' ? 930 : 620); ++i) {
    const { x, y, z } = rider.pos;
    const speed = Math.hypot(rider.vel.x, rider.vel.z);
    guide.update(x, z, rider.yaw, false, {
      grounded: rider.grounded, runnerY: y, speedMps: speed, parkourVerb: rider.parkourVerb,
    });
    if (guide.action === 'Vault' && guide.timing === 'now' && i - start > 60) {
      start = i;
      hold = guide.binding === 'Hold Space' ? 66 : 30;
    }
    sim.setOnFootInput({ forward: true, sprint: true, jump: i - start < hold });
    sim.step({ player: keys }, FIXED_DT);
    const action = rider.parkourVerb;
    if ((action === 'speed_vault' || action === 'kong_vault') && moves.at(-1) !== action) moves.push(action);
    if (action === 'springboard' && rider.vel.y > 10) launched = true;
  }
  expect(Math.hypot(rider.vel.x, rider.vel.z)).toBeGreaterThan(9);
  if (world === 'calibration') {
    expect(moves).toEqual(['speed_vault', 'kong_vault']);
    expect(rider.grounded).toBe(true);
    expect(rider.pos.y).toBeCloseTo(course.pieces.find(p => p.id === 'cal_cat_leap_ledge')!.deckY, 3);
    expect(rider.pos.z).toBeLessThan(8);
  } else {
    expect(moves).toEqual(['kong_vault', 'speed_vault']);
    expect(launched).toBe(true);
    expect(rider.pos.y).toBeGreaterThan(28);
  }
});

it('keeps continuous contact through both Calypso lines, then releases the hands into a running roll', () => {
  const sim = createSimForWorld('velvet_shear', true);
  const course = sim.getParkourCourse()!;
  const keys = createEmptyRawKeys();
  sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
  sim.deployOnFoot({
    pos: { ...course.startPos }, vel: { x: 0, y: 0, z: 0 },
    yaw: course.startYaw, preserveParkedCraftPos: true,
  });
  const foot = sim.getOnFootState();
  const links = new Set<string>();
  const grips = new Set<string>();
  let wasAttached = false, releases = 0, worstMotion = 0;
  for (let tick = 0; tick < 10.7 * 120; tick++) {
    const t = tick / 120;
    const { x, y, z } = foot.pos;
    const speed = Math.hypot(foot.vel.x, foot.vel.y, foot.vel.z);
    sim.setOnFootInput({
      forward: true, sprint: true,
      jump: (t >= 2.6 && t < 2.85) || (t >= 3.8 && t < 4.05) ||
        (t >= 6.1 && t < 7.2) || (t >= 7.6 && t < 8.4),
      crouchOrSlide: t >= 9.95 && t < 10.2,
    });
    sim.step({ player: keys }, FIXED_DT);
    const link = sim.getSkillSequenceState('player')?.lastSequence;
    if (link) links.add(link);
    if (t < 6 || t > 9) continue;
    const ds = Math.hypot(foot.pos.x - x, foot.pos.y - y, foot.pos.z - z);
    worstMotion = Math.max(worstMotion, ds /
      (FIXED_DT * Math.max(speed, Math.hypot(foot.vel.x, foot.vel.y, foot.vel.z))));
    const grip = sim.getActiveVinePendulum();
    if (grip) {
      grips.add(grip.pieceId);
      expect(grip.gripLength).toBeLessThan(5);
      expect(foot.vineAnchorId).toBe(grip.pieceId);
      expect(foot.contactLockL).toBe(1);
      expect(foot.contactLockR).toBe(1);
    } else if (wasAttached) {
      releases++;
      expect(foot.parkourVerb).toBe('none');
      expect(foot.vineAnchorId).toBe('');
      expect(foot.vel.y).toBeGreaterThan(4);
      expect(-foot.vel.z).toBeGreaterThan(9.5);
    }
    wasAttached = !!grip;
  }
  expect(worstMotion).toBeLessThan(1.03);
  expect([...grips]).toEqual(['vs_vine_anchor_1', 'vs_vine_anchor_2']);
  expect(releases).toBe(2);
  expect([...links]).toEqual(['KONG VAULT', 'SPEED VAULT', 'SPRING LAUNCH', 'VINE RELEASE', 'MOMENTUM ROLL']);
  expect(sim.getSkillSequenceState('player')?.chainRank).toBe(5);
  expect(foot.grounded).toBe(true);
  expect(-foot.vel.z).toBeGreaterThan(12);
});
