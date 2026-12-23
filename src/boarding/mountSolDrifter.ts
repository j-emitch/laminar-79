import * as THREE from 'three';
import { getCockpitPbrMaps, type CockpitPbrLibrary } from '../cockpit/pbrTextures';
import { mergeStaticGeometries } from '../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import { clamp, lerp, smoothstep, type Vec3 } from '../sim/math';
import type { BoardingTransitionState, Pilot3DPoseKind } from '../sim/vehicleMode';

export interface CraftMountVisual {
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

export interface CraftMountSequence {
  visual: CraftMountVisual;
  durationSec: number;
  computeKeyframes(
    state: BoardingTransitionState,
    progress: number,
    out: BoardingTransitionState
  ): void;
}

// Transition duration & kinematic constants (single source of truth)
const MOUNT_DURATION_SEC = 1.1;
const CANOPY_MAX_OPEN_RAD = (52 * Math.PI) / 180; // Rearward-hinged 0° -> 52°
const CANOPY_HINGE_Y = 1.46;
const CANOPY_HINGE_Z = -0.02;

// Hydraulic actuator anchor points: sill bracket (fuselage frame) & canopy bracket (canopyPivot frame)
const STRUT_BASE_X = 0.54;
const STRUT_BASE_Y = 1.38;
const STRUT_BASE_Z = -0.34;
const STRUT_TOP_LOCAL_Y = 0.02;
const STRUT_TOP_LOCAL_Z = -0.82;

// Side folding boarding ladder geometry (port -X flank, forward of swept wing root)
const LADDER_HINGE_X = -0.88;
const LADDER_HINGE_Y = 1.18;
const LADDER_HINGE_Z = -1.18;
const LADDER_UPPER_LEN = 0.65;
const LADDER_LOWER_LEN = 0.62;
const LADDER_WIDTH = 0.44;
// Deployed angles (CCW around +Z): negative swings downward-left (-X, -Y)
const LADDER_UPPER_DEPLOY_ANG = -0.44; // dx = -0.277, dy = -0.588 -> elbow (-1.157, 0.592)
const LADDER_LOWER_DEPLOY_ANG = -0.40; // dx = -0.241, dy = -0.571 -> foot (-1.398, 0.021)
// Stowed angles tucked vertically inside the port cheek bay
const LADDER_UPPER_STOW_ANG = 0.08;
const LADDER_LOWER_STOW_ANG = 3.04;

// Disciplined PBR caps: ZERO whiteout bloom blobs
const MIN_ROUGHNESS = 0.44;
const MAX_EMISSIVE = 0.8;

// Keyframed pilot positions (craft-local coordinates, forward -Z, resting skids y = 0)
const SEAT_LOCAL_X = 0.0;
const SEAT_LOCAL_Y = 0.94;
const SEAT_LOCAL_Z = -0.78;

const SILL_APEX_X = -0.58;
const SILL_APEX_Y = 1.30;
const SILL_APEX_Z = -1.06;

const LADDER_TOP_X = -0.96;
const LADDER_TOP_Y = 1.04;
const LADDER_TOP_Z = -1.18;

const LADDER_FOOT_X = -1.46;
const LADDER_FOOT_Y = 0.02;
const LADDER_FOOT_Z = -1.18;

const STAND_SIDE_X = -2.55;
const STAND_SIDE_Y = 0.0;
const STAND_SIDE_Z = -1.32;

// Two-stage C1-continuous camera cubic Bezier control points (craft-local, zero-GC):
// Stage 1 (u in [0, CAM_U_JOIN]): exits straight out port over the sill, clearing the canopy pivot
//   AABB (x in [-0.74, 0.74]) by >= 0.43 m for all u in [0.05, 0.95] (land & water).
// Stage 2 (u in [CAM_U_JOIN, 1]): wide elevated port-side quarter arc framing the climbing pilot
//   and clearing swept wings & dorsal fin into the exact rear-quarter hero endpoint.
const CAM_U_JOIN = 0.25;
const CAM_JOIN_TAN_SCALE = (1 - CAM_U_JOIN) / CAM_U_JOIN; // exact C1 speed & tangent match at seam

const CAM_P0_X = 0.0;
const CAM_P0_Y = 1.66;
const CAM_P0_Z = -0.82;
const CAM_C1_X = -2.55;
const CAM_C1_Y = 2.4;
const CAM_C1_Z = -0.96;
const CAM_C2_X = -2.28;
const CAM_C2_Y = 2.7;
const CAM_C2_Z = -0.82;
const CAM_J_X = -2.52;
const CAM_J_Y = 2.76;
const CAM_J_Z = -0.62;
const CAM_Q1_X = CAM_J_X + (CAM_J_X - CAM_C2_X) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Y = CAM_J_Y + (CAM_J_Y - CAM_C2_Y) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Z = CAM_J_Z + (CAM_J_Z - CAM_C2_Z) * CAM_JOIN_TAN_SCALE;
const CAM_Q2_X = -4.55;
const CAM_Q2_Y = 2.84;
const CAM_Q2_Z = 0.92;
const CAM_P3_X = -3.55;
const CAM_P3_Y = 2.15;
const CAM_P3_Z = 3.12;

const LOOK_PAN_END_U = 0.06;
const LOOK_P0_X = 0.0;
const LOOK_P0_Y = 1.54;
const LOOK_P0_Z = -12.0;
const LOOK_J_X = -0.2;
const LOOK_J_Y = 1.58;
const LOOK_J_Z = -0.88;
const LOOK_M1_X = -0.78;
const LOOK_M1_Y = 1.48;
const LOOK_M1_Z = -1.14;
const LOOK_M2_X = -1.05;
const LOOK_M2_Y = 1.18;
const LOOK_M2_Z = -1.16;
const LOOK_P3_X = -1.42;
const LOOK_P3_Y = 1.02;
const LOOK_P3_Z = -0.95;

const TWO_PI = Math.PI * 2;

function safeFinite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return a + d * t;
}

function cubicBezier1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const it = 1 - t;
  const it2 = it * it;
  const t2 = t * t;
  return it2 * it * p0 + 3 * it2 * t * p1 + 3 * it * t2 * p2 + t2 * t * p3;
}

function writeCraftLocalToWorld(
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

/** Headless-safe lookup for shared cockpit PBR maps (never disposed by this module). */
function getSafePbrMaps(): CockpitPbrLibrary | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const probe = document.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d')) {
    return null;
  }
  return getCockpitPbrMaps();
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

interface LoftStation {
  z: number;
  pts: ReadonlyArray<readonly [number, number]>;
}

/**
 * Build a multi-station lofted BufferGeometry with deterministic outward normals.
 * When `closedRing` is true, vertices wrap around from the last point back to 0.
 * `reverseWinding` flips triangle orientation for open-top U-troughs or top arches.
 */
