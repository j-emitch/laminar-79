import type { ChorusFlight } from './chorus';
import { createEmptyRawKeys } from './controlLaw';
import type { FluidSimEngine } from './engine';
import { bodyAxes, clamp, vAdd, vAddScaled, vDot, vec3, vLen, vNorm, vScale, vSub, type Vec3 } from './math';
import { SPACE_ALTITUDE } from './passage';
import type { AircraftState, RawKeyState } from './types';

/** SPACE routes the stick and lever to the jet manifold, bypassing the
 * assisted drive. The zero lever and the pilot's orientation remain independent. */
export function manualJets(raw: RawKeyState): RawKeyState {
  return {
    ...raw, signature: false, throttleUp: false, throttleDown: false, boost: false,
    yawRight: false, yawLeft: false, pitchUp: false, pitchDown: false,
    jets: vec3(+raw.yawRight - +raw.yawLeft, +raw.pitchUp - +raw.pitchDown,
      +raw.throttleUp - +raw.throttleDown),
  };
}

const crewFit = (p: AircraftState): boolean => !p.decohered && p.harmony > 0 &&
  !p.aero.glocActive && !p.aero.glocRecovering && (p.aero.blackoutFactor ?? 0) < 0.05;

export function pairedApproach(p: AircraftState, wing: AircraftState): boolean {
  const gap = vLen(vSub(p.pos, wing.pos));
  return crewFit(p) && crewFit(wing) && Math.min(p.pos.y, wing.pos.y) >= SPACE_ALTITUDE &&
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
    const crossing = vDot(d, path) > -15;
    const offset = vAddScaled(vScale(side, crossing ? 25 : 10), path,
      crossing && vDot(d, side) < 16 ? 15 : -34);
    const error = vSub(offset, d);
    const correction = vScale(error, Math.min(0.62, 18 / Math.max(1, vLen(error))));
    desired = vAdd(p.vel, correction);
  } else {
    desired = vec3(wing.vel.x, clamp((1400 - wing.pos.y) * 0.25, 0, 24), wing.vel.z);
  }
  const aim = vNorm(desired);
  const pitch = vDot(aim, axes.up) - wing.omega.x * 0.25;
  const yaw = vDot(aim, axes.right) + wing.omega.y * 0.25;
  const bank = axes.right.y + wing.omega.z * 0.25;
  const accel = project(vScale(vSub(desired, wing.vel), 1.8), wing);
  return {
    ...raw, pitchUp: pitch > 0.035, pitchDown: pitch < -0.035,
    yawRight: yaw > 0.035, yawLeft: yaw < -0.035,
    rollRight: bank > 0.045, rollLeft: bank < -0.045,
    throttleUp: (wing.controls.throttleLever ?? 0) < 0.64,
    throttleDown: (wing.controls.throttleLever ?? 0) > 0.69,
    jets: vec3(accel.x / 12, accel.y / 12, accel.z / 16),
  };
}

/** Coast prediction with differential gravity. Minimise miss distance over a
 * short arc, including the current position when the contact is receding. */
function predict(sim: FluidSimEngine, c: ChorusFlight, p: AircraftState, wing: AircraftState): void {
  const d = vSub(wing.pos, p.pos);
  const v = vSub(wing.vel, p.vel);
  const g = vSub(sim.gravity.sample(wing.pos).accel, sim.gravity.sample(p.pos).accel);
  c.missM = c.range;
  c.interceptSec = 0;
  for (let i = 1; i <= 48; i++) {
    const t = i * 0.25;
    const gap = vLen(vAddScaled(vAddScaled(d, v, t), g, t * t / 2));
    if (gap < c.missM) {
      c.missM = gap;
      c.interceptSec = t;
    }
  }
  const radial = clamp((c.range - 45) / 4, -7, 16);
  const aim = vAddScaled(vAddScaled(v, g, 1.5), vNorm(d), c.range > 60 || c.range < 25 ? radial : 0);
  const burn = project(aim, p);
  c.burnAhead = burn.z;
  c.burnRight = burn.x;
  c.burnUp = burn.y;
}

function action(c: ChorusFlight): string {
  const x = Math.abs(c.burnRight);
  const y = Math.abs(c.burnUp);
  const z = Math.abs(c.burnAhead);
  if (Math.max(x, y, z) < 1.5) return 'SPACE · HOLD';
  if (y > x && y > z) return c.burnUp > 0 ? 'SPACE · LIFT' : 'SPACE · SINK';
  if (x > z) return c.burnRight > 0 ? 'SPACE + E' : 'SPACE + Q';
  return c.burnAhead > 0 ? 'SPACE + SHIFT' : 'SPACE + X';
}

export function rendezvous(sim: FluidSimEngine, c: ChorusFlight, p: AircraftState, wing?: AircraftState): void {
  const f = p.flight!;
  const orion = f.world === 'roche_slingshot';
  if (!wing || !crewFit(p) || !crewFit(wing)) {
    c.matchedSeconds = 0;
    c.orbitCue = wing ? 'PILOT RECOVERY' : '';
    return;
  }
  if (c.joined) {
    const ready = pairedApproach(p, wing);
    if (f.transit === 1 && !ready) f.transit = 0.99;
    c.orbitCue = p.pos.y < 900 ? '' : !ready ? 'EASE OFF · REGROUP'
      : sim.passage.inbound ? 'DESCEND · BELOW 850 M'
      : f.transit >= 0.99 ? 'PAIR READY · NOSE DOWN' : 'HOLD COURSE · PAIR';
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
  predict(sim, c, p, wing);
  // Formation is defined by relative velocity. A slow conjunction has
  // exactly the same five-second station-keeping requirement as a fast one.
  if (Math.min(p.pos.y, wing.pos.y) < SPACE_ALTITUDE ||
      c.range < 16 || c.range > 75 || c.relativeSpeed > 3 || vLen(p.omega) > 0.45) {
    c.matchedSeconds = 0;
    c.orbitCue = p.pos.y < SPACE_ALTITUDE ? 'CLIMB · 1200 M'
      : c.range < 16 ? 'SEPARATE · JETS'
      : action(c) + ' · ' + c.relativeSpeed.toFixed(1) + ' M/S';
    return;
  }
  c.matchedSeconds = Math.min(5, (Math.round(c.matchedSeconds * 120) + 1) / 120);
  c.orbitCue = 'HOLD · ' + c.matchedSeconds.toFixed(1) + ' / 5 S';
  if (c.matchedSeconds === 5) {
    c.joined = true;
    c.orbitCue = 'CHORUS · IN FORMATION';
    // Orion rendezvous substitutes for the solo 850 m re-arm. No passage
    // distance from the intercepted leg counts toward the next one.
    sim.passage.restart();
  }
}
