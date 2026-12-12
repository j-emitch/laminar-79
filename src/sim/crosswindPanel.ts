import { recommendedStop } from './detents';
import type { CraftTierId } from './types';

function signed(value: number) {
  const n = Math.round(value);
  return (n > 0 ? '+' : '') + n;
}

export function workSplit(horizontal: number, wind: number, drag: number) {
  return 'H' + signed(horizontal) + ' V' + signed(wind - horizontal) + ' D' + signed(drag) + ' J/kg';
}

/** Stardust's nominal jet is 42 m/s across the original track. */
export function jetDeficit(jump: number) {
  return Math.min(3, Math.max(0, 42 - Math.abs(jump)));
}

export function flareHeight(fast: boolean, sink: number, lead: number) {
  const base = fast ? 5 + 0.23 * (sink - 15) : 8 + 0.4 * Math.max(0, sink - 18);
  return Math.max(4.25, base) + Math.max(0, sink) * lead;
}

/** Brackets identify a fixed cam, never a key the instructor can actuate.
 * The countdown on the sustained roll is a release estimate, not a pulse. */
export function crosswindTarget(tier: CraftTierId, cue: string, jump: number,
    bank: number, height: number, vertical: number, track: number, toJet: number,
    exiting: boolean, net: number, peak: number, lead = 0, knifeEdgeRate?: number, releaseAngle?: number) {
  const fast = tier === 'stardust';
  const rolling = cue.startsWith('ROLL ') && !cue.includes('PULL');
  const length = !rolling && !cue.startsWith('O + ') && cue.match(/0\.(\d\d)s/);
  // Halfway between two cams, prefer the stronger one in a steep flare.
  const tie = fast && cue.startsWith('TAP PULL') && length && +length[1] >= 12 ? 0.1 : 0;
  const stop = length
    ? '[' + recommendedStop(tier, cue.includes('PULL') ? 'pitch' : 'roll', +length[1] + tie) + '] '
    : '';
  const aim = 'H' + signed(height) + '→0M V' + signed(vertical) + '→0';
  if (cue.startsWith('O + ')) return aim;
  if (cue.includes('RETRY')) {
    if (net > 45) return 'RESET · ' + aim;
    return peak > 100 ? 'RECOVERY LOSS' : 'LOW WIND CAPTURE';
  }
  if (cue.startsWith('SHEAR +')) return 'LEVEL · ' + signed(net) + ' J/kg';
  if (exiting && cue.startsWith('TAP ')) return stop + 'BANK ' + signed(bank) + '→0°';
  if (exiting) return stop + 'TRK' + signed(track) + '→0° H' + signed(height) + 'M';
  if (cue.startsWith('PULL')) return stop + 'CLIMB ' + signed(height) + '/' + Math.ceil(toJet) + 'M';
  if ((cue.startsWith('ROLL ') || cue.startsWith('REVERSE')) && !cue.includes('°')) {
    const progress = bank * Math.sign(jump);
    if (knifeEdgeRate !== undefined && cue.startsWith('ROLL +')) {
      // Pressure is the first target. Once it begins, show the roll
      // release as usual. Forecast a little acceleration toward 180°/s.
      const rate = Math.max(1, knifeEdgeRate + Math.max(0, 180 - knifeEdgeRate) * 0.45);
      const left = (90 - progress) / rate;
      const arrival = progress > 96 ? ' LATE' : knifeEdgeRate < 45 || left >= 0.995 ? ' HOLD' :
        left <= 1 / 120 ? ' NOW' : ' −' + left.toFixed(2).replace(/^0/, '') + 's';
      return stop + 'BANK ' + Math.round(progress) + '/90°' + arrival;
    }
    const wrapped = progress < 0 && height > 6 && (vertical < 0 || progress < -90);
    return stop + 'BANK ' + Math.round(wrapped ? progress + 360 : progress) +
      '/' + (releaseAngle ?? (fast ? 249 : 279)) + '°';
  }
  if (cue.startsWith('TAP ') && !cue.includes('PULL')) {
    const counter = height > 6 ? -Math.sign(jump) * 27 : 0;
    return stop + 'BANK ' + signed(bank) + '→' + signed(counter) + '°';
  }
  if (!stop && height > 6 && vertical < 0) {
    return 'FLARE ' + signed(height) + '→' + signed(flareHeight(fast, -vertical, lead)) + 'M';
  }
  return stop + aim;
}

/** Longer hand-flown alternatives for the fast wing's short pressures.
 * The reduced throw slows the onset of normal load. Leave extra time to
 * check a steep descent, while reserving full travel for the inverted pull. */
export function fineStroke(cue: string, flareSink: number, flareSpeed: number, jump: number) {
  if (cue.startsWith('PULL ')) return 'O + PULL 0.23s';
  const tap = cue.match(/^TAP (PULL|RIGHT|LEFT) (0\.\d+)s/);
  if (!tap) return '';
  const seconds = Number(tap[2]);
  // The full throw tops out at 0.13 s. With gentle pressure, budget
  // another 50 ms for each m/s of excess sink above 16 m/s.
  // A weak crossing leaves less exit speed to turn into height. Use
  // the larger allowance, since weak wind can already explain the sink.
  // Fade the weak-wind allowance out as the wing recovers its 73 m/s
  // entry speed and gains another 2 m/s of airspeed.
  const slow = Math.min(1, Math.max(0, (75 - flareSpeed) / 2));
  const allowance = Math.max(0.05 * (flareSink - 16), 0.016 * jetDeficit(jump) * slow);
  const duration = tap[1] === 'PULL'
    ? Math.min(0.41, 0.27 + 1.75 * (seconds - 0.09) + allowance) : seconds * 1.9;
  return 'O + ' + tap[1] + ' ' + duration.toFixed(2) + 's';
}
