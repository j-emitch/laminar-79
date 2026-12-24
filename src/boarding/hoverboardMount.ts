/**
 * Pure-TypeScript Amphibious Hoverboard Mount / Dismount Choreography Controller (R8).
 *
 * Coordinate frame (Right-handed Y-up, matching math.ts & hoverboardModel.ts):
 *   - Forward at yaw = 0: (0, 0, -1) -> (-sin(yaw), 0, -cos(yaw))
 *   - Right   at yaw = 0: (1, 0,  0) -> ( cos(yaw), 0, -sin(yaw))
 *   - Up: (0, 1, 0)
 *
 * Design guarantees:
 *   - Zero Three.js or DOM dependencies.
 *   - Exact 0.85 s spring-eased mount / dismount choreography on ground, dock, or water.
 *   - Zero per-frame heap allocations inside start(), step(), and cancel().
 *   - Full Number.isFinite guards on every external input and output scalar.
 */

import { clamp, smoothstep, type Vec3 } from '../sim/math';
import type { CraftTierId } from '../sim/types';
import type {
  BoardingTransitionState,
  Pilot3DPoseKind,
  VehicleMode,
} from '../sim/vehicleMode';

export type HoverboardTransitionMode = 'aircraft' | 'windsurf' | 'hoverboard';

export interface HoverboardMountStartOpts {
  direction: 'mount' | 'dismount';
  craftTier: CraftTierId;
  originPos: Vec3;
  originYaw: number;
  boardPos: Vec3;
  boardYaw: number;
  onWater: boolean;
  fromMode?: HoverboardTransitionMode;
  toMode?: HoverboardTransitionMode;
}

export interface HoverboardMountController {
  readonly deployAlpha: number;
  readonly active: boolean;
  /** Magnetic deployment flash pulse intensity in [0, 1] for board coil glow / ring burst. */
  readonly magFlashPulse: number;
  start(state: BoardingTransitionState, opts: HoverboardMountStartOpts): void;
  step(state: BoardingTransitionState, dt: number): boolean;
  cancel(state: BoardingTransitionState): void;
}

/** Exact duration of both mount and dismount choreography (seconds). */
export const HOVERBOARD_MOUNT_DURATION_SEC = 0.85;

// Matches hoverboardModel.ts pilotAnchor local height above deck bottom.
const BOARD_DECK_PAD_Y = 0.072;
const LAND_HOVER_CLEARANCE_M = 0.24;
const WATER_HOVER_CLEARANCE_M = 0.36;
const WATER_STAND_CLEARANCE_M = 0.22;
const DOCK_ELEVATION_THRESHOLD_M = 0.25;
const WATER_BOB_AMP_M = 0.04;
const WATER_BOB_FREQ_RAD = 2.6;

// Hop / step-off vertical arc apex heights (meters).
const MOUNT_HOP_APEX_LAND_M = 0.56;
const MOUNT_HOP_APEX_WATER_M = 0.64;
const DISMOUNT_STEP_APEX_LAND_M = 0.42;
const DISMOUNT_STEP_APEX_WATER_M = 0.5;
const LANDING_SQUASH_DIP_M = 0.055;

// Camera framing offsets (meters).
const PILOT_EYE_HEIGHT_M = 1.6;
const CHASE_BACK_LAND_M = 5.2;
const CHASE_BACK_WATER_M = 5.6;
const CHASE_UP_LAND_M = 2.25;
const CHASE_UP_WATER_M = 2.45;
const CHASE_LOOK_AHEAD_M = 4.6;
const CHASE_LOOK_UP_M = 1.05;

const COMPLETION_EPS = 1e-6;
const TWO_PI = Math.PI * 2;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function wrapAngleRad(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a < -Math.PI) a += TWO_PI;
  return a;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  const diff = wrapAngleRad(b - a);
  return wrapAngleRad(a + diff * t);
}

/**
 * Normalized closed-form damped harmonic step response mapping [0, 1] -> [0, 1]
 * with exact endpoints f(0) = 0, f(1) = 1.
 */
function springEase(t: number, omega: number, zeta: number): number {
  const s = clamp(finiteOr(t, 0), 0, 1);
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  const clampedZeta = clamp(zeta, 0.25, 0.99);
  const wd = omega * Math.sqrt(1 - clampedZeta * clampedZeta);
  const decay1 = Math.exp(-clampedZeta * omega);
  const norm =
    1 -
    decay1 *
      (Math.cos(wd) + ((clampedZeta * omega) / wd) * Math.sin(wd));
  if (Math.abs(norm) < 1e-6) return s;
  const decayS = Math.exp(-clampedZeta * omega * s);
  const val =
    1 -
    decayS *
      (Math.cos(wd * s) + ((clampedZeta * omega) / wd) * Math.sin(wd * s));
  return val / norm;
}

