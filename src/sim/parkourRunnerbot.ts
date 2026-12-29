import type { FlightWorld } from './flightMastery';
import {
  CAPSULE_RADIUS,
  PARKOUR_FIXED_DT,
  ROLL_TRIGGER_VY,
  createParkourOutput,
  createParkourState,
  stepParkour,
  type ParkourInput,
  type ParkourState,
  type ParkourVerb,
} from './parkourEngine';
import {
  PARKOUR_COURSES_A,
  buildParkourCoursesA,
  getParkourCourseA,
  type ParkourCourse,
  type ParkourVec3,
  type ParkourWaypoint,
} from './surface/parkourCoursesA';
import {
  PARKOUR_COURSES_B,
  buildParkourCoursesB,
  getParkourCourseB,
} from './surface/parkourCoursesB';
import type { ResolvedParkourPiece, WorldOBB } from './surface/parkourTypes';
import { TerrainField, getTerrainPreset, type TerrainBiomeId } from './terrain';

export type { ParkourCourse, ParkourVec3, ParkourWaypoint };
export {
  PARKOUR_COURSES_A,
  PARKOUR_COURSES_B,
  buildParkourCoursesA,
  buildParkourCoursesB,
  getParkourCourseA,
  getParkourCourseB,
};

/** Course shape extended with optional direct terrain/water probes. */
export interface RunnableParkourCourse extends ParkourCourse {
  heightAt?: (x: number, z: number) => number;
  waterHeightAt?: (x: number, z: number) => number;
}

export interface CourseAuditReport {
  courseId: string;
  world: FlightWorld;
  biome: TerrainBiomeId;
  lengthM: number;
  pieceCount: number;
  lengthOk: boolean;
  pieceCountOk: boolean;
  floatingPieces: string[];
  buriedPieces: string[];
  invalidNumberPieces: string[];
  zeroFloatingOk: boolean;
  zeroBuriedOk: boolean;
  finiteOk: boolean;
  passed: boolean;
}

export interface RunnerbotOptions {
  heightAt?: (x: number, z: number) => number;
  waterHeightAt?: (x: number, z: number) => number;
  finishToleranceM?: number;
}

export interface RunnerbotResult {
  courseId: string;
  world: FlightWorld;
  biome: TerrainBiomeId;
  completed: boolean;
  completionTimeSec: number;
  elapsedTimeSec: number;
  stepsExecuted: number;
  waypointsReached: number;
  totalWaypoints: number;
  finalPos: ParkourVec3;
  distanceToFinishM: number;
  distanceTraveledM: number;
  peakHorizSpeedMs: number;
  peakFlowSpeedMs: number;
  peakFlowLevel: number;
  maxFlowChainCount: number;
  maxChainRank: number;
  distinctVerbs: ParkourVerb[];
  verbCounts: Partial<Record<ParkourVerb, number>>;
  rollCount: number;
  stumbleCount: number;
  hadNaN: boolean;
  deadEndDetected: boolean;
  failureReason: string | null;
  audit: CourseAuditReport;
}

const MIN_COURSE_LENGTH_M = 120;
const MIN_COURSE_PIECES = 6;
const FLOAT_EMBED_MIN_M = 2.99;
const BURY_EPS_M = 1e-4;
const MAX_CHAIN_RANK = 5;
const MAX_YAW_RATE_RAD_S = 11.0;

const _terrainCache = new Map<TerrainBiomeId, TerrainField>();

function getCachedTerrainField(biome: TerrainBiomeId): TerrainField {
  let field = _terrainCache.get(biome);
  if (!field) {
    field = new TerrainField(getTerrainPreset(biome));
    _terrainCache.set(biome, field);
  }
  return field;
}

/**
 * Unified 8-world parkour course catalog combining worlds 1–4 (`parkourCoursesA`)
 * and worlds 5–8 (`parkourCoursesB`).
 */
export function getAllParkourCourses(): readonly ParkourCourse[] {
  return [...PARKOUR_COURSES_A, ...PARKOUR_COURSES_B];
}

export function getParkourCourseByWorld(world: FlightWorld): ParkourCourse | undefined {
  return getParkourCourseA(world) ?? getParkourCourseB(world);
}

export function getParkourCourseById(id: string): ParkourCourse | undefined {
  const all = getAllParkourCourses();
  for (let i = 0; i < all.length; i++) {
    if (all[i].id === id) return all[i];
  }
  return undefined;
}

