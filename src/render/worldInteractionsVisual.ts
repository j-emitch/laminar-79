/**
 * D3 batched/instanced 3D visual builder for all world interactables from
 * `src/sim/worldInteractions.ts` across all 8 FlightWorlds.
 *
 * Design guarantees:
 * - Strictly `<= 6` drawables per world (5 on non-ice worlds, 6 on Borealis):
 *   1. `world_interactables_solid` (merged PBR frames, bases, masts, cairns, shelters)
 *   2. `world_interactables_emissive` (merged accents, lamps, petals, throat rings)
 *   3. `world_interactables_grapple_cues` (instanced billboard reticle cues at anchorPos)
 *   4. `world_interactables_beacons` (instanced soft vertical signal halos)
 *   5. `world_interactables_kinetics` (instanced windsock cones, bell clappers, coil rings)
 *   6. `world_interactables_thin_ice` (Borealis-only Voronoi crack fracture discs)
 * - Subtle emissive glow strictly capped at `<= 0.65`.
 * - Zero GLSL ES reserved words, zero dead uniforms, zero inverted smoothstep bounds.
 * - Zero per-frame heap allocations in `update()`.
 * - Clean, idempotent `dispose()`.
 */

import * as THREE from 'three';
import {
  countSceneDrawables,
  mergeStaticGeometries,
} from '../perf/geometryOptimizer';
import { setUniformIfChanged } from '../perf/shaderOptimizer';
import type { ClimateConfig } from '../sim/climate';
import { TIER2_POIS, type Tier2PoiEntry } from '../sim/discoveryAtlas';
import type { FlightWorld } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import {
  THIN_ICE_FLEX_FALLOFF,
  THIN_ICE_FREEBOARD,
  THIN_ICE_SEGMENTS,
  THIN_ICE_SKIRT_DEPTH,
  THIN_ICE_SKIRT_FLARE,
  thinIceDeflection,
  thinIceFlexRadius,
  thinIceRadius,
  type IceFractureState,
  type WorldInteractable,
  type WorldInteractableRegistry,
} from '../sim/worldInteractions';
import {
  CONTACT_AO_GLSL,
  createContactAOUniforms,
  updateContactOccluders,
  type ContactAOUniforms,
  type ContactOccludersInput,
} from './ambientOcclusion';
import { AERIAL_FOG_GLSL, DEFAULT_AERIAL_FOG_ONSET_DIST, DEFAULT_AERIAL_FOG_MAX_OPACITY, DEFAULT_AERIAL_FOG_SCALE_HEIGHT } from './atmosphericFog';
import {
  createPlanarClipUniforms,
  enableReflectionLayer,
  registerPlanarClipTarget,
  type PlanarClipUniforms,
} from './planarReflection';

export const WORLD_INTERACTIONS_MAX_DRAWABLES = 6;
export const WORLD_INTERACTIONS_MAX_EMISSIVE = 0.65;
export const WORLD_INTERACTIONS_SOLID_CACHE_KEY = 'wi-solid-pbr-fog-v1';
export const WORLD_INTERACTIONS_KINETIC_CACHE_KEY = 'wi-kinetics-pbr-fog-v1';

const SKIRT_DEPTH_M = 4.8;
const ORDINARY_STROBE_MAX_DIST_M = 42;
const MAJOR_STROBE_FADE_START_M = 65;
const MAJOR_STROBE_MAX_DIST_M = 135;

export interface WorldInteractionsAtmosphere {
  sunDir: readonly [number, number, number];
  sunColor: number;
  hazeColor: number;
  skyHorizon: number;
  hazeDensity: number;
  valleyBaseY: number;
  dustFactor: number;
}

