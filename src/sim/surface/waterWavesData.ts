import type { Vec3 } from '../math';
import { surfaceAt } from '../swell';
import { TerrainField, getTerrainPreset, type TerrainBiomeId } from '../terrain';

const TWO_PI = Math.PI * 2;
const GRAVITY = 9.81;

/** Shoreline depth ramp (m) over which Gerstner swells taper smoothly to zero, shared with the water shader. */
export const WATER_WAVE_DEPTH_ATTEN_M = 11.0;


export interface WaterSurfaceSample {
  /** Displaced water surface world Y elevation (m). */
  waterY: number;
  /** Exact analytical unit upward surface normal. */
  normal: Vec3;
  /** Lagrangian orbital water-particle velocity (m/s). */
  orbitalVel: Vec3;
  /** Unsigned local surface slope magnitude |dh/ds| = hypot(nx, nz) / ny. */
  waveSlope: number;
  /** Normalized crest peaking factor in [0, 1] (0 trough, 1 sharp crest). */
  crestFactor: number;
  /** Wind-over-water vector (m/s), guaranteed non-zero for sailing. */
  windVec: Vec3;
  /** Instantaneous crest/whitecap spray intensity in [0, 1]. */
  sprayIntensity: number;
  /** Local high-frequency chop / agitation factor in [0, 1]. */
  chopFactor: number;
}

export interface GerstnerComponent {
  /** Unit horizontal propagation direction X. */
  readonly dirX: number;
  /** Unit horizontal propagation direction Z. */
  readonly dirZ: number;
  /** Wavelength in meters. */
  readonly wavelength: number;
  /** Trochoidal steepness Q*A*k (sum across components kept <= 0.52). */
  readonly steepness: number;
  /** Deep-water dispersion phase speed multiplier. */
  readonly speedScale: number;
  /** Static phase offset (rad). */
  readonly phaseOffset: number;
  /** Weight indicating contribution to high-frequency chop [0..1]. */
  readonly chopWeight: number;
  /** Precomputed wavenumber k = 2*pi / wavelength (1/m). */
  readonly k: number;
  /** Precomputed wave amplitude A = steepness / k (m). */
  readonly amp: number;
  /** Precomputed angular frequency omega = k * sqrt(g / k) * speedScale (rad/s). */
  readonly omega: number;
  /** Precomputed k * A (= steepness). */
  readonly wa: number;
}

export interface WaterWaveProfile {
  readonly biome: TerrainBiomeId;
  readonly label: string;
  readonly components: readonly GerstnerComponent[];
  /** Sum of all component amplitudes (m). */
  readonly maxAmplitude: number;
  /** Typical peak displacement scale used to normalize crestFactor (m). */
  readonly referenceHeight: number;
  /** Prevailing unit wind direction X. */
  readonly windDirX: number;
  /** Prevailing unit wind direction Z. */
  readonly windDirZ: number;
  /** Baseline sailing wind speed (m/s). */
  readonly baseWindSpeed: number;
  /** Minimum wind floor so apparent-wind sailing stays lively in lulls (m/s). */
  readonly minWindSpeed: number;
  /** Coherent gust modulation amplitude (m/s). */
  readonly gustAmp: number;
  /** Baseline biome chop characteristic in [0, 1]. */
  readonly baseChop: number;
  /** Biome spray excitability scalar (0..1.5). */
  readonly sprayGain: number;
}

function makeComponent(
  rawDirX: number,
  rawDirZ: number,
  wavelength: number,
  steepness: number,
  speedScale: number,
  phaseOffset: number,
  chopWeight: number
): GerstnerComponent {
  const len = Math.hypot(rawDirX, rawDirZ) || 1;
  const dirX = rawDirX / len;
  const dirZ = rawDirZ / len;
  const k = TWO_PI / wavelength;
  const c = Math.sqrt(GRAVITY / k) * speedScale;
  const omega = k * c;
  const amp = steepness / k;
  return Object.freeze({
    dirX,
    dirZ,
    wavelength,
    steepness,
    speedScale,
    phaseOffset,
    chopWeight,
    k,
    amp,
    omega,
    wa: steepness,
  });
}

