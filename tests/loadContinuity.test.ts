import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { retryApproach } from '../src/campaign/flightLessons';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { vec3 } from '../src/sim/math';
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
