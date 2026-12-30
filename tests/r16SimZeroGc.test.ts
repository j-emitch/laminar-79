import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { region } from '../src/campaign/expedition';
import { CHORUS, ChorusFlight, chorusInputs, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { vec3 } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';

const engineSource = readFileSync(resolve(__dirname, '../src/sim/engine.ts'), 'utf8');

function createCalibrationSim(seed = 1979): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === 'calibration')!;
  const sim = new FluidSimEngine(seed);
  sim.initWorld({
    expedition: false,
    encounterId: enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    skylabActive: enc.skylabActive,
    hudDisabledPureFlow: false,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    calibrationRings: enc.calibrationRings?.map((r) => ({ ...r, pos: { ...r.pos }, passed: false })),
    spawns: [
      {
        id: 'player',
        name: 'Operator',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: true,
          vortexSculptor: true,
        },
        pos: { ...enc.playerSpawnPos },
        vel: { ...enc.playerSpawnVel },
        harmony: 100,
        autoTrim: true,
      },
    ],
  });
  return sim;
}

function createRivalSim(seed = 1979): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === 'twin_mirrors') ?? ENCOUNTERS[0];
  const sim = new FluidSimEngine(seed);
  sim.initWorld({
    expedition: false,
    encounterId: enc.id === 'calibration' ? 'duel_test' : enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    skylabActive: enc.skylabActive,
    hudDisabledPureFlow: false,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    spawns: [
      {
        id: 'player',
        name: 'Operator',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: true,
          vortexSculptor: true,
        },
        pos: { ...enc.playerSpawnPos },
        vel: { ...enc.playerSpawnVel },
        harmony: 100,
        autoTrim: true,
      },
      {
        id: 'rival-1',
        name: 'Rival',
        isPlayer: false,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: enc.playerSpawnPos.x, y: enc.playerSpawnPos.y, z: enc.playerSpawnPos.z - 120 },
        vel: { ...enc.playerSpawnVel },
        harmony: 100,
        autoTrim: true,
      },
    ],
  });
  return sim;
}

function createChorusSim(seed = 1979): FluidSimEngine {
  const sim = new FluidSimEngine(seed);
  const world = 'grand_harmonic';
  const enc = region(world);
  const playerSpawn: CraftSpawnConfig = {
    id: 'player',
    isPlayer: true,
    name: 'Pilot',
    tier: 'sol_drifter',
    autoTrim: true,
    pos: vec3(340, 220, 2220),
    vel: vec3(0, 0, -74),
    upgrades: {
      governorStripped: false,
      harmonicCapacitor: false,
      counterRotatingRotor: false,
      vortexSculptor: false,
    },
  };
  const companion = wingSpawn(playerSpawn, world);
  sim.initWorld({ ...enc, encounterId: world, expedition: true, spawns: [playerSpawn, companion] });
  const player = sim.getPlayer()!;
  flightOf(player).chorus = new ChorusFlight('practice', world);
  return sim;
}

function scriptedKeys(tick: number): RawKeyState {
  const keys = createEmptyRawKeys();
  if (tick >= 10 && tick < 30) keys.rollRight = true;
  if (tick >= 30 && tick < 50) keys.pitchDown = true;
  if (tick === 40) keys.fireDisc = true;
  if (tick >= 50 && tick < 70) keys.throttleUp = true;
  if (tick >= 70 && tick < 90) keys.resonanceLock = true;
  return keys;
}

