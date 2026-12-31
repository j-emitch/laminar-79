import type { ParkourCourse } from '../sim/surface/parkourCoursesA';
import type { WorldOBB } from '../sim/surface/parkourTypes';
import { alloy, black, brass, FieldGeometry, graphite, lamp, plus, steel, type Point } from './fieldGeometry';
import { fieldSites } from './fieldSigns';

const turn = Math.PI * 2;

// The high landing at the tarn has an open frame deep enough for a pair
// of winches. Keep their cables outboard and the entire top clear.
function glacierWinches(g: FieldGeometry, box: WorldOBB) {
  const { paint, enamel, signal } = fieldSites.calibration;
  const z = box.hz * 0.9, post = -box.hx * 0.21;
  for (const s of [-1, 1]) {
    g.frame(box, s);
    for (const end of [z, -z]) {
      g.box([post, -2.91, end], 0.54, 0.68, 0.55, paint);
      g.beam([post, -3.1, end], [0.86, -0.48, end], 0.23, 0.32, steel);
      g.box([-0.04, -0.46, end], 1.94, 0.25, 0.61, graphite);
      g.box([0.94, -0.45, end], 0.065, 0.14, 0.39, lamp(signal));
    }
    const drum = (dz: number): Point => [0.62, -1.23, z + dz];
    g.pipe(drum(-0.53), drum(0.33), 0.52, black, 12, 0.52, false);
    for (const d of [-0.55, 0.31]) {
      g.pipe(drum(d), drum(d + 0.09), 0.68, paint, 12);
    }
    g.pipe(drum(0.4), drum(0.55), 0.21, brass, 8);
    for (let i = 0; i < 6; i++) {
      const a = i * turn / 6;
      const end: Point = [0.54 * Math.sin(a), 0.54 * Math.cos(a), 0];
      g.wire(drum(0.406), plus(drum(0.406), end), 0.081, enamel);
    }
    for (let i = 0; i < 4; i++) {
      const dz = -0.41 + i * 0.18;
      g.pipe(drum(dz), drum(dz + 0.11), 0.543, steel, 12, 0.543, false);
    }
    g.box([0.62, -0.87, -z], 0.34, 0.64, 0.37, paint);
    g.lead(drum(-0.55), [0.62, -1.04, -z], 0.37);
    g.box([0, -0.44, 0], 0.17, 0.34, 2 * z, steel);
    g.side([0.094, -0.44, 0], 2.44, 0.31, alloy, 'hazard');
  }
}

// Bromeliads sprout at the outer joints of the timber gantries. Arch the
// long blades away from the rope and hang flowers underneath the fronds.
function bromeliads(g: FieldGeometry, box: WorldOBB, seed: number) {
  g.at(box.cx, box.cy, box.cz, box.yaw);
  for (const s of [-1, 1]) {
    const root: Point = [s * 1.94, 0.04, 0];
    for (let i = 0; i < 8; i++) {
      const a = (i - 3.5) * 0.42 + seed * 0.13;
      const reach = 1.3 + Math.sin(i * 4 + seed - s) * 0.44;
      const curl = 0.48 + ((i + seed) % 3) * 0.28;
      const p = (r: number, h: number, w = 0): Point =>
        plus(root, [s * (r * Math.cos(a) - w * Math.sin(a)), h, r * Math.sin(a) + w * Math.cos(a)]);
      const ridge = p(reach * 0.59, curl);
      const tip = p(reach, i % 2 ? -0.24 : curl - 0.28);
      for (const k of [-1, 1]) {
        const edge = p(reach * 0.55, curl - 0.21, 0.17 * k);
        g.face(root, edge, ridge, null, k < 0 ? 0x37834e : 0x629f54);
        g.face(edge, ridge, tip, null, k < 0 ? 0x619c44 : 0xa6bd57);
      }
    }
    const stem: Point = [1.99 * s, -1.27 + 0.21 * seed, 0.27];
    g.wire(root, stem, 0.066, 0x547842);
    for (let i = 0; i < 4; i++) {
      const bud = plus(stem, [0, i * 0.18, -i * 0.035]);
      const end = plus(bud, [(i % 2 ? 0.25 : -0.22) * s, -0.16, 0.08]);
      g.face(bud, end, plus(bud, [0, -0.26, 0.05]), null, i % 2 ? 0xf87939 : 0xffb541);
    }
  }
}

