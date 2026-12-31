import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { instruments } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { HULL_CLEARANCE, seabedContact } from '../src/sim/depths';
import { FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { qFromAxisAngle, qMul, vec3, vLerp } from '../src/sim/math';
import { TerrainField } from '../src/sim/terrain';
import type { CraftTierId } from '../src/sim/types';

const lines = {
  crest: { id: 'free_flight', speed: 106, z: 989.137, throttle: 83, down: 21, up: 85, delay: 37 },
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

it('brackets the first Gaia contact from either side even with both endpoints clear', () => {
  const terrain = new TerrainField(region('free_flight').terrainConfig);
  const a = vec3(17.16956882, 10.87424591, 794.10751021);
  const b = vec3(17.18590893, 10.86435570, 793.55319213);
  const clearance = (pos: typeof a) => pos.y - terrain.heightAt(pos.x, pos.z) - HULL_CLEARANCE;
  const peak = vLerp(a, b, 1 / 6);
  expect(clearance(peak)).toBeLessThan(-1.8);
  for (const [from, to] of [[a, b], [b, a]]) {
    expect(clearance(from)).toBeGreaterThan(0);
    const contact = seabedContact(terrain, from, to, terrain.heightAt(to.x, to.z))!;
    expect(clearance(contact.pos)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.sign(contact.pos.z - peak.z)).toBe(Math.sign(from.z - peak.z));
  }
});

it.each([-0.004, 0.004])('catches a narrow crest at 106 m/s, yaw %s, or lets a timely pull clear it', yaw => {
  const miss = approach('sol_drifter', 14.28, yaw, false, 'crest');
  expect(miss.hit).toBeGreaterThanOrEqual(270);
  expect(miss.hit).toBeLessThan(277);
  expect(miss.hit - miss.first).toBeGreaterThan(120);
  const saved = approach('sol_drifter', 14.28, yaw, true, 'crest');
  expect(saved.depth).toBeGreaterThan(8);
  expect(saved.exit).toBeLessThan(340);
  expect(saved.hit).toBe(Infinity);
  expect(saved.splashes).toBe(1);
});

it('rebounds from the dry Calypso cliff within one physics step of travel', () => {
  const sim = new FluidSimEngine(1979);
  const id = 'velvet_shear';
  sim.initWorld({
    ...region(id), expedition: true, encounterId: id, spawns: [{
      id: 'pilot', name: 'Pilot', isPlayer: true, tier: 'sol_drifter',
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
      pos: vec3(101.43, 160.85, 20.106),
      vel: vec3(14.53, 23.6, -146.59),
      quat: qMul(qFromAxisAngle(vec3(0, 1, 0), -.188),
        qMul(qFromAxisAngle(vec3(1, 0, 0), .118), qFromAxisAngle(vec3(0, 0, 1), .729))),
    }],
  });
  const craft = sim.getPlayer()!;
  let contacts = 0;
  for (let i = 0; i < 12; i++) {
    const { x, y, z } = craft.pos;
    const s = sim.step({ pilot: createEmptyRawKeys() });
    if (s.recentTerrainScrape) {
      contacts++;
      expect(s.overWater).toBe(false);
      expect(craft.vel.z).toBeGreaterThan(0);
    }
    const pos = craft.pos;
    expect(Math.hypot(pos.x - x, pos.y - y, pos.z - z)).toBeLessThan(1.3);
    expect(pos.y - sim.terrain.heightAt(pos.x, pos.z)).toBeGreaterThanOrEqual(HULL_CLEARANCE - 1e-6);
  }
  expect(contacts).toBe(1);
});
