/**
 * Reusable GLSL ES 3.00 / WebGL2-safe procedural micro-detail, triplanar
 * slope-safe normal perturbation, and PBR surface-calibration helpers
 * (shoreline wetness, frost sheen, wear roughness) for Pillars 1-4.
 *
 * Every GLSL function avoids GLSL ES reserved identifiers, avoids inverted
 * `smoothstep(hi, lo, x)` calls, and guards all `pow`/`normalize`/`inversesqrt`
 * domains against NaN/Inf across desktop and mobile WebGL2 drivers.
 */

import { clamp } from '../sim/math';

/**
 * Trig-free procedural value noise, bounded-octave FBM, ridged multifractal
 * noise, analytical 3D noise gradient, and distance-faded micro-detail helpers.
 * Declares zero uniforms.
 */
export const PROCEDURAL_NOISE_GLSL = /* glsl */ `
float pmHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float pmHash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float pmValueNoise2(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = pmHash12(cell);
  float b = pmHash12(cell + vec2(1.0, 0.0));
  float c = pmHash12(cell + vec2(0.0, 1.0));
  float d = pmHash12(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

vec3 pmValueNoise2Deriv(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = pmHash12(cell);
  float b = pmHash12(cell + vec2(1.0, 0.0));
  float c = pmHash12(cell + vec2(0.0, 1.0));
  float d = pmHash12(cell + vec2(1.0, 1.0));
  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;
  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}

float pmValueNoise3(vec3 p) {
  vec3 cell = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = pmHash13(cell + vec3(0.0, 0.0, 0.0));
  float n100 = pmHash13(cell + vec3(1.0, 0.0, 0.0));
  float n010 = pmHash13(cell + vec3(0.0, 1.0, 0.0));
  float n110 = pmHash13(cell + vec3(1.0, 1.0, 0.0));
  float n001 = pmHash13(cell + vec3(0.0, 0.0, 1.0));
  float n101 = pmHash13(cell + vec3(1.0, 0.0, 1.0));
  float n011 = pmHash13(cell + vec3(0.0, 1.0, 1.0));
  float n111 = pmHash13(cell + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

vec4 pmValueNoise3Deriv(vec3 p) {
  vec3 cell = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  vec3 du = 6.0 * f * (1.0 - f);
  float a = pmHash13(cell + vec3(0.0, 0.0, 0.0));
  float b = pmHash13(cell + vec3(1.0, 0.0, 0.0));
  float c = pmHash13(cell + vec3(0.0, 1.0, 0.0));
  float d = pmHash13(cell + vec3(1.0, 1.0, 0.0));
  float e = pmHash13(cell + vec3(0.0, 0.0, 1.0));
  float g = pmHash13(cell + vec3(1.0, 0.0, 1.0));
  float h = pmHash13(cell + vec3(0.0, 1.0, 1.0));
  float k = pmHash13(cell + vec3(1.0, 1.0, 1.0));
  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = e - a;
  float k4 = a - b - c + d;
  float k5 = a - c - e + h;
  float k6 = a - b - e + g;
  float k7 = -a + b + c - d + e - g - h + k;
  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.z
    + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x
    + k7 * u.x * u.y * u.z;
  vec3 grad = du * vec3(
    k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z,
    k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x,
    k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y
  );
  return vec4(val, grad);
}

float pmFbm2(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  vec2 q = p;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    sum += amp * pmValueNoise2(q);
    norm += amp;
    q = rot * q * 2.03 + vec2(17.13, 31.71);
    amp *= 0.5;
  }
  return norm > 1e-5 ? (sum / norm) : 0.0;
}

float pmFbm3(vec3 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  vec3 q = p;
  for (int i = 0; i < 5; i++) {
    if (i >= octaves) break;
    sum += amp * pmValueNoise3(q);
    norm += amp;
    q = q * 2.07 + vec3(13.7, 29.3, 47.9);
    amp *= 0.5;
  }
  return norm > 1e-5 ? (sum / norm) : 0.0;
}

float pmRidged2(vec2 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  vec2 q = p;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    if (i >= octaves) break;
    float r = 1.0 - abs(pmValueNoise2(q) * 2.0 - 1.0);
    sum += amp * r * r;
    norm += amp;
    q = rot * q * 2.11 + vec2(7.3, 19.9);
    amp *= 0.5;
  }
  return norm > 1e-5 ? (sum / norm) : 0.0;
}

vec3 pmMicroNoiseGrad3(vec3 p) {
  vec4 n0 = pmValueNoise3Deriv(p);
  vec4 n1 = pmValueNoise3Deriv(p * 2.31 + vec3(11.4, 23.8, 5.2));
  return n0.yzw * 0.65 + n1.yzw * (0.35 * 2.31);
}

float pmMicroDetail2(vec2 p, float distToCam, float fadeStart, float fadeEnd) {
  float hi = max(fadeEnd, fadeStart + 0.001);
  float fade = 1.0 - smoothstep(fadeStart, hi, distToCam);
  if (fade <= 1e-4) {
    return 0.0;
  }
  float n = pmFbm2(p, 3) * 0.72 + pmFbm2(p * 3.7 + vec2(9.2, 4.1), 2) * 0.28;
  return (n * 2.0 - 1.0) * fade;
}
`;

