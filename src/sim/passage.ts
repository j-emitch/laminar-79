import type { WrenchResult } from './aero';
import { adjacentWorld, flightOf } from './flightMastery';
import { bodyAxes, clamp, smoothstep, vAdd, vAddScaled, vDot, vec3, vLen, vLerp, vScale, vSub, type Vec3 } from './math';
import type { AircraftState, ClimateSample, FlowSample } from './types';

export const SPACE_ALTITUDE = 1200;
export const PASSAGE_LENGTH = 900;
export const REGION_RADIUS = 4200;
// Keep assisted returns near three g even at full bank or an inverted ceiling pass.
const RETURN_ACCEL_LIMIT = 30; // m/s²

/** Centred translation stick, vertical acceleration in m/s². */
export function verticalTrim(rate: number): number {
  return -clamp(rate * 1.4, -12, 12);
}

export function spaceBlend(y: number): number {
  return smoothstep(760, SPACE_ALTITUDE, y);
}

export function thinAtmosphere(flow: FlowSample, blend: number): void {
  flow.density *= 1 - blend;
  flow.velocity = vScale(flow.velocity, 1 - blend);
  const air = 1 - blend;
  flow.turbulence *= air;
  flow.shearDeltaU *= air;
  flow.shearProximity *= air;
  flow.thermalUpdraft *= air;
  flow.wakeCoreHazard *= air;
  flow.wakeUpwash *= air;
  if (flow.foreignWake) flow.foreignWake = vScale(flow.foreignWake, air);
  flow.ridgeLift = (flow.ridgeLift ?? 0) * air;
  flow.leeSink = (flow.leeSink ?? 0) * air;
  flow.venturiBoost = (flow.venturiBoost ?? 0) * air;
  flow.rotorTurbulence = (flow.rotorTurbulence ?? 0) * air;
}

export function thinClimate(sample: ClimateSample, blend: number): void {
  const air = 1 - blend;
  sample.airDensityKgM3 *= air;
  sample.humidity *= air;
  sample.frostOnGlass *= air;
  sample.rainOnGlass *= air;
  sample.mistOnGlass *= air;
  sample.seaSprayOnGlass *= air;
  sample.dustOnGlass *= air;
  sample.inCloudFactor *= air;
  sample.waterfallProximity *= air;
}

/** Powered vectoring damps slip and supports weight. At idle the trajectory is ballistic. */
export function cruiseJets(vel: Vec3, forward: Vec3, thrust: number, gravity: number): Vec3 {
  const power = Math.min(1, thrust * 2);
  const along = vDot(forward, vel);
  const slip = vSub(vel, vScale(forward, along));
  const jets = vScale(slip, -power * Math.min(0.95, 46 / Math.max(1, vLen(slip))));
  jets.y += gravity * power;
  return vAddScaled(jets, forward, thrust * 14 * clamp((165 - along) / 60, 0, 1));
}

/** Body-axis nozzle limits and the simultaneous translation budget.
 * Keep the approach plot and the live force calculation on one manifold. */
export function translationJets(axes: ReturnType<typeof bodyAxes>, rcs: Vec3, rate: number, player: boolean): Vec3 {
  const { right, up, forward } = axes;
  const lateral = vScale(right, 12 * clamp(rcs.x, -1, 1));
  const transverse = vAddScaled(lateral, up, 12 * clamp(rcs.y, -1, 1));
  const jets = vAddScaled(transverse, forward, 16 * clamp(rcs.z, -1, 1));
  if (!rcs.y && player) jets.y += verticalTrim(rate);
  const cap = player ? 18 : 15;
  return vScale(jets, Math.min(1, cap / Math.max(1, vLen(jets))));
}

/** Blend from aerodynamic authority to rate-controlled jets. Gravity stays live.
 * Apply to the wrench so physiology sees the actual thrust, including lateral corrections. */
export function vectorInSpace(craft: AircraftState, wrench: WrenchResult, blend: number, gravity: number, rcs?: Vec3): void {
  const { controls, inertia, omega, vel, mass } = craft;
  const axes = bodyAxes(craft.quat);
  let jets: Vec3;
  if (rcs && !craft.decohered) {
    // Translation manifold. Dedicated thrusters replace thrust vectoring. Trim
    // supports the local planet and arrests vertical drift when the rocker
    // centres. Tangential motion and differential lunar gravity remain free.
    jets = translationJets(axes, rcs, vel.y, craft.isPlayer);
    jets.y += gravity;
  } else {
    const thrust = controls.throttle + (craft._propulsion?.boostThrustFraction ?? 0);
    jets = cruiseJets(vel, axes.forward, craft.decohered ? 0 : thrust, gravity);
  }
  const powered = vScale(jets, mass);
  // At full vacuum all translational forces come from the thrusters. Avoid
  // leaving a small residual from cancelling two different atmospheric loads.
  wrench.forceWorld = blend === 1 ? powered : vLerp(wrench.forceWorld, powered, blend);
  wrench.poweredWorld = blend === 1 ? powered : vLerp(wrench.poweredWorld, powered, blend);
  if (wrench.stripPower) wrench.stripPower.exposure *= 1 - blend;
  wrench.liftTotal *= 1 - blend;
  wrench.dragTotal *= 1 - blend;
  if (blend === 1) wrench.sculptRingTriggered = false;
  const torque = vec3(
    (controls.pitch * 0.64 - omega.x) * inertia.x * 5,
    (-controls.yaw * 0.72 - omega.y) * inertia.y * 5,
    (-controls.roll * 1.25 - omega.z) * inertia.z * 5
  );
  wrench.torqueBody = vLerp(wrench.torqueBody, torque, blend);
}

