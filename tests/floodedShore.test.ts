import { expect, it } from 'vitest';
import { Mesh, Raycaster, ShaderMaterial, Vector3 } from 'three';
import { COAST } from '../src/render/coastalPatch';
import { buildDepthScenery } from '../src/render/depthScenery';
import { buildHyperRealTerrain, buildHyperRealWater } from '../src/render/environmentBuilders';
import { region } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { HULL_CLEARANCE } from '../src/sim/depths';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import { surfaceAt } from '../src/sim/swell';

// Follow the same crests on the slower local wave clock. For example
// the rock at x = −1280.2 m now floods to 44.608 m at tick 357.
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
  return { sim, p, sea, bed, agl, step };
}

it('skips over a crest flooding a rock above datum and hits the same rock on the ebb', () => {
  const flooded = shore(357);
  expect(flooded.sea.signedDepth).toBeGreaterThan(0);
  expect(flooded.sea.height).toBeCloseTo(44.608, 3);
  expect(flooded.agl).toBeCloseTo(2.746, 3);
  const splash = flooded.step();
  expect(splash.recentWaterSplash).toBe(true);
  expect(splash.recentTerrainScrape).toBe(false);
  expect(flooded.p.aero.agl).toBeCloseTo(HULL_CLEARANCE, 6);
  expect(flooded.p.vel.y).toBeGreaterThan(0);
  const ebb = shore(995);
  expect(ebb.sea.height).toBeLessThan(ebb.bed);
  expect(ebb.agl).toBeCloseTo(5.258, 3);
  expect(ebb.step().recentWaterSplash).toBe(false);
  const strike = ebb.step();
  expect(strike.recentTerrainScrape).toBe(true);
  expect(strike.recentWaterSplash).toBe(false);
});

it('uncovers a real crest under a negative vertex mask and keeps solid rock dry', () => {
  const { sea, bed, agl, p } = shore(357, -1253.8, -361.2);
  expect(sea.height).toBeGreaterThan(bed + 2);
  expect(sea.signedDepth).toBeLessThan(-.08);
  expect(p.aero.overWater).toBe(true);
  expect(agl).toBeCloseTo(p.pos.y - sea.height, 6);
  const dry = shore(357, -1253.8, -361.75);
  expect(dry.sea.height).toBeLessThan(dry.bed);
  expect(dry.p.aero.overWater).toBe(false);
  expect(dry.agl).toBeCloseTo(dry.p.pos.y - dry.bed, 6);
  const strike = dry.step();
  expect(strike.recentTerrainScrape).toBe(true);
  expect(strike.recentWaterSplash).toBe(false);
});

it('resolves a real splash under a strongly negative vertex mask', () => {
  const sim = new FluidSimEngine(814209), world = region('twin_mirrors');
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, arrivalTick: 405, spawns: [{
    id: 'p', name: 'Pilot', tier: 'sol_drifter', autoTrim: true, isPlayer: true,
    pos: vec3(-1245, 45.769869, -342.48), vel: vec3(0, -7, -62.4),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  }] });
  const signals = sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent' } });
  const p = sim.getPlayer()!, wave = surfaceAt(sim.terrain, p.pos.x, p.pos.z, sim.simTime);
  expect(wave.signedDepth).toBeLessThan(-40);
  expect(wave.height).toBeCloseTo(42.954, 3);
  expect(signals.recentWaterSplash).toBe(true);
  expect(signals.recentTerrainScrape).toBe(false);
  expect(p.pos.y).toBeCloseTo(wave.height + HULL_CLEARANCE, 6);
});

