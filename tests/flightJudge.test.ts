import { describe, expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { hangarProgress, retryApproach } from '../src/campaign/flightLessons';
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

  it.each([['right', 70, 125], ['left', 66, 126]] as const)(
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
      expect(cues).toContain('WAIT FOR UNLOAD');
      expect(cues).toContain('TAP N · BOOST');
      expect(cues).toContain('HOLD HEADING');
      expect(f.cue).toBe('');
    });

  it('offers boost only while the measured release window is still open', () => {
    const { f, keys, tick } = sortie();
    const cues = new Set<string>();
    for (let i = 0; i < 235; i++) {
      keys.rollRight = keys.pitchUp = i < 70;
      tick();
      if (f.cue === 'TAP N · BOOST') expect(f.carve).toBe('released');
      cues.add(f.cue);
    }
    expect(cues).toContain('TAP N · BOOST');
    expect(cues).toContain('BOOST SOONER · Y RETRY');
    expect(f.chart.qualifications).toEqual([]);
  });

  it('coaches cooldown instead of asking for an unusable boost after retry', () => {
    const { sim, p, f, judge, keys, tick } = sortie();
    keys.boost = true;
    for (let i = 0; i < 600 && !p.aero.boostOverheated; ++i) tick();
    expect(p.aero.boostOverheated).toBe(true);
    expect(retryApproach(sim, judge)).toBe(true);
    const cues = new Set<string>();
    keys.boost = false;
    for (let i = 0; i < 260; ++i) {
      keys.rollLeft = keys.pitchUp = i < 70;
      tick();
      if (p.aero.boostOverheated) expect(f.cue).not.toContain('TAP N');
      cues.add(f.cue);
    }
    expect(cues).toContain('BOOST COOLING');
    expect(cues).toContain('LET BOOST COOL · Y RETRY');
    expect(f.chart.qualifications).toEqual([]);
  });

  it.each(['held', 'early', 'late', 'no boost'])('refuses a %s shortcut even with high loads', mode => {
    const { f, keys, tick } = sortie();
    for (let i = 0; i < 850; i++) {
      keys.rollRight = keys.pitchUp = i < (mode === 'held' ? 140 : 70);
      keys.boost = mode === 'held' ? [53, 83, 113].some(t => i >= t && i < t + 12)
        : mode === 'early' ? i >= 90 && i < 110 : mode === 'late' && i >= 250 && i < 270;
      tick();
      if (mode === 'early' && i === 90) expect(f.cue).toBe('WAIT FOR UNLOAD · Y RETRY');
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

// Isolate the judge's failure boundaries. Approach integration tests exercise live water.
function passage(depth = 8, clearance = 12, x = 42, run = 100, shallowAfter = Infinity) {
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
  tick({ recentWaterSplash: true, hitBurstPos: { ...p.pos } });
  f.medium = 'submerged';
  f.depthM = depth;
  f.bottomClearanceM = clearance;
  p.controls.pitch = 0;
  for (let i = 0; i < 180; i++) {
    if (i >= shallowAfter) f.depthM = 0.5;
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

  it('does not combine a short deep run and a longer surface skim', () => {
    const { f, tick } = passage(8, 12, 0, 80, 93);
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

describe('practice approaches', () => {
  it('clears a pending shear exit without refilling, rewinding, or advancing gates', () => {
    const { sim, p, judge, f, tick, keys } = sortie();
    for (let i = 0; i < 305; i++) {
      keys.pitchUp = keys.rollRight = i < 70;
      keys.boost = i >= 125 && i < 147;
      tick();
    }
    expect(f.cue).toMatch(/HOLD HEADING|LEVEL WINGS/);
    const time = sim.simTime;
    f.reserve = 0.16;
    const before = [p._propulsion!.boostCharge, p._physiology!.cerebralPerfusion, p.harmony];
    expect(retryApproach(sim, judge)).toBe(true);
    expect(sim.simTime).toBe(time);
    expect(p.flight).toBe(f);
    expect(f.reserve).toBe(0.16);
    expect([p._propulsion!.boostCharge, p._physiology!.cerebralPerfusion, p.harmony]).toEqual(before);
    for (let i = 0; i < 220; i++) tick();
    expect(sim.encounter.calibrationRings.some(r => r.passed)).toBe(false);
    expect(f.chart.qualifications).toEqual([]);
    expect(retryApproach(sim, judge)).toBe(true);
    for (let i = 0; i < 1000; i++) {
      keys.pitchUp = keys.rollRight = i >= 120 && i < 190;
      keys.boost = i >= 245 && i < 267;
      keys.pitchDown = i >= 420 && i < 460;
      tick();
    }
    expect(f.chart.qualifications).toEqual(['ridge']);
    expect(retryApproach(sim, judge)).toBe(true);
    tick();
    expect(f.cue).toContain('PRACTICE');
    expect(supportRating(f.chart)).toBe(9);
  });

  it('rejects a single tick of thrust on an otherwise passive binary pass', () => {
    const { sim, judge, f, keys, tick } = sortie('roche_slingshot');
    f.chart = readFlightChart({ qualifications: ['ridge', 'breach'] });
    expect(retryApproach(sim, judge)).toBe(true);
    let passes = 0;
    for (let i = 0; i < 1600; i++) {
      keys.boost = i === 295;
      if (tick().recentSlingshot) passes++;
    }
    expect(passes).toBe(2);
    expect(supportRating(f.chart)).toBe(12);
  });

  it('lines up the moving binary on a live clock for stock practice', () => {
    const { sim, judge, f, keys, tick } = sortie('roche_slingshot');
    f.chart = readFlightChart({ qualifications: ['ridge', 'breach'] });
    expect(retryApproach(sim, judge)).toBe(true);
    for (let i = 0; i < 1600; i++) {
      keys.boost = i >= 300 && i < 328;
      tick();
    }
    expect(f.chart.qualifications).toEqual(['ridge', 'breach', 'binary']);
  });

  it('allows a quick retry after Castor without reusing or suppressing its event', () => {
    const { sim, judge, f, p, keys, tick } = sortie('roche_slingshot');
    f.chart = readFlightChart({ qualifications: ['ridge', 'breach'] });
    expect(retryApproach(sim, judge)).toBe(true);
    for (let i = 0; i < 350; i++) {
      keys.boost = i >= 300 && i < 328;
      tick();
    }
    expect(sim.encounter.slingshotsCompleted).toBe(1);
    expect(retryApproach(sim, judge)).toBe(true);
    const passes: number[] = [];
    for (let i = 0; i < 2400; i++) {
      keys.boost = i >= 300 && i < 328;
      if (tick().recentSlingshot && p.aero.dominantBodyName === 'Castor-79') passes.push(i);
    }
    expect(passes.length).toBeGreaterThan(0);
    expect(passes[0]).toBeGreaterThan(680);
    expect(supportRating(f.chart)).toBe(12);
  });

  it('protects blackouts and passages, and puts a conscious pilot above the deep channel', () => {
    const { sim, judge, p, f } = sortie('twin_mirrors');
    expect(retryApproach(sim, judge)).toBe(false);
    f.chart = readFlightChart({ qualifications: ['ridge'] });
    f.transit = 0.2;
    expect(retryApproach(sim, judge)).toBe(false);
    f.transit = 0;
    p.aero.glocActive = true;
    expect(retryApproach(sim, judge)).toBe(false);
    p.aero.glocActive = false;
    expect(retryApproach(sim, judge)).toBe(true);
    expect(p.pos.z).toBeGreaterThanOrEqual(400);
    expect(p.vel.z).toBeLessThan(0);
    expect(p.aero.agl).toBeCloseTo(4.5);
  });

  it('teaches one bank, respects pitch inversion and reports zero, next and complete', () => {
    const gate = ENCOUNTERS[0].calibrationRings![1].instructorPrompt!;
    expect(gate).toMatch(/bank right/i);
    expect(gate).not.toMatch(/salute/i);
    expect(hangarProgress(readFlightChart(null), true)).toMatch(/0\/6 DISCOVERIES.*0\/3 QUALIFICATIONS/);
    expect(hangarProgress(readFlightChart(null), true)).toContain('pull W');
    expect(hangarProgress(readFlightChart({ qualifications: ['ridge'] }), false)).toContain('Pelagia');
    expect(hangarProgress(readFlightChart({ qualifications: ['ridge', 'breach', 'binary'] }), false))
      .toContain('All three lines flown');
  });
});
