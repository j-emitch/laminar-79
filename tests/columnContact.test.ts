import { ChaseCamera } from '../src/render/chaseCamera';
import { describe, expect, it } from 'vitest';
import { CAPSULE_RADIUS, createSweptOBBHit, sweepCapsuleVsOBB } from '../src/sim/parkourEngine';
import { columnDistance, columnExit, onFootprint } from '../src/sim/surface/columnProfile';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';

function column(yaw: number, depth = 3.8) {
  return resolveCoursePiece({
    id: 'column', kind: 'hex_pillar', biomeTag: 'obsidian_caldera',
    x: -24, z: 287, yaw, width: 3.8, depth, height: 1.1, elevationOffset: 0,
  }, () => 0);
}

describe('column contacts', () => {
  it('leaves the four empty corners of the surrounding box clear', () => {
    const { obb, deckY } = column(Math.PI);
    const out = createSweptOBBHit();
    for (const x of [-1.68, 1.68]) for (const z of [-1.69, 1.69]) {
      expect(onFootprint(obb, x, z, CAPSULE_RADIUS)).toBe(false);
      expect(sweepCapsuleVsOBB(
        obb.cx + x, deckY + .3, obb.cz + z, 0, -2, 0, CAPSULE_RADIUS, 1.8, obb, out,
      )).toBe(false);
    }
    expect(sweepCapsuleVsOBB(
      obb.cx, deckY + .3, obb.cz, 0, -2, 0, CAPSULE_RADIUS, 1.8, obb, out,
    )).toBe(true);
    expect(out.toi).toBeCloseTo(.15, 6);
    expect(out.ny).toBe(1);
  });

  it('stops a runner and a board at each visible face, even at speed and oblique yaw', () => {
    const out = createSweptOBBHit();
    for (const yaw of [0, .43, -1.67]) {
      const { obb: box } = column(yaw, 2.1);
      for (const side of box.profile!) {
        const x = side.x - .5 * side.length * side.nz;
        const z = side.z + .5 * side.length * side.nx;
        const u = x * box.rx + z * box.fx;
        const v = x * box.rz + z * box.fz;
        const nx = side.nx * box.rx + side.nz * box.fx;
        const nz = side.nx * box.rz + side.nz * box.fz;
        for (const radius of [CAPSULE_RADIUS, .71]) {
          expect(sweepCapsuleVsOBB(
            box.cx + u + 4 * nx, 0, box.cz + v + 4 * nz,
            -8 * nx, 0, -8 * nz, radius, 1.8, box, out,
          )).toBe(true);
          expect(out.toi).toBeCloseTo((4 - radius) / 8, 6);
          expect(out.nx).toBeCloseTo(nx, 6);
          expect(out.nz).toBeCloseTo(nz, 6);
          expect(out.ny).toBe(0);
        }
        const end = columnExit(box.profile!, x, z, -side.nx, -side.nz);
        expect(end).toBeGreaterThan(1.8);
        expect(columnDistance(box.profile!, x - side.nx * end, z - side.nz * end)).toBeCloseTo(0, 6);
      }
    }
  });

  it('rounds the tip by the capsule radius and releases cleanly on the way out', () => {
    const { obb } = column(0);
    const out = createSweptOBBHit();
    const tip = obb.cx + 3.8 * .49;
    const x = tip + CAPSULE_RADIUS - .02;
    expect(sweepCapsuleVsOBB(x, 0, 287, -1, 0, 0, CAPSULE_RADIUS, 1.8, obb, out)).toBe(true);
    expect(out.penetration).toBeCloseTo(.02, 6);
    expect(out.nx).toBeCloseTo(1, 6);
    expect(sweepCapsuleVsOBB(x, 0, 287, 1, 0, 0, CAPSULE_RADIUS, 1.8, obb, out)).toBe(false);
    expect(sweepCapsuleVsOBB(tip + 2, 0, 287, -5, 0, 0, CAPSULE_RADIUS, 1.8, obb, out)).toBe(true);
    expect(out.toi).toBeCloseTo((2 - CAPSULE_RADIUS) / 5, 6);
    expect(out.nx).toBeCloseTo(1, 6);
  });
});

it('lets the camera pass through empty corners and holds it at the real lip', () => {
  const piece = column(0);
  const x = piece.x, z = piece.z;
  const boom = new ChaseCamera();
  const around = { x: x + .85, y: .7, z: z + 2.9 };
  const goal = { ...around };
  boom.constrain({ x: x + 2.9, y: .7, z: z + .85 }, around, [piece], 1 / 60);
  expect(around).toEqual(goal);
  const through = { x, y: .7, z };
  boom.constrain({ x, y: .7, z: z - 4 }, through, [piece], 1 / 60);
  expect(z - through.z).toBeCloseTo(1.862 + .23, 5);
});