it('renders flooded and exposed cliffs on the same rolling mesh above and below water', () => {
  const { sim } = shore(357);
  const resources: Array<{ dispose(): void }> = [];
  const land = buildHyperRealTerrain(sim.terrain, sim.climate.config, resources);
  const water = buildHyperRealWater(sim.terrain, sim.climate.config, resources)!;
  const shader = water.mesh.material;
  if (!(shader instanceof ShaderMaterial)) throw Error('missing water shader');
  expect(shader.depthTest).toBe(true);
  expect(shader.uniforms.uHasOcean.value).toBe(1);
  expect(shader.fragmentShader).toContain('seaCoverage <= 0.0 && vSignedDepth < -0.08');
  expect(shader.fragmentShader).toContain('max(seaCoverage, smoothstep(-0.08, 0.55, vSignedDepth))');
  expect(shader.fragmentShader).toContain('1.0 - smoothstep(0.25, 0.75, vRiverMask)');
  const depths = buildDepthScenery(sim.terrain, land.mesh, water.mesh, new Vector3(0, 1, 0));
  const patch = land.mesh.getObjectByName(COAST);
  const submerged = depths.root.getObjectByName(COAST);
  if (!(patch instanceof Mesh && submerged instanceof Mesh)) throw Error('missing shared cliff mesh');
  expect(submerged.geometry).toBe(patch.geometry);
  const original = land.mesh.geometry.index!.array.slice();
  for (const [x, z, time] of [
    [-1273, -375.5, 350/120], [-1277.5, -376.625, 350/120],
    [-1280.2, -368.8, 357/120], [-1253.8, -361.2, 357/120], [-1253.8, -361.75, 357/120],
    [-1245, -343, 406/120], [-1254, -352.5, 406/120], [-1253.8, -359, 357/120], [-1280.2, -368.8, 995/120],
  ]) {
    land.update(time, vec3(x, 47, z), 4, 0);
    const ray = new Raycaster(new Vector3(x, 300, z), new Vector3(0, -1, 0));
    const hits = ray.intersectObject(land.mesh, true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(hit => hit.object === patch)).toBe(true);
    const drawn = hits[0].point.y, rock = sim.terrain.heightAt(x, z);
    const face = surfaceAt(sim.terrain, x, z, time);
    expect(Math.abs(drawn - rock)).toBeLessThan(.6);
    expect(drawn < face.height).toBe(rock < face.height);
    expect(sim.terrain.riverMaskAt(x, z)).toBe(0);
    expect(patch.geometry.drawRange.count).toBeLessThanOrEqual(3200 * 3);
  }
  // Move within cells and cross their boundaries. The terrain under the
  // keel must stay analytic on both sides of a partly flooded ledge.
  for (let n = 0; n < 81; n++) {
    const x = -1273 - n * .3, z = -375.5 - n * .125;
    const point = vec3(x, 47, z);
    land.update(350/120, point, 4, 0);
    const ray = new Raycaster(new Vector3(x, 300, z), new Vector3(0, -1, 0));
    const drawn = ray.intersectObject(patch)[0].point.y;
    const rock = sim.terrain.heightAt(x, z);
    expect(Math.abs(drawn - rock)).toBeLessThan(.002);
    const sea = surfaceAt(sim.terrain, x, z, 350/120);
    expect(drawn < sea.height).toBe(rock < sea.height);
  }
  land.update(7, vec3(350, 60, 790), 18, 0);
  expect(patch.geometry.drawRange.count).toBe(0);
  expect(land.mesh.geometry.index!.array.every((n, i) => original[i] === n)).toBe(true);
  depths.dispose();
  resources.forEach(resource => resource.dispose());
});

it('scrapes on the first real outcrop even when a wave would cover the old faceted ledge', () => {
  const sim = new FluidSimEngine(151259), world = region('twin_mirrors');
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, arrivalTick: 349, spawns: [{
    id: 'p', name: 'Pilot', tier: 'sol_drifter', autoTrim: true, isPlayer: true,
    pos: vec3(-1273, 47.95, -374.98), vel: vec3(0, -6, -62.4),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  }] });
  const wave = surfaceAt(sim.terrain, -1273, -375.5, 350/120);
  expect(sim.terrain.heightAt(-1273, -375.5)).toBeGreaterThan(wave.height + .7);
  const signals = sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent' } });
  expect(signals.recentTerrainScrape).toBe(true);
  expect(signals.recentWaterSplash).toBe(false);
});
