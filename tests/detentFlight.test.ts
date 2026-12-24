import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { FlightKeys } from '../src/sim/flightKeys';
import { crosswindTarget } from '../src/sim/crosswindPanel';
import { FluidSimEngine } from '../src/sim/engine';
import { crosswindApproach, type GlacierJet } from '../src/sim/soaring';

/** Follow the displayed lines with actual keyboard events. A digit selects
 * a cam. In manual mode use O when offered and time all releases by hand. */
function school(tier: 'stardust' | 'sol_drifter', jet: GlacierJet, reaction: number, stretch: number,
    error: number, inverted = false, frame = 2, skipFlare = false,
    manual?: { entry: number; flare: number; level: number; turn?: number },
    delays?: readonly number[], measureCatch = false, waitForSeat = false, pressureDelay = 0,
    aim = { bank: 84, countdown: 0.24 }) {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = crosswindApproach(enc.shearLayers[0], tier, jet);
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  c.glide.jet = jet;
  p.flight!.chorus = c;
  const keys = new FlightKeys();
  const event = (code: string, down: boolean, i: number) => keys.enqueue(code, down, i * 1000 / 120);
  event('Digit0', true, 0);
  const seen = new Set<string>();
  const tape: string[] = [];
  const steer = (dir: string) => dir === 'RIGHT' ? 'KeyD' : 'KeyA';
  let peak = 0, release = Infinity, impulse = 0;
  let announced = -1, flareTicks = 0;
  for (let i = 0; i < 1150; i++) {
    const raw = keys.sample(i * 1000 / 120, inverted, false, tier);
    const signals = sim.step({ p: raw });
    chorusStep(sim, signals);
    if (p.controls.throttle === 0) impulse += p.aero.energyBudget!.poweredImpulse;
    peak = Math.max(peak, Math.abs(p.aero.gLoad));
    if (c.soaring) break;
    if (c.energyCue.startsWith('TAP PULL')) flareTicks++;
    if ((i + 1) % frame) continue;
    const cue = c.energyCue;
    if (raw.finePitch || raw.fineRoll) expect(c.glide.preferFine).toBe(true);
    if (c.glide.preferFine && c.glide.fine) {
      expect(p.flight!.cue).toBe(c.glide.fine);
      expect(c.glide.receipt).toContain('J/kg');
    }
    const [first, second] = cue.split(' ');
    const target = c.glide.target;
    if (target.length > 22 || c.glide.receipt.length > 26) throw new Error(target + ' / ' + c.glide.receipt);
    if (waitForSeat && cue.startsWith('ROLL +') && raw.pitchUp) {
      expect(target).toContain('/249°');
    }
    if (seen.has(cue) || skipFlare && cue.startsWith('TAP PULL')) continue;
    // Advanced windward entry. Keep rolling through the load peak,
    // add pitch at knife-edge once the seat warning has cleared.
    if (waitForSeat && cue.startsWith('ROLL +')) {
      expect(cue).toBe('ROLL + PULL 0.50s');
      expect(target).toMatch(/^\[7\] BANK \d+\/90° /);
      if (announced < 0) {
        announced = i;
        expect(target).toMatch(/−\.\d\ds$/);
      }
      const bank = Number(target.match(/BANK (\d+)/)?.[1]);
      if (bank < aim.bank || p.flight!.pilotG > 7.5) continue;
      expect(i - announced).toBeGreaterThanOrEqual(23);
      expect(raw.pitchUp).toBe(false);
      expect(bank).toBeGreaterThanOrEqual(85);
      expect(bank).toBeLessThan(95);
      for (const key of ['Digit7', inverted ? 'KeyW' : 'KeyS']) {
        event(key, true, i + 1 + pressureDelay);
        event(key, false, i + 14 + pressureDelay);
      }
      seen.add(cue);
      tape.push('Knife-edge [7]');
      continue;
    }
    const at = i + (delays?.[tape.length] ?? reaction);
    if (cue.endsWith('· HOLD')) {
      seen.add(cue);
      event(steer(second), true, at);
      tape.push([i,cue,target].join(':'));
    }
    const seconds = Number(cue.match(/(0\.\d+)s/)?.[1]);
    if (first === 'ROLL' && second !== '+' && seconds <= aim.countdown && release === Infinity) {
      release = i + Math.round(seconds * 120) + error;
      event(steer(second), false, release);
      tape.push([i,cue,target,release].join(':'));
    }
    const catchStop = measureCatch && cue.match(/^O \+ (PULL|PUSH) .*\[([4-6])\]$/);
    if (catchStop) {
      seen.add(cue);
      tape.push([i,cue,target].join(':'));
      const direction = (catchStop[1] === 'PULL') !== inverted ? 'KeyS' : 'KeyW';
      for (const code of ['KeyO', 'Digit' + catchStop[2], direction]) {
        event(code, true, at);
        event(code, false, at + stretch);
      }
      continue;
    }
    const stop = target.match(/^\[([4-9])\]/)?.[1];
    if (!stop || first === 'TRK' && seen.has('TRK')) continue;
    seen.add(cue);
    if (first === 'TRK') seen.add('TRK');
    const fine = manual && c.glide.fine;
    tape.push([i,cue,target,fine].join(':'));
    let ticks = stretch;
    if (manual) {
      ticks = Math.round(120 * (fine ? Number(fine.match(/(0\.\d+)s/)?.[1]) : seconds));
      if (first === 'PULL') ticks += manual.entry;
      if (first === 'ROLL') ticks += manual.turn ?? 0;
      if (cue.startsWith('TAP PULL')) ticks += manual.flare;
      if (first === 'TAP' && second !== 'PULL' && seconds >= 0.14) ticks += manual.level;
    }
    const press = (key: string) => {
      event(key, true, at);
      event(key, false, at + ticks);
    };
    if (!manual) press('Digit' + stop);
    else if (fine) press('KeyO');
    if (cue.includes('PULL')) press(inverted ? 'KeyW' : 'KeyS');
    if (first === 'TAP' && second !== 'PULL' || first === 'TRK') press(steer(second));
    if (first === 'LEFT' || first === 'RIGHT') press(steer(first));
  }
  return { c, peak, tape, impulse, flareTicks };
}

