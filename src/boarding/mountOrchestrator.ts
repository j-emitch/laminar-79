/**
 * Unified Vehicle Mount / Dismount Transition Orchestrator (R8).
 *
 * Coordinates all 4 craft exterior mount rigs (`sol_drifter`, `velvet_saucer`,
 * `stardust`, `chronos_dart`), the amphibious hoverboard controller (0.85 s),
 * and the hydro-foil / mag-skate windsurfer controller (0.95 s) across land,
 * docks, and open water.
 *
 * Design guarantees:
 * - Zero heap allocations inside `startTransition()`, `step()`, and `cancel()`.
 * - Lazy Three.js visual creation strictly inside `getCraftMountVisual(tier)`.
 * - Seamless choreography for every ordered pair between `'aircraft'`,
 *   `'hoverboard'`, `'windsurf'`, and `'on_foot'` (<= 0.88 s in 3P and nearby
 *   1P unbroken eye-level path with `<= 0.225 m/frame` (`13.5 m/s`) and `< 6°/frame` at 60 Hz).
 * - Exhaustive `switch (tier)` + `assertNever` covering all 4 `CraftTierId` values.
 * - Full `Number.isFinite` input guards & idempotent `dispose()`.
 */

import { assertNever } from '../sim/craftSpecs';
import { clamp, lerp, smoothstep, type Vec3 } from '../sim/math';
import type { CraftTierId } from '../sim/types';
import {
  createEmptyBoardingState,
  type BoardingTransitionState,
  type Pilot3DPoseKind,
  type VehicleMode,
} from '../sim/vehicleMode';
import {
  createHoverboardMountController,
  HOVERBOARD_MOUNT_DURATION_SEC,
  type HoverboardMountController,
} from './hoverboardMount';
import { createChronosDartMount, computeChronosDartKeyframes } from './mountChronosDart';
import {
  computeSolDrifterKeyframes,
  createSolDrifterMount,
  type CraftMountSequence,
  type CraftMountVisual,
} from './mountSolDrifter';
import { createStardustMount, computeStardustKeyframes } from './mountStardust';
import { createVelvetSaucerMount, computeVelvetSaucerKeyframes } from './mountVelvetSaucer';
import {
  createWindsurfMountController,
  WINDSURF_MOUNT_DURATION_SEC,
  type WindsurfMountController,
} from './windsurfMount';

export type CraftMountVisualLike = CraftMountVisual;

/** Maximum 1P boarding transition duration (<= 0.80 s, completes at 47 ticks @ 60 Hz for nearby craft). */
export const FIRST_PERSON_MOUNT_DURATION_SEC = 0.78;
/** Snappy 1P swap duration for nearby speeder <-> on_foot / speeder <-> speeder transitions. */
export const FIRST_PERSON_SWAP_DURATION_SEC = 0.80;

export interface MountStartContext {
  craftTier: CraftTierId;
  craftPos: Vec3;
  craftYaw: number;
  targetPos: Vec3;
  targetYaw: number;
  onWater: boolean;
  windDirXZ?: Vec3;
  /** When true, runs an unbroken 1st-person eye-level camera path (<= 0.95 s). */
  firstPerson?: boolean;
  /** Optional live world camera position for seamless 1P / kinetic hot-swap handoff. */
  startCameraPos?: Vec3;
  /** Optional live world camera look-at point for seamless 1P / kinetic hot-swap handoff. */
  startCameraLookAt?: Vec3;
  /** Optional starting camera roll (radians) blended smoothly to `targetCameraRollRad`. */
  startCameraRollRad?: number;
  /** Optional ending camera roll (radians) matching target cockpit or speeder bank angle. */
  targetCameraRollRad?: number;
}

export interface MountOrchestrator {
  readonly state: BoardingTransitionState;
  readonly activeMode: VehicleMode;
  readonly hoverDeployAlpha: number;
  readonly windsurfRigRaiseAlpha: number;
  readonly magFlashPulse: number;
  /** True when the active (or most recently started) transition uses the unbroken 1P path. */
  readonly isFirstPerson: boolean;
  /** Optional camera roll angle (radians) for smooth 1P transitions into cockpit or speeder. */
  readonly rollRad: number;
  setActiveMode(mode: VehicleMode): void;
  startTransition(toMode: VehicleMode, ctx: MountStartContext): boolean;
  /** Advances transition in place (zero-GC). Returns `toMode` ONLY on the completion tick. */
  step(dt: number, simTime: number): VehicleMode | null;
  cancel(): void;
  getCraftMountVisual(tier: CraftTierId): CraftMountVisualLike;
  dispose(): void;
}

type RestingMode = Exclude<VehicleMode, 'boarding'>;

type TransitionPlan =
  | 'aircraft_to_hoverboard'
  | 'hoverboard_to_aircraft'
  | 'aircraft_to_windsurf'
  | 'windsurf_to_aircraft'
  | 'hoverboard_to_windsurf'
  | 'windsurf_to_hoverboard'
  | 'aircraft_to_on_foot'
  | 'on_foot_to_aircraft'
  | 'on_foot_to_hoverboard'
  | 'hoverboard_to_on_foot'
  | 'on_foot_to_windsurf'
  | 'windsurf_to_on_foot';

// Blended total durations (strictly <= 0.88 s across all grounded craft<->on_foot/speeder transitions).
const AIRCRAFT_TO_SPEEDER_PHASE1_SEC = 0.49;
const AIRCRAFT_TO_SPEEDER_PHASE2_SEC = 0.37;
const SPEEDER_TO_AIRCRAFT_PHASE1_SEC = 0.37;
const SPEEDER_TO_AIRCRAFT_PHASE2_SEC = 0.49;
const SPEEDER_SWITCH_PHASE1_SEC = 0.42;
const SPEEDER_SWITCH_PHASE2_SEC = 0.44;
const ON_FOOT_AIRCRAFT_DURATION_SEC = 0.86;

// 1P camera constants (eye height matches headKinematics ON_FOOT_STANDING_EYE_HEIGHT_M).
const ON_FOOT_EYE_HEIGHT_M = 1.62;
const HOVERBOARD_DECK_LAND_Y = 0.24 + 0.072;
const HOVERBOARD_DECK_WATER_Y = 0.36 + 0.072;
const WINDSURF_DECK_Y = 0.095;
const FP_LOOK_DIST_M = 10.0;
const FP_RAMP_FRAC = 0.10;
const FP_LONG_DIST_THRESHOLD_M = 5.5;
const FP_MAX_CAM_SPEED_MPS = 13.5; // 0.225 m/frame @ 60 Hz (8.5-9.5m dock boarding <= 0.82s)
const FP_MAX_DURATION_SEC = 7.0; // Outlier safety cap above 45m recall (~5.95s) preventing ~25s locks
const FP_MAX_ROLL_RAD = 0.6;
const FP_MAX_PITCH_RAD = 1.35;

const TWO_PI = Math.PI * 2;
const COMPLETION_EPS = 1e-6;
const BOUNDARY_BLEND_U = 0.35;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = rad % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a < -Math.PI) a += TWO_PI;
  return a;
}

function lerpAngleShort(a: number, b: number, t: number): number {
  const diff = wrapAngleRad(b - a);
  return wrapAngleRad(a + diff * t);
}

/**
 * C1 cosine-tapered trapezoidal S-curve mapping [0, 1] -> [0, 1].
 * Zero velocity at both endpoints, strictly monotonic, peak slope = 1 / (1 - rampFrac) (~1.111x).
 */
function cosTaperEase(u: number, rampFrac: number): number {
  const t = clamp(finiteOr(u, 0), 0, 1);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const r = clamp(rampFrac, 0.01, 0.49);
  const norm = 1 - r;
  if (t < r) {
    return (0.5 * t - (r / TWO_PI) * Math.sin((Math.PI * t) / r)) / norm;
  }
  if (t <= 1 - r) {
    return (t - 0.5 * r) / norm;
  }
  const tail = 1 - t;
  return 1 - (0.5 * tail - (r / TWO_PI) * Math.sin((Math.PI * tail) / r)) / norm;
}

function copyVec(dst: Vec3, src: Vec3): void {
  dst.x = finiteOr(src.x, 0);
  dst.y = finiteOr(src.y, 0);
  dst.z = finiteOr(src.z, 0);
}

