import type * as THREE from 'three';
import type { FlightWorld } from '../sim/flightMastery';
import {
  FieldGeometry, alloy, black, brass, graphite, lamp, plus, steel, type Point,
} from './fieldGeometry';
import { fieldSites } from './fieldSigns';

const tau = 2 * Math.PI;
const white = 0xffffff;
const port = lamp(0xff6642, 0.19, 0.57);
const amber = lamp(0xffbc55);

// These structures are fixed to the reverse side of the high bypass walls.
// Their outriggers go away from the top face and the entire playable line.
// A transform at the bearing moves the instrument independently of its stand.
type Builder = (base: FieldGeometry, instrument: FieldGeometry) => Point;

function outrigger(g: FieldGeometry, z: number, reach: number, paint: number) {
  g.box([0.07, -0.88, z], 0.14, 1.72, 0.47, graphite);
  g.box([0.165, -0.86, z], 0.07, 1.48, 0.28, steel);
  g.beam([0.1, -1.52, z], [reach, 0.08, z], 0.19, 0.16, steel);
  g.box([reach / 2 + 0.08, -0.035, z], reach + 0.14, 0.24, 0.32, paint);
  g.box([reach / 2 + 0.08, -0.15, z], reach + 0.18, 0.05, 0.37, graphite);
  g.box([reach, 0.01, z], 0.24, 0.36, 0.4, graphite);
  g.box([reach + 0.13, 0.02, z], 0.025, 0.075, 0.32, amber);
  for (const f of [0.44, 0.78]) {
    g.beam([reach * f, -0.03, z], [reach * (f - 0.15), -1.5 * (1.13 - f), z], 0.085, 0.09, alloy);
  }
}

export function pedestal(g: FieldGeometry, reach: number, span: number, paint: number) {
  for (const s of [-1, 1]) {
    outrigger(g, span * s, reach, paint);
    g.wire([0.17, -0.1, span * s], [reach - 0.1, -0.1, -span * s], 0.12, steel);
  }
  g.box([reach - 0.35, 0.09, 0], 1.03, 0.3, span * 2 + 0.26, graphite, 'metal');
  g.box([reach - 0.35, 0.23, 0], 1.08, 0.085, span * 2 + 0.3, paint);
  g.lead([0.17, -0.23, span], [reach - 0.35, 0.01, 0], 0.64);
}

export function serviceMast(g: FieldGeometry, x: number, y: number, z: number, height: number) {
  g.pipe([x, y, z], [x, y + height, z], 0.075, alloy, 6, 0.037);
  g.pipe([x, y + height * 0.69, z], [x, y + height * 0.85, z], 0.09, graphite, 6);
  g.pipe([x, y + height, z], [x, y + height + 0.21, z], 0.079, port, 6);
}

/** Junction box and protected supply lines on the non-running face. */
export function powerRail(g: FieldGeometry, world: FlightWorld, halfLength: number) {
  const { paint, signal, enamel } = fieldSites[world];
  const z = halfLength - 0.49;
  g.box([0.09, -0.91, 0], 0.19, 0.46, z * 2, graphite);
  for (const side of [-1, 1]) {
    const y = -0.91 + side * 0.103;
    g.pipe([0.207, y, -z], [0.207, y, z], 0.075, side > 0 ? brass : steel, 6);
  }
  for (let i = 0, n = Math.ceil(z / 1.35); i < n; i++) {
    const at = ((i + 0.5) / n * 2 - 1) * z;
    g.box([0.16, -0.91, at], 0.32, 0.57, 0.11, alloy);
    g.side([0.325, -0.91, at], 0.093, 0.35, graphite);
  }
  g.box([0.27, -0.64, z], 0.54, 1.33, 0.79, paint, 'metal');
  g.front([0.27, -0.72, z + 0.404], 0.415, 0.45, white, 'vent');
  g.front([0.27, -1.11, z + 0.404], 0.415, 0.136, white, 'hazard');
  g.side([0.548, -0.64, z], 0.68, 0.345, white, 'latch');
  g.box([0.3, -0.27, z], 0.56, 0.12, 0.82, graphite);
  g.box([0.3, -0.26, z + 0.418], 0.37, 0.06, 0.04, lamp(signal));
  g.box([0.31, 0.048, z], 0.57, 0.106, 0.89, enamel);
  g.lead([0.35, -1.23, z], [0.16, -0.92, z - 1.6], 0.49);
  g.box([0.17, -0.93, -z], 0.34, 0.86, 0.44, steel);
  g.box([0.35, -0.83, -z], 0.04, 0.39, 0.34, paint);
}

