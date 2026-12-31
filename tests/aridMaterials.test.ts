import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { heliostatRows, saltWorks } from '../src/render/aridMaterials';
import { getBiomeParkourAnchors } from '../src/render/courseClearance';
import { terrainShelter } from '../src/render/terrainShelter';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { getPrimaryDockOrigin } from '../src/sim/surface/shoreDocksData';

describe('salt works', () => {
  for (const world of ['grand_harmonic', 'free_flight'] as const) {
    it('anchors the tracks to the live salt-pan mirrors in ' + world, () => {
      const terrain = new RegionTerrain(region(world).terrainConfig);
      terrain.extended = true;
      const { centre, rows, field } = saltWorks(terrain);
      const installations = terrain.placeLandmarksForBiome().filter(lm => lm.kind === 'solar_array');
      expect(installations.length).toBeGreaterThan(1);
      const array = installations.find(lm => lm.pos.x === centre.x && lm.pos.z === centre.y)!;
      expect(field).toEqual(array);
      expect(terrain.saltPlayaMaskAt(centre.x, centre.y)).toBeGreaterThan(0.5);
      const rings = heliostatRows(array.span);
      expect(rings.map(r => r.count)).toEqual([14, 22, 28]);
      expect(rings.map(r => r.phase)).toEqual([0, 0.23, 0.46]);
      expect(rows.toArray()).toEqual(rings.map(r => r.radius));
      expect(rows.x).toBeCloseTo(26.88);
      expect(rows.y).toBeCloseTo(46.08);
      expect(rows.z).toBeCloseTo(67.20);
      terrain.extended = false;
      expect(saltWorks(terrain)).toEqual({ centre, rows, field });
    });

    it('shades each actual pylon on the existing ground map in ' + world, () => {
      const terrain = new RegionTerrain(region(world).terrainConfig);
      const site = saltWorks(terrain).field!;
      const biome = terrain.config.biome;
      const dock = getPrimaryDockOrigin(biome)!;
      const anchors = [...getBiomeParkourAnchors(biome), dock];
      const empty = {
        pines: [], jungleEmergents: [], jungleMidstory: [], palms: [],
        sandstoneSpires: [], sandstoneFins: [], sandstoneTalus: [],
      };
      expect(terrainShelter(empty, anchors, undefined, site)).toBeUndefined();
      const stands = { ...empty, pines: [{ ...dock, yaw: 0, scale: 1 }] };
      const bare = terrainShelter(stands, anchors)!;
      const shaded = terrainShelter(stands, anchors, undefined, site)!;
      try {
        const { map, transform } = shaded;
        const { data, width, height } = map.image;
        expect(data.byteLength).toBe(bare.map.image.data.byteLength);
        expect(transform).toEqual(bare.transform);
        function at(x: number, z: number) {
          const col = Math.floor(((x - transform.x) * transform.z + 0.5) * width);
          const row = Math.floor(((z - transform.y) * transform.w + 0.5) * height);
          return (data as Uint8Array)[row * width + col];
        }
        expect(at(site.pos.x, site.pos.z)).toBeGreaterThan(200);
        expect(at(site.pos.x + 9.5, site.pos.z)).toBeGreaterThan(72);
        expect(at(site.pos.x + 17, site.pos.z)).toBe(0);
        const c = Math.cos(site.yaw), s = Math.sin(site.yaw);
        for (const ring of heliostatRows(site.span)) {
          for (let i = 0; i < ring.count; i++) {
            const angle = i / ring.count * Math.PI * 2 + ring.phase;
            const dx = ring.radius * Math.cos(angle), dz = ring.radius * Math.sin(angle);
            const x = site.pos.x + c * dx + s * dz, z = site.pos.z - s * dx + c * dz;
            expect(at(x, z)).toBeGreaterThan(140);
          }
        }
      } finally {
        bare.map.dispose();
        shaded.map.dispose();
      }
    });
  }

  it('leaves ordinary solar installations and empty terrain unmarked', () => {
    const plain = new RegionTerrain(region('calibration').terrainConfig);
    const flat = new RegionTerrain({ ...region('grand_harmonic').terrainConfig, maxRelief: 0 });
    for (const terrain of [plain, flat]) expect(saltWorks(terrain).rows.lengthSq()).toBe(0);
  });
});
