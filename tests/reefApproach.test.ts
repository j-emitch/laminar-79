import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { instruments } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { qFromAxisAngle, qMul, vec3 } from '../src/sim/math';
import type { CraftTierId } from '../src/sim/types';

function approach(tier: CraftTierId, x: number, yaw: number, react: boolean, pelagia = false) {
  const sim = new FluidSimEngine(1979);
  const id = pelagia ? 'twin_mirrors' : 'free_flight';
  const world = region(id);
  const speed = pelagia ? 74 : 110;
  sim.initWorld({
    ...world, expedition: true, encounterId: id, spawns: [{
      id: 'pilot', name: 'Pilot', isPlayer: true, tier,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
      pos: vec3(x, world.terrainConfig.waterLevel! + 4, pelagia ? 400 : 990),
      vel: vec3(speed * Math.sin(yaw), -9, -speed * Math.cos(yaw)),
      quat: qMul(qFromAxisAngle(vec3(0, 1, 0), -yaw), qFromAxisAngle(vec3(1, 0, 0), -0.1)),
    }],
  });
  const p = sim.getPlayer()!, f = flightOf(p);
  let first = Infinity, last = -1, gap = 0, hit = Infinity, pull = Infinity;
  let depth = 0, splashes = 0, exit = Infinity, disagree = 0;
  for (let i = 0; i < 950; i++) {
    if (pelagia && p.pos.z < 135) pull = Math.min(pull, i);
    const s = sim.step({ pilot: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', throttleUp: i < 85,
      pitchDown: i < (pelagia ? 28 : 17), pitchUp: i >= pull && i < pull + (pelagia ? 48 : 75),
      signature: pelagia && tier !== 'stardust' && i >= pull && i < pull + 40,
      boost: pelagia && tier === 'stardust' && i >= pull && i < pull + 55,
    } });
    if (s.recentWaterSplash) splashes++;
    if (s.recentTerrainScrape) { hit = i; break; }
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
      if (react && !pelagia) pull = first + 37;
    }
  }
  return { first, last, hit, depth, splashes, exit, gap, disagree };
}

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
    const pass = approach(tier, 0, 0, true, true);
    expect(pass.exit).toBeLessThan(900);
    expect(pass.first).toBe(Infinity);
    expect(pass.disagree).toBe(0);
    expect(pass.splashes).toBe(1);
  });
});
