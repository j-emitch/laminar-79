import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { HALF_SWELL_SECONDS, surfApproach } from '../src/sim/surf';
import type { CraftTierId } from '../src/sim/types';

function fly(tier: CraftTierId, phase: 'crest' | 'trough', dive = false) {
  const enc = region('twin_mirrors');
  const sim = new FluidSimEngine(8034);
  const spawn: CraftSpawnConfig = {
    id: 'p', isPlayer: true, tier, name: 'Pilot', pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
    upgrades: { governorStripped:false, harmonicCapacitor:false, counterRotatingRotor:false, vortexSculptor:false },
  };
  surfApproach(spawn, enc.terrainConfig.waterLevel!);
  const arrivalTick = phase === 'crest' ? undefined : Math.round(HALF_SWELL_SECONDS / FIXED_DT);
  sim.initWorld({ ...enc, expedition: true, spawns: [spawn], encounterId: enc.id, arrivalTick });
  const p = sim.getPlayer()!, f = p.flight!;
  const c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.surf = phase;
  let tick = 0, rise = 0, snapshot = '', depth = 0;
  for (let i = 1; i <= 320; i++) {
    const signals = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: dive && i >= 105 && i < 160,
    } });
    chorusStep(sim, signals);
    if (i === 40) expect(c.oceanCue.startsWith(phase.toUpperCase())).toBe(true);
    if (signals.recentWaterSplash && !tick) {
      tick = i;
      rise = p.vel.y;
      snapshot = c.oceanCue;
    }
    depth = Math.max(depth, f.depthM);
  }
  expect(c.coupled || c.recorder).toBe(false);
  expect(tick).toBeGreaterThan(0);
  return { tick, rise, snapshot, cue: c.oceanCue, depth };
}

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'separates the two practice takes for %s and retains a readable result after exit', tier => {
    const crest = fly(tier, 'crest'), trough = fly(tier, 'trough');
    expect(crest.snapshot).toMatch(/^SEA \+3/);
    expect(trough.snapshot).toMatch(/^SEA -2/);
    expect(crest.cue).toBe(crest.snapshot);
    expect(trough.cue).toBe(trough.snapshot);
    expect(crest.rise - trough.rise).toBeGreaterThan(18);
    expect(trough.tick - crest.tick).toBeGreaterThan(60);
    expect(crest.depth + trough.depth).toBe(0);
  });

it('allows early penetration and still reports a dive instead of a skip', () => {
  const flight = fly('stardust', 'crest', true);
  expect(flight.depth).toBeGreaterThan(3);
  expect(flight.snapshot).toContain('GLIDE');
});
