import * as THREE from 'three';
import { mergeStaticGeometries } from '../perf/geometryOptimizer';
import {
  applyCraftWeathering,
  createCraftWeatheringUniforms,
} from '../render/crafts/craftWeathering';
import { createVelvetExterior } from '../render/crafts/velvetExterior';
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
  setGearDeploy?(t: number): void;
  setControlSurfaces?(pitch: number, roll: number, yaw: number): void;
  setWeathering?(
    scorch: number,
    frost: number,
    wetSalt: number,
    sand: number,
    scorchGlow: number
  ): void;
  setTerrainConform?(
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void;
  dispose(): void;
}

export interface VelvetSaucerMount {
  visual: CraftMountVisualLike;
  durationSec: number;
  computeKeyframes(
    state: BoardingTransitionState,
    progress: number,
    out: BoardingTransitionState
  ): void;
}

export const VELVET_SAUCER_MOUNT_DURATION_SEC = 1.1;

// Physical layout anchored to CRAFT_SPECS.velvet_saucer (9.2 m nominal diameter, forward = -Z, +Y up)
const IRIS_OPENING_RADIUS = 1.32;
const IRIS_HINGE_Y = 2.26; // Flush atop velvetExterior dorsal collar (y = 2.28..2.30)
const IRIS_PETAL_COUNT = 6;
const WATER_HOVER_OFFSET_Y = 0.16;

// Disciplined PBR bounds matching mount audit thresholds (UnrealBloomPass threshold 0.94-1.02)
const MIN_ROUGHNESS = 0.42;
const MAX_EMISSIVE_INTENSITY = 0.85;

// Upper lenticular deck shared by pilot climb path (exact boot-to-hull alignment)
const UPPER_HULL_PROFILE: readonly { r: number; y: number }[] = [
  { r: 1.32, y: 1.98 },
  { r: 1.58, y: 1.94 },
  { r: 2.10, y: 1.84 },
  { r: 2.85, y: 1.66 },
  { r: 3.62, y: 1.42 },
  { r: 4.18, y: 1.21 },
  { r: 4.46, y: 1.09 },
  { r: 4.54, y: 1.02 },
];

// Pilot local-space path waypoints parameterized by u in [0 = outside standing, 1 = seated sealed]
// Sampled with sampleUpperHullY so boots track the curved upper saucer shell directly.
function sampleUpperHullY(radius: number): number {
  const first = UPPER_HULL_PROFILE[0];
  if (radius <= first.r) return first.y;
  const lastIdx = UPPER_HULL_PROFILE.length - 1;
  if (radius >= UPPER_HULL_PROFILE[lastIdx].r) return UPPER_HULL_PROFILE[lastIdx].y;
  for (let i = 0; i < lastIdx; i++) {
    const a = UPPER_HULL_PROFILE[i];
    const b = UPPER_HULL_PROFILE[i + 1];
    if (radius >= a.r && radius <= b.r) {
      const t = (radius - a.r) / (b.r - a.r);
      return a.y + (b.y - a.y) * t;
    }
  }
  return UPPER_HULL_PROFILE[lastIdx].y;
}

const PILOT_WP_U: readonly number[] = [0.0, 0.08, 0.30, 0.48, 0.61, 0.70, 0.80, 1.0];
const PILOT_WP_Y: readonly number[] = [
  0.0,
  0.05,
  0.54,
  sampleUpperHullY(4.22), // 1.19 m at rim lip
  sampleUpperHullY(1.48) + 0.04, // 2.00 m at dorsal iris collar lip
  1.38, // mid-drop through open iris hatch
  0.74, // seated on cockpit bucket cushion
  0.74,
];
const PILOT_WP_Z: readonly number[] = [6.76, 6.26, 5.26, 4.22, 1.48, 0.14, 0.0, 0.0];

// Exterior crane arc Catmull-Rom knots (local craft coords, u in [0, 0.83]) keeping camera cleanly
// outside the 4.6 m saucer rim & open iris petals (y >= 3.7 m, rXZ >= 6.25 m for p in [0.18, 0.80]).
const CAM_CRANE_END_U = 0.83;

const CAM_Q0_X = 4.25;
const CAM_Q0_Y = 2.68;
const CAM_Q0_Z = 8.95;

const CAM_Q1_X = 5.30;
const CAM_Q1_Y = 4.30;
const CAM_Q1_Z = 5.55;

const CAM_Q2_X = 4.30;
const CAM_Q2_Y = 4.72;
const CAM_Q2_Z = 5.45;

const CAM_Q3_X = 1.65;
const CAM_Q3_Y = 4.55;
const CAM_Q3_Z = 6.08;

// Overhead swoop & vertical plunge through the open center dorsal aperture (u in [0.83, 1.0]).
// Stage-1 catmullRom4 has q3 = p3 + 0.45 * (p3 - p2), so dP/dt(1) = 0.5 * (q3 - p2) = 0.725 * (p3 - p2),
// with dt/du = 3 / CAM_CRANE_END_U => dP_stage1_du = 0.725 * (CAM_Q3 - CAM_Q2) * (3 / CAM_CRANE_END_U).
// Linear Stage-2 plungeT yields CAM_SWOOP_C1 = CAM_Q3 + (dP_stage1_du * (1 - CAM_CRANE_END_U)) / 3.
const CAM_STAGE1_END_T_PER_U = 3 / CAM_CRANE_END_U;
const CAM_STAGE2_LEN_U = 1.0 - CAM_CRANE_END_U;
const CAM_SWOOP_C1_X =
  CAM_Q3_X + (0.725 * (CAM_Q3_X - CAM_Q2_X) * CAM_STAGE1_END_T_PER_U * CAM_STAGE2_LEN_U) / 3;
