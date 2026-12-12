import { computeCalibratedAirspeedMs } from './avionics';
import { DUST_COLUMN, dustColumnAt } from './worldSurvey';
import type { ChorusFlight } from './chorus';
import { createEmptyRawKeys } from './controlLaw';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { bodyAxes, clamp, vDot, vec3, vNorm, vSub, type Vec3 } from './math';
import { sweepRims } from './rimContact';
import type { AircraftState, RawKeyState } from './types';

/** A quiet run-in to the moving dust column. The central shear produces a
 * 117 m/s relative airspeed approach, beyond Velvet's reduced continuous power. */
export function saharaApproach(player: CraftSpawnConfig): void {
  player.pos = vec3(340, 220, 2220);
  player.vel = vec3(0, 0, -74);
}

/** Enough room to trade places before reaching the first escarpment. */
export function calypsoApproach(player: CraftSpawnConfig): void {
  player.pos = vec3(0, 420, 2490);
  player.vel = vec3(0, 0, -67);
}

export class Wingmate {
  side = 1;
  ticks = 0;
  work = 0;
  strain = 0;
  resting = false;
  breakaway = 0;
  salute = 0;
  firstLeft = true;
  gratitude = 0;
  closer = 0;
  world?: string;
  roll = new Rock();
  reply = new Rock();
  replying = false;
  acknowledged = false;
  requested = false;
  // An accepted signal authorizes a pass. The established lead changes
  // only after physical crossing, speed correction and a stable hold.
  passing = false;
  leveling = false;
  passRise = 0;
  wasLeading = false;
  stable = 0;
  // Trust is earned once per joint achievement. A trusted pilot accepts
  // a closer echelon after the hazard has passed.
  get rapport(): number { return Number(this.liftShared) + Number(this.traded) + Number(this.saluted); }
  get offset(): number { return 18 - 1.5 * this.rapport; }
  liftShared = false;
  traded = false;
  saluted = false;
  answerTick = -1;
  lastTick = -1;
  atmosphereTick = -1;
  shift?: SideStep;
  carry?: Carry;
  retry?: { reason: string; tick: number; centered: boolean };
  delivered = false;
  correction?: { initial: number; peak: number; speed: number; applied: number; age: number };
  lastLever = 0;
  crossed = false;
  matched = false;
  steering = 0;
  gust = 0;
  moon = 0;
  under = false;
  highApproach = false;
  lowLine = false;
  column?: string;
  decision = 0;
  sidestep = 0;
  clearance = Infinity;
  regroup = false;
}

/** A keyboard sequence is a request only when the aircraft itself rocks.
 * Reject three one-tick direction changes and a steady bank. */
class Rock {
  private left = 0;
  private right = 0;
  private bankLow = 0;
  private bankHigh = 0;
  private window = 0;
  private pulse = 0;
  private first = 0;
  private firstStroke = false;
  private secondStroke = false;
  private firstTicks = 0;
  private middleTicks = 0;
  private advice = '';
  private remaining = 0;

  get cue(): string { return this.remaining > 0 ? this.advice : ''; }

  retry(reason = 'LEVEL & RETRY'): void {
    this.advice = 'ROCK · ' + reason;
    this.remaining = 360;
  }

  sample(a: AircraftState, replying = false): boolean {
    if (this.remaining) this.remaining--;
    const { _saluteSeq: stage, wingRockSalutePulse } = a.controls;
    if (!replying && ((stage === 0 && !wingRockSalutePulse && !this.pulse) ||
        (stage === 1 && this.pulse))) this.window = 0;
    if (!this.window && (replying || stage === 1)) {
      this.window = 230;
      this.left = this.right = this.pulse = 0;
      this.first = a.controls._lastRollDir;
      this.firstStroke = this.secondStroke = false;
      this.firstTicks = this.middleTicks = 0;
      this.bankLow = this.bankHigh = bodyAxes(a.quat).right.y;
    }
    if (!this.window) return false;
    this.window--;
    // SAS levels a released bank. Count only a driven reversal, then a
    // real third stroke after the keyboard detector pulses, with both
    // wings passing the horizon. Velvet commands a known three-part reply.
    const stroke = this.first * a.controls.roll;
    if (!this.pulse) {
      if (stage === 1) this.firstTicks++;
      if (stage === 2) this.middleTicks++;
      if (stage === 1 && stroke > 0.25) this.firstStroke = true;
      if (stage === 2 && this.firstStroke && stroke < -0.25) this.secondStroke = true;
    }
    // Keep sampling the real arc through the stick lag after the third
    // press. Cadence diagnoses a missed rock, never awards a good one.
    if (wingRockSalutePulse) {
      this.pulse = 60;
      this.window = Math.max(this.window, this.pulse);
    }
    const bank = bodyAxes(a.quat).right.y;
    this.bankLow = Math.min(this.bankLow, bank);
    this.bankHigh = Math.max(this.bankHigh, bank);
    this.left = Math.min(this.left, a.omega.z);
    this.right = Math.max(this.right, a.omega.z);
    if ((replying || (this.pulse > 0 && this.secondStroke && stroke > 0.25)) &&
        this.left < -0.2 && this.right > 0.2 && this.bankLow < -0.035 && this.bankHigh > 0.035 &&
        this.bankHigh - this.bankLow > 0.1) {
      this.window = this.pulse = this.remaining = 0;
      return true;
    }
    if (this.pulse > 0 && --this.pulse === 0 && !replying) {
      this.retry(this.middleTicks < 1.5 * this.firstTicks ? 'HOLD MIDDLE 2×' : 'DEEPER 1-2-1');
    }
    return false;
  }
}

/** A fixed reference for one deliberate lateral correction. A bank or
 * turn cannot "move" the follower simply by rotating the instrument frame. */
class SideStep {
  readonly side;
  readonly origin;
  readonly relative;
  readonly sign;
  private widest = 0;
  age = 0;
  pressed = 0;
  released = 0;

