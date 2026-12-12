import type { CraftTierId } from './types';

type Axis = 'pitch' | 'roll';

// Six fixed cams per axis. Durations in centiseconds, in key order 4..9.
// Sol's slower yoke shares the same stops on both axes for a compound flare.
const SOL = [12, 23, 36, 39, 50, 86];
const STARDUST = { pitch: [9, 11, 13, 50, 54, 57], roll: [7, 9, 13, 15, 16, 19] };

function cams(tier: CraftTierId, axis: Axis) {
  return tier === 'stardust' ? STARDUST[axis] : SOL;
}

/** Only the instructor looks up a recommendation. The input mechanism has
 * no access to the lesson, aircraft, air flow, clock, cue or intended path. */
export function recommendedStop(tier: CraftTierId, axis: Axis, centiseconds: number) {
  const stops = cams(tier, axis);
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - centiseconds) < Math.abs(stops[best] - centiseconds)) best = i;
  }
  return best + 4;
}

/** A digit only selects a stop. A fresh pilot pressure winds one stroke,
 * which drives the normal spring-loaded control law at 120 Hz. The stroke
 * returns to neutral even if held. A new pressure supersedes it immediately. */
export class MeteredAxis {
  private direction = 0;
  private remaining = 0;
  fine = false;

  constructor(private readonly axis: Axis) {}

  clear() {
    this.fine = false;
    this.remaining = this.direction = 0;
  }

  sample(tier: CraftTierId, stop: number, negative: boolean, positive: boolean,
      pressNegative: boolean, pressPositive: boolean, shortThrow = false) {
    if (pressNegative || pressPositive) {
      this.clear();
      const direction = +pressPositive - +pressNegative;
      const length = cams(tier, this.axis)[stop - 4];
      if (direction && length !== undefined) {
        this.direction = direction;
        this.remaining = Math.round(length * 1.2);
      } else {
        // Choose a ratio on the fresh stroke only. O can be lifted before
        // changing axis without deepening an existing pressure.
        this.fine = shortThrow && tier === 'stardust' && direction !== 0;
      }
    }
    if (this.remaining > 0) {
      this.remaining--;
      return this.direction;
    }
    if (!positive && !negative) this.clear();
    return this.direction ? 0 : +positive - +negative;
  }
}