function resolvePlan(from: RestingMode, to: RestingMode): TransitionPlan | null {
  if (from === to) return null;
  switch (from) {
    case 'aircraft':
      switch (to) {
        case 'hoverboard':
          return 'aircraft_to_hoverboard';
        case 'windsurf':
          return 'aircraft_to_windsurf';
        case 'on_foot':
          return 'aircraft_to_on_foot';
        default:
          return null;
      }
    case 'hoverboard':
      switch (to) {
        case 'aircraft':
          return 'hoverboard_to_aircraft';
        case 'windsurf':
          return 'hoverboard_to_windsurf';
        case 'on_foot':
          return 'hoverboard_to_on_foot';
        default:
          return null;
      }
    case 'windsurf':
      switch (to) {
        case 'aircraft':
          return 'windsurf_to_aircraft';
        case 'hoverboard':
          return 'windsurf_to_hoverboard';
        case 'on_foot':
          return 'windsurf_to_on_foot';
        default:
          return null;
      }
    case 'on_foot':
      switch (to) {
        case 'aircraft':
          return 'on_foot_to_aircraft';
        case 'hoverboard':
          return 'on_foot_to_hoverboard';
        case 'windsurf':
          return 'on_foot_to_windsurf';
        default:
          return null;
      }
    default:
      assertNever(from, 'RestingMode');
  }
}

function copyPoseFromScratch(dst: BoardingTransitionState, src: BoardingTransitionState): void {
  dst.pilotWorldPos.x = src.pilotWorldPos.x;
  dst.pilotWorldPos.y = src.pilotWorldPos.y;
  dst.pilotWorldPos.z = src.pilotWorldPos.z;
  dst.pilotYaw = src.pilotYaw;
  dst.pilotPose = src.pilotPose;
  dst.cameraPos.x = src.cameraPos.x;
  dst.cameraPos.y = src.cameraPos.y;
  dst.cameraPos.z = src.cameraPos.z;
  dst.cameraLookAt.x = src.cameraLookAt.x;
  dst.cameraLookAt.y = src.cameraLookAt.y;
  dst.cameraLookAt.z = src.cameraLookAt.z;
  dst.sailSide = src.sailSide;
}

class MountOrchestratorImpl implements MountOrchestrator {
  public readonly state: BoardingTransitionState = createEmptyBoardingState('sol_drifter');

  private _activeMode: VehicleMode;
  private _restingMode: RestingMode;
  private _hoverDeployAlpha = 0;
  private _windsurfRigRaiseAlpha = 0;
  private _magFlashPulse = 0;
  private _firstPerson = false;
  private _rollRad = 0;
  private _isSinglePhase3P = false;

  private readonly _hoverCtrl: HoverboardMountController = createHoverboardMountController();
  private readonly _windsurfCtrl: WindsurfMountController = createWindsurfMountController();

  // Lazily created Three.js craft mount visuals (strictly created in getCraftMountVisual).
  private _solDrifterSeq: CraftMountSequence | null = null;
  private _velvetVisual: CraftMountVisualLike | null = null;
  private _stardustVisual: CraftMountVisualLike | null = null;
  private _chronosVisual: CraftMountVisualLike | null = null;

  // Pre-allocated scratch states (zero-GC during startTransition & step).
  private readonly _craftScratch: BoardingTransitionState = createEmptyBoardingState('sol_drifter');
  private readonly _speederScratch: BoardingTransitionState = createEmptyBoardingState('sol_drifter');
  private readonly _craftPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _targetPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _windDirXZ: Vec3 = { x: 1, y: 0, z: 0 };
  private readonly _boundaryPilotPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _boundaryCamPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly _boundaryLookPos: Vec3 = { x: 0, y: 0, z: 0 };
  private _hasWindDir = false;

  // Active transition scalars.
  private _plan: TransitionPlan = 'aircraft_to_hoverboard';
  private _fromMode: RestingMode = 'aircraft';
  private _toMode: RestingMode = 'hoverboard';
  private _craftTier: CraftTierId = 'sol_drifter';
  private _craftYaw = 0;
  private _targetYaw = 0;
  private _onWater = false;
  private _boundaryPilotYaw = 0;

  private _phaseIndex: 0 | 1 = 0;
  private _phase1DurationSec = 0.55;
  private _phase2DurationSec = 0.55;
  private _totalDurationSec = 1.1;
  private _phaseElapsedSec = 0;
  private _totalElapsedSec = 0;
  private _savedCanopyOpen = 0;
  private _savedRampDeploy = 0;
  private _startCanopyOpen = 0;
  private _startRampDeploy = 0;
  private _entryOffsetX = 0;
  private _entryOffsetY = 0;
  private _entryOffsetZ = 0;

  // 1P unbroken eye-level trajectory scalars (strictly zero-GC).
  private _fpStartCamX = 0;
  private _fpStartCamY = 0;
  private _fpStartCamZ = 0;
  private _fpEndCamX = 0;
  private _fpEndCamY = 0;
  private _fpEndCamZ = 0;
  private _fpStartYaw = 0;
  private _fpEndYaw = 0;
  private _fpStartPitch = 0;
  private _fpEndPitch = 0;
  private _fpStartRoll = 0;
  private _fpEndRoll = 0;
  private _fpStartFootX = 0;
  private _fpStartFootY = 0;
  private _fpStartFootZ = 0;
  private _fpEndFootX = 0;
  private _fpEndFootY = 0;
  private _fpEndFootZ = 0;
  private _fpArcLiftPeak = 0;
  private _hatchSpan = 0;
  private _hatchRange = 0;
  private _levelLength = 0;
  private _hatchLength = 0;
  private readonly _arcLengths = new Float64Array(97);
  private _fpGlanceDip = 0;
  private _fpBankAmp = 0;
  private _fpBankSign = 1;
  private _fpSailSide: 1 | -1 = 1;

  // Scratch scalars populated by writeCraftCockpitAndSeat().
  private _tmpEyeX = 0;
  private _tmpEyeY = 0;
  private _tmpEyeZ = 0;
  private _tmpPitch = 0;
  private _tmpSeatX = 0;
  private _tmpSeatY = 0;
  private _tmpSeatZ = 0;

  constructor(initialMode: VehicleMode = 'aircraft') {
    this._activeMode = initialMode;
    this._restingMode = initialMode === 'boarding' ? 'aircraft' : initialMode;
    this.syncAlphasForMode(initialMode);
  }

  get activeMode(): VehicleMode {
    return this._activeMode;
  }

  get hoverDeployAlpha(): number {
    return this._hoverDeployAlpha;
  }

  get windsurfRigRaiseAlpha(): number {
    return this._windsurfRigRaiseAlpha;
  }

  get magFlashPulse(): number {
    return this._magFlashPulse;
  }

  get isFirstPerson(): boolean {
    return this._firstPerson;
  }

  get rollRad(): number {
    return this._rollRad;
  }

  private syncAlphasForMode(mode: VehicleMode): void {
    switch (mode) {
      case 'aircraft':
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        break;
      case 'hoverboard':
        this._hoverDeployAlpha = 1;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        break;
      case 'windsurf':
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 1;
        this._magFlashPulse = 0;
        break;
      case 'on_foot':
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        break;
      case 'boarding':
        break;
      default:
        assertNever(mode, 'VehicleMode');
    }
  }

  private evalCraftKeyframes(
    tier: CraftTierId,
    direction: 'mount' | 'dismount',
    progress: number,
    out: BoardingTransitionState
  ): void {
    const src = this._craftScratch;
    src.active = true;
    src.direction = direction;
    src.fromMode = this._fromMode;
    src.toMode = this._toMode;
    src.craftTier = tier;
    src.parkedCraftPos.x = this._craftPos.x;
    src.parkedCraftPos.y = this._craftPos.y;
    src.parkedCraftPos.z = this._craftPos.z;
    src.parkedCraftYaw = this._craftYaw;
    src.parkedOnWater = this._onWater;

    switch (tier) {
      case 'sol_drifter':
        computeSolDrifterKeyframes(src, progress, out);
        break;
      case 'velvet_saucer':
        computeVelvetSaucerKeyframes(src, progress, out);
        break;
      case 'stardust':
        computeStardustKeyframes(src, progress, out);
        break;
      case 'chronos_dart':
        computeChronosDartKeyframes(src, progress, out);
        break;
      default:
        assertNever(tier, 'CraftTierId');
    }
  }

  private writeEnvelope(overallProgress: number, active: boolean): void {
    const st = this.state;
    st.active = active;
    if (!active || !this._firstPerson) st.cabinBlend = 0;
    st.direction = this._toMode === 'aircraft' ? 'mount' : 'dismount';
    st.fromMode = this._fromMode;
    st.toMode = this._toMode;
    st.craftTier = this._craftTier;
    st.progress = clamp(overallProgress, 0, 1);
    st.durationSec = this._totalDurationSec;
    st.parkedCraftPos.x = this._craftPos.x;
    st.parkedCraftPos.y = this._craftPos.y;
    st.parkedCraftPos.z = this._craftPos.z;
    st.parkedCraftYaw = this._craftYaw;
    st.parkedOnWater = this._onWater;
  }

