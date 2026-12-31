import * as THREE from 'three';

type Point = [x: number, y: number, z: number];
type Ring = [...Point, radius: number];
type Species = 'palm' | 'spruce' | 'rainforest';

/**
 * An indexed stem and its sprays share one instance. Opposing corners of
 * each spray tilt around its rachis. The branch can therefore be viewed
 * from below, across the bank and from an aircraft without rotating it
 * toward the observer. The positions along the wood also pin wind motion.
 */
class Tree {
  private positions: number[] = [];
  private normals: number[] = [];
  private height: number[] = [];
  private parts: number[] = [];
  private span: number[] = [];
  private uv: number[] = [];
  private indices: number[] = [];

  constructor(private species: Species, private top: number) {}

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number,
    along = -1, u = 0, v = 0) {
    const n = 1 / Math.max(0.001, Math.hypot(nx, ny, nz));
    this.positions.push(x, y, z);
    this.normals.push(nx * n, ny * n, nz * n);
    this.height.push(Math.min(1, Math.max(0, y / this.top)));
    this.parts.push(along < 0 ? 0 : 1);
    this.span.push(Math.max(0, along));
    this.uv.push(u, v);
  }

  /** A single flared foot, shared intermediate rings and a tapered leader. */
  wood(sides: number, path: Ring[], flute = 0) {
    let lower = 0;
    for (let j = 0; j < path.length; j++) {
      const [x, y, z, radius] = path[j];
      const upper = this.parts.length;
      for (let k = 0; k < sides; k++) {
        const angle = k * Math.PI * 2 / sides;
        const dx = Math.cos(angle), dz = Math.sin(angle);
        const r = j ? radius : radius * (1 + flute * Math.cos(angle * 3));
        this.vertex(x + dx * r, y, z + dz * r, dx, j ? 0.06 : 0.19, dz);
        if (j === 0) continue;
        const k1 = (k + 1) % sides;
        this.indices.push(lower + k, upper + k1, lower + k1);
        if (radius > 0) this.indices.push(lower + k, upper + k, upper + k1);
      }
      lower = upper;
    }
  }

  spray(root: Point, seed: number, azimuth: number, reach: number, rise: number,
    width: number, roll: number, joints = 1, arch = 0) {
    const broad = this.species === 'rainforest';
    const palm = this.species === 'palm';
    const dx = Math.cos(azimuth), dz = Math.sin(azimuth);
    const offset = broad ? (seed & 1) * 0.5 : palm ? 0 : 0.5;
    const center = broad ? 0.25 : 0.75;
    const half = seed & 2 ? -0.25 : 0.25;
    const twist = Math.sin(seed * 2.07);
    if (!palm) {
      // Fold both sides around the actual woody rib, keeping its base in
      // the fork. A spray tapers to a point at each end. A bent rim avoids
      // a rectangular plane even at a very shallow angle to the needles.
      const a = this.parts.length;
      const end = offset + 0.5;
      const t = broad ? 0.57 : 0.52;
      const crown = 0.31 - 0.25 * rise / reach;
      this.vertex(...root, dx * crown, 0.78, dz * crown, 0, offset, center);
      this.vertex(root[0] + dx * reach, root[1] + rise, root[2] + dz * reach,
        dx * (crown + 0.53), 0.73, dz * (crown + 0.53), 1, end, center);
      for (let sign = -1; sign <= 1; sign += 2) {
        const angle = roll - sign * (broad ? 0.31 + twist * 0.22 : 0.48 + twist * 0.18);
        const lateral = sign * Math.cos(angle) * width;
        const fwd = reach * (t + sign * 0.092 * twist);
        const y = root[1] + rise * t + sign * Math.sin(angle) * width;
        const side = sign * 0.46 - Math.sin(roll) * 0.28;
        this.vertex(root[0] + fwd * dx - lateral * dz, y, root[2] + fwd * dz + lateral * dx,
          dx * (crown + 0.29) - dz * side, 0.46, dz * (crown + 0.29) + dx * side,
          t, offset + (end - offset) * t, center + half * sign);
      }
      this.indices.push(a, a + 3, a + 1, a, a + 1, a + 2);
      return;
    }
    for (let j = 0; j <= joints; j++) {
      const t = j / joints;
      const bend = roll + (t - 0.5) * twist * 1.03;
      const c = Math.cos(bend), s = Math.sin(bend);
      const y = root[1] + t * rise + 4 * t * (1 - t) * arch;
      const lateral = t * t * twist * 0.94;
      const radius = width * (j === 0 ? 0.42 : 1);
      const outward = 0.22 + 0.53 * t - 0.22 * rise / reach;
      for (let k = -1; k <= 1; k += 2) {
        const across = lateral + k * c * radius;
        const side = k * 0.42 - s * 0.55;
        this.vertex(
          root[0] + dx * t * reach - dz * across, y + k * s * radius,
          root[2] + dz * t * reach + dx * across,
          dx * outward - dz * side, 0.28 + 0.61 * c + 0.21 * k * s, dz * outward + dx * side,
          t, t * 0.5, center + half * k,
        );
      }
      if (j > 0) {
        const a = this.parts.length - 4;
        this.indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  }

  geometry() {
    const geo = new THREE.BufferGeometry();
    geo.name = this.species;
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('aPart', new THREE.Float32BufferAttribute(this.parts, 1));
    geo.setAttribute('aHFrac', new THREE.Float32BufferAttribute(this.height, 1));
    geo.setAttribute('aLeafStyle', new THREE.Float32BufferAttribute(this.span, 1));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setIndex(this.indices);
    geo.computeBoundingSphere();
    return geo;
  }
}

export function createAlpinePineGeometry(): THREE.BufferGeometry {
  const tree = new Tree('spruce', 24.5);
  tree.wood(6, [[0, -2.6, 0, 1.00], [0, 1.7, 0, 0.51], [0, 10.2, 0, 0.35], [0, 24.5, 0, 0]], 0.17);
  const count = 68;
  // Older boughs hang down, with larger gaps between whorls near the
  // ground. Young shoots close to the leader reach back toward the sun.
  for (let i = 0; i < count; i++) {
    const age = i / (count - 1);
    const height = 5.8 + 17.8 * age + 0.63 * Math.sin(i * 4.3);
    const reach = (0.80 + 4.71 * (1 - age) ** 0.69) * (0.94 + 0.12 * Math.cos(i * 5.8));
    const rise = 0.85 - (1 - age) * (2.85 + 0.82 * Math.sin(i * 1.9));
    const angle = i * 2.39996 + 0.12 * Math.cos(i * 3.1);
    const width = reach * (0.51 + 0.10 * Math.sin(i * 3.5)) + 0.41;
    tree.spray([0, height, 0], i, angle, reach, rise, width, 0.57 * Math.sin(i * 0.87));
  }
  return tree.geometry();
}

export function createCoastalPalmGeometry(near = true): THREE.BufferGeometry {
  const tree = new Tree('palm', 21);
  const root: Point = [2.05, 16.62, 1.25];
  const trunk: Ring[] = [
    [0, -2.4, 0, 0.79], [0.44, 3.45, 0.07, 0.55], [2.18, 12.73, 0.58, 0.37],
  ];
  if (near) trunk.push([2.18, 15.97, 1.18, 0.61]);
  trunk.push([...root, near ? 0.0 : 0.49]);
  tree.wood(near ? 5 : 4, trunk, 0.08);
  const blades = near ? 21 : 12;
  for (let i = 0; i < blades; i++) {
    const age = i / (blades - 1);
    const reach = 2.32 + Math.sin(age * Math.PI) * 5.63 + 0.68 * Math.cos(i * 2.1);
    const rise = 4.81 - age * 10.12 + 0.54 * Math.sin(i);
    const lift = 2.21 + 0.95 * Math.sin(1.7 * i);
    tree.spray(root, i, i * 2.39996, reach, rise, 1.38 + 0.27 * Math.sin(i * 3.71),
      0.81 * Math.cos(i * 1.13), near && i < 17 ? 3 : 2, lift);
  }
  return tree.geometry();
}

export function createRainforestGeometry(emergent: boolean, near: boolean, openStand = false): THREE.BufferGeometry {
  const tree = new Tree('rainforest', emergent ? 37 : 25);
  const base: Ring = emergent ? [0, -4.2, 0, 2.1] : [0, -3.2, 0, 1.28];
  const lead: Point = emergent ? [0.84, 24.6, -0.8] : [-0.9, 14.1, 0.42];
  let index = emergent ? 73 : 41;
  function fork(origin: Point, bearing: number, count: number, width: number, leader = false, elbow?: Point) {
    for (let i = 0; i < count; i++, index++) {
      const height = i / Math.max(1, count - 1);
      const angle = bearing + 0.23 * Math.cos(index * 3.39)
        + (leader ? i * 2.39996 : 1.94 * Math.sin(i * 2.40));
      const radius = width * (0.85 + 0.15 * Math.sin(index * 5.13)) * (1 - 0.30 * height ** 3);
      const reach = width * (0.63 + 0.095 * Math.sin(index * 2.38));
      const rise = width * (-0.12 + height * (leader ? 0.67 : 0.61) + 0.13 * Math.sin(index * 1.7));
      const tilt = (0.83 - 0.48 * height) * Math.sin(index * 4.23);
      const u = (1 - height) * (0.17 + 0.14 * Math.cos(i * 2.1));
      const node: Point = elbow ? [
        origin[0] * (1 - u) + u * elbow[0],
        origin[1] * (1 - u) + u * elbow[1],
        origin[2] * (1 - u) + u * elbow[2],
      ] : origin;
      tree.spray(node, index, angle, radius, rise, reach, tilt);
    }
  }
  if (!near) {
    tree.wood(4, [base, [...lead, 0.36]], 0.10);
    const fraction = emergent ? 0.64 : 0.71;
    const lower: Point = [lead[0] * fraction, base[1] * (1 - fraction) + lead[1] * fraction, lead[2] * fraction];
    fork(lower, 2.2, emergent ? 7 : 3, emergent ? 12.1 : 10.1, true);
    fork(lead, 0.75, emergent ? 9 : 5, emergent ? 13.8 : 11.6, true);
    return tree.geometry();
  }
  // The secondary limbs finish inside the basal twigs of several sprays.
  // A mix of twisted, upright and pendant sprays keeps each fork porous.
  function limb(base: Ring, bud: Point, count: number, width: number) {
    const bent = openStand && (emergent || bud[0] > 0);
    const node: Point = bent ? [
      base[0] * 0.40 + bud[0] * 0.60 - bud[2] * 0.14,
      base[1] * 0.59 + bud[1] * 0.41,
      base[2] * 0.40 + bud[2] * 0.60 + bud[0] * 0.14,
    ] : [base[0], base[1], base[2]];
    if (bent) tree.wood(3, [base, [...node, base[3] * 0.58], [...bud, 0]]);
    else tree.wood(4, [base, [...bud, 0]]);
    fork(bud, Math.atan2(bud[2], bud[0]), count, width, false, node);
  }
  if (emergent) {
    tree.wood(openStand ? 5 : 4, [base, [0.34, 9.2, -0.2, 1.02], [1.3, 18.7, -0.6, 0.58], [...lead, 0]], 0.23);
    limb([0.3, 8.0, -0.15, 0.89], [-5.7, 14.8, 2.9], openStand ? 6 : 5, 9.7);
    limb([0.57, 11.6, -0.31, 0.73], [5.8, 18.4, -2.2], openStand ? 7 : 5, 10.4);
    limb([0.87, 14.6, -0.42, 0.60], [2.7, 19.7, 4.8], openStand ? 6 : 5, 9.0);
    if (openStand) limb([1.04, 16.5, -0.50, 0.53], [-4.6, 22.5, -4.1], 7, 9.4);
    fork(lead, 1.12, 13, 13.2, true, [1.3, 18.7, -0.6]);
  } else {
    tree.wood(openStand ? 5 : 4, [base, [-0.24, 6.9, 0.26, 0.71], [...lead, 0]], 0.26);
    limb([-0.18, 5.2, 0.2, 0.64], [4.7, 10.2, -1.7], openStand ? 5 : 4, 7.9);
    limb([-0.44, 8.1, 0.3, 0.52], [-3.9, 11.7, 2.6], openStand ? 5 : 4, 7.7);
    if (openStand) limb([-0.33, 7.4, 0.23, 0.54], [-2.8, 11.3, -3.9], 5, 7.6);
    fork(lead, -1.81, openStand ? 9 : 8, 10.6, true, [-0.24, 6.9, 0.26]);
  }
  return tree.geometry();
}