/**
 * Slope-safe triplanar blending weights, triplanar micro-noise, and tangent-free
 * Whiteout-style normal perturbation for steep cliffs, overhangs, and terrain.
 * Declares zero uniforms and requires {@link PROCEDURAL_NOISE_GLSL}.
 */
export const TRIPLANAR_NORMAL_GLSL = /* glsl */ `
vec3 pmSafeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  if (lenSq <= 1e-8) {
    return fallback;
  }
  return v * inversesqrt(lenSq);
}

vec3 pmTriplanarWeights(vec3 worldNormal, float sharpness) {
  vec3 an = abs(pmSafeNormalize(worldNormal, vec3(0.0, 1.0, 0.0)));
  float p = clamp(sharpness, 1.0, 12.0);
  vec3 w = vec3(
    pow(max(an.x, 1e-4), p),
    pow(max(an.y, 1e-4), p),
    pow(max(an.z, 1e-4), p)
  );
  float sumW = w.x + w.y + w.z;
  return sumW > 1e-6 ? (w / sumW) : vec3(0.0, 1.0, 0.0);
}

float pmTriplanarMicroNoise(
  vec3 worldPos,
  vec3 worldNormal,
  float scale,
  float sharpness
) {
  vec3 w = pmTriplanarWeights(worldNormal, sharpness);
  float s = max(scale, 1e-4);
  float nx = pmFbm2(worldPos.zy * s, 3);
  float ny = pmFbm2(worldPos.xz * s, 3);
  float nz = pmFbm2(worldPos.xy * s, 3);
  return nx * w.x + ny * w.y + nz * w.z;
}

vec3 pmTriplanarPerturbNormal(
  vec3 worldPos,
  vec3 baseNormal,
  float scale,
  float bumpStrength,
  float sharpness,
  float distToCam,
  float fadeStart,
  float fadeEnd
) {
  vec3 n = pmSafeNormalize(baseNormal, vec3(0.0, 1.0, 0.0));
  float hi = max(fadeEnd, fadeStart + 0.001);
  float fade = 1.0 - smoothstep(fadeStart, hi, distToCam);
  float strength = clamp(bumpStrength, 0.0, 2.0) * fade;
  if (strength <= 1e-4) {
    return n;
  }

  vec3 w = pmTriplanarWeights(n, sharpness);
  float s = max(scale, 1e-4);

  float fineOctW = (1.0 - smoothstep(0.0, hi * 0.65, distToCam)) * 0.24;

  vec3 gx0 = pmValueNoise2Deriv(worldPos.zy * s);
  vec3 gx1 = pmValueNoise2Deriv(worldPos.zy * (s * 2.43) + vec2(17.2, 8.9));
  vec2 dX = gx0.yz * 0.56 + gx1.yz * 0.34;

  vec3 gy0 = pmValueNoise2Deriv(worldPos.xz * s);
  vec3 gy1 = pmValueNoise2Deriv(worldPos.xz * (s * 2.43) + vec2(5.1, 21.4));
  vec2 dY = gy0.yz * 0.56 + gy1.yz * 0.34;

  vec3 gz0 = pmValueNoise2Deriv(worldPos.xy * s);
  vec3 gz1 = pmValueNoise2Deriv(worldPos.xy * (s * 2.43) + vec2(13.6, 3.7));
  vec2 dZ = gz0.yz * 0.56 + gz1.yz * 0.34;

  if (fineOctW > 0.01) {
    vec3 gx2 = pmValueNoise2Deriv(worldPos.zy * (s * 5.71) + vec2(29.3, 4.7));
    vec3 gy2 = pmValueNoise2Deriv(worldPos.xz * (s * 5.71) + vec2(11.8, 33.1));
    vec3 gz2 = pmValueNoise2Deriv(worldPos.xy * (s * 5.71) + vec2(7.4, 19.6));
    dX += gx2.yz * fineOctW;
    dY += gy2.yz * fineOctW;
    dZ += gz2.yz * fineOctW;
  }

  // Tangent-plane height derivatives projected into world space per triplanar axis
  vec3 gradX = vec3(0.0, dX.y, dX.x);
  vec3 gradY = vec3(dY.x, 0.0, dY.y);
  vec3 gradZ = vec3(dZ.x, dZ.y, 0.0);
  vec3 worldGrad = gradX * w.x + gradY * w.y + gradZ * w.z;

  // Remove normal component so cliffs and overhangs perturb strictly along the surface tangent
  vec3 tangentGrad = worldGrad - n * dot(worldGrad, n);
  return pmSafeNormalize(n - tangentGrad * strength, n);
}

vec3 pmTriplanarStrataNormal(
  vec3 worldPos,
  vec3 baseNormal,
  float strataFreq,
  float crackScale,
  float strength,
  float distToCam
) {
  vec3 n = pmSafeNormalize(baseNormal, vec3(0.0, 1.0, 0.0));
  float cliffMask = 1.0 - smoothstep(0.45, 0.88, abs(n.y));
  float fade = 1.0 - smoothstep(60.0, 260.0, distToCam);
  float eff = clamp(strength, 0.0, 2.0) * cliffMask * fade;
  if (eff <= 1e-4) {
    return n;
  }

  float warp = pmFbm2(worldPos.xz * (crackScale * 0.35), 2) * 0.65;
  float strataPhase = (worldPos.y * max(strataFreq, 0.02) + warp) * 6.2831853;
  float strataSlope = cos(strataPhase) * 0.55;
  vec3 strataPerturb = vec3(0.0, strataSlope, 0.0);
  strataPerturb -= n * dot(strataPerturb, n);

  vec3 cracked = pmTriplanarPerturbNormal(
    worldPos,
    n,
    crackScale,
    eff * 0.72,
    4.0,
    distToCam,
    50.0,
    240.0
  );
  return pmSafeNormalize(cracked - strataPerturb * (eff * 0.38), n);
}
`;