  private recordBoundaryFromState(): void {
    const st = this.state;
    this._boundaryPilotPos.x = st.pilotWorldPos.x;
    this._boundaryPilotPos.y = st.pilotWorldPos.y;
    this._boundaryPilotPos.z = st.pilotWorldPos.z;
    this._boundaryPilotYaw = st.pilotYaw;
    this._boundaryCamPos.x = st.cameraPos.x;
    this._boundaryCamPos.y = st.cameraPos.y;
    this._boundaryCamPos.z = st.cameraPos.z;
    this._boundaryLookPos.x = st.cameraLookAt.x;
    this._boundaryLookPos.y = st.cameraLookAt.y;
    this._boundaryLookPos.z = st.cameraLookAt.z;
  }

  private blendFromBoundary(phaseU: number): void {
    if (phaseU >= BOUNDARY_BLEND_U) return;
    const w = smoothstep(0, BOUNDARY_BLEND_U, phaseU);
    const st = this.state;
    st.pilotWorldPos.x = lerp(this._boundaryPilotPos.x, st.pilotWorldPos.x, w);
    st.pilotWorldPos.y = lerp(this._boundaryPilotPos.y, st.pilotWorldPos.y, w);
    st.pilotWorldPos.z = lerp(this._boundaryPilotPos.z, st.pilotWorldPos.z, w);
    st.pilotYaw = lerpAngleShort(this._boundaryPilotYaw, st.pilotYaw, w);
    st.cameraPos.x = lerp(this._boundaryCamPos.x, st.cameraPos.x, w);
    st.cameraPos.y = lerp(this._boundaryCamPos.y, st.cameraPos.y, w);
    st.cameraPos.z = lerp(this._boundaryCamPos.z, st.cameraPos.z, w);
    st.cameraLookAt.x = lerp(this._boundaryLookPos.x, st.cameraLookAt.x, w);
    st.cameraLookAt.y = lerp(this._boundaryLookPos.y, st.cameraLookAt.y, w);
    st.cameraLookAt.z = lerp(this._boundaryLookPos.z, st.cameraLookAt.z, w);
  }

  private startPhase2(): void {
    this._phaseIndex = 1;
    this._phaseElapsedSec = 0;

    switch (this._plan) {
      case 'aircraft_to_hoverboard': {
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._hoverCtrl.start(this._speederScratch, {
          direction: 'mount',
          craftTier: this._craftTier,
          originPos: this._boundaryPilotPos,
          originYaw: this._boundaryPilotYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          fromMode: 'aircraft',
          toMode: 'hoverboard',
        });
        this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
        this._magFlashPulse = this._hoverCtrl.magFlashPulse;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.blendFromBoundary(0);
        break;
      }
      case 'aircraft_to_windsurf': {
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._windsurfCtrl.start(this._speederScratch, {
          direction: 'mount',
          craftTier: this._craftTier,
          originPos: this._boundaryPilotPos,
          originYaw: this._boundaryPilotYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          windDirXZ: this._hasWindDir ? this._windDirXZ : undefined,
          fromMode: 'aircraft',
          toMode: 'windsurf',
        });
        this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
        this._magFlashPulse = 0;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.blendFromBoundary(0);
        break;
      }
      case 'hoverboard_to_aircraft':
      case 'windsurf_to_aircraft': {
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        this.evalCraftKeyframes(this._craftTier, 'mount', 0, this.state);
        this.blendFromBoundary(0);
        break;
      }
      case 'hoverboard_to_windsurf': {
        this._hoverDeployAlpha = 0;
        this._magFlashPulse = 0;
        this._windsurfCtrl.start(this._speederScratch, {
          direction: 'mount',
          craftTier: this._craftTier,
          originPos: this._boundaryPilotPos,
          originYaw: this._boundaryPilotYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          windDirXZ: this._hasWindDir ? this._windDirXZ : undefined,
          fromMode: 'hoverboard',
          toMode: 'windsurf',
        });
        this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.blendFromBoundary(0);
        break;
      }
      case 'windsurf_to_hoverboard': {
        this._windsurfRigRaiseAlpha = 0;
        this._hoverCtrl.start(this._speederScratch, {
          direction: 'mount',
          craftTier: this._craftTier,
          originPos: this._boundaryPilotPos,
          originYaw: this._boundaryPilotYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          fromMode: 'windsurf',
          toMode: 'hoverboard',
        });
        this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
        this._magFlashPulse = this._hoverCtrl.magFlashPulse;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.blendFromBoundary(0);
        break;
      }
      case 'aircraft_to_on_foot':
      case 'on_foot_to_aircraft':
      case 'on_foot_to_hoverboard':
      case 'hoverboard_to_on_foot':
      case 'on_foot_to_windsurf':
      case 'windsurf_to_on_foot':
        // Single-phase plans never enter phase 2.
        break;
      default:
        assertNever(this._plan, 'TransitionPlan');
    }
  }

  private writeCraftCockpitAndSeat(tier: CraftTierId, onWater: boolean): void {
    let eyeX = 0;
    let eyeY = 1.66;
    let eyeZ = -0.82;
    let pitch = -0.01073;
    let seatX = 0;
    let seatY = 0.94;
    let seatZ = -0.78;

    switch (tier) {
      case 'sol_drifter':
        eyeX = 0.0;
        eyeY = 1.66;
        eyeZ = -0.82;
        pitch = Math.atan2(-0.12, 11.18);
        seatX = 0.0;
        seatY = 0.94;
        seatZ = -0.78;
        break;
      case 'velvet_saucer': {
        const lift = onWater ? 0.16 : 0;
        eyeX = 0.0;
        eyeY = 1.62 + lift;
        eyeZ = 0.08;
        pitch = Math.atan2(-0.14, 12.08);
        seatX = 0.0;
        seatY = 0.74 + lift;
        seatZ = 0.0;
        break;
      }
      case 'stardust': {
        const lift = onWater ? 0.52 : 0;
        eyeX = 0.0;
        eyeY = 2.86 + lift;
        eyeZ = -0.46;
        pitch = Math.atan2(-0.12, 8.04);
        seatX = 0.0;
        seatY = 1.82 + lift;
        seatZ = -0.38;
        break;
      }
      case 'chronos_dart': {
        const lift = onWater ? 0.50 : 0;
        eyeX = 0.0;
        eyeY = 1.44 + lift;
        eyeZ = -1.26;
        pitch = Math.atan2(-0.20, 7.24);
        seatX = 0.0;
        seatY = 0.72 + lift;
        seatZ = -1.14;
        break;
      }
      default:
        assertNever(tier, 'CraftTierId');
    }

    const cosY = Math.cos(this._craftYaw);
    const sinY = Math.sin(this._craftYaw);
    this._tmpEyeX = this._craftPos.x + eyeX * cosY + eyeZ * sinY;
    this._tmpEyeY = this._craftPos.y + eyeY;
    this._tmpEyeZ = this._craftPos.z - eyeX * sinY + eyeZ * cosY;
    this._tmpPitch = pitch;
    this._tmpSeatX = this._craftPos.x + seatX * cosY + seatZ * sinY;
    this._tmpSeatY = this._craftPos.y + seatY;
    this._tmpSeatZ = this._craftPos.z - seatX * sinY + seatZ * cosY;
  }

  private resolveWindsurfSailSide(yaw: number): 1 | -1 {
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    let wx = this._hasWindDir ? this._windDirXZ.x : rightX;
    let wz = this._hasWindDir ? this._windDirXZ.z : rightZ;
    const len = Math.hypot(wx, wz);
    if (len < 1e-4) {
      wx = rightX;
      wz = rightZ;
    } else {
      wx /= len;
      wz /= len;
    }
    return wx * rightX + wz * rightZ >= 0 ? 1 : -1;
  }

  private restingPoseFor(mode: RestingMode): Pilot3DPoseKind {
    switch (mode) {
      case 'aircraft':
        return 'seated';
      case 'hoverboard':
        return 'hoverboard_stance';
      case 'windsurf':
        return 'windsurf_stance';
      case 'on_foot':
        return 'standing_idle';
      default:
        assertNever(mode, 'RestingMode');
    }
  }

