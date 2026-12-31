import type { Vec3 } from '../sim/math';
import type { ResolvedParkourPiece, WorldOBB } from '../sim/surface/parkourTypes';

// The clew reaches 2.05 m from the mast. Include the rail, eased cloth
// and flutter. Allow room at the bow for the board, and aft for the sheet.
const CHORD = 2.12;
const BEAM = .30;
const REACH = CHORD + BEAM;
const PIN_OFFSET = .37;
const HALF_BEAM = .39;
const BOW = 1.30;

class RigWall {
  active = false;
  u = 0;
  v = 0;
  side = 0;
  end = 0;
  nx = 0;
  nz = 0;

  constructor(readonly box: WorldOBB) {}

  // Separating axes of the wall and the long rail, in wall coordinates.
  // Keep a separating plane for the boom too. The boat and its sail must
  // pass on the same side of the corner, even during a tight turn.
  fit(sin: number, cos: number): boolean {
    const { box, u, v } = this;
    const a = sin * box.rx + cos * box.rz;
    const c = sin * box.fx + cos * box.fz;
    const su = Math.sign(u), sv = Math.sign(v);
    const side = this.side + Math.min(-BOW * a * su, CHORD * a * su);
    const end = this.end + Math.min(-BOW * c * sv, CHORD * c * sv);
    const offset = u * c - v * a;
    const rail = Math.abs(offset) - box.hx * Math.abs(c) - box.hz * Math.abs(a);
    if (side >= end && side >= rail) {
      this.nx = su;
      this.nz = 0;
    } else if (end >= rail) {
      this.nx = 0;
      this.nz = sv;
    } else {
      this.nx = Math.sign(offset) * c;
      this.nz = -Math.sign(offset) * a;
    }
    return Math.max(side, end, rail) >= HALF_BEAM;
  }
}

/** Articulate the board about the existing rider contact point. Keep the
 * chimney rideable without enlarging the simulation's collision capsule. */
export class RigClearance {
  private readonly walls: RigWall[] = [];
  private gap = Infinity;
  private heldHeading = NaN;

  setPieces(pieces: readonly ResolvedParkourPiece[]): void {
    this.walls.length = 0;
    this.gap = Infinity;
    this.heldHeading = NaN;
    for (const piece of pieces) {
      if (!piece.isWallRunnable) continue;
      if (piece.extraObbs.length) {
        for (const box of piece.extraObbs) this.walls.push(new RigWall(box));
      } else this.walls.push(new RigWall(piece.obb));
    }
  }

  private fits(angle: number): boolean {
    const sin = Math.sin(angle), cos = Math.cos(angle);
    let fits = true;
    for (let i = 0; i < this.walls.length; i++) {
      const wall = this.walls[i];
      if (wall.active && !wall.fit(sin, cos)) fits = false;
    }
    return fits;
  }

  private project(angle: number): number {
    if (this.fits(angle)) return angle;
    // In a bend the two wall constraints can overlap. Bracket the first
    // orientation that clears *all* faces, then refine it to within .02°.
    const step = Math.PI / 36;
    for (let i = 1; i <= 36; i++) {
      let turn = i * step;
      if (!this.fits(angle + turn)) {
        turn = -turn;
        if (!this.fits(angle + turn)) continue;
      }
      let blocked = turn - Math.sign(turn) * step;
      for (let j = 0; j < 8; j++) {
        const mid = (blocked + turn) / 2;
        if (this.fits(angle + mid)) turn = mid;
        else blocked = mid;
      }
      angle += turn;
      break;
    }
    // Restore the planes for the selected orientation.
    this.fits(angle);
    return angle;
  }

  measure(centre: Vec3, desired: number, dt: number): number {
    // Preserve the last tangent across a head-on turn. Steer back to the
    // sailing direction as the stern clears the end of the wall.
    let heading = desired;
    if (Number.isFinite(this.heldHeading)) {
      const delta = desired - this.heldHeading;
      const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
      const step = 6 * dt;
      if (Math.abs(turn) > step) heading = this.heldHeading + Math.sign(turn) * step;
    }
    this.gap = Infinity;
    for (let i = 0; i < this.walls.length; i++) {
      const wall = this.walls[i], b = wall.box;
      wall.active = false;
      if (centre.y >= b.cy + b.hy || centre.y + 4.7 <= b.cy - b.hy) continue;
      const x = centre.x - b.cx, z = centre.z - b.cz;
      wall.u = x * b.rx + z * b.rz;
      wall.v = x * b.fx + z * b.fz;
      wall.side = Math.abs(wall.u) - b.hx;
      wall.end = Math.abs(wall.v) - b.hz;
      const gap = Math.max(wall.side, wall.end) - PIN_OFFSET;
      this.gap = Math.min(this.gap, gap);
      wall.active = gap < REACH;
    }
    if (!this.roomToTack) heading = this.project(heading);
    this.heldHeading = heading === desired ? NaN : heading;
    return heading;
  }

  get roomToTack(): boolean { return this.gap >= REACH; }

  brace(heel: number, pitch: number): number {
    if (!this.roomToTack) return 1;
    const sweep = 4.5 * Math.hypot(heel, pitch) + .6;
    return Math.max(0, 1 - (this.gap - REACH) / sweep);
  }

  sheet(pin: Vec3, heading: number, target: number): number {
    if (this.roomToTack) return target;
    const sin = Math.sin(heading), cos = Math.cos(heading);
    for (let i = 0; i < this.walls.length; i++) {
      const wall = this.walls[i];
      if (!wall.active) continue;
      const { box: b, nx, nz } = wall;
      const ax = nx * b.rx + nz * b.fx, az = nx * b.rz + nz * b.fz;
      const gap = (pin.x - b.cx) * ax + (pin.z - b.cz) * az - b.hx * Math.abs(nx) - b.hz * Math.abs(nz);
      if (gap >= REACH || gap < BEAM) continue;
      // Both the pin and clew must clear this plane. Every interval includes
      // straight aft, so clipping to one face preserves earlier constraints.
      const centre = Math.atan2(cos * ax - sin * az, sin * ax + cos * az);
      const limit = Math.acos((BEAM - gap) / CHORD);
      target = Math.max(centre - limit, Math.min(centre + limit, target));
    }
    return target;
  }
}
