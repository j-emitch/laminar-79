import { TIER1_LANDMARKS, TIER2_POIS } from './discoveryAtlas';
import { clamp, type Vec3 } from './math';
import type { JourneymanToolKind } from './vehicleMode';
import {
  createNearestGrappleAnchorResult,
  findNearestGrappleAnchor,
  type HeightQueryFn,
  type NearestGrappleAnchorResult,
  type WorldInteractableRegistry,
} from './worldInteractions';

export const JOURNEYMAN_TOOL_ORDER: readonly JourneymanToolKind[] = [
  'none',
  'scanner',
  'rangefinder',
  'grapple',
  'repair',
] as const;

export const SCANNER_PULSE_DURATION_SEC = 2.4;
export const SCANNER_MAX_RADIUS_M = 650;
export const SCANNER_COOLDOWN_SEC = 1.8;

export const RANGEFINDER_MAX_RANGE_M = 950;
const RANGEFINDER_MIN_AIM_DOT = 0.92;
const RANGEFINDER_MARCH_STEP_M = 12;

export const GRAPPLE_MAX_RANGE_M = 54;
export const GRAPPLE_ATTACH_SPEED_MPS = 48;
export const GRAPPLE_PULL_ACCEL_MPS2 = 34;
export const GRAPPLE_MAX_PULL_SPEED_MPS = 24;
export const GRAPPLE_MAX_ACCEL_MPS2 = 55;
export const GRAPPLE_PERP_DAMPING = 1.6;
export const GRAPPLE_RELEASE_DIST_M = 2.6;
export const GRAPPLE_MAX_DURATION_SEC = 4.5;
export const GRAPPLE_COOLDOWN_SEC = 0.45;
export const GRAPPLE_STAMINA_COST = 0.14;

export const REPAIR_MAX_DIST_M = 6.8;
export const REPAIR_RATE_PER_SEC = 0.28;

export type GrapplePhase = 'idle' | 'casting' | 'pulling' | 'releasing' | 'cooldown';
export type ScannerPhase = 'idle' | 'sweeping' | 'cooldown';
export type RepairPhase = 'idle' | 'repairing' | 'complete';

export interface JourneymanToolInput {
  requestedTool: JourneymanToolKind | null;
  cycleNext: boolean;
  cyclePrev: boolean;
  primaryHeld: boolean;
  primaryPressed: boolean;
  cancelPressed: boolean;
  playerPos: Vec3;
  playerVel: Vec3;
  eyePos: Vec3;
  aimDir: Vec3;
  surfaceGravity: number;
  stamina: number;
  craftPos: Vec3 | null;
  craftIntegrity: number;
  rangefinderHitDistM?: number;
  isOnFoot: boolean;
}

export interface JourneymanToolState {
  activeTool: JourneymanToolKind;
  prevTool: JourneymanToolKind;
  pendingTool: JourneymanToolKind | null;
  equipBlend: number;
  grapplePhase: GrapplePhase;
  grappleTimer: number;
  grappleCooldown: number;
  grappleAnchorId: string;
  grappleAnchorPos: Vec3;
  grappleTipPos: Vec3;
  grappleCableLen: number;
  grappleInitialDist: number;
  scannerPhase: ScannerPhase;
  scannerTimer: number;
  scannerCooldown: number;
  scannerOrigin: Vec3;
  scannerRadiusM: number;
  scannerAlpha: number;
  repairPhase: RepairPhase;
  repairProgress: number;
  repairTargetId: string;
  rangefinderDistM: number;
  rangefinderLabel: string;
  rangefinderLocked: boolean;
  ikAimTarget: Vec3;
  ikAimWeight: number;
  _anchorQuery: NearestGrappleAnchorResult;
}

export interface JourneymanToolOutput {
  activeTool: JourneymanToolKind;
  toolTransitionedThisTick: boolean;
  ikAimTarget: Vec3;
  ikAimWeight: number;
  grapplePhase: GrapplePhase;
  grappleAccel: Vec3;
  grappleCableStart: Vec3;
  grappleCableEnd: Vec3;
  grappleCableLength: number;
  grappleCableTension: number;
  grappleAnchorId: string;
  grappleStaminaDrain: number;
  grappleReleasedThisTick: boolean;
  scannerPulseRadiusM: number;
  scannerPulseAlpha: number;
  scannerTriggeredThisTick: boolean;
  rangefinderDistM: number;
  rangefinderHasLock: boolean;
  rangefinderTargetLabel: string;
  repairProgress: number;
  repairDelta: number;
  repairCompletedThisTick: boolean;
  repairActive: boolean;
  activePrompt: string;
}

