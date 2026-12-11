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
