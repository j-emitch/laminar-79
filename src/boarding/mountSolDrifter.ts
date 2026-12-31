import * as THREE from 'three';
import { getCockpitPbrMaps, type CockpitPbrLibrary } from '../cockpit/pbrTextures';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import {
  applyCraftWeathering,
  createCraftWeatheringUniforms,
} from '../render/crafts/craftWeathering';
import { createSolExterior } from '../render/crafts/solExterior';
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

// Disciplined PBR caps matching mount audit thresholds (ZERO whiteout bloom blobs)
const MIN_ROUGHNESS = 0.42;
const MAX_EMISSIVE = 0.85;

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
const CAM_J_X = -2.95;
const CAM_J_Y = 3.05;
const CAM_J_Z = -0.45;
const CAM_Q1_X = CAM_J_X + (CAM_J_X - CAM_C2_X) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Y = CAM_J_Y + (CAM_J_Y - CAM_C2_Y) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Z = CAM_J_Z + (CAM_J_Z - CAM_C2_Z) * CAM_JOIN_TAN_SCALE;
const CAM_Q2_X = -5.35;
const CAM_Q2_Y = 3.35;
const CAM_Q2_Z = 0.15;
const CAM_P3_X = -4.45;
const CAM_P3_Y = 2.65;
const CAM_P3_Z = 2.55;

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
          if (m.emissiveIntensity > MAX_EMISSIVE) {
            m.emissiveIntensity = MAX_EMISSIVE;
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
    if (m.emissiveIntensity > MAX_EMISSIVE) {
      m.emissiveIntensity = MAX_EMISSIVE;
    }
  }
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
 * Create the parked exterior Tier 1 MK-I `Sol-Drifter` mount visual backed by the
 * upgraded `solExterior` hero airframe (`<= 32` drawables, `5` shadow casters, shared
 * weathering uniforms) plus folding boarding ladder, water floats, and 1.1 s choreography.
 */
