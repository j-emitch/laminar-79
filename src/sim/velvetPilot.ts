import type { ChorusFlight } from './chorus';
import { createEmptyRawKeys } from './controlLaw';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { bodyAxes, clamp, vDot, vec3, vNorm, vSub } from './math';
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
  breakaway = 0;
  salute = 0;
  gratitude = 0;
  world?: string;
  roll = new Rock();
  reply = new Rock();
  replying = false;
  acknowledged = false;
  requested = false;
  wasLeading = false;
  stable = 0;
  rapport = 0;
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

  sample(a: AircraftState): boolean {
    if (!this.window && a.controls._saluteSeq > 0) {
      this.window = 230;
      this.left = this.right = this.pulse = 0;
      this.bankLow = this.bankHigh = bodyAxes(a.quat).right.y;
    }
    if (!this.window) return false;
    this.window--;
    if (a.controls.wingRockSalutePulse) this.pulse = 60;
    const bank = bodyAxes(a.quat).right.y;
    this.bankLow = Math.min(this.bankLow, bank);
    this.bankHigh = Math.max(this.bankHigh, bank);
    this.left = Math.min(this.left, a.omega.z);
    this.right = Math.max(this.right, a.omega.z);
    if (this.pulse > 0 && this.left < -0.2 && this.right > 0.2 && this.bankHigh - this.bankLow > 0.1) {
      this.window = this.pulse = 0;
      return true;
    }
    if (this.pulse > 0) this.pulse--;
    return false;
  }
}

/** The damaged saucer has a partial drive. No boost or rim overblow.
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
  const offSide = lateral * m.side;
  if (offSide < -9) m.side *= -1;
  const hazard = w.flowSample.wakeCoreHazard > 0.08 || Math.abs(w.aero.gLoad) > 4 ||
    w.aero.glocActive || w.aero.isStalled || w.aero.terrainProximityWarn || c.range < 15;
  if (hazard) m.breakaway = 180;
  else if (m.breakaway) m.breakaway--;
  const avoid = m.breakaway > 0;
  // Hold a wide echelon. The lead must close the last few metres to share lift.
  const slot = avoid ? 32 : m.requested && !c.exchanged ? 24 : 18;
  const ownSide = vec3(-forward.z, 0, forward.x);
  const drift = vDot(rel, starboard);
  const lateralError = clamp((slot * m.side - lateral) * 0.21, -26, 26) + drift * 0.58;
  // A leading Velvet selects a thermal or the mist bridge while the pair
  // is in touch. Break off a steep intercept when the mark goes abeam.
  const fix = sim.survey?.target;
  const route = fix && c.leading && c.range < 92 && !avoid && w.pos.y < 500 &&
    (p.flight?.world === 'velvet_shear' || p.flight?.world === 'grand_harmonic')
    ? vNorm(vec3(fix.x - w.pos.x, 0, fix.z - w.pos.z)) : undefined;
  const turnError = route && vDot(route, forward) > 0.45 ?
    vDot(h, ownSide) + clamp(vDot(route, ownSide), -0.4, 0.4) : vDot(h, ownSide);
  const needTurn = vDot(h, forward) < 0;
  const turn = needTurn ? Math.sign(turnError || 1) : turnError;
  let targetBank = clamp(lateralError * 0.034 + turn * 0.28, -0.7, 0.7);
  const high = w.pos.y > 1100;
  if (high) targetBank = 0;
  const slide = clamp(lateralError * 0.075 + turn * 0.35 + w.omega.y * 0.5, -1, 1);
  k.yawLeft = slide < -0.17;
  k.yawRight = slide > 0.17;
  const roll = targetBank - bank + w.omega.z * 0.39;
  k.rollLeft = roll < -0.035;
  k.rollRight = roll > 0.035;

  // Recover early enough to clear the terrain under the current trajectory.
  const look = sim.terrain.sample({ x: w.pos.x + w.vel.x * 2, y: w.pos.y, z: w.pos.z + w.vel.z * 2 });
  const floor = Math.min(look.agl, w.aero.agl ?? Infinity);
  const escape = clamp((55 - floor) * 0.52, -65, 38);
  const climb = Math.max(escape, clamp(p.vel.y - gap.y * 0.6, -55, 59));
  const pitch = high ? bodyAxes(p.quat).forward.y - forward.y - w.omega.x * 0.4 :
    (climb - w.vel.y) / Math.max(40, w.aero.airspeed) - w.omega.x * 0.33 -
    (w.aero.alpha - 0.035) * 0.72;
  k.pitchUp = pitch > 0.016;
  k.pitchDown = pitch < -0.016;
  const closing = vDot(rel, h);
  const speedError = closing + clamp(((c.leading ? 40 : -32) - station) * 0.35, -20, 20);
  const feed = high ? 0.5 : 0.24 + w.aero.airspeed * 0.005;
  const lever = w.controls.throttleLever ?? w.controls.throttle;
  const max = 0.82 - m.strain * 0.24;
  const demand = clamp(feed + speedError * 0.095 + climb * 0.025, high ? 0.5 : 0.15, max);
  k.throttleUp = lever < demand - 0.008;
  k.throttleDown = lever > demand + 0.008;
  if (m.salute > 0 && !avoid) {
    k.rollLeft = m.salute > 90 || m.salute <= 30;
    k.rollRight = !k.rollLeft;
    m.salute--;
  }
  return k;
}

/** Integrate a consecutive, controlled interval of positive energy exchange.
 * A close pass, a thermal or the unsigned arcade wake meter cannot award it. */