const CAM_SWOOP_C1_Y =
  CAM_Q3_Y + (0.725 * (CAM_Q3_Y - CAM_Q2_Y) * CAM_STAGE1_END_T_PER_U * CAM_STAGE2_LEN_U) / 3;
const CAM_SWOOP_C1_Z =
  CAM_Q3_Z + (0.725 * (CAM_Q3_Z - CAM_Q2_Z) * CAM_STAGE1_END_T_PER_U * CAM_STAGE2_LEN_U) / 3;

const CAM_SWOOP_C2_X = 0.0;
const CAM_SWOOP_C2_Y = 3.25;
const CAM_SWOOP_C2_Z = 0.08;

const CAM_P3_X = 0.0;
const CAM_P3_Y = 1.62;
const CAM_P3_Z = 0.08;

const LOOK_P0_X = 0.0;
const LOOK_P0_Y = 1.38;
const LOOK_P0_Z = 1.95;

const LOOK_P1_X = 0.0;
const LOOK_P1_Y = 1.66;
const LOOK_P1_Z = 1.15;

const LOOK_P2_X = 0.0;
const LOOK_P2_Y = 1.56;
const LOOK_P2_Z = 0.15;

const LOOK_P3_X = 0.0;
const LOOK_P3_Y = 1.48;
const LOOK_P3_Z = -12.0;

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clampRoughness(r: number): number {
  return r < MIN_ROUGHNESS ? MIN_ROUGHNESS : r > 1 ? 1 : r;
}

function clampEmissive(e: number): number {
  return e < 0 ? 0 : e > MAX_EMISSIVE_INTENSITY ? MAX_EMISSIVE_INTENSITY : e;
}

/** Zero-GC local-to-world transform for Three.js +Y yaw rotation (-Z forward). */
function writeLocalToWorld(
  px: number,
  py: number,
  pz: number,
  cosY: number,
  sinY: number,
  lx: number,
  ly: number,
  lz: number,
  out: Vec3
): void {
  out.x = px + lx * cosY + lz * sinY;
  out.y = py + ly;
  out.z = pz - lx * sinY + lz * cosY;
}

/** Zero-GC 4-point uniform-parameter Catmull-Rom interpolation across scalar knots. */
function catmullRom4(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const s = clamp(u, 0, 1);
  if (s <= 1 / 3) {
    const t = s * 3;
    const t2 = t * t;
    const t3 = t2 * t;
    const q0 = p0 - (p1 - p0) * 0.45;
    return (
      0.5 *
      (2 * p0 +
        (-q0 + p1) * t +
        (2 * q0 - 5 * p0 + 4 * p1 - p2) * t2 +
        (-q0 + 3 * p0 - 3 * p1 + p2) * t3)
    );
  }
  if (s <= 2 / 3) {
    const t = (s - 1 / 3) * 3;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      0.5 *
      (2 * p1 +
        (-p0 + p2) * t +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
    );
  }
  const t = (s - 2 / 3) * 3;
  const t2 = t * t;
  const t3 = t2 * t;
  const q3 = p3 + (p3 - p2) * 0.45;
  return (
    0.5 *
    (2 * p2 +
      (-p1 + p3) * t +
      (2 * p1 - 5 * p2 + 4 * p3 - q3) * t2 +
      (-p1 + 3 * p2 - 3 * p3 + q3) * t3)
  );
}

/** Zero-GC 4-point cubic Bezier interpolation. */
function cubicBezier1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const s = clamp(t, 0, 1);
  const inv = 1 - s;
  const inv2 = inv * inv;
  const s2 = s * s;
  return inv2 * inv * p0 + 3 * inv2 * s * p1 + 3 * inv * s2 * p2 + s2 * s * p3;
}

/** Compute pilot local Y and Z along piecewise smoothstep climb path. */
function evalPilotLocalYZ(u: number, baseLift: number, out: { y: number; z: number }): void {
  const cu = clamp(u, 0, 1);
  const last = PILOT_WP_U.length - 1;
  for (let i = 0; i < last; i++) {
    const u0 = PILOT_WP_U[i];
    const u1 = PILOT_WP_U[i + 1];
    if (cu <= u1 || i === last - 1) {
      const t = u1 > u0 ? clamp((cu - u0) / (u1 - u0), 0, 1) : 1;
      const e = t * t * (3 - 2 * t);
      const liftWeight = smoothstep(0.08, 0.45, cu);
      out.y = lerp(PILOT_WP_Y[i], PILOT_WP_Y[i + 1], e) + baseLift * liftWeight;
      out.z = lerp(PILOT_WP_Z[i], PILOT_WP_Z[i + 1], e);
      return;
    }
  }
}

// Reusable scratch struct for zero-GC keyframe computation
const _pilotYZ = { y: 0, z: 0 };

