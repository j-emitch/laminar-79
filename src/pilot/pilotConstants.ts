/**
 * Single-source pure-TS pilot & 1P camera constants shared across
 * pilot3dModel.ts, locomotionLab.ts, main.ts, parkourMeshes.ts, and tests.
 * Zero Three.js imports so sim/lab tooling stays pure and decoupled.
 */

export const ON_FOOT_NEAR_PLANE_M = 0.13;

export const FP_EYE_OFFSET_X = 0;
export const FP_EYE_OFFSET_Y = 0.165;
export const FP_EYE_OFFSET_Z = -0.125;
export const FP_EYE_DOWN_DROP_M = 0.014;
export const FP_EYE_DOWN_FORWARD_SHIFT_M = 0.032;
export const FP_EYE_STEEP_DOWN_START_RAD = 0.45;
export const FP_EYE_STEEP_DOWN_END_RAD = 1.35;
export const FP_EYE_STEEP_DOWN_EXTRA_FWD_M = 0.085;
export const FP_EYE_SLIDE_EXTRA_FWD_M = 0.12;

// Continuous 1P chest recess/compression window (-8° -> -34°) for 100° Flow FOV safety.
export const FP_CHEST_RECESS_START_RAD = 0.140;
export const FP_CHEST_RECESS_END_RAD = 0.593;

// Dynamic Verlet mesh topology constants (antenna + scarf + harness straps)
export const ANTENNA_SEGMENTS = 3; // 4 nodes
export const ANTENNA_SIDES = 4;
export const SCARF_SEGMENTS = 16; // Smooth Catmull-Rom ribbon rendered from 6 physics nodes
export const SCARF_VERT_START = ANTENNA_SEGMENTS * ANTENNA_SIDES * 2 * 3; // 72
export const SCARF_VERT_COUNT = SCARF_SEGMENTS * 6; // 96
export const SCARF_BASE_WIDTH_M = 0.036;
export const SCARF_TIP_WIDTH_M = 0.068;
export const SCARF_ROOT_TWIST_RAD = 0.44;
export const SCARF_MAX_TWIST_RAD = 1.15;

export function evalScarfTwistRad(t: number): number {
  const tc = Math.max(0, Math.min(1, t));
  return SCARF_ROOT_TWIST_RAD + Math.sin(tc * Math.PI * 0.5) * (SCARF_MAX_TWIST_RAD - SCARF_ROOT_TWIST_RAD);
}

// Hanging braided vine rope radial bounds (shared between parkourMeshes & locomotionLab)
export const VINE_ROPE_RADIUS_MIN_M = 0.020;
export const VINE_ROPE_RADIUS_M = 0.024;

// Forearm cross-section taper bounds (circular elbow -> oval wrist; shared by pilot3dModel & locomotionLab)
export const FOREARM_TOP_RADIUS_M = 0.040;
export const FOREARM_BOT_RADIUS_M = 0.031;
export const FOREARM_Z_SCALE = 0.72;

