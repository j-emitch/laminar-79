import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { instruments, timedAction } from '../src/cockpit/flightInstruments';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { recorderApproach } from '../src/sim/recorder';

it.each([['stardust', 24], ['stardust', 40], ['velvet_saucer', 32], ['velvet_saucer', 40]] as const)(
  'keeps %s on the channel line with a %i-tick response', (tier, response) => {
    const sim = new FluidSimEngine(123), world = region('twin_mirrors');
    const spawn = {
      id: 'p', name: 'Pilot', isPlayer: true, tier, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    };
    recorderApproach(spawn, world.terrainConfig.waterLevel!);
    sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
    const p = sim.getPlayer()!, f = p.flight!, c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
    const star = tier === 'stardust', cues = new Set<string>();
    let dive = Infinity, ride = Infinity, tap = Infinity, pull = Infinity;
    let assist = Infinity, ease = Infinity, level = Infinity, skips = 0;
    for (let i = 0; i < 1450 && !c.recorder; i++) {
      const active = i >= assist && i < ease;
      const s = sim.step({ p: {
        ...createEmptyRawKeys(), throttleMode: 'persistent', throttleUp: i >= dive && i < ride,
        pitchDown: (i >= dive && i < ride) || (i >= level && i < level + 23),
        pitchUp: (i >= tap && i < tap + 18) || (i >= pull && i < ease),
        signature: active, boost: star && active, yawRight: !star && active,
      } });
      chorusStep(sim, s);
      const cue = c.oceanCue, act = i + 1 + response;
      cues.add(cue);
      if (f.medium === 'air' && i < ride) {
        if (s.recentWaterSplash) skips++;
        if (cue.includes('SHIFT') || cue.startsWith('RELEASE')) {
          expect(timedAction(instruments(s, p))).toBe(cue);
        }
      }
      if (cue.includes('DIVE TO SPLASH')) dive = Math.min(dive, act);
      if (cue.startsWith('RELEASE · RIDE')) ride = Math.min(ride, act);
      if (cue.includes('TAP UP')) tap = Math.min(tap, act);
      if (cue === 'PULL UP AT VENT') pull = Math.min(pull, act);
      if (cue.includes('SPACE')) assist = Math.min(assist, act);
      if (cue.startsWith('RELEASE') && i >= assist) ease = Math.min(ease, act);
      if (cue === 'LOWER NOSE GENTLY') level = Math.min(level, act);
    }
    expect(cues).not.toContain('CLEAR · REJOIN NORTH');
    if (star) expect(skips).toBe(1);
    if (star && response === 40) expect(cues).toContain('TAP UP · AIM 14M');
    if (!star) expect(cues).toContain('RELEASE · CENTER JETS');
    expect(c.recorder).toBe(true);
  });