/**
 * Pure zero-GC keyframe evaluator mapping boarding progress [0..1] to pilot path,
 * iris hatch aperture, magnetic ramp deploy, and camera sweep for Tier 2 Velvet Saucer.
 * Safe when `out === state` (all inputs copied to scalars before mutating `out`).
 */
export function computeVelvetSaucerKeyframes(
  state: BoardingTransitionState,
  progress: number,
  out: BoardingTransitionState
): void {
  const direction = state.direction;
  const fromMode = state.fromMode;
  const toMode = state.toMode;
  const onWater = Boolean(state.parkedOnWater);
  const p = clamp(finiteOr(progress, 0), 0, 1);

  const px = finiteOr(state.parkedCraftPos.x, 0);
  const py = finiteOr(state.parkedCraftPos.y, 0);
  const pz = finiteOr(state.parkedCraftPos.z, 0);
  const yaw = finiteOr(state.parkedCraftYaw, 0);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  // Symmetric phase u: 0 = outside standing at ramp toe, 1 = seated inside sealed saucer
  const u = direction === 'mount' ? p : 1 - p;
  const baseLift = onWater ? WATER_HOVER_OFFSET_Y : 0;

  // Iris petals stay wide open until the camera plunges through center hatch, sealing overhead in final 10%
  const canopyOpen = clamp(1 - smoothstep(0.90, 0.995, u), 0, 1);
  // Magnetic curved ramp stays deployed throughout ground-to-rim climb, retracting smoothly
  const rampDeploy = clamp(1 - smoothstep(0.62, 0.92, u), 0, 1);

  // Pilot world position along exact deck/ramp/hatch path
  evalPilotLocalYZ(u, baseLift, _pilotYZ);
  // Slight subtle stride bob while climbing ramp & upper saucer deck
  const strideWindow = smoothstep(0.08, 0.14, u) * (1 - smoothstep(0.58, 0.64, u));
  const strideBob = Math.abs(Math.sin(u * Math.PI * 10)) * 0.035 * strideWindow;
  writeLocalToWorld(px, py, pz, cosY, sinY, 0, _pilotYZ.y + strideBob, _pilotYZ.z, out.pilotWorldPos);

  let pilotPose: Pilot3DPoseKind;
  if (u < 0.08) {
    pilotPose = 'standing_idle';
  } else if (u < 0.80) {
    pilotPose = 'boarding_climb';
  } else {
    pilotPose = 'seated';
  }

  // Two-stage crane camera sweep:
  //   Stage 1 (u <= 0.83): wide elevated starboard-aft crane arc strictly outside saucer hull & iris petals
  //   Stage 2 (u > 0.83): overhead swoop plunging vertically down through open center iris into cockpit eye
  let camLX: number;
  let camLY: number;
  let camLZ: number;
  if (u <= CAM_CRANE_END_U) {
    const craneU = clamp(u / CAM_CRANE_END_U, 0, 1);
    camLX = catmullRom4(CAM_Q0_X, CAM_Q1_X, CAM_Q2_X, CAM_Q3_X, craneU);
    camLY = catmullRom4(CAM_Q0_Y, CAM_Q1_Y, CAM_Q2_Y, CAM_Q3_Y, craneU) + baseLift;
    camLZ = catmullRom4(CAM_Q0_Z, CAM_Q1_Z, CAM_Q2_Z, CAM_Q3_Z, craneU);
  } else {
    const plungeT = clamp((u - CAM_CRANE_END_U) / (1.0 - CAM_CRANE_END_U), 0, 1);
    camLX = cubicBezier1D(CAM_Q3_X, CAM_SWOOP_C1_X, CAM_SWOOP_C2_X, CAM_P3_X, plungeT);
    camLY = cubicBezier1D(CAM_Q3_Y, CAM_SWOOP_C1_Y, CAM_SWOOP_C2_Y, CAM_P3_Y, plungeT) + baseLift;
    camLZ = cubicBezier1D(CAM_Q3_Z, CAM_SWOOP_C1_Z, CAM_SWOOP_C2_Z, CAM_P3_Z, plungeT);
  }
  camLY = Math.max(1.0 + baseLift, camLY);
  writeLocalToWorld(px, py, pz, cosY, sinY, camLX, camLY, camLZ, out.cameraPos);

  const lookU = clamp(u / CAM_CRANE_END_U, 0, 1);
  const lookBlend = smoothstep(CAM_CRANE_END_U, 1.0, u);
  const lookLX = lerp(catmullRom4(LOOK_P0_X, LOOK_P1_X, LOOK_P2_X, LOOK_P2_X, lookU), LOOK_P3_X, lookBlend);
  const lookLY =
    lerp(catmullRom4(LOOK_P0_Y, LOOK_P1_Y, LOOK_P2_Y, LOOK_P2_Y, lookU), LOOK_P3_Y, lookBlend) + baseLift;
  const lookLZ = lerp(catmullRom4(LOOK_P0_Z, LOOK_P1_Z, LOOK_P2_Z, LOOK_P2_Z, lookU), LOOK_P3_Z, lookBlend);
  writeLocalToWorld(px, py, pz, cosY, sinY, lookLX, lookLY, lookLZ, out.cameraLookAt);

  out.active = p < 1;
  out.direction = direction;
  out.fromMode = fromMode;
  out.toMode = toMode;
  out.craftTier = 'velvet_saucer';
  out.progress = p;
  out.durationSec = VELVET_SAUCER_MOUNT_DURATION_SEC;
  out.canopyOpen = canopyOpen;
  out.rampDeploy = rampDeploy;
  out.pilotYaw = yaw;
  out.pilotPose = pilotPose;
  out.parkedCraftPos.x = px;
  out.parkedCraftPos.y = py;
  out.parkedCraftPos.z = pz;
  out.parkedCraftYaw = yaw;
  out.parkedOnWater = onWater;
}

