import type { ParkourCourse } from '../sim/surface/parkourCoursesA';
import type { ResolvedParkourPiece } from '../sim/surface/parkourTypes';
import { FieldGeometry, graphite, steel, timingLens, type Paint } from './fieldGeometry';
import { fieldSites, type SignRect } from './fieldSigns';

const white = 0xffffff;

/** Cap the two rows of stanchions that carry each exposed end. Match the
 * post spacing in the slab renderer. The return and web close the underside
 * without extending down through the central swim path below long piers. */
function crossheads(g: FieldGeometry, p: ResolvedParkourPiece) {
  const { hx, hz, hy } = p.obb;
  const postW = Math.min(.44, hx * .24);
  const postD = Math.min(.44, postW * 1.15);
  const span = hz - Math.max(postD * .55 + .12, hz * .1);
  const edge = Math.min(.915 * hx, .79 * hx + .32);
  const t = -2 * hy + .013;
  const h = Math.min(.36, .14 + hx * .06);
  const b = t - h, d = postD * .5 + .062;
  const panels = Math.ceil(edge / 1.5);
  const w = 2 * edge / panels;
  for (const end of [-1, 1]) {
    const z = end * span, inside = z - end * d, face = z + end * d;
    for (let i = 0; i < panels; i++) {
      g.front([(i + .5) * w - edge, t - h / 2, face], w, h, white, 'web');
    }
    g.front([0, t - h / 2, inside], 2 * edge, h, graphite);
    for (const side of [-1, 1]) g.side([side * edge, t - h / 2, z], d * 2, h, white, 'latch');
    // Short slabs have a chamfer deeper than the outer half of the cap.
    if (span + d > hz * .92) g.top([0, t, z], edge * 2, d * 2, graphite, 'solid');
    g.top([0, b, z], edge * 2, d * 2, steel, 'solid');
  }
  // Longitudinal stringers land on the same uprights. The pressed side
  // panels close against the cap ends and stop short of the coping.
  const length = 2 * (span - d), depth = h * .81;
  const sections = Math.ceil(length / 3.5), pitch = length / sections;
  const outer = Math.min(edge - .02, .79 * hx + postW * .55), inner = outer - .34;
  for (const side of [-1, 1]) {
    const y = t - depth / 2;
    g.side([side * inner, y, 0], length, depth, graphite);
    g.top([side * (inner + outer) / 2, t - depth, 0], outer - inner, length, steel, 'solid');
    for (let i = 0; i < sections; i++) {
      g.side([side * outer, y, (i + .5) * pitch - length / 2], pitch, depth, white, 'web');
    }
  }
}

/** Equipment lives in the apron between the central runner and the painted
 * edge. The narrow start piers only have room for sealed timing lenses. */
export function buildDeckMargins(
  g: FieldGeometry, course: ParkourCourse, lane: readonly ResolvedParkourPiece[], near: boolean,
) {
  const { world, startPos, startYaw } = course;
  const { signal } = fieldSites[world];
  const sin = Math.sin(startYaw), cos = Math.cos(startYaw);
  const pieces = course.pieces.concat(lane.filter(p => !course.pieces.some(q => q.id === p.id)));
  function trim(p: ResolvedParkourPiece) {
    if (p.kind !== 'ledge' || p.obb.hz < 3 || p.id.endsWith('_slide_arch')) return;
    const dx = p.x - startPos.x, dz = p.z - startPos.z;
    if ((Math.hypot(dx, dz) < 60) !== near) return;
    const { hx, hz, hy } = p.obb;
    const y = .01, ahead = -dx * sin - dz * cos;
    g.frame(p.obb);
    if (p.deckY - p.supportSurfaceY > 2 * hy + .12 || p.id === lane[0]?.id || p.id === lane[3]?.id) {
      crossheads(g, p);
    }

    // A wall, a raised return pad or a neighbouring spur can occupy part
    // of this apron. Leave complete panels out underneath those mounts.
    const occupied: { x: number; z: number; w: number; d: number }[] = [];
    for (const other of pieces) {
      if (other === p || other.deckY < p.deckY + y) continue;
      for (const o of other.kind === 'chimney_pair' ? other.extraObbs : [other.obb]) {
        if (o.cy - o.hy > p.deckY + .15) continue;
        const rx = o.cx - p.x, rz = o.cz - p.z;
        const x = rx * p.obb.rx + rz * p.obb.rz, z = rx * p.obb.fx + rz * p.obb.fz;
        const c = Math.abs(o.rx * p.obb.rx + o.rz * p.obb.rz);
        const s = Math.abs(o.fx * p.obb.rx + o.fz * p.obb.rz);
        const w = c * o.hx + s * o.hz + .08, d = c * o.hz + s * o.hx + .08;
        if (Math.abs(x) < hx + w && Math.abs(z) < hz + d) occupied.push({ x, z, w, d });
      }
    }
    function plate(x: number, z: number, w: number, d: number, ink: Paint, tile: SignRect) {
      for (const o of occupied) {
        if (Math.abs(o.x - x) < o.w + w / 2 && Math.abs(o.z - z) < o.d + d / 2) return;
      }
      g.top([x, y, z], w, d, ink, tile, tile !== 'socket' && d > w);
    }

    // The timing pair advances along both actual run-ups, in metres from
    // the start. It never repeats during a run or fires on a camera flyby.
    if (near && ahead - hz < 20) {
      const x = hx < 1.6 ? .53 : Math.min(hx - .64, 1.53);
      for (let distance = 1; distance < 20; distance += 3.15) {
        const z = ahead - distance;
        if (Math.abs(z) + .89 >= hz) continue;
        const lens = timingLens(signal, (distance - 1) / 11);
        for (const s of [-1, 1]) {
          plate(s * x, z, hx < 2.2 ? .115 : .167, 1.13, lens, 'lens');
        }
      }
    }
    if (hx < 2.75) return;

    // Segmented drainage channels, and staggered inspection covers where
    // the apron is wide enough. Keep the cover density low on long bridges.
    const run = hz * 2 - 1.4;
    const bays = Math.max(1, Math.round(run / 5.15));
    const pitch = run / bays;
    const cover = Math.min(1.68, hx - 2.77);
    const x = 1.71 + Math.max(.18, cover / 2);
    for (let i = 0; i < bays; i++) {
      const z = run / 2 - (i + .5) * pitch;
      for (const s of [-1, 1]) {
        const access = (i % 2 ? 1 : -1) === s;
        // Narrow punch ledges turn the door to follow the long edge.
        if (access && cover >= .18 && cover < .94 && i === Math.floor(bays / 2)) {
          const width = Math.min(.92, hx - 2.34);
          plate(s * (1.71 + width / 2), z, width, width * 1.59, white, 'hatch');
          continue;
        }
        plate(s * (hx - .81), z, .37, pitch * .76, white, 'drain');
        if (cover < .39) continue;
        if (access && cover >= .94) {
          // On a long starting slab, put the first door beside the line
          // instead of cutting it off underneath the chase camera.
          const beside = near && i === 0 && z > ahead && z - ahead < pitch / 2;
          plate(s * x, beside ? ahead - .57 : z, cover, cover * .63, white, 'hatch');
        } else {
          plate(s * x, z + .33 * pitch, .37, .41, white, 'socket');
        }
      }
    }
  }
  for (const p of pieces) trim(p);
}