function buildLoftGeometry(
  stations: ReadonlyArray<LoftStation>,
  closedRing: boolean,
  reverseWinding: boolean,
  capStart = false,
  capEnd = false
): THREE.BufferGeometry {
  const numStations = stations.length;
  const ringLen = stations[0].pts.length;
  const segCount = closedRing ? ringLen : ringLen - 1;
  const stride = closedRing ? ringLen + 1 : ringLen;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < numStations; i++) {
    const st = stations[i];
    const vCoord = numStations > 1 ? i / (numStations - 1) : 0;
    for (let j = 0; j < stride; j++) {
      const pt = st.pts[j % ringLen];
      positions.push(pt[0], pt[1], st.z);
      uvs.push(j / segCount, vCoord);
    }
  }

  for (let i = 0; i < numStations - 1; i++) {
    const rowA = i * stride;
    const rowB = (i + 1) * stride;
    for (let j = 0; j < segCount; j++) {
      const a = rowA + j;
      const b = rowA + j + 1;
      const c = rowB + j + 1;
      const d = rowB + j;
      if (reverseWinding) {
        indices.push(a, c, b, a, d, c);
      } else {
        indices.push(a, b, c, a, c, d);
      }
    }
  }

  if (capStart && closedRing) {
    const st0 = stations[0];
    let cx = 0;
    let cy = 0;
    for (let j = 0; j < ringLen; j++) {
      cx += st0.pts[j][0];
      cy += st0.pts[j][1];
    }
    cx /= ringLen;
    cy /= ringLen;
    const centerIdx = positions.length / 3;
    positions.push(cx, cy, st0.z);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < ringLen; j++) {
      const jn = (j + 1) % ringLen;
      if (reverseWinding) {
        indices.push(centerIdx, j, jn);
      } else {
        indices.push(centerIdx, jn, j);
      }
    }
  }

  if (capEnd && closedRing) {
    const lastIdx = numStations - 1;
    const stE = stations[lastIdx];
    const base = lastIdx * stride;
    let cx = 0;
    let cy = 0;
    for (let j = 0; j < ringLen; j++) {
      cx += stE.pts[j][0];
      cy += stE.pts[j][1];
    }
    cx /= ringLen;
    cy /= ringLen;
    const centerIdx = positions.length / 3;
    positions.push(cx, cy, stE.z);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < ringLen; j++) {
      const jn = (j + 1) % ringLen;
      if (reverseWinding) {
        indices.push(centerIdx, base + jn, base + j);
      } else {
        indices.push(centerIdx, base + j, base + jn);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Generate a chined retro-1979 octagonal aerospace fuselage cross-section ring (CCW looking -Z). */
function chinedFuseRing(
  halfW: number,
  yBot: number,
  yMid: number,
  yTop: number,
  shoulderW: number,
  chineOut = 1.0
): ReadonlyArray<readonly [number, number]> {
  const bellyW = halfW * 0.58;
  const sideW = halfW * chineOut;
  const topW = shoulderW;
  const yBelly = yBot + (yMid - yBot) * 0.14;
  const ySh = yMid + (yTop - yMid) * 0.72;
  return [
    [sideW, yMid], // 0: right chine
    [topW, ySh], // 1: right upper shoulder
    [topW * 0.42, yTop], // 2: right crown
    [-topW * 0.42, yTop], // 3: left crown
    [-topW, ySh], // 4: left upper shoulder
    [-sideW, yMid], // 5: left chine
    [-bellyW, yBelly], // 6: left lower cheek
    [0, yBot], // 7: belly keel
    [bellyW, yBelly], // 8: right lower cheek
  ];
}

/** Open-top cockpit outer U-trough (right sill -> belly -> left sill). */
function cockpitOuterRing(
  halfW: number,
  yBot: number,
  yMid: number,
  ySill: number,
  sillW: number
): ReadonlyArray<readonly [number, number]> {
  const bellyW = halfW * 0.58;
  const yBelly = yBot + (yMid - yBot) * 0.18;
  return [
    [sillW, ySill],
    [halfW, yMid + 0.16],
    [halfW * 0.98, yMid - 0.1],
    [bellyW, yBelly],
    [0, yBot],
    [-bellyW, yBelly],
    [-halfW * 0.98, yMid - 0.1],
    [-halfW, yMid + 0.16],
    [-sillW, ySill],
  ];
}

/** Compute smooth keyframed boarding transition state into `out` (strictly zero-GC). */
export function computeSolDrifterKeyframes(
  state: BoardingTransitionState,
  progress: number,
  out: BoardingTransitionState
): void {
  // Read immutable source fields before writing `out` so callers may safely alias state === out
  const direction = state.direction;
  const fromMode = state.fromMode;
  const toMode = state.toMode;
  const p = clamp(safeFinite(progress, 0), 0, 1);
  // Symmetric reverse parameter u: 0 = seated & sealed cockpit, 1 = standing wing-side & open craft
  const u = direction === 'dismount' ? p : 1 - p;

  const px = safeFinite(state.parkedCraftPos.x, 0);
  const py = safeFinite(state.parkedCraftPos.y, 0);
  const pz = safeFinite(state.parkedCraftPos.z, 0);
  const yaw = safeFinite(state.parkedCraftYaw, 0);
  const onWater = Boolean(state.parkedOnWater);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  // Canopy hinges smoothly 0° -> 52° in the opening 6% on dismount and seals symmetrically on mount
  // so the cockpit opens clear before the camera exits/enters port-side.
  const canopyOpen = smoothstep(0.0, 0.06, u);
  // Ladder stays fully deployed while pilot clears the sill, folding smoothly right after
  const rampDeploy = smoothstep(0.06, 0.28, u);

  // Keyframed pilot position (craft-local), pose & yaw
  let lx = SEAT_LOCAL_X;
  let ly = SEAT_LOCAL_Y;
  let lz = SEAT_LOCAL_Z;
  let localYaw = 0;
  let pose: Pilot3DPoseKind = 'seated';

  if (u < 0.24) {
    // Settled inside cockpit tub while canopy begins hinging open / finishes sealing
    const t = smoothstep(0.0, 0.24, u);
    lx = SEAT_LOCAL_X;
    ly = lerp(SEAT_LOCAL_Y, SEAT_LOCAL_Y + 0.04, t);
    lz = SEAT_LOCAL_Z;
    localYaw = lerpAngle(0, -0.35, t);
    pose = 'seated';
  } else if (u < 0.42) {
    // Rising smoothly over port cockpit sill cutout onto upper boarding rung
    const t = smoothstep(0.24, 0.42, u);
    const it = 1 - t;
    lx = it * it * SEAT_LOCAL_X + 2 * it * t * SILL_APEX_X + t * t * LADDER_TOP_X;
    ly = it * it * (SEAT_LOCAL_Y + 0.04) + 2 * it * t * SILL_APEX_Y + t * t * LADDER_TOP_Y;
    lz = it * it * SEAT_LOCAL_Z + 2 * it * t * SILL_APEX_Z + t * t * LADDER_TOP_Z;
    localYaw = lerpAngle(-0.35, -Math.PI * 0.5, t);
    pose = 'boarding_climb';
  } else if (u < 0.72) {
    // Descending/climbing brushed-aluminum folding side ladder rungs
    const t = smoothstep(0.42, 0.72, u);
    lx = lerp(LADDER_TOP_X, LADDER_FOOT_X, t);
    // Gentle foot-step bounce matching rung spacing
    const stepCadence = Math.sin(t * Math.PI * 4) * 0.028 * (1 - Math.abs(t - 0.5) * 1.4);
    ly = lerp(LADDER_TOP_Y, onWater ? LADDER_FOOT_Y : 0.0, t) + Math.max(0, stepCadence);
    lz = lerp(LADDER_TOP_Z, LADDER_FOOT_Z, t);
    localYaw = -Math.PI * 0.5;
    pose = 'boarding_climb';
  } else {
    // Stepping clear out onto wing-side ground/water surface
    const t = smoothstep(0.72, 1.0, u);
    lx = lerp(LADDER_FOOT_X, STAND_SIDE_X, t);
    const baseFootY = onWater ? 0.02 : 0.0;
    ly = baseFootY + Math.abs(Math.sin(t * Math.PI * 2)) * 0.025;
    lz = lerp(LADDER_FOOT_Z, STAND_SIDE_Z, t);
    localYaw = lerpAngle(-Math.PI * 0.5, 0.25, smoothstep(0.76, 1.0, u));
    pose = 'standing_idle';
  }

  // Two-stage C1-continuous camera cubic Bezier sweep from cockpit eye <-> hero rear-quarter chase
  let camLX: number;
  let camLY: number;
  let camLZ: number;
  if (u <= CAM_U_JOIN) {
    const t = clamp(u / CAM_U_JOIN, 0, 1);
    camLX = cubicBezier1D(CAM_P0_X, CAM_C1_X, CAM_C2_X, CAM_J_X, t);
    camLY = cubicBezier1D(CAM_P0_Y, CAM_C1_Y, CAM_C2_Y, CAM_J_Y, t);
    camLZ = cubicBezier1D(CAM_P0_Z, CAM_C1_Z, CAM_C2_Z, CAM_J_Z, t);
  } else {
    const t = clamp((u - CAM_U_JOIN) / (1 - CAM_U_JOIN), 0, 1);
    camLX = cubicBezier1D(CAM_J_X, CAM_Q1_X, CAM_Q2_X, CAM_P3_X, t);
    camLY = cubicBezier1D(CAM_J_Y, CAM_Q1_Y, CAM_Q2_Y, CAM_P3_Y, t);
    camLZ = cubicBezier1D(CAM_J_Z, CAM_Q1_Z, CAM_Q2_Z, CAM_P3_Z, t);
  }

  // Pan quickly from forward windscreen sightline onto pilot torso, then track climb smoothly
  let lookLX: number;
  let lookLY: number;
  let lookLZ: number;
  if (u <= LOOK_PAN_END_U) {
    const pan = smoothstep(0.0, LOOK_PAN_END_U, u);
    lookLX = lerp(LOOK_P0_X, LOOK_J_X, pan);
    lookLY = lerp(LOOK_P0_Y, LOOK_J_Y, pan);
    lookLZ = lerp(LOOK_P0_Z, LOOK_J_Z, pan);
  } else {
    const extU = clamp((u - LOOK_PAN_END_U) / (1 - LOOK_PAN_END_U), 0, 1);
    lookLX = cubicBezier1D(LOOK_J_X, LOOK_M1_X, LOOK_M2_X, LOOK_P3_X, extU);
    lookLY = cubicBezier1D(LOOK_J_Y, LOOK_M1_Y, LOOK_M2_Y, LOOK_P3_Y, extU);
    lookLZ = cubicBezier1D(LOOK_J_Z, LOOK_M1_Z, LOOK_M2_Z, LOOK_P3_Z, extU);
  }

  out.active = p < 1;
  out.direction = direction;
  out.fromMode = fromMode;
  out.toMode = toMode;
  out.progress = p;
  out.durationSec = MOUNT_DURATION_SEC;
  out.craftTier = 'sol_drifter';
  out.canopyOpen = canopyOpen;
  out.rampDeploy = rampDeploy;
  out.pilotPose = pose;
  out.pilotYaw = yaw + localYaw;
  out.parkedCraftPos.x = px;
  out.parkedCraftPos.y = py;
  out.parkedCraftPos.z = pz;
  out.parkedCraftYaw = yaw;
  out.parkedOnWater = onWater;

  writeCraftLocalToWorld(px, py, pz, cosY, sinY, lx, ly, lz, out.pilotWorldPos);
  writeCraftLocalToWorld(px, py, pz, cosY, sinY, camLX, camLY, camLZ, out.cameraPos);
  writeCraftLocalToWorld(px, py, pz, cosY, sinY, lookLX, lookLY, lookLZ, out.cameraLookAt);
}

/**
 * Create the parked exterior Tier 1 MK-I `Sol-Drifter` retro-1979 delta skiff mount visual
 * plus its zero-GC 1.1 s mount/dismount choreography keyframer.
 */
export function createSolDrifterMount(): CraftMountSequence {
  const spec = CRAFT_SPECS.sol_drifter;
  const pbr = getSafePbrMaps();

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
    geometries.push(geo);
    return geo;
  };
  const trackMat = <T extends THREE.Material>(mat: T): T => {
    materials.push(mat);
    return mat;
  };

  // --- Disciplined Retro-1979 PBR Palette (roughness >= 0.44, emissiveIntensity <= 0.80) ---
  const alloyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xa2acb9,
      map: pbr ? pbr.brushedAluminum.map : null,
      roughnessMap: pbr ? pbr.brushedAluminum.roughnessMap : null,
      bumpMap: pbr ? pbr.brushedAluminum.bumpMap : null,
      bumpScale: 0.004,
      metalness: 0.72,
      roughness: Math.max(MIN_ROUGHNESS, 0.45),
      envMapIntensity: 0.56,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const wingAlloyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9ca7b6,
      map: pbr ? pbr.wingLivery.map : null,
      roughnessMap: pbr ? pbr.wingLivery.roughnessMap : null,
      bumpMap: pbr ? pbr.wingLivery.bumpMap : null,
      bumpScale: 0.0038,
      metalness: 0.7,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      envMapIntensity: 0.54,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const darkTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: spec.shellColorHex, // 0x222634
      map: pbr ? pbr.brushedAluminum.map : null,
      roughnessMap: pbr ? pbr.brushedAluminum.roughnessMap : null,
      metalness: 0.58,
      roughness: Math.max(MIN_ROUGHNESS, 0.5),
      envMapIntensity: 0.46,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const seamMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x161924,
      metalness: 0.48,
      roughness: Math.max(MIN_ROUGHNESS, 0.58),
      envMapIntensity: 0.36,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const rubberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1c22,
      map: pbr ? pbr.rubberGasket.map : null,
      roughnessMap: pbr ? pbr.rubberGasket.roughnessMap : null,
      metalness: 0.08,
      roughness: 0.86,
      envMapIntensity: 0.24,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const leatherMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2c2432,
      map: pbr ? pbr.stitchedLeather.map : null,
      roughnessMap: pbr ? pbr.stitchedLeather.roughnessMap : null,
      bumpMap: pbr ? pbr.stitchedLeather.bumpMap : null,
      bumpScale: 0.005,
      metalness: 0.08,
      roughness: 0.8,
      envMapIntensity: 0.28,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const seatFabricMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b3532,
      metalness: 0.05,
      roughness: 0.88,
      envMapIntensity: 0.22,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const goldAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: spec.secondaryColorHex, // 0xffd166
      metalness: 0.68,
      roughness: Math.max(MIN_ROUGHNESS, 0.45),
      envMapIntensity: 0.5,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const cyanStripeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x16a8b8,
      metalness: 0.35,
      roughness: Math.max(MIN_ROUGHNESS, 0.48),
      envMapIntensity: 0.42,
      emissive: spec.accentColorHex,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.38),
    })
  );

  const canopyGlassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: spec.canopyTintHex, // 0x28627a
      metalness: 0.14,
      roughness: Math.max(MIN_ROUGHNESS, 0.44),
      clearcoat: 0.52,
      clearcoatRoughness: Math.max(MIN_ROUGHNESS, 0.44),
      iridescence: 0.68,
      iridescenceIOR: 1.4,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 0.58,
      emissive: 0x0e2a38,
      emissiveIntensity: 0.14,
    })
  );

  const navRedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc82c2c,
      metalness: 0.15,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      emissive: 0xe03232,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.76),
    })
  );

  const navGreenMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x24a85a,
      metalness: 0.15,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      emissive: 0x28c864,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.76),
    })
  );

  const amberLightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdca03a,
      metalness: 0.12,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      emissive: 0xffb340,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.78),
    })
  );

  const strobeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd8b458,
      metalness: 0.1,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      emissive: 0xffcc60,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.62),
    })
  );

  const crtGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x102826,
      metalness: 0.1,
      roughness: Math.max(MIN_ROUGHNESS, 0.52),
      emissive: 0x20c89a,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.56),
    })
  );

  const exhaustGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262028,
      metalness: 0.62,
      roughness: Math.max(MIN_ROUGHNESS, 0.54),
      emissive: 0x3b8ea8,
      emissiveIntensity: Math.min(MAX_EMISSIVE, 0.28),
    })
  );

  const lightPoolMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffb44c,
      transparent: true,
      opacity: 0.11,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  const floatPadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3c4c5c,
      metalness: 0.22,
      roughness: Math.max(MIN_ROUGHNESS, 0.68),
      envMapIntensity: 0.34,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  // --- Root Hierarchy ---
  const group = new THREE.Group();
  group.name = 'mount_sol_drifter_root';

  const parkedRoot = new THREE.Group();
  parkedRoot.name = 'sol_drifter_parked_body';
  group.add(parkedRoot);

  // =========================================================================
  // 1. Sculpted Retro-1979 Fuselage (Hollow Open-Top Cockpit Bay!)
  // =========================================================================
  const fuseGroup = new THREE.Group();
  fuseGroup.name = 'sol_drifter_fuselage';
  parkedRoot.add(fuseGroup);

  // Forward lofted nose-to-glareshield hull (z = -3.72 .. -1.80)
  const fwdHullGeo = trackGeo(
    buildLoftGeometry(
      [
        { z: -3.72, pts: chinedFuseRing(0.24, 0.88, 1.0, 1.14, 0.16, 1.02) },
        { z: -3.22, pts: chinedFuseRing(0.46, 0.74, 0.98, 1.26, 0.34, 1.05) },
        { z: -2.52, pts: chinedFuseRing(0.72, 0.64, 1.0, 1.38, 0.56, 1.06) },
        { z: -1.8, pts: chinedFuseRing(0.9, 0.58, 1.04, 1.46, 0.7, 1.04) },
      ],
      true,
      false,
      true,
      true
    )
  );
  const fwdHullMesh = new THREE.Mesh(fwdHullGeo, alloyMat);
  fwdHullMesh.castShadow = true;
  fwdHullMesh.receiveShadow = true;
  fuseGroup.add(fwdHullMesh);

  // Anodized dark nose radome cone + slender pitot boom (-4.55 .. -3.70)
  const radomeGeo = trackGeo(new THREE.ConeGeometry(0.24, 0.58, 12));
  radomeGeo.rotateX(-Math.PI * 0.5);
  const radomeMesh = new THREE.Mesh(radomeGeo, darkTrimMat);
  radomeMesh.position.set(0, 1.0, -4.0);
  radomeMesh.scale.set(1.0, 0.68, 1.0);
  radomeMesh.castShadow = true;
  radomeMesh.receiveShadow = true;
  fuseGroup.add(radomeMesh);

  const pitotGeo = trackGeo(new THREE.CylinderGeometry(0.008, 0.022, 0.36, 8));
  pitotGeo.rotateX(-Math.PI * 0.5);
  const pitotMesh = new THREE.Mesh(pitotGeo, seamMat);
  pitotMesh.position.set(0, 1.0, -4.42);
  fuseGroup.add(pitotMesh);

  // Hollow open-top cockpit outer cheek trough (z = -1.80 .. -0.02)
  // Notice port (-X) sill dips smoothly at the boarding bay (-1.45..-0.90) for authentic entry cutout
  const cockpitOuterGeo = trackGeo(
    buildLoftGeometry(
      [
        { z: -1.8, pts: cockpitOuterRing(0.9, 0.58, 1.04, 1.46, 0.56) },
        { z: -1.18, pts: cockpitOuterRing(0.94, 0.56, 1.04, 1.39, 0.58) },
        { z: -0.62, pts: cockpitOuterRing(0.97, 0.56, 1.04, 1.44, 0.56) },
        { z: -0.02, pts: cockpitOuterRing(1.0, 0.57, 1.04, 1.46, 0.52) },
      ],
      false,
      true
    )
  );
  const cockpitOuterMesh = new THREE.Mesh(cockpitOuterGeo, alloyMat);
  cockpitOuterMesh.castShadow = true;
  cockpitOuterMesh.receiveShadow = true;
  fuseGroup.add(cockpitOuterMesh);

  // Aft dorsal spine & twin-engine tail fuselage (z = -0.02 .. +3.68)
  const aftHullGeo = trackGeo(
    buildLoftGeometry(
      [
        { z: -0.02, pts: chinedFuseRing(1.0, 0.57, 1.04, 1.46, 0.58, 1.02) },
        { z: 0.45, pts: chinedFuseRing(1.02, 0.58, 1.04, 1.72, 0.54, 1.03) },
        { z: 1.4, pts: chinedFuseRing(1.01, 0.6, 1.02, 1.56, 0.52, 1.02) },
        { z: 2.6, pts: chinedFuseRing(0.95, 0.63, 1.0, 1.38, 0.52, 1.0) },
        { z: 3.68, pts: chinedFuseRing(0.84, 0.68, 0.99, 1.28, 0.5, 0.98) },
      ],
      true,
      false,
      true,
      true
    )
  );
  const aftHullMesh = new THREE.Mesh(aftHullGeo, alloyMat);
  aftHullMesh.castShadow = true;
  aftHullMesh.receiveShadow = true;
  fuseGroup.add(aftHullMesh);

  // Crisp nose livery stripes (cyan + gold retro-1979 flank chevrons)
  const noseStripeGeo = trackGeo(new THREE.BoxGeometry(0.024, 0.065, 1.48));
  const noseGoldGeo = trackGeo(new THREE.BoxGeometry(0.022, 0.036, 1.26));
  const noseSeamGeo = trackGeo(new THREE.BoxGeometry(0.02, 0.018, 1.8));
  for (const side of [-1, 1] as const) {
    const cyan = new THREE.Mesh(noseStripeGeo, cyanStripeMat);
    cyan.position.set(side * 0.72, 1.15, -2.56);
    cyan.rotation.y = side * -0.22;
    const gold = new THREE.Mesh(noseGoldGeo, goldAccentMat);
    gold.position.set(side * 0.71, 1.08, -2.52);
    gold.rotation.y = side * -0.22;
    const seam = new THREE.Mesh(noseSeamGeo, seamMat);
    seam.position.set(side * 0.78, 0.96, -2.25);
    seam.rotation.y = side * -0.2;
    fuseGroup.add(cyan, gold, seam);
  }

  // Top fuselage spine dark anodized anti-glare strip in front of windscreen
  const antiGlareGeo = trackGeo(new THREE.BoxGeometry(0.68, 0.026, 1.38));
  const antiGlare = new THREE.Mesh(antiGlareGeo, darkTrimMat);
  antiGlare.position.set(0, 1.39, -2.42);
  antiGlare.rotation.x = -0.14;
  fuseGroup.add(antiGlare);

  // Recessed dark boarding-step pocket on port cheek (-X)
  const pocketGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.78, 0.62));
  const pocketMesh = new THREE.Mesh(pocketGeo, seamMat);
  pocketMesh.position.set(-0.88, 0.88, LADDER_HINGE_Z);
  fuseGroup.add(pocketMesh);

  // =========================================================================
  // 2. Interior Cockpit Seat Tub (clearly revealed when canopy hinges open!)
  // =========================================================================
  const interiorGroup = new THREE.Group();
  interiorGroup.name = 'sol_drifter_cockpit_interior';
  parkedRoot.add(interiorGroup);

  const floorGeo = trackGeo(new THREE.BoxGeometry(1.14, 0.08, 1.78));
  const floorMesh = new THREE.Mesh(floorGeo, seamMat);
  floorMesh.position.set(0, 0.78, -0.92);
  floorMesh.receiveShadow = true;
  interiorGroup.add(floorMesh);

  // Inner cockpit walls closing left/right cavity down to floor + rolled sill rims
  const innerWallGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.64, 1.76));
  const sillCapGeo = trackGeo(new THREE.CapsuleGeometry(0.048, 1.66, 5, 8));
  sillCapGeo.rotateX(Math.PI * 0.5);
  for (const side of [-1, 1] as const) {
    const wall = new THREE.Mesh(innerWallGeo, darkTrimMat);
    wall.position.set(side * 0.56, 1.1, -0.92);
    const sill = new THREE.Mesh(sillCapGeo, leatherMat);
    sill.position.set(side * 0.58, side < 0 ? 1.4 : 1.44, -0.92);
    interiorGroup.add(wall, sill);
  }

  // Forward cockpit glareshield bulkhead + analog/CRT console brow
  const bulkheadFwdGeo = trackGeo(new THREE.BoxGeometry(1.18, 0.7, 0.18));
  const bulkheadFwd = new THREE.Mesh(bulkheadFwdGeo, darkTrimMat);
  bulkheadFwd.position.set(0, 1.12, -1.78);
  interiorGroup.add(bulkheadFwd);

  const dashBrowGeo = trackGeo(new THREE.BoxGeometry(1.12, 0.1, 0.42));
  const dashBrow = new THREE.Mesh(dashBrowGeo, leatherMat);
  dashBrow.position.set(0, 1.42, -1.62);
  interiorGroup.add(dashBrow);

  const crtBezelGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.2, 0.08));
  const crtBezel = new THREE.Mesh(crtBezelGeo, seamMat);
  crtBezel.position.set(0, 1.24, -1.56);
  crtBezel.rotation.x = -0.18;
  const crtFaceGeo = trackGeo(new THREE.PlaneGeometry(0.25, 0.15));
  const crtFace = new THREE.Mesh(crtFaceGeo, crtGlowMat);
  crtFace.position.set(0, 1.248, -1.516);
  crtFace.rotation.x = -0.18;
  interiorGroup.add(crtBezel, crtFace);

  // Side consoles + miniature throttle quadrant handle (port side)
  const sideConsoleGeo = trackGeo(new THREE.BoxGeometry(0.22, 0.28, 1.26));
  for (const side of [-1, 1] as const) {
    const consoleMesh = new THREE.Mesh(sideConsoleGeo, darkTrimMat);
    consoleMesh.position.set(side * 0.45, 0.94, -1.0);
    interiorGroup.add(consoleMesh);
  }
  const throttleStemGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.16, 0.04));
  const throttleStem = new THREE.Mesh(throttleStemGeo, alloyMat);
  throttleStem.position.set(-0.44, 1.14, -1.16);
  throttleStem.rotation.x = -0.22;
  const throttleGripGeo = trackGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.1, 8));
  throttleGripGeo.rotateZ(Math.PI * 0.5);
  const throttleGrip = new THREE.Mesh(throttleGripGeo, leatherMat);
  throttleGrip.position.set(-0.44, 1.22, -1.18);
  interiorGroup.add(throttleStem, throttleGrip);

  // Ram-horn control yoke column
  const yokeColGeo = trackGeo(new THREE.CylinderGeometry(0.028, 0.034, 0.48, 8));
  const yokeCol = new THREE.Mesh(yokeColGeo, seamMat);
  yokeCol.position.set(0, 1.0, -1.4);
  yokeCol.rotation.x = 0.28;
  const yokeBarGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.036, 0.034));
  const yokeBar = new THREE.Mesh(yokeBarGeo, alloyMat);
  yokeBar.position.set(0, 1.18, -1.32);
  const yokeHornGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.02, 0.14, 8));
  const yokeL = new THREE.Mesh(yokeHornGeo, leatherMat);
  yokeL.position.set(-0.14, 1.23, -1.31);
  yokeL.rotation.z = 0.16;
  const yokeR = new THREE.Mesh(yokeHornGeo, leatherMat);
  yokeR.position.set(0.14, 1.23, -1.31);
  yokeR.rotation.z = -0.16;
  interiorGroup.add(yokeCol, yokeBar, yokeL, yokeR);

  // Contoured Ejection Seat Tub (seat pan y = 0.94, backrest, bolsters, headrest, harness)
  const seatPanGeo = trackGeo(new THREE.BoxGeometry(0.48, 0.14, 0.52));
  const seatPan = new THREE.Mesh(seatPanGeo, seatFabricMat);
  seatPan.position.set(0, 0.89, -0.78);
  seatPan.castShadow = true;
  seatPan.receiveShadow = true;

  const seatBackGeo = trackGeo(new THREE.BoxGeometry(0.46, 0.72, 0.12));
  const seatBack = new THREE.Mesh(seatBackGeo, seatFabricMat);
  seatBack.position.set(0, 1.28, -0.5);
  seatBack.rotation.x = -0.22;
  seatBack.castShadow = true;

  const seatShellGeo = trackGeo(new THREE.BoxGeometry(0.54, 0.78, 0.08));
  const seatShell = new THREE.Mesh(seatShellGeo, darkTrimMat);
  seatShell.position.set(0, 1.28, -0.42);
  seatShell.rotation.x = -0.22;

  const headrestGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.24, 0.16));
  const headrest = new THREE.Mesh(headrestGeo, leatherMat);
  headrest.position.set(0, 1.66, -0.38);
  headrest.rotation.x = -0.12;

  const bolsterGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.56, 0.24));
  const harnessGeo = trackGeo(new THREE.BoxGeometry(0.055, 0.52, 0.02));
  for (const side of [-1, 1] as const) {
    const bolster = new THREE.Mesh(bolsterGeo, darkTrimMat);
    bolster.position.set(side * 0.25, 1.2, -0.54);
    bolster.rotation.x = -0.22;
    const strap = new THREE.Mesh(harnessGeo, goldAccentMat);
    strap.position.set(side * 0.12, 1.32, -0.56);
    strap.rotation.x = -0.22;
    strap.rotation.z = side * 0.08;
    interiorGroup.add(bolster, strap);
  }
  const ejectPullGeo = trackGeo(new THREE.TorusGeometry(0.042, 0.011, 6, 12));
  const ejectPull = new THREE.Mesh(ejectPullGeo, amberLightMat);
  ejectPull.position.set(0, 0.96, -1.03);
  ejectPull.rotation.x = 0.65;
  interiorGroup.add(seatPan, seatBack, seatShell, headrest, ejectPull);

  // =========================================================================
  // 3. Rearward-Hinged Tinted Bubble Canopy (0° -> 52°) + Hydraulic Struts
  // =========================================================================
  const canopyPivot = new THREE.Group();
  canopyPivot.name = 'sol_drifter_canopy_pivot';
  canopyPivot.position.set(0, CANOPY_HINGE_Y, CANOPY_HINGE_Z);
  parkedRoot.add(canopyPivot);

  // Smooth teardrop canopy shell built from arched cross-sections (hinge-local z = -1.78 .. 0.00)
  const canopyStations: LoftStation[] = [];
  const archSegs = 12;
  const canopyLenSegs = 9;
  for (let i = 0; i <= canopyLenSegs; i++) {
    const s = i / canopyLenSegs;
    const z = -1.78 + s * 1.78;
    // Bulges smoothly over pilot helmet (peak near s = 0.54) and tapers cleanly into bow & spine
    const env = Math.sin(Math.pow(s, 0.82) * Math.PI);
    const halfW = 0.12 + env * 0.45 + s * 0.3;
    const archH = 0.06 + Math.sin(Math.pow(s, 0.78) * Math.PI) * 0.56 + s * 0.14;
    const pts: Array<[number, number]> = [];
    for (let j = 0; j <= archSegs; j++) {
      const a = Math.PI - (j / archSegs) * Math.PI; // -X -> +Y -> +X
      pts.push([Math.cos(a) * halfW, Math.sin(a) * archH]);
    }
    canopyStations.push({ z, pts });
  }
  const canopyShellGeo = trackGeo(buildLoftGeometry(canopyStations, false, true));
  const canopyShellMesh = new THREE.Mesh(canopyShellGeo, canopyGlassMat);
  canopyShellMesh.renderOrder = 3;
  canopyPivot.add(canopyShellMesh);

  // Brushed-alloy canopy sill rail frame + retro mid-arch bow hoop + hinge knuckles
  const frameCurvePts: THREE.Vector3[] = [];
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const side = sideIdx === 0 ? -1 : 1;
    for (let i = 0; i <= 8; i++) {
      const s = i / 8;
      const z = -1.78 + s * 1.78;
      const env = Math.sin(Math.pow(s, 0.82) * Math.PI);
      const halfW = 0.12 + env * 0.45 + s * 0.3;
      frameCurvePts.push(new THREE.Vector3(side * halfW, 0.01, z));
    }
    const sideRailCurve = new THREE.CatmullRomCurve3(frameCurvePts.slice());
    frameCurvePts.length = 0;
    const sideRailGeo = trackGeo(new THREE.TubeGeometry(sideRailCurve, 18, 0.028, 7, false));
    const sideRail = new THREE.Mesh(sideRailGeo, alloyMat);
    sideRail.castShadow = true;
    canopyPivot.add(sideRail);
  }

  // Windscreen forward bow hoop & mid-bubble reinforcement arch
  for (const sBow of [0.28, 0.66, 0.96]) {
    const zBow = -1.78 + sBow * 1.78;
    const env = Math.sin(Math.pow(sBow, 0.82) * Math.PI);
    const hw = 0.12 + env * 0.45 + sBow * 0.3;
    const ah = 0.06 + Math.sin(Math.pow(sBow, 0.78) * Math.PI) * 0.56 + sBow * 0.14;
    const bowPts: THREE.Vector3[] = [];
    for (let j = 0; j <= 10; j++) {
      const a = Math.PI - (j / 10) * Math.PI;
      bowPts.push(new THREE.Vector3(Math.cos(a) * (hw + 0.01), Math.sin(a) * (ah + 0.01), zBow));
    }
    const bowCurve = new THREE.CatmullRomCurve3(bowPts);
    const bowGeo = trackGeo(new THREE.TubeGeometry(bowCurve, 16, sBow > 0.9 ? 0.036 : 0.022, 6, false));
    const bowMesh = new THREE.Mesh(bowGeo, darkTrimMat);
    bowMesh.castShadow = true;
    canopyPivot.add(bowMesh);
  }

  // Twin rear canopy hinge knuckles connecting smoothly to dorsal spine
  const knuckleGeo = trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.14, 8));
  knuckleGeo.rotateZ(Math.PI * 0.5);
  for (const side of [-1, 1] as const) {
    const knuckle = new THREE.Mesh(knuckleGeo, seamMat);
    knuckle.position.set(side * 0.36, 0.02, 0.0);
    canopyPivot.add(knuckle);
  }

  // Twin telescoping hydraulic canopy actuator struts (updated zero-GC on canopyOpen)
  const strutCylGeo = trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 1, 7));
  const strutMeshes: THREE.Mesh[] = [];
  for (const side of [-1, 1] as const) {
    const strut = new THREE.Mesh(strutCylGeo, alloyMat);
    strut.name = side < 0 ? 'canopy_strut_port' : 'canopy_strut_stbd';
    parkedRoot.add(strut);
    strutMeshes.push(strut);
  }

  // =========================================================================
  // 4. Deployable Folding Brushed-Aluminum Side Boarding Ladder (port -X)
  // =========================================================================
  const ladderHatchPivot = new THREE.Group();
  ladderHatchPivot.name = 'sol_drifter_ladder_hatch';
  ladderHatchPivot.position.set(-0.91, 0.5, LADDER_HINGE_Z);
  parkedRoot.add(ladderHatchPivot);

  const hatchGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.72, 0.6));
  const hatchMesh = new THREE.Mesh(hatchGeo, alloyMat);
  hatchMesh.position.set(0, 0.36, 0);
  hatchMesh.castShadow = true;
  ladderHatchPivot.add(hatchMesh);

  const ladderUpperPivot = new THREE.Group();
  ladderUpperPivot.name = 'sol_drifter_ladder_upper';
  ladderUpperPivot.position.set(LADDER_HINGE_X, LADDER_HINGE_Y, LADDER_HINGE_Z);
  parkedRoot.add(ladderUpperPivot);

  const upperRailGeo = trackGeo(new THREE.BoxGeometry(0.034, LADDER_UPPER_LEN, 0.042));
  const upperHandrailGeo = trackGeo(new THREE.CylinderGeometry(0.011, 0.011, LADDER_UPPER_LEN, 6));
  for (const sz of [-1, 1] as const) {
    const rail = new THREE.Mesh(upperRailGeo, alloyMat);
    rail.position.set(0, -LADDER_UPPER_LEN * 0.5, sz * LADDER_WIDTH * 0.5);
    rail.castShadow = true;
    const grab = new THREE.Mesh(upperHandrailGeo, darkTrimMat);
    grab.position.set(0.055, -LADDER_UPPER_LEN * 0.5, sz * (LADDER_WIDTH * 0.5 + 0.015));
    ladderUpperPivot.add(rail, grab);
  }

  const ladderLowerPivot = new THREE.Group();
  ladderLowerPivot.name = 'sol_drifter_ladder_lower';
  ladderLowerPivot.position.set(0, -LADDER_UPPER_LEN, 0);
  ladderUpperPivot.add(ladderLowerPivot);

  const lowerRailGeo = trackGeo(new THREE.BoxGeometry(0.032, LADDER_LOWER_LEN, 0.038));
  const footPadGeo = trackGeo(new THREE.BoxGeometry(0.09, 0.026, 0.08));
  for (const sz of [-1, 1] as const) {
    const rail = new THREE.Mesh(lowerRailGeo, alloyMat);
    rail.position.set(0, -LADDER_LOWER_LEN * 0.5, sz * LADDER_WIDTH * 0.5);
    rail.castShadow = true;
    const foot = new THREE.Mesh(footPadGeo, rubberMat);
    foot.position.set(0, -LADDER_LOWER_LEN + 0.01, sz * LADDER_WIDTH * 0.5);
    ladderLowerPivot.add(rail, foot);
  }

  // 4 auto-leveling brushed-aluminum anti-slip steps + restrained amber safety trim strips
  const rungTreadGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.024, LADDER_WIDTH));
  const rungGripGeo = trackGeo(new THREE.BoxGeometry(0.09, 0.008, LADDER_WIDTH - 0.04));
  const rungEdgeGeo = trackGeo(new THREE.BoxGeometry(0.014, 0.014, LADDER_WIDTH - 0.06));
  const upperRungs: THREE.Group[] = [];
  const lowerRungs: THREE.Group[] = [];

  for (const frac of [0.34, 0.8]) {
    const rung = new THREE.Group();
    rung.position.set(0, -LADDER_UPPER_LEN * frac, 0);
    const tread = new THREE.Mesh(rungTreadGeo, alloyMat);
    const grip = new THREE.Mesh(rungGripGeo, seamMat);
    grip.position.y = 0.015;
    const edge = new THREE.Mesh(rungEdgeGeo, amberLightMat);
    edge.position.set(-0.052, 0.006, 0);
    rung.add(tread, grip, edge);
    ladderUpperPivot.add(rung);
    upperRungs.push(rung);
  }

  for (const frac of [0.28, 0.72]) {
    const rung = new THREE.Group();
    rung.position.set(0, -LADDER_LOWER_LEN * frac, 0);
    const tread = new THREE.Mesh(rungTreadGeo, alloyMat);
    const grip = new THREE.Mesh(rungGripGeo, seamMat);
    grip.position.y = 0.015;
    const edge = new THREE.Mesh(rungEdgeGeo, amberLightMat);
    edge.position.set(-0.052, 0.006, 0);
    rung.add(tread, grip, edge);
    ladderLowerPivot.add(rung);
    lowerRungs.push(rung);
  }

  // =========================================================================
  // 5. Swept Delta Wings (10.2 m span matching CRAFT_SPECS) + Wingtip Nav LEDs
  // =========================================================================
  const wingGroup = new THREE.Group();
  wingGroup.name = 'sol_drifter_wings';
  parkedRoot.add(wingGroup);

  const tipPodGeo = trackGeo(new THREE.CapsuleGeometry(0.064, 0.72, 6, 10));
  tipPodGeo.rotateX(Math.PI * 0.5);
  const navLensGeo = trackGeo(new THREE.SphereGeometry(0.052, 10, 8));
  const navBezelGeo = trackGeo(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 8));
  navBezelGeo.rotateX(Math.PI * 0.5);
  const wingFenceGeo = trackGeo(new THREE.BoxGeometry(0.03, 0.16, 1.38));
  const canoeGeo = trackGeo(new THREE.CapsuleGeometry(0.045, 0.62, 5, 8));
  canoeGeo.rotateX(Math.PI * 0.5);
  const wingStripeGeo = trackGeo(new THREE.BoxGeometry(3.85, 0.016, 0.14));
  const wingGoldStripeGeo = trackGeo(new THREE.BoxGeometry(3.65, 0.016, 0.075));
  const aileronSeamGeo = trackGeo(new THREE.BoxGeometry(3.68, 0.014, 0.022));
  const wingletGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.42, 0.56));

  for (const side of [-1, 1] as const) {
    const halfWingPivot = new THREE.Group();
    halfWingPivot.position.set(side * 0.92, 0.96, 0.0);
    halfWingPivot.rotation.z = side * 0.058; // Crisp laminar dihedral (~3.3°)
    wingGroup.add(halfWingPivot);

    // Extruded swept delta planform (root x=0 -> tip x=4.10 -> world |x| = 5.02 m, pods ±5.10 m)
    const shape = new THREE.Shape();
    shape.moveTo(0, -0.78); // Root leading edge (clear of boarding ladder at z = -1.18!)
    shape.lineTo(side * 4.1, 1.24); // Swept tip leading edge
    shape.lineTo(side * 4.08, 2.02); // Tip trailing edge
    shape.lineTo(0, 2.68); // Root trailing edge
    shape.closePath();

    const wingGeo = trackGeo(
      new THREE.ExtrudeGeometry(shape, {
        depth: 0.11,
        bevelEnabled: true,
        bevelThickness: 0.034,
        bevelSize: 0.038,
        bevelSegments: 2,
      })
    );
    wingGeo.rotateX(Math.PI * 0.5);
    const wingMesh = new THREE.Mesh(wingGeo, wingAlloyMat);
    wingMesh.castShadow = true;
    wingMesh.receiveShadow = true;
    halfWingPivot.add(wingMesh);

    // Leading-edge dark anodized slat strip
    const leCurve = new THREE.LineCurve3(
      new THREE.Vector3(0, -0.055, -0.78),
      new THREE.Vector3(side * 4.1, -0.055, 1.24)
    );
    const leGeo = trackGeo(new THREE.TubeGeometry(leCurve, 4, 0.052, 6, false));
    const leStrip = new THREE.Mesh(leGeo, darkTrimMat);
    leStrip.castShadow = true;
    halfWingPivot.add(leStrip);

    // Retro-1979 cyan & gold wing chord livery stripes
    const cyanWing = new THREE.Mesh(wingStripeGeo, cyanStripeMat);
    cyanWing.position.set(side * 2.0, 0.036, 1.15);
    cyanWing.rotation.y = side * -0.4;
    const goldWing = new THREE.Mesh(wingGoldStripeGeo, goldAccentMat);
    goldWing.position.set(side * 2.05, 0.036, 1.32);
    goldWing.rotation.y = side * -0.4;
    const aileronSeam = new THREE.Mesh(aileronSeamGeo, seamMat);
    aileronSeam.position.set(side * 1.98, 0.038, 1.95);
    aileronSeam.rotation.y = side * 0.16;
    halfWingPivot.add(cyanWing, goldWing, aileronSeam);

    // Boundary-layer wing fence + under-wing flap-track canoes
    const fence = new THREE.Mesh(wingFenceGeo, darkTrimMat);
    fence.position.set(side * 1.85, 0.08, 1.18);
    fence.castShadow = true;
    halfWingPivot.add(fence);

    for (const [cx, cz] of [
      [0.95, 2.38],
      [2.15, 2.18],
      [3.15, 2.02],
    ] as const) {
      const canoe = new THREE.Mesh(canoeGeo, darkTrimMat);
      canoe.position.set(side * cx, -0.14, cz);
      canoe.castShadow = true;
      halfWingPivot.add(canoe);
    }

    // Upturned retro winglet + tip pod fairing
    const winglet = new THREE.Mesh(wingletGeo, darkTrimMat);
    winglet.position.set(side * 4.14, 0.16, 1.66);
    winglet.rotation.z = side * -0.22;
    winglet.castShadow = true;
    const tipPod = new THREE.Mesh(tipPodGeo, darkTrimMat);
    tipPod.position.set(side * 4.1, -0.04, 1.62);
    tipPod.castShadow = true;
    halfWingPivot.add(winglet, tipPod);

    // Crisp wingtip nav LEDs: red (port -X), green (starboard +X) + rear amber strobe
    const navBezel = new THREE.Mesh(navBezelGeo, seamMat);
    navBezel.position.set(side * 4.1, -0.04, 1.24);
    const navLed = new THREE.Mesh(navLensGeo, side < 0 ? navRedMat : navGreenMat);
    navLed.position.set(side * 4.1, -0.04, 1.21);
    const rearStrobe = new THREE.Mesh(navLensGeo, strobeMat);
    rearStrobe.scale.setScalar(0.72);
    rearStrobe.position.set(side * 4.1, -0.04, 2.01);
    halfWingPivot.add(navBezel, navLed, rearStrobe);
  }

  // =========================================================================
  // 6. Tall Swept Dorsal Fin + Twin Horizontal Stabilators
  // =========================================================================
  const empGroup = new THREE.Group();
  empGroup.name = 'sol_drifter_empennage';
  parkedRoot.add(empGroup);

  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 1.48); // Leading root on aft spine
  finShape.lineTo(3.16, 3.22); // Tall dorsal tip
  finShape.lineTo(3.68, 3.16); // Tip trailing corner
  finShape.lineTo(3.6, 1.26); // Root trailing base
  finShape.closePath();

  const finGeo = trackGeo(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.09,
      bevelEnabled: true,
      bevelThickness: 0.028,
      bevelSize: 0.024,
      bevelSegments: 2,
    })
  );
  // Map Shape (X -> +Z, Y -> +Y) symmetrically across X = 0
  finGeo.translate(0, 0, -0.045);
  finGeo.rotateY(-Math.PI * 0.5);
  const finMesh = new THREE.Mesh(finGeo, alloyMat);
  finMesh.castShadow = true;
  finMesh.receiveShadow = true;
  empGroup.add(finMesh);

  // Dorsal fin leading-edge anodized strip + retro cyan/gold stripe + tip beacon
  const finLeCurve = new THREE.LineCurve3(
    new THREE.Vector3(0, 1.48, 0.86),
    new THREE.Vector3(0, 3.22, 3.16)
  );
  const finLeGeo = trackGeo(new THREE.TubeGeometry(finLeCurve, 4, 0.044, 6, false));
  empGroup.add(new THREE.Mesh(finLeGeo, darkTrimMat));

  const finStripeGeo = trackGeo(new THREE.BoxGeometry(0.155, 0.16, 0.64));
  const finStripe = new THREE.Mesh(finStripeGeo, cyanStripeMat);
  finStripe.position.set(0, 2.74, 3.04);
  const finGoldGeo = trackGeo(new THREE.BoxGeometry(0.158, 0.08, 0.62));
  const finGold = new THREE.Mesh(finGoldGeo, goldAccentMat);
  finGold.position.set(0, 2.58, 3.0);
  const finRudderSeamGeo = trackGeo(new THREE.BoxGeometry(0.15, 1.56, 0.024));
  const finRudderSeam = new THREE.Mesh(finRudderSeamGeo, seamMat);
  finRudderSeam.position.set(0, 2.18, 3.18);
  finRudderSeam.rotation.x = -0.14;
  const finBeaconGeo = trackGeo(new THREE.SphereGeometry(0.056, 10, 8));
  const finBeacon = new THREE.Mesh(finBeaconGeo, strobeMat);
  finBeacon.position.set(0, 3.26, 3.36);
  empGroup.add(finStripe, finGold, finRudderSeam, finBeacon);

  // Twin swept horizontal tail stabilators
  for (const side of [-1, 1] as const) {
    const hShape = new THREE.Shape();
    hShape.moveTo(0, 2.38);
    hShape.lineTo(side * 1.62, 3.16);
    hShape.lineTo(side * 1.56, 3.56);
    hShape.lineTo(0, 3.52);
    hShape.closePath();
    const hGeo = trackGeo(
      new THREE.ExtrudeGeometry(hShape, {
        depth: 0.068,
        bevelEnabled: true,
        bevelThickness: 0.018,
        bevelSize: 0.02,
        bevelSegments: 2,
      })
    );
    hGeo.rotateX(Math.PI * 0.5);
    const hMesh = new THREE.Mesh(hGeo, darkTrimMat);
    hMesh.position.set(side * 0.68, 0.99, 0);
    hMesh.rotation.z = side * -0.05;
    hMesh.castShadow = true;
    hMesh.receiveShadow = true;
    empGroup.add(hMesh);
  }

  // =========================================================================
  // 7. Twin Cheek Supersonic Intakes + Aft Exhaust Nozzles
  // =========================================================================
  const propGroup = new THREE.Group();
  propGroup.name = 'sol_drifter_propulsion';
  parkedRoot.add(propGroup);

  const intakeBodyGeo = trackGeo(new THREE.BoxGeometry(0.46, 0.5, 3.45));
  const intakeLipGeo = trackGeo(new THREE.BoxGeometry(0.5, 0.54, 0.16));
  const intakeThroatGeo = trackGeo(new THREE.BoxGeometry(0.36, 0.4, 0.12));
  const splitterGeo = trackGeo(new THREE.BoxGeometry(0.05, 0.54, 0.48));
  const nozzleOuterGeo = trackGeo(new THREE.CylinderGeometry(0.32, 0.38, 0.54, 14, 1, true));
  nozzleOuterGeo.rotateX(Math.PI * 0.5);
  const nozzleCoreGeo = trackGeo(new THREE.CircleGeometry(0.28, 12));
  const nozzleRingGeo = trackGeo(new THREE.TorusGeometry(0.34, 0.028, 6, 14));

  for (const side of [-1, 1] as const) {
    // Positioned from z = -0.68 aft so port intake NEVER crowds boarding ladder at z = -1.18
    const body = new THREE.Mesh(intakeBodyGeo, alloyMat);
    body.position.set(side * 1.12, 1.0, 1.08);
    body.castShadow = true;
    body.receiveShadow = true;

    const lip = new THREE.Mesh(intakeLipGeo, darkTrimMat);
    lip.position.set(side * 1.12, 1.0, -0.62);
    lip.rotation.y = side * -0.14;
    lip.castShadow = true;

    const throat = new THREE.Mesh(intakeThroatGeo, seamMat);
    throat.position.set(side * 1.12, 1.0, -0.66);
    throat.rotation.y = side * -0.14;

    const splitter = new THREE.Mesh(splitterGeo, seamMat);
    splitter.position.set(side * 0.88, 1.0, -0.56);

    const nozzle = new THREE.Mesh(nozzleOuterGeo, seamMat);
    nozzle.position.set(side * 0.52, 0.98, 3.86);
    nozzle.castShadow = true;

    const nozzleRing = new THREE.Mesh(nozzleRingGeo, darkTrimMat);
    nozzleRing.position.set(side * 0.52, 0.98, 4.12);

    const nozzleCore = new THREE.Mesh(nozzleCoreGeo, exhaustGlowMat);
    nozzleCore.position.set(side * 0.52, 0.98, 3.66);

    propGroup.add(body, lip, throat, splitter, nozzle, nozzleRing, nozzleCore);
  }

  // =========================================================================
  // 8. Warm Amber Landing Lights (zero bloom blowout!)
  // =========================================================================
  const lightGroup = new THREE.Group();
  lightGroup.name = 'sol_drifter_landing_lights';
  parkedRoot.add(lightGroup);

  const housingGeo = trackGeo(new THREE.CylinderGeometry(0.11, 0.13, 0.18, 10));
  housingGeo.rotateX(Math.PI * 0.5);
  const lampDiscGeo = trackGeo(new THREE.CircleGeometry(0.092, 12));
  lampDiscGeo.rotateY(Math.PI); // Face forward (-Z)
  const poolGeo = trackGeo(new THREE.CircleGeometry(0.88, 14));
  poolGeo.rotateX(-Math.PI * 0.5);

  const lightPools: THREE.Mesh[] = [];
  for (const side of [-1, 1] as const) {
    const housing = new THREE.Mesh(housingGeo, darkTrimMat);
    housing.position.set(side * 1.62, 0.84, -0.34);
    const lens = new THREE.Mesh(lampDiscGeo, amberLightMat);
    lens.position.set(side * 1.62, 0.84, -0.432);
    const pool = new THREE.Mesh(poolGeo, lightPoolMat);
    pool.position.set(side * 1.62, 0.015, -1.75);
    pool.scale.set(0.82, 1.0, 1.55);
    lightGroup.add(housing, lens, pool);
    lightPools.push(pool);
  }

  // Forward nose taxi light
  const noseLampHousingGeo = trackGeo(new THREE.CylinderGeometry(0.068, 0.082, 0.12, 10));
  noseLampHousingGeo.rotateX(Math.PI * 0.5);
  const noseLampHousing = new THREE.Mesh(noseLampHousingGeo, darkTrimMat);
  noseLampHousing.position.set(0, 0.44, -2.84);
  const noseLampDiscGeo = trackGeo(new THREE.CircleGeometry(0.056, 10));
  noseLampDiscGeo.rotateY(Math.PI);
  const noseLamp = new THREE.Mesh(noseLampDiscGeo, amberLightMat);
  noseLamp.position.set(0, 0.44, -2.902);
  const nosePool = new THREE.Mesh(poolGeo, lightPoolMat);
  nosePool.position.set(0, 0.014, -4.15);
  nosePool.scale.set(0.65, 1.0, 1.35);
  lightGroup.add(noseLampHousing, noseLamp, nosePool);
  lightPools.push(nosePool);

  // =========================================================================
  // 9. Resting Landing Gear & Amphibious Hydro-Skids (EXACT flush y = 0.000!)
  // =========================================================================
  const gearGroup = new THREE.Group();
  gearGroup.name = 'sol_drifter_landing_gear';
  parkedRoot.add(gearGroup);

  // Nose oleo strut + torque scissor + amphibious twin-wheel/ski shoe flush at y = 0
  const noseStrutGeo = trackGeo(new THREE.CylinderGeometry(0.048, 0.04, 0.62, 8));
  const noseStrut = new THREE.Mesh(noseStrutGeo, alloyMat);
  noseStrut.position.set(0, 0.39, -2.75);
  noseStrut.castShadow = true;

  const noseWheelGeo = trackGeo(new THREE.CylinderGeometry(0.16, 0.16, 0.11, 12));
  noseWheelGeo.rotateZ(Math.PI * 0.5);
  const noseWheel = new THREE.Mesh(noseWheelGeo, rubberMat);
  noseWheel.position.set(0, 0.16, -2.75); // Bottom exactly y = 0.000
  noseWheel.castShadow = true;

  const noseSkiGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.04, 0.78));
  const noseSki = new THREE.Mesh(noseSkiGeo, darkTrimMat);
  noseSki.position.set(0, 0.02, -2.78); // Bottom exactly y = 0.000
  noseSki.castShadow = true;
  gearGroup.add(noseStrut, noseWheel, noseSki);

  // Twin main gear oleo struts, diagonal drag braces & long brushed-alloy hydro-planing skids
  const mainStrutGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.046, 0.88, 8));
  const braceGeo = trackGeo(new THREE.CylinderGeometry(0.026, 0.026, 0.94, 6));
  const skidBeamGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.072, 2.38));
  const skidSoleGeo = trackGeo(new THREE.BoxGeometry(0.2, 0.024, 2.42));
  const skidTipGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.06, 0.36));

  for (const side of [-1, 1] as const) {
    const sx = side * 1.48;
    const strutFwd = new THREE.Mesh(mainStrutGeo, alloyMat);
    strutFwd.position.set(sx - side * 0.16, 0.48, -0.05);
    strutFwd.rotation.z = side * -0.34;
    strutFwd.castShadow = true;

    const strutAft = new THREE.Mesh(mainStrutGeo, alloyMat);
    strutAft.position.set(sx - side * 0.16, 0.48, 1.38);
    strutAft.rotation.z = side * -0.34;
    strutAft.castShadow = true;

    const brace = new THREE.Mesh(braceGeo, seamMat);
    brace.position.set(sx - side * 0.32, 0.56, 0.66);
    brace.rotation.z = side * 0.72;

    const skidBeam = new THREE.Mesh(skidBeamGeo, alloyMat);
    skidBeam.position.set(sx, 0.06, 0.68);
    skidBeam.castShadow = true;
    skidBeam.receiveShadow = true;

    // Dark anodized rub-sole rests EXACTLY at y = 0.000
    const skidSole = new THREE.Mesh(skidSoleGeo, rubberMat);
    skidSole.position.set(sx, 0.012, 0.68);

    const tipFwd = new THREE.Mesh(skidTipGeo, darkTrimMat);
    tipFwd.position.set(sx, 0.12, -0.62);
    tipFwd.rotation.x = 0.34;
    const tipAft = new THREE.Mesh(skidTipGeo, darkTrimMat);
    tipAft.position.set(sx, 0.1, 1.98);
    tipAft.rotation.x = -0.26;

    gearGroup.add(strutFwd, strutAft, brace, skidBeam, skidSole, tipFwd, tipAft);
  }

  // Deployable water-float cushion pontoons (inflated/lowered when onWater === true)
  const waterFloatGroup = new THREE.Group();
  waterFloatGroup.name = 'sol_drifter_water_floats';
  parkedRoot.add(waterFloatGroup);

  const floatPodGeo = trackGeo(new THREE.CapsuleGeometry(0.16, 2.38, 6, 12));
  floatPodGeo.rotateX(Math.PI * 0.5);
  const noseFloatGeo = trackGeo(new THREE.CapsuleGeometry(0.12, 0.64, 6, 10));
  noseFloatGeo.rotateX(Math.PI * 0.5);
  for (const side of [-1, 1] as const) {
    const pod = new THREE.Mesh(floatPodGeo, floatPadMat);
    pod.position.set(side * 1.48, 0.16, 0.68);
    waterFloatGroup.add(pod);
  }
  const nosePod = new THREE.Mesh(noseFloatGeo, floatPadMat);
  nosePod.position.set(0, 0.12, -2.76);
  waterFloatGroup.add(nosePod);
  waterFloatGroup.visible = false;

  // Batch static same-material sub-meshes while keeping every articulated/visibility-toggled node intact.
  const solSkip = new Set<THREE.Object3D>([
    canopyPivot,
    ladderHatchPivot,
    ladderUpperPivot,
    waterFloatGroup,
    ...strutMeshes,
    ...lightPools,
  ]);
  batchStaticSubtree(parkedRoot, solSkip, trackGeo, 'sol_body');
  batchStaticSubtree(canopyPivot, new Set(), trackGeo, 'sol_canopy');
  batchStaticSubtree(ladderUpperPivot, new Set([ladderLowerPivot, ...upperRungs]), trackGeo, 'sol_ladder_u');
  batchStaticSubtree(ladderLowerPivot, new Set(lowerRungs), trackGeo, 'sol_ladder_l');
  batchStaticSubtree(waterFloatGroup, new Set(), trackGeo, 'sol_floats');

  // --- Dynamic Pose State (zero-GC primitive tracking) ---
  let disposed = false;
  let lastCanopyOpen = -1;
  let lastRampDeploy = -1;
  let wasOnWater = false;
  let currentOnWater = false;
  let waterReboundY = 0;
  let waterReboundVel = 0;
  let floatExpand = 0;

  /** Update hinged canopy angle + telescoping actuator struts (pure scalar math, zero-GC). */
  function applyCanopy(openAmount: number): void {
    const c = clamp(safeFinite(openAmount, 0), 0, 1);
    const theta = c * CANOPY_MAX_OPEN_RAD;
    canopyPivot.rotation.x = theta;

    // World (parkedRoot) position of canopy top actuator lug after X-axis rotation by theta
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const topY = CANOPY_HINGE_Y + STRUT_TOP_LOCAL_Y * cosT - STRUT_TOP_LOCAL_Z * sinT;
    const topZ = CANOPY_HINGE_Z + STRUT_TOP_LOCAL_Y * sinT + STRUT_TOP_LOCAL_Z * cosT;

    const dy = topY - STRUT_BASE_Y;
    const dz = topZ - STRUT_BASE_Z;
    const len = Math.max(0.05, Math.hypot(dy, dz));
    const midY = (STRUT_BASE_Y + topY) * 0.5;
    const midZ = (STRUT_BASE_Z + topZ) * 0.5;
    // Cylinder default axis is +Y; rotate around +X so +Y points along (0, dy, dz)
    const strutRotX = Math.atan2(dz, dy);

    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const strut = strutMeshes[i];
      strut.position.set(side * STRUT_BASE_X, midY, midZ);
      strut.scale.set(1, len, 1);
      strut.rotation.set(strutRotX, 0, 0);
    }

    lastCanopyOpen = c;
  }

  /** Update folding side boarding ladder & recessed hatch (auto-leveling steps, zero-GC). */
  function applyLadder(deployAmount: number): void {
    const r = clamp(safeFinite(deployAmount, 0), 0, 1);
    // Smooth eased fold for upper arm, delayed slightly for crisp unfolding feel on lower arm
    const upperEase = smoothstep(0.0, 0.86, r);
    const lowerEase = smoothstep(0.14, 1.0, r);
    const hatchEase = smoothstep(0.0, 0.45, r);

    const upperAng = lerp(LADDER_UPPER_STOW_ANG, LADDER_UPPER_DEPLOY_ANG, upperEase);
    const lowerRelAng = lerp(
      LADDER_LOWER_STOW_ANG,
      LADDER_LOWER_DEPLOY_ANG - LADDER_UPPER_DEPLOY_ANG,
      lowerEase
    );

    ladderUpperPivot.rotation.z = upperAng;
    ladderLowerPivot.rotation.z = lowerRelAng;
    // Positive +Z rotation swings local +Y outward to port (-X) and downward
    ladderHatchPivot.rotation.z = hatchEase * 2.15;

    // Keep step treads strictly horizontal in parked craft frame
    for (let i = 0; i < upperRungs.length; i++) {
      upperRungs[i].rotation.z = -upperAng;
    }
    const worldLowerAng = upperAng + lowerRelAng;
    for (let i = 0; i < lowerRungs.length; i++) {
      lowerRungs[i].rotation.z = -worldLowerAng;
    }

    // Tuck ladder cleanly inside cheek pocket when fully stowed
    const showLadder = r > 0.015;
    ladderUpperPivot.visible = showLadder;
    lastRampDeploy = r;
  }

  function applyWaterFloat(dt: number, simTime: number, onWater: boolean): void {
    if (onWater && !wasOnWater) {
      // Initial damped hydrodynamic touchdown bounce impulse
      waterReboundY = -0.09;
      waterReboundVel = -0.28;
    }
    wasOnWater = onWater;
    currentOnWater = onWater;

    const targetExpand = onWater ? 1 : 0;
    const rate = clamp(dt * 5.0, 0, 1);
    floatExpand = dt > 0 ? lerp(floatExpand, targetExpand, rate) : targetExpand;

    if (floatExpand > 0.01) {
      waterFloatGroup.visible = true;
      const sx = lerp(0.55, 1.08, floatExpand);
      const sy = lerp(0.32, 0.92, floatExpand);
      waterFloatGroup.scale.set(sx, sy, 1.0);
    } else {
      waterFloatGroup.visible = false;
    }

    if (onWater) {
      if (dt > 0) {
        // Critically damped spring rebound settle
        const acc = -32.0 * waterReboundY - 6.8 * waterReboundVel;
        waterReboundVel += acc * dt;
        waterReboundY += waterReboundVel * dt;
        waterReboundY = clamp(waterReboundY, -0.22, 0.14);
      }
      const heave = -0.05 + Math.sin(simTime * 1.45) * 0.032 + waterReboundY;
      parkedRoot.position.y = heave;
      parkedRoot.rotation.x = Math.sin(simTime * 1.05 + 0.4) * 0.014;
      parkedRoot.rotation.z = Math.cos(simTime * 0.88) * 0.018;
      for (let i = 0; i < lightPools.length; i++) {
        lightPools[i].visible = false;
      }
    } else {
      waterReboundY = 0;
      waterReboundVel = 0;
      parkedRoot.position.y = 0;
      parkedRoot.rotation.x = 0;
      parkedRoot.rotation.z = 0;
      for (let i = 0; i < lightPools.length; i++) {
        lightPools[i].visible = true;
      }
    }
  }

  function applyStrobePulse(simTime: number): void {
    const wave = 0.5 + 0.5 * Math.sin(simTime * 4.4);
    const pulse = wave > 0.82 ? 1.0 : 0.25;
    strobeMat.emissiveIntensity = Math.min(MAX_EMISSIVE, 0.22 + pulse * 0.56);
  }

  // Initialize cleanly to sealed, stowed resting pose at y = 0
  applyCanopy(0);
  applyLadder(0);
  applyWaterFloat(0, 0, false);

  const visual: CraftMountVisual = {
    group,

    setParkedPose(
      pos: Vec3,
      yaw: number,
      canopyOpen: number,
      rampDeploy: number,
      onWater: boolean
    ): void {
      if (disposed) return;
      group.position.set(
        safeFinite(pos.x, 0),
        safeFinite(pos.y, 0),
        safeFinite(pos.z, 0)
      );
      group.rotation.set(0, safeFinite(yaw, 0), 0);

      const nextCanopy = clamp(safeFinite(canopyOpen, 0), 0, 1);
      if (Math.abs(nextCanopy - lastCanopyOpen) > 1e-4) {
        applyCanopy(nextCanopy);
      }
      const nextRamp = clamp(safeFinite(rampDeploy, 0), 0, 1);
      if (Math.abs(nextRamp - lastRampDeploy) > 1e-4) {
        applyLadder(nextRamp);
      }
      if (onWater !== currentOnWater) {
        applyWaterFloat(0, 0, onWater);
      }
    },

    updateTransition(state: BoardingTransitionState, dt: number, simTime: number): void {
      if (disposed) return;
      const safeDt = clamp(safeFinite(dt, 0), 0, 0.1);
      const safeTime = safeFinite(simTime, 0);

      group.position.set(
        safeFinite(state.parkedCraftPos.x, 0),
        safeFinite(state.parkedCraftPos.y, 0),
        safeFinite(state.parkedCraftPos.z, 0)
      );
      group.rotation.set(0, safeFinite(state.parkedCraftYaw, 0), 0);

      applyCanopy(state.canopyOpen);
      applyLadder(state.rampDeploy);
      applyWaterFloat(safeDt, safeTime, Boolean(state.parkedOnWater));
      applyStrobePulse(safeTime);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < geometries.length; i++) {
        geometries[i].dispose();
      }
      for (let i = 0; i < materials.length; i++) {
        materials[i].dispose();
      }
      geometries.length = 0;
      materials.length = 0;
    },
  };

  return {
    visual,
    durationSec: MOUNT_DURATION_SEC,
    computeKeyframes: computeSolDrifterKeyframes,
  };
}
