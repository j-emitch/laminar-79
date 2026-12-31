import { BufferGeometry, Float32BufferAttribute } from 'three';
import { describe, expect, it } from 'vitest';
import { courseClearance, getBiomeParkourAnchors } from '../src/render/courseClearance';
import { groundStands, terrainShelter } from '../src/render/terrainShelter';
import { getAllParkourCourses } from '../src/sim/parkourRunnerbot';
import { withSideRoute } from '../src/sim/surface/sideRoutes';
import { getCompiledGroundRampsForBiome } from '../src/sim/surface/groundRampsData';
import { getPrimaryDockOrigin, getWorldLandingDocks } from '../src/sim/surface/shoreDocksData';
import { getClimatePreset } from '../src/sim/climate';
import { getClimateIdForBiome, getTerrainPreset, TerrainField } from '../src/sim/terrain';
import { RegionTerrain } from '../src/sim/regionTerrain';

const empty = {
  pines: [], jungleEmergents: [], jungleMidstory: [], palms: [],
  sandstoneSpires: [], sandstoneFins: [], sandstoneTalus: [],
};

describe('terrain shelter and route clearance', () => {
  it('seats overhanging roots and talus, drops offshore trees and leaves prepared placements untouched', () => {
    const grid = new BufferGeometry();
    grid.setAttribute('position', new Float32BufferAttribute([
      0, 1, 0,  8, 3, 0,
      0, 2, 4,  8, 6, 4,
    ], 3));
    grid.setIndex([]);
    const tree = { x: 6, z: 3, y: 8, yaw: 0, scale: 1 };
    const shore = { ...tree, x: 2, z: 1 };
    const buried = { ...tree, y: 2.7 };
    const absent = { ...tree, y: 100 };
    const stands = { ...empty, palms: [tree, shore, buried, absent], sandstoneTalus: [shore] };
    try {
      const result = groundStands(stands, grid, 2);
      expect(result.palms).toEqual([{ ...tree, y: 4.25 }, buried]);
      expect(result.sandstoneTalus).toEqual([{ ...shore, y: 1.75 }]);
      expect(stands.palms.map(p => p.y)).toEqual([8, 8, 2.7, 100]);
      expect(grid.index!.count).toBe(0);
    } finally {
      grid.dispose();
    }
  });

  it('allocates no texture when the course or local vegetation is absent', () => {
    const trees = { ...empty, pines: [{ x: -500, z: 0, yaw: 0, scale: 1 }] };
    expect(terrainShelter(trees, [])).toBeUndefined();
    expect(terrainShelter(trees, [{ x: 0, z: 0 }])).toBeUndefined();
  });

  it('preserves the triangle sunlight at the rooted tree without changing cached placements', () => {
    const grid = new BufferGeometry();
    grid.setAttribute('position', new Float32BufferAttribute([
      0, 4, 0,  8, 4, 0,
      0, 4, 4,  8, 4, 4,
    ], 3));
    grid.setAttribute('aSunVis', new Float32BufferAttribute([1, 0.5, 0.25, 0.75], 1));
    const start = { x: 2, z: 1, y: 4, yaw: 0, scale: 1 };
    const end = { ...start, x: 6, z: 3, y: 5 };
    const cached = { ...empty, pines: [start, end] };
    try {
      const { pines } = groundStands(cached, grid, 1);
      expect(pines.map(p => p.groundSun)).toEqual([0.6875, 0.5625]);
      expect(pines.map(p => p.y)).toEqual([4, 4]);
      expect(cached.pines[1].y).toBe(5);
      expect('groundSun' in cached.pines[0]).toBe(false);
    } finally {
      grid.dispose();
    }
  });

  it('stamps small grass clumps once into the existing contact map', () => {
    const tree = { x: 90, z: 80, yaw: 0, scale: 1 };
    const shelter = terrainShelter({ ...empty, pines: [tree] }, [{ x: 0, z: 0 }])!;
    const { map, addGroundCover } = shelter;
    try {
      const roots = new Float32BufferAttribute([0, 0, 0, 1], 4);
      const { data, width, height } = map.image;
      const k = Math.floor(height / 2) * width + Math.floor(width / 2);
      const intensity = () => (data as Uint8Array)[k];
      expect(intensity()).toBe(0);
      addGroundCover(roots);
      const once = intensity(), version = map.version;
      expect(once).toBeGreaterThan(20);
      expect(once).toBeLessThan(100);
      addGroundCover(roots);
      expect(intensity()).toBe(once);
      expect(map.version).toBe(version);
    } finally {
      map.dispose();
    }
  });

  it('keeps a dense contact at the root and a softer canopy in the correct world quadrant', () => {
    const tree = { x: 245, z: -162, yaw: 0, scale: 1 };
    const anchor = { x: 200, z: -190 };
    const { map, transform } = terrainShelter({ ...empty, pines: [tree] }, [anchor])!;
    try {
      const { width, height, data } = map.image;
      const intensity = (x: number, z: number) => {
        const col = Math.floor(((x - transform.x) * transform.z + 0.5) * width);
        const row = Math.floor(((z - transform.y) * transform.w + 0.5) * height);
        return (data as Uint8Array)[row * width + col];
      };
      expect(intensity(tree.x, tree.z)).toBeGreaterThan(155);
      expect(intensity(tree.x + 5, tree.z)).toBeGreaterThan(10);
      expect(intensity(tree.x + 5, tree.z)).toBeLessThan(100);
      expect(intensity(tree.x, tree.z + 11)).toBe(0);
      expect(intensity(tree.x, 2 * anchor.z - tree.z)).toBe(0);
    } finally {
      map.dispose();
    }
  });

  for (const base of getAllParkourCourses()) {
    it('covers the run and the first dock with square root texels on ' + base.world, () => {
      const terrain = new RegionTerrain(getTerrainPreset(base.biome));
      const climate = getClimatePreset(getClimateIdForBiome(base.biome));
      const dock = getWorldLandingDocks(base.biome, terrain, climate)[0];
      const route = getBiomeParkourAnchors(base.biome);
      const anchors = [...route, getPrimaryDockOrigin(base.biome)!];
      const roots = [dock.pos, base.startPos, base.finishPos].map(p => ({ ...p, scale: 1, yaw: 0 }));
      const { map, transform } = terrainShelter({ ...empty, pines: roots }, anchors)!;
      try {
        const { width, height, data } = map.image;
        expect(data.byteLength).toBeLessThanOrEqual(256 * 1024);
        expect(1 / (width * transform.z)).toBeLessThan(1.5);
        expect(width * transform.z).toBeCloseTo(height * transform.w, 6);
        for (const root of roots) {
          const x = (root.x - transform.x) * transform.z;
          const z = (root.z - transform.y) * transform.w;
          expect(Math.max(Math.abs(x), Math.abs(z))).toBeLessThan(0.41);
          const col = Math.floor((x + 0.5) * width);
          const row = Math.floor((z + 0.5) * height);
          expect((data as Uint8Array)[row * width + col]).toBeGreaterThan(150);
        }
      } finally {
        map.dispose();
      }
    });

    it('reserves the main and alternate jump paths on ' + base.world, () => {
      const terrain = new TerrainField(getTerrainPreset(base.biome));
      const course = withSideRoute(base, terrain);
      const clear = courseClearance(terrain);
      expect(clear(4000, 3500, 12)).toBe(true);
      for (const { def, fx, fz, halfL } of getCompiledGroundRampsForBiome(base.biome)) {
        expect(clear(def.x - halfL * fx, def.z - halfL * fz, 0)).toBe(false);
      }
      for (const { obb } of course.pieces) {
        const x = obb.cx + (obb.hx + 2.45) * obb.rx;
        const z = obb.cz + (obb.hx + 2.45) * obb.rz;
        expect(clear(x, z, 0)).toBe(false);
      }
      for (const path of [course.waypoints, course.alternateWaypoints!]) {
        let from = course.startPos;
        for (const to of path) {
          expect(clear((to.x + from.x) / 2, (to.z + from.z) / 2, 1)).toBe(false);
          from = to;
        }
      }
    });
  }
});
