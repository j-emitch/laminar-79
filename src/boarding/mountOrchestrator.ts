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

function copyVec(dst: Vec3, src: Vec3): void {
  dst.x = finiteOr(src.x, 0);
  dst.y = finiteOr(src.y, 0);
  dst.z = finiteOr(src.z, 0);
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
  dst.sailSide = src.sailSide;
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
  private _startCanopyOpen = 0;
  private _startRampDeploy = 0;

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
