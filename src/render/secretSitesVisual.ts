/**
 * D7 3D visual builder for all 16 Tier-3 hidden secret sites from `src/sim/discoveryAtlas.ts`
 * (2 per world across all 8 worlds: 1 `inner_mid` + 1 `outer_frontier`).
 *
 * Design guarantees:
 * - Strictly `<= 8` drawables per world (target: 6 = 3 batched static PBR meshes via
 *   `batchStaticSubtree` + 1 subtle emissive inlay mesh + 1 volumetric tell mesh + 1 kinetic
 *   `InstancedMesh` for circling `wildlife_line` wings / drifting motes).
 * - Deep battered foundation skirts reaching strictly below sampled surrounding terrain
 *   (including steep ridges and deep abyssal seamounts) so no site ever floats.
 * - Restrained emissive glow strictly `<= 0.90` (default cap `0.85`) to prevent whiteout bloom.
 * - Zero GLSL ES reserved words, zero dead uniforms, zero inverted `smoothstep` bounds.
 * - Zero per-frame heap allocations in `update()`.
 * - Clean, idempotent `dispose()`.
 * - Strictly NO registration onto `2:NAV` radar or `KeyR` waypoint cycling.
 */

import * as THREE from 'three';
import {
  batchStaticSubtree,
  countSceneDrawables,
} from '../perf/geometryOptimizer';
import { setUniformIfChanged } from '../perf/shaderOptimizer';
import {
  getSecretsForWorld,
  type SecretClaimMode,
  type SecretSiteDef,
  type SecretSiteId,
  type WorldTellKind,
} from '../sim/discoveryAtlas';
import type { ClimateConfig } from '../sim/climate';
import type { FlightWorld } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import { RegionTerrain } from '../sim/regionTerrain';
import { getTerrainPreset, type TerrainBiomeId, type TerrainField } from '../sim/terrain';
import {
  CONTACT_AO_GLSL,
  createContactAOUniforms,
  updateContactOccluders,
  type ContactAOUniforms,
  type ContactOccludersInput,
} from './ambientOcclusion';
import {
  AERIAL_FOG_GLSL,
  DEFAULT_AERIAL_FOG_MAX_OPACITY,
  DEFAULT_AERIAL_FOG_ONSET_DIST,
  DEFAULT_AERIAL_FOG_SCALE_HEIGHT,
} from './atmosphericFog';
import {
  createPlanarClipUniforms,
  enableReflectionLayer,
  registerPlanarClipTarget,
  type PlanarClipUniforms,
} from './planarReflection';

export const SECRET_SITES_MAX_DRAWABLES = 8;
export const SECRET_SITES_MAX_EMISSIVE = 0.9;
export const SECRET_SITES_DEFAULT_EMISSIVE_CAP = 0.85;
export const SECRET_SITES_SKIRT_EMBED_MARGIN_M = 10;
export const SECRET_SITES_MIN_SKIRT_DEPTH_M = 16;
export const SECRET_SITES_SOLID_CACHE_KEY = 'secret-sites-pbr-fog-v1';

const WORLD_TO_BIOME: Readonly<Record<FlightWorld, TerrainBiomeId>> = Object.freeze({
  calibration: 'aurelia_mesa',
  twin_mirrors: 'saturnia_spires',
  roche_slingshot: 'orion_ridge',
  grand_harmonic: 'hyperion_trench',
  velvet_shear: 'calypso_canyon',
  vulcan_caldera: 'obsidian_caldera',
  borealis_fjord: 'aurora_fjord',
  free_flight: 'orrery_lab',
});

export interface SecretSitesAtmosphere {
  sunDir: readonly [number, number, number];
  sunColor: number;
  hazeColor: number;
  skyHorizon: number;
  hazeDensity: number;
  valleyBaseY: number;
  dustFactor: number;
}

const SECRET_ATMOSPHERE_DEFAULTS: Readonly<Record<FlightWorld, SecretSitesAtmosphere>> = {
  calibration: {
    sunDir: [0.58, 0.56, 0.59],
    sunColor: 0xffe4bc,
    hazeColor: 0x9ab8cf,
    skyHorizon: 0xc2d4e2,
    hazeDensity: 0.00022,
    valleyBaseY: 12,
    dustFactor: 0.08,
  },
  twin_mirrors: {
    sunDir: [0.52, 0.68, 0.52],
    sunColor: 0xffe7c2,
    hazeColor: 0x7cb0c4,
    skyHorizon: 0xaad2df,
    hazeDensity: 0.00020,
    valleyBaseY: 42,
    dustFactor: 0.06,
  },
  roche_slingshot: {
    sunDir: [0.48, 0.62, -0.62],
    sunColor: 0xf4dfbd,
    hazeColor: 0x8ea6bc,
    skyHorizon: 0xb6c7d6,
    hazeDensity: 0.00018,
    valleyBaseY: 20,
    dustFactor: 0.14,
  },
  grand_harmonic: {
    sunDir: [0.62, 0.48, 0.62],
    sunColor: 0xffd39c,
    hazeColor: 0xcab89d,
    skyHorizon: 0xe3cfb2,
    hazeDensity: 0.00028,
    valleyBaseY: 14,
    dustFactor: 0.48,
  },
  velvet_shear: {
    sunDir: [-0.55, 0.44, 0.71],
    sunColor: 0xffc69e,
    hazeColor: 0x748ca0,
    skyHorizon: 0x9eb2c4,
    hazeDensity: 0.00024,
    valleyBaseY: 26,
    dustFactor: 0.22,
  },
  vulcan_caldera: {
    sunDir: [0.46, 0.42, -0.78],
    sunColor: 0xffb37c,
    hazeColor: 0x5c473e,
    skyHorizon: 0x8c634f,
    hazeDensity: 0.00034,
    valleyBaseY: 16,
    dustFactor: 0.42,
  },
  borealis_fjord: {
    sunDir: [0.36, 0.34, 0.87],
    sunColor: 0xd9ecff,
    hazeColor: 0x6f8fa8,
    skyHorizon: 0x93b4cc,
    hazeDensity: 0.00024,
    valleyBaseY: 20,
    dustFactor: 0.05,
  },
  free_flight: {
    sunDir: [0.55, 0.55, 0.63],
    sunColor: 0xffdfba,
    hazeColor: 0x93b0c4,
    skyHorizon: 0xbad0de,
    hazeDensity: 0.00021,
    valleyBaseY: 24,
    dustFactor: 0.12,
  },
};

export interface SecretSitesNearShadowUniforms {
  uNearSunShadowMap: { value: THREE.Texture };
  uNearSunShadowMatrix: { value: THREE.Matrix4 };
  uHasNearSunShadow: { value: number };
  uNearShadowRadius: { value: number };
  uNearShadowCenter: { value: THREE.Vector3 };
  uShadowTapCount: { value: number };
}

export interface SecretSiteBuildOptions {
  /** TerrainField (typically extended RegionTerrain) used to ground foundation skirts. */
  terrain?: TerrainField;
  /** Whether outer frontier crown-pad secrets are built (defaults to terrain.extended if boolean, else true). */
  extended?: boolean;
  /** Optional initial water plane Y for planar reflection clipping. */
  waterLevel?: number;
  /** Optional overrides for shared aerial fog uniforms. */
  atmosphere?: Partial<SecretSitesAtmosphere>;
  /** Optional shared 4-slot contact-AO uniform bag from `worldRenderer.ts`. */
  contactAOUniforms?: ContactAOUniforms;
  /** Optional shared near-sun CSM shadow uniform bag (`±18m` cascade). */
  nearShadowUniforms?: Partial<SecretSitesNearShadowUniforms>;
  /** Optional shared disposables list; disposal stays idempotent. */
  disposables?: Array<{ dispose(): void }>;
  /** Whether primary stone and metal silhouettes cast shadows (default true). */
  castShadow?: boolean;
  /** Whether primary stone and metal silhouettes receive shadows (default true). */
  receiveShadow?: boolean;
  /** Register static hero meshes onto Layer-2 planar water reflections (default true). */
  enableReflections?: boolean;
  /** Optional root group name (default `secret_sites_${worldId}`). */
  name?: string;
  /** Ceiling on tell emissive brightness, clamped to `<= 0.90` (default `0.85`). */
  maxEmissive?: number;
}

export interface SecretSiteMeta {
  readonly id: SecretSiteId;
  readonly worldId: FlightWorld;
  readonly band: 'inner_mid' | 'outer_frontier';
  readonly tellKind: WorldTellKind;
  readonly claimMode: SecretClaimMode;
  readonly pos: Readonly<{ x: number; y: number; z: number }>;
  readonly groundMinY: number;
  readonly skirtBottomY: number;
  readonly topY: number;
  readonly radiusM: number;
}

