/**
 * Pure-TypeScript interactive cockpit avionics, bleed-air anti-ice / pitot-heat,
 * 3-mode flight control law (DIRECT / SAS / TRIM-HOLD), and pitot-static pneumatic
 * instrumentation module (Item 4).
 *
 * Strictly zero Three.js / DOM / WebAudio imports, zero per-tick heap allocations,
 * full NaN / Infinity input & state guards.
 */

import { clamp } from './math';
import type { AircraftState, FlightLawMode } from './types';

export const BLEED_ANTI_ICE_THRUST_FRACTION = 0.08;
export const ISA_SEA_LEVEL_RHO = 1.225; // kg/m^3
const ISA_SEA_LEVEL_TEMP_K = 288.15; // K
const ISA_LAPSE_RATE = 0.0065; // K/m
const ISA_DENSITY_EXPONENT = 4.25588; // g / (R * L) - 1
const PITOT_PNEUMATIC_TAU_S = 0.14; // Realistic 1970s pitot-static tubing lag (s)

export interface AvionicsState {
  indicatedAirspeedMs: number; // Pitot-lagged, compressibility-corrected & pitot-ice-affected IAS (m/s)
  calibratedAirspeedMs: number; // Instantaneous true CAS before pneumatic lag / blockage (m/s)
  trueAirspeedMs: number; // True airspeed TAS (m/s)
  densityAltitudeM: number; // True ISA density altitude from local air density (m)
  pitotIceBlockage: number; // 0..1 pitot probe icing blockage when anti-ice is OFF in freezing clouds
  trappedPitotCasMs: number; // Trapped pitot dynamic-pressure equivalent speed when probe freezes (m/s)
  trappedPitotAltM: number; // Altitude at which pitot tube froze (produces authentic baro-drift error!)
  bleedThrustLossFrac: number; // 0.08 when anti-ice bleed air is ON, 0 when OFF
  needleJitterRad: number; // Aerodynamic buffet + rotor mechanical dial tremor (rad)
}

export interface AvionicsStepInput {
  airspeedMs: number;
  dynamicPressurePa: number;
  machNumber: number;
  rhoKgM3: number;
  altitudeM: number;
  tempC: number;
  frostOnGlass: number;
  icingFactor: number;
  buffet: number;
  rotorTurbulence: number;
  antiIceEnabled: boolean;
  dt: number;
  simTime: number;
}

export interface FlightLawAugmentation {
  pitch: number;
  roll: number;
  yaw: number;
  authority: number; // 0..1 normalized series-servo authority
}

export function createAvionicsState(): AvionicsState {
  return {
    indicatedAirspeedMs: 0,
    calibratedAirspeedMs: 0,
    trueAirspeedMs: 0,
    densityAltitudeM: 0,
    pitotIceBlockage: 0,
    trappedPitotCasMs: 0,
    trappedPitotAltM: 0,
    bleedThrustLossFrac: 0,
    needleJitterRad: 0,
  };
}

export function cloneAvionicsState(src?: AvionicsState): AvionicsState {
  if (!src) return createAvionicsState();
  return {
    indicatedAirspeedMs: src.indicatedAirspeedMs,
    calibratedAirspeedMs: src.calibratedAirspeedMs,
    trueAirspeedMs: src.trueAirspeedMs,
    densityAltitudeM: src.densityAltitudeM,
    pitotIceBlockage: src.pitotIceBlockage,
    trappedPitotCasMs: src.trappedPitotCasMs,
    trappedPitotAltM: src.trappedPitotAltM,
    bleedThrustLossFrac: src.bleedThrustLossFrac,
    needleJitterRad: src.needleJitterRad,
  };
}

export function createFlightLawAugmentation(): FlightLawAugmentation {
  return { pitch: 0, roll: 0, yaw: 0, authority: 0 };
}

/**
 * Cycles the 3-mode cockpit Flight Law selector: SAS -> TRIM_HOLD -> DIRECT -> SAS.
 */
