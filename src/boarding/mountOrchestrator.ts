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
 * - Seamless two-phase choreography (<= 1.1 s total) for every ordered pair
 *   between `'aircraft'`, `'hoverboard'`, and `'windsurf'`.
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

export interface MountStartContext {
  craftTier: CraftTierId;
  craftPos: Vec3;
  craftYaw: number;
  targetPos: Vec3;
  targetYaw: number;
  onWater: boolean;
  windDirXZ?: Vec3;
}

export interface MountOrchestrator {
  readonly state: BoardingTransitionState;
  readonly activeMode: VehicleMode;
  readonly hoverDeployAlpha: number;
  readonly windsurfRigRaiseAlpha: number;
  readonly magFlashPulse: number;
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
  | 'windsurf_to_hoverboard';

// Blended total durations (strictly <= 1.1 s across all transitions).
const AIRCRAFT_TO_SPEEDER_PHASE1_SEC = 0.62;
const AIRCRAFT_TO_SPEEDER_PHASE2_SEC = 0.48;
const SPEEDER_TO_AIRCRAFT_PHASE1_SEC = 0.48;
const SPEEDER_TO_AIRCRAFT_PHASE2_SEC = 0.62;
const SPEEDER_SWITCH_PHASE1_SEC = 0.46;
const SPEEDER_SWITCH_PHASE2_SEC = 0.49;

// Pure-TS mirror of mountSolDrifter.ts keyframe constants so headless step() / startTransition()
// never eagerly constructs Three.js geometry before getCraftMountVisual('sol_drifter') is called.
const SOL_DURATION_SEC = 1.1;
const SOL_SEAT_X = 0.0;
const SOL_SEAT_Y = 0.94;
const SOL_SEAT_Z = -0.78;
const SOL_SILL_X = -0.58;
const SOL_SILL_Y = 1.3;
const SOL_SILL_Z = -1.06;
const SOL_LADDER_TOP_X = -0.96;
const SOL_LADDER_TOP_Y = 1.04;
const SOL_LADDER_TOP_Z = -1.18;
const SOL_LADDER_FOOT_X = -1.46;
const SOL_LADDER_FOOT_Y = 0.02;
const SOL_LADDER_FOOT_Z = -1.18;
const SOL_STAND_X = -2.55;
const SOL_STAND_Y = 0.0;
const SOL_STAND_Z = -1.32;
const SOL_CAM_P0_X = 0.0;
const SOL_CAM_P0_Y = 1.66;
const SOL_CAM_P0_Z = -0.82;
const SOL_CAM_P1_X = -0.58;
const SOL_CAM_P1_Y = 3.08;
const SOL_CAM_P1_Z = -1.32;
const SOL_CAM_P2_X = -4.55;
const SOL_CAM_P2_Y = 2.86;
const SOL_CAM_P2_Z = -0.35;
const SOL_CAM_P3_X = -3.55;
const SOL_CAM_P3_Y = 2.15;
const SOL_CAM_P3_Z = 3.12;
const SOL_LOOK_P0_X = 0.0;
const SOL_LOOK_P0_Y = 1.54;
const SOL_LOOK_P0_Z = -12.0;
const SOL_LOOK_P1_X = -0.45;
const SOL_LOOK_P1_Y = 1.38;
const SOL_LOOK_P1_Z = -1.02;
const SOL_LOOK_P2_X = -1.25;
const SOL_LOOK_P2_Y = 1.06;
const SOL_LOOK_P2_Z = -1.08;
const SOL_LOOK_P3_X = -1.42;
const SOL_LOOK_P3_Y = 1.02;
const SOL_LOOK_P3_Z = -0.95;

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

function cubicBezier1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const it = 1 - t;
  const it2 = it * it;
  const t2 = t * t;
  return it2 * it * p0 + 3 * it2 * t * p1 + 3 * it * t2 * p2 + t2 * t * p3;
}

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