/** Cable-driven glacial sounding carriage. The guide rails remain taut above the ice. */
const glacier: Builder = (g, car) => {
  const { paint, enamel, signal } = fieldSites.calibration;
  for (const z of [-5.6, 5.6]) {
    outrigger(g, z, 4.45, paint);
    g.beam([0.42, 0.05, z], [3.3, 6.05, z], 0.36, 0.42, paint);
    g.beam([4.38, 0.05, z], [3.68, 6.05, z], 0.28, 0.36, enamel);
    g.beam([0.6, 0.57, z], [3.02, 5.63, z], 0.06, 0.48, graphite);
    for (let i = 0; i < 5; i++) {
      const y = 0.23 + i * 1.05;
      g.beam([0.43 + y * 0.48, y, z], [4.4 - y * 0.116, y + 0.85, z], 0.1, 0.12, steel);
      g.beam([4.4 - y * 0.116, y + 0.85, z], [0.43 + (y + 1.05) * 0.48, y + 1.05, z], 0.065, 0.09, alloy);
      g.pipe([0.4 + y * 0.48, y, z - 0.24], [0.4 + y * 0.48, y, z + 0.24], 0.083, enamel, 6);
    }
    g.box([3.48, 5.97, z], 2.34, 0.38, 0.68, graphite, 'metal');
    g.box([3.48, 6.2, z], 2.49, 0.12, 0.74, enamel);
    g.front([3.48, 5.97, z + 0.345], 2.11, 0.24, white, 'hazard');
    g.pipe([3.06, 5.48, z], [3.92, 5.48, z], 0.39, graphite, 10);
    g.pipe([2.97, 5.48, z], [4.02, 5.48, z], 0.255, paint, 10);
    g.pipe([2.9, 5.48, z], [4.1, 5.48, z], 0.105, alloy, 6);
    serviceMast(g, 3.48, 6.25, z, z > 0 ? 0.73 : 2.2);
  }
  for (const x of [3.16, 3.82]) g.wire([x, 5.17, -5.6], [x, 5.17, 5.6], 0.088);
  g.lead([4.42, 6.22, -5.6], [4.42, 6.22, 5.6], 0.46);
  g.lead([4.42, 6.22, -5.6], [4.42, 6.22, 5.6], 0.68, steel);
  car.box([0, 0, 0], 0.9, 0.27, 1.28, graphite);
  for (const z of [-0.42, 0.42]) {
    car.pipe([-0.48, 0.12, z], [0.48, 0.12, z], 0.165, steel, 8);
    car.beam([0, 0, z], [0, -0.98, z * 1.45], 0.13, 0.17, brass);
  }
  car.box([0, -1, 0], 2, 0.21, 1.92, enamel, 'metal');
  car.box([0, -1.074, 0], 2.055, 0.056, 1.97, graphite);
  car.box([0, -1.64, 0], 1.86, 1.19, 1.72, paint, 'metal');
  car.box([0, -1.46, 0], 1.9, 0.73, 1.78, white, 'glass');
  for (const s of [-1, 1]) {
    for (const x of [-0.9, 0.9]) car.box([x, -1.45, 0.85 * s], 0.14, 0.83, 0.13, paint);
    car.box([0.95 * s, -1.47, 0], 0.05, 0.74, 0.075, alloy);
    car.box([0.94 * s, -2, 0], 0.045, 0.1, 1.52, lamp(signal));
  }
  car.box([0, -2.27, 0], 1.8, 0.18, 1.66, graphite);
  car.front([0, -2, 0.871], 1.55, 0.21, white, 'hazard');
  for (const s of [-1, 1]) {
    car.box([s * 0.7, -2.4, 0], 0.072, 0.1, 1.96, alloy);
    car.box([s * 0.7, -2.37, 1], 0.13, 0.12, 0.076, amber);
  }
  car.pipe([0, -2.35, 0], [0, -2.75, 0], 0.46, steel, 10, 0.33);
  car.pipe([0, -2.75, 0], [0, -2.82, 0], 0.3, lamp(signal), 10);
  return [3.49, 5.17, 0];
};

