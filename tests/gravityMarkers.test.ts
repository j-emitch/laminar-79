import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { bodyPullAtDistance, GravityField, STANDARD_GRAVITY } from '../src/sim/gravity';

describe('gravity brackets', () => {
  it('shows zero at 216 m surface range for a small shepherd and follows the full tapered field on approach', () => {
    const base = region('roche_slingshot').planetarySystem;
    const moon = { ...base.orbitingBodies[0], radius: 36, mu: 120000, softeningRadius: 44, periapsisShellRadius: 90 };
    const field = new GravityField({ ...base, surfaceGravity: 0, orbitingBodies: [moon] });
    const center = field.bodies[0].pos;
    expect(bodyPullAtDistance(moon, 216 + moon.radius)).toBe(0);
    for (const range of [0, 38, 70, 100, 140, 160, 180, 200, 221, 252]) {
      const sample = field.sample({ ...center, x: center.x + range });
      expect(bodyPullAtDistance(moon, range) / STANDARD_GRAVITY).toBeCloseTo(sample.localG, 10);
    }
    expect(bodyPullAtDistance(moon, 180)).toBeLessThan(bodyPullAtDistance(moon, 140));
    expect(bodyPullAtDistance(moon, 140)).toBeGreaterThan(0);
  });
});
