import * as THREE from 'three';
import { clamp } from '../../sim/math';
import type { WorldClimateId } from '../../sim/climate';

/**
 * Shared WebGL2 program cache key across all four player/craft PBR materials
 * (`Sol`, `Velvet`, `Stardust`, `Chronos-X`) so weathering compiles once.
 */
export const CRAFT_WEATHERING_CACHE_KEY = 'craft-weather-pbr-v1';

/**
 * Uniform block shared by reference across every weathered craft material.
 * Updating `.value` in place updates all craft without cloning or recompiling.
 *
 * `uWeathering` lane layout:
 * - `x`: reentry scorch char [0..1]
 * - `y`: Borealis / sub-zero rime frost [0..1]
 * - `z`: Pelagia marine salt / water streaks [0..1]
 * - `w`: Sahara airborne sand abrasion [0..1]
 */
export interface CraftWeatheringUniforms {
  uWeathering: { value: THREE.Vector4 };
  uScorchGlow: { value: number };
}

/**
 * Pure simulation state for dynamic airframe weathering.
 */
export interface CraftWeatheringState {
  scorch: number;
  scorchGlow: number;
  frost: number;
  wetSalt: number;
  sand: number;
}

/**
 * Environmental and flight inputs driving one weathering step.
 */
export interface CraftWeatheringInput {
  climateId?: WorldClimateId;
  tempC: number;
  humidity: number;
  reentryHeatFactor: number;
  rain?: number;
  seaSpray?: number;
  dust?: number;
  frostCue?: number;
  overWater?: boolean;
  aglMeters?: number;
  speedMs?: number;
  inVacuum?: boolean;
}

/**
 * Material types accepted by {@link applyCraftWeathering}.
 */
export type CraftWeatherableMaterial =
  | THREE.MeshStandardMaterial
  | THREE.MeshPhysicalMaterial;

/** Vertex varying declarations injected before `void main()`. */
export const CRAFT_WEATHERING_VERTEX_PARS = /* glsl */ `
varying vec3 vWeatherLocalPos;
varying vec3 vWeatherLocalNormal;
`;

/** Vertex body injected after `#include <worldpos_vertex>`. */
export const CRAFT_WEATHERING_VERTEX_BODY = /* glsl */ `
vWeatherLocalPos = transformed;
vec3 cwRawNormal = objectNormal;
#ifdef USE_INSTANCING
cwRawNormal = mat3(instanceMatrix) * cwRawNormal;
#endif
float cwNormLen = length(cwRawNormal);
vWeatherLocalNormal = cwNormLen > 0.0001 ? (cwRawNormal / cwNormLen) : vec3(0.0, 1.0, 0.0);
`;

