import { expect, it } from 'vitest';
import { flightStepDue, region, transfer } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { SPACE_ALTITUDE } from '../src/sim/passage';

it('admits the next 120 Hz boundary frame despite timestamp rounding and waits on a half frame', () => {
  const now = 25_000;
  const next = now + 1000 / 120;
  const elapsed = (next - now) / 1000;
  expect(elapsed).toBeLessThan(1 / 120);
  expect(flightStepDue(elapsed)).toBe(true);
  expect(flightStepDue(elapsed / 2)).toBe(false);
});

it.each([19, 40, 55])('returns from an orbital diversion at %i s without striking the invisible rim', start => {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  const player = sim.getPlayer()!;
  const flight = flightOf(player);
  const keys = createEmptyRawKeys();
  let peak = 0;
  let descents = 0;
  let entered = Infinity;
  const early = start === 19;
  for (let i = 0; i < (start + 40) * 120; i++) {
    const t = i / 120;
    const { pos, vel } = player;
    const turning = t >= start && t < start + (early ? 2 : 1.8);
    sim.step({ p: { ...keys, throttleMode: 'persistent', throttleUp: true, boost: t > 1 && t < 4,
      pitchUp: t > 1 && t < 2, pitchDown: early
        ? (t >= 14 && t < 16.45) || (t >= 29 && t < 29.2)
        : (t >= 14 && t < 16) || (t >= start + 3 && t < start + 4),
      yawRight: start !== 55 && turning, yawLeft: start === 55 && turning } });
    peak = Math.max(peak, flight.transit);
    if (pos.y >= SPACE_ALTITUDE && player.pos.y < SPACE_ALTITUDE) {
      descents++;
      entered = t;
      const radius = Math.hypot(pos.x, pos.z);
      if (early) {
        expect(radius).toBeLessThan(5900);
        expect(Math.hypot(player.pos.x, player.pos.z)).toBeLessThan(5900);
      } else {
        expect(radius).toBeGreaterThan(4200);
        expect(player.prevPos).toEqual(player.pos);
        expect(Math.hypot(player.pos.x, player.pos.z)).toBeLessThan(3700);
        expect(player.pos.x * player.vel.x + player.pos.z * player.vel.z).toBeLessThan(0);
      }
      expect(player.aero.energyBudget!.constraints).toBe(0);
      expect(flight.seatShockG ?? 0).toBe(0);
      expect(Math.abs(flight.hullG)).toBeLessThan(3);
      expect(Math.hypot(player.vel.x - vel.x, player.vel.z - vel.z)).toBeLessThan(1);
    }
    if (t >= entered) expect(flight.seatShockG ?? 0).toBe(0);
    if (t - entered >= (early ? 12 : 6)) {
      expect(Math.hypot(player.vel.x, player.vel.z)).toBeGreaterThan(75);
      break;
    }
  }
  expect(descents).toBe(1);
  if (early) expect(peak).toBeGreaterThan(0.6);
  else expect(peak).toBe(0.99);
  expect(player.pos.y).toBeLessThan(1100);
  expect(player.flowSample.density).toBeGreaterThan(0);
  expect(flight).toMatchObject({ world: 'calibration', transit: 0, destination: null, chart: { discoveries: [] } });
  expect(transfer(sim)).toBeNull();
}, 15_000);