/** A stretched lateen shade shelters the reel. The listening cable drops beyond the wall. */
const lagoon: Builder = (g, scanner) => {
  const { paint, enamel, signal } = fieldSites.twin_mirrors;
  pedestal(g, 2.55, 0.98, paint);
  const top: Point = [2.18, 7.8, 0];
  g.pipe([2.18, 0.26, 0], top, 0.24, enamel, 10, 0.12);
  g.pipe([2.18, 0.28, 0], [2.18, 2.55, 0], 0.27, paint, 10, 0.22);
  g.pipe([2.18, 6.55, 0], [2.18, 7.55, 0], 0.16, paint);
  g.pipe(top, [2.18, 7.94, 0], 0.35, graphite, 10);
  const head: Point = [2.18, 7.23, 0];
  const clew: Point = [5.95, 2.15, 0];
  g.beam([2.18, 1.18, 0], clew, 0.22, 0.19, paint);
  g.wire([2.18, 4.27, 0], clew, 0.1, alloy);
  for (const s of [-1, 1]) {
    const tack: Point = [0.55, 2.85, 4.86 * s];
    outrigger(g, tack[2], 0.9, paint);
    g.pipe([0.55, 0.02, tack[2]], tack, 0.091, steel, 6);
    g.wire(tack, top, 0.063, graphite);
    g.wire(tack, clew, 0.055, graphite);
    g.wire([2.18, 2, 0], tack, 0.065, brass);
    // Curved sewn panels with a raised ridge and a contrasting broad stripe.
    const seam = (p: Point, u: number): Point => [
      head[0] + (p[0] - head[0]) * u,
      head[1] + (p[1] - head[1]) * u - 1.7 * u * (1 - u),
      p[2] * u,
    ];
    for (let i = 0; i < 9; i++) {
      const a = i / 9, b = (i + 1) / 9;
      g.face(seam(tack, b), seam(clew, b), seam(clew, a), i ? seam(tack, a) : null,
        i === 7 ? paint : i === 8 ? signal : i % 2 ? 0xe4c693 : enamel, 'fabric');
    }
    g.pipe([2.18, 1.5, 0], [2.18, 1.5, 1.58 * s], 0.31, graphite);
    g.pipe([2.18, 1.5, 0.77 * s], [2.18, 1.5, 1.3 * s], 0.46, brass, 12);
    for (const z of [0.76, 1.31]) {
      g.pipe([2.18, 1.5, z * s], [2.18, 1.5, (z + 0.065) * s], 0.62, paint, 12);
    }
  }
  g.pipe([5.95, 2.15, -0.19], [5.95, 2.15, 0.19], 0.24, graphite, 10);
  g.wire([6.13, 2.15, 0], [6.13, -6, 0], 0.078, brass);
  g.pipe([6.13, -4.78, 0], [6.13, -5.58, 0], 0.16, paint, 8, 0.12);
  scanner.box([0, 0.18, 0], 3.13, 0.31, 0.44, enamel, 'metal');
  scanner.box([0, 0.23, 0], 3.25, 0.11, 0.47, paint);
  scanner.box([1.64, 0.2, 0], 0.055, 0.18, 0.33, port);
  scanner.box([-1.64, 0.2, 0], 0.055, 0.18, 0.33, lamp(signal));
  return [2.18, 7.95, 0];
};

