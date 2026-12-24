/**
 * Pure-TypeScript aerodynamic thermodynamics & ground-effect downwash surface-wake module.
 *
 * Physics implemented (zero Three.js / DOM / WebAudio dependencies, zero per-tick allocations):
 *  1. Magnus-Tetens saturation vapor pressure / dewpoint temperature T_d(T, RH).
 *  2. Isentropic adiabatic suction-peak & wingtip vortex-core cooling:
 *       T_local,K = T_inf,K * (p_local / p_inf)^((gamma - 1) / gamma)
 *     Condensation forms strictly when local expanded temperature drops below dewpoint T_d!
 *  3. Actuator-disc / lifting-line induced downwash velocity:
 *       w_i = L / (rho * V_eff * (pi * b^2 / 2))
 *     coupled to altitude above terrain/water (<= 35 m AGL) to drive physical water spray,
 *     alpine powder snow, desert sand billows, and jungle canopy mist wakes.
 */

import { clamp, smoothstep } from './math';
import type {
  BiomeWeights,
  CraftTierId,
  SurfaceWakeKind,
  TerrainBiomeId,
  WorldClimateId,
} from './types';

const GAS_CONST_DRY_AIR = 287.058; // J / (kg * K)
const GAMMA_AIR = 1.4;
const ISENTROPIC_EXP = (GAMMA_AIR - 1) / GAMMA_AIR; // 2/7 ~= 0.2857143
const KELVIN_OFFSET = 273.15;

// Standard Magnus-Tetens coefficients (Alduchov & Eskridge 1996)
const MAGNUS_A = 17.625;
const MAGNUS_B = 243.04;

export const SURFACE_WAKE_MAX_AGL_M = 35.0;

export interface AeroThermoState {
  dewpointC: number;
  suctionTempC: number;
  tipCoreTempC: number;
  condensationIntensity: number; // 0..1 upper-wing / LEX vapor sheet intensity
  tipVortexCondensation: number; // 0..1 wingtip vortex condensation ribbon intensity
  condensationSpanFraction: number; // 0..1 spanwise fraction of wing covered by vapor sheet
  downwashSpeedMs: number; // m/s induced downwash speed reaching ground/water surface
  surfaceWakeIntensity: number; // 0..1 ground-effect downwash surface wake intensity
  surfaceWakeKind: SurfaceWakeKind;
  surfaceWakeRadiusM: number; // m lateral spread radius of counter-rotating wake pair
}

export interface AeroThermoInput {
  tier: CraftTierId;
  tempC: number; // Local outside air temperature (°C)
  humidity: number; // Relative humidity in [0, 1]
  rho: number; // Local air density (kg/m^3)
  airspeed: number; // True airspeed (m/s)
  dynamicPressure: number; // q = 0.5 * rho * V^2 (Pa)
  cl: number; // Net effective lift coefficient
  prandtlGlauertFactor: number; // Compressibility factor >= 1
  separationX: number; // Flow attachment [0, 1]
  liftTotalN: number; // Total aerodynamic + Coanda lift force (N)
  wingspanM: number; // Craft wingspan / rim diameter (m)
  throttle: number; // 0..1 engine / Coanda blowing power
  aglM: number; // Altitude above local surface (terrain or water) in meters
  overWater: boolean;
  climateId: WorldClimateId;
  biome: TerrainBiomeId;
  biomeWeights?: BiomeWeights;
  dt: number;
}

export function createAeroThermoState(): AeroThermoState {
  return {
    dewpointC: 5,
    suctionTempC: 15,
    tipCoreTempC: 15,
    condensationIntensity: 0,
    tipVortexCondensation: 0,
    condensationSpanFraction: 0,
    downwashSpeedMs: 0,
    surfaceWakeIntensity: 0,
    surfaceWakeKind: 'none',
    surfaceWakeRadiusM: 4,
  };
}

export function cloneAeroThermoState(src?: AeroThermoState): AeroThermoState {
  if (!src) return createAeroThermoState();
  return {
    dewpointC: src.dewpointC,
    suctionTempC: src.suctionTempC,
    tipCoreTempC: src.tipCoreTempC,
    condensationIntensity: src.condensationIntensity,
    tipVortexCondensation: src.tipVortexCondensation,
    condensationSpanFraction: src.condensationSpanFraction,
    downwashSpeedMs: src.downwashSpeedMs,
    surfaceWakeIntensity: src.surfaceWakeIntensity,
    surfaceWakeKind: src.surfaceWakeKind,
    surfaceWakeRadiusM: src.surfaceWakeRadiusM,
  };
}

