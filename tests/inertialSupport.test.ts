import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, GRAVITY } from '../src/sim/engine';
import { carryFlight, createFlight, flightOf, QUALIFICATIONS, qualifyFlight, supportRating } from '../src/sim/flightMastery';
import { stepInertialSupport } from '../src/sim/inertialSupport';
import { bodyAxes, vDot, vScale, vSub, vec3 } from '../src/sim/math';
import { createPilotPhysiologyState, stepPilotPhysiology } from '../src/sim/pilotPhysiology';

const stock = {
  id: 'player', isPlayer: true, name: 'Pilot', tier: 'sol_drifter',
  upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
} as const;

function calibration(tiers: number) {
  const sim = new FluidSimEngine(1979);
  const cal = ENCOUNTERS.find(world => world.id === 'calibration')!;
  sim.initWorld({
    ...cal, encounterId: cal.id,
    spawns: [{ ...stock, autoTrim: true, pos: cal.playerSpawnPos, vel: cal.playerSpawnVel }],
  });
  const player = sim.getPlayer()!;
  const flight = flightOf(player);
  // Only the chart is a fixture. All forces, exposure and controls run through the engine.
  for (const line of QUALIFICATIONS.slice(0, tiers)) qualifyFlight(flight.chart, line);
  return { sim, player, flight };
}

function pull(tiers: number, duration: number, steps: number) {
  const { sim, player, flight } = calibration(tiers);
  const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, throttleUp: true, boost: true };
  let peak = 0, minimum = 1, minReserve = 1, minPerfusion = 1, redout = 0;
  let blackout = -1, wake = -1;
  let sample;
  for (let tick = 0; tick < steps; tick++) {
    const pulling = tick >= 420 && tick < 420 + Math.abs(duration);
    keys.pitchUp = pulling && duration > 0;
    keys.pitchDown = pulling && duration < 0;
    const velocity = { ...player.vel };
    const position = { ...player.pos };
    const sig = sim.step({ player: keys });
    if (tick === 472) {
      const acceleration = vScale(vSub(player.vel, velocity), 1 / FIXED_DT);
      const proper = vSub(acceleration, sim.gravity.sample(position).accel);
      const measured = vDot(proper, bodyAxes(player.quat).up) / GRAVITY;
      expect(sig.flight).toBe(flight);
      expect(sig.playerGLoad).toBeCloseTo(measured, 9);
      expect(player.aero.gLoad).toBe(sig.playerGLoad);
      expect(flight.hullG).toBe(sig.playerGLoad);
      sample = { measured, seat: flight.pilotG, rating: supportRating(flight.chart) };
    }
    if (sig.recentGlocEnter && blackout === -1) blackout = tick;
    if (sig.recentGlocWakeUp && wake === -1) wake = tick;
    peak = Math.max(peak, flight.hullG);
    minimum = Math.min(minimum, flight.hullG);
    minReserve = Math.min(minReserve, flight.reserve);
    minPerfusion = Math.min(minPerfusion, sig.playerCerebralPerfusion!);
    redout = Math.max(redout, sig.playerRedout!);
  }
  if (!sample) throw new Error('Flight ended before sample');
  return { ...sample, peak, minimum, minReserve, minPerfusion, redout, blackout, wake, flight };
}