export function createJourneymanToolState(): JourneymanToolState {
  return {
    activeTool: 'none',
    prevTool: 'none',
    pendingTool: null,
    equipBlend: 0,
    grapplePhase: 'idle',
    grappleTimer: 0,
    grappleCooldown: 0,
    grappleAnchorId: '',
    grappleAnchorPos: { x: 0, y: 0, z: 0 },
    grappleTipPos: { x: 0, y: 0, z: 0 },
    grappleCableLen: 0,
    grappleInitialDist: 0,
    scannerPhase: 'idle',
    scannerTimer: 0,
    scannerCooldown: 0,
    scannerOrigin: { x: 0, y: 0, z: 0 },
    scannerRadiusM: 0,
    scannerAlpha: 0,
    repairPhase: 'idle',
    repairProgress: 0,
    repairTargetId: '',
    rangefinderDistM: 0,
    rangefinderLabel: '',
    rangefinderLocked: false,
    ikAimTarget: { x: 0, y: 0, z: 0 },
    ikAimWeight: 0,
    _anchorQuery: createNearestGrappleAnchorResult(),
  };
}

export function createJourneymanToolOutput(): JourneymanToolOutput {
  return {
    activeTool: 'none',
    toolTransitionedThisTick: false,
    ikAimTarget: { x: 0, y: 0, z: 0 },
    ikAimWeight: 0,
    grapplePhase: 'idle',
    grappleAccel: { x: 0, y: 0, z: 0 },
    grappleCableStart: { x: 0, y: 0, z: 0 },
    grappleCableEnd: { x: 0, y: 0, z: 0 },
    grappleCableLength: 0,
    grappleCableTension: 0,
    grappleAnchorId: '',
    grappleStaminaDrain: 0,
    grappleReleasedThisTick: false,
    scannerPulseRadiusM: 0,
    scannerPulseAlpha: 0,
    scannerTriggeredThisTick: false,
    rangefinderDistM: 0,
    rangefinderHasLock: false,
    rangefinderTargetLabel: '',
    repairProgress: 0,
    repairDelta: 0,
    repairCompletedThisTick: false,
    repairActive: false,
    activePrompt: '',
  };
}

export function resetJourneymanToolState(state: JourneymanToolState): void {
  state.activeTool = 'none';
  state.prevTool = 'none';
  state.pendingTool = null;
  state.equipBlend = 0;
  state.grapplePhase = 'idle';
  state.grappleTimer = 0;
  state.grappleCooldown = 0;
  state.grappleAnchorId = '';
  state.grappleAnchorPos.x = 0;
  state.grappleAnchorPos.y = 0;
  state.grappleAnchorPos.z = 0;
  state.grappleTipPos.x = 0;
  state.grappleTipPos.y = 0;
  state.grappleTipPos.z = 0;
  state.grappleCableLen = 0;
  state.grappleInitialDist = 0;
  state.scannerPhase = 'idle';
  state.scannerTimer = 0;
  state.scannerCooldown = 0;
  state.scannerOrigin.x = 0;
  state.scannerOrigin.y = 0;
  state.scannerOrigin.z = 0;
  state.scannerRadiusM = 0;
  state.scannerAlpha = 0;
  state.repairPhase = 'idle';
  state.repairProgress = 0;
  state.repairTargetId = '';
  state.rangefinderDistM = 0;
  state.rangefinderLabel = '';
  state.rangefinderLocked = false;
  state.ikAimTarget.x = 0;
  state.ikAimTarget.y = 0;
  state.ikAimTarget.z = 0;
  state.ikAimWeight = 0;
}

export function cycleJourneymanTool(current: JourneymanToolKind, dir: 1 | -1): JourneymanToolKind {
  const idx = JOURNEYMAN_TOOL_ORDER.indexOf(current);
  const len = JOURNEYMAN_TOOL_ORDER.length;
  const safeIdx = idx >= 0 ? idx : 0;
  return JOURNEYMAN_TOOL_ORDER[(safeIdx + dir + len) % len];
}

/**
 * Checks whether switching directly from `from` to `to` is permitted given the
 * current grapple phase. While a cable is mid-cast or pulling, only emergency
 * stow (`'none'`) or remaining on `'grapple'` is permitted without releasing.
 */
export function isValidToolTransition(
  from: JourneymanToolKind,
  to: JourneymanToolKind,
  grapplePhase: GrapplePhase = 'idle'
): boolean {
  if (from === to) return true;
  if (
    from === 'grapple' &&
    (grapplePhase === 'casting' || grapplePhase === 'pulling') &&
    to !== 'none'
  ) {
    return false;
  }
  return true;
}

