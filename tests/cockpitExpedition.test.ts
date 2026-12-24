import { ChorusFlight } from '../src/sim/chorus';
import { retryApproach } from '../src/campaign/flightLessons';
import { LoadScope } from '../src/cockpit/loadScope';
import { describe, expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart, saveChartChanges } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { instruments, recoveryAction } from '../src/cockpit/flightInstruments';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { FlightKeys } from '../src/sim/flightKeys';

function launch(dossier = createDefaultDossier()) {
  const sim = new FluidSimEngine(1979);
  const judge = new FlightJudge();
  const keys = new FlightKeys();
  const enc = region('calibration');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
    upgrades: dossier.upgrades, pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  hydrateChart(p, 'calibration', dossier);
  function tick(...events: string[]) {
    const time = sim.tickCount * FIXED_DT * 1000;
    for (const event of events) {
      const name = event.replace('-', '');
      keys.enqueue(name === 'Space' ? name : 'Key' + name, !event.startsWith('-'), time);
    }
    const signals = sim.step({ player: keys.sample(time, true) });
    judge.step(p, signals);
    return { signals, data: instruments(signals, p) };
  }
  return { tick, sim, judge, p, keys };
}

describe('silent flight on the physical panel', () => {
  it('does not flash ignition during a failed bank even when flaps open the propulsion window', () => {
    const { tick } = launch();
    let conflict = 0;
    for (let i = 0; i < 155; i++) {
      const events = i === 0 ? ['W', 'A', 'Space'] : i === 52 ? ['-W', '-A', '-Space'] : [];
      const { data } = tick(...events);
      if (data.carve !== 'released') continue;
      expect(data.flight?.cue).toContain('Y RETRY');
      expect(data.releaseReady).toBe(false);
      expect(data.windowSec).toBe(0);
      conflict++;
    }
    expect(conflict).toBeGreaterThan(40);
  });

  it('retains wave timing only for a matching stall correction at the current angle', () => {
    const { p, tick } = launch();
    const { data } = tick();
    const f = p.flight!;
    const c = f.chorus = new ChorusFlight('practice', 'calibration');
    f.cue = c.energyCue = 'PULL 0.82s';
    const stall = { ...data, hazard: 'STALL' as const, alpha: -0.35 };
    expect(recoveryAction(stall)).toBe('STALL · PULL 0.82s');
    expect(recoveryAction({ ...stall, alpha: 0.4 })).toBe('STALL · NOSE DOWN');
    expect(recoveryAction({ ...stall, alpha: 0 })).toBe('STALL · CENTER STICK');
    expect(recoveryAction({ ...stall, hazard: 'BLACKOUT' })).toBe('G-LOC · STAND BY');
    f.cue = 'RELEASE';
    expect(recoveryAction(stall)).toBe('STALL · NOSE UP');
    f.cue = c.energyCue = 'PUSH 0.17s';
    expect(recoveryAction({ ...stall, alpha: 0.4 })).toBe('STALL · PUSH 0.17s');
    c.glide.exercise = 'ridge';
    expect(recoveryAction({ ...stall, alpha: 0.4 })).toBe('STALL · NOSE DOWN');
  });

  it('keeps signed stall, blackout, wake and terrain corrections on the glass', () => {
    const { tick } = launch();
    const actions: string[] = [];
    for (let i = 0; i < 950; i++) {
      const events = i === 0 ? ['S', 'N'] : i === 240 ? ['-S', 'W'] : [];
      const { data } = tick(...events);
      const action = recoveryAction(data);
      if (action && action !== actions.at(-1)) actions.push(action);
      if (data.recovering && !data.hazard) expect(action).toContain('LEVEL WINGS');
    }
    expect(actions).toContain('STALL · NOSE UP');
    expect(actions.slice(-3)).toEqual(['G-LOC · STAND BY', 'AWAKE · LEVEL WINGS', 'TERRAIN · PULL UP']);
  });
});

