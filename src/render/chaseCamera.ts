import { onFootprint, sweepColumn } from '../sim/surface/columnProfile';
import type { ResolvedParkourPiece, WorldOBB } from '../sim/surface/parkourTypes';

type Point = { x: number; y: number; z: number };

// Leave room for the near plane at the corners of a wide frame.
const RADIUS = 0.23;
const columnHit = { hit: false, toi: 1, nx: 0, ny: 0, nz: 0, penetration: 0 };

/** Fraction of the shoulder-to-camera segment before an expanded block. */
function clearFraction(origin: Point, dx: number, dy: number, dz: number, box: WorldOBB): number {
  const ox = origin.x - box.cx;
  const oz = origin.z - box.cz;
  const sy = origin.y - box.cy;
  const hy = box.hy + RADIUS;
  if (Math.min(sy, sy + dy) > hy || Math.max(sy, sy + dy) < -hy) return 1;
  const sx = ox * box.rx + oz * box.rz;
  const sz = ox * box.fx + oz * box.fz;
  const vx = dx * box.rx + dz * box.rz;
  const vz = dx * box.fx + dz * box.fz;
  const hx = box.hx + RADIUS;
  const hz = box.hz + RADIUS;
  if (Math.abs(sx) > hx + Math.abs(vx) || Math.abs(sz) > hz + Math.abs(vz)) return 1;

  if (box.profile) {
    if (!sweepColumn(box.profile, box, sx, sy - RADIUS, sz, vx, dy, vz,
      RADIUS, 2 * RADIUS, columnHit)) return 1;
    if (columnHit.toi === 0 && (Math.abs(sy + .2 * dy) > hy ||
      !onFootprint(box, sx + .2 * vx, sz + .2 * vz, RADIUS))) return 1;
    return columnHit.toi;
  }

  // The vertical and two local horizontal slabs must overlap at the
  // same point on the segment. Do not treat a chimney as one solid box.
  let enter = 0;
  let exit = 1;
  for (let axis = 0; axis < 3; axis++) {
    const s = axis === 0 ? sx : axis === 1 ? sy : sz;
    const v = axis === 0 ? vx : axis === 1 ? dy : vz;
    const h = axis === 0 ? hx : axis === 1 ? hy : hz;
    if (Math.abs(v) < 1e-6) {
      if (Math.abs(s) > h) return 1;
      continue;
    }
    const a = (-h - s) / v;
    const b = (h - s) / v;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (exit <= enter) return 1;
  }
  // A wall can brush the shoulder during a kick. Let the lens move
  // away from it instead of pinning the camera to the back of the head.
  if (enter === 0 && exit < 0.2) return 1;
  return enter;
}

/** The camera starts behind the pilot. Orbit on the opposite arc during
 * a wall kick so both the pilot's gaze and the camera clear the wall.
 * Mirror just the half-turn, preserving the player's live view input. */
export function chaseYaw(yaw: number, previous: number, current: number, alpha: number): number {
  return yaw + 2 * (previous + (current - previous) * alpha);
}

/** Retract before walls and ease the boom out again as the runner clears them. */
export class ChaseCamera {
  private fraction = 1;

  reset(): void {
    this.fraction = 1;
  }

  constrain(
    origin: Point,
    camera: Point,
    pieces: readonly ResolvedParkourPiece[],
    dt: number
  ): void {
    const dx = camera.x - origin.x;
    const dy = camera.y - origin.y;
    const dz = camera.z - origin.z;
    let limit = 1;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (piece.kind === 'vine_anchor' || piece.kind === 'thermal_vent') continue;
      const extras = piece.extraObbs;
      if (extras.length === 0) {
        limit = Math.min(limit, clearFraction(origin, dx, dy, dz, piece.obb));
      } else {
        for (let j = 0; j < extras.length; j++) {
          limit = Math.min(limit, clearFraction(origin, dx, dy, dz, extras[j]));
        }
      }
    }
    const extension = 1 - Math.exp(-Math.max(0, dt) * 8);
    this.fraction = Math.min(limit, this.fraction + (1 - this.fraction) * extension);
    if (this.fraction > .999) this.fraction = 1;
    if (this.fraction === 1) return;
    const t = this.fraction;
    const lift = Math.max(0, 1 - t * 1.85);
    camera.x = origin.x + dx * t;
    camera.y = origin.y + dy * t + 1.02 * lift * lift;
    camera.z = origin.z + dz * t;
  }
}
