import * as THREE from 'three';
import { CLOUD_WIND_VX, CLOUD_WIND_VZ, type ClimateConfig } from '../sim/climate';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';

/** Hard drawable budget for the entire living-ecosystems layer. */
export const ECOSYSTEM_MAX_DRAWABLES = 6;

/** Default altitude AGL (m) above which ground micro-layers (flora + drift shafts) cull. */
export const ECOSYSTEM_CULL_AGL_M = 220;

export type EcosystemBirdKind =
  | 'raptor'
  | 'macaw'
  | 'seabird'
  | 'kestrel'
  | 'swift'
  | 'tern'
  | 'falcon';

export type EcosystemDriftKind = 'rain' | 'snow' | 'dust' | 'ash' | 'mist';

export interface LivingEcosystemThermalCue {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radiusM: number;
  readonly heightM: number;
  readonly birdCount: number;
  readonly birdKind: EcosystemBirdKind;
}

export interface LivingEcosystemsOptions {
  biome: TerrainBiomeId;
  terrain: TerrainField;
  climate: ClimateConfig;
  seedOffset?: number;
}

export interface LivingEcosystemsCounts {
  readonly drawables: number;
  readonly flocks: number;
  readonly birds: number;
  readonly marine: number;
  readonly flora: number;
  readonly driftShafts: number;
}

export interface LivingEcosystemsSystem {
  readonly group: THREE.Group;
  readonly biome: TerrainBiomeId;
  readonly drawableCount: number;
  readonly counts: LivingEcosystemsCounts;
  readonly thermalCues: readonly LivingEcosystemThermalCue[];
  readonly flockMesh: THREE.InstancedMesh | null;
  readonly marineMesh: THREE.InstancedMesh | null;
  readonly floraMesh: THREE.InstancedMesh | null;
  readonly driftShaftsMesh: THREE.InstancedMesh | null;
  update(
    dt: number,
    simTime: number,
    focusX?: number,
    focusY?: number,
    focusZ?: number,
    windX?: number,
    windZ?: number,
    weatherIntensity?: number
  ): void;
  setVisible(visible: boolean): void;
  /** Hides close-range micro layers (flora strips + weather drift shafts) while keeping aerial/marine cues. */
  setMicroDetailVisible(visible: boolean): void;
  setPureFlow(enabled: boolean): void;
  getDrawableCount(): number;
  isDisposed(): boolean;
  dispose(): void;
}

interface BiomeEcosystemProfile {
  readonly seed: number;
  readonly birdKind: EcosystemBirdKind;
  readonly birdPrimaryHex: number;
  readonly birdSecondaryHex: number;
  readonly birdScale: number;
  readonly birdSpeed: number;
  readonly flockBaseAglM: number;
  readonly flockHeightSpanM: number;
  readonly marineEnabled: boolean;
  readonly marineCount: number;
  readonly marineTintHex: number;
  readonly marineOpacity: number;
  readonly floraCount: number;
  readonly floraBaseHex: number;
  readonly floraTipHex: number;
  readonly floraHeightM: number;
  readonly floraWidthM: number;
  readonly driftKind: EcosystemDriftKind;
  readonly driftCount: number;
  readonly driftHex: number;
  readonly driftOpacity: number;
  readonly driftFallSpeed: number;
  readonly driftWidthM: number;
  readonly driftLengthM: number;
  readonly driftSpanXZ: number;
  readonly driftSpanY: number;
}