  constructor(p: AircraftState, w: AircraftState, input: number) {
    this.side = vNorm(vec3(-p.vel.z, 0, p.vel.x));
    this.origin = vDot(this.side, p.pos);
    this.relative = vDot(this.side, vSub(w.pos, p.pos));
    this.sign = Math.sign(input);
  }

  track(p: AircraftState, w: AircraftState, input: number, followingTurn = false) {
    this.age++;
    this.released = Math.abs(input) < 0.1 ? this.released + 1 : 0;
    if (input * this.sign > 0.1) this.pressed++;
    const lateral = vDot(this.side, vSub(w.pos, p.pos));
    const own = vDot(this.side, p.pos) - this.origin;
    // When trailing through a turn Velvet is moving the wake away
    // from us. Measure reversal of the opening gap from its widest
    // point, still projected in the frame fixed at the start.
    this.widest = Math.max(this.widest, lateral * this.sign);
    const closed = followingTurn ? this.widest - lateral * this.sign : (this.relative - lateral) * this.sign;
    // A deliberate shift, followed by a controlled release. Close from a
    // wide echelon or move out from the centre of the sinking wake.
    return this.pressed >= 10 && Math.abs(input) < 0.1 && own * this.sign >= p.wingspan * 0.45 &&
      closed >= p.wingspan * (followingTurn ? 0.08 : 0.32) && Math.abs(lateral) >= 5 && Math.abs(lateral) < 17;
  }
}

/** After the first salute the two tracks drift apart. Recover the
 * supporting flank with a fresh, measured sidestep. The second interval
 * spends no work or time from the first, even if the wake never cuts out. */
class Carry {
  private nearest = Infinity;
  private armed = false;
  private age = 0;
  private centered = false;
  private shift?: SideStep;
  private locked = false;
  ticks = 0;
  work = 0;
  earned = false;
  call = '';

  sample(c: ChorusFlight, p: AircraftState, w: AircraftState, safe: boolean, credit: number) {
    if (this.earned) {
      if (this.call && ++this.age > 300) this.call = '';
      return;
    }
    const m = c.wingmate;
    const width = Math.abs(c.right);
    const roll = p.controls.roll;
    const centered = Math.abs(roll) < 0.1;
    const side = Math.sign(c.right);
    const span = p.wingspan;
    this.call = '';
    if (credit > 0) this.nearest = Math.min(this.nearest, width);
    if (!safe || m.replying || Math.max(p.pos.y, w.pos.y) > 500) {
      this.release();
      this.armed = this.centered = false;
      return;
    }
    if (!this.armed && !m.gratitude && !m.closer && width >= (c.leading ? 10.5 : 13) && width - this.nearest >= 2.5) {
      this.armed = true;
    }
    if (!this.armed) return;
    if (centered) this.centered = true;
    if (this.shift && (this.shift.age >= 840 || this.shift.sign !== side ||
        (!this.locked && this.shift.released >= 16 && (!centered || this.shift.pressed < 10)))) this.release();
    if (!this.shift && this.centered && side * roll > 0.1 && width >= span) {
      this.shift = new SideStep(p, w, roll);
      this.centered = false;
    }
    const duration = c.leading ? 0.25 : p.tier !== 'sol_drifter' ? 0.2 : 0.3;
    if (!this.shift) {
      if (width >= span) this.call = `CARRY · ${side > 0 ? 'D' : 'A'} ${duration}s RELEASE`;
      return;
    }
    if (this.shift.track(p, w, roll, c.leading)) this.locked = true;
    if (!this.locked || credit <= 0) {
      this.ticks = this.work = 0;
      this.call = centered ? 'CARRY · HOLD LEVEL' :
        this.shift.pressed < duration * 120 ? `CARRY · ${side > 0 ? 'D' : 'A'} ${duration}s` : 'CARRY · RELEASE';
      return;
    }
    this.work += credit;
    this.ticks++;
    if (this.ticks < 300) {
      this.call = `CARRY · ${(Math.floor(this.ticks / 12) / 10).toFixed(1)}/2.5s`;
    } else if (this.work < 2 * SHARE_WORK) {
      this.call = `CARRY · ${(Math.floor(this.work * 10) / 10).toFixed(1)}/4.9 J/kg`;
    } else {
      this.earned = true;
      this.call = 'CHORUS · LIFT HELD';
      // A full salute here would cut through the core. A short nod
      // outboard acknowledges the pilot and protects the fresh line.
      if (c.mode === 'practice') {
        m.firstLeft = m.side < 0;
        m.salute = 24;
      }
    }
  }

  private release() {
    this.shift = undefined;
    this.locked = false;
    this.ticks = this.work = 0;
  }
}

/** Dropped steps and handoffs invalidate pending evidence but never repair a
 * drive, erase rapport, or cancel previously completed milestones. */
export function resetVelvet(c: ChorusFlight): void {
  const m = c.wingmate;
  m.roll = new Rock();
  m.reply = new Rock();
  if (m.requested && !c.exchanged) c.leading = m.wasLeading;
  m.leveling = m.passing = m.requested = m.replying = m.acknowledged = m.crossed = m.matched = false;
  m.retry = m.shift = m.correction = undefined;
  if (!m.carry?.earned) m.carry = undefined;
  m.resting = m.highApproach = false;
  m.moon = m.gust = m.passRise = 0;
  m.lowLine = false;
  m.column = undefined;
  m.delivered = false;
  m.salute = m.ticks = m.work = m.gratitude = m.closer = m.stable = c.wakePower = 0;
  m.answerTick = -1;
  c.answered = false;
}

/** Involuntary separation is never a successful power correction. */
export function velvetImpact(c: ChorusFlight): void {
  resetVelvet(c);
  c.wingmate.breakaway = 180;
}