/**
 * Dynamic shoreline wetness, temperature-aware frost/rime sheen, and
 * edge/crevice wear roughness calibration helpers.
 * Declares zero uniforms and requires {@link PROCEDURAL_NOISE_GLSL} and
 * {@link TRIPLANAR_NORMAL_GLSL}.
 */
export const SURFACE_CALIBRATION_GLSL = /* glsl */ `
struct PmSurfaceState {
  vec3 albedo;
  float roughness;
  float metalness;
  float sheen;
};

float pmWetnessFactor(
  float worldY,
  float waterLevel,
  float slopeUp,
  float bandHeight,
  float splashZone
) {
  float hAbove = worldY - waterLevel;
  float band = max(bandHeight, 0.05);
  float capillary = 1.0 - smoothstep(0.0, band, max(hAbove, 0.0));
  float submerged = 1.0 - smoothstep(-0.35, 0.05, hAbove);
  float splashBand = 1.0 - smoothstep(0.0, band * 2.1, max(hAbove, 0.0));
  float slopeFactor = mix(0.62, 1.0, smoothstep(0.15, 0.75, clamp(slopeUp, 0.0, 1.0)));
  float splash = clamp(splashZone, 0.0, 1.0) * splashBand * 0.45;
  return clamp((max(capillary, submerged) + splash) * slopeFactor, 0.0, 1.0);
}

PmSurfaceState pmApplyShorelineWetness(
  PmSurfaceState state,
  float wetness,
  float porosity
) {
  float w = clamp(wetness, 0.0, 1.0);
  if (w <= 1e-4) {
    return state;
  }
  float p = clamp(porosity, 0.0, 1.0);
  float metalKeep = 1.0 - clamp(state.metalness, 0.0, 1.0);
  float darkenTarget = mix(0.74, 0.36, p);
  float darken = mix(1.0, darkenTarget, w * metalKeep);
  float wetRough = mix(0.24, 0.075, w);
  state.albedo *= darken;
  state.roughness = clamp(mix(state.roughness, min(state.roughness, wetRough), w * 0.88), 0.04, 0.98);
  state.sheen = max(state.sheen, w * 0.22 * metalKeep);
  return state;
}

PmSurfaceState pmApplyFrostSheen(
  PmSurfaceState state,
  vec3 worldPos,
  vec3 worldNormal,
  vec3 viewDir,
  float frostAmount,
  float ambientTempC
) {
  float tempGate = 1.0 - smoothstep(-2.0, 12.0, ambientTempC);
  float f = clamp(frostAmount, 0.0, 1.0) * tempGate;
  if (f <= 1e-4) {
    return state;
  }
  vec3 n = pmSafeNormalize(worldNormal, vec3(0.0, 1.0, 0.0));
  vec3 v = pmSafeNormalize(viewDir, vec3(0.0, 0.0, 1.0));
  float upMask = smoothstep(0.08, 0.72, n.y);
  float microMask = pmTriplanarMicroNoise(worldPos, n, 1.85, 3.5);
  float coverage = clamp(f * upMask * (0.45 + 0.75 * microMask), 0.0, 1.0);

  float oneMinusNdV = 1.0 - clamp(dot(n, v), 0.0, 1.0);
  float f2 = oneMinusNdV * oneMinusNdV;
  float grazing = f2 * f2;
  float sparkleCell = pmHash13(floor(worldPos * 14.0));
  float glint = smoothstep(0.86, 0.99, sparkleCell) * (0.35 + 0.65 * grazing);

  vec3 frostTint = vec3(0.84, 0.91, 0.98);
  state.albedo = mix(state.albedo, frostTint, coverage * 0.68) + frostTint * (glint * coverage * 0.16);
  float frostRough = mix(0.48, 0.26, clamp(microMask + glint * 0.5, 0.0, 1.0));
  state.roughness = clamp(mix(state.roughness, frostRough, coverage * 0.75), 0.04, 0.98);
  state.sheen = clamp(max(state.sheen, coverage * (0.32 + 0.45 * grazing)), 0.0, 1.0);
  return state;
}

PmSurfaceState pmApplyWearRoughness(
  PmSurfaceState state,
  vec3 worldPos,
  float creviceAO,
  float wearAmount,
  float dustAmount
) {
  float ao = clamp(creviceAO, 0.0, 1.0);
  float wear = clamp(wearAmount, 0.0, 1.0);
  float dust = clamp(dustAmount, 0.0, 1.0);

  float micro = pmFbm3(worldPos * 2.4, 3);
  float ridgeExposure = smoothstep(0.66, 0.96, ao);
  float creviceMask = 1.0 - smoothstep(0.32, 0.82, ao);

  float edgeWear = ridgeExposure * wear * smoothstep(0.38, 0.78, micro);
  float grit = creviceMask * (0.55 * wear + 0.45 * dust);

  vec3 dustColor = vec3(0.56, 0.51, 0.43);
  state.albedo = mix(state.albedo, state.albedo * 1.14 + vec3(0.04), edgeWear * 0.45);
  state.albedo = mix(state.albedo, dustColor * 0.72, clamp(grit * 0.52, 0.0, 0.65));

  float roughDelta = (micro - 0.5) * 0.18 * (0.35 + 0.65 * wear);
  roughDelta -= edgeWear * 0.22;
  roughDelta += grit * 0.26;
  state.roughness = clamp(state.roughness + roughDelta, 0.04, 0.98);
  return state;
}

PmSurfaceState pmCalibratePbrSurface(
  vec3 baseAlbedo,
  float baseRoughness,
  float baseMetalness,
  vec3 worldPos,
  vec3 worldNormal,
  vec3 viewDir,
  float waterLevel,
  float wetBand,
  float porosity,
  float frostAmount,
  float ambientTempC,
  float wearAmount,
  float dustAmount,
  float creviceAO
) {
  PmSurfaceState state;
  state.albedo = max(baseAlbedo, vec3(0.0));
  state.roughness = clamp(baseRoughness, 0.04, 0.98);
  state.metalness = clamp(baseMetalness, 0.0, 1.0);
  state.sheen = 0.0;

  state = pmApplyWearRoughness(state, worldPos, creviceAO, wearAmount, dustAmount);
  float wet = pmWetnessFactor(worldPos.y, waterLevel, worldNormal.y, wetBand, 0.25);
  state = pmApplyShorelineWetness(state, wet, porosity);
  state = pmApplyFrostSheen(state, worldPos, worldNormal, viewDir, frostAmount, ambientTempC);
  return state;
}
`;