function clearOutput(out: JourneymanToolOutput, activeTool: JourneymanToolKind): void {
  out.activeTool = activeTool;
  out.toolTransitionedThisTick = false;
  out.ikAimWeight = 0;
  out.grapplePhase = 'idle';
  out.grappleAccel.x = 0;
  out.grappleAccel.y = 0;
  out.grappleAccel.z = 0;
  out.grappleCableStart.x = 0;
  out.grappleCableStart.y = 0;
  out.grappleCableStart.z = 0;
  out.grappleCableEnd.x = 0;
  out.grappleCableEnd.y = 0;
  out.grappleCableEnd.z = 0;
  out.grappleCableLength = 0;
  out.grappleCableTension = 0;
  out.grappleAnchorId = '';
  out.grappleStaminaDrain = 0;
  out.grappleReleasedThisTick = false;
  out.scannerPulseRadiusM = 0;
  out.scannerPulseAlpha = 0;
  out.scannerTriggeredThisTick = false;
  out.rangefinderDistM = 0;
  out.rangefinderHasLock = false;
  out.rangefinderTargetLabel = '';
  out.repairProgress = 0;
  out.repairDelta = 0;
  out.repairCompletedThisTick = false;
  out.repairActive = false;
  out.activePrompt = '';
}

function releaseGrapple(state: JourneymanToolState, out: JourneymanToolOutput): void {
  const wasActive = state.grapplePhase === 'casting' || state.grapplePhase === 'pulling';
  state.grapplePhase = 'cooldown';
  state.grappleCooldown = GRAPPLE_COOLDOWN_SEC;
  state.grappleTimer = 0;
  state.grappleAnchorId = '';
  state.grappleCableLen = 0;
  state.grappleInitialDist = 0;
  out.grappleReleasedThisTick = out.grappleReleasedThisTick || wasActive;
}

function setAimForward(
  outTarget: Vec3,
  eyePos: Vec3,
  ax: number,
  ay: number,
  az: number,
  distM: number
): void {
  outTarget.x = eyePos.x + ax * distM;
  outTarget.y = eyePos.y + ay * distM;
  outTarget.z = eyePos.z + az * distM;
}

interface RangeMarchResult {
  dist: number;
  hitWater: boolean;
}

const _rangeMarchScratch: RangeMarchResult = {
  dist: RANGEFINDER_MAX_RANGE_M,
  hitWater: false,
};

function getWaterHeightFromRegistry(registry: WorldInteractableRegistry | undefined): number {
  if (!registry) return -999;
  for (let i = 0; i < registry.items.length; i++) {
    const wh = registry.items[i].waterHeight;
    if (Number.isFinite(wh) && wh > -900) return wh;
  }
  return -999;
}

function queryWaterAt(
  x: number,
  z: number,
  waterHeightAt: HeightQueryFn | undefined,
  fallbackWaterY: number
): number {
  if (waterHeightAt) {
    const w = waterHeightAt(x, z);
    return Number.isFinite(w) && w > -900 ? w : -999;
  }
  return fallbackWaterY;
}

function marchSurfaceRange(
  out: RangeMarchResult,
  eyePos: Vec3,
  ax: number,
  ay: number,
  az: number,
  terrainHeightAt: HeightQueryFn | undefined,
  waterHeightAt: HeightQueryFn | undefined,
  fallbackWaterY: number
): void {
  out.dist = RANGEFINDER_MAX_RANGE_M;
  out.hitWater = false;

  // Only detect water surfaces when starting above water so underwater cameras never self-lock.
  const startWaterY = queryWaterAt(eyePos.x, eyePos.z, waterHeightAt, fallbackWaterY);
  const aboveWaterAtStart = startWaterY > -900 && eyePos.y > startWaterY;

  let prevD = 0;
  for (let d = 4; d <= RANGEFINDER_MAX_RANGE_M; d += RANGEFINDER_MARCH_STEP_M) {
    const px = eyePos.x + ax * d;
    const py = eyePos.y + ay * d;
    const pz = eyePos.z + az * d;
    const gRaw = terrainHeightAt ? terrainHeightAt(px, pz) : NaN;
    const groundY = Number.isFinite(gRaw) ? gRaw : -Infinity;
    const wRaw = aboveWaterAtStart ? queryWaterAt(px, pz, waterHeightAt, fallbackWaterY) : -999;
    const hitGround = py <= groundY;
    const hitWater = wRaw > -900 && py <= wRaw && (!hitGround || wRaw > groundY);

    if (hitGround || hitWater) {
      let lo = prevD;
      let hi = d;
      let hitIsWater = hitWater;
      for (let iter = 0; iter < 5; iter++) {
        const mid = (lo + hi) * 0.5;
        const mx = eyePos.x + ax * mid;
        const my = eyePos.y + ay * mid;
        const mz = eyePos.z + az * mid;
        const mgRaw = terrainHeightAt ? terrainHeightAt(mx, mz) : NaN;
        const mg = Number.isFinite(mgRaw) ? mgRaw : -Infinity;
        const mwRaw = aboveWaterAtStart ? queryWaterAt(mx, mz, waterHeightAt, fallbackWaterY) : -999;
        const mHitG = my <= mg;
        const mHitW = mwRaw > -900 && my <= mwRaw && (!mHitG || mwRaw > mg);
        if (mHitG || mHitW) {
          hi = mid;
          hitIsWater = mHitW;
        } else {
          lo = mid;
        }
      }
      const hitDist = (lo + hi) * 0.5;
      const hx = eyePos.x + ax * hitDist;
      const hz = eyePos.z + az * hitDist;
      const hgRaw = terrainHeightAt ? terrainHeightAt(hx, hz) : NaN;
      const hg = Number.isFinite(hgRaw) ? hgRaw : -Infinity;
      const hwRaw = aboveWaterAtStart ? queryWaterAt(hx, hz, waterHeightAt, fallbackWaterY) : -999;
      out.dist = hitDist;
      out.hitWater =
        hwRaw > -900 && hwRaw > hg && (hitIsWater || eyePos.y + ay * hitDist <= hwRaw + 0.25);
      return;
    }
    prevD = d;
  }
}

