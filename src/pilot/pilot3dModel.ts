import * as THREE from 'three';
import { suitPanel } from './suitPanel';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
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
  ANATOMICAL_ROM_RAD,
  clampAnkleAngles,
  clampWristAngles,
  computeForefootToeRoll,
  computeSlopePelvisAndAnkles,
  createClavicleShoulderResult,
  createContactPinState,
  createForefootToeRollResult,
  createHipDrivenLegFKResult,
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
  solveHipDrivenLegFK,
  solveLimitedTwoBoneIK,
  splitSpineCounterRotation,
  STANCE_PIN_LEFT_MIDLINE_X,
  STANCE_PIN_RIGHT_MIDLINE_X,
  stepContactPinning,
  type AnkleAngles,
  type ContactPinState,
  type HipAngles,
  type LimitedTwoBoneIKResult,
  type StancePinReanchorResult,
  type Vec3 as IkVec3,
  type WristAngles,
} from './pilotIkRig';
import {
  createPilotSecondaryState,
  DEFAULT_PILOT_ANCHORS,
  DEFAULT_PILOT_BACKPACK_AABB,
  DEFAULT_SURFACE_GRAVITY,
  pushPointOutOfAABB,
  resetPilotSecondaryState,
  stepPilotSecondaryPhysics,
  type BodyCapsule,
  type PilotSecondaryInput,
  type VerletChainState,
} from './secondaryPhysics';
import {
  ANTENNA_SEGMENTS,
  ANTENNA_SIDES,
  FOREARM_BOT_RADIUS_M,
  FOREARM_TOP_RADIUS_M,
  FOREARM_Z_SCALE,
  FP_CHEST_RECESS_END_RAD,
  FP_CHEST_RECESS_START_RAD,
  FP_EYE_DOWN_DROP_M,
  FP_EYE_DOWN_FORWARD_SHIFT_M,
  FP_EYE_OFFSET_X,
  FP_EYE_OFFSET_Y,
  FP_EYE_OFFSET_Z,
  FP_EYE_SLIDE_EXTRA_FWD_M,
  FP_EYE_STEEP_DOWN_END_RAD,
  FP_EYE_STEEP_DOWN_EXTRA_FWD_M,
  FP_EYE_STEEP_DOWN_START_RAD,
  SCARF_BASE_WIDTH_M,
  SCARF_SEGMENTS,
  SCARF_TIP_WIDTH_M,
  evalScarfTwistRad,
} from './pilotConstants';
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
  /** The magnetic soles stay on the board except during a deliberate aerial. */
  boardBound?: boolean;
  /** Vault collision surface relative to the interpolated runner origin, in metres. */
  vaultTop?: number;
  /** Zero while hanging, then the actual pull-up progress. Top is relative to the root. */
  mantlePhase?: number;
  mantleTop?: number;
  vaultPhase?: number;
  vaultStyle?: 'speed_vault' | 'kong_vault';
  /** Progress through a moving sail exchange. -1 and +1 are seated on a rail. */
  tackTrim?: number;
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
  /** Expanding 3D scanner wave radius (m) forwarded straight to toolVisuals.update (7th arg). */
  scannerPulseRadiusM?: number;
  /** Active 1P eye pitch (rad, negative = looking down) driving smooth chest recess over -22° -> -50°. */
  eyePitchRad?: number;
  grappleLatched?: boolean;
  repairProgress?: number;
  /** Strictly gates repair weld spark VFX; sparks fire only when repairActive === true. */
  repairActive?: boolean;
  toolAnchorWorldPos?: { x: number; y: number; z: number } | null;
  ikAimTarget?: { x: number; y: number; z: number } | null;
  ikAimWeight?: number;
  wallNormalX?: number;
  wallNormalZ?: number;
  wallDirX?: number;
  wallDirZ?: number;
  wallFaceX?: number;
  wallFaceZ?: number;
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
  /** Zero-GC world-space 1P cranial eye position anchored to headPivot in spinePivot orientation frame (pure). */
  getFirstPersonEyeWorldPos(out: THREE.Vector3, pitchRad: number): THREE.Vector3;
  getDrawableStats(): PilotDrawableStats;
  dispose(): void;
}

// First-person cranial eye & chest-recess constants are imported from ./pilotConstants.
const LUMBAR_TO_THORACIC_Y = 0.088;
const FOOT_BALL_FWD = PILOT_RIG_METRICS.footBallFwd;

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
const COL_RESCUE = 0xe3682a;
const COL_WEBBING = 0x786546;
const COL_SUIT = 0xb8b5a6;
const COL_SUIT_RIB = 0x282f30;
const COL_ARMOR = 0x253b3e;
const COL_LEATHER = 0x432f25;
const COL_BRASS = 0xc8ae78;
const COL_GLOVE = 0xa89e87;
const COL_GRIP_PAD = 0x252436;
const COL_HELMET = 0xe9dec3;

// Dynamic Verlet mesh topology constants (4 samples per rib + end ring = 0 aliasing)
const HOSE_RINGS = 65;
const HOSE_RADIAL = 8;
const HOSE_BASE_RADIUS = 0.0145;
const HOSE_RING_COUNT = 16;

const STRAP_SEGMENTS = 2; // 3 nodes each

const UNIT_X = new THREE.Vector3(1, 0, 0);
const UP_AXIS = new THREE.Vector3(0, 1, 0);
const ZERO_VEC3: IkVec3 = { x: 0, y: 0, z: 0 };
const TWO_PI = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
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
    if (cacheKey === PILOT_RIM_SHADER_KEY_SUIT) {
      // Filtered diagonal ripstop, locked to each limb's own coordinates.
      // The cloth and hard shell remain in the same static batch.
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTailor;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTailor = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTailor;')
        .replace('#include <roughnessmap_fragment>', /* glsl */ `#include <roughnessmap_fragment>
          vec2 stitch = vec2(vTailor.x + vTailor.z, vTailor.y) * 125.0;
          vec2 footprint = fwidth(stitch);
          vec2 line = 1.0 - smoothstep(vec2(0.035), vec2(0.09) + footprint, abs(fract(stitch) - 0.5));
          line *= 1.0 - smoothstep(vec2(0.14), vec2(0.48), footprint);
          float fabric = smoothstep(0.12, 0.28, diffuseColor.g) * (1.0 - smoothstep(0.5,0.63,diffuseColor.g));
          float thread = max(line.x, line.y) * fabric;
          diffuseColor.rgb *= 1.0 - 0.18 * thread;
          roughnessFactor = mix(roughnessFactor, 0.79 - 0.12 * thread, fabric);`)
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - 0.96 * fabric;');
    }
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
  minAO: number,
  recursive = false
): void {
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i] as THREE.Mesh;
    if (child.isMesh && child.geometry) {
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
    if (recursive && child.children.length > 0) {
      bakeCreviceOnSubtree(child, strength, baseWeight, minAO, true);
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
  fingerPipBone: THREE.Bone;
  indexFingerPivot: THREE.Group;
  indexPipBone: THREE.Bone;
  thumbPivot: THREE.Group;
}

interface LegRig {
  thighGroup: THREE.Group;
  kneeGroup: THREE.Group;
  shinGroup: THREE.Group;
  bootGroup: THREE.Group;
  toePivot: THREE.Bone;
}

// Project the boot's contact patch onto the up axis without updating matrices.
// The toe hinge only raises the tip relative to this conservative flat sole.
function soleDepth(boot: THREE.Group): number {
  const { x, y, z, w } = boot.quaternion;
  const side = 2 * (x * y + z * w);
  const up = 1 - 2 * (x * x + z * z);
  const back = 2 * (y * z - x * w);
  const end = back > 0 ? PILOT_RIG_METRICS.footToeFwd : -PILOT_RIG_METRICS.footHeelBack;
  return ANKLE_HEIGHT * up + Math.abs(side) * 0.06 + back * end - boot.position.y;
}

function liftLeg(leg: LegRig, lift: number): void {
  leg.thighGroup.position.y += lift;
  leg.kneeGroup.position.y += lift;
  leg.shinGroup.position.y += lift;
  leg.bootGroup.position.y += lift;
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
  scannerPulseRadiusM: number;
  eyePitchRad: number;
  grappleLatched: boolean;
  repairProgress: number;
  repairActive: boolean;
  hasToolAnchor: boolean;
  toolAnchorWorldPos: { x: number; y: number; z: number };
  hasIkAimTarget: boolean;
  ikAimTarget: { x: number; y: number; z: number };
  ikAimWeight: number;
  hasWallOrient: boolean;
  hasWallPlane: boolean;
  wallNormalX: number;
  wallNormalZ: number;
  wallDirX: number;
  wallDirZ: number;
  wallFaceX: number;
  wallFaceZ: number;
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
    scannerPulseRadiusM: 0,
    eyePitchRad: 0,
    grappleLatched: false,
    repairProgress: 0,
    repairActive: false,
    hasToolAnchor: false,
    toolAnchorWorldPos: { x: 0, y: 0, z: 0 },
    hasIkAimTarget: false,
    ikAimTarget: { x: 0, y: 0, z: 0 },
    ikAimWeight: 0,
    hasWallOrient: false,
    hasWallPlane: false,
    wallNormalX: 0,
    wallNormalZ: 0,
    wallDirX: 0,
    wallDirZ: 0,
    wallFaceX: 0,
    wallFaceZ: 0,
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
  dst.scannerPulseRadiusM = 0;
  dst.eyePitchRad = 0;
  dst.grappleLatched = false;
  dst.repairProgress = 0;
  dst.repairActive = false;
  dst.hasToolAnchor = false;
  dst.hasIkAimTarget = false;
  dst.ikAimWeight = 0;
  dst.hasWallOrient = false;
  dst.hasWallPlane = false;
  dst.wallNormalX = 0;
  dst.wallNormalZ = 0;
  dst.wallDirX = 0;
  dst.wallDirZ = 0;
  dst.wallFaceX = 0;
  dst.wallFaceZ = 0;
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
 * Combines two rigid rest-pose BufferGeometries (from `batchStaticSubtree`) into one non-indexed
 * 2-bone skinned BufferGeometry (`bone 0` for `geo0`, `bone 1` for `geo1`), preserving vertex
 * colors, normals, and UVs so articulated lumbar/thoracic spine and heel/toe boots cost 1 drawable.
 */
function mergeTwoBoneSkinnedGeometry(
  geo0: THREE.BufferGeometry,
  geo1: THREE.BufferGeometry
): THREE.BufferGeometry {
  const g0 = geo0.index ? geo0.toNonIndexed() : geo0;
  const g1 = geo1.index ? geo1.toNonIndexed() : geo1;
  const p0 = g0.getAttribute('position');
  const p1 = g1.getAttribute('position');
  const c0 = p0.count;
  const c1 = p1.count;
  const total = c0 + c1;

  const pos = new Float32Array(total * 3);
  const norm = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const col = new Float32Array(total * 3);
  const skinIdx = new Uint16Array(total * 4);
  const skinWt = new Float32Array(total * 4);

  const copyRange = (
    src: THREE.BufferGeometry,
    count: number,
    vertOffset: number,
    boneIdx: number
  ): void => {
    const sp = src.getAttribute('position');
    const sn = src.getAttribute('normal');
    const su = src.getAttribute('uv');
    const sc = src.getAttribute('color');
    for (let i = 0; i < count; i++) {
      const v3 = (vertOffset + i) * 3;
      const v2 = (vertOffset + i) * 2;
      const v4 = (vertOffset + i) * 4;
      pos[v3] = sp.getX(i);
      pos[v3 + 1] = sp.getY(i);
      pos[v3 + 2] = sp.getZ(i);
      if (sn) {
        norm[v3] = sn.getX(i);
        norm[v3 + 1] = sn.getY(i);
        norm[v3 + 2] = sn.getZ(i);
      } else {
        norm[v3 + 1] = 1;
      }
      if (su) {
        uv[v2] = su.getX(i);
        uv[v2 + 1] = su.getY(i);
      }
      if (sc) {
        col[v3] = sc.getX(i);
        col[v3 + 1] = sc.getY(i);
        col[v3 + 2] = sc.getZ(i);
      } else {
        col[v3] = 1;
        col[v3 + 1] = 1;
        col[v3 + 2] = 1;
      }
      skinIdx[v4] = boneIdx;
      skinWt[v4] = 1;
    }
  };

  copyRange(g0, c0, 0, 0);
  copyRange(g1, c1, c0, 1);

  if (g0 !== geo0) g0.dispose();
  if (g1 !== geo1) g1.dispose();

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
  merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIdx, 4));
  merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWt, 4));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Full articulated retro-1979 cosmic aerospace pilot model (~1.79 m tall)
 * integrating gravity-coupled gait biomechanics, contact-pinned limited 2-bone IK,
 * hip-driven FK swing legs, true 2-segment lumbar/thoracic spine, articulated MTP toe hinges,
 * damped Verlet secondary physics (antenna, scarf, harness straps, dual-pinned O2 hose)
 * with backpack AABB collision, expressive inertia/weather/gaze motion, Journeyman tool visuals,
 * 1P head hiding with shadow-casting helmet proxy, and batched crevice-AO static limbs.
 *
 * Strictly `<= 36` drawables (36 total), `8` shadow casters (`7` visible in 1P),
 * zero per-frame heap allocations in `update()`, and clean idempotent `dispose()`.
 */
