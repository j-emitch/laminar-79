/**
 * Cohesive Persistent Throttle Quadrant, Laminar Afterburner Boost & Apex-Style
 * High-Skill Energy-Chain Propulsion Module (Item A).
 *
 * Pure TypeScript — zero Three.js, DOM, or WebAudio dependencies.
 * Strictly zero per-tick heap allocations (in-place mutation on PropulsionState),
 * with full Number.isFinite guards before every clamp.
 */

import { clamp } from './math';
import type { CraftTierId } from './types';

export type ThrottleDetentId = 'IDLE' | 'CRUISE' | 'MIL' | 'MAX';

export const THROTTLE_DETENTS: ReadonlyArray<{ id: ThrottleDetentId; value: number }> = [
  { id: 'IDLE', value: 0.0 },
  { id: 'CRUISE', value: 0.6 },
  { id: 'MIL', value: 0.85 },
  { id: 'MAX', value: 1.0 },
];

export interface PropulsionState {
  boostCharge: number; // 0..1 rechargeable laminar/plasma boost capacitor
  boostLevel: number; // 0..1 smoothly ramped afterburner output
  boostActive: boolean; // True while boost thrust is actively burning
  boostOverheated: boolean; // Lockout until capacitor cools/recharges above 0.24
  whipWindowSec: number; // Primed turn-exit Apex Whip-Carve window (s)
  whipCarvePulse: number; // 0..1 decaying high-G turn-exit snap-surge pulse
  whipTriggeredThisTick: boolean; // One-tick edge when an Apex Whip-Carve snaps
  momentumChain: number; // 0..3 Flow Momentum skill chain multiplier
  momentumTimer: number; // Seconds remaining before momentumChain decays
  harvestRate: number; // 0..1 normalized environmental/gravity capacitor recharge intensity
  boostThrustFraction: number; // Fractional extra thrust over maxThrust (0 when inactive, up to ~1.37 at T3 chain x3)
  whipBonusThrustFraction: number; // Additional brief forward vectoring surge during Apex Whip (0..~0.52)
  controlCrispness: number; // 0..0.22 brief roll/pitch authority crispness during Apex Whip / Flow
  detentLabel: ThrottleDetentId; // Nearest active throttle quadrant detent label
  detentCrossedThisTick: boolean; // One-tick edge when throttle lever crosses CRUISE/MIL/IDLE/MAX detent
  _prevDetentIdx: number;
  _prevBoostActive: boolean;
  _prevSoarHigh: boolean;
  _prevSlingshotHigh: boolean;
}

export interface PropulsionInput {
  dt: number;
  tier: CraftTierId;
  boostRequested: boolean;
  throttleLever: number; // Persistent cockpit throttle lever 0..1
  signature: number; // Space verb deployment 0..1
  airspeed: number; // m/s
  gLoad: number; // Normal felt G-load
  bankAbsRad: number; // |bank angle| (rad)
  isStalled: boolean;
  decohered: boolean;
  laminarFlowScore: number; // 0..1
  soarBoostPulse: number; // 0..1
  groundEffectFactor: number; // 0..1
  ridgeLift: number; // m/s
  inPeriapsisZone: boolean;
  slingshotPulse: number; // 0..1
  tidalSaddleFactor?: number; // 0..1 micro-G tidal saddle boost capacitor harvest
  glocIncapacitated?: boolean; // Optional G-LOC incapacitation override (suppresses active boost)
}

interface TierPropulsionTuning {
  boostExtraFrac: number; // Peak fractional boost thrust over nominal maxThrust
  drainRate: number; // Capacitor drain per second while boosting
  passiveRegen: number; // Baseline capacitor regen per second when not boosting
  whipBonusFrac: number; // Apex Whip-Carve turn-exit surge fraction
}

const TIER_PROPULSION: Record<CraftTierId, TierPropulsionTuning> = {
  sol_drifter: {
    boostExtraFrac: 0.96,
    drainRate: 0.34,
    passiveRegen: 0.11,
    whipBonusFrac: 0.36,
  },
  velvet_saucer: {
    boostExtraFrac: 1.06,
    drainRate: 0.36,
    passiveRegen: 0.12,
    whipBonusFrac: 0.4,
  },
  stardust: {
    boostExtraFrac: 1.16,
    drainRate: 0.38,
    passiveRegen: 0.13,
    whipBonusFrac: 0.44,
  },
};

export function createPropulsionState(initialLever = 0.58): PropulsionState {
  const safeLever = Number.isFinite(initialLever) ? clamp(initialLever, 0, 1) : 0.58;
  const idx = resolveThrottleDetentIndex(safeLever);
  return {
    boostCharge: 1.0,
    boostLevel: 0,
    boostActive: false,
    boostOverheated: false,
    whipWindowSec: 0,
    whipCarvePulse: 0,
    whipTriggeredThisTick: false,
    momentumChain: 0,
    momentumTimer: 0,
    harvestRate: 0,
    boostThrustFraction: 0,
    whipBonusThrustFraction: 0,
    controlCrispness: 0,
    detentLabel: THROTTLE_DETENTS[idx].id,
    detentCrossedThisTick: false,
    _prevDetentIdx: idx,
    _prevBoostActive: false,
    _prevSoarHigh: false,
    _prevSlingshotHigh: false,
  };
}

