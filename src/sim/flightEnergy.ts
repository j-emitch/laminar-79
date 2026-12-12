import type { WrenchResult } from './aero';
import { vDot, vLen, vLerp, vSub, type Vec3 } from './math';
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

/** Diagnostics are not additive channels. Wake work is part of wind work.
 * Powered impulse magnitude also catches thrust normal to flight and burns
 * whose positive and negative work would cancel over a maneuver. */
export interface FlightReceipt extends FlightEnergy {
  seconds: number; // duration of the integrated impulse
  horizontalWind: number; // J/kg per tick from horizontal air motion alone
  wakeWork: number; // J/kg per tick, including signed foreign-wake work on individual strips
  poweredImpulse: number; // m/s per tick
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
): FlightReceipt {
  const midpoint = vLerp(before, craft.vel, 0.5);
  const powered = wrench.poweredWorld;
  const fluid = vSub(nonGravityForce, powered);
  const wind = craft.flowSample.velocity;
  const scale = dt / craft.mass;
  // Split F · v into F · u and F · (v - u) at each actual force sample.
  // The differential cancels in the total. It cannot create air work.
  const strip = wrench.stripPower;
  const horizontal = strip ? strip.horizontal * strip.exposure : 0;
  const correction = strip ? horizontal + strip.vertical * strip.exposure : 0;
  const wake = craft.flowSample.foreignWake ? vDot(fluid, craft.flowSample.foreignWake) : 0;
  return {
    seconds: dt,
    kineticDelta: kinetic(craft.vel) - kinetic(before),
    gravity: vDot(gravity, midpoint) * dt,
    poweredImpulse: vLen(powered) * scale,
    wakeWork: (wake + (strip ? strip.wake * strip.exposure : 0)) * scale,
    horizontalWind: (fluid.x * wind.x + fluid.z * wind.z + horizontal) * scale,
    wind: (vDot(fluid, wind) + correction) * scale,
    aerodynamics: (vDot(fluid, vSub(midpoint, wind)) - correction) * scale,
    thrust: vDot(powered, midpoint) * scale,
    moonAssist: 0, oberthAssist: 0, constraints: 0,
  };
}