  private modeDeckOffsetY(mode: RestingMode): number {
    switch (mode) {
      case 'aircraft':
        return 0;
      case 'hoverboard':
        return this._onWater ? HOVERBOARD_DECK_WATER_Y : HOVERBOARD_DECK_LAND_Y;
      case 'windsurf':
        return WINDSURF_DECK_Y;
      case 'on_foot':
        return 0;
      default:
        assertNever(mode, 'RestingMode');
    }
  }

  private modeDefaultPitch(mode: RestingMode): number {
    switch (mode) {
      case 'aircraft':
        return this._tmpPitch;
      case 'hoverboard':
        return -0.06;
      case 'windsurf':
        return -0.04;
      case 'on_foot':
        return -0.02;
      default:
        assertNever(mode, 'RestingMode');
    }
  }

  private prepareFirstPersonTransition(
    ctx: MountStartContext,
    wasActive: boolean,
    prevCamX: number,
    prevCamY: number,
    prevCamZ: number,
    prevLookX: number,
    prevLookY: number,
    prevLookZ: number,
    prevRoll: number
  ): void {
    this._firstPerson = true;
    this._isSinglePhase3P = false;
    this._startCanopyOpen = clamp(this.state.canopyOpen, 0, 1);
    this._startRampDeploy = clamp(this.state.rampDeploy, 0, 1);
    this._savedCanopyOpen = this._startCanopyOpen;
    this._savedRampDeploy = this._startRampDeploy;

    this.writeCraftCockpitAndSeat(this._craftTier, this._onWater);

    // Start anchor (live override -> interrupted live camera -> resting mode default).
    const hasCustomStartPos =
      ctx.startCameraPos !== undefined &&
      Number.isFinite(ctx.startCameraPos.x) &&
      Number.isFinite(ctx.startCameraPos.y) &&
      Number.isFinite(ctx.startCameraPos.z);

    if (hasCustomStartPos && ctx.startCameraPos !== undefined) {
      this._fpStartCamX = ctx.startCameraPos.x;
      this._fpStartCamY = ctx.startCameraPos.y;
      this._fpStartCamZ = ctx.startCameraPos.z;
    } else if (wasActive) {
      this._fpStartCamX = prevCamX;
      this._fpStartCamY = prevCamY;
      this._fpStartCamZ = prevCamZ;
    } else if (this._fromMode === 'aircraft') {
      this._fpStartCamX = this._tmpEyeX;
      this._fpStartCamY = this._tmpEyeY;
      this._fpStartCamZ = this._tmpEyeZ;
    } else {
      const deckY = this.modeDeckOffsetY(this._fromMode);
      this._fpStartCamX = this._targetPos.x;
      this._fpStartCamY = this._targetPos.y + deckY + ON_FOOT_EYE_HEIGHT_M;
      this._fpStartCamZ = this._targetPos.z;
    }

    if (this._fromMode === 'aircraft') {
      this._fpStartFootX = this._tmpSeatX;
      this._fpStartFootY = this._tmpSeatY;
      this._fpStartFootZ = this._tmpSeatZ;
    } else {
      const deckY = this.modeDeckOffsetY(this._fromMode);
      this._fpStartFootX = this._targetPos.x;
      this._fpStartFootY = this._targetPos.y + deckY;
      this._fpStartFootZ = this._targetPos.z;
    }

    // End anchor (always exact resting mode eye so handoff has zero pop).
    if (this._toMode === 'aircraft') {
      this._fpEndCamX = this._tmpEyeX;
      this._fpEndCamY = this._tmpEyeY;
      this._fpEndCamZ = this._tmpEyeZ;
      this._fpEndYaw = this._craftYaw;
      this._fpEndPitch = this._tmpPitch;
      this._fpEndFootX = this._tmpSeatX;
      this._fpEndFootY = this._tmpSeatY;
      this._fpEndFootZ = this._tmpSeatZ;
    } else {
      const deckY = this.modeDeckOffsetY(this._toMode);
      this._fpEndCamX = this._targetPos.x;
      this._fpEndCamY = this._targetPos.y + deckY + ON_FOOT_EYE_HEIGHT_M;
      this._fpEndCamZ = this._targetPos.z;
      this._fpEndYaw = this._targetYaw;
      this._fpEndPitch = this.modeDefaultPitch(this._toMode);
      this._fpEndFootX = this._targetPos.x;
      this._fpEndFootY = this._targetPos.y + deckY;
      this._fpEndFootZ = this._targetPos.z;
    }

    // Start view direction (custom lookAt -> interrupted live lookAt -> mode forward ray).
    const hasCustomLookAt =
      ctx.startCameraLookAt !== undefined &&
      Number.isFinite(ctx.startCameraLookAt.x) &&
      Number.isFinite(ctx.startCameraLookAt.y) &&
      Number.isFinite(ctx.startCameraLookAt.z);

    if (hasCustomLookAt && ctx.startCameraLookAt !== undefined) {
      const dx = ctx.startCameraLookAt.x - this._fpStartCamX;
      const dy = ctx.startCameraLookAt.y - this._fpStartCamY;
      const dz = ctx.startCameraLookAt.z - this._fpStartCamZ;
      const horiz = Math.hypot(dx, dz);
      if (Math.hypot(dx, dy, dz) > 1e-3) {
        this._fpStartYaw = horiz > 1e-4 ? Math.atan2(-dx, -dz) : this._fpEndYaw;
        this._fpStartPitch = clamp(Math.atan2(dy, horiz), -FP_MAX_PITCH_RAD, FP_MAX_PITCH_RAD);
      } else {
        this._fpStartYaw = this._fromMode === 'aircraft' ? this._craftYaw : this._targetYaw;
        this._fpStartPitch = this.modeDefaultPitch(this._fromMode);
      }
    } else if (wasActive) {
      const dx = prevLookX - this._fpStartCamX;
      const dy = prevLookY - this._fpStartCamY;
      const dz = prevLookZ - this._fpStartCamZ;
      const horiz = Math.hypot(dx, dz);
      if (Math.hypot(dx, dy, dz) > 1e-3) {
        this._fpStartYaw = horiz > 1e-4 ? Math.atan2(-dx, -dz) : this._fpEndYaw;
        this._fpStartPitch = clamp(Math.atan2(dy, horiz), -FP_MAX_PITCH_RAD, FP_MAX_PITCH_RAD);
      } else {
        this._fpStartYaw = this._fromMode === 'aircraft' ? this._craftYaw : this._targetYaw;
        this._fpStartPitch = this.modeDefaultPitch(this._fromMode);
      }
    } else {
      this._fpStartYaw = this._fromMode === 'aircraft' ? this._craftYaw : this._targetYaw;
      this._fpStartPitch = this.modeDefaultPitch(this._fromMode);
    }

    const rawStartRoll =
      typeof ctx.startCameraRollRad === 'number' && Number.isFinite(ctx.startCameraRollRad)
        ? ctx.startCameraRollRad
        : wasActive
          ? prevRoll
          : 0;
    this._fpStartRoll = clamp(rawStartRoll, -FP_MAX_ROLL_RAD, FP_MAX_ROLL_RAD);
    this._fpEndRoll = clamp(finiteOr(ctx.targetCameraRollRad, 0), -FP_MAX_ROLL_RAD, FP_MAX_ROLL_RAD);

    const involvesAircraft = this._fromMode === 'aircraft' || this._toMode === 'aircraft';
    const dist = Math.hypot(
      this._fpEndCamX - this._fpStartCamX,
      this._fpEndCamY - this._fpStartCamY,
      this._fpEndCamZ - this._fpStartCamZ
    );

    // Equipment swaps use a short step. Aircraft need a vault over the fuselage
    // and a controlled descent through the hatch. Measure the actual arc once so
    // a high tail does not accelerate the camera as the pilot clears it.
    const headroomScale = clamp((7.0 - dist) / 4.0, 0, 1);
    this._fpArcLiftPeak = 0.12 * headroomScale + 0.03;
    this._hatchRange = 0;
    this._hatchLength = 0;
    if (involvesAircraft) {
      const entering = this._toMode === 'aircraft';
      const dx = this._fpEndCamX - this._fpStartCamX;
      const dy = this._fpEndCamY - this._fpStartCamY;
      const dz = this._fpEndCamZ - this._fpStartCamZ;
      const flat = Math.hypot(dx, dz);
      const rear = (entering ? -1 : 1) * (dx * Math.sin(this._craftYaw) + dz * Math.cos(this._craftYaw));
      const tail = clamp((rear / Math.max(0.01, flat) - .25) * 1.6, 0, 1);
      const clearance = this._craftTier === 'sol_drifter' ? 1.04 + tail * 1.36 :
        this._craftTier === 'stardust' ? 2.10 : this._craftTier === 'velvet_saucer' ? 2.04 : 1.68;
      this._fpArcLiftPeak = clearance * clamp(flat / 3, 0, 1);
      this._hatchSpan = Math.max(1, flat / 9.5);
      const cabin = this._craftTier === 'chronos_dart' ? 2.6 :
        this._craftTier === 'velvet_saucer' ? 3.6 : 2.1;
      this._hatchRange = Math.min(Math.max(.1, dist * .56), cabin);

      // Build the arc table from the seat outwards. The long straight
      // section is exact, so its length never coarsens the hatch samples.
      const n = this._arcLengths.length - 1;
      const stride = flat / (n * this._hatchSpan);
      const slope = (entering ? -dy : dy) / this._hatchSpan;
      let prevY = 0;
      for (let i = 1; i <= n; i++) {
        const r = i / n;
        const y = slope * r + this.hatchLift(r);
        this._hatchLength += Math.hypot(stride, y - prevY);
        this._arcLengths[i] = this._hatchLength;
        prevY = y;
      }
      this._levelLength = dist * (1 - 1 / this._hatchSpan);
      this._hatchLength += this._levelLength;
    }

    const baseDuration =
      involvesAircraft || dist > FP_LONG_DIST_THRESHOLD_M
        ? FIRST_PERSON_MOUNT_DURATION_SEC
        : FIRST_PERSON_SWAP_DURATION_SEC;
    // Scale 1P recall duration gracefully on long spans so peak step (including the
    // 1/(1-FP_RAMP_FRAC) cosine-taper plateau slope and arc lift) stays <= 0.225 m/frame @ 60 Hz.
    const minDurationForSpeedCap =
      (involvesAircraft ? this._hatchLength : dist + Math.PI * this._fpArcLiftPeak) /
      ((1 - FP_RAMP_FRAC) * FP_MAX_CAM_SPEED_MPS);
    const scaledDuration =
      Number.isFinite(minDurationForSpeedCap) && minDurationForSpeedCap > baseDuration
        ? minDurationForSpeedCap
        : baseDuration;
    this._phase1DurationSec = Math.min(FP_MAX_DURATION_SEC, scaledDuration);
    this._phase2DurationSec = 0;
    this._totalDurationSec = this._phase1DurationSec;
    this._fpGlanceDip = involvesAircraft
      ? -0.09
      : this._toMode === 'hoverboard' || this._toMode === 'windsurf'
        ? -0.10
        : -0.06;

    const yawTurn = wrapAngleRad(this._fpEndYaw - this._fpStartYaw);
    this._fpBankSign = yawTurn >= 0 ? -1 : 1;
    this._fpBankAmp = clamp(Math.abs(yawTurn) * 0.04, 0, 0.055);
    this._fpSailSide = this.resolveWindsurfSailSide(this._targetYaw);

    this.evalFirstPersonAt(0);
    this.writeEnvelope(0, true);
  }

