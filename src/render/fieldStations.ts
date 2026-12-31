import * as THREE from 'three';
import type { OrbitingBodyRuntime } from '../sim/gravity';
import type { ParkourCourse } from '../sim/surface/parkourCoursesA';
import type { ResolvedParkourPiece, WorldOBB } from '../sim/surface/parkourTypes';
import type { LandingDockDef } from '../sim/surface/shoreDocksData';
import { getWaterWaveProfile } from '../sim/surface/waterWavesData';
import { buildCourseFittings } from './fieldCrossings';
import { buildDockFittings } from './fieldDocks';
import { FieldGeometry, graphite, lamp, steel } from './fieldGeometry';
import { instruments, powerRail, trackInstrument } from './fieldInstruments';
import { buildDeckMargins } from './fieldMargins';
import { buildRangeSite } from './fieldRange';
import { buildSignSheet, fieldSites, type FieldSite } from './fieldSigns';

const white = 0xffffff;

function stationMaterial(sheet: THREE.Texture | null, lighting: { value: THREE.Vector3 }) {
  const material = new THREE.MeshStandardMaterial({
    map: sheet, roughness: 0.61, metalness: 0.16, vertexColors: true, emissiveIntensity: 0,
    side: THREE.DoubleSide, alphaTest: 0.45,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  material.name = 'field_equipment_enamel';
  // Illuminate lenses and reflective print only. The structure takes the same
  // sun, ambient sky light and distance haze as the course it is mounted on.
  material.customProgramCacheKey = () => 'field_equipment_lamps';
  material.onBeforeCompile = shader => {
    shader.uniforms.uFieldLighting = lighting;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uFieldLighting;
        attribute vec4 aFieldFinish;
        varying vec3 vFieldFinish;
        void setFieldFinish() {
          float response = aFieldFinish.w * uFieldLighting.y;
          if (aFieldFinish.w > .75) {
            float t = uFieldLighting.z - (aFieldFinish.w - .8) * 10.;
            response = .78 * smoothstep(0., .11, t) * (1. - smoothstep(.24, .79, t));
          }
          vFieldFinish = vec3(aFieldFinish.x * uFieldLighting.x + response, aFieldFinish.yz);
        }
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        setFieldFinish();
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFieldFinish;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFieldFinish.y;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFieldFinish.z;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vFieldFinish.x;
      `)
      // A little diffuse bounce and a broad, grazing reflection on the
      // reverse sides of the panels. No additional cubemap or light pass.
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        float grazing = 1.0 - saturate(dot(geometryNormal, geometryViewDir));
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.074, 0.069, 0.065);
        reflectedLight.indirectSpecular += vec3(0.015, 0.020, 0.024) * grazing * grazing;
      `);
  };
  return material;
}

/** The plate sits below the existing luminous contact edge, flush with the wall. */
function wallMarkings(
  g: FieldGeometry,
  box: WorldOBB,
  height: number,
  site: FieldSite,
  mode: 'station' | 'run' | 'chimney',
) {
  g.frame(box);
  const { hx: x, hz: z } = box;
  const { signal, paint, enamel } = site;
  const h = Math.max(2.5, Math.min(5.5, height - 0.13));
  const lens = lamp(signal);
  const label = lamp(white, 0.18);
  if (x > z) {
    // The transverse ice faces are climbs, not horizontal wall runs.
    const w = Math.min(4.4, x * 1.26);
    g.front([0, -1.1, z + 0.018], w, w * 0.21, label, 'title');
    for (const s of [-1, 1]) {
      const mid = (x - 0.62) * s, front = z + 0.023;
      g.front([mid, -1.64, z + 0.01], 0.69, 2.44, graphite);
      g.face(
        [mid + 0.29, -2.61, front], [mid + 0.29, -0.61, front],
        [mid - 0.29, -0.61, front], [mid - 0.29, -2.61, front], label, 'arrow',
      );
      g.front([mid, -2.72, front], 0.63, 0.065, lens);
    }
    return;
  }
  const w = Math.min(1.07, x * 2 - 0.15, (h - 0.54) / 3.5);
  const top = -0.49, depth = w * 3.4;
  g.box([0, top - depth / 2, z + 0.013], w + 0.087, depth + 0.1, 0.038, steel);
  if (mode === 'chimney') {
    // The opposing kick walls lead up. Keep the pair visually distinct
    // from the numbered horizontal traverse immediately before them.
    const a = w * 0.38, b = top - depth * 0.87, t = top - depth * 0.13;
    const f = z + 0.039;
    g.front([0, top - depth / 2, f - 0.005], w, depth, graphite);
    g.face([a, b, f], [a, t, f], [-a, t, f], [-a, b, f], label, 'arrow');
    g.front([0, top - depth * 0.94, f], w, 0.18, white, 'hazard');
  } else {
    g.front([0, top - depth / 2, z + 0.037], w, depth, label, 'staff');
  }
  g.front([0, -0.348, z + 0.021], 2 * x - 0.04, 0.088, lens);
  g.front([0, top - depth - 0.13, z + 0.018], w + 0.06, 0.07, paint);
  if (h > depth + 1.36) {
    g.front([0, -h + 0.37, z + 0.014], w + 0.07, 0.3, graphite);
    g.front([0, -h + 0.37, z + 0.024], w * 0.84, 0.105, lamp(signal, 0.58));
  }
  for (const s of [-1, 1]) {
    const face = s * (x + 0.016), ink = s * (x + 0.029);
    // Corner straps, expansion joints and low-level timing lights. All have
    // less relief than a boot sole, including the two inner chimney faces.
    for (const sign of [-1, 1]) {
      g.side([face, -h / 2 - 0.15, sign * (z - 0.11)], 0.16, h - 0.4, steel);
      g.side([ink, -0.94, sign * (z - 0.11)], 0.17, 0.92, paint);
      g.side([ink, -h + 0.46, sign * (z - 0.11)], 0.17, 0.52, enamel);
    }
    for (let i = 1, n = Math.ceil(z / 2.35); i < n; i++) {
      const seam = 2 * z * i / n - z;
      g.side([s * (x + 0.007), -(h + 0.32) / 2, seam], 0.034, h - 0.32, graphite);
      g.side([face, -0.49, seam], 0.27, 0.19, steel);
      g.side([ink, -0.49, seam], 0.15, 0.07, lens);
    }
    const plaque = Math.min(4.6, z * 1.12);
    const head = z - plaque / 2 - 0.44;
    if (mode === 'station') {
      g.side([face, -1.38, head], plaque + 0.085, plaque * 0.21 + 0.09, graphite);
      g.side([ink, -1.38, head], plaque, plaque * 0.21, label, 'title');
    } else {
      g.side([face, -0.95, z - 1.51], 2.3, 0.31, label, 'ruler');
      g.side([face, -1.34, z - 1.23], 1.73, 0.085, paint);
    }
    const arrowWidth = Math.min(2.74, z * 0.9);
    const y = mode === 'station' ? -Math.min(2.74, h - 0.75) : -Math.min(2.31, h - 0.95);
    const count = z >= 5.2 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0 : (i ? -0.48 : 0.56) * z;
      if (mode === 'chimney') {
        const b = -h + 0.75, top = b + 2.63;
        g.face(
          [face, b, t - 0.37], [face, top, t - 0.37], [face, top, t + 0.37],
          [face, b, t + 0.37], label, 'arrow',
        );
      } else {
        g.side([face, y, t], arrowWidth, arrowWidth * 0.282, lamp(white, 0.25), 'arrow', s < 0);
      }
    }
    const end = -z + 0.68;
    g.side([face, -1.17, end], 0.79, 0.42, white, 'latch');
    g.side([face, -1.52, end], 0.79, 0.17, white, 'hazard');
    g.side([face, -h + 0.24, 0], 2 * z - 0.42, 0.11, graphite);
    const length = Math.min(0.7, z * 0.18);
    for (const pos of [-1, 1]) {
      g.side([ink, -h + 0.24, (z - 0.41 - length / 2) * pos], length, 0.083, lens);
    }
  }
}

