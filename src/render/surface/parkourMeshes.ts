import { COLUMN_RIM } from '../../sim/surface/columnProfile';
import { PILLAR_FINISH, PILLAR_PROFILE } from './pillarFitting';
import { SPRING_SURFACE, SPRING_LENS } from './springFitting';
import { SNOW_BANK } from '../../sim/surface/parkourTypes';
import type { OnFootState } from '../../sim/vehicleMode';
import { loadScan } from '../surfaceScans';
import { waterMedium, WATER_TRANSMISSION_GLSL } from '../depthTransmission';
import * as THREE from 'three';
import { PARKOUR_NEAR_SHADOW_AND_AO_PARS, type ParkourNearShadowUniforms } from './surfaceLighting';
export { PARKOUR_NEAR_SHADOW_AND_AO_PARS, type ParkourNearShadowUniforms } from './surfaceLighting';
import {
  createContactAOUniforms,
  updateContactOccluders,
  type ContactAOUniforms,
  type ContactOccludersInput,
} from '../ambientOcclusion';
import type { TerrainBiomeId } from '../../sim/terrain';
import type {
  ParkourPieceKind,
  ResolvedParkourPiece,
  WorldOBB,
} from '../../sim/surface/parkourTypes';
import {
  VINE_ROPE_RADIUS_M,
  VINE_ROPE_RADIUS_MIN_M,
} from '../../pilot/pilotConstants';

export { VINE_ROPE_RADIUS_M, VINE_ROPE_RADIUS_MIN_M };

/** Strict upper bound on drawables produced for any single world. */
export const PARKOUR_MAX_DRAWABLES = 18;
/** Strict upper bound on emissiveIntensity (kept far below bloom threshold). */
export const PARKOUR_MAX_EMISSIVE_INTENSITY = 0.45;
/** Scene bloom threshold referenced by renderer budget checks. */
export const PARKOUR_BLOOM_THRESHOLD = 0.94;
/** Residual Runner's Vision cue intensity multiplier while Pure Flow (V) is active. */
export const PARKOUR_PURE_FLOW_DIM_FACTOR = 0.16;
/** Shared WebGL2 program cache key so all parkour archetypes compile as one program. */
export const PARKOUR_PROGRAM_CACHE_KEY = 'parkour-diegetic-pbr-v3';

/** Canonical ordering of all 11 authored parkour archetypes. */
export const PARKOUR_PIECE_KINDS: readonly ParkourPieceKind[] = [
  'wall',
  'vault_block',
  'vault_rail',
  'ledge',
  'springboard',
  'hex_pillar',
  'vine_anchor',
  'snow_cushion',
  'thermal_vent',
  'ice_wall',
  'chimney_pair',
] as const;

export type ParkourCueStyleId =
  | 'chalk'
  | 'glacier-sheen'
  | 'amber-rim'
  | 'foam'
  | 'lichen';

const CUE_STYLE_CODE: Record<ParkourCueStyleId, number> = {
  chalk: 0,
  'glacier-sheen': 1,
  'amber-rim': 2,
  foam: 3,
  lichen: 4,
};

export interface ParkourDiegeticCue {
  style: ParkourCueStyleId;
  styleCode: number;
  /** Hex string (#rrggbb) applied via InstancedMesh.setColorAt for edge trim. */
  colorHex: string;
  /** Per-instance edge cue weight in [0..1]. */
  cueStrength: number;
  /** Surface dampness factor in [0..1] derived from water proximity / biome spray. */
  wetness: number;
}

export interface ParkourCueUniforms extends ContactAOUniforms, ParkourNearShadowUniforms {
  uPureFlowDim: { value: number };
  uParkourTime: { value: number };
  uPierWater: { value: THREE.Vector3 };
  uPierHaze: { value: THREE.Color };
  deckScan?: ReturnType<typeof loadScan>;
  frostScan?: ReturnType<typeof loadScan>;
}

export interface BuildParkourMeshesOptions {
  /** Optional fallback biome if a piece lacks biomeTag context. */
  biomeId?: TerrainBiomeId;
  /** Initial Pure Flow (V) state; true dims subtle diegetic edge glints. */
  pureFlow?: boolean;
  /** Whether instanced parkour meshes cast shadows (default true). */
  castShadow?: boolean;
  /** Whether instanced parkour meshes receive shadows (default true). */
  receiveShadow?: boolean;
  /** Optional root group name (default 'parkour_course_meshes'). */
  name?: string;
  /** Optional shared 4-slot contact-AO uniform bag from `worldRenderer.ts`. */
  contactAOUniforms?: ContactAOUniforms;
  /** Optional shared near-sun CSM shadow uniform bag (`±18m` cascade). */
  nearShadowUniforms?: Partial<ParkourNearShadowUniforms>;
}

export interface ActiveVinePendulum {
  pieceId: string;
  theta: number;
  dirX: number;
  dirZ: number;
  gripLength?: number;
}

export interface ParkourMeshesHandle {
  group: THREE.Group;
  meshesByKind: Partial<Record<ParkourPieceKind, THREE.InstancedMesh>>;
  skirtMesh: THREE.InstancedMesh | null;
  vineRopeMesh: THREE.InstancedMesh | null;
  vineArchMesh: THREE.InstancedMesh | null;
  vinePostMesh: THREE.InstancedMesh | null;
  thermalPlumeMesh: THREE.InstancedMesh | null;
  drawableCount: number;
  instanceCount: number;
  readonly pureFlowEnabled: boolean;
  uniforms: ParkourCueUniforms;
  setPureFlow(enabled: boolean): void;
  setContactOccluders(input: ContactOccludersInput): void;
  setNearSunShadow(
    shadowMap: THREE.Texture | null,
    shadowMatrix: THREE.Matrix4,
    enabled: boolean,
    center?: { x: number; y: number; z: number } | null,
    radiusM?: number
  ): void;
  setShadowTapCount(taps: number): void;
  update(dtSec: number, activeVine?: ActiveVinePendulum | null, springId?: string, runner?: Readonly<OnFootState>): void;
  getMeshForKind(kind: ParkourPieceKind): THREE.InstancedMesh | undefined;
  getDrawableCount(): number;
  isDisposed(): boolean;
  dispose(): void;
}

const FITTING = { deck: 1, rail: 2, block: 3, spring: 4, snow: 5, ice: 6, strut: 7, pillar: 8 } as const;

interface ArchetypeMaterialSpec {
  fitting?: typeof FITTING[keyof typeof FITTING];
  baseColor: number;
  roughness: number;
  metalness: number;
  emissiveIntensity: number;
  side?: THREE.Side;
}

const ELEVATED_KINDS = new Set<ParkourPieceKind>([
  'ledge',
  'vault_rail',
  'vine_anchor',
]);

/**
 * Restrained base PBR properties per archetype.
 * All emissiveIntensity values stay strictly <= 0.44 (<= 0.45 cap, << 0.94 bloom).
 */
const ARCHETYPE_MATERIAL_SPECS: Record<ParkourPieceKind, ArchetypeMaterialSpec> = {
  wall: { baseColor: 0x858a90, roughness: 0.86, metalness: 0.04, emissiveIntensity: 0.34 },
  vault_block: { fitting: FITTING.block, baseColor: 0x8a9096, roughness: 0.82, metalness: 0.05, emissiveIntensity: 0.40 },
  vault_rail: { fitting: FITTING.rail, baseColor: 0x6f7780, roughness: 0.36, metalness: 0.72, emissiveIntensity: 0.40 },
  ledge: { fitting: FITTING.deck, baseColor: 0x7d8389, roughness: 0.84, metalness: 0.05, emissiveIntensity: 0.38 },
  springboard: { fitting: FITTING.spring, baseColor: 0x566470, roughness: 0.38, metalness: 0.62, emissiveIntensity: 0.44 },
  hex_pillar: { fitting: FITTING.pillar, baseColor: 0x626770, roughness: 0.84, metalness: 0.10, emissiveIntensity: 0.36 },
  vine_anchor: { baseColor: 0x6b5842, roughness: 0.90, metalness: 0.02, emissiveIntensity: 0.36 },
  snow_cushion: { fitting: FITTING.snow, baseColor: 0x8fb8cc, roughness: 0.88, metalness: 0.0, emissiveIntensity: 0.36 },
  thermal_vent: { baseColor: 0x353133, roughness: 0.92, metalness: 0.08, emissiveIntensity: 0.34 },
  ice_wall: { fitting: FITTING.ice, baseColor: 0x5ca4bf, roughness: 0.24, metalness: 0.08, emissiveIntensity: 0.32 },
  chimney_pair: { baseColor: 0x787d82, roughness: 0.87, metalness: 0.05, emissiveIntensity: 0.34 },
};

const SKIRT_MATERIAL_SPEC: ArchetypeMaterialSpec = {
  fitting: FITTING.strut,
  baseColor: 0x6f777f,
  roughness: 0.88,
  metalness: 0.14,
  emissiveIntensity: 0.0,
};

const VINE_ARCH_MATERIAL_SPEC: ArchetypeMaterialSpec = {
  baseColor: 0x5d4a36,
  roughness: 0.90,
  metalness: 0.02,
  emissiveIntensity: 0.16,
};

const VINE_ROPE_MATERIAL_SPEC: ArchetypeMaterialSpec = {
  baseColor: 0x574c39,
  roughness: 0.95,
  metalness: 0.01,
  emissiveIntensity: 0.14,
};

interface BiomePalette {
  style: ParkourCueStyleId;
  cueHex: string;
  baseWetness: number;
}

const BIOME_PALETTES: Record<TerrainBiomeId, BiomePalette> = {
  // Crisp vermilion oxide chalk contrasts sharply against sunlit Aurelia snow and granite.
  aurelia_mesa: { style: 'chalk', cueHex: '#d94426', baseWetness: 0.05 },
  calypso_canyon: { style: 'lichen', cueHex: '#6dd17f', baseWetness: 0.14 },
  saturnia_spires: { style: 'amber-rim', cueHex: '#e6a345', baseWetness: 0.0 },
  hyperion_trench: { style: 'foam', cueHex: '#2fc9ba', baseWetness: 0.34 },
  orrery_lab: { style: 'chalk', cueHex: '#d45a30', baseWetness: 0.04 },
  obsidian_caldera: { style: 'amber-rim', cueHex: '#eb8b34', baseWetness: 0.0 },
  aurora_fjord: { style: 'glacier-sheen', cueHex: '#1eb9d9', baseWetness: 0.16 },
  orion_ridge: { style: 'glacier-sheen', cueHex: '#2aa6d4', baseWetness: 0.08 },
};

/**
 * Shared vertex declarations injected before `void main()`.
 * Reads `instanceColor` directly so the body stays neutral while only the
 * edge-trim mask adopts the diegetic Runner's Vision cue hue.
 */
export const PARKOUR_CUE_VERTEX_PARS = /* glsl */ `
attribute float aCueMask;
attribute vec4 aCueState;
attribute float aGroundOffsetM;
varying float vPkCueMask;
varying vec4 vPkCueState;
varying float vPkGroundOffsetM;
varying float vPkTravelM;
varying vec3 vPkLocalPos;
varying vec4 vPkPanel;
varying vec3 vPkWorldPos;
varying vec3 vPkWorldNormal;
varying vec3 vPkInstColor;
`;

export const PARKOUR_CUE_VERTEX_BODY = /* glsl */ `
vPkCueMask = aCueMask;
vPkCueState = aCueState;
vPkGroundOffsetM = aGroundOffsetM;
vPkLocalPos = position;
mat4 pkWorldMat = modelMatrix;
#ifdef USE_INSTANCING
  pkWorldMat = modelMatrix * instanceMatrix;
#endif
vec4 pkWp = pkWorldMat * vec4(position, 1.0);
vPkWorldPos = pkWp.xyz;
vec3 pkC0 = pkWorldMat[0].xyz;
vec3 pkC1 = pkWorldMat[1].xyz;
vec3 pkC2 = pkWorldMat[2].xyz;
vPkTravelM = max(0., aCueState.w - length(pkC1));
// Below the lower fist the unweighted tail hangs vertically, even on
// a short grip. Keep a small straight section through both palms.
vec3 pkTailOffset = vec3(0.);
// Elevated fittings have no ground contact (-1). A hanging rope can
// store the straight length below that sentinel, separately per vine.
if (aGroundOffsetM < -1.) {
  float slack = max(0., -position.y * length(pkC1) + aGroundOffsetM + 1.);
  vec3 bend = slack * (normalize(pkC1) - vec3(0.,1.,0.));
  pkTailOffset = vec3(dot(bend,pkC0),dot(bend,pkC1),dot(bend,pkC2)) /
    max(vec3(1.e-6),vec3(dot(pkC0,pkC0),dot(pkC1,pkC1),dot(pkC2,pkC2)));
  vPkWorldPos += bend;
}
vec2 pkSpan = vec2(length(pkC0), length(pkC2));
vPkPanel = vec4(position.xz * pkSpan, pkSpan * 0.5);
vec3 pkUnscaledN = vec3(
  normal.x / max(dot(pkC0, pkC0), 1e-6),
  normal.y / max(dot(pkC1, pkC1), 1e-6),
  normal.z / max(dot(pkC2, pkC2), 1e-6)
);
vPkWorldNormal = normalize(pkC0 * pkUnscaledN.x + pkC1 * pkUnscaledN.y + pkC2 * pkUnscaledN.z + vec3(0.0, 1e-6, 0.0));
vPkInstColor = vec3(1.0);
#ifdef USE_INSTANCING_COLOR
  vPkInstColor = instanceColor.xyz;
#endif
`;

/**
 * Shared fragment declarations and diegetic Runner's Vision cue helpers.
 * Every declared uniform (`uPureFlowDim`, `uParkourTime`) is referenced
 * within this exact block (zero dead uniforms, zero reserved words,
 * zero inverted smoothsteps).
 */