/**
 * Magnus-Tetens dewpoint temperature T_d(T, RH) in °C.
 * Returns T_d <= T for all valid inputs; NaN/Inf-safe.
 */
export function computeDewpointC(tempC: number, relativeHumidity: number): number {
  const safeT = Number.isFinite(tempC) ? clamp(tempC, -80, 70) : 15;
  const safeRh = Number.isFinite(relativeHumidity) ? clamp(relativeHumidity, 0.01, 1.0) : 0.5;
  const gamma = Math.log(safeRh) + (MAGNUS_A * safeT) / (MAGNUS_B + safeT);
  const denom = Math.max(0.5, MAGNUS_A - gamma);
  const td = (MAGNUS_B * gamma) / denom;
  return Math.min(safeT, Number.isFinite(td) ? td : safeT - 10);
}

/**
 * Computes isentropic adiabatic cooled air temperature (°C) in a low-pressure region
 * characterized by pressure coefficient Cp <= 0:
 *   p_local = p_inf + q * Cp
 *   T_local,K = T_inf,K * (p_local / p_inf)^((gamma - 1) / gamma)
 */
export function computeIsentropicCooledTempC(
  tempC: number,
  ambientPressurePa: number,
  dynamicPressurePa: number,
  cpMin: number
): number {
  const safeT = Number.isFinite(tempC) ? clamp(tempC, -80, 70) : 15;
  const safeP = Number.isFinite(ambientPressurePa)
    ? clamp(ambientPressurePa, 12_000, 260_000)
    : 101_325;
  const safeQ = Number.isFinite(dynamicPressurePa) ? Math.max(0, dynamicPressurePa) : 0;
  const safeCp = Number.isFinite(cpMin) ? Math.min(0, cpMin) : 0;

  const pRatio = clamp((safeP + safeQ * safeCp) / safeP, 0.52, 1.0);
  const tInfK = safeT + KELVIN_OFFSET;
  const tLocalK = tInfK * Math.pow(pRatio, ISENTROPIC_EXP);
  return tLocalK - KELVIN_OFFSET;
}

/**
 * Classifies the ground/water surface medium under the craft for downwash wake visuals.
 * Resolves explicit climate presets first (including Hyperion/Gaia Grand Traverse multi-biome
 * blending) and uses canonical TerrainBiomeId pairings only as fallback.
 */
export function classifySurfaceWakeKind(
  overWater: boolean,
  climateId: WorldClimateId,
  biome: TerrainBiomeId,
  tempC: number,
  biomeWeights?: BiomeWeights
): SurfaceWakeKind {
  if (overWater) return 'water';
  const safeT = Number.isFinite(tempC) ? tempC : 15;
  if (climateId === 'grand_traverse' && biomeWeights) {
    const { alpine, jungle, desert } = biomeWeights;
    if (desert >= alpine && desert >= jungle && desert > 0.25) return 'sand';
    if (alpine >= jungle && alpine > 0.25) return 'snow';
    if (jungle > 0.25) return 'foliage';
  }
  if (climateId === 'arid_desert' || climateId === 'volcanic_caldera') return 'sand';
  if (climateId === 'alpine_mountains' || climateId === 'polar_aurora' || climateId === 'twilight_ridge') return 'snow';
  if (climateId === 'tropical_jungle') return 'foliage';
  if (climateId === 'open_ocean') return 'sand';
  // Canonical biome fallback when climateId is grand_traverse without biomeWeights
  if (biome === 'hyperion_trench' || biome === 'saturnia_spires' || biome === 'obsidian_caldera') {
    return 'sand';
  }
  if (biome === 'aurelia_mesa' || biome === 'aurora_fjord' || biome === 'orion_ridge' || safeT < 1.5) return 'snow';
  if (biome === 'calypso_canyon') return 'foliage';
  return safeT < 2.0 ? 'snow' : 'sand';
}

/**
 * Steps aerodynamic thermodynamics (dewpoint vapor condensation + induced downwash surface wake)
 * strictly in place on `state` and returns `state` (zero heap allocations).
 */
