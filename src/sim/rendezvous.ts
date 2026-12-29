import { avoidContact } from './orbitalContact';
import { ORBIT_CLEARANCE, plotApproach, velvetClimb, velvetJets } from './highOrbit';
import type { ChorusFlight } from './chorus';
import { createEmptyRawKeys } from './controlLaw';
import type { FluidSimEngine } from './engine';
import { bodyAxes, clamp, vAdd, vAddScaled, vDot, vec3, vLen, vNorm, vScale, vSub, type Vec3 } from './math';
import { onPassageBearing, SPACE_ALTITUDE } from './passage';
import type { AircraftState, RawKeyState } from './types';

/** SPACE routes the stick and lever to the jet manifold, bypassing the
 * assisted drive. The zero lever and the pilot's orientation remain independent. */
export function manualJets(
  raw: RawKeyState,
  previous: Vec3 = vec3(),
  preserveBoost = false,
): RawKeyState {
  // A centred valve gives full flow on the first pulse. Reversing a
  // live pair of nozzles must cross neutral and refill the opposite
  // line over 1/6 s. A counterpulse therefore permits finer braking
  // with the same key duration. This never depends on target range.
  const valve = (last: number, command: number) => {
    if (!command || !last) return command;
    return command * Math.min(1, Math.max(0, last * command) + 1 / 20);
  };
  return {
    ...raw, signature: false, throttleUp: false, throttleDown: false,
    boost: preserveBoost ? raw.boost : false,
    yawRight: false, yawLeft: false, pitchUp: false, pitchDown: false,
    jets: vec3(valve(previous.x, +raw.yawRight - +raw.yawLeft),
      valve(previous.y, +raw.pitchUp - +raw.pitchDown),
      valve(previous.z, +raw.throttleUp - +raw.throttleDown)),
  };
}

const crewFit = (p: AircraftState): boolean => !p.decohered && p.harmony > 0 &&
  !p.aero.glocActive && !p.aero.glocRecovering && (p.aero.blackoutFactor ?? 0) < 0.05;

export function pairedApproach(p: AircraftState, wing: AircraftState): boolean {
  const gap = vLen(vSub(p.pos, wing.pos));
  return !p.flight?.chorus?.orbitStruck && crewFit(p) && crewFit(wing) && Math.min(p.pos.y, wing.pos.y) >= SPACE_ALTITUDE &&
    gap >= 12 && gap <= 140 && vLen(vSub(p.vel, wing.vel)) < 24;
}

function project(v: Vec3, p: AircraftState): Vec3 {
  const { right, up, forward } = bodyAxes(p.quat);
  return vec3(vDot(v, right), vDot(v, up), vDot(v, forward));
}

/** A damaged drive can still trim and fire finite jets. Before contact Velvet
 * flies her own track. Afterwards she crosses outboard before dropping in
 * behind, tracking a velocity target through the same force budget as the pilot. */
export function velvetOrbit(c: ChorusFlight, p: AircraftState, wing: AircraftState): RawKeyState {
  const raw = { ...createEmptyRawKeys(), throttleMode: 'persistent' } as const;
  const axes = bodyAxes(wing.quat);
  let desired: Vec3;
  if (c.joined) {
    const path = vNorm(p.vel);
    const side = vNorm(vec3(-path.z, 0, path.x));
    const d = vSub(wing.pos, p.pos);
    const station = c.leading ? 1 : -1;
    const crossing = station * vDot(d, path) < 15;
    const offset = vAddScaled(vScale(side, crossing ? 25 : 10), path,
      station * (crossing && vDot(d, side) < 16 ? -15 : 34));
    const error = vSub(offset, d);
    const correction = vScale(error, Math.min(0.62, 18 / Math.max(1, vLen(error))));
    desired = vAdd(p.vel, correction);
  } else {
    desired = avoidContact(c, p, wing, vec3(wing.vel.x, velvetClimb(wing.pos.y), wing.vel.z));
  }
  const aim = vNorm(desired);
  const pitch = vDot(aim, axes.up) - wing.omega.x * 0.25;
  const yaw = vDot(aim, axes.right) + wing.omega.y * 0.25;
  const bank = axes.right.y + wing.omega.z * 0.25;
  return {
    ...raw, pitchUp: pitch > 0.035, pitchDown: pitch < -0.035,
    yawRight: yaw > 0.035, yawLeft: yaw < -0.035,
    rollRight: bank > 0.045, rollLeft: bank < -0.045,
    throttleUp: (wing.controls.throttleLever ?? 0) < 0.64,
    throttleDown: (wing.controls.throttleLever ?? 0) > 0.69,
    jets: velvetJets(axes, desired, wing.vel),
  };
}

