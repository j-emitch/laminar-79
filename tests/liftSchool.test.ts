import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightKeys } from '../src/sim/flightKeys';
import { ridgeApproach } from '../src/sim/liftChain';
import { glideStops, soarApproach } from '../src/sim/soaring';
import { sunApproach } from '../src/sim/sunColumn';
import type { CraftTierId } from '../src/sim/types';

type Lesson = 'wave' | 'column' | 'ridge';

// Fly solely from the visible calls. Take each pressure once, using the
// indicated duration rounded to 120 Hz. No world state steers the craft.
function lesson(tier: CraftTierId, exercise: Lesson, delay: number, frame: number,
    error = 0, pushDelay = 0, handsOff = false,
    variations?: { onset: number[]; duration: number[] }, stripped = false, useStops = false) {
  const sim = new FluidSimEngine(1979);
  const world = exercise === 'column' ? 'grand_harmonic' : 'calibration';
  const enc = region(world);
  const weather = exercise === 'column' ? sunApproach() : exercise === 'ridge'
    ? ridgeApproach(enc.shearLayers[0], enc.thermals, tier)
    : soarApproach(enc.shearLayers[0], tier);
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: stripped, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', world);
  c.glide.exercise = exercise;
  p.flight!.chorus = c;
  const keys = new FlightKeys();
  const press = (code: string, start: number, duration: number) => {
    keys.enqueue(code, true, start * 1000 / 120);
    keys.enqueue(code, false, (start + duration) * 1000 / 120);
  };
  const inverted = frame === 2;
  const calls = new Set<string>();
  const stops = glideStops(world, c, tier);
  let impulse = 0, peak = 0, warning = false;
  let stalled = false, retry = false, minLoad = 0;
  press('Digit0', 0, 2);
  for (let i = 0; i < (exercise === 'ridge' ? 2000 : 1160); i++) {
    const signals = sim.step({ p: keys.sample(i * 1000 / 120, inverted, false, stops) });
    chorusStep(sim, signals);
    minLoad = Math.min(minLoad, p.aero.gLoad);
    stalled ||= p.aero.isStalled;
    retry ||= p.flight!.cue.includes('RETRY');
    peak = Math.max(peak, Math.abs(p.aero.gLoad));
    if (p.controls.throttle === 0) impulse += p.aero.energyBudget!.poweredImpulse;
    if (c.soaring || c.glide.chain.earned.size === 3 || c.glide.column.earned) break;
    if ((i + 1) % frame) continue;
    const target = c.glide.target;
    if (target) {
      expect(tier).toBe('stardust');
      expect(c.energyCue).toMatch(/^(TAP PULL|CATCH )/);
      expect(target.length).toBeLessThanOrEqual(22);
    }
    if (useStops && (p.flight!.pilotG < -2.6 || p.flight!.pilotG > 7.5 || p.aero.isStalled)) continue;
    const cue = useStops && target ? target : p.flight!.cue;
    if (cue === 'H · SAS FOR CALLS' && !calls.has(cue)) {
      expect(p.controls.flightLaw).toBe('DIRECT');
      calls.add(cue);
      press('KeyH', i + delay, 8);
    }
    if (cue === 'POWER · CHECK SINK') {
      warning = true;
      break;
    }
    const stroke = cue.match(/(LEFT|RIGHT|PUSH|PULL) (\d\.\d+)s/) ??
      (useStops && target ? cue.match(/CATCH (PUSH|PULL)$/) : null);
    if (!stroke || calls.has(cue)) continue;
    calls.add(cue);
    if (handsOff) continue;
    const axis = stroke[1];
    const code = axis === 'LEFT' ? 'KeyA' : axis === 'RIGHT' ? 'KeyD'
      : (axis === 'PULL') !== inverted ? 'KeyS' : 'KeyW';
    const digit = cue.match(/\[([4-9])\]/)?.[1];
    if (!digit && !stroke[2]) throw new Error('Missing manual duration ' + cue);
    const duration = digit ? 12 : Math.round(120 * Number(stroke[2]));
    const onset = variations?.onset[calls.size - 1] ?? (axis === 'PUSH' ? pushDelay : 0);
    const length = variations?.duration[calls.size - 1] ?? (axis === 'PUSH' ? 0 : error);
    if (digit) press('Digit' + digit, i + delay + onset, duration + length);
    if (cue.startsWith('O + ')) press('KeyO', i + delay + onset, duration + length);
    press(code, i + delay + onset, duration + length);
  }
  return { c, impulse, peak, minLoad, stalled, retry, calls: [...calls], warning, law: p.controls.flightLaw };
}

