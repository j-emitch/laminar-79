import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoubleSide, RGFormat, ShaderMaterial, type Texture } from 'three';
import { disposeBranchAtlas, retainBranchAtlas } from '../src/render/branchAtlas';
import { createAlpinePineGeometry, createCoastalPalmGeometry, createRainforestGeometry } from '../src/render/treeBranches';
import { buildInstancedBiomeProps, disposeEnvironmentStaticCaches, placeBiomeProps } from '../src/render/environmentBuilders';
import { getClimatePreset } from '../src/sim/climate';
import { getFixedDockFootprint, getWorldLandingDocks } from '../src/sim/surface/shoreDocksData';
import { getClimateIdForBiome, getTerrainPreset, TerrainField } from '../src/sim/terrain';

afterEach(disposeEnvironmentStaticCaches);

describe('branch silhouettes', () => {
  it('builds four distinct, porous masks with continuous opaque bark', () => {
    const { texture } = retainBranchAtlas();
    expect(texture.format).toBe(RGFormat);
    expect(texture.generateMipmaps).toBe(true);
    const pixels = texture.image.data as Uint8Array;
    expect(pixels.byteLength).toBeLessThanOrEqual(512 * 1024);
    expect(pixels[1]).toBe(255);
    const count = [0, 0, 0, 0];
    const shaded = [0, 0, 0, 0];
    for (let i = 0; i < pixels.length; i += 2) {
      const tile = i < 512 * 512 ? (i % 1024 < 512 ? 0 : 1) : (i % 1024 < 512 ? 2 : 3);
      if (pixels[i + 1]) count[tile]++;
      if (pixels[i] > 154) shaded[tile]++;
    }
    for (let tile = 0; tile < 4; tile++) {
      expect(count[tile] / 65536).toBeGreaterThan(0.25);
      expect(count[tile] / 65536).toBeLessThan(0.68);
      expect(shaded[tile]).toBeGreaterThan(1000);
    }
    expect(new Set(shaded).size).toBe(4);
    disposeBranchAtlas();
    const rebuilt = retainBranchAtlas();
    expect((rebuilt.texture.image.data as Uint8Array).every((n, i) => n === pixels[i])).toBe(true);
  });

  it('keeps overlapping forest views alive and drops the GPU copy after the last view', () => {
    const a = retainBranchAtlas(), b = retainBranchAtlas();
    expect(a.texture).toBe(b.texture);
    const release = vi.fn();
    a.texture.addEventListener('dispose', release);
    a.dispose();
    a.dispose();
    expect(release).not.toHaveBeenCalled();
    b.dispose();
    expect(release).toHaveBeenCalledTimes(1);
    const next = retainBranchAtlas();
    expect(next.texture).not.toBe(a.texture);
    expect(next.texture.image.data).toBe(a.texture.image.data);
    next.dispose();
  });

  it('leaves space around the entire rotated airstrip for crews on Pelagia', () => {
    const biome = 'saturnia_spires';
    const terrain = new TerrainField(getTerrainPreset(biome));
    const climate = getClimatePreset(getClimateIdForBiome(biome));
    const pad = getWorldLandingDocks(biome, terrain, climate)[0];
    const { widthM, lengthM, yawRad, pos: { x, z } } = pad;
    expect(getFixedDockFootprint(biome)).toEqual({ x, z, widthM, lengthM, yawRad });
    const c = Math.cos(yawRad), s = Math.sin(yawRad);
    const grove = placeBiomeProps(terrain, climate, [])!;
    expect(grove.palms.length).toBeGreaterThan(0);
    for (const tree of [...grove.palms, ...grove.jungleEmergents, ...grove.jungleMidstory]) {
      const dx = tree.x - x, dz = tree.z - z;
      const across = Math.abs(dx * c - dz * s) - widthM / 2;
      const along = Math.abs(dx * s + dz * c) - lengthM / 2;
      expect(Math.max(across, along)).toBeGreaterThanOrEqual(3 + 5 * tree.scale);
    }
  });

  it('retains shadow cutouts on a single instanced draw per near species', () => {
    const terrain = new TerrainField({ biome: 'orrery_lab' });
    const climate = getClimatePreset(getClimateIdForBiome(terrain.config.biome));
    const disposables: { dispose(): void }[] = [];
    const tree = { x: 0, y: 18, z: -320, yaw: 0.2, scale: 1, snowAmt: 0,
      tintR: 0.12, tintG: 0.36, tintB: 0.11 };
    const placements = [tree, { ...tree, x: 18 }];
    try {
      const props = buildInstancedBiomeProps(terrain, climate, [], disposables, {
        pines: placements, palms: placements, jungleEmergents: placements, jungleMidstory: placements,
        sandstoneSpires: [], sandstoneFins: [], sandstoneTalus: [],
      })!;
      expect(props.meshes).toHaveLength(4);
      const first = props.uniformsList[0].uBranchAtlas.value;
      for (const mesh of props.meshes) {
        const mat = mesh.material as ShaderMaterial & { alphaMap: Texture };
        expect(mesh.count).toBe(2);
        expect(mesh.castShadow).toBe(true);
        expect(mat.side).toBe(DoubleSide);
        expect(mat.alphaMap).toBe(first);
        expect(mat.uniforms.uBranchAtlas.value).toBe(first);
        expect(mat.alphaTest).toBeGreaterThan(0);
      }
      const version = first.version;
      props.update(41.1);
      expect(first.version).toBe(version);
    } finally {
      for (const item of disposables) item.dispose();
    }
  });

  it('keeps all nine tree variants inside their triangle budgets with valid indexed vertices', () => {
    const models = [
      [createAlpinePineGeometry(), 166],
      [createCoastalPalmGeometry(), 154],
      [createCoastalPalmGeometry(false), 72],
      [createRainforestGeometry(true, true, true), 140],
      [createRainforestGeometry(true, true), 88],
      [createRainforestGeometry(true, false), 40],
      [createRainforestGeometry(false, true, true), 80],
      [createRainforestGeometry(false, true), 52],
      [createRainforestGeometry(false, false), 24],
    ] as const;
    for (const [geo, budget] of models) {
      const pos = geo.getAttribute('position'), part = geo.getAttribute('aPart');
      const uv = geo.getAttribute('uv'), span = geo.getAttribute('aLeafStyle');
      const index = geo.getIndex()!;
      expect(index.count / 3).toBeLessThanOrEqual(budget);
      expect(pos.count).toBeLessThan(index.count);
      expect(Math.max(...index.array)).toBeLessThan(pos.count);
      for (const attr of Object.values(geo.attributes)) {
        expect(attr.count).toBe(pos.count);
        expect(attr.array.every(Number.isFinite)).toBe(true);
      }
      expect(uv.array.every(t => t >= 0 && t <= 1)).toBe(true);
      let roots = 0, tips = 0;
      // Each of the two wings shares the flex root and tip on its axis.
      for (let k = 0; k < index.count; k++) {
        const i = index.getX(k);
        if (part.getX(i) === 0) {
          if (uv.getX(i) || uv.getY(i) || span.getX(i)) throw new Error('The bark left its opaque texel');
        } else {
          if (span.getX(i) === 0) roots++;
          if (span.getX(i) === 1) tips++;
        }
      }
      expect(roots).toBeGreaterThanOrEqual(16);
      expect(tips).toBe(roots);
      geo.dispose();
    }
  });
});
