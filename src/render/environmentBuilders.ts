import { bakeLavaVeins, LAVA_VEINS_GLSL } from './lavaVeins';
import { SALT_PAN_GLSL, SANDSTONE_GLSL, saltWorks } from './aridMaterials';
import { loadScan, OUTCROP_GLSL, SCAN_GLSL } from './surfaceScans';
import { disposeBranchAtlas, retainBranchAtlas } from './branchAtlas';
import { createAlpinePineGeometry, createCoastalPalmGeometry, createRainforestGeometry } from './treeBranches';
import * as THREE from 'three';
import { finishSampling } from './sampling';
import { COAST, coastalPatch } from './coastalPatch';
import { cloudShadowUniforms } from './cloudShadows';
import { PIER_LIMIT, pierBreaks, riverWaterPatch } from './riverWaterPatch';
import { type GroundCover, groundStands, terrainShelter } from './terrainShelter';
import { courseClearance, getBiomeParkourAnchors, trackClearance } from './courseClearance';
import { basaltBeds } from '../sim/surface/basalt';
import { getFixedDockFootprint, getPrimaryDockOrigin } from '../sim/surface/shoreDocksData';
import { buildTrailWear, TRAIL_GLSL } from './trailWear';
import { waterfallCurtain } from './waterfallCurtain';
import { computeWaterfallWindDeflection } from '../sim/atmosphereDynamics';
import {
  CLOUD_FIELD_SPAN,
  CLOUD_WIND_VX,
  CLOUD_WIND_VZ,
  getSharedCloudCells,
  type CloudCellDef,
} from '../sim/climate';
import { clamp, smoothstep } from '../sim/math';
import type { ScenicLandmarkDef, TerrainField } from '../sim/terrain';
import type { CalibrationRing, ClimateConfig, WaterfallDef } from '../sim/types';
import { WATER_WAVE_DEPTH_ATTEN_M, getWaterWaveProfile } from '../surface/waterWaves';

export { CLOUD_FIELD_SPAN, CLOUD_WIND_VX, CLOUD_WIND_VZ, getSharedCloudCells, type CloudCellDef };

import {
  SWELL_EPOCH, oceanGravity, packetGLSL, radialClusterCoord, SWELL_GLSL, swellScale, TERRAIN_SPAN, WATER_SEGMENTS, TERRAIN_CENTER_X, TERRAIN_CENTER_Z,
} from '../sim/swell';
import {
  VORONOI_CAUSTICS_GLSL,
  disposeSharedCausticsTexture,
  getSharedCausticsTexture,
} from './causticsShader';
import { AERIAL_FOG_GLSL } from './atmosphericFog';
import { PROCEDURAL_MATERIALS_GLSL } from './proceduralMaterials';
import { SUBSURFACE_SCATTER_GLSL } from './subsurfaceShaders';
import {
  CONTACT_AO_GLSL,
  createContactAOUniforms,
  updateContactOccluders,
  type ContactOccludersInput,
} from './ambientOcclusion';
import {
  applyPlanarClipPass,
  computeWaterClipY,
  createPlanarClipUniforms,
  enableReflectionLayer,
  REFLECTION_LAYER,
  registerPlanarClipTarget,
} from './planarReflection';
export { TERRAIN_SPAN, WATER_SEGMENTS, TERRAIN_CENTER_X, TERRAIN_CENTER_Z };
export const TERRAIN_SEGMENTS = 256;


export type SharedCloudCellLike = CloudCellDef;

let sharedDummyShadowTex: THREE.DataTexture | null = null;

/**
 * Returns a persistent 1x1 white RGBA DataTexture so custom shadow-receiving shaders
 * compile and run with zero WebGL sampler warnings even before a live shadow map attaches.
 */
function getSafeDummyShadowMap(): THREE.DataTexture {
  if (!sharedDummyShadowTex) {
    const data = new Uint8Array([255, 255, 255, 255]);
    sharedDummyShadowTex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    sharedDummyShadowTex.needsUpdate = true;
  }
  return sharedDummyShadowTex;
}

/**
 * Disposes persistent module-level WebGL caches owned by environmentBuilders
 * and resets them to null so subsequent builds recreate them lazily if needed.
 */
export function disposeEnvironmentStaticCaches(): void {
  if (sharedDummyShadowTex) {
    sharedDummyShadowTex.dispose();
    sharedDummyShadowTex = null;
  }
  disposeSharedCausticsTexture();
  disposeBranchAtlas();
}

const fallbackCloudCellsCache = new Map<string, readonly SharedCloudCellLike[]>();

function hashClimateSeed(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Resolve the shared deterministic multi-strata cloud cell field from `src/sim/climate.ts`
 * (`getSharedCloudCells`), with a matching 3-stratum deterministic fallback on `[-1600, +1600)`
 * so 3D cloud clusters, ground/water/prop shadows, god-ray cloud gaps, and physics stay 100% synced.
 */
export function resolveSharedCloudCells(climate: ClimateConfig): readonly SharedCloudCellLike[] {
  const sharedCells = getSharedCloudCells(climate);
  if (Array.isArray(sharedCells) && sharedCells.length > 0) {
    return sharedCells;
  }

  const cacheKey = `${climate.id}:${climate.cloudBaseY}:${climate.cloudTopY}:${climate.cloudDensity.toFixed(3)}`;
  const cached = fallbackCloudCellsCache.get(cacheKey);
  if (cached) return cached;

  let rng = (hashClimateSeed(climate.id) ^ 0x19790711) >>> 0;
  const nextRand = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  const cells: SharedCloudCellLike[] = [];
  const thickness = Math.max(45, climate.cloudTopY - climate.cloudBaseY);
  const dens = clamp(climate.cloudDensity, 0.08, 1.0);

  // Stratum 0: 28 primary convective cumulus / stratocumulus towers
  const cumulusCount = 28;
  const gridCols = 7;
  const gridRows = 4;
  const cellW = CLOUD_FIELD_SPAN / gridCols;
  const cellH = CLOUD_FIELD_SPAN / gridRows;
  for (let i = 0; i < cumulusCount; i++) {
    const gx = i % gridCols;
    const gz = Math.floor(i / gridCols);
    const cx = -CLOUD_FIELD_SPAN * 0.5 + (gx + 0.18 + nextRand() * 0.64) * cellW;
    const cz = -CLOUD_FIELD_SPAN * 0.5 + (gz + 0.18 + nextRand() * 0.64) * cellH;
    const radiusX = 145 + nextRand() * 145;
    const radiusZ = 135 + nextRand() * 135;
    cells.push({
      cx,
      cz,
      radiusX,
      radiusZ,
      heightY: climate.cloudBaseY + nextRand() * thickness * 0.25,
      thickness: thickness * (0.68 + nextRand() * 0.36),
      density: clamp(dens * (0.78 + nextRand() * 0.38), 0.12, 1.0),
      stratum: 0,
    });
  }

  // Stratum 1: 18 mid-altitude altocumulus wave patches (cloudBaseY + 240m)
  for (let i = 0; i < 18; i++) {
    cells.push({
      cx: (nextRand() - 0.5) * CLOUD_FIELD_SPAN,
      cz: (nextRand() - 0.5) * CLOUD_FIELD_SPAN,
      radiusX: 165 + nextRand() * 155,
      radiusZ: 95 + nextRand() * 95,
      heightY: climate.cloudBaseY + 240 + (nextRand() - 0.5) * 36,
      thickness: 32 + nextRand() * 26,
      density: clamp(dens * (0.58 + nextRand() * 0.34), 0.10, 0.88),
      stratum: 1,
    });
  }

  // Stratum 2: 14 high-altitude cirrus ice-crystal filament bands (cloudBaseY + 580m)
  for (let i = 0; i < 14; i++) {
    cells.push({
      cx: (nextRand() - 0.5) * CLOUD_FIELD_SPAN,
      cz: (nextRand() - 0.5) * CLOUD_FIELD_SPAN,
      radiusX: 240 + nextRand() * 220,
      radiusZ: 68 + nextRand() * 64,
      heightY: climate.cloudBaseY + 580 + (nextRand() - 0.5) * 48,
      thickness: 18 + nextRand() * 16,
      density: clamp(0.36 + dens * 0.42, 0.18, 0.82),
      stratum: 2,
    });
  }

  fallbackCloudCellsCache.set(cacheKey, cells);
  return cells;
}

/**
 * Four-step Newton-Raphson inverse of radialClusterCoord(u) on [-1, 1] -> [-1, 1].
 */
function inverseRadialCluster(s: number): number {
  const sc = clamp(s, -1, 1);
  let u = sc;
  for (let i = 0; i < 4; i++) {
    const u2 = u * u;
    const f = u * (0.38 + 0.62 * u2) - sc;
    const df = 0.38 + 1.86 * u2;
    u -= f / df;
  }
  return clamp(u, -1, 1);
}

function resolveHazeDensity(climate: ClimateConfig): number {
  if (typeof climate.hazeDensity === 'number' && Number.isFinite(climate.hazeDensity) && climate.hazeDensity > 0) {
    return climate.hazeDensity;
  }
  return 0.00018 + climate.baseHumidity * 0.0001 + climate.dustIntensity * 0.00014;
}

export interface SkyDomeHandle {
  mesh: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
  applyClimate(climate: ClimateConfig): void;
  update(simTime: number): void;
  dispose?(): void;
}

export interface TerrainVisualHandle {
  mesh: THREE.Mesh;
  reflectionMesh: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
  addGroundCover?: GroundCover;
  saltStation?: ScenicLandmarkDef;
  update(
    simTime: number,
    playerPos: { x: number; y: number; z: number },
    playerAgl: number,
    groundEffect: number
  ): void;
  setSunShadow?: (shadowMap: THREE.Texture | null, shadowMatrix: THREE.Matrix4, enabled: boolean) => void;
  setNearSunShadow?: (
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    nearCenter?: { x: number; y: number; z: number },
    nearRadius?: number
  ) => void;
  setShadowTapCount?: (count: number) => void;
  setContactOccluders?: (occluders: ContactOccludersInput) => void;
  setPlanarClipPass?: (enabled: boolean, clipY?: number) => void;
  setCausticsChromatic?: (enabled: boolean) => void;
}

export interface WaterVisualHandle {
  mesh: THREE.Mesh;
  uniforms: Record<string, THREE.IUniform>;
  update(
    simTime: number,
    playerPos: { x: number; y: number; z: number },
    playerVel: { x: number; y: number; z: number },
    playerAgl: number,
    overWater: boolean,
    surfaceBoard?: boolean
  ): void;
  setSunShadow?: (shadowMap: THREE.Texture | null, shadowMatrix: THREE.Matrix4, enabled: boolean) => void;
  setNearSunShadow?: (
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    nearCenter?: { x: number; y: number; z: number },
    nearRadius?: number
  ) => void;
  setShadowTapCount?: (count: number) => void;
  setCausticsChromatic?: (enabled: boolean) => void;
  setPlanarReflection?: (
    reflectionMap: THREE.Texture | null,
    reflectionMatrix: THREE.Matrix4,
    enabled: boolean,
    waterClipY?: number
  ) => void;
  setContactOccluders?: (occluders: ContactOccludersInput) => void;
}

export interface WaterfallVisualHandle {
  group: THREE.Group;
  uniformsList: Record<string, THREE.IUniform>[];
  update(simTime: number, windX?: number, windZ?: number, gravityMs2?: number): void;
}

export interface VolumetricGodRaysHandle {
  mesh: THREE.InstancedMesh;
  uniforms: Record<string, THREE.IUniform>;
  update(simTime: number, playerPos: { x: number; y: number; z: number }): void;
  setGodRayCount?: (count: number) => void;
}

export interface CloudDeckHandle {
  mesh: THREE.InstancedMesh;
  uniforms: Record<string, THREE.IUniform>;
  strataMeshes?: THREE.InstancedMesh[];
  godRaysMesh?: THREE.InstancedMesh;
  godRaysUniforms?: Record<string, THREE.IUniform>;
  setGodRayCount?: (count: number) => void;
  update(simTime: number, playerPos: { x: number; y: number; z: number }): void;
}

export interface WeatherParticlesHandle {
  mesh: THREE.InstancedMesh;
  uniforms: Record<string, THREE.IUniform>;
  update(
    simTime: number,
    playerPos: { x: number; y: number; z: number },
    playerAgl: number,
    overWater: boolean,
    rainAmount: number,
    dustAmount: number
  ): void;
}

export interface BiomePropsHandle {
  meshes: THREE.InstancedMesh[];
  uniformsList: Record<string, THREE.IUniform>[];
  update(simTime: number): void;
  setSunShadow?: (shadowMap: THREE.Texture | null, shadowMatrix: THREE.Matrix4, enabled: boolean) => void;
  setShadowTapCount?: (count: number) => void;
}

// ============================================================================
// Shared GLSL Building Blocks: Sin-Free Procedural Noise & Rayleigh + Mie Sky
// ============================================================================

export const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float vnoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

float fbm2(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise2(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return v;
}

float fbm2Fast(vec2 p) {
  float v = 0.58 * vnoise2(p);
  p = mat2(0.80, -0.60, 0.60, 0.80) * p * 2.07 + vec2(13.4, 21.9);
  v += 0.29 * vnoise2(p);
  p = mat2(0.80, -0.60, 0.60, 0.80) * p * 2.05 + vec2(9.2, 11.3);
  v += 0.13 * vnoise2(p);
  return v;
}

float ridgedNoise2(vec2 p) {
  return 1.0 - abs(vnoise2(p) * 2.0 - 1.0);
}

float fbm3Fast(vec3 p) {
  float v = 0.64 * vnoise3(p);
  v += 0.36 * vnoise3(p * 2.07 + vec3(13.1, 7.7, 19.3));
  return v;
}

// Unified cloud shadow field drifting at exact (+5.2, +2.4) m/s across the 3200m wrapped domain
float evalCloudShadow(
  vec2 worldXZ,
  float surfaceY,
  vec3 sunDir,
  float simTime,
  float cloudDensity,
  float cloudBaseY
) {
  if (cloudDensity <= 0.04) return 1.0;
  float altGap = max(0.0, cloudBaseY - surfaceY);
  vec2 projXZ = worldXZ + sunDir.xz * (altGap / max(sunDir.y, 0.22));
  vec2 drifted = projXZ - vec2(5.2, 2.4) * simTime;
  vec2 wrapped = mod(drifted + 1600.0, 3200.0) - 1600.0;
  vec2 q = wrapped * 0.00148;
  float warp = vnoise2(q * 1.45 + vec2(4.2, 9.1));
  float cover = fbm2Fast(q + vec2(warp * 0.68, -warp * 0.54));

  // Coherent 3200m cell-lattice cumulus core mask synced with shared cloud cells
  vec2 cellGrid = (wrapped + 1600.0) / vec2(457.1428, 800.0);
  vec2 cellId = floor(cellGrid);
  vec2 cellLocal = fract(cellGrid) - 0.5;
  vec2 jitter = vec2(hash12(cellId + vec2(3.7, 1.9)) - 0.5, hash12(cellId + vec2(8.3, 5.1)) - 0.5) * 0.36;
  float cellDist = length((cellLocal - jitter) * vec2(1.18, 1.45));
  float cellPuff = 1.0 - smoothstep(0.14, 0.58, cellDist);
  float combinedCover = clamp(cover * 0.68 + cellPuff * 0.44, 0.0, 1.0);

  float threshLo = clamp(0.64 - cloudDensity * 0.32, 0.26, 0.70);
  float threshHi = threshLo + 0.23;
  float shadowMask = smoothstep(threshLo, threshHi, combinedCover) * clamp(cloudDensity * 1.35, 0.0, 1.0);
  return mix(1.0, 0.34, shadowMask);
}

float evalCloudShadow(vec2 worldXZ, float uTime, float uCloudDensity) {
  return evalCloudShadow(worldXZ, 0.0, vec3(-0.52, 0.58, -0.63), uTime, uCloudDensity, 360.0);
}
`;

export const SKY_SCATTER_GLSL = /* glsl */ `
// Unified cloud drift velocity (+5.2, +2.4) m/s on 3200m periodic domain (matches evalCloudShadow)
const vec2 SKY_CLOUD_DRIFT_VEL = vec2(5.2, 2.4);

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.0015);
  return (1.0 - g2) / (12.5663706 * denom * sqrt(denom));
}

vec3 evalRayleighMieSky(
  vec3 dir,
  vec3 sunDir,
  vec3 sunCol,
  vec3 zenithCol,
  vec3 horizonCol,
  vec3 hazeCol,
  vec3 groundBounce,
  float dustFactor,
  float humidity,
  bool includeSunDisc
) {
  vec3 d = normalize(dir);
  // Lock shallow negative elevation band (d.y in [-0.18, 0.015]) to the exact horizon mist
  // elevation (0.015) used by terrain & water edge-melt so the 2060m horizon rim is 100% seamless!
  float effY = max(d.y, 0.015);
  float mu = clamp(effY, 0.0, 1.0);
  vec3 scatterDir = d.y >= 0.015 ? d : normalize(vec3(d.x, 0.015, d.z));
  float cosTheta = dot(scatterDir, sunDir);

  // Crisp photographic Rayleigh sky dome gradient with deep sapphire/cobalt zenith
  float zenithCurve = pow(mu, 0.34);
  vec3 deepZenith = zenithCol * vec3(0.75, 0.89, 1.12);
  vec3 rayleigh = mix(horizonCol * 0.72, deepZenith, zenithCurve);
  rayleigh = mix(rayleigh, deepZenith * 0.64, pow(mu, 1.42) * 0.46);

  // Tight natural horizon scattering band (avoids milky grey/beige wash in Pelagia & Sahara mid-sky!)
  float horDensity = exp(-abs(effY) * (9.4 - dustFactor * 2.4 - humidity * 1.1));
  float cosPos = max(cosTheta, 0.0);
  float sunAzim = pow(cosPos, 3.2);
  float sunBackGlow = pow(cosPos, 1.5);

  // Physically inspired Mie forward-scattering golden solar aureole (energy-conserved at high dust)
  float safeDust = clamp(dustFactor, 0.0, 1.0);
  float mieBroad = min(hgPhase(cosTheta, 0.68), 3.4);
  float mieHalo = min(hgPhase(cosTheta, 0.90), 14.0);
  vec3 mieTint = mix(sunCol, mix(sunCol, hazeCol, 0.42), safeDust * 0.62);

  vec3 sky = rayleigh;
  sky = mix(sky, hazeCol * 0.78, horDensity * (0.28 + humidity * 0.15 + safeDust * 0.18));
  vec3 skyMie = mieTint * (mieBroad * (0.22 + safeDust * 0.18 + humidity * 0.09) + sunAzim * horDensity * (0.22 + safeDust * 0.14));
  skyMie += sunCol * mieHalo * (0.048 + safeDust * 0.025) * smoothstep(-0.08, 0.06, effY);
  skyMie = skyMie / (vec3(1.0) + skyMie * mix(0.85, 2.25, safeDust));
  sky = sky * (1.0 - min(max(skyMie.r, max(skyMie.g, skyMie.b)), 0.30) * safeDust * 0.65) + skyMie;

  // Subtle opposing horizon alpenglow tint near sun-grazing elevation
  float lowSunFactor = 1.0 - smoothstep(0.28, 0.68, sunDir.y);
  sky += mix(sunCol, vec3(1.0, 0.76, 0.54), 0.48) * horDensity * (0.06 + 0.12 * sunBackGlow) * lowSunFactor;
  // Warm the solar aureole and keep the opposite side of the sky cool.
  // The same radiance is sampled by water, airborne haze and reflections.
  vec3 duskTint = mix(vec3(0.70, 0.85, 1.04), vec3(1.06, 0.82, 0.62), sunAzim);
  sky *= mix(vec3(1.0), duskTint, lowSunFactor * (1.0 - safeDust * 0.52));

  // Transition to deep nadir ONLY well below the distant ground rim (d.y < -0.18 -> -0.45)
  // so d.y in [0.0, -0.18] matches terrain/water edge-melt skyAerial luminance with zero seam!
  if (d.y < -0.18) {
    vec3 nadirCol = mix(sky * 0.90, mix(hazeCol * 0.82, groundBounce * 0.66, 0.55), 1.0 - smoothstep(-0.50, -0.18, d.y));
    sky = mix(sky, nadirCol, 1.0 - smoothstep(-0.45, -0.18, d.y));
  }

  // Hue-preserving luminance soft rolloff preserves warm Sahara amber-ochre sky gradients without clipping white
  float horizonCeil = mix(mix(0.94, 0.88, safeDust), 1.12, smoothstep(0.02, 0.24, max(d.y, 0.0)));
  float maxSkyCh = max(sky.r, max(sky.g, sky.b));
  if (maxSkyCh > horizonCeil * 0.72) {
    float sExcess = maxSkyCh - horizonCeil * 0.72;
    float sHead = horizonCeil * 0.28;
    sky *= (horizonCeil * 0.72 + sHead * (sExcess / (sExcess + sHead))) / max(maxSkyCh, 1e-4);
  }

  if (includeSunDisc && d.y > 0.02) {
    float rawCos = dot(d, sunDir);
    float horizonAtten = smoothstep(0.02, 0.10, d.y);
    float corona = min(hgPhase(rawCos, 0.965), 42.0) * 0.026;
    float sunDisc = smoothstep(0.99918, 0.99966, rawCos);
    sky += sunCol * corona * horizonAtten;
    sky += sunCol * sunDisc * 2.5 * horizonAtten;
  }

  return sky;
}
`;

const SUN_SHADOW_AND_CLOUD_CELLS_GLSL = /* glsl */ `
const float SHADOW_UNPACK_DOWNSCALE = 255.0 / 256.0;
const vec3 SHADOW_PACK_FACTORS = vec3(1.0, 256.0, 256.0 * 256.0);
const vec4 SHADOW_UNPACK_FACTORS = vec4(
  SHADOW_UNPACK_DOWNSCALE / SHADOW_PACK_FACTORS,
  1.0 / (256.0 * 256.0 * 256.0)
);

float unpackShadowDepthRGBA(const in vec4 v) {
  return dot(v, SHADOW_UNPACK_FACTORS);
}

// Tier-scaled single-fetch rotated Vogel-disk PCF sun shadow (ULTRA=9, HIGH=5, BALANCED/PERF=4; gated > 360m)
float evalSunShadowMap(
  sampler2D shadowMap,
  mat4 shadowMatrix,
  float hasShadow,
  vec3 worldPos,
  vec3 worldNormal,
  vec3 sunDir,
  float distToCam,
  float shadowTapCount
) {
  if (hasShadow < 0.5 || distToCam > 360.0) return 1.0;

  float ndl = clamp(dot(worldNormal, sunDir), 0.0, 1.0);
  float ndlFade = smoothstep(0.08, 0.28, ndl);
  if (ndlFade <= 0.001) return 1.0;

  float safeNdl = clamp(ndl, 0.08, 0.9995);
  float slopeTan = clamp(tan(acos(safeNdl)), 0.0, 6.0);

  vec3 offsetPos = worldPos + worldNormal * (0.44 + 0.36 * min(slopeTan, 3.0)) + sunDir * 0.26;
  vec4 sc = shadowMatrix * vec4(offsetPos, 1.0);
  vec3 proj = sc.xyz / max(sc.w, 0.0001);

  vec2 ndcXY = proj.xy * 2.0 - 1.0;
  float edgeBox = max(abs(ndcXY.x), abs(ndcXY.y));
  float edgeZ = abs(proj.z * 2.0 - 1.0);
  float maxEdge = max(edgeBox, edgeZ);
  if (maxEdge >= 0.995) return 1.0;
  float frustumFade = 1.0 - smoothstep(0.85, 0.995, maxEdge);
  float distFade = 1.0 - smoothstep(260.0, 360.0, distToCam);

  float bias = 0.00085 + 0.00068 * slopeTan;
  float currentDepth = proj.z - bias;
  float spread = 1.85 / 2048.0;

  // Low-discrepancy interleaved gradient disk rotation removes Vogel/Poisson banding cleanly
  float rotAng = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float tapF = clamp(floor(shadowTapCount + 0.5), 1.0, 9.0);
  int tapCount = int(tapF);

  float litSum = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= tapCount) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / tapF);
    float theta = fi * 2.39996323 + rotAng;
    vec2 offset = vec2(cos(theta), sin(theta)) * (r * spread);
    float d = unpackShadowDepthRGBA(texture2D(shadowMap, proj.xy + offset));
    litSum += step(currentDepth, d);
  }

  float pcfShadow = litSum / tapF;
  return mix(1.0, pcfShadow, ndlFade * frustumFade * distFade);
}

// Fine ±18m near-cascade PCF shadow (1024², ~3.5 cm/texel) for grounded close-up shadows
float evalNearSunShadowMap(
  sampler2D nearShadowMap,
  mat4 nearShadowMatrix,
  float hasNearShadow,
  vec3 worldPos,
  vec3 worldNormal,
  vec3 sunDir,
  float shadowTapCount
) {
  if (hasNearShadow < 0.5) return 1.0;

  float ndl = clamp(dot(worldNormal, sunDir), 0.0, 1.0);
  float ndlFade = smoothstep(0.06, 0.24, ndl);
  if (ndlFade <= 0.001) return 1.0;

  float safeNdl = clamp(ndl, 0.06, 0.9995);
  float slopeTan = clamp(tan(acos(safeNdl)), 0.0, 5.0);

  #ifdef GROUND_RECEIVER
    // Match the 35 mm near texel on both sides of a deck-to-dirt seam.
    vec3 offsetPos = worldPos + worldNormal * (0.017 + 0.012 * min(slopeTan, 3.0)) + sunDir * 0.009;
    float bias = 0.00010 + 0.00012 * slopeTan;
  #else
    // Wave crests move relative to their mean surface normal.
    vec3 offsetPos = worldPos + worldNormal * (0.045 + 0.035 * min(slopeTan, 3.0)) + sunDir * 0.03;
    float bias = 0.00035 + 0.00030 * slopeTan;
  #endif
  vec4 sc = nearShadowMatrix * vec4(offsetPos, 1.0);
  vec3 proj = sc.xyz / max(sc.w, 0.0001);

  vec2 ndcXY = proj.xy * 2.0 - 1.0;
  float edgeBox = max(abs(ndcXY.x), abs(ndcXY.y));
  float edgeZ = abs(proj.z * 2.0 - 1.0);
  float maxEdge = max(edgeBox, edgeZ);
  if (maxEdge >= 0.995) return 1.0;

  float currentDepth = proj.z - bias;
  float spread = 1.45 / 1024.0;

  float rotAng = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float tapF = clamp(floor(shadowTapCount + 0.5), 1.0, 9.0);
  int tapCount = int(tapF);

  float litSum = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= tapCount) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / tapF);
    float theta = fi * 2.39996323 + rotAng;
    vec2 offset = vec2(cos(theta), sin(theta)) * (r * spread);
    float d = unpackShadowDepthRGBA(texture2D(nearShadowMap, proj.xy + offset));
    litSum += step(currentDepth, d);
  }

  return mix(1.0, litSum / tapF, ndlFade);
}

// Single-sun dual-cascade blend: smoothly blends near cascade (14..18m for radius 18m) into far 2048² shadow map
float evalDualCascadeSunShadow(
  sampler2D farShadowMap,
  mat4 farShadowMatrix,
  float hasFarShadow,
  sampler2D nearShadowMap,
  mat4 nearShadowMatrix,
  float hasNearShadow,
  float nearRadius,
  vec3 nearCenter,
  vec3 worldPos,
  vec3 worldNormal,
  vec3 sunDir,
  float distToCam,
  float shadowTapCount
) {
  float farShadow = evalSunShadowMap(farShadowMap, farShadowMatrix, hasFarShadow, worldPos, worldNormal, sunDir, distToCam, shadowTapCount);
  if (hasNearShadow < 0.5 || nearRadius <= 0.01) return farShadow;

  float radialDist = length(worldPos.xz - nearCenter.xz);
  float blendStart = nearRadius * (14.0 / 18.0);
  if (radialDist >= nearRadius) return farShadow;

  vec4 scCheck = nearShadowMatrix * vec4(worldPos, 1.0);
  vec3 projCheck = scCheck.xyz / max(scCheck.w, 0.0001);
  float boxEdge = max(max(abs(projCheck.x * 2.0 - 1.0), abs(projCheck.y * 2.0 - 1.0)), abs(projCheck.z * 2.0 - 1.0));
  if (boxEdge >= 0.995) return farShadow;

  float radialW = 1.0 - smoothstep(blendStart, nearRadius, radialDist);
  float boxW = 1.0 - smoothstep(0.82, 0.995, boxEdge);
  float nearWeight = radialW * boxW;
  if (nearWeight <= 0.001) return farShadow;

  float nearShadow = evalNearSunShadowMap(nearShadowMap, nearShadowMatrix, hasNearShadow, worldPos, worldNormal, sunDir, shadowTapCount);
  return mix(farShadow, nearShadow, nearWeight);
}

// Direct 24-cell cumulus shadow projection locked to getSharedCloudCells() at (+5.2, +2.4) m/s
uniform ivec4 uCloudBins[16];
float evalSyncedCloudCellsShadow(
  vec2 worldXZ,
  float surfaceY,
  vec3 sunDir,
  float simTime,
  float cloudDensity,
  float cloudBaseY,
  vec4 cloudCells[24]
) {
  if (cloudDensity <= 0.04) return 1.0;
  float baseShadow = evalCloudShadow(worldXZ, surfaceY, sunDir, simTime, cloudDensity, cloudBaseY);
  float altGap = max(0.0, cloudBaseY - surfaceY);
  vec2 projXZ = worldXZ + sunDir.xz * (altGap / max(sunDir.y, 0.22));
  vec2 drifted = projXZ - vec2(5.2, 2.4) * simTime;
  vec2 driftedShifted = drifted + 1600.0;

  // The 400 m tiles repeat and move with the cloud field. Positive
  // lists hold six 5-bit slots. A negative list visits all 24 cores.
  vec2 tile = clamp(floor(mod(driftedShifted, 3200.0) * 0.0025), 0.0, 7.0);
  int tileId = int(tile.x) + 8 * int(tile.y);
  int candidates = uCloudBins[tileId >> 2][tileId & 3];
  float nearestRadiusSq = 1.0;
  for (int i = 0; i < 24; i++) {
    if (candidates == 0) break;
    int slot = i;
    if (candidates > 0) {
      slot = (candidates & 31) - 1;
      candidates >>= 5;
    }
    vec4 cell = cloudCells[slot];
    if (cell.z <= 0.00001) continue;
    vec2 d = mod(driftedShifted - cell.xy, 3200.0) - 1600.0;
    vec2 normD = d * cell.zw;
    nearestRadiusSq = min(nearestRadiusSq, dot(normD, normD));
  }
  // The closest point in normalized ellipse space casts the deepest shadow.
  float w = 1.0 - nearestRadiusSq;
  float cellPeak = w * w;
  float cellShadow = mix(1.0, 0.30, cellPeak * clamp(cloudDensity * 1.25, 0.0, 1.0));
  return min(baseShadow, cellShadow);
}
`;

// ============================================================================
// 1. Physically Based Rayleigh + Mie Atmospheric Sky Dome & Climate PMREM
// ============================================================================

// Smooth antialiased spherical multi-color spectral starfield + emerald-violet Aurora Borealis + volcanic ember horizon glow
const SKY_AURORA_EMBER_STARS_GLSL = /* glsl */ `
float evalSphericalStars(vec3 p) {
  vec3 cell = floor(p);
  float s = hash13(cell);
  vec3 jitter = vec3(hash13(cell + 17.3), hash13(cell + 43.1), hash13(cell + 91.7)) - 0.5;
  float r = length(fract(p) - 0.5 - jitter * 0.42);
  return smoothstep(0.935, 0.998, s) * (1.0 - smoothstep(0.025, 0.165, r));
}

// Antialiased 3D-cell spherical star layer with realistic O/B/A/F/G/K/M spectral temperature tints (zero blocky squares)
vec3 evalSpectralStars(vec3 d, float scale, vec3 offset, float densityLo, float uTime, float twinkleRate) {
  vec3 p = d * scale + offset;
  vec3 cell = floor(p);
  float prob = hash13(cell);
  float present = smoothstep(densityLo, 0.999, prob);
  if (present <= 0.001) return vec3(0.0);

  vec3 jitter = vec3(
    hash13(cell + vec3(17.3, 3.1, 7.9)),
    hash13(cell + vec3(43.1, 11.7, 2.3)),
    hash13(cell + vec3(91.7, 23.5, 19.1))
  ) - 0.5;
  float r = length(fract(p) - 0.5 - jitter * 0.44);
  float core = 1.0 - smoothstep(0.014, 0.088, r);
  float airyHalo = 0.24 * (1.0 - smoothstep(0.038, 0.215, r));
  float starShape = core + airyHalo;

  float tempSeed = hash13(cell + vec3(71.9, 13.7, 57.3));
  vec3 colOB = vec3(0.62, 0.80, 1.00);   // Hot O/B blue-white stars
  vec3 colAF = vec3(0.95, 0.98, 1.00);   // Pure white A/F stars
  vec3 colG  = vec3(1.00, 0.93, 0.80);   // Ivory G stars
  vec3 colKM = vec3(1.00, 0.70, 0.44);   // Warm amber-gold K/M stars
  vec3 tint = mix(colOB, colAF, smoothstep(0.14, 0.34, tempSeed));
  tint = mix(tint, colG, smoothstep(0.50, 0.68, tempSeed));
  tint = mix(tint, colKM, smoothstep(0.76, 0.95, tempSeed));

  float mag = 0.52 + 1.15 * pow(max(hash13(cell + vec3(5.3, 29.1, 61.7)), 0.0001), 1.9);
  float scintSpeed = twinkleRate * (1.0 + 0.75 * (1.0 - clamp(d.y, 0.0, 1.0)));
  float twinkle = 0.76 + 0.24 * sin(uTime * scintSpeed + prob * 53.0 + tempSeed * 37.0);
  return tint * present * starShape * mag * twinkle;
}

vec3 evalSkyAuroraAndEmbers(
  vec3 d,
  float uTime,
  float uAuroraIntensity,
  float uEmberIntensity
) {
  vec3 addCol = vec3(0.0);

  // Smooth antialiased astronomical multi-color starfield (zero square blocks or pole pinching!)
  float starVis = clamp(max(uAuroraIntensity * 0.98, uEmberIntensity * 0.52), 0.0, 1.0);
  if (starVis > 0.02 && d.y > 0.01) {
    float horizonFade = smoothstep(0.01, 0.20, d.y);
    float zenithClarity = mix(0.72, 1.18, smoothstep(0.15, 0.82, d.y));
    vec3 sHero = evalSpectralStars(d, 58.0, vec3(3.1, 1.7, 9.3), 0.962, uTime, 1.65) * 1.48;
    vec3 sMid  = evalSpectralStars(d, 102.0, vec3(11.3, 7.1, 19.7), 0.946, uTime, 2.25) * 0.86;
    vec3 sFine = evalSpectralStars(d, 168.0, vec3(23.7, 17.9, 5.1), 0.928, uTime, 2.85) * 0.44;
    vec3 starCol = sHero + sMid + sFine;

    // Subtle slanted Milky Way dust-star band visible in clear polar twilight skies
    if (uAuroraIntensity > 0.1) {
      float mwDist = abs(dot(d, vec3(0.419413, 0.579190, -0.699022)));
      float mwBand = exp(-mwDist * mwDist * 14.0);
      float mwDust = fbm2Fast(vec2(atan(d.z, d.x) * 3.8 + d.y * 2.2, d.y * 5.2));
      vec3 mwCol = mix(vec3(0.09, 0.14, 0.26), vec3(0.24, 0.21, 0.30), mwDust) * mwBand * (0.45 + 0.55 * mwDust);
      starCol += mwCol * uAuroraIntensity * 0.42;
    }

    // Warm volcanic dust slightly reddens low-elevation Vulcan-79 stars while zenith stays crisp
    if (uEmberIntensity > 0.05) {
      float dustWarmth = uEmberIntensity * (1.0 - smoothstep(0.12, 0.62, d.y)) * 0.55;
      starCol *= mix(vec3(1.0), vec3(1.08, 0.78, 0.58), dustWarmth);
    }

    addCol += starCol * horizonFade * zenithClarity * starVis;
  }

  // Multi-band animated emerald-cyan-violet Aurora Borealis curtains (Borealis-9)
  if (uAuroraIntensity > 0.01 && d.y > 0.02) {
    float elevFade = smoothstep(0.02, 0.18, d.y) * (1.0 - smoothstep(0.32, 0.97, d.y));
    vec2 aUv = d.xz / (d.y + 0.26);
    float warpA = fbm2Fast(aUv * 0.85 + vec2(uTime * 0.042, -uTime * 0.018));
    float warpB = fbm2Fast(aUv * 1.15 + vec2(-uTime * 0.028, uTime * 0.036));
    float ribbonA = sin(aUv.x * 1.85 + uTime * 0.16 + warpA * 3.3);
    float ribbonB = sin(aUv.x * 2.75 - aUv.y * 1.18 - uTime * 0.13 + warpB * 2.9);
    float ribbonC = sin(aUv.x * 1.32 + aUv.y * 1.45 + uTime * 0.09 - warpA * 2.4);

    // Crisp lower oxygen-green emission edge tapering into taller striated vertical curtains
    float curtainA = exp(-pow(max(abs(ribbonA), 0.0001), 1.35) * 4.6);
    float curtainB = exp(-pow(max(abs(ribbonB), 0.0001), 1.55) * 5.8);
    float curtainC = exp(-pow(max(abs(ribbonC), 0.0001), 1.75) * 6.4);
    float raysA = 0.38 + 0.62 * vnoise2(vec2(aUv.x * 18.0 + uTime * 0.34, d.y * 1.8 - uTime * 0.14));
    float raysB = 0.36 + 0.64 * vnoise2(vec2(aUv.x * 24.0 - uTime * 0.28, d.y * 2.5 - uTime * 0.10));
    float raysC = 0.42 + 0.58 * vnoise2(vec2(aUv.x * 14.0 + uTime * 0.22, d.y * 2.1 - uTime * 0.12));

    float skirtMixA = smoothstep(0.09, 0.48, d.y);
    float skirtMixB = smoothstep(0.07, 0.42, d.y);
    float edgeDelta = (d.y - 0.17) / 0.09;
    float brightLowerEdge = exp(-edgeDelta * edgeDelta);
    vec3 emerald = vec3(0.08, 1.00, 0.58);
    vec3 aqua = vec3(0.08, 0.84, 0.98);
    vec3 violet = vec3(0.62, 0.18, 0.98);
    vec3 aurColA = mix(emerald, violet, skirtMixA) + emerald * brightLowerEdge * 0.35;
    vec3 aurColB = mix(aqua, violet * 1.18, skirtMixB);
    vec3 aurColC = mix(emerald * 0.72, aqua, smoothstep(0.14, 0.52, d.y));
    vec3 aurora = (
      aurColA * curtainA * raysA +
      aurColB * curtainB * raysB * 0.74 +
      aurColC * curtainC * raysC * 0.42
    ) * elevFade;
    addCol += aurora * uAuroraIntensity * 0.88;
  }

  // Pulsing volcanic magma/ember horizon scatter & drifting ash cloud underglow (Vulcan-79)
  if (uEmberIntensity > 0.01) {
    float horizonBand = exp(-max(0.0, d.y + 0.04) * 4.8) * smoothstep(-0.22, 0.02, d.y);
    float azim = atan(d.z, d.x);
    float pulse = 0.76 + 0.24 * sin(uTime * 1.15 + azim * 2.0 + sin(uTime * 0.45) * 1.2);
    float ashWave = fbm2Fast(vec2(azim * 2.6 + uTime * 0.03, d.y * 6.5 - uTime * 0.05));
    float flareCrest = smoothstep(0.56, 0.90, ashWave);
    vec3 magmaHor = mix(vec3(0.46, 0.08, 0.03), vec3(1.16, 0.36, 0.07), smoothstep(0.24, 0.82, ashWave));
    magmaHor += vec3(0.42, 0.14, 0.03) * flareCrest;
    addCol += magmaHor * horizonBand * pulse * uEmberIntensity * 0.56;

    // Subtle rising spherical ember sparks near the lower volcanic horizon (zero square blocks)
    if (d.y > -0.02 && d.y < 0.48) {
      vec3 ep = d * 46.0 + vec3(0.0, -uTime * 1.15, 0.0);
      float emberMask = evalSphericalStars(ep) * (1.0 - smoothstep(0.06, 0.48, d.y)) * smoothstep(-0.02, 0.05, d.y);
      vec3 emberTint = mix(vec3(1.38, 0.44, 0.08), vec3(1.55, 0.82, 0.24), smoothstep(0.04, 0.28, d.y));
      addCol += emberTint * emberMask * uEmberIntensity * 0.92;
    }
  }

  return addCol;
}
`;

export function createAtmosphericSkyDome(initialClimate: ClimateConfig): SkyDomeHandle {
  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(initialClimate.sunDir.x, initialClimate.sunDir.y, initialClimate.sunDir.z).normalize() },
    uSunColor: { value: new THREE.Color(initialClimate.sunColorHex) },
    uSkyZenith: { value: new THREE.Color(initialClimate.skyZenithHex) },
    uSkyHorizon: { value: new THREE.Color(initialClimate.skyHorizonHex) },
    uHazeColor: { value: new THREE.Color(initialClimate.hazeColorHex) },
    uGroundBounce: { value: new THREE.Color(initialClimate.groundBounceHex) },
    uDustFactor: { value: initialClimate.dustIntensity },
    uHumidity: { value: initialClimate.baseHumidity },
    uAuroraIntensity: { value: (initialClimate as { auroraIntensity?: number }).auroraIntensity ?? 0 },
    uEmberIntensity: { value: (initialClimate as { emberIntensity?: number }).emberIntensity ?? 0 },
  };

  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        // Anchor sky dome continuously on cameraPosition so sun direction & horizon match
        // terrain/water reflections with zero parallax drift anywhere in the world!
        vec4 wp = vec4(position + cameraPosition, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uAuroraIntensity;
      uniform float uEmberIntensity;
      varying vec3 vDir;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${SKY_AURORA_EMBER_STARS_GLSL}

      void main() {
        vec3 d = normalize(vDir);
        vec3 col = evalRayleighMieSky(
          d,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          true
        );

        // Delicate high-altitude wispy cirrus streaks in upper sky dome
        if (d.y > 0.08) {
          vec2 skyUv = d.xz / (d.y + 0.18);
          vec2 drift = vec2(uTime * 0.0045, uTime * 0.0022);
          float warp = fbm2Fast(skyUv * 0.75 + drift);
          float cirrus = fbm2Fast(vec2(skyUv.x * 1.9 + warp * 1.4, skyUv.y * 0.65 - warp * 0.9) + drift * 1.6);
          float wisp = smoothstep(0.56, 0.84, cirrus) * smoothstep(0.08, 0.34, d.y) * (1.0 - smoothstep(0.45, 0.96, d.y));
          float sunSide = 0.65 + 0.35 * pow(max(dot(d, uSunDir), 0.0), 2.0);
          vec3 cirrusCol = mix(uSkyHorizon, uSunColor, 0.65) * (0.84 + 0.18 * sunSide);
          if (uEmberIntensity > 0.05) {
            // Smoked volcanic ash cirrus tinted warmly from below
            cirrusCol = mix(vec3(0.14, 0.10, 0.10), vec3(0.88, 0.34, 0.12), sunSide * 0.62);
          }
          col = mix(col, min(cirrusCol, vec3(0.94)), wisp * (0.28 + 0.18 * uHumidity + uEmberIntensity * 0.24) * (1.0 - uDustFactor * 0.45));
        }

        col += evalSkyAuroraAndEmbers(d, uTime, uAuroraIntensity, uEmberIntensity);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const geo = new THREE.SphereGeometry(5200, 32, 20);
  const mesh = new THREE.Mesh(geo, mat);
  // Draw at the far plane after opaque surfaces so covered sky pixels
  // can skip the atmosphere, cirrus and aurora fragment shader.
  mesh.renderOrder = 100;
  mesh.frustumCulled = false;
  enableReflectionLayer(mesh);

  return {
    mesh,
    uniforms,
    applyClimate(climate: ClimateConfig): void {
      (uniforms.uSunDir.value as THREE.Vector3)
        .set(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z)
        .normalize();
      (uniforms.uSunColor.value as THREE.Color).set(climate.sunColorHex);
      (uniforms.uSkyZenith.value as THREE.Color).set(climate.skyZenithHex);
      (uniforms.uSkyHorizon.value as THREE.Color).set(climate.skyHorizonHex);
      (uniforms.uHazeColor.value as THREE.Color).set(climate.hazeColorHex);
      (uniforms.uGroundBounce.value as THREE.Color).set(climate.groundBounceHex);
      uniforms.uDustFactor.value = climate.dustIntensity;
      uniforms.uHumidity.value = climate.baseHumidity;
      uniforms.uAuroraIntensity.value = (climate as { auroraIntensity?: number }).auroraIntensity ?? 0;
      uniforms.uEmberIntensity.value = (climate as { emberIntensity?: number }).emberIntensity ?? 0;
    },
    update(simTime: number): void {
      uniforms.uTime.value = simTime;
    },
    dispose(): void {
      geo.dispose();
      mat.dispose();
    },
  };
}

/**
 * Generate a climate-matched PMREM reflection cubemap so chrome UFO hulls,
 * cockpit bezels, and metallic calibration gates catch genuine sunlit sky,
 * emerald-violet aurora, and molten volcanic horizon reflections.
 */
export function createClimateEnvironmentMap(
  renderer: THREE.WebGLRenderer,
  climate: ClimateConfig,
  faceSize: 128 | 256 = 256
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  const envDomeGeo = new THREE.SphereGeometry(40, 24, 16);
  const envDomeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize() },
      uSunColor: { value: new THREE.Color(climate.sunColorHex) },
      uSkyZenith: { value: new THREE.Color(climate.skyZenithHex) },
      uSkyHorizon: { value: new THREE.Color(climate.skyHorizonHex) },
      uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
      uGroundBounce: { value: new THREE.Color(climate.groundBounceHex) },
      uDustFactor: { value: climate.dustIntensity },
      uHumidity: { value: climate.baseHumidity },
      uAuroraIntensity: { value: (climate as { auroraIntensity?: number }).auroraIntensity ?? 0 },
      uEmberIntensity: { value: (climate as { emberIntensity?: number }).emberIntensity ?? 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uAuroraIntensity;
      uniform float uEmberIntensity;
      varying vec3 vDir;
      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${SKY_AURORA_EMBER_STARS_GLSL}
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = evalRayleighMieSky(
          d,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          true
        );
        col += evalSkyAuroraAndEmbers(d, uTime, uAuroraIntensity, uEmberIntensity);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const envDome = new THREE.Mesh(envDomeGeo, envDomeMat);
  envScene.add(envDome);

  try {
    return pmrem.fromScene(envScene, 0.04, .1, 100, { size: faceSize });
  } finally {
    envDomeGeo.dispose();
    envDomeMat.dispose();
    pmrem.dispose();
  }
}

// ============================================================================
// 2. Photo-Realistic Multi-Biome Procedural PBR Terrain (ZERO Neon Grid!)
// ============================================================================

/** Reuse sampled heights for each solar elevation. Only this one scalar
 * per vertex changes when the pilot switches the time of day. */
export function landSunVisibility(
  terrain: TerrainField, sunDir: ClimateConfig['sunDir'], positions: Float32Array, heights?: Float32Array
): Float32Array {
  return finishSampling(sunSteps(terrain, sunDir, positions, heights));
}

export function* sunSteps(
  terrain: TerrainField, sunDir: ClimateConfig['sunDir'], positions: Float32Array, heights?: Float32Array
) {
  const segs = TERRAIN_SEGMENTS;
  const cols = segs + 1;
  const halfSpan = TERRAIN_SPAN * 0.5;
  const sunVis = new Float32Array(cols * cols);
  if (!heights) {
    heights = new Float32Array(cols * cols);
    for (let i = 0; i < heights.length; i++) heights[i] = positions[i * 3 + 1];
  }

  // Sun-horizon ray-march direction (6 steps along sunDir)
  const sunLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z) || 1;
  const sdx = sunDir.x / sunLen;
  const sdy = Math.max(0.08, sunDir.y / sunLen);
  const sdz = sunDir.z / sunLen;
  const sHoriz = Math.hypot(sdx, sdz) || 1;
  const shx = sdx / sHoriz;
  const shz = sdz / sHoriz;
  const sunSlope = sdy / sHoriz;
  const raySteps = [22, 54, 102, 174, 278, 425];

  // A ray at step s visits the same projected X sample in every row,
  // and the same Z sample in every column. Resolve the nonlinear axis
  // transforms once per step. Keep doubles for the bilinear weights.
  const invHalfSpan = 1 / halfSpan;
  const project = (v: number) => Math.abs(v) > 1 ? -1 : (inverseRadialCluster(v) * .5 + .5) * segs;
  const stride = raySteps.length;
  const sampleX = new Float64Array(cols * stride);
  const sampleZ = new Float64Array(cols * stride);
  for (let i = 0; i < cols; i++) {
    const wx = positions[i * 3];
    const wz = positions[i * cols * 3 + 2];
    for (let s = 0; s < stride; s++) {
      const d = raySteps[s];
      sampleX[i * stride + s] = project((wx + shx * d - TERRAIN_CENTER_X) * invHalfSpan);
      sampleZ[i * stride + s] = project((wz + shz * d - TERRAIN_CENTER_Z) * invHalfSpan);
    }
  }

  const sampleGridHeight = (fx: number, fz: number): number => {
    const x0 = Math.min(segs - 1, Math.max(0, Math.floor(fx)));
    const z0 = Math.min(segs - 1, Math.max(0, Math.floor(fz)));
    const tx = fx - x0;
    const tz = fz - z0;
    const r0 = z0 * cols + x0;
    const r1 = r0 + cols;
    const h0 = heights[r0] + (heights[r0 + 1] - heights[r0]) * tx;
    const h1 = heights[r1] + (heights[r1 + 1] - heights[r1]) * tx;
    return h0 + (h1 - h0) * tz;
  };

  for (let idx = 0; idx < heights.length; idx++) {
    if (idx % 512 === 0) yield;
    const wx = positions[idx * 3];
    const wz = positions[idx * 3 + 2];
    const h = heights[idx];
    const ix = (idx % cols) * stride;
    const iz = Math.floor(idx / cols) * stride;
    // Bake per-vertex directional sun-horizon self-shadow (6 ray-march steps along climate.sunDir)
    let maxOcc = 0;
    for (let s = 0; s < stride; s++) {
      const d = raySteps[s];
      const fx = sampleX[ix + s], fz = sampleZ[iz + s];
      const occH = fx < 0 || fz < 0
        ? terrain.heightAt(wx + shx * d, wz + shz * d)
        : sampleGridHeight(fx, fz);
      const rayY = h + sunSlope * d;
      const excess = occH - rayY;
      if (excess > 0) {
        const penumbra = clamp(excess / (5.5 + d * 0.082), 0, 1);
        if (penumbra > maxOcc) maxOcc = penumbra;
        if (maxOcc >= 0.99) break;
      }
    }
    sunVis[idx] = clamp(1.0 - maxOcc * 0.85, 0.15, 1.0);
  }
  return sunVis;
}

export function buildLandGrid(
  terrain: TerrainField,
  climate: ClimateConfig
): THREE.BufferGeometry {
  return finishSampling(landSteps(terrain, climate));
}

const INLAND_WATER_SEGMENTS = 128;

function waterSegments(terrain: TerrainField): number {
  const biome = terrain.config.biome;
  return biome === 'saturnia_spires' || biome === 'orrery_lab' ? WATER_SEGMENTS : INLAND_WATER_SEGMENTS;
}

/** Inland water uses every other terrain vertex. Carry its exact ground
 * height and river mask through the two sampling passes. Float32 rounding
 * before shoreline thresholds could change which cells receive foam. */
export function* basinSteps(terrain: TerrainField, climate: ClimateConfig) {
  const segs = waterSegments(terrain);
  const samples = (climate.hasRiver || climate.hasOcean) && TERRAIN_SEGMENTS % segs === 0
    ? new Float64Array((segs + 1) ** 2 * 2)
    : undefined;
  const land = yield* landSteps(terrain, climate, samples);
  const water = yield* waterSteps(terrain, climate, samples);
  return { land, water };
}

export function* landSteps(
  terrain: TerrainField,
  climate: ClimateConfig,
  waterSamples?: Float64Array
) {
  const cfg = terrain.config;
  const segs = TERRAIN_SEGMENTS;
  const cols = segs + 1;
  const vertCount = cols * cols;
  const halfSpan = TERRAIN_SPAN * 0.5;

  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const heights = new Float32Array(vertCount);
  const biomes = new Float32Array(vertCount * 4); // x: alpine, y: jungle, z: desert, w: ocean
  const rivers = new Float32Array(vertCount);
  const saltPlayas = new Float32Array(vertCount);
  const details = new Float32Array(vertCount * 4); // x: elevNorm, y: steepness, z: valleyAO, w: signedWaterDepth

  const invMaxRelief = 1 / Math.max(1, cfg.maxRelief);
  const waterY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);

  // Precompute 1D radial-clustered world coordinates along X and Z
  const axisX = new Float32Array(cols);
  const axisZ = new Float32Array(cols);
  for (let g = 0; g < cols; g++) {
    const u = (g / segs) * 2 - 1;
    const clustered = radialClusterCoord(u) * halfSpan;
    axisX[g] = TERRAIN_CENTER_X + clustered;
    axisZ[g] = TERRAIN_CENTER_Z + clustered;
  }

  const waterStride = segs / waterSegments(terrain);
  let waterSample = 0;
  const weights = { alpine: 0, jungle: 0, desert: 0, ocean: 0 };
  // Pass 1: Sample heights, biome weights & river masks across the 256×256 radial-clustered grid
  for (let gz = 0; gz < cols; gz++) {
    yield;
    const wz = axisZ[gz];
    const rowOffset = gz * cols;
    for (let gx = 0; gx < cols; gx++) {
      const wx = axisX[gx];
      const idx = rowOffset + gx;
      const h = terrain.heightAt(wx, wz);
      const bw = terrain.biomeWeightsAt(wx, wz, weights);
      const rm = terrain.riverMaskAt(wx, wz);
      if (waterSamples && gz % waterStride === 0 && gx % waterStride === 0) {
        waterSamples[waterSample++] = h;
        waterSamples[waterSample++] = rm;
      }
      const sp = terrain.saltPlayaMaskAt(wx, wz);
      heights[idx] = h;

      const i3 = idx * 3;
      positions[i3] = wx;
      positions[i3 + 1] = h;
      positions[i3 + 2] = wz;

      const i4 = idx * 4;
      biomes[i4] = bw.alpine;
      biomes[i4 + 1] = bw.jungle;
      biomes[i4 + 2] = bw.desert;
      biomes[i4 + 3] = bw.ocean;

      rivers[idx] = rm;
      saltPlayas[idx] = sp;
    }
  }

  // Pass 2: Compute exact grid normals and multi-scale valley/cavity AO.
  for (let gz = 0; gz < cols; gz++) {
    yield;
    const gzM1 = Math.max(0, gz - 1);
    const gzP1 = Math.min(segs, gz + 1);
    const dzSpan = Math.max(0.5, axisZ[gzP1] - axisZ[gzM1]);
    const gzM3 = Math.max(0, gz - 3);
    const gzP3 = Math.min(segs, gz + 3);
    const gzM7 = Math.max(0, gz - 7);
    const gzP7 = Math.min(segs, gz + 7);
    const spanNearZ = Math.max(14, (axisZ[gzP3] - axisZ[gzM3]) * 0.5);
    const spanWideZ = Math.max(32, (axisZ[gzP7] - axisZ[gzM7]) * 0.5);
    const rowOffset = gz * cols;

    for (let gx = 0; gx < cols; gx++) {
      const gxM1 = Math.max(0, gx - 1);
      const gxP1 = Math.min(segs, gx + 1);
      const dxSpan = Math.max(0.5, axisX[gxP1] - axisX[gxM1]);
      const gxM3 = Math.max(0, gx - 3);
      const gxP3 = Math.min(segs, gx + 3);
      const gxM7 = Math.max(0, gx - 7);
      const gxP7 = Math.min(segs, gx + 7);
      const spanNearX = Math.max(14, (axisX[gxP3] - axisX[gxM3]) * 0.5);
      const spanWideX = Math.max(32, (axisX[gxP7] - axisX[gxM7]) * 0.5);
      const idx = rowOffset + gx;
      const h = heights[idx];

      // Exact central-difference surface normal on the radial-clustered mesh
      const dhdx = (heights[rowOffset + gxP1] - heights[rowOffset + gxM1]) / dxSpan;
      const dhdz = (heights[gzP1 * cols + gx] - heights[gzM1 * cols + gx]) / dzSpan;
      const nLen = Math.hypot(-dhdx, 1, -dhdz) || 1;
      const nx = -dhdx / nLen;
      const ny = 1 / nLen;
      const nz = -dhdz / nLen;
      const i3 = idx * 3;
      normals[i3] = nx;
      normals[i3 + 1] = ny;
      normals[i3 + 2] = nz;

      const elevNorm = clamp((h - cfg.baseAltitude) * invMaxRelief, 0, 1);
      const steepness = clamp(1 - ny, 0, 1);

      const avgNear =
        0.25 *
        (heights[rowOffset + gxM3] +
          heights[rowOffset + gxP3] +
          heights[gzM3 * cols + gx] +
          heights[gzP3 * cols + gx]);
      const avgWide =
        0.25 *
        (heights[rowOffset + gxM7] +
          heights[rowOffset + gxP7] +
          heights[gzM7 * cols + gx] +
          heights[gzP7 * cols + gx]);

      const nearScale = clamp((spanNearX + spanNearZ) * 0.42, 20, 72);
      const wideScale = clamp((spanWideX + spanWideZ) * 0.48, 45, 130);

      // Cavity / canyon floor occlusion: sheltered troughs darken naturally while open ridges brighten
      const nearShelter = clamp((avgNear - h) / nearScale, -0.35, 1.0);
      const wideShelter = clamp((avgWide - h) / wideScale, -0.35, 1.0);
      const valleyAO = clamp(1.0 - Math.max(0, nearShelter * 0.36 + wideShelter * 0.30), 0.34, 1.0);
      const signedWaterDepth = waterY > -900 ? waterY - h : -999;

      const i4 = idx * 4;
      details[i4] = elevNorm;
      details[i4 + 1] = steepness;
      details[i4 + 2] = valleyAO;
      details[i4 + 3] = signedWaterDepth;
    }
  }

  const sunVis = yield* sunSteps(terrain, climate.sunDir, positions, heights);
  const indices = new Uint32Array(segs * segs * 6);
  let ptr = 0;
  for (let gz = 0; gz < segs; gz++) {
    const rowA = gz * cols;
    const rowB = (gz + 1) * cols;
    for (let gx = 0; gx < segs; gx++) {
      const a = rowA + gx;
      const b = a + 1;
      const c = rowB + gx;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('aBiome', new THREE.BufferAttribute(biomes, 4));
  geo.setAttribute('aRiver', new THREE.BufferAttribute(rivers, 1));
  geo.setAttribute('aSaltPlaya', new THREE.BufferAttribute(saltPlayas, 1));
  geo.setAttribute('aDetail', new THREE.BufferAttribute(details, 4));
  geo.setAttribute('aSunVis', new THREE.BufferAttribute(sunVis, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Subsample every `stride`-th vertex of the 256×256 terrain grid into a 64×64 (8,192-tri)
 * geometry preserving exact world coordinates, normals, aSunVis, aBiome, aSlope/aDetail,
 * aSaltPlaya, and aRiver attributes for Layer-2 planar reflections.
 */
function buildDecimatedTerrainReflectionGeometry(
  source: THREE.BufferGeometry,
  stride = 4
): THREE.BufferGeometry {
  const posAttr = source.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr) return source;
  const cols = Math.round(Math.sqrt(posAttr.count));
  const segs = cols - 1;
  if (cols * cols !== posAttr.count || segs < stride || segs % stride !== 0) {
    return source;
  }
  const rSegs = segs / stride;
  const rCols = rSegs + 1;
  const rVertCount = rCols * rCols;

  const reflGeo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(source.attributes)) {
    if (!(attr instanceof THREE.BufferAttribute)) continue;
    const itemSize = attr.itemSize;
    const srcArr = attr.array as Float32Array;
    const dstArr = new Float32Array(rVertCount * itemSize);
    let dstIdx = 0;
    for (let rz = 0; rz < rCols; rz++) {
      const srcRow = rz * stride * cols;
      for (let rx = 0; rx < rCols; rx++) {
        const srcBase = (srcRow + rx * stride) * itemSize;
        for (let k = 0; k < itemSize; k++) {
          dstArr[dstIdx++] = srcArr[srcBase + k];
        }
      }
    }
    reflGeo.setAttribute(name, new THREE.BufferAttribute(dstArr, itemSize));
  }

  const rIdxCount = rSegs * rSegs * 6;
  const indices =
    rVertCount > 65535 ? new Uint32Array(rIdxCount) : new Uint16Array(rIdxCount);
  let ptr = 0;
  for (let gz = 0; gz < rSegs; gz++) {
    const rowA = gz * rCols;
    const rowB = (gz + 1) * rCols;
    for (let gx = 0; gx < rSegs; gx++) {
      const a = rowA + gx;
      const b = a + 1;
      const c = rowB + gx;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }
  reflGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  reflGeo.computeBoundingSphere();
  return reflGeo;
}

export function buildHyperRealTerrain(
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>,
  geo = buildLandGrid(terrain, climate)
): TerrainVisualHandle {
  const waterY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  const valleyBaseY = waterY > -900 ? waterY : terrain.config.baseAltitude;
  const hazeDensity = resolveHazeDensity(climate);
  const contactAOUniforms = createContactAOUniforms();
  const planarClipUniforms = createPlanarClipUniforms(waterY);
  const soil = loadScan(terrain.config.biome);
  const stone = loadScan('cliff');
  disposables.push(soil, stone);
  const salt = saltWorks(terrain);
  const trail = buildTrailWear(terrain);
  const lava = bakeLavaVeins(terrain);
  if (lava) disposables.push(lava.map);
  if (trail) disposables.push(trail.map);
  const uniforms: Record<string, THREE.IUniform> = {
    uSaltCentre: { value: salt.centre },
    uSaltRows: { value: salt.rows },
    uTrailMap: { value: trail?.map ?? null },
    uTrailBounds: { value: trail?.bounds ?? new THREE.Vector4(0, 0, 0, 0) },
    uTrailSoil: { value: trail?.soil ?? new THREE.Color() },
    uTrailMarker: { value: trail?.marker ?? new THREE.Color() },
    uSoilColor: soil.diffuse, uSoilNormal: soil.normal, uSoilParams: soil.params,
    uStoneColor: stone.diffuse, uStoneNormal: stone.normal, uStoneParams: stone.params,
    uSoilBalance: soil.balance, uSoilResponse: soil.response,
    uStoneBalance: stone.balance, uStoneResponse: stone.response,
    uShelterMap: { value: null },
    uShelterArea: { value: new THREE.Vector4(0, 0, 0, 0) },
    uGrassland: { value: terrain.config.biome === 'orrery_lab' ? 1 : 0 },
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uPlayerAgl: { value: 200 },
    uGroundEffect: { value: 0 },
    uSunDir: { value: new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize() },
    uSunColor: { value: new THREE.Color(climate.sunColorHex) },
    uSkyZenith: { value: new THREE.Color(climate.skyZenithHex) },
    uSkyHorizon: { value: new THREE.Color(climate.skyHorizonHex) },
    uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
    uHazeDensity: { value: hazeDensity },
    uValleyBaseY: { value: valleyBaseY },
    uGroundBounce: { value: new THREE.Color(climate.groundBounceHex) },
    uDustFactor: { value: climate.dustIntensity },
    uHumidity: { value: climate.baseHumidity },
    uCloudDensity: { value: climate.cloudDensity },
    uCloudBaseY: { value: climate.cloudBaseY },
    uWaterLevel: { value: waterY },
    uMeshCenterXZ: { value: new THREE.Vector2(TERRAIN_CENTER_X, TERRAIN_CENTER_Z) },
    uHasOuterTerrain: { value: 0.0 },
    uWorldCenterXZ: { value: new THREE.Vector2(TERRAIN_CENTER_X, TERRAIN_CENTER_Z) },
    uOuterExtent: { value: 8850.0 },
    uSunShadowMap: { value: getSafeDummyShadowMap() },
    uSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasSunShadow: { value: 0.0 },
    uNearSunShadowMap: { value: getSafeDummyShadowMap() },
    uNearSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasNearSunShadow: { value: 0.0 },
    uNearShadowRadius: { value: 18.0 },
    uNearShadowCenter: { value: new THREE.Vector3() },
    uShadowTapCount: { value: 9.0 },
    uCausticsTex: { value: getSharedCausticsTexture() },
    uCausticsChromatic: { value: 0.0 },
    uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
    uWaterClipY: planarClipUniforms.uWaterClipY,
    ...cloudShadowUniforms(resolveSharedCloudCells(climate)),
    uVolcanicFactor: { value: (climate.id as string) === 'volcanic_caldera' ? 1.0 : 0.0 },
    uCoolingMap: { value: lava?.map ?? null },
    uCoolingArea: { value: lava?.bounds ?? new THREE.Vector4(0, 0, 0, 0) },
    uTwilightSlateFactor: {
      value: (climate.id as string) === 'twilight_ridge' || terrain.config.biome === 'orion_ridge' ? 1.0 : 0.0,
    },
    uSeaLevelTempC: { value: climate.seaLevelTempC },
    uAuroraIntensity: { value: (climate as { auroraIntensity?: number }).auroraIntensity ?? 0 },
    uContactOccluders: contactAOUniforms.uContactOccluders,
    uContactFade: contactAOUniforms.uContactFade,
    uBootAxis: contactAOUniforms.uBootAxis,
  };

  const mat = new THREE.ShaderMaterial({
    fog: false,
    uniforms,
    defines: { GROUND_RECEIVER: 1 },
    vertexShader: /* glsl */ `
      attribute vec4 aBiome;
      attribute float aRiver;
      attribute float aSaltPlaya;
      attribute vec4 aDetail;
      attribute float aSunVis;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec4 vBiome;
      varying float vRiver;
      varying float vSaltPlaya;
      varying vec4 vDetail;
      varying float vSunVis;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vBiome = aBiome;
        vRiver = aRiver;
        vSaltPlaya = aSaltPlaya;
        vDetail = aDetail;
        vSunVis = aSunVis;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${SCAN_GLSL}
      ${TRAIL_GLSL}
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform float uPlayerAgl;
      uniform float uGroundEffect;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uCloudDensity;
      uniform float uCloudBaseY;
      uniform float uWaterLevel;
      uniform vec2 uMeshCenterXZ;
      uniform float uHasOuterTerrain;
      uniform vec2 uWorldCenterXZ;
      uniform float uOuterExtent;
      uniform sampler2D uShelterMap;
      uniform vec4 uShelterArea;
      uniform float uGrassland;
      uniform sampler2D uSunShadowMap;
      uniform mat4 uSunShadowMatrix;
      uniform float uHasSunShadow;
      uniform sampler2D uNearSunShadowMap;
      uniform mat4 uNearSunShadowMatrix;
      uniform float uHasNearSunShadow;
      uniform float uNearShadowRadius;
      uniform vec3 uNearShadowCenter;
      uniform float uShadowTapCount;
      uniform float uIsPlanarPass;
      uniform float uWaterClipY;
      uniform vec4 uCloudCells[24];
      uniform float uVolcanicFactor;
      ${LAVA_VEINS_GLSL}
      uniform float uTwilightSlateFactor;
      uniform float uSeaLevelTempC;
      uniform float uAuroraIntensity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec4 vBiome;
      varying float vRiver;
      varying float vSaltPlaya;
      varying vec4 vDetail;
      varying float vSunVis;

      ${NOISE_GLSL}
      ${PROCEDURAL_MATERIALS_GLSL}
      ${SKY_SCATTER_GLSL}
      ${SUN_SHADOW_AND_CLOUD_CELLS_GLSL}
      ${VORONOI_CAUSTICS_GLSL}
      ${AERIAL_FOG_GLSL}
      ${SUBSURFACE_SCATTER_GLSL}
      ${CONTACT_AO_GLSL}

      const vec2 HEX_EDGE_NORM = vec2(0.5, 0.8660254);

      float triplanarFbm(vec3 wp, vec3 tw, float sc) {
        float sum = 0.0;
        if (tw.z > 0.005) sum += fbm2Fast(wp.xy * sc) * tw.z;
        if (tw.x > 0.005) sum += fbm2Fast(wp.zy * sc) * tw.x;
        if (tw.y > 0.005) sum += fbm2Fast(wp.xz * sc) * tw.y;
        return sum;
      }

      // The mean of the folded noise is about 0.64. Fade unresolved
      // fractures toward that value as their cell width approaches a pixel.
      float rockPixelM;
      float triplanarCrag(vec3 wp, vec3 tw, float sc) {
        float resolved = 1.0 - smoothstep(0.0, 1.32, sc * rockPixelM);
        if (resolved < 0.005) return 0.64;
        float sum = 0.0;
        mat2 rot = mat2(0.936, -0.352, 0.352, 0.936);
        if (tw.z > 0.005) sum += ridgedNoise2(rot * (wp.xy * sc)) * tw.z;
        if (tw.x > 0.005) sum += ridgedNoise2(rot * (wp.zy * sc) + vec2(9.2, -4.6)) * tw.x;
        if (tw.y > 0.005) sum += ridgedNoise2(rot * (wp.xz * sc)) * tw.y;
        return mix(0.64, sum, resolved);
      }

      // A quartz vein follows a joint between successive fractures. Adjacent
      // segments share endpoints. The two shoulders merge into a faint
      // unresolved mineral tint as the projected width approaches a pixel.
      float quartzSeam(vec2 p, float width, float footprint) {
        float resolved = 1.0 - smoothstep(0.03, 0.39, footprint);
        if (resolved < 0.005) return 0.042;
        float layer = floor(p.x);
        float shift = hash12(vec2(layer, 81.4));
        float along = p.y + 3.0 * shift;
        vec2 key = vec2(layer, floor(along));
        float hinge = mix(hash12(key), hash12(key + vec2(0.0, 1.0)), fract(along));
        float offset = (hinge - 0.5) * 0.51 + (shift - 0.5) * 0.16;
        float d = fract(p.x) - 0.5 - offset;
        float aa = min(0.11, 0.008 + footprint * 0.63);
        float line = smoothstep(-aa, aa, d + width) - smoothstep(-aa, aa, d - width);
        return mix(0.042, line, resolved);
      }

      // Shear-free triplanar conchoidal glacial ice facet noise (zero linear cross-axis shear)
      float triplanarIceFacet(vec3 wp, vec3 tw, float sc) {
        float sum = 0.0;
        if (tw.z > 0.005) {
          vec2 p = wp.xy * sc;
          float w = fbm2Fast(p * 0.55 + vec2(3.7, -5.1));
          float f = fbm2Fast(p + vec2(w * 0.85, -w * 0.65));
          float c = abs(fbm2Fast(p * 1.18 + vec2(-w * 0.55 + 7.1, w * 0.72 - 3.3)) - 0.5) * 2.0;
          sum += mix(f, c, 0.45) * tw.z;
        }
        if (tw.x > 0.005) {
          vec2 p = wp.zy * sc;
          float w = fbm2Fast(p * 0.55 + vec2(-4.3, 6.2));
          float f = fbm2Fast(p + vec2(-w * 0.72, w * 0.80));
          float c = abs(fbm2Fast(p * 1.18 + vec2(w * 0.61 - 5.4, -w * 0.68 + 4.9)) - 0.5) * 2.0;
          sum += mix(f, c, 0.45) * tw.x;
        }
        if (tw.y > 0.005) {
          vec2 p = wp.xz * sc;
          float w = fbm2Fast(p * 0.55 + vec2(2.9, 4.7));
          float f = fbm2Fast(p + vec2(w * 0.75, w * 0.62));
          float c = abs(fbm2Fast(p * 1.18 + vec2(-w * 0.64 + 3.8, -w * 0.58 - 6.1)) - 0.5) * 2.0;
          sum += mix(f, c, 0.45) * tw.y;
        }
        return sum;
      }

      // 2D Hexagonal columnar basalt honeycomb cross-section (flat lava bench tops)
      vec2 evalHexBasaltTerrain(vec2 p) {
        vec2 sc = vec2(1.0, 1.7320508);
        vec2 mid = sc * 0.5;
        vec2 cellA = mod(p, sc) - mid;
        vec2 cellB = mod(p - mid, sc) - mid;
        vec2 gv = dot(cellA, cellA) < dot(cellB, cellB) ? cellA : cellB;
        vec2 ag = abs(gv);
        float hexEdge = max(ag.x, dot(ag, HEX_EDGE_NORM));
        float joint = smoothstep(0.40, 0.495, hexEdge);
        float cid = hash12(floor((p - gv) * 2.0 + 0.5));
        return vec2(joint, cid);
      }

      // Vertical fluted hexagonal basalt prism face (x = cliff tangent, y = world elevation)
      // Returns vec4(verticalJoint, crossJoint, colHash, prismFacetShade)
      vec4 evalBasaltColumnFace(vec2 faceUV, float freqX) {
        float warp = (vnoise2(faceUV * vec2(0.126, 0.027)) - 0.5) * 1.46;
        float scaledX = faceUV.x * freqX + warp + faceUV.y * 0.022;
        float colId = floor(scaledX);
        float u = fract(scaledX); // 0..1 across column width
        float cid = hash12(vec2(colId, 11.7));
        // Slight irregular prism-to-prism width shift & recessed dark vertical seams
        float edgeDist = min(u, 1.0 - u);
        float vertJoint = 1.0 - smoothstep(0.025, 0.11, edgeDist);
        // Three-sided visible hex prism bevel profile (left flank, flat front face, right flank)
        float bevel = u < 0.24 ? -1.0 : (u > 0.76 ? 1.0 : 0.0);
        float innerEdge = 1.0 - smoothstep(0.015, 0.06, min(abs(u - 0.24), abs(u - 0.76)));
        float seamCombined = max(vertJoint, innerEdge * 0.16);
        // Staggered horizontal cooling cross-joints keyed per basalt column
        float tierY = faceUV.y * mix(0.048, 0.14, cid) + cid * 3.7 + (vnoise2(vec2(colId * 0.7, faceUV.y * 0.05)) - 0.5) * 0.35;
        tierY += u * (cid - 0.5) * 0.21;
        float fy = fract(tierY);
        float crossJoint = 1.0 - smoothstep(0.008, 0.036, min(fy, 1.0 - fy));
        float facetShade = 0.52 + 0.18 * bevel * (cid > 0.5 ? 1.0 : -0.8) + (cid - 0.5) * 0.22;
        return vec4(seamCombined, crossJoint, cid, clamp(facetShade, 0.12, 1.0));
      }

      // Full triplanar hexagonal basalt bundle combining vertical wall flutes + horizontal hex caps
      vec4 evalTriplanarHexBasalt(vec3 wp, vec3 tw) {
        vec4 accum = vec4(0.0);
        if (tw.z > 0.005) accum += evalBasaltColumnFace(wp.xy, 0.32) * tw.z;
        if (tw.x > 0.005) accum += evalBasaltColumnFace(wp.zy + vec2(37.1, 0.0), 0.32) * tw.x;
        if (tw.y > 0.005) {
          vec2 topHex = evalHexBasaltTerrain(wp.xz * 0.34);
          float topTier = fract(wp.y * 0.22 + topHex.y * 2.9);
          float topCross = 1.0 - smoothstep(0.03, 0.11, min(topTier, 1.0 - topTier));
          accum += vec4(topHex.x, topCross * 0.35, topHex.y, 0.36 + 0.56 * topHex.y) * tw.y;
        }
        return accum;
      }

      ${SANDSTONE_GLSL}
      ${SALT_PAN_GLSL}

      // Small, fixed crystals. Taper the light within each cell and
      // extinguish the sparkle as its footprint drops below a pixel.
      float crystalPoints(vec2 p, float footprint) {
        vec2 cell = floor(p);
        float seed = hash12(cell);
        vec2 local = fract(p) - 0.5 - 0.38 * (vec2(hash12(cell + 7.2), hash12(cell - 3.4)) - 0.5);
        float disk = 1.0 - smoothstep(0.0, 0.05, dot(local, local));
        return disk * smoothstep(0.75, 0.95, seed) * (1.0 - smoothstep(0.15, 0.69, footprint));
      }

      void main() {
        const vec2 SAS_AXIS = vec2(0.860129, 0.510077);
        const vec2 SAS_CROSS = vec2(-0.510077, 0.860129);
        const vec2 WIND_DIR = vec2(0.882075, 0.471108);
        const vec2 CROSS_WIND = vec2(-0.471108, 0.882075);

        vec3 baseN = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        // Smooth two-band distance LOD: skips micro/mid procedural octaves cleanly on far pixels with zero popping
        float lodNearToMid = smoothstep(420.0, 960.0, distToCam);
        float lodMidToFar = smoothstep(960.0, 1750.0, distToCam);
        float microLodW = 1.0 - lodNearToMid;
        float midLodW = 1.0 - lodMidToFar;
        float detailFade = midLodW;

        float y = vWorldPos.y;
        float steepness = clamp(1.0 - baseN.y, 0.0, 1.0);
        // Material boundaries must be continuous across the grid's diagonals.
        // The interpolated steepness retains narrow crests where averaged
        // opposing normals would otherwise paint a stripe of meadow.
        vec3 faceN = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        rockPixelM = max(length(dFdx(vWorldPos)), length(dFdy(vWorldPos)));
        if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;
        float cliffSteep = max(steepness, vDetail.y * 0.93);
        float valleyAO = vDetail.z;
        float waterDepth = vDetail.w; // > 0 underwater, < 0 above water
        float aboveWater = -waterDepth;
        float isWaterActive = step(-500.0, uWaterLevel);
        bool evalClassicBiomes = uVolcanicFactor < 0.995;

        // True triplanar geological blend weights: abs(baseN)^4 without transcendental pow()
        vec3 n2 = baseN * baseN;
        vec3 triW = n2 * n2;
        triW /= max(triW.x + triW.y + triW.z, 0.0001);

        // Normalize biome weights defensively
        float bSum = max(vBiome.x + vBiome.y + vBiome.z + vBiome.w, 0.001);
        float wAlpine = vBiome.x / bSum;
        float wJungle = vBiome.y / bSum;
        float wDesert = vBiome.z / bSum;
        float wOcean = vBiome.w / bSum;

        // Multi-scale world-space & triplanar procedural geology (ZERO planar stretching or zebra sin(y)!)
        vec2 pXZ = vWorldPos.xz;
        vec2 groundDx = dFdx(pXZ), groundDy = dFdy(pXZ);
        float groundFootprint = max(length(groundDx), length(groundDy));
        float fBroad = fbm2Fast(pXZ * 0.0042);
        float fMed = fbm2(pXZ * 0.021 + vec2(fBroad * 1.35));
        float fFine = midLodW > 0.005 ? mix(0.5, fbm2Fast(pXZ * 0.11), midLodW) : 0.5;
        float grainWeight = microLodW * (1.0 - smoothstep(0.22, 1.45, groundFootprint * 0.56));
        float fMicro = grainWeight > 0.005 ? mix(0.5, vnoise2(pXZ * 0.56), grainWeight) : 0.5;

        // Domain-warped triplanar geological bedding & crisp vertical rock fractures (tight warp prevents blurry rings)
        vec3 warpPos = vWorldPos + vec3((fBroad - 0.5) * 11.0, (fMed - 0.5) * 6.0, (fBroad - 0.5) * 11.0);
        float triRockBase = triplanarFbm(warpPos, triW, 0.038);
        float triFracture = midLodW > 0.005
          ? mix(0.55, triplanarCrag(warpPos * vec3(1.0, 0.65, 1.0), triW, 0.125), midLodW)
          : 0.55;
        float triFineCrag = midLodW > 0.005
          ? mix(0.5, triplanarCrag(vWorldPos, triW, 0.31), midLodW)
          : 0.5;
        // Non-periodic weathered geological bedding layers (only needed by jungle & ocean cliffs)
        float rockBedding = (evalClassicBiomes && (wJungle > 0.005 || wOcean > 0.005))
          ? triplanarFbm(vec3(warpPos.x * 0.38, warpPos.y * 1.85, warpPos.z * 0.38), triW, 0.062)
          : 0.5;
        float cliffFractureCrevice = smoothstep(0.70, 0.95, triFracture * 0.62 + triFineCrag * 0.38);

        // Scree / talus aprons naturally gathering at the foot of steep cliffs
        float talusZone =
          smoothstep(0.16, 0.31, steepness) *
          (1.0 - smoothstep(0.36, 0.56, steepness)) *
          (1.0 - smoothstep(0.56, 0.96, valleyAO));
        float talusGravel = clamp(fFine * 0.55 + fMicro * 0.45, 0.0, 1.0);

        // Drive alpine snowline from uSeaLevelTempC:
        // On Aurelia (+8°C) tempSnowShift == 0.0 -> snowLine stays identically at 150.0m!
        // On Borealis (-14°C) tempSnowShift == 1.0 -> snowLine drops cleanly to uWaterLevel + 0.3m!
        float tempSnowShift = 1.0 - smoothstep(-4.0, 4.0, uSeaLevelTempC);
        float polarSnowShift = tempSnowShift * (1.0 - uTwilightSlateFactor);
        float temperateAlpine = (1.0 - tempSnowShift) * (1.0 - uTwilightSlateFactor) * wAlpine;

        // Pre-initialize cross-biome outputs cleanly so inactive biomes skip all ALU
        vec3 alpAlbedo = vec3(0.0);
        float alpRough = 0.84;
        float alpSpec = 0.08;
        float alpSnowMask = 0.0;
        float quartzVeinMask = 0.0;
        float icebergMask = 0.0;
        float icebergWallMask = 0.0;
        float icebergBevelRim = 0.0;
        float icebergCrevice = 0.0;
        vec3 iceWarp = vec3((fBroad - 0.5) * 16.0 + (fMed - 0.5) * 4.5, (fMed - 0.5) * 5.0, (fBroad - 0.5) * 16.0 - (fMed - 0.5) * 4.5);
        vec3 icePos = (vWorldPos + iceWarp) * vec3(0.54, 1.06, 0.54);
        vec2 sasUV = vec2(dot(pXZ, SAS_AXIS), dot(pXZ, SAS_CROSS));
        float sasWarp = 0.0;
        float sastrugiTrough = 0.0;

        // ---- 1. ALPINE MOUNTAINS (Aurelia-79 & Northern Grand Traverse) ----
        // Razor-sharp Dolomite / Swiss Alps angular granite crags, vertical couloirs & tilted strata (ZERO round blobs!)
        if (evalClassicBiomes && wAlpine > 0.005) {
          float meadowSun = smoothstep(0.29, 0.73, fFine * 0.45 + fMed * 0.35 + fBroad * 0.20);
          vec3 alpMeadow = mix(vec3(0.040, 0.104, 0.055), vec3(0.142, 0.224, 0.070), meadowSun);
          alpMeadow = mix(alpMeadow, vec3(0.07, 0.14, 0.085), smoothstep(64.0, 126.0, y));

          // Smooth far-horizon alpine anti-aliasing (1800..3400m) prevents salt-and-pepper speckling on distant northWall ridges
          float farAlpineLodW = 1.0 - smoothstep(1800.0, 3400.0, distToCam);
          // Preserve low-frequency rock strata & couloir breakup out to 6000m (zero flat white pancake)
          float farMacroW = mix(0.55, 1.0, farAlpineLodW);
          float farHorizonFade = 1.0 - smoothstep(4600.0, 6500.0, distToCam);
          // Desaturate and break up flat low valley floors on the distant horizon (no flat olive-green strip!)
          vec3 farValleySlate = mix(vec3(0.18, 0.24, 0.25), vec3(0.32, 0.36, 0.39), smoothstep(0.35, 0.85, fBroad));
          alpMeadow = mix(alpMeadow, farValleySlate, (1.0 - farAlpineLodW) * 0.78);

          // Vertical alpine couloir / avalanche-chute streaks stretched along world Y at 0.10 & 0.26
          vec3 couloirP = vec3(vWorldPos.x, vWorldPos.y * mix(0.63, 0.78, polarSnowShift), vWorldPos.z);
          float alpCouloirCoarse = mix(0.5, triplanarCrag(couloirP, triW, 0.10), farAlpineLodW);
          if (farAlpineLodW < 0.995) {
            float alpCouloirMacro = triplanarCrag(couloirP, triW, 0.032);
            alpCouloirCoarse = mix(alpCouloirCoarse, alpCouloirMacro, (1.0 - farAlpineLodW) * farMacroW * farHorizonFade);
          }
          float alpCouloirFine = midLodW > 0.005
            ? mix(alpCouloirCoarse, triplanarCrag(couloirP + vec3(3.7, 0.0, -5.1), triW, 0.26), midLodW)
            : alpCouloirCoarse;
          float alpCouloir = pow(max(clamp(alpCouloirCoarse * 0.56 + alpCouloirFine * 0.44, 0.0, 1.0), 0.0001), 1.55);

          // Tilted angular granite cleavage strata & fractured dihedrals at 0.10 & 0.26
          // Multi-scale domain warp dissolves regular diagonal corrugation on shadowed Borealis ice cliffs
          vec3 alpWarp = vec3(fBroad * 4.2 - 2.1, fMed * 2.8 - 1.4, -fBroad * 3.6 + 1.8);
          vec3 alpTiltP = vec3(
            vWorldPos.x * 0.92 + vWorldPos.y * 0.34,
            vWorldPos.y * 0.92 - vWorldPos.x * 0.34,
            vWorldPos.z * 0.94 + vWorldPos.y * 0.28
          ) + alpWarp;
          float alpCleavWarp = mix(0.5, triplanarFbm(alpTiltP * vec3(0.28, 0.42, 0.30) + vec3(fMed * 2.4, -fBroad * 1.8, fBroad * 1.6), triW, 0.046), farAlpineLodW);
          float alpStrataA = mix(0.5, triplanarCrag(vec3(alpTiltP.x * 0.46, alpTiltP.y * 1.48, alpTiltP.z * 0.46), triW, 0.10), farAlpineLodW);
          if (farAlpineLodW < 0.995) {
            float macroBlend = (1.0 - farAlpineLodW) * farMacroW * farHorizonFade;
            float alpCleavMacro = triplanarFbm(alpTiltP * vec3(0.28, 0.42, 0.30), triW, 0.032);
            float alpStrataMacro = triplanarCrag(vec3(alpTiltP.x * 0.46, alpTiltP.y * 1.48, alpTiltP.z * 0.46), triW, 0.048);
            alpCleavWarp = mix(alpCleavWarp, alpCleavMacro, macroBlend);
            alpStrataA = mix(alpStrataA, alpStrataMacro, macroBlend);
          }
          float alpStrataB = midLodW > 0.005
            ? mix(alpStrataA, triplanarCrag(vec3(alpTiltP.x * 0.74, alpTiltP.y * 1.98, alpTiltP.z * 0.74), triW, 0.26), midLodW)
            : alpStrataA;
          alpStrataA = mix(alpStrataA, alpCleavWarp, 0.42);
          alpStrataB = mix(alpStrataB, alpCleavWarp, 0.28);
          float alpStrataC = midLodW > 0.005 && cliffSteep > 0.16
            ? mix(0.5, triplanarCrag(vec3(alpTiltP.x * 1.42, alpTiltP.y * 3.85, alpTiltP.z * 1.42), triW, 0.34), midLodW * smoothstep(0.16, 0.40, cliffSteep))
            : 0.5;
          float alpCragSharp = clamp(alpStrataA * 0.46 + alpStrataB * 0.36 + alpStrataC * 0.18, 0.0, 1.0);
          float alpDihedral = smoothstep(0.44, 0.88, alpCragSharp);
          float alpCrevice = smoothstep(0.66, 0.94, max(alpCouloirFine, max(alpStrataB, alpStrataC * 0.96)));
          // Break up steep parallel gullies where they meet a second
          // fracture plane. Retain the sharp fine grain on exposed granite.
          float crossJoint = smoothstep(0.65, 0.95, max(triFineCrag, triFracture * 0.90));
          alpCrevice = mix(alpCrevice, crossJoint * 0.80, temperateAlpine * 0.33);
          if (polarSnowShift > 0.01) {
            vec3 polarRockP = vec3(vWorldPos.x * 0.58, vWorldPos.y * 1.12, vWorldPos.z * 0.58)
              + vec3((fBroad - 0.5) * 10.0, (fMed - 0.5) * 4.0, (fBroad - 0.5) * 10.0);
            float polarFacet = triplanarIceFacet(polarRockP, triW, 0.085);
            float polarBlend = polarSnowShift * 0.96;
            alpCragSharp = mix(alpCragSharp, polarFacet, polarBlend);
            alpCouloir = mix(alpCouloir, polarFacet, polarBlend);
            alpCrevice = mix(alpCrevice, smoothstep(0.66, 0.96, polarFacet) * 0.42, polarBlend);
          }

          vec3 alpGraniteCharcoal = vec3(0.11, 0.13, 0.16);
          vec3 alpGraniteSlate = vec3(0.28, 0.30, 0.34);
          vec3 alpGranitePale = vec3(0.55, 0.54, 0.51);
          vec3 alpGraniteDolomite = vec3(0.69, 0.66, 0.61);
          vec3 alpCliff = mix(alpGraniteCharcoal, alpGraniteSlate, smoothstep(0.16, 0.72, alpStrataA * 0.54 + alpCouloirCoarse * 0.30 + alpStrataC * 0.16));
          alpCliff = mix(alpCliff, alpGranitePale, alpDihedral * 0.64);
          alpCliff = mix(alpCliff, alpGraniteDolomite, smoothstep(0.60, 0.92, alpStrataB) * 0.44);
          // Pale beds alternate with blue slate and rust from oxidised
          // seams. Follow the warped rock grain, even on vertical faces.
          float iron = smoothstep(0.39, 0.68, 0.56 * alpCleavWarp + 0.30 * triRockBase + 0.14 * alpStrataB);
          vec3 mineral = mix(vec3(0.68, 0.85, 1.04), vec3(1.24, 0.93, 0.68), iron);
          alpCliff *= mix(vec3(1.0), mineral, 0.78 * temperateAlpine);
          alpCliff *= 1.0 - alpCrevice * 0.50;
          alpCliff *= 0.82 + 0.26 * smoothstep(0.28, 0.84, alpCouloir);

          float alpCliffMask = smoothstep(0.19, 0.33, cliffSteep + (alpCragSharp - 0.52) * 0.10);
          // Above alpine treeline (118..152m), exposed flat ridges & promontories transition cleanly
          // from sub-alpine meadow into weathered dark-grey Dolomite granite bedrock (zero high-alt grass!)
          float highAlpineRockZone = smoothstep(118.0, 152.0, y + (alpCragSharp - 0.5) * 14.0);
          vec3 alpBareRock = mix(alpCliff, alpGraniteCharcoal * 1.15, smoothstep(0.35, 0.85, alpCrevice) * 0.35);
          alpAlbedo = mix(alpMeadow, alpBareRock, max(alpCliffMask, highAlpineRockZone * 0.94));
          // Bright angular Dolomite talus / scree aprons gathering cleanly beneath steep cliff walls
          vec3 alpScree = mix(vec3(0.36, 0.38, 0.41), vec3(0.63, 0.62, 0.59), clamp(talusGravel * 0.62 + alpStrataB * 0.38, 0.0, 1.0));
          alpAlbedo = mix(alpAlbedo, alpScree, talusZone * 0.84 * (1.0 - alpCliffMask * 0.42));

          // Glacial cobble riverbeds & pale turquoise silt along alpine riverbanks
          float alpBank = (1.0 - smoothstep(-0.5, 4.2, aboveWater + (fFine - 0.5) * 2.5)) * isWaterActive;
          vec3 alpCobble = mix(vec3(0.115, 0.146, 0.172), vec3(0.305, 0.295, 0.265), talusGravel);
          if (temperateAlpine > 0.01 && aboveWater < 64.0 && alpCliffMask < 1.0) {
            // Low heather and dried rushes give way to shingle at the
            // high-water line. Break up the edge with small stones and
            // use the projected cell size to keep it quiet in flight.
            float moss = smoothstep(0.22, 0.72, fFine * 0.45 + fMed * 0.20 + fMicro * 0.35);
            float heather = smoothstep(0.42, 0.72, 0.56 * fMed + 0.44 * fMicro);
            float tuftFade = 1.0 - smoothstep(0.04, 0.40, groundFootprint);
            float tufts = tuftFade > 0.005
              ? mix(0.5, vnoise2(pXZ * vec2(3.1, 2.2) + vec2(fFine, fMicro)), tuftFade) : 0.5;
            float lowSlope = temperateAlpine * (1.0 - alpCliffMask) * (1.0 - smoothstep(22.0, 64.0, aboveWater));
            vec3 undergrowth = mix(vec3(0.038, 0.082, 0.043), vec3(0.14, 0.204, 0.056), moss);
            undergrowth = mix(undergrowth, vec3(0.242, 0.163, 0.068), heather * 0.75);
            alpAlbedo = mix(alpAlbedo, undergrowth * (0.62 + 0.72 * tufts), lowSlope * 0.83);
            float shingleEdge = aboveWater + 7.6 * (fFine - 0.5) + 4.2 * (fMicro - 0.5) + 1.4 * (tufts - 0.5);
            float shingle = 1.0 - smoothstep(0.6, 6.2, shingleEdge);
            float stoneTone = smoothstep(0.19, 0.81, 0.46 * fMicro + 0.54 * tufts);
            alpBank = mix(alpBank, shingle, lowSlope);
            alpCobble = mix(alpCobble, mix(vec3(0.072, 0.079, 0.081), vec3(0.34, 0.30, 0.24), stoneTone), lowSlope);
          }
          alpAlbedo = mix(alpAlbedo, alpCobble, alpBank * 0.86);

          if (polarSnowShift > 0.01) {
            float polarStrata = mix(alpStrataB, alpCragSharp, polarSnowShift * 0.85);
            vec3 polarSlate = mix(vec3(0.055, 0.095, 0.165), vec3(0.22, 0.31, 0.43), alpCragSharp);
            polarSlate = mix(polarSlate, vec3(0.32, 0.42, 0.54), smoothstep(0.62, 0.92, polarStrata) * 0.30);
            polarSlate *= 1.0 - alpCrevice * 0.34;
            // Suppress green alpine meadow & warm cobble 100% on frozen polar fjord worlds
            alpAlbedo = mix(alpAlbedo, polarSlate, polarSnowShift);
          }

          // Dedicated Orion-79 twilight fractured metamorphic slate & tilted crystalline quartz veins
          if (uTwilightSlateFactor > 0.01) {
            float slateCleav = clamp(alpStrataA * 0.52 + alpStrataB * 0.48, 0.0, 1.0);
            vec3 slateIndigo = vec3(0.052, 0.066, 0.114);
            vec3 slateBlue = vec3(0.175, 0.205, 0.295);
            vec3 slateLavender = vec3(0.41, 0.44, 0.56);
            vec3 twilightSlate = mix(slateIndigo, slateBlue, smoothstep(0.18, 0.74, slateCleav));
            twilightSlate = mix(twilightSlate, slateLavender, smoothstep(0.58, 0.92, alpDihedral) * 0.52);
            // Narrow, pale seams should catch the eye before the darker
            // joints. Let their depth vary with the surrounding bedding.
            twilightSlate *= 1.0 - alpCrevice * (0.24 + 0.20 * crossJoint);
            // Two families of short mineral seams follow the folded
            // bedding. Let each one taper out where the slate is denser.
            float qFoot = 0.18 * rockPixelM;
            vec2 qCoord = vec2(
              dot(vWorldPos, vec3(0.064, 0.139, -0.043)) + alpCleavWarp * 0.76 + triRockBase * 0.48,
              dot(vWorldPos, vec3(-0.055, 0.031, 0.117)) + fMed * 0.48 + fFine * 0.27
            );
            float qWidth = smoothstep(0.36, 0.78, triFineCrag * 0.45 + triRockBase * 0.32 + fMicro * 0.23);
            float qMajor = quartzSeam(qCoord, qWidth * 0.042, qFoot);
            vec2 secondary = mat2(0.788, 0.616, -0.616, 0.788) * qCoord * 2.1;
            float qMinor = quartzSeam(secondary, qWidth * 0.031, qFoot * 2.1) * midLodW;
            quartzVeinMask = clamp(max(qMajor, qMinor * 0.65) * (0.38 + 0.62 * max(alpCliffMask, highAlpineRockZone)), 0.0, 1.0);
            vec3 quartzCol = mix(vec3(0.66, 0.72, 0.86), vec3(0.84, 0.88, 0.94), clamp(qMajor * 0.65 + fMicro * 0.35, 0.0, 1.0));
            twilightSlate = mix(twilightSlate, quartzCol, quartzVeinMask * 0.54);
            alpAlbedo = mix(alpAlbedo, twilightSlate, uTwilightSlateFactor);
          }

          float cirqueSnowShift = (fBroad - 0.5) * mix(48.0, 2.0, polarSnowShift);
          float baseSnowLine = mix(mix(150.0, 196.0, uTwilightSlateFactor), uWaterLevel + 0.3, polarSnowShift) + cirqueSnowShift;
          float snowNoiseAmp = mix(14.0, 2.0, polarSnowShift);
          float snowLine = baseSnowLine + (alpCouloirCoarse - 0.5) * snowNoiseAmp + (fBroad - 0.5) * snowNoiseAmp * 0.35;
          float elevSnow = smoothstep(snowLine - mix(12.0, 1.5, polarSnowShift), snowLine + mix(16.0, 2.5, polarSnowShift), y);
          // Opposing normals cancel at the edges of narrow fjord clefts.
          // Keep the interpolated support for snow, with an upper bound on
          // how much can settle on the near-vertical wall of a serac.
          float wallScour = 1.0 - smoothstep(0.12, 0.36, abs(faceN.y));
          float polarSlope = max(vDetail.y, 0.66 * wallScour);
          float rawSlope = mix(steepness, polarSlope, polarSnowShift);
          float slopeSnow = 1.0 - smoothstep(mix(0.24, 0.38, polarSnowShift), mix(0.38, 0.62, polarSnowShift), rawSlope + (alpCragSharp - 0.52) * 0.14);

          // Wind-scoured Dolomite granite rock-outcrop noise breaks solid snow on mid-altitude exposed rock shelves
          float exposedMidShelf =
            farAlpineLodW *
            (1.0 - polarSnowShift) *
            smoothstep(138.0, 156.0, y) *
            (1.0 - smoothstep(212.0, 238.0, y)) *
            smoothstep(0.84, 0.99, valleyAO);
          float farExposedShelf =
            (1.0 - farAlpineLodW) *
            farMacroW *
            farHorizonFade *
            (1.0 - polarSnowShift) *
            smoothstep(138.0, 158.0, y) *
            (1.0 - smoothstep(280.0, 340.0, y));
          float rockScour = 0.5;
          float driftStreak = 0.5;
          float snowDistDamp = 1.0 - smoothstep(250.0, 950.0, distToCam);
          if (exposedMidShelf > 0.005) {
            float windAlong = dot(pXZ, WIND_DIR);
            float windCross = dot(pXZ, CROSS_WIND);
            float driftWarp = fbm2Fast(vec2(windAlong * 0.012, windCross * 0.045) + vec2(fBroad * 1.4, -fMed * 1.1)) - 0.5;
            // Domain-warped anisotropic fbm2Fast wind-drift streaks eliminate polka-dot blobs from 1.0 - ridgedNoise2
            vec2 scourUV = vec2(windAlong * 0.014 + driftWarp * 1.85, windCross * 0.082 + fMed * 0.95);
            float driftCoarse = fbm2Fast(scourUV);
            float driftFine = microLodW > 0.005
              ? mix(0.5, fbm2Fast(scourUV * vec2(1.45, 2.35) + vec2(-fFine * 0.85 + driftWarp * 1.1, fMed * 1.25)), microLodW)
              : 0.5;
            driftStreak = clamp(driftCoarse * 0.65 + driftFine * 0.35, 0.0, 1.0);
            driftStreak = mix(0.5, driftStreak, 0.35 + 0.65 * snowDistDamp);
            rockScour = 1.0 - driftStreak;
          }
          float highSummitMantle = smoothstep(mix(225.0, uWaterLevel + 4.0, polarSnowShift), mix(255.0, uWaterLevel + 24.0, polarSnowShift), y);
          float snowDriftRibs =
            smoothstep(0.32, 0.78, driftStreak) *
            smoothstep(0.28, 0.72, 1.0 - alpCragSharp * 0.62);
          float scouredSlopeSnow = mix(slopeSnow, slopeSnow * (0.18 + 0.76 * snowDriftRibs), exposedMidShelf * (0.55 + 0.33 * snowDistDamp));
          float summitRockRib = smoothstep(mix(0.17, 0.22, polarSnowShift), mix(0.31, 0.48, polarSnowShift), rawSlope + (alpCragSharp - 0.48) * 0.18);
          float farScourCut = farExposedShelf * smoothstep(0.46, 0.78, alpStrataA * 0.58 + alpCouloirCoarse * 0.42);
          scouredSlopeSnow = max(scouredSlopeSnow, highSummitMantle * (1.0 - summitRockRib));
          scouredSlopeSnow *= 1.0 - farScourCut * 0.58;

          // Domain-warped fbm2Fast anisotropic wind-drift tongues eliminate oval snow dots from ridgedNoise2 troughs
          float windU = dot(pXZ, WIND_DIR);
          float windV = dot(pXZ, CROSS_WIND);
          float tongueWarp = fbm2Fast(vec2(windU * 0.011, windV * 0.036) + vec2(fBroad * 1.6, -fMed * 1.1)) - 0.5;
          float ledgeTongue = fbm2Fast(vec2(windU * 0.014 + tongueWarp * 1.9, windV * 0.072 + y * 0.018 + fMed * 0.8));
          float chuteTongue = fbm2Fast(vec2(windU * 0.018 - tongueWarp * 1.6, windV * 0.058 + y * 0.024 - fBroad * 1.2));
          float snowTongueDamp = mix(0.30, 1.0, snowDistDamp);
          float strataLedgeSnow =
            smoothstep(0.46, 0.78, ledgeTongue) *
            (1.0 - smoothstep(0.30, 0.48, rawSlope)) *
            elevSnow *
            (1.0 - exposedMidShelf * (0.48 + 0.42 * rockScour)) *
            (1.0 - exposedMidShelf * (1.0 - snowTongueDamp) * 0.65);
          float couloirChuteSnow =
            smoothstep(0.48, 0.80, chuteTongue) *
            smoothstep(0.34, 0.74, mix(ledgeTongue, driftStreak, exposedMidShelf)) *
            smoothstep(
              mix(122.0 + 46.0 * uTwilightSlateFactor, uWaterLevel, polarSnowShift),
              mix(154.0 + 46.0 * uTwilightSlateFactor, uWaterLevel + 4.0, polarSnowShift),
              y
            ) *
            (1.0 - smoothstep(0.22, 0.44, rawSlope)) *
            (1.0 - exposedMidShelf * (0.46 + 0.40 * rockScour)) *
            mix(1.0, snowTongueDamp, exposedMidShelf);
          alpSnowMask = clamp(max(elevSnow * max(scouredSlopeSnow, strataLedgeSnow * 0.90), couloirChuteSnow * 0.88), 0.0, 1.0);
          alpSnowMask = smoothstep(0.18, 0.72, alpSnowMask);

          // Dual-scale anisotropic wind-carved snow sastrugi sculpted along the prevailing fjord wind
          float windSastrugi = 0.5;
          bool inIceBand = polarSnowShift > 0.25 && aboveWater > -1.5 && aboveWater < 64.0;
          if ((alpSnowMask > 0.01 || inIceBand) && midLodW > 0.005) {
            sasWarp = fbm2Fast(sasUV * vec2(0.025, 0.065) + vec2(fBroad * 1.8, -fMed * 1.4));
            float sasPrimary = ridgedNoise2(sasUV * vec2(0.045, 0.19) + vec2(sasWarp * 1.8, fFine * 0.65));
            float sasFine = microLodW > 0.005
              ? mix(0.5, ridgedNoise2(sasUV * vec2(0.11, 0.42) + vec2(-sasWarp * 1.4, fMed * 0.9)), microLodW)
              : 0.5;
            float sasSlopeMask = 1.0 - smoothstep(0.14, 0.34, cliffSteep);
            windSastrugi = mix(0.5, clamp(sasPrimary * 0.62 + sasFine * 0.38, 0.0, 1.0), midLodW * sasSlopeMask);
            sastrugiTrough = (1.0 - smoothstep(0.24, 0.76, windSastrugi)) * sasSlopeMask;
          }

          vec3 snowTroughBlue = mix(vec3(0.68, 0.82, 0.94), vec3(0.46, 0.67, 0.92), polarSnowShift * 0.85);
          vec3 snowCrestWhite = vec3(0.89, 0.92, 0.94);
          vec3 snowCol = mix(snowTroughBlue, snowCrestWhite, clamp(0.46 + baseN.y * 0.22 + windSastrugi * 0.32 - sastrugiTrough * polarSnowShift * 0.22, 0.0, 1.0));
          alpAlbedo = mix(alpAlbedo, snowCol, alpSnowMask);

          // Borealis-9 translucent aquamarine glacial crevices & faceted blue-white tabular icebergs
          if (inIceBand) {
            float bandTopNoise = (fBroad - 0.5) * 18.0 + (fMed - 0.5) * 8.0 + (triRockBase - 0.5) * 10.0;
            float nearWaterBand = (1.0 - smoothstep(12.0 + bandTopNoise, 46.0 + bandTopNoise, aboveWater)) * smoothstep(-1.5, 0.6, aboveWater);
            // Shear-free triplanar conchoidal glacial cleavage + horizontal ancient firn compression strata
            float cleavA = triplanarIceFacet(icePos, triW, 0.12) * 0.62 + triplanarFbm(icePos, triW, 0.10) * 0.38;
            float cleavB = cleavA;
            float iceFineLod = (1.0 - smoothstep(140.0, 420.0, distToCam)) * midLodW;
            if (iceFineLod > 0.005) {
              vec3 icePosB = icePos * vec3(0.92, 1.35, 0.92) + vec3(7.3, -4.1, 11.9);
              float cB = triplanarIceFacet(icePosB, triW, 0.24) * 0.62 + triplanarFbm(icePosB, triW, 0.20) * 0.38;
              cleavB = mix(cleavA, cB, iceFineLod);
            }
            float iceBands = smoothstep(0.26, 0.82, fbm2Fast(vec2(icePos.x * 0.03 + icePos.z * 0.03, icePos.y * 0.28 + cleavA * 1.4)));
            icebergCrevice = smoothstep(0.60, 0.86, max(cleavA * 0.94, cleavB * 0.88));

            vec3 iceDeepSapphire = vec3(0.11, 0.27, 0.48);
            vec3 iceTranslucentAqua = vec3(0.32, 0.72, 0.86);
            vec3 iceFrostFacet = vec3(0.72, 0.86, 0.94);
            vec3 iceSnowCap = vec3(0.86, 0.90, 0.94);

            vec3 iceWallCol = mix(iceDeepSapphire, iceFrostFacet, smoothstep(0.18, 0.76, cleavA * 0.56 + iceBands * 0.44));
            // Restrained translucent glacial veins etched inside steep ice walls (zero neon cyan block tint)
            iceWallCol = mix(iceWallCol, iceTranslucentAqua, clamp(icebergCrevice * 0.54 + smoothstep(0.58, 0.90, cleavB) * 0.16, 0.0, 0.70));
            // Wave-carved wet blue waterline undercut notch anchoring icebergs in the dark fjord
            float waveNotch = 1.0 - smoothstep(0.2, 5.8, aboveWater);
            iceWallCol = mix(iceWallCol, iceDeepSapphire * 0.58 + vec3(0.03, 0.12, 0.22), waveNotch * 0.62);

            float iceTopAlign = 1.0 - max(cliffSteep, polarSlope);
            float iceTopCap = smoothstep(0.58, 0.82, iceTopAlign);
            icebergBevelRim = smoothstep(0.54, 0.72, iceTopAlign) * (1.0 - smoothstep(0.74, 0.90, iceTopAlign));
            vec3 bergDeckCol = mix(mix(vec3(0.73, 0.85, 0.94), iceSnowCap, 0.55 + 0.45 * windSastrugi), iceTranslucentAqua * 0.92, icebergCrevice * 0.22);
            vec3 bergCol = mix(iceWallCol, bergDeckCol, iceTopCap);
            // Crisp crystalline bevel catching arctic twilight along the tabular shoulder rim
            bergCol = mix(bergCol, vec3(0.79, 0.89, 0.94), icebergBevelRim * 0.44);

            // Strongest on steep tabular walls near fjord sea level & flat tops of icebergs (never green mounds)
            icebergWallMask = polarSnowShift * nearWaterBand * smoothstep(0.14, 0.44, cliffSteep);
            float bergPresence = clamp(icebergWallMask * 1.18 + smoothstep(0.20, 0.54, cliffSteep) * 0.36 * nearWaterBand, 0.0, 1.0);
            icebergMask = polarSnowShift * nearWaterBand * max(bergPresence, (1.0 - smoothstep(1.5, 14.0, aboveWater)) * 0.54);
            alpAlbedo = mix(alpAlbedo, bergCol, icebergMask);
          }

          float iceTopRough = mix(0.085, 0.30, smoothstep(0.60, 0.86, baseN.y));
          alpRough = mix(0.84, mix(0.34, 0.42, polarSnowShift * sastrugiTrough), alpSnowMask);
          alpRough = mix(alpRough, mix(iceTopRough, 0.08, icebergBevelRim * 0.8), icebergMask * 0.92);
          alpSpec = mix(0.08, 0.46, alpSnowMask);
          float iceTopSpec = mix(0.90, 0.50, smoothstep(0.60, 0.86, baseN.y));
          alpSpec = mix(alpSpec, max(iceTopSpec, icebergBevelRim * 0.92), icebergMask * 0.92);
          float qGlintW = quartzVeinMask * uTwilightSlateFactor * (1.0 - alpSnowMask);
          alpRough = mix(alpRough, 0.24, qGlintW * 0.72);
          alpSpec = mix(alpSpec, 0.68, qGlintW * 0.68);
        }

        // ---- 2. TROPICAL JUNGLE (Calypso-4 & Western Grand Traverse) ----
        // Deep rich shadowed rainforest humus, fern understory & dappled emergent moss floor (ZERO flat lawn!)
        vec3 junAlbedo = vec3(0.0);
        float junRough = 0.86;
        float junSpec = 0.05;
        float junCliffMask = 0.0;
        float junWetWall = 0.0;
        if (evalClassicBiomes && wJungle > 0.005) {
          vec3 junCanopyDeep = vec3(0.024, 0.095, 0.042);
          vec3 junCanopyMid = vec3(0.062, 0.195, 0.068);
          vec3 junCanopySun = vec3(0.115, 0.265, 0.088);
          vec3 junHumus = vec3(0.055, 0.072, 0.036);
          float fernMottle = midLodW > 0.005
            ? mix(fMed, fbm2Fast(pXZ * 0.24 + vec2(fMed * 3.1)), midLodW)
            : fMed;
          vec3 junFoliage = mix(junCanopyDeep, junCanopyMid, fMed);
          junFoliage = mix(junFoliage, junCanopySun, smoothstep(0.46, 0.84, fFine * 0.65 + fernMottle * 0.35) * 0.56);
          junFoliage = mix(junFoliage, junHumus, smoothstep(0.55, 0.88, 1.0 - fernMottle) * 0.45);
          // Deep dappled under-canopy AO breaks up plateau surfaces into organic rainforest foliage shadow!
          float junUnderCanopyMask = smoothstep(2.5, 11.0, aboveWater) * (1.0 - smoothstep(0.20, 0.42, cliffSteep));
          float junCanopyDapple = 0.36 + 0.34 * fernMottle + 0.22 * fFine + 0.14 * fMicro;
          junFoliage *= mix(1.0, junCanopyDapple, junUnderCanopyMask * 0.88);

          // Dark wet triplanar volcanic basalt & moss-draped craggy karst gorge walls (crisp fine fissures)
          junCliffMask = smoothstep(0.18, 0.36, cliffSteep + (triFineCrag - 0.5) * 0.14);
          float junGrainFade = 1.0 - smoothstep(45.0, 150.0, distToCam);
          float junFracOct1 = 0.5;
          float junFracOct2 = 0.5;
          if (junCliffMask > 0.01 && junGrainFade > 0.005) {
            vec3 junCragP = vec3(vWorldPos.x, vWorldPos.y * 0.62, vWorldPos.z);
            junFracOct1 = triplanarCrag(junCragP, triW, 0.58);
            junFracOct2 = triplanarCrag(junCragP + vec3(5.3, -2.7, 8.1), triW, 1.24);
          }
          float junFracMix = junFracOct1 * 0.62 + junFracOct2 * 0.38;
          float junAlbedoGrain = (junFracMix - 0.5) * junGrainFade;
          vec3 junBasalt = mix(vec3(0.055, 0.068, 0.068), vec3(0.22, 0.215, 0.195), clamp(triRockBase * 0.46 + rockBedding * 0.34 + triFineCrag * 0.20, 0.0, 1.0));
          junBasalt *= clamp(0.90 + 0.18 * (triFineCrag * 0.6 + fMicro * 0.4) + junAlbedoGrain * 0.36, 0.68, 1.26);
          junBasalt *= 1.0 - cliffFractureCrevice * 0.44;
          vec3 junCliff = mix(junBasalt, vec3(0.045, 0.165, 0.058), smoothstep(0.42, 0.78, triRockBase) * (1.0 - cliffSteep * 0.56));
          junAlbedo = mix(junFoliage, junCliff, junCliffMask);
          // Micro-roughness breakup prevents glistening wet karst walls from reading as glossy plastic strips
          float junMicroBreakup = clamp(triFineCrag * 0.38 + junFracMix * 0.42 + fMicro * 0.20, 0.0, 1.0);
          junWetWall = junCliffMask * (1.0 - smoothstep(4.0, 95.0, aboveWater)) * smoothstep(0.05, 0.48, vRiver + (1.0 - valleyAO) * 0.6);
          junAlbedo *= mix(1.0, 0.58, junWetWall * 0.78 * (0.72 + 0.28 * junMicroBreakup));
          // Mossy boulder talus at gorge cliff bases
          junAlbedo = mix(junAlbedo, mix(vec3(0.09, 0.125, 0.085), vec3(0.16, 0.20, 0.12), talusGravel), talusZone * 0.62);
          // Wet mossy riverbanks
          float junBank = (1.0 - smoothstep(-1.5, 6.5, aboveWater)) * isWaterActive;
          junAlbedo = mix(junAlbedo, vec3(0.09, 0.15, 0.085) * (0.72 + 0.36 * fMicro), junBank * 0.72);
          // Flood-scoured limestone shows through in the splash zone.
          // Moss follows the joints above the mineral lip.
          if (aboveWater > 0.0 && aboveWater < 5.0 && rockPixelM < 0.92) {
            float line = aboveWater + 1.18 * (triFineCrag - 0.52) + 2.3 * (rockBedding - 0.5)
              + 1.52 * (triFracture - 0.59);
            float damp = smoothstep(0.0, 0.32, aboveWater) * (1.0 - smoothstep(3.15, 5.0, aboveWater))
              * (1.0 - smoothstep(0.32, 0.92, rockPixelM));
            float wash = (1.0 - smoothstep(0.16, 0.98, abs(line - 1.10)))
              * smoothstep(0.24, 0.76, junMicroBreakup) * junCliffMask;
            float moss = smoothstep(0.47, 0.79, triFracture * 0.63 + fFine * 0.37)
              * smoothstep(1.1, 2.55, line);
            junAlbedo = mix(junAlbedo, vec3(0.084, 0.184, 0.064), moss * damp * 0.43);
            junAlbedo = mix(junAlbedo, vec3(0.32, 0.306, 0.241), wash * damp * 0.43);
          }
          float junWetRockRough = mix(0.44, 0.58, junMicroBreakup);
          float junWetRockWeight = clamp(junCliffMask * 0.65 + junWetWall * 0.52 + junBank * 0.55, 0.0, 1.0);
          junRough = mix(0.86, junWetRockRough, junWetRockWeight);
          junSpec = mix(0.05, 0.24, clamp(junCliffMask * 0.62 + junWetWall * 0.56 + junBank * 0.55, 0.0, 1.0) * mix(1.0, 0.55, junMicroBreakup));
        }

        // ---- 3. DESERT DUNES & NAVAJO SANDSTONE MESAS (Sahara-Prime & Eastern Grand Traverse) ----
        vec3 desAlbedo = vec3(0.0);
        float desRough = 0.54;
        float desSpec = 0.28;
        float desCliffMask = 0.0;
        float ripplePhase = 0.0;
        if (evalClassicBiomes && wDesert > 0.005) {
          float rippleWarp = fMed * 13.5 + fFine * 9.2 + fMicro * 1.8;
          ripplePhase = dot(pXZ, WIND_DIR) * 12.8 + rippleWarp + sin(dot(pXZ, CROSS_WIND) * 0.59 + fFine * 2.4) * 1.85;
        }
        // Compute pixel-footprint derivative in uniform control flow to eliminate midground grazing moire
        float rippleFootprint = length(vec2(dFdx(ripplePhase), dFdy(ripplePhase)));
        float rippleAA = 1.0 - smoothstep(0.85, 2.20, rippleFootprint);
        float rippleAA2 = 1.0 - smoothstep(0.85, 2.20, rippleFootprint * 2.15);
        if (evalClassicBiomes && wDesert > 0.005) {
          float windRipple = sin(ripplePhase);
          float rippleCrest = mix(0.4305, pow(max(0.5 + 0.5 * windRipple, 0.0001), 1.45), rippleAA);

          vec3 sandCrest = vec3(0.76, 0.51, 0.26);
          vec3 sandOchre = vec3(0.62, 0.36, 0.16);
          vec3 sandSlip = vec3(0.48, 0.23, 0.092);
          vec3 desSand = mix(sandOchre, sandCrest, smoothstep(0.26, 0.76, fBroad * 0.42 + fMed * 0.58));
          // Sharp slip-face color contrast on leeward faces
          float slipWeight = smoothstep(0.07, 0.30, cliffSteep);
          desSand = mix(desSand, sandSlip, slipWeight * 0.76);
          desSand *= 0.94 + 0.058 * rippleCrest + (fMicro - 0.5) * 0.075;

          // The same dipping beds crop out in the canyon and its arches.
          // Skip their noise on the flat pan and the low dune faces.
          desCliffMask = smoothstep(0.15, 0.31, cliffSteep + smoothstep(72.0, 118.0, y) * 0.18);
          desAlbedo = desSand;
          if (desCliffMask > 0.001) {
            vec4 bed = sandstoneBeds(vWorldPos, fBroad, triFracture, rockPixelM);
            vec3 mesaWall = mix(vec3(0.34, 0.106, 0.059), vec3(0.69, 0.33, 0.165), bed.x);
            mesaWall = mix(mesaWall, vec3(0.86, 0.59, 0.334), bed.y * 0.74);
            mesaWall *= 0.96 + 0.27 * (triRockBase - 0.5) + 0.15 * (triFineCrag - 0.5);
            mesaWall *= 1.0 - bed.z * 0.19 - bed.w * 0.32 * smoothstep(0.20, 0.64, cliffSteep);
            mesaWall *= 1.0 - cliffFractureCrevice * 0.38;
            desAlbedo = mix(desSand, mesaWall, desCliffMask);
          }
          // Coarse red sandstone talus & canyon-floor boulder scree
          vec3 desTalus = mix(vec3(0.49, 0.23, 0.125), vec3(0.71, 0.41, 0.22), talusGravel);
          desAlbedo = mix(desAlbedo, desTalus, clamp(talusZone * 0.82 + (1.0 - smoothstep(3.0, 14.0, aboveWater)) * desCliffMask * 0.45, 0.0, 0.85));

          // Pale salt flats on dry basins & lush dark wet-sand + emerald reed oasis banks lining the desert river!
          float saltFlat = (1.0 - smoothstep(19.0, 32.0, y)) * (1.0 - smoothstep(0.02, 0.12, cliffSteep)) * (1.0 - smoothstep(0.05, 0.32, vRiver));
          desAlbedo = mix(desAlbedo, vec3(0.83, 0.78, 0.66), saltFlat * 0.38);
          float oasisWetSand = smoothstep(0.06, 0.45, vRiver) * (1.0 - smoothstep(0.4, 9.0, aboveWater)) * isWaterActive;
          desAlbedo = mix(desAlbedo, vec3(0.46, 0.34, 0.19) * (0.8 + 0.3 * fMicro), oasisWetSand * 0.72);
          float oasisBank = smoothstep(0.10, 0.52, vRiver) * (1.0 - smoothstep(1.8, 17.0, aboveWater)) * smoothstep(0.0, 1.4, aboveWater) * isWaterActive;
          desAlbedo = mix(desAlbedo, mix(vec3(0.09, 0.28, 0.09), vec3(0.21, 0.40, 0.13), fFine * 0.6 + fMicro * 0.4), oasisBank * 0.86);

          desRough = mix(0.54, 0.88, desCliffMask);
          desSpec = mix(0.28, 0.09, desCliffMask);
        }

        // ---- 4. OPEN OCEAN ARCHIPELAGO (Pelagia-54 & Southern Grand Traverse) ----
        vec3 ocnAlbedo = vec3(0.0);
        float ocnRough = 0.84;
        float ocnSpec = 0.08;
        if (evalClassicBiomes && wOcean > 0.005) {
          vec3 coralSand = mix(vec3(0.87, 0.81, 0.63), vec3(0.94, 0.90, 0.76), fFine);
          vec3 basaltDark = vec3(0.075, 0.085, 0.105);
          vec3 basaltMid = vec3(0.18, 0.185, 0.195);
          vec3 basaltLight = vec3(0.30, 0.29, 0.27);
          // Columnar vertical volcanic basalt striation (ZERO vertical green grass streaks!)
          float basaltCol = midLodW > 0.005
            ? mix(triRockBase, triplanarCrag(vec3(vWorldPos.x * 1.4, vWorldPos.y * 0.25, vWorldPos.z * 1.4), triW, 0.12), midLodW)
            : triRockBase;
          vec3 basaltCliff = mix(basaltDark, basaltMid, clamp(triRockBase * 0.55 + rockBedding * 0.45, 0.0, 1.0));
          basaltCliff = mix(basaltCliff, basaltLight, smoothstep(0.55, 0.88, basaltCol) * 0.42);
          basaltCliff *= 1.0 - cliffFractureCrevice * 0.46;
          // Dark sea-spray wave-washed volcanic rock apron up to +8m above sea level
          float sprayZone = (1.0 - smoothstep(0.4, 8.5, aboveWater)) * smoothstep(-1.0, 0.2, aboveWater);
          basaltCliff *= mix(1.0, 0.54, sprayZone * 0.82);

          vec3 islandGrass = mix(vec3(0.055, 0.14, 0.072), vec3(0.17, 0.29, 0.095), fMed * 0.6 + fFine * 0.4);
          float saltWind = smoothstep(0.42, 0.78, fFine * 0.43 + fMed * 0.29 + fMicro * 0.28);
          islandGrass = mix(islandGrass, vec3(0.37, 0.32, 0.16), saltWind * 0.65);
          islandGrass *= 0.76 + 0.32 * fMicro;

          // Irregular bands of damp sand follow local beach elevation.
          float beachMask = (1.0 - smoothstep(1.5, 8.5, aboveWater + (fFine - 0.5) * 3.0 + (fMed - 0.5) * 3.6)) * (1.0 - smoothstep(0.11, 0.34, cliffSteep));
          float oceanCliffMask = smoothstep(0.08, 0.24, cliffSteep + (triFineCrag - 0.5) * 0.075);
          ocnAlbedo = mix(islandGrass, basaltCliff, oceanCliffMask);
          ocnAlbedo = mix(ocnAlbedo, mix(vec3(0.14, 0.15, 0.165), vec3(0.26, 0.26, 0.25), talusGravel), talusZone * 0.65);
          ocnAlbedo = mix(ocnAlbedo, coralSand, clamp(beachMask, 0.0, 1.0));
          // Luminous shallow turquoise coral reef shelf underwater (waterDepth 0.5..14m) -> deep abyssal blue!
          if (waterDepth > 0.0) {
            vec3 coralShelf = mix(vec3(0.14, 0.48, 0.56), vec3(0.76, 0.82, 0.69), smoothstep(0.24, 0.78, fFine * 0.65 + fMed * 0.35));
            vec3 deepSeabed = vec3(0.02, 0.08, 0.18);
            vec3 reefBed = mix(coralShelf, deepSeabed, smoothstep(1.0, 14.5, waterDepth));
            ocnAlbedo = mix(ocnAlbedo, reefBed, smoothstep(0.0, 1.2, waterDepth));
          }
          ocnRough = mix(0.84, 0.26, clamp(beachMask * 0.45 + sprayZone * oceanCliffMask * 0.82, 0.0, 1.0));
          ocnSpec = mix(0.08, 0.46, clamp(beachMask * 0.3 + sprayZone * oceanCliffMask * 0.82, 0.0, 1.0));
        }

        // Washed gravel on sloping shores. The two independent distance
        // fields share one filtered lookup. Only near-camera stones need
        // fine relief. Keep flat sand and sheer rock distinct.
        float strandHeight = 0.0;
        float rootBed = 0.0;
        if (evalClassicBiomes && (wOcean > 0.005 || temperateAlpine > 0.01)
            && aboveWater > 0.0 && aboveWater < 5.6 && cliffSteep > 0.015 && cliffSteep < 0.52) {
          float face = smoothstep(0.015, 0.12, cliffSteep) * (1.0 - smoothstep(0.33, 0.52, cliffSteep));
          float wash = aboveWater + 1.9 * (fFine - 0.5) + 1.07 * (fMicro - 0.5)
            + 0.41 * (triFineCrag - 0.5);
          float band = face * smoothstep(0.0, 0.43, aboveWater) * (1.0 - smoothstep(4.6, 5.6, aboveWater));
          float strand = band * (1.0 - smoothstep(2.45, 4.55, wash));
          float fragments = 0.52;
          float pale = fFine;
          float shoreLod = 1.0 - smoothstep(0.03, 0.24, rockPixelM);
          if (shoreLod * strand > 0.001) {
            const mat2 beach = mat2(0.316, -0.187, 0.187, 0.316);
            vec2 bed = beach * pXZ + vec2(fMed + 0.36 * fFine - 0.19 * fMicro, fFine * 0.84 + 0.27 * fMicro);
            vec4 pieces = textureGrad(uCausticsTex, bed, beach * groundDx, beach * groundDy);
            float stone = smoothstep(0.085, 0.35, pieces.r + 0.46 * (pieces.a - 0.5) + 0.21 * (pieces.g - 0.3));
            float grit = smoothstep(0.06, 0.32, pieces.g + 0.35 * (pieces.a - 0.5));
            fragments = mix(fragments, mix(stone, grit, 0.27 + 0.54 * pieces.a), shoreLod);
            pale = mix(pale, pieces.a, shoreLod);
          }
          if (wOcean > 0.005) {
            // Broken coral piles up on the outer edge of the wet wrack.
            float wrack = (1.0 - smoothstep(0.08, 0.67, abs(wash - 0.91)))
              * smoothstep(0.27, 0.65, fMed * 0.37 + fFine * 0.26 + fMicro * 0.37);
            float shells = 1.0 - smoothstep(0.21, 1.45, abs(wash - 1.70));
            vec3 shingle = mix(vec3(0.095, 0.069, 0.039), vec3(0.42, 0.33, 0.195), fragments);
            vec3 shellsCol = mix(vec3(0.43, 0.34, 0.225), vec3(0.86, 0.81, 0.62), fragments);
            shingle = mix(shingle, shellsCol, smoothstep(0.22, 0.67, pale) * (0.42 + 0.58 * shells));
            shingle = mix(shingle, vec3(0.077, 0.067, 0.031), wrack * (0.82 - 0.43 * fragments));
            ocnAlbedo = mix(ocnAlbedo, shingle, strand * (0.63 + 0.30 * shells));
            strandHeight = strand * wOcean * (0.015 * fragments + 0.024 * shells * fragments + 0.018 * wrack);
            rootBed = wOcean * band * smoothstep(0.63, 1.46, aboveWater);
          }
          if (temperateAlpine > 0.01) {
            // Wet, dark river cobbles with scattered quartz chips.
            float pockets = smoothstep(0.35, 0.67, 0.61 * pale + 0.39 * triFineCrag);
            float exposed = strand * temperateAlpine * (0.21 + 0.79 * pockets) * shoreLod;
            vec3 gravel = mix(vec3(0.056, 0.058, 0.065), vec3(0.355, 0.316, 0.254), fragments);
            gravel = mix(gravel, vec3(0.59, 0.58, 0.54), fragments * smoothstep(0.54, 0.74, pale));
            alpAlbedo = mix(alpAlbedo, gravel, exposed * 0.68);
            alpRough = mix(alpRough, 0.61, exposed * (1.0 - smoothstep(0.26, 1.57, wash)));
            strandHeight += exposed * fragments * 0.039;
          }
        }

        // ---- Combine All Biomes Smoothly ----
        vec3 albedo = evalClassicBiomes
          ? (alpAlbedo * wAlpine + junAlbedo * wJungle + desAlbedo * wDesert + ocnAlbedo * wOcean)
          : vec3(0.0);
        float roughness = evalClassicBiomes
          ? (alpRough * wAlpine + junRough * wJungle + desRough * wDesert + ocnRough * wOcean)
          : 0.5;
        float specStrength = evalClassicBiomes
          ? (alpSpec * wAlpine + junSpec * wJungle + desSpec * wDesert + ocnSpec * wOcean)
          : 0.2;

        // ---- 5. VULCAN-79 OBSIDIAN CALDERA (Glossy Obsidian Glass + Triplanar Hex Basalt + Magma Veins) ----
        vec3 volcanicMagmaGlow = vec3(0.0);
        float obsidianGlossMask = 0.0;
        vec3 columnBevel = vec3(0.0);
        float volcanicGlassRough = 0.25;
        if (uVolcanicFactor > 0.01) {
          // True triplanar hexagonal columnar basalt (vertical fluted prisms on cliffs, hex caps on shelves)
          vec4 hexTri = vec4(0.0, 0.0, 0.5, 0.62);
          float jointWeight = midLodW * (1.0 - smoothstep(0.24, 1.45, rockPixelM));
          if (jointWeight > 0.005) {
            vec3 bed = vWorldPos + (vec3(fMed, triRockBase, fFine) - 0.5) * vec3(4.2, 1.6, 2.4);
            hexTri = mix(hexTri, evalTriplanarHexBasalt(bed, triW), jointWeight);
          }
          float hexVertJoint = hexTri.x;
          float hexCrossJoint = hexTri.y;
          float colHash = hexTri.z;
          float colFacet = hexTri.w;

          // Anisotropic domain-warped lava-flow facets across two rotated domains (zero ridgedNoise2 cellular rings or periodic cone rings)
          vec2 obsWarp = vec2(fBroad * 2.6 - 1.3, fMed * 2.1 - 1.05);
          vec2 obsFlowDomA = mat2(0.866, -0.5, 0.5, 0.866) * (pXZ * vec2(0.055, 0.018)) + obsWarp * 0.85 + vec2(y * 0.025, -y * 0.018);
          vec2 obsFlowDomB = mat2(0.5, -0.866, 0.866, 0.5) * (pXZ * vec2(0.032, 0.092)) - obsWarp * 0.72 + vec2(y * 0.015, y * 0.028);
          float obsFlowA = fbm2Fast(obsFlowDomA);
          float obsFlowB = microLodW > 0.005
            ? mix(obsFlowA, fbm2Fast(obsFlowDomB * 1.45 + vec2(obsFlowA * 1.65 - 0.82, colHash * 1.7)), microLodW)
            : obsFlowA;
          vec2 coneXZ = pXZ - vec2(10.0, -460.0);
          float coneDist = length(coneXZ);
          float obsFlowSheet = fbm2Fast(obsFlowDomB * 0.75 + vec2(obsFlowA * 1.4 - 0.7, fBroad * 1.3));
          float lowApron = 1.0 - smoothstep(18.0, 62.0, aboveWater);
          float obsDistDamp = 1.0 - smoothstep(180.0, 560.0, distToCam);
          float glassPocket = smoothstep(0.36, 0.78, obsFlowA * 0.54 + obsFlowSheet * 0.46);
          float scoriaPocket = smoothstep(0.56, 0.88, fFine * 0.58 + obsFlowB * 0.42);

          // Glossy jet-black volcanic obsidian glass vs cool gunmetal charcoal basalt (ZERO flat brown walls!)
          vec3 obsidianJet = vec3(0.045, 0.048, 0.062);
          vec3 obsidianBlueSheen = vec3(0.098, 0.106, 0.140);
          vec3 obsidianWarmGlint = vec3(0.155, 0.096, 0.084);
          vec3 basaltCrevice = vec3(0.042, 0.048, 0.062);
          vec3 basaltGunmetal = vec3(0.145, 0.152, 0.175);
          vec3 basaltIronEdge = vec3(0.255, 0.258, 0.280);
          vec3 tephraAsh = vec3(0.135, 0.126, 0.128);
          vec3 sulfurCrust = vec3(0.32, 0.27, 0.12);

          float obsMicroGrain = clamp((fFine * 0.42 + fMicro * 0.58) * (0.65 + 0.35 * obsFlowB), 0.0, 1.0);
          vec3 obsCol = mix(obsidianJet, obsidianBlueSheen, smoothstep(0.28, 0.84, obsFlowA * 0.62 + obsFlowSheet * 0.38));
          obsCol = mix(obsCol, obsidianWarmGlint, smoothstep(0.72, 0.96, obsFlowB) * 0.38 * lowApron);
          obsCol *= mix(1.0, 0.86 + 0.30 * obsMicroGrain, 0.35 + 0.65 * obsDistDamp);

          vec3 colBasalt = mix(basaltCrevice, basaltGunmetal, clamp(colFacet * 0.62 + triRockBase * 0.28 + colHash * 0.10, 0.0, 1.0));
          colBasalt = mix(colBasalt, basaltIronEdge, smoothstep(0.62, 0.92, colFacet) * 0.44);
          // Carve crisp dark vertical hexagonal column seams & staggered cross-joints into cliff faces
          float fluting = 0.31 + 0.69 * smoothstep(0.32, 0.75, obsFlowSheet);
          colBasalt *= 1.0 - hexVertJoint * 0.56 * fluting;
          colBasalt *= 1.0 - hexCrossJoint * 0.34 * fluting;
          colBasalt *= 1.0 - cliffFractureCrevice * 0.46;

          float basCliffMask = smoothstep(0.16, 0.38, cliffSteep);
          // Differentiate the sampled joints in uniform control flow. The
          // four pixels used for derivatives can straddle the detail fade.
          float relief = colFacet * 0.31 - max(hexVertJoint * 0.67, hexCrossJoint * 0.3);
          vec2 jointSlope = vec2(dFdx(relief), dFdy(relief));
          vec3 tx = dFdx(vWorldPos), ty = dFdy(vWorldPos);
          if (microLodW > 0.01) {
            vec3 r1 = cross(ty, baseN), r2 = cross(baseN, tx);
            float area = dot(tx, r1);
            vec3 grad = r1 * jointSlope.x + r2 * jointSlope.y;
            grad *= sign(area) / max(abs(area), 1e-6);
            columnBevel = clamp(grad * 0.25, vec3(-0.60), vec3(0.60)) * (basCliffMask * uVolcanicFactor) * microLodW;
          }
          obsidianGlossMask = (1.0 - basCliffMask) * glassPocket * (1.0 - scoriaPocket * 0.72)
            * smoothstep(0.55, 0.88, baseN.y) * (0.16 + 0.84 * lowApron) * obsDistDamp * uVolcanicFactor;
          vec3 vCol = mix(obsCol, colBasalt, basCliffMask);

          // Pulsing incandescent molten magma veins & fissures near caldera basin floor & central cone (10, -460)
          float coneProximity = exp(-(coneDist * coneDist) / (235.0 * 235.0));

          // Fine dark volcanic tephra ash & sulfur fumarole crust restricted to high volcanic rims / cone vicinity
          float ashMask = smoothstep(26.0, 96.0, aboveWater) * smoothstep(0.50, 0.88, baseN.y) * smoothstep(0.38, 0.82, fMed);
          float sulfurNoise = fbm2Fast(obsFlowDomB * 1.15 + vec2(fMed * 2.2, -fBroad * 1.8));
          float sulfurDetail = fbm2Fast(pXZ * 0.095 + obsWarp * 1.4);
          float sulfurMask = smoothstep(32.0, 92.0, aboveWater)
            * smoothstep(0.56, 0.86, sulfurNoise * 0.62 + sulfurDetail * 0.38)
            * smoothstep(0.45, 0.82, baseN.y)
            * (0.28 + 0.72 * coneProximity);
          vCol = mix(vCol, tephraAsh, ashMask * 0.65);
          vCol = mix(vCol, sulfurCrust, sulfurMask * 0.48);

          float basinElevMask = (1.0 - smoothstep(-0.5, 16.0, aboveWater)) * isWaterActive;
          float calderaZone = clamp(max(basinElevMask, coneProximity * (1.0 - smoothstep(8.0, 18.0, aboveWater))), 0.0, 1.0);

          // Smooth far-horizon Vulcan anti-aliasing past ~1800m prevents sparkling lava-seam stippling
          float farVolcLod = 1.0 - smoothstep(1600.0, 2400.0, distToCam);
          // Multi-scale domain-warped dendritic fissure cracks radiating from the volcanic cone
          float crackMajor = 0.0;
          float crackBranch = 0.0;
          float shorelineMelt = (1.0 - smoothstep(-0.4, 4.8, aboveWater)) * isWaterActive;
          if (calderaZone > 0.005 || shorelineMelt > 0.005) {
            vec2 fissureWarp = vec2(fbm2Fast(pXZ * 0.038 + vec2(3.1, 7.4)), fbm2Fast(pXZ * 0.038 + vec2(11.3, 2.7))) - 0.5;
            vec2 fineWarp = vec2(vnoise2(pXZ * 0.11 - vec2(4.7, 9.2)), vnoise2(pXZ * 0.11 + vec2(8.5, -3.4))) - 0.5;
            // Continuous dual rotated orthonormal domains + cross-modulated ridges eliminate degenerate tangDir loops
            vec2 qDomA = mat2(0.866, -0.5, 0.5, 0.866) * (pXZ * 0.068) + fissureWarp * 2.25 + fineWarp * 0.55;
            vec2 qDomB = mat2(0.5, -0.866, 0.866, 0.5) * (pXZ * 0.094) + fissureWarp * 1.85 - fineWarp * 0.48 + vec2(5.7, -3.2);
            float ridgeA = ridgedNoise2(qDomA * vec2(1.0, 0.42));
            float ridgeB = ridgedNoise2(qDomB * vec2(0.46, 1.0));
            float crackGate = smoothstep(0.32, 0.72, fbm2Fast(mat2(0.866, -0.5, 0.5, 0.866) * (pXZ * 0.026) + fissureWarp * 1.2));
            float coneAng = coneDist > 0.01 ? atan(coneXZ.y, coneXZ.x) : 0.0;
            float radialRayMod = 0.35 + 0.65 * pow(abs(sin(coneAng * 7.0 + fBroad * 3.8)), 2.5);
            float fissureNet = max(
              smoothstep(0.88, 0.985, ridgeA) * smoothstep(0.38, 0.86, ridgeB + fMed * 0.28),
              smoothstep(0.89, 0.985, ridgeB) * smoothstep(0.40, 0.86, ridgeA + fBroad * 0.25)
            ) * radialRayMod;
            crackMajor = mix(0.05, fissureNet * (0.55 + 0.45 * crackGate), farVolcLod);
            vec2 qBranch = mat2(0.5, -0.866, 0.866, 0.5) * (pXZ * 0.175) + fissureWarp * 2.05 + fineWarp * 0.75 + vec2(fMed * 1.4, -fBroad * 1.2);
            float branchRidge = ridgedNoise2(qBranch * vec2(1.0, 0.52));
            crackBranch = midLodW > 0.005
              ? smoothstep(0.90, 0.985, branchRidge) * smoothstep(0.34, 0.76, max(ridgeA, ridgeB)) * smoothstep(0.28, 0.76, fMed) * midLodW * farVolcLod
              : 0.0;
          }
          float crackCliff = smoothstep(0.84, 0.96, triFracture) * (0.45 + 0.55 * hexVertJoint) * (1.0 - smoothstep(10.0, 26.0, aboveWater)) * farVolcLod;
          float magmaCrack = clamp(max(max(crackMajor, crackBranch * 0.78), crackCliff * 0.65 * (0.3 + 0.7 * coneProximity)), 0.0, 1.0);

          // Outward convective thermal pulse sweeping away from central vent cone
          float radialWave = sin(coneDist * 0.048 - uTime * 2.1 + fBroad * 5.2);
          float pulse = 0.74 + 0.26 * (0.55 * radialWave + 0.45 * sin(uTime * 1.7 + pXZ.x * 0.032 - pXZ.y * 0.028));
          float magmaMask = clamp(max(calderaZone * magmaCrack * (0.72 + 0.42 * coneProximity), shorelineMelt * (0.42 + 0.58 * magmaCrack)), 0.0, 1.0);
          magmaMask *= mix(0.24, 1.0, farVolcLod);

          // Physical blackbody magma temperature ramp + Beer-Lambert cooled basalt subsurface crust glow
          float crustThickness = clamp(1.25 - calderaZone * 0.65 - magmaCrack * 0.95 - shorelineMelt * 0.55, 0.05, 1.4);
          vec3 magmaCol = evalMagmaCrustGlowSSS(baseN, V, crustThickness, magmaCrack, pulse, uVolcanicFactor);
          volcanicMagmaGlow = magmaCol * magmaMask;

          vec2 vent = coolingFractures(pXZ, vec2(fFine, obsFlowB), triFracture, obsDistDamp);
          float incandescent = vent.r * (.66 + .41 * pulse);
          volcanicMagmaGlow += vec3(1.48,.32,.041) * incandescent
            + vec3(.16,.012,.003) * vent.g;
          vCol *= 1.0 - .52 * vent.g;

          // Subtle warm incandescent rim bounce directly illuminating adjacent cooled basalt crack edges
          float rockRimHeat = smoothstep(0.28, 0.78, max(crackMajor, crackBranch * 0.7)) * calderaZone * (1.0 - magmaMask * 0.75) * farVolcLod;
          vCol += vec3(0.26, 0.055, 0.012) * rockRimHeat * pulse;

          // Dramatic obsidian glass on low caldera aprons vs matte scoria/ash roughness on mid/upper slopes
          float midUpperFloor = mix(0.28, 0.44, smoothstep(35.0, 90.0, aboveWater)) * smoothstep(26.0, 35.0, aboveWater);
          float obsRoughFloor = max(mix(0.10, 0.34, 1.0 - lowApron), midUpperFloor);
          float obsRough = mix(obsRoughFloor, 0.68, clamp(scoriaPocket * 0.85 + (1.0 - glassPocket) * 0.55, 0.0, 1.0));
          float basaltRough = mix(0.48, 0.84, clamp(hexVertJoint * 0.55 + ashMask * 0.65, 0.0, 1.0));
          volcanicGlassRough = mix(obsRough, basaltRough, clamp(basCliffMask * 0.88 + ashMask * 0.58, 0.0, 1.0));
          volcanicGlassRough = mix(volcanicGlassRough, .15, vent.g);
          float vSpec = mix(mix(mix(0.88, 0.36, 1.0 - lowApron), 0.18, scoriaPocket * 0.82 + (1.0 - glassPocket) * 0.45), 0.30, clamp(basCliffMask * 0.82 + ashMask * 0.55, 0.0, 1.0));

          albedo = mix(albedo, vCol, uVolcanicFactor);
          roughness = mix(roughness, volcanicGlassRough, uVolcanicFactor);
          specStrength = mix(specStrength, vSpec, uVolcanicFactor);
        }

        // Broken gypsum washes reach over the windward edge of the pan.
        // Leave the route, its collision surface and the basin height intact.
        float dryEdge = vSaltPlaya * (1.0 - vSaltPlaya);
        float coverage = vSaltPlaya + dryEdge * ((fMed - 0.47) * 1.15 + (triRockBase - 0.5) * 0.72);
        float saltPlayaMask = clamp(coverage * (1.0 - smoothstep(0.03, 0.22, cliffSteep)), 0.0, 1.0);
        float saltFringe = smoothstep(0.04, 0.50, coverage) * (1.0 - saltPlayaMask)
          * (1.0 - smoothstep(0.05, 0.26, cliffSteep));
        if (saltFringe > 0.002) {
          float leached = smoothstep(0.25, 0.72, fFine * 0.45 + fMed * 0.4 + fMicro * 0.15);
          vec3 gypsum = mix(vec3(0.48, 0.276, 0.142), vec3(0.845, 0.795, 0.686), leached);
          albedo = mix(albedo, gypsum, saltFringe * 0.73);
        }

        vec2 glaze = vec2(0.0);
        float saltHeight = 0.0;
        if (saltPlayaMask > 0.002) {
          saltSurface(pXZ, groundDx, groundDy, groundFootprint, fBroad, fMed, fFine, fMicro,
            saltPlayaMask, albedo, roughness, specStrength, glaze, saltHeight);
        }
        // Salt ridges and gravel beaches both use the local height
        // gradient. Take these derivatives once and in uniform control flow.
        float surfaceRise = saltHeight + strandHeight;
        vec2 ridgeDelta = vec2(dFdx(surfaceRise), dFdy(surfaceRise));
        vec2 sedimentGrad = vec2(0.0);
        if ((saltPlayaMask > 0.002 || strandHeight > 0.0001) && groundFootprint < 4.0) {
          vec2 adjX = vec2(groundDy.y, -groundDy.x);
          float det = dot(groundDx, adjX);
          vec2 slope = ridgeDelta.x * adjX + ridgeDelta.y * vec2(-groundDx.y, groundDx.x);
          sedimentGrad = slope * sign(det) * inversesqrt(max(det * det + 13.0 * dot(slope, slope), 1e-16))
            * (1.0 - smoothstep(1.8, 4.0, groundFootprint)) * (1.0 - 0.62 * glaze.x);
        }

        // Fine procedural grain also covers unloaded textures. Avoid
        // stacking two unrelated high-frequency normals once scans arrive.
        float scanned = min(uStoneParams.z, uSoilParams.z);
        float pmGrain = scanned > 0.5 ? 0.0 : pmMicroDetail2(pXZ * 0.42, distToCam, 35.0, 210.0);
        float closeGrainMask = (1.0 - saltPlayaMask * 0.88) * (1.0 - alpSnowMask * 0.48);
        albedo *= 1.0 + pmGrain * (0.075 * (1.0 - saltPlayaMask * 0.85) * (1.0 - alpSnowMask * 0.55));
        float pmCloseFade = 1.0 - smoothstep(14.0, 45.0, distToCam);
        if (scanned < 0.5 && pmCloseFade > 0.005) {
          float pmTriMineral = pmTriplanarMicroNoise(vWorldPos, baseN, 1.35, 4.0) * 2.0 - 1.0;
          float pmDeciGrit = pmFbm2(pXZ * 3.6 + vec2(y * 1.45, -y * 1.15), 2) * 2.0 - 1.0;
          float pmCragFleck = pmRidged2(pXZ * 2.4 + vec2(y * 1.8, -y * 1.3), 2) * 2.0 - 1.0;
          float pmCloseDetail = (pmTriMineral * 0.46 + pmDeciGrit * 0.34 + pmCragFleck * 0.20) * pmCloseFade;
          albedo *= clamp(1.0 + pmCloseDetail * (0.18 * closeGrainMask), 0.72, 1.28);
          float closeRoughMask = (1.0 - saltPlayaMask * 0.85) * (1.0 - alpSnowMask * 0.40);
          roughness = clamp(roughness + pmCloseDetail * (0.16 * closeRoughMask), 0.05, 0.98);
          specStrength = clamp(specStrength - pmCloseDetail * (0.14 * closeRoughMask * (0.5 + 0.5 * uVolcanicFactor)), 0.03, 0.98);
        }
        float wetShore = 0.0;
        if (uWaterLevel > -500.0) {
          float tidemark = (fFine - 0.5) * 0.68 + (fMicro - 0.5) * 0.32;
          wetShore = pmWetnessFactor(y + tidemark, uWaterLevel, baseN.y, 2.1, 0.22);
          PmSurfaceState shoreState;
          shoreState.albedo = albedo;
          shoreState.roughness = roughness;
          shoreState.metalness = 0.0;
          shoreState.sheen = 0.0;
          float shorePorosity = mix(0.68, 0.35, clamp(alpSnowMask + uVolcanicFactor, 0.0, 1.0));
          shoreState = pmApplyShorelineWetness(shoreState, wetShore, shorePorosity);
          albedo = shoreState.albedo;
          roughness = shoreState.roughness;
          specStrength = max(specStrength, clamp(shoreState.sheen * 2.6 + wetShore * 0.24, 0.0, 0.68));
        }

        // ---- True Triplanar Rock Micro-Normal + Wind-Rippled Barchan Dune Micro-Normal ----
        float playaFlatScale = 1.0 - saltPlayaMask * 0.90;
        vec2 microGrad = vec2(0.0);
        float eps = 0.85;
        if (midLodW > 0.005 && playaFlatScale > 0.02 && (scanned < 0.5 || distToCam > 120.0)) {
          float hC = fFine * 0.62 + fMicro * 0.38;
          float fFineX = fbm2Fast((pXZ + vec2(eps, 0.0)) * 0.11);
          float fFineZ = fbm2Fast((pXZ + vec2(0.0, eps)) * 0.11);
          float fMicroX = 0.5;
          float fMicroZ = 0.5;
          if (grainWeight > 0.005) {
            fMicroX = mix(0.5, vnoise2((pXZ + vec2(eps, 0.0)) * 0.56), grainWeight);
            fMicroZ = mix(0.5, vnoise2((pXZ + vec2(0.0, eps)) * 0.56), grainWeight);
          }
          float hX = mix(0.5, fFineX, midLodW) * 0.62 + fMicroX * 0.38;
          float hZ = mix(0.5, fFineZ, midLodW) * 0.62 + fMicroZ * 0.38;
          microGrad = vec2(hX - hC, hZ - hC) / eps * mix(1.0, smoothstep(120.0, 330.0, distToCam), scanned);
        }

        // Triplanar vertical rock crag derivative for crisp sunlit cliff relief on vertical walls
        float cliffWeight = smoothstep(0.12, 0.36, cliffSteep);
        float cragUp = 0.0;
        float cragSideX = 0.0;
        float cragSideZ = 0.0;
        if (cliffWeight > 0.005 && midLodW > 0.005) {
          float rockCragMask = 1.0 - icebergWallMask;
          if (rockCragMask > 0.005) {
            float cragBase = triplanarCrag(vWorldPos, triW, 0.16);
            cragUp = (triplanarCrag(vWorldPos + vec3(0.0, eps, 0.0), triW, 0.16) - cragBase) * rockCragMask;
            cragSideX = (triplanarCrag(vWorldPos + vec3(eps, 0.0, 0.0), triW, 0.16) - cragBase) * rockCragMask;
            cragSideZ = (triplanarCrag(vWorldPos + vec3(0.0, 0.0, eps), triW, 0.16) - cragBase) * rockCragMask;
          }

          // Extra chiseled Dolomite / Alpine granite facet micro-normal on steep alpine crags
          if (evalClassicBiomes && wAlpine > 0.05 && microLodW > 0.01 && rockCragMask > 0.005 && (scanned < 0.5 || distToCam > 120.0)) {
            float alpMicroScale = wAlpine * cliffWeight * (1.0 - alpSnowMask * 0.65) * rockCragMask * 0.75 * microLodW;
            alpMicroScale *= mix(1.0, smoothstep(120.0, 330.0, distToCam), scanned);
            vec3 alpNP = vec3(vWorldPos.x, vWorldPos.y * 0.28, vWorldPos.z);
            float alpNC = triplanarCrag(alpNP, triW, 0.22);
            cragSideX += (triplanarCrag(alpNP + vec3(eps, 0.0, 0.0), triW, 0.22) - alpNC) * alpMicroScale;
            cragUp += (triplanarCrag(alpNP + vec3(0.0, eps * 0.28, 0.0), triW, 0.22) - alpNC) * alpMicroScale;
            cragSideZ += (triplanarCrag(alpNP + vec3(0.0, 0.0, eps), triW, 0.22) - alpNC) * alpMicroScale;
          }
          if (polarSnowShift > 0.01) {
            float polarRockReliefScale = mix(1.0, 0.06, polarSnowShift * (0.72 + 0.28 * alpSnowMask));
            cragUp *= polarRockReliefScale;
            cragSideX *= polarRockReliefScale;
            cragSideZ *= polarRockReliefScale;
          }

          // Close/mid-range (< 150m) Calypso karst & Sahara sandstone steep cliff wall 2-octave fracture micro-grain relief
          if (scanned < 0.5 && evalClassicBiomes && distToCam < 150.0 && ((wJungle > 0.05 && junCliffMask > 0.05) || (wDesert > 0.05 && desCliffMask > 0.05))) {
            float rockCloseFade = 1.0 - smoothstep(45.0, 150.0, distToCam);
            float calW = wJungle * junCliffMask * rockCloseFade;
            float sahW = wDesert * desCliffMask * rockCloseFade;
            float cragEps = 0.22;
            vec3 cragP = vec3(vWorldPos.x, vWorldPos.y * 0.62, vWorldPos.z);
            vec3 cragP2 = cragP + vec3(5.3, -2.7, 8.1);
            float cragC = triplanarCrag(cragP, triW, 0.58) * 0.60 + triplanarCrag(cragP2, triW, 1.24) * 0.40;
            float cragAmp = (1.65 + 0.55 * junWetWall) * calW + 1.48 * sahW;
            float cragX = triplanarCrag(cragP + vec3(cragEps, 0.0, 0.0), triW, 0.58) * 0.60 + triplanarCrag(cragP2 + vec3(cragEps, 0.0, 0.0), triW, 1.24) * 0.40;
            float cragY = triplanarCrag(cragP + vec3(0.0, cragEps * 0.62, 0.0), triW, 0.58) * 0.60 + triplanarCrag(cragP2 + vec3(0.0, cragEps * 0.62, 0.0), triW, 1.24) * 0.40;
            float cragZ = triplanarCrag(cragP + vec3(0.0, 0.0, cragEps), triW, 0.58) * 0.60 + triplanarCrag(cragP2 + vec3(0.0, 0.0, cragEps), triW, 1.24) * 0.40;
            cragSideX += (cragX - cragC) * cragAmp;
            cragUp += (cragY - cragC) * cragAmp * 0.76;
            cragSideZ += (cragZ - cragC) * cragAmp;
          }
        }

        // Vulcan-79 crisp vertical columnar basalt prism bevel normal & conchoidal obsidian fracture relief
        if (uVolcanicFactor > 0.05 && microLodW > 0.01) {
          cragSideX += columnBevel.x;
          cragUp += columnBevel.y;
          cragSideZ += columnBevel.z;
          if (obsidianGlossMask > 0.05) {
            vec2 obsBumpScale = vec2(0.055, 0.018);
            vec2 obsBumpP = mat2(0.866, -0.5, 0.5, 0.866) * (pXZ * obsBumpScale) + vec2(y * 0.025, -y * 0.018);
            vec2 obsBumpStepX = mat2(0.866, -0.5, 0.5, 0.866) * (vec2(0.65, 0.0) * obsBumpScale);
            vec2 obsBumpStepZ = mat2(0.866, -0.5, 0.5, 0.866) * (vec2(0.0, 0.65) * obsBumpScale);
            float obsBase = fbm2Fast(obsBumpP);
            float obsDx = fbm2Fast(obsBumpP + obsBumpStepX) - obsBase;
            float obsDz = fbm2Fast(obsBumpP + obsBumpStepZ) - obsBase;
            microGrad += vec2(obsDx, obsDz) * 0.65 * obsidianGlossMask * microLodW;
          }
        }

        // Borealis-9 crisp wind-carved snow sastrugi normal relief down to sea level + faceted glacial ice cleavage
        vec2 sastrugiGrad = vec2(0.0);
        if (evalClassicBiomes && tempSnowShift > 0.2 && alpSnowMask > 0.1 && midLodW > 0.01) {
          float sEps = 0.55;
          vec2 sasUVx = sasUV + vec2(dot(vec2(sEps, 0.0), SAS_AXIS), dot(vec2(sEps, 0.0), SAS_CROSS));
          vec2 sasUVz = sasUV + vec2(dot(vec2(0.0, sEps), SAS_AXIS), dot(vec2(0.0, sEps), SAS_CROSS));
          vec2 sasOffP = vec2(sasWarp * 1.8, fFine * 0.65);
          float sC = ridgedNoise2(sasUV * vec2(0.045, 0.19) + sasOffP) * 0.65;
          float sX = ridgedNoise2(sasUVx * vec2(0.045, 0.19) + sasOffP) * 0.65;
          float sZ = ridgedNoise2(sasUVz * vec2(0.045, 0.19) + sasOffP) * 0.65;
          if (microLodW > 0.01) {
            vec2 sasOffF = vec2(-sasWarp * 1.4, fMed * 0.9);
            float fW = 0.35 * microLodW;
            sC += ridgedNoise2(sasUV * vec2(0.11, 0.42) + sasOffF) * fW;
            sX += ridgedNoise2(sasUVx * vec2(0.11, 0.42) + sasOffF) * fW;
            sZ += ridgedNoise2(sasUVz * vec2(0.11, 0.42) + sasOffF) * fW;
          }
          sastrugiGrad = vec2(sX - sC, sZ - sC) / sEps * 0.92 * tempSnowShift * alpSnowMask * (1.0 - smoothstep(0.12, 0.30, cliffSteep)) * (1.0 - icebergMask) * midLodW;
        }
        if (icebergWallMask > 0.08 && midLodW > 0.01) {
          float iEps = 0.42;
          vec3 iStep = vec3(iEps * 0.54, iEps * 1.06, iEps * 0.54);
          float iBase = triplanarIceFacet(icePos, triW, 0.14) * 0.55 + triplanarFbm(icePos, triW, 0.16) * 0.45;
          float iceDistDamp = 1.0 - smoothstep(160.0, 480.0, distToCam);
          float iceGrazingDamp = 0.35 + 0.65 * smoothstep(0.18, 0.65, abs(dot(baseN, V)));
          float iceAmp = 0.56 * icebergWallMask * (0.22 + 0.78 * iceDistDamp) * iceGrazingDamp;
          float iX = triplanarIceFacet(icePos + vec3(iStep.x, 0.0, 0.0), triW, 0.14) * 0.55 + triplanarFbm(icePos + vec3(iStep.x, 0.0, 0.0), triW, 0.16) * 0.45;
          float iY = triplanarIceFacet(icePos + vec3(0.0, iStep.y, 0.0), triW, 0.14) * 0.55 + triplanarFbm(icePos + vec3(0.0, iStep.y, 0.0), triW, 0.16) * 0.45;
          float iZ = triplanarIceFacet(icePos + vec3(0.0, 0.0, iStep.z), triW, 0.14) * 0.55 + triplanarFbm(icePos + vec3(0.0, 0.0, iStep.z), triW, 0.16) * 0.45;
          cragSideX += (iX - iBase) * iceAmp;
          cragUp += (iY - iBase) * iceAmp * 0.8;
          cragSideZ += (iZ - iBase) * iceAmp;
        }

        // Crisp anisotropic barchan dune wind-ripple normal perturbation (suppressed cleanly across mirror Salt Playa!)
        vec2 sandRippleGrad = vec2(0.0);
        if (evalClassicBiomes && wDesert > 0.005 && microLodW > 0.005 && rippleAA > 0.005) {
          float rippleDeriv = cos(ripplePhase) * 0.68 * rippleAA + cos(ripplePhase * 2.15 + fFine * 2.8) * 0.30 * rippleAA2;
          float rippleDepth = mix(0.022, 0.146, smoothstep(0.32, 0.71, fFine * 0.61 + fMed * 0.39));
          sandRippleGrad = WIND_DIR * rippleDeriv * wDesert * (1.0 - desCliffMask) * (1.0 - saltPlayaMask) * rippleDepth * microLodW;
        }

        float xzCliffDamp = mix(1.0, mix(0.45, 0.06, polarSnowShift), cliffWeight) * (1.0 - icebergWallMask * 0.96);
        float bumpAmp = mix(0.48, 0.96, cliffWeight) * xzCliffDamp * detailFade * playaFlatScale * (1.0 - obsidianGlossMask * 0.55);
        float triBumpAmp = mix(1.02, 0.63, uVolcanicFactor) * cliffWeight * detailFade;
        vec3 N = normalize(baseN + vec3(
          -(microGrad.x * bumpAmp + cragSideX * triBumpAmp + sandRippleGrad.x + sedimentGrad.x + sastrugiGrad.x),
          -cragUp * triBumpAmp * 0.85,
          -(microGrad.y * bumpAmp + cragSideZ * triBumpAmp + sandRippleGrad.y + sedimentGrad.y + sastrugiGrad.y)
        ));
        // Aerial views still resolve broad layers long after the grains
        // disappear. Retain only the large diffuse footprint at that range.
        float grainFade = 1.0 - smoothstep(160.0, 620.0, distToCam);
        float layerFade = max(grainFade, 0.55 * (1.0 - smoothstep(340.0, 1650.0, distToCam)));
        float fineFraction = grainFade / max(layerFade, 0.0001);
        float scanFade = layerFade
          * (1.0 - saltPlayaMask * (0.55 + 0.34 * glaze.x)) * (1.0 - obsidianGlossMask * 0.72)
          * (1.0 - icebergMask * 0.76) * (1.0 - alpSnowMask * (0.83 - 0.73 * polarSnowShift));
        float rockMix = smoothstep(0.13, 0.45, steepness + (triRockBase - 0.5) * 0.10);
        float axisMix = smoothstep(0.12, 0.88, n2.x / max(n2.x + n2.z, 0.001));
        // Deform the grain along the bedding, using the same smooth fields
        // as the large strata. The smaller breaks interrupt repeated cracks
        // across an otherwise flat stretch of slate.
        vec2 weathering = vec2(fMed - 0.5, fBroad - 0.5)
          + vec2(fFine - 0.5, triRockBase - 0.5) * vec2(0.17, 0.56);
        // Drier hummocks on the open valley floor, with green channels
        // following the same small-scale relief as the soil and outcrops.
        if (uGrassland > 0.5 && aboveWater > 2.0 && aboveWater < 110.0 && steepness < 0.28) {
          float exposed = smoothstep(0.34, 0.67, fFine * 0.34 + fMicro * 0.32 + fMed * 0.34);
          float turf = smoothstep(2.0, 12.0, aboveWater) * (1.0 - smoothstep(58.0, 110.0, aboveWater))
            * (1.0 - smoothstep(0.09, 0.28, steepness)) * (1.0 - saltPlayaMask);
          vec3 grass = mix(vec3(0.029, 0.091, 0.048), vec3(0.19, 0.235, 0.079), exposed);
          float straw = smoothstep(0.48, 0.82, 0.48 * fMicro + 0.52 * fFine);
          grass = mix(grass, vec3(0.28, 0.19, 0.073), straw * 0.65);
          albedo = mix(albedo, grass, turf * 0.58);
        }
        applyTerrainScans(vWorldPos, scanFade, fineFraction, rockMix, axisMix, uVolcanicFactor,
          weathering, albedo, N, roughness);

        applyTrailWear(vWorldPos, baseN, distToCam, fFine, albedo, N, roughness);
        // ---- True Physical Daylight PBR Lighting + Precomputed Sun-Horizon, Dual-Cascade CSM & Live Cloud Shadows ----
        float rawNdl = dot(N, uSunDir);
        float ndl = max(rawNdl, 0.0);
        float macroShadow = smoothstep(-0.14, 0.22, dot(baseN, uSunDir));
        float cloudShadow = evalSyncedCloudCellsShadow(pXZ, y, uSunDir, uTime, uCloudDensity, uCloudBaseY, uCloudCells);
        float realTimeSunShadow = evalDualCascadeSunShadow(
          uSunShadowMap,
          uSunShadowMatrix,
          uHasSunShadow,
          uNearSunShadowMap,
          uNearSunShadowMatrix,
          uHasNearSunShadow,
          uNearShadowRadius,
          uNearShadowCenter,
          vWorldPos,
          baseN,
          uSunDir,
          distToCam,
          uShadowTapCount
        );
        // Also attenuate real-time shadow-map contrast cleanly on grazing triangle faces so sheer cliffs never show acne teeth
        vec3 geomN = faceN * (dot(faceN, baseN) >= 0.0 ? 1.0 : -1.0);
        float geomNdlFade = smoothstep(0.08, 0.28, dot(geomN, uSunDir));
        realTimeSunShadow = mix(1.0, realTimeSunShadow, geomNdlFade);
        float totalSunVis = vSunVis * mix(0.20, 1.0, realTimeSunShadow) * cloudShadow * mix(0.24, 1.0, macroShadow);
        float soleVis;
        float contactAO = aoEvalContactOccluders(vWorldPos, baseN, soleVis);
        // The closest centimetres under a sole can fall inside the sun
        // map's depth bias. Avoid darkening an existing cast shadow twice.
        totalSunVis *= 1.0 - (1.0 - soleVis) * realTimeSunShadow * mix(0.52, 0.32, uHasNearSunShadow);
        float combinedAO = aoCombineCreviceAndContact(valleyAO, contactAO, 1.0);
        if (uShelterArea.z > 0.0 && distToCam < 460.0) {
          vec2 cover = (vWorldPos.xz - uShelterArea.xy) * uShelterArea.zw;
          float edge = max(abs(cover.x), abs(cover.y));
          if (edge < 0.5) {
            float root = textureLod(uShelterMap, cover + 0.5, 0.0).r;
            root *= (1.0 - smoothstep(0.41, 0.5, edge)) * (1.0 - smoothstep(185.0, 460.0, distToCam));
            // The beach plants trap dark soil between their roots.
            albedo *= 1.0 - vec3(0.86, 0.74, 0.94) * (rootBed * root);
            combinedAO *= 1.0 - root * mix(0.68, 0.38, uHasSunShadow);
            totalSunVis *= 1.0 - root * (1.0 - uHasSunShadow) * 0.42;
          }
        }

        vec3 sunKey = uSunColor * (ndl * 1.32 * totalSunVis);
        vec3 skyTopFill = mix(uSkyHorizon, uSkyZenith, 0.54) * vec3(0.83, 0.95, 1.08);
        // Cool sky-filled shadow bounce creates dramatic photographic sunlit vs shadowed relief;
        // realTimeSunShadow softly attenuates hemiFill so pilot/platform still ground shaded caldera terrain.
        float realTimeHemiShadow = mix(0.82, 1.0, realTimeSunShadow);
        vec3 hemiFill = mix(uGroundBounce * 0.52, skyTopFill * 0.72, N.y * 0.5 + 0.5) * (0.38 + 0.62 * combinedAO) * realTimeHemiShadow;
        // Skylight between the ridges is cooler than the direct sun.
        float valleyLight = temperateAlpine * (1.0 - totalSunVis * ndl) * (0.35 + 0.65 * combinedAO);
        hemiFill += vec3(0.027, 0.059, 0.086) * valleyLight * (1.0 - alpSnowMask);
        // The cool skylight above the caldera brings out the charcoal crust
        // in the deep red shadow and keeps unlit ridges distinct from lava.
        hemiFill += vec3(0.17, 0.21, 0.255) * uVolcanicFactor
          * (0.65 + 0.35 * max(N.y, 0.0)) * (0.48 + 0.52 * combinedAO);
        // Pale reflected light from the adjacent ice and the sky opens up
        // the blue shadows in the slate without turning the sunlit snow gray.
        hemiFill += vec3(0.102, 0.114, 0.108) * uTwilightSlateFactor
          * (1.0 - alpSnowMask) * (0.48 + 0.52 * combinedAO) * realTimeHemiShadow;
        // Diffuse return from the opposite ice wall or a sunlit river.
        float bankLight = (1.0 - ndl * totalSunVis) * (0.35 + 0.65 * combinedAO);
        hemiFill += vec3(0.086, 0.135, 0.148) * polarSnowShift * wAlpine * (1.0 - 0.82 * alpSnowMask) * bankLight;
        hemiFill += vec3(0.053, 0.077, 0.062) * wJungle * bankLight;

        // Physically balanced Blinn-Phong + Fresnel specular (obsidian glass, icebergs, snow sparkle, wet shore, sand glint)
        vec3 H = normalize(uSunDir + V);
        float ndhPos = max(dot(N, H), 0.0);
        float specExp = mix(14.0, 136.0, clamp(1.0 - roughness, 0.0, 1.0));
        float specBase = pow(ndhPos, specExp) * specStrength * totalSunVis;

        // Crisp micro-crystalline snow/frost sparkle glint catching direct sunlight toward the sun half-vector
        float snowSparkle = 0.0;
        if (evalClassicBiomes && wAlpine * alpSnowMask > 0.15 && groundFootprint < 0.09) {
          float crystalMask = crystalPoints(pXZ * 8.6, groundFootprint * 8.6);
          float sunAlign = pow(max(ndhPos, 0.0001), 16.0) * (0.55 + 0.45 * smoothstep(-0.2, 0.85, dot(viewDir, uSunDir)));
          snowSparkle = crystalMask * sunAlign * wAlpine * alpSnowMask * microLodW * totalSunVis * mix(0.88, 1.15, tempSnowShift);
        }

        float ndv = clamp(max(dot(N, V), 0.0), 0.0, 1.0);
        float oneMinusNdv = max(1.0 - ndv, 0.0001);
        float o2 = oneMinusNdv * oneMinusNdv;
        float fresnel = o2 * o2;
        float fresnelIce = pow(oneMinusNdv, 2.8);
        vec3 lit = albedo * (hemiFill + sunKey * (0.54 + 0.46 * combinedAO));
        lit += uSunColor * (specBase * mix(0.66, 0.24, roughness) + snowSparkle * 0.57);
        lit += mix(uSkyZenith, uHazeColor, 0.36) * fresnel * (0.015 + wetShore * 0.17) * (0.5 + 0.5 * combinedAO);

        // Project dual-layer animated Voronoi caustics onto submerged seabed terrain (0 < depth < 14m)
        if (isWaterActive > 0.5 && waterDepth > 0.0 && waterDepth < 14.0 && distToCam < 420.0) {
          vec3 bedCaust = evalVoronoiCaustics(pXZ, vec2(0.72, 0.69), uTime, waterDepth, distToCam);
          vec3 bedCaustWeb = bedCaust * (0.85 + 0.52 * clamp(bedCaust, 0.0, 1.4));
          float auroraBedW = clamp(uAuroraIntensity, 0.0, 1.0);
          vec3 bedCaustTint = mix(vec3(0.46, 0.99, 0.94), vec3(0.28, 0.86, 1.00), auroraBedW * 0.72);
          bedCaustTint = mix(bedCaustTint, vec3(1.28, 0.48, 0.12), uVolcanicFactor);
          float bedUpMask = smoothstep(0.15, 0.75, baseN.y);
          float bedAmp = mix(mix(0.30, 0.17, auroraBedW), 0.34, uVolcanicFactor);
          lit += bedCaustTint * bedCaustWeb * (bedAmp * bedUpMask * totalSunVis * combinedAO);
        }

        // Vulcan-79 glossy volcanic obsidian glass sky reflection catching fiery crimson-amber sky dome
        if (obsidianGlossMask > 0.02) {
          vec3 Robs = reflect(-V, N);
          Robs.y = max(Robs.y, 0.015);
          vec3 obsSkyRefl = evalRayleighMieSky(
            Robs,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          obsSkyRefl *= mix(0.14, 1.0, realTimeSunShadow) * mix(0.45, 1.0, contactAO) * mix(0.72, 1.0, cloudShadow);
          float glossWeight = clamp(1.0 - volcanicGlassRough * 1.45, 0.0, 1.0);
          float obsFresnel = 0.06 + 0.72 * pow(oneMinusNdv, 3.4);
          // Subtle iridescent crimson-violet obsidian sheen
          vec3 sheenTint = mix(vec3(1.02, 0.78, 0.72), vec3(0.82, 0.76, 1.08), fresnel);
          // Cap sky reflection blend strictly so far mid/upper hills never mirror blazing orange sky spots
          float obsReflWeight = min(obsidianGlossMask * glossWeight * obsFresnel * 0.52, 0.34);
          lit = mix(lit, obsSkyRefl * sheenTint * 0.86, obsReflWeight);
        }

        // Borealis-9 translucent aquamarine glacial crevice scatter & specular cyan bevel rim via shared SSS
        if (icebergMask > 0.02) {
          float iceThick = mix(2.2, 0.35, clamp(icebergCrevice * 0.85 + icebergBevelRim * 0.65, 0.0, 1.0));
          vec3 aquaSSS = evalGlacierIceSSS(N, V, uSunDir, uSunColor, iceThick, icebergCrevice, totalSunVis, uAuroraIntensity);
          float bevelSpec = pow(max(ndhPos, 0.0001), 58.0) * icebergBevelRim * (0.35 + 0.65 * totalSunVis);
          vec3 cyanRim = vec3(0.32, 0.94, 1.00) * (fresnelIce * icebergBevelRim * 0.34 + bevelSpec * 0.56);
          float clearIce = 0.47 + 0.29 * icebergCrevice + 0.24 * triRockBase;
          lit += (aquaSSS * clearIce * (0.58 + 0.42 * icebergWallMask) + cyanRim) * icebergMask;
        }

        // Brine reflects the sky between dry crusts. Keep the sun shadow visible on both.
        if (saltPlayaMask > 0.005) {
          float shimmerA = sin(pXZ.x * 0.11 + uTime * 2.6 + fMed * 4.2) * cos(pXZ.y * 0.13 - uTime * 2.1);
          float shimmerB = sin(pXZ.x * 0.27 - pXZ.y * 0.21 + uTime * 3.8);
          vec3 mirageN = normalize(N + vec3(shimmerA, 0.0, shimmerB) * (0.004 + 0.011 * glaze.x));
          vec3 Rplaya = reflect(-V, mirageN);
          Rplaya.y = max(Rplaya.y, 0.015);
          vec3 playaSkyRefl = evalRayleighMieSky(
            Rplaya,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          playaSkyRefl *= mix(0.48, 1.0, totalSunVis) * mix(0.38, 1.0, contactAO);
          float ndvPlaya = clamp(dot(mirageN, V), 0.0, 1.0);
          float schlickPlaya = 0.08 + 0.84 * pow(max(1.0 - ndvPlaya, 0.0001), 3.6);
          float mirrorWeight = saltPlayaMask * schlickPlaya * (0.067 + 0.82 * glaze.x);
          lit = mix(lit, playaSkyRefl * 0.92, mirrorWeight);

          float mirageH = max(dot(mirageN, H), 0.0);
          float sunMirrorGlint = pow(mirageH, 165.0) * (0.17 + glaze.x) * (1.0 - 0.74 * glaze.y);
          float crystalGlint = 0.0;
          if (groundFootprint < 0.10) {
            float crystalMask = crystalPoints(pXZ * 7.3, groundFootprint * 7.3);
            crystalGlint = crystalMask * pow(max(mirageH, 0.0001), 18.0) * 0.78 * microLodW;
          }
          lit += uSunColor * (sunMirrorGlint + crystalGlint) * saltPlayaMask * totalSunVis;
        }

        // ---- Whisper-Subtle Natural Ground-Effect Dust/Spray Disturbance Ring (AGL < 22m) ----
        // Ground proximity alone must not raise an aircraft dust ring
        // around a runner or a board crossing the shoreline.
        float geVis = (1.0 - smoothstep(2.5, 22.0, uPlayerAgl)) * uGroundEffect;
        if (geVis > 0.01 && waterDepth < 0.2) {
          float dXZ = length(pXZ - uPlayerPos.xz);
          float ringR = 11.0 + (1.0 - smoothstep(2.0, 22.0, uPlayerAgl)) * 10.0;
          float ringDelta = (dXZ - ringR) / 5.5;
          float ringBand = exp(-ringDelta * ringDelta);
          float swirl = 0.65 + 0.35 * sin(atan(pXZ.y - uPlayerPos.z, pXZ.x - uPlayerPos.x) * 6.0 - uTime * 7.5 + dXZ * 0.45);
          vec3 washTint = mix(uHazeColor, albedo * 1.35 + vec3(0.18), 0.55);
          lit = mix(lit, washTint, clamp(geVis * ringBand * swirl * 0.26, 0.0, 0.28));
        }

        // ---- Height-Stratified Analytical Volumetric Aerial Fog & Dual-Lobe Mie Scatter (Onset > 420m) ----
        // Keeps 2-4 km outer POIs, ridges, volcanoes & fjord massifs reading as sculptural silhouettes!
        float aerialDensity = uHazeDensity * (0.68 + 0.32 * (1.0 - uDustFactor * 0.55));
        float aerialOptical = evalAerialOpticalDepth(
          cameraPosition.y,
          y,
          distToCam,
          420.0,
          aerialDensity,
          uValleyBaseY,
          115.0
        );
        float aerialFactor = clamp(1.0 - exp(-aerialOptical), 0.0, 0.78);

        // Dual-mode horizon melt: classic inner-only grid vs expanded 12.8km outerTerrain rim
        vec2 relXZ = pXZ - uMeshCenterXZ;
        float innerEdgeDist = max(max(abs(relXZ.x), abs(relXZ.y)), length(relXZ) * 0.82);
        float innerEdgeMelt = smoothstep(1660.0, 2060.0, innerEdgeDist);
        vec2 worldRelXZ = pXZ - uWorldCenterXZ;
        float outerEdgeDist = max(abs(worldRelXZ.x), abs(worldRelXZ.y));
        float outerEdgeMelt = max(
          smoothstep(uOuterExtent - 1550.0, uOuterExtent - 150.0, outerEdgeDist),
          smoothstep(3750.0, 5050.0, distToCam)
        );
        float edgeMelt = mix(innerEdgeMelt, outerEdgeMelt, step(0.5, uHasOuterTerrain));
        float totalHaze = clamp(max(aerialFactor, edgeMelt), 0.0, 1.0);

        vec3 skyAerial = evalRayleighMieSky(
          vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        // Subtle emerald-blue aurora reflection kissing Borealis-9 snow & glacial ice shelves (muted on Orion-79)
        if (uAuroraIntensity > 0.01) {
          float aurWave = 0.5 + 0.5 * sin(pXZ.x * 0.008 + uTime * 0.25 + sin(pXZ.y * 0.006 - uTime * 0.18));
          vec3 aurTint = mix(vec3(0.16, 0.86, 0.68), vec3(0.32, 0.48, 0.82), aurWave);
          float iceSnowCatch = clamp(alpSnowMask * 0.52 + icebergMask * 0.72, 0.0, 1.0) * smoothstep(-0.15, 0.6, N.y);
          lit += aurTint * iceSnowCatch * uAuroraIntensity * 0.16 * (1.0 - uTwilightSlateFactor * 0.85);
        }

        // Pre-fog clamp protects desert highlights & avoids excessive suppression of shallow seabed caustics
        vec3 clampedLit = min(lit, vec3(mix(0.98, 0.88, clamp(uDustFactor, 0.0, 1.0))));
        vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
        vec3 foggedLit = evalAerialVolumetricFog(
          clampedLit,
          cameraPosition,
          vWorldPos,
          uSunDir,
          uSunColor,
          midAerialTint,
          skyAerial,
          aerialDensity,
          uValleyBaseY,
          115.0,
          420.0,
          cloudShadow,
          uDustFactor,
          0.78
        );
        // Gently veil flat low alpine valley floor at the distant horizon gap (eliminates flat olive-green strip in 01_landing)
        float lowAlpineGapMist = wAlpine * (1.0 - clamp(uAuroraIntensity, 0.0, 1.0)) * (1.0 - uTwilightSlateFactor) *
          smoothstep(1450.0, 2650.0, distToCam) * (1.0 - smoothstep(26.0, 88.0, y)) * 0.62;
        foggedLit = mix(foggedLit, skyAerial, clamp(lowAlpineGapMist, 0.0, 0.68));
        foggedLit = min(foggedLit, vec3(1.02));
        vec3 finalCol = mix(foggedLit, skyAerial, edgeMelt) + volcanicMagmaGlow * (1.0 - totalHaze * 0.70);
        gl_FragColor = vec4(finalCol, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const unregisterPlanarClip = registerPlanarClipTarget(planarClipUniforms);
  disposables.push(geo, mat, { dispose: unregisterPlanarClip });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  // Terrain already carries precomputed horizon vSunVis + macroShadow; skipping shadow-map rasterization saves 131k tris/pass.
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  const followShore = coastalPatch(terrain, mesh, disposables);
  const reflGeo = buildDecimatedTerrainReflectionGeometry(geo, 4);
  if (reflGeo !== geo) {
    disposables.push(reflGeo);
  }
  const reflectionMesh = new THREE.Mesh(reflGeo, mat);
  reflectionMesh.name = 'Terrain reflection mesh';
  reflectionMesh.frustumCulled = false;
  reflectionMesh.castShadow = false;
  reflectionMesh.receiveShadow = false;
  reflectionMesh.layers.set(REFLECTION_LAYER);
  mesh.add(reflectionMesh);
  return {
    mesh,
    reflectionMesh,
    uniforms,
    saltStation: salt.field,
    update(simTime, playerPos, playerAgl, groundEffect): void {
      followShore?.(playerPos);
      uniforms.uTime.value = simTime;
      (uniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);
      uniforms.uPlayerAgl.value = playerAgl;
      uniforms.uGroundEffect.value = clamp(groundEffect, 0, 1);
    },
    setSunShadow(shadowMap, shadowMatrix, enabled): void {
      uniforms.uSunShadowMap.value = shadowMap ?? getSafeDummyShadowMap();
      (uniforms.uSunShadowMatrix.value as THREE.Matrix4).copy(shadowMatrix);
      uniforms.uHasSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
    },
    setNearSunShadow(shadowMap, shadowMatrix, enabled, nearCenter, nearRadius): void {
      uniforms.uNearSunShadowMap.value = shadowMap ?? getSafeDummyShadowMap();
      (uniforms.uNearSunShadowMatrix.value as THREE.Matrix4).copy(shadowMatrix);
      uniforms.uHasNearSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
      if (nearCenter) {
        (uniforms.uNearShadowCenter.value as THREE.Vector3).set(
          nearCenter.x,
          nearCenter.y,
          nearCenter.z
        );
      }
      if (typeof nearRadius === 'number' && Number.isFinite(nearRadius) && nearRadius > 0) {
        uniforms.uNearShadowRadius.value = nearRadius;
      }
    },
    setShadowTapCount(count): void {
      uniforms.uShadowTapCount.value = Number.isFinite(count) ? clamp(Math.round(count), 1, 9) : 9;
    },
    setContactOccluders(occluders): void {
      updateContactOccluders(contactAOUniforms, occluders);
    },
    setPlanarClipPass(enabled, clipY): void {
      applyPlanarClipPass(planarClipUniforms, enabled, clipY);
    },
    setCausticsChromatic(enabled): void {
      uniforms.uCausticsChromatic.value = enabled ? 1.0 : 0.0;
    },
  };
}

// ============================================================================
// 3. Hyper-Realistic Animated Water: Gerstner Ocean Swells & Winding Rivers
// ============================================================================

export function buildWaterGrid(
  terrain: TerrainField,
  climate: ClimateConfig
): THREE.BufferGeometry | null {
  return finishSampling(waterSteps(terrain, climate));
}

export function* waterSteps(
  terrain: TerrainField,
  climate: ClimateConfig,
  groundSamples?: Float64Array
) {
  const waterY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  if ((!climate.hasOcean && !climate.hasRiver) || waterY <= -900 || terrain.config.maxRelief <= 0.001) {
    return null;
  }

  const segs = waterSegments(terrain);
  const cols = segs + 1;
  const vertCount = cols * cols;
  const halfSpan = TERRAIN_SPAN * 0.5;

  const positions = new Float32Array(vertCount * 3);
  const scales = new Float32Array(vertCount);
  const signedDepths = new Float32Array(vertCount);
  const shoreDists = new Float32Array(vertCount);
  const riverMasks = new Float32Array(vertCount);
  const flowDirs = new Float32Array(vertCount * 2);

  const axisX = new Float32Array(cols);
  const axisZ = new Float32Array(cols);
  for (let g = 0; g < cols; g++) {
    const u = (g / segs) * 2 - 1;
    const clustered = radialClusterCoord(u) * halfSpan;
    axisX[g] = TERRAIN_CENTER_X + clustered;
    axisZ[g] = TERRAIN_CENTER_Z + clustered;
  }

  for (let gz = 0; gz < cols; gz++) {
    yield;
    const wz = axisZ[gz];
    const rowOffset = gz * cols;
    // River flows along +Z (from northern mountains toward southern valley/ocean)
    const rxPrev = terrain.riverCenterX(wz - 12);
    const rxNext = terrain.riverCenterX(wz + 12);
    const dRx = rxNext - rxPrev;
    const dRz = 24;
    const rLen = Math.hypot(dRx, dRz) || 1;
    const fDirX = dRx / rLen;
    const fDirZ = dRz / rLen;

    for (let gx = 0; gx < cols; gx++) {
      const wx = axisX[gx];
      const idx = rowOffset + gx;
      const groundH = groundSamples ? groundSamples[2 * idx] : terrain.heightAt(wx, wz);
      const depth = waterY - groundH;
      const rm = groundSamples ? groundSamples[2 * idx + 1] : terrain.riverMaskAt(wx, wz);

      const i3 = idx * 3;
      positions[i3] = wx;
      positions[i3 + 1] = waterY;
      positions[i3 + 2] = wz;

      scales[idx] = swellScale(terrain, wx, wz, depth, rm);
      signedDepths[idx] = depth;
      shoreDists[idx] = depth <= 0.35 ? 0 : 140;
      riverMasks[idx] = rm;

      const i2 = idx * 2;
      flowDirs[i2] = rm > 0.08 ? fDirX : 0.72;
      flowDirs[i2 + 1] = rm > 0.08 ? fDirZ : 0.69;
    }
  }

  // Exact physical-meter 2-pass 2D Chamfer Distance Transform to nearest dry rock / sea-cliff shoreline!
  // Guarantees crisp white breaking surf collars & glowing turquoise coral shoals even around 90° sheer sea-stacks!
  for (let gz = 0; gz < cols; gz++) {
    yield;
    const rowOffset = gz * cols;
    const dzPrev = gz > 0 ? Math.abs(axisZ[gz] - axisZ[gz - 1]) : 999;
    for (let gx = 0; gx < cols; gx++) {
      const idx = rowOffset + gx;
      let d = shoreDists[idx];
      if (d === 0) continue;
      const dxPrev = gx > 0 ? Math.abs(axisX[gx] - axisX[gx - 1]) : 999;
      if (gx > 0) d = Math.min(d, shoreDists[idx - 1] + dxPrev);
      if (gz > 0) {
        const up = idx - cols;
        d = Math.min(d, shoreDists[up] + dzPrev);
        if (gx > 0) d = Math.min(d, shoreDists[up - 1] + Math.hypot(dxPrev, dzPrev));
        if (gx + 1 < cols) {
          const dxNext = Math.abs(axisX[gx + 1] - axisX[gx]);
          d = Math.min(d, shoreDists[up + 1] + Math.hypot(dxNext, dzPrev));
        }
      }
      shoreDists[idx] = d;
    }
  }
  for (let gz = cols - 1; gz >= 0; gz--) {
    const rowOffset = gz * cols;
    const dzNext = gz + 1 < cols ? Math.abs(axisZ[gz + 1] - axisZ[gz]) : 999;
    for (let gx = cols - 1; gx >= 0; gx--) {
      const idx = rowOffset + gx;
      let d = shoreDists[idx];
      if (d === 0) continue;
      const dxNext = gx + 1 < cols ? Math.abs(axisX[gx + 1] - axisX[gx]) : 999;
      if (gx + 1 < cols) d = Math.min(d, shoreDists[idx + 1] + dxNext);
      if (gz + 1 < cols) {
        const dn = idx + cols;
        d = Math.min(d, shoreDists[dn] + dzNext);
        if (gx + 1 < cols) d = Math.min(d, shoreDists[dn + 1] + Math.hypot(dxNext, dzNext));
        if (gx > 0) {
          const dxPrev = Math.abs(axisX[gx] - axisX[gx - 1]);
          d = Math.min(d, shoreDists[dn - 1] + Math.hypot(dxPrev, dzNext));
        }
      }
      shoreDists[idx] = Math.min(140, d);
    }
  }

  const indices = new Uint32Array(segs * segs * 6);
  let ptr = 0;
  for (let gz = 0; gz < segs; gz++) {
    const rowA = gz * cols;
    const rowB = (gz + 1) * cols;
    for (let gx = 0; gx < segs; gx++) {
      const a = rowA + gx;
      const b = a + 1;
      const c = rowB + gx;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSwell', new THREE.BufferAttribute(scales, 1));
  geo.setAttribute('aSignedDepth', new THREE.BufferAttribute(signedDepths, 1));
  geo.setAttribute('aShoreDist', new THREE.BufferAttribute(shoreDists, 1));
  geo.setAttribute('aRiverMask', new THREE.BufferAttribute(riverMasks, 1));
  geo.setAttribute('aFlowDir', new THREE.BufferAttribute(flowDirs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * A coarse elevation map for sheltered reflections when planar rendering is
 * unavailable. Reuse the water grid's signed depths, including the dry cells.
 * Reproject once so a reflection ray can sample in metres. The square-root
 * encoding preserves near-bank detail in one byte per texel (64 KiB).
 */
function makeBankHeightMap(geo: THREE.BufferGeometry): THREE.DataTexture {
  const depths = geo.getAttribute('aSignedDepth');
  const stride = Math.round(Math.sqrt(depths.count));
  const size = 256;
  const pixels = new Uint8Array(size * size);
  const axis = new Float32Array(size);
  for (let i = 0; i < size; ++i) {
    const s = (i + 0.5) / size * 2 - 1;
    axis[i] = (inverseRadialCluster(s) + 1) * 0.5 * (stride - 1);
  }
  for (let y = 0; y < size; ++y) {
    const row = Math.floor(axis[y]);
    const fy = axis[y] - row;
    for (let x = 0; x < size; ++x) {
      const col = Math.floor(axis[x]);
      const fx = axis[x] - col;
      const i = row * stride + col;
      const a = depths.getX(i) * (1 - fx) + depths.getX(i + 1) * fx;
      const b = depths.getX(i + stride) * (1 - fx) + depths.getX(i + stride + 1) * fx;
      const height = Math.max(0, -(a * (1 - fy) + b * fy));
      pixels[y * size + x] = Math.min(255, Math.round(Math.sqrt(height) * (255 / 32)));
    }
  }
  const map = new THREE.DataTexture(pixels, size, size, THREE.RedFormat);
  map.name = 'bank_height';
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function buildHyperRealWater(
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>,
  geo = buildWaterGrid(terrain, climate),
  land?: THREE.Mesh
): WaterVisualHandle | null {
  if (!geo) return null;
  const waterY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  const hazeDensity = resolveHazeDensity(climate);
  const useOceanSwell =
    terrain.config.biome === 'saturnia_spires' || terrain.config.biome === 'orrery_lab';
  const gravity = oceanGravity(terrain);
  const contactAOUniforms = createContactAOUniforms();
  const bankMap = makeBankHeightMap(geo);
  disposables.push(bankMap);

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uWaterLevel: { value: waterY },
    uHasOcean: { value: climate.hasOcean ? 1.0 : 0.0 },
    uWaterDeep: { value: new THREE.Color(climate.waterDeepHex) },
    uWaterShallow: { value: new THREE.Color(climate.waterShallowHex) },
    uSunDir: { value: new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize() },
    uSunColor: { value: new THREE.Color(climate.sunColorHex) },
    uSkyZenith: { value: new THREE.Color(climate.skyZenithHex) },
    uSkyHorizon: { value: new THREE.Color(climate.skyHorizonHex) },
    uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
    uHazeDensity: { value: hazeDensity },
    uGroundBounce: { value: new THREE.Color(climate.groundBounceHex) },
    uDustFactor: { value: climate.dustIntensity },
    uHumidity: { value: climate.baseHumidity },
    uCloudDensity: { value: climate.cloudDensity },
    uCloudBaseY: { value: climate.cloudBaseY },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uPlayerHeadingXZ: { value: new THREE.Vector2(0, -1) },
    uPlayerSpeed: { value: 60 },
    uPlayerAgl: { value: 200 },
    uPlayerOverWater: { value: 0.0 },
    uBoardWake: { value: 0.0 },
    uMeshCenterXZ: { value: new THREE.Vector2(TERRAIN_CENTER_X, TERRAIN_CENTER_Z) },
    uHasOuterTerrain: { value: 0.0 },
    uWorldCenterXZ: { value: new THREE.Vector2(TERRAIN_CENTER_X, TERRAIN_CENTER_Z) },
    uOuterExtent: { value: 8850.0 },
    uSunShadowMap: { value: getSafeDummyShadowMap() },
    uSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasSunShadow: { value: 0.0 },
    uNearSunShadowMap: { value: getSafeDummyShadowMap() },
    uNearSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasNearSunShadow: { value: 0.0 },
    uNearShadowRadius: { value: 18.0 },
    uNearShadowCenter: { value: new THREE.Vector3() },
    uShadowTapCount: { value: 9.0 },
    uCausticsTex: { value: getSharedCausticsTexture() },
    uCausticsChromatic: { value: 0.0 },
    uPlanarReflectionMap: { value: getSafeDummyShadowMap() },
    uBankHeight: { value: bankMap },
    uChannelDetail: { value: 0 },
    uPlanarReflectionMatrix: { value: new THREE.Matrix4() },
    uHasPlanarReflection: { value: 0.0 },
    uPlanarReflectionFade: { value: 1.0 },
    uWaterClipY: { value: computeWaterClipY(waterY) },
    ...cloudShadowUniforms(resolveSharedCloudCells(climate)),
    uVolcanicFactor: { value: (climate.id as string) === 'volcanic_caldera' ? 1.0 : 0.0 },
    uAuroraIntensity: { value: (climate as { auroraIntensity?: number }).auroraIntensity ?? 0 },
    uContactOccluders: contactAOUniforms.uContactOccluders,
    uContactFade: contactAOUniforms.uContactFade,
    uBootAxis: contactAOUniforms.uBootAxis,
  };

  if (!useOceanSwell) {
    const waveProfile = getWaterWaveProfile(terrain.config.biome);
    const waveDirKAmp = Array.from({ length: 4 }, (_, i) => {
      const c = waveProfile.components[i];
      return c ? new THREE.Vector4(c.dirX, c.dirZ, c.k, c.amp) : new THREE.Vector4(1, 0, 0, 0);
    });
    const waveOmegaPhase = Array.from({ length: 4 }, (_, i) => {
      const c = waveProfile.components[i];
      return c ? new THREE.Vector2(c.omega, c.phaseOffset) : new THREE.Vector2(0, 0);
    });
    uniforms.uWaveDepthAttenM = { value: WATER_WAVE_DEPTH_ATTEN_M };
    uniforms.uWaveDirKAmp = { value: waveDirKAmp };
    uniforms.uWaveOmegaPhase = { value: waveOmegaPhase };
    Object.assign(uniforms, pierBreaks(terrain, waterY, waveProfile.maxAmplitude));
  }

  const waveVertexShader = useOceanSwell
    ? /* glsl */ `
      attribute float aSwell;
      attribute float aSignedDepth;
      attribute float aShoreDist;
      attribute float aRiverMask;
      attribute vec2 aFlowDir;

      uniform float uTime;
      uniform float uHasOcean;
      uniform vec2 uMeshCenterXZ;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vSignedDepth;
      varying float vShoreDist;
      varying float vRiverMask;
      varying vec2 vFlowDir;
      varying float vWaveCrest;
      varying float vWaveTrough;
      varying float vWaveHeight;
      varying float vPierImpact;

      void addGerstner(
        vec2 p,
        vec2 dir,
        float steepness,
        float wavelength,
        float speed,
        float ampScale,
        inout vec3 disp,
        inout vec3 tangent,
        inout vec3 binormal
      ) {
        float k = 6.2831853 / wavelength;
        float c = sqrt(${gravity} / k) * speed;
        vec2 d = normalize(dir);
        float f = k * (dot(d, p) - c * (uTime + ${SWELL_EPOCH}));
        float meshDist = length(p - uMeshCenterXZ);
        float nyqStart = min(max(320.0, wavelength * 7.0), 680.0);
        float nyqEnd = min(max(580.0, wavelength * 13.5), 1350.0);
        float bandFade = 1.0 - smoothstep(nyqStart, nyqEnd, meshDist);
        float a = (steepness / k) * ampScale * bandFade;

        float cosF = cos(f);
        float sinF = sin(f);
        disp.x += d.x * (a * cosF);
        disp.y += a * sinF;
        disp.z += d.y * (a * cosF);

        float wa = k * a;
        tangent += vec3(
          -d.x * d.x * (wa * sinF),
          d.x * (wa * cosF),
          -d.x * d.y * (wa * sinF)
        );
        binormal += vec3(
          -d.x * d.y * (wa * sinF),
          d.y * (wa * cosF),
          -d.y * d.y * (wa * sinF)
        );
      }

      void main() {
        vec3 pos = position;
        float oceanWeight = uHasOcean * (1.0 - smoothstep(0.25, 0.75, aRiverMask));
        // Keep exact swell displacement within 2.4 km of focus/craft for hull contact parity;
        // fade far-horizon outer rim waves past Nyquist.
        float meshDist = length(pos.xz - uMeshCenterXZ);
        float swellDistFade = 1.0 - smoothstep(2400.0, 4200.0, meshDist);
        float waveScale = aSwell * swellDistFade * ${packetGLSL(gravity)};

        vec3 disp = vec3(0.0);
        vec3 tangent = vec3(1.0, 0.0, 0.0);
        vec3 binormal = vec3(0.0, 0.0, 1.0);

        if (aSwell > 0.005) {
          ${SWELL_GLSL}
        }

        pos += disp;
        vec3 N = normalize(cross(binormal, tangent));

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vWaveNormal = N;
        vSignedDepth = aSignedDepth;
        vShoreDist = aShoreDist;
        vRiverMask = aRiverMask;
        vFlowDir = aFlowDir;
        vWaveCrest = clamp(disp.y * 0.62 + (1.0 - N.y) * 2.5, 0.0, 1.0) * oceanWeight;
        vWaveTrough = clamp(-disp.y * 0.48, 0.0, 1.0) * oceanWeight;
        vWaveHeight = disp.y * oceanWeight;
        vPierImpact = 0.0;

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `
    : /* glsl */ `
      attribute float aSignedDepth;
      attribute float aShoreDist;
      attribute float aRiverMask;
      attribute vec2 aFlowDir;

      uniform float uTime;
      uniform float uHasOcean;
      uniform float uWaveDepthAttenM;
      uniform vec2 uMeshCenterXZ;
      uniform vec3 uPlayerPos;
      uniform vec4 uWaveDirKAmp[4];
      uniform vec2 uWaveOmegaPhase[4];
      uniform vec4 uPierBounds[${PIER_LIMIT}];
      uniform float uPierFreeboard[${PIER_LIMIT}];

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vSignedDepth;
      varying float vShoreDist;
      varying float vRiverMask;
      varying vec2 vFlowDir;
      varying float vWaveCrest;
      varying float vWaveTrough;
      varying float vWaveHeight;
      varying float vPierImpact;

      void addGerstner(
        vec2 p,
        vec4 dirKAmp,
        vec2 omegaPhase,
        float ampScale,
        inout vec3 disp,
        inout vec3 tangent,
        inout vec3 binormal
      ) {
        vec2 d = dirKAmp.xy;
        float k = dirKAmp.z;
        float a = dirKAmp.w * ampScale;
        float f = k * (d.x * p.x + d.y * p.y) - omegaPhase.x * uTime + omegaPhase.y;

        float cosF = cos(f);
        float sinF = sin(f);
        disp.x += d.x * (a * cosF);
        disp.y += a * sinF;
        disp.z += d.y * (a * cosF);

        float wa = k * a;
        tangent += vec3(
          -d.x * d.x * (wa * sinF),
          d.x * (wa * cosF),
          -d.x * d.y * (wa * sinF)
        );
        binormal += vec3(
          -d.x * d.y * (wa * sinF),
          d.y * (wa * cosF),
          -d.y * d.y * (wa * sinF)
        );
      }

      void main() {
        vec3 pos = position;
        float depthAtten = smoothstep(0.0, uWaveDepthAttenM, aSignedDepth);
        float oceanWeight = uHasOcean * (1.0 - smoothstep(0.25, 0.75, aRiverMask));
        // Fade vertex wave components before radial grid spacing exceeds Nyquist (~lambda / 3);
        // analytical fragment ripples continue carrying crisp distant swell sparkle.
        float meshDist = length(pos.xz - uMeshCenterXZ);
        float channelDetail = 1.0 - smoothstep(13.0, 29.0, distance(pos, uPlayerPos));
        float longWaveFade = mix(0.42 * (1.0 - smoothstep(440.0, 1320.0, meshDist)), 1.0, channelDetail);
        float midWaveFade = mix(0.18 * (1.0 - smoothstep(140.0, 680.0, meshDist)), 1.0, channelDetail);
        float shortWaveFade = channelDetail;
        float fineWaveFade = channelDetail;

        vec3 disp = vec3(0.0);
        vec3 tangent = vec3(1.0, 0.0, 0.0);
        vec3 binormal = vec3(0.0, 0.0, 1.0);

        if (depthAtten > 0.0) {
          addGerstner(pos.xz, uWaveDirKAmp[0], uWaveOmegaPhase[0], depthAtten * longWaveFade, disp, tangent, binormal);
          addGerstner(pos.xz, uWaveDirKAmp[1], uWaveOmegaPhase[1], depthAtten * midWaveFade, disp, tangent, binormal);
          addGerstner(pos.xz, uWaveDirKAmp[2], uWaveOmegaPhase[2], depthAtten * shortWaveFade, disp, tangent, binormal);
          addGerstner(pos.xz, uWaveDirKAmp[3], uWaveOmegaPhase[3], depthAtten * fineWaveFade, disp, tangent, binormal);
        }

        // Let the crest break against each low pier. Use displaced XZ so
        // horizontal wave motion cannot carry a crest through the edge.
        // Compress only the top of the wave and preserve its derivative
        // at the onset. The underside shares this same vertex program.
        vPierImpact = 0.0;
        if (uPierBounds[0].z > 0.0 && channelDetail > 0.0 && disp.y > 0.0) {
          float lip = disp.y;
          for (int i = 0; i < ${PIER_LIMIT}; ++i) {
            vec4 box = uPierBounds[i];
            if (box.z == 0.0) break;
            vec2 d = abs(pos.xz + disp.xz - box.xy) - box.zw;
            float gap = max(0.0, max(d.x, d.y) - 0.75);
            lip = min(lip, uPierFreeboard[i] - 0.50 + 0.18 * gap * gap);
          }
          float rise = disp.y - lip;
          float slope = 0.36 / (0.36 + rise);
          float zone = smoothstep(0.0, 0.48, channelDetail);
          float broken = rise * (1.0 - slope) * zone;
          disp.y -= broken;
          float gradient = mix(1.0, slope * slope, zone);
          tangent.y *= gradient;
          binormal.y *= gradient;
          vPierImpact = smoothstep(0.015, 0.64, broken);
        }

        pos += disp;
        vec3 N = normalize(cross(binormal, tangent));

        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vWaveNormal = N;
        vSignedDepth = aSignedDepth;
        vShoreDist = aShoreDist;
        vRiverMask = aRiverMask;
        vFlowDir = aFlowDir;
        vWaveCrest = clamp(disp.y * 0.62 + (1.0 - N.y) * 2.5, 0.0, 1.0) * oceanWeight;
        vWaveTrough = clamp(-disp.y * 0.48, 0.0, 1.0) * oceanWeight;
        vWaveHeight = disp.y * oceanWeight;

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `;

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    fog: false,
    uniforms,
    vertexShader: waveVertexShader,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWaterLevel;
      uniform float uHasOcean;
      uniform vec3 uWaterDeep;
      uniform vec3 uWaterShallow;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uCloudDensity;
      uniform float uCloudBaseY;
      uniform vec3 uPlayerPos;
      uniform vec2 uPlayerHeadingXZ;
      uniform float uPlayerSpeed;
      uniform float uPlayerAgl;
      uniform float uPlayerOverWater;
      uniform float uBoardWake;
      uniform vec2 uMeshCenterXZ;
      uniform float uHasOuterTerrain;
      uniform vec2 uWorldCenterXZ;
      uniform float uOuterExtent;
      uniform sampler2D uSunShadowMap;
      uniform mat4 uSunShadowMatrix;
      uniform float uHasSunShadow;
      uniform sampler2D uNearSunShadowMap;
      uniform mat4 uNearSunShadowMatrix;
      uniform float uHasNearSunShadow;
      uniform float uNearShadowRadius;
      uniform vec3 uNearShadowCenter;
      uniform float uShadowTapCount;
      uniform sampler2D uPlanarReflectionMap;
      uniform sampler2D uBankHeight;
      uniform float uChannelDetail;
      uniform mat4 uPlanarReflectionMatrix;
      uniform float uHasPlanarReflection;
      uniform float uPlanarReflectionFade;
      uniform float uWaterClipY;
      uniform vec4 uCloudCells[24];
      uniform float uVolcanicFactor;
      uniform float uAuroraIntensity;

      varying vec3 vWorldPos;
      varying vec3 vWaveNormal;
      varying float vSignedDepth;
      varying float vShoreDist;
      varying float vRiverMask;
      varying vec2 vFlowDir;
      varying float vWaveCrest;
      varying float vWaveTrough;
      varying float vWaveHeight;
      varying float vPierImpact;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${SUN_SHADOW_AND_CLOUD_CELLS_GLSL}
      ${VORONOI_CAUSTICS_GLSL}
      ${AERIAL_FOG_GLSL}
      ${SUBSURFACE_SCATTER_GLSL}
      ${CONTACT_AO_GLSL}

      // Differentiate the cubic interpolation directly. One set of four
      // corners supplies both components of slope and the wave height.
      vec3 rippleField(vec2 p) {
        vec2 cell = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash12(cell);
        float b = hash12(cell + vec2(1.0, 0.0));
        float c = hash12(cell + vec2(0.0, 1.0));
        float d = hash12(cell + vec2(1.0));
        float crossTerm = a - b - c + d;
        vec2 slope = 6.0 * f * (1.0 - f) * (vec2(b - a, c - a) + crossTerm * u.yx);
        return vec3(slope, mix(mix(a, b, u.x), mix(c, d, u.x), u.y));
      }

      float reflectedBank(vec2 origin, vec3 ray, float reach) {
        vec2 uv = (origin + ray.xz * reach - uWorldCenterXZ) / ${TERRAIN_SPAN.toFixed(1)} + 0.5;
        float h = textureLod(uBankHeight, uv, 0.0).r;
        float border = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
        float elevation = h * h * (1024.0 / reach);
        float aboveHorizon = smoothstep(ray.y - 0.042, ray.y + 0.066, elevation);
        return aboveHorizon * (1.0 - smoothstep(0.46, 0.5, border)) * smoothstep(0.0, 0.05, h);
      }

      void main() {
        const vec2 WIND_AXIS = vec2(0.841178, 0.540758);
        const vec2 WIND_CROSS = vec2(-0.540758, 0.841178);

        // Let the opaque land surface cut the shoreline in open water
        // and on the local channel mesh. The coarse dry mask can otherwise
        // pull a section out of the river next to a steep concave bank.
        float seaCoverage = uHasOcean * (1.0 - smoothstep(0.25, 0.75, vRiverMask));
        seaCoverage = max(seaCoverage, uChannelDetail * (1.0 - smoothstep(20.0, 32.0, distance(vWorldPos, uPlayerPos))));
        if (seaCoverage <= 0.0 && vSignedDepth < -0.08) discard;

        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        float auroraWaterMask = clamp(uAuroraIntensity, 0.0, 1.0);
        float volcanicMask = clamp(uVolcanicFactor, 0.0, 1.0);
        float oceanOpenMask = uHasOcean * (1.0 - smoothstep(0.2, 0.7, vRiverMask));

        vec2 pXZ = vWorldPos.xz;
        vec2 flow = dot(vFlowDir, vFlowDir) > 0.0001 ? normalize(vFlowDir) : WIND_AXIS;
        vec2 perpFlow = vec2(-flow.y, flow.x);
        float flowSpeed = mix(2.2, 6.4, vRiverMask);

        // Pixel-footprint + two-band distance LOD for capillary ripples, caustics & foam (silky tarns & fjords!)
        float pxFootprint = max(length(dFdx(pXZ)), length(dFdy(pXZ)));
        float footprintMicroFade = 1.0 - smoothstep(0.32, 1.35, pxFootprint);
        float footprintMidFade = 1.0 - smoothstep(1.10, 4.20, pxFootprint);
        float waterMicroLodW = (1.0 - smoothstep(75.0, 290.0, distToCam)) * footprintMicroFade;
        float waterMidLodW = (1.0 - smoothstep(220.0, 880.0, distToCam)) * footprintMidFade;
        float tarnDistFade = 1.0 - smoothstep(140.0, 620.0, distToCam);
        float openOceanDistFade = 1.0 - smoothstep(380.0, 1550.0, distToCam);
        float distCalmFactor = mix(tarnDistFade, openOceanDistFade, oceanOpenMask);
        float openOceanCalm = mix(1.0, openOceanDistFade, oceanOpenMask);
        float detailFade = waterMidLodW;

        // Separate the advancing long waves, crossed chop and the short
        // wind-driven ripples. Resolve only wavelengths the pixel can see.
        vec2 windUV = vec2(dot(pXZ, WIND_AXIS), dot(pXZ, WIND_CROSS));
        vec3 longRipples = rippleField(windUV * vec2(0.32, 0.19) - vec2(0.19, 0.048) * uTime * flowSpeed);
        vec3 chop = rippleField(pXZ * 0.77 - (flow * 0.62 + perpFlow * 0.32) * (uTime * flowSpeed * 0.43));
        float n1C = longRipples.z;
        float n2C = chop.z;
        vec2 windSlope = longRipples.xy * vec2(0.064, 0.033) * waterMidLodW;
        float crossFootprint = min(length(dFdx(pXZ)), length(dFdy(pXZ)));
        float waveletFade = 1.0 - smoothstep(0.055, 0.32, mix(pxFootprint, crossFootprint, 0.61));
        float sprayDetail = n2C;
        if (waveletFade > 0.005) {
          vec2 uv = windUV * vec2(4.5, 1.95) + vec2(n2C, n1C) * 0.92;
          vec3 wavelet = rippleField(uv - vec2(1.26, 0.17) * uTime);
          windSlope += wavelet.xy * vec2(0.112, 0.061) * waveletFade;
          sprayDetail = mix(sprayDetail, wavelet.z, waveletFade);
          float capillaryFade = 1.0 - smoothstep(0.011, 0.059, pxFootprint);
          if (capillaryFade > 0.005) {
            vec2 rippleUV = windUV * vec2(19.7, 8.6) - vec2(2.4, -0.39) * uTime;
            vec3 capillary = rippleField(rippleUV + wavelet.z * 0.76);
            windSlope += capillary.xy * vec2(0.077, 0.042) * capillaryFade;
            sprayDetail = mix(sprayDetail, capillary.z, 0.67 * capillaryFade);
          }
        }
        float rippleAmp = mix(0.78, 1.08, oceanOpenMask) * (1.0 - auroraWaterMask * 0.38);
        vec2 grad = (WIND_AXIS * windSlope.x + WIND_CROSS * windSlope.y
          + chop.xy * (0.068 * waterMicroLodW)) * rippleAmp;
        float farSwellNormDamp = 1.0 - 0.78 * smoothstep(220.0, 900.0, distToCam);
        vec3 baseWaveN = normalize(mix(vec3(0.0, 1.0, 0.0), vWaveNormal, mix(0.12 + 0.88 * distCalmFactor, (0.12 + 0.88 * openOceanDistFade) * farSwellNormDamp, oceanOpenMask)));
        vec3 N = normalize(baseWaveN + vec3(-grad.x, 0.0, -grad.y));

        // Live drifting cumulus cloud shadow + dual-cascade (±18m near / 2048² far) Vogel-disk PCF sun shadow
        float rawCloudShadow = evalSyncedCloudCellsShadow(pXZ, vWorldPos.y, uSunDir, uTime, uCloudDensity, uCloudBaseY, uCloudCells);
        float realTimeSunShadow = evalDualCascadeSunShadow(
          uSunShadowMap,
          uSunShadowMatrix,
          uHasSunShadow,
          uNearSunShadowMap,
          uNearSunShadowMatrix,
          uHasNearSunShadow,
          uNearShadowRadius,
          uNearShadowCenter,
          vWorldPos,
          vec3(0.0, 1.0, 0.0),
          uSunDir,
          distToCam,
          uShadowTapCount
        );
        float cloudShadow = rawCloudShadow * mix(0.24, 1.0, realTimeSunShadow);
        float waterContactAO = aoEvalContactOccluders(vWorldPos, vec3(0.0, 1.0, 0.0));

        // Deep Glassy Emerald-Sapphire Beer-Lambert Ocean Troughs + Glowing Bora-Bora Turquoise Coral Shoals!
        float depth = max(vSignedDepth, 0.0);
        float absorb = 1.0 - exp(-depth * (0.13 + 0.05 * vRiverMask + 0.14 * auroraWaterMask));
        vec3 beerTrans = exp(-vec3(0.42, 0.14, 0.065) * depth);
        vec3 deepSapphire = mix(uWaterDeep, vec3(0.006, 0.048, 0.160), oceanOpenMask * 0.64 * (1.0 - auroraWaterMask));
        vec3 emeraldDepthTint = vec3(0.015, 0.24, 0.34);
        deepSapphire = mix(deepSapphire, emeraldDepthTint, clamp(beerTrans.g * 0.42 * oceanOpenMask * (1.0 - auroraWaterMask), 0.0, 0.42));
        // Borealis-9 dark frigid arctic teal-slate water so cyan rim-lit icebergs & aurora reflections pop dramatically
        vec3 arcticDeep = vec3(0.004, 0.032, 0.058);
        deepSapphire = mix(deepSapphire, arcticDeep, auroraWaterMask * 0.94);
        deepSapphire *= mix(1.0, 0.66, vWaveTrough * openOceanCalm);
        vec3 shallowTint = mix(uWaterShallow, vec3(0.016, 0.16, 0.24), auroraWaterMask * 0.70);
        vec3 waterBody = mix(shallowTint * 0.62, deepSapphire, smoothstep(0.0, 0.90, absorb));

        // Preserve luminous turquoise coral shoal lagoons on classic ocean worlds while letting seabed caustics read through
        float depthShoal = smoothstep(0.15, 1.8, depth) * (1.0 - smoothstep(7.5, 15.5, depth));
        float distShoal = smoothstep(1.5, 9.5, vShoreDist) * (1.0 - smoothstep(26.0, 66.0, vShoreDist));
        float shoalBand = clamp(max(depthShoal, distShoal * 0.96), 0.0, 1.0);
        float reefMottle = fbm2Fast(pXZ * 0.045 + vec2(n1C * 0.85, -n2C * 0.65));
        // Broad streaks of glacial sediment remain legible from a
        // cockpit after the fine wind ripples are smaller than a pixel.
        float sediment = (1.0 - oceanOpenMask) * (1.0 - volcanicMask) * (1.0 - auroraWaterMask);
        waterBody *= 1.0 + sediment * (reefMottle - 0.5) * 0.44;
        vec3 coralTurquoise = mix(vec3(0.006, 0.24, 0.34), vec3(0.054, 0.58, 0.55), reefMottle);
        vec3 glacialShelfTint = mix(vec3(0.012, 0.11, 0.20), vec3(0.05, 0.30, 0.40), reefMottle * 0.75 + (1.0 - smoothstep(0.3, 6.5, depth)) * 0.25);
        vec3 shoalCol = mix(coralTurquoise, glacialShelfTint, auroraWaterMask);
        float shoalStrength = mix(0.50, 0.38, auroraWaterMask);
        waterBody = mix(waterBody, shoalCol, shoalBand * oceanOpenMask * shoalStrength * (1.0 - volcanicMask));

        if (volcanicMask > 0.01) {
          float farVolcWaterLod = 1.0 - smoothstep(1400.0, 2200.0, distToCam);
          float coneDistW = length(pXZ - vec2(10.0, -460.0));
          float coneHeatW = exp(-(coneDistW * coneDistW) / (245.0 * 245.0));
          float rimGlow = clamp(1.0 - smoothstep(0.3, 9.2, depth), 0.0, 1.0);
          vec2 veinWarp = vec2(fbm2Fast(pXZ * 0.04 + vec2(uTime * 0.03, -n1C * 0.8)), fbm2Fast(pXZ * 0.04 + vec2(-uTime * 0.025, n2C * 0.8))) - 0.5;
          float veinMajor = smoothstep(0.58, 0.92, ridgedNoise2(pXZ * 0.095 + veinWarp * 1.9 + vec2(uTime * 0.045, 0.0))) * (0.20 + 0.80 * farVolcWaterLod);
          float veinFine = waterMicroLodW > 0.01
            ? smoothstep(0.64, 0.94, ridgedNoise2(pXZ * 0.19 - veinWarp * 1.4 + vec2(0.0, -uTime * 0.06))) * waterMicroLodW
            : 0.0;
          float vein = clamp(max(veinMajor, veinFine * 0.72), 0.0, 1.0);
          float pulse = 0.76 + 0.24 * sin(coneDistW * 0.052 - uTime * 2.1 + n1C * 3.1);
          // Deep dark volcanic crater lake contrasting against molten crimson-amber shoreline veins
          vec3 thermalDeep = mix(vec3(0.018, 0.014, 0.018), vec3(0.14, 0.038, 0.016), reefMottle * 0.65 + coneHeatW * 0.35);
          vec3 magmaRim = mix(vec3(0.86, 0.20, 0.025), vec3(1.38, 0.62, 0.10), vein) * pulse;
          float meltFactor = clamp(rimGlow * (0.48 + 0.52 * vein) + vein * (0.20 + 0.36 * coneHeatW), 0.0, 1.0) * (0.35 + 0.65 * farVolcWaterLod);
          vec3 volWater = mix(thermalDeep, magmaRim, meltFactor);
          waterBody = mix(waterBody, volWater, volcanicMask);
        }

        // Apply drifting cloud shadow & hull contact AO modulation to submerged water body radiance
        waterBody *= mix(0.54, 1.0, cloudShadow) * mix(0.45, 1.0, waterContactAO);

        // Deep glassy emerald-sapphire Beer-Lambert subsurface scatter through sunlit wave crests & shallow lagoons
        float waveH = vWaveHeight * openOceanCalm;
        float dampedWaveCrest = vWaveCrest * openOceanCalm;
        vec3 sssShoalTint = mix(shoalCol, vec3(0.12, 0.68, 0.88), auroraWaterMask * 0.55);
        vec3 waveSSS = evalWaveCrestBeerLambertSSS(N, V, uSunDir, uSunColor, sssShoalTint, depth, waveH, cloudShadow);
        vec3 magmaWaterSSS = volcanicMask > 0.01
          ? evalMagmaCrustGlowSSS(
              N,
              V,
              clamp(depth * 0.14, 0.05, 1.3),
              clamp(1.0 - smoothstep(0.0, 2.8, depth), 0.0, 1.0),
              0.85 + 0.15 * sin(uTime * 1.9),
              volcanicMask
            ) * 0.35
          : vec3(0.0);
        waterBody += waveSSS * (0.62 * (1.0 - volcanicMask)) + magmaWaterSSS * cloudShadow;

        // Dual-layer animated Voronoi water caustics strictly gated to depth in (0, 14m) and dist < 420m
        if (depth > 0.0 && depth < 14.0 && distToCam < 420.0) {
          // Trace the eye ray into the shallows. Broad waves bend the
          // image of the bed. Limit the contribution of capillary ripples
          // so the distant web stays stable even at eye level.
          vec3 bedRay = refract(-V, normalize(mix(baseWaveN, N, 0.16)), 0.75);
          vec2 bedXZ = pXZ + bedRay.xz * (min(depth, 4.8) / max(-bedRay.y, 0.48));
          vec3 caustRgb = evalVoronoiCaustics(bedXZ, flow, uTime, depth, distToCam);
          vec3 caustWeb = caustRgb * (0.34 + 1.16 * min(caustRgb, vec3(1.12)));
          vec3 caustTint = mix(uWaterShallow, vec3(0.54, 1.00, 0.96), oceanOpenMask);
          caustTint = mix(caustTint, vec3(0.28, 0.88, 1.00), auroraWaterMask * 0.72);
          caustTint = mix(caustTint, vec3(1.32, 0.48, 0.10), volcanicMask);
          float caustAmp = mix(mix(0.24 + 0.20 * oceanOpenMask, 0.14, auroraWaterMask), 0.30, volcanicMask);
          caustAmp *= 0.32 + 0.68 * max(0.0, dot(N, uSunDir));
          waterBody += caustTint * caustWeb * caustAmp * cloudShadow * waterContactAO;
        }

        // Physical Schlick Fresnel (F0 = 0.02) blending water body with exact Rayleigh+Mie sky / Layer-2 planar reflection
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        // Lift shallow low-angle transmittance over <3m coral lagoons so Pelagia reefs & caustic webs read vividly,
        // while easing suppression past 4m depth so basalt sea-stacks & ice arches cast unmistakable reflections.
        float fresnelBase = clamp(0.02 + 0.98 * pow(max(1.0 - ndotv, 0.0001), 5.0), 0.02, 0.92);
        float deepPastShoal = smoothstep(2.0, 3.8, depth);
        float shoalSuppress = mix(0.62, 0.28, deepPastShoal);
        float fresnel = fresnelBase * (1.0 - shoalBand * oceanOpenMask * shoalSuppress * (1.0 - volcanicMask) * (1.0 - auroraWaterMask));
        float calmTarnMask = 1.0 - oceanOpenMask;
        float tarnReflFloor = mix(0.30, 0.42, smoothstep(0.6, 2.5, depth));
        float deepOceanFloor = mix(0.28, 0.36, smoothstep(3.5, 9.0, depth)) * smoothstep(1.8, 2.8, depth);
        float planarWeight = uHasPlanarReflection * clamp(uPlanarReflectionFade, 0.0, 1.0);
        float planarReflFloor = mix(deepOceanFloor, tarnReflFloor, calmTarnMask) * (1.0 - volcanicMask) * (1.0 - auroraWaterMask * 0.45);
        planarReflFloor *= mix(0.19, 0.83, planarWeight);
        fresnel = max(fresnel, max(planarReflFloor, mix(0.0, 0.14, auroraWaterMask) + volcanicMask * 0.10));
        // Cap grazing polar sky-reflection washout so Borealis arctic blue-teal retains color depth
        fresnel = min(fresnel, mix(0.92, 0.42, auroraWaterMask));

        // Feather grazing water-surface Fresnel/specular/foam/alpha when camera eye sits within 2.2m of uWaterLevel
        // (gated to <55m foreground so far horizon water remains solid and seamless).
        // A trough can carry the rider well below the mean river level.
        // Use the displaced surface at the eye, fading back to the mean
        // outside the local wave patch.
        float localWave = uChannelDetail * (1.0 - smoothstep(2.5, 12.0, distToCam));
        float eyeHeightNear = abs(cameraPosition.y - mix(uWaterLevel, vWorldPos.y, localWave));
        float meniscusHeightGate = 1.0 - smoothstep(0.05, 2.2, eyeHeightNear);
        float meniscusDistGate = 1.0 - smoothstep(8.0, 55.0, distToCam);
        float meniscusGrazing = 1.0 - smoothstep(0.0, 0.28, ndotv);
        float meniscusFeather = clamp(meniscusHeightGate * meniscusDistGate * (0.45 + 0.55 * meniscusGrazing), 0.0, 1.0);
        // Extend low-camera polar grazing Fresnel damping up to eyeHeightNear < 6.5m so 3P swim foreground stays dark arctic teal
        float polarLowCamGate = auroraWaterMask * (1.0 - smoothstep(0.5, 6.5, eyeHeightNear));
        float polarLowDistGate = 1.0 - smoothstep(14.0, 95.0, distToCam);
        float polarLowGrazing = 1.0 - smoothstep(0.04, 0.44, ndotv);
        float polarGrazingDamp = clamp(polarLowCamGate * polarLowDistGate * (0.40 + 0.60 * polarLowGrazing), 0.0, 1.0);
        fresnel *= (1.0 - meniscusFeather * 0.88) * (1.0 - polarGrazingDamp * 0.64);

        vec3 R = reflect(-V, N);
        R.y = max(R.y, 0.015);
        vec3 skyRefl = evalRayleighMieSky(
          R,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        // Derive a soft skyline from the banks in this reflected direction.
        // Favour dark nearby rock and forest, then the hazier distant ridge.
        skyRefl *= 0.69 + 0.22 * smoothstep(0.02, 0.5, R.y);
        float bankWeight = (1.0 - planarWeight) * (1.0 - smoothstep(280.0, 710.0, distToCam))
          * (1.0 - smoothstep(0.55, 0.85, R.y)) * (1.0 - volcanicMask * 0.55);
        if (bankWeight > 0.001 && fresnel > 0.04) {
          float reach = 24.0 + vShoreDist * 1.13;
          float nearBank = max(reflectedBank(pXZ, R, reach), reflectedBank(pXZ, R, reach + 92.0));
          float farBank = nearBank < 1.0
            ? max(reflectedBank(pXZ, R, reach + 308.0), reflectedBank(pXZ, R, reach + 717.0))
            : 0.0;
          vec3 bankLight = mix(uGroundBounce, uSkyZenith, 0.32) * (0.29 + 0.15 * n2C);
          vec3 ridgeLight = mix(bankLight, uHazeColor, 0.19 + 0.14 * n1C);
          skyRefl = mix(skyRefl, mix(ridgeLight, bankLight, nearBank), max(nearBank, farBank) * bankWeight);
        }
        // Smooth emerald-cyan-violet aurora ribbons reflecting cleanly across dark arctic fjord water (no harsh speckles!)
        vec3 auroraRippleGlint = vec3(0.0);
        if (auroraWaterMask > 0.01) {
          // Match the two main curtains in evalSkyAuroraAndEmbers. Resolve
          // steep reflected rays into their mean before they alias into dots.
          vec2 rUv = R.xz / (R.y + 0.26);
          float wA = fbm2Fast(rUv * 0.85 + vec2(uTime * 0.042, -uTime * 0.018));
          float wB = fbm2Fast(rUv * 1.15 + vec2(-uTime * 0.028, uTime * 0.036));
          float phaseA = rUv.x * 1.85 + uTime * 0.16 + wA * 3.3;
          float phaseB = rUv.x * 2.75 - rUv.y * 1.18 - uTime * 0.13 + wB * 2.9;
          float sharpA = 1.0 - smoothstep(0.18, 1.6, fwidth(phaseA));
          float sharpB = 1.0 - smoothstep(0.18, 1.6, fwidth(phaseB));
          float cA = mix(0.20, exp(-pow(max(abs(sin(phaseA)), 0.0001), 1.35) * 4.6), sharpA);
          float cB = mix(0.17, exp(-pow(max(abs(sin(phaseB)), 0.0001), 1.55) * 5.8), sharpB);
          float rays = 0.60 + 0.40 * vnoise2(vec2(rUv.x * 18.0 + uTime * 0.34, R.y * 1.8 - uTime * 0.14));
          float curtain = smoothstep(0.015, 0.14, R.y) * (1.0 - smoothstep(0.36, 0.97, R.y));
          vec3 aurCol = mix(vec3(0.08, 1.00, 0.58), vec3(0.62, 0.18, 0.98), smoothstep(0.09, 0.48, R.y)) * cA
                      + mix(vec3(0.08, 0.84, 0.98), vec3(0.62, 0.18, 0.98), smoothstep(0.07, 0.42, R.y)) * cB * 0.74;
          skyRefl += aurCol * mix(0.8, rays, sharpA) * auroraWaterMask * 0.66 * curtain;
          // Broad, distance-attenuated emerald-violet ripple sheen avoids noisy salt-and-pepper shimmer
          float nUp = max(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5, 0.0001);
          float rippleShimmer = pow(max(max(cA, cB * 0.92), 0.0001), 1.5) * (nUp * nUp);
          float softSpec = smoothstep(0.38, 0.88, n1C * 0.78 + n2C * 0.22) * (0.20 + 0.80 * waterMidLodW);
          auroraRippleGlint = mix(vec3(0.12, 0.96, 0.66), vec3(0.58, 0.28, 0.96), wB) * rippleShimmer
            * softSpec * auroraWaterMask * (0.03 + 0.065 * curtain) * (1.0 - 0.7 * planarWeight);
        }
        if (uHasPlanarReflection > 0.5 && uPlanarReflectionFade > 0.001) {
          vec4 reflProj = uPlanarReflectionMatrix * vec4(vWorldPos, 1.0);
          float clipVis = smoothstep(uWaterClipY - 1.5, uWaterClipY + 0.5, vWorldPos.y);
          if (reflProj.w > 0.001 && clipVis > 0.001) {
            vec2 reflUv = reflProj.xy / reflProj.w;
            vec2 reflDistort = N.xz * mix(0.047, 0.024, auroraWaterMask) * (0.35 + 0.65 * waterMidLodW);
            vec2 planarUv = clamp(reflUv + reflDistort, vec2(0.002), vec2(0.998));
            float uvInBounds =
              step(0.001, reflUv.x) * step(reflUv.x, 0.999) *
              step(0.001, reflUv.y) * step(reflUv.y, 0.999);
            float edgeFeather =
              smoothstep(0.0, 0.06, planarUv.x) * (1.0 - smoothstep(0.94, 1.0, planarUv.x)) *
              smoothstep(0.0, 0.06, planarUv.y) * (1.0 - smoothstep(0.94, 1.0, planarUv.y));
            float reflBlend = uvInBounds * edgeFeather * clipVis * clamp(uPlanarReflectionFade, 0.0, 1.0) * 0.94;
            vec3 planarCol = texture2D(uPlanarReflectionMap, planarUv).rgb;
            // Damp low-eye grazing snow-cliff reflections on Borealis swim foreground so water stays dark arctic teal
            planarCol *= 1.0 - polarGrazingDamp * 0.62;
            skyRefl = mix(skyRefl, planarCol, reflBlend);
          }
        }
        // Attenuate BOTH procedural sky & planar reflections after planarCol blend
        skyRefl *= mix(1.0, 0.44 + 0.48 * smoothstep(0.02, 0.36, R.y), auroraWaterMask);
        skyRefl *= mix(0.76, 1.0, cloudShadow);

        vec3 col = mix(waterBody, skyRefl * mix(0.58, 1.0, waterContactAO), fresnel) + auroraRippleGlint;
        // Small, sky-facing facets still catch light in the dark water
        // below an overhanging bank. The filtered slope vanishes at range.
        float facet = max(0.0, dot(grad, V.xz));
        col += uSkyHorizon * (facet * facet) * ((1.0 - fresnel) * (1.0 - volcanicMask) * 0.76);

        // Sparkling Sun Specular Glitter Path damped cleanly on distant rivers, tarns, open ocean, and low-eye polar swim
        vec3 H = normalize(uSunDir + V);
        float ndoth = max(dot(N, H), 0.0);
        float specDistDamp = mix(0.14 + 0.86 * tarnDistFade, 0.16 + 0.84 * openOceanDistFade, oceanOpenMask);
        float polarGlintDamp = 1.0 - polarGrazingDamp * 0.72;
        float tightExp = mix(144.0, mix(510.0, 416.0, oceanOpenMask), waterMicroLodW);
        float tightGain = mix(1.72, 0.95, auroraWaterMask) * (0.21 + 0.79 * waterMidLodW) * specDistDamp * mix(1.0, polarGlintDamp, 0.55);
        float glintTight = pow(ndoth, tightExp) * tightGain;
        float glintPath = pow(ndoth, 74.0) * mix(0.22, 0.16, auroraWaterMask) * (0.22 + 0.78 * specDistDamp) * polarGlintDamp;
        col += uSunColor * (glintTight + glintPath) * (0.55 + 0.45 * fresnel) * cloudShadow * (1.0 - meniscusFeather * 0.85);

        // Bound the wake before evaluating the foam field. The longest
        // board wake reaches 36.4 m plus its rails. The aircraft wake
        // tapers to zero at 145 m, with a wider Kelvin angle.
        float craftHeightAboveWater = uPlayerPos.y - uWaterLevel;
        float wakeVis = uPlayerOverWater * (1.0 - smoothstep(2.5, 25.0, craftHeightAboveWater)) * (1.0 - smoothstep(4.0, 26.0, uPlayerAgl));
        vec2 relP = pXZ - uPlayerPos.xz;
        float along = dot(relP, uPlayerHeadingXZ);
        bool inWake = wakeVis > 0.01 && (uBoardWake > 0.5
          ? along < 0.52 && dot(relP, relP) < 1600.0 && uPlayerAgl < 2.6 && uPlayerSpeed > 2.0
          : dot(relP, relP) < 36100.0 && uPlayerSpeed > 2.5);

        float surfDistZone = 1.0 - smoothstep(0.5, 7.0, vShoreDist);
        float shoreZone = max(1.0 - smoothstep(0.15, 3.2, depth), surfDistZone * oceanOpenMask);
        float shoreEdge = max(1.0 - smoothstep(0.0, 0.58, depth), (1.0 - smoothstep(0.0, 1.5, vShoreDist)) * oceanOpenMask);
        float foamDistFade = 1.0 - smoothstep(180.0, 760.0, distToCam);
        float foamMicroW = waterMicroLodW * (1.0 - smoothstep(0.22, 0.90, pxFootprint));
        float shoreWebB = 0.54, shoreLace = 0.5, shoreNoise = 0.5;
        if (shoreZone > 0.0 || inWake) {
          vec2 shoreFoamUv = pXZ * 0.22 - flow * uTime * 0.62 + vec2(n2C * 0.9, -n1C * 0.75);
          float shoreWebA = mix(0.54, ridgedNoise2(shoreFoamUv * 1.45), foamDistFade * footprintMidFade);
          shoreWebB = foamMicroW > 0.01
            ? mix(shoreWebA, ridgedNoise2(shoreFoamUv * 2.9 + vec2(n1C * 1.8)), foamMicroW)
            : shoreWebA;
          shoreLace = smoothstep(mix(0.46, 0.36, auroraWaterMask), 0.88, shoreWebA * 0.56 + shoreWebB * 0.44);
          shoreNoise = mix(0.5, fbm2Fast(shoreFoamUv * 0.95), 0.35 + 0.65 * foamDistFade);
        }

        float shoreFoam = 0.0;
        if (shoreZone > 0.0) {
          float surfPhase = min(depth * 2.1, vShoreDist * 0.95);
          float swashWaveA = smoothstep(0.32, 0.78, sin(surfPhase - uTime * 2.8 + shoreNoise * 4.2) * 0.5 + 0.5);
          float swashWaveB = smoothstep(0.38, 0.82, sin(surfPhase * 1.75 - uTime * 3.6 - shoreNoise * 3.2) * 0.5 + 0.5);
          shoreFoam = clamp(
            (shoreZone * max(swashWaveA, swashWaveB * 0.85) * (0.18 + 0.72 * shoreLace) + shoreEdge * 0.77) *
            smoothstep(0.35, 0.84, shoreNoise * 0.50 + shoreLace * 0.55 + shoreEdge * 0.27),
            0.0,
            1.0
          ) * (0.26 + 0.74 * foamDistFade) * mix(0.15, 1.0, max(oceanOpenMask, volcanicMask));
          // Reuse resolved capillary waves to break the edges of the
          // foam. A thin line of bubbles rides up the wet bank, leaving
          // the darker gravel visible through the gaps in the backwash.
          float fizz = 1.0 - abs(2.0 * sprayDetail - 1.0);
          float bubbles = mix(0.38, smoothstep(0.50, 0.96, fizz * 0.68 + shoreLace * 0.32), foamMicroW);
          float runup = 0.12 + swashWaveA * 0.32 + (shoreNoise - 0.5) * 0.48;
          float lip = 1.0 - smoothstep(0.028, 0.22, abs(depth - runup));
          float lace = lip * bubbles * (0.26 + 0.34 * swashWaveB) * waterMidLodW;
          shoreFoam *= mix(1.0, 0.17 + 0.64 * bubbles + 0.12 * swashWaveB, oceanOpenMask);
          shoreFoam = max(shoreFoam, lace * smoothstep(-0.04, 0.08, vSignedDepth) * (1.0 - volcanicMask));
        }

        // The spindrift and crest masks are both identically zero below
        // 24 cm. Skip all four noise layers on inland water and in troughs.
        float openOceanFoam = 0.0;
        if (oceanOpenMask > 0.0 && waveH > 0.24 && openOceanDistFade > 0.0) {
          vec2 spindriftUv = windUV * vec2(0.085, 0.44) + vec2(-uTime * 0.58, (n1C - 0.5) * 2.1);
          float spinStreakA = fbm2Fast(spindriftUv * vec2(1.0, 1.7));
          float spinStreakB = foamMicroW > 0.01
            ? mix(0.5, vnoise2(spindriftUv * vec2(2.8, 4.6) + vec2(-uTime * 0.35, n2C * 1.4)), foamMicroW)
            : 0.5;
          float windFiligree = smoothstep(0.58, 0.90, spinStreakA * 0.58 + spinStreakB * 0.42);
          float crestPeak = smoothstep(0.45, 1.25, waveH) * smoothstep(0.44, 0.82, dampedWaveCrest);
          float crestBreakup = foamMicroW > 0.01 && crestPeak > 0.0
            ? mix(0.5, smoothstep(0.54, 0.88, ridgedNoise2(vec2(windUV.x * 0.34 - uTime * 0.85, windUV.y * 0.62 + n2C * 2.0))), foamMicroW)
            : 0.35;
          float crestCaps = crestPeak * crestBreakup * (0.42 + 0.58 * spinStreakB);
          float spindriftLines = windFiligree * smoothstep(0.24, 0.90, waveH) * 0.55;
          float deepOceanRamp = smoothstep(12.0, 24.0, vShoreDist);
          openOceanFoam = clamp((crestCaps * 0.20 + spindriftLines * 0.13) * (0.22 + 0.78 * detailFade), 0.0, 0.22)
            * oceanOpenMask * openOceanDistFade * mix(0.38, 1.0, deepOceanRamp) * mix(1.0, 0.24, auroraWaterMask);
        }

        // Even a broad lake can use the river mask. Its short whitecaps
        // follow the chop without evaluating the five shore noise layers.
        float rippleCrest = 1.0 - abs(2.0 * n2C - 1.0);
        float frothField = rippleCrest * 0.46 + reefMottle * 0.36 + sprayDetail * 0.18;
        float riverRapidFoam = vRiverMask * smoothstep(0.60, 0.90, frothField) * 0.20 * mix(1.0, 0.36, auroraWaterMask) * waterMidLodW * tarnDistFade;
        float breaking = smoothstep(0.004, 0.025, 1.0 - N.y);
        riverRapidFoam *= 0.16 + 0.84 * max(shoreZone, breaking);
        riverRapidFoam *= mix(1.0, 0.12 + 0.88 * smoothstep(0.29, 0.81, sprayDetail), waveletFade);
        if (vPierImpact > 0.0) {
          float froth = smoothstep(0.27, 0.78, sprayDetail * 0.72 + frothField * 0.28);
          riverRapidFoam = max(riverRapidFoam, vPierImpact * (0.12 + 0.62 * froth) * waterMicroLodW);
        }
        float wakeFoamTotal = 0.0;

        // Board spray and aircraft downwash have very different footprints.
        if (inWake) {
          vec2 right = vec2(-uPlayerHeadingXZ.y, uPlayerHeadingXZ.x);
          float across = abs(dot(relP, right));
          float behind = max(0.0, -along);
          if (uBoardWake > 0.5) {
            // A board throws spray off its rails and leaves a narrow
            // broken trail behind the foil. Keep the view ahead clear.
            float glide = smoothstep(2.0, 15.0, uPlayerSpeed) * (1.0 - smoothstep(0.9, 2.6, uPlayerAgl));
            float wakeLength = 9.0 + min(uPlayerSpeed, 38.0) * 0.72;
            float tail = (1.0 - smoothstep(3.2, wakeLength, behind)) * (1.0 - smoothstep(-0.65, 0.52, along));
            float froth = sprayDetail * 0.75 + shoreWebB * 0.25;
            float arm = abs(across - 0.32 - behind * 0.22 - (n2C + froth - 1.0) * 0.35);
            float foamArm = 1.0 - smoothstep(0.015, 0.21 + behind * 0.072, arm);
            float core = (1.0 - smoothstep(0.12, 0.51 + behind * 0.093, across))
              * (1.0 - smoothstep(1.2, wakeLength * 0.57, behind));
            float bubbles = smoothstep(0.34, 0.71, froth);
            wakeFoamTotal = glide * tail * (0.75 * foamArm + 0.64 * core) * (0.05 + 0.95 * bubbles);
          } else {
            float dCraft = length(relP);
            float downwash = exp(-(dCraft * dCraft) / (26.0 * 26.0));
            float washWave = 0.5 + 0.5 * sin(dCraft * 0.55 - uTime * 11.5);
            float centerFoam = downwash * (0.45 + 0.55 * washWave * washWave)
              * smoothstep(0.20, 0.64, shoreLace * 0.5 + shoreNoise * 0.5 + 0.22);
            float wakeLenFade = (1.0 - smoothstep(12.0, 145.0, behind)) * smoothstep(0.0, 10.0, behind);
            float kelvinHalfW = 4.5 + behind * 0.28;
            float vArmDelta = (across - kelvinHalfW) / (3.4 + behind * 0.045);
            float vArm = exp(-vArmDelta * vArmDelta);
            float roosterDelta = across / (3.2 + behind * 0.055);
            float roosterCore = exp(-roosterDelta * roosterDelta) * (1.0 - smoothstep(6.0, 95.0, behind));
            float speedFactor = smoothstep(2.5, 18.0, uPlayerSpeed) * clamp(uPlayerSpeed / 55.0, 0.25, 1.25);
            wakeFoamTotal = wakeVis * speedFactor * (
              centerFoam * 0.94 +
              wakeLenFade * (vArm * 0.76 + roosterCore * 0.88) * smoothstep(0.22, 0.70, shoreLace * 0.55 + shoreNoise * 0.45 + 0.20)
            );
          }
        }

        float nearAndWakeFoam = clamp(max(shoreFoam * mix(0.88, 0.52, auroraWaterMask), max(riverRapidFoam, wakeFoamTotal * 0.88)), 0.0, 0.90);
        float foamAlpha = clamp(max(nearAndWakeFoam, openOceanFoam), 0.0, 0.90) * (1.0 - meniscusFeather * 0.78);

        vec3 foamClassic = mix(vec3(0.84, 0.92, 0.98), vec3(0.98, 0.99, 1.0), 0.45 + 0.55 * max(dot(N, uSunDir), 0.0) * cloudShadow) * mix(vec3(0.76), uSunColor, 0.52);
        vec3 foamArctic = mix(vec3(0.58, 0.79, 0.92), vec3(0.82, 0.91, 0.97), 0.52 + 0.36 * (shoreNoise * 0.68 + shoreLace * 0.32));
        vec3 foamVolcanic = mix(vec3(0.24, 0.14, 0.12), vec3(1.22, 0.42, 0.08), clamp(shoreEdge * 0.85 + shoreLace * 0.45, 0.0, 1.0));
        vec3 foamLit = mix(mix(foamClassic, foamArctic, auroraWaterMask * 0.78), foamVolcanic, volcanicMask);
        col = mix(col, min(foamLit, vec3(mix(0.94, 1.18, volcanicMask))), foamAlpha);

        // Height-Stratified Analytical Volumetric Aerial Fog & Dual-Lobe Mie Scatter (Onset > 420m) matching terrain silhouettes
        vec2 relXZ = pXZ - uMeshCenterXZ;
        float innerEdgeDist = max(max(abs(relXZ.x), abs(relXZ.y)), length(relXZ) * 0.82);
        float innerEdgeMelt = smoothstep(1660.0, 2060.0, innerEdgeDist);
        vec2 worldRelXZ = pXZ - uWorldCenterXZ;
        float outerEdgeDist = max(abs(worldRelXZ.x), abs(worldRelXZ.y));
        float outerEdgeMelt = max(
          smoothstep(uOuterExtent - 1550.0, uOuterExtent - 150.0, outerEdgeDist),
          smoothstep(3750.0, 5050.0, distToCam)
        );
        float edgeMelt = mix(innerEdgeMelt, outerEdgeMelt, step(0.5, uHasOuterTerrain));

        vec3 skyHaze = evalRayleighMieSky(
          vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        vec3 clampedWater = min(col, vec3(mix(1.01, 1.24, volcanicMask)));
        vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
        vec3 foggedWater = evalAerialVolumetricFog(
          clampedWater,
          cameraPosition,
          vWorldPos,
          uSunDir,
          uSunColor,
          midAerialTint,
          skyHaze,
          uHazeDensity * 0.78,
          uWaterLevel,
          115.0,
          420.0,
          cloudShadow,
          uDustFactor,
          0.78
        );
        col = mix(min(foggedWater, vec3(mix(1.02, 1.24, volcanicMask))), skyHaze, edgeMelt);

        float coverage = max(seaCoverage, smoothstep(-0.08, 0.55, vSignedDepth));
        float shallowClear = shoalBand * oceanOpenMask * (1.0 - volcanicMask) * (1.0 - auroraWaterMask);
        float lagoonClear = (1.0 - smoothstep(4.5, 9.5, depth)) * oceanOpenMask * (1.0 - volcanicMask) * (1.0 - auroraWaterMask);
        float stdAlpha = mix(mix(0.84, 0.54, shallowClear), 0.98, clamp(absorb + fresnel * 0.65 + foamAlpha * 0.55, 0.0, 1.0));
        float clearBank = (1.0 - smoothstep(0.1, 3.0, depth)) * calmTarnMask * (1.0 - volcanicMask);
        stdAlpha *= 1.0 - 0.56 * clearBank * (1.0 - fresnel) * (1.0 - foamAlpha);
        // Feather the last few centimetres over wet shingle, retaining
        // grazing reflections and a broken film of foam at the waterline.
        float film = (1.0 - smoothstep(0.0, 0.86, depth)) * clearBank;
        stdAlpha *= mix(1.0, 0.16 + 0.49 * fresnel + 0.35 * foamAlpha, film);
        float lagoonAlpha = mix(0.48, 0.58, clamp(depth / 8.0, 0.0, 1.0));
        lagoonAlpha = mix(lagoonAlpha, 0.96, clamp(foamAlpha * 0.85, 0.0, 1.0));
        float baseAlpha = coverage * mix(stdAlpha, lagoonAlpha, lagoonClear) * (1.0 - meniscusFeather * 0.82);
        float alpha = mix(baseAlpha, 1.0, edgeMelt);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(geo, mat);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.renderOrder = 1;
  const shoal = !useOceanSwell && land?.getObjectByName(COAST);
  const refineChannel = useOceanSwell ? undefined : riverWaterPatch(
    mesh, disposables, land?.geometry, shoal instanceof THREE.Mesh ? shoal.geometry : undefined
  );

  return {
    mesh,
    uniforms,
    update(simTime, playerPos, playerVel, playerAgl, overWater, surfaceBoard = false): void {
      uniforms.uChannelDetail.value = refineChannel?.(playerPos) ? 1 : 0;
      uniforms.uTime.value = simTime;
      (uniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);
      const horizSpeed = Math.hypot(playerVel.x, playerVel.z);
      if (horizSpeed > 0.5) {
        (uniforms.uPlayerHeadingXZ.value as THREE.Vector2).set(
          playerVel.x / horizSpeed,
          playerVel.z / horizSpeed
        );
      }
      uniforms.uPlayerSpeed.value = horizSpeed;
      uniforms.uPlayerAgl.value = playerAgl;
      uniforms.uPlayerOverWater.value = overWater ? 1.0 : 0.0;
      uniforms.uBoardWake.value = surfaceBoard ? 1.0 : 0.0;
    },
    setSunShadow(shadowMap, shadowMatrix, enabled): void {
      uniforms.uSunShadowMap.value = shadowMap ?? getSafeDummyShadowMap();
      (uniforms.uSunShadowMatrix.value as THREE.Matrix4).copy(shadowMatrix);
      uniforms.uHasSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
    },
    setNearSunShadow(shadowMap, shadowMatrix, enabled, nearCenter, nearRadius): void {
      uniforms.uNearSunShadowMap.value = shadowMap ?? getSafeDummyShadowMap();
      (uniforms.uNearSunShadowMatrix.value as THREE.Matrix4).copy(shadowMatrix);
      uniforms.uHasNearSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
      if (nearCenter) {
        (uniforms.uNearShadowCenter.value as THREE.Vector3).set(
          nearCenter.x,
          nearCenter.y,
          nearCenter.z
        );
      }
      if (typeof nearRadius === 'number' && Number.isFinite(nearRadius) && nearRadius > 0) {
        uniforms.uNearShadowRadius.value = nearRadius;
      }
    },
    setShadowTapCount(count): void {
      uniforms.uShadowTapCount.value = Number.isFinite(count) ? clamp(Math.round(count), 1, 9) : 9;
    },
    setCausticsChromatic(enabled): void {
      uniforms.uCausticsChromatic.value = enabled ? 1.0 : 0.0;
    },
    setPlanarReflection(reflectionMap, reflectionMatrix, enabled, waterClipY): void {
      uniforms.uPlanarReflectionMap.value = reflectionMap ?? getSafeDummyShadowMap();
      (uniforms.uPlanarReflectionMatrix.value as THREE.Matrix4).copy(reflectionMatrix);
      uniforms.uHasPlanarReflection.value = enabled && reflectionMap ? 1.0 : 0.0;
      if (typeof waterClipY === 'number' && Number.isFinite(waterClipY)) {
        uniforms.uWaterClipY.value = waterClipY;
      }
    },
    setContactOccluders(occluders): void {
      updateContactOccluders(contactAOUniforms, occluders);
    },
  };
}

// ============================================================================
// 4. Animated Plunging Cliff Waterfalls, Splash Pools, Mist & Prismatic Rainbow
// ============================================================================

export function* buildWaterfallsAndMistSteps(
  waterfalls: WaterfallDef[],
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): Generator<string, WaterfallVisualHandle | null, void> {
  if (waterfalls.length === 0) return null;

  const group = new THREE.Group();
  const uniformsList: Record<string, THREE.IUniform>[] = [];
  const windEntries: Array<{ uniform: THREE.Vector3; wf: WaterfallDef }> = [];
  const scratchDrift = { x: 0, y: 0, z: 0 };

  const sunVec = new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize();
  const sunCol = new THREE.Color(climate.sunColorHex);
  const deepCol = new THREE.Color(climate.waterDeepHex);
  const shallowCol = new THREE.Color(climate.waterShallowHex);
  const skyZenithCol = new THREE.Color(climate.skyZenithHex);
  const skyHorizonCol = new THREE.Color(climate.skyHorizonHex);
  const hazeCol = new THREE.Color(climate.hazeColorHex);
  const groundBounceCol = new THREE.Color(climate.groundBounceHex);
  const hazeDensity = resolveHazeDensity(climate);
  const waterDatumY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  const valleyBaseY = waterDatumY > -900 ? waterDatumY : terrain.config.baseAltitude;

  const mistPuffsPerFall = 32;
  const totalMistPuffs = waterfalls.length * mistPuffsPerFall;
  // Indexed smooth sphere (NEVER non-indexed Icosahedron!) for soft mist puffs with bounded tris
  const mistBaseGeo = new THREE.SphereGeometry(1.0, 7, 5);
  const aMistOrigin = new Float32Array(totalMistPuffs * 4);
  const aMistDir = new Float32Array(totalMistPuffs * 4);
  const aMistSeed = new Float32Array(totalMistPuffs * 4);
  const mistBounds = new THREE.Box3();
  const center = new THREE.Vector3();
  let widestPuff = 0;

  let rng = 541979 >>> 0;
  const nextRand = (): number => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  let mistIdx = 0;

  for (let wIdx = 0; wIdx < waterfalls.length; wIdx++) {
    const wf = waterfalls[wIdx];
    const drop = Math.max(20, wf.dropHeight);
    const width = Math.max(12, wf.width);
    const fLen = Math.hypot(wf.facingDir.x, wf.facingDir.z) || 1;
    const fx = wf.facingDir.x / fLen;
    const fz = wf.facingDir.z / fLen;
    const px = -fz; // lateral tangent along cliff lip
    const pz = fx;

    const profile = terrain.sampleWaterfallClearProfile(wf, 12);
    const buildCurtainMesh = (isOuterVeil: boolean): THREE.Mesh => {
      const curtainGeo = waterfallCurtain(terrain, wf, profile, wIdx, isOuterVeil);
      const windDriftVec = new THREE.Vector3(0, 0, 0);
      const curtainUniforms: Record<string, THREE.IUniform> = {
        uTime: { value: 0 },
        uSeed: { value: wIdx * 13.7 + (isOuterVeil ? 41.3 : 0.0) },
        uVeilMode: { value: isOuterVeil ? 1.0 : 0.0 },
        uWindDrift: { value: windDriftVec },
        uSunDir: { value: sunVec.clone() },
        uSunColor: { value: sunCol.clone() },
        uWaterDeep: { value: deepCol.clone() },
        uWaterTint: { value: shallowCol.clone() },
        uSkyZenith: { value: skyZenithCol.clone() },
        uSkyHorizon: { value: skyHorizonCol.clone() },
        uHazeColor: { value: hazeCol.clone() },
        uHazeDensity: { value: hazeDensity },
        uValleyBaseY: { value: valleyBaseY },
        uGroundBounce: { value: groundBounceCol.clone() },
        uDustFactor: { value: climate.dustIntensity },
        uHumidity: { value: climate.baseHumidity },
      };

      const curtainMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
        uniforms: curtainUniforms,
        vertexShader: /* glsl */ `
          uniform float uTime;
          uniform float uSeed;
          uniform float uVeilMode;
          uniform vec3 uWindDrift;
          varying vec2 vUv;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            // Physical parabolic wind bending (displacement ~ t_fall^2 ~ v^2); outer spray veil bends further!
            float fall = max(uv.y, 0.0);
            float bend = fall * fall * (1.0 + uVeilMode * 0.65);
            float gust = 0.86 + 0.14 * sin(uTime * 1.45 + uSeed + uv.y * 4.2);
            wp.x += uWindDrift.x * bend * gust;
            wp.z += uWindDrift.z * bend * gust;
            vWorldPos = wp.xyz;
            vWorldNormal = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uSeed;
          uniform float uVeilMode;
          uniform vec3 uSunDir;
          uniform vec3 uSunColor;
          uniform vec3 uWaterDeep;
          uniform vec3 uWaterTint;
          uniform vec3 uSkyZenith;
          uniform vec3 uSkyHorizon;
          uniform vec3 uHazeColor;
          uniform float uHazeDensity;
          uniform float uValleyBaseY;
          uniform vec3 uGroundBounce;
          uniform float uDustFactor;
          uniform float uHumidity;
          varying vec2 vUv;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;

          ${NOISE_GLSL}
          ${SKY_SCATTER_GLSL}

          void main() {
            vec3 toCam = cameraPosition - vWorldPos;
            float distToCam = length(toCam);
            vec3 viewDir = -toCam / max(distToCam, 0.001);

            // Keep the lip in its notch. The flow separates into filaments as
            // it accelerates, with a shared phase across the top of the fall.
            float fall = max(vUv.y, 0.0);
            float accelV = min(vUv.y, 0.0) * 2.5 + sqrt(fall + 0.04) - 0.2;
            float edgeWarp = (fbm2Fast(vec2(accelV * 5.2 - uTime * 1.4, vUv.x * 3.0 + uSeed)) - 0.5) * 0.24;
            float fineEdge = (fbm2Fast(vec2(accelV * 12.4 - uTime * 2.7, vUv.x * 6.8 - uSeed * 0.6)) - 0.5) * 0.09;
            float uWarped = vUv.x + (edgeWarp + fineEdge) * (0.28 + 0.72 * smoothstep(0.0, 0.68, fall));
            float margin = mix(0.09, 0.19, fall);
            float sideFade =
              smoothstep(margin * 0.25, margin + 0.11, uWarped) *
              (1.0 - smoothstep(1.0 - margin - 0.11, 1.0 - margin * 0.25, uWarped));
            // The ledge divides the flow into persistent channels. Keep their
            // source fixed while foam and spray move through them.
            float flow = fbm2Fast(vec2(uWarped * 4.3 + uSeed, fall * 1.6 + uSeed * 0.14));
            float crestWarp = edgeWarp * 0.36 + fineEdge * 0.20 + (flow - 0.5) * 0.14;
            float channel = smoothstep(0.23, 0.64, flow);
            float throat = 1.0 - smoothstep(0.015, 0.46, fall);
            float topLip = uVeilMode > 0.5
              ? smoothstep(0.04, 0.25, fall + crestWarp * 0.48)
              : smoothstep(-0.19, -0.106, vUv.y + crestWarp * 0.22);
            topLip *= 1.0 - 0.64 * (1.0 - channel) * throat;
            float bottomPlunge = (1.0 - smoothstep(0.76, 0.99, vUv.y - fineEdge * 0.24));

            // Distinct braided plunging stream channels so glistening dark wet cliff rock shows between ribbons!
            float braidWarp = (fbm2Fast(vec2(uWarped * 3.5 + uSeed * 0.5, accelV * 1.9 - uTime * 0.75)) - 0.5) * 0.24;
            float bx = uWarped + braidWarp;
            float braidMacro = fbm2Fast(vec2(bx * 6.4 + uSeed, accelV * 1.45 - uTime * 1.28));
            float braidRibbons = ridgedNoise2(vec2(bx * 9.8 - uSeed * 0.4, accelV * 2.55 - uTime * 1.98));
            float streamCore = smoothstep(0.28, 0.76, braidMacro * 0.56 + braidRibbons * 0.54);
            streamCore = mix(streamCore, channel, 0.58 * throat);

            // Multi-layer gravity-accelerating plunging aerated foam streaks & water filaments
            float s1 = fbm2Fast(vec2(bx * 14.0 + uSeed, accelV * 6.0 - uTime * 2.75));
            float s2 = fbm2Fast(vec2((bx - braidWarp * 0.55) * 28.0 - uSeed * 0.7, accelV * 11.4 - uTime * 4.35));
            float s3 = ridgedNoise2(vec2(bx * 42.0 + uSeed * 0.3, accelV * 16.5 - uTime * 5.75));

            float streaks = clamp(s1 * 0.42 + s2 * 0.32 + s3 * 0.34, 0.0, 1.0);
            float aerated = smoothstep(uVeilMode > 0.5 ? 0.44 : 0.34, 0.84, streaks * (0.44 + 0.66 * streamCore));
            float lipRoll = smoothstep(-0.086, 0.026, vUv.y + crestWarp * 0.25)
              * (1.0 - smoothstep(0.02, 0.21, vUv.y + crestWarp * 0.46)) * (0.28 + 0.72 * streamCore);
            // Soft churning whitewater impact collar where plunging ribbons melt into the plunge pool!
            float plungeCollar = smoothstep(0.68, 0.94, vUv.y) * (0.42 + 0.58 * smoothstep(0.22, 0.82, s1 * 0.54 + s3 * 0.46));
            float foamMask = clamp(aerated * 0.86 + lipRoll * 0.62 + plungeCollar * 0.84, 0.0, 1.0);

            vec3 N = normalize(vWorldNormal);
            float sunLit = 0.44 + 0.56 * max(abs(dot(N, uSunDir)), 0.0);
            // Deep translucent refractive turquoise / shadowed glacial-blue water core (never flat pure white!)
            vec3 deepCore = mix(uWaterDeep * 0.88, uSkyZenith * 0.46 + vec3(0.05, 0.19, 0.27), 0.36);
            vec3 refractiveTeal = mix(deepCore, uWaterTint * 1.06, clamp(streamCore * 0.66 + vUv.y * 0.18, 0.0, 1.0));
            float sunThrough = pow(max(dot(viewDir, uSunDir), 0.0), 2.6) * (1.0 - foamMask * 0.52) * 0.38;
            vec3 translucentCore = refractiveTeal + uWaterTint * uSunColor * sunThrough;
            vec3 foamTint = mix(vec3(0.76, 0.91, 0.96), vec3(0.99, 1.0, 1.0), clamp(foamMask * 0.78 + plungeCollar * 0.34, 0.0, 1.0));
            float foamMix = clamp(pow(foamMask, 1.24) * 0.86 + plungeCollar * 0.28, 0.0, 0.94);
            vec3 waterCol = mix(translucentCore, foamTint, foamMix);
            float feeder = 1.0 - smoothstep(-0.035, 0.094, vUv.y);
            waterCol *= 1.0 - 0.54 * (1.0 - channel) * feeder;
            vec3 col = waterCol * mix(vec3(0.66, 0.78, 0.88), uSunColor * 1.14, sunLit * 0.72);

            float effDist = max(0.0, distToCam - 420.0);
            float distScale = 0.48 + 0.52 * smoothstep(420.0, 1850.0, distToCam);
            float valleyMist = exp(-max(0.0, vWorldPos.y - uValleyBaseY) / 115.0) * (1.0 - uDustFactor * 0.55);
            float fogFactor = clamp(1.0 - exp(-effDist * distScale * uHazeDensity * (0.28 + 0.52 * valleyMist) * 0.82), 0.0, 0.78);
            vec3 skyAerial = evalRayleighMieSky(
              vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
              uSunDir,
              uSunColor,
              uSkyZenith,
              uSkyHorizon,
              uHazeColor,
              uGroundBounce,
              uDustFactor,
              uHumidity,
              false
            );
            vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
            col = mix(min(col, vec3(0.94)), mix(midAerialTint, skyAerial, smoothstep(0.28, 0.94, fogFactor)), fogFactor);

            // Low inter-stream alpha floor (0.06..0.12) lets dark glistening wet cliff rock show between streams!
            float wetSheenFloor = mix(0.06, 0.12, s1);
            float mainAlpha = clamp(
              wetSheenFloor + streamCore * 0.46 + foamMask * 0.44 + plungeCollar * 0.24,
              0.0,
              0.92
            );
            float veilAlpha = clamp(
              aerated * (0.14 + 0.32 * vUv.y) * (0.36 + 0.64 * streamCore) + plungeCollar * 0.28,
              0.0,
              0.46
            );
            mainAlpha = max(mainAlpha, feeder * (0.32 + 0.54 * channel));
            float baseAlpha = uVeilMode > 0.5 ? veilAlpha : mainAlpha;
            float alpha = sideFade * topLip * bottomPlunge * baseAlpha * (1.0 - fogFactor * 0.28);
            if (alpha < 0.015) discard;
            gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
          }
        `,
      });

      disposables.push(curtainGeo, curtainMat);
      const curtainMesh = new THREE.Mesh(curtainGeo, curtainMat);
      curtainMesh.renderOrder = isOuterVeil ? 4 : 3;
      uniformsList.push(curtainUniforms);
      windEntries.push({ uniform: windDriftVec, wf });
      return curtainMesh;
    };

    group.add(buildCurtainMesh(false));
    group.add(buildCurtainMesh(true));

    const lastProf = profile[profile.length - 1];
    const poolX = lastProf.curtainPos.x + fx * 3.5;
    const poolZ = lastProf.curtainPos.z + fz * 3.5;
    const poolY = (waterDatumY > -900 ? waterDatumY : wf.topPos.y - drop) + 0.42;
    const poolRadius = Math.max(width * 1.05, 24);

    const poolGeo = new THREE.CircleGeometry(poolRadius, 40);
    const poolUniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uSeed: { value: wIdx * 7.3 },
      uSunColor: { value: sunCol.clone() },
      uWaterTint: { value: shallowCol.clone() },
      uHazeColor: { value: hazeCol.clone() },
      uHazeDensity: { value: hazeDensity },
    };
    const poolMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: poolUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uSeed;
        uniform vec3 uSunColor;
        uniform vec3 uWaterTint;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        varying vec2 vUv;
        varying vec3 vWorldPos;

        ${NOISE_GLSL}

        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          if (r > 1.0) discard;

          float ang = atan(p.y, p.x);
          float swirl = fbm2Fast(vec2(r * 5.2 - uTime * 1.65, ang * 2.8 + uSeed));
          float lacy = ridgedNoise2(vec2(r * 7.5 - uTime * 2.2, ang * 4.0 - uSeed));
          float rings = 0.5 + 0.5 * sin(r * 18.0 - uTime * 5.6 + swirl * 3.4);
          float collarCore = exp(-r * r * 3.8) * 0.88;
          float splashRings = smoothstep(0.32, 0.84, rings * 0.55 + lacy * 0.55) * (1.0 - smoothstep(0.18, 0.96, r));
          float boil = clamp(collarCore + splashRings * 0.78, 0.0, 1.0);

          float distToCam = length(cameraPosition - vWorldPos);
          float effDist = max(0.0, distToCam - 320.0);
          float distScale = 0.48 + 0.52 * smoothstep(320.0, 1300.0, distToCam);
          float fogFactor = clamp(1.0 - exp(-effDist * distScale * uHazeDensity * 0.78), 0.0, 0.84);
          vec3 foamCol = mix(uWaterTint * 1.15, vec3(0.96, 0.99, 1.0), smoothstep(0.25, 0.82, boil));
          vec3 col = mix(foamCol * mix(vec3(0.82), uSunColor, 0.54), uHazeColor, fogFactor);
          col = min(col, vec3(0.94));

          float alpha = clamp(boil * (1.0 - smoothstep(0.30, 0.98, r)) * 0.84, 0.0, 0.86);
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }
      `,
    });

    disposables.push(poolGeo, poolMat);
    const poolMesh = new THREE.Mesh(poolGeo, poolMat);
    poolMesh.rotation.x = -Math.PI * 0.5;
    poolMesh.position.set(poolX, poolY, poolZ);
    poolMesh.renderOrder = 2;
    group.add(poolMesh);
    uniformsList.push(poolUniforms);

    // 4C. Delicate Prismatic Sun-Rainbow Arc Shimmer suspended in the sunlit waterfall mist!
    const bowRadius = Math.max(width * 0.92, 22);
    const bowGeo = new THREE.PlaneGeometry(bowRadius * 2.2, bowRadius * 1.25);
    const bowUniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uSeed: { value: wIdx * 11.1 },
      uSunDir: { value: sunVec.clone() },
      uHazeColor: { value: hazeCol.clone() },
      uHazeDensity: { value: hazeDensity },
    };
    const bowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: bowUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uSeed;
        uniform vec3 uSunDir;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        varying vec2 vUv;
        varying vec3 vWorldPos;

        ${NOISE_GLSL}

        void main() {
          // Semicircular arc coordinates centered near bottom-middle of mist plane
          vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y * 1.15);
          float r = length(p);
          if (r < 0.56 || r > 0.98) discard;

          // Smooth spectral rainbow band across r in [0.62, 0.92] (violet inner -> red outer)
          float bandT = clamp((r - 0.62) / 0.30, 0.0, 1.0);
          float bandEnv = smoothstep(0.0, 0.16, bandT) * (1.0 - smoothstep(0.84, 1.0, bandT));
          float archFade = smoothstep(0.05, 0.34, vUv.y) * (1.0 - smoothstep(0.72, 1.0, abs(p.x)));

          // Physical spectral dispersion curve (violet -> blue -> cyan -> green -> yellow -> orange -> red)
          vec3 specCol;
          specCol.r = smoothstep(0.45, 0.78, bandT) + (1.0 - smoothstep(0.0, 0.18, bandT)) * 0.42;
          specCol.g = smoothstep(0.18, 0.48, bandT) * (1.0 - smoothstep(0.68, 0.96, bandT));
          specCol.b = (1.0 - smoothstep(0.22, 0.62, bandT));
          float specLuma = dot(specCol, vec3(0.299, 0.587, 0.114));
          specCol = mix(vec3(specLuma), specCol, 0.72);

          // Drift organic mist shimmer through the rainbow so it feels suspended in water droplets!
          float mistDrift = 0.55 + 0.45 * fbm2Fast(vec2(vUv.x * 3.8 + uSeed, vUv.y * 3.2 - uTime * 0.28));
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          float glintAngle = 0.62 + 0.38 * smoothstep(-0.2, 0.85, abs(dot(V, uSunDir)));
          float distVis = smoothstep(18.0, 55.0, distToCam) * (1.0 - smoothstep(260.0, 950.0, distToCam));

          float effDist = max(0.0, distToCam - 180.0);
          float hazeAtten = exp(-effDist * uHazeDensity * 1.15);
          float fogMix = clamp(1.0 - hazeAtten, 0.0, 0.86);
          vec3 bowCol = mix(specCol * 0.86, uHazeColor * 0.62, fogMix * 0.55);

          float alpha = clamp(bandEnv * archFade * mistDrift * glintAngle * distVis * hazeAtten * 0.28, 0.0, 0.30);
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(bowCol, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }
      `,
    });

    disposables.push(bowGeo, bowMat);
    const bowMesh = new THREE.Mesh(bowGeo, bowMat);
    bowMesh.position.set(
      poolX + fx * 11.5,
      poolY + Math.min(26, drop * 0.24),
      poolZ + fz * 11.5
    );
    // Orient rainbow plane facing outward across the sunlit mist & slightly canted for dramatic 3/4 view
    bowMesh.rotation.y = Math.atan2(fx, fz) + 0.28;
    bowMesh.renderOrder = 5;
    group.add(bowMesh);
    uniformsList.push(bowUniforms);

    // 4D. Seed Low-Hugging Wispy Translucent Water-Vapor Spray fanning radially across the plunge pool
    for (let k = 0; k < mistPuffsPerFall; k++) {
      const i4 = mistIdx * 4;
      const radialAng = (nextRand() - 0.5) * Math.PI * 1.38;
      const cosA = Math.cos(radialAng);
      const sinA = Math.sin(radialAng);
      const spreadDirX = fx * cosA + px * sinA;
      const spreadDirZ = fz * cosA + pz * sinA;
      const initDist = 4.5 + Math.sqrt(nextRand()) * (width * 1.12 + 16.0);
      aMistOrigin[i4] = poolX + spreadDirX * initDist;
      aMistOrigin[i4 + 1] = poolY + 1.0 + nextRand() * 2.4;
      aMistOrigin[i4 + 2] = poolZ + spreadDirZ * initDist;
      aMistOrigin[i4 + 3] = 6.2 + nextRand() * 9.2; // ~45% smaller wispy vapor puff radius (m)

      aMistDir[i4] = spreadDirX;
      aMistDir[i4 + 1] = 8.0 + nextRand() * Math.min(22, drop * 0.20); // low pool-hugging vapor rise
      aMistDir[i4 + 2] = spreadDirZ;
      aMistDir[i4 + 3] = 24.0 + nextRand() * 34.0; // wide outward surface drift across plunge pool

      // Instance matrices are identity. The shader moves each centre between
      // these two bounds with monotone rise and drift, plus a lateral sway.
      mistBounds.expandByPoint(center.fromArray(aMistOrigin, i4));
      center.x += aMistDir[i4] * aMistDir[i4 + 3];
      center.y += aMistDir[i4 + 1];
      center.z += aMistDir[i4 + 2] * aMistDir[i4 + 3];
      mistBounds.expandByPoint(center);
      widestPuff = Math.max(widestPuff, aMistOrigin[i4 + 3]);

      aMistSeed[i4] = nextRand(); // phase
      aMistSeed[i4 + 1] = 0.09 + nextRand() * 0.065; // cycle speed
      aMistSeed[i4 + 2] = nextRand() * Math.PI * 2; // spin offset
      aMistSeed[i4 + 3] = 0.13 + nextRand() * 0.04; // wispy translucent peak alpha [0.13..0.17]
      mistIdx++;
    }
    yield `waterfall:${wIdx}`;
  }

  // Single instanced low-hugging wispy translucent waterfall vapor mesh across all waterfalls
  mistBaseGeo.setAttribute('aMistOrigin', new THREE.InstancedBufferAttribute(aMistOrigin, 4));
  mistBaseGeo.setAttribute('aMistDir', new THREE.InstancedBufferAttribute(aMistDir, 4));
  mistBaseGeo.setAttribute('aMistSeed', new THREE.InstancedBufferAttribute(aMistSeed, 4));

  const mistUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uSunDir: { value: sunVec.clone() },
    uSunColor: { value: sunCol.clone() },
    uSkyZenith: { value: skyZenithCol.clone() },
    uHazeColor: { value: hazeCol.clone() },
    uHazeDensity: { value: hazeDensity },
  };

  const mistMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: mistUniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aMistOrigin;
      attribute vec4 aMistDir;
      attribute vec4 aMistSeed;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vLifeEnv;
      varying float vPhase;
      varying float vPeakAlpha;

      void main() {
        float life = fract(aMistSeed.x + uTime * aMistSeed.y);
        float env = smoothstep(0.0, 0.22, life) * (1.0 - smoothstep(0.34, 1.0, life));

        float sway = sin(uTime * 0.85 + aMistSeed.z + life * 3.6) * 4.8 * life;
        vec3 center = vec3(
          aMistOrigin.x + aMistDir.x * aMistDir.w * life + sway,
          aMistOrigin.y + aMistDir.y * pow(max(life, 0.0001), 0.78),
          aMistOrigin.z + aMistDir.z * aMistDir.w * life - sway * 0.45
        );

        float scale = aMistOrigin.w * (0.62 + life * 1.06);
        // Flat pool-hugging vapor veil proportions (never giant round marshmallow spheres!)
        vec3 localP = vec3(position.x * scale * 1.38, position.y * scale * 0.46, position.z * scale * 1.38);
        vec3 wp = center + localP;

        vWorldPos = wp;
        vWorldNormal = normalize(position);
        vLifeEnv = env;
        vPhase = aMistSeed.z;
        vPeakAlpha = aMistSeed.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vLifeEnv;
      varying float vPhase;
      varying float vPeakAlpha;

      ${NOISE_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);

        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        // Crisp high-frequency 3D wispy vapor erosion + steep radial edge falloff pow(1.0 - r, 2.2)
        vec3 vaporCoord = vWorldPos * 0.095 + vec3(vPhase * 1.7, -uTime * 0.42, vPhase * 0.9);
        float vaporA = fbm3Fast(vaporCoord);
        float vaporB = vnoise3(vaporCoord * 2.45 + vec3(vPhase * 3.1, -uTime * 0.78, -vPhase * 1.4));
        float vaporC = ridgedNoise2(vWorldPos.xz * 0.16 + vec2(vWorldPos.y * 0.09, -uTime * 0.55 + vPhase));
        float wispErosion = smoothstep(0.36, 0.84, vaporA * 0.48 + vaporB * 0.34 + vaporC * 0.24);

        float r = clamp(sqrt(max(0.0, 1.0 - ndotv * ndotv)), 0.0, 1.0);
        float edgeFbm = fbm3Fast(vaporCoord * 1.45 + vec3(0.0, vPhase * 2.1, uTime * 0.18));
        float rWarped = clamp(r + (edgeFbm - 0.5) * 0.34, 0.0, 1.0);
        float radialFalloff = pow(max(1.0 - rWarped, 0.0001), 2.2) * (1.0 - smoothstep(0.88, 1.0, rWarped));
        float edgeAlphaMod = mix(0.35, 1.0, smoothstep(0.22, 0.78, edgeFbm));
        float softEdge = radialFalloff * wispErosion * edgeAlphaMod;
        float nearFade = smoothstep(8.0, 28.0, distToCam);
        float effDist = max(0.0, distToCam - 420.0);
        float distScale = 0.48 + 0.52 * smoothstep(420.0, 1850.0, distToCam);
        float fogFactor = clamp(1.0 - exp(-effDist * distScale * uHazeDensity * 0.64), 0.0, 0.78);

        float sunLit = smoothstep(-0.35, 0.85, dot(N, uSunDir));
        float silver = pow(max(dot(-V, uSunDir), 0.0), 4.2) * 0.34;
        vec3 coolUnder = mix(uSkyZenith * 0.48 + vec3(0.26, 0.38, 0.46), uHazeColor, 0.44);
        vec3 brightTop = vec3(0.98, 0.99, 1.0) * mix(vec3(0.88), uSunColor, 0.55);
        vec3 mistCol = mix(coolUnder, brightTop, 0.32 + 0.68 * sunLit) + uSunColor * silver;
        mistCol = mix(mistCol, uHazeColor, fogFactor);
        mistCol = min(mistCol, vec3(0.90));

        float alpha = clamp(vLifeEnv * softEdge * nearFade * vPeakAlpha, 0.0, 0.17);
        if (alpha < 0.006) discard;
        gl_FragColor = vec4(mistCol, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(mistBaseGeo, mistMat);
  const mistMesh = new THREE.InstancedMesh(mistBaseGeo, mistMat, totalMistPuffs);
  disposables.push(mistMesh);
  mistMesh.boundingSphere = mistBounds.getBoundingSphere(new THREE.Sphere());
  mistMesh.boundingSphere.radius += widestPuff * (0.62 + 1.06) * 1.38 + Math.hypot(4.8, 4.8 * 0.45);
  mistMesh.renderOrder = 4;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < totalMistPuffs; i++) {
    mistMesh.setMatrixAt(i, ident);
  }
  mistMesh.instanceMatrix.needsUpdate = true;
  group.add(mistMesh);
  uniformsList.push(mistUniforms);

  return {
    group,
    uniformsList,
    update(simTime: number, windX = 0, windZ = 0, gravityMs2 = 9.80665): void {
      for (let i = 0; i < uniformsList.length; i++) {
        uniformsList[i].uTime.value = simTime;
      }
      for (let i = 0; i < windEntries.length; i++) {
        const e = windEntries[i];
        computeWaterfallWindDeflection(
          scratchDrift,
          windX,
          windZ,
          e.wf.facingDir,
          e.wf.dropHeight,
          gravityMs2
        );
        e.uniform.set(scratchDrift.x, 0, scratchDrift.z);
      }
    },
  };
}

export function buildWaterfallsAndMist(
  waterfalls: WaterfallDef[],
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): WaterfallVisualHandle | null {
  const gen = buildWaterfallsAndMistSteps(waterfalls, terrain, climate, disposables);
  while (true) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}

// ============================================================================
// 5. GPU-Instanced Living Biome Trees & Sculpted Sandstone Landmarks
// ============================================================================

interface RawMeshBuilder {
  pos: number[];
  norm: number[];
  part: number[]; // 0 = trunk/bark, 0.5 = desert rock, 1 = foliage crown
  hFrac: number[]; // 0..1 normalized height for wind sway & snow tips
  leafStyle: number[]; // Distance from the outer rim of a distant spruce
}

function pushTri(
  b: RawMeshBuilder,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  part: number,
  hMax: number
): void {
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  b.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  b.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  b.part.push(part, part, part);
  b.hFrac.push(
    clamp(ay / hMax, 0, 1),
    clamp(by / hMax, 0, 1),
    clamp(cy / hMax, 0, 1)
  );
  b.leafStyle.push(0.0, 0.0, 0.0);
}

// Neighbouring strata share one complete edge ring. Jittering each segment
// independently leaves daylight between the ledges when seen from above.
function addIrregularProfile(
  b: RawMeshBuilder,
  sides: number,
  part: number,
  hMax: number,
  seed: number,
  profile: [x: number, y: number, z: number, rx: number, rz: number, roughness: number][],
): void {
  type Point = [number, number, number];
  const noise = (i: number, layer: number) => {
    const h = Math.sin(i * 12.9898 + layer * 78.233 + seed * 37.719) * 43758.5453;
    return (h - Math.floor(h)) * 2 - 1;
  };
  let lower: Point[] = [];
  for (const [layer, [x, y, z, rx, rz, roughness]] of profile.entries()) {
    const upper: Point[] = [];
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * Math.PI * 2;
      const radius = 1 + roughness * noise(i, layer);
      const relief = part === 0 ? 0 : Math.min(0.9, rz * 0.23) * noise(i + sides, layer);
      upper.push([x + Math.cos(angle) * rx * radius, y + relief, z + Math.sin(angle) * rz * radius]);
    }
    if (layer > 0) {
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        pushTri(b, ...lower[i], ...upper[j], ...lower[j], part, hMax);
        if (rx > 0) pushTri(b, ...lower[i], ...upper[i], ...upper[j], part, hMax);
      }
    }
    lower = upper;
  }
}

function finalizePropGeometry(b: RawMeshBuilder): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.norm), 3));
  geo.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(b.part), 1));
  geo.setAttribute('aHFrac', new THREE.BufferAttribute(new Float32Array(b.hFrac), 1));
  geo.setAttribute('aLeafStyle', new THREE.BufferAttribute(new Float32Array(b.leafStyle), 1));
  geo.computeBoundingSphere();
  return geo;
}

function pushSmoothPropTri(
  b: RawMeshBuilder,
  ax: number,
  ay: number,
  az: number,
  anx: number,
  any: number,
  anz: number,
  bx: number,
  by: number,
  bz: number,
  bnx: number,
  bny: number,
  bnz: number,
  cx: number,
  cy: number,
  cz: number,
  cnx: number,
  cny: number,
  cnz: number,
  part: number,
  hMax: number
): void {
  b.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  b.norm.push(anx, any, anz, bnx, bny, bnz, cnx, cny, cnz);
  b.part.push(part, part, part);
  b.hFrac.push(
    clamp(ay / hMax, 0, 1),
    clamp(by / hMax, 0, 1),
    clamp(cy / hMax, 0, 1)
  );
  b.leafStyle.push(0.0, 0.0, 0.0);
}

function addSmoothBarkFrustum(
  b: RawMeshBuilder,
  sides: number,
  x0: number,
  y0: number,
  z0: number,
  r0: number,
  x1: number,
  y1: number,
  z1: number,
  r1: number,
  hMax: number,
  seed: number,
  fluteAmp = 0.0
): void {
  const slopeY = (r0 - r1) / Math.max(0.25, y1 - y0);
  const ring = (i: number, top: boolean): [number, number, number, number, number, number] => {
    const phi = ((i % sides) / sides) * Math.PI * 2;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    const flute = top ? 1.0 : 1.0 + fluteAmp * (Math.cos(phi * 3.0 + seed) * 0.55 + Math.sin(phi * 5.0 - seed * 0.7) * 0.45);
    const r = (top ? r1 : r0) * flute;
    const px = (top ? x1 : x0) + c * r;
    const py = top ? y1 : y0;
    const pz = (top ? z1 : z0) + s * r;
    const nx = c;
    const ny = Math.max(0.08, Math.min(0.42, slopeY));
    const nz = s;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    return [px, py, pz, nx / nLen, ny / nLen, nz / nLen];
  };
  for (let i = 0; i < sides; i++) {
    const a0 = ring(i, false);
    const b0 = ring(i + 1, false);
    const a1 = ring(i, true);
    const b1 = ring(i + 1, true);
    pushSmoothPropTri(b, a0[0], a0[1], a0[2], a0[3], a0[4], a0[5], b1[0], b1[1], b1[2], b1[3], b1[4], b1[5], b0[0], b0[1], b0[2], b0[3], b0[4], b0[5], 0.0, hMax);
    pushSmoothPropTri(b, a0[0], a0[1], a0[2], a0[3], a0[4], a0[5], a1[0], a1[1], a1[2], a1[3], a1[4], a1[5], b1[0], b1[1], b1[2], b1[3], b1[4], b1[5], 0.0, hMax);
  }
}

/** Four overlapping, deeply notched whorls at the cost of 41 triangles. */
function createAlpinePineFarGeometry(): THREE.BufferGeometry {
  const b: RawMeshBuilder = { pos: [], norm: [], part: [], hFrac: [], leafStyle: [] };
  const hMax = 24.5;
  addSmoothBarkFrustum(b, 5, 0, -2.6, 0, 0.95, 0.05, 8.6, -0.03, 0.42, hMax, 2.0, 0.10);
  for (let tier = 0; tier < 4; tier++) {
    const sides = tier === 3 ? 7 : 8;
    const size = 5.85 - tier * 1.12;
    const height = 5.5 + tier * 4.12;
    const tip = Math.min(hMax, height + 6.95 + 0.24 * Math.cos(tier * 2.7));
    const rim = (i: number): [number, number, number, number, number, number] => {
      const k = i % sides;
      const seed = k * 19.99 + tier * 4.81;
      const angle = k * Math.PI * 2 / sides + tier * 1.08 + 0.15 * Math.sin(seed);
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const notch = k % 2;
      const radius = size * (1.04 - 0.34 * notch + 0.12 * Math.cos(seed * 0.68));
      const y = height + (notch - 0.5) * 2.05 + 0.66 * Math.sin(seed * 1.7);
      const ny = 0.41 + 0.20 * notch + 0.12 * Math.sin(seed * 1.1);
      const side = Math.sqrt(1 - ny * ny);
      return [dx * radius, y, dz * radius, dx * side, ny, dz * side];
    };
    for (let i = 0; i < sides; i++) {
      const left = rim(i), right = rim(i + 1);
      pushSmoothPropTri(b, ...left, 0, tip, 0, 0, 1, 0, ...right, 1, hMax);
      // Retain the distance from each bough tip for filtering at grazing angles.
      b.leafStyle[b.leafStyle.length - 2] = 1;
    }
  }
  return finalizePropGeometry(b);
}

/**
 * Desert Geology 1: Jagged, asymmetric stratified Navajo sandstone spire / monolith
 * with stepped bedding ledges and zero rotational chess-pawn symmetry.
 */
function createSandstoneSpireGeometry(): THREE.BufferGeometry {
  const b: RawMeshBuilder = { pos: [], norm: [], part: [], hFrac: [], leafStyle: [] };
  const hMax = 30;
  // Broad caprock rests on an eroded neck. Keep the summit low over
  // its last ring so distant outcrops read as towers from any heading.
  addIrregularProfile(b, 6, 0.5, hMax, 307, [
    [0, -5.0, 0, 7.4, 5.2, 0.32],
    [-0.2, 4.6, -0.2, 6.5, 4.8, 0.22],
    [-1.2, 10.8, 0.9, 3.8, 2.8, 0.23],
    [-1.4, 26.9, 0.5, 4.3, 3.1, 0.28],
    [-2.8, 28.6, 1.8, 0, 0, 0],
  ]);
  addIrregularProfile(b, 5, 0.5, hMax, 359, [
    [3.4, -3.5, 2.1, 5.2, 3.6, 0.32],
    [3.9, 14.7, 2.8, 2.3, 2.2, 0.32],
    [2.6, 18.3, 2.1, 0, 0, 0],
  ]);
  return finalizePropGeometry(b);
}

/**
 * Desert Geology 2: Broad wind-sculpted Navajo sandstone cliff-fin / hogback wall slab
 * with fractured asymmetric profile and stepped sedimentary caprock.
 */
function createSandstoneCliffFinGeometry(): THREE.BufferGeometry {
  const b: RawMeshBuilder = { pos: [], norm: [], part: [], hFrac: [], leafStyle: [] };
  const hMax = 24;
  // Offset the fractured rib along Z to break the end-on silhouette.
  addIrregularProfile(b, 6, 0.5, hMax, 409, [
    [0, -4.5, 0, 10.2, 3.4, 0.28],
    [-0.4, 5.2, 0.1, 9.1, 3.1, 0.19],
    [-2.3, 19.8, 0.8, 6.2, 2.0, 0.30],
    [-5.8, 23.2, 0.4, 0, 0, 0],
  ]);
  addIrregularProfile(b, 4, 0.5, hMax, 433, [
    [2.8, -4.0, -2.5, 5.2, 3.1, 0.31],
    [3.9, 9.2, -3.0, 3.8, 2.6, 0.23],
    [4.5, 12.6, -2.7, 0, 0, 0],
  ]);
  return finalizePropGeometry(b);
}

/**
 * Desert Geology 3: Clustered beveled sandstone / basalt talus boulders / scree outcrop
 * anchored naturally along canyon & mesa talus aprons (57 tris per cluster; -3 vs legacy 60).
 */
function createSandstoneTalusBoulderGeometry(): THREE.BufferGeometry {
  const b: RawMeshBuilder = { pos: [], norm: [], part: [], hFrac: [], leafStyle: [] };
  const hMax = 14;
  const rocks: Array<[number, number, number, number, number, number, number, number]> = [
    [0.0, 0.0, 0.0, 5.8, 4.2, 7.6, 503, 7],
    [4.8, -0.6, 2.6, 4.2, 3.4, 5.4, 521, 6],
    [-4.2, -0.4, -2.4, 3.8, 4.6, 5.8, 541, 6],
  ];
  for (const [rx, ry, rz, wx, wz, rh, sd, sides] of rocks) {
    addIrregularProfile(b, sides, 0.5, hMax, sd, [
      [rx, ry - 3.2, rz, wx * 1.15, wz * 1.15, 0.25],
      [rx + 0.3, ry + rh * 0.56, rz - 0.2, wx * 0.86, wz * 0.82, 0.20],
      [rx + 0.55, ry + rh * 0.78, rz - 0.32, 0, 0, 0],
    ]);
  }
  return finalizePropGeometry(b);
}

interface PropPlacement {
  x: number;
  y: number;
  z: number;
  scale: number;
  yaw: number;
  tintR: number;
  tintG: number;
  tintB: number;
  snowAmt: number;
  groundSun?: number;
}

function createPropInstancedMesh(
  baseGeo: THREE.BufferGeometry,
  placements: PropPlacement[],
  climate: ClimateConfig,
  valleyBaseY: number,
  isDeciduous: boolean,
  disposables: Array<{ dispose(): void }>,
  castShadow = true,
  stone?: TerrainVisualHandle['uniforms']
): { mesh: THREE.InstancedMesh; uniforms: Record<string, THREE.IUniform> } {
  const atlas = baseGeo.hasAttribute('uv') ? retainBranchAtlas() : undefined;
  if (atlas) disposables.push(atlas);
  const count = placements.length;
  const aTransform = new Float32Array(count * 4);
  const aMeta = new Float32Array(count * 4); // r, g, b tint + yaw
  const aExtra = new Float32Array(count * 3); // snow amount, sway phase, sun visibility at the root

  for (let i = 0; i < count; i++) {
    const p = placements[i];
    const i4 = i * 4;
    aTransform[i4] = p.x;
    aTransform[i4 + 1] = p.y;
    aTransform[i4 + 2] = p.z;
    aTransform[i4 + 3] = p.scale;

    aMeta[i4] = p.tintR;
    aMeta[i4 + 1] = p.tintG;
    aMeta[i4 + 2] = p.tintB;
    aMeta[i4 + 3] = p.yaw;

    aExtra[i * 3] = p.snowAmt;
    aExtra[i * 3 + 1] = (i * 0.6180339) % 6.283185;
    aExtra[i * 3 + 2] = p.groundSun ?? 1;
  }

  baseGeo.setAttribute('aTransform', new THREE.InstancedBufferAttribute(aTransform, 4));
  baseGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(aMeta, 4));
  baseGeo.setAttribute('aExtra', new THREE.InstancedBufferAttribute(aExtra, 3));

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uIsDeciduous: { value: isDeciduous ? 1.0 : 0.0 },
    ...(atlas && { uBranchAtlas: { value: atlas.texture } }),
    ...(stone && {
      uStoneColor: stone.uStoneColor, uStoneNormal: stone.uStoneNormal,
      uStoneParams: stone.uStoneParams, uStoneBalance: stone.uStoneBalance, uStoneResponse: stone.uStoneResponse,
    }),
    uPalm: { value: baseGeo.name === 'palm' ? 1.0 : 0.0 },
    uSunDir: { value: new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize() },
    uSunColor: { value: new THREE.Color(climate.sunColorHex) },
    uSkyZenith: { value: new THREE.Color(climate.skyZenithHex) },
    uSkyHorizon: { value: new THREE.Color(climate.skyHorizonHex) },
    uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
    uHazeDensity: { value: resolveHazeDensity(climate) },
    uValleyBaseY: { value: valleyBaseY },
    // The volcanic outcrops receive the same cool skylight as the crater.
    uGroundBounce: { value: climate.id === 'volcanic_caldera'
      ? new THREE.Color(0.39, 0.51, 0.62) : new THREE.Color(climate.groundBounceHex) },
    uDustFactor: { value: climate.dustIntensity },
    uHumidity: { value: climate.baseHumidity },
    uCloudDensity: { value: climate.cloudDensity },
    uCloudBaseY: { value: climate.cloudBaseY },
    uSunShadowMap: { value: getSafeDummyShadowMap() },
    uSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasSunShadow: { value: 0.0 },
    uShadowTapCount: { value: 9.0 },
    ...cloudShadowUniforms(resolveSharedCloudCells(climate)),
  };

  const mat = new THREE.ShaderMaterial({
    fog: false,
    defines: atlas ? { FROND_SPRAYS: 1 } : {},
    side: atlas ? THREE.DoubleSide : THREE.FrontSide,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aPart;
      attribute float aHFrac;
      attribute float aLeafStyle;
      attribute vec4 aTransform;
      attribute vec4 aMeta;
      attribute vec3 aExtra;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vRestPos;
      varying vec3 vWorldNormal;
      varying float vPart;
      varying float vHFrac;
      varying float vLeafStyle;
      #ifdef FROND_SPRAYS
        varying vec2 vFrond;
      #endif
      varying vec3 vTint;
      varying float vSnow;
      varying float vRootSun;

      void main() {
        float yaw = aMeta.w;
        float cy = cos(yaw);
        float sy = sin(yaw);

        vec3 lp = position * aTransform.w;
        vec3 rotP = vec3(
          lp.x * cy + lp.z * sy,
          lp.y,
          -lp.x * sy + lp.z * cy
        );
        vec3 rotN = normalize(vec3(
          normal.x * cy + normal.z * sy,
          normal.y,
          -normal.x * sy + normal.z * cy
        ));

        // Bend the trunk with its crown. The leaves sample their rest
        // coordinates so their pattern travels with them in the breeze.
        vec3 wp = aTransform.xyz + rotP;
        vRestPos = wp;
        if (aPart < 0.25 || aPart > 0.75) {
          float phase = aExtra.y + aTransform.x * 0.025 + aTransform.z * 0.018;
          float sway = sin(uTime * 1.38 + phase) * 0.34 * aHFrac * aHFrac;
          #ifdef FROND_SPRAYS
            sway += sin(uTime * 2.63 + phase + position.x * 0.53) * 0.17 * aLeafStyle * aLeafStyle;
          #endif
          wp.xz += vec2(1.0, 0.45) * (sway * aTransform.w);
        }
        vWorldPos = wp;
        vWorldNormal = rotN;
        vPart = aPart;
        vHFrac = aHFrac;
        vLeafStyle = aLeafStyle;
        #ifdef FROND_SPRAYS
          vFrond = uv;
        #endif
        vTint = aMeta.xyz;
        vSnow = aExtra.x;
        vRootSun = mix(aExtra.z, 1.0, smoothstep(0.0, 0.74, aHFrac));
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIsDeciduous;
      uniform float uPalm;
      #ifdef FROND_SPRAYS
        uniform sampler2D uBranchAtlas;
      #endif
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uCloudDensity;
      uniform float uCloudBaseY;
      uniform sampler2D uSunShadowMap;
      uniform mat4 uSunShadowMatrix;
      uniform float uHasSunShadow;
      uniform float uShadowTapCount;
      uniform vec4 uCloudCells[24];

      varying vec3 vWorldPos;
      varying vec3 vRestPos;
      varying vec3 vWorldNormal;
      varying float vPart;
      varying float vHFrac;
      varying float vLeafStyle;
      #ifdef FROND_SPRAYS
        varying vec2 vFrond;
      #endif
      varying vec3 vTint;
      varying float vSnow;
      varying float vRootSun;

      ${NOISE_GLSL}
      ${stone ? OUTCROP_GLSL : ''}
      ${SKY_SCATTER_GLSL}
      ${SUN_SHADOW_AND_CLOUD_CELLS_GLSL}
      ${AERIAL_FOG_GLSL}
      ${SUBSURFACE_SCATTER_GLSL}

      void main() {
        vec3 baseN = normalize(vWorldNormal);
        vec3 N = baseN;
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 viewDir = -toCam / max(distToCam, 0.001);

        vec3 albedo;
        float branchAO = 1.0;
        if (vPart < 0.25) {
          // Triplanar-safe furrowed vertical bark plates, root-collar AO, subtle lichen & close-up normal relief
          vec2 barkUV = abs(baseN.x) > abs(baseN.z) ? vRestPos.zy : vRestPos.xy;
          float barkPlate = ridgedNoise2(vec2(barkUV.x * 4.2, barkUV.y * 0.58));
          float barkFissure = ridgedNoise2(vec2(barkUV.x * 9.5 + barkPlate * 0.85, barkUV.y * 1.45));
          float barkGrain = fbm2Fast(vec2(barkUV.x * 2.2, barkUV.y * 1.25));
          float rootAO = smoothstep(0.0, 0.24, vHFrac);
          vec3 deepFurrow = vec3(0.068, 0.044, 0.028);
          vec3 warmPlate = vec3(0.30, 0.20, 0.125);
          albedo = mix(deepFurrow, warmPlate, clamp(barkPlate * 0.48 + barkFissure * 0.26 + barkGrain * 0.26, 0.0, 1.0));
          float lichenPatch = smoothstep(0.62, 0.84, barkGrain) * (1.0 - smoothstep(0.35, 0.72, barkPlate)) * (1.0 - vHFrac * 0.6);
          albedo = mix(albedo, vec3(0.18, 0.22, 0.15), lichenPatch * 0.34);
          albedo *= 0.58 + 0.42 * rootAO;
          if (uPalm > 0.5) {
            // Old leaf scars at uneven intervals around a coconut trunk.
            float scarY = vHFrac * 73.0 + barkGrain * 0.61 + barkPlate * 0.16;
            float scarFade = 1.0 - smoothstep(0.19, 0.65, fwidth(scarY));
            float collar = smoothstep(0.28, 0.48, abs(fract(scarY) - 0.5));
            albedo *= vec3(0.96, 0.98, 1.02) * (1.20 - 0.46 * collar * scarFade);
            albedo = mix(albedo, vec3(0.18, 0.17, 0.064), 0.56 * smoothstep(0.69, 0.81, vHFrac));
          } else if (uIsDeciduous > 0.5) {
            // Pale bark and mossy streaks on the older trunks.
            albedo *= vec3(0.79, 0.92, 1.06) * (0.93 + 0.18 * barkGrain);
            albedo = mix(albedo, vec3(0.13, 0.15, 0.072), 0.52 * lichenPatch);
          }
          float barkRelief = 1.0 - smoothstep(18.0, 62.0, distToCam);
          if (barkRelief > 0.01) {
            float bEps = 0.09;
            float hBx = ridgedNoise2(vec2((barkUV.x + bEps) * 4.2, barkUV.y * 0.58)) - barkPlate;
            float hBy = ridgedNoise2(vec2(barkUV.x * 4.2, (barkUV.y + bEps) * 0.58)) - barkPlate;
            vec3 barkTan = abs(baseN.x) > abs(baseN.z)
              ? vec3(0.0, -hBy, -hBx)
              : vec3(-hBx, -hBy, 0.0);
            N = normalize(baseN + barkTan * (1.85 * barkRelief) + vec3(barkFissure - 0.5, 0.0, barkGrain - 0.5) * (0.28 * barkRelief));
          }
        } else if (vPart < 0.75) {
          // Warped stratified Navajo sandstone spires, cliff-fins & talus boulders (NO sin(y) stripes!)
          float warp = fbm2Fast(vWorldPos.xz * 0.04) * 5.0;
          float bedding = fbm2Fast(vec2(vWorldPos.x * 0.03 + vWorldPos.z * 0.03, (vWorldPos.y + warp) * 0.18));
          float crag = ridgedNoise2(vec2(vWorldPos.x * 0.09 + vWorldPos.z * 0.09, vWorldPos.y * 0.14));
          vec3 darkLayer = vTint * vec3(0.68, 0.56, 0.52);
          vec3 buffLayer = vTint * vec3(1.18, 1.12, 1.04);
          albedo = mix(darkLayer, buffLayer, smoothstep(0.24, 0.80, bedding));
          albedo *= 0.86 + 0.26 * crag;
          ${stone ? 'weatherOutcrop(vRestPos, baseN, distToCam, bedding, albedo, N);' : ''}
        } else {
          #ifdef FROND_SPRAYS
            vec2 branch = texture2D(uBranchAtlas, vFrond).rg;
            // Mips preserve the coverage of fine pinnae. Use a taper where
            // the projected footprint reaches the boundary of a coarse mip.
            float crosswise = abs(vFrond.y * 4.0 - 3.0 + 2.0 * uIsDeciduous);
            float rim = smoothstep(0.55, 0.99, max(crosswise, abs(vLeafStyle * 2.0 - 1.0)));
            float footprint = max(fwidth(vFrond.y), fwidth(vFrond.x));
            float tiny = smoothstep(0.036, 0.23, footprint) * smoothstep(18.0, 78.0, distToCam);
            if (branch.g < 0.36 + 0.13 * rim - 0.19 * tiny) discard;

            float surface = branch.r / branch.g;
            float wood = 1.0 - smoothstep(0.12, 0.23, surface);
            float tip = vLeafStyle;
            float spruce = 1.0 - uPalm - uIsDeciduous;
            float pocket = vnoise3(vRestPos * 0.52);
            float lobe = (surface - 0.49) * (1.0 - wood);
            N = normalize(baseN + vec3(0.98 * lobe, pocket * 0.6 - 0.32, -0.86 * lobe));
            // Most skylight reaches the outer twigs and the young leader.
            // In the shaded interior the warm carotenoid colour recedes.
            branchAO = clamp(0.19 + tip * 0.39 + vHFrac * 0.28 + pocket * 0.25
              + 0.18 * lobe + baseN.y * 0.08, 0.22, 1.0);
            vec3 sunlit = mix(vec3(0.94, 0.65, 0.61), vec3(0.82, 0.56, 0.54), uPalm);
            sunlit = mix(sunlit, vec3(0.95, 0.72, 0.66), spruce);
            vec3 hue = mix(vec3(0.50, 0.44, 0.56), sunlit, smoothstep(0.26, 0.93, branchAO + lobe * 0.39));
            albedo = vTint * hue * (0.35 + lobe * 1.32 + 0.43 * pocket + 0.36 * tip);
            float dry = uPalm * (1.0 - smoothstep(0.58, 0.78, vHFrac)) * smoothstep(0.16, 0.86, tip);
            albedo = mix(albedo, vec3(0.16, 0.088, 0.036) * (0.8 + lobe), dry * 0.89);
            albedo = mix(albedo, vec3(0.14, 0.086, 0.047), wood);
            if (!gl_FrontFacing) albedo *= vec3(0.67, 0.74, 0.72);
          #else
            // Distant spruces retain the cheaper opaque whorls. Trim only
            // the outer fans, where even a small break affects the skyline.
            float whorl = 1.04 - 0.56 * smoothstep(0.22, 0.79, vLeafStyle);
            float pocket = fbm3Fast(vRestPos * 0.42);
            float rim = 1.0 - smoothstep(0.09, 0.50, abs(dot(vWorldNormal, viewDir)));
            float fringe = smoothstep(0.31, 0.73, pocket) * (0.37 + 0.35 * rim);
            if (vLeafStyle < fringe * (1.0 - smoothstep(135.0, 460.0, distToCam))) discard;
            branchAO = clamp(0.31 + pocket * 0.41 + 0.24 * vHFrac, 0.22, 1.0);
            albedo = vTint * vec3(0.51, 0.67, 0.76) * whorl * (0.62 + 0.42 * pocket);
          #endif
          // Preserve diffuse light under overlapping evergreen boughs,
          // including the branch roots where almost no direct sun reaches.
          float rawUnderCrown = branchAO;
          branchAO = mix(max(rawUnderCrown, 0.34), rawUnderCrown, uIsDeciduous);
          if (vSnow > 0.02) {
            float topSnow = smoothstep(0.18, 0.72, N.y) * smoothstep(0.32, 0.85, vHFrac) * vSnow;
            albedo = mix(albedo, vec3(0.92, 0.96, 1.0), topSnow * 0.86);
          }
        }

        float cloudShadow = evalSyncedCloudCellsShadow(vWorldPos.xz, vWorldPos.y, uSunDir, uTime, uCloudDensity, uCloudBaseY, uCloudCells);
        float sunShadow = evalSunShadowMap(uSunShadowMap, uSunShadowMatrix, uHasSunShadow, vWorldPos, N, uSunDir, distToCam, uShadowTapCount);
        float totalSunVis = cloudShadow * mix(0.24, 1.0, sunShadow) * vRootSun;
        float ndl = max(dot(N, uSunDir), 0.0);
        // Foliage crown warm wrap-lighting + physical chlorophyll back-scatter translucency modulated by branchAO
        float foliageWrap = mix(0.48, 0.36, uIsDeciduous);
        float wrapNdl = vPart > 0.75 ? max((dot(N, uSunDir) + foliageWrap) / (1.0 + foliageWrap), 0.0) : ndl;
        vec3 leafSSS = vPart > 0.75
          ? evalFoliageTranslucencySSS(N, -viewDir, uSunDir, albedo, uSunColor, mix(1.4, 0.32, vHFrac), vHFrac, branchAO, totalSunVis)
          : vec3(0.0);
        vec3 hemiFill = mix(uGroundBounce * 0.44, mix(uSkyHorizon, uSkyZenith, 0.44) * 0.68, N.y * 0.5 + 0.5);
        float isRockPart = step(0.25, vPart) * (1.0 - step(0.75, vPart));
        vec3 rockHemiFloor = max(hemiFill, mix(uGroundBounce, uSkyHorizon, 0.35) * 0.36 + vec3(0.055, 0.058, 0.070));
        float foliageHemiFloor = vPart > 0.75 ? mix(0.56, 0.44, uIsDeciduous) : 0.44;
        vec3 effectiveHemi = mix(hemiFill * (foliageHemiFloor + (1.0 - foliageHemiFloor) * vHFrac), rockHemiFloor * (0.68 + 0.32 * vHFrac), isRockPart);
        effectiveHemi += mix(uSkyHorizon, uGroundBounce, 0.28) * ((1.0 - vRootSun) * 0.18);
        if (vPart < 0.25) {
          // Cool fill from the exposed side of the bole gives the bark
          // relief even when all direct sunlight falls on the far side.
          effectiveHemi += mix(uSkyHorizon, vec3(0.42, 0.48, 0.52), 0.56) * (0.21 + uPalm * 0.14);
          wrapNdl *= 0.76;
        }
        float foliageSssGain = mix(0.68, 0.52, uIsDeciduous);
        vec3 lit = albedo * (effectiveHemi * mix(0.54, 1.0, branchAO) + uSunColor * (wrapNdl * 1.48 * mix(0.60, 1.0, branchAO) * totalSunVis)) + leafSSS * foliageSssGain;

        // Height-stratified volumetric aerial fog matching terrain & water (onset > 420m)
        float aerialDensity = uHazeDensity * (0.68 + 0.32 * (1.0 - uDustFactor * 0.55));
        vec3 skyHaze = evalRayleighMieSky(
          vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
        vec3 col = evalAerialVolumetricFog(
          min(lit, vec3(0.92)),
          cameraPosition,
          vWorldPos,
          uSunDir,
          uSunColor,
          midAerialTint,
          skyHaze,
          aerialDensity,
          uValleyBaseY,
          115.0,
          420.0,
          cloudShadow,
          uDustFactor,
          0.78
        );
        col = min(col, vec3(1.02));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  if (atlas) {
    // Three derives its depth material from the color pass' alpha map.
    // Feeding it the same mask lets sunlight pass through the leaves.
    Object.assign(mat, { alphaMap: atlas.texture });
    mat.alphaTest = 0.36;
  }
  disposables.push(baseGeo, mat);
  const mesh = new THREE.InstancedMesh(baseGeo, mat, count);
  disposables.push(mesh);
  mesh.frustumCulled = false;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  mesh.renderOrder = 0;

  // Populate real world instanceMatrix so Three.js WebGLShadowMap casts crisp sun shadows
  // from every instanced pine, rainforest tree, palm, and sandstone spire!
  const instMat = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const p = placements[i];
    const cy = Math.cos(p.yaw);
    const sy = Math.sin(p.yaw);
    const s = p.scale;
    instMat.set(
      cy * s, 0, sy * s, p.x,
      0,      s, 0,      p.y,
      -sy * s, 0, cy * s, p.z,
      0,      0, 0,      1
    );
    mesh.setMatrixAt(i, instMat);
  }
  mesh.instanceMatrix.needsUpdate = true;
  // The shadow matrix matches the shader transform. Bound each spatial
  // batch once and reserve enough room for the displaced canopy.
  mesh.computeBoundingSphere();
  if (mesh.boundingSphere) {
    let maxScale = 1;
    for (const placement of placements) maxScale = Math.max(maxScale, placement.scale);
    mesh.boundingSphere.radius += maxScale * 0.65;
    mesh.frustumCulled = true;
  }
  return { mesh, uniforms };
}

export function placeBiomeProps(
  terrain: TerrainField,
  climate: ClimateConfig,
  rings: CalibrationRing[]
) {
  return finishSampling(biomeSteps(terrain, climate, rings));
}

export function* biomeSteps(
  terrain: TerrainField,
  climate: ClimateConfig,
  rings: CalibrationRing[]
) {
  const cfg = terrain.config;
  if (cfg.maxRelief <= 0.001) return null;

  const waterY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  const safeHalfW = Math.min(72, Math.max(54, cfg.safeCorridorWidth * 0.28));

  const pines: PropPlacement[] = [];
  const jungleEmergents: PropPlacement[] = [];
  const jungleMidstory: PropPlacement[] = [];
  const palms: PropPlacement[] = [];
  const sandstoneSpires: PropPlacement[] = [];
  const sandstoneFins: PropPlacement[] = [];
  const sandstoneTalus: PropPlacement[] = [];

  let rng = ((cfg.seed | 0) * 2654435761 + 19790711) >>> 0;
  const nextRand = (): number => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  const landmarks = terrain.placeLandmarksForBiome();
  const waterfalls = terrain.placeWaterfallsForBiome();

  const isGateBlocked3D = (x: number, y: number, z: number): boolean => {
    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i];
      const dx = x - ring.pos.x;
      const dz = z - ring.pos.z;
      const clr = ring.radius + 44;
      if (dx * dx + dz * dz < clr * clr && Math.abs(y + 14 - ring.pos.y) < ring.radius + 36) {
        return true;
      }
    }
    return false;
  };

  /**
   * Keep wide open fly-through clearances around every natural arch (karst_bridge, ice_arch,
   * sea_arch, desert_arch), architectural landmark footprint, and plunging cliff waterfall!
   */
  const isLandmarkOrWaterfallBlocked = (x: number, z: number): boolean => {
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i];
      const dx = x - lm.pos.x;
      const dz = z - lm.pos.z;
      if (
        lm.kind === 'ice_arch' ||
        lm.kind === 'karst_bridge' ||
        lm.kind === 'sea_arch' ||
        lm.kind === 'desert_arch'
      ) {
        const cy = Math.cos(lm.yaw);
        const sy = Math.sin(lm.yaw);
        const localX = dx * cy - dz * sy;
        const localZ = dx * sy + dz * cy;
        // Wide open fly-through lane straight through the arch aperture
        const corridorHalfW = lm.span * 0.54;
        const corridorHalfLen = Math.max(82, lm.span * 0.66);
        if (Math.abs(localX) < corridorHalfW && Math.abs(localZ) < corridorHalfLen) {
          return true;
        }
        // Keep immediate stone pier footings clean
        const dFoot = Math.hypot(Math.abs(localX) - lm.span * 0.5, localZ);
        if (dFoot < 24) return true;
      } else {
        const padR = lm.kind === 'solar_array' ? Math.max(84, lm.span * 1.68) : lm.span * 1.35 + 14;
        if (dx * dx + dz * dz < padR * padR) {
          return true;
        }
      }
    }
    for (let i = 0; i < waterfalls.length; i++) {
      const wf = waterfalls[i];
      const dx = x - wf.topPos.x;
      const dz = z - wf.topPos.z;
      const along = dx * wf.facingDir.x + dz * wf.facingDir.z;
      const lat = Math.abs(dx * -wf.facingDir.z + dz * wf.facingDir.x);
      if (lat < wf.width * 0.72 + 18 && along > -22 && along < 58) {
        return true;
      }
    }
    return false;
  };

  // Dedicated Organic Clustered Oasis Palm Groves & Riverbank Date Scrub for Sahara-Prime & Grand Traverse!
  // Replaces rigid soldier-rows with natural staggered sandy point-bar groves + varied heights (0.48..1.48) + scrub!
  if ((cfg.biome === 'hyperion_trench' || cfg.biome === 'orrery_lab') && waterY > -900) {
    const pushOasisPalmAndScrub = (x: number, h: number, pz: number, aboveWater: number, scrubOk: boolean): void => {
      // Wide natural size variation: young low date shoots (0.44) through lush mid palms up to towering mature date palms (1.82)
      const sc = 0.44 + Math.pow(nextRand(), 0.82) * 1.38;
      const shade = 0.70 + nextRand() * 0.46;
      palms.push({
        x,
        y: h,
        z: pz,
        scale: sc,
        yaw: nextRand() * Math.PI * 2,
        tintR: (0.11 + nextRand() * 0.12) * shade,
        tintG: (0.33 + nextRand() * 0.18) * shade,
        tintB: (0.08 + nextRand() * 0.06) * shade,
        snowAmt: 0,
      });
      // Tuck low lush riverbank / oasis-shore date-scrub & reed clusters around grove bases!
      if (scrubOk && nextRand() < 0.82 && aboveWater < 11.5) {
        const sx = x + (nextRand() - 0.5) * 8.5;
        const sz = pz + (nextRand() - 0.5) * 8.5;
        const sh = terrain.heightAt(sx, sz);
        if (sh - waterY >= 0.4 && 1 - terrain.normalAt(sx, sz).y <= 0.32) {
          jungleMidstory.push({
            x: sx,
            y: sh - 3.4,
            z: sz,
            scale: 0.28 + nextRand() * 0.28,
            yaw: nextRand() * Math.PI * 2,
            tintR: (0.09 + nextRand() * 0.04) * shade,
            tintG: (0.29 + nextRand() * 0.09) * shade,
            tintB: (0.08 + nextRand() * 0.03) * shade,
            snowAmt: 0,
          });
        }
      }
    };

    for (let z = -1520; z <= 1180; z += 44) {
      yield;
      for (const side of [-1, 1]) {
        // Organic grove probability creates natural alternating sandy point-bars & dense lush palm oases!
        if (nextRand() < 0.24) continue;
        const groveCenterZ = z + (nextRand() - 0.5) * 32;
        const groveRiverX = terrain.riverCenterX(groveCenterZ);
        const groveLat = 20 + nextRand() * 24;
        const groveCenterX = groveRiverX + side * groveLat;
        const groveCount = 3 + Math.floor(nextRand() * 6); // 3..8 trees clustered organically

        for (let k = 0; k < groveCount; k++) {
          const ang = nextRand() * Math.PI * 2;
          const rad = Math.sqrt(nextRand()) * 20;
          const x = groveCenterX + Math.cos(ang) * rad;
          const pz = groveCenterZ + Math.sin(ang) * rad;
          const bw = terrain.biomeWeightsAt(x, pz);
          if (bw.desert < 0.24) continue;
          if (terrain.saltPlayaMaskAt(x, pz) > 0.22) continue;
          const h = terrain.heightAt(x, pz);
          const aboveWater = h - waterY;
          if (aboveWater < 0.7 || aboveWater > 24) continue;
          const rm = terrain.riverMaskAt(x, pz);
          if (rm > 0.50) continue;
          const n = terrain.normalAt(x, pz);
          if (1 - n.y > 0.44) continue;
          if (isGateBlocked3D(x, h, pz) || isLandmarkOrWaterfallBlocked(x, pz)) continue;
          pushOasisPalmAndScrub(x, h, pz, aboveWater, k < 2);
        }
      }
    }

    // Dedicated 360° Rich Organic Date-Palm Groves & Emerald Scrub Encircling Sahara-Prime's
    // Sculpted Organic Cove Artesian Spring Oasis Caldera (center ~(-120, -420))!
    if (cfg.biome === 'hyperion_trench') {
      const oasisCx = -120;
      const oasisCz = -420;
      const sectorCount = 46;
      for (let s = 0; s < sectorCount; s++) {
        yield;
        // Leave occasional inviting sandy beach coves around the emerald spring shoreline
        if (nextRand() < 0.10) continue;
        const baseAng = (s / sectorCount) * Math.PI * 2 + (nextRand() - 0.5) * 0.11;
        const dirX = Math.cos(baseAng);
        const dirZ = Math.sin(baseAng);
        const tanX = -dirZ;
        const tanZ = dirX;

        // March outward across the full organic cove radius range [82..265m] to locate the exact water's-edge shoreline
        let shoreR = -1;
        let sawWater = false;
        for (let r = 82; r <= 265; r += 3) {
          const sx = oasisCx + dirX * r;
          const sz = oasisCz + dirZ * r;
          const sh = terrain.heightAt(sx, sz);
          const sAbove = sh - waterY;
          if (sAbove < 0.6) {
            sawWater = true;
            continue;
          }
          const sn = terrain.normalAt(sx, sz);
          if ((sawWater || r >= 120) && sAbove >= 0.85 && sAbove <= 18.0 && 1 - sn.y <= 0.46) {
            shoreR = r;
            break;
          }
        }
        if (shoreR < 0) continue;

        const groveCount = 7 + Math.floor(nextRand() * 7); // 7..13 lush varied-height date palms per organic cove grove
        for (let k = 0; k < groveCount; k++) {
          const radBack = shoreR + 1.0 + Math.pow(nextRand(), 0.92) * 34.0;
          const tangJitter = (nextRand() - 0.5) * 28.0;
          const x = oasisCx + dirX * radBack + tanX * tangJitter;
          const pz = oasisCz + dirZ * radBack + tanZ * tangJitter;
          if (terrain.saltPlayaMaskAt(x, pz) > 0.22) continue;
          const h = terrain.heightAt(x, pz);
          const aboveWater = h - waterY;
          if (aboveWater < 0.8 || aboveWater > 23.0) continue;
          const n = terrain.normalAt(x, pz);
          if (1 - n.y > 0.46) continue;
          if (isGateBlocked3D(x, h, pz) || isLandmarkOrWaterfallBlocked(x, pz)) continue;
          pushOasisPalmAndScrub(x, h, pz, aboveWater, k < 5);
        }
      }
    }
  }

  // Lush Unbroken Jungle Canopy on Calypso-4 & Gaia-79 (capped at 4,200 smooth-normal rainforest trees
  // with wider overlapping crowns so WebGL2 stays well within triangle budget across main+mirror+shadow!)
  const biomeStr = cfg.biome as string;
  const isVolcanicBiome = biomeStr === 'obsidian_caldera';
  const isPolarFjordBiome = biomeStr === 'aurora_fjord';
  const isOrionRidgeBiome = biomeStr === 'orion_ridge';
  const isJungleWorld = biomeStr === 'calypso_canyon' || biomeStr === 'orrery_lab';
  const gridStep =
    biomeStr === 'calypso_canyon'
      ? 50
      : biomeStr === 'orrery_lab'
        ? 43
        : biomeStr === 'aurelia_mesa'
          ? 22
          : biomeStr === 'saturnia_spires'
            ? 24
            : isOrionRidgeBiome
              ? 30
              : isPolarFjordBiome
                ? 36
                : isVolcanicBiome
                  ? 52
                  : 44;
  const halfSpan = 1520;
  const maxJungleCount = isJungleWorld
    ? 4200
    : isVolcanicBiome || isPolarFjordBiome || isOrionRidgeBiome
      ? 0
      : 1200;
  const maxOtherCount = isJungleWorld
    ? 1850
    : isVolcanicBiome
      ? 680
      : isPolarFjordBiome
        ? 1150
        : isOrionRidgeBiome
          ? 1280
          : 2500;
  let jungleCount = 0;
  let otherCount = 0;

  // Strict rainforest/Tepui slope cap (steep <= 0.26) + 9m footprint probe (±4.2m max height delta)
  // plus elevated cliff-rim abyss guard so ZERO trees ever hang off sheer Tepui basalt walls!
  const JUNGLE_MAX_STEEP = 0.26;
  const JUNGLE_FOOTPRINT_R = 9.0;
  const JUNGLE_FOOTPRINT_DIAG = 6.4;
  const JUNGLE_FOOTPRINT_MAX_DH = 4.2;
  const hasFlatJungleFootprint = (tx: number, th: number, tz: number): boolean => {
    const n = terrain.normalAt(tx, tz);
    if (1 - n.y > JUNGLE_MAX_STEEP) return false;
    const r = JUNGLE_FOOTPRINT_R;
    // 4 cardinal footprint probes (±9m, 0) & (0, ±9m) must stay within ±4.2m of trunk base
    if (Math.abs(terrain.heightAt(tx + r, tz) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    if (Math.abs(terrain.heightAt(tx - r, tz) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    if (Math.abs(terrain.heightAt(tx, tz + r) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    if (Math.abs(terrain.heightAt(tx, tz - r) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    // 4 diagonal 9m-radius corner probes prevent hanging off 45° cliff corners
    const d = JUNGLE_FOOTPRINT_DIAG;
    if (Math.abs(terrain.heightAt(tx + d, tz + d) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    if (Math.abs(terrain.heightAt(tx - d, tz + d) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    if (Math.abs(terrain.heightAt(tx + d, tz - d) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    if (Math.abs(terrain.heightAt(tx - d, tz - d) - th) > JUNGLE_FOOTPRINT_MAX_DH) return false;
    // Elevated cliff-rim canopy overhang guard: ensure wide crowns on Tepui mesas never cantilever over vertical drops!
    if (waterY > -900 && th > waterY + 38) {
      const rRim = 15.0;
      if (th - terrain.heightAt(tx + rRim, tz) > 15.0) return false;
      if (th - terrain.heightAt(tx - rRim, tz) > 15.0) return false;
      if (th - terrain.heightAt(tx, tz + rRim) > 15.0) return false;
      if (th - terrain.heightAt(tx, tz - rRim) > 15.0) return false;
    }
    return true;
  };

  const pushJungleTree = (tx: number, th: number, tz: number, emergentBias: number, scaleMult = 1.0): void => {
    if (jungleCount >= maxJungleCount) return;
    // Every rainforest tree on every path (delta islands, grid, companions, ocean-world inland) must pass the guard.
    if (!hasFlatJungleFootprint(tx, th, tz)) return;
    const isEmergent = nextRand() < emergentBias;
    const shade = 0.72 + nextRand() * 0.46;
    // Rich living rainforest canopy palette: deep shadow emerald -> vibrant viridian -> warm sunlit lime-olive
    const huePick = nextRand();
    let r: number;
    let g: number;
    let b: number;
    if (huePick < 0.36) {
      // Deep shaded rainforest emerald
      r = 0.048 * shade;
      g = (0.20 + nextRand() * 0.09) * shade;
      b = (0.068 + nextRand() * 0.045) * shade;
    } else if (huePick < 0.74) {
      // Lush mid-story tropical viridian
      r = (0.095 + nextRand() * 0.055) * shade;
      g = (0.31 + nextRand() * 0.11) * shade;
      b = (0.088 + nextRand() * 0.055) * shade;
    } else if (huePick < 0.94) {
      // Sun-kissed golden-olive emergent crown
      r = (0.18 + nextRand() * 0.07) * shade;
      g = (0.39 + nextRand() * 0.10) * shade;
      b = (0.095 + nextRand() * 0.05) * shade;
    } else {
      // Subtle warm amber-bronze tropical flowering canopy accent
      r = (0.28 + nextRand() * 0.07) * shade;
      g = (0.33 + nextRand() * 0.08) * shade;
      b = (0.095 + nextRand() * 0.04) * shade;
    }

    // Widely staggered trunk heights & root-sink offsets create natural undulating Amazonian / Roraima jungle curtains!
    const rootSink = isEmergent ? 0.8 + nextRand() * 3.4 : 1.0 + nextRand() * 3.2;
    const jungleCrownScale =
      biomeStr === 'calypso_canyon' ? 1.38 : isJungleWorld ? 1.18 : 1.0;
    const placement: PropPlacement = {
      x: tx,
      y: th - rootSink,
      z: tz,
      scale: (isEmergent ? 0.78 + Math.pow(nextRand(), 0.90) * 0.88 : 0.72 + nextRand() * 0.78) * scaleMult * jungleCrownScale,
      yaw: nextRand() * Math.PI * 2,
      tintR: r,
      tintG: g,
      tintB: b,
      snowAmt: 0,
    };
    if (isEmergent) {
      jungleEmergents.push(placement);
    } else {
      jungleMidstory.push(placement);
    }
    jungleCount++;
  };

  // Dedicated Fine-Resolution Braided Delta Island Rainforest Canopy Pass for Calypso-4!
  // Blankets every emergent flooded delta island & shoreline bench with lush smooth-normal tropical canopy
  // while keeping wide fly-through corridors clear around karst_bridge arches and tepui waterfalls!
  // Uses exact physical height above water (`aboveWater >= 1.6m`) so braided islands inside the wide
  // flooded basin get rich foliage even where riverMaskAt remains high!
  if (cfg.biome === 'calypso_canyon' && waterY > -900) {
    for (let z = -1020; z <= 240; z += 14) {
      yield;
      const rCx = terrain.riverCenterX(z);
      for (let lat = -220; lat <= 220; lat += 14) {
        if (jungleCount >= maxJungleCount) break;
        const x = rCx + lat + (nextRand() - 0.5) * 11;
        const pz = z + (nextRand() - 0.5) * 11;
        const h = terrain.heightAt(x, pz);
        const aboveWater = h - waterY;
        // Strictly target dry emergent braided delta islands & mossy lower benches (+1.6m..+36m above water)
        if (aboveWater < 1.6 || aboveWater > 36.0) continue;
        const n = terrain.normalAt(x, pz);
        if (1 - n.y > JUNGLE_MAX_STEEP) continue;
        if (isGateBlocked3D(x, h, pz) || isLandmarkOrWaterfallBlocked(x, pz)) continue;
        pushJungleTree(x, h, pz, 0.24, 0.84);
      }
    }
  }

  // Focus dense rainforest coverage directly over the active flight basin (z = +280..-1580, x = -1120..+1120)
  // so 100% of BOTH foreground & horizon Roraima Tepui summits & delta rims are blanketed before far-field fill!
  const zMinScan = cfg.biome === 'calypso_canyon' ? -1580 : TERRAIN_CENTER_Z - halfSpan;
  const zMaxScan = cfg.biome === 'calypso_canyon' ? 280 : TERRAIN_CENTER_Z + halfSpan;
  const xMinScan = cfg.biome === 'calypso_canyon' ? -1120 : TERRAIN_CENTER_X - halfSpan;
  const xMaxScan = cfg.biome === 'calypso_canyon' ? 1120 : TERRAIN_CENTER_X + halfSpan;

  for (let gz = zMaxScan; gz >= zMinScan; gz -= gridStep) {
    yield;
    for (let gx = xMinScan; gx <= xMaxScan; gx += gridStep) {
      if (jungleCount >= maxJungleCount && otherCount >= maxOtherCount) break;

      const x = gx + (nextRand() - 0.5) * gridStep * 0.92;
      const z = gz + (nextRand() - 0.5) * gridStep * 0.92;

      const h = terrain.heightAt(x, z);
      const riverMask = terrain.riverMaskAt(x, z);
      const aboveWater = waterY > -900 ? h - waterY : 999;

      // Strictly on dry land & outside submerged river channel center!
      // On calypso_canyon, dry emergent delta islands & karst spires rise directly out of the basin (`aboveWater >= 2.0m`).
      if (aboveWater < 2.0 || (cfg.biome !== 'calypso_canyon' && riverMask > 0.36)) continue;

      // Only clear trees from the immediate low launch channel (NOT elevated Tepui plateau crowns or delta islands!)
      // Gate & landmark clearances are enforced in true 3D by isGateBlocked3D & isLandmarkOrWaterfallBlocked!
      const isLowRiverbankOrOasis = waterY > -900 && h < waterY + 28;
      const isHighJungleRim = cfg.biome === 'calypso_canyon' && h >= waterY + 26;
      if (
        !isLowRiverbankOrOasis &&
        !isHighJungleRim &&
        Math.abs(x - cfg.safeCorridorCenterX) < safeHalfW * 0.65 &&
        z > -1350 &&
        z < 320
      ) {
        continue;
      }

      if (isGateBlocked3D(x, h, z) || isLandmarkOrWaterfallBlocked(x, z)) continue;

      const n = terrain.normalAt(x, z);
      const steep = 1 - n.y;
      if (steep > 0.60) continue;

      const yaw = nextRand() * Math.PI * 2;

      if (isVolcanicBiome) {
        if (otherCount >= maxOtherCount) continue;
        // Minimal charred basalt boulders & obsidian spires (zero palm trees or lush pines!)
        if (aboveWater < 2.5 || steep > 0.56 || nextRand() > 0.44) continue;
        const shade = 0.72 + nextRand() * 0.42;
        const placement: PropPlacement = {
          x,
          y: h,
          z,
          scale: 0.62 + nextRand() * 1.15,
          yaw,
          tintR: 0.064 * shade,
          tintG: 0.084 * shade,
          tintB: 0.138 * shade,
          snowAmt: 0,
        };
        if (steep > 0.24 && nextRand() < 0.42) {
          sandstoneSpires.push(placement);
        } else {
          sandstoneTalus.push(placement);
        }
        otherCount++;
        continue;
      }

      if (isPolarFjordBiome) {
        if (otherCount >= maxOtherCount) continue;
        // Frosty alpine pines ONLY on snow-covered fjord flanks — NEVER on flat tabular icebergs (aboveWater < 40 & flat) or sheer cliffs!
        const onFjordFlank = aboveWater >= 32 && h <= 128 && steep >= 0.08 && steep <= 0.34;
        if (!onFjordFlank || nextRand() > 0.62) continue;
        const shade = 0.76 + nextRand() * 0.32;
        pines.push({
          x,
          y: h,
          z,
          scale: 0.64 + nextRand() * 0.66,
          yaw,
          tintR: 0.08 * shade,
          tintG: (0.19 + nextRand() * 0.06) * shade,
          tintB: (0.14 + nextRand() * 0.05) * shade,
          snowAmt: 0.88 + nextRand() * 0.12,
        });
        otherCount++;
        continue;
      }

      if (isOrionRidgeBiome) {
        if (otherCount >= maxOtherCount) continue;
        // Sparse frost-rimmed twilight pines on lower slate shelves & cool blue-slate granite talus/spires
        if (aboveWater >= 4.0 && h <= 118 && steep <= 0.30 && nextRand() < 0.42) {
          const shade = 0.74 + nextRand() * 0.30;
          pines.push({
            x,
            y: h,
            z,
            scale: 0.56 + nextRand() * 0.58,
            yaw,
            tintR: 0.09 * shade,
            tintG: (0.14 + nextRand() * 0.04) * shade,
            tintB: (0.21 + nextRand() * 0.06) * shade,
            snowAmt: 0.62 + smoothstep(72, 118, h) * 0.36,
          });
          otherCount++;
          continue;
        }
        if (aboveWater >= 2.0 && steep <= 0.54 && nextRand() < 0.38) {
          const shade = 0.72 + nextRand() * 0.38;
          const placement: PropPlacement = {
            x,
            y: h,
            z,
            scale: 0.58 + nextRand() * 1.05,
            yaw,
            tintR: 0.18 * shade,
            tintG: 0.22 * shade,
            tintB: 0.32 * shade,
            snowAmt: smoothstep(105, 165, h) * 0.58,
          };
          if (steep > 0.26 && nextRand() < 0.45) {
            sandstoneSpires.push(placement);
          } else {
            sandstoneTalus.push(placement);
          }
          otherCount++;
        }
        continue;
      }

      const bw = terrain.biomeWeightsAt(x, z);
      const rPick = nextRand();
      let pick: 'alpine' | 'jungle' | 'desert' | 'ocean';
      if (rPick < bw.alpine) pick = 'alpine';
      else if (rPick < bw.alpine + bw.jungle) pick = 'jungle';
      else if (rPick < bw.alpine + bw.jungle + bw.desert) pick = 'desert';
      else pick = 'ocean';

      if (pick === 'jungle') {
        if (jungleCount >= maxJungleCount) continue;
        // Blanket flat-topped Roraima Tepui mesa summits (up to h <= 310m) & braided delta islands seamlessly!
        if (h > 310 || aboveWater < 2.0 || steep > JUNGLE_MAX_STEEP) continue;
        if (!hasFlatJungleFootprint(x, h, z)) continue;
        const isTepuiCrown = cfg.biome === 'calypso_canyon' && h >= 135 && steep <= 0.18;
        pushJungleTree(x, h, z, isTepuiCrown ? 0.38 : 0.32);

        // Interlocking dense canopy companions blanket BOTH foreground & horizon Tepui summits & canyon rims!
        const companionTarget = isTepuiCrown
          ? 2
          : cfg.biome === 'calypso_canyon'
            ? 1
            : cfg.biome === 'orrery_lab'
              ? 1
              : 1;
        for (let c = 0; c < companionTarget && jungleCount < maxJungleCount; c++) {
          if (cfg.biome === 'calypso_canyon' && !isTepuiCrown && nextRand() > 0.62) continue;
          const ang = nextRand() * Math.PI * 2;
          const dist = 10 + nextRand() * 14;
          const cx = x + Math.cos(ang) * dist;
          const cz = z + Math.sin(ang) * dist;
          const ch = terrain.heightAt(cx, cz);
          const cAbove = waterY > -900 ? ch - waterY : 999;
          if (cAbove < 2.0 || ch > 310 || (cfg.biome !== 'calypso_canyon' && terrain.riverMaskAt(cx, cz) > 0.34)) continue;
          const cn = terrain.normalAt(cx, cz);
          if (1 - cn.y > JUNGLE_MAX_STEEP) continue;
          if (isGateBlocked3D(cx, ch, cz) || isLandmarkOrWaterfallBlocked(cx, cz)) continue;
          pushJungleTree(cx, ch, cz, 0.22);
        }
      } else if (pick === 'alpine') {
        if (otherCount >= maxOtherCount) continue;
        // Strictly keep alpine spruce conifers below the glacial snowline (h < 120m) & off sheer cliff faces!
        if (h > 120 || aboveWater < 3.0 || steep > 0.34) continue;
        const grove = Math.sin(x * 0.008) * Math.cos(z * 0.009);
        if (nextRand() > 0.72 + grove * 0.22) continue;
        const sc = 0.68 + nextRand() * 0.72;
        const shade = 0.74 + nextRand() * 0.38;
        const snowAmt = smoothstep(88, 120, h) * 0.72;
        pines.push({
          x,
          y: h,
          z,
          scale: sc,
          yaw,
          tintR: 0.09 * shade,
          tintG: (0.22 + nextRand() * 0.08) * shade,
          tintB: (0.11 + nextRand() * 0.05) * shade,
          snowAmt,
        });
        otherCount++;
        // Cluster natural lower-valley alpine spruce groves so trees read as forests, never lone cones!
        if (h < 104 && otherCount < maxOtherCount && nextRand() < 0.58) {
          const ang = nextRand() * Math.PI * 2;
          const dist = 7 + nextRand() * 11;
          const cx = x + Math.cos(ang) * dist;
          const cz = z + Math.sin(ang) * dist;
          const ch = terrain.heightAt(cx, cz);
          const cAbove = waterY > -900 ? ch - waterY : 999;
          const cn = terrain.normalAt(cx, cz);
          if (
            ch <= 116 &&
            cAbove >= 3.0 &&
            1 - cn.y <= 0.34 &&
            terrain.riverMaskAt(cx, cz) <= 0.36 &&
            !isGateBlocked3D(cx, ch, cz) &&
            !isLandmarkOrWaterfallBlocked(cx, cz)
          ) {
            pines.push({
              x: cx,
              y: ch,
              z: cz,
              scale: 0.60 + nextRand() * 0.65,
              yaw: nextRand() * Math.PI * 2,
              tintR: 0.085 * shade,
              tintG: (0.21 + nextRand() * 0.08) * shade,
              tintB: (0.11 + nextRand() * 0.05) * shade,
              snowAmt: smoothstep(88, 120, ch) * 0.72,
            });
            otherCount++;
          }
        }
      } else if (pick === 'ocean') {
        if (otherCount >= maxOtherCount) continue;
        if (h > 148 || aboveWater < 2.0 || steep > 0.34) continue;
        const nearCoast = aboveWater < 36;
        if (!nearCoast && nextRand() > 0.52) {
          pushJungleTree(x, h, z, 0.20);
        } else {
          const sc = 0.78 + nextRand() * 0.68;
          const shade = 0.85 + nextRand() * 0.32;
          palms.push({
            x,
            y: h,
            z,
            scale: sc,
            yaw,
            tintR: 0.17 * shade,
            tintG: 0.44 * shade,
            tintB: 0.13 * shade,
            snowAmt: 0,
          });
          otherCount++;
        }
      } else {
        if (otherCount >= maxOtherCount) continue;
        // Keep the mirror-flat Bonneville Salt Playa completely unobstructed!
        if (terrain.saltPlayaMaskAt(x, z) > 0.18) continue;
        // Arid Desert: lush oasis palms along riverbanks; jagged sandstone spires/fins/talus STRICTLY on rocky mesa rims & canyon talus slopes!
        const isOasisEdge = riverMask > 0.06 && aboveWater < 24 && steep < 0.42;
        if (isOasisEdge) {
          const sc = 0.74 + nextRand() * 0.56;
          palms.push({
            x,
            y: h,
            z,
            scale: sc,
            yaw,
            tintR: 0.16,
            tintG: 0.42,
            tintB: 0.13,
            snowAmt: 0,
          });
          otherCount++;
        } else {
          // STRICT geological placement: ONLY rocky mesa rims or canyon talus slopes — NEVER open sand dunes!
          const isMesaRim = h > 92 && steep > 0.14 && steep < 0.58;
          const isRockyTalusSlope = steep > 0.25 && steep < 0.58 && aboveWater > 10;
          if (!isMesaRim && !isRockyTalusSlope) continue;
          if (nextRand() > 0.42) continue;

          const warm = 0.80 + nextRand() * 0.36;
          const geoPick = nextRand();
          const placement: PropPlacement = {
            x,
            y: h,
            z,
            scale: 0.70 + nextRand() * 1.15,
            yaw,
            tintR: 0.66 * warm,
            tintG: 0.32 * warm,
            tintB: 0.17 * warm,
            snowAmt: 0,
          };
          if (geoPick < 0.34) {
            sandstoneSpires.push(placement);
          } else if (geoPick < 0.66) {
            sandstoneFins.push(placement);
          } else {
            sandstoneTalus.push(placement);
          }
          otherCount++;
        }
      }
    }
  }
  // Prune only after the seeded pass so removing a tree from a landing
  // leaves the surrounding forest stable. Include the side-lane geometry.
  const clearsCourse = courseClearance(terrain);
  const stands = [
    [pines, 6.1], [palms, 5.0], [jungleEmergents, 15.4], [jungleMidstory, 12.1],
    [sandstoneSpires, 9.2], [sandstoneFins, 8.6], [sandstoneTalus, 8.4],
  ] as const;
  function thin(clear: typeof clearsCourse) {
    for (const [batch, footprint] of stands) {
      let keep = 0;
      for (const p of batch) {
        if (clear(p.x, p.z, footprint * p.scale)) batch[keep++] = p;
      }
      batch.length = keep;
    }
  }
  thin(clearsCourse);

  // A small number of younger trees sprout in the lee of older stands.
  // Clusters differ in both size and value even on a level tropical shelf.
  if (biomeStr === 'aurelia_mesa' || biomeStr === 'saturnia_spires') {
    const coastal = biomeStr === 'saturnia_spires';
    const forest = coastal ? palms : pines;
    const route = getBiomeParkourAnchors(cfg.biome);
    const adults = forest.length;
    const allowance = coastal ? 10 : 14;
    for (let i = 0; i < adults; i++) {
      const p = forest[i];
      const hue = nextRand();
      const vigour = nextRand();
      if (coastal) {
        p.scale *= 0.63 + vigour * 0.37;
        p.tintR *= 0.53 + hue * 0.49;
        p.tintG *= 0.63 + hue * 0.18;
        p.tintB *= 0.81 + (1 - hue) * 0.17;
      } else {
        const treeline = 91 + 16 * Math.sin(0.034 * p.x + 0.018 * p.z);
        p.scale *= (0.83 + vigour * 0.17) * (1 - 0.45 * smoothstep(treeline, 125, p.y));
        p.tintR *= 0.65 + hue * 0.39;
        p.tintG *= 0.65 + hue * 0.15;
        p.tintB *= 0.73 + (1 - hue) * 0.18;
      }
    }
    // Walk in from both ends so a dense launch area cannot consume the
    // whole sapling allowance before the finish comes into view.
    for (let i = 0; i < adults && forest.length < adults + allowance; i++) {
      const p = forest[i % 2 ? adults - 1 - (i >> 1) : i >> 1];
      if (p.scale < 0.65 ||
          !route.some(a => (a.x - p.x) ** 2 + (a.z - p.z) ** 2 < 70 ** 2)) continue;
      const shoots = 1 + Math.floor(nextRand() * (coastal ? 2 : 4));
      for (let k = 0; k < shoots && forest.length < adults + allowance; k++) {
        const angle = nextRand() * Math.PI * 2;
        const reach = 3.7 + 6.8 * nextRand();
        const x = p.x + reach * Math.cos(angle), z = p.z + reach * Math.sin(angle);
        const scale = (coastal ? 0.22 : 0.17) + 0.37 * nextRand();
        if (!clearsCourse(x, z, 8 * scale) || isLandmarkOrWaterfallBlocked(x, z)) continue;
        const y = terrain.heightAt(x, z);
        if (y < waterY + 3 || y > 116 || isGateBlocked3D(x, y, z) ||
            terrain.riverMaskAt(x, z) > 0.36 || terrain.normalAt(x, z).y < 0.78 ||
            forest.some(t => (t.x - x) ** 2 + (t.z - z) ** 2 < 3.1 ** 2)) continue;
        forest.push({ ...p, x, y, z, yaw: angle, scale, tintG: p.tintG * 1.14 });
      }
    }
    if (!coastal && route.length) {
      // Loose granite at the foot of the moraine, from small stones at
      // the high-water line to larger, partly buried blocks farther up.
      // Each instance is three fractured stones in the same unshadowed draw.
      const pocket = (x0: number, z0: number, limit: number, highBank: boolean) => {
        const count = 1 + Math.floor(3 * nextRand());
        for (let i = 0; i < count && sandstoneTalus.length < limit; i++) {
          const x = x0 + (nextRand() - 0.5) * 5, z = z0 + (nextRand() - 0.5) * 14;
          const y = terrain.heightAt(x, z);
          if (y < waterY + (highBank ? 3.2 : 0.22) || y > waterY + (highBank ? 14 : 27) ||
              isGateBlocked3D(x, y, z) || isLandmarkOrWaterfallBlocked(x, z)) continue;
          const spread = highBank ? 0.14 : 0.115 + 0.20 * smoothstep(0, 13, y - waterY);
          const scale = 0.055 + spread * nextRand() ** 1.25;
          if (!clearsCourse(x, z, 10 * scale) ||
              sandstoneTalus.some(p => (p.x - x) ** 2 + (p.z - z) ** 2 < (4 * (p.scale + scale)) ** 2)) continue;
          const n = terrain.normalAt(x, z);
          if (n.y < 0.67) continue;
          const slope = Math.hypot(n.x, n.z) / n.y;
          const shade = (0.69 + 0.54 * nextRand()) * (0.66 + 0.34 * smoothstep(0, 2, y - waterY));
          sandstoneTalus.push({
            x, y: y - scale * (0.44 + 2.2 * slope), z, scale,
            yaw: Math.atan2(n.x, n.z) + (nextRand() - 0.5) * 1.5,
            tintR: 0.20 * shade, tintG: 0.233 * shade, tintB: 0.255 * shade, snowAmt: 0,
          });
        }
      };
      const start = route[0];
      for (let i = 0; i < 52 && sandstoneTalus.length < 27; i++) {
        const z = start.z + 8 - nextRand() * 134;
        pocket(start.x + 10 + (start.z - z) * 0.11 + 29 * nextRand() ** 2, z, 27, false);
      }
      // Keep the sailing approach free from rocks. Smaller hummocks
      // collect under the spruces above the western high-water mark.
      const west = getPrimaryDockOrigin(cfg.biome);
      const limit = sandstoneTalus.length + 9;
      if (west) for (let i = 0; i < 32 && sandstoneTalus.length < limit; i++) {
        const dz = 27 + 108 * nextRand();
        pocket(west.x + 29 + dz * 0.26 + 21 * nextRand(), west.z + dz, limit, true);
      }
    }
  }
  // The seeded saplings and stones must stay put if a rail is moved.
  if (stands.some(([batch]) => batch.length)) {
    const clearTrack = trackClearance(terrain, climate);
    const pad = getFixedDockFootprint(cfg.biome);
    const cos = Math.cos(pad?.yawRad ?? 0), sin = Math.sin(pad?.yawRad ?? 0);
    thin((x, z, radius) => {
      // Keep the landing area, crew and the windsock's swing clear.
      if (pad) {
        const dx = x - pad.x, dz = z - pad.z;
        if (Math.abs(dx * cos - dz * sin) < pad.widthM * 0.5 + radius + 3 &&
            Math.abs(dx * sin + dz * cos) < pad.lengthM * 0.5 + radius + 3) return false;
      }
      return clearTrack(x, z, radius);
    });
  }
  return { pines, jungleEmergents, jungleMidstory, palms, sandstoneSpires, sandstoneFins, sandstoneTalus };
}

export function buildInstancedBiomeProps(
  terrain: TerrainField,
  climate: ClimateConfig,
  rings: CalibrationRing[],
  disposables: Array<{ dispose(): void }>,
  placements = placeBiomeProps(terrain, climate, rings),
  land?: TerrainVisualHandle
): BiomePropsHandle | null {
  if (!placements) return null;
  const waterY = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  const stands = land ? groundStands(placements, land.mesh.geometry, waterY) : placements;
  const { pines, jungleEmergents, jungleMidstory, palms, sandstoneSpires, sandstoneFins, sandstoneTalus } = stands;
  const valleyBaseY = waterY > -900 ? waterY : terrain.config.baseAltitude;
  const meshes: THREE.InstancedMesh[] = [];
  const uniformsList: Record<string, THREE.IUniform>[] = [];

  const addPropBatch = (
    geoFactory: () => THREE.BufferGeometry,
    batch: PropPlacement[],
    isDeciduous: boolean,
    castShadow = true
  ): void => {
    if (batch.length === 0) return;
    // Only split dense stands. Limit each species/LOD to four cells, so
    // looking down at a whole valley still has a bounded draw-call cost.
    const cells: PropPlacement[][] = [[], [], [], []];
    const rock = geoFactory === createSandstoneSpireGeometry || geoFactory === createSandstoneCliffFinGeometry ||
      geoFactory === createSandstoneTalusBoulderGeometry;
    for (const tree of batch) {
      const cell = batch.length < 80 ? 0 :
        (tree.x > TERRAIN_CENTER_X ? 1 : 0) + (tree.z > TERRAIN_CENTER_Z ? 2 : 0);
      cells[cell].push(tree);
    }
    for (const cell of cells) {
      if (cell.length === 0) continue;
      const built = createPropInstancedMesh(geoFactory(), cell, climate, valleyBaseY, isDeciduous, disposables,
        castShadow, rock ? land?.uniforms : undefined);
      meshes.push(built.mesh);
      uniformsList.push(built.uniforms);
    }
  };

  // Keep the full silhouette through the ground routes as well as the
  // central flyover. Fixed batches avoid mesh swaps during traversal.
  const course = getBiomeParkourAnchors(terrain.config.biome);
  const dock = getPrimaryDockOrigin(terrain.config.biome);
  if (land) {
    const rocks = terrain.config.biome === 'obsidian_caldera' ? basaltBeds : undefined;
    const shelter = terrainShelter(stands, dock ? [...course, dock] : course, rocks, land.saltStation);
    if (shelter) {
      land.uniforms.uShelterMap.value = shelter.map;
      land.uniforms.uShelterArea.value = shelter.transform;
      land.addGroundCover = shelter.addGroundCover;
      disposables.push(shelter.map);
    }
  }
  const splitNearFar = (
    batch: PropPlacement[],
    nearRadiusM: number
  ): [PropPlacement[], PropPlacement[]] => {
    const near: PropPlacement[] = [];
    const far: PropPlacement[] = [];
    const rSq = nearRadiusM * nearRadiusM;
    for (let i = 0; i < batch.length; i++) {
      const p = batch[i];
      const dx = p.x - TERRAIN_CENTER_X;
      const dz = p.z - -350;
      const besideCourse = course.some(a => (p.x - a.x) ** 2 + (p.z - a.z) ** 2 < 90 ** 2);
      const besideDock = dock && (p.x - dock.x) ** 2 + (p.z - dock.z) ** 2 < 135 ** 2;
      if (dx * dx + dz * dz <= rSq || besideCourse || besideDock) {
        near.push(p);
      } else {
        far.push(p);
      }
    }
    return [near, far];
  };

  const [nearPines, farPines] = splitNearFar(pines, 520);
  addPropBatch(createAlpinePineGeometry, nearPines, false, true);
  addPropBatch(createAlpinePineFarGeometry, farPines, false, false);

  const [nearEmergents, farEmergents] = splitNearFar(jungleEmergents, 360);
  const [nearMidstory, farMidstory] = splitNearFar(jungleMidstory, 360);
  const openStand = nearEmergents.length + nearMidstory.length <= 48;
  addPropBatch(() => createRainforestGeometry(true, true, openStand), nearEmergents, true, true);
  addPropBatch(() => createRainforestGeometry(true, false), farEmergents, true, false);

  addPropBatch(() => createRainforestGeometry(false, true, openStand), nearMidstory, true, true);
  addPropBatch(() => createRainforestGeometry(false, false), farMidstory, true, false);

  const [nearPalms, farPalms] = splitNearFar(palms, 360);
  addPropBatch(createCoastalPalmGeometry, nearPalms, false, true);
  addPropBatch(() => createCoastalPalmGeometry(false), farPalms, false, false);

  const [nearSpires, farSpires] = splitNearFar(sandstoneSpires, 360);
  addPropBatch(createSandstoneSpireGeometry, nearSpires, false, true);
  addPropBatch(createSandstoneSpireGeometry, farSpires, false, false);

  const [nearFins, farFins] = splitNearFar(sandstoneFins, 360);
  addPropBatch(createSandstoneCliffFinGeometry, nearFins, false, true);
  addPropBatch(createSandstoneCliffFinGeometry, farFins, false, false);

  // Low rock/talus clusters sit flush on slopes and dominate shadow triangle counts in rocky worlds; skip castShadow.
  addPropBatch(createSandstoneTalusBoulderGeometry, sandstoneTalus, false, false);

  if (meshes.length === 0) return null;

  return {
    meshes,
    uniformsList,
    update(simTime: number): void {
      for (let i = 0; i < uniformsList.length; i++) {
        uniformsList[i].uTime.value = simTime;
      }
    },
    setSunShadow(shadowMap, shadowMatrix, enabled): void {
      const tex = shadowMap ?? getSafeDummyShadowMap();
      const flag = enabled && shadowMap ? 1.0 : 0.0;
      for (let i = 0; i < uniformsList.length; i++) {
        uniformsList[i].uSunShadowMap.value = tex;
        (uniformsList[i].uSunShadowMatrix.value as THREE.Matrix4).copy(shadowMatrix);
        uniformsList[i].uHasSunShadow.value = flag;
      }
    },
    setShadowTapCount(count): void {
      const taps = Number.isFinite(count) ? clamp(Math.round(count), 1, 9) : 9;
      for (let i = 0; i < uniformsList.length; i++) {
        uniformsList[i].uShadowTapCount.value = taps;
      }
    },
  };
}

// ============================================================================
// 6. Sculpted Multi-Octave Volumetric 3D Drifting Cumulus Cloud Deck
// ============================================================================

/**
 * Physically sculpt a high-resolution INDEXED sphere into a smooth, multi-octave billowed
 * cauliflower cumulus turret puff (indexed geometry guarantees silky smooth interpolated normals
 * with ZERO flat-shaded crystal triangles!).
 */
function createSculptedCumulusPuffGeometry(segW = 8, segH = 5): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1.0, segW, segH);
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;

  const billowHash = (x: number, y: number, z: number): number => {
    const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
    return h - Math.floor(h);
  };
  const billowNoise = (x: number, y: number, z: number): number => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fy = y - iy;
    const fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const uz = fz * fz * (3 - 2 * fz);
    const n000 = billowHash(ix, iy, iz);
    const n100 = billowHash(ix + 1, iy, iz);
    const n010 = billowHash(ix, iy + 1, iz);
    const n110 = billowHash(ix + 1, iy + 1, iz);
    const n001 = billowHash(ix, iy, iz + 1);
    const n101 = billowHash(ix + 1, iy, iz + 1);
    const n011 = billowHash(ix, iy + 1, iz + 1);
    const n111 = billowHash(ix + 1, iy + 1, iz + 1);
    const nx00 = n000 + (n100 - n000) * ux;
    const nx10 = n010 + (n110 - n010) * ux;
    const nx01 = n001 + (n101 - n001) * ux;
    const nx11 = n011 + (n111 - n011) * ux;
    const nxy0 = nx00 + (nx10 - nx00) * uy;
    const nxy1 = nx01 + (nx11 - nx01) * uy;
    return nxy0 + (nxy1 - nxy0) * uz;
  };

  for (let i = 0; i < posAttr.count; i++) {
    const nx = posAttr.getX(i);
    const ny = posAttr.getY(i);
    const nz = posAttr.getZ(i);

    // 3-octave billowing cauliflower lobes: smooth soft convective domes & buoyant crests
    const b1 = 1.0 - Math.abs(billowNoise(nx * 2.1 + 3.1, ny * 2.1 + 1.7, nz * 2.1 + 5.3) * 2.0 - 1.0);
    const b2 = 1.0 - Math.abs(billowNoise(nx * 4.2 + 11.4, ny * 4.2 + 7.2, nz * 4.2 + 2.9) * 2.0 - 1.0);
    const b3 = billowNoise(nx * 7.8 + 19.1, ny * 7.8 + 13.7, nz * 7.8 + 9.4);
    const topSculpt = smoothstep(-0.35, 0.55, ny);
    const disp = 0.80 + (b1 * 0.22 + b2 * 0.11 + b3 * 0.05) * (0.48 + 0.58 * topSculpt);

    const px = nx * disp;
    let py = ny * disp;
    const pz = nz * disp;
    // Gently flatten convective underside for authentic flat-bottomed fair-weather cumulus
    if (py < -0.22) {
      py = -0.22 + (py + 0.22) * 0.44;
    }
    posAttr.setXYZ(i, px, py, pz);
  }

  geo.computeVertexNormals();
  // Average normals across the SphereGeometry UV seam (col 0 & col segW) for 100% seamless shading!
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  const cols = segW + 1;
  for (let row = 0; row <= segH; row++) {
    const i0 = row * cols;
    const i1 = row * cols + segW;
    const ax = normAttr.getX(i0) + normAttr.getX(i1);
    const ay = normAttr.getY(i0) + normAttr.getY(i1);
    const az = normAttr.getZ(i0) + normAttr.getZ(i1);
    const len = Math.hypot(ax, ay, az) || 1;
    normAttr.setXYZ(i0, ax / len, ay / len, az / len);
    normAttr.setXYZ(i1, ax / len, ay / len, az / len);
  }
  normAttr.needsUpdate = true;
  return geo;
}

let lastBuiltGodRaysHandle: VolumetricGodRaysHandle | null = null;
let lastBuiltGodRaysDisposables: Array<{ dispose(): void }> | null = null;

/**
 * Build dramatic clustered volumetric crepuscular sun-shaft bundles (God-Rays)
 * slanting strictly parallel to `climate.sunDir` down from gaps in the Stratum-0 cumulus
 * deck toward alpine couloirs, Tepui cliffs, coral sea-arch lagoons, and Monument Valley
 * sandstone buttes, drifting in 100% lockstep at (+5.2, +2.4) m/s.
 */
export function buildVolumetricGodRays(
  climate: ClimateConfig,
  terrain?: TerrainField,
  disposables?: Array<{ dispose(): void }>
): VolumetricGodRaysHandle | null {
  if (climate.cloudDensity <= 0.03 || climate.cloudTopY <= climate.cloudBaseY + 10) {
    return null;
  }
  if (disposables && lastBuiltGodRaysDisposables === disposables && lastBuiltGodRaysHandle) {
    return lastBuiltGodRaysHandle;
  }

  // 6 curated downrange cathedral bundles × 2 well-spaced parallel light-blades (12) + 8 ambient cloud-gap shafts = 20 shafts
  // Anchors sit deep downrange (z = -465..-960m) so NO shaft ever crosses immediately in front of the windshield/CWP!
  const heroBundleAnchors: ReadonlyArray<readonly [number, number]> = [
    [-315, -465],
    [295, -555],
    [-165, -670],
    [210, -780],
    [-330, -885],
    [275, -960],
  ];
  const bladesPerBundle = 2;
  const heroShaftCount = heroBundleAnchors.length * bladesPerBundle;
  const ambientShaftCount = 8;
  const shaftCount = heroShaftCount + ambientShaftCount;
  const deckSpan = CLOUD_FIELD_SPAN;
  // Open-ended softly flaring cathedral-beam cylinder (18 radial segments, gentle 0.55 -> 1.15 flare, zero hard end-caps)
  const shaftGeo = new THREE.CylinderGeometry(0.55, 1.15, 1.0, 18, 1, true);

  const allCells = resolveSharedCloudCells(climate);
  const cumulusCells = allCells.filter((c) => c.stratum === 0);
  const waterY =
    climate.waterLevel > -900
      ? climate.waterLevel
      : terrain
        ? terrain.waterHeightAt(0, 0)
        : 18;
  const floorY = waterY > -900 ? waterY + 6 : (terrain?.config.baseAltitude ?? 20) + 6;

  const sunDir = new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z);
  if (sunDir.lengthSq() < 1e-6) {
    sunDir.set(-0.52, 0.56, -0.64);
  }
  sunDir.normalize();

  // Build exact RIGHT-HANDED orthonormal basis (shaftRight, sunDir, shaftFwd) with uShaftUp strictly parallel to sunDir
  // so THREE.FrontSide renders the true outer camera-facing cylinder surface with zero inside-out culling!
  const worldUp = Math.abs(sunDir.y) > 0.96 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const shaftRight = new THREE.Vector3().crossVectors(worldUp, sunDir).normalize();
  const shaftFwd = new THREE.Vector3().crossVectors(shaftRight, sunDir).normalize();

  const aShaftOrigin = new Float32Array(shaftCount * 4); // gapX, gapY, gapZ, radius
  const aShaftMeta = new Float32Array(shaftCount * 4);   // length, intensity, seed, phase

  let rng = (hashClimateSeed(climate.id) ^ 0x791942) >>> 0;
  const nextRand = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  // Gentle biome-balanced Tyndall scatter scaling (keeps dusty desert & bright snow strictly sub-bloom!)
  const atmoScatterBoost = clamp(
    0.84 + climate.cloudDensity * 0.24 + climate.baseHumidity * 0.14,
    0.88,
    1.12
  );
  // Keep high-altitude arid-desert cloud gap origins gracefully reachable down to sandstone buttes without deck wrap
  const baseGapY = Math.min(climate.cloudBaseY + 18, 555);
  const bladeLateralOffsets = [-0.58, 0.58];

  for (let i = 0; i < shaftCount; i++) {
    const isHero = i < heroShaftCount;
    const gapY = baseGapY + nextRand() * 34;
    const vertDrop = Math.max(190, gapY - floorY);
    const slantLen = clamp(vertDrop / Math.max(sunDir.y, 0.28), 260, 1080);

    let gx: number;
    let gz: number;
    let radius: number;
    let intensity: number;

    if (isHero) {
      const bundleIdx = Math.floor(i / bladesPerBundle);
      const bladeIdx = i % bladesPerBundle;
      const [midX, midZ] = heroBundleAnchors[bundleIdx];
      // Wide, airy separation (68..84m spread) prevents parallel blades stacking into opaque white bars
      const bundleSpread = 68 + (bundleIdx % 3) * 8;
      const latOff = bladeLateralOffsets[bladeIdx] * bundleSpread + (nextRand() - 0.5) * 16;
      const fwdOff = (nextRand() - 0.5) * 52;
      const targetMidX = midX + shaftRight.x * latOff + shaftFwd.x * fwdOff;
      const targetMidZ = midZ + shaftRight.z * latOff + shaftFwd.z * fwdOff;
      // Back-project cleanly along +sunDir from mid-altitude vista point to exact cloud-gap apex!
      const targetMidY = floorY + (gapY - floorY) * (0.40 + nextRand() * 0.08);
      const upDist = (gapY - targetMidY) / Math.max(sunDir.y, 0.26);
      gx = targetMidX + sunDir.x * upDist;
      gz = targetMidZ + sunDir.z * upDist;

      // Graceful translucent shafts: primary beam 20..31m, companion veil 15..23m
      const isPrimaryBlade = bladeIdx === 0;
      radius = isPrimaryBlade ? 20 + nextRand() * 11 : 15 + nextRand() * 8;
      intensity = (isPrimaryBlade ? 0.90 + nextRand() * 0.16 : 0.68 + nextRand() * 0.18) * atmoScatterBoost;
    } else if (cumulusCells.length >= 2) {
      // Anchor ambient shafts in sunlit gaps halfway between adjacent Stratum-0 cumulus towers
      const ambIdx = i - heroShaftCount;
      const cA = cumulusCells[ambIdx % cumulusCells.length];
      const cB = cumulusCells[(ambIdx * 3 + 1) % cumulusCells.length];
      gx = 0.5 * (cA.cx + cB.cx) + (nextRand() - 0.5) * 110;
      gz = 0.5 * (cA.cz + cB.cz) + (nextRand() - 0.5) * 110;
      for (let c = 0; c < cumulusCells.length; c++) {
        const cell = cumulusCells[c];
        const dx = gx - cell.cx;
        const dz = gz - cell.cz;
        const dist = Math.hypot(dx, dz);
        const minGapR = Math.max(cell.radiusX, cell.radiusZ) * 0.65;
        if (dist < minGapR && dist > 1e-3) {
          gx = cell.cx + (dx / dist) * minGapR;
          gz = cell.cz + (dz / dist) * minGapR;
        }
      }
      radius = 16 + nextRand() * 14;
      intensity = (0.58 + nextRand() * 0.20) * atmoScatterBoost;
    } else {
      gx = (nextRand() - 0.5) * deckSpan * 0.85;
      gz = (nextRand() - 0.5) * deckSpan * 0.85;
      radius = 16 + nextRand() * 14;
      intensity = (0.58 + nextRand() * 0.20) * atmoScatterBoost;
    }

    const i4 = i * 4;
    aShaftOrigin[i4] = gx;
    aShaftOrigin[i4 + 1] = gapY;
    aShaftOrigin[i4 + 2] = gz;
    aShaftOrigin[i4 + 3] = radius;

    aShaftMeta[i4] = slantLen;
    aShaftMeta[i4 + 1] = intensity;
    aShaftMeta[i4 + 2] = nextRand() * 100.0;
    aShaftMeta[i4 + 3] = nextRand() * Math.PI * 2;
  }

  shaftGeo.setAttribute('aShaftOrigin', new THREE.InstancedBufferAttribute(aShaftOrigin, 4));
  shaftGeo.setAttribute('aShaftMeta', new THREE.InstancedBufferAttribute(aShaftMeta, 4));

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uDeckSpan: { value: deckSpan },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uSunDir: { value: sunDir.clone() },
    uShaftRight: { value: shaftRight },
    uShaftUp: { value: sunDir.clone() },
    uShaftFwd: { value: shaftFwd },
    uSunColor: { value: new THREE.Color(climate.sunColorHex) },
    uHazeColor: { value: new THREE.Color(climate.hazeColorHex) },
    uSkyHorizon: { value: new THREE.Color(climate.skyHorizonHex) },
    uHazeDensity: { value: resolveHazeDensity(climate) },
    uDustFactor: { value: climate.dustIntensity },
    uAlpineDamp: { value: climate.id === 'alpine_mountains' ? 0.76 : climate.id === 'twilight_ridge' ? 0.88 : 1.0 },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aShaftOrigin;
      attribute vec4 aShaftMeta;

      uniform float uTime;
      uniform float uDeckSpan;
      uniform vec3 uPlayerPos;
      uniform vec3 uShaftRight;
      uniform vec3 uShaftUp;
      uniform vec3 uShaftFwd;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vIntensity;
      varying float vSeed;

      void main() {
        vUv = uv;
        float halfSpan = uDeckSpan * 0.5;
        // Drift in 100% lockstep with (+5.2, +2.4) m/s cloud deck gaps
        vec2 drifted = aShaftOrigin.xz + vec2(uTime * 5.2, uTime * 2.4);
        vec2 rel = mod(drifted - uPlayerPos.xz + halfSpan, uDeckSpan) - halfSpan;
        vec3 topGapPos = vec3(uPlayerPos.x + rel.x, aShaftOrigin.y, uPlayerPos.z + rel.y);

        float radius = aShaftOrigin.w;
        float shaftLen = aShaftMeta.x;
        // Cylinder local y is in [-0.5, +0.5]; anchor +0.5 at topGapPos and slant down along -uShaftUp
        vec3 centerPos = topGapPos - uShaftUp * (shaftLen * 0.5);

        vec3 localScaled = vec3(position.x * radius, position.y * shaftLen, position.z * radius);
        vec3 wp =
          centerPos +
          uShaftRight * localScaled.x +
          uShaftUp * localScaled.y +
          uShaftFwd * localScaled.z;

        // Transform radial normal into world space using the sun-aligned orthonormal basis
        vec3 wn = normalize(
          uShaftRight * normal.x +
          uShaftUp * (normal.y * (radius / max(shaftLen, 1.0))) +
          uShaftFwd * normal.z
        );

        vWorldPos = wp;
        vNormal = wn;
        vIntensity = aShaftMeta.y;
        vSeed = aShaftMeta.z;

        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uHazeColor;
      uniform vec3 uSkyHorizon;
      uniform float uHazeDensity;
      uniform float uDustFactor;
      uniform float uAlpineDamp;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vIntensity;
      varying float vSeed;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}

      void main() {
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        // Ultra-soft Fresnel rolloff eliminates crisp ray silhouettes over water
        float ndotv = clamp(dot(normalize(vNormal), V), 0.0, 1.0);
        float fresnelFade = pow(max(ndotv, 0.0001), 3.6) * smoothstep(0.0, 0.42, ndotv);

        // Soft vertical altitude fade from sunlit cloud break (vUv.y = 1) down toward terrain/water floor (vUv.y = 0)
        float vertFade = smoothstep(0.0, 0.24, vUv.y) * (1.0 - smoothstep(0.76, 1.0, vUv.y));

        // Generous camera near-fade (240..520m) guarantees zero windshield/CWP overlap or bloom bleed!
        float distFade = smoothstep(240.0, 520.0, distToCam) * (1.0 - smoothstep(1750.0, 2700.0, distToCam));
        if (fresnelFade * vertFade * distFade < 0.004) discard;

        // Delicate longitudinal Tyndall ray striations + gentle cloud-gap shimmer
        float curtainA = fbm2Fast(vec2(vUv.x * 7.5 + vSeed, vUv.y * 0.85 - uTime * 0.032));
        float curtainB = ridgedNoise2(vec2(vUv.x * 16.0 - vSeed * 0.7, vUv.y * 1.15 - uTime * 0.048));
        float gapMod = 0.76 + 0.24 * sin(vSeed * 3.7 + uTime * 0.22 + curtainA * 2.2);
        float subRays = (0.24 + 0.26 * curtainA + 0.36 * smoothstep(0.28, 0.86, curtainB)) * gapMod;

        // Balanced Mie forward + side-scatter phase so warm diagonal shafts read naturally in all vistas
        float cosTheta = dot(viewDir, uSunDir);
        float miePhase = 0.76 + 0.36 * smoothstep(-0.35, 0.90, cosTheta) + min(hgPhase(cosTheta, 0.68), 3.0) * 0.14;

        float effDist = max(0.0, distToCam - 360.0);
        float hazeAtten = exp(-effDist * uHazeDensity * 0.36);

        // STRICT SUB-BLOOM LUMINANCE CAP: warm sunlit gold <= vec3(0.80, 0.74, 0.60) (< 0.94 UnrealBloomPass threshold!)
        vec3 sunCap = min(uSunColor * 0.80, vec3(0.80, 0.74, 0.60));
        vec3 goldenCore = mix(vec3(0.80, 0.74, 0.60), sunCap, 0.50);
        vec3 shaftTint = mix(mix(uHazeColor, uSkyHorizon, 0.25) * 0.74, goldenCore, 0.84);
        vec3 col = clamp(
          shaftTint * (0.88 + 0.12 * vUv.y + 0.08 * smoothstep(0.45, 0.85, subRays)),
          vec3(0.0),
          vec3(0.80, 0.74, 0.60)
        );

        // Ethereal translucent alpha (peak 0.060..0.088), damped in dusty Sahara-Prime & snowy Alpine
        float dustDamp = mix(1.0, 0.52, clamp(uDustFactor, 0.0, 1.0));
        float alpha = clamp(
          fresnelFade * vertFade * distFade * subRays * miePhase * hazeAtten * vIntensity * 0.13 * dustDamp * uAlpineDamp,
          0.0,
          0.088
        );
        if (alpha < 0.003) discard;
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  if (disposables) {
    disposables.push(shaftGeo, mat);
  }
  const mesh = new THREE.InstancedMesh(shaftGeo, mat, shaftCount);
  if (disposables) {
    disposables.push(mesh);
  }
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < shaftCount; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;

  const handle: VolumetricGodRaysHandle = {
    mesh,
    uniforms,
    update(simTime, playerPos): void {
      uniforms.uTime.value = simTime;
      (uniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);
    },
    setGodRayCount(count: number): void {
      const clamped = Number.isFinite(count) ? clamp(Math.round(count), 0, shaftCount) : shaftCount;
      mesh.count = clamped;
      mesh.visible = clamped > 0;
    },
  };
  lastBuiltGodRaysHandle = handle;
  lastBuiltGodRaysDisposables = disposables ?? null;
  if (disposables) {
    disposables.push({
      dispose(): void {
        if (lastBuiltGodRaysHandle === handle) {
          lastBuiltGodRaysHandle = null;
          lastBuiltGodRaysDisposables = null;
        }
      },
    });
  }
  return handle;
}

export function buildVolumetricCloudDeck(
  climate: ClimateConfig,
  seed: number,
  disposables: Array<{ dispose(): void }>
): CloudDeckHandle | null {
  if (climate.cloudDensity <= 0.03 || climate.cloudTopY <= climate.cloudBaseY + 10) {
    return null;
  }

  const sharedCells = resolveSharedCloudCells(climate);
  const stratum0Cells = sharedCells.filter((c) => c.stratum === 0);
  const stratum1Cells = sharedCells.filter((c) => c.stratum === 1);
  const stratum2Cells = sharedCells.filter((c) => c.stratum === 2);

  const deckSpan = CLOUD_FIELD_SPAN;
  const halfSpan = deckSpan * 0.5;
  const baseGeo = createSculptedCumulusPuffGeometry(12, 6);
  // Smooth 12x6 / 16x6 / 14x6 (even segH=6) puffs + inverse-scale normals + equatorial/radial edge dissolve eliminate translucent polygonal rims
  const altoGeo = createSculptedCumulusPuffGeometry(16, 6);
  const cirrusGeo = createSculptedCumulusPuffGeometry(14, 6);
  const ident = new THREE.Matrix4();

  let rng = ((seed | 0) * 1103515245 + 7919) >>> 0;
  const nextRand = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  // ==========================================================================
  // STRATUM 0 — Sunlit Cumulus / Stratocumulus Towers (cloudBaseY)
  //             Synced 1:1 with getSharedCloudCells() + zero-alloc back-to-front
  //             camera-distance cluster sorting so banking NEVER pops layers!
  // ==========================================================================
  const targetClusters = Math.max(
    stratum0Cells.length,
    Math.round(34 + climate.cloudDensity * 38)
  );
  const clusterCount = targetClusters;
  const lobesPerCluster = 5;
  const totalPuffs = clusterCount * lobesPerCluster;

  const basePuffOrigin = new Float32Array(totalPuffs * 4);
  const basePuffShape = new Float32Array(totalPuffs * 4);
  const aPuffOrigin = new Float32Array(totalPuffs * 4); // x, y, z, radiusXZ
  const aPuffShape = new Float32Array(totalPuffs * 4);  // radiusY, heightFrac (0..1), seed, opacity

  const clusterCentersX = new Float32Array(clusterCount);
  const clusterCentersY = new Float32Array(clusterCount);
  const clusterCentersZ = new Float32Array(clusterCount);
  const clusterDistSq = new Float32Array(clusterCount);
  const clusterOrder = new Int32Array(clusterCount);

  const thickness = Math.max(45, climate.cloudTopY - climate.cloudBaseY);
  let idx = 0;

  for (let c = 0; c < clusterCount; c++) {
    clusterOrder[c] = c;
    const cell = c < stratum0Cells.length ? stratum0Cells[c] : null;
    const cx = cell ? cell.cx : (nextRand() - 0.5) * deckSpan;
    const cz = cell ? cell.cz : (nextRand() - 0.5) * deckSpan;
    const baseAlt = cell
      ? clamp(cell.heightY, climate.cloudBaseY, climate.cloudTopY - 25)
      : climate.cloudBaseY + nextRand() * thickness * 0.34;
    const cellSpanScale = cell
      ? clamp((cell.radiusX + cell.radiusZ) / 310, 0.72, 1.58)
      : 0.74 + nextRand() * 0.86;

    clusterCentersX[c] = cx;
    clusterCentersY[c] = baseAlt + 28 * cellSpanScale;
    clusterCentersZ[c] = cz;

    for (let l = 0; l < lobesPerCluster; l++) {
      // 2 broad flat-bottomed convective base lobes + 3 towering cauliflower turret crowns
      const isCrown = l >= 2;
      const isApex = l === 4;
      const ang = (l / lobesPerCluster) * Math.PI * 2 + nextRand() * 0.72;
      const radialOff =
        (isApex ? nextRand() * 14 : isCrown ? 16 + nextRand() * 28 : 26 + nextRand() * 56) *
        cellSpanScale;
      const yOff = isApex
        ? (46 + nextRand() * Math.min(74, thickness * 0.46)) * cellSpanScale
        : isCrown
          ? (24 + nextRand() * Math.min(54, thickness * 0.34)) * cellSpanScale
          : nextRand() * 14 * cellSpanScale;

      const radXZ =
        (isApex ? 42 + nextRand() * 28 : isCrown ? 52 + nextRand() * 34 : 65 + nextRand() * 48) *
        cellSpanScale *
        1.06;
      const radY =
        (isApex ? 36 + nextRand() * 28 : isCrown ? 32 + nextRand() * 24 : 22 + nextRand() * 15) *
        cellSpanScale;
      const hFrac = clamp((yOff + radY * 0.52) / Math.max(50, thickness * 0.58), 0.06, 1.0);

      const i4 = idx * 4;
      basePuffOrigin[i4] = cx + Math.cos(ang) * radialOff;
      basePuffOrigin[i4 + 1] = Math.min(climate.cloudTopY, baseAlt + yOff);
      basePuffOrigin[i4 + 2] = cz + Math.sin(ang) * radialOff;
      basePuffOrigin[i4 + 3] = radXZ;

      basePuffShape[i4] = radY;
      basePuffShape[i4 + 1] = hFrac;
      basePuffShape[i4 + 2] = nextRand() * 100.0;
      basePuffShape[i4 + 3] = isCrown ? 0.64 + nextRand() * 0.26 : 0.58 + nextRand() * 0.26;
      idx++;
    }
  }

  aPuffOrigin.set(basePuffOrigin);
  aPuffShape.set(basePuffShape);

  const originAttr = new THREE.InstancedBufferAttribute(aPuffOrigin, 4);
  const shapeAttr = new THREE.InstancedBufferAttribute(aPuffShape, 4);
  originAttr.setUsage(THREE.DynamicDrawUsage);
  shapeAttr.setUsage(THREE.DynamicDrawUsage);
  baseGeo.setAttribute('aPuffOrigin', originAttr);
  baseGeo.setAttribute('aPuffShape', shapeAttr);

  const sunDirVec = new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize();
  const sunCol = new THREE.Color(climate.sunColorHex);
  const zenithCol = new THREE.Color(climate.skyZenithHex);
  const horizonCol = new THREE.Color(climate.skyHorizonHex);
  const hazeCol = new THREE.Color(climate.hazeColorHex);
  const hazeDensity = resolveHazeDensity(climate);

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uDeckSpan: { value: deckSpan },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uSunDir: { value: sunDirVec.clone() },
    uSunColor: { value: sunCol.clone() },
    uSkyZenith: { value: zenithCol.clone() },
    uSkyHorizon: { value: horizonCol.clone() },
    uHazeColor: { value: hazeCol.clone() },
    uHazeDensity: { value: hazeDensity },
    uCloudDensity: { value: climate.cloudDensity },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aPuffOrigin;
      attribute vec4 aPuffShape;

      uniform float uTime;
      uniform float uDeckSpan;
      uniform vec3 uPlayerPos;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalDir;
      varying float vHeightFrac;
      varying float vSeed;
      varying float vOpacity;

      void main() {
        // Endless wind-drifting cumulus deck wrapping smoothly around the player at (+5.2, +2.4) m/s!
        float halfSpan = uDeckSpan * 0.5;
        vec2 drifted = aPuffOrigin.xz + vec2(uTime * 5.2, uTime * 2.4);
        vec2 rel = mod(drifted - uPlayerPos.xz + halfSpan, uDeckSpan) - halfSpan;
        vec3 center = vec3(uPlayerPos.x + rel.x, aPuffOrigin.y, uPlayerPos.z + rel.y);

        float yaw = aPuffShape.z * 0.6283;
        float cy = cos(yaw);
        float sy = sin(yaw);
        vec3 rotP = vec3(position.x * cy + position.z * sy, position.y, -position.x * sy + position.z * cy);
        vec3 invScale = vec3(
          1.0 / max(aPuffOrigin.w, 1e-3),
          1.0 / max(aPuffShape.x, 1e-3),
          1.0 / max(aPuffOrigin.w, 1e-3)
        );
        vec3 nRot = vec3(normal.x * cy + normal.z * sy, normal.y, -normal.x * sy + normal.z * cy);
        vec3 rotN = normalize(nRot * invScale);

        vec3 scaled = vec3(rotP.x * aPuffOrigin.w, rotP.y * aPuffShape.x, rotP.z * aPuffOrigin.w);
        vec3 wp = center + scaled;

        vWorldPos = wp;
        vWorldNormal = rotN;
        vLocalDir = normalize(position);
        vHeightFrac = clamp(aPuffShape.y * 0.56 + (rotP.y * 0.5 + 0.5) * 0.44, 0.0, 1.0);
        vSeed = aPuffShape.z;
        vOpacity = aPuffShape.w;

        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uCloudDensity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalDir;
      varying float vHeightFrac;
      varying float vSeed;
      varying float vOpacity;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        // Soften top-cap dome silhouettes viewed from above / shallow reentry lookdown (V.y > 0.02) while leaving upward sky clouds (V.y <= 0) 100% untouched
        float topDownView = smoothstep(0.02, 0.28, V.y);
        // Volumetric 3D cauliflower fBM edge erosion (feathered cotton-soft convective vapor)
        float billow = fbm3Fast(vWorldPos * 0.017 + vec3(vSeed * 0.27));
        float fineBillow = vnoise3(vWorldPos * 0.056 - vec3(vSeed * 0.19));
        float wispErode = 0.42 + 0.38 * billow + 0.20 * fineBillow;
        float topBreakup = 0.5;
        if (topDownView > 0.005) {
          float topAnvil = fbm3Fast(vWorldPos * 0.031 + vec3(-vSeed * 0.41, billow * 1.4, vSeed * 0.23));
          float topRidge = 1.0 - abs(topAnvil * 2.0 - 1.0);
          topBreakup = clamp(topAnvil * 0.58 + topRidge * 0.42, 0.0, 1.0);
          float topErode = 0.26 + 0.44 * topBreakup + 0.30 * fineBillow;
          wispErode = mix(wispErode, topErode, topDownView * 0.78);
        }
        float radInner = mix(0.60, 0.36, topDownView);
        float radOuter = mix(0.92, 0.76, topDownView);
        float radMod = mix(1.0, 0.78 + 0.44 * (1.0 - topBreakup), topDownView);
        float radialDissolve = 1.0 - smoothstep(radInner, radOuter, length(vLocalDir.xz) * radMod * (1.0 - abs(vLocalDir.y) * mix(0.35, 0.12, topDownView)));
        float softSilhouette = pow(max(ndotv, 0.0001), mix(1.8, 2.25, topDownView)) * smoothstep(mix(0.14, 0.22, topDownView), mix(0.56, 0.68, topDownView), ndotv * wispErode) * radialDissolve;

        float nearDissolve = smoothstep(14.0, 62.0, distToCam);
        float farFade = 1.0 - smoothstep(1550.0, 2180.0, distToCam);
        if (softSilhouette * nearDissolve * farFade < 0.01) discard;

        // Multi-scattering cumulus illumination + deep dark ambient-occluded convective cloud bases
        // + Beer-Lambert powder effect on sunlit cauliflower crests!
        float ndlRaw = dot(N, uSunDir) + (billow - 0.5) * 0.44 + (fineBillow - 0.5) * 0.18;
        if (topDownView > 0.005) {
          ndlRaw += (topBreakup - 0.52) * 0.62 * topDownView;
        }
        float sunWrap = smoothstep(-0.46, 0.84, ndlRaw);
        float baseAO = smoothstep(0.0, 0.48, vHeightFrac) * (0.52 + 0.48 * smoothstep(-0.55, 0.25, N.y));
        baseAO = mix(baseAO, max(baseAO, 0.62), topDownView);
        float powder = 1.0 - exp(-softSilhouette * 2.35);
        float topLit = clamp(vHeightFrac * 0.58 + sunWrap * 0.52 * (0.45 + 0.55 * baseAO), 0.0, 1.0);

        vec3 darkOccludedBase = mix(uSkyZenith * 0.24 + vec3(0.038, 0.052, 0.125), uHazeColor * 0.42, 0.32);
        vec3 indigoUnder = mix(uSkyZenith * 0.36 + vec3(0.058, 0.074, 0.160), uHazeColor * 0.58, 0.38);
        vec3 midCloud = mix(indigoUnder, uSkyHorizon * 0.90 + vec3(0.10), 0.60);
        vec3 sunlitCream = mix(vec3(0.98, 0.96, 0.92), uSunColor * 1.06, 0.50);

        vec3 col = mix(darkOccludedBase, indigoUnder, baseAO);
        col = mix(col, midCloud, smoothstep(0.10, 0.48, topLit));
        col = mix(col, sunlitCream, smoothstep(0.36, 0.86, topLit) * (0.76 + 0.24 * powder));

        // Warm Henyey-Greenstein Mie forward-scatter silver-lining rim glow when backlit by the sun!
        float cosTheta = dot(viewDir, uSunDir);
        float mieRim = min(hgPhase(cosTheta, 0.78), 7.2) * 0.16;
        float edgeRim = pow(1.0 - ndotv, 1.95);
        float silverLining = (mieRim + pow(max(cosTheta, 0.0), 6.5) * 0.48) * (0.28 + 0.72 * edgeRim);
        col += uSunColor * silverLining;

        // Crisp distance aerial perspective blend into horizon sky
        float effDist = max(0.0, distToCam - 220.0);
        float distHaze = clamp(1.0 - exp(-effDist * uHazeDensity * 0.70), 0.0, 0.78);
        col = mix(col, uHazeColor, distHaze * 0.64);
        col = min(col, vec3(0.94));

        float topSoftCap = mix(1.0, 0.72 + 0.28 * smoothstep(0.20, 0.82, topBreakup), topDownView);
        float alpha = clamp(softSilhouette * vOpacity * nearDissolve * farFade * (0.58 + 0.32 * uCloudDensity) * topSoftCap, 0.0, 0.86);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(baseGeo, mat);
  const mesh = new THREE.InstancedMesh(baseGeo, mat, totalPuffs);
  disposables.push(mesh);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  for (let i = 0; i < totalPuffs; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;

  // ==========================================================================
  // STRATUM 1 — Mid-Altitude Altocumulus Wave Bands (cloudBaseY + 240m)
  // ==========================================================================
  const altoCellCount = Math.max(14, stratum1Cells.length);
  const lobesPerAlto = 3;
  const totalAltoPuffs = altoCellCount * lobesPerAlto;
  const aAltoOrigin = new Float32Array(totalAltoPuffs * 4);
  const aAltoShape = new Float32Array(totalAltoPuffs * 4);

  let altoIdx = 0;
  for (let c = 0; c < altoCellCount; c++) {
    const cell = c < stratum1Cells.length ? stratum1Cells[c] : null;
    const cx = cell ? cell.cx : (nextRand() - 0.5) * deckSpan;
    const cz = cell ? cell.cz : (nextRand() - 0.5) * deckSpan;
    const altY = cell ? cell.heightY : climate.cloudBaseY + 240 + (nextRand() - 0.5) * 34;
    const rx = cell ? cell.radiusX : 155 + nextRand() * 135;
    const rz = cell ? cell.radiusZ : 88 + nextRand() * 78;

    for (let l = 0; l < lobesPerAlto; l++) {
      const i4 = altoIdx * 4;
      const waveShift = (l - 1) * (rx * 0.46);
      aAltoOrigin[i4] = cx + waveShift * 0.85 + (nextRand() - 0.5) * 28;
      aAltoOrigin[i4 + 1] = altY + (l === 1 ? 6 : -3) + (nextRand() - 0.5) * 8;
      aAltoOrigin[i4 + 2] = cz - waveShift * 0.42 + (nextRand() - 0.5) * 24;
      aAltoOrigin[i4 + 3] = rx * (0.48 + nextRand() * 0.24);

      aAltoShape[i4] = 16 + nextRand() * 11; // thin lenticular/altocumulus vertical profile
      aAltoShape[i4 + 1] = rz * (0.44 + nextRand() * 0.24);
      aAltoShape[i4 + 2] = nextRand() * 100.0;
      aAltoShape[i4 + 3] = 0.36 + nextRand() * 0.22;
      altoIdx++;
    }
  }

  altoGeo.setAttribute('aAltoOrigin', new THREE.InstancedBufferAttribute(aAltoOrigin, 4));
  altoGeo.setAttribute('aAltoShape', new THREE.InstancedBufferAttribute(aAltoShape, 4));

  const altoUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uDeckSpan: { value: deckSpan },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uSunDir: { value: sunDirVec.clone() },
    uSunColor: { value: sunCol.clone() },
    uSkyZenith: { value: zenithCol.clone() },
    uSkyHorizon: { value: horizonCol.clone() },
    uHazeColor: { value: hazeCol.clone() },
    uHazeDensity: { value: hazeDensity },
    uCloudDensity: { value: climate.cloudDensity },
  };

  const altoMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: altoUniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aAltoOrigin;
      attribute vec4 aAltoShape;

      uniform float uTime;
      uniform float uDeckSpan;
      uniform vec3 uPlayerPos;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vLocalXZ;
      varying float vLocalY;
      varying float vSeed;
      varying float vOpacity;

      void main() {
        float halfSpan = uDeckSpan * 0.5;
        vec2 drifted = aAltoOrigin.xz + vec2(uTime * 5.2, uTime * 2.4);
        vec2 rel = mod(drifted - uPlayerPos.xz + halfSpan, uDeckSpan) - halfSpan;
        vec3 center = vec3(uPlayerPos.x + rel.x, aAltoOrigin.y, uPlayerPos.z + rel.y);

        float yaw = 0.42 + aAltoShape.z * 0.025;
        float cy = cos(yaw);
        float sy = sin(yaw);
        vec3 scaled = vec3(position.x * aAltoOrigin.w, position.y * aAltoShape.x, position.z * aAltoShape.y);
        vec3 rotP = vec3(scaled.x * cy + scaled.z * sy, scaled.y, -scaled.x * sy + scaled.z * cy);
        vec3 invScale = vec3(
          1.0 / max(aAltoOrigin.w, 1e-3),
          1.0 / max(aAltoShape.x, 1e-3),
          1.0 / max(aAltoShape.y, 1e-3)
        );
        vec3 nScaled = normal * invScale;
        vec3 rotN = normalize(vec3(nScaled.x * cy + nScaled.z * sy, nScaled.y, -nScaled.x * sy + nScaled.z * cy));

        vec3 wp = center + rotP;
        vec3 localDir = normalize(position);
        vWorldPos = wp;
        vWorldNormal = rotN;
        vLocalXZ = localDir.xz;
        vLocalY = localDir.y;
        vSeed = aAltoShape.z;
        vOpacity = aAltoShape.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uCloudDensity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vLocalXZ;
      varying float vLocalY;
      varying float vSeed;
      varying float vOpacity;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        // Dissolve shallow lookdown cloud dome edges (V.y > 0.02) while leaving upward sky clouds (V.y <= 0) untouched
        float topDownView = smoothstep(0.02, 0.28, V.y);
        // Wind-sheared mackerel-sky wave rib pattern
        float waveRib = 0.5 + 0.5 * sin(dot(vWorldPos.xz, vec2(0.042, 0.024)) + vSeed);
        float wisp = fbm3Fast(vWorldPos * vec3(0.015, 0.036, 0.022) + vec3(vSeed * 0.31));
        float topBreakup = 0.5;
        if (topDownView > 0.005) {
          float topAnvil = fbm3Fast(vWorldPos * vec3(0.026, 0.045, 0.026) + vec3(-vSeed * 0.37, wisp * 1.35, vSeed * 0.19));
          topBreakup = clamp(topAnvil * 0.62 + wisp * 0.38, 0.0, 1.0);
        }
        float radXZ = length(vLocalXZ) * mix(1.0, 0.76 + 0.48 * (1.0 - topBreakup), topDownView);
        float rimFade = (1.0 - smoothstep(mix(0.32, 0.16, topDownView), mix(0.80, 0.62, topDownView), radXZ)) * smoothstep(0.12, 0.45, abs(vLocalY));
        float softEdge = pow(ndotv, 1.65) * smoothstep(0.14, 0.56, ndotv * (0.45 + 0.35 * wisp + 0.20 * waveRib)) * rimFade;

        float nearFade = smoothstep(20.0, 75.0, distToCam);
        float farFade = 1.0 - smoothstep(1700.0, 2380.0, distToCam);
        if (softEdge * nearFade * farFade < 0.008) discard;

        float sunLit = smoothstep(-0.35, 0.80, dot(N, uSunDir) + (wisp - 0.5) * 0.30);
        float cosTheta = dot(viewDir, uSunDir);
        float mieSilver = min(hgPhase(cosTheta, 0.76), 5.5) * 0.14;

        vec3 shadeCol = mix(uSkyZenith * 0.46 + vec3(0.12, 0.16, 0.26), uSkyHorizon * 0.88, 0.58);
        vec3 litCol = mix(vec3(0.96, 0.96, 0.95), uSunColor * 1.04, 0.52);
        shadeCol = mix(shadeCol, litCol * 0.84, topDownView * 0.65);
        vec3 col = mix(shadeCol, litCol, 0.32 + 0.68 * sunLit) + uSunColor * mieSilver;

        float effDist = max(0.0, distToCam - 240.0);
        float distHaze = clamp(1.0 - exp(-effDist * uHazeDensity * 0.62), 0.0, 0.76);
        col = min(mix(col, uHazeColor, distHaze * 0.60), vec3(0.94));

        float topSoftCap = mix(1.0, 0.38 + 0.62 * smoothstep(0.28, 0.78, topBreakup), topDownView);
        float alpha = clamp(softEdge * vOpacity * nearFade * farFade * (0.45 + 0.35 * uCloudDensity) * topSoftCap, 0.0, 0.58);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(altoGeo, altoMat);
  const stratum1Mesh = new THREE.InstancedMesh(altoGeo, altoMat, totalAltoPuffs);
  disposables.push(stratum1Mesh);
  stratum1Mesh.frustumCulled = false;
  stratum1Mesh.renderOrder = 4;
  for (let i = 0; i < totalAltoPuffs; i++) {
    stratum1Mesh.setMatrixAt(i, ident);
  }
  stratum1Mesh.instanceMatrix.needsUpdate = true;

  // ==========================================================================
  // STRATUM 2 — High-Altitude Cirrus Ice-Crystal Filaments (cloudBaseY + 580m)
  // ==========================================================================
  const cirrusCellCount = Math.max(12, stratum2Cells.length);
  const streaksPerCirrus = 3;
  const totalCirrusStreaks = cirrusCellCount * streaksPerCirrus;
  const aCirrusOrigin = new Float32Array(totalCirrusStreaks * 4);
  const aCirrusShape = new Float32Array(totalCirrusStreaks * 4);

  let cirrusIdx = 0;
  for (let c = 0; c < cirrusCellCount; c++) {
    const cell = c < stratum2Cells.length ? stratum2Cells[c] : null;
    const cx = cell ? cell.cx : (nextRand() - 0.5) * deckSpan;
    const cz = cell ? cell.cz : (nextRand() - 0.5) * deckSpan;
    const altY = cell ? cell.heightY : climate.cloudBaseY + 580 + (nextRand() - 0.5) * 44;
    const rx = cell ? cell.radiusX : 230 + nextRand() * 190;
    const rz = cell ? cell.radiusZ : 62 + nextRand() * 54;

    for (let s = 0; s < streaksPerCirrus; s++) {
      const i4 = cirrusIdx * 4;
      const offset = (s - 1) * 58;
      aCirrusOrigin[i4] = cx + offset * 0.7 + (nextRand() - 0.5) * 40;
      aCirrusOrigin[i4 + 1] = altY + s * 6;
      aCirrusOrigin[i4 + 2] = cz - offset * 0.5 + (nextRand() - 0.5) * 35;
      aCirrusOrigin[i4 + 3] = rx * (0.65 + nextRand() * 0.35);

      aCirrusShape[i4] = 7.5 + nextRand() * 5.5; // gossamer-thin ice filament thickness
      aCirrusShape[i4 + 1] = rz * (0.45 + nextRand() * 0.30);
      aCirrusShape[i4 + 2] = nextRand() * 100.0;
      aCirrusShape[i4 + 3] = 0.24 + nextRand() * 0.16;
      cirrusIdx++;
    }
  }

  cirrusGeo.setAttribute('aCirrusOrigin', new THREE.InstancedBufferAttribute(aCirrusOrigin, 4));
  cirrusGeo.setAttribute('aCirrusShape', new THREE.InstancedBufferAttribute(aCirrusShape, 4));

  const cirrusUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uDeckSpan: { value: deckSpan },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uSunDir: { value: sunDirVec.clone() },
    uSunColor: { value: sunCol.clone() },
    uSkyHorizon: { value: horizonCol.clone() },
    uHazeColor: { value: hazeCol.clone() },
  };

  const cirrusMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: cirrusUniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aCirrusOrigin;
      attribute vec4 aCirrusShape;

      uniform float uTime;
      uniform float uDeckSpan;
      uniform vec3 uPlayerPos;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vLocalXZ;
      varying float vLocalY;
      varying float vSeed;
      varying float vOpacity;

      void main() {
        float halfSpan = uDeckSpan * 0.5;
        vec2 drifted = aCirrusOrigin.xz + vec2(uTime * 5.2, uTime * 2.4);
        vec2 rel = mod(drifted - uPlayerPos.xz + halfSpan, uDeckSpan) - halfSpan;
        vec3 center = vec3(uPlayerPos.x + rel.x, aCirrusOrigin.y, uPlayerPos.z + rel.y);

        float yaw = 0.48 + sin(aCirrusShape.z) * 0.22;
        float cy = cos(yaw);
        float sy = sin(yaw);
        vec3 scaled = vec3(position.x * aCirrusOrigin.w, position.y * aCirrusShape.x, position.z * aCirrusShape.y);
        vec3 rotP = vec3(scaled.x * cy + scaled.z * sy, scaled.y, -scaled.x * sy + scaled.z * cy);
        vec3 invScale = vec3(
          1.0 / max(aCirrusOrigin.w, 1e-3),
          1.0 / max(aCirrusShape.x, 1e-3),
          1.0 / max(aCirrusShape.y, 1e-3)
        );
        vec3 nScaled = normal * invScale;
        vec3 rotN = normalize(vec3(nScaled.x * cy + nScaled.z * sy, nScaled.y, -nScaled.x * sy + nScaled.z * cy));

        vec3 wp = center + rotP;
        vec3 localDir = normalize(position);
        vWorldPos = wp;
        vWorldNormal = rotN;
        vLocalXZ = localDir.xz;
        vLocalY = localDir.y;
        vSeed = aCirrusShape.z;
        vOpacity = aCirrusShape.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vLocalXZ;
      varying float vLocalY;
      varying float vSeed;
      varying float vOpacity;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        // Fibrous mares-tail high-altitude ice-crystal streaks
        vec2 streakUv = vec2(
          dot(vWorldPos.xz, vec2(0.018, 0.008)) + vSeed,
          dot(vWorldPos.xz, vec2(-0.008, 0.052)) - vSeed * 0.5
        );
        float fiber = ridgedNoise2(streakUv * 1.45) * 0.62 + fbm2Fast(streakUv) * 0.38;
        float rimFade = (1.0 - smoothstep(0.32, 0.80, length(vLocalXZ))) * smoothstep(0.12, 0.45, abs(vLocalY));
        float softFilament = pow(ndotv, 1.50) * smoothstep(0.32, 0.78, fiber * (0.45 + 0.55 * ndotv)) * rimFade;

        float nearFade = smoothstep(35.0, 110.0, distToCam);
        float farFade = 1.0 - smoothstep(1850.0, 2650.0, distToCam);
        if (softFilament * nearFade * farFade < 0.006) discard;

        float cosTheta = dot(viewDir, uSunDir);
        float goldenGlow = 0.55 + 0.45 * smoothstep(-0.3, 0.95, cosTheta) + min(hgPhase(cosTheta, 0.80), 4.5) * 0.14;
        vec3 cirrusCol = mix(uSkyHorizon, uSunColor, 0.66) * (0.86 + 0.16 * goldenGlow);
        cirrusCol = min(mix(cirrusCol, uHazeColor, 0.18), vec3(0.94));

        float alpha = clamp(softFilament * vOpacity * nearFade * farFade, 0.0, 0.38);
        gl_FragColor = vec4(cirrusCol, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(cirrusGeo, cirrusMat);
  const stratum2Mesh = new THREE.InstancedMesh(cirrusGeo, cirrusMat, totalCirrusStreaks);
  disposables.push(stratum2Mesh);
  stratum2Mesh.frustumCulled = false;
  stratum2Mesh.renderOrder = 3;
  for (let i = 0; i < totalCirrusStreaks; i++) {
    stratum2Mesh.setMatrixAt(i, ident);
  }
  stratum2Mesh.instanceMatrix.needsUpdate = true;

  // ==========================================================================
  // Volumetric Crepuscular Sun Shafts / God-Rays (Integrated in lockstep!)
  // ==========================================================================
  const godRaysHandle = buildVolumetricGodRays(climate, undefined, disposables);

  // Attach Stratum 1, Stratum 2, and God-Rays directly to `mesh` so `worldGroup.add(cloudDeckHandle.mesh)`
  // renders all 3 cloud strata and crepuscular sun shafts automatically!
  mesh.add(stratum1Mesh, stratum2Mesh);
  if (godRaysHandle) {
    mesh.add(godRaysHandle.mesh);
  }

  let lastSortX = Number.NaN;
  let lastSortY = Number.NaN;
  let lastSortZ = Number.NaN;
  let lastSortTime = Number.NaN;

  // Zero-allocation in-place back-to-front camera-distance sorting of Stratum-0 cumulus clusters
  const sortCumulusClustersBackToFront = (
    simTime: number,
    px: number,
    py: number,
    pz: number
  ): void => {
    const moveSq =
      (px - lastSortX) * (px - lastSortX) +
      (py - lastSortY) * (py - lastSortY) +
      (pz - lastSortZ) * (pz - lastSortZ);
    const dtSort = Math.abs(simTime - lastSortTime);
    if (moveSq < 36.0 && dtSort < 0.25) {
      return;
    }
    lastSortX = px;
    lastSortY = py;
    lastSortZ = pz;
    lastSortTime = simTime;

    const driftX = simTime * CLOUD_WIND_VX;
    const driftZ = simTime * CLOUD_WIND_VZ;

    for (let c = 0; c < clusterCount; c++) {
      let rx = ((clusterCentersX[c] + driftX - px + halfSpan) % deckSpan);
      if (rx < 0) rx += deckSpan;
      rx -= halfSpan;

      let rz = ((clusterCentersZ[c] + driftZ - pz + halfSpan) % deckSpan);
      if (rz < 0) rz += deckSpan;
      rz -= halfSpan;

      const dy = clusterCentersY[c] - py;
      clusterDistSq[c] = rx * rx + dy * dy + rz * rz;
    }

    // In-place Insertion Sort (descending distance: farthest cluster first, nearest last)
    let orderChanged = !Number.isFinite(moveSq);
    for (let i = 1; i < clusterCount; i++) {
      const keyCluster = clusterOrder[i];
      const keyDist = clusterDistSq[keyCluster];
      let j = i - 1;
      while (j >= 0 && clusterDistSq[clusterOrder[j]] < keyDist) {
        clusterOrder[j + 1] = clusterOrder[j];
        j--;
        orderChanged = true;
      }
      clusterOrder[j + 1] = keyCluster;
    }

    if (!orderChanged) return;

    const floatsPerCluster = lobesPerCluster * 4;
    for (let sortedIdx = 0; sortedIdx < clusterCount; sortedIdx++) {
      const srcBase = clusterOrder[sortedIdx] * floatsPerCluster;
      const dstBase = sortedIdx * floatsPerCluster;
      for (let f = 0; f < floatsPerCluster; f++) {
        aPuffOrigin[dstBase + f] = basePuffOrigin[srcBase + f];
        aPuffShape[dstBase + f] = basePuffShape[srcBase + f];
      }
    }
    originAttr.needsUpdate = true;
    shapeAttr.needsUpdate = true;
  };

  sortCumulusClustersBackToFront(0, 0, 200, 0);

  return {
    mesh,
    uniforms,
    strataMeshes: [mesh, stratum1Mesh, stratum2Mesh],
    godRaysMesh: godRaysHandle?.mesh,
    godRaysUniforms: godRaysHandle?.uniforms,
    setGodRayCount(count: number): void {
      godRaysHandle?.setGodRayCount?.(count);
    },
    update(simTime, playerPos): void {
      uniforms.uTime.value = simTime;
      (uniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);

      altoUniforms.uTime.value = simTime;
      (altoUniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);

      cirrusUniforms.uTime.value = simTime;
      (cirrusUniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);

      godRaysHandle?.update(simTime, playerPos);
      sortCumulusClustersBackToFront(simTime, playerPos.x, playerPos.y, playerPos.z);
    },
  };
}

// ============================================================================
// 7. Realistic Climate Weather Particles (Rain Streaks, Sand Motes, Snow, Spray)
// ============================================================================

export function buildClimateWeatherParticles(
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): WeatherParticlesHandle {
  const count = 820;
  // Thin crossed-plane streak quad for crisp wind-slanted rain, sand, snow & spray
  const baseGeo = new THREE.PlaneGeometry(0.14, 1.0);
  const aSeed = new Float32Array(count * 4);

  let rng = 197942 >>> 0;
  const nextRand = (): number => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  for (let i = 0; i < count; i++) {
    const i4 = i * 4;
    aSeed[i4] = nextRand();
    aSeed[i4 + 1] = nextRand();
    aSeed[i4 + 2] = nextRand();
    aSeed[i4 + 3] = 0.6 + nextRand() * 0.8;
  }
  baseGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 4));

  const climateIdStr = climate.id as string;
  const mode =
    climateIdStr === 'tropical_jungle'
      ? 0.0 // Tropical slanted rain streaks
      : climateIdStr === 'arid_desert'
        ? 1.0 // Blowing golden desert sand motes
        : climateIdStr === 'open_ocean'
          ? 2.0 // Sparkling sea-spray mist when low over waves
          : climateIdStr === 'alpine_mountains' || climateIdStr === 'twilight_ridge'
            ? 3.0 // Crisp alpine / twilight mist & snow crystals
            : climateIdStr === 'volcanic_caldera'
              ? 5.0 // Drifting volcanic ember sparks & warm ash flakes
              : climateIdStr === 'polar_aurora'
                ? 6.0 // Crisp polar sea-level snow & ice crystals
                : 4.0; // Grand traverse adaptive weather

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3(0, 200, 0) },
    uPlayerAgl: { value: 200 },
    uOverWater: { value: 0 },
    uMode: { value: mode },
    uRainIntensity: { value: climate.rainIntensity },
    uDustIntensity: { value: climate.dustIntensity },
    uCloudTopY: { value: climate.cloudTopY },
    uSunColor: { value: new THREE.Color(climate.sunColorHex) },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform float uPlayerAgl;
      uniform float uOverWater;
      uniform float uMode;
      uniform float uRainIntensity;
      uniform float uDustIntensity;
      uniform float uCloudTopY;

      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vTint;

      void main() {
        vUv = uv;

        vec3 box = vec3(190.0, 110.0, 190.0);
        vec3 vel;
        float streakW = 0.14;
        float streakH = 1.0;
        float baseAlpha = 0.0;
        vec3 tint = vec3(0.90, 0.95, 1.0);

        // Determine current climate particle kinematics
        bool isVolcanicEmber = uMode > 4.5 && uMode < 5.5;
        bool isPolarSnow = uMode > 5.5;
        bool isRain = (uMode < 0.5) || (uMode > 3.5 && uMode < 4.5 && uRainIntensity > 0.28);
        bool isDust = (uMode > 0.5 && uMode < 1.5) || (uMode > 3.5 && uMode < 4.5 && uDustIntensity > 0.25 && uOverWater < 0.5);
        bool isSpray = (uMode > 1.5 && uMode < 2.5) || (!isVolcanicEmber && !isPolarSnow && uOverWater > 0.5 && uPlayerAgl < 38.0);

        if (isVolcanicEmber) {
          // Rising warm glowing magma embers mixed with gently drifting dark ash
          bool hotEmber = aSeed.z > 0.62;
          vel = vec3(
            3.8 + sin(uTime * 1.1 + aSeed.x * 16.0) * 2.8,
            hotEmber ? (6.5 + aSeed.w * 4.5) : (-1.6 - aSeed.w * 1.4),
            2.4 + cos(uTime * 0.9 + aSeed.y * 14.0) * 2.6
          );
          streakW = (hotEmber ? 0.34 : 0.42) * aSeed.w;
          streakH = (hotEmber ? 0.42 : 0.36) * aSeed.w;
          baseAlpha = hotEmber ? 0.58 : 0.30;
          tint = hotEmber ? vec3(1.18, 0.44, 0.12) : vec3(0.28, 0.22, 0.20);
        } else if (isPolarSnow) {
          // Crisp swirling arctic ice crystals down to sea level
          vel = vec3(
            4.2 + sin(uTime * 0.95 + aSeed.x * 19.0) * 3.1,
            -3.8 - aSeed.w * 2.2,
            2.6 + cos(uTime * 0.85 + aSeed.z * 17.0) * 2.6
          );
          streakW = 0.34 * aSeed.w;
          streakH = 0.34 * aSeed.w;
          baseAlpha = 0.34;
          tint = mix(vec3(0.84, 0.95, 1.0), vec3(0.55, 0.98, 0.84), step(0.76, aSeed.z) * 0.45);
        } else if (isSpray && uOverWater > 0.5 && uPlayerAgl < 42.0) {
          // Sparkling sea-spray mist rising off waves when skimming low!
          vel = vec3(6.5, 4.5 + aSeed.w * 3.5, 4.0);
          streakW = 0.65 * aSeed.w;
          streakH = 0.85 * aSeed.w;
          baseAlpha = (1.0 - smoothstep(4.0, 42.0, uPlayerAgl)) * 0.44;
          tint = vec3(0.86, 0.96, 1.0);
        } else if (isRain) {
          // Slanted translucent silver tropical rain streaks
          vel = vec3(-7.5, -36.0 - aSeed.w * 12.0, -4.5);
          streakW = 0.11;
          streakH = 3.2 + aSeed.w * 2.2;
          float underCloud = 1.0 - smoothstep(uCloudTopY - 30.0, uCloudTopY + 35.0, uPlayerPos.y);
          baseAlpha = clamp(uRainIntensity * 0.58 * underCloud, 0.0, 0.52);
          tint = vec3(0.82, 0.92, 0.96);
        } else if (isDust) {
          // Wind-blown golden desert sand motes & streaks
          vel = vec3(16.0 + aSeed.w * 8.0, -1.8 + sin(uTime * 1.4 + aSeed.x * 12.0) * 1.5, 6.0);
          streakW = 0.34 * aSeed.w;
          streakH = 0.42 * aSeed.w;
          float lowDust = 1.0 - smoothstep(45.0, 320.0, uPlayerAgl);
          baseAlpha = clamp(uDustIntensity * 0.46 * lowDust, 0.0, 0.42);
          tint = vec3(0.92, 0.74, 0.48);
        } else {
          // Crisp alpine snow / high-altitude ice crystals
          vel = vec3(
            3.2 + sin(uTime * 0.9 + aSeed.x * 18.0) * 2.4,
            -4.2 - aSeed.w * 2.2,
            2.2 + cos(uTime * 0.8 + aSeed.z * 16.0) * 2.4
          );
          streakW = 0.36 * aSeed.w;
          streakH = 0.36 * aSeed.w;
          float highAlt = smoothstep(105.0, 210.0, uPlayerPos.y);
          baseAlpha = (0.14 + 0.24 * highAlt);
          tint = vec3(0.92, 0.96, 1.0);
        }

        // Seamless wrapping volume centered on player
        vec3 basePos = aSeed.xyz * box + vel * uTime;
        vec3 rel = mod(basePos - uPlayerPos + box * 0.5, box) - box * 0.5;
        vec3 worldCenter = uPlayerPos + rel;

        // Billboard quad around camera right & velocity-slanted up axis (safe at zenith/nadir)
        vec3 toCam = normalize(cameraPosition - worldCenter);
        vec3 upAxis = isRain ? normalize(-vel) : vec3(0.0, 1.0, 0.0);
        vec3 rawRight = cross(upAxis, toCam);
        vec3 rightAxis = length(rawRight) > 0.001 ? normalize(rawRight) : vec3(1.0, 0.0, 0.0);
        vec3 billboardUp = cross(toCam, rightAxis);

        vec3 wp = worldCenter + rightAxis * (position.x * streakW) + billboardUp * (position.y * streakH);

        float dist = length(worldCenter - cameraPosition);
        float distEnv = smoothstep(5.5, 18.0, dist) * (1.0 - smoothstep(42.0, 105.0, dist));
        vAlpha = baseAlpha * distEnv;
        vTint = tint;

        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunColor;
      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vTint;

      void main() {
        if (vAlpha < 0.01) discard;
        vec2 p = vUv * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float soft = exp(-r2 * 2.6);
        vec3 col = min(vTint * mix(vec3(0.84), uSunColor, 0.45), vec3(0.85));
        gl_FragColor = vec4(col, vAlpha * soft);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(baseGeo, mat);
  const mesh = new THREE.InstancedMesh(baseGeo, mat, count);
  disposables.push(mesh);
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return {
    mesh,
    uniforms,
    update(simTime, playerPos, playerAgl, overWater, rainAmount, dustAmount): void {
      uniforms.uTime.value = simTime;
      (uniforms.uPlayerPos.value as THREE.Vector3).set(playerPos.x, playerPos.y, playerPos.z);
      uniforms.uPlayerAgl.value = playerAgl;
      uniforms.uOverWater.value = overWater ? 1.0 : 0.0;
      if (Number.isFinite(rainAmount) && rainAmount >= 0) {
        uniforms.uRainIntensity.value = rainAmount;
      }
      if (Number.isFinite(dustAmount) && dustAmount >= 0) {
        uniforms.uDustIntensity.value = dustAmount;
      }
    },
  };
}
