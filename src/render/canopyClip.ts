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