/** Build a single curved dome-sector iris petal mesh extending from hinge z=0 toward apex z=-1.32. */
function buildIrisPetalGeometry(): THREE.BufferGeometry {
  const segR = 8;
  const segA = 8;
  const halfAngle = (Math.PI / IRIS_PETAL_COUNT) * 1.24; // 37.2° half-angle overlaps neighbors tightly
  const rInner = 0.04;
  const rOuter = IRIS_OPENING_RADIUS + 0.05;
  const domeHeight = 0.34;
  const thickness = 0.045;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const rows = segR + 1;
  const cols = segA + 1;

  for (let layer = 0; layer < 2; layer++) {
    const sign = layer === 0 ? 1 : -1;
    const yShift = layer === 0 ? 0 : -thickness;
    for (let ir = 0; ir <= segR; ir++) {
      const fr = ir / segR; // 0 = rim (z=0), 1 = apex (z=-rOuter)
      const rad = lerp(rOuter, rInner, fr);
      const domeY = Math.sin(fr * Math.PI * 0.5) * domeHeight + yShift;
      const nR = Math.cos(fr * Math.PI * 0.5) * 0.42;
      const ny = sign * 0.90;
      for (let ia = 0; ia <= segA; ia++) {
        const fa = ia / segA;
        const ang = lerp(-halfAngle, halfAngle, fa);
        const sinA = Math.sin(ang);
        const cosA = Math.cos(ang);
        const x = rad * sinA;
        const z = rad * cosA - rOuter;
        positions.push(x, domeY, z);
        const nx = sign * sinA * nR;
        const nz = sign * cosA * nR;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        normals.push(nx / nLen, ny / nLen, nz / nLen);
        uvs.push(fa, fr);
      }
    }
  }

  const layerVerts = rows * cols;
  for (let ir = 0; ir < segR; ir++) {
    for (let ia = 0; ia < segA; ia++) {
      const a = ir * cols + ia;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
      const a2 = layerVerts + a;
      const b2 = layerVerts + b;
      const c2 = layerVerts + c;
      const d2 = layerVerts + d;
      indices.push(a2, b2, c2, b2, d2, c2);
    }
  }

  for (let ir = 0; ir < segR; ir++) {
    const lt0 = ir * cols;
    const lt1 = (ir + 1) * cols;
    const lb0 = layerVerts + lt0;
    const lb1 = layerVerts + lt1;
    indices.push(lt0, lb0, lt1, lt1, lb0, lb1);
    const rt0 = ir * cols + segA;
    const rt1 = (ir + 1) * cols + segA;
    const rb0 = layerVerts + rt0;
    const rb1 = layerVerts + rt1;
    indices.push(rt0, rt1, rb0, rt1, rb1, rb0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Bake a static InstancedMesh into one non-instanced THREE.Mesh (never disposes input geo/mat). */
function convertInstancedToMergedMesh(
  inst: THREE.InstancedMesh,
  trackedGeos: THREE.BufferGeometry[],
  name: string
): THREE.Mesh {
  const mat4 = new THREE.Matrix4();
  const baseGeo = inst.geometry;
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < inst.count; i++) {
    inst.getMatrixAt(i, mat4);
    const g = baseGeo.clone();
    g.applyMatrix4(mat4);
    parts.push(g);
  }
  const merged = mergeStaticGeometries(parts);
  for (let i = 0; i < parts.length; i++) {
    parts[i].dispose();
  }
  trackedGeos.push(merged);
  const mesh = new THREE.Mesh(merged, inst.material);
  mesh.name = name;
  mesh.castShadow = inst.castShadow;
  mesh.receiveShadow = inst.receiveShadow;
  return mesh;
}

function enforceMountPbrAndRenderOrder(
  root: THREE.Object3D,
  emissiveOut: THREE.MeshStandardMaterial[]
): void {
  const seen = new Set<THREE.Material>();
  root.traverse((obj) => {
    const anyObj = obj as THREE.Object3D & {
      isMesh?: boolean;
      isInstancedMesh?: boolean;
      isLine?: boolean;
      isPoints?: boolean;
      material?: THREE.Material | THREE.Material[];
    };
    if (!anyObj.isMesh && !anyObj.isInstancedMesh && !anyObj.isLine && !anyObj.isPoints) {
      return;
    }
    const mats = Array.isArray(anyObj.material)
      ? anyObj.material
      : anyObj.material
        ? [anyObj.material]
        : [];
    let hasTransparent = false;
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m) continue;
      if (m.transparent) hasTransparent = true;
      if (seen.has(m)) continue;
      seen.add(m);
      if (m.transparent) continue;
      if (m instanceof THREE.MeshStandardMaterial) {
        if (m.roughness < MIN_ROUGHNESS) {
          m.roughness = MIN_ROUGHNESS;
        }
        const hasEmissive =
          m.emissiveMap !== null || m.emissive.r + m.emissive.g + m.emissive.b > 0;
        if (hasEmissive) {
          if (m.emissiveIntensity > MAX_EMISSIVE_INTENSITY) {
            m.emissiveIntensity = MAX_EMISSIVE_INTENSITY;
          }
          emissiveOut.push(m);
        }
      }
      if (
        m instanceof THREE.MeshPhysicalMaterial &&
        m.clearcoat > 0 &&
        m.clearcoatRoughness < MIN_ROUGHNESS
      ) {
        m.clearcoatRoughness = MIN_ROUGHNESS;
      }
    }
    if (hasTransparent && obj.renderOrder <= 1) {
      obj.renderOrder = 2;
    }
  });
}