export const PARKOUR_CUE_FRAGMENT_PARS = /* glsl */ `
uniform float uPureFlowDim;
uniform float uParkourTime;
uniform int uFitting;
uniform sampler2D uDeckColor;
uniform sampler2D uDeckNormal;
uniform vec3 uDeckParams;
vec2 pkPlateUv(vec3 wp, vec3 wn) {
  vec3 n = abs(wn);
  return (n.y > max(n.x,n.z) ? wp.xz : (n.x > n.z ? wp.zy : wp.xy)) * uDeckParams.x;
}
varying float vPkCueMask;
varying vec4 vPkCueState;
varying float vPkGroundOffsetM;
varying float vPkTravelM;
varying vec3 vPkLocalPos;
varying vec4 vPkPanel;
varying vec3 vPkWorldPos;
varying vec3 vPkWorldNormal;
varying vec3 vPkInstColor;

${WATER_TRANSMISSION_GLSL}
uniform vec3 uPierWater;
uniform vec3 uPierHaze;
vec3 pkPierColor(vec3 light) {
  // The mirrored camera also sits below the surface. Leave the dry
  // course untouched and match the seabed through the submerged piles.
  float depth = uPierWater.x - cameraPosition.y;
  if (depth <= 0. || vPkWorldPos.y > uPierWater.x) return light;
  return waterPath(light, distance(cameraPosition, vPkWorldPos), depth,
    uPierHaze, uPierWater.y, uPierWater.z);
}

vec3 pkPlateRelief() {
  vec2 uv = pkPlateUv(vPkWorldPos, vPkWorldNormal);
  vec2 centre = (uFitting == 5 || uFitting == 6) ? vec2(.576,.578) : vec2(.501,.499);
  vec2 slope = (texture2D(uDeckNormal, uv).rg - centre) * 2.0;
  vec3 face = abs(vPkWorldNormal);
  return face.y > max(face.x, face.z) ? vec3(slope.x, 0., slope.y) :
    (face.x > face.z ? vec3(0., slope.y, slope.x) : vec3(slope, 0.));
}

float pkHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float pkNoise2(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = pkHash21(cell);
  float b = pkHash21(cell + vec2(1.0, 0.0));
  float c = pkHash21(cell + vec2(0.0, 1.0));
  float d = pkHash21(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float pkFbm3(vec2 p) {
  float acc = pkNoise2(p) * 0.56;
  acc += pkNoise2(p * 2.13 + vec2(17.1, 31.7)) * 0.29;
  acc += pkNoise2(p * 4.47 + vec2(9.3, 47.2)) * 0.15;
  return acc;
}

float pkRotFbm3(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float acc = pkNoise2(p) * 0.54;
  p = rot * p * 2.07 + vec2(13.7, 29.3);
  acc += pkNoise2(p) * 0.30;
  p = rot * p * 2.11 + vec2(7.9, 41.2);
  acc += pkNoise2(p) * 0.16;
  return acc;
}

const float PK_WORLD_TOP_BAND_FLAG = 2.0;

${PILLAR_PROFILE}
${SPRING_LENS}
float pkEvalEffectiveCueMask(float rawMask, vec3 localPos, vec3 worldNormal, vec4 cueState) {
  if (uFitting == 8) return pkPillarLight(localPos, max(cueState.w, .2));
  if (uFitting == 4) return pkSpringLight(localPos, worldNormal, max(cueState.w, .2));
  if (rawMask > 1.5) {
    float baseMask = clamp(rawMask - PK_WORLD_TOP_BAND_FLAG, 0.0, 1.0);
    float heightM = max(cueState.w, 0.2);
    // Compute top edge-cue band strictly in world meters below deckY (0.18–0.24m),
    // independent of deep underground/underwater foundationBottomY.
    float topDistM = max(0.0, (0.5 - localPos.y) * heightM);
    float sideBand = 1.0 - smoothstep(0.18, 0.24, topDistM);
    float isTopFace = smoothstep(0.55, 0.85, worldNormal.y);
    return baseMask * max(sideBand * (1.0 - isTopFace), isTopFace);
  }
  return clamp(rawMask, 0.0, 1.0);
}

vec3 pkTriplanarWeights(vec3 wn) {
  vec3 aw = abs(wn);
  vec3 w = aw * aw * aw * aw;
  return w / max(w.x + w.y + w.z, 1e-4);
}

float pkJointMask1D(float coord, float periodM, float widthM) {
  float d = abs(fract(coord / periodM + 0.5) - 0.5) * periodM;
  return 1.0 - smoothstep(widthM * 0.35, widthM, d);
}

vec2 pkEvalConcreteDetail(vec3 worldPos, vec3 worldNormal, float baseRough) {
  vec3 wn = normalize(worldNormal + vec3(0.0, 1e-6, 0.0));
  vec3 tw = pkTriplanarWeights(wn);
  float camDist = length(cameraPosition - worldPos);
  float nearDetail = 1.0 - smoothstep(28.0, 120.0, camDist);
  float concreteWeight = smoothstep(0.42, 0.78, baseRough);

  // Triplanar world-space multi-octave concrete/stone mineral grain (zero UV stretch).
  float macroX = pkFbm3(worldPos.zy * 0.55);
  float macroY = pkFbm3(worldPos.xz * 0.55);
  float macroZ = pkFbm3(worldPos.xy * 0.55);
  float macro = macroX * tw.x + macroY * tw.y + macroZ * tw.z;

  float fineX = pkNoise2(worldPos.zy * 4.8 + vec2(11.3, 2.7)) * 0.62 + pkNoise2(worldPos.zy * 13.5) * 0.38;
  float fineY = pkNoise2(worldPos.xz * 4.8 + vec2(11.3, 2.7)) * 0.62 + pkNoise2(worldPos.xz * 13.5) * 0.38;
  float fineZ = pkNoise2(worldPos.xy * 4.8 + vec2(11.3, 2.7)) * 0.62 + pkNoise2(worldPos.xy * 13.5) * 0.38;
  float fine = fineX * tw.x + fineY * tw.y + fineZ * tw.z;

  float grainVal = mix(0.5, macro * 0.60 + fine * 0.40, 0.42 + 0.58 * nearDetail);

  // Subtle 2m panel seams & 4m structural pier expansion joints.
  float seamH = max(pkJointMask1D(worldPos.x, 2.0, 0.045), pkJointMask1D(worldPos.z, 2.0, 0.045)) * 0.55;
  float seamH4 = max(pkJointMask1D(worldPos.x, 4.0, 0.065), pkJointMask1D(worldPos.z, 4.0, 0.065)) * 0.90;
  float horizJoint = max(seamH, seamH4);

  float vertLift = pkJointMask1D(worldPos.y, 2.0, 0.045) * 0.55;
  float vertBay = max(
    pkJointMask1D(worldPos.x, 4.0, 0.065) * tw.z,
    pkJointMask1D(worldPos.z, 4.0, 0.065) * tw.x
  ) * 0.85;
  float sideJoint = max(vertLift, vertBay);

  float joint = (horizJoint * tw.y + sideJoint * (1.0 - tw.y)) * nearDetail * concreteWeight;
  return vec2(grainVal, clamp(joint, 0.0, 1.0));
}

vec3 pkBiomeBodyTint(vec3 baseRgb, float styleCode) {
  if (styleCode < 0.5) return baseRgb;
  if (styleCode < 1.5) return mix(baseRgb, baseRgb * vec3(0.76, 0.90, 1.04), 0.38);
  if (styleCode < 2.5) return mix(baseRgb, baseRgb * vec3(0.80, 0.78, 0.76), 0.28);
  if (styleCode < 3.5) return mix(baseRgb, baseRgb * vec3(0.74, 0.90, 0.92), 0.30);
  return mix(baseRgb, baseRgb * vec3(0.84, 0.94, 0.78), 0.30);
}

vec3 pkEvalTrimColor(
  vec3 bodyBase,
  vec3 cueTint,
  vec4 cueState,
  float cueMask,
  vec3 localPos,
  vec3 worldPos,
  vec3 worldNormal,
  float groundOffsetM,
  float baseRough
) {
  float cueStrength = clamp(cueState.x, 0.0, 1.0);
  float styleCode = cueState.y;
  float wetness = clamp(cueState.z, 0.0, 1.0);
  float heightM = max(cueState.w, 0.2);
  float effCueMask = pkEvalEffectiveCueMask(cueMask, localPos, worldNormal, cueState);

  vec3 body = pkBiomeBodyTint(bodyBase, styleCode);

  // Contact AO measured from the visible ground seam (supportSurfaceY), not underground foundationBottomY.
  // Negative sentinel disables ground contact darkening on elevated horizontal slabs/bars.
  if (groundOffsetM >= -0.05) {
    float distFromBottomM = (localPos.y + 0.5) * heightM;
    float distFromGroundM = distFromBottomM - max(0.0, groundOffsetM);
    float baseAO = mix(0.68, 1.0, smoothstep(0.0, 0.95, distFromGroundM));
    body *= baseAO;
  }

  // Dampen body albedo near water lines without crushing shadowed bases to black.
  body *= mix(1.0, 0.82, wetness * 0.56);

  // Snow and ice have their own luma and relief maps. The warped diagonal
  // strata continue round the corners in world space. Only one broad noise
  // evaluation is needed per fragment, including the near-vertical faces.
  if (uFitting == 5 || uFitting == 6) {
    vec2 uv = pkPlateUv(worldPos, worldNormal);
    vec2 oblique = mat2(.30,-.21,.21,.30) * uv;
    float fines = (texture2D(uDeckColor, uv).g - uDeckParams.y) * uDeckParams.z;
    float drift = (texture2D(uDeckColor, oblique).g - uDeckParams.y) * uDeckParams.z;
    float shear = pkRotFbm3(vec2(worldPos.x * .29 + worldPos.z * .23, worldPos.y * .83));
    float compressed = clamp(fines * 2.5 + drift * 1.65 + .32 * (shear - .5), -.47, .37);
    float crest = (0.5 - localPos.y) * heightM;
    float base = max(0., (localPos.y + .5) * heightM - groundOffsetM);
    float layer = crest + drift * .46 + .38 * (shear - .5);
    float flow = clamp(uPureFlowDim, 0., 1.);
    vec3 powder = vec3(.73,.82,.88) * (1.0 + compressed);
    vec3 blueIce = mix(vec3(.035,.12,.17), vec3(.21,.44,.54), smoothstep(-.32,.36,compressed));
    if (uFitting == 5) {
      // Rounded fall-line ridges, compacted snow at the crown and a cold,
      // damp undercut. A broken blue dye mark replaces the luminous sides.
      vec2 radial = abs(vPkPanel.xy) / max(vec2(.01),vPkPanel.zw);
      float radius = max(max(radial.x, radial.y), (radial.x + radial.y) * .707107);
      float edge = (radius - .73) * min(vPkPanel.z,vPkPanel.w) + fines * .29 + drift * .53;
      float lip = 1.0 - smoothstep(.038,.093 + fwidth(edge),abs(edge));
      float oldSnow = smoothstep(.12,.89,layer + .19 * radius);
      vec3 driftFace = mix(powder, mix(powder * vec3(.48,.67,.8),blueIce,.42),oldSnow);
      driftFace *= mix(.64,1.,smoothstep(.0,.72,base + .17));
      driftFace = mix(driftFace,vec3(.028,.27,.41),.71 * lip * flow);
      return clamp(driftFace,0.,.91);
    }
    // Ice wall. Compressed white seams catch the light over the darker
    // translucent core. Exposed snow accumulates at the top and in cracks.
    float bedding = layer * 2.3 + worldPos.x * .11 - worldPos.z * .08;
    float seam = abs(fract(bedding) - .5);
    float seamSoft = fwidth(bedding);
    float crack = (1.0 - smoothstep(.014,.041 + min(.13,seamSoft),seam))
                * (1.0 - smoothstep(.05,.37,seamSoft));
    float rime = 1.0 - smoothstep(.10,.41,layer);
    float cloud = smoothstep(.15,.56,compressed + shear * .30);
    float white = clamp(.41 * crack + .59 * cloud + .64 * rime,.0,.91);
    vec3 glacier = mix(blueIce * (1.0 - .17 * cloud),powder,white);
    glacier *= mix(.53,1.,smoothstep(.0,.92,base));
    return clamp(mix(glacier,cueTint,.36 * flow * effCueMask),0.,.92);
  }

  // Material family weights derived strictly from baseRough (1 shared WebGL2 program).
  vec2 detail = pkEvalConcreteDetail(worldPos, worldNormal, baseRough);
  float grain = detail.x;
  float joint = detail.y;
  float concreteWeight = smoothstep(0.42, 0.78, baseRough);
  float iceWeight = 1.0 - smoothstep(0.26, 0.34, baseRough);
  float vineWeight = smoothstep(0.935, 0.948, baseRough);
  float ventWeight = smoothstep(0.908, 0.918, baseRough) * (1.0 - smoothstep(0.926, 0.936, baseRough));
  float woodWeight = smoothstep(0.892, 0.898, baseRough) * (1.0 - smoothstep(0.902, 0.908, baseRough));
  float vulcanWeight = smoothstep(1.5, 1.8, styleCode) * (1.0 - smoothstep(2.2, 2.5, styleCode));
  float plainMatWeight = (1.0 - iceWeight) * (1.0 - vineWeight) * (1.0 - ventWeight);

  // World-space multi-octave concrete/stone mineral grain + 2m/4m pier expansion joints.
  body *= mix(1.0, mix(0.89, 1.11, grain), plainMatWeight * (1.0 - woodWeight * 0.65));
  body *= mix(1.0, 0.76, joint * 0.82 * plainMatWeight * (1.0 - woodWeight));

  // Subtle horizontal formwork/ashlar course relief on side faces of concrete/basalt piers.
  float sideCourse = pkJointMask1D(worldPos.y, 0.95, 0.032) * (1.0 - abs(worldNormal.y));
  body *= mix(1.0, 0.84, sideCourse * 0.52 * concreteWeight * plainMatWeight * (1.0 - woodWeight));

  // Subtle weathered cedar timber grain variation on vine arch gantry & anchor beams.
  if (woodWeight > 0.02) {
    float grainStreak = pkFbm3(vec2(worldPos.x * 1.9 + worldPos.z * 1.9, worldPos.y * 8.5));
    float ringFiber = 0.5 + 0.5 * sin(worldPos.y * 14.0 + grainStreak * 5.2 + worldPos.x * 2.1);
    vec3 cedarDark = body * vec3(0.76, 0.72, 0.68);
    vec3 cedarLight = body * vec3(1.18, 1.12, 1.04);
    body = mix(body, mix(cedarDark, cedarLight, grainStreak * 0.68 + ringFiber * 0.32), woodWeight * 0.85);
  }

  // Lift dark volcanic basalt side-face ambient/mineral relief so stacked blocks aren't near-black silhouettes.
  if (vulcanWeight > 0.02 && plainMatWeight > 0.02) {
    float volcFine = pkNoise2(worldPos.xz * 8.4 + vec2(worldPos.y * 6.2, -worldPos.y * 4.7));
    float volcGrain = grain * 0.55 + volcFine * 0.45;
    float sideMask = 1.0 - abs(worldNormal.y);
    body *= mix(1.0, mix(0.88, 1.22, volcGrain), vulcanWeight * plainMatWeight * 0.85);
    body = mix(body, body * 1.28 + vec3(0.032, 0.030, 0.036), sideMask * vulcanWeight * plainMatWeight * 0.62);
  }

  // Procedural helical 3-strand braided bark and fiber albedo on hanging vine ropes.
  if (vineWeight > 0.02) {
    float vineAng = atan(localPos.z, localPos.x);
    float vineY = max(0.0, -localPos.y) * heightM;
    float strandPhase = 1.5 * vineAng - vineY * 4.2;
    float strandCrest = smoothstep(0.14, 0.86, abs(sin(strandPhase)));
    float fiberStreaks = pkNoise2(vec2(vineAng * 6.4 + vineY * 10.2, vineY * 18.0));
    float barkMottle = pkFbm3(vec2(vineAng * 2.4, vineY * 3.4));
    vec3 creviceBark = vec3(0.08, 0.06, 0.032);
    vec3 strandBark = mix(vec3(0.26, 0.19, 0.11), vec3(0.46, 0.35, 0.20), fiberStreaks * 0.72 + barkMottle * 0.28);
    vec3 vineRgb = mix(creviceBark, strandBark, strandCrest);
    float mossFleck = smoothstep(0.20, 0.44, effCueMask) * smoothstep(0.38, 0.86, barkMottle) * clamp(uPureFlowDim, 0.0, 1.0);
    vineRgb = mix(vineRgb, cueTint * 0.68, mossFleck * 0.34);
    body = mix(body, vineRgb, vineWeight);
  }

  // Sculpted charcoal scoria basalt collar with lifted mineral contrast, reserving incandescent glow for throat.
  if (ventWeight > 0.02) {
    float scoriaMacro = pkFbm3(worldPos.xz * 1.45 + vec2(worldPos.y * 1.2, -worldPos.y * 0.9));
    float scoriaPore = pkNoise2(worldPos.xz * 9.6 + vec2(worldPos.y * 7.1, worldPos.y * 5.3));
    vec3 charcoal = mix(vec3(0.085, 0.080, 0.086), vec3(0.20, 0.18, 0.17), scoriaMacro * 0.62 + scoriaPore * 0.38);
    float ashDust = smoothstep(0.62, 0.92, scoriaPore) * smoothstep(0.10, 0.85, worldNormal.y);
    charcoal = mix(charcoal, vec3(0.26, 0.23, 0.21), ashDust * 0.36);

    float throatHeat = smoothstep(0.30, 0.88, effCueMask) * (1.0 - smoothstep(0.45, 0.50, localPos.y));
    float fissure = smoothstep(0.26, 0.78, pkFbm3(worldPos.xz * 2.8 + vec2(uParkourTime * 0.16, -uParkourTime * 0.12)));
    vec3 emberCol = mix(vec3(0.76, 0.24, 0.05), vec3(1.0, 0.68, 0.22), clamp(fissure * 0.75 + 0.25 * throatHeat, 0.0, 1.0));
    body = mix(body, mix(charcoal, emberCol, throatHeat), ventWeight);
  }

  // Organic weathered edge bevel wear along slab/pier arrises (modulated by world-space noise).
  vec3 lp = abs(localPos);
  float ex = max(0.0, 0.5 - lp.x);
  float ey = max(0.0, 0.5 - lp.y);
  float ez = max(0.0, 0.5 - lp.z);
  float dMin1 = min(ex, min(ey, ez));
  float dMax1 = max(ex, max(ey, ez));
  float dMid = ex + ey + ez - dMin1 - dMax1;
  float bevelBand = 1.0 - smoothstep(0.008, 0.062, dMid);
  float chipNoise = pkNoise2(worldPos.xz * 6.5 + vec2(worldPos.y * 5.3, worldPos.y * 2.9));
  float edgeWear = bevelBand * smoothstep(0.24, 0.80, chipNoise) * concreteWeight * plainMatWeight;
  body = mix(body, body * 1.18 + vec3(0.04), edgeWear * 0.68);

  float dimMix = mix(0.42, 1.0, clamp(uPureFlowDim, 0.0, 1.0));

  vec2 plateUv = pkPlateUv(worldPos, worldNormal);
  vec2 patchUv = mat2(0.21, -0.13, 0.13, 0.21) * plateUv;
  vec3 aggregate = texture2D(uDeckColor, plateUv).rgb;
  vec3 broad = texture2D(uDeckColor, patchUv).rgb;
  float lime = dot(broad, vec3(0.213, 0.715, 0.072)) - uDeckParams.y;
  float pores = dot(aggregate, vec3(0.213, 0.715, 0.072)) - uDeckParams.y;
  float weather = concreteWeight * plainMatWeight * (1.0 - woodWeight) * uDeckParams.z;
  // Wide runs of weathered concrete have larger patches of salt staining and
  // darker exposed aggregate beneath the white surface laitance.
  body *= 1.0 + weather * clamp(pores * 3.45 + lime * 3.0, -0.70, 0.58);

  // Markings use physical metres in the frame of the actual slab. Keep
  // their width constant around bends and fade small details at grazing angles.
  vec2 localM = vPkPanel.xy;
  vec2 edgeM = vPkPanel.zw - abs(localM);
  vec2 px = clamp(fwidth(localM), vec2(0.002), vec2(0.32));
  float intact = smoothstep(-0.18, 0.02, pores * uDeckParams.z + 0.14 * (chipNoise - 0.5));
  float scaleFade = 1.0 - smoothstep(0.025, 0.14, max(px.x, px.y));
  vec3 enamel = mix(vec3(0.92, 0.79, 0.52), cueTint, 0.36);
  vec3 graphite = vec3(0.035, 0.048, 0.056);

  if (uFitting == 8) {
    ${PILLAR_FINISH}
  } else if (uFitting == 7) {
    // Slotted galvanized upright, steel bearing plate and individual bolts.
    vec2 faceM = abs(worldNormal.x) > abs(worldNormal.z) ? localM.yx : localM.xy;
    float rise = (.5 - localPos.y) * heightM;
    float footing = (.5 + localPos.y) * heightM - max(0.,groundOffsetM);
    float bolt = length(vec2(abs(faceM.x) - .072, rise - .12));
    float flange = smoothstep(.071,.083,abs(faceM.x));
    body = mix(body * .55, body * 1.35, flange);
    body = mix(body, graphite, 1.0 - smoothstep(.085,.093,rise));
    body = mix(body, enamel, (1.0 - smoothstep(.013,.018,bolt)) * scaleFade);
    body = mix(body, body * vec3(.64,.53,.43), 1.0 - smoothstep(.07,.37,footing));
  } else if (uFitting == 1 && worldNormal.y > 0.78) {
    float lane = abs(localM.x);
    float wide = smoothstep(1.65, 2.15, vPkPanel.z);
    float span = min(1.29, vPkPanel.z - 0.32);
    float footway = 1.0 - smoothstep(span - .045, span + .045, lane);
    // A cool aggregate apron frames a replaceable anti-slip runner. Change
    // the mineral tint between individual pours, including expansion seals.
    vec2 panel = localM / vec2(1.30, 2.40);
    vec2 panelDist = abs(fract(panel) - .5) * vec2(1.30, 2.40);
    float separation = min(panelDist.x, panelDist.y);
    float slabTone = pkHash21(floor(panel));
    float seam = 1.0 - smoothstep(.005, .016 + min(px.x, px.y), separation);
    float fastener = length(panelDist - vec2(.074));
    float washer = 1.0 - smoothstep(.023, .032 + px.x, fastener);
    vec3 apron = body * vec3(.67, .87, 1.02) * (.65 + .52 * slabTone);
    apron *= 1.0 - scaleFade * (.72 * seam + .52 * washer);
    apron += .16 * scaleFade * (1.0 - smoothstep(.010, .015 + px.x, fastener));
    float traffic = 1.0 - smoothstep(0.19, 0.64, lane);
    float oil = clamp(0.53 + lime * 4.2 + pores * 1.1, 0.05, 1.0);
    vec3 rubber = body * mix(vec3(.27, .43, .51), vec3(.52, .64, .69), oil);
    rubber *= 1.0 - .42 * seam * scaleFade - .18 * traffic;
    body = mix(apron, rubber, footway * (.72 + .25 * wide));
    float guide = abs(lane - span);
    float safety = 1.0 - smoothstep(.063, .078 + px.x, guide);
    float measure = abs(fract((localM.y + .5) * .5) - .5);
    float tick = (1.0 - smoothstep(.047, .061 + px.y, measure)) *
      (1.0 - smoothstep(.15, .18 + px.x, abs(lane - span + .16)));
    vec3 paint = mix(vec3(.94, .36, .051), enamel, .18 + .55 * tick);
    body = mix(body, paint, max(safety, tick) * (.52 + .47 * intact) * dimMix * wide);

    // Ribbed steel sill, captive screws and paired painted sidelines.
    float margin = min(edgeM.x, edgeM.y);
    float sill = 1.0 - smoothstep(0.155 - px.x, 0.155 + px.x, margin);
    float jointGap = 1.0 - smoothstep(0.004, 0.018 + px.x, abs(margin - 0.165));
    float slot = 1.0 - smoothstep(0.006, 0.018 + px.x, abs(edgeM.x - 0.095));
    float spacer = abs(fract(localM.y / 0.80) - 0.5) * 0.80;
    float bolt = length(vec2(edgeM.x - 0.095, spacer));
    vec3 sillColor = mix(graphite, vec3(0.145, 0.185, 0.196), 0.76 + pores);
    sillColor *= 1.0 - 0.68 * slot * scaleFade;
    sillColor += vec3(0.34) * (1.0 - smoothstep(0.017, 0.034 + px.x, bolt)) * scaleFade;
    body = mix(body, sillColor, sill);
    body *= 1.0 - 0.72 * jointGap * scaleFade;
    float lineA = 1.0 - smoothstep(0.037, 0.047 + px.x, abs(edgeM.x - 0.31));
    float lineB = 1.0 - smoothstep(0.008, 0.015 + px.x, abs(edgeM.x - 0.41));
    float rib = abs(fract(localM.y * 0.5) - 0.5);
    float dash = (1.0 - smoothstep(0.055, 0.07 + px.y, rib)) *
                 (1.0 - smoothstep(0.10, 0.115 + px.x, abs(edgeM.x - 0.45)));
    float edgePaint = max(max(lineA, lineB * scaleFade), dash);
    body = mix(body, enamel, edgePaint * (0.42 + 0.55 * intact) * dimMix * (1.0 - sill));

    // A double chevron every 6 m follows the long axis of each running lane.
    // Leave the centre scuffed where feet land and hide paint in Pure Flow.
    float stripe = abs(fract((localM.y - lane * 0.56) / 6.0 + 0.5) - 0.5) * 6.0;
    float chevron = (1.0 - smoothstep(0.046, 0.070 + px.y, abs(stripe - 0.16))) *
      (1.0 - smoothstep(0.39, 0.45 + px.x, lane)) * smoothstep(0.46, 0.70, margin);
    float path = 1.0 - smoothstep(0.16, 0.60, abs(lane - 0.42));
    body *= 1.0 - 0.22 * path * (0.48 + grain);
    body = mix(body, vec3(0.76, 0.82, 0.75), chevron * (.44 + .44 * intact) * uPureFlowDim);
  } else if (uFitting == 1 && abs(worldNormal.y) < .38) {
    // Zinc rail, bolted splice plates and alternating reflective corner tape.
    // Measure relief in the authored frame, including slabs that face uphill.
    bool endFace = abs(localPos.z) > abs(localPos.x);
    float along = endFace ? localM.x : localM.y;
    float edge = endFace ? edgeM.x : edgeM.y;
    float pitch = abs(fract(along / 1.8 + .5) - .5) * 1.8;
    float tape = (1.0 - smoothstep(.52, .60, edge)) * smoothstep(.04, .09, localPos.y);
    float slash = smoothstep(.45, .55, fract((along - .28 * localPos.y) / .34));
    float splice = (1.0 - smoothstep(.071, .092, pitch)) * smoothstep(-.36, -.30, localPos.y);
    float flange = smoothstep(-.35, -.30, localPos.y) - smoothstep(-.20, -.15, localPos.y);
    vec3 steel = mix(graphite, vec3(.25,.32,.34), .26 + .37 * flange + .27 * splice + pores);
    body = mix(steel, body, .13 + .6 * smoothstep(.035, .095, localPos.y));
    body = mix(body, mix(graphite, enamel, slash), tape * intact * .91);
    body = mix(body, steel, splice * .75);
    float bolt = length(vec2(pitch, .45 * abs(localPos.y - .18)));
    body += .37 * scaleFade * (1.0 - smoothstep(.02,.036,bolt));
  } else if (uFitting == 2) {
    // Painted collars and a knurled, worn grip on either end of a rail.
    float collar = 1.0 - smoothstep(0.042, 0.057 + px.x, abs(edgeM.x - 0.25));
    float rings = 1.0 - smoothstep(0.035, 0.050 + px.x, abs(edgeM.x - 0.38));
    float grip = 1.0 - smoothstep(0.17, 0.21 + px.x, abs(edgeM.x - 0.74));
    body = mix(body, graphite * (1.0 + grain), grip);
    body = mix(body, mix(enamel, vec3(0.93), rings), max(rings, collar) * 0.92);
    effCueMask *= 1.0 - max(grip, max(collar, rings)) * 0.9;
  } else if (uFitting == 3 || uFitting == 4) {
    // Recessed rubber corners, chipped warning bands and treaded takeoff pads.
    float underLip = (0.5 - localPos.y) * heightM;
    float band = 1.0 - smoothstep(0.11, 0.16, abs(underLip - 0.35));
    float stripe = abs(fract((localM.x + underLip) * 2.6) - 0.5);
    float hatch = smoothstep(0.24 - px.x, 0.24 + px.x, stripe);
    float endCap = 1.0 - smoothstep(0.08, 0.14, edgeM.x);
    body = mix(body, mix(graphite, enamel, hatch), band * intact * dimMix * (1.0 - endCap));
    body = mix(body, graphite, endCap * 0.75);
    if (uFitting == 4 && worldNormal.y > 0.75) {
      ${SPRING_SURFACE}
    }
  }
  float trimWeight = clamp(effCueMask * (0.38 + 0.56 * cueStrength) * dimMix, 0.0, 0.92);
  trimWeight *= (1.0 - ventWeight) * mix(1.0, 0.20, vineWeight);

  // Subtle style-specific patina modulation on the trim strip (world-space phase).
  float shimmer = 0.94 + 0.06 * sin(uParkourTime * 2.1 + worldPos.x * 1.4 + worldPos.z * 1.4);
  vec3 naturalEdge = cueTint;
  if (styleCode > 1.5 && styleCode < 2.5) {
    // Amber rim gets gentle volcanic warmth breathing.
    naturalEdge = mix(cueTint, vec3(0.95, 0.58, 0.22), 0.22 * shimmer);
  } else if (styleCode > 0.5 && styleCode < 1.5) {
    // Glacier sheen shifts toward crisp saturated glacier cyan (readable against snow).
    naturalEdge = mix(cueTint, vec3(0.10, 0.72, 0.88), 0.24 * shimmer);
  } else if (styleCode > 2.5 && styleCode < 3.5) {
    // Sea-foam edge shimmer.
    naturalEdge = mix(cueTint, vec3(0.22, 0.86, 0.80), 0.24 * shimmer);
  }

  return clamp(mix(body, naturalEdge, trimWeight), 0.0, 1.0);
}

float pkEvalRoughness(float baseRough, vec4 cueState, float cueMask, vec3 localPos, vec3 worldPos, vec3 worldNormal) {
  float styleCode = cueState.y;
  float wetness = clamp(cueState.z, 0.0, 1.0);
  float heightM = max(cueState.w, 0.2);
  float effCueMask = pkEvalEffectiveCueMask(cueMask, localPos, worldNormal, cueState);
  vec2 detail = pkEvalConcreteDetail(worldPos, worldNormal, baseRough);
  float iceWeight = 1.0 - smoothstep(0.26, 0.34, baseRough);
  float vineWeight = smoothstep(0.935, 0.948, baseRough);
  float ventWeight = smoothstep(0.908, 0.918, baseRough) * (1.0 - smoothstep(0.926, 0.936, baseRough));
  float vulcanWeight = smoothstep(1.5, 1.8, styleCode) * (1.0 - smoothstep(2.2, 2.5, styleCode));
  float plainMatWeight = (1.0 - iceWeight) * (1.0 - vineWeight) * (1.0 - ventWeight);

  float r = baseRough + ((detail.x - 0.5) * 0.14 + detail.y * 0.08) * plainMatWeight;
  if (vulcanWeight > 0.02 && plainMatWeight > 0.02) {
    // Slightly crisper basalt mineral sheen lets side skylight carve stacked stepping blocks.
    r += ((detail.x - 0.5) * 0.18 - 0.10) * vulcanWeight * plainMatWeight;
  }
  if (iceWeight > 0.02) {
    float frostMicro = pkRotFbm3(worldPos.xz * 2.2 + worldPos.xy * 1.5);
    r += (smoothstep(0.46, 0.82, frostMicro) * 0.20) * iceWeight;
  }
  if (vineWeight > 0.02) {
    float vineAng = atan(localPos.z, localPos.x);
    float vineY = max(0.0, -localPos.y) * heightM;
    float strandCrest = smoothstep(0.10, 0.90, abs(sin(1.5 * vineAng - vineY * 4.2)));
    float fiberStreaks = pkNoise2(vec2(vineAng * 5.2 + vineY * 8.4, vineY * 14.5));
    float vineRough = mix(0.98, mix(0.76, 0.90, fiberStreaks), strandCrest);
    r = mix(r, vineRough, vineWeight);
  }
  if (ventWeight > 0.02) {
    float scoriaMacro = pkFbm3(worldPos.xz * 1.45 + vec2(worldPos.y * 1.2, -worldPos.y * 0.9));
    float scoriaPore = pkNoise2(worldPos.xz * 9.6 + vec2(worldPos.y * 7.1, worldPos.y * 5.3));
    float scoriaRough = mix(0.58, 0.96, scoriaMacro * 0.52 + scoriaPore * 0.48);
    float throatHeat = smoothstep(0.30, 0.88, effCueMask) * (1.0 - smoothstep(0.45, 0.50, localPos.y));
    r = mix(r, mix(scoriaRough, 0.54, throatHeat * 0.55), ventWeight);
  }
  if (worldNormal.y > 0.78 && plainMatWeight > 0.5 && effCueMask > 0.15 && effCueMask < 0.35) {
    float laneD = abs(abs(localPos.x) - 0.10);
    r -= exp(-laneD * laneD * 95.0) * 0.12;
  }
  r = mix(r, max(0.18, r * 0.48), wetness * 0.72);
  if (effCueMask > 0.05 && ventWeight < 0.5 && vineWeight < 0.5) {
    if (styleCode < 0.5) {
      // Matte mineral oxide chalk edge lip.
      r = mix(r, 0.90, clamp(effCueMask * 0.75, 0.0, 1.0));
    } else if (styleCode < 1.5) {
      // Glacier ice sheen stays crisp and glossy.
      r = mix(r, 0.20, clamp(effCueMask * 0.70, 0.0, 1.0));
    } else if (styleCode > 2.5 && styleCode < 3.5) {
      // Sea-foam cushion lip.
      r = mix(r, 0.34, clamp(effCueMask * 0.55, 0.0, 1.0));
    }
  }
  if (uFitting == 8 && worldNormal.y > .76) {
    float rim = pkPillarProfile(localPos).x;
    r = mix(.37 + detail.x * .13, r, smoothstep(.11, .13, rim));
  }
  return clamp(r, 0.08, 1.0);
}

vec3 pkEvalCueEmissive(
  vec3 baseEmissive,
  vec3 cueTint,
  vec4 cueState,
  float cueMask,
  vec3 localPos,
  float baseRough,
  vec3 worldPos
) {
  float mask = clamp(cueMask, 0.0, 1.0);
  float strength = clamp(cueState.x, 0.0, 1.0);
  float flowDim = clamp(uPureFlowDim, 0.0, 1.0);
  if (uFitting == 4) {
    float stroke = smoothstep(.009,.115,vPkTravelM);
    vec3 lens = mix(cueTint,vec3(1.0,.96,.73),stroke);
    return baseEmissive * lens * mask * flowDim * (.74 + 1.27 * stroke);
  }
  if (uFitting == 8) {
    // Each living boot contact lights the nearest length of the instrument strip.
    vec3 deltaL = worldPos - uContactOccluders[0].xyz;
    vec3 deltaR = worldPos - uContactOccluders[1].xyz;
    float loadL = (1.0 - smoothstep(.05, 4.2, dot(deltaL,deltaL))) * uContactFade[0];
    float loadR = (1.0 - smoothstep(.05, 4.2, dot(deltaR,deltaR))) * uContactFade[1];
    float activeLoad = max(loadL,loadR);
    return baseEmissive * mix(cueTint,vec3(1.0,.93,.71),activeLoad) * mask
      * (.62 + .38 * max(activeLoad,strength)) * flowDim;
  }
  if (mask <= 0.01 || strength <= 0.01 || flowDim <= 0.01) {
    return vec3(0.0);
  }
  float ventWeight = smoothstep(0.908, 0.918, baseRough) * (1.0 - smoothstep(0.926, 0.936, baseRough));
  if (ventWeight > 0.02) {
    float throatMask = smoothstep(0.32, 0.80, mask) * (1.0 - smoothstep(0.45, 0.50, localPos.y));
    float fissure = 0.74 + 0.26 * pkFbm3(worldPos.xz * 2.8 + vec2(uParkourTime * 0.16, -uParkourTime * 0.12));
    float throatPulse = 0.84 + 0.16 * (0.5 + 0.5 * sin(uParkourTime * 2.8 + localPos.x * 4.5));
    float ventGlow = throatMask * strength * flowDim * fissure * throatPulse;
    return baseEmissive * mix(cueTint, vec3(1.0, 0.58, 0.18), 0.55) * mix(1.0, ventGlow / max(mask * strength * flowDim, 1e-4), ventWeight) * mask * strength * flowDim;
  }
  float styleCode = cueState.y;
  float stylePulse = 0.88;
  if (styleCode > 1.5 && styleCode < 2.5) {
    stylePulse = 0.82 + 0.16 * (0.5 + 0.5 * sin(uParkourTime * 2.6 + localPos.x * 3.5));
  } else if (styleCode > 2.5 && styleCode < 3.5) {
    stylePulse = 0.80 + 0.18 * (0.5 + 0.5 * sin(uParkourTime * 3.0 + localPos.z * 4.0));
  } else if (styleCode > 0.5 && styleCode < 1.5) {
    stylePulse = 0.84 + 0.12 * (0.5 + 0.5 * sin(uParkourTime * 1.4 + localPos.x * 5.0));
  }
  // Single Pure Flow dim multiply via uPureFlowDim (material.emissiveIntensity stays fixed <= 0.45).
  float weight = clamp(mask * strength * flowDim * stylePulse, 0.0, 1.0);
  return baseEmissive * cueTint * weight;
}
`;