const BIOME_PROFILES: Readonly<Record<TerrainBiomeId, BiomeEcosystemProfile>> = {
  aurelia_mesa: {
    seed: 1041,
    birdKind: 'raptor',
    birdPrimaryHex: 0x4b4642,
    birdSecondaryHex: 0x8e7c68,
    birdScale: 1.55,
    birdSpeed: 0.42,
    flockBaseAglM: 120,
    flockHeightSpanM: 68,
    marineEnabled: false,
    marineCount: 0,
    marineTintHex: 0x1a3f50,
    marineOpacity: 0.0,
    floraCount: 160,
    floraBaseHex: 0x4f5d42,
    floraTipHex: 0x9fa387,
    floraHeightM: 0.72,
    floraWidthM: 0.24,
    driftKind: 'snow',
    driftCount: 96,
    driftHex: 0xd9e8f5,
    driftOpacity: 0.14,
    driftFallSpeed: 2.6,
    driftWidthM: 0.18,
    driftLengthM: 1.9,
    driftSpanXZ: 120,
    driftSpanY: 56,
  },
  calypso_canyon: {
    seed: 2083,
    birdKind: 'macaw',
    birdPrimaryHex: 0xc2483b,
    birdSecondaryHex: 0x3b9c94,
    birdScale: 1.38,
    birdSpeed: 0.56,
    flockBaseAglM: 92,
    flockHeightSpanM: 58,
    marineEnabled: true,
    marineCount: 8,
    marineTintHex: 0x114552,
    marineOpacity: 0.44,
    floraCount: 220,
    floraBaseHex: 0x2f542c,
    floraTipHex: 0x6c9a4e,
    floraHeightM: 1.15,
    floraWidthM: 0.34,
    driftKind: 'rain',
    driftCount: 112,
    driftHex: 0xbcd4dc,
    driftOpacity: 0.13,
    driftFallSpeed: 16.0,
    driftWidthM: 0.09,
    driftLengthM: 4.8,
    driftSpanXZ: 110,
    driftSpanY: 52,
  },
  saturnia_spires: {
    seed: 3119,
    birdKind: 'seabird',
    birdPrimaryHex: 0xdce2e6,
    birdSecondaryHex: 0x5c6d7a,
    birdScale: 1.68,
    birdSpeed: 0.48,
    flockBaseAglM: 76,
    flockHeightSpanM: 52,
    marineEnabled: true,
    marineCount: 10,
    marineTintHex: 0x0d3a55,
    marineOpacity: 0.48,
    floraCount: 120,
    floraBaseHex: 0x5d6c4d,
    floraTipHex: 0xaeb38a,
    floraHeightM: 0.85,
    floraWidthM: 0.25,
    driftKind: 'mist',
    driftCount: 84,
    driftHex: 0xc9e0eb,
    driftOpacity: 0.11,
    driftFallSpeed: 4.2,
    driftWidthM: 0.45,
    driftLengthM: 6.0,
    driftSpanXZ: 140,
    driftSpanY: 60,
  },
  hyperion_trench: {
    seed: 4177,
    birdKind: 'kestrel',
    birdPrimaryHex: 0x9b714a,
    birdSecondaryHex: 0xc8ad89,
    birdScale: 1.42,
    birdSpeed: 0.50,
    flockBaseAglM: 112,
    flockHeightSpanM: 64,
    marineEnabled: false,
    marineCount: 0,
    marineTintHex: 0x1a3f50,
    marineOpacity: 0.0,
    floraCount: 110,
    floraBaseHex: 0x776846,
    floraTipHex: 0xb7a073,
    floraHeightM: 0.65,
    floraWidthM: 0.22,
    driftKind: 'dust',
    driftCount: 92,
    driftHex: 0xcfb18a,
    driftOpacity: 0.13,
    driftFallSpeed: 1.8,
    driftWidthM: 0.52,
    driftLengthM: 5.5,
    driftSpanXZ: 135,
    driftSpanY: 48,
  },
  orrery_lab: {
    seed: 5231,
    birdKind: 'swift',
    birdPrimaryHex: 0x62707e,
    birdSecondaryHex: 0xd1cbbd,
    birdScale: 1.46,
    birdSpeed: 0.54,
    flockBaseAglM: 104,
    flockHeightSpanM: 62,
    marineEnabled: true,
    marineCount: 6,
    marineTintHex: 0x154655,
    marineOpacity: 0.40,
    floraCount: 190,
    floraBaseHex: 0x3f6137,
    floraTipHex: 0x8ea15d,
    floraHeightM: 0.88,
    floraWidthM: 0.26,
    driftKind: 'mist',
    driftCount: 72,
    driftHex: 0xcbd7df,
    driftOpacity: 0.10,
    driftFallSpeed: 1.6,
    driftWidthM: 0.48,
    driftLengthM: 6.2,
    driftSpanXZ: 130,
    driftSpanY: 56,
  },
  obsidian_caldera: {
    seed: 6299,
    birdKind: 'swift',
    birdPrimaryHex: 0x2c2829,
    birdSecondaryHex: 0x8f5634,
    birdScale: 1.36,
    birdSpeed: 0.58,
    flockBaseAglM: 135,
    flockHeightSpanM: 76,
    marineEnabled: false,
    marineCount: 0,
    marineTintHex: 0x1a3f50,
    marineOpacity: 0.0,
    floraCount: 84,
    floraBaseHex: 0x4b4338,
    floraTipHex: 0x87775c,
    floraHeightM: 0.58,
    floraWidthM: 0.20,
    driftKind: 'ash',
    driftCount: 96,
    driftHex: 0xc98b61,
    driftOpacity: 0.14,
    driftFallSpeed: -1.4, // Buoyant upward thermal ash drift
    driftWidthM: 0.22,
    driftLengthM: 2.2,
    driftSpanXZ: 130,
    driftSpanY: 64,
  },
  aurora_fjord: {
    seed: 7351,
    birdKind: 'tern',
    birdPrimaryHex: 0xcfdce3,
    birdSecondaryHex: 0x5c7282,
    birdScale: 1.50,
    birdSpeed: 0.46,
    flockBaseAglM: 88,
    flockHeightSpanM: 54,
    marineEnabled: true,
    marineCount: 6,
    marineTintHex: 0x123244,
    marineOpacity: 0.42,
    floraCount: 120,
    floraBaseHex: 0x4a5d5b,
    floraTipHex: 0x99b3b8,
    floraHeightM: 0.62,
    floraWidthM: 0.22,
    driftKind: 'snow',
    driftCount: 100,
    driftHex: 0xc4dce8,
    driftOpacity: 0.15,
    driftFallSpeed: 2.3,
    driftWidthM: 0.18,
    driftLengthM: 1.8,
    driftSpanXZ: 120,
    driftSpanY: 54,
  },
  orion_ridge: {
    seed: 8419,
    birdKind: 'falcon',
    birdPrimaryHex: 0x4f5670,
    birdSecondaryHex: 0xb99d83,
    birdScale: 1.60,
    birdSpeed: 0.44,
    flockBaseAglM: 145,
    flockHeightSpanM: 82,
    marineEnabled: false,
    marineCount: 0,
    marineTintHex: 0x1a3f50,
    marineOpacity: 0.0,
    floraCount: 140,
    floraBaseHex: 0x47514c,
    floraTipHex: 0x8d8291,
    floraHeightM: 0.68,
    floraWidthM: 0.23,
    driftKind: 'mist',
    driftCount: 80,
    driftHex: 0xb7bfd6,
    driftOpacity: 0.11,
    driftFallSpeed: 1.4,
    driftWidthM: 0.56,
    driftLengthM: 6.8,
    driftSpanXZ: 145,
    driftSpanY: 62,
  },
};

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG
// ---------------------------------------------------------------------------

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