/** Fragment uniforms, varyings, procedural 3D noise helpers, and weathering function. */
export const CRAFT_WEATHERING_FRAGMENT_PARS = /* glsl */ `
uniform vec4 uWeathering;
uniform float uScorchGlow;
varying vec3 vWeatherLocalPos;
varying vec3 vWeatherLocalNormal;

float cwHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float cwNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = cwHash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = cwHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = cwHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = cwHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = cwHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = cwHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = cwHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = cwHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

float cwFbm2(vec3 p) {
  return cwNoise3(p) * 0.65 + cwNoise3(p * 2.17 + vec3(13.1, 7.7, 5.3)) * 0.35;
}

// Craft nose points along -Z, dorsal +Y.
vec3 cwApplyWeathering(inout vec4 cwDiffuse, inout float cwRoughness, inout float cwMetalness) {
  vec3 cwScorchEmissive = vec3(0.0);
  float cwScorchAmt = clamp(uWeathering.x, 0.0, 1.0);
  float cwFrostAmt = clamp(uWeathering.y, 0.0, 1.0);
  float cwWetSaltAmt = clamp(uWeathering.z, 0.0, 1.0);
  float cwSandAmt = clamp(uWeathering.w, 0.0, 1.0);
  float cwGlowAmt = clamp(uScorchGlow, 0.0, 1.0);
  float cwTotal = cwScorchAmt + cwFrostAmt + cwWetSaltAmt + cwSandAmt + cwGlowAmt;

  if (cwTotal > 0.002) {
    float cwNLen = length(vWeatherLocalNormal);
    vec3 cwN = cwNLen > 0.0001 ? (vWeatherLocalNormal / cwNLen) : vec3(0.0, 1.0, 0.0);
    vec3 cwP = vWeatherLocalPos;
    vec3 cwFlowP = vec3(cwP.x * 3.6, cwP.y * 3.6, cwP.z * 0.72);
    float cwForward = smoothstep(0.15, 0.88, -cwN.z);
    float cwAeroForward = smoothstep(0.14, 0.78, -cwN.z);
    float cwNoseGradient = 1.0 - smoothstep(-3.2, 1.2, cwP.z);
    float cwNoseTip = 1.0 - smoothstep(-5.8, -2.5, cwP.z);
    float cwFlatVerticalDamp = 1.0 - 0.84 * smoothstep(0.86, 0.99, -cwN.z) * smoothstep(-3.0, -1.2, cwP.z);
    float cwScorchForward = clamp(
      max(cwAeroForward * (0.28 + 0.72 * cwNoseGradient), cwNoseTip * smoothstep(0.0, 0.30, -cwN.z) * 0.78) * cwFlatVerticalDamp,
      0.0,
      1.0
    );
    float cwBelly = smoothstep(0.10, 0.88, -cwN.y);
    float cwScorchBelly = smoothstep(0.68, 0.96, -cwN.y);
    float cwDorsal = smoothstep(0.08, 0.78, cwN.y);
    float cwFlank = 1.0 - smoothstep(0.32, 0.94, abs(cwN.y));

    if (cwSandAmt > 0.002) {
      float cwSandNoise = cwFbm2(cwFlowP * 1.45 + vec3(4.1, 2.3, 1.7));
      float cwSandMask = cwSandAmt * (0.10 + 0.42 * cwForward * cwFlatVerticalDamp + 0.22 * cwFlank + 0.14 * cwBelly);
      cwSandMask *= smoothstep(0.34, 0.84, cwSandNoise);
      cwSandMask = clamp(cwSandMask, 0.0, 0.36);
      vec3 cwSandAlbedo = vec3(0.68, 0.52, 0.34);
      cwDiffuse.rgb = mix(cwDiffuse.rgb, cwSandAlbedo, cwSandMask * 0.36);
      cwRoughness = mix(cwRoughness, 0.78, cwSandMask * 0.52);
      cwMetalness = mix(cwMetalness, 0.44, cwSandMask * 0.36);
    }

    if (cwWetSaltAmt > 0.002) {
      float cwStreakNoise = cwFbm2(cwFlowP * 1.9 + vec3(-6.4, 3.2, 0.8));
      float cwWetMask = cwWetSaltAmt * (0.24 + 0.50 * cwFlank + 0.30 * cwBelly);
      cwWetMask *= (0.45 + 0.55 * cwStreakNoise);
      cwWetMask = clamp(cwWetMask, 0.0, 0.72);
      cwDiffuse.rgb *= mix(1.0, 0.88, cwWetMask * 0.50);
      cwRoughness = mix(cwRoughness, 0.18, cwWetMask);

      float cwSaltNoise = cwFbm2(cwFlowP * 2.8 + vec3(11.3, -2.7, 5.9));
      float cwSaltEdge = cwWetSaltAmt * smoothstep(0.52, 0.88, cwSaltNoise) * (0.20 + 0.70 * cwFlank);
      cwSaltEdge = clamp(cwSaltEdge, 0.0, 0.38);
      vec3 cwSaltAlbedo = vec3(0.80, 0.84, 0.86);
      cwDiffuse.rgb = mix(cwDiffuse.rgb, cwSaltAlbedo, cwSaltEdge * 0.28);
      cwRoughness = mix(cwRoughness, 0.74, cwSaltEdge * 0.72);
      cwMetalness = mix(cwMetalness, 0.38, cwSaltEdge * 0.45);
    }

    if (cwFrostAmt > 0.002) {
      float cwFrostNoise = cwFbm2(cwP * 2.65 + vec3(2.5, 9.1, -4.3));
      float cwFrostMask = cwFrostAmt * (0.14 + 0.62 * cwDorsal + 0.36 * cwForward);
      cwFrostMask *= smoothstep(0.32, 0.84, cwFrostNoise);
      cwFrostMask = clamp(cwFrostMask, 0.0, 0.56);
      float cwRimeGlint = smoothstep(0.62, 0.92, cwFrostNoise);
      vec3 cwFrostAlbedo = mix(vec3(0.76, 0.87, 0.97), vec3(0.92, 0.97, 1.0), cwRimeGlint * 0.55);
      cwDiffuse.rgb = mix(cwDiffuse.rgb, cwFrostAlbedo, cwFrostMask * 0.48);
      cwRoughness = mix(cwRoughness, mix(0.64, 0.28, cwRimeGlint), cwFrostMask * 0.75);
      cwMetalness = mix(cwMetalness, 0.36, cwFrostMask * 0.46);
    }

    if (cwScorchAmt > 0.002 || cwGlowAmt > 0.002) {
      float cwCharNoise = cwFbm2(cwFlowP * 1.15 + vec3(-3.7, -5.1, 2.9));
      float cwLeadingBias = clamp(0.65 * cwScorchForward + 0.35 * cwScorchBelly, 0.0, 1.0);
      float cwCharMask = cwScorchAmt * cwLeadingBias * smoothstep(0.34, 0.84, cwCharNoise);
      cwCharMask = clamp(cwCharMask, 0.0, 0.44);
      vec3 cwCharAlbedo = vec3(0.05, 0.04, 0.036);
      cwDiffuse.rgb = mix(cwDiffuse.rgb, cwCharAlbedo, cwCharMask * 0.48);
      cwRoughness = mix(cwRoughness, 0.80, cwCharMask * 0.72);
      cwMetalness = mix(cwMetalness, 0.40, cwCharMask * 0.48);

      if (cwGlowAmt > 0.002) {
        float cwHeatZone = clamp(pow(max(cwScorchForward, 0.0), 1.85) + 0.24 * pow(max(cwScorchBelly, 0.0), 2.2), 0.0, 1.0);
        float cwHeatStreak = 0.55 + 0.45 * smoothstep(0.28, 0.84, cwCharNoise);
        float cwHotCore = cwGlowAmt * cwHeatZone * cwHeatStreak;
        vec3 cwEmberColor = mix(vec3(0.95, 0.26, 0.05), vec3(1.0, 0.68, 0.28), smoothstep(0.32, 0.92, cwHotCore));
        cwScorchEmissive = min(cwEmberColor * cwHotCore * 0.48, vec3(0.65));
      }
    }

    cwDiffuse.rgb = clamp(cwDiffuse.rgb, 0.0, 1.0);
    cwRoughness = clamp(cwRoughness, 0.0525, 1.0);
    cwMetalness = clamp(cwMetalness, 0.0, 1.0);
  }
  return cwScorchEmissive;
}
`;

