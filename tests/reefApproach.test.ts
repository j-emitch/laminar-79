import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { instruments } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { qFromAxisAngle, qMul, vec3 } from '../src/sim/math';
import type { CraftTierId } from '../src/sim/types';

const lines = {
  wall: { id: 'free_flight', speed: 107, z: 987, throttle: 83, down: 18, up: 75, delay: 37 },
  reef: { id: 'free_flight', speed: 110, z: 990, throttle: 85, down: 17, up: 75, delay: 37 },
  vent: { id: 'twin_mirrors', speed: 74, z: 400, throttle: 85, down: 28, up: 48, delay: 0 },
  shoal: { id: 'twin_mirrors', speed: 67, z: 350, throttle: 80, down: 18, up: 76, delay: 46 },
} as const;

function approach(tier: CraftTierId, x: number, yaw: number, react: boolean, line: keyof typeof lines = 'reef') {
  const vent = line === 'vent';
  const sim = new FluidSimEngine(1979);
  const { id, speed, z, throttle, down, up, delay } = lines[line];
  const world = region(id);
  sim.initWorld({
    ...world, expedition: true, encounterId: id, spawns: [{
      id: 'pilot', name: 'Pilot', isPlayer: true, tier,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
      pos: vec3(x, world.terrainConfig.waterLevel! + 4, z),
      vel: vec3(speed * Math.sin(yaw), -9, -speed * Math.cos(yaw)),
      quat: qMul(qFromAxisAngle(vec3(0, 1, 0), -yaw), qFromAxisAngle(vec3(1, 0, 0), -0.1)),
    }],
  });
  const p = sim.getPlayer()!, f = flightOf(p);
  let first = Infinity, last = -1, gap = 0, hit = Infinity, pull = Infinity;
  let depth = 0, splashes = 0, exit = Infinity, disagree = 0;
  let contacts = 0, constrained = 0;
  for (let i = 0; i < (line === 'wall' ? 1350 : 950); i++) {
    if (vent && p.pos.z < 135) pull = Math.min(pull, i);
    const s = sim.step({ pilot: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', throttleUp: i < throttle,
      pitchDown: i < down, pitchUp: i >= pull && i < pull + up,
      signature: vent && tier !== 'stardust' && i >= pull && i < pull + 40,
      boost: vent && tier === 'stardust' && i >= pull && i < pull + 55,
    } });
    if (s.recentWaterSplash) splashes++;
    if (s.recentTerrainScrape) {
      hit = Math.min(hit, i);
      contacts++;
      if (line !== 'wall') break;
    }
    if (f.medium !== 'air' && p.aero.energyBudget?.constraints) constrained++;
    if (f.medium === 'air') {
      if (depth > 2) { exit = i; break; }
      continue;
    }
    depth = Math.max(depth, f.depthM);
    const warning = instruments(s, p).hazard === 'SEABED';
    if (warning !== s.playerTerrainWarn) disagree++;
    if (warning) {
      if (last >= 0) gap = Math.max(gap, i - last - 1);
      first = Math.min(first, i);
      last = i;
      if (react && !vent) pull = first + delay;
    }
  }
  return { first, last, hit, depth, splashes, exit, gap, disagree, contacts, constrained };
}

it('distinguishes separate impacts from sustained contact on a glancing Gaia wall', () => {
  const slide = approach('sol_drifter', 32, -0.17, false, 'wall');
  expect(slide.constrained).toBeGreaterThan(250);
  expect(slide.contacts).toBeGreaterThan(1);
  expect(slide.contacts).toBeLessThan(10);
  expect(slide.exit).toBeLessThan(1350);
  expect(slide.splashes).toBe(1);
});

it('warns early enough for the keel to clear a low Pelagia shoal after a delayed pull', () => {
  const miss = approach('sol_drifter', 125, 0, false, 'shoal');
  expect(miss.hit).toBeLessThan(700);
  expect(miss.hit - miss.first).toBeGreaterThan(180);
  expect(miss.disagree).toBe(0);
  const recovered = approach('sol_drifter', 125, 0, true, 'shoal');
  expect(recovered.depth).toBeGreaterThan(7);
  expect(recovered.exit).toBeLessThan(miss.hit);
  expect(recovered.hit).toBe(Infinity);
  expect(recovered.splashes).toBe(1);
  expect(recovered.disagree).toBe(0);
});

it('holds a continuous warning across successive range cells on the opposite tack', () => {
  const miss = approach('sol_drifter', 0, 0.1, false);
  expect(miss.hit).toBeLessThan(350);
  expect(miss.hit - miss.first).toBeGreaterThan(120);
  expect(miss.gap).toBe(0);
  expect(miss.last).toBe(miss.hit - 1);
});

describe.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('%s underwater radar', tier => {
  it('gives time to pull clear on a 110 m/s oblique approach to a narrow Gaia reef', () => {
    const miss = approach(tier, 40, -0.22, false);
    expect(miss.hit).toBeLessThan(350);
    expect(miss.hit - miss.first).toBeGreaterThan(120);
    expect(miss.last).toBe(miss.hit - 1);
    expect(miss.gap).toBe(0);
    expect(miss.disagree).toBe(0);
    const save = approach(tier, 40, -0.22, true);
    expect(save.depth).toBeGreaterThan(4);
    expect(save.exit).toBeLessThan(400);
    expect(save.hit).toBe(Infinity);
    expect(save.splashes).toBe(1);
  });

  it('keeps both the model and the instruments quiet on a clean powered vent line', () => {
    const pass = approach(tier, 0, 0, true, 'vent');
    expect(pass.exit).toBeLessThan(900);
    expect(pass.first).toBe(Infinity);
    expect(pass.disagree).toBe(0);
    expect(pass.splashes).toBe(1);
  });
});
