/** Camera-space unit velocity. Project forward tracks rectilinearly. On a
 * beam or aft track the pilot needs the shortest turn toward prograde,
 * even where the ordinary perspective divide would reverse the sign. */
export function projectVelocity(
  x: number, y: number, forward: number, focal: number, halfWidth: number, up: number, down: number,
) {
  if (forward > 0.15) return { x: focal * x / forward, y: -focal * y / forward, edge: false };
  // An exact reciprocal has no preferred turn. Park it at the aft index.
  if (Math.hypot(x, y) < 1e-3) return { x: 0, y: down, edge: true };
  const ratio = Math.max(Math.abs(x) / halfWidth, Math.abs(y) / Math.max(1, y > 0 ? up : down));
  return { x: x / ratio, y: -y / ratio, edge: true };
}
