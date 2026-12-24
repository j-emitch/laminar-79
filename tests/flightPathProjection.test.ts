import { expect, it } from 'vitest';
import { projectVelocity } from '../src/hud/flightPath';

const offset = (x: number, y: number, z: number) => projectVelocity(x, y, z, 400, 260, 172, 102);

it('keeps the orbital flight path marker port through the beam when yawing right on an inertial drift', () => {
  for (const degrees of [82, 89, 90, 92, 111, 150, 175]) {
    const angle = degrees * Math.PI / 180;
    expect(offset(-Math.sin(angle), 0, Math.cos(angle)).x).toBeCloseTo(-260);
    expect(offset(Math.sin(angle), 0, Math.cos(angle)).x).toBeCloseTo(260);
  }
  expect(offset(0, 0, -1)).toEqual({ x: 0, y: 102, edge: true });
  expect(offset(0, 0, 1)).toEqual({ x: 0, y: -0, edge: false });
});

it('projects a rolled drift on the correct glass edge and preserves ordinary perspective', () => {
  const result = offset(-0.1, 0.8, -0.59);
  expect(result.x).toBeCloseTo(-21.5);
  expect(result.y).toBeCloseTo(-172);
  expect(offset(0, -1, 0).y).toBeCloseTo(102);
  expect(offset(0.08, -0.04, 0.8)).toEqual({ x: 40, y: 20, edge: false });
});
