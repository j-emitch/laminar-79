import * as THREE from 'three';
import type { WorldOBB } from '../sim/surface/parkourTypes';
import { signRects, type SignRect } from './fieldSigns';

export type Point = [number, number, number];
export type Paint = number | { color: number; light: number; pulse: number };
export const lamp = (color: number, light = 0.42, pulse = 0): Paint => ({ color, light, pulse });
// Beacon amplitude occupies [0,.62]. Reserve [.8,1] for starter lamps,
// encoding up to two seconds of delay in the existing finish attribute.
export const timingLens = (color: number, delaySec: number): Paint =>
  lamp(color, .10, .8 + .1 * Math.max(0, Math.min(2, delaySec)));
export const graphite = 0x27323c;
export const steel = 0x697982;
export const alloy = 0xc2c7bf;
export const black = 0x141f26;
export const brass = 0xc2844b;

export function plus(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function axes(a: Point, b: Point): [THREE.Vector3, THREE.Vector3] {
  const up = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
  const right = Math.abs(up.z) < 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  right.cross(up).normalize();
  return [right, new THREE.Vector3().crossVectors(up, right)];
}

function offset(u: THREE.Vector3, v: THREE.Vector3, x: number, y: number): Point {
  return [u.x * x + v.x * y, u.y * x + v.y * y, u.z * x + v.z * y];
}

/**
 * Write indexed hard-edged faces straight into a shared draw. All parts and
 * printed markings use the same material. No per-bolt Mesh or temporary
 * BufferGeometry, and each UV island has a gutter for oblique mip sampling.
 */
export class FieldGeometry {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly finish: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];
  private readonly ink = new THREE.Color();
  private origin: Point = [0, 0, 0];
  private rx = 1;
  private rz = 0;
  private fx = 0;
  private fz = 1;
  private mirrored = false;

  get indexCount() { return this.indices.length; }

  /** Dock signs use the same yaw and water-facing +Z as the ramp profile. */
  at(x: number, y: number, z: number, yaw: number) {
    this.origin = [x, y, z];
    this.rx = this.fz = Math.cos(yaw);
    this.fx = Math.sin(yaw);
    this.rz = -this.fx;
    this.mirrored = false;
  }

  /** Local +Z faces the approach. For equipment, +X extends outboard. */
  frame(wall: WorldOBB, outboard = 0, along = 0) {
    this.origin = [
      wall.cx + wall.rx * wall.hx * outboard + wall.fx * along,
      wall.cy + wall.hy,
      wall.cz + wall.rz * wall.hx * outboard + wall.fz * along,
    ];
    this.rx = wall.rx * (outboard || 1);
    this.rz = wall.rz * (outboard || 1);
    this.fx = wall.fx;
    this.fz = wall.fz;
    this.mirrored = outboard < 0;
  }

  private vertex(p: Point, u: number, v: number, shade: number) {
    this.positions.push(
      this.origin[0] + this.rx * p[0] + this.fx * p[2],
      this.origin[1] + p[1],
      this.origin[2] + this.rz * p[0] + this.fz * p[2],
    );
    // Keep dark linear paint gradients, and resolve the atlas to better
    // than 1/64 texel, with ten bytes per vertex for both attributes.
    const scale = 65535 * shade;
    this.colors.push(Math.round(this.ink.r * scale), Math.round(this.ink.g * scale), Math.round(this.ink.b * scale));
    this.uvs.push(Math.round(u * (65535 / 1024)), 65535 - Math.round(v * (65535 / 1024)));
  }

  face(a: Point, b: Point, c: Point, d: Point | null, paint: Paint, tile: SignRect = 'solid', flip = false) {
    const [x, y, w, h] = signRects[tile];
    const left = x + (flip ? w - 1 : 1), right = x + (flip ? 1 : w - 1);
    const color = typeof paint === 'number' ? paint : paint.color;
    this.ink.setHex(color);
    const power = typeof paint === 'number' ? 0 : paint.light;
    const pulse = typeof paint === 'number' ? 0 : paint.pulse;
    // Pack emission, roughness, metalness and beacon response. Keep printed
    // letters matte at grazing angles while glass and brass take sky glints.
    const metal = color === brass || color === alloy || color === steel;
    const lens = tile === 'glass' || tile === 'cell' || tile === 'lens';
    const plated = tile === 'socket' || tile === 'drain' || tile === 'hatch' || tile === 'web';
    const rough = tile === 'fabric' ? 226 : lens ? 66 : metal ? 108 : plated ? 127 : tile === 'solid' ? 145 : 171;
    const metallic = tile === 'fabric' ? 0 : lens ? 71 : metal ? 166 : plated || tile === 'metal' ? 92 : 23;
    for (let n = 0; n < (d ? 4 : 3); n++) {
      this.finish.push(Math.round(power * 255), rough, metallic, Math.round(pulse * 255));
    }
    const shade = tile === 'solid' && a[1] < c[1] && !power ? 0.84 : 1;
    const i = this.positions.length / 3;
    this.vertex(a, left, y + h - 1, shade);
    this.vertex(b, right, y + h - 1, shade);
    this.vertex(c, right, y + 1, 1);
    this.indices.push(i, i + 1, i + 2);
    if (d) {
      this.vertex(d, left, y + 1, 1);
      this.indices.push(i, i + 2, i + 3);
    }
  }

  /** Vertical face in XY, centered at p. */
  front([x, y, z]: Point, w: number, h: number, paint: Paint, tile?: SignRect) {
    const l = x - w / 2, r = x + w / 2, b = y - h / 2, t = y + h / 2;
    this.face([l, b, z], [r, b, z], [r, t, z], [l, t, z], paint, tile, this.mirrored);
  }

  /** Horizontal plate. The optional quarter turn aligns long fittings with a deck. */
  top([x, y, z]: Point, w: number, d: number, paint: Paint, tile: SignRect, along = false) {
    const l = x - w / 2, r = x + w / 2, f = z + d / 2, n = z - d / 2;
    if (along) this.face([r, y, f], [r, y, n], [l, y, n], [l, y, f], paint, tile);
    else this.face([l, y, f], [r, y, f], [r, y, n], [l, y, n], paint, tile);
  }

  /** Make print read normally from either side of a +Z-facing wall. */
  side([x, y, z]: Point, w: number, h: number, paint: Paint, tile?: SignRect, flip = false) {
    const span = x < 0 ? -w / 2 : w / 2, b = y - h / 2, t = y + h / 2;
    this.face([x, b, z + span], [x, b, z - span], [x, t, z - span], [x, t, z + span], paint, tile, flip !== this.mirrored);
  }

  box([x, y, z]: Point, w: number, h: number, d: number, paint: Paint, tile?: SignRect) {
    const l = x - w / 2, r = x + w / 2, b = y - h / 2, t = y + h / 2;
    const f = z + d / 2, n = z - d / 2;
    this.front([x, y, f], w, h, paint, tile);
    this.front([x, y, n], w, h, paint, tile);
    this.side([l, y, z], d, h, paint, tile);
    this.side([r, y, z], d, h, paint, tile);
    this.face([l, t, f], [r, t, f], [r, t, n], [l, t, n], paint, tile);
    this.face([l, b, f], [r, b, f], [r, b, n], [l, b, n], paint);
  }

  beam(a: Point, b: Point, width: number, depth: number, paint: Paint) {
    const [u, v] = axes(a, b);
    const ring = [
      offset(u, v, -width / 2, -depth / 2), offset(u, v, width / 2, -depth / 2),
      offset(u, v, width / 2, depth / 2), offset(u, v, -width / 2, depth / 2),
    ];
    const lo = ring.map(p => plus(a, p)), hi = ring.map(p => plus(b, p));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.face(lo[i], lo[j], hi[j], hi[i], paint);
    }
    this.face(lo[0], lo[1], lo[2], lo[3], paint);
    this.face(hi[0], hi[1], hi[2], hi[3], paint);
  }

  pipe(a: Point, b: Point, radius: number, paint: Paint, count = 8, end = radius, closed = true) {
    const [u, v] = axes(a, b);
    const lo: Point[] = [], hi: Point[] = [];
    for (let i = 0; i < count; i++) {
      const t = Math.PI * 2 * i / count, c = Math.cos(t), s = Math.sin(t);
      lo.push(plus(a, offset(u, v, c * radius, s * radius)));
      if (end > 0) hi.push(plus(b, offset(u, v, c * end, s * end)));
    }
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      // Resolve tapered tips to an actual point. Omitting the top cap and
      // duplicate corner keeps the icicle facets free of zero-area triangles.
      if (end > 0) this.face(lo[i], lo[j], hi[j], hi[i], paint);
      else this.face(lo[i], lo[j], b, null, paint);
      if (closed && i > 0 && i < count - 1) {
        this.face(lo[0], lo[i], lo[j], null, paint);
        if (end > 0) this.face(hi[0], hi[i], hi[j], null, paint);
      }
    }
  }

  wire(a: Point, b: Point, diameter: number, paint: Paint = black) {
    // On fine cord the original four-sided and lighter three-sided profiles
    // have the same mean projected width when their perimeters agree.
    const sides = diameter <= .1 ? 3 : 4;
    const radius = diameter * (sides === 3 ? .544 : .5);
    this.pipe(a, b, radius, paint, sides, radius, false);
  }

  lead(a: Point, b: Point, sag: number, paint: Paint = black) {
    let prev = a;
    const segments = sag <= .8 ? 4 : 6;
    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      const next: Point = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t - 4 * t * (1 - t) * sag,
        a[2] + (b[2] - a[2]) * t,
      ];
      this.wire(prev, next, 0.052, paint);
      prev = next;
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setIndex(this.indices);
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('uv', new THREE.Uint16BufferAttribute(this.uvs, 2, true));
    g.setAttribute('color', new THREE.Uint16BufferAttribute(this.colors, 3, true));
    g.setAttribute('aFieldFinish', new THREE.Uint8BufferAttribute(this.finish, 4, true));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}
