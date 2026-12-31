import type { FlightWorld } from '../sim/flightMastery';
import {
  getDockRampProfile, type DockRampProfile, type LandingDockDef,
} from '../sim/surface/shoreDocksData';
import {
  FieldGeometry, alloy, black, brass, graphite, lamp, steel, type Paint, type Point,
} from './fieldGeometry';
import { berthSigns, fieldSites, type FieldSite, type SignRect } from './fieldSigns';

const white = 0xffffff;

/** Local airfield equipment fits above the sweep of the windsock.
 *  Returns the bearing for the red obstruction light. */
function mastHead(g: FieldGeometry, world: FlightWorld, x: number, z: number): Point {
  const { paint, enamel, signal } = fieldSites[world];
  const p = (h: number, along = 0, outside = 0): Point => [x + outside, 6.82 + h, z + along];
  g.box(p(0.045, 0, 0.16), 0.66, 0.14, 0.4, graphite);
  switch (world) {
    case 'calibration': {
      // Directional radio link to the glacier repeater.
      g.pipe(p(0), p(1.48), 0.103, paint, 6);
      g.box(p(0.77), 0.19, 0.15, 3.54, graphite);
      for (let k = -4; k <= 4; k++) {
        if (!k) continue;
        const r = 0.43 + k * 0.051;
        g.wire(p(0.77 - r, 0.414 * k), p(0.77 + r, 0.414 * k), 0.082, enamel);
      }
      return p(1.47);
    }
    case 'twin_mirrors': {
      // Sealed marine radar. A rubber seal divides the two moulded halves.
      const profile = [0.19, 0.42, 0.54, 0.56, 0.51, 0.38, 0.15];
      for (let i = 0; i < profile.length - 1; i++) {
        const y = 0.09 + i * 0.18;
        g.pipe(p(y, 0, 0.26), p(y + 0.18, 0, 0.26), profile[i],
          i < 2 ? paint : enamel, 12, profile[i + 1], false);
      }
      g.pipe(p(0.58, 0, 0.26), p(0.64, 0, 0.26), 0.57, graphite, 12);
      return p(1.17, 0, 0.26);
    }
    case 'roche_slingshot': {
      // Paired approach cameras on a common sight line.
      g.pipe(p(0.09), p(1.06), 0.08, brass, 6);
      for (const s of [-1, 1]) {
        g.beam(p(0.069), p(0.85, s * 0.76), 0.14, 0.18, enamel);
        g.pipe(p(0.85, s * 0.76, 0.54), p(0.85, s * 0.76, -0.13), 0.28, graphite, 10, 0.35);
        g.pipe(p(0.85, s * 0.76, -0.1), p(0.85, s * 0.76, -0.19), 0.37, paint, 10);
        g.pipe(p(0.85, s * 0.76, -0.19), p(0.85, s * 0.76, -0.27), 0.23, lamp(signal, 0.2), 10);
      }
      return p(1.05);
    }
    case 'grand_harmonic': {
      // Steep solar collector sheds dust off the lower edge.
      const low = (v: number) => p(0.34, v, -0.12), high = (v: number) => p(1.29, v, 0.78);
      for (const s of [-1, 1]) {
        g.beam(p(0.08), p(0.691, s * 1.39, 0.38), 0.13, 0.1, paint);
        g.face(low(0), low(1.52 * s), high(1.52 * s), high(0), white, 'cell');
        g.beam(low(1.52 * s), high(1.52 * s), 0.086, 0.12, alloy);
      }
      g.beam(p(0.716, -1.55, 0.37), p(0.716, 1.55, 0.37), 0.11, 0.155, graphite);
      g.beam(low(-1.58), low(1.58), 0.105, 0.13, graphite);
      g.beam(high(-1.58), high(1.58), 0.105, 0.13, enamel);
      return high(0);
    }
    case 'velvet_shear': {
      // Open rain collector and tipping-bucket drain.
      g.pipe(p(0.08, 0, 0.36), p(0.63, 0, 0.36), 0.19, brass, 8);
      g.pipe(p(0.56, 0, 0.36), p(1.19, 0, 0.36), 0.21, paint, 12, 0.68, false);
      g.pipe(p(0.62, 0, 0.36), p(1.19, 0, 0.36), 0.16, graphite, 12, 0.58, false);
      const rim = (i: number, r: number) =>
        p(1.19, r * Math.sin(i * Math.PI / 6), 0.36 + r * Math.cos(i * Math.PI / 6));
      for (let i = 0; i < 12; i++) {
        g.face(rim(i, 0.69), rim(i + 1, 0.69), rim(i + 1, 0.57), rim(i, 0.57), enamel);
      }
      g.beam(p(0.07), p(0.17, -0.89), 0.11, 0.14, graphite);
      g.wire(p(0.17, -0.89), p(1.19, -0.89), 0.12, alloy);
      return p(1.18, -0.89);
    }
    case 'vulcan_caldera': {
      // Stacked ceramic radiation shields around the air thermometer.
      g.pipe(p(0.11, 0, 0.23), p(1.26, 0, 0.23), 0.21, graphite, 8);
      for (let j = 0; j < 5; j++) {
        const h = 0.18 + j * 0.22;
        g.pipe(p(h, 0, 0.23), p(h + 0.138, 0, 0.23), 0.54, j % 2 ? paint : enamel, 10, 0.38);
      }
      return p(1.26, 0, 0.23);
    }
    case 'borealis_fjord': {
      // Splayed antennae stay separated even with a crust of rime.
      g.box(p(0.17), 0.28, 0.22, 2.1, paint);
      for (let i = -3; i <= 3; i++) {
        const h = 1.97 - Math.abs(i) * 0.36;
        g.pipe(p(0.24, i * 0.31), p(h, i * 0.54), 0.072, enamel, 6, 0.043, false);
        if (i) g.pipe(p(h - 0.06, i * 0.54), p(h + 0.11, i * 0.54), 0.079, lamp(signal), 6);
      }
      return p(1.96);
    }
    case 'free_flight': {
      // Caged floodlight on the remote traverse strip.
      g.box(p(0.24, 0, 0.25), 0.43, 0.34, 0.39, steel);
      g.pipe(p(0.86, 0, 0.86), p(0.86, 0, 0.01), 0.38, paint, 12, 0.66);
      g.pipe(p(0.86, 0, 0.06), p(0.86, 0, -0.13), 0.68, graphite, 12);
      g.pipe(p(0.86, 0, -0.12), p(0.86, 0, -0.17), 0.58, lamp(signal, 0.31), 12);
      for (let i = -2; i <= 2; i++) {
        const r = Math.sqrt(0.65 ** 2 - (i * 0.213) ** 2);
        g.wire(p(0.86 + i * 0.213, -r, -0.21), p(0.86 + i * 0.213, r, -0.21), 0.052, steel);
        for (const s of [-1, 1]) {
          g.wire(p(0.86 + i * 0.213, r * s, -0.21), p(0.86 + i * 0.213, r * s, -0.08), 0.052, steel);
        }
      }
      return p(1.5);
    }
  }
}

