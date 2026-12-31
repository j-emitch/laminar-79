import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import {
  basinSteps, buildWaterGrid, TERRAIN_CENTER_X, TERRAIN_CENTER_Z, TERRAIN_SEGMENTS, TERRAIN_SPAN,
} from '../src/render/environmentBuilders';
import { finishSampling } from '../src/render/sampling';
import { getClimatePreset } from '../src/sim/climate';
import { radialClusterCoord } from '../src/sim/swell';
import { TerrainField } from '../src/sim/terrain';

it('shares inland samples before rounding, preserving foam and current thresholds', () => {
  const field = new TerrainField(region('calibration').terrainConfig);
  const climate = getClimatePreset('alpine_mountains');
  const half = TERRAIN_SPAN / 2;
  let inside = 0;
  field.heightAt = (x, z) => {
    if (Math.abs(x - TERRAIN_CENTER_X) <= half && Math.abs(z - TERRAIN_CENTER_Z) <= half) inside++;
    return climate.waterLevel - .35 + (x > 0 ? 1e-8 : -1e-8);
  };
  field.riverMaskAt = (_x, z) => .08 + (z > 0 ? 1e-10 : -1e-10);
  const { land, water } = finishSampling(basinSteps(field, climate));
  expect(inside).toBe((TERRAIN_SEGMENTS + 1) ** 2);
  const separate = buildWaterGrid(field, climate);
  if (!water || !separate) throw Error('Missing inland grid');
  for (const [name, attribute] of Object.entries(water.attributes)) {
    const reference = separate.getAttribute(name).array;
    expect(attribute.array.every((value, i) => value === reference[i]), name).toBe(true);
  }
  land.dispose();
  water.dispose();
  separate.dispose();
});

it('matches directional horizon samples at interior, seam and off-grid points', () => {
  const field = new TerrainField(region('calibration').terrainConfig);
  const climate = { ...getClimatePreset('alpine_mountains'), sunDir: { x: -.8, y: .15, z: .6 } };
  const height = (x: number, z: number) => 100 * Math.sin(x * .007 + z * .012) + 60 * Math.cos(x * .029);
  field.heightAt = height;
  const { land, water } = finishSampling(basinSteps(field, climate));
  const position = land.getAttribute('position');
  const visibility = land.getAttribute('aSunVis');
  const stride = TERRAIN_SEGMENTS + 1;
  const half = TERRAIN_SPAN / 2;
  // Locate each sample independently by bisecting the original axis.
  function at(s: number) {
    let lo = -1, hi = 1;
    for (let step = 0; step < 40; step++) {
      const mid = (lo + hi) / 2;
      if (radialClusterCoord(mid) < s) lo = mid;
      else hi = mid;
    }
    return (lo + 1) * TERRAIN_SEGMENTS * .5;
  }
  function sample(x: number, z: number) {
    const sx = (x - TERRAIN_CENTER_X) / half, sz = (z - TERRAIN_CENTER_Z) / half;
    if (Math.max(Math.abs(sx), Math.abs(sz)) > 1) return height(x, z);
    const fx = at(sx), fz = at(sz);
    const i = Math.floor(fx), j = Math.floor(fz);
    const row = (n: number) => position.getY(n * stride + i) * (1 - fx + i) +
      position.getY(n * stride + i + 1) * (fx - i);
    return row(j) * (1 - fz + j) + row(j + 1) * (fz - j);
  }
  const axis = [0, 1, 7, 29, 61, 98, 127, 128, 158, 212, 250, 255, TERRAIN_SEGMENTS];
  let worst = 0;
  for (const j of axis) for (const i of axis) {
    const k = j * stride + i;
    const x = position.getX(k), y = position.getY(k), z = position.getZ(k);
    let occlusion = 0;
    for (const d of [22, 54, 102, 174, 278, 425]) {
      const h = sample(x - .8 * d, z + .6 * d);
      occlusion = Math.min(1, Math.max(occlusion, (h - y - .15 * d) / (5.5 + .082 * d)));
      if (occlusion >= .99) break;
    }
    worst = Math.max(worst, Math.abs(1 - .85 * occlusion - visibility.getX(k)));
  }
  expect(worst).toBeLessThan(.0001);
  land.dispose();
  water?.dispose();
});
