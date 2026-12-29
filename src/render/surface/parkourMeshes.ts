import * as THREE from 'three';
import type { TerrainBiomeId } from '../../sim/terrain';
import type {
  ParkourPieceKind,
  ResolvedParkourPiece,
  WorldOBB,
} from '../../sim/surface/parkourTypes';

/** Strict upper bound on drawables produced for any single world. */
export const PARKOUR_MAX_DRAWABLES = 18;
/** Strict upper bound on emissiveIntensity (kept far below bloom threshold). */
export const PARKOUR_MAX_EMISSIVE_INTENSITY = 0.45;
/** Scene bloom threshold referenced by renderer budget checks. */
export const PARKOUR_BLOOM_THRESHOLD = 0.94;
/** Residual Runner's Vision cue intensity multiplier while Pure Flow (V) is active. */
export const PARKOUR_PURE_FLOW_DIM_FACTOR = 0.16;
/** Shared WebGL2 program cache key so all parkour archetypes compile as one program. */
export const PARKOUR_PROGRAM_CACHE_KEY = 'parkour-diegetic-pbr-v1';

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

export interface ParkourCueUniforms {
  uPureFlowDim: { value: number };
  uParkourTime: { value: number };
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
}

export interface ParkourMeshesHandle {
  group: THREE.Group;
  meshesByKind: Partial<Record<ParkourPieceKind, THREE.InstancedMesh>>;
  skirtMesh: THREE.InstancedMesh | null;
  drawableCount: number;
  instanceCount: number;
  readonly pureFlowEnabled: boolean;
  uniforms: ParkourCueUniforms;
  setPureFlow(enabled: boolean): void;
  update(dtSec: number): void;
  getMeshForKind(kind: ParkourPieceKind): THREE.InstancedMesh | undefined;
  getDrawableCount(): number;
  isDisposed(): boolean;
  dispose(): void;
}

