import { expect, it } from 'vitest';
import { FlightKeys } from '../src/sim/flightKeys';

it.each([1, 4, 11, 24, 100])('meters a fresh pressure once across a %i tick press', duration => {
  const keys = new FlightKeys();
  keys.enqueue('Digit4', true, 0);
  keys.enqueue('KeyS', true, 0);
  keys.enqueue('KeyS', false, duration * 1000 / 120);
  for (let i = 0; i < 115; i++) {
    const raw = keys.sample(i * 1000 / 120, false, 'stardust');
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
    const raw = keys.sample(i * 1000 / 120, true, 'stardust');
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
  expect(keys.sample(8, false, 'sol_drifter').pitchUp).toBe(true);
  keys.enqueue('KeyW', true, 9);
  expect(keys.sample(16, false, 'sol_drifter')).toMatchObject({ pitchDown: true, pitchUp: false });
  keys.clear();
  expect(keys.sample(24, false, 'sol_drifter').pitchUp).toBe(false);
  for (const code of ['Digit9', 'KeyS']) {
    keys.enqueue(code, true, 25);
    keys.enqueue(code, false, 26);
  }
  expect(keys.sample(32, false, 'sol_drifter').pitchUp).toBe(true);
  keys.retainBacklog(1, 1200);
  expect(keys.sample(1200, false, 'sol_drifter').pitchUp).toBe(false);
});

it('solo keys remain direct and independent of practice stops', () => {
  const keys = new FlightKeys();
  keys.enqueue('Digit9', true, 0);
  keys.enqueue('KeyD', true, 10);
  keys.enqueue('KeyD', false, 11);
  expect(keys.sample(16).rollRight).toBe(true);
  expect(keys.sample(24).rollRight).toBe(false);
  expect(keys.sample(32, false, 'sol_drifter').rollRight).toBe(false);
});
