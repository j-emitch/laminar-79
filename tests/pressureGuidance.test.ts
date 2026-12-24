import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { RECORDER, recorderApproach } from '../src/sim/recorder';

// Follow each fresh cue after a reaction delay. Hold the deep offshore
// entry unchanged for the control, including the late Hi-Fi corrections.
function offshore(technique: 'deep' | 'corrected' | 'right') {
  const vector = technique === 'right';
  const sim = new FluidSimEngine(7937), world = region('twin_mirrors');
  const spawn = {
    id: 'p', name: 'Pilot', isPlayer: true, tier: vector ? 'velvet_saucer' as const : 'stardust' as const,
    pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!, true);
  if (!vector) {
    spawn.pos.x += 2;
    spawn.vel.z -= 2;
  }
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  if (!vector) {
    sim.tickCount = 100;
    sim.simTime = sim.tickCount * FIXED_DT;
  }
  const p = sim.getPlayer()!, f = p.flight!, c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.openWater = true;
  const calls: number[] = [];
  let dive = Infinity, ride = Infinity, trim = -Infinity, cut = Infinity, power = Infinity;
  let pull = Infinity, jets = Infinity, release = Infinity, level = Infinity;
  let peak = 0, depth = 0;
  for (let i = 0; i < 3500 && !c.recorder; i++) {
    const cue = c.oceanCue, action = i + (vector ? 28 : 32);
    if (cue.includes('DIVE TO SPLASH')) dive = Math.min(dive, action);
    if (cue.startsWith('RELEASE · RIDE')) ride = Math.min(ride, action);
    if (cue.includes('TAP UP') && i > trim + 52) {
      if (cue.startsWith('TAP UP')) {
        if (technique === 'corrected') {
          expect(cue).toMatch(/14M · \d{3}°$/);
          calls.push(i);
          trim = action;
        }
      } else trim = action;
    }
    if (cue.includes('0 FOR IDLE')) cut = Math.min(cut, action);
    if (cue.includes('SHIFT TO')) power = Math.min(power, action);
    if (cue === 'PULL UP AT VENT') pull = Math.min(pull, action);
    if (cue.includes('SPACE')) jets = Math.min(jets, action);
    if (cue.startsWith('RELEASE') && i >= jets) release = Math.min(release, action);
    if (cue === 'LOWER NOSE GENTLY') level = Math.min(level, action);
    const entering = i >= dive && i < ride, engaged = i >= jets && i < release;
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', throttleCut: i === cut,
      throttleUp: entering || (i >= power && i < power + (vector ? 48 : 75)),
      pitchDown: entering || (i >= level && i < level + 23),
      pitchUp: (i >= trim && i < trim + 18) || (i >= pull && i < release),
      yawRight: vector && engaged, boost: !vector && engaged, signature: engaged,
    } });
    chorusStep(sim, s);
    peak = Math.max(peak, f.depthM);
    if (!depth && p.pos.z <= RECORDER.z) depth = f.depthM;
  }
  expect(c.recorder).toBe(true);
  return { peak, calls, depth, level, tape: c.oceanCue.includes('HI-FI TAPE') };
}

it('leads the deep line, preserves the compass and waits for the response to settle', () => {
  const line = offshore('corrected');
  expect(line.calls).toHaveLength(2);
  expect(line.calls[1] - line.calls[0]).toBeGreaterThan(144);
  expect(line.peak).toBeLessThan(22);
  expect(line.depth).toBeLessThan(16.5);
  expect(line.tape).toBe(true);
});

it('leaves a deep pass possible when the pilot declines the early taps', () => {
  const line = offshore('deep');
  expect(line.peak).toBeGreaterThan(24);
  expect(line.depth).toBeGreaterThan(17);
  expect(line.tape).toBe(false);
});

it('settles a steep right vector with one short nose-down correction', () => {
  const line = offshore('right');
  expect(Number.isFinite(line.level)).toBe(true);
  expect(line.tape).toBe(true);
});
