import { bakeLavaVeins } from '../src/render/lavaVeins';
import { describe, expect, it } from 'vitest';
import { buildBasalt } from '../src/render/basalt';
import { courseClearance, getBiomeRoute, trackClearance } from '../src/render/courseClearance';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { basaltColumns } from '../src/sim/surface/basalt';
import { getClimatePreset } from '../src/sim/climate';
import { getClimateIdForBiome, getTerrainPreset, TerrainField } from '../src/sim/terrain';

describe('Vulcan lava beds', () => {
  const biome = 'obsidian_caldera';
  const climate = getClimatePreset(getClimateIdForBiome(biome));
  for (const Field of [TerrainField, RegionTerrain]) {
    it('preserves both routes, ramps, berths and interactive posts on ' + Field.name, () => {
      const terrain = new Field(getTerrainPreset(biome));
      const route = courseClearance(terrain), track = trackClearance(terrain, climate);
      const rocks = basaltColumns(terrain);
      const conflicts = new Set<string>();
      for (const { id, obb: b } of rocks) {
        for (let i = -5; i <= 5; ++i) for (let j = -5; j <= 5; ++j) {
          const x = b.cx + (b.rx * b.hx * i + b.fx * b.hz * j) / 5;
          const z = b.cz + (b.rz * b.hx * i + b.fz * b.hz * j) / 5;
          if (!route(x, z, .3) || !track(x, z, .3) || Math.hypot(x, z - 320) < 12 ||
              Math.hypot(x + 35, z - 290) < 5 || Math.hypot(x - 4, z - 288) < 5) conflicts.add(id);
        }
      }
      expect(conflicts).toEqual(new Set());
      expect(rocks.length).toBeGreaterThan(0);
      expect(new Set(rocks.map(r => r.id)).size).toBe(rocks.length);
    });
  }
  it('seats each cap on the playable wall and batches the whole bed', () => {
    const terrain = new RegionTerrain(getTerrainPreset(biome));
    const rocks = basaltColumns(terrain);
    const bed = buildBasalt(terrain)!;
    try {
      const { geometry, children } = bed.columns;
      expect(children).toHaveLength(1);
      const pos = geometry.getAttribute('position');
      const normal = geometry.getAttribute('normal');
      expect(pos.count / 3).toBeLessThan(15_000);
      const caps = new Set<string>();
      const key = (x: number, y: number, z: number) => [x, y, z].map(Math.fround).join(',');
      for (let i = 0; i < pos.count; ++i) {
        if (normal.getY(i) > .999) caps.add(key(pos.getX(i), pos.getY(i), pos.getZ(i)));
      }
      for (const r of rocks) {
        expect(r.isWallRunnable && r.isClimbable).toBe(true);
        expect(caps.has(key(r.x, r.deckY, r.z)), r.id).toBe(true);
      }
      bed.update(0, 920, 0, 0, 0, 0);
      expect(bed.columns.visible).toBe(false);
      bed.update(-25, 117, 287, 6, -3, -2);
      expect(bed.columns.visible && children[0].visible).toBe(true);
    } finally {
      bed.dispose();
    }
  });
  it('allocates nothing in the other regions', () => {
    const terrain = new TerrainField(getTerrainPreset('aurora_fjord'));
    expect(buildBasalt(terrain)).toBeUndefined();
    expect(basaltColumns(terrain)).toEqual([]);
  });
});

it('roots subpixel lava veins at each live outlet with cooled borders and no grid repeat', () => {
  const terrain = new RegionTerrain(getTerrainPreset('obsidian_caldera'));
  const outlets = getBiomeRoute(terrain)!.pieces.filter(p => p.kind === 'thermal_vent');
  expect(outlets.length).toBeGreaterThan(2);
  const { map, bounds } = bakeLavaVeins(terrain)!;
  const { width, height } = map.image;
  const data = map.image.data;
  if (!(data instanceof Uint8Array)) throw new Error('Expected two 8-bit channels per texel');
  expect(map.generateMipmaps).toBe(true);
  expect(data.byteLength).toBeLessThan(1200 * 1024);
  for (const p of outlets) {
    const x = Math.floor((p.x - bounds.x) * bounds.z * width);
    const y = Math.floor((p.z - bounds.y) * bounds.w * height);
    expect(data[2 * (y * width + x)], p.id).toBeGreaterThan(35);
  }
  let hot = 0, crust = 0, edge = 0;
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const k = 2 * (j * width + i);
    if (data[k]) hot++;
    if (data[k + 1]) crust++;
    if (!i || !j || i === width - 1 || j === height - 1) edge += data[k] + data[k + 1];
  }
  expect(edge).toBe(0);
  expect(hot).toBeGreaterThan(500);
  expect(crust).toBeGreaterThan(hot);
  expect(hot).toBeLessThan(.06 * width * height);
  map.dispose();
  expect(bakeLavaVeins(new TerrainField(getTerrainPreset('aurora_fjord')))).toBeUndefined();
});
