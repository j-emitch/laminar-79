import { BufferAttribute, BufferGeometry, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { COAST, coastalPatch } from '../src/render/coastalPatch';
import { getBiomeRoute } from '../src/render/courseClearance';
import { buildDepthScenery } from '../src/render/depthScenery';
import { PIER_LIMIT, pierBreaks, RIVER_PATCH, riverWaterPatch } from '../src/render/riverWaterPatch';
import { groundProbe } from '../src/render/terrainShelter';
import { getWaterWaveProfile } from '../src/sim/surface/waterWavesData';
import { getTerrainPreset, TerrainField } from '../src/sim/terrain';

function river(land?: BufferGeometry, shoal?: BufferGeometry) {
  const grid = new PlaneGeometry(480, 480, 24, 24).rotateX(-Math.PI / 2);
  if (shoal) grid.translate(100, 24, 290);
  const n = grid.getAttribute('position').count;
  grid.setAttribute('aSignedDepth', new BufferAttribute(new Float32Array(n).fill(13), 1));
  for (const name of ['aShoreDist', 'aRiverMask', 'aSwell']) {
    grid.setAttribute(name, new BufferAttribute(new Float32Array(n).fill(1), 1));
  }
  grid.setAttribute('aFlowDir', new BufferAttribute(new Float32Array(n * 2), 2));
  const original = grid.index!;
  const water = new Mesh(grid, new ShaderMaterial());
  const resources: Array<{ dispose(): void }> = [];
  const update = riverWaterPatch(water, resources, land, shoal)!;
  const patch = water.getObjectByName(RIVER_PATCH) as Mesh<BufferGeometry>;
  return { water, grid, original, patch, update, resources };
}

it('limits the crest response to exposed delta piers at their resolved deck heights', () => {
  const terrain = new TerrainField({ biome: 'calypso_canyon' });
  const level = terrain.config.waterLevel!;
  const swell = getWaterWaveProfile('calypso_canyon').maxAmplitude;
  const low = getBiomeRoute(terrain)!.pieces.filter(p => p.kind === 'ledge' && p.deckY - level <= swell);
  const { uPierBounds, uPierFreeboard } = pierBreaks(terrain, level, swell);
  expect(low.length).toBeGreaterThan(0);
  expect(low.length).toBeLessThanOrEqual(PIER_LIMIT);
  expect(Math.min(...low.map(p => p.deckY - level))).toBeLessThan(1);
  for (const [i, p] of low.entries()) {
    const box = uPierBounds.value.subarray(4 * i, 4 * i + 4);
    expect(box[0]).toBeCloseTo(p.x);
    expect(box[1]).toBeCloseTo(p.z);
    expect(box[2]).toBeCloseTo(p.width / 2);
    expect(box[3]).toBeCloseTo(p.depth / 2);
    expect(uPierFreeboard.value[i]).toBeCloseTo(p.deckY - level);
  }
  expect(uPierBounds.value.slice(4 * low.length).every(v => v === 0)).toBe(true);
  const tarn = new TerrainField({ biome: 'aurelia_mesa' });
  expect(pierBreaks(tarn, level, swell).uPierBounds.value.every(v => v === 0)).toBe(true);
});

it('samples an isolated delta crest once, then uses the same bed for water and the underwater view', () => {
  const terrain = new TerrainField(getTerrainPreset('calypso_canyon'));
  const height = (x: number, z: number) => 17 + 8 * Math.max(0, 1 - ((x - 100) ** 2 + (z - 290) ** 2) / 100) ** 2;
  const sample = vi.spyOn(terrain, 'heightAt').mockImplementation(height);
  const base = new PlaneGeometry(480, 480, 48, 48).rotateX(-Math.PI / 2).translate(100, 0, 290);
  const pos = base.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
  base.setAttribute('aDetail', new BufferAttribute(new Float32Array(pos.count * 4), 4));
  const mesh = new Mesh(base, new ShaderMaterial());
  const old = base.index!, snapshot = old.array.slice();
  const resources: Array<{ dispose(): void }> = [];
  const follow = coastalPatch(terrain, mesh, resources);
  const local = mesh.getObjectByName(COAST) as Mesh<BufferGeometry>;
  expect(follow).toBeUndefined();
  expect(local.geometry.drawRange.count).toBe(800 * 3);
  // The outer row and coarse samples are borrowed from the prepared bed.
  expect(sample.mock.calls.length).toBeLessThanOrEqual(19 * 19 - 9);
  expect(old.array.length).toBe(snapshot.length);
  expect(old.array.every((index, k) => index === snapshot[k])).toBe(true);
  const surface = groundProbe(local.geometry)!;
  expect(surface(100, 290)?.y).toBeCloseTo(25);
  expect(surface(102.5, 290)?.y).toBeCloseTo(height(102.5, 290));
  expect(surface(120, 290)?.y).toBeCloseTo(17);
  const rows = local.geometry.getAttribute('position');
  expect(rows.getZ(11 * 21) - rows.getZ(10 * 21)).toBeLessThan(0.5);
  for (let j = 1; j < 21; j++) {
    expect(rows.getZ(j * 21)).toBeGreaterThan(rows.getZ((j - 1) * 21));
  }

  const { water, patch, update, resources: wave } = river(base, local.geometry);
  sample.mockClear();
  update({ x: 100, z: 290, y: 25 });
  const p = patch.geometry.getAttribute('position');
  const k = Array.from({ length: p.count }, (_, i) => i).find(i => p.getX(i) === 102.5 && p.getZ(i) === 290);
  expect(k).toBeDefined();
  expect(patch.geometry.getAttribute('aSignedDepth').getX(k!)).toBeCloseTo(24 - height(102.5, 290));
  expect(sample).not.toHaveBeenCalled();
  sample.mockRestore();
  const release = vi.spyOn(local.geometry, 'dispose');
  const depth = buildDepthScenery(terrain, mesh, water, new Vector3(0, 1, 0));
  expect((depth.root.getObjectByName(COAST) as Mesh).geometry).toBe(local.geometry);
  depth.dispose();
  expect(release).not.toHaveBeenCalled();
  for (const item of [...resources, ...wave, base, mesh.material, water.geometry, water.material]) item.dispose();
  expect(release).toHaveBeenCalledTimes(1);
});

it('reads the finer riverbed without changing the wave amplitude at shared endpoints', () => {
  const land = new PlaneGeometry(480, 480, 48, 48).rotateX(-Math.PI / 2);
  const pos = land.getAttribute('position');
  for (let k = 0; k < pos.count; k++) pos.setY(k, -3 - 0.1 * pos.getX(k) - 0.04 * pos.getZ(k));
  const { grid, patch, update } = river(land);
  const points = patch.geometry.getAttribute('position');
  const depth = patch.geometry.getAttribute('aSignedDepth');
  const n = Math.sqrt(points.count);
  for (const x of [1, 24, -21]) {
    update({ x, y: 0, z: 2 });
    let err = 0;
    for (let k = 0; k < points.count; k++) {
      const seam = k % n === 0 || k % n === n - 1 || k < n || k >= points.count - n;
      const expected = seam ? 13 : 3 + 0.1 * points.getX(k) + 0.04 * points.getZ(k);
      err = Math.max(err, Math.abs(expected - depth.getX(k)));
    }
    expect(err).toBeLessThan(1e-5);
    expect(grid.getAttribute('aSignedDepth').array.every(v => v === 13)).toBe(true);
  }
});

it('stitches exact coarse endpoints with no open edges when a wave patch moves or retires', () => {
  const { grid, original, patch, update } = river();
  const geometry = patch.geometry;
  const draw = grid.index!;
  const position = geometry.getAttribute('position');
  expect(geometry.drawRange.count).toBe(0);
  for (const [x, z] of [[1, 2], [34, -54], [-55, 66], [1, 2]]) {
    update({ x, y: 1, z });
    expect(geometry.drawRange.count).toBeGreaterThan(0);
    expect(geometry.drawRange.count).toBeLessThan(3600 * 3);
    const edges = new Set<string>();
    const addEdge = (a: number, b: number) => {
      if (!edges.delete(b + ',' + a)) edges.add(a + ',' + b);
    };
    let area = 0;
    const index = geometry.index!.array;
    for (let k = 0; k < index.length; k += 3) {
      const a = index[k], b = index[k + 1], c = index[k + 2];
      const dx = position.getX(b) - position.getX(a);
      const dz = position.getZ(b) - position.getZ(a);
      const da = dz * (position.getX(c) - position.getX(a)) - dx * (position.getZ(c) - position.getZ(a));
      if (da <= 0) throw Error('Reversed or collapsed wave face');
      area += da * 0.5;
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
    expect(area).toBe(7 * 7 * 20 * 20);
    expect(edges.size).toBe(4 * 7);
    for (const edge of edges) {
      for (const i of edge.split(',').map(Number)) {
        expect(Number.isInteger(position.getX(i) / 20)).toBe(true);
        expect(Number.isInteger(position.getZ(i) / 20)).toBe(true);
      }
    }
    const version = draw.version;
    update({ x, y: 0, z });
    expect(draw.version).toBe(version);
    expect(draw.array).not.toEqual(original.array);
  }
  update({ x: 12, y: 90, z: 1 });
  expect(geometry.drawRange.count).toBe(0);
  expect(draw.array).toEqual(original.array);
});

it('uses one patch for the underside and the surface and disposes it once', () => {
  const { water, patch, resources } = river();
  const release = vi.spyOn(patch.geometry, 'dispose');
  const terrain = new TerrainField({ biome: 'calypso_canyon' });
  const depth = buildDepthScenery(terrain, new Mesh(), water, new Vector3(0, 1, 0));
  const underside = depth.root.getObjectByName(RIVER_PATCH) as Mesh;
  expect(underside.geometry).toBe(patch.geometry);
  depth.dispose();
  expect(release).not.toHaveBeenCalled();
  resources.forEach(asset => asset.dispose());
  expect(release).toHaveBeenCalledOnce();
});