export function nextFlightLawMode(current: FlightLawMode): FlightLawMode {
  if (current === 'SAS') return 'TRIM_HOLD';
  if (current === 'TRIM_HOLD') return 'DIRECT';
  return 'SAS';
}

/**
 * Computes true ISA Density Altitude (meters) from local air density rho (kg/m^3):
 *   sigma = rho / 1.225
 *   h_d   = (T_0 / L) * (1 - sigma^(1 / 4.25588))
 * Hot thin Sahara air yields high positive density altitude; cold dense alpine air yields lower/negative DA.
 */
export function computeDensityAltitudeM(rhoKgM3: number): number {
  const safeRho = Number.isFinite(rhoKgM3) ? clamp(rhoKgM3, 0.08, 3.5) : ISA_SEA_LEVEL_RHO;
  const sigma = safeRho / ISA_SEA_LEVEL_RHO;
  const da = (ISA_SEA_LEVEL_TEMP_K / ISA_LAPSE_RATE) * (1 - Math.pow(sigma, 1 / ISA_DENSITY_EXPONENT));
  return clamp(Number.isFinite(da) ? da : 0, -3500, 18000);
}

/**
 * Computes compressible pitot impact-pressure Indicated Airspeed (m/s) for a classic 1970s
 * diaphragm-calibrated airspeed indicator (uncorrected for Mach compressibility error):
 *   q_c = q * (1 + M^2 / 4 + M^4 / 40)
 *   V_IAS = sqrt(2 * q_c / rho_0)
 */
export function computeCalibratedAirspeedMs(dynamicPressurePa: number, machNumber: number): number {
  const safeQ = Number.isFinite(dynamicPressurePa) ? Math.max(0, dynamicPressurePa) : 0;
  const safeM = Number.isFinite(machNumber) ? clamp(machNumber, 0, 0.92) : 0;
  const m2 = safeM * safeM;
  const qc = safeQ * (1 + 0.25 * m2 + 0.025 * m2 * m2);
  return Math.sqrt((2 * qc) / ISA_SEA_LEVEL_RHO);
}

/**
 * Steps pitot-static pneumatic instrumentation, pitot-probe icing/thawing, density altitude,
 * bleed-air thrust penalty, and aerodynamic buffet needle jitter strictly in place on `state`.
 * Returns `state` directly (strictly zero heap allocations).
 */
