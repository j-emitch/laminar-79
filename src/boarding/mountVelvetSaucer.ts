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
const SPEC = CRAFT_SPECS.velvet_saucer;
const SAUCER_OUTER_RADIUS = SPEC.wingspan * 0.5; // 4.60 m including disco bumper rim
const IRIS_OPENING_RADIUS = 1.32;
const IRIS_HINGE_Y = 2.02;
const IRIS_PETAL_COUNT = 6;
const DISCO_LIGHTS_PER_CHANNEL = 12; // 36 alternating magenta/gold/cyan lights across 3 InstancedMeshes
const WATER_HOVER_OFFSET_Y = 0.16;

// Disciplined PBR bounds preventing whiteout specular bloom blobs (UnrealBloomPass threshold 0.94-1.02)
const MIN_ROUGHNESS = 0.44;
const MAX_EMISSIVE_INTENSITY = 0.80;

// Upper lenticular deck shared by LatheGeometry AND pilot climb path (exact boot-to-hull alignment)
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

const LOWER_HULL_PROFILE: readonly { r: number; y: number }[] = [
  { r: 4.54, y: 0.94 },
  { r: 4.42, y: 0.80 },
  { r: 3.95, y: 0.56 },
  { r: 3.10, y: 0.40 },
  { r: 2.10, y: 0.31 },
  { r: 1.26, y: 0.28 },
  { r: 1.05, y: 0.42 },
  { r: 0.02, y: 0.44 },
];

// Ramp articulated kinematics along local +Z aft axis so pilot stays aligned with forward -Z
const RAMP_WIDTH = 1.12;
const RAMP_UPPER_LEN = 1.18;
const RAMP_LOWER_LEN = 1.12;
const RAMP_UPPER_HINGE_Z_STOW = 2.86;
const RAMP_UPPER_HINGE_Y_STOW = 0.84;
const RAMP_UPPER_HINGE_Z_OPEN = 4.32;
const RAMP_UPPER_HINGE_Y_OPEN = 1.04;
const RAMP_UPPER_ROT_STOW = 0.16;
const RAMP_UPPER_ROT_OPEN = 0.44;
const RAMP_LOWER_Z_STOW = 0.04;
const RAMP_LOWER_Z_OPEN = RAMP_UPPER_LEN;
const RAMP_LOWER_ROT_STOW = -0.14;
const RAMP_LOWER_ROT_OPEN = 0.04; // total 0.48 rad -> toe kisses y = 0.020 m on land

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

// Overhead swoop & vertical plunge through the open center dorsal aperture (u in [0.83, 1.0])
const CAM_SWOOP_C1_X = 0.45;
const CAM_SWOOP_C1_Y = 4.95;
const CAM_SWOOP_C1_Z = 1.95;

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
    const plungeT = smoothstep(CAM_CRANE_END_U, 1.0, u);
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

