import { clamp } from './math';
import type { CraftTierId } from './types';

/**
 * Pure-TypeScript Aeroelasticity, Compressibility & Convective Downwash Module
 * ---------------------------------------------------------------------------
 * Strictly zero Three.js / DOM / WebAudio dependencies and zero per-tick allocations.
 *
 * Implements:
 * 1. Ideal-gas diatomic speed of sound: a(T) = sqrt(gamma * R * T_K)
 * 2. Prandtl-Glauert subsonic compressibility lift-slope correction: 1 / sqrt(1 - M^2)
 * 3. Convective wing-to-tail downwash transport lag: eps_inf = 2 * Cl / (pi * AR), tau = l_t / V
 * 4. Independent port & starboard 2nd-order damped cantilever wing bending + stall-buffet
 *    torsional flutter driven by actual integrated spanwise aerodynamic bending moments.
 */

const GAMMA_AIR = 1.4;
const GAS_CONST_DRY_AIR = 287.058; // J / (kg * K)
const KELVIN_OFFSET = 273.15;

export interface AeroelasticStepOutput {
  bendLeftRad: number;
  bendRightRad: number;
  flutterLeftRad: number;
  flutterRightRad: number;
}

export interface AeroelasticWingState extends AeroelasticStepOutput {
  bendVelLeft: number;
  bendVelRight: number;
}

interface TierStructuralSpec {
  /** Effective root bending stiffness EI_eff (N*m per rad of equivalent tip dihedral deflection) */
  bendingStiffnessNmPerRad: number;
  /** Fundamental cantilever natural frequency omega_n (rad/s) */
  omegaN: number;
  /** Structural + aerodynamic damping ratio zeta */
  dampingRatio: number;
  /** Maximum downward / upward static+dynamic bending deflection limits (rad) */
  minBendRad: number;
  maxBendRad: number;
  /** Aeroelastic stall-buffet flutter amplitude scale (rad at full separation & ref q) */
  flutterAmpRad: number;
  /** Primary torsional/bending buffet frequencies (rad/s) */
  flutterFreqA: number;
  flutterFreqB: number;
}

const TIER_STRUCTURAL_SPECS: Record<CraftTierId, TierStructuralSpec> = {
  // High-aspect-ratio swept aluminum laminar wing — clearly visible elastic dihedral flex!
  sol_drifter: {
    bendingStiffnessNmPerRad: 215_000,
    omegaN: 18.5,
    dampingRatio: 0.36,
    minBendRad: -0.075,
    maxBendRad: 0.145,
    flutterAmpRad: 0.024,
    flutterFreqA: 41.0,
    flutterFreqB: 67.3,
  },
  // Thick lenticular Coandă saucer rim — very stiff monocoque shell with subtle high-freq rim shudder
  velvet_saucer: {
    bendingStiffnessNmPerRad: 680_000,
    omegaN: 29.0,
    dampingRatio: 0.48,
    minBendRad: -0.025,
    maxBendRad: 0.042,
    flutterAmpRad: 0.0085,
    flutterFreqA: 54.0,
    flutterFreqB: 83.1,
  },
  // Swept high-modulus carbon-gold delta wing — crisp athletic flex under extreme high-G pulls
  stardust: {
    bendingStiffnessNmPerRad: 365_000,
    omegaN: 24.0,
    dampingRatio: 0.40,
    minBendRad: -0.052,
    maxBendRad: 0.098,
    flutterAmpRad: 0.015,
    flutterFreqA: 49.5,
    flutterFreqB: 79.7,
  },
  // Forward-swept titanium-emerald waverider — taut supersonic structural response
  chronos_dart: {
    bendingStiffnessNmPerRad: 440_000,
    omegaN: 27.5,
    dampingRatio: 0.44,
    minBendRad: -0.042,
    maxBendRad: 0.082,
    flutterAmpRad: 0.011,
    flutterFreqA: 56.0,
    flutterFreqB: 88.3,
  },
};

export function createAeroelasticWingState(): AeroelasticWingState {
  return {
    bendLeftRad: 0,
    bendVelLeft: 0,
    bendRightRad: 0,
    bendVelRight: 0,
    flutterLeftRad: 0,
    flutterRightRad: 0,
  };
}