/** Forecast the terrain under the velocity vector. Use a corridor on each
 * side to choose a detour rather than following a leader into a ridge. */
function lookout(sim: FluidSimEngine, m: Wingmate, w: AircraftState, p: AircraftState) {
  const { vel, pos } = w;
  const side = vNorm(vec3(-vel.z, 0, vel.x));
  const clear = (seconds: number, across = 0) => sim.terrain.clearanceAt(
    pos.x + vel.x * seconds + side.x * across,
    pos.y + Math.min(0, vel.y) * seconds,
    pos.z + vel.z * seconds + side.z * across,
  );
  // Forecast the closing arc against the moving moon. The extra radius
  // covers gravitational curvature between here and closest approach.
  m.moon = Math.max(0, m.moon - 6);
  for (const b of sim.gravity.bodies) {
    for (const craft of [p, w]) {
      const r = vSub(craft.pos, b.pos);
      const v = vSub(craft.vel, b.vel);
      const t = clamp(-vDot(r, v) / Math.max(vDot(v, v), 1), 0, 3);
      const a = 0.5 * t * t * b.orbitSpeed ** 2;
      const miss = vec3(r.x + v.x * t + a * (b.pos.x - b.orbitCenter.x),
        r.y + v.y * t + a * (b.pos.y - b.orbitCenter.y),
        r.z + v.z * t + a * (b.pos.z - b.orbitCenter.z));
      if (vDot(miss, miss) > (b.radius + 50) ** 2 || t <= 0) continue;
      if (!m.moon) {
        m.under = r.y < 0;
        m.sidestep = Math.sign(vDot(miss, side) || 1);
      }
      m.moon = 144;
    }
  }
  // Look ahead through the lee rotor before the stick catches up. A
  // strong rising front just beyond the sink can otherwise hit at high alpha.
  m.gust = 0;
  if ((w.flowSample.leeSink ?? 0) > 2 && (w.aero.agl ?? 0) > 55) {
    for (const dt of [0.11, 0.21, 0.31]) {
      const ahead = vec3(pos.x + vel.x * dt, pos.y + vel.y * dt, pos.z + vel.z * dt);
      const flow = sim.flowField.sample(ahead, sim.simTime, w.id, sim.terrain);
      if ((flow.ridgeLift ?? 0) > 5) {
        m.gust = Math.max(m.gust, flow.velocity.y - w.flowSample.velocity.y);
      }
    }
  }
  m.clearance = Math.min(clear(1), clear(2), clear(3));
  m.steering = 0;
  if (m.clearance < 55) {
    const left = Math.min(clear(2, -25), clear(3, -52));
    const right = Math.min(clear(2, 25), clear(3, 52));
    if (Math.max(left, right) > m.clearance + 8) m.steering = clamp((right - left) / 70, -1, 1);
  }
}

/** Compare integrated lift along a feasible track through each thermal, including the
 * weaker shoulder on either side. A closer core can mean less total support. */
function chooseColumn(sim: FluidSimEngine, w: AircraftState, along: Vec3, across: Vec3,
  lateral: number, prior?: string): string {
  const speed = Math.max(35, vDot(w.vel, along));
  // Allow a little leeway during the bank. The rudder holds most of
  // the crosswind, so use only a tenth of the uncorrected drift.
  const drift = vDot(w.vel, across) + 0.1 * vDot(w.flowSample.velocity, across);
  const weather = sim.flowField.weatherDirective;
  let best = 0, course = '';
  for (const column of sim.flowField.thermals) {
    const moving = column.id === DUST_COLUMN;
    const offset = vec3(column.x - w.pos.x, 0, column.z - w.pos.z);
    const arrival = vDot(offset, along) / speed;
    if (arrival < 0 || arrival > 11) continue;
    const aim = moving ? dustColumnAt(sim.simTime + arrival) : column;
    const eta = vDot(vec3(aim.x - w.pos.x, 0, aim.z - w.pos.z), along) / speed;
    if (eta <= 0) continue;
    const cross = (aim.x - w.pos.x) * across.x + (aim.z - w.pos.z) * across.z;
    // A gentle 1 m/s² sideways acceleration, limited by the follower.
    const reach = Math.min(24, 0.5 * eta * eta);
    const shift = clamp(cross - drift * eta, -reach, reach);
    const span = column.radius / speed;
    let support = 0;
    for (let j = -2; j <= 2; j++) {
      const dt = eta + j * span * 0.7;
      if (dt <= 0) continue;
      const mark = moving ? dustColumnAt(sim.simTime + dt) : column;
      const x = w.pos.x + along.x * speed * dt + across.x * (drift * dt + shift);
      const z = w.pos.z + along.z * speed * dt + across.z * (drift * dt + shift);
      const height = (w.pos.y + w.vel.y * dt - column.baseY) / (column.topY - column.baseY);
      const radial = Math.exp(-((x - mark.x) ** 2 + (z - mark.z) ** 2) / column.radius ** 2);
      if (height <= 0 || height >= 1 || radial < 0.05) continue;
      const bloom = weather.kind === 'thermal_bloom' && sim.simTime + dt < weather.expiresAt
        ? 1 + 0.65 * weather.intensity : 1;
      support += column.peakUpdraft * Math.sin(Math.PI * height) * radial * bloom * span * 0.7;
    }
    const separation = Math.abs(lateral + shift + drift * eta);
    // Favor close passes and require a clear advantage before asking
    // the follower to reverse their bank for a different column.
    const score = support * clamp((75 - separation) / 40, 0, 1) * (prior === column.id ? 1.2 : 1);
    if (score > best) {
      best = score;
      course = column.id;
    }
  }
  return course;
}

/** The damaged saucer has a partial drive. No boost. Climb with the remaining rim jets.
 * Commands pass through the same lever spool, stick lag and SAS as the player. */
