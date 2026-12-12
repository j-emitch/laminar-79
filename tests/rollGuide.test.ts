import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { crosswindApproach } from '../src/sim/soaring';

/** Respond only to the displayed text. No flight card, phase reads, access to
 * velocities, or special handling of the mirrored course. The pilot waits
 * about a quarter second after each call, then holds the advertised pulse.
 * On the release countdown they aim for zero and can miss either way. */
function follow(tier: 'stardust' | 'sol_drifter', wind: number, latency: number, error: number,
    frame = 1, firstError = 0) {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = crosswindApproach(enc.shearLayers[0], tier);
  weather.shearLayers[0].upperWind.x = wind;
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  p.flight!.chorus = c;
  const keys = createEmptyRawKeys();
  const pulses: { start: number; end: number; action: string }[] = [];
  const calls = new Set<string>();
  let release = Infinity, peak = 0;
  for (let i = 0; i < 1150; i++) {
    const held = (action: string) => pulses.some(pulse => pulse.action === action &&
      i >= pulse.start && i < (pulse.end === Infinity ? release : pulse.end));
    const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleCut: i === 0,
      pitchUp: held('PULL'), rollRight: held('RIGHT'), rollLeft: held('LEFT') } });
    chorusStep(sim, signals);
    peak = Math.max(peak, Math.abs(p.aero.gLoad));
    if (c.soaring) break;
    if ((i + 1) % frame !== 0) continue;
    const cue = c.energyCue;
    if (calls.has(cue)) continue;
    const [first, second] = cue.split(' ');
    const seconds = Number(cue.match(/(0\.\d+)s/)?.[1]);
    if (first === 'ROLL' && second !== '+' && seconds <= 0.24 && release === Infinity) {
      release = i + Math.round(seconds * 120) + error;
    }
    const pulse = (action: string, duration = Math.round(seconds * 120)) => {
      calls.add(cue);
      pulses.push({ start: i + latency, end: i + latency + duration, action });
    };
    if (cue.endsWith('· HOLD')) pulse(second, Infinity);
    if (!seconds) continue;
    if (first === 'PULL') pulse('PULL', Math.round(seconds * 120) + firstError);
    if (cue.startsWith('ROLL + PULL')) pulse('PULL');
    if (first === 'TAP') pulse(second);
    if (first === 'LEFT' || first === 'RIGHT') {
      pulse(first);
      pulse('PULL');
    }
  }
  return { c, calls: [...calls], peak };
}

it.each([
  ['sol_drifter', -58, 35, 0], ['sol_drifter', 56, 30, 0],
  ['stardust', 42, 30, -6], ['stardust', 42, 30, 6],
  ['stardust', -42, 28, 6], ['stardust', -40, 30, -6],
] as const)('flies on live prompts · %s · %i m/s jet · %i tick reaction · %i tick error',
  (tier, wind, latency, error) => {
    const { c, calls, peak } = follow(tier, wind, latency, error);
    const turn = wind > 0 ? 'RIGHT' : 'LEFT';
    expect(calls).toContain('ROLL ' + turn + ' · HOLD');
    if (error) {
      const correction = Math.sign(error) === Math.sign(wind) ? 'LEFT' : 'RIGHT';
      expect(calls.some(call => call.startsWith('TAP ' + correction + ' 0.0'))).toBe(true);
    }
    expect(c.soaring, calls.join(' / ') + ' / ' + c.energyCue).toBe(true);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(45);
    expect(peak).toBeLessThan(8.2);
  }
);

// At 60 Hz the first visible prompt can arrive one physics tick late. Vary
// the opening pressure by ±25 ms and keep responding to what actually
// appears. The fast wing must change its second pull to match the climb.
it.each([-3, -2, 0, 2, 3])('replans the roll after a %i tick opening error at 60 Hz', ticks => {
  for (const tier of ['sol_drifter', 'stardust'] as const) {
    const fast = tier === 'stardust';
    const { c, calls } = follow(tier, fast ? 42 : 58, 30, 0, 2, ticks);
    expect(c.soaring, tier + ' ' + calls.join(' / ') + ' / ' + c.energyCue).toBe(true);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(150);
    if (fast) {
      const pull = calls.filter(call => call.startsWith('ROLL + PULL'));
      expect(pull).toHaveLength(1);
      const seconds = Number(pull[0].match(/(0\.\d+)s/)?.[1]);
      expect(Math.sign(seconds - 0.54)).toBe(Math.sign(ticks));
    }
  }
});

it('sizes a full-travel flare for the light jet at 60 Hz', () => {
  const { c, calls, peak } = follow('stardust', 42 * 0.94, 30, 0, 2);
  expect(calls).toContain('TAP PULL 0.13s');
  expect(c.soaring, calls.join(' / ') + ' / ' + c.energyCue).toBe(true);
  expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(150);
  expect(peak).toBeLessThan(8.2);
});
