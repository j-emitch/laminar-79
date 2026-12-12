import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { instruments, routeLabel } from '../src/cockpit/flightInstruments';
import { LoadScope } from '../src/cockpit/loadScope';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { createFlight, qualifyFlight, type FlightState } from '../src/sim/flightMastery';

function launch() {
  const sim = new FluidSimEngine(1979);
  const enc = ENCOUNTERS[0];
  sim.initWorld({
    ...enc, encounterId: enc.id,
    spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter',
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, autoTrim: true,
    }],
  });
  return sim;
}

describe('Physical flight instruments', () => {
  it('tracks a real pull on the stock craft, without treating gravity as seat load', () => {
    const sim = launch();
    const p = sim.getPlayer()!;
    const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, pitchUp: true, rollRight: true };
    const scope = new LoadScope();
    let peak = 0;
    for (let tick = 0; tick < 160; tick++) {
      const signals = sim.step({ player: keys }, FIXED_DT);
      const data = instruments(signals, p);
      expect(data.hull).toBeCloseTo(p.aero.gLoad);
      // A legacy capacitor may prime mid-pull. This is not a release edge.
      expect(data.carve).not.toBe('released');
      peak = Math.max(peak, data.hull);
      scope.update(data, signals, 'calibration', false);
    }
    expect(peak).toBeGreaterThan(3);
    expect(scope.best).toBeUndefined();
    expect(scope.live.count).toBe(40);
  });

  it('does not flash release on a primed legacy capacitor or repeated boost taps', () => {
    const sim = launch();
    const p = sim.getPlayer()!;
    const keys = { ...createEmptyRawKeys(), pitchUp: true, rollRight: true, boost: false };
    for (let tick = 0; tick < 135; tick++) {
      keys.boost = [53, 83, 113].some(start => tick >= start && tick < start + 12);
      const signals = sim.step({ player: keys }, FIXED_DT);
      expect(instruments(signals, p).carve).not.toBe('released');
    }
    const signals = sim.step({}, FIXED_DT);
    signals.flight = undefined;
    p.flight = undefined;
    p.aero.whipPrimed = true;
    expect(instruments(signals, p).carve).toBe('ready');
    p.flight = createFlight();
    p.flight.carve = 'released';
    expect(instruments(signals, p).carve).toBe('released');
  });

  it('reads the live contract, including zero reserve and negative g, with an honest legacy fallback', () => {
    const signals = launch().step({}, FIXED_DT);
    signals.flight = undefined;
    signals.playerLocalG = 0.3;
    signals.playerGLoad = -3;
    expect(instruments(signals)).toMatchObject({ hull: -3, seat: -3, rating: null, reserve: null, hazard: 'NEGATIVE G' });
    const f = createFlight();
    signals.flight = f;
    f.hullG = 16.7;
    f.pilotG = 5;
    f.reserve = 0;
    qualifyFlight(f.chart, 'ridge');
    qualifyFlight(f.chart, 'breach');
    qualifyFlight(f.chart, 'binary');
    expect(instruments(signals)).toMatchObject({ hull: 16.7, seat: 5, rating: 15, reserve: 0, hazard: '' });
    f.pilotG = 8;
    expect(instruments(signals).hazard).toBe('EASE LOAD');
  });

  it('substitutes seabed clearance through entry, dive and breach, then restores air warnings', () => {
    const signals = launch().step({}, FIXED_DT);
    const f = createFlight('twin_mirrors');
    signals.flight = f;
    signals.playerTerrainWarn = signals.playerStalled = true;
    signals.playerAgl = 0;
    f.depthM = 33;
    for (const medium of ['entering', 'submerged', 'breaching'] as const) {
      f.medium = medium;
      f.bottomClearanceM = null;
      expect(instruments(signals)).toMatchObject({ clearance: null, depth: 33, hazard: '', stalled: false });
      f.bottomClearanceM = 12;
      expect(instruments(signals).hazard).toBe('');
      f.bottomClearanceM = 0;
      expect(instruments(signals).hazard).toBe('SEABED');
    }
    f.medium = 'air';
    f.destination = 'roche_slingshot';
    f.transit = 0.46;
    expect(routeLabel(f)).toBe('→ ORION 46%');
    expect(instruments(signals).hazard).toBe('');
    f.transit = 0;
    expect(instruments(signals).hazard).toBe('TERRAIN');
  });

  it('captures an earned non-carve qualification but never a chart loaded on restart', () => {
    const signals = launch().step({}, FIXED_DT);
    const f = createFlight('twin_mirrors');
    signals.flight = f;
    qualifyFlight(f.chart, 'ridge');
    const scope = new LoadScope();
    const frame = () => {
      signals.simTime += 0.05;
      scope.update(instruments(signals), signals, f.world, false);
    };
    frame();
    f.hullG = 9;
    f.pilotG = 4;
    frame();
    expect(scope.best).toBeUndefined();
    f.hullG = f.pilotG = 1;
    qualifyFlight(f.chart, 'breach');
    frame();
    expect(scope.best?.hull[1]).toBe(9);
    expect(scope.best?.seat[1]).toBe(4);
    const ref = scope.best;
    signals.simTime = 0;
    frame();
    expect(scope.live.count).toBe(1);
    expect(scope.best).toBe(ref);
  });

  it('holds only the cleanest completed line per region, rejecting shortcuts, impacts and blackout', () => {
    const signals = launch().step({}, FIXED_DT);
    const f = createFlight('free_flight');
    signals.flight = f;
    const scope = new LoadScope();
    const step = (carve: FlightState['carve'], g = 1, region = 'ridge') => {
      f.carve = carve;
      f.hullG = f.pilotG = g;
      signals.simTime += 0.05;
      scope.update(instruments(signals), signals, region, false);
    };
    const settle = () => { for (let i = 0; i < 18; i++) step('ready'); };
    const pass = (g: number) => {
      step('loaded', g);
      step('released', 2);
      step('exit');
      settle();
    };
    step('loaded', 4);
    step('exit');
    settle();
    expect(scope.best).toBeUndefined();
    for (const key of ['recentTerrainScrape', 'recentGlocEnter', 'recentWaterSplash'] as const) {
      step('loaded', 5);
      step('released', 3);
      signals[key] = true;
      step('exit');
      signals[key] = false;
      settle();
      expect(scope.best).toBeUndefined();
    }
    pass(5);
    const first = scope.best;
    expect(first).toBeDefined();
    pass(6);
    expect(scope.best).toBe(first);
    pass(4);
    expect(scope.best).not.toBe(first);
    step('ready', 1, 'breach');
    expect(scope.best).toBeUndefined();
    step('ready');
    expect(scope.best).toBeDefined();
  });
});