/** Give each closest approach its own clock. Lyra may pull both craft
 * in the same direction, so the turn felt by the pilot can be large
 * even while the relative correction is small. */
function approachReport(c: ChorusFlight): string {
  const distance = Math.round(c.interceptSec < 0.05 ? c.range : c.missM) + 'M';
  const time = c.interceptSec.toFixed(1) + 'S';
  // Neither endpoint of a finite prediction establishes a closest pass.
  const pass = c.rimEscape ? (c.interceptSec < 0.05 ? 'RIM HIT NOW' : `RIM HIT IN ${time}`)
    : c.interceptSec < 0.05 ? `RANGE ${distance} NOW`
    : c.interceptSec >= c.horizonSec ? `RANGE ${distance} IN ${time}`
    : `PASS ${distance} IN ${time}`;
  const sign = c.playerBend >= 0.05 ? ' R' : c.playerBend <= -0.05 ? ' L' : '';
  const bend = `BEND ${Math.abs(c.playerBend).toFixed(1)}M/S${sign}`;
  if (c.wingHitIn !== undefined) {
    const eta = c.wingHitIn < 0.05 ? 'NOW' : 'IN ' + c.wingHitIn.toFixed(1) + 'S';
    return `${pass} · LYRA WING HIT ${eta} · ${bend}`;
  }
  if (c.lyraClearance >= 185) return `${pass} · ${bend}`;
  const gap = c.lyraClearance < ORBIT_CLEARANCE ? 'IMPACT'
    : c.lyraClearance.toFixed(c.lyraClearance < 10 ? 1 : 0) + 'M';
  return `${pass} · LYRA ${gap} IN ${c.lyraIn.toFixed(1)}S · ${bend}`;
}

/** Instrument tape runs at ten hertz. Keep corrective burns at the full
 * 120 Hz so the pilot can feather a single short press. */
function predict(sim: FluidSimEngine, c: ChorusFlight, p: AircraftState, wing: AircraftState): void {
  const d = vSub(wing.pos, p.pos);
  const v = vSub(wing.vel, p.vel);
  const mode = c.orbitJets ? 'SPACE' : p.controls.boostRequested ? 'BOOST'
    : (p.controls.throttleLever ?? p.controls.throttle) > 0 ? 'DRIVE' : 'IDLE';
  // A short collision prediction is cheap enough to update at flight
  // rate. Never leave the previous escape on the glass after a dodge.
  const refresh = sim.tickCount % 12 === 0 || !c.orbitPlot?.startsWith(mode) || c.breakaway?.ticks === 1 ||
    (c.rimEscape && c.interceptSec <= 2.5) || (c.wingHitIn !== undefined && c.wingHitIn < 1) ||
    (c.lyraClearance < ORBIT_CLEARANCE && c.lyraIn < 1);
  if (refresh) {
    plotApproach(c, sim.gravity, sim.simTime, p, wing, c.orbitJets, c.breakaway);
    c.orbitPlot = mode + ' ' + (c.horizonSec === 12 ? '12' : c.horizonSec.toFixed(1)) + 'S';
  }
  // The closest endpoint can be the present moment. Its displayed
  // distance must match the live arc, even between trajectory updates.
  if (refresh || c.interceptSec < 0.05) c.orbitReport = approachReport(c);
  const radial = clamp((c.range - 45) / 4, -7, 16);
  const bend = Math.min(1, 5 / Math.max(1, vLen(c.gravityDrift)));
  // Once in station, match Velvet's velocity directly. Steering to
  // the centre of the slot can cancel a tiny but necessary brake burn
  // at the outer edge, or call for thrust in the wrong direction.
  const aim = inStationRange(c) && !c.breakaway && !c.orbitStruck ? v
    : vAddScaled(vAddScaled(v, c.gravityDrift, bend), vNorm(d), c.range > 60 || c.range < 25 ? radial : 0);
  const burn = project(aim, p);
  c.burnAhead = burn.z;
  c.burnRight = burn.x;
  c.burnUp = burn.y;
}

