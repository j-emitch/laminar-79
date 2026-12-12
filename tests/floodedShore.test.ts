import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { HULL_CLEARANCE } from '../src/sim/depths';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import { surfaceAt } from '../src/sim/swell';

function shore(arrivalTick: number, x = -1280.2, z = -368.8) {
  const sim = new FluidSimEngine(8034), world = region('twin_mirrors');
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, arrivalTick, spawns: [{
    id: 'p', name: 'Pilot', tier: 'sol_drifter', autoTrim: true, isPlayer: true,
    pos: vec3(x, 47.354, z), vel: vec3(0, -6, -64),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  }] });
  const sea = surfaceAt(sim.terrain, x, z, sim.simTime);
  const bed = sim.terrain.heightAt(x, z);
  const p = sim.getPlayer()!;
  const agl = p.aero.agl!;
  const radar = sim.terrain.sampleForwardProfile(vec3(x, p.pos.y, z + 35), p.vel, 1, 35, false, sim.simTime);
  expect(bed).toBeGreaterThan(sim.terrain.waterHeightAt(x, z));
  expect(radar[0]).toBeCloseTo(-agl, 5);
  const step = () => sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent' } });
  return { p, sea, bed, agl, step };
}

it('skips over a crest flooding a rock above datum and hits the same rock on the ebb', () => {
  const flooded = shore(324);
  expect(flooded.sea.signedDepth).toBeGreaterThan(0);
  expect(flooded.sea.height).toBeCloseTo(44.608, 3);
  expect(flooded.agl).toBeCloseTo(2.746, 3);
  const splash = flooded.step();
  expect(splash.recentWaterSplash).toBe(true);
  expect(splash.recentTerrainScrape).toBe(false);
  expect(flooded.p.aero.agl).toBeCloseTo(HULL_CLEARANCE, 6);
  expect(flooded.p.vel.y).toBeGreaterThan(0);
  const ebb = shore(806);
  expect(ebb.sea.height).toBeLessThan(ebb.bed);
  expect(ebb.agl).toBeCloseTo(5.258, 3);
  expect(ebb.step().recentWaterSplash).toBe(false);
  const strike = ebb.step();
  expect(strike.recentTerrainScrape).toBe(true);
  expect(strike.recentWaterSplash).toBe(false);
});

it('leaves a neighbouring dry face untouched where the shader clips the displaced triangle', () => {
  const { sea, bed, agl, p } = shore(324, -1253.8, -361.2);
  expect(sea.height).toBeGreaterThan(bed + 2);
  expect(sea.signedDepth).toBeLessThan(-.08);
  expect(p.aero.overWater).toBe(false);
  expect(agl).toBeCloseTo(p.pos.y - bed, 6);
});
