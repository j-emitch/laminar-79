import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { buildHyperRealTerrain, buildHyperRealWater } from '../src/render/environmentBuilders';
import { outerTerrain } from '../src/render/outerTerrain';
import { FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import { REGION_RADIUS } from '../src/sim/passage';

it.each(FLIGHT_WORLDS)('renders the collision surface across the %s perimeter', world => {
  const sim = new FluidSimEngine(1979);
  sim.initWorld({ ...region(world), expedition: true, encounterId: world, spawns: [] });
  const field = sim.terrain;
  const resources: Array<{ dispose(): void }> = [];
  const land = buildHyperRealTerrain(field, sim.climate.config, resources);
  const water = buildHyperRealWater(field, sim.climate.config, resources);
  const rim = outerTerrain(land.mesh, field, false);
  resources.push(rim.geometry);
  const vertices = rim.geometry.getAttribute('position');
  const indices = rim.geometry.index!;
  let worst = 0;
  for (let i = 0; i < indices.count; i += 3) {
    const a = indices.getX(i), b = indices.getX(i + 1), c = indices.getX(i + 2);
    const x = (vertices.getX(a) + vertices.getX(b) + vertices.getX(c)) / 3;
    const z = (vertices.getZ(a) + vertices.getZ(b) + vertices.getZ(c)) / 3;
    if (x * x + z * z > REGION_RADIUS ** 2) continue;
    const y = (vertices.getY(a) + vertices.getY(b) + vertices.getY(c)) / 3;
    worst = Math.max(worst, Math.abs(field.heightAt(x, z) - y));
  }
  if (water) {
    const sea = outerTerrain(water.mesh, field, true);
    resources.push(sea.geometry);
    const points = sea.geometry.getAttribute('position');
    const depth = sea.geometry.getAttribute('aSignedDepth');
    for (let i = 0; i < points.count; i += 89) {
      const x = points.getX(i), z = points.getZ(i);
      expect(points.getY(i)).toBe(field.waterHeightAt(x, z));
      expect(points.getY(i) - depth.getX(i)).toBeCloseTo(field.heightAt(x, z), 3);
    }
  }
  resources.forEach(item => item.dispose());
  expect(worst).toBeLessThan(1);
});
