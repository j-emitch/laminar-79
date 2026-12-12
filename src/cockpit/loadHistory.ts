import { FIXED_DT } from '../sim/engine';
import type { AircraftState } from '../sim/types';

export const SPAN = 6;
export const SIZE = Math.round(SPAN / FIXED_DT) + 1;

export class Trace {
  readonly time = new Float64Array(SIZE);
  readonly hull = new Float64Array(SIZE);
  readonly seat = new Float64Array(SIZE);
  count = 0;
  head = 0;

  push(time: number, hull: number, seat: number) {
    this.time[this.head] = time;
    this.hull[this.head] = hull;
    this.seat[this.head] = seat;
    this.head = (this.head + 1) % SIZE;
    this.count = Math.min(SIZE, this.count + 1);
  }

  get latest() { return this.count ? this.time[(this.head + SIZE - 1) % SIZE] : -Infinity; }
}

// The run identity changes on retry, even if flight, position and clock
// are reused. Loading a new airframe never inherits a prior cabin's peak.
const runs = new WeakMap<AircraftState['controls'], {
  flight: AircraftState['flight'];
  history: Trace;
}>();

/** Record *after* the cradle transmits the hull load, once per physics
 * tick. The display is a reader. Its refresh rate cannot erase a peak. */
export function recordLoad(player: AircraftState, now: number): void {
  const { controls, flight } = player;
  if (!flight || !Number.isFinite(flight.pilotG) || !Number.isFinite(flight.hullG)) return;
  let history = loadHistory(controls, flight);
  if (!history) {
    history = new Trace();
    runs.set(controls, { flight, history });
  }
  const previous = history.latest;
  if (now === previous) return;
  if (now < previous || now - previous > 0.5) history.count = 0;
  history.push(now, flight.hullG, flight.pilotG);
}

export function loadHistory(
  run: AircraftState['controls'] | undefined, flight: AircraftState['flight'],
): Trace | undefined {
  // A passage retains controls, but changes flight. A prior peak must
  // never be promoted into a clean comparison in the arrival world.
  const source = run && runs.get(run);
  return source && source.flight === flight ? source.history : undefined;
}
