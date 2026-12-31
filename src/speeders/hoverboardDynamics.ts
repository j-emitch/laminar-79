/**
 * Pure-sim 120 Hz zero-GC amphibious all-surface mag-lev hoverboard physics (R8).
 *
 * Coordinate convention (matches `src/speeders/hoverboardModel.ts` & `worldRenderer.ts`):
 *   - Forward (nose): local -Z  -> world (-sin(yaw), 0, -cos(yaw))
 *   - Right:          local +X  -> world ( cos(yaw), 0, -sin(yaw))
 *   - Up:             local +Y
 *   - Increasing yaw / positive carveAngle / positive roll = leaning & turning LEFT.
 *   - Positive pitch = nose UP.
 *
 * All-surface contract:
 *   Glides, carves, jumps, boosts, and transitions seamlessly across ALL 9
 *   SurfaceMaterialKind values (`snow`, `sand`, `obsidian`, `ice`, `grass`,
 *   `rock`, `salt`, `water`, `dock`) without sinking, stalling, NaNs, or
 *   beach-blocking. Strictly zero heap allocations inside `stepHoverboardDynamics`.
 */

import type { ClimateConfig } from '../sim/climate';
import { clamp, lerp, smoothstep, type Vec3 } from '../sim/math';
import { REGION_RADIUS } from '../sim/passage';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import {
  createEmptySurfaceSample,
  type HoverboardState,
  type SpeederControlInput,
  type SurfaceMaterialKind,
  type SurfaceMaterialSample,
} from '../sim/vehicleMode';
import type { LandingDockDef } from '../sim/surface/shoreDocksData';
import { sampleSurfaceMaterial, speederFloorY } from '../sim/surface/surfacePhysicsData';
import {
  createEmptyWaterSample,
  sampleWaterSurface,
  type WaterSurfaceSample,
} from '../sim/surface/waterWavesData';

export interface HoverboardStepContext {
  biome: TerrainBiomeId;
  terrain: TerrainField;
  climate: ClimateConfig;
  docks: readonly LandingDockDef[];
  gravityY?: number;
  surfOut?: SurfaceMaterialSample;
}

interface HoverboardSurfaceTune {
  readonly targetHoverM: number;
  readonly accelMult: number;
  readonly topSpeedMps: number;
  readonly carveTurnMult: number;
  readonly lateralGripMult: number;
  readonly chargeGainMult: number;
  readonly boostRegenMult: number;
  readonly thermalLift: number;
  readonly waveCarry: number;
  readonly launchBounce: number;
  readonly sprayBase: number;
}

/**
 * Distinct per-surface handling feel layered on top of `SurfaceMaterialSample`.
 * Covers all 9 `SurfaceMaterialKind` values exhaustively.
 */
const SURFACE_TUNE: Record<SurfaceMaterialKind, HoverboardSurfaceTune> = {
  ice: {
    targetHoverM: 0.78,
    accelMult: 1.06,
    topSpeedMps: 66,
    carveTurnMult: 1.18,
    lateralGripMult: 0.50, // Ultra-low friction fast carving drift
    chargeGainMult: 1.25,
    boostRegenMult: 1.18,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.14,
    sprayBase: 0.58,
  },
  salt: {
    targetHoverM: 0.84,
    accelMult: 1.18,
    topSpeedMps: 78, // Hyper-velocity flat mirror sprint
    carveTurnMult: 0.92,
    lateralGripMult: 0.86,
    chargeGainMult: 1.0,
    boostRegenMult: 1.22,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.12,
    sprayBase: 0.52,
  },
  obsidian: {
    targetHoverM: 0.96,
    accelMult: 1.12,
    topSpeedMps: 68,
    carveTurnMult: 1.06,
    lateralGripMult: 1.02,
    chargeGainMult: 1.15,
    boostRegenMult: 1.32,
    thermalLift: 1.65, // Glassy volcanic thermal lift & crispness
    waveCarry: 0,
    launchBounce: 0.20,
    sprayBase: 0.24,
  },
  snow: {
    targetHoverM: 0.82,
    accelMult: 1.02,
    topSpeedMps: 56,
    carveTurnMult: 1.08,
    lateralGripMult: 0.92, // Plush smooth carve grip
    chargeGainMult: 1.15,
    boostRegenMult: 1.08,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.20,
    sprayBase: 0.72,
  },
  dock: {
    targetHoverM: 0.74,
    accelMult: 1.14,
    topSpeedMps: 60,
    carveTurnMult: 1.12,
    lateralGripMult: 1.22, // Crisp solid brushed-alloy launch deck
    chargeGainMult: 0.95,
    boostRegenMult: 1.05,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.10,
    sprayBase: 0.12,
  },
  water: {
    targetHoverM: 0.92,
    accelMult: 1.04,
    topSpeedMps: 58,
    carveTurnMult: 1.04,
    lateralGripMult: 0.78, // Fluid wave-crest skim
    chargeGainMult: 1.12,
    boostRegenMult: 1.12,
    thermalLift: 0,
    waveCarry: 0.85,
    launchBounce: 0.34,
    sprayBase: 0.92,
  },
  grass: {
    targetHoverM: 0.85,
    accelMult: 1.00,
    topSpeedMps: 52,
    carveTurnMult: 1.00,
    lateralGripMult: 0.90, // Balanced natural meadow handling
    chargeGainMult: 1.0,
    boostRegenMult: 1.0,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.18,
    sprayBase: 0.42,
  },
  rock: {
    targetHoverM: 0.88,
    accelMult: 0.98,
    topSpeedMps: 50,
    carveTurnMult: 1.02,
    lateralGripMult: 1.04, // Firm natural rocky traction
    chargeGainMult: 1.02,
    boostRegenMult: 0.96,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.16,
    sprayBase: 0.18,
  },
  sand: {
    targetHoverM: 0.94,
    accelMult: 0.92,
    topSpeedMps: 47, // Softer dune drag
    carveTurnMult: 0.96,
    lateralGripMult: 0.70,
    chargeGainMult: 1.08,
    boostRegenMult: 1.02,
    thermalLift: 0,
    waveCarry: 0,
    launchBounce: 0.42, // Playful dune launch bounce
    sprayBase: 0.68,
  },
};