describe('Signed acceleration and limited pilot protection', () => {
  it('measures the same boosted pull on all four charts and passes overload on to the seat', () => {
    const runs = [0, 1, 2, 3].map(tiers => pull(tiers, 50, 640));
    expect(runs.map(run => run.rating)).toEqual([7.5, 9, 12, 15]);
    for (const [i, run] of runs.entries()) {
      expect(run.measured).toBeCloseTo(15.12052, 3);
      expect(run.seat).toBeCloseTo(run.measured - (run.rating - 7.5), 6);
      expect(run.blackout).toBe(-1);
      expect(run.minReserve).toBeLessThan(0.8);
      expect(run.flight.reserve).toBeGreaterThan(run.minReserve);
      if (i > 0) expect(run.minPerfusion).toBeGreaterThan(runs[i - 1].minPerfusion);
    }
  });

  it('changes who stays conscious on a longer hold, then exhausts even the highest rating', () => {
    const stockRun = pull(0, 80, 600);
    const protectedRun = pull(3, 80, 600);
    expect(stockRun.blackout).toBeGreaterThan(472);
    expect(protectedRun.blackout).toBe(-1);
    expect(protectedRun.peak).toBeGreaterThan(16);
    const sustained = pull(3, 140, 940);
    expect(sustained.peak).toBeGreaterThan(20);
    expect(sustained.minReserve).toBe(0);
    expect(sustained.blackout).toBeGreaterThan(stockRun.blackout);
    expect(sustained.wake).toBeGreaterThan(sustained.blackout);
  });

  it('leaves negative loads and redout intact even with full support', () => {
    const run = pull(3, -50, 560);
    expect(run.minimum).toBeLessThan(-10);
    expect(run.seat).toBeCloseTo(run.measured, 10);
    expect(run.redout).toBeGreaterThan(0.8);
    expect(run.minReserve).toBe(1);
  });

  it('stops recharging when a push through zero g becomes a negative load', () => {
    const { sim, flight } = calibration(3);
    const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, throttleUp: true, boost: true };
    let negativeTicks = 0;
    for (let tick = 0; tick < 550; tick++) {
      keys.pitchUp = tick >= 420 && tick < 478;
      keys.pitchDown = tick >= 478 && tick < 523;
      const before = flight.reserve;
      sim.step({ player: keys });
      if (flight.hullG <= -1) {
        expect(before).toBeLessThan(1);
        expect(flight.reserve).toBe(before);
        negativeTicks++;
      }
    }
    expect(negativeTicks).toBeGreaterThan(5);
  });

  it('reads near zero in free fall even under strong ambient gravity', () => {
    const sim = new FluidSimEngine();
    sim.initWorld({
      encounterId: 'fall', title: '', subtitle: '', bpm: 120, shearLayers: [], thermals: [],
      planetarySystem: { ...sim.gravity.system, surfaceGravity: 12.6 },
      spawns: [{ ...stock, pos: vec3(0, 600, 0), vel: vec3() }],
    });
    const p = sim.getPlayer()!;
    p.controls.throttle = p.controls.throttleLever = 0;
    const sig = sim.step({});
    expect(sig.playerLocalG).toBeGreaterThan(1.25);
    expect(sig.playerGLoad).toBeCloseTo(0, 1);
    expect(sig.flight?.pilotG).toBe(sig.playerGLoad);
  });

  it('reacts to a new rating in flight and preserves exhaustion through a handoff and boost taps', () => {
    const { flight, sim, player } = calibration(0);
    for (const line of QUALIFICATIONS) {
      qualifyFlight(flight.chart, line);
      stepInertialSupport(flight, 18, FIXED_DT);
      expect(flight.pilotG).toBeCloseTo(18 - (supportRating(flight.chart) - 7.5));
    }
    for (let i = 0; i < 120; i++) stepInertialSupport(flight, 15, FIXED_DT);
    expect(flight.reserve).toBe(0);
    expect(flight.pilotG).toBe(15);
    stepInertialSupport(flight, -8, FIXED_DT);
    expect(flight.reserve).toBe(0);
    player.flight = carryFlight(flight, 'twin_mirrors');
    for (let i = 0; i < 12; i++) sim.step({ player: { ...createEmptyRawKeys(), boost: i % 2 === 0 } });
    expect(player.flight.reserve).toBeGreaterThan(0);
    expect(player.flight.reserve).toBeLessThan(0.03);
    for (let i = 0; i < 490; i++) stepInertialSupport(player.flight, 1, FIXED_DT);
    expect(player.flight.reserve).toBe(1);
  });

  it('keeps responding above 14 g and below −6 g, with corrupt reserve failing empty', () => {
    function expose(gLoad: number) {
      return stepPilotPhysiology(createPilotPhysiologyState(), {
        dt: FIXED_DT, bankRad: 0, aglM: 300, decohered: false, gLoad,
      });
    }
    expect(expose(21).cerebralPerfusion).toBeLessThan(expose(15).cerebralPerfusion);
    expect(expose(-10).redoutFactor).toBeGreaterThan(expose(-6).redoutFactor);
    const flight = createFlight();
    qualifyFlight(flight.chart, 'ridge');
    flight.reserve = NaN;
    stepInertialSupport(flight, 10, FIXED_DT);
    expect(flight.reserve).toBe(0);
    expect(flight.pilotG).toBe(10);
  });
});