const WORLD_ATMOSPHERE_DEFAULTS: Readonly<Record<FlightWorld, WorldInteractionsAtmosphere>> = {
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
    // Pelagia ocean: marine haze, sea-level datum >= 40, low dust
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
    // Sahara desert: warm arid dust haze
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

export interface WorldInteractionsVisualOptions {
  /** Whether primary solid structures cast shadows (default true). */
  castShadow?: boolean;
  /** Whether primary solid structures receive shadows (default true). */
  receiveShadow?: boolean;
  /** Register solid/emissive props on Layer-2 planar water reflections (default true). */
  enableReflections?: boolean;
  /** Ceiling on emissive intensity, clamped to `<= 0.65` (default `0.65`). */
  maxEmissive?: number;
  /** Optional root group name (default `world_interactions_${registry.worldId}`). */
  name?: string;
  /** Optional initial water plane Y for planar reflection clipping. */
  waterLevel?: number;
  /** Optional live ClimateConfig override used to derive aerial fog & water plane defaults. */
  climate?: Partial<ClimateConfig>;
  /** Optional overrides for shared aerial fog uniforms (takes precedence over `climate`). */
  atmosphere?: Partial<WorldInteractionsAtmosphere>;
  /** Optional shared 4-slot contact-AO uniform bag from `worldRenderer.ts`. */
  contactAOUniforms?: ContactAOUniforms;
  /** Optional shared near-sun shadow uniform bag for Borealis thin ice. */
  nearShadowUniforms?: Partial<WorldInteractionsNearShadowUniforms>;
  /** Optional shared disposables array; disposal remains idempotent. */
  disposables?: Array<{ dispose(): void }>;
}

export interface WorldInteractionsNearShadowUniforms {
  uNearSunShadowMap: { value: THREE.Texture };
  uNearSunShadowMatrix: { value: THREE.Matrix4 };
  uHasNearSunShadow: { value: number };
  uShadowTapCount: { value: number };
  uNearShadowCenter: { value: THREE.Vector3 };
  uNearShadowRadius: { value: number };
}

export interface WorldInteractionsVisualHandle {
  readonly worldId: FlightWorld;
  readonly group: THREE.Group;
  readonly drawableCount: number;
  readonly itemCount: number;
  readonly grappleCueCount: number;
  readonly thinIceCount: number;
  readonly maxEmissive: number;
  readonly solidMesh: THREE.Mesh | null;
  readonly emissiveMaterial: THREE.ShaderMaterial | null;
  readonly grappleCueMaterial: THREE.ShaderMaterial | null;
  readonly beaconMaterial: THREE.ShaderMaterial | null;
  readonly kineticMesh: THREE.InstancedMesh | null;
  readonly thinIceMaterial: THREE.ShaderMaterial | null;
  readonly contactAOUniforms: ContactAOUniforms;
  update(
    simTime: number,
    playerPos?: { x: number; y: number; z: number } | null,
    activeInteractableId?: string | null,
    activeGrappleAnchorId?: string | null,
    windDirXZ?: { x: number; z: number } | null
  ): void;
  setContactOccluders(input: ContactOccludersInput): void;
  setNearSunShadow(
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    shadowTapCountOrCenter?: number | { x: number; y: number; z: number } | null,
    radiusM?: number
  ): void;
  setShadowTapCount(taps: number): void;
  setSunDir?(dir: { x: number; y: number; z: number }): void;
  getDrawableCount(): number;
  getThinIceFractureState(id: string): IceFractureState | null;
  isDisposed(): boolean;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// GLSL Shaders (zero reserved words, zero dead uniforms, zero inverted smoothstep)
// ---------------------------------------------------------------------------

export const INTERACTABLE_EMISSIVE_VERT = /* glsl */ `
  attribute vec4 aCueState;

  varying vec3 vTint;
  varying vec4 vCueState;
  varying vec3 vWorldPos;
  varying float vDistToCam;

  void main() {
    vTint = color;
    vCueState = aCueState;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec4 mvPos = viewMatrix * wp;
    vDistToCam = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const INTERACTABLE_EMISSIVE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;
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
  varying vec4 vCueState;
  varying vec3 vWorldPos;
  varying float vDistToCam;

  ${AERIAL_FOG_GLSL}

  void main() {
    if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;

    float progress = clamp(vCueState.x, 0.0, 1.0);
    float doneFlag = clamp(vCueState.y, 0.0, 1.0);
    float focusFlag = clamp(vCueState.z, 0.0, 1.0);
    float engaged = clamp(vCueState.z - 1.0, 0.0, 1.0);
    float phaseOffset = vCueState.w;

    float pulse = 0.72 + 0.28 * sin(uTime * 2.6 + max(phaseOffset, 0.0) * 6.28318);
    float lift = mix(0.55, 0.96, max(progress, focusFlag));
    float doneScale = mix(1.0, 0.42, doneFlag);
    float farFade = 1.0 - smoothstep(260.0, 680.0, vDistToCam);

    // A focused tool only wakes the lamp. Casting the line or triggering a
    // repeatable action lights its white core for the actual action window.
    vec3 litTint = mix(vTint, vec3(0.88, 0.97, 1.0), engaged * 0.65 + progress * (1.0 - doneFlag) * 0.21);
    vec3 doneTint = mix(litTint, vec3(0.45, 0.95, 0.72), doneFlag * 0.65);
    float gain = min(uMaxEmissive, pulse * lift * doneScale * uMaxEmissive);
    vec3 outCol = min(doneTint * mix(0.32, 1.0, farFade) * (0.35 + gain), vec3(uMaxEmissive));
    if (phaseOffset < 0.0) {
      // Recessed scales use the fourth channel for distance along the inlay.
      // They fill and drain with the same progress as the instrument.
      float h = -1.0 - phaseOffset;
      float cell = abs(fract(h * 18.0) - 0.5);
      float filled = max(engaged, smoothstep(h - 0.012, h + 0.012, progress));
      float lens = mix(1.0 - 0.68 * smoothstep(0.32, 0.48, cell), 0.86, smoothstep(10.0, 35.0, vDistToCam));
      outCol *= lens * mix(0.12 + 0.1 * focusFlag, 1.0, filled);
    }

    vec3 fogged = evalAerialVolumetricFog(
      outCol,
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
    gl_FragColor = vec4(fogged, 1.0);
  }
`;

export const GRAPPLE_CUE_VERT = /* glsl */ `
  attribute vec4 aInstanceCue;

  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vCueColor;
  varying vec4 vCueMeta;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vCueColor = aInstanceCue.rgb;
    float cuePower = aInstanceCue.a;
    vCueMeta = vec4(cuePower, 0.0, 0.0, 0.0);

    vec4 centerWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vWorldPos = centerWorld.xyz;
    vec4 centerView = viewMatrix * centerWorld;
    float dist = max(1.0, length(centerView.xyz));
    float sizeScale = clamp(0.85 + dist * 0.018, 0.85, 2.2) * (1.0 + 0.08 * sin(uTime * 3.8));
    centerView.xy += position.xy * sizeScale;
    gl_Position = projectionMatrix * centerView;
  }
`;

export const GRAPPLE_CUE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;
  uniform float uIsPlanarPass;
  uniform float uWaterClipY;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;

  varying vec2 vUv;
  varying vec3 vCueColor;
  varying vec4 vCueMeta;
  varying vec3 vWorldPos;

  ${AERIAL_FOG_GLSL}

  void main() {
    if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;

    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float dia = abs(p.x) + abs(p.y);

    float ring = smoothstep(0.56, 0.62, r) * (1.0 - smoothstep(0.68, 0.74, r));
    float diamond = smoothstep(0.42, 0.48, dia) * (1.0 - smoothstep(0.54, 0.60, dia));
    float dotCore = 1.0 - smoothstep(0.06, 0.14, r);

    float focus = clamp(vCueMeta.x, 0.0, 1.0);
    float angle = atan(p.y, p.x);
    float brackets = smoothstep(0.15, 0.45, abs(sin(angle * 2.0 + uTime * (0.4 + focus * 1.4))));

    float shape = clamp(ring * brackets + diamond * (0.45 + focus * 0.55) + dotCore * 0.65, 0.0, 1.0);
    if (shape < 0.04) discard;

    float optDepth = evalAerialOpticalDepth(
      cameraPosition.y,
      vWorldPos.y,
      length(vWorldPos - cameraPosition),
      ${DEFAULT_AERIAL_FOG_ONSET_DIST.toFixed(1)},
      uHazeDensity,
      uValleyBaseY,
      ${DEFAULT_AERIAL_FOG_SCALE_HEIGHT.toFixed(1)}
    );
    float fogTrans = clamp(exp(-optDepth), 0.0, 1.0);

    float alpha = shape * mix(0.26, 0.78, focus) * fogTrans;
    if (alpha < 0.01) discard;
    float emissiveCap = min(uMaxEmissive, mix(0.32, uMaxEmissive, focus));
    gl_FragColor = vec4(vCueColor * emissiveCap * 1.15 * fogTrans, alpha);
  }
`;

export const BEACON_HALO_VERT = /* glsl */ `
  attribute vec4 aInstanceBeacon;

  varying vec2 vUv;
  varying vec3 vBeaconCol;
  varying float vBeaconStrength;
  varying vec3 vWorldPos;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vBeaconCol = aInstanceBeacon.rgb;
    vBeaconStrength = aInstanceBeacon.a;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec4 mvPos = viewMatrix * wp;
    vViewNormal = normalize(normalMatrix * mat3(instanceMatrix) * normal + vec3(0.0, 1e-6, 0.0));
    vViewDir = normalize(-mvPos.xyz + vec3(0.0, 0.0, 1e-6));
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const BEACON_HALO_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;
  uniform float uIsPlanarPass;
  uniform float uWaterClipY;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;

  varying vec2 vUv;
  varying vec3 vBeaconCol;
  varying float vBeaconStrength;
  varying vec3 vWorldPos;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  ${AERIAL_FOG_GLSL}

  void main() {
    if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;

    float strength = clamp(vBeaconStrength, 0.0, 1.0);
    if (strength <= 0.01) discard;

    float ndotv = clamp(abs(dot(normalize(vViewNormal + vec3(0.0, 1e-6, 0.0)), normalize(vViewDir + vec3(0.0, 0.0, 1e-6)))), 0.0, 1.0);
    float edgeRoll = pow(ndotv, 1.45);
    float vFade = smoothstep(0.0, 0.28, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
    float phase = vWorldPos.x * 0.13 + vWorldPos.z * 0.17;
    float pulseWave = 0.5 + 0.5 * sin(uTime * 3.1 + phase);
    float strobe = 0.28 + 0.72 * pulseWave * pulseWave * pulseWave * pulseWave;

    float optDepth = evalAerialOpticalDepth(
      cameraPosition.y,
      vWorldPos.y,
      length(vWorldPos - cameraPosition),
      ${DEFAULT_AERIAL_FOG_ONSET_DIST.toFixed(1)},
      uHazeDensity,
      uValleyBaseY,
      ${DEFAULT_AERIAL_FOG_SCALE_HEIGHT.toFixed(1)}
    );
    float fogTrans = clamp(exp(-optDepth), 0.0, 1.0);

    float alpha = vFade * edgeRoll * strobe * strength * 0.34 * fogTrans;
    if (alpha < 0.01) discard;
    float lum = min(uMaxEmissive, 0.56 * strength * (0.65 + 0.35 * strobe));
    gl_FragColor = vec4(vBeaconCol * lum * fogTrans, alpha);
  }
`;

export const THIN_ICE_VERT = /* glsl */ `
  attribute vec4 aCueState;
  attribute float aAO;
  uniform vec4 uIceState[2];
  uniform vec4 uIcePressure[2];
  uniform vec2 uIceWake[2];
  uniform float uTime;

  varying vec2 vLocalXZ;
  varying vec3 vTint;
  varying vec4 vIceMeta;
  varying vec3 vWorldPos;
  varying float vVerticalAO;
  varying vec2 vIceStress;
  varying vec2 vIcePlate;

  void main() {
    int slot = int(aCueState.x);
    vec4 pressure = uIcePressure[slot];
    vIceMeta = uIceState[slot];
    vLocalXZ = uv * 2.0 - 1.0;
    vTint = color;
    vVerticalAO = aAO;
    vIceStress = position.xz - pressure.xy;

    vec2 centre = aCueState.yz;
    vec2 hash = fract(centre * vec2(.1031, .2794));
    hash += dot(hash, hash.yx + 33.33);
    float seed = fract((hash.x + hash.y) * hash.y);
    vec3 displaced = position;
    // Finer fracture cells at the centre can bend more locally. All the
    // vertices supporting the boots share the exact solver displacement.
    float flex = 1.0 - smoothstep(vIceMeta.z, vIceMeta.z + ${THIN_ICE_FLEX_FALLOFF}, length(vIceStress));
    float sag = pressure.z * flex;
    displaced.y -= sag;
    if (vIceMeta.y > 2.5) {
      // A pressure wave flexes the edges. Small fragments rebound, while
      // plates under the load continue down and clear the swimmer.
      vec2 axis = centre - pressure.xy;
      float r = length(axis);
      vec2 radial = r > .001 ? axis / r : vec2(1., 0.);
      vec2 across = vec2(radial.y, -radial.x);
      float t = max(0., pressure.w - (.012 + .01 * seed) * r);
      float split = 1.0 - exp(-4.2 * t);
      float release = smoothstep(0., .23 + .21 * seed, t);
      float nearLoad = 1. - smoothstep(.48, 1.86, r);
      float crushed = 1. - smoothstep(1.3, 4.4, r);
      float wedge = smoothstep(.18, .77, r) * crushed;
      float kick = (1.38 + 2.53 * seed) * wedge;
      float lift = t * max(0., kick - 4.91 * t);
      float spin = (seed - .5) * (1.3 * split + 3.8 * lift);
      float cs = cos(spin), sn = sin(spin);
      vec2 q = mat2(cs, sn, -sn, cs) * (position.xz - centre);
      q *= 1. - split * (.065 + .17 * seed + .29 * crushed);
      float tilt = sin(10. * t + seed) * (.27 + 1.52 * wedge) * exp(-2.8 * t);
      tilt += .075 * sin(53. * seed + 3.3 * uTime) + .14 * (seed - .5);
      float pitch = clamp(tilt * split, -.94, .94);
      float upright = sqrt(1. - pitch * pitch);
      float along = dot(q, radial);
      float depth = aCueState.w * split * (.144 + seed * .069);
      // Spread displaced water into an equal-area annulus. The inner chips
      // part more than the outside slabs, with a small aft push per stroke.
      vec2 wake = uIceWake[slot];
      float opening = 1.5 + .8 * length(wake);
      float spread = sqrt(r * r + opening * opening) - r;
      vec2 drift = radial * (.16 + seed * .52 + spread) + across * (.26 - .52 * seed);
      drift -= .6 * wake * (1. - smoothstep(.48, 3.86, r));
      displaced.xz = centre + q + split * drift + radial * (along * (upright - 1.) + depth * pitch);
      float heave = .036 * sin(4.2 * uTime + seed * 26.9);
      // Buoyancy checks the initial plunge. A free chip of this thickness
      // rides about two centimetres above the mean water surface.
      float plunge = .05 + .049 * seed + nearLoad * (.23 + .34 * seed);
      float settled = heave - mix(plunge, .12, smoothstep(.38, 1.58, t));
      displaced.y += lift + release * (sag + settled) + along * pitch - depth * upright;
      vVerticalAO -= aCueState.w * .18;
    }
    vIcePlate = vec2(seed, position.y - displaced.y);
    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const THIN_ICE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;
  uniform float uIsPlanarPass;
  uniform float uWaterClipY;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uHazeColor;
  uniform vec3 uSkyHorizon;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;
  uniform float uDustFactor;
  uniform sampler2D uNearSunShadowMap;
  uniform mat4 uNearSunShadowMatrix;
  uniform float uHasNearSunShadow;
  uniform float uShadowTapCount;
  uniform vec3 uNearShadowCenter;
  uniform float uNearShadowRadius;

  varying vec2 vLocalXZ;
  varying vec3 vTint;
  varying vec4 vIceMeta;
  varying vec3 vWorldPos;
  varying vec2 vIceStress;
  varying vec2 vIcePlate;
  varying float vVerticalAO;

  ${CONTACT_AO_GLSL}
  ${AERIAL_FOG_GLSL}

  const vec4 TI_SHADOW_UNPACK = vec4(
    255.0 / 256.0,
    255.0 / 65536.0,
    255.0 / 16777216.0,
    1.0 / 16777216.0
  );

  float evalNearSunShadowMap(
    sampler2D nearShadowMap,
    mat4 nearShadowMatrix,
    float hasNearShadow,
    vec3 worldPos,
    vec3 worldNormal,
    vec3 sunDir,
    float shadowTapCount,
    vec3 nearShadowCenter,
    float nearShadowRadius
  ) {
    if (hasNearShadow < 0.5) return 1.0;

    float edgeFade = 1.0;
    if (nearShadowRadius > 0.0) {
      float rad = max(nearShadowRadius, 4.0);
      float distXZ = length(worldPos.xz - nearShadowCenter.xz);
      if (distXZ >= rad) return 1.0;
      edgeFade = 1.0 - smoothstep(rad * 0.78, rad, distXZ);
    }

    float ndl = clamp(dot(worldNormal, sunDir), 0.0, 1.0);
    float ndlFade = smoothstep(0.06, 0.24, ndl);
    if (ndlFade <= 0.001) return 1.0;

    float safeNdl = clamp(ndl, 0.06, 0.9995);
    float slopeTan = clamp(sqrt(max(0.0, 1.0 - safeNdl * safeNdl)) / safeNdl, 0.0, 5.0);

    vec3 offsetPos = worldPos + worldNormal * (0.045 + 0.035 * min(slopeTan, 3.0)) + sunDir * 0.03;
    vec4 sc = nearShadowMatrix * vec4(offsetPos, 1.0);
    vec3 proj = sc.xyz / max(sc.w, 0.0001);

    vec2 ndcXY = proj.xy * 2.0 - 1.0;
    float maxEdge = max(max(abs(ndcXY.x), abs(ndcXY.y)), abs(proj.z * 2.0 - 1.0));
    if (maxEdge >= 0.995) return 1.0;
    float boxFade = 1.0 - smoothstep(0.82, 0.995, maxEdge);

    float bias = 0.00035 + 0.00030 * slopeTan;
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
      float d = dot(texture2D(nearShadowMap, proj.xy + offset), TI_SHADOW_UNPACK);
      litSum += step(currentDepth, d);
    }
    return mix(1.0, litSum / tapF, ndlFade * edgeFade * boxFade);
  }

  vec2 hash22(vec2 p) {
    vec2 q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(q) * 43758.5453);
  }

  float voronoiEdge(vec2 x) {
    vec2 n = floor(x);
    vec2 f = fract(x);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    return sqrt(max(d2, 0.0001)) - sqrt(max(d1, 0.0001));
  }

  float crystals(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f *= f * (3. - 2. * f);
    vec4 n = fract((i.x + vec4(0., 1., 0., 1.)) * .1031 + (i.y + vec4(0., 0., 1., 1.)) * .1673);
    n = fract((n * n + 33.33) * (n + 7.15));
    return mix(mix(n.x, n.y, f.x), mix(n.z, n.w, f.x), f.y);
  }

  void main() {
    vec3 faceN = cross(dFdx(vWorldPos), dFdy(vWorldPos));
    vec2 p = vWorldPos.xz;
    float pixel = max(.001, max(length(dFdx(p)), length(dFdy(p))));
    if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;

    float rNorm = length(vLocalXZ);
    float loadVal = clamp(vIceMeta.x, 0.0, 1.0);
    float stateCode = vIceMeta.y;
    vec3 iceN = normalize(faceN + vec3(0.0, 1e-12, 0.0));
    float isSkirt = 1.0 - smoothstep(0.85, 0.96, abs(iceN.y));
    float skirtFade = smoothstep(0.46, 0.92, vVerticalAO);
    float discAlpha = mix(1.0, skirtFade, isSkirt);
    if (discAlpha < 0.02) discard;

    // Stretched bubbles, wind-swept frost and cloudy inclusions. Keep the
    // strata on their original plate as the upper crust breaks and tumbles.
    vec2 strata = vLocalXZ * vIceMeta.w;
    vec2 drift = mat2(.75, .66, -.66, .75) * strata;
    float bands = crystals(drift * vec2(.77, 2.3));
    float flecks = crystals(drift * vec2(8.4, 22.) + bands * 1.5);
    float frost = .63 * bands + .37 * crystals(drift * 3.7 + flecks * .41);
    float grain = (flecks - .5) * (1.0 - smoothstep(.018, .092, pixel));
    float sugar = smoothstep(.76, .99, flecks) * (1.0 - smoothstep(.02, .062, pixel));
    vec2 cellUv = strata * .41 + vec2(.081 * bands, .026 * grain);
    float edge = voronoiEdge(cellUv);
    float fineEdge = voronoiEdge(cellUv * 2.47 + vec2(3.7, 1.9));
    float warnMask = smoothstep(0.5, 1.2, stateCode);
    float crackMask = smoothstep(1.5, 2.2, stateCode);
    float ruptMask = smoothstep(2.5, 3.0, stateCode);

    float bootLoc = 0.0;
    for (int oi = 0; oi < 2; oi++) {
      vec4 occ = uContactOccluders[oi];
      float of = uContactFade[oi];
      if (occ.w > 1e-4 && of > 1e-4) {
        float dOcc = length(vWorldPos.xz - occ.xz);
        bootLoc = max(bootLoc, (1.0 - smoothstep(0.35, 3.4, dOcc)) * of);
      }
    }
    float distanceM = length(vIceStress);
    float centerFocus = 1. - smoothstep(.5, 2. + loadVal * 6.8, distanceM);
    float radialStress = max(centerFocus, bootLoc);
    float crackLoc = clamp(radialStress * (.33 + .82 * loadVal) + ruptMask * .48, 0., 1.);
    float baseCrackWidth = (.01 + .043 * loadVal + .025 * crackMask) * mix(.3, 1.12, crackLoc);
    float primaryCrack = (1. - smoothstep(0., baseCrackWidth + .31 * pixel, edge)) * (.15 + .85 * crackLoc);
    primaryCrack *= min(1., baseCrackWidth * 2.1 / pixel);
    float secondaryCrack = (1. - smoothstep(.0, .025 + .018 * loadVal, fineEdge)) * (.12 + .59 * crackLoc);
    secondaryCrack *= 1. - smoothstep(.024, .105, pixel);
    // The first radial fractures start at the actual load point, including on
    // an outside edge. Thin dark centres sit inside the compressed white rim.
    float theta = atan(vIceStress.y + .0001, vIceStress.x);
    float vein = abs(sin(theta * 3.5 + sin(3. * theta) * .67 + distanceM * .29 + bands * .39 + frost * .13));
    float splinter = vein * max(.25, distanceM);
    float radial = (1. - smoothstep(.008, .061 + pixel * 2.1, splinter)) * crackLoc * warnMask;
    radial *= min(1., .033 / pixel) * (.82 + .18 * sin(2. * theta + 4. * bands));
    primaryCrack = max(primaryCrack, radial);
    float crackTotal = clamp(primaryCrack + secondaryCrack, 0.0, 1.0) * (1.0 - isSkirt);

    vec3 fjordSkirtTint = vec3(0.06, 0.19, 0.27);
    float roughRim = smoothstep(.69, 1., rNorm);
    float opacityIce = clamp(.1 + .7 * frost + .23 * roughRim + grain * .14, 0., 1.);
    vec3 intactCol = mix(vTint * vec3(.26, .48, .59), vec3(.55, .76, .88), opacityIce);
    intactCol += sugar * vec3(.13, .15, .17);
    intactCol *= .98 + (vIcePlate.x - .5) * (.045 + .15 * loadVal);
    intactCol = mix(intactCol, mix(fjordSkirtTint, intactCol, skirtFade), isSkirt);

    // A dark wet film appears around the pressure point as waves begin
    // crossing the low edges. Suppress the chalky surface cracks underneath.
    float wetFilm = smoothstep(.008, .135, vIcePlate.y) * (1. - isSkirt);
    float wet = max(wetFilm, smoothstep(.64, .91, loadVal) * (1. - smoothstep(.4, 3.6, distanceM)));
    discAlpha *= 1. - .42 * wetFilm;
    float underside = smoothstep(.35, .95, -iceN.y);
    intactCol = mix(intactCol, fjordSkirtTint, .47 * underside);
    crackTotal *= (1. - .89 * underside) * (1. - .54 * wet) * (1. - .49 * ruptMask);
    float warnPulse = .5 + .5 * sin(uTime * 7.5 + loadVal * 5.0);
    vec3 crackGlow = mix(vec3(.74, .90, 1.), vec3(.95, .84, .72), warnMask * (1. - crackMask) * .42 * warnPulse);
    vec3 darkFissure = vec3(.013, .058, .094);
    vec3 iceCol = mix(intactCol, crackGlow, crackTotal * (.27 + .23 * loadVal) * min(uMaxEmissive / .65, 1.));
    float core = max(1. - smoothstep(0., .35 * baseCrackWidth, edge), radial * (1. - smoothstep(0., .036, splinter)));
    float fissureCore = core * (1. - isSkirt) * crackLoc * crackMask;
    fissureCore *= (1. - smoothstep(.012, .043, pixel)) * (1. - underside) * (1. - .56 * ruptMask);
    iceCol = mix(iceCol, darkFissure, .82 * fissureCore);
    crackTotal *= (1. - .93 * fissureCore);
    vec3 viewer = normalize(cameraPosition - vWorldPos);
    iceCol *= 1. - .34 * wet;
    iceN = normalize(iceN + (1. - isSkirt) * vec3(grain, 0., frost - .5) * .084);

    // Directional sun + hemisphere diffuse shading with near-cascade PCF shadow map and analytical boot contact AO.
    vec3 sunDirN = normalize(uSunDir + vec3(0.0, 1e-5, 0.0));
    float ndl = max(0.0, dot(iceN, sunDirN));
    float nearShadow = evalNearSunShadowMap(
      uNearSunShadowMap,
      uNearSunShadowMatrix,
      uHasNearSunShadow,
      vWorldPos,
      iceN,
      sunDirN,
      uShadowTapCount,
      uNearShadowCenter,
      uNearShadowRadius
    );
    float contactAO = aoEvalContactOccluders(vWorldPos, iceN);
    float hemi = 0.5 + 0.5 * iceN.y;
    vec3 skyFill = mix(uHazeColor * 0.42, uSkyHorizon * 0.78, hemi) * mix(0.32, 1.0, contactAO);
    vec3 sunDiff = uSunColor * (ndl * 0.95 * mix(0.28, 1.0, nearShadow) * mix(0.38, 1.0, contactAO));
    vec3 litIce = iceCol * (skyFill + sunDiff + vec3(0.06, 0.09, 0.12) * mix(0.45, 1.0, contactAO));

    vec3 halfDir = normalize(viewer + sunDirN);
    float gloss = pow(max(.001, dot(iceN, halfDir)), mix(49., 114., wet));
    float fresnel = pow(1. - clamp(dot(iceN, viewer), 0., 1.), 4.);
    litIce += nearShadow * contactAO * uSunColor * (.16 + .24 * wet) * gloss;
    litIce = mix(litIce, uSkyHorizon, (.33 - .19 * wetFilm) * fresnel);
    float shardRim = ruptMask * (roughRim * .16 + crackTotal * .21) * (1. - isSkirt);
    litIce += crackGlow * crackTotal * (0.20 + 0.22 * loadVal) * min(uMaxEmissive / 0.65, 1.0) * (1.0 - isSkirt);
    litIce += vec3(0.68, 0.86, 0.94) * shardRim * min(uMaxEmissive, 0.52) * (1.0 - isSkirt);
    litIce = mix(litIce, fjordSkirtTint, isSkirt * (1.0 - skirtFade) * 0.72);

    vec3 foggedIce = evalAerialVolumetricFog(
      min(litIce, vec3(0.95)),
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

    float opacity = discAlpha * mix(.84, .98, clamp(opacityIce + crackTotal, 0., 1.));
    gl_FragColor = vec4(foggedIce, opacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Per-part PBR material tuples: [roughness, metalness, grainFlag/roleId, surface detail]
// ---------------------------------------------------------------------------

type MatTuple = readonly [number, number, number, number];
const MAT_STONE: MatTuple = [0.92, 0.03, 1.0, 0.0];
const MAT_WOOD: MatTuple = [0.86, 0.02, 0.85, 0.0];
const MAT_CANVAS: MatTuple = [0.88, 0.0, 0.45, 0.0];
const MAT_FLORA: MatTuple = [0.78, 0.0, 0.6, 0.0];
const MAT_ICE: MatTuple = [0.22, 0.05, 0.2, 0.0];
const MAT_PAINTED_METAL: MatTuple = [0.46, 0.42, 0.15, 0.0];
const MAT_BRUSHED_METAL: MatTuple = [0.30, 0.86, 0.0, 0.0];
const MAT_BRASS_BRONZE: MatTuple = [0.32, 0.88, 0.0, 0.0];
const MAT_SOLAR_GLASS: MatTuple = [0.16, 0.28, 0.0, 0.0];
const MAT_ENAMEL: MatTuple = [0.44, 0.23, 0.6, 1];
const MAT_SLATE: MatTuple = [0.91, 0.04, 1, 2];

// ---------------------------------------------------------------------------
// Geometry Building Helpers (pure build-time allocations only)
// ---------------------------------------------------------------------------

interface Span {
  itemIndex: number;
  startVert: number;
  vertCount: number;
}

interface KineticSpec {
  item: WorldInteractable;
  role: 'windsock' | 'bell' | 'ring' | 'anemometer' | 'buoy_flash';
  localOffsetY: number;
  scale: number;
  colorHex: number;
}

function paintGeometry(
  rawGeo: THREE.BufferGeometry,
  colorHex: number,
  aoBottom = 0.72,
  aoTop = 1.0,
  cueState?: readonly [number, number, number, number]
): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
  rawGeo.dispose();
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const pos = geo.getAttribute('position');
  const count = pos.count;
  const col = new THREE.Color(colorHex);
  const colors = new Float32Array(count * 3);
  const ao = new Float32Array(count);

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const y = pos.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanY = Math.max(0.001, maxY - minY);

  for (let i = 0; i < count; i++) {
    const t = clamp((pos.getY(i) - minY) / spanY, 0, 1);
    const shade = aoBottom + (aoTop - aoBottom) * t;
    colors[i * 3] = col.r * shade;
    colors[i * 3 + 1] = col.g * shade;
    colors[i * 3 + 2] = col.b * shade;
    ao[i] = shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));

  if (cueState) {
    const cue = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      cue[i * 4] = cueState[0];
      cue[i * 4 + 1] = cueState[1];
      cue[i * 4 + 2] = cueState[2];
      cue[i * 4 + 3] = cueState[3];
    }
    geo.setAttribute('aCueState', new THREE.BufferAttribute(cue, 4));
  }
  return geo;
}

function addPart(
  target: THREE.BufferGeometry[],
  rawGeo: THREE.BufferGeometry,
  colorHex: number,
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  aoBottom = 0.68,
  aoTop = 1.0,
  cueState?: readonly [number, number, number, number]
): number {
  const mat = new THREE.Matrix4().compose(
    new THREE.Vector3(px, py, pz),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1)
  );
  rawGeo.applyMatrix4(mat);
  const painted = paintGeometry(rawGeo, colorHex, aoBottom, aoTop, cueState);
  const vertCount = painted.getAttribute('position').count;
  target.push(painted);
  return vertCount;
}

function fractureStateToCode(state: IceFractureState): number {
  switch (state) {
    case 'intact':
      return 0;
    case 'warning':
      return 1;
    case 'cracking':
      return 2;
    case 'ruptured':
      return 3;
  }
}

function deterministicPhase(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

const SOLAR_RELAY_TILT_X = 0.48;
const SOLAR_RELAY_YAW_Y = 0.3;
const SOLAR_RELAY_STRIP_LOCAL_Y = 0.062;
const SOLAR_RELAY_STROBE_LOCAL_Y = 0.22;
// Rear frame sits at local z=-0.575; -0.56 keeps the rear strobe stalk inside the panel edge
// while preserving rXZ > 0.40 after Three.js XYZ Euler rotation.
const SOLAR_RELAY_STROBE_LOCAL_Z = -0.56;
const tmpSolarEuler = new THREE.Euler(SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 'XYZ');
const tmpSolarLocal = new THREE.Vector3();

function solarRelayLocalToWorld(
  item: WorldInteractable,
  lx: number,
  ly: number,
  lz: number
): { x: number; y: number; z: number } {
  const anchorRelY = item.anchorPos.y - item.pos.y;
  const panelY = item.pos.y + anchorRelY - 0.35;
  tmpSolarLocal.set(lx, ly, lz).applyEuler(tmpSolarEuler);
  return {
    x: item.pos.x + tmpSolarLocal.x,
    y: panelY + tmpSolarLocal.y,
    z: item.pos.z + tmpSolarLocal.z,
  };
}

/** Six small flush strips on the actual planar faces of a hexagonal shaft.
 * Keep the distance scale continuous through intervening collars. */
function inlayGeometry(lo: number, r0: number, hi: number, r1: number, width: number) {
  const pos: number[] = [];
  const indices: number[] = [];
  const apothem = Math.cos(Math.PI / 6);
  for (let f = 0; f < 6; f++) {
    const a = (f + 0.5) * Math.PI / 3;
    const nx = Math.sin(a), nz = Math.cos(a);
    for (const [h, r] of [[lo, r0], [hi, r1]]) {
      const d = apothem * r + 0.007;
      for (const u of [-width * 0.5, width * 0.5]) {
        pos.push(nx * d + nz * u, h, nz * d - nx * u);
      }
    }
    const i = f * 4;
    indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(indices);
  return geo;
}

function buildPropGeometry(
  item: WorldInteractable,
  itemIndex: number,
  solidParts: THREE.BufferGeometry[],
  emissiveParts: THREE.BufferGeometry[],
  emissiveSpans: Span[],
  emissiveVertCursor: { value: number },
  kinetics: KineticSpec[]
): void {
  const x = item.pos.x;
  const y = item.pos.y;
  const z = item.pos.z;
  const phase = deterministicPhase(item.id);
  const cue: readonly [number, number, number, number] = [0, 0, 0, phase];
  const baseDrop = SKIRT_DEPTH_M;
  const anchorRelY = item.anchorPos.y - y;
  const emissiveStart = emissiveVertCursor.value;
  let addedEmissiveVerts = 0;

  const pushEmissive = (
    geo: THREE.BufferGeometry,
    colorHex: number,
    px: number,
    py: number,
    pz: number,
    rx = 0,
    ry = 0,
    rz = 0
  ) => {
    addedEmissiveVerts += addPart(
      emissiveParts,
      geo,
      colorHex,
      px,
      py,
      pz,
      rx,
      ry,
      rz,
      0.92,
      1.0,
      cue
    );
  };

  // Machine the outer profile as adjoining open bands. The buried skirt
  // carries through the slope, and no hidden end caps consume triangles.
  const band = (lo: number, r0: number, hi: number, r1: number, paint: number, mat: MatTuple) => {
    const geo = new THREE.CylinderGeometry(r1, r0, hi - lo, 6, 1, true);
    geo.deleteAttribute('normal'); // recalculate hard edges after expansion
    addPart(solidParts, geo, paint, x, y + (lo + hi) * .5, z, 0, 0, 0, .77, 1, mat);
  };
  const scale = (lo: number, r0: number, hi: number, r1: number, width: number, start: number, end: number) => {
    pushEmissive(inlayGeometry(lo, r0, hi, r1, width), item.colorHex, x, y, z);
    const geo = emissiveParts[emissiveParts.length - 1];
    const pos = geo.getAttribute('position'), state = geo.getAttribute('aCueState');
    for (let i = 0; i < pos.count; i++) {
      const h = (pos.getY(i) - y - lo) / (hi - lo);
      state.setW(i, -1 - (start + h * (end - start)));
    }
  };

  switch (item.kind) {
    case 'crampon_anchor': {
      addPart(solidParts, new THREE.CylinderGeometry(0.14, 0.22, anchorRelY + baseDrop, 6), 0x4b555f, x, y + (anchorRelY - baseDrop) * 0.5, z, 0, 0, 0, 0.68, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.68, 0.92, baseDrop + 0.35, 6), 0x474c52, x, y - baseDrop * 0.5 + 0.17, z, 0, 0, 0, 0.65, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.TorusGeometry(0.42, 0.08, 6, 12), 0xb8c2cc, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0, 0.78, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.TorusGeometry(0.48, 0.05, 5, 12), item.colorHex, x, y + anchorRelY - 0.35, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'ice_core_beacon': {
      addPart(solidParts, new THREE.CylinderGeometry(0.55, 0.95, baseDrop + 0.4, 8), 0x4c5259, x, y - baseDrop * 0.5 + 0.2, z, 0, 0, 0, 0.66, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.16, 0.24, 2.35, 8), 0xc9d3dc, x, y + 1.15, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.85, 0.07, 0.42), 0x1d3b5f, x + 0.52, y + 1.45, z, 0.35, 0, -0.25, 0.85, 1.0, MAT_SOLAR_GLASS);
      addPart(solidParts, new THREE.OctahedronGeometry(0.32, 0), 0x2b3640, x, y + anchorRelY + 0.28, z, 0, 0, 0, 0.75, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.TorusGeometry(0.36, 0.055, 5, 14), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.SphereGeometry(0.16, 8, 6), item.colorHex, x, y + anchorRelY + 0.28, z);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 0.92, colorHex: item.colorHex });
      break;
    }

    case 'alpine_windsock': {
      addPart(solidParts, new THREE.CylinderGeometry(0.42, 0.68, baseDrop + 0.3, 8), 0x4f555b, x, y - baseDrop * 0.5 + 0.15, z, 0, 0, 0, 0.65, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.08, 0.13, anchorRelY + 0.25, 8), 0xdbe2e8, x, y + (anchorRelY + 0.25) * 0.5, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.TorusGeometry(0.24, 0.045, 5, 10), 0x6c757d, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0, 0.78, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.SphereGeometry(0.13, 6, 5), item.colorHex, x, y + anchorRelY + 0.36, z);
      kinetics.push({ item, role: 'windsock', localOffsetY: anchorRelY - 0.1, scale: 0.95, colorHex: item.colorHex });
      break;
    }

    case 'recorder_buoy': {
      addPart(solidParts, new THREE.CylinderGeometry(0.18, 0.28, 1.85, 6), 0x2d3f4f, x, y - 0.92, z, 0, 0, 0, 0.66, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.85, 1.15, 0.85, 8), 0x2d3f4f, x, y - 0.1, z, 0, 0, 0, 0.68, 1.0, MAT_PAINTED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.42, 0.58, 1.45, 8), 0xd4a438, x, y + 0.72, z, 0, 0, 0, 0.72, 1.0, MAT_PAINTED_METAL);
      pushEmissive(new THREE.TorusGeometry(0.54, 0.07, 5, 12), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      kinetics.push({ item, role: 'buoy_flash', localOffsetY: anchorRelY + 0.32, scale: 0.85, colorHex: item.colorHex });

      // Surface marker float + acoustic ring at waterY so submerged buoys remain readable from the surface.
      if (item.submerged && Number.isFinite(item.waterHeight) && item.waterHeight > y + 0.6) {
        const wY = item.waterHeight;
        const tetherH = Math.max(0.5, wY - (y + 1.2));
        addPart(solidParts, new THREE.CylinderGeometry(0.045, 0.045, tetherH, 6), 0x627180, x, y + 1.2 + tetherH * 0.5, z, 0, 0, 0, 0.52, 0.85, MAT_BRUSHED_METAL);
        addPart(solidParts, new THREE.CylinderGeometry(0.56, 0.88, 0.78, 10), 0xd96b27, x, wY + 0.10, z, 0, 0, 0, 0.58, 0.96, MAT_PAINTED_METAL);
        addPart(solidParts, new THREE.CylinderGeometry(0.07, 0.10, 1.55, 6), 0xcad4de, x, wY + 1.05, z, 0, 0, 0, 0.62, 0.94, MAT_BRUSHED_METAL);
        addPart(solidParts, new THREE.CylinderGeometry(0.36, 0.36, 0.22, 6), 0x8ea0b2, x, wY + 1.62, z, 0, 0, 0, 0.68, 0.98, MAT_BRUSHED_METAL);
        pushEmissive(new THREE.TorusGeometry(1.28, 0.075, 6, 18), item.colorHex, x, wY + 0.10, z, Math.PI * 0.5, 0, 0);
        pushEmissive(new THREE.SphereGeometry(0.18, 8, 6), item.colorHex, x, wY + 1.92, z);
        kinetics.push({ item, role: 'ring', localOffsetY: wY - y + 0.22, scale: 1.42, colorHex: item.colorHex });
      }
      break;
    }

    case 'sea_stack_hold': {
      addPart(solidParts, new THREE.BoxGeometry(0.95, baseDrop + 1.2, 0.95), 0x434d57, x, y + (1.2 - baseDrop) * 0.5, z, 0, 0, 0, 0.62, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.14, 0.18, anchorRelY - 0.6, 6), 0x8694a3, x, y + (anchorRelY + 0.6) * 0.5, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.TorusGeometry(0.52, 0.09, 6, 12), 0xa8b5c2, x, y + anchorRelY, z, 0, 0.4, 0, 0.80, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.TorusGeometry(0.58, 0.05, 5, 12), item.colorHex, x, y + anchorRelY, z, 0, 0.4, 0);
      break;
    }

    case 'tidal_bell': {
      addPart(solidParts, new THREE.TorusGeometry(1.75, 0.32, 6, 12), 0x6f4e37, x, y + 0.05, z, Math.PI * 0.5, 0, 0, 0.65, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, 3.2, 6), 0x5c4033, x - 1.15, y + 1.55, z, 0, 0, -0.32, 0.66, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, 3.2, 6), 0x5c4033, x + 1.15, y + 1.55, z, 0, 0, 0.32, 0.66, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.BoxGeometry(1.7, 0.24, 0.3), 0x4b3326, x, y + 3.0, z, 0, 0, 0, 0.72, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.32, 0.72, 1.15, 10), 0xc59a3d, x, y + 2.05, z, 0, 0, 0, 0.78, 1.0, MAT_BRASS_BRONZE);
      pushEmissive(new THREE.TorusGeometry(0.76, 0.06, 5, 14), item.colorHex, x, y + 1.55, z, Math.PI * 0.5, 0, 0);
      kinetics.push({ item, role: 'bell', localOffsetY: 1.72, scale: 0.95, colorHex: item.colorHex });
      break;
    }

    case 'gravity_monolith': {
      // The two dressed slabs cradle the gravity coil. Both halves of the
      // inlaid gauge read the same scanner hold, from foot to crown.
      band(-baseDrop, 1.75, .39, 1.29, 0x787989, MAT_STONE);
      band(.39, 1.29, .53, 1.12, 0xc1b58f, MAT_PAINTED_METAL);
      band(.53, 1.12, .69, 1.08, 0x4e475b, MAT_SLATE);
      band(.69, 1.08, 2.21, .93, 0x9391b0, MAT_SLATE);
      band(2.21, .93, 2.31, 1.04, 0xc9af83, MAT_PAINTED_METAL);
      pushEmissive(new THREE.CylinderGeometry(1.04, 1.04, .18, 6, 1, true), item.colorHex, x, y + 2.4, z);
      band(2.49, 1.04, 2.59, .89, 0xc9af83, MAT_PAINTED_METAL);
      band(2.59, .89, 5.22, .56, 0x8987aa, MAT_SLATE);
      band(5.22, .56, 5.67, .34, 0xb0a7bb, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.OctahedronGeometry(.62), 0xc9bbef, x, y + 5.75, z, 0, 0, 0, .76, 1, MAT_ICE);
      scale(.69, 1.08, 2.21, .93, .092, 0, .37);
      scale(2.59, .89, 5.22, .56, .092, .37, 1);
      pushEmissive(new THREE.TorusGeometry(0.78, 0.065, 5, 16), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 1.48, colorHex: item.colorHex });
      break;
    }

    case 'tether_pylon': {
      // The moving gimbal remains concentric with the actual grapple catch.
      // Four exposed tie rods transfer its load down to the compression shoe.
      const a = anchorRelY;
      band(-baseDrop, 1.25, .37, .78, 0x888fa0, MAT_STONE);
      band(.37, .78, .46, .68, 0xc2c8d0, MAT_PAINTED_METAL);
      band(.46, .68, .57, .68, 0x3c4658, MAT_PAINTED_METAL);
      band(.57, .68, .72, .61, 0xff965b, MAT_PAINTED_METAL);
      band(.72, .61, .86, .37, 0x627082, MAT_BRUSHED_METAL);
      band(.86, .37, a - 1.03, .25, 0xe2dfd3, MAT_ENAMEL);
      scale(.86, .37, a - 1.03, .25, .036, 0, 1);
      band(a - 1.03, .25, a - .94, .49, 0x8392a9, MAT_PAINTED_METAL);
      pushEmissive(new THREE.CylinderGeometry(.49, .49, .14, 6, 1, true), item.colorHex, x, y + a - .87, z);
      band(a - .8, .49, a - .7, .49, 0xff965b, MAT_PAINTED_METAL);
      band(a - .7, .49, a - .47, .22, 0xe2dfd3, MAT_PAINTED_METAL);
      band(a - .47, .22, a + .38, .17, 0x8b9ab1, MAT_PAINTED_METAL);
      for (let i = 0; i < 4; i++) {
        const angle = (i + .5) * Math.PI / 2;
        const dy = a - 1.61, rod = new THREE.CylinderGeometry(.036, .055, Math.hypot(.15, dy), 4, 1, true);
        rod.rotateZ(Math.atan2(.15, dy)).rotateY(-angle);
        addPart(solidParts, rod, 0xe19b63, x + .425 * Math.cos(angle), y + .65 + dy * .5,
          z + .425 * Math.sin(angle), 0, 0, 0, .72, 1, MAT_PAINTED_METAL);
      }
      pushEmissive(new THREE.SphereGeometry(0.22, 8, 6), item.colorHex, x, y + anchorRelY + 0.48, z);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 1.0, colorHex: item.colorHex });
      break;
    }

    case 'solar_relay': {
      const mastH = Math.max(0.6, anchorRelY - 0.42);
      const panelY = y + anchorRelY - 0.35;
      const stripPos = solarRelayLocalToWorld(item, 0, SOLAR_RELAY_STRIP_LOCAL_Y, 0);
      const clampPos = solarRelayLocalToWorld(item, 0, 0.0, -0.545);
      const stalkPos = solarRelayLocalToWorld(item, 0, 0.08, SOLAR_RELAY_STROBE_LOCAL_Z);
      const collarPos = solarRelayLocalToWorld(item, 0, 0.14, SOLAR_RELAY_STROBE_LOCAL_Z);
      const strobePos = solarRelayLocalToWorld(item, 0, SOLAR_RELAY_STROBE_LOCAL_Y, SOLAR_RELAY_STROBE_LOCAL_Z);
      const bezelFore = solarRelayLocalToWorld(item, 0, 0.008, 0.585);
      const bezelAft = solarRelayLocalToWorld(item, 0, 0.008, -0.585);
      const bezelLeft = solarRelayLocalToWorld(item, -0.96, 0.008, 0);
      const bezelRight = solarRelayLocalToWorld(item, 0.96, 0.008, 0);
      addPart(solidParts, new THREE.CylinderGeometry(0.65, 0.95, baseDrop + 0.45, 20), 0x6f6254, x, y - baseDrop * 0.5 + 0.22, z, 0, 0, 0, 0.66, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.14, 0.22, mastH, 12), 0xbab1a4, x, y + mastH * 0.5, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.24, 0.18, 0.1, 12), 0x8f877b, x, y + mastH - 0.05, z, 0, 0, 0, 0.72, 0.96, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(1.9, 0.1, 1.15), 0x1d3b5a, x, panelY, z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.85, 1.0, MAT_SOLAR_GLASS);
      // Chamfered anodized trim bezel rails framing the recessed photovoltaic panel.
      addPart(solidParts, new THREE.BoxGeometry(1.99, 0.125, 0.06), 0x9fa6ab, bezelFore.x, bezelFore.y, bezelFore.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.74, 0.98, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(1.99, 0.125, 0.06), 0x9fa6ab, bezelAft.x, bezelAft.y, bezelAft.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.74, 0.98, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.06, 0.125, 1.17), 0x9fa6ab, bezelLeft.x, bezelLeft.y, bezelLeft.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.74, 0.98, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.06, 0.125, 1.17), 0x9fa6ab, bezelRight.x, bezelRight.y, bezelRight.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.74, 0.98, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.12, 0.12, 0.09), 0x7d766b, clampPos.x, clampPos.y, clampPos.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.70, 0.95, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.032, 0.042, 0.12, 8), 0x9b9488, stalkPos.x, stalkPos.y, stalkPos.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.74, 0.98, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.068, 0.052, 0.05, 8), 0x8f877b, collarPos.x, collarPos.y, collarPos.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0, 0.72, 0.98, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.BoxGeometry(1.72, 0.04, 0.08), item.colorHex, stripPos.x, stripPos.y, stripPos.z, SOLAR_RELAY_TILT_X, SOLAR_RELAY_YAW_Y, 0);
      pushEmissive(new THREE.SphereGeometry(0.14, 10, 8), item.colorHex, strobePos.x, strobePos.y, strobePos.z);
      break;
    }

    case 'oasis_well': {
      addPart(solidParts, new THREE.CylinderGeometry(2.15, 2.4, baseDrop + 0.75, 10), 0xa89275, x, y - baseDrop * 0.5 + 0.37, z, 0, 0, 0, 0.66, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.11, 0.13, 2.5, 6), 0x7a5c42, x - 1.5, y + 1.25, z - 1.0, 0, 0, 0, 0.68, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.11, 0.13, 2.5, 6), 0x7a5c42, x + 1.5, y + 1.25, z + 1.0, 0, 0, 0, 0.68, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.BoxGeometry(3.4, 0.12, 2.8), 0xcab496, x, y + 2.5, z, 0, 0.55, 0, 0.82, 1.0, MAT_CANVAS);
      pushEmissive(new THREE.CylinderGeometry(1.75, 1.75, 0.12, 12), item.colorHex, x, y + 0.76, z);
      break;
    }

    case 'karst_vine_anchor': {
      const span = 1.9;
      addPart(solidParts, new THREE.CylinderGeometry(0.24, 0.36, anchorRelY + baseDrop, 6), 0x4b3b2c, x - span, y + (anchorRelY - baseDrop) * 0.5, z, 0, 0, 0, 0.64, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.24, 0.36, anchorRelY + baseDrop, 6), 0x4b3b2c, x + span, y + (anchorRelY - baseDrop) * 0.5, z, 0, 0, 0, 0.64, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.BoxGeometry(span * 2.2, 0.32, 0.38), 0x5c4632, x, y + anchorRelY + 0.12, z, 0, 0, 0, 0.72, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.08, 0.08, Math.max(1.8, anchorRelY * 0.58), 6), 0x497d4d, x, y + anchorRelY * 0.72, z, 0, 0, 0, 0.72, 1.0, MAT_FLORA);
      pushEmissive(new THREE.TorusGeometry(0.45, 0.06, 5, 12), item.colorHex, x, y + anchorRelY * 0.45, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'visor_wipe_station': {
      addPart(solidParts, new THREE.CylinderGeometry(0.85, 1.15, baseDrop + 0.35, 8), 0x4c545c, x, y - baseDrop * 0.5 + 0.17, z, 0, 0, 0, 0.66, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.22, 0.32, 1.5, 8), 0x8ea4b0, x, y + 0.75, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.TorusGeometry(0.65, 0.08, 6, 12), 0x3b8ea5, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0, 0.80, 1.0, MAT_PAINTED_METAL);
      pushEmissive(new THREE.TorusGeometry(0.55, 0.055, 5, 12), item.colorHex, x, y + anchorRelY + 0.08, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'biolum_flora': {
      addPart(solidParts, new THREE.CylinderGeometry(0.75, 1.05, baseDrop + 0.3, 8), 0x2f4739, x, y - baseDrop * 0.5 + 0.15, z, 0, 0, 0, 0.64, 1.0, MAT_STONE);
      for (let p = 0; p < 4; p++) {
        const a = (p / 4) * Math.PI * 2 + phase * 3.1;
        addPart(solidParts, new THREE.ConeGeometry(0.28, 1.05, 5), 0x3c6e5b, x + Math.cos(a) * 0.38, y + 0.58, z + Math.sin(a) * 0.38, Math.sin(a) * 0.42, 0, -Math.cos(a) * 0.42, 0.68, 1.0, MAT_FLORA);
      }
      pushEmissive(new THREE.SphereGeometry(0.26, 8, 6), item.colorHex, x, y + anchorRelY, z);
      pushEmissive(new THREE.SphereGeometry(0.14, 6, 5), item.colorHex, x + 0.35, y + 0.78, z - 0.18);
      pushEmissive(new THREE.SphereGeometry(0.13, 6, 5), item.colorHex, x - 0.28, y + 0.72, z + 0.24);
      break;
    }

    case 'geothermal_vent': {
      addPart(solidParts, new THREE.CylinderGeometry(0.95, 2.05, baseDrop + 1.85, 20), 0x3d3636, x, y + (1.85 - baseDrop) * 0.5, z, 0, 0, 0, 0.64, 1.0, MAT_STONE);
      pushEmissive(new THREE.TorusGeometry(0.72, 0.14, 8, 24), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.CylinderGeometry(0.62, 0.45, 0.24, 20), 0xff7b29, x, y + anchorRelY - 0.1, z);
      break;
    }

    case 'thermal_shelter': {
      addPart(solidParts, new THREE.BoxGeometry(3.6, baseDrop + 0.45, 3.0), 0x3d3533, x, y - baseDrop * 0.5 + 0.22, z, 0, 0, 0, 0.64, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.TorusGeometry(1.65, 0.18, 6, 12, Math.PI), 0x5d4b44, x, y + 0.4, z - 1.1, 0, 0, 0, 0.72, 1.0, MAT_PAINTED_METAL);
      addPart(solidParts, new THREE.TorusGeometry(1.65, 0.18, 6, 12, Math.PI), 0x5d4b44, x, y + 0.4, z + 1.1, 0, 0, 0, 0.72, 1.0, MAT_PAINTED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.1, 0.14, anchorRelY + 0.6, 6), 0x879099, x + 1.75, y + (anchorRelY + 0.6) * 0.5, z + 0.9, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.SphereGeometry(0.24, 8, 6), item.colorHex, x + 1.75, y + anchorRelY + 0.65, z + 0.9);
      break;
    }

    case 'basalt_grapple_post': {
      addPart(solidParts, new THREE.CylinderGeometry(0.55, 0.72, anchorRelY + baseDrop, 6), 0x343238, x, y + (anchorRelY - baseDrop) * 0.5, z, 0, 0, 0, 0.60, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.32, 0.42, anchorRelY * 0.65 + baseDrop, 6), 0x45414a, x + 0.45, y + (anchorRelY * 0.65 - baseDrop) * 0.5, z + 0.18, 0, 0, 0, 0.62, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.TorusGeometry(0.52, 0.085, 6, 12), 0xa8b0b8, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0, 0.78, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.TorusGeometry(0.56, 0.055, 5, 12), item.colorHex, x, y + anchorRelY - 0.55, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'aurora_beacon_tuner': {
      addPart(solidParts, new THREE.CylinderGeometry(0.82, 1.15, baseDrop + 0.45, 8), 0x454f59, x, y - baseDrop * 0.5 + 0.22, z, 0, 0, 0, 0.65, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, anchorRelY + 0.6, 6), 0xb8c6d4, x - 0.36, y + (anchorRelY + 0.6) * 0.5, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, anchorRelY + 0.6, 6), 0xb8c6d4, x + 0.36, y + (anchorRelY + 0.6) * 0.5, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.95, 0.18, 0.22), 0x627d98, x, y + 1.45, z, 0, 0, 0, 0.74, 1.0, MAT_PAINTED_METAL);
      pushEmissive(new THREE.SphereGeometry(0.24, 8, 6), item.colorHex, x, y + anchorRelY, z);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 0.96, colorHex: item.colorHex });
      break;
    }

    case 'ice_cavern_scan': {
      addPart(solidParts, new THREE.CylinderGeometry(0.95, 1.35, baseDrop + 0.45, 7), 0x4d5b68, x, y - baseDrop * 0.5 + 0.22, z, 0, 0, 0, 0.64, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.ConeGeometry(0.55, 2.8, 5), 0x86adc9, x, y + 1.5, z, 0.12, 0.4, -0.08, 0.74, 1.0, MAT_ICE);
      addPart(solidParts, new THREE.ConeGeometry(0.36, 1.9, 5), 0x9ec4de, x + 0.52, y + 1.05, z - 0.2, -0.2, 0, 0.32, 0.76, 1.0, MAT_ICE);
      pushEmissive(new THREE.TorusGeometry(0.62, 0.055, 5, 12), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'biome_cairn': {
      addPart(solidParts, new THREE.CylinderGeometry(0.85, 1.15, baseDrop + 0.32, 7), 0x5d6266, x, y - baseDrop * 0.5 + 0.16, z, 0, 0, 0, 0.62, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.DodecahedronGeometry(0.58, 0), 0x767a7d, x, y + 0.52, z, 0, 0, 0, 0.66, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.DodecahedronGeometry(0.42, 0), 0x8b8f91, x + 0.05, y + 1.08, z - 0.04, 0, 0, 0, 0.70, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.DodecahedronGeometry(0.28, 0), 0x9fa3a4, x - 0.04, y + 1.5, z + 0.03, 0, 0, 0, 0.74, 1.0, MAT_STONE);
      pushEmissive(new THREE.TorusGeometry(0.26, 0.04, 5, 10), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'field_repair_beacon': {
      addPart(solidParts, new THREE.BoxGeometry(2.6, baseDrop + 0.4, 1.6), 0x4b5056, x, y - baseDrop * 0.5 + 0.2, z, 0, 0, 0, 0.64, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.BoxGeometry(0.24, anchorRelY + 0.4, 0.24), 0xd4a438, x - 1.05, y + (anchorRelY + 0.4) * 0.5, z, 0, 0, 0, 0.74, 1.0, MAT_PAINTED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.24, anchorRelY + 0.4, 0.24), 0xd4a438, x + 1.05, y + (anchorRelY + 0.4) * 0.5, z, 0, 0, 0, 0.74, 1.0, MAT_PAINTED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(2.45, 0.24, 0.38), 0x76828e, x, y + anchorRelY + 0.25, z, 0, 0, 0, 0.78, 1.0, MAT_BRUSHED_METAL);
      pushEmissive(new THREE.BoxGeometry(1.75, 0.12, 0.14), item.colorHex, x, y + anchorRelY + 0.08, z);
      pushEmissive(new THREE.SphereGeometry(0.18, 8, 6), item.colorHex, x, y + anchorRelY + 0.55, z);
      break;
    }

    case 'weather_relay_mount': {
      addPart(solidParts, new THREE.CylinderGeometry(0.6, 0.9, baseDrop + 0.35, 6), 0x50555c, x, y - baseDrop * 0.5 + 0.17, z, 0, 0, 0, 0.64, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.2, anchorRelY + 0.35, 6), 0xc2cbd4, x, y + (anchorRelY + 0.35) * 0.5, z, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(1.6, 0.08, 0.08), 0x9aa5b0, x, y + anchorRelY, z, 0, 0, 0, 0.78, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.TorusGeometry(0.32, 0.06, 5, 10), 0x6c757d, x, y + anchorRelY - 0.55, z, Math.PI * 0.5, 0, 0, 0.76, 1.0, MAT_PAINTED_METAL);
      pushEmissive(new THREE.SphereGeometry(0.16, 8, 6), item.colorHex, x, y + anchorRelY + 0.48, z);
      kinetics.push({ item, role: 'anemometer', localOffsetY: anchorRelY + 0.16, scale: 0.95, colorHex: item.colorHex });
      break;
    }

    case 'thin_ice_patch':
      // Rendered in dedicated Voronoi crack fracture drawable.
      break;
  }

  if (addedEmissiveVerts > 0) {
    emissiveSpans.push({
      itemIndex,
      startVert: emissiveStart,
      vertCount: addedEmissiveVerts,
    });
    emissiveVertCursor.value += addedEmissiveVerts;
  }
}

