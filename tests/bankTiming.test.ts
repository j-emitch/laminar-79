import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { RECORDER, recorderApproach } from '../src/sim/recorder';

// Sample the panel at 30 fps and react 32 ticks later, preserving
// independent pitch, power and roll corrections.
function pass(tier: 'sol_drifter' | 'stardust', offset: number, phase = 0, respond = true) {
  const world = region('twin_mirrors'), sim = new FluidSimEngine(151259);
  const spawn = {
    id: 'p', isPlayer: true, name: 'Pilot', tier, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!, true);
  spawn.pos.x += offset;
  if (phase) spawn.vel.z -= 1;
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  sim.tickCount = phase;
  sim.simTime = phase * FIXED_DT;
  const p = sim.getPlayer()!, c = p.flight!.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.openWater = true;
  let dive = Infinity, release = Infinity, cut = Infinity, power = Infinity;
  let trim = -Infinity, pull = Infinity, assist = Infinity, ease = Infinity, level = Infinity;
  let bank = Infinity, x: number | undefined, scrape = false;
  const cues = new Set<string>();
  for (let i = 0; i < 3400 && !c.recorder; i++) {
    if (i % 4 === 0) {
      const cue = c.oceanCue, action = i + 32;
      cues.add(cue);
      if (cue.includes('DIVE TO SPLASH')) dive = Math.min(dive, action);
      if (cue.startsWith('RELEASE · RIDE')) release = Math.min(release, action);
      if (cue.includes('TAP UP') && i > trim + 102) trim = action;
      if (cue.includes('0 FOR IDLE')) cut = Math.min(cut, action);
      if (cue.includes('SHIFT TO')) power = Math.min(power, action);
      if (cue === 'PULL UP AT VENT') pull = Math.min(pull, action);
      if (cue.includes('SPACE')) assist = Math.min(assist, action);
      if (cue.startsWith('RELEASE') && i >= assist) ease = Math.min(ease, action);
      if (cue === 'LOWER NOSE GENTLY') level = Math.min(level, action);
      if (cue.includes('TAP 0.18S')) bank = Math.min(bank, action);
    }
    const engaged = i >= assist && i < ease;
    const pulse = respond && i >= bank && i < bank + Math.round(.18 / FIXED_DT);
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent',
      pitchDown: (i >= dive && i < release) || (i >= level && i < level + 23),
      throttleUp: (i >= dive && i < release) || (i >= power && i < power + 75),
      throttleCut: i === cut,
      pitchUp: (i >= trim && i < trim + 18) || (i >= pull && i < ease),
      rollLeft: pulse && offset > 0, rollRight: pulse && offset < 0,
      signature: engaged, boost: engaged && tier === 'stardust',
    } });
    chorusStep(sim, s);
    scrape ||= s.recentTerrainScrape === true;
    if (p.pos.z <= RECORDER.z && x === undefined) x = p.pos.x;
    if (c.oceanCue === 'MISSED · RISE') break;
  }
  expect(scrape).toBe(false);
  return { cues, bank, x, safe: c.recorder, report: c.oceanCue };
}

it('waits for a short Sol bank to settle on line, then releases the roll without auto-steering', () => {
  const corrected = pass('sol_drifter', 8);
  expect(corrected.cues).toContain('BANK LEFT · TAP 0.18S');
  expect(corrected.cues).toContain('EASE ROLL · AIM 14M');
  expect(corrected.report).toBe('SAFE · HI-FI TAPE');
  expect(Math.abs(corrected.x!)).toBeLessThan(1);
  const missed = pass('sol_drifter', 8, 0, false);
  expect(missed.safe).toBe(false);
  expect(missed.x).toBeGreaterThan(11);
});

it('glides with the tide when it will naturally carry Sol back through the beam', () => {
  const coast = pass('sol_drifter', -8);
  expect(coast.bank).toBe(Infinity);
  expect(coast.report).toBe('SAFE · HI-FI TAPE');
});

it.each(['sol_drifter', 'stardust'] as const)('reverses the tap for %s on a faster offset dive', tier => {
  const shifted = pass(tier, -10, 35);
  expect(shifted.cues).toContain('BANK RIGHT · TAP 0.18S');
  expect(shifted.report).toBe('SAFE · HI-FI TAPE');
  expect(Math.abs(shifted.x!)).toBeLessThan(2);
});
