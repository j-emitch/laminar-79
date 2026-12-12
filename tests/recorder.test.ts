import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { recorderApproach } from '../src/sim/recorder';
import type { CraftTierId } from '../src/sim/types';

function fly(tier: CraftTierId, miss = '', wait = 18, ring?: boolean) {
  const early = miss === 'early';
  const sim = new FluidSimEngine(early ? 5678 : 1979);
  const enc = region('twin_mirrors');
  const spawn: CraftSpawnConfig = {
    id: 'p', name: 'Pilot', isPlayer: true, tier, pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, enc.terrainConfig.waterLevel!);
  if (miss === 'side') spawn.pos.x += 14;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [spawn] });
  const p = sim.getPlayer()!, f = p.flight!;
  const c = new ChorusFlight('practice', 'twin_mirrors');
  f.chorus = c;
  const cues = new Set<string>();
  let pull = Infinity, lift = false, nearest = Infinity;
  let liftSpeed = 0, charge = 0;
  for (let i = 0; i < 1350; i++) {
    if (p.pos.z <= (early ? 218 : 135)) pull = Math.min(i, pull);
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode:'persistent', throttleUp: i >= wait && i < (early ? 102 : 101),
      pitchDown: i >= wait && i < (early ? 28 : tier === 'stardust' ? 48 : 65) && miss !== 'idle',
      boost: ring !== undefined && i >= pull && i < pull + 115,
      signature: ring === true && i >= pull && i < pull + 115,
      pitchUp: i >= pull && i < pull + (early ? 109 : 85) && miss !== 'sink',
    }});
    if (i === pull + 93) {
      liftSpeed = p.vel.y;
      charge = p.aero.boostCharge!;
    }
    if (miss === 'interrupted' && i === 485) continue;
    chorusStep(sim, s);
    if (f.medium !== 'air') nearest = Math.min(nearest, Math.hypot(p.pos.x, p.pos.z - 100));
    if (f.medium !== 'air' && c.recorder) throw Error('premature recovery');
    cues.add(c.oceanCue);
    if (c.oceanCue.startsWith('LOCKED')) lift = true;
    if (c.recorder || i > 800 && !lift) break;
  }
  return { c, f, lift, cues, nearest, liftSpeed, charge };
}

it.each(['sol_drifter','velvet_saucer','stardust'] as const)('recovers the recorder and clears the vent in a %s', tier => {
  const { c, f, lift, cues } = fly(tier);
  expect(lift).toBe(true);
  expect(cues.has('PULL UP AT VENT')).toBe(true);
  expect([...cues].some(cue => /RIDE JET · [1-9][0-9]* KPA/.test(cue))).toBe(true);
  const assist = tier === 'stardust' ? 'VORTEX' : tier === 'sol_drifter' ? 'FLAPS' : 'VECTOR UP';
  expect([...cues].some(cue => cue.endsWith(assist))).toBe(true);
  expect(c.recorder).toBe(true);
  expect(f.chart.qualifications).toEqual([]);
});

it.each(['idle', 'side', 'sink', 'interrupted'])('denies a %s approach', miss => {
  const { c, lift } = fly('sol_drifter', miss);
  expect(lift).toBe(['sink','interrupted'].includes(miss));
  expect(c.recorder).toBe(false);
});


it('requires underwater support from the plume even after securing the recorder and pulling cleanly', () => {
  const { c, f, lift, nearest } = fly('stardust', 'early', 19);
  expect(lift).toBe(true);
  expect(nearest).toBeGreaterThan(53);
  expect(f.medium).toBe('air');
  expect(c.recorder).toBe(false);
});


it('turns Stardust momentum into a stronger breach with a boosted vortex in the jet', () => {
  const rim = fly('stardust', '', 18, true), bare = fly('stardust', '', 18, false);
  expect(rim.charge).toBeCloseTo(bare.charge, 6);
  expect(rim.liftSpeed).toBeGreaterThan(bare.liftSpeed + .3);
  expect(rim.c.recorder).toBe(true);
});