export interface SecretSitesVisualHandle {
  readonly worldId: FlightWorld;
  readonly group: THREE.Group;
  readonly sites: readonly SecretSiteMeta[];
  readonly drawableCount: number;
  readonly shadowCasterCount: number;
  readonly maxEmissive: number;
  readonly emissiveMaterial: THREE.ShaderMaterial;
  readonly volumetricMaterial: THREE.ShaderMaterial;
  readonly sunGlintMaterial: THREE.ShaderMaterial | null;
  readonly tellInstancedMesh: THREE.InstancedMesh | null;
  readonly contactAOUniforms: ContactAOUniforms;
  update(simTime: number, playerPos?: THREE.Vector3): void;
  setDiscoveredMask(discoveredIds: ReadonlySet<string>): void;
  setContactOccluders(input: ContactOccludersInput): void;
  setNearSunShadow(
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    center?: { x: number; y: number; z: number } | null,
    radiusM?: number
  ): void;
  setShadowTapCount(taps: number): void;
  setSunDir(dir: { x: number; y: number; z: number }): void;
  applyClimate(climate: ClimateConfig): void;
  getDrawableCount(): number;
  isDisposed(): boolean;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// GLSL Shaders (zero reserved words, zero dead uniforms, zero inverted smoothstep)
// ---------------------------------------------------------------------------

export const SECRET_TELL_EMISSIVE_VERT = /* glsl */ `
  attribute vec2 aTellPulse;
  attribute float aSiteIdx;

  varying vec3 vTint;
  varying vec2 vPulse;
  varying float vLocalY;
  varying float vSiteIdx;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vTint = color;
    vPulse = aTellPulse;
    vLocalY = position.y;
    vSiteIdx = aSiteIdx;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec3 wn = mat3(modelMatrix) * normal;
    vWorldNormal = normalize(wn + vec3(0.0, 1e-6, 0.0));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const SECRET_TELL_EMISSIVE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;
  uniform vec2 uSiteFade;
  uniform float uIsPlanarPass;
  uniform float uWaterClipY;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uHazeColor;
  uniform vec3 uSkyHorizon;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;
  uniform float uDustFactor;

  varying vec3 vTint;
  varying vec2 vPulse;
  varying float vLocalY;
  varying float vSiteIdx;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  ${AERIAL_FOG_GLSL}

  void main() {
    if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;
    vec3 N = normalize(vWorldNormal + vec3(0.0, 1e-6, 0.0));
    vec3 V = normalize(cameraPosition - vWorldPos + vec3(0.0, 1e-6, 0.0));
    float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndotv, 0.0), 2.35);

    vec3 sunN = normalize(uSunDir + vec3(0.0, 1e-6, 0.0));
    float sunWrap = clamp(dot(N, sunN) * 0.5 + 0.5, 0.0, 1.0);
    float hemi = 0.5 + 0.5 * N.y;

    float wave = 0.5 + 0.5 * sin(uTime * vPulse.y * 6.2831853 + vPulse.x + vLocalY * 0.14);
    float caustic = 0.86 + 0.14 * sin(vWorldPos.x * 0.95 + uTime * 2.0 + vPulse.x)
      * cos(vWorldPos.z * 1.05 - uTime * 1.55 + vLocalY * 0.35);
    float shimmer = (0.38 + 0.48 * wave) * caustic;

    float cap = clamp(uMaxEmissive, 0.0, 0.90);
    float siteFade = vSiteIdx < 0.5 ? uSiteFade.x : uSiteFade.y;
    float fade = clamp(siteFade, 0.15, 1.0);

    vec3 coreTint = vTint * (0.30 + 0.34 * hemi + 0.28 * sunWrap);
    vec3 rimTint = mix(vTint, mix(uSkyHorizon, uSunColor, 0.35), 0.32) * (0.65 + 0.45 * fresnel);
    vec3 shaded = mix(coreTint, rimTint, clamp(0.18 + 0.78 * fresnel, 0.0, 1.0));
    vec3 col = clamp(shaded * shimmer * cap * fade, vec3(0.0), vec3(0.90));
    vec3 fogged = evalAerialVolumetricFog(
      col,
      cameraPosition,
      vWorldPos,
      uSunDir,
      uSunColor,
      uHazeColor,
      uSkyHorizon,
      uHazeDensity,
      uValleyBaseY,
      ${DEFAULT_AERIAL_FOG_SCALE_HEIGHT.toFixed(1)},
      ${DEFAULT_AERIAL_FOG_ONSET_DIST.toFixed(1)},
      0.85,
      uDustFactor,
      ${DEFAULT_AERIAL_FOG_MAX_OPACITY.toFixed(2)}
    );
    gl_FragColor = vec4(clamp(fogged, vec3(0.0), vec3(0.90)), 1.0);
  }
`;

export const SECRET_TELL_VOLUMETRIC_VERT = /* glsl */ `
  attribute vec4 aTellMeta;
  attribute float aSiteIdx;

  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vTint;
  varying vec4 vMeta;
  varying float vSiteIdx;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vTint = color;
    vMeta = aTellMeta;
    vSiteIdx = aSiteIdx;

    vec3 pos = position;
    float kind = aTellMeta.x;
    float phase = aTellMeta.y;
    float sway = aTellMeta.z;
    float rise = smoothstep(0.0, 1.0, uv.y);

    if (kind < 0.5) {
      // Aurora curtain sway
      float drift = sin(uv.y * 4.2 - uTime * 0.85 + phase) * 0.65
        + cos(uv.x * 5.0 + uTime * 0.55 - phase * 0.7) * 0.35;
      pos.x += drift * sway * rise;
      pos.z += cos(uv.y * 3.1 - uTime * 0.62 + phase * 1.3) * sway * 0.55 * rise;
    } else if (kind < 1.5) {
      // Rising vapor plume drift
      float drift = sin(uv.y * 5.0 - uTime * 1.3 + phase) * sway * rise;
      pos.x += drift;
      pos.z += cos(uv.y * 4.2 - uTime * 1.1 + phase * 0.8) * sway * 0.7 * rise;
    } else if (kind < 3.5 && kind > 2.5) {
      // Magma heat wisp flicker
      pos.x += sin(uv.y * 8.0 - uTime * 2.4 + phase) * sway * 0.45 * rise;
    }

    vec4 wp = modelMatrix * vec4(pos, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const SECRET_TELL_VOLUMETRIC_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;
  uniform vec2 uDistFade;
  uniform vec2 uSiteFade;
  uniform float uIsPlanarPass;
  uniform float uWaterClipY;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;

  varying vec2 vUv;
  varying vec3 vTint;
  varying vec4 vMeta;
  varying float vSiteIdx;
  varying vec3 vWorldPos;

  ${AERIAL_FOG_GLSL}

  float secretHash21(vec2 p) {
    vec2 q = fract(p * vec2(127.1, 311.7));
    q += dot(q, q + 34.23);
    return fract(q.x * q.y);
  }

  float secretNoise2(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = secretHash21(cell);
    float b = secretHash21(cell + vec2(1.0, 0.0));
    float c = secretHash21(cell + vec2(0.0, 1.0));
    float d = secretHash21(cell + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  void main() {
    if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;
    float kind = vMeta.x;
    float phase = vMeta.y;
    float alphaScale = vMeta.w;
    float cap = clamp(uMaxEmissive, 0.0, 0.90);
    float distFade = vSiteIdx < 0.5 ? uDistFade.x : uDistFade.y;
    float discFade = vSiteIdx < 0.5 ? uSiteFade.x : uSiteFade.y;
    float fade = clamp(distFade, 0.0, 1.0) * clamp(discFade, 0.15, 1.0);

    float edgeX = smoothstep(0.0, 0.24, vUv.x) * (1.0 - smoothstep(0.76, 1.0, vUv.x));
    float edgeY = smoothstep(0.0, 0.16, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
    float mask = 0.0;
    float lum = 0.72;
    float maxAlpha = 0.70;

    if (kind < 0.5) {
      // Aurora pillar: rich high-contrast vertical striations readable against bright daytime sky
      float band = 0.62 + 0.38 * sin(vUv.x * 16.0 + uTime * 0.9 + phase + secretNoise2(vec2(vUv.x * 4.0, vUv.y * 2.0 - uTime * 0.22)) * 2.4);
      float taper = pow(max(1.0 - vUv.y, 1e-4), 0.65);
      mask = edgeX * smoothstep(0.0, 0.10, vUv.y) * taper * band * 0.88;
      lum = 0.78;
      maxAlpha = 0.78;
    } else if (kind < 1.5) {
      // Vapor plume: softly rising billowing mist wisps
      float n1 = secretNoise2(vec2(vUv.x * 3.8 + phase * 0.3, vUv.y * 4.2 - uTime * 0.55));
      float n2 = secretNoise2(vec2(vUv.x * 7.2 - phase * 0.2, vUv.y * 7.5 - uTime * 0.85));
      float wisp = smoothstep(0.28, 0.84, n1 * 0.65 + n2 * 0.35);
      mask = edgeX * edgeY * wisp * 0.46;
      lum = 0.76;
    } else if (kind < 2.5) {
      // Sun glint: high-contrast additive four-point star diamond flash (strictly capped <= 0.90)
      vec2 c = vUv - vec2(0.5);
      float ax = abs(c.x);
      float ay = abs(c.y);
      float dist = length(c);
      float core = pow(max(1.0 - smoothstep(0.0, 0.28, dist), 0.0), 1.35);
      float spikeH = (1.0 - smoothstep(0.0, 0.50, ax)) * (1.0 - smoothstep(0.0, 0.065, ay));
      float spikeV = (1.0 - smoothstep(0.0, 0.065, ax)) * (1.0 - smoothstep(0.0, 0.50, ay));
      float diag = abs(ax - ay);
      float spikeD = (1.0 - smoothstep(0.0, 0.34, dist)) * (1.0 - smoothstep(0.0, 0.055, diag)) * 0.52;
      float twinkle = 0.72 + 0.28 * sin(uTime * 2.5 + phase);
      mask = clamp(core * 0.92 + (spikeH + spikeV) * 0.78 + spikeD, 0.0, 1.0) * twinkle;
      lum = 0.90;
      maxAlpha = 0.85;
    } else if (kind < 3.5) {
      // Magma glow: restrained warm breathing shimmer above basalt vents
      float n = secretNoise2(vec2(vUv.x * 4.5 + phase, vUv.y * 4.8 - uTime * 0.9));
      float pulse = 0.62 + 0.38 * sin(uTime * 1.45 + phase);
      mask = edgeX * edgeY * (0.45 + 0.55 * n) * pulse * 0.46;
      lum = 0.80;
    } else {
      // Coral beacon: concentric soft caustic ring pulse
      float ringPos = fract(uTime * 0.32 + phase * 0.1591549);
      vec2 c = vUv - vec2(0.5);
      float r = length(c) * 2.0;
      float ring = 1.0 - smoothstep(0.0, 0.16, abs(r - ringPos));
      float centerGlow = (1.0 - smoothstep(0.0, 0.38, r)) * (0.42 + 0.32 * sin(uTime * 1.8 + phase));
      float outerFade = 1.0 - smoothstep(0.82, 1.0, r);
      mask = clamp(ring * 0.72 + centerGlow, 0.0, 1.0) * outerFade * 0.56;
      lum = 0.84;
    }

    float optDepth = evalAerialOpticalDepth(
      cameraPosition.y,
      vWorldPos.y,
      length(vWorldPos - cameraPosition),
      ${DEFAULT_AERIAL_FOG_ONSET_DIST.toFixed(1)},
      uHazeDensity,
      uValleyBaseY,
      ${DEFAULT_AERIAL_FOG_SCALE_HEIGHT.toFixed(1)}
    );
    float fogTrans = clamp(exp(-optDepth * 0.55), 0.25, 1.0);
    float finalAlpha = clamp(mask * alphaScale * fade * fogTrans, 0.0, maxAlpha);
    if (finalAlpha < 0.008) discard;
    vec3 baseTint = vTint;
    if (kind < 0.5) {
      float ribbonShift = smoothstep(0.18, 0.85, vUv.y) * 0.60 + 0.14 * (0.5 + 0.5 * sin(vUv.x * 10.0 - uTime * 0.6 + phase));
      baseTint = mix(vTint, vec3(0.16, 0.03, 0.72), clamp(ribbonShift, 0.0, 0.70));
    }
    vec3 col = clamp(baseTint * lum * cap * fogTrans, vec3(0.0), vec3(0.90));
    gl_FragColor = vec4(col, finalAlpha);
  }
`;

// ---------------------------------------------------------------------------
// Biome Palettes & Math Utilities
// ---------------------------------------------------------------------------

interface BiomePalette {
  stonePrimary: number;
  stoneSecondary: number;
  stoneSkirt: number;
  metalPrimary: number;
  metalPatina: number;
  crystalPrimary: number;
  crystalEmissive: number;
}

const BIOME_PALETTES: Readonly<Record<TerrainBiomeId, BiomePalette>> = {
  aurelia_mesa: {
    stonePrimary: 0x8b959e,
    stoneSecondary: 0xc2ccd4,
    stoneSkirt: 0x56606b,
    metalPrimary: 0xa68352,
    metalPatina: 0x5b7c7a,
    crystalPrimary: 0x9ed4ea,
    crystalEmissive: 0x16313d,
  },
  saturnia_spires: {
    stonePrimary: 0x707875,
    stoneSecondary: 0xa8a496,
    stoneSkirt: 0x3b484c,
    metalPrimary: 0xb28a4f,
    metalPatina: 0x45807c,
    crystalPrimary: 0x59c2b8,
    crystalEmissive: 0x0f3033,
  },
  orion_ridge: {
    stonePrimary: 0x525766,
    stoneSecondary: 0x7b8093,
    stoneSkirt: 0x323642,
    metalPrimary: 0x9aa4b5,
    metalPatina: 0x6f6894,
    crystalPrimary: 0x8db2de,
    crystalEmissive: 0x1c2540,
  },
  hyperion_trench: {
    stonePrimary: 0xb98d62,
    stoneSecondary: 0xd4ad82,
    stoneSkirt: 0x7c593d,
    metalPrimary: 0xc6994f,
    metalPatina: 0x8b6c42,
    crystalPrimary: 0xd9b86c,
    crystalEmissive: 0x2e2310,
  },
  calypso_canyon: {
    stonePrimary: 0x6e7561,
    stoneSecondary: 0x8e967b,
    stoneSkirt: 0x454f3f,
    metalPrimary: 0x8c744c,
    metalPatina: 0x4e7459,
    crystalPrimary: 0x8cc2a2,
    crystalEmissive: 0x142c22,
  },
  obsidian_caldera: {
    stonePrimary: 0x38363a,
    stoneSecondary: 0x544d4b,
    stoneSkirt: 0x242226,
    metalPrimary: 0x9b6e44,
    metalPatina: 0x614433,
    crystalPrimary: 0x2e2b33,
    crystalEmissive: 0x2e170a,
  },
  aurora_fjord: {
    stonePrimary: 0x62707e,
    stoneSecondary: 0xb4c6d4,
    stoneSkirt: 0x3e4954,
    metalPrimary: 0x8698a6,
    metalPatina: 0x587f80,
    crystalPrimary: 0x9be2dc,
    crystalEmissive: 0x112d33,
  },
  orrery_lab: {
    stonePrimary: 0x697074,
    stoneSecondary: 0x9da5a2,
    stoneSkirt: 0x3c4449,
    metalPrimary: 0xb08b53,
    metalPatina: 0x4f7c78,
    crystalPrimary: 0x76cfc8,
    crystalEmissive: 0x112e30,
  },
};

function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 791979;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hashId(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Internal Scene Builders & Geometry Helpers
// ---------------------------------------------------------------------------

type MoteMode = 'bird' | 'ember' | 'vapor' | 'coral' | 'glint' | 'aurora';

interface MoteSpec {
  centerX: number;
  centerY: number;
  centerZ: number;
  radiusMin: number;
  radiusMax: number;
  heightBase: number;
  heightAmp: number;
  speed: number;
  phase: number;
  tilt: number;
  scale: number;
  mode: MoteMode;
  colorHex: number;
}

interface SiteBuildContext {
  readonly palette: BiomePalette;
  readonly stoneGroup: THREE.Group;
  readonly metalGroup: THREE.Group;
  readonly crystalGroup: THREE.Group;
  readonly stoneMat: THREE.MeshStandardMaterial;
  readonly metalMat: THREE.MeshStandardMaterial;
  readonly crystalMat: THREE.MeshStandardMaterial;
  readonly emissiveGeos: THREE.BufferGeometry[];
  readonly volumetricGeos: THREE.BufferGeometry[];
  readonly sunGlintGeos: THREE.BufferGeometry[];
  readonly ownedGeos: Set<THREE.BufferGeometry>;
  readonly motes: MoteSpec[];
  readonly rng: () => number;
  currentSiteIdx: number;
}

const _tmpColorA = new THREE.Color();
const _tmpColorB = new THREE.Color();
const _tmpColorOut = new THREE.Color();
const _tmpMat4 = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler();
const _tmpPos = new THREE.Vector3();
const _tmpScale = new THREE.Vector3();

function bakeColorGradient(
  geo: THREE.BufferGeometry,
  bottomHex: number,
  topHex: number,
  bottomAo = 0.72,
  topLift = 1.04
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos) return geo;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(0.001, maxY - minY);
  _tmpColorA.setHex(bottomHex);
  _tmpColorB.setHex(topHex);
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = clamp((pos.getY(i) - minY) / span, 0, 1);
    _tmpColorOut.lerpColors(_tmpColorA, _tmpColorB, t);
    const shade = bottomAo + (topLift - bottomAo) * t;
    colors[i * 3] = clamp(_tmpColorOut.r * shade, 0, 1);
    colors[i * 3 + 1] = clamp(_tmpColorOut.g * shade, 0, 1);
    colors[i * 3 + 2] = clamp(_tmpColorOut.b * shade, 0, 1);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function addStaticPart(
  ctx: SiteBuildContext,
  bucket: 'stone' | 'metal' | 'crystal',
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  bottomHex: number,
  topHex: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
  bottomAo = 0.74,
  topLift = 1.04
): void {
  bakeColorGradient(geo, bottomHex, topHex, bottomAo, topLift);
  ctx.ownedGeos.add(geo);
  const mat = bucket === 'stone' ? ctx.stoneMat : bucket === 'metal' ? ctx.metalMat : ctx.crystalMat;
  const parent =
    bucket === 'stone' ? ctx.stoneGroup : bucket === 'metal' ? ctx.metalGroup : ctx.crystalGroup;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rotX, rotY, rotZ);
  mesh.castShadow = bucket !== 'crystal';
  mesh.receiveShadow = true;
  parent.add(mesh);
}

function addEmissivePart(
  ctx: SiteBuildContext,
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  colorHex: number,
  phase: number,
  speedHz: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0
): void {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (nonIndexed !== geo) geo.dispose();
  _tmpMat4.makeRotationFromEuler(_tmpEuler.set(rotX, rotY, rotZ));
  _tmpMat4.setPosition(x, y, z);
  nonIndexed.applyMatrix4(_tmpMat4);
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }

  const pos = nonIndexed.getAttribute('position');
  _tmpColorA.setHex(colorHex);
  const colors = new Float32Array(pos.count * 3);
  const pulses = new Float32Array(pos.count * 2);
  const siteIndices = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = _tmpColorA.r;
    colors[i * 3 + 1] = _tmpColorA.g;
    colors[i * 3 + 2] = _tmpColorA.b;
    pulses[i * 2] = phase;
    pulses[i * 2 + 1] = speedHz;
    siteIndices[i] = ctx.currentSiteIdx;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  nonIndexed.setAttribute('aTellPulse', new THREE.BufferAttribute(pulses, 2));
  nonIndexed.setAttribute('aSiteIdx', new THREE.BufferAttribute(siteIndices, 1));
  ctx.emissiveGeos.push(nonIndexed);
}

