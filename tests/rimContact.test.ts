import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { CHORUS, ChorusFlight, chorusStep, wingSpawn } from '../src/sim/chorus';
import { type CraftSpawnConfig, FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { vLen, vSub } from '../src/sim/math';
import { SPACE_ALTITUDE } from '../src/sim/passage';
import { orbitalContact } from '../src/sim/orbitalContact';
import { atmosphericContact, sweepRims } from '../src/sim/rimContact';
import { calypsoApproach } from '../src/sim/velvetPilot';

function incoming(mode: 'crew' | 'rival' | 'solo' = 'crew') {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player: CraftSpawnConfig = {
    id: 'player', isPlayer: true, autoTrim: true, name: 'Pilot', tier: 'sol_drifter',
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
  };
  calypsoApproach(player);
  const wing = wingSpawn(player, 'velvet_shear');
  if (mode === 'rival') wing.id = 'rival';
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const [p, w] = sim.aircraft;
  const c = new ChorusFlight('practice', 'velvet_shear');
  if (mode !== 'solo') p.flight!.chorus = c;
  const radius = (w.wingspan + p.wingspan) / 2;
  p.vel.x = 15;
  w.vel.x = -15;
  w.pos = { ...p.pos, x: p.pos.x + radius + 15 * FIXED_DT };
  return { sim, p, w, c, radius };
}

it('sweeps a relative fast crossing, ignores a grazing miss and partitions the atmospheric boundary', () => {
  const { p, w, radius } = incoming();
  const time = FIXED_DT / 2;
  w.pos.x = p.pos.x + radius + 5400 * time;
  w.vel.x = p.vel.x - 5400;
  expect(atmosphericContact(p, w, FIXED_DT)?.time).toBeCloseTo(time, 12);
  w.pos.z = p.pos.z + radius + 0.001;
  expect(atmosphericContact(p, w, FIXED_DT)).toBeUndefined();
  w.pos.z = p.pos.z;
  p.pos.y = w.pos.y = SPACE_ALTITUDE;
  expect(sweepRims(p, w, FIXED_DT)).toBeDefined();
  expect(atmosphericContact(p, w, FIXED_DT)).toBeUndefined();
  w.pos.y -= 0.001;
  expect(atmosphericContact(p, w, FIXED_DT)).toBeDefined();
  w.vel.x = p.vel.x + 1;
  expect(atmosphericContact(p, w, FIXED_DT)).toBeUndefined();
});

it('conserves pair momentum, dissipates normal motion once, and invalidates a pending pass', () => {
  const { sim, p, w, c, radius } = incoming();
  expect(w.id).toBe(CHORUS);
  Object.assign(c.wingmate, { lastTick: 0, world: 'velvet_shear', requested: true, passing: true, matched: true,
    stable: 119, liftShared: true, strain: 0.2 });
  const hit = atmosphericContact(p, w, FIXED_DT)!;
  expect(hit.time).toBeCloseTo(FIXED_DT / 2, 12);
  expect(hit.player.x * p.mass + hit.wing.x * w.mass).toBeCloseTo(0, 10);
  expect(hit.player.z + hit.wing.z).toBeCloseTo(0, 10);
  chorusStep(sim, sim.step({}));
  const reduced = p.mass * w.mass / (p.mass + w.mass);
  const lost = -0.5 * reduced * 30 ** 2 * (1 - 0.42 ** 2);
  let work = 0;
  for (const craft of [p, w]) {
    const e = craft.aero.energyBudget!;
    work += e.constraints * craft.mass;
    expect(e.constraints + e.aerodynamics + e.wind + e.gravity + e.thrust).toBeCloseTo(e.kineticDelta, 8);
  }
  expect(work).toBeCloseTo(lost, 7);
  expect(vLen(vSub(w.pos, p.pos))).toBeCloseTo(radius + 30 * 0.42 * FIXED_DT / 2, 2);
  expect(c.exchanged || c.leading || c.wingmate.passing || c.wingmate.matched).toBe(false);
  expect(c.wingmate.stable).toBe(0);
  expect(c.wingmate.rapport).toBe(1);
  expect(c.wingmate.strain).toBeGreaterThan(0.19);
  expect(c.pilotCue).toBe('CHORUS · BREAKING WIDE');
  chorusStep(sim, sim.step({}));
  for (const craft of [p, w]) expect(craft.aero.energyBudget!.constraints).toBe(0);
});

it.each(['solo', 'rival'] as const)('leaves a near-identical %s approach outside crew contact', mode => {
  const { sim, p, w } = incoming(mode);
  sim.step({});
  for (const craft of [p, w]) expect(craft.aero.energyBudget!.constraints).toBe(0);
  expect(p.vel.x - w.vel.x).toBeGreaterThan(29);
});

it.each([
  [-0.0001, -0.0001], [-0.25, 0.25], [0.25, -0.25], [0, 0], [0.0001, 0.0001],
])('resolves a single strike across the handoff at %f m and %f m from the space boundary', (a, b) => {
  const { sim, p, w, c, radius } = incoming();
  p.pos.y = SPACE_ALTITUDE + a;
  w.pos.y = SPACE_ALTITUDE + b;
  const inSpace = Math.min(a, b) >= 0;
  expect(!!orbitalContact(p, w, FIXED_DT)).toBe(inSpace);
  expect(!!atmosphericContact(p, w, FIXED_DT)).toBe(!inSpace);
  sim.step({});
  expect(c.orbitStruck).toBe(inSpace);
  expect(c.wingmate.breakaway > 0).toBe(!inSpace);
  const reduced = p.mass * w.mass / (p.mass + w.mass);
  const normalSquared = 30 ** 2 * (1 - ((a - b) / radius) ** 2);
  const work = () => p.mass * p.aero.energyBudget!.constraints + w.mass * w.aero.energyBudget!.constraints;
  expect(work()).toBeCloseTo(-0.5 * reduced * normalSquared * (1 - 0.42 ** 2), 6);
  sim.step({});
  expect(work()).toBe(0);
});