/** Removable mirror sectors, a central feed and a two-axis tracking head. */
const tracker: Builder = (g, dish) => {
  const { paint, enamel, signal } = fieldSites.roche_slingshot;
  pedestal(g, 4.45, 1.32, paint);
  g.pipe([4.1, 0.24, 0], [4.1, 1.28, 0], 0.89, graphite, 12, 0.74);
  g.pipe([4.1, 1.25, 0], [4.1, 1.48, 0], 0.83, paint, 12);
  g.pipe([4.1, 1.46, 0], [4.1, 1.53, 0], 0.85, lamp(signal), 12);
  g.pipe([4.1, 1.53, 0], [4.1, 1.72, 0], 0.83, graphite, 12);
  for (const x of [-1, 1]) {
    g.beam([1.02, 0.04, x * 1.32], [4.1, 1.22, 0], 0.13, 0.19, alloy);
    g.beam([4.1 + x * 0.57, 1.58, 0], [4.1 + x * 0.28, 3.86, 0], 0.36, 0.46, paint);
    g.beam([4.1 + x * 0.54, 1.78, 0], [4.1 - x * 0.28, 3.74, 0], 0.16, 0.22, steel);
  }
  g.pipe([4.1, 3.74, 0], [4.1, 4.21, 0], 0.58, graphite, 10, 0.45);
  g.pipe([4.1, 4.16, 0], [4.1, 4.24, 0], 0.44, lamp(signal), 10);
  dish.pipe([-0.52, 0, 0], [0.52, 0, 0], 0.32, graphite);
  dish.pipe([0, 0, 0], [0, 0, 0.43], 0.34, steel, 10, 0.71);
  const parabola = (r: number, theta: number, lift = 0): Point => {
    const u = r * Math.cos(theta), v = r * Math.sin(theta), h = r * r * 0.106 + lift;
    return [u, v, 0.39 + h];
  };
  const receiver = parabola(0, 0, 2.18);
  for (let i = 0; i < 24; i++) {
    const a = i * tau / 24, b = (i + 1) * tau / 24;
    const panel = i % 6 < 2 ? 0xb3c1ca : enamel;
    dish.face(parabola(0.71, a), parabola(0.71, b), parabola(0, 0), null, alloy);
    dish.face(parabola(1.62, a), parabola(1.62, b), parabola(0.71, b), parabola(0.71, a), panel);
    dish.face(parabola(2.31, a), parabola(2.31, b), parabola(1.62, b), parabola(1.62, a), panel);
    dish.face(parabola(2.94, a), parabola(2.94, b), parabola(2.31, b), parabola(2.31, a), panel, 'metal');
    dish.face(parabola(3.03, a), parabola(3.03, b), parabola(2.94, b), parabola(2.94, a), paint);
    dish.beam(parabola(3.01, a), parabola(3.01, b), 0.11, 0.11, graphite);
    dish.wire(parabola(0.71, a), parabola(0.71, b), 0.046, brass);
    if (i % 2) continue;
    dish.wire(parabola(0.71, a), parabola(1.62, a), 0.042, steel);
    dish.wire(parabola(1.62, a), parabola(2.31, a), 0.049, steel);
    dish.wire(parabola(2.31, a), parabola(3.02, a), 0.051, steel);
    dish.wire(parabola(0, 0, -0.39), parabola(2.97, a), 0.079, steel);
    if (i % 8 === 2) {
      dish.wire(parabola(2.9, a), receiver, 0.078, graphite);
      dish.wire(parabola(2.9, b), receiver, 0.046, graphite);
    }
  }
  dish.pipe(parabola(0, 0, 1.96), receiver, 0.24, brass, 10, 0.34);
  dish.pipe(receiver, parabola(0, 0, 2.56), 0.34, graphite, 10, 0.2);
  dish.pipe(parabola(0, 0, 2.55), parabola(0, 0, 2.65), 0.18, lamp(signal));
  return [4.1, 4.27, 0];
};