export function cloneAeroelasticWingState(
  src?: AeroelasticWingState
): AeroelasticWingState {
  if (!src) return createAeroelasticWingState();
  return {
    bendLeftRad: src.bendLeftRad,
    bendVelLeft: src.bendVelLeft,
    bendRightRad: src.bendRightRad,
    bendVelRight: src.bendVelRight,
    flutterLeftRad: src.flutterLeftRad,
    flutterRightRad: src.flutterRightRad,
  };
}

/**
 * Ideal-gas speed of sound a(T) = sqrt(gamma * R * T_K) in m/s.
 * Examples:
 * - -6°C (Alpine):  ~327.6 m/s
 * - +15°C (ISA):    ~340.3 m/s
 * - +42°C (Sahara): ~355.9 m/s
 */
export function computeSpeedOfSound(tempC: number): number {
  const safeTempC = Number.isFinite(tempC) ? tempC : 15;
  const tempK = clamp(safeTempC + KELVIN_OFFSET, 180, 420);
  return Math.sqrt(GAMMA_AIR * GAS_CONST_DRY_AIR * tempK);
}

/**
 * Prandtl-Glauert subsonic compressibility lift-slope factor: 1 / sqrt(1 - M^2).
 * Smoothly approaches a physical transonic cap at M >= 0.78 to prevent singularity blowup.
 */
export function computePrandtlGlauertFactor(mach: number): number {
  if (!Number.isFinite(mach) || mach <= 0) return 1.0;
  // Smooth asymptotic knee so lift-slope rises physically through M = 0.2..0.75 and saturates cleanly
  const mClamped = Math.min(mach, 0.78);
  const beta = Math.sqrt(Math.max(0.39, 1 - mClamped * mClamped));
  return clamp(1 / beta, 1.0, 1.6);
}

/**
 * Convective wing-to-tail downwash lag:
 *   eps_inf = clamp(2 * Cl_wing / (pi * AR), -0.22, +0.26) rad
 *   tau = clamp(tailArmM / max(15, airspeedMps), 0.03, 0.35) s
 * Uses exact exponential first-order integration so it is unconditionally stable at any dt.
 */
export function stepTailDownwashLag(
  prevDownwashRad: number,
  wingCl: number,
  aspectRatio: number,
  tailArmM: number,
  airspeedMps: number,
  dt: number
): number {
  const safePrev = Number.isFinite(prevDownwashRad) ? prevDownwashRad : 0;
  const safeAr = Number.isFinite(aspectRatio) ? Math.max(2.0, aspectRatio) : 6.5;
  const safeCl = Number.isFinite(wingCl) ? wingCl : 0;
  const safeTailArm = Number.isFinite(tailArmM) ? Math.max(0.5, tailArmM) : 4.45;
  const safeAirspeed = Number.isFinite(airspeedMps) ? Math.max(15, airspeedMps) : 50;
  const safeDt = Number.isFinite(dt) ? dt : 0;
  const epsSteady = clamp((2 * safeCl) / (Math.PI * safeAr), -0.22, 0.26);
  if (safeDt <= 1e-6) return safePrev;
  const tau = clamp(safeTailArm / safeAirspeed, 0.03, 0.35);
  const alpha = 1 - Math.exp(-safeDt / tau);
  return safePrev + (epsSteady - safePrev) * alpha;
}

/**
 * Steps independent port & starboard 2nd-order damped cantilever wing bending modes
 * plus high-frequency stall-buffet aeroelastic flutter. Mutates `state` in place and returns
 * `state` directly (strictly zero per-tick heap allocations).
 *
 * Sign convention:
 * - Positive `bendMomentLeftNm` / `bendMomentRightNm` (upward lift) -> positive `bendLeftRad` / `bendRightRad` (wings flex UP!).
 * - Negative lift (negative-G pushover) -> negative `bendRad` (wings flex DOWN!).
 */
