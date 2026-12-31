import { columnDistance, columnExit, onFootprint, sweepColumn } from './surface/columnProfile';
import { snowSurfaceAt, type ResolvedParkourPiece, type WorldOBB } from './surface/parkourTypes';

/** Fixed 120 Hz parkour physics step (matches engine.ts FIXED_DT without circular import). */
export const PARKOUR_FIXED_DT = 1 / 120;

export const STANDARD_GRAVITY = 9.80665;

// Capsule geometry (m)
export const CAPSULE_RADIUS = 0.34;
export const CAPSULE_STANDING_HEIGHT = 1.78;
export const CAPSULE_CROUCH_HEIGHT = 1.12;
export const CAPSULE_SLIDE_HEIGHT = 0.82;
export const CAPSULE_COIL_HEIGHT = 1.15;

// Movement & Mirror's Edge verb tuning constants
export const WALK_SPEED = 4.2;
export const SPRINT_BASE_SPEED = 8.8;
export const SPRINT_FLOW_MIN_SPEED = 11.5;
export const SPRINT_FLOW_MAX_SPEED = 13.5;
export const SPRINT_RAMP_SEC = 2.5; // inside [2.2, 2.8] s
export const GROUND_ACCEL = 28.0;
export const GROUND_DECEL = 24.0;
export const AIR_ACCEL = 8.5;
export const JUMP_SPEED_1G = 5.0; // ~1.27m vertical pop at 1g; matches onFootLocomotion.ts: 5.0 * clamp((g0/g)^0.08, 0.9, 1.12)
export const COIL_JUMP_BONUS = 1.08;

// Buffers & timing windows
export const UP_BUFFER_SEC = 0.165;
export const COYOTE_SEC = 0.135;
const VAULT_PLANT_SEC = .125;
export const ROLL_PRE_WINDOW_SEC = 0.30;
export const ROLL_POST_WINDOW_SEC = 0.12;
export const ROLL_TRIGGER_VY = -7.5;
export const ROLL_DURATION_SEC = 0.55;
export const STUMBLE_DURATION_SEC = 0.55;
export const LEDGE_CANCEL_SEC = 0.06; // <= 0.10s instant cancel/drop

// Retention & bonus multipliers
export const SPEED_VAULT_RETENTION = 0.96; // >= 95%
export const KONG_VAULT_RETENTION = 0.98; // >= 95%
export const ROLL_SPEED_RETENTION = 0.90; // >= 85%
export const STUMBLE_SPEED_MULTIPLIER = 0.48; // 52% drop (inside 45-60% drop)
export const ICE_WALL_BONUS_MULT = 1.25; // +25% crampon bonus
export const ORION_LOW_G_WALL_RUN_MULT = 1.35; // +35% low-G wall-run bonus
export const THERMAL_VENT_MIN_VY = 5.5;

// Angle & reach thresholds
export const VERT_CLIMB_MAX_DEG = 25;
export const WALL_RUN_MIN_DEG = 25;
export const WALL_RUN_MAX_DEG = 72;
export const OBLIQUE_LEDGE_REJECT_DEG = 70;
export const VERT_CLIMB_MAX_REACH_1G = 3.6;

export const WALL_RUN_BASE_DURATION_SEC = 1.65;
export const WALL_RUN_BASE_SPEED = 9.2;
export const WALL_RUN_GRAVITY_SCALE = 0.22;
export const WALL_KICK_REGRAB_COOLDOWN_SEC = 0.18;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_SWEEP_ITERS = 4;

export type ParkourVerb =
  | 'none'
  | 'sprint_ramp'
  | 'slide'
  | 'speed_vault'
  | 'kong_vault'
  | 'horiz_wall_run'
  | 'vert_wall_climb'
  | 'wall_kick_180'
  | 'ledge_mantle'
  | 'cat_leap'
  | 'coil_jump'
  | 'springboard'
  | 'timed_skill_roll'
  | 'stumble'
  | 'vine_swing'
  | 'thermal_vault'
  | 'snow_cushion';

export type ParkourMode =
  | 'ground'
  | 'air'
  | 'slide'
  | 'vault'
  | 'wall_run'
  | 'wall_climb'
  | 'ledge_hang'
  | 'ledge_mantle'
  | 'vine_swing'
  | 'skill_roll'
  | 'stumble';

/** Mirror's Edge 2-button + quick-turn control contract. */
export interface ParkourInput {
  /** Forward/back axis [-1..1] (W/S). */
  moveForward: number;
  /** Right/left axis [-1..1] (D/A). */
  moveRight: number;
  /** Look yaw in radians (0 = -Z forward, right-handed Y-up). */
  yawRad: number;
  /** Space held: jump / vault / wall-run / climb / mantle / vine swing. */
  upHeld: boolean;
  /** Space rising edge. */
  upPressed: boolean;
  /** Ctrl/C held: crouch / slide / coil / drop / skill roll. */
  downHeld: boolean;
  /** Ctrl/C rising edge. */
  downPressed: boolean;
  /** Q rising edge: 180° quick-turn or wall-kick-180. */
  quickTurnPressed: boolean;
  /** Optional explicit sprint toggle; defaults to true (Mirror's Edge auto-sprint forward). */
  sprintHeld?: boolean;
}

export interface SweptOBBHit {
  hit: boolean;
  toi: number;
  nx: number;
  ny: number;
  nz: number;
  penetration: number;
}

export interface ParkourState {
  // Position (world feet Y) & previous frame interpolation anchors
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;

  // Linear velocity (m/s)
  vx: number;
  vy: number;
  vz: number;

  // Orientation
  yawRad: number;
  prevYawRad: number;

  // Grounding & posture
  grounded: boolean;
  mode: ParkourMode;
  capsuleHeight: number;
  activePieceId: string;
  activePieceKind: string;
  surfaceNormalX: number;
  surfaceNormalY: number;
  surfaceNormalZ: number;

  // Timers
  sprintRampTimer: number;
  coyoteTimer: number;
  upBufferTimer: number;
  rollBufferTimer: number;
  rollGraceTimer: number;
  pendingImpactHorizSpeed: number;
  stateTimer: number;
  airTime: number;
  airPeakVy: number;
  airDistHoriz: number;
  wallCooldownTimer: number;
  wallCooldownPieceId: string;
  wallCooldownNormalX: number;
  wallCooldownNormalZ: number;
  ledgeCooldownTimer: number;
  vineCooldownTimer: number;
  lastUpHeld: boolean;

  // Active wall-run / climb / ledge / vault / vine state
  wallNormalX: number;
  wallNormalZ: number;
  wallFaceX: number;
  wallFaceZ: number;
  wallDirX: number;
  wallDirZ: number;
  wallRunMaxDuration: number;
  wallReleaseTimer: number;
  wallRunSpeedMult: number;
  wallSideSign: number; // -1 left wall, +1 right wall, 0 perpendicular
  climbStartY: number;
  climbMaxReach: number;
  climbPeakY: number;
  wallClimbExhaustedPieceId: string;
  wallClimbExhaustedNormalX: number;
  wallClimbExhaustedNormalZ: number;

  ledgeTargetX: number;
  ledgeTargetY: number;
  ledgeTargetZ: number;
  ledgeStartX: number;
  ledgeStartY: number;
  ledgeStartZ: number;
  ledgeEntrySpeed: number;
  ledgeDuration: number;

  vaultTargetX: number;
  vaultTargetY: number;
  vaultTargetZ: number;
  vaultStartX: number;
  vaultStartY: number;
  vaultStartZ: number;
  vaultDuration: number;
  vaultLowCatch: boolean;
  /** How much of the first part of this crossing is needed to lift the knees. */
  vaultPlantWeight: number;
  vaultExitVx: number;
  vaultExitVz: number;
  vaultPlantTimer: number;
  vaultPlantSpeed: number;
  vaultPlantId: string;
  vaultHandX: number;
  vaultHandY: number;
  vaultHandZ: number;
  vaultHandRightX: number;
  vaultHandRightZ: number;

  vineAnchorX: number;
  vineAnchorY: number;
  vineAnchorZ: number;
  vineDirX: number;
  vineDirZ: number;
  vineLength: number;
  vineRestLength: number;
  vineRadialSpeed: number;
  vineSideSpeed: number;
  vineForwardX: number;
  vineForwardZ: number;
  vineTheta: number;
  vineOmega: number;

  // Runner's Flow & anti-spam history (flat fields — zero GC)
  flowLevel: number; // 0..1
  flowChainCount: number;
  prevFlowVerb1: ParkourVerb;
  prevFlowVerb2: ParkourVerb;
  lastVerb: ParkourVerb;
  flowSpamRejected: boolean;

  // Telemetry accumulators
  lastLandingVy: number;
  lastRollRetainedRatio: number;
  lastVaultRetainedRatio: number;
  pendingQuickTurnDeltaRad: number;
  rejectObliqueCount: number;
}

export interface ParkourStepOutput {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  horizSpeed: number;
  yawRad: number;
  capsuleHeight: number;
  grounded: boolean;
  mode: ParkourMode;
  activeVerb: ParkourVerb;
  flowLevel: number;
  flowChainCount: number;
  wallSideSign: number; // -1 left, +1 right, 0 none
  quickTurnDeltaRad: number;
  jumpedThisTick: boolean;
  sideHitThisTick: boolean;
  timedPushThisTick: boolean;
  reboundThisTick: boolean;
  vaultTriggeredThisTick: boolean;
  wallRunStartedThisTick: boolean;
  wallClimbStartedThisTick: boolean;
  wallKickTriggeredThisTick: boolean;
  ledgeGrabbedThisTick: boolean;
  ledgeDroppedThisTick: boolean;
  rollTriggeredThisTick: boolean;
  stumbleTriggeredThisTick: boolean;
  springboardTriggeredThisTick: boolean;
  thermalVaultTriggeredThisTick: boolean;
  vineAttachedThisTick: boolean;
  flowSpamRejectedThisTick: boolean;
  obliqueLedgeRejectedThisTick: boolean;
  activePieceId: string;
  waterDepth: number;
  inWater: boolean;
  handTargetLX: number;
  handTargetLY: number;
  handTargetLZ: number;
  handTargetRX: number;
  handTargetRY: number;
  handTargetRZ: number;
  contactLockL: number;
  contactLockR: number;
  activeVinePieceId: string;
  activeVineTheta: number;
  activeVineDirX: number;
  activeVineDirZ: number;
  wallNormalX: number;
  wallNormalZ: number;
  wallDirX: number;
  wallDirZ: number;
  wallFaceX: number;
  wallFaceZ: number;
}

interface FaceProbeScratch {
  found: boolean;
  dist: number;
  nx: number;
  nz: number;
  faceX: number;
  faceZ: number;
  deckY: number;
  bottomY: number;
  pieceIndex: number;
  obb: WorldOBB | null;
}

// Module-level zero-GC scratch structures (overwritten synchronously before every read).
const _hitScratch: SweptOBBHit = { hit: false, toi: 1, nx: 0, ny: 0, nz: 0, penetration: 0 };
const _bestHitScratch: SweptOBBHit = { hit: false, toi: 1, nx: 0, ny: 0, nz: 0, penetration: 0 };
const _columnNormal = { nx: 0, nz: 0 };
const _faceScratch: FaceProbeScratch = {
  found: false,
  dist: Infinity,
  nx: 0,
  nz: 0,
  faceX: 0,
  faceZ: 0,
  deckY: 0,
  bottomY: 0,
  pieceIndex: -1,
  obb: null,
};

export function createSweptOBBHit(): SweptOBBHit {
  return { hit: false, toi: 1, nx: 0, ny: 0, nz: 0, penetration: 0 };
}

export function createParkourState(x = 0, y = 0, z = 0, yawRad = 0): ParkourState {
  return {
    x,
    y,
    z,
    prevX: x,
    prevY: y,
    prevZ: z,
    vx: 0,
    vy: 0,
    vz: 0,
    yawRad,
    prevYawRad: yawRad,
    grounded: true,
    mode: 'ground',
    capsuleHeight: CAPSULE_STANDING_HEIGHT,
    activePieceId: '',
    activePieceKind: '',
    surfaceNormalX: 0,
    surfaceNormalY: 1,
    surfaceNormalZ: 0,
    sprintRampTimer: 0,
    coyoteTimer: COYOTE_SEC,
    upBufferTimer: 0,
    rollBufferTimer: 0,
    rollGraceTimer: 0,
    pendingImpactHorizSpeed: 0,
    stateTimer: 0,
    airTime: 0,
    airPeakVy: 0,
    airDistHoriz: 0,
    wallCooldownTimer: 0,
    wallCooldownPieceId: '',
    wallCooldownNormalX: 0,
    wallCooldownNormalZ: 0,
    ledgeCooldownTimer: 0,
    vineCooldownTimer: 0,
    lastUpHeld: false,
    wallNormalX: 0,
    wallNormalZ: 0,
    wallFaceX: 0,
    wallFaceZ: 0,
    wallDirX: 0,
    wallDirZ: 0,
    wallRunMaxDuration: WALL_RUN_BASE_DURATION_SEC,
    wallReleaseTimer: 0,
    wallRunSpeedMult: 1,
    wallSideSign: 0,
    climbStartY: 0,
    climbMaxReach: VERT_CLIMB_MAX_REACH_1G,
    climbPeakY: 0,
    wallClimbExhaustedPieceId: '',
    wallClimbExhaustedNormalX: 0,
    wallClimbExhaustedNormalZ: 0,
    ledgeTargetX: 0,
    ledgeTargetY: 0,
    ledgeTargetZ: 0,
    ledgeStartX: 0,
    ledgeStartY: 0,
    ledgeStartZ: 0,
    ledgeEntrySpeed: 0,
    ledgeDuration: 0.25,
    vaultTargetX: 0,
    vaultTargetY: 0,
    vaultTargetZ: 0,
    vaultStartX: 0,
    vaultStartY: 0,
    vaultStartZ: 0,
    vaultDuration: 0.22,
    vaultLowCatch: false,
    vaultPlantWeight: 0,
    vaultExitVx: 0,
    vaultExitVz: 0,
    vaultPlantTimer: 0,
    vaultPlantSpeed: 0,
    vaultPlantId: '',
    vaultHandX: 0,
    vaultHandY: 0,
    vaultHandZ: 0,
    vaultHandRightX: 1,
    vaultHandRightZ: 0,
    vineAnchorX: 0,
    vineAnchorY: 0,
    vineAnchorZ: 0,
    vineDirX: 0,
    vineDirZ: -1,
    vineLength: 3.6,
    vineRestLength: 0,
    vineRadialSpeed: 0,
    vineSideSpeed: 0,
    vineForwardX: 0,
    vineForwardZ: -1,
    vineTheta: 0,
    vineOmega: 0,
    flowLevel: 0,
    flowChainCount: 0,
    prevFlowVerb1: 'none',
    prevFlowVerb2: 'none',
    lastVerb: 'none',
    flowSpamRejected: false,
    lastLandingVy: 0,
    lastRollRetainedRatio: 0,
    lastVaultRetainedRatio: 0,
    pendingQuickTurnDeltaRad: 0,
    rejectObliqueCount: 0,
  };
}