// ---------------------------------------------------------------------------
// GLSL Shaders (strictly zero reserved words, zero dead uniforms, edge0 < edge1)
// ---------------------------------------------------------------------------

export const ECO_FLOCK_VERT = /* glsl */ `
  attribute vec4 aOrbit;
  attribute vec4 aKin;
  uniform float uEcoTime;
  varying vec3 vTint;
  varying float vShade;

  void main() {
    float cx = aOrbit.x;
    float cy = aOrbit.y;
    float cz = aOrbit.z;
    float radius = aOrbit.w;

    float speed = aKin.x;
    float phase = aKin.y;
    float flapFreq = aKin.z;
    float birdScale = aKin.w;

    float ang = phase + uEcoTime * speed;
    float cosA = cos(ang);
    float sinA = sin(ang);

    // Subtle rising thermal spiral wobble
    float climb = sin(uEcoTime * 0.22 + phase * 1.7) * 9.0;
    float radWobble = 1.0 + 0.14 * sin(uEcoTime * 0.31 + phase * 2.3);
    float r = radius * radWobble;

    vec3 centerPos = vec3(cx + cosA * r, cy + climb, cz + sinA * r);
    vec3 forwardDir = normalize(vec3(-sinA, 0.0, cosA));
    vec3 radialOut = vec3(cosA, 0.0, sinA);

    // Gentle wingbeat concentrated in outer wingtips (|position.x|)
    float wingSpan = abs(position.x);
    float flapWave = sin(uEcoTime * flapFreq + phase * 3.1) * 0.42;
    float glideMod = 0.35 + 0.65 * smoothstep(0.15, 0.85, abs(sin(uEcoTime * 0.18 + phase)));
    float wingY = position.y + wingSpan * wingSpan * flapWave * glideMod;

    // Gentle inward thermal bank
    float bankAngle = 0.26 + 0.08 * sin(uEcoTime * 0.45 + phase);
    float cb = cos(bankAngle);
    float sb = sin(bankAngle);

    vec3 lp = vec3(position.x, wingY, position.z) * birdScale;
    vec3 upBank = vec3(0.0, cb, 0.0) - radialOut * sb;
    vec3 rightBank = radialOut * cb + vec3(0.0, sb, 0.0);

    vec3 worldPos = centerPos + rightBank * lp.x + upBank * lp.y + forwardDir * lp.z;

    #ifdef USE_INSTANCING_COLOR
      vTint = instanceColor;
    #else
      vTint = vec3(0.82, 0.84, 0.86);
    #endif
    vShade = clamp(0.76 + 0.24 * (0.5 + 0.5 * upBank.y) + 0.10 * wingSpan, 0.6, 1.08);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export const ECO_FLOCK_FRAG = /* glsl */ `
  varying vec3 vTint;
  varying float vShade;

  void main() {
    gl_FragColor = vec4(clamp(vTint * vShade, 0.0, 0.94), 1.0);
  }
`;

export const ECO_MARINE_VERT = /* glsl */ `
  attribute vec4 aSwim;
  attribute vec4 aSwimKin;
  uniform float uEcoTime;
  varying vec2 vBodyUv;
  varying float vSpecies;

  void main() {
    float cx = aSwim.x;
    float waterDepthY = aSwim.y;
    float cz = aSwim.z;
    float radius = aSwim.w;

    float speed = aSwimKin.x;
    float phase = aSwimKin.y;
    float bodyScale = aSwimKin.z;
    float species = aSwimKin.w;

    float ang = phase + uEcoTime * speed;
    float cosA = cos(ang);
    float sinA = sin(ang);
    float rx = radius;
    float rz = radius * 0.78;

    vec3 posWorld = vec3(cx + cosA * rx, waterDepthY, cz + sinA * rz);
    vec3 tangentDir = normalize(vec3(-sinA * rx, 0.0, cosA * rz));
    vec3 sideDir = vec3(-tangentDir.z, 0.0, tangentDir.x);

    // Subtle sinusoidal swimming fluke / pectoral glide
    vec3 lp = position * bodyScale;
    float alongTail = smoothstep(-0.2, 1.0, lp.z / max(bodyScale, 0.01));
    float sway = sin(uEcoTime * (species < 0.5 ? 2.1 : 1.4) + phase * 2.0 + lp.z * 0.35);
    lp.x += sway * (species < 0.5 ? 0.14 : 0.42) * alongTail * bodyScale;
    lp.y += sin(uEcoTime * 1.8 + phase) * 0.10 * abs(position.x) * (species < 0.5 ? 1.0 : 0.3);

    vec3 finalPos = posWorld + sideDir * lp.x + vec3(0.0, lp.y, 0.0) + tangentDir * lp.z;
    vBodyUv = uv;
    vSpecies = species;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(finalPos, 1.0);
  }
