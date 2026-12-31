import { expect, it } from 'vitest';
import { cloudShadowUniforms } from '../src/render/cloudShadows';
import { CLOUD_FIELD_SPAN, getClimatePreset, getSharedCloudCells } from '../src/sim/climate';

const span = CLOUD_FIELD_SPAN;
const wrap = (v: number) => v - Math.floor(v / span) * span;
const tile = (v: number) => Math.floor(wrap(v + span / 2) * 8 / span);

it('includes every contributing ellipse at tile boundaries and across the wrap seam', () => {
  const climates = [
    'alpine_mountains', 'tropical_jungle', 'open_ocean', 'arid_desert',
    'grand_traverse', 'volcanic_caldera', 'polar_aurora', 'twilight_ridge',
  ] as const;
  let tested = 0;
  let visits = 0;
  for (const id of climates) {
    const cells = getSharedCloudCells(getClimatePreset(id));
    const { uCloudCells, uCloudBins } = cloudShadowUniforms(cells);
    const check = (x: number, z: number) => {
      let list = uCloudBins.value[tile(x) + 8 * tile(z)];
      let mask = 0;
      while (list > 0) {
        mask |= 1 << ((list & 31) - 1);
        visits++;
        list >>>= 5;
      }
      for (let i = 0; i < uCloudCells.value.length; i++) {
        const cell = uCloudCells.value[i];
        const dx = (wrap(x + span / 2 - cell.x) - span / 2) * cell.z;
        const dz = (wrap(z + span / 2 - cell.y) - span / 2) * cell.w;
        if (cell.z > 0 && dx * dx + dz * dz < 1 && !(mask & (1 << i))) {
          throw new Error(`${id} missed shadow ${i} at (${x}, ${z})`);
        }
      }
      tested++;
    };
    expect(uCloudBins.value).not.toContain(-1);
    for (let i = -8; i <= 8; i++) {
      for (let j = -8; j <= 8; j++) {
        for (const d of [-0.001, 0, 0.001]) check(i * span / 8 + d, j * span / 8 - d);
      }
    }
    for (const cell of cells.slice(0, 24)) {
      check(cell.cx, cell.cz);
      check(cell.cx + cell.radiusX * 1.149, cell.cz);
      check(cell.cx, cell.cz - cell.radiusZ * 1.149);
    }
  }
  expect(visits / tested).toBeLessThan(4);
});

it('handles empty skies and falls back to all cells when more than six cover a tile', () => {
  expect(cloudShadowUniforms([]).uCloudBins.value).toEqual(new Int32Array(64));
  const cell = getSharedCloudCells(getClimatePreset('open_ocean'))[0];
  const index = tile(cell.cx) + tile(cell.cz) * 8;
  const copies = Array(6).fill(cell);
  expect(cloudShadowUniforms(copies).uCloudBins.value[index] >>> 25).toBe(1);
  copies.push(cell);
  expect(cloudShadowUniforms(copies).uCloudBins.value[index]).toBe(-1);
});
