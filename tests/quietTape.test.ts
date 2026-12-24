import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { RECORDER, recorderApproach, waterSpeed } from '../src/sim/recorder';
import type { CraftTierId } from '../src/sim/types';

// Follow the live advice. Only the optional idle and depth corrections
// differ between the successful precision passes and the missed tapes.
function offshore(tier: CraftTierId, delay: number, trim: boolean, idle = true, practiceTick = 0) {
  const sim = new FluidSimEngine(2229), world = region('twin_mirrors');
  const spawn = {
    id: 'p', name: 'Pilot', isPlayer: true, tier, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!, true);
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, practiceTick, spawns: [spawn] });
  const p = sim.getPlayer()!, f = p.flight!, c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.openWater = true;
  const velvet = tier === 'velvet_saucer';
  let dive = Infinity, ride = Infinity, cut = Infinity, tap = Infinity, power = Infinity;
  let pull = Infinity, assist = Infinity, ease = Infinity, level = Infinity;
  let depth = 0, speed = 0, safe = Infinity, lower = 0;
  const cues = new Set<string>();
  for (let i = 0; i < 4200; i++) {
    const cue = c.oceanCue, action = i + delay;
    cues.add(cue);
    if (cue.includes('DIVE TO SPLASH')) dive = Math.min(dive, action);
    if (cue.startsWith('RELEASE · RIDE')) ride = Math.min(ride, action);
    if (cue.includes('0 FOR IDLE') && idle) cut = Math.min(cut, action);
    if (cue.includes('TAP UP') && trim) tap = Math.min(tap, action);
    if (cue.includes('SHIFT TO')) power = Math.min(power, action);
    if (cue === 'PULL UP AT VENT') pull = Math.min(pull, action);
    if (cue.includes('SPACE')) assist = Math.min(assist, action);
    if (cue.startsWith('RELEASE') && i >= assist) ease = Math.min(ease, action);
    if (cue === 'LOWER NOSE GENTLY') {
      level = Math.min(level, action);
      lower++;
    }
    const engaged = i >= assist && i < ease;
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent',
      throttleUp: (i >= dive && i < ride) || (i >= power && i < power + (velvet ? 48 : 75)),
      throttleCut: i === cut,
      pitchDown: (i >= dive && i < ride) || (i >= level && i < level + 25),
      pitchUp: (i >= tap && i < tap + 18) || (i >= pull && i < ease),
      signature: engaged, boost: tier === 'stardust' && engaged, yawLeft: velvet && engaged,
    } });
    chorusStep(sim, s);
    if (p.pos.z < RECORDER.z && !depth) {
      depth = f.depthM;
      speed = waterSpeed(p);
    }
    if (c.recorder) safe = Math.min(safe, i);
    if (i > safe + (tier === 'sol_drifter' && idle ? 940 : 2)) break;
  }
  expect(c.recorder).toBe(true);
  expect(cues.has('HI-FI · 0 FOR IDLE')).toBe(true);
  return { depth, speed, cues, lower, tape: cues.has('SAFE · HI-FI TAPE') };
}

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'gets a quiet pass, restarts and brings home the second track in %s', tier => {
    const run = offshore(tier, 24, true);
    expect(run.tape).toBe(true);
    expect(run.speed).toBeLessThan(19);
    expect(run.cues.has('HI-FI · SHIFT TO 50%')).toBe(true);
    expect([...run.cues].some(c => c.includes('HI-FI ≤'))).toBe(true);
    if (tier === 'velvet_saucer') {
      // Instantaneous drift at 250 m suggests a correction, but the
      // incoming current takes the centred line through the quiet beam.
      expect([...run.cues].some(c => c.includes('SLIDE'))).toBe(false);
    }
    if (tier === 'sol_drifter') {
      expect(run.cues).toContain('01 · DRIVE LOST AT ORION');
      expect(run.cues).toContain('01 · I CAN STILL GLIDE');
      expect([...run.cues].some(c => c.startsWith('SAFE · FLAPS'))).toBe(true);
    }
  });

it('allows powered recovery without resolving the faint track', () => {
  const powered = offshore('sol_drifter', 24, true, false);
  expect(powered.speed).toBeGreaterThan(22);
  expect(powered.tape).toBe(false);
  expect(powered.cues).toContain('SAFE · HI-FI POWERED');
});

it.each([true, false])('can correct a too-deep Stardust line with one short pull (tap=%s)', trim => {
  const pass = offshore('stardust', 14, trim);
  expect(pass.cues).toContain('HI-FI · TAP UP TO 14M');
  expect(pass.depth < 16.5).toBe(trim);
  expect(pass.tape).toBe(trim);
  if (!trim) expect(pass.cues).toContain('SAFE · HI-FI TOO DEEP');
});

it.each(['velvet_saucer', 'stardust'] as const)(
  'gets the tape with a third of a second of reaction time on %s', tier => {
    const pass = offshore(tier, 40, true);
    expect(pass.tape).toBe(true);
    expect(pass.cues).not.toContain('SKIPPED · EASE OFF');
  });


it.each(['sol_drifter', 'stardust'] as const)(
  'keeps the offshore nose correction readable until the pilot responds in %s', tier => {
    // One tenth of a second into the train gives Stardust a steep
    // exit. On the unshifted line it now settles hands off.
    const pass = offshore(tier, 31, true, true, tier === 'stardust' ? 12 : 0);
    expect(pass.lower).toBeGreaterThanOrEqual(31);
    expect(pass.lower).toBeLessThan(48);
    expect(pass.tape).toBe(true);
  });

it('lets the unshifted Stardust exit settle hands off on the same response time', () => {
  const pass = offshore('stardust', 31, true);
  expect(pass.lower).toBe(0);
  expect(pass.tape).toBe(true);
});