/**
 * Full uniform-free procedural materials GLSL library combining noise,
 * triplanar normal perturbation, and PBR surface calibration.
 */
export const PROCEDURAL_MATERIALS_GLSL =
  `${PROCEDURAL_NOISE_GLSL}\n${TRIPLANAR_NORMAL_GLSL}\n${SURFACE_CALIBRATION_GLSL}`;

/**
 * Optional uniform-backed GLSL wrapper for materials that drive Pillars 1-4
 * directly from uniforms. Every declared uniform is referenced below (zero
 * dead uniforms). Requires {@link PROCEDURAL_MATERIALS_GLSL}.
 */
export const PROCEDURAL_MATERIAL_UNIFORM_GLSL = /* glsl */ `
uniform float uPmWaterLevel;
uniform float uPmWetBand;
uniform float uPmFrostAmount;
uniform float uPmAmbientTempC;
uniform float uPmWearAmount;
uniform float uPmDustAmount;
uniform float uPmMicroScale;
uniform float uPmBumpStrength;

vec3 pmPerturbNormalWithUniforms(
  vec3 worldPos,
  vec3 baseNormal,
  float distToCam
) {
  return pmTriplanarPerturbNormal(
    worldPos,
    baseNormal,
    uPmMicroScale,
    uPmBumpStrength,
    4.0,
    distToCam,
    45.0,
    260.0
  );
}

PmSurfaceState pmCalibrateSurfaceWithUniforms(
  vec3 baseAlbedo,
  float baseRoughness,
  float baseMetalness,
  vec3 worldPos,
  vec3 worldNormal,
  vec3 viewDir,
  float porosity,
  float creviceAO
) {
  return pmCalibratePbrSurface(
    baseAlbedo,
    baseRoughness,
    baseMetalness,
    worldPos,
    worldNormal,
    viewDir,
    uPmWaterLevel,
    uPmWetBand,
    porosity,
    uPmFrostAmount,
    uPmAmbientTempC,
    uPmWearAmount,
    uPmDustAmount,
    creviceAO
  );
}
`;