export function velvetInputs(sim: FluidSimEngine, c: ChorusFlight, p: AircraftState, w: AircraftState): RawKeyState {
  const k = createEmptyRawKeys();
  k.throttleMode = 'persistent';
  if (w.decohered || (p.flight?.world === 'roche_slingshot' && !c.joined)) return k;
  const m = c.wingmate;
  const { forward, right, up } = bodyAxes(w.quat);
  const bank = Math.atan2(-right.y, up.y);
  const h = vNorm(vec3(p.vel.x, 0, p.vel.z));
  const starboard = vec3(-h.z, 0, h.x);
  const gap = vSub(w.pos, p.pos);
  const lateral = vDot(gap, starboard);
  const station = vDot(h, gap);
  const rel = vSub(p.vel, w.vel);
  // A new join has no established flank. Escape outboard even if the
  // wing arrives inside a vortex. Once settled, keep the nine-metre
  // deadband so a moment of sideslip cannot reverse the whole formation.
  if (m.atmosphereTick < 0) m.side = Math.sign(lateral) || 1;
  else if (lateral * m.side < -9) m.side *= -1;
  m.atmosphereTick = sim.tickCount + 1;
  if (sim.tickCount % 6 === 0) lookout(sim, m, w, p);
  if (Number.isFinite(c.range)) {
    if (c.range > 110) m.regroup = true;
    if (c.range < 65 && c.relativeSpeed < 12) m.regroup = false;
  }
  // Forecast the formation safety radius, before the physical rims
  // reach one another. An interrupted correction cannot buy the lead.
  const intrusion = c.range < 16 || sweepRims(p, w, 0.85, 16);
  const hazard = m.clearance < 38 || w.flowSample.wakeCoreHazard > 0.08 || Math.abs(w.aero.gLoad) > 4 ||
    w.aero.glocActive || w.aero.isStalled || w.aero.terrainProximityWarn || intrusion;
  if (hazard) m.breakaway = 180;
  else if (m.breakaway) m.breakaway--;
  const avoid = m.breakaway > 0;
  // Hold a wide echelon. The lead must close the last few metres to share lift.
  const slot = avoid ? 32 : m.requested && !c.exchanged ? 24 :
    m.regroup ? 16 : m.offset;
  const ownSide = vec3(-forward.z, 0, forward.x);
  const drift = vDot(rel, starboard);
  let lateralError = clamp((slot * m.side - lateral) * (m.regroup ? 0.36 : 0.21), -26, 26)
    + drift * (m.regroup ? 0.86 : 0.58) + m.steering * 12;
  // Anticipate the lateral drift on an overtaking line. Widen while
  // there is still time to bank. The emergency break stays independent.
  if (m.passing && !m.crossed && !avoid) {
    const crossing = -vDot(rel, h) * (m.wasLeading ? -1 : 1);
    const horizon = Math.min(2.5, Math.abs(station) / Math.max(1, crossing));
    const clearance = (lateral - drift * horizon) * m.side;
    lateralError += m.side * clamp((17 - clearance) * 1.6, 0, 10);
  }
  // A leading Velvet selects a thermal or the mist bridge while the pair
  // is in touch. Break off a steep intercept when the mark goes abeam.
  const fix = sim.survey?.target;
  const takingPoint = m.passing ? !m.wasLeading : c.leading;
  const nearPlume = fix && takingPoint && c.range < 92 && !avoid && w.pos.y < 500;
  const route = nearPlume && p.flight?.world === 'velvet_shear'
    ? vNorm(vec3(fix.x - w.pos.x, 0, fix.z - w.pos.z)) : undefined;
  let sink = 0;
  let enteringColumn = false;
  m.highApproach = false;
  if (nearPlume && p.flight?.world === 'grand_harmonic') {
    // Predict the dust column at the closest approach. Reaching its hot
    // centre near mid-height gives more lift than flying over the cap.
    const along = vDot(vSub(fix, w.pos), h);
    const eta = along / Math.max(35, vDot(w.vel, h));
    // An early descent avoids the 270 m shear and the moon beyond it.
    // Leave time for a normal stick push without chasing a missed mark.
    m.highApproach = eta > (m.lowLine ? 0 : 3) && eta < 11 && p.pos.y > 230 &&
      p.vel.y > -7 && (p.aero.agl ?? 0) > 120;
    if (eta > 0 && eta < 9) {
      const lead = dustColumnAt(sim.simTime + eta);
      enteringColumn = true;
      if (m.column === undefined || (eta > 3 && sim.tickCount - m.decision >= 120)) {
        m.column = chooseColumn(sim, w, h, starboard, lateral, m.column);
        m.decision = sim.tickCount;
      }
      const source = sim.flowField.thermals.find(t => t.id === m.column);
      if (source) {
        const aim = source.id === DUST_COLUMN ? lead : vec3(source.x, lead.y, source.z);
        const intercept = vDot(vSub(aim, w.pos), starboard) / Math.max(2, eta);
        lateralError += clamp(intercept - vDot(w.vel, starboard), -12, 12) * 0.75;
      }
      // If a low arrival starts to balloon, halve the vertical offset
      // to keep the pair together through the rising column.
      const interceptHeight = clamp((p.pos.y - lead.y) / 2, 0, 28);
      sink = interceptHeight * (m.lowLine ? 0.5 : 1) * clamp((86 - c.range) / 23, 0, 1);
    }
  }
  if (!enteringColumn) m.column = undefined;
  if (m.moon) lateralError += m.sidestep * 9;
  const turnError = route && vDot(route, forward) > 0.45 ?
    vDot(h, ownSide) + clamp(vDot(route, ownSide), -0.4, 0.4) : vDot(h, ownSide);
  const needTurn = vDot(h, forward) < 0;
  const turn = needTurn ? Math.sign(turnError || 1) : turnError;
  let targetBank = clamp(lateralError * 0.034 + turn * 0.28, -0.7, 0.7);
  const high = w.pos.y > 1100;
  // At high pitch the push-over reverses the lateral lift component.
  // Roll into negative lift to keep the turn on the clear side of the moon.
  if (m.moon && m.under && forward.y > 0.5) targetBank = -m.sidestep * 0.45;
  if (high) targetBank = 0;
  const slide = clamp(lateralError * 0.075 + turn * 0.35 + w.omega.y * 0.5, -1, 1);
  k.yawLeft = slide < -0.17;
  k.yawRight = slide > 0.17;
  const roll = targetBank - bank + w.omega.z * 0.39;
  k.rollLeft = roll < -0.035;
  k.rollRight = roll > 0.035;

  // Recover early enough to clear the terrain under the current trajectory.
  const floor = Math.min(m.clearance, w.aero.agl ?? Infinity);
  const escape = clamp((55 - floor) * 0.52, -65, 38);
  // On a climbing pass the same world altitude puts the new lead below
  // the player's flight path. Follow the slope through the crossing,
  // easing back into the level slot at no more than 9 m/s.
  const rise = m.passing && m.crossed && !avoid
    ? clamp(p.vel.y * station / Math.max(40, vDot(p.vel, h)), -15, 15) : 0;
  m.passRise += clamp(rise - m.passRise, -9 / 120, 9 / 120);
  const climb = Math.max(escape, clamp(p.vel.y - (gap.y - m.passRise + sink) * 0.6, -55, 59));
  const pitch = high ? bodyAxes(p.quat).forward.y - forward.y - w.omega.x * 0.4 :
    (climb - w.vel.y - m.gust) / Math.max(40, w.aero.airspeed) - w.omega.x * 0.33 -
    (w.aero.alpha - 0.035) * 0.72;
  const nearVertical = m.lowLine && forward.y > 0.85 && w.aero.airspeed < 60;
  k.pitchUp = pitch > 0.016 && !nearVertical;
  k.pitchDown = pitch < -0.016 || nearVertical;
  const closing = vDot(rel, h);
  // In rising air, take up the longitudinal slack before a crosswind
  // or a climb breaks the pair apart. The follower still flies the line.
  if (m.world !== 'grand_harmonic' || !c.leading || p.pos.y > 450 || m.moon || m.regroup) {
    m.lowLine = false;
  } else if (!m.lowLine && c.range < 60 && Math.max(p.pos.y, w.pos.y) <= dustColumnAt(sim.simTime).y) {
    m.lowLine = true;
  }
  // Give back six metres of lead before the follower pitches up. Retain
  // enough turbine speed to follow them out of the plume without a surge.
  const stationRange = enteringColumn ? 34 : 40;
  const wait = m.lowLine && !avoid && w.pos.y < 500 && Number.isFinite(c.range)
    ? clamp((c.range - stationRange) * 1.3, 0, 25) : 0;
  // After crossing, ease toward a shorter lead while the follower
  // matches speed. Open the full mist approach only once settled.
  const lead = m.passing && m.crossed ? 34 : 40;
  const speedError = closing + clamp(((takingPoint ? lead - wait : -32) - station) * 0.35, -20, 20);
  const feed = high ? 0.5 : 0.24 + w.aero.airspeed * 0.005;
  const lever = w.controls.throttleLever ?? w.controls.throttle;
  // Existing Space overblow reattaches the rim jets on a coordinated
  // climb. It spends real thrust, visible in the same energy receipt.
  const climbing = (climb > 6 && p.controls.throttle > 0.32) || p.pos.y > 760;
  k.signature = climbing && speedError > 0;
  // Rest the turbine under sustained upwash. Velvet trades a little
  // airspeed for a cooler rotor, preserving full-power climb margin.
  const recoveryWindow = !takingPoint && c.range < 60 && c.ahead < -20 &&
    !avoid && !climbing && Math.abs(climb) < 4 && w.aero.airspeed > 65 &&
    c.wakePower > 1.3 && (w.flowSample.foreignWake?.y ?? 0) > 0.16;
  m.resting = recoveryWindow && station > -39 && closing < 3.5;
  const max = m.resting ? 0.55 : 0.82 - m.strain * 0.24;
  const floorPower = m.lowLine && enteringColumn && p.vel.y > 12 ? 0.42 : wait > 10 ? 0 : 0.15;
  const demand = clamp(feed + speedError * 0.095 + climb * 0.025, high ? 0.5 : floorPower, max);
  k.throttleUp = lever < demand - 0.008;
  k.throttleDown = lever > demand + 0.008;
  if (avoid) m.salute = 0;
  if (m.salute > 0) {
    // A measured nod during an exchange. Celebrate a shared line with
    // a slower, wider arc that starts back toward the horizon.
    // The extra eight ticks overcome the bank already held in the slot.
    const reverseAt = m.replying ? 90 : 98;
    k.rollLeft = (m.salute > reverseAt || m.salute <= 30) === m.firstLeft;
    k.rollRight = !k.rollLeft;
    m.salute--;
  }
  return k;
}