export function createParkourOutput(): ParkourStepOutput {
  return {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    horizSpeed: 0,
    yawRad: 0,
    capsuleHeight: CAPSULE_STANDING_HEIGHT,
    grounded: true,
    mode: 'ground',
    activeVerb: 'none',
    flowLevel: 0,
    flowChainCount: 0,
    wallSideSign: 0,
    quickTurnDeltaRad: 0,
    jumpedThisTick: false,
    sideHitThisTick: false,
    timedPushThisTick: false,
    reboundThisTick: false,
    vaultTriggeredThisTick: false,
    wallRunStartedThisTick: false,
    wallClimbStartedThisTick: false,
    wallKickTriggeredThisTick: false,
    ledgeGrabbedThisTick: false,
    ledgeDroppedThisTick: false,
    rollTriggeredThisTick: false,
    stumbleTriggeredThisTick: false,
    springboardTriggeredThisTick: false,
    thermalVaultTriggeredThisTick: false,
    vineAttachedThisTick: false,
    flowSpamRejectedThisTick: false,
    obliqueLedgeRejectedThisTick: false,
    activePieceId: '',
    waterDepth: 0,
    inWater: false,
    handTargetLX: 0,
    handTargetLY: 0,
    handTargetLZ: 0,
    handTargetRX: 0,
    handTargetRY: 0,
    handTargetRZ: 0,
    contactLockL: 0,
    contactLockR: 0,
    activeVinePieceId: '',
    activeVineTheta: 0,
    activeVineDirX: 0,
    activeVineDirZ: 0,
    wallNormalX: 0,
    wallNormalZ: 0,
    wallDirX: 0,
    wallDirZ: 0,
    wallFaceX: 0,
    wallFaceZ: 0,
  };
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstepDescending(high: number, low: number, x: number): number {
  const t = clampVal((high - x) / (high - low), 0, 1);
  return t * t * (3 - 2 * t);
}

function normalizeAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function alignWallRunYaw(
  currentYaw: number,
  wallDirX: number,
  wallDirZ: number,
  wallSideSign: number,
  steerAlpha: number,
): number {
  const wallYaw = Math.atan2(-wallDirX, -wallDirZ);
  let diff = normalizeAngleRad(currentYaw - wallYaw);
  // Right wall (wallSideSign > 0): -yaw faces into wall; left wall (< 0): +yaw faces into wall.
  const inwardSign = wallSideSign >= 0 ? -1 : 1;
  if (diff * inwardSign > 0.12) {
    diff = 0.12 * inwardSign;
  }
  return normalizeAngleRad(wallYaw + diff * (1 - steerAlpha));
}

function computeLowGWallRunMult(gravity: number): number {
  const g = Math.max(1.0, gravity);
  if (g <= 7.2) {
    // At Orion 6.67 m/s² => exactly 1.35 (+35% wall-run carry/duration).
    return ORION_LOW_G_WALL_RUN_MULT + Math.max(0, (6.67 - g) / 6.67) * 0.15;
  }
  return clampVal(Math.pow(STANDARD_GRAVITY / g, 0.35), 0.72, 1.32);
}

export function computeJumpSpeed(gravity: number): number {
  const g = Math.max(1.0, gravity);
  // Matches onFootLocomotion.ts computeGravityLocomotionProfile: slight pushoff-work advantage in low-G
  // (constant muscle stroke against lighter weight) using clamped (g0 / g)^0.08.
  return JUMP_SPEED_1G * clampVal(Math.pow(STANDARD_GRAVITY / g, 0.08), 0.9, 1.12);
}

function computeClimbMaxReach(gravity: number): number {
  const g = Math.max(1.0, gravity);
  if (Math.abs(g - STANDARD_GRAVITY) < 0.01) return VERT_CLIMB_MAX_REACH_1G;
  return VERT_CLIMB_MAX_REACH_1G * clampVal(Math.sqrt(STANDARD_GRAVITY / g), 0.75, 1.45);
}

function computeApproachDegFromNormal(dirX: number, dirZ: number, nx: number, nz: number): number {
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-6) return 90;
  const inv = 1 / len;
  const cosIntoWall = -((dirX * inv) * nx + (dirZ * inv) * nz);
  if (cosIntoWall <= 0) return 90 + Math.acos(clampVal(-cosIntoWall, -1, 1)) * RAD_TO_DEG;
  return Math.acos(clampVal(cosIntoWall, -1, 1)) * RAD_TO_DEG;
}

/** Redirect existing momentum, limited by lateral acceleration. A reversal
 * still needs a brake or wall contact. Rotation alone never adds energy. */
function steerMomentum(state: ParkourState, x: number, z: number, speed: number, lateralDv: number): void {
  const dot = state.vx * x + state.vz * z;
  if (speed < 0.1 || dot < -0.25 * speed) return;
  const cross = state.vx * z - state.vz * x;
  const theta = clampVal(Math.atan2(cross, dot), -lateralDv / speed, lateralDv / speed);
  const sin = Math.sin(theta);
  const cos = Math.cos(theta);
  const vx = state.vx;
  state.vx = vx * cos - state.vz * sin;
  state.vz = vx * sin + state.vz * cos;
}

/** A fresh jump just before touchdown lets the planted foot cut across
 * the incoming line. Recycle at most a third of the downward kinetic
 * energy. A wall, a hard fall and a reversal each need their own move. */
function tryRebound(state: ParkourState, wishX: number, wishZ: number, impactVy: number): boolean {
  if (impactVy > -2.8 || impactVy <= ROLL_TRIGGER_VY || state.upBufferTimer < UP_BUFFER_SEC - .115) return false;
  const speed = Math.hypot(state.vx, state.vz);
  if (speed < 4.8) return false;
  const cos = (state.vx * wishX + state.vz * wishZ) / (speed * Math.hypot(wishX, wishZ));
  if (cos < .12 || cos > .953) return false;
  const load = -impactVy;
  steerMomentum(state, wishX, wishZ, speed, Math.min(.75 * speed, 3.2 + .48 * load));
  const target = Math.min(10.4, Math.sqrt(speed * speed + load * load / 3));
  const gain = Math.max(1, target / speed);
  state.vx *= gain;
  state.vz *= gain;
  return true;
}

/** Take up line at the grip, leaving a shorter pendulum after a high catch.
 * The radial spring is critically damped. Once it settles the motion is
 * the unforced pendulum when coasting, with period 2π√(L/g). */
function advanceVine(
  s: ParkourState, dt: number, gravity: number, wishX: number, wishZ: number
): number {
  const startL = Math.max(1.5, s.vineLength);
  const rest = s.vineRestLength || startL;
  const offset = startL - rest;
  if (Math.abs(offset) + Math.abs(s.vineRadialSpeed) > .0001) {
    const rate = 10;
    const decay = Math.exp(-rate * dt);
    const slope = s.vineRadialSpeed + rate * offset;
    s.vineLength = Math.max(1.5, rest + (offset + slope * dt) * decay);
    s.vineRadialSpeed = (s.vineRadialSpeed - rate * slope * dt) * decay;
  } else {
    s.vineLength = rest;
    s.vineRadialSpeed = 0;
  }
  const length = s.vineLength;
  // The line can sweep about the anchor in three dimensions. Retain
  // both tangent components on an oblique grab. Only load along the
  // line is absorbed. Sliding down the rope conserves angular momentum.
  const dx = s.vineDirX, dz = s.vineDirZ;
  const sn = Math.sin(s.vineTheta), cs = Math.cos(s.vineTheta);
  const takeUp = Math.min(1, startL / length);
  const pump = wishX * dx + wishZ * dz;
  const steer = wishZ * dx - wishX * dz;
  let tang = s.vineOmega * startL * takeUp + (2.2 * pump - gravity * sn) * dt;
  const side = s.vineSideSpeed * takeUp + 5.4 * steer * dt;
  // Load the harness gradually before the apex.
  if (s.vineTheta * tang > 0) {
    const limit = Math.sqrt(68 * Math.max(0, 1.25 - Math.abs(s.vineTheta)) * length);
    tang = clampVal(tang, -limit, limit);
  }
  const ux = dx * sn, uy = -cs, uz = dz * sn;
  const vx = tang * dx * cs - side * dz;
  const vy = tang * sn;
  const vz = tang * dz * cs + side * dx;
  // Advect the position and velocity together along the great circle.
  // This avoids a pole singularity when the runner crosses the nadir.
  const speed = Math.hypot(tang, side);
  const arc = speed * dt / length;
  const c = Math.cos(arc), p = Math.sin(arc);
  const advance = speed > 1e-8 ? p / speed : 0;
  const nx = ux * c + vx * advance;
  const ny = uy * c + vy * advance;
  const nz = uz * c + vz * advance;
  const radial = Math.hypot(nx, nz);
  const sign = nx * s.vineForwardX + nz * s.vineForwardZ < 0 ? -1 : 1;
  if (radial > 1e-8) {
    s.vineDirX = nx * sign / radial;
    s.vineDirZ = nz * sign / radial;
  }
  s.vineTheta = sign * Math.min(1.25, Math.atan2(radial, -ny));
  const sinT = Math.sin(s.vineTheta), cosT = Math.cos(s.vineTheta);
  const wx = vx * c - ux * speed * p, wy = vy * c - uy * speed * p, wz = vz * c - uz * speed * p;
  s.vineSideSpeed = wz * s.vineDirX - wx * s.vineDirZ;
  let tangent = (wx * s.vineDirX + wz * s.vineDirZ) * cosT + wy * sinT;
  if (Math.abs(s.vineTheta) >= 1.25 && s.vineTheta * tangent > 0) tangent = 0;
  s.vineOmega = tangent / length;
  const horizontal = tangent * cosT + s.vineRadialSpeed * sinT;
  s.x = s.vineAnchorX + length * sinT * s.vineDirX - .37 * s.vineForwardX;
  s.y = s.vineAnchorY - length * cosT - 1.66;
  s.z = s.vineAnchorZ + length * sinT * s.vineDirZ - .37 * s.vineForwardZ;
  s.vx = s.vineDirX * horizontal - s.vineDirZ * s.vineSideSpeed;
  s.vy = tangent * sinT - s.vineRadialSpeed * cosT;
  s.vz = s.vineDirZ * horizontal + s.vineDirX * s.vineSideSpeed;
  s.grounded = false;
  return speed;
}

function awardFlow(
  state: ParkourState,
  out: ParkourStepOutput,
  verb: ParkourVerb,
  baseDelta: number,
): void {
  state.lastVerb = verb;
  if (verb === state.prevFlowVerb1) {
    state.flowSpamRejected = true;
    out.flowSpamRejectedThisTick = true;
    return;
  }
  state.flowSpamRejected = false;
  const repeatPenalty = verb === state.prevFlowVerb2 ? 0.35 : 1.0;
  state.flowLevel = clampVal(state.flowLevel + baseDelta * repeatPenalty, 0, 1);
  state.flowChainCount += 1;
  state.prevFlowVerb2 = state.prevFlowVerb1;
  state.prevFlowVerb1 = verb;
}

/**
 * Analytical continuous swept-capsule vs Y-yawed WorldOBB solver (zero tunneling).
 * Writes result into `out` with zero heap allocations.
 */
export function sweepCapsuleVsOBB(
  startX: number,
  startFootY: number,
  startZ: number,
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  height: number,
  obb: WorldOBB,
  out: SweptOBBHit,
): boolean {
  // Transform relative foot position and displacement into OBB local frame
  const relX = startX - obb.cx;
  const relY = startFootY - obb.cy;
  const relZ = startZ - obb.cz;

  const lx0 = relX * obb.rx + relZ * obb.rz;
  const lz0 = relX * obb.fx + relZ * obb.fz;
  const ly0 = relY;

  const dlx = dx * obb.rx + dz * obb.rz;
  const dlz = dx * obb.fx + dz * obb.fz;
  const dly = dy;

  if (obb.profile) {
    return sweepColumn(obb.profile, obb, lx0, ly0, lz0, dlx, dly, dlz, radius, height, out);
  }
  const minX = -obb.hx - radius;
  const maxX = obb.hx + radius;
  const minZ = -obb.hz - radius;
  const maxZ = obb.hz + radius;
  // Capsule occupies [footY, footY + height]; box occupies [-hy, +hy]
  const minY = -obb.hy - height;
  const maxY = obb.hy;

  let tmin = 0;
  let tmax = 1;
  let hitAxis = -1;
  let hitSign = 0;

  // X slab
  if (Math.abs(dlx) < 1e-12) {
    if (lx0 <= minX || lx0 >= maxX) {
      out.hit = false;
      return false;
    }
  } else {
    const inv = 1 / dlx;
    let t1 = (minX - lx0) * inv;
    let t2 = (maxX - lx0) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      hitAxis = 0;
      hitSign = s;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) {
      out.hit = false;
      return false;
    }
  }

  // Y slab
  if (Math.abs(dly) < 1e-12) {
    if (ly0 <= minY || ly0 >= maxY) {
      out.hit = false;
      return false;
    }
  } else {
    const inv = 1 / dly;
    let t1 = (minY - ly0) * inv;
    let t2 = (maxY - ly0) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      hitAxis = 1;
      hitSign = s;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) {
      out.hit = false;
      return false;
    }
  }

  // Z slab
  if (Math.abs(dlz) < 1e-12) {
    if (lz0 <= minZ || lz0 >= maxZ) {
      out.hit = false;
      return false;
    }
  } else {
    const inv = 1 / dlz;
    let t1 = (minZ - lz0) * inv;
    let t2 = (maxZ - lz0) * inv;
    let s = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      hitAxis = 2;
      hitSign = s;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) {
      out.hit = false;
      return false;
    }
  }

  let lnx = 0;
  let lny = 0;
  let lnz = 0;
  let penetration = 0;
  let finalToi = tmin;

  if (hitAxis === -1) {
    // Already overlapping inside the expanded Minkowski box: resolve via minimum translation vector.
    // For vertical corner regions, check exact 2D rounded-corner separation first so grazing never pops out falsely.
    const clampedX = clampVal(lx0, -obb.hx, obb.hx);
    const clampedZ = clampVal(lz0, -obb.hz, obb.hz);
    const cornerDx = lx0 - clampedX;
    const cornerDz = lz0 - clampedZ;
    const horizDistSq = cornerDx * cornerDx + cornerDz * cornerDz;
    const outsideBoth = Math.abs(lx0) > obb.hx && Math.abs(lz0) > obb.hz;
    if (outsideBoth && horizDistSq >= radius * radius) {
      out.hit = false;
      return false;
    }

    const penLeft = lx0 - minX;
    const penRight = maxX - lx0;
    const penBack = lz0 - minZ;
    const penFront = maxZ - lz0;
    const penTop = maxY - ly0;
    const penBot = ly0 - minY;

    if (outsideBoth) {
      const horizDist = Math.sqrt(horizDistSq);
      const penCorner = radius - horizDist;
      const minYPen = Math.min(penTop, penBot);
      if (minYPen < penCorner) {
        if (penTop <= penBot) {
          lny = 1;
          penetration = penTop;
        } else {
          lny = -1;
          penetration = penBot;
        }
      } else {
        const invD = horizDist > 1e-8 ? 1 / horizDist : 0;
        lnx = invD > 0 ? cornerDx * invD : (lx0 >= 0 ? 1 : -1);
        lnz = invD > 0 ? cornerDz * invD : 0;
        penetration = penCorner;
      }
    } else {
      let minPen = penLeft;
      lnx = -1;
      lny = 0;
      lnz = 0;
      if (penRight < minPen) {
        minPen = penRight;
        lnx = 1;
        lny = 0;
        lnz = 0;
      }
      if (penBack < minPen) {
        minPen = penBack;
        lnx = 0;
        lny = 0;
        lnz = -1;
      }
      if (penFront < minPen) {
        minPen = penFront;
        lnx = 0;
        lny = 0;
        lnz = 1;
      }
      if (penTop <= minPen + 0.08 && penTop <= 0.35) {
        // Gentle step-on bias when feet are near top deck
        minPen = penTop;
        lnx = 0;
        lny = 1;
        lnz = 0;
      } else if (penTop < minPen) {
        minPen = penTop;
        lnx = 0;
        lny = 1;
        lnz = 0;
      }
      if (penBot < minPen) {
        minPen = penBot;
        lnx = 0;
        lny = -1;
        lnz = 0;
      }
      penetration = minPen;
    }

    // Ignore separating motion when velocity already points cleanly away from surface
    const localDot = dlx * lnx + dly * lny + dlz * lnz;
    if (localDot > 1e-6 && penetration < 0.04) {
      out.hit = false;
      return false;
    }
    finalToi = 0;
  } else {
    // Refine rounded vertical corners when hitting horizontal X/Z slabs
    if (hitAxis === 0 || hitAxis === 2) {
      const hlx = lx0 + dlx * tmin;
      const hlz = lz0 + dlz * tmin;
      if (Math.abs(hlx) > obb.hx && Math.abs(hlz) > obb.hz) {
        const cornerX = hlx >= 0 ? obb.hx : -obb.hx;
        const cornerZ = hlz >= 0 ? obb.hz : -obb.hz;
        const ox = lx0 - cornerX;
        const oz = lz0 - cornerZ;
        const a = dlx * dlx + dlz * dlz;
        const b = 2 * (ox * dlx + oz * dlz);
        const c = ox * ox + oz * oz - radius * radius;
        if (a < 1e-12) {
          out.hit = false;
          return false;
        }
        const disc = b * b - 4 * a * c;
        if (disc < 0) {
          out.hit = false;
          return false;
        }
        let tc = (-b - Math.sqrt(disc)) / (2 * a);
        if (tc < 0) tc = c <= 0 ? 0 : -1;
        if (tc < 0 || tc > 1) {
          out.hit = false;
          return false;
        }
        const yc = ly0 + dly * tc;
        if (yc <= minY || yc >= maxY) {
          out.hit = false;
          return false;
        }
        const cx = lx0 + dlx * tc - cornerX;
        const cz = lz0 + dlz * tc - cornerZ;
        const cLen = Math.hypot(cx, cz);
        if (cLen < 1e-8) {
          out.hit = false;
          return false;
        }
        lnx = cx / cLen;
        lnz = cz / cLen;
        finalToi = tc;
      } else {
        if (hitAxis === 0) lnx = hitSign;
        else lnz = hitSign;
      }
    } else {
      lny = hitSign;
    }

    // Do not snag a surface we are already moving away from
    if (dlx * lnx + dly * lny + dlz * lnz >= 0) {
      out.hit = false;
      return false;
    }
  }

  // Transform local normal back to world space
  out.hit = true;
  out.toi = clampVal(finalToi, 0, 1);
  out.nx = lnx * obb.rx + lnz * obb.fx;
  out.ny = lny;
  out.nz = lnx * obb.rz + lnz * obb.fz;
  out.penetration = penetration;
  return true;
}