export function stepAeroelasticWings(
  state: AeroelasticWingState,
  tier: CraftTierId,
  bendMomentLeftNm: number,
  bendMomentRightNm: number,
  leftSepX: number,
  rightSepX: number,
  dynamicPressurePa: number,
  turbulence: number,
  dt: number,
  simTime: number
): AeroelasticStepOutput {
  const spec = TIER_STRUCTURAL_SPECS[tier] ?? TIER_STRUCTURAL_SPECS.sol_drifter;
  const safeDt = clamp(Number.isFinite(dt) ? dt : 1 / 120, 0.0001, 0.025);
  const safeSimTime = Number.isFinite(simTime) ? simTime : 0;
  const safeQ = Number.isFinite(dynamicPressurePa) ? Math.max(0, dynamicPressurePa) : 0;
  const safeTurb = Number.isFinite(turbulence) ? clamp(turbulence, 0, 2) : 0;
  const safeLeftSep = Number.isFinite(leftSepX) ? clamp(leftSepX, 0, 1) : 1;
  const safeRightSep = Number.isFinite(rightSepX) ? clamp(rightSepX, 0, 1) : 1;
  if (!Number.isFinite(state.bendLeftRad)) state.bendLeftRad = 0;
  if (!Number.isFinite(state.bendVelLeft)) state.bendVelLeft = 0;
  if (!Number.isFinite(state.bendRightRad)) state.bendRightRad = 0;
  if (!Number.isFinite(state.bendVelRight)) state.bendVelRight = 0;

  const wn = spec.omegaN;
  const wn2 = wn * wn;
  const twoZetaWn = 2 * spec.dampingRatio * wn;

  const targetLeft = clamp(
    (Number.isFinite(bendMomentLeftNm) ? bendMomentLeftNm : 0) / spec.bendingStiffnessNmPerRad,
    spec.minBendRad,
    spec.maxBendRad
  );
  const targetRight = clamp(
    (Number.isFinite(bendMomentRightNm) ? bendMomentRightNm : 0) / spec.bendingStiffnessNmPerRad,
    spec.minBendRad,
    spec.maxBendRad
  );

  // Semi-implicit Euler 2nd-order oscillator (unconditionally stable at 120Hz for wn <= 35 rad/s)
  const accL = wn2 * (targetLeft - state.bendLeftRad) - twoZetaWn * state.bendVelLeft;
  state.bendVelLeft += accL * safeDt;
  state.bendLeftRad = clamp(
    state.bendLeftRad + state.bendVelLeft * safeDt,
    spec.minBendRad * 1.15,
    spec.maxBendRad * 1.15
  );

  const accR = wn2 * (targetRight - state.bendRightRad) - twoZetaWn * state.bendVelRight;
  state.bendVelRight += accR * safeDt;
  state.bendRightRad = clamp(
    state.bendRightRad + state.bendVelRight * safeDt,
    spec.minBendRad * 1.15,
    spec.maxBendRad * 1.15
  );

  // Independent port/starboard aeroelastic stall-buffet + turbulence flutter
  const qScale = safeQ <= 1 ? 0 : clamp(safeQ / 2200, 0, 1.85);
  const sepDeficitL = clamp((1 - safeLeftSep) * 1.15 + safeTurb * 0.35, 0, 1.25);
  const sepDeficitR = clamp((1 - safeRightSep) * 1.15 + safeTurb * 0.35, 0, 1.25);

  const waveL =
    0.62 * Math.sin(safeSimTime * spec.flutterFreqA) +
    0.38 * Math.cos(safeSimTime * spec.flutterFreqB + 0.9);
  const waveR =
    0.62 * Math.sin(safeSimTime * spec.flutterFreqA + 2.1) +
    0.38 * Math.cos(safeSimTime * spec.flutterFreqB + 3.4);

  state.flutterLeftRad =
    qScale === 0
      ? 0
      : clamp(waveL * spec.flutterAmpRad * sepDeficitL * qScale, -0.045, 0.045);
  state.flutterRightRad =
    qScale === 0
      ? 0
      : clamp(waveR * spec.flutterAmpRad * sepDeficitR * qScale, -0.045, 0.045);

  return state;
}
