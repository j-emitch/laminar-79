import { clamp, smoothstep } from '../sim/math';

/**
 * Analytical exponential height-stratified volumetric aerial fog & dual-lobe
 * Mie sun in-scattering module (Pillar 10).
 *
 * Strictly zero dead uniforms, zero GLSL ES reserved words, zero inverted
 * constant smoothsteps, and overflow/cancellation-safe across orbit-to-trench
 * height ranges via symmetric endpoint ordering + 4th-order Horner Taylor
 * expansion for small b * |dy|.
 */

export const DEFAULT_AERIAL_FOG_SCALE_HEIGHT = 115.0;
export const DEFAULT_AERIAL_FOG_ONSET_DIST = 420.0;
export const DEFAULT_AERIAL_FOG_MAX_OPACITY = 0.78;
export const AERIAL_FOG_TAYLOR_THRESHOLD = 0.02;
export const AERIAL_FOG_MIN_HEIGHT_EXPONENT = -2.0;
export const AERIAL_FOG_MAX_HEIGHT_EXPONENT = 60.0;

export interface AerialFogParams {
  density: number;
  y0: number;
  scaleHeight: number;
  onsetDist: number;
  maxOpacity: number;
}

export const DEFAULT_AERIAL_FOG_PARAMS: AerialFogParams = {
  density: 0.00016,
  y0: 0.0,
  scaleHeight: DEFAULT_AERIAL_FOG_SCALE_HEIGHT,
  onsetDist: DEFAULT_AERIAL_FOG_ONSET_DIST,
  maxOpacity: DEFAULT_AERIAL_FOG_MAX_OPACITY,
};

/**
 * Self-contained GLSL ES 1.00 / 3.00 compatible chunk.
 * Prefixed helper names avoid symbol collisions when concatenated alongside
 * `SKY_SCATTER_GLSL` (`hgPhase`) or landmark haze helpers.
 */