`;

export const ECO_MARINE_FRAG = /* glsl */ `
  uniform vec3 uMarineTint;
  uniform float uMarineOpacity;
  varying vec2 vBodyUv;
  varying float vSpecies;

  void main() {
    vec2 q = (vBodyUv - 0.5) * 2.0;
    float mask = 0.0;
    if (vSpecies < 0.5) {
      // Manta ray diamond wings + trailing whip tail
      float wing = 1.0 - smoothstep(0.68, 0.98, abs(q.x) * 1.05 + abs(q.y + 0.12) * 1.55);
      float tail = (1.0 - smoothstep(0.03, 0.10, abs(q.x))) * smoothstep(-0.08, 0.18, q.y) * (1.0 - smoothstep(0.75, 0.98, q.y));
      mask = max(wing, tail * 0.72);
    } else {
      // Baleen whale silhouette with pectoral fins & crescent fluke
      float body = 1.0 - smoothstep(0.72, 0.98, (q.x * q.x) / 0.14 + (q.y * q.y) / 0.68);
      float fins = 1.0 - smoothstep(0.45, 0.85, (abs(q.x) - 0.28) * 3.0 + abs(q.y + 0.22) * 4.2);
      float fluke = (1.0 - smoothstep(0.08, 0.20, abs(q.y - 0.76))) * (1.0 - smoothstep(0.42, 0.72, abs(q.x)));
      mask = clamp(max(body, max(fins * 0.85, fluke * 0.85)), 0.0, 1.0);
    }
    float alpha = mask * uMarineOpacity;
    if (alpha < 0.015) discard;
    gl_FragColor = vec4(uMarineTint, alpha);
  }
`;

export const ECO_FLORA_VERT = /* glsl */ `
  attribute vec4 aFlora;
  uniform float uEcoTime;
  uniform vec2 uWindXZ;
  varying float vBladeH;
  varying float vTintMix;

  void main() {
    float wx = aFlora.x;
    float wy = aFlora.y;
    float wz = aFlora.z;
    float hScale = aFlora.w;

    float hNorm = clamp(position.y, 0.0, 1.0);
    float windLen = max(length(uWindXZ), 0.001);
    vec2 windDir = uWindXZ / windLen;
    float gust = 0.65 + 0.35 * sin(uEcoTime * 1.45 + wx * 0.09 + wy * 0.05 + wz * 0.07);
    float flutter = sin(uEcoTime * 3.6 + wx * 0.41 + wz * 0.37) * 0.28;
    float bendAmt = hNorm * hNorm * (0.24 * clamp(windLen / 8.0, 0.25, 1.35) * gust + flutter * 0.25) * hScale;

    vec4 instWorld = instanceMatrix * vec4(position * hScale, 1.0);
    instWorld.x += windDir.x * bendAmt;
    instWorld.z += windDir.y * bendAmt;
    instWorld.y -= abs(bendAmt) * 0.16;
    vBladeH = hNorm;
    vTintMix = fract(sin(wx * 12.9898 + wz * 78.233) * 43758.5453);
    gl_Position = projectionMatrix * modelViewMatrix * instWorld;
  }
`;

export const ECO_FLORA_FRAG = /* glsl */ `
  uniform vec3 uFloraBase;
  uniform vec3 uFloraTip;
  varying float vBladeH;
  varying float vTintMix;

  void main() {
    vec3 col = mix(uFloraBase, uFloraTip, smoothstep(0.05, 0.96, vBladeH));
    // Ground contact AO near soil root
    float rootAo = mix(0.58, 1.0, smoothstep(0.0, 0.42, vBladeH));
    col *= rootAo * (0.90 + 0.18 * vTintMix);
    gl_FragColor = vec4(clamp(col, 0.0, 0.92), 1.0);
  }