export function resolveThrottleDetentIndex(lever: number): number {
  const v = Number.isFinite(lever) ? clamp(lever, 0, 1) : 0;
  if (v < 0.08) return 0; // IDLE
  if (v < 0.74) return 1; // CRUISE
  if (v < 0.94) return 2; // MIL
  return 3; // MAX
}

export function resolveThrottleDetentLabel(lever: number): ThrottleDetentId {
  return THROTTLE_DETENTS[resolveThrottleDetentIndex(lever)].id;
}

/**
 * Progressive odd-symmetric control shaping curve for smooth micro-precision around
 * stick center combined with authoritative high-rate snap at full deflection:
 *   f(0) = 0, f(±1) = ±1, f(-x) = -f(x), strictly monotonic.
 */
export function shapeControlAxis(axis: number): number {
  const x = Number.isFinite(axis) ? clamp(axis, -1, 1) : 0;
  return clamp(0.64 * x + 0.36 * x * Math.abs(x), -1, 1);
}

/**
 * Advances the cohesive persistent-throttle detent tracker, laminar afterburner boost
 * capacitor, Apex Whip-Carve turn-exit surge, and Flow Momentum chain strictly in place
 * on `state` (zero heap allocations).
 */
export function stepPropulsionAndBoost(
  state: PropulsionState,
  input: PropulsionInput
): PropulsionState {
  const dt = Number.isFinite(input.dt) ? clamp(input.dt, 0, 0.1) : 0;
  const tuning = TIER_PROPULSION[input.tier] ?? TIER_PROPULSION.sol_drifter;

  const lever = Number.isFinite(input.throttleLever) ? clamp(input.throttleLever, 0, 1) : 0;
  const sig = Number.isFinite(input.signature) ? clamp(input.signature, 0, 1) : 0;
  const airspeed = Number.isFinite(input.airspeed) ? Math.max(0, input.airspeed) : 0;
  const gLoad = Number.isFinite(input.gLoad) ? clamp(input.gLoad, -5, 12) : 1;
  const bankAbs = Number.isFinite(input.bankAbsRad) ? Math.abs(input.bankAbsRad) : 0;
  const flowScore = Number.isFinite(input.laminarFlowScore) ? clamp(input.laminarFlowScore, 0, 1) : 0;
  const soarPulse = Number.isFinite(input.soarBoostPulse) ? clamp(input.soarBoostPulse, 0, 1) : 0;
  const groundEffect = Number.isFinite(input.groundEffectFactor) ? clamp(input.groundEffectFactor, 0, 1) : 0;
  const ridgeLift = Number.isFinite(input.ridgeLift) ? Math.max(0, input.ridgeLift) : 0;
  const slingshot = Number.isFinite(input.slingshotPulse) ? clamp(input.slingshotPulse, 0, 1) : 0;
  const tidalSaddle =
    typeof input.tidalSaddleFactor === 'number' && Number.isFinite(input.tidalSaddleFactor)
      ? clamp(input.tidalSaddleFactor, 0, 1)
      : 0;

  // Sanitize state fields against external NaN corruption
  if (!Number.isFinite(state.boostCharge)) state.boostCharge = 1;
  if (!Number.isFinite(state.boostLevel)) state.boostLevel = 0;
  if (!Number.isFinite(state.whipWindowSec)) state.whipWindowSec = 0;
  if (!Number.isFinite(state.whipCarvePulse)) state.whipCarvePulse = 0;
  if (!Number.isFinite(state.momentumChain)) state.momentumChain = 0;
  if (!Number.isFinite(state.momentumTimer)) state.momentumTimer = 0;

  // 1. Track throttle quadrant detent transitions for crisp mechanical foley
  const detentIdx = resolveThrottleDetentIndex(lever);
  state.detentCrossedThisTick = detentIdx !== state._prevDetentIdx;
  state._prevDetentIdx = detentIdx;
  state.detentLabel = THROTTLE_DETENTS[detentIdx].id;

  // 2. Prime Apex Whip-Carve window when executing a high-G banked carve (>= 2.6G & bank >= 25°)
  //    or feathering the craft signature verb (Space: flap/Coanda/sculpt) at active airspeed!
  const carvingHard =
    !input.isStalled &&
    !input.decohered &&
    airspeed >= 40 &&
    ((gLoad >= 2.6 && bankAbs >= 0.42) || (sig >= 0.35 && (gLoad >= 1.9 || bankAbs >= 0.35)));
  if (carvingHard) {
    state.whipWindowSec = 0.85;
  } else {
    state.whipWindowSec = Math.max(0, state.whipWindowSec - dt);
  }

  // 3. Determine Boost activation & overheat hysteresis
  if (state.boostOverheated && state.boostCharge >= 0.24) {
    state.boostOverheated = false;
  }

  const canBurn =
    Boolean(input.boostRequested) &&
    !input.decohered &&
    !input.glocIncapacitated &&
    !state.boostOverheated &&
    state.boostCharge > 0.001;

  state.boostActive = canBurn;

  // Detect fresh Boost ignition inside a primed Apex Whip-Carve window!
  state.whipTriggeredThisTick = false;
  if (canBurn && !state._prevBoostActive && state.whipWindowSec > 0 && !input.isStalled) {
    state.whipCarvePulse = 1.0;
    state.whipWindowSec = 0;
    state.whipTriggeredThisTick = true;
    state.momentumChain = Math.min(3, state.momentumChain + 1);
    state.momentumTimer = 6.5;
  }
  state._prevBoostActive = canBurn;

  // Escalate Flow Momentum chain on dynamic-shear crossings or orbital slingshots
  const soarHigh = soarPulse > 0.65;
  if (soarHigh && !state._prevSoarHigh) {
    state.momentumChain = Math.min(3, state.momentumChain + 1);
    state.momentumTimer = 6.5;
  }
  state._prevSoarHigh = soarHigh;

  const slingshotHigh = slingshot > 0.65;
  if (slingshotHigh && !state._prevSlingshotHigh) {
    state.momentumChain = Math.min(3, state.momentumChain + 1);
    state.momentumTimer = 7.5;
    // Instant capacitor surge on periapsis slingshot!
    state.boostCharge = clamp(state.boostCharge + 0.28, 0, 1);
    state.boostOverheated = false;
  }
  state._prevSlingshotHigh = slingshotHigh;

  // Decay Whip pulse & Momentum chain cleanly (preserve exact 1.0 peak on the ignition tick)
  if (!state.whipTriggeredThisTick) {
    state.whipCarvePulse = Math.max(0, state.whipCarvePulse - dt * 1.15);
  }
  if (state.momentumTimer > 0) {
    state.momentumTimer = Math.max(0, state.momentumTimer - dt);
    if (state.momentumTimer === 0) {
      state.momentumChain = 0;
    }
  }

  // 4. Capacitor drain (while boosting) vs Environmental + Gravity Energy Harvest (while recovering)
  const shearHarvest = soarPulse > 0.2 ? 0.26 * soarPulse : 0;
  const geHarvest = groundEffect > 0.2 ? 0.14 * groundEffect : 0;
  const ridgeHarvest = ridgeLift > 1.5 ? clamp((ridgeLift - 1.5) / 10, 0, 1) * 0.16 : 0;
  const gravHarvest = input.inPeriapsisZone || slingshot > 0.2 ? 0.28 : 0;
  const saddleHarvest = tidalSaddle > 0.25 ? 0.22 * tidalSaddle : 0;
  const flowHarvest = flowScore > 0.78 && !input.isStalled ? 0.08 : 0;
  const envHarvestPerSec = shearHarvest + geHarvest + ridgeHarvest + gravHarvest + saddleHarvest + flowHarvest;
  state.harvestRate = clamp(envHarvestPerSec / 0.45, 0, 1);

  if (canBurn) {
    // Harvesting energy while boosting partially offsets drain (rewards Oberth/shear burns!)
    const netDrain = Math.max(0.08, tuning.drainRate - envHarvestPerSec * 0.45);
    state.boostCharge = clamp(state.boostCharge - netDrain * dt, 0, 1);
    if (state.boostCharge <= 0.012) {
      state.boostCharge = 0;
      state.boostOverheated = true;
      state.boostActive = false;
    }
  } else {
    const regenRate = tuning.passiveRegen + envHarvestPerSec;
    state.boostCharge = clamp(state.boostCharge + regenRate * dt, 0, 1);
  }

  // 5. Smoothly ramp afterburner level & compute physical thrust additions
  const targetBoostLevel = state.boostActive ? 1 : 0;
  const tau = state.boostActive ? 0.055 : 0.095;
  const alpha = dt > 0 ? 1 - Math.exp(-dt / tau) : 1;
  state.boostLevel = clamp(state.boostLevel + (targetBoostLevel - state.boostLevel) * alpha, 0, 1);
  if (!state.boostActive && state.boostLevel < 1e-4) {
    state.boostLevel = 0;
  }

  // Momentum chain gently rewards clean chained energy maneuvers (+0%, +6%, +12%, +18%)
  const chainMult = 1 + state.momentumChain * 0.06;
  // Taper high-speed boost headroom cleanly above 135 m/s so speed stays physically bounded
  const speedHeadroom = clamp(1 - (airspeed - 135) / 85, 0.22, 1.0);
  state.boostThrustFraction =
    state.boostLevel * tuning.boostExtraFrac * chainMult * speedHeadroom;
  state.whipBonusThrustFraction =
    state.whipCarvePulse * tuning.whipBonusFrac * chainMult * speedHeadroom;
  state.controlCrispness = clamp(
    state.whipCarvePulse * 0.16 + state.boostLevel * 0.06 + (state.momentumChain / 3) * 0.05,
    0,
    0.22
  );

  return state;
}