function makeProfile(
  biome: TerrainBiomeId,
  label: string,
  components: GerstnerComponent[],
  windDirX: number,
  windDirZ: number,
  baseWindSpeed: number,
  minWindSpeed: number,
  gustAmp: number,
  baseChop: number,
  sprayGain: number
): Readonly<WaterWaveProfile> {
  const wLen = Math.hypot(windDirX, windDirZ) || 1;
  let maxAmplitude = 0;
  for (let i = 0; i < components.length; i++) {
    maxAmplitude += components[i].amp;
  }
  return Object.freeze({
    biome,
    label,
    components: Object.freeze(components),
    maxAmplitude,
    referenceHeight: Math.max(0.25, maxAmplitude * 0.72),
    windDirX: windDirX / wLen,
    windDirZ: windDirZ / wLen,
    baseWindSpeed,
    minWindSpeed,
    gustAmp,
    baseChop,
    sprayGain,
  });
}

/**
 * Exhaustive biome-tuned Gerstner/swell wave & sailing-wind profiles across all 8 worlds.
 * Total steepness per biome is kept <= 0.50 so trochoidal waves stay strictly single-valued
 * and loop-free with exact horizontal pullback inversion.
 */
const WATER_WAVE_PROFILES: Record<TerrainBiomeId, Readonly<WaterWaveProfile>> = {
  // Aurelia-79 Alpine Tarn Lake — crisp mountain swells & katabatic gusts
  aurelia_mesa: makeProfile(
    'aurelia_mesa',
    'Alpine Tarn Swell',
    [
      makeComponent(0.74, 0.67, 48.0, 0.072, 1.05, 0.4, 0.15),
      makeComponent(-0.48, 0.88, 29.0, 0.068, 1.12, 1.7, 0.35),
      makeComponent(0.91, -0.41, 16.0, 0.065, 1.22, 3.1, 0.65),
      makeComponent(0.58, 0.81, 9.5, 0.052, 1.35, 4.6, 0.92),
    ],
    0.76,
    0.65,
    10.8,
    6.5,
    2.8,
    0.42,
    0.85
  ),

  // Calypso-4 Flooded Rainforest Delta — brisk rhythmic river-delta rollers & warm cross-chop
  calypso_canyon: makeProfile(
    'calypso_canyon',
    'Delta Rollers',
    [
      makeComponent(-0.52, 0.85, 54.0, 0.112, 1.14, 0.9, 0.2),
      makeComponent(0.62, 0.78, 31.0, 0.105, 1.22, 2.4, 0.42),
      makeComponent(-0.86, 0.51, 18.0, 0.095, 1.32, 4.0, 0.72),
      makeComponent(0.34, -0.94, 10.5, 0.078, 1.42, 5.1, 0.95),
    ],
    -0.54,
    0.84,
    12.0,
    7.4,
    3.2,
    0.56,
    1.05
  ),

  // Pelagia-54 Endless Open Ocean — big clean glassy swells (shared directly with environmentBuilders.ts shader)
  saturnia_spires: makeProfile(
    'saturnia_spires',
    'Glassy Ocean Swell',
    [
      makeComponent(0.84, 0.54, 122.0, 0.145, 1.08, 0.0, 0.08),
      makeComponent(-0.42, 0.91, 74.0, 0.125, 1.15, 1.3, 0.16),
      makeComponent(0.95, -0.31, 42.0, 0.092, 1.24, 2.7, 0.34),
      makeComponent(0.79, 0.61, 22.0, 0.068, 1.3, 4.2, 0.62),
    ],
    0.81,
    0.59,
    14.6,
    9.2,
    3.0,
    0.28,
    0.95
  ),

  // Sahara-Prime Oasis Caldera — sunlit thermal ripples & dry desert wind streaks
  hyperion_trench: makeProfile(
    'hyperion_trench',
    'Oasis Wind Ripples',
    [
      makeComponent(0.84, 0.54, 36.0, 0.072, 1.04, 0.6, 0.18),
      makeComponent(-0.62, 0.78, 20.0, 0.068, 1.14, 2.1, 0.42),
      makeComponent(0.92, 0.39, 11.5, 0.062, 1.26, 3.7, 0.72),
      makeComponent(0.48, -0.88, 6.8, 0.048, 1.34, 5.3, 0.96),
    ],
    0.85,
    0.53,
    9.6,
    5.8,
    2.9,
    0.36,
    0.72
  ),

  // Gaia-79 Grand Planetary Traverse — balanced coastal swells & lively sailing chop
  orrery_lab: makeProfile(
    'orrery_lab',
    'Traverse Bay Swell',
    [
      makeComponent(0.79, -0.61, 88.0, 0.105, 1.08, 0.2, 0.12),
      makeComponent(-0.36, 0.93, 52.0, 0.098, 1.16, 1.9, 0.3),
      makeComponent(0.94, 0.34, 27.0, 0.088, 1.25, 3.4, 0.6),
      makeComponent(0.41, -0.91, 14.0, 0.07, 1.36, 4.9, 0.88),
    ],
    0.8,
    -0.6,
    13.0,
    8.0,
    3.1,
    0.45,
    0.92
  ),

  // Vulcan-79 Crater Lake Moat — calm glassy thermal ripples with steady convective sailing breeze
  obsidian_caldera: makeProfile(
    'obsidian_caldera',
    'Thermal Caldera Ripples',
    [
      makeComponent(-0.78, -0.63, 44.0, 0.032, 0.88, 0.5, 0.06),
      makeComponent(0.66, -0.75, 25.0, 0.03, 0.96, 2.0, 0.18),
      makeComponent(-0.41, 0.91, 13.0, 0.028, 1.06, 3.6, 0.38),
      makeComponent(0.88, 0.47, 7.0, 0.024, 1.15, 5.0, 0.58),
    ],
    -0.79,
    -0.61,
    7.4,
    5.0,
    2.0,
    0.16,
    0.42
  ),

  // Borealis-9 Polar Twilight Fjord — calm glassy polar fjord chop riding below thin-ice freeboard
  // (maxAmplitude ≈ 0.119m so floating Voronoi thin-ice floes at meanWaterY + 0.14m stay proud of crests
  // across both CPU sampleWaterSurface and GPU environmentBuilders Gerstner shader)
  aurora_fjord: makeProfile(
    'aurora_fjord',
    'Polar Katabatic Chop',
    [
      makeComponent(-0.84, 0.54, 62.0, 0.0055, 1.12, 0.8, 0.32),
      makeComponent(0.58, 0.81, 26.0, 0.0085, 1.28, 2.2, 0.72),
      makeComponent(-0.92, 0.39, 14.0, 0.009, 1.38, 3.9, 0.92),
      makeComponent(-0.44, 0.9, 7.8, 0.008, 1.52, 5.4, 1.0),
    ],
    -0.85,
    0.53,
    15.8,
    9.8,
    4.2,
    0.82,
    1.28
  ),

  // Orion-79 Sapphire Glacial Crater Tarn — poised tidal-influenced swells & crisp slate-basin ripples
  orion_ridge: makeProfile(
    'orion_ridge',
    'Sapphire Crater Swell',
    [
      makeComponent(-0.68, 0.73, 56.0, 0.068, 1.02, 1.1, 0.14),
      makeComponent(0.79, 0.61, 32.0, 0.062, 1.10, 2.6, 0.30),
      makeComponent(-0.34, -0.94, 17.5, 0.056, 1.20, 4.1, 0.56),
      makeComponent(0.92, -0.39, 9.8, 0.044, 1.30, 5.5, 0.82),
    ],
    -0.66,
    0.75,
    10.2,
    6.4,
    2.6,
    0.34,
    0.76
  ),
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampRange(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smooth01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Wrap angle into [0, 2*pi) to preserve trig precision at huge coordinates or simTime. */
function wrapPhase(theta: number): number {
  const m = theta % TWO_PI;
  return m < 0 ? m + TWO_PI : m;
}

/** Zero-GC out-param factory for water surface sampling. */
export function createEmptyWaterSample(): WaterSurfaceSample {
  return {
    waterY: 0,
    normal: { x: 0, y: 1, z: 0 },
    orbitalVel: { x: 0, y: 0, z: 0 },
    waveSlope: 0,
    crestFactor: 0,
    windVec: { x: 8, y: 0, z: 4 },
    sprayIntensity: 0,
    chopFactor: 0,
  };
}

/** Return the immutable Gerstner wave & sailing-wind profile for a planetary biome. */
export function getWaterWaveProfile(biome: TerrainBiomeId): Readonly<WaterWaveProfile> {
  if (Object.prototype.hasOwnProperty.call(WATER_WAVE_PROFILES, biome)) {
    return WATER_WAVE_PROFILES[biome];
  }
  return WATER_WAVE_PROFILES.aurelia_mesa;
}

const presetTerrainCache = new Map<TerrainBiomeId, TerrainField>();

function getPresetTerrain(biome: TerrainBiomeId): TerrainField {
  let field = presetTerrainCache.get(biome);
  if (!field) {
    field = new TerrainField(getTerrainPreset(biome));
    presetTerrainCache.set(biome, field);
  }
  return field;
}

function evalWaveDepthAtten(
  terrain: TerrainField,
  safeBaseY: number,
  x0: number,
  z0: number
): number {
  const presetWaterY = terrain.config.waterLevel;
  if (
    presetWaterY === undefined ||
    presetWaterY <= -900 ||
    Math.abs(safeBaseY - presetWaterY) > 0.05
  ) {
    return 1.0;
  }
  return smooth01(0.0, WATER_WAVE_DEPTH_ATTEN_M, safeBaseY - terrain.heightAt(x0, z0));
}

/**
 * Sample the physical 3D Gerstner/swell water surface and wind-over-water field at (x, z, simTime).
 * Uses a damped horizontal pullback contraction matching the rendered vertex shader's exact
 * biome wave components and shoreline depth attenuation, with zero heap allocations when `out`
 * is provided. Pass `terrain` to evaluate shoreline attenuation against an encounter-specific
 * {@link TerrainField} instead of the biome preset.
 */
export function sampleWaterSurface(
  biome: TerrainBiomeId,
  baseWaterY: number,
  x: number,
  z: number,
  simTime: number,
  baseWind?: Vec3,
  out?: WaterSurfaceSample,
  terrain?: TerrainField
): WaterSurfaceSample {
  const res = out ?? createEmptyWaterSample();
  const profile = getWaterWaveProfile(biome);
  const comps = profile.components;
  const n = comps.length;

  const safeBaseY = Number.isFinite(baseWaterY) ? baseWaterY : 0;
  const wx = Number.isFinite(x) ? x : 0;
  const wz = Number.isFinite(z) ? z : 0;
  const t = Number.isFinite(simTime) ? simTime : 0;
  const activeTerrain = terrain ?? getPresetTerrain(profile.biome);

  let dispY = 0;
  let nx = 0;
  let ny = 1;
  let nz = 0;
  let orbX = 0;
  let orbY = 0;
  let orbZ = 0;
  let chopAccum = 0;
  let chopWeightSum = 0;
  let compression = 0;

  if (
    terrain !== undefined &&
    terrain.config.maxRelief > 0.001 &&
    (biome === 'saturnia_spires' || biome === 'orrery_lab') &&
    safeBaseY > -900
  ) {
    const sea = surfaceAt(terrain, wx, wz, t);
    const terrainWaterY = terrain.waterHeightAt(wx, wz);
    const rawDispY = sea.height - terrainWaterY;
    dispY = Number.isFinite(rawDispY) ? rawDispY : 0;

    const snx = sea.normal.x;
    const sny = sea.normal.y;
    const snz = sea.normal.z;
    const snLen = Math.hypot(snx, sny, snz);
    if (snLen > 1e-9 && Number.isFinite(snLen)) {
      nx = snx / snLen;
      ny = sny / snLen;
      nz = snz / snLen;
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }

    orbX = Number.isFinite(sea.velocity.x) ? sea.velocity.x : 0;
    orbY = Number.isFinite(sea.velocity.y) ? sea.velocity.y : 0;
    orbZ = Number.isFinite(sea.velocity.z) ? sea.velocity.z : 0;

    const oceanSlope = Math.hypot(nx, nz) / Math.max(0.25, ny);
    compression = clampRange(dispY / Math.max(0.5, profile.referenceHeight), -0.5, 1.5) * 0.45;
    chopAccum = oceanSlope * 1.4;
    chopWeightSum = 1;
  } else {
    // 1. Horizontal pullback inversion: find Lagrangian (x0, z0) such that X(x0, z0) = wx, Z(x0, z0) = wz.
    //    Damping late iterations keeps convergence tight even beside steep sea-cliffs where depthAtten ramps fast.
    let x0 = wx;
    let z0 = wz;
    let depthAtten = evalWaveDepthAtten(activeTerrain, safeBaseY, x0, z0);
    for (let iter = 0; iter < 5; iter++) {
      let dx = 0;
      let dz = 0;
      if (depthAtten > 0) {
        for (let i = 0; i < n; i++) {
          const c = comps[i];
          const f = wrapPhase(c.k * (c.dirX * x0 + c.dirZ * z0) - c.omega * t + c.phaseOffset);
          const dispH = c.amp * depthAtten * Math.cos(f);
          dx += c.dirX * dispH;
          dz += c.dirZ * dispH;
        }
      }
      const relax = iter < 2 ? 1.0 : 0.6;
      x0 += (wx - dx - x0) * relax;
      z0 += (wz - dz - z0) * relax;
      depthAtten = evalWaveDepthAtten(activeTerrain, safeBaseY, x0, z0);
    }

    // 2. Final exact summation of elevation, tangent, binormal, orbital velocity, and chop energy.
    let tanX = 1;
    let tanY = 0;
    let tanZ = 0;
    let binX = 0;
    let binY = 0;
    let binZ = 1;

    if (depthAtten > 0) {
      for (let i = 0; i < n; i++) {
        const c = comps[i];
        const f = wrapPhase(c.k * (c.dirX * x0 + c.dirZ * z0) - c.omega * t + c.phaseOffset);
        const cosF = Math.cos(f);
        const sinF = Math.sin(f);

        const a = c.amp * depthAtten;
        const wa = c.wa * depthAtten;
        const dx = c.dirX;
        const dz = c.dirZ;

        dispY += a * sinF;

        const waSin = wa * sinF;
        const waCos = wa * cosF;
        tanX -= dx * dx * waSin;
        tanY += dx * waCos;
        tanZ -= dx * dz * waSin;

        binX -= dx * dz * waSin;
        binY += dz * waCos;
        binZ -= dz * dz * waSin;

        // Exact Lagrangian orbital velocity: d/dt of (x0 + d*a*cos(f), a*sin(f)) with df/dt = -omega
        const aOmega = a * c.omega;
        orbX += dx * aOmega * sinF;
        orbY -= aOmega * cosF;
        orbZ += dz * aOmega * sinF;

        // Horizontal convergence (positive near sharp crests) and high-frequency chop signal
        compression += waSin;
        const localSlope = Math.abs(waCos);
        const crestLift = sinF > 0 ? sinF : 0;
        chopAccum += c.chopWeight * (localSlope * 2.2 + crestLift * 0.45);
        chopWeightSum += c.chopWeight;
      }
    }

    // 3. Analytical upward normal: normalize(cross(binormal, tangent))
    const rawNx = binY * tanZ - binZ * tanY;
    const rawNy = binZ * tanX - binX * tanZ;
    const rawNz = binX * tanY - binY * tanX;
    const nLen = Math.hypot(rawNx, rawNy, rawNz);
    if (nLen > 1e-9 && Number.isFinite(nLen)) {
      nx = rawNx / nLen;
      ny = rawNy / nLen;
      nz = rawNz / nLen;
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
    }
  }

  const waveSlope = Math.hypot(nx, nz) / Math.max(0.25, ny);

  // 4. Coherent wind-over-water field with gusts & non-zero sailing guarantee
  const gustPhaseA = wrapPhase(wx * 0.0042 + wz * 0.0029 - t * 0.34);
  const gustPhaseB = wrapPhase(-wx * 0.0071 + wz * 0.0053 - t * 0.52 + 1.4);
  const gustNorm = 0.62 * Math.sin(gustPhaseA) + 0.38 * Math.sin(gustPhaseB);
  const shiftAngle = 0.12 * Math.sin(wrapPhase(wx * 0.0023 - wz * 0.0031 + t * 0.17));
  const cosS = Math.cos(shiftAngle);
  const sinS = Math.sin(shiftAngle);
  const gDirX = profile.windDirX * cosS - profile.windDirZ * sinS;
  const gDirZ = profile.windDirX * sinS + profile.windDirZ * cosS;

  const biomeSpeed = Math.max(profile.minWindSpeed, profile.baseWindSpeed + gustNorm * profile.gustAmp);
  const localWindX = gDirX * biomeSpeed;
  const localWindZ = gDirZ * biomeSpeed;

  let windX = localWindX;
  let windY = 0;
  let windZ = localWindZ;

  if (baseWind !== undefined) {
    const bwx = Number.isFinite(baseWind.x) ? baseWind.x : 0;
    const bwy = Number.isFinite(baseWind.y) ? baseWind.y : 0;
    const bwz = Number.isFinite(baseWind.z) ? baseWind.z : 0;
    const baseHoriz = Math.hypot(bwx, bwz);
    if (baseHoriz > 0.5) {
      // Preserve supplied global wind direction/strength while layering local water gusts.
      const gustScale = 0.28;
      windX = bwx * (1 - gustScale) + localWindX * gustScale;
      windZ = bwz * (1 - gustScale) + localWindZ * gustScale;
      const mergedHoriz = Math.hypot(windX, windZ);
      if (mergedHoriz < profile.minWindSpeed) {
        const inv = mergedHoriz > 1e-4 ? profile.minWindSpeed / mergedHoriz : 0;
        if (inv > 0) {
          windX *= inv;
          windZ *= inv;
        } else {
          windX = gDirX * profile.minWindSpeed;
          windZ = gDirZ * profile.minWindSpeed;
        }
      }
      windY = clampRange(bwy * 0.5 + waveSlope * 0.22 * gustNorm, -2.5, 2.5);
    } else {
      windY = clampRange(bwy * 0.25 + waveSlope * 0.22 * gustNorm, -2.0, 2.0);
    }
  } else {
    windY = clampRange(waveSlope * 0.22 * gustNorm, -1.5, 1.5);
  }

  const windSpeed = Math.hypot(windX, windZ);

  // 5. Crest, chop, and whitecap spray intensity
  const elevNorm = clamp01((dispY / profile.referenceHeight + 0.35) / 1.15);
  const steepNorm = clamp01(waveSlope * 2.15 + Math.max(0, compression) * 0.72);
  const crestFactor = clamp01(elevNorm * 0.58 + steepNorm * 0.42);

  const localChop = chopWeightSum > 1e-5 ? chopAccum / chopWeightSum : 0;
  const windChopBoost = clamp01((windSpeed - 5.0) / 14.0) * 0.16;
  const chopFactor = clamp01(profile.baseChop * 0.72 + localChop * 0.32 + windChopBoost);

  const crestBreak = smooth01(0.46, 0.92, crestFactor);
  const windSprayBoost = 0.65 + clamp01(windSpeed / 16.0) * 0.55;
  const sprayIntensity = clamp01(
    crestBreak * (0.45 + 0.55 * chopFactor) * windSprayBoost * profile.sprayGain
  );

  res.waterY = Number.isFinite(safeBaseY + dispY) ? safeBaseY + dispY : safeBaseY;
  res.normal.x = nx;
  res.normal.y = ny;
  res.normal.z = nz;
  res.orbitalVel.x = Number.isFinite(orbX) ? orbX : 0;
  res.orbitalVel.y = Number.isFinite(orbY) ? orbY : 0;
  res.orbitalVel.z = Number.isFinite(orbZ) ? orbZ : 0;
  res.waveSlope = Number.isFinite(waveSlope) ? waveSlope : 0;
  res.crestFactor = Number.isFinite(crestFactor) ? crestFactor : 0;
  res.windVec.x = Number.isFinite(windX) ? windX : gDirX * profile.minWindSpeed;
  res.windVec.y = Number.isFinite(windY) ? windY : 0;
  res.windVec.z = Number.isFinite(windZ) ? windZ : gDirZ * profile.minWindSpeed;
  res.sprayIntensity = Number.isFinite(sprayIntensity) ? sprayIntensity : 0;
  res.chopFactor = Number.isFinite(chopFactor) ? chopFactor : profile.baseChop;
  return res;
}