/**
 * Fragment albedo/roughness/metalness weathering call injected after
 * `#include <metalnessmap_fragment>`.
 */
export const CRAFT_WEATHERING_FRAGMENT_BODY = /* glsl */ `
vec3 cwScorchEmissive = cwApplyWeathering(diffuseColor, roughnessFactor, metalnessFactor);
`;

/** Emissive injection placed after `#include <emissivemap_fragment>`. */
export const CRAFT_WEATHERING_FRAGMENT_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += cwScorchEmissive;
`;

type WeatherHookEntry = {
  uniforms: CraftWeatheringUniforms;
  prevOnBeforeCompile: THREE.Material['onBeforeCompile'];
  cacheKeyFn: () => string;
};

const appliedMaterials = new WeakMap<THREE.Material, WeatherHookEntry>();

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function ramp01(lo: number, hi: number, x: number): number {
  return clamp((x - lo) / (hi - lo), 0, 1);
}

function moveToward(cur: number, target: number, maxStep: number): number {
  if (cur < target) return Math.min(target, cur + maxStep);
  if (cur > target) return Math.max(target, cur - maxStep);
  return cur;
}

/**
 * Create a fresh shared uniform container initialized to a clean airframe.
 */
export function createCraftWeatheringUniforms(): CraftWeatheringUniforms {
  return {
    uWeathering: { value: new THREE.Vector4(0, 0, 0, 0) },
    uScorchGlow: { value: 0 },
  };
}

/**
 * Create a zeroed weathering simulation state.
 */
export function createCraftWeatheringState(): CraftWeatheringState {
  return {
    scorch: 0,
    scorchGlow: 0,
    frost: 0,
    wetSalt: 0,
    sand: 0,
  };
}

/**
 * Reset a weathering state in place without allocating.
 */
export function resetCraftWeatheringState(state: CraftWeatheringState): CraftWeatheringState {
  state.scorch = 0;
  state.scorchGlow = 0;
  state.frost = 0;
  state.wetSalt = 0;
  state.sand = 0;
  return state;
}

/**
 * Copy weathering state values into shared uniforms in place (zero GC).
 */
export function syncCraftWeatheringUniforms(
  uniforms: CraftWeatheringUniforms,
  state: CraftWeatheringState
): void {
  uniforms.uWeathering.value.set(
    clamp(finiteOr(state.scorch, 0), 0, 1),
    clamp(finiteOr(state.frost, 0), 0, 1),
    clamp(finiteOr(state.wetSalt, 0), 0, 1),
    clamp(finiteOr(state.sand, 0), 0, 1)
  );
  uniforms.uScorchGlow.value = clamp(finiteOr(state.scorchGlow, 0), 0, 1);
}

/**
 * Advance craft weathering state in place using pure physically motivated
 * accumulation and cooldown curves for reentry, Borealis frost, Pelagia
 * salt/water spray, and Sahara sand abrasion.
 */
export function stepCraftWeatheringState(
  state: CraftWeatheringState,
  input: CraftWeatheringInput,
  dt: number
): CraftWeatheringState {
  state.scorch = clamp(finiteOr(state.scorch, 0), 0, 1);
  state.scorchGlow = clamp(finiteOr(state.scorchGlow, 0), 0, 1);
  state.frost = clamp(finiteOr(state.frost, 0), 0, 1);
  state.wetSalt = clamp(finiteOr(state.wetSalt, 0), 0, 1);
  state.sand = clamp(finiteOr(state.sand, 0), 0, 1);

  if (!Number.isFinite(dt) || dt <= 0) {
    return state;
  }
  const safeDt = Math.min(dt, 1.0);

  const tempC = finiteOr(input.tempC, 15);
  const humidity = clamp(finiteOr(input.humidity, 0.4), 0, 1);
  const heat = clamp(finiteOr(input.reentryHeatFactor, 0), 0, 1);
  const rain = clamp(finiteOr(input.rain, 0), 0, 1);
  const seaSpray = clamp(finiteOr(input.seaSpray, 0), 0, 1);
  const dust = clamp(finiteOr(input.dust, 0), 0, 1);
  const frostCue = clamp(finiteOr(input.frostCue, 0), 0, 1);
  const overWater = Boolean(input.overWater);
  const aglMeters = Math.max(0, finiteOr(input.aglMeters, 500));
  const speedMs = Math.max(0, finiteOr(input.speedMs, 0));
  const inVacuum = Boolean(input.inVacuum);
  const climateId = input.climateId;

  const isBorealis = climateId === 'polar_aurora';
  const isPelagia = climateId === 'open_ocean';
  const isSahara = climateId === 'arid_desert';

  // --- 1. Reentry scorch char & fast-cooling incandescent glow ---
  const glowTau = heat > state.scorchGlow ? 0.35 : 2.6;
  const glowAlpha = 1 - Math.exp(-safeDt / glowTau);
  state.scorchGlow = clamp(state.scorchGlow + (heat - state.scorchGlow) * glowAlpha, 0, 1);

  if (heat > 0.08) {
    const heatNorm = ramp01(0.08, 1.0, heat);
    const scorchTarget = clamp(0.18 + heatNorm * 0.82, 0, 1);
    const scorchAccum = (0.08 + 0.24 * heatNorm) * safeDt;
    if (state.scorch < scorchTarget) {
      state.scorch = moveToward(state.scorch, scorchTarget, scorchAccum);
    }
  } else {
    const scorchCoolRate = inVacuum ? 0.0015 : 0.008 + rain * 0.014;
    state.scorch = moveToward(state.scorch, 0, scorchCoolRate * safeDt);
  }

  // --- 2. Borealis / sub-zero rime frost ---
  const frictionMelt = ramp01(240, 420, speedMs);
  const thermalMelt = heat > 0.1 ? ramp01(0.1, 0.85, heat) * 0.72 : 0;
  if (inVacuum) {
    state.frost = moveToward(state.frost, 0, (0.01 + thermalMelt) * safeDt);
  } else {
    const coldDrive = ramp01(1.0, -20.0, tempC);
    const frostEnv = clamp(
      Math.max(coldDrive * (0.42 + 0.58 * humidity), frostCue) * (isBorealis ? 1.25 : 1.0),
      0,
      1
    );
    const warmMelt = ramp01(2.0, 26.0, tempC) * 0.14;
    const frostMelt = warmMelt + thermalMelt + frictionMelt * 0.09 + rain * (tempC > 2 ? 0.07 : 0);
    if (frostEnv > 0.08 && heat <= 0.1 && tempC <= 2) {
      const targetFrost = frostEnv;
      const accumRate = (0.05 + 0.17 * frostEnv) * safeDt;
      state.frost =
        state.frost < targetFrost
          ? moveToward(state.frost, targetFrost, accumRate)
          : moveToward(state.frost, targetFrost, (0.02 + frostMelt) * safeDt);
    } else {
      state.frost = moveToward(state.frost, 0, Math.max(0.025, frostMelt) * safeDt);
    }
  }

  // --- 3. Pelagia marine salt / water spray streaking ---
  const thermalBake = heat > 0.1 ? ramp01(0.1, 0.85, heat) * 0.62 : 0;
  if (inVacuum) {
    state.wetSalt = moveToward(state.wetSalt, 0, (0.02 + thermalBake) * safeDt);
  } else {
    const lowOceanFactor = overWater
      ? 1 - ramp01(isPelagia ? 90 : 35, isPelagia ? 340 : 180, aglMeters)
      : 0;
    const speedSpray = lowOceanFactor * (0.45 + 0.55 * ramp01(12, 110, speedMs));
    const marineDrive = clamp(
      Math.max(seaSpray, speedSpray * (isPelagia ? 1.0 : 0.72), rain * 0.52) *
        (isPelagia ? 1.2 : 1.0),
      0,
      1
    );
    const dryWarmFactor = ramp01(12, 36, tempC) * (1 - humidity * 0.7);
    const dryRate =
      0.022 + dryWarmFactor * (isSahara ? 0.11 : 0.07) + thermalBake;
    if (marineDrive > 0.08 && heat <= 0.12) {
      const targetWet = marineDrive;
      const accumRate = (0.06 + 0.22 * marineDrive) * safeDt;
      state.wetSalt =
        state.wetSalt < targetWet
          ? moveToward(state.wetSalt, targetWet, accumRate)
          : moveToward(state.wetSalt, targetWet, dryRate * 0.6 * safeDt);
    } else {
      state.wetSalt = moveToward(state.wetSalt, 0, dryRate * safeDt);
    }
  }

  // --- 4. Sahara airborne sand abrasion & dust scour ---
  if (inVacuum) {
    state.sand = moveToward(state.sand, 0, 0.002 * safeDt);
  } else {
    const lowAridFactor = isSahara
      ? (1 - ramp01(25, 280, aglMeters)) * (0.55 + 0.45 * ramp01(15, 140, speedMs))
      : 0;
    const dryAridBoost = 0.55 + 0.45 * (1 - humidity);
    const sandDrive = clamp(
      Math.max(dust * (isSahara ? 1.2 : 1.0), lowAridFactor * 0.85) * dryAridBoost,
      0,
      1
    );
    const washRate = 0.02 + rain * 0.16 + seaSpray * 0.07;
    if (sandDrive > 0.08) {
      const targetSand = sandDrive;
      const accumRate = (0.045 + 0.18 * sandDrive) * safeDt;
      state.sand =
        state.sand < targetSand
          ? moveToward(state.sand, targetSand, accumRate)
          : moveToward(state.sand, targetSand, washRate * 0.5 * safeDt);
    } else {
      state.sand = moveToward(state.sand, 0, washRate * safeDt);
    }
  }

  state.scorch = clamp(state.scorch, 0, 1);
  state.scorchGlow = clamp(state.scorchGlow, 0, 1);
  state.frost = clamp(state.frost, 0, 1);
  state.wetSalt = clamp(state.wetSalt, 0, 1);
  state.sand = clamp(state.sand, 0, 1);
  return state;
}

const getCraftWeatheringCacheKey = (): string => CRAFT_WEATHERING_CACHE_KEY;

function hasWeatheringCacheToken(key: string): boolean {
  return (
    key === CRAFT_WEATHERING_CACHE_KEY ||
    key.startsWith(`${CRAFT_WEATHERING_CACHE_KEY}|`) ||
    key.endsWith(`|${CRAFT_WEATHERING_CACHE_KEY}`) ||
    key.includes(`|${CRAFT_WEATHERING_CACHE_KEY}|`)
  );
}

/**
 * Patch a PBR craft material (`MeshStandardMaterial` or `MeshPhysicalMaterial`)
 * with the shared dynamic weathering shader under one program cache key
 * (`'craft-weather-pbr-v1'`), chaining any prior `customProgramCacheKey` or
 * `onBeforeCompile` hook key. Safe to call repeatedly with the same material.
 */
export function applyCraftWeathering(
  mat: CraftWeatherableMaterial,
  sharedUniforms: CraftWeatheringUniforms
): void {
  const existing = appliedMaterials.get(mat);
  if (existing) {
    mat.customProgramCacheKey = existing.cacheKeyFn;
    if (existing.uniforms !== sharedUniforms) {
      existing.uniforms = sharedUniforms;
      mat.needsUpdate = true;
    }
    return;
  }

  const prevOnBeforeCompile = mat.onBeforeCompile;
  const prevCacheKey = mat.customProgramCacheKey;
  const hasPriorCustomCacheKey =
    typeof prevCacheKey === 'function' &&
    prevCacheKey !== THREE.Material.prototype.customProgramCacheKey &&
    prevCacheKey !== getCraftWeatheringCacheKey;
  const hasPriorOnBeforeCompile =
    typeof prevOnBeforeCompile === 'function' &&
    prevOnBeforeCompile !== THREE.Material.prototype.onBeforeCompile;

  const cacheKeyFn: () => string = hasPriorCustomCacheKey
    ? () => {
        const base = String(prevCacheKey.call(mat) ?? '');
        if (!base) return CRAFT_WEATHERING_CACHE_KEY;
        return hasWeatheringCacheToken(base) ? base : `${base}|${CRAFT_WEATHERING_CACHE_KEY}`;
      }
    : hasPriorOnBeforeCompile
      ? () => {
          const base = prevOnBeforeCompile.toString();
          if (!base) return CRAFT_WEATHERING_CACHE_KEY;
          return hasWeatheringCacheToken(base) ? base : `${base}|${CRAFT_WEATHERING_CACHE_KEY}`;
        }
      : getCraftWeatheringCacheKey;

  const entry: WeatherHookEntry = {
    uniforms: sharedUniforms,
    prevOnBeforeCompile,
    cacheKeyFn,
  };
  appliedMaterials.set(mat, entry);

  mat.customProgramCacheKey = cacheKeyFn;
  mat.onBeforeCompile = (shader, renderer) => {
    const prev = entry.prevOnBeforeCompile;
    if (typeof prev === 'function' && prev !== THREE.Material.prototype.onBeforeCompile) {
      prev.call(mat, shader, renderer);
    }

    const active = entry.uniforms;
    shader.uniforms.uWeathering = active.uWeathering;
    shader.uniforms.uScorchGlow = active.uScorchGlow;

    if (!shader.vertexShader.includes('vWeatherLocalPos')) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <clipping_planes_pars_vertex>',
          `#include <clipping_planes_pars_vertex>\n${CRAFT_WEATHERING_VERTEX_PARS}`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\n${CRAFT_WEATHERING_VERTEX_BODY}`
        );
    }

    if (!shader.fragmentShader.includes('vWeatherLocalPos')) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <clipping_planes_pars_fragment>',
          `#include <clipping_planes_pars_fragment>\n${CRAFT_WEATHERING_FRAGMENT_PARS}`
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>\n${CRAFT_WEATHERING_FRAGMENT_BODY}`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>\n${CRAFT_WEATHERING_FRAGMENT_EMISSIVE}`
        );
    }
  };
  mat.needsUpdate = true;
}