// The formation controller flies true airspeed in m/s. Call the position
// on the player's IAS dial in knots, including local density and compression.
function indicatedTarget(p: AircraftState, speed: number): string {
  if ((p.aero.pitotIcingFactor ?? 0) > 0.25) return 'DEICE PITOT';
  const pressure = 0.5 * p.flowSample.density * speed * speed;
  const mach = speed / (p.aero.speedOfSound ?? 340);
  const knots = Math.round(computeCalibratedAirspeedMs(pressure, mach) * 1.94384);
  return `IAS ${knots} KT`;
}

/** Losing a safe bank invalidates the maneuver even when upwash remains.
 * Never restart a dropped attempt on the tail of that same stick input. */
function trackShift(c: ChorusFlight, p: AircraftState, w: AircraftState, safe: boolean, tick: number) {
  const m = c.wingmate;
  const input = Math.abs(p.controls.roll) > Math.abs(p.controls.yaw) ? p.controls.roll : p.controls.yaw;
  const centered = Math.abs(input) < 0.1;
  if (!safe || (m.shift && m.shift.age >= 840)) {
    if (m.shift && m.shift.pressed >= 10) {
      const reason = Math.abs(c.above) >= 13 ?
        (Math.abs(bodyAxes(p.quat).right.y) > 0.35 ? 'LEVEL WINGS' : 'MATCH HEIGHT') :
        c.relativeSpeed >= 15 ? 'MATCH SPEED' : c.range >= 82 ? 'CLOSE GAP' :
        c.range < 16 ? 'BREAK WIDE' : safe ? 'LINE EXPIRED' : 'LEVEL OUT';
      m.retry = { reason, tick, centered };
    }
    m.shift = undefined;
    m.delivered = false;
  }
  if (centered && m.retry) m.retry.centered = true;
  if (!safe || (m.retry && !m.retry.centered)) return;
  // Once the stick rests, fly a new line from the *current* position.
  // A failed sidestep must not count strokes or block the opposite wing.
  if (m.shift && !m.delivered && m.shift.released >= 12 &&
      (Math.abs(input) > 0.1 || m.shift.relative * m.shift.sign < -13)) {
    m.shift = undefined;
  }
  if (!m.shift && Math.abs(input) > 0.1) m.shift = new SideStep(p, w, input);
  if (m.shift?.track(p, w, input)) {
    m.delivered = true;
    m.retry = undefined;
  }
}