/** The existing windsock carries the weather repeater, berth board and light.
 *  The sign projects along the curb, clear of the apron and turning fabric. */
function weatherPost(g: FieldGeometry, p: DockRampProfile, world: FlightWorld, berth: SignRect, airfield: boolean) {
  const x = p.halfWid - 1.05, z = p.flatEndZ - 1.8;
  const { paint, signal, enamel } = fieldSites[world];
  const mast = (y: number): Point => [x, y, z];
  g.box(mast(0.45), 0.38, 0.83, 0.42, graphite);
  g.side([x - 0.2, 0.52, z], 0.36, 0.18, white, 'latch', true);
  g.side([x - 0.2, 0.28, z], 0.37, 0.061, white, 'hazard');
  g.pipe(mast(0.84), mast(1.14), 0.17, paint, 8, 0.13, false);
  g.pipe(mast(1.41), mast(1.78), 0.132, enamel, 8, 0.13, false);
  g.pipe(mast(6.29), mast(6.82), 0.069, steel, 6, 0.069, false);
  const [bx, by, bz] = airfield ? mastHead(g, world, x, z) : mast(6.81);
  g.pipe([bx, by, bz], [bx, by + 0.13, bz], 0.19, graphite, 6);
  g.pipe([bx, by + 0.12, bz], [bx, by + 0.33, bz], 0.144, lamp(0xff8358, 0.23, 0.53), 6, 0.093);

  const sx = x, sz = z - 2.04;
  g.box([sx, 3.39, sz], 0.14, 1.06, 3.49, graphite);
  g.side([sx + 0.078, 3.39, sz], 3.34, 0.94, lamp(white, 0.24), berth);
  g.side([sx - 0.078, 3.39, sz], 3.34, 0.94, lamp(white, 0.24), berth, true);
  g.box([sx, 3.96, sz], 0.24, 0.105, 3.56, paint);
  g.box([sx, 2.84, sz], 0.17, 0.07, 3.54, lamp(signal, 0.34));
  g.beam(mast(2.87), [sx, 2.88, z - 0.36], 0.15, 0.14, steel);
  g.beam(mast(3.92), [sx, 3.93, z - 0.36], 0.15, 0.14, steel);
  g.beam(mast(2.21), [sx, 2.82, sz - 0.75], 0.1, 0.125, steel);
  g.wire(mast(4.4), [sx, 3.96, sz - 1.58], 0.043);
}

