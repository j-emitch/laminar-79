import type { Vec3 } from '../math';
import { createSweptOBBHit, sweepCapsuleVsOBB } from '../parkourEngine';
import type { ResolvedParkourPiece } from './parkourTypes';

// A rider leaning out from the centre of a board still fits between the
// two faces of a chimney. A slight lip can be ridden up onto a deck.
const RIDER_RADIUS = 0.71;
const STEP_UP = 0.20;
const SKIN = 0.002;

/** Keep board and sail impacts on the same walls the runner can kick off.
 * Sweep the proposed motion, then consume its remaining tangent along the
 * face. The result lives on the engine's reusable solver. */
export class BoardContacts {
  private readonly hit = createSweptOBBHit();
  private clearTime = 1;
  carve = false;
  turn = 0;

  reset(): void {
    this.clearTime = 1;
  }

  resolve(
    pieces: readonly ResolvedParkourPiece[], from: Vec3, pos: Vec3, vel: Vec3,
    yaw: number, dt: number
  ): boolean {
    this.carve = false;
    this.turn = 0;
    this.clearTime = Math.min(1, this.clearTime + dt);
    if (!Number.isFinite(from.x + from.y + from.z)) return false;
    let x = from.x, y = from.y, z = from.z;
    let dx = pos.x - x, dy = pos.y - y, dz = pos.z - z;
    let touched = false;
    // Subsequent contacts catch inside corners after sliding along a face.
    for (let pass = 0; pass < 3; pass++) {
      let first = Infinity;
      let nx = 0, nz = 0, depth = 0;
      for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i];
        if (!piece.isLedgeGrabable) continue;
        const faces = piece.extraObbs;
        for (let j = 0; j < (faces.length || 1); j++) {
          const box = faces[j] ?? piece.obb;
          const reach = box.hx + box.hz + RIDER_RADIUS;
          if (Math.abs(x - box.cx) > reach + Math.abs(dx) ||
              Math.abs(z - box.cz) > reach + Math.abs(dz)) continue;
          if (!sweepCapsuleVsOBB(x, y + STEP_UP, z, dx, dy, dz, RIDER_RADIUS,
            1.54, box, this.hit) || this.hit.ny || this.hit.toi >= first) continue;
          first = this.hit.toi;
          nx = this.hit.nx;
          nz = this.hit.nz;
          depth = this.hit.penetration;
        }
      }
      if (first === Infinity) break;
      touched = true;
      x += dx * first + nx * (depth + SKIN);
      y += dy * first;
      z += dz * first + nz * (depth + SKIN);
      const inward = Math.min(0, dx * nx + dz * nz);
      dx = (dx - nx * inward) * (1 - first);
      dz = (dz - nz * inward) * (1 - first);
      dy *= 1 - first;

      const impact = -Math.min(0, vel.x * nx + vel.z * nz);
      vel.x += nx * impact;
      vel.z += nz * impact;
      const along = Math.hypot(vel.x, vel.z);
      // A shallow, fast edge catch trades the inward component for a
      // small slingshot. Pinning the input against the wall cannot repeat it.
      this.carve = this.clearTime >= 0.8 && depth < 0.05 && along >= 12 &&
        impact >= 1.5 && impact <= along * 0.72;
      this.clearTime = 0;
      if (this.carve) {
        const scale = Math.min(1.12, Math.hypot(along, impact) / along + 0.025);
        vel.x *= scale;
        vel.z *= scale;
      }
      // Align progressively. A direct impact brakes without forcing the
      // camera through an arbitrary left/right quarter-turn.
      if (pass === 0 && along > 2 && Math.sin(yaw) * nx + Math.cos(yaw) * nz > 0) {
        const delta = Math.atan2(-vel.x, -vel.z) - yaw;
        const angle = Math.atan2(Math.sin(delta), Math.cos(delta));
        if (Math.abs(angle) < 1.56) this.turn = Math.sign(angle) * Math.min(Math.abs(angle), dt * 4.2);
      }
    }
    if (touched) {
      pos.x = x + dx;
      pos.z = z + dz;
    }
    return touched;
  }
}
