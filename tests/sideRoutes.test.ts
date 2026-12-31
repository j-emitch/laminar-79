import { describe, expect, it } from 'vitest';
import { auditParkourCourse, getAllParkourCourses, runCourseWithBot } from '../src/sim/parkourRunnerbot';
import { withSideRoute } from '../src/sim/surface/sideRoutes';
import { getTerrainPreset, TerrainField } from '../src/sim/terrain';

describe('alternate parkour lines', () => {
  for (const course of getAllParkourCourses()) {
    it(course.world + ' supports a detour and the direct route without moving the finish', () => {
      const terrain = new TerrainField(getTerrainPreset(course.biome));
      const full = withSideRoute(course, terrain);
      const waypoints = full.alternateWaypoints!;
      expect(auditParkourCourse(full).passed).toBe(true);
      const direct = runCourseWithBot(full);
      expect(direct.completed, direct.failureReason ?? '').toBe(true);
      const alternative = runCourseWithBot({ ...full, waypoints });
      expect(alternative.completed, alternative.failureReason ?? '').toBe(true);
      expect(alternative.distinctVerbs).toContain('horiz_wall_run');
      expect(alternative.stumbleCount).toBe(0);
      expect(alternative.maxFlowChainCount).toBeGreaterThanOrEqual(3);
    });
  }
});
