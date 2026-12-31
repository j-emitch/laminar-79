import type { ClimateConfig } from '../sim/climate';
import { clamp, lerp, smoothstep, type Vec3 } from '../sim/math';
import { REGION_RADIUS } from '../sim/passage';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import {
  createEmptySurfaceSample,
  type SpeederControlInput,
  type SurfaceMaterialSample,
  type WindsurfState,
} from '../sim/vehicleMode';
import type { LandingDockDef } from '../sim/surface/shoreDocksData';
import { sampleSurfaceMaterial, speederFloorY } from '../sim/surface/surfacePhysicsData';
import {
  createEmptyWaterSample,
  sampleWaterSurface,
  type WaterSurfaceSample,
} from '../sim/surface/waterWavesData';

/**
 * Step context passed to `stepWindsurfDynamics` each physics tick.
 * Optional `surfOut` and `waterOut` buffers let callers supply reusable
 * scratch samples (otherwise module-level zero-GC scratch structs are used).
 */
export interface WindsurfStepContext {
  biome: TerrainBiomeId;
  terrain: TerrainField;
  climate: ClimateConfig;
  docks: readonly LandingDockDef[];
  gravityY?: number;
  baseWind?: Vec3;
  surfOut?: SurfaceMaterialSample;
  waterOut?: WaterSurfaceSample;
}

interface WindsurfAuxState {
  initialized: boolean;
  wasFoiling: boolean;
  wasOverWater: boolean;
  wasOnRamp: boolean;
  lastRampBoost: number;
  peakRampBoost: number;
  lastRampId: string;
  prevWaterSlope: number;
  prevAppWindAngle: number;
  prevSurfaceY: number;
  prevHeadingRad: number;
  jibeTurnAccum: number;
  jibeTurnSign: number;
  jibeCooldown: number;
  landCarveAccum: number;
  landCarveCooldown: number;
  foilLiftCooldown: number;
  crestAirCooldown: number;
  shoreTrickCooldown: number;
  rampCooldown: number;
  airLaunchArmed: boolean;
  lastTrickSide: number;
}

// --- Physics & Tuning Constants ---
const DEFAULT_GRAVITY = 9.81;
const TWO_PI = Math.PI * 2;
const MAX_STEP_DT = 0.05;

const FOIL_ENGAGE_SPEED = 14.0;
const FOIL_DISENGAGE_SPEED = 10.8;
const FOIL_MAX_HEIGHT_M = 0.85;
const FOIL_MIN_HEIGHT_M = 0.58;
const HULL_WATER_CLEARANCE_M = 0.14;
const LAND_SKATE_CLEARANCE_M = 0.18;
const MIN_CLEARANCE_FLOOR_M = 0.10;
const FOIL_FULL_WATER_DEPTH_M = 0.85;

const MAX_SAIL_ANGLE_RAD = 1.32;
const MAX_APP_WIND_SPEED = 72.0;
const SAIL_ACCEL_SCALE = 0.042;
const SAIL_TWIST_SPEED_CAP = 30.0;
const UPWIND_ASSIST_ACCEL = 10.6;
const BOOST_THRUST_ACCEL = 13.5;
const SOFT_MAX_SPEED_CRUISE = 57.5;
const SOFT_MAX_SPEED_BOOST = 62.5;

// Water displacement drag vs active hydrofoil drag (~66% drag reduction when foiling)
const WATER_DISPLACEMENT_QUAD_DRAG = 0.0112;
const WATER_FOIL_QUAD_DRAG = 0.0038;
const AERO_BODY_QUAD_DRAG = 0.00055;

const REGION_SOFT_MARGIN_M = 360.0;
const REGION_SOFT_ACCEL_LIMIT = 48.0;
const TRICK_COMBO_WINDOW_SEC = 4.2;
const MAX_TRICK_COMBO = 5;

// Zero-GC reusable scratch buffers for callers omitting `surfOut` / `waterOut`.
const _defaultSurfScratch: SurfaceMaterialSample = createEmptySurfaceSample();
const _defaultWaterScratch: WaterSurfaceSample = createEmptyWaterSample();