function ridge(scope: LoadScope, phase: number, dossier = createDefaultDossier(), retry = false) {
  const { tick, sim, judge, p, keys } = launch(dossier);
  const replay = dossier.chart.qualifications.includes('ridge');
  const events: Record<number, string[]> = {
    0: ['W', 'D'], 72: ['-W', '-D'], 126: ['N'], 150: ['-N'], 318: ['S'], 342: ['-S'],
  };
  let firstBest = -1;
  let loaded = -1;
  let visible = 0;
  for (let i = 0; i < (replay && !retry ? 126 : 500); i++) {
    if (retry && i === 195) {
      expect(retryApproach(sim, judge)).toBe(true);
      keys.clear();
    }
    const { data, signals } = tick(...(events[i] ?? []));
    if (i % 2 !== phase) continue;
    const { controls, omega } = p;
    const steady = !controls.boostRequested && Math.hypot(omega.x, omega.y, omega.z) < 0.4 &&
      Math.max(Math.abs(controls.pitch), Math.abs(controls.roll), Math.abs(controls.yaw)) < 0.35;
    scope.update(data, signals, 'calibration', false, steady);
    if (scope.best && firstBest < 0) firstBest = i;
    if (loaded < 0 && data.carve === 'loaded') loaded = signals.simTime;
    if (replay && data.carve === 'released' && scope.best) {
      // The rolling plot's right edge corresponds to elapsed time since loading.
      const elapsed = signals.simTime - loaded;
      visible = scope.best.time.slice(0, scope.best.count).filter(t => t <= elapsed && t >= elapsed - 6).length;
    }
    if (!replay && data.rating === 7.5) expect(scope.best).toBeUndefined();
  }
  saveChartChanges(p, dossier);
  return { visible, firstBest, chart: dossier.chart };
}

describe('best clean ridge trace', () => {
  it('does not promote the straight flight after Y midway through an exit', () => {
    const scope = new LoadScope();
    expect(ridge(scope, 1, createDefaultDossier(), true).chart.qualifications).toEqual([]);
    expect(scope.best).toBeUndefined();
  });

  it.each([1, 0])('discards an interrupted earned ridge at 60 Hz phase %i', phase => {
    const scope = new LoadScope();
    const dossier = createDefaultDossier();
    dossier.chart.qualifications.push('ridge');
    expect(ridge(scope, phase, dossier, true).firstBest).toBe(-1);
    expect(scope.best).toBeUndefined();
    expect(dossier.chart.qualifications).toEqual(['ridge']);
  });

  it('records a coached replay only after the judged exit and keeps it across retries', () => {
    const scope = new LoadScope();
    const dossier = createDefaultDossier();
    dossier.chart.qualifications.push('ridge');
    const { tick, sim, judge, p } = launch(dossier);
    for (let i = 0; i < 100; i++) tick();
    expect(retryApproach(sim, judge)).toBe(true);
    let ignite = Infinity, lower = Infinity;
    for (let i = 0; i < 1200; i++) {
      const cue = p.flight!.cue;
      if (cue === 'TAP N · BOOST') ignite = Math.min(ignite, i + 24);
      if (cue === 'LOWER NOSE GENTLY') lower = Math.min(lower, i + 24);
      const events = i === 120 ? ['W', 'A'] : i === 210 ? ['-W', '-A']
        : i === ignite ? ['N'] : i === ignite + 24 ? ['-N']
        : i === lower ? ['S'] : i === lower + 35 ? ['-S'] : [];
      const { data, signals } = tick(...events);
      if (i % 4 !== 3) continue;
      scope.update(data, signals, 'calibration', false);
      if (p.flight!.cue === 'PRACTICE · CLEAN RIDGE') break;
      expect(scope.best).toBeUndefined();
    }
    expect(p.flight!.cue).toBe('PRACTICE · CLEAN RIDGE');
    const ref = scope.best;
    expect(ref).toBeDefined();
    ridge(scope, 1, dossier, true);
    expect(scope.best).toBe(ref);
  });

  it.each([0, 1])('shows the completed trace during the next release at 60 Hz phase %i', phase => {
    const scope = new LoadScope();
    const dossier = createDefaultDossier();
    expect(ridge(scope, phase, dossier).chart.qualifications).toEqual(['ridge']);
    const reference = scope.best;
    expect(reference).toBeDefined();
    expect(ridge(scope, phase, dossier).visible).toBeGreaterThan(10);
    expect(scope.best).toBe(reference);
  });
});
