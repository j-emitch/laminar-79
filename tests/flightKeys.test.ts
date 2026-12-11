import { describe, expect, it } from 'vitest';
import { FlightKeys } from '../src/sim/flightKeys';
import { createInitialControlState, updateControlLaw } from '../src/sim/controlLaw';
import { FIXED_DT } from '../src/sim/engine';

describe('keyboard events at 120 Hz', () => {
  it('samples only due events and preserves taps shorter than one tick exactly once', () => {
    const keys = new FlightKeys();
    for (const code of ['KeyN', 'KeyD', 'KeyK', 'KeyI', 'KeyB', 'KeyH', 'Space', 'Digit0']) {
      keys.enqueue(code, true, 11);
      keys.enqueue(code, false, 12);
    }
    keys.enqueue('KeyS', true, 4);
    keys.enqueue('KeyS', false, 17);
    expect(keys.sample(8)).toMatchObject({ pitchUp: true, boost: false, rollRight: false });
    expect(keys.sample(16)).toMatchObject({
      pitchUp: true, rollRight: true, boost: true, fireDisc: true, toggleAntiIce: true,
      trimReset: true, cycleFlightLaw: true, signature: true, throttleCut: true,
    });
    expect(keys.sample(25)).toEqual(new FlightKeys().sample(25));
  });

  it('keeps alternate bindings, inversion and overlapping boost sources independent', () => {
    const keys = new FlightKeys();
    keys.enqueue('ArrowUp', true, 10);
    keys.enqueue('ControlLeft', true, 12);
    keys.enqueue('MouseBoost', true, 13);
    keys.enqueue('ControlLeft', false, 19);
    keys.enqueue('MouseBoost', false, 26);
    expect(keys.sample(16, true)).toMatchObject({ pitchUp: true, boost: true });
    expect(keys.sample(25)).toMatchObject({ pitchDown: true, boost: true });
    expect(keys.sample(34).boost).toBe(false);
  });

  it('uses event time for double taps and discards held, queued and half-finished gestures on blur', () => {
    const keys = new FlightKeys();
    for (const code of ['ShiftLeft', 'KeyX']) {
      keys.enqueue(code, true, 1);
      keys.enqueue(code, true, 3);
      keys.enqueue(code, false, 5);
      keys.enqueue(code, true, 321);
    }
    expect(keys.sample(8)).toMatchObject({ boost: false, throttleCut: false });
    expect(keys.sample(325)).toMatchObject({ boost: true, throttleCut: true });
    expect(keys.sample(334)).toMatchObject({ boost: true, throttleCut: false });
    keys.enqueue('KeyI', true, 337);
    keys.enqueue('KeyN', true, 338);
    keys.clear();
    keys.enqueue('ShiftRight', true, 345);
    keys.enqueue('KeyX', true, 345);
    expect(keys.sample(350)).toMatchObject({ boost: false, throttleCut: false, toggleAntiIce: false });
  });

  it('transfers a one-step tap immediately, springs back and reverses a full bank promptly', () => {
    const keys = new FlightKeys();
    const controls = createInitialControlState();
    keys.enqueue('KeyD', true, 1);
    keys.enqueue('KeyD', false, 4);
    keys.enqueue('KeyD', true, 22);
    keys.enqueue('KeyD', false, 1001);
    keys.enqueue('KeyA', true, 1001);
    function next(ms: number) {
      updateControlLaw(controls, keys.sample(ms), FIXED_DT, 'sol_drifter', 3600, 0, 1, true);
      return controls.roll;
    }
    const tap = next(8);
    expect(tap).toBeGreaterThan(0.07);
    expect(next(16)).toBeLessThan(tap);
    for (let i = 3; i <= 120; i++) next(i * FIXED_DT * 1000);
    expect(controls.roll).toBeGreaterThan(0.99);
    for (let i = 121; i <= 125; i++) next(i * FIXED_DT * 1000);
    expect(controls.roll).toBeLessThan(0);
  });
});
