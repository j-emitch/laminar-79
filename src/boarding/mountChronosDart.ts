import * as THREE from 'three';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import { createChronosExterior } from '../render/crafts/chronosExterior';
import {
  applyCraftWeathering,
  createCraftWeatheringUniforms,
} from '../render/crafts/craftWeathering';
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
const WATER_HOVER_LIFT_M = 0.50;
const MIN_ROUGHNESS = 0.42;
const MAX_EMISSIVE = 0.85;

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

const PILOT_W1_X = -1.36;
const PILOT_W1_Y = 0.55;
const PILOT_W1_Z = -0.92;
const PILOT_W1_YAW = -Math.PI * 0.34;

const PILOT_W2_X = -1.06;
const PILOT_W2_Y = 0.91;
const PILOT_W2_Z = -1.40;
const PILOT_W2_YAW = -Math.PI * 0.18;

const PILOT_W3_X = 0.0;
const PILOT_W3_Y = 0.72;
const PILOT_W3_Z = -1.14;
const PILOT_W3_YAW = 0.0;

// Two-stage C1-continuous camera cubic Bezier control points (craft-local, u = 0 cockpit <-> u = 1 ext).
// Stage 1 (u in [0, CAM_U_JOIN]): exits straight port & upward above the sliding canopy rail
//   AABB (x in [-0.62, 0.62], y in [1.20, 1.74]+lift) with >= 0.45 m margin for all p in [0.05, 0.95].
// Stage 2 (u in [CAM_U_JOIN, 1]): smooth elevated port-forward sweep staying ahead of the forward-swept port wing leading edge.
const CAM_U_JOIN = 0.25;
const CAM_JOIN_TAN_SCALE = (1 - CAM_U_JOIN) / CAM_U_JOIN; // exact C1 speed & tangent match at seam

const CAM_COCKPIT_X = 0.0;
const CAM_COCKPIT_Y = 1.44;
const CAM_COCKPIT_Z = -1.26;
const CAM_C1_X = -2.75;
const CAM_C1_Y = 2.62;
const CAM_C1_Z = -1.75;
const CAM_C2_X = -2.55;
const CAM_C2_Y = 2.90;
const CAM_C2_Z = -2.25;
const CAM_J_X = -2.78;
const CAM_J_Y = 3.27;
const CAM_J_Z = -2.85;
const CAM_Q1_X = CAM_J_X + (CAM_J_X - CAM_C2_X) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Y = CAM_J_Y + (CAM_J_Y - CAM_C2_Y) * CAM_JOIN_TAN_SCALE;
const CAM_Q1_Z = CAM_J_Z + (CAM_J_Z - CAM_C2_Z) * CAM_JOIN_TAN_SCALE;
const CAM_Q2_X = -4.25;
const CAM_Q2_Y = 3.85;
const CAM_Q2_Z = -4.75;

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

const CAM_EXT_LAND_X = -4.25;
const CAM_EXT_LAND_Y = 3.75;
const CAM_EXT_LAND_Z = -4.75;
const LOOK_EXT_LAND_X = -1.05;
const LOOK_EXT_LAND_Y = 0.96;
const LOOK_EXT_LAND_Z = -1.08;