export const AERIAL_FOG_GLSL = /* glsl */ `
float aerialFogHgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.0015);
  return (1.0 - g2) / (12.5663706 * denom * sqrt(denom));
}

float evalDualLobeMie(float cosTheta, float gBroad, float gPeak, float peakWeight) {
  float ct = clamp(cosTheta, -1.0, 1.0);
  float wPeak = clamp(peakWeight, 0.0, 1.0);
  float broad = min(aerialFogHgPhase(ct, clamp(gBroad, -0.95, 0.95)), 3.2);
  float peak = min(aerialFogHgPhase(ct, clamp(gPeak, -0.95, 0.95)), 12.0);
  return mix(broad, peak, wPeak);
}

// Analytical average of exp(-b * (y - y0)) along the segment [yCam, yFrag]:
//   (exp(-b * (yCam - y0)) - exp(-b * (yFrag - y0))) / (b * (yFrag - yCam))
// Ordered symmetrically as exp(-a) * (1 - exp(-u)) / u with u = b * |dy| >= 0
// so exp(-u) is bounded in (0, 1], eliminating fp16/fp32 overflow.
// Falls back to a 4th-order Horner Taylor series when u < 0.02 to avoid
// catastrophic cancellation and division by zero as dy -> 0.
float evalAerialHeightFactor(float yCam, float yFrag, float y0, float b) {
  float safeB = max(b, 1e-6);
  float minH = -2.0 / safeB;
  float hA = max(yCam - y0, minH);
  float hB = max(yFrag - y0, minH);
  float hMin = min(hA, hB);
  float hMax = max(hA, hB);
  float a = safeB * hMin;
  if (a >= 60.0) {
    return 0.0;
  }
  float u = safeB * (hMax - hMin);
  float avgUnit = u < 0.02
    ? 1.0 - u * (0.5 - u * (0.16666667 - u * 0.04166667))
    : (1.0 - exp(-min(u, 60.0))) / u;
  return exp(-a) * avgUnit;
}

float evalAerialOpticalDepth(
  float yCam,
  float yFrag,
  float distToCam,
  float onsetDist,
  float density,
  float y0,
  float scaleHeight
) {
  float safeOnset = max(onsetDist, 0.0);
  float safeDist = max(distToCam, 0.0);
  float effDist = max(0.0, safeDist - safeOnset);
  float safeDensity = max(density, 0.0);
  if (effDist <= 1e-4 || safeDensity <= 1e-8) {
    return 0.0;
  }
  float tStart = clamp(safeOnset / max(safeDist, 1e-4), 0.0, 1.0);
  float yStart = mix(yCam, yFrag, tStart);
  float b = 1.0 / max(scaleHeight, 1.0);
  return effDist * safeDensity * evalAerialHeightFactor(yStart, yFrag, y0, b);
}

vec3 evalAerialVolumetricFog(
  vec3 baseCol,
  vec3 camPos,
  vec3 worldPos,
  vec3 sunDir,
  vec3 sunColor,
  vec3 fogBaseColor,
  vec3 horizonSkyColor,
  float density,
  float y0,
  float scaleHeight,
  float onsetDist,
  float cloudShadow,
  float dustFactor,
  float maxOpacity
) {
  vec3 toFrag = worldPos - camPos;
  float distToCam = length(toFrag);
  float opticalDepth = evalAerialOpticalDepth(
    camPos.y,
    worldPos.y,
    distToCam,
    onsetDist,
    density,
    y0,
    scaleHeight
  );
  if (opticalDepth <= 1e-6) {
    return baseCol;
  }
  float fogFactor = clamp(1.0 - exp(-opticalDepth), 0.0, clamp(maxOpacity, 0.0, 1.0));
  vec3 rayDir = distToCam > 1e-4 ? toFrag / distToCam : vec3(0.0, 0.0, -1.0);
  float sunLen = length(sunDir);
  vec3 safeSun = sunLen > 1e-4 ? sunDir / sunLen : vec3(0.0, 1.0, 0.0);
  float cosTheta = dot(rayDir, safeSun);
  float safeDust = clamp(dustFactor, 0.0, 1.0);
  float miePhase = evalDualLobeMie(cosTheta, 0.68, 0.88, 0.28 + 0.14 * safeDust);
  float sunVis = clamp(cloudShadow, 0.0, 1.0);
  float sunElevVis = smoothstep(-0.08, 0.12, safeSun.y);
  float horizonBoost = 1.0 - smoothstep(0.05, 0.55, abs(rayDir.y));
  float mieStrength = (0.13 + 0.12 * safeDust) * (0.55 + 0.45 * horizonBoost) * sunElevVis;
  vec3 scatterBase = mix(fogBaseColor, horizonSkyColor, smoothstep(0.25, 0.90, fogFactor));
  vec3 rawMie = sunColor * (miePhase * mieStrength * (0.16 + 0.84 * sunVis));
  float dustCap = mix(0.52, 0.26, safeDust);
  vec3 mieInScatter = rawMie / (vec3(1.0) + rawMie * (1.0 / max(dustCap, 0.05)));
  float miePeak = max(mieInScatter.r, max(mieInScatter.g, mieInScatter.b));
  vec3 fogColor = scatterBase * (1.0 - min(miePeak, 0.36) * (0.28 + 0.52 * safeDust)) + mieInScatter;
  float fogCeil = mix(0.96, 0.86, safeDust);
  float fogMaxCh = max(fogColor.r, max(fogColor.g, fogColor.b));
  if (fogMaxCh > fogCeil * 0.78) {
    float fExcess = fogMaxCh - fogCeil * 0.78;
    float fHead = fogCeil * 0.22;
    fogColor *= (fogCeil * 0.78 + fHead * (fExcess / (fExcess + fHead))) / max(fogMaxCh, 1e-4);
  }
  return mix(baseCol, fogColor, fogFactor);
}
`;

/**
 * Pure-TS mirror of `aerialFogHgPhase` for deterministic testing and CPU checks.
 */
export function aerialFogHgPhase(cosTheta: number, g: number): number {
  const safeCos = Number.isFinite(cosTheta) ? clamp(cosTheta, -1, 1) : 0;
  const safeG = Number.isFinite(g) ? clamp(g, -0.95, 0.95) : 0;
  const g2 = safeG * safeG;
  const denom = Math.max(1 + g2 - 2 * safeG * safeCos, 0.0015);
  return (1 - g2) / (12.5663706 * denom * Math.sqrt(denom));
}

/**
 * Pure-TS mirror of `evalDualLobeMie`.
 */
