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
  private inverted = false;
  private coast = false;
  private checked = false;
  private correction = '';
  private finish = '';

  reset() {
    this.inverted = this.coast = this.checked = false;
    this.correction = this.finish = '';
  }

  observe(p: AircraftState, layer: ShearLayerDef, course: number, track: number, actualBank: number,
      height: number, crossed: boolean, pulled: boolean, work: string) {
    const jump = lateralJump(layer, course);
    if (Math.abs(jump) < 5) return 'NO CROSSWIND · RETRY';
    const side = Math.sign(jump);
    const fast = p.tier === 'stardust';
    const turn = side > 0 ? 'RIGHT' : 'LEFT';
    const oppose = side > 0 ? 'LEFT' : 'RIGHT';
    const bank = actualBank * side;
    const rate = -p.omega.z * side * 180 / Math.PI;
    const roll = p.controls.roll * side;
    if (!crossed && (!pulled || height < 0.9 && p.vel.y < (fast ? 4 : 7))) {
      return fast ? 'PULL 0.09s' : 'PULL 0.48s';
    }

    // Announce the pull with about a quarter-second of lead at the current
    // rate. Stay on the back half once the wrapped bank passes through 180°.
    if (bank > (fast ? 135 : 115)) this.inverted = true;
    if (!this.inverted) {
      if (bank < -12 || roll < -0.3) return 'REVERSE · ' + turn;
      if (bank + Math.max(0, rate) * 0.25 < (fast ? 80 : 56)) return 'ROLL ' + turn + ' · HOLD';
      if (p.vel.y > 0) return fast ? 'ROLL + PULL 0.57s' : 'ROLL + PULL 0.86s';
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
    if (height > (fast ? 5 : 8)) return 'RELEASE ' + work;
    if (p.vel.y < -9) return fast ? 'TAP PULL 0.13s' : oppose + ' + PULL 0.36s';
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