const BARE_TIER2_POI_IDS = new Set<string>([
  'aurelia_tarn_shore',
  'pelagia_reef_shelf',
  'orion_tarn_overlook',
  'orion_slate_shelf',
  'sahara_salt_flats',
  'calypso_mist_alcove',
  'borealis_ice_cove',
]);

function buildBareTier2PoiPropGeometry(
  poi: Tier2PoiEntry,
  solidParts: THREE.BufferGeometry[]
): void {
  const x = poi.pos.x;
  const y = poi.pos.y;
  const z = poi.pos.z;
  const baseDrop = SKIRT_DEPTH_M;

  switch (poi.id) {
    case 'aurelia_tarn_shore': {
      // Alpine shore camp: stone hearth ring, canvas A-frame bivouac, timber bench & survey tripod
      addPart(solidParts, new THREE.CylinderGeometry(1.15, 1.35, baseDrop + 0.25, 8), 0x5c6268, x, y - baseDrop * 0.5 + 0.12, z, 0, 0, 0, 0.62, 0.96, MAT_STONE);
      addPart(solidParts, new THREE.TorusGeometry(0.68, 0.14, 5, 8), 0x767d84, x, y + 0.24, z, Math.PI * 0.5, 0, 0, 0.68, 1.0, MAT_STONE);
      addPart(solidParts, new THREE.BoxGeometry(2.6, 0.12, 2.2), 0xc8b391, x + 2.2, y + 0.95, z - 0.8, 0.62, 0.25, 0, 0.78, 1.0, MAT_CANVAS);
      addPart(solidParts, new THREE.BoxGeometry(2.6, 0.12, 2.2), 0xb8a27f, x + 2.2, y + 0.95, z + 0.65, -0.62, 0.25, 0, 0.74, 0.98, MAT_CANVAS);
      addPart(solidParts, new THREE.CylinderGeometry(0.06, 0.08, 2.4, 6), 0x6f5238, x - 1.8, y + 1.15, z + 1.0, 0.12, 0, -0.1, 0.68, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.BoxGeometry(1.8, 0.16, 0.48), 0x7a5b3e, x - 1.0, y + 0.48, z - 1.4, 0, 0.4, 0, 0.72, 1.0, MAT_WOOD);
      break;
    }
    case 'pelagia_reef_shelf': {
      // Coral rim overlook: stone plinth, twin timber lookout posts, brass azimuth dial & bollard
      addPart(solidParts, new THREE.CylinderGeometry(2.1, 2.6, baseDrop + 0.45, 8), 0x6b7069, x, y - baseDrop * 0.5 + 0.22, z, 0, 0, 0, 0.62, 0.98, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.24, 0.34, 1.35, 8), 0xc29944, x, y + 1.1, z, 0, 0, 0, 0.78, 1.0, MAT_BRASS_BRONZE);
      addPart(solidParts, new THREE.CylinderGeometry(0.46, 0.46, 0.14, 10), 0x9b7a38, x, y + 1.8, z, 0.22, 0, 0, 0.80, 1.0, MAT_BRASS_BRONZE);
      for (const side of [-1, 1] as const) {
        addPart(solidParts, new THREE.CylinderGeometry(0.11, 0.14, 1.45, 6), 0x6f4f37, x + side * 1.4, y + 1.05, z - 0.9, 0, 0, 0, 0.68, 1.0, MAT_WOOD);
      }
      addPart(solidParts, new THREE.BoxGeometry(3.0, 0.14, 0.16), 0x7f5c41, x, y + 1.65, z - 0.9, 0, 0, 0, 0.76, 1.0, MAT_WOOD);
      break;
    }
    case 'orion_tarn_overlook': {
      // Slate overlook terrace: stepped slate curb, brushed titanium azimuth lectern & bollards
      addPart(solidParts, new THREE.CylinderGeometry(2.0, 2.5, baseDrop + 0.4, 6), 0x454a57, x, y - baseDrop * 0.5 + 0.2, z, 0, 0, 0, 0.62, 0.96, MAT_STONE);
      addPart(solidParts, new THREE.BoxGeometry(0.32, 1.25, 0.32), 0x8f99aa, x, y + 0.95, z, 0, 0.35, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
      addPart(solidParts, new THREE.BoxGeometry(0.95, 0.1, 0.62), 0xb8c3d4, x, y + 1.62, z, 0.35, 0.35, 0, 0.82, 1.0, MAT_BRUSHED_METAL);
      for (const side of [-1, 1] as const) {
        addPart(solidParts, new THREE.CylinderGeometry(0.22, 0.28, 0.95, 6), 0x575d6d, x + side * 1.45, y + 0.78, z + 0.7, 0, 0, 0, 0.68, 1.0, MAT_STONE);
      }
      break;
    }
    case 'orion_slate_shelf': {
      // Hexagonal anchor tie-down pad with 3 brushed metal bollards & survey wind mast
      addPart(solidParts, new THREE.CylinderGeometry(2.8, 3.2, baseDrop + 0.35, 6), 0x404552, x, y - baseDrop * 0.5 + 0.17, z, 0, 0.25, 0, 0.62, 0.98, MAT_STONE);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + 0.4;
        const bx = x + Math.cos(a) * 1.95;
        const bz = z + Math.sin(a) * 1.95;
        addPart(solidParts, new THREE.CylinderGeometry(0.16, 0.22, 0.82, 6), 0x9aa5b8, bx, y + 0.72, bz, 0, 0, 0, 0.76, 1.0, MAT_BRUSHED_METAL);
        addPart(solidParts, new THREE.TorusGeometry(0.24, 0.05, 5, 10), 0xc2ccd9, bx, y + 1.06, bz, Math.PI * 0.5, 0, 0, 0.82, 1.0, MAT_BRUSHED_METAL);
      }
      addPart(solidParts, new THREE.CylinderGeometry(0.06, 0.09, 2.8, 6), 0xb8c4d4, x, y + 1.7, z, 0, 0, 0, 0.78, 1.0, MAT_BRUSHED_METAL);
      break;
    }
    case 'sahara_salt_flats': {
      // Playa meridian marker: stepped sandstone obelisk, brass disc & shade post
      addPart(solidParts, new THREE.CylinderGeometry(1.6, 2.2, baseDrop + 0.4, 8), 0xb8966b, x, y - baseDrop * 0.5 + 0.2, z, 0, 0, 0, 0.66, 0.98, MAT_STONE);
      addPart(solidParts, new THREE.CylinderGeometry(0.26, 0.62, 3.2, 4), 0xcba87d, x, y + 1.95, z, 0, Math.PI * 0.25, 0, 0.72, 1.02, MAT_STONE);
      addPart(solidParts, new THREE.TorusGeometry(0.72, 0.07, 6, 14), 0xc79a44, x, y + 3.05, z, 0, 0.6, 0, 0.82, 1.0, MAT_BRASS_BRONZE);
      addPart(solidParts, new THREE.BoxGeometry(1.6, 0.09, 0.14), 0x8a6b48, x, y + 2.35, z, 0, 0.6, 0, 0.76, 1.0, MAT_WOOD);
      break;
    }
    case 'calypso_mist_alcove': {
      // Misty canyon overlook: mossy stone bench, twin timber balusters & brass compass plinth
      addPart(solidParts, new THREE.BoxGeometry(3.4, baseDrop + 0.35, 2.2), 0x5c6854, x, y - baseDrop * 0.5 + 0.17, z, 0, 0.3, 0, 0.64, 0.98, MAT_STONE);
      addPart(solidParts, new THREE.BoxGeometry(2.2, 0.24, 0.58), 0x6b5038, x, y + 0.62, z + 0.25, 0, 0.3, 0, 0.72, 1.0, MAT_WOOD);
      addPart(solidParts, new THREE.CylinderGeometry(0.18, 0.26, 1.32, 8), 0xb89146, x - 1.15, y + 0.98, z - 0.55, 0, 0, 0, 0.78, 1.0, MAT_BRASS_BRONZE);
      addPart(solidParts, new THREE.CylinderGeometry(0.1, 0.13, 1.25, 6), 0x5c4632, x + 1.25, y + 0.95, z - 0.55, 0, 0, 0, 0.70, 1.0, MAT_WOOD);
      break;
    }
    case 'borealis_ice_cove': {
      // Polar cove marker: basalt cairn plinth, twin glacial ice ribs, windbreak & brass pole
      addPart(solidParts, new THREE.CylinderGeometry(1.55, 2.1, baseDrop + 0.4, 7), 0x45505c, x, y - baseDrop * 0.5 + 0.2, z, 0, 0, 0, 0.62, 0.98, MAT_STONE);
      addPart(solidParts, new THREE.ConeGeometry(0.52, 2.6, 5), 0x8cc2dc, x - 0.72, y + 1.6, z - 0.35, 0.14, 0.4, -0.18, 0.74, 1.02, MAT_ICE);
      addPart(solidParts, new THREE.ConeGeometry(0.4, 1.9, 5), 0xa4d3ea, x + 0.65, y + 1.25, z + 0.3, -0.18, 0, 0.22, 0.76, 1.02, MAT_ICE);
      addPart(solidParts, new THREE.BoxGeometry(1.85, 1.1, 0.14), 0x4f687a, x + 0.1, y + 0.92, z - 0.95, 0, -0.25, 0, 0.72, 1.0, MAT_PAINTED_METAL);
      addPart(solidParts, new THREE.CylinderGeometry(0.06, 0.08, 2.45, 6), 0xc49f52, x, y + 1.55, z + 0.55, 0, 0, 0, 0.80, 1.0, MAT_BRASS_BRONZE);
      break;
    }
  }
}

