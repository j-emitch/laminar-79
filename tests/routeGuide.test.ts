import { describe, expect, it } from 'vitest';
import { RouteGuide } from '../src/hud/routeGuide';
import { getAllParkourCourses } from '../src/sim/parkourRunnerbot';
import { withSideRoute } from '../src/sim/surface/sideRoutes';
import { getTerrainPreset, TerrainField } from '../src/sim/terrain';

describe('course guide', () => {
  for (const course of getAllParkourCourses()) {
    it(`tracks both ${course.world} lines and drops out beyond the course`, () => {
      const full = withSideRoute(course, new TerrainField(getTerrainPreset(course.biome)));
      const guide = new RouteGuide(full);
      const { x, z } = full.startPos;
      expect(guide.update(x, z, full.startYaw, false)).toBe(true);
      expect(guide.progress).toBe(0);
      expect(guide.alternate).toBe(false);
      expect(guide.branch).toContain('Wall line');
      expect(guide.range).toBeGreaterThan(0);
      expect(Math.cos(guide.bearing * Math.PI / 180)).toBeGreaterThan(.4);
      if (course.world === 'twin_mirrors') {
        expect(guide.binding).toBe('C at water');
        expect(guide.range).toBe(20);
      }
      const outside = full.alternateWaypoints![1];
      expect(guide.update(outside.x, outside.z, full.startYaw, false)).toBe(true);
      expect(guide.alternate).toBe(true);
      expect(guide.progress).toBeGreaterThan(0);
      expect(guide.action).toBe('Wall run');
      const merge = full.alternateWaypoints![6];
      expect(guide.update(merge.x, merge.z, 0, false)).toBe(true);
      expect(guide.alternate).toBe(false);
      expect(guide.update(full.finishPos.x, full.finishPos.z, 0, false)).toBe(true);
      expect(guide.action).toBe('Finish');
      expect(guide.progress).toBe(100);
      expect(guide.update(x + 800, z + 800, 0, false)).toBe(false);
    });
  }
});

it('keeps the rail cue at body contact until the pilot crosses the lip', () => {
  const course = getAllParkourCourses().find(c => c.world === 'calibration')!;
  const guide = new RouteGuide(course);
  guide.update(200, 56.52, 0, false);
  expect(guide.action).toBe('Vault');
  expect(guide.binding).toBe('Space');
  guide.update(200, 55.9, 0, false);
  expect(guide.action).toBe('Wall run');
});

it('times takeoff from the physical face with the runner’s current speed and approach', () => {
  const course = getAllParkourCourses().find(c => c.world === 'calibration')!;
  const guide = new RouteGuide(course);
  function at(z: number, speedMps = 8.8, yaw = 0, grounded = true) {
    guide.update(200, z, yaw, false, { runnerY: 18.72, speedMps, grounded });
    expect(guide.action).toBe('Vault');
    return guide.timing;
  }
  expect(at(61)).toBe('ahead');
  expect(at(59.4)).toBe('set');
  expect(at(57.95)).toBe('now');
  expect(at(57.95, 3)).toBe('set');
  expect(at(57.95, 8.8, Math.PI)).toBe('ahead');
  expect(at(57.95, 8.8, 0, false)).toBe('ahead');
  expect(at(56.52, 0)).toBe('now');
});

it('guides a running catch through the takeoff marker, the upswing, and the roll window', () => {
  const course = getAllParkourCourses().find(c => c.world === 'velvet_shear')!;
  const guide = new RouteGuide(course);
  const at = (z: number, aglM: number, runnerVy: number, swinging = false) => {
    guide.update(-38, z, 0, swinging, { aglM, grounded: false, runnerVy, speedMps: 13.5 });
    return [guide.action, guide.binding, guide.timing];
  };
  expect(at(-83, 5, -5)).toEqual(['Catch vine', 'Hold Space', '']);
  expect(at(-87, 4, -6, true)).toEqual(['Swing', 'Hold Space', 'set']);
  expect(at(-89, 3, 1, true)).toEqual(['Release', 'Let go of Space', 'now']);
  expect(at(-95, 3, 1)).toEqual(['Catch vine', 'Hold Space', '']);
  expect(at(-121.1, 3.25, -5.1)).toEqual(['Roll', 'C on landing', 'set']);
  expect(at(-123.8, 2.05, -6.78)).toEqual(['Roll', 'C on landing', 'now']);
  expect(at(-124, .6, -3)[0]).not.toBe('Roll');
});
