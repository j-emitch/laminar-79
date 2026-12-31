import * as THREE from 'three';
import { ALL_SURFACE_MATERIALS, type SurfaceMaterialKind } from '../sim/vehicleMode';
import {
  onThinIce, THIN_ICE_FLEX_FALLOFF, THIN_ICE_FREEBOARD, thinIceDeflection,
  thinIceFlexRadius, type WorldInteractable,
} from '../sim/worldInteractions';

/** Default ring-buffer capacity (single InstancedMesh draw call). */
export const DEFAULT_FOOTPRINT_MAX_COUNT = 256;

/** Normal-axis offset (meters) preventing z-fighting with terrain triangles. */
export const FOOTPRINT_NORMAL_BIAS_M = 0.015;

/** Extra wave-crest clearance (meters) elevating wading water_ring stamps above ripples. */
export const FOOTPRINT_WATER_WAVE_CLEARANCE_M = 0.045;

/** Polygon offset settings paired with the normal bias for zero z-fighting. */
export const FOOTPRINT_POLYGON_OFFSET_FACTOR = -2;
export const FOOTPRINT_POLYGON_OFFSET_UNITS = -2;

/** Subtle natural outward toe splay angle (radians) separating left/right boots. */
export const FOOTPRINT_TOE_OUT_RAD = 0.085;

/** Off-world parking Y coordinate for inactive ring slots. */
const INACTIVE_Y = -9999;

/** Default lifetime multiplier for wet prints on non-water surfaces. */
const WET_MIN_LIFETIME_SEC = 16;

/** Encoded shape IDs consumed by `FOOTPRINT_DECAL_FRAG` via `aParams.y`. */
export const FOOTPRINT_SHAPES = {
  boot_deep: 0,
  boot_tread: 1,
  crampon: 2,
  water_ring: 3,
  salt_crust: 4,
} as const;

export type FootprintShapeKind = keyof typeof FOOTPRINT_SHAPES;

export interface FootprintSurfaceStyle {
  readonly shape: FootprintShapeKind;
  readonly shapeCode: number;
  readonly widthM: number;
  readonly lengthM: number;
  readonly dryColor: readonly [number, number, number];
  readonly wetColor: readonly [number, number, number];
  readonly baseOpacity: number;
  readonly wetOpacity: number;
  readonly lifetimeSec: number;
  readonly fadeInFrac: number;
  readonly fadeOutStartFrac: number;
  readonly expandBaseScale: number;
  readonly expandRate: number;
}

/**
 * Distinct footprint visual profile for every `SurfaceMaterialKind` (all 9).
 * Wet tints are strictly darker on solid surfaces so damp boot prints read
 * cleanly after wading through water across `WET_BOOT_MAX_STEPS`.
 */
export const FOOTPRINT_SURFACE_STYLES: Readonly<
  Record<SurfaceMaterialKind, FootprintSurfaceStyle>
