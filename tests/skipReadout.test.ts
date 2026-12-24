import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { instruments } from '../src/cockpit/flightInstruments';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { HALF_SWELL_SECONDS, surfApproach } from '../src/sim/surf';

function trough(tier: 'stardust' | 'velvet_saucer', offset = 0, extra = 0, phase = 0) {
  const sim = new FluidSimEngine(1979), world = region('twin_mirrors');
  const spawn: CraftSpawnConfig = {
    id: 'p', tier, name: 'Pilot', isPlayer: true, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  surfApproach(spawn, world.terrainConfig.waterLevel!);
  spawn.pos.x += offset;
  spawn.vel.z -= extra;
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  sim.tickCount = Math.round(HALF_SWELL_SECONDS / FIXED_DT) + phase;
  sim.simTime = sim.tickCount * FIXED_DT;
  const p = sim.getPlayer()!, c = p.flight!.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.surf = 'trough';
  const contacts: number[] = [], speeds: string[] = [], pages: string[] = [], warnings: string[] = [];
  for (let i = 1; i <= 820; i++) {
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: i >= 105 && i <= 174,
    } });
    chorusStep(sim, s);
    if (s.recentWaterSplash) {
      contacts.push(i);
      speeds.push((p.vel.y >= 0 ? '+' : '') + p.vel.y.toFixed(1));
    }
    pages[i] = c.oceanCue;
    warnings[i] = instruments(s, p).hazard;
  }
  return { contacts, speeds, pages, warnings };
}

it('holds both Trough impacts long enough to compare and starts over after open air', () => {
  const { contacts, speeds, pages } = trough('stardust', -2, 1, 24);
  const [first, second, fresh] = contacts;
  expect(second - first).toBeLessThan(72);
  expect(speeds.slice(0, 2)).toEqual(['+20.1', '+1.7']);
  expect(pages[second]).toBe(pages[first]);
  const comparison = '#1 +20.1 · #2 +1.7M/S';
  expect(pages.filter(c => c === comparison)).toHaveLength(144);
  expect(pages[first + 144]).toBe(comparison);
  expect(pages[fresh - 1]).toBe('SEA -2.3M · +1.7M/S');
  expect(pages[fresh]).toContain(speeds[2]);
  expect(pages[fresh]).not.toContain(speeds[0]);
});

it('preserves the reference for a third skip without cutting short the second reading', () => {
  const { contacts, speeds, pages } = trough('stardust', 4, 1, 24);
  const pair = `#1 ${speeds[0]} · #2 ${speeds[1]}M/S`;
  const triple = `#1 ${speeds[0]} · #3 ${speeds[2]}M/S`;
  expect(pages[contacts[2]]).toBe(pair);
  expect(pages.filter(c => c === pair)).toHaveLength(144);
  expect(pages.filter(c => c === triple)).toHaveLength(144);
  expect(pages[700]).toContain(speeds[2]);
  expect(pages[800]).not.toContain(speeds[2]);
});

it('retains the Saucer comparison after a load warning at second contact', () => {
  const { contacts, speeds, pages, warnings } = trough('velvet_saucer');
  expect(warnings[contacts[1]]).toBe('EASE LOAD');
  const comparison = pages.findIndex(c => c?.startsWith('#1'));
  expect(warnings[comparison]).toBe('');
  expect(pages[comparison]).toBe(`#1 ${speeds[0]} · #2 ${speeds[1]}M/S`);
});
