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

  it('keeps engine.ts and skillSequences.ts free of three imports (simPurity sanity)', () => {
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'engine.ts'), 'utf8');
    const seqSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sim', 'skillSequences.ts'), 'utf8');
    expect(engineSrc).not.toMatch(/from\s+['"]three(\/[^'"]*)?['"]/);
    expect(seqSrc).not.toMatch(/from\s+['"]three(\/[^'"]*)?['"]/);
  });
});