function approachPaint(
  g: FieldGeometry,
  p: DockRampProfile,
  site: FieldSite,
  berth: SignRect,
  airfield: boolean,
) {
  // Project each strip onto its own plane so the paint follows the actual
  // incline. Split at both hinges to avoid ribbons hanging over the ramps.
  const surface = (x: number, z: number): Point => {
    const drop = z > p.flatEndZ ? p.waterDropM * (z - p.flatEndZ) / p.waterRampM
      : z < p.flatStartZ ? p.landDropM * (p.flatStartZ - z) / p.landRampM : 0;
    return [x, 0.014 - drop, z];
  };
  const mark = (x: number, z: number, width: number, length: number, ink: Paint, tile?: SignRect) => {
    const a = x - width / 2, b = x + width / 2, c = z + length / 2, d = z - length / 2;
    g.face(surface(a, c), surface(b, c), surface(b, d), surface(a, d), ink, tile);
  };
  const mid = (p.flatStartZ + p.flatEndZ) / 2;
  const { paint, enamel } = site;
  const number = lamp(white, 0.23);
  for (const end of [-1, 1]) {
    const hinge = end > 0 ? p.flatEndZ : p.flatStartZ;
    const ramp = end > 0 ? p.waterRampM : p.landRampM;
    // Faces the pilot across the pad. Keep the H and centerline LEDs clear.
    const w = airfield ? 6.96 : 5.46;
    mark(0, hinge - 1.69 * end, -end * w, -end * w * 0.282, number, berth);
    for (const side of [-1, 1]) {
      const outer = side * (p.halfWid - 1.89);
      const middle = hinge + end * ramp * 0.5;
      mark(outer, middle, 0.142, ramp - 0.2, enamel);
      mark(side * (p.halfWid - 0.54), middle, 0.45, ramp - 0.2, paint);
      const keys = airfield ? 5 : 3;
      const span = (p.halfWid - 3.51) / keys;
      for (let j = 0; j < keys; j++) {
        const x = 1.29 + (j + 0.5) * span;
        mark(x * side, hinge + ramp * 0.33 * end, span * 0.41, ramp * 0.45, enamel);
      }
      mark(outer - side * 0.44, hinge - 0.82 * end, -end * 0.74, -end * 0.73, number, 'badge');
      mark(outer - side * 0.55, hinge - 2.06 * end, 0.98, 0.37, alloy, 'vent');
      // Inspection doors and wheel lashings flank each ramp transition.
      // The transverse strip drains spray at the bottom of the approach.
      const shoulder = side * (p.halfWid - 4.28);
      mark(shoulder, mid + end * p.flatLen * .307, end * 1.83, end * 1.15, white, 'hatch');
      mark(shoulder + side * 1.48, mid + end * p.flatLen * .307, .43, .49, white, 'socket');
      mark(shoulder, hinge + end * ramp * .82, 3.52, .37, white, 'drain');
    }
  }
  for (const side of [-1, 1]) {
    const x = (p.halfWid - 1.89) * side;
    mark(x, mid, 0.142, p.flatLen - 0.2, enamel);
    mark(x + 0.19 * side, mid, 0.135, p.flatLen - 0.2, paint);
    const offset = (p.halfWid - 2.62) * side;
    if (airfield) {
      // Narrow service hatches outside the touchdown ring.
      for (const end of [-1, 1]) {
        mark(offset, mid + 1.6 * end, 1.14, 0.58, alloy, 'latch');
        mark(offset, mid + 2.16 * end, 1.14, 0.21, white, 'hazard');
      }
      mark(offset, mid, 1.14, 1.96, alloy, 'vent');
    } else {
      // Launch piers reserve a pair of painted board/sail rigging bays.
      g.face(surface(offset - 0.35, mid + 2.68), surface(offset - 0.35, mid - 2.68),
        surface(offset + 0.35, mid - 2.68), surface(offset + 0.35, mid + 2.68), number, 'ruler');
      for (const end of [-1, 1]) {
        mark(offset - 0.81 * side, mid + 2.59 * end, 0.87, 0.17, paint);
      }
      mark(offset - 1.53 * side, mid, 0.13, 5.36, paint);
    }
  }
}