function isFiniteVec3(v: ParkourVec3 | undefined): boolean {
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function isFiniteOBB(obb: WorldOBB): boolean {
  return (
    Number.isFinite(obb.cx) &&
    Number.isFinite(obb.cy) &&
    Number.isFinite(obb.cz) &&
    Number.isFinite(obb.hx) &&
    Number.isFinite(obb.hy) &&
    Number.isFinite(obb.hz) &&
    Number.isFinite(obb.yaw) &&
    Number.isFinite(obb.rx) &&
    Number.isFinite(obb.rz) &&
    Number.isFinite(obb.fx) &&
    Number.isFinite(obb.fz)
  );
}

function normalizeAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function horizontalDistToOBB(x: number, z: number, obb: WorldOBB): number {
  const relX = x - obb.cx;
  const relZ = z - obb.cz;
  const lx = relX * obb.rx + relZ * obb.rz;
  const lz = relX * obb.fx + relZ * obb.fz;
  const dx = Math.max(0, Math.abs(lx) - obb.hx);
  const dz = Math.max(0, Math.abs(lz) - obb.hz);
  return Math.hypot(dx, dz);
}

function horizontalDistToPiece(x: number, z: number, piece: ResolvedParkourPiece): number {
  if (piece.extraObbs.length > 0) {
    let best = Infinity;
    for (let i = 0; i < piece.extraObbs.length; i++) {
      const d = horizontalDistToOBB(x, z, piece.extraObbs[i]);
      if (d < best) best = d;
    }
    return best;
  }
  return horizontalDistToOBB(x, z, piece.obb);
}

function isPointInsideOBBXZ(x: number, z: number, obb: WorldOBB, pad = 0): boolean {
  const relX = x - obb.cx;
  const relZ = z - obb.cz;
  const lx = relX * obb.rx + relZ * obb.rz;
  const lz = relX * obb.fx + relZ * obb.fz;
  return Math.abs(lx) <= obb.hx + pad && Math.abs(lz) <= obb.hz + pad;
}

function samplePieceDeckBelow(
  x: number,
  y: number,
  z: number,
  pieces: readonly ResolvedParkourPiece[],
  pad: number,
): ResolvedParkourPiece | null {
  let bestPiece: ResolvedParkourPiece | null = null;
  let bestDeckY = -Infinity;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.kind === 'vine_anchor' || p.kind === 'thermal_vent') continue;
    let inside = false;
    if (p.extraObbs.length > 0) {
      for (let j = 0; j < p.extraObbs.length; j++) {
        if (isPointInsideOBBXZ(x, z, p.extraObbs[j], pad)) {
          inside = true;
          break;
        }
      }
    } else {
      inside = isPointInsideOBBXZ(x, z, p.obb, pad);
    }
    if (inside && p.deckY <= y + 0.55 && p.deckY > bestDeckY) {
      bestDeckY = p.deckY;
      bestPiece = p;
    }
  }
  return bestPiece;
}

function sampleSupportFloorY(
  x: number,
  y: number,
  z: number,
  pieces: readonly ResolvedParkourPiece[],
  heightAt: (x: number, z: number) => number,
  pad: number,
): { floorY: number; piece: ResolvedParkourPiece | null } {
  const terrainRaw = heightAt(x, z);
  const terrainY = Number.isFinite(terrainRaw) ? terrainRaw : 0;
  const p = samplePieceDeckBelow(x, y, z, pieces, pad);
  if (p && p.deckY > terrainY) {
    return { floorY: p.deckY, piece: p };
  }
  return { floorY: terrainY, piece: null };
}

function findNearestPieceAhead(
  state: ParkourState,
  fwdX: number,
  fwdZ: number,
  pieces: readonly ResolvedParkourPiece[],
  maxDist: number,
): { piece: ResolvedParkourPiece; dist: number } | null {
  let best: ResolvedParkourPiece | null = null;
  let bestDist = maxDist;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const dist = horizontalDistToPiece(state.x, state.z, p);
    if (dist > bestDist) continue;
    if (p.deckY < state.y - 0.6) continue;
    if (state.y + 3.0 < p.foundationBottomY) continue;
    const tx = p.x - state.x;
    const tz = p.z - state.z;
    const tLen = Math.hypot(tx, tz);
    if (tLen > 0.25) {
      const dot = (tx * fwdX + tz * fwdZ) / tLen;
      if (dot < 0.15) continue;
    }
    best = p;
    bestDist = dist;
  }
  return best ? { piece: best, dist: bestDist } : null;
}

/**
 * Audit a resolved parkour course for length, piece count, zero-floating foundations,
 * zero-buried decks (against terrain corners, center, and water surface), and finiteness.
 */