export const PARKOUR_THERMAL_PLUME_VERT = /* glsl */ `
attribute vec4 aPlumeMeta;
attribute float aPlumePart;
uniform float uParkourTime;
varying vec2 vPlumeUv;
varying vec4 vPlumeMeta;
varying vec3 vPlumeViewNormal;
varying vec3 vPlumeViewDir;
varying float vPlumePart;

void main() {
  vPlumeUv = uv;
  vPlumeMeta = aPlumeMeta;
  vPlumePart = aPlumePart;
  vec3 pos = position;
  float phase = aPlumeMeta.x;
  float sway = aPlumeMeta.y;
  float rise = smoothstep(0.0, 1.0, uv.y);
  float breath = 1.0 + 0.08 * sin(uv.y * 6.0 - uParkourTime * 2.4 + phase) * rise;
  pos.x *= breath;
  pos.z *= breath;
  pos.x += sin(uv.y * 5.2 - uParkourTime * 2.1 + phase) * sway * rise;
  pos.z += cos(uv.y * 4.4 - uParkourTime * 1.7 + phase * 1.3) * sway * rise;

  mat4 mvInst = modelViewMatrix * instanceMatrix;
  vec4 mvPos = mvInst * vec4(pos, 1.0);
  vec3 c0 = mvInst[0].xyz;
  vec3 c1 = mvInst[1].xyz;
  vec3 c2 = mvInst[2].xyz;
  vec3 invN = vec3(
    normal.x / max(dot(c0, c0), 1e-6),
    normal.y / max(dot(c1, c1), 1e-6),
    normal.z / max(dot(c2, c2), 1e-6)
  );
  vPlumeViewNormal = normalize(c0 * invN.x + c1 * invN.y + c2 * invN.z + vec3(0.0, 1e-6, 0.0));
  vPlumeViewDir = normalize(-mvPos.xyz + vec3(0.0, 0.0, 1e-6));
  gl_Position = projectionMatrix * mvPos;
}
`;

export const PARKOUR_THERMAL_PLUME_FRAG = /* glsl */ `
uniform float uPureFlowDim;
uniform float uParkourTime;
varying vec2 vPlumeUv;
varying vec4 vPlumeMeta;
varying vec3 vPlumeViewNormal;
varying vec3 vPlumeViewDir;
varying float vPlumePart;

float tpHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float tpNoise2(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = tpHash21(cell);
  float b = tpHash21(cell + vec2(1.0, 0.0));
  float c = tpHash21(cell + vec2(0.0, 1.0));
  float d = tpHash21(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  float phase = vPlumeMeta.x;
  float heatStrength = clamp(vPlumeMeta.z, 0.0, 1.0);
  float flowDim = clamp(uPureFlowDim, 0.0, 1.0);
  float dimGain = mix(0.28, 1.0, flowDim);

  float rise = clamp(vPlumeUv.y, 0.0, 1.0);
  vec3 N = normalize(vPlumeViewNormal + vec3(0.0, 1e-6, 0.0));
  vec3 V = normalize(vPlumeViewDir + vec3(0.0, 0.0, 1e-6));
  float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);

  // Soft Fresnel edge roll-off on outer shell + horizontal edge fade on crossed inner fins.
  float shellFade = pow(ndotv, 1.6);
  float finEdgeX = smoothstep(0.0, 0.28, vPlumeUv.x) * (1.0 - smoothstep(0.72, 1.0, vPlumeUv.x));
  float finFade = finEdgeX * smoothstep(0.05, 0.36, ndotv);
  float edgeFade = mix(shellFade, finFade, clamp(vPlumePart, 0.0, 1.0));

  float fadeBottom = smoothstep(0.0, 0.16, rise);
  float fadeTop = 1.0 - smoothstep(0.46, 1.0, rise);

  // Periodic cylindrical coordinates eliminate vertical UV seam on the outer shell.
  float ang = vPlumeUv.x * 6.2831853;
  vec2 ringCoord = vec2(cos(ang), sin(ang));
  float n1 = tpNoise2(ringCoord * 1.6 + vec2(phase, rise * 2.8 - uParkourTime * 1.15));
  float n2 = tpNoise2(ringCoord * 3.2 - vec2(phase * 0.7, rise * 5.4 - uParkourTime * 2.05));
  float n3 = tpNoise2(ringCoord * 6.1 + vec2(phase * 1.3, rise * 9.2 - uParkourTime * 3.20));
  float wisp = smoothstep(0.18, 0.90, n1 * 0.48 + n2 * 0.34 + n3 * 0.18);

  // Layered rising ember wisps and sparse spark flecks near the volcanic throat.
  float emberField = tpNoise2(ringCoord * 5.2 + vec2(phase * 2.1, rise * 7.6 - uParkourTime * 3.55));
  float emberWisp = smoothstep(0.54, 0.88, emberField) * (1.0 - smoothstep(0.18, 0.84, rise));
  float sparkNoise = tpNoise2(ringCoord * 11.5 - vec2(phase * 1.7, rise * 14.0 - uParkourTime * 4.8));
  float sparkFleck = smoothstep(0.84, 0.96, sparkNoise) * (1.0 - smoothstep(0.12, 0.72, rise));

  // Soft caldera base glow hugging the lower fumarole mouth.
  float baseGlow = exp(-rise * 5.0) * fadeBottom;

  vec3 baseEmber = vec3(0.54, 0.24, 0.08);
  vec3 hotCore = vec3(0.62, 0.36, 0.12);
  vec3 warmSteam = vec3(0.40, 0.36, 0.34);
  vec3 col = mix(baseEmber, warmSteam, smoothstep(0.10, 0.68, rise));
  col = mix(col, hotCore, clamp(emberWisp * 0.55 + baseGlow * 0.45 + sparkFleck * 0.85, 0.0, 0.9));

  float flicker = 0.84 + 0.16 * sin(uParkourTime * 4.2 + phase * 3.0);
  col = clamp(col * flicker * mix(0.55, 1.0, flowDim), vec3(0.0), vec3(0.58));

  float bodyDensity = (0.28 + 0.72 * wisp) * 0.54 + emberWisp * 0.24 + sparkFleck * 0.28 + baseGlow * 0.30;
  float alpha = clamp(fadeBottom * fadeTop * edgeFade * bodyDensity * heatStrength * dimGain, 0.0, 0.68);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}
`;

