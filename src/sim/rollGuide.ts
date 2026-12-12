import { flareHeight } from './crosswindPanel';
import type { AircraftState, ShearLayerDef } from './types';

/** Flight-school estimates only. No input sampling, control or force changes.
 * Resolve the jump in the frame of the original ground track. Northbound a
 * positive jump pushes east, but southbound the same jet is on the left. */
export function lateralJump(layer: ShearLayerDef, course: number) {
  const { upperWind: hi, lowerWind: lo } = layer;
  return (hi.x - lo.x) * Math.cos(course) + (hi.z - lo.z) * Math.sin(course);
}

/** The fast wing carries appreciable angular momentum through stick release.
 * Predict when to let go with the measured bank and roll rate. A coarse
 * estimate of residual rotation helps catch an early or late release. */
export class RollGuide {
  private started = -1;
  private reaction?: number;
  private rollIn = false;
  private inverted = false;
  private coast = false;
  private checked = false;
  private correction = '';
  private turnPull = '';
  private flare = '';
  flareSink = 0;
  private finish = '';
  private lastTrack = 0;
  private lastTime = -1;
  private trackPulse = '';
  private corrected = false;
  private correcting = 0;

  reset() {
    this.started = -1;
    this.flareSink = 0;
    this.reaction = undefined;
    this.trackPulse = '';
    this.lastTime = -1;
    this.corrected = false;
    this.correcting = 0;
    this.rollIn = false;
    this.inverted = this.coast = this.checked = false;
    this.correction = this.turnPull = this.flare = this.finish = '';
  }

  /** Suggest one manual nudge only if the ground track is still wide
   * after allowing 200 ms for existing motion to correct it. */
  recovery(p: AircraftState, track: number, time: number, advice: string) {
    const dt = time - this.lastTime;
    const rate = this.lastTime >= 0 && dt > 0 ? (track - this.lastTrack) / dt : 0;
    this.lastTrack = track;
    this.lastTime = time;
    if (p.tier !== 'stardust') return advice;
    // Only time a countertap while rolling into the drift. An opposite
    // input or a closing track means the pilot has already responded.
    const steering = p.controls.roll * Math.sign(track);
    if (this.trackPulse && (steering < -0.25 || Math.abs(track) < 4 ||
        this.correcting !== Math.sign(track))) this.corrected = true;
    if (!advice.startsWith('TRK') || this.corrected || dt > 0.1) return advice;
    const projected = Math.abs(track) + Math.sign(track) * rate * 0.2;
    if (!this.trackPulse && projected > 4.5 && Math.abs(track) >= 6 && steering > 0.20) {
      const pulse = Math.min(0.18, Math.max(0.09, 0.085 + 0.011 * projected));
      this.trackPulse = pulse.toFixed(2) + 's';
      this.correcting = Math.sign(track);
    }
    return this.trackPulse ? advice + ' ' + this.trackPulse : advice;
  }