export function stepAvionics(state: AvionicsState, input: AvionicsStepInput): AvionicsState {
  const safeTas = Number.isFinite(input.airspeedMs) ? Math.max(0, input.airspeedMs) : 0;
  const safeQ = Number.isFinite(input.dynamicPressurePa) ? Math.max(0, input.dynamicPressurePa) : 0;
  const safeMach = Number.isFinite(input.machNumber) ? clamp(input.machNumber, 0, 0.95) : 0;
  const safeRho = Number.isFinite(input.rhoKgM3) ? clamp(input.rhoKgM3, 0.08, 3.5) : ISA_SEA_LEVEL_RHO;
  const safeAlt = Number.isFinite(input.altitudeM) ? clamp(input.altitudeM, -500, 20000) : 0;
  const safeTempC = Number.isFinite(input.tempC) ? clamp(input.tempC, -80, 70) : 15;
  const safeFrost = Number.isFinite(input.frostOnGlass) ? clamp(input.frostOnGlass, 0, 1) : 0;
  const safeIce = Number.isFinite(input.icingFactor) ? clamp(input.icingFactor, 0, 1) : 0;
  const safeBuffet = Number.isFinite(input.buffet) ? clamp(input.buffet, 0, 1) : 0;
  const safeRotor = Number.isFinite(input.rotorTurbulence) ? clamp(input.rotorTurbulence, 0, 1) : 0;
  const safeDt = Number.isFinite(input.dt) ? clamp(input.dt, 0, 0.1) : 0;
  const safeTime = Number.isFinite(input.simTime) ? input.simTime : 0;

  const casMs = computeCalibratedAirspeedMs(safeQ, safeMach);
  const densityAltM = computeDensityAltitudeM(safeRho);
  const bleedFrac = input.antiIceEnabled ? BLEED_ANTI_ICE_THRUST_FRACTION : 0;

  // Recover sanitized previous state fields
  let pitotIce = Number.isFinite(state.pitotIceBlockage) ? clamp(state.pitotIceBlockage, 0, 1) : 0;
  let trappedCas = Number.isFinite(state.trappedPitotCasMs) ? Math.max(0, state.trappedPitotCasMs) : casMs;
  let trappedAlt = Number.isFinite(state.trappedPitotAltM) ? state.trappedPitotAltM : safeAlt;
  let iasMs = Number.isFinite(state.indicatedAirspeedMs) ? Math.max(0, state.indicatedAirspeedMs) : casMs;

  if (safeDt <= 0) {
    // Frame-0 / reset snapshot: initialize cleanly with zero lag
    iasMs = casMs;
    trappedCas = casMs;
    trappedAlt = safeAlt;
    if (input.antiIceEnabled) pitotIce = 0;
  } else {
    // 1. Pitot-tube icing & bleed-air / pitot-heat thawing ODE
    const prevBlock = pitotIce;
    if (input.antiIceEnabled) {
      // Active bleed-air pitot heater clears blockage rapidly (~1.1 s from full freeze)
      pitotIce = Math.max(0, pitotIce - 0.88 * safeDt);
    } else if (safeTempC > 1.5) {
      // Natural warm-air melt
      pitotIce = Math.max(0, pitotIce - (0.32 + 0.06 * (safeTempC - 1.5)) * safeDt);
    } else if (safeTempC < 0.0 && (safeFrost > 0.06 || safeIce > 0.08)) {
      // Supercooled water droplets accrete onto unheated pitot probe opening
      const severity = Math.max(safeFrost, safeIce);
      pitotIce = Math.min(1, pitotIce + (0.14 + 0.28 * severity) * safeDt);
    } else {
      pitotIce = Math.max(0, pitotIce - 0.04 * safeDt);
    }

    // Track ambient pitot state while clear; latch frozen pitot total pressure once iced past 0.20
    if (pitotIce < 0.2) {
      trappedCas = casMs;
      trappedAlt = safeAlt;
    } else if (prevBlock < 0.2 && pitotIce >= 0.2) {
      trappedCas = iasMs;
      trappedAlt = safeAlt;
    }

    // 2. First-order pneumatic pitot-static lag (tau = 0.14 s) + authentic blocked-pitot
    //    trapped-pressure error (climb lowers static pressure -> falsely higher IAS; descent -> lower IAS)
    const blockedTargetMs = clamp(trappedCas + (safeAlt - trappedAlt) * 0.12, 0, 260);
    const targetIas = casMs * (1 - pitotIce) + blockedTargetMs * pitotIce;
    const effTau = PITOT_PNEUMATIC_TAU_S * (1 + pitotIce * 1.8);
    const lagAlpha = 1 - Math.exp(-safeDt / effTau);
    iasMs = clamp(iasMs + (targetIas - iasMs) * lagAlpha, 0, 260);
  }

  // 3. Deterministic multi-harmonic mechanical dial jitter driven by stall buffet & leeward rotors
  const jitterAmp = clamp(safeBuffet * 0.055 + safeRotor * 0.035 + pitotIce * 0.015, 0, 0.085);
  const needleJitterRad =
    jitterAmp > 0.001
      ? jitterAmp * (0.64 * Math.sin(safeTime * 47.0) + 0.36 * Math.cos(safeTime * 73.0))
      : 0;

  state.indicatedAirspeedMs = iasMs;
  state.calibratedAirspeedMs = casMs;
  state.trueAirspeedMs = safeTas;
  state.densityAltitudeM = densityAltM;
  state.pitotIceBlockage = pitotIce;
  state.trappedPitotCasMs = trappedCas;
  state.trappedPitotAltM = trappedAlt;
  state.bleedThrustLossFrac = bleedFrac;
  state.needleJitterRad = needleJitterRad;
  return state;
}