function testObbHorizontalFace(
  px: number,
  footY: number,
  pz: number,
  height: number,
  pieceIndex: number,
  obb: WorldOBB,
  maxDist: number,
  out: FaceProbeScratch,
): void {
  const bottomY = obb.cy - obb.hy;
  const topY = obb.cy + obb.hy;
  if (footY + height < bottomY - 0.1 || footY > topY + 0.5) return;

  const relX = px - obb.cx;
  const relZ = pz - obb.cz;
  const lx = relX * obb.rx + relZ * obb.rz;
  const lz = relX * obb.fx + relZ * obb.fz;

  // Distance outside each horizontal face
  const dxPos = lx - obb.hx;
  const dxNeg = -obb.hx - lx;
  const dzPos = lz - obb.hz;
  const dzNeg = -obb.hz - lz;

  const insideX = lx >= -obb.hx && lx <= obb.hx;
  const insideZ = lz >= -obb.hz && lz <= obb.hz;
  if (!obb.profile && insideX && insideZ) return;

  let dist = Infinity;
  let lnx = 0;
  let lnz = 0;
  let flx = lx;
  let flz = lz;

  if (obb.profile) {
    dist = columnDistance(obb.profile, lx, lz, _columnNormal);
    if (dist <= 0) return;
    lnx = _columnNormal.nx;
    lnz = _columnNormal.nz;
    flx -= lnx * dist;
    flz -= lnz * dist;
  } else if (insideZ) {
    if (dxPos >= 0 && dxPos < dist) {
      dist = dxPos;
      lnx = 1;
      lnz = 0;
      flx = obb.hx;
    }
    if (dxNeg >= 0 && dxNeg < dist) {
      dist = dxNeg;
      lnx = -1;
      lnz = 0;
      flx = -obb.hx;
    }
  } else if (insideX) {
    if (dzPos >= 0 && dzPos < dist) {
      dist = dzPos;
      lnx = 0;
      lnz = 1;
      flz = obb.hz;
    }
    if (dzNeg >= 0 && dzNeg < dist) {
      dist = dzNeg;
      lnx = 0;
      lnz = -1;
      flz = -obb.hz;
    }
  } else {
    // Corner zone: measure to closest edge midpoint/corner, keep dominant face normal
    const cx = clampVal(lx, -obb.hx, obb.hx);
    const cz = clampVal(lz, -obb.hz, obb.hz);
    const cdx = lx - cx;
    const cdz = lz - cz;
    dist = Math.hypot(cdx, cdz);
    if (Math.abs(cdx) >= Math.abs(cdz)) {
      lnx = cdx >= 0 ? 1 : -1;
      lnz = 0;
    } else {
      lnx = 0;
      lnz = cdz >= 0 ? 1 : -1;
    }
    flx = cx;
    flz = cz;
  }

  if (dist > maxDist || dist >= out.dist) return;

  out.found = true;
  out.dist = dist;
  out.nx = lnx * obb.rx + lnz * obb.fx;
  out.nz = lnx * obb.rz + lnz * obb.fz;
  out.faceX = obb.cx + flx * obb.rx + flz * obb.fx;
  out.faceZ = obb.cz + flx * obb.rz + flz * obb.fz;
  out.deckY = topY;
  out.bottomY = bottomY;
  out.pieceIndex = pieceIndex;
  out.obb = obb;
}

function findNearestFace(
  px: number,
  footY: number,
  pz: number,
  height: number,
  pieces: readonly ResolvedParkourPiece[],
  maxDist: number,
  filter: 'vault' | 'wall' | 'ledge',
  out: FaceProbeScratch,
): boolean {
  out.found = false;
  out.dist = Infinity;
  out.pieceIndex = -1;
  out.obb = null;

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (filter === 'vault' && !p.isVaultable) continue;
    if (filter === 'wall' && !p.isWallRunnable && !p.isClimbable) continue;
    if (filter === 'ledge' && !p.isLedgeGrabable) continue;

    if (p.extraObbs.length > 0) {
      for (let j = 0; j < p.extraObbs.length; j++) {
        testObbHorizontalFace(px, footY, pz, height, i, p.extraObbs[j], maxDist, out);
      }
    } else {
      testObbHorizontalFace(px, footY, pz, height, i, p.obb, maxDist, out);
    }
  }
  return out.found;
}

function isFootInsideHorizontalOBB(x: number, z: number, obb: WorldOBB, pad: number): boolean {
  const rx = x - obb.cx;
  const rz = z - obb.cz;
  const lx = rx * obb.rx + rz * obb.rz;
  const lz = rx * obb.fx + rz * obb.fz;
  return onFootprint(obb, lx, lz, pad);
}

function isSameBlockedWall(
  state: ParkourState,
  piece: ResolvedParkourPiece,
  nx: number,
  nz: number,
): boolean {
  if (state.wallCooldownTimer <= 0) return false;
  if (state.wallCooldownPieceId !== piece.id) return false;
  // Allow kicking back and forth between opposing walls of a chimney_pair!
  const dotN = state.wallCooldownNormalX * nx + state.wallCooldownNormalZ * nz;
  return dotN > 0.5;
}

function resetOutput(out: ParkourStepOutput): void {
  out.activeVerb = 'none';
  out.quickTurnDeltaRad = 0;
  out.jumpedThisTick = false;
  out.sideHitThisTick = false;
  out.timedPushThisTick = false;
  out.reboundThisTick = false;
  out.vaultTriggeredThisTick = false;
  out.wallRunStartedThisTick = false;
  out.wallClimbStartedThisTick = false;
  out.wallKickTriggeredThisTick = false;
  out.ledgeGrabbedThisTick = false;
  out.ledgeDroppedThisTick = false;
  out.rollTriggeredThisTick = false;
  out.stumbleTriggeredThisTick = false;
  out.springboardTriggeredThisTick = false;
  out.thermalVaultTriggeredThisTick = false;
  out.vineAttachedThisTick = false;
  out.flowSpamRejectedThisTick = false;
  out.obliqueLedgeRejectedThisTick = false;
  out.contactLockL = 0;
  out.contactLockR = 0;
  out.activeVinePieceId = '';
  out.activeVineTheta = 0;
  out.activeVineDirX = 0;
  out.activeVineDirZ = 0;
  out.wallNormalX = 0;
  out.wallNormalZ = 0;
  out.wallDirX = 0;
  out.wallDirZ = 0;
  out.wallFaceX = 0;
  out.wallFaceZ = 0;
}

function finalizeOutput(
  state: ParkourState,
  out: ParkourStepOutput,
  waterHeightAt: (x: number, z: number) => number,
  heightAt: (x: number, z: number) => number,
): void {
  const wY = waterHeightAt(state.x, state.z);
  const gY = heightAt(state.x, state.z);
  const safeW = Number.isFinite(wY) && wY > -500 ? wY : -999;
  const safeG = Number.isFinite(gY) ? gY : 0;
  const depth = safeW > safeG ? safeW - safeG : 0;

  out.x = state.x;
  out.y = state.y;
  out.z = state.z;
  out.vx = state.vx;
  out.vy = state.vy;
  out.vz = state.vz;
  out.horizSpeed = Math.hypot(state.vx, state.vz);
  out.yawRad = state.yawRad;
  out.capsuleHeight = state.capsuleHeight;
  out.grounded = state.grounded;
  out.mode = state.mode;
  out.flowLevel = state.flowLevel;
  out.flowChainCount = state.flowChainCount;
  out.wallSideSign = state.wallSideSign;
  out.activePieceId = state.activePieceId;
  out.waterDepth = depth;
  out.inWater = depth > 0.05 && state.y <= safeW + 0.05;

  // Populate world-space hand IK targets & lock weights (zero-GC flat fields)
  if (state.mode === 'vault') {
    const t = clampVal(state.stateTimer / Math.max(0.08, state.vaultDuration), 0, 1);
    const lock = t <= 0.48 ? 1 : clampVal((0.60 - t) / 0.12, 0, 1);
    const isKong = state.lastVerb === 'kong_vault';
    const rx = state.vaultHandRightX;
    const rz = state.vaultHandRightZ;
    // Recover forward vault unit direction from right = (-dirZ, dirX)
    const fwdX = rz;
    const fwdZ = -rx;
    // Sweep hands cleanly across the rail/block top through plant & push-off (t ∈ [0.05, 0.65])
    // Keep a loaded glove flat. The palm pad sits 24 mm below the wrist.
    const pushU = clampVal((t - 0.05) / 0.60, 0, 1);
    const maxPushFwd = state.activePieceKind === 'vault_rail' ? 0.25 : 0.28;
    const pushFwd = pushU * maxPushFwd;
    const pushLift = Math.sin(pushU * Math.PI) * .0015;
    const relU = clampVal((t - 0.42) / 0.18, 0, 1);
    const relLift = relU * relU * (3 - 2 * relU) * 0.12;
    const entryU = clampVal(t / 0.16, 0, 1);
    const entryLift = (1 - entryU) * 0.115;
    const hy = state.vaultHandY + pushLift + relLift + entryLift;
    let hx = state.vaultHandX + fwdX * pushFwd;
    let hz = state.vaultHandZ + fwdZ * pushFwd;
    // Leave enough elbow flexion to follow the deck through push-off.
    const latOffset = isKong ? 0.22 : 0.18;
    const dxH = hx - state.x;
    const dzH = hz - state.z;
    const rawFwd = dxH * fwdX + dzH * fwdZ;
    const rawLat = dxH * rx + dzH * rz;
    const wristY = hy - state.y;
    // A high rail lifts the leading shoulder. For a low rail the folded
    // torso brings it down again, following the supporting hand.
    const shoulderY = isKong ? .93 : clampVal(wristY, .93, 1.19);
    const clavDy = wristY - shoulderY;
    const maxReach3D = 0.475;
    const latDelta = latOffset - 0.097;
    const remSq = maxReach3D * maxReach3D - clavDy * clavDy - latDelta * latDelta;
    const maxShFwd = remSq > 0 ? Math.sqrt(remSq) : 0;
    // Lead with the planting shoulder as the runner leans over a rail.
    // The 4.5 cm protraction fades before push-off. Both shoulders remain
    // square for the wider, two-handed vault.
    const reach = clampVal((0.36 - t) / 0.15, 0, 1);
    const clavFwd = 0.06 + (isKong ? 0 : 0.045 * reach * reach * (3 - 2 * reach));
    const lead = isKong ? 0 : .40 * clampVal((.83 - wristY) / .25, 0, 1);
    let clampedFwd = clampVal(rawFwd, clavFwd - maxShFwd, clavFwd + Math.max(maxShFwd, lead));
    if (isKong) {
      // As both shoulders fold over the deck the upright reach sphere
      // collapses. Keep the palms traveling towards the top, not the ribs.
      const fold = clampVal(t / .14, 0, 1);
      const forwardLimit = .55 - .33 * clampVal((t - .18) / .32, 0, 1);
      clampedFwd += (clampVal(rawFwd, .12, forwardLimit) - clampedFwd) * fold * fold * (3 - 2 * fold);
    }
    hx = state.x + fwdX * clampedFwd + rx * rawLat;
    hz = state.z + fwdZ * clampedFwd + rz * rawLat;
    if (isKong) {
      out.handTargetLX = hx - rx * latOffset;
      out.handTargetLY = hy;
      out.handTargetLZ = hz - rz * latOffset;
      out.handTargetRX = hx + rx * latOffset;
      out.handTargetRY = hy;
      out.handTargetRZ = hz + rz * latOffset;
      out.contactLockL = lock;
      out.contactLockR = lock;
    } else {
      out.handTargetLX = hx - rx * latOffset;
      out.handTargetLY = hy;
      out.handTargetLZ = hz - rz * latOffset;
      out.handTargetRX = hx + rx * latOffset;
      out.handTargetRY = hy;
      out.handTargetRZ = hz + rz * latOffset;
      out.contactLockL = lock;
      out.contactLockR = 0;
    }
  } else if (state.mode === 'ledge_hang' || state.mode === 'ledge_mantle') {
    // The normal points back at the climber. Right is perpendicular
    // to the inward reach. Plant both wrists just inside the upper lip.
    const lipOffset = CAPSULE_RADIUS + .35 - .045;
    const lipX = state.ledgeTargetX + state.wallNormalX * lipOffset;
    const lipY = state.ledgeTargetY - .02 + .029;
    const lipZ = state.ledgeTargetZ + state.wallNormalZ * lipOffset;
    const rx = state.wallNormalZ;
    const rz = -state.wallNormalX;
    let lock = 1;
    if (state.mode === 'ledge_mantle') {
      const t = clampVal(state.stateTimer / Math.max(0.08, state.ledgeDuration), 0, 1);
      // Let go when the knee takes the load, before the lip passes
      // behind the shoulders. A locked wrist cannot follow an upright exit.
      lock = smoothstepDescending(.68, .43, t);
    }
    out.handTargetLX = lipX - rx * 0.24;
    out.handTargetLY = lipY;
    out.handTargetLZ = lipZ - rz * 0.24;
    out.handTargetRX = lipX + rx * 0.24;
    out.handTargetRY = lipY;
    out.handTargetRZ = lipZ + rz * 0.24;
    out.contactLockL = lock;
    out.contactLockR = lock;
  } else if (state.mode === 'wall_run' && state.wallSideSign !== 0) {
    const nx = state.wallNormalX;
    const nz = state.wallNormalZ;
    out.wallNormalX = nx;
    out.wallNormalZ = nz;
    out.wallDirX = state.wallDirX;
    out.wallDirZ = state.wallDirZ;
    out.wallFaceX = state.wallFaceX;
    out.wallFaceZ = state.wallFaceZ;
    // Project capsule onto wall plane through wallFaceX/Z, lead 0.62m along run dir at y + 1.44m
    // so gloved hand/forearm tracks cleanly in 1P peripheral FOV, 2.7cm off wall face (palm pad kisses ~0.55cm).
    const distFromFace = (state.x - state.wallFaceX) * nx + (state.z - state.wallFaceZ) * nz;
    const wallHandX = state.x - nx * distFromFace + state.wallDirX * 0.62 + nx * 0.027;
    const wallHandY = state.y + 1.44;
    const wallHandZ = state.z - nz * distFromFace + state.wallDirZ * 0.62 + nz * 0.027;
    if (state.wallSideSign < 0) {
      out.handTargetLX = wallHandX;
      out.handTargetLY = wallHandY;
      out.handTargetLZ = wallHandZ;
      out.handTargetRX = state.x;
      out.handTargetRY = state.y + 1.1;
      out.handTargetRZ = state.z;
      out.contactLockL = 1;
      out.contactLockR = 0;
    } else {
      out.handTargetLX = state.x;
      out.handTargetLY = state.y + 1.1;
      out.handTargetLZ = state.z;
      out.handTargetRX = wallHandX;
      out.handTargetRY = wallHandY;
      out.handTargetRZ = wallHandZ;
      out.contactLockL = 0;
      out.contactLockR = 1;
    }
  } else if (state.mode === 'wall_climb') {
    const wallX = state.x - state.wallNormalX * (CAPSULE_RADIUS + 0.02);
    const wallZ = state.z - state.wallNormalZ * (CAPSULE_RADIUS + 0.02);
    const rx = -state.wallNormalZ;
    const rz = state.wallNormalX;
    const osc = Math.sin(state.stateTimer * 14) * 0.14;
    out.handTargetLX = wallX - rx * 0.22;
    out.handTargetLY = state.y + 1.48 + osc;
    out.handTargetLZ = wallZ - rz * 0.22;
    out.handTargetRX = wallX + rx * 0.22;
    out.handTargetRY = state.y + 1.48 - osc;
    out.handTargetRZ = wallZ + rz * 0.22;
    out.contactLockL = 1;
    out.contactLockR = 1;
  } else if (state.mode === 'vine_swing') {
    out.activeVinePieceId = state.activePieceId;
    out.activeVineTheta = state.vineTheta;
    out.activeVineDirX = state.vineDirX;
    out.activeVineDirZ = state.vineDirZ;
    // Place wrist targets smoothly along the live braided rope with pullT=1 widening stack
    // clearance so left-hand vertices clear right forearm centerline by >=0.050m (0.0510m measured)
    // across θ ∈ [-0.90, +0.85] while keeping palm/finger wrap seated on the r<=0.024m rope and >=3.4cm tail below left wrist.
    const L = Math.max(1.5, state.vineLength);
    const sinT = Math.sin(state.vineTheta);
    const cosT = Math.cos(state.vineTheta);
    const ropeEndX = state.vineAnchorX + state.vineDirX * (L * sinT);
    const ropeEndY = state.vineAnchorY - L * cosT;
    const ropeEndZ = state.vineAnchorZ + state.vineDirZ * (L * sinT);
    const sinY = Math.sin(state.yawRad);
    const cosY = Math.cos(state.yawRad);
    const rightX = cosY;
    const rightZ = -sinY;
    const dx = state.vineAnchorX - ropeEndX;
    const dy = state.vineAnchorY - ropeEndY;
    const dz = state.vineAnchorZ - ropeEndZ;
    const dLen = Math.hypot(dx, dy, dz);
    const invD = dLen > 1e-4 ? 1 / dLen : 0;
    const ux = invD > 0 ? dx * invD : 0;
    const uy = invD > 0 ? dy * invD : 1;
    const uz = invD > 0 ? dz * invD : 0;
    // The palms stay on the near side of the braid even when the
    // pendulum sweeps across the runner rather than straight ahead.
    const lean = sinT * (state.vineDirX * state.vineForwardX + state.vineDirZ * state.vineForwardZ);
    const pullRaw = Math.max(0, Math.min(1, -lean / 0.25));
    const pullT = pullRaw * pullRaw * (3 - 2 * pullRaw);
    const gripBackStack = 0.075 + (0.146 - 0.075) * pullT;
    const gripFwdStack = 0.058 + (0.048 - 0.058) * pullT;
    const cArc = Math.cos(pullT * Math.PI * 0.5);
    const sArc = Math.sin(pullT * Math.PI * 0.5);
    const frontBias = 0.018 + (0.065 - 0.018) * cArc;
    const gripLateral = 0.003 + (0.024 - 0.003) * sArc;
    const inverseReach = 1 / Math.sqrt(Math.max(.001, 1 - lean * lean));
    const nPerpX = (lean * sinT * state.vineDirX - state.vineForwardX) * inverseReach;
    const nPerpY = -lean * cosT * inverseReach;
    const nPerpZ = (lean * sinT * state.vineDirZ - state.vineForwardZ) * inverseReach;
    out.handTargetLX = ropeEndX - ux * gripBackStack + nPerpX * frontBias - rightX * gripLateral;
    out.handTargetLY = Math.min(ropeEndY - uy * gripBackStack + nPerpY * frontBias, state.vineAnchorY - 0.08);
    out.handTargetLZ = ropeEndZ - uz * gripBackStack + nPerpZ * frontBias - rightZ * gripLateral;
    out.handTargetRX = ropeEndX + ux * gripFwdStack + nPerpX * frontBias + rightX * gripLateral;
    out.handTargetRY = Math.min(ropeEndY + uy * gripFwdStack + nPerpY * frontBias, state.vineAnchorY - 0.01);
    out.handTargetRZ = ropeEndZ + uz * gripFwdStack + nPerpZ * frontBias + rightZ * gripLateral;
    out.contactLockL = 1;
    out.contactLockR = 1;
  } else {
    out.handTargetLX = state.x;
    out.handTargetLY = state.y + 1.1;
    out.handTargetLZ = state.z;
    out.handTargetRX = state.x;
    out.handTargetRY = state.y + 1.1;
    out.handTargetRZ = state.z;
    out.contactLockL = 0;
    out.contactLockR = 0;
  }
}

