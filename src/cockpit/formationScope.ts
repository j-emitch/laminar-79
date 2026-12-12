import { greenWake, wakePhase } from './wakeSignal';
import type { Instruments } from './flightInstruments';
import type { ChorusFlight } from '../sim/chorus';
import type { FlightState } from '../sim/flightMastery';
import { clamp } from '../sim/math';

// Optional while orbit and campaign providers are absent from a practice build.
type FlightFeed = Readonly<ChorusFlight> & {
  readonly orbitReport?: string;
  readonly orbitPlot?: string;
  readonly pairReady?: boolean;
  readonly journey?: { readonly message: string; readonly lastWasCrossing?: boolean };
};

export function hasContact(c?: Readonly<ChorusFlight>): c is Readonly<ChorusFlight> {
  return !!c && Number.isFinite(c.range) && Number.isFinite(c.relativeSpeed);
}

export function isTransmission(c: FlightFeed | undefined, text: string): boolean {
  return !!text && text === c?.journey?.message && !c.journey.lastWasCrossing;
}

// One spring-return rocker under the left thumb. Key presses and the
// click targets share an envelope in simulation time, including on pause.
// Keep this local to the pilot's instruments and out of the flight save.
const rocker = new WeakMap<Readonly<FlightState>, { at: number; direction: number }>();

// Use the same gate before starting a rocker throw, its click and
// the corresponding hand motion. Never queue a call through recovery.
export function crewSwitchAvailable(panel: Pick<Instruments, 'hazard' | 'recovering'>): boolean {
  return !panel.hazard && !panel.recovering;
}

export function pressCrewSwitch(f: Readonly<FlightState>, now: number, key: 'R' | 'U'): void {
  rocker.set(f, { at: now, direction: key === 'R' ? 1 : -1 });
}

export function crewSwitch(f: Readonly<FlightState> | undefined, now: number): number {
  const press = f && rocker.get(f);
  if (!press) return 0;
  const age = now - press.at;
  if (age < 0 || age >= 0.36) return 0;
  const drive = clamp(Math.min(age / 0.08, (0.36 - age) / 0.16), 0, 1);
  return press.direction * drive * drive * (3 - 2 * drive);
}

// The cockpit paints before the HUD. Both readers consult the instant
// the switch closed, never the frame delta (capped at 50 ms for visuals).
export function bearingLive(f: Readonly<FlightState>, now: number): boolean {
  const press = rocker.get(f);
  return !!press && press.direction > 0 && now >= press.at && now - press.at < 3 - 1e-7;
}

// A short local correction and a radio reply have separate rows. The
// pilot must still be on the line. A previously forwarded tactical
// packet cannot arm this path, and a hard warning always takes over.
export function maneuverReply(f: Readonly<FlightState> | undefined, action: string | undefined, now: number): boolean {
  return !!f && !!action && action === f.chorus?.pilotCue && bearingLive(f, now) && !crewWarning(f);
}

export function checkingTail(f: Readonly<FlightState> | undefined, now: number): boolean {
  const press = f && rocker.get(f);
  return !!press && press.direction < 0 && now >= press.at && now - press.at < 0.9;
}

export function holdingStation(c: Readonly<ChorusFlight>): boolean {
  return !c.joined && c.matchedSeconds > 0 && c.orbitCue.startsWith('HOLD · ');
}

export function elapsedMatch(c: Readonly<ChorusFlight>): string {
  return (Math.floor(c.matchedSeconds * 10) / 10).toFixed(1);
}

export function formationBearing(dx: number, dy: number, dz: number): string {
  const horizontal = Math.hypot(dx, dz);
  if (Math.hypot(horizontal, dy) < 1) return 'VHF · COINCIDENT';
  if (horizontal < 0.5) return dy > 0 ? 'VHF · ABOVE' : 'VHF · BELOW';
  const bearing = (360 + Math.round(Math.atan2(dx, -dz) * 180 / Math.PI)) % 360;
  return 'VHF · CHORUS ' + String(bearing).padStart(3, '0') + '°';
}

const gold = '#ffd570', cyan = '#58ffeb', white = '#f5ffff';

function distance(m: number): string {
  return m >= 1000 ? (m / 1000).toFixed(1) + 'km' : Math.round(m) + 'm';
}

function offset(m: number, positive: string, negative: string): string {
  return (Math.abs(m) < 0.5 ? '•' : m > 0 ? positive : negative) + distance(Math.abs(m));
}

export function closingState(rate: number) {
  return rate >= 0.05 ? 'IN ' : rate <= -0.05 ? 'OUT ' : 'AT ';
}

export function formationReadings(c: Readonly<ChorusFlight>) {
  const closing = closingState(c.closing);
  const side = offset(c.right, 'R', 'L');
  const vertical = offset(c.above, '↑', '↓');
  const arc = Math.abs(c.ahead) < 0.5 ? 'BEAM' : c.ahead > 0 ? 'FWD' : 'AFT';
  return {
    arc, side, vertical, range: distance(c.range),
    closure: closing + Math.abs(c.closing).toFixed(1),
    speed: 'ΔV ' + c.relativeSpeed.toFixed(1),
  };
}