/**
 * Unified 3-Mode Flight Control Law Augmentation (DIRECT / SAS / TRIM_HOLD),
 * mutating `out` strictly in place (zero allocations).
 *
 * - DIRECT:    Raw mechanical/manual authority (zero augmentation, zero AoA cushion).
 * - SAS:       Classic 1970s hydromechanical rate dampers + neutral wing-leveller + soft AoA cushion
 *              (identical to original T1 Mechanical Governor; mild rate damping on T2/T3 if engaged).
 * - TRIM_HOLD: Active hands-off pitch & bank attitude hold + rate damping when pilot releases stick;
 *              immediately yields to manual stick inputs and re-captures new attitude on release.
 */
export function computeFlightLawAugmentation(
  out: FlightLawAugmentation,
  craft: AircraftState,
  alpha: number,
  qBody: number
): FlightLawAugmentation {
  const ctl = craft.controls;
  const mode: FlightLawMode = ctl.flightLaw ?? (ctl.governorActive ? 'SAS' : 'DIRECT');

  if (mode === 'DIRECT' || craft._physiology?.glocActive) {
    ctl._holdEngaged = false;
    ctl.sasAuthority = 0;
    out.pitch = 0;
    out.roll = 0;
    out.yaw = 0;
    out.authority = 0;
    return out;
  }

  const safeQ = Number.isFinite(qBody) ? Math.max(0, qBody) : 0;
  const safeAlpha = Number.isFinite(alpha) ? clamp(alpha, -1.5, 1.5) : 0;
  const sched = clamp(3600 / Math.max(600, safeQ), 0.45, 1.6);
  const wx = Number.isFinite(craft.omega.x) ? craft.omega.x : 0;
  const wy = Number.isFinite(craft.omega.y) ? craft.omega.y : 0;
  const wz = Number.isFinite(craft.omega.z) ? craft.omega.z : 0;
  const beta = Number.isFinite(craft.aero?.beta) ? clamp(craft.aero.beta, -1.2, 1.2) : 0;
  const ctlPitch = Number.isFinite(ctl.pitch) ? clamp(ctl.pitch, -1, 1) : 0;
  const ctlRoll = Number.isFinite(ctl.roll) ? clamp(ctl.roll, -1, 1) : 0;
  const isT1 = craft.tier === 'sol_drifter';

  // Pure scalar attitude extraction from sanitized unit quaternion (strictly zero-GC!)
  const qxRaw = Number.isFinite(craft.quat.x) ? craft.quat.x : 0;
  const qyRaw = Number.isFinite(craft.quat.y) ? craft.quat.y : 0;
  const qzRaw = Number.isFinite(craft.quat.z) ? craft.quat.z : 0;
  const qwRaw = Number.isFinite(craft.quat.w) ? craft.quat.w : 1;
  const qNorm = Math.hypot(qxRaw, qyRaw, qzRaw, qwRaw);
  const invQ = qNorm > 1e-6 ? 1 / qNorm : 1;
  const qx = qNorm > 1e-6 ? qxRaw * invQ : 0;
  const qy = qNorm > 1e-6 ? qyRaw * invQ : 0;
  const qz = qNorm > 1e-6 ? qzRaw * invQ : 0;
  const qw = qNorm > 1e-6 ? qwRaw * invQ : 1;

  const rightY = 2 * (qx * qy + qw * qz);
  const upY = 1 - 2 * (qx * qx + qz * qz);
  const fwdY = 2 * (qw * qx - qy * qz);
  const pitchCos = Math.hypot(rightY, upY);
  const attitudeValid = clamp((pitchCos - 0.25) / 0.35, 0, 1);
  const bankRad = Math.atan2(-rightY, upY); // + = right wing down
  const pitchRad = Math.asin(clamp(fwdY, -1, 1)); // + = nose up

  // Base rate dampers (sign conventions: +pitch -> +omega.x, +roll -> -omega.z, +yaw -> -omega.y)
  const tierGain = isT1 ? 1.0 : 0.62;
  let pitch = -0.44 * sched * wx * tierGain;
  let roll = 0.32 * sched * wz * tierGain;
  let yaw = (0.35 * sched * wy + 0.24 * beta) * tierGain;

  let lim = isT1 ? 0.35 : 0.24;

  if (mode === 'SAS') {
    ctl._holdEngaged = false;
    if (isT1) {
      // Classic T1 wing-leveller near neutral stick + subtle banked-turn elevator support
      const neutral = clamp(1 - Math.abs(ctlRoll) / 0.18, 0, 1);
      const bankWindow = clamp(1 - (Math.abs(bankRad) - 0.75) / 0.35, 0, 1) * attitudeValid;
      roll -= 0.55 * bankRad * neutral * bankWindow;
      if (Math.abs(bankRad) > 0.06 && Math.abs(ctlPitch) < 0.35) {
        pitch += 0.08 * Math.sin(Math.abs(bankRad)) * bankWindow * (1 - Math.abs(ctlPitch) / 0.35);
      }
      // Soft AoA cushion near stall break (bounded so full back-stick still overrides into dynamic stall;
      // suspended during G-LOC so an unconscious slumped stick genuinely departs into stall!)
      if (!craft._physiology?.glocActive) {
        if (safeAlpha > 0.22 && ctlPitch > 0) {
          pitch -= ctlPitch * clamp((safeAlpha - 0.22) / 0.12, 0, 0.35);
        } else if (safeAlpha < -0.2 && ctlPitch < 0) {
          pitch -= ctlPitch * clamp((-safeAlpha - 0.2) / 0.12, 0, 0.35);
        }
      }
    }
  } else {
    // TRIM_HOLD mode: active hands-off pitch & bank attitude hold (disabled during G-LOC blackout!)
    lim = isT1 ? 0.42 : 0.32;
    const stickNeutral = Math.abs(ctlPitch) < 0.12 && Math.abs(ctlRoll) < 0.12;
    if (stickNeutral && attitudeValid > 0.35 && !craft._physiology?.glocActive) {
      if (!ctl._holdEngaged) {
        ctl._holdEngaged = true;
        ctl._holdPitchRad = clamp(pitchRad, -0.48, 0.48);
        // Snap small residual banks (< 7°) cleanly to wings-level; hold steeper banks up to 38° hands-off!
        ctl._holdBankRad = Math.abs(bankRad) < 0.122 ? 0 : clamp(bankRad, -0.66, 0.66);
      }
      const holdPitch = Number.isFinite(ctl._holdPitchRad) ? ctl._holdPitchRad! : 0;
      const holdBank = Number.isFinite(ctl._holdBankRad) ? ctl._holdBankRad! : 0;
      const pitchErr = clamp(holdPitch - pitchRad, -0.5, 0.5);
      const bankErr = clamp(holdBank - bankRad, -0.7, 0.7);
      pitch += pitchErr * 1.35 * attitudeValid - 0.18 * sched * wx;
      roll += bankErr * 1.15 * attitudeValid + 0.14 * sched * wz;
    } else {
      // Pilot is actively commanding pitch/roll: release hold latch so manual flight feels crisp
      ctl._holdEngaged = false;
    }
  }

  pitch = clamp(pitch, -lim, lim);
  roll = clamp(roll, -lim, lim);
  yaw = clamp(yaw, -lim, lim);
  const authority = clamp(Math.max(Math.abs(pitch), Math.abs(roll), Math.abs(yaw)) / lim, 0, 1);
  ctl.sasAuthority = authority;

  out.pitch = pitch;
  out.roll = roll;
  out.yaw = yaw;
  out.authority = authority;
  return out;
}
