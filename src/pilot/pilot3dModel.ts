import * as THREE from 'three';
import { getCockpitPbrMaps, type CockpitPbrLibrary } from '../cockpit/pbrTextures';
import { batchStaticSubtree, countSceneDrawables } from '../perf/geometryOptimizer';
import { bakeVertexCreviceAO } from '../render/ambientOcclusion';
import { SUBSURFACE_SCATTER_GLSL } from '../render/subsurfaceShaders';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import type { JourneymanToolKind, Pilot3DPoseKind } from '../sim/vehicleMode';
import {
  createExpressiveMotionOutput,
  createExpressiveMotionState,
  resetExpressiveMotionState,
  stepExpressiveMotion,
  type ExpressiveMotionInput,
} from './expressiveMotion';
import {
  createEmptyGaitFrame,
  createEmptyGaitParams,
  evaluateGaitFrame,
  getGaitRegimeParams,
  mapPoseToGaitRegime,
  type FootGaitFrame,
  type GaitFrame,
} from './gaitBiomechanics';
import {
  computeForefootToeRoll,
  computeSlopePelvisAndAnkles,
  createClavicleShoulderResult,
  createContactPinState,
  createForefootToeRollResult,
  createLimitedTwoBoneIKResult,
  createSlopePelvisAnkleResult,
  createSpineSplitResult,
  DEFAULT_STANCE_PIN_MAX_DRIFT_M,
  DEFAULT_STANCE_PIN_MAX_YAW_DELTA_RAD,
  ELBOW_IK_LIMITS,
  evaluateStancePinReanchor,
  KNEE_IK_LIMITS,
  PILOT_RIG_METRICS,
  resetContactPinState as resetIkContactPinState,
  solveClavicleShoulder,
  solveLimitedTwoBoneIK,
  splitSpineCounterRotation,
  STANCE_PIN_LEFT_MIDLINE_X,
  STANCE_PIN_RIGHT_MIDLINE_X,
  stepContactPinning,
  type ContactPinState,
  type LimitedTwoBoneIKResult,
  type StancePinReanchorResult,
  type Vec3 as IkVec3,
} from './pilotIkRig';
import {
  createPilotSecondaryState,
  DEFAULT_PILOT_ANCHORS,
  DEFAULT_SURFACE_GRAVITY,
  resetPilotSecondaryState,
  stepPilotSecondaryPhysics,
  type BodyCapsule,
  type PilotSecondaryInput,
  type VerletChainState,
} from './secondaryPhysics';
import { createJourneymanToolVisuals } from './toolVisuals';

export interface Pilot3DPoseParams {
  leanX: number;
  leanZ: number;
  crouch: number;
  armReach: number;
  sailSide: number;
  windPull: number;
  walkPhase: number;
  breathRateHz: number;
  agsmActive: boolean;
  boostLevel: number;
  airborne: boolean;
  tierAccentHex?: number;
  boomLeftLocal?: { x: number; y: number; z: number };
  boomRightLocal?: { x: number; y: number; z: number };
}

export interface PilotLocomotionContext {
  surfaceGravity?: number;
  wind?: { x: number; y: number; z: number };
  velocity?: { x: number; y: number; z: number };
  acceleration?: { x: number; y: number; z: number };
  forwardSpeedMps?: number;
  lateralSpeedMps?: number;
  yawRad?: number;
  yawRateRadSec?: number;
  grounded?: boolean;
  slopeDeg?: number;
  slopeSideSign?: number;
  slopeUpDirLocalX?: number;
  slopeUpDirLocalZ?: number;
  dustIntensity?: number;
  ashIntensity?: number;
  tempC?: number;
  airDensity?: number;
  flowRatio?: number;
  landingImpulseVy?: number;
  quickTurnTriggered?: boolean;
  pivotDirectionSign?: number;
  pilotWorldPos?: { x: number; y: number; z: number } | null;
  headLookTarget?: { x: number; y: number; z: number } | null;
  headLookWeight?: number;
  footContactL?: { x: number; y: number; z: number } | null;
  footContactR?: { x: number; y: number; z: number } | null;
  footLockL?: number;
  footLockR?: number;
  footNormalL?: { x: number; y: number; z: number } | null;
  footNormalR?: { x: number; y: number; z: number } | null;
  handTargetL?: { x: number; y: number; z: number } | null;
  handTargetR?: { x: number; y: number; z: number } | null;
  handLockL?: number;
  handLockR?: number;
  activeTool?: JourneymanToolKind;
  scanPulse?: number;
  grappleLatched?: boolean;
  repairProgress?: number;
  toolAnchorWorldPos?: { x: number; y: number; z: number } | null;
  ikAimTarget?: { x: number; y: number; z: number } | null;
  ikAimWeight?: number;
}

export interface PilotDrawableStats {
  totalDrawables: number;
  visibleDrawables: number;
  meshes: number;
  instancedMeshes: number;
  triangles: number;
  shadowCasters: number;
  visibleShadowCasters: number;
}

export interface Pilot3DModel {
  group: THREE.Group;
  headPivot: THREE.Group;
  update(pose: Pilot3DPoseKind, params: Pilot3DPoseParams, dt: number, simTime: number): void;
  setTierAccent(hex: number): void;
  setFirstPersonMode(enabled: boolean): void;
  setLocomotionContext(ctx: PilotLocomotionContext | null): void;
  /** Clears foot/hand contact pins cleanly on teleport, respawn, or deploy transitions. */
  resetContactPinState(): void;
  /** Zero-GC world-space 1P cranial eye position anchored to headPivot in spinePivot orientation frame. */
  getFirstPersonEyeWorldPos(out: THREE.Vector3, pitchRad: number): THREE.Vector3;
  getDrawableStats(): PilotDrawableStats;
  dispose(): void;
}

// First-person cranial eye anchor relative to headPivot (oriented by spinePivot world quaternion).
// Matches locomotionLab.ts DEFAULT_EYE_LOCAL_OFFSET ({0, 0.165, -0.125}) & pitch shift (0.032),
// plus steep-downward look pitch extra clearance shift starting at -0.45 rad (~-25.8°).
const FP_EYE_OFFSET_X = 0;
const FP_EYE_OFFSET_Y = 0.165;
const FP_EYE_OFFSET_Z = -0.125;
const FP_EYE_DOWN_DROP_M = 0.014;
const FP_EYE_DOWN_FORWARD_SHIFT_M = 0.032;
const FP_EYE_STEEP_DOWN_START_RAD = 0.45;
const FP_EYE_STEEP_DOWN_END_RAD = 1.35;
const FP_EYE_STEEP_DOWN_EXTRA_FWD_M = 0.085;

// Realistic ~1.78 m adult human proportions (feet soles at y = 0, facing -Z, +Y up, +X right)
const ANKLE_HEIGHT = PILOT_RIG_METRICS.ankleHeight;
const SHIN_LEN = PILOT_RIG_METRICS.shinLen;
const THIGH_LEN = PILOT_RIG_METRICS.thighLen;
const HIP_HALF_W = PILOT_RIG_METRICS.hipHalfW;
const SPINE_OFFSET_Y = PILOT_RIG_METRICS.spineOffsetY;
const SHOULDER_OFFSET_X = PILOT_RIG_METRICS.shoulderOffsetX;
const SHOULDER_OFFSET_Y = PILOT_RIG_METRICS.shoulderOffsetY;
const UPPER_ARM_LEN = PILOT_RIG_METRICS.upperArmLen;
const FORE_ARM_LEN = PILOT_RIG_METRICS.foreArmLen;
const HEAD_PIVOT_Y = PILOT_RIG_METRICS.headPivotY;
const NOMINAL_PELVIS_Y = PILOT_RIG_METRICS.nominalPelvisHeight;

// O2 hose anchor ports in local parent spaces
const CHEST_HOSE_PORT_X = 0.072;
const CHEST_HOSE_PORT_Y = 0.242;
const CHEST_HOSE_PORT_Z = -0.145;
const CHIN_HOSE_PORT_X = 0.068;
const CHIN_HOSE_PORT_Y = 0.068;
const CHIN_HOSE_PORT_Z = -0.102;

// Disciplined PBR caps: zero white specular bloom blobs
const MIN_ROUGHNESS = 0.42;
const MAX_EMISSIVE = 0.85;

// Palette (sRGB hex converted cleanly to linear RGB vertex colors via THREE.Color.setHex)
const COL_SUIT = 0x8e9db5;
const COL_SUIT_RIB = 0x222334;
const COL_ARMOR = 0x2c3142;
const COL_LEATHER = 0x1f1928;
const COL_BRASS = 0xc8ae78;
const COL_GLOVE = 0x9aa9c0;
const COL_GRIP_PAD = 0x252436;
const COL_HELMET = 0xc8ced8;

// Dynamic Verlet mesh topology constants (4 samples per rib + end ring = 0 aliasing)
const HOSE_RINGS = 65;
const HOSE_RADIAL = 8;
const HOSE_BASE_RADIUS = 0.0145;
const HOSE_RING_COUNT = 16;

const ANTENNA_SEGMENTS = 3; // 4 nodes
const ANTENNA_SIDES = 4;
const SCARF_SEGMENTS = 5; // 6 nodes
const STRAP_SEGMENTS = 2; // 3 nodes each

const UNIT_X = new THREE.Vector3(1, 0, 0);
const UP_AXIS = new THREE.Vector3(0, 1, 0);
const ZERO_VEC3: IkVec3 = { x: 0, y: 0, z: 0 };
const TWO_PI = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

function hasFiniteBoomTargets(params: Pilot3DPoseParams): boolean {
  const bL = params.boomLeftLocal;
  const bR = params.boomRightLocal;
  return (
    bL !== undefined &&
    bR !== undefined &&
    Number.isFinite(bL.x) &&
    Number.isFinite(bL.y) &&
    Number.isFinite(bL.z) &&
    Number.isFinite(bR.x) &&
    Number.isFinite(bR.y) &&
    Number.isFinite(bR.z)
  );
}

const PILOT_RIM_SHADER_KEY_SUIT = 'pilot3d-suit-fresnel-v1';
const PILOT_RIM_SHADER_KEY_VISOR = 'pilot3d-visor-fresnel-v1';

/**
 * Wires Pillar 9 `evalSuitVisorFresnelRim` onto pilot suit/visor materials via `onBeforeCompile`.
 * Declares only `uRimAccentColor` (actively consumed -> 0 dead uniforms) and uses 0 GLSL ES reserved words.
 */
