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
 *   - Every PBR material enforces roughness >= 0.44.
 *   - Every emissiveIntensity and custom GLSL RGB output is clamped <= 0.80
 *     so zero whiteout bloom blobs appear under UnrealBloomPass (threshold 0.94).
 *   - Zero dead GLSL uniforms; GLSL ES 1.00 safe; ascending smoothstep edges;
 *     zero pow() on potentially negative bases.
 *   - Zero per-frame heap allocations in updateTransition(), setParkedPose(),
 *     and computeKeyframes().
 *   - Idempotent dispose() releasing every geometry, material, and texture.
 */

import * as THREE from 'three';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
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
const GULL_WING_MAX_ANGLE_RAD = (68 * Math.PI) / 180; // 0° -> 68°
const WATER_HULL_LIFT_M = 0.52;
const WATER_PAD_HEIGHT_M = 0.24;
const LAND_PAD_HEIGHT_M = 0.035;
const MAX_EMISSIVE_INTENSITY = 0.80;
const MIN_PBR_ROUGHNESS = 0.44;
const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

const SPEC = CRAFT_SPECS.stardust;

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

// Dorsal gull-wing hinge line on spine arch
const HINGE_X = 0.14;
const HINGE_Y = 2.94;
const HINGE_Z = -0.40;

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

  // Continuous gull-wing door & plasma pad choreography driven by tBoard:
  //   0.00 (parked outside) -> 0.25 idle crack / glow (eliminates park & re-mount snap)
  //   0.00 -> 0.28 -> ramp smoothly 0.25 -> 1.0
  //   0.28 -> 0.80 (ramp 0.76) -> hold wide open / full lift
  //   0.80 (ramp 0.76) -> 1.00 (in flight) -> seal smoothly 1.0 -> 0.0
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

  // Keyframed pilot path:
  //   0.00 -> 0.28: step from wing-side onto glowing plasma pad lift column
  //   0.28 -> 0.68: smooth vertical levitation up beside open gull-wing aperture
  //   0.68 -> 1.00: glide cleanly over cockpit sill and settle into obsidian-gold seat
  let localPilotX = PILOT_START_X;
  let localPilotY = padY;
  let localPilotZ = PILOT_START_Z;
  let pilotYawLocal = -HALF_PI; // facing +X toward the craft & open port gull-wing door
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

  // Two-stage C1-continuous camera cubic Bezier sweep (u = 0 at cockpit eye, u = 1 at exterior hero)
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

  // Pan quickly from forward sightline onto pilot torso, then track levitation smoothly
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

/** Optional subtle procedural brushed-panel canvas texture (skipped cleanly in headless Node). */
function createObsidianPanelTexture(
  disposables: DisposableResource[]
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#19152b';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle brushed diagonal sheen streaks
  ctx.strokeStyle = 'rgba(198, 162, 82, 0.08)';
  ctx.lineWidth = 1;
  for (let i = -256; i < 512; i += 8) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 128, 256);
    ctx.stroke();
  }

  // Aerospace panel seam grid
  ctx.strokeStyle = 'rgba(8, 6, 16, 0.65)';
  ctx.lineWidth = 2;
  ctx.strokeRect(8, 8, 240, 240);
  ctx.beginPath();
  ctx.moveTo(128, 8);
  ctx.lineTo(128, 248);
  ctx.moveTo(8, 128);
  ctx.lineTo(248, 128);
  ctx.stroke();

  // Tiny gold corner rivets
  ctx.fillStyle = 'rgba(210, 174, 96, 0.35)';
  const rivets = [16, 120, 136, 240];
  for (let i = 0; i < rivets.length; i++) {
    for (let j = 0; j < rivets.length; j++) {
      ctx.beginPath();
      ctx.arc(rivets[i], rivets[j], 1.6, 0, TWO_PI);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(tex);
  return tex;
}

/** Build a sculpted faceted prism half-blade extruded cleanly along Y then laid flat in XZ. */
function createDeltaBladeGeometry(disposables: DisposableResource[]): THREE.BufferGeometry {
  // Defined in X (span outward from root) and Y (becomes +Z aft after rotation.x = Math.PI/2)
  const shape = new THREE.Shape();
  shape.moveTo(0.0, -0.32); // forward root fairing
  shape.lineTo(0.75, -0.02); // sculpted strake shoulder
  shape.lineTo(3.48, 1.48); // swept razor leading edge out to tip (x = 1.32 + 3.48 = 4.80 m!)
  shape.lineTo(3.52, 2.28); // squared angular blade tip
  shape.lineTo(2.42, 2.08); // notched trailing edge
  shape.lineTo(0.95, 2.48); // inner swept trailing chevron
  shape.lineTo(0.0, 2.15); // aft root fairing
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.055,
    bevelSize: 0.05,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.rotateX(HALF_PI);
  geo.translate(0, 0.07, 0);
  geo.computeVertexNormals();
  disposables.push(geo);
  return geo;
}

/** Build an extruded triangular gull-wing prism canopy panel frame rib. */
function createGullWingGlassGeometry(
  side: -1 | 1,
  disposables: DisposableResource[]
): THREE.BufferGeometry {
  // Defined in local hinge coordinates (x outward from spine, y sloping down to sill)
  // Using a faceted 3-station extruded prism panel spanning z in [-1.05, +1.05]
  const pts: number[] = [];
  const x0 = side * 0.03;
  const y0 = 0.0;
  const xMid = side * 0.62;
  const yMid = -0.22;
  const xEdge = side * 1.10;
  const yEdge = -0.84;

  const zF = -1.04;
  const zFN = -0.68;
  const zAN = 0.68;
  const zA = 1.04;

  // Inner tapered quad strip (spine -> upper knuckle)
  const addQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number
  ): void => {
    if (side > 0) {
      pts.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      pts.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
    } else {
      pts.push(ax, ay, az, cx, cy, cz, bx, by, bz);
      pts.push(ax, ay, az, dx, dy, dz, cx, cy, cz);
    }
  };

  // Roof prism pane
  addQuad(
    x0, y0, zFN,
    x0, y0, zAN,
    xMid, yMid, zAN * 1.04,
    xMid, yMid, zFN * 1.04
  );
  // Sloped side prism pane
  addQuad(
    xMid, yMid, zFN * 1.04,
    xMid, yMid, zAN * 1.04,
    xEdge, yEdge, zA * 0.90,
    xEdge, yEdge, zF * 0.90
  );
  // Forward brow wedge
  addQuad(
    x0, y0, zF,
    x0, y0, zFN,
    xMid, yMid, zFN * 1.04,
    xEdge * 0.80, yEdge * 0.72, zF * 0.92
  );
  // Aft quarter wedge
  addQuad(
    x0, y0, zAN,
    x0, y0, zA,
    xEdge * 0.80, yEdge * 0.72, zA * 0.92,
    xMid, yMid, zAN * 1.04
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.computeVertexNormals();
  disposables.push(geo);
  return geo;
}

/** Add a straight gold mullion strut between two local points (a -> b). */
function createStrutBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  mat: THREE.Material,
  disposables: DisposableResource[],
  unitCylGeo?: THREE.CylinderGeometry
): THREE.Mesh {
  const dir = b.clone().sub(a);
  const len = dir.length();
  let geo: THREE.CylinderGeometry;
  if (unitCylGeo) {
    geo = unitCylGeo;
  } else {
    geo = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
    disposables.push(geo);
  }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.scale.set(radius, Math.max(0.01, len), radius);
  if (len > 1e-5) {
    dir.normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  }
  return mesh;
}

