import type { SweptOBBHit } from '../parkourEngine';
import type { WorldOBB } from './parkourTypes';

/** One counterclockwise edge in the horizontal plane of a course piece.
 * The outward normal is (nx,nz) and the tangent is (-nz,nx). */
export interface ColumnEdge {
  readonly x: number;
  readonly z: number;
  readonly nx: number;
  readonly nz: number;
  readonly length: number;
}

export const COLUMN_RIM = .49;

export function columnProfile(width: number, depth: number): readonly ColumnEdge[] {
  const x = COLUMN_RIM * width, z = COLUMN_RIM * depth;
  const points = [[x, 0], [x/2, z], [-x/2, z], [-x, 0], [-x/2, -z], [x/2, -z]];
  return points.map(([u, v], i) => {
    const [a, b] = points[(i + 1) % points.length];
    const length = Math.hypot(a-u, b-v);
    return { x: u, z: v, nx: (b-v)/length, nz: (u-a)/length, length };
  });
}

/** Signed distance from a local point to the nearest rim segment. The
 * segment endpoints give a round contact at each corner of the prism. */
export function columnDistance(
  edges: readonly ColumnEdge[], x: number, z: number, normal?: { nx: number; nz: number },
): number {
  let outside = false, best = Infinity, nx = 0, nz = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const a = x - e.x, b = z - e.z;
    if (a * e.nx + b * e.nz > 0) outside = true;
    const u = Math.max(0, Math.min(e.length, b * e.nx - a * e.nz));
    const dx = a + e.nz * u, dz = b - e.nx * u;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) {
      best = d2;
      nx = d2 > 1e-16 ? dx : e.nx;
      nz = d2 > 1e-16 ? dz : e.nz;
    }
  }
  const dist = (outside ? 1 : -1) * Math.sqrt(best);
  if (normal) {
    const scale = best > 1e-16 ? 1 / dist : 1;
    normal.nx = nx * scale;
    normal.nz = nz * scale;
  }
  return dist;
}

export function onFootprint(box: WorldOBB, x: number, z: number, pad: number): boolean {
  if (Math.abs(x) > box.hx + pad || Math.abs(z) > box.hz + pad) return false;
  return !box.profile || columnDistance(box.profile, x, z) <= pad;
}

export function columnExit(edges: readonly ColumnEdge[], x: number, z: number, dx: number, dz: number) {
  let end = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const dot = e.nx * dx + e.nz * dz;
    if (dot > 1e-6) end = Math.min(end, ((e.x-x)*e.nx + (e.z-z)*e.nz) / dot);
  }
  return Math.max(0, end);
}

/** Continuous contact with the actual column. Clip the step to its
 * vertical overlap, then test each flat side and each circular corner
 * of the capsule-expanded outline. All positions are local to the box. */
export function sweepColumn(
  edges: readonly ColumnEdge[], box: WorldOBB, x: number, y: number, z: number,
  dx: number, dy: number, dz: number, radius: number, height: number, out: SweptOBBHit,
): boolean {
  out.hit = false;
  const top = box.hy, bottom = -box.hy - height;
  if (y >= top && y + dy >= top || y <= bottom && y + dy <= bottom) return false;
  if (Math.abs(x) > box.hx + radius + Math.abs(dx) || Math.abs(z) > box.hz + radius + Math.abs(dz)) return false;
  const start = y > top ? (top-y)/dy : y < bottom ? (bottom-y)/dy : 0;
  const end = dy === 0 ? 1 : Math.min(1, ((dy > 0 ? top : bottom) - y) / dy);
  const dist = columnDistance(edges, x + start*dx, z + start*dz, out);
  let nx = out.nx, nz = out.nz, ny = 0, penetration = 0, t = start;
  if (dist <= radius) {
    if (start > 0) {
      ny = dy < 0 ? 1 : -1;
      nx = nz = 0;
    } else {
      // Use the same small step-on tolerance as the rectangular platforms.
      penetration = radius - dist;
      if (top-y <= penetration || (top-y <= .35 && top-y <= penetration + .08)) {
        penetration = top-y;
        ny = 1;
        nx = nz = 0;
      }
      if (y-bottom < penetration) {
        penetration = y-bottom;
        ny = -1;
        nx = nz = 0;
      }
      if (dx*nx + dy*ny + dz*nz > 1e-6 && penetration < .04) return false;
    }
  } else {
    const speed2 = dx*dx + dz*dz;
    if (speed2 < 1e-16) return false;
    t = Infinity;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const a = x - e.x, b = z - e.z;
      const speed = dx*e.nx + dz*e.nz;
      if (speed < -1e-10) {
        const hit = (radius - a*e.nx - b*e.nz) / speed;
        if (hit >= start && hit <= end && hit < t) {
          const along = (b + hit*dz)*e.nx - (a + hit*dx)*e.nz;
          if (along >= 0 && along <= e.length) {
            t = hit;
            nx = e.nx;
            nz = e.nz;
          }
        }
      }
      const dot = a*dx + b*dz;
      if (dot >= 0 || radius <= 0) continue;
      const disc = dot*dot - speed2*(a*a + b*b - radius*radius);
      if (disc <= 0) continue;
      const corner = (-dot - Math.sqrt(disc)) / speed2;
      if (corner >= start && corner <= end && corner < t) {
        t = corner;
        nx = (a + t*dx) / radius;
        nz = (b + t*dz) / radius;
      }
    }
    if (t > end) return false;
  }
  out.hit = true;
  out.toi = t;
  out.penetration = penetration;
  out.nx = nx * box.rx + nz * box.fx;
  out.ny = ny;
  out.nz = nx * box.rz + nz * box.fz;
  return true;
}
