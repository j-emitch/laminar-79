import type { FlightWorld } from '../sim/flightMastery';
import type { ParkourCourse } from '../sim/surface/parkourCoursesA';
import {
  FieldGeometry, alloy, black, brass, graphite, lamp, plus, steel, type Point,
} from './fieldGeometry';
import { pedestal, serviceMast } from './fieldInstruments';
import { fieldSites } from './fieldSigns';

const tau = Math.PI * 2;

// Late in each run, a second silhouette on an existing foundation points
// to the next leg. Signs and machinery stay off the traverse face. Directions
// are wall-local rather than world axes, particularly on the Gaia dogleg.
const mounts: Record<FlightWorld, [string, -1 | 1]> = {
  calibration: ['cal_ice_wall_west', -1],
  twin_mirrors: ['tm_prekick_wall', -1],
  roche_slingshot: ['orion_wallrun_finale', 1],
  grand_harmonic: ['gh_playa_wallrun', 1],
  velvet_shear: ['vs_waterfall_wall_l', -1],
  vulcan_caldera: ['vc_basalt_wall_run', -1],
  borealis_fjord: ['bf_ice_wall_run_r', 1],
  free_flight: ['ff_tep_karst_wall', 1],
};

/** Tapered three-legged mast loaded through a braced base. */
function mast(g: FieldGeometry, x: number, height: number, paint: number) {
  const section = (i: number, k: number): Point => {
    const r = 0.74 - 0.082 * k;
    return [x + r * Math.cos(i * tau / 3), 0.26 + k * height / 6, r * Math.sin(i * tau / 3)];
  };
  for (let i = 0; i < 3; i++) {
    g.pipe(section(i, 0), section(i, 6), 0.118, paint, 6, 0.066);
    for (let k = 0; k < 6; k++) {
      g.wire(section(i, k), section(i + 1, k + 1), 0.081, steel);
      g.wire(section(i + 1, k), section(i, k + 1), 0.074, alloy);
      if (!(k % 2)) g.wire(section(i, k), section(i + 1, k), 0.086, graphite);
    }
  }
  g.pipe([x, 0.21, 0], [x, 0.42, 0], 0.96, graphite, 8);
  g.pipe([x, height + 0.16, 0], [x, height + 0.44, 0], 0.52, steel, 8);
}

function staff(g: FieldGeometry, world: FlightWorld, x: number, y: number, z: number, length: number) {
  const { paint, enamel, signal } = fieldSites[world];
  g.pipe([x, y, z], [x, y + length, z], 0.139, enamel, 6, 0.087);
  for (const f of [0.21, 0.74]) {
    g.pipe([x, y + length * f, z], [x, y + length * (f + 0.14), z], 0.144, paint, 6);
  }
  g.pipe([x, y + length, z], [x, y + length + 0.22, z], 0.092, lamp(signal), 6);
}