function inStationRange(c: ChorusFlight): boolean {
  return c.range >= 16 && c.range <= 75;
}

function action(c: ChorusFlight): string {
  // Compare burn durations. A 250 ms forward pulse adds 4 m/s, while a
  // lateral jet adds 3. Ignore fine corrections until close to the slot
  // to avoid alternating opposite full-strength jets on a long coast.
  const x = Math.abs(c.burnRight);
  const y = Math.abs(c.burnUp);
  const z = Math.abs(c.burnAhead) * (12 / 16);
  // Even a diagonal 3 m/s error needs at least one axis over 1.46
  // after weighting. Keep that sensitivity throughout the hold range.
  if (Math.max(x, y, z) < (c.range > 75 ? 2.45 : 1.46)) return 'SPACE · TRIM';
  if (y > x && y > z) return c.burnUp > 0 ? 'SPACE · LIFT' : 'SPACE · SINK';
  if (x > z) return c.burnRight > 0 ? 'SPACE + E' : 'SPACE + Q';
  return c.burnAhead > 0 ? 'SPACE + SHIFT' : 'SPACE + X';
}

const MATCH_RATE = 0.45; // rad/s, magnitude of the body angular velocity

function rateCue(omega: Vec3): string {
  // Name the moving control, including roll while SPACE is held. A
  // diagonal rotation can exceed the limit with every axis below it.
  const x = Math.abs(omega.x), y = Math.abs(omega.y), z = Math.abs(omega.z);
  const largest = Math.max(x, y, z);
  const axis = largest <= MATCH_RATE ? 'SPIN' : largest === z ? 'ROLL' : largest === x ? 'PITCH' : 'YAW';
  return 'EASE ' + axis + ' · ≤' + MATCH_RATE + 'RAD/S';
}

function approachCue(c: ChorusFlight): string {
  // A rounded 75 m range or 3.0 m/s readout can still be outside
  // the lock envelope. Say which boundary the pilot must cross.
  const speed = c.relativeSpeed.toFixed(1);
  const reason = c.relativeSpeed <= 3 ? '>75M' : speed === '3.0' ? '>3 M/S' : speed + ' M/S';
  return action(c) + ' · ' + reason;
}

function escapeBurn(exit: Vec3, p: AircraftState): string {
  const { x, y, z } = project(exit, p);
  if (Math.abs(z) > Math.max(Math.abs(x), Math.abs(y))) return z > 0 ? 'SPACE + SHIFT' : 'SPACE + X';
  if (Math.abs(y) > Math.abs(x)) return y > 0 ? 'SPACE · LIFT' : 'SPACE · SINK';
  return x > 0 ? 'SPACE + E' : 'SPACE + Q';
}

/** Advise on attitude through the transition back to lifting flight.
 * Lead the pitch rate so a held key can be released before the nose
 * reaches the desired path. The pilot keeps complete control. */