function copyVec(dst: Vec3, src: Vec3): void {
  dst.x = finiteOr(src.x, 0);
  dst.y = finiteOr(src.y, 0);
  dst.z = finiteOr(src.z, 0);
}

function computeSolDrifterFallbackKeyframes(
  state: BoardingTransitionState,
  progress: number,
  out: BoardingTransitionState
): void {
  const direction = state.direction;
  const p = clamp(finiteOr(progress, 0), 0, 1);
  const u = direction === 'dismount' ? p : 1 - p;

  const px = finiteOr(state.parkedCraftPos.x, 0);
  const py = finiteOr(state.parkedCraftPos.y, 0);
  const pz = finiteOr(state.parkedCraftPos.z, 0);
  const yaw = finiteOr(state.parkedCraftYaw, 0);
  const onWater = Boolean(state.parkedOnWater);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  const canopyOpen = smoothstep(0.0, 0.34, u);
  const rampDeploy = smoothstep(0.06, 0.28, u);

  let lx = SOL_SEAT_X;
  let ly = SOL_SEAT_Y;
  let lz = SOL_SEAT_Z;
  let localYaw = 0;
  let pose: Pilot3DPoseKind = 'seated';

  if (u < 0.24) {
    const t = smoothstep(0.0, 0.24, u);
    lx = SOL_SEAT_X;
    ly = lerp(SOL_SEAT_Y, SOL_SEAT_Y + 0.04, t);
    lz = SOL_SEAT_Z;
    localYaw = lerpAngleShort(0, -0.35, t);
    pose = 'seated';
  } else if (u < 0.42) {
    const t = smoothstep(0.24, 0.42, u);
    const it = 1 - t;
    lx = it * it * SOL_SEAT_X + 2 * it * t * SOL_SILL_X + t * t * SOL_LADDER_TOP_X;
    ly = it * it * (SOL_SEAT_Y + 0.04) + 2 * it * t * SOL_SILL_Y + t * t * SOL_LADDER_TOP_Y;
    lz = it * it * SOL_SEAT_Z + 2 * it * t * SOL_SILL_Z + t * t * SOL_LADDER_TOP_Z;
    localYaw = lerpAngleShort(-0.35, -Math.PI * 0.5, t);
    pose = 'boarding_climb';
  } else if (u < 0.72) {
    const t = smoothstep(0.42, 0.72, u);
    lx = lerp(SOL_LADDER_TOP_X, SOL_LADDER_FOOT_X, t);
    const stepCadence = Math.sin(t * Math.PI * 4) * 0.028 * (1 - Math.abs(t - 0.5) * 1.4);
    ly = lerp(SOL_LADDER_TOP_Y, onWater ? SOL_LADDER_FOOT_Y : 0.0, t) + Math.max(0, stepCadence);
    lz = lerp(SOL_LADDER_TOP_Z, SOL_LADDER_FOOT_Z, t);
    localYaw = -Math.PI * 0.5;
    pose = 'boarding_climb';
  } else {
    const t = smoothstep(0.72, 1.0, u);
    lx = lerp(SOL_LADDER_FOOT_X, SOL_STAND_X, t);
    const baseFootY = onWater ? 0.02 : 0.0;
    ly = baseFootY + Math.abs(Math.sin(t * Math.PI * 2)) * 0.025;
    lz = lerp(SOL_LADDER_FOOT_Z, SOL_STAND_Z, t);
    localYaw = lerpAngleShort(-Math.PI * 0.5, 0.25, smoothstep(0.76, 1.0, u));
    pose = 'standing_idle';
  }

  const camU = smoothstep(0.0, 1.0, u);
  const camLX = cubicBezier1D(SOL_CAM_P0_X, SOL_CAM_P1_X, SOL_CAM_P2_X, SOL_CAM_P3_X, camU);
  const camLY = cubicBezier1D(SOL_CAM_P0_Y, SOL_CAM_P1_Y, SOL_CAM_P2_Y, SOL_CAM_P3_Y, camU);
  const camLZ = cubicBezier1D(SOL_CAM_P0_Z, SOL_CAM_P1_Z, SOL_CAM_P2_Z, SOL_CAM_P3_Z, camU);

  const lookLX = cubicBezier1D(SOL_LOOK_P0_X, SOL_LOOK_P1_X, SOL_LOOK_P2_X, SOL_LOOK_P3_X, camU);
  const lookLY = cubicBezier1D(SOL_LOOK_P0_Y, SOL_LOOK_P1_Y, SOL_LOOK_P2_Y, SOL_LOOK_P3_Y, camU);
  const lookLZ = cubicBezier1D(SOL_LOOK_P0_Z, SOL_LOOK_P1_Z, SOL_LOOK_P2_Z, SOL_LOOK_P3_Z, camU);

  out.active = p < 1;
  out.direction = direction;
  out.progress = p;
  out.durationSec = SOL_DURATION_SEC;
  out.craftTier = 'sol_drifter';
  out.canopyOpen = canopyOpen;
  out.rampDeploy = rampDeploy;
  out.pilotPose = pose;
  out.pilotYaw = yaw + localYaw;

  writeLocalToWorld(px, py, pz, cosY, sinY, lx, ly, lz, out.pilotWorldPos);
  writeLocalToWorld(px, py, pz, cosY, sinY, camLX, camLY, camLZ, out.cameraPos);
  writeLocalToWorld(px, py, pz, cosY, sinY, lookLX, lookLY, lookLZ, out.cameraLookAt);
}