/** Irregular plates share a continuous top until the fracture. Each piece
 * carries its centre of mass for the rigid motion in THIN_ICE_VERT. Put the
 * two sets of broken edges before and after the shared surface indices so
 * the draw range can include either, both or neither without a new upload. */
function buildThinIceGeometry(items: readonly WorldInteractable[]) {
  const position: number[] = [], tint: number[] = [], uv: number[] = [];
  const cues: number[] = [], ao: number[] = [], face: number[] = [];
  const sides: number[][] = [[], []];
  const n = THIN_ICE_SEGMENTS;
  for (let patch = 0; patch < items.length; patch++) {
    const p = items[patch], top = p.pos.y + THIN_ICE_FREEBOARD;
    const lips = sides[patch];
    const color = new THREE.Color(p.colorHex);
    const seed = deterministicPhase(p.id);
    // Smaller splinters in the middle of the sheet, broader slabs at the rim.
    const bands = [0, .084, .2, .36, .53, .69, .87, 1];
    const counts = [11, 15, 17, 20, 23, 25, 27];
    const roughness = [0, .025, .045, .062, .065, .05, .042, 0];
    const rings = bands.map((distance, band) => Array.from({ length: n }, (_, i) => {
      const angle = -(i + .5) * Math.PI * 2 / n;
      const jagged = Math.sin(i * 38.77 + band * 67.4 + seed * 6.28) * 130.57;
      const jitter = (jagged - Math.floor(jagged) - .5) * roughness[band];
      const r = distance + jitter;
      const c = Math.cos(angle), s = Math.sin(angle);
      const radius = r * thinIceRadius(p, angle);
      return { x: radius * c, z: radius * s, c, s, r };
    }));
    let cx = 0, cz = 0;
    function add(q: typeof rings[number][number], wall = false, bottom = false) {
      const a = wall && bottom ? .45 : .92;
      const flare = wall && bottom ? THIN_ICE_SKIRT_FLARE : 1;
      const r = wall ? .82 : q.r;
      const i = ao.length;
      position.push(p.pos.x + q.x * flare, top - (wall && bottom ? THIN_ICE_SKIRT_DEPTH : 0), p.pos.z + q.z * flare);
      uv.push(.5 + .5 * q.c * r, .5 + .5 * q.s * r);
      tint.push(color.r * a, color.g * a, color.b * a);
      ao.push(a);
      cues.push(patch, cx, cz, !wall && bottom ? 1 : 0);
      return i;
    }
    for (let band = counts.length - 1; band >= 0; band--) {
      const count = counts[band], twist = band % 2 ? 1 : -1;
      const edge = (i: number) => Math.floor(i * n / count) + band * 7 + n;
      for (let cell = 0; cell < count; cell++) {
        const start = edge(cell), end = edge(cell + 1);
        const a = rings[band][start % n], b = rings[band + 1][(end + twist) % n];
        const c = rings[band][end % n], d = rings[band + 1][(start + twist) % n];
        cx = p.pos.x + (a.x + b.x + c.x + d.x) * .25;
        cz = p.pos.z + (a.z + b.z + c.z + d.z) * .25;
        let inner = 0, outer = 0, lowerIn = 0, lowerOut = 0, rim = 0, heel = 0;
        for (let k = start; k <= end; k++) {
          const inside = rings[band][k % n], outside = rings[band + 1][(k + twist) % n];
          const i = add(inside), j = add(outside);
          const bi = band || k === start || k === end ? add(inside, false, true) : 0;
          const bj = add(outside, false, true);
          if (k !== start) {
            // Always take the radial diagonal. A long diagonal can cross a
            // jagged boundary as its pitch increases, inverting a triangle.
            if (twist > 0) {
              face.push(outer, j, i, inner, outer, i);
            } else {
              face.push(inner, outer, j);
              if (band) face.push(inner, j, i);
            }
            if (band) lips.push(inner, i, bi, inner, bi, lowerIn);
            if (band !== counts.length - 1) lips.push(outer, lowerOut, bj, outer, bj, j);
          }
          if (k === start || k === end) lips.push(i, j, bj, i, bj, bi);
          lowerIn = bi;
          lowerOut = bj;
          if (band === counts.length - 1) {
            const topEdge = add(outside, true), toe = add(outside, true, true);
            if (k !== start) face.push(rim, heel, toe, rim, toe, topEdge);
            rim = topEdge;
            heel = toe;
          }
          inner = i;
          outer = j;
        }
      }
    }
  }
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  result.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
  result.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  result.setAttribute('aCueState', new THREE.Float32BufferAttribute(cues, 4));
  result.setAttribute('aAO', new THREE.Float32BufferAttribute(ao, 1));
  result.setIndex(sides[0].concat(face, sides[1]));
  result.setDrawRange(sides[0].length, face.length);
  result.computeBoundingSphere();
  result.boundingSphere!.radius += 4;
  return result;
}

