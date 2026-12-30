/**
 * Tier 3 `Stardust` Vortex-9 Parked Exterior Craft & Mount/Dismount Sequence (R8).
 *
 * Coordinate frame (Right-handed Y-up, matching worldRenderer.ts & pilot3dModel.ts):
 *   - Forward (nose): -Z
 *   - Aft (MHD exhaust nozzles): +Z
 *   - Up (dorsal spine / gull-wing hinges): +Y
 *   - Right (starboard): +X
 *   - Wingspan: 9.6 m (matching CRAFT_SPECS.stardust.wingspan)
 *
 * Visual & performance discipline:
 *   - Backed by `stardustExterior` hero airframe (<= 32 drawables, 6 shadow casters,
 *     shared `CraftWeatheringUniforms`).
 *   - Every PBR material enforces roughness >= 0.42 & clearcoatRoughness >= 0.42.
 *   - Every emissiveIntensity and custom GLSL RGB output is clamped <= 0.85
 *     so zero whiteout bloom blobs appear under UnrealBloomPass (threshold 0.94).
 *   - Zero dead GLSL uniforms; GLSL ES 1.00 safe; ascending smoothstep edges;
 *     zero pow() on potentially negative bases.
 *   - Zero per-frame heap allocations in updateTransition(), setParkedPose(),
 *     and computeKeyframes().
 *   - Idempotent dispose() releasing every geometry, material, and texture.
 */

import * as THREE from 'three';
import {
  createCraftWeatheringState,
  createCraftWeatheringUniforms,
} from '../render/crafts/craftWeathering';
import { createStardustExterior } from '../render/crafts/stardustExterior';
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

export interface StardustMountHandle {
  visual: CraftMountVisualLike;
  durationSec: number;
  computeKeyframes(
    state: BoardingTransitionState,
    progress: number,
    out: BoardingTransitionState
  ): void;
}

interface DisposableResource {
  dispose(): void;
}

const STARDUST_DURATION_SEC = 1.1;
const WATER_HULL_LIFT_M = 0.52;
const WATER_PAD_HEIGHT_M = 0.24;
const LAND_PAD_HEIGHT_M = 0.035;
const MAX_EMISSIVE_INTENSITY = 0.85;
const MIN_PBR_ROUGHNESS = 0.42;
const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

// Key local anchor coordinates in craft frame (meters, feet/pads resting at y = 0 on land)
const SEAT_LOCAL_X = 0.0;
const SEAT_LOCAL_Y = 1.82;
const SEAT_LOCAL_Z = -0.38;

const PAD_CENTER_X = 0.0;
const PAD_CENTER_Z = -0.35;
const LIFT_BEAM_X = -1.72;
const LIFT_BEAM_Z = -0.38;

const PILOT_START_X = -2.72;
const PILOT_START_Z = -0.18;

const COCKPIT_EYE_X = 0.0;
const COCKPIT_EYE_Y = 2.86;
const COCKPIT_EYE_Z = -0.46;
const COCKPIT_LOOK_X = 0.0;
const COCKPIT_LOOK_Y = 2.74;
const COCKPIT_LOOK_Z = -8.50;

// Two-stage C1-continuous camera cubic Bezier sweep (craft-local, u = 1 - tBoard, zero-GC):
// Stage 1 (u in [0, CAM_U_JOIN]): exits port out the open gull-wing doorway, staying >= 0.45 m
//   clear of the gull-wing door AABBs across all p in [0.05, 0.95] (land & water).
// Stage 2 (u in [CAM_U_JOIN, 1]): smooth elevated port-aft arc framing the levitating pilot
//   into the exact exterior hero endpoint.
const CAM_U_JOIN = 0.2;
const CAM_JOIN_TAN_SCALE = (1 - CAM_U_JOIN) / CAM_U_JOIN; // exact C1 speed & tangent match at seam