const appliedMaterials = new WeakMap<THREE.Material, true>();

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const _tmpColorA = new THREE.Color();
const _tmpColorB = new THREE.Color();

/**
 * Blend a biome-authentic diegetic palette color with the piece's authored
 * cueColorHex so Runner's Vision remains readable yet naturally grounded.
 */
export function resolveDiegeticCue(
  piece: ResolvedParkourPiece,
  biomeFallback?: TerrainBiomeId,
): ParkourDiegeticCue {
  const biomeId = piece.biomeTag ?? biomeFallback ?? 'aurelia_mesa';
  const palette = BIOME_PALETTES[biomeId] ?? BIOME_PALETTES.aurelia_mesa;

  let style: ParkourCueStyleId = palette.style;
  let cueStrength = 0.72;
  let tintBlend = 0.34;

  switch (piece.kind) {
    case 'ice_wall':
      style = 'glacier-sheen';
      cueStrength = 0.78;
      tintBlend = 0.30;
      break;
    case 'snow_cushion':
      style = 'glacier-sheen';
      cueStrength = 0.80;
      tintBlend = 0.20;
      break;
    case 'thermal_vent':
      style = 'amber-rim';
      cueStrength = 0.92;
      tintBlend = 0.42;
      break;
    case 'hex_pillar':
      style = piece.biomeTag === 'aurora_fjord' ? 'glacier-sheen' : 'amber-rim';
      cueStrength = 0.74;
      tintBlend = 0.30;
      break;
    case 'springboard':
      style = 'foam';
      cueStrength = 0.88;
      tintBlend = 0.38;
      break;
    case 'vine_anchor':
      style = 'lichen';
      cueStrength = 0.82;
      tintBlend = 0.36;
      break;
    case 'vault_rail':
      style = palette.style === 'glacier-sheen' ? 'glacier-sheen' : 'chalk';
      cueStrength = 0.84;
      tintBlend = 0.38;
      break;
    case 'vault_block':
      cueStrength = 0.82;
      tintBlend = 0.36;
      break;
    case 'ledge':
      cueStrength = 0.80;
      tintBlend = 0.34;
      break;
    case 'chimney_pair':
      cueStrength = 0.76;
      tintBlend = 0.30;
      break;
    case 'wall':
    default:
      cueStrength = 0.72;
      tintBlend = 0.28;
      break;
  }

  _tmpColorA.set(
    piece.kind === 'snow_cushion'
      ? '#18a8d1'
      : piece.kind === 'ice_wall'
        ? '#1eb9d9'
        : palette.cueHex
  );
  if (typeof piece.cueColorHex === 'string' && piece.cueColorHex.length >= 4) {
    try {
      _tmpColorB.set(piece.cueColorHex);
      _tmpColorA.lerp(_tmpColorB, tintBlend);
    } catch {
      // Ignore invalid hex strings and preserve biome palette color.
    }
  }

  // Clamp peak luminance slightly so even strong cues stay organic and diegetic.
  const maxC = Math.max(_tmpColorA.r, _tmpColorA.g, _tmpColorA.b);
  if (maxC > 0.90) {
    const scale = 0.90 / maxC;
    _tmpColorA.r *= scale;
    _tmpColorA.g *= scale;
    _tmpColorA.b *= scale;
  }

  const waterDelta = piece.waterY > -500 ? piece.supportSurfaceY - piece.waterY : 99;
  const waterWet = waterDelta <= 0.1 ? 0.95 : waterDelta < 2.6 ? 1.0 - waterDelta / 2.6 : 0.0;
  const wetness = clamp01(Math.max(palette.baseWetness, waterWet * 0.9));

  return {
    style,
    styleCode: CUE_STYLE_CODE[style],
    colorHex: `#${_tmpColorA.getHexString()}`,
    cueStrength: clamp01(cueStrength),
    wetness,
  };
}

/**
 * Inject the shared diegetic Runner's Vision shader patch onto a parkour PBR material.
 * All materials share {@link PARKOUR_PROGRAM_CACHE_KEY} so Three.js compiles 1 program.
 */
function applyParkourShaderPatch(
  mat: THREE.MeshStandardMaterial,
  sharedUniforms: ParkourCueUniforms,
  fitting: number,
): void {
  if (appliedMaterials.has(mat)) return;
  appliedMaterials.set(mat, true);

  mat.customProgramCacheKey = () => PARKOUR_PROGRAM_CACHE_KEY;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPureFlowDim = sharedUniforms.uPureFlowDim;
    shader.uniforms.uParkourTime = sharedUniforms.uParkourTime;
    shader.uniforms.uPierWater = sharedUniforms.uPierWater;
    shader.uniforms.uPierHaze = sharedUniforms.uPierHaze;
    shader.uniforms.uFitting = { value: fitting };
    // Reuse the material samplers and shader program for natural surfaces.
    const scan = fitting === FITTING.snow || fitting === FITTING.ice
      ? sharedUniforms.frostScan
      : sharedUniforms.deckScan;
    if (scan) {
      shader.uniforms.uDeckColor = scan.diffuse;
      shader.uniforms.uDeckNormal = scan.normal;
      shader.uniforms.uDeckParams = scan.params;
    }
    shader.uniforms.uContactOccluders = sharedUniforms.uContactOccluders;
    shader.uniforms.uContactFade = sharedUniforms.uContactFade;
    shader.uniforms.uBootAxis = sharedUniforms.uBootAxis;
    shader.uniforms.uNearSunShadowMap = sharedUniforms.uNearSunShadowMap;
    shader.uniforms.uNearSunShadowMatrix = sharedUniforms.uNearSunShadowMatrix;
    shader.uniforms.uHasNearSunShadow = sharedUniforms.uHasNearSunShadow;
    shader.uniforms.uNearShadowRadius = sharedUniforms.uNearShadowRadius;
    shader.uniforms.uNearShadowCenter = sharedUniforms.uNearShadowCenter;
    shader.uniforms.uShadowTapCount = sharedUniforms.uShadowTapCount;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PARKOUR_CUE_VERTEX_PARS}`)
      .replace('#include <color_vertex>', `#include <color_vertex>\n${PARKOUR_CUE_VERTEX_BODY}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += pkTailOffset;')
      .replace(
        '#include <project_vertex>',
        /* glsl */ `#include <project_vertex>\nif (abs(projectionMatrix[2][3]) > 0.5 && gl_Position.z < -0.05 && abs(gl_Position.w) < 0.004) { gl_Position.w = gl_Position.w >= 0.0 ? 0.004 : -0.004; }`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${PARKOUR_NEAR_SHADOW_AND_AO_PARS}\n${PARKOUR_CUE_FRAGMENT_PARS}`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `diffuseColor.rgb = pkEvalTrimColor(diffuseColor.rgb, vPkInstColor, vPkCueState, vPkCueMask, vPkLocalPos, vPkWorldPos, vPkWorldNormal, vPkGroundOffsetM, roughness);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        normal = normalize(normal + mat3(viewMatrix) * pkPlateRelief() * (uDeckParams.z *
          (uFitting == 6 ? .39 : (uFitting == 5 ? .78 :
          .46 * smoothstep(0.42,0.78,roughness) * (1.0 - smoothstep(0.88,0.90,roughness))))));`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>\nroughnessFactor = pkEvalRoughness(roughnessFactor, vPkCueState, vPkCueMask, vPkLocalPos, vPkWorldPos, vPkWorldNormal);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>\ntotalEmissiveRadiance = pkEvalCueEmissive(totalEmissiveRadiance, vPkInstColor, vPkCueState, pkEvalEffectiveCueMask(vPkCueMask, vPkLocalPos, vPkWorldNormal, vPkCueState), vPkLocalPos, roughness, vPkWorldPos);`,
      )
      .replace(
        '#include <lights_fragment_begin>',
        /* glsl */ `#include <lights_fragment_begin>\nfloat pkNearSunVis = pkEvalNearSunShadow(vPkWorldPos, vPkWorldNormal);\nreflectedLight.directDiffuse *= mix(0.20, 1.0, pkNearSunVis);\nreflectedLight.directSpecular *= pkNearSunVis;`,
      )
      .replace(
        '#include <aomap_fragment>',
        /* glsl */ `#include <aomap_fragment>
        // A planted shoe blocks the wet deck's sky reflection too. Only
        // attenuate direct light where the near sun map left it visible.
        float pkSoleVis;
        float pkContact = aoEvalContactOccluders(vPkWorldPos, vPkWorldNormal, pkSoleVis);
        float pkDirect = 1.0 - pkNearSunVis * (0.39 * (1.0 - pkContact) + 0.44 * (1.0 - pkSoleVis));
        reflectedLight.indirectDiffuse *= mix(0.09, 1.0, pkContact);
        reflectedLight.indirectSpecular *= mix(0.15, 1.0, pkContact);
        reflectedLight.directDiffuse *= pkDirect;
        reflectedLight.directSpecular *= pkDirect;`,
      )
      .replace(
        '#include <opaque_fragment>',
        'outgoingLight = pkPierColor(outgoingLight);\n#include <opaque_fragment>',
      );
  };
  mat.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Minimal non-indexed unit archetype GeometryBuilder (exact [-0.5, +0.5] bounds)
// ---------------------------------------------------------------------------

type Vec3Tuple = readonly [number, number, number];

class UnitGeometryBuilder {
  private readonly pos: number[] = [];
  private readonly norm: number[] = [];
  private readonly uv: number[] = [];
  private readonly cue: number[] = [];

  /**
   * Append a CCW outward triangle. If `expectedNormal` is provided, winding
   * is auto-corrected to guarantee positive outward dot product.
   */
  public tri(
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    uvA: readonly [number, number],
    uvB: readonly [number, number],
    uvC: readonly [number, number],
    cueMask: number,
    expectedNormal?: Vec3Tuple,
  ): void {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];

    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return;
    nx /= len;
    ny /= len;
    nz /= len;

    let p1 = a;
    let p2 = b;
    let p3 = c;
    let t1 = uvA;
    let t2 = uvB;
    let t3 = uvC;

    if (expectedNormal) {
      const dot = nx * expectedNormal[0] + ny * expectedNormal[1] + nz * expectedNormal[2];
      if (dot < 0) {
        p2 = c;
        p3 = b;
        t2 = uvC;
        t3 = uvB;
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }

    this.pos.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]);
    this.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.uv.push(t1[0], t1[1], t2[0], t2[1], t3[0], t3[1]);
    this.cue.push(cueMask, cueMask, cueMask);
  }

  public quad(
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    d: Vec3Tuple,
    cueMask: number,
    expectedNormal?: Vec3Tuple,
    u0 = 0,
    v0 = 0,
    u1 = 1,
    v1 = 1,
  ): void {
    this.tri(a, b, c, [u0, v0], [u1, v0], [u1, v1], cueMask, expectedNormal);
    this.tri(a, c, d, [u0, v0], [u1, v1], [u0, v1], cueMask, expectedNormal);
  }

  /** Axis-aligned box with independent per-face Runner's Vision cue masks. */
  public box(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    maskSideX: number,
    maskSideZ: number,
    maskTop: number,
    maskBottom = 0,
    skipBottom = false,
    skipTop = false,
  ): void {
    if (!skipTop) {
      this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], maskTop, [0, 1, 0]);
    }
    if (!skipBottom) {
      this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], maskBottom, [0, -1, 0]);
    }
    // +Z front
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], maskSideZ, [0, 0, 1]);
    // -Z back
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], maskSideZ, [0, 0, -1]);
    // +X right
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], maskSideX, [1, 0, 0]);
    // -X left
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], maskSideX, [-1, 0, 0]);
  }

  /** Connected convex prism band connecting bottom ring `y0` to top ring `y1`. */
  public ringBand(
    ringBot: readonly (readonly [number, number])[],
    y0: number,
    ringTop: readonly (readonly [number, number])[],
    y1: number,
    cueMask: number,
  ): void {
    const n = ringBot.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a: Vec3Tuple = [ringBot[i][0], y0, ringBot[i][1]];
      const b: Vec3Tuple = [ringBot[j][0], y0, ringBot[j][1]];
      const c: Vec3Tuple = [ringTop[j][0], y1, ringTop[j][1]];
      const d: Vec3Tuple = [ringTop[i][0], y1, ringTop[i][1]];
      const mx = (a[0] + b[0] + c[0] + d[0]) * 0.25;
      const mz = (a[2] + b[2] + c[2] + d[2]) * 0.25;
      this.quad(a, b, c, d, cueMask, [mx, 0, mz], i / n, 0, (i + 1) / n, 1);
    }
  }

  public capRing(
    ring: readonly (readonly [number, number])[],
    y: number,
    upward: boolean,
    cueMask: number,
  ): void {
    const n = ring.length;
    if (n < 3) return;
    const ny = upward ? 1 : -1;
    // Fan from perimeter ring[0] instead of [0, y, 0] so spawned players at deck
    // centers cannot place a giant cap vertex directly on the camera w = 0 plane.
    const p0: Vec3Tuple = [ring[0][0], y, ring[0][1]];
    const uv0: readonly [number, number] = [ring[0][0] + 0.5, ring[0][1] + 0.5];
    for (let i = 1; i < n - 1; i++) {
      const i1 = upward ? i + 1 : i;
      const i2 = upward ? i : i + 1;
      const p1: Vec3Tuple = [ring[i1][0], y, ring[i1][1]];
      const p2: Vec3Tuple = [ring[i2][0], y, ring[i2][1]];
      this.tri(
        p0,
        p1,
        p2,
        uv0,
        [ring[i1][0] + 0.5, ring[i1][1] + 0.5],
        [ring[i2][0] + 0.5, ring[i2][1] + 0.5],
        cueMask,
        [0, ny, 0],
      );
    }
  }

  public build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aCueMask', new THREE.Float32BufferAttribute(this.cue, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

function makeHexRing(radiusX: number, radiusZ: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3;
    pts.push([Math.cos(angle) * radiusX, Math.sin(angle) * radiusZ]);
  }
  return pts;
}

function makeOctRing(rx: number, rz: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4 + Math.PI / 8;
    const cx = Math.cos(angle);
    const sz = Math.sin(angle);
    // Normalize octagonal vertices so max |cos| reaches 1.0 -> exact [-0.5, +0.5].
    const invMax = 1 / Math.cos(Math.PI / 8);
    pts.push([cx * invMax * rx, sz * invMax * rz]);
  }
  return pts;
}

/**
 * Build a crisp sculpted unit archetype geometry strictly bounded to
 * `y ∈ [-0.5, +0.5]` and `x,z ∈ [-0.5, +0.5]` with baked `aCueMask` trim bands.
 */
