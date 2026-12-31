import type { ResolvedParkourPiece } from './parkourTypes';
import type { OnFootState } from '../vehicleMode';
import { lerp, smoothstep, type Vec3 } from '../math';
import {
  THIN_ICE_SEGMENTS, THIN_ICE_SKIRT_DEPTH, THIN_ICE_SKIRT_FLARE,
  thinIceEdgeRadius, thinIceRadius, thinIceSurfaceY, type WorldInteractable,
} from '../worldInteractions';

/** Let the rig lift the visor out of the water on an ice pull-up. Raising
 * the eye floor to the waterline early jolts the first mantle frame. */
export function firstPersonFloorY(body: Readonly<OnFootState>): number {
  if (body.swimming || (body.ledgeGrabActive && body.surfaceKind === 'ice')) return body.groundHeight;
  return Math.max(body.groundHeight, body.waterHeight > -900 ? body.waterHeight : -900);
}

/** Keep the surface stroke above the chop and descend with the shoulders
 * before the swimmer disappears through an opaque reflection. */
export function swimChaseY(above: number, feetY: number, waterY: number, groundY: number, waveHeight: number): number {
  const dive = smoothstep(1.01, 1.58 + Math.max(0, waveHeight - .12), waterY - feetY);
  return lerp(above, Math.max(groundY + .4, feetY + 1.14), dive);
}

/** Retract a diving camera along its sightline before releasing the
 * normal overhead lift. Preserve the lift near the hull or when there
 * is too little room behind the swimmer for a safe chase view. */
export function swimCraftLift(
  lens: Vec3, body: Readonly<Vec3>, waterY: number,
  craft: Readonly<{ x: number; z: number; halfSpan: number; foreLength: number; aftLength: number }>
): number {
  const depth = waterY - body.y;
  if (depth <= .65) return 1;
  // Cover the entire wing sweep and deployed hardware on all four craft.
  const radius = Math.max(craft.halfSpan, craft.foreLength, craft.aftLength) + .36;
  let margin = Math.hypot(lens.x - craft.x, lens.z - craft.z) - radius;
  if (margin < .8) {
    const room = Math.hypot(body.x - craft.x, body.z - craft.z) - radius - .35;
    const dx = body.x - lens.x, dz = body.z - lens.z;
    const distance = Math.hypot(dx, dz);
    if (room > 1.5 && room < distance) {
      // Start retracting before releasing the lift, even beside long bows.
      const pull = (1 - room / distance) * smoothstep(1.5, 2.14, room)
        * (1 - smoothstep(.25, .8, margin)) * smoothstep(.65, .95, depth);
      lens.x += dx * pull;
      lens.z += dz * pull;
      margin = Math.hypot(lens.x - craft.x, lens.z - craft.z) - radius;
    }
  }
  return 1 - smoothstep(0, .34, margin) * smoothstep(.77, 1.4, depth);
}

/** Project the swimmer onto the nearest part of the scalloped rim. The
 * closest point may be on an adjacent segment at a concave bend. */
export function thinIceLipAt(
  x: number, feetY: number, z: number, patches: readonly WorldInteractable[],
  out: { x: number; z: number; nx: number; nz: number; gap: number }
): WorldInteractable | null {
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (!p.active || p.fractureState === 'ruptured') continue;
    const below = thinIceSurfaceY(p) - feetY;
    if (below > 2.06 || below < .24) continue;
    const dx = x - p.pos.x, dz = z - p.pos.z;
    const distance = Math.hypot(dx, dz);
    if (distance < p.interactRadius * .82 || distance > p.interactRadius * 1.17 + 1.9) continue;
    const angle = Math.atan2(dz, dx);
    if (distance <= thinIceEdgeRadius(p, angle) + .48) continue;
    const stride = Math.PI * 2 / THIN_ICE_SEGMENTS;
    let a = (Math.floor(angle / stride - .5) - 1.5) * stride;
    let r = thinIceRadius(p, a);
    let ax = r * Math.cos(a), az = r * Math.sin(a);
    let best = Infinity;
    for (let j = 0; j < 5; j++) {
      a += stride;
      r = thinIceRadius(p, a);
      const bx = r * Math.cos(a), bz = r * Math.sin(a);
      const ex = bx - ax, ez = bz - az;
      const t = Math.max(0, Math.min(1, ((dx - ax) * ex + (dz - az) * ez) / (ex * ex + ez * ez)));
      const hx = ax + t * ex, hz = az + t * ez;
      const nx = dx - hx, nz = dz - hz;
      const d = nx * nx + nz * nz;
      if (d < best) {
        best = d;
        out.x = p.pos.x + hx;
        out.z = p.pos.z + hz;
        out.gap = Math.sqrt(d);
        out.nx = nx / out.gap;
        out.nz = nz / out.gap;
      }
      ax = bx;
      az = bz;
    }
    if (out.gap <= 1.5) return p;
  }
  return null;
}

/**
 * Highest safe plane under a floating deck. Ease into the clearance over
 * the last two metres of approach so the swimmer ducks before the helmet
 * reaches the lip. The trailing camera can sample the same envelope.
 */
export function swimCeilingAt(
  x: number, feetY: number, z: number,
  pieces: readonly ResolvedParkourPiece[], reach: number,
  patches?: readonly WorldInteractable[]
): number {
  let ceiling = Infinity;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (piece.kind === 'vine_anchor' || piece.kind === 'thermal_vent') continue;
    const walls = piece.extraObbs;
    for (let j = 0; j < (walls.length || 1); j++) {
      const box = walls.length ? walls[j] : piece.obb;
      const bottom = box.cy - box.hy;
      if (bottom <= feetY || bottom > feetY + 4 || bottom >= ceiling) continue;
      const x0 = x - box.cx;
      const z0 = z - box.cz;
      const dx = Math.abs(x0 * box.rx + z0 * box.rz) - box.hx;
      const dz = Math.abs(x0 * box.fx + z0 * box.fz) - box.hz;
      const gap = Math.max(0, Math.max(dx, dz) - reach);
      if (gap < 2) ceiling = Math.min(ceiling, bottom + gap * gap);
    }
  }
  // Surface swimmers can hold at the lip. Ease the swimmer and camera
  // beneath the flared skirt once diving, and release both in open water.
  if (patches) for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (!p.active || p.fractureState === 'ruptured') continue;
    const top = thinIceSurfaceY(p);
    if (top - feetY > 4.6) continue;
    const dx = x - p.pos.x, dz = z - p.pos.z;
    const distance = Math.hypot(dx, dz);
    if (distance > p.interactRadius * 1.25 + reach + 3) continue;
    const radius = thinIceEdgeRadius(p, Math.atan2(dz, dx));
    const gap = Math.max(0, (distance - radius * THIN_ICE_SKIRT_FLARE - reach) * .7);
    const surface = distance > radius + .48 ? Math.max(0, feetY - top + 2.10) : 0;
    if (gap < 2) ceiling = Math.min(ceiling, top - THIN_ICE_SKIRT_DEPTH + gap * gap + 4 * surface * surface);
  }
  return ceiling;
}