`;

export const ECO_DRIFT_VERT = /* glsl */ `
  attribute vec4 aDriftSeed;
  uniform float uEcoTime;
  uniform vec3 uFocusPos;
  uniform vec2 uWindXZ;
  uniform vec2 uBoxSpan;
  uniform float uFallSpeed;
  uniform float uDriftWidth;
  uniform float uDriftLength;
  varying vec2 vUv;
  varying float vFade;

  void main() {
    float spanXZ = uBoxSpan.x;
    float spanY = uBoxSpan.y;

    float sx = aDriftSeed.x;
    float sy = aDriftSeed.y;
    float sz = aDriftSeed.z;
    float sp = aDriftSeed.w;

    vec3 drift = vec3(
      sx * spanXZ + uWindXZ.x * uEcoTime * (0.45 + sp * 0.35),
      sy * spanY - uFallSpeed * uEcoTime * (0.8 + sp * 0.4),
      sz * spanXZ + uWindXZ.y * uEcoTime * (0.45 + sp * 0.35)
    );

    vec3 rel = vec3(
      mod(drift.x - uFocusPos.x + spanXZ * 0.5, spanXZ) - spanXZ * 0.5,
      mod(drift.y - uFocusPos.y + spanY * 0.5, spanY) - spanY * 0.5,
      mod(drift.z - uFocusPos.z + spanXZ * 0.5, spanXZ) - spanXZ * 0.5
    );

    vec3 center = uFocusPos + rel;
    float horizDist = length(rel.xz) / max(spanXZ * 0.5, 1.0);
    float vertDist = abs(rel.y) / max(spanY * 0.5, 1.0);
    vFade = (1.0 - smoothstep(0.55, 0.98, horizDist)) * (1.0 - smoothstep(0.55, 0.98, vertDist));

    // Slant ribbon softly along effective drift velocity
    float speedY = abs(uFallSpeed) > 0.1 ? -uFallSpeed : -1.0;
    vec3 velDir = normalize(vec3(uWindXZ.x * 0.35, speedY, uWindXZ.y * 0.35));
    vec3 viewVec = cameraPosition - center;
    vec3 sideDir = cross(velDir, viewVec);
    float sideLen = length(sideDir);
    sideDir = sideLen > 1e-4 ? sideDir / sideLen : vec3(1.0, 0.0, 0.0);

    vec3 worldPos = center + sideDir * (position.x * uDriftWidth) + velDir * (position.y * uDriftLength);
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export const ECO_DRIFT_FRAG = /* glsl */ `
  uniform vec3 uDriftColor;
  uniform float uDriftOpacity;
  uniform float uWeatherScale;
  uniform float uPureFlowDim;
  varying vec2 vUv;
  varying float vFade;

  void main() {
    float across = 1.0 - smoothstep(0.0, 0.5, abs(vUv.x - 0.5));
    float along = 1.0 - smoothstep(0.0, 0.5, abs(vUv.y - 0.5));
    float alpha = across * along * vFade * uDriftOpacity * uWeatherScale * uPureFlowDim;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(uDriftColor, clamp(alpha, 0.0, 0.28));
  }
`;

// ---------------------------------------------------------------------------
// Compact Geometry Builders (zero texture fetches)
// ---------------------------------------------------------------------------

/** Sleek aerodynamic soaring bird with swept wings + forked tail pointing along +Z. */
function buildBirdGeometry(): THREE.BufferGeometry {
  const pos: number[] = [
    // Left wing (nose -> leading tip -> trailing root)
    0.0, 0.04, 0.42, -1.05, 0.10, -0.08, -0.14, 0.0, -0.22,
    // Left outer swept tip
    -0.55, 0.08, 0.08, -1.42, 0.16, -0.32, -0.78, 0.05, -0.24,
    // Right wing
    0.0, 0.04, 0.42, 0.14, 0.0, -0.22, 1.05, 0.10, -0.08,
    // Right outer swept tip
    0.55, 0.08, 0.08, 0.78, 0.05, -0.24, 1.42, 0.16, -0.32,
    // Sleek central body + fanned tail
    0.0, 0.06, 0.52, -0.12, 0.0, -0.18, 0.12, 0.0, -0.18,
    0.0, 0.02, -0.12, -0.28, 0.04, -0.58, 0.28, 0.04, -0.58,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/** 3-blade crossed wind-swayed flora tuft anchored at y = 0 with tip in [0..1] (height scaled via aFlora.w). */
function buildFloraTuftGeometry(widthM: number, heightM: number): THREE.BufferGeometry {
  const safeH = Math.max(heightM, 0.01);
  const hw = (widthM * 0.5) / safeH;
  const pos: number[] = [];
  const angles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3];
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i];
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const leanX = Math.cos(a + Math.PI * 0.5) * hw * 0.9;
    const leanZ = Math.sin(a + Math.PI * 0.5) * hw * 0.9;
    const bladeH = 0.78 + 0.11 * i;
    // Single crisp tapered blade triangle (zero alpha overdraw)
    pos.push(
      -ca * hw, 0.0, -sa * hw,
      ca * hw, 0.0, sa * hw,
      leanX, bladeH, leanZ
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function buildFlockMesh(
  profile: BiomeEcosystemProfile,
  terrain: TerrainField,
  climate: ClimateConfig,
  rng: () => number
): { mesh: THREE.InstancedMesh; cues: LivingEcosystemThermalCue[]; birdCount: number } {
  const cues: LivingEcosystemThermalCue[] = [];
  const flockCount = 3;
  const birdsPerFlock = 12;
  const totalBirds = flockCount * birdsPerFlock;

  // Deterministic well-separated thermal anchors inside inner terrain bowl (200..850m)
  const baseAngles = [0.6, 2.7, 4.7];
  for (let f = 0; f < flockCount; f++) {
    const angle = baseAngles[f] + (rng() - 0.5) * 0.45;
    const dist = 240 + f * 185 + rng() * 140;
    const cx = Math.cos(angle) * dist;
    const cz = Math.sin(angle) * dist - 140;
    const gY = finiteOr(terrain.heightAt(cx, cz), 0);
    const wY = finiteOr(terrain.waterHeightAt(cx, cz), -999);
    const floorY = Math.max(gY, wY > -900 ? wY : climate.waterLevel > -900 ? climate.waterLevel : gY);
    const baseY = floorY + profile.flockBaseAglM + f * 24;
    const radiusM = 34 + f * 11 + rng() * 18;
    cues.push({
      id: `eco_thermal_${f}`,
      x: cx,
      y: baseY,
      z: cz,
      radiusM,
      heightM: profile.flockHeightSpanM,
      birdCount: birdsPerFlock,
      birdKind: profile.birdKind,
    });
  }

  const geo = buildBirdGeometry();
  const orbitArr = new Float32Array(totalBirds * 4);
  const kinArr = new Float32Array(totalBirds * 4);
  const primary = new THREE.Color(profile.birdPrimaryHex);
  const secondary = new THREE.Color(profile.birdSecondaryHex);
  const scratchCol = new THREE.Color();

  const uEcoTime = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    uniforms: { uEcoTime },
    vertexShader: ECO_FLOCK_VERT,
    fragmentShader: ECO_FLOCK_FRAG,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, totalBirds);
  mesh.name = 'living_eco_soaring_flocks';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const ident = new THREE.Matrix4();
  let idx = 0;
  for (let f = 0; f < cues.length; f++) {
    const cue = cues[f];
    const dir = f % 2 === 0 ? 1 : -1;
    for (let b = 0; b < cue.birdCount; b++) {
      const o = idx * 4;
      orbitArr[o] = cue.x;
      orbitArr[o + 1] = cue.y + (rng() - 0.5) * cue.heightM * 0.5;
      orbitArr[o + 2] = cue.z;
      orbitArr[o + 3] = cue.radiusM * (0.72 + rng() * 0.55);

      kinArr[o] = dir * profile.birdSpeed * (0.82 + rng() * 0.36);
      kinArr[o + 1] = (b / cue.birdCount) * Math.PI * 2 + rng() * 0.7;
      kinArr[o + 2] = 4.2 + rng() * 2.4;
      kinArr[o + 3] = profile.birdScale * (0.82 + rng() * 0.38);

      scratchCol.copy(primary).lerp(secondary, rng());
      mesh.setMatrixAt(idx, ident);
      mesh.setColorAt(idx, scratchCol);
      idx++;
    }
  }
  geo.setAttribute('aOrbit', new THREE.InstancedBufferAttribute(orbitArr, 4));
  geo.setAttribute('aKin', new THREE.InstancedBufferAttribute(kinArr, 4));
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  return { mesh, cues, birdCount: totalBirds };
}

function buildMarineMesh(
  profile: BiomeEcosystemProfile,
  terrain: TerrainField,
  climate: ClimateConfig,
  rng: () => number
): { mesh: THREE.InstancedMesh | null; count: number } {
  if (!profile.marineEnabled || profile.marineCount <= 0) {
    return { mesh: null, count: 0 };
  }
  const hasWater = climate.hasOcean || climate.hasRiver || climate.waterLevel > -900;
  if (!hasWater) {
    return { mesh: null, count: 0 };
  }

  const anchors: Array<{ x: number; y: number; z: number; r: number; scale: number; species: number }> = [];
  for (let attempt = 0; attempt < 260 && anchors.length < profile.marineCount; attempt++) {
    const angle = attempt * 2.39996 + rng() * 0.5;
    const dist = 90 + (attempt / 260) * 860;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist - 180;
    const gY = finiteOr(terrain.heightAt(x, z), 0);
    const wRaw = finiteOr(terrain.waterHeightAt(x, z), -999);
    const wY = wRaw > -900 ? wRaw : climate.waterLevel > -900 ? climate.waterLevel : -999;
    if (wY <= -900) continue;
    const depth = wY - gY;
    if (depth < 2.6) continue;

    const subDepth = Math.min(3.2, Math.max(1.2, depth * 0.48));
    const species = attempt % 3 === 0 ? 1 : 0; // Manta rays + gentle baleen whale silhouettes
    anchors.push({
      x,
      y: wY - subDepth,
      z,
      r: species > 0.5 ? 52 + rng() * 34 : 26 + rng() * 22,
      scale: species > 0.5 ? 12.5 + rng() * 4.5 : 5.4 + rng() * 2.4,
      species,
    });
  }

  if (anchors.length === 0) {
    return { mesh: null, count: 0 };
  }

  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);

  const swimArr = new Float32Array(anchors.length * 4);
  const kinArr = new Float32Array(anchors.length * 4);
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const o = i * 4;
    swimArr[o] = a.x;
    swimArr[o + 1] = a.y;
    swimArr[o + 2] = a.z;
    swimArr[o + 3] = a.r;

    kinArr[o] = (i % 2 === 0 ? 1 : -1) * (a.species > 0.5 ? 0.14 : 0.28) * (0.85 + rng() * 0.3);
    kinArr[o + 1] = rng() * Math.PI * 2;
    kinArr[o + 2] = a.scale;
    kinArr[o + 3] = a.species;
  }
  geo.setAttribute('aSwim', new THREE.InstancedBufferAttribute(swimArr, 4));
  geo.setAttribute('aSwimKin', new THREE.InstancedBufferAttribute(kinArr, 4));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uEcoTime: { value: 0 },
      uMarineTint: { value: new THREE.Color(profile.marineTintHex) },
      uMarineOpacity: { value: profile.marineOpacity },
    },
    vertexShader: ECO_MARINE_VERT,
    fragmentShader: ECO_MARINE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, anchors.length);
  mesh.name = 'living_eco_marine_silhouettes';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const ident = new THREE.Matrix4();
  for (let i = 0; i < anchors.length; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, count: anchors.length };
}