export interface ProceduralMaterialParams {
  waterLevel: number;
  wetBand: number;
  frostAmount: number;
  ambientTempC: number;
  wearAmount: number;
  dustAmount: number;
  microScale: number;
  bumpStrength: number;
}

export interface ProceduralMaterialUniforms {
  uPmWaterLevel: { value: number };
  uPmWetBand: { value: number };
  uPmFrostAmount: { value: number };
  uPmAmbientTempC: { value: number };
  uPmWearAmount: { value: number };
  uPmDustAmount: { value: number };
  uPmMicroScale: { value: number };
  uPmBumpStrength: { value: number };
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Allocate the 8-uniform bag matching {@link PROCEDURAL_MATERIAL_UNIFORM_GLSL}.
 * Reuse across frames via {@link updateProceduralMaterialUniforms}.
 */
export function createProceduralMaterialUniforms(
  defaults: Partial<ProceduralMaterialParams> = {}
): ProceduralMaterialUniforms {
  return {
    uPmWaterLevel: { value: finiteOr(defaults.waterLevel ?? -100, -100) },
    uPmWetBand: { value: Math.max(0.05, finiteOr(defaults.wetBand ?? 1.4, 1.4)) },
    uPmFrostAmount: { value: clamp(finiteOr(defaults.frostAmount ?? 0, 0), 0, 1) },
    uPmAmbientTempC: { value: finiteOr(defaults.ambientTempC ?? 15, 15) },
    uPmWearAmount: { value: clamp(finiteOr(defaults.wearAmount ?? 0.35, 0.35), 0, 1) },
    uPmDustAmount: { value: clamp(finiteOr(defaults.dustAmount ?? 0.2, 0.2), 0, 1) },
    uPmMicroScale: { value: Math.max(0.001, finiteOr(defaults.microScale ?? 0.45, 0.45)) },
    uPmBumpStrength: { value: clamp(finiteOr(defaults.bumpStrength ?? 0.4, 0.4), 0, 2) },
  };
}

/**
 * Zero-GC updater for {@link ProceduralMaterialUniforms}.
 */
export function updateProceduralMaterialUniforms(
  uniforms: ProceduralMaterialUniforms,
  params: ProceduralMaterialParams
): ProceduralMaterialUniforms {
  uniforms.uPmWaterLevel.value = finiteOr(params.waterLevel, -100);
  uniforms.uPmWetBand.value = Math.max(0.05, finiteOr(params.wetBand, 1.4));
  uniforms.uPmFrostAmount.value = clamp(finiteOr(params.frostAmount, 0), 0, 1);
  uniforms.uPmAmbientTempC.value = finiteOr(params.ambientTempC, 15);
  uniforms.uPmWearAmount.value = clamp(finiteOr(params.wearAmount, 0.35), 0, 1);
  uniforms.uPmDustAmount.value = clamp(finiteOr(params.dustAmount, 0.2), 0, 1);
  uniforms.uPmMicroScale.value = Math.max(0.001, finiteOr(params.microScale, 0.45));
  uniforms.uPmBumpStrength.value = clamp(finiteOr(params.bumpStrength, 0.4), 0, 2);
  return uniforms;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  const span = Math.max(hi - lo, 1e-6);
  const t = clamp((x - lo) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * CPU mirror of GLSL `pmWetnessFactor` for gameplay/visual parity checks.
 */
export function computeShorelineWetnessCpu(
  worldY: number,
  waterLevel: number,
  slopeUp: number,
  bandHeight: number,
  splashZone = 0.25
): number {
  if (!Number.isFinite(worldY) || !Number.isFinite(waterLevel)) return 0;
  const hAbove = worldY - waterLevel;
  const band = Math.max(finiteOr(bandHeight, 1.0), 0.05);
  const capillary = 1 - smoothstep01(0, band, Math.max(hAbove, 0));
  const submerged = 1 - smoothstep01(-0.35, 0.05, hAbove);
  const splashBand = 1 - smoothstep01(0, band * 2.1, Math.max(hAbove, 0));
  const slopeFactor = 0.62 + 0.38 * smoothstep01(0.15, 0.75, clamp(finiteOr(slopeUp, 1), 0, 1));
  const splash = clamp(finiteOr(splashZone, 0), 0, 1) * splashBand * 0.45;
  return clamp((Math.max(capillary, submerged) + splash) * slopeFactor, 0, 1);
}
