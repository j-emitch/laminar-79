import type { WrenchResult } from './aero';
import { vDot, vLerp, vSub, type Vec3 } from './math';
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

/** Midpoint velocity times impulse exactly partitions the discrete kinetic
 * change. Only the fluid force exchanges work with wind. Later authored
 * impulses are measured in order, independently of bonus flags or multipliers.
 */
export function forceWork(
  craft: AircraftState, wrench: WrenchResult, before: Vec3, nonGravityForce: Vec3,
  gravity: Vec3, dt: number
): FlightEnergy {
  const midpoint = vLerp(before, craft.vel, 0.5);
  const powered = wrench.poweredWorld;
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