/** Helical vertical-axis turbine in a sealed generator housing. */
const turbine: Builder = (g, rotor) => {
  const { paint, enamel, signal } = fieldSites.grand_harmonic;
  pedestal(g, 3.36, 1.48, enamel);
  g.box([3, 0.86, 0], 1.78, 1.22, 2.48, paint, 'metal');
  g.front([3, 0.95, 1.252], 1.42, 0.71, white, 'vent');
  g.front([3, 0.46, 1.252], 1.58, 0.16, white, 'hazard');
  g.side([2.099, 0.87, 0], 1.73, 0.79, white, 'vent');
  g.box([3, 1.48, 0], 1.9, 0.16, 2.62, enamel);
  g.pipe([3, 1.52, 0], [3, 1.89, 0], 0.68, graphite, 12, 0.48);
  g.pipe([3, 1.72, 0], [3, 1.8, 0], 0.64, lamp(signal), 12);
  const span = 5.73;
  const hub = 0.22 + span / 2;
  rotor.pipe([0, -0.06, 0], [0, span + 0.48, 0], 0.17, graphite, 8, 0.092);
  for (const y of [0.22, hub, span + 0.22]) rotor.pipe([0, y - 0.16, 0], [0, y + 0.16, 0], 0.28, steel, 8);
  for (let k = 0; k < 3; k++) {
    // Curved airfoil skins and a contrasting trailing edge.
    const edge = (t: number, chord: number, bulge = 0): Point => {
      const theta = k * tau / 3 + 1.25 * t, c = Math.cos(theta), s = Math.sin(theta);
      const r = 0.22 + 2.02 * Math.sin(t * Math.PI) ** 0.62 + bulge;
      return [c * r - s * chord, 0.22 + t * span, s * r + c * chord];
    };
    for (let i = 0; i < 12; i++) {
      const a = i / 12, b = (i + 1) / 12;
      const color = i <= 1 || i >= 10 ? paint : enamel;
      rotor.face(edge(a, -0.32), edge(a, 0.26), edge(b, 0.26), edge(b, -0.32), color);
      rotor.face(edge(a, -0.32), edge(a, -0.08, 0.095), edge(b, -0.08, 0.095), edge(b, -0.32), color);
      rotor.face(edge(a, -0.08, 0.095), edge(a, 0.26), edge(b, 0.26), edge(b, -0.08, 0.095), color);
      rotor.face(edge(a, 0.26), edge(a, 0.38), edge(b, 0.38), edge(b, 0.26), graphite);
    }
    rotor.beam([0, hub, 0], edge(0.5, 0), 0.082, 0.14, graphite);
    for (const t of [0.25, 0.75]) rotor.wire([0, hub, 0], edge(t, 0), 0.038, brass);
  }
  rotor.pipe([0, span + 0.38, 0], [0, span + 0.75, 0], 0.16, port, 8, 0.09);
  return [3, 1.9, 0];
};

/** Rain-catching vanes above a bank of glowing spore sample flasks. */
const collector: Builder = (g, vane) => {
  const { paint, enamel, signal } = fieldSites.velvet_shear;
  pedestal(g, 3.77, 1.14, paint);
  g.pipe([3.42, 0.18, 0], [3.42, 3.55, 0], 0.44, brass, 10, 0.28);
  g.pipe([3.42, 0.22, 0], [3.42, 0.6, 0], 1.47, graphite, 12, 1.36);
  g.pipe([3.42, 2.4, 0], [3.42, 2.82, 0], 1.33, paint, 12, 0.52);
  const at = (a: number, r: number, y: number): Point => [3.42 + Math.cos(a) * r, y, Math.sin(a) * r];
  for (let i = 0; i < 8; i++) {
    const a = i * tau / 8;
    // The steel and brass couplings enclose both ends of each sight glass.
    g.pipe(at(a, 0.93, 0.6), at(a, 0.93, 2.4), 0.23, lamp(i % 2 ? signal : 0x62c5a7, 0.31), 8, 0.23, false);
    g.pipe(at(a, 0.93, 0.55), at(a, 0.93, 0.92), 0.28, steel, 8, 0.25);
    g.pipe(at(a, 0.93, 2.14), at(a, 0.93, 2.42), 0.26, brass, 8);
    g.pipe(at(a, 1.33, 0.55), at(a, 1.33, 2.44), 0.046, graphite, 5);
  }
  for (let i = 0; i < 10; i++) {
    const a = i * tau / 10, b = (i + 1) * tau / 10, mid = (a + b) / 2;
    const root = at(a, 0.34, 2.9), knee = at(a, 1.97, 3.81), tip = at(a, 3.04, 5.49);
    const lip = at(mid, 2.97, 5.04);
    g.beam(root, knee, 0.13, 0.13, brass);
    g.beam(knee, tip, 0.11, 0.11, enamel);
    g.wire(at(a, 0.62, 2.68), tip, 0.037, graphite);
    g.face(root, at(b, 0.34, 2.9), at(b, 1.97, 3.81), knee, i % 2 ? paint : 0x3b9175);
    g.face(knee, at(b, 1.97, 3.81), lip, null, i % 2 ? 0x78bd8c : 0x559c7a);
    g.face(knee, lip, tip, null, lamp(0xcbe699, 0.11));
    g.face(lip, at(b, 1.97, 3.81), at(b, 3.04, 5.49), null, lamp(0x82c888, 0.085));
    g.wire(tip, lip, 0.072, paint);
    g.wire(lip, at(b, 3.04, 5.49), 0.072, paint);
    g.lead(lip, at(mid + tau / 10, 2.97, 5.04), 0.5 + (i % 4) * 0.38, 0x325b3d);
    g.pipe(lip, plus(lip, [0, -0.23, 0]), 0.044, lamp(signal, 0.35), 6, 0.093);
  }
  g.pipe([3.42, 3.46, 0], [3.42, 6.14, 0], 0.078, brass, 6);
  vane.pipe([0, -0.1, 0], [0, 0.3, 0], 0.19, lamp(signal));
  for (let i = 0; i < 3; i++) {
    const a = tau * i / 3;
    const end: Point = [Math.cos(a), 0.35, Math.sin(a)];
    vane.wire([0, 0, 0], end, 0.08, brass);
    vane.pipe(plus(end, [Math.sin(a) * 0.18, 0, -Math.cos(a) * 0.18]), end, 0.13, enamel, 8, 0.33);
  }
  return [3.42, 6.14, 0];
};