/** Project the approach through the central basin. Shallow descents need
 * more runway, but must still start inside the covered landscape. */
export function approachPosition(height: number, vel: Vec3): Vec3 {
  const lead = Math.min(3100 / Math.max(1, Math.hypot(vel.x, vel.z)),
    Math.max(6, (height - 500) / Math.max(1, -vel.y)));
  return vec3(-vel.x * lead, height, -vel.z * lead);
}

/** A soft ceiling is a post-position constraint. Apply the correction
 * after drifting, so the current tick moves on its uncorrected velocity. */
export function applyCeilingReturn(height: number, vel: Vec3, dt: number): void {
  if (height > 3200) {
    vel.y -= Math.min(RETURN_ACCEL_LIMIT, (height - 3200) * 0.25 + Math.max(0, vel.y) * 0.65) * dt;
  }
}

/** Soft return inside an expanded landscape, with a hard guard for extreme speeds.
 * Return the velocity just before a hard impact so the seat can absorb it.
 * Space is unbounded horizontally. Re-enter over a covered approach. */
export function containRegion(craft: AircraftState, dt: number, partner?: AircraftState): Vec3 | undefined {
  const { pos, vel } = craft;
  applyCeilingReturn(pos.y, vel, dt);
  if (pos.y >= SPACE_ALTITUDE) return;
  const radius = Math.hypot(pos.x, pos.z);
  const brakeRadius = REGION_RADIUS - 500;
  // Allow time to descend and turn before reaching the rim, even when the
  // crossing itself falls inside the grid with high outward momentum.
  if (craft.prevPos.y >= SPACE_ALTITUDE && (radius > brakeRadius ||
      Math.hypot(pos.x + vel.x * 12, pos.z + vel.z * 12) > brakeRadius)) {
    // Aborting a distant orbit is a change of coordinates, just like an
    // arrival. Rebase under the opaque sky before testing atmospheric walls.
    craft.pos = approachPosition(pos.y, vel);
    if (partner && partner.pos.y > 1000) {
      // Keep a descending pair in one local frame. Never move an aircraft
      // already flying among the terrain to rescue a diverging orbit.
      const shift = vSub(craft.pos, pos);
      partner.pos = vAdd(partner.pos, shift);
      partner.prevPos = vAdd(partner.prevPos, shift);
      partner._prevLeftTip = partner._prevRightTip = null;
    }
    craft.prevPos = { ...craft.pos };
    craft._prevLeftTip = craft._prevRightTip = null;
    return;
  }
  if (radius === 0) return;
  const x = pos.x / radius;
  const z = pos.z / radius;
  const outward = Math.max(0, vel.x * x + vel.z * z);
  // Reserve braking distance v²/(2a) for a powered run-out. Keep the last
  // 500 m for the existing spring and the hard guard for actual impacts.
  const remaining = REGION_RADIUS - radius;
  const stopping = outward * outward / (2 * 10);
  if (remaining >= Math.max(500, stopping)) return;
  const spring = Math.max(0, radius - brakeRadius) * 0.25 + outward * 0.65;
  const pull = radius >= brakeRadius ? spring : (stopping - remaining) * 0.4;
  const beforeImpact = radius >= REGION_RADIUS && outward > 0 ? { ...vel } : undefined;
  const brake = radius >= REGION_RADIUS ? outward : Math.min(RETURN_ACCEL_LIMIT, pull) * dt;
  vel.x -= x * brake;
  vel.z -= z * brake;
  if (radius >= REGION_RADIUS) {
    pos.x = x * REGION_RADIUS;
    pos.z = z * REGION_RADIUS;
    craft.prevPos = { ...pos };
  }
  return beforeImpact;
}

// The route indicator and the distance counter use the same bearing gate.
export function onPassageBearing(nose: Vec3): boolean {
  return Math.abs(nose.z) >= 0.55 && Math.abs(nose.x) <= Math.abs(nose.z);
}

/** North advances the circuit, south retraces it. Count displacement, never time.
 * A pilot can break away right up to the descent. Arrival re-arms below the clouds. */
export class Passage {
  private meters = 0;
  // The disc stays on the entry bearing even if the pilot turns in vacuum.
  arrivalSign?: -1 | 1;

  constructor(public inbound = false) {}

  restart(): void {
    this.inbound = false;
    this.meters = 0;
  }

  step(player: AircraftState): void {
    const f = flightOf(player);
    if (!f.expedition || f.transit === 1) return;
    if (f.world === 'roche_slingshot' && f.chorus && !f.chorus.joined) return;
    if (player.pos.y < 850) this.inbound = false;
    const nose = bodyAxes(player.quat).forward;
    const direction = nose.z < 0 ? 1 : -1;
    const destination = adjacentWorld(f.world, direction);
    const progress = (player.prevPos.z - player.pos.z) * direction;
    if (this.inbound || player.pos.y < SPACE_ALTITUDE || player.decohered ||
        player.aero.glocActive || !onPassageBearing(nose) || f.destination && f.destination !== destination) {
      this.meters = 0;
      f.destination = null;
      f.transit = 0;
      return;
    }
    if (progress <= 0 && !f.destination) return;
    f.destination = destination;
    this.meters = clamp(this.meters + progress, 0, PASSAGE_LENGTH);
    f.transit = Math.min(0.99, this.meters / PASSAGE_LENGTH);
    if (this.meters >= PASSAGE_LENGTH && progress > 0 && nose.y < -0.12 && player.vel.y < -6) {
      f.transit = 1;
    }
  }
}