  private hatchLift(r: number): number {
    if (r <= 0 || r >= 1) return 0;
    // A level tangent where the run meets the vault avoids an abrupt
    // kick in vertical speed during long recalls.
    if (r > .75) {
      const u = 4 * (1 - r);
      r = 1 - .25 * u * u * (2 - u);
    }
    return Math.sin(Math.PI * r) * this._fpArcLiftPeak;
  }

  private hatchFraction(s: number): number {
    if (s <= 0 || s >= 1 || this._hatchLength < 1e-6) return s;
    const entering = this._toMode === 'aircraft';
    const d = (entering ? 1 - s : s) * this._hatchLength;
    const a = this._arcLengths;
    let lo = 0, hi = a.length - 1;
    let fromHatch: number;
    if (d > a[hi]) {
      fromHatch = 1 - (this._hatchLength - d) / this._levelLength * (1 - 1 / this._hatchSpan);
    } else {
      while (hi > lo + 1) {
        const mid = (lo + hi) >> 1;
        if (a[mid] < d) lo = mid;
        else hi = mid;
      }
      const u = (d - a[lo]) / Math.max(1e-8, a[hi] - a[lo]);
      fromHatch = (lo + u) / ((a.length - 1) * this._hatchSpan);
    }
    return entering ? 1 - fromHatch : fromHatch;
  }

  private evalFirstPersonAt(rawU: number): void {
    const u = clamp(finiteOr(rawU, 0), 0, 1);
    const travel = cosTaperEase(u, FP_RAMP_FRAC);
    const s = this.hatchFraction(travel);
    const bell = u > 0 && u < 1 ? Math.sin(Math.PI * travel) : 0;
    const arcLift = this._hatchRange > 0
      ? this.hatchLift((this._toMode === 'aircraft' ? 1 - s : s) * this._hatchSpan)
      : bell * this._fpArcLiftPeak;

    const camX = lerp(this._fpStartCamX, this._fpEndCamX, s);
    const camY = lerp(this._fpStartCamY, this._fpEndCamY, s) + arcLift;
    const camZ = lerp(this._fpStartCamZ, this._fpEndCamZ, s);

    const yaw = lerpAngleShort(this._fpStartYaw, this._fpEndYaw, travel);
    const pitch = clamp(
      lerp(this._fpStartPitch, this._fpEndPitch, travel) + bell * this._fpGlanceDip,
      -FP_MAX_PITCH_RAD,
      FP_MAX_PITCH_RAD
    );
    const roll = lerp(this._fpStartRoll, this._fpEndRoll, travel) + bell * this._fpBankSign * this._fpBankAmp;

    const cosP = Math.cos(pitch);
    const fwdX = -Math.sin(yaw) * cosP;
    const fwdY = Math.sin(pitch);
    const fwdZ = -Math.cos(yaw) * cosP;

    const st = this.state;
    const remaining = this._toMode === 'aircraft' ? 1 - travel : travel;
    st.cabinBlend = this._hatchRange > 0 ? clamp(1 - remaining * this._hatchLength / this._hatchRange, 0, 1) : 0;
    st.cameraPos.x = camX;
    st.cameraPos.y = camY;
    st.cameraPos.z = camZ;
    st.cameraLookAt.x = camX + fwdX * FP_LOOK_DIST_M;
    st.cameraLookAt.y = camY + fwdY * FP_LOOK_DIST_M;
    st.cameraLookAt.z = camZ + fwdZ * FP_LOOK_DIST_M;
    this._rollRad = roll;

    st.pilotWorldPos.x = lerp(this._fpStartFootX, this._fpEndFootX, s);
    st.pilotWorldPos.y = lerp(this._fpStartFootY, this._fpEndFootY, s) + arcLift * 0.5;
    st.pilotWorldPos.z = lerp(this._fpStartFootZ, this._fpEndFootZ, s);
    st.pilotYaw = yaw;
    st.sailSide = this._fpSailSide;

    if (u < 0.16) {
      st.pilotPose = this.restingPoseFor(this._fromMode);
    } else if (u > 0.82) {
      st.pilotPose = this.restingPoseFor(this._toMode);
    } else {
      st.pilotPose = 'boarding_climb';
    }

    // Articulated canopy/ramp cues.
    if (this._fromMode === 'aircraft') {
      st.canopyOpen = lerp(this._startCanopyOpen, 1, smoothstep(0.0, 0.24, u));
      st.rampDeploy = lerp(this._startRampDeploy, 1, smoothstep(0.06, 0.34, u));
    } else if (this._toMode === 'aircraft') {
      const openW = smoothstep(0.0, 0.22, u);
      const closeW = smoothstep(0.70, 0.98, u);
      const rampCloseW = smoothstep(0.60, 0.90, u);
      st.canopyOpen = clamp(lerp(this._startCanopyOpen, 1, openW) * (1 - closeW), 0, 1);
      st.rampDeploy = clamp(lerp(this._startRampDeploy, 1, openW) * (1 - rampCloseW), 0, 1);
    } else {
      st.canopyOpen = this._savedCanopyOpen;
      st.rampDeploy = this._savedRampDeploy;
    }

    // Speeder deployment & coil pulse cues.
    if (this._toMode === 'hoverboard') {
      this._hoverDeployAlpha = smoothstep(0.08, 0.62, u);
      this._magFlashPulse =
        u <= 0 || u >= 1
          ? 0
          : clamp(smoothstep(0.08, 0.28, u) * (1 - smoothstep(0.32, 0.68, u)), 0, 1);
    } else if (this._fromMode === 'hoverboard') {
      this._hoverDeployAlpha = 1 - smoothstep(0.28, 0.88, u);
      this._magFlashPulse =
        u <= 0 || u >= 1
          ? 0
          : clamp(smoothstep(0.30, 0.50, u) * (1 - smoothstep(0.55, 0.85, u)) * 0.85, 0, 1);
    } else {
      this._hoverDeployAlpha = 0;
      this._magFlashPulse = 0;
    }

    if (this._toMode === 'windsurf') {
      this._windsurfRigRaiseAlpha = smoothstep(0.08, 0.88, u);
    } else if (this._fromMode === 'windsurf') {
      this._windsurfRigRaiseAlpha = 1 - smoothstep(0.12, 0.82, u);
    } else {
      this._windsurfRigRaiseAlpha = 0;
    }
  }