export function createSolDrifterMount(): CraftMountSequence {
  const pbr = getSafePbrMaps();
  const weatheringUniforms = createCraftWeatheringUniforms();
  const exterior = createSolExterior({ weatheringUniforms, pbrMaps: pbr ?? undefined });

  const exteriorEmissiveMats: THREE.MeshStandardMaterial[] = [];
  enforceMountPbrAndRenderOrder(exterior.group, exteriorEmissiveMats);

  // Preserve named wing reference group inside exterior.group with identity transform
  // so boarding camera clearance audits keep exact trailing-edge wing bounds without extra drawables.
  const wingsRefGroup = new THREE.Group();
  wingsRefGroup.name = 'sol_drifter_wings';
  exterior.group.add(wingsRefGroup);
  wingsRefGroup.add(exterior.nodes.portElevonPivot, exterior.nodes.stbdElevonPivot);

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

  // --- Mount-only boarding hardware materials (ladder, lower pocket flap, water floats, light pools) ---
  const alloyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xa2acb9,
      map: pbr ? pbr.brushedAluminum.map : null,
      roughnessMap: pbr ? pbr.brushedAluminum.roughnessMap : null,
      bumpMap: pbr ? pbr.brushedAluminum.bumpMap : null,
      bumpScale: 0.004,
      metalness: 0.72,
      roughness: pbr ? 1.0 : 0.45,
      envMapIntensity: 0.56,
    })
  );
  applyCraftWeathering(alloyMat, weatheringUniforms);

  const darkTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x222634,
      map: pbr ? pbr.brushedAluminum.map : null,
      roughnessMap: pbr ? pbr.brushedAluminum.roughnessMap : null,
      metalness: 0.58,
      roughness: pbr ? 1.0 : 0.5,
      envMapIntensity: 0.46,
    })
  );
  applyCraftWeathering(darkTrimMat, weatheringUniforms);

  const seamMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x161924,
      metalness: 0.48,
      roughness: 0.58,
      envMapIntensity: 0.36,
    })
  );
  applyCraftWeathering(seamMat, weatheringUniforms);

  const rubberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1c22,
      map: pbr ? pbr.rubberGasket.map : null,
      roughnessMap: pbr ? pbr.rubberGasket.roughnessMap : null,
      metalness: 0.08,
      roughness: pbr ? 1.0 : 0.86,
      envMapIntensity: 0.24,
    })
  );
  applyCraftWeathering(rubberMat, weatheringUniforms);

  const amberLightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdca03a,
      metalness: 0.12,
      roughness: 0.46,
      emissive: 0xffb340,
      emissiveIntensity: 0.78,
    })
  );

  const lightPoolMat = trackMat(
    new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xffb44c) },
        uOpacity: { value: 0.025 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float r = clamp(length(vUv - vec2(0.5)) * 2.0, 0.0, 1.0);
          float falloff = pow(max(1.0 - r, 0.0), 2.5);
          float alpha = falloff * uOpacity;
          gl_FragColor = vec4(uColor * alpha, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );

  const floatPadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3c4c5c,
      metalness: 0.22,
      roughness: 0.68,
      envMapIntensity: 0.34,
    })
  );
  applyCraftWeathering(floatPadMat, weatheringUniforms);

  // --- Root Hierarchy ---
  const group = new THREE.Group();
  group.name = 'mount_sol_drifter_root';

  const parkedRoot = new THREE.Group();
  parkedRoot.name = 'sol_drifter_parked_body';
  group.add(parkedRoot);

  // Upgraded hero exterior subgroup (<= 32 drawables, 5 shadow casters)
  parkedRoot.add(exterior.group);

  // =========================================================================
  // Boarding Hardware: Lower Step-Well Flap + Folding Side Ladder (port -X)
  // =========================================================================
  const ladderHatchPivot = new THREE.Group();
  ladderHatchPivot.name = 'sol_drifter_ladder_hatch';
  ladderHatchPivot.position.set(-0.91, 0.5, LADDER_HINGE_Z);
  parkedRoot.add(ladderHatchPivot);

  // Low-profile lower sill kick-flap tucked beneath exterior.nodes.hatchPivot (zero overlap)
  const hatchFlapGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.12, 0.58));
  const hatchFlap = new THREE.Mesh(hatchFlapGeo, alloyMat);
  hatchFlap.position.set(0, 0.06, 0);
  ladderHatchPivot.add(hatchFlap);

  const ladderUpperPivot = new THREE.Group();
  ladderUpperPivot.name = 'sol_drifter_ladder_upper';
  ladderUpperPivot.position.set(LADDER_HINGE_X, LADDER_HINGE_Y, LADDER_HINGE_Z);
  parkedRoot.add(ladderUpperPivot);

  const upperRailGeo = trackGeo(new THREE.BoxGeometry(0.034, LADDER_UPPER_LEN, 0.042));
  const upperHandrailGeo = trackGeo(new THREE.CylinderGeometry(0.011, 0.011, LADDER_UPPER_LEN, 6));
  for (const sz of [-1, 1] as const) {
    const rail = new THREE.Mesh(upperRailGeo, alloyMat);
    rail.position.set(0, -LADDER_UPPER_LEN * 0.5, sz * LADDER_WIDTH * 0.5);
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

  // Soft amber ground landing light pools (radially feathered, gated low in dry-dock daylight)
  const poolGeo = trackGeo(new THREE.CircleGeometry(0.88, 24));
  poolGeo.rotateX(-Math.PI * 0.5);
  const lightPools: THREE.Mesh[] = [];
  for (const side of [-1, 1] as const) {
    const pool = new THREE.Mesh(poolGeo, lightPoolMat);
    pool.position.set(side * 1.62, 0.015, -1.75);
    pool.scale.set(0.82, 1.0, 1.55);
    pool.castShadow = false;
    pool.receiveShadow = false;
    pool.renderOrder = 3;
    parkedRoot.add(pool);
    lightPools.push(pool);
  }
  const nosePool = new THREE.Mesh(poolGeo, lightPoolMat);
  nosePool.position.set(0, 0.014, -4.15);
  nosePool.scale.set(0.65, 1.0, 1.35);
  nosePool.castShadow = false;
  nosePool.receiveShadow = false;
  nosePool.renderOrder = 3;
  parkedRoot.add(nosePool);
  lightPools.push(nosePool);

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

  const solBatchGeos: Array<{ dispose(): void }> = geometries;
  batchStaticSubtree(ladderUpperPivot, {
    protectedObjects: new Set([ladderLowerPivot, ...upperRungs]),
    disposableGeometries: solBatchGeos,
  });
  batchStaticSubtree(ladderLowerPivot, {
    protectedObjects: new Set(lowerRungs),
    disposableGeometries: solBatchGeos,
  });
  batchStaticSubtree(waterFloatGroup, { disposableGeometries: solBatchGeos });

  // --- Dynamic Pose State (zero-GC primitive tracking) ---
  let disposed = false;
  let lastCanopyOpen = -1;
  let lastRampDeploy = -1;
  let wasOnWater = false;
  let currentOnWater = false;
  let waterReboundY = 0;
  let waterReboundVel = 0;
  let floatExpand = 0;

  function applyCanopy(openAmount: number): void {
    const c = clamp(safeFinite(openAmount, 0), 0, 1);
    exterior.setHatchOpen(c);
    lastCanopyOpen = c;
  }

  /** Update folding side boarding ladder & lower step flap (auto-leveling steps, zero-GC). */
  function applyLadder(deployAmount: number): void {
    const r = clamp(safeFinite(deployAmount, 0), 0, 1);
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

    for (let i = 0; i < upperRungs.length; i++) {
      upperRungs[i].rotation.z = -upperAng;
    }
    const worldLowerAng = upperAng + lowerRelAng;
    for (let i = 0; i < lowerRungs.length; i++) {
      lowerRungs[i].rotation.z = -worldLowerAng;
    }

    ladderUpperPivot.visible = r > 0.015;
    lastRampDeploy = r;
  }

  function updateLightPools(): void {
    const boarding = clamp(Math.max(lastCanopyOpen, lastRampDeploy), 0, 1);
    const poolOpacity = currentOnWater ? 0.0 : boarding > 0.02 ? 0.02 + boarding * 0.04 : 0.0;
    const showPools = poolOpacity > 0.002;
    lightPoolMat.uniforms.uOpacity.value = poolOpacity;
    for (let i = 0; i < lightPools.length; i++) {
      lightPools[i].visible = showPools;
    }
  }

  function applyWaterFloat(dt: number, simTime: number, onWater: boolean): void {
    if (onWater && !wasOnWater) {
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
        const acc = -32.0 * waterReboundY - 6.8 * waterReboundVel;
        waterReboundVel += acc * dt;
        waterReboundY += waterReboundVel * dt;
        waterReboundY = clamp(waterReboundY, -0.22, 0.14);
      }
      const heave = -0.05 + Math.sin(simTime * 1.45) * 0.032 + waterReboundY;
      parkedRoot.position.y = heave;
      parkedRoot.rotation.x = Math.sin(simTime * 1.05 + 0.4) * 0.014;
      parkedRoot.rotation.z = Math.cos(simTime * 0.88) * 0.018;
    } else {
      waterReboundY = 0;
      waterReboundVel = 0;
      parkedRoot.position.y = 0;
      parkedRoot.rotation.x = 0;
      parkedRoot.rotation.z = 0;
    }
    updateLightPools();
  }

  // Initialize cleanly to sealed, stowed resting pose at y = 0
  exterior.setGearDeploy(1);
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
      } else {
        updateLightPools();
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
      exterior.update(safeDt, safeTime, 0.12);
      clampEmissiveList(exteriorEmissiveMats);
    },

    setGearDeploy(t: number): void {
      if (disposed) return;
      exterior.setGearDeploy(clamp(safeFinite(t, 1), 0, 1));
    },

    setControlSurfaces(pitch: number, roll: number, yaw: number): void {
      if (disposed) return;
      exterior.setControlSurfaces(
        safeFinite(pitch, 0),
        safeFinite(roll, 0),
        safeFinite(yaw, 0)
      );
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
        clamp(safeFinite(scorch, 0), 0, 1),
        clamp(safeFinite(frost, 0), 0, 1),
        clamp(safeFinite(wetSalt, 0), 0, 1),
        clamp(safeFinite(sand, 0), 0, 1)
      );
      weatheringUniforms.uScorchGlow.value = clamp(safeFinite(scorchGlow, 0), 0, 1);
    },

    setTerrainConform(
      pitchRad: number,
      rollRad: number,
      offsets?: readonly number[]
    ): void {
      if (disposed) return;
      exterior.setTerrainConform(
        safeFinite(pitchRad, 0),
        safeFinite(rollRad, 0),
        offsets && offsets[0] !== undefined ? safeFinite(offsets[0], 0) : undefined,
        offsets && offsets[1] !== undefined ? safeFinite(offsets[1], 0) : undefined,
        offsets && offsets[2] !== undefined ? safeFinite(offsets[2], 0) : undefined
      );
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      exterior.dispose();
      for (let i = 0; i < geometries.length; i++) {
        geometries[i].dispose();
      }
      for (let i = 0; i < materials.length; i++) {
        materials[i].dispose();
      }
      geometries.length = 0;
      materials.length = 0;
      exteriorEmissiveMats.length = 0;
    },
  };

  return {
    visual,
    durationSec: MOUNT_DURATION_SEC,
    computeKeyframes: computeSolDrifterKeyframes,
  };
}