function applyApproachPreReach(
  state: ParkourState,
  out: ParkourStepOutput,
  pieces: readonly ResolvedParkourPiece[],
  upHeld: boolean,
): void {
  if (state.mode !== 'ground' && state.mode !== 'air') return;

  const sinY = Math.sin(state.yawRad);
  const cosY = Math.cos(state.yawRad);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;
  const hSpeed = Math.hypot(state.vx, state.vz);
  const dirX = hSpeed >= 2.0 ? state.vx / hSpeed : fwdX;
  const dirZ = hSpeed >= 2.0 ? state.vz / hSpeed : fwdZ;

  // 1) Ready the hands for a jump or for a fast, direct approach. A late
  // Space can arrive after the lead fist is already at the face of a block.
  _faceScratch.found = false;
  _faceScratch.dist = Infinity;
  _faceScratch.pieceIndex = -1;
  _faceScratch.obb = null;
  const railPreDist = upHeld ? 1.9 : hSpeed >= 4.5 ? 1.9 : 0;
  if (railPreDist > 0) {
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind !== 'vault_rail' && p.kind !== 'vault_block') continue;
      const relTop = p.deckY - state.y;
      if (relTop < 0.35 || relTop > 1.78) continue;
      testObbHorizontalFace(state.x, state.y, state.z, state.capsuleHeight, i, p.obb, railPreDist, _faceScratch);
    }
  }
  if (_faceScratch.found) {
    const p = pieces[_faceScratch.pieceIndex];
    const approachDot = -(dirX * _faceScratch.nx + dirZ * _faceScratch.nz);
    const minApproachDot = upHeld ? 0.35 : 0.72;
    if (approachDot > minApproachDot) {
      const rampEnd = p.kind === 'vault_rail' ? 1.1 : 0.7;
      const w = smoothstepDescending(railPreDist, rampEnd, _faceScratch.dist) * 0.85;
      if (w > 0) {
        const rx = -dirZ;
        const rz = dirX;
        const isBlock = p.kind === 'vault_block';
        const latOffset = isBlock ? 0.22 : 0.18;
        const hy = p.kind === 'vault_rail' || !upHeld ? p.deckY + 0.135 : p.deckY + 0.026;
        const nearInset = p.kind === 'vault_rail' ? Math.min(0.08, p.depth * 0.22) : Math.min(0.22, p.depth * 0.45);
        const rawHx = _faceScratch.faceX + dirX * nearInset;
        const rawHz = _faceScratch.faceZ + dirZ * nearInset;
        const dxH = rawHx - state.x;
        const dzH = rawHz - state.z;
        const rawFwd = dxH * dirX + dzH * dirZ;
        const rawLat = dxH * rx + dzH * rz;
        const wristY = hy - state.y;
        const clavDy = wristY - (isBlock ? .93 : clampVal(wristY, .93, 1.19));
        const maxReach3D = 0.475;
        const latDelta = latOffset - 0.097;
        const remSq = maxReach3D * maxReach3D - clavDy * clavDy - latDelta * latDelta;
        const maxShFwd = remSq > 0 ? Math.sqrt(remSq) : 0;
        const clavFwd = 0.06;
        const clampedFwd = clampVal(rawFwd, clavFwd - maxShFwd, clavFwd + maxShFwd);
        const hx = state.x + dirX * clampedFwd + rx * rawLat;
        const hz = state.z + dirZ * clampedFwd + rz * rawLat;
        out.handTargetLX = hx - rx * latOffset;
        out.handTargetLY = hy;
        out.handTargetLZ = hz - rz * latOffset;
        out.contactLockL = w;
        if (isBlock) {
          out.handTargetRX = hx + rx * latOffset;
          out.handTargetRY = hy;
          out.handTargetRZ = hz + rz * latOffset;
          out.contactLockR = w;
        }
        return;
      }
    }
  }
  if (!upHeld) return;

  // 2) Vine anchor overhead pre-reach (airborne with upHeld within 3.6m of hanging rope / latch shell)
  if (!state.grounded && state.mode === 'air' && state.vineCooldownTimer <= 0) {
    let bestDist = Infinity;
    let bestAx = 0;
    let bestAy = 0;
    let bestAz = 0;
    let bestSegY = 0;
    const handY = state.y + CAPSULE_STANDING_HEIGHT * 0.72;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind !== 'vine_anchor') continue;
      const ax = p.x;
      const ay = p.obb.cy - p.obb.hy + 0.04;
      const az = p.z;
      const L = Math.max(2.0, p.ropeLength);
      const segY = clampVal(handY, ay - L, ay - 0.08);
      const dRope = Math.hypot(state.x - ax, handY - segY, state.z - az);
      const dAnchor = Math.hypot(state.x - ax, handY - ay, state.z - az);
      const dHoriz = Math.hypot(ax - state.x, az - state.z);
      const aheadDot = dHoriz > 0.25 ? ((ax - state.x) * dirX + (az - state.z) * dirZ) / dHoriz : 1;
      // Ignore the line we just released. Reaching for a receding grip
      // as the next one comes into range briefly pulls both arms back.
      const closing = state.vx * (ax - state.x) + state.vz * (az - state.z);
      if (dHoriz > .05 && closing < -.5 * dHoriz) continue;
      const effDist =
        dRope <= 3.6
          ? dRope
          : handY < ay - 0.3 && dAnchor <= L + 3.6 && aheadDot > 0.2
            ? dAnchor - L
            : Infinity;
      if (effDist < bestDist) {
        bestDist = effDist;
        bestAx = ax;
        bestAy = ay;
        bestAz = az;
        bestSegY = clampVal(state.y + 1.62, ay - L, ay - 0.08);
      }
    }
    if (bestDist <= 3.6) {
      const w = smoothstepDescending(3.6, 1.4, bestDist) * 0.92;
      if (w > 0) {
        // Aim pre-reach directly toward the forward-overhead vine grip coordinates so arms
        // pre-align before latch, blending slightly toward the rope direction within 1.8m.
        let cx = state.x + fwdX * 0.37;
        const cy = Math.min(bestAy - 0.08, Math.max(state.y + 1.56, Math.min(state.y + 1.62, bestSegY)));
        let cz = state.z + fwdZ * 0.37;
        if (bestDist < 1.8) {
          const baseY = state.y + 1.38;
          const tx = bestAx - state.x;
          const ty = Math.max(state.y + 1.56, bestSegY) - baseY;
          const tz = bestAz - state.z;
          const tLen = Math.hypot(tx, ty, tz);
          if (tLen > 1e-4) {
            const ropeBlend = smoothstepDescending(1.8, 0.4, bestDist) * 0.25;
            const reach = Math.min(0.42, Math.max(0.32, tLen));
            const rcx = state.x + (tx / tLen) * reach;
            const rcz = state.z + (tz / tLen) * reach;
            cx += (rcx - cx) * ropeBlend;
            cz += (rcz - cz) * ropeBlend;
            void ty;
          }
        }
        out.handTargetLX = cx - rightX * 0.068;
        out.handTargetLY = cy - 0.055;
        out.handTargetLZ = cz - rightZ * 0.068;
        out.handTargetRX = cx + rightX * 0.068;
        out.handTargetRY = cy + 0.055;
        out.handTargetRZ = cz + rightZ * 0.068;
        out.contactLockL = w;
        out.contactLockR = w;
      }
    }
  }
}

function resolveLandingImpact(
  state: ParkourState,
  out: ParkourStepOutput,
  preImpactVy: number,
  preImpactHorizSpeed: number,
  landedPiece: ResolvedParkourPiece | null,
  downPressed: boolean,
): void {
  state.lastLandingVy = preImpactVy;
  if (preImpactVy <= ROLL_TRIGGER_VY) {
    if (landedPiece && landedPiece.kind === 'snow_cushion') {
      // Soft powder absorbs high drops with zero stumble
      const retained = preImpactHorizSpeed * 0.82;
      const len = Math.hypot(state.vx, state.vz);
      if (len > 1e-4) {
        state.vx = (state.vx / len) * retained;
        state.vz = (state.vz / len) * retained;
      }
      state.mode = 'ground';
      state.stateTimer = 0;
      state.rollGraceTimer = 0;
      state.rollBufferTimer = 0;
      awardFlow(state, out, 'snow_cushion', 0.22);
      out.activeVerb = 'snow_cushion';
      return;
    }

    if (state.rollBufferTimer > 0 || downPressed) {
      const retained = preImpactHorizSpeed * ROLL_SPEED_RETENTION;
      const len = Math.hypot(state.vx, state.vz);
      const fwdX = len > 1e-4 ? state.vx / len : -Math.sin(state.yawRad);
      const fwdZ = len > 1e-4 ? state.vz / len : -Math.cos(state.yawRad);
      state.vx = fwdX * retained;
      state.vz = fwdZ * retained;
      state.mode = 'skill_roll';
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_SLIDE_HEIGHT;
      state.rollBufferTimer = 0;
      state.rollGraceTimer = 0;
      state.lastRollRetainedRatio = preImpactHorizSpeed > 1e-4 ? retained / preImpactHorizSpeed : ROLL_SPEED_RETENTION;
      awardFlow(state, out, 'timed_skill_roll', 0.30);
      out.rollTriggeredThisTick = true;
      out.activeVerb = 'timed_skill_roll';
      return;
    }

    // Open +0.12s post-impact roll grace window before stumble locks in
    state.pendingImpactHorizSpeed = preImpactHorizSpeed;
    state.rollGraceTimer = ROLL_POST_WINDOW_SEC;
  }
}

/**
 * Step the Mirror's Edge 9-verb parkour simulation by `dt` (default 120 Hz fixed step).
 * Pure-TS, zero-Three.js, zero-DOM, zero heap allocations.
 */
