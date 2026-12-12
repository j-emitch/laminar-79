import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { recorderApproach } from '../src/sim/recorder';
import type { CraftTierId } from '../src/sim/types';

function fly(tier: CraftTierId, miss = '', wait = 18) {
  const sim = new FluidSimEngine(1979);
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
  let pull = Infinity, lift = false;
  for (let i = 0; i < 1350; i++) {
    if (p.pos.z <= 135) pull = Math.min(i, pull);
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode:'persistent', throttleUp: i >= wait && i < 101,
      pitchDown: i >= wait && i < (tier === 'stardust' ? 48 : 65) && miss !== 'idle',
      pitchUp: i >= pull && i < pull+85 && miss !== 'sink',
    }});
    if (miss === 'interrupted' && i === 485) continue;
    chorusStep(sim, s);
    if (f.medium !== 'air' && c.recorder) throw Error('premature recovery');
    cues.add(c.oceanCue);
    if (c.oceanCue.startsWith('LOCKED')) lift = true;
    if (c.recorder || i > 800 && !lift) break;
  }
  return { c, f, lift, cues };
}

it.each(['sol_drifter','velvet_saucer','stardust'] as const)('recovers the recorder and clears the vent in a %s', tier => {
  const { c, f, lift, cues } = fly(tier);
  expect(lift).toBe(true);
  expect(cues.has('PULL UP AT VENT')).toBe(true);
  expect(c.recorder).toBe(true);
  expect(f.chart.qualifications).toEqual([]);
});

it.each(['idle', 'side', 'sink', 'interrupted'])('denies a %s approach', miss => {
  const { c, lift } = fly('sol_drifter', miss);
  expect(lift).toBe(['sink','interrupted'].includes(miss));
  expect(c.recorder).toBe(false);
});
