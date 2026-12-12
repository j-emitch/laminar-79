import { describe, expect, it } from 'vitest';
import { region, transfer } from '../src/campaign/expedition';
import { retryApproach } from '../src/campaign/flightLessons';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, GRAVITY, type CraftSpawnConfig } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { flightOf, QUALIFICATIONS, qualifyFlight, type FlightWorld } from '../src/sim/flightMastery';
import { bodyAxes, qFromAxisAngle, vDot, vec3, vScale, vSub } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';

function expedition(world: FlightWorld, spawn: Partial<CraftSpawnConfig> = {}) {
  const enc = region(world);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...enc, encounterId: world, expedition: true, spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
      upgrades: { governorStripped: false, harmonicCapacitor: false, vortexSculptor: false, counterRotatingRotor: false },
      ...spawn,
    }],
  });
  const judge = new FlightJudge();
  const tick = (keys: Partial<RawKeyState> = {}) => {
    const signals = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...keys } });
    judge.step(sim.getPlayer()!, signals);
    return signals;
  };
  return { sim, tick, retry: () => retryApproach(sim, judge) };
}

describe('Seat exposure between physics samples', () => {
  it('lets the pilot recover when retrying one tick earlier without skipping the last load', () => {
    const { sim, tick, retry } = expedition('calibration');
    for (let i = 0; i <= 486; i++) {
      tick({ throttleUp: true, boost: true, pitchUp: i >= 420 });
    }
    const before = sim.getPlayer()!.aero.cerebralPerfusion!;
    expect(retry()).toBe(true);
    const next = tick();
    expect(next.playerGlocActive).toBe(false);
    expect(next.playerCerebralPerfusion).toBeLessThan(before);
    expect(next.playerCerebralPerfusion).toBeCloseTo(0.02786, 4);
    expect(tick().playerCerebralPerfusion).toBeGreaterThan(next.playerCerebralPerfusion!);
  });

  it.each([false, true])('charges the final pull sample exactly once with retry = %s', retrying => {
    const { sim, tick, retry } = expedition('calibration');
    const player = sim.getPlayer()!;
    const flight = flightOf(player);
    for (let i = 0; i <= 487; i++) {
      tick({ throttleUp: true, boost: true, pitchUp: i >= 420 });
    }
    const { hullG, pilotG, reserve } = flight;
    expect(pilotG).toBeGreaterThan(14);
    expect(player.aero.glocActive).toBe(false);
    if (retrying) {
      expect(retry()).toBe(true);
      expect(retry()).toBe(true);
      expect(flight).toMatchObject({ hullG, pilotG, reserve });
      expect(player.aero.gLoad).toBe(hullG);
    }
    expect(tick().recentGlocEnter).toBe(true);
    expect(tick().recentGlocEnter).toBe(false);
    expect(retry()).toBe(false);
  });

  it('preserves the suspended seat impulse across a water skip and a practice restart', () => {
    const surface = region('twin_mirrors').terrainConfig.waterLevel!;
    const { sim, tick, retry } = expedition('twin_mirrors', {
      pos: vec3(0, surface + 1.4, 400), vel: vec3(0, -12, -80), autoTrim: false,
    });
    const flight = flightOf(sim.getPlayer()!);
    flight.chart.qualifications.push('ridge');
    expect(tick().recentWaterSplash).toBe(true);
    const { seatShockG, hullG, pilotG, reserve } = flight;
    expect(hullG).toBeGreaterThan(150);
    expect(pilotG).toBeGreaterThan(9);
    expect(retry()).toBe(true);
    expect(flight).toMatchObject({ seatShockG, hullG, pilotG, reserve });
    const next = tick();
    expect(next.playerCerebralPerfusion).toBeLessThan(1);
    expect(flight.seatShockG).toBeLessThan(seatShockG!);
    expect(flight.seatShockG).toBeGreaterThan(7);
    expect(flight.reserve).toBeLessThan(reserve);
  });
});