function entryGuide(c: ChorusFlight, p: AircraftState, tick: number): void {
  const { forward, up } = bodyAxes(p.quat);
  const height = p.pos.y - 850;
  const speed = Math.hypot(p.vel.x, p.vel.z);
  const target = -clamp(48 / Math.max(1, speed), 0.41, 0.46);
  const pitch = forward.y + p.omega.x * up.y * 0.2;
  const error = (target - pitch) * Math.sign(up.y);
  const seconds = height / Math.max(1, -p.vel.y);
  const rate = Math.round(Math.abs(p.vel.y));
  const motion = p.vel.y < -1 ? 'DOWN' : p.vel.y > 1 ? 'UP' : 'LEVEL';
  c.orbitReport = `850M · ${motion} ${rate}M/S · ${seconds < 60 && p.vel.y < -1 ? seconds.toFixed(1) + 'S' : 'ETA —'}`;
  // With the jet manifold engaged, the pitch rocker commands translation.
  // Keep showing descent rate. Reacquire attitude feedback on release.
  if (c.orbitJets) {
    c.entryDirection = 0;
    c.settleUntil = 0;
    c.orbitCue = 'ENTRY · RELEASE SPACE';
    return;
  }
  // A quarter-second stick pulse turns the nose roughly 0.15 rad in
  // vacuum. Acquire outside that half-step and release well before the
  // target so centring the stick never requests an immediate reversal.
  const dense = p.pos.y < 1100;
  const banked = Math.abs(up.y) < 0.65;
  const stopping = seconds < 0.85 && p.vel.y < -15;
  const fast = dense && Math.abs(p.omega.x) > 0.25;
  const release = banked || stopping || fast || error * c.entryDirection < (dense ? 0.09 : 0.06);
  if (c.entryDirection && release) {
    c.entryDirection = 0;
    c.settleUntil = tick + (dense ? 56 : 44);
  }
  if (!c.entryDirection && tick >= c.settleUntil && !banked && !fast && !stopping &&
      Math.abs(error) > (dense ? 0.16 : 0.105)) {
    c.entryDirection = error < 0 ? -1 : 1;
  }
  c.orbitCue = banked ? 'LEVEL WINGS'
    : c.entryDirection < 0 ? 'NOSE DOWN · 850M'
    : c.entryDirection > 0 ? 'NOSE UP · 850M'
    : tick < c.settleUntil || fast || stopping ? 'CENTER · LET SETTLE' : 'STEADY · TO 850M';
}

/** In free practice either pole is a valid choice. Outside both cones,
 * favour the existing drift. Inside a cone, honour the pilot's choice
 * and distinguish steering the nose from reversing the velocity. */
function departureCue(c: ChorusFlight, p: AircraftState): string {
  const { forward, right, up } = bodyAxes(p.quat);
  const transit = p.flight!.transit;
  if (c.mode === 'practice' && !onPassageBearing(forward)) {
    const south = Math.abs(p.vel.z) > 1 ? p.vel.z > 0 : forward.z > 0.1;
    const course = south ? '180°' : '000°';
    if (c.orbitJets) return 'RELEASE SPACE · ' + course;
    if (Math.abs(forward.y) > 0.7) return 'LEVEL NOSE · ' + course;
    if (Math.abs(up.y) < 0.6) return 'LEVEL WINGS · ' + course;
    return (right.z * (south ? 1 : -1) > 0 ? 'TURN E · ' : 'TURN Q · ') + course;
  }
  if (c.mode === 'practice') {
    const south = forward.z > 0;
    const course = south ? '180°' : '000°';
    const direction = south ? 1 : -1;
    const advancing = (p.pos.z - p.prevPos.z) * direction > 0;
    // A coasting pair may be making good progress with a closed lever.
    // Restoring the stick then needs drive support to hold altitude.
    if (!c.orbitJets && (transit < 0.99 || !advancing) &&
        (p.controls.throttleLever ?? p.controls.throttle) < 0.5) return 'SHIFT · SET 55%';
    // Positive displacement alone could mean hours of waiting at a
    // near-stationary drift. Suggest a short burn before the dip.
    const slow = c.orbitJets && transit < 0.99 && p.vel.z * direction < 18;
    if (slow || !advancing || !p.flight!.destination) {
      return (c.orbitJets ? 'SPACE + SHIFT · ' : 'HOLD DRIVE · ') + course;
    }
  }
  if (c.orbitJets && (transit >= 0.99 || forward.y < -0.1)) return 'PAIR · RELEASE SPACE';
  if (c.mode === 'practice' && up.y < 0.6 && (transit >= 0.99 || forward.y < -0.1)) return 'LEVEL WINGS';
  if (transit >= 0.99) return 'PAIR READY · NOSE DOWN';
  return forward.y < -0.1 ? 'LEVEL NOSE · HOLD ALT' : 'HOLD COURSE · PAIR';
}

