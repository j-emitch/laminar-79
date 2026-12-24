import { expect, it } from 'vitest';
import { createInitialControlState, updateControlLaw } from '../src/sim/controlLaw';
import { FlightKeys } from '../src/sim/flightKeys';

it.each([1, 4, 11, 24, 100])('meters a fresh pressure once across a %i tick press', duration => {
  const keys = new FlightKeys();
  keys.enqueue('Digit4', true, 0);
  keys.enqueue('KeyS', true, 0);
  keys.enqueue('KeyS', false, duration * 1000 / 120);
  for (let i = 0; i < 115; i++) {
    const raw = keys.sample(i * 1000 / 120, false, false, 'stardust');
    expect(raw.pitchUp).toBe(i < 11);
    expect(raw.pitchDown || raw.rollRight || raw.rollLeft).toBe(false);
  }
});

it('the stop never chooses an axis, changes a held roll or bypasses inversion', () => {
  const keys = new FlightKeys();
  keys.enqueue('KeyD', true, 0);
  keys.enqueue('Numpad5', true, 20);
  keys.enqueue('ArrowUp', true, 50);
  keys.enqueue('ArrowUp', false, 51);
  for (let i = 0; i < 60; i++) {
    const raw = keys.sample(i * 1000 / 120, true, false, 'stardust');
    expect(raw.rollRight).toBe(true);
    expect(raw.pitchUp).toBe(i >= 6 && i < 19);
    expect(raw.pitchDown).toBe(false);
  }
});

it('opposite pressure cancels a stroke, and blur or a discarded gap clears it', () => {
  const keys = new FlightKeys();
  for (const code of ['Digit9', 'KeyS']) {
    keys.enqueue(code, true, 1);
    keys.enqueue(code, false, 2);
  }
  expect(keys.sample(8, false, false, 'sol_drifter').pitchUp).toBe(true);
  keys.enqueue('KeyW', true, 9);
  expect(keys.sample(16, false, false, 'sol_drifter')).toMatchObject({ pitchDown: true, pitchUp: false });
  keys.clear();
  expect(keys.sample(24, false, false, 'sol_drifter').pitchUp).toBe(false);
  for (const code of ['Digit9', 'KeyS']) {
    keys.enqueue(code, true, 25);
    keys.enqueue(code, false, 26);
  }
  expect(keys.sample(32, false, false, 'sol_drifter').pitchUp).toBe(true);
  keys.retainBacklog(1, 1200);
  expect(keys.sample(1200, false, false, 'sol_drifter').pitchUp).toBe(false);
});

it('solo keys remain direct and independent of practice stops', () => {
  const keys = new FlightKeys();
  keys.enqueue('Digit9', true, 0);
  keys.enqueue('KeyD', true, 10);
  keys.enqueue('KeyD', false, 11);
  expect(keys.sample(16).rollRight).toBe(true);
  expect(keys.sample(24).rollRight).toBe(false);
  expect(keys.sample(32, false, false, 'sol_drifter').rollRight).toBe(false);
});

it('clears a long yoke stroke when the same keys switch to orbital jets', () => {
  const keys = new FlightKeys();
  keys.enqueue('Digit9', true, 0);
  keys.enqueue('KeyS', true, 0);
  keys.enqueue('KeyS', false, 1);
  expect(keys.sample(8, false, false, 'sol_drifter').pitchUp).toBe(true);
  keys.enqueue('Space', true, 9);
  const pulse = keys.sample(16, false, true, 'sol_drifter');
  expect(pulse.signature).toBe(true);
  expect(pulse.pitchUp).toBe(false);
  keys.enqueue('Space', false, 17);
  expect(keys.sample(24, false, false, 'sol_drifter').pitchUp).toBe(false);
});