/**
 * Zero-GC per-tick Journeyman Tool state machine covering:
 * `'none' | 'scanner' | 'rangefinder' | 'grapple' | 'repair'`.
 */
export function stepJourneymanTools(
  state: JourneymanToolState,
  out: JourneymanToolOutput,
  input: JourneymanToolInput,
  dt: number,
  registry?: WorldInteractableRegistry,
  terrainHeightAt?: HeightQueryFn,
  waterHeightAt?: HeightQueryFn
): JourneymanToolOutput {
  const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
  clearOutput(out, state.activeTool);

  if (!input.isOnFoot) {
    const wasGrappling = state.grapplePhase === 'casting' || state.grapplePhase === 'pulling';
    if (state.activeTool !== 'none' || wasGrappling) {
      out.toolTransitionedThisTick = state.activeTool !== 'none';
      out.grappleReleasedThisTick = wasGrappling;
    }
    resetJourneymanToolState(state);
    out.activeTool = 'none';
    out.grapplePhase = 'idle';
    return out;
  }

  // Normalize aim vector once without allocation.
  const aimLen = Math.sqrt(
    input.aimDir.x * input.aimDir.x +
      input.aimDir.y * input.aimDir.y +
      input.aimDir.z * input.aimDir.z
  );
  const ax = aimLen > 1e-6 ? input.aimDir.x / aimLen : 0;
  const ay = aimLen > 1e-6 ? input.aimDir.y / aimLen : 0;
  const az = aimLen > 1e-6 ? input.aimDir.z / aimLen : -1;

  // Update background scanner cooldown/envelope even if pilot switches tools mid-pulse.
  if (state.scannerPhase === 'sweeping') {
    state.scannerTimer += safeDt;
    const t = clamp(state.scannerTimer / SCANNER_PULSE_DURATION_SEC, 0, 1);
    const eased = t * (2 - t);
    state.scannerRadiusM = SCANNER_MAX_RADIUS_M * eased;
    state.scannerAlpha = Math.sin(t * Math.PI);
    if (t >= 1) {
      state.scannerPhase = 'cooldown';
      state.scannerCooldown = SCANNER_COOLDOWN_SEC;
      state.scannerAlpha = 0;
    }
  } else if (state.scannerPhase === 'cooldown') {
    state.scannerCooldown = Math.max(0, state.scannerCooldown - safeDt);
    state.scannerAlpha = 0;
    if (state.scannerCooldown <= 0) {
      state.scannerPhase = 'idle';
      state.scannerRadiusM = 0;
    }
  }

  // Handle grapple cooldown timer.
  if (state.grapplePhase === 'releasing') {
    state.grapplePhase = 'cooldown';
    state.grappleCooldown = GRAPPLE_COOLDOWN_SEC;
  } else if (state.grapplePhase === 'cooldown') {
    state.grappleCooldown = Math.max(0, state.grappleCooldown - safeDt);
    if (state.grappleCooldown <= 0) {
      state.grapplePhase = 'idle';
    }
  }

  // Cancel / emergency stow always releases an active grapple first.
  let desiredTool: JourneymanToolKind | null = null;
  if (input.cancelPressed) {
    state.pendingTool = null;
    if (state.grapplePhase === 'casting' || state.grapplePhase === 'pulling') {
      releaseGrapple(state, out);
    } else if (state.activeTool !== 'none') {
      desiredTool = 'none';
    }
  } else if (input.requestedTool !== null) {
    state.pendingTool = null;
    desiredTool = input.requestedTool;
  } else if (input.cycleNext) {
    state.pendingTool = null;
    desiredTool = cycleJourneymanTool(state.activeTool, 1);
  } else if (input.cyclePrev) {
    state.pendingTool = null;
    desiredTool = cycleJourneymanTool(state.activeTool, -1);
  } else if (state.pendingTool !== null && state.grapplePhase === 'idle') {
    desiredTool = state.pendingTool;
    state.pendingTool = null;
  }

  if (desiredTool !== null && desiredTool !== state.activeTool) {
    if (isValidToolTransition(state.activeTool, desiredTool, state.grapplePhase)) {
      if (state.activeTool === 'grapple' && desiredTool === 'none') {
        if (state.grapplePhase === 'casting' || state.grapplePhase === 'pulling') {
          releaseGrapple(state, out);
        }
      }
      state.prevTool = state.activeTool;
      state.activeTool = desiredTool;
      state.repairPhase = 'idle';
      state.rangefinderLocked = false;
      out.toolTransitionedThisTick = true;
    } else {
      // Blocked mid-cast/pull: safely release cable, stow immediately, and queue requested tool until recoil completes.
      releaseGrapple(state, out);
      state.prevTool = state.activeTool;
      state.activeTool = 'none';
      state.pendingTool = desiredTool;
      state.repairPhase = 'idle';
      state.rangefinderLocked = false;
      out.toolTransitionedThisTick = true;
    }
  }

  // Smooth equip animation blend.
  const targetBlend = state.activeTool === 'none' ? 0 : 1;
  state.equipBlend += (targetBlend - state.equipBlend) * clamp(safeDt * 6.0, 0, 1);

  const px = input.playerPos.x;
  const py = input.playerPos.y;
  const pz = input.playerPos.z;

  // Execute active tool logic.
  switch (state.activeTool) {
    case 'none': {
      setAimForward(state.ikAimTarget, input.eyePos, ax, ay, az, 4.0);
      state.ikAimWeight = 0;
      break;
    }

    case 'scanner': {
      if (input.primaryPressed && state.scannerPhase === 'idle') {
        state.scannerPhase = 'sweeping';
        state.scannerTimer = 0;
        state.scannerOrigin.x = px;
        state.scannerOrigin.y = py;
        state.scannerOrigin.z = pz;
        state.scannerRadiusM = 0;
        state.scannerAlpha = 0.05;
        out.scannerTriggeredThisTick = true;
      }
      const sweepYaw = state.scannerPhase === 'sweeping' ? Math.sin(state.scannerTimer * 5.2) * 0.45 : 0;
      const sx = ax * Math.cos(sweepYaw) - az * Math.sin(sweepYaw);
      const sz = ax * Math.sin(sweepYaw) + az * Math.cos(sweepYaw);
      setAimForward(state.ikAimTarget, input.eyePos, sx, ay, sz, 2.2);
      state.ikAimWeight = clamp(0.65 * state.equipBlend + (state.scannerPhase === 'sweeping' ? 0.35 : 0), 0, 1);
      out.activePrompt =
        state.scannerPhase === 'sweeping'
          ? 'SCANNING PULSE'
          : state.scannerPhase === 'cooldown'
            ? 'SCANNER RECHARGING'
            : 'PULSE SCAN';
      break;
    }

    case 'rangefinder': {
      let bestDist = RANGEFINDER_MAX_RANGE_M;
      let locked = false;
      let label = '';

      if (input.rangefinderHitDistM !== undefined && Number.isFinite(input.rangefinderHitDistM) && input.rangefinderHitDistM > 0) {
        bestDist = clamp(input.rangefinderHitDistM, 0.5, RANGEFINDER_MAX_RANGE_M);
        locked = true;
        label = 'SURFACE';
      } else if (registry) {
        const items = registry.items;
        const maxRangeSq = RANGEFINDER_MAX_RANGE_M * RANGEFINDER_MAX_RANGE_M;
        let bestDot = RANGEFINDER_MIN_AIM_DOT;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item.active) continue;
          const dx = item.anchorPos.x - input.eyePos.x;
          const dy = item.anchorPos.y - input.eyePos.y;
          const dz = item.anchorPos.z - input.eyePos.z;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq < 1 || dSq > maxRangeSq) continue;
          const d = Math.sqrt(dSq);
          const dot = (dx * ax + dy * ay + dz * az) / d;
          if (dot >= bestDot) {
            bestDot = dot;
            bestDist = d;
            locked = true;
            label = item.label;
          }
        }
        // Public Tier-1 macro landmarks and Tier-2 POIs only (never undiscovered Tier-3 secrets).
        const worldId = registry.worldId;
        for (let i = 0; i < TIER1_LANDMARKS.length; i++) {
          const lm = TIER1_LANDMARKS[i];
          if (lm.worldId !== worldId) continue;
          const dx = lm.pos.x - input.eyePos.x;
          const dy = lm.pos.y - input.eyePos.y;
          const dz = lm.pos.z - input.eyePos.z;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq < 1 || dSq > maxRangeSq) continue;
          const d = Math.sqrt(dSq);
          const dot = (dx * ax + dy * ay + dz * az) / d;
          if (dot > bestDot) {
            bestDot = dot;
            bestDist = d;
            locked = true;
            label = lm.name;
          }
        }
        for (let i = 0; i < TIER2_POIS.length; i++) {
          const poi = TIER2_POIS[i];
          if (poi.worldId !== worldId) continue;
          const dx = poi.pos.x - input.eyePos.x;
          const dy = poi.pos.y - input.eyePos.y;
          const dz = poi.pos.z - input.eyePos.z;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq < 1 || dSq > maxRangeSq) continue;
          const d = Math.sqrt(dSq);
          const dot = (dx * ax + dy * ay + dz * az) / d;
          if (dot > bestDot) {
            bestDot = dot;
            bestDist = d;
            locked = true;
            label = poi.name;
          }
        }
      }

      const fallbackWaterY = waterHeightAt ? -999 : getWaterHeightFromRegistry(registry);
      if (!locked && (terrainHeightAt || waterHeightAt || fallbackWaterY > -900)) {
        marchSurfaceRange(
          _rangeMarchScratch,
          input.eyePos,
          ax,
          ay,
          az,
          terrainHeightAt,
          waterHeightAt,
          fallbackWaterY
        );
        bestDist = _rangeMarchScratch.dist;
        locked = bestDist < RANGEFINDER_MAX_RANGE_M;
        label = locked ? (_rangeMarchScratch.hitWater ? 'WATER' : 'TERRAIN') : '';
      }

      state.rangefinderDistM = bestDist;
      state.rangefinderLocked = locked;
      state.rangefinderLabel = label;

      setAimForward(state.ikAimTarget, input.eyePos, ax, ay, az, clamp(bestDist, 2.0, 250.0));
      state.ikAimWeight = clamp(Math.max(0.82, 0.85 * state.equipBlend), 0, 1);
      out.rangefinderDistM = bestDist;
      out.rangefinderHasLock = locked;
      out.rangefinderTargetLabel = label;
      out.activePrompt = locked
        ? label
          ? `LOCK ${Math.round(bestDist)}M · ${label.toUpperCase()}`
          : `LOCK ${Math.round(bestDist)}M`
        : 'AIM RANGEFINDER';
      break;
    }

    case 'grapple': {
      if (state.grapplePhase === 'idle') {
        if (registry) {
          findNearestGrappleAnchor(
            state._anchorQuery,
            registry,
            input.playerPos,
            input.aimDir,
            GRAPPLE_MAX_RANGE_M
          );
        } else {
          state._anchorQuery.found = false;
        }

        if (state._anchorQuery.found && state._anchorQuery.anchor) {
          state.ikAimTarget.x = state._anchorQuery.anchorPos.x;
          state.ikAimTarget.y = state._anchorQuery.anchorPos.y;
          state.ikAimTarget.z = state._anchorQuery.anchorPos.z;
          state.ikAimWeight = 0.86;
          out.activePrompt = `GRAPPLE · ${state._anchorQuery.anchor.label.toUpperCase()}`;

          if (input.primaryPressed && input.stamina >= GRAPPLE_STAMINA_COST * 0.5) {
            state.grapplePhase = 'casting';
            state.grappleTimer = 0;
            state.grappleAnchorId = state._anchorQuery.anchor.id;
            state.grappleAnchorPos.x = state._anchorQuery.anchorPos.x;
            state.grappleAnchorPos.y = state._anchorQuery.anchorPos.y;
            state.grappleAnchorPos.z = state._anchorQuery.anchorPos.z;
            state.grappleTipPos.x = px;
            state.grappleTipPos.y = py + 1.25;
            state.grappleTipPos.z = pz;
            state.grappleInitialDist = state._anchorQuery.distM;
            state.grappleCableLen = 0;
          }
        } else {
          setAimForward(state.ikAimTarget, input.eyePos, ax, ay, az, 6.0);
          state.ikAimWeight = Math.max(0.82, 0.85 * state.equipBlend);
          out.activePrompt = 'AIM AT ANCHOR';
        }
      } else if (state.grapplePhase === 'casting') {
        state.grappleTimer += safeDt;
        const dx = state.grappleAnchorPos.x - state.grappleTipPos.x;
        const dy = state.grappleAnchorPos.y - state.grappleTipPos.y;
        const dz = state.grappleAnchorPos.z - state.grappleTipPos.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const step = GRAPPLE_ATTACH_SPEED_MPS * safeDt;

        state.ikAimTarget.x = state.grappleAnchorPos.x;
        state.ikAimTarget.y = state.grappleAnchorPos.y;
        state.ikAimTarget.z = state.grappleAnchorPos.z;
        state.ikAimWeight = 1.0;

        if (dist <= Math.max(0.85, step)) {
          state.grappleTipPos.x = state.grappleAnchorPos.x;
          state.grappleTipPos.y = state.grappleAnchorPos.y;
          state.grappleTipPos.z = state.grappleAnchorPos.z;
          state.grapplePhase = 'pulling';
          state.grappleTimer = 0;
          const pDx = state.grappleAnchorPos.x - px;
          const pDy = state.grappleAnchorPos.y - py;
          const pDz = state.grappleAnchorPos.z - pz;
          state.grappleInitialDist = Math.max(0.5, Math.sqrt(pDx * pDx + pDy * pDy + pDz * pDz));
          state.grappleCableLen = state.grappleInitialDist;
          out.grappleCableTension = 1.0;
          out.grappleStaminaDrain = GRAPPLE_STAMINA_COST;
        } else if (state.grappleTimer > 1.5) {
          releaseGrapple(state, out);
        } else {
          const inv = 1 / dist;
          state.grappleTipPos.x += dx * inv * step;
          state.grappleTipPos.y += dy * inv * step;
          state.grappleTipPos.z += dz * inv * step;
          const cDx = state.grappleTipPos.x - px;
          const cDy = state.grappleTipPos.y - (py + 1.25);
          const cDz = state.grappleTipPos.z - pz;
          state.grappleCableLen = Math.sqrt(cDx * cDx + cDy * cDy + cDz * cDz);
        }
        out.activePrompt = 'CASTING LINE';
      } else if (state.grapplePhase === 'pulling') {
        state.grappleTimer += safeDt;
        const dx = state.grappleAnchorPos.x - px;
        const dy = state.grappleAnchorPos.y - py;
        const dz = state.grappleAnchorPos.z - pz;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        state.ikAimTarget.x = state.grappleAnchorPos.x;
        state.ikAimTarget.y = state.grappleAnchorPos.y;
        state.ikAimTarget.z = state.grappleAnchorPos.z;
        state.ikAimWeight = 1.0;

        if (
          dist <= GRAPPLE_RELEASE_DIST_M ||
          state.grappleTimer >= GRAPPLE_MAX_DURATION_SEC ||
          (!input.primaryHeld && state.grappleTimer > 0.18)
        ) {
          releaseGrapple(state, out);
        } else {
          const inv = 1 / Math.max(dist, 1e-4);
          const ux = dx * inv;
          const uy = dy * inv;
          const uz = dz * inv;

          const radialSpeed = input.playerVel.x * ux + input.playerVel.y * uy + input.playerVel.z * uz;
          const speedError = Math.max(0, GRAPPLE_MAX_PULL_SPEED_MPS - radialSpeed);
          const g = Number.isFinite(input.surfaceGravity) ? Math.max(0, input.surfaceGravity) : 9.80665;
          const gravityAssist = uy > 0 ? 0.65 * g * uy : 0;
          const pullMag = Math.min(GRAPPLE_MAX_ACCEL_MPS2, GRAPPLE_PULL_ACCEL_MPS2 * clamp(speedError / 8, 0.25, 1.0) + gravityAssist);

          // Lightly damp perpendicular velocity while retaining swing arc feel.
          const vxPerp = input.playerVel.x - radialSpeed * ux;
          const vyPerp = input.playerVel.y - radialSpeed * uy;
          const vzPerp = input.playerVel.z - radialSpeed * uz;

          let accX = ux * pullMag - vxPerp * GRAPPLE_PERP_DAMPING;
          let accY = uy * pullMag - vyPerp * GRAPPLE_PERP_DAMPING;
          let accZ = uz * pullMag - vzPerp * GRAPPLE_PERP_DAMPING;
          const accMag = Math.sqrt(accX * accX + accY * accY + accZ * accZ);
          if (accMag > GRAPPLE_MAX_ACCEL_MPS2) {
            const s = GRAPPLE_MAX_ACCEL_MPS2 / accMag;
            accX *= s;
            accY *= s;
            accZ *= s;
          }

          out.grappleAccel.x = accX;
          out.grappleAccel.y = accY;
          out.grappleAccel.z = accZ;
          state.grappleCableLen = dist;
          out.grappleCableTension = clamp(
            0.45 + 0.55 * (Math.max(0, dist - GRAPPLE_RELEASE_DIST_M) / Math.max(1, state.grappleInitialDist)),
            0,
            1
          );
          out.activePrompt = 'REELING';
        }
      } else {
        setAimForward(state.ikAimTarget, input.eyePos, ax, ay, az, 5.0);
        state.ikAimWeight = Math.max(0.82, 0.82 * state.equipBlend);
        out.activePrompt = 'GRAPPLE RECOIL';
      }

      if (state.grapplePhase === 'casting' || state.grapplePhase === 'pulling') {
        out.grappleCableStart.x = px;
        out.grappleCableStart.y = py + 1.25;
        out.grappleCableStart.z = pz;
        out.grappleCableEnd.x = state.grappleTipPos.x;
        out.grappleCableEnd.y = state.grappleTipPos.y;
        out.grappleCableEnd.z = state.grappleTipPos.z;
        out.grappleCableLength = state.grappleCableLen;
        out.grappleAnchorId = state.grappleAnchorId;
      }
      break;
    }

    case 'repair': {
      const craftPos = input.craftPos;
      const integrity = clamp(Number.isFinite(input.craftIntegrity) ? input.craftIntegrity : 1, 0, 1);
      let inRange = false;
      if (craftPos) {
        const dx = craftPos.x - px;
        const dy = craftPos.y - py;
        const dz = craftPos.z - pz;
        inRange = dx * dx + dy * dy + dz * dz <= REPAIR_MAX_DIST_M * REPAIR_MAX_DIST_M;
      }

      const damaged = integrity < 0.999;
      if (state.repairPhase === 'idle' || (state.repairPhase === 'complete' && !input.primaryHeld)) {
        state.repairProgress = integrity;
        if (damaged) {
          state.repairPhase = 'idle';
        }
      }

      if (inRange && craftPos && damaged) {
        const alreadyDone = state.repairPhase === 'complete' && state.repairProgress >= 1;
        const weldJitter = input.primaryHeld && !alreadyDone ? Math.sin(state.repairProgress * 95) * 0.06 : 0;
        state.ikAimTarget.x = craftPos.x + weldJitter;
        state.ikAimTarget.y = craftPos.y + 0.65;
        state.ikAimTarget.z = craftPos.z;
        state.ikAimWeight = input.primaryHeld && !alreadyDone ? 0.96 : 0.84;

        if (alreadyDone) {
          out.activePrompt = 'CRAFT REPAIRED';
        } else if (input.primaryHeld) {
          state.repairPhase = 'repairing';
          const baseProgress = Math.max(state.repairProgress, integrity);
          const nextProgress = clamp(baseProgress + REPAIR_RATE_PER_SEC * safeDt, 0, 1);
          const delta = Math.max(0, nextProgress - baseProgress);
          state.repairProgress = nextProgress;
          out.repairActive = inRange && input.primaryHeld && damaged && !alreadyDone;
          out.repairDelta = delta;
          out.activePrompt = `REPAIRING ${Math.round(nextProgress * 100)}%`;

          if (baseProgress < 1 && nextProgress >= 1) {
            state.repairPhase = 'complete';
            out.repairCompletedThisTick = true;
            out.activePrompt = 'CRAFT REPAIRED';
          }
        } else {
          state.repairPhase = 'idle';
          out.activePrompt = 'HOLD TO REPAIR CRAFT';
        }
      } else if (inRange && integrity >= 0.999) {
        state.repairPhase = 'complete';
        state.repairProgress = 1;
        setAimForward(state.ikAimTarget, input.eyePos, ax, ay, az, 2.2);
        state.ikAimWeight = Math.max(0.82, 0.82 * state.equipBlend);
        out.activePrompt = 'HULL AT 100%';
      } else {
        state.repairPhase = 'idle';
        setAimForward(state.ikAimTarget, input.eyePos, ax, ay, az, 2.2);
        state.ikAimWeight = Math.max(0.82, 0.82 * state.equipBlend);
        out.activePrompt = 'APPROACH CRAFT TO REPAIR';
      }

      out.repairProgress = state.repairProgress;
      break;
    }
  }

  out.activeTool = state.activeTool;
  out.ikAimTarget.x = state.ikAimTarget.x;
  out.ikAimTarget.y = state.ikAimTarget.y;
  out.ikAimTarget.z = state.ikAimTarget.z;
  out.ikAimWeight = state.ikAimWeight;
  out.grapplePhase = state.grapplePhase;
  out.scannerPulseRadiusM = state.scannerRadiusM;
  out.scannerPulseAlpha = state.scannerAlpha;
  return out;
}