// Physics constants
const DEFAULT_GRAVITY_Y = 9.81;
const MIN_HOVER_M = 0.55;
const MAX_HOVER_M = 1.35;
const HARD_FLOOR_CLEARANCE_M = 0.12;
const GROUNDED_ENVELOPE_M = 0.52;
const REPULSOR_BASE_K = 112.0; // Spring stiffness (1/s^2) * surf.hoverStiffness
const REPULSOR_DAMP_ZETA = 0.90;
const BASE_THRUST_ACCEL = 34.0;
const BASE_BRAKE_ACCEL = 30.0;
const BASE_REVERSE_ACCEL = 15.0;
const BOOST_THRUST_ACCEL = 27.0;
const BOOST_TOP_SPEED_MULT = 1.42;
const BOOST_DRAIN_PER_SEC = 0.34;
const BOOST_REGEN_BASE = 0.09;
const BOOST_REGEN_LAMINAR = 0.085;
const BOOST_REGEN_CARVE = 0.145;
const BASE_CARVE_TURN_RAD_S = 2.05;
const MAX_SPEED_CAP_MPS = 115.0;
const MAX_VERT_SPEED_MPS = 42.0;
const TRICK_COMBO_WINDOW_SEC = 2.6;
const TRICK_MAX_COMBO = 5;
const OLLIE_IMPULSE_MPS = 8.4;
const OLLIE_COOLDOWN_LAND_SEC = 0.42;
const OLLIE_COOLDOWN_WATER_SEC = 0.38;
const SOFT_BORDER_RADIUS_M = REGION_RADIUS * 0.90;
const HARD_BORDER_RADIUS_M = REGION_RADIUS * 0.985;
const TWO_PI = Math.PI * 2;
const NO_WATER_DATUM = -900;

// Pre-interned trick event labels (zero allocation on trigger)
const TRICK_DUNE_LAUNCH = 'DUNE LAUNCH';
const TRICK_CARVE_SLINGSHOT = 'CARVE SLINGSHOT';
const TRICK_WAVE_HOP = 'WAVE HOP';
const TRICK_RAMP_AIR = 'RAMP AIR';
const TRICK_ICE_DRIFT = 'ICE DRIFT';
const TRICK_THERMAL_SKIM = 'THERMAL SKIM';
const TRICK_SHORE_CROSS = 'SHORE CROSS';

// Module-level reusable scratch buffers so stepping allocates zero objects.
const _surfScratch: SurfaceMaterialSample = createEmptySurfaceSample();
const _waterScratch: WaterSurfaceSample = createEmptyWaterSample();

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function wrapAngleRad(angle: number): number {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a < -Math.PI) a += TWO_PI;
  return a;
}

function triggerTrick(state: HoverboardState, label: string): void {
  state.trickTriggeredThisTick = true;
  state.trickLabel = label;
  state.trickCombo =
    state.trickTimer > 0
      ? state.trickCombo < TRICK_MAX_COMBO
        ? state.trickCombo + 1
        : TRICK_MAX_COMBO
      : 1;
  state.trickTimer = TRICK_COMBO_WINDOW_SEC;
}

/**
 * Create a clean initialized HoverboardState.
 * `yaw = 0` faces local forward (-Z).
 */
export function createHoverboardState(pos?: Vec3, yaw = 0): HoverboardState {
  const px = pos !== undefined ? finiteOr(pos.x, 0) : 0;
  const py = pos !== undefined ? finiteOr(pos.y, 0.85) : 0.85;
  const pz = pos !== undefined ? finiteOr(pos.z, 0) : 0;
  return {
    pos: { x: px, y: py, z: pz },
    vel: { x: 0, y: 0, z: 0 },
    yaw: wrapAngleRad(finiteOr(yaw, 0)),
    pitch: 0,
    roll: 0,
    hoverHeightM: 0.85,
    grounded: true,
    airtimeSec: 0,
    airGrab: false,
    carveAngle: 0,
    charge: 0,
    trickCombo: 0,
    trickTimer: 0,
    trickLabel: '',
    trickTriggeredThisTick: false,
    surfaceKind: 'rock',
    isOverWater: false,
    shoreBlend: 0,
    boostLevel: 0,
    boostCharge: 1.0,
    active: true,
    jumpCooldown: 0,
    lastRampId: '',
    sprayIntensity: 0,
  };
}

