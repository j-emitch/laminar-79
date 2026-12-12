import { lightPitchStop } from './detents';
import { flareHeight, jetDeficit } from './crosswindPanel';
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
  private rollCall = -1;
  private light = false;
  private measured = false;
  pullAtBank = false;
  private earlyTurn = false;
  private shortened = false;
  private adjustment?: number;
  flareLead = 0;
  private rollIn = false;
  private inverted = false;
  private coast = false;
  private checked = false;
  private correction = '';
  private turnPull = '';
  private flare = '';
  flareSink = 0;
  flareSpeed = 0;
  private finish = '';
  private lastTrack = 0;
  private lastTime = -1;
  private trackPulse = '';
  private corrected = false;
  private correcting = 0;
  private pitchCall = '';
  private pitchTime = -1;
  private levelCall = '';
  private levelTime = -1;

  releaseAngle(fast: boolean) {
    return (this.earlyTurn ? 244 : fast ? 249 : 279) + (this.adjustment ?? 0);
  }

  reset() {
    this.started = -1;
    this.pitchTime = this.levelTime = -1;
    this.levelCall = '';
    this.pitchCall = '';
    this.flareSink = this.flareSpeed = 0;
    this.reaction = undefined;
    this.rollCall = -1;
    this.light = false;
    this.measured = this.pullAtBank = this.earlyTurn = this.shortened = false;
    this.adjustment = undefined;
    this.flareLead = 0;
    this.trackPulse = '';
    this.lastTime = -1;
    this.corrected = false;
    this.correcting = 0;
    this.rollIn = false;
    this.inverted = this.coast = this.checked = false;
    this.correction = this.turnPull = this.flare = this.finish = '';
  }

  /**
   * One optional light pressure as the wing settles. Extrapolate the
   * vertical rate by allowing 300 ms of excess lift and 140 ms of pitch
   * rotation. Spend the remaining second of coast only if enough work is
   * left to overcome drag. The pilot still has to catch the altitude.
   */
  heightCorrection(p: AircraftState, track: number, bank: number, height: number, net: number, time: number) {
    if (p.tier !== 'stardust' || !this.flare || p.aero.isStalled || Math.abs(track) >= 4 || net < 90) return '';
    if (this.pitchTime >= 0) {
      if (Math.abs(p.controls.pitch) > 0.08 || time - this.pitchTime > 0.45) this.pitchCall = '';
      return this.pitchCall;
    }
    if (Math.abs(bank) >= 18 || Math.abs(p.omega.z) > 0.7 || Math.abs(p.controls.pitch) > 0.08) return '';
    const projected = p.vel.y + 3 * (p.aero.gLoad - 1) + 0.14 * p.aero.airspeed * p.omega.x;
    const altitude = height + 0.2 * p.vel.y + projected;
    const catching = projected > 0 && p.aero.gLoad > 1.6;
    if (!catching && altitude < -2.6 && projected < 0.95 && height < -1 && p.vel.y < -1.8) {
      const seconds = Math.min(0.14, Math.max(0.07, 0.07 - 0.012 * projected));
      const duration = seconds.toFixed(2);
      this.pitchCall = 'O + PULL ' + duration + 's [' + lightPitchStop(Number(duration)) + ']';
    } else if (altitude > 3 && projected > 5.1 && height > -4) {
      this.pitchCall = 'O + PUSH 0.09s [' + lightPitchStop(0.09) + ']';
    }
    if (this.pitchCall) this.pitchTime = time;
    return this.pitchCall;
  }

  /** A shallow counterbank can carry the track through north even when
   * it never reached the normal roll-out threshold. Give the pilot one
   * timed leveling call when the course has closed, before it opens again. */
  levelCorrection(p: AircraftState, track: number, bank: number, time: number) {
    if (p.tier !== 'stardust' || !this.flare || this.finish || p.aero.isStalled) return '';
    if (this.levelTime >= 0) {
      if (Math.abs(p.controls.roll) > 0.08 || time - this.levelTime > 0.45) this.levelCall = '';
      return this.levelCall;
    }
    const projected = bank - 0.38 * p.omega.z * 180 / Math.PI;
    if (Math.abs(track) < 4 && Math.abs(bank) > 16 && Math.abs(bank) < 25 &&
        Math.abs(projected) > 15 && Math.abs(p.omega.z) < 0.25 && Math.abs(p.controls.roll) < 0.08) {
      this.levelTime = time;
      this.levelCall = 'TAP ' + (bank < 0 ? 'RIGHT' : 'LEFT') + (Math.abs(projected) > 20 ? ' 0.13s' : ' 0.09s');
    }
    return this.levelCall;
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
      // On a closing track, leave the existing bank to do most of the
      // work. A full correction can swing right through the target.
      const closing = projected < 5 && Math.sign(track) * rate < -8;
      const pulse = closing ? 0.07 : Math.min(0.18, 0.085 + 0.011 * projected);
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
    // Time from the visible call to the first pressure through the yoke.
    // On Sol the first pull can overlap the first bank. Re-measure once
    // if the pilot takes a different beat (over one 30 Hz frame) to roll.
    // A much larger change (over two frames) makes that estimate
    // unreliable. Blend the opening pull back in, since we're predicting
    // the next pitch response, not another roll.
    if (this.started < 0) this.started = time;
    if (this.reaction === undefined && p.controls.pitch > 0.02) {
      this.reaction = Math.max(-0.05, Math.min(0.12, time - this.started - 0.25));
    }
    if (!fast && this.rollCall >= 0 && roll > 0.02) {
      const delay = time - this.rollCall - 0.25;
      const prior = this.reaction ?? 0;
      const change = Math.abs(delay - prior);
      if (change > 1 / 30) {
        const blend = Math.min(0.6, Math.max(0, (change - 2 / 30) * 18));
        this.reaction = Math.max(-0.05, Math.min(0.05, delay + blend * (prior - delay)));
      }
      this.rollCall = -1;
    }
    const lead = Math.min(0.05, this.reaction ?? 0);
    const late = fast ? (this.reaction ?? 0) - lead : 0;
    if (p.controls.shortThrow) this.light = true;
    if (!this.rollIn && p.controls.meteredPitch) this.measured = true;
    // Compensate for ground lost during a long response. The light yoke
    // builds load more slowly, leaving only 15 ms of the 50 ms margin.
    // On Sol a very quick response can start the compound flare too high.
    this.flareLead = fast ? late + (this.light ? Math.max(0, lead - 0.015) : 0)
      : Math.min(0, lead + 0.01) * 0.8;
    if (!this.rollIn && !crossed) {
      // A brief pressure on Stardust releases before the nose has finished
      // rising. Project 160 ms of pitch rotation and 25 ms of excess load
      // into climb rate so a light tap can build height before the bank.
      const climb = p.vel.y + 0.16 * p.aero.airspeed * p.omega.x + 0.25 * (p.aero.gLoad - 1);
      if (!pulled || (fast ? climb < 6.55 - 5 * lead - 10 * late : height < 0.9 && p.vel.y < 7)) {
        return fast ? 'PULL 0.09s' : 'PULL 0.50s';
      }
      this.rollIn = true;
      this.rollCall = time;
    }

    // Announce the pull with about a quarter-second of lead at the current
    // rate. Stay on the back half once the wrapped bank passes through 180°.
    if (bank > (fast ? 135 : 115)) this.inverted = true;
    if (!this.inverted) {
      if (bank < -12 || roll < -0.3) return 'REVERSE · ' + turn;
      // A steep climb crosses the gradient faster. Advance the pull
      // slightly to turn while the lateral wind is still building.
      // In a weaker jet start turning sooner to make the most of the
      // smaller impulse. Allow up to six extra degrees of lead.
      const leadBank = Math.min(4, 2 * Math.max(0, p.vel.y - 14)) + 2 * jetDeficit(jump);
      const pullAt = fast ? 80 - leadBank : 56;
      if (bank + Math.max(0, rate) * (0.25 + lead + late) < pullAt) return 'ROLL ' + turn + ' · HOLD';
      if (p.vel.y > 0) {
        if (!this.turnPull) {
          // A faster climb needs longer pressure through inverted. Publish
          // the estimate once and keep it readable through the manoeuvre.
          const excess = p.vel.y - 13.7;
          const duration = Math.abs(excess) < 0.45 ? 0.54 : Math.max(0.46, Math.min(0.59, 0.54 + 0.026 * excess));
          // The strong jet can peak above 7.5 g just short of knife-edge.
          // With a measured opening, brief the shorter half-second cam
          // before the peak so the pilot can wait with pitch released.
          this.pullAtBank = fast && this.measured && !this.light && jetDeficit(jump) < 1;
          this.shortened = this.pullAtBank && duration >= 0.52;
          const seconds = this.pullAtBank ? '0.50' : fast ? duration.toFixed(2) : '0.86';
          this.turnPull = 'ROLL + PULL ' + seconds + 's';
        }
        if (this.pullAtBank && p.controls.pitch > 0.05) {
          // Entering the pull before knife-edge leaves the ground track
          // wider. Unwind a few degrees earlier to keep more counterbank.
          this.earlyTurn = this.shortened && bank < 89;
          this.pullAtBank = false;
        }
        return this.turnPull;
      }
    }
    this.pullAtBank = false;
    if (!this.coast) {
      const phase = this.inverted && bank < 0 ? 360 + bank : bank;
      // At inversion update the release mark from the actual height.
      // A high line has a longer glide back to the jet. Leave more
      // counterbank to bleed off that extra drift. On Sol, allow for
      // roughly a second of exposure to the lateral wind. Relative to
      // the 58 m/s jet, each m/s less means about a metre less drift.
      // The faster wing can afford less height and rolls nearly twice
      // as quickly. Correct its short knife-edge pull at a steeper rate.
      if (phase >= 180 && this.adjustment === undefined) {
        const high = this.shortened && !this.earlyTurn && height > 18.5;
        const drift = Math.abs(jump) - 58;
        const adjust = fast
          ? high ? Math.max(-9, 3 * (18.5 - height)) : 0
          : Math.max(-6, Math.min(3, 23 - height - drift));
        this.adjustment = Math.round(adjust);
      }
      const toGo = this.releaseAngle(fast) - phase;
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
    if (!this.flare && height > flareHeight(fast, sink, this.flareLead)) {
      // Air flowing over the banked wing can arrest the initial dive at
      // almost exactly the height trigger, only to fade as the nose drops.
      // If 7 m/s sink would arrive before that trigger, lead the leveling
      // call by 160 ms. Under constant upward acceleration the remaining
      // drop is (v² - 7²) / (2a). The pilot still has to fly both strokes.
      const lift = (p.aero.gLoad * Math.cos(bank * Math.PI / 180) - 1) * 9.80665;
      const shallow = fast && height < 6.5 && sink > 7 && sink < 7 + lift * 0.16 &&
        height - (sink * sink - 49) / (2 * lift) > 3.9;
      if (!shallow) return 'RELEASE ' + work;
    }
    // A slow pull can leave significant roll correction outstanding
    // while the descent is still being checked. Lead the turn back to
    // level as the ground track comes within half a second of north.
    // A steep counterbank keeps turning during the pilot's response.
    const deep = bank + 0.30 * rate < -29;
    const leadAngle = deep ? 6 + Math.min(5, 0.45 * Math.max(0, -bank - 32)) : 6;
    const nearCourse = fast && this.flare && p.controls.pitch > (deep ? 0.12 : 0.2) && bank < -25 &&
      track * side < leadAngle && sink < (deep ? 13 : 12);
    if (!nearCourse && !this.finish && sink > (fast ? 7 : 9)) {
      if (!this.flare) {
        this.flareSink = sink;
        this.flareSpeed = p.aero.airspeed;
        // With a weaker impulse the fast wing has less speed to trade
        // for lift. Add a little full-travel pressure. The light yoke
        // already has its own allowance in fineStroke.
        // When only 375 ms or less of descent separates the wing from
        // entry height, ask for an extra 10 ms of full-travel pressure.
        const short = this.measured && height < 4.5 && sink * 0.375 > height;
        const extra = this.light ? 0 : 0.0014 * jetDeficit(jump) + (short ? 0.01 : 0);
        this.flare = fast
          ? 'TAP PULL ' + Math.min(0.13, Math.max(0.09, 0.121 + 0.006 * (sink - 15) + extra)).toFixed(2) + 's'
          : oppose + (sink > 19 ? ' + PULL 0.39s' : ' + PULL 0.36s');
      }
      return this.flare;
    }
    if (!fast && p.vel.y < -0.45 && bank < -25) return 'RELEASE ' + work;
    if (bank < -25) {
      // Keep a little more counterbank when the track is still wide.
      // Latch the duration so the instruction stays steady while acting on it.
      if (!this.finish) {
        // At shallow bank a full leveling stroke overshoots the course.
        const projected = bank + rate * 0.38;
        const shallow = bank > -28.5 && Math.abs(track) < 7 ||
          this.earlyTurn && projected > -35 ||
          this.shortened && projected > -28.5 && Math.abs(track) < 9;
        const easing = this.light && bank + 0.38 * rate > -29 && track * side > 7;
        this.finish = !fast ? '0.23s' : shallow ? '0.13s' : track * side > 9 || easing ? '0.16s' : '0.19s';
      }
      return 'TAP ' + turn + ' ' + this.finish;
    }
    if (bank > 25) return 'TAP ' + oppose + ' ' + work;
    return 'LEVEL WINGS ' + work;
  }
}