const CAM_C1_X = -3.65;
const CAM_C1_Y = 2.96;
const CAM_C1_Z = -0.3;
const CAM_C2_X = -3.4;
const CAM_C2_Y = 3.0;
const CAM_C2_Z = -0.04;
const CAM_J_X = -3.6;
const CAM_J_Y = 3.02;
const CAM_J_Z = 0.3;
const CAM_Q1_X = CAM_J_X + (CAM_J_X - CAM_C2_X) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Y = CAM_J_Y + (CAM_J_Y - CAM_C2_Y) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Z = CAM_J_Z + (CAM_J_Z - CAM_C2_Z) * CAM_JOIN_TAN_SCALE;
const CAM_Q2_X = -6.45;
const CAM_Q2_Y = 3.25;
const CAM_Q2_Z = 0.85;

const CAM_EXT_X = -6.65;
const CAM_EXT_Y = 2.85;
const CAM_EXT_Z = 1.95;

const LOOK_PAN_END_U = 0.06;
const LOOK_J_X = -0.25;
const LOOK_J_Y = 2.68;
const LOOK_J_Z = -0.38;
const LOOK_M1_X = -1.2;
const LOOK_M1_Y = 2.38;
const LOOK_M1_Z = -0.38;
const LOOK_M2_X = -1.15;
const LOOK_M2_Y = 1.78;
const LOOK_M2_Z = -0.36;

