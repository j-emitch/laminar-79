import { describe, expect, it } from 'vitest';
import { planDeckLaunch } from '../src/sim/deckLaunch';
import { HULL_CLEARANCE } from '../src/sim/depths';
import { bodyAxes } from '../src/sim/math';

const at = { x: 42, y: 20, z: -16 };
const zero = { x: 0, y: 0, z: 0 };

describe('aircraft launch', () => {
  it('aligns the nose with the air on departure and retains the parked heading at walking speed', () => {
    const plan = planDeckLaunch(at, { ...zero, z: -2 }, Math.PI / 2, false, () => 20);
    expect(plan.y - at.y).toBeGreaterThan(HULL_CLEARANCE);
    expect(plan.y - at.y).toBeLessThan(4);
    const { forward } = bodyAxes(plan.quat);
    expect(forward.x).toBeLessThan(-.95);
    expect(forward.z).toBeCloseTo(0);
    expect(plan.vel.x).toBeLessThan(-40);
    expect(plan.vel.y).toBeGreaterThan(6);
    const angleOfAttack = Math.asin(forward.y) - Math.atan2(plan.vel.y, -plan.vel.x);
    expect(angleOfAttack).toBeGreaterThan(0);
    expect(angleOfAttack).toBeLessThan(.05);
  });

  it('probes uphill terrain ahead of the moving board and retains the real bearing', () => {
    const v = { x: 33, y: 4, z: 44 };
    const floor = (x: number, z: number) => x > at.x + 8 && z > at.z + 8 ? 37 : 20;
    const plan = planDeckLaunch(at, v, 0, true, floor);
    expect(plan.y + .3 * plan.vel.y).toBeGreaterThan(37 + HULL_CLEARANCE);
    expect(plan.turn).toBe(0);
    expect(plan.vel.x / plan.vel.z).toBeCloseTo(.75, 6);
    expect(Math.hypot(plan.vel.x, plan.vel.z)).toBeGreaterThanOrEqual(.92 * 55);
    const { forward } = bodyAxes(plan.quat);
    expect(forward.x / forward.z).toBeCloseTo(.75, 6);
  });

  it('follows either side of a continuous ridge without losing horizontal speed', () => {
    for (const side of [-1, 1]) {
      const floor = (x: number, z: number) => {
        const distance = Math.hypot(x - at.x, z - at.z);
        return at.y + (side * (x - at.x) > at.z - z ? 0 : distance);
      };
      const plan = planDeckLaunch(at, { ...zero, z: -40 }, 0, true, floor);
      expect(plan.turn).toBeCloseTo(-side * 50 * Math.PI / 180, 6);
      expect(plan.y).toBeCloseTo(at.y + HULL_CLEARANCE + .65);
      expect(Math.hypot(plan.vel.x, plan.vel.z)).toBeCloseTo(.92 * 40);
      const { forward } = bodyAxes(plan.quat);
      expect(forward.x / forward.z).toBeCloseTo(plan.vel.x / plan.vel.z, 6);
      for (let t = 0; t < 2; t += .1) {
        const surface = floor(at.x + t * plan.vel.x, at.z + t * plan.vel.z);
        expect(plan.y + t * plan.vel.y - surface).toBeGreaterThan(HULL_CLEARANCE);
      }
    }
  });

  it('checks the wings as a second outcrop closes the departure beyond 80 metres', () => {
    const floor = (x: number, z: number) => {
      const across = x - at.x, along = at.z - z;
      const range = Math.hypot(across, along);
      const slope = range < 82 ? 1 : Math.tan(59 * Math.PI / 180);
      return at.y + (across > along * slope ? 0 : range);
    };
    const plan = planDeckLaunch(at, { ...zero, z: -40 }, 0, true, floor);
    expect(plan.turn).toBeCloseTo(-70 * Math.PI / 180, 6);
    expect(plan.y).toBeCloseTo(at.y + HULL_CLEARANCE + .65);
    const out = bodyAxes(plan.quat).right;
    for (const wing of [-4, 0, 4]) {
      const x = at.x + plan.vel.x * 2.5 + out.x * wing;
      const z = at.z + plan.vel.z * 2.5 + out.z * wing;
      expect(floor(x, z)).toBe(at.y);
    }
  });

  it('keeps its heading in a bowl with no safer exit', () => {
    const bowl = (x: number, z: number) => at.y + Math.hypot(x - at.x, z - at.z);
    const plan = planDeckLaunch(at, { ...zero, z: -40 }, 0, true, bowl);
    expect(plan.turn).toBe(0);
    expect(plan.vel.x).toBeCloseTo(0);
    expect(plan.vel.z).toBeCloseTo(-.92 * 40);
    expect(plan.y).toBeGreaterThan(at.y + 25);
  });

  it('converts a dive into forward speed without discarding an existing climb', () => {
    for (const y of [-38, 18]) {
      const v = { x: -12, y, z: -24 };
      const plan = planDeckLaunch(at, v, 0, true, () => -50);
      expect(Math.hypot(plan.vel.x, plan.vel.y, plan.vel.z)).toBeGreaterThanOrEqual(
        .92 * Math.hypot(v.x, v.y, v.z) - 1e-5
      );
      expect(plan.vel.y).toBeGreaterThanOrEqual(Math.max(.92 * v.y, 0));
      expect(plan.y).toBe(at.y);
    }
  });
});