it.each([
  ['sol_drifter', 'east', 30, -3, 5], ['sol_drifter', 'west', 30, 3, 25],
  ['sol_drifter', 'light', 36, 0, 17], ['stardust', 'east', 30, 3, 21],
  ['stardust', 'west', 24, -3, 9], ['stardust', 'light', 30, 0, 4],
] as const)('meters %s in the %s jet with a %i tick response, %i roll error and %i tick press',
  (tier, jet, lag, error, duration) => {
    const { c, peak, tape, impulse } = school(tier, jet, lag, duration, error, jet === 'west');
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(peak).toBeLessThan(8.2);
    expect(impulse).toBe(0);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(100);
    expect(tape.some(row => row.includes('ROLL ' + (jet === 'west' ? 'LEFT' : 'RIGHT') + ' · HOLD:BANK'))).toBe(true);
    expect(c.glide.receipt).toMatch(/^H\+\d+ V[+-]?\d+ D-\d+ J\/kg$/);
  }
);

it('a missed flare stays a miss with the work split still visible', () => {
  const { c } = school('stardust', 'east', 30, 18, 0, false, 2, true);
  expect(c.soaring).toBe(false);
  expect(c.glide.receipt).toContain('D-');
  expect(c.glide.receipt).toContain('H+' + Math.round(c.glide.horizontalWind));
});

