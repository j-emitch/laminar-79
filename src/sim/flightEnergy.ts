import type { WrenchResult } from './aero';
import { BLEED_ANTI_ICE_THRUST_FRACTION } from './avionics';
import { clamp, qInvRotateVec, qRotateVec, vDot, vLen, vLerp, vSub, vec3, type Vec3 } from './math';
import type { AircraftState } from './types';

/** World-frame translational work per unit mass in J/kg, for one fixed step.
 * Sum the signed channels to compare with kineticDelta. Unlike the cockpit's
 * air-relative energy height, this remains meaningful in moving gravity wells.
 */
export interface FlightEnergy {
  kineticDelta: number;
  gravity: number;
  wind: number;
  aerodynamics: number;
  thrust: number;
  moonAssist: number;
  oberthAssist: number;
  constraints: number; // surface impulses, arena boundary and ceiling
}

export function kinetic(velocity: Vec3): number {
  return 0.5 * vDot(velocity, velocity);
}

// The wrench combines propulsion and passive loads. Resolve the powered
// component at the force sample's attitude, before integration rotates it.
function poweredForce(craft: AircraftState, wrench: WrenchResult, before: Vec3): Vec3 {
  const { controls, flowSample: flow, quat, _propulsion: prop } = craft;
  const boost = prop ? Math.max(0, prop.boostThrustFraction + prop.whipBonusThrustFraction) : 0;
  const power = Math.max(0, controls.throttle) + boost;
  const bleed = controls.antiIceEnabled ? 1 - BLEED_ANTI_ICE_THRUST_FRACTION : 1;
  if (craft.tier === 'sol_drifter') {
    const axial = power * 9200 * (0.45 + 0.55 * flow.density / 1.225) * bleed;
    return qRotateVec(quat, vec3(0, 0, -axial));
  }

  const air = qInvRotateVec(quat, vSub(before, flow.velocity));
  const speed = vLen(air);
  const q = 0.5 * flow.density * speed * speed;
  if (craft.tier === 'stardust') {
    const axial = power * 11800 * bleed + (wrench.sculptRingTriggered ? 6500 : 0);
    const lateral = controls.yaw * (2800 + clamp(q, 0, 9000) * 0.35);
    return qRotateVec(quat, vec3(lateral, 0, -axial));
  }

  // The saucer's rim jets are three-dimensional. Subtract its disc polar
  // and slide damping to retain the actual sum of all eight attached jets.
  if (power === 0 && controls.signature === 0) return vec3();
  const lift = speed > 2
    ? q * craft.wingArea * wrench.effectiveCl * (1 + (wrench.prandtlGlauertFactor - 1) * 0.45)
    : 0;
  const liftScale = lift / (Math.hypot(air.z, air.y) || 1);
  const dragScale = wrench.dragTotal / (speed || 1);
  const passive = vec3(
    -air.x * (dragScale + 75 * (1 - Math.abs(controls.yaw))),
    -air.z * liftScale - air.y * dragScale,
    air.y * liftScale - air.z * dragScale
  );
  return vSub(wrench.forceWorld, qRotateVec(quat, passive));
}

/** Midpoint velocity times impulse exactly partitions the discrete kinetic
 * change. Only the fluid force exchanges work with wind. Later authored
 * impulses are measured in order, independently of bonus flags or multipliers.
 */
export function forceWork(
  craft: AircraftState, wrench: WrenchResult, before: Vec3, nonGravityForce: Vec3,
  gravity: Vec3, dt: number
): FlightEnergy {
  const midpoint = vLerp(before, craft.vel, 0.5);
  const powered = poweredForce(craft, wrench, before);
  const fluid = vSub(nonGravityForce, powered);
  const wind = craft.flowSample.velocity;
  const scale = dt / craft.mass;
  return {
    kineticDelta: kinetic(craft.vel) - kinetic(before),
    gravity: vDot(gravity, midpoint) * dt,
    wind: vDot(fluid, wind) * scale,
    aerodynamics: vDot(fluid, vSub(midpoint, wind)) * scale,
    thrust: vDot(powered, midpoint) * scale,
    moonAssist: 0, oberthAssist: 0, constraints: 0,
  };
}