function buildFloraMesh(
  profile: BiomeEcosystemProfile,
  terrain: TerrainField,
  climate: ClimateConfig,
  rng: () => number
): { mesh: THREE.InstancedMesh | null; count: number } {
  if (profile.floraCount <= 0) {
    return { mesh: null, count: 0 };
  }

  const placements: Array<{ x: number; y: number; z: number; yaw: number; scale: number }> = [];
  const maxAttempts = profile.floraCount * 8;
  for (let i = 0; i < maxAttempts && placements.length < profile.floraCount; i++) {
    const angle = i * 2.39996 + rng() * 0.4;
    const dist = 16 + Math.sqrt((i + 1) / maxAttempts) * 420;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist - 140;

    const gY = finiteOr(terrain.heightAt(x, z), NaN);
    if (!Number.isFinite(gY)) continue;

    const wRaw = finiteOr(terrain.waterHeightAt(x, z), -999);
    const wY = wRaw > -900 ? wRaw : climate.waterLevel > -900 ? climate.waterLevel : -999;
    if (wY > -900 && gY < wY + 0.45) continue;

    // Gentle slope filter so blades don't float on cliff faces
    const hx = finiteOr(terrain.heightAt(x + 1.5, z), gY);
    const hz = finiteOr(terrain.heightAt(x, z + 1.5), gY);
    const grad = Math.hypot((hx - gY) / 1.5, (hz - gY) / 1.5);
    if (grad > 0.72) continue;

    placements.push({
      x,
      y: gY - 0.08,
      z,
      yaw: rng() * Math.PI * 2,
      scale: (0.78 + rng() * 0.65) * profile.floraHeightM,
    });
  }

  if (placements.length === 0) {
    return { mesh: null, count: 0 };
  }

  const geo = buildFloraTuftGeometry(profile.floraWidthM, profile.floraHeightM);
  const floraAttrArr = new Float32Array(placements.length * 4);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uEcoTime: { value: 0 },
      uWindXZ: { value: new THREE.Vector2(CLOUD_WIND_VX, CLOUD_WIND_VZ) },
      uFloraBase: { value: new THREE.Color(profile.floraBaseHex) },
      uFloraTip: { value: new THREE.Color(profile.floraTipHex) },
    },
    vertexShader: ECO_FLORA_VERT,
    fragmentShader: ECO_FLORA_FRAG,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, placements.length);
  mesh.name = 'living_eco_flora_strips';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const dummyPos = new THREE.Vector3();
  const dummyQuat = new THREE.Quaternion();
  const dummyScale = new THREE.Vector3(1, 1, 1);
  const dummyMat = new THREE.Matrix4();
  const upAxis = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    dummyPos.set(p.x, p.y, p.z);
    dummyQuat.setFromAxisAngle(upAxis, p.yaw);
    dummyMat.compose(dummyPos, dummyQuat, dummyScale);
    mesh.setMatrixAt(i, dummyMat);

    const o = i * 4;
    floraAttrArr[o] = p.x;
    floraAttrArr[o + 1] = p.y;
    floraAttrArr[o + 2] = p.z;
    floraAttrArr[o + 3] = p.scale;
  }
  geo.setAttribute('aFlora', new THREE.InstancedBufferAttribute(floraAttrArr, 4));
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, count: placements.length };
}