// ---------------------------------------------------------------------------
// Kinetic Multi-Role Geometry, Hardware Strobe Spindle & PBR+Fog+Clip Patch
// ---------------------------------------------------------------------------

type KineticRole = KineticSpec['role'];

const KINETIC_ROLE_CODE: Readonly<Record<KineticRole, number>> = {
  windsock: 0,
  bell: 1,
  ring: 2,
  anemometer: 3,
  buoy_flash: 4,
};

const MAJOR_STROBE_KINDS = new Set<WorldInteractable['kind']>([
  'ice_core_beacon',
  'aurora_beacon_tuner',
  'field_repair_beacon',
  'weather_relay_mount',
  'solar_relay',
  'gravity_monolith',
  'tether_pylon',
]);

function resolveBeaconAnchor(item: WorldInteractable): { x: number; y: number; z: number } {
  const relY = item.anchorPos.y - item.pos.y;
  switch (item.kind) {
    case 'gravity_monolith':
      return { x: item.pos.x, y: item.pos.y + 5.75, z: item.pos.z };
    case 'thermal_shelter':
      return { x: item.pos.x + 1.75, y: item.pos.y + relY + 0.65, z: item.pos.z + 0.9 };
    case 'field_repair_beacon':
      return { x: item.pos.x, y: item.pos.y + relY + 0.55, z: item.pos.z };
    case 'weather_relay_mount':
      return { x: item.pos.x, y: item.pos.y + relY + 0.48, z: item.pos.z };
    case 'tether_pylon':
      return { x: item.pos.x, y: item.pos.y + relY + 0.48, z: item.pos.z };
    case 'alpine_windsock':
      return { x: item.pos.x, y: item.pos.y + relY + 0.36, z: item.pos.z };
    case 'solar_relay':
      return solarRelayLocalToWorld(item, 0, SOLAR_RELAY_STROBE_LOCAL_Y, SOLAR_RELAY_STROBE_LOCAL_Z);
    case 'ice_core_beacon':
      return { x: item.pos.x, y: item.pos.y + relY + 0.28, z: item.pos.z };
    default:
      return { x: item.pos.x, y: item.pos.y + relY + 0.14, z: item.pos.z };
  }
}

/**
 * Low-profile optical hardware strobe halo (1.16m total spindle height) replacing
 * oversized 8.5m arcade beacon cylinders. Continuous UV.y in [0, 1] and outward normals.
 */
function buildBeaconStrobeGeometry(): THREE.BufferGeometry {
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.02, -0.52),
    new THREE.Vector2(0.16, -0.14),
    new THREE.Vector2(0.22, 0.0),
    new THREE.Vector2(0.14, 0.22),
    new THREE.Vector2(0.02, 0.64),
  ];
  const geo = new THREE.LatheGeometry(profile, 12);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Merge 5 distinct sculpted kinetic hardware silhouettes into ONE BufferGeometry,
 * encoding `[roughness, metalness, roleCode, 0]` in `aCueState` (preserved by
 * `mergeStaticGeometries`). Instances mask strictly to their own `aKineticRole`.
 */