function addVolumetricPart(
  ctx: SiteBuildContext,
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  colorHex: number,
  tellCode: number,
  phase: number,
  swayAmp: number,
  alphaScale: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
  siteIdx = 0,
  additive = false
): void {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (nonIndexed !== geo) geo.dispose();
  _tmpMat4.makeRotationFromEuler(_tmpEuler.set(rotX, rotY, rotZ));
  _tmpMat4.setPosition(x, y, z);
  nonIndexed.applyMatrix4(_tmpMat4);

  const pos = nonIndexed.getAttribute('position');
  _tmpColorA.setHex(colorHex);
  const colors = new Float32Array(pos.count * 3);
  const meta = new Float32Array(pos.count * 4);
  const siteIndices = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = _tmpColorA.r;
    colors[i * 3 + 1] = _tmpColorA.g;
    colors[i * 3 + 2] = _tmpColorA.b;
    meta[i * 4] = tellCode;
    meta[i * 4 + 1] = phase;
    meta[i * 4 + 2] = swayAmp;
    meta[i * 4 + 3] = alphaScale;
    siteIndices[i] = siteIdx;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  nonIndexed.setAttribute('aTellMeta', new THREE.BufferAttribute(meta, 4));
  nonIndexed.setAttribute('aSiteIdx', new THREE.BufferAttribute(siteIndices, 1));
  if (additive) {
    ctx.sunGlintGeos.push(nonIndexed);
  } else {
    ctx.volumetricGeos.push(nonIndexed);
  }
}

/**
 * Sample surrounding terrain elevations to seat the foundation skirt strictly below
 * slopes, ridges, craters, and abyssal ocean beds.
 */
function sampleSiteGroundMinY(site: SecretSiteDef, terrain: TerrainField | null): number {
  if (!terrain) {
    return site.pos.y - SECRET_SITES_MIN_SKIRT_DEPTH_M;
  }
  let minY = Infinity;
  const centerH = terrain.heightAt(site.pos.x, site.pos.z);
  if (Number.isFinite(centerH)) minY = Math.min(minY, centerH);

  const rings = site.band === 'outer_frontier' ? [12, 24, 38] : [10, 20, 30];
  for (let rIdx = 0; rIdx < rings.length; rIdx++) {
    const r = rings[rIdx];
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const h = terrain.heightAt(
        site.pos.x + Math.cos(ang) * r,
        site.pos.z + Math.sin(ang) * r
      );
      if (Number.isFinite(h)) minY = Math.min(minY, h);
    }
  }
  if (!Number.isFinite(minY)) {
    return site.pos.y - SECRET_SITES_MIN_SKIRT_DEPTH_M;
  }
  return minY;
}

/**
 * Add a wide battered foundation skirt & stepped plinth collar reaching strictly below
 * `skirtBottomY` so the site is visually anchored from every angle (including underwater).
 */
function addFoundationSkirt(
  ctx: SiteBuildContext,
  cx: number,
  topY: number,
  cz: number,
  skirtBottomY: number,
  topRadius: number,
  radialSegs: number,
  buttressCount = 4
): void {
  const height = Math.max(SECRET_SITES_MIN_SKIRT_DEPTH_M, topY - skirtBottomY);
  const flare = 1.24 + Math.min(0.65, height * 0.008);
  const bottomRadius = topRadius * flare;
  const skirtGeo = new THREE.CylinderGeometry(topRadius, bottomRadius, height, radialSegs, 1);
  addStaticPart(
    ctx,
    'stone',
    skirtGeo,
    cx,
    topY - height * 0.5 + 0.4,
    cz,
    ctx.palette.stoneSkirt,
    ctx.palette.stonePrimary,
    0,
    Math.PI / radialSegs,
    0,
    0.58,
    0.98
  );

  // Upper beveled terrace collar
  const capGeo = new THREE.CylinderGeometry(topRadius * 0.92, topRadius * 1.03, 1.8, radialSegs, 1);
  addStaticPart(
    ctx,
    'stone',
    capGeo,
    cx,
    topY + 0.6,
    cz,
    ctx.palette.stonePrimary,
    ctx.palette.stoneSecondary,
    0,
    Math.PI / radialSegs,
    0,
    0.78,
    1.04
  );

  // Anchoring radial rock/masonry buttress fins around upper skirt
  const finH = Math.min(height * 0.58, 16);
  for (let i = 0; i < buttressCount; i++) {
    const ang = (i / buttressCount) * Math.PI * 2 + 0.35;
    const fx = cx + Math.cos(ang) * topRadius * 0.96;
    const fz = cz + Math.sin(ang) * topRadius * 0.96;
    const finGeo = new THREE.BoxGeometry(2.6, finH, 5.2);
    addStaticPart(
      ctx,
      'stone',
      finGeo,
      fx,
      topY - finH * 0.42,
      fz,
      ctx.palette.stoneSkirt,
      ctx.palette.stonePrimary,
      0.16,
      -ang + Math.PI * 0.5,
      0,
      0.66,
      0.96
    );
  }
}

function addMoteCluster(
  ctx: SiteBuildContext,
  cx: number,
  cy: number,
  cz: number,
  count: number,
  mode: MoteMode,
  colorHex: number,
  radiusMin: number,
  radiusMax: number,
  heightBase: number,
  heightAmp: number,
  speedMin: number,
  speedMax: number,
  scaleBase: number
): void {
  for (let i = 0; i < count; i++) {
    const u = ctx.rng();
    ctx.motes.push({
      centerX: cx,
      centerY: cy,
      centerZ: cz,
      radiusMin,
      radiusMax: radiusMax,
      heightBase: heightBase + (ctx.rng() - 0.5) * heightAmp * 0.55,
      heightAmp,
      speed: speedMin + (speedMax - speedMin) * ctx.rng(),
      phase: (i / count) * Math.PI * 2 + u * 0.9,
      tilt: (ctx.rng() - 0.5) * 0.32,
      scale: scaleBase * (0.78 + ctx.rng() * 0.52),
      mode,
      colorHex,
    });
  }
}

function addCrossedRibbonPillar(
  ctx: SiteBuildContext,
  cx: number,
  baseY: number,
  cz: number,
  width: number,
  height: number,
  colorHex: number,
  tellCode: number,
  phase: number,
  swayAmp: number,
  alphaScale: number,
  siteIdx: number
): void {
  for (let p = 0; p < 2; p++) {
    const plane = new THREE.PlaneGeometry(width, height, 3, 10);
    plane.translate(0, height * 0.5, 0);
    addVolumetricPart(
      ctx,
      plane,
      cx,
      baseY,
      cz,
      colorHex,
      tellCode,
      phase + p * 1.57,
      swayAmp,
      alphaScale,
      0,
      p * Math.PI * 0.5 + 0.38,
      0,
      siteIdx,
      false
    );
  }
}

