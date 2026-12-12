import { CHORUS } from '../sim/chorus';
import { clamp } from '../sim/math';
import { spaceBlend } from '../sim/passage';
import type { AircraftState } from '../sim/types';

/** Main nozzle light follows the drive. CHORUS relies on trim jets in
 * orbit. Inertial drift, however fast, cannot light the main exhaust. */
export function drivePlume(craft: AircraftState): number {
  if (craft.decohered) return 0;
  const drive = clamp(craft.controls.throttle + (craft.aero.boostLevel ?? 0) * 0.45, 0, 1.45);
  return craft.id === CHORUS ? drive * (1 - spaceBlend(craft.pos.y)) : drive;
}

/**
 * Give external aircraft a separate near plane outside the instrument hood.
 * In a perspective pass clip.w is forward depth, so its reciprocal is
 * available even for the custom plume shader. Keep the mirror's existing
 * 2.5 m near plane, the pilot's 8 cm plane, shadows and transforms intact.
 */
export const CANOPY_CLEARANCE = 1.75;

export function clipAirframe(shader: { fragmentShader: string }): void {
  shader.fragmentShader = shader.fragmentShader.replace(/void\s+main\s*\(\s*\)\s*\{/,
    '$&\n  if (gl_FragCoord.w > 1.0 / ' + CANOPY_CLEARANCE + ') discard;');
}