interface ArchetypeMaterialSpec {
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
 * All emissiveIntensity values stay strictly <= 0.42 (<= 0.45 cap, << 0.94 bloom).
 */
const ARCHETYPE_MATERIAL_SPECS: Record<ParkourPieceKind, ArchetypeMaterialSpec> = {
  wall: { baseColor: 0x9b968e, roughness: 0.86, metalness: 0.04, emissiveIntensity: 0.30 },
  vault_block: { baseColor: 0xa29c92, roughness: 0.82, metalness: 0.05, emissiveIntensity: 0.36 },
  vault_rail: { baseColor: 0x6f7780, roughness: 0.36, metalness: 0.72, emissiveIntensity: 0.38 },
  ledge: { baseColor: 0x948d83, roughness: 0.84, metalness: 0.05, emissiveIntensity: 0.36 },
  springboard: { baseColor: 0x566470, roughness: 0.38, metalness: 0.62, emissiveIntensity: 0.42 },
  hex_pillar: { baseColor: 0x4f4b48, roughness: 0.88, metalness: 0.08, emissiveIntensity: 0.34 },
  vine_anchor: { baseColor: 0x6b5842, roughness: 0.90, metalness: 0.02, emissiveIntensity: 0.34 },
  snow_cushion: { baseColor: 0xdce6ee, roughness: 0.90, metalness: 0.0, emissiveIntensity: 0.28 },
  thermal_vent: { baseColor: 0x423c3a, roughness: 0.91, metalness: 0.06, emissiveIntensity: 0.42 },
  ice_wall: { baseColor: 0x9ec8d8, roughness: 0.24, metalness: 0.08, emissiveIntensity: 0.36 },
  chimney_pair: { baseColor: 0x878079, roughness: 0.87, metalness: 0.05, emissiveIntensity: 0.32 },
};

const SKIRT_MATERIAL_SPEC: ArchetypeMaterialSpec = {
  baseColor: 0x5c5854,
  roughness: 0.88,
  metalness: 0.14,
  emissiveIntensity: 0.0,
};

interface BiomePalette {
  style: ParkourCueStyleId;
  cueHex: string;
  baseWetness: number;
}

const BIOME_PALETTES: Record<TerrainBiomeId, BiomePalette> = {
  aurelia_mesa: { style: 'chalk', cueHex: '#ede5d5', baseWetness: 0.05 },
  calypso_canyon: { style: 'lichen', cueHex: '#94d491', baseWetness: 0.14 },
  saturnia_spires: { style: 'amber-rim', cueHex: '#e6b16a', baseWetness: 0.0 },
  hyperion_trench: { style: 'foam', cueHex: '#86dfd4', baseWetness: 0.34 },
  orrery_lab: { style: 'chalk', cueHex: '#d9d3c4', baseWetness: 0.04 },
  obsidian_caldera: { style: 'amber-rim', cueHex: '#eb9a4a', baseWetness: 0.0 },
  aurora_fjord: { style: 'glacier-sheen', cueHex: '#9ee8f5', baseWetness: 0.16 },
  orion_ridge: { style: 'glacier-sheen', cueHex: '#b8e1f0', baseWetness: 0.08 },
};

/**
 * Shared vertex declarations injected before `void main()`.
 * Reads `instanceColor` directly so the body stays neutral while only the
 * edge-trim mask adopts the diegetic Runner's Vision cue hue.
 */
export const PARKOUR_CUE_VERTEX_PARS = /* glsl */ `
attribute float aCueMask;
attribute vec4 aCueState;
varying float vPkCueMask;
varying vec4 vPkCueState;
varying vec3 vPkLocalPos;
varying vec3 vPkInstColor;
`;

export const PARKOUR_CUE_VERTEX_BODY = /* glsl */ `
vPkCueMask = aCueMask;
vPkCueState = aCueState;
vPkLocalPos = position;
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
varying float vPkCueMask;
varying vec4 vPkCueState;
varying vec3 vPkLocalPos;
varying vec3 vPkInstColor;

float pkHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec3 pkBiomeBodyTint(vec3 baseRgb, float styleCode) {
  if (styleCode < 0.5) return baseRgb;
  if (styleCode < 1.5) return mix(baseRgb, baseRgb * vec3(0.84, 0.96, 1.06), 0.34);
  if (styleCode < 2.5) return mix(baseRgb, baseRgb * vec3(0.76, 0.70, 0.64), 0.32);
  if (styleCode < 3.5) return mix(baseRgb, baseRgb * vec3(0.78, 0.92, 0.94), 0.28);
  return mix(baseRgb, baseRgb * vec3(0.86, 0.95, 0.80), 0.30);
}

vec3 pkEvalTrimColor(vec3 bodyBase, vec3 cueTint, vec4 cueState, float cueMask, vec3 localPos) {
  float cueStrength = clamp(cueState.x, 0.0, 1.0);
  float styleCode = cueState.y;
  float wetness = clamp(cueState.z, 0.0, 1.0);
  float heightM = max(cueState.w, 0.2);

  vec3 body = pkBiomeBodyTint(bodyBase, styleCode);

  // Subtle world-scale foundation contact darkening (zero floating seam).
  float distFromBottomM = (localPos.y + 0.5) * heightM;
  float baseAO = mix(0.68, 1.0, smoothstep(0.0, 0.95, distFromBottomM));
  body *= baseAO;

  // Dampen body albedo near water lines.
  body *= mix(1.0, 0.76, wetness * 0.62);

  // Micro mineral grain breaks up flat matte slabs with zero texture fetch.
  float grain = pkHash21(floor((localPos.xz + vec2(localPos.y * 1.73, localPos.y * 0.91)) * 22.0));
  body *= 0.95 + 0.08 * grain;

  float dimMix = mix(0.45, 1.0, clamp(uPureFlowDim, 0.0, 1.0));
  float trimWeight = clamp(cueMask * (0.28 + 0.64 * cueStrength) * dimMix, 0.0, 0.90);

  // Subtle style-specific patina modulation on the trim strip.
  float shimmer = 0.94 + 0.06 * sin(uParkourTime * 2.1 + localPos.x * 6.0 + localPos.z * 6.0);
  vec3 naturalEdge = cueTint;
  if (styleCode > 1.5 && styleCode < 2.5) {
    // Amber rim gets gentle volcanic warmth breathing.
    naturalEdge = mix(cueTint, vec3(0.96, 0.68, 0.34), 0.20 * shimmer);
  } else if (styleCode > 0.5 && styleCode < 1.5) {
    // Glacier sheen shifts cooler toward crisp skylight cyan.
    naturalEdge = mix(cueTint, vec3(0.76, 0.95, 1.0), 0.22 * shimmer);
  } else if (styleCode > 2.5 && styleCode < 3.5) {
    // Sea-foam edge shimmer.
    naturalEdge = mix(cueTint, vec3(0.72, 0.96, 0.92), 0.25 * shimmer);
  }

  return clamp(mix(body, naturalEdge, trimWeight), 0.0, 1.0);
}

float pkEvalRoughness(float baseRough, vec4 cueState, float cueMask) {
  float styleCode = cueState.y;
  float wetness = clamp(cueState.z, 0.0, 1.0);
  float r = mix(baseRough, max(0.18, baseRough * 0.48), wetness * 0.72);
  if (cueMask > 0.05) {
    if (styleCode < 0.5) {
      // Matte mineral chalk edge lip.
      r = mix(r, 0.92, clamp(cueMask * 0.75, 0.0, 1.0));
    } else if (styleCode < 1.5) {
      // Glacier ice sheen stays crisp and glossy.
      r = mix(r, 0.20, clamp(cueMask * 0.70, 0.0, 1.0));
    } else if (styleCode > 2.5 && styleCode < 3.5) {
      // Sea-foam cushion lip.
      r = mix(r, 0.34, clamp(cueMask * 0.55, 0.0, 1.0));
    }
  }
  return clamp(r, 0.08, 1.0);
}

vec3 pkEvalCueEmissive(vec3 baseEmissive, vec3 cueTint, vec4 cueState, float cueMask, vec3 localPos) {
  float mask = clamp(cueMask, 0.0, 1.0);
  float strength = clamp(cueState.x, 0.0, 1.0);
  float flowDim = clamp(uPureFlowDim, 0.0, 1.0);
  if (mask <= 0.01 || strength <= 0.01 || flowDim <= 0.01) {
    return vec3(0.0);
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
  // Strict cap <= 1.0 * material.emissiveIntensity (always <= 0.45, << 0.94 bloom).
  float weight = clamp(mask * strength * flowDim * stylePulse, 0.0, 1.0);
  return baseEmissive * cueTint * weight;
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
      cueStrength = 0.58;
      tintBlend = 0.22;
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
      cueStrength = 0.80;
      tintBlend = 0.36;
      break;
    case 'vault_rail':
      style = palette.style === 'glacier-sheen' ? 'glacier-sheen' : 'chalk';
      cueStrength = 0.82;
      tintBlend = 0.38;
      break;
    case 'vault_block':
      cueStrength = 0.80;
      tintBlend = 0.36;
      break;
    case 'ledge':
      cueStrength = 0.78;
      tintBlend = 0.34;
      break;
    case 'chimney_pair':
      cueStrength = 0.74;
      tintBlend = 0.30;
      break;
    case 'wall':
    default:
      cueStrength = 0.68;
      tintBlend = 0.28;
      break;
  }

  _tmpColorA.set(palette.cueHex);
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
  if (maxC > 0.92) {
    const scale = 0.92 / maxC;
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
): void {
  if (appliedMaterials.has(mat)) return;
  appliedMaterials.set(mat, true);

  mat.customProgramCacheKey = () => PARKOUR_PROGRAM_CACHE_KEY;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPureFlowDim = sharedUniforms.uPureFlowDim;
    shader.uniforms.uParkourTime = sharedUniforms.uParkourTime;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PARKOUR_CUE_VERTEX_PARS}`)
      .replace('#include <color_vertex>', `#include <color_vertex>\n${PARKOUR_CUE_VERTEX_BODY}`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARKOUR_CUE_FRAGMENT_PARS}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `diffuseColor.rgb = pkEvalTrimColor(diffuseColor.rgb, vPkInstColor, vPkCueState, vPkCueMask, vPkLocalPos);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>\nroughnessFactor = pkEvalRoughness(roughnessFactor, vPkCueState, vPkCueMask);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>\ntotalEmissiveRadiance = pkEvalCueEmissive(totalEmissiveRadiance, vPkInstColor, vPkCueState, vPkCueMask, vPkLocalPos);`,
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
    const ny = upward ? 1 : -1;
    const center: Vec3Tuple = [0, y, 0];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const p1: Vec3Tuple = [ring[i][0], y, ring[i][1]];
      const p2: Vec3Tuple = [ring[j][0], y, ring[j][1]];
      this.tri(
        center,
        upward ? p2 : p1,
        upward ? p1 : p2,
        [0.5, 0.5],
        [ring[j][0] + 0.5, ring[j][1] + 0.5],
        [ring[i][0] + 0.5, ring[i][1] + 0.5],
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
      // Foundation plinth + mid wall + diegetic horizontal runner stripe + crisp upper lip
      b.box(-0.5, 0.5, -0.5, -0.34, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.5, 0.5, -0.34, 0.28, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.28, 0.37, -0.5, 0.5, 1.0, 0.85, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.37, 0.5, -0.5, 0.5, 0.0, 0.0, 0.38, 0.0, true, false);
      break;
    }
    case 'vault_block': {
      // Solid grounded pedestal with recessed mid waist and vivid top vault grab band
      b.box(-0.5, 0.5, -0.5, -0.30, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.48, 0.48, -0.30, 0.30, -0.48, 0.48, 0.0, 0.0, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.30, 0.5, -0.5, 0.5, 0.72, 1.0, 0.34, 0.0, true, false);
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
      // Cantilevered architectural deck slab (elevated; scaled to piece.obb exact slabH)
      b.box(-0.48, 0.48, -0.5, -0.10, -0.48, 0.48, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.5, 0.5, -0.10, 0.5, -0.5, 0.5, 0.85, 1.0, 0.24, 0.0, true, false);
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
      const crownRing = makeHexRing(0.49, 0.49 * invZ);
      b.ringBand(baseRing, -0.5, baseRing, 0.36, 0.0);
      b.ringBand(baseRing, 0.36, crownRing, 0.5, 1.0);
      b.capRing(crownRing, 0.5, true, 0.24);
      b.capRing(baseRing, -0.5, false, 0.0);
      break;
    }
    case 'vine_anchor': {
      // Overhead timber/karst beam with central sunlit lichen tie-collar
      b.box(-0.5, -0.22, -0.44, 0.44, -0.44, 0.44, 0.25, 0.0, 0.0, 0.0);
      b.box(0.22, 0.5, -0.44, 0.44, -0.44, 0.44, 0.25, 0.0, 0.0, 0.0);
      b.box(-0.22, 0.22, -0.5, 0.5, -0.5, 0.5, 0.72, 1.0, 0.85, 0.65);
      break;
    }
    case 'snow_cushion': {
      // Grounded snowbank with soft chamfered shoulders converging to flat landing crown at +0.5
      const outer = makeOctRing(0.5, 0.5);
      const mid = makeOctRing(0.49, 0.49);
      const top = makeOctRing(0.39, 0.39);
      b.ringBand(outer, -0.5, mid, 0.16, 0.0);
      b.ringBand(mid, 0.16, top, 0.5, 0.76);
      b.capRing(top, 0.5, true, 0.14);
      b.capRing(outer, -0.5, false, 0.0);
      break;
    }
    case 'thermal_vent': {
      // Octagonal volcanic cone with glowing recessed caldera rim & exact +0.5 flat lip
      const outerBot = makeOctRing(0.5, 0.5);
      const outerMid = makeOctRing(0.46, 0.46);
      const outerTop = makeOctRing(0.40, 0.40);
      const innerTop = makeOctRing(0.26, 0.26);
      const innerBot = makeOctRing(0.18, 0.18);

      b.ringBand(outerBot, -0.5, outerMid, 0.28, 0.0);
      b.ringBand(outerMid, 0.28, outerTop, 0.5, 0.86);
      // Flat rim ring between outerTop and innerTop at exact y = +0.5
      const n = outerTop.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        b.quad(
          [outerTop[i][0], 0.5, outerTop[i][1]],
          [outerTop[j][0], 0.5, outerTop[j][1]],
          [innerTop[j][0], 0.5, innerTop[j][1]],
          [innerTop[i][0], 0.5, innerTop[i][1]],
          0.95,
          [0, 1, 0],
        );
        // Inner glowing throat sloping down toward caldera core
        const midX = (innerTop[i][0] + innerTop[j][0]) * 0.5;
        const midZ = (innerTop[i][1] + innerTop[j][1]) * 0.5;
        b.quad(
          [innerTop[i][0], 0.5, innerTop[i][1]],
          [innerTop[j][0], 0.5, innerTop[j][1]],
          [innerBot[j][0], 0.28, innerBot[j][1]],
          [innerBot[i][0], 0.28, innerBot[i][1]],
          1.0,
          [-midX, 0.4, -midZ],
        );
      }
      b.capRing(innerBot, 0.28, true, 1.0);
      b.capRing(outerBot, -0.5, false, 0.0);
      break;
    }
    case 'ice_wall': {
      // Crystalline faceted glacial wall keeping outer contact bounds strictly at ±0.5
      b.box(-0.5, 0.5, -0.5, -0.32, -0.5, 0.5, 0.0, 0.0, 0.0, 0.0, false, true);
      b.box(-0.5, 0.5, -0.32, 0.30, -0.5, 0.5, 0.22, 0.16, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.30, 0.40, -0.5, 0.5, 1.0, 0.88, 0.0, 0.0, true, true);
      b.box(-0.5, 0.5, 0.40, 0.5, -0.5, 0.5, 0.55, 0.42, 0.46, 0.0, true, false);
      // Tilt mid-band normals slightly in opposing facets for icy crystalline sheen
      const geo = b.build();
      const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
      const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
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

function makeMaterial(
  spec: ArchetypeMaterialSpec,
  sharedUniforms: ParkourCueUniforms,
  initialPureFlow: boolean,
): THREE.MeshStandardMaterial {
  const baseEmissive = Math.min(PARKOUR_MAX_EMISSIVE_INTENSITY, Math.max(0, spec.emissiveIntensity));
  const mat = new THREE.MeshStandardMaterial({
    color: spec.baseColor,
    roughness: spec.roughness,
    metalness: spec.metalness,
    emissive: 0xffffff,
    emissiveIntensity: initialPureFlow ? baseEmissive * PARKOUR_PURE_FLOW_DIM_FACTOR : baseEmissive,
    vertexColors: false,
    side: spec.side ?? THREE.FrontSide,
  });
  mat.userData.baseEmissiveIntensity = baseEmissive;
  applyParkourShaderPatch(mat, sharedUniforms);
  return mat;
}

const _UP = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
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
}

