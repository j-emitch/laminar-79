import * as THREE from 'three';
import { mergeStaticGeometries } from '../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import { clamp, lerp, smoothstep, type Vec3 } from '../sim/math';
import type { BoardingTransitionState, Pilot3DPoseKind } from '../sim/vehicleMode';

export interface CraftMountVisualLike {
  group: THREE.Group;
  updateTransition(state: BoardingTransitionState, dt: number, simTime: number): void;
  setParkedPose(
    pos: Vec3,
    yaw: number,
    canopyOpen: number,
    rampDeploy: number,
    onWater: boolean
  ): void;
  dispose(): void;
}

export interface ChronosDartMountHandle {
  visual: CraftMountVisualLike;
  durationSec: number;
  computeKeyframes(
    state: BoardingTransitionState,
    progress: number,
    out: BoardingTransitionState
  ): void;
}

const DURATION_SEC = 1.1;
const CANOPY_SLIDE_DIST_M = 1.35;
const WATER_HOVER_LIFT_M = 0.50;
const WING_HALF_SPAN_M = CRAFT_SPECS.chronos_dart.wingspan * 0.5; // 5.1 m

// Pre-baked pilot/camera waypoints in craft-local coordinates (forward = -Z, +Y up, +X right).
// Feet soles of pilot3dModel rest at local y = 0 relative to pilotWorldPos.
const PILOT_W0_LAND_X = -2.35;
const PILOT_W0_LAND_Y = 0.0;
const PILOT_W0_LAND_Z = -0.78;
const PILOT_W0_LAND_YAW = -Math.PI * 0.42;

const PILOT_W0_WATER_X = -1.96;
const PILOT_W0_WATER_Y = 0.24;
const PILOT_W0_WATER_Z = -0.78;
const PILOT_W0_WATER_YAW = -Math.PI * 0.44;

const PILOT_W1_X = -1.42;
const PILOT_W1_Y = 0.34;
const PILOT_W1_Z = -0.96;
const PILOT_W1_YAW = -Math.PI * 0.38;

const PILOT_W2_X = -0.62;
const PILOT_W2_Y = 0.94;
const PILOT_W2_Z = -1.10;
const PILOT_W2_YAW = -Math.PI * 0.16;

const PILOT_W3_X = 0.0;
const PILOT_W3_Y = 0.72;
const PILOT_W3_Z = -1.14;
const PILOT_W3_YAW = 0.0;

// Two-stage C1-continuous camera cubic Bezier control points (craft-local, u = 0 cockpit <-> u = 1 ext).
// Stage 1 (u in [0, CAM_U_JOIN]): exits straight port & upward above the sliding canopy rail
//   AABB (x in [-0.62, 0.62], y in [1.20, 1.74]+lift) with >= 0.45 m margin for all p in [0.05, 0.95].
// Stage 2 (u in [CAM_U_JOIN, 1]): smooth elevated port-rear sweep clearing forward-swept wings.
const CAM_U_JOIN = 0.25;
const CAM_JOIN_TAN_SCALE = (1 - CAM_U_JOIN) / CAM_U_JOIN; // exact C1 speed & tangent match at seam

const CAM_COCKPIT_X = 0.0;
const CAM_COCKPIT_Y = 1.44;
const CAM_COCKPIT_Z = -1.26;
const CAM_C1_X = -2.75;
const CAM_C1_Y = 2.62;
const CAM_C1_Z = -0.96;
const CAM_C2_X = -2.55;
const CAM_C2_Y = 2.90;
const CAM_C2_Z = -0.62;
const CAM_J_X = -2.78;
const CAM_J_Y = 2.92;
const CAM_J_Z = -0.28;
const CAM_Q1_X = CAM_J_X + (CAM_J_X - CAM_C2_X) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Y = CAM_J_Y + (CAM_J_Y - CAM_C2_Y) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Z = CAM_J_Z + (CAM_J_Z - CAM_C2_Z) * CAM_JOIN_TAN_SCALE;
const CAM_Q2_X = -4.95;
const CAM_Q2_Y = 2.75;
const CAM_Q2_Z = 0.95;

const LOOK_PAN_END_U = 0.06;
const LOOK_COCKPIT_X = 0.0;
const LOOK_COCKPIT_Y = 1.24;
const LOOK_COCKPIT_Z = -8.5;
const LOOK_J_X = -0.24;
const LOOK_J_Y = 1.26;
const LOOK_J_Z = -1.16;
const LOOK_M1_X = -0.58;
const LOOK_M1_Y = 1.18;
const LOOK_M1_Z = -1.18;
const LOOK_M2_X = -0.82;
const LOOK_M2_Y = 1.08;
const LOOK_M2_Z = -1.12;

const CAM_EXT_LAND_X = -5.10;
const CAM_EXT_LAND_Y = 2.08;
const CAM_EXT_LAND_Z = 2.10;
const LOOK_EXT_LAND_X = -1.05;
const LOOK_EXT_LAND_Y = 0.96;
const LOOK_EXT_LAND_Z = -1.08;

const CAM_EXT_WATER_X = -5.25;
const CAM_EXT_WATER_Y = 2.18;
const CAM_EXT_WATER_Z = 2.30;
const LOOK_EXT_WATER_X = -0.98;
const LOOK_EXT_WATER_Y = 1.06;
const LOOK_EXT_WATER_Z = -1.08;

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function lerpAngleShort(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function cubicBezier1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const it = 1 - t;
  const it2 = it * it;
  const t2 = t * t;
  return it2 * it * p0 + 3 * it2 * t * p1 + 3 * it * t2 * p2 + t2 * t * p3;
}

