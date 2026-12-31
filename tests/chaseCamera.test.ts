import { describe, expect, it } from 'vitest';
import { ChaseCamera, chaseYaw } from '../src/render/chaseCamera';
import { getAllParkourCourses } from '../src/sim/parkourRunnerbot';
import { makeWorldOBB } from '../src/sim/surface/parkourTypes';
import { swimCeilingAt } from '../src/sim/surface/swimClearance';

const shoulder = { x: 0, y: 1.32, z: 0 };
const full = { x: 0, y: 1.9, z: 3.9 };
const block = {
  ...getAllParkourCourses()[0].pieces[0], kind: 'ledge' as const,
  obb: makeWorldOBB(0, 1, 2.6, 2, 1, .35, .2),
};

describe('shoulder camera', () => {
  it('swings the full arm through the open half of a wall kick at sub-tick times', () => {
    for (const side of [-1, 1]) {
      const piece = { ...block, obb: makeWorldOBB(side * .8, 2, 0, .3, 4, 9, 0) };
      const boom = new ChaseCamera();
      for (let i = 0; i < 27; i++) {
        const from = side*Math.PI * (1-i/27);
        const to = side*Math.PI * (1-(i+1)/27);
        for (const alpha of [0, .5, 1]) {
          const input = .016 * (i+alpha)/27;
          const yaw = side*Math.PI*(i+alpha)/27 + input;
          const arc = chaseYaw(yaw, from, to, alpha);
          expect(Math.sin(arc)).toBeCloseTo(Math.sin(2*input - yaw), 8);
          const camera = { x: 3.9*Math.sin(arc), y: 1.9, z: 3.9*Math.cos(arc) };
          boom.constrain(shoulder, camera, [piece], 1/120);
          expect(Math.hypot(camera.x, camera.z)).toBeCloseTo(3.9, 6);
        }
      }
    }
  });

  it('stays on the runner side of the Pelagia sea stack on the first frame', () => {
    const camera = { x: 374.1, y: 42.9, z: -315 };
    const cliff = { ...block, obb: makeWorldOBB(375.4, 44, -312, .5, 3, 7, 0) };
    new ChaseCamera().constrain({ x: 378, y: 42.32, z: -315 }, camera, [cliff], 1/60);
    expect(camera.x).toBeCloseTo(376.13, 6);
  });

  it('tracks a slanted overhang and preserves gaps between real supports', () => {
    const obb = makeWorldOBB(0, 20.6, 0, 2, .6, 9, Math.PI / 4);
    const ledge = { ...block, obb };
    const at = (x: number) => swimCeilingAt(x, 19.1, 4, [ledge], .35);
    expect(at(4)).toBe(20);
    expect(at(0)).toBeGreaterThan(20);
    expect(at(-4)).toBe(Infinity);
    expect(swimCeilingAt(0, 21.2, 0, [ledge], .35)).toBe(Infinity);
    const walls = [-3, 3].map(x => makeWorldOBB(x, 20.6, 0, .1, .6, 7, 0));
    expect(swimCeilingAt(0, 19, 0, [{ ...ledge, extraObbs: walls }], .35)).toBe(Infinity);
  });

  it('retracts before a rotated wall and extends smoothly after the runner clears it', () => {
    const boom = new ChaseCamera();
    const eye = { ...full };
    boom.constrain(shoulder, eye, [block], 1/60);
    expect(eye.z).toBeLessThan(2.04);
    expect(eye.z).toBeGreaterThan(1.8);
    let last = eye.z;
    for (let i = 0; i < 60; i++) {
      Object.assign(eye, full);
      boom.constrain(shoulder, eye, [], 1/60);
      expect(eye.z).toBeGreaterThanOrEqual(last);
      expect(eye.z - last).toBeLessThan(.3);
      last = eye.z;
    }
    expect(eye).toEqual(full);
  });

  it('can see through a chimney gap, over a low rail, and past a vine anchor', () => {
    const boom = new ChaseCamera();
    const eye = { ...full };
    const pair = [-1, 1].map(x => makeWorldOBB(x, 1, 2, .1, 2, .4, 0));
    boom.constrain(shoulder, eye, [
      { ...block, extraObbs: pair },
      { ...block, obb: makeWorldOBB(0, .4, 2, 2, .4, 1, 0) },
      { ...block, kind: 'vine_anchor' },
    ], 1/60);
    expect(eye).toEqual(full);
  });
});