export function buildRangeSite(g: FieldGeometry, course: ParkourCourse) {
  const world = course.world;
  const [id, out] = mounts[world];
  const host = course.pieces.find(p => p.id === id);
  if (!host) return;
  g.frame(host.obb, out);
  const { paint, enamel, signal } = fieldSites[world];
  const light = lamp(signal);

  switch (world) {
    case 'calibration': {
      // Ridge repeater. A triangular tower and two crossed Yagi arrays.
      pedestal(g, 3.39, 1.27, paint);
      mast(g, 3.04, 8.4, paint);
      staff(g, world, 3.04, 8.82, 0, 3.8);
      for (let i = 0; i < 2; i++) {
        const y = 9.44 + 1.81 * i;
        const p = (x: number, z: number): Point =>
          i ? [3.04 + x, y, z] : [3.04 + z, y, -x];
        g.beam(p(-2.32, 0), p(2.32, 0), 0.12, 0.18, graphite);
        for (let n = -4; n <= 4; n++) {
          const w = 0.84 - n * 0.071;
          g.wire(p(n * 0.55, -w), p(n * 0.55, w), 0.066, enamel);
        }
        g.lead(p(1.24, 0), [3.17, 7.53, 0], 0.39);
      }
      for (const s of [-1, 1]) {
        g.wire([3.04, 8.62, 0], [0.04, -0.21, 4.82 * s], 0.048);
        g.box([0.065, -0.28, 4.82 * s], 0.13, 0.45, 0.33, paint);
        g.box([3.04, 5.72, s * 0.41], 0.86, 1.93, 0.27, enamel, 'metal');
        g.box([3.04, 5.78, s * 0.55], 0.78, 0.46, 0.04, paint);
      }
      break;
    }
    case 'twin_mirrors': {
      // Small Fresnel beacon with a slotted brass weather hood.
      pedestal(g, 3.14, 1.26, paint);
      const p = (y: number): Point => [2.79, y, 0];
      g.pipe(p(0.24), p(4.96), 1.12, enamel, 12, 0.74);
      for (let i = 0; i < 3; i++) {
        g.pipe(p(0.48 + i * 1.72), p(1.24 + i * 1.72), 1.13 - i * 0.14, paint, 12, 1.07 - i * 0.14);
      }
      g.pipe(p(4.89), p(5.29), 0.79, brass, 12, 1.37);
      g.pipe(p(5.29), p(5.51), 1.45, graphite, 12);
      g.pipe(p(5.49), p(7.32), 0.72, lamp(signal, 0.2, 0.62), 12);
      for (const y of [5.84, 6.14, 6.44, 6.74, 7.04]) {
        g.pipe(p(y), p(y + 0.118), 0.73, lamp(0xffebbf, 0.24, 0.53), 12, 0.82);
      }
      for (let i = 0; i < 8; i++) {
        const off: Point = [0.98 * Math.sin(i * tau / 8), 0, 0.98 * Math.cos(i * tau / 8)];
        g.pipe(plus(p(5.49), off), plus(p(7.4), off), 0.066, brass, 5);
      }
      for (let i = 0; i < 12; i++) {
        const post = (k: number, y: number): Point =>
          [2.79 + Math.cos(k * tau / 12) * 1.35, y, Math.sin(k * tau / 12) * 1.35];
        g.wire(post(i, 5.47), post(i, 6.21), 0.054, alloy);
        g.wire(post(i, 6.21), post(i + 1, 6.21), 0.062, graphite);
      }
      g.pipe(p(7.32), p(7.96), 1.49, paint, 12, 0.28);
      serviceMast(g, 2.79, 7.96, 0, 1.17);
      break;
    }
    case 'roche_slingshot': {
      // Paired orbital receivers on a common baseline.
      pedestal(g, 3.63, 1.38, paint);
      for (const s of [-1, 1]) {
        const v: Point = [3.28 + s * 1.16, 6.83 + s * 1.44, s * 1.88];
        g.beam([3.28, 0.24, s * 0.37], v, 0.25, 0.31, enamel);
        g.beam([3.28, 0.24, s * 1.33], v, 0.19, 0.19, paint);
        g.box([3.28, 0.34, s * 0.85], 0.6, 0.24, 1.34, graphite, 'metal');
        g.wire([0.08, -0.07, s * 5.57], v, 0.058, steel);
        for (let k = 0; k < 3; k++) {
          const arc = (a: number): Point => {
            const r = 1.22 + 0.12 * k, l = Math.cos(a) * r, h = Math.sin(a) * r;
            return plus(v, k === 0 ? [l, h, 0] : k === 1 ? [0, h, l] : [h, 0, l]);
          };
          for (let j = 0; j < 12; j++) {
            g.wire(arc(j * tau / 12), arc((j + 1) * tau / 12), 0.127, k === 2 ? paint : brass);
          }
        }
        g.pipe(plus(v, [0, -1.35, 0]), plus(v, [0, 1.35, 0]), 0.088, alloy);
        g.pipe(plus(v, [0, -0.44, 0]), plus(v, [0, 0.44, 0]), 0.33, light);
      }
      g.lead([2.12, 5.39, -1.88], [4.44, 8.27, 1.88], 0.73);
      break;
    }
    case 'grand_harmonic': {
      // Folding photovoltaic wings on a common trunnion.
      pedestal(g, 3.94, 1.48, paint);
      mast(g, 3.59, 3.83, enamel);
      g.pipe([3.59, 4.26, -3.87], [3.59, 4.26, 3.87], 0.21, graphite, 8);
      for (let i = 0; i < 4; i++) {
        const z = -3.87 + i * 1.94;
        const p = (u: number, v: number): Point => [3.59 + u * 0.8, 4.44 + u * 0.6, z + v];
        for (const s of [-1, 1]) {
          g.face(p(s * 2.89, 0), p(0, 0), p(0, 1.87), p(s * 2.89, 1.87), 0xffffff, 'cell');
          g.beam(p(0, 0), p(s * 2.91, 0), 0.09, 0.128, alloy);
          g.beam(p(s * 2.91, 0), p(s * 2.91, 1.94), 0.09, 0.15, enamel);
          g.beam([3.59, 4.12, z], p(s * 2.64, 0), 0.068, 0.12, steel);
        }
      }
      serviceMast(g, 3.59, 4.38, -3.87, 2.29);
      break;
    }
    case 'velvet_shear': {
      // A propagator of spore clusters suspended in trailing leaves.
      pedestal(g, 3.49, 2, paint);
      for (const s of [-1, 1]) {
        g.pipe([3.14, 0.26, s * 1.74], [3.14, 4.9, s * 3.52], 0.18, brass, 8, 0.09);
        g.pipe([3.14, 1.2, s * 2.1], [3.14, 4.9, -s * 2.74], 0.08, enamel, 6);
      }
      g.beam([3.14, 4.9, -3.56], [3.14, 4.9, 3.56], 0.18, 0.22, graphite);
      for (let i = 0; i < 5; i++) {
        const z = i * 1.55 - 3.1, y = 1.03 + ((i * 3) % 5) * 0.54, x = 3.14;
        g.wire([x, 4.91, z], [x, y, z], 0.054, brass);
        g.pipe([x, y - 0.39, z], [x, y, z], 0.17, light, 8, 0.49);
        g.pipe([x, y, z], [x, y + 0.24, z], 0.62, paint, 8, 0.55);
        for (let k = 0; k < 9; k++) {
          const a = (k + i * 0.34) * tau / 9;
          const leaf = (r: number, level: number, u = 0): Point =>
            [x + Math.cos(a) * r - Math.sin(a) * u, y + level, z + Math.sin(a) * r + Math.cos(a) * u];
          const stem = leaf(0.19, 0.19), mid = leaf(0.66, 0.79), tip = leaf(1.15, k % 3 ? 0.3 : -0.64);
          for (const s of [-1, 1]) {
            const edge = leaf(0.74, 0.67, 0.21 * s);
            g.face(stem, mid, edge, null, s > 0 ? 0x669b53 : 0x84bd68);
            g.face(mid, tip, edge, null, s > 0 ? 0x307653 : 0x608346);
          }
        }
        if (i) g.lead([x, 4.91, z], [x, 4.91, z - 1.55], 0.4 + i * 0.21, 0x4a7641);
      }
      break;
    }
    case 'vulcan_caldera': {
      // Heat exchanger, high return loops and fins.
      pedestal(g, 3.63, 2.32, graphite);
      g.box([3.28, 0.52, 0], 1.36, 0.53, 4.82, paint, 'metal');
      for (let i = 0; i < 3; i++) {
        const height = 6.78 - i * 1.28;
        const z = i * 1.48 - 1.48;
        for (const x of [2.84, 3.72]) {
          g.pipe([x, 0.77, z], [x, height, z], 0.19, alloy, 8);
          for (const y of [1.03, height - 0.89]) {
            g.pipe([x, y, z], [x, y + 0.49, z], 0.24, y > 1.1 ? paint : graphite, 8);
          }
        }
        const bend = (j: number, k: number): Point => {
          const r = 0.44 + Math.cos(k * tau / 8) * 0.19;
          return [3.28 + Math.cos(j * tau / 16) * r, height + Math.sin(j * tau / 16) * r, z + Math.sin(k * tau / 8) * 0.19];
        };
        for (let j = 0; j < 8; j++) for (let k = 0; k < 8; k++) {
          g.face(bend(j, k), bend(j, k + 1), bend(j + 1, k + 1), bend(j + 1, k), brass);
        }
        g.pipe([3.28, 1.08, z], [3.28, 3.89, z], 0.24, light, 8);
      }
      for (let i = 0; i < 9; i++) g.box([3.28, 1.63 + i * 0.28, 0], 1.57, 0.094, 4.32, i % 3 ? steel : graphite);
      break;
    }
    case 'borealis_fjord': {
      // The ice radar fan follows the lines of the aurora.
      pedestal(g, 4.16, 0.91, paint);
      g.pipe([3.81, 0.24, 0], [3.81, 2.12, 0], 0.65, graphite, 10, 0.41);
      for (let i = -4; i <= 4; i++) {
        const p = (t: number): Point => [3.81 + i * 0.79 * t, 1.53 + t * (6.6 - 0.165 * i * i), i * 0.42 * t];
        g.beam(p(0), p(0.9), 0.17, 0.23, enamel);
        g.beam(p(0.9), p(1), 0.156, 0.19, light);
        g.beam(p(0.69), p(0.82), 0.2, 0.255, paint);
        if (i !== 4) g.wire(p(0.77), plus(p(0.77), [0.61, -0.127 * (i * 2 + 1), 0.323]), 0.053, brass);
      }
      for (let i = 0; i < 9; i++) {
        const x = 4.27 - 0.12 * i;
        g.pipe([x, 0.02, 1], [x, -0.38 - (i % 4) * 0.18, 1], 0.081, 0xaadcf7, 5, 0.006);
      }
      break;
    }
    case 'free_flight': {
      // Folded trihedral radar reflectors mark the jungle crossing.
      pedestal(g, 3.49, 1.06, paint);
      mast(g, 3.14, 6.44, steel);
      serviceMast(g, 3.14, 6.74, 0, 2.08);
      for (const s of [-1, 1]) {
        const center: Point = [3.14 + 1.84 * s, 6.32 + 0.63 * s, 0.84 * s];
        g.beam([3.14, 6.35, 0], center, 0.16, 0.23, paint);
        g.beam([3.14, 4.8, 0], center, 0.08, 0.1, graphite);
        for (let i = 0; i < 4; i++) {
          const extremity = (k: number): Point => plus(center, [Math.cos(tau * k / 4), Math.sin(tau * k / 4), 0.79]);
          g.face(center, extremity(i), extremity(i + 1), null, i % 2 ? enamel : alloy);
          g.beam(extremity(i), extremity(i + 1), 0.082, 0.088, paint);
          g.wire(center, extremity(i), 0.083, steel);
        }
        g.lead(center, [3.14, 4.52, 0], 0.87);
      }
      break;
    }
  }
}