it.each([24, 38])('explains how to restore damping on an upgraded Sol after %i ticks', lag => {
  const flight = lesson('sol_drifter', 'wave', lag, 2, 0, 0, false, undefined, true);
  expect(flight.calls[0]).toBe('H · SAS FOR CALLS');
  expect(flight.law).toBe('SAS');
  expect(flight.c.soaring, flight.c.energyCue).toBe(true);
  expect(flight.impulse).toBe(0);
});

it.each([
  [24, 4, 1], [30, 2, -1], [36, 4, -1], [42, 2, 1],
])('keeps the disc attached through the whole wave after a %i tick response', (lag, frame, sign) => {
  const flight = lesson('velvet_saucer', 'wave', lag, frame, 0, 0, false, {
    onset: [1, -3, 3, -2].map(v => v * sign),
    duration: [2, -2, 2, -2].map(v => v * sign),
  });
  expect(flight.calls).toEqual(['PULL 1.28s', 'PULL 0.42s', 'PUSH 0.53s', 'PULL 0.82s']);
  expect(flight.retry).toBe(false);
  expect(flight.stalled).toBe(false);
  expect(flight.minLoad).toBeGreaterThan(-2);
  expect(flight.peak).toBeLessThan(5);
  expect(flight.c.soaring).toBe(true);
  expect(flight.c.netWork).toBeGreaterThan(100);
  expect(flight.impulse).toBe(0);
});

it.each([
  ['stardust', 24, 4, -3], ['stardust', 42, 2, 3],
  ['velvet_saucer', 24, 4, 3], ['velvet_saucer', 42, 2, -3],
] as const)('harvests the same ridge wind on %s with a %i tick delay and %i ticks/frame',
  (tier, lag, frame, error) => {
    const { c, impulse, peak, calls } = lesson(tier, 'ridge', lag, frame, error);
    expect(c.energyCue, calls.join('/')).toContain('CHAIN ×3');
    expect([...c.glide.chain.earned].sort()).toEqual(['observatory', 'ridge', 'th_2']);
    expect(c.netWork).toBeGreaterThan(100);
    expect(impulse).toBe(0);
    expect(peak).toBeLessThan(5);
    if (tier === 'stardust') expect(calls).toEqual(['BANK LEFT 0.22s', 'ROLL RIGHT 0.22s']);
    else expect(calls).toEqual(['PULL 1.50s', 'PULL 2.00s', 'PULL 2.17s']);
  }
);

it('warns an unattended disc about sink before an impact', () => {
  const { c, warning, peak, calls } = lesson('velvet_saucer', 'ridge', 30, 4, 0, 0, true);
  expect(calls).toContain('PULL 1.50s');
  expect(warning).toBe(true);
  expect(peak).toBeLessThan(4);
  expect(c.glide.chain.earned.size).toBeLessThan(3);
});

it.each([[24, 4, -3], [30, 2, 0], [36, 2, -3], [42, 4, 3]])(
  'unloads the Sahara rim between pulls with %i ticks of response time', (lag, frame, variation) => {
    const flight = lesson('velvet_saucer', 'column', lag, frame, variation);
    expect(flight.calls).toEqual(['PULL 0.48s', 'PULL 1.21s']);
    expect(flight.stalled).toBe(false);
    expect(flight.peak).toBeLessThan(5);
    expect(flight.c.glide.column.earned).toBe(true);
    expect(flight.c.netWork).toBeGreaterThan(175);
    expect(flight.impulse).toBe(0);
  }
);