function buildArchetypeGeometry(kind: ParkourPieceKind): THREE.BufferGeometry {
  const b = new UnitGeometryBuilder();

  switch (kind) {
    case 'wall': {
      // Foundation plinth + mid wall + upper cue shell (side cue trimmed to 0.18–0.24m below deckY in world meters)
      b.box(-0.5, 0.5, -0.5, -0.34, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.5, 0.5, -0.34, 0.28, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.28, 0.5, -0.5, 0.5, 2.0 + 1.0, 2.0 + 0.85, 0.30, 0.0, true, false);
      break;
    }
    case 'vault_block': {
      // Solid grounded pedestal with recessed mid waist and world-meter top vault grab lip (0.18–0.24m below deckY)
      b.box(-0.5, 0.5, -0.5, -0.30, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.48, 0.48, -0.30, 0.30, -0.48, 0.48, 0.0, 0.0, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.30, 0.5, -0.5, 0.5, 2.0 + 0.72, 2.0 + 1.0, 0.22, 0.0, true, false);
      break;
    }
    case 'vault_rail': {
      // Sleek octagonal horizontal bar (elevated; scaled exactly to piece.obb height)
      const prof: [number, number][] = [
        [-0.36, -0.5],
        [0.36, -0.5],
        [0.5, -0.22],
        [0.5, 0.22],
        [0.36, 0.5],
        [-0.36, 0.5],
        [-0.5, 0.22],
        [-0.5, -0.22],
      ];
      // Extrude along X from -0.5 to +0.5
      for (let i = 0; i < prof.length; i++) {
        const j = (i + 1) % prof.length;
        const yA = prof[i][1];
        const zA = prof[i][0];
        const yB = prof[j][1];
        const zB = prof[j][0];
        const isTopCue = yA >= 0.2 && yB >= 0.2;
        const mask = isTopCue ? 1.0 : yA >= -0.2 && yB >= -0.2 ? 0.35 : 0.0;
        const ny = -(zB - zA);
        const nz = yB - yA;
        b.quad(
          [-0.5, yA, zA],
          [0.5, yA, zA],
          [0.5, yB, zB],
          [-0.5, yB, zB],
          mask,
          [0, ny, nz],
        );
      }
      // End caps at x = -0.5 and x = +0.5
      for (let i = 0; i < prof.length; i++) {
        const j = (i + 1) % prof.length;
        b.tri(
          [0.5, 0, 0],
          [0.5, prof[i][1], prof[i][0]],
          [0.5, prof[j][1], prof[j][0]],
          [0.5, 0.5],
          [0.5 + prof[i][0], 0.5 + prof[i][1]],
          [0.5 + prof[j][0], 0.5 + prof[j][1]],
          0.18,
          [1, 0, 0],
        );
        b.tri(
          [-0.5, 0, 0],
          [-0.5, prof[j][1], prof[j][0]],
          [-0.5, prof[i][1], prof[i][0]],
          [0.5, 0.5],
          [0.5 + prof[j][0], 0.5 + prof[j][1]],
          [0.5 + prof[i][0], 0.5 + prof[i][1]],
          0.18,
          [-1, 0, 0],
        );
      }
      break;
    }
    case 'ledge': {
      // Cantilevered architectural deck slab with recessed soffit chamfer, coping fascia & beveled nosing
      b.box(-0.46, 0.46, -0.5, -0.14, -0.46, 0.46, 0.0, 0.0, 0.0, 0.0, false, true);
      const soffitRing: [number, number][] = [
        [-0.46, -0.46],
        [0.46, -0.46],
        [0.46, 0.46],
        [-0.46, 0.46],
      ];
      const fasciaRing: [number, number][] = [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ];
      const copingTopRing: [number, number][] = [
        [-0.488, -0.488],
        [0.488, -0.488],
        [0.488, 0.488],
        [-0.488, 0.488],
      ];
      b.ringBand(soffitRing, -0.14, fasciaRing, 0.06, 0.0);
      // Rolled flanges on each exposed edge sit inside the collision volume.
      b.box(-.49, .49, -.39, -.29, -.49, .49, .02, .02, .02);
      b.box(-0.5, 0.5, 0.06, 0.38, -0.5, 0.5, 0.72, 0.92, 0.0, 0.0, true, true);
      b.ringBand(fasciaRing, 0.38, copingTopRing, 0.5, 0.92);
      b.capRing(copingTopRing, 0.5, true, 0.24);
      break;
    }
    case 'springboard': {
      // Heavy pedestal base + tapered neck + crisp launch deck pad with foam/aqua rim
      b.box(-0.5, 0.5, -0.5, 0.16, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.36, 0.36, 0.16, 0.32, -0.36, 0.36, 0.0, 0.0, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.32, 0.5, -0.5, 0.5, 1.0, 1.0, 0.48, 0.0, true, false);
      break;
    }
    case 'hex_pillar': {
      // Columnar basalt hexagonal prism normalized strictly to [-0.5, +0.5] on all axes
      const invZ = 1 / Math.sin(Math.PI / 3);
      const baseRing = makeHexRing(0.5, 0.5 * invZ);
      const crownRing = makeHexRing(COLUMN_RIM, COLUMN_RIM * invZ);
      b.ringBand(baseRing, -0.5, baseRing, 0.36, 0.0);
      b.ringBand(baseRing, 0.36, crownRing, 0.5, 2.0 + 1.0);
      b.capRing(crownRing, 0.5, true, 0.24);
      b.capRing(baseRing, -0.5, false, 0.0);
      break;
    }
    case 'vine_anchor': {
      // Sculpted octagonal weathered timber sleeve (r 0.36..0.42, subtle bark cue 0.09..0.11),
      // twin slim lichen/twine lashing collars at x ∈ [-0.21,-0.15] & [0.15,0.21] (cue 0.38..0.46),
      // and a compact recessed dark wood/bronze tie-lug at the bottom where the rope knots.
      const extrudeOctX = (
        x0: number,
        profA: readonly (readonly [number, number])[],
        x1: number,
        profB: readonly (readonly [number, number])[],
        cueMask: number,
        capStart = false,
        capEnd = false,
      ): void => {
        const n = profA.length;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const a: Vec3Tuple = [x0, profA[i][0], profA[i][1]];
          const bPt: Vec3Tuple = [x1, profB[i][0], profB[i][1]];
          const c: Vec3Tuple = [x1, profB[j][0], profB[j][1]];
          const d: Vec3Tuple = [x0, profA[j][0], profA[j][1]];
          const my = (a[1] + bPt[1] + c[1] + d[1]) * 0.25;
          const mz = (a[2] + bPt[2] + c[2] + d[2]) * 0.25;
          b.quad(a, bPt, c, d, cueMask, [0, my, mz], 0, i / n, 1, (i + 1) / n);
        }
        if (capStart) {
          const p0: Vec3Tuple = [x0, profA[0][0], profA[0][1]];
          const uv0: readonly [number, number] = [profA[0][1] + 0.5, profA[0][0] + 0.5];
          for (let i = 1; i < n - 1; i++) {
            const p1: Vec3Tuple = [x0, profA[i][0], profA[i][1]];
            const p2: Vec3Tuple = [x0, profA[i + 1][0], profA[i + 1][1]];
            b.tri(
              p0,
              p1,
              p2,
              uv0,
              [profA[i][1] + 0.5, profA[i][0] + 0.5],
              [profA[i + 1][1] + 0.5, profA[i + 1][0] + 0.5],
              cueMask,
              [-1, 0, 0],
            );
          }
        }
        if (capEnd) {
          const p0: Vec3Tuple = [x1, profB[0][0], profB[0][1]];
          const uv0: readonly [number, number] = [profB[0][1] + 0.5, profB[0][0] + 0.5];
          for (let i = 1; i < n - 1; i++) {
            const p1: Vec3Tuple = [x1, profB[i + 1][0], profB[i + 1][1]];
            const p2: Vec3Tuple = [x1, profB[i][0], profB[i][1]];
            b.tri(
              p0,
              p1,
              p2,
              uv0,
              [profB[i + 1][1] + 0.5, profB[i + 1][0] + 0.5],
              [profB[i][1] + 0.5, profB[i][0] + 0.5],
              cueMask,
              [1, 0, 0],
            );
          }
        }
      };

      const sleeveEnd = makeOctRing(0.36, 0.36);
      const sleeveMid = makeOctRing(0.39, 0.39);
      const sleeveCore = makeOctRing(0.42, 0.42);
      extrudeOctX(-0.5, sleeveEnd, -0.34, sleeveMid, 0.10, true, false);
      extrudeOctX(-0.34, sleeveMid, -0.21, sleeveCore, 0.11, false, false);
      extrudeOctX(-0.21, sleeveCore, 0.21, sleeveCore, 0.12, false, false);
      extrudeOctX(0.21, sleeveCore, 0.34, sleeveMid, 0.11, false, false);
      extrudeOctX(0.34, sleeveMid, 0.5, sleeveEnd, 0.10, false, true);

      // Twin slim wrapped lichen/twine lashing collars at x ∈ [-0.21, -0.15] & [0.15, 0.21].
      const collarEdge = makeOctRing(0.43, 0.43);
      const collarCrest = makeOctRing(0.50, 0.50);
      const collarGroove = makeOctRing(0.47, 0.47);
      for (const xStart of [-0.21, 0.15] as const) {
        extrudeOctX(xStart, collarEdge, xStart + 0.014, collarCrest, 0.40, true, false);
        extrudeOctX(xStart + 0.014, collarCrest, xStart + 0.025, collarGroove, 0.46, false, false);
        extrudeOctX(xStart + 0.025, collarGroove, xStart + 0.035, collarGroove, 0.38, false, false);
        extrudeOctX(xStart + 0.035, collarGroove, xStart + 0.046, collarCrest, 0.46, false, false);
        extrudeOctX(xStart + 0.046, collarCrest, xStart + 0.060, collarEdge, 0.40, false, true);
      }

      // Compact recessed dark wood/bronze tie-lug at the bottom center (y ∈ [-0.50, -0.34]).
      const lugTop = makeOctRing(0.145, 0.145);
      const lugWaist = makeOctRing(0.115, 0.115);
      const lugCollar = makeOctRing(0.125, 0.125);
      const lugNeck = makeOctRing(0.095, 0.095);
      const lugTip = makeOctRing(0.078, 0.078);
      b.ringBand(lugWaist, -0.40, lugTop, -0.34, 0.04);
      b.ringBand(lugCollar, -0.42, lugWaist, -0.40, 0.02);
      b.ringBand(lugCollar, -0.445, lugCollar, -0.42, 0.02);
      b.ringBand(lugNeck, -0.465, lugCollar, -0.445, 0.04);
      b.ringBand(lugTip, -0.50, lugNeck, -0.465, 0.02);
      b.capRing(lugTip, -0.50, false, 0.02);
      break;
    }
    case 'snow_cushion': {
      // Grounded snowbank with soft chamfered shoulders converging to flat landing crown at +0.5
      const outer = makeOctRing(0.5, 0.5);
      const mid = makeOctRing(SNOW_BANK.shoulder / 2, SNOW_BANK.shoulder / 2);
      const top = makeOctRing(SNOW_BANK.crown / 2, SNOW_BANK.crown / 2);
      b.ringBand(outer, -0.5, mid, SNOW_BANK.shoulderY / 2, 0.0);
      b.ringBand(mid, SNOW_BANK.shoulderY / 2, top, 0.5, 0.055);
      b.capRing(top, 0.5, true, 0.025);
      b.capRing(outer, -0.5, false, 0.0);
      break;
    }
    case 'thermal_vent': {
      // Smooth 20-segment volcanic basalt collar with subtle scoria ribs, undercut shelf,
      // recessed incandescent ember throat & exact +0.5 flat lip in [-0.5, +0.5].
      const makeBeveledOctRing = (radius: number, bevelFrac = 0.10, altScale = 1.0): [number, number][] => {
        const pts: [number, number][] = [];
        const halfStep = Math.PI / 8;
        const offset = halfStep * bevelFrac * 2.2;
        const invMax = 1 / Math.cos(halfStep - offset);
        for (let i = 0; i < 8; i++) {
          const center = (i * Math.PI) / 4 + halfStep;
          const r = Math.min(0.5, radius * (i % 2 === 0 ? 1.0 : altScale));
          pts.push([Math.cos(center - offset) * invMax * r, Math.sin(center - offset) * invMax * r]);
          pts.push([Math.cos(center + offset) * invMax * r, Math.sin(center + offset) * invMax * r]);
        }
        return pts;
      };
      const makeSmoothCollarRing = (radius: number, segs = 20, ribAmp = 0.025): [number, number][] => {
        const pts: [number, number][] = [];
        for (let i = 0; i < segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const r = Math.min(0.5, radius * (1.0 - ribAmp + ribAmp * Math.cos(a * 5.0)));
          pts.push([Math.cos(a) * r, Math.sin(a) * r]);
        }
        return pts;
      };

      const outerBotCap = makeBeveledOctRing(0.499, 0.09, 1.0);
      const innerBotCap = makeBeveledOctRing(0.150, 0.10, 0.98);
      const outerBot = makeSmoothCollarRing(0.50, 20, 0.0);
      const outerSkirt = makeSmoothCollarRing(0.492, 20, 0.014);
      const collarNeck = makeSmoothCollarRing(0.428, 20, 0.022);
      const collarLow = makeSmoothCollarRing(0.492, 20, 0.030);
      const collarHigh = makeSmoothCollarRing(0.474, 20, 0.024);
      const outerTop = makeSmoothCollarRing(0.398, 20, 0.015);
      const innerRimOuter = makeSmoothCollarRing(0.285, 20, 0.012);
      const innerTop = makeSmoothCollarRing(0.235, 20, 0.014);
      const innerBot = makeSmoothCollarRing(0.145, 20, 0.012);

      b.ringBand(outerBot, -0.5, outerSkirt, 0.06, 0.0);
      b.ringBand(outerSkirt, 0.06, collarNeck, 0.16, 0.0);
      b.ringBand(collarNeck, 0.16, collarLow, 0.25, 0.02);
      b.ringBand(collarLow, 0.25, collarHigh, 0.39, 0.04);
      b.ringBand(collarHigh, 0.39, outerTop, 0.5, 0.05);
      // Flat charcoal basalt rim ring between outerTop and innerRimOuter at exact y = +0.5
      const n = outerTop.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        b.quad(
          [outerTop[i][0], 0.5, outerTop[i][1]],
          [outerTop[j][0], 0.5, outerTop[j][1]],
          [innerRimOuter[j][0], 0.5, innerRimOuter[j][1]],
          [innerRimOuter[i][0], 0.5, innerRimOuter[i][1]],
          0.06,
          [0, 1, 0],
        );
        // Chamfered inner lip bevel descending into recessed incandescent throat
        const midX = (innerRimOuter[i][0] + innerRimOuter[j][0]) * 0.5;
        const midZ = (innerRimOuter[i][1] + innerRimOuter[j][1]) * 0.5;
        b.quad(
          [innerRimOuter[i][0], 0.5, innerRimOuter[i][1]],
          [innerRimOuter[j][0], 0.5, innerRimOuter[j][1]],
          [innerTop[j][0], 0.44, innerTop[j][1]],
          [innerTop[i][0], 0.44, innerTop[i][1]],
          0.44,
          [-midX, 0.55, -midZ],
        );
        // Recessed inner throat sloping down toward glowing caldera core
        b.quad(
          [innerTop[i][0], 0.44, innerTop[i][1]],
          [innerTop[j][0], 0.44, innerTop[j][1]],
          [innerBot[j][0], 0.181, innerBot[j][1]],
          [innerBot[i][0], 0.181, innerBot[i][1]],
          0.92,
          [-midX, 0.4, -midZ],
        );
      }
      b.capRing(innerBotCap, 0.18, true, 1.0);
      b.capRing(outerBotCap, -0.5, false, 0.0);
      break;
    }
    case 'ice_wall': {
      // Crystalline faceted glacial wall keeping outer contact bounds strictly at ±0.5
      b.box(-0.5, 0.5, -0.5, -0.32, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.5, 0.5, -0.32, 0.22, -0.5, 0.5, 0.18, 0.14, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.22, 0.30, -0.5, 0.5, 0.36, 0.30, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.30, 0.40, -0.5, 0.5, 0.78, 0.68, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.40, 0.5, -0.5, 0.5, 0.48, 0.44, 0.46, 0.0, true, false);
      // Soften the 0.30..0.40 cue band edges continuously per vertex so no hard stripe appears.
      const geo = b.build();
      const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
      const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
      const cueAttr = geo.getAttribute('aCueMask') as THREE.BufferAttribute;
      const smooth01 = (t: number): number => {
        const u = t < 0 ? 0 : t > 1 ? 1 : t;
        return u * u * (3 - 2 * u);
      };
      for (let i = 0; i < posAttr.count; i++) {
        const ny = normAttr.getY(i);
        if (Math.abs(ny) >= 0.5) continue;
        const y = posAttr.getY(i);
        const isSideX = Math.abs(normAttr.getX(i)) > 0.5;
        const midPeak = isSideX ? 0.18 : 0.14;
        const bandPeak = isSideX ? 0.78 : 0.68;
        const topEdge = isSideX ? 0.48 : 0.44;
        let m = 0.0;
        if (y > -0.32 && y <= 0.22) {
          m = midPeak * smooth01((y + 0.32) / 0.54);
        } else if (y > 0.22 && y <= 0.40) {
          m = midPeak + (bandPeak - midPeak) * smooth01((y - 0.22) / 0.18);
        } else if (y > 0.40) {
          m = bandPeak + (topEdge - bandPeak) * smooth01((y - 0.40) / 0.10);
        }
        cueAttr.setX(i, m);
      }
      cueAttr.needsUpdate = true;
      // Tilt mid-band normals slightly in opposing facets for icy crystalline sheen
      for (let i = 0; i < posAttr.count; i += 3) {
        const cy = (posAttr.getY(i) + posAttr.getY(i + 1) + posAttr.getY(i + 2)) / 3;
        const nx = normAttr.getX(i);
        if (Math.abs(nx) > 0.9 && cy > -0.30 && cy < 0.28) {
          const facetSign = (i / 3) % 2 === 0 ? 1 : -1;
          const fnx = nx * 0.96;
          const fnz = facetSign * 0.24;
          const fny = facetSign * 0.14;
          const inv = 1 / Math.hypot(fnx, fny, fnz);
          for (let k = 0; k < 3; k++) {
            normAttr.setXYZ(i + k, fnx * inv, fny * inv, fnz * inv);
          }
        }
      }
      normAttr.needsUpdate = true;
      return geo;
    }
    case 'chimney_pair': {
      // Single opposing chimney wall slab (2 instances placed from piece.extraObbs)
      b.box(-0.5, 0.5, -0.5, -0.34, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.5, 0.5, -0.34, 0.34, -0.5, 0.5, 0.0, 0.80, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.34, 0.5, -0.5, 0.5, 0.95, 0.95, 0.42, 0.0, true, false);
      break;
    }
  }

  return b.build();
}