export function createPilot3DModel(
  accentHex: number = CRAFT_SPECS.sol_drifter.accentColorHex
): Pilot3DModel {
  const tempGeos = new Set<THREE.BufferGeometry>();
  const ownedGeometries = new Set<THREE.BufferGeometry>();
  const ownedMaterials = new Set<THREE.Material>();
  const ownedSkeletons = new Set<THREE.Skeleton>();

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
  const scarfBaseColor = new THREE.Color(0xc85432);
  const scarfWorkColor = new THREE.Color();
  let activeAccentHex = accentHex;
  let disposed = false;
  let firstPersonMode = false;
  let current1PRecess = 0;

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

  const pelvisGeo = new THREE.CylinderGeometry(0.144, 0.12, 0.123, 16);
  pelvisGeo.scale(1.12, 1.0, 0.8);
  addColoredPart(pelvisPivot, pelvisGeo, COL_SUIT, 0, 0.015, 0, 0, 0, 0, 1, 1, 1, true);

  const hipBriefGeo = new THREE.SphereGeometry(0.157, 16, 10, 0, TWO_PI, Math.PI * 0.45, Math.PI * 0.55);
  hipBriefGeo.scale(1.1, 0.80, 0.85);
  addColoredPart(pelvisPivot, hipBriefGeo, COL_SUIT, 0, 0.025, 0, 0, 0, 0, 1, 1, 1, true);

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

  // ── 2-Segment Spine (lumbarPivot -> thoracicPivot -> spinePivot, shadow caster #2) ────
  const lumbarPivot = new THREE.Bone();
  lumbarPivot.name = 'pilot3d_lumbar';
  lumbarPivot.position.set(0, SPINE_OFFSET_Y, 0);
  pelvisPivot.add(lumbarPivot);

  const thoracicPivot = new THREE.Bone();
  thoracicPivot.name = 'pilot3d_thoracic';
  thoracicPivot.position.set(0, LUMBAR_TO_THORACIC_Y, 0);
  lumbarPivot.add(thoracicPivot);

  // Rest-aligned spinePivot frame under thoracicPivot preserves exact chest/head/pack/arm/hose offsets
  const spinePivot = new THREE.Group();
  spinePivot.name = 'pilot3d_spine';
  spinePivot.position.set(0, -LUMBAR_TO_THORACIC_Y, 0);
  thoracicPivot.add(spinePivot);

  // Staging groups in lumbar rest coordinates merged into 1 two-bone SkinnedMesh (0 extra drawables!)
  const lumbarStaticGroup = new THREE.Group();
  const thoracicStaticGroup = new THREE.Group();

  const waistBellowsGeo = new THREE.CylinderGeometry(0.148, 0.142, 0.12, 16);
  waistBellowsGeo.scale(1.06, 1.0, 0.78);
  addColoredPart(lumbarStaticGroup, waistBellowsGeo, COL_SUIT_RIB, 0, 0.048, 0, 0, 0, 0, 1, 1, 1, true);

  for (let i = 0; i < 3; i++) {
    const waistRingGeo = new THREE.TorusGeometry(0.146, 0.011, 8, 22);
    waistRingGeo.scale(1.08, 0.78, 1.0);
    waistRingGeo.rotateX(Math.PI * 0.5);
    addColoredPart(lumbarStaticGroup, waistRingGeo, COL_ARMOR, 0, 0.018 + i * 0.032, 0, 0, 0, 0, 1, 1, 1, true);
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
  addColoredPart(thoracicStaticGroup, torsoGeo, COL_SUIT, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);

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

  // ── Back Thruster / Parachute Pack (static armor skinned to thoracicPivot, shadow caster #2!) ─
  const packGroup = new THREE.Group();
  packGroup.name = 'pilot3d_backpack';
  packGroup.position.set(0, 0.258, 0.165);
  spinePivot.add(packGroup);

  const packStaticGroup = new THREE.Group();
  packStaticGroup.position.set(0, 0.258, 0.165);
  thoracicStaticGroup.add(packStaticGroup);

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
  addColoredPart(packStaticGroup, packGeo, COL_ARMOR, 0, 0, -0.02, 0, 0, 0, 1, 1, 1, true);

  const chuteGeo = new THREE.CylinderGeometry(0.056, 0.056, 0.22, 12);
  chuteGeo.rotateZ(Math.PI * 0.5);
  addColoredPart(packStaticGroup, chuteGeo, COL_LEATHER, 0, 0.158, 0.02, 0, 0, 0, 1, 1, 1, true);

  // Right shoulder/pack collar clasp seating DEFAULT_PILOT_ANCHORS.scarfTether ({0.183, 0.445, 0.155} in spinePivot)
  addColoredPart(packStaticGroup, new THREE.BoxGeometry(0.056, 0.020, 0.032), COL_LEATHER, 0.157, 0.177, -0.010, 0, 0, 0.16, 1, 1, 1, true);
  const claspPinGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.024, 10);
  claspPinGeo.rotateZ(Math.PI * 0.5);
  addColoredPart(packStaticGroup, claspPinGeo, COL_BRASS, 0.180, 0.187, -0.010, 0, 0, 0, 1, 1, 1, true);

  for (let side = -1; side <= 1; side += 2) {
    for (let k = 0; k < 4; k++) {
      addColoredPart(
        packStaticGroup,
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

    const podStatic = new THREE.Group();
    podStatic.position.set(side * 0.102, -0.15, 0.055);
    podStatic.rotation.x = 0.24;
    podStatic.rotation.z = side * 0.18;
    packStaticGroup.add(podStatic);

    addColoredPart(podStatic, new THREE.CylinderGeometry(0.034, 0.044, 0.095, 12), COL_SUIT_RIB, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);
    const thrusterTrimGeo = new THREE.TorusGeometry(0.042, 0.0055, 6, 14);
    thrusterTrimGeo.rotateX(Math.PI * 0.5);
    addColoredPart(podStatic, thrusterTrimGeo, COL_BRASS, 0, -0.045, 0, 0, 0, 0, 1, 1, 1, true);

    const podHolder = new THREE.Group();
    podHolder.position.set(side * 0.102, -0.15, 0.055);
    podHolder.rotation.x = 0.24;
    podHolder.rotation.z = side * 0.18;
    packGroup.add(podHolder);

    const glowGeo = trackTempGeo(new THREE.CircleGeometry(0.03, 12));
    glowGeo.rotateX(Math.PI * 0.5);
    const glow = new THREE.Mesh(glowGeo, accentStripeMat);
    glow.position.y = -0.048;
    podHolder.add(glow);
  }

  // Strain relief connects the animated whip to the top of the radio.
  addColoredPart(packStaticGroup, new THREE.CylinderGeometry(.012, .023, .087, 10),
    COL_SUIT_RIB, -.11, .192, .04, 0, 0, 0, 1, 1, 1, true);
  addColoredPart(packStaticGroup, new THREE.CylinderGeometry(.016, .017, .016, 10),
    COL_BRASS, -.11, .218, .04, 0, 0, 0, 1, 1, 1, true);

  // Recessed twin filters, enamel ribs and brass catches on the oxygen pack.
  // Use the existing thoracic batch so the shoulder straps move with the pack.
  for (const side of [-1, 1]) {
    const cx = side * 0.083;
    addColoredPart(packStaticGroup, new THREE.BoxGeometry(.012, .143, .012),
      COL_RESCUE, side * .135, -.037, .093, 0, 0, -side * .14, 1, 1, 1, true);
    addColoredPart(packStaticGroup, new THREE.BoxGeometry(.062, .012, .014),
      COL_HELMET, cx, -.133, .093, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(packStaticGroup, new THREE.BoxGeometry(.024, .016, .024),
      COL_BRASS, side * .027, -.132, .095, 0, 0, 0, 1, 1, 1, true);
    addColoredPart(packStaticGroup, new THREE.BoxGeometry(0.078, 0.136, 0.014),
      COL_SUIT_RIB, cx, -0.035, 0.098, 0, 0, 0, 1, 1, 1, true);
    for (let k = 0; k < 5; k++) {
      addColoredPart(packStaticGroup, new THREE.BoxGeometry(0.063, 0.009, 0.012),
        0x627774, cx, -0.068 + k * 0.019, 0.107, -0.22, 0, 0, 1, 1, 1, true);
    }
    addColoredPart(packStaticGroup, new THREE.BoxGeometry(0.035, 0.013, 0.01),
      COL_BRASS, cx, -0.092, 0.108, 0, 0, 0, 1, 1, 1, true);
  }

  // Dorsal pack accent stripe + chevrons (batched into 1 accentStripeMat mesh on spinePivot)
  const packAccentStripe = new THREE.Mesh(trackTempGeo(new THREE.BoxGeometry(0.026, 0.212, 0.016)), accentStripeMat);
  packAccentStripe.position.set(0, -0.005, 0.092);
  packGroup.add(packAccentStripe);
  for (let side = -1; side <= 1; side += 2) {
    const chev = new THREE.Mesh(trackTempGeo(new THREE.BoxGeometry(0.11, 0.018, 0.016)), accentStripeMat);
    chev.position.set(side * 0.049, 0.077, 0.092);
    chev.rotation.z = side * -0.45;
    packGroup.add(chev);
  }

  // ── Neck Seal Collar (hidden in 1P mode to prevent near-plane clipping) ─
  const neckVisualGroup = new THREE.Group();
  neckVisualGroup.name = 'pilot3d_neck_visual';
  spinePivot.add(neckVisualGroup);

  addColoredPart(neckVisualGroup, new THREE.CylinderGeometry(0.088, 0.106, 0.068, 18), COL_SUIT_RIB, 0, 0.452, -0.004);
  // Close the flexible pressure seal between collar and head pivot during
  // forward lean, including the yaw of the helmet over the fixed suit.
  addColoredPart(neckVisualGroup, new THREE.CylinderGeometry(.081, .09, .086, 16),
    COL_SUIT_RIB, 0, .495, -.006);
  for (const y of [.478, .494, .51]) {
    addColoredPart(neckVisualGroup, new THREE.CylinderGeometry(.091, .091, .007, 16),
      COL_ARMOR, 0, y, -.006);
  }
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

  const gasket = new THREE.SphereGeometry(.134, 28, 16, 1.5 * Math.PI - 1.23, 2.46, .61, 1.47);
  gasket.scale(.955, 1.03, 1.095);
  addColoredPart(headVisualGroup, gasket, COL_SUIT_RIB, 0, helmetCenterY, helmetCenterZ);

  // Dark tinted iridescent polycarbonate visor facing -Z
  const visorGeo = trackGeo(
    new THREE.SphereGeometry(0.1365, 28, 16, 1.5 * Math.PI - 1.15, 2.3, 0.68, 1.33)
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

  // Rear pressure seal and amber rescue strip, both hidden with the 1P head.
  for (const side of [-1, 1]) {
    addColoredPart(headVisualGroup, new THREE.BoxGeometry(0.075, 0.026, 0.012),
      COL_ARMOR, side * 0.046, helmetCenterY - 0.029, 0.124, 0.16, side * 0.37);
    addColoredPart(headVisualGroup, new THREE.BoxGeometry(0.049, 0.012, 0.006),
      0xe08233, side * 0.046, helmetCenterY - 0.029, 0.133, 0.16, side * 0.37);
  }

  // ── Shared Upgraded Beveled 1P Hand Palm Geometry ─────────────────────
  function makeBeveledPalmGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(-.034, -.036);
    shape.quadraticCurveTo(0, -.042, .033, -.036);
    shape.quadraticCurveTo(.039, -.011, .03, .023);
    shape.lineTo(.024, .044);
    shape.lineTo(-.024, .044);
    shape.lineTo(-.03, .023);
    shape.quadraticCurveTo(-.039, -.011, -.034, -.036);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 0.02,
      bevelEnabled: true,
      curveSegments: 5,
      bevelThickness: 0.0065,
      bevelSize: 0.0055,
      bevelSegments: 2,
    });
    g.translate(0, 0, -0.01);
    return g;
  }

  // Cross sections run from the proximal joint down the limb. Shape the
  // muscle, sleeve and folds in one continuous surface. Closed ends keep
  // the lining hidden at extreme knee and elbow angles.
  function pressureSuitLimb(
    length: number,
    profile: readonly [fraction: number, radius: number, depth: number, offsetZ: number][],
    segments = 12,
  ): THREE.BufferGeometry {
    const end = profile.length - 1;
    const geo = new THREE.CylinderGeometry(1, 1, 1, segments, end);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const [t, width, depth, z] = profile[Math.round((0.5 - pos.getY(i)) * end)];
      const u = pos.getX(i);
      const v = pos.getZ(i);
      const fold = 0.006 * Math.sin(Math.PI * t) * Math.sin(4 * v + 2.1 * u + 6.2 * t);
      pos.setXYZ(i, width * u, -length * t + fold, z + depth * v);
    }
    geo.computeVertexNormals();
    return geo;
  }

  function buildArm(side: -1 | 1): ArmRig {
    const upperGroup = new THREE.Group();
    upperGroup.name = side < 0 ? 'pilot3d_arm_upper_l' : 'pilot3d_arm_upper_r';
    spinePivot.add(upperGroup);

    addColoredPart(upperGroup, new THREE.SphereGeometry(0.069, 14, 9), COL_SUIT, 0, -0.007, 0, 0, 0, 0, 1.04, 1.07, 1.06);
    // Defensive closed shoulder sleeve cap + inner cuff seal (batched into upperGroup, 0 extra drawables)
    const shoulderCapGeo = new THREE.CylinderGeometry(0.041, 0.041, 0.012, 12, 1, false);
    addColoredPart(upperGroup, shoulderCapGeo, COL_SUIT_RIB, 0, -0.006, 0);
    const upperArmGeo = pressureSuitLimb(UPPER_ARM_LEN, [
      [0, .064, .072, 0], [.16, .068, .074, .002], [.28, .058, .065, 0],
      [.38, .058, .067, -.002], [.52, .061, .068, -.005], [.68, .056, .062, -.002],
      [.74, .052, .056, 0], [.8, .054, .058, .003], [.89, .048, .052, .004], [1, .041, .043, 0],
    ]);
    addColoredPart(upperGroup, upperArmGeo, COL_SUIT, 0, 0, 0);
    const upperDistalCapGeo = new THREE.CylinderGeometry(0.040, 0.040, 0.01, 12, 1, false);
    addColoredPart(upperGroup, upperDistalCapGeo, COL_SUIT_RIB, 0, -UPPER_ARM_LEN + 0.005, 0);
    const bicepSeamGeo = new THREE.TorusGeometry(0.06, 0.003, 5, 14);
    bicepSeamGeo.rotateX(Math.PI * 0.5);
    addColoredPart(upperGroup, bicepSeamGeo, COL_WEBBING, 0, -UPPER_ARM_LEN * 0.42, 0, 0, 0, 0, 1, 1, 1.15);
    // High-visibility rescue band with a sewn reflective welt and mission disc.
    addColoredPart(upperGroup, new THREE.CylinderGeometry(.067, .061, .038, 14),
      COL_RESCUE, 0, -.088, 0, 0, 0, 0, 1, 1, 1.13);
    addColoredPart(upperGroup, new THREE.CylinderGeometry(.064, .063, .006, 14),
      COL_HELMET, 0, -.101, 0, 0, 0, 0, 1, 1, 1.13);
    addColoredPart(upperGroup, new THREE.CylinderGeometry(.037, .034, .011, 14),
      COL_ARMOR, side * .069, -.026, .002, 0, 0, Math.PI / 2);
    addColoredPart(upperGroup, new THREE.CylinderGeometry(.024, .024, .013, 14),
      COL_BRASS, side * .07, -.026, .002, 0, 0, Math.PI / 2);
    addColoredPart(upperGroup, new THREE.BoxGeometry(.015, .008, .061),
      COL_ARMOR, side * .071, -.024, .002, -.44);
    // Low-profile contoured elbow armor shell lives on non-pronating upperGroup so forearm pronation never shears it
    const elbowPadGeo = new THREE.SphereGeometry(0.038, 10, 8);
    elbowPadGeo.scale(0.95, 1.10, 0.42);
    addColoredPart(upperGroup, elbowPadGeo, COL_ARMOR, 0, -UPPER_ARM_LEN + 0.004, 0.023);

    // Keep named elbowGroup for hierarchy compatibility; meshes folded into foreGroup (-2 drawables)
    const elbowGroup = new THREE.Group();
    elbowGroup.name = side < 0 ? 'pilot3d_elbow_l' : 'pilot3d_elbow_r';
    spinePivot.add(elbowGroup);

    const foreGroup = new THREE.Group();
    foreGroup.name = side < 0 ? 'pilot3d_arm_fore_l' : 'pilot3d_arm_fore_r';
    spinePivot.add(foreGroup);

    addColoredPart(foreGroup, new THREE.SphereGeometry(0.0405, 12, 10), COL_SUIT, 0, 0, 0);
    const foreArmGeo = new THREE.CylinderGeometry(
      FOREARM_TOP_RADIUS_M,
      FOREARM_BOT_RADIUS_M,
      FORE_ARM_LEN,
      12,
      4
    );
    const forePos = foreArmGeo.getAttribute('position');
    for (let i = 0; i < forePos.count; i++) {
      const y = forePos.getY(i);
      const t = clamp((FORE_ARM_LEN * 0.5 - y) / FORE_ARM_LEN, 0, 1);
      // Sleeve fullness above the cuff only. Preserve wrist to rope clearance.
      const gusset = 1 + 0.18 * Math.sin(Math.PI * Math.min(1, t * 1.5));
      forePos.setX(i, forePos.getX(i) * gusset);
      forePos.setZ(i, forePos.getZ(i) * (1.0 + (FOREARM_Z_SCALE - 1.0) * t) * gusset);
    }
    forePos.needsUpdate = true;
    foreArmGeo.computeVertexNormals();
    foreArmGeo.translate(0, -FORE_ARM_LEN * 0.5, 0);
    addColoredPart(foreGroup, foreArmGeo, COL_SUIT, 0, 0, 0);
    const cuffGeo = new THREE.CylinderGeometry(0.036, 0.032, 0.068, 12);
    cuffGeo.scale(0.95, 1.0, 0.72);
    addColoredPart(foreGroup, cuffGeo, COL_LEATHER, 0, -FORE_ARM_LEN + 0.034, 0);
    addColoredPart(foreGroup, new THREE.CylinderGeometry(.037, .036, .014, 12),
      COL_RESCUE, 0, -FORE_ARM_LEN + .079, 0, 0, 0, 0, .98, 1, .89);
    const wristPipeGeo = new THREE.TorusGeometry(0.036, 0.004, 6, 14);
    wristPipeGeo.rotateX(Math.PI * 0.5);
    wristPipeGeo.scale(0.95, 1.0, 0.72);
    addColoredPart(foreGroup, wristPipeGeo, COL_BRASS, 0, -FORE_ARM_LEN + 0.066, 0);

    addColoredPart(foreGroup, new THREE.CylinderGeometry(.034, .033, .011, 12),
      COL_SUIT_RIB, 0, -FORE_ARM_LEN + .013, 0, 0, 0, 0, .95, 1, .72);

    // Subtle 1979 LED wristwatch telemetry indicator on left cuff (1P & cockpit continuity!)
    if (side < 0) {
      addColoredPart(foreGroup, new THREE.BoxGeometry(0.034, 0.024, 0.008), COL_ARMOR, 0, -FORE_ARM_LEN + 0.044, 0.023);
      const wristLedGeo = trackGeo(new THREE.BoxGeometry(0.026, 0.012, 0.004));
      const wristLed = new THREE.Mesh(wristLedGeo, wristLedMat);
      wristLed.name = 'pilot3d_wrist_led_l';
      wristLed.position.set(0, -FORE_ARM_LEN + 0.044, 0.028);
      foreGroup.add(wristLed);
    }

    const handGroup = new THREE.Group();
    handGroup.name = side < 0 ? 'pilot3d_hand_l' : 'pilot3d_hand_r';
    spinePivot.add(handGroup);

    addColoredPart(handGroup, makeBeveledPalmGeometry(), COL_GLOVE, 0, -.044, 0);
    // Separate grip pads across the two palm creases and the thumb ball.
    // Their contact faces are 24 mm from the wrist pivot.
    addColoredPart(handGroup, suitPanel(.069, .022, .010, .006, .003), COL_GRIP_PAD,
      0, -.068, -.019, Math.PI, 0, -.06 * side);
    for (const s of [-1, 1]) {
      addColoredPart(handGroup, suitPanel(s > 0 ? .033 : .024, .035, .011, .01, .003),
        s > 0 ? COL_LEATHER : COL_GRIP_PAD, side * s * .016, -.035, -.0185, Math.PI, 0, side * s * .16);
    }
    for (let i = 0; i < 4; i++) {
      addColoredPart(handGroup, new THREE.BoxGeometry(.002, .012, .002), COL_SUIT_RIB,
        (i - 1.5) * .015, -.068, -.0237, 0, 0, -.26 * side);
    }
    // Reinforced fingers share a back plate with an orange pull tab.
    addColoredPart(handGroup, suitPanel(.070, .041, .008, .012, .0035),
      COL_WEBBING, 0, -.047, .017);
    addColoredPart(handGroup, suitPanel(.069, .015, .010, .004, .003),
      COL_LEATHER, 0, -.017, .017);
    addColoredPart(handGroup, suitPanel(.019, .016, .005, .003, .0015),
      COL_RESCUE, -.019 * side, -.017, .022);
    addColoredPart(handGroup, suitPanel(.071, .024, .011, .009, .003),
      COL_ARMOR, 0, -.067, .018);
    for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * .016;
      addColoredPart(handGroup, suitPanel(.0125, .012, .005, .003, .0018),
        COL_SUIT_RIB, x, -.068, .0245);
      addColoredPart(handGroup, new THREE.BoxGeometry(.003, .018, .002),
        COL_GLOVE, x, -.043, .021, 0, 0, x * 5);
    }

    // Articulated 2-bone skinned PIP finger cluster (middle/ring/pinky) + independent index finger pivot
    const fingerBlockPivot = new THREE.Group();
    fingerBlockPivot.name = side < 0 ? 'pilot3d_fingers_l' : 'pilot3d_fingers_r';
    fingerBlockPivot.position.set(0, -0.084, 0);
    handGroup.add(fingerBlockPivot);

    const fXOffsets = [-0.025, -0.0085, 0.0085, 0.023];
    const fScaleY = [0.95, 1.06, 0.98, 0.78];
    const xMirror = side < 0 ? 1 : -1;

    const indexFingerPivot = new THREE.Group();
    indexFingerPivot.name = side < 0 ? 'pilot3d_index_l' : 'pilot3d_index_r';
    indexFingerPivot.position.set(fXOffsets[0] * xMirror, -0.084, 0);
    handGroup.add(indexFingerPivot);

    const buildSkinnedFingerPivot = (
      pivot: THREE.Group,
      meshName: string,
      indices: readonly number[]
    ): THREE.Bone => {
      const tmpProx = new THREE.Group();
      const tmpDist = new THREE.Group();
      for (let idx = 0; idx < indices.length; idx++) {
        const i = indices[idx];
        const sy = fScaleY[i];
        const fx = i === 0 ? 0 : fXOffsets[i] * xMirror;
        addColoredPart(
          tmpProx,
          new THREE.CapsuleGeometry(0.0098, 0.03, 3, 6),
          COL_GLOVE,
          fx,
          -0.02 * sy,
          -0.004,
          0.08,
          0,
          0,
          0.92,
          sy,
          0.56
        );
        addColoredPart(
          tmpProx,
          suitPanel(.013, .013, .006, .0035, .002),
          COL_LEATHER,
          fx,
          -.014 * sy,
          .0015
        );
        addColoredPart(
          tmpDist,
          new THREE.CapsuleGeometry(0.0088, 0.024, 3, 6),
          COL_GLOVE,
          fx,
          -0.048 * sy,
          -0.008 * sy,
          0.34,
          0,
          0,
          0.92,
          sy,
          0.56
        );
      }
      const tmpProxOwned = new Set<THREE.BufferGeometry>();
      const tmpDistOwned = new Set<THREE.BufferGeometry>();
      batchStaticSubtree(tmpProx, {
        preserveVertexColors: true,
        disposableGeometries: tmpProxOwned,
        sharedCacheGeometries: tempGeos,
      });
      batchStaticSubtree(tmpDist, {
        preserveVertexColors: true,
        disposableGeometries: tmpDistOwned,
        sharedCacheGeometries: tempGeos,
      });
      const extractBakedGeo = (root: THREE.Group, owned: Set<THREE.BufferGeometry>): THREE.BufferGeometry => {
        let out: THREE.BufferGeometry | null = null;
        root.updateMatrixWorld(true);
        const ident = new THREE.Matrix4();
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !m.geometry) return;
          if (m.matrixWorld.equals(ident)) {
            out = m.geometry;
          } else {
            const g = m.geometry.clone();
            g.applyMatrix4(m.matrixWorld);
            owned.add(g);
            out = g;
          }
        });
        return out!;
      };
      const proxGeo = extractBakedGeo(tmpProx, tmpProxOwned);
      const distGeo = extractBakedGeo(tmpDist, tmpDistOwned);
      const skinnedGeo = trackGeo(mergeTwoBoneSkinnedGeometry(proxGeo, distGeo));
      for (const g of tmpProxOwned) g.dispose();
      for (const g of tmpDistOwned) g.dispose();

      const proxBone = new THREE.Bone();
      const pipBone = new THREE.Bone();
      pipBone.position.set(0, -0.035, -0.006);
      proxBone.add(pipBone);
      pivot.add(proxBone);

      const invBindPip = new THREE.Matrix4().makeTranslation(0, 0.035, 0.006);
      const skeleton = new THREE.Skeleton([proxBone, pipBone], [new THREE.Matrix4(), invBindPip]);
      ownedSkeletons.add(skeleton);

      const skinnedMesh = new THREE.SkinnedMesh(skinnedGeo, bodyBatchMat);
      skinnedMesh.name = meshName;
      skinnedMesh.castShadow = false;
      skinnedMesh.receiveShadow = true;
      skinnedMesh.frustumCulled = false;
      skinnedMesh.bind(skeleton, new THREE.Matrix4());
      proxBone.add(skinnedMesh);
      return pipBone;
    };

    const indexPipBone = buildSkinnedFingerPivot(
      indexFingerPivot,
      side < 0 ? 'pilot3d_index_mesh_l' : 'pilot3d_index_mesh_r',
      [0]
    );
    const fingerPipBone = buildSkinnedFingerPivot(
      fingerBlockPivot,
      side < 0 ? 'pilot3d_fingers_mesh_l' : 'pilot3d_fingers_mesh_r',
      [1, 2, 3]
    );

    // Opposable 2-segment articulated thumb
    const thumbPivot = new THREE.Group();
    thumbPivot.name = side < 0 ? 'pilot3d_thumb_l' : 'pilot3d_thumb_r';
    thumbPivot.position.set(side * 0.042, -0.042, -0.008);
    thumbPivot.rotation.z = side * 0.58;
    thumbPivot.rotation.x = -0.3;
    handGroup.add(thumbPivot);
    addColoredPart(thumbPivot, new THREE.SphereGeometry(.016, 8, 5), COL_GLOVE, -.008 * side, 0, .002);
    addColoredPart(thumbPivot, new THREE.CapsuleGeometry(0.0122, 0.026, 4, 6), COL_GLOVE, 0, -0.016, 0);
    addColoredPart(thumbPivot, new THREE.CapsuleGeometry(0.0102, 0.02, 4, 6), COL_GLOVE, 0, -0.04, -0.006, 0.28);

    return {
      upperGroup,
      elbowGroup,
      foreGroup,
      handGroup,
      fingerBlockPivot,
      fingerPipBone,
      indexFingerPivot,
      indexPipBone,
      thumbPivot,
    };
  }

  // Sections along the boot last. Heights are measured from the floor and
  // both sides of the metatarsal hinge share the same section. Power curves
  // give the sole its flat contact patch and the upper its rounded shoulders.
  function bootPanel(
    group: THREE.Group, color: number, exponent: number,
    profile: readonly [z: number, halfWidth: number, bottom: number, top: number][],
  ): void {
    const steps = profile.length - 1;
    const geo = new THREE.CylinderGeometry(1, 1, 1, 12, steps);
    const p = geo.getAttribute('position');
    const shape = (n: number) => Math.sign(n) * Math.abs(n) ** exponent;
    for (let i = 0; i < p.count; i++) {
      const [z, width, low, high] = profile[Math.round((.5 - p.getY(i)) * steps)];
      const height = (low + high - (high - low) * shape(p.getZ(i))) * .5;
      p.setXYZ(i, width * shape(p.getX(i)), height - ANKLE_HEIGHT, z);
    }
    geo.computeVertexNormals();
    addColoredPart(group, geo, color, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);
  }

  function buildLeg(side: -1 | 1): LegRig {
    const thighGroup = new THREE.Group();
    thighGroup.name = side < 0 ? 'pilot3d_thigh_l' : 'pilot3d_thigh_r';
    group.add(thighGroup);

    const thighGeo = pressureSuitLimb(THIGH_LEN, [
      [0, .083, .103, .009], [.11, .094, .114, .008], [.22, .097, .112, .005],
      [.33, .09, .102, 0], [.38, .085, .098, -.002], [.43, .089, .1, -.005],
      [.58, .087, .097, -.009], [.73, .076, .086, -.008], [.78, .074, .081, -.006],
      [.84, .076, .084, -.005], [.9, .069, .072, -.004], [1, .061, .063, 0],
    ], 14);
    addColoredPart(thighGroup, thighGeo, COL_SUIT, 0, 0, 0, 0, 0, 0, 1, 1, 1, true);
    // Padded outseam cargo sleeve, flap, vertical clasp and webbing.
    const pocketSide = side * .088;
    const pocketY = -THIGH_LEN * .485;
    addColoredPart(thighGroup, new RoundedBoxGeometry(.049, .151, .114, 1, .014),
      COL_WEBBING, pocketSide, pocketY, .004, -.08, 0, -side * .08, 1, 1, 1, true);
    addColoredPart(thighGroup, new RoundedBoxGeometry(.022, .052, .115, 1, .008),
      COL_LEATHER, side * .109, pocketY + .048, .006, -.08, 0, -side * .08, 1, 1, 1, true);
    addColoredPart(thighGroup, new THREE.BoxGeometry(.012, .083, .019),
      COL_RESCUE, side * .116, pocketY + .017, .006, -.08, 0, -side * .08, 1, 1, 1, true);
    addColoredPart(thighGroup, new THREE.BoxGeometry(.015, .021, .024),
      COL_BRASS, side * .116, pocketY + .002, .006, -.08, 0, -side * .08, 1, 1, 1, true);
    const thighStrapGeo = new THREE.CylinderGeometry(.094, .091, .032, 16);
    addColoredPart(thighGroup, thighStrapGeo, COL_LEATHER, 0, -THIGH_LEN * .36, 0,
      -.08, 0, 0, 1, 1, 1.15, true);

    // Keep named kneeGroup for hierarchy compatibility; knee ball + pad folded into shinGroup (-2 drawables)
    const kneeGroup = new THREE.Group();
    kneeGroup.name = side < 0 ? 'pilot3d_knee_l' : 'pilot3d_knee_r';
    group.add(kneeGroup);

    const shinGroup = new THREE.Group();
    shinGroup.name = side < 0 ? 'pilot3d_shin_l' : 'pilot3d_shin_r';
    group.add(shinGroup);

    addColoredPart(shinGroup, new THREE.SphereGeometry(0.067, 12, 10), COL_SUIT_RIB, 0, 0, 0);
    addColoredPart(shinGroup, new RoundedBoxGeometry(.119, .123, .052, 1, .024),
      COL_ARMOR, 0, -.003, -.056, -.08);
    addColoredPart(shinGroup, new RoundedBoxGeometry(.079, .068, .022, 1, .01),
      COL_SUIT_RIB, 0, -.011, -.079, -.08);
    const shinGeo = pressureSuitLimb(SHIN_LEN, [
      [0, .06, .061, 0], [.09, .065, .068, .004], [.17, .063, .07, .009],
      [.29, .071, .078, .016], [.42, .072, .079, .017], [.54, .067, .071, .014],
      [.7, .056, .061, .011], [.74, .057, .063, .009], [.8, .05, .056, .007],
      [.86, .053, .057, .004], [1, .046, .046, 0],
    ], 14);
    addColoredPart(shinGroup, shinGeo, COL_SUIT, 0, 0, 0);
    addColoredPart(shinGroup, new RoundedBoxGeometry(.084, .202, .035, 1, .016),
      COL_ARMOR, 0, -SHIN_LEN * .435, -.052, -.05);
    addColoredPart(shinGroup, new THREE.CylinderGeometry(.065, .06, .039, 14),
      COL_RESCUE, 0, -SHIN_LEN * .67, .01, 0, 0, 0, 1, 1, 1.08);
    addColoredPart(shinGroup, new THREE.CylinderGeometry(.059, .058, .012, 14),
      COL_SUIT_RIB, 0, -SHIN_LEN * .757, .009, 0, 0, 0, 1, 1, 1.12);
    addColoredPart(shinGroup, new THREE.CylinderGeometry(.067, .068, .021, 14),
      COL_SUIT_RIB, 0, -.018, 0, 0, 0, 0, 1, 1, 1.1);
    const ankleRingGeo = new THREE.TorusGeometry(0.05, 0.0095, 6, 14);
    ankleRingGeo.rotateX(Math.PI * 0.5);
    addColoredPart(shinGroup, ankleRingGeo, COL_SUIT_RIB, 0, -SHIN_LEN + 0.036, 0);

    // Flight boot with articulated forefoot and a flexible arch.
    // (sole strictly at y = -ANKLE_HEIGHT, 1 SkinnedMesh drawable, shadow casters #6/#7)
    const bootGroup = new THREE.Group();
    bootGroup.name = side < 0 ? 'pilot3d_boot_l' : 'pilot3d_boot_r';
    group.add(bootGroup);

    const bootBone = new THREE.Bone();
    bootBone.name = side < 0 ? 'pilot3d_boot_bone_l' : 'pilot3d_boot_bone_r';
    bootGroup.add(bootBone);

    const toePivot = new THREE.Bone();
    toePivot.name = side < 0 ? 'pilot3d_toe_l' : 'pilot3d_toe_r';
    toePivot.position.set(0, -ANKLE_HEIGHT, -FOOT_BALL_FWD);
    bootBone.add(toePivot);

    const rearStatic = new THREE.Group();
    const toeStatic = new THREE.Group();
    const ball = -FOOT_BALL_FWD;
    const upper: [number, number, number, number] = [ball, .055, .019, .08];
    const sole: [number, number, number, number] = [ball, .06, 0, .027];
    bootPanel(rearStatic, COL_ARMOR, .78, [
      [.085, .027, .026, .086], [.073, .046, .021, .104], [.046, .051, .019, .128],
      [.012, .051, .024, .128], [-.026, .048, .028, .123], [-.055, .049, .024, .109],
      [-.087, .054, .02, .088], upper,
    ]);
    bootPanel(toeStatic, COL_ARMOR, .78, [
      upper, [-.139, .053, .02, .076], [-.155, .044, .02, .068], [-.165, .024, .024, .054],
    ]);
    bootPanel(rearStatic, COL_GRIP_PAD, .44, [
      [.089, .031, .006, .03], [.077, .051, 0, .03], [.038, .056, 0, .031],
      [.016, .054, 0, .032], [.008, .052, .009, .034], [-.032, .052, .013, .035],
      [-.066, .056, .004, .029], [-.078, .058, 0, .028], sole,
    ]);
    bootPanel(toeStatic, COL_GRIP_PAD, .44, [
      sole, [-.146, .055, 0, .028], [-.158, .047, 0, .03], [-.169, .024, .009, .04],
    ]);
    // Instep straps wrap the upper. The bright rand and heel pull distinguish
    // left/right foot contact at a distance in chase view.
    bootPanel(rearStatic, COL_WEBBING, .78, [
      [-.052, .052, .041, .118], [-.066, .054, .035, .108],
    ]);
    bootPanel(rearStatic, COL_LEATHER, .78, [
      [-.078, .057, .032, .102], [-.092, .058, .03, .094],
    ]);
    bootPanel(rearStatic, accentHex, .48, [
      [.087, .032, .028, .037], [.074, .05, .028, .037], [.04, .054, .029, .039],
      [-.016, .052, .032, .042], [-.038, .049, .035, .04],
    ]);
    addColoredPart(rearStatic, new THREE.CylinderGeometry(.055, .061, .082, 14),
      COL_LEATHER, 0, .016, .004, 0, 0, 0, 1, 1, 1.07, true);
    addColoredPart(rearStatic, new THREE.CylinderGeometry(.059, .059, .012, 14),
      COL_BRASS, 0, .052, .004, 0, 0, 0, 1, 1, 1.07, true);
    addColoredPart(rearStatic, new THREE.BoxGeometry(.028, .077, .012), COL_RESCUE,
      0, -.004, .077, -.34, 0, 0, 1, 1, 1, true);

    const tmpRearOwned = new Set<THREE.BufferGeometry>();
    const tmpToeOwned = new Set<THREE.BufferGeometry>();
    batchStaticSubtree(rearStatic, {
      preserveVertexColors: true,
      disposableGeometries: tmpRearOwned,
      sharedCacheGeometries: tempGeos,
    });
    batchStaticSubtree(toeStatic, {
      preserveVertexColors: true,
      disposableGeometries: tmpToeOwned,
      sharedCacheGeometries: tempGeos,
    });
    let rearGeo: THREE.BufferGeometry | null = null;
    let toeGeo: THREE.BufferGeometry | null = null;
    rearStatic.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) rearGeo = m.geometry;
    });
    toeStatic.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) toeGeo = m.geometry;
    });
    const bootSkinnedGeo = trackGeo(mergeTwoBoneSkinnedGeometry(rearGeo!, toeGeo!));
    for (const g of tmpRearOwned) g.dispose();
    for (const g of tmpToeOwned) g.dispose();
    const invBindToe = new THREE.Matrix4().makeTranslation(0, ANKLE_HEIGHT, FOOT_BALL_FWD);
    const bootSkeleton = new THREE.Skeleton([bootBone, toePivot], [new THREE.Matrix4(), invBindToe]);
    ownedSkeletons.add(bootSkeleton);
    const bootMesh = new THREE.SkinnedMesh(bootSkinnedGeo, bodyBatchMat);
    bootMesh.name = side < 0 ? 'pilot3d_boot_mesh_l' : 'pilot3d_boot_mesh_r';
    bootMesh.castShadow = true;
    bootMesh.receiveShadow = true;
    bootMesh.frustumCulled = false;
    bootMesh.bind(bootSkeleton, new THREE.Matrix4());
    bootBone.add(bootMesh);

    return { thighGroup, kneeGroup, shinGroup, bootGroup, toePivot };
  }

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);
  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);

  // Build 2-bone skinned spine (lumbar bellows = bone 0, thoracic torso + backpack = bone 1)
  const tmpLumbarOwned = new Set<THREE.BufferGeometry>();
  const tmpThoracicOwned = new Set<THREE.BufferGeometry>();
  batchStaticSubtree(lumbarStaticGroup, {
    preserveVertexColors: true,
    disposableGeometries: tmpLumbarOwned,
    sharedCacheGeometries: tempGeos,
  });
  batchStaticSubtree(thoracicStaticGroup, {
    preserveVertexColors: true,
    disposableGeometries: tmpThoracicOwned,
    sharedCacheGeometries: tempGeos,
  });
  let lumbarGeo: THREE.BufferGeometry | null = null;
  let thoracicGeo: THREE.BufferGeometry | null = null;
  lumbarStaticGroup.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry) lumbarGeo = m.geometry;
  });
  thoracicStaticGroup.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry) thoracicGeo = m.geometry;
  });
  const spineSkinnedGeo = trackGeo(mergeTwoBoneSkinnedGeometry(lumbarGeo!, thoracicGeo!));
  for (const g of tmpLumbarOwned) g.dispose();
  for (const g of tmpThoracicOwned) g.dispose();
  const invBindThoracic = new THREE.Matrix4().makeTranslation(0, -LUMBAR_TO_THORACIC_Y, 0);
  const spineSkeleton = new THREE.Skeleton([lumbarPivot, thoracicPivot], [new THREE.Matrix4(), invBindThoracic]);
  ownedSkeletons.add(spineSkeleton);
  const spineSkinnedMesh = new THREE.SkinnedMesh(spineSkinnedGeo, bodyBatchMat);
  spineSkinnedMesh.name = 'pilot3d_spine_mesh';
  spineSkinnedMesh.castShadow = true;
  spineSkinnedMesh.receiveShadow = true;
  spineSkinnedMesh.frustumCulled = false;
  spineSkinnedMesh.bind(spineSkeleton, new THREE.Matrix4());
  lumbarPivot.add(spineSkinnedMesh);

  // Batch rigid static subtrees preserving vertex colors, then bake geometric crevice AO!
  const batchOpts = (protectedObjects?: ReadonlySet<THREE.Object3D>) => ({
    protectedObjects,
    preserveVertexColors: true,
    disposableGeometries: ownedGeometries,
    sharedCacheGeometries: tempGeos,
  });

  batchStaticSubtree(pelvisPivot, batchOpts(new Set([lumbarPivot, spinePivot])));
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
  // Bake AO on the 2-bone skinned spine (rest pose matches neutral coordinates) and spinePivot emissives
  bakeCreviceOnSubtree(lumbarPivot, 0.45, 0.14, 0.46);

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
    batchStaticSubtree(a.thumbPivot, batchOpts());
  }

  const legRigs = [leftLeg, rightLeg];
  for (let i = 0; i < legRigs.length; i++) {
    const l = legRigs[i];
    batchStaticSubtree(l.thighGroup, batchOpts());
    bakeCreviceOnSubtree(l.thighGroup, 0.4, 0.12, 0.48);
    batchStaticSubtree(l.shinGroup, batchOpts());
    bakeCreviceOnSubtree(l.shinGroup, 0.4, 0.12, 0.48);
    bakeCreviceOnSubtree(l.bootGroup, 0.46, 0.24, 0.44, true);
  }

  // One shadow-only mesh follows the helmet, calves and arms. The main
  // boot and thigh casts used to leave a 31 cm hole at each shin. Rigid
  // weights let the shadow use the same live IK frames in both views.
  const shadowParts: THREE.BufferGeometry[] = [];
  const shadowBones: THREE.Bone[] = [];
  function addCast(joint: THREE.Object3D, shape: THREE.BufferGeometry) {
    const bone = new THREE.Bone();
    joint.add(bone);
    const n = shape.getAttribute('position').count;
    const indices = new Uint16Array(n * 4);
    const weights = new Float32Array(n * 4);
    for (let v = 0; v < n * 4; v += 4) {
      indices[v] = shadowBones.length;
      weights[v] = 1;
    }
    shape.setAttribute('skinIndex', new THREE.BufferAttribute(indices, 4));
    shape.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
    shadowParts.push(shape);
    shadowBones.push(bone);
  }
  function segmentCast(joint: THREE.Object3D, len: number, near: number, far: number) {
    addCast(joint, new THREE.CylinderGeometry(near, far, len + .036, 8).translate(0, -len / 2, 0));
  }
  addCast(headPivot, new THREE.SphereGeometry(.132, 16, 12)
    .scale(.96, 1.04, 1.1).translate(0, helmetCenterY, helmetCenterZ));
  for (const l of legRigs) segmentCast(l.shinGroup, SHIN_LEN, .073, .055);
  for (const a of [leftArm, rightArm]) {
    segmentCast(a.upperGroup, UPPER_ARM_LEN, .069, .051);
    segmentCast(a.foreGroup, FORE_ARM_LEN, .056, .045);
    segmentCast(a.handGroup, .115, .044, .034);
  }
  const castSkin = new THREE.Skeleton(shadowBones, shadowBones.map(() => new THREE.Matrix4()));
  ownedSkeletons.add(castSkin);
  const headShadowProxy = new THREE.SkinnedMesh(trackGeo(mergeGeometries(shadowParts)), headShadowProxyMat);
  for (const geo of shadowParts) geo.dispose();
  headShadowProxy.name = 'pilot3d_head_shadow_proxy';
  headShadowProxy.castShadow = true;
  headShadowProxy.frustumCulled = false;
  headShadowProxy.userData.isShadowProxy = true;
  headShadowProxy.bind(castSkin, new THREE.Matrix4());
  headPivot.add(headShadowProxy);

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
  scarfWorkColor.copy(scarfBaseColor).lerp(accentColor, 0.08);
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
  const fkLegL = createHipDrivenLegFKResult();
  const fkLegR = createHipDrivenLegFKResult();
  const sHipAnglesL: HipAngles = { flexionRad: 0, abductionRad: 0, axialRotRad: 0 };
  const sHipAnglesR: HipAngles = { flexionRad: 0, abductionRad: 0, axialRotRad: 0 };
  const sHipPosIk: IkVec3 = { x: 0, y: 0, z: 0 };
  const sAnkleAnglesL: AnkleAngles = { pitchRad: 0, rollRad: 0, yawRad: 0 };
  const sAnkleAnglesR: AnkleAngles = { pitchRad: 0, rollRad: 0, yawRad: 0 };
  const sWristAnglesL: WristAngles = { flexionRad: 0, deviationRad: 0, twistRad: 0 };
  const sWristAnglesR: WristAngles = { flexionRad: 0, deviationRad: 0, twistRad: 0 };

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
    backpackBox: DEFAULT_PILOT_BACKPACK_AABB,
    frameMode: 'local',
  };

  // Pre-allocated animation & scratch math
  const currentPose = createPoseState();
  const targetPose = createPoseState();
  let firstUpdate = true;

  const tmpQuatPelvis = new THREE.Quaternion();
  const tmpQuatLumbar = new THREE.Quaternion();
  const tmpQuatThoracic = new THREE.Quaternion();
  const tmpQuatSpine = new THREE.Quaternion();
  const tmpQuatHead = new THREE.Quaternion();
  const tmpQuatForeInv = new THREE.Quaternion();
  const tmpQuatWristRel = new THREE.Quaternion();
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
  const tmpThoracicOffset = new THREE.Vector3();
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
  const tmpWallBasisX = new THREE.Vector3();
  const tmpWallBasisY = new THREE.Vector3();
  const tmpWallBasisZ = new THREE.Vector3();
  const tmpQuatWorldHand = new THREE.Quaternion();
  const tmpQuatWallGoal = new THREE.Quaternion();
  const tmpSpineWorldPos = new THREE.Vector3();
  const tmpWallSh = new THREE.Vector3();
  const tmpWallEl = new THREE.Vector3();
  const tmpWallHa = new THREE.Vector3();
  const tmpWallU1 = new THREE.Vector3();
  const tmpWallU2 = new THREE.Vector3();
  const tmpWallBackDir = new THREE.Vector3();
  const tmpWallElLocal = new THREE.Vector3();
  const tmpWallHaLocal = new THREE.Vector3();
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
  let toeRollActiveL = false;
  let toeRollActiveR = false;
  let toeRollWeightL = 0;
  let toeRollWeightR = 0;
  let toeExtTargetL = 0;
  let toeExtTargetR = 0;
  let gaitFrameValid = false;
  const lastPinnedAnkleL = new THREE.Vector3();
  const lastPinnedAnkleR = new THREE.Vector3();
  let lastPinnedAnkleValidL = false;
  let lastPinnedAnkleValidR = false;
  let prevAnklePitchL = 0;
  let prevAnklePitchR = 0;
  let prevAnkleValidL = false;
  let prevAnkleValidR = false;
  let prevToeExtL = 0;
  let prevToeExtR = 0;
  let prevToeExtValidL = false;
  let prevToeExtValidR = false;
  let relWeightL = 0;
  let relWeightR = 0;
  let prevPoseKind: Pilot3DPoseKind | null = null;
  let riderTrim = 0;
  const slideSettleTime = 0.20;
  let slideAge = slideSettleTime;
  const swimReachTime = .207;
  let swimReachAge = swimReachTime;
  let slideStartY: number = NOMINAL_PELVIS_Y;
  let vineEyeBlend = 0;
  const prevPelvisYDefault = NOMINAL_PELVIS_Y;
  let prevPelvisY: number = prevPelvisYDefault;
  let prevReachYOffset = 0;
  let prevPelvisZOffset = 0;
  let prevSlopePelvisPitch = 0;
  let prevSlopePelvisRoll = 0;
  const prevFinalPelvisPos = new THREE.Vector3(0, NOMINAL_PELVIS_Y, 0);
  let prevFinalPelvisWorldY = NOMINAL_PELVIS_Y;
  const prevFinalPelvisQ = new THREE.Quaternion();
  let prevFinalPelvisValid = false;
  const tmpPelvisDelta = new THREE.Vector3();
  // Zero-GC swing-twist wrist & FK-preserving leg/ankle slew limiter state
  const MAX_WRIST_SLEW_RAD_S = 18.0;
  const MAX_LEG_SLEW_RAD_S = 22.25;
  const SLIDE_LEG_SLEW_RAD_S = 23.2;
  const MAX_ARM_SLEW_RAD_S = 23.2;
  const tmpQuatTwist = new THREE.Quaternion();
  const tmpQuatTwistInv = new THREE.Quaternion();
  const tmpQuatSwing = new THREE.Quaternion();
  const tmpQuatSlew = new THREE.Quaternion();
  const tmpQuatKneeRel = new THREE.Quaternion();
  const tmpQuatTargetH = new THREE.Quaternion();
  const tmpVecUnitDown = new THREE.Vector3(0, -1, 0);
  const tmpLegDir = new THREE.Vector3();
  const tmpQuatPrevHandL = new THREE.Quaternion();
  const tmpQuatPrevHandR = new THREE.Quaternion();
  const tmpQuatPrevHandRelL = new THREE.Quaternion();
  const tmpQuatPrevHandRelR = new THREE.Quaternion();
  let prevHandValidL = false;
  let prevHandValidR = false;
  const prevThighQL = new THREE.Quaternion();
  const prevThighQR = new THREE.Quaternion();
  const prevShinQL = new THREE.Quaternion();
  const prevShinQR = new THREE.Quaternion();
  let prevKneeFlexL = 0;
  let prevKneeFlexR = 0;
  let prevLegSlewValidL = false;
  let prevLegSlewValidR = false;
  const prevArmUpperQL = new THREE.Quaternion();
  const prevArmUpperQR = new THREE.Quaternion();
  const prevArmForeQL = new THREE.Quaternion();
  const prevArmForeQR = new THREE.Quaternion();
  const prevPlantSpine = new THREE.Quaternion();
  const plantTransport = new THREE.Quaternion();
  let prevElbowFlexL = 0;
  let prevElbowFlexR = 0;
  let prevArmSlewValidL = false;
  let prevArmSlewValidR = false;
  let prevForePronationL = 0;
  let prevForePronationR = 0;
  const tmpQuatForeBase = new THREE.Quaternion();
  const tmpQuatPrevForeBase = new THREE.Quaternion();
  const tmpQuatForeBaseInv = new THREE.Quaternion();
  const tmpQuatPron = new THREE.Quaternion();
  const tmpQuatPronInv = new THREE.Quaternion();
  const tmpQuatForeCand = new THREE.Quaternion();
  const tmpPronDir = new THREE.Vector3();
  const prevBootQL = new THREE.Quaternion();
  const prevBootQR = new THREE.Quaternion();
  let prevBootQuatValidL = false;
  let prevBootQuatValidR = false;
  let contactResetJustHappened = false;
  let poseChangedThisFrame = false;
  const TURN_PIVOT_LIFT_DUR_SEC = 0.14;
  const TURN_PIVOT_LIFT_PEAK_M = 0.04;
  const SWING_RELEASE_RATE = 14.0;

  const hoseCenters = new Float64Array(HOSE_RINGS * 3);
  const scarfCenters = new Float64Array((SCARF_SEGMENTS + 1) * 3);
  const tmpToolRefQuat = new THREE.Quaternion();
  const tmpSpineLocalPos = new THREE.Vector3();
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
    isStandingGroundGait: boolean,
    heelStrikeDeg: number = 14
  ): void {
    const isLeft = sideX < 0;
    const zLocal = clamp(foot.strideOffsetZ * strideScale, -0.5, 0.5);
    if (isStandingGroundGait && foot.stanceWeight > 0.35 && foot.cycleU < gaitParams.dutyFactor) {
      sFootGroundL.x = sideX;
      sFootGroundL.y = 0;
      sFootGroundL.z = zLocal;
      // Map cycleU across [0..dutyFactor] to normalized stance progress [0..1]
      const stanceU = clamp(foot.cycleU / Math.max(0.1, gaitParams.dutyFactor), 0, 1);
      computeForefootToeRoll(toeRollOut, stanceU, sFootGroundL, heelStrikeDeg, 45, ANKLE_HEIGHT);
      const w = foot.stanceWeight;
      const toeRampT = clamp((w - 0.35) / 0.35, 0, 1);
      const heelEntryT = clamp(stanceU / 0.24, 0, 1);
      const toeRamp =
        toeRampT * toeRampT * (3 - 2 * toeRampT) *
        (heelEntryT * heelEntryT * (3 - 2 * heelEntryT));
      if (isLeft) {
        toeRollActiveL = true;
        toeRollWeightL = toeRamp;
        toeExtTargetL = toeRollOut.toeExtensionRad * toeRamp;
      } else {
        toeRollActiveR = true;
        toeRollWeightR = toeRamp;
        toeExtTargetR = toeRollOut.toeExtensionRad * toeRamp;
      }
      dstPos.set(
        sideX,
        ANKLE_HEIGHT + lerp(foot.liftY, toeRollOut.ankleLiftY, toeRamp),
        zLocal + toeRollOut.ankleShiftZ * toeRamp
      );
      dstRot.set(lerp(foot.footPitchRad, toeRollOut.footPitchRad, toeRamp), isLeft ? 0.06 : -0.06, 0);
    } else {
      if (isLeft) {
        toeRollActiveL = false;
        toeRollWeightL = 0;
        toeExtTargetL = 0;
      } else {
        toeRollActiveR = false;
        toeRollWeightR = 0;
        toeExtTargetR = 0;
      }
      const swingLift = isStandingGroundGait ? Math.max(0, foot.liftY) * 0.56 : Math.max(0, foot.liftY);
      dstPos.set(sideX, ANKLE_HEIGHT + swingLift, zLocal);
      dstRot.set(clamp(foot.footPitchRad, -0.78, 0.48), isLeft ? 0.06 : -0.06, 0);
    }
  }

  function applyGaitArmsToPose(
    gFrame: GaitFrame, side: -1 | 1, dstHandPos: THREE.Vector3, dstHandRot: THREE.Vector3,
    elbowPole?: THREE.Vector3,
  ): void {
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
    // Leave space between the leading fist and the visor in a full sprint.
    // Taper elbow flex through the top of its arc instead of reversing the wrist.
    const arc = fU + arm.elbowFlexRad;
    const fF = arc > 1.72 ? 1.72 + .39 * Math.tanh((arc - 1.72) / .39) : arc;
    const fx0 = 0;
    const fy0 = -Math.cos(fF);
    const fz0 = -Math.sin(fF);
    const fx = fx0 * cosA - fy0 * sinA;
    const fy = fx0 * sinA + fy0 * cosA;
    const fz = fz0;

    // Keep the bend in the plane of the arm swing. Bias it slightly outward
    // for the suit and behind the torso when the elbow is nearly straight.
    if (elbowPole) {
      // In the visor leave the inside wrist clear of the lens, ready to
      // open into a high grip. In chase view let the arm tuck by the ribs.
      if (firstPersonMode) elbowPole.set(side * .62, -.45, .64);
      else elbowPole.set(side * .15, .6 * (uy - fy) - .19, .6 * (uz - fz) + .44);
    }
    dstHandPos.set(
      shX + ux * UPPER_ARM_LEN + fx * FORE_ARM_LEN,
      shY + uy * UPPER_ARM_LEN + fy * FORE_ARM_LEN,
      uz * UPPER_ARM_LEN + fz * FORE_ARM_LEN
    );
    // Neutral medial inward grip (palms facing thighs/torso, thumbs forward & up along swinging forearm)
    dstHandRot.set(0.08, side * 1.38, side * clamp(fF + arm.wristPitchRad, -0.35, 1.24));
  }

  function computeTargetPose(
    pose: Pilot3DPoseKind,
    params: Pilot3DPoseParams,
    simTime: number
  ): void {
    toeRollActiveL = false;
    toeRollActiveR = false;
    toeRollWeightL = 0;
    toeRollWeightR = 0;
    toeExtTargetL = 0;
    toeExtTargetR = 0;
    gaitFrameValid = false;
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
        targetPose.leftHandRot.set(0.08, -1.38, -0.12);
        targetPose.rightHandRot.set(0.08, 1.38, 0.12);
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
        const tucked = params.airborne && !params.boardBound;
        const drive = clamp((armReach - .15) * 4, 0, 1);
        const pelvisY = tucked ? .72 : .74 - effCrouch * .17 - drive * .04;
        const pelvisYaw = -1.05;
        const spineYaw = .22 + drive * .13 - leanX * .12;

        targetPose.pelvisPos.set(leanX * 0.16, pelvisY + breath * 0.004, leanZ * 0.11);
        targetPose.pelvisRot.set(leanZ * 0.22, pelvisYaw, -leanX * 0.26);
        targetPose.spineRot.set(
          (params.airborne ? -.32 : -.14 - effCrouch * .15 - drive * .085) + leanZ * .22,
          spineYaw,
          -leanX * .25 - drive * .105
        );
        targetPose.headRot.set(
          params.airborne ? 0.24 : 0.1 + effCrouch * 0.08,
          -(pelvisYaw + spineYaw) + leanX * 0.18,
          leanX * 0.12
        );
        if (tucked) {
          targetPose.leftFootPos.set(-0.04, 0.36, -0.22);
          targetPose.rightFootPos.set(0.025, ANKLE_HEIGHT, 0.285);
          targetPose.leftFootRot.set(-0.22, -1.05, 0.12);
          targetPose.rightFootRot.set(0, -1.35, 0);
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
          // Open the lead shoulder towards the nose. The trailing arm
          // counters the roll, the low inside wrist follows the rail.
          const bank = Math.abs(leanX);
          targetPose.leftHandPos.set(-.4 - .17 * drive - .074 * bank,
            .01 + .15 * drive + .17 * leanX + breath * .012, -.22 - .166 * drive);
          targetPose.rightHandPos.set(.46 + .14 * drive + .10 * bank,
            -.052 + .16 * drive - .175 * leanX - breath * .016, .14 + .115 * drive);
          targetPose.leftHandRot.set(-.82, -2.44, -.16 + .14*leanX);
          targetPose.rightHandRot.set(-.76, 1.14, .13 + .14*leanX);
          targetPose.fingerCurlL = agsm ? .95 : .57 - .18*bank;
          targetPose.fingerCurlR = agsm ? .95 : .64 - .25*bank;
        }
        // Keep the high balancing arm outside the helmet opening during
        // a counter-steer. A soft elbow leaves room for the shoulder socket.
        if (firstPersonMode) {
          targetPose.leftHandPos.x += .066;
          targetPose.leftHandPos.y -= .069;
          targetPose.leftHandPos.z += tucked ? 0 : .062;
        }
        targetPose.leftElbowPole.set(-.39, -.68, .66);
        targetPose.rightElbowPole.set(.53, -.49, .73);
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
        if (hasBoomTargets && params.tackTrim !== undefined && Math.abs(params.tackTrim) < 1) {
          // As the clew crosses the bow, stand over the centreline with
          // shoulders facing forwards. Direct wrist IK runs after blending.
          const trim = params.tackTrim;
          const step = smoothstep01((1 - Math.abs(trim)) / .5);
          const squat = 1 - trim*trim;
          const stance = trim * (1.5 - .5*trim*trim);
          targetPose.pelvisPos.x = lerp(targetPose.pelvisPos.x, -.045*trim, step);
          targetPose.pelvisPos.y -= .073*squat;
          targetPose.pelvisPos.z = lerp(targetPose.pelvisPos.z, -.018, step);
          targetPose.pelvisRot.multiplyScalar(1 - step);
          targetPose.spineRot.multiplyScalar(1 - step);
          targetPose.spineRot.x -= .127*step;
          targetPose.headRot.multiplyScalar(1 - step);
          targetPose.headRot.x += .09*step;
          // Pivot on one planted boot while the other steps across.
          targetPose.leftFootPos.set(-stance*.06 - .145*squat,
            ANKLE_HEIGHT + .105*Math.max(0, -Math.sin(Math.PI*trim)), -.32*stance);
          targetPose.rightFootPos.set(-stance*.06 + .145*squat,
            ANKLE_HEIGHT + .105*Math.max(0, Math.sin(Math.PI*trim)), .32*stance);
          targetPose.leftFootRot.y = -1.35*stance;
          targetPose.rightFootRot.y = -1.55*stance;
          targetPose.leftKneePole.set(.94*stance-.21*squat, .06, -.32-.67*squat);
          targetPose.rightKneePole.set(.94*stance+.21*squat, .06, .32-1.31*squat);
        }
        break;
      }

      case 'walking':
      case 'jogging':
      case 'sprinting':
      case 'crouching':
      case 'wading': {
        const regime = mapPoseToGaitRegime(pose, locState.surfaceGravity, params.airborne);
        const speedMps = Math.hypot(locState.forwardSpeedMps, locState.lateralSpeedMps);
        getGaitRegimeParams(regime, locState.surfaceGravity, gaitParams, speedMps);
        evaluateGaitFrame(gaitFrame, gaitParams, safePhase);
        gaitFrameValid = true;

        const crouchDrop =
          pose === 'crouching' ? 0.24 + crouch * 0.08 : pose === 'wading' ? 0.1 : pose === 'sprinting' ? 0.05 : pose === 'jogging' ? 0.025 : 0;
        const bobY = gaitFrame.comBobY * 0.65;
        targetComBobY = bobY;
        const baseY = NOMINAL_PELVIS_Y - crouchDrop + bobY;
        targetPose.pelvisPos.set(gaitFrame.comSwayX * 0.8 + leanX * 0.04, baseY, gaitFrame.comSurgeZ * 0.6);
        targetPose.pelvisRot.set(gaitFrame.pelvisPitchRad, gaitFrame.pelvisYawRad, gaitFrame.pelvisRollRad - leanX * 0.12);
        targetPose.spineRot.set(gaitFrame.thoraxPitchRad + breath * 0.014, gaitFrame.thoraxYawRad, gaitFrame.thoraxRollRad - leanX * 0.1);
        targetPose.headRot.set(-targetPose.spineRot.x * 0.45, -gaitFrame.thoraxYawRad * 0.35, -targetPose.spineRot.z * 0.35);

        const lowGStride =
          locState.surfaceGravity < 9.81
            ? clamp(Math.sqrt(9.81 / Math.max(4, locState.surfaceGravity)), 1, 1.32)
            : 1;
        const strideScale =
          (pose === 'sprinting' ? 0.24 : pose === 'jogging' ? 0.31 : pose === 'crouching' ? 0.34 : pose === 'wading' ? 0.32 : 0.42) *
          lowGStride;
        const sprintHeelDeg = pose === 'sprinting' ? 0 : 14;
        applyGaitFootToPose(targetPose.leftFootPos, targetPose.leftFootRot, gaitFrame.leftFoot, -0.132, strideScale, toeRollL, true, sprintHeelDeg);
        applyGaitFootToPose(targetPose.rightFootPos, targetPose.rightFootRot, gaitFrame.rightFoot, 0.132, strideScale, toeRollR, true, sprintHeelDeg);
        applyGaitArmsToPose(gaitFrame, -1, targetPose.leftHandPos, targetPose.leftHandRot, targetPose.leftElbowPole);
        applyGaitArmsToPose(gaitFrame, 1, targetPose.rightHandPos, targetPose.rightHandRot, targetPose.rightElbowPole);
        if (pose === 'sprinting') {
          const drive = smoothstep01((locState.forwardSpeedMps - 4.6) / 3.2);
          const reachL = drive * smoothstep01((gaitFrame.leftArm.shoulderSwingRad + .23) / 1.23);
          const reachR = drive * smoothstep01((gaitFrame.rightArm.shoulderSwingRad + .23) / 1.23);
          const rise = firstPersonMode ? .095 : .19;
          targetPose.leftHandPos.y += rise * reachL - .048;
          targetPose.rightHandPos.y += rise * reachR - .048;
          targetPose.leftHandPos.z += .055 * reachL;
          targetPose.rightHandPos.z += .055 * reachR;
          // Draw the free arm back before planting the other palm on a rail.
          if (locState.hasHandTargetL && !locState.hasHandTargetR) {
            const ready = smoothstep01((locState.handLockL - .1) / .55);
            targetPose.rightHandPos.z = lerp(targetPose.rightHandPos.z, .07, ready);
            targetPose.rightHandPos.x += ready * .11;
          }
        }
        if (pose === 'crouching') {
          if (speedMps < 0.15) {
            const symBlend = 1 - smoothstep01(speedMps / 0.15);
            targetPose.pelvisPos.x = lerp(targetPose.pelvisPos.x, leanX * 0.04, symBlend);
            targetPose.pelvisRot.y = lerp(targetPose.pelvisRot.y, 0, symBlend);
            targetPose.pelvisRot.z = lerp(targetPose.pelvisRot.z, -leanX * 0.12, symBlend);
            targetPose.spineRot.y = lerp(targetPose.spineRot.y, 0, symBlend);
            targetPose.spineRot.z = lerp(targetPose.spineRot.z, -leanX * 0.1, symBlend);
            targetPose.headRot.y = lerp(targetPose.headRot.y, 0, symBlend);
            targetPose.headRot.z = lerp(targetPose.headRot.z, -targetPose.spineRot.z * 0.35, symBlend);
            targetPose.leftHandPos.set(
              lerp(targetPose.leftHandPos.x, -0.25, symBlend),
              lerp(targetPose.leftHandPos.y, 0.08 + breath * 0.004, symBlend),
              lerp(targetPose.leftHandPos.z, -0.26, symBlend)
            );
            targetPose.rightHandPos.set(
              lerp(targetPose.rightHandPos.x, 0.25, symBlend),
              lerp(targetPose.rightHandPos.y, 0.08 + breath * 0.004, symBlend),
              lerp(targetPose.rightHandPos.z, -0.26, symBlend)
            );
            targetPose.leftHandRot.set(
              lerp(targetPose.leftHandRot.x, 0.12, symBlend),
              lerp(targetPose.leftHandRot.y, -1.28, symBlend),
              lerp(targetPose.leftHandRot.z, -0.45, symBlend)
            );
            targetPose.rightHandRot.set(
              lerp(targetPose.rightHandRot.x, 0.12, symBlend),
              lerp(targetPose.rightHandRot.y, 1.28, symBlend),
              lerp(targetPose.rightHandRot.z, 0.45, symBlend)
            );
          }
        }

        targetPose.leftKneePole.set(-0.14, 0.08, -0.98);
        targetPose.rightKneePole.set(0.14, 0.08, -0.98);
        targetPose.fingerCurlL = pose === 'sprinting' ? 0.72 : 0.38;
        targetPose.fingerCurlR = pose === 'sprinting' ? 0.72 : 0.38;
        break;
      }

      case 'sliding': {
        const s = Math.sin(safePhase);
        // Low reclined baseball slide: 1P eye strictly in [0.72, 0.82]m, chest clear of near plane, lead boot framed high
        targetPose.pelvisPos.set(leanX * 0.08, 0.178, -0.06);
        targetPose.pelvisRot.set(0.56, 0.12, -0.1 - leanX * 0.16);
        targetPose.spineRot.set(0.40 + breath * 0.015, -0.16, 0.08 - leanX * 0.1);
        targetPose.headRot.set(-0.86, 0.06, 0.04);
        targetPose.leftFootPos.set(-0.30, 0.48, -0.86);
        targetPose.rightFootPos.set(0.17, ANKLE_HEIGHT, -0.32);
        targetPose.leftFootRot.set(0.42, 0.14, 0.05);
        targetPose.rightFootRot.set(0, -0.35, 0);
        targetPose.leftHandPos.set(-0.42, 0.02 + s * 0.03, 0.12);
        targetPose.rightHandPos.set(0.44, 0.16 - s * 0.03, -0.26);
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
        // Moderate athletic wall-run tilt keeps 1P cranial eye near centerline so braced hand
        // remains cleanly within arm reach (<= 0.005m error) and 1P peripheral FOV.
        targetPose.pelvisPos.set(-wallSign * 0.03, 0.84 + wallBobY, 0);
        targetPose.pelvisRot.set(-0.08, gaitFrame.pelvisYawRad * 0.65, wallSign * 0.12);
        targetPose.spineRot.set(gaitFrame.thoraxPitchRad * 0.7, gaitFrame.thoraxYawRad * 0.7, wallSign * 0.10);
        targetPose.headRot.set(0.08, -gaitFrame.thoraxYawRad * 0.35, -wallSign * 0.12);

        applyGaitFootToPose(targetPose.leftFootPos, targetPose.leftFootRot, gaitFrame.leftFoot, -0.14 + wallSign * 0.03, 0.26, toeRollL, false);
        applyGaitFootToPose(targetPose.rightFootPos, targetPose.rightFootRot, gaitFrame.rightFoot, 0.14 + wallSign * 0.03, 0.26, toeRollR, false);
        applyGaitArmsToPose(gaitFrame, -1, targetPose.leftHandPos, targetPose.leftHandRot);
        applyGaitArmsToPose(gaitFrame, 1, targetPose.rightHandPos, targetPose.rightHandRot);
        // Wall-side arm extends laterally with flat -Z palm grip pad flush against ±X wall and fingers pitched ~67° up/forward
        if (wallSign < 0) {
          targetPose.leftHandPos.set(-0.33, 0.24, -0.42);
          targetPose.leftHandRot.set(0.0, 1.571, 2.752);
          targetPose.leftElbowPole.set(0.96, -0.12, 0.12);
          targetPose.rightElbowPole.set(0.66, -0.45, 0.6);
        } else {
          targetPose.rightHandPos.set(0.33, 0.24, -0.42);
          targetPose.rightHandRot.set(0.0, -1.571, -2.752);
          targetPose.leftElbowPole.set(-0.66, -0.45, 0.6);
          targetPose.rightElbowPole.set(-0.96, -0.12, 0.12);
        }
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
        targetPose.leftHandPos.set(-0.29, 0.28 + reachL * 0.22, -0.49 - reachL * 0.04);
        targetPose.rightHandPos.set(0.29, 0.28 + reachR * 0.22, -0.49 - reachR * 0.04);
        targetPose.leftHandRot.set(1.25, 0.08, -0.08);
        targetPose.rightHandRot.set(1.25, -0.08, 0.08);
        targetPose.leftElbowPole.set(-0.68, -0.58, 0.32);
        targetPose.rightElbowPole.set(0.68, -0.58, 0.32);
        targetPose.leftKneePole.set(-0.22, 0.2, -0.95);
        targetPose.rightKneePole.set(0.22, 0.2, -0.95);
        targetPose.fingerCurlL = 0.92;
        targetPose.fingerCurlR = 0.92;
        break;
      }

      case 'vaulting': {
        const s = Math.sin(safePhase);
        // Normalize phase into [0..1) and sweep planted left hand palm-down (-Y) over rail during t ∈ [0.05, 0.65]
        const phaseU = (((safePhase % TWO_PI) + TWO_PI) % TWO_PI) / TWO_PI;
        const sweepT = clamp((phaseU - 0.05) / 0.6, 0, 1);
        const sweepBell = Math.sin(sweepT * Math.PI);
        // Balanced crouched-hurdle vault posture keeps shoulder above rail top for smooth arm-slew
        // tracking while framing the palm-down left hand cleanly inside lower 1P FOV [0.52..0.92].
        targetPose.pelvisPos.set(0, 0.45 + Math.abs(s) * 0.02, 0.09);
        targetPose.pelvisRot.set(-0.20, 0.06, 0.05);
        targetPose.spineRot.set(-0.10, -0.05, -0.03);
        targetPose.headRot.set(0.30, 0, 0);
        targetPose.leftFootPos.set(-0.14, 0.38, 0.32);
        targetPose.rightFootPos.set(0.14, 0.42, 0.28);
        targetPose.leftFootRot.set(-0.52, 0.05, 0);
        targetPose.rightFootRot.set(-0.48, -0.05, 0);
        const liftOut = clamp((phaseU - 0.45) / 0.18, 0, 1);
        const vaultHandY = 0.31 + sweepBell * 0.06 + liftOut * 0.04;
        const vaultHandZ = -0.58 - sweepBell * 0.05 - liftOut * 0.04;
        targetPose.leftHandPos.set(-0.25 - liftOut * 0.05, vaultHandY, vaultHandZ);
        // Unpinned right arm tucked cleanly at lower chest/hip counterbalance as a neutral inward thumb-up fist
        targetPose.rightHandPos.set(0.29, 0.16 + sweepBell * 0.04, -0.14);
        targetPose.leftHandRot.set(-0.88, 0.12, 2.38);
        targetPose.rightHandRot.set(-0.35, -1.25, 0.15);
        targetPose.leftElbowPole.set(-0.76, -0.42, 0.48);
        targetPose.rightElbowPole.set(0.65, -0.35, 0.68);
        targetPose.leftKneePole.set(-0.2, 0.35, -0.92);
        targetPose.rightKneePole.set(0.2, 0.35, -0.92);
        targetPose.fingerCurlL = 0.08;
        targetPose.fingerCurlR = 0.90;
        if (params.vaultPhase !== undefined && params.vaultTop !== undefined) {
          // Plant on the near edge, fold over the deck and lead out into the
          // running stride. The physics origin can stay below a narrow rail.
          const t = clamp(params.vaultPhase, 0, 1);
          const kong = params.vaultStyle === 'kong_vault';
          const top = clamp(params.vaultTop, -0.5, 1.35);
          const lead = smoothstep01((t - (kong ? .43 : .50)) / .40);
          const out = smoothstep01((t - (kong ? .71 : .81)) / (kong ? .27 : .19));
          const brace = 1 - smoothstep01((t - (kong ? .46 : .20)) / (kong ? .25 : .49));
          const sweep = kong ? 0 : Math.sin(Math.PI * Math.min(1, t * .83 + .10));
          // Give the chest room to rise before folding into a high edge.
          const rise = smoothstep01((top - .65) / .3) * (1 - smoothstep01((t - .16) / .25));
          const pitch = brace * (1 - .88 * rise);
          const hipY = kong ? Math.max(.48, top + .486 + .052 * lead) : Math.max(.52, top + .21 + .07 * lead);
          const bootY = Math.max(.23, top + (kong ? .18 : .29));
          targetPose.pelvisPos.set(.20 * sweep, lerp(hipY, .81, out), (kong ? .20 : .10) * brace);
          targetPose.pelvisRot.set(-.13 - (kong ? .76 + .39 * smoothstep01(t / .23) : .53) * pitch, .18 * sweep, .56 * sweep);
          targetPose.spineRot.set(-.08 - (kong ? .31 : .30) * pitch, -.16 * sweep, .12 * sweep);
          targetPose.headRot.set(.18 + (kong ? .72 : .54) * pitch, 0, -.39 * sweep);
          targetPose.leftFootPos.set(-.13 + .62 * sweep, lerp(bootY, .24, out), (kong ? .23 : .37) - (kong ? .14 : .10) * lead);
          targetPose.rightFootPos.set(.13 + .60 * sweep, lerp(bootY + (kong ? 0 : .04), .34, out), (kong ? .23 : .34) - (kong ? .50 : .57) * lead);
          targetPose.leftFootRot.set(-.31, .02, .23 * sweep);
          targetPose.rightFootRot.set(-.25 + lead * .32, -.05, .24 * sweep);
          targetPose.leftKneePole.set(-.12 + sweep * .8, kong ? -.42 : .75, -.9);
          targetPose.rightKneePole.set(.12 + sweep * .8, kong ? -.42 : .72, -.9);
          targetPose.leftHandPos.set(-.34, -.038 + .19 * sweep, .14 - .32 * lead);
          targetPose.rightHandPos.set(.33 + .34 * sweep, .025 + .16 * sweep, .08 + .17 * lead);
          targetPose.fingerCurlR = kong ? .08 : .43;
        }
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
        targetPose.leftHandPos.set(-0.24, 0.18, -0.38);
        targetPose.rightHandPos.set(0.24, 0.18, -0.38);
        targetPose.leftHandRot.set(0.95, 0.1, -0.08);
        targetPose.rightHandRot.set(0.95, -0.1, 0.08);
        targetPose.leftElbowPole.set(-0.68, 0.2, 0.7);
        targetPose.rightElbowPole.set(0.68, 0.2, 0.7);
        targetPose.leftKneePole.set(-0.2, 0.4, -0.9);
        targetPose.rightKneePole.set(0.18, 0.15, -0.97);
        targetPose.fingerCurlL = 0.88;
        targetPose.fingerCurlR = 0.88;
        if (params.mantlePhase !== undefined && params.mantleTop !== undefined) {
          const t = params.mantlePhase;
          const top = clamp(params.mantleTop, -.1, 1.58);
          const fold = 1 - smoothstep01((top - .27) / .91);
          const drive = smoothstep01((t - .43) / .56);
          const low = fold * (1 - drive);
          const knee = smoothstep01((t - .1) / .43);
          // Hang close to the wall. Move the shoulders over the hands
          // before bringing the lead knee onto the deck, then drive up.
          targetPose.pelvisPos.set(-.046 * low, .81 - .39 * low, .02 + .14 * low);
          let turn = 0;
          if (locState.hasHandTargetL && locState.hasHandTargetR) {
            const dx = locState.handTargetR.x - locState.handTargetL.x;
            const dz = locState.handTargetR.z - locState.handTargetL.z;
            const yaw = Math.atan2(-dz, dx) - locState.yawRad;
            turn = clamp(Math.atan2(Math.sin(yaw), Math.cos(yaw)), -.68, .68) * (1 - drive);
          }
          targetPose.pelvisRot.set(-.15 - .96 * low, .17 * low + turn, .07 * low);
          targetPose.spineRot.set(-.19 - .12 * low, -.12 * low, .02 * low);
          targetPose.headRot.set(.19 + .67 * low, 0, 0);
          const footY = Math.min(.68, Math.max(.15, top + .16));
          targetPose.leftFootPos.set(-.20, lerp(.28 + .17 * knee, footY, knee), .084 - .35 * drive);
          targetPose.rightFootPos.set(.16, .08 + .23 * knee, .30 + .13 * low);
          targetPose.leftKneePole.set(-.63, .42, -.6);
          targetPose.rightKneePole.set(.33, .26, -.91);
          targetPose.leftHandPos.set(-.34, .03, .14 - .42 * drive);
          targetPose.rightHandPos.set(.34, .03, .14 + .10 * drive);
          targetPose.fingerCurlL = targetPose.fingerCurlR = .07 + .39 * drive;
          targetPose.indexCurlL = targetPose.indexCurlR = .06 + .23 * drive;
        }
        break;
      }

      case 'skill_roll': {
        const s = Math.sin(safePhase);
        targetPose.pelvisPos.set(0, 0.44 + Math.abs(s) * 0.06, 0);
        targetPose.pelvisRot.set(-0.98, 0.22, 0.28);
        targetPose.spineRot.set(-0.56, -0.18, -0.22);
        targetPose.headRot.set(-0.34, 0.12, 0);
        targetPose.leftFootPos.set(-0.11, 0.38, -0.28);
        targetPose.rightFootPos.set(0.11, 0.40, -0.25);
        targetPose.leftFootRot.set(-0.35, 0.08, 0);
        targetPose.rightFootRot.set(-0.35, -0.08, 0);
        targetPose.leftHandPos.set(-0.18, 0.06, -0.32);
        targetPose.rightHandPos.set(0.18, 0.08, -0.28);
        targetPose.leftHandRot.set(0.75, 0.2, -0.2);
        targetPose.rightHandRot.set(0.75, -0.2, 0.2);
        targetPose.leftElbowPole.set(-0.7, -0.25, 0.66);
        targetPose.rightElbowPole.set(0.7, -0.25, 0.66);
        targetPose.leftKneePole.set(-0.14, 0.78, -0.62);
        targetPose.rightKneePole.set(0.14, 0.78, -0.62);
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
        const rS = Math.sin(safePhase + Math.PI);
        const rC = Math.cos(safePhase + Math.PI);
        targetPose.pelvisPos.set(s * 0.04, 0.72 + c * 0.03, 0);
        targetPose.pelvisRot.set(-1.18, s * 0.22, s * 0.16);
        targetPose.spineRot.set(-0.18, -s * 0.26, -s * 0.12);
        targetPose.headRot.set(0.72 + c * 0.06, -s * 0.12, 0);
        targetPose.leftFootPos.set(-0.14, 0.56 + s * 0.16, 0.72);
        targetPose.rightFootPos.set(0.14, 0.56 - s * 0.16, 0.72);
        targetPose.leftFootRot.set(-0.68, 0.05, 0);
        targetPose.rightFootRot.set(-0.68, -0.05, 0);
        // Alternating freestyle crawl stroke in prone spinePivot frame (+Y = forward ahead of head, -Z = down into water)
        targetPose.leftHandPos.set(
          -(0.28 + 0.02 * Math.max(0, -c) + 0.04 * Math.max(0, c)),
          0.42 + 0.38 * s,
          -0.42 - 0.08 * Math.max(0, -c) + 0.02 * Math.max(0, c)
        );
        targetPose.rightHandPos.set(
          0.28 + 0.02 * Math.max(0, -rC) + 0.04 * Math.max(0, rC),
          0.42 + 0.38 * rS,
          -0.42 - 0.08 * Math.max(0, -rC) + 0.02 * Math.max(0, rC)
        );
        targetPose.leftHandRot.set(0.35, 0.1, -0.1);
        targetPose.rightHandRot.set(0.35, -0.1, 0.1);
        targetPose.leftElbowPole.set(-0.76, -0.06, -0.18);
        targetPose.rightElbowPole.set(0.76, -0.06, -0.18);
        targetPose.leftKneePole.set(-0.12, -0.45, -0.88);
        targetPose.rightKneePole.set(0.12, -0.45, -0.88);
        targetPose.fingerCurlL = 0.08;
        targetPose.fingerCurlR = 0.08;
        break;
      }

      case 'vine_swing': {
        const s = Math.sin(safePhase);
        // Right-hand rule around +X: +spineRot.x tilts torso (+Y) backward toward +Z.
        // At forward apex (poleFwdT=1): leaning back +0.48 keeps eye-to-rope >= 0.35m and width @ +0.22 rad <= 5.2%.
        const poleFwdT = smoothstep01((s - 0.30) / 0.52);
        const poleBackT = smoothstep01((-s - 0.30) / 0.52);
        // Unified 1P/3P vine hang matching parkourEngine aft=0.37m, state.y=ropeEndY-1.66m, frontBias=0.066m, stack=0.14m
        targetPose.pelvisPos.set(0, 0.873 + Math.abs(s) * 0.025, 0.05 - poleFwdT * 0.245);
        targetPose.pelvisRot.set(0.04 + s * 0.04, 0, 0);
        targetPose.spineRot.set(0.01 + s * 0.015 + poleFwdT * 0.45, 0, 0);
        targetPose.headRot.set(0.12 - poleFwdT * 0.36, 0, 0);
        targetPose.leftFootPos.set(-0.11, 0.24 + Math.max(0, s) * 0.08, 0.24 + s * 0.14);
        targetPose.rightFootPos.set(0.11, 0.26 + Math.max(0, -s) * 0.08, 0.28 + s * 0.14);
        targetPose.leftFootRot.set(-0.48, 0.04, 0);
        targetPose.rightFootRot.set(-0.45, -0.04, 0);
        targetPose.leftHandPos.set(-0.003, 0.617, -0.335);
        targetPose.rightHandPos.set(0.003, 0.75, -0.335);
        targetPose.leftHandRot.set(1.32, 0.26, -0.18);
        targetPose.rightHandRot.set(1.35, -0.10, 0.08);
        const poleXMagL = 0.64 - poleBackT * 0.50;
        const poleXMagR = 0.64 + poleBackT * 0.12;
        const poleYL = -0.84 - poleBackT * 0.08;
        const poleYR = -0.84 - poleBackT * 0.04;
        const poleZ = 0.06 + poleBackT * 0.28;
        targetPose.leftElbowPole.set(-poleXMagL, poleYL, poleZ);
        targetPose.rightElbowPole.set(poleXMagR, poleYR, poleZ);
        targetPose.leftKneePole.set(-0.14, 0.15, -0.97);
        targetPose.rightKneePole.set(0.14, 0.15, -0.97);
        targetPose.fingerCurlL = 1.0;
        targetPose.fingerCurlR = 1.0;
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
        // Open the chest and bring the shoulders under the hands as
        // the approaching rope takes the weight of the jump.
        const reach = Math.max(vineReachWeight(), vineEyeBlend * vineEyeBlend);
        targetPose.spineRot.x = lerp(targetPose.spineRot.x, .075, reach);
        targetPose.pelvisPos.z = .05 * reach;
        const elbowX = lerp(.55, .74, reach);
        const elbowY = lerp(-.65, -.84, reach);
        const elbowZ = lerp(.52, .06, reach);
        targetPose.leftElbowPole.set(-elbowX, elbowY, elbowZ);
        targetPose.rightElbowPole.set(elbowX, elbowY, elbowZ);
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
        // Right hand holds scanner upright & forward (-Z) so dish aims level along horizon and fingers stay seated;
        // left cuff lifts slightly with dorsal LED wristwatch angled toward 1P visor.
        targetPose.leftHandPos.set(-0.16, 0.27 + breath * 0.006, -0.36);
        targetPose.rightHandPos.set(0.18, 0.28 + breath * 0.005, -0.44 - armReach * 0.06);
        targetPose.leftHandRot.set(1.05, 0.35, -0.35);
        targetPose.rightHandRot.set(0.18, -0.05, 0.02);
        targetPose.leftElbowPole.set(-0.66, -0.5, 0.56);
        targetPose.rightElbowPole.set(0.62, -0.25, 0.68);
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

    // Drive raised 1P ready forearm/hand stance and independent index finger curl for ALL 4 Journeyman tools.
    const activeToolKind: JourneymanToolKind = locState.hasActiveTool
      ? locState.activeTool
      : pose === 'scanning'
        ? 'scanner'
        : 'none';
    const handFreeForTool =
      pose === 'standing_idle' ||
      pose === 'walking' ||
      pose === 'jogging' ||
      pose === 'sprinting' ||
      pose === 'crouching' ||
      pose === 'wading' ||
      pose === 'turn_pivot';
    if (
      handFreeForTool &&
      (activeToolKind === 'repair' || activeToolKind === 'grapple' || activeToolKind === 'rangefinder')
    ) {
      targetPose.rightHandPos.set(0.19, 0.27 + breath * 0.005, -0.43 - armReach * 0.04);
      targetPose.rightHandRot.set(0.20, -0.06, 0.03);
      targetPose.rightElbowPole.set(0.62, -0.28, 0.66);
      targetPose.fingerCurlR = Math.max(targetPose.fingerCurlR, 0.90);
    }
    if (pose === 'scanning' || activeToolKind === 'scanner') {
      if (handFreeForTool) {
        targetPose.rightHandPos.set(0.18, 0.28 + breath * 0.005, -0.44 - armReach * 0.06);
        targetPose.rightHandRot.set(0.18, -0.05, 0.02);
        targetPose.rightElbowPole.set(0.62, -0.25, 0.68);
      }
      targetPose.fingerCurlR = Math.max(targetPose.fingerCurlR, 0.94);
      targetPose.indexCurlL = pose === 'scanning' ? 0.22 : targetPose.fingerCurlL;
      targetPose.indexCurlR = 0.76 + clamp(locState.scanPulse, 0, 1) * 0.14;
    } else if (activeToolKind === 'rangefinder') {
      targetPose.indexCurlL = targetPose.fingerCurlL;
      targetPose.indexCurlR = 0.64 + clamp(locState.scanPulse, 0, 1) * 0.20;
    } else if (activeToolKind === 'grapple' || activeToolKind === 'repair') {
      targetPose.indexCurlL = targetPose.fingerCurlL;
      targetPose.indexCurlR =
        locState.grappleLatched || locState.repairProgress > 0.05 ? 0.76 : 0.44;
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

    const minPelvisY = pose === 'sliding' ? 0.15 : 0.28;
    targetPose.pelvisPos.x += expressiveOut.pelvisOffset.x;
    targetPose.pelvisPos.y = Math.max(minPelvisY, targetPose.pelvisPos.y + expressiveOut.pelvisOffset.y);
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

    // Shield the outer edge of the visor while moving through ash.
    // Keep the lead hand free for grabs, tools, swimming and vaults.
    if (expressiveOut.visorShieldActive &&
        (pose === 'standing_idle' || pose === 'walking' || pose === 'jogging' ||
         pose === 'sprinting' || pose === 'crouching' || pose === 'wading')) {
      const w = expressiveOut.visorShieldWeight;
      targetPose.leftHandPos.x = lerp(targetPose.leftHandPos.x, expressiveOut.visorShieldHandTargetSpine.x, w);
      targetPose.leftHandPos.y = lerp(targetPose.leftHandPos.y, expressiveOut.visorShieldHandTargetSpine.y, w);
      targetPose.leftHandPos.z = lerp(targetPose.leftHandPos.z, expressiveOut.visorShieldHandTargetSpine.z, w);
      targetPose.leftElbowPole.x = lerp(targetPose.leftElbowPole.x, -.94, w);
      targetPose.leftElbowPole.y = lerp(targetPose.leftElbowPole.y, -.32, w);
      targetPose.leftElbowPole.z = lerp(targetPose.leftElbowPole.z, .18, w);
      targetPose.leftHandRot.x = lerp(targetPose.leftHandRot.x, 1.96, w);
      targetPose.leftHandRot.y = lerp(targetPose.leftHandRot.y, -.72, w);
      targetPose.leftHandRot.z = lerp(targetPose.leftHandRot.z, .21, w);
    }
  }

  function ensureUncrossedFootTarget(
    isLeft: boolean,
    checkMidline: boolean,
    nominalFootPos: THREE.Vector3
  ): void {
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
  }

  function stepSingleFootPin(
    side: 'left' | 'right',
    pin: ContactPinState,
    hasContact: boolean,
    contactWorld: IkVec3,
    lockVal: number,
    dstFootPos: THREE.Vector3,
    dstFootRot: THREE.Vector3,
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
          ensureUncrossedFootTarget(isLeft, checkMidline, nominalFootPos);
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
        ensureUncrossedFootTarget(isLeft, checkMidline, nominalFootPos);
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
      const toeActive = isLeft ? toeRollActiveL : toeRollActiveR;
      const toeW = isLeft ? toeRollWeightL : toeRollWeightR;
      const toeRoll = isLeft ? toeRollL : toeRollR;
      const slopePitch = isLeft ? slopeAnkleLPitch : slopeAnkleRPitch;
      let targetPitch = 0;
      if (toeActive) {
        targetPitch = clamp(
          toeRoll.footPitchRad * toeW,
          -ANATOMICAL_ROM_RAD.anklePlantarflexMax - slopePitch,
          ANATOMICAL_ROM_RAD.ankleDorsiflexMax - slopePitch
        );
      }
      const hasPrevPitch = isLeft ? prevAnkleValidL : prevAnkleValidR;
      const prevPitch = isLeft ? prevAnklePitchL : prevAnklePitchR;
      if (hasPrevPitch && toeActive && prevPitch < 0 && targetPitch > prevPitch) {
        // Keep planted forefoot monotonically rolling off through toe-off instead of snapping the heel back down
        targetPitch = prevPitch;
      }
      if (hasPrevPitch && dt > 0) {
        const maxStep = 15.5 * dt;
        targetPitch = clamp(targetPitch, prevPitch - maxStep, prevPitch + maxStep);
      }
      dstFootRot.x = targetPitch;
      if (isLeft) {
        prevAnklePitchL = targetPitch;
        prevAnkleValidL = true;
      } else {
        prevAnklePitchR = targetPitch;
        prevAnkleValidR = true;
      }

      let toeLiftY = 0;
      let toeShiftZ = 0;
      if (targetPitch > 1e-4) {
        toeLiftY = Math.max(0, ANKLE_HEIGHT * Math.cos(targetPitch) + PILOT_RIG_METRICS.footHeelBack * Math.sin(targetPitch) - ANKLE_HEIGHT);
        toeShiftZ = ANKLE_HEIGHT * Math.sin(targetPitch) - PILOT_RIG_METRICS.footHeelBack * Math.cos(targetPitch) + PILOT_RIG_METRICS.footHeelBack;
      } else if (targetPitch < -1e-4) {
        const b = -targetPitch;
        toeLiftY = Math.max(0, ANKLE_HEIGHT * Math.cos(b) + FOOT_BALL_FWD * Math.sin(b) - ANKLE_HEIGHT);
        toeShiftZ = -ANKLE_HEIGHT * Math.sin(b) + FOOT_BALL_FWD * Math.cos(b) - FOOT_BALL_FWD;
      }

      tmpVecA.set(pin.worldPos.x, pin.worldPos.y, pin.worldPos.z)
        .sub(group.position)
        .applyQuaternion(tmpGroupInvQuat);

      // Offset ankle perpendicularly along local slope normal + rotate 3-rocker shift into slope tangent frame
      const hasNorm = isLeft ? locState.hasFootNormalL : locState.hasFootNormalR;
      const localNorm = isLeft ? sLocalNormalL : sLocalNormalR;
      if (hasNorm && localNorm.y > 0.35) {
        // Build unit forward tangent orthogonal to localNorm pointing toward -Z
        const dotF = -localNorm.z;
        let tfx = -localNorm.x * dotF;
        let tfy = -localNorm.y * dotF;
        let tfz = -1 - localNorm.z * dotF;
        const tfLen = Math.hypot(tfx, tfy, tfz);
        if (tfLen > 1e-5) {
          tfx /= tfLen; tfy /= tfLen; tfz /= tfLen;
        } else {
          tfx = 0; tfy = 0; tfz = -1;
        }
        const nOff = ANKLE_HEIGHT + liftY + toeLiftY;
        const tOff = -toeShiftZ; // toeShiftZ is +Z aft, tangent points -Z forward
        dstFootPos.set(
          tmpVecA.x + localNorm.x * nOff + tfx * tOff,
          tmpVecA.y + localNorm.y * nOff + tfy * tOff,
          tmpVecA.z + localNorm.z * nOff + tfz * tOff
        );
      } else {
        dstFootPos.set(tmpVecA.x, tmpVecA.y + ANKLE_HEIGHT + liftY + toeLiftY, tmpVecA.z + toeShiftZ);
      }
      if (isLeft) {
        lastPinnedAnkleL.copy(dstFootPos);
        lastPinnedAnkleValidL = true;
        relWeightL = 0;
      } else {
        lastPinnedAnkleR.copy(dstFootPos);
        lastPinnedAnkleValidR = true;
        relWeightR = 0;
      }
      usedPin = true;
    } else {
      liftTimer = Math.max(0, liftTimer - dt);
      if (isLeft) {
        prevAnklePitchL = dstFootRot.x;
        prevAnkleValidL = true;
        relWeightL = 0;
      } else {
        prevAnklePitchR = dstFootRot.x;
        prevAnkleValidR = true;
        relWeightR = 0;
      }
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
        const footCycleU = isLeft ? gaitFrame.leftFoot.cycleU : gaitFrame.rightFoot.cycleU;
        const approachW = !gaitFrameValid
          ? 1.0
          : footCycleU < 0.15
            ? 1.0
            : smoothstep01((footCycleU - 0.55) / 0.20);
        const hasLastAnkle = isLeft ? lastPinnedAnkleValidL : lastPinnedAnkleValidR;
        const lastAnkle = isLeft ? lastPinnedAnkleL : lastPinnedAnkleR;
        if (allowSwingRelease) {
          const touchW = hasContact && lockVal > 0.01 ? smoothstep01(lockVal / 0.22) * approachW : 0;
          const relRaw = pin.contactLock > 0.01 && hasLastAnkle ? smoothstep01(pin.contactLock) * (1 - approachW) : 0;
          let relW = 0;
          if (relRaw > 0.001) {
            const releaseDist = Math.hypot(
              lastAnkle.x - dstFootPos.x,
              lastAnkle.y - dstFootPos.y,
              lastAnkle.z - dstFootPos.z
            );
            if (releaseDist <= 0.45) relW = relRaw;
          }
          if (isLeft) relWeightL = relW;
          else relWeightR = relW;
          if (relW > 0.001) {
            dstFootPos.x = lerp(dstFootPos.x, lastAnkle.x, relW);
            dstFootPos.y = lerp(dstFootPos.y, lastAnkle.y, relW);
            dstFootPos.z = lerp(dstFootPos.z, lastAnkle.z, relW);
          }
          if (touchW > 0.001) {
            tmpVecA.set(contactWorld.x, contactWorld.y, contactWorld.z)
              .sub(group.position)
              .applyQuaternion(tmpGroupInvQuat);
            const hasNorm = isLeft ? locState.hasFootNormalL : locState.hasFootNormalR;
            const localNorm = isLeft ? sLocalNormalL : sLocalNormalR;
            const tx = hasNorm && localNorm.y > 0.35 ? tmpVecA.x + localNorm.x * ANKLE_HEIGHT : tmpVecA.x;
            const ty = hasNorm && localNorm.y > 0.35 ? tmpVecA.y + localNorm.y * ANKLE_HEIGHT : tmpVecA.y + ANKLE_HEIGHT;
            const tz = hasNorm && localNorm.y > 0.35 ? tmpVecA.z + localNorm.z * ANKLE_HEIGHT : tmpVecA.z;
            dstFootPos.x = lerp(dstFootPos.x, tx, touchW);
            dstFootPos.y = lerp(dstFootPos.y, ty, touchW);
            dstFootPos.z = lerp(dstFootPos.z, tz, touchW);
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
    const prevSlopeAnkleLPitch = slopeAnkleLPitch;
    const prevSlopeAnkleRPitch = slopeAnkleRPitch;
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
    // Preserve previous frame's slope ankle pitch during stepSingleFootPin (refreshed below from current normals)
    slopeAnkleLPitch = prevSlopeAnkleLPitch;
    slopeAnkleRPitch = prevSlopeAnkleRPitch;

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
      currentPose.leftFootRot,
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
      currentPose.rightFootRot,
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
    } else {
      slopeAnkleLPitch = 0;
      slopeAnkleRPitch = 0;
    }
  }

  const sLegSlewOut = { kneeFlex: 0, slewValid: false, bootValid: false };
  const sArmSlewOut = { elbowFlex: 0, slewValid: false, forePron: 0 };
  const sKongLeftElbowPole = new THREE.Vector3(-0.78, 0.56, 0.24);
  const sKongRightElbowPole = new THREE.Vector3(0.78, 0.56, 0.24);

  // Swing-phase hip-driven FK blending smoothly into contact-pinned IK at touchdown (footLock < 0.5)
  function blendSwingFK(
    pose: Pilot3DPoseKind,
    side: -1 | 1,
    hipV: THREE.Vector3,
    footGait: FootGaitFrame,
    footLock: number,
    isPinned: boolean,
    dstFootPos: THREE.Vector3,
    fkOut: ReturnType<typeof createHipDrivenLegFKResult>,
    sHipAngles: HipAngles
  ): void {
    if (!gaitFrameValid || !isCyclicGaitPose(pose) || isPinned) return;
    const swingW = locState.active
      ? smoothstep01((0.5 - footLock) / 0.35)
      : smoothstep01((0.5 - footGait.stanceWeight) / 0.35);
    const duty = clamp(gaitParams.dutyFactor, 0.12, 0.8);
    const fkEnd = Math.max(duty + 0.08, pose === 'sprinting' ? .888 : .82);
    if (swingW <= 0.001 || footGait.cycleU <= duty || footGait.cycleU >= fkEnd) return;
    const swingU = clamp((footGait.cycleU - duty) / Math.max(0.08, fkEnd - duty), 0, 1);
    const swingArc = Math.sin(Math.PI * swingU);
    const swingEase = swingU * swingU * (3 - 2 * swingU);
    const strideGain = clamp(gaitParams.strideLengthM / 2.2, 0.38, 1.1);
    sHipPosIk.x = hipV.x;
    sHipPosIk.y = hipV.y;
    sHipPosIk.z = hipV.z;
    // Bring the heel up behind the runner, then drive the knee through.
    // Ease back to the ordinary swing before the foot takes weight.
    const drive = pose === 'sprinting' && locState.active
      ? smoothstep01((locState.forwardSpeedMps - 4.6) / 3.2)
      : 0;
    sHipAngles.flexionRad = lerp(-0.3 * strideGain, 0.46 * strideGain + .99 * drive, swingEase + .15 * swingArc * swingArc * drive);
    sHipAngles.abductionRad = 0.025;
    sHipAngles.axialRotRad = 0;
    const peakKnee = 0.28 + 0.62 * clamp(gaitParams.strideHeightM / 0.32, 0.2, 1.0);
    const kneeFlex = (peakKnee + 1.40 * drive) * swingArc;
    solveHipDrivenLegFK(
      fkOut,
      sHipPosIk,
      sHipAngles,
      kneeFlex,
      footGait.footPitchRad,
      side,
      THIGH_LEN,
      SHIN_LEN
    );
    const fkAmp = locState.surfaceGravity < 8.5 ? 0.34 : 0.50;
    const blendAmt = swingW * swingArc * swingArc * lerp(fkAmp, .84, drive);
    const floorY = Math.min(dstFootPos.y, ANKLE_HEIGHT);
    dstFootPos.x = lerp(dstFootPos.x, fkOut.anklePos.x, blendAmt);
    dstFootPos.y = Math.max(floorY, lerp(dstFootPos.y, fkOut.anklePos.y, blendAmt));
    dstFootPos.z = lerp(dstFootPos.z, fkOut.anklePos.z, blendAmt);
  }

  function applyLegSlewAndPin(
    side: -1 | 1,
    thighObj: THREE.Group,
    kneeObj: THREE.Group,
    shinObj: THREE.Group,
    bootObj: THREE.Group,
    prevThighQ: THREE.Quaternion,
    prevShinQ: THREE.Quaternion,
    prevKneeFlex: number,
    prevValid: boolean,
    hipPos: THREE.Vector3,
    ikOut: LimitedTwoBoneIKResult,
    ankleAngles: AnkleAngles,
    footRotY: number,
    allowWideY: boolean,
    prevBootQ: THREE.Quaternion,
    prevBootValid: boolean,
    isPinned: boolean,
    dt: number
  ): void {
    // A fast plant can cross the contact threshold in one step. Keep
    // the hinge continuous through that last fraction of the reach.
    const maxKneeStep = 22.4 * dt;
    const fastPlant = Math.abs(ikOut.midFlexionRad - prevKneeFlex) > maxKneeStep;
    const canSlew = dt > 0 && !contactResetJustHappened && prevValid &&
      (!isPinned || poseChangedThisFrame || fastPlant);
    if (canSlew) {
      const targetFlex = clamp(ikOut.midFlexionRad, 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
      const clampedFlex = clamp(targetFlex, prevKneeFlex - maxKneeStep, prevKneeFlex + maxKneeStep);
      if (fastPlant && isPinned) {
        // Preserve the direction from hip to planted ankle as the knee
        // takes up the final bend. The remaining error is only radial.
        const target = Math.atan2(SHIN_LEN * Math.sin(targetFlex), THIGH_LEN + SHIN_LEN * Math.cos(targetFlex));
        const solved = Math.atan2(SHIN_LEN * Math.sin(clampedFlex), THIGH_LEN + SHIN_LEN * Math.cos(clampedFlex));
        tmpQuatKneeRel.setFromAxisAngle(UNIT_X, solved - target);
        thighObj.quaternion.multiply(tmpQuatKneeRel);
      }
      const maxStep = (slideAge < slideSettleTime ? SLIDE_LEG_SLEW_RAD_S : MAX_LEG_SLEW_RAD_S) * dt;
      const dotT = clamp(Math.abs(prevThighQ.dot(thighObj.quaternion)), 0, 1);
      const angT = 2 * Math.acos(dotT);
      if (angT > maxStep && angT > 1e-6) {
        tmpQuatSlew.copy(thighObj.quaternion);
        if (prevThighQ.dot(tmpQuatSlew) < 0) {
          tmpQuatSlew.set(-tmpQuatSlew.x, -tmpQuatSlew.y, -tmpQuatSlew.z, -tmpQuatSlew.w);
        }
        thighObj.quaternion.copy(prevThighQ).slerp(tmpQuatSlew, maxStep / angT);
      }
      // Derive clamped knee hinge flexion in thigh plane so zero hyperextension & exact bone lengths hold
      tmpQuatKneeRel.setFromAxisAngle(UNIT_X, -clampedFlex);
      shinObj.quaternion.multiplyQuaternions(thighObj.quaternion, tmpQuatKneeRel);
      // Re-check shin world-in-pelvis angular delta too
      const dotS = clamp(Math.abs(prevShinQ.dot(shinObj.quaternion)), 0, 1);
      const angS = 2 * Math.acos(dotS);
      if (angS > maxStep && angS > 1e-6) {
        tmpQuatSlew.copy(shinObj.quaternion);
        if (prevShinQ.dot(tmpQuatSlew) < 0) {
          tmpQuatSlew.set(-tmpQuatSlew.x, -tmpQuatSlew.y, -tmpQuatSlew.z, -tmpQuatSlew.w);
        }
        shinObj.quaternion.copy(prevShinQ).slerp(tmpQuatSlew, maxStep / angS);
      }
      // Reconstruct knee and boot positions strictly via FK from THIGH_LEN / SHIN_LEN
      thighObj.position.copy(hipPos);
      tmpLegDir.copy(tmpVecUnitDown).applyQuaternion(thighObj.quaternion).normalize();
      kneeObj.position.set(
        hipPos.x + tmpLegDir.x * THIGH_LEN,
        hipPos.y + tmpLegDir.y * THIGH_LEN,
        hipPos.z + tmpLegDir.z * THIGH_LEN
      );
      shinObj.position.copy(kneeObj.position);
      const curThighX = tmpLegDir.x;
      const curThighY = tmpLegDir.y;
      const curThighZ = tmpLegDir.z;
      tmpLegDir.copy(tmpVecUnitDown).applyQuaternion(shinObj.quaternion).normalize();
      ikOut.midPos.x = kneeObj.position.x;
      ikOut.midPos.y = kneeObj.position.y;
      ikOut.midPos.z = kneeObj.position.z;
      ikOut.endPos.x = kneeObj.position.x + tmpLegDir.x * SHIN_LEN;
      ikOut.endPos.y = kneeObj.position.y + tmpLegDir.y * SHIN_LEN;
      ikOut.endPos.z = kneeObj.position.z + tmpLegDir.z * SHIN_LEN;
      ikOut.midFlexionRad = clamp(
        Math.acos(clamp(curThighX * tmpLegDir.x + curThighY * tmpLegDir.y + curThighZ * tmpLegDir.z, -1, 1)),
        0,
        ANATOMICAL_ROM_RAD.kneeFlexMax
      );
      kneeObj.quaternion.copy(thighObj.quaternion);
    } else if (isPinned) {
      // Keep shin hinge-aligned around thigh local +X so pinned flexed legs never flip 180 deg via orientSegment
      const flex = clamp(ikOut.midFlexionRad, 0, ANATOMICAL_ROM_RAD.kneeFlexMax);
      tmpQuatKneeRel.setFromAxisAngle(UNIT_X, -flex);
      shinObj.quaternion.multiplyQuaternions(thighObj.quaternion, tmpQuatKneeRel);
      kneeObj.quaternion.copy(thighObj.quaternion);
    }
    prevThighQ.copy(thighObj.quaternion);
    prevShinQ.copy(shinObj.quaternion);

    bootObj.position.set(ikOut.endPos.x, ikOut.endPos.y, ikOut.endPos.z);
    const yawVal = allowWideY ? footRotY : ankleAngles.yawRad;
    tmpEuler.set(ankleAngles.pitchRad, yawVal, ankleAngles.rollRad, 'YXZ');
    tmpQuatTargetH.setFromEuler(tmpEuler);
    if (dt > 0 && !contactResetJustHappened && prevBootValid && !isPinned) {
      const maxStep = MAX_LEG_SLEW_RAD_S * dt;
      const dotB = clamp(Math.abs(prevBootQ.dot(tmpQuatTargetH)), 0, 1);
      const angB = 2 * Math.acos(dotB);
      if (angB > maxStep && angB > 1e-6) {
        if (prevBootQ.dot(tmpQuatTargetH) < 0) {
          tmpQuatTargetH.set(-tmpQuatTargetH.x, -tmpQuatTargetH.y, -tmpQuatTargetH.z, -tmpQuatTargetH.w);
        }
        tmpQuatSlew.copy(tmpQuatTargetH);
        tmpQuatTargetH.copy(prevBootQ).slerp(tmpQuatSlew, maxStep / angB);
        // Re-clamp Euler ankle ROM after slerp
        tmpEuler.setFromQuaternion(tmpQuatTargetH, 'YXZ');
        sFootGroundL.x = tmpEuler.x;
        ankleAngles.pitchRad = tmpEuler.x;
        ankleAngles.rollRad = tmpEuler.z;
        ankleAngles.yawRad = allowWideY ? tmpEuler.y : clamp(tmpEuler.y, -ANATOMICAL_ROM_RAD.ankleYawMax, ANATOMICAL_ROM_RAD.ankleYawMax);
        if (!allowWideY) clampAnkleAngles(ankleAngles, ankleAngles, side);
        tmpEuler.set(ankleAngles.pitchRad, allowWideY ? tmpEuler.y : ankleAngles.yawRad, ankleAngles.rollRad, 'YXZ');
        tmpQuatTargetH.setFromEuler(tmpEuler);
      }
    }
    bootObj.quaternion.copy(tmpQuatTargetH);
    bootObj.rotation.order = 'YXZ';
    bootObj.rotation.setFromQuaternion(tmpQuatTargetH, 'YXZ');
    prevBootQ.copy(tmpQuatTargetH);
    sLegSlewOut.kneeFlex = ikOut.midFlexionRad;
    sLegSlewOut.slewValid = true;
    sLegSlewOut.bootValid = true;
  }

  function computeTargetPron(
    foreBaseQ: THREE.Quaternion,
    prevPron: number,
    vinePronActive: boolean,
    vineSide: -1 | 0 | 1
  ): number {
    if (!vinePronActive) return 0;
    tmpPronDir.set(0, 0, 1);
    if (locState.hasHandTargetL && locState.hasHandTargetR) {
      const rdx = locState.handTargetR.x - locState.handTargetL.x;
      const rdy = locState.handTargetR.y - locState.handTargetL.y;
      const rdz = locState.handTargetR.z - locState.handTargetL.z;
      tmpWallU1.set(1, 0, 0).applyQuaternion(group.quaternion);
      const latProj = rdx * tmpWallU1.x + rdz * tmpWallU1.z;
      tmpWallU2.set(rdx - tmpWallU1.x * latProj, rdy, rdz - tmpWallU1.z * latProj);
      if (tmpWallU2.lengthSq() > 1e-6) {
        tmpWallU2.normalize();
        if (vineSide !== 0) {
          tmpWallBasisZ.crossVectors(tmpWallU1, tmpWallU2);
          if (tmpWallBasisZ.lengthSq() < 1e-6) {
            tmpWallBasisZ.set(0, 0, 1).applyQuaternion(group.quaternion);
          } else {
            tmpWallBasisZ.normalize();
          }
          tmpWallBackDir.set(0, 0, -1).applyQuaternion(group.quaternion);
          const pullT = smoothstep01(tmpWallU2.dot(tmpWallBackDir) / 0.25);
          const backW = 0.5 + (0.88 - 0.5) * pullT;
          const rightW = 0.866 + (0.475 - 0.866) * pullT;
          tmpWallBasisZ.multiplyScalar(backW).addScaledVector(tmpWallU1, vineSide * rightW);
        } else {
          tmpWallBasisZ.set(0, 0, 1).applyQuaternion(group.quaternion);
        }
        tmpWallBasisZ.addScaledVector(tmpWallU2, -tmpWallBasisZ.dot(tmpWallU2));
        if (tmpWallBasisZ.lengthSq() > 1e-6) {
          tmpPronDir.copy(tmpWallBasisZ).normalize().applyQuaternion(tmpWorldSpineInvQuat);
        }
      }
    }
    tmpQuatForeBaseInv.copy(foreBaseQ).invert();
    tmpPronDir.applyQuaternion(tmpQuatForeBaseInv);
    if (tmpPronDir.x * tmpPronDir.x + tmpPronDir.z * tmpPronDir.z < 0.04) {
      tmpPronDir.set(0, 0, 1).applyQuaternion(group.quaternion).applyQuaternion(tmpWorldSpineInvQuat).applyQuaternion(tmpQuatForeBaseInv);
      if (tmpPronDir.x * tmpPronDir.x + tmpPronDir.z * tmpPronDir.z < 1e-4) {
        return prevPron;
      }
    }
    let raw = Math.atan2(tmpPronDir.x, tmpPronDir.z);
    while (raw - prevPron > Math.PI) raw -= TWO_PI;
    while (raw - prevPron < -Math.PI) raw += TWO_PI;
    return raw;
  }

  function applyArmSlew(
    upperObj: THREE.Group,
    elbowObj: THREE.Group,
    foreObj: THREE.Group,
    prevUpperQ: THREE.Quaternion,
    prevForeQ: THREE.Quaternion,
    prevFlex: number,
    prevPron: number,
    prevValid: boolean,
    shoulderPos: THREE.Vector3,
    ikOut: LimitedTwoBoneIKResult,
    allowSlew: boolean,
    dt: number,
    vinePronActive: boolean,
    vineSide: -1 | 0 | 1 = 0
  ): void {
    let nextPron = 0;
    if (allowSlew && dt > 0 && !contactResetJustHappened && prevValid) {
      const maxStep = MAX_ARM_SLEW_RAD_S * dt;
      const dotU = clamp(Math.abs(prevUpperQ.dot(upperObj.quaternion)), 0, 1);
      const angU = 2 * Math.acos(dotU);
      if (angU > maxStep && angU > 1e-6) {
        tmpQuatSlew.copy(upperObj.quaternion);
        if (prevUpperQ.dot(tmpQuatSlew) < 0) {
          tmpQuatSlew.set(-tmpQuatSlew.x, -tmpQuatSlew.y, -tmpQuatSlew.z, -tmpQuatSlew.w);
        }
        upperObj.quaternion.copy(prevUpperQ).slerp(tmpQuatSlew, maxStep / angU);
      }
      // Always bend elbow by +clampedFlex around UNIT_X for continuous arm basis
      const targetFlex = clamp(ikOut.midFlexionRad, 0, ANATOMICAL_ROM_RAD.elbowFlexMax);
      const clampedFlex = clamp(targetFlex, prevFlex - maxStep, prevFlex + maxStep);
      tmpQuatKneeRel.setFromAxisAngle(UNIT_X, clampedFlex);
      tmpQuatForeBase.multiplyQuaternions(upperObj.quaternion, tmpQuatKneeRel);

      // Recover previous un-pronated base quaternion and slew + cone-clamp foreBaseQ
      const halfNegPrevPron = -prevPron * 0.5;
      tmpQuatPronInv.set(0, Math.sin(halfNegPrevPron), 0, Math.cos(halfNegPrevPron));
      tmpQuatPrevForeBase.multiplyQuaternions(prevForeQ, tmpQuatPronInv);

      const dotF = clamp(Math.abs(tmpQuatPrevForeBase.dot(tmpQuatForeBase)), 0, 1);
      const angF = 2 * Math.acos(dotF);
      if (angF > maxStep && angF > 1e-6) {
        tmpQuatSlew.copy(tmpQuatForeBase);
        if (tmpQuatPrevForeBase.dot(tmpQuatSlew) < 0) {
          tmpQuatSlew.set(-tmpQuatSlew.x, -tmpQuatSlew.y, -tmpQuatSlew.z, -tmpQuatSlew.w);
        }
        tmpQuatForeBase.copy(tmpQuatPrevForeBase).slerp(tmpQuatSlew, maxStep / angF);
      }
      // Keep elbow flexion strictly inside [0, elbowFlexMax] and rate-limited <= maxStep via shortest-arc cone clamp
      tmpLegDir.copy(tmpVecUnitDown).applyQuaternion(upperObj.quaternion).normalize();
      const uxPost = tmpLegDir.x, uyPost = tmpLegDir.y, uzPost = tmpLegDir.z;
      tmpWallU1.set(uxPost, uyPost, uzPost);
      tmpLegDir.copy(tmpVecUnitDown).applyQuaternion(tmpQuatForeBase).normalize();
      const postElbFlex = Math.acos(clamp(uxPost * tmpLegDir.x + uyPost * tmpLegDir.y + uzPost * tmpLegDir.z, -1, 1));
      const maxAllowedFlex = Math.min(ANATOMICAL_ROM_RAD.elbowFlexMax, prevFlex + maxStep);
      const minAllowedFlex = Math.max(0, prevFlex - maxStep);
      const clampedPostFlex = clamp(postElbFlex, minAllowedFlex, maxAllowedFlex);
      if (Math.abs(clampedPostFlex - postElbFlex) > 1e-6) {
        tmpWallBasisX.crossVectors(tmpWallU1, tmpLegDir);
        if (tmpWallBasisX.lengthSq() > 1e-8) {
          tmpWallBasisX.normalize();
          tmpQuatKneeRel.setFromAxisAngle(tmpWallBasisX, clampedPostFlex - postElbFlex);
          tmpQuatForeBase.premultiply(tmpQuatKneeRel);
        }
      }
      // Advance forearm radioulnar pronation within remaining angular budget <= maxStep
      const dirAng = 2 * Math.acos(clamp(Math.abs(tmpQuatPrevForeBase.dot(tmpQuatForeBase)), 0, 1));
      const rem = Math.sqrt(Math.max(0, maxStep * maxStep - dirAng * dirAng)) * 0.92;
      const targetPronRad = computeTargetPron(tmpQuatForeBase, prevPron, vinePronActive, vineSide);
      let deltaPron = clamp(targetPronRad - prevPron, -rem, rem);
      nextPron = prevPron + deltaPron;
      for (let iter = 0; iter < 8; iter++) {
        const hP = nextPron * 0.5;
        tmpQuatPron.set(0, Math.sin(hP), 0, Math.cos(hP));
        tmpQuatForeCand.multiplyQuaternions(tmpQuatForeBase, tmpQuatPron);
        const totalAng = 2 * Math.acos(clamp(Math.abs(prevForeQ.dot(tmpQuatForeCand)), 0, 1));
        if (totalAng <= maxStep) break;
        deltaPron *= 0.5;
        nextPron = prevPron + deltaPron;
        if (iter === 7) {
          nextPron = prevPron;
          const hP0 = nextPron * 0.5;
          tmpQuatPron.set(0, Math.sin(hP0), 0, Math.cos(hP0));
          tmpQuatForeCand.multiplyQuaternions(tmpQuatForeBase, tmpQuatPron);
        }
      }
      foreObj.quaternion.copy(tmpQuatForeCand);
      upperObj.position.copy(shoulderPos);
      tmpLegDir.copy(tmpVecUnitDown).applyQuaternion(upperObj.quaternion).normalize();
      const ux = tmpLegDir.x, uy = tmpLegDir.y, uz = tmpLegDir.z;
      elbowObj.position.set(
        shoulderPos.x + ux * UPPER_ARM_LEN,
        shoulderPos.y + uy * UPPER_ARM_LEN,
        shoulderPos.z + uz * UPPER_ARM_LEN
      );
      foreObj.position.copy(elbowObj.position);
      elbowObj.quaternion.copy(upperObj.quaternion);
      tmpLegDir.copy(tmpVecUnitDown).applyQuaternion(foreObj.quaternion).normalize();
      ikOut.midPos.x = elbowObj.position.x;
      ikOut.midPos.y = elbowObj.position.y;
      ikOut.midPos.z = elbowObj.position.z;
      ikOut.endPos.x = elbowObj.position.x + tmpLegDir.x * FORE_ARM_LEN;
      ikOut.endPos.y = elbowObj.position.y + tmpLegDir.y * FORE_ARM_LEN;
      ikOut.endPos.z = elbowObj.position.z + tmpLegDir.z * FORE_ARM_LEN;
      ikOut.midFlexionRad = clamp(
        Math.acos(clamp(ux * tmpLegDir.x + uy * tmpLegDir.y + uz * tmpLegDir.z, -1, 1)),
        0,
        ANATOMICAL_ROM_RAD.elbowFlexMax
      );
    } else {
      // Non-slew path: apply target pronation directly onto foreObj base quaternion
      nextPron = computeTargetPron(foreObj.quaternion, 0, vinePronActive, vineSide);
      const hP = nextPron * 0.5;
      tmpQuatPron.set(0, Math.sin(hP), 0, Math.cos(hP));
      foreObj.quaternion.multiply(tmpQuatPron);
    }
    prevUpperQ.copy(upperObj.quaternion);
    prevForeQ.copy(foreObj.quaternion);
    sArmSlewOut.elbowFlex = ikOut.midFlexionRad;
    sArmSlewOut.slewValid = true;
    sArmSlewOut.forePron = nextPron;
  }

  function enforceArmContactPlane(
    upperObj: THREE.Group,
    elbowObj: THREE.Group,
    foreObj: THREE.Group,
    prevUpperQ: THREE.Quaternion,
    prevForeQ: THREE.Quaternion,
    shoulderSpinePos: THREE.Vector3,
    ikOut: LimitedTwoBoneIKResult,
    deckY?: number
  ): number {
    const nx = deckY === undefined ? locState.wallNormalX : 0;
    const ny = deckY === undefined ? 0 : 1;
    const nz = deckY === undefined ? locState.wallNormalZ : 0;
    const fy = deckY ?? 0;
    const fx = locState.wallFaceX;
    const fz = locState.wallFaceZ;
    const minElbowDist = 0.072;
    const minHandDist = deckY === undefined ? .027 : .029;
    tmpSpineWorldPos.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
    tmpWallSh.copy(shoulderSpinePos).applyQuaternion(tmpWorldSpineQuat).add(tmpSpineWorldPos);
    tmpWallEl.set(ikOut.midPos.x, ikOut.midPos.y, ikOut.midPos.z).applyQuaternion(tmpWorldSpineQuat).add(tmpSpineWorldPos);
    tmpWallHa.set(ikOut.endPos.x, ikOut.endPos.y, ikOut.endPos.z).applyQuaternion(tmpWorldSpineQuat).add(tmpSpineWorldPos);

    const dSh = (tmpWallSh.x - fx) * nx + (tmpWallSh.y - fy) * ny + (tmpWallSh.z - fz) * nz;
    const dEl = (tmpWallEl.x - fx) * nx + (tmpWallEl.y - fy) * ny + (tmpWallEl.z - fz) * nz;
    const dHa = (tmpWallHa.x - fx) * nx + (tmpWallHa.y - fy) * ny + (tmpWallHa.z - fz) * nz;
    if (dEl >= minElbowDist && dHa >= minHandDist) {
      return ikOut.midFlexionRad;
    }

    const oldElX = tmpWallEl.x;
    const oldElY = tmpWallEl.y;
    const oldElZ = tmpWallEl.z;
    const oldHaX = tmpWallHa.x;
    const oldHaY = tmpWallHa.y;
    const oldHaZ = tmpWallHa.z;

    if (dEl < minElbowDist) {
      tmpWallU1.subVectors(tmpWallEl, tmpWallSh);
      const reqUn = clamp(minElbowDist - dSh, -UPPER_ARM_LEN, UPPER_ARM_LEN);
      const u1n = tmpWallU1.x * nx + tmpWallU1.y * ny + tmpWallU1.z * nz;
      tmpWallU1.x -= nx * u1n;
      tmpWallU1.y -= ny * u1n;
      tmpWallU1.z -= nz * u1n;
      const tangSq = tmpWallU1.lengthSq();
      const tangGoal = Math.sqrt(Math.max(0, UPPER_ARM_LEN * UPPER_ARM_LEN - reqUn * reqUn));
      if (tangSq > 1e-10) {
        tmpWallU1.multiplyScalar(tangGoal / Math.sqrt(tangSq));
      } else {
        tmpWallU1.set(-nz * tangGoal, 0, (nx + ny) * tangGoal);
      }
      tmpWallU1.x += nx * reqUn;
      tmpWallU1.y += ny * reqUn;
      tmpWallU1.z += nz * reqUn;
      tmpWallEl.copy(tmpWallSh).add(tmpWallU1);
    }

    const dElNew = (tmpWallEl.x - fx) * nx + (tmpWallEl.y - fy) * ny + (tmpWallEl.z - fz) * nz;
    const elMoved =
      Math.abs(tmpWallEl.x - oldElX) > 1e-7 ||
      Math.abs(tmpWallEl.y - oldElY) > 1e-7 ||
      Math.abs(tmpWallEl.z - oldElZ) > 1e-7;
    if (elMoved || dHa < minHandDist) {
      tmpWallU2.set(oldHaX - tmpWallEl.x, oldHaY - tmpWallEl.y, oldHaZ - tmpWallEl.z);
      const u2Len = tmpWallU2.length();
      if (u2Len > 1e-6) {
        tmpWallU2.multiplyScalar(FORE_ARM_LEN / u2Len);
      } else {
        tmpWallU2.set(0, -FORE_ARM_LEN, 0);
      }
      const u2n = tmpWallU2.x * nx + tmpWallU2.y * ny + tmpWallU2.z * nz;
      const reqU2n = clamp(minHandDist - dElNew, -FORE_ARM_LEN, FORE_ARM_LEN);
      if (u2n < reqU2n) {
        tmpWallU2.x -= nx * u2n;
        tmpWallU2.y -= ny * u2n;
        tmpWallU2.z -= nz * u2n;
        const tangSq2 = tmpWallU2.lengthSq();
        const tangGoal2 = Math.sqrt(Math.max(0, FORE_ARM_LEN * FORE_ARM_LEN - reqU2n * reqU2n));
        if (tangSq2 > 1e-10) {
          tmpWallU2.multiplyScalar(tangGoal2 / Math.sqrt(tangSq2));
        } else {
          tmpWallU2.set(-nz * tangGoal2, 0, (nx + ny) * tangGoal2);
        }
        tmpWallU2.x += nx * reqU2n;
        tmpWallU2.y += ny * reqU2n;
        tmpWallU2.z += nz * reqU2n;
      }
      tmpWallHa.copy(tmpWallEl).add(tmpWallU2);
    }

    tmpWallElLocal.copy(tmpWallEl).sub(tmpSpineWorldPos).applyQuaternion(tmpWorldSpineInvQuat);
    tmpWallHaLocal.copy(tmpWallHa).sub(tmpSpineWorldPos).applyQuaternion(tmpWorldSpineInvQuat);

    tmpWallBackDir.set(0, 0, 1).applyQuaternion(upperObj.quaternion);
    orientSegment(upperObj, shoulderSpinePos, tmpWallElLocal, tmpWallBackDir);
    tmpWallBackDir.set(0, 0, 1).applyQuaternion(foreObj.quaternion);
    orientSegment(foreObj, tmpWallElLocal, tmpWallHaLocal, tmpWallBackDir);
    elbowObj.position.copy(tmpWallElLocal);
    elbowObj.quaternion.copy(upperObj.quaternion);
    foreObj.position.copy(tmpWallElLocal);

    prevUpperQ.copy(upperObj.quaternion);
    prevForeQ.copy(foreObj.quaternion);
    ikOut.midPos.x = tmpWallElLocal.x;
    ikOut.midPos.y = tmpWallElLocal.y;
    ikOut.midPos.z = tmpWallElLocal.z;
    ikOut.endPos.x = tmpWallHaLocal.x;
    ikOut.endPos.y = tmpWallHaLocal.y;
    ikOut.endPos.z = tmpWallHaLocal.z;
    tmpWallU1.subVectors(tmpWallElLocal, shoulderSpinePos).normalize();
    tmpWallU2.subVectors(tmpWallHaLocal, tmpWallElLocal).normalize();
    ikOut.midFlexionRad = clamp(
      Math.acos(clamp(tmpWallU1.dot(tmpWallU2), -1, 1)),
      0,
      ANATOMICAL_ROM_RAD.elbowFlexMax
    );
    return ikOut.midFlexionRad;
  }

  function clampWristSwingTwist(foreQ: THREE.Quaternion, targetWorldQ: THREE.Quaternion): void {
    tmpQuatForeInv.copy(foreQ).invert();
    tmpQuatWristRel.multiplyQuaternions(tmpQuatForeInv, targetWorldQ);
    // Canonicalize to shortest hemisphere (w >= 0) before swing-twist split
    if (tmpQuatWristRel.w < 0) {
      tmpQuatWristRel.set(-tmpQuatWristRel.x, -tmpQuatWristRel.y, -tmpQuatWristRel.z, -tmpQuatWristRel.w);
    }
    // Forearm bone axis is local +Y (orientSegment sets ikUpAxis = elbow - hand -> +Y).
    const tyRaw = tmpQuatWristRel.y;
    const twRaw = tmpQuatWristRel.w;
    const twistLenSq = tyRaw * tyRaw + twRaw * twRaw;
    if (twistLenSq > 1e-12) {
      const invTwist = 1 / Math.sqrt(twistLenSq);
      let ty = tyRaw * invTwist;
      let tw = twRaw * invTwist;
      if (tw < 0) { ty = -ty; tw = -tw; }
      const twistAngle = 2 * Math.atan2(ty, tw);
      const clampedTwist = clamp(twistAngle, -ANATOMICAL_ROM_RAD.wristTwistMax, ANATOMICAL_ROM_RAD.wristTwistMax);
      const hT = clampedTwist * 0.5;
      tmpQuatTwist.set(0, Math.sin(hT), 0, Math.cos(hT));
    } else {
      tmpQuatTwist.set(0, 0, 0, 1);
    }
    // Extract residual XZ swing in forearm frame: qRel = qTwist * qSwing
    tmpQuatTwistInv.set(0, -tmpQuatTwist.y, 0, tmpQuatTwist.w);
    tmpQuatSwing.multiplyQuaternions(tmpQuatTwistInv, tmpQuatWristRel);
    if (tmpQuatSwing.w < 0) {
      tmpQuatSwing.set(-tmpQuatSwing.x, -tmpQuatSwing.y, -tmpQuatSwing.z, -tmpQuatSwing.w);
    }
    const sLen = Math.hypot(tmpQuatSwing.x, tmpQuatSwing.z);
    if (sLen > 1e-8) {
      const swingAngle = 2 * Math.atan2(sLen, tmpQuatSwing.w);
      const invS = 1 / sLen;
      const rx = clamp(swingAngle * tmpQuatSwing.x * invS, -ANATOMICAL_ROM_RAD.wristExtMax, ANATOMICAL_ROM_RAD.wristFlexMax);
      const rz = clamp(swingAngle * tmpQuatSwing.z * invS, -ANATOMICAL_ROM_RAD.wristDeviationMax, ANATOMICAL_ROM_RAD.wristDeviationMax);
      const cLen = Math.hypot(rx, rz);
      if (cLen > 1e-8) {
        const halfC = cLen * 0.5;
        const sinH = Math.sin(halfC) / cLen;
        tmpQuatSwing.set(rx * sinH, 0, rz * sinH, Math.cos(halfC));
      } else {
        tmpQuatSwing.set(0, 0, 0, 1);
      }
    } else {
      tmpQuatSwing.set(0, 0, 0, 1);
    }
    tmpQuatWristRel.multiplyQuaternions(tmpQuatTwist, tmpQuatSwing);
    targetWorldQ.multiplyQuaternions(foreQ, tmpQuatWristRel);
    if (targetWorldQ.w < 0) {
      targetWorldQ.set(-targetWorldQ.x, -targetWorldQ.y, -targetWorldQ.z, -targetWorldQ.w);
    }
  }

  function handExtentTowardWall(qLocal: THREE.Quaternion, wnx: number, wnz: number): number {
    tmpQuatWorldHand.multiplyQuaternions(tmpWorldSpineQuat, qLocal);
    tmpWallU1.set(0, -1, 0).applyQuaternion(tmpQuatWorldHand);
    tmpWallU2.set(0, 0, 1).applyQuaternion(tmpQuatWorldHand);
    tmpWallBackDir.set(1, 0, 0).applyQuaternion(tmpQuatWorldHand);
    const fingerIn = Math.max(0, -(tmpWallU1.x * wnx + tmpWallU1.z * wnz));
    const zDot = tmpWallU2.x * wnx + tmpWallU2.z * wnz;
    const xAbs = Math.abs(tmpWallBackDir.x * wnx + tmpWallBackDir.z * wnz);
    const palmOrBack = zDot < 0 ? 0.024 * -zDot : 0.027 * zDot;
    return 0.156 * fingerIn + 0.076 * xAbs + palmOrBack;
  }

  function applyClampedWrist(
    handGroup: THREE.Group,
    foreGroup: THREE.Group,
    handPos: IkVec3,
    handRot: THREE.Vector3,
    prevHandQ: THREE.Quaternion,
    prevHandRelQ: THREE.Quaternion,
    prevValid: boolean,
    useWorldWallOrient: boolean,
    useWorldPalmDown: boolean,
    vineGripSide: -1 | 0 | 1,
    dt: number,
    useWallPlane: boolean,
    palmPressure: number
  ): boolean {
    handGroup.position.set(handPos.x, handPos.y, handPos.z);
    if (useWorldWallOrient) {
      // Orient palm (-Z) flush into -wallNormal and pitch fingers (-Y) upward ~67 deg along wallDir,
      // placing both articulated thumbs forward & slightly up along wallDir.
      tmpWallBasisZ.set(locState.wallNormalX, 0, locState.wallNormalZ);
      tmpWallBasisY.set(-locState.wallDirX * 0.38, -0.925, -locState.wallDirZ * 0.38);
      tmpWallBasisY.addScaledVector(tmpWallBasisZ, -tmpWallBasisY.dot(tmpWallBasisZ));
      if (tmpWallBasisY.lengthSq() < 1e-6) {
        tmpWallBasisY.set(0, -1, 0).addScaledVector(tmpWallBasisZ, tmpWallBasisZ.y);
      }
      tmpWallBasisY.normalize();
      tmpWallBasisX.crossVectors(tmpWallBasisY, tmpWallBasisZ).normalize();
      ikBasisMat.makeBasis(tmpWallBasisX, tmpWallBasisY, tmpWallBasisZ);
      tmpQuatWorldHand.setFromRotationMatrix(ikBasisMat);
      tmpQuatTargetH.multiplyQuaternions(tmpWorldSpineInvQuat, tmpQuatWorldHand);
      tmpQuatWallGoal.copy(tmpQuatTargetH);
    } else if (vineGripSide !== 0) {
      // Hand local axes: fingers -Y, palm -Z, left thumb -X, right thumb +X.
      // Set X = vineGripSide * ropeU so BOTH left (-X) and right (+X) thumbs point +ropeU (UP).
      tmpWallU2.set(0, 1, 0);
      if (locState.hasHandTargetL && locState.hasHandTargetR) {
        const rdx = locState.handTargetR.x - locState.handTargetL.x;
        const rdy = locState.handTargetR.y - locState.handTargetL.y;
        const rdz = locState.handTargetR.z - locState.handTargetL.z;
        tmpWallU1.set(1, 0, 0).applyQuaternion(group.quaternion);
        const latProj = rdx * tmpWallU1.x + rdz * tmpWallU1.z;
        tmpWallU2.set(rdx - tmpWallU1.x * latProj, rdy, rdz - tmpWallU1.z * latProj);
        if (tmpWallU2.lengthSq() > 1e-6) {
          tmpWallU2.normalize();
        } else {
          tmpWallU2.set(0, 1, 0);
        }
      }
      // Smoothly blend circumferential hammer grip (pullT=0: theta>=0, radial thumb +ropeU, dorsal 0.50/0.866)
      // into overhead pull grip (pullT=1: theta<=-0.55, fingers -Y along +ropeU, dorsal 0.88/0.475) so forward-tilted
      // rope never slams wrist deviation into ±30°.
      tmpWallBackDir.set(1, 0, 0).applyQuaternion(group.quaternion);
      tmpPronDir.set(0, 0, -1).applyQuaternion(group.quaternion);
      const pullT = smoothstep01(tmpWallU2.dot(tmpPronDir) / 0.25);
      const backW = 0.5 + (0.88 - 0.5) * pullT;
      const rightW = 0.866 + (0.475 - 0.866) * pullT;
      tmpWallBasisZ.crossVectors(tmpWallBackDir, tmpWallU2);
      if (tmpWallBasisZ.lengthSq() < 1e-6) {
        tmpWallBasisZ.set(0, 0, 1).applyQuaternion(group.quaternion);
      } else {
        tmpWallBasisZ.normalize();
      }
      tmpWallBasisZ.multiplyScalar(backW).addScaledVector(tmpWallBackDir, vineGripSide * rightW);
      tmpWallBasisZ.addScaledVector(tmpWallU2, -tmpWallBasisZ.dot(tmpWallU2));
      if (tmpWallBasisZ.lengthSq() < 1e-6) {
        tmpWallBasisZ.set(0, 0, 1).applyQuaternion(group.quaternion);
        tmpWallBasisZ.addScaledVector(tmpWallU2, -tmpWallBasisZ.dot(tmpWallU2));
      }
      tmpWallBasisZ.normalize();
      tmpWallU1.copy(tmpWallU2).multiplyScalar(vineGripSide);
      tmpWallBackDir.crossVectors(tmpWallBasisZ, tmpWallU1).normalize();
      const wrapAng = vineGripSide * pullT * (Math.PI * 0.5);
      const cWrap = Math.cos(wrapAng);
      const sWrap = Math.sin(wrapAng);
      tmpWallBasisX.copy(tmpWallU1).multiplyScalar(cWrap).addScaledVector(tmpWallBackDir, sWrap).normalize();
      tmpWallBasisY.crossVectors(tmpWallBasisZ, tmpWallBasisX).normalize();
      ikBasisMat.makeBasis(tmpWallBasisX, tmpWallBasisY, tmpWallBasisZ);
      tmpQuatWorldHand.setFromRotationMatrix(ikBasisMat);
      tmpQuatTargetH.multiplyQuaternions(tmpWorldSpineInvQuat, tmpQuatWorldHand);
    } else if (useWorldPalmDown) {
      // World palm-down (-Z -> -Y, fingers -Y -> pilot forward) for speed_vault / kong_vault rail plant & pre-reach
      tmpWallBasisZ.set(0, 1, 0);
      tmpWallBasisY.set(0, 0, 1).applyQuaternion(group.quaternion);
      tmpWallBasisY.y = 0;
      if (tmpWallBasisY.lengthSq() < 1e-6) tmpWallBasisY.set(0, 0, 1);
      tmpWallBasisY.normalize();
      tmpWallBasisX.crossVectors(tmpWallBasisY, tmpWallBasisZ).normalize();
      ikBasisMat.makeBasis(tmpWallBasisX, tmpWallBasisY, tmpWallBasisZ);
      tmpQuatWorldHand.setFromRotationMatrix(ikBasisMat);
      tmpQuatTargetH.multiplyQuaternions(tmpWorldSpineInvQuat, tmpQuatWorldHand);
      tmpQuatWallGoal.copy(tmpQuatTargetH);
    } else {
      tmpEuler.set(handRot.x, handRot.y, handRot.z, 'YXZ');
      tmpQuatTargetH.setFromEuler(tmpEuler);
    }
    clampWristSwingTwist(foreGroup.quaternion, tmpQuatTargetH);

    // Per-frame slerp angular velocity limiter (<= 18.0 rad/s target, hard <= 23.2 rad/s
    // convex forearm-transport fallback so forearm slew never drags wrist past 24 rad/s)
    if (dt > 0 && !contactResetJustHappened && prevValid) {
      const maxStep = MAX_WRIST_SLEW_RAD_S * dt;
      const dotH = clamp(Math.abs(prevHandQ.dot(tmpQuatTargetH)), 0, 1);
      const angH = 2 * Math.acos(dotH);
      if (angH > maxStep && angH > 1e-6) {
        if (prevHandQ.dot(tmpQuatTargetH) < 0) {
          tmpQuatTargetH.set(-tmpQuatTargetH.x, -tmpQuatTargetH.y, -tmpQuatTargetH.z, -tmpQuatTargetH.w);
        }
        tmpQuatSlew.copy(tmpQuatTargetH);
        tmpQuatTargetH.copy(prevHandQ).slerp(tmpQuatSlew, maxStep / angH);
        // Re-clamp against live forearm ROM so slerp lag never violates wrist limits
        clampWristSwingTwist(foreGroup.quaternion, tmpQuatTargetH);
      }
      const hardStep = 23.2 * dt;
      const dotHard = clamp(Math.abs(prevHandQ.dot(tmpQuatTargetH)), 0, 1);
      if (2 * Math.acos(dotHard) > hardStep) {
        tmpQuatSlew.multiplyQuaternions(foreGroup.quaternion, prevHandRelQ);
        if (prevHandQ.dot(tmpQuatSlew) < 0) {
          tmpQuatSlew.set(-tmpQuatSlew.x, -tmpQuatSlew.y, -tmpQuatSlew.z, -tmpQuatSlew.w);
        }
        if (tmpQuatSlew.dot(tmpQuatTargetH) < 0) {
          tmpQuatTargetH.set(-tmpQuatTargetH.x, -tmpQuatTargetH.y, -tmpQuatTargetH.z, -tmpQuatTargetH.w);
        }
        const angTr = 2 * Math.acos(clamp(Math.abs(prevHandQ.dot(tmpQuatSlew)), 0, 1));
        const rem = Math.max(0, hardStep - angTr);
        const angSeg = 2 * Math.acos(clamp(Math.abs(tmpQuatSlew.dot(tmpQuatTargetH)), 0, 1));
        if (angSeg > 1e-6 && rem > 0) {
          tmpQuatTargetH.copy(tmpQuatSlew).slerp(tmpQuatTargetH, Math.min(1, rem / angSeg));
          clampWristSwingTwist(foreGroup.quaternion, tmpQuatTargetH);
          if (2 * Math.acos(clamp(Math.abs(prevHandQ.dot(tmpQuatTargetH)), 0, 1)) > hardStep) {
            tmpQuatTargetH.copy(tmpQuatSlew);
          }
        } else {
          tmpQuatTargetH.copy(tmpQuatSlew);
        }
      }
    }
    // Transfer load to the flat of the glove as the palm meets the deck.
    // The palm plane takes precedence over the free wrist swing during contact.
    if (useWorldPalmDown && palmPressure > 0) tmpQuatTargetH.slerp(tmpQuatWallGoal, palmPressure);
    if (useWorldWallOrient && useWallPlane) {
      const wnx = locState.wallNormalX;
      const wnz = locState.wallNormalZ;
      tmpSpineWorldPos.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
      tmpWallHa.set(handPos.x, handPos.y, handPos.z).applyQuaternion(tmpWorldSpineQuat).add(tmpSpineWorldPos);
      const dWrist = (tmpWallHa.x - locState.wallFaceX) * wnx + (tmpWallHa.z - locState.wallFaceZ) * wnz;
      if (dWrist - handExtentTowardWall(tmpQuatTargetH, wnx, wnz) < 0.001) {
        tmpQuatSlew.copy(tmpQuatTargetH);
        if (tmpQuatSlew.dot(tmpQuatWallGoal) < 0) {
          tmpQuatWallGoal.set(-tmpQuatWallGoal.x, -tmpQuatWallGoal.y, -tmpQuatWallGoal.z, -tmpQuatWallGoal.w);
        }
        let lo = 0;
        let hi = 1;
        for (let it = 0; it < 6; it++) {
          const mid = (lo + hi) * 0.5;
          tmpQuatTargetH.copy(tmpQuatSlew).slerp(tmpQuatWallGoal, mid);
          if (dWrist - handExtentTowardWall(tmpQuatTargetH, wnx, wnz) >= 0.001) {
            hi = mid;
          } else {
            lo = mid;
          }
        }
        tmpQuatTargetH.copy(tmpQuatSlew).slerp(tmpQuatWallGoal, hi);
      }
    }
    tmpQuatForeInv.copy(foreGroup.quaternion).invert();
    prevHandRelQ.multiplyQuaternions(tmpQuatForeInv, tmpQuatTargetH);
    handGroup.quaternion.copy(tmpQuatTargetH);
    handGroup.rotation.order = 'YXZ';
    handGroup.rotation.setFromQuaternion(tmpQuatTargetH, 'YXZ');
    prevHandQ.copy(tmpQuatTargetH);
    return true;
  }

  // Rope catches stack the hands vertically. Flat vaults and ledge
  // reaches keep their own body angle, even when airborne.
  function vineReachWeight(): number {
    if (!locState.active || locState.grounded ||
        !locState.hasHandTargetL || !locState.hasHandTargetR ||
        locState.handTargetR.y - locState.handTargetL.y < .08) return 0;
    // Start opening the chest just before the hand IK takes over at .05.
    return smoothstep01(Math.min(locState.handLockL, locState.handLockR) / .044);
  }

  function applyFirstPersonShoulderPullback(
    sh: THREE.Vector3,
    side: -1 | 1,
    handTarget: THREE.Vector3,
    recess: number,
    maxSpanSq: number,
    pose: Pilot3DPoseKind
  ): void {
    let dx: number;
    let dy: number;
    let dz: number;
    const gripX = side * .048;
    const gripY = -(.134 + .04 * recess);
    if (pose === 'vine_swing') {
      dx = gripX;
      dy = gripY;
      dz = 0;
    } else if (pose === 'vaulting') {
      const fwdReach = clamp(-handTarget.z / 0.45, 0, 1);
      dx = side * (0.018 + 0.016 * Math.max(recess, fwdReach)) * recess;
      dy = -(0.028 + 0.026 * recess) * recess;
      dz = (0.055 + 0.024 * Math.max(recess, fwdReach)) * recess;
    } else if (pose === 'hoverboard_stance') {
      const fwdReach = clamp(-handTarget.z / 0.45, 0, 1);
      dx = side * (0.014 + 0.012 * Math.max(recess, fwdReach));
      dy = -(0.088 + 0.032 * recess);
      dz = 0.136 + 0.028 * Math.max(recess, fwdReach);
    } else {
      // Base rearward pullback (+0.078..+0.102m) + lookdown recess & forward reach bias
      const fwdReach = clamp(-handTarget.z / 0.45, 0, 1);
      dx = side * (0.018 + 0.016 * Math.max(recess, fwdReach));
      dy = -(0.056 + 0.026 * recess);
      dz = 0.078 + 0.024 * Math.max(recess, fwdReach);
    }

    if (pose === 'airborne_fall') {
      dx = lerp(firstPersonMode ? dx : 0, gripX, vineEyeBlend);
      dy = lerp(firstPersonMode ? dy : 0, gripY, vineEyeBlend);
      dz *= firstPersonMode ? 1 - vineEyeBlend : 0;
    }
    // Clamp scale t ∈ [0, 1] along (dx, dy, dz) so dist(sh + t * d, handTarget) <= 0.96 * (L1 + L2)
    const vx = sh.x - handTarget.x;
    const vy = sh.y - handTarget.y;
    const vz = sh.z - handTarget.z;
    const c = vx * vx + vy * vy + vz * vz - maxSpanSq;
    if (c >= 0) return;
    const a = dx * dx + dy * dy + dz * dz;
    if (a <= 1e-12) return;
    const b = vx * dx + vy * dy + vz * dz;
    const disc = b * b - a * c;
    const t = disc > 0 ? clamp((-b + Math.sqrt(disc)) / a, 0, 1) : 0;
    sh.x += dx * t;
    sh.y += dy * t;
    sh.z += dz * t;
  }

  function applyPoseAndKinematics(pose: Pilot3DPoseKind, params: Pilot3DPoseParams, dt: number): void {
    const mantle = pose === 'mantling' && params.mantlePhase !== undefined;
    const plant = pose === 'vaulting' || mantle;
    // True 2-segment lumbar + thoracic spine split (zero per-frame alloc)
    sSpineAngles.pitch = currentPose.spineRot.x;
    sSpineAngles.yaw = currentPose.spineRot.y;
    sSpineAngles.roll = currentPose.spineRot.z;
    splitSpineCounterRotation(
      spineSplit,
      sSpineAngles,
      currentPose.pelvisRot.y
    );

    const targetSlopePitch = slopeHasDrop ? slopePelvisPitch : 0;
    const targetSlopeRoll = slopeHasDrop ? slopePelvisRoll : 0;
    let effSlopePitch = targetSlopePitch;
    let effSlopeRoll = targetSlopeRoll;
    if (dt > 0) {
      const maxSlopeTiltStep = 0.8 * dt;
      effSlopePitch = clamp(
        targetSlopePitch,
        prevSlopePelvisPitch - maxSlopeTiltStep,
        prevSlopePelvisPitch + maxSlopeTiltStep
      );
      effSlopeRoll = clamp(
        targetSlopeRoll,
        prevSlopePelvisRoll - maxSlopeTiltStep,
        prevSlopePelvisRoll + maxSlopeTiltStep
      );
    }
    prevSlopePelvisPitch = effSlopePitch;
    prevSlopePelvisRoll = effSlopeRoll;

    pelvisPivot.rotation.order = 'YXZ';
    pelvisPivot.rotation.set(
      currentPose.pelvisRot.x + effSlopePitch,
      currentPose.pelvisRot.y,
      currentPose.pelvisRot.z + effSlopeRoll
    );
    tmpEuler.set(pelvisPivot.rotation.x, pelvisPivot.rotation.y, pelvisPivot.rotation.z, 'YXZ');
    tmpQuatPelvis.setFromEuler(tmpEuler);
    if (dt > 0 && !contactResetJustHappened && prevFinalPelvisValid && pose !== 'skill_roll') {
      const maxPelAngStep = 22.0 * dt;
      const dotP = clamp(Math.abs(prevFinalPelvisQ.dot(tmpQuatPelvis)), 0, 1);
      const angP = 2 * Math.acos(dotP);
      if (angP > maxPelAngStep && angP > 1e-6) {
        if (prevFinalPelvisQ.dot(tmpQuatPelvis) < 0) {
          tmpQuatPelvis.set(-tmpQuatPelvis.x, -tmpQuatPelvis.y, -tmpQuatPelvis.z, -tmpQuatPelvis.w);
        }
        tmpQuatSlew.copy(tmpQuatPelvis);
        tmpQuatPelvis.copy(prevFinalPelvisQ).slerp(tmpQuatSlew, maxPelAngStep / angP);
        pelvisPivot.quaternion.copy(tmpQuatPelvis);
        pelvisPivot.rotation.setFromQuaternion(tmpQuatPelvis, 'YXZ');
      }
    }

    // Reach-triangle pelvis lowering & downhill Z shift stored as post-blend offsets so cyclic-gait
    // exits (e.g. -20°/0° sprint -> standing_idle/sliding/airborne_fall) never snap pelvis position.
    const isCyclic = isCyclicGaitPose(pose);
    const applyReachLower =
      pose !== 'seated' &&
      pose !== 'windsurf_stance' &&
      pose !== 'hoverboard_stance' &&
      pose !== 'swimming' &&
      pose !== 'airborne_fall' &&
      pose !== 'vine_swing' &&
      pose !== 'sliding' &&
      pose !== 'skill_roll' &&
      !plant;
    const basePelvisY = slopeHasDrop
      ? Math.min(currentPose.pelvisPos.y, slopePelvisY)
      : currentPose.pelvisPos.y;
    const effReach = (THIGH_LEN + SHIN_LEN) * (pose === 'sprinting' && locState.slopeDeg <= 5 ? 0.942 : isCyclic ? 0.955 : 0.982);
    const effReachSq = effReach * effReach;

    let rawCyclicPelvisY = basePelvisY;
    let targetPelvisZOffset = 0;
    if (applyReachLower && isCyclic) {
      // Keep cyclic gait CoM smoothly seated inside the active stride reach envelope (no heel-strike drop snap or low-g straight-leg spike)
      const gScale = locState.surfaceGravity < 9.81 ? clamp(Math.sqrt(9.81 / Math.max(4, locState.surfaceGravity)), 1, 1.35) : 1;
      const lowGFactor = locState.surfaceGravity < 8.5 ? clamp((8.5 - locState.surfaceGravity) / 2.9, 0, 1) : 0;
      const sprintRamp = smoothstep01((locState.forwardSpeedMps - 5.6) / 1.6);
      const avgNz = 0.5 * (sLocalNormalL.z + sLocalNormalR.z);
      const avgNy = Math.max(0.35, 0.5 * (sLocalNormalL.y + sLocalNormalR.y));
      const downhillGrade =
        locState.hasFootNormalL && locState.hasFootNormalR
          ? clamp(-avgNz / avgNy, 0, 0.7)
          : 0;
      const uphillGrade =
        locState.hasFootNormalL && locState.hasFootNormalR
          ? clamp(avgNz / avgNy, 0, 0.7)
          : 0;
      const slopeNorm = clamp(
        Math.max(Math.abs(locState.slopeDeg) / 20, Math.max(downhillGrade, uphillGrade) / 0.36397),
        0,
        1
      );
      const isDownhill = downhillGrade > 0.01;
      // Couple low-g crouch with slope grade: on uphill preserve low-g reach margin, on downhill avoid double-stacking into squat whip (omega = v / r)
      const slopeAtten = isDownhill ? 1 - slopeNorm * 0.85 : 1.0;
      const lowGCrouch =
        pose === 'sprinting'
          ? lowGFactor * lerp(0.085, 0.148, sprintRamp) * slopeAtten
          : pose === 'jogging'
            ? lowGFactor * 0.085 * slopeAtten
            : 0;
      const slopeSprintDrop =
        pose === 'sprinting' && locState.slopeDeg > 5
          ? clamp((locState.slopeDeg - 5) / 20, 0, 1) * 0.135 * sprintRamp
          : 0;
      const slopeGScale = isDownhill ? gScale : lerp(gScale, Math.min(gScale, 1.0), slopeNorm);
      const leadReachSpan = clamp(0.36 * slopeGScale, 0.34, 0.52);
      const envHalfSpan = clamp(0.32 * slopeGScale, 0.28, 0.5);
      const slopeDrop = slopeSprintDrop + downhillGrade * leadReachSpan;
      const envMaxY =
        ANKLE_HEIGHT +
        Math.sqrt(Math.max(0.04, effReachSq - envHalfSpan * envHalfSpan)) -
        Math.max(lowGCrouch, slopeDrop);
      if (envMaxY < rawCyclicPelvisY) rawCyclicPelvisY = envMaxY;
      if (downhillGrade > 0) {
        // Shift pelvis forward over mid-stance along the downhill slope normal (balanced minimax between touchdown shin and toe-off knee/thigh)
        const invNorm = 1 / Math.hypot(avgNy, avgNz);
        const downhillSin = clamp(-avgNz * invNorm, 0, 0.55);
        const lowGLeadGain = 1.12 + lowGFactor * sprintRamp * 0.39;
        const basePelZ =
          -downhillSin * Math.max(0, rawCyclicPelvisY) * lowGLeadGain -
          currentPose.pelvisPos.z * lowGFactor * slopeNorm * sprintRamp;
        // Subtle stance-phase slope-parallel hip compliance balances touchdown shin & toe-off knee at ~9.8 m/s downhill low-g sprints
        let wSum = 0;
        let zSum = 0;
        if (locState.hasFootContactL && locState.footLockL > 0.01) {
          const wL = smoothstep01((locState.footLockL - 0.01) / 0.44);
          wSum += wL;
          zSum += wL * clamp(currentPose.leftFootPos.z - basePelZ, -0.36, 0.36);
        }
        if (locState.hasFootContactR && locState.footLockR > 0.01) {
          const wR = smoothstep01((locState.footLockR - 0.01) / 0.44);
          wSum += wR;
          zSum += wR * clamp(currentPose.rightFootPos.z - basePelZ, -0.36, 0.36);
        }
        const stanceFollowZ =
          wSum > 1e-4 ? (zSum / wSum) * Math.min(1, wSum) * (0.12 * slopeNorm * sprintRamp) : 0;
        targetPelvisZOffset = basePelZ + stanceFollowZ;
        rawCyclicPelvisY = Math.max(0.45, rawCyclicPelvisY - stanceFollowZ * downhillGrade);
      } else if (uphillGrade > 0) {
        // Shift pelvis subtly aft on uphill low-g gaits (incl. sprint ramp-up) so wide toe-off strides stay bent well clear of straight-leg knee whip
        const invNorm = 1 / Math.hypot(avgNy, avgNz);
        const uphillSin = clamp(avgNz * invNorm, 0, 0.55);
        const uphillGain = (0.22 + lowGFactor * 0.40) * sprintRamp;
        targetPelvisZOffset = uphillSin * Math.max(0, rawCyclicPelvisY) * uphillGain;
      }
    }

    const isRunningGait =
      pose === 'walking' || pose === 'jogging' || pose === 'sprinting' || pose === 'wading';
    let pelvisZOffset = targetPelvisZOffset;
    if (dt > 0) {
      const maxPelZStep = (isRunningGait ? 1.8 : 0.90) * dt;
      pelvisZOffset = clamp(
        targetPelvisZOffset,
        prevPelvisZOffset - maxPelZStep,
        prevPelvisZOffset + maxPelZStep
      );
    }
    let solvedPelvisZ = currentPose.pelvisPos.z + pelvisZOffset;

    let minReachY = rawCyclicPelvisY;
    let minFloorPelvisY = Math.min(currentPose.leftFootPos.y, currentPose.rightFootPos.y) + 0.255;
    let targetReachYOffset = 0;
    if (applyReachLower) {
      tmpHipOffL.set(-HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis);
      tmpHipOffR.set(HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis);
      const reachWL = locState.active
        ? pinFootL.isPinned
          ? 1
          : locState.hasFootContactL && locState.footLockL > 0.01
            ? smoothstep01((locState.footLockL - 0.01) / 0.44)
            : 0
        : isCyclic || pose === 'standing_idle'
          ? 1
          : 0;
      const reachWR = locState.active
        ? pinFootR.isPinned
          ? 1
          : locState.hasFootContactR && locState.footLockR > 0.01
            ? smoothstep01((locState.footLockR - 0.01) / 0.44)
            : 0
        : isCyclic || pose === 'standing_idle'
          ? 1
          : 0;
      minReachY = rawCyclicPelvisY;
      if (reachWL > 0) {
        const dxL = currentPose.leftFootPos.x - (currentPose.pelvisPos.x + tmpHipOffL.x);
        const dzL = currentPose.leftFootPos.z - (solvedPelvisZ + tmpHipOffL.z);
        const hSqL = dxL * dxL + dzL * dzL;
        const maxYL =
          currentPose.leftFootPos.y -
          tmpHipOffL.y +
          (hSqL < effReachSq ? Math.sqrt(effReachSq - hSqL) : 0);
        const effMaxYL = reachWL >= 1 ? maxYL : lerp(rawCyclicPelvisY, maxYL, reachWL);
        if (effMaxYL < minReachY) minReachY = effMaxYL;
      }
      if (reachWR > 0) {
        const dxR = currentPose.rightFootPos.x - (currentPose.pelvisPos.x + tmpHipOffR.x);
        const dzR = currentPose.rightFootPos.z - (solvedPelvisZ + tmpHipOffR.z);
        const hSqR = dxR * dxR + dzR * dzR;
        const maxYR =
          currentPose.rightFootPos.y -
          tmpHipOffR.y +
          (hSqR < effReachSq ? Math.sqrt(effReachSq - hSqR) : 0);
        const effMaxYR = reachWR >= 1 ? maxYR : lerp(rawCyclicPelvisY, maxYR, reachWR);
        if (effMaxYR < minReachY) minReachY = effMaxYR;
      }
      let rawPelvisY = minReachY;
      // Smooth pelvis vertical ascent/descent during cyclic gaits (incl. slopes) while strictly respecting max reach
      if (isCyclic && dt > 0) {
        const maxPelStep = 0.65 * dt;
        const blendedY = clamp(rawPelvisY, prevPelvisY - maxPelStep, prevPelvisY + maxPelStep);
        // Never rise above strict physical leg reach (prevents floating stance feet)
        rawPelvisY = Math.min(blendedY, minReachY);
      }
      // Keep pelvis strictly above minimum 145-deg flexed leg length (~0.247 m) so stance boots never sink
      if (rawPelvisY < minFloorPelvisY) rawPelvisY = minFloorPelvisY;
      targetReachYOffset = rawPelvisY - currentPose.pelvisPos.y;
    }

    let reachYOffset = targetReachYOffset;
    // An airborne vault already limits the pelvis in world space. A second
    // slow release of the prior foot pin would pull the hip through the rail.
    if (dt > 0 && !(pose === 'vaulting' && params.vaultPhase !== undefined)) {
      const maxReachYStep = (isCyclic ? 0.65 : 0.90) * dt;
      reachYOffset = clamp(
        targetReachYOffset,
        prevReachYOffset - maxReachYStep,
        prevReachYOffset + maxReachYStep
      );
      const max2DStep = (isRunningGait ? 2.0 : 1.15) * dt;
      const dY = reachYOffset - prevReachYOffset;
      const dZ = pelvisZOffset - prevPelvisZOffset;
      const stepNorm = Math.hypot(dY, dZ);
      if (stepNorm > max2DStep && stepNorm > 1e-8) {
        const scale = max2DStep / stepNorm;
        reachYOffset = prevReachYOffset + dY * scale;
        pelvisZOffset = prevPelvisZOffset + dZ * scale;
      }
    }
    solvedPelvisZ = currentPose.pelvisPos.z + pelvisZOffset;
    let solvedPelvisY = currentPose.pelvisPos.y + reachYOffset;
    if (applyReachLower) {
      // Re-verify reach against final (possibly 2D-clamped) solvedPelvisZ so stance boots never float or sink
      const reachWL = locState.active
        ? pinFootL.isPinned
          ? 1
          : locState.hasFootContactL && locState.footLockL > 0.01
            ? smoothstep01((locState.footLockL - 0.01) / 0.44)
            : 0
        : isCyclic || pose === 'standing_idle'
          ? 1
          : 0;
      const reachWR = locState.active
        ? pinFootR.isPinned
          ? 1
          : locState.hasFootContactR && locState.footLockR > 0.01
            ? smoothstep01((locState.footLockR - 0.01) / 0.44)
            : 0
        : isCyclic || pose === 'standing_idle'
          ? 1
          : 0;
      let finalMinReachY = rawCyclicPelvisY;
      if (reachWL > 0) {
        const dxL = currentPose.leftFootPos.x - (currentPose.pelvisPos.x + tmpHipOffL.x);
        const dzL = currentPose.leftFootPos.z - (solvedPelvisZ + tmpHipOffL.z);
        const hSqL = dxL * dxL + dzL * dzL;
        const maxYL =
          currentPose.leftFootPos.y -
          tmpHipOffL.y +
          (hSqL < effReachSq ? Math.sqrt(effReachSq - hSqL) : 0);
        const effMaxYL = reachWL >= 1 ? maxYL : lerp(rawCyclicPelvisY, maxYL, reachWL);
        if (effMaxYL < finalMinReachY) finalMinReachY = effMaxYL;
      }
      if (reachWR > 0) {
        const dxR = currentPose.rightFootPos.x - (currentPose.pelvisPos.x + tmpHipOffR.x);
        const dzR = currentPose.rightFootPos.z - (solvedPelvisZ + tmpHipOffR.z);
        const hSqR = dxR * dxR + dzR * dzR;
        const maxYR =
          currentPose.rightFootPos.y -
          tmpHipOffR.y +
          (hSqR < effReachSq ? Math.sqrt(effReachSq - hSqR) : 0);
        const effMaxYR = reachWR >= 1 ? maxYR : lerp(rawCyclicPelvisY, maxYR, reachWR);
        if (effMaxYR < finalMinReachY) finalMinReachY = effMaxYR;
      }
      if (solvedPelvisY > finalMinReachY) solvedPelvisY = finalMinReachY;
      if (solvedPelvisY < minFloorPelvisY) solvedPelvisY = minFloorPelvisY;
      reachYOffset = solvedPelvisY - currentPose.pelvisPos.y;
    } else if ((pose === 'sliding' || pose === 'skill_roll') && solvedPelvisY < 0.22) {
      // Keep lingering negative reachYOffset from pushing sliding/rolling pelvis below deck surface
      solvedPelvisY = 0.22;
      reachYOffset = solvedPelvisY - currentPose.pelvisPos.y;
    }
    let finalPelX = currentPose.pelvisPos.x;
    let finalPelY = solvedPelvisY;
    let finalPelZ = solvedPelvisZ;
    const isPelvisExitClamped =
      pose === 'sliding' ||
      pose === 'standing_idle' ||
      pose === 'airborne_fall' ||
      pose === 'crouching' ||
      plant;
    if (
      dt > 0 &&
      !contactResetJustHappened &&
      prevFinalPelvisValid &&
      isPelvisExitClamped
    ) {
      if (pose === 'sliding') {
        // Let the lead knee clear the planted leg before dropping the hips.
        // This starts at the rendered height, including the last stride's bob.
        if (slideAge <= 0.10) {
          finalPelY = lerp(slideStartY, 0.22, smoothstep01((slideAge - 0.023) / 0.077));
        }
        const maxHorizStep = 2.4 * dt;
        const dX = finalPelX - prevFinalPelvisPos.x;
        const dZ = finalPelZ - prevFinalPelvisPos.z;
        const hDist = Math.hypot(dX, dZ);
        if (hDist > maxHorizStep && hDist > 1e-8) {
          const scale = maxHorizStep / hDist;
          finalPelX = prevFinalPelvisPos.x + dX * scale;
          finalPelZ = prevFinalPelvisPos.z + dZ * scale;
        }
      } else if (plant) {
        const maxPel3DStep = (mantle ? 5.5 : params.vaultPhase !== undefined
          ? (params.vaultStyle === 'kong_vault' ? 7.2 : 4.25) : 2.25) * dt;
        const targetWorldY = finalPelY + group.position.y;
        tmpPelvisDelta.set(
          finalPelX - prevFinalPelvisPos.x,
          targetWorldY - prevFinalPelvisWorldY,
          finalPelZ - prevFinalPelvisPos.z
        );
        const pelDist = tmpPelvisDelta.length();
        if (pelDist > maxPel3DStep && pelDist > 1e-8) {
          const scale = maxPel3DStep / pelDist;
          finalPelX = prevFinalPelvisPos.x + tmpPelvisDelta.x * scale;
          finalPelY = prevFinalPelvisWorldY + tmpPelvisDelta.y * scale - group.position.y;
          finalPelZ = prevFinalPelvisPos.z + tmpPelvisDelta.z * scale;
        }
        if (finalPelY < 0.25) finalPelY = 0.25;
      } else {
        const maxPel3DStep = 2.4 * dt;
        tmpPelvisDelta.set(
          finalPelX - prevFinalPelvisPos.x,
          finalPelY - prevFinalPelvisPos.y,
          finalPelZ - prevFinalPelvisPos.z
        );
        const pelDist = tmpPelvisDelta.length();
        if (pelDist > maxPel3DStep && pelDist > 1e-8) {
          const scale = maxPel3DStep / pelDist;
          finalPelX = prevFinalPelvisPos.x + tmpPelvisDelta.x * scale;
          finalPelY = prevFinalPelvisPos.y + tmpPelvisDelta.y * scale;
          finalPelZ = prevFinalPelvisPos.z + tmpPelvisDelta.z * scale;
        }
      }
    }
    prevPelvisY = finalPelY;
    prevReachYOffset = finalPelY - currentPose.pelvisPos.y;
    prevPelvisZOffset = finalPelZ - currentPose.pelvisPos.z;

    pelvisPivot.position.set(finalPelX, finalPelY, finalPelZ);
    prevFinalPelvisPos.set(finalPelX, finalPelY, finalPelZ);
    prevFinalPelvisWorldY = finalPelY + group.position.y;
    prevFinalPelvisQ.copy(tmpQuatPelvis);
    prevFinalPelvisValid = true;

    lumbarPivot.rotation.order = 'YXZ';
    thoracicPivot.rotation.order = 'YXZ';
    spinePivot.rotation.set(0, 0, 0);
    // Apply differential lumbar/thoracic spine split; allow full pitch range on swimming/roll, clamp sliding strictly to anatomical ROM
    if (pose === 'swimming' || pose === 'skill_roll') {
      lumbarPivot.rotation.set(
        currentPose.spineRot.x * 0.35,
        currentPose.spineRot.y * 0.24,
        currentPose.spineRot.z * 0.45
      );
      thoracicPivot.rotation.set(
        currentPose.spineRot.x * 0.65,
        currentPose.spineRot.y * 0.76,
        currentPose.spineRot.z * 0.55
      );
    } else if (pose === 'sliding') {
      lumbarPivot.rotation.set(
        clamp(currentPose.spineRot.x * 0.55, -ANATOMICAL_ROM_RAD.lumbarFlexMax, ANATOMICAL_ROM_RAD.lumbarExtMax),
        clamp(currentPose.spineRot.y * 0.24, -ANATOMICAL_ROM_RAD.lumbarYawMax, ANATOMICAL_ROM_RAD.lumbarYawMax),
        clamp(currentPose.spineRot.z * 0.45, -ANATOMICAL_ROM_RAD.lumbarLateralMax, ANATOMICAL_ROM_RAD.lumbarLateralMax)
      );
      thoracicPivot.rotation.set(
        clamp(currentPose.spineRot.x * 0.45, -ANATOMICAL_ROM_RAD.thoracicFlexMax, ANATOMICAL_ROM_RAD.thoracicExtMax),
        clamp(currentPose.spineRot.y * 0.76, -ANATOMICAL_ROM_RAD.thoracicYawMax, ANATOMICAL_ROM_RAD.thoracicYawMax),
        clamp(currentPose.spineRot.z * 0.55, -ANATOMICAL_ROM_RAD.thoracicLateralMax, ANATOMICAL_ROM_RAD.thoracicLateralMax)
      );
    } else {
      lumbarPivot.rotation.set(
        spineSplit.lumbar.pitch,
        spineSplit.lumbar.yaw,
        spineSplit.lumbar.roll
      );
      thoracicPivot.rotation.set(
        spineSplit.thoracic.pitch,
        spineSplit.thoracic.yaw,
        spineSplit.thoracic.roll
      );
    }

    headPivot.position.set(0, HEAD_PIVOT_Y - (firstPersonMode ? currentComBobY : 0), 0);
    headPivot.rotation.order = 'YXZ';
    headPivot.rotation.set(currentPose.headRot.x, currentPose.headRot.y, currentPose.headRot.z);

    // Direct hip positions in pilot.group space (zero GC)
    tmpHipL.set(-HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis).add(pelvisPivot.position);
    tmpHipR.set(HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis).add(pelvisPivot.position);

    const allowWideYaw =
      pose === 'windsurf_stance' || pose === 'hoverboard_stance' || pose === 'turn_pivot';
    const isGroundGait =
      isCyclicGaitPose(pose) &&
      pose !== 'wall_run_left' &&
      pose !== 'wall_run_right';

    sAnkleAnglesL.pitchRad = currentPose.leftFootRot.x + slopeAnkleLPitch;
    sAnkleAnglesL.rollRad = currentPose.leftFootRot.z + slopeAnkleLRoll;
    sAnkleAnglesL.yawRad = currentPose.leftFootRot.y;
    clampAnkleAngles(sAnkleAnglesL, sAnkleAnglesL, -1);

    sAnkleAnglesR.pitchRad = currentPose.rightFootRot.x + slopeAnkleRPitch;
    sAnkleAnglesR.rollRad = currentPose.rightFootRot.z + slopeAnkleRRoll;
    sAnkleAnglesR.yawRad = currentPose.rightFootRot.y;
    clampAnkleAngles(sAnkleAnglesR, sAnkleAnglesR, 1);

    tmpVecA.copy(currentPose.leftFootPos);
    tmpVecB.copy(currentPose.rightFootPos);
    if (slideAge < slideSettleTime) {
      // Drive the lead knee up and forward relative to the moving hip, then
      // extend the boot. A ground-relative lerp can bury the leg mid-stride.
      const drive = 1 - smoothstep01((slideAge - 0.09) / (slideSettleTime - 0.09));
      tmpVecA.x = lerp(tmpVecA.x, tmpHipL.x - 0.072, drive);
      tmpVecA.y = lerp(tmpVecA.y, tmpHipL.y + 0.35, drive);
      tmpVecA.z = lerp(tmpVecA.z, tmpHipL.z - 0.665, drive);
      tmpVecB.y += 0.046 * Math.sin(Math.PI * Math.min(slideAge / 0.11, 1));
    }
    blendSwingFK(pose, -1, tmpHipL, gaitFrame.leftFoot, locState.footLockL, pinFootL.isPinned, tmpVecA, fkLegL, sHipAnglesL);
    blendSwingFK(pose, 1, tmpHipR, gaitFrame.rightFoot, locState.footLockR, pinFootR.isPinned, tmpVecB, fkLegR, sHipAnglesR);

    // Shorten only the final swing as both hands reach out for a block.
    // Leave a supporting foot pinned until its normal toe-off.
    if (isGroundGait && locState.active && locState.hasHandTargetL && locState.hasHandTargetR) {
      const ready = smoothstep01((Math.min(locState.handLockL, locState.handLockR) - .22) / .55);
      const limit = -.5 + .40 * ready;
      if (!pinFootL.isPinned) tmpVecA.z = Math.max(tmpVecA.z, limit);
      if (!pinFootR.isPinned) tmpVecB.z = Math.max(tmpVecB.z, limit);
    }

    // Project unpinned swing feet onto local slope plane using C1 touchdown ramp so ramp height is never double-added onto contactWorld or lastPinnedAnkle
    if (isGroundGait && locState.active && !pinFootL.isPinned && locState.hasFootNormalL && sLocalNormalL.y > 0.35) {
      const approachL =
        gaitFrame.leftFoot.cycleU < 0.15 ? 1.0 : smoothstep01((gaitFrame.leftFoot.cycleU - 0.55) / 0.20);
      const touchWL = locState.footLockL > 0.01 ? approachL * smoothstep01(locState.footLockL / 0.22) : 0;
      const slopeW = (1 - touchWL) * (1 - relWeightL);
      const slopeDyL = -(sLocalNormalL.x * tmpVecA.x + sLocalNormalL.z * tmpVecA.z) / sLocalNormalL.y;
      tmpVecA.y += clamp(slopeDyL * slopeW, -0.2, 0.2);
      const minSlopeY =
        slopeDyL + (ANKLE_HEIGHT * Math.max(0.5, sLocalNormalL.y)) / Math.max(0.35, sLocalNormalL.y);
      if (tmpVecA.y < minSlopeY && slopeW > 0.01) tmpVecA.y = lerp(tmpVecA.y, minSlopeY, slopeW);
      const maxSwingR = (THIGH_LEN + SHIN_LEN) * 0.962;
      const dx = tmpVecA.x - tmpHipL.x;
      const dy = tmpVecA.y - tmpHipL.y;
      const dz = tmpVecA.z - tmpHipL.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > maxSwingR) {
        const s = maxSwingR / d;
        tmpVecA.set(tmpHipL.x + dx * s, tmpHipL.y + dy * s, tmpHipL.z + dz * s);
      }
    }
    if (isGroundGait && locState.active && !pinFootR.isPinned && locState.hasFootNormalR && sLocalNormalR.y > 0.35) {
      const approachR =
        gaitFrame.rightFoot.cycleU < 0.15 ? 1.0 : smoothstep01((gaitFrame.rightFoot.cycleU - 0.55) / 0.20);
      const touchWR = locState.footLockR > 0.01 ? approachR * smoothstep01(locState.footLockR / 0.22) : 0;
      const slopeW = (1 - touchWR) * (1 - relWeightR);
      const slopeDyR = -(sLocalNormalR.x * tmpVecB.x + sLocalNormalR.z * tmpVecB.z) / sLocalNormalR.y;
      tmpVecB.y += clamp(slopeDyR * slopeW, -0.2, 0.2);
      const minSlopeY =
        slopeDyR + (ANKLE_HEIGHT * Math.max(0.5, sLocalNormalR.y)) / Math.max(0.35, sLocalNormalR.y);
      if (tmpVecB.y < minSlopeY && slopeW > 0.01) tmpVecB.y = lerp(tmpVecB.y, minSlopeY, slopeW);
      const maxSwingR = (THIGH_LEN + SHIN_LEN) * 0.962;
      const dx = tmpVecB.x - tmpHipR.x;
      const dy = tmpVecB.y - tmpHipR.y;
      const dz = tmpVecB.z - tmpHipR.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > maxSwingR) {
        const s = maxSwingR / d;
        tmpVecB.set(tmpHipR.x + dx * s, tmpHipR.y + dy * s, tmpHipR.z + dz * s);
      }
    }

    // Apply flat-ground swing sole clearance BEFORE 2-bone IK so bootGroup stays locked to endPos (0.000m bone error!)
    if (isGroundGait && !pinFootL.isPinned && !locState.hasFootNormalL && sAnkleAnglesL.pitchRad < 0) {
      const minClearY =
        ANKLE_HEIGHT * Math.cos(-sAnkleAnglesL.pitchRad) +
        FOOT_BALL_FWD * Math.sin(-sAnkleAnglesL.pitchRad);
      if (tmpVecA.y < minClearY) tmpVecA.y = minClearY;
    }
    if (isGroundGait && !pinFootR.isPinned && !locState.hasFootNormalR && sAnkleAnglesR.pitchRad < 0) {
      const minClearY =
        ANKLE_HEIGHT * Math.cos(-sAnkleAnglesR.pitchRad) +
        FOOT_BALL_FWD * Math.sin(-sAnkleAnglesR.pitchRad);
      if (tmpVecB.y < minClearY) tmpVecB.y = minClearY;
    }

    // Limited pole-stabilized 2-bone IK for legs (strict 0..145 deg knee ROM, zero hyperextension)
    applySolvedTwoBone(
      ikOutLegL,
      tmpHipL,
      tmpVecA,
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
      tmpVecB,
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

    applyLegSlewAndPin(
      -1,
      leftLeg.thighGroup,
      leftLeg.kneeGroup,
      leftLeg.shinGroup,
      leftLeg.bootGroup,
      prevThighQL,
      prevShinQL,
      prevKneeFlexL,
      prevLegSlewValidL,
      tmpHipL,
      ikOutLegL,
      sAnkleAnglesL,
      currentPose.leftFootRot.y,
      allowWideYaw,
      prevBootQL,
      prevBootQuatValidL,
      pinFootL.isPinned,
      dt
    );
    prevKneeFlexL = sLegSlewOut.kneeFlex;
    prevLegSlewValidL = sLegSlewOut.slewValid;
    prevBootQuatValidL = sLegSlewOut.bootValid;
    applyLegSlewAndPin(
      1,
      rightLeg.thighGroup,
      rightLeg.kneeGroup,
      rightLeg.shinGroup,
      rightLeg.bootGroup,
      prevThighQR,
      prevShinQR,
      prevKneeFlexR,
      prevLegSlewValidR,
      tmpHipR,
      ikOutLegR,
      sAnkleAnglesR,
      currentPose.rightFootRot.y,
      allowWideYaw,
      prevBootQR,
      prevBootQuatValidR,
      pinFootR.isPinned,
      dt
    );
    prevKneeFlexR = sLegSlewOut.kneeFlex;
    prevLegSlewValidR = sLegSlewOut.slewValid;
    prevBootQuatValidR = sLegSlewOut.bootValid;

    // Angular limits can leave the trailing sole below its IK goal as the
    // pelvis drops. Raise the whole chain together, preserving bone lengths.
    if (slideAge < slideSettleTime) {
      const lift = Math.max(soleDepth(leftLeg.bootGroup), soleDepth(rightLeg.bootGroup));
      if (lift > 0) {
        liftLeg(leftLeg, lift);
        liftLeg(rightLeg, lift);
        pelvisPivot.position.y += lift;
        prevFinalPelvisPos.y += lift;
        prevFinalPelvisWorldY += lift;
        prevPelvisY += lift;
        prevReachYOffset += lift;
      }
    }

    // Rate-limited MTP toe hinges (<= 16 rad/s)
    let leftToeExt = toeRollActiveL
      ? clamp(toeExtTargetL, 0, Math.PI / 3)
      : isGroundGait && sAnkleAnglesL.pitchRad < 0
        ? clamp(-sAnkleAnglesL.pitchRad, 0, Math.PI / 3)
        : 0;
    if (prevToeExtValidL && dt > 0) {
      const maxToeStep = 15.8 * dt;
      leftToeExt = clamp(leftToeExt, prevToeExtL - maxToeStep, prevToeExtL + maxToeStep);
    }
    prevToeExtL = leftToeExt;
    prevToeExtValidL = true;
    leftLeg.toePivot.rotation.set(leftToeExt, 0, 0);

    let rightToeExt = toeRollActiveR
      ? clamp(toeExtTargetR, 0, Math.PI / 3)
      : isGroundGait && sAnkleAnglesR.pitchRad < 0
        ? clamp(-sAnkleAnglesR.pitchRad, 0, Math.PI / 3)
        : 0;
    if (prevToeExtValidR && dt > 0) {
      const maxToeStep = 15.8 * dt;
      rightToeExt = clamp(rightToeExt, prevToeExtR - maxToeStep, prevToeExtR + maxToeStep);
    }
    prevToeExtR = rightToeExt;
    prevToeExtValidR = true;
    rightLeg.toePivot.rotation.set(rightToeExt, 0, 0);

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
    const isWallRunPose = pose === 'wall_run_left' || pose === 'wall_run_right';
    const useWallOrient = isWallRunPose && locState.active && locState.hasWallOrient;
    const useWallPlane = isWallRunPose && locState.active && locState.hasWallPlane;
    const preReachHandL = locState.active && !pinHandActiveL && locState.hasHandTargetL && locState.handLockL > 0.05;
    const preReachHandR = locState.active && !pinHandActiveR && locState.hasHandTargetR && locState.handLockR > 0.05;
    if (pinHandActiveL || pinHandActiveR || preReachHandL || preReachHandR || applyBoomTargets || applyToolAimR || useWallOrient || useWallPlane) {
      tmpEuler.set(lumbarPivot.rotation.x, lumbarPivot.rotation.y, lumbarPivot.rotation.z, 'YXZ');
      tmpQuatLumbar.setFromEuler(tmpEuler);
      tmpEuler.set(thoracicPivot.rotation.x, thoracicPivot.rotation.y, thoracicPivot.rotation.z, 'YXZ');
      tmpQuatThoracic.setFromEuler(tmpEuler);
      tmpQuatSpine.multiplyQuaternions(tmpQuatLumbar, tmpQuatThoracic);
      tmpSpineWorldQuat.multiplyQuaternions(tmpQuatPelvis, tmpQuatSpine);
      tmpSpineInvQuat.copy(tmpSpineWorldQuat).invert();
      tmpThoracicOffset.set(0, LUMBAR_TO_THORACIC_Y, 0).applyQuaternion(tmpQuatLumbar);
      tmpSpineOrigin
        .set(0, SPINE_OFFSET_Y, 0)
        .add(tmpThoracicOffset)
        .applyQuaternion(tmpQuatPelvis)
        .add(pelvisPivot.position);
      tmpThoracicOffset.set(0, -LUMBAR_TO_THORACIC_Y, 0).applyQuaternion(tmpSpineWorldQuat);
      tmpSpineOrigin.add(tmpThoracicOffset);
    }

    if (locState.active) {
      if (pinHandActiveL || pinHandActiveR || preReachHandL || preReachHandR || applyToolAimR || useWallOrient || useWallPlane) {
        tmpWorldSpineQuat.multiplyQuaternions(group.quaternion, tmpSpineWorldQuat);
        tmpWorldSpineInvQuat.copy(tmpWorldSpineQuat).invert();
      }
      const followMoving =
        pose === 'vine_swing' ||
        pose === 'wall_run_left' ||
        pose === 'wall_run_right' ||
        plant ||
        pose === 'wall_climb';
      const followMovingL = followMoving || locState.handLockL < 0.99;
      const followMovingR = followMoving || locState.handLockR < 0.99;
      if (pinHandActiveL) {
        sTargetIk.x = locState.handTargetL.x;
        sTargetIk.y = locState.handTargetL.y;
        sTargetIk.z = locState.handTargetL.z;
        stepContactPinning(pinHandL, sTargetIk, true, dt, followMovingL);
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
        if (preReachHandL) {
          tmpVecB.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
          tmpVecA.set(locState.handTargetL.x, locState.handTargetL.y, locState.handTargetL.z)
            .sub(tmpVecB)
            .applyQuaternion(tmpWorldSpineInvQuat);
          currentPose.leftHandPos.lerp(tmpVecA, smoothstep01(locState.handLockL / 0.5));
        }
      } else if (pinHandL.initialized) {
        stepContactPinning(pinHandL, pinHandL.worldPos, false, dt, false);
      }

      if (pinHandActiveR) {
        sTargetIk.x = locState.handTargetR.x;
        sTargetIk.y = locState.handTargetR.y;
        sTargetIk.z = locState.handTargetR.z;
        stepContactPinning(pinHandR, sTargetIk, true, dt, followMovingR);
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
        if (preReachHandR) {
          tmpVecB.copy(tmpSpineOrigin).applyQuaternion(group.quaternion).add(group.position);
          tmpVecA.set(locState.handTargetR.x, locState.handTargetR.y, locState.handTargetR.z)
            .sub(tmpVecB)
            .applyQuaternion(tmpWorldSpineInvQuat);
          currentPose.rightHandPos.lerp(tmpVecA, smoothstep01(locState.handLockR / 0.5));
        }
      } else if (pinHandR.initialized) {
        stepContactPinning(pinHandR, pinHandR.worldPos, false, dt, false);
      }

      if (swimReachAge < swimReachTime) {
        // Finish the swim stroke outside the shoulders. Once both
        // elbows have passed the visor, reach in to grip the lip.
        const spread = .40 * smoothstep01(swimReachAge / .077)
          * (1 - smoothstep01((swimReachAge - .131) / .073));
        currentPose.leftHandPos.x = Math.min(-spread, currentPose.leftHandPos.x);
        currentPose.rightHandPos.x = Math.max(spread, currentPose.rightHandPos.x);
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
          const aimHoriz = Math.max(1e-4, Math.hypot(tmpAimDir.x, tmpAimDir.z));
          const isDampened1PTool =
            firstPersonMode &&
            (activeToolKind === 'scanner' ||
              activeToolKind === 'repair' ||
              activeToolKind === 'grapple' ||
              activeToolKind === 'rangefinder');
          const maxPitch = isDampened1PTool ? 0.28 : 1.1;
          const maxYaw = isDampened1PTool ? (activeToolKind === 'scanner' ? 0.30 : 0.32) : 1.1;
          const rotW = isDampened1PTool ? w * 0.45 : w;
          const aimPitch = clamp(Math.atan2(tmpAimDir.y, aimHoriz), -maxPitch, maxPitch);
          const aimYaw = clamp(Math.atan2(-tmpAimDir.x, -tmpAimDir.z), -maxYaw, maxYaw);
          let targetHx: number;
          let targetHy: number;
          let targetHz: number;
          if (isDampened1PTool) {
            const clampedReach = Math.max(0.49, aimReach);
            const cosP = Math.cos(aimPitch);
            targetHx = SHOULDER_OFFSET_X - Math.sin(aimYaw) * cosP * clampedReach;
            targetHy = SHOULDER_OFFSET_Y - 0.158 + Math.sin(aimPitch) * clampedReach;
            targetHz = Math.min(-0.48, -Math.cos(aimYaw) * cosP * clampedReach);
          } else {
            targetHx = SHOULDER_OFFSET_X + tmpAimDir.x * aimReach;
            targetHy = SHOULDER_OFFSET_Y + tmpAimDir.y * aimReach;
            targetHz = Math.min(-0.14, tmpAimDir.z * aimReach);
          }
          currentPose.rightHandPos.x = lerp(currentPose.rightHandPos.x, targetHx, w);
          currentPose.rightHandPos.y = lerp(currentPose.rightHandPos.y, targetHy, w);
          currentPose.rightHandPos.z = lerp(currentPose.rightHandPos.z, targetHz, w);
          currentPose.rightHandRot.x = lerp(currentPose.rightHandRot.x, aimPitch, rotW);
          currentPose.rightHandRot.y = lerp(currentPose.rightHandRot.y, aimYaw, rotW);
          if (isDampened1PTool) {
            currentPose.rightHandRot.z = lerp(currentPose.rightHandRot.z, 0.04, rotW);
          }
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

    // Windsurf direct boom-lock transformed into final solved pelvisPivot/lumbar/thoracic frame (bypasses blend gap)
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

    const ropeReach = pose === 'airborne_fall' && vineEyeBlend > 0.01;
    if (firstPersonMode || pose === 'vine_swing' || ropeReach) {
      // Pull IK shoulder sockets smoothly rearward (+Z), down (-Y), and outward (±X)
      // following lookdown recess and forward/overhead arm reach, clamped so dist(sh, hand) <= 0.96/0.97 * (L1 + L2).
      // Applying the base offset in 3P vine_swing too keeps 1P/3P circumferential grip geometry identical.
      const maxSpan = (pose === 'vine_swing' ? 0.97 : 0.96) * (UPPER_ARM_LEN + FORE_ARM_LEN);
      const maxSpanSq = maxSpan * maxSpan;
      const effRecess =
        !firstPersonMode || (pose === 'vine_swing' && locState.eyePitchRad >= -FP_CHEST_RECESS_START_RAD)
          ? 0
          : current1PRecess;
      applyFirstPersonShoulderPullback(tmpShL, -1, currentPose.leftHandPos, effRecess, maxSpanSq, pose);
      applyFirstPersonShoulderPullback(tmpShR, 1, currentPose.rightHandPos, effRecess, maxSpanSq, pose);
    }

    // Limited pole-stabilized 2-bone IK for arms (strict 0..142 deg elbow ROM).
    // Always keep padFacesBack=true so vine_swing entry never flips the arm basis; radioulnar
    // forearm pronation smoothly rotates dorsal +Z (cyan LED wristwatch) toward spine +Z.
    const vinePronActive =
      pose === 'vine_swing' ||
      (locState.active &&
        !locState.grounded &&
        pose === 'airborne_fall' &&
        locState.hasHandTargetL &&
        locState.hasHandTargetR &&
        locState.handLockL > 0.05 &&
        locState.handLockR > 0.05);
    const isNonVaultHandPose =
      pose === 'wall_run_left' ||
      pose === 'wall_run_right' ||
      pose === 'vine_swing' ||
      pose === 'wall_climb' ||
      (pose === 'mantling' && !mantle) ||
      vinePronActive;
    const vaultPalmOrientL =
      locState.active &&
      locState.hasHandTargetL &&
      locState.handLockL > 0.01 &&
      (pose === 'vaulting' || !isNonVaultHandPose);
    const vaultPalmOrientR =
      locState.active &&
      locState.hasHandTargetR &&
      locState.handLockR > 0.01 &&
      (pose === 'vaulting' || !isNonVaultHandPose);
    applySolvedTwoBone(
      ikOutArmL,
      tmpShL,
      currentPose.leftHandPos,
      UPPER_ARM_LEN,
      FORE_ARM_LEN,
      vaultPalmOrientL && (pose === 'vaulting' || locState.handLockL > 0.35)
        ? sKongLeftElbowPole
        : currentPose.leftElbowPole,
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
      vaultPalmOrientR && (pose === 'vaulting' || locState.handLockR > 0.35)
        ? sKongRightElbowPole
        : currentPose.rightElbowPole,
      ELBOW_IK_LIMITS,
      prevBendArmR,
      rightArm.upperGroup,
      rightArm.elbowGroup,
      rightArm.foreGroup,
      true
    );

    // While a hand bears weight, measure its angular budget against the
    // ledge. Rapid torso pitch must not drag a planted wrist under the deck.
    if (pose === 'vaulting' && params.vaultPhase !== undefined && !contactResetJustHappened &&
        (pinHandActiveL || pinHandActiveR)) {
      plantTransport.multiplyQuaternions(tmpWorldSpineInvQuat, prevPlantSpine);
      // On a two-hand plant the skimming palms still travel forward with
      // the shoulders. Share the advance between the chest and the deck.
      if (params.vaultStyle === 'kong_vault') plantTransport.slerp(tmpQuatSlew.identity(), .48);
      if (pinHandActiveL && prevArmSlewValidL) {
        prevArmUpperQL.premultiply(plantTransport);
        prevArmForeQL.premultiply(plantTransport);
        tmpQuatPrevHandL.premultiply(plantTransport);
      }
      if (pinHandActiveR && prevArmSlewValidR) {
        prevArmUpperQR.premultiply(plantTransport);
        prevArmForeQR.premultiply(plantTransport);
        tmpQuatPrevHandR.premultiply(plantTransport);
      }
    }
    const allowArmSlew = !applyBoomTargets;
    applyArmSlew(
      leftArm.upperGroup, leftArm.elbowGroup, leftArm.foreGroup,
      prevArmUpperQL, prevArmForeQL, prevElbowFlexL, prevForePronationL, prevArmSlewValidL,
      tmpShL, ikOutArmL, allowArmSlew, dt, vinePronActive, -1
    );
    prevElbowFlexL = sArmSlewOut.elbowFlex;
    prevArmSlewValidL = sArmSlewOut.slewValid;
    prevForePronationL = sArmSlewOut.forePron;
    applyArmSlew(
      rightArm.upperGroup, rightArm.elbowGroup, rightArm.foreGroup,
      prevArmUpperQR, prevArmForeQR, prevElbowFlexR, prevForePronationR, prevArmSlewValidR,
      tmpShR, ikOutArmR, allowArmSlew, dt, vinePronActive, 1
    );
    prevElbowFlexR = sArmSlewOut.elbowFlex;
    prevArmSlewValidR = sArmSlewOut.slewValid;
    prevForePronationR = sArmSlewOut.forePron;
    // A planted hand can be driven below a support while the shoulders
    // catch up. Project the two segments without stretching either bone.
    const top = mantle ? params.mantleTop : pose === 'vaulting' ? params.vaultTop : undefined;
    const deckY = top !== undefined ? group.position.y + top : undefined;
    if ((useWallPlane && pose === 'wall_run_left') || (deckY !== undefined && vaultPalmOrientL)) {
      prevElbowFlexL = enforceArmContactPlane(
        leftArm.upperGroup, leftArm.elbowGroup, leftArm.foreGroup,
        prevArmUpperQL, prevArmForeQL, tmpShL, ikOutArmL, deckY
      );
      prevForePronationL = 0;
    }
    if ((useWallPlane && pose === 'wall_run_right') || (deckY !== undefined && vaultPalmOrientR)) {
      prevElbowFlexR = enforceArmContactPlane(
        rightArm.upperGroup, rightArm.elbowGroup, rightArm.foreGroup,
        prevArmUpperQR, prevArmForeQR, tmpShR, ikOutArmR, deckY
      );
      prevForePronationR = 0;
    }

    const useVineGrip = pose === 'vine_swing';
    const bracing = vaultPalmOrientL && (plant || (vaultPalmOrientR && pose === 'airborne_fall'));
    const palmPressure = bracing
      ? params.vaultPhase !== undefined
        ? 1 - smoothstep01((params.vaultPhase - .56) / .06)
        : smoothstep01((Math.min(locState.handLockL, locState.handLockR) - .15) / .73)
      : 0;
    prevHandValidL = applyClampedWrist(leftArm.handGroup, leftArm.foreGroup, ikOutArmL.endPos, currentPose.leftHandRot, tmpQuatPrevHandL, tmpQuatPrevHandRelL, prevHandValidL, useWallOrient && pose === 'wall_run_left', vaultPalmOrientL, useVineGrip ? -1 : 0, dt, useWallPlane, palmPressure);
    const fingerCurlScale = 1.15;
    const pipCurlL = pose === 'wall_run_left' || plant
      ? 0
      : useVineGrip
        ? currentPose.fingerCurlL * 1.25
        : currentPose.fingerCurlL * 0.72;
    const indexPipCurlL = pose === 'wall_run_left' || plant
      ? 0
      : useVineGrip
        ? currentPose.indexCurlL * 1.25
        : currentPose.indexCurlL * 0.72;
    leftArm.fingerBlockPivot.rotation.x =
      pose === 'wall_run_left' || plant ? 0 : currentPose.fingerCurlL * fingerCurlScale;
    leftArm.fingerPipBone.rotation.x = pipCurlL;
    leftArm.indexFingerPivot.rotation.x =
      pose === 'wall_run_left' || plant ? 0 : currentPose.indexCurlL * fingerCurlScale;
    leftArm.indexPipBone.rotation.x = indexPipCurlL;
    leftArm.thumbPivot.rotation.z = useVineGrip
      ? 0.26
      : plant && vaultPalmOrientL
        ? -0.34
        : -0.58;
    leftArm.thumbPivot.rotation.x = useVineGrip
      ? 1.05
      : pose === 'wall_run_left'
        ? -0.08
        : plant
          ? -0.35
          : 0.2 + currentPose.fingerCurlL * 0.45;

    prevHandValidR = applyClampedWrist(rightArm.handGroup, rightArm.foreGroup, ikOutArmR.endPos, currentPose.rightHandRot, tmpQuatPrevHandR, tmpQuatPrevHandRelR, prevHandValidR, useWallOrient && pose === 'wall_run_right', vaultPalmOrientR, useVineGrip ? 1 : 0, dt, useWallPlane, palmPressure);
    const pipCurlR = pose === 'wall_run_right' || vaultPalmOrientR
      ? 0
      : useVineGrip
        ? currentPose.fingerCurlR * 1.25
        : currentPose.fingerCurlR * 0.72;
    const indexPipCurlR = pose === 'wall_run_right' || vaultPalmOrientR
      ? 0
      : useVineGrip
        ? currentPose.indexCurlR * 1.25
        : currentPose.indexCurlR * 0.72;
    rightArm.fingerBlockPivot.rotation.x =
      pose === 'wall_run_right' || vaultPalmOrientR ? 0 : currentPose.fingerCurlR * fingerCurlScale;
    rightArm.fingerPipBone.rotation.x = pipCurlR;
    rightArm.indexFingerPivot.rotation.x =
      pose === 'wall_run_right' || vaultPalmOrientR ? 0 : currentPose.indexCurlR * fingerCurlScale;
    rightArm.indexPipBone.rotation.x = indexPipCurlR;
    rightArm.thumbPivot.rotation.z = useVineGrip
      ? -0.26
      : plant && vaultPalmOrientR
        ? 0.34
        : 0.58;
    rightArm.thumbPivot.rotation.x = useVineGrip
      ? 1.05
      : pose === 'wall_run_right'
        ? -0.08
        : vaultPalmOrientR
          ? -0.35
          : 0.2 + currentPose.fingerCurlR * 0.45;
  }

  function writeRibbonChain(
    pos: Float64Array,
    n: number,
    vertStart: number,
    baseWidth: number,
    tipWidth: number,
    flankBroadside = false
  ): void {
    let vCursor = vertStart;
    let sx = -1, sy = 0, sz = 0;
    let prevWsx = -1, prevWsy = 0, prevWsz = 0;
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
        if (flankBroadside) {
          // Keep root edge aligned along the +X shoulder flank (sx === 0) so root never stabs
          // into the backpack AABB, then progressively twist downstream so scarf reads in rear 3P & profile.
          if (Math.abs(tx) < 0.92) {
            sx = 0;
            sy = tz;
            sz = -ty;
          } else {
            sx = 0;
            sy = 1;
            sz = 0;
          }
        } else if (Math.abs(tx) < 0.92) {
          // Project broadside shoulder axis (-X) orthogonal to root tangent so front straps
          // stay broadside hanging down (0,-1,0) AND streaming back (0,0,+1) without +Z snap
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

      // Untwisted face normal = tangent x side (computed before setting root prevWsx/y/z)
      let nx0 = ty * sz - tz * sy;
      let ny0 = tz * sx - tx * sz;
      let nz0 = tx * sy - ty * sx;
      const n0Len = Math.hypot(nx0, ny0, nz0) || 1;
      nx0 /= n0Len; ny0 /= n0Len; nz0 /= n0Len;

      if (i === 0) {
        if (flankBroadside) {
          const rootTwist = evalScarfTwistRad(0);
          const cTw0 = Math.cos(rootTwist);
          const sTw0 = Math.sin(rootTwist);
          prevWsx = sx * cTw0 + nx0 * sTw0;
          prevWsy = sy * cTw0 + ny0 * sTw0;
          prevWsz = sz * cTw0 + nz0 * sTw0;
        } else {
          prevWsx = sx; prevWsy = sy; prevWsz = sz;
        }
      }

      const t0 = i / (n - 1);
      const t1 = (i + 1) / (n - 1);
      const hw0 = 0.5 * lerp(baseWidth, tipWidth, t0);
      const hw1 = 0.5 * lerp(baseWidth, tipWidth, t1);

      let wsx = sx;
      let wsy = sy;
      let wsz = sz;
      if (flankBroadside) {
        const twistAng = evalScarfTwistRad(t1);
        const cTw = Math.cos(twistAng);
        const sTw = Math.sin(twistAng);
        wsx = sx * cTw + nx0 * sTw;
        wsy = sy * cTw + ny0 * sTw;
        wsz = sz * cTw + nz0 * sTw;
      }

      const midWx = prevWsx + wsx;
      const midWy = prevWsy + wsy;
      const midWz = prevWsz + wsz;
      let nx = ty * midWz - tz * midWy;
      let ny = tz * midWx - tx * midWz;
      let nz = tx * midWy - ty * midWx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;

      const x0L = ax - prevWsx * hw0, y0L = ay - prevWsy * hw0, z0L = az - prevWsz * hw0;
      const x0R = ax + prevWsx * hw0, y0R = ay + prevWsy * hw0, z0R = az + prevWsz * hw0;
      const x1L = bx - wsx * hw1, y1L = by - wsy * hw1, z1L = bz - wsz * hw1;
      const x1R = bx + wsx * hw1, y1R = by + wsy * hw1, z1R = bz + wsz * hw1;
      prevWsx = wsx; prevWsy = wsy; prevWsz = wsz;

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
    const scarfChain = secondaryState.scarfTether;
    for (let i = 0; i <= SCARF_SEGMENTS; i++) {
      const cOff = i * 3;
      sampleChainCatmullRom(scarfChain.positions, scarfChain.nodeCount, i / SCARF_SEGMENTS, scarfCenters, cOff);
      if (i > 0) {
        const scarfMargin = (i / SCARF_SEGMENTS) * 0.026;
        pushPointOutOfAABB(
          scarfCenters[cOff],
          scarfCenters[cOff + 1],
          scarfCenters[cOff + 2],
          DEFAULT_PILOT_BACKPACK_AABB,
          scarfMargin,
          scarfCenters,
          cOff
        );
      }
    }
    writeRibbonChain(scarfCenters, SCARF_SEGMENTS + 1, scarfVertStart, SCARF_BASE_WIDTH_M, SCARF_TIP_WIDTH_M, true);
    // Guarantee zero ribbon-edge penetration on downstream vertices while keeping root i=0 untouched
    for (let vIdx = scarfVertStart; vIdx < scarfVertStart + scarfTriCount * 3; vIdx++) {
      if (vIdx === scarfVertStart || vIdx === scarfVertStart + 2 || vIdx === scarfVertStart + 3) continue;
      const pOff = vIdx * 3;
      const px = secPositions[pOff];
      const py = secPositions[pOff + 1];
      const pz = secPositions[pOff + 2];
      if (
        px > DEFAULT_PILOT_BACKPACK_AABB.min.x - 0.002 &&
        px < DEFAULT_PILOT_BACKPACK_AABB.max.x + 0.002 &&
        py > DEFAULT_PILOT_BACKPACK_AABB.min.y - 0.002 &&
        py < DEFAULT_PILOT_BACKPACK_AABB.max.y + 0.002 &&
        pz > DEFAULT_PILOT_BACKPACK_AABB.min.z - 0.002 &&
        pz < DEFAULT_PILOT_BACKPACK_AABB.max.z + 0.002
      ) {
        pushPointOutOfAABB(px, py, pz, DEFAULT_PILOT_BACKPACK_AABB, 0.002, scarfCenters, 0);
        secPositions[pOff] = scarfCenters[0];
        secPositions[pOff + 1] = scarfCenters[1];
        secPositions[pOff + 2] = scarfCenters[2];
      }
    }
    writeRibbonChain(secondaryState.strapL.positions, secondaryState.strapL.nodeCount, strapLVertStart, 0.036, 0.026);
    writeRibbonChain(secondaryState.strapR.positions, secondaryState.strapR.nodeCount, strapRVertStart, 0.036, 0.026);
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

    // Transform world gravity/wind/velocity/accel into thoracic spinePivot local space
    tmpEuler.set(pelvisPivot.rotation.x, pelvisPivot.rotation.y, pelvisPivot.rotation.z, 'YXZ');
    tmpQuatPelvis.setFromEuler(tmpEuler);
    tmpEuler.set(lumbarPivot.rotation.x, lumbarPivot.rotation.y, lumbarPivot.rotation.z, 'YXZ');
    tmpQuatLumbar.setFromEuler(tmpEuler);
    tmpEuler.set(thoracicPivot.rotation.x, thoracicPivot.rotation.y, thoracicPivot.rotation.z, 'YXZ');
    tmpQuatThoracic.setFromEuler(tmpEuler);
    tmpQuatSpine.multiplyQuaternions(tmpQuatLumbar, tmpQuatThoracic);
    tmpSpineWorldQuat.multiplyQuaternions(tmpQuatPelvis, tmpQuatSpine);
    tmpWorldSpineQuat.multiplyQuaternions(group.quaternion, tmpSpineWorldQuat);
    tmpWorldSpineInvQuat.copy(tmpWorldSpineQuat).invert();

    prevPlantSpine.copy(tmpWorldSpineQuat);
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

    // Express root-space floor plane y >= 0.06m along secUp so reclined SLIDE 3P scarf clears ground
    tmpThoracicOffset.set(0, LUMBAR_TO_THORACIC_Y, 0).applyQuaternion(tmpQuatLumbar);
    tmpSpineLocalPos
      .set(0, SPINE_OFFSET_Y, 0)
      .add(tmpThoracicOffset)
      .applyQuaternion(tmpQuatPelvis)
      .add(pelvisPivot.position);
    tmpThoracicOffset.set(0, -LUMBAR_TO_THORACIC_Y, 0).applyQuaternion(tmpSpineWorldQuat);
    tmpSpineLocalPos.add(tmpThoracicOffset);
    secondaryInput.floorOffset = 0.06 - tmpSpineLocalPos.y;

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

    scarfWorkColor.copy(scarfBaseColor).lerp(accentColor, 0.08);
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
    lastPinnedAnkleValidL = false;
    lastPinnedAnkleValidR = false;
    prevAnklePitchL = 0;
    prevAnklePitchR = 0;
    prevAnkleValidL = false;
    prevAnkleValidR = false;
    prevToeExtL = 0;
    prevToeExtR = 0;
    prevToeExtValidL = false;
    prevToeExtValidR = false;
    prevPelvisY = NOMINAL_PELVIS_Y;
    prevReachYOffset = 0;
    prevPelvisZOffset = 0;
    prevSlopePelvisPitch = 0;
    prevSlopePelvisRoll = 0;
    prevFinalPelvisValid = false;
    prevHandValidL = false;
    prevHandValidR = false;
    prevLegSlewValidL = false;
    prevLegSlewValidR = false;
    prevArmSlewValidL = false;
    prevArmSlewValidR = false;
    prevForePronationL = 0;
    prevForePronationR = 0;
    prevBootQuatValidL = false;
    prevBootQuatValidR = false;
    contactResetJustHappened = true;
  }

  function setFirstPersonMode(enabled: boolean): void {
    if (disposed) return;
    firstPersonMode = Boolean(enabled);
    // Hide head/helmet/neck visuals, severed O2 hose, and secondary chains in 1P mode; keep shadow proxy casting!
    // Chest armor stays visible and smoothly recesses in update() via locState.eyePitchRad (no boolean hide pop).
    headVisualGroup.visible = !firstPersonMode;
    neckVisualGroup.visible = !firstPersonMode;
    hoseMesh.visible = !firstPersonMode;
    secondaryChainsMesh.visible = !firstPersonMode;
    // Keep continuous upper arms & elbow pads visible in 1P; 1P IK shoulder socket pulls smoothly rearward/down.
    leftArm.upperGroup.visible = true;
    rightArm.upperGroup.visible = true;
    // Compress the shoulder shell in the eye view, including the raised insignia.
    // Local Y is the bone axis. Keep its length and both elbow sockets unchanged.
    const sleeveRadius = firstPersonMode ? 0.61 : 1;
    leftArm.upperGroup.scale.set(sleeveRadius, 1, sleeveRadius);
    rightArm.upperGroup.scale.set(sleeveRadius, 1, sleeveRadius);
    chestGroup.visible = true;
    if (!firstPersonMode) {
      current1PRecess = 0;
      chestGroup.position.set(0, 0, 0);
      thoracicPivot.position.set(0, LUMBAR_TO_THORACIC_Y, 0);
      spinePivot.position.set(0, -LUMBAR_TO_THORACIC_Y, 0);
    }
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
    locState.scannerPulseRadiusM =
      ctx.scannerPulseRadiusM !== undefined &&
      Number.isFinite(ctx.scannerPulseRadiusM) &&
      ctx.scannerPulseRadiusM > 0
        ? ctx.scannerPulseRadiusM
        : 0;
    locState.eyePitchRad =
      ctx.eyePitchRad !== undefined && Number.isFinite(ctx.eyePitchRad)
        ? clamp(ctx.eyePitchRad, -Math.PI * 0.5, Math.PI * 0.5)
        : 0;
    locState.grappleLatched = Boolean(ctx.grappleLatched);
    locState.repairProgress = clamp(finiteOr(ctx.repairProgress, 0), 0, 1);
    locState.repairActive = ctx.repairActive === true;
    locState.hasToolAnchor = copyFiniteVec3(locState.toolAnchorWorldPos, ctx.toolAnchorWorldPos);
    locState.hasIkAimTarget = copyFiniteVec3(locState.ikAimTarget, ctx.ikAimTarget);
    locState.ikAimWeight = clamp(finiteOr(ctx.ikAimWeight, 0), 0, 1);
    const wnx = ctx.wallNormalX;
    const wnz = ctx.wallNormalZ;
    const wdx = ctx.wallDirX;
    const wdz = ctx.wallDirZ;
    const wfx = ctx.wallFaceX;
    const wfz = ctx.wallFaceZ;
    const nLen =
      wnx !== undefined && wnz !== undefined && Number.isFinite(wnx) && Number.isFinite(wnz)
        ? Math.hypot(wnx, wnz)
        : 0;
    const dLen =
      wdx !== undefined && wdz !== undefined && Number.isFinite(wdx) && Number.isFinite(wdz)
        ? Math.hypot(wdx, wdz)
        : 0;
    if (nLen > 1e-4) {
      locState.wallNormalX = wnx! / nLen;
      locState.wallNormalZ = wnz! / nLen;
    } else {
      locState.wallNormalX = 0;
      locState.wallNormalZ = 0;
    }
    if (dLen > 1e-4) {
      locState.wallDirX = wdx! / dLen;
      locState.wallDirZ = wdz! / dLen;
    } else {
      locState.wallDirX = 0;
      locState.wallDirZ = 0;
    }
    locState.hasWallOrient = nLen > 1e-4 && dLen > 1e-4;
    if (
      nLen > 1e-4 &&
      wfx !== undefined &&
      wfz !== undefined &&
      Number.isFinite(wfx) &&
      Number.isFinite(wfz)
    ) {
      locState.wallFaceX = wfx;
      locState.wallFaceZ = wfz;
      locState.hasWallPlane = true;
    } else {
      locState.wallFaceX = 0;
      locState.wallFaceZ = 0;
      locState.hasWallPlane = false;
    }
  }

  function getFirstPersonEyeWorldPos(out: THREE.Vector3, pitchRad: number): THREE.Vector3 {
    const safePitch = Number.isFinite(pitchRad)
      ? clamp(pitchRad, -Math.PI * 0.5, Math.PI * 0.5)
      : 0;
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
    // Pure query: zero scene-graph or state mutation (chest recess is driven in update() via eyePitchRad).
    headPivot.getWorldPosition(out);
    const isSpeederPose = prevPoseKind === 'hoverboard_stance' || prevPoseKind === 'windsurf_stance';
    if (isSpeederPose) {
      group.getWorldQuaternion(tmpEyeSpineQuat);
    } else {
      headPivot.getWorldQuaternion(tmpEyeSpineQuat);
    }
    const slideExtraFwd = prevPoseKind === 'sliding' ? FP_EYE_SLIDE_EXTRA_FWD_M : 0;
    const isWindsurfPose = prevPoseKind === 'windsurf_stance';
    const speederStartRad = isWindsurfPose ? 0.0 : 0.08;
    const speederEndRad = 0.244;
    const speederDownT =
      isSpeederPose && safePitch < speederStartRad
        ? clamp((speederStartRad - safePitch) / (speederEndRad + speederStartRad), 0, 1)
        : 0;
    const speederDownSmooth = speederDownT * speederDownT * (3 - 2 * speederDownT);
    // Follow the high shoulder when looking down into the boom. Bringing
    // the head up and out clears both the harness and the sheeting arm.
    const leanOut = isWindsurfPose ? smoothstep01((-safePitch - .02) / .72) : 0;
    const speederEyeLift = isWindsurfPose
      ? .228 + speederDownSmooth * .041 + leanOut * .080
      : isSpeederPose
        ? .202 + speederDownSmooth * .051
        : 0;
    const speederEyeAft = isWindsurfPose
      ? .181 + speederDownSmooth * .025 + leanOut * .026
      : isSpeederPose
        ? 0.098 + speederDownSmooth * 0.020
        : 0;
    const baseEyeY = FP_EYE_OFFSET_Y + speederEyeLift - down * FP_EYE_DOWN_DROP_M;
    const baseEyeZ =
      FP_EYE_OFFSET_Z +
      speederEyeAft -
      slideExtraFwd -
      down * FP_EYE_DOWN_FORWARD_SHIFT_M -
      steepSmooth * FP_EYE_STEEP_DOWN_EXTRA_FWD_M;
    // Smooth-blended cranial eye 2 cm aft of skull center (prevents behind-skull pop and nose/rope clip)
    tmpEyeOffset
      .set(
        // Look over the windward shoulder while sheeting in. Follow the
        // signed cross-step so the lens never switches sides in one tick.
        FP_EYE_OFFSET_X - (.252 + .020 * leanOut - .045 * riderTrim * riderTrim) * riderTrim,
        lerp(baseEyeY, 0.224, vineEyeBlend),
        lerp(baseEyeZ, 0.02, vineEyeBlend)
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

    if (pose === 'sliding' && !firstUpdate && prevFinalPelvisValid) {
      if (prevPoseKind !== 'sliding') {
        slideAge = 0;
        slideStartY = prevFinalPelvisPos.y;
      }
      slideAge = Math.min(slideSettleTime, slideAge + safeDt);
    } else {
      slideAge = slideSettleTime;
    }
    if (pose === 'mantling' && params.mantlePhase !== undefined && !firstUpdate) {
      if (prevPoseKind === 'swimming') swimReachAge = 0;
    } else {
      swimReachAge = swimReachTime;
    }
    computeTargetPose(pose, params, safeTime);
    applyExpressiveOverlays(pose, safeDt, safeTime);

    const isWindsurfTackFlip =
      pose === 'windsurf_stance' &&
      hasFiniteBoomTargets(params) &&
      Math.abs(params.tackTrim ?? 1) === 1 &&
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
      vineEyeBlend = pose === 'vine_swing' ? 1 : 0;
      prevFinalPelvisValid = false;
      if (firstUpdate) {
        resetContactPinState();
      }
      firstUpdate = false;
    } else {
      const blendRate =
        pose === 'vaulting' && params.vaultPhase !== undefined
          ? -46
          : pose === 'mantling' && params.mantlePhase !== undefined
          ? (params.mantlePhase > 0 ? -32 : -15)
          : pose === 'windsurf_stance' && params.tackTrim !== undefined
          ? -32 // Follow the rig's eased cross-step without trailing a full stride.
          : pose === 'sliding'
            ? -42.0
            : pose === 'vaulting' || pose === 'skill_roll'
              ? -24.0
              : -9.0;
      let alpha = 1 - Math.exp(blendRate * safeDt);
      if (swimReachAge < swimReachTime) {
        // Roll out of the last swim stroke before loading the palms.
        // Integrate the portion of the remaining ease for this frame.
        const start = smoothstep01(swimReachAge / swimReachTime);
        swimReachAge = Math.min(swimReachTime, swimReachAge + safeDt);
        const end = smoothstep01(swimReachAge / swimReachTime);
        alpha = (end - start) / Math.max(1e-8, 1 - start);
      }
      const prevHeadX = currentPose.headRot.x;
      const prevHeadY = currentPose.headRot.y;
      const prevHeadZ = currentPose.headRot.z;
      const prevFingerCurlL = currentPose.fingerCurlL;
      const prevFingerCurlR = currentPose.fingerCurlR;
      const prevIndexCurlL = currentPose.indexCurlL;
      const prevIndexCurlR = currentPose.indexCurlR;
      blendPoseState(currentPose, targetPose, alpha);
      const fastGripL = pose === 'vine_swing' || (locState.active && locState.handLockL > 0.5);
      const fastGripR = pose === 'vine_swing' || (locState.active && locState.handLockR > 0.5);
      if (fastGripL || fastGripR) {
        const gripAlpha = 1 - Math.exp(-38.0 * safeDt);
        if (fastGripL) {
          currentPose.fingerCurlL = lerp(prevFingerCurlL, targetPose.fingerCurlL, gripAlpha);
          currentPose.indexCurlL = lerp(prevIndexCurlL, targetPose.indexCurlL, gripAlpha);
        }
        if (fastGripR) {
          currentPose.fingerCurlR = lerp(prevFingerCurlR, targetPose.fingerCurlR, gripAlpha);
          currentPose.indexCurlR = lerp(prevIndexCurlR, targetPose.indexCurlR, gripAlpha);
        }
      }
      if (pose === 'sliding') {
        const headAlpha = 1 - Math.exp(-22.0 * safeDt);
        currentPose.headRot.set(
          lerp(prevHeadX, targetPose.headRot.x, headAlpha),
          lerp(prevHeadY, targetPose.headRot.y, headAlpha),
          lerp(prevHeadZ, targetPose.headRot.z, headAlpha)
        );
      }
      if (pose === 'sprinting' && locState.active) {
        // Keep the counter-swing synchronized with fast footsteps.
        const armAlpha = 1 - Math.exp(-16 * safeDt);
        lerpVec3(currentPose.leftHandPos, targetPose.leftHandPos, armAlpha);
        lerpVec3(currentPose.rightHandPos, targetPose.rightHandPos, armAlpha);
        lerpVec3(currentPose.leftElbowPole, targetPose.leftElbowPole, armAlpha);
        lerpVec3(currentPose.rightElbowPole, targetPose.rightElbowPole, armAlpha);
      }
      if (isCyclicGaitPose(pose)) {
        const footAlpha = pose === prevPoseKind ? 1.0 : 1 - Math.exp(-32.0 * safeDt);
        lerpVec3(currentPose.leftFootPos, targetPose.leftFootPos, footAlpha);
        lerpVec3(currentPose.rightFootPos, targetPose.rightFootPos, footAlpha);
      }
      currentComBobY = lerp(currentComBobY, targetComBobY, alpha);
      // Tuck the chin while reaching for a rope, before both elbows
      // swing above the lower edge of the visor. Follow the hand locks
      // continuously into the loaded swing.
      const vineEyeTarget = pose === 'vine_swing' ? 1
        : pose === 'airborne_fall' ? vineReachWeight() : 0;
      // On release, keep the head back until the fingertips have cleared.
      const tuckRate = pose === 'airborne_fall' ? (vineEyeTarget > vineEyeBlend ? 32 : 3.5) : 14;
      vineEyeBlend = lerp(vineEyeBlend, vineEyeTarget, 1 - Math.exp(-tuckRate * safeDt));
    }
    poseChangedThisFrame = prevPoseKind !== null && prevPoseKind !== pose;
    prevPoseKind = pose;
    riderTrim = pose === 'windsurf_stance' ? (params.tackTrim ?? 0) : 0;

    // Compute smooth continuous 1P lookdown recess (-8° -> -34°) before IK so shoulder pullback matches torso recess
    let recess = 0;
    if (firstPersonMode) {
      if (locState.eyePitchRad < -FP_CHEST_RECESS_START_RAD) {
        const rT = clamp(
          (-locState.eyePitchRad - FP_CHEST_RECESS_START_RAD) /
            (FP_CHEST_RECESS_END_RAD - FP_CHEST_RECESS_START_RAD),
          0,
          1
        );
        recess = rT * rT * (3 - 2 * rT);
      }
      const speederRecess =
        pose === 'hoverboard_stance' || pose === 'windsurf_stance'
          ? 0.54 + smoothstep01(-locState.eyePitchRad / 0.244) * 0.22
          : 0;
      const poseRecessFloor =
        pose === 'sliding' || pose === 'skill_roll'
          ? 0.65
          : pose === 'crouching'
            ? 0.35
            : pose === 'vine_swing'
              ? 0.35
              : speederRecess;
      if (poseRecessFloor > recess) recess = poseRecessFloor;
    }
    current1PRecess = recess;

    // Contact-pinned feet/hands strictly overwrite AFTER global exp(-9*dt) blend!
    applyContactPinningAndSlope(pose, safeDt);
    applyPoseAndKinematics(pose, params, safeDt);
    contactResetJustHappened = false;
    stepSecondary(safeDt, params, wasFirst);

    // Subtle breathing chest expansion + smooth continuous 1P lookdown recess (-8° -> -34°)
    const breathHz = clamp(params.breathRateHz > 0 ? params.breathRateHz : 0.28, 0.12, 1.8);
    const breathNorm = 0.5 + 0.5 * Math.sin(safeTime * breathHz * TWO_PI);
    const chestScale = 1 + breathNorm * 0.022 + (params.agsmActive ? 0.026 : 0);
    chestGroup.visible = true;
    chestGroup.position.set(0, -recess * 0.042, recess * 0.152);
    chestGroup.scale.set(
      chestScale * (1 - recess * 0.35),
      (1 + breathNorm * 0.008) * (1 - recess * 0.22),
      chestScale * (1 - recess * 0.90)
    );
    // Smoothly recess the thoracic torso skin alongside chestGroup while exactly cancelling
    // on child spinePivot so headPivot/eye, arms, and IK targets stay 0.000m unchanged.
    const thoRecessY = recess * 0.076;
    const thoRecessZ = recess * 0.152;
    thoracicPivot.position.set(0, LUMBAR_TO_THORACIC_Y - thoRecessY, thoRecessZ);
    if (recess > 0) {
      tmpEuler.set(thoracicPivot.rotation.x, thoracicPivot.rotation.y, thoracicPivot.rotation.z, 'YXZ');
      tmpQuatThoracic.setFromEuler(tmpEuler).invert();
      tmpThoracicOffset.set(0, thoRecessY, -thoRecessZ).applyQuaternion(tmpQuatThoracic);
      spinePivot.position.set(
        tmpThoracicOffset.x,
        -LUMBAR_TO_THORACIC_Y + tmpThoracicOffset.y,
        tmpThoracicOffset.z
      );
    } else {
      spinePivot.position.set(0, -LUMBAR_TO_THORACIC_Y, 0);
    }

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
    group.updateMatrixWorld(false);
    group.getWorldQuaternion(tmpToolRefQuat);
    toolVisuals.update(
      effectiveTool,
      safeTime,
      locState.scanPulse,
      locState.grappleLatched,
      locState.repairProgress,
      locState.hasToolAnchor ? locState.toolAnchorWorldPos : null,
      locState.scannerPulseRadiusM > 0 ? locState.scannerPulseRadiusM : undefined,
      tmpToolRefQuat,
      locState.repairActive
    );
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    toolVisuals.dispose();
    for (const skel of ownedSkeletons) {
      skel.dispose();
    }
    ownedSkeletons.clear();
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