describe('Overload recovery under reversing controls', () => {
  it.each([
    { held: 20, period: 840, earned: 3, losesControl: false },
    { held: 120, period: 120, earned: 3, losesControl: true },
    { held: 108, period: 120, earned: 2, losesControl: true },
  ])('tracks redout exposure for $held ticks of push per $period ticks', ({ held, period, earned, losesControl }) => {
    const { sim, tick } = expedition('calibration', { tier: 'stardust' });
    const player = sim.getPlayer()!;
    const flight = flightOf(player);
    for (const line of QUALIFICATIONS.slice(0, earned)) qualifyFlight(flight.chart, line);
    let peakRedout = 0, lowest = 0, minPerfusion = 1, blackout = false;
    for (let i = 0; i < 840; i++) {
      const seat = flight.pilotG;
      const s = tick({
        throttleUp: true, boost: true,
        pitchDown: i >= 420 && (i - 420) % period < held,
      });
      peakRedout = Math.max(peakRedout, s.playerRedout!);
      lowest = Math.min(lowest, flight.pilotG);
      minPerfusion = Math.min(minPerfusion, s.playerCerebralPerfusion!);
      if (s.recentGlocEnter) {
        expect(seat).toBeLessThan(-7.5);
        expect(player.aero.boostActive).toBe(false);
        blackout = true;
        break;
      }
    }
    expect(flight.seatShockG ?? 0).toBe(0);
    expect(peakRedout).toBeGreaterThan(0.8);
    expect(lowest).toBeLessThan(-8);
    expect(minPerfusion).toBe(losesControl ? 0 : 1);
    expect(blackout).toBe(losesControl);
  });

  it.each([1, 2, 3])('gives Stardust a flown recovery before impact with %i qualifications', earned => {
    const { sim, tick } = expedition('calibration', { tier: 'stardust' });
    const player = sim.getPlayer()!;
    const flight = flightOf(player);
    for (const line of QUALIFICATIONS.slice(0, earned)) qualifyFlight(flight.chart, line);
    let blackout = -1, wake = -1, minClearance = Infinity, waiting = 0;
    for (let i = 0; i < 1600; i++) {
      const seat = flight.pilotG;
      // Release everything at 470. Allow half a second after waking to react,
      // then roll out of the departure without assist, retry or a trim reset.
      const s = tick({
        throttleUp: i < 470, boost: i < 470, pitchUp: i >= 420 && i < 470,
        rollRight: wake >= 0 && i - wake > 60 && i - wake <= 150,
      });
      if (s.recentGlocEnter) {
        expect(blackout).toBe(-1);
        blackout = i;
      }
      if (s.playerGlocActive && player._physiology!.glocTimerSec === 0) {
        waiting++;
        expect(seat).toBeGreaterThan(7.5);
      }
      if (s.recentGlocWakeUp) {
        expect(seat).toBeLessThanOrEqual(7.5);
        expect(seat).toBeGreaterThanOrEqual(-2.6);
        wake = i;
      }
      minClearance = Math.min(minClearance, player.aero.agl!);
    }
    expect(blackout).toBeGreaterThan(420);
    expect(waiting).toBeGreaterThan(0);
    expect(wake - blackout).toBeGreaterThanOrEqual(360);
    expect(wake - blackout).toBeLessThan(480);
    expect(minClearance).toBeGreaterThan(30);
    expect(player.aero.glocRecovering).toBe(false);
  });

  it('carries negative exposure and partial reserve through a powered vacuum crossing', () => {
    // Start depleted at altitude. Fly the entire passage without editing the
    // state at the boundary. A steady cruise would refill before arrival.
    const { sim, tick } = expedition('calibration', {
      autoTrim: false, pos: vec3(0, 2350, 0), vel: vec3(0, -20, -150),
      quat: qFromAxisAngle(vec3(1), -0.58),
    });
    const player = sim.getPlayer()!;
    const flight = flightOf(player);
    flight.reserve = 0;
    let maxError = 0, maxRefill = 0;
    for (let i = 0; i < 1000 && flight.transit < 1; i++) {
      const pos = { ...player.pos }, vel = { ...player.vel }, before = flight.reserve;
      const pitchUp = i % 380 < 190;
      tick({ pitchUp, pitchDown: !pitchUp, throttleUp: true, boost: i % 4 === 0 });
      const acceleration = vScale(vSub(player.vel, vel), 1 / FIXED_DT);
      const proper = vSub(acceleration, sim.gravity.sample(pos).accel);
      const measured = vDot(proper, bodyAxes(player.quat).up) / GRAVITY;
      maxError = Math.max(maxError, Math.abs(measured - flight.pilotG));
      maxRefill = Math.max(maxRefill, flight.reserve - before);
    }
    expect(player.flowSample.density).toBe(0);
    expect(maxError).toBeLessThan(1e-9);
    expect(maxRefill).toBeCloseTo(FIXED_DT / 4, 9);
    const { hullG, pilotG, reserve } = flight;
    const redout = player.aero.redoutFactor!;
    expect(reserve).toBeGreaterThan(0);
    expect(reserve).toBeLessThan(0.5);
    expect(pilotG).toBeLessThan(-2.6);
    expect(transfer(sim)?.id).toBe('twin_mirrors');
    const arrival = sim.getPlayer()!;
    expect(flightOf(arrival)).toMatchObject({ hullG, pilotG, reserve });
    expect(arrival.aero.redoutFactor).toBe(redout);
    expect(tick().playerRedout).toBeGreaterThan(redout);
  });

  it.each([30, 45])('requires a real unload before the next %i-tick pull', duration => {
    const { sim, tick } = expedition('calibration');
    const player = sim.getPlayer()!;
    const flight = flightOf(player);
    let exposed = 0, perfusionGain = 0, redout = 0, peak = 0, blackout = false;
    for (let i = 0; i < 725; i++) {
      // Physiology consumes the previous tick. The cradle pays for the new sample.
      const seat = flight.pilotG, reserve = flight.reserve, perfusion = player.aero.cerebralPerfusion!;
      const s = tick({
        throttleUp: true, boost: true,
        pitchUp: (i >= 420 && i < 473) || (i >= 569 && i < 569 + duration),
        pitchDown: i >= 473 && i < 569,
      });
      if (seat < -2.6) {
        exposed++;
        perfusionGain += Math.max(0, s.playerCerebralPerfusion! - perfusion);
      }
      if (flight.pilotG < -2.6) expect(flight.reserve).toBe(reserve);
      peak = Math.max(peak, flight.pilotG);
      redout = Math.max(redout, s.playerRedout!);
      if (s.recentGlocEnter) {
        blackout = true;
        break;
      }
    }
    expect(peak).toBeGreaterThan(15);
    expect(exposed).toBeGreaterThan(70);
    expect(redout).toBe(1);
    expect(perfusionGain).toBe(0);
    expect(blackout).toBe(duration === 45);
  });

  it('holds the wake transition until the seat clears overload, then restores control', () => {
    const { sim, tick } = expedition('calibration');
    const p = sim.getPlayer()!;
    let held = false, woke = false;
    for (let i = 0; i < 1800; i++) {
      const seat = flightOf(p).pilotG;
      const s = tick({
        throttleUp: true, boost: true, pitchUp: i >= 875 && i < 975, pitchDown: i >= 975,
      });
      if (s.recentGlocWakeUp) {
        expect(seat).toBeLessThanOrEqual(7.5);
        expect(seat).toBeGreaterThanOrEqual(-2.6);
        expect(s.playerGlocActive).toBe(false);
        woke = true;
        break;
      }
      if (s.playerGlocActive && p._physiology!.glocTimerSec === 0) {
        expect(s.playerCerebralPerfusion).toBe(0);
        held = true;
      }
    }
    expect(held).toBe(true);
    expect(woke).toBe(true);
  });
});
