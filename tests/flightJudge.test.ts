import { describe, expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { carryFlight, readFlightChart, supportRating, type FlightWorld } from '../src/sim/flightMastery';
import { qFromAxisAngle, vec3 } from '../src/sim/math';
import type { SimSignals } from '../src/sim/types';

function sortie(world: FlightWorld = 'calibration') {
  const enc = ENCOUNTERS.find(e => e.id === world)!;
  const dossier = createDefaultDossier();
  const sim = new FluidSimEngine(1979);
  const binary = world === 'roche_slingshot';
  sim.initWorld({ ...enc, encounterId: world, spawns: [{
    id: 'pilot', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', upgrades: dossier.upgrades,
    harmony: 100, autoTrim: true,
    pos: binary ? vec3(150, 295, -850) : enc.playerSpawnPos,
    vel: binary ? vec3(0, 0, 110) : enc.playerSpawnVel,
    quat: qFromAxisAngle(vec3(0, 1, 0), binary ? Math.PI : 0),
  }] });
  const p = sim.getPlayer()!;
  const f = hydrateChart(p, world, dossier);
  const judge = new FlightJudge();
  const keys = createEmptyRawKeys();
  keys.throttleMode = 'persistent';
  function tick() {
    const s = sim.step({ pilot: keys });
    judge.step(p, s);
    return s;
  }
  return { sim, p, f, judge, keys, tick };
}

describe('stock Sol-Drifter · real fixed-step inputs', () => {
  it('preserves both welcome gates without awarding a qualification', () => {
    const { sim, f, keys, tick } = sortie();
    for (let i = 0; i < 1050; i++) {
      keys.rollRight = i >= 420 && i <= 473;
      tick();
      if (i < 407) expect(f.cue).toBe('');
    }
    expect(sim.encounter.calibrationRings.slice(0, 2).map(r => r.passed)).toEqual([true, true]);
    expect(f.chart.qualifications).toEqual([]);
  });

  it.each([['right', 70, 90], ['left', 65, 98]] as const)(
    'banks %s, releases, whips, crosses rising shear, then holds the exit', (side, end, boost) => {
      const { f, keys, tick } = sortie();
      const cues = new Set<string>();
      let whip = -1, shear = -1, earned = -1;
      for (let i = 0; i < 1650; i++) {
        keys.pitchUp = i < end;
        keys.rollRight = keys.pitchUp && side === 'right';
        keys.rollLeft = keys.pitchUp && side === 'left';
        keys.boost = i >= boost && i < boost + 22;
        keys.pitchDown = i >= 320 && i < 345;
        const s = tick();
        if (s.recentWhipCarve) whip = i;
        if (s.playerSoarPulse === 1) shear = i;
        if (earned === -1 && supportRating(f.chart) === 9) earned = i;
        cues.add(f.cue);
      }
      expect(whip).toBe(boost);
      expect(shear).toBeGreaterThan(whip);
      expect(earned).toBeGreaterThanOrEqual(shear + 108);
      expect(f.chart.qualifications).toEqual(['ridge']);
      expect(cues).toContain('HOLD HEADING');
      expect(f.cue).toBe('');
    });

  it.each(['held', 'late', 'no boost'])('refuses a %s shortcut even with high loads', mode => {
    const { f, keys, tick } = sortie();
    for (let i = 0; i < 850; i++) {
      keys.rollRight = keys.pitchUp = i < (mode === 'held' ? 140 : 70);
      keys.boost = mode === 'held' ? [53, 83, 113].some(t => i >= t && i < t + 12)
        : mode === 'late' && i >= 250 && i < 270;
      tick();
    }
    expect(f.chart.qualifications).toEqual([]);
  });

  it.each(['aimed', 'passive', 'out of order'])('checks both moving moons and an intentional pass (%s)', mode => {
    const { f, keys, tick, p } = sortie('roche_slingshot');
    if (mode !== 'out of order') f.chart = readFlightChart({ qualifications: ['ridge', 'breach'] });
    const passes: string[] = [];
    for (let i = 0; i < 1600; i++) {
      keys.boost = mode !== 'passive' && i >= 300 && i < 328;
      if (tick().recentSlingshot) passes.push(p.aero.dominantBodyName!);
    }
    expect(passes).toEqual(['Castor-79', 'Pollux-79']);
    expect(f.chart.qualifications.includes('binary')).toBe(mode === 'aimed');
  });
});

// The shared baseline has only surface skips. Drive the Depths contract in tests until integration.
function passage(depth = 8, clearance = 12, x = 42, run = 100) {
  const { sim, f, p, judge } = sortie('twin_mirrors');
  f.chart = readFlightChart({ qualifications: ['ridge'] });
  const s = sim.step({});
  const tick = (override?: Partial<SimSignals>) => {
    s.simTime += FIXED_DT;
    judge.step(p, { ...s, ...override });
  };
  p.pos.x = x;
  p.pos.z = 235;
  p.vel.y = -6;
  p.controls.pitch = -0.5;
  tick();
  f.medium = 'entering';
  tick();
  f.medium = 'submerged';
  f.depthM = depth;
  f.bottomClearanceM = clearance;
  p.controls.pitch = 0;
  for (let i = 0; i < 180; i++) {
    p.pos.z -= run / 180;
    tick();
  }
  p.controls.pitch = 0.5;
  p.vel.y = 8;
  tick();
  f.medium = 'breaching';
  tick();
  f.medium = 'air';
  f.depthM = 0;
  f.bottomClearanceM = null;
  tick();
  p.controls.pitch = 0;
  p.vel.y = 0;
  p.aero.beta = 0;
  return { f, p, tick, s, judge };
}

describe('deep channel · Depths telemetry fixture', () => {
  it('holds 108 consecutive stable ticks after surfacing and cannot count the same tick twice', () => {
    const { f, p, tick, s, judge } = passage();
    for (let i = 0; i < 107; i++) tick();
    for (let i = 0; i < 200; i++) judge.step(p, s);
    expect(supportRating(f.chart)).toBe(9);
    p.omega.x = 1;
    tick();
    p.omega.x = 0;
    for (let i = 0; i < 107; i++) tick();
    expect(supportRating(f.chart)).toBe(9);
    tick();
    expect(supportRating(f.chart)).toBe(12);
    for (let i = 0; i < 500; i++) tick();
    expect(f.chart.qualifications).toEqual(['ridge', 'breach']);
  });

  it.each([[2, 12, 0, 100], [8, 0, 0, 100], [8, 12, 450, 100], [8, 12, 42, 10]])(
    'refuses a shallow, grounded, off-line or short dive (%i, %i, %i, %i)', (depth, clearance, x, run) => {
      const { f, tick } = passage(depth, clearance, x, run);
      for (let i = 0; i < 200; i++) tick();
      expect(supportRating(f.chart)).toBe(9);
    });

  it.each(['recentTerrainScrape', 'recentGlocEnter', 'recentWaterSplash', 'playerGlocActive'] as const)(
    'invalidates the whole pending exit on %s', event => {
      const { f, tick } = passage();
      tick({ [event]: true });
      for (let i = 0; i < 200; i++) tick();
      expect(supportRating(f.chart)).toBe(9);
    });

  it('discards the attempt when travel replaces the live state', () => {
    const { p, f, tick } = passage();
    p.flight = carryFlight(carryFlight(f, 'free_flight'), 'twin_mirrors');
    for (let i = 0; i < 200; i++) tick();
    expect(supportRating(p.flight.chart)).toBe(9);
  });
});