it.each([
  [30, 0, 0], [30, 1, 3], [36, 1, 0], [43, 0, 3], [43, 1, 0], [24, 2, 0],
])('sizes the crest push after %i ticks of delay, %i pull ticks and %i push delay',
  (delay, variation, offset) => {
    const { c, impulse, calls, peak } = lesson('stardust', 'wave', delay, 4, variation, offset);
    expect(calls[0]).toBe('TAP PULL 0.09s');
    expect(calls).toHaveLength(2);
    expect(c.soaring, calls.join('/') + c.energyCue).toBe(true);
    expect(c.netWork).toBeGreaterThan(500);
    expect(peak).toBeLessThan(7);
    expect(impulse).toBe(0);
  }
);

it.each([
  [24, 4, 1], [30, 2, -1], [30, 2, 1], [42, 4, -1],
])('coaches one manual catch on Stardust after opposing duration errors at %i ticks', (lag, frame, sign) => {
  const { c, calls, peak, impulse } = lesson('stardust', 'wave', lag, frame, 0, 0, false, {
    onset: [sign, -2 * sign], duration: [-2 * sign, 2 * sign],
  });
  expect(calls).toHaveLength(3);
  expect(calls[2]).toContain(sign > 0 ? 'CATCH PULL' : 'CATCH PUSH');
  expect(c.soaring, calls.join('/') + c.energyCue).toBe(true);
  expect(c.netWork).toBeGreaterThan(150);
  expect(peak).toBeLessThan(7);
  expect(impulse).toBe(0);
});

it.each([
  ['sol_drifter', 'wave', 24, 2], ['velvet_saucer', 'wave', 42, 4],
  ['velvet_saucer', 'column', 24, 4], ['velvet_saucer', 'column', 42, 2],
] as const)('follows %s %s instructions at %i ticks of lag and %i ticks/frame',
  (tier, type, delay, frame) => {
    const { c, impulse, calls, peak, retry } = lesson(tier, type, delay, frame);
    if (type === 'wave') expect(retry).toBe(false);
    expect(c.soaring || c.glide.column.earned, calls.join('/') + c.energyCue).toBe(true);
    expect(peak).toBeLessThan(8.2);
    expect(impulse).toBe(0);
  }
);

it('keeps measured strokes in the dedicated practice flights', () => {
  const c = new ChorusFlight('practice', 'calibration');
  const enabled = () => glideStops('calibration', c, 'stardust');
  expect(enabled()).toBe('stardust');
  expect(glideStops('calibration', c, 'sol_drifter')).toBeUndefined();
  expect(glideStops('grand_harmonic', c, 'stardust')).toBeUndefined();
  expect(glideStops('calibration', new ChorusFlight('practice', 'grand_harmonic'), 'stardust')).toBeUndefined();
  expect(glideStops('calibration', new ChorusFlight('rescue', 'calibration'), 'stardust')).toBeUndefined();
  c.glide.exercise = 'ridge';
  expect(enabled()).toBeUndefined();
  c.glide.exercise = 'crosswind';
  expect(glideStops('calibration', c, 'sol_drifter')).toBe('sol_drifter');
  c.joined = true;
  expect(enabled()).toBeUndefined();
});

it.each([24, 30, 36, 42])('allows correlated 25 ms errors in the direct wave strokes at %i ticks', lag => {
  for (const sign of [-1, 1]) {
    const flight = lesson('stardust', 'wave', lag, 3, 0, 0, false, {
      onset: [2 * sign, -2 * sign, -2 * sign], duration: [3 * sign, -3 * sign, 2 * sign],
    });
    expect(flight.calls[2]).toContain('CATCH');
    expect(flight.c.soaring, flight.calls.join('/')).toBe(true);
    expect(flight.c.glide.target).toBe('');
    expect(flight.impulse).toBe(0);
  }
});