> = {
  snow: {
    shape: 'boot_deep',
    shapeCode: FOOTPRINT_SHAPES.boot_deep,
    widthM: 0.21,
    lengthM: 0.37,
    dryColor: [0.56, 0.67, 0.80],
    wetColor: [0.30, 0.40, 0.54],
    baseOpacity: 0.68,
    wetOpacity: 0.82,
    lifetimeSec: 28,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.65,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  sand: {
    shape: 'boot_deep',
    shapeCode: FOOTPRINT_SHAPES.boot_deep,
    widthM: 0.24,
    lengthM: 0.42,
    dryColor: [0.50, 0.38, 0.24],
    wetColor: [0.14, 0.10, 0.06],
    baseOpacity: 0.64,
    wetOpacity: 0.94,
    lifetimeSec: 24,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.60,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  obsidian: {
    shape: 'boot_tread',
    shapeCode: FOOTPRINT_SHAPES.boot_tread,
    widthM: 0.16,
    lengthM: 0.33,
    dryColor: [0.20, 0.22, 0.26],
    wetColor: [0.06, 0.07, 0.09],
    baseOpacity: 0.48,
    wetOpacity: 0.78,
    lifetimeSec: 18,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.55,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  ice: {
    shape: 'crampon',
    shapeCode: FOOTPRINT_SHAPES.crampon,
    widthM: 0.17,
    lengthM: 0.35,
    dryColor: [0.76, 0.90, 0.98],
    wetColor: [0.38, 0.54, 0.66],
    baseOpacity: 0.62,
    wetOpacity: 0.78,
    lifetimeSec: 22,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.60,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  grass: {
    shape: 'boot_tread',
    shapeCode: FOOTPRINT_SHAPES.boot_tread,
    widthM: 0.20,
    lengthM: 0.39,
    dryColor: [0.20, 0.26, 0.13],
    wetColor: [0.06, 0.09, 0.04],
    baseOpacity: 0.54,
    wetOpacity: 0.90,
    lifetimeSec: 16,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.55,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  rock: {
    shape: 'boot_tread',
    shapeCode: FOOTPRINT_SHAPES.boot_tread,
    widthM: 0.19,
    lengthM: 0.38,
    dryColor: [0.33, 0.31, 0.29],
    wetColor: [0.06, 0.06, 0.07],
    baseOpacity: 0.44,
    wetOpacity: 0.92,
    lifetimeSec: 15,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.50,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  salt: {
    shape: 'salt_crust',
    shapeCode: FOOTPRINT_SHAPES.salt_crust,
    widthM: 0.19,
    lengthM: 0.36,
    dryColor: [0.74, 0.72, 0.68],
    wetColor: [0.34, 0.36, 0.38],
    baseOpacity: 0.58,
    wetOpacity: 0.84,
    lifetimeSec: 26,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.65,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
  water: {
    shape: 'water_ring',
    shapeCode: FOOTPRINT_SHAPES.water_ring,
    widthM: 0.285,
    lengthM: 0.285,
    dryColor: [0.64, 0.84, 0.92],
    wetColor: [0.72, 0.89, 0.95],
    baseOpacity: 0.60,
    wetOpacity: 0.74,
    lifetimeSec: 2.0,
    fadeInFrac: 0.085,
    fadeOutStartFrac: 0.24,
    expandBaseScale: 0.75,
    expandRate: 2.6,
  },
  dock: {
    shape: 'boot_tread',
    shapeCode: FOOTPRINT_SHAPES.boot_tread,
    widthM: 0.17,
    lengthM: 0.34,
    dryColor: [0.26, 0.19, 0.13],
    wetColor: [0.09, 0.07, 0.05],
    baseOpacity: 0.46,
    wetOpacity: 0.82,
    lifetimeSec: 14,
    fadeInFrac: 0,
    fadeOutStartFrac: 0.50,
    expandBaseScale: 1.0,
    expandRate: 0.0,
  },
};

const SURFACE_TO_INDEX: Readonly<Record<SurfaceMaterialKind, number>> = {
  snow: 0,
  sand: 1,
  obsidian: 2,
  ice: 3,
  grass: 4,
  rock: 5,
  salt: 6,
  water: 7,
  dock: 8,
};

const INDEX_TO_SURFACE: readonly SurfaceMaterialKind[] = [
  'snow',
  'sand',
  'obsidian',
  'ice',
  'grass',
  'rock',
  'salt',
  'water',
  'dock',
];

export interface FootprintStampInput {
  x: number;
  y: number;
  z: number;
  nx?: number;
  ny?: number;
  nz?: number;
  headingRad: number;
  surface: SurfaceMaterialKind;
  /** `-1` left boot, `+1` right boot. Omit to auto-alternate automatically. */
  side?: -1 | 1;
  /** Darkened damp boot print (e.g. first steps after leaving shallow water). */
  wetStep?: boolean;
  /** Intensity multiplier clamped to `[0.2, 1.6]` (default `1.0`). */
  intensity?: number;
  /** Optional lateral offset along tangent right vector (meters, default `0`). */
  lateralOffsetM?: number;
}

export interface FootprintDecalOptions {
  maxCount?: number;
  normalBiasM?: number;
  toeOutRad?: number;
}

export interface FootprintSlotSnapshot {
  inUse: boolean;
  surface: SurfaceMaterialKind;
  shape: FootprintShapeKind;
  side: -1 | 1;
  wetStep: boolean;
  age: number;
  maxAge: number;
  alpha: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  headingRad: number;
  scaleX: number;
  scaleZ: number;
  r: number;
  g: number;
  b: number;
}

export const FOOTPRINT_DECAL_VERT = /* glsl */ `
  attribute vec4 aParams;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vShape;
  varying float vWet;
  varying float vSide;

  void main() {
    vUv = uv;
    vAlpha = aParams.x;
    vShape = aParams.y;
    vWet = aParams.z;
    vSide = aParams.w;

    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif

    if (vAlpha < 0.004) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    vec4 worldInst = instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * modelViewMatrix * worldInst;
  }
`;

export const FOOTPRINT_DECAL_FRAG = /* glsl */ `
  uniform float uOpacityScale;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vShape;
  varying float vWet;
  varying float vSide;

  float fpSdEllipse(vec2 p, vec2 r) {
    vec2 q = p / max(r, vec2(0.001));
    return (length(q) - 1.0) * min(r.x, r.y);
  }

  float fpSdSegment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float denom = max(dot(ba, ba), 1e-5);
    float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
    return length(pa - ba * h);
  }

  float fpBootDistance(vec2 p) {
    // Toe forefoot pad (shifted slightly forward along +p.y = local -Z)
    vec2 toeP = p - vec2(0.04, 0.28);
    float dToe = fpSdEllipse(toeP, vec2(0.45, 0.50));
    // Gentle medial arch carve (p.x < 0 is always inner arch after vSide flip)
    float archBand = 1.0 - smoothstep(0.08, 0.30, abs(p.y + 0.14));
    float archCarve = (0.14 - p.x) * archBand * 0.65;
    float dFore = max(dToe, archCarve);

    // Distinct heel strike pad
    vec2 heelP = p - vec2(-0.03, -0.49);
    float dHeel = fpSdEllipse(heelP, vec2(0.35, 0.34));

    return min(dFore, dHeel);
  }

  float fpTreadMask(vec2 p) {
    float wave = sin(p.y * 34.0 + p.x * 4.5);
    float bars = smoothstep(-0.25, 0.55, wave);
    float centerGroove = smoothstep(0.04, 0.16, abs(p.x - 0.02));
    return mix(0.62, 1.0, bars * centerGroove);
  }

  void main() {
    float outAlpha = vAlpha * uOpacityScale;
    if (outAlpha < 0.008) discard;

    vec2 p = (vUv - 0.5) * 2.0;
    float sideSign = vSide < 0.0 ? -1.0 : 1.0;
    p.x *= sideSign;

    // Convert authored sRGB instance colors to linear space before HDR blending.
    vec3 baseCol = pow(max(vColor, vec3(0.0)), vec3(2.2));
    float isWet = smoothstep(0.35, 0.65, vWet);

    vec3 col = baseCol;
    float mask = 0.0;

    if (vShape < 0.5) {
      // Shape 0: deep molded press (snow press / sand crater)
      float d = fpBootDistance(p);
      float core = 1.0 - smoothstep(-0.06, 0.06, d);
      float tread = fpTreadMask(p);
      float recess = core * mix(0.68, 1.0, tread);
      // Soft pushed displacement lip right outside boot wall
      float rim = (1.0 - smoothstep(0.02, 0.24, abs(d - 0.09))) * (1.0 - core);
      float shadowShade = mix(1.0, 0.42, core * (1.0 - 0.38 * tread)) * mix(1.0, 0.62, isWet * core);
      float rimLift = rim * mix(0.065, 0.018, isWet);
      col = clamp(baseCol * shadowShade + vec3(rimLift), vec3(0.0), vec3(0.92));
      mask = clamp(recess + rim * 0.52, 0.0, 1.0);
    } else if (vShape < 1.5) {
      // Shape 1: crisp boot tread (obsidian / grass / rock / dock)
      float d = fpBootDistance(p);
      float padEdge = mix(0.035, 0.085, isWet);
      float core = 1.0 - smoothstep(-0.05, padEdge, d);
      float tread = fpTreadMask(p);
      float grooveDepth = mix(0.48, 1.0, tread);
      float wetHalo = (1.0 - smoothstep(0.0, 0.16, d)) * isWet * 0.38;
      // Tight glossy meniscus rim along wet damp sole contour (stays well below bloom)
      float wetEdge = 1.0 - smoothstep(0.0, 0.09, abs(d));
      float dampSheen = pow(max(wetEdge, 0.0), 2.4) * isWet * 0.055;
      float coreShade = mix(0.84, 0.48, isWet) * mix(0.66, 1.0, tread);
      col = clamp(baseCol * coreShade + vec3(dampSheen), vec3(0.0), vec3(0.92));
      mask = clamp(core * mix(grooveDepth, 1.0, isWet * 0.25) + wetHalo, 0.0, 1.0);
    } else if (vShape < 2.5) {
      // Shape 2: ice crampon scratches (sharp forefoot & heel claw bites)
      float d0 = fpSdSegment(p, vec2(-0.26, 0.66), vec2(-0.22, 0.34));
      float d1 = fpSdSegment(p, vec2(0.02, 0.72), vec2(0.00, 0.36));
      float d2 = fpSdSegment(p, vec2(0.28, 0.64), vec2(0.22, 0.32));
      float d3 = fpSdSegment(p, vec2(-0.22, -0.32), vec2(-0.20, -0.64));
      float d4 = fpSdSegment(p, vec2(0.20, -0.34), vec2(0.18, -0.66));
      float d5 = fpSdSegment(p, vec2(-0.30, 0.06), vec2(0.30, 0.02));
      float dMin = min(min(min(d0, d1), min(d2, d3)), min(d4, d5));
      float scratch = 1.0 - smoothstep(0.025, 0.085, dMin);
      float dBoot = fpBootDistance(p);
      float frostAura = (1.0 - smoothstep(-0.04, 0.14, dBoot)) * 0.24;
      col = clamp(baseCol * mix(1.0, 0.68, isWet) + vec3(scratch * mix(0.055, 0.025, isWet)), vec3(0.0), vec3(0.92));
      mask = clamp(scratch + frostAura, 0.0, 1.0);
    } else if (vShape < 3.5) {
      // Shape 3: 3 crisp concentric wading ripple wave crests with dark-teal refraction troughs
      float r = length(p);
      float outerRing = 1.0 - smoothstep(0.026, 0.115, abs(r - 0.84));
      float outerTrough = 1.0 - smoothstep(0.022, 0.095, abs(r - 0.73));
      float midRing = (1.0 - smoothstep(0.024, 0.105, abs(r - 0.58))) * 0.82;
      float innerTrough = (1.0 - smoothstep(0.02, 0.09, abs(r - 0.47))) * 0.68;
      float innerRing = (1.0 - smoothstep(0.022, 0.095, abs(r - 0.34))) * 0.62;
      float coreTrough = (1.0 - smoothstep(0.018, 0.08, abs(r - 0.24))) * 0.46;
      float env = 1.0 - smoothstep(0.88, 0.99, r);
      float crestW = clamp(outerRing + midRing + innerRing, 0.0, 1.0);
      float troughW = clamp(outerTrough * 0.80 + innerTrough + coreTrough, 0.0, 1.0);
      vec3 crestCol = clamp(baseCol + vec3(outerRing * 0.09 + midRing * 0.045), vec3(0.0), vec3(0.92));
      vec3 darkTealTrough = vec3(0.025, 0.13, 0.17);
      float troughBlend = troughW / max(crestW + troughW, 1e-4);
      col = mix(crestCol, darkTealTrough, clamp(troughBlend * 0.92, 0.0, 0.92));
      mask = clamp((crestW + troughW * 0.84) * env, 0.0, 1.0);
    } else {
      // Shape 4: fractured salt crust ring around sole impression
      float d = fpBootDistance(p);
      float crustNoise = 0.045 * sin(p.x * 23.0 + p.y * 19.0) + 0.03 * cos(p.y * 29.0 - p.x * 13.0);
      float dFrac = d + crustNoise;
      float core = 1.0 - smoothstep(-0.06, 0.05, dFrac);
      float tread = fpTreadMask(p);
      float crustLip = (1.0 - smoothstep(0.015, 0.16, abs(dFrac - 0.08))) * (1.0 - core);
      vec3 coreTint = baseCol * mix(0.68, 0.42, isWet) * mix(0.72, 1.0, tread);
      vec3 crustTint = clamp(baseCol + vec3(0.065), vec3(0.0), vec3(0.92));
      col = mix(coreTint, crustTint, crustLip);
      mask = clamp(core * mix(0.72, 1.0, tread) + crustLip * 0.68, 0.0, 1.0);
    }

    float finalAlpha = clamp(mask * outAlpha, 0.0, 0.92);
    if (finalAlpha < 0.008) discard;
    gl_FragColor = vec4(col, finalAlpha);
  }
`;

export function createFootprintStampInput(): FootprintStampInput {
  return {
    x: 0,
    y: 0,
    z: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    headingRad: 0,
    surface: 'snow',
    wetStep: false,
    intensity: 1,
    lateralOffsetM: 0,
  };
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Zero-GC ring-buffered InstancedMesh footprint decal system covering all 9
 * `SurfaceMaterialKind` values in strictly 1 draw call.
 */
export class FootprintDecalSystem {
  public readonly group: THREE.Group;
  public readonly mesh: THREE.InstancedMesh;
  public readonly geometry: THREE.BufferGeometry;
  public readonly material: THREE.ShaderMaterial;
  public readonly maxCount: number;
  public readonly normalBiasM: number;
  public readonly toeOutRad: number;

  private readonly paramsAttr: THREE.InstancedBufferAttribute;
  private readonly paramsArray: Float32Array;
  private readonly opacityUniform: { value: number };

  // Pre-allocated SoA ring storage — zero per-frame allocations.
  private readonly slotInUse: Uint8Array;
  private readonly slotSurfaceIdx: Uint8Array;
  private readonly slotSide: Int8Array;
  private readonly slotWet: Uint8Array;
  private readonly slotShape: Float32Array;
  private readonly slotAge: Float32Array;
  private readonly slotMaxAge: Float32Array;
  private readonly slotFadeIn: Float32Array;
  private readonly slotFadeOutStart: Float32Array;
  private readonly slotBaseOpacity: Float32Array;
  private readonly slotExpandBase: Float32Array;
  private readonly slotExpandRate: Float32Array;
  private readonly slotPosX: Float32Array;
  private readonly slotPosY: Float32Array;
  private readonly slotPosZ: Float32Array;
  private readonly slotNx: Float32Array;
  private readonly slotNy: Float32Array;
  private readonly slotNz: Float32Array;
  private readonly slotHeading: Float32Array;
  private readonly slotBaseScaleX: Float32Array;
  private readonly slotBaseScaleZ: Float32Array;
  private readonly slotColorR: Float32Array;
  private readonly slotColorG: Float32Array;
  private readonly slotColorB: Float32Array;

  private writeCursor = 0;
  private activeCount = 0;
  private totalStamped = 0;
  private nextAutoSide: -1 | 1 = -1;
  private matrixDirty = false;
  private colorDirty = false;
  private paramsDirty = false;
  private disposed = false;

  constructor(options: FootprintDecalOptions = {}) {
    const requestedCount = Math.floor(finiteOr(options.maxCount, DEFAULT_FOOTPRINT_MAX_COUNT));
    this.maxCount = requestedCount > 0 ? requestedCount : DEFAULT_FOOTPRINT_MAX_COUNT;
    this.normalBiasM = finiteOr(options.normalBiasM, FOOTPRINT_NORMAL_BIAS_M);
    this.toeOutRad = finiteOr(options.toeOutRad, FOOTPRINT_TOE_OUT_RAD);

    this.group = new THREE.Group();
    this.group.name = 'footprint_decals_group';

    // Flat XZ quad with local +Y up normal and -Z forward toe edge (uv.y = 1).
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.geometry = geo;

    this.paramsArray = new Float32Array(this.maxCount * 4);
    this.paramsAttr = new THREE.InstancedBufferAttribute(this.paramsArray, 4);
    this.paramsAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('aParams', this.paramsAttr);

    this.opacityUniform = { value: 1.0 };
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uOpacityScale: this.opacityUniform,
      },
      vertexShader: FOOTPRINT_DECAL_VERT,
      fragmentShader: FOOTPRINT_DECAL_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: FOOTPRINT_POLYGON_OFFSET_FACTOR,
      polygonOffsetUnits: FOOTPRINT_POLYGON_OFFSET_UNITS,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.maxCount);
    this.mesh.name = 'footprint_decals_mesh';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 1;

    // Eagerly allocate instanceColor buffer so direct TypedArray writes never allocate.
    const colorInit = new Float32Array(this.maxCount * 3);
    const colorAttr = new THREE.InstancedBufferAttribute(colorInit, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = colorAttr;

    this.slotInUse = new Uint8Array(this.maxCount);
    this.slotSurfaceIdx = new Uint8Array(this.maxCount);
    this.slotSide = new Int8Array(this.maxCount);
    this.slotWet = new Uint8Array(this.maxCount);
    this.slotShape = new Float32Array(this.maxCount);
    this.slotAge = new Float32Array(this.maxCount);
    this.slotMaxAge = new Float32Array(this.maxCount);
    this.slotFadeIn = new Float32Array(this.maxCount);
    this.slotFadeOutStart = new Float32Array(this.maxCount);
    this.slotBaseOpacity = new Float32Array(this.maxCount);
    this.slotExpandBase = new Float32Array(this.maxCount);
    this.slotExpandRate = new Float32Array(this.maxCount);
    this.slotPosX = new Float32Array(this.maxCount);
    this.slotPosY = new Float32Array(this.maxCount);
    this.slotPosZ = new Float32Array(this.maxCount);
    this.slotNx = new Float32Array(this.maxCount);
    this.slotNy = new Float32Array(this.maxCount);
    this.slotNz = new Float32Array(this.maxCount);
    this.slotHeading = new Float32Array(this.maxCount);
    this.slotBaseScaleX = new Float32Array(this.maxCount);
    this.slotBaseScaleZ = new Float32Array(this.maxCount);
    this.slotColorR = new Float32Array(this.maxCount);
    this.slotColorG = new Float32Array(this.maxCount);
    this.slotColorB = new Float32Array(this.maxCount);

    for (let i = 0; i < this.maxCount; i++) {
      this.writeInactiveMatrix(i);
      this.slotNy[i] = 1;
      this.slotSide[i] = 1;
      this.slotMaxAge[i] = 1;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
    this.paramsAttr.needsUpdate = true;

    this.group.add(this.mesh);
  }

  /**
   * Stamps a footprint decal into the ring buffer with zero heap allocations.
   * Returns the slot index written, or `-1` if disposed or coordinates are non-finite.
   */
  public stamp(input: FootprintStampInput): number {
    if (this.disposed) return -1;

    const x = input.x;
    const y = input.y;
    const z = input.z;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return -1;
    }

    const surface: SurfaceMaterialKind = Object.prototype.hasOwnProperty.call(
      FOOTPRINT_SURFACE_STYLES,
      input.surface
    )
      ? input.surface
      : 'rock';
    const style = FOOTPRINT_SURFACE_STYLES[surface];
    const isWater = surface === 'water';
    const wet = input.wetStep === true;

    const side: -1 | 1 = input.side === -1 || input.side === 1 ? input.side : this.nextAutoSide;
    this.nextAutoSide = side === -1 ? 1 : -1;

    let intensity = finiteOr(input.intensity, 1.0);
    if (intensity < 0.2) intensity = 0.2;
    else if (intensity > 1.6) intensity = 1.6;

    // Normalize terrain normal with safe +Y fallback.
    let nx = finiteOr(input.nx, 0);
    let ny = finiteOr(input.ny, 1);
    let nz = finiteOr(input.nz, 0);
    const nLenSq = nx * nx + ny * ny + nz * nz;
    if (nLenSq < 1e-8) {
      nx = 0;
      ny = 1;
      nz = 0;
    } else {
      const invN = 1 / Math.sqrt(nLenSq);
      nx *= invN;
      ny *= invN;
      nz *= invN;
    }

    // Repo yaw convention: fwd = (-sin(yaw), 0, -cos(yaw)); apply subtle left/right toe splay.
    const rawHeading = finiteOr(input.headingRad, 0);
    const appliedHeading = isWater
      ? rawHeading
      : rawHeading + (side < 0 ? this.toeOutRad : -this.toeOutRad);
    const lateralOffset = finiteOr(input.lateralOffsetM, 0);

    // Build orthonormal right-handed basis (right, up=normal, back=-fwd).
    const fx0 = -Math.sin(rawHeading);
    const fz0 = -Math.cos(rawHeading);
    const dotRaw = fx0 * nx + fz0 * nz;
    let rtx = fx0 - nx * dotRaw;
    let rty = -ny * dotRaw;
    let rtz = fz0 - nz * dotRaw;
    let fLenSq = rtx * rtx + rty * rty + rtz * rtz;
    if (fLenSq < 1e-6) {
      const ax = Math.abs(nx) < 0.9 ? 1 : 0;
      const az = ax === 1 ? 0 : 1;
      const d = ax * nx + az * nz;
      rtx = ax - nx * d;
      rty = -ny * d;
      rtz = az - nz * d;
      fLenSq = rtx * rtx + rty * rty + rtz * rtz;
    }
    const invF = 1 / Math.sqrt(Math.max(fLenSq, 1e-8));
    rtx *= invF;
    rty *= invF;
    rtz *= invF;
    // right = cross(fwdTangent, normal)
    const latX = rty * nz - rtz * ny;
    const latY = rtz * nx - rtx * nz;
    const latZ = rtx * ny - rty * nx;

    const biasM = isWater
      ? this.normalBiasM + FOOTPRINT_WATER_WAVE_CLEARANCE_M
      : this.normalBiasM;
    const px = x + nx * biasM + latX * (lateralOffset * side);
    const py = y + ny * biasM + latY * (lateralOffset * side);
    const pz = z + nz * biasM + latZ * (lateralOffset * side);

    const slot = this.writeCursor;
    this.writeCursor = (slot + 1) % this.maxCount;
    if (this.slotInUse[slot] === 0) {
      this.slotInUse[slot] = 1;
      this.activeCount++;
    }
    this.totalStamped++;

    const intensityScale = 0.9 + 0.1 * intensity;
    const wetScale = wet && !isWater ? 1.04 : 1.0;
    const scaleX = style.widthM * intensityScale * wetScale;
    const scaleZ = style.lengthM * intensityScale * wetScale;

    const rgb = wet ? style.wetColor : style.dryColor;
    const baseOpacity = clamp01((wet ? style.wetOpacity : style.baseOpacity) * (0.78 + 0.22 * intensity));
    const maxAge = wet && !isWater ? Math.max(style.lifetimeSec, WET_MIN_LIFETIME_SEC) : style.lifetimeSec;

    this.slotSurfaceIdx[slot] = SURFACE_TO_INDEX[surface];
    this.slotSide[slot] = side;
    this.slotWet[slot] = wet ? 1 : 0;
    this.slotShape[slot] = style.shapeCode;
    this.slotAge[slot] = 0;
    this.slotMaxAge[slot] = maxAge;
    this.slotFadeIn[slot] = style.fadeInFrac;
    this.slotFadeOutStart[slot] = style.fadeOutStartFrac;
    this.slotBaseOpacity[slot] = baseOpacity;
    this.slotExpandBase[slot] = style.expandBaseScale;
    this.slotExpandRate[slot] = style.expandRate;
    this.slotPosX[slot] = px;
    this.slotPosY[slot] = py;
    this.slotPosZ[slot] = pz;
    this.slotNx[slot] = nx;
    this.slotNy[slot] = ny;
    this.slotNz[slot] = nz;
    this.slotHeading[slot] = appliedHeading;
    this.slotBaseScaleX[slot] = scaleX;
    this.slotBaseScaleZ[slot] = scaleZ;
    this.slotColorR[slot] = rgb[0];
    this.slotColorG[slot] = rgb[1];
    this.slotColorB[slot] = rgb[2];

    const initialGrow = style.expandBaseScale;
    this.writeSlotMatrix(slot, px, py, pz, nx, ny, nz, appliedHeading, scaleX * initialGrow, scaleZ * initialGrow);

    const colorArr = this.mesh.instanceColor!.array as Float32Array;
    const cOff = slot * 3;
    colorArr[cOff] = rgb[0];
    colorArr[cOff + 1] = rgb[1];
    colorArr[cOff + 2] = rgb[2];

    const alpha = this.computeSlotAlpha(0, maxAge, style.fadeInFrac, style.fadeOutStartFrac, baseOpacity);
    const pOff = slot * 4;
    this.paramsArray[pOff] = alpha;
    this.paramsArray[pOff + 1] = style.shapeCode;
    this.paramsArray[pOff + 2] = wet ? 1 : 0;
    this.paramsArray[pOff + 3] = side;

    this.matrixDirty = true;
    this.colorDirty = true;
    this.paramsDirty = true;

    return slot;
  }

  /**
   * Advances ages, fades prints, expands water ripple rings, and flushes dirty
   * GPU buffers with zero heap allocations.
   */
  public update(dt: number): void {
    if (this.disposed) return;

    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    if (step > 0 && this.activeCount > 0) {
      for (let i = 0; i < this.maxCount; i++) {
        if (this.slotInUse[i] === 0) continue;

        const maxAge = this.slotMaxAge[i];
        const age = this.slotAge[i] + step;
        if (age >= maxAge) {
          this.expireSlot(i);
          continue;
        }

        this.slotAge[i] = age;
        const alpha = this.computeSlotAlpha(
          age,
          maxAge,
          this.slotFadeIn[i],
          this.slotFadeOutStart[i],
          this.slotBaseOpacity[i]
        );
        this.paramsArray[i * 4] = alpha;
        this.paramsDirty = true;

        const expandRate = this.slotExpandRate[i];
        if (expandRate > 0) {
          const progress = age / maxAge;
          const grow = this.slotExpandBase[i] + expandRate * progress;
          this.writeSlotMatrix(
            i,
            this.slotPosX[i],
            this.slotPosY[i],
            this.slotPosZ[i],
            this.slotNx[i],
            this.slotNy[i],
            this.slotNz[i],
            this.slotHeading[i],
            this.slotBaseScaleX[i] * grow,
            this.slotBaseScaleZ[i] * grow
          );
          this.matrixDirty = true;
        }
      }
    }

    if (this.matrixDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.matrixDirty = false;
    }
    if (this.colorDirty && this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
      this.colorDirty = false;
    }
    if (this.paramsDirty) {
      this.paramsAttr.needsUpdate = true;
      this.paramsDirty = false;
    }
  }

  private expireSlot(i: number): void {
    this.slotInUse[i] = 0;
    this.slotAge[i] = this.slotMaxAge[i];
    this.activeCount--;
    this.writeInactiveMatrix(i);
    this.paramsArray[i * 4] = 0;
    this.matrixDirty = this.paramsDirty = true;
  }

  /** Waves wash the prints from the low point first. Leave the dry rim
   * intact until the plates split, and keep prints on other surfaces. */
  public washThinIceTracks(patch: Readonly<WorldInteractable>): void {
    if (this.disposed || this.activeCount === 0 || !patch.ice) return;
    const broken = patch.fractureState === 'ruptured';
    if (broken ? patch.ice.ruptureAgeSec > .05 : thinIceDeflection(patch.fractureLoad) < .018) return;
    const front = thinIceFlexRadius(patch) + THIN_ICE_FLEX_FALLOFF;
    const topY = patch.pos.y + THIN_ICE_FREEBOARD;
    for (let i = 0; i < this.maxCount; i++) {
      if (!this.slotInUse[i] || this.slotSurfaceIdx[i] !== SURFACE_TO_INDEX.ice) continue;
      const y = this.slotPosY[i];
      if (y > topY + .08 || y < topY - .7) continue;
      const x = this.slotPosX[i], z = this.slotPosZ[i];
      if (!broken && Math.hypot(x - patch.ice.x, z - patch.ice.z) > front) continue;
      if (onThinIce(patch, x, z, .3)) this.expireSlot(i);
    }
  }

  /** Clears all active footprints and resets ring cursor without reallocating. */
  public clear(): void {
    if (this.disposed) return;
    for (let i = 0; i < this.maxCount; i++) {
      this.slotInUse[i] = 0;
      this.slotAge[i] = 0;
      this.paramsArray[i * 4] = 0;
      this.writeInactiveMatrix(i);
    }
    this.activeCount = 0;
    this.writeCursor = 0;
    this.nextAutoSide = -1;
    this.matrixDirty = true;
    this.paramsDirty = true;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.paramsAttr.needsUpdate = true;
    this.matrixDirty = false;
    this.paramsDirty = false;
  }

  /** Adjusts global decal opacity scale in `[0, 1]`. */
  public setOpacityScale(scale: number): void {
    this.opacityUniform.value = clamp01(finiteOr(scale, 1));
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getTotalStamped(): number {
    return this.totalStamped;
  }

  public getWriteCursor(): number {
    return this.writeCursor;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  /** Returns a snapshot of ring slot state for diagnostics and unit tests. */
  public getSlotSnapshot(
    index: number,
    out?: FootprintSlotSnapshot
  ): FootprintSlotSnapshot | null {
    if (index < 0 || index >= this.maxCount) return null;
    const surface = INDEX_TO_SURFACE[this.slotSurfaceIdx[index]] ?? ALL_SURFACE_MATERIALS[0];
    const style = FOOTPRINT_SURFACE_STYLES[surface];
    const target: FootprintSlotSnapshot = out ?? {
      inUse: false,
      surface,
      shape: style.shape,
      side: 1,
      wetStep: false,
      age: 0,
      maxAge: 1,
      alpha: 0,
      x: 0,
      y: 0,
      z: 0,
      nx: 0,
      ny: 1,
      nz: 0,
      headingRad: 0,
      scaleX: 0,
      scaleZ: 0,
      r: 0,
      g: 0,
      b: 0,
    };
    const expandProgress =
      this.slotMaxAge[index] > 0 ? clamp01(this.slotAge[index] / this.slotMaxAge[index]) : 0;
    const grow =
      this.slotExpandRate[index] > 0
        ? this.slotExpandBase[index] + this.slotExpandRate[index] * expandProgress
        : this.slotExpandBase[index];

    target.inUse = this.slotInUse[index] !== 0;
    target.surface = surface;
    target.shape = style.shape;
    target.side = this.slotSide[index] < 0 ? -1 : 1;
    target.wetStep = this.slotWet[index] !== 0;
    target.age = this.slotAge[index];
    target.maxAge = this.slotMaxAge[index];
    target.alpha = this.paramsArray[index * 4];
    target.x = this.slotPosX[index];
    target.y = this.slotPosY[index];
    target.z = this.slotPosZ[index];
    target.nx = this.slotNx[index];
    target.ny = this.slotNy[index];
    target.nz = this.slotNz[index];
    target.headingRad = this.slotHeading[index];
    target.scaleX = this.slotBaseScaleX[index] * grow;
    target.scaleZ = this.slotBaseScaleZ[index] * grow;
    target.r = this.slotColorR[index];
    target.g = this.slotColorG[index];
    target.b = this.slotColorB[index];
    return target;
  }

  /** Idempotent GPU disposal (calls `InstancedMesh.dispose()` strictly once). */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeCount = 0;
    this.group.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private computeSlotAlpha(
    age: number,
    maxAge: number,
    fadeInFrac: number,
    fadeOutStartFrac: number,
    baseOpacity: number
  ): number {
    if (maxAge <= 0) return 0;
    const t = clamp01(age / maxAge);
    let env = 1;
    if (fadeInFrac > 0 && t < fadeInFrac) {
      env = 0.35 + 0.65 * (t / fadeInFrac);
    } else if (t > fadeOutStartFrac) {
      const denom = Math.max(1 - fadeOutStartFrac, 1e-4);
      const u = clamp01((t - fadeOutStartFrac) / denom);
      // Smooth cubic ease-out fade
      env = 1 - u * u * (3 - 2 * u);
    }
    return clamp01(baseOpacity * env);
  }

  private writeInactiveMatrix(slot: number): void {
    const arr = this.mesh.instanceMatrix.array as Float32Array;
    const o = slot * 16;
    arr[o] = 0;
    arr[o + 1] = 0;
    arr[o + 2] = 0;
    arr[o + 3] = 0;
    arr[o + 4] = 0;
    arr[o + 5] = 0;
    arr[o + 6] = 0;
    arr[o + 7] = 0;
    arr[o + 8] = 0;
    arr[o + 9] = 0;
    arr[o + 10] = 0;
    arr[o + 11] = 0;
    arr[o + 12] = 0;
    arr[o + 13] = INACTIVE_Y;
    arr[o + 14] = 0;
    arr[o + 15] = 1;
  }

  private writeSlotMatrix(
    slot: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    headingRad: number,
    scaleX: number,
    scaleZ: number
  ): void {
    // Repo yaw convention: fwd = (-sin(yaw), 0, -cos(yaw)) projected onto normal tangent plane.
    const fx0 = -Math.sin(headingRad);
    const fz0 = -Math.cos(headingRad);
    const dotFN = fx0 * nx + fz0 * nz;
    let fx = fx0 - nx * dotFN;
    let fy = -ny * dotFN;
    let fz = fz0 - nz * dotFN;
    let fLenSq = fx * fx + fy * fy + fz * fz;
    if (fLenSq < 1e-6) {
      const ax = Math.abs(nx) < 0.9 ? 1 : 0;
      const az = ax === 1 ? 0 : 1;
      const dotAN = ax * nx + az * nz;
      fx = ax - nx * dotAN;
      fy = -ny * dotAN;
      fz = az - nz * dotAN;
      fLenSq = fx * fx + fy * fy + fz * fz;
    }
    const invF = 1 / Math.sqrt(Math.max(fLenSq, 1e-8));
    fx *= invF;
    fy *= invF;
    fz *= invF;

    // Right-handed basis: right = cross(fwd, normal), up = normal, back = -fwd (det = +1).
    const rx = fy * nz - fz * ny;
    const ry = fz * nx - fx * nz;
    const rz = fx * ny - fy * nx;

    const arr = this.mesh.instanceMatrix.array as Float32Array;
    const o = slot * 16;
    arr[o] = rx * scaleX;
    arr[o + 1] = ry * scaleX;
    arr[o + 2] = rz * scaleX;
    arr[o + 3] = 0;

    arr[o + 4] = nx;
    arr[o + 5] = ny;
    arr[o + 6] = nz;
    arr[o + 7] = 0;

    arr[o + 8] = -fx * scaleZ;
    arr[o + 9] = -fy * scaleZ;
    arr[o + 10] = -fz * scaleZ;
    arr[o + 11] = 0;

    arr[o + 12] = px;
    arr[o + 13] = py;
    arr[o + 14] = pz;
    arr[o + 15] = 1;
  }
}

export function createFootprintDecals(options?: FootprintDecalOptions): FootprintDecalSystem {
  return new FootprintDecalSystem(options);
}