/** Structural support stanchion geometry (zero cue mask, exact [-0.5, +0.5]). */
function buildSkirtGeometry(): THREE.BufferGeometry {
  const b = new UnitGeometryBuilder();
  b.box(-0.5, 0.5, -0.5, -0.36, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
  b.box(-0.44, 0.44, -0.36, 0.42, -0.44, 0.44, 0.0, 0.0, 0.0, 0.0, true, true);
  b.box(-0.5, 0.5, 0.42, 0.5, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, true, false);
  return b.build();
}

/** Chamfered weathered cedar vertical gantry post (exact [-0.5, +0.5], continuous wood cue 0.0). */
function buildVinePostGeometry(): THREE.BufferGeometry {
  const b = new UnitGeometryBuilder();
  const makeChamferedPostRing = (halfR: number, chamferFrac = 0.22): Array<[number, number]> => {
    const c = halfR * chamferFrac;
    return [
      [-halfR + c, -halfR],
      [halfR - c, -halfR],
      [halfR, -halfR + c],
      [halfR, halfR - c],
      [halfR - c, halfR],
      [-halfR + c, halfR],
      [-halfR, halfR - c],
      [-halfR, -halfR + c],
    ];
  };

  const footBase = makeChamferedPostRing(0.50, 0.22);
  const footTop = makeChamferedPostRing(0.48, 0.22);
  const shaftBot = makeChamferedPostRing(0.43, 0.24);
  const shaftTop = makeChamferedPostRing(0.42, 0.24);
  const collarRing = makeChamferedPostRing(0.47, 0.22);
  const capRingPts = makeChamferedPostRing(0.50, 0.22);

  b.ringBand(footBase, -0.50, footTop, -0.42, 0.0);
  b.ringBand(footTop, -0.42, shaftBot, -0.39, 0.0);
  b.ringBand(shaftBot, -0.39, shaftTop, 0.40, 0.0);
  b.ringBand(shaftTop, 0.40, collarRing, 0.412, 0.0);
  b.ringBand(collarRing, 0.412, collarRing, 0.442, 0.0);
  b.ringBand(collarRing, 0.442, capRingPts, 0.455, 0.0);
  b.ringBand(capRingPts, 0.455, capRingPts, 0.50, 0.0);
  b.capRing(footBase, -0.50, false, 0.0);
  b.capRing(capRingPts, 0.50, true, 0.0);
  return b.build();
}

/**
 * Overhead vine gantry crossbeam with chamfered weathered cedar timber (`aCueMask = 0.0`),
 * iron/bronze collar brackets (`0.30`), diagonal knee-brace gussets (`0.0`), and thickened
 * tapered hanging vine tails (`0.90`, ~5.5cm radius) flanking the central pendulum swing lane.
 */
function buildVineArchGeometry(): THREE.BufferGeometry {
  const b = new UnitGeometryBuilder();

  const makeChamferedBeamRing = (
    halfY: number,
    halfZ: number,
    chamferFrac: number,
    yCenter = 0.02,
  ): Array<[number, number]> => {
    const cy = halfY * chamferFrac;
    const cz = halfZ * chamferFrac;
    return [
      [yCenter - halfY + cy, -halfZ],
      [yCenter - halfY, -halfZ + cz],
      [yCenter - halfY, halfZ - cz],
      [yCenter - halfY + cy, halfZ],
      [yCenter + halfY - cy, halfZ],
      [yCenter + halfY, halfZ - cz],
      [yCenter + halfY, -halfZ + cz],
      [yCenter + halfY - cy, -halfZ],
    ];
  };

  // Extrude an 8-point chamfered YZ profile along X ∈ [x0, x1].
  const beamExtrudeX = (
    x0: number,
    x1: number,
    profYZ: readonly (readonly [number, number])[],
    cueMask = 0.0,
    capEnds = true,
  ): void => {
    const n = profYZ.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const yA = profYZ[i][0];
      const zA = profYZ[i][1];
      const yB = profYZ[j][0];
      const zB = profYZ[j][1];
      const my = (yA + yB) * 0.5;
      const mz = (zA + zB) * 0.5;
      b.quad(
        [x0, yA, zA],
        [x1, yA, zA],
        [x1, yB, zB],
        [x0, yB, zB],
        cueMask,
        [0, my, mz],
        0,
        i / n,
        1,
        (i + 1) / n,
      );
    }
    if (!capEnds) return;
    const cy = profYZ.reduce((s, p) => s + p[0], 0) / n;
    const cz = profYZ.reduce((s, p) => s + p[1], 0) / n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      b.tri(
        [x1, cy, cz],
        [x1, profYZ[i][0], profYZ[i][1]],
        [x1, profYZ[j][0], profYZ[j][1]],
        [0.5, 0.5],
        [0.5 + profYZ[i][1], 0.5 + profYZ[i][0]],
        [0.5 + profYZ[j][1], 0.5 + profYZ[j][0]],
        cueMask,
        [1, 0, 0],
      );
      b.tri(
        [x0, cy, cz],
        [x0, profYZ[j][0], profYZ[j][1]],
        [x0, profYZ[i][0], profYZ[i][1]],
        [0.5, 0.5],
        [0.5 + profYZ[j][1], 0.5 + profYZ[j][0]],
        [0.5 + profYZ[i][1], 0.5 + profYZ[i][0]],
        cueMask,
        [-1, 0, 0],
      );
    }
  };

  // Main chamfered cedar timber crossbeam spanning x ∈ [-0.5, +0.5] (aCueMask = 0.0).
  beamExtrudeX(-0.5, 0.5, makeChamferedBeamRing(0.44, 0.46, 0.24, 0.02), 0.0);

  // Stepped iron/bronze end collar brackets + lower stanchion lash sockets (aCueMask = 0.30).
  const endCollarOuter = makeChamferedBeamRing(0.55, 0.54, 0.26, 0.02);
  const endCollarInner = makeChamferedBeamRing(0.50, 0.50, 0.24, 0.02);
  const lashBandRing = makeOctRing(0.030, 0.52);
  for (const side of [-1, 1] as const) {
    const xOuter0 = side < 0 ? -0.50 : 0.445;
    const xOuter1 = side < 0 ? -0.445 : 0.50;
    const xInner0 = side < 0 ? -0.445 : 0.415;
    const xInner1 = side < 0 ? -0.415 : 0.445;
    beamExtrudeX(xOuter0, xOuter1, endCollarOuter, 0.30);
    beamExtrudeX(xInner0, xInner1, endCollarInner, 0.30);

    // Lower collar flange embracing stanchion head (x ≈ ±0.472).
    const cx = side * 0.472;
    const postRingTop = makeOctRing(0.033, 0.54).map(([dx, dz]): [number, number] => [cx + dx, dz]);
    const postRingBot = makeOctRing(0.029, 0.49).map(([dx, dz]): [number, number] => [cx + dx, dz]);
    b.ringBand(postRingBot, -0.92, postRingTop, -0.36, 0.30);
    b.capRing(postRingBot, -0.92, false, 0.30);

    // Iron/bronze collar band seated where the knee-brace meets the beam soffit.
    beamExtrudeX(side * 0.345 - 0.022, side * 0.345 + 0.022, makeChamferedBeamRing(0.51, 0.52, 0.28, 0.0), 0.30);
  }

  // Central saddle & twin cheek collar brackets wrapping the anchor collar (aCueMask = 0.30).
  beamExtrudeX(-0.068, 0.068, makeChamferedBeamRing(0.53, 0.53, 0.28, 0.02), 0.30);
  beamExtrudeX(-0.044, 0.044, makeChamferedBeamRing(0.58, 0.57, 0.30, 0.02), 0.30);
  for (const side of [-1, 1] as const) {
    const lx = side * 0.036;
    const cheekTop = lashBandRing.map(([dx, dz]): [number, number] => [lx + dx * 0.55, dz * 0.80]);
    const cheekBot = lashBandRing.map(([dx, dz]): [number, number] => [lx * 0.82 + dx * 0.35, dz * 0.52]);
    b.ringBand(cheekBot, -0.82, cheekTop, -0.44, 0.30);
    b.capRing(cheekBot, -0.82, false, 0.30);
  }

  // Diagonal cedar knee braces with tapered timber gusset collars at both beam and stanchion joints (aCueMask = 0.0).
  const z0 = -0.36;
  const z1 = 0.36;
  const halfT = 0.022;
  for (const side of [-1, 1] as const) {
    const xBot = side * 0.492;
    const xTop = side * 0.345;
    const yBot = -2.35;
    const yTop = -0.42;

    const a0: Vec3Tuple = [xBot - side * halfT, yBot, z0];
    const a1: Vec3Tuple = [xBot + side * halfT, yBot, z0];
    const a2: Vec3Tuple = [xBot + side * halfT, yBot, z1];
    const a3: Vec3Tuple = [xBot - side * halfT, yBot, z1];
    const t0: Vec3Tuple = [xTop - side * halfT, yTop, z0];
    const t1: Vec3Tuple = [xTop + side * halfT, yTop, z0];
    const t2: Vec3Tuple = [xTop + side * halfT, yTop, z1];
    const t3: Vec3Tuple = [xTop - side * halfT, yTop, z1];

    const outX = side;
    const inX = -side;
    b.quad(a1, a2, t2, t1, 0.0, [outX, -0.1, 0]);
    b.quad(a3, a0, t0, t3, 0.0, [inX, 0.1, 0]);
    b.quad(a3, t3, t2, a2, 0.0, [0, 0, 1]);
    b.quad(a0, a1, t1, t0, 0.0, [0, 0, -1]);
    b.quad(a0, a3, a2, a1, 0.0, [0, -1, 0]);
    b.quad(t0, t1, t2, t3, 0.0, [0, 1, 0]);

    // Lower stanchion wood gusset collar clamping the knee-brace foot.
    const gxBot = side * 0.478;
    const gussetTop = makeOctRing(0.032, 0.44).map(([dx, dz]): [number, number] => [gxBot + dx, dz]);
    const gussetBot = makeOctRing(0.028, 0.40).map(([dx, dz]): [number, number] => [gxBot + dx, dz]);
    b.ringBand(gussetBot, -2.56, gussetTop, -2.14, 0.0);
    b.capRing(gussetBot, -2.56, false, 0.0);
    b.capRing(gussetTop, -2.14, true, 0.0);

    // Upper beam gusset sleeve clamping knee-brace top to soffit.
    const gxTop = side * 0.345;
    const uGussetTop = makeOctRing(0.032, 0.44).map(([dx, dz]): [number, number] => [gxTop + dx, dz]);
    const uGussetBot = makeOctRing(0.024, 0.38).map(([dx, dz]): [number, number] => [gxTop + dx, dz]);
    b.ringBand(uGussetBot, -0.78, uGussetTop, -0.38, 0.0);
    b.capRing(uGussetBot, -0.78, false, 0.0);
  }

  // Thickened tapered hanging vine tails (~5.5cm world radius) draped from beam collars (|x| >= 0.355 clears swing lane).
  // Elliptical local radii compensate for non-uniform gantry scale (sx ~ 4.5m, sz ~ 0.34m).
  const appendHangingVineTail = (
    anchorX: number,
    anchorZ: number,
    yStart: number,
    yEnd: number,
    swayDirX: number,
    swayDirZ: number,
  ): void => {
    const stations = 5;
    const sides = 6;
    const rings: Array<Array<[number, number]>> = [];
    const ys: number[] = [];
    for (let s = 0; s <= stations; s++) {
      const t = s / stations;
      const y = yStart + (yEnd - yStart) * t;
      const taper = 1.0 - 0.78 * Math.pow(t, 0.85);
      const rx = 0.0124 * taper;
      const rz = 0.155 * taper;
      const cx = anchorX + Math.sin(t * Math.PI * 1.35) * 0.008 * swayDirX + t * 0.010 * swayDirX;
      const cz = anchorZ + Math.cos(t * Math.PI * 1.1) * 0.09 * swayDirZ;
      const ring: Array<[number, number]> = [];
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2 + t * 1.8;
        ring.push([cx + Math.cos(a) * rx, cz + Math.sin(a) * rz]);
      }
      rings.push(ring);
      ys.push(y);
    }
    for (let s = 0; s < stations; s++) {
      b.ringBand(rings[s + 1], ys[s + 1], rings[s], ys[s], 0.90);
    }
    b.capRing(rings[stations], ys[stations], false, 0.90);
  };

  appendHangingVineTail(-0.372, 0.14, -0.34, -4.45, -1, 1);
  appendHangingVineTail(0.372, -0.14, -0.34, -3.75, 1, -1);
  appendHangingVineTail(-0.408, -0.18, -0.36, -2.95, -0.6, -0.8);
  appendHangingVineTail(0.408, 0.18, -0.36, -3.25, 0.7, 0.9);

  return b.build();
}