export function evalDualLobeMie(
  cosTheta: number,
  gBroad = 0.68,
  gPeak = 0.88,
  peakWeight = 0.28
): number {
  const ct = Number.isFinite(cosTheta) ? clamp(cosTheta, -1, 1) : 0;
  const wPeak = Number.isFinite(peakWeight) ? clamp(peakWeight, 0, 1) : 0.28;
  const broad = Math.min(aerialFogHgPhase(ct, gBroad), 3.2);
  const peak = Math.min(aerialFogHgPhase(ct, gPeak), 12.0);
  return broad + (peak - broad) * wPeak;
}

/**
 * Pure-TS mirror of `evalAerialHeightFactor` matching `AERIAL_FOG_GLSL` exactly.
 */
export function evalAerialHeightFactor(
  yCam: number,
  yFrag: number,
  y0: number,
  b: number
): number {
  if (!Number.isFinite(yCam) || !Number.isFinite(yFrag) || !Number.isFinite(y0) || !Number.isFinite(b)) {
    return 0;
  }
  const safeB = Math.max(b, 1e-6);
  const minH = AERIAL_FOG_MIN_HEIGHT_EXPONENT / safeB;
  const hA = Math.max(yCam - y0, minH);
  const hB = Math.max(yFrag - y0, minH);
  const hMin = Math.min(hA, hB);
  const hMax = Math.max(hA, hB);
  const a = safeB * hMin;
  if (a >= AERIAL_FOG_MAX_HEIGHT_EXPONENT) {
    return 0;
  }
  const u = safeB * (hMax - hMin);
  const avgUnit =
    u < AERIAL_FOG_TAYLOR_THRESHOLD
      ? 1.0 - u * (0.5 - u * (0.16666667 - u * 0.04166667))
      : (1.0 - Math.exp(-Math.min(u, AERIAL_FOG_MAX_HEIGHT_EXPONENT))) / u;
  return Math.exp(-a) * avgUnit;
}

/**
 * Pure-TS mirror of `evalAerialOpticalDepth`.
 */
export function evalAerialOpticalDepth(
  yCam: number,
  yFrag: number,
  distToCam: number,
  onsetDist = DEFAULT_AERIAL_FOG_ONSET_DIST,
  density = DEFAULT_AERIAL_FOG_PARAMS.density,
  y0 = DEFAULT_AERIAL_FOG_PARAMS.y0,
  scaleHeight = DEFAULT_AERIAL_FOG_SCALE_HEIGHT
): number {
  if (
    !Number.isFinite(yCam) ||
    !Number.isFinite(yFrag) ||
    !Number.isFinite(distToCam) ||
    !Number.isFinite(onsetDist) ||
    !Number.isFinite(density) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(scaleHeight)
  ) {
    return 0;
  }
  const safeOnset = Math.max(onsetDist, 0);
  const safeDist = Math.max(distToCam, 0);
  const effDist = Math.max(0, safeDist - safeOnset);
  const safeDensity = Math.max(density, 0);
  if (effDist <= 1e-4 || safeDensity <= 1e-8) {
    return 0;
  }
  const tStart = clamp(safeOnset / Math.max(safeDist, 1e-4), 0, 1);
  const yStart = yCam + (yFrag - yCam) * tStart;
  const b = 1 / Math.max(scaleHeight, 1);
  return effDist * safeDensity * evalAerialHeightFactor(yStart, yFrag, y0, b);
}

/**
 * Pure-TS scalar fog blend factor and dual-lobe Mie in-scattering factor helper.
 */
export function evalAerialFogScatterWeight(
  cosTheta: number,
  rayDirY: number,
  sunDirY: number,
  cloudShadow: number,
  dustFactor: number
): number {
  const safeDust = Number.isFinite(dustFactor) ? clamp(dustFactor, 0, 1) : 0;
  const sunVis = Number.isFinite(cloudShadow) ? clamp(cloudShadow, 0, 1) : 1;
  const safeSunY = Number.isFinite(sunDirY) ? sunDirY : 0.5;
  const safeRayY = Number.isFinite(rayDirY) ? Math.abs(rayDirY) : 0;
  const miePhase = evalDualLobeMie(cosTheta, 0.68, 0.88, 0.28 + 0.14 * safeDust);
  const sunElevVis = smoothstep(-0.08, 0.12, safeSunY);
  const horizonBoost = 1 - smoothstep(0.05, 0.55, safeRayY);
  const mieStrength = (0.13 + 0.12 * safeDust) * (0.55 + 0.45 * horizonBoost) * sunElevVis;
  return miePhase * mieStrength * (0.16 + 0.84 * sunVis);
}