export function rendezvous(sim: FluidSimEngine, c: ChorusFlight, p: AircraftState, wing?: AircraftState): void {
  const f = p.flight!;
  const orion = f.world === 'roche_slingshot';
  c.pairReady = !!wing && pairedApproach(p, wing);
  const fit = wing && crewFit(p) && crewFit(wing);
  if (!fit || c.joined || !orion) c.orbitPlot = undefined;
  if (!fit || !sim.passage.inbound) {
    c.entryDirection = 0;
    c.settleUntil = 0;
  }
  if (!wing || !fit) {
    c.matchedSeconds = 0;
    c.orbitCue = wing ? 'PILOT RECOVERY' : '';
    c.orbitReport = undefined;
    return;
  }
  // An elastic rebound can leave both pilots drifting at nearly
  // matching speed. Require an actual corrective input before a lock.
  if (c.orbitStruck && Math.min(p.pos.y, wing.pos.y) >= SPACE_ALTITUDE) {
    if (!c.joined && orion) predict(sim, c, p, wing);
    if (f.transit === 1) f.transit = 0.99;
    const burn = action(c);
    c.orbitCue = c.lyraClearance < ORBIT_CLEARANCE ? 'LYRA · ' + escapeBurn(c.lyraEscape, p)
      : 'CONTACT · ' + (c.joined || burn.includes('TRIM') ? 'SPACE + Q' : burn);
    return;
  }
  if (c.joined) {
    if (sim.passage.inbound) {
      if (orion && c.journey?.awaitingDrift) {
        c.orbitCue = '';
        c.orbitReport = undefined;
        return;
      }
      entryGuide(c, p, sim.tickCount);
      return;
    }
    c.orbitReport = undefined;
    const ready = c.pairReady;
    if (f.transit === 1 && !ready) f.transit = 0.99;
    c.orbitCue = p.pos.y < 900 ? '' : p.pos.y < SPACE_ALTITUDE ? 'CLIMB · 1200 M'
      : !ready ? 'EASE OFF · REGROUP' : f.transit === 1 ? 'PAIR · CROSSING'
      : departureCue(c, p);
    return;
  }
  if (!orion) return;
  // Orion is a search sector until the two pilots have matched. A missed
  // pass leaves the moving target live, never a banked transfer.
  if (f.destination) {
    f.destination = null;
    f.transit = 0;
  }
  const continuous = c.lastOrbitTick === sim.tickCount - 1;
  c.lastOrbitTick = sim.tickCount;
  if (!continuous) c.matchedSeconds = 0;
  if (Math.min(p.pos.y, wing.pos.y) < SPACE_ALTITUDE) {
    c.matchedSeconds = 0;
    c.orbitPlot = undefined;
    c.orbitReport = undefined;
    c.orbitCue = p.pos.y < SPACE_ALTITUDE ? 'CLIMB · 1200 M' : 'HOLD · VELVET CLIMB';
    return;
  }
  predict(sim, c, p, wing);
  if (c.rimEscape && c.interceptSec <= 2.5) {
    c.matchedSeconds = 0;
    c.orbitCue = 'EVADE · ' + escapeBurn(c.rimEscape, p);
    return;
  }
  // Formation is defined by relative velocity. A slow conjunction has
  // exactly the same five-second station-keeping requirement as a fast one.
  const onStation = inStationRange(c) && c.relativeSpeed <= 3;
  if (!onStation || vLen(p.omega) > MATCH_RATE) {
    c.matchedSeconds = 0;
    c.orbitCue = c.lyraClearance < ORBIT_CLEARANCE ? 'LYRA · ' + escapeBurn(c.lyraEscape, p)
      : onStation ? rateCue(p.omega)
      : c.breakaway ? 'VEER · ' + action(c)
      : c.range < 16 ? 'BREAK · ' + (c.range < 0.1 ? 'SPACE + Q' : action(c))
      : approachCue(c);
    return;
  }
  c.matchedSeconds = Math.min(5, (Math.round(c.matchedSeconds * 120) + 1) / 120);
  // Only show completed tenths. The last fraction is still interruptible.
  const shown = Math.floor(c.matchedSeconds * 10) / 10;
  c.orbitCue = c.lyraClearance < ORBIT_CLEARANCE ? 'LYRA · ' + escapeBurn(c.lyraEscape, p)
    : 'HOLD · ' + shown.toFixed(1) + ' / 5 S';
  if (c.matchedSeconds === 5) {
    c.joined = true;
    c.orbitCue = 'VELVET · IN FORMATION';
    c.orbitReport = undefined;
    c.orbitPlot = undefined;
    // Orion rendezvous substitutes for the solo 850 m re-arm. No passage
    // distance from the intercepted leg counts toward the next one.
    sim.passage.restart();
  }
}