export function auditParkourCourse(course: ParkourCourse): CourseAuditReport {
  const floatingPieces: string[] = [];
  const buriedPieces: string[] = [];
  const invalidNumberPieces: string[] = [];

  let finiteOk =
    Number.isFinite(course.gravityMs2) &&
    course.gravityMs2 > 0 &&
    Number.isFinite(course.startYaw) &&
    Number.isFinite(course.finishRadius) &&
    course.finishRadius > 0 &&
    Number.isFinite(course.lengthM) &&
    isFiniteVec3(course.startPos) &&
    isFiniteVec3(course.finishPos);

  for (let i = 0; i < course.waypoints.length; i++) {
    if (!isFiniteVec3(course.waypoints[i])) {
      finiteOk = false;
      break;
    }
  }

  for (let i = 0; i < course.pieces.length; i++) {
    const p = course.pieces[i];
    const cornersValid =
      p.cornerHeights.length === 4 &&
      Number.isFinite(p.cornerHeights[0]) &&
      Number.isFinite(p.cornerHeights[1]) &&
      Number.isFinite(p.cornerHeights[2]) &&
      Number.isFinite(p.cornerHeights[3]);

    let extraObbsValid = true;
    for (let j = 0; j < p.extraObbs.length; j++) {
      if (!isFiniteOBB(p.extraObbs[j])) {
        extraObbsValid = false;
        break;
      }
    }

    const pieceFinite =
      cornersValid &&
      extraObbsValid &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.z) &&
      Number.isFinite(p.yaw) &&
      Number.isFinite(p.width) &&
      Number.isFinite(p.depth) &&
      Number.isFinite(p.deckY) &&
      Number.isFinite(p.foundationBottomY) &&
      Number.isFinite(p.supportSurfaceY) &&
      Number.isFinite(p.centerHeight) &&
      Number.isFinite(p.waterY) &&
      isFiniteOBB(p.obb);

    if (!pieceFinite) {
      invalidNumberPieces.push(p.id);
      finiteOk = false;
      continue;
    }

    const minCorner = Math.min(
      p.cornerHeights[0],
      p.cornerHeights[1],
      p.cornerHeights[2],
      p.cornerHeights[3],
    );
    const maxCorner = Math.max(
      p.cornerHeights[0],
      p.cornerHeights[1],
      p.cornerHeights[2],
      p.cornerHeights[3],
    );
    const maxWater = p.waterY > -500 ? p.waterY : -Infinity;
    const maxCornerWater = Math.max(maxCorner, p.centerHeight, maxWater);

    // Zero floating: structural foundation skirt must embed >= 2.99m below lowest corner
    if (p.foundationBottomY > minCorner - FLOAT_EMBED_MIN_M) {
      floatingPieces.push(p.id);
    }
    // Zero buried: playable deck must sit at or above highest terrain corner/center/water
    if (p.deckY < maxCornerWater - BURY_EPS_M) {
      buriedPieces.push(p.id);
    }
  }

  const lengthOk = Number.isFinite(course.lengthM) && course.lengthM >= MIN_COURSE_LENGTH_M;
  const pieceCountOk = course.pieces.length >= MIN_COURSE_PIECES;
  const zeroFloatingOk = floatingPieces.length === 0;
  const zeroBuriedOk = buriedPieces.length === 0;

  return {
    courseId: course.id,
    world: course.world,
    biome: course.biome,
    lengthM: course.lengthM,
    pieceCount: course.pieces.length,
    lengthOk,
    pieceCountOk,
    floatingPieces,
    buriedPieces,
    invalidNumberPieces,
    zeroFloatingOk,
    zeroBuriedOk,
    finiteOk,
    passed: lengthOk && pieceCountOk && zeroFloatingOk && zeroBuriedOk && finiteOk,
  };
}

interface BotMemory {
  wpIndex: number;
  prevUpHeld: boolean;
  prevDownHeld: boolean;
  quickTurnCooldown: number;
  slideCooldown: number;
  stuckTimer: number;
  stuckHopCooldown: number;
  anchorX: number;
  anchorZ: number;
  anchorTimer: number;
  lastProgressWp: number;
  lastProgressTimer: number;
  chimneyKickTimer: number;
  vineHoldTimer: number;
}

function resolveStartY(
  course: RunnableParkourCourse,
  heightAt: (x: number, z: number) => number,
): number {
  const terrainRaw = heightAt(course.startPos.x, course.startPos.z);
  const terrainY = Number.isFinite(terrainRaw) ? terrainRaw : 0;
  const deck = samplePieceDeckBelow(
    course.startPos.x,
    course.startPos.y + 0.6,
    course.startPos.z,
    course.pieces,
    CAPSULE_RADIUS * 0.5,
  );
  if (deck && Math.abs(deck.deckY - course.startPos.y) <= 0.65) {
    return deck.deckY;
  }
  return Math.max(course.startPos.y, terrainY);
}

/**
 * Headless AI Runnerbot driving the ACTUAL `stepParkour(...)` 120 Hz physics engine
 * through `course.waypoints` & `course.pieces` under `course.gravityMs2` using only
 * the 2-button + quick-turn grammar (`up`, `down`, `quickTurn`) with zero teleports.
 */