// Per-state auxiliary tracking (allocated once in `createWindsurfState`, zero GC per step).
const _auxMap = new WeakMap<WindsurfState, WindsurfAuxState>();

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function wrapAngleRad(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  let a = (angle + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

function createAuxState(): WindsurfAuxState {
  return {
    initialized: false,
    wasFoiling: false,
    wasOverWater: true,
    wasOnRamp: false,
    lastRampBoost: 0,
    peakRampBoost: 0,
    lastRampId: '',
    prevWaterSlope: 0,
    prevAppWindAngle: 0,
    prevSurfaceY: 0,
    prevHeadingRad: 0,
    jibeTurnAccum: 0,
    jibeTurnSign: 0,
    jibeCooldown: 0,
    landCarveAccum: 0,
    landCarveCooldown: 0,
    foilLiftCooldown: 0,
    crestAirCooldown: 0,
    shoreTrickCooldown: 0,
    rampCooldown: 0,
    airLaunchArmed: false,
    lastTrickSide: 1,
  };
}

function getAuxState(state: WindsurfState): WindsurfAuxState {
  let aux = _auxMap.get(state);
  if (aux === undefined) {
    aux = createAuxState();
    _auxMap.set(state, aux);
  }
  return aux;
}

/** A wall redirect is external motion, so exclude it from jibe input. */
export function redirectWindsurf(state: WindsurfState, turn: number): void {
  state.headingRad = wrapAngleRad(state.headingRad + turn);
  getAuxState(state).prevHeadingRad = state.headingRad;
}

function triggerTrick(
  state: WindsurfState,
  label: string,
  boostReward: number
): void {
  if (state.trickTriggeredThisTick) return;
  state.trickTriggeredThisTick = true;
  state.trickLabel = label;
  state.trickCombo =
    state.trickTimer > 0 ? Math.min(MAX_TRICK_COMBO, state.trickCombo + 1) : 1;
  state.trickTimer = TRICK_COMBO_WINDOW_SEC;
  state.boostCharge = clamp(state.boostCharge + boostReward, 0, 1);
}

/**
 * Create a clean amphibious hydro-foil / mag-skate windsurf speeder state.
 * Heading follows Three.js convention (`rotation.y = headingRad`, local bow `-Z`).
 */
export function createWindsurfState(
  pos?: Vec3,
  headingRad = 0
): WindsurfState {
  const px = pos !== undefined ? finiteOr(pos.x, 0) : 0;
  const py = pos !== undefined ? finiteOr(pos.y, 0) : 0;
  const pz = pos !== undefined ? finiteOr(pos.z, 0) : 0;
  const heading = wrapAngleRad(headingRad);

  const state: WindsurfState = {
    pos: { x: px, y: py, z: pz },
    vel: { x: 0, y: 0, z: 0 },
    headingRad: heading,
    heelRad: 0,
    pitchRad: 0,
    sailAngleRad: 0.25,
    apparentWindSpeed: 0,
    apparentWindAngleRad: 0,
    foiling: false,
    foilHeightM: 0,
    foilDeploy: 1,
    landSkateDeploy: 0,
    clearanceM: 0,
    waveSlope: 0,
    airtimeSec: 0,
    jibing: false,
    jibeTimer: 0,
    trickCombo: 0,
    trickTimer: 0,
    trickLabel: '',
    trickTriggeredThisTick: false,
    surfaceKind: 'water',
    isOverWater: true,
    shoreBlend: 1,
    boostCharge: 0.75,
    boostLevel: 0,
    active: true,
    sprayIntensity: 0,
  };

  _auxMap.set(state, createAuxState());
  return state;
}

/**
 * Advance the amphibious Hydro-Foil / Mag-Skate windsurfing speeder strictly in place.
 * Zero heap allocations per physics tick when initialized via `createWindsurfState`.
 *
 * Frame conventions (aligned with `windsurfModel.ts`):
 * - Nose points along local `-Z` (`fwd = (-sin(heading), 0, -cos(heading))`).
 * - Starboard/right points along local `+X` (`right = (cos(heading), 0, -sin(heading))`).
 * - Pressing `left` increases `headingRad` (CCW around +Y).
 * - `apparentWindAngleRad = atan2(awRight, awStern)` (`0` headwind, `+PI/2` port wind, `±PI` tailwind).
 * - `sailAngleRad > 0` swings the boom/clew toward starboard (`+X`).
 */
export function stepWindsurfDynamics(
  state: WindsurfState,
  input: SpeederControlInput,
  ctx: WindsurfStepContext,
  dt: number,
  simTime: number
): WindsurfState {
  const aux = getAuxState(state);

  // Reset per-tick edge event flag immediately.
  state.trickTriggeredThisTick = false;

  // Sanitize timing and core kinematics before integrating.
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_STEP_DT) : 0;
  const safeTime = finiteOr(simTime, 0);
  const gravity =
    ctx.gravityY !== undefined && Number.isFinite(ctx.gravityY) && ctx.gravityY > 0
      ? ctx.gravityY
      : DEFAULT_GRAVITY;

  let px = finiteOr(state.pos.x, 0);
  let py = finiteOr(state.pos.y, 0);
  let pz = finiteOr(state.pos.z, 0);
  let vx = finiteOr(state.vel.x, 0);
  let vy = finiteOr(state.vel.y, 0);
  let vz = finiteOr(state.vel.z, 0);
  let heading = wrapAngleRad(state.headingRad);
  let heel = clamp(finiteOr(state.heelRad, 0), -0.82, 0.82);
  let pitch = clamp(finiteOr(state.pitchRad, 0), -0.62, 0.62);
  let sailAngle = clamp(finiteOr(state.sailAngleRad, 0), -MAX_SAIL_ANGLE_RAD, MAX_SAIL_ANGLE_RAD);
  let foilDeploy = clamp(finiteOr(state.foilDeploy, 0), 0, 1);
  let landSkateDeploy = clamp(finiteOr(state.landSkateDeploy, 1), 0, 1);
  let foilHeightM = clamp(finiteOr(state.foilHeightM, 0), 0, FOIL_MAX_HEIGHT_M + 0.15);
  let airtimeSec = Math.max(0, finiteOr(state.airtimeSec, 0));
  let jibeTimer = Math.max(0, finiteOr(state.jibeTimer, 0));
  let trickTimer = Math.max(0, finiteOr(state.trickTimer, 0));
  let boostCharge = clamp(finiteOr(state.boostCharge, 0), 0, 1);
  let boostLevel = clamp(finiteOr(state.boostLevel, 0), 0, 1);
  let sprayIntensity = clamp(finiteOr(state.sprayIntensity, 0), 0, 1);

  // 1. Sample unified amphibious surface & wind/wave field (zero GC).
  const surf = sampleSurfaceMaterial(
    ctx.biome,
    ctx.terrain,
    ctx.climate,
    ctx.docks,
    px,
    pz,
    safeTime,
    ctx.surfOut ?? _defaultSurfScratch
  );

  const hasWater = surf.waterHeight > -900;
  const terrainWaterDatum = ctx.terrain.waterHeightAt(px, pz);
  const baseWaterDatum =
    Number.isFinite(terrainWaterDatum) && terrainWaterDatum > -900
      ? terrainWaterDatum
      : Number.isFinite(ctx.climate.waterLevel) && ctx.climate.waterLevel > -900
        ? ctx.climate.waterLevel
        : 0;

  // Always evaluate waterWaves to guarantee a coherent, non-zero sailing breeze on dry worlds too.
  const water = sampleWaterSurface(
    ctx.biome,
    baseWaterDatum,
    px,
    pz,
    safeTime,
    ctx.baseWind,
    ctx.waterOut ?? _defaultWaterScratch,
    ctx.terrain
  );

  const effectiveY = speederFloorY(ctx.terrain, px, pz, finiteOr(surf.effectiveSurfaceY, 0));
  const isDock = surf.kind === 'dock';
  const onWaterSurface = hasWater && surf.isOverWater && !isDock;
  const waterDepth = hasWater ? surf.waterHeight - surf.groundHeight : -999;

  // Snap convertible hull & height cleanly on first tick to prevent spawn pops or false transitions.
  if (!aux.initialized) {
    const initTargetFoil = onWaterSurface
      ? smoothstep(0.0, FOIL_FULL_WATER_DEPTH_M, Math.max(0, waterDepth))
      : 0.0;
    foilDeploy = initTargetFoil;
    landSkateDeploy = 1.0 - initTargetFoil;
    foilHeightM = 0;
    const minSpawnClear = onWaterSurface ? HULL_WATER_CLEARANCE_M : LAND_SKATE_CLEARANCE_M;
    if (py < effectiveY + minSpawnClear || Math.abs(py) < 0.001) {
      py = effectiveY + minSpawnClear;
    }
    aux.initialized = true;
    aux.wasFoiling = false;
    aux.wasOverWater = onWaterSurface;
    aux.wasOnRamp = surf.isRamp;
    aux.lastRampBoost = surf.rampBoost;
    aux.lastRampId = surf.rampId;
    aux.prevWaterSlope = onWaterSurface ? water.waveSlope : 0;
    aux.prevSurfaceY = effectiveY;
    aux.prevHeadingRad = heading;
  }

  // Write live surface metadata early.
  state.surfaceKind = surf.kind;
  state.isOverWater = onWaterSurface;
  state.shoreBlend = clamp(finiteOr(surf.shoreTransitionBlend, 0), 0, 1);

  if (safeDt <= 1e-6) {
    state.pos.x = px;
    state.pos.y = py;
    state.pos.z = pz;
    state.vel.x = vx;
    state.vel.y = vy;
    state.vel.z = vz;
    state.headingRad = heading;
    state.foilDeploy = foilDeploy;
    state.landSkateDeploy = landSkateDeploy;
    state.foilHeightM = foilHeightM;
    state.clearanceM = Math.max(0, state.pos.y - effectiveY);
    state.waveSlope = onWaterSurface
      ? finiteOr(water.waveSlope, 0)
      : Math.hypot(surf.normal.x, surf.normal.z) / Math.max(0.25, surf.normal.y);
    return state;
  }

  // Decay auxiliary cooldowns.
  aux.jibeCooldown = Math.max(0, aux.jibeCooldown - safeDt);
  aux.landCarveCooldown = Math.max(0, aux.landCarveCooldown - safeDt);
  aux.foilLiftCooldown = Math.max(0, aux.foilLiftCooldown - safeDt);
  aux.crestAirCooldown = Math.max(0, aux.crestAirCooldown - safeDt);
  aux.shoreTrickCooldown = Math.max(0, aux.shoreTrickCooldown - safeDt);
  aux.rampCooldown = Math.max(0, aux.rampCooldown - safeDt);

  if (jibeTimer > 0) {
    jibeTimer = Math.max(0, jibeTimer - safeDt);
  }
  if (trickTimer > 0) {
    trickTimer = Math.max(0, trickTimer - safeDt);
    if (trickTimer === 0) {
      state.trickCombo = 0;
      state.trickLabel = '';
    }
  }

  // 2. Convertible Hydro-Foil / Mag-Skate hull deployment.
  //    Retracts flush to 0.0 over all land surfaces & docks so the strut never clips solid ground;
  //    extends smoothly to 1.0 over navigable water (`waterDepth >= 0.85 m`).
  const targetFoil = onWaterSurface
    ? smoothstep(0.0, FOIL_FULL_WATER_DEPTH_M, Math.max(0, waterDepth))
    : 0.0;
  const deployAlpha = 1.0 - Math.exp(-safeDt * 9.5);
  foilDeploy = lerp(foilDeploy, targetFoil, deployAlpha);
  if (Math.abs(targetFoil - foilDeploy) < 0.002) foilDeploy = targetFoil;
  foilDeploy = clamp(foilDeploy, 0, 1);
  landSkateDeploy = clamp(1.0 - foilDeploy, 0, 1);

  // 3. Steering, carving yaw rate & heading basis vectors.
  const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
  const horizSpeedPre = Math.hypot(vx, vz);

  // Responsive carving turn rate — agile even when starting, crisp wide high-G arcs at 45+ m/s.
  const speedTurnScale = lerp(1.05, 0.72, smoothstep(14.0, 56.0, horizSpeedPre));
  const surfaceCarveBonus = onWaterSurface
    ? state.foiling
      ? 1.18
      : 0.96
    : lerp(0.86, 1.16, clamp(surf.carveGrip, 0, 1));
  const jibeYawBoost = input.trick && horizSpeedPre > 12 ? 1.28 : 1.0;
  const targetYawRate = steerInput * 1.98 * speedTurnScale * surfaceCarveBonus * jibeYawBoost;
  const yawRate = targetYawRate;
  heading = wrapAngleRad(heading + yawRate * safeDt);

  const sinH = Math.sin(heading);
  const cosH = Math.cos(heading);
  const fwdX = -sinH;
  const fwdZ = -cosH;
  const rightX = cosH;
  const rightZ = -sinH;
  const sternX = sinH;
  const sternZ = cosH;

  const vFwd = vx * fwdX + vz * fwdZ;
  const vRight = vx * rightX + vz * rightZ;

  // 4. Apparent Wind & Cambered Wing-Sail Lift/Drag Polar.
  const windX = finiteOr(water.windVec.x, 8.0);
  const windZ = finiteOr(water.windVec.z, 4.0);
  const trueWindSpeed = Math.hypot(windX, windZ);

  const awX = windX - vx;
  const awZ = windZ - vz;
  const rawAwSpeed = Math.hypot(awX, awZ);
  const awSpeed = clamp(rawAwSpeed, 0, MAX_APP_WIND_SPEED);

  const awRight = awX * rightX + awZ * rightZ;
  const awStern = awX * sternX + awZ * sternZ;
  const awAngle = rawAwSpeed > 0.05 ? Math.atan2(awRight, awStern) : aux.prevAppWindAngle;

  // Determine sail trim factor from player controls:
  // `back` eases out / feathers to dump gusts; `forward` & `jumpOrSheet` sheet in tight for max drive.
  let sheetFactor = 0.68;
  if (input.back) {
    sheetFactor = 0.0;
  } else if (input.jumpOrSheet && input.forward) {
    sheetFactor = 1.08;
  } else if (input.jumpOrSheet) {
    sheetFactor = 1.0;
  } else if (input.forward) {
    sheetFactor = 0.90;
  }

  // Smooth side selection prevents flapping dead head-on or dead downwind.
  const awSign = awAngle >= 0 ? 1 : -1;
  const absAw = Math.abs(awAngle);
  const sideSmooth = Math.abs(awAngle) < 0.08 ? aux.lastTrickSide : awSign;
  aux.lastTrickSide = sideSmooth;

  let targetSailAngle = 0;
  if (input.back) {
    // Feather directly downwind with zero angle of attack to dump power safely.
    targetSailAngle = clamp(awAngle, -MAX_SAIL_ANGLE_RAD, MAX_SAIL_ANGLE_RAD);
  } else if (absAw > 2.35) {
    // Deep broad reach / downwind run: barn-door the wing-sail out to catch wind cleanly.
    targetSailAngle = sideSmooth * MAX_SAIL_ANGLE_RAD;
  } else {
    // Trim sail to maintain optimal cambered wing AoA (~13°..21° depending on apparent angle).
    const optAoA = lerp(0.22, 0.34, smoothstep(0.35, 1.55, absAw)) * clamp(sheetFactor, 0.4, 1.08);
    targetSailAngle = clamp(
      awAngle - sideSmooth * optAoA,
      -MAX_SAIL_ANGLE_RAD,
      MAX_SAIL_ANGLE_RAD
    );
  }

  // Faster whip across centerline during jibes or manual trick flare.
  const sailSlewRate = jibeTimer > 0 || input.trick ? 11.5 : 6.2;
  sailAngle = lerp(sailAngle, targetSailAngle, 1.0 - Math.exp(-safeDt * sailSlewRate));
  sailAngle = clamp(sailAngle, -MAX_SAIL_ANGLE_RAD, MAX_SAIL_ANGLE_RAD);

  // Angle of attack between apparent downwind vector and sail chord (+Z aft at sailAngle = 0).
  const alpha = wrapAngleRad(awAngle - sailAngle);
  const aAbs = Math.abs(alpha);
  const aSign = alpha >= 0 ? 1 : -1;

  // High-aspect cambered wing-sail polar (L/D ~ 4.8..5.5 in peak attached reach).
  const stallBlend = smoothstep(0.28, 0.72, aAbs);
  const clAttached = 1.72 * Math.sin(Math.min(aAbs, 0.55) * (Math.PI / 0.76));
  const clPlate = 0.92 * Math.sin(2.0 * Math.min(aAbs, Math.PI * 0.5));
  const postPeakFade = aAbs < Math.PI * 0.55 ? 1.0 : 0.28;
  const clMag = Math.max(0, lerp(clAttached, clPlate, stallBlend) * postPeakFade);
  const clSigned = aSign * clMag * (input.back ? 0.12 : 1.0);
  const sinA = Math.sin(aAbs);
  const cd = (0.052 + 0.072 * clMag * clMag + 1.15 * sinA * sinA) * (input.back ? 0.35 : 1.0);

  // Unit apparent downwind direction in local (right=+X, stern=+Z) frame.
  const invAw = rawAwSpeed > 0.05 ? 1.0 / rawAwSpeed : 0.0;
  const dR = awRight * invAw;
  const dS = awStern * invAw;

  // Lift vector perpendicular to V_app: (lR, lS) = (dS, -dR) for alpha > 0 -> fwd = -lS = +dR!
  const sailPowerTrim = input.back ? 0.2 : lerp(0.84, 1.24, clamp(sheetFactor, 0, 1.08));
  const qEff = awSpeed * Math.min(awSpeed, SAIL_TWIST_SPEED_CAP) * 0.85;
  const sailFwdCoeff = dR * clSigned - dS * cd;
  const sailRightCoeff = dS * clSigned + dR * cd;

  let accelFwd = qEff * sailFwdCoeff * SAIL_ACCEL_SCALE * sailPowerTrim;
  // Mild lateral heeling push from sail (most resisted cleanly by hydrofoil / mag-skate keel).
  let accelRight = qEff * sailRightCoeff * SAIL_ACCEL_SCALE * 0.16;

  // Auxiliary ducted sail-fan / mag-thrust assist when pointing dead into the wind ("in irons")
  // or when apparent wind drops low on a pure downwind run, so players never stall out.
  const trueWindFwd = windX * fwdX + windZ * fwdZ;
  const intoWindFrac =
    trueWindSpeed > 0.2
      ? 1.0 - smoothstep(-0.78, -0.18, trueWindFwd / trueWindSpeed)
      : 0.0;
  const lowAwFrac = 1.0 - smoothstep(4.5, 11.5, awSpeed);
  const driveHeld = input.forward || input.jumpOrSheet;
  const assistBase = driveHeld ? Math.max(intoWindFrac, lowAwFrac * 0.92, 0.38) : intoWindFrac * 0.34;
  if (!input.back && assistBase > 0.01) {
    // Taper assist gently past ~24 m/s so sailing across/off the wind always feels clearly fastest.
    const assistTaper = 1.0 - smoothstep(14.0, 29.0, Math.max(0, vFwd));
    const upwindAssist = UPWIND_ASSIST_ACCEL * assistBase * (0.28 + 0.72 * assistTaper);
    accelFwd += upwindAssist;
  }

  // Braking & carving deceleration when `back` is held.
  if (input.back) {
    accelFwd -= Math.sign(vFwd) * Math.min(Math.abs(vFwd) * 1.15, 16.5);
  }

  // 5. Wing-Sail Boost Thruster & Charge Loop.
  const wantsBoost = input.boost && boostCharge > 0.015;
  const targetBoost = wantsBoost ? 1.0 : 0.0;
  const boostBlend = 1.0 - Math.exp(-safeDt * (wantsBoost ? 10.0 : 7.5));
  boostLevel = lerp(boostLevel, targetBoost, boostBlend);
  if (boostLevel < 0.002 && !wantsBoost) boostLevel = 0;

  if (wantsBoost) {
    boostCharge = Math.max(0, boostCharge - safeDt * 0.33);
    accelFwd += boostLevel * BOOST_THRUST_ACCEL;
  } else {
    let regenRate = 0.055;
    if (state.foiling) regenRate += 0.16;
    if (Math.abs(steerInput) > 0 && horizSpeedPre > 12) regenRate += 0.17;
    if (airtimeSec > 0.1) regenRate += 0.10;
    boostCharge = Math.min(1.0, boostCharge + safeDt * regenRate);
  }

  // 6. Airborne detection & vertical dynamics.
  const rideClearance = onWaterSurface
    ? HULL_WATER_CLEARANCE_M + foilHeightM
    : LAND_SKATE_CLEARANCE_M;
  const targetRideY = effectiveY + rideClearance;
  const heightAboveRide = py - targetRideY;

  const isAirborne = heightAboveRide > 0.48 || (airtimeSec > 0.04 && heightAboveRide > 0.22);

  // 7. Surface Physics: Water (Hydrofoil/Swell) vs All 8 Land/Dock Surfaces (Mag-Skate).
  const slopeNormalY = Math.max(0.25, finiteOr(surf.normal.y, 1));
  const surfaceSlopeVal = onWaterSurface
    ? finiteOr(water.waveSlope, 0)
    : Math.hypot(surf.normal.x, surf.normal.z) / slopeNormalY;
  state.waveSlope = surfaceSlopeVal;

  let lateralKeelGrip = 0;
  let quadDragCoeff = AERO_BODY_QUAD_DRAG;
  let linearDrag = 0.06;

  if (onWaterSurface) {
    // Hydrofoil drag reduction (~66% slash at full flight height).
    const foilLiftFrac = state.foiling
      ? clamp(foilHeightM / FOIL_MAX_HEIGHT_M, 0, 1) * foilDeploy
      : 0;
    const hullWaterDrag = lerp(
      WATER_DISPLACEMENT_QUAD_DRAG,
      WATER_FOIL_QUAD_DRAG,
      foilLiftFrac
    );
    quadDragCoeff += isAirborne ? AERO_BODY_QUAD_DRAG * 0.5 : hullWaterDrag;
    linearDrag = state.foiling ? 0.045 : 0.14;
    // Crisp underwater foil strut / fin keel cancels leeway into carving drive.
    lateralKeelGrip = isAirborne ? 0.7 : state.foiling ? 6.8 : 4.6;

    if (!isAirborne) {
      // Climbing swells / accelerating down wave faces via wave normal gravity projection.
      const waveSurfScale = state.foiling ? 0.85 : 1.0;
      const gSlopeX = gravity * water.normal.x * waveSurfScale;
      const gSlopeZ = gravity * water.normal.z * waveSurfScale;
      accelFwd += gSlopeX * fwdX + gSlopeZ * fwdZ;
      accelRight += gSlopeX * rightX + gSlopeZ * rightZ;

      // Subtle Lagrangian orbital wave-particle carry (stronger when displacing).
      const orbGain = state.foiling ? 0.18 : 0.36;
      accelFwd += (water.orbitalVel.x * fwdX + water.orbitalVel.z * fwdZ) * orbGain;
      accelRight += (water.orbitalVel.x * rightX + water.orbitalVel.z * rightZ) * orbGain;
    }
  } else {
    // Mag-Skate all-surface land/dock tuning across snow, sand, obsidian, ice, grass, rock, salt, dock.
    const surfDrag = clamp(finiteOr(surf.dragCoeff, 0.018), 0.006, 0.045);
    const surfFriction = clamp(finiteOr(surf.friction, 0.25), 0.05, 0.6);
    const surfGrip = clamp(finiteOr(surf.carveGrip, 0.8), 0.4, 1.05);

    // Keep land-sailing exhilarating across all 8 surfaces (sand still playful, salt/ice blazing fast!).
    quadDragCoeff += isAirborne
      ? AERO_BODY_QUAD_DRAG * 0.5
      : 0.0020 + surfDrag * 0.068;
    linearDrag = isAirborne ? 0.02 : 0.035 + surfFriction * 0.13;

    // Slight thermal lift speed bonus on obsidian caldera glass!
    if (surf.kind === 'obsidian' && !isAirborne && !input.back && horizSpeedPre > 6) {
      accelFwd += 2.2;
    }
    // High-grip Bonneville salt & ice glide bonus.
    if ((surf.kind === 'salt' || surf.kind === 'ice') && !isAirborne && !input.back && horizSpeedPre > 8) {
      accelFwd += 2.0;
    }
    // Soft compensating push on deep sand so dunes stay surfable and fast, never stalling.
    if (surf.kind === 'sand' && !isAirborne && !input.back) {
      accelFwd += 1.25;
    }

    // Magnetic carving runners provide crisp lateral keel lift resisting leeway on ALL land surfaces.
    lateralKeelGrip = isAirborne ? 0.6 : 4.2 + surfGrip * 4.4;

    if (!isAirborne) {
      // Natural terrain & ramp downhill acceleration / uphill resistance (capped gently to prevent beach-blocking).
      const gSlopeX = gravity * surf.normal.x * 0.72;
      const gSlopeZ = gravity * surf.normal.z * 0.72;
      accelFwd += clamp(gSlopeX * fwdX + gSlopeZ * fwdZ, -6.5, 9.5);
      accelRight += clamp(gSlopeX * rightX + gSlopeZ * rightZ, -4.5, 4.5);
    }
  }

  // Forward drag + soft top-speed governor so speeds sit exhilaratingly in 35..58 m/s (boost up to ~66 m/s).
  const speedCap = wantsBoost ? SOFT_MAX_SPEED_BOOST : SOFT_MAX_SPEED_CRUISE;
  const overCap = Math.max(0, Math.abs(vFwd) - speedCap);
  const govDrag = overCap * overCap * 0.14 + overCap * 1.4;
  const fwdDrag = vFwd * (linearDrag + Math.abs(vFwd) * quadDragCoeff) + Math.sign(vFwd) * govDrag;
  accelFwd -= fwdDrag;

  // Jibe slingshot retention: preserve carve energy smoothly when whipping through turns.
  const jibeDragEase = jibeTimer > 0 ? 0.35 : 1.0;
  let nextVFwd = vFwd + accelFwd * safeDt;
  // Redirect a portion of scrubbed leeway velocity cleanly into forward carving drive!
  const keelDecay = Math.exp(-lateralKeelGrip * safeDt);
  const rawNextVRight = vRight + accelRight * safeDt * jibeDragEase;
  const nextVRight = rawNextVRight * keelDecay;
  const leewayRedirect = (Math.abs(rawNextVRight) - Math.abs(nextVRight)) * (onWaterSurface && state.foiling ? 0.28 : 0.20);
  if (nextVFwd >= 0 && !input.back) {
    nextVFwd += Math.max(0, leewayRedirect);
  }

  // Convert local velocity back to world XZ.
  vx = nextVFwd * fwdX + nextVRight * rightX;
  vz = nextVFwd * fwdZ + nextVRight * rightZ;

  // 8. Soft containment within REGION_RADIUS (6400 m).
  const radialDist = Math.hypot(px, pz);
  const softStartR = REGION_RADIUS - REGION_SOFT_MARGIN_M;
  if (radialDist > softStartR && radialDist > 1e-4) {
    const nxOut = px / radialDist;
    const nzOut = pz / radialDist;
    const penetration = clamp((radialDist - softStartR) / REGION_SOFT_MARGIN_M, 0, 1);
    const vOut = vx * nxOut + vz * nzOut;
    if (vOut > 0) {
      const pull = Math.min(REGION_SOFT_ACCEL_LIMIT, 18.0 + penetration * 45.0);
      vx -= nxOut * pull * safeDt;
      vz -= nzOut * pull * safeDt;
    }
    // Gentle inward centering push even if nearly tangent near the rim.
    vx -= nxOut * penetration * 8.0 * safeDt;
    vz -= nzOut * penetration * 8.0 * safeDt;
  }

  // Integrate horizontal position.
  px += vx * safeDt;
  pz += vz * safeDt;

  // Hard rim safety clamp at REGION_RADIUS.
  const newRadial = Math.hypot(px, pz);
  if (newRadial >= REGION_RADIUS && newRadial > 1e-4) {
    const nxOut = px / newRadial;
    const nzOut = pz / newRadial;
    px = nxOut * REGION_RADIUS;
    pz = nzOut * REGION_RADIUS;
    const vOut = vx * nxOut + vz * nzOut;
    if (vOut > 0) {
      vx -= nxOut * vOut;
      vz -= nzOut * vOut;
    }
  }

  const postHorizSpeed = Math.hypot(vx, vz);

  // 9. Hydrofoil Lift-Off hysteresis state machine.
  const prevFoiling = state.foiling;
  if (!onWaterSurface || foilDeploy < 0.55) {
    state.foiling = false;
  } else if (!state.foiling && postHorizSpeed >= FOIL_ENGAGE_SPEED && foilDeploy >= 0.65) {
    state.foiling = true;
  } else if (state.foiling && postHorizSpeed < FOIL_DISENGAGE_SPEED) {
    state.foiling = false;
  }

  // Smooth foil height elevation above wave chop (reaches 0.85 m cleanly at speed).
  const targetFoilH =
    state.foiling && onWaterSurface
      ? lerp(
          FOIL_MIN_HEIGHT_M,
          FOIL_MAX_HEIGHT_M,
          smoothstep(FOIL_ENGAGE_SPEED, 28.0, postHorizSpeed)
        )
      : 0.0;
  const foilHeightRate = state.foiling ? 6.5 : 8.5;
  foilHeightM = lerp(foilHeightM, targetFoilH, 1.0 - Math.exp(-safeDt * foilHeightRate));
  if (Math.abs(targetFoilH - foilHeightM) < 0.004) foilHeightM = targetFoilH;
  foilHeightM = clamp(foilHeightM, 0, FOIL_MAX_HEIGHT_M);

  // 10. Vertical Integration, Ramp Launch, Wave-Crest Air & Anti-Sink Guarantee.
  const surfAfter = sampleSurfaceMaterial(
    ctx.biome,
    ctx.terrain,
    ctx.climate,
    ctx.docks,
    px,
    pz,
    safeTime,
    ctx.surfOut ?? _defaultSurfScratch
  );
  const effectiveAfterY = speederFloorY(ctx.terrain, px, pz, finiteOr(surfAfter.effectiveSurfaceY, effectiveY));
  const onWaterAfter =
    surfAfter.waterHeight > -900 && surfAfter.isOverWater && surfAfter.kind !== 'dock';
  const rideClearAfter = onWaterAfter
    ? HULL_WATER_CLEARANCE_M + foilHeightM
    : LAND_SKATE_CLEARANCE_M;
  const targetYAfter = effectiveAfterY + rideClearAfter;
  const minFloorY = effectiveAfterY + MIN_CLEARANCE_FLOOR_M;

  // Detect ground ramp kicker crest or lip exit (`groundRamps.ts` tapers boostWeight past t=0.82..0.89).
  const curRampBoost = surfAfter.isRamp ? Math.max(0, finiteOr(surfAfter.rampBoost, 0)) : 0;
  const crossedRampCrest =
    aux.wasOnRamp &&
    aux.peakRampBoost > 0.12 &&
    curRampBoost < aux.lastRampBoost - 0.035 &&
    postHorizSpeed > 11.0;
  const leftRampLip =
    aux.wasOnRamp &&
    !surfAfter.isRamp &&
    aux.peakRampBoost > 0.12 &&
    postHorizSpeed > 11.0;

  if ((crossedRampCrest || leftRampLip) && aux.rampCooldown <= 0) {
    const lipBoostVy = Math.max(
      vy,
      postHorizSpeed * (0.20 + aux.peakRampBoost * 0.22) + (input.jumpOrSheet ? 3.2 : 0.8)
    );
    vy = Math.max(vy, clamp(lipBoostVy, 4.5, 18.0));
    aux.airLaunchArmed = true;
    aux.peakRampBoost = 0;
    triggerTrick(state, 'RAMP AIR', 0.20);
    aux.rampCooldown = 1.6;
  } else if (
    onWaterAfter &&
    !isAirborne &&
    postHorizSpeed > 17.0 &&
    aux.crestAirCooldown <= 0
  ) {
    // Wave-crest launch when ripping over a steep peaking crest (or pressing jumpOrSheet on crest!).
    const crossingPeak =
      water.crestFactor > 0.62 &&
      water.waveSlope > 0.11 &&
      (water.waveSlope < aux.prevWaterSlope - 0.008 || (input.jumpOrSheet && water.crestFactor > 0.56));
    if (crossingPeak) {
      const crestPop =
        clamp(postHorizSpeed * 0.16 * water.crestFactor + water.waveSlope * 10.0, 4.2, 11.5) +
        (input.jumpOrSheet ? 2.4 : 0);
      vy = Math.max(vy, crestPop);
      aux.airLaunchArmed = true;
      triggerTrick(state, 'WAVE CREST AIR', 0.18);
      aux.crestAirCooldown = 1.8;
    }
  }

  // Track surface slope vertical follow speed for smooth transitions (no beach-blocking or ramp snags).
  const surfaceDyDt = clamp((effectiveAfterY - aux.prevSurfaceY) / safeDt, -22.0, 26.0);
  const gapAfter = py - targetYAfter;

  if (gapAfter > 0.26 || aux.airLaunchArmed || (vy > surfaceDyDt + 2.6 && gapAfter > -0.15)) {
    // Ballistic airtime!
    vy -= gravity * safeDt;
    py += vy * safeDt;
    if (py <= targetYAfter) {
      // Clean cushioned touchdown onto foil or mag-skates.
      py = targetYAfter;
      vy = Math.max(0, surfaceDyDt * 0.5);
      airtimeSec = 0;
      aux.airLaunchArmed = false;
    } else {
      airtimeSec += safeDt;
    }
  } else {
    // Smooth spring-damped hull tracking hugging swells, dunes, docks, and ramps.
    const stiffness = onWaterAfter
      ? state.foiling
        ? 46.0
        : 38.0
      : 68.0 * clamp(finiteOr(surfAfter.hoverStiffness, 1.0), 0.75, 1.4);
    const damping = onWaterAfter ? 11.5 : 14.5;
    const relVy = vy - surfaceDyDt;
    const springAcc = (targetYAfter - py) * stiffness - relVy * damping;
    vy += springAcc * safeDt;
    py += vy * safeDt;

    // Gentle upward follow on rising ramps so kickers launch smoothly without penetrating geometry.
    if (surfAfter.isRamp && py < targetYAfter) {
      py = targetYAfter;
      vy = Math.max(vy, surfaceDyDt);
    }

    airtimeSec = 0;
    aux.airLaunchArmed = false;
  }

  // Hard anti-sink floor guarantee across ALL 9 surfaces (zero sinking ever!).
  if (py < minFloorY) {
    py = minFloorY;
    if (vy < 0) vy = 0;
  }

  // 11. Attitude: Heel (windward foil lean + carving lean) & Pitch (swell/slope/air).
  const speedAttScale = smoothstep(2.0, 22.0, postHorizSpeed);
  const carveHeel = steerInput * speedAttScale * (state.foiling ? 0.42 : 0.34);
  const windwardFoilHeel =
    !input.back && state.foiling
      ? clamp(awRight / 28.0, -0.18, 0.18)
      : clamp(-awRight / 44.0, -0.12, 0.12);
  const jibeExtraHeel = jibeTimer > 0 ? aux.jibeTurnSign * 0.18 * (jibeTimer / 0.55) : 0;
  const targetHeel = clamp(carveHeel + windwardFoilHeel + jibeExtraHeel, -0.75, 0.75);
  heel = lerp(heel, targetHeel, 1.0 - Math.exp(-safeDt * 8.5));

  let targetPitch = 0;
  if (airtimeSec > 0.08) {
    targetPitch = clamp(Math.atan2(vy, Math.max(10.0, postHorizSpeed)), -0.52, 0.52);
  } else if (onWaterAfter) {
    // Nose-up pitch from wave surface normal (+ slight trim lift when foiling!).
    const waveDotFwd = water.normal.x * fwdX + water.normal.z * fwdZ;
    const waveSlopePitch = Math.asin(clamp(-waveDotFwd, -0.45, 0.45));
    targetPitch = waveSlopePitch * (state.foiling ? 0.45 : 0.78) + (state.foiling ? 0.055 : 0.03);
  } else {
    const groundDotFwd = surfAfter.normal.x * fwdX + surfAfter.normal.z * fwdZ;
    targetPitch = Math.asin(clamp(-groundDotFwd, -0.55, 0.55)) + 0.015;
  }
  pitch = lerp(pitch, targetPitch, 1.0 - Math.exp(-safeDt * 9.0));

  // 12. Apex-Style Trick Detection & Event Triggers.
  //     (Priority: ramp/crest air already checked above -> shore -> foil lift-off -> foil jibe -> land carve.)
  if (onWaterAfter !== aux.wasOverWater && postHorizSpeed > 7.5 && aux.shoreTrickCooldown <= 0) {
    triggerTrick(state, 'SHORE TRANSITION', 0.15);
    aux.shoreTrickCooldown = 1.6;
  }

  if (!prevFoiling && state.foiling && aux.foilLiftCooldown <= 0) {
    triggerTrick(state, 'FOIL LIFT-OFF', 0.18);
    aux.foilLiftCooldown = 2.6;
  }

  // Carving Jibe / Tack & Land-Sail Carve accumulation.
  const dHeading = wrapAngleRad(heading - aux.prevHeadingRad);
  const absYawRate = Math.abs(dHeading / safeDt);
  const turnSign = dHeading >= 0 ? 1 : -1;

  if (Math.abs(steerInput) > 0 && postHorizSpeed > 13.0 && absYawRate > 0.75) {
    if (turnSign !== aux.jibeTurnSign) {
      aux.jibeTurnAccum = 0;
      aux.landCarveAccum = 0;
      aux.jibeTurnSign = turnSign;
    }
    aux.jibeTurnAccum += Math.abs(dHeading);
    if (!onWaterAfter && landSkateDeploy > 0.6) {
      aux.landCarveAccum += Math.abs(dHeading);
    }
  } else {
    aux.jibeTurnAccum = Math.max(0, aux.jibeTurnAccum - safeDt * 1.4);
    aux.landCarveAccum = Math.max(0, aux.landCarveAccum - safeDt * 1.6);
  }

  // Detect apparent wind crossing bow (tack) or stern (jibe) while carving at speed.
  const crossedWindAxis =
    (aux.prevAppWindAngle > 0.15 && awAngle < -0.15) ||
    (aux.prevAppWindAngle < -0.15 && awAngle > 0.15);

  if (onWaterAfter && state.foiling && postHorizSpeed > 14.0) {
    const manualWhip = input.trick && absYawRate > 0.6;
    if ((aux.jibeTurnAccum > 1.25 || (crossedWindAxis && absYawRate > 0.85) || manualWhip) && aux.jibeCooldown <= 0) {
      jibeTimer = 0.55;
      aux.jibeTurnAccum = 0;
      aux.jibeCooldown = 1.9;
      triggerTrick(state, 'FOIL JIBE', 0.18);
    }
  } else if (!onWaterAfter && landSkateDeploy > 0.6 && postHorizSpeed > 14.0) {
    const manualCarve = input.trick && absYawRate > 0.6;
    if ((aux.landCarveAccum > 1.15 || manualCarve) && aux.landCarveCooldown <= 0) {
      aux.landCarveAccum = 0;
      aux.landCarveCooldown = 1.9;
      triggerTrick(state, 'LAND-SAIL CARVE', 0.16);
    }
  }

  state.jibing = jibeTimer > 0;

  // 13. Spray / Wake Intensity.
  if (airtimeSec > 0.15) {
    sprayIntensity = lerp(sprayIntensity, 0, 1.0 - Math.exp(-safeDt * 10.0));
  } else {
    const speedSpray = smoothstep(3.0, 42.0, postHorizSpeed);
    const carveSpray = clamp(Math.abs(heel) * 0.72, 0, 0.55);
    let targetSpray = 0;
    if (onWaterAfter) {
      targetSpray = clamp(
        (0.22 + speedSpray * 0.62 + carveSpray * 0.45 + water.sprayIntensity * 0.28) *
          (state.foiling ? 0.78 : 1.0),
        0,
        1
      );
    } else {
      const wakeScale =
        surfAfter.wakeKind === 'snow' || surfAfter.wakeKind === 'sand'
          ? 0.92
          : surfAfter.wakeKind === 'foliage'
            ? 0.65
            : 0.38;
      targetSpray = clamp((speedSpray * 0.72 + carveSpray * 0.42) * wakeScale, 0, 1);
    }
    sprayIntensity = lerp(sprayIntensity, targetSpray, 1.0 - Math.exp(-safeDt * 8.0));
  }

  // 14. Commit sanitized state in place (strictly finite guards on every numeric field).
  state.pos.x = finiteOr(px, 0);
  state.pos.y = finiteOr(py, 0);
  state.pos.z = finiteOr(pz, 0);
  state.vel.x = finiteOr(vx, 0);
  state.vel.y = finiteOr(vy, 0);
  state.vel.z = finiteOr(vz, 0);
  state.headingRad = finiteOr(heading, 0);
  state.heelRad = clamp(finiteOr(heel, 0), -0.82, 0.82);
  state.pitchRad = clamp(finiteOr(pitch, 0), -0.62, 0.62);
  state.sailAngleRad = clamp(finiteOr(sailAngle, 0), -MAX_SAIL_ANGLE_RAD, MAX_SAIL_ANGLE_RAD);
  state.apparentWindSpeed = clamp(finiteOr(awSpeed, 0), 0, MAX_APP_WIND_SPEED);
  state.apparentWindAngleRad = wrapAngleRad(awAngle);
  state.foilHeightM = clamp(finiteOr(foilHeightM, 0), 0, FOIL_MAX_HEIGHT_M);
  state.foilDeploy = clamp(finiteOr(foilDeploy, 0), 0, 1);
  state.landSkateDeploy = clamp(finiteOr(landSkateDeploy, 0), 0, 1);
  state.clearanceM = Math.max(0, finiteOr(state.pos.y - effectiveAfterY, 0));
  state.waveSlope = finiteOr(
    onWaterAfter
      ? water.waveSlope
      : Math.hypot(surfAfter.normal.x, surfAfter.normal.z) / Math.max(0.25, surfAfter.normal.y),
    0
  );
  state.airtimeSec = Math.max(0, finiteOr(airtimeSec, 0));
  state.jibeTimer = Math.max(0, finiteOr(jibeTimer, 0));
  state.trickTimer = Math.max(0, finiteOr(trickTimer, 0));
  state.boostCharge = clamp(finiteOr(boostCharge, 0), 0, 1);
  state.boostLevel = clamp(finiteOr(boostLevel, 0), 0, 1);
  state.sprayIntensity = clamp(finiteOr(sprayIntensity, 0), 0, 1);
  state.surfaceKind = surfAfter.kind;
  state.isOverWater = onWaterAfter;
  state.shoreBlend = clamp(finiteOr(surfAfter.shoreTransitionBlend, 0), 0, 1);

  // Update auxiliary edge-detection trackers.
  aux.wasFoiling = state.foiling;
  aux.wasOverWater = onWaterAfter;
  aux.wasOnRamp = surfAfter.isRamp;
  aux.lastRampBoost = curRampBoost;
  if (surfAfter.isRamp) {
    if (surfAfter.rampId !== aux.lastRampId) {
      aux.peakRampBoost = curRampBoost;
    } else if (curRampBoost > aux.peakRampBoost) {
      aux.peakRampBoost = curRampBoost;
    }
  } else if (airtimeSec <= 0.01) {
    aux.peakRampBoost = 0;
  }
  aux.lastRampId = surfAfter.isRamp ? surfAfter.rampId : '';
  aux.prevWaterSlope = onWaterAfter ? finiteOr(water.waveSlope, 0) : 0;
  aux.prevAppWindAngle = state.apparentWindAngleRad;
  aux.prevSurfaceY = effectiveAfterY;
  aux.prevHeadingRad = state.headingRad;

  return state;
}