it('withdraws a stale knife-edge countdown if the roll dies away or reverses', () => {
  const target = (bank: number, rate: number) =>
    crosswindTarget('stardust', 'ROLL + PULL 0.50s', 42, bank, 10, 12, 0, 10, false, 0, 0, 0, rate);
  expect(target(44, 140)).toBe('[7] BANK 44/90° −.29s');
  expect(target(1, 2)).toBe('[7] BANK 1/90° HOLD');
  expect(target(44, -25)).toBe('[7] BANK 44/90° HOLD');
  expect(target(-30, 48)).toBe('[7] BANK -30/90° HOLD');
  expect(target(89.4, 170)).toBe('[7] BANK 89/90° NOW');
  expect(target(91, -5)).toBe('[7] BANK 91/90° HOLD');
  expect(target(103, 164)).toBe('[7] BANK 103/90° LATE');
});

it.each([
  ['east', 24, 2], ['west', 30, 4], ['east', 30, 2], ['west', 42, 4],
] as const)('defers Stardust pitch until the %s jet load eases at %i ticks', (jet, lag, frame) => {
  const { c, tape, impulse, peak } = school('stardust', jet, lag, 13, 0, jet === 'west', frame, false,
    undefined, undefined, true, true);
  expect(tape).toContain('Knife-edge [7]');
  expect(peak).toBeGreaterThan(7.5);
  expect(peak).toBeLessThan(8.2);
  expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
  expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(120);
  expect(impulse).toBe(0);
});

it.each([24, 30, 36, 42])('keeps both flare and leveling calls visible after a late pull, %i ticks',
  lag => {
    // A 33 ms overrun beyond knife-edge used to leave just one 120 Hz
    // physics tick between the flare and roll prompts at 250 ms response.
    const { c, tape, impulse, flareTicks } = school('stardust', 'east', lag, 12, 0, false, 2, false,
      undefined, undefined, true, true, 4);
    expect(flareTicks).toBeGreaterThanOrEqual(20);
    expect(tape.some(line => line.includes('TAP PULL'))).toBe(true);
    expect(tape.some(line => line.includes('TAP RIGHT'))).toBe(true);
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(impulse).toBe(0);
  }
);

// Use the primary call for the sustained manual pull and time every other
// press from the second line. Change each hand-flown pressure in isolation.
it.each([
  ['east', 30, -8, 0, 0, 0], ['east', 30, 8, 0, 0, 0],
  ['east', 30, 0, -6, 0, 0], ['east', 30, 0, 6, 0, 0],
  ['east', 30, 0, 0, -10, 0], ['east', 30, 0, 0, 10, 0],
  ['east', 30, 0, 0, 0, -6], ['east', 30, 0, 0, 0, 6],
  ['west', 36, 0, 0, 0, 0], ['light', 24, 0, 0, 0, 0],
] as const)('manual Stardust %s, lag %i, opening %i, flare %i, level %i, bank error %i',
  (jet, lag, entry, flare, level, error) => {
    const { c, peak, tape, impulse } = school('stardust', jet, lag, 0, error, jet === 'west', 2, false,
      { entry, flare, level });
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(tape[0]).toContain('O + PULL 0.23s');
    expect(tape.some(line => line.includes(jet === 'west' ? 'O + LEFT' : 'O + RIGHT'))).toBe(true);
    expect(peak).toBeLessThan(8.2);
    expect(impulse).toBe(0);
    expect(c.glide.fine).toBe('');
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(45);
  }
);

it('holding light pitch through the opening does not earn a crossing', () => {
  const { c } = school('stardust', 'east', 30, 0, 0, false, 2, false,
    { entry: 150, flare: 0, level: 0 });
  expect(c.soaring).toBe(false);
});

it('shows one selected pressure on the primary line with the signed work split still available', () => {
  const line = new ChorusFlight('practice', 'calibration').glide;
  line.exercise = 'crosswind';
  line.fine = 'O + PULL 0.23s';
  expect(line.primary('PULL 0.09s')).toBe('PULL 0.09s');
  line.preferFine = true;
  expect(line.primary('PULL 0.09s')).toBe('O + PULL 0.23s');
  line.fine = '';
  expect(line.primary('ROLL + PULL 0.54s')).toBe('ROLL + PULL 0.54s');
});