function addTellVisuals(
  ctx: SiteBuildContext,
  site: SecretSiteDef,
  topY: number,
  siteSeed: number,
  siteIdx: number
): void {
  const { x, y, z } = site.pos;
  const phase = (siteSeed % 1000) * 0.006283;
  switch (site.tellKind) {
    case 'sun_glint': {
      // High-contrast additive crossed four-point star flares readable at 0.9–3.8 km (<= 0.90 cap).
      const flareY = topY - 1.5;
      for (let i = 0; i < 3; i++) {
        const card = new THREE.PlaneGeometry(36, 36, 1, 1);
        addVolumetricPart(
          ctx,
          card,
          x,
          flareY,
          z,
          0xffe6ba,
          2.0,
          phase + i * 0.65,
          0,
          0.88,
          0,
          (i * Math.PI) / 3 + 0.25,
          0,
          siteIdx,
          true
        );
      }
      addEmissivePart(ctx, new THREE.OctahedronGeometry(1.25, 0), x, flareY, z, 0xffe4b8, phase, 0.45);
      addMoteCluster(ctx, x, topY - 8, z, 8, 'glint', 0xf6e6c8, 4, 18, 2, 10, 0.22, 0.45, 0.55);
      break;
    }
    case 'aurora_pillar': {
      const tint =
        site.worldId === 'roche_slingshot'
          ? 0x6b28d9
          : site.worldId === 'borealis_fjord'
            ? 0x0e8a7e
            : 0x12789e;
      addCrossedRibbonPillar(ctx, x, topY - 2, z, 18, 72, tint, 0.0, phase, 3.2, 0.88, siteIdx);
      addMoteCluster(ctx, x, topY, z, 9, 'aurora', tint, 4, 16, 4, 26, 0.18, 0.36, 0.65);
      break;
    }
    case 'vapor_plume': {
      const tint = site.worldId === 'grand_harmonic' ? 0xd9e8e6 : 0xe4eef4;
      addCrossedRibbonPillar(ctx, x, topY - 1, z, 14, 44, tint, 1.0, phase, 2.4, 0.64, siteIdx);
      addMoteCluster(ctx, x, topY + 2, z, 10, 'vapor', tint, 2, 12, 0, 22, 0.25, 0.55, 1.15);
      break;
    }
    case 'magma_glow': {
      addCrossedRibbonPillar(ctx, x, y + 4, z, 15, 22, 0xe87b35, 3.0, phase, 1.4, 0.62, siteIdx);
      addMoteCluster(ctx, x, y + 3, z, 12, 'ember', 0xf08c42, 3, 14, 2, 18, 0.32, 0.68, 0.58);
      break;
    }
    case 'coral_beacon': {
      // Underwater caustic pulse disc & ring shimmer cleanly beneath the wave surface (<= topY).
      const discY = Math.min(topY - 0.5, Math.max(y + 1.5, topY - 2.0));
      const disc = new THREE.PlaneGeometry(34, 34, 1, 1);
      addVolumetricPart(
        ctx,
        disc,
        x,
        discY,
        z,
        0x4fdad2,
        4.0,
        phase,
        0,
        0.72,
        -Math.PI * 0.5,
        0,
        0,
        siteIdx,
        false
      );
      if (site.id === 'pelagia_sunken_astrolabe') {
        // Seat the Fresnel-shaded coral crystal ring cleanly around the stone cradle terrace
        // (radius 11.6m, outside the 7.36m bronze armillary and 9.8m crystal shards).
        const baseY = Math.min(24.5, y - 6.5);
        addEmissivePart(
          ctx,
          new THREE.TorusGeometry(11.6, 0.28, 10, 32),
          x,
          baseY + 1.58,
          z,
          0x45cec6,
          phase,
          0.35,
          Math.PI * 0.5,
          0,
          0
        );
      } else {
        const ringY = Math.max(y + 0.8, Math.min(topY - 2.5, discY - 3.5));
        addEmissivePart(
          ctx,
          new THREE.TorusGeometry(4.2, 0.24, 8, 24),
          x,
          ringY,
          z,
          0x45cec6,
          phase,
          0.35,
          Math.PI * 0.5,
          0,
          0
        );
      }
      addMoteCluster(ctx, x, Math.min(topY - 4.0, y + 1.0), z, 10, 'coral', 0x6ce3dc, 5, 16, 0, 4.5, 0.28, 0.56, 0.62);
      break;
    }
    case 'wildlife_line': {
      const birdColor =
        site.worldId === 'twin_mirrors'
          ? 0xe8edf0
          : site.worldId === 'velvet_shear'
            ? 0x6dc79e
            : 0xcfd6de;
      addMoteCluster(ctx, x, topY + 6, z, 18, 'bird', birdColor, 16, 44, 6, 16, 0.42, 0.72, 1.35);
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// 16 Bespoke Biome-Native Hero Silhouette Structures
// ---------------------------------------------------------------------------

type SiteGeometryFn = (ctx: SiteBuildContext, site: SecretSiteDef, skirtBottomY: number) => number;

const SITE_BUILDERS: Readonly<Record<SecretSiteId, SiteGeometryFn>> = {
  // 1A. Aurelia-79 inner_mid — Glacier Tuning Chime (rotated 90° around Y facing +X toward east-west approach)
  aurelia_glacier_chime(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    // Offset portal slightly west so every above-ground stone/metal/crystal piece clears
    // sec_cal_chime_ledge (x in [-737, -731]) by >= 2.2m while remaining centered over its crown pad.
    const cx = x - 1.8;
    // Carved stepped basalt sanctuary dais & chamfered altar curb elongated along Z
    // (widest trim stays <= cx + 2.48, preserving >= 2.25m clearance from sec_cal_chime_ledge).
    const makeChamferedSlabGeo = (w: number, h: number, d: number, bevel: number): THREE.BufferGeometry => {
      const b = Math.min(bevel, w * 0.25, h * 0.25, d * 0.25);
      const sw = w - b * 2;
      const sd = d - b * 2;
      const shape = new THREE.Shape();
      shape.moveTo(-sw * 0.5, -sd * 0.5);
      shape.lineTo(sw * 0.5, -sd * 0.5);
      shape.lineTo(sw * 0.5, sd * 0.5);
      shape.lineTo(-sw * 0.5, sd * 0.5);
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: Math.max(0.02, h - b * 2),
        bevelEnabled: true,
        bevelThickness: b,
        bevelSize: b,
        bevelSegments: 1,
        curveSegments: 1,
      });
      geo.rotateX(Math.PI * 0.5);
      geo.center();
      return geo;
    };

    // Continuous rectangular stepped chamfered basalt foundation plinth spanning y+0.15 down into skirtBottomY
    // (widthX = 4.75m -> maxX = cx + 2.375 = -739.425 <= -739.42, preserving >= 2.25m clearance to sec_cal_chime_ledge; zero air gap).
    const plinthTopY = y + 0.15;
    const plinthHeight = Math.max(SECRET_SITES_MIN_SKIRT_DEPTH_M, plinthTopY - skirtBottomY);
    addStaticPart(
      ctx,
      'stone',
      makeChamferedSlabGeo(4.75, plinthHeight, 20.4, 0.09),
      cx,
      plinthTopY - plinthHeight * 0.5,
      z,
      ctx.palette.stoneSkirt,
      ctx.palette.stonePrimary,
      0,
      0,
      0,
      0.54,
      0.90
    );
    // Stepped basalt ground-line collar wrapping crown pad (y-1.25..y-0.12; maxX = -739.425 -> >= 2.25m clearance)
    addStaticPart(
      ctx,
      'stone',
      makeChamferedSlabGeo(4.75, 1.13, 20.48, 0.06),
      cx,
      y - 0.685,
      z,
      ctx.palette.stoneSkirt,
      ctx.palette.stonePrimary,
      0,
      0,
      0,
      0.48,
      0.86
    );
    // Flared bedrock skirt seated strictly below y-0.85 into skirtBottomY
    const skirtTopY = y - 0.85;
    const skirtHeight = Math.max(SECRET_SITES_MIN_SKIRT_DEPTH_M, skirtTopY - skirtBottomY);
    addStaticPart(
      ctx,
      'stone',
      new THREE.CylinderGeometry(4.4, 9.6, skirtHeight, 8, 1),
      cx,
      skirtTopY - skirtHeight * 0.5,
      z,
      ctx.palette.stoneSkirt,
      ctx.palette.stonePrimary,
      0,
      Math.PI / 8,
      0,
      0.56,
      0.92
    );

    // Lower basalt step core + chamfered plinth, mid-riser molding, nosing cap, pilasters & bronze fillet
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.68, 1.8, 20.4, 0.09), cx, y + 0.9, z, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, 0, 0, 0, 0.58, 0.95);
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.75, 0.28, 20.54, 0.05), cx, y + 0.14, z, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, 0, 0, 0, 0.50, 0.88);
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.72, 0.18, 20.48, 0.04), cx, y + 0.92, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.66, 1.0);
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.75, 0.24, 20.56, 0.06), cx, y + 1.72, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.74, 1.04);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(4.73, 0.08, 18.2), cx, y + 1.56, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, 0, 0, 0.76, 1.02);
    for (const pzOff of [-6.8, -3.4, 0, 3.4, 6.8]) {
      addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.74, 1.24, 0.56, 0.04), cx, y + 0.88, z + pzOff, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, 0, 0, 0.62, 0.98);
    }

    // Middle basalt step core (4.56m x 18.6m encloses 4.4m pylon footings with 0.00m cantilever in X and Z)
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.56, 1.2, 18.6, 0.08), cx, y + 2.3, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.68, 1.0);
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.62, 0.16, 18.7, 0.04), cx, y + 2.28, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.72, 1.02);
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.66, 0.2, 18.76, 0.05), cx, y + 2.82, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.78, 1.04);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(4.60, 0.07, 16.6), cx, y + 2.68, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, 0, 0, 0.78, 1.04);
    for (const pzOff of [-3.8, 0, 3.8]) {
      addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.62, 0.78, 0.48, 0.04), cx, y + 2.26, z + pzOff, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.70, 1.02);
    }

    // Upper altar curb + bronze rim inlay
    addStaticPart(ctx, 'stone', makeChamferedSlabGeo(3.4, 0.45, 13.8, 0.06), cx, y + 3.0, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.74, 1.02);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(3.5, 0.07, 13.9), cx, y + 3.06, z, ctx.palette.metalPrimary, 0xd9b36b, 0, 0, 0, 0.82, 1.04);

    // Twin carved multi-tier leaning basalt portal pylons flanking along Z (z ± 6.8), facing ±X
    for (const side of [-1, 1] as const) {
      const pz = z + side * 6.8;
      // Chamfered lower carved plinth footing + beveled plinth cap molding seated flush inside dais down to y+1.70m (0.00m cantilever, maxX <= -739.42)
      addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.4, 6.0, 4.4, 0.14), cx, y + 4.7, pz + side * 0.15, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, side * 0.04, 0, 0, 0.56, 0.92);
      addStaticPart(ctx, 'stone', makeChamferedSlabGeo(4.68, 0.72, 4.68, 0.10), cx, y + 7.75, pz + side * 0.15, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.68, 1.0);
      // Tapered chamfered basalt main shaft
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(3.4, 16.5, 3.2), cx, y + 13.8, pz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, side * 0.08, 0, 0, 0.64, 0.98);
      // Carved vertical basalt rib buttresses flanking north/south faces + mid-shaft stone collar rib
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(4.2, 13.0, 1.1), cx, y + 12.2, pz + side * 1.4, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, side * 0.08, 0, 0, 0.60, 0.96);
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(3.9, 0.62, 3.7), cx, y + 14.0, pz + side * 0.1, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.72, 1.02);
      // Stepped cornice capital bracket & beveled frieze course
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(4.6, 1.8, 4.6), cx, y + 21.8, pz - side * 0.4, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.74, 1.02);
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(4.1, 0.55, 4.1), cx, y + 20.6, pz - side * 0.35, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, 0, 0, 0, 0.68, 0.98);
      // Tall finial stone crest tooth
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(0.65, 1.5, 5.6, 6), cx, y + 25.0, pz + side * 0.2, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, side * 0.14, side * 0.35, 0, 0.72, 1.04);
      // Cast bronze collar clamp + twin rivet ribs binding pylon to crossbeam
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(4.0, 0.75, 3.8), cx, y + 19.6, pz - side * 0.3, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, 0, 0, 0.78, 1.02);
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(4.2, 0.22, 4.0), cx, y + 19.25, pz - side * 0.3, ctx.palette.metalPrimary, 0xd9b36b, 0, 0, 0, 0.84, 1.04);
    }

    // Carved basalt lintel beam, stepped molding & central keystone wedge spanning along Z
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(3.6, 2.2, 16.8), cx, y + 22.8, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.70, 1.0);
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(4.1, 0.52, 15.2), cx, y + 21.55, z, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, 0, 0, 0, 0.64, 0.96);
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(4.2, 3.8, 3.4), cx, y + 23.6, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, 0, 0, 0.78, 1.04);
    addEmissivePart(ctx, new THREE.BoxGeometry(4.35, 2.4, 0.55), cx, y + 23.6, z, 0x7fd6ea, 0.5, 0.22);

    // Bronze suspension crossbar, bevel flange & tie-rod running along Z
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(1.2, 0.9, 13.8), cx, y + 19.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, 0, 0, 0.76, 1.02);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(1.5, 0.24, 13.2), cx, y + 19.3, z, ctx.palette.metalPrimary, 0xd9b36b, 0, 0, 0, 0.82, 1.04);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(0.32, 0.32, 13.4), cx, y + 18.6, z, ctx.palette.metalPrimary, ctx.palette.metalPrimary, 0, 0, 0, 0.78, 1.0);

    // 5 graduated suspended beveled bronze resonance plates strung along Z facing +X approach
    for (let i = 0; i < 5; i++) {
      const distMid = Math.abs(i - 2);
      const plateW = 1.65 - distMid * 0.14;
      const plateH = 9.4 - distMid * 1.45;
      const plateD = 0.28;
      const cz = z - 4.4 + i * 2.2;
      const topAnchorY = y + 18.6;
      const hangerH = 1.25 + distMid * 0.28;
      const plateCenterY = topAnchorY - hangerH - plateH * 0.5;
      const twistY = (i - 2) * 0.11;
      // Twin slender bronze hanger straps & shackle collars
      addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(0.08, 0.08, hangerH + 0.35, 6), cx, topAnchorY - hangerH * 0.5, cz - plateW * 0.28, ctx.palette.metalPatina, ctx.palette.metalPrimary);
      addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(0.08, 0.08, hangerH + 0.35, 6), cx, topAnchorY - hangerH * 0.5, cz + plateW * 0.28, ctx.palette.metalPatina, ctx.palette.metalPrimary);
      // Flat beveled bronze resonance plate facing +X / -X
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(plateD, plateH, plateW), cx, plateCenterY, cz, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, twistY, 0, 0.74, 1.04);
      // Beveled side frame ribs and horizontal harmonic tuning bands
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(plateD + 0.12, 0.32, plateW * 1.08), cx, plateCenterY + plateH * 0.44, cz, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, twistY, 0, 0.78, 1.04);
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(plateD + 0.12, 0.26, plateW * 1.04), cx, plateCenterY - plateH * 0.16, cz, ctx.palette.metalPrimary, 0xd9b36b, 0, twistY, 0, 0.80, 1.04);
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(plateD + 0.12, 0.32, plateW * 1.08), cx, plateCenterY - plateH * 0.46, cz, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, twistY, 0, 0.76, 1.02);
      // Central raised harmonic boss disc facing +X / -X
      addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(plateW * 0.28, plateW * 0.32, plateD + 0.18, 10), cx, plateCenterY + plateH * 0.12, cz, ctx.palette.metalPrimary, 0xd9b36b, 0, twistY, Math.PI * 0.5, 0.82, 1.06);
      // Faint harmonic inlay slit on central resonant plate facing +X / -X
      if (i === 2) {
        addEmissivePart(ctx, new THREE.BoxGeometry(plateD + 0.22, plateH * 0.52, 0.18), cx, plateCenterY - 0.6, cz, 0x8adcf0, 0.9, 0.25);
      }
    }

    // Faceted 6-sided terminated quartz/ice crystal shards embedded >= 0.5m into the 140.20m crown pad (every bottom rim vertex <= y - 1.30)
    const makeHexCrystalPrism = (radius: number, height: number, phase: number): THREE.BufferGeometry => {
      const sides = 6;
      const shoulderY = height * 0.70;
      const botY = -height * 0.5;
      const tipY = height * 0.5;
      const tipOffX = Math.cos(phase) * radius * 0.12;
      const tipOffZ = Math.sin(phase) * radius * 0.12;
      const pos: number[] = [];
      const uvs: number[] = [];
      const basePts: Array<[number, number]> = [];
      const topPts: Array<[number, number]> = [];
      for (let i = 0; i < sides; i++) {
        const ang = (i / sides) * Math.PI * 2;
        const facetVar = 0.90 + 0.14 * Math.sin(ang * 2.0 + phase);
        basePts.push([Math.cos(ang) * radius * 0.96 * facetVar, Math.sin(ang) * radius * 0.96 * facetVar]);
        topPts.push([Math.cos(ang) * radius * 1.06 * facetVar, Math.sin(ang) * radius * 1.06 * facetVar]);
      }
      const pushTri = (
        ax: number, ay: number, az: number, au: number, av: number,
        bx: number, by: number, bz: number, bu: number, bv: number,
        cx: number, cy: number, cz: number, cu: number, cv: number
      ) => {
        pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        uvs.push(au, av, bu, bv, cu, cv);
      };
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        const u0 = i / sides;
        const u1 = (i + 1) / sides;
        const b0 = basePts[i];
        const b1 = basePts[j];
        const t0 = topPts[i];
        const t1 = topPts[j];
        // Hexagonal prism body facet
        pushTri(b0[0], botY, b0[1], u0, 0, t1[0], botY + shoulderY, t1[1], u1, 0.7, b1[0], botY, b1[1], u1, 0);
        pushTri(b0[0], botY, b0[1], u0, 0, t0[0], botY + shoulderY, t0[1], u0, 0.7, t1[0], botY + shoulderY, t1[1], u1, 0.7);
        // Faceted quartz pyramidal termination cap
        pushTri(t0[0], botY + shoulderY, t0[1], u0, 0.7, tipOffX, tipY, tipOffZ, (u0 + u1) * 0.5, 1, t1[0], botY + shoulderY, t1[1], u1, 0.7);
        // Base cap (buried inside crown pad, outward -Y winding)
        pushTri(0, botY, 0, 0.5, 0.5, b0[0], botY, b0[1], u0, 0, b1[0], botY, b1[1], u1, 0);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.computeVertexNormals();
      return geo;
    };
    const shardOffsets: ReadonlyArray<readonly [number, number, number, number]> = [
      [-1.3, -8.8, 0.22, 6.8],
      [-2.1, 8.6, -0.24, 8.0],
      [-1.1, 9.2, 0.18, 6.2],
      [-2.2, -9.0, -0.18, 7.4],
    ];
    const shardBaseY = y - 2.15;
    for (let i = 0; i < shardOffsets.length; i++) {
      const [ox, oz, tilt, sh] = shardOffsets[i];
      addStaticPart(
        ctx,
        'crystal',
        makeHexCrystalPrism(1.08, sh, i * 1.15),
        cx + ox,
        shardBaseY + sh * 0.5,
        z + oz,
        ctx.palette.stonePrimary,
        ctx.palette.crystalPrimary,
        tilt,
        i * 1.35,
        -0.16
      );
    }
    return y + 27.6;
  },

  // 1B. Aurelia-79 outer_frontier — Wind-Bell Saddle
  aurelia_wind_bell_saddle(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 17, 8, 6);
    // Stepped stone saddle sanctuary + tall pale wind-fluted monolith
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(9.5, 13.0, 4.0, 8), x, y + 2.8, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.9, 5.4, 38, 8), x, y + 22.0, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    // Wind-harp side fins & bronze collar rings
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5;
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(0.9, 26, 4.4), x + Math.cos(a) * 4.2, y + 16.0, z + Math.sin(a) * 4.2, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, -a, 0);
    }
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(4.6, 0.45, 8, 20), x, y + 29.0, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(3.2, 0.38, 8, 20), x, y + 36.2, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'crystal', new THREE.OctahedronGeometry(2.3, 0), x, y + 43.2, z, ctx.palette.crystalPrimary, 0xd8f4ff);
    addEmissivePart(ctx, new THREE.TorusGeometry(3.3, 0.16, 6, 20), x, y + 36.2, z, 0x80d6e8, 0.8, 0.25, Math.PI * 0.5, 0, 0);
    return y + 45.0;
  },

  // 2A. Pelagia-54 inner_mid — Sunken Reef Astrolabe (fully submerged beneath waterLevel=42)
  pelagia_sunken_astrolabe(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    const baseY = Math.min(24.5, y - 6.5);
    const armillaryCenterY = baseY + 7.5; // 32.0m; outer ring max Y = 32.0 + 7.36 = 39.36m <= 40.5m
    addFoundationSkirt(ctx, x, baseY, z, skirtBottomY, 15, 10, 6);
    // Concentric tilted brass astrolabe armillary rings seated beneath waves
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(6.8, 0.56, 10, 28), x, armillaryCenterY, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0.48, 0.32, 0);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(5.1, 0.44, 10, 24), x, armillaryCenterY, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, -0.62, 0.9, 0.2);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(3.4, 0.34, 8, 20), x, armillaryCenterY, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 1.15, 0.15, -0.4);
    // Central alidade sighting bar & cardinal cradle pillars
    addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(0.32, 0.32, 15.6, 8), x, armillaryCenterY, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0.48, 0.32, Math.PI * 0.5);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5 + 0.4;
      const px = x + Math.cos(a) * 8.2;
      const pz = z + Math.sin(a) * 8.2;
      // Chamfered plinth footing + fluted 12-sided tapered shaft + two-tier chamfered cap ring (0 extra DC)
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.56, 1.80, 0.72, 8), px, baseY + 0.42, pz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, a, 0);
      const shaftGeo = new THREE.CylinderGeometry(0.98, 1.52, 5.10, 12, 1);
      const sPos = shaftGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let v = 0; v < sPos.count; v++) {
        const vx = sPos.getX(v);
        const vz = sPos.getZ(v);
        if (Math.hypot(vx, vz) > 0.05) {
          const flute = 1.0 - 0.065 * Math.cos(Math.atan2(vz, vx) * 6.0);
          sPos.setX(v, vx * flute);
          sPos.setZ(v, vz * flute);
        }
      }
      shaftGeo.computeVertexNormals();
      addStaticPart(ctx, 'stone', shaftGeo, px, baseY + 3.25, pz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, a, 0);
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.24, 0.96, 0.42, 8), px, baseY + 5.92, pz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, a, 0);
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.12, 1.28, 0.34, 8), px, baseY + 6.26, pz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, a, 0);
      addStaticPart(ctx, 'crystal', new THREE.ConeGeometry(1.1, 4.0, 5), x + Math.cos(a + 0.35) * 9.8, baseY + 2.2, z + Math.sin(a + 0.35) * 9.8, ctx.palette.stoneSkirt, ctx.palette.crystalPrimary, 0.2, a, 0.18);
    }
    // Seabed coral mounds & slender kelp fronds ringing the stone terrace perimeter (0 extra DC)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.22;
      const rCoral = 12.6 + (i % 2) * 0.85;
      const coralH = 1.6 + (i % 3) * 0.55;
      addStaticPart(
        ctx,
        'stone',
        new THREE.DodecahedronGeometry(0.95 + (i % 2) * 0.28, 0),
        x + Math.cos(a) * rCoral,
        baseY + 1.45,
        z + Math.sin(a) * rCoral,
        ctx.palette.stoneSkirt,
        i % 2 === 0 ? 0x5c7c79 : 0x6f7368,
        0.15 * (i % 3),
        a,
        0.12
      );
      if (i % 2 === 0) {
        const ka = a + 0.18;
        const kr = 13.5;
        const kelpH = 3.8 + (i % 4) * 0.7;
        addStaticPart(
          ctx,
          'crystal',
          new THREE.ConeGeometry(0.32, kelpH, 5),
          x + Math.cos(ka) * kr,
          baseY + 1.35 + kelpH * 0.45,
          z + Math.sin(ka) * kr,
          0x1e5c57,
          0x3ca69c,
          0.18 * Math.sin(ka),
          ka,
          0.18 * Math.cos(ka),
          0.62,
          0.98
        );
      } else {
        // Low branching reef coral fan
        addStaticPart(
          ctx,
          'crystal',
          new THREE.ConeGeometry(0.68, coralH, 5),
          x + Math.cos(a + 0.14) * (rCoral - 0.35),
          baseY + 1.4 + coralH * 0.45,
          z + Math.sin(a + 0.14) * (rCoral - 0.35),
          0x3b6f75,
          0x63c9be,
          0.22,
          a + 0.8,
          -0.16,
          0.68,
          0.98
        );
      }
    }
    return 39.8;
  },

  // 2B. Pelagia-54 outer_frontier — Western Seamount Shrine
  pelagia_western_seamount_shrine(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 20, 10, 6);
    // Wave-cut volcanic stone pavilion with 4 corner pillars & bronze wind crown
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(12.5, 16.5, 3.6, 8), x, y + 2.4, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5 + Math.PI * 0.25;
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.25, 1.9, 14.5, 7), x + Math.cos(a) * 7.8, y + 10.6, z + Math.sin(a) * 7.8, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    }
    addStaticPart(ctx, 'stone', new THREE.TorusGeometry(8.2, 1.25, 6, 16), x, y + 18.2, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'metal', new THREE.ConeGeometry(6.8, 7.2, 8), x, y + 22.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    addStaticPart(ctx, 'crystal', new THREE.CylinderGeometry(3.4, 2.2, 2.6, 8), x, y + 5.2, z, ctx.palette.stonePrimary, ctx.palette.crystalPrimary);
    return y + 27.0;
  },

  // 3A. Orion-79 inner_mid — Perigee Quartz Prism
  orion_perigee_prism(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 13, 6, 5);
    // Dark slate cradle arms
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(3.4, 15.0, 4.2), x - 5.2, y + 7.4, z, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, 0, 0, -0.26);
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(3.4, 15.0, 4.2), x + 5.2, y + 7.4, z, ctx.palette.stoneSkirt, ctx.palette.stonePrimary, 0, 0, 0.26);
    // Split hexagonal quartz needle halves
    addStaticPart(ctx, 'crystal', new THREE.CylinderGeometry(0.6, 2.5, 29, 6), x - 2.3, y + 17.5, z, ctx.palette.stonePrimary, ctx.palette.crystalPrimary, 0, 0.2, 0.08);
    addStaticPart(ctx, 'crystal', new THREE.CylinderGeometry(0.6, 2.2, 24, 6), x + 2.4, y + 14.5, z, ctx.palette.stonePrimary, ctx.palette.crystalPrimary, 0, -0.35, -0.09);
    // Calibration titanium collars & suspended central diamond
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(4.8, 0.36, 8, 20), x, y + 13.0, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(3.6, 0.3, 8, 20), x, y + 21.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    return y + 32.0;
  },

  // 3B. Orion-79 outer_frontier — Lagrange Basalt Monolith
  orion_lagrange_monolith(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 17, 6, 6);
    // Carved twin-slab split basalt portal monolith
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(5.6, 36.0, 8.6), x - 4.4, y + 18.0, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, 0, 0.03);
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(5.6, 36.0, 8.6), x + 4.4, y + 18.0, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, 0, -0.03);
    // Spanning lintel crown & violet tuning bands
    addStaticPart(ctx, 'stone', new THREE.BoxGeometry(15.2, 4.6, 9.2), x, y + 36.8, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    for (let h = 10; h <= 28; h += 9) {
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(14.8, 0.65, 9.5), x, y + h, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    }
    addEmissivePart(ctx, new THREE.BoxGeometry(1.4, 29, 0.6), x, y + 18.5, z, 0x9b82e8, 1.4, 0.28);
    return y + 39.5;
  },

  // 4A. Sahara-Prime inner_mid — Singing Sandstone Cistern
  sahara_singing_cistern(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 16, 12, 4);
    // Circular acoustic sandstone drum wall
    addStaticPart(ctx, 'stone', new THREE.TorusGeometry(10.5, 2.5, 8, 24), x, y + 3.2, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'stone', new THREE.TorusGeometry(8.8, 1.8, 8, 24), x, y + 6.4, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, Math.PI * 0.5, 0, 0);
    // 6 carved wind-catcher cowl piers & bronze resonator ring
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(2.4, 9.2, 3.2), x + Math.cos(a) * 9.6, y + 9.2, z + Math.sin(a) * 9.6, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0.14, -a + Math.PI * 0.5, 0);
    }
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(7.2, 0.55, 8, 24), x, y + 13.6, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(14.5, 0.65, 0.85), x, y + 13.6, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    return y + 15.0;
  },

  // 4B. Sahara-Prime outer_frontier — Helios Mirror Obelisk
  sahara_helios_obelisk(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 18, 8, 4);
    // Stepped solar plinth + chamfered sandstone obelisk shaft
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(8.5, 13.2, 5.2, 4), x, y + 3.0, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, Math.PI * 0.25, 0);
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(2.0, 5.0, 34, 4), x, y + 22.0, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, 0, Math.PI * 0.25, 0);
    // Cardinal bronze sundial fins
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5;
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(0.65, 11.0, 5.2), x + Math.cos(a) * 6.2, y + 8.8, z + Math.sin(a) * 6.2, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, -a + Math.PI * 0.5, 0);
    }
    // Mirror-gold pyramidion & gimbaled heliostat ring
    addStaticPart(ctx, 'metal', new THREE.ConeGeometry(2.9, 6.2, 4), x, y + 41.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, Math.PI * 0.25, 0);
    addStaticPart(ctx, 'crystal', new THREE.TorusGeometry(3.6, 0.34, 6, 16), x, y + 39.2, z, ctx.palette.metalPrimary, ctx.palette.crystalPrimary, 0.35, 0.6, 0);
    return y + 45.0;
  },

  // 5A. Calypso-4 inner_mid — Cenote Root Harp
  calypso_cenote_harp(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 14, 10, 5);
    // Sweeping karst stone harp arch framing taut bronze resonator strings
    addStaticPart(ctx, 'stone', new THREE.TorusGeometry(11.5, 2.2, 8, 22, Math.PI * 1.12), x, y + 4.5, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0, 0.2, -0.06 * Math.PI);
    for (let i = 0; i < 7; i++) {
      const t = (i - 3) / 3.4;
      const sx = x + t * 8.2;
      const h = 11.5 + Math.cos(t * 1.35) * 6.8;
      addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(0.16, 0.16, h, 6), sx, y + 4.5 + h * 0.42, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0, 0, 0);
    }
    // Mossy stone capstone counterweights
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.8, 2.6, 4.2, 7), x - 9.8, y + 4.2, z + 1.5, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(2.1, 2.9, 5.0, 7), x + 9.6, y + 4.6, z - 1.2, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    return y + 18.5;
  },

  // 5B. Calypso-4 outer_frontier — Cloud-Ribbon Tepui Sanctum
  calypso_tepui_sanctum(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 19, 10, 6);
    // Concentric stepped sanctuary terraces
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(13.5, 16.0, 3.2, 8), x, y + 2.2, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(8.5, 10.5, 3.0, 8), x, y + 5.2, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    // 6 perimeter sentinel pillars + broken stone ring lintel
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.3, 1.75, 16.5, 6), x + Math.cos(a) * 11.2, y + 11.8, z + Math.sin(a) * 11.2, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    }
    addStaticPart(ctx, 'stone', new THREE.TorusGeometry(11.2, 1.4, 6, 18), x, y + 20.2, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary, Math.PI * 0.5, 0, 0);
    // Central mist basin
    addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(4.2, 3.0, 2.2, 10), x, y + 7.6, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    return y + 22.0;
  },

  // 6A. Vulcan-79 inner_mid — Columnar Basalt Organ
  vulcan_basalt_organ(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 16, 6, 6);
    // 19 graduated hexagonal basalt organ pipes curving in an amphitheater arc
    for (let i = 0; i < 19; i++) {
      const t = i / 18;
      const ang = (t - 0.5) * Math.PI * 1.15;
      const rad = 8.4 + (i % 2) * 2.1;
      const h = 11.0 + Math.sin(t * Math.PI) * 17.5 + (i % 3) * 2.2;
      const px = x + Math.sin(ang) * rad;
      const pz = z - Math.cos(ang) * rad * 0.72;
      addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(1.18, 1.42, h, 6), px, y + h * 0.5, pz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
      if (i % 4 === 0) {
        addEmissivePart(ctx, new THREE.CylinderGeometry(0.45, 0.55, h * 0.34, 6), px, y + h * 0.19, pz, 0xe87b35, i * 0.7, 0.24);
      }
    }
    // Central bronze hearth ring
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(4.4, 0.55, 8, 18), x, y + 2.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    return y + 29.0;
  },

  // 6B. Vulcan-79 outer_frontier — Pyre Plinth Archive
  vulcan_pyre_archive(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 19, 8, 6);
    // Central chamfered obsidian archive plinth
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(3.2, 6.2, 26, 6), x, y + 13.0, z, ctx.palette.stoneSkirt, ctx.palette.stonePrimary);
    addStaticPart(ctx, 'metal', new THREE.BoxGeometry(7.2, 1.2, 7.2), x, y + 15.5, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    addStaticPart(ctx, 'metal', new THREE.OctahedronGeometry(2.4, 0), x, y + 28.4, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    // 8 tilted perimeter ember-fissure monolith markers
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const mx = x + Math.cos(a) * 13.8;
      const mz = z + Math.sin(a) * 13.8;
      addStaticPart(ctx, 'stone', new THREE.BoxGeometry(1.9, 8.8 + (i % 2) * 3.2, 2.4), mx, y + 4.4, mz, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary, 0.14, -a + Math.PI * 0.5, 0);
      addEmissivePart(ctx, new THREE.BoxGeometry(0.45, 5.0, 0.45), mx, y + 3.4, mz, 0xdc6d2c, i * 0.9, 0.22);
    }
    addEmissivePart(ctx, new THREE.TorusGeometry(4.6, 0.28, 6, 20), x, y + 2.2, z, 0xe87d38, 0.3, 0.26, Math.PI * 0.5, 0, 0);
    return y + 31.0;
  },

  // 7A. Borealis-9 inner_mid — Frost-Ringed Orrery
  borealis_frost_orrery(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 15, 10, 5);
    // Heavy rime-crusted stone pedestal + tilted steel meridian arc
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(6.8, 9.8, 5.2, 8), x, y + 2.8, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(10.8, 0.65, 8, 28, Math.PI * 1.15), x, y + 11.2, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0.22, 0.4, -0.2);
    // 3 nested orbital rings + small icy planetary spheres
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(8.2, 0.42, 8, 24), x, y + 13.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0.55, 0.2, 0);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(5.6, 0.34, 8, 20), x, y + 13.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, -0.7, 0.9, 0);
    addStaticPart(ctx, 'crystal', new THREE.SphereGeometry(2.0, 10, 8), x, y + 13.8, z, ctx.palette.stoneSecondary, ctx.palette.crystalPrimary);
    addStaticPart(ctx, 'crystal', new THREE.SphereGeometry(0.95, 8, 6), x + 7.2, y + 16.5, z + 3.2, ctx.palette.stoneSecondary, ctx.palette.crystalPrimary);
    addStaticPart(ctx, 'crystal', new THREE.SphereGeometry(0.75, 8, 6), x - 4.8, y + 11.2, z - 2.6, ctx.palette.stoneSecondary, ctx.palette.crystalPrimary);
    return y + 22.5;
  },

  // 7B. Borealis-9 outer_frontier — Midnight Steam Lighthouse
  borealis_midnight_lighthouse(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 16, 8, 6);
    // Tapered arctic stone-and-steel lighthouse tower
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(3.5, 6.8, 28, 10), x, y + 14.0, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    // Corbeled gallery deck & brass lantern cage
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(5.4, 3.8, 2.2, 10), x, y + 28.6, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(4.8, 0.25, 6, 16), x, y + 31.2, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    addStaticPart(ctx, 'metal', new THREE.ConeGeometry(4.2, 4.4, 10), x, y + 36.2, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    // Warm frosted beacon lens (restrained emissive <= 0.85, zero whiteout bloom)
    addEmissivePart(ctx, new THREE.CylinderGeometry(2.3, 2.3, 3.8, 12), x, y + 32.0, z, 0xffe0a6, 0.4, 0.22);
    // Side geothermal steam exhaust stack
    addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(1.1, 1.45, 18.0, 8), x + 6.4, y + 9.4, z + 2.0, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    return y + 39.0;
  },

  // 8A. Gaia-79 inner_mid — Meridian Crossing Cairn
  gaia_meridian_cairn(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    addFoundationSkirt(ctx, x, y, z, skirtBottomY, 14, 10, 4);
    // 7 tapered stacked basalt cairn slabs subtly offset for sculptural silhouette
    let curY = y + 1.5;
    for (let i = 0; i < 7; i++) {
      const w = 8.4 - i * 0.92;
      const h = 2.6 - i * 0.14;
      const ox = Math.sin(i * 1.4) * 0.48;
      const oz = Math.cos(i * 1.8) * 0.42;
      addStaticPart(
        ctx,
        'stone',
        new THREE.CylinderGeometry(w * 0.72, w, h, 7),
        x + ox,
        curY + h * 0.5,
        z + oz,
        ctx.palette.stoneSkirt,
        ctx.palette.stoneSecondary,
        0,
        i * 0.52,
        0
      );
      curY += h * 0.96;
    }
    // Vertical brass meridian sighting needle & compass arc
    addStaticPart(ctx, 'metal', new THREE.CylinderGeometry(0.24, 0.48, 12.5, 8), x, curY + 5.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary);
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(6.8, 0.34, 8, 22), x, curY - 4.5, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0.15, 0);
    return curY + 12.5;
  },

  // 8B. Gaia-79 outer_frontier — Southern Pelagic Vault (fully submerged beneath waterLevel=26)
  gaia_pelagic_vault(ctx, site, skirtBottomY) {
    const { x, y, z } = site.pos;
    const baseY = y - 1.0; // 17.0m on seabed y=18; skirt embedded down to y=2 (16m deep)
    addFoundationSkirt(ctx, x, baseY, z, skirtBottomY, 18, 10, 6);
    // Low-profile domed hexagonal pressure sanctum submerged cleanly beneath waves
    addStaticPart(ctx, 'stone', new THREE.CylinderGeometry(11.4, 14.2, 2.8, 8), x, y + 0.6, z, ctx.palette.stoneSkirt, ctx.palette.stoneSecondary);
    const domeGeo = new THREE.SphereGeometry(9.6, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5);
    domeGeo.scale(1.0, 0.44, 1.0); // height 4.22m -> reaches y + 5.82 = 23.82m <= 24.5m
    addStaticPart(ctx, 'stone', domeGeo, x, y + 1.6, z, ctx.palette.stonePrimary, ctx.palette.stoneSecondary);
    // Heavy bronze collar ring + 6 radial buttresses
    addStaticPart(ctx, 'metal', new THREE.TorusGeometry(10.2, 0.68, 8, 24), x, y + 1.8, z, ctx.palette.metalPatina, ctx.palette.metalPrimary, Math.PI * 0.5, 0, 0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      addStaticPart(ctx, 'metal', new THREE.BoxGeometry(1.1, 5.2, 4.2), x + Math.cos(a) * 8.4, y + 2.6, z + Math.sin(a) * 8.4, ctx.palette.metalPatina, ctx.palette.metalPrimary, 0.45, -a + Math.PI * 0.5, 0);
      addStaticPart(ctx, 'crystal', new THREE.ConeGeometry(0.95, 2.6, 5), x + Math.cos(a + 0.52) * 12.6, y + 1.4, z + Math.sin(a + 0.52) * 12.6, ctx.palette.stoneSkirt, ctx.palette.crystalPrimary, 0.16, a, 0.12);
    }
    addStaticPart(ctx, 'crystal', new THREE.CylinderGeometry(2.8, 3.6, 1.0, 8), x, y + 5.65, z, ctx.palette.stonePrimary, ctx.palette.crystalPrimary);
    return y + 6.2; // 24.2m <= 24.5m
  },
};

