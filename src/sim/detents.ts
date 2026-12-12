import type { CraftTierId } from './types';

type Axis = 'pitch' | 'roll';

// Six fixed cams per axis. Durations in centiseconds, in key order 4..9.
// Sol's slower yoke shares the same stops on both axes for a compound flare.
const SOL = [12, 23, 36, 39, 50, 86];
// The short pitch cams have an inner groove for a measured light press.
// The long pitch cams and all roll cams retain their normal travel with O.
const LIGHT_PITCH = [7, 9, 11];
const STARDUST = { pitch: [9, 11, 13, 50, 54, 57], roll: [7, 9, 13, 15, 16, 19] };

function cams(tier: CraftTierId, axis: Axis) {
  return tier === 'stardust' ? STARDUST[axis] : SOL;
}

/** Only the instructor looks up a recommendation. The input mechanism has
 * no access to the lesson, aircraft, air flow, clock, cue or intended path. */
export function recommendedStop(tier: CraftTierId, axis: Axis, centiseconds: number) {
  return nearest(cams(tier, axis), centiseconds);
}

export function lightPitchStop(seconds: number) {
  return nearest(LIGHT_PITCH, seconds * 100);
}

function nearest(stops: readonly number[], centiseconds: number) {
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
      const light = shortThrow && this.axis === 'pitch' && tier === 'stardust'
        ? LIGHT_PITCH[stop - 4] : undefined;
      const length = light ?? cams(tier, this.axis)[stop - 4];
      if (direction && length !== undefined) {
        this.fine = light !== undefined;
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
    if (this.direction) this.fine = false;
    if (!positive && !negative) this.clear();
    return this.direction ? 0 : +positive - +negative;
  }
}
