import * as THREE from 'three';
import { expect, it } from 'vitest';
import { getClimatePreset } from '../src/sim/climate';
import { getParkourCourseByWorld, runCourseWithBot } from '../src/sim/parkourRunnerbot';
import { withSideRoute } from '../src/sim/surface/sideRoutes';
import { TerrainField, getClimateIdForBiome, getTerrainPreset } from '../src/sim/terrain';
import { buildGroundRampsMesh, getGroundRampsForBiome, sampleGroundRamp } from '../src/surface/groundRamps';

it('keeps Gaia’s two swing arcs and coral finish clear of board jumps on both lines', () => {
  const base = getParkourCourseByWorld('free_flight')!;
  const terrain = new TerrainField(getTerrainPreset(base.biome));
  const course = withSideRoute(base, terrain);
  let maxRise = 0;
  function heightAt(x: number, z: number) {
    const rise = sampleGroundRamp(base.biome, x, z).heightAdd;
    maxRise = Math.max(maxRise, rise);
    return terrain.heightAt(x, z) + rise;
  }
  // The default runner samples plain terrain. Exercise the same extra
  // height field a player encounters while approaching the vine anchors.
  for (const waypoints of [course.waypoints, course.alternateWaypoints!]) {
    const run = runCourseWithBot({ ...course, waypoints, heightAt });
    expect(run.completed, run.failureReason ?? '').toBe(true);
    expect(run.distinctVerbs).toContain('vine_swing');
  }
  // The timer may stop at the near lip, before the runner reaches the
  // far corners of the finish. Check the whole landing footprint.
  const finish = course.pieces.find(p => p.id === 'ff_coral_finish_ledge')!.obb;
  for (const x of [-finish.hx, 0, finish.hx]) {
    for (const z of [-finish.hz, 0, finish.hz]) {
      heightAt(finish.cx + x * finish.rx + z * finish.fx, finish.cz + x * finish.rz + z * finish.fz);
    }
  }
  expect(maxRise).toBe(0);
});

// Gaia and Vulcan together exercise ice jumps, kickers and rim lips.
for (const biome of ['orrery_lab', 'obsidian_caldera'] as const) {
  it(`${biome} places both painted shoulders on each physical launch crest`, () => {
    const terrain = new TerrainField(getTerrainPreset(biome));
    const climate = getClimatePreset(getClimateIdForBiome(biome));
    const jumps = getGroundRampsForBiome(biome).filter(r =>
      r.kind === 'kicker' || r.kind === 'ice_jump' || r.kind === 'rim_lip');
    const resources: Array<{ dispose(): void }> = [];
    try {
      const ramps = buildGroundRampsMesh(biome, terrain, climate, resources);
      const surface = ramps.getObjectByName('ground_ramps_surface_' + biome) as THREE.Mesh;
      const { aLaunch, aGuide, position } = surface.geometry.attributes;
      const shoulders = new Set<string>();
      for (let i = 0; i < position.count; i++) {
        const lateral = aLaunch.getX(i), width = Math.abs(aLaunch.getZ(i));
        if (!width || Math.abs(aLaunch.getY(i)) > 0.001 || Math.abs(lateral) !== width) continue;
        const x = position.getX(i), z = position.getZ(i);
        const contact = sampleGroundRamp(biome, x, z);
        const jump = jumps.find(r => r.id === contact.id)!;
        expect(aGuide.getW(i) * 255 / 4).toBeCloseTo(jump.width, 3);
        expect(contact.heightAdd).toBeCloseTo(jump.height, 3);
        expect(position.getY(i)).toBeCloseTo(terrain.heightAt(x, z) + contact.heightAdd, 3);
        shoulders.add(jump.id + Math.sign(lateral));
      }
      expect(shoulders.size).toBe(2 * jumps.length);
    } finally {
      for (const item of resources) item.dispose();
    }
  });
}