export function stepAeroThermodynamics(
  state: AeroThermoState,
  input: AeroThermoInput
): AeroThermoState {
  const safeT = Number.isFinite(input.tempC) ? clamp(input.tempC, -80, 70) : 15;
  const safeRh = Number.isFinite(input.humidity) ? clamp(input.humidity, 0.01, 1.0) : 0.5;
  const rawRho = Number.isFinite(input.rho) ? Math.max(0, input.rho) : 1.225;
  const inVacuum = rawRho <= 1e-4;
  const highAltFade = smoothstep(0.01, 0.12, rawRho);
  const safeRho = clamp(rawRho, 0.08, 3.5);
  const safeV = Number.isFinite(input.airspeed) ? Math.max(0, input.airspeed) : 0;
  const safeQ = Number.isFinite(input.dynamicPressure)
    ? Math.max(0, input.dynamicPressure)
    : 0.5 * rawRho * safeV * safeV;
  const safeCl = Number.isFinite(input.cl) ? clamp(input.cl, -3.5, 3.5) : 0;
  const safePg = Number.isFinite(input.prandtlGlauertFactor)
    ? clamp(input.prandtlGlauertFactor, 1.0, 2.5)
    : 1.0;
  const safeSep = Number.isFinite(input.separationX) ? clamp(input.separationX, 0, 1) : 1;
  const safeLift = Number.isFinite(input.liftTotalN) ? Math.abs(input.liftTotalN) : 0;
  const safeSpan = Number.isFinite(input.wingspanM) ? clamp(input.wingspanM, 2, 30) : 10;
  const safeThrottle = Number.isFinite(input.throttle) ? clamp(input.throttle, 0, 1.2) : 0;
  const safeAgl = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 500;
  const safeDt = Number.isFinite(input.dt) ? clamp(input.dt, 0, 0.1) : 0;

  // 1. Dewpoint & ambient static pressure via ideal gas law p = rho * R * T_K
  const dewpointC = computeDewpointC(safeT, safeRh);
  const ambientPressurePa = clamp(
    safeRho * GAS_CONST_DRY_AIR * (safeT + KELVIN_OFFSET),
    15_000,
    240_000
  );

  // 2. Suction-peak (upper-wing / LEX) & wingtip vortex-core isentropic cooling
  const absCl = Math.abs(safeCl);
  const tierLexGain =
    input.tier === 'chronos_dart'
      ? 1.22
      : input.tier === 'stardust'
        ? 1.15
        : input.tier === 'velvet_saucer'
          ? 0.92
          : 1.0;
  const cpWing = -(0.2 + 1.35 * absCl + 0.72 * absCl * absCl) * safePg * tierLexGain;
  const cpTip = -(0.35 + 2.05 * absCl + 1.28 * absCl * absCl) * safePg * tierLexGain;

  const suctionTempC = computeIsentropicCooledTempC(safeT, ambientPressurePa, safeQ, cpWing);
  const tipCoreTempC = computeIsentropicCooledTempC(safeT, ambientPressurePa, safeQ, cpTip);

  // Supersaturation subcooling margin below dewpoint (°C)
  const wingSubcoolC = dewpointC - suctionTempC;
  const tipSubcoolC = dewpointC - tipCoreTempC;

  // Coherent suction vapor sheet requires meaningful dynamic speed, air density, and subcooling
  const speedGate = smoothstep(28, 56, safeV);
  const rawWingCond = inVacuum
    ? 0
    : smoothstep(0.15, 5.2, wingSubcoolC) * speedGate * (0.38 + 0.62 * safeSep) * highAltFade;
  const rawTipCond = inVacuum
    ? 0
    : smoothstep(0.1, 4.4, tipSubcoolC) * smoothstep(24, 52, safeV) * highAltFade;

  // 3. Actuator-disc / Trefftz-plane induced downwash + Kelvin image-vortex surface sweep
  //    w_i = L / (rho * V_eff * (pi * b^2 / 2)), far-wake Trefftz downwash = 2 * w_i
  //    Bound circulation Gamma = L / (rho * V_eff * (pi * b / 4))
  //    Mirror-image vortex surface tangential velocity v_surf = 2 * Gamma / (2 * pi * sqrt(h^2 + r_c^2))
  const sweptDiscArea = Math.max(8, 0.5 * Math.PI * safeSpan * safeSpan);
  const vHoverRef = Math.sqrt(safeLift / Math.max(1.0, 2 * safeRho * sweptDiscArea));
  const vEff = Math.hypot(safeV, vHoverRef);
  let trefftzDownwash = (2 * safeLift) / Math.max(120, safeRho * vEff * sweptDiscArea);

  const bPrime = (Math.PI * safeSpan) / 4;
  const boundGamma = safeLift / Math.max(12, safeRho * Math.max(8, vEff) * bPrime);
  const coreRadius = Math.max(1.2, safeSpan * 0.16);
  const imageVortexSweep = boundGamma / (Math.PI * Math.hypot(safeAgl, coreRadius));

  // Tier 2 Velvet Saucer radial Coanda cushion adds direct downward perimeter jet wash at low speed
  if (input.tier === 'velvet_saucer') {
    const hoverMix = 1 / (1 + (safeV / 55) ** 2);
    trefftzDownwash += safeThrottle * 11.5 * (0.35 + 0.65 * hoverMix);
  } else {
    // Minor prop/jet exhaust wash component at very low altitude
    trefftzDownwash += safeThrottle * 2.4 * smoothstep(16, 4, safeAgl);
  }
  trefftzDownwash = clamp(trefftzDownwash, 0, 44);

  // Surface-impingement attenuation with AGL (strongest < 12 m, smoothly zero past 35 m)
  const aglFade = 1 - smoothstep(20, SURFACE_WAKE_MAX_AGL_M, safeAgl);
  const heightAtten = 1 / (1 + Math.pow(safeAgl / Math.max(2.8, safeSpan * 0.78), 1.55));
  // Low-altitude aerodynamic passage slipstream / ground-effect pressure wake over water, snow, or sand
  const passageSweep =
    smoothstep(18, 95, safeV) * safeV * (0.055 + 0.032 * clamp(absCl, 0, 2.0)) * heightAtten;
  const surfaceDownwashMs = inVacuum
    ? 0
    : (trefftzDownwash * heightAtten + imageVortexSweep + passageSweep) * aglFade * highAltFade;

  const surfaceKind =
    !inVacuum && safeAgl <= SURFACE_WAKE_MAX_AGL_M
      ? classifySurfaceWakeKind(
          input.overWater,
          input.climateId,
          input.biome,
          safeT,
          input.biomeWeights
        )
      : 'none';
  const rawWakeIntensity =
    surfaceKind === 'none' ? 0 : smoothstep(0.9, 8.2, surfaceDownwashMs) * aglFade;
  const surfaceWakeRadiusM = safeSpan * (0.46 + 0.52 * clamp(safeAgl / 26, 0, 1));

  // Smooth first-order thermodynamic nucleation/evaporation & wake buildup lag
  const prevCond = Number.isFinite(state.condensationIntensity) ? state.condensationIntensity : 0;
  const prevTip = Number.isFinite(state.tipVortexCondensation) ? state.tipVortexCondensation : 0;
  const prevWake = Number.isFinite(state.surfaceWakeIntensity) ? state.surfaceWakeIntensity : 0;

  const alphaCond = safeDt > 0 ? 1 - Math.exp(-safeDt / 0.085) : 1;
  const alphaWake = safeDt > 0 ? 1 - Math.exp(-safeDt / 0.11) : 1;

  const nextCond = clamp(prevCond + (rawWingCond - prevCond) * alphaCond, 0, 1);
  const nextTip = clamp(prevTip + (rawTipCond - prevTip) * alphaCond, 0, 1);
  const nextWake = clamp(prevWake + (rawWakeIntensity - prevWake) * alphaWake, 0, 1);

  state.dewpointC = dewpointC;
  state.suctionTempC = suctionTempC;
  state.tipCoreTempC = tipCoreTempC;
  state.condensationIntensity = nextCond;
  state.tipVortexCondensation = nextTip;
  state.condensationSpanFraction = clamp(nextCond * 0.88 + nextTip * 0.18, 0, 1);
  state.downwashSpeedMs = surfaceDownwashMs;
  state.surfaceWakeIntensity = nextWake;
  state.surfaceWakeKind = nextWake > 0.01 ? surfaceKind : 'none';
  state.surfaceWakeRadiusM = surfaceWakeRadiusM;

  return state;
}
