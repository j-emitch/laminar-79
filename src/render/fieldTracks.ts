import * as THREE from 'three';
import { sampleRenderedInnerGridHeight } from '../sim/surface/surfacePhysicsData';
import type { SpeederPropDef } from '../sim/surface/speederPropsData';
import type { TerrainField } from '../sim/terrain';
import { FieldGeometry, alloy, black, graphite, lamp, steel, type Paint, type Point } from './fieldGeometry';
import type { SignRect } from './fieldSigns';

type Grade = (x: number, z: number) => number;
const white = 0xffffff;

/** The runtime measures lateral distance along local X, travel along local Z.
 *  All heights here are relative to the trigger, including on a side slope. */
function gradeAt(p: SpeederPropDef, terrain?: TerrainField): Grade {
  if (!terrain || p.onWater) return () => 0;
  const c = Math.cos(p.yawRad), s = Math.sin(p.yawRad);
  return (across, along) => {
    const x = p.pos.x + across * c + along * s, z = p.pos.z - across * s + along * c;
    return sampleRenderedInnerGridHeight(terrain, x, z, true) - p.pos.y;
  };
}

function foundation(grade: Grade, x: number, z: number, w: number, d: number): number {
  return Math.min(grade(x, z),
    grade(x - w, z - d), grade(x + w, z - d),
    grade(x + w, z + d), grade(x - w, z + d),
  ) - .5;
}

/** Eight-sided castings make a continuous shoe on both land and pontoon gates. */
function casting(g: FieldGeometry, x: number, w: number, d: number, y0: number, y1: number, paint: Paint) {
  const b = w * .25;
  const corners = [
    [-w + b, -d], [w - b, -d], [w, -d + b], [w, d - b],
    [w - b, d], [-w + b, d], [-w, d - b], [-w, -d + b],
  ];
  const ring = (y: number) => corners.map(([u, v]): Point => [x + u, y, v]);
  const lo = ring(y0), hi = ring(y1);
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    g.face(lo[j], lo[i], hi[i], hi[j], paint);
    if (i > 0 && i < 7) {
      g.face(hi[0], hi[j], hi[i], null, paint);
      g.face(lo[0], lo[i], lo[j], null, paint);
    }
  }
}

function buildGate(g: FieldGeometry, p: SpeederPropDef, grade: Grade, paint: number) {
  const half = Math.max(5, p.lengthM / 2), height = Math.max(7, p.radiusM);
  const strip = lamp(paint, .58, .22);
  // Keep the header level at the trigger ceiling. The two stanchions can
  // differ by several metres along the ridges and the edges of a salt flat.
  g.box([0, height, 0], 2 * half + 1.2, .9, 1.45, graphite);
  g.box([0, height - .43, 0], 2 * half - 1.04, .12, .46, strip);
  for (const side of [-1, 1]) {
    const x = side * half, base = grade(x, 0) + .8;
    casting(g, x, 1.3, 1.8, foundation(grade, x, 0, 1.3, 1.8), base, steel);
    casting(g, x, .91, 1.24, base, base + .16, graphite);
    g.box([x, (base + height) / 2, 0], .95, height - base, 1.55, graphite, 'metal');
    g.box([x - side * .51, (base + height) / 2, 0], .15, height - base - .5, .65, strip);
    for (const y of [base + .46, height - .95]) casting(g, x, .58, .88, y - .21, y + .21, paint);
    g.beam([x, height - 2, 0], [x - side * 2.3, height - .31, 0], .32, .44, alloy);
    // Both directions score. Mirror the type on the rear faces, but keep
    // arrows converging on the same physical opening from either approach.
    for (const end of [-1, 1]) {
      const plate = (cx: number, y: number, depth: number, w: number, h: number,
        color: Paint, tile: SignRect, flip = end < 0) => {
        const l = cx - w / 2, r = cx + w / 2, z = end * depth;
        g.face([l, y - h / 2, z], [r, y - h / 2, z], [r, y + h / 2, z], [l, y + h / 2, z], color, tile, flip);
      };
      if (side < 0) plate(0, height, .747, 2.82, .78, lamp(white, .42), 'boost');
      plate(x * .57, height, .746, 3.1, .81, lamp(white, .4), 'arrow', side > 0);
      plate(x, height, .794, .77, .77, white, 'badge');
      plate(x, base - .23, 1.817, 1.74, .31, white, 'hazard');
      plate(x, base + 1.07, .793, .73, .38, white, 'latch');
      const span = height - base - 2.85;
      plate(x - side * .30, base + 1.42 + span / 2, .792, .19, span, strip, 'solid');
      plate(x + side * .10, height - 1.64, .793, .47, .33, white, 'vent');
    }
  }
}

