import { describe, expect, it } from 'vitest';
import { getBiomeRoute } from '../src/render/courseClearance';
import { buildTrailWear } from '../src/render/trailWear';
import { getAllParkourCourses } from '../src/sim/parkourRunnerbot';
import { getTerrainPreset, TerrainField } from '../src/sim/terrain';

describe('worn natural trails', () => {
  it('covers both approaches in world coordinates without painting the surrounding landscape', () => {
    for (const base of getAllParkourCourses()) {
      const terrain = new TerrainField(getTerrainPreset(base.biome));
      const route = getBiomeRoute(terrain)!;
      const wear = buildTrailWear(terrain);
      if (['calibration', 'twin_mirrors', 'velvet_shear', 'borealis_fjord'].includes(base.world)) {
        expect(wear).toBeUndefined();
        continue;
      }
      const { map, bounds } = wear!;
      try {
        const { width, height } = map.image;
        const data = map.image.data as Uint8Array;
        expect(data).toBeInstanceOf(Uint8Array);
        expect(data.byteLength).toBeLessThan(5 * 1024 * 1024);
        expect(map.generateMipmaps).toBe(true);
        for (const p of [route.startPos, route.finishPos, ...route.waypoints,
                         ...route.alternateWaypoints!]) {
          const u = Math.floor((p.x - bounds.x) * bounds.z * width);
          const v = Math.floor((p.z - bounds.y) * bounds.w * height);
          expect(data[(v * width + u) * 4], base.id).toBeGreaterThan(40);
        }
        expect(data[0]).toBe(0);
        expect(data[data.length - 4]).toBe(0);
        if (base.world === 'grand_harmonic') {
          // At the crest, chalk and clay should mark both shoulders while
          // leaving the worn centre of the downhill run visually clear.
          for (const side of [-1, 1]) {
            let chalk = 0, clay = 0, center = 0;
            for (let d = 2.3; d < 5.2; d += .1) {
              const v = Math.floor((route.startPos.z - d - bounds.y) * bounds.w * height);
              for (let w = 0; w < 1.9; w += .1) {
                const u = Math.floor((route.startPos.x + side * w - bounds.x) * bounds.z * width);
                const i = (v * width + u) * 4;
                if (w < .55) center += data[i + 2] + data[i + 3];
                else {
                  if (data[i + 2] > 180) chalk++;
                  if (data[i + 3] > 180) clay++;
                }
              }
            }
            expect(chalk).toBeGreaterThan(25);
            expect(clay).toBeGreaterThan(60);
            expect(center).toBe(0);
          }
        }
      } finally {
        map.dispose();
      }
    }
  });
});