it.each([24, 30, 36, 42])('teaches measured catches after a hand-timed wave push at %i ticks', lag => {
  for (const sign of [-1, 1]) {
    const flight = lesson('stardust', 'wave', lag, 3, 0, 0, false, {
      onset: [2 * sign, -2 * sign, -2 * sign], duration: [6 * sign, 3 * sign, 0],
    }, false, true);
    expect(flight.calls[0]).toBe('[4] TAP PULL 0.09s');
    expect(flight.calls[1]).toBe('PUSH 0.17s');
    expect(flight.calls[2]).toContain(sign === 1 ? 'CATCH PULL' : 'O + CATCH PUSH');
    expect(flight.c.soaring, flight.calls.join('/')).toBe(true);
    expect(flight.c.glide.target).toBe('');
    expect(flight.impulse).toBe(0);
  }
});

it.each([[24, 2], [30, 4], [36, 2], [42, 4]])(
  'leads a light catch after a load warning at %i ticks and %i ticks per frame', (lag, frame) => {
    for (const sign of [-1, 1]) {
      const flight = lesson('stardust', 'wave', lag, frame, 0, 0, false, {
        onset: [2 * sign, -2 * sign, -2 * sign], duration: [3 * sign, sign === 1 ? 1 : -2, 4 * sign],
      }, false, true);
      if (lag === 42 && sign > 0) expect(flight.calls).toEqual(['[4] TAP PULL 0.09s', 'PUSH 0.17s']);
      else if (lag === 42) expect(flight.calls[2]).toBe('O + CATCH PUSH 0.17s');
      else expect(flight.calls[2], flight.calls.join('/')).toMatch(/^O \+ \[[56]\] CATCH (PULL|PUSH)$/);
      expect(flight.c.soaring, flight.calls.join('/')).toBe(true);
      expect(flight.c.glide.target).toBe('');
      expect(flight.impulse).toBe(0);
    }
  }
);

it.each(['ridge', 'column'] as const)('recovers Stardust %s after opposing timing errors', exercise => {
  for (const [frame, quick, slow] of [[4, 32, 34], [3, 28, 38], [2, 32, 34], [1, 28, 38]]) {
    for (const sign of [-1, 1]) {
      const flight = lesson('stardust', exercise, sign > 0 ? slow : quick, frame, 0, 0, false,
        { onset: [2 * sign, -4 * sign], duration: [3 * sign, -4 * sign] });
      expect(flight.calls.length).toBe(2);
      if (exercise === 'ridge') {
        expect(flight.c.glide.chain.earned.size).toBe(3);
      } else {
        expect(flight.c.glide.column.earned).toBe(true);
        const duration = Number(flight.calls[1].slice(5, -1));
        expect(Math.sign(duration - 0.17)).toBe(sign);
      }
      expect(flight.impulse).toBe(0);
      expect(flight.stalled).toBe(false);
      expect(flight.peak).toBeLessThan(7.5);
    }
  }
}, 20000);

it.each(['ridge', 'column'] as const)('permits both %s pressures a display frame late', exercise => {
  for (const frame of [2, 4]) {
    const flight = lesson('stardust', exercise, 30, frame, 0, 0, false, {
      onset: [frame, frame], duration: [0, 0],
    });
    expect(flight.c.glide.column.earned || flight.c.glide.chain.earned.size === 3).toBe(true);
    expect(flight.retry).toBe(false);
    expect(flight.impulse).toBe(0);
  }
});

it.each([[4, 32, 34], [3, 28, 38], [2, 32, 34], [1, 28, 38]])(
  'keeps Sol on the next crest after a long pull or missed display refresh at %i ticks/frame',
  (frame, quick, slow) => {
    for (const sign of [-1, 0, 1]) {
      const lag = sign > 0 ? slow : sign === 0 ? 30 : quick;
      const flight = lesson('sol_drifter', 'wave', lag, frame, 0, 0, false, {
        onset: sign ? [2 * sign, -4 * sign] : [frame, frame],
        duration: [3 * sign, -4 * sign],
      });
      expect(flight.c.soaring, flight.calls.join('/') + flight.c.energyCue).toBe(true);
      expect(flight.impulse).toBe(0);
      expect(flight.retry).toBe(false);
    }
  }
);