/** Generate safe brushed-radial Avrocar shell textures when running with DOM canvas support. */
function createSafeBrushedMaps(): {
  albedo: THREE.CanvasTexture | null;
  roughness: THREE.CanvasTexture | null;
} {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return { albedo: null, roughness: null };
  }
  const size = 256;
  const albedoCanvas = document.createElement('canvas');
  if (!albedoCanvas.getContext) {
    return { albedo: null, roughness: null };
  }
  const aCtx = albedoCanvas.getContext('2d');
  if (!aCtx) {
    return { albedo: null, roughness: null };
  }
  albedoCanvas.width = size;
  albedoCanvas.height = size;

  // Anisotropic brushed silver-lavender bands & subtle retro-1979 hull panel seams
  aCtx.fillStyle = '#c8c3da';
  aCtx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const wave = Math.sin(y * 0.42) * 8 + Math.cos(y * 1.13) * 5;
    const base = Math.round(clamp(192 + wave, 168, 224));
    const b = Math.round(clamp(base + 16, 180, 240));
    aCtx.fillStyle = `rgb(${base - 4},${base - 6},${b})`;
    aCtx.fillRect(0, y, size, 1);
  }
  // Circumferential panel seam grooves
  aCtx.fillStyle = 'rgba(54, 38, 78, 0.42)';
  aCtx.fillRect(0, 48, size, 2);
  aCtx.fillRect(0, 112, size, 2);
  aCtx.fillRect(0, 184, size, 2);
  // Subtle plum accent pinstripe near outer apron
  aCtx.fillStyle = 'rgba(130, 56, 148, 0.36)';
  aCtx.fillRect(0, 194, size, 5);
  // Vertical sector seams (12 saucer panels)
  aCtx.fillStyle = 'rgba(48, 36, 70, 0.28)';
  for (let i = 0; i < 6; i++) {
    aCtx.fillRect(Math.round((i * size) / 6), 0, 1, size);
  }

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');
  let roughTex: THREE.CanvasTexture | null = null;
  if (rCtx) {
    // Values strictly in [208..250] (0.816..0.980); multiplied by material.roughness 0.56 => >= 0.457
    rCtx.fillStyle = 'rgb(228,228,228)';
    rCtx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y++) {
      const lum = Math.round(clamp(226 + Math.sin(y * 0.55) * 14 + Math.cos(y * 1.4) * 6, 208, 250));
      rCtx.fillStyle = `rgb(${lum},${lum},${lum})`;
      rCtx.fillRect(0, y, size, 1);
    }
    rCtx.fillStyle = 'rgb(248,248,248)';
    rCtx.fillRect(0, 48, size, 2);
    rCtx.fillRect(0, 112, size, 2);
    rCtx.fillRect(0, 184, size, 2);
    roughTex = new THREE.CanvasTexture(roughCanvas);
    roughTex.wrapS = THREE.RepeatWrapping;
    roughTex.wrapT = THREE.RepeatWrapping;
    roughTex.repeat.set(2, 1);
    roughTex.needsUpdate = true;
  }

  const albedoTex = new THREE.CanvasTexture(albedoCanvas);
  albedoTex.wrapS = THREE.RepeatWrapping;
  albedoTex.wrapT = THREE.RepeatWrapping;
  albedoTex.repeat.set(2, 1);
  albedoTex.colorSpace = THREE.SRGBColorSpace;
  albedoTex.needsUpdate = true;

  return { albedo: albedoTex, roughness: roughTex };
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

  // Create top shell vertices and bottom shell vertices in local hinge space:
  // Hinge sits at (x=0, y=0, z=0), outer rim curves along X, blade tapers inward toward z=-rOuter.
  const rows = segR + 1;
  const cols = segA + 1;

  for (let layer = 0; layer < 2; layer++) {
    const sign = layer === 0 ? 1 : -1;
    const yShift = layer === 0 ? 0 : -thickness;
    for (let ir = 0; ir <= segR; ir++) {
      const fr = ir / segR; // 0 = rim (z=0), 1 = apex (z=-rOuter)
      const rad = lerp(rOuter, rInner, fr);
      const domeY = Math.sin(fr * Math.PI * 0.5) * domeHeight + yShift;
      // Subtle radial slope normal tilt
      const nR = Math.cos(fr * Math.PI * 0.5) * 0.42;
      const ny = sign * 0.90;
      for (let ia = 0; ia <= segA; ia++) {
        const fa = ia / segA;
        const ang = lerp(-halfAngle, halfAngle, fa);
        const sinA = Math.sin(ang);
        const cosA = Math.cos(ang);
        const x = rad * sinA;
        const z = rad * cosA - rOuter; // rim center sits at z = 0, apex sits near z = -rOuter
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
      // Top surface (+Y winding)
      indices.push(a, c, b, b, c, d);
      // Bottom surface (-Y winding)
      const a2 = layerVerts + a;
      const b2 = layerVerts + b;
      const c2 = layerVerts + c;
      const d2 = layerVerts + d;
      indices.push(a2, b2, c2, b2, d2, c2);
    }
  }

  // Stitch outer side edges for clean closed silhouette when petals lift open
  for (let ir = 0; ir < segR; ir++) {
    // Left edge (ia = 0)
    const lt0 = ir * cols;
    const lt1 = (ir + 1) * cols;
    const lb0 = layerVerts + lt0;
    const lb1 = layerVerts + lt1;
    indices.push(lt0, lb0, lt1, lt1, lb0, lb1);
    // Right edge (ia = segA)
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

/** Build curved magnetic boarding deck segment geometry extending along +Z from 0 to length. */
function buildCurvedRampSegmentGeometry(
  length: number,
  width: number,
  archHeight: number,
  thickness: number
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const segs = 10;
  // Side profile in (x = local Z along ramp, y = vertical camber) extruded across width
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = t * length;
    const y = Math.sin(t * Math.PI) * archHeight;
    if (i === 0) shape.moveTo(z, y);
    else shape.lineTo(z, y);
  }
  for (let i = segs; i >= 0; i--) {
    const t = i / segs;
    const z = t * length;
    const y = Math.sin(t * Math.PI) * archHeight - thickness;
    shape.lineTo(z, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.012,
    bevelSegments: 2,
    curveSegments: 6,
  });
  // Extrude runs along +Z; rotate so profile X -> +Z (ramp forward), extrude depth -> X centered [-w/2, +w/2]
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Build contoured side magnetic rail following the same curved arch profile. */
function buildCurvedRampRailGeometry(
  length: number,
  archHeight: number,
  railHeight: number
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const segs = 10;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = t * length;
    const taper = Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.5);
    const y = Math.sin(t * Math.PI) * archHeight + railHeight * (0.45 + 0.55 * taper);
    if (i === 0) shape.moveTo(z, y);
    else shape.lineTo(z, y);
  }
  for (let i = segs; i >= 0; i--) {
    const t = i / segs;
    const z = t * length;
    const y = Math.sin(t * Math.PI) * archHeight - 0.02;
    shape.lineTo(z, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.055,
    bevelEnabled: false,
  });
  geo.translate(0, 0, -0.0275);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Build the parked exterior Tier 2 Velvet Saucer mount rig & 1.1s transition controller. */
export function createVelvetSaucerMount(): VelvetSaucerMount {
  const group = new THREE.Group();
  group.name = 'velvet_saucer_parked_mount';

  const hullGroup = new THREE.Group();
  hullGroup.name = 'velvet_saucer_hull_group';
  group.add(hullGroup);

  const disposableGeometries: THREE.BufferGeometry[] = [];
  const disposableMaterials: THREE.Material[] = [];
  const disposableTextures: THREE.Texture[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMaterials.push(m);
    return m;
  };

  const brushed = createSafeBrushedMaps();
  if (brushed.albedo) disposableTextures.push(brushed.albedo);
  if (brushed.roughness) disposableTextures.push(brushed.roughness);

  // --- Disciplined Retro-1979 Avrocar PBR Palette (roughness >= 0.44, emissive <= 0.80) ---
  const upperShellMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xbcb6d8,
      map: brushed.albedo,
      roughnessMap: brushed.roughness,
      metalness: 0.80,
      roughness: brushed.roughness ? 0.56 : clampRoughness(0.46), // >= 0.457 effective with map
      envMapIntensity: 0.48,
    })
  );

  const lowerShellMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x766e92,
      map: brushed.albedo,
      roughnessMap: brushed.roughness,
      metalness: 0.78,
      roughness: brushed.roughness ? 0.60 : clampRoughness(0.50),
      envMapIntensity: 0.44,
    })
  );

  const plumCollarMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: SPEC.shellColorHex, // 0x35264e
      metalness: 0.62,
      roughness: clampRoughness(0.52),
      envMapIntensity: 0.40,
    })
  );

  const trimChromeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: SPEC.accentTrimHex, // 0xa292d4
      metalness: 0.82,
      roughness: clampRoughness(0.45),
      envMapIntensity: 0.50,
    })
  );

  const darkBumperMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1c1528,
      metalness: 0.58,
      roughness: clampRoughness(0.58),
      envMapIntensity: 0.36,
    })
  );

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

  const seatMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b2048,
      metalness: 0.20,
      roughness: clampRoughness(0.76),
      envMapIntensity: 0.22,
    })
  );

  const coandaSlitMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xff3ea5,
      emissive: SPEC.accentColorHex,
      emissiveIntensity: clampEmissive(0.40),
      metalness: 0.30,
      roughness: clampRoughness(0.50),
      envMapIntensity: 0.22,
    })
  );

  const cushionGlowMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x7b6dff,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  const rampDeckMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2b223b,
      metalness: 0.66,
      roughness: clampRoughness(0.56),
      envMapIntensity: 0.38,
    })
  );

  const rampRailMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9f92c8,
      metalness: 0.78,
      roughness: clampRoughness(0.46),
      envMapIntensity: 0.44,
    })
  );

  const rampGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x45e8ff,
      emissive: 0x00d9ff,
      emissiveIntensity: clampEmissive(0.55),
      metalness: 0.25,
      roughness: clampRoughness(0.48),
      envMapIntensity: 0.20,
    })
  );

  // 3 shared non-blooming disco bumper rim materials pulled straight from CRAFT_SPECS.velvet_saucer.rimPalette
  const rimColors = SPEC.rimPalette; // [0xff3ea5, 0xffd166, 0x00f5ff]
  const discoLightMats: THREE.MeshStandardMaterial[] = [
    trackMat(
      new THREE.MeshStandardMaterial({
        color: rimColors[0],
        emissive: rimColors[0],
        emissiveIntensity: clampEmissive(0.52),
        metalness: 0.2,
        roughness: clampRoughness(0.46),
        envMapIntensity: 0.22,
      })
    ),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: rimColors[1],
        emissive: rimColors[1],
        emissiveIntensity: clampEmissive(0.48),
        metalness: 0.2,
        roughness: clampRoughness(0.46),
        envMapIntensity: 0.22,
      })
    ),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: rimColors[2],
        emissive: rimColors[2],
        emissiveIntensity: clampEmissive(0.50),
        metalness: 0.2,
        roughness: clampRoughness(0.46),
        envMapIntensity: 0.22,
      })
    ),
  ];

  // --- Upper & Lower Lenticular Saucer Hull Shells ---
  const upperLathePts = UPPER_HULL_PROFILE.map((p) => new THREE.Vector2(p.r, p.y));
  const upperShell = new THREE.Mesh(trackGeo(new THREE.LatheGeometry(upperLathePts, 48)), upperShellMat);
  upperShell.name = 'velvet_saucer_upper_shell';
  upperShell.castShadow = true;
  upperShell.receiveShadow = true;
  hullGroup.add(upperShell);

  const lowerLathePts = LOWER_HULL_PROFILE.map((p) => new THREE.Vector2(p.r, p.y));
  const lowerShell = new THREE.Mesh(trackGeo(new THREE.LatheGeometry(lowerLathePts, 48)), lowerShellMat);
  lowerShell.name = 'velvet_saucer_lower_shell';
  lowerShell.castShadow = true;
  lowerShell.receiveShadow = true;
  hullGroup.add(lowerShell);

  // Concentric accent trim rings & radial Coandă louver ribs (InstancedMesh = 1 draw call!)
  const midTrimRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(2.86, 0.032, 8, 48)),
    plumCollarMat
  );
  midTrimRing.rotation.x = Math.PI * 0.5;
  midTrimRing.position.y = 1.66;
  hullGroup.add(midTrimRing);

  const louverCount = 12;
  const louverGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.045, 0.72));
  const louverMesh = new THREE.InstancedMesh(louverGeo, plumCollarMat, louverCount);
  louverMesh.name = 'velvet_saucer_coanda_louvers';
  const dummy = new THREE.Object3D();
  for (let i = 0; i < louverCount; i++) {
    const a = (i / louverCount) * Math.PI * 2 + Math.PI / louverCount;
    dummy.position.set(Math.sin(a) * 3.88, 1.33, Math.cos(a) * 3.88);
    dummy.rotation.set(-0.34, a, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    louverMesh.setMatrixAt(i, dummy.matrix);
  }
  louverMesh.instanceMatrix.needsUpdate = true;
  hullGroup.add(louverMesh);

  // --- Disco Bumper Rim & 36 Alternating Magenta / Gold / Cyan Lights ---
  const bumperCore = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(SAUCER_OUTER_RADIUS - 0.10, 0.13, 12, 64)),
    darkBumperMat
  );
  bumperCore.name = 'velvet_saucer_disco_bumper';
  bumperCore.rotation.x = Math.PI * 0.5;
  bumperCore.scale.set(1, 1, 0.72);
  bumperCore.position.y = 0.99;
  hullGroup.add(bumperCore);

  const bumperLipTop = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(SAUCER_OUTER_RADIUS - 0.08, 0.028, 8, 64)),
    trimChromeMat
  );
  bumperLipTop.rotation.x = Math.PI * 0.5;
  bumperLipTop.position.y = 1.075;
  hullGroup.add(bumperLipTop);

  const bumperLipBot = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(SAUCER_OUTER_RADIUS - 0.08, 0.028, 8, 64)),
    trimChromeMat
  );
  bumperLipBot.rotation.x = Math.PI * 0.5;
  bumperLipBot.position.y = 0.905;
  hullGroup.add(bumperLipBot);

  const coandaSlitRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(SAUCER_OUTER_RADIUS - 0.16, 0.022, 8, 64)),
    coandaSlitMat
  );
  coandaSlitRing.rotation.x = Math.PI * 0.5;
  coandaSlitRing.position.y = 1.12;
  hullGroup.add(coandaSlitRing);

  const lightPodGeo = trackGeo(new THREE.SphereGeometry(0.082, 10, 8));
  const discoLightMeshes: THREE.InstancedMesh[] = [];
  const totalLights = DISCO_LIGHTS_PER_CHANNEL * 3;
  for (let ch = 0; ch < 3; ch++) {
    const inst = new THREE.InstancedMesh(lightPodGeo, discoLightMats[ch], DISCO_LIGHTS_PER_CHANNEL);
    inst.name = `velvet_saucer_disco_lights_ch${ch}`;
    for (let k = 0; k < DISCO_LIGHTS_PER_CHANNEL; k++) {
      const idx = k * 3 + ch;
      // Offset half-step so +Z ramp bay sits cleanly between adjacent light pods
      const ang = ((idx + 0.5) / totalLights) * Math.PI * 2;
      const rLight = SAUCER_OUTER_RADIUS - 0.015;
      dummy.position.set(Math.sin(ang) * rLight, 0.99, Math.cos(ang) * rLight);
      dummy.rotation.set(0, ang, 0);
      dummy.scale.set(1.25, 0.62, 0.68);
      dummy.updateMatrix();
      inst.setMatrixAt(k, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    discoLightMeshes.push(inst);
    hullGroup.add(inst);
  }

  // --- Lower Plenum Ring, 3 Landing Cushion Pads & Ground-Cushion Glow Halo ---
  const plenumRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(1.58, 0.09, 10, 32)),
    plumCollarMat
  );
  plenumRing.rotation.x = Math.PI * 0.5;
  plenumRing.position.y = 0.29;
  hullGroup.add(plenumRing);

  const landingPadsGroup = new THREE.Group();
  landingPadsGroup.name = 'velvet_saucer_landing_pads';
  const padFootGeo = trackGeo(new THREE.CylinderGeometry(0.32, 0.42, 0.24, 16));
  const padStrutGeo = trackGeo(new THREE.CylinderGeometry(0.11, 0.14, 0.26, 12));
  // 60°, 180°, 300° keep the +Z (0°) boarding ramp corridor completely clear
  for (let i = 0; i < 3; i++) {
    const a = (i * 2 + 1) * (Math.PI / 3);
    const padX = Math.sin(a) * 2.55;
    const padZ = Math.cos(a) * 2.55;
    const strut = new THREE.Mesh(padStrutGeo, plumCollarMat);
    strut.position.set(padX, 0.27, padZ);
    landingPadsGroup.add(strut);
    const foot = new THREE.Mesh(padFootGeo, darkBumperMat);
    foot.position.set(padX, 0.12, padZ);
    landingPadsGroup.add(foot);
  }
  hullGroup.add(landingPadsGroup);

  const cushionRingGeo = trackGeo(new THREE.RingGeometry(1.35, 3.65, 48));
  const cushionGlow = new THREE.Mesh(cushionRingGeo, cushionGlowMat);
  cushionGlow.name = 'velvet_saucer_ground_cushion_halo';
  cushionGlow.rotation.x = -Math.PI * 0.5;
  cushionGlow.position.y = 0.04;
  group.add(cushionGlow);

  // --- Dorsal Collar & Warm Violet Interior Cabin Tub ---
  const collarBase = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.56, 1.66, 0.24, 36, 1, true)),
    plumCollarMat
  );
  collarBase.position.y = 1.98;
  hullGroup.add(collarBase);

  const collarRim = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(1.44, 0.085, 10, 48)),
    trimChromeMat
  );
  collarRim.name = 'velvet_saucer_dorsal_collar';
  collarRim.rotation.x = Math.PI * 0.5;
  collarRim.position.y = 2.04;
  hullGroup.add(collarRim);

  // Interior recessed tub (visible whenever iris petals open)
  const cabinTub = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(1.26, 1.06, 1.24, 32, 1, true)),
    cabinWallMat
  );
  cabinTub.name = 'velvet_saucer_cabin_tub';
  cabinTub.position.y = 1.38;
  hullGroup.add(cabinTub);

  const cabinFloor = new THREE.Mesh(
    trackGeo(new THREE.CircleGeometry(1.08, 32)),
    plumCollarMat
  );
  cabinFloor.rotation.x = -Math.PI * 0.5;
  cabinFloor.position.y = 0.76;
  hullGroup.add(cabinFloor);

  const cabinInnerGlowRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(1.16, 0.042, 8, 36)),
    cabinGlowRingMat
  );
  cabinInnerGlowRing.name = 'velvet_saucer_cabin_glow_ring';
  cabinInnerGlowRing.rotation.x = Math.PI * 0.5;
  cabinInnerGlowRing.position.y = 1.62;
  hullGroup.add(cabinInnerGlowRing);

  const cabinFloorGlowRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.92, 0.032, 8, 32)),
    cabinGlowRingMat
  );
  cabinFloorGlowRing.rotation.x = Math.PI * 0.5;
  cabinFloorGlowRing.position.y = 0.80;
  hullGroup.add(cabinFloorGlowRing);

  // Interior Tier 2 cockpit seat & twin gimbal lever silhouettes (facing -Z)
  const seatGroup = new THREE.Group();
  seatGroup.position.set(0, 0.76, 0.08);
  const seatPan = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.56, 0.14, 0.52)), seatMat);
  seatPan.position.set(0, 0.12, -0.02);
  seatGroup.add(seatPan);
  const seatBack = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.52, 0.68, 0.14)), seatMat);
  seatBack.position.set(0, 0.46, 0.22);
  seatBack.rotation.x = -0.16;
  seatGroup.add(seatBack);
  const seatHead = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32, 0.20, 0.12)), plumCollarMat);
  seatHead.position.set(0, 0.86, 0.29);
  seatGroup.add(seatHead);
  const dashCowl = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.84, 0.22, 0.30)), darkBumperMat);
  dashCowl.position.set(0, 0.48, -0.68);
  seatGroup.add(dashCowl);
  const stickGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.024, 0.28, 8));
  const stickL = new THREE.Mesh(stickGeo, trimChromeMat);
  stickL.position.set(-0.28, 0.36, -0.34);
  stickL.rotation.x = -0.18;
  seatGroup.add(stickL);
  const stickR = new THREE.Mesh(stickGeo, trimChromeMat);
  stickR.position.set(0.28, 0.36, -0.34);
  stickR.rotation.x = -0.18;
  seatGroup.add(stickR);
  hullGroup.add(seatGroup);

  // --- Radial Dorsal Iris Hatch (6 articulated petal blades!) ---
  const irisGroup = new THREE.Group();
  irisGroup.name = 'velvet_saucer_iris_hatch';
  hullGroup.add(irisGroup);

  const sharedPetalGeo = trackGeo(buildIrisPetalGeometry());
  const sharedKnuckleGeo = trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 0.18, 10));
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
    // Microscopic axial stagger avoids Z-fighting across overlapping closed crescent blades
    slide.position.set(0, IRIS_HINGE_Y + (i % 2) * 0.016 + i * 0.004, IRIS_OPENING_RADIUS);
    mount.add(slide);
    irisPetalSlides.push(slide);

    const hinge = new THREE.Group();
    hinge.name = `velvet_saucer_iris_petal_${i}`;
    hinge.rotation.order = 'YXZ';
    const blade = new THREE.Mesh(sharedPetalGeo, irisPetalMat);
    blade.castShadow = true;
    blade.receiveShadow = true;
    hinge.add(blade);

    // Subtle radial spine accent rib on exterior face of each petal
    const rib = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.045, 0.025, 0.92)), trimChromeMat);
    rib.position.set(0, 0.24, -0.56);
    rib.rotation.x = 0.25;
    hinge.add(rib);

    slide.add(hinge);
    irisPetalHinges.push(hinge);
  }

  // --- Curved Upper Deck Boarding Guide Strips (exact contour hug from collar r=1.48 to lip r=4.34) ---
  const deckGuideShape = new THREE.Shape();
  const guideSamples = 14;
  const gZ0 = 1.48;
  const gZ1 = 4.34;
  for (let i = 0; i <= guideSamples; i++) {
    const z = lerp(gZ0, gZ1, i / guideSamples);
    const y = sampleUpperHullY(z) + 0.036;
    if (i === 0) deckGuideShape.moveTo(z, y);
    else deckGuideShape.lineTo(z, y);
  }
  for (let i = guideSamples; i >= 0; i--) {
    const z = lerp(gZ0, gZ1, i / guideSamples);
    const y = sampleUpperHullY(z) - 0.01;
    deckGuideShape.lineTo(z, y);
  }
  deckGuideShape.closePath();
  const deckGuideGeo = trackGeo(
    new THREE.ExtrudeGeometry(deckGuideShape, { depth: 0.048, bevelEnabled: false })
  );
  deckGuideGeo.translate(0, 0, -0.024);
  deckGuideGeo.rotateY(-Math.PI * 0.5);
  deckGuideGeo.computeVertexNormals();
  for (const side of [-1, 1]) {
    const guide = new THREE.Mesh(deckGuideGeo, rampGlowMat);
    guide.name = side < 0 ? 'velvet_saucer_deck_guide_left' : 'velvet_saucer_deck_guide_right';
    guide.position.x = side * (RAMP_WIDTH * 0.5 + 0.03);
    hullGroup.add(guide);
  }

  // Flush boarding threshold pad bridging the bumper rim lip onto the upper lenticular deck
  const thresholdPad = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(RAMP_WIDTH, 0.045, 0.34)),
    rampDeckMat
  );
  thresholdPad.name = 'velvet_saucer_boarding_threshold';
  thresholdPad.position.set(0, 1.09, 4.32);
  thresholdPad.rotation.x = 0.34;
  hullGroup.add(thresholdPad);

  // --- Lowered Curved Magnetic Boarding Ramp (+Z aft axis, 2 articulated segments) ---
  const rampRoot = new THREE.Group();
  rampRoot.name = 'velvet_saucer_boarding_ramp';
  hullGroup.add(rampRoot);

  const rampUpperPivot = new THREE.Group();
  rampUpperPivot.name = 'velvet_saucer_ramp_upper';
  rampUpperPivot.position.set(0, RAMP_UPPER_HINGE_Y_STOW, RAMP_UPPER_HINGE_Z_STOW);
  rampUpperPivot.rotation.x = RAMP_UPPER_ROT_STOW;
  rampRoot.add(rampUpperPivot);

  const upperDeckMesh = new THREE.Mesh(
    trackGeo(buildCurvedRampSegmentGeometry(RAMP_UPPER_LEN, RAMP_WIDTH, 0.06, 0.075)),
    rampDeckMat
  );
  rampUpperPivot.add(upperDeckMesh);

  const upperRailGeo = trackGeo(buildCurvedRampRailGeometry(RAMP_UPPER_LEN, 0.06, 0.085));
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(upperRailGeo, rampRailMat);
    rail.position.x = side * (RAMP_WIDTH * 0.5 + 0.025);
    rampUpperPivot.add(rail);
  }

  // Illuminated tread bars across upper ramp deck
  const treadGeo = trackGeo(new THREE.BoxGeometry(RAMP_WIDTH - 0.14, 0.016, 0.048));
  for (let i = 0; i < 4; i++) {
    const t = (i + 0.5) / 4;
    const tread = new THREE.Mesh(treadGeo, rampGlowMat);
    tread.position.set(0, Math.sin(t * Math.PI) * 0.06 + 0.012, t * RAMP_UPPER_LEN);
    rampUpperPivot.add(tread);
  }

  const rampLowerPivot = new THREE.Group();
  rampLowerPivot.name = 'velvet_saucer_ramp_lower';
  rampLowerPivot.position.set(0, 0, RAMP_LOWER_Z_STOW);
  rampLowerPivot.rotation.x = RAMP_LOWER_ROT_STOW;
  rampUpperPivot.add(rampLowerPivot);

  const lowerDeckMesh = new THREE.Mesh(
    trackGeo(buildCurvedRampSegmentGeometry(RAMP_LOWER_LEN, RAMP_WIDTH - 0.06, 0.04, 0.065)),
    rampDeckMat
  );
  rampLowerPivot.add(lowerDeckMesh);

  const lowerRailGeo = trackGeo(buildCurvedRampRailGeometry(RAMP_LOWER_LEN, 0.04, 0.07));
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(lowerRailGeo, rampRailMat);
    rail.position.x = side * (RAMP_WIDTH * 0.5 - 0.005);
    rampLowerPivot.add(rail);
  }

  for (let i = 0; i < 4; i++) {
    const t = (i + 0.5) / 4;
    const tread = new THREE.Mesh(treadGeo, rampGlowMat);
    tread.scale.x = 0.92;
    tread.position.set(0, Math.sin(t * Math.PI) * 0.04 + 0.012, t * RAMP_LOWER_LEN);
    rampLowerPivot.add(tread);
  }

  // Toe magnetic hover lip bar (visible contact indicator kissing ground/water)
  const rampToeGlow = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(RAMP_WIDTH - 0.08, 0.032, 0.08)),
    rampGlowMat
  );
  rampToeGlow.position.set(0, -0.01, RAMP_LOWER_LEN - 0.02);
  rampLowerPivot.add(rampToeGlow);

  // Batch static same-material sub-meshes while leaving iris petals, ramp pivots, and InstancedMeshes intact.
  const hullSkip = new Set<THREE.Object3D>([
    irisGroup,
    rampRoot,
    landingPadsGroup,
    louverMesh,
    ...discoLightMeshes,
  ]);
  batchStaticSubtree(hullGroup, hullSkip, trackGeo, 'velvet_hull');
  batchStaticSubtree(landingPadsGroup, new Set(), trackGeo, 'velvet_pads');
  batchStaticSubtree(rampUpperPivot, new Set([rampLowerPivot]), trackGeo, 'velvet_ramp_upper');
  batchStaticSubtree(rampLowerPivot, new Set(), trackGeo, 'velvet_ramp_lower');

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

  function applyArticulation(canopyRaw: number, rampRaw: number, onWater: boolean, simTime: number): void {
    const c = clamp(finiteOr(canopyRaw, 0), 0, 1);
    const r = clamp(finiteOr(rampRaw, 0), 0, 1);
    const t = finiteOr(simTime, 0);
    const waterMode = Boolean(onWater);

    // Ground-cushion subtle settle on land vs gentle buoyant bob on water
    if (waterMode) {
      hullGroup.position.y = WATER_HOVER_OFFSET_Y + Math.sin(t * 1.45) * 0.055;
      hullGroup.rotation.x = Math.sin(t * 0.92) * 0.016;
      hullGroup.rotation.z = Math.cos(t * 1.18) * 0.018;
      landingPadsGroup.position.y = 0.09; // slightly tucked over water cushion
    } else {
      hullGroup.position.y = Math.sin(t * 1.85) * 0.012;
      hullGroup.rotation.x = 0;
      hullGroup.rotation.z = 0;
      landingPadsGroup.position.y = 0;
    }

    // Ground-cushion halo gentle breath (never whiteout)
    const cushionScale = 1.0 + Math.sin(t * 2.2) * 0.025 + (waterMode ? 0.05 : 0);
    cushionGlow.scale.set(cushionScale, cushionScale, 1);
    cushionGlowMat.opacity = waterMode ? 0.28 + Math.sin(t * 2.6) * 0.05 : 0.16 + Math.sin(t * 2.0) * 0.03;

    // 6 radial dorsal iris petals pivot + tangential iris swirl + slide radially outward
    const easedC = smoothstep(0, 1, c);
    for (let i = 0; i < IRIS_PETAL_COUNT; i++) {
      const slide = irisPetalSlides[i];
      const hinge = irisPetalHinges[i];
      slide.position.z = IRIS_OPENING_RADIUS + easedC * 0.34;
      hinge.rotation.x = easedC * 1.18;
      hinge.rotation.y = easedC * 0.42;
    }

    // Warm violet interior cabin glow intensifies smoothly as iris opens
    cabinWallMat.emissiveIntensity = clampEmissive(0.12 + easedC * 0.50);
    cabinGlowRingMat.emissiveIntensity = clampEmissive(0.24 + easedC * 0.50);
    irisPetalMat.emissiveIntensity = clampEmissive(0.14 + easedC * 0.16);

    // Lowered curved magnetic boarding ramp telescoping & pitching outward/downward
    const easedR = smoothstep(0, 1, r);
    rampRoot.visible = easedR > 0.012;
    rampUpperPivot.position.set(
      0,
      lerp(RAMP_UPPER_HINGE_Y_STOW, RAMP_UPPER_HINGE_Y_OPEN, easedR),
      lerp(RAMP_UPPER_HINGE_Z_STOW, RAMP_UPPER_HINGE_Z_OPEN, easedR)
    );
    rampUpperPivot.rotation.x = lerp(RAMP_UPPER_ROT_STOW, RAMP_UPPER_ROT_OPEN, easedR);
    rampLowerPivot.position.z = lerp(RAMP_LOWER_Z_STOW, RAMP_LOWER_Z_OPEN, easedR);
    rampLowerPivot.rotation.x = lerp(RAMP_LOWER_ROT_STOW, RAMP_LOWER_ROT_OPEN, easedR);
    rampGlowMat.emissiveIntensity = clampEmissive(0.16 + easedR * 0.56);

    // Disco bumper rim alternating non-blooming light chase (strictly <= 0.78!)
    for (let ch = 0; ch < 3; ch++) {
      const phase = t * 2.8 - ch * ((Math.PI * 2) / 3);
      const pulse = 0.5 + 0.5 * Math.sin(phase);
      discoLightMats[ch].emissiveIntensity = clampEmissive(0.28 + pulse * 0.48);
    }
    coandaSlitMat.emissiveIntensity = clampEmissive(0.26 + 0.14 * Math.sin(t * 2.1));
  }

  const visual: CraftMountVisualLike = {
    group,

    updateTransition(state: BoardingTransitionState, _dt: number, simTime: number): void {
      if (disposed) return;
      const px = finiteOr(state.parkedCraftPos.x, 0);
      const py = finiteOr(state.parkedCraftPos.y, 0);
      const pz = finiteOr(state.parkedCraftPos.z, 0);
      const yaw = finiteOr(state.parkedCraftYaw, 0);
      group.position.set(px, py, pz);
      group.rotation.set(0, yaw, 0);
      applyArticulation(state.canopyOpen, state.rampDeploy, state.parkedOnWater, simTime);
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

    dispose(): void {
      if (disposed) return;
      disposed = true;
      louverMesh.dispose();
      for (let i = 0; i < discoLightMeshes.length; i++) {
        discoLightMeshes[i].dispose();
      }
      discoLightMeshes.length = 0;
      for (let i = 0; i < disposableGeometries.length; i++) {
        disposableGeometries[i].dispose();
      }
      disposableGeometries.length = 0;
      for (let i = 0; i < disposableMaterials.length; i++) {
        disposableMaterials[i].dispose();
      }
      disposableMaterials.length = 0;
      for (let i = 0; i < disposableTextures.length; i++) {
        disposableTextures[i].dispose();
      }
      disposableTextures.length = 0;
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