/** A bank of ceramic-lined stacks with a moving central pressure relief valve. */
const foundry: Builder = (g, valve) => {
  const { paint, enamel, signal } = fieldSites.vulcan_caldera;
  pedestal(g, 3.35, 2.19, graphite);
  g.box([2.94, 0.58, 0], 3.8, 0.7, 4.57, graphite, 'metal');
  g.front([2.94, 0.62, 2.292], 3.19, 0.37, white, 'hazard');
  g.side([1.032, 0.62, 0], 3.85, 0.43, white, 'vent');
  const main = 4.01, crown = 5.17;
  for (const [x, z, height, r] of [[1.95, 0.78, 4.12, 0.57], [main, 0, crown, 0.76], [1.85, -1.54, 4.91, 0.56]]) {
    const p = (y: number): Point => [x, y, z];
    g.pipe(p(0.91), p(height), r, steel, 10, 0.77 * r);
    g.pipe(p(0.88), p(1.48), r * 1.27, paint, 10, 1.19 * r);
    g.pipe(p(1.5), p(2.56), 1.02 * r, graphite, 10);
    for (const y of [1.47, 2.14, 2.48, height - 1.2, height - 0.33]) {
      g.pipe(p(y), p(y + 0.12), (y < 2.58 ? 1.15 : 0.97) * r, y === 2.14 ? paint : black, 10);
    }
    g.pipe(p(height - 1.03), p(height - 0.32), 0.845 * r, enamel, 10);
    g.pipe(p(height - 0.93), p(height - 0.5), 0.89 * r, paint, 10);
    g.pipe(p(height - 0.1), p(height + 0.27), 0.74 * r, lamp(signal), 10);
    for (let i = 0; i < 6; i++) {
      const a = tau * i / 6;
      const v: Point = [Math.cos(a) * r * 0.81, 0, Math.sin(a) * r * 0.81];
      g.beam(plus(p(height - 0.24), v), plus(p(height + 0.48), v), 0.1, 0.1, steel);
    }
    if (z) {
      g.pipe(p(height + 0.26), p(height + 0.55), 1.13 * r, graphite, 10, 0.71 * r);
      g.pipe(p(height + 0.53), p(height + 0.61), 0.75 * r, black, 10);
      g.pipe(p(2.99), [main, 2.99, z], 0.17, brass);
      g.pipe([main, 2.99, z], [main, 2.99, 0], 0.17, brass);
      g.pipe([main, 2.99, z * 0.64], [main, 2.99, z * 0.78], 0.24, black);
    }
  }
  for (const y of [0.31, 0.64]) {
    valve.pipe([0, y, 0], [0, y + 0.14, 0], 0.93, graphite, 12, 0.87);
  }
  valve.pipe([0, 0.38, 0], [0, 0.97, 0], 0.49, paint, 10, 0.3);
  valve.pipe([0, 0.92, 0], [0, 1.02, 0], 0.34, lamp(signal));
  valve.pipe([0, -0.68, 0], [0, 0.34, 0], 0.235, brass);
  return [main, crown, 0];
};