function writeVec(out: Vec3, x: number, y: number, z: number): void {
  out.x = finiteOr(x, 0);
  out.y = finiteOr(y, 0);
  out.z = finiteOr(z, 0);
}

function lerpWriteVec(
  out: Vec3,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  t: number
): void {
  out.x = finiteOr(ax + (bx - ax) * t, 0);
  out.y = finiteOr(ay + (by - ay) * t, 0);
  out.z = finiteOr(az + (bz - az) * t, 0);
}

export function createHoverboardMountController(): HoverboardMountController {
  // All mutable state lives in scalar primitives for strictly zero-GC stepping.
  let activeFlag = false;
  let deployAlphaVal = 0;
  let magFlashPulseVal = 0;
  let elapsedSec = 0;

  let direction: 'mount' | 'dismount' = 'mount';
  let fromMode: VehicleMode = 'aircraft';
  let toMode: VehicleMode = 'hoverboard';
  let craftTier: CraftTierId = 'sol_drifter';
  let onWater = false;

  let originX = 0;
  let originY = 0;
  let originZ = 0;
  let originYaw = 0;
  let originFwdX = 0;
  let originFwdZ = -1;
  let originRightX = 1;
  let originRightZ = 0;

  let boardX = 0;
  let boardY = 0;
  let boardZ = 0;
  let boardYaw = 0;
  let boardFwdX = 0;
  let boardFwdZ = -1;
  let boardRightX = 1;
  let boardRightZ = 0;

  // Derived clearances cached once in start().
  let originStandY = 0;
  let boardHoverBaseY = 0;

  // Cached camera endpoints computed in start() / updated without allocs.
  let startCamX = 0;
  let startCamY = 0;
  let startCamZ = 0;
  let startLookX = 0;
  let startLookY = 0;
  let startLookZ = 0;

  let endCamX = 0;
  let endCamY = 0;
  let endCamZ = 0;
  let endLookX = 0;
  let endLookY = 0;
  let endLookZ = 0;

  function applyPoseAtProgress(state: BoardingTransitionState, rawP: number): void {
    const p = clamp(finiteOr(rawP, 0), 0, 1);

    // Subtle harmonic wave bob over water; vanishes smoothly on land/dock.
    const waveBob = onWater
      ? Math.sin(p * HOVERBOARD_MOUNT_DURATION_SEC * WATER_BOB_FREQ_RAD) * WATER_BOB_AMP_M
      : 0;
    const boardDeckY = boardHoverBaseY + waveBob;
    const standY = originStandY + (onWater && originY <= boardY + DOCK_ELEVATION_THRESHOLD_M ? waveBob * 0.5 : 0);

    let pilotPose: Pilot3DPoseKind = 'standing_idle';
    let canopyOpen = 0;

    if (direction === 'mount') {
      // Board deploys beneath pilot early (0.00 -> 0.56) with crisp damped spring.
      const deployU = clamp(p / 0.56, 0, 1);
      deployAlphaVal = clamp(springEase(deployU, 8.2, 0.88), 0, 1);
      // Force exact endpoints for monotonic sanity & zero residual.
      if (p <= 0) deployAlphaVal = 0;
      else if (p >= 0.56) deployAlphaVal = 1;

      // Magnetic coil flash peaks right as repulsor rings lock under the hopping pilot.
      magFlashPulseVal =
        p <= 0 || p >= 1
          ? 0
          : clamp(smoothstep(0.04, 0.24, p) * (1 - smoothstep(0.28, 0.62, p)), 0, 1);

      // Pilot pose progression: standing_idle -> boarding_climb -> hoverboard_stance.
      if (p < 0.22) {
        pilotPose = 'standing_idle';
      } else if (p < 0.78) {
        pilotPose = 'boarding_climb';
      } else {
        pilotPose = 'hoverboard_stance';
      }

      // Horizontal glide onto the hovering deck pad.
      const moveU = clamp((p - 0.18) / 0.58, 0, 1);
      const moveEase = clamp(springEase(moveU, 7.6, 0.86), 0, 1);
      const px = originX + (boardX - originX) * moveEase;
      const pz = originZ + (boardZ - originZ) * moveEase;

      // Parabolic hop arc + subtle cushion dip when landing on the repulsor field.
      const hopPhase = clamp((p - 0.18) / 0.6, 0, 1);
      const hopApex = onWater ? MOUNT_HOP_APEX_WATER_M : MOUNT_HOP_APEX_LAND_M;
      const hopLift = hopPhase > 0 && hopPhase < 1 ? Math.sin(hopPhase * Math.PI) * hopApex : 0;
      const settlePhase = clamp((p - 0.74) / 0.26, 0, 1);
      const landingDip =
        settlePhase > 0 && settlePhase < 1
          ? -Math.sin(settlePhase * Math.PI) * LANDING_SQUASH_DIP_M * (1 - settlePhase)
          : 0;
      const py = standY + (boardDeckY - standY) * moveEase + hopLift + landingDip;

      writeVec(state.pilotWorldPos, px, py, pz);
      state.pilotYaw = lerpAngleRad(originYaw, boardYaw, smoothstep(0.16, 0.8, p));

      // Gentle canopy close cue only when stepping directly out of aircraft.
      canopyOpen =
        fromMode === 'aircraft' ? clamp(1 - smoothstep(0.45, 0.95, p), 0, 1) : 0;

      // Sweeping camera arc from origin eye to dynamic hoverboard chase framing.
      const camEase = clamp(springEase(p, 7.0, 0.86), 0, 1);
      const arcSin = p > 0 && p < 1 ? Math.sin(p * Math.PI) : 0;
      const lateralSweep = arcSin * 1.25;
      const craneLift = arcSin * 0.55;

      lerpWriteVec(
        state.cameraPos,
        startCamX,
        startCamY,
        startCamZ,
        endCamX,
        endCamY + waveBob,
        endCamZ,
        camEase
      );
      state.cameraPos.x = finiteOr(state.cameraPos.x + boardRightX * lateralSweep, endCamX);
      state.cameraPos.y = finiteOr(state.cameraPos.y + craneLift, endCamY);
      state.cameraPos.z = finiteOr(state.cameraPos.z + boardRightZ * lateralSweep, endCamZ);

      lerpWriteVec(
        state.cameraLookAt,
        startLookX,
        startLookY,
        startLookZ,
        endLookX,
        endLookY + waveBob * 0.8,
        endLookZ,
        smoothstep(0, 0.92, p)
      );
    } else {
      // Dismount: pilot steps off deck first (0.00 -> 0.72), board stows cleanly (0.38 -> 1.00).
      const stowU = clamp((p - 0.38) / 0.62, 0, 1);
      deployAlphaVal = clamp(1 - springEase(stowU, 8.0, 0.88), 0, 1);
      if (p <= 0.38) deployAlphaVal = 1;
      else if (p >= 1) deployAlphaVal = 0;

      // Discharge pulse as board powers down and stows away.
      magFlashPulseVal =
        p <= 0 || p >= 1
          ? 0
          : clamp(smoothstep(0.38, 0.56, p) * (1 - smoothstep(0.6, 0.9, p)) * 0.85, 0, 1);

      // Pilot pose progression: hoverboard_stance -> boarding_climb -> standing_idle.
      if (p < 0.16) {
        pilotPose = 'hoverboard_stance';
      } else if (p < 0.72) {
        pilotPose = 'boarding_climb';
      } else {
        pilotPose = 'standing_idle';
      }

      const stepU = clamp((p - 0.14) / 0.58, 0, 1);
      const stepEase = clamp(springEase(stepU, 7.6, 0.88), 0, 1);
      const px = boardX + (originX - boardX) * stepEase;
      const pz = boardZ + (originZ - boardZ) * stepEase;

      const stepApex = onWater ? DISMOUNT_STEP_APEX_WATER_M : DISMOUNT_STEP_APEX_LAND_M;
      const stepLift = stepU > 0 && stepU < 1 ? Math.sin(stepU * Math.PI) * stepApex : 0;
      const py = boardDeckY + (standY - boardDeckY) * stepEase + stepLift;

      writeVec(state.pilotWorldPos, px, py, pz);
      state.pilotYaw = lerpAngleRad(boardYaw, originYaw, smoothstep(0.14, 0.76, p));

      // Gentle canopy open cue when returning to parked aircraft.
      canopyOpen = toMode === 'aircraft' ? clamp(smoothstep(0.18, 0.72, p), 0, 1) : 0;

      // Sweeping camera arc from hoverboard chase toward parked craft / target mode framing.
      const camEase = clamp(springEase(p, 7.0, 0.86), 0, 1);
      const arcSin = p > 0 && p < 1 ? Math.sin(p * Math.PI) : 0;
      const lateralSweep = -arcSin * 1.15;
      const craneLift = arcSin * 0.45;

      lerpWriteVec(
        state.cameraPos,
        startCamX,
        startCamY + waveBob,
        startCamZ,
        endCamX,
        endCamY,
        endCamZ,
        camEase
      );
      state.cameraPos.x = finiteOr(state.cameraPos.x + originRightX * lateralSweep, endCamX);
      state.cameraPos.y = finiteOr(state.cameraPos.y + craneLift, endCamY);
      state.cameraPos.z = finiteOr(state.cameraPos.z + originRightZ * lateralSweep, endCamZ);

      lerpWriteVec(
        state.cameraLookAt,
        startLookX,
        startLookY + waveBob * 0.8,
        startLookZ,
        endLookX,
        endLookY,
        endLookZ,
        smoothstep(0, 0.94, p)
      );
    }

    state.direction = direction;
    state.fromMode = fromMode;
    state.toMode = toMode;
    state.craftTier = craftTier;
    state.progress = p;
    state.durationSec = HOVERBOARD_MOUNT_DURATION_SEC;
    state.canopyOpen = canopyOpen;
    state.rampDeploy = deployAlphaVal;
    state.pilotPose = pilotPose;
    writeVec(state.parkedCraftPos, originX, originY, originZ);
    state.parkedCraftYaw = originYaw;
    state.parkedOnWater = onWater;
  }

  return {
    get deployAlpha(): number {
      return deployAlphaVal;
    },
    get active(): boolean {
      return activeFlag;
    },
    get magFlashPulse(): number {
      return magFlashPulseVal;
    },

    start(state: BoardingTransitionState, opts: HoverboardMountStartOpts): void {
      direction = opts.direction === 'dismount' ? 'dismount' : 'mount';
      craftTier = opts.craftTier;
      onWater = Boolean(opts.onWater);

      if (direction === 'mount') {
        fromMode = opts.fromMode ?? 'aircraft';
        toMode = opts.toMode ?? 'hoverboard';
      } else {
        fromMode = opts.fromMode ?? 'hoverboard';
        toMode = opts.toMode ?? 'aircraft';
      }

      originX = finiteOr(opts.originPos?.x, 0);
      originY = finiteOr(opts.originPos?.y, 0);
      originZ = finiteOr(opts.originPos?.z, 0);
      originYaw = wrapAngleRad(opts.originYaw);
      originFwdX = -Math.sin(originYaw);
      originFwdZ = -Math.cos(originYaw);
      originRightX = Math.cos(originYaw);
      originRightZ = -Math.sin(originYaw);

      boardX = finiteOr(opts.boardPos?.x, originX);
      boardY = finiteOr(opts.boardPos?.y, originY);
      boardZ = finiteOr(opts.boardPos?.z, originZ);
      boardYaw = wrapAngleRad(opts.boardYaw);
      boardFwdX = -Math.sin(boardYaw);
      boardFwdZ = -Math.cos(boardYaw);
      boardRightX = Math.cos(boardYaw);
      boardRightZ = -Math.sin(boardYaw);

      // Keep clear of waves when standing on open water; preserve exact deck height on docks/ramps.
      const standWaterOffset =
        onWater && originY <= boardY + DOCK_ELEVATION_THRESHOLD_M
          ? WATER_STAND_CLEARANCE_M
          : 0;
      originStandY = originY + standWaterOffset;

      const hoverClearance = onWater ? WATER_HOVER_CLEARANCE_M : LAND_HOVER_CLEARANCE_M;
      boardHoverBaseY = boardY + hoverClearance + BOARD_DECK_PAD_Y;

      const chaseBack = onWater ? CHASE_BACK_WATER_M : CHASE_BACK_LAND_M;
      const chaseUp = onWater ? CHASE_UP_WATER_M : CHASE_UP_LAND_M;
      const chaseCamX = boardX - boardFwdX * chaseBack;
      const chaseCamY = boardHoverBaseY + chaseUp;
      const chaseCamZ = boardZ - boardFwdZ * chaseBack;
      const chaseLookX = boardX + boardFwdX * CHASE_LOOK_AHEAD_M;
      const chaseLookY = boardHoverBaseY + CHASE_LOOK_UP_M;
      const chaseLookZ = boardZ + boardFwdZ * CHASE_LOOK_AHEAD_M;

      if (direction === 'mount') {
        if (fromMode === 'aircraft') {
          startCamX = originX + originFwdX * 0.35;
          startCamY = originStandY + PILOT_EYE_HEIGHT_M + 0.04;
          startCamZ = originZ + originFwdZ * 0.35;
          startLookX = originX + originFwdX * 10.0;
          startLookY = originStandY + 1.32;
          startLookZ = originZ + originFwdZ * 10.0;
        } else {
          startCamX = originX - originFwdX * 0.45;
          startCamY = originStandY + PILOT_EYE_HEIGHT_M;
          startCamZ = originZ - originFwdZ * 0.45;
          startLookX = boardX + boardFwdX * 1.2;
          startLookY = boardHoverBaseY + 0.85;
          startLookZ = boardZ + boardFwdZ * 1.2;
        }
        endCamX = chaseCamX;
        endCamY = chaseCamY;
        endCamZ = chaseCamZ;
        endLookX = chaseLookX;
        endLookY = chaseLookY;
        endLookZ = chaseLookZ;
        deployAlphaVal = 0;
      } else {
        startCamX = chaseCamX;
        startCamY = chaseCamY;
        startCamZ = chaseCamZ;
        startLookX = chaseLookX;
        startLookY = chaseLookY;
        startLookZ = chaseLookZ;
        if (toMode === 'aircraft') {
          endCamX = originX - originFwdX * 3.8 + originRightX * 1.45;
          endCamY = originStandY + 1.95;
          endCamZ = originZ - originFwdZ * 3.8 + originRightZ * 1.45;
          endLookX = originX;
          endLookY = originStandY + 1.15;
          endLookZ = originZ;
        } else if (toMode === 'windsurf') {
          endCamX = originX - originFwdX * 4.4 + originRightX * 1.15;
          endCamY = originStandY + 2.05;
          endCamZ = originZ - originFwdZ * 4.4 + originRightZ * 1.15;
          endLookX = originX + originFwdX * 1.2;
          endLookY = originStandY + 1.25;
          endLookZ = originZ + originFwdZ * 1.2;
        } else {
          endCamX = originX - originFwdX * 3.4 + originRightX * 0.9;
          endCamY = originStandY + 1.85;
          endCamZ = originZ - originFwdZ * 3.4 + originRightZ * 0.9;
          endLookX = originX + originFwdX * 1.5;
          endLookY = originStandY + 1.2;
          endLookZ = originZ + originFwdZ * 1.5;
        }
        deployAlphaVal = 1;
      }

      elapsedSec = 0;
      magFlashPulseVal = 0;
      activeFlag = true;
      state.active = true;
      applyPoseAtProgress(state, 0);
    },

    step(state: BoardingTransitionState, dt: number): boolean {
      if (!activeFlag) return false;

      const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
      elapsedSec += safeDt;

      if (elapsedSec >= HOVERBOARD_MOUNT_DURATION_SEC - COMPLETION_EPS) {
        elapsedSec = HOVERBOARD_MOUNT_DURATION_SEC;
        applyPoseAtProgress(state, 1);
        deployAlphaVal = direction === 'mount' ? 1 : 0;
        magFlashPulseVal = 0;
        state.rampDeploy = deployAlphaVal;
        state.pilotPose = direction === 'mount' ? 'hoverboard_stance' : 'standing_idle';
        activeFlag = false;
        state.active = false;
        return true;
      }

      const rawP = clamp(elapsedSec / HOVERBOARD_MOUNT_DURATION_SEC, 0, 1);
      applyPoseAtProgress(state, rawP);
      state.active = true;
      return false;
    },

    cancel(state: BoardingTransitionState): void {
      activeFlag = false;
      elapsedSec = 0;
      magFlashPulseVal = 0;
      deployAlphaVal = direction === 'mount' ? 0 : 1;

      state.active = false;
      state.progress = 0;
      state.canopyOpen = 0;
      state.rampDeploy = deployAlphaVal;

      if (direction === 'mount') {
        writeVec(state.pilotWorldPos, originX, originStandY, originZ);
        state.pilotYaw = originYaw;
        state.pilotPose = 'standing_idle';
      } else {
        writeVec(state.pilotWorldPos, boardX, boardHoverBaseY, boardZ);
        state.pilotYaw = boardYaw;
        state.pilotPose = 'hoverboard_stance';
      }
    },
  };
}
