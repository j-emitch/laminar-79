import type { ClimateConfig } from '../sim/climate';
import { clamp, smoothstep } from '../sim/math';

/**
 * Zero-GC CPU EV100 dynamic ACES auto-exposure controller (Pillar 12).
 *
 * Computes relative scene luminance analytically on CPU (< 0.02 ms/frame) with
 * strictly zero GPU readback, driving `renderer.toneMappingExposure` with
 * asymmetric eye/iris adaptation:
 *   - `tau_bright = 0.35s` (fast stop-down when scene gets brighter)
 *   - `tau_dark   = 1.1s`  (slow dark-adaptation when scene gets darker)
 * Strictly clamped to `[0.78, 1.32]`.
 */

export const AUTO_EXPOSURE_MIN = 0.78;
export const AUTO_EXPOSURE_MAX = 1.32;
export const AUTO_EXPOSURE_BASELINE = 1.02;
export const AUTO_EXPOSURE_REF_EV100 = 13.0;
export const AUTO_EXPOSURE_TAU_BRIGHT = 0.35;
export const AUTO_EXPOSURE_TAU_DARK = 1.1;
export const AUTO_EXPOSURE_EV_STRENGTH = 0.28;

export interface AutoExposureInput {
  /** Vertical component of normalized sun direction (`-1..1`). */
  sunDirY: number;
  /** `dot(camFwd, sunDir)` (`-1..1`, `+1` looking directly into sun). */
  sunViewDot: number;
  /** Precomputed climate linear albedo brightness (`0..1`). */
  climateAlbedoBrightness: number;
  /** Direct solar irradiance from `SolarOcclusionSample.directSunlight` (`0..1`). */
  shadowProbe: number;
  /** Camera depth below water surface in meters (`>= 0`). */
  underwaterDepth: number;
  /** Aerothermal reentry plasma intensity (`0..1`). */
  reentryHeatFactor: number;
}