function shiftCue(c: ChorusFlight, p: AircraftState, tick: number): string {
  const { retry, shift, delivered } = c.wingmate;
  const duration = p.tier === 'sol_drifter' && !c.leading ? 0.3 : 0.2;
  if (!delivered && shift && shift.pressed >= duration * 120 &&
      Math.max(Math.abs(p.controls.roll), Math.abs(p.controls.yaw)) > 0.1)
    return 'RELEASE · LEVEL WINGS';
  if (shift && shift.pressed >= 10 && shift.age < 360 && !c.wingmate.ticks &&
      Math.max(Math.abs(p.controls.roll), Math.abs(p.controls.yaw)) < 0.1)
    return 'CHORUS · HOLD LEVEL';
  if (!retry) return '';
  if (!retry.centered || tick - retry.tick < 156) return 'RETRY · ' + retry.reason;
  if (Math.abs(c.above) >= 13) return 'RETRY · MATCH HEIGHT';
  if (c.relativeSpeed >= 15) return 'RETRY · MATCH SPEED';
  if (c.range >= 82) return 'RETRY · CLOSE GAP';
  if (shift && shift.pressed >= 10) return 'RETRY · HOLD LEVEL';
  // Close toward a wide wing, or step out from the sinking core.
  const key = (c.right > 0) !== (Math.abs(c.right) < 8) ? 'D' : 'A';
  return `RETRY · ${key} ${duration}S RELEASE`;
}

const SHARE_TICKS = 144;
const SHARE_WORK = 2.45; // J/kg of positive work in the partner's upwash

/** Integrate a consecutive, controlled interval of positive energy exchange.
 * A close pass, a thermal or the unsigned arcade wake meter cannot award it. */