export function observeVelvet(c: ChorusFlight, p: AircraftState, w?: AircraftState): void {
  const m = c.wingmate;
  if (!w || w.decohered || p.decohered) {
    c.pilotCue = 'CHORUS · LOST CONTACT';
    c.wakePower = m.ticks = m.work = 0;
    return;
  }
  // Only sustained excess power heats the little remaining drive.
  // At 82% power it takes about 27 seconds to spend one thermal margin.
  m.strain = clamp(m.strain + (w.controls.throttle - 0.71) / 360, 0, 1);
  if (m.world !== p.flight?.world) {
    m.world = p.flight?.world;
    m.roll = new Rock();
    m.reply = new Rock();
    m.requested = m.replying = m.acknowledged = false;
    m.salute = m.ticks = m.work = m.gratitude = m.stable = c.wakePower = 0;
    c.answered = false;
  }
  const follower = c.leading ? p : w;
  const leader = c.leading ? w : p;
  const flow = follower.flowSample;
  const receipt = follower.aero.energyBudget;
  const work = receipt?.wakeWork ?? 0;
  c.wakePower += (work * 120 - c.wakePower) * 0.04;
  const safe = !w.aero.glocActive && !p.aero.glocActive && !w.aero.isStalled && !p.aero.isStalled &&
    c.range >= 16 && c.range < 82 && c.relativeSpeed < 15 && Math.abs(c.above) < 13 &&
    !m.breakaway && Math.abs(p.aero.gLoad) < 4 && Math.abs(w.aero.gLoad) < 4;
  if (!safe && m.replying) {
    m.replying = m.acknowledged = false;
    if (m.requested && c.leading === m.wasLeading) m.requested = false;
    m.salute = 0;
    m.reply = new Rock();
  }
  if (m.roll.sample(p) && safe && !m.salute && !m.replying) {
    m.replying = true;
    m.salute = 120;
    m.reply = new Rock();
    if (p.flight?.world === 'velvet_shear' && !m.requested && !c.exchanged &&
        (c.leading ? c.ahead : -c.ahead) > 14) {
      m.wasLeading = c.leading;
      m.requested = true;
    }
  }
  if (m.replying && m.reply.sample(w)) m.acknowledged = true;
  if (m.replying && m.salute === 0) {
    m.replying = false;
    if (m.acknowledged) {
      c.answered = true;
      m.rapport++;
      if (m.requested) c.leading = !m.wasLeading;
      m.gratitude = 240;
    }
    m.acknowledged = false;
  }
  if (m.requested && c.leading !== m.wasLeading && !c.exchanged) {
    m.stable = safe && (c.leading ? c.ahead : -c.ahead) > 16 && c.relativeSpeed < 8 ? m.stable + 1 : 0;
    if (m.stable >= 120) c.exchanged = true;
  }
  if (safe && (c.leading ? c.ahead : -c.ahead) > 14 && flow.wakeOwnerId === leader.id &&
      flow.wakeCoreHazard < 0.05 && (flow.foreignWake?.y ?? 0) > 0.15 && work > 0 &&
      !receipt?.constraints && !receipt?.moonAssist && !receipt?.oberthAssist) {
    m.ticks++;
    m.work += work;
    if (p.flight?.world === 'grand_harmonic' && m.ticks >= 144 && m.work > 2.45 && !c.sharedLift) {
      c.sharedLift = true;
      m.rapport++;
      m.salute = 120;
      m.gratitude = 360;
    }
  } else {
    m.ticks = m.work = 0;
  }
  if (m.gratitude > 0) m.gratitude--;
  c.pilotCue = m.breakaway ? 'CHORUS · BREAKING WIDE' :
    c.range > 120 ? 'CHORUS · SLOW TO 75' :
    m.strain > 0.35 ? 'CHORUS · DRIVE HOT' :
    m.replying ? 'CHORUS · COPY' :
    m.requested && !c.exchanged ? (c.leading === m.wasLeading ? 'CHORUS · ROCK A-D-A' :
      c.leading ? (c.ahead > 12 ? 'CHORUS · MATCH SPEED' : 'CHORUS · HOLD POWER') : 'CHORUS · TAKE LEAD') :
    m.gratitude ? 'CHORUS · I FEEL IT' :
    p.flight?.world === 'velvet_shear' && !c.exchanged ? 'CHORUS · ROCK A-D-A' :
    c.leading ? 'CHORUS · FOLLOW ME' :
    m.ticks ? 'CHORUS · HOLD THE LINE' :
    c.wakePower < -1 ? 'CHORUS · OFFSET NOW' :
    c.sharedLift ? 'CHORUS · ON YOUR WING' :
    c.right > 11 ? 'CHORUS · EASE RIGHT' : c.right < -11 ? 'CHORUS · EASE LEFT' :
    'CHORUS · ONE SPAN';
}
