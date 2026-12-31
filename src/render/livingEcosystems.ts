import * as THREE from 'three';
import { CLOUD_WIND_VX, CLOUD_WIND_VZ, type ClimateConfig } from '../sim/climate';
import { PARKOUR_COURSES_A } from '../sim/surface/parkourCoursesA';
import { PARKOUR_COURSES_B } from '../sim/surface/parkourCoursesB';
import { SWELLS, SWELL_EPOCH, oceanGravity, swellScale } from '../sim/swell';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import { AERIAL_FOG_GLSL } from './atmosphericFog';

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
  applyClimate(climate: ClimateConfig): void;
  setSunDir(dir: { x: number; y: number; z: number }): void;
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
    birdPrimaryHex: 0x1a1513,
    birdSecondaryHex: 0x7b6046,
    birdScale: 2.38,
    birdSpeed: 0.40,
    flockBaseAglM: 108,
    flockHeightSpanM: 50,
    marineEnabled: false,
    marineCount: 0,
    marineTintHex: 0x1a3f50,
    marineOpacity: 0.0,
    floraCount: 360,
    floraBaseHex: 0x3b5227,
    floraTipHex: 0xb9aa52,
    floraHeightM: 0.94,
    floraWidthM: 0.34,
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
    marineTintHex: 0x16243d,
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
    marineCount: 18,
    marineTintHex: 0x0e1c38,
    marineOpacity: 0.64,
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
    floraCount: 0,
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

function resolveEcoHazeDensity(climate: ClimateConfig): number {
  if (typeof climate.hazeDensity === 'number' && Number.isFinite(climate.hazeDensity) && climate.hazeDensity > 0) {
    return climate.hazeDensity;
  }
  return 0.00018 + climate.baseHumidity * 0.0001 + climate.dustIntensity * 0.00014;
}

interface EcoAtmosphereUniforms {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  skyZenith: THREE.Color;
  skyHorizon: THREE.Color;
  hazeColor: THREE.Color;
  hazeDensity: number;
  valleyBaseY: number;
  dustFactor: number;
}

function buildEcoAtmosphere(climate: ClimateConfig, terrain: TerrainField): EcoAtmosphereUniforms {
  const waterLevel = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  return {
    sunDir: new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize(),
    sunColor: new THREE.Color(climate.sunColorHex),
    skyZenith: new THREE.Color(climate.skyZenithHex),
    skyHorizon: new THREE.Color(climate.skyHorizonHex),
    hazeColor: new THREE.Color(climate.hazeColorHex),
    hazeDensity: resolveEcoHazeDensity(climate),
    valleyBaseY: waterLevel > -900 ? waterLevel : terrain.config.baseAltitude,
    dustFactor: climate.dustIntensity,
  };
}

function getBiomeParkourAnchors(biome: TerrainBiomeId): Array<{ x: number; z: number }> {
  const anchors: Array<{ x: number; z: number }> = [];
  const allCourses = [...PARKOUR_COURSES_A, ...PARKOUR_COURSES_B];
  for (let i = 0; i < allCourses.length; i++) {
    const course = allCourses[i];
    if (course.biome !== biome) continue;
    anchors.push({ x: course.startPos.x, z: course.startPos.z });
    for (let j = 0; j < course.pieces.length; j++) {
      const p = course.pieces[j];
      anchors.push({ x: p.x, z: p.z });
    }
    anchors.push({ x: course.finishPos.x, z: course.finishPos.z });
  }
  return anchors;
}

export const ECO_FLOCK_VERT = /* glsl */ `
  attribute vec4 aOrbit;
  attribute vec4 aKin;
  uniform float uEcoTime;
  varying vec3 vTint;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vWingSpan;

  void main() {
    float cx = aOrbit.x;
    float cy = aOrbit.y;
    float cz = aOrbit.z;
    float radius = aOrbit.w;

    float speed = aKin.x;
    float phase = aKin.y;
    float flapFreq = aKin.z;
    float birdScale = aKin.w;

    float dirSign = speed < 0.0 ? -1.0 : 1.0;
    float ang = phase + uEcoTime * speed;
    float cosA = cos(ang);
    float sinA = sin(ang);

    // Subtle rising thermal spiral wobble
    float climb = sin(uEcoTime * 0.22 + phase * 1.7) * 9.0;
    float radWobble = 1.0 + 0.14 * sin(uEcoTime * 0.31 + phase * 2.3);
    float r = radius * radWobble;

    vec3 centerPos = vec3(cx + cosA * r, cy + climb, cz + sinA * r);
    vec3 forwardDir = normalize(vec3(-sinA, 0.0, cosA)) * dirSign;
    vec3 radialOut = vec3(cosA, 0.0, sinA);
    vec3 rightBase = radialOut * dirSign;

    // Gentle wingbeat concentrated in outer wingtips (|position.x|)
    float wingSpan = abs(position.x);
    float flapWave = sin(uEcoTime * flapFreq + phase * 3.1) * 0.42;
    float glideMod = 0.35 + 0.65 * smoothstep(0.15, 0.85, abs(sin(uEcoTime * 0.18 + phase)));
    float wingY = position.y + wingSpan * wingSpan * flapWave * glideMod;

    // Inward thermal bank matched to orbit travel direction (always tilts upBank toward -radialOut)
    float bankAngle = (0.28 + 0.08 * sin(uEcoTime * 0.45 + phase)) * dirSign;
    float cb = cos(bankAngle);
    float sb = sin(bankAngle);

    vec3 lp = vec3(position.x, wingY, position.z) * birdScale;
    vec3 upBank = vec3(0.0, cb, 0.0) - rightBase * sb;
    vec3 rightBank = rightBase * cb + vec3(0.0, sb, 0.0);

    vec3 localWorld = centerPos + rightBank * lp.x + upBank * lp.y + forwardDir * lp.z;
    vec4 wp = modelMatrix * vec4(localWorld, 1.0);
    vec3 nWorld = normalize(rightBank * normal.x + upBank * normal.y + forwardDir * normal.z);

    #ifdef USE_INSTANCING_COLOR
      vTint = instanceColor;
    #else
      vTint = vec3(0.82, 0.84, 0.86);
    #endif
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * nWorld);
    vWingSpan = wingSpan;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const ECO_FLOCK_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uHazeColor;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;
  uniform float uDustFactor;
  varying vec3 vTint;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vWingSpan;

  ${AERIAL_FOG_GLSL}

  void main() {
    vec3 N = normalize(vWorldNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 toCam = cameraPosition - vWorldPos;
    float distToCam = length(toCam);
    vec3 V = toCam / max(distToCam, 0.001);

    float ndl = max(dot(N, uSunDir), 0.0);
    vec3 skyFill = mix(uSkyHorizon, uSkyZenith, 0.45);
    vec3 hemi = mix(uSkyHorizon * 0.42, skyFill * 0.78, N.y * 0.5 + 0.5);
    float rim = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.1);
    float backlit = pow(clamp(dot(-V, uSunDir), 0.0, 1.0), 2.4);
    float tipAccent = 0.84 + 0.24 * clamp(vWingSpan, 0.0, 1.5);
    vec3 lit = vTint * tipAccent * (hemi * 0.78 + uSunColor * (ndl * 1.05 + 0.08));
    lit += mix(uSkyHorizon, uSunColor, 0.55) * rim * (0.20 + backlit * 0.22);

    vec3 fogged = evalAerialVolumetricFog(
      min(lit, vec3(0.94)),
      cameraPosition,
      vWorldPos,
      uSunDir,
      uSunColor,
      uHazeColor,
      skyFill,
      uHazeDensity,
      uValleyBaseY,
      115.0,
      420.0,
      0.85,
      uDustFactor,
      0.78
    );
    gl_FragColor = vec4(clamp(fogged, 0.0, 0.94), 1.0);
  }
`;