export function observeVelvet(c: ChorusFlight, p: AircraftState, w: AircraftState | undefined, tick: number): void {
  const m = c.wingmate;
  if (m.world !== p.flight?.world || m.lastTick !== tick - 1) {
    resetVelvet(c);
    m.world = p.flight?.world;
  }
  m.lastTick = tick;
  if (!w || w.decohered || p.decohered) {
    c.pilotCue = !w && !c.joined && (m.world === 'calibration' || m.world === 'twin_mirrors')
      ? '' : 'CHORUS · LOST CONTACT';
    if (m.shift || (m.carry && !m.carry.earned) || m.requested || m.replying || c.answered) resetVelvet(c);
    return;
  }
  // Orbital jets take the controls at 1100 m. A break that began
  // below the boundary still needs its full clear interval, but it
  // cannot wait for another atmospheric input to advance the clock.
  if (w.pos.y >= 1100 && m.atmosphereTick !== tick) {
    if (m.breakaway && c.range >= 16 && !sweepRims(p, w, 0.85, 16)) m.breakaway--;
    if (m.moon) m.moon--;
    m.clearance = Infinity;
    m.steering = 0;
  }
  // A hot day lowers the sustainable rpm before the damaged turbine
  // derates. High ram pressure improves cooling. No cooling is credited
  // directly for proximity, good positioning, or reaching a milestone.
  const hotAir = clamp(((w.aero.tempC ?? 20) - 39) / 3, 0, 1);
  const ram = clamp((w.aero.airspeed - 74) / 18, 0, 1);
  const sustainable = 0.71 - 0.125 * hotAir * (1 - ram);
  m.strain = clamp(m.strain + (w.controls.throttle - sustainable) / 360, 0, 1);
  const trust = m.rapport;
  const wingAhead = m.passing ? c.ahead > 0 : c.leading;
  const follower = wingAhead ? p : w;
  const leader = wingAhead ? w : p;
  const flow = follower.flowSample;
  const receipt = follower.aero.energyBudget;
  const work = receipt?.wakeWork ?? 0;
  c.wakePower += (work * 120 - c.wakePower) * 0.04;
  const safe = !w.aero.glocRecovering && !p.aero.glocRecovering &&
    !w.aero.glocActive && !p.aero.glocActive && !w.aero.isStalled && !p.aero.isStalled &&
    c.range >= 16 && c.range < 82 && c.relativeSpeed < 15 && Math.abs(c.above) < 13 &&
    !m.breakaway && Math.abs(p.aero.gLoad) < 4 && Math.abs(w.aero.gLoad) < 4;
  const seekingLift = m.world === 'grand_harmonic' && !c.sharedLift;
  if (seekingLift) trackShift(c, p, w, safe, tick);
  else if (!safe) {
    m.shift = undefined;
    m.delivered = false;
  }
  if (!safe && m.replying) {
    m.roll.retry();
    m.replying = m.acknowledged = false;
    if (m.requested && !m.passing) m.requested = false;
    m.salute = 0;
    m.reply = new Rock();
  }
  const rocked = m.roll.sample(p);
  if (rocked && !safe) m.roll.retry();
  if (rocked && safe && !m.salute && !m.replying) {
    m.replying = true;
    m.firstLeft = true;
    m.salute = 120;
    m.reply = new Rock();
    if (p.flight?.world === 'velvet_shear' && c.mode !== 'reverse' && !m.requested && !c.exchanged &&
        (c.leading ? c.ahead : -c.ahead) > 14) {
      m.wasLeading = c.leading;
      m.requested = true;
    }
  }
  if (m.replying && m.reply.sample(w, true)) m.acknowledged = true;
  if (m.replying && m.salute === 0) {
    m.replying = false;
    if (m.acknowledged) {
      c.answered = true;
      m.answerTick = tick;
      if (!m.requested) m.saluted = true;
      if (m.requested && !c.exchanged) m.passing = true;
      m.gratitude = c.mode === 'reverse' && m.world === 'velvet_shear' ? 120 : 240;
    }
    if (!m.passing && !c.exchanged) m.requested = false;
    m.acknowledged = false;
  }
  let levelCue = '';
  let powerCue = '';
  if (m.passing) {
    // The signal asks to trade places. Earn the exchange by arresting
    // the opening rate with a powered correction after the actual pass.
    // A long rudder input can roll a saucer onto its side. The scope
    // will then read an abeam wing as a height error. Recover the bank
    // first, leaving room for stick lag before calling for power.
    const axis = bodyAxes(p.quat);
    const bank = Math.atan2(-axis.right.y, axis.up.y);
    const uncoordinated = Math.abs(p.controls.yaw) > 0.2 || Math.abs(c.above) >= 8;
    if (Math.abs(bank) > 0.58 && uncoordinated) m.leveling = true;
    if (Math.abs(bank) < 0.3) m.leveling = false;
    if (m.leveling) levelCue = bank > 0 ? 'BANK · A TO LEVEL' : 'BANK · D TO LEVEL';
    // Looking sideways can put Velvet ahead on the glass while she is
    // still astern along our flight path. Require both crossings.
    const track = vNorm(p.vel);
    const along = vDot(track, vSub(w.pos, p.pos));
    const ahead = m.wasLeading ? Math.min(-along, -c.ahead) : Math.min(along, c.ahead);
    const slip = vDot(axis.right, track);
    if (!levelCue && slip * p.controls.yaw < -0.095) {
      levelCue = p.controls.yaw > 0 ? 'RELEASE E · HOLD LINE' : 'RELEASE Q · HOLD LINE';
    }
    if (c.range >= 82 || c.relativeSpeed >= 18) m.regroup = true;
    const lever = p.controls.throttleLever ?? p.controls.throttle;
    const direction = m.wasLeading ? -1 : 1;
    const advance = direction * (lever - m.lastLever);
    if (ahead <= 0) m.crossed = false;
    // Record the separation speed at the beginning of the correction,
    // never at the pass. Reversing the lever invalidates the entire hold.
    if (m.crossed && !m.breakaway && !m.regroup && advance > 0 && !m.correction && c.relativeSpeed > 2) {
      m.correction = { initial: m.lastLever, speed: c.relativeSpeed, applied: 0, peak: 0, age: 0 };
    }
    if (ahead > 0) m.crossed = true;
    m.lastLever = lever;
    const burn = m.correction;
    if (burn) {
      const excursion = (lever - burn.initial) * direction;
      burn.peak = Math.max(burn.peak, excursion);
      if ((p.controls.throttle - burn.initial) * direction > 0.045) burn.applied++;
      if (!m.crossed || m.breakaway || m.regroup || ++burn.age > 840 || burn.peak - excursion > 0.012 ||
          p.aero.glocActive || w.aero.glocActive || c.range > 95) {
        m.correction = undefined;
        m.matched = false;
      } else {
        // A lever movement is immediate. The turbine spools up first,
        // then the actual velocity difference must fall before the hold.
        const sufficient = excursion > 0.055;
        m.matched = sufficient && burn.applied >= 48 &&
          c.relativeSpeed <= burn.speed - Math.max(1, burn.speed * 0.18);
        if (!m.wasLeading) {
          // A second short tap can close a fast-opening gap sooner.
          // Avoid prompting when the jets are already catching up.
          const opening = !m.matched && burn.age >= 180 && c.ahead > 16 && c.closing < -4 &&
            vDot(axis.forward, vSub(w.vel, p.vel)) > 1 && c.relativeSpeed > 8.5 && excursion < 0.19 && lever < 0.45;
          // Don't flash a request for more power during a normal tap.
          // Wait for the drive to catch up to a tenth of a percent.
          // On a quick recovery the real hold can begin during that
          // final spool. Go straight to it instead of flashing WAIT.
          const spooling = burn.applied < 48 || lever - p.controls.throttle > 0.001;
          powerCue = !sufficient ? (advance > 0 ? 'CHORUS · TAP SHIFT' : 'SHIFT · MORE POWER') :
            opening ? 'SHIFT · TAP TO CLOSE' : advance > 0 ? 'RELEASE SHIFT · WAIT' :
            spooling ? 'THRUST · SPOOLING' : 'POWER SET · WAIT';
        }
      }
    }
    m.stable = m.matched && safe && !m.leveling && ahead > 16 && c.relativeSpeed < 8 ? m.stable + 1 : 0;
    if (m.stable >= 120) {
      m.traded = c.exchanged = true;
      c.leading = !m.wasLeading;
      m.passing = false;
    }
  }
  const supporting = safe && (c.leading ? c.ahead : -c.ahead) > 14 && flow.wakeOwnerId === leader.id &&
    flow.wakeCoreHazard < 0.05 && (flow.foreignWake?.y ?? 0) > 0.15 && work > 0 &&
    !receipt?.constraints && !receipt?.moonAssist && !receipt?.oberthAssist;
  if (m.world !== 'grand_harmonic' || !c.sharedLift) m.carry = undefined;
  else if (m.liftShared) {
    m.carry ??= new Carry();
    m.carry.sample(c, p, w, safe, supporting ? work : 0);
  }
  if ((m.delivered || m.carry?.ticks) && supporting) {
    m.ticks++;
    m.work += work;
    if (p.flight?.world === 'grand_harmonic' && m.ticks >= SHARE_TICKS && m.work > SHARE_WORK && !c.sharedLift) {
      c.sharedLift = true;
      m.liftShared = true;
      if (!m.replying) {
        m.firstLeft = bodyAxes(w.quat).right.y <= 0;
        m.salute = 136;
      }
      m.gratitude = 420;
    }
  } else {
    m.ticks = m.work = 0;
  }
  // Let the acknowledgment play before announcing a closer echelon.
  // No repeat on another salute, and an emergency always takes priority.
  if (m.rapport > trust) m.closer = 180;
  if (m.gratitude > 0) m.gratitude--;
  if (m.closer && m.gratitude <= 150) m.closer--;
  const trading = m.world === 'velvet_shear' && c.mode !== 'reverse' && !c.exchanged && !m.requested;
  const signalNeeded = trading || (m.world === 'calibration' && c.joined);
  const attempt = seekingLift && !c.sharedLift ? shiftCue(c, p, tick) : '';
  const offsetCall = m.closer && m.gratitude <= 150 && (!m.requested || c.exchanged);
  const newLead = offsetCall && c.exchanged && c.leading;
  // Keep measuring the damaged drive during handoff. Once either pilot
  // switches to jets, an atmospheric idle call can strand the other
  // below the transfer gate without cooling Velvet any faster.
  const passage = c.joined && c.orbitCue && Math.max(p.pos.y, w.pos.y) >= 1100;
  c.pilotCue = m.clearance < 38 ? 'CHORUS · RIDGE · CLIMB' :
    m.moon ? (m.under ? 'MOON · NOSE DOWN' : 'MOON · CLIMB') :
    m.breakaway ? 'CHORUS · BREAKING WIDE' :
    passage ? c.orbitCue :
    m.highApproach ? 'DUST · DESCEND TO 210M' :
    levelCue ? levelCue :
    m.regroup && m.passing && Math.abs(c.right) > Math.abs(c.ahead) ?
      (c.right > 0 ? 'CHORUS · TURN RIGHT' : 'CHORUS · TURN LEFT') :
    m.regroup ? (c.ahead > 0 ? 'CHORUS · CATCH ME' : `SLOW · ${indicatedTarget(p, 75)}`) :
    c.joined && !m.passing && !newLead && p.vel.y > 10 && p.pos.y < 1100 ? (p.controls.throttle > 0.64 ?
      'CHORUS · EASE TO 60%' : 'CHORUS · CLIMB 60%') :
    c.joined && c.orbitCue && p.pos.y >= 900 && !m.passing ? c.orbitCue :
    m.strain > 0.35 ? (p.aero.airspeed > 68 && (p.aero.agl ?? 0) > 120 &&
      p.controls.throttle > 0.05 && !c.leading ? 'HOT · 0 FOR IDLE' : `HOT · ${indicatedTarget(p, 65)}`) :
    m.salute ? 'CHORUS · WATCH ME ROCK' :
    signalNeeded && m.roll.cue ? m.roll.cue :
    attempt ? attempt :
    m.passing ? (
      m.stable ? 'CHORUS · HOLD FORM' :
      m.matched && Math.abs(c.above) >= 13 ? 'CHORUS · MATCH HEIGHT' : powerCue || (
        m.wasLeading ? 'CHORUS · TAKE LEAD' : !m.crossed ?
          (m.side > 0 ? 'I PASS R · HOLD POWER' : 'I PASS L · HOLD POWER') :
        c.relativeSpeed <= 2 ? 'CHORUS · LET ME OPEN' : 'CHORUS · TAP SHIFT')) :
    offsetCall ?
      (c.leading ? `FOLLOW · ${m.offset}M OFFSET` : `TRUST · ${m.offset}M OFFSET`) :
    m.gratitude ? (m.liftShared && m.world === 'grand_harmonic' ?
      'CHORUS · I FEEL IT' : 'CHORUS · ROCK RETURNED') :
    trading ? 'ROCK · A-D-A 1-2-1' :
    m.world === 'roche_slingshot' && !c.joined ? '' :
    m.world !== 'grand_harmonic' ? (c.leading ? 'CHORUS · FOLLOW ME' : 'CHORUS · ON YOUR WING') :
    // The scope already times the hold. Show the other independent
    // condition without rounding a near miss up to the target.
    m.ticks && !c.sharedLift && m.work <= SHARE_WORK ?
      `HOLD · ${(Math.floor(m.work * 100) / 100).toFixed(2)}/${SHARE_WORK} J/kg` :
    m.ticks && !c.sharedLift ? 'CHORUS · HOLD THE LINE' :
    c.wakePower < -1 ? 'CHORUS · OFFSET NOW' :
    m.carry?.call ? m.carry.call :
    m.resting && c.sharedLift ? 'CHORUS · COOLING' :
    c.sharedLift ? 'CHORUS · ON YOUR WING' :
    Math.abs(c.right) < 12 && !m.shift ? 'CHORUS · WIDEN OUT' :
    c.right > 11 ? 'CHORUS · EASE RIGHT' : c.right < -11 ? 'CHORUS · EASE LEFT' :
    'CHORUS · ONE SPAN';
}