  observe(p: AircraftState, layer: ShearLayerDef, course: number, track: number, actualBank: number,
      height: number, crossed: boolean, pulled: boolean, work: string, time: number) {
    const jump = lateralJump(layer, course);
    if (Math.abs(jump) < 5) return 'NO CROSSWIND · RETRY';
    const side = Math.sign(jump);
    const fast = p.tier === 'stardust';
    const turn = side > 0 ? 'RIGHT' : 'LEFT';
    const oppose = side > 0 ? 'LEFT' : 'RIGHT';
    const bank = actualBank * side;
    const rate = -p.omega.z * side * 180 / Math.PI;
    const roll = p.controls.roll * side;
    // Measure the first response to a visible cue. Advance or retard the
    // next roll call by up to 50 ms, without moving the pilot's controls.
    if (this.started < 0) this.started = time;
    if (this.reaction === undefined && p.controls.pitch > 0.02) {
      this.reaction = Math.max(-0.05, Math.min(0.05, time - this.started - 0.25));
    }
    const lead = this.reaction ?? 0;
    if (!this.rollIn && !crossed) {
      // A brief pressure on Stardust releases before the nose has finished
      // rising. Project 160 ms of pitch rotation and 25 ms of excess load
      // into climb rate so a light tap can build height before the bank.
      const climb = p.vel.y + 0.16 * p.aero.airspeed * p.omega.x + 0.25 * (p.aero.gLoad - 1);
      if (!pulled || (fast ? climb < 6.55 - 5 * lead : height < 0.9 && p.vel.y < 7)) {
        return fast ? 'PULL 0.09s' : 'PULL 0.50s';
      }
      this.rollIn = true;
    }

    // Announce the pull with about a quarter-second of lead at the current
    // rate. Stay on the back half once the wrapped bank passes through 180°.
    if (bank > (fast ? 135 : 115)) this.inverted = true;
    if (!this.inverted) {
      if (bank < -12 || roll < -0.3) return 'REVERSE · ' + turn;
      if (bank + Math.max(0, rate) * (0.25 + lead) < (fast ? 80 : 56)) return 'ROLL ' + turn + ' · HOLD';
      if (p.vel.y > 0) {
        if (!this.turnPull) {
          // A faster climb needs longer pressure through inverted. Publish
          // the estimate once and keep it readable through the manoeuvre.
          const excess = p.vel.y - 13.7;
          const duration = Math.abs(excess) < 0.45 ? 0.54 : Math.max(0.46, Math.min(0.59, 0.54 + 0.026 * excess));
          this.turnPull = 'ROLL + PULL ' + (fast ? duration.toFixed(2) : '0.86') + 's';
        }
        return this.turnPull;
      }
    }
    if (!this.coast) {
      const phase = this.inverted && bank < 0 ? 360 + bank : bank;
      // Bank at release, before the uncommanded coast back toward level.
      const toGo = (fast ? 249 : 279) - phase;
      if (toGo > 0 && rate > 20 && roll > 0.3) {
        const seconds = toGo / rate;
        if (seconds <= 0.65) return 'ROLL ' + turn + ' ' + seconds.toFixed(2) + 's';
      }
      if (toGo > 0 && (!this.inverted || phase < 190 || roll > 0.3)) return 'ROLL ' + turn + ' ' + work;
      this.coast = true;
    }

    if (fast && height > 6 && p.vel.y < 0) {
      // At training speeds the roll damps over about 0.38 s on Stardust.
      // Aim for a little opposite bank to turn back across the wind.
      const settledBank = bank + 0.38 * rate;
      if (!this.checked && Math.abs(roll) < 0.22) {
        this.checked = true;
        if (settledBank < -34) this.correction = turn + ' 0.07s';
        if (settledBank > -21) this.correction = oppose + (settledBank > -15 ? ' 0.09s' : ' 0.07s');
      }
      if (this.correction) {
        if (Math.abs(roll) > 0.3) this.correction = '';
        else return 'TAP ' + this.correction;
      }
    }
    // Start the flare higher for a steep descent. Sol needs more lead
    // because the pilot is also rolling back against the jet.
    const sink = -p.vel.y;
    if (!this.flare && height > flareHeight(fast, sink)) return 'RELEASE ' + work;
    // A slow pull can leave significant roll correction outstanding
    // while the descent is still being checked. Lead the turn back to
    // level as the ground track comes within half a second of north.
    const nearCourse = fast && this.flare && p.controls.pitch > 0.2 && bank < -25 &&
      track * side < 6 && sink < 12;
    if (!nearCourse && !this.finish && sink > (fast ? 7 : 9)) {
      if (!this.flare) {
        this.flareSink = sink;
        this.flare = fast
          ? 'TAP PULL ' + Math.min(0.13, Math.max(0.09, 0.121 + 0.006 * (sink - 15))).toFixed(2) + 's'
          : oppose + (sink > 19 ? ' + PULL 0.39s' : ' + PULL 0.36s');
      }
      return this.flare;
    }
    if (!fast && p.vel.y < -0.45 && bank < -25) return 'RELEASE ' + work;
    if (bank < -25) {
      // Keep a little more counterbank when the track is still wide.
      // Latch the duration so the instruction stays steady while acting on it.
      if (!this.finish) this.finish = !fast ? '0.23s' : track * side > 9 ? '0.16s' : '0.19s';
      return 'TAP ' + turn + ' ' + this.finish;
    }
    if (bank > 25) return 'TAP ' + oppose + ' ' + work;
    return 'LEVEL WINGS ' + work;
  }
}