/**
 * Build an ultra-lean instanced parkour renderer for a resolved course/world piece set.
 * Emits at most 11 archetype `InstancedMesh`es + 1 shared elevated-skirt `InstancedMesh`
 * (max 12 drawables, strictly `<= 18`).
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

  const sharedUniforms: ParkourCueUniforms = {
    uPureFlowDim: { value: initialPureFlow ? PARKOUR_PURE_FLOW_DIM_FACTOR : 1.0 },
    uParkourTime: { value: 0 },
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
  const ownedMaterials: THREE.MeshStandardMaterial[] = [];
  const skirtEntries: SkirtInstanceEntry[] = [];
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
    const mat = makeMaterial(ARCHETYPE_MATERIAL_SPECS[kind], sharedUniforms, initialPureFlow);
    const cueStateArray = new Float32Array(instTotal * 4);
    const cueStateAttr = new THREE.InstancedBufferAttribute(cueStateArray, 4);
    geo.setAttribute('aCueState', cueStateAttr);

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
        cursor++;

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
            const postW = Math.min(0.32, Math.max(0.08, halfW * 0.24));
            const postD = Math.min(0.32, Math.max(0.08, Math.min(halfD * 0.85, postW * 1.15)));
            const cy = (skirtBotY + skirtTopY) * 0.5;
            if (halfW >= 0.42) {
              const inset = Math.max(0.0, Math.min(halfW * 0.68, halfW - postW * 0.55));
              skirtEntries.push(
                {
                  x: piece.obb.cx - rx * inset,
                  y: cy,
                  z: piece.obb.cz - rz * inset,
                  sx: postW,
                  sy: skirtH,
                  sz: postD,
                  yaw: piece.yaw,
                  styleCode: cue.styleCode,
                  wetness: cue.wetness,
                },
                {
                  x: piece.obb.cx + rx * inset,
                  y: cy,
                  z: piece.obb.cz + rz * inset,
                  sx: postW,
                  sy: skirtH,
                  sz: postD,
                  yaw: piece.yaw,
                  styleCode: cue.styleCode,
                  wetness: cue.wetness,
                },
              );
            } else {
              skirtEntries.push({
                x: piece.obb.cx,
                y: cy,
                z: piece.obb.cz,
                sx: postW,
                sy: skirtH,
                sz: postD,
                yaw: piece.yaw,
                styleCode: cue.styleCode,
                wetness: cue.wetness,
              });
            }
          }
        }
      }
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    cueStateAttr.needsUpdate = true;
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
    const skirtMat = makeMaterial(SKIRT_MATERIAL_SPEC, sharedUniforms, initialPureFlow);
    const skirtCueArray = new Float32Array(skirtEntries.length * 4);
    const skirtCueAttr = new THREE.InstancedBufferAttribute(skirtCueArray, 4);
    skirtGeo.setAttribute('aCueState', skirtCueAttr);

    const mesh = new THREE.InstancedMesh(skirtGeo, skirtMat, skirtEntries.length);
    mesh.name = 'parkour_foundation_skirts';
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.count = skirtEntries.length;

    _color.setHex(0x64605b);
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
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    skirtCueAttr.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();

    group.add(mesh);
    skirtMesh = mesh;
    ownedMeshes.push(mesh);
    ownedMaterials.push(skirtMat);
    totalInstances += skirtEntries.length;
  }

  let pureFlowEnabled = initialPureFlow;
  let disposed = false;

  const handle: ParkourMeshesHandle = {
    group,
    meshesByKind,
    skirtMesh,
    drawableCount: ownedMeshes.length,
    instanceCount: totalInstances,
    get pureFlowEnabled() {
      return pureFlowEnabled;
    },
    uniforms: sharedUniforms,

    setPureFlow(enabled: boolean): void {
      if (disposed) return;
      pureFlowEnabled = Boolean(enabled);
      const factor = pureFlowEnabled ? PARKOUR_PURE_FLOW_DIM_FACTOR : 1.0;
      sharedUniforms.uPureFlowDim.value = factor;
      for (let i = 0; i < ownedMaterials.length; i++) {
        const mat = ownedMaterials[i];
        const base =
          typeof mat.userData.baseEmissiveIntensity === 'number'
            ? mat.userData.baseEmissiveIntensity
            : 0;
        mat.emissiveIntensity = Math.min(PARKOUR_MAX_EMISSIVE_INTENSITY, base * factor);
      }
    },

    update(dtSec: number): void {
      if (disposed) return;
      if (!Number.isFinite(dtSec) || dtSec <= 0) return;
      sharedUniforms.uParkourTime.value += Math.min(dtSec, 0.25);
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
      for (let i = 0; i < ownedMeshes.length; i++) {
        const mesh = ownedMeshes[i];
        group.remove(mesh);
        mesh.geometry.dispose();
        ownedMaterials[i].dispose();
        mesh.dispose();
      }
      ownedMeshes.length = 0;
      ownedMaterials.length = 0;
      skirtMesh = null;
      handle.skirtMesh = null;
      handle.drawableCount = 0;
      handle.instanceCount = 0;
      for (const kind of PARKOUR_PIECE_KINDS) {
        delete meshesByKind[kind];
      }
    },
  };

  return handle;
}
