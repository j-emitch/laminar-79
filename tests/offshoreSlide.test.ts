import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { RECORDER, recorderApproach } from '../src/sim/recorder';

// React to every instruction after 300 ms. Change the current and the
// approach speed together, holding E for one correction only.
function line(duration: number | 'follow', phase = 156, offset = 0, speed = 0) {
  const world = region('twin_mirrors'), sim = new FluidSimEngine(6396);
  const spawn = {
    id: 'p', name: 'Pilot', tier: 'velvet_saucer' as const, isPlayer: true,
    pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!, true);
  spawn.pos.x += offset;
  spawn.vel.z -= speed;
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  sim.tickCount = phase;
  sim.simTime = phase / 120;
  const p = sim.getPlayer()!, f = p.flight!, c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.openWater = true;
  let dive = Infinity, release = Infinity, slide = Infinity, center = Infinity, trim = -Infinity;
  let cut = Infinity, power = Infinity, pull = Infinity, assist = Infinity, ease = Infinity, level = Infinity;
  let safe = Infinity, x: number | undefined;
  const cues = new Set<string>();
  for (let i = 0; i < 3350; i++) {
    const cue = c.oceanCue, action = i + 36;
    cues.add(cue);
    if (cue.includes('DIVE TO SPLASH')) dive = Math.min(dive, action);
    if (cue.startsWith('RELEASE · RIDE')) release = Math.min(release, action);
    if (cue.includes('SLIDE RIGHT')) slide = Math.min(slide, action);
    else if (i >= slide) center = Math.min(center, action);
    if (cue.includes('TAP UP') && i > trim + 90) trim = action;
    if (cue.includes('0 FOR IDLE')) cut = Math.min(cut, action);
    if (cue.includes('SHIFT TO')) power = Math.min(power, action);
    if (cue === 'PULL UP AT VENT') pull = Math.min(pull, action);
    if (cue.includes('SPACE')) assist = Math.min(assist, action);
    if (cue.startsWith('RELEASE') && i >= assist) ease = Math.min(ease, action);
    if (cue === 'LOWER NOSE GENTLY') level = Math.min(level, action);
    const engage = i >= assist && i < ease;
    const side = i >= slide && i < (duration === 'follow' ? center : slide + duration);
    chorusStep(sim, sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent',
      pitchDown: (i >= dive && i < release) || (i >= level && i < level + 24),
      throttleUp: (i >= dive && i < release) || (i >= power && i < power + 49),
      throttleCut: i === cut,
      pitchUp: (i >= trim && i < trim + 18) || (i >= pull && i < ease),
      yawRight: side || engage, signature: engage,
    } }));
    if (x === undefined && p.pos.z < RECORDER.z) x = p.pos.x;
    if (c.recorder) safe = Math.min(safe, i);
    if (i > safe + 665 || cue === 'MISSED · RISE') break;
  }
  return { cues, x, safe: c.recorder, slideTicks: center - slide };
}

it('keeps the drive and depth prompts while a late slide skims the edge of the quiet beam', () => {
  const missed = line(0), partial = line(73);
  expect(missed.x).toBeLessThan(-11);
  expect(missed.safe).toBe(false);
  expect(partial.cues).toContain('SLIDE RIGHT · AIM 14M');
  expect(partial.cues).toContain('SLIDE RIGHT · 0 FOR IDLE');
  expect(partial.cues).toContain('SLIDE RIGHT · TAP UP');
  expect(partial.safe).toBe(true);
  expect(partial.x).toBeCloseTo(-6.88, 1);
  expect([...partial.cues].some(c => /^SAFE · HI-FI 0\.\d+\/0\.20S$/.test(c))).toBe(true);
  expect(partial.cues).toContain('6.9M LEFT · AIM CENTER');
  expect([...partial.cues].some(c => c.startsWith('SAFE · RIGHT'))).toBe(true);
});

it('diagnoses an off-line recovery from the measured pass before the exit jets move the hull', () => {
  const partial = line(70, 156, 0, 0);
  expect(partial.safe).toBe(true);
  expect(partial.x).toBeCloseTo(-7.10, 1);
  expect(partial.cues).toContain('SAFE · HI-FI OFF LINE');
  expect(partial.cues).toContain('7.1M LEFT · AIM CENTER');
});

it.each([[156, 0, 0], [132, 0, 0], [142, -1, 1], [120, -2, 2]])(
  'releases one slide at the centre cue on swell phase %i, x=%i, extra speed=%i', (phase, offset, speed) => {
    const guided = line('follow', phase, offset, speed);
    expect(guided.slideTicks).toBeGreaterThan(90);
    expect(guided.slideTicks).toBeLessThan(160);
    expect(guided.safe).toBe(true);
    expect(guided.cues).toContain('SAFE · HI-FI TAPE');
  });