const CAM_EXT_WATER_X = -4.35;
const CAM_EXT_WATER_Y = 3.95;
const CAM_EXT_WATER_Z = -4.75;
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
      obj.renderOrder = 3;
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

  const w1y = PILOT_W1_Y + dockLift * 0.95;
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
  let u = 0;
  let pilotPose: Pilot3DPoseKind = 'standing_idle';

  if (direction === 'mount') {
    canopyOpen = 1 - smoothstep(0.90, 0.99, p);
    rampDeploy = 1 - smoothstep(0.60, 0.90, p);
    u = smoothstep(0.0, 0.90, p);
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

  let plx = w0x;
  let ply = w0y;
  let plz = w0z;
  let plyaw = w0Yaw;

  if (u <= 0.30) {
    const t = smoothstep(0.0, 0.30, u);
    plx = lerp(w0x, PILOT_W1_X, t);
    ply = lerp(w0y, w1y, t) + Math.sin(t * Math.PI) * 0.06;
    plz = lerp(w0z, PILOT_W1_Z, t);
    plyaw = lerpAngleShort(w0Yaw, PILOT_W1_YAW, t);
  } else if (u <= 0.70) {
    const t = smoothstep(0.30, 0.70, u);
    plx = lerp(PILOT_W1_X, PILOT_W2_X, t);
    ply = lerp(w1y, w2y, t) + Math.sin(t * Math.PI) * 0.05;
    plz = lerp(PILOT_W1_Z, PILOT_W2_Z, t) - Math.sin(t * Math.PI) * 0.04;
    plyaw = lerpAngleShort(PILOT_W1_YAW, PILOT_W2_YAW, t);
  } else {
    const t = smoothstep(0.70, 1.0, u);
    plx = lerp(PILOT_W2_X, PILOT_W3_X, t);
    ply = lerp(w2y, w3y, t) + Math.sin(t * Math.PI) * 0.14;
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
 * Tier 4 CHRONOS-X Emerald-Titanium Forward-Swept Waverider mount backed by
 * the upgraded `chronosExterior` hero airframe (`<= 32` drawables, `6` shadow casters,
 * shared `CraftWeatheringUniforms`) plus water-capable hydrofoil hover-dock skids.
 */
export function createChronosDartMount(): ChronosDartMountHandle {
  const group = new THREE.Group();
  group.name = 'chronos_dart_mount';

  const weatheringUniforms = createCraftWeatheringUniforms();
  const exterior = createChronosExterior({ weatheringUniforms });
  const exteriorEmissiveMats: THREE.MeshStandardMaterial[] = [];
  enforceMountPbrAndRenderOrder(exterior.group, exteriorEmissiveMats);
  group.add(exterior.group);

  const hullRoot =
    (exterior.group.getObjectByName('chronos_hull_root') as THREE.Group | undefined) ??
    exterior.group;
  const railLeftPivot = exterior.group.getObjectByName('chronos_boarding_rail_left') as
    | THREE.Group
    | undefined;
  const railRightPivot = exterior.group.getObjectByName('chronos_boarding_rail_right') as
    | THREE.Group
    | undefined;
  if (railLeftPivot) railLeftPivot.name = 'chronos_rail_left';
  if (railRightPivot) railRightPivot.name = 'chronos_rail_right';

  // Mount-only water-capable hydrofoil hover-dock skids (shown when onWater === true)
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

  const hullMidMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x203531,
      metalness: 0.68,
      roughness: 0.46,
      envMapIntensity: 0.56,
    })
  );
  applyCraftWeathering(hullMidMat, weatheringUniforms);
  const titaniumMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5c706b,
      metalness: 0.74,
      roughness: 0.46,
      envMapIntensity: 0.58,
    })
  );
  applyCraftWeathering(titaniumMat, weatheringUniforms);
  const emeraldMetalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x26b482,
      metalness: 0.64,
      roughness: 0.46,
      envMapIntensity: 0.54,
    })
  );
  applyCraftWeathering(emeraldMetalMat, weatheringUniforms);
  const skidPadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x141b19,
      metalness: 0.25,
      roughness: 0.78,
    })
  );
  applyCraftWeathering(skidPadMat, weatheringUniforms);
  const emeraldStripMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2de09f,
      emissive: 0x24d896,
      emissiveIntensity: 0.54,
      metalness: 0.25,
      roughness: 0.44,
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

  const hydroDockGroup = new THREE.Group();
  hydroDockGroup.name = 'chronos_hydrofoil_dock';
  group.add(hydroDockGroup);

  const foilStrutGeo = trackGeo(new THREE.BoxGeometry(0.11, 1.20, 0.34));
  const foilSkidGeo = trackGeo(new THREE.BoxGeometry(0.56, 0.11, 3.85));
  const foilTrimGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.032, 3.55));
  const foilPadGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.025, 0.88));
  const deckStripGeo = trackGeo(new THREE.BoxGeometry(0.40, 0.02, 3.10));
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
    for (const sz of [-0.95, 0.55]) {
      const fStrut = new THREE.Mesh(foilStrutGeo, titaniumMat);
      fStrut.position.set(side * -0.40, 0.49, sz);
      fStrut.rotation.z = side * 0.727;
      fPivot.add(fStrut);
    }

    const skid = new THREE.Mesh(foilSkidGeo, hullMidMat);
    skid.position.set(0, 0.0, -0.35);
    fPivot.add(skid);

    const deckStrip = new THREE.Mesh(deckStripGeo, skidPadMat);
    deckStrip.position.set(0, 0.062, -0.35);
    fPivot.add(deckStrip);

    const trim = new THREE.Mesh(foilTrimGeo, emeraldStripMat);
    trim.position.set(side * 0.28, 0.04, -0.35);
    fPivot.add(trim);

    for (const pz of [-1.35, 0.65]) {
      const glowPad = new THREE.Mesh(foilPadGeo, hydroGlowMat);
      glowPad.position.set(0, -0.062, pz);
      glowPad.renderOrder = 3;
      fPivot.add(glowPad);

      const ripple = new THREE.Mesh(rippleRingGeo, dockRippleMat);
      ripple.position.set(side * 1.92, 0.025, pz);
      ripple.renderOrder = 3;
      hydroDockGroup.add(ripple);
      rippleMeshes.push(ripple);
    }
  }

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

  const sharedDockGeos = new Set<THREE.BufferGeometry>([
    foilStrutGeo,
    foilSkidGeo,
    foilTrimGeo,
    foilPadGeo,
    deckStripGeo,
  ]);
  batchStaticSubtree(foilLeftPivot, {
    disposableGeometries: geos,
    sharedCacheGeometries: sharedDockGeos,
  });
  batchStaticSubtree(foilRightPivot, { disposableGeometries: geos });
  batchStaticSubtree(ventralFoilGroup, { disposableGeometries: geos });

  let disposed = false;
  let hydroDeploy = 0;
  let userGearDeploy = 1;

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

    if (snapWater || dt <= 0 || !waterMode) {
      hydroDeploy = targetHydro;
    } else {
      const rate = Math.min(1, clamp(dt, 0, 0.1) * 6.5);
      hydroDeploy = lerp(hydroDeploy, targetHydro, rate);
      if (Math.abs(hydroDeploy - targetHydro) < 0.002) hydroDeploy = targetHydro;
    }

    // 1. Forward-sliding emerald prism canopy rail driven by chronosExterior.setHatchOpen
    exterior.setHatchOpen(canopyOpen);

    // 2. Independently decouple boarding side rails from canopyOpen using rampDeploy
    const railEase = smoothstep(0, 1, rampDeploy);
    const railVisible = railEase > 0.015;
    if (railLeftPivot) {
      railLeftPivot.position.x = lerp(-0.46, -0.92, railEase);
      railLeftPivot.position.y = lerp(0.92, 0.72, railEase);
      railLeftPivot.scale.setScalar(lerp(0.15, 1.0, railEase));
      railLeftPivot.rotation.z = lerp(-0.68, 0.0, railEase);
      railLeftPivot.visible = railVisible;
    }
    if (railRightPivot) {
      railRightPivot.position.x = lerp(0.46, 0.92, railEase);
      railRightPivot.position.y = lerp(0.92, 0.72, railEase);
      railRightPivot.scale.setScalar(lerp(0.15, 1.0, railEase));
      railRightPivot.rotation.z = lerp(0.68, 0.0, railEase);
      railRightPivot.visible = railVisible;
    }

    // 3. Water-capable hydrofoil hover-dock mode (elevates hull & tucks gear above waves)
    const tScan = Number.isFinite(simTime) ? simTime : 0;
    const hd = smoothstep(0, 1, hydroDeploy);
    const bob = hd > 0.001 ? Math.sin(tScan * 1.9) * 0.045 * hd : 0;
    const rollBob = hd > 0.001 ? Math.sin(tScan * 1.35 + 0.8) * 0.014 * hd : 0;
    const pitchBob = hd > 0.001 ? Math.cos(tScan * 1.55) * 0.010 * hd : 0;

    hullRoot.position.y = hd * WATER_HOVER_LIFT_M + bob;
    hullRoot.rotation.z = rollBob;
    hullRoot.rotation.x = pitchBob;

    exterior.setGearDeploy(waterMode && hd > 0.01 ? lerp(userGearDeploy, 0.35, hd) : userGearDeploy);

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
        rippleMeshes[i].scale.setScalar(rScale + (i % 2) * 0.12);
      }
    } else {
      dockRippleMat.opacity = 0;
    }

    exterior.update(dt, tScan);
    clampEmissiveList(exteriorEmissiveMats);
  }

  function setParkedPose(
    pos: Vec3,
    yaw: number,
    canopyOpen: number,
    rampDeploy: number,
    onWater: boolean
  ): void {
    if (disposed) return;
    group.position.set(finiteOr(pos.x, 0), finiteOr(pos.y, 0), finiteOr(pos.z, 0));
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

  function setGearDeploy(t: number): void {
    if (disposed) return;
    userGearDeploy = clamp(finiteOr(t, 1), 0, 1);
    const hd = smoothstep(0, 1, hydroDeploy);
    exterior.setGearDeploy(hd > 0.01 ? lerp(userGearDeploy, 0.35, hd) : userGearDeploy);
  }

  function setControlSurfaces(pitch: number, roll: number, yaw: number): void {
    if (disposed) return;
    exterior.setControlSurfaces(finiteOr(pitch, 0), finiteOr(roll, 0), finiteOr(yaw, 0), 0);
  }

  function setWeathering(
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
    weatheringUniforms.uScorchGlow.value = clamp(finiteOr(scorchGlow, 0), 0, 1);
  }

  function setTerrainConform(
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void {
    if (disposed) return;
    exterior.setTerrainConform(finiteOr(pitchRad, 0), finiteOr(rollRad, 0), offsets);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    exterior.dispose();
    for (let i = 0; i < geos.length; i++) {
      geos[i].dispose();
    }
    geos.length = 0;
    for (let i = 0; i < mats.length; i++) {
      mats[i].dispose();
    }
    mats.length = 0;
    exteriorEmissiveMats.length = 0;
    rippleMeshes.length = 0;
    group.clear();
  }

  // Initialize parked rest state cleanly on land (gear resting at y = 0.00).
  applyArticulation(0, 0, false, 0, true, 0);

  return {
    visual: {
      group,
      updateTransition,
      setParkedPose,
      setGearDeploy,
      setControlSurfaces,
      setWeathering,
      setTerrainConform,
      dispose,
    },
    durationSec: DURATION_SEC,
    computeKeyframes: computeChronosDartKeyframes,
  };
}