function buildDriftShaftsMesh(
  profile: BiomeEcosystemProfile,
  rng: () => number
): { mesh: THREE.InstancedMesh | null; count: number } {
  if (profile.driftCount <= 0) {
    return { mesh: null, count: 0 };
  }

  const geo = new THREE.PlaneGeometry(1, 1);
  const seedArr = new Float32Array(profile.driftCount * 4);
  for (let i = 0; i < profile.driftCount; i++) {
    const o = i * 4;
    seedArr[o] = rng() - 0.5;
    seedArr[o + 1] = rng() - 0.5;
    seedArr[o + 2] = rng() - 0.5;
    seedArr[o + 3] = rng();
  }
  geo.setAttribute('aDriftSeed', new THREE.InstancedBufferAttribute(seedArr, 4));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uEcoTime: { value: 0 },
      uFocusPos: { value: new THREE.Vector3(0, 18, -140) },
      uWindXZ: { value: new THREE.Vector2(CLOUD_WIND_VX, CLOUD_WIND_VZ) },
      uBoxSpan: { value: new THREE.Vector2(profile.driftSpanXZ, profile.driftSpanY) },
      uFallSpeed: { value: profile.driftFallSpeed },
      uDriftWidth: { value: profile.driftWidthM },
      uDriftLength: { value: profile.driftLengthM },
      uDriftColor: { value: new THREE.Color(profile.driftHex) },
      uDriftOpacity: { value: profile.driftOpacity },
      uWeatherScale: { value: 1.0 },
      uPureFlowDim: { value: 1.0 },
    },
    vertexShader: ECO_DRIFT_VERT,
    fragmentShader: ECO_DRIFT_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, profile.driftCount);
  mesh.name = 'living_eco_weather_drift';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const ident = new THREE.Matrix4();
  for (let i = 0; i < profile.driftCount; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, count: profile.driftCount };
}

/**
 * Compact D6 living-ecosystem layer strictly bounded to <= 4 instanced drawables (cap <= 6):
 * 1. Biome-tailored soaring bird flocks (thermal cues)
 * 2. Underwater marine silhouettes (manta rays & whales where deep water exists)
 * 3. Grounded wind-swayed flora strips
 * 4. Camera-local subtle weather drift shafts
 *
 * Strictly zero per-frame heap allocations in `update()`, zero REFLECTION_LAYER flags,
 * and idempotent GPU disposal.
 */