/** Gimballed flux collector. A fixed, insulated coil surrounds a moving copper one. */
const magnetic: Builder = (g, coil) => {
  const { paint, enamel, signal } = fieldSites.borealis_fjord;
  pedestal(g, 3.96, 1.12, paint);
  g.pipe([3.61, 0.23, 0], [3.61, 1.58, 0], 0.76, steel, 12, 0.5);
  g.pipe([3.61, 0.62, 0], [3.61, 1.24, 0], 0.73, paint, 12, 0.62);
  g.pipe([3.61, 1.24, 0], [3.61, 1.38, 0], 0.66, lamp(signal), 12);
  const center: Point = [3.61, 4.59, 0];
  function circle(t: number, r: number, depth = 0): Point {
    return [Math.cos(t) * r, Math.sin(t) * r, depth];
  }
  function outer(t: number, r: number, d: number): Point {
    const [x, y] = circle(t, r);
    return plus(center, [0.88 * x - 0.475 * d, y, 0.475 * x + 0.88 * d]);
  }
  for (let i = 0; i < 24; i++) {
    const a = i * tau / 24, b = (i + 1) * tau / 24;
    g.beam(outer(a, 2.95, 0), outer(b, 2.95, 0), 0.41, 0.47, i % 3 ? enamel : paint);
    g.beam(outer(a, 2.66, 0.1), outer(b, 2.66, 0.1), 0.1, 0.1, lamp(signal));
    g.beam(outer(a, 3.16, 0.23), outer(b, 3.16, 0.23), 0.13, 0.13, steel);
    if (i % 3 === 0) g.beam(outer(a, 2.57, 0), outer(a, 3.26, 0), 0.18, 0.57, graphite);
    if (i >= 13) {
      const frost = outer(a, 3.16, 0.18);
      g.pipe(frost, plus(frost, [0.06, -0.26 - 0.15 * (i % 4), 0]), 0.082, 0xb7dfec, 5, 0);
    }
    for (const d of [-0.19, 0.19]) coil.beam(circle(a, 2.1, d), circle(b, 2.1, d), 0.135, 0.13, brass);
    if (i % 4 === 0) {
      coil.beam(circle(a, 2.1, -0.34), circle(a, 2.1, 0.34), 0.23, 0.23, alloy);
      coil.wire([0, 0, 0], circle(a, 2.1), 0.062, steel);
    }
  }
  for (const s of [-1, 1]) {
    g.beam([3.61, 0.39, s], outer(-Math.PI / 2 + s * 0.67, 3.1, 0), 0.14, 0.2, paint);
  }
  coil.pipe([0, -2.65, 0], [0, 2.65, 0], 0.112, graphite, 8);
  coil.pipe([0, -1.23, 0], [0, 1.23, 0], 0.34, lamp(signal), 8);
  for (const y of [-1.08, -0.28, 0.56]) coil.pipe([0, y, 0], [0, y + 0.5, 0], 0.39, paint, 8);
  serviceMast(g, 3.61, 7.79, 0, 1.04);
  return center;
};