const SWELL_DOM = SWELLS[0];
const SWELL_PKT_WIDTH = SWELL_DOM.length * 7;
const SWELL_PKT_RATE = (Math.PI * 2) / SWELL_PKT_WIDTH;
const SWELL_PKT_OFFSET = 0.16 * SWELL_PKT_WIDTH;

export const ECO_MARINE_VERT = /* glsl */ `
  attribute vec4 aSwim;
  attribute vec4 aSwimKin;
  attribute float aSwellScale;
  attribute vec2 aFlowDir;
  attribute float aRiverMask;
  uniform float uEcoTime;
  uniform float uOceanGravity;
  varying vec2 vBodyUv;
  varying float vSpecies;
  varying vec3 vWorldPos;

  float evalMarineSwellY(vec2 pXZ, float gravity, float t, float scale, vec2 flowDir, float riverMask) {
    if (gravity <= 0.001 || scale <= 0.005) return 0.0;
    float wt = t + ${SWELL_EPOCH.toFixed(2)};
    float groupSpd = sqrt(gravity * ${SWELL_DOM.length.toFixed(1)} * 0.15915494) * ${SWELL_DOM.speed.toFixed(2)} * 0.5;
    float pktPhase = ${SWELL_PKT_RATE.toFixed(6)} * (dot(pXZ, vec2(${SWELL_DOM.dx.toFixed(2)}, ${SWELL_DOM.dz.toFixed(2)})) - ${SWELL_PKT_OFFSET.toFixed(2)} - groupSpd * wt);
    float pkt = smoothstep(-0.35, 0.85, -cos(pktPhase));
    float dispY = 0.0;
${SWELLS.map((w) => {
  const k = (Math.PI * 2) / w.length;
  const dirExpr = w.dx !== 0 ? `vec2(${w.dx.toFixed(2)}, ${w.dz.toFixed(2)})` : 'flowDir';
  const ampScaleExpr = w.dx !== 0 ? 'scale' : 'scale * (0.45 + 0.55 * riverMask)';
  return `    {
      float kW = ${k.toFixed(6)};
      float omegaW = sqrt(gravity * kW) * ${w.speed.toFixed(2)};
      float phaseW = kW * dot(pXZ, ${dirExpr}) - omegaW * wt;
      dispY += (${(w.steep / k).toFixed(4)} * ${ampScaleExpr} * pkt) * sin(phaseW);
    }`;
}).join('\n')}
    return dispY;
  }

  void main() {
    float cx = aSwim.x;
    float waterDepthY = aSwim.y;
    float cz = aSwim.z;
    float radius = aSwim.w;

    float speed = aSwimKin.x;
    float phase = aSwimKin.y;
    float bodyScale = aSwimKin.z;
    float species = aSwimKin.w;

    float dirSign = speed < 0.0 ? -1.0 : 1.0;
    float ang = phase + uEcoTime * speed;
    float cosA = cos(ang);
    float sinA = sin(ang);
    float rx = radius;
    float rz = radius * 0.78;

    vec3 posWorld = vec3(cx + cosA * rx, waterDepthY, cz + sinA * rz);
    vec3 tangentDir = normalize(vec3(-sinA * rx, 0.0, cosA * rz)) * dirSign;
    vec3 sideDir = vec3(-tangentDir.z, 0.0, tangentDir.x);

    // Sinusoidal swimming fluke / pectoral glide weighted strictly onto the trailing tail (-lp.z)
    vec3 lp = position * bodyScale;
    float alongTail = smoothstep(-0.2, 0.55, -lp.z / max(bodyScale, 0.01));
    float sway = sin(uEcoTime * (species < 0.5 ? 2.1 : 1.4) + phase * 2.0 - lp.z * 0.35);
    lp.x += sway * (species < 0.5 ? 0.12 : 0.36) * alongTail * bodyScale;
    lp.y += sin(uEcoTime * 1.8 + phase) * 0.10 * abs(position.x) * (species < 0.5 ? 1.0 : 0.3);

    vec3 localWorld = posWorld + sideDir * lp.x + vec3(0.0, lp.y, 0.0) + tangentDir * lp.z;
    float swellLift = evalMarineSwellY(localWorld.xz, uOceanGravity, uEcoTime, aSwellScale, aFlowDir, aRiverMask);
    localWorld.y += swellLift + (aSwellScale > 0.005 ? 0.32 : 0.24);
    vec4 wp = modelMatrix * vec4(localWorld, 1.0);
    vBodyUv = uv;
    vSpecies = species;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const ECO_MARINE_FRAG = /* glsl */ `
  uniform float uEcoTime;
  uniform vec3 uMarineTint;
  uniform float uMarineOpacity;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uHazeColor;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;
  uniform float uDustFactor;
  varying vec2 vBodyUv;
  varying float vSpecies;
  varying vec3 vWorldPos;

  ${AERIAL_FOG_GLSL}

  void main() {
    vec2 q = (vBodyUv - 0.5) * 2.0;
    float ax = abs(q.x);
    float f = -q.y; // +1 = forward nose/head, -1 = trailing tail tip
    float mask = 0.0;
    float core = 0.0;
    if (vSpecies < 0.5) {
      // Anatomical oceanic manta ray: swept curved pectoral wings + cephalic lobes + slender whip tail
      float lead = 0.46 - 0.16 * ax - 0.44 * pow(max(ax, 0.0001), 1.85);
      float trail = -0.22 + 0.34 * pow(max(ax, 0.0001), 0.65) - 0.22 * ax * ax;
      float wingBand = (1.0 - smoothstep(lead - 0.04, lead + 0.03, f)) * smoothstep(trail - 0.035, trail + 0.035, f);
      float spanEnv = 1.0 - smoothstep(0.86, 0.96, ax);
      float wing = wingBand * spanEnv;
      float torso = 1.0 - smoothstep(0.68, 1.0, (ax * ax) / (0.19 * 0.19) + pow(max(abs(f - 0.12) / 0.38, 0.0001), 2.0));
      float pelvic = 1.0 - smoothstep(0.65, 1.0, (ax * ax) / (0.10 * 0.10) + pow(max(abs(f + 0.20) / 0.14, 0.0001), 2.0));
      float lobeT = clamp((f - 0.38) / 0.20, 0.0, 1.0);
      float lobeX = 0.122 - 0.048 * lobeT * lobeT;
      float lobeHalfW = mix(0.040, 0.012, lobeT) * sqrt(max(1.0 - lobeT * lobeT * 0.85, 0.04));
      float lobeDist = abs(ax - lobeX) / max(lobeHalfW, 0.008);
      float lobeEnv = smoothstep(0.36, 0.42, f) * (1.0 - smoothstep(0.54, 0.59, f));
      float cephalic = (1.0 - smoothstep(0.45, 1.0, lobeDist)) * lobeEnv;
      float mouthNotch = (1.0 - smoothstep(0.032, 0.072, ax)) * smoothstep(0.40, 0.47, f);
      float tailT = clamp((-0.20 - f) / 0.76, 0.0, 1.0);
      float tailW = 0.022 * (1.0 - 0.68 * tailT) + 0.009;
      float tail = (1.0 - smoothstep(tailW * 0.48, tailW * 1.12, ax)) * smoothstep(-0.96, -0.84, f) * (1.0 - smoothstep(-0.22, -0.12, f));
      mask = clamp(max(max(wing, torso * 0.96) * (1.0 - mouthNotch * 0.96), max(cephalic * 0.94, max(pelvic * 0.85, tail * 0.86))), 0.0, 1.0);
      core = (1.0 - smoothstep(0.0, 0.54, ax)) * (1.0 - smoothstep(0.0, 0.46, abs(f - 0.10))) * mask;
    } else {
      // Anatomical baleen whale: broad rounded rostrum, tapered fusiform body, swept flippers & crescent fluke
      float tBody = clamp((0.84 - f) / 1.54, 0.0, 1.0);
      float headBulge = pow(max(sin(clamp(tBody / 0.34, 0.0, 1.0) * 1.5707963), 0.0001), 0.72);
      float taper = pow(max(1.0 - clamp((tBody - 0.30) / 0.70, 0.0, 1.0), 0.0001), 1.30);
      float halfW = 0.032 + 0.165 * (tBody < 0.30 ? headBulge : taper);
      float body = (1.0 - smoothstep(halfW - 0.022, halfW + 0.022, ax)) * smoothstep(-0.76, -0.66, f) * (1.0 - smoothstep(0.76, 0.85, f));
      float fx = clamp((ax - 0.11) / 0.49, 0.0, 1.0);
      float flipCenter = 0.30 - 0.34 * pow(max(fx, 0.0001), 1.18);
      float flipHalf = 0.095 * (1.0 - 0.72 * fx) + 0.014;
      float flipper = (1.0 - smoothstep(flipHalf - 0.022, flipHalf + 0.022, abs(f - flipCenter))) * smoothstep(0.08, 0.15, ax) * (1.0 - smoothstep(0.52, 0.62, ax));
      float tx = clamp(ax / 0.43, 0.0, 1.0);
      float flukeCenter = -0.71 - 0.17 * tx * tx;
      float flukeHalf = 0.082 * sqrt(max(1.0 - tx * tx * 0.90, 0.02)) + 0.012;
      float notch = (1.0 - smoothstep(0.0, 0.055, ax)) * (1.0 - smoothstep(-0.76, -0.71, f));
      float fluke = (1.0 - smoothstep(flukeHalf - 0.018, flukeHalf + 0.018, abs(f - flukeCenter))) * (1.0 - smoothstep(0.37, 0.44, ax)) * (1.0 - notch * 0.88);
      mask = clamp(max(body, max(flipper * 0.95, fluke * 0.96)), 0.0, 1.0);
      core = (1.0 - smoothstep(0.0, 0.14, ax)) * smoothstep(-0.62, -0.20, f) * (1.0 - smoothstep(0.45, 0.78, f)) * mask;
    }
    vec3 toCam = cameraPosition - vWorldPos;
    float distToCam = length(toCam);
    float ndv = clamp(abs(toCam.y) / max(distToCam, 0.001), 0.0, 1.0);
    // Keep grazing low-flight silhouettes clearly readable over sunlit lagoon swells
    float lookDownMod = mix(0.84, 1.0, smoothstep(0.06, 0.52, ndv));
    float alpha = mask * uMarineOpacity * lookDownMod;
    if (alpha < 0.02) discard;

    float sunPen = clamp(uSunDir.y * 0.5 + 0.22, 0.18, 0.75);
    vec3 skyFill = mix(uSkyHorizon, uSkyZenith, 0.45);
    // Full-wingspan dark-indigo/slate-navy dorsal albedo (0.055..0.215), zero bright outer rim
    float ridgeGrad = clamp(core, 0.0, 1.0);
    vec3 dorsalIndigo = mix(vec3(0.055, 0.095, 0.165), vec3(0.085, 0.145, 0.215), 1.0 - ridgeGrad * 0.55);
    vec3 tintNorm = clamp(uMarineTint * 1.4 + vec3(0.14, 0.16, 0.22), vec3(0.06), vec3(0.18));
    vec3 dorsalCol = mix(dorsalIndigo, tintNorm, 0.28);
    // Subtle internal refracted caustic mottling strictly inside body interior (zero outer halo)
    float causticWave = 0.5 + 0.5 * sin(vWorldPos.x * 0.85 + uEcoTime * 1.45) * cos(vWorldPos.z * 0.78 - uEcoTime * 1.15);
    float innerCaustic = causticWave * smoothstep(0.32, 0.88, core);
    vec3 lit = dorsalCol * mix(vec3(0.50, 0.62, 0.78), uSunColor * 0.56 + skyFill * 0.24, sunPen * 0.44);
    lit += vec3(0.24, 0.56, 0.68) * innerCaustic * sunPen * 0.08;
    float farFade = 1.0 - smoothstep(420.0, 1100.0, distToCam);
    vec3 fogged = evalAerialVolumetricFog(
      min(lit, vec3(0.82)),
      cameraPosition,
      vWorldPos,
      uSunDir,
      uSunColor,
      uHazeColor,
      skyFill,
      uHazeDensity,
      uValleyBaseY,
      115.0,
      420.0,
      0.85,
      uDustFactor,
      0.78
    );
    gl_FragColor = vec4(fogged, alpha * max(farFade, 0.10));
  }