export function createLivingEcosystems(options: LivingEcosystemsOptions): LivingEcosystemsSystem {
  const { biome, terrain, climate } = options;
  const profile = BIOME_PROFILES[biome] ?? BIOME_PROFILES.aurelia_mesa;
  const rng = makeRng(profile.seed + Math.trunc(finiteOr(options.seedOffset, 0)));

  const group = new THREE.Group();
  group.name = `living_ecosystems_${biome}`;

  const flockBuilt = buildFlockMesh(profile, terrain, climate, rng);
  const marineBuilt = buildMarineMesh(profile, terrain, climate, rng);
  const floraBuilt = buildFloraMesh(profile, terrain, climate, rng);
  const driftBuilt = buildDriftShaftsMesh(profile, rng);

  const ownedMeshes: THREE.InstancedMesh[] = [];
  const registerMesh = (m: THREE.InstancedMesh | null): void => {
    if (!m) return;
    ownedMeshes.push(m);
    group.add(m);
  };

  registerMesh(flockBuilt.mesh);
  registerMesh(marineBuilt.mesh);
  registerMesh(floraBuilt.mesh);
  registerMesh(driftBuilt.mesh);

  const flockUniforms = (flockBuilt.mesh?.material as THREE.ShaderMaterial | undefined)?.uniforms;
  const marineUniforms = (marineBuilt.mesh?.material as THREE.ShaderMaterial | undefined)?.uniforms;
  const floraUniforms = (floraBuilt.mesh?.material as THREE.ShaderMaterial | undefined)?.uniforms;
  const driftUniforms = (driftBuilt.mesh?.material as THREE.ShaderMaterial | undefined)?.uniforms;

  const baseWeatherScale =
    profile.driftKind === 'rain'
      ? Math.max(0.35, Math.min(1.0, finiteOr(climate.rainIntensity, 0.55) + 0.3))
      : profile.driftKind === 'dust'
        ? Math.max(0.45, Math.min(1.0, finiteOr(climate.dustIntensity, 0.5) + 0.35))
        : profile.driftKind === 'ash'
          ? Math.max(0.45, Math.min(1.0, finiteOr(climate.emberIntensity, 0.55) + 0.35))
          : 0.82;

  let disposed = false;
  let internalTime = 0;

  const system: LivingEcosystemsSystem = {
    group,
    biome,
    drawableCount: ownedMeshes.length,
    counts: {
      drawables: ownedMeshes.length,
      flocks: flockBuilt.cues.length,
      birds: flockBuilt.birdCount,
      marine: marineBuilt.count,
      flora: floraBuilt.count,
      driftShafts: driftBuilt.count,
    },
    thermalCues: flockBuilt.cues,
    flockMesh: flockBuilt.mesh,
    marineMesh: marineBuilt.mesh,
    floraMesh: floraBuilt.mesh,
    driftShaftsMesh: driftBuilt.mesh,

    update(
      dt: number,
      simTime: number,
      focusX = 0,
      focusY = 20,
      focusZ = -140,
      windX = CLOUD_WIND_VX,
      windZ = CLOUD_WIND_VZ,
      weatherIntensity?: number
    ): void {
      if (disposed) return;

      const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;
      internalTime += safeDt;
      const t = Number.isFinite(simTime) ? simTime : internalTime;
      const wx = Number.isFinite(windX) ? windX : CLOUD_WIND_VX;
      const wz = Number.isFinite(windZ) ? windZ : CLOUD_WIND_VZ;

      if (flockUniforms) {
        flockUniforms.uEcoTime.value = t;
      }
      if (marineUniforms) {
        marineUniforms.uEcoTime.value = t;
      }
      if (floraUniforms) {
        floraUniforms.uEcoTime.value = t;
        (floraUniforms.uWindXZ.value as THREE.Vector2).set(wx, wz);
      }
      if (driftUniforms) {
        driftUniforms.uEcoTime.value = t;
        (driftUniforms.uFocusPos.value as THREE.Vector3).set(
          Number.isFinite(focusX) ? focusX : 0,
          Number.isFinite(focusY) ? focusY : 20,
          Number.isFinite(focusZ) ? focusZ : -140
        );
        (driftUniforms.uWindXZ.value as THREE.Vector2).set(wx, wz);
        const wScale =
          weatherIntensity !== undefined && Number.isFinite(weatherIntensity)
            ? Math.max(0, Math.min(1.25, weatherIntensity))
            : baseWeatherScale;
        driftUniforms.uWeatherScale.value = wScale;
      }
    },

    setVisible(visible: boolean): void {
      if (disposed) return;
      group.visible = Boolean(visible);
    },

    setMicroDetailVisible(visible: boolean): void {
      if (disposed) return;
      const show = Boolean(visible);
      if (floraBuilt.mesh) floraBuilt.mesh.visible = show;
      if (driftBuilt.mesh) driftBuilt.mesh.visible = show;
    },

    setPureFlow(enabled: boolean): void {
      if (disposed) return;
      if (driftUniforms) {
        driftUniforms.uPureFlowDim.value = enabled ? 0.25 : 1.0;
      }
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
        const mat = mesh.material;
        if (Array.isArray(mat)) {
          for (let j = 0; j < mat.length; j++) mat[j].dispose();
        } else {
          mat.dispose();
        }
        mesh.dispose();
      }
      ownedMeshes.length = 0;
      (system as { drawableCount: number }).drawableCount = 0;
      (system as { flockMesh: THREE.InstancedMesh | null }).flockMesh = null;
      (system as { marineMesh: THREE.InstancedMesh | null }).marineMesh = null;
      (system as { floraMesh: THREE.InstancedMesh | null }).floraMesh = null;
      (system as { driftShaftsMesh: THREE.InstancedMesh | null }).driftShaftsMesh = null;
    },
  };

  return system;
}