it.each([
  [2, 0, [27, 28, 30, 0, 28, 27]],
  [4, 3, [27, 28, 33, 0, 33, 30]],
] as const)('calls for a smaller leveling press after a shallow west counterbank at %i ticks/frame',
  (frame, error, delays) => {
    const { c, tape, impulse } = school('stardust', 'west', 30, 11, error, false, frame, false,
      undefined, delays);
    expect(tape.some(call => call.includes('TAP LEFT 0.13s:[6] BANK'))).toBe(true);
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(75);
    expect(impulse).toBe(0);
  }
);

it('anticipates weak wind and allows a short opening and flare with variable responses at 30 Hz', () => {
  const { c, tape, impulse } = school('stardust', 'light', 30, 0, -1, true, 4, false,
    { entry: -2, turn: 1, flare: -3, level: 1 }, [28, 29, 33, 0, 33, 32]);
  expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
  expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(100);
  expect(impulse).toBe(0);
});

it.each(['east', 'west', 'light'] as const)('allows 350 ms to respond to each Stardust %s call at 30 Hz',
  jet => {
    const { c, tape, impulse, peak } = school('stardust', jet, 42, 14, 0, jet === 'west', 4, false,
      undefined, undefined, true);
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(tape.some(call => call.includes('TAP PULL'))).toBe(true);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(150);
    expect(peak).toBeLessThan(8.2);
    expect(impulse).toBe(0);
  }
);

it.each(['east', 'west', 'light'] as const)('rechecks reaction on Sol %s after a quick bank and late release',
  jet => {
    const { c, tape, impulse } = school('sol_drifter', jet, 30, 14, 6, jet === 'west', 2, false,
      undefined, [34, 26, 30, 34, 26, 30]);
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(300);
    expect(impulse).toBe(0);
  }
);

it.each(['east', 'west'] as const)('leaves room for a light %s flare after a slow opening and late release',
  jet => {
    const { c, tape, impulse } = school('stardust', jet, 30, 0, 3, jet === 'west', 4, false,
      { entry: 3, turn: 0, flare: -3, level: 0 }, [33, 27, 30, 33, 27, 30]);
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(200);
    expect(impulse).toBe(0);
  }
);

// Read a 40 Hz display with slightly different reaction times for pitch
// and roll. The sustained roll also comes off early or late. Do not feed
// any physical state except the visible seat warning and bank into the
// pilot. A miss on this line used to leave the height or track wide.
it.each([
  ['sol_drifter', 'east'], ['sol_drifter', 'west'], ['sol_drifter', 'light'],
  ['stardust', 'east'], ['stardust', 'west'], ['stardust', 'light'],
] as const)('replans after alternating 25 ms errors on %s in the %s jet', (tier, jet) => {
  for (const error of [-3, 3]) {
    const delays = Array.from({ length: 10 }, (_, i) => 32 + (i % 2 ? error : -error));
    const knife = tier === 'stardust' && jet !== 'light';
    const { c, peak, tape, impulse } = school(tier, jet, 32, 10, error, jet === 'west', 3, false,
      undefined, delays, true, knife, Math.max(0, error), { bank: 87, countdown: 0.20 });
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(impulse).toBe(0);
    expect(peak).toBeLessThan(8.2);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(140);
    if (knife && error > 0) expect(tape.some(row => /BANK \d+\/24[0-8]°/.test(row))).toBe(true);
    if (knife && error < 0) expect(tape.some(row => row.includes('TAP PULL 0.11s:[5]'))).toBe(true);
  }
});

it('shortens the countertap when an overrun is already closing quickly', () => {
  const { c, tape, impulse } = school('stardust', 'east', 32, 10, 2, false, 2, false,
    undefined, [32, 32, 29, 34, 29, 29, 31, 34], true, true, 0, { bank: 87, countdown: 0.20 });
  expect(tape.filter(row => row.includes('TRK LEFT'))).toHaveLength(1);
  expect(tape.some(row => row.includes('0.07s') && row.includes('[4] TRK'))).toBe(true);
  expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
  expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(200);
  expect(impulse).toBe(0);
});