// The steering and vertical offsets are in the pilot's axes even in an inverted bank.
export function orbitalPrediction(c: FlightFeed): string {
  return hasContact(c) ? c.orbitReport ?? '' : '';
}

export function plotMode(c?: FlightFeed): string {
  return c?.orbitPlot ?? '';
}

export function formationReport(c: FlightFeed): string {
  if (!hasContact(c)) return 'CHORUS-01 · NO CONTACT';
  const prediction = orbitalPrediction(c);
  if (prediction) return prediction;
  const r = formationReadings(c);
  return `CHORUS-01 · ${r.arc} ${r.range} · ${r.side} ${r.vertical} · ${r.closure} m/s · ${r.speed} m/s`;
}

// The other pilot can see a ridge or a moving moon before the player's
// own proximity alarm trips. The warning takes the frequency immediately.
export function crewWarning(f?: Readonly<FlightState>): string {
  const c = f?.chorus;
  if (!hasContact(c)) return '';
  if (c.orbitCue.startsWith('BREAK · ') || c.orbitCue.startsWith('LYRA · ') ||
      c.orbitCue.startsWith('CONTACT · ') || c.orbitCue.startsWith('EVADE · ') ||
      c.orbitCue.startsWith('VEER · ')) return c.orbitCue;
  return c.pilotCue === 'CHORUS · BREAKING WIDE' ||
    c.pilotCue.startsWith('MOON · ') || c.pilotCue.startsWith('CHORUS · RIDGE · ') ? c.pilotCue : '';
}

// The trajectory is the evidence for a collision warning. A requested
// plot can occupy its own rows above the escape action. Never let a
// bearing alone displace a warning, the hold timer or pilot recovery.
export function escapePlot(f: Readonly<FlightState> | undefined, action: string | undefined): boolean {
  const c = f?.chorus;
  return !!action && !!c && action === c.orbitCue && !!orbitalPrediction(c);
}

export function chorusGuidance(f?: Readonly<FlightState>): string {
  const c: FlightFeed | undefined = f?.chorus;
  if (!f || !c) return '';
  const warning = crewWarning(f);
  if (warning) return warning;
  // The pilot's thank-you runs on a timer. A real change of station
  // can put Velvet back into downwash before the reply is over.
  if (!f.destination && hasContact(c) && c.pilotCue === 'CHORUS · I FEEL IT' &&
      wakePhase(c) === 'earned') {
    return c.wakePower < -1 ? 'CHORUS · OFFSET NOW' : 'CHORUS · THANK YOU';
  }
  if (c.mode === 'practice' && c.energyCue) return c.glide.primary(c.energyCue);
  if (c.orbitCue && ((f.world === 'roche_slingshot' && !c.joined) ||
      (c.joined && orbitalPrediction(c)))) return c.orbitCue;
  // A practice pair can reach space from either side of the circuit.
  // Off the north/south axis there is no destination yet. Show how to
  // acquire a course before falling back to the local formation lesson.
  if (c.mode === 'practice' && c.joined && c.pairReady && c.orbitCue && hasContact(c)) return c.orbitCue;
  // Journey already selects the maneuver-specific call until its milestone.
  // In reverse, Calypso is a follow leg with no pending lead exchange.
  if (!f.destination && hasContact(c)) {
    // Brief replies are timed by the pilot, then the route returns. Long
    // cooling intervals can coexist with navigation on the signed work line.
    const cue = c.pilotCue;
    if (cue.startsWith('ROCK · ') || cue.startsWith('HOT · ') || cue.startsWith('SLOW · ') || cue.startsWith('RETRY · ') ||
        cue === 'CHORUS · WATCH ME ROCK' || cue === 'CHORUS · I FEEL IT' ||
        cue.startsWith('TRUST · ') || cue.startsWith('FOLLOW · ') ||
        (f.world === 'grand_harmonic' && !c.sharedLift && cue.startsWith('DUST · '))) return cue;
  }
  // Journey owns the required course and never invites an out-of-order
  // crossing. Practice can go either way, but still needs a viable pair.
  if (c.mode !== 'practice' && c.objective) {
    // The final line is also a full VHF transmission. The radio presents
    // its text separately in Pure Flow, so keep the result readable here.
    if (isTransmission(c, c.objective)) return c.objective.split(' · ')[0];
    return c.objective;
  }
  if (f.destination) {
    if (c.joined && (c.pairReady === false || c.orbitCue.includes('REGROUP'))) {
      if (!hasContact(c)) return 'CHORUS · NO TRACK';
      return c.orbitCue === 'PILOT RECOVERY' ? c.orbitCue : 'EASE OFF · REGROUP';
    }
    return c.joined && c.pairReady && c.orbitCue ? c.orbitCue : '';
  }
  const local = f.world === 'calibration' ? c.energyCue : f.world === 'twin_mirrors' ? c.oceanCue
    : f.world === 'roche_slingshot' ? c.orbitCue : c.pilotCue;
  if (local || c.objective) return local || c.objective;
  if (!hasContact(c)) return '';
  if (c.ahead >= 0) return c.closing > 6 ? 'EASE POWER · MATCH' : 'MATCH VELOCITY';
  if (c.above < -6) return 'EASE DOWN · REGROUP';
  if (c.above > 6) return 'EASE UP · REGROUP';
  if (c.range > 55) return 'EASE POWER · REGROUP';
  if (Math.abs(c.right) < 5) return c.right < 0 ? 'OFFSET RIGHT' : 'OFFSET LEFT';
  if (Math.abs(c.right) > 13) return c.right < 0 ? 'EASE LEFT' : 'EASE RIGHT';
  return 'STEADY · WATCH WAKE';
}