// Two stays hold each triangular daymark out over the edge of the landing.
// The narrow end faces the approach so the diagonal lagoon jump stays open.
function atollMarks(g: FieldGeometry, box: WorldOBB, finish: boolean) {
  const { paint, enamel, signal } = fieldSites[finish ? 'free_flight' : 'twin_mirrors'];
  const height = finish ? 5.1 : 4.15;
  for (const s of [-1, 1]) {
    g.frame(box, s, box.hz * (finish ? 0 : -0.59));
    g.box([0.13, -0.18, 0], 0.91, 0.25, 0.79, steel);
    g.box([0.41, 0, 0], 0.4, 0.61, 0.46, paint, 'metal');
    const p = (y: number): Point => [0.41, y, 0];
    g.pipe(p(0.09), p(height), 0.095, alloy, 7, 0.058);
    g.pipe(p(height), p(height + 0.14), 0.092, lamp(signal), 7);
    g.pipe(p(0.25), p(0.8), 0.128, brass, 7);
    const foot: Point = [0.4, 0.78, 0];
    const head = p(height - 0.13);
    const tip: Point = [2.46, height - 1.04, -0.86];
    g.wire(head, tip, 0.074, enamel);
    g.wire(foot, tip, 0.065, graphite);
    const blend = (a: Point, b: Point, t: number): Point =>
      [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const patch = (i: number, j: number): Point => {
      const t = i / 6, f = j / 5;
      const q = blend(blend(foot, head, f), tip, t);
      q[2] -= 0.36 * Math.sin(Math.PI * f) * Math.sin(Math.PI * t);
      return q;
    };
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 5; j++) {
        const ink = finish ? ((i + j) % 2 ? paint : enamel) :
          i === 4 ? signal : (i === 2 || j === 0 ? enamel : paint);
        g.face(patch(i, j), patch(i + 1, j), patch(i === 5 ? i : i + 1, j + 1),
          i === 5 ? null : patch(i, j + 1), ink, 'fabric');
      }
    }
    for (const z of [-1.41, 1.41]) {
      g.box([0.095, -0.15, z], 0.34, 0.24, 0.4, graphite);
      g.wire([0.15, -0.06, z], p(height * 0.64), 0.045, brass);
    }
    g.box([0.18, -0.19, 0], 0.17, 0.16, 2.89, steel);
  }
}

// A pair of fan-shaped guide lights picks out the cat-leap landing in
// Orion's deep twilight. The apertures turn from blue to white at the rim.
function twilightFans(g: FieldGeometry, box: WorldOBB) {
  const { paint, enamel, signal } = fieldSites.roche_slingshot;
  for (const s of [-1, 1]) {
    g.frame(box, s, box.hz * 0.87);
    g.box([0, -0.23, 0], 1.16, 0.32, 0.71, graphite, 'metal');
    const hub: Point = [0.39, 0.03, 0];
    const spoke = (angle: number, r: number, z: number): Point =>
      plus(hub, [Math.sin(angle) * r, Math.cos(angle) * r, z]);
    for (let i = 0; i < 5; i++) {
      const a = i * 0.28 + 0.04;
      const len = 2.06 - i * 0.17;
      g.beam(hub, spoke(a, len, 0), 0.132, 0.225, paint);
      g.face(spoke(a - 0.025, 0.54, 0.116), spoke(a + 0.025, 0.54, 0.116),
        spoke(a + 0.023, len, 0.116), spoke(a - 0.023, len, 0.116), lamp(signal, 0.68));
      g.beam(spoke(a, len, 0), spoke(a, len + 0.12, 0), 0.14, 0.23, lamp(enamel, 0.26));
    }
    g.pipe(plus(hub, [0, 0, -0.24]), plus(hub, [0, 0, 0.24]), 0.29, steel);
  }
}