`;

export const ECO_FLORA_VERT = /* glsl */ `
  attribute vec4 aFlora;
  uniform float uEcoTime;
  uniform vec2 uWindXZ;
  varying float vBladeH;
  varying float vTintMix;
  varying vec3 vWorldPos;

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
    vec4 wp = modelMatrix * instWorld;
    vBladeH = hNorm;
    vTintMix = fract(sin(wx * 12.9898 + wz * 78.233) * 43758.5453);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const ECO_FLORA_FRAG = /* glsl */ `
  uniform vec3 uFloraBase;
  uniform vec3 uFloraTip;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uHazeColor;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;
  uniform float uDustFactor;
  varying float vBladeH;
  varying float vTintMix;
  varying vec3 vWorldPos;

  ${AERIAL_FOG_GLSL}

  void main() {
    float goldShift = smoothstep(0.28, 0.88, vTintMix);
    vec3 variedTip = mix(uFloraTip * vec3(0.82, 1.06, 0.72), uFloraTip * vec3(1.12, 1.02, 0.66), goldShift);
    vec3 variedBase = mix(uFloraBase * vec3(0.86, 1.05, 0.78), uFloraBase * vec3(1.10, 0.94, 0.72), goldShift * 0.7);
    vec3 albedo = mix(variedBase, variedTip, smoothstep(0.05, 0.96, vBladeH));
    // Ground contact AO near soil root
    float rootAo = mix(0.52, 1.0, smoothstep(0.0, 0.44, vBladeH));
    vec3 viewDir = normalize(vWorldPos - cameraPosition);
    float sunWrap = max((uSunDir.y * 0.65 + 0.52) / 1.17, 0.22);
    float sss = pow(max(dot(viewDir, uSunDir), 0.0), 2.6) * vBladeH * 0.34;
    vec3 skyFill = mix(uSkyHorizon, uSkyZenith, 0.45);
    vec3 lit = albedo * rootAo * (0.86 + 0.26 * vTintMix) * (skyFill * 0.52 + uSunColor * (sunWrap * 0.88 + sss));

    vec3 fogged = evalAerialVolumetricFog(
      min(lit, vec3(0.92)),
      cameraPosition,
      vWorldPos,
      uSunDir,
      uSunColor,
      uHazeColor,
      skyFill,
      uHazeDensity,
      uValleyBaseY,
      115.0,
      420.0,
      0.85,
      uDustFactor,
      0.78
    );
    gl_FragColor = vec4(clamp(fogged, 0.0, 0.92), 1.0);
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
  varying vec3 vWorldPos;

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

    vec3 localWorld = center + sideDir * (position.x * uDriftWidth) + velDir * (position.y * uDriftLength);
    vec4 wp = modelMatrix * vec4(localWorld, 1.0);
    vUv = uv;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const ECO_DRIFT_FRAG = /* glsl */ `
  uniform vec3 uDriftColor;
  uniform float uDriftOpacity;
  uniform float uWeatherScale;
  uniform float uPureFlowDim;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uHazeColor;
  uniform float uHazeDensity;
  uniform float uValleyBaseY;
  uniform float uDustFactor;
  varying vec2 vUv;
  varying float vFade;
  varying vec3 vWorldPos;

  ${AERIAL_FOG_GLSL}

  void main() {
    float across = 1.0 - smoothstep(0.0, 0.5, abs(vUv.x - 0.5));
    float along = 1.0 - smoothstep(0.0, 0.5, abs(vUv.y - 0.5));
    float alpha = across * along * vFade * uDriftOpacity * uWeatherScale * uPureFlowDim;
    if (alpha < 0.004) discard;
    vec3 skyFill = mix(uSkyHorizon, uSkyZenith, 0.45);
    vec3 tinted = mix(uDriftColor, uDriftColor * (0.65 + 0.35 * uSunColor), 0.55);
    vec3 fogged = evalAerialVolumetricFog(
      tinted,
      cameraPosition,
      vWorldPos,
      uSunDir,
      uSunColor,
      uHazeColor,
      skyFill,
      uHazeDensity,
      uValleyBaseY,
      115.0,
      420.0,
      0.85,
      uDustFactor,
      0.78
    );
    gl_FragColor = vec4(clamp(fogged, 0.0, 0.94), clamp(alpha, 0.0, 0.28));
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

/** Dense multi-blade natural clump (4 offset sub-tufts x 3 blades = 12 tapered arching blades, anchored at y = 0). */
function buildFloraTuftGeometry(widthM: number, heightM: number): THREE.BufferGeometry {
  const safeH = Math.max(heightM, 0.01);
  const hw = (widthM * 0.5) / safeH;
  const pos: number[] = [];
  // 4 organic sub-tuft offsets inside a single natural grass clump patch
  const subTufts: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.0, 0.0, 1.0, 0.0],
    [0.42, 0.24, 0.86, 0.72],
    [-0.38, 0.30, 0.78, 1.65],
    [0.14, -0.42, 0.72, 2.48],
  ];
  const spread = hw * 2.9;
  for (let t = 0; t < subTufts.length; t++) {
    const [oxN, ozN, hMul, yawOff] = subTufts[t];
    const ox = oxN * spread;
    const oz = ozN * spread;
    for (let i = 0; i < 3; i++) {
      const a = yawOff + (i * Math.PI * 2) / 3;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const bow = 0.26 + 0.16 * ((t + i) % 3);
      const leanX = ox + Math.cos(a + Math.PI * 0.5) * (hw * 1.45 + bow * 0.35);
      const leanZ = oz + Math.sin(a + Math.PI * 0.5) * (hw * 1.45 + bow * 0.35);
      const bladeW = hw * (0.95 + 0.15 * (i % 2));
      const bladeH = (0.64 + 0.18 * i + 0.06 * (t % 2)) * hMul;
      // Tapered arching blade anchored solidly into soil root mound
      pos.push(
        ox - ca * bladeW, 0.0, oz - sa * bladeW,
        ox + ca * bladeW, 0.0, oz + sa * bladeW,
        leanX, bladeH, leanZ
      );
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function makeEcoAtmoUniforms(atmo: EcoAtmosphereUniforms): Record<string, THREE.IUniform> {
  return {
    uSunDir: { value: atmo.sunDir.clone() },
    uSunColor: { value: atmo.sunColor.clone() },
    uSkyZenith: { value: atmo.skyZenith.clone() },
    uSkyHorizon: { value: atmo.skyHorizon.clone() },
    uHazeColor: { value: atmo.hazeColor.clone() },
    uHazeDensity: { value: atmo.hazeDensity },
    uValleyBaseY: { value: atmo.valleyBaseY },
    uDustFactor: { value: atmo.dustFactor },
  };
}

function buildFlockMesh(
  biome: TerrainBiomeId,
  profile: BiomeEcosystemProfile,
  terrain: TerrainField,
  climate: ClimateConfig,
  atmo: EcoAtmosphereUniforms,
  rng: () => number
): { mesh: THREE.InstancedMesh; cues: LivingEcosystemThermalCue[]; birdCount: number } {
  const cues: LivingEcosystemThermalCue[] = [];
  const flockCount = 3;
  const birdsPerFlock = 12;
  const totalBirds = flockCount * birdsPerFlock;

  // Well-separated thermal anchors keeping Flock 0 framed squarely along the central valley sightline
  const baseAngles = [-Math.PI * 0.5, -2.02, 0.72];
  for (let f = 0; f < flockCount; f++) {
    const isHeroAurelia = biome === 'aurelia_mesa' && f === 0;
    const isMidAurelia = biome === 'aurelia_mesa' && f === 1;
    const angle = isMidAurelia
      ? -1.2 + (rng() - 0.5) * 0.16
      : f === 0
        ? baseAngles[0] + (rng() - 0.5) * 0.14
        : baseAngles[f] + (rng() - 0.5) * 0.36;
    const dist = isHeroAurelia
      ? 34 + rng() * 14
      : isMidAurelia
        ? 88 + rng() * 26
        : f === 0
          ? 92 + rng() * 34
          : 190 + f * 145 + rng() * 95;
    const cx = Math.cos(angle) * dist;
    const cz = isHeroAurelia
      ? Math.sin(angle) * dist - 52
      : isMidAurelia
        ? Math.sin(angle) * dist - 78
        : Math.sin(angle) * dist - (f === 0 ? 115 : 140);
    const gY = finiteOr(terrain.heightAt(cx, cz), 0);
    const wY = finiteOr(terrain.waterHeightAt(cx, cz), -999);
    const floorY = Math.max(gY, wY > -900 ? wY : climate.waterLevel > -900 ? climate.waterLevel : gY);
    const baseY = isHeroAurelia
      ? floorY + 46
      : isMidAurelia
        ? floorY + 62
        : floorY + profile.flockBaseAglM * (f === 0 ? 0.62 : 0.88) + f * 22;
    const radiusM = isHeroAurelia
      ? 17 + rng() * 6
      : isMidAurelia
        ? 23 + rng() * 6
        : f === 0
          ? 28 + rng() * 10
          : 34 + f * 11 + rng() * 16;
    cues.push({
      id: `eco_thermal_${f}`,
      x: cx,
      y: baseY,
      z: cz,
      radiusM,
      heightM: isHeroAurelia
        ? 20
        : isMidAurelia
          ? 24
          : profile.flockHeightSpanM * (f === 0 ? 0.72 : 1.0),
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
    uniforms: {
      uEcoTime,
      ...makeEcoAtmoUniforms(atmo),
    },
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
    const flockBoost =
      biome === 'aurelia_mesa' ? (f === 0 ? 2.08 : f === 1 ? 1.88 : 1.48) : f === 0 ? 1.68 : 1.48;
    for (let b = 0; b < cue.birdCount; b++) {
      const o = idx * 4;
      orbitArr[o] = cue.x;
      orbitArr[o + 1] = cue.y + (rng() - 0.5) * cue.heightM * 0.5;
      orbitArr[o + 2] = cue.z;
      orbitArr[o + 3] = cue.radiusM * (0.72 + rng() * 0.55);

      kinArr[o] = dir * profile.birdSpeed * (0.82 + rng() * 0.36);
      kinArr[o + 1] = (b / cue.birdCount) * Math.PI * 2 + rng() * 0.7;
      kinArr[o + 2] = 4.2 + rng() * 2.4;
      kinArr[o + 3] = profile.birdScale * flockBoost * (0.86 + rng() * 0.34);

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
  atmo: EcoAtmosphereUniforms,
  rng: () => number
): { mesh: THREE.InstancedMesh | null; count: number } {
  if (!profile.marineEnabled || profile.marineCount <= 0) {
    return { mesh: null, count: 0 };
  }
  const hasWater = climate.hasOcean || climate.hasRiver || climate.waterLevel > -900;
  if (!hasWater) {
    return { mesh: null, count: 0 };
  }

  const anchors: Array<{
    x: number;
    y: number;
    z: number;
    r: number;
    scale: number;
    species: number;
    swell: number;
    river: number;
    flowX: number;
    flowZ: number;
  }> = [];
  const marineBiome = terrain.config.biome;
  const hasOceanSwells = marineBiome === 'saturnia_spires' || marineBiome === 'orrery_lab';
  const tryAddMarine = (
    x: number,
    z: number,
    species: number,
    rMin: number,
    rSpan: number,
    isHero = false
  ): boolean => {
    const gY = finiteOr(terrain.heightAt(x, z), 0);
    const wRaw = finiteOr(terrain.waterHeightAt(x, z), -999);
    const wY = wRaw > -900 ? wRaw : climate.waterLevel > -900 ? climate.waterLevel : -999;
    if (wY <= -900) return false;
    const depth = wY - gY;
    if (depth < 4.2) return false;
    const river = finiteOr(terrain.riverMaskAt(x, z), 0);
    const r = rMin + rng() * rSpan;
    const scale = species > 0.5 ? 21.0 + rng() * 5.0 : 11.5 + rng() * 3.5;

    // Sample swellScale across orbit center, cardinal points (cx +- r, cz +- r), and swept outer wingtip corners
    // so max-orbit swell never drops any Pelagia pod beneath depthWrite ocean swells (even across troughs).
    const swCenter = finiteOr(swellScale(terrain, x, z, depth, river), 0);
    let swMin = swCenter;
    let swMax = swCenter;
    if (hasOceanSwells) {
      const outerR = r + scale * 0.55;
      const probes: ReadonlyArray<readonly [number, number]> = [
        [r, 0],
        [-r, 0],
        [0, r],
        [0, -r],
        [outerR, 0],
        [-outerR, 0],
        [0, outerR * 0.78],
        [0, -outerR * 0.78],
        [outerR * 0.707, outerR * 0.707],
        [-outerR * 0.707, outerR * 0.707],
        [outerR * 0.707, -outerR * 0.707],
        [-outerR * 0.707, -outerR * 0.707],
      ];
      for (let p = 0; p < probes.length; p++) {
        const px = x + probes[p][0];
        const pz = z + probes[p][1];
        const pwRaw = finiteOr(terrain.waterHeightAt(px, pz), -999);
        const pwY = pwRaw > -900 ? pwRaw : climate.waterLevel > -900 ? climate.waterLevel : -999;
        if (pwY <= -900) continue;
        const pDepth = pwY - finiteOr(terrain.heightAt(px, pz), 0);
        const pRiver = finiteOr(terrain.riverMaskAt(px, pz), 0);
        const pSw = finiteOr(swellScale(terrain, px, pz, pDepth, pRiver), 0);
        if (pSw < swMin) swMin = pSw;
        if (pSw > swMax) swMax = pSw;
      }
      if (!isHero && swMax - swMin > 0.045) return false;
    }

    let flowX = 0.72;
    let flowZ = 0.69;
    if (river > 0.08) {
      const rxDiff = finiteOr(terrain.riverCenterX(z + 12) - terrain.riverCenterX(z - 12), 0);
      const invLen = 1 / (Math.hypot(rxDiff, 24) || 1);
      flowX = rxDiff * invLen;
      flowZ = 24 * invLen;
    }

    // Place silhouette pass at mean water Y; ECO_MARINE_VERT lifts it by synced 4-wave swell height + crest clearance.
    anchors.push({
      x,
      y: wY + 0.04,
      z,
      r,
      scale,
      species,
      swell: swMax,
      river,
      flowX,
      flowZ,
    });
    return true;
  };

  // Seed 6 hero mantas/whales downrange in the sunlit open lagoon lane of 03_pelagia_low_caustics.png (clear of dash cutoff & cliff shadows)
  const heroPod: ReadonlyArray<readonly [number, number, number]> = [
    [84, -354, 0],
    [158, -385, 1],
    [168, -365, 0],
    [128, -422, 1],
    [150, -412, 0],
    [108, -326, 0],
  ];
  for (let i = 0; i < heroPod.length && anchors.length < profile.marineCount; i++) {
    const [px, pz, sp] = heroPod[i];
    tryAddMarine(px, pz, sp, sp > 0.5 ? 6 : 5, sp > 0.5 ? 4 : 4, true);
  }

  for (let attempt = 0; attempt < 280 && anchors.length < profile.marineCount; attempt++) {
    const angle = attempt * 2.39996 + rng() * 0.5;
    const dist = 55 + (attempt / 280) * 760;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist - 180;
    const species = attempt % 3 === 0 ? 1 : 0; // Manta rays + gentle baleen whale silhouettes
    tryAddMarine(x, z, species, species > 0.5 ? 46 : 24, species > 0.5 ? 28 : 20);
  }

  if (anchors.length === 0) {
    return { mesh: null, count: 0 };
  }

  const geo = new THREE.PlaneGeometry(1, 1, 4, 6);
  geo.rotateX(-Math.PI / 2);

  const swimArr = new Float32Array(anchors.length * 4);
  const kinArr = new Float32Array(anchors.length * 4);
  const swellArr = new Float32Array(anchors.length);
  const flowArr = new Float32Array(anchors.length * 2);
  const riverArr = new Float32Array(anchors.length);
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
    swellArr[i] = a.swell;
    const f2 = i * 2;
    flowArr[f2] = a.flowX;
    flowArr[f2 + 1] = a.flowZ;
    riverArr[i] = a.river;
  }
  geo.setAttribute('aSwim', new THREE.InstancedBufferAttribute(swimArr, 4));
  geo.setAttribute('aSwimKin', new THREE.InstancedBufferAttribute(kinArr, 4));
  geo.setAttribute('aSwellScale', new THREE.InstancedBufferAttribute(swellArr, 1));
  geo.setAttribute('aFlowDir', new THREE.InstancedBufferAttribute(flowArr, 2));
  geo.setAttribute('aRiverMask', new THREE.InstancedBufferAttribute(riverArr, 1));

  const marineGravity =
    marineBiome === 'saturnia_spires' || marineBiome === 'orrery_lab' ? oceanGravity(terrain) : 0;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uEcoTime: { value: 0 },
      uOceanGravity: { value: marineGravity },
      uMarineTint: { value: new THREE.Color(profile.marineTintHex) },
      uMarineOpacity: { value: Math.min(0.84, profile.marineOpacity + 0.18) },
      ...makeEcoAtmoUniforms(atmo),
    },
    vertexShader: ECO_MARINE_VERT,
    fragmentShader: ECO_MARINE_FRAG,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, anchors.length);
  mesh.name = 'living_eco_marine_silhouettes';
  mesh.renderOrder = 2;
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
  biome: TerrainBiomeId,
  profile: BiomeEcosystemProfile,
  terrain: TerrainField,
  climate: ClimateConfig,
  atmo: EcoAtmosphereUniforms,
  rng: () => number
): { mesh: THREE.InstancedMesh | null; count: number } {
  if (profile.floraCount <= 0) {
    return { mesh: null, count: 0 };
  }

  const placements: Array<{ x: number; y: number; z: number; yaw: number; scale: number }> = [];
  const tryPlaceFlora = (x: number, z: number, maxGrad: number, shorelineOnly = false): boolean => {
    const gY = finiteOr(terrain.heightAt(x, z), NaN);
    if (!Number.isFinite(gY)) return false;

    const wRaw = finiteOr(terrain.waterHeightAt(x, z), -999);
    const wY = wRaw > -900 ? wRaw : climate.waterLevel > -900 ? climate.waterLevel : -999;
    if (wY > -900 && gY < wY + 0.45) return false;
    if (shorelineOnly && (wY <= -900 || gY > wY + 6.5)) return false;

    // Gentle slope filter so blades don't float on cliff faces
    const hx = finiteOr(terrain.heightAt(x + 1.5, z), gY);
    const hz = finiteOr(terrain.heightAt(x, z + 1.5), gY);
    const grad = Math.hypot((hx - gY) / 1.5, (hz - gY) / 1.5);
    if (grad > maxGrad) return false;

    placements.push({
      x,
      y: gY - 0.08,
      z,
      yaw: rng() * Math.PI * 2,
      scale: (0.78 + rng() * 0.65) * profile.floraHeightM,
    });
    return true;
  };

  // Helper to stamp a natural clump of 3–5 tufts around a verified anchor point
  const tryPlaceClump = (cx: number, cz: number, maxGrad: number, limit: number, shorelineOnly = false): void => {
    if (placements.length >= limit) return;
    if (!tryPlaceFlora(cx, cz, maxGrad, shorelineOnly)) return;
    const extraTufts = 2 + Math.floor(rng() * 3); // 3–5 tufts total per clump patch
    for (let k = 0; k < extraTufts && placements.length < limit; k++) {
      const a = rng() * Math.PI * 2;
      const r = 0.65 + rng() * 2.25;
      tryPlaceFlora(cx + Math.cos(a) * r, cz + Math.sin(a) * r, maxGrad, false);
    }
  };

  // Pass 0 (Aurelia): dense green-gold shoreline grass clumps framing cal_deck_start/docks tarn bank
  const courseAnchors = getBiomeParkourAnchors(biome);
  if (biome === 'aurelia_mesa' && courseAnchors.length > 0) {
    const dockAnchor = courseAnchors[0];
    const dockTarget = Math.floor(profile.floraCount * 0.36);
    for (let i = 0; i < dockTarget * 12 && placements.length < dockTarget; i++) {
      const angle = i * 2.39996 + rng() * 0.5;
      const dist = 2.5 + rng() * 38;
      tryPlaceClump(
        dockAnchor.x + Math.cos(angle) * dist,
        dockAnchor.z + Math.sin(angle) * dist,
        0.88,
        dockTarget,
        i < dockTarget * 6
      );
    }
  }

  // Pass 1: Seed dense multi-tuft clumps along actual biome parkour courses / trails
  if (courseAnchors.length > 0) {
    const courseTarget = Math.floor(profile.floraCount * 0.72);
    const courseAttempts = courseTarget * 10;
    for (let i = 0; i < courseAttempts && placements.length < courseTarget; i++) {
      const anchor = courseAnchors[i % courseAnchors.length];
      const angle = i * 2.39996 + rng() * 0.65;
      const dist = 4 + rng() * 68;
      tryPlaceClump(anchor.x + Math.cos(angle) * dist, anchor.z + Math.sin(angle) * dist, 0.78, courseTarget);
    }
  }

  // Pass 2: Shoreline-anchored natural clumps along river/lake/lagoon margins
  const shoreTarget = Math.min(profile.floraCount, placements.length + Math.floor(profile.floraCount * 0.25));
  const shoreAttempts = profile.floraCount * 10;
  for (let i = 0; i < shoreAttempts && placements.length < shoreTarget; i++) {
    const angle = i * 2.39996 + rng() * 0.4;
    const dist = 16 + Math.sqrt((i + 1) / shoreAttempts) * 720;
    tryPlaceClump(Math.cos(angle) * dist, Math.sin(angle) * dist - 160, 0.78, shoreTarget, true);
  }

  // Pass 3: Populate landing-zone basin & outer dry islands so aquatic worlds hit >=90% target
  const landingAttempts = profile.floraCount * 10;
  for (let i = 0; i < landingAttempts && placements.length < profile.floraCount; i++) {
    const angle = i * 2.39996 + rng() * 0.4;
    const dist = 16 + Math.sqrt((i + 1) / landingAttempts) * 980;
    tryPlaceClump(Math.cos(angle) * dist, Math.sin(angle) * dist - 140, 0.78, profile.floraCount);
  }

  // Pass 4: Wide relaxed-slope dry-land search around parkour anchors + landing for steep sea-stack archipelagos
  if (placements.length < profile.floraCount) {
    const fallbackAttempts = profile.floraCount * 18;
    const anchors = courseAnchors.length > 0 ? courseAnchors : [{ x: 0, z: -140 }];
    for (let i = 0; i < fallbackAttempts && placements.length < profile.floraCount; i++) {
      const useAnchor = i % 2 === 0;
      const a = useAnchor ? anchors[i % anchors.length] : { x: 0, z: -140 };
      const angle = i * 2.39996 + rng() * 0.9;
      const dist = useAnchor ? 4 + rng() * 210 : 40 + Math.sqrt((i + 1) / fallbackAttempts) * 1250;
      tryPlaceFlora(a.x + Math.cos(angle) * dist, a.z + Math.sin(angle) * dist, 0.96);
    }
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
      ...makeEcoAtmoUniforms(atmo),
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
  atmo: EcoAtmosphereUniforms,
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
      ...makeEcoAtmoUniforms(atmo),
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
 * 3. Grounded wind-swayed flora strips around parkour courses & landing basin
 * 4. Camera-local subtle weather drift shafts
 *
 * Strictly zero per-frame heap allocations in `update()`, zero REFLECTION_LAYER flags,
 * and idempotent GPU disposal.
 */
export function createLivingEcosystems(options: LivingEcosystemsOptions): LivingEcosystemsSystem {
  const { biome, terrain, climate } = options;
  const profile = BIOME_PROFILES[biome] ?? BIOME_PROFILES.aurelia_mesa;
  const rng = makeRng(profile.seed + Math.trunc(finiteOr(options.seedOffset, 0)));
  const atmo = buildEcoAtmosphere(climate, terrain);

  const group = new THREE.Group();
  group.name = `living_ecosystems_${biome}`;

  const flockBuilt = buildFlockMesh(biome, profile, terrain, climate, atmo, rng);
  const marineBuilt = buildMarineMesh(profile, terrain, climate, atmo, rng);
  const floraBuilt = buildFloraMesh(biome, profile, terrain, climate, atmo, rng);
  const driftBuilt = buildDriftShaftsMesh(profile, atmo, rng);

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

    applyClimate(nextClimate: ClimateConfig): void {
      if (disposed || !nextClimate) return;
      const hazeDensity = resolveEcoHazeDensity(nextClimate);
      const dustFactor = finiteOr(nextClimate.dustIntensity, 0);
      const applyTo = (u: Record<string, THREE.IUniform> | undefined): void => {
        if (!u) return;
        if (u.uSunColor) (u.uSunColor.value as THREE.Color).set(nextClimate.sunColorHex);
        if (u.uSkyZenith) (u.uSkyZenith.value as THREE.Color).set(nextClimate.skyZenithHex);
        if (u.uSkyHorizon) (u.uSkyHorizon.value as THREE.Color).set(nextClimate.skyHorizonHex);
        if (u.uHazeColor) (u.uHazeColor.value as THREE.Color).set(nextClimate.hazeColorHex);
        if (u.uHazeDensity) u.uHazeDensity.value = hazeDensity;
        if (u.uDustFactor) u.uDustFactor.value = dustFactor;
      };
      applyTo(flockUniforms);
      applyTo(marineUniforms);
      applyTo(floraUniforms);
      applyTo(driftUniforms);
      system.setSunDir(nextClimate.sunDir);
    },

    setSunDir(dir: { x: number; y: number; z: number }): void {
      if (disposed || !dir) return;
      const { x, y, z } = dir;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      const lenSq = x * x + y * y + z * z;
      if (lenSq <= 1e-6) return;
      const invLen = 1 / Math.sqrt(lenSq);
      const nx = x * invLen;
      const ny = y * invLen;
      const nz = z * invLen;
      if (flockUniforms?.uSunDir) (flockUniforms.uSunDir.value as THREE.Vector3).set(nx, ny, nz);
      if (marineUniforms?.uSunDir) (marineUniforms.uSunDir.value as THREE.Vector3).set(nx, ny, nz);
      if (floraUniforms?.uSunDir) (floraUniforms.uSunDir.value as THREE.Vector3).set(nx, ny, nz);
      if (driftUniforms?.uSunDir) (driftUniforms.uSunDir.value as THREE.Vector3).set(nx, ny, nz);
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