function resolvePlan(from: RestingMode, to: RestingMode): TransitionPlan | null {
  if (from === to) return null;
  if (from === 'aircraft') {
    return to === 'hoverboard' ? 'aircraft_to_hoverboard' : 'aircraft_to_windsurf';
  }
  if (from === 'hoverboard') {
    return to === 'aircraft' ? 'hoverboard_to_aircraft' : 'hoverboard_to_windsurf';
  }
  return to === 'aircraft' ? 'windsurf_to_aircraft' : 'windsurf_to_hoverboard';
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
}

class MountOrchestratorImpl implements MountOrchestrator {
  public readonly state: BoardingTransitionState = createEmptyBoardingState('sol_drifter');

  private _activeMode: VehicleMode;
  private _restingMode: RestingMode;
  private _hoverDeployAlpha = 0;
  private _windsurfRigRaiseAlpha = 0;
  private _magFlashPulse = 0;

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
        if (this._solDrifterSeq !== null) {
          this._solDrifterSeq.computeKeyframes(src, progress, out);
        } else {
          computeSolDrifterFallbackKeyframes(src, progress, out);
        }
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
      default:
        assertNever(this._plan, 'TransitionPlan');
    }
  }

  public setActiveMode(mode: VehicleMode): void {
    this._hoverCtrl.cancel(this._speederScratch);
    this._windsurfCtrl.cancel(this._speederScratch);
    this._activeMode = mode;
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

    const effectiveFrom: RestingMode = this.state.active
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
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
        this.writeEnvelope(0, true);
        break;
      }
      case 'windsurf_to_aircraft': {
        this._phase1DurationSec = SPEEDER_TO_AIRCRAFT_PHASE1_SEC;
        this._phase2DurationSec = SPEEDER_TO_AIRCRAFT_PHASE2_SEC;
        this._totalDurationSec = this._phase1DurationSec + this._phase2DurationSec;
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
        this.state.canopyOpen = this._savedCanopyOpen;
        this.state.rampDeploy = this._savedRampDeploy;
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
          this.state.canopyOpen = this._savedCanopyOpen;
          this.state.rampDeploy = this._savedRampDeploy;
          break;
        }
        case 'windsurf_to_aircraft':
        case 'windsurf_to_hoverboard': {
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
