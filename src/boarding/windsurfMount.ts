import type { Vec3 } from '../sim/math';
import { clamp, lerp, smoothstep } from '../sim/math';
import type { CraftTierId } from '../sim/types';
import type {
  BoardingTransitionState,
  Pilot3DPoseKind,
  VehicleMode,
} from '../sim/vehicleMode';

/** Exact choreography duration (seconds) for both mount and dismount. */
export const WINDSURF_MOUNT_DURATION_SEC = 0.95;

// Matches src/speeders/windsurfModel.ts deck stance anchor (bow = -Z, stern = +Z, +X = starboard).
const BOARD_PILOT_OFFSET_SIDE = 0.15;
const BOARD_PILOT_OFFSET_UP = 0.095;
const BOARD_PILOT_OFFSET_AFT = 0.38;

// Critically damped spring decay parameter (strictly monotonic on [0, 1]).
const SPRING_STIFFNESS_K = 5.6;
const SPRING_NORM_FACTOR =
  1 - (1 + SPRING_STIFFNESS_K) * Math.exp(-SPRING_STIFFNESS_K);
const SPRING_SMOOTHSTEP_BLEND = 0.22;

const TWO_PI = Math.PI * 2;
const COMPLETION_EPS = 1e-9;

export interface WindsurfMountStartOpts {
  direction: 'mount' | 'dismount';
  craftTier: CraftTierId;
  originPos: Vec3;
  originYaw: number;
  boardPos: Vec3;
  boardYaw: number;
  onWater: boolean;
  windDirXZ?: Vec3;
  fromMode?: 'aircraft' | 'hoverboard' | 'windsurf';
  toMode?: 'aircraft' | 'hoverboard' | 'windsurf';
}