const LOOK_EXT_X = -0.85;
const LOOK_EXT_Y = 1.48;
const LOOK_EXT_Z = -0.35;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function lerpAngleShortest(a: number, b: number, t: number): number {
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

/** Rotate craft-local (lx, ly, lz) by Ry(yaw) around world pos and write directly into out. */
function writeLocalToWorld(
  baseX: number,
  baseY: number,
  baseZ: number,
  cosY: number,
  sinY: number,
  lx: number,
  ly: number,
  lz: number,
  out: Vec3
): void {
  out.x = baseX + lx * cosY + lz * sinY;
  out.y = baseY + ly;
  out.z = baseZ - lx * sinY + lz * cosY;
}

function safeRoughness(r: number): number {
  return Math.max(MIN_PBR_ROUGHNESS, r);
}

function safeEmissive(e: number): number {
  return clamp(e, 0, MAX_EMISSIVE_INTENSITY);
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
        if (m.roughness < MIN_PBR_ROUGHNESS) {
          m.roughness = MIN_PBR_ROUGHNESS;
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
        m.clearcoatRoughness < MIN_PBR_ROUGHNESS
      ) {
        m.clearcoatRoughness = MIN_PBR_ROUGHNESS;
      }
    }
    if (hasTransparent && obj.renderOrder <= 1) {
      obj.renderOrder = 3;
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
 * Computes a deterministic, zero-allocation keyframe snapshot for Tier 3 `Stardust`.
 * Safe when `out === state` (reads all inputs into scalars before mutating `out`).
 */
export function computeStardustKeyframes(
  state: BoardingTransitionState,
  progress: number,
  out: BoardingTransitionState
): void {
  const direction = state.direction;
  const fromMode = state.fromMode;
  const toMode = state.toMode;
  const craftTier = state.craftTier;
  const px = finiteOr(state.parkedCraftPos.x, 0);
  const py = finiteOr(state.parkedCraftPos.y, 0);
  const pz = finiteOr(state.parkedCraftPos.z, 0);
  const yaw = finiteOr(state.parkedCraftYaw, 0);
  const onWater = Boolean(state.parkedOnWater);

  const p = clamp(finiteOr(progress, 0), 0, 1);
  // tBoard: 0 = pilot outside standing on ground/pad rim, 1 = seated in cockpit
  const tBoard = direction === 'mount' ? p : 1 - p;

  const waterLift = onWater ? WATER_HULL_LIFT_M : 0;
  const padY = onWater ? WATER_PAD_HEIGHT_M : 0;

  const canopyOpen =
    tBoard <= 0.28
      ? lerp(0.25, 1.0, smoothstep(0.0, 0.28, tBoard))
      : tBoard >= 0.80
        ? 1.0 - smoothstep(0.80, 1.0, tBoard)
        : 1.0;
  const rampDeploy =
    tBoard <= 0.28
      ? lerp(0.25, 1.0, smoothstep(0.0, 0.28, tBoard))
      : tBoard >= 0.76
        ? 1.0 - smoothstep(0.76, 1.0, tBoard)
        : 1.0;

  let localPilotX = PILOT_START_X;
  let localPilotY = padY;
  let localPilotZ = PILOT_START_Z;
  let pilotYawLocal = -HALF_PI;
  let pilotPose: Pilot3DPoseKind = 'standing_idle';

  if (tBoard < 0.28) {
    const s = smoothstep(0.0, 0.28, tBoard);
    localPilotX = lerp(PILOT_START_X, LIFT_BEAM_X, s);
    localPilotY = padY + 0.06 * s;
    localPilotZ = lerp(PILOT_START_Z, LIFT_BEAM_Z, s);
    pilotYawLocal = -HALF_PI;
    pilotPose = tBoard < 0.06 ? 'standing_idle' : 'boarding_climb';
  } else if (tBoard < 0.68) {
    const s = smoothstep(0.28, 0.68, tBoard);
    localPilotX = lerp(LIFT_BEAM_X, -1.48, s);
    localPilotY = lerp(padY + 0.06, waterLift + 2.22, s);
    localPilotZ = LIFT_BEAM_Z;
    pilotYawLocal = lerpAngleShortest(-HALF_PI, -0.35, s);
    pilotPose = 'boarding_climb';
  } else {
    const s = smoothstep(0.68, 1.0, tBoard);
    const sillArc = Math.sin(s * Math.PI) * 0.26;
    localPilotX = lerp(-1.48, SEAT_LOCAL_X, s);
    localPilotY = lerp(waterLift + 2.22, waterLift + SEAT_LOCAL_Y, s) + sillArc;
    localPilotZ = lerp(LIFT_BEAM_Z, SEAT_LOCAL_Z, s);
    pilotYawLocal = lerpAngleShortest(-0.35, 0.0, s);
    pilotPose = tBoard >= 0.86 ? 'seated' : 'boarding_climb';
  }

  const u = 1 - tBoard;
  let localCamX: number;
  let localCamY: number;
  let localCamZ: number;
  if (u <= CAM_U_JOIN) {
    const t = clamp(u / CAM_U_JOIN, 0, 1);
    localCamX = cubicBezier1D(COCKPIT_EYE_X, CAM_C1_X, CAM_C2_X, CAM_J_X, t);
    localCamY = cubicBezier1D(COCKPIT_EYE_Y, CAM_C1_Y, CAM_C2_Y, CAM_J_Y, t) + waterLift;
    localCamZ = cubicBezier1D(COCKPIT_EYE_Z, CAM_C1_Z, CAM_C2_Z, CAM_J_Z, t);
  } else {
    const t = clamp((u - CAM_U_JOIN) / (1 - CAM_U_JOIN), 0, 1);
    localCamX = cubicBezier1D(CAM_J_X, CAM_Q1_X, CAM_Q2_X, CAM_EXT_X, t);
    localCamY = cubicBezier1D(CAM_J_Y, CAM_Q1_Y, CAM_Q2_Y, CAM_EXT_Y, t) + waterLift;
    localCamZ = cubicBezier1D(CAM_J_Z, CAM_Q1_Z, CAM_Q2_Z, CAM_EXT_Z, t);
  }

  let localLookX: number;
  let localLookY: number;
  let localLookZ: number;
  if (u <= LOOK_PAN_END_U) {
    const pan = smoothstep(0.0, LOOK_PAN_END_U, u);
    localLookX = lerp(COCKPIT_LOOK_X, LOOK_J_X, pan);
    localLookY = lerp(COCKPIT_LOOK_Y, LOOK_J_Y, pan) + waterLift;
    localLookZ = lerp(COCKPIT_LOOK_Z, LOOK_J_Z, pan);
  } else {
    const extT = clamp((u - LOOK_PAN_END_U) / (1 - LOOK_PAN_END_U), 0, 1);
    localLookX = cubicBezier1D(LOOK_J_X, LOOK_M1_X, LOOK_M2_X, LOOK_EXT_X, extT);
    localLookY = cubicBezier1D(LOOK_J_Y, LOOK_M1_Y, LOOK_M2_Y, LOOK_EXT_Y, extT) + waterLift;
    localLookZ = cubicBezier1D(LOOK_J_Z, LOOK_M1_Z, LOOK_M2_Z, LOOK_EXT_Z, extT);
  }

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  out.active = p < 1.0;
  out.direction = direction;
  out.fromMode = fromMode;
  out.toMode = toMode;
  out.craftTier = craftTier;
  out.progress = p;
  out.durationSec = STARDUST_DURATION_SEC;
  out.canopyOpen = clamp(canopyOpen, 0, 1);
  out.rampDeploy = clamp(rampDeploy, 0, 1);
  out.pilotYaw = yaw + pilotYawLocal;
  out.pilotPose = pilotPose;
  out.parkedCraftPos.x = px;
  out.parkedCraftPos.y = py;
  out.parkedCraftPos.z = pz;
  out.parkedCraftYaw = yaw;
  out.parkedOnWater = onWater;

  writeLocalToWorld(px, py, pz, cosY, sinY, localPilotX, localPilotY, localPilotZ, out.pilotWorldPos);
  writeLocalToWorld(px, py, pz, cosY, sinY, localCamX, localCamY, localCamZ, out.cameraPos);
  writeLocalToWorld(px, py, pz, cosY, sinY, localLookX, localLookY, localLookZ, out.cameraLookAt);
}

export function createStardustMount(): StardustMountHandle {
  const disposables: DisposableResource[] = [];
  const root = new THREE.Group();
  root.name = 'stardust_parked_mount';

  const weatheringUniforms = createCraftWeatheringUniforms();
  const weatherScratch = createCraftWeatheringState();
  const exterior = createStardustExterior({ weatheringUniforms });

  // Rename hatch pivots to match established boarding & camera clearance contracts
  const hullGroup = exterior.parts.hullGroup;
  hullGroup.name = 'stardust_hull_group';
  exterior.parts.portHatchPivot.name = 'stardust_gullwing_port';
  exterior.parts.stbdHatchPivot.name = 'stardust_gullwing_starboard';

  const exteriorEmissiveMats: THREE.MeshStandardMaterial[] = [];
  enforceMountPbrAndRenderOrder(exterior.group, exteriorEmissiveMats);
  root.add(exterior.group);

  // Subtle water-mode repulsor cushion halo under each landing foot (3 meshes; total mount = 38 < 45)
  const waterCushionMat = new THREE.MeshStandardMaterial({
    color: 0x1ee6f0,
    emissive: 0x00d4e6,
    emissiveIntensity: 0.0,
    roughness: safeRoughness(0.48),
    metalness: 0.18,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const cushionDiscGeo = new THREE.CylinderGeometry(0.38, 0.46, 0.04, 12, 1);
  disposables.push(waterCushionMat, cushionDiscGeo);

  const waterCushionGroup = new THREE.Group();
  waterCushionGroup.name = 'stardust_water_cushions';
  root.add(waterCushionGroup);
  const footAnchorXZ: readonly (readonly [number, number])[] = [
    [0.0, -2.52],
    [-2.52, 1.46],
    [2.52, 1.46],
  ];
  const waterCushionMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < footAnchorXZ.length; i++) {
    const [fx, fz] = footAnchorXZ[i];
    const cushion = new THREE.Mesh(cushionDiscGeo, waterCushionMat);
    cushion.name = `stardust_water_cushion_${i}`;
    cushion.position.set(fx, 0.0, fz);
    cushion.renderOrder = 3;
    cushion.visible = false;
    waterCushionGroup.add(cushion);
    waterCushionMeshes.push(cushion);
  }

  // -------------------------------------------------------------------------
  // Glowing Cyan-Gold Ionized Plasma Boarding Pad & Vertical Lift Beam (4 meshes)
  // -------------------------------------------------------------------------
  const plasmaPadGroup = new THREE.Group();
  plasmaPadGroup.name = 'stardust_plasma_pad';
  plasmaPadGroup.position.set(PAD_CENTER_X, LAND_PAD_HEIGHT_M, PAD_CENTER_Z);
  root.add(plasmaPadGroup);

  const padUniforms = {
    uTime: { value: 0.0 },
    uDeploy: { value: 0.0 },
    uOnWater: { value: 0.0 },
  };
  const plasmaPadMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: padUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uDeploy;
      uniform float uOnWater;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float ang = atan(p.y, p.x);

        float edgeMask = 1.0 - smoothstep(0.76, 1.0, r);
        float waveA = 0.5 + 0.5 * sin(r * 22.0 - uTime * 3.8);
        float waveB = 0.5 + 0.5 * sin(r * 11.0 - uTime * 2.2 + ang * 3.0);
        float ringRim = smoothstep(0.80, 0.90, r) * (1.0 - smoothstep(0.91, 0.98, r));
        float innerCore = 1.0 - smoothstep(0.18, 0.62, r);

        float c3 = abs(cos(ang * 3.0));
        float c32 = c3 * c3;
        float spoke = c32 * c32 * c32 * (1.0 - smoothstep(0.15, 0.92, r));

        vec3 cyanCol = vec3(0.05, 0.72, 0.78);
        vec3 goldCol = vec3(0.78, 0.64, 0.28);
        vec3 waterTint = vec3(0.08, 0.76, 0.72);
        vec3 baseCyan = mix(cyanCol, waterTint, uOnWater * 0.55);
        vec3 col = mix(baseCyan, goldCol, clamp(0.32 * waveB + 0.55 * ringRim + 0.24 * innerCore, 0.0, 1.0));

        float energy = (0.28 + 0.34 * waveA + 0.22 * innerCore + 0.25 * spoke) * edgeMask + 0.52 * ringRim;
        float alpha = clamp(energy * uDeploy * 0.72, 0.0, 0.72);
        vec3 finalRgb = clamp(col * (0.45 + 0.32 * energy) * uDeploy, 0.0, 0.78);
        gl_FragColor = vec4(finalRgb, alpha);
      }
    `,
  });
  const plasmaDiscGeo = new THREE.CircleGeometry(2.45, 48);
  plasmaDiscGeo.rotateX(-HALF_PI);
  const plasmaDisc = new THREE.Mesh(plasmaDiscGeo, plasmaPadMat);
  plasmaDisc.renderOrder = 3;
  plasmaPadGroup.add(plasmaDisc);

  const padRimGeo = new THREE.TorusGeometry(2.40, 0.028, 6, 48);
  padRimGeo.rotateX(HALF_PI);
  const padRimMat = new THREE.MeshStandardMaterial({
    color: 0xc6a252,
    emissive: 0x00d8e8,
    emissiveIntensity: 0.0,
    roughness: safeRoughness(0.46),
    metalness: 0.72,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const padRim = new THREE.Mesh(padRimGeo, padRimMat);
  padRim.position.y = 0.02;
  padRim.renderOrder = 3;
  plasmaPadGroup.add(padRim);

  const liftOffsetX = LIFT_BEAM_X - PAD_CENTER_X;
  const liftOffsetZ = LIFT_BEAM_Z - PAD_CENTER_Z;
  const liftUniforms = {
    uTime: { value: 0.0 },
    uDeploy: { value: 0.0 },
    uCanopyOpen: { value: 0.0 },
  };
  const liftBeamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: liftUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uDeploy;
      uniform float uCanopyOpen;
      varying vec2 vUv;

      void main() {
        float h = vUv.y;
        float bottomFade = smoothstep(0.0, 0.14, h);
        float topFade = 1.0 - smoothstep(0.68, 1.0, h);
        float chevrons = 0.5 + 0.5 * sin(h * 18.0 - uTime * 5.2);
        float streak = 0.65 + 0.35 * sin(vUv.x * 37.6991 + uTime * 2.0);
        float strength = uDeploy * (0.35 + 0.65 * uCanopyOpen);

        vec3 cyanCol = vec3(0.06, 0.68, 0.76);
        vec3 goldCol = vec3(0.76, 0.62, 0.28);
        vec3 col = mix(cyanCol, goldCol, h * 0.62 + 0.22 * chevrons);

        float alpha = clamp(bottomFade * topFade * (0.14 + 0.22 * chevrons) * streak * strength, 0.0, 0.42);
        vec3 finalRgb = clamp(col * (0.42 + 0.28 * chevrons) * strength, 0.0, 0.74);
        gl_FragColor = vec4(finalRgb, alpha);
      }
    `,
  });
  const liftHeight = 2.28;
  const liftBeamGeo = new THREE.CylinderGeometry(0.46, 0.68, liftHeight, 24, 1, true);
  const liftBeam = new THREE.Mesh(liftBeamGeo, liftBeamMat);
  liftBeam.position.set(liftOffsetX, liftHeight * 0.5 + 0.02, liftOffsetZ);
  liftBeam.renderOrder = 3;
  plasmaPadGroup.add(liftBeam);

  const liftNodeRingGeo = new THREE.TorusGeometry(0.66, 0.024, 6, 24);
  liftNodeRingGeo.rotateX(HALF_PI);
  const liftNodeRingMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00e5ff,
    emissiveIntensity: 0.0,
    roughness: safeRoughness(0.48),
    metalness: 0.22,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const liftNodeRing = new THREE.Mesh(liftNodeRingGeo, liftNodeRingMat);
  liftNodeRing.name = 'stardust_lift_node_ring';
  liftNodeRing.position.set(liftOffsetX, 0.016, liftOffsetZ);
  liftNodeRing.visible = false;
  liftNodeRing.renderOrder = 3;
  plasmaPadGroup.add(liftNodeRing);

  const bellyLight = new THREE.PointLight(0x52e6e0, 0.0, 7.5, 2.0);
  bellyLight.position.set(0, 1.02, -0.35);
  root.add(bellyLight);

  disposables.push(
    plasmaPadMat,
    plasmaDiscGeo,
    padRimGeo,
    padRimMat,
    liftBeamMat,
    liftBeamGeo,
    liftNodeRingGeo,
    liftNodeRingMat,
    bellyLight
  );

  // Mutable animation state (zero per-frame allocations)
  let currentSimTime = 0;
  let currentCanopy = 0;
  let currentRamp = 0;
  let currentOnWater = false;
  let disposed = false;

  const applyVisualState = (): void => {
    const bob = currentOnWater ? Math.sin(currentSimTime * 2.15) * 0.045 : 0;
    const rollBob = currentOnWater ? Math.sin(currentSimTime * 1.45 + 0.8) * 0.018 : 0;
    const hullBaseY = currentOnWater ? WATER_HULL_LIFT_M + bob : 0;

    hullGroup.position.y = hullBaseY;
    hullGroup.rotation.z = rollBob;

    // Symmetrical gull-wing prism doors pivot cleanly upward 0° -> 68°
    exterior.setHatchOpen(currentCanopy);

    // Plasma boarding pad floats cleanly above water when onWater === true
    const padBaseY = currentOnWater ? WATER_PAD_HEIGHT_M + bob * 0.55 : LAND_PAD_HEIGHT_M;
    plasmaPadGroup.position.y = padBaseY;

    const padActive = currentRamp > 0.005;
    const pulse = 0.5 + 0.5 * Math.sin(currentSimTime * 2.6);
    const ringRamp = smoothstep(0.62, 0.88, currentRamp);
    plasmaPadGroup.visible = padActive;
    if (padActive) {
      const padScale = lerp(0.18, 1.0, smoothstep(0.0, 0.65, currentRamp));
      plasmaDisc.scale.set(padScale, 1, padScale);
      padRim.scale.set(padScale, 1, padScale);
      padUniforms.uTime.value = currentSimTime;
      padUniforms.uDeploy.value = currentRamp;
      padUniforms.uOnWater.value = currentOnWater ? 1.0 : 0.0;

      padRimMat.opacity = currentRamp * 0.82;
      padRimMat.emissiveIntensity = safeEmissive(currentRamp * 0.54);

      liftUniforms.uTime.value = currentSimTime;
      liftUniforms.uDeploy.value = currentRamp;
      liftUniforms.uCanopyOpen.value = currentCanopy;
      liftBeam.visible = currentRamp > 0.04;
      liftBeam.scale.set(
        lerp(0.5, 1.0, currentRamp),
        lerp(0.25, 1.0, currentRamp),
        lerp(0.5, 1.0, currentRamp)
      );
      liftNodeRing.visible = ringRamp > 0.01;
      const ringScale = Math.min(padScale * 0.86, lerp(0.35, 0.86, currentRamp));
      liftNodeRing.scale.setScalar(ringScale);
      liftNodeRingMat.opacity = ringRamp * 0.72;
      liftNodeRingMat.emissiveIntensity = safeEmissive(
        ringRamp * (0.42 + 0.14 * (1 - pulse))
      );
      bellyLight.intensity = currentRamp * (0.55 + 0.12 * Math.sin(currentSimTime * 4.0));
      bellyLight.position.y = padBaseY + 0.96;
    } else {
      padUniforms.uDeploy.value = 0;
      liftUniforms.uDeploy.value = 0;
      padRimMat.opacity = 0;
      padRimMat.emissiveIntensity = 0;
      liftNodeRing.visible = false;
      liftNodeRingMat.opacity = 0;
      liftNodeRingMat.emissiveIntensity = 0;
      bellyLight.intensity = 0;
    }

    // Subtle water-mode repulsor cushion glow under tri-pod landing pads
    const cushionAlpha = currentOnWater ? 0.52 + 0.10 * Math.sin(currentSimTime * 3.0) : 0.0;
    waterCushionMat.opacity = cushionAlpha;
    waterCushionMat.emissiveIntensity = currentOnWater ? safeEmissive(0.56) : 0.0;
    for (let i = 0; i < waterCushionMeshes.length; i++) {
      waterCushionMeshes[i].visible = currentOnWater;
    }
  };

  const setParkedPose = (
    pos: Vec3,
    yaw: number,
    canopyOpen: number,
    rampDeploy: number,
    onWater: boolean
  ): void => {
    if (disposed) return;
    root.position.set(finiteOr(pos.x, 0), finiteOr(pos.y, 0), finiteOr(pos.z, 0));
    root.rotation.set(0, finiteOr(yaw, 0), 0);
    currentCanopy = clamp(finiteOr(canopyOpen, 0), 0, 1);
    currentRamp = clamp(finiteOr(rampDeploy, 0), 0, 1);
    currentOnWater = Boolean(onWater);
    applyVisualState();
  };

  const updateTransition = (
    state: BoardingTransitionState,
    dt: number,
    simTime: number
  ): void => {
    if (disposed) return;
    const safeDt = clamp(finiteOr(dt, 0), 0, 0.25);
    currentSimTime = Number.isFinite(simTime) ? simTime : currentSimTime + safeDt;
    setParkedPose(
      state.parkedCraftPos,
      state.parkedCraftYaw,
      state.canopyOpen,
      state.rampDeploy,
      state.parkedOnWater
    );
    exterior.setThrottle(currentRamp * 0.28);
    exterior.update(safeDt, currentSimTime);
    clampEmissiveList(exteriorEmissiveMats);
  };

  const setGearDeploy = (t: number): void => {
    if (disposed) return;
    exterior.setGearDeploy(clamp(finiteOr(t, 1), 0, 1));
  };

  const setControlSurfaces = (pitch: number, roll: number, yaw: number): void => {
    if (disposed) return;
    exterior.setControlSurfaces(finiteOr(pitch, 0), finiteOr(roll, 0), finiteOr(yaw, 0));
    clampEmissiveList(exteriorEmissiveMats);
  };

  const setWeathering = (
    scorch: number,
    frost: number,
    wetSalt: number,
    sand: number,
    scorchGlow: number
  ): void => {
    if (disposed) return;
    weatherScratch.scorch = clamp(finiteOr(scorch, 0), 0, 1);
    weatherScratch.frost = clamp(finiteOr(frost, 0), 0, 1);
    weatherScratch.wetSalt = clamp(finiteOr(wetSalt, 0), 0, 1);
    weatherScratch.sand = clamp(finiteOr(sand, 0), 0, 1);
    weatherScratch.scorchGlow = clamp(finiteOr(scorchGlow, 0), 0, 1);
    exterior.setWeatheringState(weatherScratch);
  };

  const setTerrainConform = (
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void => {
    if (disposed) return;
    exterior.setTerrainConform(finiteOr(pitchRad, 0), finiteOr(rollRad, 0), offsets);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    exterior.dispose();
    for (let i = 0; i < disposables.length; i++) {
      disposables[i].dispose();
    }
    disposables.length = 0;
    exteriorEmissiveMats.length = 0;
    waterCushionMeshes.length = 0;
    root.clear();
  };

  exterior.setGearDeploy(1);
  applyVisualState();

  return {
    visual: {
      group: root,
      updateTransition,
      setParkedPose,
      setGearDeploy,
      setControlSurfaces,
      setWeathering,
      setTerrainConform,
      dispose,
    },
    durationSec: STARDUST_DURATION_SEC,
    computeKeyframes: computeStardustKeyframes,
  };
}