export function createStardustMount(): StardustMountHandle {
  const disposables: DisposableResource[] = [];
  const root = new THREE.Group();
  root.name = 'stardust_parked_mount';

  // Hull elevates smoothly on water while landing gear & floating plasma pad stay water-aware
  const hullGroup = new THREE.Group();
  hullGroup.name = 'stardust_hull_group';
  root.add(hullGroup);

  const obsidianPanelMap = createObsidianPanelTexture(disposables);

  // Disciplined PBR Materials (roughness >= 0.44, emissiveIntensity <= 0.80)
  const obsidianHullMat = new THREE.MeshStandardMaterial({
    color: SPEC.shellColorHex,
    map: obsidianPanelMap,
    roughness: safeRoughness(0.46),
    metalness: 0.62,
    emissiveIntensity: 0,
  });
  const obsidianDarkMat = new THREE.MeshStandardMaterial({
    color: 0x0f0d1c,
    roughness: safeRoughness(0.58),
    metalness: 0.44,
    emissiveIntensity: 0,
  });
  const goldAlloyMat = new THREE.MeshStandardMaterial({
    color: SPEC.accentTrimHex,
    roughness: safeRoughness(0.44),
    metalness: 0.78,
    emissiveIntensity: 0,
  });
  const goldTrimMat = new THREE.MeshStandardMaterial({
    color: 0xd5b160,
    roughness: safeRoughness(0.48),
    metalness: 0.70,
    emissiveIntensity: 0,
  });
  const gunmetalMat = new THREE.MeshStandardMaterial({
    color: 0x313647,
    roughness: safeRoughness(0.54),
    metalness: 0.66,
    emissiveIntensity: 0,
  });
  const seatLeatherMat = new THREE.MeshStandardMaterial({
    color: 0x261f2d,
    roughness: safeRoughness(0.76),
    metalness: 0.08,
    emissiveIntensity: 0,
  });
  const canopyGlassMat = new THREE.MeshPhysicalMaterial({
    color: SPEC.canopyTintHex,
    transparent: true,
    opacity: 0.44,
    roughness: safeRoughness(0.44),
    metalness: 0.16,
    reflectivity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
    emissive: 0x382c16,
    emissiveIntensity: safeEmissive(0.18),
  });
  const goldGlowMat = new THREE.MeshStandardMaterial({
    color: SPEC.accentColorHex,
    emissive: SPEC.accentColorHex,
    emissiveIntensity: safeEmissive(0.68),
    roughness: safeRoughness(0.48),
    metalness: 0.22,
  });
  const cyanGlowMat = new THREE.MeshStandardMaterial({
    color: SPEC.secondaryColorHex,
    emissive: SPEC.secondaryColorHex,
    emissiveIntensity: safeEmissive(0.64),
    roughness: safeRoughness(0.48),
    metalness: 0.22,
  });
  const waterCushionMat = new THREE.MeshStandardMaterial({
    color: 0x1ee6f0,
    emissive: 0x00d4e6,
    emissiveIntensity: safeEmissive(0.0),
    roughness: safeRoughness(0.48),
    metalness: 0.18,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const portNavMat = new THREE.MeshStandardMaterial({
    color: 0xe6624f,
    emissive: 0xe6533e,
    emissiveIntensity: safeEmissive(0.62),
    roughness: safeRoughness(0.50),
    metalness: 0.2,
  });
  const stbdNavMat = new THREE.MeshStandardMaterial({
    color: 0x38dcb8,
    emissive: 0x2dd2ae,
    emissiveIntensity: safeEmissive(0.62),
    roughness: safeRoughness(0.50),
    metalness: 0.2,
  });

  disposables.push(
    obsidianHullMat,
    obsidianDarkMat,
    goldAlloyMat,
    goldTrimMat,
    gunmetalMat,
    seatLeatherMat,
    canopyGlassMat,
    goldGlowMat,
    cyanGlowMat,
    waterCushionMat,
    portNavMat,
    stbdNavMat
  );

  // Shared unit primitives
  const unitCylGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const nodeGeo = new THREE.OctahedronGeometry(0.14, 0);
  const navPipGeo = new THREE.OctahedronGeometry(0.085, 0);
  disposables.push(unitCylGeo, unitBoxGeo, nodeGeo, navPipGeo);

  // -------------------------------------------------------------------------
  // 1. Sculpted Gold-Obsidian Core Hull with Recessed Open Cockpit Well
  // -------------------------------------------------------------------------
  // Lower sculpted belly chassis (y = 1.28..1.92)
  const bellyGeo = new THREE.CylinderGeometry(1.52, 1.12, 0.64, 8, 1);
  bellyGeo.scale(1.06, 1.0, 1.98);
  bellyGeo.rotateY(Math.PI / 8);
  const bellyMesh = new THREE.Mesh(bellyGeo, obsidianHullMat);
  bellyMesh.position.set(0, 1.60, 0.05);
  disposables.push(bellyGeo);

  // Belly chamfer keel plate connecting cleanly to ventral vortex stator
  const keelGeo = new THREE.CylinderGeometry(1.05, 0.68, 0.24, 8, 1);
  keelGeo.scale(1.12, 1.0, 1.48);
  keelGeo.rotateY(Math.PI / 8);
  const keelMesh = new THREE.Mesh(keelGeo, goldAlloyMat);
  keelMesh.position.set(0, 1.24, -0.05);
  disposables.push(keelGeo);

  // Chiseled forward nose prow (forward -Z)
  const noseShape = new THREE.Shape();
  noseShape.moveTo(-1.35, 0.0);
  noseShape.lineTo(-0.82, 0.56);
  noseShape.lineTo(0.82, 0.56);
  noseShape.lineTo(1.35, 0.0);
  noseShape.lineTo(0.95, -0.44);
  noseShape.lineTo(-0.95, -0.44);
  noseShape.closePath();

  const noseGeo = new THREE.ExtrudeGeometry(noseShape, {
    depth: 1.72,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  noseGeo.translate(0, 0, -0.86);
  // Taper forward end downward into a sharp diamond-prism prow
  const nosePos = noseGeo.attributes.position;
  for (let i = 0; i < nosePos.count; i++) {
    const zVal = nosePos.getZ(i);
    if (zVal < 0) {
      const f = clamp(-zVal / 1.0, 0, 1);
      nosePos.setX(i, nosePos.getX(i) * (1 - 0.62 * f));
      nosePos.setY(i, nosePos.getY(i) * (1 - 0.56 * f) - 0.18 * f);
    }
  }
  noseGeo.computeVertexNormals();
  const noseMesh = new THREE.Mesh(noseGeo, obsidianHullMat);
  noseMesh.position.set(0, 1.88, -2.35);
  disposables.push(noseGeo);

  // Gold forward nose splitter crest
  const prowCrestGeo = new THREE.BoxGeometry(0.18, 0.10, 1.78);
  const prowCrestMesh = new THREE.Mesh(prowCrestGeo, goldTrimMat);
  prowCrestMesh.position.set(0, 2.08, -2.38);
  prowCrestMesh.rotation.x = 0.24;
  disposables.push(prowCrestGeo);

  // Recessed twin nose MHD chin scoop trim bars
  const scoopBarGeo = new THREE.BoxGeometry(0.58, 0.055, 0.08);
  disposables.push(scoopBarGeo);
  for (const side of [-1, 1] as const) {
    const scoop = new THREE.Mesh(scoopBarGeo, cyanGlowMat);
    scoop.position.set(side * 0.44, 1.56, -2.72);
    scoop.rotation.y = side * -0.45;
    hullGroup.add(scoop);
  }

  // Cockpit side sponsons framing the genuinely open top cockpit well (x in [-1.24, +1.24])
  const sponsonGeo = new THREE.BoxGeometry(0.46, 0.48, 2.38);
  const sillTrimGeo = new THREE.BoxGeometry(0.16, 0.065, 2.26);
  const cheekFlareGeo = new THREE.BoxGeometry(0.32, 0.22, 2.75);
  disposables.push(sponsonGeo, sillTrimGeo, cheekFlareGeo);

  for (const side of [-1, 1] as const) {
    const sponson = new THREE.Mesh(sponsonGeo, obsidianHullMat);
    sponson.position.set(side * 1.32, 1.86, -0.35);
    hullGroup.add(sponson);

    const sillTrim = new THREE.Mesh(sillTrimGeo, goldAlloyMat);
    sillTrim.position.set(side * 1.24, 2.11, -0.38);
    hullGroup.add(sillTrim);

    const cheek = new THREE.Mesh(cheekFlareGeo, goldTrimMat);
    cheek.position.set(side * 1.56, 1.72, -0.25);
    cheek.rotation.z = side * -0.42;
    hullGroup.add(cheek);
  }

  // Aft dorsal engine deck & faceted housing behind cockpit
  const aftDeckShape = new THREE.Shape();
  aftDeckShape.moveTo(-1.42, 0.0);
  aftDeckShape.lineTo(-0.92, 0.88);
  aftDeckShape.lineTo(0.92, 0.88);
  aftDeckShape.lineTo(1.42, 0.0);
  aftDeckShape.lineTo(1.18, -0.44);
  aftDeckShape.lineTo(-1.18, -0.44);
  aftDeckShape.closePath();

  const aftDeckGeo = new THREE.ExtrudeGeometry(aftDeckShape, {
    depth: 2.32,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  aftDeckGeo.translate(0, 0, -1.16);
  // Subtle taper toward rear nozzles
  const aftPos = aftDeckGeo.attributes.position;
  for (let i = 0; i < aftPos.count; i++) {
    const zVal = aftPos.getZ(i);
    if (zVal > 0.2) {
      const f = clamp((zVal - 0.2) / 1.1, 0, 1);
      aftPos.setY(i, aftPos.getY(i) * (1 - 0.26 * f));
      aftPos.setX(i, aftPos.getX(i) * (1 - 0.12 * f));
    }
  }
  aftDeckGeo.computeVertexNormals();
  const aftDeckMesh = new THREE.Mesh(aftDeckGeo, obsidianHullMat);
  aftDeckMesh.position.set(0, 1.98, 1.96);
  disposables.push(aftDeckGeo);

  // Dorsal spine arch & structural hinge beam spanning over the open cockpit
  const spineBeamGeo = new THREE.BoxGeometry(0.28, 0.14, 2.28);
  const spineBeam = new THREE.Mesh(spineBeamGeo, goldAlloyMat);
  spineBeam.position.set(0, HINGE_Y, HINGE_Z);
  disposables.push(spineBeamGeo);

  // Forward windshield pillar tying spine arch cleanly to nose cowl
  const frontPillarL = createStrutBetween(
    new THREE.Vector3(-0.10, HINGE_Y - 0.02, -1.50),
    new THREE.Vector3(-1.18, 2.12, -1.56),
    0.048,
    goldAlloyMat,
    disposables,
    unitCylGeo
  );
  const frontPillarR = createStrutBetween(
    new THREE.Vector3(0.10, HINGE_Y - 0.02, -1.50),
    new THREE.Vector3(1.18, 2.12, -1.56),
    0.048,
    goldAlloyMat,
    disposables,
    unitCylGeo
  );
  const aftArch = new THREE.Mesh(
    new THREE.BoxGeometry(1.96, 0.22, 0.28),
    goldAlloyMat
  );
  disposables.push(aftArch.geometry);
  aftArch.position.set(0, 2.80, 0.72);
  const spineFinGeo = new THREE.ConeGeometry(0.22, 1.38, 4);
  spineFinGeo.rotateX(HALF_PI);
  spineFinGeo.rotateZ(Math.PI / 4);
  spineFinGeo.scale(0.55, 1.15, 1.0);
  const spineFin = new THREE.Mesh(spineFinGeo, goldTrimMat);
  spineFin.position.set(0, 2.96, 1.48);
  disposables.push(spineFinGeo);

  // Smoked forward fixed prism windscreen pane
  const windshieldGeo = new THREE.BufferGeometry();
  const wsVerts = new Float32Array([
    -0.12, HINGE_Y - 0.02, -1.50,
    0.12, HINGE_Y - 0.02, -1.50,
    1.18, 2.12, -1.56,
    -0.12, HINGE_Y - 0.02, -1.50,
    1.18, 2.12, -1.56,
    -1.18, 2.12, -1.56,
  ]);
  windshieldGeo.setAttribute('position', new THREE.BufferAttribute(wsVerts, 3));
  windshieldGeo.computeVertexNormals();
  const windshieldMesh = new THREE.Mesh(windshieldGeo, canopyGlassMat);
  windshieldMesh.renderOrder = 3;
  disposables.push(windshieldGeo);

  hullGroup.add(
    bellyMesh,
    keelMesh,
    noseMesh,
    prowCrestMesh,
    aftDeckMesh,
    spineBeam,
    frontPillarL,
    frontPillarR,
    aftArch,
    spineFin,
    windshieldMesh
  );

  // -------------------------------------------------------------------------
  // 2. Interior Cockpit Tub (visible when gull-wing prism doors open 0°->68°)
  // -------------------------------------------------------------------------
  const cockpitGroup = new THREE.Group();
  cockpitGroup.name = 'stardust_cockpit_interior';
  hullGroup.add(cockpitGroup);

  const floorGeo = new THREE.BoxGeometry(2.14, 0.08, 2.10);
  const floorMesh = new THREE.Mesh(floorGeo, obsidianDarkMat);
  floorMesh.position.set(0, 1.56, -0.35);
  disposables.push(floorGeo);

  // Pilot bucket seat with gold bolster piping
  const seatBaseGeo = new THREE.BoxGeometry(0.62, 0.24, 0.56);
  const seatBase = new THREE.Mesh(seatBaseGeo, seatLeatherMat);
  seatBase.position.set(0, 1.70, -0.34);
  const seatBackGeo = new THREE.BoxGeometry(0.58, 0.72, 0.14);
  const seatBack = new THREE.Mesh(seatBackGeo, seatLeatherMat);
  seatBack.position.set(0, 2.10, -0.02);
  seatBack.rotation.x = -0.22;
  const headrestGeo = new THREE.BoxGeometry(0.32, 0.22, 0.14);
  const headrest = new THREE.Mesh(headrestGeo, goldTrimMat);
  headrest.position.set(0, 2.52, 0.06);
  headrest.rotation.x = -0.18;
  disposables.push(seatBaseGeo, seatBackGeo, headrestGeo);

  // Coaming dash & twin subtle prism displays
  const dashGeo = new THREE.BoxGeometry(1.74, 0.34, 0.54);
  const dashMesh = new THREE.Mesh(dashGeo, obsidianDarkMat);
  dashMesh.position.set(0, 2.02, -1.24);
  const hudBarGeo = new THREE.BoxGeometry(0.52, 0.16, 0.03);
  const hudBarC = new THREE.Mesh(hudBarGeo, cyanGlowMat);
  hudBarC.position.set(0, 2.18, -1.16);
  hudBarC.rotation.x = -0.45;
  const hudBarL = new THREE.Mesh(hudBarGeo, goldGlowMat);
  hudBarL.scale.set(0.62, 0.72, 1);
  hudBarL.position.set(-0.56, 2.14, -1.10);
  hudBarL.rotation.set(-0.4, 0.35, 0);
  const hudBarR = new THREE.Mesh(hudBarGeo, goldGlowMat);
  hudBarR.scale.set(0.62, 0.72, 1);
  hudBarR.position.set(0.56, 2.14, -1.10);
  hudBarR.rotation.set(-0.4, -0.35, 0);
  disposables.push(dashGeo, hudBarGeo);

  // Control yoke column
  const yokeStem = new THREE.Mesh(unitCylGeo, gunmetalMat);
  yokeStem.position.set(0, 1.84, -0.96);
  yokeStem.scale.set(0.036, 0.42, 0.036);
  yokeStem.rotation.x = 0.25;
  const yokeBar = new THREE.Mesh(unitBoxGeo, goldAlloyMat);
  yokeBar.position.set(0, 2.02, -0.90);
  yokeBar.scale.set(0.36, 0.04, 0.05);

  // Interior subtle cockpit cyan footwell sill glow
  const sillGlowGeo = new THREE.BoxGeometry(0.035, 0.035, 1.65);
  const sillGlowL = new THREE.Mesh(sillGlowGeo, cyanGlowMat);
  sillGlowL.position.set(-1.02, 1.72, -0.35);
  const sillGlowR = new THREE.Mesh(sillGlowGeo, cyanGlowMat);
  sillGlowR.position.set(1.02, 1.72, -0.35);
  disposables.push(sillGlowGeo);

  cockpitGroup.add(
    floorMesh,
    seatBase,
    seatBack,
    headrest,
    dashMesh,
    hudBarC,
    hudBarL,
    hudBarR,
    yokeStem,
    yokeBar,
    sillGlowL,
    sillGlowR
  );

  // -------------------------------------------------------------------------
  // 3. Twin Symmetrical Gull-Wing Prism Canopy Doors (0° -> 68° upward)
  // -------------------------------------------------------------------------
  const createGullWingDoor = (side: -1 | 1): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.name = side < 0 ? 'stardust_gullwing_port' : 'stardust_gullwing_starboard';
    pivot.position.set(side * HINGE_X, HINGE_Y, HINGE_Z);

    // Smoked amber-gold faceted prism glass panels
    const glassGeo = createGullWingGlassGeometry(side, disposables);
    const glassMesh = new THREE.Mesh(glassGeo, canopyGlassMat);
    glassMesh.renderOrder = 3;
    pivot.add(glassMesh);

    // Outer perimeter & facet ribs in brushed gold alloy
    const hF = new THREE.Vector3(side * 0.03, 0.0, -1.04);
    const hFN = new THREE.Vector3(side * 0.03, 0.0, -0.68);
    const hAN = new THREE.Vector3(side * 0.03, 0.0, 0.68);
    const hA = new THREE.Vector3(side * 0.03, 0.0, 1.04);
    const mFN = new THREE.Vector3(side * 0.62, -0.22, -0.71);
    const mAN = new THREE.Vector3(side * 0.62, -0.22, 0.71);
    const eF = new THREE.Vector3(side * 1.10, -0.84, -0.94);
    const eA = new THREE.Vector3(side * 1.10, -0.84, 0.94);

    const framePairs: Array<[THREE.Vector3, THREE.Vector3, number]> = [
      [hF, hA, 0.045], // hinge spine bar
      [eF, eA, 0.048], // lower sill latching rail
      [hF, eF, 0.042], // forward brow rib
      [hA, eA, 0.042], // aft quarter rib
      [hFN, mFN, 0.036],
      [mFN, eF, 0.032],
      [hAN, mAN, 0.036],
      [mAN, eA, 0.032],
      [mFN, mAN, 0.038], // longitudinal prism shoulder rib
    ];
    for (let i = 0; i < framePairs.length; i++) {
      const [pA, pB, r] = framePairs[i];
      pivot.add(createStrutBetween(pA, pB, r, goldAlloyMat, disposables, unitCylGeo));
    }

    // Two articulated hinge knuckles anchored along dorsal spine rail
    const knuckleGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.24, 8);
    knuckleGeo.rotateX(HALF_PI);
    disposables.push(knuckleGeo);
    for (const zOff of [-0.52, 0.52]) {
      const knuckle = new THREE.Mesh(knuckleGeo, gunmetalMat);
      knuckle.position.set(0, 0, zOff);
      pivot.add(knuckle);
    }

    // Subtle glowing gold leading-edge strip along outer sill lip
    const sillStrip = new THREE.Mesh(unitBoxGeo, goldGlowMat);
    sillStrip.scale.set(0.028, 0.028, 1.72);
    sillStrip.position.set(side * 1.10, -0.81, 0.0);
    pivot.add(sillStrip);

    // Subtle interior cyan gasket strip visible when gull-wing opens upward
    const innerSeal = new THREE.Mesh(unitBoxGeo, cyanGlowMat);
    innerSeal.scale.set(0.024, 0.024, 1.62);
    innerSeal.position.set(side * 1.04, -0.78, 0.0);
    pivot.add(innerSeal);

    return pivot;
  };

  const portCanopyPivot = createGullWingDoor(-1);
  const stbdCanopyPivot = createGullWingDoor(1);
  hullGroup.add(portCanopyPivot, stbdCanopyPivot);

  // -------------------------------------------------------------------------
  // 4. Swept Delta Blades (9.6 m wingspan) & Wingtip Nav LEDs
  // -------------------------------------------------------------------------
  const baseBladeGeo = createDeltaBladeGeometry(disposables);
  const rootFairingGeo = new THREE.BoxGeometry(0.85, 0.34, 2.35);
  const bladeTrimGeo = new THREE.BoxGeometry(3.12, 0.055, 0.085);
  const wingletGeo = new THREE.BoxGeometry(0.085, 0.52, 0.88);
  disposables.push(rootFairingGeo, bladeTrimGeo, wingletGeo);

  for (const side of [-1, 1] as const) {
    const wingGroup = new THREE.Group();
    wingGroup.position.set(side * 1.28, 1.82, 0.02);

    const blade = new THREE.Mesh(baseBladeGeo, obsidianHullMat);
    if (side < 0) {
      // Avoid negative scale lighting quirks by reflecting geometry and restoring outward winding
      const portBladeGeo = baseBladeGeo.clone();
      portBladeGeo.scale(-1, 1, 1);
      if (portBladeGeo.index === null) {
        const pAttr = portBladeGeo.attributes.position;
        for (let i = 0; i < pAttr.count; i += 3) {
          const bx = pAttr.getX(i + 1);
          const by = pAttr.getY(i + 1);
          const bz = pAttr.getZ(i + 1);
          pAttr.setXYZ(i + 1, pAttr.getX(i + 2), pAttr.getY(i + 2), pAttr.getZ(i + 2));
          pAttr.setXYZ(i + 2, bx, by, bz);
        }
      }
      portBladeGeo.computeVertexNormals();
      disposables.push(portBladeGeo);
      blade.geometry = portBladeGeo;
    }

    // Root fairing tying delta blade cleanly into fuselage sponson
    const fairing = new THREE.Mesh(rootFairingGeo, goldAlloyMat);
    fairing.position.set(side * 0.25, 0.06, 0.96);

    // Swept gold leading-edge armor strip aligned flush to blade edge
    const leTrim = new THREE.Mesh(bladeTrimGeo, goldTrimMat);
    leTrim.position.set(side * 2.115, 0.14, 0.73);
    leTrim.rotation.y = side * -0.502;

    // Subtle trailing-edge cyan MHD trim slit
    const teTrim = new THREE.Mesh(unitBoxGeo, cyanGlowMat);
    teTrim.scale.set(1.52, 0.042, 0.048);
    teTrim.position.set(side * 1.685, 0.08, 2.28);
    teTrim.rotation.y = side * 0.266;

    // Canted downward bladelet tip (clean right-handed X span = ±4.80 m)
    const winglet = new THREE.Mesh(wingletGeo, goldAlloyMat);
    winglet.position.set(side * 3.52, -0.14, 1.88);
    winglet.rotation.z = side * 0.32;

    // Tip nav LED (restrained non-blooming emissive <= 0.62)
    const navLed = new THREE.Mesh(navPipGeo, side < 0 ? portNavMat : stbdNavMat);
    navLed.position.set(side * 3.56, 0.14, 1.54);

    wingGroup.add(blade, fairing, leTrim, teTrim, winglet, navLed);
    hullGroup.add(wingGroup);
  }

  // -------------------------------------------------------------------------
  // 5. Twin Glowing Vortex Rings (recessed inside gold shrouds, physically braced)
  // -------------------------------------------------------------------------
  // Ring A: Outer Harmonic Halo Ring encircling core hull (r = 3.05 m)
  const outerRingFrame = new THREE.Group();
  outerRingFrame.position.set(0, 1.98, 0.52);
  const outerShroudGeo = new THREE.TorusGeometry(3.08, 0.145, 8, 36);
  outerShroudGeo.rotateX(HALF_PI);
  const outerShroud = new THREE.Mesh(outerShroudGeo, goldAlloyMat);
  outerRingFrame.add(outerShroud);
  disposables.push(outerShroudGeo);

  // 4 sculpted radial pylon arms bridging the outer vortex shroud directly to core hull/wings
  const pylonGeo = new THREE.BoxGeometry(0.18, 0.12, 1.85);
  disposables.push(pylonGeo);
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const pylon = new THREE.Mesh(pylonGeo, obsidianDarkMat);
    pylon.position.set(Math.sin(ang) * 2.15, -0.02, Math.cos(ang) * 2.15);
    pylon.rotation.y = ang;
    outerRingFrame.add(pylon);
  }

  // Counter-rotating luminous plasma core recessed inside outer ring shroud
  const outerVortexSpin = new THREE.Group();
  outerVortexSpin.name = 'stardust_outer_vortex_ring';
  const outerPlasmaGeo = new THREE.TorusGeometry(3.08, 0.068, 6, 36);
  outerPlasmaGeo.rotateX(HALF_PI);
  const outerPlasma = new THREE.Mesh(outerPlasmaGeo, goldGlowMat);
  outerVortexSpin.add(outerPlasma);
  disposables.push(outerPlasmaGeo);

  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TWO_PI;
    const node = new THREE.Mesh(nodeGeo, i % 2 === 0 ? cyanGlowMat : goldGlowMat);
    node.position.set(Math.cos(ang) * 3.08, 0.0, Math.sin(ang) * 3.08);
    node.scale.setScalar(0.72);
    outerVortexSpin.add(node);
  }
  outerRingFrame.add(outerVortexSpin);
  hullGroup.add(outerRingFrame);

  // Ring B: Ventral MHD Vortex Ring recessed directly beneath belly facing plasma pad
  const ventralRingFrame = new THREE.Group();
  ventralRingFrame.position.set(0, 1.18, -0.35);
  const ventralShroudGeo = new THREE.TorusGeometry(1.52, 0.11, 8, 32);
  ventralShroudGeo.rotateX(HALF_PI);
  const ventralShroud = new THREE.Mesh(ventralShroudGeo, obsidianDarkMat);
  ventralRingFrame.add(ventralShroud);
  disposables.push(ventralShroudGeo);

  // 3 short belly mount brackets locking ventral ring to keel
  for (let i = 0; i < 3; i++) {
    const ang = (i * TWO_PI) / 3;
    const bracket = new THREE.Mesh(unitBoxGeo, goldAlloyMat);
    bracket.scale.set(0.14, 0.28, 0.56);
    bracket.position.set(Math.sin(ang) * 1.24, 0.12, Math.cos(ang) * 1.24);
    bracket.rotation.y = ang;
    ventralRingFrame.add(bracket);
  }

  const ventralVortexSpin = new THREE.Group();
  ventralVortexSpin.name = 'stardust_ventral_vortex_ring';
  const ventralPlasmaGeo = new THREE.TorusGeometry(1.48, 0.055, 6, 32);
  ventralPlasmaGeo.rotateX(HALF_PI);
  const ventralPlasma = new THREE.Mesh(ventralPlasmaGeo, cyanGlowMat);
  ventralVortexSpin.add(ventralPlasma);
  disposables.push(ventralPlasmaGeo);

  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * TWO_PI;
    const pip = new THREE.Mesh(navPipGeo, i % 2 === 0 ? goldGlowMat : cyanGlowMat);
    pip.position.set(Math.cos(ang) * 1.48, -0.02, Math.sin(ang) * 1.48);
    ventralVortexSpin.add(pip);
  }
  ventralRingFrame.add(ventralVortexSpin);
  hullGroup.add(ventralRingFrame);

  // Twin recessed aft MHD exhaust nozzles + tail gold marker LED
  const nozzleOuterGeo = new THREE.CylinderGeometry(0.46, 0.56, 0.48, 8, 1);
  nozzleOuterGeo.rotateX(HALF_PI);
  const nozzleInnerGeo = new THREE.CylinderGeometry(0.32, 0.36, 0.14, 8, 1);
  nozzleInnerGeo.rotateX(HALF_PI);
  disposables.push(nozzleOuterGeo, nozzleInnerGeo);

  for (const side of [-1, 1] as const) {
    const nzOuter = new THREE.Mesh(nozzleOuterGeo, gunmetalMat);
    nzOuter.position.set(side * 0.86, 1.96, 3.16);
    const nzInner = new THREE.Mesh(nozzleInnerGeo, side < 0 ? cyanGlowMat : goldGlowMat);
    nzInner.position.set(side * 0.86, 1.96, 3.24);
    hullGroup.add(nzOuter, nzInner);
  }
  const tailNav = new THREE.Mesh(navPipGeo, goldGlowMat);
  tailNav.position.set(0, 2.74, 2.18);
  hullGroup.add(tailNav);

  // -------------------------------------------------------------------------
  // 6. Articulated Tri-Pod Landing Pads (bottom flush at y = 0.0 on land)
  // -------------------------------------------------------------------------
  const landingLegsGroup = new THREE.Group();
  landingLegsGroup.name = 'stardust_landing_pads';
  hullGroup.add(landingLegsGroup);

  const footPadGeo = new THREE.CylinderGeometry(0.34, 0.42, 0.09, 6, 1);
  const cushionDiscGeo = new THREE.CylinderGeometry(0.38, 0.46, 0.04, 12, 1);
  disposables.push(footPadGeo, cushionDiscGeo);

  const legSpecs: Array<{
    hipX: number; hipY: number; hipZ: number;
    footX: number; footZ: number;
  }> = [
    { hipX: 0.0, hipY: 1.48, hipZ: -1.96, footX: 0.0, footZ: -2.55 },
    { hipX: -1.28, hipY: 1.56, hipZ: 0.92, footX: -2.65, footZ: 1.55 },
    { hipX: 1.28, hipY: 1.56, hipZ: 0.92, footX: 2.65, footZ: 1.55 },
  ];

  const waterCushionMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < legSpecs.length; i++) {
    const leg = legSpecs[i];
    const footY = 0.045; // pad height = 0.09 -> bottom sits EXACTLY at y = 0.0!
    const hip = new THREE.Vector3(leg.hipX, leg.hipY, leg.hipZ);
    const ankle = new THREE.Vector3(leg.footX, footY + 0.06, leg.footZ);

    // Primary obsidian strut + parallel gold hydraulic actuator
    const mainStrut = createStrutBetween(hip, ankle, 0.072, gunmetalMat, disposables, unitCylGeo);
    const auxHip = new THREE.Vector3(leg.hipX * 0.85, leg.hipY - 0.14, leg.hipZ * 0.94);
    const auxAnkle = new THREE.Vector3(
      leg.footX + (leg.footX === 0 ? 0 : Math.sign(leg.footX) * -0.14),
      footY + 0.14,
      leg.footZ
    );
    const damper = createStrutBetween(auxHip, auxAnkle, 0.036, goldAlloyMat, disposables, unitCylGeo);

    const footPad = new THREE.Mesh(footPadGeo, obsidianDarkMat);
    footPad.position.set(leg.footX, footY, leg.footZ);
    const padCollar = new THREE.Mesh(footPadGeo, goldAlloyMat);
    padCollar.scale.set(0.62, 0.65, 0.62);
    padCollar.position.set(leg.footX, footY + 0.055, leg.footZ);

    // Water-mode cyan repulsor cushion halo under each landing pad
    const cushion = new THREE.Mesh(cushionDiscGeo, waterCushionMat);
    cushion.position.set(leg.footX, 0.0, leg.footZ);
    cushion.renderOrder = 3;
    waterCushionMeshes.push(cushion);

    landingLegsGroup.add(mainStrut, damper, footPad, padCollar, cushion);
  }

  // -------------------------------------------------------------------------
  // 7. Glowing Cyan-Gold Ionized Plasma Boarding Pad & Vertical Lift Beam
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

        // Clean outer circular cutoff (strictly ascending smoothstep edges)
        float edgeMask = 1.0 - smoothstep(0.76, 1.0, r);

        // Concentric pulsing ionization ripples radiating outward
        float waveA = 0.5 + 0.5 * sin(r * 22.0 - uTime * 3.8);
        float waveB = 0.5 + 0.5 * sin(r * 11.0 - uTime * 2.2 + ang * 3.0);
        float ringRim = smoothstep(0.80, 0.90, r) * (1.0 - smoothstep(0.91, 0.98, r));
        float innerCore = 1.0 - smoothstep(0.18, 0.62, r);

        // Subtle hexagonal prism lattice hint (GLSL ES 1.00 safe, zero pow(0, k))
        float c3 = abs(cos(ang * 3.0));
        float c32 = c3 * c3;
        float spoke = c32 * c32 * c32 * (1.0 - smoothstep(0.15, 0.92, r));

        // Cyan-gold palette blended smoothly (slightly cooler aqua over water)
        vec3 cyanCol = vec3(0.05, 0.72, 0.78);
        vec3 goldCol = vec3(0.78, 0.64, 0.28);
        vec3 waterTint = vec3(0.08, 0.76, 0.72);
        vec3 baseCyan = mix(cyanCol, waterTint, uOnWater * 0.55);
        vec3 col = mix(baseCyan, goldCol, clamp(0.32 * waveB + 0.55 * ringRim + 0.24 * innerCore, 0.0, 1.0));

        float energy = (0.28 + 0.34 * waveA + 0.22 * innerCore + 0.25 * spoke) * edgeMask + 0.52 * ringRim;
        float alpha = clamp(energy * uDeploy * 0.72, 0.0, 0.72);
        // Strictly capped below UnrealBloomPass threshold 0.94 -> zero whiteout blobs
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

  // Subtle recessed metallic containment ring edging the ionized pad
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

  // Focused port-side levitation lift column aligning with pilot ascent path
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
  const liftNodeRing = new THREE.Mesh(liftNodeRingGeo, cyanGlowMat);
  liftNodeRing.position.set(liftOffsetX, 0.03, liftOffsetZ);
  plasmaPadGroup.add(liftNodeRing);

  // Restrained dynamic bounce light beneath hull belly (illuminates pad & ground/water)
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
    bellyLight
  );

  // Batch static same-material sub-meshes across rigid frames while preserving articulated/toggled nodes.
  const stardustSharedGeos = new Set<THREE.BufferGeometry>([
    unitCylGeo,
    unitBoxGeo,
    nodeGeo,
    navPipGeo,
  ]);
  batchStaticSubtree(hullGroup, {
    protectedObjects: new Set<THREE.Object3D>([
      portCanopyPivot,
      stbdCanopyPivot,
      outerVortexSpin,
      ventralVortexSpin,
      ...waterCushionMeshes,
    ]),
    disposableGeometries: disposables,
    sharedCacheGeometries: stardustSharedGeos,
  });
  batchStaticSubtree(portCanopyPivot, {
    disposableGeometries: disposables,
    sharedCacheGeometries: stardustSharedGeos,
  });
  batchStaticSubtree(stbdCanopyPivot, {
    disposableGeometries: disposables,
    sharedCacheGeometries: stardustSharedGeos,
  });
  batchStaticSubtree(outerVortexSpin, {
    disposableGeometries: disposables,
    sharedCacheGeometries: stardustSharedGeos,
  });
  batchStaticSubtree(ventralVortexSpin, {
    disposableGeometries: disposables,
    sharedCacheGeometries: stardustSharedGeos,
  });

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
    // Right-handed +Z rule: port (-X) rotates by -angle, starboard (+X) rotates by +angle
    const doorAngle = currentCanopy * GULL_WING_MAX_ANGLE_RAD;
    portCanopyPivot.rotation.z = -doorAngle;
    stbdCanopyPivot.rotation.z = doorAngle;

    // Plasma boarding pad floats cleanly above water when onWater === true
    const padBaseY = currentOnWater ? WATER_PAD_HEIGHT_M + bob * 0.55 : LAND_PAD_HEIGHT_M;
    plasmaPadGroup.position.y = padBaseY;

    const padActive = currentRamp > 0.005;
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
      liftBeam.scale.set(lerp(0.5, 1.0, currentRamp), lerp(0.25, 1.0, currentRamp), lerp(0.5, 1.0, currentRamp));
      liftNodeRing.scale.setScalar(lerp(0.4, 1.0, currentRamp));
      bellyLight.intensity = currentRamp * (0.55 + 0.12 * Math.sin(currentSimTime * 4.0));
      bellyLight.position.y = padBaseY + 0.96;
    } else {
      padUniforms.uDeploy.value = 0;
      liftUniforms.uDeploy.value = 0;
      padRimMat.opacity = 0;
      padRimMat.emissiveIntensity = 0;
      bellyLight.intensity = 0;
    }

    // Subtle water-mode repulsor cushion glow under tri-pod landing pads
    const cushionAlpha = currentOnWater ? 0.52 + 0.10 * Math.sin(currentSimTime * 3.0) : 0.0;
    waterCushionMat.opacity = cushionAlpha;
    waterCushionMat.emissiveIntensity = currentOnWater ? safeEmissive(0.56) : 0.0;
    for (let i = 0; i < waterCushionMeshes.length; i++) {
      waterCushionMeshes[i].visible = currentOnWater;
    }

    // Continuous counter-rotation of twin recessed harmonic vortex rings
    const spinBoost = 1.0 + currentRamp * 1.45;
    outerVortexSpin.rotation.y = currentSimTime * 0.34 * spinBoost;
    ventralVortexSpin.rotation.y = -currentSimTime * 0.62 * spinBoost;

    // Gentle restrained emissive pulse capped strictly <= 0.80
    const pulse = 0.5 + 0.5 * Math.sin(currentSimTime * 2.6);
    goldGlowMat.emissiveIntensity = safeEmissive(0.54 + 0.16 * pulse + 0.08 * currentRamp);
    cyanGlowMat.emissiveIntensity = safeEmissive(0.50 + 0.14 * (1 - pulse) + 0.10 * currentRamp);
  };

  const setParkedPose = (
    pos: Vec3,
    yaw: number,
    canopyOpen: number,
    rampDeploy: number,
    onWater: boolean
  ): void => {
    if (disposed) return;
    root.position.set(
      finiteOr(pos.x, 0),
      finiteOr(pos.y, 0),
      finiteOr(pos.z, 0)
    );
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
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < disposables.length; i++) {
      disposables[i].dispose();
    }
    disposables.length = 0;
    root.clear();
  };

  applyVisualState();

  return {
    visual: {
      group: root,
      updateTransition,
      setParkedPose,
      dispose,
    },
    durationSec: STARDUST_DURATION_SEC,
    computeKeyframes: computeStardustKeyframes,
  };
}
