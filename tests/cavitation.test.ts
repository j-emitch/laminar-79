import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { pressureMargin, quietLimit, wetDrag } from '../src/sim/cavitation';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';

// Matched one-second coasts in the flat core of Pelagia's 11 m/s jet.
// Set all initial states before the first tick. No spool-down or trim.
function coast(depth: number, speed: number) {
  const world = region('twin_mirrors'), sim = new FluidSimEngine(1979);
  const pos = vec3(0, world.terrainConfig.waterLevel! - depth, 340);
  const vel = vec3(0, 0, -speed - 11);
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', pos, vel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!, f = p.flight!;
  p.controls.throttle = p.controls.throttleLever = 0;
  p.pos = { ...pos };
  p.vel = { ...vel };
  f.medium = 'submerged';
  f.depthM = depth;
  f.bottomClearanceM = pos.y - sim.terrain.heightAt(0, pos.z);
  const pressure = pressureMargin(p, depth, p.aero.localG! * 9.80665);
  for (let i = 0; i < 120; i++) {
    sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent', throttleCut: true } });
  }
  expect(p.controls.throttle).toBe(0);
  expect(f.bottomClearanceM).toBeGreaterThan(6);
  expect(f.medium).toBe('submerged');
  return { speed: -p.vel.z - 11, pressure };
}

it('wets more hull under pressure, charging the deeper coast in drag until speed opens the cavity', () => {
  const shallow = coast(5, 30), deep = coast(23, 30);
  expect(quietLimit(deep.pressure)).toBeGreaterThan(quietLimit(shallow.pressure) + 5);
  expect(deep.speed).toBeLessThan(shallow.speed - .6);
  expect(wetDrag(deep.pressure, 30, 0)).toBeGreaterThan(1.18);
  expect(wetDrag(deep.pressure, 30, 1)).toBe(1);
  expect(wetDrag(shallow.pressure, 30, 0)).toBeCloseTo(1, 2);
  expect(coast(5, 50).speed).toBeCloseTo(coast(23, 50).speed, 2);
});