/**
 * Advance the amphibious mag-lev hoverboard simulation by `dt` seconds.
 * Mutates `state` strictly in place and performs zero heap allocations.
 */
export function stepHoverboardDynamics(
  state: HoverboardState,
  input: SpeederControlInput,
  ctx: HoverboardStepContext,
  dt: number,
  simTime: number
): HoverboardState {
  // Sanitize incoming state defensively against external NaN/Inf corruption.
  state.pos.x = finiteOr(state.pos.x, 0);
  state.pos.y = finiteOr(state.pos.y, 0.85);
  state.pos.z = finiteOr(state.pos.z, 0);
  state.vel.x = finiteOr(state.vel.x, 0);
  state.vel.y = finiteOr(state.vel.y, 0);
  state.vel.z = finiteOr(state.vel.z, 0);
  state.yaw = wrapAngleRad(finiteOr(state.yaw, 0));
  state.pitch = finiteOr(state.pitch, 0);
  state.roll = finiteOr(state.roll, 0);
  state.hoverHeightM = finiteOr(state.hoverHeightM, 0.85);
  state.airtimeSec = Math.max(0, finiteOr(state.airtimeSec, 0));
  state.carveAngle = clamp(finiteOr(state.carveAngle, 0), -1, 1);
  state.charge = clamp(finiteOr(state.charge, 0), 0, 1);
  state.trickTimer = Math.max(0, finiteOr(state.trickTimer, 0));
  state.trickCombo = clamp(Math.round(finiteOr(state.trickCombo, 0)), 0, TRICK_MAX_COMBO);
  state.boostLevel = clamp(finiteOr(state.boostLevel, 0), 0, 1);
  state.boostCharge = clamp(finiteOr(state.boostCharge, 1), 0, 1);
  state.jumpCooldown = Math.max(0, finiteOr(state.jumpCooldown, 0));
  state.shoreBlend = clamp(finiteOr(state.shoreBlend, 0), 0, 1);
  state.sprayIntensity = clamp(finiteOr(state.sprayIntensity, 0), 0, 1.5);

  // Per-tick trick pulse resets at step start.
  state.trickTriggeredThisTick = false;

  if (!Number.isFinite(dt) || dt <= 0) {
    return state;
  }
  const safeDt = dt > 0.05 ? 0.05 : dt;
  const safeTime = finiteOr(simTime, 0);
  const rawG = ctx.gravityY !== undefined ? ctx.gravityY : DEFAULT_GRAVITY_Y;
  const gravity = Number.isFinite(rawG) && rawG > 0.5 ? rawG : DEFAULT_GRAVITY_Y;

  // Snapshot previous-tick transitions from state itself (no global per-board cache).
  const prevGrounded = state.grounded;
  const prevOverWater = state.isOverWater;
  const prevSurfaceKind = state.surfaceKind;
  const prevLastRampId = state.lastRampId;
  const prevSurfaceY = state.pos.y - state.hoverHeightM;
  const prevVelY = state.vel.y;
  const prevCarveAngle = state.carveAngle;
  const prevCharge = state.charge;

  // Update combo timer & jump cooldown.
  if (state.trickTimer > 0) {
    state.trickTimer = Math.max(0, state.trickTimer - safeDt);
    if (state.trickTimer <= 0) {
      state.trickCombo = 0;
      state.trickLabel = '';
    }
  }
  if (state.jumpCooldown > 0) {
    state.jumpCooldown = Math.max(0, state.jumpCooldown - safeDt);
  }

  // 1. Sample unified amphibious surface beneath board.
  const surfTarget = ctx.surfOut ?? _surfScratch;
  const surf = sampleSurfaceMaterial(
    ctx.biome,
    ctx.terrain,
    ctx.climate,
    ctx.docks,
    state.pos.x,
    state.pos.z,
    safeTime,
    surfTarget
  );

  const kind = surf.kind;
  const tune = SURFACE_TUNE[kind];
  const surfaceY = speederFloorY(ctx.terrain, state.pos.x, state.pos.z, finiteOr(surf.effectiveSurfaceY, 0));
  const nx = finiteOr(surf.normal.x, 0);
  const ny = clamp(finiteOr(surf.normal.y, 1), 0.25, 1);
  const nz = finiteOr(surf.normal.z, 0);

  // Sample exact water orbital velocity & crest peaking when over water.
  let hasWaveSample = false;
  let waveOrbX = 0;
  let waveOrbY = 0;
  let waveOrbZ = 0;
  let waveSlope = 0;
  let waveCrest = 0;
  let waveSpray = 0;
  if (surf.waterHeight > NO_WATER_DATUM && surf.isOverWater) {
    const tWater = ctx.terrain.waterHeightAt(state.pos.x, state.pos.z);
    const baseWaterY =
      Number.isFinite(tWater) && tWater > NO_WATER_DATUM
        ? tWater
        : Number.isFinite(ctx.climate.waterLevel) && ctx.climate.waterLevel > NO_WATER_DATUM
          ? ctx.climate.waterLevel
          : surf.waterHeight;
    sampleWaterSurface(
      ctx.biome,
      baseWaterY,
      state.pos.x,
      state.pos.z,
      safeTime,
      undefined,
      _waterScratch,
      ctx.terrain
    );
    waveOrbX = finiteOr(_waterScratch.orbitalVel.x, 0);
    waveOrbY = finiteOr(_waterScratch.orbitalVel.y, 0);
    waveOrbZ = finiteOr(_waterScratch.orbitalVel.z, 0);
    waveSlope = Math.max(0, finiteOr(_waterScratch.waveSlope, 0));
    waveCrest = clamp(finiteOr(_waterScratch.crestFactor, 0), 0, 1);
    waveSpray = clamp(finiteOr(_waterScratch.sprayIntensity, 0), 0, 1);
    hasWaveSample = true;
  }

  // Horizontal speed & facing basis (-Z forward, +X right).
  const preHorizSpeed = Math.hypot(state.vel.x, state.vel.z);

  // 2. Steering, edge-carve lean & carve-charge buildup.
  const steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
  const steerMag = Math.abs(steerInput);
  const carveResponse = steerMag > 0 ? 7.4 : 6.2;
  const carveAlpha = 1 - Math.exp(-carveResponse * safeDt);
  state.carveAngle = clamp(lerp(state.carveAngle, steerInput, carveAlpha), -1, 1);

  const highSpeedTurnScale = lerp(1.0, 0.72, smoothstep(20, 75, preHorizSpeed));
  const airTurnScale = state.grounded ? 1.0 : 0.44;
  const turnRate =
    BASE_CARVE_TURN_RAD_S * tune.carveTurnMult * highSpeedTurnScale * airTurnScale;
  state.yaw = wrapAngleRad(state.yaw + state.carveAngle * turnRate * safeDt);

  const fwdX = -Math.sin(state.yaw);
  const fwdZ = -Math.cos(state.yaw);
  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);

  // Decompose current horizontal velocity into board frame.
  let fwdSpeed = state.vel.x * fwdX + state.vel.z * fwdZ;
  let latSpeed = state.vel.x * rightX + state.vel.z * rightZ;

  // Edge-carve charge (builds during hard grounded turns at speed).
  // Respond to release on the input edge. The board keeps leaning while
  // it unwinds, by which time it may already have crested the next dune.
  const carvingHard = steerMag > 0 && state.grounded && Math.abs(state.carveAngle) > .30 && preHorizSpeed > 8;
  if (carvingHard) {
    const carveRate = 0.85 * Math.abs(state.carveAngle) * tune.chargeGainMult * smoothstep(6, 26, preHorizSpeed);
    state.charge = clamp(state.charge + carveRate * safeDt, 0, 1);
  } else if (steerMag === 0 && prevCharge >= 0.72 && Math.abs(prevCarveAngle) > 0.25 && state.grounded) {
    // Release of a deep charged carve fires a kinetic CARVE SLINGSHOT burst!
    const slingshotBoost = lerp(7.5, 13.0, (prevCharge - 0.72) / 0.28);
    fwdSpeed += slingshotBoost;
    state.boostCharge = clamp(state.boostCharge + 0.18, 0, 1);
    state.charge = 0;
    triggerTrick(state, TRICK_CARVE_SLINGSHOT);
  } else {
    const decayRate = state.grounded ? 0.55 : 0.25;
    state.charge = Math.max(0, state.charge - decayRate * safeDt);
  }

  // 3. Repulsor Boost energy drain & laminar/carve recharge.
  const wantBoost = input.boost && state.boostCharge > 0.02;
  if (wantBoost) {
    state.boostLevel = clamp(state.boostLevel + (1 - state.boostLevel) * (1 - Math.exp(-10.0 * safeDt)), 0, 1);
    state.boostCharge = Math.max(0, state.boostCharge - BOOST_DRAIN_PER_SEC * safeDt);
  } else {
    state.boostLevel = state.boostLevel * Math.exp(-7.5 * safeDt);
    if (state.boostLevel < 0.005) state.boostLevel = 0;
    const speedFactor = smoothstep(10, 32, preHorizSpeed);
    const slipRatio = preHorizSpeed > 4 ? clamp(Math.abs(latSpeed) / preHorizSpeed, 0, 1) : 1;
    const laminarBonus = BOOST_REGEN_LAMINAR * speedFactor * (1 - slipRatio * 0.75);
    const carveBonus = BOOST_REGEN_CARVE * Math.abs(state.carveAngle) * speedFactor;
    const regen = (BOOST_REGEN_BASE + laminarBonus + carveBonus) * tune.boostRegenMult;
    state.boostCharge = clamp(state.boostCharge + regen * safeDt, 0, 1);
  }

  // 4. Longitudinal thrust, carve-brake, boost, lateral grip, and drag.
  const topSpeed = tune.topSpeedMps * lerp(1.0, BOOST_TOP_SPEED_MULT, state.boostLevel);
  if (state.grounded) {
    // Forward / back throttle response
    if (input.forward) {
      const accelHeadroom = clamp(1.0 - Math.max(0, fwdSpeed) / (topSpeed * 1.12), 0.12, 1.0);
      fwdSpeed += BASE_THRUST_ACCEL * tune.accelMult * (0.45 + 0.55 * accelHeadroom) * safeDt;
    } else if (input.back) {
      if (fwdSpeed > 2.0) {
        fwdSpeed = Math.max(0, fwdSpeed - BASE_BRAKE_ACCEL * (0.75 + 0.5 * surf.friction) * safeDt);
      } else {
        fwdSpeed = Math.max(-16.0, fwdSpeed - BASE_REVERSE_ACCEL * tune.accelMult * safeDt);
      }
    }

    // Active repulsor boost jet
    if (state.boostLevel > 0.01) {
      const boostScale = kind === 'salt' || kind === 'obsidian' ? 1.24 : 1.0;
      fwdSpeed += BOOST_THRUST_ACCEL * boostScale * state.boostLevel * safeDt;
    }

    // Obsidian glassy thermal lift micro-surge & ramp approach assist
    if (kind === 'obsidian' && fwdSpeed > 12) {
      fwdSpeed += 2.2 * safeDt;
    }
    if (surf.isRamp && surf.rampBoost > 0 && fwdSpeed > 8 && (input.forward || state.boostLevel > 0.1)) {
      fwdSpeed += surf.rampBoost * 7.5 * safeDt;
    }

    // Carve-pump: tight edge grip channels part of lateral slip into forward drive.
    const latBefore = latSpeed;
    const gripRate = (1.6 + 5.8 * surf.carveGrip) * tune.lateralGripMult;
    latSpeed *= Math.exp(-gripRate * safeDt);
    const latDissipated = Math.abs(latBefore - latSpeed);
    const pumpGain = kind === 'ice' ? 0.30 : kind === 'snow' || kind === 'water' ? 0.24 : 0.18;
    if (fwdSpeed > 4 && Math.abs(state.carveAngle) > 0.15) {
      fwdSpeed += latDissipated * pumpGain;
    }

    // Per-surface skin friction + aerodynamic drag + gentle top-speed cap.
    const dragFactor = surf.dragCoeff * Math.abs(fwdSpeed) + surf.friction * (input.forward ? 0.36 : 1.15);
    const coastFactor = input.forward || state.boostLevel > 0.1 ? 0.28 : 1.0;
    fwdSpeed *= Math.exp(-Math.max(0.05, dragFactor * coastFactor) * safeDt);

    if (fwdSpeed > topSpeed) {
      const overDrag = 2.4 + (fwdSpeed - topSpeed) * 0.12;
      fwdSpeed = lerp(fwdSpeed, topSpeed, 1 - Math.exp(-overDrag * safeDt));
    }
  } else {
    // Airborne: minimal air drag + gentle directional boost sustain.
    const airDrag = Math.exp(-0.14 * safeDt);
    fwdSpeed *= airDrag;
    latSpeed *= airDrag;
    if (state.boostLevel > 0.05) {
      fwdSpeed += BOOST_THRUST_ACCEL * 0.35 * state.boostLevel * safeDt;
    }
  }

  // Reconstruct world horizontal velocity.
  let vx = fwdX * fwdSpeed + rightX * latSpeed;
  let vz = fwdZ * fwdSpeed + rightZ * latSpeed;

  // Natural slope gravity pull along surface tangent while grounded.
  if (state.grounded) {
    const slopePull = kind === 'ice' ? 0.72 : kind === 'salt' ? 0.65 : 0.45;
    const gSlope = gravity * slopePull;
    // Surface downhill tangent horizontal projection is (nx * ny, nz * ny).
    const downX = nx * ny;
    const downZ = nz * ny;
    // Only pull meaningfully on perceptible slopes so flat terrain stays calm.
    if (ny < 0.996) {
      vx += downX * gSlope * safeDt;
      vz += downZ * gSlope * safeDt;
    }
  }

  // Wave orbital horizontal carry when skimming close to open water.
  if (hasWaveSample && tune.waveCarry > 0) {
    const clearanceEst = state.pos.y - surfaceY;
    if (clearanceEst < 2.1) {
      const carryWeight =
        tune.waveCarry *
        surf.shoreTransitionBlend *
        (1 - smoothstep(0.9, 2.1, clearanceEst));
      vx += waveOrbX * carryWeight * 1.15 * safeDt;
      vz += waveOrbZ * carryWeight * 1.15 * safeDt;
    }
  }

  // Clamp horizontal speed against extreme runaway values.
  const hSpeedNow = Math.hypot(vx, vz);
  if (hSpeedNow > MAX_SPEED_CAP_MPS) {
    const inv = MAX_SPEED_CAP_MPS / hSpeedNow;
    vx *= inv;
    vz *= inv;
  }

  // 5. Mag-lev target hover height (clamped strictly to [0.55, 1.35] m).
  const speedCushion = 0.16 * smoothstep(8, 55, hSpeedNow);
  const thermalCushion = kind === 'obsidian' ? 0.12 * smoothstep(6, 30, hSpeedNow) : 0;
  const slopeCushion = 0.18 * (1 - ny);
  const waveCushion = hasWaveSample ? 0.14 * waveCrest : 0;
  const carveDip = 0.08 * Math.abs(state.carveAngle);
  const targetHover = clamp(
    tune.targetHoverM + speedCushion + thermalCushion + slopeCushion + waveCushion - carveDip,
    MIN_HOVER_M,
    MAX_HOVER_M
  );

  // 6. Vertical mag-lev repulsor spring-damper, Ollie, ramp/wave/dune launches & gravity.
  let vy = state.vel.y;
  const clearance = state.pos.y - surfaceY;
  let nextGrounded = false;
  let launchedThisTick = false;

  // Slope vertical climb speed following current surface beneath horizontal velocity.
  const slopeVy = -(nx * vx + nz * vz) / ny;
  const surfaceRefVy = slopeVy + (hasWaveSample ? waveOrbY * 0.65 : 0);

  // Ramp exit ballistic launch check (handles trailing-edge lip exits).
  if (prevLastRampId !== '' && !surf.isRamp) {
    const surfaceDrop = prevSurfaceY - surfaceY;
    const fastExit = hSpeedNow >= 11.0;
    const climbingOrDrop = prevVelY > 0.8 || surfaceDrop > 0.22 || state.pitch > 0.05;
    if (fastExit && climbingOrDrop && state.jumpCooldown <= 0) {
      const rampBaseVy = Math.max(vy, prevVelY, 4.6 + Math.min(hSpeedNow, 60) * 0.12);
      vy = Math.min(18.0, rampBaseVy + Math.min(hSpeedNow, 65) * 0.07);
      launchedThisTick = true;
      state.jumpCooldown = Math.max(state.jumpCooldown, 0.32);
      triggerTrick(state, prevSurfaceKind === 'sand' ? TRICK_DUNE_LAUNCH : TRICK_RAMP_AIR);
    }
    state.lastRampId = '';
  }

  // Record active ramp id while riding it.
  if (surf.isRamp && surf.rampId !== '') {
    state.lastRampId = surf.rampId;
  }

  // Ollie / Hydro-Hop jump input when grounded.
  if (!launchedThisTick && input.jumpOrSheet && prevGrounded && state.jumpCooldown <= 0) {
    let popVy = OLLIE_IMPULSE_MPS;
    if (kind === 'sand') popVy += 1.25; // Dune bounce bonus
    if (hasWaveSample) popVy += 1.15 + waveCrest * 1.1; // Hydro-hop crest pop
    if (surf.isRamp) popVy += 2.2 * surf.rampBoost;
    if (state.charge > 0.35) {
      const popFwd = 3.5 * state.charge;
      vx += fwdX * popFwd;
      vz += fwdZ * popFwd;
      state.charge = Math.max(0, state.charge - 0.35);
    }
    vy = Math.max(0, vy) + popVy;
    state.jumpCooldown = surf.isOverWater ? OLLIE_COOLDOWN_WATER_SEC : OLLIE_COOLDOWN_LAND_SEC;
    launchedThisTick = true;
    if (surf.isRamp) {
      triggerTrick(state, TRICK_RAMP_AIR);
    } else if (surf.isOverWater) {
      triggerTrick(state, TRICK_WAVE_HOP);
    } else if (kind === 'sand') {
      triggerTrick(state, TRICK_DUNE_LAUNCH);
    }
  }

  // Wave-crest launch when skimming fast across steep peaking water waves.
  if (
    !launchedThisTick &&
    hasWaveSample &&
    prevGrounded &&
    state.jumpCooldown <= 0 &&
    hSpeedNow >= 16.0 &&
    waveCrest > 0.62 &&
    waveSlope > 0.10 &&
    surfaceRefVy > 1.25
  ) {
    const waveKick = Math.min(
      6.4,
      (waveSlope * 10.5 + waveCrest * 2.2) * Math.min(1.25, hSpeedNow / 28.0)
    );
    vy = Math.min(11.5, Math.max(surfaceRefVy, 0) + waveKick);
    state.jumpCooldown = 0.55;
    launchedThisTick = true;
    if (state.trickTimer < 0.25) {
      triggerTrick(state, TRICK_WAVE_HOP);
    }
  }

  // Steep dune crest launch when running fast off sand lips.
  if (
    !launchedThisTick &&
    kind === 'sand' &&
    prevGrounded &&
    state.jumpCooldown <= 0 &&
    hSpeedNow >= 18.0 &&
    clearance > targetHover + 0.30 &&
    prevVelY > 1.6
  ) {
    vy = Math.min(14.0, Math.max(vy, prevVelY) + 3.8 * tune.launchBounce * smoothstep(18, 42, hSpeedNow));
    launchedThisTick = true;
    state.jumpCooldown = 0.45;
    triggerTrick(state, TRICK_DUNE_LAUNCH);
  }

  // Asymmetric mag-lev spring-damper vs pure ballistic gravity.
  // Prevent re-attaching while moving rapidly upward away from the surface (stops launch stacking).
  const ascendingAway = prevVelY > surfaceRefVy + 2.0 && vy > surfaceRefVy + 1.0;
  const canAttach =
    !launchedThisTick &&
    !ascendingAway &&
    clearance <= targetHover + GROUNDED_ENVELOPE_M;

  // Ramp crest takeoff: flying over a kicker/halfpipe/rim_lip crest triggers RAMP AIR immediately.
  if (
    !launchedThisTick &&
    !canAttach &&
    prevGrounded &&
    surf.isRamp &&
    hSpeedNow >= 12.0 &&
    state.jumpCooldown <= 0
  ) {
    if (surf.rampBoost >= 0.12) {
      const crestBoost = 2.6 + 4.4 * surf.rampBoost * Math.min(1.3, hSpeedNow / 34.0);
      vy = Math.min(18.0, Math.max(vy, slopeVy * 0.35) + crestBoost);
    }
    launchedThisTick = true;
    state.jumpCooldown = 0.38;
    triggerTrick(state, kind === 'sand' ? TRICK_DUNE_LAUNCH : TRICK_RAMP_AIR);
    state.lastRampId = '';
  }

  if (canAttach) {
    const err = targetHover - clearance; // > 0 when compressed below target
    const springK = REPULSOR_BASE_K * clamp(surf.hoverStiffness, 0.65, 1.45);
    const dampC = 2.0 * REPULSOR_DAMP_ZETA * Math.sqrt(springK);
    const relVy = vy - surfaceRefVy;

    // Strong cushion below target; gentle magnetic follow above target so crests release cleanly.
    const effectiveK = err >= 0 ? springK : springK * 0.42;
    const springAccel = clamp(effectiveK * err - dampC * relVy, -52.0, 145.0);
    const thermalAccel = tune.thermalLift * (surf.isOverWater ? 0 : 1.0);
    vy += (springAccel + thermalAccel) * safeDt;

    // Smoothly align climbing speed to ramps when holding onto them.
    if (surf.isRamp && slopeVy > 0 && vy < slopeVy) {
      vy = lerp(vy, slopeVy, 1 - Math.exp(-16.0 * safeDt));
    }

    nextGrounded = true;
  } else {
    // True parabolic airtime under gravity (slight air-grab glide cushion when holding jumpOrSheet).
    const grabGlide = input.jumpOrSheet && vy < 0 ? 0.86 : 1.0;
    const thermalHover = kind === 'obsidian' && vy < 0 ? 0.85 : 0;
    vy += (-gravity * grabGlide + thermalHover) * safeDt;
    nextGrounded = false;
  }

  // Clamp vertical speed.
  vy = clamp(vy, -MAX_VERT_SPEED_MPS, MAX_VERT_SPEED_MPS);

  // 7. Integrate position (semi-implicit Euler).
  let nextX = state.pos.x + vx * safeDt;
  let nextY = state.pos.y + vy * safeDt;
  let nextZ = state.pos.z + vz * safeDt;

  // Soft & hard containment within REGION_RADIUS (6400 m).
  const distSq = nextX * nextX + nextZ * nextZ;
  if (distSq > SOFT_BORDER_RADIUS_M * SOFT_BORDER_RADIUS_M) {
    const dist = Math.sqrt(distSq);
    const invD = 1 / dist;
    const radX = nextX * invD;
    const radZ = nextZ * invD;
    const pen = clamp(
      (dist - SOFT_BORDER_RADIUS_M) / (HARD_BORDER_RADIUS_M - SOFT_BORDER_RADIUS_M),
      0,
      1.5
    );
    const pullAccel = 45.0 * pen;
    vx -= radX * pullAccel * safeDt;
    vz -= radZ * pullAccel * safeDt;
    if (dist > HARD_BORDER_RADIUS_M) {
      nextX = radX * HARD_BORDER_RADIUS_M;
      nextZ = radZ * HARD_BORDER_RADIUS_M;
      const outVel = vx * radX + vz * radZ;
      if (outVel > 0) {
        vx -= radX * outVel;
        vz -= radZ * outVel;
      }
    }
  }

  // Keep board strictly above effectiveSurfaceY + 0.12 (with clamped uphill slope lookahead).
  const slopeLookahead = clamp(slopeVy * safeDt, 0, 0.45);
  const floorY = speederFloorY(ctx.terrain, nextX, nextZ, surfaceY + slopeLookahead) + HARD_FLOOR_CLEARANCE_M;
  if (nextY < floorY) {
    nextY = floorY;
    const bounce = clamp(Math.max(surf.restitution, tune.launchBounce * 0.65), 0.06, 0.42);
    if (vy < -3.5) {
      vy = -vy * bounce;
    } else if (vy < surfaceRefVy) {
      vy = Math.max(0, surfaceRefVy * 0.5);
    }
    if (!launchedThisTick) {
      nextGrounded = true;
    }
  }

  // Commit kinematics.
  state.pos.x = finiteOr(nextX, 0);
  state.pos.y = finiteOr(nextY, floorY);
  state.pos.z = finiteOr(nextZ, 0);
  state.vel.x = finiteOr(vx, 0);
  state.vel.y = finiteOr(vy, 0);
  state.vel.z = finiteOr(vz, 0);
  state.hoverHeightM = Math.max(HARD_FLOOR_CLEARANCE_M, state.pos.y - surfaceY);
  state.grounded = nextGrounded;

  // Track hangtime.
  if (nextGrounded) {
    state.airtimeSec = 0;
  } else {
    state.airtimeSec += safeDt;
  }

  // 8. Surface status & remaining Apex-style trick event triggers.
  const finalHorizSpeed = Math.hypot(state.vel.x, state.vel.z);
  const finalFwd = state.vel.x * fwdX + state.vel.z * fwdZ;
  const finalLat = state.vel.x * rightX + state.vel.z * rightZ;

  // Shore crossing detection (land <-> water seamless transition event).
  if (
    prevOverWater !== surf.isOverWater &&
    finalHorizSpeed >= 7.5 &&
    !(state.trickLabel === TRICK_SHORE_CROSS && state.trickTimer > 1.2)
  ) {
    triggerTrick(state, TRICK_SHORE_CROSS);
  }

  state.airGrab = input.trick && !state.grounded && state.airtimeSec >= .14;
  // Air-grab trick trigger when pressing trick button in mid-air.
  if (
    state.airGrab &&
    state.trickTimer < TRICK_COMBO_WINDOW_SEC - 0.85
  ) {
    triggerTrick(
      state,
      surf.isOverWater
        ? TRICK_WAVE_HOP
        : kind === 'sand'
          ? TRICK_DUNE_LAUNCH
          : TRICK_RAMP_AIR
    );
  }

  // Ice drift trick trigger.
  if (
    state.grounded &&
    kind === 'ice' &&
    finalHorizSpeed >= 18.0 &&
    Math.abs(state.carveAngle) > 0.60 &&
    Math.abs(finalLat) >= 4.2 &&
    state.trickTimer < 1.35 &&
    !(state.trickLabel === TRICK_ICE_DRIFT && state.trickTimer > 0.25)
  ) {
    triggerTrick(state, TRICK_ICE_DRIFT);
  }

  // Thermal skim trick trigger on volcanic obsidian glass.
  if (
    state.grounded &&
    kind === 'obsidian' &&
    finalHorizSpeed >= 24.0 &&
    (state.boostLevel > 0.12 || state.charge > 0.45) &&
    state.trickTimer < 1.35 &&
    !(state.trickLabel === TRICK_THERMAL_SKIM && state.trickTimer > 0.25)
  ) {
    triggerTrick(state, TRICK_THERMAL_SKIM);
  }

  // Update surface snapshot fields.
  state.surfaceKind = kind;
  state.isOverWater = surf.isOverWater;
  state.shoreBlend = clamp(finiteOr(surf.shoreTransitionBlend, 0), 0, 1);

  // 9. Smooth pitch & roll attitude matching slope, velocity & deep carve lean.
  let targetPitch: number;
  let targetRoll: number;
  if (state.grounded) {
    const slopeFwd = -(nx * fwdX + nz * fwdZ) / ny;
    const slopeRight = -(nx * rightX + nz * rightZ) / ny;
    const throttlePitch =
      (input.forward ? 0.025 : 0) +
      0.045 * state.boostLevel -
      (input.back && finalFwd > 3 ? 0.055 : 0);
    targetPitch = clamp(Math.atan(slopeFwd) + throttlePitch, -0.58, 0.58);
    const carveRollSpeed = smoothstep(3, 22, finalHorizSpeed);
    targetRoll = clamp(
      Math.atan(slopeRight) * 0.72 + state.carveAngle * 0.44 * carveRollSpeed,
      -0.68,
      0.68
    );
  } else {
    const airGrabPitch = input.jumpOrSheet ? 0.14 : 0;
    targetPitch = clamp(
      Math.atan2(state.vel.y, Math.max(8.0, finalHorizSpeed)) * 0.62 + airGrabPitch,
      -0.58,
      0.62
    );
    targetRoll = clamp(state.carveAngle * 0.50 + (input.trick ? 0.18 : 0), -0.72, 0.72);
  }

  const attAlpha = 1 - Math.exp(-9.5 * safeDt);
  state.pitch = finiteOr(lerp(state.pitch, targetPitch, attAlpha), 0);
  state.roll = finiteOr(lerp(state.roll, targetRoll, attAlpha), 0);

  // 10. Spray / wake intensity for hoverboardModel.ts visual emitters.
  const heightFade = state.grounded ? 1.0 - smoothstep(1.3, 2.8, state.hoverHeightM) : 0;
  const speedWake = smoothstep(2.0, 30.0, finalHorizSpeed);
  const carveWake = 0.45 * Math.abs(state.carveAngle) * speedWake;
  const boostWake = 0.35 * state.boostLevel;
  const crestWake = hasWaveSample ? 0.30 * waveSpray : 0;
  state.sprayIntensity = clamp(
    (tune.sprayBase * speedWake + carveWake + boostWake + crestWake) * heightFade,
    0,
    1.5
  );

  return state;
}