/** Merge static same-material leaf meshes under `root` in `root`'s local frame. */
function batchStaticSubtree(
  root: THREE.Object3D,
  skipObjects: ReadonlySet<THREE.Object3D>,
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  namePrefix: string
): void {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMat = new THREE.Matrix4();

  interface Bucket {
    mat: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    renderOrder: number;
    meshes: THREE.Mesh[];
    geos: THREE.BufferGeometry[];
  }
  const buckets = new Map<string, Bucket>();

  const collect = (obj: THREE.Object3D): void => {
    if (obj !== root && skipObjects.has(obj)) return;
    if (obj !== root) {
      const asAny = obj as {
        isInstancedMesh?: boolean;
        isPoints?: boolean;
        isLine?: boolean;
        isSkinnedMesh?: boolean;
        isMesh?: boolean;
      };
      if (asAny.isInstancedMesh || asAny.isPoints || asAny.isLine || asAny.isSkinnedMesh) return;
      if (asAny.isMesh) {
        const mesh = obj as THREE.Mesh;
        if (!Array.isArray(mesh.material) && mesh.geometry) {
          relMat.multiplyMatrices(invRoot, mesh.matrixWorld);
          if (relMat.determinant() > 0) {
            const key = `${mesh.material.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
            let b = buckets.get(key);
            if (!b) {
              b = {
                mat: mesh.material,
                castShadow: mesh.castShadow,
                receiveShadow: mesh.receiveShadow,
                renderOrder: mesh.renderOrder,
                meshes: [],
                geos: [],
              };
              buckets.set(key, b);
            }
            const cloned = mesh.geometry.clone();
            cloned.applyMatrix4(relMat);
            b.meshes.push(mesh);
            b.geos.push(cloned);
          }
        }
      }
    }
    const children = obj.children.slice();
    for (let i = 0; i < children.length; i++) {
      collect(children[i]);
    }
  };
  collect(root);

  let idx = 0;
  for (const b of buckets.values()) {
    if (b.meshes.length >= 2) {
      const mergedGeo = trackGeo(mergeStaticGeometries(b.geos));
      const mergedMesh = new THREE.Mesh(mergedGeo, b.mat);
      mergedMesh.name = `${namePrefix}_batch_${idx++}`;
      mergedMesh.castShadow = b.castShadow;
      mergedMesh.receiveShadow = b.receiveShadow;
      mergedMesh.renderOrder = b.renderOrder;
      root.add(mergedMesh);
      for (let i = 0; i < b.meshes.length; i++) {
        const m = b.meshes[i];
        if (m.parent) m.parent.remove(m);
      }
    }
    for (let i = 0; i < b.geos.length; i++) {
      b.geos[i].dispose();
    }
  }
}

function writeLocalToWorld(
  out: Vec3,
  originX: number,
  originY: number,
  originZ: number,
  cosY: number,
  sinY: number,
  lx: number,
  ly: number,
  lz: number
): void {
  out.x = originX + lx * cosY + lz * sinY;
  out.y = originY + ly;
  out.z = originZ - lx * sinY + lz * cosY;
}

function buildLoftedQuadStrip(
  sections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>,
  closeLoop: boolean,
  capStart: boolean,
  capEnd: boolean
): THREE.BufferGeometry {
  const positions: number[] = [];
  const ringCount = sections[0].length;

  const pushTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number]
  ) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  for (let s = 0; s < sections.length - 1; s++) {
    const r0 = sections[s];
    const r1 = sections[s + 1];
    const edgeCount = closeLoop ? ringCount : ringCount - 1;
    for (let i = 0; i < edgeCount; i++) {
      const ni = (i + 1) % ringCount;
      // r0 runs around ring CCW when viewed from +Z toward -Z; flip if needed via outward check.
      const a = r0[i];
      const b = r0[ni];
      const c = r1[ni];
      const d = r1[i];
      pushTri(a, c, b);
      pushTri(a, d, c);
    }
  }

  if (capStart && sections.length > 0 && ringCount >= 3) {
    const r0 = sections[0];
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < ringCount; i++) {
      cx += r0[i][0];
      cy += r0[i][1];
      cz += r0[i][2];
    }
    const center: readonly [number, number, number] = [
      cx / ringCount,
      cy / ringCount,
      cz / ringCount,
    ];
    for (let i = 0; i < ringCount; i++) {
      const ni = (i + 1) % ringCount;
      pushTri(center, r0[i], r0[ni]);
    }
  }

  if (capEnd && sections.length > 0 && ringCount >= 3) {
    const rN = sections[sections.length - 1];
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < ringCount; i++) {
      cx += rN[i][0];
      cy += rN[i][1];
      cz += rN[i][2];
    }
    const center: readonly [number, number, number] = [
      cx / ringCount,
      cy / ringCount,
      cz / ringCount,
    ];
    for (let i = 0; i < ringCount; i++) {
      const ni = (i + 1) % ringCount;
      pushTri(center, rN[ni], rN[i]);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Taper a thick extruded planform geometry cleanly along its span axis so wings,
 * canards, and canted fins form razor supersonic airfoils instead of flat slabs.
 */
function taperExtrudeThickness(
  geo: THREE.BufferGeometry,
  spanAxis: 'x' | 'y',
  spanStart: number,
  spanEnd: number,
  midZ: number,
  rootScale: number,
  tipScale: number
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const invSpan = Math.abs(spanEnd - spanStart) > 1e-5 ? 1 / (spanEnd - spanStart) : 0;
  for (let i = 0; i < pos.count; i++) {
    const spanVal = spanAxis === 'x' ? pos.getX(i) : pos.getY(i);
    const t = clamp((spanVal - spanStart) * invSpan, 0, 1);
    const scale = lerp(rootScale, tipScale, t);
    const z = pos.getZ(i);
    pos.setZ(i, midZ + (z - midZ) * scale);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Compute smooth, zero-allocation mount/dismount keyframes for the Tier 4 CHRONOS-X.
 */
export function computeChronosDartKeyframes(
  state: BoardingTransitionState,
  progress: number,
  out: BoardingTransitionState
): void {
  const p = clamp(finiteOr(progress, 0), 0, 1);
  const direction = state.direction === 'mount' ? 'mount' : 'dismount';
  const onWater = Boolean(state.parkedOnWater);
  const px = finiteOr(state.parkedCraftPos.x, 0);
  const py = finiteOr(state.parkedCraftPos.y, 0);
  const pz = finiteOr(state.parkedCraftPos.z, 0);
  const yaw = finiteOr(state.parkedCraftYaw, 0);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  const dockLift = onWater ? WATER_HOVER_LIFT_M : 0.0;
  const w0x = onWater ? PILOT_W0_WATER_X : PILOT_W0_LAND_X;
  const w0y = onWater ? PILOT_W0_WATER_Y : PILOT_W0_LAND_Y;
  const w0z = onWater ? PILOT_W0_WATER_Z : PILOT_W0_LAND_Z;
  const w0Yaw = onWater ? PILOT_W0_WATER_YAW : PILOT_W0_LAND_YAW;

  const w1y = PILOT_W1_Y + dockLift * 0.55;
  const w2y = PILOT_W2_Y + dockLift;
  const w3y = PILOT_W3_Y + dockLift;

  const camExtX = onWater ? CAM_EXT_WATER_X : CAM_EXT_LAND_X;
  const camExtY = onWater ? CAM_EXT_WATER_Y : CAM_EXT_LAND_Y;
  const camExtZ = onWater ? CAM_EXT_WATER_Z : CAM_EXT_LAND_Z;
  const lookExtX = onWater ? LOOK_EXT_WATER_X : LOOK_EXT_LAND_X;
  const lookExtY = onWater ? LOOK_EXT_WATER_Y : LOOK_EXT_LAND_Y;
  const lookExtZ = onWater ? LOOK_EXT_WATER_Z : LOOK_EXT_LAND_Z;

  // Canopy slides smoothly forward 0 -> 1.35 m; boarding rail deploys symmetrically.
  let canopyOpen = 0;
  let rampDeploy = 0;
  // u represents pilot progress from W0 (0.0) -> W3 seated (1.0).
  let u = 0;
  let pilotPose: Pilot3DPoseKind = 'standing_idle';

  if (direction === 'mount') {
    canopyOpen = 1 - smoothstep(0.90, 0.99, p);
    rampDeploy = 1 - smoothstep(0.60, 0.90, p);
    u = smoothstep(0.0, 0.86, p);
    if (p < 0.14) {
      pilotPose = 'standing_idle';
    } else if (p < 0.78) {
      pilotPose = 'boarding_climb';
    } else {
      pilotPose = 'seated';
    }
  } else {
    canopyOpen = smoothstep(0.0, 0.10, p);
    rampDeploy = smoothstep(0.08, 0.36, p);
    u = 1 - smoothstep(0.18, 0.94, p);
    if (p < 0.22) {
      pilotPose = 'seated';
    } else if (p < 0.80) {
      pilotPose = 'boarding_climb';
    } else {
      pilotPose = 'standing_idle';
    }
  }

  // Piecewise pilot trajectory W0 -> W1 -> W2 -> W3 with gentle climb arc.
  let plx = w0x;
  let ply = w0y;
  let plz = w0z;
  let plyaw = w0Yaw;

  if (u <= 0.30) {
    const t = smoothstep(0.0, 0.30, u);
    plx = lerp(w0x, PILOT_W1_X, t);
    ply = lerp(w0y, w1y, t) + Math.sin(t * Math.PI) * 0.08;
    plz = lerp(w0z, PILOT_W1_Z, t);
    plyaw = lerpAngleShort(w0Yaw, PILOT_W1_YAW, t);
  } else if (u <= 0.70) {
    const t = smoothstep(0.30, 0.70, u);
    plx = lerp(PILOT_W1_X, PILOT_W2_X, t);
    ply = lerp(w1y, w2y, t) + Math.sin(t * Math.PI) * 0.14;
    plz = lerp(PILOT_W1_Z, PILOT_W2_Z, t);
    plyaw = lerpAngleShort(PILOT_W1_YAW, PILOT_W2_YAW, t);
  } else {
    const t = smoothstep(0.70, 1.0, u);
    plx = lerp(PILOT_W2_X, PILOT_W3_X, t);
    ply = lerp(w2y, w3y, t) + Math.sin(t * Math.PI) * 0.09;
    plz = lerp(PILOT_W2_Z, PILOT_W3_Z, t);
    plyaw = lerpAngleShort(PILOT_W2_YAW, PILOT_W3_YAW, t);
  }

  // Two-stage C1-continuous camera cubic Bezier (camU = 0 at cockpit eye <-> 1 at exterior hero).
  const camU = direction === 'dismount' ? p : 1 - p;
  let camLX: number;
  let camLY: number;
  let camLZ: number;
  if (camU <= CAM_U_JOIN) {
    const t = clamp(camU / CAM_U_JOIN, 0, 1);
    camLX = cubicBezier1D(CAM_COCKPIT_X, CAM_C1_X, CAM_C2_X, CAM_J_X, t);
    camLY = cubicBezier1D(
      CAM_COCKPIT_Y + dockLift,
      CAM_C1_Y + dockLift,
      CAM_C2_Y + dockLift,
      CAM_J_Y + dockLift,
      t
    );
    camLZ = cubicBezier1D(CAM_COCKPIT_Z, CAM_C1_Z, CAM_C2_Z, CAM_J_Z, t);
  } else {
    const t = clamp((camU - CAM_U_JOIN) / (1 - CAM_U_JOIN), 0, 1);
    camLX = cubicBezier1D(CAM_J_X, CAM_Q1_X, CAM_Q2_X, camExtX, t);
    camLY = cubicBezier1D(
      CAM_J_Y + dockLift,
      CAM_Q1_Y + dockLift,
      CAM_Q2_Y + dockLift * 0.55,
      camExtY,
      t
    );
    camLZ = cubicBezier1D(CAM_J_Z, CAM_Q1_Z, CAM_Q2_Z, camExtZ, t);
  }

  // Pan quickly from forward sightline onto pilot torso, then track climb smoothly.
  let lookLX: number;
  let lookLY: number;
  let lookLZ: number;
  if (camU <= LOOK_PAN_END_U) {
    const pan = smoothstep(0.0, LOOK_PAN_END_U, camU);
    lookLX = lerp(LOOK_COCKPIT_X, LOOK_J_X, pan);
    lookLY = lerp(LOOK_COCKPIT_Y + dockLift, LOOK_J_Y + dockLift, pan);
    lookLZ = lerp(LOOK_COCKPIT_Z, LOOK_J_Z, pan);
  } else {
    const extU = clamp((camU - LOOK_PAN_END_U) / (1 - LOOK_PAN_END_U), 0, 1);
    lookLX = cubicBezier1D(LOOK_J_X, LOOK_M1_X, LOOK_M2_X, lookExtX, extU);
    lookLY = cubicBezier1D(
      LOOK_J_Y + dockLift,
      LOOK_M1_Y + dockLift * 0.8,
      LOOK_M2_Y + dockLift * 0.4,
      lookExtY,
      extU
    );
    lookLZ = cubicBezier1D(LOOK_J_Z, LOOK_M1_Z, LOOK_M2_Z, lookExtZ, extU);
  }

  // Copy state scalars strictly in-place (zero allocations).
  out.active = p < 1;
  out.direction = direction;
  out.fromMode = state.fromMode;
  out.toMode = state.toMode;
  out.craftTier = state.craftTier;
  out.progress = p;
  out.durationSec = DURATION_SEC;
  out.canopyOpen = canopyOpen;
  out.rampDeploy = rampDeploy;
  out.pilotYaw = yaw + plyaw;
  out.pilotPose = pilotPose;
  out.parkedCraftPos.x = px;
  out.parkedCraftPos.y = py;
  out.parkedCraftPos.z = pz;
  out.parkedCraftYaw = yaw;
  out.parkedOnWater = onWater;

  writeLocalToWorld(out.pilotWorldPos, px, py, pz, cosY, sinY, plx, ply, plz);
  writeLocalToWorld(out.cameraPos, px, py, pz, cosY, sinY, camLX, camLY, camLZ);
  writeLocalToWorld(out.cameraLookAt, px, py, pz, cosY, sinY, lookLX, lookLY, lookLZ);
}

/**
 * Tier 4 CHRONOS-X Emerald-Titanium Forward-Swept Waverider exterior craft
 * and mount/dismount choreography handle.
 */
export function createChronosDartMount(): ChronosDartMountHandle {
  const spec = CRAFT_SPECS.chronos_dart;
  const group = new THREE.Group();
  group.name = 'chronos_dart_mount';

  const hullRoot = new THREE.Group();
  hullRoot.name = 'chronos_hull_root';
  group.add(hullRoot);

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  // Disciplined PBR materials: ALL roughness >= 0.44, ALL emissiveIntensity <= 0.80.
  const hullDarkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: spec.shellColorHex, // 0x0f1c1a deep emerald-obsidian titanium
      metalness: 0.72,
      roughness: 0.48,
      envMapIntensity: 0.56,
    })
  );
  const hullMidMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x203531,
      metalness: 0.68,
      roughness: 0.46,
      envMapIntensity: 0.56,
    })
  );
  const titaniumMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5c706b,
      metalness: 0.74,
      roughness: 0.46,
      envMapIntensity: 0.58,
    })
  );
  const satinDarkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0b1211,
      metalness: 0.36,
      roughness: 0.72,
      envMapIntensity: 0.28,
    })
  );
  const seatPadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x162623,
      metalness: 0.14,
      roughness: 0.78,
      envMapIntensity: 0.22,
    })
  );
  const emeraldMetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x26b482,
      metalness: 0.64,
      roughness: 0.46,
      envMapIntensity: 0.54,
    })
  );
  const goldAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb89648,
      metalness: 0.76,
      roughness: 0.46,
      envMapIntensity: 0.54,
    })
  );
  const emeraldStripMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2de09f,
      emissive: 0x24d896,
      emissiveIntensity: 0.54,
      metalness: 0.25,
      roughness: 0.44,
    })
  );
  const cyanStripMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x18c6d8,
      emissive: 0x14b8cc,
      emissiveIntensity: 0.46,
      metalness: 0.22,
      roughness: 0.44,
    })
  );
  const bootTrackMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x123a2d,
      emissive: 0x1a9c6d,
      emissiveIntensity: 0.24,
      metalness: 0.2,
      roughness: 0.5,
    })
  );
  const bootSweepHeadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x38f8b0,
      emissive: 0x38f8b0,
      emissiveIntensity: 0.76,
      metalness: 0.12,
      roughness: 0.44,
    })
  );
  const nozzleGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2ee0a8,
      emissive: 0x22d49b,
      emissiveIntensity: 0.52,
      metalness: 0.18,
      roughness: 0.46,
    })
  );
  const hydroGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x32eab0,
      emissive: 0x24d498,
      emissiveIntensity: 0.50,
      metalness: 0.2,
      roughness: 0.46,
      transparent: true,
      opacity: 0.85,
    })
  );
  const dockRippleMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2ce8b4,
      emissive: 0x1cc89c,
      emissiveIntensity: 0.42,
      roughness: 0.52,
      metalness: 0.08,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const canopyGlassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: spec.canopyTintHex, // 0x1e6e58 emerald prism glass
      emissive: 0x0a2e24,
      emissiveIntensity: 0.22,
      metalness: 0.28,
      roughness: 0.44,
      transmission: 0.0,
      transparent: true,
      opacity: 0.52,
      envMapIntensity: 0.62,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  const navPortMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe85842,
      emissive: 0xe85842,
      emissiveIntensity: 0.72,
      roughness: 0.44,
      metalness: 0.1,
    })
  );
  const navStbdMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x38f8b0,
      emissive: 0x38f8b0,
      emissiveIntensity: 0.72,
      roughness: 0.44,
      metalness: 0.1,
    })
  );
  const skidPadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x141b19,
      metalness: 0.25,
      roughness: 0.78,
    })
  );

  // =========================================================================
  // 1. SHARP LIFTING-BODY FUSELAGE (lofted nose -> open cockpit flanks -> tail)
  // =========================================================================
  // Forebody nose loft: z = -5.85 (razor tip) to z = -2.28 (cockpit front bulkhead).
  // Cross-section ring order: top-center -> right-shoulder -> right-chine -> right-belly ->
  // belly-center -> left-belly -> left-chine -> left-shoulder (CCW facing +Z).
  const noseSections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
    [
      [0.0, 0.76, -5.85],
      [0.07, 0.74, -5.82],
      [0.10, 0.72, -5.80],
      [0.07, 0.68, -5.80],
      [0.0, 0.66, -5.82],
      [-0.07, 0.68, -5.80],
      [-0.10, 0.72, -5.80],
      [-0.07, 0.74, -5.82],
    ],
    [
      [0.0, 0.90, -5.05],
      [0.18, 0.86, -5.05],
      [0.28, 0.79, -5.05],
      [0.18, 0.66, -5.05],
      [0.0, 0.62, -5.05],
      [-0.18, 0.66, -5.05],
      [-0.28, 0.79, -5.05],
      [-0.18, 0.86, -5.05],
    ],
    [
      [0.0, 1.08, -3.95],
      [0.34, 1.04, -3.95],
      [0.52, 0.92, -3.95],
      [0.36, 0.64, -3.95],
      [0.0, 0.56, -3.95],
      [-0.36, 0.64, -3.95],
      [-0.52, 0.92, -3.95],
      [-0.34, 1.04, -3.95],
    ],
    [
      [0.0, 1.18, -3.05],
      [0.46, 1.16, -3.05],
      [0.72, 0.98, -3.05],
      [0.54, 0.60, -3.05],
      [0.0, 0.52, -3.05],
      [-0.54, 0.60, -3.05],
      [-0.72, 0.98, -3.05],
      [-0.46, 1.16, -3.05],
    ],
    [
      [0.0, 1.24, -2.28],
      [0.56, 1.22, -2.28],
      [0.86, 1.02, -2.28],
      [0.64, 0.56, -2.28],
      [0.0, 0.48, -2.28],
      [-0.64, 0.56, -2.28],
      [-0.86, 1.02, -2.28],
      [-0.56, 1.22, -2.28],
    ],
  ];
  const noseGeo = trackGeo(buildLoftedQuadStrip(noseSections, true, true, true));
  const noseMesh = new THREE.Mesh(noseGeo, hullDarkMat);
  noseMesh.name = 'chronos_fuselage_nose';
  hullRoot.add(noseMesh);

  // Subtle dorsal titanium ridge spine panel along forebody nose.
  const noseSpineGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.04, 1.8));
  const noseSpine = new THREE.Mesh(noseSpineGeo, titaniumMat);
  noseSpine.position.set(0, 0.99, -4.45);
  noseSpine.rotation.x = 0.14;
  hullRoot.add(noseSpine);

  // Recessed dark rail trough ahead of cockpit so forward-sliding canopy rides cleanly.
  const railTroughGeo = trackGeo(new THREE.BoxGeometry(1.06, 0.05, 1.56));
  const railTrough = new THREE.Mesh(railTroughGeo, satinDarkMat);
  railTrough.position.set(0, 1.19, -3.06);
  railTrough.rotation.x = 0.035;
  hullRoot.add(railTrough);

  // Nose emerald probe pitot tip.
  const pitotGeo = trackGeo(new THREE.ConeGeometry(0.032, 0.48, 6));
  pitotGeo.rotateX(-Math.PI * 0.5);
  const pitotMesh = new THREE.Mesh(pitotGeo, titaniumMat);
  pitotMesh.position.set(0, 0.72, -6.06);
  hullRoot.add(pitotMesh);

  // Rear fuselage loft: z = -0.32 (cockpit rear bulkhead) to z = +4.65 (nozzle deck).
  const aftSections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
    [
      [0.0, 1.44, -0.32],
      [0.58, 1.24, -0.32],
      [0.98, 1.00, -0.32],
      [0.82, 0.50, -0.32],
      [0.0, 0.46, -0.32],
      [-0.82, 0.50, -0.32],
      [-0.98, 1.00, -0.32],
      [-0.58, 1.24, -0.32],
    ],
    [
      [0.0, 1.52, 0.95],
      [0.72, 1.38, 0.95],
      [1.22, 1.04, 0.95],
      [1.08, 0.48, 0.95],
      [0.0, 0.45, 0.95],
      [-1.08, 0.48, 0.95],
      [-1.22, 1.04, 0.95],
      [-0.72, 1.38, 0.95],
    ],
    [
      [0.0, 1.46, 2.55],
      [0.86, 1.38, 2.55],
      [1.46, 1.04, 2.55],
      [1.24, 0.50, 2.55],
      [0.0, 0.48, 2.55],
      [-1.24, 0.50, 2.55],
      [-1.46, 1.04, 2.55],
      [-0.86, 1.38, 2.55],
    ],
    [
      [0.0, 1.32, 4.58],
      [0.96, 1.30, 4.58],
      [1.36, 1.04, 4.58],
      [1.14, 0.58, 4.58],
      [0.0, 0.60, 4.58],
      [-1.14, 0.58, 4.58],
      [-1.36, 1.04, 4.58],
      [-0.96, 1.30, 4.58],
    ],
  ];
  const aftGeo = trackGeo(buildLoftedQuadStrip(aftSections, true, true, true));
  const aftMesh = new THREE.Mesh(aftGeo, hullDarkMat);
  aftMesh.name = 'chronos_fuselage_aft';
  hullRoot.add(aftMesh);

  // Dorsal spine fairing ridge running aft behind the cockpit bulkhead.
  const dorsalSpineGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.14, 3.85));
  const dorsalSpine = new THREE.Mesh(dorsalSpineGeo, hullMidMat);
  dorsalSpine.position.set(0, 1.46, 1.82);
  dorsalSpine.rotation.x = -0.04;
  hullRoot.add(dorsalSpine);

  const dorsalEmeraldLineGeo = trackGeo(new THREE.BoxGeometry(0.045, 0.025, 3.2));
  const dorsalEmeraldLine = new THREE.Mesh(dorsalEmeraldLineGeo, emeraldStripMat);
  dorsalEmeraldLine.position.set(0, 1.54, 1.85);
  dorsalEmeraldLine.rotation.x = -0.04;
  hullRoot.add(dorsalEmeraldLine);

  // Lower hull belly floor & intake sidewalls bridging cockpit section (z = -2.28 to -0.32).
  // Leaves top cockpit bay genuinely open so seat + emerald boot-up sweep bar are clear!
  const bellyBridgeGeo = trackGeo(new THREE.BoxGeometry(1.42, 0.18, 2.04));
  const bellyBridge = new THREE.Mesh(bellyBridgeGeo, hullDarkMat);
  bellyBridge.position.set(0, 0.54, -1.30);
  hullRoot.add(bellyBridge);

  // Underbody supersonic compression chin-wedge ramp.
  const chinWedgeGeo = trackGeo(new THREE.BoxGeometry(1.10, 0.12, 2.55));
  const chinWedge = new THREE.Mesh(chinWedgeGeo, titaniumMat);
  chinWedge.position.set(0, 0.50, -3.45);
  chinWedge.rotation.x = -0.06;
  hullRoot.add(chinWedge);

  // Side cockpit sill fairings + twin supersonic intake nacelles (port & starboard).
  for (const side of [-1, 1] as const) {
    // Cockpit cheek fairing wall framing the open well (inner face at |x| = 0.54).
    const sillGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.72, 2.06));
    const sill = new THREE.Mesh(sillGeo, hullMidMat);
    sill.position.set(side * 0.75, 0.87, -1.30);
    hullRoot.add(sill);

    // Beveled outer chine blade fairing forward from wing root into nose chine.
    const chineGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.22, 2.85));
    const chine = new THREE.Mesh(chineGeo, hullDarkMat);
    chine.position.set(side * 0.94, 0.96, -1.25);
    chine.rotation.z = side * -0.32;
    hullRoot.add(chine);

    // Supersonic diverterless intake nacelle along lower flank.
    const nacelleGeo = trackGeo(new THREE.BoxGeometry(0.68, 0.54, 4.95));
    const nacelle = new THREE.Mesh(nacelleGeo, hullDarkMat);
    nacelle.position.set(side * 0.92, 0.78, 1.42);
    hullRoot.add(nacelle);

    // Intake lip cowl + dark compressor mouth opening.
    const lipGeo = trackGeo(new THREE.BoxGeometry(0.64, 0.44, 0.82));
    const lip = new THREE.Mesh(lipGeo, titaniumMat);
    lip.position.set(side * 0.96, 0.78, -1.32);
    lip.rotation.y = side * 0.08;
    hullRoot.add(lip);

    const mouthGeo = trackGeo(new THREE.BoxGeometry(0.50, 0.30, 0.14));
    const mouth = new THREE.Mesh(mouthGeo, satinDarkMat);
    mouth.position.set(side * 0.97, 0.78, -1.70);
    mouth.rotation.y = side * 0.08;
    hullRoot.add(mouth);

    // Thin emerald intake splitter rim accent.
    const intakeTrimGeo = trackGeo(new THREE.BoxGeometry(0.035, 0.32, 0.06));
    const intakeTrim = new THREE.Mesh(intakeTrimGeo, emeraldStripMat);
    intakeTrim.position.set(side * 1.24, 0.78, -1.72);
    hullRoot.add(intakeTrim);

    // Gold titanium fastener chevron strip on fuselage shoulder.
    const goldChevronGeo = trackGeo(new THREE.BoxGeometry(0.04, 0.03, 1.65));
    const goldChevron = new THREE.Mesh(goldChevronGeo, goldAccentMat);
    goldChevron.position.set(side * 0.82, 1.21, -1.28);
    hullRoot.add(goldChevron);
  }

  // =========================================================================
  // 2. INTERIOR COCKPIT TUB, PRISM SEAT & EMERALD BOOT-UP SWEEP BAR
  // =========================================================================
  const cockpitTub = new THREE.Group();
  cockpitTub.name = 'chronos_cockpit_tub';
  hullRoot.add(cockpitTub);

  const floorGeo = trackGeo(new THREE.BoxGeometry(1.06, 0.06, 1.92));
  const floorMesh = new THREE.Mesh(floorGeo, satinDarkMat);
  floorMesh.position.set(0, 0.66, -1.30);
  cockpitTub.add(floorMesh);

  // Inner armored cockpit side consoles.
  for (const side of [-1, 1] as const) {
    const consoleGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.34, 1.65));
    const consoleMesh = new THREE.Mesh(consoleGeo, hullDarkMat);
    consoleMesh.position.set(side * 0.45, 0.86, -1.32);
    cockpitTub.add(consoleMesh);

    const statusStripGeo = trackGeo(new THREE.BoxGeometry(0.035, 0.022, 0.92));
    const statusStrip = new THREE.Mesh(statusStripGeo, cyanStripMat);
    statusStrip.position.set(side * 0.44, 1.045, -1.38);
    cockpitTub.add(statusStrip);
  }

  // Sculpted emerald-titanium prism ejection seat.
  const seatGroup = new THREE.Group();
  seatGroup.name = 'chronos_prism_seat';
  seatGroup.position.set(0, 0.72, -1.06);
  cockpitTub.add(seatGroup);

  const seatBaseGeo = trackGeo(new THREE.BoxGeometry(0.56, 0.14, 0.54));
  const seatBase = new THREE.Mesh(seatBaseGeo, titaniumMat);
  seatBase.position.set(0, 0.06, -0.02);
  seatGroup.add(seatBase);

  const seatCushionGeo = trackGeo(new THREE.BoxGeometry(0.44, 0.08, 0.46));
  const seatCushion = new THREE.Mesh(seatCushionGeo, seatPadMat);
  seatCushion.position.set(0, 0.14, -0.04);
  seatGroup.add(seatCushion);

  const seatBackGeo = trackGeo(new THREE.BoxGeometry(0.48, 0.66, 0.12));
  const seatBack = new THREE.Mesh(seatBackGeo, titaniumMat);
  seatBack.position.set(0, 0.43, 0.24);
  seatBack.rotation.x = -0.24;
  seatGroup.add(seatBack);

  const seatBackPadGeo = trackGeo(new THREE.BoxGeometry(0.38, 0.54, 0.05));
  const seatBackPad = new THREE.Mesh(seatBackPadGeo, seatPadMat);
  seatBackPad.position.set(0, 0.43, 0.17);
  seatBackPad.rotation.x = -0.24;
  seatGroup.add(seatBackPad);

  const headrestGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.18, 0.11));
  const headrest = new THREE.Mesh(headrestGeo, emeraldMetalMat);
  headrest.position.set(0, 0.80, 0.34);
  headrest.rotation.x = -0.20;
  seatGroup.add(headrest);

  // Side bolsters framing the prism seat.
  for (const side of [-1, 1] as const) {
    const bolsterGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.28, 0.38));
    const bolster = new THREE.Mesh(bolsterGeo, emeraldMetalMat);
    bolster.position.set(side * 0.25, 0.22, -0.02);
    bolster.rotation.z = side * -0.18;
    seatGroup.add(bolster);
  }

  // Forward holo-scope instrument cowl & dual-grip waverider yoke silhouette.
  const dashCowlGeo = trackGeo(new THREE.BoxGeometry(0.88, 0.36, 0.38));
  const dashCowl = new THREE.Mesh(dashCowlGeo, hullDarkMat);
  dashCowl.position.set(0, 1.00, -2.06);
  cockpitTub.add(dashCowl);

  const yokeStemGeo = trackGeo(new THREE.CylinderGeometry(0.026, 0.036, 0.34, 8));
  const yokeStem = new THREE.Mesh(yokeStemGeo, titaniumMat);
  yokeStem.position.set(0, 0.90, -1.78);
  yokeStem.rotation.x = -0.35;
  cockpitTub.add(yokeStem);

  const yokeBarGeo = trackGeo(new THREE.BoxGeometry(0.38, 0.04, 0.05));
  const yokeBar = new THREE.Mesh(yokeBarGeo, emeraldMetalMat);
  yokeBar.position.set(0, 1.05, -1.72);
  cockpitTub.add(yokeBar);

  // Crisp Emerald Cockpit Boot-Up Sweep Bar inside forward cowl.
  const bootBarGroup = new THREE.Group();
  bootBarGroup.name = 'chronos_boot_sweep_bar';
  bootBarGroup.position.set(0, 1.195, -1.96);
  cockpitTub.add(bootBarGroup);

  const bootBezelGeo = trackGeo(new THREE.BoxGeometry(0.76, 0.045, 0.08));
  const bootBezel = new THREE.Mesh(bootBezelGeo, satinDarkMat);
  bootBarGroup.add(bootBezel);

  const bootTrackGeo = trackGeo(new THREE.BoxGeometry(0.68, 0.018, 0.035));
  const bootTrack = new THREE.Mesh(bootTrackGeo, bootTrackMat);
  bootTrack.position.set(0, 0.018, 0.015);
  bootBarGroup.add(bootTrack);

  const bootSweepFillGeo = trackGeo(new THREE.BoxGeometry(0.16, 0.026, 0.042));
  const bootSweepHead = new THREE.Mesh(bootSweepFillGeo, bootSweepHeadMat);
  bootSweepHead.name = 'chronos_boot_sweep_head';
  bootSweepHead.position.set(0, 0.021, 0.02);
  bootBarGroup.add(bootSweepHead);

  // =========================================================================
  // 3. ROOT-FAIRED SWEPT TAPERED CANARDS (zero floating detached boxes!)
  // =========================================================================
  for (const side of [-1, 1] as const) {
    const canardGroup = new THREE.Group();
    canardGroup.name = side < 0 ? 'chronos_canard_left' : 'chronos_canard_right';
    hullRoot.add(canardGroup);

    // Swept tapered extruded airfoil-wedge canard rooted INSIDE fuselage wall (|x| = 0.28 -> 2.12).
    const shape = new THREE.Shape();
    shape.moveTo(0.28, -4.22); // root LE deeply embedded inside nose loft
    shape.lineTo(2.12, -2.92); // sharp swept tip LE
    shape.lineTo(2.04, -2.62); // tip TE
    shape.lineTo(0.28, -2.72); // root TE embedded inside nose loft
    shape.closePath();

    const cGeo = trackGeo(
      new THREE.ExtrudeGeometry(shape, {
        depth: 0.14,
        bevelEnabled: true,
        bevelSegments: 1,
        steps: 1,
        bevelSize: 0.018,
        bevelThickness: 0.018,
      })
    );
    // ExtrudeGeometry builds in XY (+Z depth); rotateX(+PI/2) puts X->X, Y->Z, depth->-Y.
    cGeo.rotateX(Math.PI * 0.5);
    if (side < 0) {
      // Mirror across YZ plane by flipping X and inverting triangle winding.
      const pos = cGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        pos.setX(i, -pos.getX(i));
      }
      for (let i = 0; i < pos.count; i += 3) {
        const ax = pos.getX(i + 1);
        const ay = pos.getY(i + 1);
        const az = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, ax, ay, az);
      }
      pos.needsUpdate = true;
    }
    // Taper thickness along span (|x| = 0.28 thick root -> |x| = 2.12 razor tip).
    {
      const pos = cGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const t = clamp((Math.abs(pos.getX(i)) - 0.28) / (2.12 - 0.28), 0, 1);
        const thickScale = lerp(1.0, 0.28, t);
        const yCentered = pos.getY(i) + 0.07;
        pos.setY(i, yCentered * thickScale);
      }
      pos.needsUpdate = true;
      cGeo.computeVertexNormals();
    }

    const canardMesh = new THREE.Mesh(cGeo, hullMidMat);
    canardMesh.position.set(0, 0.94, 0);
    canardMesh.rotation.z = side * 0.065; // gentle aerodynamic dihedral
    canardGroup.add(canardMesh);

    // Integral root-strake fillet collar blending canard seamlessly into fuselage chine.
    const filletSections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
      [
        [side * 0.28, 1.00, -4.46],
        [side * 0.36, 0.98, -4.46],
        [side * 0.36, 0.88, -4.46],
        [side * 0.28, 0.84, -4.46],
      ],
      [
        [side * 0.36, 1.08, -3.62],
        [side * 0.88, 0.98, -3.62],
        [side * 0.88, 0.88, -3.62],
        [side * 0.36, 0.78, -3.62],
      ],
      [
        [side * 0.44, 1.08, -2.58],
        [side * 0.90, 0.97, -2.58],
        [side * 0.90, 0.86, -2.58],
        [side * 0.44, 0.76, -2.58],
      ],
    ];
    const filletGeo = trackGeo(buildLoftedQuadStrip(filletSections, true, true, true));
    if (side < 0) {
      const pos = filletGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i += 3) {
        const bx = pos.getX(i + 1);
        const by = pos.getY(i + 1);
        const bz = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, bx, by, bz);
      }
      pos.needsUpdate = true;
      filletGeo.computeVertexNormals();
    }
    const filletMesh = new THREE.Mesh(filletGeo, titaniumMat);
    canardGroup.add(filletMesh);

    // Flush emerald leading-edge thermal trim strip along swept canard LE.
    const leDx = 2.08 - 0.56;
    const leDz = -2.92 - -4.02;
    const leLen = Math.hypot(leDx, leDz);
    const leGeo = trackGeo(new THREE.BoxGeometry(leLen, 0.026, 0.045));
    const leMesh = new THREE.Mesh(leGeo, emeraldStripMat);
    leMesh.position.set(side * (0.56 + leDx * 0.5), 0.995, -4.02 + leDz * 0.5);
    leMesh.rotation.y = side * -Math.atan2(leDz, leDx);
    leMesh.rotation.z = side * 0.065;
    canardGroup.add(leMesh);
  }

  // =========================================================================
  // 4. FORWARD-SWEPT DELTA WINGS (wingspan = 10.2 m, emerald LE strips)
  // =========================================================================
  const wingsGroup = new THREE.Group();
  wingsGroup.name = 'chronos_wings';
  hullRoot.add(wingsGroup);

  for (const side of [-1, 1] as const) {
    // Forward-swept planform: root z = [0.45, 4.05] at |x| = 0.88 (buried in nacelle),
    // sweeping forward to tip z = [-1.05, 0.55] at |x| = 5.10 m!
    const wShape = new THREE.Shape();
    wShape.moveTo(0.88, 0.45);
    wShape.lineTo(WING_HALF_SPAN_M, -1.05);
    wShape.lineTo(WING_HALF_SPAN_M, 0.55);
    wShape.lineTo(0.88, 4.05);
    wShape.closePath();

    const wGeo = trackGeo(
      new THREE.ExtrudeGeometry(wShape, {
        depth: 0.28,
        bevelEnabled: true,
        bevelSegments: 1,
        steps: 1,
        bevelSize: 0.024,
        bevelThickness: 0.024,
      })
    );
    wGeo.rotateX(Math.PI * 0.5);
    if (side < 0) {
      const pos = wGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        pos.setX(i, -pos.getX(i));
      }
      for (let i = 0; i < pos.count; i += 3) {
        const ax = pos.getX(i + 1);
        const ay = pos.getY(i + 1);
        const az = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, ax, ay, az);
      }
      pos.needsUpdate = true;
    }
    // Taper wing airfoil cleanly from root (0.88) to razor tip (5.10).
    {
      const pos = wGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const t = clamp((Math.abs(pos.getX(i)) - 0.88) / (WING_HALF_SPAN_M - 0.88), 0, 1);
        const scale = lerp(1.0, 0.24, t);
        const yCentered = pos.getY(i) + 0.14;
        pos.setY(i, yCentered * scale);
      }
      pos.needsUpdate = true;
      wGeo.computeVertexNormals();
    }

    const wingMesh = new THREE.Mesh(wGeo, hullDarkMat);
    wingMesh.position.set(0, 0.96, 0);
    wingMesh.rotation.z = side * -0.028; // subtle supersonic waverider tip droop
    wingsGroup.add(wingMesh);

    // Titanium wing-root LERX fillet collar sealing wing cleanly into nacelle flank.
    const rootPlateGeo = trackGeo(new THREE.BoxGeometry(0.95, 0.24, 3.85));
    const rootPlate = new THREE.Mesh(rootPlateGeo, hullMidMat);
    rootPlate.position.set(side * 1.18, 0.96, 2.25);
    rootPlate.rotation.z = side * -0.08;
    wingsGroup.add(rootPlate);

    // Forward-swept trailing elevon panel accent strip.
    const teDx = WING_HALF_SPAN_M - 1.35;
    const teDz = 0.55 - 3.65;
    const teLen = Math.hypot(teDx, teDz);
    const teGeo = trackGeo(new THREE.BoxGeometry(teLen, 0.032, 0.18));
    const teMesh = new THREE.Mesh(teGeo, titaniumMat);
    teMesh.position.set(side * (1.35 + teDx * 0.5), 0.985, 3.65 + teDz * 0.5);
    teMesh.rotation.y = side * -Math.atan2(teDz, teDx);
    teMesh.rotation.z = side * -0.028;
    wingsGroup.add(teMesh);

    // Restrained emerald leading-edge strip tracing the forward-swept wing LE.
    const wleDx = WING_HALF_SPAN_M - 1.08;
    const wleDz = -1.05 - 0.36;
    const wleLen = Math.hypot(wleDx, wleDz);
    const wleGeo = trackGeo(new THREE.BoxGeometry(wleLen, 0.036, 0.06));
    const wleMesh = new THREE.Mesh(wleGeo, emeraldStripMat);
    wleMesh.position.set(side * (1.08 + wleDx * 0.5), 0.905, 0.36 + wleDz * 0.5);
    wleMesh.rotation.y = side * -Math.atan2(wleDz, wleDx);
    wleMesh.rotation.z = side * -0.028;
    wingsGroup.add(wleMesh);

    // Sculpted wingtip compression fence / drooped winglet.
    const wlShape = new THREE.Shape();
    wlShape.moveTo(-1.08, 0.0);
    wlShape.lineTo(0.62, 0.0);
    wlShape.lineTo(0.84, -0.46);
    wlShape.lineTo(-0.42, -0.46);
    wlShape.closePath();
    const wlGeo = trackGeo(
      new THREE.ExtrudeGeometry(wlShape, {
        depth: 0.06,
        bevelEnabled: true,
        bevelSegments: 1,
        bevelSize: 0.012,
        bevelThickness: 0.012,
      })
    );
    // Rotate so length aligns with Z and downward drop goes along -Y.
    wlGeo.rotateY(Math.PI * 0.5);
    taperExtrudeThickness(wlGeo, 'y', 0, -0.46, 0.03, 1.0, 0.45);
    const winglet = new THREE.Mesh(wlGeo, titaniumMat);
    winglet.position.set(side * (WING_HALF_SPAN_M - 0.02), 0.84, -0.22);
    winglet.rotation.z = side * -0.22;
    wingsGroup.add(winglet);

    // Restrained wingtip nav LED pip (port coral-red / starboard emerald).
    const navGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.045, 0.24));
    const navPip = new THREE.Mesh(navGeo, side < 0 ? navPortMat : navStbdMat);
    navPip.position.set(side * (WING_HALF_SPAN_M + 0.04), 0.82, -0.82);
    wingsGroup.add(navPip);
  }

  // =========================================================================
  // 5. TWIN CANTED VERTICAL FINS
  // =========================================================================
  const finsGroup = new THREE.Group();
  finsGroup.name = 'chronos_fins';
  hullRoot.add(finsGroup);

  for (const side of [-1, 1] as const) {
    const finShape = new THREE.Shape();
    finShape.moveTo(0.0, 0.0); // root LE at local z = +2.30
    finShape.lineTo(2.15, 0.0); // root TE at local z = +4.45
    finShape.lineTo(2.58, 1.48); // swept tip TE
    finShape.lineTo(1.52, 1.48); // swept tip LE
    finShape.closePath();

    const finGeo = trackGeo(
      new THREE.ExtrudeGeometry(finShape, {
        depth: 0.12,
        bevelEnabled: true,
        bevelSegments: 1,
        bevelSize: 0.015,
        bevelThickness: 0.015,
      })
    );
    // Align chord along +Z, height along +Y, thickness along X.
    finGeo.translate(0, 0, -0.06);
    finGeo.rotateY(-Math.PI * 0.5);
    taperExtrudeThickness(finGeo, 'y', 0, 1.48, 0, 1.0, 0.35);

    const finPivot = new THREE.Group();
    finPivot.position.set(side * 1.18, 1.18, 2.25);
    finPivot.rotation.z = side * -0.44; // 25° outward stealth cant
    const finMesh = new THREE.Mesh(finGeo, hullMidMat);
    finPivot.add(finMesh);

    // Restrained cyan/emerald leading-edge vertical fin accent strip.
    const fAccentGeo = trackGeo(new THREE.BoxGeometry(0.036, 1.56, 0.055));
    const fAccent = new THREE.Mesh(fAccentGeo, emeraldStripMat);
    fAccent.position.set(0, 0.72, 0.76);
    fAccent.rotation.x = 0.799;
    finPivot.add(fAccent);

    // Dorsal root collar fairing embedding fin base cleanly into engine deck.
    const fCollarGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.16, 2.28));
    const fCollar = new THREE.Mesh(fCollarGeo, titaniumMat);
    fCollar.position.set(0, 0.06, 1.08);
    finPivot.add(fCollar);

    finsGroup.add(finPivot);
  }

  // =========================================================================
  // 6. TWIN REAR VECTORED NOZZLES (10-petal articulated shrouds + emerald core)
  // =========================================================================
  const nozzlesGroup = new THREE.Group();
  nozzlesGroup.name = 'chronos_nozzles';
  hullRoot.add(nozzlesGroup);

  const petalGeo = trackGeo(new THREE.BoxGeometry(0.16, 0.05, 0.76));
  const linerGeo = trackGeo(new THREE.CylinderGeometry(0.32, 0.28, 0.68, 10, 1, true));
  linerGeo.rotateX(Math.PI * 0.5);
  const collarGeo = trackGeo(new THREE.CylinderGeometry(0.41, 0.44, 0.30, 10));
  collarGeo.rotateX(Math.PI * 0.5);
  const diffuserRingGeo = trackGeo(new THREE.TorusGeometry(0.26, 0.034, 8, 18));
  const exhaustConeGeo = trackGeo(new THREE.ConeGeometry(0.13, 0.56, 10));
  exhaustConeGeo.rotateX(Math.PI * 0.5);

  const linerMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0a0f0e,
      metalness: 0.42,
      roughness: 0.74,
      side: THREE.DoubleSide,
    })
  );

  for (const side of [-1, 1] as const) {
    const nGroup = new THREE.Group();
    nGroup.position.set(side * 0.62, 0.96, 4.56);

    const collar = new THREE.Mesh(collarGeo, titaniumMat);
    collar.position.z = 0.08;
    nGroup.add(collar);

    const liner = new THREE.Mesh(linerGeo, linerMat);
    liner.position.z = 0.42;
    nGroup.add(liner);

    // 10 overlapping vectored titanium nozzle petals.
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      const pPivot = new THREE.Group();
      pPivot.rotation.z = ang;
      const petal = new THREE.Mesh(petalGeo, i % 2 === 0 ? hullMidMat : titaniumMat);
      petal.position.set(0, 0.36, 0.44);
      petal.rotation.x = 0.14; // slight convergent stealth pinch
      pPivot.add(petal);
      nGroup.add(pPivot);
    }

    const diffuser = new THREE.Mesh(diffuserRingGeo, nozzleGlowMat);
    diffuser.position.z = 0.36;
    nGroup.add(diffuser);

    const cone = new THREE.Mesh(exhaustConeGeo, titaniumMat);
    cone.position.z = 0.48;
    nGroup.add(cone);

    nozzlesGroup.add(nGroup);
  }

  // =========================================================================
  // 7. FORWARD-SLIDING EMERALD-TINTED PRISM CANOPY RAIL (0 -> 1.35 m along -Z)
  // =========================================================================
  // Twin fixed machined guide rails on fuselage sills.
  for (const side of [-1, 1] as const) {
    const guideRailGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.055, 3.44));
    const guideRail = new THREE.Mesh(guideRailGeo, titaniumMat);
    guideRail.name = side < 0 ? 'chronos_canopy_track_l' : 'chronos_canopy_track_r';
    guideRail.position.set(side * 0.56, 1.245, -1.98);
    hullRoot.add(guideRail);

    const railGrooveGeo = trackGeo(new THREE.BoxGeometry(0.025, 0.02, 3.38));
    const railGroove = new THREE.Mesh(railGrooveGeo, cyanStripMat);
    railGroove.position.set(side * 0.56, 1.275, -1.98);
    hullRoot.add(railGroove);
  }

  // Moving canopy assembly translating forward along -Z by canopyOpen * 1.35 m.
  const canopyGroup = new THREE.Group();
  canopyGroup.name = 'chronos_canopy_rail';
  hullRoot.add(canopyGroup);

  const canopySections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
    // Front razor prism lip at z = -2.38
    [
      [0.0, 1.30, -2.38],
      [0.34, 1.28, -2.34],
      [0.54, 1.25, -2.28],
      [-0.54, 1.25, -2.28],
      [-0.34, 1.28, -2.34],
    ],
    // Forward windshield crown peak at z = -1.62
    [
      [0.0, 1.72, -1.62],
      [0.38, 1.62, -1.62],
      [0.56, 1.26, -1.62],
      [-0.56, 1.26, -1.62],
      [-0.38, 1.62, -1.62],
    ],
    // Aft canopy crown above pilot head at z = -0.82
    [
      [0.0, 1.70, -0.82],
      [0.38, 1.60, -0.82],
      [0.56, 1.26, -0.82],
      [-0.56, 1.26, -0.82],
      [-0.38, 1.60, -0.82],
    ],
    // Aft fairing edge mating flush against rear bulkhead at z = -0.28
    [
      [0.0, 1.44, -0.28],
      [0.34, 1.38, -0.28],
      [0.56, 1.26, -0.28],
      [-0.56, 1.26, -0.28],
      [-0.34, 1.38, -0.28],
    ],
  ];
  const canopyGlassGeo = trackGeo(buildLoftedQuadStrip(canopySections, true, true, true));
  const canopyGlass = new THREE.Mesh(canopyGlassGeo, canopyGlassMat);
  canopyGlass.name = 'chronos_canopy_glass';
  canopyGroup.add(canopyGlass);

  // Machined titanium canopy arch mullions & sliding rail bogies.
  for (const zPos of [-2.26, -1.62, -0.82, -0.32]) {
    const hPeak = zPos < -2.0 ? 1.33 : zPos < -0.5 ? 1.70 : 1.45;
    const archGeo = trackGeo(new THREE.BoxGeometry(0.04, 0.04, 0.055));
    const bowCenter = new THREE.Mesh(archGeo, titaniumMat);
    bowCenter.position.set(0, hPeak + 0.015, zPos);
    canopyGroup.add(bowCenter);
  }
  const canopySpineGeo = trackGeo(new THREE.BoxGeometry(0.042, 0.042, 0.84));
  const canopySpine = new THREE.Mesh(canopySpineGeo, titaniumMat);
  canopySpine.position.set(0, 1.72, -1.22);
  canopyGroup.add(canopySpine);

  for (const side of [-1, 1] as const) {
    // Side sill rail skirt.
    const skirtGeo = trackGeo(new THREE.BoxGeometry(0.075, 0.06, 2.02));
    const skirt = new THREE.Mesh(skirtGeo, titaniumMat);
    skirt.position.set(side * 0.56, 1.275, -1.30);
    canopyGroup.add(skirt);

    // Front & rear angled windshield prism mullions connecting sill to crown.
    const frontStrutGeo = trackGeo(new THREE.BoxGeometry(0.042, 0.042, 0.90));
    const frontStrut = new THREE.Mesh(frontStrutGeo, titaniumMat);
    frontStrut.position.set(side * 0.45, 1.44, -1.96);
    frontStrut.rotation.x = 0.48;
    frontStrut.rotation.y = side * 0.22;
    canopyGroup.add(frontStrut);

    const aftStrutGeo = trackGeo(new THREE.BoxGeometry(0.042, 0.042, 0.66));
    const aftStrut = new THREE.Mesh(aftStrutGeo, titaniumMat);
    aftStrut.position.set(side * 0.45, 1.46, -0.56);
    aftStrut.rotation.x = -0.44;
    aftStrut.rotation.y = side * -0.18;
    canopyGroup.add(aftStrut);

    // Sliding rail bogie carriages locking canopy frame onto fixed guide rails.
    for (const bz of [-2.02, -0.58]) {
      const bogieGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.08, 0.16));
      const bogie = new THREE.Mesh(bogieGeo, emeraldMetalMat);
      bogie.position.set(side * 0.56, 1.245, bz);
      canopyGroup.add(bogie);
    }
  }

  // =========================================================================
  // 8. LANDING SKIDS (land mode: resting cleanly at y = 0.00 m!)
  // =========================================================================
  const landingGearGroup = new THREE.Group();
  landingGearGroup.name = 'chronos_landing_gear';
  hullRoot.add(landingGearGroup);

  // Nose stealth skid (pad bottom strictly at y = 0.00).
  const noseStrutGeo = trackGeo(new THREE.CylinderGeometry(0.042, 0.052, 0.58, 8));
  const noseStrut = new THREE.Mesh(noseStrutGeo, titaniumMat);
  noseStrut.position.set(0, 0.34, -3.15);
  noseStrut.rotation.x = -0.12;
  landingGearGroup.add(noseStrut);

  const nosePadGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.07, 0.66));
  const nosePad = new THREE.Mesh(nosePadGeo, skidPadMat);
  nosePad.position.set(0, 0.035, -3.18);
  landingGearGroup.add(nosePad);

  // Main rear landing skids (pad bottoms strictly at y = 0.00).
  const mainStrutGeo = trackGeo(new THREE.CylinderGeometry(0.055, 0.068, 0.62, 8));
  const mainPadGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.08, 0.96));
  for (const side of [-1, 1] as const) {
    const mainStrut = new THREE.Mesh(mainStrutGeo, titaniumMat);
    mainStrut.position.set(side * 1.18, 0.34, 1.18);
    mainStrut.rotation.z = side * -0.14;
    landingGearGroup.add(mainStrut);

    const mainPad = new THREE.Mesh(mainPadGeo, skidPadMat);
    mainPad.position.set(side * 1.24, 0.04, 1.18);
    landingGearGroup.add(mainPad);
  }

  // =========================================================================
  // 9. DEPLOYABLE TITANIUM BOARDING SIDE RAILS (rampDeploy: 0 -> 1)
  // =========================================================================
  const railLeftPivot = new THREE.Group();
  railLeftPivot.name = 'chronos_rail_left';
  const railRightPivot = new THREE.Group();
  railRightPivot.name = 'chronos_rail_right';
  hullRoot.add(railLeftPivot, railRightPivot);

  const railArmGeo = trackGeo(new THREE.BoxGeometry(0.065, 0.075, 0.10));
  const railBeamGeo = trackGeo(new THREE.BoxGeometry(0.07, 0.06, 1.54));
  const railTreadGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.035, 0.24));
  const railHandrailGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.032, 1.48));
  const railStanchionGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.42, 0.032));
  const railPipGeo = trackGeo(new THREE.BoxGeometry(0.04, 0.025, 0.18));

  for (const [side, pivot] of [
    [-1, railLeftPivot],
    [1, railRightPivot],
  ] as const) {
    // Hinge axis mounted flush along lower fuselage flank (|x| = 0.90, y = 0.72).
    pivot.position.set(side * 0.90, 0.72, -1.16);

    // Dual telescoping mounting arms extending outward along `side * X`.
    for (const az of [-0.54, 0.54]) {
      const arm = new THREE.Mesh(railArmGeo, titaniumMat);
      arm.scale.x = 10.0;
      arm.position.set(side * 0.28, -0.18, az);
      arm.rotation.z = side * -0.58;
      pivot.add(arm);
    }

    // Outer boarding stringer rail beam.
    const beam = new THREE.Mesh(railBeamGeo, titaniumMat);
    beam.position.set(side * 0.56, -0.36, 0);
    pivot.add(beam);

    // 4 grated non-slip titanium boarding step treads leading upward to cockpit sill.
    for (let i = 0; i < 4; i++) {
      const stepT = i / 3;
      const tread = new THREE.Mesh(railTreadGeo, skidPadMat);
      tread.position.set(
        side * lerp(0.56, 0.14, stepT),
        lerp(-0.34, 0.18, stepT),
        lerp(0.46, -0.32, stepT)
      );
      pivot.add(tread);

      const pip = new THREE.Mesh(railPipGeo, emeraldStripMat);
      pip.position.set(
        side * lerp(0.70, 0.28, stepT),
        lerp(-0.32, 0.20, stepT),
        lerp(0.46, -0.32, stepT)
      );
      pivot.add(pip);
    }

    // Fold-out handrail stanchions + top titanium safety rail.
    for (const sz of [-0.62, 0.62]) {
      const st = new THREE.Mesh(railStanchionGeo, titaniumMat);
      st.position.set(side * 0.64, -0.14, sz);
      pivot.add(st);
    }
    const handrail = new THREE.Mesh(railHandrailGeo, emeraldMetalMat);
    handrail.position.set(side * 0.64, 0.08, 0);
    pivot.add(handrail);
  }

  // =========================================================================
  // 10. WATER-CAPABLE HYDROFOIL HOVER-DOCK SKIDS (onWater === true)
  // =========================================================================
  const hydroDockGroup = new THREE.Group();
  hydroDockGroup.name = 'chronos_hydrofoil_dock';
  group.add(hydroDockGroup);

  const foilStrutGeo = trackGeo(new THREE.BoxGeometry(0.11, 1.20, 0.34));
  const foilSkidGeo = trackGeo(new THREE.BoxGeometry(0.56, 0.11, 3.85));
  const foilTrimGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.032, 3.55));
  const foilPadGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.025, 0.88));
  const rippleRingGeo = trackGeo(new THREE.RingGeometry(0.58, 0.86, 28));
  rippleRingGeo.rotateX(-Math.PI * 0.5);

  const foilLeftPivot = new THREE.Group();
  foilLeftPivot.name = 'chronos_hydrofoil_left';
  const foilRightPivot = new THREE.Group();
  foilRightPivot.name = 'chronos_hydrofoil_right';
  hydroDockGroup.add(foilLeftPivot, foilRightPivot);

  const rippleMeshes: THREE.Mesh[] = [];

  for (const [side, fPivot] of [
    [-1, foilLeftPivot],
    [1, foilRightPivot],
  ] as const) {
    // Struts angle inward/upward from skid deck straight into elevated nacelle undersides.
    for (const sz of [-0.95, 0.55]) {
      const fStrut = new THREE.Mesh(foilStrutGeo, titaniumMat);
      fStrut.position.set(side * -0.40, 0.49, sz);
      fStrut.rotation.z = side * 0.727;
      fPivot.add(fStrut);
    }

    // Wide flat-top curved hydrofoil hover-dock sponson deck (cleanly above wave tops!).
    const skid = new THREE.Mesh(foilSkidGeo, hullMidMat);
    skid.position.set(0, 0.0, -0.35);
    fPivot.add(skid);

    // Non-slip center dock strip for water-level transition to Windsurf/Hoverboard.
    const deckStrip = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.40, 0.02, 3.10)),
      skidPadMat
    );
    deckStrip.position.set(0, 0.062, -0.35);
    fPivot.add(deckStrip);

    // Emerald outer edge trim strip.
    const trim = new THREE.Mesh(foilTrimGeo, emeraldStripMat);
    trim.position.set(side * 0.28, 0.04, -0.35);
    fPivot.add(trim);

    // Underside Coanda hover-dock glow pads (facing water surface).
    for (const pz of [-1.35, 0.65]) {
      const glowPad = new THREE.Mesh(foilPadGeo, hydroGlowMat);
      glowPad.position.set(0, -0.062, pz);
      fPivot.add(glowPad);

      const ripple = new THREE.Mesh(rippleRingGeo, dockRippleMat);
      ripple.position.set(side * 1.92, 0.025, pz);
      hydroDockGroup.add(ripple);
      rippleMeshes.push(ripple);
    }
  }

  // Ventral center stabilizer foil strut stowed flush unless onWater === true.
  const ventralFoilGroup = new THREE.Group();
  ventralFoilGroup.name = 'chronos_ventral_foil';
  hydroDockGroup.add(ventralFoilGroup);

  const vStrutGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.94, 0.72));
  const vStrut = new THREE.Mesh(vStrutGeo, titaniumMat);
  vStrut.position.set(0, 0.52, 0.35);
  ventralFoilGroup.add(vStrut);

  const vWingGeo = trackGeo(new THREE.BoxGeometry(1.55, 0.055, 0.46));
  const vWing = new THREE.Mesh(vWingGeo, emeraldMetalMat);
  vWing.position.set(0, 0.08, 0.35);
  ventralFoilGroup.add(vWing);

  // Batch static same-material sub-meshes while keeping every articulated/animated node intact.
  const emptySkip = new Set<THREE.Object3D>();
  batchStaticSubtree(
    hullRoot,
    new Set([canopyGroup, bootSweepHead, landingGearGroup, railLeftPivot, railRightPivot]),
    trackGeo,
    'chronos_hull'
  );
  batchStaticSubtree(canopyGroup, emptySkip, trackGeo, 'chronos_canopy');
  batchStaticSubtree(landingGearGroup, emptySkip, trackGeo, 'chronos_gear');
  batchStaticSubtree(railLeftPivot, emptySkip, trackGeo, 'chronos_rail_l');
  batchStaticSubtree(railRightPivot, emptySkip, trackGeo, 'chronos_rail_r');
  batchStaticSubtree(foilLeftPivot, emptySkip, trackGeo, 'chronos_foil_l');
  batchStaticSubtree(foilRightPivot, emptySkip, trackGeo, 'chronos_foil_r');
  batchStaticSubtree(ventralFoilGroup, emptySkip, trackGeo, 'chronos_vfoil');

  // =========================================================================
  // Runtime Animation & State Sync (ZERO per-frame allocations!)
  // =========================================================================
  let disposed = false;
  let hydroDeploy = 0;

  function applyArticulation(
    canopyOpenRaw: number,
    rampDeployRaw: number,
    waterMode: boolean,
    simTime: number,
    snapWater: boolean,
    dt: number
  ): void {
    const canopyOpen = clamp(finiteOr(canopyOpenRaw, 0), 0, 1);
    const rampDeploy = clamp(finiteOr(rampDeployRaw, 0), 0, 1);
    const targetHydro = waterMode ? 1 : 0;

    if (snapWater || dt <= 0) {
      hydroDeploy = targetHydro;
    } else {
      const rate = Math.min(1, clamp(dt, 0, 0.1) * 6.5);
      hydroDeploy = lerp(hydroDeploy, targetHydro, rate);
      if (Math.abs(hydroDeploy - targetHydro) < 0.002) hydroDeploy = targetHydro;
    }

    // 1. Forward-sliding emerald prism canopy rail (0 -> 1.35 m along -Z).
    canopyGroup.position.z = canopyOpen === 0 ? 0 : -canopyOpen * CANOPY_SLIDE_DIST_M;

    // 2. Emerald cockpit boot-up sweep bar animation inside cockpit.
    const tScan = Number.isFinite(simTime) ? simTime : 0;
    const sweepPhase = (tScan * 1.45) % 2.0;
    const pingPong = sweepPhase <= 1.0 ? sweepPhase : 2.0 - sweepPhase;
    bootSweepHead.position.x = lerp(-0.25, 0.25, pingPong);
    bootSweepHead.scale.x = lerp(0.55, 1.35, canopyOpen);
    bootSweepHeadMat.emissiveIntensity = clamp(
      0.42 + canopyOpen * 0.30 + Math.sin(tScan * 5.2) * 0.05,
      0.20,
      0.78
    );
    bootTrackMat.emissiveIntensity = clamp(0.16 + canopyOpen * 0.24, 0.10, 0.48);

    // 3. Deployable titanium boarding side rails (tucked flush -> swung out/down).
    const railEase = smoothstep(0, 1, rampDeploy);
    railLeftPivot.position.x = lerp(-0.46, -0.92, railEase);
    railLeftPivot.position.y = lerp(0.92, 0.72, railEase);
    railLeftPivot.scale.setScalar(lerp(0.15, 1.0, railEase));
    railLeftPivot.rotation.z = lerp(-0.68, 0.0, railEase);
    railLeftPivot.visible = railEase > 0.015;

    railRightPivot.position.x = lerp(0.46, 0.92, railEase);
    railRightPivot.position.y = lerp(0.92, 0.72, railEase);
    railRightPivot.scale.setScalar(lerp(0.15, 1.0, railEase));
    railRightPivot.rotation.z = lerp(0.68, 0.0, railEase);
    railRightPivot.visible = railEase > 0.015;

    // 4. Water-capable hydrofoil hover-dock mode (elevates hull & deploys skids cleanly above waves).
    const hd = smoothstep(0, 1, hydroDeploy);
    const bob = hd > 0.001 ? Math.sin(tScan * 1.9) * 0.045 * hd : 0;
    const rollBob = hd > 0.001 ? Math.sin(tScan * 1.35 + 0.8) * 0.014 * hd : 0;
    const pitchBob = hd > 0.001 ? Math.cos(tScan * 1.55) * 0.010 * hd : 0;

    hullRoot.position.y = hd * WATER_HOVER_LIFT_M + bob;
    hullRoot.rotation.z = rollBob;
    hullRoot.rotation.x = pitchBob;

    // Gently retract land skids into belly bay when hydrofoil hover-dock engages.
    landingGearGroup.position.y = hd * 0.16;
    landingGearGroup.scale.y = lerp(1.0, 0.58, hd);

    // Deploy outboard emerald hydrofoil hover-dock skids smoothly above wave tops (y >= 0.14).
    const showHydro = hd > 0.01;
    hydroDockGroup.visible = showHydro;
    if (showHydro) {
      const skidY = lerp(0.68, 0.18 + bob * 0.65, hd);
      const skidX = lerp(1.08, 1.92, hd);
      foilLeftPivot.position.set(-skidX, skidY, 0);
      foilLeftPivot.rotation.z = lerp(0.45, 0.0, hd) + rollBob * 0.4;
      foilRightPivot.position.set(skidX, skidY, 0);
      foilRightPivot.rotation.z = lerp(-0.45, 0.0, hd) + rollBob * 0.4;
      ventralFoilGroup.position.y = lerp(0.62, 0.10 + bob * 0.5, hd);

      dockRippleMat.opacity = clamp(0.28 * hd + Math.sin(tScan * 3.4) * 0.06 * hd, 0, 0.42);
      const rScale = 0.92 + ((tScan * 0.75) % 0.45);
      for (let i = 0; i < rippleMeshes.length; i++) {
        const rm = rippleMeshes[i];
        rm.scale.setScalar(rScale + (i % 2) * 0.12);
      }
    } else {
      dockRippleMat.opacity = 0;
    }

    // 5. Restrained nozzle idle glow pulse (strictly <= 0.62).
    nozzleGlowMat.emissiveIntensity = clamp(0.50 + Math.sin(tScan * 3.6) * 0.06, 0.40, 0.62);
  }

  function setParkedPose(
    pos: Vec3,
    yaw: number,
    canopyOpen: number,
    rampDeploy: number,
    onWater: boolean
  ): void {
    if (disposed) return;
    group.position.set(
      finiteOr(pos.x, 0),
      finiteOr(pos.y, 0),
      finiteOr(pos.z, 0)
    );
    group.rotation.set(0, finiteOr(yaw, 0), 0);
    applyArticulation(canopyOpen, rampDeploy, Boolean(onWater), 0, true, 0);
  }

  function updateTransition(
    state: BoardingTransitionState,
    dt: number,
    simTime: number
  ): void {
    if (disposed) return;
    group.position.set(
      finiteOr(state.parkedCraftPos.x, 0),
      finiteOr(state.parkedCraftPos.y, 0),
      finiteOr(state.parkedCraftPos.z, 0)
    );
    group.rotation.set(0, finiteOr(state.parkedCraftYaw, 0), 0);
    applyArticulation(
      state.canopyOpen,
      state.rampDeploy,
      Boolean(state.parkedOnWater),
      simTime,
      false,
      dt
    );
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < geos.length; i++) {
      geos[i].dispose();
    }
    geos.length = 0;
    for (let i = 0; i < mats.length; i++) {
      mats[i].dispose();
    }
    mats.length = 0;
    group.clear();
  }

  // Initialize parked rest state cleanly on land (gear resting at y = 0.00).
  applyArticulation(0, 0, false, 0, true, 0);

  return {
    visual: {
      group,
      updateTransition,
      setParkedPose,
      dispose,
    },
    durationSec: DURATION_SEC,
    computeKeyframes: computeChronosDartKeyframes,
  };
}