function makeMoteGeometry(): THREE.BufferGeometry {
  // Compact winged chevron silhouette reads clearly as banking birds at range and motes at small scale
  const positions = new Float32Array([
    // Left wing
    0.0, 0.0, 0.65,   -1.35, 0.14, -0.35,   0.0, 0.0, -0.25,
    // Right wing
    0.0, 0.0, 0.65,    0.0, 0.0, -0.25,     1.35, 0.14, -0.35,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function updateMoteMatrices(
  mesh: THREE.InstancedMesh,
  motes: readonly MoteSpec[],
  simTime: number
): void {
  const n = motes.length;
  for (let i = 0; i < n; i++) {
    const m = motes[i];
    const ang = simTime * m.speed + m.phase;
    const radius =
      m.radiusMin +
      (m.radiusMax - m.radiusMin) * (0.5 + 0.5 * Math.sin(simTime * m.speed * 0.42 + m.phase * 1.7));

    if (m.mode === 'bird') {
      const px = m.centerX + Math.cos(ang) * radius;
      const pz = m.centerZ + Math.sin(ang) * radius;
      const py = m.centerY + m.heightBase + Math.sin(ang * 2.0 + m.phase) * m.heightAmp * 0.28;
      // Tangent heading along circle
      const yaw = -ang;
      const flap = Math.sin(simTime * 5.2 + m.phase * 2.1) * 0.26;
      _tmpPos.set(px, py, pz);
      _tmpEuler.set(flap * 0.35, yaw, 0.24 + flap * 0.18, 'YXZ');
      _tmpQuat.setFromEuler(_tmpEuler);
      _tmpScale.set(m.scale, m.scale * (0.7 + 0.4 * Math.abs(Math.cos(simTime * 5.2 + m.phase * 2.1))), m.scale);
    } else if (m.mode === 'ember' || m.mode === 'vapor' || m.mode === 'aurora') {
      const cycle = ((simTime * m.speed * 0.35 + m.phase * 0.1591549) % 1 + 1) % 1;
      const swirl = ang * 0.65;
      const px = m.centerX + Math.cos(swirl) * (m.radiusMin + (m.radiusMax - m.radiusMin) * cycle * 0.8);
      const pz = m.centerZ + Math.sin(swirl) * (m.radiusMin + (m.radiusMax - m.radiusMin) * cycle * 0.8);
      const py = m.centerY + m.heightBase + cycle * m.heightAmp;
      const fadeScale = m.scale * Math.sin(cycle * Math.PI);
      _tmpPos.set(px, py, pz);
      _tmpEuler.set(m.tilt, swirl, simTime * 0.6 + m.phase);
      _tmpQuat.setFromEuler(_tmpEuler);
      _tmpScale.set(fadeScale, fadeScale, fadeScale);
    } else {
      // coral / glint orbital shimmer
      const px = m.centerX + Math.cos(ang) * radius;
      const pz = m.centerZ + Math.sin(ang) * radius;
      const py = m.centerY + m.heightBase + Math.sin(simTime * 1.15 + m.phase) * m.heightAmp * 0.35;
      const pulse = m.scale * (0.7 + 0.35 * Math.sin(simTime * 2.4 + m.phase));
      _tmpPos.set(px, py, pz);
      _tmpEuler.set(0.3 + simTime * 0.4, ang, m.tilt);
      _tmpQuat.setFromEuler(_tmpEuler);
      _tmpScale.set(pulse, pulse, pulse);
    }
    _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
    mesh.setMatrixAt(i, _tmpMat4);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

/**
 * Builds both Tier-3 hidden secret sites for `worldId` with biome-native hero silhouettes,
 * deep grounded foundation skirts, restrained diegetic tells (`<= 0.90` emissive), and
 * strictly `<= 8` drawables total per world.
 */
export function buildSecretSitesVisual(
  worldId: FlightWorld,
  options?: SecretSiteBuildOptions
): SecretSitesVisualHandle {
  const allSites = getSecretsForWorld(worldId);
  const biome = WORLD_TO_BIOME[worldId];
  const palette = BIOME_PALETTES[biome];
  const castShadow = options?.castShadow ?? true;
  const receiveShadow = options?.receiveShadow ?? true;
  const enableReflections = options?.enableReflections ?? true;
  const maxEmissive = clamp(
    options?.maxEmissive ?? SECRET_SITES_DEFAULT_EMISSIVE_CAP,
    0,
    SECRET_SITES_MAX_EMISSIVE
  );

  // Use caller-provided terrain or create a deterministic extended fallback so skirts always ground.
  let terrain: TerrainField | null = options?.terrain ?? null;
  if (!terrain) {
    const fallback = new RegionTerrain();
    fallback.config = { ...getTerrainPreset(biome) };
    fallback.extended = true;
    terrain = fallback;
  }

  // Respect Sortie mode: skip outer_frontier monuments requiring crown pads when extended === false.
  const isExtended =
    options?.extended ??
    (typeof (terrain as { extended?: boolean }).extended === 'boolean'
      ? Boolean((terrain as { extended?: boolean }).extended)
      : true);
  const sites = allSites.filter((s) => isExtended || !s.requiresCrownPad);

  let initialWaterLevel = typeof options?.waterLevel === 'number' && Number.isFinite(options.waterLevel)
    ? options.waterLevel
    : -999;
  if (initialWaterLevel <= -900) {
    const defAtmo = SECRET_ATMOSPHERE_DEFAULTS[worldId] ?? SECRET_ATMOSPHERE_DEFAULTS.calibration;
    initialWaterLevel = defAtmo.valleyBaseY;
  }
  const atmoBase = SECRET_ATMOSPHERE_DEFAULTS[worldId] ?? SECRET_ATMOSPHERE_DEFAULTS.calibration;
  const atmoCfg = options?.atmosphere;
  const sunTuple = atmoCfg?.sunDir ?? atmoBase.sunDir;
  const sunVec = new THREE.Vector3(sunTuple[0], sunTuple[1], sunTuple[2]);
  if (sunVec.lengthSq() > 1e-6) sunVec.normalize();
  else sunVec.set(0.58, 0.56, 0.59).normalize();

  const planarClipUniforms: PlanarClipUniforms = createPlanarClipUniforms(initialWaterLevel);
  const unregisterPlanarClip = registerPlanarClipTarget(planarClipUniforms);
  const sharedAtmoUniforms = {
    uSunDir: { value: sunVec },
    uSunColor: { value: new THREE.Color(atmoCfg?.sunColor ?? atmoBase.sunColor) },
    uHazeColor: { value: new THREE.Color(atmoCfg?.hazeColor ?? atmoBase.hazeColor) },
    uSkyHorizon: { value: new THREE.Color(atmoCfg?.skyHorizon ?? atmoBase.skyHorizon) },
    uHazeDensity: { value: atmoCfg?.hazeDensity ?? atmoBase.hazeDensity },
    uValleyBaseY: { value: atmoCfg?.valleyBaseY ?? atmoBase.valleyBaseY },
    uDustFactor: { value: atmoCfg?.dustFactor ?? atmoBase.dustFactor },
  };

  const contactAOUniforms = options?.contactAOUniforms ?? createContactAOUniforms();
  let ownDummyShadowTex: THREE.DataTexture | null = null;
  const getLocalDummyShadowMap = (): THREE.Texture => {
    if (!ownDummyShadowTex) {
      const data = new Uint8Array([255, 255, 255, 255]);
      ownDummyShadowTex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
      ownDummyShadowTex.needsUpdate = true;
    }
    return ownDummyShadowTex;
  };
  const nearCfg = options?.nearShadowUniforms;
  const nearShadowUniforms: SecretSitesNearShadowUniforms = {
    uNearSunShadowMap: nearCfg?.uNearSunShadowMap ?? { value: getLocalDummyShadowMap() },
    uNearSunShadowMatrix: nearCfg?.uNearSunShadowMatrix ?? { value: new THREE.Matrix4() },
    uHasNearSunShadow: nearCfg?.uHasNearSunShadow ?? { value: 0.0 },
    uNearShadowRadius: nearCfg?.uNearShadowRadius ?? { value: 18.0 },
    uNearShadowCenter: nearCfg?.uNearShadowCenter ?? { value: new THREE.Vector3() },
    uShadowTapCount: nearCfg?.uShadowTapCount ?? { value: 9.0 },
  };

  const applySecretSolidFogClipPatch = (mat: THREE.MeshStandardMaterial, matKind: 0 | 1 | 2 | 3): void => {
    mat.customProgramCacheKey = () => `${SECRET_SITES_SOLID_CACHE_KEY}-k${matKind}`;
    mat.onBeforeCompile = (shader) => {
      const isSolid = matKind !== 3;
      const useNearShadow = isSolid && shader.fragmentShader.includes('#include <lights_fragment_begin>');

      shader.uniforms.uIsPlanarPass = planarClipUniforms.uIsPlanarPass;
      shader.uniforms.uWaterClipY = planarClipUniforms.uWaterClipY;
      shader.uniforms.uSunDir = sharedAtmoUniforms.uSunDir;
      shader.uniforms.uSunColor = sharedAtmoUniforms.uSunColor;
      shader.uniforms.uHazeColor = sharedAtmoUniforms.uHazeColor;
      shader.uniforms.uSkyHorizon = sharedAtmoUniforms.uSkyHorizon;
      shader.uniforms.uHazeDensity = sharedAtmoUniforms.uHazeDensity;
      shader.uniforms.uValleyBaseY = sharedAtmoUniforms.uValleyBaseY;
      shader.uniforms.uDustFactor = sharedAtmoUniforms.uDustFactor;
      shader.uniforms.uMatKind = { value: matKind };
      if (isSolid) {
        shader.uniforms.uContactOccluders = contactAOUniforms.uContactOccluders;
        shader.uniforms.uContactFade = contactAOUniforms.uContactFade;
        shader.uniforms.uBootAxis = contactAOUniforms.uBootAxis;
      }
      if (useNearShadow) {
        shader.uniforms.uNearSunShadowMap = nearShadowUniforms.uNearSunShadowMap;
        shader.uniforms.uNearSunShadowMatrix = nearShadowUniforms.uNearSunShadowMatrix;
        shader.uniforms.uHasNearSunShadow = nearShadowUniforms.uHasNearSunShadow;
        shader.uniforms.uNearShadowRadius = nearShadowUniforms.uNearShadowRadius;
        shader.uniforms.uNearShadowCenter = nearShadowUniforms.uNearShadowCenter;
        shader.uniforms.uShadowTapCount = nearShadowUniforms.uShadowTapCount;
      }

      const vertPars = /* glsl */ `
varying vec3 vSecWorldPos;
varying vec3 vSecWorldNorm;
`;
      const vertBody = /* glsl */ `
mat4 secWorldMat = modelMatrix;
#ifdef USE_INSTANCING
  secWorldMat = modelMatrix * instanceMatrix;
#endif
vSecWorldPos = (secWorldMat * vec4(transformed, 1.0)).xyz;
vSecWorldNorm = normalize(mat3(secWorldMat) * objectNormal);
`;
      const nearShadowPars = useNearShadow
        ? /* glsl */ `
uniform sampler2D uNearSunShadowMap;
uniform mat4 uNearSunShadowMatrix;
uniform float uHasNearSunShadow;
uniform float uNearShadowRadius;
uniform vec3 uNearShadowCenter;
uniform float uShadowTapCount;

const vec4 SEC_SHADOW_UNPACK = vec4(
  255.0 / 256.0,
  255.0 / 65536.0,
  255.0 / 16777216.0,
  1.0 / 16777216.0
);

float secEvalNearSunShadow(vec3 worldPos, vec3 worldNormal) {
  if (uHasNearSunShadow < 0.5) return 1.0;
  float rad = max(uNearShadowRadius, 4.0);
  float distXZ = length(worldPos.xz - uNearShadowCenter.xz);
  if (distXZ >= rad) return 1.0;
  vec3 sunRaw = -vec3(uNearSunShadowMatrix[0].z, uNearSunShadowMatrix[1].z, uNearSunShadowMatrix[2].z);
  float sunLen = length(sunRaw);
  vec3 sunDir = sunLen > 1e-6 ? (sunRaw / sunLen) : vec3(0.0, 1.0, 0.0);
  vec3 wn = normalize(worldNormal + vec3(0.0, 1e-6, 0.0));
  float ndl = clamp(dot(wn, sunDir), 0.0, 1.0);
  float ndlFade = smoothstep(0.06, 0.24, ndl);
  if (ndlFade <= 0.001) return 1.0;
  float safeNdl = clamp(ndl, 0.06, 0.9995);
  float slopeTan = clamp(sqrt(max(0.0, 1.0 - safeNdl * safeNdl)) / safeNdl, 0.0, 5.0);
  float edgeFade = 1.0 - smoothstep(rad * 0.78, rad, distXZ);
  vec3 offsetPos = worldPos + wn * (0.045 + 0.035 * min(slopeTan, 3.0)) + sunDir * 0.03;
  vec4 sc = uNearSunShadowMatrix * vec4(offsetPos, 1.0);
  vec3 proj = sc.xyz / max(sc.w, 0.0001);
  vec2 ndc = proj.xy * 2.0 - 1.0;
  float maxEdge = max(max(abs(ndc.x), abs(ndc.y)), abs(proj.z * 2.0 - 1.0));
  if (maxEdge >= 0.99) return 1.0;
  float boxFade = 1.0 - smoothstep(0.84, 0.99, maxEdge);
  float bias = 0.00035 + 0.00030 * slopeTan;
  float currentDepth = proj.z - bias;
  float spread = 1.45 / 1024.0;
  float rotAng = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float tapF = clamp(floor(uShadowTapCount + 0.5), 1.0, 9.0);
  int tapCount = int(tapF);
  float litSum = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= tapCount) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / tapF);
    float theta = fi * 2.39996323 + rotAng;
    vec2 offset = vec2(cos(theta), sin(theta)) * (r * spread);
    float d = dot(texture2D(uNearSunShadowMap, proj.xy + offset), SEC_SHADOW_UNPACK);
    litSum += step(currentDepth, d);
  }
  return mix(1.0, litSum / tapF, ndlFade * edgeFade * boxFade);
}
`
        : '';
      const fragPars = /* glsl */ `
uniform float uIsPlanarPass;
uniform float uWaterClipY;
uniform float uMatKind;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHazeColor;
uniform vec3 uSkyHorizon;
uniform float uHazeDensity;
uniform float uValleyBaseY;
uniform float uDustFactor;
varying vec3 vSecWorldPos;
varying vec3 vSecWorldNorm;

${isSolid ? CONTACT_AO_GLSL : ''}
${nearShadowPars}
${AERIAL_FOG_GLSL}

float secHash21(vec2 p) {
  vec2 q = fract(p * vec2(127.1, 311.7));
  q += dot(q, q + 34.23);
  return fract(q.x * q.y);
}

float secNoise2(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(secHash21(cell), secHash21(cell + vec2(1.0, 0.0)), u.x),
    mix(secHash21(cell + vec2(0.0, 1.0)), secHash21(cell + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float secTriplanarNoise(vec3 wp, vec3 wn, float freq) {
  vec3 w = abs(wn);
  w = pow(w, vec3(3.0));
  w /= max(w.x + w.y + w.z, 1e-4);
  float nx = secNoise2(wp.yz * freq);
  float ny = secNoise2(wp.xz * freq);
  float nz = secNoise2(wp.xy * freq);
  return nx * w.x + ny * w.y + nz * w.z;
}

vec3 secModulateColor(vec3 rgb, vec3 wp, vec3 wn) {
  vec3 secN = normalize(wn + vec3(0.0, 1e-5, 0.0));
  if (uMatKind < 0.5) {
    // Carved stratified stone: triplanar mineral grain + horizontal ashlar bevel seams
    float coarse = secTriplanarNoise(wp, secN, 0.42);
    float fine = secTriplanarNoise(wp, secN, 2.65);
    float strata = 0.5 + 0.5 * sin(wp.y * 2.1 + coarse * 3.2);
    float seam = smoothstep(0.86, 0.99, abs(sin(wp.y * 1.65)));
    rgb *= mix(0.78, 1.14, coarse * 0.48 + fine * 0.30 + strata * 0.22);
    rgb *= mix(1.0, 0.72, seam * 0.55);
  } else if (uMatKind < 1.5) {
    // Cast bronze/metal: fine anisotropic patina brushing + slight rim bevel highlight
    float brush = secTriplanarNoise(wp * vec3(1.0, 3.8, 1.0), secN, 2.2);
    float patina = secTriplanarNoise(wp, secN, 0.85);
    rgb *= mix(0.86, 1.16, brush * 0.65 + patina * 0.35);
  } else if (uMatKind < 2.5) {
    // Mineral crystal: subtle internal facet banding
    float vein = secTriplanarNoise(wp, secN, 1.85);
    rgb *= mix(0.88, 1.18, vein);
  }
  return rgb;
}

float secModulateRoughness(float rough, vec3 wp, vec3 wn) {
  vec3 secRN = normalize(wn + vec3(0.0, 1e-5, 0.0));
  if (uMatKind < 0.5) {
    float rGrain = secTriplanarNoise(wp, secRN, 2.1);
    return clamp(rough + (rGrain - 0.5) * 0.16, 0.52, 0.98);
  }
  if (uMatKind < 1.5) {
    float rPat = secTriplanarNoise(wp, secRN, 1.4);
    return clamp(rough + (rPat - 0.5) * 0.20, 0.18, 0.62);
  }
  return rough;
}

bool secShouldClipPlanar(float worldY) {
  return uIsPlanarPass > 0.5 && worldY < uWaterClipY;
}

vec3 secApplyAerialFog(vec3 col, vec3 worldPos) {
  return evalAerialVolumetricFog(
    col,
    cameraPosition,
    worldPos,
    uSunDir,
    uSunColor,
    uHazeColor,
    uSkyHorizon,
    uHazeDensity,
    uValleyBaseY,
    ${DEFAULT_AERIAL_FOG_SCALE_HEIGHT.toFixed(1)},
    ${DEFAULT_AERIAL_FOG_ONSET_DIST.toFixed(1)},
    0.85,
    uDustFactor,
    ${DEFAULT_AERIAL_FOG_MAX_OPACITY.toFixed(2)}
  );
}
`;
      const colorFragPatch = isSolid
        ? /* glsl */ `#include <color_fragment>
diffuseColor.rgb = secModulateColor(diffuseColor.rgb, vSecWorldPos, vSecWorldNorm);
diffuseColor.rgb *= mix(0.42, 1.0, aoEvalContactOccluders(vSecWorldPos, normalize(vSecWorldNorm + vec3(0.0, 1e-5, 0.0))));
`
        : /* glsl */ `#include <color_fragment>
diffuseColor.rgb = secModulateColor(diffuseColor.rgb, vSecWorldPos, vSecWorldNorm);
`;
      const roughFragPatch = /* glsl */ `#include <roughnessmap_fragment>
roughnessFactor = secModulateRoughness(roughnessFactor, vSecWorldPos, vSecWorldNorm);
`;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${vertPars}`)
        .replace('#include <project_vertex>', `${vertBody}\n#include <project_vertex>`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${fragPars}`)
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>\nif (secShouldClipPlanar(vSecWorldPos.y)) discard;`
        )
        .replace('#include <color_fragment>', colorFragPatch)
        .replace('#include <roughnessmap_fragment>', roughFragPatch)
        .replace(
          '#include <opaque_fragment>',
          `outgoingLight = secApplyAerialFog(outgoingLight, vSecWorldPos);\n#include <opaque_fragment>`
        )
        .replace('#include <fog_fragment>', '/* aerial fog applied pre-tonemap */');
      if (useNearShadow) {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <lights_fragment_begin>',
          `#include <lights_fragment_begin>\nfloat secNearVis = secEvalNearSunShadow(vSecWorldPos, vSecWorldNorm);\nreflectedLight.directDiffuse *= mix(0.24, 1.0, secNearVis);\nreflectedLight.directSpecular *= secNearVis;`
        );
      }
    };
    mat.needsUpdate = true;
  };

  const group = new THREE.Group();
  group.name = options?.name ?? `secret_sites_${worldId}`;
  group.userData = {
    tier: 3,
    noNav: true,
    secretSiteIds: sites.map((s) => s.id),
  };

  const staticGroup = new THREE.Group();
  staticGroup.name = `${group.name}_static`;
  const stoneGroup = new THREE.Group();
  const metalGroup = new THREE.Group();
  const crystalGroup = new THREE.Group();
  staticGroup.add(stoneGroup, metalGroup, crystalGroup);

  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.08,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.78,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.2,
    metalness: 0.14,
    emissive: new THREE.Color(palette.crystalEmissive),
    emissiveIntensity: Math.min(0.24, maxEmissive),
  });
  applySecretSolidFogClipPatch(stoneMat, 0);
  applySecretSolidFogClipPatch(metalMat, 1);
  applySecretSolidFogClipPatch(crystalMat, 2);

  const ownedGeos = new Set<THREE.BufferGeometry>();
  const ctx: SiteBuildContext = {
    palette,
    stoneGroup,
    metalGroup,
    crystalGroup,
    stoneMat,
    metalMat,
    crystalMat,
    emissiveGeos: [],
    volumetricGeos: [],
    sunGlintGeos: [],
    ownedGeos,
    motes: [],
    rng: makeRng(hashId(worldId) ^ 0x51a7e3),
    currentSiteIdx: 0,
  };

  const metas: SecretSiteMeta[] = [];

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    const siteIdx = Math.min(1, i);
    ctx.currentSiteIdx = siteIdx;
    const groundMinY = sampleSiteGroundMinY(site, terrain);
    const skirtBottomY = Math.min(
      site.pos.y - SECRET_SITES_MIN_SKIRT_DEPTH_M,
      groundMinY - SECRET_SITES_SKIRT_EMBED_MARGIN_M
    );
    const builder = SITE_BUILDERS[site.id];
    const topY = builder(ctx, site, skirtBottomY);
    addTellVisuals(ctx, site, topY, hashId(site.id), siteIdx);
    metas.push(
      Object.freeze({
        id: site.id,
        worldId: site.worldId,
        band: site.band,
        tellKind: site.tellKind,
        claimMode: site.claimMode,
        pos: Object.freeze({ x: site.pos.x, y: site.pos.y, z: site.pos.z }),
        groundMinY,
        skirtBottomY,
        topY,
        radiusM: site.band === 'outer_frontier' ? 20 : 16,
      })
    );
  }

  // Batch all static stone / metal / crystal parts into <= 3 drawables via batchStaticSubtree
  batchStaticSubtree(staticGroup, {
    preserveVertexColors: true,
    disposableGeometries: ownedGeos,
  });

  // Apply shadow flags + optional planar reflection tagging on static hero silhouettes
  let shadowCasterCount = 0;
  staticGroup.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const isCrystal = mesh.material === crystalMat;
    mesh.castShadow = castShadow && !isCrystal;
    mesh.receiveShadow = receiveShadow;
    if (mesh.castShadow) shadowCasterCount++;
    if (enableReflections) enableReflectionLayer(mesh, false);
  });
  group.add(staticGroup);

  const sharedTellTime = { value: 0 };
  const sharedTellMaxEmissive = { value: maxEmissive };
  const sharedDistFade = { value: new THREE.Vector2(1.0, 1.0) };
  const sharedSiteFade = { value: new THREE.Vector2(1.0, 1.0) };

  // Shared emissive tell material (clamped <= 0.90) with per-site uSiteFade + aerial fog + planar clip
  const emissiveMaterial = new THREE.ShaderMaterial({
    vertexShader: SECRET_TELL_EMISSIVE_VERT,
    fragmentShader: SECRET_TELL_EMISSIVE_FRAG,
    vertexColors: true,
    uniforms: {
      uTime: { value: 0 },
      uMaxEmissive: { value: maxEmissive },
      uSiteFade: sharedSiteFade,
      uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
      uWaterClipY: planarClipUniforms.uWaterClipY,
      uSunDir: sharedAtmoUniforms.uSunDir,
      uSunColor: sharedAtmoUniforms.uSunColor,
      uHazeColor: sharedAtmoUniforms.uHazeColor,
      uSkyHorizon: sharedAtmoUniforms.uSkyHorizon,
      uHazeDensity: sharedAtmoUniforms.uHazeDensity,
      uValleyBaseY: sharedAtmoUniforms.uValleyBaseY,
      uDustFactor: sharedAtmoUniforms.uDustFactor,
    },
  });

  // Merge custom-attribute emissive & volumetric/glint geometries cleanly
  const mergeWithCustomAttr = (
    geos: THREE.BufferGeometry[],
    attrName: string,
    itemSize: number,
    includeSiteIdx = false,
    includeNormals = false
  ): THREE.BufferGeometry | null => {
    if (geos.length === 0) return null;
    let totalVerts = 0;
    let anyUv = false;
    for (let i = 0; i < geos.length; i++) {
      const p = geos[i].getAttribute('position');
      if (p) totalVerts += p.count;
      if (geos[i].getAttribute('uv')) anyUv = true;
    }
    if (totalVerts < 3) {
      for (let i = 0; i < geos.length; i++) geos[i].dispose();
      return null;
    }
    const outPos = new Float32Array(totalVerts * 3);
    const outNorm = includeNormals ? new Float32Array(totalVerts * 3) : null;
    const outCol = new Float32Array(totalVerts * 3);
    const outCustom = new Float32Array(totalVerts * itemSize);
    const outSiteIdx = includeSiteIdx ? new Float32Array(totalVerts) : null;
    const outUv = anyUv ? new Float32Array(totalVerts * 2) : null;
    let offset = 0;
    for (let i = 0; i < geos.length; i++) {
      const g = geos[i];
      if (includeNormals && !g.getAttribute('normal')) {
        g.computeVertexNormals();
      }
      const p = g.getAttribute('position');
      const n = outNorm ? g.getAttribute('normal') : null;
      const c = g.getAttribute('color');
      const a = g.getAttribute(attrName);
      const s = outSiteIdx ? g.getAttribute('aSiteIdx') : null;
      const u = outUv ? g.getAttribute('uv') : null;
      if (!p) {
        g.dispose();
        continue;
      }
      for (let v = 0; v < p.count; v++) {
        const dst3 = (offset + v) * 3;
        outPos[dst3] = p.getX(v);
        outPos[dst3 + 1] = p.getY(v);
        outPos[dst3 + 2] = p.getZ(v);
        if (outNorm) {
          if (n) {
            outNorm[dst3] = n.getX(v);
            outNorm[dst3 + 1] = n.getY(v);
            outNorm[dst3 + 2] = n.getZ(v);
          } else {
            outNorm[dst3] = 0;
            outNorm[dst3 + 1] = 1;
            outNorm[dst3 + 2] = 0;
          }
        }
        if (c) {
          outCol[dst3] = c.getX(v);
          outCol[dst3 + 1] = c.getY(v);
          outCol[dst3 + 2] = c.getZ(v);
        } else {
          outCol[dst3] = 1;
          outCol[dst3 + 1] = 1;
          outCol[dst3 + 2] = 1;
        }
        if (a) {
          const dstA = (offset + v) * itemSize;
          outCustom[dstA] = a.getX(v);
          if (itemSize >= 2) outCustom[dstA + 1] = a.getY(v);
          if (itemSize >= 3) outCustom[dstA + 2] = a.getZ(v);
          if (itemSize >= 4) outCustom[dstA + 3] = a.getW(v);
        }
        if (outSiteIdx && s) {
          outSiteIdx[offset + v] = s.getX(v);
        }
        if (outUv && u) {
          const dst2 = (offset + v) * 2;
          outUv[dst2] = u.getX(v);
          outUv[dst2 + 1] = u.getY(v);
        }
      }
      offset += p.count;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
    if (outNorm) merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
    merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
    merged.setAttribute(attrName, new THREE.BufferAttribute(outCustom, itemSize));
    if (outSiteIdx) merged.setAttribute('aSiteIdx', new THREE.BufferAttribute(outSiteIdx, 1));
    if (outUv) merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
    merged.computeBoundingSphere();
    return merged;
  };

  const emissiveGeo = mergeWithCustomAttr(ctx.emissiveGeos, 'aTellPulse', 2, true, true);
  if (emissiveGeo) {
    ownedGeos.add(emissiveGeo);
    const emissiveMesh = new THREE.Mesh(emissiveGeo, emissiveMaterial);
    emissiveMesh.name = `${group.name}_emissive_tells`;
    emissiveMesh.castShadow = false;
    emissiveMesh.receiveShadow = false;
    if (enableReflections) enableReflectionLayer(emissiveMesh, false);
    group.add(emissiveMesh);
  }

  const volumetricMaterial = new THREE.ShaderMaterial({
    vertexShader: SECRET_TELL_VOLUMETRIC_VERT,
    fragmentShader: SECRET_TELL_VOLUMETRIC_FRAG,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: sharedTellTime,
      uMaxEmissive: sharedTellMaxEmissive,
      uDistFade: sharedDistFade,
      uSiteFade: sharedSiteFade,
      uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
      uWaterClipY: planarClipUniforms.uWaterClipY,
      uHazeDensity: sharedAtmoUniforms.uHazeDensity,
      uValleyBaseY: sharedAtmoUniforms.uValleyBaseY,
    },
  });

  const volumetricGeo = mergeWithCustomAttr(ctx.volumetricGeos, 'aTellMeta', 4, true);
  if (volumetricGeo) {
    ownedGeos.add(volumetricGeo);
    const volMesh = new THREE.Mesh(volumetricGeo, volumetricMaterial);
    volMesh.name = `${group.name}_volumetric_tells`;
    volMesh.castShadow = false;
    volMesh.receiveShadow = false;
    volMesh.renderOrder = 3;
    group.add(volMesh);
  }

  let sunGlintMaterial: THREE.ShaderMaterial | null = null;
  const sunGlintGeo = mergeWithCustomAttr(ctx.sunGlintGeos, 'aTellMeta', 4, true);
  if (sunGlintGeo) {
    ownedGeos.add(sunGlintGeo);
    sunGlintMaterial = new THREE.ShaderMaterial({
      vertexShader: SECRET_TELL_VOLUMETRIC_VERT,
      fragmentShader: SECRET_TELL_VOLUMETRIC_FRAG,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: sharedTellTime,
        uMaxEmissive: sharedTellMaxEmissive,
        uDistFade: sharedDistFade,
        uSiteFade: sharedSiteFade,
        uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
        uWaterClipY: planarClipUniforms.uWaterClipY,
        uHazeDensity: sharedAtmoUniforms.uHazeDensity,
        uValleyBaseY: sharedAtmoUniforms.uValleyBaseY,
      },
    });
    const glintMesh = new THREE.Mesh(sunGlintGeo, sunGlintMaterial);
    glintMesh.name = `${group.name}_sun_glint_tells`;
    glintMesh.castShadow = false;
    glintMesh.receiveShadow = false;
    glintMesh.renderOrder = 4;
    group.add(glintMesh);
  }

  let tellInstancedMesh: THREE.InstancedMesh | null = null;
  let moteMat: THREE.MeshStandardMaterial | null = null;
  if (ctx.motes.length > 0) {
    const moteGeo = makeMoteGeometry();
    ownedGeos.add(moteGeo);
    moteMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.55,
      metalness: 0.12,
      emissive: new THREE.Color(0x182228),
      emissiveIntensity: Math.min(0.14, maxEmissive),
      side: THREE.DoubleSide,
    });
    applySecretSolidFogClipPatch(moteMat, 3);
    tellInstancedMesh = new THREE.InstancedMesh(moteGeo, moteMat, ctx.motes.length);
    tellInstancedMesh.name = `${group.name}_kinetic_tells`;
    tellInstancedMesh.castShadow = false;
    tellInstancedMesh.receiveShadow = false;
    for (let i = 0; i < ctx.motes.length; i++) {
      _tmpColorA.setHex(ctx.motes[i].colorHex);
      tellInstancedMesh.setColorAt(i, _tmpColorA);
    }
    if (tellInstancedMesh.instanceColor) tellInstancedMesh.instanceColor.needsUpdate = true;
    updateMoteMatrices(tellInstancedMesh, ctx.motes, 0);
    tellInstancedMesh.computeBoundingSphere();
    tellInstancedMesh.frustumCulled = false;
    group.add(tellInstancedMesh);
  }

  const finalGeos = new Set<THREE.BufferGeometry>(ownedGeos);
  const finalMats = new Set<THREE.Material>([stoneMat, metalMat, crystalMat, emissiveMaterial, volumetricMaterial]);
  if (sunGlintMaterial) finalMats.add(sunGlintMaterial);
  if (moteMat) finalMats.add(moteMat);
  group.traverse((obj) => {
    const asMesh = obj as THREE.Mesh;
    if (asMesh.geometry) finalGeos.add(asMesh.geometry);
    if (asMesh.material && !Array.isArray(asMesh.material)) finalMats.add(asMesh.material);
  });

  const counts = countSceneDrawables(group);
  const drawableCount = counts.meshes + counts.instancedMeshes;

  let disposed = false;

  const computeDistFadeForSite = (idx: number, p: THREE.Vector3): number => {
    if (idx < 0 || idx >= metas.length) return 1.0;
    const s = metas[idx].pos;
    const d = Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z);
    // Subtle atmospheric distance fade beyond 2.8 km while staying visible as horizon tells
    return d <= 2800 ? 1.0 : clamp(1.0 - (d - 2800) / 3600, 0.25, 1.0);
  };

  const handle: SecretSitesVisualHandle = {
    worldId,
    group,
    sites: Object.freeze(metas),
    drawableCount,
    shadowCasterCount,
    maxEmissive,
    emissiveMaterial,
    volumetricMaterial,
    sunGlintMaterial,
    tellInstancedMesh,
    contactAOUniforms,
    update(simTime: number, playerPos?: THREE.Vector3): void {
      if (disposed) return;
      const safeTime = Number.isFinite(simTime) ? simTime : 0;
      setUniformIfChanged(emissiveMaterial.uniforms.uTime, safeTime);
      setUniformIfChanged(sharedTellTime, safeTime);

      if (playerPos) {
        const f0 = metas.length > 0 ? computeDistFadeForSite(0, playerPos) : 1.0;
        const f1 = metas.length > 1 ? computeDistFadeForSite(1, playerPos) : f0;
        const cur = sharedDistFade.value;
        if (Math.abs(cur.x - f0) > 1e-6 || Math.abs(cur.y - f1) > 1e-6) {
          cur.set(f0, f1);
        }
      }

      if (tellInstancedMesh) {
        updateMoteMatrices(tellInstancedMesh, ctx.motes, safeTime);
      }
    },
    setDiscoveredMask(discoveredIds: ReadonlySet<string>): void {
      if (disposed) return;
      // Gently calm each site's tell immediately upon discovery while keeping undiscovered sites at 1.0
      const f0 = metas.length > 0 && discoveredIds.has(metas[0].id) ? 0.45 : 1.0;
      const f1 = metas.length > 1 ? (discoveredIds.has(metas[1].id) ? 0.45 : 1.0) : f0;
      const cur = sharedSiteFade.value;
      if (Math.abs(cur.x - f0) > 1e-6 || Math.abs(cur.y - f1) > 1e-6) {
        cur.set(f0, f1);
      }
    },
    setContactOccluders(input: ContactOccludersInput): void {
      if (disposed) return;
      updateContactOccluders(contactAOUniforms, input);
    },
    setNearSunShadow(
      shadowMap: THREE.Texture | null,
      shadowMatrix: THREE.Matrix4,
      enabled: boolean,
      center?: { x: number; y: number; z: number } | null,
      radiusM?: number
    ): void {
      if (disposed) return;
      nearShadowUniforms.uNearSunShadowMap.value = shadowMap ?? getLocalDummyShadowMap();
      nearShadowUniforms.uNearSunShadowMatrix.value.copy(shadowMatrix);
      nearShadowUniforms.uHasNearSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
      if (center && Number.isFinite(center.x) && Number.isFinite(center.y) && Number.isFinite(center.z)) {
        nearShadowUniforms.uNearShadowCenter.value.set(center.x, center.y, center.z);
      }
      if (typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0) {
        nearShadowUniforms.uNearShadowRadius.value = radiusM;
      }
    },
    setShadowTapCount(taps: number): void {
      if (disposed) return;
      if (typeof taps === 'number' && Number.isFinite(taps)) {
        nearShadowUniforms.uShadowTapCount.value = clamp(Math.round(taps), 1, 9);
      }
    },
    setSunDir(dir: { x: number; y: number; z: number }): void {
      if (disposed || !dir) return;
      const { x, y, z } = dir;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      const lenSq = x * x + y * y + z * z;
      if (lenSq <= 1e-6) return;
      const invLen = 1 / Math.sqrt(lenSq);
      sharedAtmoUniforms.uSunDir.value.set(x * invLen, y * invLen, z * invLen);
    },
    applyClimate(climate: ClimateConfig): void {
      if (disposed || !climate) return;
      if (climate.sunColorHex) sharedAtmoUniforms.uSunColor.value.set(climate.sunColorHex);
      if (climate.hazeColorHex) sharedAtmoUniforms.uHazeColor.value.set(climate.hazeColorHex);
      if (climate.skyHorizonHex) sharedAtmoUniforms.uSkyHorizon.value.set(climate.skyHorizonHex);
      const safeHumidity = Number.isFinite(climate.baseHumidity) ? clamp(climate.baseHumidity, 0, 1) : 0;
      const safeDust = Number.isFinite(climate.dustIntensity) ? clamp(climate.dustIntensity, 0, 1) : 0;
      sharedAtmoUniforms.uDustFactor.value = safeDust;
      sharedAtmoUniforms.uHazeDensity.value =
        typeof climate.hazeDensity === 'number' &&
        Number.isFinite(climate.hazeDensity) &&
        climate.hazeDensity > 0
          ? climate.hazeDensity
          : 0.00018 + safeHumidity * 0.0001 + safeDust * 0.00014;
      handle.setSunDir(climate.sunDir);
    },
    getDrawableCount(): number {
      return drawableCount;
    },
    isDisposed(): boolean {
      return disposed;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unregisterPlanarClip();
      if (group.parent) group.parent.remove(group);
      if (tellInstancedMesh) {
        tellInstancedMesh.dispose();
      }
      for (const geo of finalGeos) {
        geo.dispose();
      }
      finalGeos.clear();
      for (const mat of finalMats) {
        mat.dispose();
      }
      finalMats.clear();
      if (ownDummyShadowTex) {
        ownDummyShadowTex.dispose();
        ownDummyShadowTex = null;
      }
    },
  };

  if (options?.disposables) {
    options.disposables.push({ dispose: () => handle.dispose() });
  }

  return handle;
}