function clampEmissiveList(mats: readonly THREE.MeshStandardMaterial[]): void {
  for (let i = 0; i < mats.length; i++) {
    const m = mats[i];
    if (m.emissiveIntensity > MAX_EMISSIVE_INTENSITY) {
      m.emissiveIntensity = MAX_EMISSIVE_INTENSITY;
    }
  }
}

/**
 * Build the parked exterior Tier 2 Velvet Saucer mount rig backed by the upgraded
 * `velvetExterior` hero airframe (`<= 32` drawables, `6` shadow casters, shared
 * weathering uniforms, 4 live InstancedMeshes) plus dorsal radial iris hatch and
 * 1.1 s boarding transition controller.
 */
export function createVelvetSaucerMount(): VelvetSaucerMount {
  const group = new THREE.Group();
  group.name = 'velvet_saucer_parked_mount';

  const hullGroup = new THREE.Group();
  hullGroup.name = 'velvet_saucer_hull_group';
  group.add(hullGroup);

  const disposableGeometries: THREE.BufferGeometry[] = [];
  const disposableMaterials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMaterials.push(m);
    return m;
  };

  // Instantiate upgraded hero exterior grounded on tri-leg mag-pads (y = 0.000 m)
  const weatheringUniforms = createCraftWeatheringUniforms();
  const exterior = createVelvetExterior({
    weatheringUniforms,
    initialGearDeploy: 1,
    initialHatchOpen: 0,
  });
  hullGroup.add(exterior.group);

  // Consolidate 4 auxiliary static InstancedMeshes into regular Meshes so the mount stays
  // strictly at 4 live InstancedMeshes (3 disco optic channels + 1 louver shutter bank)
  // and 29 total drawables (<= 32) with 6 shadow casters (2..6).
  // Removed InstancedMeshes remain tracked by exterior.dispose() (zero double-dispose).
  const discoRimGroup = exterior.group.getObjectByName('velvet_disco_rim_group');
  const discoBezelInst = exterior.group.getObjectByName('velvet_disco_bezels') as
    | THREE.InstancedMesh
    | undefined;
  if (discoBezelInst && discoRimGroup) {
    discoRimGroup.add(
      convertInstancedToMergedMesh(discoBezelInst, disposableGeometries, 'velvet_disco_bezels_merged')
    );
    discoRimGroup.remove(discoBezelInst);
  }

  const ventralIntakeGroup = exterior.group.getObjectByName('velvet_ventral_intake_spin');
  const turbineInst = exterior.group.getObjectByName('velvet_ventral_turbine_blades') as
    | THREE.InstancedMesh
    | undefined;
  if (turbineInst && ventralIntakeGroup) {
    ventralIntakeGroup.add(
      convertInstancedToMergedMesh(
        turbineInst,
        disposableGeometries,
        'velvet_ventral_turbine_merged'
      )
    );
    ventralIntakeGroup.remove(turbineInst);
  }

  const louverGlowInst = exterior.group.getObjectByName('velvet_coanda_louver_glow') as
    | THREE.InstancedMesh
    | undefined;
  if (louverGlowInst) {
    exterior.group.add(
      convertInstancedToMergedMesh(
        louverGlowInst,
        disposableGeometries,
        'velvet_coanda_louver_glow_merged'
      )
    );
    exterior.group.remove(louverGlowInst);
  }

  // Replace legGlow InstancedMesh with 3 direct pad-mounted ring meshes inside velvet_leg_pad_i
  const padGlowMeshes: THREE.Mesh[] = [];
  const legGlowInst = exterior.group.getObjectByName('velvet_mag_pad_glow_rings') as
    | THREE.InstancedMesh
    | undefined;
  const landingPadsGroup = new THREE.Group();
  landingPadsGroup.name = 'velvet_saucer_landing_pads';
  exterior.group.add(landingPadsGroup);

  const sharedPadRingGeo = legGlowInst
    ? trackGeo(legGlowInst.geometry.clone().rotateX(Math.PI * 0.5))
    : null;
  for (let i = 0; i < 3; i++) {
    const legRoot = exterior.group.getObjectByName(`velvet_leg_root_${i}`);
    if (legRoot) {
      landingPadsGroup.add(legRoot);
    }
    const legPad = exterior.group.getObjectByName(`velvet_leg_pad_${i}`);
    if (legPad && legGlowInst && sharedPadRingGeo) {
      const ring = new THREE.Mesh(sharedPadRingGeo, legGlowInst.material);
      ring.name = `velvet_mag_pad_glow_ring_${i}`;
      ring.position.set(0, -0.118, 0);
      ring.castShadow = false;
      ring.receiveShadow = false;
      legPad.add(ring);
      padGlowMeshes.push(ring);
    }
  }
  if (legGlowInst) {
    exterior.group.remove(legGlowInst);
  }

  // Collect references to surviving disco optic InstancedMeshes and ventral boarding ramp bay
  const discoLightMeshes: THREE.InstancedMesh[] = [];
  for (let ch = 0; ch < 3; ch++) {
    const inst = exterior.group.getObjectByName(`velvet_disco_optics_ch${ch}`) as
      | THREE.InstancedMesh
      | undefined;
    if (inst) discoLightMeshes.push(inst);
  }

  const rampRoot =
    (exterior.group.getObjectByName('velvet_ventral_hatch_bay') as THREE.Group | undefined) ??
    new THREE.Group();
  rampRoot.name = 'velvet_saucer_boarding_ramp';
  const rampUpperPivot = exterior.group.getObjectByName('velvet_ramp_upper') as
    | THREE.Group
    | undefined;
  const rampLowerPivot = exterior.group.getObjectByName('velvet_ramp_lower') as
    | THREE.Group
    | undefined;
  const domeMesh = exterior.group.getObjectByName('velvet_dome_glass') as THREE.Mesh | undefined;

  const exteriorEmissiveMats: THREE.MeshStandardMaterial[] = [];
  enforceMountPbrAndRenderOrder(exterior.group, exteriorEmissiveMats);

  // --- Mount-only boarding hardware (dorsal iris petals, cabin glow materials, ground-cushion halo) ---
  const trimChromeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xa292d4,
      metalness: 0.82,
      roughness: clampRoughness(0.45),
      envMapIntensity: 0.50,
    })
  );
  applyCraftWeathering(trimChromeMat, weatheringUniforms);

  const irisPetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5c4284,
      emissive: 0x261248,
      emissiveIntensity: clampEmissive(0.18),
      metalness: 0.76,
      roughness: clampRoughness(0.46),
      envMapIntensity: 0.46,
    })
  );
  applyCraftWeathering(irisPetalMat, weatheringUniforms);

  const cabinWallMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2a1444,
      emissive: 0x8b44ff,
      emissiveIntensity: clampEmissive(0.18),
      metalness: 0.35,
      roughness: clampRoughness(0.68),
      envMapIntensity: 0.25,
      side: THREE.BackSide,
    })
  );

  const cabinGlowRingMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb982ff,
      emissive: 0x9b4dff,
      emissiveIntensity: clampEmissive(0.62),
      metalness: 0.2,
      roughness: clampRoughness(0.48),
      envMapIntensity: 0.20,
    })
  );

  const cushionGlowMat = trackMat(
    new THREE.ShaderMaterial({
      uniforms: {
        uInnerColor: { value: new THREE.Color(0x9b82ff) },
        uOuterColor: { value: new THREE.Color(0x5e4bff) },
        uOpacity: { value: 0.0 },
        uTime: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uInnerColor;
        uniform vec3 uOuterColor;
        uniform float uOpacity;
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          vec2 p = (vUv - vec2(0.5)) * 2.0;
          float r = clamp(length(p), 0.0, 1.0);
          vec2 pSafe = length(p) > 1e-4 ? p : vec2(1e-4, 0.0);
          float ang = atan(pSafe.y, pSafe.x);
          float ring = smoothstep(0.20, 0.54, r) * pow(max(1.0 - smoothstep(0.48, 1.0, r), 0.0), 2.2);
          float core = pow(max(1.0 - r, 0.0), 2.4) * 0.22;
          float ripple = 0.86 + 0.14 * sin(ang * 6.0 - uTime * 2.8 + r * 6.0);
          float edgeFade = 1.0 - smoothstep(0.86, 1.0, r);
          float alpha = clamp((ring + core) * ripple * edgeFade * uOpacity, 0.0, 1.0);
          vec3 col = mix(uInnerColor, uOuterColor, smoothstep(0.35, 0.95, r)) * alpha;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );

  // Soft radial plasma ground-cushion halo (gated to active hover/water/boarding)
  const cushionRingGeo = trackGeo(new THREE.CircleGeometry(3.85, 48));
  const cushionGlow = new THREE.Mesh(cushionRingGeo, cushionGlowMat);
  cushionGlow.name = 'velvet_saucer_ground_cushion_halo';
  cushionGlow.rotation.x = -Math.PI * 0.5;
  cushionGlow.position.y = 0.04;
  cushionGlow.castShadow = false;
  cushionGlow.receiveShadow = false;
  cushionGlow.renderOrder = 3;
  cushionGlow.visible = false;
  group.add(cushionGlow);

  // Interior glowing violet cabin tub & ring revealed when iris opens
  const cabinTub = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.24, 1.04, 1.0, 24, 1, true)),
    cabinWallMat
  );
  cabinTub.name = 'velvet_saucer_cabin_tub';
  cabinTub.position.y = 1.72;
  hullGroup.add(cabinTub);

  const cabinInnerGlowRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(1.16, 0.042, 8, 32)),
    cabinGlowRingMat
  );
  cabinInnerGlowRing.name = 'velvet_saucer_cabin_glow_ring';
  cabinInnerGlowRing.rotation.x = Math.PI * 0.5;
  cabinInnerGlowRing.position.y = 2.02;
  hullGroup.add(cabinInnerGlowRing);

  // --- Radial Dorsal Iris Hatch (6 articulated petal blades flush on dorsal collar) ---
  const irisGroup = new THREE.Group();
  irisGroup.name = 'velvet_saucer_iris_hatch';
  hullGroup.add(irisGroup);

  const sharedPetalGeo = trackGeo(buildIrisPetalGeometry());
  const sharedKnuckleGeo = trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 0.18, 10));
  const sharedRibGeo = trackGeo(new THREE.BoxGeometry(0.045, 0.025, 0.92));
  const irisPetalSlides: THREE.Group[] = [];
  const irisPetalHinges: THREE.Group[] = [];

  for (let i = 0; i < IRIS_PETAL_COUNT; i++) {
    const mount = new THREE.Group();
    mount.name = `velvet_saucer_iris_mount_${i}`;
    mount.rotation.y = (i / IRIS_PETAL_COUNT) * Math.PI * 2;
    irisGroup.add(mount);

    const knuckle = new THREE.Mesh(sharedKnuckleGeo, trimChromeMat);
    knuckle.rotation.z = Math.PI * 0.5;
    knuckle.position.set(0, IRIS_HINGE_Y + 0.04, IRIS_OPENING_RADIUS + 0.12);
    mount.add(knuckle);

    const slide = new THREE.Group();
    slide.name = `velvet_saucer_iris_slide_${i}`;
    slide.position.set(0, IRIS_HINGE_Y + (i % 2) * 0.016 + i * 0.004, IRIS_OPENING_RADIUS);
    mount.add(slide);
    irisPetalSlides.push(slide);

    const hinge = new THREE.Group();
    hinge.name = `velvet_saucer_iris_petal_${i}`;
    hinge.rotation.order = 'YXZ';
    const blade = new THREE.Mesh(sharedPetalGeo, irisPetalMat);
    blade.castShadow = false;
    blade.receiveShadow = true;
    hinge.add(blade);

    const rib = new THREE.Mesh(sharedRibGeo, trimChromeMat);
    rib.position.set(0, 0.24, -0.56);
    rib.rotation.x = 0.25;
    hinge.add(rib);

    slide.add(hinge);
    irisPetalHinges.push(hinge);
  }

  // Expose structured inspection references for integration/headless verification
  group.userData.irisPetals = irisPetalHinges;
  group.userData.irisPetalSlides = irisPetalSlides;
  group.userData.boardingRamp = rampRoot;
  group.userData.rampUpperPivot = rampUpperPivot;
  group.userData.rampLowerPivot = rampLowerPivot;
  group.userData.discoLightMeshes = discoLightMeshes;
  group.userData.cabinWallMat = cabinWallMat;
  group.userData.cabinGlowRingMat = cabinGlowRingMat;
  group.userData.hullGroup = hullGroup;
  group.userData.landingPadsGroup = landingPadsGroup;

  let disposed = false;
  let currentGearDeploy = 1;
  let currentOnWater = false;
  let currentCanopyOpen = 0;
  let currentRampDeploy = 0;
  let currentSimTime = 0;

  function updateCushionGlow(): void {
    const hoverActive = currentGearDeploy < 0.95;
    const boardingFactor = clamp(Math.max(currentCanopyOpen, currentRampDeploy), 0, 1);
    const boardingActive = boardingFactor > 0.02;
    const active = currentOnWater || hoverActive || boardingActive;
    cushionGlow.visible = active;
    if (!active) {
      cushionGlowMat.uniforms.uOpacity.value = 0.0;
      return;
    }
    const cushionScale = 1.0 + Math.sin(currentSimTime * 2.2) * 0.025 + (currentOnWater ? 0.05 : 0);
    cushionGlow.scale.set(cushionScale, cushionScale, 1);
    cushionGlowMat.uniforms.uTime.value = currentSimTime;
    const waterOpacity = currentOnWater ? 0.24 + Math.sin(currentSimTime * 2.6) * 0.04 : 0;
    const hoverOpacity = hoverActive ? clamp((0.95 - currentGearDeploy) / 0.35, 0, 1) * 0.24 : 0;
    const boardingOpacity = boardingActive ? boardingFactor * 0.1 : 0;
    cushionGlowMat.uniforms.uOpacity.value = Math.max(waterOpacity, hoverOpacity, boardingOpacity);
  }

  function applyArticulation(
    canopyRaw: number,
    rampRaw: number,
    onWater: boolean,
    simTime: number
  ): void {
    const c = clamp(finiteOr(canopyRaw, 0), 0, 1);
    const r = clamp(finiteOr(rampRaw, 0), 0, 1);
    const t = finiteOr(simTime, 0);
    const waterMode = Boolean(onWater);
    currentCanopyOpen = c;
    currentRampDeploy = r;
    currentOnWater = waterMode;
    currentSimTime = t;

    // Ground-cushion subtle settle on land vs gentle buoyant bob on water
    if (waterMode) {
      hullGroup.position.y = WATER_HOVER_OFFSET_Y + Math.sin(t * 1.45) * 0.055;
      hullGroup.rotation.x = Math.sin(t * 0.92) * 0.016;
      hullGroup.rotation.z = Math.cos(t * 1.18) * 0.018;
      landingPadsGroup.position.y = 0.09;
    } else {
      hullGroup.position.y = Math.sin(t * 1.85) * 0.012;
      hullGroup.rotation.x = 0;
      hullGroup.rotation.z = 0;
      landingPadsGroup.position.y = 0;
    }

    // Soft radial plasma cushion halo gated to active hover/water/boarding
    updateCushionGlow();

    // 6 radial dorsal iris petals pivot + tangential iris swirl + slide radially outward
    const easedC = smoothstep(0, 1, c);
    for (let i = 0; i < IRIS_PETAL_COUNT; i++) {
      const slide = irisPetalSlides[i];
      const hinge = irisPetalHinges[i];
      slide.position.z = IRIS_OPENING_RADIUS + easedC * 0.34;
      hinge.rotation.x = easedC * 1.18;
      hinge.rotation.y = easedC * 0.42;
    }
    if (domeMesh) {
      domeMesh.visible = easedC < 0.08;
    }

    // Warm violet interior cabin glow intensifies smoothly as iris opens
    cabinWallMat.emissiveIntensity = clampEmissive(0.12 + easedC * 0.50);
    cabinGlowRingMat.emissiveIntensity = clampEmissive(0.24 + easedC * 0.50);
    irisPetalMat.emissiveIntensity = clampEmissive(0.14 + easedC * 0.16);

    // Lowered curved magnetic ventral boarding ramp driven by velvetExterior.setHatchOpen
    const easedR = smoothstep(0, 1, r);
    exterior.setHatchOpen(easedR);
    rampRoot.visible = easedR > 0.012;
  }

  const visual: CraftMountVisualLike = {
    group,

    updateTransition(state: BoardingTransitionState, dt: number, simTime: number): void {
      if (disposed) return;
      const safeDt = clamp(finiteOr(dt, 0), 0, 0.1);
      const safeTime = finiteOr(simTime, 0);
      group.position.set(
        finiteOr(state.parkedCraftPos.x, 0),
        finiteOr(state.parkedCraftPos.y, 0),
        finiteOr(state.parkedCraftPos.z, 0)
      );
      group.rotation.set(0, finiteOr(state.parkedCraftYaw, 0), 0);
      applyArticulation(state.canopyOpen, state.rampDeploy, state.parkedOnWater, safeTime);
      exterior.update(safeDt, safeTime, 0.18);
      clampEmissiveList(exteriorEmissiveMats);
    },

    setParkedPose(
      pos: Vec3,
      yaw: number,
      canopyOpen: number,
      rampDeploy: number,
      onWater: boolean
    ): void {
      if (disposed) return;
      group.position.set(finiteOr(pos.x, 0), finiteOr(pos.y, 0), finiteOr(pos.z, 0));
      group.rotation.set(0, finiteOr(yaw, 0), 0);
      applyArticulation(canopyOpen, rampDeploy, onWater, 0);
    },

    setGearDeploy(t: number): void {
      if (disposed) return;
      const clean = clamp(finiteOr(t, 1), 0, 1);
      currentGearDeploy = clean;
      exterior.setGearDeploy(clean);
      const showGlow = clean > 0.12;
      for (let i = 0; i < padGlowMeshes.length; i++) {
        padGlowMeshes[i].visible = showGlow;
      }
      updateCushionGlow();
    },

    setControlSurfaces(pitch: number, roll: number, yaw: number): void {
      if (disposed) return;
      exterior.setControlSurfaces(finiteOr(pitch, 0), finiteOr(roll, 0), finiteOr(yaw, 0));
    },

    setWeathering(
      scorch: number,
      frost: number,
      wetSalt: number,
      sand: number,
      scorchGlow: number
    ): void {
      if (disposed) return;
      weatheringUniforms.uWeathering.value.set(
        clamp(finiteOr(scorch, 0), 0, 1),
        clamp(finiteOr(frost, 0), 0, 1),
        clamp(finiteOr(wetSalt, 0), 0, 1),
        clamp(finiteOr(sand, 0), 0, 1)
      );
      weatheringUniforms.uScorchGlow.value = clamp(safeNum(scorchGlow, 0), 0, 1);
    },

    setTerrainConform(
      pitchRad: number,
      rollRad: number,
      offsets?: readonly number[]
    ): void {
      if (disposed) return;
      exterior.setTerrainConform(finiteOr(pitchRad, 0), finiteOr(rollRad, 0), offsets);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      exterior.dispose();
      discoLightMeshes.length = 0;
      padGlowMeshes.length = 0;
      for (let i = 0; i < disposableGeometries.length; i++) {
        disposableGeometries[i].dispose();
      }
      disposableGeometries.length = 0;
      for (let i = 0; i < disposableMaterials.length; i++) {
        disposableMaterials[i].dispose();
      }
      disposableMaterials.length = 0;
      exteriorEmissiveMats.length = 0;
      group.clear();
      if (group.parent) {
        group.parent.remove(group);
      }
    },
  };

  // Initialize parked closed pose cleanly
  applyArticulation(0, 0, false, 0);

  return {
    visual,
    durationSec: VELVET_SAUCER_MOUNT_DURATION_SEC,
    computeKeyframes: computeVelvetSaucerKeyframes,
  };
}

function safeNum(v: number, fallback: number): number {
  return finiteOr(v, fallback);
}