// Tensioned dust screens on the exposed lip of the salt flat. Shorter
// approaches have a single screen, alternating sides across the gap.
function dustScreen(g: FieldGeometry, box: WorldOBB, s: number) {
  const { paint, enamel, signal } = fieldSites.grand_harmonic;
  g.frame(box, s);
  const length = box.hz * 1.45;
  const point = (u: number, v: number): Point => [
    0.46 + 0.88 * v + 0.35 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v),
    0.23 + v * (3.84 - u * 1.81) - 0.39 * v * Math.sin(Math.PI * u),
    (0.5 - u) * length,
  ];
  for (let i = 0; i < 8; i++) {
    const u = i / 8, end = (i + 1) / 8;
    g.wire(point(u, 1), point(end, 1), 0.056, graphite);
    for (let j = 0; j < 5; j++) {
      const v = j / 5, top = (j + 1) / 5;
      const color = j === 0 || i === 7 ? paint : j === 3 ? 0xe18b4d : enamel;
      g.face(point(u, v), point(end, v), point(end, top), point(u, top), color, 'fabric');
    }
  }
  g.beam(point(0, 0), point(1, 0), 0.09, 0.12, brass);
  for (const u of [0, 1]) {
    const low = point(u, 0), high = point(u, 1), z = low[2];
    g.box([0.14, -0.24, z], 1.03, 0.32, 0.56, steel);
    g.box([0.48, 0.072, z], 0.31, 0.61, 0.41, paint, 'metal');
    g.pipe(low, high, 0.114, graphite, 7, 0.071);
    g.pipe(high, plus(high, [0, 0.18, 0]), 0.119, lamp(signal), 7);
    g.beam([0.095, -0.17, z], point(u, 0.49), 0.074, 0.11, brass);
    g.box([0.09, -0.21, z * 0.53], 0.24, 0.28, 0.47, graphite);
    g.wire([0.13, -0.14, z * 0.53], point(u, 0.73), 0.044, steel);
  }
}

function heatReturn(g: FieldGeometry, box: WorldOBB) {
  const { paint, signal } = fieldSites.vulcan_caldera;
  for (const s of [-1, 1]) {
    g.frame(box, s);
    const z = box.hz * 0.9;
    g.pipe([0, -0.61, z], [0, -0.61, -z], 0.26, brass);
    for (const end of [z, -z]) {
      g.box([-0.37, -0.82, end], 1.39, 0.51, 0.68, graphite, 'vent');
      g.beam([0, -0.68, end], [-0.84, -1.72, end], 0.23, 0.46, paint);
      g.box([0.34, -0.81, end], 0.065, 0.078, 0.51, lamp(signal, 0.35, 0.29));
    }
  }
}

function frostGate(g: FieldGeometry, box: WorldOBB) {
  const { paint, signal, enamel } = fieldSites.borealis_fjord;
  for (const s of [-1, 1]) {
    g.frame(box, s, box.hz);
    // Anchor the down arrows on the outside posts. The marked line lies
    // across the real bottom of the beam, with full slide clearance below.
    const x = -0.21 * box.hx;
    g.box([x, -1.11, -0.17], 0.52, 1.39, 0.18, paint);
    g.face([x - 0.176, -0.69, -0.07], [x - 0.176, -1.75, -0.07],
      [x + 0.176, -1.75, -0.07], [x + 0.176, -0.69, -0.07], lamp(enamel), 'arrow');
    g.front([x, -0.235, 0.022], 1.47, 0.12, lamp(signal));
    for (let i = 0; i < 9; i++) {
      const a = 0.32 * Math.sin(2.4 * i + s);
      const start: Point = [-0.13 - 0.24 * i, -0.076, 0.032];
      const depth = Math.min(0.54, 0.33 + a);
      g.pipe(start, plus(start, [0.041, -depth, 0.029]), 0.135,
        i % 2 ? 0x95dceb : 0xc5eaf1, 5, 0);
    }
  }
}

export function buildCourseFittings(g: FieldGeometry, course: ParkourCourse) {
  let vine = 0;
  for (const p of course.pieces) {
    if (p.kind === 'vine_anchor') bromeliads(g, p.obb, vine++);
    const box = p.obb;
    switch (p.id) {
      case 'cal_drop_platform': glacierWinches(g, box); break;
      case 'tm_motu_landing_ledge': atollMarks(g, box, false); break;
      case 'ff_coral_finish_ledge': atollMarks(g, box, true); break;
      case 'orion_cat_ledge': twilightFans(g, box); break;
      case 'gh_punch_ledge_1': dustScreen(g, box, -1); break;
      case 'gh_punch_ledge_2': dustScreen(g, box, 1); break;
      case 'gh_punch_ledge_3':
        dustScreen(g, box, -1);
        dustScreen(g, box, 1);
        break;
      case 'vc_thermal_ledge_1': heatReturn(g, box); break;
      case 'bf_ice_slide_arch': frostGate(g, box); break;
    }
  }
}