function buildRail(g: FieldGeometry, p: SpeederPropDef, grade: Grade, paint: number) {
  const half = Math.max(4, p.lengthM / 2), count = Math.ceil(half / 1.5);
  const strip = lamp(paint, .50, .18), ink = lamp(white, .35);
  const edge = .055, skirt = -.14;
  // A land sail rides just 18 cm above grade. Inlay the plates 6 cm proud
  // of the surface, following both the running slope and the crossfall.
  function section(z: number) {
    const left = grade(-.54, z), right = grade(.54, z);
    const edgeL = grade(-.75, z), edgeR = grade(.75, z);
    const center = grade(0, z);
    const seam = Math.abs(z) < half && Math.abs(center - (left + right) / 2) > .012;
    function point(x: number, y = .06): Point {
      const floor = x < -.54 ? edgeL : x > .54 ? edgeR : left + (right - left) * (x + .54) / 1.08;
      return [x, (x === 0 && seam ? center : floor) + y, z];
    }
    return { point, z, seam, edgeL, edgeR, center };
  }
  for (const end of [-1, 1]) {
    let last = section(0);
    function panel(next: ReturnType<typeof section>, tile: SignRect = 'metal', arrow = false) {
      // A terrain triangle edge can cross a steel plate. Split the affected
      // plates along the track and down the middle at sharp changes in grade.
      if (Math.abs(next.z) <= half && Math.abs(next.z - last.z) > .4) {
        const mid = section((next.z + last.z) / 2);
        const error = Math.max(
          Math.abs(mid.edgeL - (next.edgeL + last.edgeL) / 2),
          Math.abs(mid.edgeR - (next.edgeR + last.edgeR) / 2),
          Math.abs(mid.center - (next.center + last.center) / 2),
        );
        if (error > .018) {
          panel(mid);
          panel(next);
          return;
        }
      }
      const inner = last.point, outer = next.point;
      const w = .54 * end;
      if (last.seam || next.seam) {
        g.face(outer(-w), outer(0), inner(0), inner(-w), steel, tile);
        g.face(outer(0), outer(w), inner(w), inner(0), steel, tile);
      } else {
        g.face(outer(-w), outer(w), inner(w), inner(-w), tile === 'metal' ? steel : ink, tile);
      }
      if (arrow) {
        const a = .42 * end;
        g.face(outer(a, .071), inner(a, .071), inner(-a, .071), outer(-a, .071), ink, 'arrow');
      }
      for (const side of [-1, 1]) {
        const x = .54 * side, y = .75 * side, toe = .89 * side;
        g.face(inner(x), outer(x), outer(y, edge), inner(y, edge), strip);
        g.face(inner(y, edge), outer(y, edge), outer(toe, skirt), inner(toe, skirt), graphite);
      }
      last = next;
    }
    for (let i = 1; i <= count; i++) panel(section(end * half * i / count));
    panel(section(end * (half + 2.2)), 'metal', true);
    panel(section(end * (half + 3)), 'skim');
    panel(section(end * (half + 3.3)), 'hazard');
    const cap = last.point;
    g.face(cap(-.54), cap(.54), cap(.75, edge), cap(-.75, edge), graphite);
    g.face(cap(-.75, edge), cap(.75, edge), cap(.89, skirt), cap(-.89, skirt), black);
  }
}

/** A shared indexed draw for rigid equipment. Only floating frames move,
 *  so each gets an independent transform and the same heave as the buoy course. */
export function buildFieldTracks(
  group: THREE.Group, rails: readonly SpeederPropDef[], gates: readonly SpeederPropDef[],
  disposables: Array<{ dispose(): void }>, terrain?: TerrainField, equipmentMaterial?: THREE.MeshStandardMaterial,
) {
  if (!rails.length && !gates.length) return;
  const material = equipmentMaterial ?? new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide, roughness: .61, metalness: .16, emissiveIntensity: 0,
  });
  if (!equipmentMaterial) disposables.push(material);
  const fixed = new FieldGeometry();
  const floating: { mesh: THREE.Mesh; rate: number; phase: number }[] = [];
  function add(g: FieldGeometry, name: string) {
    const mesh = new THREE.Mesh(g.build(), material);
    mesh.name = name;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(mesh.geometry);
    return mesh;
  }
  for (const list of [rails, gates]) {
    list.forEach((p, i) => {
      const g = p.onWater ? new FieldGeometry() : fixed, gate = p.kind === 'boost_gate';
      g.at(p.pos.x, p.pos.y, p.pos.z, p.yawRad);
      const draw = gate ? buildGate : buildRail;
      draw(g, p, gradeAt(p, terrain), new THREE.Color(p.accentHex).getHex());
      if (p.onWater) floating.push({
        mesh: add(g, 'speeder_' + p.id), rate: gate ? 1.2 : 1.45, phase: i * (gate ? 1.7 : 1.1),
      });
    });
  }
  if (fixed.indexCount) add(fixed, 'speeder_ground_tracks');
  return (time: number) => {
    for (const body of floating) body.mesh.position.y = Math.sin(time * body.rate + body.phase) * .14;
  };
}