function applySuitVisorFresnelRim(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  accentColorUniform: { value: THREE.Color },
  cacheKey: string,
  iridescenceAmount: number,
  rimGain: number
): void {
  const iridLit = iridescenceAmount.toFixed(3);
  const gainLit = rimGain.toFixed(3);
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRimAccentColor = accentColorUniform;
    if (!shader.fragmentShader.includes('evalSuitVisorFresnelRim')) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\nuniform vec3 uRimAccentColor;\n${SUBSURFACE_SCATTER_GLSL}`
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `#include <emissivemap_fragment>
{
  float pilotRimNLen = length(normal);
  vec3 pilotRimN = pilotRimNLen > 1e-4 ? normal / pilotRimNLen : vec3(0.0, 0.0, 1.0);
  float pilotRimVLen = length(vViewPosition);
  vec3 pilotRimV = pilotRimVLen > 1e-4 ? vViewPosition / pilotRimVLen : vec3(0.0, 0.0, 1.0);
  #if NUM_DIR_LIGHTS > 0
    float pilotRimLLen = length(directionalLights[0].direction);
    vec3 pilotRimL = pilotRimLLen > 1e-4 ? directionalLights[0].direction / pilotRimLLen : normalize(vec3(0.35, 0.72, 0.58));
  #else
    vec3 pilotRimL = normalize(vec3(0.35, 0.72, 0.58));
  #endif
  #if NUM_HEMI_LIGHTS > 0
    vec3 pilotRimSky = clamp(hemisphereLights[0].skyColor, vec3(0.18), vec3(1.10));
  #else
    vec3 pilotRimSky = vec3(0.56, 0.74, 0.96);
  #endif
  vec3 pilotFresnelRim = evalSuitVisorFresnelRim(
    pilotRimN,
    pilotRimV,
    pilotRimL,
    pilotRimSky,
    uRimAccentColor,
    roughnessFactor,
    ${iridLit},
    metalnessFactor
  );
  totalEmissiveRadiance += min(pilotFresnelRim * ${gainLit}, vec3(0.85));
}`
        );
    }
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return a + d * t;
}

function lerpVec3(out: THREE.Vector3, target: THREE.Vector3, t: number): void {
  out.x += (target.x - out.x) * t;
  out.y += (target.y - out.y) * t;
  out.z += (target.z - out.z) * t;
}

function lerpAngleVec3(out: THREE.Vector3, target: THREE.Vector3, t: number): void {
  out.x = lerpAngle(out.x, target.x, t);
  out.y = lerpAngle(out.y, target.y, t);
  out.z = lerpAngle(out.z, target.z, t);
}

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

function applyVertexColor(
  geo: THREE.BufferGeometry,
  hex: number,
  scratchColor: THREE.Color
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos) return geo;
  scratchColor.setHex(hex);
  const count = pos.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const base = i * 3;
    arr[base] = scratchColor.r;
    arr[base + 1] = scratchColor.g;
    arr[base + 2] = scratchColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function bakeCreviceOnSubtree(
  root: THREE.Object3D,
  strength: number,
  baseWeight: number,
  minAO: number
): void {
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i] as THREE.Mesh;
    if (!child.isMesh || !child.geometry) continue;
    const mat = child.material as THREE.MeshStandardMaterial;
    if (mat && mat.vertexColors) {
      bakeVertexCreviceAO(child.geometry, strength, {
        multiplyExistingColor: true,
        writeAAO: true,
        writeColor: true,
        baseWeight,
        minAO,
      });
    }
  }
}

function isCyclicGaitPose(pose: Pilot3DPoseKind): boolean {
  switch (pose) {
    case 'walking':
    case 'jogging':
    case 'sprinting':
    case 'crouching':
    case 'wading':
      return true;
    default:
      return false;
  }
}

interface PoseState {
  pelvisPos: THREE.Vector3;
  pelvisRot: THREE.Vector3;
  spineRot: THREE.Vector3;
  headRot: THREE.Vector3;
  leftFootPos: THREE.Vector3;
  rightFootPos: THREE.Vector3;
  leftFootRot: THREE.Vector3;
  rightFootRot: THREE.Vector3;
  leftHandPos: THREE.Vector3;
  rightHandPos: THREE.Vector3;
  leftHandRot: THREE.Vector3;
  rightHandRot: THREE.Vector3;
  leftElbowPole: THREE.Vector3;
  rightElbowPole: THREE.Vector3;
  leftKneePole: THREE.Vector3;
  rightKneePole: THREE.Vector3;
  fingerCurlL: number;
  fingerCurlR: number;
  indexCurlL: number;
  indexCurlR: number;
}

function createPoseState(): PoseState {
  return {
    pelvisPos: new THREE.Vector3(0, NOMINAL_PELVIS_Y, 0),
    pelvisRot: new THREE.Vector3(),
    spineRot: new THREE.Vector3(-0.03, 0, 0),
    headRot: new THREE.Vector3(),
    leftFootPos: new THREE.Vector3(-0.138, ANKLE_HEIGHT, -0.02),
    rightFootPos: new THREE.Vector3(0.138, ANKLE_HEIGHT, 0.02),
    leftFootRot: new THREE.Vector3(0, 0.12, 0),
    rightFootRot: new THREE.Vector3(0, -0.12, 0),
    leftHandPos: new THREE.Vector3(-0.31, -0.1, -0.08),
    rightHandPos: new THREE.Vector3(0.31, -0.1, -0.06),
    leftHandRot: new THREE.Vector3(0.08, 0.25, -0.15),
    rightHandRot: new THREE.Vector3(0.08, -0.25, 0.15),
    leftElbowPole: new THREE.Vector3(-0.65, -0.42, 0.62),
    rightElbowPole: new THREE.Vector3(0.65, -0.42, 0.62),
    leftKneePole: new THREE.Vector3(-0.18, 0.05, -0.98),
    rightKneePole: new THREE.Vector3(0.18, 0.05, -0.98),
    fingerCurlL: 0.28,
    fingerCurlR: 0.28,
    indexCurlL: 0.28,
    indexCurlR: 0.28,
  };
}

function copyPoseState(dst: PoseState, src: PoseState): void {
  dst.pelvisPos.copy(src.pelvisPos);
  dst.pelvisRot.copy(src.pelvisRot);
  dst.spineRot.copy(src.spineRot);
  dst.headRot.copy(src.headRot);
  dst.leftFootPos.copy(src.leftFootPos);
  dst.rightFootPos.copy(src.rightFootPos);
  dst.leftFootRot.copy(src.leftFootRot);
  dst.rightFootRot.copy(src.rightFootRot);
  dst.leftHandPos.copy(src.leftHandPos);
  dst.rightHandPos.copy(src.rightHandPos);
  dst.leftHandRot.copy(src.leftHandRot);
  dst.rightHandRot.copy(src.rightHandRot);
  dst.leftElbowPole.copy(src.leftElbowPole);
  dst.rightElbowPole.copy(src.rightElbowPole);
  dst.leftKneePole.copy(src.leftKneePole);
  dst.rightKneePole.copy(src.rightKneePole);
  dst.fingerCurlL = src.fingerCurlL;
  dst.fingerCurlR = src.fingerCurlR;
  dst.indexCurlL = src.indexCurlL;
  dst.indexCurlR = src.indexCurlR;
}

function blendPoseState(dst: PoseState, target: PoseState, alpha: number): void {
  lerpVec3(dst.pelvisPos, target.pelvisPos, alpha);
  lerpAngleVec3(dst.pelvisRot, target.pelvisRot, alpha);
  lerpAngleVec3(dst.spineRot, target.spineRot, alpha);
  lerpAngleVec3(dst.headRot, target.headRot, alpha);
  lerpVec3(dst.leftFootPos, target.leftFootPos, alpha);
  lerpVec3(dst.rightFootPos, target.rightFootPos, alpha);
  lerpAngleVec3(dst.leftFootRot, target.leftFootRot, alpha);
  lerpAngleVec3(dst.rightFootRot, target.rightFootRot, alpha);
  lerpVec3(dst.leftHandPos, target.leftHandPos, alpha);
  lerpVec3(dst.rightHandPos, target.rightHandPos, alpha);
  lerpAngleVec3(dst.leftHandRot, target.leftHandRot, alpha);
  lerpAngleVec3(dst.rightHandRot, target.rightHandRot, alpha);
  lerpVec3(dst.leftElbowPole, target.leftElbowPole, alpha);
  lerpVec3(dst.rightElbowPole, target.rightElbowPole, alpha);
  lerpVec3(dst.leftKneePole, target.leftKneePole, alpha);
  lerpVec3(dst.rightKneePole, target.rightKneePole, alpha);
  dst.fingerCurlL = lerp(dst.fingerCurlL, target.fingerCurlL, alpha);
  dst.fingerCurlR = lerp(dst.fingerCurlR, target.fingerCurlR, alpha);
  dst.indexCurlL = lerp(dst.indexCurlL, target.indexCurlL, alpha);
  dst.indexCurlR = lerp(dst.indexCurlR, target.indexCurlR, alpha);
}

interface ArmRig {
  upperGroup: THREE.Group;
  elbowGroup: THREE.Group;
  foreGroup: THREE.Group;
  handGroup: THREE.Group;
  fingerBlockPivot: THREE.Group;
  indexFingerPivot: THREE.Group;
  thumbPivot: THREE.Group;
}

interface LegRig {
  thighGroup: THREE.Group;
  kneeGroup: THREE.Group;
  shinGroup: THREE.Group;
  bootGroup: THREE.Group;
}

interface LocomotionInternalState {
  active: boolean;
  surfaceGravity: number;
  hasWind: boolean;
  wind: { x: number; y: number; z: number };
  hasVelocity: boolean;
  velocity: { x: number; y: number; z: number };
  hasAcceleration: boolean;
  acceleration: { x: number; y: number; z: number };
  forwardSpeedMps: number;
  lateralSpeedMps: number;
  yawRad: number;
  yawRateRadSec: number;
  hasGrounded: boolean;
  grounded: boolean;
  slopeDeg: number;
  slopeSideSign: number;
  hasSlopeSideSign: boolean;
  slopeUpDirLocalX: number;
  slopeUpDirLocalZ: number;
  dustIntensity: number;
  ashIntensity: number;
  tempC: number;
  airDensity: number;
  flowRatio: number;
  landingImpulseVy: number;
  quickTurnTriggered: boolean;
  hasPivotDir: boolean;
  pivotDirectionSign: number;
  hasPilotWorldPos: boolean;
  pilotWorldPos: { x: number; y: number; z: number };
  hasHeadLookTarget: boolean;
  headLookTarget: { x: number; y: number; z: number };
  headLookWeight: number;
  hasFootContactL: boolean;
  footContactL: { x: number; y: number; z: number };
  hasFootContactR: boolean;
  footContactR: { x: number; y: number; z: number };
  footLockL: number;
  footLockR: number;
  hasFootNormalL: boolean;
  footNormalL: { x: number; y: number; z: number };
  hasFootNormalR: boolean;
  footNormalR: { x: number; y: number; z: number };
  hasHandTargetL: boolean;
  handTargetL: { x: number; y: number; z: number };
  hasHandTargetR: boolean;
  handTargetR: { x: number; y: number; z: number };
  handLockL: number;
  handLockR: number;
  hasActiveTool: boolean;
  activeTool: JourneymanToolKind;
  scanPulse: number;
  grappleLatched: boolean;
  repairProgress: number;
  hasToolAnchor: boolean;
  toolAnchorWorldPos: { x: number; y: number; z: number };
  hasIkAimTarget: boolean;
  ikAimTarget: { x: number; y: number; z: number };
  ikAimWeight: number;
}

function createLocomotionInternalState(): LocomotionInternalState {
  return {
    active: false,
    surfaceGravity: DEFAULT_SURFACE_GRAVITY,
    hasWind: false,
    wind: { x: 0, y: 0, z: 0 },
    hasVelocity: false,
    velocity: { x: 0, y: 0, z: 0 },
    hasAcceleration: false,
    acceleration: { x: 0, y: 0, z: 0 },
    forwardSpeedMps: 0,
    lateralSpeedMps: 0,
    yawRad: 0,
    yawRateRadSec: 0,
    hasGrounded: false,
    grounded: true,
    slopeDeg: 0,
    slopeSideSign: 1,
    hasSlopeSideSign: false,
    slopeUpDirLocalX: 0,
    slopeUpDirLocalZ: 0,
    dustIntensity: 0,
    ashIntensity: 0,
    tempC: 18,
    airDensity: 1.225,
    flowRatio: 0,
    landingImpulseVy: 0,
    quickTurnTriggered: false,
    hasPivotDir: false,
    pivotDirectionSign: 1,
    hasPilotWorldPos: false,
    pilotWorldPos: { x: 0, y: 0, z: 0 },
    hasHeadLookTarget: false,
    headLookTarget: { x: 0, y: 0, z: 0 },
    headLookWeight: 1,
    hasFootContactL: false,
    footContactL: { x: 0, y: 0, z: 0 },
    hasFootContactR: false,
    footContactR: { x: 0, y: 0, z: 0 },
    footLockL: 0,
    footLockR: 0,
    hasFootNormalL: false,
    footNormalL: { x: 0, y: 1, z: 0 },
    hasFootNormalR: false,
    footNormalR: { x: 0, y: 1, z: 0 },
    hasHandTargetL: false,
    handTargetL: { x: 0, y: 0, z: 0 },
    hasHandTargetR: false,
    handTargetR: { x: 0, y: 0, z: 0 },
    handLockL: 0,
    handLockR: 0,
    hasActiveTool: false,
    activeTool: 'none',
    scanPulse: 0,
    grappleLatched: false,
    repairProgress: 0,
    hasToolAnchor: false,
    toolAnchorWorldPos: { x: 0, y: 0, z: 0 },
    hasIkAimTarget: false,
    ikAimTarget: { x: 0, y: 0, z: 0 },
    ikAimWeight: 0,
  };
}

function resetLocomotionInternalState(dst: LocomotionInternalState): void {
  dst.active = false;
  dst.surfaceGravity = DEFAULT_SURFACE_GRAVITY;
  dst.hasWind = false;
  dst.hasVelocity = false;
  dst.hasAcceleration = false;
  dst.forwardSpeedMps = 0;
  dst.lateralSpeedMps = 0;
  dst.yawRad = 0;
  dst.yawRateRadSec = 0;
  dst.hasGrounded = false;
  dst.grounded = true;
  dst.slopeDeg = 0;
  dst.hasSlopeSideSign = false;
  dst.slopeUpDirLocalX = 0;
  dst.slopeUpDirLocalZ = 0;
  dst.dustIntensity = 0;
  dst.ashIntensity = 0;
  dst.tempC = 18;
  dst.airDensity = 1.225;
  dst.flowRatio = 0;
  dst.landingImpulseVy = 0;
  dst.quickTurnTriggered = false;
  dst.hasPivotDir = false;
  dst.hasPilotWorldPos = false;
  dst.hasHeadLookTarget = false;
  dst.headLookWeight = 1;
  dst.hasFootContactL = false;
  dst.hasFootContactR = false;
  dst.footLockL = 0;
  dst.footLockR = 0;
  dst.hasFootNormalL = false;
  dst.hasFootNormalR = false;
  dst.hasHandTargetL = false;
  dst.hasHandTargetR = false;
  dst.handLockL = 0;
  dst.handLockR = 0;
  dst.hasActiveTool = false;
  dst.activeTool = 'none';
  dst.scanPulse = 0;
  dst.grappleLatched = false;
  dst.repairProgress = 0;
  dst.hasToolAnchor = false;
  dst.hasIkAimTarget = false;
  dst.ikAimWeight = 0;
}

function copyFiniteVec3(
  dst: { x: number; y: number; z: number },
  src: { x: number; y: number; z: number } | null | undefined
): boolean {
  if (!src) return false;
  if (!Number.isFinite(src.x) || !Number.isFinite(src.y) || !Number.isFinite(src.z)) {
    return false;
  }
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
  return true;
}

/**
 * Evaluates a Catmull-Rom point along a packed Float64Array chain at normalized `u in [0, 1]`.
 * Zero heap allocations.
 */
function sampleChainCatmullRom(
  positions: Float64Array,
  nodeCount: number,
  u: number,
  out: Float64Array,
  outOffset: number
): void {
  const maxSeg = nodeCount - 1;
  const s = clamp(u, 0, 1) * maxSeg;
  const i = Math.min(maxSeg - 1, Math.floor(s));
  const t = s - i;

  const i0 = Math.max(0, i - 1) * 3;
  const i1 = i * 3;
  const i2 = (i + 1) * 3;
  const i3 = Math.min(maxSeg, i + 2) * 3;

  const t2 = t * t;
  const t3 = t2 * t;

  for (let c = 0; c < 3; c++) {
    const p0 = positions[i0 + c];
    const p1 = positions[i1 + c];
    const p2 = positions[i2 + c];
    const p3 = positions[i3 + c];
    out[outOffset + c] =
      0.5 *
      (2 * p1 +
        (-p0 + p2) * t +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }
}

/**
 * Full articulated retro-1979 cosmic aerospace pilot model (~1.79 m tall)
 * integrating gravity-coupled gait biomechanics, contact-pinned limited 2-bone IK,
 * damped Verlet secondary physics (antenna, scarf, harness straps, dual-pinned O2 hose),
 * expressive inertia/weather/gaze motion, Journeyman tool visuals, 1P head hiding
 * with shadow-casting helmet proxy, and batched crevice-AO static limbs.
 *
 * Strictly `<= 36` drawables (34 total), `4–8` shadow casters (7 body + 1 tool),
 * zero per-frame heap allocations in `update()`, and clean idempotent `dispose()`.
 */
export function createPilot3DModel(
  accentHex: number = CRAFT_SPECS.sol_drifter.accentColorHex
): Pilot3DModel {
  const tempGeos = new Set<THREE.BufferGeometry>();
  const ownedGeometries = new Set<THREE.BufferGeometry>();
  const ownedMaterials = new Set<THREE.Material>();

  const trackTempGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    tempGeos.add(g);
    return g;
  };
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.add(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.add(m);
    return m;
  };

  const pbr = getSafePbrMaps();

  const accentColor = new THREE.Color(accentHex);
  const agsmGoldColor = new THREE.Color(0xf4c868);
  const ledWorkColor = new THREE.Color(accentHex);
  const tmpColor = new THREE.Color();
  const scarfBaseColor = new THREE.Color(0xb84a32);
  const scarfWorkColor = new THREE.Color();
  let activeAccentHex = accentHex;
  let disposed = false;
  let firstPersonMode = false;

  // ── Disciplined PBR Materials (all roughness >= 0.42, emissiveIntensity <= 0.85) ──
  const bodyBatchMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: null,
      bumpMap: pbr?.brushedAluminum.bumpMap ?? null,
      bumpScale: 0.0028,
      metalness: 0.44,
      roughness: 0.48,
      envMapIntensity: 0.48,
      emissive: 0x060912,
      emissiveIntensity: 0.03,
    })
  );

  const visorMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x0d1528,
      metalness: 0.7,
      roughness: MIN_ROUGHNESS,
      iridescence: 0.92,
      iridescenceIOR: 1.48,
      iridescenceThicknessRange: [190, 520],
      clearcoat: 0.32,
      clearcoatRoughness: MIN_ROUGHNESS,
      envMapIntensity: 0.6,
      emissive: accentHex,
      emissiveIntensity: 0.08,
    })
  );

  // Pillar 9 grazing Fresnel rim wired to shared live tier accent color (zero per-frame alloc)
  const rimAccentUniform = { value: accentColor };
  applySuitVisorFresnelRim(bodyBatchMat, rimAccentUniform, PILOT_RIM_SHADER_KEY_SUIT, 0.0, 0.36);
  applySuitVisorFresnelRim(visorMat, rimAccentUniform, PILOT_RIM_SHADER_KEY_VISOR, 0.92, 0.62);

  const accentStripeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentHex,
      metalness: 0.32,
      roughness: 0.46,
      envMapIntensity: 0.45,
      emissive: accentHex,
      emissiveIntensity: 0.34,
    })
  );

  const o2LedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentHex,
      metalness: 0.2,
      roughness: 0.46,
      emissive: accentHex,
      emissiveIntensity: 0.62,
    })
  );

  const wristLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentHex,
      metalness: 0.22,
      roughness: 0.44,
      emissive: accentHex,
      emissiveIntensity: 0.56,
    })
  );

  const hoseMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262b38,
      metalness: 0.24,
      roughness: 0.58,
      envMapIntensity: 0.4,
      emissiveIntensity: 0,
    })
  );

  const secondaryChainMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      metalness: 0.26,
      roughness: 0.56,
      envMapIntensity: 0.42,
      emissiveIntensity: 0,
      side: THREE.DoubleSide,
    })
  );

  // Invisible in main color/depth pass; always casts crisp full helmet shadow in directional shadow pass
  const headShadowProxyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: COL_HELMET,
      metalness: 0.0,
      roughness: 0.5,
      colorWrite: false,
      depthWrite: false,
      emissiveIntensity: 0,
    })
  );

  function addColoredPart(
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    hex: number,
    px: number,
    py: number,
    pz: number,
    rx = 0,
    ry = 0,
    rz = 0,
    sx = 1,
    sy = 1,
    sz = 1,
    castShadow = false,
    receiveShadow = true
  ): THREE.Mesh {
    trackTempGeo(geo);
    applyVertexColor(geo, hex, tmpColor);
    const mesh = new THREE.Mesh(geo, bodyBatchMat);
    mesh.position.set(px, py, pz);
    mesh.rotation.set(rx, ry, rz);
    mesh.scale.set(sx, sy, sz);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    parent.add(mesh);
    return mesh;
  }

  const group = new THREE.Group();
  group.name = 'pilot3d_root';

  // ── Pelvis / Hips Assembly (1 batched mesh, shadow caster #1) ────────
  const pelvisPivot = new THREE.Group();
  pelvisPivot.name = 'pilot3d_pelvis';
  pelvisPivot.position.set(0, NOMINAL_PELVIS_Y, 0);
  group.add(pelvisPivot);

  const pelvisGeo = new THREE.CylinderGeometry(0.152, 0.132, 0.165, 16);
  pelvisGeo.scale(1.12, 1.0, 0.8);
  addColoredPart(pelvisPivot, pelvisGeo, COL_SUIT, 0, 0.015, 0, 0, 0, 0, 1, 1, 1, true);

  const hipBriefGeo = new THREE.SphereGeometry(0.155, 16, 10, 0, TWO_PI, Math.PI * 0.46, Math.PI * 0.44);
  hipBriefGeo.scale(1.06, 0.82, 0.78);
  addColoredPart(pelvisPivot, hipBriefGeo, COL_ARMOR, 0, 0.025, 0, 0, 0, 0, 1, 1, 1, true);

  const beltGeo = new THREE.CylinderGeometry(0.166, 0.166, 0.056, 20);
  beltGeo.scale(1.1, 1.0, 0.82);
  addColoredPart(pelvisPivot, beltGeo, COL_LEATHER, 0, 0.068, 0, 0, 0, 0, 1, 1, 1, true);

  addColoredPart(pelvisPivot, new THREE.BoxGeometry(0.072, 0.062, 0.024), COL_ARMOR, 0, 0.068, -0.14, 0, 0, 0, 1, 1, 1, true);
  addColoredPart(pelvisPivot, new THREE.BoxGeometry(0.044, 0.028, 0.016), COL_BRASS, 0, 0.068, -0.15, 0, 0, 0, 1, 1, 1, true);
  for (let side = -1; side <= 1; side += 2) {
    addColoredPart(
      pelvisPivot,
      new THREE.BoxGeometry(0.05, 0.09, 0.075),
      COL_LEATHER,
      side * 0.185,
      0.042,
      0.01,
      0,
      0,
      side * 0.1,
      1,
      1,
      1,
      true
    );
  }

  // ── Spine / Sculpted Torso & Backpack Assembly (shadow caster #2) ────
  const spinePivot = new THREE.Group();
  spinePivot.name = 'pilot3d_spine';
  spinePivot.position.set(0, SPINE_OFFSET_Y, 0);
  pelvisPivot.add(spinePivot);

  const waistBellowsGeo = new THREE.CylinderGeometry(0.148, 0.142, 0.12, 16);
  waistBellowsGeo.scale(1.06, 1.0, 0.78);
  addColoredPart(spinePivot, waistBellowsGeo, COL_SUIT_RIB, 0, 0.048, 0, 0, 0, 0, 1, 1, 1, true);

  for (let i = 0; i < 3; i++) {
    const waistRingGeo = new THREE.TorusGeometry(0.146, 0.011, 8, 22);
    waistRingGeo.scale(1.08, 0.78, 1.0);
    waistRingGeo.rotateX(Math.PI * 0.5);
    addColoredPart(spinePivot, waistRingGeo, COL_ARMOR, 0, 0.018 + i * 0.032, 0, 0, 0, 0, 1, 1, 1, true);
  }

  const torsoProfile = [
    new THREE.Vector2(0.01, 0.085),
    new THREE.Vector2(0.145, 0.088),
    new THREE.Vector2(0.162, 0.155),
    new THREE.Vector2(0.188, 0.255),
    new THREE.Vector2(0.205, 0.345),
    new THREE.Vector2(0.192, 0.405),
    new THREE.Vector2(0.132, 0.436),
    new THREE.Vector2(0.01, 0.438),
  ];
  const torsoGeo = new THREE.LatheGeometry(torsoProfile, 22);
  torsoGeo.scale(1.13, 1.0, 0.72);
  addColoredPart(spinePivot, torsoGeo, COL_SUIT, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);

  // Chest breathing expansion wrapper
  const chestGroup = new THREE.Group();
  chestGroup.name = 'pilot3d_chest_armor';
  spinePivot.add(chestGroup);

  const plateShape = new THREE.Shape();
  plateShape.moveTo(-0.125, -0.095);
  plateShape.quadraticCurveTo(0, -0.118, 0.125, -0.095);
  plateShape.lineTo(0.155, 0.03);
  plateShape.quadraticCurveTo(0.14, 0.11, 0.068, 0.115);
  plateShape.quadraticCurveTo(0, 0.085, -0.068, 0.115);
  plateShape.quadraticCurveTo(-0.14, 0.11, -0.155, 0.03);
  plateShape.closePath();
  const chestPlateGeo = new THREE.ExtrudeGeometry(plateShape, {
    depth: 0.028,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.012,
    bevelSegments: 2,
  });
  addColoredPart(chestGroup, chestPlateGeo, COL_ARMOR, 0, 0.278, -0.138, 0.08);

  for (let side = -1; side <= 1; side += 2) {
    addColoredPart(
      chestGroup,
      new THREE.CapsuleGeometry(0.034, 0.095, 5, 10),
      COL_SUIT_RIB,
      side * 0.088,
      0.265,
      -0.145,
      0.1,
      0,
      side * 0.12,
      1.0,
      1.0,
      0.56
    );
    addColoredPart(
      chestGroup,
      new THREE.BoxGeometry(0.044, 0.34, 0.018),
      COL_LEATHER,
      side * 0.116,
      0.258,
      -0.134,
      0.1,
      0,
      side * -0.09
    );
    addColoredPart(
      chestGroup,
      new THREE.BoxGeometry(0.046, 0.02, 0.22),
      COL_LEATHER,
      side * 0.122,
      0.422,
      -0.005,
      0.06
    );
  }
  addColoredPart(chestGroup, new THREE.BoxGeometry(0.24, 0.038, 0.022), COL_LEATHER, 0, 0.295, -0.148);
  addColoredPart(chestGroup, new THREE.BoxGeometry(0.142, 0.092, 0.038), COL_ARMOR, 0, 0.245, -0.158);
  addColoredPart(chestGroup, new THREE.BoxGeometry(0.082, 0.022, 0.01), COL_SUIT_RIB, -0.018, 0.262, -0.176);
  addColoredPart(chestGroup, new THREE.TorusGeometry(0.017, 0.0038, 8, 16), COL_BRASS, -0.032, 0.228, -0.178);

  const hosePortGeo = new THREE.CylinderGeometry(0.019, 0.022, 0.03, 12);
  hosePortGeo.rotateX(Math.PI * 0.5);
  addColoredPart(
    chestGroup,
    hosePortGeo,
    COL_BRASS,
    CHEST_HOSE_PORT_X,
    CHEST_HOSE_PORT_Y,
    CHEST_HOSE_PORT_Z - 0.028
  );

  // Chest 4-segment O2 LEDs + accent bar batched into 1 emissive mesh (0.68..0.85)
  const chestO2Group = new THREE.Group();
  chestO2Group.name = 'pilot3d_chest_o2_leds';
  chestGroup.add(chestO2Group);
  for (let i = 0; i < 4; i++) {
    const seg = new THREE.Mesh(trackTempGeo(new THREE.BoxGeometry(0.014, 0.013, 0.008)), o2LedMat);
    seg.position.set(-0.045 + i * 0.018, 0.262, -0.18);
    chestO2Group.add(seg);
  }
  const chestAccentBar = new THREE.Mesh(trackTempGeo(new THREE.BoxGeometry(0.128, 0.009, 0.01)), o2LedMat);
  chestAccentBar.position.set(0, 0.211, -0.178);
  chestO2Group.add(chestAccentBar);

  // ── Back Thruster / Parachute Pack (merged into spine_body caster #2!) ─
  const packGroup = new THREE.Group();
  packGroup.name = 'pilot3d_backpack';
  packGroup.position.set(0, 0.258, 0.165);
  spinePivot.add(packGroup);

  const packShape = new THREE.Shape();
  packShape.moveTo(-0.125, -0.155);
  packShape.lineTo(0.125, -0.155);
  packShape.lineTo(0.155, 0.045);
  packShape.lineTo(0.122, 0.16);
  packShape.lineTo(-0.122, 0.16);
  packShape.lineTo(-0.155, 0.045);
  packShape.closePath();
  const packGeo = new THREE.ExtrudeGeometry(packShape, {
    depth: 0.095,
    bevelEnabled: true,
    bevelThickness: 0.018,
    bevelSize: 0.016,
    bevelSegments: 2,
  });
  addColoredPart(packGroup, packGeo, COL_ARMOR, 0, 0, -0.02, 0, 0, 0, 1, 1, 1, true);

  const chuteGeo = new THREE.CylinderGeometry(0.056, 0.056, 0.22, 12);
  chuteGeo.rotateZ(Math.PI * 0.5);
  addColoredPart(packGroup, chuteGeo, COL_LEATHER, 0, 0.158, 0.02, 0, 0, 0, 1, 1, 1, true);

  for (let side = -1; side <= 1; side += 2) {
    for (let k = 0; k < 4; k++) {
      addColoredPart(
        packGroup,
        new THREE.BoxGeometry(0.014, 0.018, 0.068),
        COL_SUIT_RIB,
        side * 0.162,
        -0.05 + k * 0.036,
        0.026,
        0,
        0,
        0,
        1,
        1,
        1,
        true
      );
    }

    const podHolder = new THREE.Group();
    podHolder.position.set(side * 0.102, -0.15, 0.055);
    podHolder.rotation.x = 0.24;
    podHolder.rotation.z = side * 0.18;
    packGroup.add(podHolder);

    addColoredPart(podHolder, new THREE.CylinderGeometry(0.034, 0.044, 0.095, 12), COL_SUIT_RIB, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);
    const thrusterTrimGeo = new THREE.TorusGeometry(0.042, 0.0055, 6, 14);
    thrusterTrimGeo.rotateX(Math.PI * 0.5);
    addColoredPart(podHolder, thrusterTrimGeo, COL_BRASS, 0, -0.045, 0, 0, 0, 0, 1, 1, 1, true);

    const glowGeo = trackTempGeo(new THREE.CircleGeometry(0.03, 12));
    glowGeo.rotateX(Math.PI * 0.5);
    const glow = new THREE.Mesh(glowGeo, accentStripeMat);
    glow.position.y = -0.048;
    podHolder.add(glow);
  }

  // Dorsal pack accent stripe + chevrons (batched into 1 accentStripeMat mesh on spinePivot)
  const packAccentStripe = new THREE.Mesh(trackTempGeo(new THREE.BoxGeometry(0.048, 0.245, 0.016)), accentStripeMat);
  packAccentStripe.position.set(0, -0.005, 0.092);
  packGroup.add(packAccentStripe);
  for (let side = -1; side <= 1; side += 2) {
    const chev = new THREE.Mesh(trackTempGeo(new THREE.BoxGeometry(0.11, 0.018, 0.016)), accentStripeMat);
    chev.position.set(side * 0.055, 0.088, 0.092);
    chev.rotation.z = side * -0.45;
    packGroup.add(chev);
  }

  // ── Neck Seal Collar (hidden in 1P mode to prevent near-plane clipping) ─
  const neckVisualGroup = new THREE.Group();
  neckVisualGroup.name = 'pilot3d_neck_visual';
  spinePivot.add(neckVisualGroup);

  addColoredPart(neckVisualGroup, new THREE.CylinderGeometry(0.088, 0.106, 0.068, 18), COL_SUIT_RIB, 0, 0.452, -0.004);
  const collarRingGeo = new THREE.TorusGeometry(0.112, 0.016, 10, 24);
  collarRingGeo.rotateX(Math.PI * 0.5);
  addColoredPart(neckVisualGroup, collarRingGeo, COL_ARMOR, 0, 0.436, -0.004);
  const collarTrimGeo = new THREE.TorusGeometry(0.114, 0.0048, 6, 24);
  collarTrimGeo.rotateX(Math.PI * 0.5);
  addColoredPart(neckVisualGroup, collarTrimGeo, COL_BRASS, 0, 0.448, -0.004);

  // ── Head & Sculpted Retro-1979 Aerospace Helmet (~1.79 m top apex) ───
  const headPivot = new THREE.Group();
  headPivot.name = 'pilot3d_head';
  headPivot.position.set(0, HEAD_PIVOT_Y, 0);
  spinePivot.add(headPivot);

  const headVisualGroup = new THREE.Group();
  headVisualGroup.name = 'pilot3d_head_visual';
  headPivot.add(headVisualGroup);

  const helmetCenterY = 0.165;
  const helmetCenterZ = -0.006;

  const helmetGeo = new THREE.SphereGeometry(0.132, 26, 20);
  helmetGeo.scale(0.95, 1.03, 1.09);
  addColoredPart(headVisualGroup, helmetGeo, COL_HELMET, 0, helmetCenterY, helmetCenterZ);

  const jawRingGeo = new THREE.TorusGeometry(0.098, 0.016, 8, 20);
  jawRingGeo.rotateX(Math.PI * 0.5);
  addColoredPart(headVisualGroup, jawRingGeo, COL_ARMOR, 0, 0.044, helmetCenterZ);

  // Dark tinted iridescent polycarbonate visor facing -Z
  const visorGeo = trackGeo(
    new THREE.SphereGeometry(0.1355, 24, 16, 1.5 * Math.PI - 0.94, 1.88, 0.72, 1.16)
  );
  visorGeo.scale(0.955, 1.03, 1.095);
  const visorMesh = new THREE.Mesh(visorGeo, visorMat);
  visorMesh.position.set(0, helmetCenterY, helmetCenterZ);
  headVisualGroup.add(visorMesh);

  const browRimGeo = new THREE.TorusGeometry(0.122, 0.0085, 8, 18, Math.PI * 0.68);
  browRimGeo.rotateX(Math.PI * 0.5 - 0.36);
  browRimGeo.rotateZ(-Math.PI * 0.84);
  addColoredPart(headVisualGroup, browRimGeo, COL_ARMOR, 0, helmetCenterY + 0.025, helmetCenterZ - 0.014);

  addColoredPart(
    headVisualGroup,
    new THREE.BoxGeometry(0.118, 0.036, 0.056),
    COL_ARMOR,
    0,
    helmetCenterY - 0.098,
    helmetCenterZ - 0.112,
    0.28
  );

  const chinPortGeo = new THREE.CylinderGeometry(0.017, 0.02, 0.032, 12);
  chinPortGeo.rotateX(Math.PI * 0.35);
  addColoredPart(headVisualGroup, chinPortGeo, COL_BRASS, CHIN_HOSE_PORT_X, CHIN_HOSE_PORT_Y, CHIN_HOSE_PORT_Z);

  // Ear cups + rims + comm stub antenna
  for (let side = -1; side <= 1; side += 2) {
    const earCupGeo = new THREE.CylinderGeometry(0.046, 0.048, 0.026, 16);
    earCupGeo.rotateZ(Math.PI * 0.5);
    addColoredPart(headVisualGroup, earCupGeo, COL_ARMOR, side * 0.126, helmetCenterY - 0.008, helmetCenterZ + 0.012);

    const earRimGeo = new THREE.TorusGeometry(0.046, 0.0055, 6, 18);
    earRimGeo.rotateY(Math.PI * 0.5);
    addColoredPart(headVisualGroup, earRimGeo, COL_BRASS, side * 0.138, helmetCenterY - 0.008, helmetCenterZ + 0.012);

    const capDotGeo = trackTempGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.01, 10));
    capDotGeo.rotateZ(Math.PI * 0.5);
    const capDot = new THREE.Mesh(capDotGeo, accentStripeMat);
    capDot.position.set(side * 0.141, helmetCenterY - 0.008, helmetCenterZ + 0.012);
    headVisualGroup.add(capDot);
  }
  addColoredPart(
    headVisualGroup,
    new THREE.CylinderGeometry(0.0028, 0.0046, 0.12, 6),
    COL_ARMOR,
    -0.138,
    helmetCenterY + 0.068,
    helmetCenterZ + 0.024,
    0.24
  );

  // Tier-accent helmet crest stripe (batched with ear cap dots -> 1 mesh)
  const crestPoints = [
    new THREE.Vector3(0, helmetCenterY + 0.092, helmetCenterZ - 0.112),
    new THREE.Vector3(0, helmetCenterY + 0.136, helmetCenterZ - 0.048),
    new THREE.Vector3(0, helmetCenterY + 0.145, helmetCenterZ + 0.012),
    new THREE.Vector3(0, helmetCenterY + 0.122, helmetCenterZ + 0.088),
    new THREE.Vector3(0, helmetCenterY + 0.046, helmetCenterZ + 0.138),
  ];
  const crestGeo = trackTempGeo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(crestPoints), 18, 0.0115, 6, false));
  crestGeo.scale(1.65, 1.0, 1.0);
  headVisualGroup.add(new THREE.Mesh(crestGeo, accentStripeMat));

  // Always-visible invisible-color shadow-casting helmet proxy (shadow caster #3)
  const headShadowGeo = trackGeo(new THREE.SphereGeometry(0.132, 16, 12));
  headShadowGeo.scale(0.96, 1.04, 1.1);
  headShadowGeo.translate(0, helmetCenterY, helmetCenterZ);
  const headShadowProxy = new THREE.Mesh(headShadowGeo, headShadowProxyMat);
  headShadowProxy.name = 'pilot3d_head_shadow_proxy';
  headShadowProxy.castShadow = true;
  headShadowProxy.receiveShadow = false;
  headShadowProxy.userData.isShadowProxy = true;
  headPivot.add(headShadowProxy);

  // ── Shared Upgraded Beveled 1P Hand Palm Geometry ─────────────────────
  function makeBeveledPalmGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(-0.036, -0.042);
    shape.quadraticCurveTo(0, -0.047, 0.036, -0.042);
    shape.lineTo(0.042, 0.016);
    shape.quadraticCurveTo(0.04, 0.042, 0.02, 0.044);
    shape.lineTo(-0.02, 0.044);
    shape.quadraticCurveTo(-0.04, 0.042, -0.042, 0.016);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 0.02,
      bevelEnabled: true,
      bevelThickness: 0.0065,
      bevelSize: 0.0055,
      bevelSegments: 2,
    });
    g.translate(0, 0, -0.01);
    return g;
  }

  function buildArm(side: -1 | 1): ArmRig {
    const upperGroup = new THREE.Group();
    upperGroup.name = side < 0 ? 'pilot3d_arm_upper_l' : 'pilot3d_arm_upper_r';
    spinePivot.add(upperGroup);

    addColoredPart(upperGroup, new THREE.SphereGeometry(0.066, 12, 10), COL_ARMOR, 0, 0, 0, 0, 0, 0, 1.06, 0.94, 1.02);
    const upperArmGeo = new THREE.CylinderGeometry(0.056, 0.047, UPPER_ARM_LEN, 12);
    upperArmGeo.translate(0, -UPPER_ARM_LEN * 0.5, 0);
    addColoredPart(upperGroup, upperArmGeo, COL_SUIT, 0, 0, 0);
    const bicepSeamGeo = new THREE.TorusGeometry(0.048, 0.007, 6, 14);
    bicepSeamGeo.rotateX(Math.PI * 0.5);
    addColoredPart(upperGroup, bicepSeamGeo, COL_SUIT_RIB, 0, -UPPER_ARM_LEN * 0.42, 0);

    // Keep named elbowGroup for hierarchy compatibility; meshes folded into foreGroup (-2 drawables)
    const elbowGroup = new THREE.Group();
    elbowGroup.name = side < 0 ? 'pilot3d_elbow_l' : 'pilot3d_elbow_r';
    spinePivot.add(elbowGroup);

    const foreGroup = new THREE.Group();
    foreGroup.name = side < 0 ? 'pilot3d_arm_fore_l' : 'pilot3d_arm_fore_r';
    spinePivot.add(foreGroup);

    addColoredPart(foreGroup, new THREE.SphereGeometry(0.045, 10, 8), COL_SUIT_RIB, 0, 0, 0);
    addColoredPart(foreGroup, new THREE.BoxGeometry(0.064, 0.072, 0.034), COL_ARMOR, 0, 0, 0.036);
    const foreArmGeo = new THREE.CylinderGeometry(0.046, 0.036, FORE_ARM_LEN, 12);
    foreArmGeo.translate(0, -FORE_ARM_LEN * 0.5, 0);
    addColoredPart(foreGroup, foreArmGeo, COL_SUIT, 0, 0, 0);
    addColoredPart(foreGroup, new THREE.CylinderGeometry(0.044, 0.04, 0.083, 12), COL_LEATHER, 0, -FORE_ARM_LEN + 0.0285, 0);
    const wristPipeGeo = new THREE.TorusGeometry(0.043, 0.0045, 6, 14);
    wristPipeGeo.rotateX(Math.PI * 0.5);
    addColoredPart(foreGroup, wristPipeGeo, COL_BRASS, 0, -FORE_ARM_LEN + 0.068, 0);

    // Subtle 1979 LED wristwatch telemetry indicator on left cuff (1P & cockpit continuity!)
    if (side < 0) {
      addColoredPart(foreGroup, new THREE.BoxGeometry(0.036, 0.026, 0.012), COL_ARMOR, 0, -FORE_ARM_LEN + 0.044, 0.042);
      const wristLedGeo = trackGeo(new THREE.BoxGeometry(0.028, 0.013, 0.006));
      const wristLed = new THREE.Mesh(wristLedGeo, wristLedMat);
      wristLed.name = 'pilot3d_wrist_led_l';
      wristLed.position.set(0, -FORE_ARM_LEN + 0.044, 0.049);
      foreGroup.add(wristLed);
    }

    const handGroup = new THREE.Group();
    handGroup.name = side < 0 ? 'pilot3d_hand_l' : 'pilot3d_hand_r';
    spinePivot.add(handGroup);

    // Upgraded beveled palm + grip pad + molded dorsal knuckle bridge armor
    addColoredPart(handGroup, makeBeveledPalmGeometry(), COL_GLOVE, 0, -0.044, 0);
    addColoredPart(handGroup, new THREE.BoxGeometry(0.072, 0.064, 0.013), COL_GRIP_PAD, 0, -0.044, -0.015);
    addColoredPart(handGroup, new THREE.BoxGeometry(0.076, 0.016, 0.014), COL_ARMOR, 0, -0.074, 0.016);
    addColoredPart(handGroup, new THREE.BoxGeometry(0.056, 0.006, 0.008), COL_BRASS, 0, -0.074, 0.023);

    // Articulated 2-phalanx finger cluster (middle/ring/pinky) + independent index finger pivot
    const fingerBlockPivot = new THREE.Group();
    fingerBlockPivot.name = side < 0 ? 'pilot3d_fingers_l' : 'pilot3d_fingers_r';
    fingerBlockPivot.position.set(0, -0.084, 0);
    handGroup.add(fingerBlockPivot);

    const fXOffsets = [-0.03, -0.01, 0.01, 0.028];
    const fScaleY = [0.95, 1.06, 0.98, 0.78];
    const xMirror = side < 0 ? -1 : 1;

    const indexFingerPivot = new THREE.Group();
    indexFingerPivot.name = side < 0 ? 'pilot3d_index_l' : 'pilot3d_index_r';
    indexFingerPivot.position.set(fXOffsets[0] * xMirror, -0.084, 0);
    handGroup.add(indexFingerPivot);

    for (let i = 0; i < 4; i++) {
      const sy = fScaleY[i];
      const targetPivot = i === 0 ? indexFingerPivot : fingerBlockPivot;
      const fx = i === 0 ? 0 : fXOffsets[i] * xMirror;
      addColoredPart(
        targetPivot,
        new THREE.CapsuleGeometry(0.0098, 0.03, 4, 6),
        COL_GLOVE,
        fx,
        -0.02 * sy,
        0,
        0.08,
        0,
        0,
        0.95,
        sy,
        0.95
      );
      addColoredPart(
        targetPivot,
        new THREE.CapsuleGeometry(0.0088, 0.024, 4, 6),
        COL_GLOVE,
        fx,
        -0.048 * sy,
        -0.006 * sy,
        0.34,
        0,
        0,
        0.92,
        sy,
        0.92
      );
      addColoredPart(
        targetPivot,
        new THREE.BoxGeometry(0.015, 0.012, 0.011),
        COL_ARMOR,
        fx,
        -0.006,
        0.008
      );
    }

    // Opposable 2-segment articulated thumb
    const thumbPivot = new THREE.Group();
    thumbPivot.name = side < 0 ? 'pilot3d_thumb_l' : 'pilot3d_thumb_r';
    thumbPivot.position.set(side * -0.042, -0.042, -0.008);
    thumbPivot.rotation.z = side * -0.58;
    thumbPivot.rotation.x = -0.3;
    handGroup.add(thumbPivot);
    addColoredPart(thumbPivot, new THREE.CapsuleGeometry(0.0122, 0.026, 4, 6), COL_GLOVE, 0, -0.016, 0);
    addColoredPart(thumbPivot, new THREE.CapsuleGeometry(0.0102, 0.02, 4, 6), COL_GLOVE, 0, -0.04, -0.006, 0.28);

    return { upperGroup, elbowGroup, foreGroup, handGroup, fingerBlockPivot, indexFingerPivot, thumbPivot };
  }

  function buildLeg(side: -1 | 1): LegRig {
    const thighGroup = new THREE.Group();
    thighGroup.name = side < 0 ? 'pilot3d_thigh_l' : 'pilot3d_thigh_r';
    group.add(thighGroup);

    const thighGeo = new THREE.CylinderGeometry(0.084, 0.064, THIGH_LEN, 14);
    thighGeo.translate(0, -THIGH_LEN * 0.5, 0);
    addColoredPart(thighGroup, thighGeo, COL_SUIT, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(
      thighGroup,
      new THREE.CapsuleGeometry(0.042, 0.16, 4, 8),
      COL_SUIT_RIB,
      0,
      -THIGH_LEN * 0.5,
      -0.05,
      0,
      0,
      0,
      1.18,
      1.0,
      0.52,
      true
    );
    const thighStrapGeo = new THREE.TorusGeometry(0.075, 0.009, 6, 16);
    thighStrapGeo.rotateX(Math.PI * 0.5);
    addColoredPart(thighGroup, thighStrapGeo, COL_LEATHER, 0, -THIGH_LEN * 0.36, 0, 0, 0, 0, 1, 1, 1, true);

    // Keep named kneeGroup for hierarchy compatibility; knee ball + pad folded into shinGroup (-2 drawables)
    const kneeGroup = new THREE.Group();
    kneeGroup.name = side < 0 ? 'pilot3d_knee_l' : 'pilot3d_knee_r';
    group.add(kneeGroup);

    const shinGroup = new THREE.Group();
    shinGroup.name = side < 0 ? 'pilot3d_shin_l' : 'pilot3d_shin_r';
    group.add(shinGroup);

    addColoredPart(shinGroup, new THREE.SphereGeometry(0.062, 12, 10), COL_SUIT_RIB, 0, 0, 0);
    const kneePadGeo = new THREE.CylinderGeometry(0.048, 0.044, 0.034, 8);
    kneePadGeo.rotateX(Math.PI * 0.5);
    addColoredPart(shinGroup, kneePadGeo, COL_ARMOR, 0, 0, -0.048);
    const shinGeo = new THREE.CylinderGeometry(0.062, 0.046, SHIN_LEN, 14);
    shinGeo.translate(0, -SHIN_LEN * 0.5, 0);
    addColoredPart(shinGroup, shinGeo, COL_SUIT, 0, 0, 0);
    addColoredPart(shinGroup, new THREE.BoxGeometry(0.066, 0.23, 0.03), COL_ARMOR, 0, -SHIN_LEN * 0.48, -0.044);
    const ankleRingGeo = new THREE.TorusGeometry(0.05, 0.0095, 6, 14);
    ankleRingGeo.rotateX(Math.PI * 0.5);
    addColoredPart(shinGroup, ankleRingGeo, COL_SUIT_RIB, 0, -SHIN_LEN + 0.036, 0);

    // Chunky magnetic retro-1979 aerospace flight boot (sole strictly at y = -ANKLE_HEIGHT, shadow casters #6/#7)
    const bootGroup = new THREE.Group();
    bootGroup.name = side < 0 ? 'pilot3d_boot_l' : 'pilot3d_boot_r';
    group.add(bootGroup);

    addColoredPart(bootGroup, new THREE.CylinderGeometry(0.056, 0.062, 0.115, 12), COL_LEATHER, 0, 0.015, 0.004, 0, 0, 0, 1, 1, 1, true);
    const bootBuckleGeo = new THREE.TorusGeometry(0.059, 0.0085, 6, 14);
    bootBuckleGeo.rotateX(Math.PI * 0.5);
    addColoredPart(bootGroup, bootBuckleGeo, COL_BRASS, 0, 0.056, 0.004, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(bootGroup, new THREE.BoxGeometry(0.112, 0.072, 0.185), COL_ARMOR, 0, -ANKLE_HEIGHT + 0.062, -0.068, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(bootGroup, new THREE.BoxGeometry(0.108, 0.068, 0.088), COL_ARMOR, 0, -ANKLE_HEIGHT + 0.062, 0.042, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(bootGroup, new THREE.BoxGeometry(0.122, 0.032, 0.258), COL_GRIP_PAD, 0, -ANKLE_HEIGHT + 0.016, -0.04, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(bootGroup, new THREE.BoxGeometry(0.124, 0.011, 0.085), accentHex, 0, -ANKLE_HEIGHT + 0.042, 0.012, 0, 0, 0, 1, 1, 1, true);

    return { thighGroup, kneeGroup, shinGroup, bootGroup };
  }

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);
  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);

  // Batch rigid static subtrees preserving vertex colors, then bake geometric crevice AO!
  const batchOpts = (protectedObjects?: ReadonlySet<THREE.Object3D>) => ({
    protectedObjects,
    preserveVertexColors: true,
    disposableGeometries: ownedGeometries,
    sharedCacheGeometries: tempGeos,
  });

  batchStaticSubtree(pelvisPivot, batchOpts(new Set([spinePivot])));
  bakeCreviceOnSubtree(pelvisPivot, 0.42, 0.16, 0.48);

  batchStaticSubtree(
    spinePivot,
    batchOpts(
      new Set([
        chestGroup,
        neckVisualGroup,
        headPivot,
        leftArm.upperGroup,
        leftArm.elbowGroup,
        leftArm.foreGroup,
        leftArm.handGroup,
        rightArm.upperGroup,
        rightArm.elbowGroup,
        rightArm.foreGroup,
        rightArm.handGroup,
      ])
    )
  );
  // Also merge pack static meshes into spine_body by running spinePivot without excluding packGroup:
  // Wait: packGroup contains thruster glow discs + accent stripes which are different materials,
  // so batchStaticSubtree automatically groups ONLY matching `bodyBatchMat` castShadow=true parts!
  // Let's re-run batch on spinePivot protecting only dynamic/other groups cleanly:
  // Actually packGroup's bodyBatchMat parts merged into spinePivot already above! Let's bake AO:
  bakeCreviceOnSubtree(spinePivot, 0.45, 0.14, 0.46);

  batchStaticSubtree(chestGroup, batchOpts(new Set([chestO2Group])));
  bakeCreviceOnSubtree(chestGroup, 0.42, 0.12, 0.5);

  batchStaticSubtree(chestO2Group, batchOpts());
  batchStaticSubtree(neckVisualGroup, batchOpts());
  bakeCreviceOnSubtree(neckVisualGroup, 0.4, 0.12, 0.52);

  batchStaticSubtree(headVisualGroup, batchOpts(new Set([visorMesh])));
  bakeCreviceOnSubtree(headVisualGroup, 0.36, 0.1, 0.55);

  const armRigs = [leftArm, rightArm];
  for (let i = 0; i < armRigs.length; i++) {
    const a = armRigs[i];
    batchStaticSubtree(a.upperGroup, batchOpts());
    bakeCreviceOnSubtree(a.upperGroup, 0.38, 0.1, 0.5);
    batchStaticSubtree(a.foreGroup, batchOpts());
    bakeCreviceOnSubtree(a.foreGroup, 0.38, 0.1, 0.5);
    batchStaticSubtree(a.handGroup, batchOpts(new Set([a.fingerBlockPivot, a.indexFingerPivot, a.thumbPivot])));
    bakeCreviceOnSubtree(a.handGroup, 0.34, 0.08, 0.54);
    batchStaticSubtree(a.fingerBlockPivot, batchOpts());
    batchStaticSubtree(a.indexFingerPivot, batchOpts());
    batchStaticSubtree(a.thumbPivot, batchOpts());
  }

  const legRigs = [leftLeg, rightLeg];
  for (let i = 0; i < legRigs.length; i++) {
    const l = legRigs[i];
    batchStaticSubtree(l.thighGroup, batchOpts());
    bakeCreviceOnSubtree(l.thighGroup, 0.4, 0.12, 0.48);
    batchStaticSubtree(l.shinGroup, batchOpts());
    bakeCreviceOnSubtree(l.shinGroup, 0.4, 0.12, 0.48);
    batchStaticSubtree(l.bootGroup, batchOpts());
    bakeCreviceOnSubtree(l.bootGroup, 0.46, 0.24, 0.44);
  }

  // Dispose temporary un-merged build geometries that are no longer referenced anywhere
  const liveAfterBatch = new Set<THREE.BufferGeometry>();
  group.traverse((obj) => {
    const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
    if (geo) liveAfterBatch.add(geo);
  });
  for (const geo of tempGeos) {
    if (!liveAfterBatch.has(geo)) {
      geo.dispose();
    } else {
      ownedGeometries.add(geo);
    }
  }
  tempGeos.clear();

  // ── Dynamic Verlet Secondary Chains Mesh (1 drawable: antenna + scarf + strapL + strapR) ──
  const antTriCount = ANTENNA_SEGMENTS * ANTENNA_SIDES * 2;
  const scarfTriCount = SCARF_SEGMENTS * 2;
  const strapTriCount = STRAP_SEGMENTS * 2;
  const secVertCount = (antTriCount + scarfTriCount + strapTriCount * 2) * 3;
  const secPositions = new Float32Array(secVertCount * 3);
  const secNormals = new Float32Array(secVertCount * 3);
  const secColors = new Float32Array(secVertCount * 3);

  const antVertStart = 0;
  const scarfVertStart = antTriCount * 3;
  const strapLVertStart = scarfVertStart + scarfTriCount * 3;
  const strapRVertStart = strapLVertStart + strapTriCount * 3;

  function fillVertexColorRange(startVert: number, vertCount: number, color: THREE.Color): void {
    const end = startVert + vertCount;
    for (let v = startVert; v < end; v++) {
      const b = v * 3;
      secColors[b] = color.r;
      secColors[b + 1] = color.g;
      secColors[b + 2] = color.b;
    }
  }

  tmpColor.setHex(COL_BRASS);
  fillVertexColorRange(antVertStart, antTriCount * 3, tmpColor);
  scarfWorkColor.copy(scarfBaseColor).lerp(accentColor, 0.35);
  fillVertexColorRange(scarfVertStart, scarfTriCount * 3, scarfWorkColor);
  tmpColor.setHex(COL_LEATHER);
  fillVertexColorRange(strapLVertStart, strapTriCount * 3, tmpColor);
  fillVertexColorRange(strapRVertStart, strapTriCount * 3, tmpColor);

  const secGeo = trackGeo(new THREE.BufferGeometry());
  const secPosAttr = new THREE.BufferAttribute(secPositions, 3);
  secPosAttr.setUsage(THREE.DynamicDrawUsage);
  const secNormAttr = new THREE.BufferAttribute(secNormals, 3);
  secNormAttr.setUsage(THREE.DynamicDrawUsage);
  const secColAttr = new THREE.BufferAttribute(secColors, 3);
  secGeo.setAttribute('position', secPosAttr);
  secGeo.setAttribute('normal', secNormAttr);
  secGeo.setAttribute('color', secColAttr);

  const secondaryChainsMesh = new THREE.Mesh(secGeo, secondaryChainMat);
  secondaryChainsMesh.name = 'pilot3d_secondary_chains';
  secondaryChainsMesh.frustumCulled = false;
  secondaryChainsMesh.castShadow = false;
  secondaryChainsMesh.receiveShadow = true;
  spinePivot.add(secondaryChainsMesh);

  // ── Dynamic Ribbed Multi-Node Dual-Pinned O2 Hose (1 drawable) ───────
  const hoseVertCount = HOSE_RINGS * HOSE_RADIAL;
  const hosePositions = new Float32Array(hoseVertCount * 3);
  const hoseNormals = new Float32Array(hoseVertCount * 3);
  const hoseIndices = new Uint16Array((HOSE_RINGS - 1) * HOSE_RADIAL * 6);
  let idxPtr = 0;
  for (let i = 0; i < HOSE_RINGS - 1; i++) {
    for (let j = 0; j < HOSE_RADIAL; j++) {
      const nextJ = (j + 1) % HOSE_RADIAL;
      const a = i * HOSE_RADIAL + j;
      const b = i * HOSE_RADIAL + nextJ;
      const c = (i + 1) * HOSE_RADIAL + j;
      const d = (i + 1) * HOSE_RADIAL + nextJ;
      hoseIndices[idxPtr++] = a;
      hoseIndices[idxPtr++] = c;
      hoseIndices[idxPtr++] = b;
      hoseIndices[idxPtr++] = b;
      hoseIndices[idxPtr++] = c;
      hoseIndices[idxPtr++] = d;
    }
  }
  const hoseGeo = trackGeo(new THREE.BufferGeometry());
  const hosePosAttr = new THREE.BufferAttribute(hosePositions, 3);
  hosePosAttr.setUsage(THREE.DynamicDrawUsage);
  const hoseNormAttr = new THREE.BufferAttribute(hoseNormals, 3);
  hoseNormAttr.setUsage(THREE.DynamicDrawUsage);
  hoseGeo.setAttribute('position', hosePosAttr);
  hoseGeo.setAttribute('normal', hoseNormAttr);
  hoseGeo.setIndex(new THREE.BufferAttribute(hoseIndices, 1));

  const hoseMesh = new THREE.Mesh(hoseGeo, hoseMat);
  hoseMesh.name = 'pilot3d_o2_hose';
  hoseMesh.frustumCulled = false;
  hoseMesh.castShadow = false;
  hoseMesh.receiveShadow = true;
  spinePivot.add(hoseMesh);

  // ── Journeyman Tool Visuals mounted on right palm (4 drawables, <= 4) ─
  const toolVisuals = createJourneymanToolVisuals(accentHex);
  toolVisuals.group.position.set(0, -0.056, -0.018);
  toolVisuals.group.rotation.set(0, 0, 0);
  // Clamp tool material roughness >= MIN_ROUGHNESS (0.42) to keep full pilot PBR discipline
  toolVisuals.group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material;
    if (mat instanceof THREE.MeshStandardMaterial && mat.roughness < MIN_ROUGHNESS) {
      mat.roughness = MIN_ROUGHNESS;
    }
  });
  rightArm.handGroup.add(toolVisuals.group);

  // ── Subsystem States (strictly pre-allocated, zero GC in update()) ────
  const locState = createLocomotionInternalState();
  const gaitParams = createEmptyGaitParams();
  const gaitFrame = createEmptyGaitFrame();
  const ikOutLegL = createLimitedTwoBoneIKResult();
  const ikOutLegR = createLimitedTwoBoneIKResult();
  const ikOutArmL = createLimitedTwoBoneIKResult();
  const ikOutArmR = createLimitedTwoBoneIKResult();
  const clavicleL = createClavicleShoulderResult();
  const clavicleR = createClavicleShoulderResult();
  const spineSplit = createSpineSplitResult();
  const slopeResult = createSlopePelvisAnkleResult();
  const toeRollL = createForefootToeRollResult();
  const toeRollR = createForefootToeRollResult();

  const pinFootL: ContactPinState = createContactPinState();
  const pinFootR: ContactPinState = createContactPinState();
  const pinHandL: ContactPinState = createContactPinState();
  const pinHandR: ContactPinState = createContactPinState();

  const prevBendLegL: IkVec3 = { x: 1, y: 0, z: 0 };
  const prevBendLegR: IkVec3 = { x: 1, y: 0, z: 0 };
  const prevBendArmL: IkVec3 = { x: -1, y: 0, z: 0 };
  const prevBendArmR: IkVec3 = { x: -1, y: 0, z: 0 };

  const expressiveState = createExpressiveMotionState();
  const expressiveOut = createExpressiveMotionOutput();
  const expressiveInput: ExpressiveMotionInput = {
    forwardSpeedMps: 0,
    lateralSpeedMps: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    yawRad: 0,
    yawRateRadSec: 0,
    grounded: true,
    airborne: false,
    crouching: false,
    sliding: false,
    wallRunning: false,
    surfaceGravityMs2: DEFAULT_SURFACE_GRAVITY,
    landingImpulseVy: 0,
    slopeDeg: 0,
    slopeSideSign: undefined,
    slopeUpDirLocalX: 0,
    slopeUpDirLocalZ: 0,
    dustIntensity: 0,
    ashIntensity: 0,
    tempC: 18,
    windSpeedMps: 0,
    pilotWorldPos: null,
    headLookTarget: null,
    headLookWeight: 1,
    quickTurnTriggered: false,
    pivotDirectionSign: undefined,
    simTimeSec: 0,
  };

  const secondaryAnchors = {
    antenna: { x: DEFAULT_PILOT_ANCHORS.antenna.x, y: DEFAULT_PILOT_ANCHORS.antenna.y, z: DEFAULT_PILOT_ANCHORS.antenna.z },
    scarfTether: { x: DEFAULT_PILOT_ANCHORS.scarfTether.x, y: DEFAULT_PILOT_ANCHORS.scarfTether.y, z: DEFAULT_PILOT_ANCHORS.scarfTether.z },
    strapL: { x: DEFAULT_PILOT_ANCHORS.strapL.x, y: DEFAULT_PILOT_ANCHORS.strapL.y, z: DEFAULT_PILOT_ANCHORS.strapL.z },
    strapR: { x: DEFAULT_PILOT_ANCHORS.strapR.x, y: DEFAULT_PILOT_ANCHORS.strapR.y, z: DEFAULT_PILOT_ANCHORS.strapR.z },
    o2HoseStart: { x: CHEST_HOSE_PORT_X, y: CHEST_HOSE_PORT_Y, z: CHEST_HOSE_PORT_Z - 0.032 },
    o2HoseEnd: { x: CHIN_HOSE_PORT_X, y: HEAD_PIVOT_Y + CHIN_HOSE_PORT_Y, z: CHIN_HOSE_PORT_Z },
  };
  const secondaryState = createPilotSecondaryState(secondaryAnchors);
  const torsoCapsule: BodyCapsule = {
    a: { x: 0, y: 0.11, z: 0.005 },
    b: { x: 0, y: 0.39, z: 0.01 },
    radius: 0.165,
  };
  const secRight: IkVec3 = { x: 1, y: 0, z: 0 };
  const secUp: IkVec3 = { x: 0, y: 1, z: 0 };
  const secFwd: IkVec3 = { x: 0, y: 0, z: -1 };
  const secWind: IkVec3 = { x: 0, y: 0, z: 0 };
  const secVel: IkVec3 = { x: 0, y: 0, z: 0 };
  const secAccel: IkVec3 = { x: 0, y: 0, z: 0 };
  const secondaryInput: PilotSecondaryInput = {
    anchors: secondaryAnchors,
    right: secRight,
    up: secUp,
    forward: secFwd,
    wind: secWind,
    velocity: secVel,
    acceleration: secAccel,
    surfaceGravity: DEFAULT_SURFACE_GRAVITY,
    airDensity: 1.225,
    landingDropImpulse: 0,
    flowRatio: 0,
    bodyCapsule: torsoCapsule,
    frameMode: 'local',
  };

  // Pre-allocated animation & scratch math
  const currentPose = createPoseState();
  const targetPose = createPoseState();
  let firstUpdate = true;

  const tmpQuatPelvis = new THREE.Quaternion();
  const tmpQuatSpine = new THREE.Quaternion();
  const tmpQuatHead = new THREE.Quaternion();
  const tmpPelvisQuatT = new THREE.Quaternion();
  const tmpSpineQuatT = new THREE.Quaternion();
  const tmpSpineWorldQuat = new THREE.Quaternion();
  const tmpSpineInvQuat = new THREE.Quaternion();
  const tmpGroupInvQuat = new THREE.Quaternion();
  const tmpWorldSpineQuat = new THREE.Quaternion();
  const tmpWorldSpineInvQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  const tmpHipL = new THREE.Vector3();
  const tmpHipR = new THREE.Vector3();
  const tmpShL = new THREE.Vector3();
  const tmpShR = new THREE.Vector3();
  const tmpBoomL = new THREE.Vector3();
  const tmpBoomR = new THREE.Vector3();
  const tmpBoomMid = new THREE.Vector3();
  const tmpSpineOrigin = new THREE.Vector3();
  const tmpVecA = new THREE.Vector3();
  const tmpVecB = new THREE.Vector3();
  const tmpHoseEnd = new THREE.Vector3();
  const tmpEyeSpineQuat = new THREE.Quaternion();
  const tmpEyeOffset = new THREE.Vector3();

  const ikUpAxis = new THREE.Vector3();
  const ikRightAxis = new THREE.Vector3();
  const ikZAxis = new THREE.Vector3();
  const ikBasisMat = new THREE.Matrix4();
  const ikBisector = new THREE.Vector3();
  const ikParentDir = new THREE.Vector3();
  const ikChildDir = new THREE.Vector3();

  const sRootIk: IkVec3 = { x: 0, y: 0, z: 0 };
  const sTargetIk: IkVec3 = { x: 0, y: 0, z: 0 };
  const sPoleIk: IkVec3 = { x: 0, y: 0, z: 0 };
  const sJointA = new THREE.Vector3();
  const sJointB = new THREE.Vector3();
  const sJointC = new THREE.Vector3();
  const sBendDirV = new THREE.Vector3();
  const sSlopeFootL: IkVec3 = { x: 0, y: 0, z: 0 };
  const sSlopeFootR: IkVec3 = { x: 0, y: 0, z: 0 };
  const sLocalNormalL: IkVec3 = { x: 0, y: 1, z: 0 };
  const sLocalNormalR: IkVec3 = { x: 0, y: 1, z: 0 };
  const sPinLocal: IkVec3 = { x: 0, y: 0, z: 0 };
  const sReanchorRes: StancePinReanchorResult = {
    shouldReanchor: false,
    reason: 'none',
    driftM: 0,
    absYawDeltaRad: 0,
  };
  const sFootGroundL: IkVec3 = { x: 0, y: 0, z: 0 };
  const sFootGroundR: IkVec3 = { x: 0, y: 0, z: 0 };
  const sSpineAngles = { pitch: 0, yaw: 0, roll: 0 };
  const tmpHipOffL = new THREE.Vector3();
  const tmpHipOffR = new THREE.Vector3();
  const tmpFootNormalL = new THREE.Vector3();
  const tmpFootNormalR = new THREE.Vector3();
  const tmpLocalFwd = new THREE.Vector3();
  const tmpAimDir = new THREE.Vector3();
  let lastWindsurfSide = 0;
  let slopeHasDrop = false;
  let slopePelvisY: number = NOMINAL_PELVIS_Y;
  let slopePelvisPitch = 0;
  let slopePelvisRoll = 0;
  let slopeAnkleLPitch = 0;
  let slopeAnkleLRoll = 0;
  let slopeAnkleRPitch = 0;
  let slopeAnkleRRoll = 0;
  let pinAnchorYawL = 0;
  let pinAnchorYawR = 0;
  let turnLiftTimerL = 0;
  let turnLiftTimerR = 0;
  let targetComBobY = 0;
  let currentComBobY = 0;
  let lastEyePitchRad = 0;
  const TURN_PIVOT_LIFT_DUR_SEC = 0.14;
  const TURN_PIVOT_LIFT_PEAK_M = 0.04;
  const SWING_RELEASE_RATE = 22.0;

  const hoseCenters = new Float64Array(HOSE_RINGS * 3);
  const sWorldVec = new THREE.Vector3();

  function orientSegment(
    obj: THREE.Object3D,
    parentPos: THREE.Vector3,
    childPos: THREE.Vector3,
    backDirHint: THREE.Vector3
  ): void {
    obj.position.copy(parentPos);
    ikUpAxis.subVectors(parentPos, childPos);
    const len = ikUpAxis.length();
    if (len < 1e-5) return;
    ikUpAxis.multiplyScalar(1 / len);

    const d = ikUpAxis.dot(backDirHint);
    ikZAxis.copy(backDirHint).addScaledVector(ikUpAxis, -d);
    if (ikZAxis.lengthSq() < 1e-6) {
      ikZAxis.crossVectors(UNIT_X, ikUpAxis);
      if (ikZAxis.lengthSq() < 1e-6) {
        ikZAxis.set(0, 0, 1);
      }
    }
    ikZAxis.normalize();
    ikRightAxis.crossVectors(ikUpAxis, ikZAxis).normalize();
    ikZAxis.crossVectors(ikRightAxis, ikUpAxis).normalize();

    ikBasisMat.makeBasis(ikRightAxis, ikUpAxis, ikZAxis);
    obj.quaternion.setFromRotationMatrix(ikBasisMat);
  }

  function applySolvedTwoBone(
    out: LimitedTwoBoneIKResult,
    parentJoint: THREE.Vector3,
    targetJoint: THREE.Vector3,
    upperLen: number,
    lowerLen: number,
    poleDir: THREE.Vector3,
    limits: typeof KNEE_IK_LIMITS | typeof ELBOW_IK_LIMITS,
    prevBendNormal: IkVec3,
    upperObj: THREE.Group,
    midObj: THREE.Group,
    lowerObj: THREE.Group,
    padFacesBack: boolean
  ): void {
    sRootIk.x = parentJoint.x;
    sRootIk.y = parentJoint.y;
    sRootIk.z = parentJoint.z;
    sTargetIk.x = targetJoint.x;
    sTargetIk.y = targetJoint.y;
    sTargetIk.z = targetJoint.z;
    sPoleIk.x = poleDir.x;
    sPoleIk.y = poleDir.y;
    sPoleIk.z = poleDir.z;

    solveLimitedTwoBoneIK(
      out,
      sRootIk,
      sTargetIk,
      upperLen,
      lowerLen,
      sPoleIk,
      limits,
      prevBendNormal
    );

    prevBendNormal.x = out.bendNormal.x;
    prevBendNormal.y = out.bendNormal.y;
    prevBendNormal.z = out.bendNormal.z;

    sJointA.set(out.rootPos.x, out.rootPos.y, out.rootPos.z);
    sJointB.set(out.midPos.x, out.midPos.y, out.midPos.z);
    sJointC.set(out.endPos.x, out.endPos.y, out.endPos.z);
    sBendDirV.set(out.bendDir.x, out.bendDir.y, out.bendDir.z);

    if (padFacesBack) {
      orientSegment(upperObj, sJointA, sJointB, sBendDirV);
      orientSegment(lowerObj, sJointB, sJointC, sBendDirV);
    } else {
      ikZAxis.copy(sBendDirV).negate();
      orientSegment(upperObj, sJointA, sJointB, ikZAxis);
      orientSegment(lowerObj, sJointB, sJointC, ikZAxis);
    }

    midObj.position.copy(sJointB);
    ikParentDir.subVectors(sJointA, sJointB).normalize();
    ikChildDir.subVectors(sJointC, sJointB).normalize();
    ikBisector.addVectors(ikParentDir, ikChildDir).negate();
    if (ikBisector.lengthSq() < 1e-5) {
      ikBisector.copy(sBendDirV);
    } else {
      ikBisector.normalize();
    }
    if (padFacesBack) {
      orientSegment(midObj, sJointB, sJointC, ikBisector);
    } else {
      ikZAxis.copy(ikBisector).negate();
      orientSegment(midObj, sJointB, sJointC, ikZAxis);
    }
  }

  function applyGaitFootToPose(
    dstPos: THREE.Vector3,
    dstRot: THREE.Vector3,
    foot: FootGaitFrame,
    sideX: number,
    strideScale: number,
    toeRollOut: ReturnType<typeof computeForefootToeRoll>,
    isStandingGroundGait: boolean
  ): void {
    const zLocal = clamp(foot.strideOffsetZ * strideScale, -0.42, 0.42);
    const baseY = isStandingGroundGait ? 0 : 0;
    if (isStandingGroundGait && foot.stanceWeight > 0.35) {
      sFootGroundL.x = sideX;
      sFootGroundL.y = baseY;
      sFootGroundL.z = zLocal;
      // Map cycleU across [0..dutyFactor] to normalized stance progress [0..1]
      const stanceU = clamp(foot.cycleU / Math.max(0.1, gaitParams.dutyFactor), 0, 1);
      computeForefootToeRoll(toeRollOut, stanceU, sFootGroundL, 14, 28, ANKLE_HEIGHT);
      const w = foot.stanceWeight;
      dstPos.set(
        sideX,
        ANKLE_HEIGHT + lerp(foot.liftY, toeRollOut.ankleLiftY, w),
        zLocal + toeRollOut.ankleShiftZ * w * 0.45
      );
      dstRot.set(lerp(foot.footPitchRad, toeRollOut.footPitchRad, w), sideX < 0 ? 0.06 : -0.06, 0);
    } else {
      dstPos.set(sideX, ANKLE_HEIGHT + Math.max(0, foot.liftY), zLocal);
      dstRot.set(clamp(foot.footPitchRad, -0.78, 0.48), sideX < 0 ? 0.06 : -0.06, 0);
    }
  }

  function applyGaitArmsToPose(gFrame: GaitFrame, side: -1 | 1, dstHandPos: THREE.Vector3, dstHandRot: THREE.Vector3): void {
    const arm = side < 0 ? gFrame.leftArm : gFrame.rightArm;
    const shX = side * SHOULDER_OFFSET_X;
    const shY = SHOULDER_OFFSET_Y;
    // Upper arm vector from shoulder down + forward swing + abduction
    const fU = arm.shoulderSwingRad;
    const ab = arm.shoulderAbductionRad * side;
    const ux0 = 0;
    const uy0 = -Math.cos(fU);
    const uz0 = -Math.sin(fU);
    const cosA = Math.cos(ab);
    const sinA = Math.sin(ab);
    const ux = ux0 * cosA - uy0 * sinA;
    const uy = ux0 * sinA + uy0 * cosA;
    const uz = uz0;

    // Forearm bends forward by elbowFlexRad
    const fF = fU + arm.elbowFlexRad;
    const fx0 = 0;
    const fy0 = -Math.cos(fF);
    const fz0 = -Math.sin(fF);
    const fx = fx0 * cosA - fy0 * sinA;
    const fy = fx0 * sinA + fy0 * cosA;
    const fz = fz0;

    dstHandPos.set(
      shX + ux * UPPER_ARM_LEN + fx * FORE_ARM_LEN,
      shY + uy * UPPER_ARM_LEN + fy * FORE_ARM_LEN,
      uz * UPPER_ARM_LEN + fz * FORE_ARM_LEN
    );
    dstHandRot.set(clamp(arm.elbowFlexRad * 0.45 + arm.wristPitchRad, -0.6, 1.35), side * -0.15, side * 0.1);
  }

  function computeTargetPose(
    pose: Pilot3DPoseKind,
    params: Pilot3DPoseParams,
    simTime: number
  ): void {
    const leanX = clamp(finiteOr(params.leanX, 0), -1, 1);
    const leanZ = clamp(finiteOr(params.leanZ, 0), -1, 1);
    const crouch = clamp(finiteOr(params.crouch, 0), 0, 1);
    const armReach = clamp(finiteOr(params.armReach, 0), 0, 1);
    const windPull = clamp(finiteOr(params.windPull, 0), 0, 1);
    const breathHz = clamp(params.breathRateHz > 0 ? params.breathRateHz : 0.28, 0.12, 1.8);
    const breath = Math.sin(simTime * breathHz * TWO_PI);
    const agsm = params.agsmActive ? 1 : 0;
    const safePhase = Number.isFinite(params.walkPhase) ? params.walkPhase : 0;
    targetComBobY = 0;

    switch (pose) {
      case 'seated': {
        targetPose.pelvisPos.set(leanX * 0.02, 0.34, 0.06);
        targetPose.pelvisRot.set(0.16, 0, -leanX * 0.06);
        targetPose.spineRot.set(0.14 + breath * 0.018 - agsm * 0.06, 0, -leanX * 0.14);
        targetPose.headRot.set(-0.2 + breath * 0.01, Math.sin(simTime * 0.45) * 0.08, -leanX * 0.08);
        targetPose.leftFootPos.set(-0.135, 0.12, -0.66);
        targetPose.rightFootPos.set(0.135, 0.12, -0.66);
        targetPose.leftFootRot.set(0.38, 0.08, 0);
        targetPose.rightFootRot.set(0.38, -0.08, 0);
        targetPose.leftHandPos.set(-0.175, 0.19 - agsm * 0.02, -0.43 - armReach * 0.08);
        targetPose.rightHandPos.set(0.175, 0.19 - agsm * 0.02, -0.43 - armReach * 0.08);
        targetPose.leftHandRot.set(1.25, 0.18, -0.25);
        targetPose.rightHandRot.set(1.25, -0.18, 0.25);
        targetPose.leftElbowPole.set(-0.68, -0.52, 0.52);
        targetPose.rightElbowPole.set(0.68, -0.52, 0.52);
        targetPose.leftKneePole.set(-0.22, 0.92, -0.32);
        targetPose.rightKneePole.set(0.22, 0.92, -0.32);
        targetPose.fingerCurlL = agsm ? 1.0 : 0.86;
        targetPose.fingerCurlR = agsm ? 1.0 : 0.86;
        break;
      }

      case 'standing_idle': {
        const sway = Math.sin(simTime * 0.85) * 0.008;
        targetPose.pelvisPos.set(leanX * 0.03 + sway, NOMINAL_PELVIS_Y - crouch * 0.18 + breath * 0.004, leanZ * 0.02);
        targetPose.pelvisRot.set(leanZ * 0.06, 0, -leanX * 0.06);
        targetPose.spineRot.set(
          -0.03 + breath * 0.024 + leanZ * 0.08 - agsm * 0.08,
          Math.sin(simTime * 0.42) * 0.04,
          -leanX * 0.08
        );
        targetPose.headRot.set(
          Math.sin(simTime * 0.62) * 0.042 + 0.01,
          Math.sin(simTime * 0.53) * 0.22,
          Math.sin(simTime * 0.31) * 0.03
        );
        targetPose.leftFootPos.set(-0.138, ANKLE_HEIGHT, -0.02);
        targetPose.rightFootPos.set(0.138, ANKLE_HEIGHT, 0.02);
        targetPose.leftFootRot.set(0, 0.12, 0);
        targetPose.rightFootRot.set(0, -0.12, 0);
        // Relaxed arms hanging naturally beside hips with elbows tucked rearward (no stiff akimbo flare)
        targetPose.leftHandPos.set(-0.255, -0.175 + breath * 0.006 + agsm * 0.06, -0.045 - armReach * 0.16);
        targetPose.rightHandPos.set(0.255, -0.175 + breath * 0.006 + agsm * 0.06, -0.032 - armReach * 0.16);
        targetPose.leftHandRot.set(0.12, 0.1, -0.05);
        targetPose.rightHandRot.set(0.12, -0.1, 0.05);
        targetPose.leftElbowPole.set(-0.34, -0.2, 0.92);
        targetPose.rightElbowPole.set(0.34, -0.2, 0.92);
        targetPose.leftKneePole.set(-0.18, 0.06, -0.98);
        targetPose.rightKneePole.set(0.18, 0.06, -0.98);
        targetPose.fingerCurlL = agsm ? 0.96 : 0.28;
        targetPose.fingerCurlR = agsm ? 0.96 : 0.28;
        break;
      }

      case 'boarding_climb': {
        const s = Math.sin(safePhase);
        const liftL = Math.max(0, s);
        const liftR = Math.max(0, -s);
        const reachAmt = Math.max(0.55, armReach);
        const leftArmUp = Math.max(0, -s);
        const rightArmUp = Math.max(0, s);

        targetPose.pelvisPos.set(s * 0.042, 0.785 + Math.abs(s) * 0.045 - crouch * 0.08, -0.05 + leanZ * 0.04);
        targetPose.pelvisRot.set(-0.14, -s * 0.14, -s * 0.06);
        targetPose.spineRot.set(-0.28 - leanZ * 0.06 + breath * 0.025, s * 0.18, s * 0.07);
        targetPose.headRot.set(0.24, -s * 0.08, 0);
        targetPose.leftFootPos.set(-0.145, ANKLE_HEIGHT + liftL * 0.26, -0.16 * s - 0.05 * liftL);
        targetPose.rightFootPos.set(0.145, ANKLE_HEIGHT + liftR * 0.26, 0.16 * s - 0.05 * liftR);
        targetPose.leftFootRot.set(-liftL * 0.22 + 0.05, 0.06, 0);
        targetPose.rightFootRot.set(-liftR * 0.22 + 0.05, -0.06, 0);
        targetPose.leftHandPos.set(-0.2, 0.26 + leftArmUp * 0.24 * reachAmt, -0.35 - leftArmUp * 0.14);
        targetPose.rightHandPos.set(0.2, 0.26 + rightArmUp * 0.24 * reachAmt, -0.35 - rightArmUp * 0.14);
        targetPose.leftHandRot.set(1.08 + leftArmUp * 0.3, 0.12, -0.1);
        targetPose.rightHandRot.set(1.08 + rightArmUp * 0.3, -0.12, 0.1);
        targetPose.leftElbowPole.set(-0.62, -0.58, 0.52);
        targetPose.rightElbowPole.set(0.62, -0.58, 0.52);
        targetPose.leftKneePole.set(-0.15, 0.15, -0.97);
        targetPose.rightKneePole.set(0.15, 0.15, -0.97);
        targetPose.fingerCurlL = 0.86;
        targetPose.fingerCurlR = 0.86;
        break;
      }

      case 'hoverboard_stance': {
        const effCrouch = params.airborne ? Math.max(0.62, crouch) : crouch;
        const pelvisY = params.airborne ? 0.72 : 0.74 - effCrouch * 0.17;
        const pelvisYaw = -1.05;
        const spineYaw = 0.16 - leanX * 0.12;

        targetPose.pelvisPos.set(leanX * 0.16, pelvisY + breath * 0.004, leanZ * 0.11);
        targetPose.pelvisRot.set(leanZ * 0.22, pelvisYaw, -leanX * 0.26);
        targetPose.spineRot.set(
          (params.airborne ? -0.32 : -0.14 - effCrouch * 0.15) + leanZ * 0.22,
          spineYaw,
          -leanX * 0.25
        );
        targetPose.headRot.set(
          params.airborne ? 0.24 : 0.1 + effCrouch * 0.08,
          -(pelvisYaw + spineYaw) + leanX * 0.18,
          leanX * 0.12
        );
        if (params.airborne) {
          targetPose.leftFootPos.set(-0.04, 0.36, -0.22);
          targetPose.rightFootPos.set(0.04, 0.34, 0.26);
          targetPose.leftFootRot.set(-0.22, -1.05, 0.12);
          targetPose.rightFootRot.set(0.18, -1.35, -0.14);
          targetPose.leftHandPos.set(-0.56, 0.38, -0.06);
          targetPose.rightHandPos.set(0.28, -0.14, -0.22);
          targetPose.leftHandRot.set(0.42, -0.65, -1.1);
          targetPose.rightHandRot.set(0.68, -0.25, 0.35);
          targetPose.fingerCurlL = 0.22;
          targetPose.fingerCurlR = 0.96;
        } else {
          targetPose.leftFootPos.set(-0.025, ANKLE_HEIGHT, -0.285);
          targetPose.rightFootPos.set(0.025, ANKLE_HEIGHT, 0.285);
          targetPose.leftFootRot.set(0, -1.05, 0);
          targetPose.rightFootRot.set(0, -1.35, 0);
          targetPose.leftHandPos.set(-0.52, 0.15 - effCrouch * 0.06 + leanX * 0.08, -0.18 - armReach * 0.05);
          targetPose.rightHandPos.set(0.54, 0.21 + Math.abs(leanX) * 0.1 - leanX * 0.06, 0.12);
          targetPose.leftHandRot.set(0.32, -0.5, -0.82);
          targetPose.rightHandRot.set(0.22, 0.35, 0.92);
          targetPose.fingerCurlL = agsm ? 0.95 : 0.35;
          targetPose.fingerCurlR = agsm ? 0.95 : 0.32;
        }
        targetPose.leftElbowPole.set(-0.35, -0.78, 0.52);
        targetPose.rightElbowPole.set(0.35, -0.78, 0.52);
        targetPose.leftKneePole.set(0.75, 0.05, -0.65);
        targetPose.rightKneePole.set(0.88, 0.05, 0.45);
        break;
      }

      case 'windsurf_stance': {
        const sideSign = params.sailSide < 0 ? -1 : 1;
        const pull = Math.max(0.15, windPull);
        const hasBoomTargets = hasFiniteBoomTargets(params);

        if (hasBoomTargets) {
          tmpBoomL.set(params.boomLeftLocal!.x, params.boomLeftLocal!.y, params.boomLeftLocal!.z);
          tmpBoomR.set(params.boomRightLocal!.x, params.boomRightLocal!.y, params.boomRightLocal!.z);
          tmpBoomMid.addVectors(tmpBoomL, tmpBoomR).multiplyScalar(0.5);

          const rawHikeX = -sideSign * (0.14 + pull * 0.14) + leanX * 0.06;
          const needX = tmpBoomMid.x - sideSign * 0.36;
          const pelvisX =
            sideSign > 0
              ? clamp(Math.max(rawHikeX, needX), -0.34, -0.02)
              : clamp(Math.min(rawHikeX, needX), 0.02, 0.34);
          const pelvisY = 0.77 - crouch * 0.14 - pull * 0.07 + breath * 0.005;
          const pelvisZ = clamp(tmpBoomMid.z * 0.65 + leanZ * 0.07, -0.18, 0.28);

          const dx = tmpBoomMid.x - pelvisX;
          const dz = tmpBoomMid.z - pelvisZ;
          const facingYaw = Math.atan2(-dx, -dz);
          const horizDist = Math.hypot(dx, dz);
          const desiredLeanForward = clamp((horizDist - 0.32) * 2.35, -0.26, 0.92);
          const totalPitch = -desiredLeanForward;
          const pelvisPitch = clamp(totalPitch * 0.28, -0.24, 0.18);
          const spinePitch = clamp(totalPitch - pelvisPitch, -0.74, 0.34);
          const boomLineYaw = Math.atan2(-(tmpBoomR.z - tmpBoomL.z), tmpBoomR.x - tmpBoomL.x);
          let rawDelta = (boomLineYaw - facingYaw) % TWO_PI;
          if (rawDelta > Math.PI) rawDelta -= TWO_PI;
          if (rawDelta < -Math.PI) rawDelta += TWO_PI;
          const spineYaw = clamp(rawDelta * 0.72, -0.58, 0.58);

          targetPose.pelvisPos.set(pelvisX, pelvisY, pelvisZ);
          targetPose.pelvisRot.set(pelvisPitch, facingYaw, leanX * 0.06);
          targetPose.spineRot.set(spinePitch + breath * 0.014, spineYaw, -leanX * 0.08);
          targetPose.headRot.set(
            clamp(-totalPitch * 0.55 - 0.06, -0.35, 0.32),
            -(targetPose.pelvisRot.y + targetPose.spineRot.y) + leanX * 0.12,
            sideSign * 0.05
          );
          const windwardFootX = -sideSign * 0.06;
          targetPose.leftFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? -0.32 : 0.32);
          targetPose.rightFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? 0.32 : -0.32);
          targetPose.leftFootRot.set(0, sideSign > 0 ? -1.35 : 1.35, 0);
          targetPose.rightFootRot.set(0, sideSign > 0 ? -1.55 : 1.55, 0);

          tmpEuler.set(targetPose.pelvisRot.x, targetPose.pelvisRot.y, targetPose.pelvisRot.z, 'YXZ');
          tmpPelvisQuatT.setFromEuler(tmpEuler);
          tmpEuler.set(targetPose.spineRot.x, targetPose.spineRot.y, targetPose.spineRot.z, 'YXZ');
          tmpSpineQuatT.setFromEuler(tmpEuler);
          tmpSpineOrigin
            .set(0, SPINE_OFFSET_Y, 0)
            .applyQuaternion(tmpPelvisQuatT)
            .add(targetPose.pelvisPos);
          tmpSpineWorldQuat.multiplyQuaternions(tmpPelvisQuatT, tmpSpineQuatT);
          tmpSpineInvQuat.copy(tmpSpineWorldQuat).invert();

          targetPose.leftHandPos.copy(tmpBoomL).sub(tmpSpineOrigin).applyQuaternion(tmpSpineInvQuat);
          targetPose.rightHandPos.copy(tmpBoomR).sub(tmpSpineOrigin).applyQuaternion(tmpSpineInvQuat);
          targetPose.leftHandRot.set(1.48, 0.05, -0.06);
          targetPose.rightHandRot.set(1.48, -0.05, 0.06);
        } else {
          const pelvisYaw = sideSign > 0 ? -1.41 : 1.41;
          const spineYaw = sideSign * -0.12;
          targetPose.pelvisPos.set(
            -sideSign * (0.14 + pull * 0.14) + leanX * 0.06,
            0.77 - crouch * 0.14 - pull * 0.07 + breath * 0.005,
            leanZ * 0.07
          );
          targetPose.pelvisRot.set(0.08 + pull * 0.14, pelvisYaw, leanX * 0.08);
          targetPose.spineRot.set(0.18 + pull * 0.32 + leanZ * 0.1 + breath * 0.018, spineYaw, -leanX * 0.12);
          targetPose.headRot.set(-0.16 - pull * 0.16, -(pelvisYaw + spineYaw) + leanX * 0.15, sideSign * 0.06);
          const windwardFootX = -sideSign * 0.08;
          targetPose.leftFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? -0.34 : 0.34);
          targetPose.rightFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? 0.34 : -0.34);
          targetPose.leftFootRot.set(0, pelvisYaw + 0.14, 0);
          targetPose.rightFootRot.set(0, pelvisYaw - 0.14, 0);
          const boomZ = -0.46 - pull * 0.08;
          const boomY = 0.27 - pull * 0.04;
          const mastBiasX = -sideSign * 0.035;
          targetPose.leftHandPos.set(-0.185 + mastBiasX, boomY, boomZ);
          targetPose.rightHandPos.set(0.185 + mastBiasX, boomY, boomZ);
          targetPose.leftHandRot.set(1.48, 0.05, -0.08);
          targetPose.rightHandRot.set(1.48, -0.05, 0.08);
        }
        targetPose.leftElbowPole.set(-0.72, -0.58, 0.38);
        targetPose.rightElbowPole.set(0.72, -0.58, 0.38);
        targetPose.leftKneePole.set(sideSign * 0.94, 0.06, -0.32);
        targetPose.rightKneePole.set(sideSign * 0.94, 0.06, 0.32);
        targetPose.fingerCurlL = 0.98;
        targetPose.fingerCurlR = 0.98;
        break;
      }

      case 'walking':
      case 'jogging':
      case 'sprinting':
      case 'crouching':
      case 'wading': {
        const regime = mapPoseToGaitRegime(pose, locState.surfaceGravity, params.airborne);
        getGaitRegimeParams(regime, locState.surfaceGravity, gaitParams);
        evaluateGaitFrame(gaitFrame, gaitParams, safePhase);

        const crouchDrop =
          pose === 'crouching' ? 0.24 + crouch * 0.08 : pose === 'wading' ? 0.1 : pose === 'sprinting' ? 0.05 : pose === 'jogging' ? 0.025 : 0;
        const bobY = gaitFrame.comBobY * 0.65;
        targetComBobY = bobY;
        const baseY = NOMINAL_PELVIS_Y - crouchDrop + bobY;
        targetPose.pelvisPos.set(gaitFrame.comSwayX * 0.8 + leanX * 0.04, baseY, gaitFrame.comSurgeZ * 0.6);
        targetPose.pelvisRot.set(gaitFrame.pelvisPitchRad, gaitFrame.pelvisYawRad, gaitFrame.pelvisRollRad - leanX * 0.12);
        targetPose.spineRot.set(gaitFrame.thoraxPitchRad + breath * 0.014, gaitFrame.thoraxYawRad, gaitFrame.thoraxRollRad - leanX * 0.1);
        targetPose.headRot.set(-targetPose.spineRot.x * 0.45, -gaitFrame.thoraxYawRad * 0.35, -targetPose.spineRot.z * 0.35);

        const strideScale =
          pose === 'sprinting' ? 0.25 : pose === 'jogging' ? 0.3 : pose === 'crouching' ? 0.36 : pose === 'wading' ? 0.34 : 0.38;
        applyGaitFootToPose(targetPose.leftFootPos, targetPose.leftFootRot, gaitFrame.leftFoot, -0.132, strideScale, toeRollL, true);
        applyGaitFootToPose(targetPose.rightFootPos, targetPose.rightFootRot, gaitFrame.rightFoot, 0.132, strideScale, toeRollR, true);
        applyGaitArmsToPose(gaitFrame, -1, targetPose.leftHandPos, targetPose.leftHandRot);
        applyGaitArmsToPose(gaitFrame, 1, targetPose.rightHandPos, targetPose.rightHandRot);

        targetPose.leftElbowPole.set(-0.62, -0.45, 0.64);
        targetPose.rightElbowPole.set(0.62, -0.45, 0.64);
        targetPose.leftKneePole.set(-0.14, 0.08, -0.98);
        targetPose.rightKneePole.set(0.14, 0.08, -0.98);
        targetPose.fingerCurlL = pose === 'sprinting' ? 0.72 : 0.38;
        targetPose.fingerCurlR = pose === 'sprinting' ? 0.72 : 0.38;
        break;
      }

      case 'sliding': {
        const s = Math.sin(safePhase);
        targetPose.pelvisPos.set(leanX * 0.08, 0.34, 0.08);
        targetPose.pelvisRot.set(0.46, 0.16, -0.12 - leanX * 0.18);
        targetPose.spineRot.set(0.32 + breath * 0.015, -0.22, 0.1 - leanX * 0.12);
        targetPose.headRot.set(-0.42, 0.08, 0.04);
        targetPose.leftFootPos.set(-0.11, 0.12, -0.68);
        targetPose.rightFootPos.set(0.17, 0.12, -0.22);
        targetPose.leftFootRot.set(0.38, 0.08, 0);
        targetPose.rightFootRot.set(-0.15, -0.35, 0);
        targetPose.leftHandPos.set(-0.42, -0.02 + s * 0.03, 0.14);
        targetPose.rightHandPos.set(0.44, 0.14 - s * 0.03, -0.24);
        targetPose.leftHandRot.set(-0.2, 0.3, -0.5);
        targetPose.rightHandRot.set(0.5, -0.25, 0.35);
        targetPose.leftElbowPole.set(-0.65, -0.45, 0.6);
        targetPose.rightElbowPole.set(0.65, -0.45, 0.6);
        targetPose.leftKneePole.set(-0.1, 0.7, -0.7);
        targetPose.rightKneePole.set(0.55, 0.45, -0.7);
        targetPose.fingerCurlL = 0.42;
        targetPose.fingerCurlR = 0.28;
        break;
      }

      case 'wall_run_left':
      case 'wall_run_right': {
        const wallSign = pose === 'wall_run_left' ? -1 : 1;
        const regime = mapPoseToGaitRegime(pose, locState.surfaceGravity, false);
        getGaitRegimeParams(regime, locState.surfaceGravity, gaitParams);
        evaluateGaitFrame(gaitFrame, gaitParams, safePhase);

        const wallBobY = gaitFrame.comBobY * 0.5;
        targetComBobY = wallBobY;
        targetPose.pelvisPos.set(-wallSign * 0.09, 0.84 + wallBobY, 0);
        targetPose.pelvisRot.set(-0.18, gaitFrame.pelvisYawRad * 0.8, wallSign * 0.28);
        targetPose.spineRot.set(gaitFrame.thoraxPitchRad, gaitFrame.thoraxYawRad, wallSign * 0.24);
        targetPose.headRot.set(0.14, -gaitFrame.thoraxYawRad * 0.4, -wallSign * 0.26);

        applyGaitFootToPose(targetPose.leftFootPos, targetPose.leftFootRot, gaitFrame.leftFoot, -0.14 + wallSign * 0.04, 0.26, toeRollL, false);
        applyGaitFootToPose(targetPose.rightFootPos, targetPose.rightFootRot, gaitFrame.rightFoot, 0.14 + wallSign * 0.04, 0.26, toeRollR, false);
        applyGaitArmsToPose(gaitFrame, -1, targetPose.leftHandPos, targetPose.leftHandRot);
        applyGaitArmsToPose(gaitFrame, 1, targetPose.rightHandPos, targetPose.rightHandRot);
        // Wall-side arm extends laterally bracing against wall surface
        if (wallSign < 0) {
          targetPose.leftHandPos.set(-0.46, 0.24, -0.22);
          targetPose.leftHandRot.set(0.85, 0.4, -0.8);
        } else {
          targetPose.rightHandPos.set(0.46, 0.24, -0.22);
          targetPose.rightHandRot.set(0.85, -0.4, 0.8);
        }
        targetPose.leftElbowPole.set(-0.66, -0.45, 0.6);
        targetPose.rightElbowPole.set(0.66, -0.45, 0.6);
        targetPose.leftKneePole.set(wallSign * -0.3, 0.15, -0.94);
        targetPose.rightKneePole.set(wallSign * -0.3, 0.15, -0.94);
        targetPose.fingerCurlL = wallSign < 0 ? 0.12 : 0.65;
        targetPose.fingerCurlR = wallSign > 0 ? 0.12 : 0.65;
        break;
      }

      case 'wall_climb': {
        const s = Math.sin(safePhase);
        const reachL = Math.max(0, s);
        const reachR = Math.max(0, -s);
        targetPose.pelvisPos.set(s * 0.035, 0.78 + Math.abs(s) * 0.05, -0.06);
        targetPose.pelvisRot.set(-0.22, -s * 0.1, -s * 0.05);
        targetPose.spineRot.set(-0.28 + breath * 0.02, s * 0.12, s * 0.06);
        targetPose.headRot.set(0.44, 0, 0);
        targetPose.leftFootPos.set(-0.15, ANKLE_HEIGHT + reachR * 0.34, -0.24 - reachR * 0.12);
        targetPose.rightFootPos.set(0.15, ANKLE_HEIGHT + reachL * 0.34, -0.24 - reachL * 0.12);
        targetPose.leftFootRot.set(-0.28, 0.05, 0);
        targetPose.rightFootRot.set(-0.28, -0.05, 0);
        targetPose.leftHandPos.set(-0.21, 0.48 + reachL * 0.34, -0.24);
        targetPose.rightHandPos.set(0.21, 0.48 + reachR * 0.34, -0.24);
        targetPose.leftHandRot.set(1.25, 0.08, -0.08);
        targetPose.rightHandRot.set(1.25, -0.08, 0.08);
        targetPose.leftElbowPole.set(-0.58, -0.42, 0.7);
        targetPose.rightElbowPole.set(0.58, -0.42, 0.7);
        targetPose.leftKneePole.set(-0.22, 0.2, -0.95);
        targetPose.rightKneePole.set(0.22, 0.2, -0.95);
        targetPose.fingerCurlL = 0.92;
        targetPose.fingerCurlR = 0.92;
        break;
      }

      case 'vaulting': {
        const s = Math.sin(safePhase);
        targetPose.pelvisPos.set(0, 0.88 + Math.abs(s) * 0.12, 0.05);
        targetPose.pelvisRot.set(-0.62, 0.18, 0.12);
        targetPose.spineRot.set(-0.34, -0.14, -0.08);
        targetPose.headRot.set(0.42, 0, 0);
        targetPose.leftFootPos.set(-0.14, 0.42, 0.32);
        targetPose.rightFootPos.set(0.14, 0.46, 0.28);
        targetPose.leftFootRot.set(-0.52, 0.05, 0);
        targetPose.rightFootRot.set(-0.48, -0.05, 0);
        targetPose.leftHandPos.set(-0.24, -0.16, -0.24);
        targetPose.rightHandPos.set(0.24, -0.16, -0.24);
        targetPose.leftHandRot.set(0.45, 0.1, -0.1);
        targetPose.rightHandRot.set(0.45, -0.1, 0.1);
        targetPose.leftElbowPole.set(-0.55, 0.25, 0.8);
        targetPose.rightElbowPole.set(0.55, 0.25, 0.8);
        targetPose.leftKneePole.set(-0.2, 0.35, -0.92);
        targetPose.rightKneePole.set(0.2, 0.35, -0.92);
        targetPose.fingerCurlL = 0.18;
        targetPose.fingerCurlR = 0.18;
        break;
      }

      case 'mantling': {
        targetPose.pelvisPos.set(0, 0.72, -0.02);
        targetPose.pelvisRot.set(-0.34, 0, 0);
        targetPose.spineRot.set(-0.38 + breath * 0.02, 0, 0);
        targetPose.headRot.set(0.32, 0, 0);
        targetPose.leftFootPos.set(-0.14, 0.46, -0.34);
        targetPose.rightFootPos.set(0.14, 0.16, 0.22);
        targetPose.leftFootRot.set(-0.24, 0.06, 0);
        targetPose.rightFootRot.set(-0.42, -0.06, 0);
        targetPose.leftHandPos.set(-0.24, 0.22, -0.34);
        targetPose.rightHandPos.set(0.24, 0.22, -0.34);
        targetPose.leftHandRot.set(0.95, 0.1, -0.08);
        targetPose.rightHandRot.set(0.95, -0.1, 0.08);
        targetPose.leftElbowPole.set(-0.68, 0.2, 0.7);
        targetPose.rightElbowPole.set(0.68, 0.2, 0.7);
        targetPose.leftKneePole.set(-0.2, 0.4, -0.9);
        targetPose.rightKneePole.set(0.18, 0.15, -0.97);
        targetPose.fingerCurlL = 0.88;
        targetPose.fingerCurlR = 0.88;
        break;
      }

      case 'skill_roll': {
        const s = Math.sin(safePhase);
        targetPose.pelvisPos.set(0, 0.44 + Math.abs(s) * 0.06, 0);
        targetPose.pelvisRot.set(-0.98, 0.22, 0.28);
        targetPose.spineRot.set(-0.56, -0.18, -0.22);
        targetPose.headRot.set(-0.34, 0.12, 0);
        targetPose.leftFootPos.set(-0.11, 0.34, -0.26);
        targetPose.rightFootPos.set(0.11, 0.36, -0.22);
        targetPose.leftFootRot.set(-0.35, 0.08, 0);
        targetPose.rightFootRot.set(-0.35, -0.08, 0);
        targetPose.leftHandPos.set(-0.18, 0.06, -0.32);
        targetPose.rightHandPos.set(0.18, 0.08, -0.28);
        targetPose.leftHandRot.set(0.75, 0.2, -0.2);
        targetPose.rightHandRot.set(0.75, -0.2, 0.2);
        targetPose.leftElbowPole.set(-0.7, -0.25, 0.66);
        targetPose.rightElbowPole.set(0.7, -0.25, 0.66);
        targetPose.leftKneePole.set(-0.16, 0.68, -0.72);
        targetPose.rightKneePole.set(0.16, 0.68, -0.72);
        targetPose.fingerCurlL = 0.85;
        targetPose.fingerCurlR = 0.85;
        break;
      }

      case 'stumble': {
        const regime = mapPoseToGaitRegime('stumble', locState.surfaceGravity, false);
        getGaitRegimeParams(regime, locState.surfaceGravity, gaitParams);
        evaluateGaitFrame(gaitFrame, gaitParams, safePhase);
        const stumbleBobY = gaitFrame.comBobY * 0.6;
        targetComBobY = stumbleBobY;
        targetPose.pelvisPos.set(gaitFrame.comSwayX * 1.4, 0.78 + stumbleBobY, 0.06);
        targetPose.pelvisRot.set(-0.24, gaitFrame.pelvisYawRad * 1.15, gaitFrame.pelvisRollRad * 1.35);
        targetPose.spineRot.set(-0.34, gaitFrame.thoraxYawRad * 1.1, gaitFrame.thoraxRollRad * 1.15);
        targetPose.headRot.set(0.18, -gaitFrame.thoraxYawRad * 0.5, -0.14);
        applyGaitFootToPose(targetPose.leftFootPos, targetPose.leftFootRot, gaitFrame.leftFoot, -0.17, 0.34, toeRollL, true);
        applyGaitFootToPose(targetPose.rightFootPos, targetPose.rightFootRot, gaitFrame.rightFoot, 0.17, 0.34, toeRollR, true);
        targetPose.leftHandPos.set(-0.48, 0.22 + Math.sin(safePhase) * 0.1, -0.26);
        targetPose.rightHandPos.set(0.46, 0.18 - Math.sin(safePhase) * 0.1, -0.32);
        targetPose.leftHandRot.set(0.2, 0.35, -0.45);
        targetPose.rightHandRot.set(0.2, -0.35, 0.45);
        targetPose.leftElbowPole.set(-0.68, -0.42, 0.6);
        targetPose.rightElbowPole.set(0.68, -0.42, 0.6);
        targetPose.leftKneePole.set(-0.2, 0.12, -0.97);
        targetPose.rightKneePole.set(0.2, 0.12, -0.97);
        targetPose.fingerCurlL = 0.2;
        targetPose.fingerCurlR = 0.2;
        break;
      }

      case 'swimming': {
        const s = Math.sin(safePhase);
        const c = Math.cos(safePhase);
        targetPose.pelvisPos.set(s * 0.04, 0.72 + c * 0.03, 0);
        targetPose.pelvisRot.set(-1.18, s * 0.22, s * 0.16);
        targetPose.spineRot.set(-0.18, -s * 0.26, -s * 0.12);
        targetPose.headRot.set(0.72 + c * 0.06, -s * 0.12, 0);
        targetPose.leftFootPos.set(-0.14, 0.56 + s * 0.16, 0.72);
        targetPose.rightFootPos.set(0.14, 0.56 - s * 0.16, 0.72);
        targetPose.leftFootRot.set(-0.68, 0.05, 0);
        targetPose.rightFootRot.set(-0.68, -0.05, 0);
        targetPose.leftHandPos.set(-0.28 - Math.max(0, c) * 0.12, 0.36 + s * 0.28, -0.36);
        targetPose.rightHandPos.set(0.28 + Math.max(0, -c) * 0.12, 0.36 - s * 0.28, -0.36);
        targetPose.leftHandRot.set(0.35, 0.1, -0.1);
        targetPose.rightHandRot.set(0.35, -0.1, 0.1);
        targetPose.leftElbowPole.set(-0.78, 0.2, 0.58);
        targetPose.rightElbowPole.set(0.78, 0.2, 0.58);
        targetPose.leftKneePole.set(-0.12, -0.45, -0.88);
        targetPose.rightKneePole.set(0.12, -0.45, -0.88);
        targetPose.fingerCurlL = 0.08;
        targetPose.fingerCurlR = 0.08;
        break;
      }

      case 'vine_swing': {
        const s = Math.sin(safePhase);
        targetPose.pelvisPos.set(0, 0.76 + Math.abs(s) * 0.04, 0.08 + s * 0.06);
        targetPose.pelvisRot.set(0.18 + s * 0.12, 0, 0);
        targetPose.spineRot.set(0.16 + s * 0.08, 0, 0);
        targetPose.headRot.set(0.28, 0, 0);
        targetPose.leftFootPos.set(-0.11, 0.14 + Math.max(0, s) * 0.08, 0.28 + s * 0.16);
        targetPose.rightFootPos.set(0.11, 0.16 + Math.max(0, -s) * 0.08, 0.32 + s * 0.16);
        targetPose.leftFootRot.set(-0.48, 0.04, 0);
        targetPose.rightFootRot.set(-0.45, -0.04, 0);
        targetPose.leftHandPos.set(-0.08, 0.86, -0.08);
        targetPose.rightHandPos.set(0.08, 0.89, -0.08);
        targetPose.leftHandRot.set(1.5, 0.1, -0.08);
        targetPose.rightHandRot.set(1.5, -0.1, 0.08);
        targetPose.leftElbowPole.set(-0.55, -0.25, 0.8);
        targetPose.rightElbowPole.set(0.55, -0.25, 0.8);
        targetPose.leftKneePole.set(-0.14, 0.15, -0.97);
        targetPose.rightKneePole.set(0.14, 0.15, -0.97);
        targetPose.fingerCurlL = 0.98;
        targetPose.fingerCurlR = 0.98;
        break;
      }

      case 'airborne_fall': {
        const s = Math.sin(simTime * 3.8);
        targetPose.pelvisPos.set(leanX * 0.06, 0.86, 0);
        targetPose.pelvisRot.set(-0.12 + leanZ * 0.18, s * 0.06, -leanX * 0.16);
        targetPose.spineRot.set(-0.16 + leanZ * 0.12, -s * 0.08, -leanX * 0.14);
        targetPose.headRot.set(-0.22, 0, 0);
        targetPose.leftFootPos.set(-0.18, 0.24 + s * 0.04, -0.14);
        targetPose.rightFootPos.set(0.18, 0.2 - s * 0.04, 0.18);
        targetPose.leftFootRot.set(-0.32, 0.14, 0);
        targetPose.rightFootRot.set(-0.42, -0.14, 0);
        targetPose.leftHandPos.set(-0.48, 0.36 + s * 0.05, -0.16);
        targetPose.rightHandPos.set(0.48, 0.36 - s * 0.05, -0.16);
        targetPose.leftHandRot.set(0.15, 0.45, -0.7);
        targetPose.rightHandRot.set(0.15, -0.45, 0.7);
        targetPose.leftElbowPole.set(-0.55, -0.65, 0.52);
        targetPose.rightElbowPole.set(0.55, -0.65, 0.52);
        targetPose.leftKneePole.set(-0.26, 0.18, -0.95);
        targetPose.rightKneePole.set(0.26, 0.18, -0.95);
        targetPose.fingerCurlL = 0.26;
        targetPose.fingerCurlR = 0.26;
        break;
      }

      case 'scanning': {
        targetPose.pelvisPos.set(0, NOMINAL_PELVIS_Y - 0.04 + breath * 0.004, 0);
        targetPose.pelvisRot.set(-0.04, 0.08, 0);
        targetPose.spineRot.set(-0.1 + breath * 0.015, -0.1, 0);
        targetPose.headRot.set(-0.12, Math.sin(simTime * 0.9) * 0.1, 0);
        targetPose.leftFootPos.set(-0.145, ANKLE_HEIGHT, -0.06);
        targetPose.rightFootPos.set(0.145, ANKLE_HEIGHT, 0.08);
        targetPose.leftFootRot.set(0, 0.12, 0);
        targetPose.rightFootRot.set(0, -0.18, 0);
        // Right hand aims scanner straight forward (-Z); left hand near chest/wrist readout
        targetPose.leftHandPos.set(-0.18, 0.18 + breath * 0.006, -0.26);
        targetPose.rightHandPos.set(0.18, 0.29 + breath * 0.005, -0.44 - armReach * 0.06);
        targetPose.leftHandRot.set(0.95, 0.35, -0.2);
        targetPose.rightHandRot.set(1.48, -0.06, 0.05);
        targetPose.leftElbowPole.set(-0.66, -0.5, 0.56);
        targetPose.rightElbowPole.set(0.62, -0.55, 0.56);
        targetPose.leftKneePole.set(-0.16, 0.08, -0.98);
        targetPose.rightKneePole.set(0.16, 0.08, -0.98);
        targetPose.fingerCurlL = 0.38;
        targetPose.fingerCurlR = 0.92;
        break;
      }

      case 'bracing': {
        targetPose.pelvisPos.set(leanX * 0.04, 0.72 - crouch * 0.08, 0.04);
        targetPose.pelvisRot.set(-0.16, -0.18, -leanX * 0.08);
        targetPose.spineRot.set(-0.28 + breath * 0.018, 0.16, -leanX * 0.1);
        targetPose.headRot.set(0.24, 0.02, 0);
        targetPose.leftFootPos.set(-0.22, ANKLE_HEIGHT, -0.14);
        targetPose.rightFootPos.set(0.22, ANKLE_HEIGHT, 0.18);
        targetPose.leftFootRot.set(0, 0.22, 0);
        targetPose.rightFootRot.set(0, -0.26, 0);
        targetPose.leftHandPos.set(-0.18, 0.36, -0.34);
        targetPose.rightHandPos.set(0.22, 0.3, -0.38);
        targetPose.leftHandRot.set(1.12, 0.48, -0.4);
        targetPose.rightHandRot.set(1.04, -0.35, 0.32);
        targetPose.leftElbowPole.set(-0.78, -0.42, 0.45);
        targetPose.rightElbowPole.set(0.78, -0.42, 0.45);
        targetPose.leftKneePole.set(-0.24, 0.12, -0.96);
        targetPose.rightKneePole.set(0.24, 0.12, -0.96);
        targetPose.fingerCurlL = 0.96;
        targetPose.fingerCurlR = 0.96;
        break;
      }

      case 'turn_pivot': {
        const dir = leanX < 0 ? -1 : 1;
        targetPose.pelvisPos.set(dir * 0.09, 0.77 - crouch * 0.06, 0.02);
        targetPose.pelvisRot.set(-0.12, -dir * 0.38, dir * 0.12);
        targetPose.spineRot.set(-0.18, dir * 0.24, dir * 0.1);
        targetPose.headRot.set(0.08, dir * 0.42, 0);
        targetPose.leftFootPos.set(-0.22, ANKLE_HEIGHT, -0.18);
        targetPose.rightFootPos.set(0.2, ANKLE_HEIGHT, 0.2);
        targetPose.leftFootRot.set(0, dir * 0.32, 0);
        targetPose.rightFootRot.set(0, dir * -0.44, 0);
        targetPose.leftHandPos.set(-0.36, 0.08, -0.22);
        targetPose.rightHandPos.set(0.36, 0.16, 0.06);
        targetPose.leftHandRot.set(0.36, 0.25, -0.3);
        targetPose.rightHandRot.set(0.36, -0.25, 0.3);
        targetPose.leftElbowPole.set(-0.68, -0.42, 0.6);
        targetPose.rightElbowPole.set(0.68, -0.42, 0.6);
        targetPose.leftKneePole.set(-0.28, 0.1, -0.95);
        targetPose.rightKneePole.set(0.28, 0.1, -0.95);
        targetPose.fingerCurlL = 0.56;
        targetPose.fingerCurlR = 0.56;
        break;
      }
    }

    // Drive independent index finger curl for ALL 4 Journeyman tools (default matches 3-finger cluster).
    const activeToolKind: JourneymanToolKind = locState.hasActiveTool
      ? locState.activeTool
      : pose === 'scanning'
        ? 'scanner'
        : 'none';
    if (pose === 'scanning' || activeToolKind === 'scanner') {
      targetPose.indexCurlL = pose === 'scanning' ? 0.22 : targetPose.fingerCurlL;
      targetPose.indexCurlR = 0.42 + clamp(locState.scanPulse, 0, 1) * 0.34;
    } else if (activeToolKind === 'rangefinder') {
      targetPose.indexCurlL = targetPose.fingerCurlL;
      targetPose.indexCurlR = 0.46 + clamp(locState.scanPulse, 0, 1) * 0.28;
    } else if (activeToolKind === 'grapple' || activeToolKind === 'repair') {
      targetPose.indexCurlL = targetPose.fingerCurlL;
      targetPose.indexCurlR =
        locState.grappleLatched || locState.repairProgress > 0.05 ? 0.78 : 0.42;
    } else {
      targetPose.indexCurlL = targetPose.fingerCurlL;
      targetPose.indexCurlR = targetPose.fingerCurlR;
    }
  }

  function applyExpressiveOverlays(pose: Pilot3DPoseKind, dt: number, simTime: number): void {
    const grounded = locState.hasGrounded
      ? locState.grounded
      : pose !== 'airborne_fall' && pose !== 'vine_swing' && pose !== 'swimming';
    const isWallRun = pose === 'wall_run_left' || pose === 'wall_run_right';

    expressiveInput.forwardSpeedMps = locState.forwardSpeedMps;
    expressiveInput.lateralSpeedMps = locState.lateralSpeedMps;
    expressiveInput.velX = locState.hasVelocity ? locState.velocity.x : undefined;
    expressiveInput.velY = locState.hasVelocity ? locState.velocity.y : undefined;
    expressiveInput.velZ = locState.hasVelocity ? locState.velocity.z : undefined;
    expressiveInput.yawRad = locState.yawRad;
    expressiveInput.yawRateRadSec = locState.yawRateRadSec;
    expressiveInput.grounded = grounded;
    expressiveInput.airborne = !grounded;
    expressiveInput.crouching = pose === 'crouching';
    expressiveInput.sliding = pose === 'sliding';
    expressiveInput.wallRunning = isWallRun;
    expressiveInput.surfaceGravityMs2 = locState.surfaceGravity;
    const landImpulseMag = Math.abs(locState.landingImpulseVy);
    expressiveInput.landingImpulseVy = landImpulseMag > 0 ? -landImpulseMag : 0;
    expressiveInput.slopeDeg = locState.slopeDeg;
    expressiveInput.slopeSideSign = locState.hasSlopeSideSign ? locState.slopeSideSign : undefined;
    expressiveInput.slopeUpDirLocalX = locState.slopeUpDirLocalX;
    expressiveInput.slopeUpDirLocalZ = locState.slopeUpDirLocalZ;
    expressiveInput.dustIntensity = locState.dustIntensity;
    expressiveInput.ashIntensity = locState.ashIntensity;
    expressiveInput.tempC = locState.tempC;
    expressiveInput.windSpeedMps = locState.hasWind
      ? Math.hypot(locState.wind.x, locState.wind.y, locState.wind.z)
      : 0;
    expressiveInput.pilotWorldPos = locState.hasPilotWorldPos ? locState.pilotWorldPos : null;
    expressiveInput.headLookTarget = locState.hasHeadLookTarget ? locState.headLookTarget : null;
    expressiveInput.headLookWeight = locState.headLookWeight;
    expressiveInput.quickTurnTriggered = locState.quickTurnTriggered || pose === 'turn_pivot';
    expressiveInput.pivotDirectionSign = locState.hasPivotDir ? locState.pivotDirectionSign : undefined;
    expressiveInput.simTimeSec = simTime;

    stepExpressiveMotion(expressiveState, expressiveInput, expressiveOut, dt);

    if (!locState.active) return;

    targetPose.pelvisPos.x += expressiveOut.pelvisOffset.x;
    targetPose.pelvisPos.y = Math.max(0.28, targetPose.pelvisPos.y + expressiveOut.pelvisOffset.y);
    targetPose.pelvisPos.z += expressiveOut.pelvisOffset.z;

    targetPose.pelvisRot.x += expressiveOut.pelvisRotOffset.x;
    targetPose.pelvisRot.y += expressiveOut.pelvisRotOffset.y;
    targetPose.pelvisRot.z += expressiveOut.pelvisRotOffset.z;

    targetPose.spineRot.x += expressiveOut.spineRotOffset.x;
    targetPose.spineRot.y += expressiveOut.spineRotOffset.y;
    targetPose.spineRot.z += expressiveOut.spineRotOffset.z;

    targetPose.headRot.x += expressiveOut.headRotOffset.x;
    targetPose.headRot.y += expressiveOut.headRotOffset.y;
    targetPose.headRot.z += expressiveOut.headRotOffset.z;

    if (expressiveOut.slopeBraceActive && pose !== 'scanning' && pose !== 'windsurf_stance') {
      const w = expressiveOut.slopeBraceWeight;
      const sideHand = expressiveOut.slopeBraceSide < 0 ? targetPose.leftHandPos : targetPose.rightHandPos;
      sideHand.x = lerp(sideHand.x, expressiveOut.slopeBraceHandTargetSpine.x, w);
      sideHand.y = lerp(sideHand.y, expressiveOut.slopeBraceHandTargetSpine.y, w);
      sideHand.z = lerp(sideHand.z, expressiveOut.slopeBraceHandTargetSpine.z, w);
    }

    if (expressiveOut.visorShieldActive && pose !== 'windsurf_stance') {
      const w = expressiveOut.visorShieldWeight;
      targetPose.leftHandPos.x = lerp(targetPose.leftHandPos.x, expressiveOut.visorShieldHandTargetSpine.x, w);
      targetPose.leftHandPos.y = lerp(targetPose.leftHandPos.y, expressiveOut.visorShieldHandTargetSpine.y, w);
      targetPose.leftHandPos.z = lerp(targetPose.leftHandPos.z, expressiveOut.visorShieldHandTargetSpine.z, w);
    }
  }

  function stepSingleFootPin(
    side: 'left' | 'right',
    pin: ContactPinState,
    hasContact: boolean,
    contactWorld: IkVec3,
    lockVal: number,
    dstFootPos: THREE.Vector3,
    nominalFootPos: THREE.Vector3,
    dt: number,
    bodyYaw: number,
    checkMidline: boolean,
    allowSwingRelease: boolean
  ): boolean {
    const isLeft = side === 'left';
    const pinActive = hasContact && lockVal > 0.5;
    let anchorYaw = isLeft ? pinAnchorYawL : pinAnchorYawR;
    let liftTimer = isLeft ? turnLiftTimerL : turnLiftTimerR;

    if (hasContact) {
      sTargetIk.x = contactWorld.x;
      sTargetIk.y = contactWorld.y;
      sTargetIk.z = contactWorld.z;
    } else {
      // Ease swing release toward the active procedural ankle target (not a stale frozen point)
      tmpVecB.set(dstFootPos.x, dstFootPos.y - ANKLE_HEIGHT, dstFootPos.z)
        .applyQuaternion(group.quaternion)
        .add(group.position);
      sTargetIk.x = tmpVecB.x;
      sTargetIk.y = tmpVecB.y;
      sTargetIk.z = tmpVecB.z;
    }

    const ensureUncrossedTarget = (): void => {
      if (!checkMidline) return;
      tmpVecB.set(sTargetIk.x, sTargetIk.y, sTargetIk.z)
        .sub(group.position)
        .applyQuaternion(tmpGroupInvQuat);
      const targetCrossed = isLeft
        ? tmpVecB.x > STANCE_PIN_LEFT_MIDLINE_X
        : tmpVecB.x < STANCE_PIN_RIGHT_MIDLINE_X;
      if (targetCrossed) {
        // Synthesize rotated stance target in world space preserving caller ground Y
        tmpVecB.set(nominalFootPos.x, tmpVecB.y, nominalFootPos.z)
          .applyQuaternion(group.quaternion)
          .add(group.position);
        sTargetIk.x = tmpVecB.x;
        sTargetIk.y = tmpVecB.y;
        sTargetIk.z = tmpVecB.z;
      }
    };

    let usedPin = false;
    if (pinActive) {
      const wasPinned = pin.initialized && pin.isPinned;
      if (wasPinned) {
        tmpVecA.set(pin.anchorWorldPos.x, pin.anchorWorldPos.y, pin.anchorWorldPos.z)
          .sub(group.position)
          .applyQuaternion(tmpGroupInvQuat);
        sPinLocal.x = tmpVecA.x;
        sPinLocal.y = tmpVecA.y;
        sPinLocal.z = tmpVecA.z;
        evaluateStancePinReanchor(
          pin,
          sTargetIk,
          sPinLocal,
          bodyYaw - anchorYaw,
          side,
          checkMidline,
          DEFAULT_STANCE_PIN_MAX_DRIFT_M,
          DEFAULT_STANCE_PIN_MAX_YAW_DELTA_RAD,
          sReanchorRes
        );
        if (sReanchorRes.shouldReanchor) {
          ensureUncrossedTarget();
          resetIkContactPinState(pin, sTargetIk);
          stepContactPinning(
            pin,
            sTargetIk,
            true,
            dt,
            false,
            SWING_RELEASE_RATE,
            DEFAULT_STANCE_PIN_MAX_DRIFT_M
          );
          anchorYaw = bodyYaw;
          if (sReanchorRes.reason === 'midline_cross' || sReanchorRes.reason === 'yaw_turn') {
            liftTimer = TURN_PIVOT_LIFT_DUR_SEC;
          }
        } else {
          stepContactPinning(
            pin,
            sTargetIk,
            true,
            dt,
            false,
            SWING_RELEASE_RATE,
            DEFAULT_STANCE_PIN_MAX_DRIFT_M
          );
          liftTimer = Math.max(0, liftTimer - dt);
        }
      } else {
        ensureUncrossedTarget();
        stepContactPinning(
          pin,
          sTargetIk,
          true,
          dt,
          false,
          SWING_RELEASE_RATE,
          DEFAULT_STANCE_PIN_MAX_DRIFT_M
        );
        anchorYaw = bodyYaw;
        liftTimer = Math.max(0, liftTimer - dt);
      }

      const liftU = clamp(1 - liftTimer / TURN_PIVOT_LIFT_DUR_SEC, 0, 1);
      const liftY = liftTimer > 0 ? Math.sin(Math.PI * liftU) * TURN_PIVOT_LIFT_PEAK_M : 0;

      tmpVecA.set(pin.worldPos.x, pin.worldPos.y, pin.worldPos.z)
        .sub(group.position)
        .applyQuaternion(tmpGroupInvQuat);
      // Allow downhill foot to drop below pilot root Y on slopes (no Math.max(0, ...) clamp)
      dstFootPos.set(tmpVecA.x, tmpVecA.y + ANKLE_HEIGHT + liftY, tmpVecA.z);
      usedPin = true;
    } else {
      liftTimer = Math.max(0, liftTimer - dt);
      if (pin.initialized) {
        stepContactPinning(
          pin,
          sTargetIk,
          false,
          dt,
          false,
          SWING_RELEASE_RATE,
          DEFAULT_STANCE_PIN_MAX_DRIFT_M
        );
        if (allowSwingRelease && pin.contactLock > 0.01) {
          tmpVecA.set(pin.worldPos.x, pin.worldPos.y, pin.worldPos.z)
            .sub(group.position)
            .applyQuaternion(tmpGroupInvQuat);
          const releaseDist = Math.hypot(
            tmpVecA.x - dstFootPos.x,
            tmpVecA.y + ANKLE_HEIGHT - dstFootPos.y,
            tmpVecA.z - dstFootPos.z
          );
          if (releaseDist <= 0.85) {
            dstFootPos.set(tmpVecA.x, tmpVecA.y + ANKLE_HEIGHT, tmpVecA.z);
          }
        }
      }
    }

    if (isLeft) {
      pinAnchorYawL = anchorYaw;
      turnLiftTimerL = liftTimer;
    } else {
      pinAnchorYawR = anchorYaw;
      turnLiftTimerR = liftTimer;
    }
    return usedPin;
  }

  function applyContactPinningAndSlope(pose: Pilot3DPoseKind, dt: number): void {
    slopeHasDrop = false;
    slopePelvisY = NOMINAL_PELVIS_Y;
    slopePelvisPitch = 0;
    slopePelvisRoll = 0;
    slopeAnkleLPitch = 0;
    slopeAnkleLRoll = 0;
    slopeAnkleRPitch = 0;
    slopeAnkleRRoll = 0;
    if (!locState.active) return;

    tmpGroupInvQuat.copy(group.quaternion).invert();
    tmpLocalFwd.set(0, 0, -1).applyQuaternion(group.quaternion);
    const bodyYaw = Math.atan2(-tmpLocalFwd.x, -tmpLocalFwd.z);

    const checkMidline =
      pose !== 'windsurf_stance' && pose !== 'hoverboard_stance' && pose !== 'sliding';
    const allowSwingRelease =
      pose !== 'seated' &&
      pose !== 'windsurf_stance' &&
      pose !== 'hoverboard_stance' &&
      pose !== 'swimming' &&
      pose !== 'airborne_fall' &&
      pose !== 'vine_swing' &&
      pose !== 'sliding';

    // Foot contact pins bypass the global exp(-9*dt) blend strictly for zero foot-slide!
    const pinActiveL = stepSingleFootPin(
      'left',
      pinFootL,
      locState.hasFootContactL,
      locState.footContactL,
      locState.footLockL,
      currentPose.leftFootPos,
      targetPose.leftFootPos,
      dt,
      bodyYaw,
      checkMidline,
      allowSwingRelease
    );
    const pinActiveR = stepSingleFootPin(
      'right',
      pinFootR,
      locState.hasFootContactR,
      locState.footContactR,
      locState.footLockR,
      currentPose.rightFootPos,
      targetPose.rightFootPos,
      dt,
      bodyYaw,
      checkMidline,
      allowSwingRelease
    );

    // Slope pelvis drop + ankle alignment when surface normals are provided (rotate world normals into group local space!)
    if (locState.hasFootNormalL && locState.hasFootNormalR && (pinActiveL || pinActiveR || isCyclicGaitPose(pose))) {
      sSlopeFootL.x = currentPose.leftFootPos.x;
      sSlopeFootL.y = currentPose.leftFootPos.y - ANKLE_HEIGHT;
      sSlopeFootL.z = currentPose.leftFootPos.z;
      sSlopeFootR.x = currentPose.rightFootPos.x;
      sSlopeFootR.y = currentPose.rightFootPos.y - ANKLE_HEIGHT;
      sSlopeFootR.z = currentPose.rightFootPos.z;

      tmpFootNormalL
        .set(locState.footNormalL.x, locState.footNormalL.y, locState.footNormalL.z)
        .applyQuaternion(tmpGroupInvQuat);
      tmpFootNormalR
        .set(locState.footNormalR.x, locState.footNormalR.y, locState.footNormalR.z)
        .applyQuaternion(tmpGroupInvQuat);
      sLocalNormalL.x = tmpFootNormalL.x;
      sLocalNormalL.y = tmpFootNormalL.y;
      sLocalNormalL.z = tmpFootNormalL.z;
      sLocalNormalR.x = tmpFootNormalR.x;
      sLocalNormalR.y = tmpFootNormalR.y;
      sLocalNormalR.z = tmpFootNormalR.z;

      computeSlopePelvisAndAnkles(
        sSlopeFootL,
        sSlopeFootR,
        sLocalNormalL,
        sLocalNormalR,
        35,
        slopeResult,
        NOMINAL_PELVIS_Y,
        ANKLE_HEIGHT
      );
      if (slopeResult.footHeightDeltaY > 0.01) {
        slopeHasDrop = true;
        slopePelvisY = slopeResult.pelvisY;
        slopePelvisPitch = slopeResult.pelvisTiltPitchRad;
        slopePelvisRoll = slopeResult.pelvisTiltRollRad;
      }
      slopeAnkleLPitch = slopeResult.ankleAnglesL.pitchRad;
      slopeAnkleLRoll = slopeResult.ankleAnglesL.rollRad;
      slopeAnkleRPitch = slopeResult.ankleAnglesR.pitchRad;
      slopeAnkleRRoll = slopeResult.ankleAnglesR.rollRad;
    }
  }

  function applyPoseAndKinematics(pose: Pilot3DPoseKind, params: Pilot3DPoseParams, dt: number): void {
    // Anatomical lumbar + thoracic spine split (zero per-frame alloc)
    sSpineAngles.pitch = currentPose.spineRot.x;
    sSpineAngles.yaw = currentPose.spineRot.y;
    sSpineAngles.roll = currentPose.spineRot.z;
    splitSpineCounterRotation(
      spineSplit,
      sSpineAngles,
      currentPose.pelvisRot.y
    );

    pelvisPivot.rotation.order = 'YXZ';
    pelvisPivot.rotation.set(
      currentPose.pelvisRot.x + slopePelvisPitch,
      currentPose.pelvisRot.y,
      currentPose.pelvisRot.z + slopePelvisRoll
    );
    tmpEuler.set(pelvisPivot.rotation.x, pelvisPivot.rotation.y, pelvisPivot.rotation.z, 'YXZ');
    tmpQuatPelvis.setFromEuler(tmpEuler);

    // Reach-triangle pelvis lowering so stance/pinned feet reach the floor cleanly without IK clamping
    let solvedPelvisY = slopeHasDrop
      ? Math.min(currentPose.pelvisPos.y, slopePelvisY)
      : currentPose.pelvisPos.y;
    const applyReachLower =
      pose !== 'seated' &&
      pose !== 'windsurf_stance' &&
      pose !== 'hoverboard_stance' &&
      pose !== 'swimming' &&
      pose !== 'airborne_fall' &&
      pose !== 'vine_swing' &&
      pose !== 'sliding' &&
      pose !== 'skill_roll';
    if (applyReachLower) {
      const effReach = THIGH_LEN + SHIN_LEN - 0.002;
      const effReachSq = effReach * effReach;
      tmpHipOffL.set(-HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis);
      tmpHipOffR.set(HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis);
      const checkL = locState.active
        ? pinFootL.isPinned
        : isCyclicGaitPose(pose) || pose === 'standing_idle';
      const checkR = locState.active
        ? pinFootR.isPinned
        : isCyclicGaitPose(pose) || pose === 'standing_idle';
      if (checkL) {
        const dxL = currentPose.leftFootPos.x - (currentPose.pelvisPos.x + tmpHipOffL.x);
        const dzL = currentPose.leftFootPos.z - (currentPose.pelvisPos.z + tmpHipOffL.z);
        const hSqL = dxL * dxL + dzL * dzL;
        const maxYL =
          currentPose.leftFootPos.y -
          tmpHipOffL.y +
          (hSqL < effReachSq ? Math.sqrt(effReachSq - hSqL) : 0);
        if (maxYL < solvedPelvisY) solvedPelvisY = maxYL;
      }
      if (checkR) {
        const dxR = currentPose.rightFootPos.x - (currentPose.pelvisPos.x + tmpHipOffR.x);
        const dzR = currentPose.rightFootPos.z - (currentPose.pelvisPos.z + tmpHipOffR.z);
        const hSqR = dxR * dxR + dzR * dzR;
        const maxYR =
          currentPose.rightFootPos.y -
          tmpHipOffR.y +
          (hSqR < effReachSq ? Math.sqrt(effReachSq - hSqR) : 0);
        if (maxYR < solvedPelvisY) solvedPelvisY = maxYR;
      }
      // Keep pelvis strictly above minimum 145-deg flexed leg length (~0.247 m) so stance boots never sink
      const minFloorPelvisY = Math.min(currentPose.leftFootPos.y, currentPose.rightFootPos.y) + 0.255;
      if (solvedPelvisY < minFloorPelvisY) solvedPelvisY = minFloorPelvisY;
    }

    pelvisPivot.position.set(
      currentPose.pelvisPos.x,
      solvedPelvisY,
      currentPose.pelvisPos.z
    );

    spinePivot.rotation.order = 'YXZ';
    // Apply achieved anatomical spine total when within ordinary locomotion; allow full pitch for swimming/roll
    if (pose === 'swimming' || pose === 'skill_roll' || pose === 'sliding') {
      spinePivot.rotation.set(currentPose.spineRot.x, currentPose.spineRot.y, currentPose.spineRot.z);
    } else {
      spinePivot.rotation.set(
        spineSplit.totalAchieved.pitch,
        spineSplit.totalAchieved.yaw,
        spineSplit.totalAchieved.roll
      );
    }

    headPivot.position.set(0, HEAD_PIVOT_Y - (firstPersonMode ? currentComBobY : 0), 0);
    headPivot.rotation.order = 'YXZ';
    headPivot.rotation.set(currentPose.headRot.x, currentPose.headRot.y, currentPose.headRot.z);

    // Direct hip positions in pilot.group space (zero GC)
    tmpHipL.set(-HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis).add(pelvisPivot.position);
    tmpHipR.set(HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis).add(pelvisPivot.position);

    // Limited pole-stabilized 2-bone IK for legs (strict 0..145 deg knee ROM, zero hyperextension)
    applySolvedTwoBone(
      ikOutLegL,
      tmpHipL,
      currentPose.leftFootPos,
      THIGH_LEN,
      SHIN_LEN,
      currentPose.leftKneePole,
      KNEE_IK_LIMITS,
      prevBendLegL,
      leftLeg.thighGroup,
      leftLeg.kneeGroup,
      leftLeg.shinGroup,
      false
    );
    applySolvedTwoBone(
      ikOutLegR,
      tmpHipR,
      currentPose.rightFootPos,
      THIGH_LEN,
      SHIN_LEN,
      currentPose.rightKneePole,
      KNEE_IK_LIMITS,
      prevBendLegR,
      rightLeg.thighGroup,
      rightLeg.kneeGroup,
      rightLeg.shinGroup,
      false
    );

    // Pin boot origins strictly to solved ankle endpoints so ankle never separates at max reach
    leftLeg.bootGroup.position.set(ikOutLegL.endPos.x, ikOutLegL.endPos.y, ikOutLegL.endPos.z);
    leftLeg.bootGroup.rotation.order = 'YXZ';
    leftLeg.bootGroup.rotation.set(
      currentPose.leftFootRot.x + slopeAnkleLPitch,
      currentPose.leftFootRot.y,
      currentPose.leftFootRot.z + slopeAnkleLRoll
    );

    rightLeg.bootGroup.position.set(ikOutLegR.endPos.x, ikOutLegR.endPos.y, ikOutLegR.endPos.z);
    rightLeg.bootGroup.rotation.order = 'YXZ';
    rightLeg.bootGroup.rotation.set(
      currentPose.rightFootRot.x + slopeAnkleRPitch,
      currentPose.rightFootRot.y,
      currentPose.rightFootRot.z + slopeAnkleRRoll
    );

    // Resolve hand contact pins, Journeyman tool aiming, & windsurf boom targets in final spinePivot frame
    const applyBoomTargets = pose === 'windsurf_stance' && hasFiniteBoomTargets(params);
    const activeToolKind: JourneymanToolKind = locState.hasActiveTool
      ? locState.activeTool
      : pose === 'scanning'
        ? 'scanner'
        : 'none';
    const pinHandActiveL = locState.active && locState.hasHandTargetL && locState.handLockL > 0.5;
    const pinHandActiveR = locState.active && locState.hasHandTargetR && locState.handLockR > 0.5;
    const applyToolAimR =
      locState.active &&
      !pinHandActiveR &&
      !applyBoomTargets &&
      activeToolKind !== 'none' &&
      locState.hasIkAimTarget &&
      locState.ikAimWeight > 0.01;
    if (pinHandActiveL || pinHandActiveR || applyBoomTargets || applyToolAimR) {
      tmpEuler.set(spinePivot.rotation.x, spinePivot.rotation.y, spinePivot.rotation.z, 'YXZ');
      tmpQuatSpine.setFromEuler(tmpEuler);
      tmpSpineOrigin.set(0, SPINE_OFFSET_Y, 0).applyQuaternion(tmpQuatPelvis).add(pelvisPivot.position);
      tmpSpineWorldQuat.multiplyQuaternions(tmpQuatPelvis, tmpQuatSpine);
      tmpSpineInvQuat.copy(tmpSpineWorldQuat).invert();
    }

    if (locState.active) {
      if (pinHandActiveL || pinHandActiveR || applyToolAimR) {
        tmpWorldSpineQuat.multiplyQuaternions(group.quaternion, tmpSpineWorldQuat);
        tmpWorldSpineInvQuat.copy(tmpWorldSpineQuat).invert();
      }
      const followMoving = pose === 'vine_swing';
      if (pinHandActiveL) {
        sTargetIk.x = locState.handTargetL.x;
        sTargetIk.y = locState.handTargetL.y;
        sTargetIk.z = locState.handTargetL.z;
        stepContactPinning(pinHandL, sTargetIk, true, dt, followMoving);
        tmpVecB.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
        tmpVecA.set(pinHandL.worldPos.x, pinHandL.worldPos.y, pinHandL.worldPos.z)
          .sub(tmpVecB)
          .applyQuaternion(tmpWorldSpineInvQuat);
        currentPose.leftHandPos.copy(tmpVecA);
      } else if (locState.hasHandTargetL) {
        sTargetIk.x = locState.handTargetL.x;
        sTargetIk.y = locState.handTargetL.y;
        sTargetIk.z = locState.handTargetL.z;
        stepContactPinning(pinHandL, sTargetIk, false, dt, false);
      } else if (pinHandL.initialized) {
        stepContactPinning(pinHandL, pinHandL.worldPos, false, dt, false);
      }

      if (pinHandActiveR) {
        sTargetIk.x = locState.handTargetR.x;
        sTargetIk.y = locState.handTargetR.y;
        sTargetIk.z = locState.handTargetR.z;
        stepContactPinning(pinHandR, sTargetIk, true, dt, followMoving);
        tmpVecB.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
        tmpVecA.set(pinHandR.worldPos.x, pinHandR.worldPos.y, pinHandR.worldPos.z)
          .sub(tmpVecB)
          .applyQuaternion(tmpWorldSpineInvQuat);
        currentPose.rightHandPos.copy(tmpVecA);
      } else if (locState.hasHandTargetR) {
        sTargetIk.x = locState.handTargetR.x;
        sTargetIk.y = locState.handTargetR.y;
        sTargetIk.z = locState.handTargetR.z;
        stepContactPinning(pinHandR, sTargetIk, false, dt, false);
      } else if (pinHandR.initialized) {
        stepContactPinning(pinHandR, pinHandR.worldPos, false, dt, false);
      }

      if (applyToolAimR) {
        const w = clamp(locState.ikAimWeight, 0, 1);
        tmpVecB.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
        tmpVecA
          .set(locState.ikAimTarget.x, locState.ikAimTarget.y, locState.ikAimTarget.z)
          .sub(tmpVecB)
          .applyQuaternion(tmpWorldSpineInvQuat);
        tmpAimDir.set(
          tmpVecA.x - SHOULDER_OFFSET_X,
          tmpVecA.y - SHOULDER_OFFSET_Y,
          tmpVecA.z
        );
        const dirLen = tmpAimDir.length();
        if (dirLen > 1e-4) {
          tmpAimDir.multiplyScalar(1 / dirLen);
          const aimReach = clamp(dirLen * 0.65, 0.36, 0.48);
          const targetHx = SHOULDER_OFFSET_X + tmpAimDir.x * aimReach;
          const targetHy = SHOULDER_OFFSET_Y + tmpAimDir.y * aimReach;
          const targetHz = Math.min(-0.14, tmpAimDir.z * aimReach);
          currentPose.rightHandPos.x = lerp(currentPose.rightHandPos.x, targetHx, w);
          currentPose.rightHandPos.y = lerp(currentPose.rightHandPos.y, targetHy, w);
          currentPose.rightHandPos.z = lerp(currentPose.rightHandPos.z, targetHz, w);
          const aimHoriz = Math.max(1e-4, Math.hypot(tmpAimDir.x, tmpAimDir.z));
          const aimPitch = clamp(Math.atan2(tmpAimDir.y, aimHoriz), -1.1, 1.1);
          const aimYaw = clamp(Math.atan2(-tmpAimDir.x, -tmpAimDir.z), -1.1, 1.1);
          currentPose.rightHandRot.x = lerp(currentPose.rightHandRot.x, aimPitch, w);
          currentPose.rightHandRot.y = lerp(currentPose.rightHandRot.y, aimYaw, w);
        }
      }
    } else {
      if (pinHandL.initialized) {
        stepContactPinning(pinHandL, pinHandL.worldPos, false, dt, false);
      }
      if (pinHandR.initialized) {
        stepContactPinning(pinHandR, pinHandR.worldPos, false, dt, false);
      }
    }

    // Windsurf direct boom-lock transformed into final solved pelvisPivot/spinePivot frame (bypasses blend gap)
    if (applyBoomTargets) {
      tmpBoomL.set(params.boomLeftLocal!.x, params.boomLeftLocal!.y, params.boomLeftLocal!.z);
      tmpBoomR.set(params.boomRightLocal!.x, params.boomRightLocal!.y, params.boomRightLocal!.z);
      currentPose.leftHandPos.copy(tmpBoomL).sub(tmpSpineOrigin).applyQuaternion(tmpSpineInvQuat);
      currentPose.rightHandPos.copy(tmpBoomR).sub(tmpSpineOrigin).applyQuaternion(tmpSpineInvQuat);
    }

    // Scapulohumeral clavicle elevation/protraction feeding shoulder sockets in spine space
    sFootGroundL.x = currentPose.leftHandPos.x;
    sFootGroundL.y = currentPose.leftHandPos.y;
    sFootGroundL.z = currentPose.leftHandPos.z;
    solveClavicleShoulder(clavicleL, -1, sFootGroundL);
    tmpShL.set(clavicleL.shoulderPos.x, clavicleL.shoulderPos.y, clavicleL.shoulderPos.z);

    sFootGroundR.x = currentPose.rightHandPos.x;
    sFootGroundR.y = currentPose.rightHandPos.y;
    sFootGroundR.z = currentPose.rightHandPos.z;
    solveClavicleShoulder(clavicleR, 1, sFootGroundR);
    tmpShR.set(clavicleR.shoulderPos.x, clavicleR.shoulderPos.y, clavicleR.shoulderPos.z);

    if (locState.active && expressiveOut.coldShiverActive) {
      tmpShL.y += expressiveOut.shoulderElevationOffsetM;
      tmpShR.y += expressiveOut.shoulderElevationOffsetM;
    }

    // Limited pole-stabilized 2-bone IK for arms (strict 0..142 deg elbow ROM)
    applySolvedTwoBone(
      ikOutArmL,
      tmpShL,
      currentPose.leftHandPos,
      UPPER_ARM_LEN,
      FORE_ARM_LEN,
      currentPose.leftElbowPole,
      ELBOW_IK_LIMITS,
      prevBendArmL,
      leftArm.upperGroup,
      leftArm.elbowGroup,
      leftArm.foreGroup,
      true
    );
    applySolvedTwoBone(
      ikOutArmR,
      tmpShR,
      currentPose.rightHandPos,
      UPPER_ARM_LEN,
      FORE_ARM_LEN,
      currentPose.rightElbowPole,
      ELBOW_IK_LIMITS,
      prevBendArmR,
      rightArm.upperGroup,
      rightArm.elbowGroup,
      rightArm.foreGroup,
      true
    );

    leftArm.handGroup.position.set(ikOutArmL.endPos.x, ikOutArmL.endPos.y, ikOutArmL.endPos.z);
    leftArm.handGroup.rotation.order = 'YXZ';
    leftArm.handGroup.rotation.set(currentPose.leftHandRot.x, currentPose.leftHandRot.y, currentPose.leftHandRot.z);
    leftArm.fingerBlockPivot.rotation.x = currentPose.fingerCurlL * 1.15;
    leftArm.indexFingerPivot.rotation.x = currentPose.indexCurlL * 1.15;
    leftArm.thumbPivot.rotation.x = 0.2 + currentPose.fingerCurlL * 0.45;

    rightArm.handGroup.position.set(ikOutArmR.endPos.x, ikOutArmR.endPos.y, ikOutArmR.endPos.z);
    rightArm.handGroup.rotation.order = 'YXZ';
    rightArm.handGroup.rotation.set(currentPose.rightHandRot.x, currentPose.rightHandRot.y, currentPose.rightHandRot.z);
    rightArm.fingerBlockPivot.rotation.x = currentPose.fingerCurlR * 1.15;
    rightArm.indexFingerPivot.rotation.x = currentPose.indexCurlR * 1.15;
    rightArm.thumbPivot.rotation.x = 0.2 + currentPose.fingerCurlR * 0.45;
  }

  function writeRibbonChain(
    chain: VerletChainState,
    vertStart: number,
    baseWidth: number,
    tipWidth: number
  ): void {
    const pos = chain.positions;
    const n = chain.nodeCount;
    let vCursor = vertStart;
    let sx = -1, sy = 0, sz = 0;
    let prevTx = 0, prevTy = -1, prevTz = 0;

    for (let i = 0; i < n - 1; i++) {
      const a = i * 3;
      const b = a + 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];

      let tx = bx - ax;
      let ty = by - ay;
      let tz = bz - az;
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-6) {
        tx /= tLen; ty /= tLen; tz /= tLen;
      } else {
        tx = prevTx; ty = prevTy; tz = prevTz;
      }

      if (i === 0) {
        // Project broadside shoulder axis (-X) orthogonal to root tangent so ribbons
        // stay broadside hanging down (0,-1,0) AND streaming back (0,0,+1) without +Z snap
        if (Math.abs(tx) < 0.92) {
          sx = -1 + tx * tx;
          sy = tx * ty;
          sz = tx * tz;
        } else {
          // Near pure ±X tangent: project outward +Z orthogonal to tangent
          sx = -tz * tx;
          sy = -tz * ty;
          sz = 1 - tz * tz;
        }
        const sl = Math.hypot(sx, sy, sz) || 1;
        sx /= sl; sy /= sl; sz /= sl;
      } else {
        // Minimal-twist Rodrigues parallel transport from prevT -> T (no hardcoded +Z snap)
        const dot = clamp(prevTx * tx + prevTy * ty + prevTz * tz, -1, 1);
        if (dot < 0.9999) {
          const kax = prevTy * tz - prevTz * ty;
          const kay = prevTz * tx - prevTx * tz;
          const kaz = prevTx * ty - prevTy * tx;
          const kal = Math.hypot(kax, kay, kaz);
          if (kal > 1e-6) {
            const kkx = kax / kal, kky = kay / kal, kkz = kaz / kal;
            const cA = dot;
            const sA = Math.sqrt(Math.max(0, 1 - cA * cA));
            const kDotS = kkx * sx + kky * sy + kkz * sz;
            const cx1 = kky * sz - kkz * sy;
            const cy1 = kkz * sx - kkx * sz;
            const cz1 = kkx * sy - kky * sx;
            sx = sx * cA + cx1 * sA + kkx * kDotS * (1 - cA);
            sy = sy * cA + cy1 * sA + kky * kDotS * (1 - cA);
            sz = sz * cA + cz1 * sA + kkz * kDotS * (1 - cA);
          }
          // For exact 180-deg reversal (dot ~ -1), rotating pi around s leaves s unchanged
        }
        // Re-orthogonalize side axis against tangent
        const sDotT = sx * tx + sy * ty + sz * tz;
        sx -= tx * sDotT; sy -= ty * sDotT; sz -= tz * sDotT;
        const sl = Math.hypot(sx, sy, sz);
        if (sl > 1e-6) {
          sx /= sl; sy /= sl; sz /= sl;
        }
      }
      prevTx = tx; prevTy = ty; prevTz = tz;

      // Face normal = tangent x side
      let nx = ty * sz - tz * sy;
      let ny = tz * sx - tx * sz;
      let nz = tx * sy - ty * sx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;

      const t0 = i / (n - 1);
      const t1 = (i + 1) / (n - 1);
      const hw0 = 0.5 * lerp(baseWidth, tipWidth, t0);
      const hw1 = 0.5 * lerp(baseWidth, tipWidth, t1);

      const x0L = ax - sx * hw0, y0L = ay - sy * hw0, z0L = az - sz * hw0;
      const x0R = ax + sx * hw0, y0R = ay + sy * hw0, z0R = az + sz * hw0;
      const x1L = bx - sx * hw1, y1L = by - sy * hw1, z1L = bz - sz * hw1;
      const x1R = bx + sx * hw1, y1R = by + sy * hw1, z1R = bz + sz * hw1;

      let vOut = vCursor * 3;
      secPositions[vOut] = x0L; secPositions[vOut + 1] = y0L; secPositions[vOut + 2] = z0L;
      secPositions[vOut + 3] = x1L; secPositions[vOut + 4] = y1L; secPositions[vOut + 5] = z1L;
      secPositions[vOut + 6] = x0R; secPositions[vOut + 7] = y0R; secPositions[vOut + 8] = z0R;
      secPositions[vOut + 9] = x0R; secPositions[vOut + 10] = y0R; secPositions[vOut + 11] = z0R;
      secPositions[vOut + 12] = x1L; secPositions[vOut + 13] = y1L; secPositions[vOut + 14] = z1L;
      secPositions[vOut + 15] = x1R; secPositions[vOut + 16] = y1R; secPositions[vOut + 17] = z1R;
      for (let k = 0; k < 6; k++) {
        secNormals[vOut] = nx;
        secNormals[vOut + 1] = ny;
        secNormals[vOut + 2] = nz;
        vOut += 3;
      }
      vCursor += 6;
    }
  }

  // Scratch scalars for zero-GC tube generation
  const ringPtsX = new Float64Array(ANTENNA_SIDES);
  const ringPtsY = new Float64Array(ANTENNA_SIDES);
  const ringPtsZ = new Float64Array(ANTENNA_SIDES);
  const nextPtsX = new Float64Array(ANTENNA_SIDES);
  const nextPtsY = new Float64Array(ANTENNA_SIDES);
  const nextPtsZ = new Float64Array(ANTENNA_SIDES);
  const antRadX = new Float64Array(ANTENNA_SIDES);
  const antRadY = new Float64Array(ANTENNA_SIDES);
  const antRadZ = new Float64Array(ANTENNA_SIDES);

  function writeAntennaChain(chain: VerletChainState, vertStart: number): void {
    const pos = chain.positions;
    const n = chain.nodeCount;
    let vCursor = vertStart;
    for (let i = 0; i < n - 1; i++) {
      const a = i * 3;
      const b = a + 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];

      let tx = bx - ax, ty = by - ay, tz = bz - az;
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen; ty /= tLen; tz /= tLen;

      // Orthogonal basis (u, v) around tangent
      const refX = Math.abs(tx) < 0.85 ? 1 : 0;
      const refZ = Math.abs(tx) < 0.85 ? 0 : 1;
      let ux = ty * refZ;
      let uy = tz * refX - tx * refZ;
      let uz = -ty * refX;
      const uLen = Math.hypot(ux, uy, uz) || 1;
      ux /= uLen; uy /= uLen; uz /= uLen;
      const vx = ty * uz - tz * uy;
      const vy = tz * ux - tx * uz;
      const vz = tx * uy - ty * ux;

      const r0 = lerp(0.0075, 0.0026, i / (n - 1));
      const r1 = lerp(0.0075, 0.0026, (i + 1) / (n - 1));

      for (let s = 0; s < ANTENNA_SIDES; s++) {
        const ang = (s * TWO_PI) / ANTENNA_SIDES;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rx = ux * ca + vx * sa;
        const ry = uy * ca + vy * sa;
        const rz = uz * ca + vz * sa;
        antRadX[s] = rx; antRadY[s] = ry; antRadZ[s] = rz;
        ringPtsX[s] = ax + rx * r0; ringPtsY[s] = ay + ry * r0; ringPtsZ[s] = az + rz * r0;
        nextPtsX[s] = bx + rx * r1; nextPtsY[s] = by + ry * r1; nextPtsZ[s] = bz + rz * r1;
      }

      for (let s = 0; s < ANTENNA_SIDES; s++) {
        const sn = (s + 1) % ANTENNA_SIDES;
        const dst0 = vCursor * 3;
        // Triangle 1: (s0, s1, sn0)
        secPositions[dst0] = ringPtsX[s]; secPositions[dst0 + 1] = ringPtsY[s]; secPositions[dst0 + 2] = ringPtsZ[s];
        secNormals[dst0] = antRadX[s]; secNormals[dst0 + 1] = antRadY[s]; secNormals[dst0 + 2] = antRadZ[s];
        secPositions[dst0 + 3] = nextPtsX[s]; secPositions[dst0 + 4] = nextPtsY[s]; secPositions[dst0 + 5] = nextPtsZ[s];
        secNormals[dst0 + 3] = antRadX[s]; secNormals[dst0 + 4] = antRadY[s]; secNormals[dst0 + 5] = antRadZ[s];
        secPositions[dst0 + 6] = ringPtsX[sn]; secPositions[dst0 + 7] = ringPtsY[sn]; secPositions[dst0 + 8] = ringPtsZ[sn];
        secNormals[dst0 + 6] = antRadX[sn]; secNormals[dst0 + 7] = antRadY[sn]; secNormals[dst0 + 8] = antRadZ[sn];
        // Triangle 2: (sn0, s1, sn1)
        secPositions[dst0 + 9] = ringPtsX[sn]; secPositions[dst0 + 10] = ringPtsY[sn]; secPositions[dst0 + 11] = ringPtsZ[sn];
        secNormals[dst0 + 9] = antRadX[sn]; secNormals[dst0 + 10] = antRadY[sn]; secNormals[dst0 + 11] = antRadZ[sn];
        secPositions[dst0 + 12] = nextPtsX[s]; secPositions[dst0 + 13] = nextPtsY[s]; secPositions[dst0 + 14] = nextPtsZ[s];
        secNormals[dst0 + 12] = antRadX[s]; secNormals[dst0 + 13] = antRadY[s]; secNormals[dst0 + 14] = antRadZ[s];
        secPositions[dst0 + 15] = nextPtsX[sn]; secPositions[dst0 + 16] = nextPtsY[sn]; secPositions[dst0 + 17] = nextPtsZ[sn];
        secNormals[dst0 + 15] = antRadX[sn]; secNormals[dst0 + 16] = antRadY[sn]; secNormals[dst0 + 17] = antRadZ[sn];
        vCursor += 6;
      }
    }
  }

  function updateSecondaryChainMeshes(): void {
    // 1. Combined antenna + scarf + harness straps (zero GC)
    writeAntennaChain(secondaryState.antenna, antVertStart);
    writeRibbonChain(secondaryState.scarfTether, scarfVertStart, 0.048, 0.072);
    writeRibbonChain(secondaryState.strapL, strapLVertStart, 0.036, 0.026);
    writeRibbonChain(secondaryState.strapR, strapRVertStart, 0.036, 0.026);
    secPosAttr.needsUpdate = true;
    secNormAttr.needsUpdate = true;

    // 2. Dual-pinned ribbed O2 breathing hose swept smoothly with parallel-transport frame
    const hoseChain = secondaryState.o2Hose;
    for (let i = 0; i < HOSE_RINGS; i++) {
      sampleChainCatmullRom(hoseChain.positions, hoseChain.nodeCount, i / (HOSE_RINGS - 1), hoseCenters, i * 3);
    }

    let fx = 1, fy = 0, fz = 0;
    let ux = 0, uy = 0, uz = 1;
    let prevTx = 0, prevTy = 1, prevTz = 0;

    for (let i = 0; i < HOSE_RINGS; i++) {
      const cIdx = i * 3;
      const cx = hoseCenters[cIdx], cy = hoseCenters[cIdx + 1], cz = hoseCenters[cIdx + 2];
      const pIdx = Math.max(0, i - 1) * 3;
      const nIdx = Math.min(HOSE_RINGS - 1, i + 1) * 3;
      let tx = hoseCenters[nIdx] - hoseCenters[pIdx];
      let ty = hoseCenters[nIdx + 1] - hoseCenters[pIdx + 1];
      let tz = hoseCenters[nIdx + 2] - hoseCenters[pIdx + 2];
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-6) {
        tx /= tLen; ty /= tLen; tz /= tLen;
      } else {
        tx = 0; ty = 1; tz = 0;
      }

      if (i === 0) {
        const refX = Math.abs(tx) < 0.85 ? 1 : 0;
        const refZ = Math.abs(tx) < 0.85 ? 0 : 1;
        fx = ty * refZ;
        fy = tz * refX - tx * refZ;
        fz = -ty * refX;
        const fl = Math.hypot(fx, fy, fz) || 1;
        fx /= fl; fy /= fl; fz /= fl;
        ux = ty * fz - tz * fy;
        uy = tz * fx - tx * fz;
        uz = tx * fy - ty * fx;
      } else {
        // Minimal-twist parallel transport from prevT -> T
        const dot = clamp(prevTx * tx + prevTy * ty + prevTz * tz, -1, 1);
        if (dot < 0.9999) {
          const ax = prevTy * tz - prevTz * ty;
          const ay = prevTz * tx - prevTx * tz;
          const az = prevTx * ty - prevTy * tx;
          const al = Math.hypot(ax, ay, az);
          if (al > 1e-6) {
            const kkx = ax / al, kky = ay / al, kkz = az / al;
            const cA = dot;
            const sA = Math.sqrt(Math.max(0, 1 - cA * cA));
            const kDotF = kkx * fx + kky * fy + kkz * fz;
            const cx1 = kky * fz - kkz * fy;
            const cy1 = kkz * fx - kkx * fz;
            const cz1 = kkx * fy - kky * fx;
            fx = fx * cA + cx1 * sA + kkx * kDotF * (1 - cA);
            fy = fy * cA + cy1 * sA + kky * kDotF * (1 - cA);
            fz = fz * cA + cz1 * sA + kkz * kDotF * (1 - cA);
          }
        }
        // Re-orthogonalize against tangent
        const fDotT = fx * tx + fy * ty + fz * tz;
        fx -= tx * fDotT; fy -= ty * fDotT; fz -= tz * fDotT;
        const fl = Math.hypot(fx, fy, fz) || 1;
        fx /= fl; fy /= fl; fz /= fl;
        ux = ty * fz - tz * fy;
        uy = tz * fx - tx * fz;
        uz = tx * fy - ty * fx;
      }
      prevTx = tx; prevTy = ty; prevTz = tz;

      const uFrac = i / (HOSE_RINGS - 1);
      const endFade = Math.min(1, Math.min(uFrac, 1 - uFrac) * 6);
      const radius = HOSE_BASE_RADIUS * (1 + 0.19 * endFade * Math.sin(uFrac * HOSE_RING_COUNT * TWO_PI));

      for (let j = 0; j < HOSE_RADIAL; j++) {
        const ang = (j * TWO_PI) / HOSE_RADIAL;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const nx = fx * ca + ux * sa;
        const ny = fy * ca + uy * sa;
        const nz = fz * ca + uz * sa;
        const vOff = (i * HOSE_RADIAL + j) * 3;
        hosePositions[vOff] = cx + nx * radius;
        hosePositions[vOff + 1] = cy + ny * radius;
        hosePositions[vOff + 2] = cz + nz * radius;
        hoseNormals[vOff] = nx;
        hoseNormals[vOff + 1] = ny;
        hoseNormals[vOff + 2] = nz;
      }
    }
    hosePosAttr.needsUpdate = true;
    hoseNormAttr.needsUpdate = true;
  }

  function stepSecondary(dt: number, params: Pilot3DPoseParams, isReset: boolean): void {
    // Update exact chin port anchor in spinePivot local space from current headPivot quaternion
    tmpEuler.set(headPivot.rotation.x, headPivot.rotation.y, headPivot.rotation.z, 'YXZ');
    tmpQuatHead.setFromEuler(tmpEuler);
    tmpHoseEnd.set(CHIN_HOSE_PORT_X, CHIN_HOSE_PORT_Y, CHIN_HOSE_PORT_Z).applyQuaternion(tmpQuatHead);
    secondaryAnchors.o2HoseEnd.x = tmpHoseEnd.x;
    secondaryAnchors.o2HoseEnd.y = tmpHoseEnd.y + HEAD_PIVOT_Y;
    secondaryAnchors.o2HoseEnd.z = tmpHoseEnd.z;

    // Transform world gravity/wind/velocity/accel into spinePivot local space
    tmpEuler.set(pelvisPivot.rotation.x, pelvisPivot.rotation.y, pelvisPivot.rotation.z, 'YXZ');
    tmpQuatPelvis.setFromEuler(tmpEuler);
    tmpEuler.set(spinePivot.rotation.x, spinePivot.rotation.y, spinePivot.rotation.z, 'YXZ');
    tmpQuatSpine.setFromEuler(tmpEuler);
    tmpSpineWorldQuat.multiplyQuaternions(tmpQuatPelvis, tmpQuatSpine);
    tmpWorldSpineQuat.multiplyQuaternions(group.quaternion, tmpSpineWorldQuat);
    tmpWorldSpineInvQuat.copy(tmpWorldSpineQuat).invert();

    sWorldVec.set(0, 1, 0).applyQuaternion(tmpWorldSpineInvQuat);
    secUp.x = sWorldVec.x; secUp.y = sWorldVec.y; secUp.z = sWorldVec.z;
    sWorldVec.set(0, 0, -1).applyQuaternion(tmpWorldSpineInvQuat);
    secFwd.x = sWorldVec.x; secFwd.y = sWorldVec.y; secFwd.z = sWorldVec.z;
    sWorldVec.set(1, 0, 0).applyQuaternion(tmpWorldSpineInvQuat);
    secRight.x = sWorldVec.x; secRight.y = sWorldVec.y; secRight.z = sWorldVec.z;

    if (locState.hasWind) {
      sWorldVec.set(locState.wind.x, locState.wind.y, locState.wind.z).applyQuaternion(tmpWorldSpineInvQuat);
      secWind.x = sWorldVec.x; secWind.y = sWorldVec.y; secWind.z = sWorldVec.z;
    } else {
      const pull = clamp(finiteOr(params.windPull, 0), 0, 1);
      secWind.x = 0; secWind.y = 0; secWind.z = pull * 6.0;
    }

    if (locState.hasVelocity) {
      sWorldVec.set(locState.velocity.x, locState.velocity.y, locState.velocity.z).applyQuaternion(tmpWorldSpineInvQuat);
      secVel.x = sWorldVec.x; secVel.y = sWorldVec.y; secVel.z = sWorldVec.z;
    } else {
      secVel.x = 0; secVel.y = 0; secVel.z = 0;
    }

    if (locState.hasAcceleration) {
      sWorldVec.set(locState.acceleration.x, locState.acceleration.y, locState.acceleration.z).applyQuaternion(tmpWorldSpineInvQuat);
      secAccel.x = sWorldVec.x; secAccel.y = sWorldVec.y; secAccel.z = sWorldVec.z;
    } else {
      secAccel.x = 0; secAccel.y = 0; secAccel.z = 0;
    }

    secondaryInput.surfaceGravity = locState.surfaceGravity;
    secondaryInput.airDensity = locState.airDensity;
    secondaryInput.flowRatio = locState.flowRatio;
    secondaryInput.landingDropImpulse = Math.max(0, Math.abs(locState.landingImpulseVy));

    if (isReset) {
      resetPilotSecondaryState(secondaryState, secondaryAnchors, secRight, secUp, secFwd);
    } else {
      stepPilotSecondaryPhysics(secondaryState, secondaryInput, dt);
    }
    updateSecondaryChainMeshes();
  }

  function setTierAccent(hex: number): void {
    if (disposed || !Number.isFinite(hex)) return;
    const cleanHex = Math.trunc(hex) & 0xffffff;
    activeAccentHex = cleanHex;
    accentColor.setHex(cleanHex);
    accentStripeMat.color.setHex(cleanHex);
    accentStripeMat.emissive.setHex(cleanHex);
    visorMat.emissive.setHex(cleanHex);
    o2LedMat.color.setHex(cleanHex);
    o2LedMat.emissive.setHex(cleanHex);
    wristLedMat.color.setHex(cleanHex);
    wristLedMat.emissive.setHex(cleanHex);

    scarfWorkColor.copy(scarfBaseColor).lerp(accentColor, 0.35);
    fillVertexColorRange(scarfVertStart, scarfTriCount * 3, scarfWorkColor);
    secColAttr.needsUpdate = true;

    toolVisuals.setTierAccent(cleanHex);
  }

  function resetContactPinState(): void {
    if (disposed) return;
    resetIkContactPinState(pinFootL, ZERO_VEC3);
    resetIkContactPinState(pinFootR, ZERO_VEC3);
    resetIkContactPinState(pinHandL, ZERO_VEC3);
    resetIkContactPinState(pinHandR, ZERO_VEC3);
    pinFootL.initialized = false;
    pinFootR.initialized = false;
    pinHandL.initialized = false;
    pinHandR.initialized = false;
    pinAnchorYawL = 0;
    pinAnchorYawR = 0;
    turnLiftTimerL = 0;
    turnLiftTimerR = 0;
  }

  function setFirstPersonMode(enabled: boolean): void {
    if (disposed) return;
    firstPersonMode = Boolean(enabled);
    if (!firstPersonMode) {
      lastEyePitchRad = 0;
    }
    // Hide head/helmet/neck visuals, severed O2 hose, and secondary chains in 1P mode; keep shadow proxy casting!
    headVisualGroup.visible = !firstPersonMode;
    neckVisualGroup.visible = !firstPersonMode;
    hoseMesh.visible = !firstPersonMode;
    secondaryChainsMesh.visible = !firstPersonMode;
    chestGroup.visible = !(firstPersonMode && lastEyePitchRad < -FP_EYE_STEEP_DOWN_START_RAD);
    headShadowProxy.visible = true;
    headShadowProxy.castShadow = true;
    headPivot.position.y = HEAD_PIVOT_Y - (firstPersonMode ? currentComBobY : 0);
  }

  function setLocomotionContext(ctx: PilotLocomotionContext | null): void {
    if (disposed) return;
    if (!ctx) {
      resetLocomotionInternalState(locState);
      resetExpressiveMotionState(expressiveState);
      pinFootL.isPinned = false;
      pinFootR.isPinned = false;
      pinHandL.isPinned = false;
      pinHandR.isPinned = false;
      turnLiftTimerL = 0;
      turnLiftTimerR = 0;
      return;
    }
    locState.active = true;
    locState.surfaceGravity = clamp(finiteOr(ctx.surfaceGravity, DEFAULT_SURFACE_GRAVITY), 1, 30);
    locState.hasWind = copyFiniteVec3(locState.wind, ctx.wind);
    locState.hasVelocity = copyFiniteVec3(locState.velocity, ctx.velocity);
    locState.hasAcceleration = copyFiniteVec3(locState.acceleration, ctx.acceleration);
    locState.forwardSpeedMps = finiteOr(ctx.forwardSpeedMps, 0);
    locState.lateralSpeedMps = finiteOr(ctx.lateralSpeedMps, 0);
    locState.yawRad = finiteOr(ctx.yawRad, 0);
    locState.yawRateRadSec = finiteOr(ctx.yawRateRadSec, 0);
    locState.hasGrounded = ctx.grounded !== undefined;
    locState.grounded = ctx.grounded ?? true;
    locState.slopeDeg = clamp(finiteOr(ctx.slopeDeg, 0), 0, 85);
    locState.hasSlopeSideSign = ctx.slopeSideSign !== undefined && Number.isFinite(ctx.slopeSideSign);
    locState.slopeSideSign = locState.hasSlopeSideSign ? (ctx.slopeSideSign! < 0 ? -1 : 1) : 1;
    locState.slopeUpDirLocalX = finiteOr(ctx.slopeUpDirLocalX, 0);
    locState.slopeUpDirLocalZ = finiteOr(ctx.slopeUpDirLocalZ, 0);
    locState.dustIntensity = clamp(finiteOr(ctx.dustIntensity, 0), 0, 1);
    locState.ashIntensity = clamp(finiteOr(ctx.ashIntensity, 0), 0, 1);
    locState.tempC = finiteOr(ctx.tempC, 18);
    locState.airDensity = clamp(finiteOr(ctx.airDensity, 1.225), 0, 4);
    locState.flowRatio = clamp(finiteOr(ctx.flowRatio, 0), 0, 1);
    locState.landingImpulseVy = finiteOr(ctx.landingImpulseVy, 0);
    locState.quickTurnTriggered = Boolean(ctx.quickTurnTriggered);
    locState.hasPivotDir = ctx.pivotDirectionSign !== undefined && Number.isFinite(ctx.pivotDirectionSign);
    locState.pivotDirectionSign = ctx.pivotDirectionSign !== undefined && ctx.pivotDirectionSign < 0 ? -1 : 1;
    locState.hasPilotWorldPos = copyFiniteVec3(locState.pilotWorldPos, ctx.pilotWorldPos);
    locState.hasHeadLookTarget = copyFiniteVec3(locState.headLookTarget, ctx.headLookTarget);
    locState.headLookWeight = clamp(finiteOr(ctx.headLookWeight, 1), 0, 1);
    locState.hasFootContactL = copyFiniteVec3(locState.footContactL, ctx.footContactL);
    locState.hasFootContactR = copyFiniteVec3(locState.footContactR, ctx.footContactR);
    locState.footLockL = clamp(finiteOr(ctx.footLockL, 0), 0, 1);
    locState.footLockR = clamp(finiteOr(ctx.footLockR, 0), 0, 1);
    locState.hasFootNormalL = copyFiniteVec3(locState.footNormalL, ctx.footNormalL);
    locState.hasFootNormalR = copyFiniteVec3(locState.footNormalR, ctx.footNormalR);
    locState.hasHandTargetL = copyFiniteVec3(locState.handTargetL, ctx.handTargetL);
    locState.hasHandTargetR = copyFiniteVec3(locState.handTargetR, ctx.handTargetR);
    locState.handLockL = clamp(finiteOr(ctx.handLockL, 0), 0, 1);
    locState.handLockR = clamp(finiteOr(ctx.handLockR, 0), 0, 1);
    locState.hasActiveTool = ctx.activeTool !== undefined;
    locState.activeTool = ctx.activeTool ?? 'none';
    locState.scanPulse = clamp(finiteOr(ctx.scanPulse, 0), 0, 1);
    locState.grappleLatched = Boolean(ctx.grappleLatched);
    locState.repairProgress = clamp(finiteOr(ctx.repairProgress, 0), 0, 1);
    locState.hasToolAnchor = copyFiniteVec3(locState.toolAnchorWorldPos, ctx.toolAnchorWorldPos);
    locState.hasIkAimTarget = copyFiniteVec3(locState.ikAimTarget, ctx.ikAimTarget);
    locState.ikAimWeight = clamp(finiteOr(ctx.ikAimWeight, 0), 0, 1);
  }

  function getFirstPersonEyeWorldPos(out: THREE.Vector3, pitchRad: number): THREE.Vector3 {
    const safePitch = Number.isFinite(pitchRad)
      ? clamp(pitchRad, -Math.PI * 0.5, Math.PI * 0.5)
      : 0;
    lastEyePitchRad = safePitch;
    const down = safePitch < 0 ? Math.sin(-safePitch) : 0;
    const steepT =
      safePitch < -FP_EYE_STEEP_DOWN_START_RAD
        ? clamp(
            (-safePitch - FP_EYE_STEEP_DOWN_START_RAD) /
              (FP_EYE_STEEP_DOWN_END_RAD - FP_EYE_STEEP_DOWN_START_RAD),
            0,
            1
          )
        : 0;
    const steepSmooth = steepT * steepT * (3 - 2 * steepT);
    if (firstPersonMode) {
      // Hide non-shadow-casting chest plate/harness/O2 LEDs during steep lookdown so boots stay unobstructed
      chestGroup.visible = safePitch >= -FP_EYE_STEEP_DOWN_START_RAD;
    }
    headPivot.getWorldPosition(out);
    spinePivot.getWorldQuaternion(tmpEyeSpineQuat);
    tmpEyeOffset
      .set(
        FP_EYE_OFFSET_X,
        FP_EYE_OFFSET_Y - down * FP_EYE_DOWN_DROP_M,
        FP_EYE_OFFSET_Z -
          down * FP_EYE_DOWN_FORWARD_SHIFT_M -
          steepSmooth * FP_EYE_STEEP_DOWN_EXTRA_FWD_M
      )
      .applyQuaternion(tmpEyeSpineQuat);
    return out.add(tmpEyeOffset);
  }

  function getDrawableStats(): PilotDrawableStats {
    const allCounts = countSceneDrawables(group, false);
    const visCounts = countSceneDrawables(group, true);
    let shadowCasters = 0;
    let visibleShadowCasters = 0;
    const countCasters = (obj: THREE.Object3D, visiblePath: boolean): void => {
      const nextVis = visiblePath && obj.visible;
      const m = obj as THREE.Mesh;
      if (m.isMesh && m.castShadow) {
        shadowCasters++;
        if (nextVis) visibleShadowCasters++;
      }
      for (let i = 0; i < obj.children.length; i++) {
        countCasters(obj.children[i], nextVis);
      }
    };
    countCasters(group, true);
    return {
      totalDrawables: allCounts.meshes + allCounts.instancedMeshes,
      visibleDrawables: visCounts.meshes + visCounts.instancedMeshes,
      meshes: allCounts.meshes,
      instancedMeshes: allCounts.instancedMeshes,
      triangles: allCounts.triangles,
      shadowCasters,
      visibleShadowCasters,
    };
  }

  function update(
    pose: Pilot3DPoseKind,
    params: Pilot3DPoseParams,
    dt: number,
    simTime: number
  ): void {
    if (disposed) return;

    if (params.tierAccentHex !== undefined && params.tierAccentHex !== activeAccentHex) {
      setTierAccent(params.tierAccentHex);
    }

    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.25);
    const safeTime = Number.isFinite(simTime) ? simTime : 0;

    computeTargetPose(pose, params, safeTime);
    applyExpressiveOverlays(pose, safeDt, safeTime);

    const isWindsurfTackFlip =
      pose === 'windsurf_stance' &&
      hasFiniteBoomTargets(params) &&
      lastWindsurfSide !== 0 &&
      (params.sailSide < 0 ? -1 : 1) !== lastWindsurfSide;
    if (pose === 'windsurf_stance') {
      lastWindsurfSide = params.sailSide < 0 ? -1 : 1;
    } else {
      lastWindsurfSide = 0;
    }

    const wasFirst = firstUpdate;
    if (firstUpdate || safeDt <= 0 || isWindsurfTackFlip) {
      copyPoseState(currentPose, targetPose);
      currentComBobY = targetComBobY;
      if (firstUpdate) {
        resetContactPinState();
      }
      firstUpdate = false;
    } else {
      const alpha = 1 - Math.exp(-9.0 * safeDt);
      blendPoseState(currentPose, targetPose, alpha);
      currentComBobY = lerp(currentComBobY, targetComBobY, alpha);
    }

    // Contact-pinned feet/hands strictly overwrite AFTER global exp(-9*dt) blend!
    applyContactPinningAndSlope(pose, safeDt);
    applyPoseAndKinematics(pose, params, safeDt);
    stepSecondary(safeDt, params, wasFirst);

    // Subtle breathing chest expansion
    const breathHz = clamp(params.breathRateHz > 0 ? params.breathRateHz : 0.28, 0.12, 1.8);
    const breathNorm = 0.5 + 0.5 * Math.sin(safeTime * breathHz * TWO_PI);
    const chestScale = 1 + breathNorm * 0.022 + (params.agsmActive ? 0.026 : 0);
    chestGroup.scale.set(chestScale, 1 + breathNorm * 0.008, chestScale);

    // Chest O2-pressure & left wrist telemetry LEDs (strictly <= 0.85)
    const boost = clamp(finiteOr(params.boostLevel, 0), 0, 1);
    const ledPulse = 0.9 + 0.1 * Math.sin(safeTime * 4.2);
    if (params.agsmActive) {
      ledWorkColor.copy(accentColor).lerp(agsmGoldColor, 0.65);
    } else {
      ledWorkColor.copy(accentColor);
    }
    o2LedMat.emissive.copy(ledWorkColor);
    o2LedMat.color.copy(ledWorkColor);
    o2LedMat.emissiveIntensity = Math.min(MAX_EMISSIVE, (params.agsmActive ? 0.72 : 0.54 + boost * 0.18) * ledPulse);

    wristLedMat.emissive.copy(ledWorkColor);
    wristLedMat.color.copy(ledWorkColor);
    wristLedMat.emissiveIntensity = Math.min(
      MAX_EMISSIVE,
      (0.36 + boost * 0.24 + (params.agsmActive ? 0.16 : 0)) * (0.92 + 0.08 * Math.sin(safeTime * breathHz * TWO_PI))
    );

    accentStripeMat.emissiveIntensity = Math.min(
      MAX_EMISSIVE,
      0.24 + boost * 0.44 + (boost > 0.05 ? 0.04 * Math.sin(safeTime * 28.0) : 0)
    );

    // Update mounted Journeyman tools
    const effectiveTool: JourneymanToolKind = locState.hasActiveTool
      ? locState.activeTool
      : pose === 'scanning'
        ? 'scanner'
        : 'none';
    toolVisuals.update(
      effectiveTool,
      safeTime,
      locState.scanPulse,
      locState.grappleLatched,
      locState.repairProgress,
      locState.hasToolAnchor ? locState.toolAnchorWorldPos : null
    );
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    toolVisuals.dispose();
    const disposedGeos = new Set<THREE.BufferGeometry>();
    group.traverse((obj) => {
      const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
      if (geo && !disposedGeos.has(geo) && ownedGeometries.has(geo)) {
        disposedGeos.add(geo);
        geo.dispose();
      }
    });
    for (const geo of ownedGeometries) {
      if (!disposedGeos.has(geo)) {
        disposedGeos.add(geo);
        geo.dispose();
      }
    }
    ownedGeometries.clear();
    for (const mat of ownedMaterials) {
      mat.dispose();
    }
    ownedMaterials.clear();
  }

  // Initialize resting standing silhouette & secondary rest state immediately
  applyPoseAndKinematics('standing_idle', {
    leanX: 0,
    leanZ: 0,
    crouch: 0,
    armReach: 0,
    sailSide: 1,
    windPull: 0,
    walkPhase: 0,
    breathRateHz: 0.28,
    agsmActive: false,
    boostLevel: 0,
    airborne: false,
  }, 0);
  stepSecondary(
    0,
    {
      leanX: 0,
      leanZ: 0,
      crouch: 0,
      armReach: 0,
      sailSide: 1,
      windPull: 0,
      walkPhase: 0,
      breathRateHz: 0.28,
      agsmActive: false,
      boostLevel: 0,
      airborne: false,
    },
    true
  );

  return {
    group,
    headPivot,
    update,
    setTierAccent,
    setFirstPersonMode,
    setLocomotionContext,
    resetContactPinState,
    getFirstPersonEyeWorldPos,
    getDrawableStats,
    dispose,
  };
}