/** Shallow rubber dock fenders or recessed airfield cooling grilles. */
function edgeFittings(g: FieldGeometry, p: DockRampProfile, kind: LandingDockDef['kind'], site: FieldSite) {
  const mid = (p.flatStartZ + p.flatEndZ) / 2;
  const airfield = kind === 'aircraft_pad';
  for (const side of [-1, 1]) {
    const x = p.halfWid * side;
    g.side([x + side * 0.012, -0.29, mid], p.flatLen - 0.18, 0.58, graphite);
    g.side([x + side * 0.022, 0.034, mid], p.flatLen - 0.18, 0.123, site.paint);
    const rows = Math.max(2, Math.floor(p.flatLen / 11) + 1);
    for (let i = 0; i < rows; i++) {
      const z = p.flatStartZ + 1.2 + i * (p.flatLen - 2.4) / (rows - 1);
      g.side([x - .314 * side, -.89, z], .54, .35, white, 'latch');
    }
    for (let j = -1; j <= 1; j++) {
      const z = mid + j * p.flatLen * 0.343;
      // The sill closes the back of each tapered fender. Keep the lamps
      // recessed between them, inboard of the rubber rubbing surface.
      const ice = kind === 'ice_shelf_ramp';
      const nx = x + side * (airfield || ice ? .16 : .31);
      const d = airfield ? 1.16 : ice ? 1.93 : 1.37;
      const finish = airfield ? steel : ice ? alloy : black;
      const at = (v: number, s: number, outer: boolean): Point => outer
        ? [nx, -.36 + v * .212, z + s * (d - .15)]
        : [x, -.36 + v * .31, z + s * d];
      for (const s of [-1, 1]) {
        g.face(at(-1, s, false), at(-1, s, true), at(1, s, true), at(1, s, false), finish);
        g.face(at(s, -1, false), at(s, 1, false), at(s, 1, true), at(s, -1, true), finish);
      }
      g.side([nx, -.36, z], 2 * d - .30, .424, airfield || ice ? white : 0x52616a,
        airfield ? 'vent' : ice ? 'hazard' : 'web');
      g.side([x + side * .025, -.29, z + 2.74], 1.16, .157, lamp(site.signal, .38), 'lens');
    }
  }
}

export function buildDockFittings(g: FieldGeometry, dock: LandingDockDef, world: FlightWorld, index: number) {
  const berth = berthSigns[index] ?? 'badge';
  const p = getDockRampProfile(dock);
  const site = fieldSites[world];
  g.at(dock.pos.x, dock.deckY, dock.pos.z, dock.yawRad);
  weatherPost(g, p, world, berth, dock.kind === 'aircraft_pad');
  approachPaint(g, p, site, berth, dock.kind === 'aircraft_pad');
  edgeFittings(g, p, dock.kind, site);
}
