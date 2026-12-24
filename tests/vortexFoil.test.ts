import { expect, it } from 'vitest';
import { vortexFoil } from '../src/sim/aero';
import { vAdd, vDot, vec3 } from '../src/sim/math';

it('needs forward flow, a rising jet, boost and rim deployment', () => {
  const forward = vec3(0, -8, -50);
  expect(vortexFoil(forward, 0, 1, 1)).toEqual(vec3());
  expect(vortexFoil(forward, -10, 1, 1)).toEqual(vec3());
  expect(vortexFoil(forward, 10, 0, 1)).toEqual(vec3());
  expect(vortexFoil(forward, 10, 1, 0)).toEqual(vec3());
  expect(vortexFoil(vec3(), 10, 1, 1)).toEqual(vec3());
  expect(vortexFoil(vec3(0, 5, 25), 10, 1, 1)).toEqual(vec3());
  const full = vortexFoil(forward, 10, 1, 1);
  expect(full.y).toBeGreaterThan(0);
  expect(vortexFoil(forward, 4, 1, 1).y).toBeLessThan(.5 * full.y);
});

it('extracts power from a passing jet and always loses energy relative to the water', () => {
  for (const sink of [-45, -12, 0, 12, 45]) {
    for (const surge of [5, 30, 50, 80, 150]) {
      const rel = vec3(3, sink, -surge);
      const current = vec3(0, 10, -4);
      const foil = vortexFoil(rel, current.y, .95, .8);
      expect(vDot(foil, rel)).toBeLessThan(0);
      expect(vDot(foil, vAdd(rel, current))).toBeLessThan(vDot(foil, current));
    }
  }
  const current = vec3(0, 12, 0);
  const rel = vec3(0, -8, -35);
  expect(vDot(vortexFoil(rel, current.y, 1, 1), vAdd(rel, current))).toBeGreaterThan(0);
});