function buildKineticRolesGeometry(kinetics: readonly KineticSpec[]): THREE.BufferGeometry {
  // Role membership is fixed for this world. Pack used shapes first so an
  // all-gimbal scene never submits clappers, windsocks or buoy lanterns.
  const used = new Set(kinetics.map(k => k.role));
  const parts: THREE.BufferGeometry[] = [];
  const unused: THREE.BufferGeometry[] = [];
  let drawn = 0;
  const pushKineticPart = (
    geo: THREE.BufferGeometry,
    colorHex: number,
    px: number,
    py: number,
    pz: number,
    rx: number,
    ry: number,
    rz: number,
    roughness: number,
    metalness: number,
    role: KineticRole
  ) => {
    const needed = used.has(role);
    const count = addPart(needed ? parts : unused, geo, colorHex, px, py, pz, rx, ry, rz, 0.78, 1.0, [
      roughness,
      metalness,
      KINETIC_ROLE_CODE[role],
      0,
    ]);
    if (needed) drawn += count;
  };

  // Role 0: Windsock — steel mouth collar, swivel wire struts, 4 open tapered orange/cream frustums along +Z
  pushKineticPart(new THREE.TorusGeometry(0.26, 0.024, 6, 14), 0x8f99a3, 0, 0, 0.18, 0, 0, 0, 0.30, 0.86, 'windsock');
  pushKineticPart(new THREE.CylinderGeometry(0.012, 0.012, 0.32, 5), 0x7e8894, 0.12, 0.0, 0.08, 1.57, 0, -0.58, 0.30, 0.86, 'windsock');
  pushKineticPart(new THREE.CylinderGeometry(0.012, 0.012, 0.32, 5), 0x7e8894, -0.12, 0.0, 0.08, 1.57, 0, 0.58, 0.30, 0.86, 'windsock');
  const sockRadii = [0.255, 0.215, 0.175, 0.14, 0.105];
  const sockColors = [0xd95328, 0xdedad0, 0xd95328, 0xdedad0];
  let zCur = 0.18;
  for (let s = 0; s < 4; s++) {
    const segLen = 0.36;
    const frustum = new THREE.CylinderGeometry(sockRadii[s + 1], sockRadii[s], segLen, 12, 1, true);
    pushKineticPart(frustum, sockColors[s], 0, 0, zCur + segLen * 0.5, Math.PI * 0.5, 0, 0, 0.88, 0.0, 'windsock');
    zCur += segLen;
  }

  // Role 1: Bell clapper — cast iron hanger rod + bronze striker sphere + strike bead
  pushKineticPart(new THREE.CylinderGeometry(0.032, 0.028, 0.48, 8), 0x3b4046, 0, -0.02, 0, 0, 0, 0, 0.42, 0.78, 'bell');
  pushKineticPart(new THREE.SphereGeometry(0.165, 10, 8), 0xc89a3c, 0, -0.26, 0, 0, 0, 0, 0.30, 0.88, 'bell');
  pushKineticPart(new THREE.SphereGeometry(0.055, 8, 6), 0xb08632, 0, -0.42, 0, 0, 0, 0, 0.32, 0.88, 'bell');

  // Role 2: Gyroscopic calibration ring — machined outer torus + tilted inner gimbal + 4 index lugs
  pushKineticPart(new THREE.TorusGeometry(0.56, 0.044, 8, 22), 0xd4dce4, 0, 0, 0, Math.PI * 0.5, 0, 0, 0.28, 0.88, 'ring');
  pushKineticPart(new THREE.TorusGeometry(0.40, 0.024, 6, 18), 0xbec8d2, 0, 0, 0, 0.62, 0.48, 0, 0.30, 0.86, 'ring');
  for (let l = 0; l < 4; l++) {
    const a = (l / 4) * Math.PI * 2;
    pushKineticPart(
      new THREE.BoxGeometry(0.08, 0.07, 0.14),
      0xc59a3d,
      Math.cos(a) * 0.56,
      0,
      Math.sin(a) * 0.56,
      0,
      -a + Math.PI * 0.5,
      0,
      0.34,
      0.86,
      'ring'
    );
  }

  // Role 3: Anemometer — central hub spindle + 3 horizontal radial arms + 3 tangential open wind cups
  pushKineticPart(new THREE.CylinderGeometry(0.06, 0.085, 0.22, 10), 0x8f9aa5, 0, 0, 0, 0, 0, 0, 0.30, 0.86, 'anemometer');
  pushKineticPart(new THREE.SphereGeometry(0.065, 8, 6), 0xc4cdd6, 0, 0.11, 0, 0, 0, 0, 0.28, 0.88, 'anemometer');
  for (let c = 0; c < 3; c++) {
    const a = (c / 3) * Math.PI * 2;
    const armLen = 0.44;
    pushKineticPart(
      new THREE.CylinderGeometry(0.016, 0.016, armLen, 6),
      0xb5c0ca,
      Math.cos(a) * (armLen * 0.5),
      0.04,
      Math.sin(a) * (armLen * 0.5),
      0,
      -a,
      Math.PI * 0.5,
      0.28,
      0.88,
      'anemometer'
    );
    const cupX = Math.cos(a) * armLen;
    const cupZ = Math.sin(a) * armLen;
    pushKineticPart(
      new THREE.SphereGeometry(0.11, 8, 6, 0, Math.PI),
      c === 0 ? 0xd95328 : 0x3b444e,
      cupX,
      0.04,
      cupZ,
      0,
      -a + Math.PI * 0.5,
      0,
      0.52,
      0.24,
      'anemometer'
    );
  }

  // Role 4: Buoy Fresnel lantern — cast base flange + 4 brass guard bars + ribbed glass cylinder + dome
  pushKineticPart(new THREE.CylinderGeometry(0.24, 0.28, 0.12, 10), 0x3f4750, 0, -0.14, 0, 0, 0, 0, 0.46, 0.48, 'buoy_flash');
  pushKineticPart(new THREE.CylinderGeometry(0.175, 0.19, 0.28, 10), 0xfff2dc, 0, 0.06, 0, 0, 0, 0, 0.18, 0.08, 'buoy_flash');
  pushKineticPart(new THREE.SphereGeometry(0.175, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.5), 0xfff6e8, 0, 0.20, 0, 0, 0, 0, 0.18, 0.08, 'buoy_flash');
  for (let b = 0; b < 4; b++) {
    const a = (b / 4) * Math.PI * 2 + Math.PI * 0.25;
    pushKineticPart(
      new THREE.CylinderGeometry(0.015, 0.015, 0.38, 6),
      0xc59a3d,
      Math.cos(a) * 0.215,
      0.08,
      Math.sin(a) * 0.215,
      0,
      0,
      0,
      0.32,
      0.88,
      'buoy_flash'
    );
  }

  parts.push(...unused);
  const merged = mergeStaticGeometries(parts);
  merged.setDrawRange(0, drawn);
  for (const p of parts) p.dispose();
  return merged;
}

interface SharedAtmosphereUniforms {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uHazeColor: { value: THREE.Color };
  uSkyHorizon: { value: THREE.Color };
  uHazeDensity: { value: number };
  uValleyBaseY: { value: number };
  uDustFactor: { value: number };
}

function applyPbrFogClipPatch(
  mat: THREE.MeshStandardMaterial,
  planarUniforms: PlanarClipUniforms,
  atmoUniforms: SharedAtmosphereUniforms,
  contactAOUniforms: ContactAOUniforms,
  opts: {
    isKinetic: boolean;
    timeUniform?: { value: number };
    nearShadowUniforms?: WorldInteractionsNearShadowUniforms;
  }
): void {
  mat.customProgramCacheKey = () =>
    opts.isKinetic ? WORLD_INTERACTIONS_KINETIC_CACHE_KEY : WORLD_INTERACTIONS_SOLID_CACHE_KEY;

  mat.onBeforeCompile = (shader) => {
    const useNearShadow =
      !opts.isKinetic &&
      Boolean(opts.nearShadowUniforms) &&
      shader.fragmentShader.includes('#include <lights_fragment_begin>');

    shader.uniforms.uIsPlanarPass = planarUniforms.uIsPlanarPass;
    shader.uniforms.uWaterClipY = planarUniforms.uWaterClipY;
    shader.uniforms.uSunDir = atmoUniforms.uSunDir;
    shader.uniforms.uSunColor = atmoUniforms.uSunColor;
    shader.uniforms.uHazeColor = atmoUniforms.uHazeColor;
    shader.uniforms.uSkyHorizon = atmoUniforms.uSkyHorizon;
    shader.uniforms.uHazeDensity = atmoUniforms.uHazeDensity;
    shader.uniforms.uValleyBaseY = atmoUniforms.uValleyBaseY;
    shader.uniforms.uDustFactor = atmoUniforms.uDustFactor;
    if (opts.isKinetic && opts.timeUniform) {
      shader.uniforms.uTime = opts.timeUniform;
    } else if (!opts.isKinetic) {
      shader.uniforms.uContactOccluders = contactAOUniforms.uContactOccluders;
      shader.uniforms.uContactFade = contactAOUniforms.uContactFade;
      shader.uniforms.uBootAxis = contactAOUniforms.uBootAxis;
      if (useNearShadow && opts.nearShadowUniforms) {
        shader.uniforms.uNearSunShadowMap = opts.nearShadowUniforms.uNearSunShadowMap;
        shader.uniforms.uNearSunShadowMatrix = opts.nearShadowUniforms.uNearSunShadowMatrix;
        shader.uniforms.uHasNearSunShadow = opts.nearShadowUniforms.uHasNearSunShadow;
        shader.uniforms.uShadowTapCount = opts.nearShadowUniforms.uShadowTapCount;
        shader.uniforms.uNearShadowCenter = opts.nearShadowUniforms.uNearShadowCenter;
        shader.uniforms.uNearShadowRadius = opts.nearShadowUniforms.uNearShadowRadius;
      }
    }

    const vertPars = opts.isKinetic
      ? /* glsl */ `
attribute vec4 aCueState;
attribute float aKineticRole;
uniform float uTime;
varying vec4 vWiMat;
varying vec3 vWiWorldPos;

vec3 wiEvalKineticVertex(vec3 pos, float roleCode, float targetRole) {
  float wiRoleKeep = 1.0 - step(0.25, abs(roleCode - targetRole));
  if (roleCode < 0.5 && wiRoleKeep > 0.5) {
    float sockT = clamp(pos.z / 1.65, 0.0, 1.0);
    pos.x += sin(pos.z * 5.2 - uTime * 7.5) * 0.055 * sockT;
    pos.y += cos(pos.z * 4.1 - uTime * 6.2) * 0.032 * sockT - 0.08 * sockT * sockT;
  }
  return pos * wiRoleKeep;
}
`
      : /* glsl */ `
attribute vec4 aCueState;
varying vec4 vWiMat;
varying vec3 vWiWorldPos;
varying vec3 vWiWorldNormal;
varying vec2 vWiUv;
`;

    const beginVertPatch = opts.isKinetic
      ? /* glsl */ `#include <begin_vertex>
transformed = wiEvalKineticVertex(transformed, aCueState.z, aKineticRole);
`
      : `#include <begin_vertex>`;

    const worldPosVert = opts.isKinetic
      ? /* glsl */ `
vWiMat = aCueState;
mat4 wiWorldMat = modelMatrix;
#ifdef USE_INSTANCING
  wiWorldMat = modelMatrix * instanceMatrix;
#endif
vWiWorldPos = (wiWorldMat * vec4(transformed, 1.0)).xyz;
`
      : /* glsl */ `
vWiMat = aCueState;
vWiUv = uv;
mat4 wiWorldMat = modelMatrix;
#ifdef USE_INSTANCING
  wiWorldMat = modelMatrix * instanceMatrix;
#endif
vWiWorldPos = (wiWorldMat * vec4(transformed, 1.0)).xyz;
vWiWorldNormal = normalize(mat3(wiWorldMat) * normal + vec3(0.0, 1e-6, 0.0));
`;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertPars}`)
      .replace('#include <begin_vertex>', beginVertPatch)
      .replace('#include <project_vertex>', `${worldPosVert}\n#include <project_vertex>`);

    const nearShadowPars = useNearShadow
      ? /* glsl */ `
uniform sampler2D uNearSunShadowMap;
uniform mat4 uNearSunShadowMatrix;
uniform float uHasNearSunShadow;
uniform float uShadowTapCount;
uniform vec3 uNearShadowCenter;
uniform float uNearShadowRadius;

const vec4 WI_SHADOW_UNPACK = vec4(
  255.0 / 256.0,
  255.0 / 65536.0,
  255.0 / 16777216.0,
  1.0 / 16777216.0
);

float wiEvalNearSunShadow(vec3 worldPos, vec3 worldNormal, vec3 sunDir) {
  if (uHasNearSunShadow < 0.5) return 1.0;
  float edgeFade = 1.0;
  if (uNearShadowRadius > 0.0) {
    float rad = max(uNearShadowRadius, 4.0);
    float distXZ = length(worldPos.xz - uNearShadowCenter.xz);
    if (distXZ >= rad) return 1.0;
    edgeFade = 1.0 - smoothstep(rad * 0.78, rad, distXZ);
  }
  vec3 wn = normalize(worldNormal + vec3(0.0, 1e-6, 0.0));
  vec3 sd = normalize(sunDir + vec3(0.0, 1e-6, 0.0));
  float ndl = clamp(dot(wn, sd), 0.0, 1.0);
  float ndlFade = smoothstep(0.06, 0.24, ndl);
  if (ndlFade <= 0.001) return 1.0;
  float safeNdl = clamp(ndl, 0.06, 0.9995);
  float slopeTan = clamp(sqrt(max(0.0, 1.0 - safeNdl * safeNdl)) / safeNdl, 0.0, 5.0);
  vec3 offsetPos = worldPos + wn * (0.045 + 0.035 * min(slopeTan, 3.0)) + sd * 0.03;
  vec4 sc = uNearSunShadowMatrix * vec4(offsetPos, 1.0);
  vec3 proj = sc.xyz / max(sc.w, 0.0001);
  vec2 ndcXY = proj.xy * 2.0 - 1.0;
  float maxEdge = max(max(abs(ndcXY.x), abs(ndcXY.y)), abs(proj.z * 2.0 - 1.0));
  if (maxEdge >= 0.995) return 1.0;
  float boxFade = 1.0 - smoothstep(0.82, 0.995, maxEdge);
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
    float d = dot(texture2D(uNearSunShadowMap, proj.xy + offset), WI_SHADOW_UNPACK);
    litSum += step(currentDepth, d);
  }
  return mix(1.0, litSum / tapF, ndlFade * edgeFade * boxFade);
}
`
      : '';

    const fragPars = /* glsl */ `
uniform float uIsPlanarPass;
uniform float uWaterClipY;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHazeColor;
uniform vec3 uSkyHorizon;
uniform float uHazeDensity;
uniform float uValleyBaseY;
uniform float uDustFactor;
varying vec4 vWiMat;
varying vec3 vWiWorldPos;
${opts.isKinetic ? '' : `varying vec3 vWiWorldNormal;\nvarying vec2 vWiUv;\n${CONTACT_AO_GLSL}\n${nearShadowPars}`}

float wiHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 41.3);
  return fract(p.x * p.y);
}

float wiNoise2(vec2 p) {
  vec2 c = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(wiHash21(c), wiHash21(c + vec2(1.0, 0.0)), u.x),
    mix(wiHash21(c + vec2(0.0, 1.0)), wiHash21(c + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

${AERIAL_FOG_GLSL}

bool wiShouldClipPlanar(float worldY) {
  return uIsPlanarPass > 0.5 && worldY < uWaterClipY;
}

vec3 wiApplyAerialFog(vec3 col, vec3 worldPos) {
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

    const colorFragPatch = opts.isKinetic
      ? `#include <color_fragment>`
      : /* glsl */ `#include <color_fragment>
vec3 wiN = normalize(vWiWorldNormal + vec3(0.0, 1e-6, 0.0));
if (vWiMat.z > 0.05) {
  float wiGrain = wiNoise2(vWiWorldPos.xz * 4.5 + vec2(vWiWorldPos.y * 2.7, vWiWorldPos.y * 1.9));
  diffuseColor.rgb *= mix(0.90, 1.10, wiGrain * vWiMat.z + 0.5 * (1.0 - vWiMat.z));
}
// Desert sandstone/boulder strata, analytic micro-normal slope shading & upward dust accumulation.
float wiStoneW = step(0.89, vWiMat.x) * step(0.92, vWiMat.z);
if (wiStoneW > 0.5) {
  vec2 stP = vWiWorldPos.xz * 2.4 + vec2(vWiWorldPos.y * 3.1, -vWiWorldPos.y * 2.3);
  float stC = wiNoise2(stP);
  float stX = wiNoise2(stP + vec2(0.08, 0.0)) - wiNoise2(stP - vec2(0.08, 0.0));
  float stZ = wiNoise2(stP + vec2(0.0, 0.08)) - wiNoise2(stP - vec2(0.0, 0.08));
  float strata = 0.5 + 0.5 * sin(vWiWorldPos.y * 7.5 + stC * 3.8);
  vec3 microSlope = normalize(wiN + vec3(-stX * 1.65, 0.0, -stZ * 1.65));
  float microSun = clamp(dot(microSlope, normalize(uSunDir + vec3(0.0, 1e-6, 0.0))) * 0.5 + 0.5, 0.0, 1.0);
  float dustTop = smoothstep(0.32, 0.86, wiN.y) * clamp(uDustFactor * 1.35, 0.0, 0.65);
  diffuseColor.rgb *= mix(0.80, 1.18, strata * 0.42 + stC * 0.30 + microSun * 0.28);
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb * 1.12, uSkyHorizon * 0.72, 0.42), dustTop * 0.52);
}
// Each flank has its own rebates and edge wear. Filter the small fasteners
// and saw cuts out before they fall below one pixel during a fast approach.
if (vWiMat.w > 0.5 && abs(wiN.y) < 0.72) {
  vec2 wiFace = vec2(vWiUv.x * 6.0, vWiUv.y);
  vec2 wiPixel = fwidth(wiFace);
  float wiFine = 1.0 - smoothstep(0.035, 0.14, wiPixel.x + wiPixel.y);
  float wiSide = abs(fract(wiFace.x) - 0.5);
  float wiEnd = 0.5 - abs(wiFace.y - 0.5);
  float wiEdge = smoothstep(0.446, 0.497, wiSide) * wiFine;
  float wiJoint = (1.0 - smoothstep(0.006, 0.025, wiEnd)) * wiFine;
  if (vWiMat.w < 1.5) {
    float wiSlot = 1.0 - smoothstep(0.08, 0.115 + wiPixel.x, wiSide);
    float wiBoltDist = length(vec2(wiSide - 0.29, (wiEnd - 0.046) * 6.0));
    float wiBolt = (1.0 - smoothstep(0.021, 0.045, wiBoltDist)) * wiFine;
    float wiCuff = 1.0 - smoothstep(0.058, 0.07 + wiPixel.y, wiEnd);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.066, 0.084, 0.12), max(0.74 * wiCuff, 0.84 * wiSlot));
    diffuseColor.rgb += vec3(0.39, 0.44, 0.48) * wiBolt;
  } else {
    float wiFlute = 1.0 - smoothstep(0.11, 0.136 + wiPixel.x, wiSide);
    float wiLip = 1.0 - smoothstep(0.0, 0.022, abs(wiSide - 0.17));
    float wiLode = wiNoise2(vec2(wiFace.x * 1.5, vWiWorldPos.y * 9.0 + wiSide * 2.1));
    diffuseColor.rgb *= (1.0 - 0.84 * wiFlute) * (0.74 + 0.44 * wiLode);
    diffuseColor.rgb += vec3(0.31, 0.22, 0.12) * wiLip * wiFine;
  }
  diffuseColor.rgb *= 1.0 + 0.33 * wiEdge - 0.71 * wiJoint;
}
// Recessed photovoltaic cell grid & fine silver busbars on solar relay panels.
float wiSolarW = step(vWiMat.x, 0.18) * step(0.22, vWiMat.y) * step(vWiMat.y, 0.35);
if (wiSolarW > 0.5 && wiN.y > 0.45) {
  vec2 cellF = fract(vWiUv * vec2(6.0, 4.0));
  float borderDist = min(min(cellF.x, 1.0 - cellF.x), min(cellF.y, 1.0 - cellF.y));
  float cellGap = 1.0 - smoothstep(0.03, 0.075, borderDist);
  float busBar = 1.0 - smoothstep(0.008, 0.022, abs(cellF.y - 0.5));
  vec2 subF = fract(vWiUv * vec2(24.0, 4.0));
  float finger = (1.0 - smoothstep(0.02, 0.06, min(subF.x, 1.0 - subF.x))) * 0.24;
  float frameEdge = 1.0 - smoothstep(0.02, 0.055, min(min(vWiUv.x, 1.0 - vWiUv.x), min(vWiUv.y, 1.0 - vWiUv.y)));
  vec3 cellTint = diffuseColor.rgb * (0.86 + 0.18 * wiNoise2(floor(vWiUv * vec2(6.0, 4.0)) * 3.7));
  cellTint = mix(cellTint, vec3(0.58, 0.65, 0.72), clamp(busBar * 0.62 + finger, 0.0, 0.72));
  cellTint = mix(cellTint, vec3(0.07, 0.10, 0.14), clamp(cellGap * 0.90 + frameEdge * 0.95, 0.0, 0.95));
  diffuseColor.rgb = cellTint;
}
diffuseColor.rgb *= mix(0.42, 1.0, aoEvalContactOccluders(vWiWorldPos, wiN));
`;

    const roughFragPatch = opts.isKinetic
      ? /* glsl */ `#include <roughnessmap_fragment>
roughnessFactor = clamp(vWiMat.x, 0.08, 1.0);
`
      : /* glsl */ `#include <roughnessmap_fragment>
float wiRoughVar = (wiNoise2(vWiWorldPos.xz * 3.8 + vWiWorldPos.y * 2.4) - 0.5) * 0.10 * clamp(vWiMat.z, 0.0, 1.0);
float wiBaseRough = vWiMat.x + wiRoughVar;
float wiSolarRoughW = step(vWiMat.x, 0.18) * step(0.22, vWiMat.y) * step(vWiMat.y, 0.35);
if (wiSolarRoughW > 0.5 && vWiWorldNormal.y > 0.45) {
  vec2 cellRF = fract(vWiUv * vec2(6.0, 4.0));
  float rGap = 1.0 - smoothstep(0.03, 0.075, min(min(cellRF.x, 1.0 - cellRF.x), min(cellRF.y, 1.0 - cellRF.y)));
  wiBaseRough = mix(0.14, 0.38, rGap);
}
roughnessFactor = clamp(wiBaseRough, 0.08, 1.0);
`;

    const metalFragPatch = /* glsl */ `#include <metalnessmap_fragment>
metalnessFactor = clamp(vWiMat.y, 0.0, 1.0);
`;

    const fogFragPatch = /* glsl */ `
${opts.isKinetic ? '' : `
// Broad sky return gives dark turned steel a horizon and lets stone retain
// its albedo when an entire valley is shaded. Contact shading is in albedo.
vec3 wiSkyRay = reflect(-normalize(cameraPosition - vWiWorldPos + vec3(0.0, 1e-6, 0.0)), wiN);
float wiHemi = mix(0.48 + 0.31 * wiN.y, 0.2 + 0.8 * smoothstep(-0.35, 0.22, wiSkyRay.y), metalnessFactor);
vec3 wiBounce = vec3(0.055, 0.061, 0.07) + uSkyHorizon * 0.09;
outgoingLight += diffuseColor.rgb * wiBounce * wiHemi;
`}
outgoingLight = wiApplyAerialFog(outgoingLight, vWiWorldPos);
#include <opaque_fragment>`;

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${fragPars}`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\nif (wiShouldClipPlanar(vWiWorldPos.y)) discard;`
      )
      .replace('#include <color_fragment>', colorFragPatch)
      .replace('#include <roughnessmap_fragment>', roughFragPatch)
      .replace('#include <metalnessmap_fragment>', metalFragPatch)
      .replace('#include <opaque_fragment>', fogFragPatch)
      .replace('#include <fog_fragment>', '/* aerial fog applied pre-tonemap */');
    if (useNearShadow) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_begin>',
        `#include <lights_fragment_begin>\nfloat wiNearVis = wiEvalNearSunShadow(vWiWorldPos, vWiWorldNormal, uSunDir);\nreflectedLight.directDiffuse *= mix(0.24, 1.0, wiNearVis);\nreflectedLight.directSpecular *= wiNearVis;`
      );
    }
  };
  mat.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Public Builder