it('Stardust short travel is manual, per stroke, supports inverted pitch and leaves a held bank alone', () => {
  const keys = new FlightKeys();
  keys.enqueue('KeyD', true, 0);
  keys.enqueue('KeyO', true, 10);
  keys.enqueue('KeyW', true, 15);
  keys.enqueue('KeyO', false, 30);
  keys.enqueue('KeyW', false, 600);
  keys.enqueue('KeyW', true, 650);
  for (let i = 0; i < 90; i++) {
    const raw = keys.sample(i * 1000 / 120, true, false, 'stardust');
    expect(raw.rollRight).toBe(true);
    expect(raw.fineRoll).toBeUndefined();
    expect(raw.pitchUp).toBe(i >= 2 && i < 72 || i >= 78);
    expect(Boolean(raw.finePitch)).toBe(i >= 2 && i < 72);
  }
});

it('manual short travel clears on blur and cannot override a stop or affect solo and other craft', () => {
  const keys = new FlightKeys();
  for (const tier of [undefined, 'sol_drifter', 'velvet_saucer', 'stardust'] as const) {
    keys.enqueue('KeyO', true, 0);
    keys.enqueue('KeyA', true, 0);
    keys.enqueue('Digit8', true, 10);
    keys.enqueue('KeyW', true, 10);
    const raw = keys.sample(8, false, false, tier);
    expect(raw.rollLeft).toBe(true);
    expect(Boolean(raw.fineRoll)).toBe(tier === 'stardust');
    expect(keys.sample(16, false, false, tier).finePitch).toBeUndefined();
    keys.clear();
    expect(keys.sample(24, false, false, tier).fineRoll).toBeUndefined();
  }
});

it('short travel still feels pressure stiffness and full throw returns on the next stroke', () => {
  const keys = new FlightKeys();
  const light = createInitialControlState();
  const stiff = createInitialControlState();
  for (const key of ['KeyO', 'KeyS', 'KeyD']) {
    keys.enqueue(key, true, 0);
    keys.enqueue(key, false, 1000);
    if (key !== 'KeyO') keys.enqueue(key, true, 1100);
  }
  for (let i = 0; i <= 250; i++) {
    const raw = keys.sample(i * 1000 / 120, false, false, 'stardust');
    updateControlLaw(light, raw, 1 / 120, 'stardust', 1000, 0, 1, true);
    updateControlLaw(stiff, raw, 1 / 120, 'stardust', 13000, 0, 1, true);
    if (i === 6) expect(light.pitch).toBeGreaterThan(stiff.pitch);
    if (i === 119) {
      expect(stiff._rawPitch).toBeCloseTo(0.4, 4);
      expect(stiff._rawRoll).toBeCloseTo(0.56, 4);
      expect(stiff.pitch).toBeGreaterThan(0.25);
    }
    if (i === 130) expect(stiff.pitch).toBeLessThan(0.1);
  }
  expect(stiff.roll).toBeCloseTo(1, 4);
  expect(stiff.pitch).toBeCloseTo(1, 4);
});

it.each([[4, 8], [5, 11], [6, 13]])('meters light pitch cam %i for %i ticks at either end of a chord', (key, ticks) => {
  for (const hold of [1, 6, 33]) {
    const keys = new FlightKeys();
    for (const code of ['KeyO', 'Digit' + key, 'KeyW']) {
      keys.enqueue(code, true, 0);
      keys.enqueue(code, false, hold * 1000 / 120);
    }
    for (let i = 0; i < 60; i++) {
      const raw = keys.sample(i * 1000 / 120, true, false, 'stardust');
      expect(raw.pitchUp).toBe(i < ticks);
      expect(Boolean(raw.finePitch)).toBe(i < ticks);
      expect(raw.pitchDown || raw.rollLeft || raw.rollRight).toBe(false);
    }
  }
});

it('a measured light stroke yields immediately to fresh counterpressure', () => {
  const keys = new FlightKeys();
  for (const key of ['KeyO', 'Digit6', 'KeyW']) {
    keys.enqueue(key, true, 0);
    keys.enqueue(key, false, 3);
  }
  expect(keys.sample(5, false, false, 'stardust')).toMatchObject({ finePitch: true, pitchDown: true });
  keys.enqueue('KeyS', true, 8);
  const raw = keys.sample(12, false, false, 'stardust');
  expect(raw.finePitch).toBeUndefined();
  expect(raw.pitchUp).toBe(true);
  expect(raw.pitchDown).toBe(false);
});