/** Hanging slender 10-sided 3-strand braided liana spanning y ∈ [-1.0, 0.0] (shaft r ∈ [VINE_ROPE_RADIUS_MIN_M, VINE_ROPE_RADIUS_M], tapered tip). */
function buildVineRopeGeometry(): THREE.BufferGeometry {
  const VINE_SIDES = 10;
  const R_MIN = VINE_ROPE_RADIUS_MIN_M;
  const R_MAX = VINE_ROPE_RADIUS_M;

  interface VineStation {
    y: number;
    baseR: number;
    twist: number;
    lobe: number;
    cue: number;
    tapered?: boolean;
  }

  // Crisp 3-strand helical braid relief (lobe 0.14-0.17) clamped to [R_MIN, R_MAX] across y ∈ [0.0, -0.94],
  // then tapering smoothly to a knotted tip apex at [0, -1.0, 0].
  const stations: readonly VineStation[] = [
    { y: 0.0, baseR: 0.0211, twist: 0.0, lobe: 0.142, cue: 0.22 },
    { y: -0.07, baseR: 0.0206, twist: 1.05, lobe: 0.152, cue: 0.14 },
    { y: -0.14, baseR: 0.0205, twist: 2.1, lobe: 0.156, cue: 0.12 },
    { y: -0.21, baseR: 0.0206, twist: 3.15, lobe: 0.156, cue: 0.16 },
    { y: -0.26, baseR: 0.0211, twist: 3.9, lobe: 0.164, cue: 0.24 },
    { y: -0.30, baseR: 0.0215, twist: 4.5, lobe: 0.168, cue: 0.36 },
    { y: -0.34, baseR: 0.0210, twist: 5.1, lobe: 0.160, cue: 0.21 },
    { y: -0.42, baseR: 0.0206, twist: 6.3, lobe: 0.152, cue: 0.13 },
    { y: -0.50, baseR: 0.0206, twist: 7.5, lobe: 0.154, cue: 0.14 },
    { y: -0.58, baseR: 0.0211, twist: 8.7, lobe: 0.164, cue: 0.26 },
    { y: -0.62, baseR: 0.0215, twist: 9.3, lobe: 0.168, cue: 0.38 },
    { y: -0.66, baseR: 0.0210, twist: 9.9, lobe: 0.160, cue: 0.19 },
    { y: -0.74, baseR: 0.0206, twist: 11.1, lobe: 0.152, cue: 0.14 },
    { y: -0.82, baseR: 0.0206, twist: 12.3, lobe: 0.154, cue: 0.18 },
    { y: -0.87, baseR: 0.0211, twist: 13.05, lobe: 0.163, cue: 0.30 },
    { y: -0.92, baseR: 0.0215, twist: 13.8, lobe: 0.168, cue: 0.44 },
    { y: -0.94, baseR: 0.0212, twist: 14.1, lobe: 0.162, cue: 0.42 },
    { y: -0.96, baseR: 0.019, twist: 14.4, lobe: 0.11, cue: 0.38, tapered: true },
    { y: -0.982, baseR: 0.013, twist: 14.75, lobe: 0.07, cue: 0.34, tapered: true },
    { y: -0.995, baseR: 0.0055, twist: 14.95, lobe: 0.03, cue: 0.30, tapered: true },
  ];

  const evalRadiusAndSlope = (s: VineStation, angle: number): [number, number] => {
    const phase = 1.5 * angle - s.twist * 0.5;
    const sp = Math.sin(phase);
    const cp = Math.cos(phase);
    // Rounded 3-strand rope lobes separated by crisp pinched valleys
    const braid = Math.sqrt(sp * sp + 0.025);
    const twine = Math.sin(6 * angle - s.twist * 2.0);
    const raw = s.tapered
      ? s.baseR * (1.0 + s.lobe * (braid - 0.65 + 0.08 * twine))
      : s.baseR * (0.975 + s.lobe * (braid + 0.08 * twine));
    const minClamp = s.tapered ? 0.001 : R_MIN;
    const r = Math.min(R_MAX, Math.max(minClamp, raw));
    const dbraid = (1.5 * sp * cp) / braid;
    const dtwine = 6 * Math.cos(6 * angle - s.twist * 2.0);
    const drda =
      raw <= minClamp || raw >= R_MAX ? 0 : s.baseR * s.lobe * (dbraid + 0.08 * dtwine);
    return [r, drda];
  };

  const ringPts: Array<Array<[number, number, number]>> = [];
  const ringRadii: number[][] = [];
  const ringDrda: number[][] = [];

  for (let sIdx = 0; sIdx < stations.length; sIdx++) {
    const s = stations[sIdx];
    const pts: Array<[number, number, number]> = [];
    const rs: number[] = [];
    const drs: number[] = [];
    for (let i = 0; i < VINE_SIDES; i++) {
      const a = (i / VINE_SIDES) * Math.PI * 2;
      const [r, drda] = evalRadiusAndSlope(s, a);
      pts.push([Math.cos(a) * r, s.y, Math.sin(a) * r]);
      rs.push(r);
      drs.push(drda);
    }
    ringPts.push(pts);
    ringRadii.push(rs);
    ringDrda.push(drs);
  }

  const ringNorms: Array<Array<[number, number, number]>> = [];
  for (let sIdx = 0; sIdx < stations.length; sIdx++) {
    const prevIdx = Math.max(0, sIdx - 1);
    const nextIdx = Math.min(stations.length - 1, sIdx + 1);
    const dy = stations[nextIdx].y - stations[prevIdx].y || -1;
    const norms: Array<[number, number, number]> = [];
    for (let i = 0; i < VINE_SIDES; i++) {
      const a = (i / VINE_SIDES) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const r = ringRadii[sIdx][i];
      const drda = ringDrda[sIdx][i];
      const drdy = (ringRadii[nextIdx][i] - ringRadii[prevIdx][i]) / dy;
      // Tangents: tTheta = d(pos)/da, tDown = -d(pos)/dy so cross(tTheta, tDown) points outward.
      const tx = -sa * r + ca * drda;
      const tz = ca * r + sa * drda;
      const dx = -ca * drdy;
      const dyv = -1;
      const dz = -sa * drdy;
      const nx = -tz * dyv;
      const ny = tz * dx - tx * dz;
      const nz = tx * dyv;
      const inv = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
      norms.push([nx * inv, ny * inv, nz * inv]);
    }
    ringNorms.push(norms);
  }

  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const cue: number[] = [];

  const pushVert = (
    p: [number, number, number],
    n: [number, number, number],
    u: number,
    v: number,
    c: number,
  ) => {
    pos.push(p[0], p[1], p[2]);
    norm.push(n[0], n[1], n[2]);
    uv.push(u, v);
    cue.push(c);
  };

  for (let sIdx = 0; sIdx < stations.length - 1; sIdx++) {
    const v0 = -stations[sIdx].y;
    const v1 = -stations[sIdx + 1].y;
    const c0 = stations[sIdx].cue;
    const c1 = stations[sIdx + 1].cue;
    for (let i = 0; i < VINE_SIDES; i++) {
      const j = (i + 1) % VINE_SIDES;
      const u0 = i / VINE_SIDES;
      const u1 = (i + 1) / VINE_SIDES;
      const p00 = ringPts[sIdx][i];
      const p10 = ringPts[sIdx][j];
      const p11 = ringPts[sIdx + 1][j];
      const p01 = ringPts[sIdx + 1][i];
      const n00 = ringNorms[sIdx][i];
      const n10 = ringNorms[sIdx][j];
      const n11 = ringNorms[sIdx + 1][j];
      const n01 = ringNorms[sIdx + 1][i];
      pushVert(p00, n00, u0, v0, c0);
      pushVert(p10, n10, u1, v0, c0);
      pushVert(p11, n11, u1, v1, c1);
      pushVert(p00, n00, u0, v0, c0);
      pushVert(p11, n11, u1, v1, c1);
      pushVert(p01, n01, u0, v1, c1);
    }
  }

  // Flat tie-off cap at y = 0.0 (+Y) and smooth tapered tip cone converging to [0, -1.0, 0].
  const topPts = ringPts[0];
  const topCue = stations[0].cue;
  for (let i = 0; i < VINE_SIDES; i++) {
    const j = (i + 1) % VINE_SIDES;
    pushVert([0, 0, 0], [0, 1, 0], 0.5, 0.5, topCue);
    pushVert(topPts[j], [0, 1, 0], 0.5 + topPts[j][0] * 10, 0.5 + topPts[j][2] * 10, topCue);
    pushVert(topPts[i], [0, 1, 0], 0.5 + topPts[i][0] * 10, 0.5 + topPts[i][2] * 10, topCue);
  }
  const botPts = ringPts[stations.length - 1];
  const botNorms = ringNorms[stations.length - 1];
  const botCue = stations[stations.length - 1].cue;
  const botV = -stations[stations.length - 1].y;
  for (let i = 0; i < VINE_SIDES; i++) {
    const j = (i + 1) % VINE_SIDES;
    const u0 = i / VINE_SIDES;
    const u1 = (i + 1) / VINE_SIDES;
    pushVert([0, -1, 0], [0, -1, 0], (u0 + u1) * 0.5, 1.0, botCue);
    pushVert(botPts[i], botNorms[i], u0, botV, botCue);
    pushVert(botPts[j], botNorms[j], u1, botV, botCue);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aCueMask', new THREE.Float32BufferAttribute(cue, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Hollow tapered cylinder + crossed inner fins rising y ∈ [0.0, 1.0] for thermal fumarole plumes. */
function buildThermalPlumeGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const part: number[] = [];
  const segs = 14;
  const rings = 6;
  const rBase = 0.42;
  const rTop = 0.88;
  const slopeY = -(rTop - rBase);

  const pushTri = (
    ax: number, ay: number, az: number, anx: number, any: number, anz: number, au: number, av: number,
    bx: number, by: number, bz: number, bnx: number, bny: number, bnz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cnx: number, cny: number, cnz: number, cu: number, cv: number,
    partCode: number,
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    norm.push(anx, any, anz, bnx, bny, bnz, cnx, cny, cnz);
    uv.push(au, av, bu, bv, cu, cv);
    part.push(partCode, partCode, partCode);
  };

  for (let r = 0; r < rings; r++) {
    const v0 = r / rings;
    const v1 = (r + 1) / rings;
    const rad0 = rBase + (rTop - rBase) * Math.pow(v0, 1.08);
    const rad1 = rBase + (rTop - rBase) * Math.pow(v1, 1.08);
    for (let i = 0; i < segs; i++) {
      const u0 = i / segs;
      const u1 = (i + 1) / segs;
      const a0 = u0 * Math.PI * 2;
      const a1 = u1 * Math.PI * 2;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);

      const n0Len = Math.hypot(c0, slopeY, s0) || 1;
      const n1Len = Math.hypot(c1, slopeY, s1) || 1;
      const n0x = c0 / n0Len;
      const n0y = slopeY / n0Len;
      const n0z = s0 / n0Len;
      const n1x = c1 / n1Len;
      const n1y = slopeY / n1Len;
      const n1z = s1 / n1Len;

      const x00 = c0 * rad0;
      const z00 = s0 * rad0;
      const x10 = c1 * rad0;
      const z10 = s1 * rad0;
      const x11 = c1 * rad1;
      const z11 = s1 * rad1;
      const x01 = c0 * rad1;
      const z01 = s0 * rad1;

      pushTri(
        x00, v0, z00, n0x, n0y, n0z, u0, v0,
        x10, v0, z10, n1x, n1y, n1z, u1, v0,
        x11, v1, z11, n1x, n1y, n1z, u1, v1,
        0.0,
      );
      pushTri(
        x00, v0, z00, n0x, n0y, n0z, u0, v0,
        x11, v1, z11, n1x, n1y, n1z, u1, v1,
        x01, v1, z01, n0x, n0y, n0z, u0, v1,
        0.0,
      );
    }
  }

  // Two crossed vertical core fins keep plume volumetric from top-down and sprint angles
  // while remaining tucked inside the outer Fresnel-faded shell.
  for (let p = 0; p < 2; p++) {
    const ang = p * Math.PI * 0.5 + 0.35;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const fnx = -dz;
    const fnz = dx;
    for (let r = 0; r < rings; r++) {
      const v0 = r / rings;
      const v1 = (r + 1) / rings;
      const w0 = 0.28 + 0.30 * Math.pow(v0, 0.85);
      const w1 = 0.28 + 0.30 * Math.pow(v1, 0.85);
      pushTri(
        -dx * w0, v0, -dz * w0, fnx, 0, fnz, 0, v0,
        dx * w0, v0, dz * w0, fnx, 0, fnz, 1, v0,
        dx * w1, v1, dz * w1, fnx, 0, fnz, 1, v1,
        1.0,
      );
      pushTri(
        -dx * w0, v0, -dz * w0, fnx, 0, fnz, 0, v0,
        dx * w1, v1, dz * w1, fnx, 0, fnz, 1, v1,
        -dx * w1, v1, -dz * w1, fnx, 0, fnz, 0, v1,
        1.0,
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aPlumePart', new THREE.Float32BufferAttribute(part, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function makeMaterial(
  spec: ArchetypeMaterialSpec,
  sharedUniforms: ParkourCueUniforms,
): THREE.MeshStandardMaterial {
  const baseEmissive = Math.min(PARKOUR_MAX_EMISSIVE_INTENSITY, Math.max(0, spec.emissiveIntensity));
  // Keep emissiveIntensity constant; uPureFlowDim applies the single Pure Flow dim factor in GLSL.
  const mat = new THREE.MeshStandardMaterial({
    color: spec.baseColor,
    roughness: spec.roughness,
    metalness: spec.metalness,
    emissive: 0xffffff,
    emissiveIntensity: baseEmissive,
    vertexColors: false,
    side: spec.side ?? THREE.FrontSide,
  });
  mat.userData.baseEmissiveIntensity = baseEmissive;
  applyParkourShaderPatch(mat, sharedUniforms, spec.fitting ?? 0);
  return mat;
}

const _UP = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _swayQuat = new THREE.Quaternion();
const _idleSwayQuat = new THREE.Quaternion();
const _idleQuat = new THREE.Quaternion();
const _activeQuat = new THREE.Quaternion();
const _swingAxis = new THREE.Vector3();
const _rightAxis = new THREE.Vector3(1, 0, 0);
const _scale = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _color = new THREE.Color();

function writeObbMatrix(obb: WorldOBB): void {
  _pos.set(obb.cx, obb.cy, obb.cz);
  _quat.setFromAxisAngle(_UP, obb.yaw);
  _scale.set(obb.hx * 2, obb.hy * 2, obb.hz * 2);
  _mat4.compose(_pos, _quat, _scale);
}

/**
 * Fallback left/right wall OBB derivation if a `chimney_pair` arrives with empty `extraObbs`.
 */
function deriveChimneyWalls(piece: ResolvedParkourPiece): readonly WorldOBB[] {
  if (piece.extraObbs.length > 0) return piece.extraObbs;
  const gap = Math.max(0.85, piece.chimneyGap || 1.25);
  const totalW = Math.max(piece.width, gap + 0.5);
  const wallT = Math.max(0.25, (totalW - gap) * 0.5);
  const rx = Math.cos(piece.yaw);
  const rz = -Math.sin(piece.yaw);
  const offset = gap * 0.5 + wallT * 0.5;
  const solidH = Math.max(0.2, piece.deckY - piece.foundationBottomY);
  const cy = (piece.foundationBottomY + piece.deckY) * 0.5;
  const hy = solidH * 0.5;
  const hz = piece.obb.hz;
  return [
    {
      cx: piece.x - rx * offset,
      cy,
      cz: piece.z - rz * offset,
      hx: wallT * 0.5,
      hy,
      hz,
      yaw: piece.yaw,
      rx,
      rz,
      fx: Math.sin(piece.yaw),
      fz: Math.cos(piece.yaw),
    },
    {
      cx: piece.x + rx * offset,
      cy,
      cz: piece.z + rz * offset,
      hx: wallT * 0.5,
      hy,
      hz,
      yaw: piece.yaw,
      rx,
      rz,
      fx: Math.sin(piece.yaw),
      fz: Math.cos(piece.yaw),
    },
  ];
}

interface SkirtInstanceEntry {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  styleCode: number;
  wetness: number;
  groundOffsetM: number;
  colorHex?: string;
}

interface VineRopeEntry {
  pieceId: string;
  x: number;
  y: number;
  z: number;
  length: number;
  yaw: number;
  phase: number;
  cueStrength: number;
  styleCode: number;
  wetness: number;
  colorHex: string;
  releaseBlend: number;
  lastGrip: number;
  lastTheta: number;
  lastDirX: number;
  lastDirZ: number;
}

interface ThermalPlumeEntry {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  phase: number;
  sway: number;
  heatStrength: number;
}

/** Extra braided vine rope tail (m) hanging past physics `ropeEnd` so lower-hand grip vertices rest on real braided rope. */
export const VINE_ROPE_TAIL_EXT_M = 0.18;

const VINE_RELEASE_DECAY_PER_SEC = 4.5;

function writeVineRopeMatrix(
  entry: VineRopeEntry,
  timeSec: number,
  activeVine: ActiveVinePendulum | null | undefined,
  dtSec: number,
  runner?: Readonly<OnFootState>,
): void {
  _pos.set(entry.x, entry.y, entry.z);
  _yawQuat.setFromAxisAngle(_UP, entry.yaw);

  const dirLen =
    activeVine != null &&
    Number.isFinite(activeVine.dirX) &&
    Number.isFinite(activeVine.dirZ)
      ? Math.hypot(activeVine.dirX, activeVine.dirZ)
      : 0;
  const isGrabbed =
    activeVine != null &&
    activeVine.pieceId === entry.pieceId &&
    Number.isFinite(activeVine.theta) &&
    dirLen > 1e-5;

  if (isGrabbed && activeVine != null) {
    const ndx = activeVine.dirX / dirLen;
    const ndz = activeVine.dirZ / dirLen;
    const grip = activeVine.gripLength ?? entry.length;
    entry.lastGrip = Number.isFinite(grip) && grip > 0 ? grip : entry.length;
    entry.lastTheta = activeVine.theta;
    entry.lastDirX = ndx;
    entry.lastDirZ = ndz;
    entry.releaseBlend = 1.0;
    // Rotate world downward tip (0, -1, 0) around (-ndz, 0, ndx) by theta -> (ndx*sinT, -cosT, ndz*sinT).
    _swingAxis.set(-ndz, 0, ndx);
    _swayQuat.setFromAxisAngle(_swingAxis, activeVine.theta);
    _quat.multiplyQuaternions(_swayQuat, _yawQuat);
  } else {
    const swayAngle = Math.sin(timeSec * 1.35 + entry.phase) * 0.045;
    _idleSwayQuat.setFromAxisAngle(_rightAxis, swayAngle);
    _idleQuat.multiplyQuaternions(_yawQuat, _idleSwayQuat);

    // Lead the catch with a visible backswing. Use the actual wrist
    // height so jumping higher meets the same line further up.
    if (runner && !runner.grounded) {
      const dx = entry.x - runner.pos.x, dz = entry.z - runner.pos.z;
      const d = Math.hypot(dx, dz);
      const down = entry.y - runner.pos.y - 1.66;
      if (d > .01 && d < 10 && down < entry.length + 1.5) {
        const closing = (runner.vel.x * dx + runner.vel.z * dz) / d;
        const mix = (1 - THREE.MathUtils.smoothstep(d, 3, 10)) *
          THREE.MathUtils.smoothstep(closing, .1, 4);
        const gx = dx + .37 * Math.sin(runner.yaw);
        const gz = dz + .37 * Math.cos(runner.yaw);
        const across = Math.hypot(gx, gz);
        const theta = Math.max(-.72, Math.atan2(-across, Math.max(1.5, down)));
        if (across > .0001) _swingAxis.set(-gz / across, 0, gx / across);
        else _swingAxis.set(1, 0, 0);
        _swayQuat.setFromAxisAngle(_swingAxis, theta);
        _activeQuat.multiplyQuaternions(_swayQuat, _yawQuat);
        _idleQuat.slerp(_activeQuat, mix);
      }
    }

    if (entry.releaseBlend > 0) {
      if (dtSec > 0) {
        entry.releaseBlend *= Math.exp(-dtSec * VINE_RELEASE_DECAY_PER_SEC);
        if (entry.releaseBlend < 0.002) entry.releaseBlend = 0;
      }
      if (entry.releaseBlend > 0) {
        _swingAxis.set(-entry.lastDirZ, 0, entry.lastDirX);
        _swayQuat.setFromAxisAngle(_swingAxis, entry.lastTheta);
        _activeQuat.multiplyQuaternions(_swayQuat, _yawQuat);
        _quat.slerpQuaternions(_idleQuat, _activeQuat, entry.releaseBlend);
      } else {
        _quat.copy(_idleQuat);
      }
    } else {
      _quat.copy(_idleQuat);
    }
  }

  const extension = Math.max(0, entry.lastGrip - entry.length) * entry.releaseBlend;
  _scale.set(1.0, entry.length + extension + VINE_ROPE_TAIL_EXT_M, 1.0);
  _mat4.compose(_pos, _quat, _scale);
}

/**
 * Build an ultra-lean instanced parkour renderer for a resolved course/world piece set.
 * Emits at most 11 archetype `InstancedMesh`es + 1 shared elevated-skirt `InstancedMesh`
 * + optional `vineRopeMesh`, `vineArchMesh`, `vinePostMesh`, and `thermalPlumeMesh` (max 16 drawables, `<= 18`).
 */
export function buildParkourMeshes(
  pieces: readonly ResolvedParkourPiece[],
  options: BuildParkourMeshesOptions = {},
): ParkourMeshesHandle {
  const initialPureFlow = options.pureFlow ?? false;
  const castShadow = options.castShadow ?? true;
  const receiveShadow = options.receiveShadow ?? true;

  const group = new THREE.Group();
  group.name = options.name ?? 'parkour_course_meshes';

  let ownDummyShadowTex: THREE.DataTexture | null = null;
  const getLocalDummyShadowMap = (): THREE.Texture => {
    if (!ownDummyShadowTex) {
      const data = new Uint8Array([255, 255, 255, 255]);
      ownDummyShadowTex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
      ownDummyShadowTex.needsUpdate = true;
    }
    return ownDummyShadowTex;
  };
  const resolvedContactAO = options.contactAOUniforms ?? createContactAOUniforms();
  const nearCfg = options.nearShadowUniforms;
  const medium = waterMedium(options.biomeId ?? pieces[0]?.biomeTag ?? 'aurelia_mesa');
  const waterLevel = pieces.reduce((level, p) => Math.max(level, p.waterY), -1000);

  const sharedUniforms: ParkourCueUniforms = {
    uPureFlowDim: { value: initialPureFlow ? PARKOUR_PURE_FLOW_DIM_FACTOR : 1.0 },
    uParkourTime: { value: 0 },
    uPierWater: { value: new THREE.Vector3(waterLevel, medium.volcanic, medium.polar) },
    uPierHaze: { value: medium.haze },
    deckScan: loadScan('deck'),
    frostScan: pieces.some(p => p.kind === 'ice_wall' || p.kind === 'snow_cushion')
      ? loadScan('aurora_fjord') : undefined,
    uContactOccluders: resolvedContactAO.uContactOccluders,
    uContactFade: resolvedContactAO.uContactFade,
    uBootAxis: resolvedContactAO.uBootAxis,
    uNearSunShadowMap: nearCfg?.uNearSunShadowMap ?? { value: getLocalDummyShadowMap() },
    uNearSunShadowMatrix: nearCfg?.uNearSunShadowMatrix ?? { value: new THREE.Matrix4() },
    uHasNearSunShadow: nearCfg?.uHasNearSunShadow ?? { value: 0.0 },
    uNearShadowRadius: nearCfg?.uNearShadowRadius ?? { value: 18.0 },
    uNearShadowCenter: nearCfg?.uNearShadowCenter ?? { value: new THREE.Vector3() },
    uShadowTapCount: nearCfg?.uShadowTapCount ?? { value: 9.0 },
  };

  // Group pieces cleanly by ParkourPieceKind in canonical order.
  const buckets = new Map<ParkourPieceKind, ResolvedParkourPiece[]>();
  for (const piece of pieces) {
    let list = buckets.get(piece.kind);
    if (!list) {
      list = [];
      buckets.set(piece.kind, list);
    }
    list.push(piece);
  }

  const meshesByKind: Partial<Record<ParkourPieceKind, THREE.InstancedMesh>> = {};
  const ownedMeshes: THREE.InstancedMesh[] = [];
  const ownedMaterials: THREE.Material[] = [];
  const skirtEntries: SkirtInstanceEntry[] = [];
  const vineArchEntries: SkirtInstanceEntry[] = [];
  const vinePostEntries: SkirtInstanceEntry[] = [];
  const vineRopeEntries: VineRopeEntry[] = [];
  const thermalPlumeEntries: ThermalPlumeEntry[] = [];
  let totalInstances = 0;

  for (const kind of PARKOUR_PIECE_KINDS) {
    const groupPieces = buckets.get(kind);
    if (!groupPieces || groupPieces.length === 0) continue;

    // Chimney pairs render 2 wall instances per piece inside 1 InstancedMesh.
    const isChimney = kind === 'chimney_pair';
    const isElevated = ELEVATED_KINDS.has(kind);

    let instTotal = 0;
    if (isChimney) {
      for (const p of groupPieces) instTotal += deriveChimneyWalls(p).length;
    } else {
      instTotal = groupPieces.length;
    }
    if (instTotal === 0) continue;

    const geo = buildArchetypeGeometry(kind);
    const mat = makeMaterial(ARCHETYPE_MATERIAL_SPECS[kind], sharedUniforms);
    const cueStateArray = new Float32Array(instTotal * 4);
    const cueStateAttr = new THREE.InstancedBufferAttribute(cueStateArray, 4);
    const groundOffsetArray = new Float32Array(instTotal);
    const groundOffsetAttr = new THREE.InstancedBufferAttribute(groundOffsetArray, 1);
    geo.setAttribute('aCueState', cueStateAttr);
    geo.setAttribute('aGroundOffsetM', groundOffsetAttr);

    const mesh = new THREE.InstancedMesh(geo, mat, instTotal);
    mesh.name = `parkour_${kind}`;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.count = instTotal;

    let cursor = 0;
    for (const piece of groupPieces) {
      const cue = resolveDiegeticCue(piece, options.biomeId);
      _color.set(cue.colorHex);

      if (isChimney) {
        const walls = deriveChimneyWalls(piece);
        for (const wallObb of walls) {
          writeObbMatrix(wallObb);
          mesh.setMatrixAt(cursor, _mat4);
          mesh.setColorAt(cursor, _color);
          const off = cursor * 4;
          cueStateArray[off] = cue.cueStrength;
          cueStateArray[off + 1] = cue.styleCode;
          cueStateArray[off + 2] = cue.wetness;
          cueStateArray[off + 3] = wallObb.hy * 2;
          groundOffsetArray[cursor] = Math.max(0, piece.supportSurfaceY - (wallObb.cy - wallObb.hy));
          cursor++;
        }
      } else {
        writeObbMatrix(piece.obb);
        mesh.setMatrixAt(cursor, _mat4);
        mesh.setColorAt(cursor, _color);
        const off = cursor * 4;
        cueStateArray[off] = cue.cueStrength;
        cueStateArray[off + 1] = cue.styleCode;
        cueStateArray[off + 2] = cue.wetness;
        cueStateArray[off + 3] = piece.obb.hy * 2;
        groundOffsetArray[cursor] = isElevated
          ? -1.0
          : Math.max(0, piece.supportSurfaceY - (piece.obb.cy - piece.obb.hy));
        cursor++;

        if (kind === 'vine_anchor') {
          const slabBottomY = piece.obb.cy - piece.obb.hy;
          const ropeLen = Math.max(0.5, piece.ropeLength || 3.6);
          vineRopeEntries.push({
            pieceId: piece.id,
            x: piece.obb.cx,
            y: slabBottomY + 0.04,
            z: piece.obb.cz,
            length: ropeLen,
            yaw: piece.yaw,
            phase: vineRopeEntries.length * 1.7 + piece.x * 0.13 + piece.z * 0.11,
            cueStrength: cue.cueStrength,
            styleCode: cue.styleCode,
            wetness: cue.wetness,
            colorHex: cue.colorHex,
            releaseBlend: 0,
            lastGrip: ropeLen,
            lastTheta: 0,
            lastDirX: Math.sin(piece.yaw),
            lastDirZ: Math.cos(piece.yaw),
          });
        } else if (kind === 'thermal_vent') {
          const updraft = piece.updraftVy || 8.5;
          const plumeH = Math.max(4.8, Math.min(11.0, updraft * 0.72));
          thermalPlumeEntries.push({
            x: piece.obb.cx,
            y: piece.deckY - 0.08,
            z: piece.obb.cz,
            radius: Math.max(1.2, piece.obb.hx * 0.74),
            height: plumeH,
            phase: thermalPlumeEntries.length * 2.1 + piece.x * 0.17,
            sway: 0.18 + Math.min(0.24, updraft * 0.015),
            heatStrength: clamp01(Math.max(0.68, updraft / 10.0)),
          });
        }

        // Collect structural foundation stanchions for elevated kinds so zero pieces float.
        if (isElevated) {
          const slabBottomY = piece.obb.cy - piece.obb.hy;
          const skirtTopY = Math.min(piece.deckY - 0.01, slabBottomY + 0.02);
          const skirtBotY = piece.foundationBottomY;
          const skirtH = skirtTopY - skirtBotY;
          if (skirtH > 0.05) {
            const halfW = piece.obb.hx;
            const halfD = piece.obb.hz;
            const rx = Math.cos(piece.yaw);
            const rz = -Math.sin(piece.yaw);
            const fx = Math.sin(piece.yaw);
            const fz = Math.cos(piece.yaw);
            const isVine = kind === 'vine_anchor';
            const postW = isVine
              ? Math.min(0.34, Math.max(0.22, halfW * 0.24))
              : Math.min(kind === 'ledge' ? 0.44 : 0.32, Math.max(0.08, halfW * 0.24));
            const postD = isVine
              ? Math.min(0.34, Math.max(0.22, Math.min(halfD * 0.85, postW * 1.15)))
              : Math.min(kind === 'ledge' ? 0.44 : 0.32, Math.max(0.08, Math.min(halfD * 0.85, postW * 1.15)));
            const cy = (skirtBotY + skirtTopY) * 0.5;
            const skirtGroundOffset = Math.max(0, piece.supportSurfaceY - skirtBotY);
            const needsForeAftPairs = kind === 'ledge' && halfD * 2 >= 6.0;
            const insetZ = needsForeAftPairs
              ? Math.max(postD * 0.55 + 0.12, halfD * 0.10)
              : 0;
            const span = halfD - insetZ;
            const bays = needsForeAftPairs ? Math.ceil(2 * span / 15) : 0;
            const zOffsets = bays > 0
              ? Array.from({ length: bays + 1 }, (_, i) => span * (2 * i / bays - 1))
              : [0];
            if (isVine || halfW >= 0.42) {
              // Widen vine_anchor arch stanchions cleanly outside the pendulum swing lane.
              const inset = isVine
                ? Math.max(halfW - postW * 0.55, 1.95)
                : Math.max(0, Math.min(halfW * (needsForeAftPairs ? 0.79 : 0.68), halfW - postW * 0.55));
              const targetEntries = isVine ? vinePostEntries : skirtEntries;
              for (const zOff of zOffsets) {
                const ox = fx * zOff;
                const oz = fz * zOff;
                targetEntries.push(
                  {
                    x: piece.obb.cx - rx * inset + ox,
                    y: cy,
                    z: piece.obb.cz - rz * inset + oz,
                    sx: postW,
                    sy: skirtH,
                    sz: postD,
                    yaw: piece.yaw,
                    styleCode: cue.styleCode,
                    wetness: cue.wetness,
                    groundOffsetM: skirtGroundOffset,
                    colorHex: isVine ? cue.colorHex : undefined,
                  },
                  {
                    x: piece.obb.cx + rx * inset + ox,
                    y: cy,
                    z: piece.obb.cz + rz * inset + oz,
                    sx: postW,
                    sy: skirtH,
                    sz: postD,
                    yaw: piece.yaw,
                    styleCode: cue.styleCode,
                    wetness: cue.wetness,
                    groundOffsetM: skirtGroundOffset,
                    colorHex: isVine ? cue.colorHex : undefined,
                  },
                );
              }
              if (isVine && inset + postW * 0.5 > halfW + 0.02) {
                const beamSpan = (inset + postW * 0.5) * 2;
                vineArchEntries.push({
                  x: piece.obb.cx,
                  y: piece.obb.cy,
                  z: piece.obb.cz,
                  sx: beamSpan,
                  sy: Math.max(0.28, piece.obb.hy * 1.48),
                  sz: Math.max(0.24, Math.min(halfD * 0.72, postD * 1.05)),
                  yaw: piece.yaw,
                  styleCode: cue.styleCode,
                  wetness: cue.wetness,
                  groundOffsetM: -1.0,
                  colorHex: cue.colorHex,
                });
              }
            } else {
              for (const zOff of zOffsets) {
                skirtEntries.push({
                  x: piece.obb.cx + fx * zOff,
                  y: cy,
                  z: piece.obb.cz + fz * zOff,
                  sx: postW,
                  sy: skirtH,
                  sz: postD,
                  yaw: piece.yaw,
                  styleCode: cue.styleCode,
                  wetness: cue.wetness,
                  groundOffsetM: skirtGroundOffset,
                });
              }
            }
          }
        }
      }
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    cueStateAttr.needsUpdate = true;
    groundOffsetAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    meshesByKind[kind] = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(mat);
    totalInstances += instTotal;
  }

  let skirtMesh: THREE.InstancedMesh | null = null;
  if (skirtEntries.length > 0) {
    const skirtGeo = buildSkirtGeometry();
    const skirtMat = makeMaterial(SKIRT_MATERIAL_SPEC, sharedUniforms);
    const skirtCueArray = new Float32Array(skirtEntries.length * 4);
    const skirtCueAttr = new THREE.InstancedBufferAttribute(skirtCueArray, 4);
    const skirtGroundArray = new Float32Array(skirtEntries.length);
    const skirtGroundAttr = new THREE.InstancedBufferAttribute(skirtGroundArray, 1);
    skirtGeo.setAttribute('aCueState', skirtCueAttr);
    skirtGeo.setAttribute('aGroundOffsetM', skirtGroundAttr);

    const mesh = new THREE.InstancedMesh(skirtGeo, skirtMat, skirtEntries.length);
    mesh.name = 'parkour_foundation_skirts';
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.count = skirtEntries.length;

    _color.setHex(0x727a82);
    for (let i = 0; i < skirtEntries.length; i++) {
      const e = skirtEntries[i];
      _pos.set(e.x, e.y, e.z);
      _quat.setFromAxisAngle(_UP, e.yaw);
      _scale.set(e.sx, e.sy, e.sz);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
      mesh.setColorAt(i, _color);
      const off = i * 4;
      skirtCueArray[off] = 0.0;
      skirtCueArray[off + 1] = e.styleCode;
      skirtCueArray[off + 2] = e.wetness;
      skirtCueArray[off + 3] = e.sy;
      skirtGroundArray[i] = e.groundOffsetM;
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    skirtCueAttr.needsUpdate = true;
    skirtGroundAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    skirtMesh = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(skirtMat);
    totalInstances += skirtEntries.length;
  }

  let vineArchMesh: THREE.InstancedMesh | null = null;
  if (vineArchEntries.length > 0) {
    const archGeo = buildVineArchGeometry();
    const archMat = makeMaterial(VINE_ARCH_MATERIAL_SPEC, sharedUniforms);
    const archCueArray = new Float32Array(vineArchEntries.length * 4);
    const archCueAttr = new THREE.InstancedBufferAttribute(archCueArray, 4);
    const archGroundArray = new Float32Array(vineArchEntries.length);
    const archGroundAttr = new THREE.InstancedBufferAttribute(archGroundArray, 1);
    archGeo.setAttribute('aCueState', archCueAttr);
    archGeo.setAttribute('aGroundOffsetM', archGroundAttr);

    const mesh = new THREE.InstancedMesh(archGeo, archMat, vineArchEntries.length);
    mesh.name = 'parkour_vine_arches';
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.count = vineArchEntries.length;

    for (let i = 0; i < vineArchEntries.length; i++) {
      const e = vineArchEntries[i];
      _pos.set(e.x, e.y, e.z);
      _quat.setFromAxisAngle(_UP, e.yaw);
      _scale.set(e.sx, e.sy, e.sz);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
      _color.set(e.colorHex ?? '#6dd17f');
      mesh.setColorAt(i, _color);
      const off = i * 4;
      archCueArray[off] = 0.85;
      archCueArray[off + 1] = e.styleCode;
      archCueArray[off + 2] = e.wetness;
      archCueArray[off + 3] = e.sy;
      archGroundArray[i] = -1.0;
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    archCueAttr.needsUpdate = true;
    archGroundAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    vineArchMesh = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(archMat);
    totalInstances += vineArchEntries.length;
  }

  let vinePostMesh: THREE.InstancedMesh | null = null;
  if (vinePostEntries.length > 0) {
    const postGeo = buildVinePostGeometry();
    const postMat = makeMaterial(VINE_ARCH_MATERIAL_SPEC, sharedUniforms);
    const postCueArray = new Float32Array(vinePostEntries.length * 4);
    const postCueAttr = new THREE.InstancedBufferAttribute(postCueArray, 4);
    const postGroundArray = new Float32Array(vinePostEntries.length);
    const postGroundAttr = new THREE.InstancedBufferAttribute(postGroundArray, 1);
    postGeo.setAttribute('aCueState', postCueAttr);
    postGeo.setAttribute('aGroundOffsetM', postGroundAttr);

    const mesh = new THREE.InstancedMesh(postGeo, postMat, vinePostEntries.length);
    mesh.name = 'parkour_vine_posts';
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.count = vinePostEntries.length;

    for (let i = 0; i < vinePostEntries.length; i++) {
      const e = vinePostEntries[i];
      _pos.set(e.x, e.y, e.z);
      _quat.setFromAxisAngle(_UP, e.yaw);
      _scale.set(e.sx, e.sy, e.sz);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
      _color.set(e.colorHex ?? '#6dd17f');
      mesh.setColorAt(i, _color);
      const off = i * 4;
      postCueArray[off] = 0.55;
      postCueArray[off + 1] = e.styleCode;
      postCueArray[off + 2] = e.wetness;
      postCueArray[off + 3] = e.sy;
      postGroundArray[i] = e.groundOffsetM;
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    postCueAttr.needsUpdate = true;
    postGroundAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    vinePostMesh = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(postMat);
    totalInstances += vinePostEntries.length;
  }

  let vineRopeMesh: THREE.InstancedMesh | null = null;
  let ropeLengths: THREE.InstancedBufferAttribute | null = null;
  if (vineRopeEntries.length > 0) {
    const ropeGeo = buildVineRopeGeometry();
    const ropeMat = makeMaterial(VINE_ROPE_MATERIAL_SPEC, sharedUniforms);
    const ropeCueArray = new Float32Array(vineRopeEntries.length * 4);
    const ropeCueAttr = new THREE.InstancedBufferAttribute(ropeCueArray, 4);
    const ropeGroundArray = new Float32Array(vineRopeEntries.length);
    const ropeGroundAttr = new THREE.InstancedBufferAttribute(ropeGroundArray, 1);
    ropeLengths = ropeGroundAttr.setUsage(THREE.DynamicDrawUsage);
    ropeGeo.setAttribute('aCueState', ropeCueAttr);
    ropeGeo.setAttribute('aGroundOffsetM', ropeGroundAttr);

    const mesh = new THREE.InstancedMesh(ropeGeo, ropeMat, vineRopeEntries.length);
    mesh.name = 'parkour_vine_ropes';
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.count = vineRopeEntries.length;

    for (let i = 0; i < vineRopeEntries.length; i++) {
      const e = vineRopeEntries[i];
      writeVineRopeMatrix(e, 0, null, 0);
      mesh.setMatrixAt(i, _mat4);
      _color.set(e.colorHex);
      mesh.setColorAt(i, _color);
      const off = i * 4;
      ropeCueArray[off] = e.cueStrength;
      ropeCueArray[off + 1] = e.styleCode;
      ropeCueArray[off + 2] = e.wetness;
      ropeCueArray[off + 3] = e.length + VINE_ROPE_TAIL_EXT_M;
      ropeGroundArray[i] = -1.0;
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    ropeCueAttr.needsUpdate = true;
    ropeGroundAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    vineRopeMesh = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(ropeMat);
    totalInstances += vineRopeEntries.length;
  }

  let thermalPlumeMesh: THREE.InstancedMesh | null = null;
  if (thermalPlumeEntries.length > 0) {
    const plumeGeo = buildThermalPlumeGeometry();
    const plumeMetaArray = new Float32Array(thermalPlumeEntries.length * 4);
    const plumeMetaAttr = new THREE.InstancedBufferAttribute(plumeMetaArray, 4);
    plumeGeo.setAttribute('aPlumeMeta', plumeMetaAttr);

    const plumeMat = new THREE.ShaderMaterial({
      vertexShader: PARKOUR_THERMAL_PLUME_VERT,
      fragmentShader: PARKOUR_THERMAL_PLUME_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        uPureFlowDim: sharedUniforms.uPureFlowDim,
        uParkourTime: sharedUniforms.uParkourTime,
      },
    });

    const mesh = new THREE.InstancedMesh(plumeGeo, plumeMat, thermalPlumeEntries.length);
    mesh.name = 'parkour_thermal_plumes';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 3;
    mesh.count = thermalPlumeEntries.length;

    for (let i = 0; i < thermalPlumeEntries.length; i++) {
      const e = thermalPlumeEntries[i];
      _pos.set(e.x, e.y, e.z);
      _quat.identity();
      _scale.set(e.radius, e.height, e.radius);
      _mat4.compose(_pos, _quat, _scale);
      mesh.setMatrixAt(i, _mat4);
      const off = i * 4;
      plumeMetaArray[off] = e.phase;
      plumeMetaArray[off + 1] = e.sway;
      plumeMetaArray[off + 2] = e.heatStrength;
      plumeMetaArray[off + 3] = e.height;
    }

    mesh.instanceMatrix.needsUpdate = true;
    plumeMetaAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    thermalPlumeMesh = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(plumeMat);
    totalInstances += thermalPlumeEntries.length;
  }

  let pureFlowEnabled = initialPureFlow;
  let disposed = false;
  const pads = buckets.get('springboard');
  const padMesh = meshesByKind.springboard;
  const padAges = pads ? new Float32Array(pads.length).fill(1) : undefined;
  let lastSpring: string | undefined;

  const handle: ParkourMeshesHandle = {
    group,
    meshesByKind,
    skirtMesh,
    vineRopeMesh,
    vineArchMesh,
    vinePostMesh,
    thermalPlumeMesh,
    drawableCount: ownedMeshes.length,
    instanceCount: totalInstances,
    get pureFlowEnabled() {
      return pureFlowEnabled;
    },
    uniforms: sharedUniforms,

    setPureFlow(enabled: boolean): void {
      if (disposed) return;
      pureFlowEnabled = Boolean(enabled);
      // Single dim multiplier via uPureFlowDim (never double-multiply mat.emissiveIntensity).
      sharedUniforms.uPureFlowDim.value = pureFlowEnabled ? PARKOUR_PURE_FLOW_DIM_FACTOR : 1.0;
    },

    setContactOccluders(input: ContactOccludersInput): void {
      if (disposed) return;
      updateContactOccluders(sharedUniforms, input);
    },

    setNearSunShadow(
      shadowMap: THREE.Texture | null,
      shadowMatrix: THREE.Matrix4,
      enabled: boolean,
      center?: { x: number; y: number; z: number } | null,
      radiusM?: number
    ): void {
      if (disposed) return;
      sharedUniforms.uNearSunShadowMap.value = shadowMap ?? getLocalDummyShadowMap();
      sharedUniforms.uNearSunShadowMatrix.value.copy(shadowMatrix);
      sharedUniforms.uHasNearSunShadow.value = enabled && shadowMap ? 1.0 : 0.0;
      if (center && Number.isFinite(center.x) && Number.isFinite(center.y) && Number.isFinite(center.z)) {
        sharedUniforms.uNearShadowCenter.value.set(center.x, center.y, center.z);
      }
      if (typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0) {
        sharedUniforms.uNearShadowRadius.value = radiusM;
      }
    },

    setShadowTapCount(taps: number): void {
      if (disposed) return;
      if (typeof taps === 'number' && Number.isFinite(taps)) {
        sharedUniforms.uShadowTapCount.value = Math.max(1, Math.min(9, Math.round(taps)));
      }
    },

    update(dtSec: number, activeVine?: ActiveVinePendulum | null, springId?: string, runner?: Readonly<OnFootState>): void {
      if (disposed) return;
      if (!Number.isFinite(dtSec) || dtSec <= 0) return;
      const clampedDt = Math.min(dtSec, 0.25);
      sharedUniforms.uParkourTime.value += clampedDt;
      if (pads && padMesh && padAges) {
        // Read the contact once, even when several frames share the ID.
        // Scaling about the foundation keeps shadows and contact lights
        // in the same place as the pressure plate throughout its stroke.
        for (let i = 0; i < pads.length; i++) {
          const pad = pads[i];
          if (springId !== lastSpring && pad.id === springId) padAges[i] = 0;
          else if (padAges[i] < .38) padAges[i] += clampedDt;
          else continue;
          const t = padAges[i];
          const travel = t < .38 ? .135 * Math.exp(-12 * t) * (.54 + .46 * Math.cos(40 * t)) : 0;
          const b = pad.obb;
          writeObbMatrix(b);
          _mat4.elements[5] = 2 * b.hy - travel;
          _mat4.elements[13] = b.cy - travel * .5;
          padMesh.setMatrixAt(i, _mat4);
          padMesh.instanceMatrix.needsUpdate = true;
        }
        lastSpring = springId;
      }
      if (vineRopeMesh && ropeLengths && vineRopeEntries.length > 0) {
        const t = sharedUniforms.uParkourTime.value;
        for (let i = 0; i < vineRopeEntries.length; i++) {
          const rope = vineRopeEntries[i];
          writeVineRopeMatrix(rope, t, activeVine, clampedDt, runner);
          // The first rope is still settling when a runner catches the next.
          const slack = (rope.length - rope.lastGrip) * rope.releaseBlend;
          const offset = slack > 0
            ? Math.fround(-1 - (rope.length - slack + VINE_ROPE_TAIL_EXT_M)) : -1;
          if (ropeLengths.getX(i) !== offset) {
            ropeLengths.setX(i, offset);
            ropeLengths.needsUpdate = true;
          }
          vineRopeMesh.setMatrixAt(i, _mat4);
        }
        vineRopeMesh.instanceMatrix.needsUpdate = true;
      }
    },

    getMeshForKind(kind: ParkourPieceKind): THREE.InstancedMesh | undefined {
      return meshesByKind[kind];
    },

    getDrawableCount(): number {
      return disposed ? 0 : ownedMeshes.length;
    },

    isDisposed(): boolean {
      return disposed;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      sharedUniforms.deckScan?.dispose();
      sharedUniforms.frostScan?.dispose();
      for (let i = 0; i < ownedMeshes.length; i++) {
        const mesh = ownedMeshes[i];
        group.remove(mesh);
        mesh.geometry.dispose();
        ownedMaterials[i].dispose();
        mesh.dispose();
      }
      ownedMeshes.length = 0;
      ownedMaterials.length = 0;
      vineRopeEntries.length = 0;
      vinePostEntries.length = 0;
      if (ownDummyShadowTex) {
        ownDummyShadowTex.dispose();
        ownDummyShadowTex = null;
      }
      skirtMesh = null;
      vineRopeMesh = null;
      ropeLengths = null;
      vineArchMesh = null;
      vinePostMesh = null;
      thermalPlumeMesh = null;
      handle.skirtMesh = null;
      handle.vineRopeMesh = null;
      handle.vineArchMesh = null;
      handle.vinePostMesh = null;
      handle.thermalPlumeMesh = null;
      handle.drawableCount = 0;
      handle.instanceCount = 0;
      for (const kind of PARKOUR_PIECE_KINDS) {
        delete meshesByKind[kind];
      }
    },
  };

  return handle;
}