describe('r16SimZeroGc', () => {
  it('maintains bit-exact deterministic parity across 120 ticks with icing, rival, and decoherence', () => {
    const a = createRivalSim(1979);
    const b = createRivalSim(1979);
    const pa = a.getPlayer()!;
    const pb = b.getPlayer()!;
    pa._icingFactor = 0.65;
    pb._icingFactor = 0.65;

    for (let i = 0; i < 120; i++) {
      if (i === 60) {
        pa.decohered = true;
        pb.decohered = true;
      }
      const keys = scriptedKeys(i);
      const sigA = a.step({ player: keys }, FIXED_DT);
      const sigB = b.step({ player: { ...keys } }, FIXED_DT);

      expect(sigA).toEqual(sigB);
      expect(pa.pos).toEqual(pb.pos);
      expect(pa.vel).toEqual(pb.vel);
      expect(pa.quat).toEqual(pb.quat);
      expect(pa.omega).toEqual(pb.omega);
      expect(pa.prevPos).toEqual(pb.prevPos);
      expect(pa.prevQuat).toEqual(pb.prevQuat);
    }
  });

  it('reuses prevPos, prevQuat, and scratch arrays by reference across 120 ticks while tracking previous pose', () => {
    const sim = createChorusSim(1979);
    const player = sim.getPlayer()!;
    const wing = sim.aircraft.find((c) => c.id === CHORUS)!;
    const internal = sim as unknown as {
      _contestantsScratch: unknown[];
      _discHitBridgeScratch: unknown[];
      _scratchForceWorld: object;
      _scratchNonGravForce: object;
      _scratchVRel: object;
      _scratchTorqueBody: object;
    };

    const initialPlayerPrevPos = player.prevPos;
    const initialPlayerPrevQuat = player.prevQuat;
    const initialWingPrevPos = wing.prevPos;
    const initialWingPrevQuat = wing.prevQuat;
    const initialContestantsRef = internal._contestantsScratch;
    const initialDiscHitsRef = internal._discHitBridgeScratch;
    const initialForceRef = internal._scratchForceWorld;
    const initialNonGravRef = internal._scratchNonGravForce;
    const initialVRelRef = internal._scratchVRel;
    const initialTorqueRef = internal._scratchTorqueBody;

    let expectedPrevPos = { ...player.pos };
    let expectedPrevQuat = { ...player.quat };

    for (let i = 0; i < 120; i++) {
      const inputs: Record<string, RawKeyState> = { player: scriptedKeys(i) };
      chorusInputs(sim, inputs);
      sim.step(inputs, FIXED_DT);

      expect(player.prevPos).toBe(initialPlayerPrevPos);
      expect(player.prevQuat).toBe(initialPlayerPrevQuat);
      expect(wing.prevPos).toBe(initialWingPrevPos);
      expect(wing.prevQuat).toBe(initialWingPrevQuat);
      expect(player.prevPos).toEqual(expectedPrevPos);
      expect(player.prevQuat).toEqual(expectedPrevQuat);

      expect(internal._contestantsScratch).toBe(initialContestantsRef);
      expect(internal._contestantsScratch).toHaveLength(1);
      expect(internal._discHitBridgeScratch).toBe(initialDiscHitsRef);
      expect(internal._discHitBridgeScratch).toHaveLength(0);
      expect(internal._scratchForceWorld).toBe(initialForceRef);
      expect(internal._scratchNonGravForce).toBe(initialNonGravRef);
      expect(internal._scratchVRel).toBe(initialVRelRef);
      expect(internal._scratchTorqueBody).toBe(initialTorqueRef);

      expectedPrevPos = { ...player.pos };
      expectedPrevQuat = { ...player.quat };
    }
  });

  it('allocates fresh prevPos/prevQuat safely when missing or aliased, then reuses them on subsequent ticks', () => {
    const sim = createCalibrationSim(1979);
    const player = sim.getPlayer()!;
    player.prevPos = player.pos;
    player.prevQuat = player.quat;

    const beforePos = { ...player.pos };
    const beforeQuat = { ...player.quat };
    sim.step({ player: createEmptyRawKeys() }, FIXED_DT);

    expect(player.prevPos).not.toBe(player.pos);
    expect(player.prevQuat).not.toBe(player.quat);
    expect(player.prevPos).toEqual(beforePos);
    expect(player.prevQuat).toEqual(beforeQuat);

    const stablePrevPos = player.prevPos;
    const stablePrevQuat = player.prevQuat;
    sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(player.prevPos).toBe(stablePrevPos);
    expect(player.prevQuat).toBe(stablePrevQuat);
  });

  it('preserves calibration, enemy victory, chorus salute, and non-aircraft EMPTY_COMBAT_OUTCOME behavior', () => {
    const cal = createCalibrationSim(1979);
    const rings = cal.encounter.calibrationRings;
    expect(rings.length).toBeGreaterThan(1);

    let sig = cal.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(sig.tutorialStep).toBe(0);
    expect(cal.encounter.phase).toBe('active');

    rings[0].passed = true;
    sig = cal.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(sig.tutorialStep).toBe(1);
    expect(cal.encounter.phase).toBe('active');

    for (let i = 0; i < rings.length; i++) rings[i].passed = true;
    sig = cal.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(sig.tutorialStep).toBe(-1);
    expect(cal.encounter.phase).toBe('victory');

    const rival = createRivalSim(1979);
    const enemy = rival.getEnemies()[0];
    rival.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(rival.encounter.phase).toBe('active');
    enemy.decohered = true;
    rival.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(rival.encounter.phase).toBe('victory');

    const chorus = createChorusSim(1979);
    const c = flightOf(chorus.getPlayer()!).chorus!;
    c.answered = true;
    c.wingmate.world = 'grand_harmonic';
    c.wingmate.answerTick = chorus.tickCount;
    const chorusInputsMap: Record<string, RawKeyState> = { player: createEmptyRawKeys() };
    chorusInputs(chorus, chorusInputsMap);
    const chorusSig = chorus.step(chorusInputsMap, FIXED_DT);
    expect(chorusSig.recentSalute).toBe(true);

    const onFoot = createCalibrationSim(1979);
    (onFoot as unknown as { vehicleMode: string }).vehicleMode = 'on_foot';
    const footSig = onFoot.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(footSig.playerResonanceLocking).toBe(false);
    expect(footSig.recentHitConfirm).toBe(false);
    expect(footSig.recentSalute).toBe(false);
  });

  it('removes legacy per-tick heap allocations and closures from FluidSimEngine.step()', () => {
    const stepStart = engineSource.indexOf('public step(inputsByCraftId');
    expect(stepStart).toBeGreaterThan(-1);
    const stepBody = engineSource.slice(stepStart);

    expect(stepBody).not.toContain('this.aircraft.find(a => a.id === CHORUS)');
    expect(stepBody).not.toContain('this.aircraft.filter(a => a.id !== CHORUS)');
    expect(stepBody).not.toContain('forwardTerrainProfile.slice(0, 5).some');
    expect(stepBody).not.toContain('discStep.hits.map(');
    expect(stepBody).not.toContain('combatOutcome.newHonorEvents.some(');
    expect(stepBody).not.toContain('this.encounter.calibrationRings.every(');
    expect(stepBody).not.toContain('enemies.every(');
    expect(stepBody).not.toContain('this.encounter.calibrationRings.findIndex(');
    expect(stepBody).toContain('if (craft.prevPos && craft.prevPos !== craft.pos)');
    expect(stepBody).toContain('if (craft.prevQuat && craft.prevQuat !== craft.quat)');
    expect(stepBody).toContain('this._scratchNonGravForce');
    expect(stepBody).toContain('this._scratchForceWorld');
    expect(stepBody).toContain('this._scratchVRel');
    expect(stepBody).toContain('this._scratchTorqueBody');
    expect(stepBody).toContain('EMPTY_COMBAT_OUTCOME');
  });
});