// ---------------------------------------------------------------------------

export function buildWorldInteractionsVisual(
  registry: WorldInteractableRegistry,
  options: WorldInteractionsVisualOptions = {}
): WorldInteractionsVisualHandle {
  const maxEmissive = clamp(
    options.maxEmissive ?? WORLD_INTERACTIONS_MAX_EMISSIVE,
    0.05,
    WORLD_INTERACTIONS_MAX_EMISSIVE
  );
  const castShadow = options.castShadow ?? true;
  const receiveShadow = options.receiveShadow ?? true;
  const enableReflections = options.enableReflections ?? true;

  const group = new THREE.Group();
  group.name = options.name ?? `world_interactions_${registry.worldId}`;

  const climateCfg = options.climate;
  const climateWater =
    typeof climateCfg?.waterLevel === 'number' && Number.isFinite(climateCfg.waterLevel) && climateCfg.waterLevel > -900
      ? climateCfg.waterLevel
      : undefined;

  let initialWaterLevel = typeof options.waterLevel === 'number' && Number.isFinite(options.waterLevel)
    ? options.waterLevel
    : climateWater ?? 0;
  if (options.waterLevel === undefined && climateWater === undefined) {
    for (let i = 0; i < registry.items.length; i++) {
      const wh = registry.items[i].waterHeight;
      if (Number.isFinite(wh) && wh > -500) {
        initialWaterLevel = wh;
        break;
      }
    }
  }

  const atmoBase = WORLD_ATMOSPHERE_DEFAULTS[registry.worldId] ?? WORLD_ATMOSPHERE_DEFAULTS.calibration;
  const atmoCfg = options.atmosphere;
  const sunDirTuple =
    atmoCfg?.sunDir ??
    (climateCfg?.sunDir ? [climateCfg.sunDir.x, climateCfg.sunDir.y, climateCfg.sunDir.z] as const : atmoBase.sunDir);
  const sunVec = new THREE.Vector3(sunDirTuple[0], sunDirTuple[1], sunDirTuple[2]);
  if (sunVec.lengthSq() > 1e-6) sunVec.normalize();
  else sunVec.set(0.58, 0.56, 0.59).normalize();

  const planarClipUniforms = createPlanarClipUniforms(initialWaterLevel);
  const unregisterPlanarClip = registerPlanarClipTarget(planarClipUniforms);
  const atmoUniforms: SharedAtmosphereUniforms = {
    uSunDir: { value: sunVec },
    uSunColor: { value: new THREE.Color(atmoCfg?.sunColor ?? climateCfg?.sunColorHex ?? atmoBase.sunColor) },
    uHazeColor: { value: new THREE.Color(atmoCfg?.hazeColor ?? climateCfg?.hazeColorHex ?? atmoBase.hazeColor) },
    uSkyHorizon: { value: new THREE.Color(atmoCfg?.skyHorizon ?? climateCfg?.skyHorizonHex ?? atmoBase.skyHorizon) },
    uHazeDensity: { value: atmoCfg?.hazeDensity ?? climateCfg?.hazeDensity ?? atmoBase.hazeDensity },
    uValleyBaseY: { value: atmoCfg?.valleyBaseY ?? climateWater ?? atmoBase.valleyBaseY },
    uDustFactor: { value: atmoCfg?.dustFactor ?? climateCfg?.dustIntensity ?? atmoBase.dustFactor },
  };
  const contactAOUniforms = options.contactAOUniforms ?? createContactAOUniforms();
  let ownDummyShadowTex: THREE.DataTexture | null = null;
  const getLocalDummyShadowMap = (): THREE.Texture => {
    if (!ownDummyShadowTex) {
      const data = new Uint8Array([255, 255, 255, 255]);
      ownDummyShadowTex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
      ownDummyShadowTex.needsUpdate = true;
    }
    return ownDummyShadowTex;
  };
  const nearCfg = options.nearShadowUniforms;
  const nearShadowUniforms: WorldInteractionsNearShadowUniforms = {
    uNearSunShadowMap: nearCfg?.uNearSunShadowMap ?? { value: getLocalDummyShadowMap() },
    uNearSunShadowMatrix: nearCfg?.uNearSunShadowMatrix ?? { value: new THREE.Matrix4() },
    uHasNearSunShadow: nearCfg?.uHasNearSunShadow ?? { value: 0.0 },
    uShadowTapCount: nearCfg?.uShadowTapCount ?? { value: 9.0 },
    uNearShadowCenter: nearCfg?.uNearShadowCenter ?? { value: new THREE.Vector3() },
    uNearShadowRadius: nearCfg?.uNearShadowRadius ?? { value: 0.0 },
  };
  const kineticTimeUniform = { value: 0 };

  const solidParts: THREE.BufferGeometry[] = [];
  const emissiveParts: THREE.BufferGeometry[] = [];
  const emissiveSpans: Span[] = [];
  const emissiveCursor = { value: 0 };
  const kinetics: KineticSpec[] = [];
  const grappleItems: WorldInteractable[] = [];
  const beaconItems: WorldInteractable[] = [];
  const thinIceItems: WorldInteractable[] = [];
  const thinIceStateById = new Map<string, IceFractureState>();

  for (let i = 0; i < registry.items.length; i++) {
    const item = registry.items[i];
    if (item.kind === 'thin_ice_patch') {
      thinIceItems.push(item);
      thinIceStateById.set(item.id, item.fractureState);
      continue;
    }

    buildPropGeometry(item, i, solidParts, emissiveParts, emissiveSpans, emissiveCursor, kinetics);
    if (item.grappleable) grappleItems.push(item);
    if (item.kind !== 'recorder_buoy') beaconItems.push(item);
  }

  for (let i = 0; i < TIER2_POIS.length; i++) {
    const poi = TIER2_POIS[i];
    if (poi.worldId === registry.worldId && BARE_TIER2_POI_IDS.has(poi.id)) {
      buildBareTier2PoiPropGeometry(poi, solidParts);
    }
  }

  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];

  // 1. Solid batched PBR mesh (per-part roughness/metalness + world grain + contact AO + aerial fog + planar clip)
  let solidMesh: THREE.Mesh | null = null;
  if (solidParts.length > 0) {
    const mergedSolid = mergeStaticGeometries(solidParts);
    for (const p of solidParts) p.dispose();
    const solidMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.1,
      emissiveIntensity: 0,
    });
    applyPbrFogClipPatch(solidMat, planarClipUniforms, atmoUniforms, contactAOUniforms, {
      isKinetic: false,
      nearShadowUniforms,
    });
    solidMesh = new THREE.Mesh(mergedSolid, solidMat);
    solidMesh.name = 'world_interactables_solid';
    solidMesh.castShadow = castShadow;
    solidMesh.receiveShadow = receiveShadow;
    if (enableReflections) enableReflectionLayer(solidMesh);
    group.add(solidMesh);
    ownedGeometries.push(mergedSolid);
    ownedMaterials.push(solidMat);
  }

  // 2. Emissive inlay batched ShaderMaterial mesh
  let emissiveMaterial: THREE.ShaderMaterial | null = null;
  let emissiveCueAttr: THREE.BufferAttribute | null = null;
  if (emissiveParts.length > 0) {
    const mergedEmissive = mergeStaticGeometries(emissiveParts);
    for (const p of emissiveParts) p.dispose();
    emissiveCueAttr = mergedEmissive.getAttribute('aCueState') as THREE.BufferAttribute;
    emissiveMaterial = new THREE.ShaderMaterial({
      vertexShader: INTERACTABLE_EMISSIVE_VERT,
      fragmentShader: INTERACTABLE_EMISSIVE_FRAG,
      vertexColors: true,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
        uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
        uWaterClipY: planarClipUniforms.uWaterClipY,
        uSunDir: atmoUniforms.uSunDir,
        uSunColor: atmoUniforms.uSunColor,
        uHazeColor: atmoUniforms.uHazeColor,
        uSkyHorizon: atmoUniforms.uSkyHorizon,
        uHazeDensity: atmoUniforms.uHazeDensity,
        uValleyBaseY: atmoUniforms.uValleyBaseY,
        uDustFactor: atmoUniforms.uDustFactor,
      },
    });
    const emissiveMesh = new THREE.Mesh(mergedEmissive, emissiveMaterial);
    emissiveMesh.name = 'world_interactables_emissive';
    if (enableReflections) enableReflectionLayer(emissiveMesh);
    group.add(emissiveMesh);
    ownedGeometries.push(mergedEmissive);
    ownedMaterials.push(emissiveMaterial);
  }

  // 3. Instanced billboard grapple reticle cues
  let grappleCueMaterial: THREE.ShaderMaterial | null = null;
  let grappleCueMesh: THREE.InstancedMesh | null = null;
  let grappleCueAttr: THREE.InstancedBufferAttribute | null = null;
  if (grappleItems.length > 0) {
    const cueGeo = new THREE.PlaneGeometry(1.4, 1.4);
    const cueData = new Float32Array(grappleItems.length * 4);
    const tmpCol = new THREE.Color();
    grappleCueAttr = new THREE.InstancedBufferAttribute(cueData, 4);
    cueGeo.setAttribute('aInstanceCue', grappleCueAttr);

    grappleCueMaterial = new THREE.ShaderMaterial({
      vertexShader: GRAPPLE_CUE_VERT,
      fragmentShader: GRAPPLE_CUE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
        uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
        uWaterClipY: planarClipUniforms.uWaterClipY,
        uHazeDensity: atmoUniforms.uHazeDensity,
        uValleyBaseY: atmoUniforms.uValleyBaseY,
      },
    });

    grappleCueMesh = new THREE.InstancedMesh(cueGeo, grappleCueMaterial, grappleItems.length);
    grappleCueMesh.name = 'world_interactables_grapple_cues';
    grappleCueMesh.frustumCulled = false;

    const m = new THREE.Matrix4();
    for (let i = 0; i < grappleItems.length; i++) {
      const it = grappleItems[i];
      m.makeTranslation(it.anchorPos.x, it.anchorPos.y, it.anchorPos.z);
      grappleCueMesh.setMatrixAt(i, m);
      tmpCol.setHex(it.colorHex);
      cueData[i * 4] = tmpCol.r;
      cueData[i * 4 + 1] = tmpCol.g;
      cueData[i * 4 + 2] = tmpCol.b;
      cueData[i * 4 + 3] = 0.25;
    }
    grappleCueMesh.instanceMatrix.needsUpdate = true;
    group.add(grappleCueMesh);
    ownedGeometries.push(cueGeo);
    ownedMaterials.push(grappleCueMaterial);
  }

  // 4. Instanced low-profile proximity-gated hardware strobes (replaces 8.5m cylinders)
  let beaconMaterial: THREE.ShaderMaterial | null = null;
  let beaconMesh: THREE.InstancedMesh | null = null;
  let beaconAttr: THREE.InstancedBufferAttribute | null = null;
  if (beaconItems.length > 0) {
    const bGeo = buildBeaconStrobeGeometry();
    const bData = new Float32Array(beaconItems.length * 4);
    const tmpCol = new THREE.Color();
    beaconAttr = new THREE.InstancedBufferAttribute(bData, 4);
    bGeo.setAttribute('aInstanceBeacon', beaconAttr);

    beaconMaterial = new THREE.ShaderMaterial({
      vertexShader: BEACON_HALO_VERT,
      fragmentShader: BEACON_HALO_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
        uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
        uWaterClipY: planarClipUniforms.uWaterClipY,
        uHazeDensity: atmoUniforms.uHazeDensity,
        uValleyBaseY: atmoUniforms.uValleyBaseY,
      },
    });

    beaconMesh = new THREE.InstancedMesh(bGeo, beaconMaterial, beaconItems.length);
    beaconMesh.name = 'world_interactables_beacons';
    beaconMesh.frustumCulled = false;

    const m = new THREE.Matrix4();
    for (let i = 0; i < beaconItems.length; i++) {
      const it = beaconItems[i];
      const anchor = resolveBeaconAnchor(it);
      m.makeTranslation(anchor.x, anchor.y, anchor.z);
      beaconMesh.setMatrixAt(i, m);
      tmpCol.setHex(it.colorHex);
      bData[i * 4] = tmpCol.r;
      bData[i * 4 + 1] = tmpCol.g;
      bData[i * 4 + 2] = tmpCol.b;
      const isMajor = MAJOR_STROBE_KINDS.has(it.kind);
      bData[i * 4 + 3] = !it.active ? 0 : it.completed ? (isMajor ? 0.10 : 0.0) : isMajor ? 0.62 : 0.08;
    }
    beaconMesh.instanceMatrix.needsUpdate = true;
    group.add(beaconMesh);
    ownedGeometries.push(bGeo);
    ownedMaterials.push(beaconMaterial);
  }

  // 5. Instanced distinct per-role kinetic details (windsock / bell / ring / anemometer / buoy_flash)
  let kineticMesh: THREE.InstancedMesh | null = null;
  if (kinetics.length > 0) {
    const kGeo = buildKineticRolesGeometry(kinetics);
    const roleData = new Float32Array(kinetics.length);
    for (let i = 0; i < kinetics.length; i++) {
      roleData[i] = KINETIC_ROLE_CODE[kinetics[i].role];
    }
    kGeo.setAttribute('aKineticRole', new THREE.InstancedBufferAttribute(roleData, 1));

    const kMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.25,
      side: THREE.DoubleSide,
      emissive: new THREE.Color(0x222830),
      emissiveIntensity: Math.min(0.42, maxEmissive),
    });
    applyPbrFogClipPatch(kMat, planarClipUniforms, atmoUniforms, contactAOUniforms, {
      isKinetic: true,
      timeUniform: kineticTimeUniform,
    });

    kineticMesh = new THREE.InstancedMesh(kGeo, kMat, kinetics.length);
    kineticMesh.name = 'world_interactables_kinetics';
    kineticMesh.frustumCulled = false;
    const tmpCol = new THREE.Color();
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < kinetics.length; i++) {
      const k = kinetics[i];
      if (k.role === 'ring' || k.role === 'buoy_flash') {
        tmpCol.setHex(k.colorHex).lerp(white, 0.32);
      } else {
        // Preserve multi-material vertex colors on windsock stripes, bell bronze/iron, and anemometer cups.
        tmpCol.setHex(0xffffff);
      }
      kineticMesh.setColorAt(i, tmpCol);
    }
    if (kineticMesh.instanceColor) kineticMesh.instanceColor.needsUpdate = true;
    group.add(kineticMesh);
    ownedGeometries.push(kGeo);
    ownedMaterials.push(kMat);
  }

  // 6. Dedicated Borealis thin-ice fracture shader mesh
  let thinIceMaterial: THREE.ShaderMaterial | null = null;
  let iceGeometry: THREE.BufferGeometry | null = null;
  let closedStart = 0, closedEnd = 0;
  const iceStates: THREE.Vector4[] = [];
  const pressures: THREE.Vector4[] = [];
  const wakes: THREE.Vector2[] = [];
  let lastIceTime: number | undefined;
  function syncThinIce(time?: number) {
    if (!iceGeometry) return;
    const dt = time === undefined || lastIceTime === undefined ? 0 : time - lastIceTime;
    lastIceTime = time;
    for (let i = 0; i < thinIceItems.length; i++) {
      const p = thinIceItems[i];
      thinIceStateById.set(p.id, p.fractureState);
      const x = p.ice?.x ?? p.pos.x, z = p.ice?.z ?? p.pos.z;
      const code = fractureStateToCode(p.fractureState);
      let age = p.ice?.ruptureAgeSec ?? 0;
      // A vehicle swap suspends the foot solver. Finish settling any
      // airborne chips on the simulation clock, including across pauses.
      if (code === 3 && iceStates[i].y === 3 && dt >= 0) {
        age = Math.min(8, Math.max(age, pressures[i].w + dt));
      }
      iceStates[i].set(p.fractureLoad, code, thinIceFlexRadius(p), p.interactRadius);
      pressures[i].set(x, z, thinIceDeflection(p.fractureLoad), age);
      wakes[i].set(p.ice?.wakeX ?? 0, p.ice?.wakeZ ?? 0);
    }
    const first = iceStates[0].y === 3 ? 0 : closedStart;
    const end = iceStates[1].y === 3 ? iceGeometry.index!.count : closedEnd;
    iceGeometry.setDrawRange(first, end - first);
  }
  if (thinIceItems.length > 0) {
    const mergedIce = buildThinIceGeometry(thinIceItems);
    iceGeometry = mergedIce;
    closedStart = mergedIce.drawRange.start;
    closedEnd = closedStart + mergedIce.drawRange.count;
    for (let i = 0; i < 2; i++) {
      iceStates.push(new THREE.Vector4());
      pressures.push(new THREE.Vector4());
      wakes.push(new THREE.Vector2());
    }
    syncThinIce();
    thinIceMaterial = new THREE.ShaderMaterial({
      vertexShader: THIN_ICE_VERT,
      fragmentShader: THIN_ICE_FRAG,
      vertexColors: true,
      transparent: true,
      depthWrite: true,
      forceSinglePass: true,
      side: THREE.DoubleSide,
      uniforms: {
        uIceState: { value: iceStates },
        uIcePressure: { value: pressures },
        uIceWake: { value: wakes },
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
        uIsPlanarPass: planarClipUniforms.uIsPlanarPass,
        uWaterClipY: planarClipUniforms.uWaterClipY,
        uSunDir: atmoUniforms.uSunDir,
        uSunColor: atmoUniforms.uSunColor,
        uHazeColor: atmoUniforms.uHazeColor,
        uSkyHorizon: atmoUniforms.uSkyHorizon,
        uHazeDensity: atmoUniforms.uHazeDensity,
        uValleyBaseY: atmoUniforms.uValleyBaseY,
        uDustFactor: atmoUniforms.uDustFactor,
        uNearSunShadowMap: nearShadowUniforms.uNearSunShadowMap,
        uNearSunShadowMatrix: nearShadowUniforms.uNearSunShadowMatrix,
        uHasNearSunShadow: nearShadowUniforms.uHasNearSunShadow,
        uShadowTapCount: nearShadowUniforms.uShadowTapCount,
        uNearShadowCenter: nearShadowUniforms.uNearShadowCenter,
        uNearShadowRadius: nearShadowUniforms.uNearShadowRadius,
        uContactOccluders: contactAOUniforms.uContactOccluders,
        uContactFade: contactAOUniforms.uContactFade,
        uBootAxis: contactAOUniforms.uBootAxis,
      },
    });
    const iceMesh = new THREE.Mesh(mergedIce, thinIceMaterial);
    iceMesh.name = 'world_interactables_thin_ice';
    iceMesh.renderOrder = 2;
    group.add(iceMesh);
    ownedGeometries.push(mergedIce);
    ownedMaterials.push(thinIceMaterial);
  }

  const drawableCounts = countSceneDrawables(group);
  const drawableCount = drawableCounts.meshes + drawableCounts.instancedMeshes;

  // Preallocated zero-GC scratch objects for update()
  const scratchMat = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3();
  const scratchEuler = new THREE.Euler();

  let disposed = false;

  const update = (
    simTime: number,
    playerPos?: { x: number; y: number; z: number } | null,
    activeInteractableId?: string | null,
    activeGrappleAnchorId?: string | null,
    windDirXZ?: { x: number; z: number } | null
  ): void => {
    if (disposed) return;
    const t = Number.isFinite(simTime) ? simTime : 0;

    setUniformIfChanged(kineticTimeUniform, t);
    if (emissiveMaterial) {
      setUniformIfChanged(emissiveMaterial.uniforms.uTime, t);
    }
    if (grappleCueMaterial) {
      setUniformIfChanged(grappleCueMaterial.uniforms.uTime, t);
    }
    if (beaconMaterial) {
      setUniformIfChanged(beaconMaterial.uniforms.uTime, t);
    }
    if (thinIceMaterial) {
      setUniformIfChanged(thinIceMaterial.uniforms.uTime, t);
    }

    // Update emissive per-item cue states in place.
    if (emissiveCueAttr) {
      const arr = emissiveCueAttr.array as Float32Array;
      let dirty = false;
      for (let s = 0; s < emissiveSpans.length; s++) {
        const span = emissiveSpans[s];
        const it = registry.items[span.itemIndex];
        // Instant repeatable actions retain a simulation progress of 1
        // after use. Their visual acknowledgement lasts only the cooldown.
        const prog = it.requiredDurationSec > 0 || it.completed ? clamp(it.progress, 0, 1) : 0;
        const done = it.completed ? 1 : 0;
        const engaged = it.id === activeGrappleAnchorId || (!it.completed && it.cooldownSec > 0);
        const focus = !it.active ? 0 : engaged ? 2 : it.id === activeInteractableId ? 1 : 0;
        const base = span.startVert * 4;
        if (
          Math.abs(arr[base] - prog) > 0.002 ||
          arr[base + 1] !== done ||
          arr[base + 2] !== focus
        ) {
          dirty = true;
          for (let v = 0; v < span.vertCount; v++) {
            const idx = (span.startVert + v) * 4;
            arr[idx] = prog;
            arr[idx + 1] = done;
            arr[idx + 2] = focus;
          }
        }
      }
      if (dirty) emissiveCueAttr.needsUpdate = true;
    }

    // Update grapple reticle intensities based on player distance & focus target.
    if (grappleCueAttr) {
      const arr = grappleCueAttr.array as Float32Array;
      let dirty = false;
      for (let i = 0; i < grappleItems.length; i++) {
        const it = grappleItems[i];
        let power = 0.25;
        if (it.id === activeGrappleAnchorId) {
          power = 1.0;
        } else if (playerPos) {
          const dx = it.anchorPos.x - playerPos.x;
          const dy = it.anchorPos.y - playerPos.y;
          const dz = it.anchorPos.z - playerPos.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const range = Math.max(12, it.grappleRangeM);
          power = dist <= range ? 0.62 : clamp(1.0 - (dist - range) / 70, 0.08, 0.45);
        }
        if (Math.abs(arr[i * 4 + 3] - power) > 0.005) {
          arr[i * 4 + 3] = power;
          dirty = true;
        }
      }
      if (dirty) grappleCueAttr.needsUpdate = true;
    }

    // Update proximity-gated hardware strobe visibility/brightness.
    if (beaconAttr) {
      const arr = beaconAttr.array as Float32Array;
      let dirty = false;
      for (let i = 0; i < beaconItems.length; i++) {
        const it = beaconItems[i];
        const isMajor = MAJOR_STROBE_KINDS.has(it.kind);
        let strength = 0;
        if (!it.active) {
          strength = 0;
        } else if (it.id === activeInteractableId) {
          strength = 1.0;
        } else if (it.completed) {
          strength = isMajor ? 0.10 : 0.0;
        } else if (playerPos) {
          const dx = it.pos.x - playerPos.x;
          const dy = it.pos.y - playerPos.y;
          const dz = it.pos.z - playerPos.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (isMajor) {
            const fade =
              dist <= MAJOR_STROBE_FADE_START_M
                ? 1.0
                : clamp(
                    1.0 - (dist - MAJOR_STROBE_FADE_START_M) / (MAJOR_STROBE_MAX_DIST_M - MAJOR_STROBE_FADE_START_M),
                    0.0,
                    1.0
                  );
            strength = 0.68 * fade;
          } else {
            // Ordinary pitons/cairns/holds only emit a subtle close-range hardware strobe.
            const fade = clamp(1.0 - (dist - 10) / (ORDINARY_STROBE_MAX_DIST_M - 10), 0.0, 1.0);
            strength = 0.42 * fade;
          }
        } else {
          strength = isMajor ? 0.62 : 0.08;
        }
        if (Math.abs(arr[i * 4 + 3] - strength) > 0.005) {
          arr[i * 4 + 3] = strength;
          dirty = true;
        }
      }
      if (dirty) beaconAttr.needsUpdate = true;
    }

    // Update distinct-silhouette kinetic transforms at proportional uniform scale.
    if (kineticMesh) {
      const wx = windDirXZ ? windDirXZ.x : 0.85;
      const wz = windDirXZ ? windDirXZ.z : 0.52;
      const windYaw = Math.atan2(wx, wz);
      for (let i = 0; i < kinetics.length; i++) {
        const k = kinetics[i];
        scratchPos.set(k.item.pos.x, k.item.pos.y + k.localOffsetY, k.item.pos.z);
        if (k.role === 'windsock') {
          scratchEuler.set(0.05 + Math.sin(t * 4.8 + i) * 0.05, windYaw + Math.sin(t * 2.8 + i) * 0.10, 0);
          scratchScale.set(k.scale, k.scale, k.scale);
        } else if (k.role === 'bell') {
          scratchEuler.set(Math.sin(t * 2.1 + i) * 0.22, 0, Math.cos(t * 1.7 + i) * 0.14);
          scratchScale.set(k.scale, k.scale, k.scale);
        } else if (k.role === 'anemometer') {
          scratchEuler.set(0, t * 3.2 + i, 0);
          scratchScale.set(k.scale, k.scale, k.scale);
        } else if (k.role === 'buoy_flash') {
          scratchEuler.set(0, t * 0.8 + i * 0.5, 0);
          scratchScale.set(k.scale, k.scale, k.scale);
        } else {
          // Gyroscopic dual-axis ring rotation
          scratchEuler.set(Math.sin(t * 0.72 + i) * 0.24, t * 1.15 + i * 0.7, Math.cos(t * 0.54 + i) * 0.18);
          scratchScale.set(k.scale, k.scale, k.scale);
        }
        scratchQuat.setFromEuler(scratchEuler);
        scratchMat.compose(scratchPos, scratchQuat, scratchScale);
        kineticMesh.setMatrixAt(i, scratchMat);
      }
      kineticMesh.instanceMatrix.needsUpdate = true;
    }

    syncThinIce(t);
  };

  const setContactOccluders = (input: ContactOccludersInput): void => {
    if (disposed) return;
    updateContactOccluders(contactAOUniforms, input);
  };

  const setShadowTapCount = (taps: number): void => {
    if (disposed) return;
    if (typeof taps === 'number' && Number.isFinite(taps)) {
      nearShadowUniforms.uShadowTapCount.value = clamp(Math.round(taps), 1, 9);
    }
  };

  const setSunDir = (dir: { x: number; y: number; z: number }): void => {
    if (disposed || !dir) return;
    if (!Number.isFinite(dir.x) || !Number.isFinite(dir.y) || !Number.isFinite(dir.z)) return;
    const lenSq = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z;
    if (lenSq > 1e-6) {
      const invLen = 1 / Math.sqrt(lenSq);
      atmoUniforms.uSunDir.value.set(dir.x * invLen, dir.y * invLen, dir.z * invLen);
    } else {
      atmoUniforms.uSunDir.value.set(0.58, 0.56, 0.59).normalize();
    }
  };

  const setNearSunShadow = (
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    shadowTapCountOrCenter?: number | { x: number; y: number; z: number } | null,
    radiusM?: number
  ): void => {
    if (disposed) return;
    nearShadowUniforms.uNearSunShadowMap.value = shadowMap ?? getLocalDummyShadowMap();
    nearShadowUniforms.uNearSunShadowMatrix.value.copy(shadowMatrix);
    nearShadowUniforms.uHasNearSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
    if (
      shadowTapCountOrCenter &&
      typeof shadowTapCountOrCenter === 'object' &&
      Number.isFinite(shadowTapCountOrCenter.x) &&
      Number.isFinite(shadowTapCountOrCenter.y) &&
      Number.isFinite(shadowTapCountOrCenter.z)
    ) {
      nearShadowUniforms.uNearShadowCenter.value.set(
        shadowTapCountOrCenter.x,
        shadowTapCountOrCenter.y,
        shadowTapCountOrCenter.z
      );
      if (typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0) {
        nearShadowUniforms.uNearShadowRadius.value = radiusM;
      } else if (nearShadowUniforms.uNearShadowRadius.value <= 0) {
        nearShadowUniforms.uNearShadowRadius.value = 18.0;
      }
    } else if (typeof shadowTapCountOrCenter === 'number' && Number.isFinite(shadowTapCountOrCenter)) {
      setShadowTapCount(shadowTapCountOrCenter);
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unregisterPlanarClip();
    grappleCueMesh?.dispose();
    beaconMesh?.dispose();
    kineticMesh?.dispose();
    for (const geo of ownedGeometries) geo.dispose();
    for (const mat of ownedMaterials) mat.dispose();
    if (ownDummyShadowTex) {
      ownDummyShadowTex.dispose();
      ownDummyShadowTex = null;
    }
    group.clear();
  };

  if (options.disposables) {
    options.disposables.push({ dispose });
  }

  return {
    worldId: registry.worldId,
    group,
    drawableCount,
    itemCount: registry.items.length,
    grappleCueCount: grappleItems.length,
    thinIceCount: thinIceItems.length,
    maxEmissive,
    solidMesh,
    emissiveMaterial,
    grappleCueMaterial,
    beaconMaterial,
    kineticMesh,
    thinIceMaterial,
    contactAOUniforms,
    update,
    setContactOccluders,
    setNearSunShadow,
    setShadowTapCount,
    setSunDir,
    getDrawableCount: () => drawableCount,
    getThinIceFractureState: (id: string) => thinIceStateById.get(id) ?? null,
    isDisposed: () => disposed,
    dispose,
  };
}