/** Full-size readout on the load scope. The closure needle alone cannot identify
 * a crossing flyby, so always pair it with the norm of the relative velocity. */
export function drawFormation(
  ctx: CanvasRenderingContext2D, c: Readonly<ChorusFlight>, orbit: boolean, compact = false,
): void {
  const r = formationReadings(c);
  ctx.save();
  const word = (s: string, x: number, y: number, width: number, color: string, size = 38) => {
    ctx.font = 'bold ' + size + 'px monospace';
    ctx.fillStyle = color;
    ctx.fillText(s, x, y, width);
  };
  const arc = r.arc + ' ' + r.range;
  const side = r.side + ' ' + r.vertical;
  if (compact) {
    ctx.fillStyle = '#03131b';
    ctx.fillRect(304, 22, 200, 246);
    ctx.textAlign = 'center';
    const limit = !orbit || c.joined ? 'm/s' : holdingStation(c) ? '≤3 m/s' : elapsedMatch(c) + ' s';
    [arc, side, r.closure, r.speed, limit].forEach((s, i) =>
      word(s, 404, 66 + 46 * i, 190, i === 0 || i === 4 ? gold : i % 2 ? cyan : white, 41));
  } else {
    ctx.fillStyle = '#03131b';
    ctx.fillRect(8, 64, 496, 81);
    ctx.textAlign = 'left';
    word(arc, 16, 100, 223, gold);
    word(side, 260, 100, 238, cyan);
    word(r.closure, 16, 144, 214, white);
    word(r.speed, 246, 144, 156, white);
    word('m/s', 416, 144, 81, cyan, 32);
    // Leave the right half of this row for the uninterrupted load trace.
    ctx.fillStyle = '#235161';
    ctx.fillRect(16, 161, 216, 6);
    ctx.fillStyle = white;
    ctx.fillRect(122, 153, 4, 22);
    const scale = Math.max(24, c.range * 0.55);
    ctx.fillStyle = contactColor(c);
    ctx.fillRect(117 + 98 * clamp(c.right / scale, -1, 1), 153, 14, 22);
  }
  ctx.restore();
}

export function formationStatus(c: Readonly<ChorusFlight>, orbit: boolean, world = c.start): string {
  if (orbit && !c.joined) return 'MATCH ' + elapsedMatch(c) + ' / 5s';
  // The reply only opens the lane. Track the pass in the same frame as
  // the mirror and count completed tenths of the final steady second.
  const wing = c.wingmate;
  if (world === 'velvet_shear' && wing.requested && !c.exchanged) {
    if (!wing.passing) return 'PASS · REPLYING';
    if (wing.stable > 0) return 'STEADY ' + (Math.floor(wing.stable / 12) / 10).toFixed(1) + ' / 1s';
    if (wing.crossed) return c.ahead > 0 ? 'PASS · AHEAD' : 'PASS · ASTERN';
    return wing.side > 0 ? 'PASS · RIGHT' : 'PASS · LEFT';
  }
  if (c.leading && (c.mode !== 'reverse' || world !== 'grand_harmonic')) return 'CHORUS · LEAD';
  // Keep the lamp neutral through noise around zero, but preserve signed
  // tenths as the pilot feels out the edge of the vortex.
  const power = Math.abs(c.wakePower) < 0.05 ? 0 : Math.abs(c.wakePower) < 3
    ? Number(c.wakePower.toFixed(1)) : Math.round(c.wakePower);
  const status = c.leading ? 'TRAIL · ' : c.pilotCue === 'CHORUS · COOLING' ? 'COOLING · ' : '';
  return status + 'WAKE ' + (power > 0 ? '+' : '') + power + ' W/kg';
}

export function wakeColor(power: number): string {
  return power < -1 ? '#ff9054' : power > 2 ? '#65ff96' : power > 1.1 ? cyan : gold;
}

export function contactColor(c: Readonly<ChorusFlight>): string {
  return greenWake(c) ? '#65ff96' : c.wakePower > 2 ? cyan : wakeColor(c.wakePower);
}

/** On Sahara the green lamp confirms a sustained, credited exchange.
 * A transient gust or a lost station can still deliver real work in cyan. */
export function wingLamp(c: Readonly<ChorusFlight> | undefined, side: -1 | 1): number {
  if (!hasContact(c) || c.ahead >= 0 || side * c.right < -0.5) return 0x102127;
  return c.wakePower < -1 ? 0xff6300 : greenWake(c) ? 0x45ff80 : c.wakePower > 1.1 ? 0x34edff : 0xbbc3ee;
}
