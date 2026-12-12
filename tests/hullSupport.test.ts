import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { HULL_CLEARANCE, skim } from '../src/sim/depths';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { hullSupport } from '../src/sim/hullSupport';
import { vDot, vec3, vLen, vLerp, vSub } from '../src/sim/math';
import { surfaceAt, SWELL_EPOCH } from '../src/sim/swell';
import type { CraftTierId } from '../src/sim/types';

function launch(tier: CraftTierId) {
  const world = region('twin_mirrors'), sim = new FluidSimEngine(8034);
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  return { field: sim.terrain, p: sim.getPlayer()!, gravity: world.planetarySystem.surfaceGravity };
}

it('spreads the load across the original Sol crease while preserving the actual keel intersection', () => {
  const { field, p, gravity } = launch('sol_drifter');
  // Recorded Sol contacts one tick apart. Reconstruct that exact mesh on
  // the local wave clock by equating the phases in sqrt(g*k) * time.
  const a = vec3(350.000024, 0, 696.686356), b = vec3(350.000024, 0, 696.124197);
  const before = vec3(0, -6.419594, -67.089957), after = vec3(0, -6.188603, -67.090668);
  const point: number[] = [], disc: number[] = [];
  for (let i = 0; i <= 200; i++) {
    const f = i / 200, pos = vLerp(a, b, f);
    const t = (167 + f) * FIXED_DT * Math.sqrt(9.81 / gravity) - SWELL_EPOCH;
    const sea = surfaceAt(field, pos.x, pos.z, t);
    if (i === 0) expect(sea.height).toBeCloseTo(46.20992, 5);
    if (i === 200) expect(sea.height).toBeCloseTo(46.24512, 5);
    const support = hullSupport(field, pos, t, p.wingspan, sea);
    expect(support.height).toBe(sea.height);
    expect(support.velocity).toEqual(sea.velocity);
    for (const contact of [sea, support]) {
      p.pos = { ...pos };
      p.vel = vLerp(before, after, f);
      const speed = vLen(vSub(p.vel, sea.velocity));
      skim(p, contact, false, FIXED_DT);
      const departure = vSub(p.vel, sea.velocity);
      expect(vLen(departure)).toBeLessThanOrEqual(speed);
      expect(vDot(departure, sea.normal)).toBeGreaterThanOrEqual(-1e-9);
      expect(p.pos.y).toBe(sea.height + HULL_CLEARANCE);
      (contact === sea ? point : disc).push(p.vel.y);
    }
  }
  const jump = (a: number[]) => Math.max(...a.slice(1).map((v, i) => Math.abs(v - a[i])));
  expect(jump(point)).toBeGreaterThan(20);
  expect(jump(disc)).toBeLessThan(.02);
  expect(Math.abs(disc[200] - disc[0])).toBeLessThan(2);
});

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'keeps %s clear of the centre face without adding energy across oblique contacts', tier => {
    const { field, p } = launch(tier);
    let seed = 17716, constrained = 0;
    const draw = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 400; i++) {
      const pos = vec3(310 + draw() * 220, 0, 585 + draw() * 300), t = draw() * 64;
      const sea = surfaceAt(field, pos.x, pos.z, t);
      const pad = hullSupport(field, pos, t, p.wingspan, sea);
      p.controls.yaw = 2 * draw() - 1;
      p.controls.signature = draw();
      p.pos = pos;
      p.vel = vec3(30 * (draw() - .5), -4 - draw() * 8, -45 - draw() * 34);
      const incoming = vSub(p.vel, sea.velocity);
      if (vDot(incoming, sea.normal) > 0) continue;
      const probe = { ...p, pos: { ...pos }, vel: { ...p.vel }, omega: { ...p.omega } };
      const planing = i % 2 === 1;
      skim(probe, { ...pad, faces: undefined }, planing, FIXED_DT);
      if (vDot(vSub(probe.vel, sea.velocity), sea.normal) < -.1) constrained++;
      skim(p, pad, planing, FIXED_DT);
      const outgoing = vSub(p.vel, sea.velocity);
      expect(vDot(outgoing, sea.normal)).toBeGreaterThanOrEqual(-1e-9);
      expect(vLen(outgoing)).toBeLessThanOrEqual(vLen(incoming) + 1e-9);
    }
    expect(constrained).toBeGreaterThan(0);
  });