export function stepParkour(
  state: ParkourState,
  out: ParkourStepOutput,
  input: ParkourInput,
  pieces: readonly ResolvedParkourPiece[],
  heightAt: (x: number, z: number) => number,
  waterHeightAt: (x: number, z: number) => number = () => -999,
  gravity: number = STANDARD_GRAVITY,
  dt: number = PARKOUR_FIXED_DT,
): void {
  const safeDt = dt > 0 && Number.isFinite(dt) ? Math.min(dt, 0.05) : PARKOUR_FIXED_DT;
  const g = gravity > 0.5 && Number.isFinite(gravity) ? gravity : STANDARD_GRAVITY;

  resetOutput(out);

  // Save previous frame anchors for render alpha interpolation & pre-tick velocity for oblique checks
  state.prevX = state.x;
  state.prevY = state.y;
  state.prevZ = state.z;
  state.prevYawRad = state.yawRad;
  state.yawRad = input.yawRad;
  state.pendingQuickTurnDeltaRad = 0;
  const preTickVx = state.vx;
  const preTickVz = state.vz;

  // Cooldowns & input buffers
  if (state.wallCooldownTimer > 0) state.wallCooldownTimer = Math.max(0, state.wallCooldownTimer - safeDt);
  if (state.ledgeCooldownTimer > 0) state.ledgeCooldownTimer = Math.max(0, state.ledgeCooldownTimer - safeDt);
  if (state.vineCooldownTimer > 0) state.vineCooldownTimer = Math.max(0, state.vineCooldownTimer - safeDt);
  if (state.upBufferTimer > 0) state.upBufferTimer = Math.max(0, state.upBufferTimer - safeDt);
  if (state.vaultPlantTimer > 0) state.vaultPlantTimer = Math.max(0, state.vaultPlantTimer - safeDt);
  if (state.rollBufferTimer > 0) state.rollBufferTimer = Math.max(0, state.rollBufferTimer - safeDt);

  if (input.upPressed) {
    state.upBufferTimer = UP_BUFFER_SEC;
  }
  if (input.downPressed && !state.grounded) {
    state.rollBufferTimer = ROLL_PRE_WINDOW_SEC;
  }

  // Compute horizontal input wish vector in world space (yaw=0 -> -Z forward)
  const sinY = Math.sin(state.yawRad);
  const cosY = Math.cos(state.yawRad);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;

  const mf = clampVal(input.moveForward, -1, 1);
  const mr = clampVal(input.moveRight, -1, 1);
  let wishX = fwdX * mf + rightX * mr;
  let wishZ = fwdZ * mf + rightZ * mr;
  const wishMag = Math.hypot(wishX, wishZ);
  if (wishMag > 1e-5) {
    const inv = wishMag > 1 ? 1 / wishMag : 1;
    wishX *= inv;
    wishZ *= inv;
  }
  const hasWish = wishMag > 0.08;
  const sprintIntent = input.sprintHeld !== false && mf > 0.15;

  // ------------------------------------------------------------------
  // Check active SPECIAL MODES first: vault, ledge_mantle, ledge_hang,
  // vine_swing, wall_run, wall_climb, skill_roll, stumble
  // ------------------------------------------------------------------

  // 1) Active vault arc interpolation (zero clipping over blocks/rails or behind-rail walls)
  if (state.mode === 'vault') {
    state.stateTimer += safeDt;
    const t = clampVal(state.stateTimer / Math.max(0.08, state.vaultDuration), 0, 1);
    const glide = state.lastVerb === 'kong_vault' || state.vaultLowCatch ? t : Math.pow(t, 1.52);
    // On a late plant, lift first and drive through the second half of the
    // vault. Monotone through both endpoints, same duration and exit impulse.
    const liftFirst = t * t * t * (3 - 2 * t);
    const uHoriz = glide + state.vaultPlantWeight * (liftFirst - glide);
    const arcLift = Math.sin(t * Math.PI) * 0.18;
    const nextX = state.vaultStartX + (state.vaultTargetX - state.vaultStartX) * uHoriz;
    const nextZ = state.vaultStartZ + (state.vaultTargetZ - state.vaultStartZ) * uHoriz;
    const rawNextTerrainY = heightAt(nextX, nextZ);
    const nextTerrainY = Number.isFinite(rawNextTerrainY) ? rawNextTerrainY : 0;
    const rawNextY = state.vaultStartY + (state.vaultTargetY - state.vaultStartY) * t + arcLift;
    let nextY = Math.max(rawNextY, nextTerrainY + 0.05);
    const dx = nextX - state.x;
    let dy = nextY - state.y;
    const dz = nextZ - state.z;

    // Swept-capsule obstruction check against all solid pieces other than the vaulted rail/block itself
    let obstructed = false;
    let hitToi = 1.0001;
    let hitNx = 0;
    let hitNy = 0;
    let hitNz = 0;
    let hitPen = 0;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (piece.id === state.activePieceId || piece.kind === 'vine_anchor' || piece.kind === 'thermal_vent') continue;
      if (piece.kind === 'snow_cushion') {
        nextY = Math.max(nextY, snowSurfaceAt(piece.obb, nextX, nextZ) + 0.05);
        dy = nextY - state.y;
        continue;
      }
      if (piece.extraObbs.length > 0) {
        for (let j = 0; j < piece.extraObbs.length; j++) {
          if (
            sweepCapsuleVsOBB(
              state.x,
              state.y,
              state.z,
              dx,
              dy,
              dz,
              CAPSULE_RADIUS,
              CAPSULE_COIL_HEIGHT,
              piece.extraObbs[j],
              _hitScratch,
            ) &&
            _hitScratch.ny <= 0.65 &&
            _hitScratch.toi < hitToi
          ) {
            obstructed = true;
            hitToi = _hitScratch.toi;
            hitNx = _hitScratch.nx;
            hitNy = _hitScratch.ny;
            hitNz = _hitScratch.nz;
            hitPen = _hitScratch.penetration;
          }
        }
      } else if (
        sweepCapsuleVsOBB(
          state.x,
          state.y,
          state.z,
          dx,
          dy,
          dz,
          CAPSULE_RADIUS,
          CAPSULE_COIL_HEIGHT,
          piece.obb,
          _hitScratch,
        ) &&
        _hitScratch.ny <= 0.65 &&
        _hitScratch.toi < hitToi
      ) {
        obstructed = true;
        hitToi = _hitScratch.toi;
        hitNx = _hitScratch.nx;
        hitNy = _hitScratch.ny;
        hitNz = _hitScratch.nz;
        hitPen = _hitScratch.penetration;
      }
    }

    if (obstructed) {
      if (hitPen > 0) {
        state.x += hitNx * (hitPen + 1e-4);
        state.y += hitNy * (hitPen + 1e-4);
        state.z += hitNz * (hitPen + 1e-4);
      } else {
        const moveFrac = Math.max(0, hitToi - 1e-4);
        state.x += dx * moveFrac;
        state.y += dy * moveFrac;
        state.z += dz * moveFrac;
      }
      const vn = state.vaultExitVx * hitNx + state.vaultExitVz * hitNz;
      state.vx = vn < 0 ? state.vaultExitVx - vn * hitNx : state.vaultExitVx;
      state.vz = vn < 0 ? state.vaultExitVz - vn * hitNz : state.vaultExitVz;
      state.vy = 0;
      state.mode = 'air';
      state.grounded = false;
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_STANDING_HEIGHT;
      state.lastVerb = 'none';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    state.x = nextX;
    state.y = nextY;
    state.z = nextZ;
    state.vx = state.vaultExitVx;
    state.vz = state.vaultExitVz;
    state.vy = 0;
    state.capsuleHeight = CAPSULE_COIL_HEIGHT;
    if (t >= 1) {
      state.mode = 'air';
      state.grounded = false;
      // Tap to stay low for the next obstacle. Hold through a two-hand
      // plant to push off the far edge, with a small steering impulse.
      // Once the hands leave, the trajectory is entirely ballistic.
      const kong = state.lastVerb === 'kong_vault';
      const push = kong && sprintIntent && input.upHeld && !input.downHeld;
      state.vy = push ? computeJumpSpeed(g) * .68 : .8;
      if (push) {
        steerMomentum(state, wishX, wishZ, Math.hypot(state.vx, state.vz), 2.35);
        state.coyoteTimer = state.upBufferTimer = 0;
        out.jumpedThisTick = true;
      } else if (kong) {
        state.coyoteTimer = COYOTE_SEC;
      }
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_STANDING_HEIGHT;
      state.sprintRampTimer = Math.max(state.sprintRampTimer, SPRINT_RAMP_SEC * 0.75);
      state.lastVerb = 'none';
    } else {
      out.activeVerb = state.lastVerb === 'kong_vault' ? 'kong_vault' : 'speed_vault';
    }
    state.lastUpHeld = input.upHeld;
    finalizeOutput(state, out, waterHeightAt, heightAt);
    return;
  }

  // 2) Active ledge hang (instant drop/kick cancel <= 0.10s!)
  if (state.mode === 'ledge_hang') {
    state.stateTimer += safeDt;
    state.vx = 0;
    state.vy = 0;
    state.vz = 0;
    state.grounded = false;

    if (input.downPressed) {
      // Instant ledge drop cancel (fires same tick, <= 0.01s!)
      state.mode = 'air';
      state.stateTimer = 0;
      state.ledgeCooldownTimer = 0.25;
      state.vy = -1.5;
      state.x += state.wallNormalX * 0.28;
      state.z += state.wallNormalZ * 0.28;
      state.lastVerb = 'none';
      out.ledgeDroppedThisTick = true;
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    if (input.quickTurnPressed) {
      // Instant 180° wall-kick off the ledge
      const kickDirX = state.wallNormalX;
      const kickDirZ = state.wallNormalZ;
      state.yawRad = normalizeAngleRad(state.yawRad + Math.PI);
      state.pendingQuickTurnDeltaRad = Math.PI;
      out.quickTurnDeltaRad = Math.PI;
      state.vx = kickDirX * 7.8;
      state.vz = kickDirZ * 7.8;
      state.vy = computeJumpSpeed(g) * 1.05;
      state.mode = 'air';
      state.stateTimer = 0;
      state.ledgeCooldownTimer = 0.22;
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      awardFlow(state, out, 'wall_kick_180', 0.26);
      out.wallKickTriggeredThisTick = true;
      out.ledgeDroppedThisTick = true;
      out.activeVerb = 'wall_kick_180';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    if (input.upPressed || (input.upHeld && mf > 0.2 && state.stateTimer >= 0.06)) {
      // Smooth mantle onto deckY
      state.mode = 'ledge_mantle';
      state.stateTimer = 0;
      state.ledgeStartX = state.x;
      state.ledgeStartY = state.y;
      state.ledgeStartZ = state.z;
      state.ledgeDuration = 0.26 - state.flowLevel * 0.08;
      state.upBufferTimer = 0;
      awardFlow(state, out, 'ledge_mantle', 0.24);
      out.activeVerb = 'ledge_mantle';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    out.activeVerb = state.lastVerb === 'cat_leap' ? 'cat_leap' : 'ledge_mantle';
    state.lastUpHeld = input.upHeld;
    finalizeOutput(state, out, waterHeightAt, heightAt);
    return;
  }

  // 3) Active ledge mantle pull-up
  if (state.mode === 'ledge_mantle') {
    state.stateTimer += safeDt;
    const t = clampVal(state.stateTimer / Math.max(0.08, state.ledgeDuration), 0, 1);
    const smoothT = t * t * (3 - 2 * t);
    const verticalT = Math.min(1, t * 1.35);
    const horizT = Math.max(0, (t - 0.25) / 0.75);
    state.x = state.ledgeStartX + (state.ledgeTargetX - state.ledgeStartX) * horizT;
    state.y = state.ledgeStartY + (state.ledgeTargetY - state.ledgeStartY) * (verticalT * verticalT * (3 - 2 * verticalT));
    state.z = state.ledgeStartZ + (state.ledgeTargetZ - state.ledgeStartZ) * horizT;
    state.vx = 0;
    state.vy = 0;
    state.vz = 0;
    if (t >= 1 || smoothT >= 1) {
      state.x = state.ledgeTargetX;
      state.y = state.ledgeTargetY;
      state.z = state.ledgeTargetZ;
      const carry = Math.max(4.5, Math.min(state.ledgeEntrySpeed, SPRINT_BASE_SPEED + state.flowLevel * 3.0));
      state.vx = -state.wallNormalX * carry;
      state.vz = -state.wallNormalZ * carry;
      state.mode = 'ground';
      state.grounded = true;
      state.coyoteTimer = COYOTE_SEC;
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_STANDING_HEIGHT;
      state.lastVerb = 'none';
    } else {
      out.activeVerb = 'ledge_mantle';
    }
    state.lastUpHeld = input.upHeld;
    finalizeOutput(state, out, waterHeightAt, heightAt);
    return;
  }

  // 4) Active vine pendulum swing (exact small-angle period T = 2π√(L/g))
  if (state.mode === 'vine_swing') {
    state.stateTimer += safeDt;
    const tangSpeed = advanceVine(state, safeDt, g, wishX, wishZ);

    const releasePressed =
      input.downPressed ||
      input.quickTurnPressed ||
      (!input.upHeld && state.stateTimer >= (state.lastUpHeld ? 0.08 : 0.12));
    if (releasePressed) {
      state.mode = 'air';
      state.stateTimer = 0;
      state.vineCooldownTimer = 0.25;
      // Modest upward release pop when releasing on forward swing
      if (state.vy < 2.2 && Math.abs(tangSpeed) > 2.5) state.vy = Math.max(state.vy, 3.2);
      if (input.quickTurnPressed) {
        state.yawRad = normalizeAngleRad(state.yawRad + Math.PI);
        out.quickTurnDeltaRad = Math.PI;
      }
      state.airTime = 0;
      state.airDistHoriz = 0;
      state.lastVerb = 'none';
    } else {
      out.activeVerb = 'vine_swing';
    }
    state.lastUpHeld = input.upHeld;
    finalizeOutput(state, out, waterHeightAt, heightAt);
    return;
  }

  // 5) Active horizontal wall-run
  // Space both holds the contact and, on its next press, kicks away.
  // Allow a real key-up between the two even late in a run or climb.
  // C still drops immediately, as does reaching the end of the face.
  state.wallReleaseTimer = !input.upHeld && (state.mode === 'wall_run' || state.mode === 'wall_climb')
    ? state.wallReleaseTimer + safeDt : 0;
  const releasedWall = state.wallReleaseTimer > .125;
  if (state.mode === 'wall_run') {
    state.stateTimer += safeDt;
    state.grounded = false;

    // Immediate drop cancel
    if (input.downPressed) {
      state.mode = 'air';
      state.wallSideSign = 0;
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      state.stateTimer = 0;
      state.lastVerb = 'none';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    // Wall-kick 180 / jump off wall
    if (input.upPressed || input.quickTurnPressed) {
      const kickSpeed = Math.max(7.6, Math.hypot(state.vx, state.vz) * 0.92);
      const kickDirX = input.quickTurnPressed
        ? state.wallNormalX
        : state.wallNormalX * 0.72 + state.wallDirX * 0.69;
      const kickDirZ = input.quickTurnPressed
        ? state.wallNormalZ
        : state.wallNormalZ * 0.72 + state.wallDirZ * 0.69;
      const kdLen = Math.hypot(kickDirX, kickDirZ) || 1;
      state.vx = (kickDirX / kdLen) * kickSpeed;
      state.vz = (kickDirZ / kdLen) * kickSpeed;
      state.vy = Math.max(state.vy, computeJumpSpeed(g) * 1.05);
      state.yawRad = normalizeAngleRad(state.yawRad + (input.quickTurnPressed ? Math.PI : 0));
      if (input.quickTurnPressed) out.quickTurnDeltaRad = Math.PI;
      state.mode = 'air';
      state.wallSideSign = 0;
      state.stateTimer = 0;
      state.upBufferTimer = 0;
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      awardFlow(state, out, 'wall_kick_180', 0.28);
      out.wallKickTriggeredThisTick = true;
      out.activeVerb = 'wall_kick_180';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    // Check if wall is still beside player
    const stillNear = findNearestFace(
      state.x,
      state.y,
      state.z,
      state.capsuleHeight,
      pieces,
      CAPSULE_RADIUS + 0.45,
      'wall',
      _faceScratch,
    );

    // The closest point on an OBB clamps to its corner beyond the last
    // metre of wall. Pulling toward that end face would cancel the forward
    // stride every tick until the run timer expires. Let the runner coast.
    const pastEdge = (state.x - _faceScratch.faceX) * state.wallDirX +
      (state.z - _faceScratch.faceZ) * state.wallDirZ > 0.001;
    if (!stillNear || pastEdge || state.stateTimer >= state.wallRunMaxDuration || (releasedWall && state.stateTimer > 0.22)) {
      state.mode = 'air';
      state.wallSideSign = 0;
      state.stateTimer = 0;
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      state.lastVerb = 'none';
    } else {
      const targetSpeed = (WALL_RUN_BASE_SPEED + state.flowLevel * 2.8) * state.wallRunSpeedMult;
      state.vx = state.wallDirX * targetSpeed;
      state.vz = state.wallDirZ * targetSpeed;
      // Reduced gravity parabolic arc during wall-run
      state.vy -= g * WALL_RUN_GRAVITY_SCALE * safeDt;
      state.x += state.vx * safeDt;
      state.y += state.vy * safeDt;
      state.z += state.vz * safeDt;

      // Keep hugged smoothly against wall face and smoothly align yaw along wallDir
      state.wallFaceX = _faceScratch.faceX;
      state.wallFaceZ = _faceScratch.faceZ;
      state.yawRad = alignWallRunYaw(
        state.prevYawRad,
        state.wallDirX,
        state.wallDirZ,
        state.wallSideSign,
        1 - Math.exp(-14 * safeDt),
      );
      const desiredDist = CAPSULE_RADIUS + 0.03;
      const err = _faceScratch.dist - desiredDist;
      if (Math.abs(err) < 0.35) {
        state.x -= _faceScratch.nx * err;
        state.z -= _faceScratch.nz * err;
      }
      out.activeVerb = 'horiz_wall_run';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }
  }

  // 6) Active vertical wall-climb (<= 3.6 m reach at 1g)
  if (state.mode === 'wall_climb') {
    state.stateTimer += safeDt;
    state.grounded = false;

    if (input.downPressed) {
      state.mode = 'air';
      state.stateTimer = 0;
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      state.lastVerb = 'none';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    // Wall-kick-180 or chimney hop
    if (input.quickTurnPressed || (input.upPressed && state.stateTimer >= 0.08)) {
      const kickSpeed = 8.2;
      state.vx = state.wallNormalX * kickSpeed;
      state.vz = state.wallNormalZ * kickSpeed;
      state.vy = computeJumpSpeed(g) * 1.12;
      state.yawRad = normalizeAngleRad(state.yawRad + Math.PI);
      out.quickTurnDeltaRad = Math.PI;
      state.mode = 'air';
      state.stateTimer = 0;
      state.upBufferTimer = 0;
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      awardFlow(state, out, 'wall_kick_180', 0.28);
      out.wallKickTriggeredThisTick = true;
      out.activeVerb = 'wall_kick_180';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }

    const climbed = state.y - state.climbStartY;
    const remaining = Math.max(0, state.climbMaxReach - climbed);
    const climbAccel = Math.max(0, remaining / state.climbMaxReach);
    state.vy = remaining > 0.02 ? 6.0 * Math.sqrt(climbAccel) : 0;
    state.y += state.vy * safeDt;
    if (state.y > state.climbStartY + state.climbMaxReach) {
      state.y = state.climbStartY + state.climbMaxReach;
      state.vy = 0;
    }
    if (state.y > state.climbPeakY) state.climbPeakY = state.y;

    const nearWall = findNearestFace(
      state.x,
      state.y,
      state.z,
      state.capsuleHeight,
      pieces,
      CAPSULE_RADIUS + 0.45,
      'wall',
      _faceScratch,
    );
    if (nearWall) {
      const topY = _faceScratch.deckY;
      // Seamless crest into ledge mantle when hands clear the lip
      if (state.y + 1.85 >= topY && topY - state.y <= 1.95 && topY > state.y + 0.2) {
        state.mode = 'ledge_mantle';
        state.stateTimer = 0;
        state.ledgeStartX = state.x;
        state.ledgeStartY = state.y;
        state.ledgeStartZ = state.z;
        state.ledgeTargetX = _faceScratch.faceX - _faceScratch.nx * (CAPSULE_RADIUS + 0.35);
        state.ledgeTargetY = topY + 0.02;
        state.ledgeTargetZ = _faceScratch.faceZ - _faceScratch.nz * (CAPSULE_RADIUS + 0.35);
        state.ledgeEntrySpeed = 5.5;
        state.ledgeDuration = 0.22;
        awardFlow(state, out, 'ledge_mantle', 0.24);
        out.activeVerb = 'ledge_mantle';
        state.lastUpHeld = input.upHeld;
        finalizeOutput(state, out, waterHeightAt, heightAt);
        return;
      }
    }

    if (!nearWall || remaining <= 0.02 || (releasedWall && state.stateTimer > 0.14)) {
      state.mode = 'air';
      state.stateTimer = 0;
      state.vy = Math.min(state.vy, 0.2);
      state.wallCooldownTimer = WALL_KICK_REGRAB_COOLDOWN_SEC;
      state.wallCooldownPieceId = state.activePieceId;
      state.wallCooldownNormalX = state.wallNormalX;
      state.wallCooldownNormalZ = state.wallNormalZ;
      state.wallClimbExhaustedPieceId = state.activePieceId;
      state.wallClimbExhaustedNormalX = state.wallNormalX;
      state.wallClimbExhaustedNormalZ = state.wallNormalZ;
      state.lastVerb = 'none';
    } else {
      out.activeVerb = 'vert_wall_climb';
      state.lastUpHeld = input.upHeld;
      finalizeOutput(state, out, waterHeightAt, heightAt);
      return;
    }
  }

  // ------------------------------------------------------------------
  // Ground Quick-Turn (180°) when not in wall/ledge/vine mode
  // ------------------------------------------------------------------
  if (input.quickTurnPressed) {
    state.yawRad = normalizeAngleRad(state.yawRad + Math.PI);
    out.quickTurnDeltaRad = Math.PI;
  }

  // ------------------------------------------------------------------
  // Skill-roll grace window resolution on ground
  // ------------------------------------------------------------------
  if (state.rollGraceTimer > 0) {
    if (input.downPressed) {
      const retained = state.pendingImpactHorizSpeed * ROLL_SPEED_RETENTION;
      const len = Math.hypot(state.vx, state.vz);
      const dx = len > 1e-4 ? state.vx / len : fwdX;
      const dz = len > 1e-4 ? state.vz / len : fwdZ;
      state.vx = dx * retained;
      state.vz = dz * retained;
      state.mode = 'skill_roll';
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_SLIDE_HEIGHT;
      state.rollGraceTimer = 0;
      state.rollBufferTimer = 0;
      state.lastRollRetainedRatio = state.pendingImpactHorizSpeed > 1e-4 ? retained / state.pendingImpactHorizSpeed : ROLL_SPEED_RETENTION;
      awardFlow(state, out, 'timed_skill_roll', 0.30);
      out.rollTriggeredThisTick = true;
      out.activeVerb = 'timed_skill_roll';
    } else {
      state.rollGraceTimer = Math.max(0, state.rollGraceTimer - safeDt);
      if (state.rollGraceTimer <= 0) {
        // Missed roll -> stumble (52% speed drop, inside 45-60%)
        const stumbledSpeed = state.pendingImpactHorizSpeed * STUMBLE_SPEED_MULTIPLIER;
        const len = Math.hypot(state.vx, state.vz);
        const dx = len > 1e-4 ? state.vx / len : fwdX;
        const dz = len > 1e-4 ? state.vz / len : fwdZ;
        state.vx = dx * stumbledSpeed;
        state.vz = dz * stumbledSpeed;
        state.mode = 'stumble';
        state.stateTimer = 0;
        state.flowLevel = 0;
        state.flowChainCount = 0;
        state.prevFlowVerb1 = 'none';
        state.prevFlowVerb2 = 'none';
        state.lastVerb = 'stumble';
        state.lastRollRetainedRatio = state.pendingImpactHorizSpeed > 1e-4 ? stumbledSpeed / state.pendingImpactHorizSpeed : STUMBLE_SPEED_MULTIPLIER;
        out.stumbleTriggeredThisTick = true;
        out.activeVerb = 'stumble';
      }
    }
  }

  // ------------------------------------------------------------------
  // Ground / Slide / Skill-Roll / Stumble / Air velocity updates
  // ------------------------------------------------------------------
  const curHorizSpeed = Math.hypot(state.vx, state.vz);

  // A recovery may still be playing when the supporting ledge ends.
  // Keep its input lock while the centre of mass follows a ballistic arc.
  if (!state.grounded && (state.mode === 'skill_roll' || state.mode === 'stumble')) {
    state.airTime += safeDt;
    state.airDistHoriz += curHorizSpeed * safeDt;
    state.vy -= g * safeDt;
  } else if (!state.grounded && state.mode === 'slide') {
    state.mode = 'air';
    state.stateTimer = 0;
    state.lastVerb = 'none';
  }
  if (state.mode === 'skill_roll') {
    // Pick a shoulder through the plant. On the deck the roll can
    // change direction without adding speed or reversing in place.
    if (state.grounded && hasWish) steerMomentum(state, wishX, wishZ, curHorizSpeed, 13 * safeDt);
    state.stateTimer += safeDt;
    state.capsuleHeight = CAPSULE_SLIDE_HEIGHT;
    if (state.stateTimer >= ROLL_DURATION_SEC) {
      state.mode = state.grounded ? 'ground' : 'air';
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_STANDING_HEIGHT;
      state.lastVerb = 'none';
    } else {
      out.activeVerb = 'timed_skill_roll';
    }
  } else if (state.mode === 'stumble') {
    state.stateTimer += safeDt;
    // Gentle friction during stumble recovery (keeps post-impact speed clearly inside 45-60% drop window)
    if (state.stateTimer >= STUMBLE_DURATION_SEC) {
      state.mode = state.grounded ? 'ground' : 'air';
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_STANDING_HEIGHT;
      state.lastVerb = 'none';
    } else {
      out.activeVerb = 'stumble';
    }
  } else if (state.mode === 'slide') {
    state.stateTimer += safeDt;
    state.capsuleHeight = CAPSULE_SLIDE_HEIGHT;
    if (hasWish) steerMomentum(state, wishX, wishZ, curHorizSpeed, 13 * safeDt);
    const slopeForce = g * (state.surfaceNormalX * state.vx + state.surfaceNormalZ * state.vz)
      * state.surfaceNormalY / Math.max(0.1, curHorizSpeed);
    const braking = hasWish && state.vx * wishX + state.vz * wishZ < -0.25 * curHorizSpeed;
    const drag = (braking ? 13 : 2.25) + 0.016 * curHorizSpeed * curHorizSpeed;
    const nextSpeed = clampVal(curHorizSpeed + (slopeForce - drag) * safeDt, 0, Math.max(curHorizSpeed, SPRINT_FLOW_MAX_SPEED));
    if (curHorizSpeed > 1e-4) {
      state.vx = (state.vx / curHorizSpeed) * nextSpeed;
      state.vz = (state.vz / curHorizSpeed) * nextSpeed;
    }
    if (state.upBufferTimer > 0 && state.grounded) {
      // Convert a well-timed push off the planted leg into forward speed.
      // Repeating the same slide-hop cannot stack the impulse.
      if (!braking && hasWish && state.stateTimer >= 0.10 && state.stateTimer <= 0.36 &&
          state.prevFlowVerb2 !== 'coil_jump' && nextSpeed >= 5 && nextSpeed < SPRINT_FLOW_MAX_SPEED) {
        const push = Math.min(SPRINT_FLOW_MAX_SPEED - nextSpeed, 1.35 + 0.65 * state.flowLevel);
        out.timedPushThisTick = true;
        state.vx *= 1 + push / nextSpeed;
        state.vz *= 1 + push / nextSpeed;
      }
      // Slide-hop cancel into coil/jump
      state.vy = computeJumpSpeed(g) * (input.downHeld ? COIL_JUMP_BONUS : 1.0);
      state.grounded = false;
      state.mode = 'air';
      state.coyoteTimer = 0;
      state.upBufferTimer = 0;
      state.capsuleHeight = input.downHeld ? CAPSULE_COIL_HEIGHT : CAPSULE_STANDING_HEIGHT;
      out.jumpedThisTick = true;
      awardFlow(state, out, 'coil_jump', 0.22);
      out.activeVerb = 'coil_jump';
    } else if (!input.downHeld && state.stateTimer >= 0.30 || nextSpeed < 2.2) {
      state.mode = state.grounded ? 'ground' : 'air';
      state.stateTimer = 0;
      state.capsuleHeight = input.downHeld ? CAPSULE_CROUCH_HEIGHT : CAPSULE_STANDING_HEIGHT;
      state.lastVerb = 'none';
    } else {
      out.activeVerb = 'slide';
    }
  } else if (state.grounded) {
    state.coyoteTimer = COYOTE_SEC;
    state.airTime = 0;
    state.airPeakVy = 0;
    state.airDistHoriz = 0;
    state.wallSideSign = 0;
    state.wallClimbExhaustedPieceId = '';

    // Trigger slide when pressing down while moving briskly
    if (input.downPressed && curHorizSpeed >= 4.5) {
      const slideBoost = state.prevFlowVerb1 === 'slide' ? curHorizSpeed :
        Math.max(curHorizSpeed, Math.min(curHorizSpeed + 0.8, SPRINT_FLOW_MAX_SPEED));
      const len = curHorizSpeed > 1e-4 ? curHorizSpeed : 1;
      state.vx = (state.vx / len) * slideBoost;
      state.vz = (state.vz / len) * slideBoost;
      state.mode = 'slide';
      state.stateTimer = 0;
      state.capsuleHeight = CAPSULE_SLIDE_HEIGHT;
      awardFlow(state, out, 'slide', 0.24);
      out.activeVerb = 'slide';
    } else {
      state.capsuleHeight = input.downHeld ? CAPSULE_CROUCH_HEIGHT : CAPSULE_STANDING_HEIGHT;
      if (hasWish && sprintIntent && !input.downHeld) {
        const wasRamping = state.sprintRampTimer < SPRINT_RAMP_SEC;
        state.sprintRampTimer = Math.min(SPRINT_RAMP_SEC, state.sprintRampTimer + safeDt);
        if (out.activeVerb === 'none') {
          if (wasRamping) {
            state.lastVerb = 'sprint_ramp';
            out.activeVerb = 'sprint_ramp';
          } else if (state.rollGraceTimer <= 0) {
            state.lastVerb = 'none';
          }
        }
      } else {
        if (!hasWish) {
          state.sprintRampTimer = Math.max(0, state.sprintRampTimer - safeDt * 2.5);
          state.flowLevel = Math.max(0, state.flowLevel - safeDt * 0.22);
        }
        if (out.activeVerb === 'none' && state.rollGraceTimer <= 0) {
          state.lastVerb = 'none';
        }
      }

      const rampT = state.sprintRampTimer / SPRINT_RAMP_SEC;
      const flowCap = SPRINT_BASE_SPEED + state.flowLevel * (SPRINT_FLOW_MAX_SPEED - SPRINT_BASE_SPEED);
      const targetSpeed = input.downHeld
        ? WALK_SPEED * 0.65
        : sprintIntent
          ? WALK_SPEED + (flowCap - WALK_SPEED) * rampT
          : WALK_SPEED;

      // Load the outside foot on a cut. Preserve earned velocity for the
      // first stride after a vault or roll instead of snapping to walk pace.
      if (sprintIntent && hasWish && !input.downHeld && curHorizSpeed > 5) {
        steerMomentum(state, wishX, wishZ, curHorizSpeed, 18 * safeDt);
      }
      const carry = sprintIntent && hasWish && !input.downHeld &&
        state.vx * wishX + state.vz * wishZ > 0.78 * curHorizSpeed
        ? Math.min(SPRINT_FLOW_MAX_SPEED, curHorizSpeed - 3.5 * safeDt) : 0;
      const targetVx = hasWish ? wishX * Math.max(targetSpeed, carry) : 0;
      const targetVz = hasWish ? wishZ * Math.max(targetSpeed, carry) : 0;
      const accel = hasWish ? GROUND_ACCEL : GROUND_DECEL;
      const dvx = targetVx - state.vx;
      const dvz = targetVz - state.vz;
      const dvLen = Math.hypot(dvx, dvz);
      const maxDv = accel * safeDt;
      if (dvLen <= maxDv) {
        state.vx = targetVx;
        state.vz = targetVz;
      } else if (dvLen > 1e-6) {
        state.vx += (dvx / dvLen) * maxDv;
        state.vz += (dvz / dvLen) * maxDv;
      }

      if (curHorizSpeed < 4.5) {
        state.flowLevel = Math.max(0, state.flowLevel - safeDt * 0.12);
      }
    }

    // Consume buffered/immediate jump (including coil jump when downHeld).
    // Never allow jump to clear rollGraceTimer without resolving the pending roll/stumble.
    if (state.upBufferTimer > 0 && state.mode !== 'slide' && state.rollGraceTimer <= 0) {
      const isCoil = input.downHeld;
      state.vy = computeJumpSpeed(g) * (isCoil ? COIL_JUMP_BONUS : 1.0);
      state.grounded = false;
      state.mode = 'air';
      state.coyoteTimer = 0;
      state.upBufferTimer = 0;
      state.capsuleHeight = isCoil ? CAPSULE_COIL_HEIGHT : CAPSULE_STANDING_HEIGHT;
      out.jumpedThisTick = true;
      if (isCoil) {
        awardFlow(state, out, 'coil_jump', 0.24);
        out.activeVerb = 'coil_jump';
      } else {
        state.lastVerb = 'none';
      }
    }
  } else {
    // Airborne
    if (state.coyoteTimer > 0) {
      state.coyoteTimer = Math.max(0, state.coyoteTimer - safeDt);
      if (state.upBufferTimer > 0) {
        // Coyote jump!
        const isCoil = input.downHeld;
        state.vy = computeJumpSpeed(g) * (isCoil ? COIL_JUMP_BONUS : 1.0);
        state.grounded = false;
        state.mode = 'air';
        state.coyoteTimer = 0;
        state.upBufferTimer = 0;
        state.capsuleHeight = isCoil ? CAPSULE_COIL_HEIGHT : CAPSULE_STANDING_HEIGHT;
        out.jumpedThisTick = true;
        if (isCoil) {
          awardFlow(state, out, 'coil_jump', 0.24);
          out.activeVerb = 'coil_jump';
        }
      }
    }

    state.airTime += safeDt;
    if (state.vy > state.airPeakVy) state.airPeakVy = state.vy;
    state.airDistHoriz += curHorizSpeed * safeDt;
    state.capsuleHeight = input.downHeld ? CAPSULE_COIL_HEIGHT : CAPSULE_STANDING_HEIGHT;

    if (hasWish) {
      if (sprintIntent && state.flowLevel > 0) {
        steerMomentum(state, wishX, wishZ, curHorizSpeed, 5 * state.flowLevel * safeDt);
      }
      state.vx += wishX * AIR_ACCEL * safeDt;
      state.vz += wishZ * AIR_ACCEL * safeDt;
      const newH = Math.hypot(state.vx, state.vz);
      const flowCap = SPRINT_BASE_SPEED + state.flowLevel * (SPRINT_FLOW_MAX_SPEED - SPRINT_BASE_SPEED);
      const airCap = Math.max(curHorizSpeed, flowCap);
      if (newH > airCap && newH > 1e-6) {
        state.vx = (state.vx / newH) * airCap;
        state.vz = (state.vz / newH) * airCap;
      }
    }

    state.vy -= g * safeDt;
  }

  // ------------------------------------------------------------------
  // Check SPECIAL PIECE TRIGGERS: thermal_vent, vine_anchor, vault,
  // wall_run / wall_climb, ledge_mantle / cat_leap
  // ------------------------------------------------------------------

  // A) Thermal vent updraft column (vy >= +5.5 m/s)
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.kind !== 'thermal_vent') continue;
    if (isFootInsideHorizontalOBB(state.x, state.z, p.obb, 0.35)) {
      if (state.y >= p.deckY - 0.5 && state.y <= p.deckY + 14.0) {
        const launchVy = Math.max(THERMAL_VENT_MIN_VY, p.updraftVy);
        if (state.vy < launchVy) state.vy = launchVy;
        state.grounded = false;
        state.mode = 'air';
        // The updraft acts continuously. Only crossing into it is an
        // action, so a single launch never reports a spammed move.
        if (state.activePieceId !== p.id) {
          out.thermalVaultTriggeredThisTick = true;
          awardFlow(state, out, 'thermal_vault', 0.28);
        }
        state.activePieceId = p.id;
        state.activePieceKind = p.kind;
        out.activeVerb = 'thermal_vault';
        break;
      }
    }
  }

  // B) Vine anchor pendulum latch (when airborne & upHeld/upPressed)
  if (!state.grounded && state.vineCooldownTimer <= 0 && (input.upHeld || state.upBufferTimer > 0)) {
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind !== 'vine_anchor') continue;
      const ax = p.x;
      const ay = p.obb.cy - p.obb.hy + 0.04;
      const az = p.z;
      const handY = state.y + CAPSULE_STANDING_HEIGHT * 0.72;
      const dist = Math.hypot(state.x - ax, handY - ay, state.z - az);
      if (handY < ay - 0.3 && dist <= p.ropeLength + 1.4) {
        // A high approach can pass directly above the low end of the
        // rope. Wait for a reachable grip, then measure its actual radius
        // and tangent instead of moving the runner onto a fixed circle.
        const across = Math.hypot(ax - state.x, az - state.z);
        const down = ay - state.y - 1.66;
        if (across > 3.0 || down < 1.5) continue;
        const close = state.vx * (ax - state.x) + state.vz * (az - state.z);
        if (across > .05 && close < -.5 * across) continue;
        const gx = state.x + .37 * fwdX - ax;
        const gz = state.z + .37 * fwdZ - az;
        const reach = Math.hypot(gx, gz) * (gx * fwdX + gz * fwdZ < 0 ? -1 : 1);
        const L = Math.hypot(reach, down);
        const rest = Math.max(2, p.ropeLength);
        const theta = Math.atan2(reach, down);
        if (Math.abs(theta) > .72 || L > rest + .46) continue;
        const sdx = Math.abs(reach) > 1e-5 ? gx / reach : fwdX;
        const sdz = Math.abs(reach) > 1e-5 ? gz / reach : fwdZ;
        const into = state.vx * sdx + state.vz * sdz;
        const tangDot = (into * down + state.vy * reach) / L;

        state.mode = 'vine_swing';
        state.stateTimer = 0;
        state.activePieceId = p.id;
        state.activePieceKind = p.kind;
        state.vineAnchorX = ax;
        state.vineAnchorY = ay;
        state.vineAnchorZ = az;
        state.vineDirX = sdx;
        state.vineDirZ = sdz;
        state.vineLength = L;
        state.vineForwardX = fwdX;
        state.vineForwardZ = fwdZ;
        state.vineSideSpeed = state.vz * sdx - state.vx * sdz;
        state.vineRestLength = Math.min(rest, L + .72);
        state.vineRadialSpeed = clampVal((into * reach - state.vy * down) / L, -2.5, 2.5);
        state.vineTheta = theta;
        state.vineOmega = tangDot / L;
        advanceVine(state, safeDt, g, wishX, wishZ);
        state.upBufferTimer = 0;
        out.vineAttachedThisTick = true;
        awardFlow(state, out, 'vine_swing', 0.28);
        out.activeVerb = 'vine_swing';
        state.lastUpHeld = input.upHeld;
        finalizeOutput(state, out, waterHeightAt, heightAt);
        return;
      }
    }
  }

  // C) Speed Vault / Kong Vault check (approaching vault_block / vault_rail / hex_pillar)
  const entrySpeed = Math.hypot(state.vx, state.vz);
  // At a dead stop against the bar, use a fresh takeoff to push across it.
  // Holding jump in the air or brushing a rail sideways gives no free boost.
  const plant = entrySpeed < 3 && out.jumpedThisTick && input.upPressed && !input.downHeld && wishMag > .5;
  // A sprint jump that comes up a little short can still catch a low
  // bar by hand. Require a takeoff, a descending arc and forward intent.
  // Walking off a ledge, landing hard or passing the end cannot trigger it.
  const descending = state.mode === 'air' && sprintIntent && !input.downHeld &&
    state.vy < -1 && state.vy > -6.4 && state.airPeakVy > 2.8 && state.airDistHoriz > 1.6 &&
    entrySpeed >= 4.5 && (state.vx * wishX + state.vz * wishZ) > .7 * entrySpeed;
  const requested = entrySpeed >= 3 && (input.upHeld || state.upBufferTimer > 0);
  if (
    state.mode !== 'slide' &&
    state.mode !== 'skill_roll' &&
    state.mode !== 'stumble' &&
    (plant || requested || descending)
  ) {
    if (
      findNearestFace(
        state.x,
        state.y,
        state.z,
        state.capsuleHeight,
        pieces,
        CAPSULE_RADIUS + (plant ? .16 : .65),
        'vault',
        _faceScratch,
      )
    ) {
      const p = pieces[_faceScratch.pieceIndex];
      const relTop = p.deckY - state.y;
      const dirX = plant ? wishX / Math.min(1, wishMag) : state.vx / entrySpeed;
      const dirZ = plant ? wishZ / Math.min(1, wishMag) : state.vz / entrySpeed;
      const approachDot = -(dirX * _faceScratch.nx + dirZ * _faceScratch.nz);
      // A late takeoff can redirect part of the last impact into the
      // vault. Pressing against the same bar never refills this window.
      const rebound = plant && state.vaultPlantTimer > 0 && state.vaultPlantId === p.id;
      const canReach = !plant || ((p.kind === 'vault_rail' || rebound) && relTop <= 1.45 && approachDot > .63);
      const catchRail = descending && p.kind === 'vault_rail' && _faceScratch.dist < .76 &&
        approachDot > .69 && relTop >= .12 && relTop <= .64;
      if (catchRail || ((plant || requested) && canReach && relTop >= 0.35 && relTop <= 1.68 && approachDot > 0.45)) {
        // Narrow vault rails always use single-hand speed_vault; wide/deep vault blocks use two-hand kong_vault.
        const isKong = p.kind === 'vault_block' || (p.kind !== 'vault_rail' && p.depth >= 1.1);
        const retention = isKong ? KONG_VAULT_RETENTION : SPEED_VAULT_RETENTION;
        const plantSpeed = rebound ? state.vaultPlantSpeed * (.48 + .42*state.vaultPlantTimer / VAULT_PLANT_SEC) : 0;
        const exitSpeed = plant ? Math.max(2.1, entrySpeed * retention, plantSpeed) : entrySpeed * retention;
        const obb = _faceScratch.obb!;
        const projHalfThick =
          Math.abs(dirX * obb.rx + dirZ * obb.rz) * obb.hx +
          Math.abs(dirX * obb.fx + dirZ * obb.fz) * obb.hz;
        // Clamp by exact horizontal ray-OBB exit distance from near face so diagonal vaults across wide rails never warp sideways.
        const flx = (_faceScratch.faceX - obb.cx) * obb.rx + (_faceScratch.faceZ - obb.cz) * obb.rz;
        const flz = (_faceScratch.faceX - obb.cx) * obb.fx + (_faceScratch.faceZ - obb.cz) * obb.fz;
        const dlx = dirX * obb.rx + dirZ * obb.rz;
        const dlz = dirX * obb.fx + dirZ * obb.fz;
        let rayExit = obb.profile ? columnExit(obb.profile, flx, flz, dlx, dlz) : Infinity;
        if (Math.abs(dlx) > 1e-6) {
          const txRay = ((dlx > 0 ? obb.hx : -obb.hx) - flx) / dlx;
          if (txRay > 0 && txRay < rayExit) rayExit = txRay;
        }
        if (Math.abs(dlz) > 1e-6) {
          const tzRay = ((dlz > 0 ? obb.hz : -obb.hz) - flz) / dlz;
          if (tzRay > 0 && tzRay < rayExit) rayExit = tzRay;
        }
        const thickness = Math.min(2 * projHalfThick, Number.isFinite(rayExit) ? rayExit : 2 * projHalfThick);
        const clearDist = thickness * 1.15 + CAPSULE_RADIUS + 0.55;
        const tx = _faceScratch.faceX + dirX * clearDist;
        const tz = _faceScratch.faceZ + dirZ * clearDist;
        const rawTargetTerrainY = heightAt(tx, tz);
        const safeTargetTerrainY = Number.isFinite(rawTargetTerrainY) ? rawTargetTerrainY : 0;

        state.mode = 'vault';
        state.stateTimer = 0;
        state.grounded = false;
        state.upBufferTimer = 0;
        state.activePieceId = p.id;
        state.activePieceKind = p.kind;
        state.vaultStartX = state.x;
        state.vaultStartY = state.y;
        state.vaultStartZ = state.z;
        state.vaultTargetX = tx;
        state.vaultTargetY = catchRail ? Math.max(p.deckY - .13, state.y + .06) : isKong
          ? Math.max(p.deckY + 0.08, safeTargetTerrainY + 0.05)
          : Math.max(state.y + 0.06, safeTargetTerrainY + 0.05);
        state.vaultTargetZ = tz;
        state.vaultPlantTimer = 0;
        state.vaultLowCatch = catchRail;
        state.vaultPlantWeight = isKong
          ? smoothstepDescending(1.52, .63, _faceScratch.dist) * clampVal((relTop - .68) / .32, 0, 1)
          : 0;
        state.vaultDuration = catchRail ? clampVal((clearDist + _faceScratch.dist) / exitSpeed, .24, .33)
          : plant && !rebound ? .54 : isKong
          ? clampVal(clearDist / Math.max(exitSpeed, 5.0), .22 + .074 * state.vaultPlantWeight, .30)
          : clampVal(clearDist / Math.max(exitSpeed, 5.0), 0.34, 0.38);
        state.vaultExitVx = dirX * exitSpeed;
        state.vaultExitVz = dirZ * exitSpeed;
        const handInset = p.kind === 'vault_rail' ? Math.min(0.08, thickness * 0.22) : Math.min(0.22, thickness * 0.45);
        state.vaultHandX = _faceScratch.faceX + dirX * handInset;
        state.vaultHandY = p.deckY + 0.026;
        state.vaultHandZ = _faceScratch.faceZ + dirZ * handInset;
        state.vaultHandRightX = -dirZ;
        state.vaultHandRightZ = dirX;
        state.lastVaultRetainedRatio = rebound ? exitSpeed / state.vaultPlantSpeed : retention;

        const verb: ParkourVerb = isKong ? 'kong_vault' : 'speed_vault';
        awardFlow(state, out, verb, plant ? .08 : .28);
        out.vaultTriggeredThisTick = true;
        out.activeVerb = verb;
        state.lastUpHeld = input.upHeld;
        finalizeOutput(state, out, waterHeightAt, heightAt);
        return;
      }
    }
  }

  // D) Wall-run (25°–72° grazing) & Vertical wall-climb (±25° perpendicular)
  if (
    !state.grounded &&
    (input.upHeld || state.upBufferTimer > 0) &&
    findNearestFace(
      state.x,
      state.y,
      state.z,
      state.capsuleHeight,
      pieces,
      CAPSULE_RADIUS + 0.38,
      'wall',
      _faceScratch,
    )
  ) {
    const p = pieces[_faceScratch.pieceIndex];
    const nx = _faceScratch.nx;
    const nz = _faceScratch.nz;
    if (!isSameBlockedWall(state, p, nx, nz)) {
      const refDirX = entrySpeed >= 2.0 ? state.vx : fwdX;
      const refDirZ = entrySpeed >= 2.0 ? state.vz : fwdZ;
      const angleDeg = computeApproachDegFromNormal(refDirX, refDirZ, nx, nz);

      const sameExhaustedClimb =
        state.wallClimbExhaustedPieceId === p.id &&
        state.wallClimbExhaustedNormalX * nx + state.wallClimbExhaustedNormalZ * nz > 0.5;
      if (angleDeg <= VERT_CLIMB_MAX_DEG && p.isClimbable && !sameExhaustedClimb && state.y < p.deckY - 0.35) {
        // Perpendicular vertical wall climb (<= 3.6 m reach at 1g)
        state.mode = 'wall_climb';
        state.stateTimer = 0;
        state.activePieceId = p.id;
        state.activePieceKind = p.kind;
        state.wallNormalX = nx;
        state.wallNormalZ = nz;
        state.climbStartY = state.y;
        state.climbPeakY = state.y;
        state.climbMaxReach = computeClimbMaxReach(g);
        state.vx = 0;
        state.vz = 0;
        state.vy = 6.0;
        state.upBufferTimer = 0;
        awardFlow(state, out, 'vert_wall_climb', 0.25);
        out.wallClimbStartedThisTick = true;
        out.activeVerb = 'vert_wall_climb';
        state.lastUpHeld = input.upHeld;
        finalizeOutput(state, out, waterHeightAt, heightAt);
        return;
      }

      if (
        angleDeg > WALL_RUN_MIN_DEG &&
        angleDeg <= WALL_RUN_MAX_DEG &&
        p.isWallRunnable &&
        entrySpeed >= 3.0
      ) {
        // Horizontal grazing wall-run
        const tang1X = -nz;
        const tang1Z = nx;
        const proj = state.vx * tang1X + state.vz * tang1Z;
        const sign = proj >= 0 ? 1 : -1;
        const wDirX = tang1X * sign;
        const wDirZ = tang1Z * sign;
        const lowGMult = computeLowGWallRunMult(g);
        const iceMult = p.cramponSpeedMult; // 1.25 for ice_wall, 1.0 otherwise

        // Determine left (-1) vs right (+1) wall side relative to travel direction
        const rightSideX = -wDirZ;
        const rightSideZ = wDirX;
        const sideDot = -(nx * rightSideX + nz * rightSideZ);

        state.mode = 'wall_run';
        state.stateTimer = 0;
        state.activePieceId = p.id;
        state.activePieceKind = p.kind;
        state.wallNormalX = nx;
        state.wallNormalZ = nz;
        state.wallFaceX = _faceScratch.faceX;
        state.wallFaceZ = _faceScratch.faceZ;
        state.wallDirX = wDirX;
        state.wallDirZ = wDirZ;
        state.wallSideSign = sideDot >= 0 ? 1 : -1;
        state.yawRad = alignWallRunYaw(
          state.yawRad,
          wDirX,
          wDirZ,
          state.wallSideSign,
          1 - Math.exp(-14 * safeDt),
        );
        state.wallRunSpeedMult = iceMult;
        state.wallRunMaxDuration = WALL_RUN_BASE_DURATION_SEC * lowGMult * iceMult;
        const entryRunSpeed = (WALL_RUN_BASE_SPEED + state.flowLevel * 2.8) * iceMult;
        state.vx = wDirX * entryRunSpeed;
        state.vz = wDirZ * entryRunSpeed;
        state.vy = Math.max(state.vy, 2.25);
        state.upBufferTimer = 0;

        awardFlow(state, out, 'horiz_wall_run', 0.28);
        out.wallRunStartedThisTick = true;
        out.activeVerb = 'horiz_wall_run';
        state.lastUpHeld = input.upHeld;
        finalizeOutput(state, out, waterHeightAt, heightAt);
        return;
      }
    }
  }

  // E) Ledge Mantle / Cat Leap grab check (STRICT oblique > 70° rejection!)
  if (
    !state.grounded &&
    !input.downHeld &&
    state.ledgeCooldownTimer <= 0 &&
    (input.upHeld || state.upBufferTimer > 0) &&
    findNearestFace(
      state.x,
      state.y,
      state.z,
      state.capsuleHeight,
      pieces,
      CAPSULE_RADIUS + 0.45,
      'ledge',
      _faceScratch,
    )
  ) {
    const p = pieces[_faceScratch.pieceIndex];
    const relTop = p.deckY - state.y;
    if (relTop >= 0.72 && relTop <= 2.15) {
      const refDirX = entrySpeed >= 1.2 ? state.vx : fwdX;
      const refDirZ = entrySpeed >= 1.2 ? state.vz : fwdZ;
      const angleDeg = computeApproachDegFromNormal(refDirX, refDirZ, _faceScratch.nx, _faceScratch.nz);
      const preSpeed = Math.hypot(preTickVx, preTickVz);
      const preAngleDeg = preSpeed >= 1.2
        ? computeApproachDegFromNormal(preTickVx, preTickVz, _faceScratch.nx, _faceScratch.nz)
        : angleDeg;

      if (angleDeg > OBLIQUE_LEDGE_REJECT_DEG || preAngleDeg > OBLIQUE_LEDGE_REJECT_DEG) {
        // Strict rejection: NEVER stick to oblique ledges (> 70° from face normal)!
        state.rejectObliqueCount += 1;
        out.obliqueLedgeRejectedThisTick = true;
      } else {
        const isCatLeap = state.airDistHoriz >= 2.0 || entrySpeed >= 6.5;
        state.mode = 'ledge_hang';
        state.stateTimer = 0;
        state.activePieceId = p.id;
        state.activePieceKind = p.kind;
        state.wallNormalX = _faceScratch.nx;
        state.wallNormalZ = _faceScratch.nz;
        state.x = _faceScratch.faceX + _faceScratch.nx * (CAPSULE_RADIUS + 0.06);
        // A waist-high lip is a supported pull-up. Never drop the feet
        // through the take-off deck to put the shoulders at lip height.
        state.y = Math.max(state.y, p.deckY - 1.55);
        state.z = _faceScratch.faceZ + _faceScratch.nz * (CAPSULE_RADIUS + 0.06);
        state.ledgeTargetX = _faceScratch.faceX - _faceScratch.nx * (CAPSULE_RADIUS + 0.35);
        state.ledgeTargetY = p.deckY + 0.02;
        state.ledgeTargetZ = _faceScratch.faceZ - _faceScratch.nz * (CAPSULE_RADIUS + 0.35);
        state.ledgeEntrySpeed = Math.max(4.5, entrySpeed);
        state.vx = 0;
        state.vy = 0;
        state.vz = 0;
        state.upBufferTimer = 0;
        const verb: ParkourVerb = isCatLeap ? 'cat_leap' : 'ledge_mantle';
        awardFlow(state, out, verb, 0.26);
        out.ledgeGrabbedThisTick = true;
        out.activeVerb = verb;
        state.lastUpHeld = input.upHeld;
        finalizeOutput(state, out, waterHeightAt, heightAt);
        return;
      }
    }
  }

  // ------------------------------------------------------------------
  // Swept-capsule vs all OBBs (up to MAX_SWEEP_ITERS slide iterations)
  // ------------------------------------------------------------------
  const wasGrounded = state.grounded;
  const preImpactVy = state.vy;
  const preImpactHorizSpeed = Math.hypot(state.vx, state.vz);
  let remX = state.vx * safeDt;
  let remY = state.vy * safeDt;
  let remZ = state.vz * safeDt;
  let landedOnPiece: ResolvedParkourPiece | null = null;
  let hitGroundDeck = false;
  let nearSnow = false;

  for (let iter = 0; iter < MAX_SWEEP_ITERS; iter++) {
    let bestToi = 1.0001;
    let bestFound = false;
    let bestPiece: ResolvedParkourPiece | null = null;
    _bestHitScratch.hit = false;

    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent') continue;
      // A plate caught at its lip is compressed at push-off. Do not
      // sweep into its resting side while the boot is still extending.
      if (p.kind === 'springboard' && p.id === state.activePieceId && state.vy > 0 &&
          state.y >= p.deckY - .26) continue;

      if (p.kind === 'snow_cushion') {
        // The buried, square foundation isn't a solid vertical face.
        const reach = p.obb.hx + p.obb.hz + 1;
        if (Math.abs(state.x - p.x) <= reach && Math.abs(state.z - p.z) <= reach) nearSnow = true;
        continue;
      }
      if (p.extraObbs.length > 0) {
        for (let j = 0; j < p.extraObbs.length; j++) {
          if (
            sweepCapsuleVsOBB(
              state.x,
              state.y,
              state.z,
              remX,
              remY,
              remZ,
              CAPSULE_RADIUS,
              state.capsuleHeight,
              p.extraObbs[j],
              _hitScratch,
            ) &&
            _hitScratch.toi < bestToi
          ) {
            bestToi = _hitScratch.toi;
            bestFound = true;
            bestPiece = p;
            _bestHitScratch.hit = true;
            _bestHitScratch.toi = _hitScratch.toi;
            _bestHitScratch.nx = _hitScratch.nx;
            _bestHitScratch.ny = _hitScratch.ny;
            _bestHitScratch.nz = _hitScratch.nz;
            _bestHitScratch.penetration = _hitScratch.penetration;
          }
        }
      } else {
        if (
          sweepCapsuleVsOBB(
            state.x,
            state.y,
            state.z,
            remX,
            remY,
            remZ,
            CAPSULE_RADIUS,
            state.capsuleHeight,
            p.obb,
            _hitScratch,
          ) &&
          _hitScratch.toi < bestToi
        ) {
          bestToi = _hitScratch.toi;
          bestFound = true;
          bestPiece = p;
          _bestHitScratch.hit = true;
          _bestHitScratch.toi = _hitScratch.toi;
          _bestHitScratch.nx = _hitScratch.nx;
          _bestHitScratch.ny = _hitScratch.ny;
          _bestHitScratch.nz = _hitScratch.nz;
          _bestHitScratch.penetration = _hitScratch.penetration;
        }
      }
    }

    if (!bestFound) {
      state.x += remX;
      state.y += remY;
      state.z += remZ;
      break;
    }

    const eps = 1e-4;
    if (_bestHitScratch.penetration > 0) {
      state.x += _bestHitScratch.nx * (_bestHitScratch.penetration + eps);
      state.y += _bestHitScratch.ny * (_bestHitScratch.penetration + eps);
      state.z += _bestHitScratch.nz * (_bestHitScratch.penetration + eps);
    } else {
      const moveFrac = Math.max(0, _bestHitScratch.toi - 1e-4);
      state.x += remX * moveFrac;
      state.y += remY * moveFrac;
      state.z += remZ * moveFrac;
      const leftFrac = 1 - moveFrac;
      remX *= leftFrac;
      remY *= leftFrac;
      remZ *= leftFrac;
    }

    // A running foot can plant on a low spring lip, including a late
    // landing after a vault. Resolve this contact as an upward impulse
    // from the compressed height. Higher side impacts still stop motion.
    const hit = _bestHitScratch;
    const toePlant = bestPiece?.kind === 'springboard' && hit.ny === 0 &&
      state.vy <= 0 && state.y >= bestPiece.deckY - .26 &&
      state.vx * hit.nx + state.vz * hit.nz < -.5;
    const nx = toePlant ? 0 : hit.nx;
    const ny = toePlant ? 1 : hit.ny;
    const nz = toePlant ? 0 : hit.nz;
    if (ny === 0) out.sideHitThisTick = true;

    // Remove inward velocity component along hit normal
    const vn = state.vx * nx + state.vy * ny + state.vz * nz;
    if (ny === 0 && wasGrounded && input.sprintHeld && !input.downHeld && vn < -3 && bestPiece?.isVaultable) {
      state.vaultPlantTimer = VAULT_PLANT_SEC;
      state.vaultPlantId = bestPiece.id;
      state.vaultPlantSpeed = -vn;
    }
    if (vn < 0) {
      state.vx -= vn * nx;
      state.vy -= vn * ny;
      state.vz -= vn * nz;
    }
    const rn = remX * nx + remY * ny + remZ * nz;
    if (rn < 0) {
      remX -= rn * nx;
      remY -= rn * ny;
      remZ -= rn * nz;
    }

    if (ny > 0.65 && bestPiece) {
      hitGroundDeck = true;
      landedOnPiece = bestPiece;
      state.surfaceNormalX = nx;
      state.surfaceNormalY = ny;
      state.surfaceNormalZ = nz;
      state.activePieceId = bestPiece.id;
      state.activePieceKind = bestPiece.kind;

      // Springboard bounce launch!
      if (bestPiece.kind === 'springboard') {
        state.vy = Math.max(bestPiece.springLaunchSpeed, 11.5);
        state.grounded = false;
        state.mode = 'air';
        state.coyoteTimer = 0;
        out.springboardTriggeredThisTick = true;
        awardFlow(state, out, 'springboard', 0.28);
        out.activeVerb = 'springboard';
        hitGroundDeck = false;
        break;
      }
    }
  }

  // Terrain floor check
  const terrainYRaw = heightAt(state.x, state.z);
  const terrainY = Number.isFinite(terrainYRaw) ? terrainYRaw : 0;
  if (state.y <= terrainY && !out.springboardTriggeredThisTick) {
    state.y = terrainY;
    if (state.vy < 0) state.vy = 0;
    hitGroundDeck = true;
    landedOnPiece = null;
  } else if (wasGrounded && !hitGroundDeck && state.vy <= 0 && !out.jumpedThisTick && !out.springboardTriggeredThisTick) {
    // Gentle ground-hug snap for slight downhill steps (<= 0.14m) on terrain or elevated piece decks
    if (state.y - terrainY <= 0.14 && state.y > terrainY) {
      state.y = terrainY;
      state.vy = 0;
      hitGroundDeck = true;
    } else {
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent' || p.kind === 'springboard' || p.kind === 'snow_cushion') continue;
        if (p.extraObbs.length > 0) {
          for (let j = 0; j < p.extraObbs.length; j++) {
            const sub = p.extraObbs[j];
            const topY = sub.cy + sub.hy;
            if (state.y >= topY - 0.02 && state.y <= topY + 0.14 && isFootInsideHorizontalOBB(state.x, state.z, sub, CAPSULE_RADIUS * 0.85)) {
              state.y = topY;
              state.vy = 0;
              hitGroundDeck = true;
              landedOnPiece = p;
              state.activePieceId = p.id;
              state.activePieceKind = p.kind;
              break;
            }
          }
          if (hitGroundDeck) break;
        } else {
          const topY = p.obb.cy + p.obb.hy;
          if (state.y >= topY - 0.02 && state.y <= topY + 0.14 && isFootInsideHorizontalOBB(state.x, state.z, p.obb, CAPSULE_RADIUS * 0.85)) {
            state.y = topY;
            state.vy = 0;
            hitGroundDeck = true;
            landedOnPiece = p;
            state.activePieceId = p.id;
            state.activePieceKind = p.kind;
            break;
          }
        }
      }
    }
  }

  if (nearSnow && state.vy <= 0 && !out.jumpedThisTick && !out.springboardTriggeredThisTick) {
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (p.kind !== 'snow_cushion') continue;
      const snowY = snowSurfaceAt(p.obb, state.x, state.z);
      if (snowY <= terrainY || snowY < state.y - (wasGrounded && !hitGroundDeck ? 0.16 : 0)) continue;
      state.y = snowY;
      state.vy = 0;
      hitGroundDeck = true;
      landedOnPiece = p;
      state.activePieceId = p.id;
      state.activePieceKind = p.kind;
    }
  }

  // Use the grade of the actual contact path for terrain slides. This
  // includes downhill snap, costs no extra terrain queries and does not
  // read a deck edge or the drop onto a landing as a boost.
  if (hitGroundDeck && (!landedOnPiece || landedOnPiece.kind === 'snow_cushion')) {
    const dx = state.x - state.prevX;
    const dz = state.z - state.prevZ;
    const dy = state.y - state.prevY;
    const runSq = dx * dx + dz * dz;
    if (wasGrounded && state.mode === 'slide' && runSq > 1e-7 && dy * dy < runSq) {
      const ny = Math.sqrt(runSq / (runSq + dy * dy));
      state.surfaceNormalX = -dx * dy * ny / runSq;
      state.surfaceNormalY = ny;
      state.surfaceNormalZ = -dz * dy * ny / runSq;
    } else {
      state.surfaceNormalX = 0;
      state.surfaceNormalY = 1;
      state.surfaceNormalZ = 0;
    }
    if (!landedOnPiece) {
      state.activePieceId = '';
      state.activePieceKind = '';
    }
  }
  state.grounded = hitGroundDeck;

  if (hitGroundDeck && !wasGrounded) {
    state.wallClimbExhaustedPieceId = '';
    if (state.mode === 'air') state.mode = 'ground';
    resolveLandingImpact(state, out, preImpactVy, preImpactHorizSpeed, landedOnPiece, input.downPressed);

    // Fire buffered jump on landing tick 1 when not locked in stumble, roll, or pending roll grace!
    if (
      state.upBufferTimer > 0 &&
      state.mode !== 'stumble' &&
      state.mode !== 'skill_roll' &&
      state.rollGraceTimer <= 0
    ) {
      const isCoil = input.downHeld;
      if (!isCoil && input.sprintHeld && mf > .15 && !out.sideHitThisTick &&
          landedOnPiece?.kind !== 'snow_cushion' && landedOnPiece?.kind !== 'ice_wall') {
        out.reboundThisTick = tryRebound(state, wishX, wishZ, preImpactVy);
      }
      state.vy = computeJumpSpeed(g) * (isCoil ? COIL_JUMP_BONUS : 1.0);
      state.grounded = false;
      state.mode = 'air';
      state.coyoteTimer = 0;
      state.upBufferTimer = 0;
      state.capsuleHeight = isCoil ? CAPSULE_COIL_HEIGHT : CAPSULE_STANDING_HEIGHT;
      out.jumpedThisTick = true;
      if (isCoil) {
        awardFlow(state, out, 'coil_jump', 0.24);
        out.activeVerb = 'coil_jump';
      } else {
        state.lastVerb = 'none';
      }
    }
  } else if (!hitGroundDeck && state.mode === 'ground') {
    state.mode = 'air';
  }

  state.lastUpHeld = input.upHeld;
  finalizeOutput(state, out, waterHeightAt, heightAt);
  applyApproachPreReach(state, out, pieces, input.upHeld);
}