/** Lightweight survey aerostat. Its envelope, camera and four tethers swing together. */
const aerostat: Builder = (g, airship) => {
  const { paint, signal, enamel } = fieldSites.free_flight;
  pedestal(g, 4.95, 1.16, paint);
  g.box([4.6, 0.53, 0], 0.88, 0.58, 1.62, graphite, 'metal');
  g.pipe([4.09, 0.8, 0], [5.11, 0.8, 0], 0.39, steel, 12);
  g.pipe([4.3, 0.8, 0], [4.9, 0.8, 0], 0.44, brass, 12);
  // The prevailing wind holds the envelope outboard of the tether winch.
  const drift = 3.85, gondola = 4.23;
  airship.at(drift, 0, 0, 0);
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      airship.wire([-drift, 0, 0], [i * 0.52, gondola, j * 0.52], 0.049);
      airship.wire([i * 0.52, gondola, j * 0.52], [i * 1.78, gondola + 1.06, j * 0.68], 0.051);
    }
    airship.box([0, gondola, i * 0.52], 1.34, 0.11, 0.11, graphite);
    airship.box([i * 0.53, gondola + 0.11, 0], 0.12, 0.23, 1.18, paint);
    airship.box([i * 0.58, gondola + 0.13, 0.62], 0.12, 0.14, 0.14, lamp(signal));
  }
  airship.box([0, gondola + 0.31, 0], 0.88, 0.53, 0.89, alloy, 'metal');
  airship.pipe([0, gondola + 0.32, 0.39], [0, gondola + 0.32, 0.69], 0.24, graphite, 10);
  airship.pipe([0, gondola + 0.32, 0.68], [0, gondola + 0.32, 0.72], 0.18, lamp(signal), 10);
  const axis = gondola + 2;
  const envelope = (i: number, j: number): Point => {
    const h = Math.PI * i / 18, a = tau * j / 18;
    const width = Math.sin(h) * 1.68 * (1 + 0.21 * Math.cos(h));
    return [Math.cos(h) * 3.64, axis + width * Math.sin(a), width * Math.cos(a)];
  };
  for (let i = 0; i < 18; i++) {
    for (let j = 0; j < 18; j++) {
      const c = i === 3 || i === 14 ? graphite : j === 0 || j === 8 ? enamel : j % 2 ? paint : 0xffb545;
      const a = envelope(i, j), b = envelope(i + 1, j), f = envelope(i + 1, j + 1), d = envelope(i, j + 1);
      if (i === 0) airship.face(a, b, f, null, c, 'fabric');
      else if (i === 17) airship.face(a, b, d, null, c, 'fabric');
      else airship.face(a, b, f, d, c, 'fabric');
      if (i === 4 || i === 14) airship.wire(a, d, 0.043, brass);
    }
  }
  for (let i = 0; i < 3; i++) {
    const tail = (x: number, r: number): Point =>
      [x, axis + Math.cos(i * tau / 3) * r, Math.sin(i * tau / 3) * r];
    airship.face(tail(-2.18, 0.65), tail(-3.55, 0.2), tail(-3.82, 1.52), tail(-3.34, 1.51), enamel);
    airship.beam(tail(-3.82, 1.52), tail(-3.34, 1.51), 0.14, 0.12, paint);
  }
  airship.box([0, axis + 1.69, 0], 0.27, 0.21, 0.19, port);
  return [4.6, 1.21, 0];
};

// Set the taller instruments back along the wall so their tips clear the
// entry visor. The bearing and fixed cradle share this origin.
export const instruments: Record<FlightWorld, { build: Builder; setback: number }> = {
  calibration: { build: glacier, setback: 1.46 },
  twin_mirrors: { build: lagoon, setback: 0.59 },
  roche_slingshot: { build: tracker, setback: 0 },
  grand_harmonic: { build: turbine, setback: 2.25 },
  velvet_shear: { build: collector, setback: 0 },
  vulcan_caldera: { build: foundry, setback: 0.56 },
  borealis_fjord: { build: magnetic, setback: 2.2 },
  free_flight: { build: aerostat, setback: 3.2 },
};

/** Analytic travel around each bearing, independent of render rate or visibility. */
export function trackInstrument(world: FlightWorld, part: THREE.Mesh, pivot: Point, t: number, bearing?: THREE.Vector3) {
  switch (world) {
    case 'calibration': part.position.z = 3.48 * Math.sin(t * 0.29); break;
    case 'twin_mirrors': part.rotation.y = t * 1.23; break;
    case 'roche_slingshot': {
      // The reflector's optical axis is local +Z. Keep a slow search sweep
      // for a stationary display or a scene without live orbital telemetry.
      if (bearing && Number.isFinite(bearing.lengthSq()) && bearing.lengthSq() > 0) {
        const { x, y, z } = bearing;
        part.rotation.set(-Math.atan2(y, Math.hypot(x, z)), Math.atan2(x, z), 0, 'YXZ');
      } else {
        part.rotation.set(-Math.asin(0.6), -0.47 + 0.39 * Math.sin(t * 0.28), 0, 'YXZ');
      }
      break;
    }
    case 'grand_harmonic': part.rotation.y = t * 1.03; break;
    case 'velvet_shear': part.rotation.y = 0.78 * t + 0.29 * Math.sin(t * 0.95); break;
    case 'vulcan_caldera': part.position.y = pivot[1] + 0.31 * Math.sin(t * 0.94) ** 4; break;
    case 'borealis_fjord': part.rotation.y = 0.42 * t; break;
    case 'free_flight':
      part.rotation.set(-0.11 + 0.06 * Math.cos(t * 0.42), -0.54 + 0.11 * Math.sin(t * 0.3), 0.04 * Math.sin(t * 0.41));
      break;
  }
}
