import { FIXED_DT } from '../sim/engine';
import type { AircraftState } from '../sim/types';

export const TRIM_TAP = 0.34;
interface Reach {
  flight: AircraftState['flight'];
  time: number;
  until: number;
  amount: number;
}

// A single button edge may occur and clear between two rendered frames.
// Key on the control state so a Y retry starts with both hands on the
// flight controls even when the airframe, clock and panel are reused.
const reaches = new WeakMap<AircraftState['controls'], Reach>();

/** Observe confirmed trim commands after each physics step. A renderer
 * sampling that same tick reads the pose without advancing its clock. */
export function trimReach(craft: AircraftState, now: number): Readonly<Reach> | undefined {
  const { controls, flight } = craft;
  let reach = reaches.get(controls);
  if (craft.aero.glocActive || reach && (reach.flight !== flight || now < reach.time)) {
    reaches.delete(controls);
    reach = undefined;
    if (craft.aero.glocActive) return;
  }
  if (reach?.time === now) return reach;

  const turn = !!controls.trimRateDir;
  const tap = controls.trimResetPulse;
  if (!reach) {
    if (!turn && !tap) return;
    reach = { flight, time: now - FIXED_DT, until: -Infinity, amount: 0 };
    reaches.set(controls, reach);
  }
  // Start from the beginning of the accepted tick, including its travel.
  const previous = reach.time;
  reach.time = now;
  if (tap) reach.until = now - FIXED_DT + TRIM_TAP;
  const pressed = turn ? now - previous : Math.max(0, Math.min(now, reach.until) - previous);
  if (pressed) reach.amount += (1 - reach.amount) * (1 - Math.exp(-pressed / 0.048));
  const released = now - previous - pressed;
  if (released > 0) reach.amount *= Math.exp(-released / 0.13);
  if (reach.amount < 0.0001 && now >= reach.until) {
    reaches.delete(controls);
    return;
  }
  return reach;
}