function meshOf(batch: FieldGeometry, material: THREE.Material, name: string) {
  const mesh = new THREE.Mesh(batch.build(), material);
  mesh.name = name;
  mesh.receiveShadow = true;
  return mesh;
}

interface Section { end: number; range: number }

/** Keep one draw per family while trimming distant spans of the index buffer.
 *  The frustum bound follows that same range, including any intervening dock. */
function spatialBatch(batch: FieldGeometry, material: THREE.Material, name: string, cuts: Section[]) {
  const mesh = meshOf(batch, material, name);
  const geometry = mesh.geometry, bounds = geometry.boundingSphere!;
  const positions = geometry.getAttribute('position'), indices = geometry.index!;
  const v = new THREE.Vector3();
  const regions = cuts.map(({ end, range }, i) => {
    const start = i ? cuts[i - 1].end : 0;
    const box = new THREE.Box3();
    for (let n = start; n < end; n++) {
      box.expandByPoint(v.fromBufferAttribute(positions, indices.getX(n)));
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    return { start, end, sphere, radiusSq: (range + sphere.radius) ** 2 };
  });
  let first = -1, last = -1;
  return {
    mesh,
    update(focus: THREE.Vector3) {
      let lo = regions.length, hi = -1;
      for (let i = 0; i < regions.length; i++) {
        const r = regions[i];
        if (r.sphere.center.distanceToSquared(focus) <= r.radiusSq) {
          if (i < lo) lo = i;
          hi = i;
        }
      }
      mesh.visible = hi >= 0;
      if (mesh.visible && (lo !== first || hi !== last)) {
        geometry.setDrawRange(regions[lo].start, regions[hi].end - regions[lo].start);
        bounds.copy(regions[lo].sphere);
        for (let i = lo + 1; i <= hi; i++) bounds.union(regions[i].sphere);
        first = lo;
        last = hi;
      }
      return lo === 0;
    },
  };
}

export type TrackingBody = Pick<OrbitingBodyRuntime, 'id' | 'pos'>;
const isPollux = (body: TrackingBody) => body.id === 'pollux_79';

export interface FieldStation {
  group: THREE.Group;
  /** Borrowed by the board course. The station owns the material and its atlas. */
  readonly equipmentMaterial: THREE.MeshStandardMaterial;
  update(x: number, y: number, z: number, time: number, pureFlow: boolean,
    wind?: { x: number; z: number }, orbitingBodies?: readonly TrackingBody[], courseTimeSec?: number): void;
  dispose(): void;
}

/** The course, shore berths and one articulated instrument for the current world. */
export function buildFieldStation(
  course: ParkourCourse,
  lane: readonly ResolvedParkourPiece[],
  docks: readonly LandingDockDef[] = [],
): FieldStation | null {
  const pier = lane.find(p => p.kind === 'wall' || p.kind === 'ice_wall');
  if (!pier) return null;
  const { world, startPos } = course;
  const site = fieldSites[world];
  const outside = Math.sign((pier.x - startPos.x) * pier.obb.rx + (pier.z - startPos.z) * pier.obb.rz) || 1;
  const body = new FieldGeometry(), moving = new FieldGeometry();
  function courseMarkings(near: boolean) {
    buildDeckMargins(body, course, lane, near);
    for (const p of course.pieces) {
      if (p.kind !== 'wall' && p.kind !== 'ice_wall' && p.kind !== 'chimney_pair') continue;
      const distance = Math.hypot(p.x - startPos.x, p.z - startPos.z);
      if ((distance < 60) !== near) continue;
      const boxes = p.kind === 'chimney_pair' ? p.extraObbs : [p.obb];
      const mode = p.kind === 'chimney_pair' ? 'chimney' : distance > 27 && near ? 'station' : 'run';
      for (const box of boxes) wallMarkings(body, box, p.deckY - p.supportSurfaceY, site, mode);
    }
  }
  wallMarkings(body, pier.obb, pier.deckY - pier.supportSurfaceY, site, 'station');
  courseMarkings(true);
  body.frame(pier.obb, outside);
  powerRail(body, world, pier.obb.hz);
  const { build, setback } = instruments[world];
  body.frame(pier.obb, outside, -setback);
  const pivot = build(body, moving);
  const cuts = [{ end: body.indexCount, range: 510 }];
  courseMarkings(false);
  buildCourseFittings(body, course);
  buildRangeSite(body, course);
  if (body.indexCount > cuts[0].end) cuts.push({ end: body.indexCount, range: 410 });

  const fittings = new FieldGeometry();
  const berths = docks.map((dock, i) => {
    buildDockFittings(fittings, dock, world, i);
    return { end: fittings.indexCount, range: 340 };
  });
  const group = new THREE.Group();
  group.name = 'field_station_' + world;
  const light = { value: new THREE.Vector3(1, 0, -1) };
  const sheet = buildSignSheet(world, docks);
  const material = stationMaterial(sheet, light);
  const plant = spatialBatch(body, material, 'survey_station', cuts);
  const pads = docks.length ? spatialBatch(fittings, material, 'berth_fittings', berths) : null;
  const part = meshOf(moving, material, 'survey_instrument');
  const mount = new THREE.Group();
  const wall = pier.obb;
  mount.position.set(wall.cx + outside * wall.hx * wall.rx, pier.deckY, wall.cz + outside * wall.hx * wall.rz);
  mount.rotation.y = wall.yaw;
  mount.translateZ(-setback);
  mount.scale.x = outside;
  part.position.set(...pivot);
  mount.add(part);
  // The tracking station can face either bank. Invert its fixed mounting
  // frame once so the live bearing also works with a mirrored support.
  mount.updateMatrix();
  const bearingFrame = world === 'roche_slingshot' ? mount.matrix.clone().invert() : null;
  const bearing = new THREE.Vector3();
  group.add(plant.mesh, mount);
  if (pads) group.add(pads.mesh);
  const focus = new THREE.Vector3();
  const ratedWind = world === 'grand_harmonic' || world === 'velvet_shear'
    ? getWaterWaveProfile(course.biome).baseWindSpeed : 0;
  const inertia = world === 'grand_harmonic' ? 1.72 : 0.46;
  let lastTime = NaN, rate = 1, rotationTime = 0;
  let disposed = false;
  return {
    group,
    equipmentMaterial: material,
    update(x, y, z, time, pureFlow, wind, orbitingBodies, courseTimeSec) {
      focus.set(x, y, z);
      // Slowly breathing obstruction lamps. Pure Flow keeps a dim steady lens.
      const signal = pureFlow ? 0 : Math.max(0, Math.sin(time * 2.65));
      // A single outward sweep follows the actual course clock, so pausing,
      // aborting and restarting also stop, clear and re-arm the timing lamps.
      const elapsed = courseTimeSec ?? -1;
      light.value.set(pureFlow ? 0.16 : 1, signal * signal,
        !pureFlow && elapsed >= 0 && elapsed < 3 ? elapsed : -1);
      mount.visible = plant.update(focus);
      pads?.update(focus);
      if (ratedWind && wind && Number.isFinite(wind.x) && Number.isFinite(wind.z)) {
        // Use the windsock sample. Integrate exponential spin-up analytically,
        // so the heavy turbine coasts longer than the anemometer after a gust.
        const target = Math.min(1.8, Math.hypot(wind.x, wind.z) / ratedWind);
        const dt = time - lastTime;
        if (dt >= 0) {
          const change = (target - rate) * -Math.expm1(-dt / inertia);
          rotationTime += target * dt - change * inertia;
          rate += change;
        } else {
          rotationTime = time;
          rate = target;
        }
        lastTime = time;
      } else {
        rotationTime = time;
        lastTime = NaN;
      }
      if (!mount.visible) return;
      const target = bearingFrame && orbitingBodies?.find(isPollux)?.pos;
      if (bearingFrame && target) bearing.set(target.x, target.y, target.z).applyMatrix4(bearingFrame).sub(part.position);
      trackInstrument(world, part, pivot, rotationTime, target ? bearing : undefined);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      plant.mesh.geometry.dispose();
      pads?.mesh.geometry.dispose();
      part.geometry.dispose();
      material.dispose();
      sheet?.dispose();
    },
  };
}