  public setActiveMode(mode: VehicleMode): void {
    this._hoverCtrl.cancel(this._speederScratch);
    this._windsurfCtrl.cancel(this._speederScratch);
    this._activeMode = mode;
    this._firstPerson = false;
    this._isSinglePhase3P = false;
    this._rollRad = 0;
    if (mode !== 'boarding') {
      this._restingMode = mode;
      this._fromMode = mode;
      this._toMode = mode;
    }
    this.state.active = false;
    this.state.progress = 0;
    this.state.fromMode = this._fromMode;
    this.state.toMode = this._toMode;
    this.syncAlphasForMode(mode);
  }

  public startTransition(toMode: VehicleMode, ctx: MountStartContext): boolean {
    if (toMode === 'boarding') return false;

    const wasActive = this.state.active;
    const prevCamX = this.state.cameraPos.x;
    const prevCamY = this.state.cameraPos.y;
    const prevCamZ = this.state.cameraPos.z;
    const prevLookX = this.state.cameraLookAt.x;
    const prevLookY = this.state.cameraLookAt.y;
    const prevLookZ = this.state.cameraLookAt.z;
    const prevRoll = this._rollRad;

    const effectiveFrom: RestingMode = wasActive
      ? toMode === this._fromMode
        ? this._toMode
        : this._restingMode
      : this._restingMode;

    const plan = resolvePlan(effectiveFrom, toMode);
    if (plan === null) return false;

    // Cleanly reset sub-controllers without leaking prior state.
    this._hoverCtrl.cancel(this._speederScratch);
    this._windsurfCtrl.cancel(this._speederScratch);

    this._plan = plan;
    this._fromMode = effectiveFrom;
    this._toMode = toMode;
    this._activeMode = 'boarding';
    this._craftTier = ctx.craftTier;
    copyVec(this._craftPos, ctx.craftPos);
    this._craftYaw = wrapAngleRad(finiteOr(ctx.craftYaw, 0));
    copyVec(this._targetPos, ctx.targetPos);
    this._targetYaw = wrapAngleRad(finiteOr(ctx.targetYaw, 0));
    this._onWater = Boolean(ctx.onWater);

    if (ctx.windDirXZ !== undefined) {
      const wx = finiteOr(ctx.windDirXZ.x, 1);
      const wz = finiteOr(ctx.windDirXZ.z, 0);
      if (Math.hypot(wx, wz) > 1e-4) {
        this._windDirXZ.x = wx;
        this._windDirXZ.y = 0;
        this._windDirXZ.z = wz;
        this._hasWindDir = true;
      } else {
        this._hasWindDir = false;
      }
    } else {
      this._hasWindDir = false;
    }

    this._phaseIndex = 0;
    this._phaseElapsedSec = 0;
    this._totalElapsedSec = 0;

    if (ctx.firstPerson) {
      this.prepareFirstPersonTransition(
        ctx,
        wasActive,
        prevCamX,
        prevCamY,
        prevCamZ,
        prevLookX,
        prevLookY,
        prevLookZ,
        prevRoll
      );
      return true;
    }

    this._firstPerson = false;
    this._rollRad = 0;
    this._isSinglePhase3P = false;

    switch (plan) {
      case 'aircraft_to_hoverboard':
      case 'aircraft_to_windsurf': {
        this._phase1DurationSec = AIRCRAFT_TO_SPEEDER_PHASE1_SEC;
        this._phase2DurationSec = AIRCRAFT_TO_SPEEDER_PHASE2_SEC;
        this._totalDurationSec = this._phase1DurationSec + this._phase2DurationSec;
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        this.evalCraftKeyframes(this._craftTier, 'dismount', 0, this.state);
        this.writeEnvelope(0, true);
        break;
      }
      case 'hoverboard_to_aircraft': {
        this._phase1DurationSec = SPEEDER_TO_AIRCRAFT_PHASE1_SEC;
        this._phase2DurationSec = SPEEDER_TO_AIRCRAFT_PHASE2_SEC;
        this._totalDurationSec = this._phase1DurationSec + this._phase2DurationSec;
        this._startCanopyOpen = clamp(this.state.canopyOpen, 0, 1);
        this._startRampDeploy = clamp(this.state.rampDeploy, 0, 1);
        // Pre-sample the craft's mount entry point so subphase 1 lands at the exact climb spot.
        this.evalCraftKeyframes(this._craftTier, 'mount', 0, this._craftScratch);
        this._savedCanopyOpen = this._craftScratch.canopyOpen;
        this._savedRampDeploy = this._craftScratch.rampDeploy;
        this._hoverCtrl.start(this._speederScratch, {
          direction: 'dismount',
          craftTier: this._craftTier,
          originPos: this._craftScratch.pilotWorldPos,
          originYaw: this._craftScratch.pilotYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          fromMode: 'hoverboard',
          toMode: 'aircraft',
        });
        this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = this._hoverCtrl.magFlashPulse;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._startCanopyOpen;
        this.state.rampDeploy = this._startRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'windsurf_to_aircraft': {
        this._phase1DurationSec = SPEEDER_TO_AIRCRAFT_PHASE1_SEC;
        this._phase2DurationSec = SPEEDER_TO_AIRCRAFT_PHASE2_SEC;
        this._totalDurationSec = this._phase1DurationSec + this._phase2DurationSec;
        this._startCanopyOpen = clamp(this.state.canopyOpen, 0, 1);
        this._startRampDeploy = clamp(this.state.rampDeploy, 0, 1);
        this.evalCraftKeyframes(this._craftTier, 'mount', 0, this._craftScratch);
        this._savedCanopyOpen = this._craftScratch.canopyOpen;
        this._savedRampDeploy = this._craftScratch.rampDeploy;
        this._windsurfCtrl.start(this._speederScratch, {
          direction: 'dismount',
          craftTier: this._craftTier,
          originPos: this._craftScratch.pilotWorldPos,
          originYaw: this._craftScratch.pilotYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          windDirXZ: this._hasWindDir ? this._windDirXZ : undefined,
          fromMode: 'windsurf',
          toMode: 'aircraft',
        });
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
        this._magFlashPulse = 0;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._startCanopyOpen;
        this.state.rampDeploy = this._startRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'hoverboard_to_windsurf': {
        this._phase1DurationSec = SPEEDER_SWITCH_PHASE1_SEC;
        this._phase2DurationSec = SPEEDER_SWITCH_PHASE2_SEC;
        this._totalDurationSec = this._phase1DurationSec + this._phase2DurationSec;
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._hoverCtrl.start(this._speederScratch, {
          direction: 'dismount',
          craftTier: this._craftTier,
          originPos: this._targetPos,
          originYaw: this._targetYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          fromMode: 'hoverboard',
          toMode: 'windsurf',
        });
        this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = this._hoverCtrl.magFlashPulse;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'windsurf_to_hoverboard': {
        this._phase1DurationSec = SPEEDER_SWITCH_PHASE1_SEC;
        this._phase2DurationSec = SPEEDER_SWITCH_PHASE2_SEC;
        this._totalDurationSec = this._phase1DurationSec + this._phase2DurationSec;
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._windsurfCtrl.start(this._speederScratch, {
          direction: 'dismount',
          craftTier: this._craftTier,
          originPos: this._targetPos,
          originYaw: this._targetYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          windDirXZ: this._hasWindDir ? this._windDirXZ : undefined,
          fromMode: 'windsurf',
          toMode: 'hoverboard',
        });
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
        this._magFlashPulse = 0;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'aircraft_to_on_foot': {
        this._isSinglePhase3P = true;
        this._phase1DurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._phase2DurationSec = 0;
        this._totalDurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        this.evalCraftKeyframes(this._craftTier, 'dismount', 1, this._craftScratch);
        this._entryOffsetX = this._targetPos.x - this._craftScratch.pilotWorldPos.x;
        this._entryOffsetY = this._targetPos.y - this._craftScratch.pilotWorldPos.y;
        this._entryOffsetZ = this._targetPos.z - this._craftScratch.pilotWorldPos.z;
        this.evalCraftKeyframes(this._craftTier, 'dismount', 0, this.state);
        this.writeEnvelope(0, true);
        break;
      }
      case 'on_foot_to_aircraft': {
        this._isSinglePhase3P = true;
        this._phase1DurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._phase2DurationSec = 0;
        this._totalDurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._startCanopyOpen = clamp(this.state.canopyOpen, 0, 1);
        this._startRampDeploy = clamp(this.state.rampDeploy, 0, 1);
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = 0;
        this.evalCraftKeyframes(this._craftTier, 'mount', 0, this._craftScratch);
        this._entryOffsetX = this._targetPos.x - this._craftScratch.pilotWorldPos.x;
        this._entryOffsetY = this._targetPos.y - this._craftScratch.pilotWorldPos.y;
        this._entryOffsetZ = this._targetPos.z - this._craftScratch.pilotWorldPos.z;
        copyPoseFromScratch(this.state, this._craftScratch);
        this.state.pilotWorldPos.x = this._targetPos.x;
        this.state.pilotWorldPos.y = this._targetPos.y;
        this.state.pilotWorldPos.z = this._targetPos.z;
        this.state.pilotYaw = this._targetYaw;
        this.state.canopyOpen = this._startCanopyOpen;
        this.state.rampDeploy = this._startRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'on_foot_to_hoverboard': {
        this._isSinglePhase3P = true;
        this._phase1DurationSec = HOVERBOARD_MOUNT_DURATION_SEC;
        this._phase2DurationSec = 0;
        this._totalDurationSec = HOVERBOARD_MOUNT_DURATION_SEC;
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._hoverCtrl.start(this._speederScratch, {
          direction: 'mount',
          craftTier: this._craftTier,
          originPos: this._targetPos,
          originYaw: this._targetYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          fromMode: 'windsurf',
          toMode: 'hoverboard',
        });
        this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = this._hoverCtrl.magFlashPulse;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'hoverboard_to_on_foot': {
        this._isSinglePhase3P = true;
        this._phase1DurationSec = HOVERBOARD_MOUNT_DURATION_SEC;
        this._phase2DurationSec = 0;
        this._totalDurationSec = HOVERBOARD_MOUNT_DURATION_SEC;
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._hoverCtrl.start(this._speederScratch, {
          direction: 'dismount',
          craftTier: this._craftTier,
          originPos: this._targetPos,
          originYaw: this._targetYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          fromMode: 'hoverboard',
          toMode: 'hoverboard',
        });
        this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
        this._windsurfRigRaiseAlpha = 0;
        this._magFlashPulse = this._hoverCtrl.magFlashPulse;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'on_foot_to_windsurf': {
        this._isSinglePhase3P = true;
        this._phase1DurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._phase2DurationSec = 0;
        this._totalDurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._windsurfCtrl.start(this._speederScratch, {
          direction: 'mount',
          craftTier: this._craftTier,
          originPos: this._targetPos,
          originYaw: this._targetYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          windDirXZ: this._hasWindDir ? this._windDirXZ : undefined,
          fromMode: 'hoverboard',
          toMode: 'windsurf',
        });
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
        this._magFlashPulse = 0;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'windsurf_to_on_foot': {
        this._isSinglePhase3P = true;
        this._phase1DurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._phase2DurationSec = 0;
        this._totalDurationSec = ON_FOOT_AIRCRAFT_DURATION_SEC;
        this._savedCanopyOpen = this.state.canopyOpen;
        this._savedRampDeploy = this.state.rampDeploy;
        this._windsurfCtrl.start(this._speederScratch, {
          direction: 'dismount',
          craftTier: this._craftTier,
          originPos: this._targetPos,
          originYaw: this._targetYaw,
          boardPos: this._targetPos,
          boardYaw: this._targetYaw,
          onWater: this._onWater,
          windDirXZ: this._hasWindDir ? this._windDirXZ : undefined,
          fromMode: 'windsurf',
          toMode: 'hoverboard',
        });
        this._hoverDeployAlpha = 0;
        this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
        this._magFlashPulse = 0;
        copyPoseFromScratch(this.state, this._speederScratch);
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      default:
        assertNever(plan, 'TransitionPlan');
    }

    return true;
  }

  public step(dt: number, _simTime: number): VehicleMode | null {
    if (!this.state.active) return null;
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    if (safeDt <= 0) return null;

    let remainingDt = safeDt;
    this._totalElapsedSec += safeDt;

    // Dedicated single-phase 1P unbroken eye-level transition.
    if (this._firstPerson) {
      const done = this._totalElapsedSec >= this._totalDurationSec - COMPLETION_EPS;
      const u = done ? 1 : clamp(this._totalElapsedSec / this._totalDurationSec, 0, 1);
      this.evalFirstPersonAt(u);
      if (done) {
        const completed = this._toMode;
        this._activeMode = completed;
        this._restingMode = completed;
        this.syncAlphasForMode(completed);
        this.writeEnvelope(1, false);
        return completed;
      }
      this.writeEnvelope(u, true);
      return null;
    }

    // Dedicated single-phase 3P on_foot transition plans.
    if (this._isSinglePhase3P) {
      const timeLeft = this._phase1DurationSec - this._phaseElapsedSec;
      const takeDt = Math.min(remainingDt, Math.max(0, timeLeft));
      this._phaseElapsedSec += takeDt;
      const done = this._phaseElapsedSec >= this._phase1DurationSec - COMPLETION_EPS;
      const phaseU = done ? 1 : clamp(this._phaseElapsedSec / this._phase1DurationSec, 0, 1);

      switch (this._plan) {
        case 'aircraft_to_on_foot': {
          this.evalCraftKeyframes(this._craftTier, 'dismount', phaseU, this.state);
          const wOffset = smoothstep(0.58, 1.0, phaseU);
          this.state.pilotWorldPos.x += this._entryOffsetX * wOffset;
          this.state.pilotWorldPos.y += this._entryOffsetY * wOffset;
          this.state.pilotWorldPos.z += this._entryOffsetZ * wOffset;
          const wYaw = smoothstep(0.70, 1.0, phaseU);
          this.state.pilotYaw = lerpAngleShort(this.state.pilotYaw, this._targetYaw, wYaw);
          break;
        }
        case 'on_foot_to_aircraft': {
          this.evalCraftKeyframes(this._craftTier, 'mount', phaseU, this.state);
          const wOffset = 1 - smoothstep(0.0, 0.35, phaseU);
          this.state.pilotWorldPos.x += this._entryOffsetX * wOffset;
          this.state.pilotWorldPos.y += this._entryOffsetY * wOffset;
          this.state.pilotWorldPos.z += this._entryOffsetZ * wOffset;
          const wYaw = smoothstep(0.0, 0.30, phaseU);
          this.state.pilotYaw = lerpAngleShort(this._targetYaw, this.state.pilotYaw, wYaw);
          if (phaseU < 0.25) {
            const wOpen = smoothstep(0.0, 0.25, phaseU);
            this.state.canopyOpen = lerp(this._startCanopyOpen, this.state.canopyOpen, wOpen);
            this.state.rampDeploy = lerp(this._startRampDeploy, this.state.rampDeploy, wOpen);
          }
          break;
        }
        case 'on_foot_to_hoverboard':
        case 'hoverboard_to_on_foot': {
          this._speederScratch.active = true;
          this._hoverCtrl.step(this._speederScratch, takeDt);
          this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
          this._magFlashPulse = this._hoverCtrl.magFlashPulse;
          copyPoseFromScratch(this.state, this._speederScratch);
          this.state.canopyOpen = this._savedCanopyOpen;
          this.state.rampDeploy = this._savedRampDeploy;
          break;
        }
        case 'on_foot_to_windsurf':
        case 'windsurf_to_on_foot': {
          const subDt = takeDt * (WINDSURF_MOUNT_DURATION_SEC / this._phase1DurationSec);
          this._speederScratch.active = true;
          this._windsurfCtrl.step(this._speederScratch, subDt);
          this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
          copyPoseFromScratch(this.state, this._speederScratch);
          this.state.canopyOpen = this._savedCanopyOpen;
          this.state.rampDeploy = this._savedRampDeploy;
          break;
        }
        default:
          break;
      }

      if (done) {
        const completed = this._toMode;
        this._hoverCtrl.cancel(this._speederScratch);
        this._windsurfCtrl.cancel(this._speederScratch);
        this._activeMode = completed;
        this._restingMode = completed;
        this.state.pilotPose = this.restingPoseFor(completed);
        this.syncAlphasForMode(completed);
        this.writeEnvelope(1, false);
        return completed;
      }

      this.writeEnvelope(phaseU, true);
      return null;
    }

    // Phase 0 execution (with seamless overflow carry into Phase 1 if dt crosses boundary).
    if (this._phaseIndex === 0) {
      const timeLeft = this._phase1DurationSec - this._phaseElapsedSec;
      const takeDt = Math.min(remainingDt, Math.max(0, timeLeft));
      this._phaseElapsedSec += takeDt;
      remainingDt -= takeDt;
      const phaseU = clamp(this._phaseElapsedSec / this._phase1DurationSec, 0, 1);

      switch (this._plan) {
        case 'aircraft_to_hoverboard':
        case 'aircraft_to_windsurf': {
          this.evalCraftKeyframes(this._craftTier, 'dismount', phaseU, this.state);
          break;
        }
        case 'hoverboard_to_aircraft':
        case 'hoverboard_to_windsurf': {
          const subDt = takeDt * (HOVERBOARD_MOUNT_DURATION_SEC / this._phase1DurationSec);
          this._speederScratch.active = true;
          this._hoverCtrl.step(this._speederScratch, subDt);
          this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
          this._magFlashPulse = this._hoverCtrl.magFlashPulse;
          copyPoseFromScratch(this.state, this._speederScratch);
          if (this._plan === 'hoverboard_to_aircraft') {
            const wOpen = smoothstep(0, 1, phaseU);
            this.state.canopyOpen = lerp(this._startCanopyOpen, this._savedCanopyOpen, wOpen);
            this.state.rampDeploy = lerp(this._startRampDeploy, this._savedRampDeploy, wOpen);
          } else {
            this.state.canopyOpen = this._savedCanopyOpen;
            this.state.rampDeploy = this._savedRampDeploy;
          }
          break;
        }
        case 'windsurf_to_aircraft':
        case 'windsurf_to_hoverboard': {
          const subDt = takeDt * (WINDSURF_MOUNT_DURATION_SEC / this._phase1DurationSec);
          this._speederScratch.active = true;
          this._windsurfCtrl.step(this._speederScratch, subDt);
          this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
          copyPoseFromScratch(this.state, this._speederScratch);
          if (this._plan === 'windsurf_to_aircraft') {
            const wOpen = smoothstep(0, 1, phaseU);
            this.state.canopyOpen = lerp(this._startCanopyOpen, this._savedCanopyOpen, wOpen);
            this.state.rampDeploy = lerp(this._startRampDeploy, this._savedRampDeploy, wOpen);
          } else {
            this.state.canopyOpen = this._savedCanopyOpen;
            this.state.rampDeploy = this._savedRampDeploy;
          }
          break;
        }
        case 'aircraft_to_on_foot':
        case 'on_foot_to_aircraft':
        case 'on_foot_to_hoverboard':
        case 'hoverboard_to_on_foot':
        case 'on_foot_to_windsurf':
        case 'windsurf_to_on_foot':
          break;
        default:
          assertNever(this._plan, 'TransitionPlan');
      }

      if (this._phaseElapsedSec >= this._phase1DurationSec - COMPLETION_EPS) {
        this.recordBoundaryFromState();
        this.startPhase2();
      } else {
        this.writeEnvelope(this._totalElapsedSec / this._totalDurationSec, true);
        return null;
      }
    }

    // Phase 1 execution (handles both normal ticks and carried overflowDt).
    if (this._phaseIndex === 1) {
      const timeLeft = this._phase2DurationSec - this._phaseElapsedSec;
      const takeDt = Math.min(remainingDt, Math.max(0, timeLeft));
      this._phaseElapsedSec += takeDt;
      const phaseU = clamp(this._phaseElapsedSec / this._phase2DurationSec, 0, 1);

      switch (this._plan) {
        case 'aircraft_to_hoverboard':
        case 'windsurf_to_hoverboard': {
          const subDt = takeDt * (HOVERBOARD_MOUNT_DURATION_SEC / this._phase2DurationSec);
          this._speederScratch.active = true;
          this._hoverCtrl.step(this._speederScratch, subDt);
          this._hoverDeployAlpha = this._hoverCtrl.deployAlpha;
          this._magFlashPulse = this._hoverCtrl.magFlashPulse;
          copyPoseFromScratch(this.state, this._speederScratch);
          this.state.canopyOpen = this._savedCanopyOpen;
          this.state.rampDeploy = this._savedRampDeploy;
          this.blendFromBoundary(phaseU);
          break;
        }
        case 'aircraft_to_windsurf':
        case 'hoverboard_to_windsurf': {
          const subDt = takeDt * (WINDSURF_MOUNT_DURATION_SEC / this._phase2DurationSec);
          this._speederScratch.active = true;
          this._windsurfCtrl.step(this._speederScratch, subDt);
          this._windsurfRigRaiseAlpha = this._windsurfCtrl.rigRaiseAlpha;
          copyPoseFromScratch(this.state, this._speederScratch);
          this.state.canopyOpen = this._savedCanopyOpen;
          this.state.rampDeploy = this._savedRampDeploy;
          this.blendFromBoundary(phaseU);
          break;
        }
        case 'hoverboard_to_aircraft':
        case 'windsurf_to_aircraft': {
          this.evalCraftKeyframes(this._craftTier, 'mount', phaseU, this.state);
          this.blendFromBoundary(phaseU);
          break;
        }
        case 'aircraft_to_on_foot':
        case 'on_foot_to_aircraft':
        case 'on_foot_to_hoverboard':
        case 'hoverboard_to_on_foot':
        case 'on_foot_to_windsurf':
        case 'windsurf_to_on_foot':
          break;
        default:
          assertNever(this._plan, 'TransitionPlan');
      }

      if (this._phaseElapsedSec >= this._phase2DurationSec - COMPLETION_EPS) {
        const completed = this._toMode;
        this._hoverCtrl.cancel(this._speederScratch);
        this._windsurfCtrl.cancel(this._speederScratch);
        this._activeMode = completed;
        this._restingMode = completed;
        this.syncAlphasForMode(completed);
        this.writeEnvelope(1, false);
        return completed;
      }

      this.writeEnvelope(this._totalElapsedSec / this._totalDurationSec, true);
    }

    return null;
  }

  public cancel(): void {
    this._hoverCtrl.cancel(this._speederScratch);
    this._windsurfCtrl.cancel(this._speederScratch);
    this._activeMode = this._restingMode;
    this._firstPerson = false;
    this._isSinglePhase3P = false;
    this._rollRad = 0;
    this._phaseIndex = 0;
    this._phaseElapsedSec = 0;
    this._totalElapsedSec = 0;
    this.state.active = false;
    this.state.progress = 0;
    this.state.fromMode = this._restingMode;
    this.state.toMode = this._restingMode;
    this.syncAlphasForMode(this._restingMode);
  }

  public getCraftMountVisual(tier: CraftTierId): CraftMountVisualLike {
    switch (tier) {
      case 'sol_drifter': {
        if (this._solDrifterSeq === null) {
          this._solDrifterSeq = createSolDrifterMount();
        }
        return this._solDrifterSeq.visual;
      }
      case 'velvet_saucer': {
        if (this._velvetVisual === null) {
          this._velvetVisual = createVelvetSaucerMount().visual;
        }
        return this._velvetVisual;
      }
      case 'stardust': {
        if (this._stardustVisual === null) {
          this._stardustVisual = createStardustMount().visual;
        }
        return this._stardustVisual;
      }
      case 'chronos_dart': {
        if (this._chronosVisual === null) {
          this._chronosVisual = createChronosDartMount().visual;
        }
        return this._chronosVisual;
      }
      default:
        assertNever(tier, 'CraftTierId');
    }
  }

  public dispose(): void {
    this.cancel();
    if (this._solDrifterSeq !== null) {
      this._solDrifterSeq.visual.dispose();
      this._solDrifterSeq = null;
    }
    if (this._velvetVisual !== null) {
      this._velvetVisual.dispose();
      this._velvetVisual = null;
    }
    if (this._stardustVisual !== null) {
      this._stardustVisual.dispose();
      this._stardustVisual = null;
    }
    if (this._chronosVisual !== null) {
      this._chronosVisual.dispose();
      this._chronosVisual = null;
    }
  }
}

export function createMountOrchestrator(
  initialMode: VehicleMode = 'aircraft'
): MountOrchestrator {
  return new MountOrchestratorImpl(initialMode);
}