export interface WindsurfMountController {
  readonly rigRaiseAlpha: number;
  readonly active: boolean;
  start(state: BoardingTransitionState, opts: WindsurfMountStartOpts): void;
  /** Advances choreography by `dt` seconds. Returns `true` only on the completion tick. */
  step(state: BoardingTransitionState, dt: number): boolean;
  cancel(state: BoardingTransitionState): void;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeAngle(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = (rad + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

function lerpAngle(a: number, b: number, t: number): number {
  const from = normalizeAngle(a);
  const delta = normalizeAngle(b - from);
  return normalizeAngle(from + delta * t);
}

/**
 * Normalized critically damped spring ease blended softly with smoothstep.
 * Both terms have strictly positive derivatives on (0, 1), guaranteeing strict
 * monotonicity with zero overshoot while easing softly at both latches.
 */
function springMastEase01(u: number): number {
  const t = clamp(u, 0, 1);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const springRaw = 1 - (1 + SPRING_STIFFNESS_K * t) * Math.exp(-SPRING_STIFFNESS_K * t);
  const spring01 = springRaw / SPRING_NORM_FACTOR;
  const smooth01 = smoothstep(0, 1, t);
  return clamp(lerp(spring01, smooth01, SPRING_SMOOTHSTEP_BLEND), 0, 1);
}

function resolveModes(
  direction: 'mount' | 'dismount',
  fromOpt: 'aircraft' | 'hoverboard' | 'windsurf' | undefined,
  toOpt: 'aircraft' | 'hoverboard' | 'windsurf' | undefined
): { fromMode: VehicleMode; toMode: VehicleMode } {
  const fromMode: VehicleMode =
    fromOpt ?? (direction === 'mount' ? 'aircraft' : 'windsurf');
  const toMode: VehicleMode =
    toOpt ?? (direction === 'mount' ? 'windsurf' : 'aircraft');
  return { fromMode, toMode };
}

class WindsurfMountControllerImpl implements WindsurfMountController {
  private _active = false;
  private _direction: 'mount' | 'dismount' = 'mount';
  private _fromMode: VehicleMode = 'aircraft';
  private _toMode: VehicleMode = 'windsurf';
  private _elapsedSec = 0;
  private _rigRaiseAlpha = 0;

  private _originX = 0;
  private _originY = 0;
  private _originZ = 0;
  private _originYaw = 0;

  private _boardX = 0;
  private _boardY = 0;
  private _boardZ = 0;
  private _boardYaw = 0;

  private _standX = 0;
  private _standY = 0;
  private _standZ = 0;

  private _onWater = false;
  private _sailSide: 1 | -1 = 1;
  private _windX = 1;
  private _windZ = 0;
  private _windBiasAz = 0;

  get rigRaiseAlpha(): number {
    return this._rigRaiseAlpha;
  }

  get active(): boolean {
    return this._active;
  }

  start(state: BoardingTransitionState, opts: WindsurfMountStartOpts): void {
    const direction = opts.direction === 'dismount' ? 'dismount' : 'mount';
    const { fromMode, toMode } = resolveModes(direction, opts.fromMode, opts.toMode);

    const originX = finiteOr(opts.originPos?.x, 0);
    const originY = finiteOr(opts.originPos?.y, 0);
    const originZ = finiteOr(opts.originPos?.z, 0);
    const originYaw = normalizeAngle(opts.originYaw);

    const boardX = finiteOr(opts.boardPos?.x, originX);
    const boardY = finiteOr(opts.boardPos?.y, originY);
    const boardZ = finiteOr(opts.boardPos?.z, originZ);
    const boardYaw = normalizeAngle(opts.boardYaw);

    // Three.js rotation.order = 'YXZ' basis: local +X = (cos, 0, -sin), local +Z = (sin, 0, cos).
    const cosB = Math.cos(boardYaw);
    const sinB = Math.sin(boardYaw);
    const rightX = cosB;
    const rightZ = -sinB;
    const aftX = sinB;
    const aftZ = cosB;

    // Default to starboard beam-reach wind when windDirXZ is omitted or degenerate.
    let wx = finiteOr(opts.windDirXZ?.x ?? rightX, rightX);
    let wz = finiteOr(opts.windDirXZ?.z ?? rightZ, rightZ);
    const wLen = Math.hypot(wx, wz);
    if (wLen < 1e-4) {
      wx = rightX;
      wz = rightZ;
    } else {
      wx /= wLen;
      wz /= wLen;
    }

    const windOnRight = wx * rightX + wz * rightZ;
    const windOnAft = wx * aftX + wz * aftZ;
    const sailSide: 1 | -1 = windOnRight >= 0 ? 1 : -1;

    // Subtle azimuth trim so the camera catches the cambered billowing wing-sail profile.
    const windBiasAz = clamp(windOnAft * 0.2, -0.2, 0.2);

    this._active = true;
    this._direction = direction;
    this._fromMode = fromMode;
    this._toMode = toMode;
    this._elapsedSec = 0;
    this._rigRaiseAlpha = direction === 'mount' ? 0 : 1;

    this._originX = originX;
    this._originY = originY;
    this._originZ = originZ;
    this._originYaw = originYaw;

    this._boardX = boardX;
    this._boardY = boardY;
    this._boardZ = boardZ;
    this._boardYaw = boardYaw;

    this._standX = boardX + rightX * (sailSide * BOARD_PILOT_OFFSET_SIDE) + aftX * BOARD_PILOT_OFFSET_AFT;
    this._standY = boardY + BOARD_PILOT_OFFSET_UP;
    this._standZ = boardZ + rightZ * (sailSide * BOARD_PILOT_OFFSET_SIDE) + aftZ * BOARD_PILOT_OFFSET_AFT;

    this._onWater = Boolean(opts.onWater);
    this._sailSide = sailSide;
    this._windX = wx;
    this._windZ = wz;
    this._windBiasAz = windBiasAz;

    state.active = true;
    state.direction = direction;
    state.fromMode = fromMode;
    state.toMode = toMode;
    state.craftTier = opts.craftTier;
    state.progress = 0;
    state.durationSec = WINDSURF_MOUNT_DURATION_SEC;
    state.parkedCraftPos.x = originX;
    state.parkedCraftPos.y = originY;
    state.parkedCraftPos.z = originZ;
    state.parkedCraftYaw = originYaw;
    state.parkedOnWater = this._onWater;

    this.applyFrame(state, 0);
  }

  step(state: BoardingTransitionState, dt: number): boolean {
    if (!this._active || !state.active) {
      return false;
    }

    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this._elapsedSec += safeDt;

    const rawU = this._elapsedSec / WINDSURF_MOUNT_DURATION_SEC;
    const completed = rawU >= 1 - COMPLETION_EPS;
    const u = completed ? 1 : clamp(rawU, 0, 1);

    this.applyFrame(state, u);

    if (completed) {
      this._rigRaiseAlpha = this._direction === 'mount' ? 1 : 0;
      this._active = false;
      state.progress = 1;
      state.active = false;
      return true;
    }

    return false;
  }

  cancel(state: BoardingTransitionState): void {
    this._active = false;
    this._rigRaiseAlpha = clamp(finiteOr(this._rigRaiseAlpha, 0), 0, 1);
    state.active = false;
    state.progress = 0;
  }

  /** Zero-allocation per-frame solver writing directly into `state`. */
  private applyFrame(state: BoardingTransitionState, u: number): void {
    const isMount = this._direction === 'mount';
    const ease = springMastEase01(u);
    const rigAlpha = isMount ? ease : 1 - ease;
    this._rigRaiseAlpha = rigAlpha;
    state.progress = u;
    state.sailSide = this._sailSide;

    const onWater = this._onWater;
    const side = this._sailSide;
    const boardYaw = this._boardYaw;
    const originYaw = this._originYaw;

    // 1. Pilot pose transitions across mount / dismount milestones.
    let pose: Pilot3DPoseKind;
    if (isMount) {
      if (u < 0.24) {
        pose = 'standing_idle';
      } else if (u < 0.78) {
        pose = 'boarding_climb';
      } else {
        pose = 'windsurf_stance';
      }
    } else {
      if (u < 0.22) {
        pose = 'windsurf_stance';
      } else if (u < 0.76) {
        pose = 'boarding_climb';
      } else {
        pose = 'standing_idle';
      }
    }
    state.pilotPose = pose;

    // 2. Pilot step trajectory (water chop / gunwale clearance vs crisp dry deck stride).
    const originX = this._originX;
    const originY = this._originY;
    const originZ = this._originZ;
    const standX = this._standX;
    const standY = this._standY;
    const standZ = this._standZ;

    const stepDistXZ = Math.hypot(standX - originX, standZ - originZ);
    const baseArc = onWater ? 0.42 : 0.26;
    const arcHeight = stepDistXZ < 1e-3 ? baseArc * 0.65 : baseArc;

    const stepU = isMount ? smoothstep(0.14, 0.76, u) : smoothstep(0.22, 0.84, u);
    const arc = Math.sin(stepU * Math.PI) * arcHeight;

    let pilotX: number;
    let pilotY: number;
    let pilotZ: number;
    let pilotYaw: number;

    if (isMount) {
      pilotX = lerp(originX, standX, stepU);
      pilotY = lerp(originY, standY, stepU) + arc;
      pilotZ = lerp(originZ, standZ, stepU);
      pilotYaw = lerpAngle(originYaw, boardYaw, smoothstep(0.12, 0.78, u));
    } else {
      pilotX = lerp(standX, originX, stepU);
      pilotY = lerp(standY, originY, stepU) + arc;
      pilotZ = lerp(standZ, originZ, stepU);
      pilotYaw = lerpAngle(boardYaw, originYaw, smoothstep(0.24, 0.9, u));
    }

    state.pilotWorldPos.x = finiteOr(pilotX, this._boardX);
    state.pilotWorldPos.y = finiteOr(pilotY, this._boardY);
    state.pilotWorldPos.z = finiteOr(pilotZ, this._boardZ);
    state.pilotYaw = normalizeAngle(pilotYaw);

    // 3. Parked aircraft canopy & ramp state when transitioning to/from 'aircraft'.
    if (this._fromMode === 'aircraft' && isMount) {
      const closeT = smoothstep(0.12, 0.86, u);
      state.canopyOpen = clamp(1 - closeT, 0, 1);
      state.rampDeploy = clamp(1 - smoothstep(0.08, 0.72, u), 0, 1);
    } else if (this._toMode === 'aircraft' && !isMount) {
      state.canopyOpen = clamp(smoothstep(0.2, 0.92, u), 0, 1);
      state.rampDeploy = clamp(smoothstep(0.14, 0.84, u), 0, 1);
    } else {
      state.canopyOpen = 0;
      state.rampDeploy = 0;
    }

    // 4. Sweeping cinematic camera framing the mast raise & billowing wing-sail.
    const waterCamLift = onWater ? 0.35 : 0.0;
    const minSafeCamY = Math.max(originY, this._boardY) + 0.65 + waterCamLift * 0.4;
    const boardX = this._boardX;
    const boardY = this._boardY;
    const boardZ = this._boardZ;

    // Slight wind-aligned look offset shifts gaze toward the billowing leeward wing belly.
    const billowShift = 0.28 * rigAlpha;
    const windLookX = -this._windX * billowShift;
    const windLookZ = -this._windZ * billowShift;

    let camX: number;
    let camY: number;
    let camZ: number;
    let lookX: number;
    let lookY: number;
    let lookZ: number;

    if (isMount) {
      // Sweep from low stern-quarter rail view -> wide beam-hero mast-raise arc -> sailing chase angle.
      const sweep1 = smoothstep(0.0, 0.56, u);
      const sweep2 = smoothstep(0.46, 1.0, u);
      const peakBell = Math.sin(u * Math.PI);

      const azStart = side * -0.68 + this._windBiasAz * 0.5;
      const azMid = side * 0.92 + this._windBiasAz;
      const azEnd = side * 0.36 + this._windBiasAz * 0.4;
      const az = boardYaw + lerp(lerp(azStart, azMid, sweep1), azEnd, sweep2);

      const dist = lerp(4.4, 5.8, smoothstep(0.0, 1.0, u)) + 0.55 * peakBell;
      const height = lerp(1.55, 2.25, smoothstep(0.0, 1.0, u)) + 0.35 * peakBell + waterCamLift;

      // Orbit offset uses aft (+Z = sin, cos) rotated by world azimuth `az`.
      const sinAz = Math.sin(az);
      const cosAz = Math.cos(az);
      camX = boardX + sinAz * dist;
      camY = Math.max(boardY + height, minSafeCamY);
      camZ = boardZ + cosAz * dist;

      const focusBoardW = smoothstep(0.0, 0.55, u);
      lookX = lerp(pilotX, boardX, focusBoardW) + windLookX;
      lookY = lerp(boardY + 1.05, boardY + 1.55, ease) + 0.32 * peakBell;
      lookZ = lerp(pilotZ, boardZ, focusBoardW) + windLookZ;
    } else {
      // Sweep from windsurf sailing chase -> wide furl overview -> parked craft / target mode.
      const wideBell = Math.sin(u * Math.PI);
      const boardAz = boardYaw + side * (0.36 + 0.58 * smoothstep(0.0, 0.58, u)) + this._windBiasAz * (1 - u);
      const boardDist = 5.8 + 0.55 * wideBell;
      const boardCamH = 2.25 + 0.25 * wideBell + waterCamLift;

      const boardCamX = boardX + Math.sin(boardAz) * boardDist;
      const boardCamY = boardY + boardCamH;
      const boardCamZ = boardZ + Math.cos(boardAz) * boardDist;

      // Target framing aft of parked origin craft / dock facing forward (-Z).
      const targetAz = originYaw + side * 0.22;
      const targetDist = 5.2;
      const targetCamX = originX + Math.sin(targetAz) * targetDist;
      const targetCamY = originY + 2.05 + waterCamLift;
      const targetCamZ = originZ + Math.cos(targetAz) * targetDist;

      const settleW = smoothstep(0.35, 1.0, u);
      camX = lerp(boardCamX, targetCamX, settleW);
      camY = Math.max(lerp(boardCamY, targetCamY, settleW), minSafeCamY);
      camZ = lerp(boardCamZ, targetCamZ, settleW);

      const boardLookY = boardY + lerp(1.55, 1.15, ease) + 0.22 * wideBell;
      const targetLookX = lerp(originX, boardX, 0.16);
      const targetLookY = originY + 1.35;
      const targetLookZ = lerp(originZ, boardZ, 0.16);

      lookX = lerp(boardX + windLookX, targetLookX, settleW);
      lookY = lerp(boardLookY, targetLookY, settleW);
      lookZ = lerp(boardZ + windLookZ, targetLookZ, settleW);
    }

    state.cameraPos.x = finiteOr(camX, boardX + 5);
    state.cameraPos.y = finiteOr(camY, boardY + 2.2);
    state.cameraPos.z = finiteOr(camZ, boardZ + 5);
    state.cameraLookAt.x = finiteOr(lookX, boardX);
    state.cameraLookAt.y = finiteOr(lookY, boardY + 1.4);
    state.cameraLookAt.z = finiteOr(lookZ, boardZ);

    state.parkedCraftPos.x = originX;
    state.parkedCraftPos.y = originY;
    state.parkedCraftPos.z = originZ;
    state.parkedCraftYaw = originYaw;
    state.parkedOnWater = onWater;
  }
}

export function createWindsurfMountController(): WindsurfMountController {
  return new WindsurfMountControllerImpl();
}