export interface AutoExposureTargetResult {
  ev100: number;
  targetExposure: number;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Allocation-free sRGB hex color parser returning ITU-R BT.709 linear luminance (`0..1`).
 */
export function hexColorToLinearLuma(hex: string, fallback = 0.25): number {
  if (typeof hex !== 'string') return fallback;
  const start = hex.charCodeAt(0) === 35 ? 1 : 0; // '#'
  const len = hex.length - start;
  let rByte = 0;
  let gByte = 0;
  let bByte = 0;
  if (len === 6) {
    const r0 = hexNibble(hex.charCodeAt(start));
    const r1 = hexNibble(hex.charCodeAt(start + 1));
    const g0 = hexNibble(hex.charCodeAt(start + 2));
    const g1 = hexNibble(hex.charCodeAt(start + 3));
    const b0 = hexNibble(hex.charCodeAt(start + 4));
    const b1 = hexNibble(hex.charCodeAt(start + 5));
    if (r0 < 0 || r1 < 0 || g0 < 0 || g1 < 0 || b0 < 0 || b1 < 0) return fallback;
    rByte = (r0 << 4) | r1;
    gByte = (g0 << 4) | g1;
    bByte = (b0 << 4) | b1;
  } else if (len === 3) {
    const r0 = hexNibble(hex.charCodeAt(start));
    const g0 = hexNibble(hex.charCodeAt(start + 1));
    const b0 = hexNibble(hex.charCodeAt(start + 2));
    if (r0 < 0 || g0 < 0 || b0 < 0) return fallback;
    rByte = (r0 << 4) | r0;
    gByte = (g0 << 4) | g0;
    bByte = (b0 << 4) | b0;
  } else {
    return fallback;
  }
  const r = srgbToLinear(rByte / 255);
  const g = srgbToLinear(gByte / 255);
  const b = srgbToLinear(bByte / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Computes a scalar linear albedo brightness (`0.05..1.0`) for a world climate.
 * Intended to be called once on world/preset change and cached on the caller.
 */
export function computeClimateAlbedoBrightness(
  climate: Pick<ClimateConfig, 'groundBounceHex' | 'skyHorizonHex' | 'hazeColorHex' | 'sunColorHex'>
): number {
  const groundLum = hexColorToLinearLuma(climate.groundBounceHex, 0.2);
  const horizonLum = hexColorToLinearLuma(climate.skyHorizonHex, 0.4);
  const hazeLum = hexColorToLinearLuma(climate.hazeColorHex, 0.35);
  const sunLum = hexColorToLinearLuma(climate.sunColorHex, 0.9);
  return clamp(groundLum * 0.48 + horizonLum * 0.28 + hazeLum * 0.14 + sunLum * 0.1, 0.05, 1.0);
}

/**
 * Computes target EV100 from current lighting and optical inputs without allocating.
 */
export function computeAutoExposureEv100(input: AutoExposureInput): number {
  const sunElev = clamp(finiteOr(input.sunDirY, 0.5), -1, 1);
  const sunDot = clamp(finiteOr(input.sunViewDot, 0), -1, 1);
  const albedo = clamp(finiteOr(input.climateAlbedoBrightness, 0.28), 0.04, 1.0);
  const sunVis = clamp(finiteOr(input.shadowProbe, 1), 0, 1);
  const depth = Math.max(0, finiteOr(input.underwaterDepth, 0));
  const reentry = clamp(finiteOr(input.reentryHeatFactor, 0), 0, 1);

  const dayFactor = 0.24 + 0.76 * smoothstep(-0.12, 0.72, sunElev);
  const shadeFactor = 0.52 + 0.48 * sunVis;
  const albedoFactor = 0.62 + 1.35 * albedo;
  const sunPos = sunDot > 0 ? sunDot : 0;
  const glareFactor = 1.0 + 0.68 * sunPos * sunPos * sunPos * smoothstep(-0.08, 0.15, sunElev);
  const underwaterFactor = Math.exp(-Math.min(depth, 120) * 0.032);
  const reentryFactor = 1.0 + 0.95 * reentry * reentry;

  const sceneLum = Math.max(
    0.02,
    dayFactor * shadeFactor * albedoFactor * glareFactor * underwaterFactor * reentryFactor
  );
  return AUTO_EXPOSURE_REF_EV100 + Math.log2(sceneLum);
}

/**
 * Maps an EV100 scene reading to a clamped ACES exposure multiplier `[0.78, 1.32]`.
 */
export function ev100ToExposure(ev100: number): number {
  const safeEv = finiteOr(ev100, AUTO_EXPOSURE_REF_EV100);
  const deltaEv = safeEv - AUTO_EXPOSURE_REF_EV100;
  const raw = AUTO_EXPOSURE_BASELINE * Math.pow(2, -deltaEv * AUTO_EXPOSURE_EV_STRENGTH);
  if (!Number.isFinite(raw)) return AUTO_EXPOSURE_BASELINE;
  return clamp(raw, AUTO_EXPOSURE_MIN, AUTO_EXPOSURE_MAX);
}

/**
 * Convenience pure target evaluator (allocates only the caller-owned `out` object if provided).
 */
export function computeAutoExposureTarget(
  input: AutoExposureInput,
  out?: AutoExposureTargetResult
): AutoExposureTargetResult {
  const ev100 = computeAutoExposureEv100(input);
  const targetExposure = ev100ToExposure(ev100);
  if (out) {
    out.ev100 = ev100;
    out.targetExposure = targetExposure;
    return out;
  }
  return { ev100, targetExposure };
}

/**
 * Applies one asymmetric exponential smoothing step toward `targetExposure`.
 * Uses `tau_bright = 0.35s` when stopping down (`target < current`) and
 * `tau_dark = 1.1s` when opening up (`target > current`).
 */
export function stepAutoExposure(currentExposure: number, targetExposure: number, dt: number): number {
  const safeCurrent = clamp(finiteOr(currentExposure, AUTO_EXPOSURE_BASELINE), AUTO_EXPOSURE_MIN, AUTO_EXPOSURE_MAX);
  const safeTarget = clamp(finiteOr(targetExposure, AUTO_EXPOSURE_BASELINE), AUTO_EXPOSURE_MIN, AUTO_EXPOSURE_MAX);
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 10) : 0;
  if (safeDt === 0) return safeCurrent;
  const tau = safeTarget < safeCurrent ? AUTO_EXPOSURE_TAU_BRIGHT : AUTO_EXPOSURE_TAU_DARK;
  const alpha = 1 - Math.exp(-safeDt / tau);
  return clamp(safeCurrent + (safeTarget - safeCurrent) * alpha, AUTO_EXPOSURE_MIN, AUTO_EXPOSURE_MAX);
}

/**
 * Creates a reusable zero-GC `AutoExposureInput` record initialized to clear daylight defaults.
 */
export function createAutoExposureInput(): AutoExposureInput {
  return {
    sunDirY: 0.56,
    sunViewDot: 0,
    climateAlbedoBrightness: 0.28,
    shadowProbe: 1,
    underwaterDepth: 0,
    reentryHeatFactor: 0,
  };
}

/**
 * Stateful zero-GC dynamic ACES auto-exposure controller.
 * Call `update(input, dt)` once per frame and assign the returned scalar to
 * `renderer.toneMappingExposure`.
 */
export class AutoExposureController {
  private currentExposure: number;
  private targetExposure: number;
  private currentEv100: number;

  constructor(initialExposure = AUTO_EXPOSURE_BASELINE) {
    const clamped = clamp(finiteOr(initialExposure, AUTO_EXPOSURE_BASELINE), AUTO_EXPOSURE_MIN, AUTO_EXPOSURE_MAX);
    this.currentExposure = clamped;
    this.targetExposure = clamped;
    this.currentEv100 = AUTO_EXPOSURE_REF_EV100;
  }

  public update(input: AutoExposureInput, dt: number): number {
    const ev100 = computeAutoExposureEv100(input);
    const target = ev100ToExposure(ev100);
    this.currentEv100 = ev100;
    this.targetExposure = target;
    this.currentExposure = stepAutoExposure(this.currentExposure, target, dt);
    return this.currentExposure;
  }

  public reset(exposure = AUTO_EXPOSURE_BASELINE): void {
    const clamped = clamp(finiteOr(exposure, AUTO_EXPOSURE_BASELINE), AUTO_EXPOSURE_MIN, AUTO_EXPOSURE_MAX);
    this.currentExposure = clamped;
    this.targetExposure = clamped;
    this.currentEv100 = AUTO_EXPOSURE_REF_EV100;
  }

  public getExposure(): number {
    return this.currentExposure;
  }

  public getTargetExposure(): number {
    return this.targetExposure;
  }

  public getEv100(): number {
    return this.currentEv100;
  }
}