export function runCourseWithBot(
  course: RunnableParkourCourse,
  dt: number = PARKOUR_FIXED_DT,
  maxTimeSec: number = 25,
  options?: RunnerbotOptions,
): RunnerbotResult {
  const audit = auditParkourCourse(course);
  const safeDt = dt > 0 && Number.isFinite(dt) ? Math.min(dt, 0.05) : PARKOUR_FIXED_DT;
  const safeMaxTime = maxTimeSec > 0 && Number.isFinite(maxTimeSec) ? maxTimeSec : 25;

  let heightAt = options?.heightAt ?? course.heightAt;
  let waterHeightAt = options?.waterHeightAt ?? course.waterHeightAt;
  if (!heightAt || !waterHeightAt) {
    const field = getCachedTerrainField(course.biome);
    if (!heightAt) heightAt = (x, z) => field.heightAt(x, z);
    if (!waterHeightAt) waterHeightAt = (x, z) => field.waterHeightAt(x, z);
  }

  const pieceById = new Map<string, ResolvedParkourPiece>();
  let lowestDatumY = Math.min(course.startPos.y, course.finishPos.y);
  for (let i = 0; i < course.pieces.length; i++) {
    const p = course.pieces[i];
    pieceById.set(p.id, p);
    if (p.foundationBottomY < lowestDatumY) lowestDatumY = p.foundationBottomY;
  }

  const startY = resolveStartY(course, heightAt);
  const state = createParkourState(course.startPos.x, startY, course.startPos.z, course.startYaw);
  const out = createParkourOutput();
  const input: ParkourInput = {
    moveForward: 1,
    moveRight: 0,
    yawRad: course.startYaw,
    upHeld: false,
    upPressed: false,
    downHeld: false,
    downPressed: false,
    quickTurnPressed: false,
    sprintHeld: true,
  };

  const mem: BotMemory = {
    wpIndex: 0,
    prevUpHeld: false,
    prevDownHeld: false,
    quickTurnCooldown: 0,
    slideCooldown: 0,
    stuckTimer: 0,
    stuckHopCooldown: 0,
    anchorX: state.x,
    anchorZ: state.z,
    anchorTimer: 0,
    lastProgressWp: 0,
    lastProgressTimer: 0,
    chimneyKickTimer: 0,
    vineHoldTimer: 0,
  };

  const maxSteps = Math.max(1, Math.ceil(safeMaxTime / safeDt));
  const finishRadius = course.finishRadius + (options?.finishToleranceM ?? 0);
  const verbCounts: Partial<Record<ParkourVerb, number>> = {};
  const distinctVerbs: ParkourVerb[] = [];
  const seenVerbs = new Set<ParkourVerb>();

  let elapsedTimeSec = 0;
  let stepsExecuted = 0;
  let completed = false;
  let hadNaN = false;
  let deadEndDetected = false;
  let failureReason: string | null = null;
  let distanceTraveledM = 0;
  let peakHorizSpeedMs = 0;
  let peakFlowSpeedMs = 0;
  let peakFlowLevel = 0;
  let maxFlowChainCount = 0;
  let rollCount = 0;
  let stumbleCount = 0;

  const waypoints = course.waypoints;
  const totalWaypoints = waypoints.length;

  for (let step = 0; step < maxSteps; step++) {
    mem.quickTurnCooldown = Math.max(0, mem.quickTurnCooldown - safeDt);
    mem.slideCooldown = Math.max(0, mem.slideCooldown - safeDt);
    mem.stuckHopCooldown = Math.max(0, mem.stuckHopCooldown - safeDt);

    // Advance waypoints using proximity + vertical alignment + safe pass-through
    while (mem.wpIndex < totalWaypoints) {
      const wp = waypoints[mem.wpIndex];
      const wpRadius = wp.radius ?? (wp.action === 'springboard' || wp.action === 'thermal_vent' ? 1.85 : 2.35);
      const hDist = Math.hypot(wp.x - state.x, wp.z - state.z);
      const vDiff = state.y - wp.y;
      const needsElevated =
        wp.action === 'wall_climb' || wp.action === 'ledge_grab';
      const verticalOk = needsElevated
        ? vDiff >= -1.85 && vDiff <= 4.5
        : Math.abs(vDiff) <= 5.5 ||
          wp.action === 'vine_swing' ||
          wp.action === 'thermal_vent' ||
          wp.action === 'springboard' ||
          wp.action === 'wall_run';

      if (hDist <= wpRadius && verticalOk) {
        mem.wpIndex += 1;
        mem.lastProgressWp = mem.wpIndex;
        mem.lastProgressTimer = 0;
        continue;
      }

      // Allow clean forward pass-through on run/drop/jump waypoints (or ledge_grab when already above its deck!)
      // when flying/overshooting past toward wp+1 — real players never do a 180° loop back to touch a cleared ledge!
      const isClearedLedge =
        wp.action === 'ledge_grab' && state.y >= (wp.y - 0.1);
      if (
        mem.wpIndex + 1 < totalWaypoints &&
        (wp.action === undefined ||
          wp.action === 'run' ||
          wp.action === 'drop' ||
          wp.action === 'jump' ||
          isClearedLedge)
      ) {
        const nextWp = waypoints[mem.wpIndex + 1];
        const segX = nextWp.x - wp.x;
        const segZ = nextWp.z - wp.z;
        const segLen = Math.hypot(segX, segZ);
        if (segLen > 0.5) {
          const pastDot = ((state.x - wp.x) * segX + (state.z - wp.z) * segZ) / segLen;
          const distNext = Math.hypot(nextWp.x - state.x, nextWp.z - state.z);
          const finDistNow = Math.hypot(course.finishPos.x - state.x, course.finishPos.z - state.z);
          const finDistWp = Math.hypot(course.finishPos.x - wp.x, course.finishPos.z - wp.z);
          const maxPassDist =
            wp.action === 'jump' || isClearedLedge
              ? Math.max(wpRadius * 2.6, 8.5)
              : Math.max(wpRadius * 2.8, 12.0);
          if (pastDot > 0.2 && hDist <= maxPassDist && (distNext < segLen || distNext < hDist || finDistNow < finDistWp)) {
            mem.wpIndex += 1;
            mem.lastProgressWp = mem.wpIndex;
            mem.lastProgressTimer = 0;
            continue;
          }
        }
      }
      break;
    }

    const activeWp: ParkourWaypoint | null = mem.wpIndex < totalWaypoints ? waypoints[mem.wpIndex] : null;
    const targetX = activeWp ? activeWp.x : course.finishPos.x;
    const targetY = activeWp ? activeWp.y : course.finishPos.y;
    const targetZ = activeWp ? activeWp.z : course.finishPos.z;
    const wpPiece = activeWp?.pieceId ? pieceById.get(activeWp.pieceId) ?? null : null;

    const toX = targetX - state.x;
    const toZ = targetZ - state.z;
    const toDist = Math.hypot(toX, toZ);
    const toUnitX = toDist > 1e-4 ? toX / toDist : -Math.sin(state.yawRad);
    const toUnitZ = toDist > 1e-4 ? toZ / toDist : -Math.cos(state.yawRad);

    const desiredYaw = toDist > 0.08 ? Math.atan2(-toX, -toZ) : state.yawRad;
    const yawDelta = normalizeAngleRad(desiredYaw - state.yawRad);
    const maxStepYaw = MAX_YAW_RATE_RAD_S * safeDt;
    let nextYaw =
      Math.abs(yawDelta) <= maxStepYaw
        ? desiredYaw
        : normalizeAngleRad(state.yawRad + Math.sign(yawDelta) * maxStepYaw);

    const curHorizSpeed = Math.hypot(state.vx, state.vz);
    let moveForward = 1;
    let moveRight = 0;
    let upHeld = false;
    let upPressed = false;
    let downHeld = false;
    let downPressed = false;
    let quickTurnPressed = false;
    const sprintHeld = true;

    const fwdX = -Math.sin(state.yawRad);
    const fwdZ = -Math.cos(state.yawRad);

    // ------------------------------------------------------------------
    // Mode-specific 2-button grammar reflexes
    // ------------------------------------------------------------------
    if (state.mode === 'vault') {
      upHeld = false;
      moveForward = 1;
      mem.chimneyKickTimer = 0;
      mem.vineHoldTimer = 0;
    } else if (state.mode === 'ledge_mantle') {
      upHeld = true;
      moveForward = 1;
      mem.chimneyKickTimer = 0;
    } else if (state.mode === 'ledge_hang') {
      const awayDot = toUnitX * state.wallNormalX + toUnitZ * state.wallNormalZ;
      if (awayDot > 0.45 && mem.quickTurnCooldown <= 0) {
        quickTurnPressed = true;
        mem.quickTurnCooldown = 0.25;
        nextYaw = state.yawRad;
      } else {
        upPressed = true;
        upHeld = true;
        moveForward = 1;
      }
    } else if (state.mode === 'wall_run') {
      upHeld = true;
      moveForward = 1;
      const awayDot = toUnitX * state.wallNormalX + toUnitZ * state.wallNormalZ;
      const endOfWall = state.stateTimer >= state.wallRunMaxDuration - 0.14;
      const kickForTarget =
        state.stateTimer >= 0.24 && awayDot > 0.58 && toDist < 14 && activeWp?.action !== 'wall_run';
      if (kickForTarget && awayDot > 0.85 && mem.quickTurnCooldown <= 0) {
        quickTurnPressed = true;
        mem.quickTurnCooldown = 0.28;
        nextYaw = state.yawRad;
      } else if (kickForTarget || (endOfWall && toDist > 1.8 && targetY >= state.y - 1.5)) {
        upPressed = true;
      }
    } else if (state.mode === 'wall_climb') {
      upHeld = true;
      moveForward = 1;
      mem.chimneyKickTimer += safeDt;
      const activeP = pieceById.get(state.activePieceId) ?? wpPiece;
      const isChimney = activeP?.kind === 'chimney_pair';
      let insideChimneySlot = false;
      if (isChimney && activeP) {
        const relX = state.x - activeP.obb.cx;
        const relZ = state.z - activeP.obb.cz;
        const lx = relX * activeP.obb.rx + relZ * activeP.obb.rz;
        const lz = relX * activeP.obb.fx + relZ * activeP.obb.fz;
        insideChimneySlot =
          Math.abs(lx) <= activeP.chimneyGap * 0.5 + 0.25 &&
          Math.abs(lz) <= activeP.obb.hz;
      }
      const remainingToTop = activeP ? activeP.deckY - state.y : 0;
      const nearMaxClimb = state.y >= state.climbStartY + state.climbMaxReach - 0.22;
      const awayDot = toUnitX * state.wallNormalX + toUnitZ * state.wallNormalZ;
      if (
        mem.quickTurnCooldown <= 0 &&
        ((insideChimneySlot && remainingToTop > 2.05 && mem.chimneyKickTimer >= 0.24) ||
          (nearMaxClimb && (insideChimneySlot || awayDot > 0.25)))
      ) {
        quickTurnPressed = true;
        mem.quickTurnCooldown = 0.22;
        mem.chimneyKickTimer = 0;
        nextYaw = state.yawRad;
      }
    } else if (state.mode === 'vine_swing') {
      mem.vineHoldTimer += safeDt;
      moveForward = 1;
      const fwdSign = state.vineDirX * toUnitX + state.vineDirZ * toUnitZ >= 0 ? 1 : -1;
      const signedTheta = state.vineTheta * fwdSign;
      const signedOmega = state.vineOmega * fwdSign;
      const readyToRelease =
        mem.vineHoldTimer >= 0.14 &&
        ((signedTheta >= 0.30 && signedOmega > 0.1) ||
          (mem.vineHoldTimer >= 0.42 && signedTheta >= 0.14 && signedOmega <= 0.15) ||
          mem.vineHoldTimer >= 2.0);
      upHeld = !readyToRelease;
      if (readyToRelease) mem.vineHoldTimer = 0;
    } else if (state.mode === 'slide') {
      const keepSlidingForWp = activeWp?.action === 'slide' && toDist > 2.2 && state.stateTimer < 1.1;
      const aheadHit = findNearestPieceAhead(state, fwdX, fwdZ, course.pieces, 3.2);
      const mustJump =
        activeWp?.action === 'jump' ||
        activeWp?.action === 'vault' ||
        activeWp?.action === 'wall_run' ||
        activeWp?.action === 'wall_climb' ||
        (aheadHit !== null &&
          (aheadHit.piece.isVaultable || aheadHit.piece.isWallRunnable) &&
          aheadHit.dist <= 2.3);
      if (mustJump && state.grounded) {
        upPressed = true;
        upHeld = true;
        downHeld = false;
      } else if (keepSlidingForWp || state.stateTimer < 0.36) {
        downHeld = true;
      } else {
        downHeld = false;
      }
    } else if (state.mode === 'skill_roll' || state.mode === 'stumble') {
      moveForward = 1;
    } else {
      mem.chimneyKickTimer = 0;
      mem.vineHoldTimer = 0;

      // Ground quick-turn 180° when waypoint is directly behind us
      if (state.grounded && Math.abs(yawDelta) > 2.45 && mem.quickTurnCooldown <= 0) {
        quickTurnPressed = true;
        mem.quickTurnCooldown = 0.45;
        nextYaw = state.yawRad;
      } else if (state.grounded && Math.abs(yawDelta) > 1.35) {
        moveForward = 0.35;
      }

      // Timed skill-roll safety (highest priority on fast descents onto non-snow)
      if (state.rollGraceTimer > 0) {
        downPressed = true;
      } else if (!state.grounded && state.vy <= ROLL_TRIGGER_VY + 1.1) {
        const probeX = state.x + state.vx * 0.16;
        const probeZ = state.z + state.vz * 0.16;
        const below = sampleSupportFloorY(probeX, state.y, probeZ, course.pieces, heightAt, CAPSULE_RADIUS);
        const dropDist = state.y - below.floorY;
        const onSnow = below.piece?.kind === 'snow_cushion';
        if (!onSnow && dropDist >= -0.2 && dropDist <= Math.abs(state.vy) * 0.24 + 0.35) {
          downPressed = true;
        }
      }

      // Inspect both immediate obstacle ahead AND target waypoint piece (never let a distant wpPiece mask a rail/block directly in front of us!)
      const ahead = findNearestPieceAhead(state, fwdX, fwdZ, course.pieces, 5.2);
      const focusPiece =
        ahead && ahead.dist <= 2.4 && (ahead.piece.isVaultable || ahead.piece.kind === 'ledge' || ahead.piece.isWallRunnable)
          ? ahead.piece
          : (wpPiece ?? ahead?.piece ?? null);
      const focusDist = focusPiece ? horizontalDistToPiece(state.x, state.z, focusPiece) : Infinity;

      // Explicit waypoint action cues (mirroring visual Runner's Vision markers)
      const action = activeWp?.action;
      if (action === 'slide' && state.grounded && curHorizSpeed >= 4.0 && toDist <= 7.5 && mem.slideCooldown <= 0 && !downPressed) {
        downPressed = true;
        downHeld = true;
        mem.slideCooldown = 0.7;
      } else if (action === 'jump' && state.grounded && toDist <= Math.max(2.0, curHorizSpeed * 0.22)) {
        upPressed = true;
        upHeld = true;
      } else if (action === 'wall_run' || action === 'wall_climb' || action === 'wall_kick') {
        const wallTarget = wpPiece ?? ahead?.piece ?? null;
        const distToWall = wallTarget ? horizontalDistToPiece(state.x, state.z, wallTarget) : toDist;
        const jumpTrigDist = action === 'wall_run' ? Math.max(3.6, curHorizSpeed * 0.34) : 2.6;
        if (state.grounded && distToWall <= jumpTrigDist) {
          upPressed = true;
          upHeld = true;
        } else if (!state.grounded && distToWall <= 4.2) {
          upHeld = true;
        }
      } else if (action === 'vine_swing') {
        const vineTarget = wpPiece?.kind === 'vine_anchor' ? wpPiece : (ahead?.piece.kind === 'vine_anchor' ? ahead.piece : null);
        const vineDist = vineTarget ? Math.hypot(vineTarget.x - state.x, vineTarget.z - state.z) : toDist;
        const reach = vineTarget ? vineTarget.ropeLength + 2.4 : 6.0;
        if (state.grounded && vineDist <= reach + 1.0) {
          upPressed = true;
          upHeld = true;
        } else if (!state.grounded && vineDist <= reach + 1.5) {
          upHeld = true;
        }
      } else if (action === 'ledge_grab') {
        const ledgeTarget = wpPiece ?? ahead?.piece ?? null;
        const distToLedge = ledgeTarget ? horizontalDistToPiece(state.x, state.z, ledgeTarget) : toDist;
        if (state.grounded && distToLedge <= Math.max(2.6, curHorizSpeed * 0.28)) {
          upPressed = true;
          upHeld = true;
        } else if (!state.grounded && distToLedge <= 3.6) {
          upHeld = true;
        }
      } else if (action === 'vault') {
        const vaultTarget = wpPiece ?? ahead?.piece ?? null;
        const vDist = vaultTarget ? horizontalDistToPiece(state.x, state.z, vaultTarget) : toDist;
        if (vDist <= 2.4) {
          upHeld = true;
          if (!mem.prevUpHeld && vDist <= 1.7) upPressed = true;
        }
      }

      // Piece-proximity visual reflexes (always check immediate obstacle ahead even when waypoint moved on!)
      const checkPiece = (piece: ResolvedParkourPiece | null, dist: number): void => {
        if (!piece || downPressed || downHeld || action === 'slide') return;
        const relTop = piece.deckY - state.y;
        if (piece.isVaultable && dist <= 2.0) {
          if (relTop >= 0.25 && relTop <= 1.72) {
            upHeld = true;
            if (!mem.prevUpHeld && dist <= 1.45) upPressed = true;
          } else if (relTop > 1.72 && state.grounded && dist <= Math.max(2.4, curHorizSpeed * 0.28)) {
            upPressed = true;
            upHeld = true;
          }
        } else if (piece.kind === 'ledge' && relTop > 0.45 && relTop <= 3.2) {
          // Skip jumping into low overhead ceiling slabs (bottom above knees)
          const bottomY = piece.obb.cy - piece.obb.hy;
          if (bottomY > state.y + 0.75) return;
          if (state.grounded && dist <= Math.max(2.4, curHorizSpeed * 0.28)) {
            upPressed = true;
            upHeld = true;
          } else if (!state.grounded && dist <= 2.5) {
            upHeld = true;
          }
        } else if (piece.isWallRunnable && relTop > 0.6 && dist <= 2.6) {
          // Only jump onto a wall/ice_wall if the active waypoint targets it (avoid jumping early off flanking walls we are passing)
          const targetedWall =
            (action === 'wall_run' || action === 'wall_climb' || action === 'wall_kick') &&
            (!wpPiece || wpPiece.id === piece.id);
          if (state.grounded && targetedWall) {
            upPressed = true;
            upHeld = true;
          } else if (!state.grounded && targetedWall) {
            upHeld = true;
          }
        } else if (piece.kind === 'vine_anchor') {
          const vDist = Math.hypot(piece.x - state.x, piece.z - state.z);
          if (vDist <= piece.ropeLength + 1.8) {
            if (state.grounded) {
              upPressed = true;
              upHeld = true;
            } else {
              upHeld = true;
            }
          }
        } else if (piece.kind === 'springboard' && state.grounded && relTop > 0.28 && dist <= 1.6) {
          upPressed = true;
          upHeld = true;
        }
      };
      checkPiece(ahead?.piece ?? null, ahead?.dist ?? Infinity);
      if (focusPiece && focusPiece !== ahead?.piece) {
        checkPiece(focusPiece, focusDist);
      }

      // Proactive gap-edge jump reflex when running off a raised piece toward non-drop target
      // (skip when dropping down onto a lower springboard/snow cushion that free-fall already hits!)
      if (state.grounded && !upPressed && !downHeld && !downPressed && curHorizSpeed >= 2.0) {
        const probeDist = Math.max(1.05, Math.min(2.0, curHorizSpeed * 0.14));
        const px = state.x + toUnitX * probeDist;
        const pz = state.z + toUnitZ * probeDist;
        const here = sampleSupportFloorY(state.x, state.y, state.z, course.pieces, heightAt, CAPSULE_RADIUS);
        const next = sampleSupportFloorY(px, state.y, pz, course.pieces, heightAt, CAPSULE_RADIUS);
        if (here.piece && here.floorY - next.floorY > 1.35) {
          if (action === 'springboard' && wpPiece && wpPiece.deckY < state.y - 0.2) {
            // Let gravity drop us cleanly onto the lower springboard instead of overshooting it
          } else if (action !== 'drop' && targetY >= state.y - 1.6) {
            upPressed = true;
            upHeld = true;
          } else if (action === 'drop' && wpPiece) {
            const dropH = Math.max(0.5, state.y - wpPiece.deckY);
            const fallT = Math.sqrt((2 * dropH) / Math.max(1, course.gravityMs2));
            const edgeDist = horizontalDistToPiece(state.x, state.z, wpPiece);
            if (curHorizSpeed * fallT < edgeDist + 1.2) {
              upPressed = true;
              upHeld = true;
            }
          }
        }
      }

      // Unstick hop if grounded against a lip/curb without horizontal progress
      if (mem.stuckTimer >= 0.6 && state.grounded && mem.stuckHopCooldown <= 0 && !downHeld) {
        upPressed = true;
        upHeld = true;
        mem.stuckHopCooldown = 0.75;
        mem.stuckTimer = 0;
      }

      // Never hold `down` in mid-air unless sliding/rolling so ledge grabs stay enabled
      if (!state.grounded) {
        downHeld = false;
      }
    }

    input.moveForward = moveForward;
    input.moveRight = moveRight;
    input.yawRad = nextYaw;
    input.upHeld = upHeld;
    input.upPressed = upPressed;
    input.downHeld = downHeld;
    input.downPressed = downPressed;
    input.quickTurnPressed = quickTurnPressed;
    input.sprintHeld = sprintHeld;

    mem.prevUpHeld = upHeld;
    mem.prevDownHeld = downHeld;

    const prevX = state.x;
    const prevY = state.y;
    const prevZ = state.z;

    stepParkour(
      state,
      out,
      input,
      course.pieces,
      heightAt,
      waterHeightAt,
      course.gravityMs2,
      safeDt,
    );

    stepsExecuted += 1;
    elapsedTimeSec += safeDt;

    if (
      !Number.isFinite(out.x) ||
      !Number.isFinite(out.y) ||
      !Number.isFinite(out.z) ||
      !Number.isFinite(out.vx) ||
      !Number.isFinite(out.vy) ||
      !Number.isFinite(out.vz) ||
      !Number.isFinite(out.flowLevel)
    ) {
      hadNaN = true;
      failureReason = `NaN/Infinity state at t=${elapsedTimeSec.toFixed(3)}s`;
      break;
    }

    const stepDist = Math.hypot(out.x - prevX, out.y - prevY, out.z - prevZ);
    distanceTraveledM += stepDist;

    if (out.horizSpeed > peakHorizSpeedMs) peakHorizSpeedMs = out.horizSpeed;
    if (out.flowLevel > 0.01 && out.horizSpeed > peakFlowSpeedMs) {
      peakFlowSpeedMs = out.horizSpeed;
    }
    if (out.flowLevel > peakFlowLevel) peakFlowLevel = out.flowLevel;
    if (out.flowChainCount > maxFlowChainCount) maxFlowChainCount = out.flowChainCount;
    if (out.rollTriggeredThisTick) rollCount += 1;
    if (out.stumbleTriggeredThisTick) stumbleCount += 1;

    if (out.activeVerb !== 'none') {
      verbCounts[out.activeVerb] = (verbCounts[out.activeVerb] ?? 0) + 1;
      if (!seenVerbs.has(out.activeVerb)) {
        seenVerbs.add(out.activeVerb);
        distinctVerbs.push(out.activeVerb);
      }
    }

    // Track local movement progress for unstick hops and dead-end detection
    if (Math.hypot(out.x - prevX, out.z - prevZ) < 1.2 * safeDt && state.mode !== 'vine_swing' && state.mode !== 'wall_climb') {
      mem.stuckTimer += safeDt;
    } else {
      mem.stuckTimer = 0;
    }

    if (Math.hypot(out.x - mem.anchorX, out.z - mem.anchorZ) > 1.8) {
      mem.anchorX = out.x;
      mem.anchorZ = out.z;
      mem.anchorTimer = 0;
    } else {
      mem.anchorTimer += safeDt;
    }
    mem.lastProgressTimer += safeDt;

    // Check finish zone arrival (horizontal radius with bounded vertical window)
    const finHoriz = Math.hypot(course.finishPos.x - out.x, course.finishPos.z - out.z);
    const finVert = Math.abs(course.finishPos.y - out.y);
    const finDist3D = Math.hypot(finHoriz, finVert);
    const wpGateMet = mem.wpIndex >= Math.max(0, totalWaypoints - 1);
    if ((wpGateMet && finHoriz <= finishRadius && finVert <= 6.0) || finDist3D <= finishRadius) {
      completed = true;
      break;
    }

    // Dead-end / abyss guard
    if (out.y < lowestDatumY - 45) {
      deadEndDetected = true;
      failureReason = `Fell below course floor (y=${out.y.toFixed(2)}, minDatum=${lowestDatumY.toFixed(2)})`;
      break;
    }
    if (mem.anchorTimer > 4.5 && state.mode !== 'vine_swing') {
      deadEndDetected = true;
      failureReason = `Stalled within 1.8m for ${mem.anchorTimer.toFixed(2)}s near (${out.x.toFixed(1)}, ${out.y.toFixed(1)}, ${out.z.toFixed(1)}) at wp ${mem.wpIndex}/${totalWaypoints}`;
      break;
    }
  }

  const distanceToFinishM = Math.hypot(
    course.finishPos.x - state.x,
    course.finishPos.y - state.y,
    course.finishPos.z - state.z,
  );

  if (!completed && !failureReason) {
    failureReason = `Timeout at ${elapsedTimeSec.toFixed(2)}s (wp ${mem.wpIndex}/${totalWaypoints}, distToFinish=${distanceToFinishM.toFixed(1)}m)`;
  }

  return {
    courseId: course.id,
    world: course.world,
    biome: course.biome,
    completed,
    completionTimeSec: completed ? elapsedTimeSec : safeMaxTime,
    elapsedTimeSec,
    stepsExecuted,
    waypointsReached: mem.wpIndex,
    totalWaypoints,
    finalPos: { x: state.x, y: state.y, z: state.z },
    distanceToFinishM,
    distanceTraveledM,
    peakHorizSpeedMs,
    peakFlowSpeedMs,
    peakFlowLevel,
    maxFlowChainCount,
    maxChainRank: Math.min(MAX_CHAIN_RANK, maxFlowChainCount),
    distinctVerbs,
    verbCounts,
    rollCount,
    stumbleCount,
    hadNaN,
    deadEndDetected,
    failureReason,
    audit,
  };
}

/** Format a compact multi-line verification report across all Runnerbot results. */
export function formatRunnerbotSummary(results: readonly RunnerbotResult[]): string {
  const lines: string[] = [
    'world | lengthM | pieces | timeSec | peakFlowMs | maxRank | chainCnt | verbs | status',
  ];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const status = r.completed && r.audit.passed && !r.hadNaN && !r.deadEndDetected
      ? 'PASS'
      : `FAIL(${r.failureReason ?? 'audit'})`;
    lines.push(
      `${r.world} | ${r.audit.lengthM.toFixed(1)} | ${r.audit.pieceCount} | ${r.completionTimeSec.toFixed(2)} | ${r.peakFlowSpeedMs.toFixed(2)} | ${r.maxChainRank} | ${r.maxFlowChainCount} | ${r.distinctVerbs.join(',')} | ${status}`,
    );
  }
  return lines.join('\n');
}
