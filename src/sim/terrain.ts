import { assertNever } from './craftSpecs';
import { coastalSurface } from './swell';
import { clamp, lerp, smoothstep, vNorm, vec3, type Vec3 } from './math';
import type { WaterfallDef, WorldClimateId } from './climate';

// The CRT needs the full return. When an intentional low pass over a deep
// channel is safe, the pilot still needs a warning for any solid obstacle.
// Preserve which near returns cross the warning line due solely to swell.
const wavePeaks = new WeakMap<readonly number[], number>();

export function wavePeak(profile: readonly number[], index: number) {
  return !!((wavePeaks.get(profile) ?? 0) & (1 << index));
}

export type TerrainBiomeId =
  | 'aurelia_mesa'
  | 'calypso_canyon'
  | 'saturnia_spires'
  | 'hyperion_trench'
  | 'orrery_lab'
  | 'obsidian_caldera'
  | 'aurora_fjord'
  | 'orion_ridge';

export interface BiomeWeights {
  alpine: number;
  jungle: number;
  desert: number;
  ocean: number;
}

export interface TerrainConfig {
  biome: TerrainBiomeId;
  seed: number;
  baseAltitude: number; // Valley floor baseline (m), e.g. 0..18
  maxRelief: number; // Peak height above base (m), e.g. 90..290 (0 = flat floor)
  canyonDepth: number; // 0..1 depth of winding canyon gorge carving
  ridgeSharpness: number; // 1..3 sharpness of ridges/peaks
  safeCorridorWidth: number; // Width (m) of smooth low valley channel along spawn corridor
  safeCorridorCenterX: number; // World X center of the safe spawn corridor (m)
  plateauTerracing: number; // 0..1 quantized strata / basalt terrace strength
  waterLevel?: number; // Meters Y — river, oasis, or ocean surface elevation (-999 if dry)
  climateId?: WorldClimateId; // Canonical living-world climate preset paired with this terrain
}

export type ScenicLandmarkKind =
  | 'ice_arch'
  | 'karst_bridge'
  | 'sea_arch'
  | 'desert_arch'
  | 'observatory_dome'
  | 'ocean_rig'
  | 'solar_array'
  | 'volcano_vent';

export interface ScenicLandmarkDef {
  id: string;
  kind: ScenicLandmarkKind;
  pos: Vec3; // ground/water anchor point
  yaw: number; // orientation radians
  span: number; // arch span or structure footprint radius (m)
  height: number; // arch clearance or tower height (m)
  name?: string; // evocative world-lore navigable POI name
  poiTag?: string; // concise tactical CRT/nav tag ('ARCH', 'VENT', 'OBS', 'RIG', 'SOLAR', 'BRIDGE')
}

export interface TerrainSample {
  height: number; // Ground elevation at (pos.x, pos.z) in meters Y
  normal: Vec3; // Unit upward surface normal
  slopeGradX: number; // dh/dx
  slopeGradZ: number; // dh/dz
  agl: number; // Altitude above ground level: pos.y - height (m)
  venturiFactor: number; // 0..1 canyon constriction factor when flanked by taller walls
  groundEffectFactor: number; // 0..1 Wieselsberger ground-effect proximity metric
  ridgeIntensity: number; // 0..1 technical elevated ridge crest prominence
  waterDepth: number; // Depth of water column above ground (m): max(0, waterHeight - height)
  overWater: boolean; // True when water surface sits above terrain elevation at (x, z)
  riverFactor: number; // 0..1 (1 in river/tarn/oasis/delta water center, 0 outside)
  saltPlayaFactor?: number; // 0..1 mirror-flat sun-bleached salt playa mask
  biomeMix?: BiomeWeights; // Smooth regional biome weights (sum = 1.0)
}

export interface WaterfallClearProfileSample {
  v: number; // 0 (cliff lip) .. 1 (plunge pool)
  curtainPos: Vec3; // World point along parabolic waterfall curtain
  terrainY: number; // Ground elevation directly beneath curtainPos
  clearanceY: number; // curtainPos.y - terrainY (> 0 means cleanly in front of / above rock)
}

interface HeroWaterfallAlcove {
  id: string;
  lipX: number;
  lipZ: number;
  lipY: number; // Target rock elevation right at lip (= waterY + dropHeight + 1.2)
  waterY: number;
  fx: number; // Unit facing X (points from cliff lip toward river/ocean)
  fz: number; // Unit facing Z
  width: number;
  dropHeight: number;
}

export function getClimateIdForBiome(biome: TerrainBiomeId): WorldClimateId {
  switch (biome) {
    case 'aurelia_mesa':
      return 'alpine_mountains';
    case 'calypso_canyon':
      return 'tropical_jungle';
    case 'saturnia_spires':
      return 'open_ocean';
    case 'hyperion_trench':
      return 'arid_desert';
    case 'orrery_lab':
      return 'grand_traverse';
    case 'obsidian_caldera':
      return 'volcanic_caldera';
    case 'aurora_fjord':
      return 'polar_aurora';
    case 'orion_ridge':
      return 'twilight_ridge';
    default:
      assertNever(biome, 'TerrainBiomeId');
  }
}

/**
 * Clean flat-safe floor default (maxRelief = 0) so legacy tests & flat scenes
 * behave identically unless a planetary biome terrain is explicitly configured.
 */
export const DEFAULT_TERRAIN_CONFIG: TerrainConfig = {
  biome: 'aurelia_mesa',
  seed: 1979,
  baseAltitude: 0,
  maxRelief: 0,
  canyonDepth: 0,
  ridgeSharpness: 1.5,
  safeCorridorWidth: 240,
  safeCorridorCenterX: 0,
  plateauTerracing: 0,
  waterLevel: -999,
  climateId: 'alpine_mountains',
};

const BIOME_PRESETS: Record<TerrainBiomeId, TerrainConfig> = {
  // Aurelia-79 Sweeping Glacial Cirque Amphitheater, Wide Alpine Tarn Lake & Jagged Matterhorn Peaks (alpine tarn y=18m)
  aurelia_mesa: {
    biome: 'aurelia_mesa',
    seed: 1979,
    baseAltitude: 8,
    maxRelief: 306,
    canyonDepth: 0.38,
    ridgeSharpness: 2.35,
    safeCorridorWidth: 440,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.0,
    waterLevel: 18,
    climateId: 'alpine_mountains',
  },
  // Calypso-4 Flooded Rainforest Delta, Roraima Tepui Mesas & Zhangjiajie Karst Monoliths (delta water y=24m)
  calypso_canyon: {
    biome: 'calypso_canyon',
    seed: 2054,
    baseAltitude: 8,
    maxRelief: 238,
    canyonDepth: 0.85,
    ridgeSharpness: 2.05,
    safeCorridorWidth: 165,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.56,
    waterLevel: 24,
    climateId: 'tropical_jungle',
  },
  // Pelagia-54 Endless Open Ocean, Crescent Bora-Bora Coral Atoll & Steaming Volcanic Caldera (ocean y=42m)
  saturnia_spires: {
    biome: 'saturnia_spires',
    seed: 3177,
    baseAltitude: 8,
    maxRelief: 232,
    canyonDepth: 0.0,
    ridgeSharpness: 2.35,
    safeCorridorWidth: 240,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.22,
    waterLevel: 42,
    climateId: 'open_ocean',
  },
  // Sahara-Prime Boundless Erg Sand Sea, Monument Valley Buttes, Mirror Salt Playa & Circular Oasis Caldera (oasis y=14m)
  hyperion_trench: {
    biome: 'hyperion_trench',
    seed: 4079,
    baseAltitude: 4,
    maxRelief: 248,
    canyonDepth: 0.25,
    ridgeSharpness: 2.1,
    safeCorridorWidth: 220,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.86,
    waterLevel: 14,
    climateId: 'arid_desert',
  },
  // Gaia-79 Grand Planetary Traverse — Alpine Cirque (N), Tepui Karst Delta (W), Erg & Salt Playa (E), Coral Atoll (S)
  orrery_lab: {
    biome: 'orrery_lab',
    seed: 7900,
    baseAltitude: 6,
    maxRelief: 274,
    canyonDepth: 0.34,
    ridgeSharpness: 2.05,
    safeCorridorWidth: 200,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.36,
    waterLevel: 26,
    climateId: 'grand_traverse',
  },
  // Vulcan-79 Obsidian Caldera, Crater Lake Moat, Raised Central Vent Cone & Columnar Basalt Crags (crater lake y=16m)
  obsidian_caldera: {
    biome: 'obsidian_caldera',
    seed: 5179,
    baseAltitude: 6,
    maxRelief: 292,
    canyonDepth: 0.42,
    ridgeSharpness: 2.45,
    safeCorridorWidth: 260,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.32,
    waterLevel: 16,
    climateId: 'volcanic_caldera',
  },
  // Borealis-9 Polar Twilight Glacial Fjord, Tabular Icebergs & Snow-Capped Coastal Cliffs (fjord sea y=20m)
  aurora_fjord: {
    biome: 'aurora_fjord',
    seed: 6279,
    baseAltitude: 4,
    maxRelief: 268,
    canyonDepth: 0.72,
    ridgeSharpness: 2.25,
    safeCorridorWidth: 240,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.42,
    waterLevel: 20,
    climateId: 'polar_aurora',
  },
  // Orion-79 Twilight Fractured Slate/Quartz Amphitheater, Twin Gravity-Shear Spires & Sapphire Glacial Crater Tarn (tarn y=24m)
  orion_ridge: {
    biome: 'orion_ridge',
    seed: 5479,
    baseAltitude: 10,
    maxRelief: 320,
    canyonDepth: 0.46,
    ridgeSharpness: 2.65,
    safeCorridorWidth: 460,
    safeCorridorCenterX: 0,
    plateauTerracing: 0.14,
    waterLevel: 24,
    climateId: 'twilight_ridge',
  },
};

/**
 * Return a fresh copy of the canonical terrain preset for a given planetary biome.
 */
export function getTerrainPreset(biome: TerrainBiomeId): TerrainConfig {
  return { ...BIOME_PRESETS[biome] };
}

/**
 * Wieselsberger / McCormick ground-effect induced drag multiplier:
 *   phi(h/b) = (16 * h / b)^2 / (1 + (16 * h / b)^2)
 * Clamped safely for h >= 0.05 * b, returning a multiplier in [0.45, 1.0].
 * Lower values mean stronger ground-effect reduction in induced drag.
 */
export function computeWieselsbergerFactor(agl: number, wingspan: number): number {
  const b = Math.max(0.5, Number.isFinite(wingspan) ? wingspan : 12);
  const safeAgl = Number.isFinite(agl) ? agl : 1000;
  const h = Math.max(safeAgl, 0.05 * b);
  const ratio = (16 * h) / b;
  const r2 = ratio * ratio;
  const phi = r2 / (1 + r2);
  return clamp(phi, 0.45, 1.0);
}

export function groundProximity(agl: number, wingspan: number) {
  const phi = computeWieselsbergerFactor(agl, wingspan);
  const b = Math.max(0.5, Number.isFinite(wingspan) ? wingspan : 12);
  const hOverB = Math.max(0, agl) / b;
  return clamp(
    Math.sqrt(clamp((1 - phi) / 0.55, 0, 1)) * (1 - smoothstep(1.2, 2.5, hOverB)),
    0,
    1
  );
}

// 16 unit-length 2D gradient directions (flat table for zero-allocation noise)
const GRAD_X = new Float64Array([
  1, -1, 1, -1, 1, -1, 0, 0,
  0.9238795, -0.9238795, 0.3826834, -0.3826834,
  0.9238795, -0.9238795, 0.3826834, -0.3826834,
]);
const GRAD_Z = new Float64Array([
  0, 0, 1, 1, -1, -1, 1, -1,
  0.3826834, 0.3826834, 0.9238795, 0.9238795,
  -0.3826834, -0.3826834, -0.9238795, -0.9238795,
]);

function hashGradIdx(ix: number, iz: number, seed: number): number {
  let h =
    Math.imul(ix | 0, 374761393) +
    Math.imul(iz | 0, 668265263) +
    Math.imul(seed | 0, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = h ^ (h >>> 16);
  return h & 15;
}

/**
 * Fast, deterministic, C2-smooth 2D gradient noise in approximately [-1, 1].
 */
function gradNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  // Quintic Hermite fade: 6t^5 - 15t^4 + 10t^3
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

  const g00 = hashGradIdx(ix, iz, seed);
  const g10 = hashGradIdx(ix + 1, iz, seed);
  const g01 = hashGradIdx(ix, iz + 1, seed);
  const g11 = hashGradIdx(ix + 1, iz + 1, seed);

  const d00 = GRAD_X[g00] * fx + GRAD_Z[g00] * fz;
  const d10 = GRAD_X[g10] * (fx - 1) + GRAD_Z[g10] * fz;
  const d01 = GRAD_X[g01] * fx + GRAD_Z[g01] * (fz - 1);
  const d11 = GRAD_X[g11] * (fx - 1) + GRAD_Z[g11] * (fz - 1);

  const nx0 = d00 + (d10 - d00) * ux;
  const nx1 = d01 + (d11 - d01) * ux;
  return clamp((nx0 + (nx1 - nx0) * uz) * 1.15, -1, 1);
}

/**
 * Multi-octave deterministic ridged multifractal noise in [0, 1].
 * Uses octave rotation to avoid grid-axis alignment artifacts.
 */
function ridgedFbm2D(
  x: number,
  z: number,
  seed: number,
  baseFreq: number,
  sharpness: number,
  octaves: number
): number {
  let sum = 0;
  let amp = 0.54;
  let norm = 0;
  let weight = 1.0;
  let px = x * baseFreq;
  let pz = z * baseFreq;
  const sharp = clamp(sharpness, 1, 3);

  for (let i = 0; i < octaves; i++) {
    const n = gradNoise2D(px, pz, seed + i * 1013);
    const rawRidge = 1.0 - Math.abs(n);
    const shaped = Math.pow(clamp(rawRidge, 0, 1), sharp);
    const contrib = shaped * weight;
    sum += contrib * amp;
    norm += amp;
    // Higher octaves sharpen upper ridges while leaving valley floors clean
    weight = clamp(0.38 + shaped * 0.92, 0.25, 1.0);
    amp *= 0.48;
    // Rotate & scale domain (lacunarity ~2.05)
    const rx = px * 1.64 - pz * 1.23 + 17.3;
    const rz = px * 1.23 + pz * 1.64 - 11.7;
    px = rx;
    pz = rz;
  }

  return norm > 0 ? clamp(sum / norm, 0, 1) : 0;
}

/**
 * Smooth 3-octave fBM in [0, 1] for broad mesa / basin / archipelago modulation.
 */
function fbm2D(x: number, z: number, seed: number, baseFreq: number): number {
  let sum = 0;
  let amp = 0.56;
  let norm = 0;
  let px = x * baseFreq;
  let pz = z * baseFreq;

  for (let i = 0; i < 3; i++) {
    const n = 0.5 * (gradNoise2D(px, pz, seed + 503 + i * 733) + 1);
    sum += n * amp;
    norm += amp;
    amp *= 0.5;
    const rx = px * 1.6 - pz * 1.2 + 9.1;
    const rz = px * 1.2 + pz * 1.6 + 5.7;
    px = rx;
    pz = rz;
  }

  return norm > 0 ? clamp(sum / norm, 0, 1) : 0.5;
}

/**
 * C1-smooth quantized geological strata / basalt plateau terracing in [0, 1].
 */
function smoothTerrace(hNorm: number, steps: number, strength: number, riserStart = 0.6): number {
  const s = clamp(strength, 0, 1);
  if (s <= 0.001) return hNorm;
  const clamped = clamp(hNorm, 0, 1);
  const scaled = clamped * steps;
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const riser = smoothstep(riserStart, 0.96, frac);
  const terraced = clamp((idx + riser) / steps, 0, 1);
  return lerp(clamped, terraced, s);
}

/**
 * Sharp asymmetrical wind-sculpted barchan & star sand dune field in [0, 1].
 * Uses domain-warped non-repeating ridged creases (`1.0 - abs(skewedNoise)`) for crisp
 * knife-edge dune crests with gentle windward backs and steep shadowed leeward slip-faces.
 */
function desertDuneField(x: number, z: number, seed: number): number {
  const wx = gradNoise2D(x * 0.00145, z * 0.00145, seed + 19) * 145;
  const wz = gradNoise2D(x * 0.00145 + 7.3, z * 0.00145 - 4.1, seed + 53) * 145;

  // Primary wind-sculpted barchan ridge chain (prevailing WSW -> ENE wind)
  const ux = (x + wx) * 0.0044 + (z + wz) * 0.0017;
  const uz = -(x + wx) * 0.0011 + (z + wz) * 0.0021;
  const n1 = gradNoise2D(ux, uz, seed + 101);
  // Skew gradient asymmetrically so windward back is broad and leeward slip-face drops sharply
  const skew1 = clamp(n1 + 0.34 * (n1 * n1 - 0.36), -1, 1);
  const barchanCrest = Math.pow(clamp(1.0 - Math.abs(skew1), 0, 1), 2.15);

  // Secondary intersecting star-dune ridge arms
  const vx = -(x - wx * 0.65) * 0.0021 + (z + wz * 0.78) * 0.0043;
  const vz = (x - wx * 0.65) * 0.0025 + (z + wz * 0.78) * 0.0014;
  const n2 = gradNoise2D(vx, vz, seed + 223);
  const skew2 = clamp(n2 + 0.26 * (n2 * n2 - 0.32), -1, 1);
  const starCrest = Math.pow(clamp(1.0 - Math.abs(skew2), 0, 1), 2.3);

  // Fine wind-carved sand-ripple knife creases along dune flanks
  const n3 = gradNoise2D((x + wx * 0.3) * 0.0096, (z + wz * 0.3) * 0.0068, seed + 337);
  const microCrease = Math.pow(clamp(1.0 - Math.abs(n3), 0, 1), 1.9);

  // Sharp ridge union preserves crisp sunlit/shadowed crest intersections
  const mainDune = Math.max(barchanCrest, starCrest * 0.86);
  return clamp(0.84 * mainDune + 0.16 * microCrease, 0, 1);
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Flat-topped isolated Monument Valley sandstone butte contribution in [0, 1] with steep talus skirt.
 */
function monumentButteMask(
  x: number,
  z: number,
  cx: number,
  cz: number,
  rx: number,
  rz: number,
  seed: number
): number {
  const dx = x - cx;
  const dz = z - cz;
  if (Math.abs(dx) > rx * 2.2 || Math.abs(dz) > rz * 2.2) return 0;
  const warp = gradNoise2D(x * 0.0085, z * 0.0085, seed) * 0.22;
  const r = Math.hypot(dx / rx, dz / rz) + warp;
  // Crisp steep cliff wall from r=1.08 down to flat-topped caprock at r<=0.68
  return 1 - smoothstep(0.68, 1.18, r);
}

/**
 * Craggy, faceted pyramidal alpine granite mountain ridge spur supporting cliffside observatories.
 * Tightly matches the observatory's octagonal dark granite plinth crown (padR = 18..19m, zero exposed
 * horizontal tabletop rim!) while sculpting steep, ribbed Dolomite granite buttresses that merge
 * seamlessly back into the Matterhorn massif and descend continuously to the alpine tarn shoreline.
 */
function alpineGraniteSpur(
  x: number,
  z: number,
  cx: number,
  cz: number,
  outwardSignX: -1 | 1,
  summitY: number,
  waterY: number,
  shoulderR: number,
  padR: number,
  seed: number
): { height: number; footMask: number; crownLock: number } {
  const dx = x - cx;
  const dz = z - cz;
  if (Math.abs(dx) > shoulderR * 1.95 || Math.abs(dz) > shoulderR * 1.7) {
    return { height: waterY - 8, footMask: 0, crownLock: 0 };
  }

  // Tie rear granite arête spine broadly back into the Matterhorn cirque massif while
  // sculpting the lakeside face into a steep, faceted pyramidal granite spur descending to water's edge
  const isBackSide = dx * outwardSignX > 0;
  const rx = isBackSide ? shoulderR * 1.38 : shoulderR * 0.86;
  const rz = shoulderR * 0.96;
  const rRaw = Math.hypot(dx, dz);

  // Ramp pyramidal ridge facets & organic warp cleanly outside the tight foundation crown
  const flankGrow = smoothstep(padR * 0.85, padR * 2.1, rRaw);
  const ang = Math.atan2(dz, dx * outwardSignX);
  const rearSpineStretch = isBackSide
    ? 0.22 * Math.exp(-Math.pow(dz / (shoulderR * 0.42), 2)) * flankGrow
    : 0;
  // Triangular V-creased radial granite buttresses (Matterhorn pyramidal facets)
  const facetRib = (1 - Math.abs(Math.sin(ang * 2.5 + 0.45))) * 0.14 * flankGrow;
  const ribWarp = gradNoise2D(x * 0.0095, z * 0.0095, seed + 17) * 0.12 * flankGrow;
  const rNorm = Math.max(0, Math.hypot(dx / rx, dz / rz) - rearSpineStretch - facetRib + ribWarp);

  const padFrac = padR / shoulderR;
  const slopeT = clamp((rNorm - padFrac) / Math.max(0.24, 1.02 - padFrac), 0, 1);
  // Crisp pyramidal alpine ridge crest: tight bevel past padR -> steep faceted granite slope down to tarn toe
  const pyramidT = slopeT * (0.78 + 0.22 * smoothstep(0.0, 0.22, slopeT));
  const shoulderProfile = Math.pow(clamp(1 - pyramidT, 0, 1), 1.26);

  // Craggy multi-scale pyramidal granite buttress ribs & vertical couloir gullies on the descending flanks
  const flankBand =
    smoothstep(padR * 1.04, padR * 1.95, rRaw) *
    (1 - smoothstep(shoulderR * 0.78, shoulderR * 1.15, rRaw));
  const ridgeCrag = ridgedFbm2D(x, z, seed + 53, 0.0135, 2.25, 3);
  const fineCrag = ridgedFbm2D(
    x * 0.72 - z * 0.69,
    x * 0.69 + z * 0.72,
    seed + 107,
    0.020,
    2.1,
    2
  );
  const rockRibs = ((ridgeCrag - 0.42) * 26 + (fineCrag - 0.48) * 10) * flankBand;

  // Elevated granite arête saddle tying the rear shoulder seamlessly into the Matterhorn mountain wall
  const rearBridge = isBackSide
    ? 16 * Math.exp(-Math.pow(dz / (shoulderR * 0.36), 2)) * flankBand
    : 0;

  const baseToeY = waterY - 4.5;
  const spurH = baseToeY + (summitY - baseToeY) * shoulderProfile + rockRibs + rearBridge;

  // Tight granite bedrock crown lock matching only the observatory's dark octagonal plinth interior (r <= 1.24 * padR)
  const crownLock = 1 - smoothstep(padR * 0.88, padR * 1.24, rRaw);
  const finalH = lerp(spurH, summitY, crownLock);

  // Smooth shoreline protection so tarn water laps naturally around the granite spur toe
  const footMask = 1 - smoothstep(0.56, 1.05, rNorm);

  return { height: finalH, footMask, crownLock };
}

/**
 * Smooth radial flat plateau pad blending terrain cleanly onto a target elevation
 * across `[0, padR]` with a C1-smooth transition skirt out to `skirtR`.
 */
export function applyFlatCrownPad(
  h: number,
  x: number,
  z: number,
  cx: number,
  cz: number,
  targetY: number,
  padR: number,
  skirtR: number
): number {
  const dx = x - cx;
  const dz = z - cz;
  if (Math.abs(dx) > skirtR || Math.abs(dz) > skirtR) return h;
  const r = Math.hypot(dx, dz);
  if (r >= skirtR) return h;
  const mask = 1 - smoothstep(padR, skirtR, r);
  return lerp(h, targetY, mask);
}

interface PoiCrownPadDef {
  readonly cx: number;
  readonly cz: number;
  readonly targetY: number;
  readonly padR: number;
  readonly skirtR: number;
  /** When true, pad matches RegionTerrain's extended outer shelf and only applies when extended=true. */
  readonly outerOnly: boolean;
}

const POI_CROWN_PADS: Readonly<Record<TerrainBiomeId, readonly PoiCrownPadDef[]>> = {
  aurelia_mesa: [
    // aurelia_observatory_1 (46m clear of alpine_wf_2 lip)
    { cx: 373, cz: -385, targetY: 194, padR: 34, skirtR: 95, outerOnly: false },
    // aurelia_observatory_2
    { cx: -171, cz: -680, targetY: 188, padR: 34, skirtR: 105, outerOnly: false },
    // aurelia_solar_outer_w (wide crown covering r=70m heliostat ring across inner/outer shelf seam)
    { cx: -1420, cz: -680, targetY: 189, padR: 76, skirtR: 155, outerOnly: false },
    // aurelia_glacier_chime & secret parkour approach corridor (x=-740..-713.5, z=-1020)
    { cx: -726, cz: -1020, targetY: 140.2, padR: 40, skirtR: 84, outerOnly: false },
    // aurelia_east_ridge_beacon / windsock / ice_core cluster (mesh parity <= 0.35m)
    { cx: 400, cz: -220, targetY: 117.85, padR: 12, skirtR: 28, outerOnly: false },
  ],
  calypso_canyon: [],
  saturnia_spires: [],
  hyperion_trench: [
    // sahara_solar_outer_e
    { cx: 1680, cz: -820, targetY: 56, padR: 76, skirtR: 155, outerOnly: false },
    // sahara_observatory_outer_sw
    { cx: -1460, cz: 960, targetY: 76, padR: 36, skirtR: 115, outerOnly: false },
    // sahara_singing_cistern (inner_mid secret)
    { cx: -690, cz: -940, targetY: 76.9, padR: 28, skirtR: 64, outerOnly: false },
  ],
  orrery_lab: [
    // gaia_solar_array_east (skirtR=82 keeps gaia_playa_pad nearest corner at r=82.46m untouched)
    { cx: 425, cz: -185, targetY: 40, padR: 72, skirtR: 82, outerOnly: false },
    // gaia_observatory_outer_e
    { cx: 1740, cz: -640, targetY: 99, padR: 36, skirtR: 115, outerOnly: false },
    // gaia_solar_outer_se
    { cx: 2480, cz: -320, targetY: 36, padR: 76, skirtR: 155, outerOnly: true },
    // gaia_meridian_cairn (inner_mid secret)
    { cx: -920, cz: -1160, targetY: 189.0, padR: 34, skirtR: 76, outerOnly: false },
  ],
  obsidian_caldera: [
    // vulcan_outer_solar_e
    { cx: 1560, cz: -940, targetY: 171, padR: 76, skirtR: 155, outerOnly: false },
    // vulcan_outer_obs_sw
    { cx: -2720, cz: 1980, targetY: 76, padR: 36, skirtR: 115, outerOnly: true },
    // vulcan_basalt_organ (inner_mid secret)
    { cx: 840, cz: -720, targetY: 214.6, padR: 30, skirtR: 70, outerOnly: false },
    // vulcan_cinder_jetty / vulcan_north_dock shoreline seating (mesh parity <= 0.35m)
    { cx: 62.5, cz: -561.5, targetY: 16.07, padR: 12, skirtR: 26, outerOnly: false },
  ],
  aurora_fjord: [
    // borealis_solar_outer_s
    { cx: -1180, cz: 1320, targetY: 153, padR: 76, skirtR: 155, outerOnly: false },
    // borealis_frost_orrery & secret approach corridor (x=720..744, z=-610)
    { cx: 732, cz: -610, targetY: 227.0, padR: 38, skirtR: 78, outerOnly: false },
  ],
  orion_ridge: [
    // orion_solar_w (widened so all r=70m outer heliostat rings sit level with receiver; 42m clear of orion_wf_1)
    { cx: -445, cz: -180, targetY: 135, padR: 76, skirtR: 145, outerOnly: false },
    // orion_solar_outer_n
    { cx: 380, cz: -1620, targetY: 122, padR: 76, skirtR: 155, outerOnly: false },
    // orion_observatory_outer_nw
    { cx: -1780, cz: -1480, targetY: 91, padR: 36, skirtR: 115, outerOnly: false },
    // orion_solar_outer_sw
    { cx: -1640, cz: 1680, targetY: 67, padR: 76, skirtR: 155, outerOnly: false },
    // orion_observatory_outer_s
    { cx: 1820, cz: 2420, targetY: 120, padR: 36, skirtR: 115, outerOnly: true },
    // orion_perigee_prism & secret approach corridor (x=780..794, z=-960..-946)
    { cx: 787, cz: -953, targetY: 175.2, padR: 38, skirtR: 80, outerOnly: false },
  ],
};

/**
 * Apply biome-specific flat crown pads for observatory domes and solar arrays.
 * Zero-GC linear scan with early axis-aligned bounding checks.
 */
export function applyPoiCrownPads(
  biome: TerrainBiomeId,
  h: number,
  x: number,
  z: number,
  includeOuter = true
): number {
  const pads = POI_CROWN_PADS[biome];
  if (pads.length === 0) return h;
  let out = h;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    if (p.outerOnly && !includeOuter) continue;
    if (Math.abs(x - p.cx) > p.skirtR || Math.abs(z - p.cz) > p.skirtR) continue;
    out = applyFlatCrownPad(out, x, z, p.cx, p.cz, p.targetY, p.padR, p.skirtR);
  }
  return out;
}

export class TerrainField {
  public config: TerrainConfig = { ...DEFAULT_TERRAIN_CONFIG };
  public extended = false;
  private heroAlcoves: HeroWaterfallAlcove[] = [];
  private readonly _biomeScratch: BiomeWeights = { alpine: 0, jungle: 0, desert: 0, ocean: 0 };

  constructor(config?: Partial<TerrainConfig>) {
    this.reset(config);
  }

  /**
   * Reset terrain field. Omitting `config` produces a clean flat-safe floor at y = 0.
   * Providing `config.biome` loads that biome's technical preset before applying overrides.
   */
  public reset(config?: Partial<TerrainConfig>): void {
    if (!config) {
      this.config = { ...DEFAULT_TERRAIN_CONFIG };
      this.heroAlcoves = [];
      return;
    }
    const base = config.biome ? BIOME_PRESETS[config.biome] : DEFAULT_TERRAIN_CONFIG;
    this.config = {
      ...base,
      ...config,
    };
    this.heroAlcoves = this.buildHeroWaterfallAlcoves();
  }

  /**
   * Half-width (m) of Aurelia-79's sweeping glacial cirque amphitheater & central alpine tarn lake.
   * Opens generously right from spawn (z = +160..-750): ~210m half-width (~420m wide) at launch
   * expanding smoothly to ~252m half-width (~504m wide turquoise tarn + meadow shelves) across the cirque!
   */
  private aureliaLakeHalfWidth(z: number): number {
    const mainCirque = Math.exp(-Math.pow((z + 365) / 480, 2));
    const spawnBasin = Math.exp(-Math.pow((z - 15) / 290, 2));
    const basinEnv = clamp(
      Math.max(mainCirque, spawnBasin * 0.72) + mainCirque * spawnBasin * 0.12,
      0,
      1
    );
    return 96 + 156 * basinEnv;
  }

  /**
   * Half-width (m) of Calypso-4's flooded rainforest delta.
   * Pinches into a dramatic Twin Karst Venturi Portal near z = 0 (~46m half-width), then
   * opens wide into a 220..284m braided emerald rainforest delta & cenote lagoon!
   */
  private calypsoDeltaHalfWidth(z: number): number {
    const portalPinch = Math.exp(-Math.pow(z / 112, 2));
    const deltaWave = 0.5 + 0.5 * Math.sin(z * 0.0044 + 0.65);
    return lerp(112 + 30 * deltaWave, 46, portalPinch);
  }

  /**
   * Half-width (m) of Borealis-9's deep glacial fjord, opening into arctic bays north & south.
   */
  private borealisFjordHalfWidth(z: number): number {
    const base = 195 + 48 * Math.sin(z * 0.0024 + 0.5);
    const northBay = smoothstep(-760, -1180, z) * 320;
    const southSea = smoothstep(320, 740, z) * 360;
    return base + northBay + southSea;
  }

  /**
   * Half-width (m) of Orion-79's wide sapphire glacial crater tarn & gravity-shear amphitheater.
   * Centered around (0, -420) beneath Castor-79 & Pollux-79 while staying wide clear across
   * spawn (+620) and north/south survey approaches (-940..+620).
   */
  private orionTarnHalfWidth(z: number): number {
    const mainCrater = Math.exp(-Math.pow((z + 420) / 500, 2));
    const southCorridor = Math.exp(-Math.pow((z - 120) / 360, 2));
    const northPass = Math.exp(-Math.pow((z + 920) / 300, 2));
    return 145 + 150 * mainCrater + 95 * southCorridor * (1 - mainCrater * 0.45) + 70 * northPass;
  }

  /**
   * Radial distance & warped rim radius for Vulcan-79's obsidian caldera crater lake around (10, -460).
   */
  private vulcanCalderaInfo(x: number, z: number): { dCone: number; outerRimR: number; islandMask: number; lakeMask: number } {
    const seed = this.config.seed | 0;
    const dx = x - 10;
    const dz = z + 460;
    const dCone = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx);
    const warp =
      gradNoise2D(x * 0.0031, z * 0.0031, seed + 211) * 38 +
      Math.cos(3 * theta + 0.5) * 26 +
      Math.sin(5 * theta - 0.8) * 14;
    const outerRimR = 395 + warp;
    const islandWarp = gradNoise2D(x * 0.0072, z * 0.0072, seed + 307) * 14;
    const effCone = Math.max(0, dCone + islandWarp);
    // Central volcanic island cone cleanly rises out of the moat (radius ~112m)
    const islandMask = 1 - smoothstep(92, 134, effCone);
    const moatOuter = 1 - smoothstep(outerRimR - 32, outerRimR + 18, dCone);
    const lakeMask = clamp(moatOuter * (1 - islandMask), 0, 1);
    return { dCone, outerRimR, islandMask, lakeMask };
  }

  /**
   * Flat-topped, steep-walled glacial tabular iceberg mesa rising 20..36m above fjord water datum.
   */
  private tabularIcebergMask(
    x: number,
    z: number,
    cx: number,
    cz: number,
    rx: number,
    rz: number,
    seed: number
  ): number {
    const dx = x - cx;
    const dz = z - cz;
    if (Math.abs(dx) > rx * 1.45 || Math.abs(dz) > rz * 1.45) return 0;
    const edgeWarp = gradNoise2D(x * 0.012, z * 0.012, seed) * 0.09;
    const r = Math.hypot(dx / rx, dz / rz) + edgeWarp;
    // Near-vertical sheared glacial wall dropping sharply outside r = 0.78..0.95
    return 1 - smoothstep(0.76, 0.94, r);
  }

  /**
   * Multi-harmonic organic geological cove radius for Sahara-Prime's Artesian Spring Oasis
   * centered at (-120, -420), sculpting rocky sandstone headlands and natural spring coves.
   */
  private saharaOasisRimInfo(x: number, z: number): {
    rRaw: number;
    rimR: number;
    coveMod: number;
  } {
    const seed = this.config.seed | 0;
    const dx = x + 120;
    const dz = z + 420;
    const rRaw = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx);
    const baseR = 162;
    const coveMod =
      1 +
      0.14 * Math.cos(3 * theta + 0.7) +
      0.09 * Math.sin(5 * theta - 0.4) +
      0.05 * Math.cos(8 * theta);
    const microCrag = gradNoise2D(x * 0.011, z * 0.011, seed + 521) * 9.0;
    return { rRaw, rimR: baseR * coveMod + microCrag, coveMod };
  }

  /**
   * Smooth water mask in [0, 1] for Sahara-Prime's Organic Artesian Spring Oasis Coves
   * (centered at (-120, -420), modulated cove radius ~126..196m) and its palm-lined artesian outflow brook.
   */
  private saharaOasisMaskAt(x: number, z: number): number {
    const seed = this.config.seed | 0;
    const { rRaw, rimR } = this.saharaOasisRimInfo(x, z);
    const calderaLake = 1 - smoothstep(rimR - 22, rimR + 8, rRaw);

    // Organic spring outflow brook curving south-east from the caldera rim toward (-42, -165)
    let feeder = 0;
    if (z >= -430 && z <= -125) {
      const t = clamp((z + 420) / 260, 0, 1);
      const brookX = -120 + t * 78 + Math.sin(t * Math.PI * 2.0) * 18;
      const dBrook = Math.abs(x - brookX) + gradNoise2D(x * 0.012, z * 0.012, seed + 619) * 5;
      const endFade = smoothstep(-128, -172, z);
      feeder = (1 - smoothstep(10, 26, dBrook)) * endFade;
    }

    return clamp(Math.max(calderaLake, feeder), 0, 1);
  }

  /**
   * Mirror-flat sun-bleached Salt Playa basin mask in [0, 1].
   * Active across Sahara-Prime's eastern salt flats and Gaia-79's eastern desert quadrant.
   */
  public saltPlayaMaskAt(x: number, z: number): number {
    const cfg = this.config;
    if (cfg.maxRelief <= 0.001 || !Number.isFinite(x) || !Number.isFinite(z)) {
      return 0;
    }
    const seed = cfg.seed | 0;
    if (cfg.biome === 'hyperion_trench') {
      const wx = gradNoise2D(x * 0.0024, z * 0.0024, seed + 701) * 52;
      const wz = gradNoise2D(x * 0.0024 + 4.7, z * 0.0024 - 3.1, seed + 733) * 52;
      const nd = Math.hypot((x - 340 + wx) / 255, (z + 240 + wz) / 205);
      return 1 - smoothstep(0.62, 1.08, nd);
    }
    if (cfg.biome === 'orrery_lab') {
      const w = this.biomeWeightsAt(x, z, this._biomeScratch);
      if (w.desert <= 0.16) return 0;
      const wx = gradNoise2D(x * 0.0028, z * 0.0028, seed + 743) * 38;
      const wz = gradNoise2D(x * 0.0028 + 3.9, z * 0.0028 - 2.7, seed + 757) * 38;
      const ndEast = Math.hypot((x - 560 + wx) / 178, (z + 180 + wz) / 145);
      const ndFwd = Math.hypot((x - 325 + wx * 0.5) / 140, (z + 235 + wz * 0.5) / 135);
      const nd = Math.min(ndEast, ndFwd);
      return (1 - smoothstep(0.58, 1.05, nd)) * smoothstep(0.22, 0.54, w.desert);
    }
    return 0;
  }

  /**
   * Precompute deterministic hero sheer-cliff waterfall alcoves positioned cleanly along
   * each biome's opening flight sightline, facing directly toward the lake, delta, oasis, or lagoon.
   */
  private buildHeroWaterfallAlcoves(): HeroWaterfallAlcove[] {
    const cfg = this.config;
    const waterY = cfg.waterLevel !== undefined && cfg.waterLevel > -900 ? cfg.waterLevel : -999;
    if (cfg.maxRelief <= 0.001 || waterY <= -900) {
      return [];
    }

    const alcoves: HeroWaterfallAlcove[] = [];
    const addRiverAlcove = (
      id: string,
      z: number,
      side: -1 | 1,
      lateralOffset: number,
      dropHeight: number,
      width: number,
      forwardTilt = 0.73
    ) => {
      const rx = this.riverCenterX(z);
      const lipX = rx + side * lateralOffset;
      const clampedDrop = clamp(dropHeight, 80, Math.min(145, cfg.maxRelief - 20));
      const rawFx = -side * Math.sqrt(Math.max(0.28, 1 - forwardTilt * forwardTilt));
      const rawFz = forwardTilt;
      const fLen = Math.hypot(rawFx, rawFz) || 1;
      alcoves.push({
        id,
        lipX,
        lipZ: z,
        lipY: waterY + clampedDrop + 1.2,
        waterY,
        fx: rawFx / fLen, // Angled forward-and-inward toward approaching spawn corridor (|fx| > 0.65, faceDot > 0.55)
        fz: rawFz / fLen,
        width,
        dropHeight: clampedDrop,
      });
    };

    const addDirectedAlcove = (
      id: string,
      lipX: number,
      lipZ: number,
      fx: number,
      fz: number,
      dropHeight: number,
      width: number
    ) => {
      const fLen = Math.hypot(fx, fz) || 1;
      const clampedDrop = clamp(dropHeight, 80, Math.min(145, cfg.maxRelief - 20));
      alcoves.push({
        id,
        lipX,
        lipZ: lipZ,
        lipY: waterY + clampedDrop + 1.2,
        waterY,
        fx: fx / fLen,
        fz: fz / fLen,
        width,
        dropHeight: clampedDrop,
      });
    };

    switch (cfg.biome) {
      case 'aurelia_mesa': {
        // Hanging-glacier cataracts plunging directly off cirque granite headwalls into the wide alpine tarn lake!
        // alpine_wf_3 placed on the far western cirque headwall (z = -910, 266m from westSpur at z = -680)
        // for 0.0m waterfall-alcove overlap with aurelia_observatory_2!
        addRiverAlcove('alpine_wf_1', -300, -1, Math.round(this.aureliaLakeHalfWidth(-300) + 22), 112, 32, 0.73);
        addRiverAlcove('alpine_wf_2', -520, 1, Math.round(this.aureliaLakeHalfWidth(-520) + 22), 128, 36, 0.73);
        addRiverAlcove('alpine_wf_3', -910, -1, Math.round(this.aureliaLakeHalfWidth(-910) + 18), 120, 30, 0.75);
        addRiverAlcove('alpine_wf_4', -885, 1, Math.round(this.aureliaLakeHalfWidth(-885) + 18), 132, 32, 0.75);
        break;
      }
      case 'calypso_canyon': {
        // Towering 120m+ Roraima tepui cataracts on forward-facing cliffs (within ±38° spawn FOV, faceDot > 0.55, 100% clear LOS!)
        addDirectedAlcove('jungle_wf_1', -88, -215, 0.68, 0.733, 124, 36);
        addDirectedAlcove('jungle_wf_2', 52, -385, -0.68, 0.733, 138, 40);
        addRiverAlcove('jungle_wf_3', -615, -1, Math.round(this.calypsoDeltaHalfWidth(-615) + 16), 130, 34, 0.73);
        addDirectedAlcove('jungle_wf_4', 128, 32, -0.68, 0.733, 120, 32);
        break;
      }
      case 'orrery_lab': {
        // Gaia-79 Grand Traverse: northern alpine cirque & western tepui rainforest cataracts clearly visible from spawn
        addDirectedAlcove('traverse_wf_1', -215, -240, 0.68, 0.733, 110, 32);
        addDirectedAlcove('traverse_wf_2', 76, -420, -0.68, 0.733, 124, 34);
        addDirectedAlcove('traverse_wf_3', -128, -595, 0.68, 0.733, 132, 30);
        break;
      }
      case 'hyperion_trench': {
        // Sahara-Prime: desert artesian spring cascades plunging off tabletop sandstone mesas straight into the circular oasis caldera!
        addDirectedAlcove('oasis_wf_1', -256, -442, 0.66, 0.75, 96, 24);
        addDirectedAlcove('oasis_wf_2', -155, -572, 0.24, 0.97, 104, 26);
        break;
      }
      case 'saturnia_spires': {
        // Pelagia-54: dramatic W/NW volcanic caldera island basalt waterfalls plunging into the Bora-Bora turquoise lagoon,
        // leaving the entire E/NE coral motu crescent open to endless sunlit sapphire ocean!
        addDirectedAlcove('ocean_wf_1', -285, -385, 0.62, 0.785, 88, 26);
        addDirectedAlcove('ocean_wf_2', -318, -275, 0.68, 0.733, 86, 26);
        addDirectedAlcove('ocean_wf_3', -85, -715, 0.34, 0.94, 94, 26);
        break;
      }
      case 'obsidian_caldera': {
        // Vulcan-79: outer caldera basalt rim cascades plunging into the moat lake, clear of central vent island (10, -460)
        addDirectedAlcove('vulcan_wf_1', -325, -310, 0.88, -0.47, 102, 26);
        addDirectedAlcove('vulcan_wf_2', 350, -565, -0.92, 0.39, 110, 28);
        break;
      }
      case 'aurora_fjord': {
        // Borealis-9: hanging-glacier cataracts plunging off sheer fjord cliff walls into the deep polar fjord
        addRiverAlcove('borealis_wf_1', -290, -1, Math.round(this.borealisFjordHalfWidth(-290) + 18), 108, 28, 0.65);
        addRiverAlcove('borealis_wf_2', -610, 1, Math.round(this.borealisFjordHalfWidth(-610) + 18), 114, 30, 0.67);
        break;
      }
      case 'orion_ridge': {
        // Orion-79: high twilight crater-rim cataracts plunging into the sapphire glacial tarn
        addRiverAlcove('orion_wf_1', -340, -1, Math.round(this.orionTarnHalfWidth(-340) + 18), 114, 30, 0.65);
        addRiverAlcove('orion_wf_2', -540, 1, Math.round(this.orionTarnHalfWidth(-540) + 18), 122, 32, 0.67);
        addRiverAlcove('orion_wf_3', -840, -1, Math.round(this.orionTarnHalfWidth(-840) + 18), 126, 28, 0.69);
        break;
      }
      default:
        assertNever(cfg.biome, 'TerrainBiomeId');
    }

    return alcoves;
  }

  /**
   * Sculpt sheer granite/basalt horseshoe waterfall cliff alcoves & plunge-pool basins into
   * the base elevation so every hero cataract plunges cleanly IN FRONT OF the rock face and
   * is NEVER buried by gentle valley slopes.
   */
  private applyWaterfallAlcoves(baseH: number, x: number, z: number): number {
    if (this.heroAlcoves.length === 0) return baseH;
    let h = baseH;

    for (let i = 0; i < this.heroAlcoves.length; i++) {
      const a = this.heroAlcoves[i];
      if (Math.abs(x - a.lipX) > 155 || Math.abs(z - a.lipZ) > 155) {
        continue;
      }

      const dx = x - a.lipX;
      const dz = z - a.lipZ;
      const along = dx * a.fx + dz * a.fz; // 0 at lip, < 0 behind cliff, > 0 in front toward water
      const lat = Math.abs(dx * -a.fz + dz * a.fx);

      const halfW = a.width * 0.56;
      // Widen open front plunge basin so angled forward sightlines never clip side walls
      const frontSpread = smoothstep(4.0, 48.0, along) * 28.0;
      const latEnv = 1 - smoothstep(halfW + frontSpread, halfW + frontSpread + 44, lat);
      if (latEnv <= 0.0001) continue;

      const backEnv = smoothstep(-76, -16, along);
      const frontEnv = 1 - smoothstep(72, 128, along);
      const alcoveMask = latEnv * backEnv * frontEnv;
      if (alcoveMask <= 0.0001) continue;

      // Sheer cliff drop immediately in front of the lip (0..7.0m) down to deep plunge pool
      const buttressShift = smoothstep(halfW * 1.05, halfW + 24, lat) * 5.0 * (1 - smoothstep(0.0, 12.0, along));
      const effAlong = along - buttressShift;
      const poolH = a.waterY - 5.5;
      const dropFrac = smoothstep(0.0, 7.0, effAlong);

      // Behind the lip (along in [-24, -0.4], central stream channel), carve a shallow -1.15m wet-rock feeder notch
      // so topPos sits at the true outer cliff lip and the wet-rock seep plane (+0.55m) sits cleanly above rock!
      const streamNotchMask =
        (1 - smoothstep(halfW * 0.68, halfW * 0.98, lat)) *
        smoothstep(-0.35, -3.2, along) *
        (1 - smoothstep(-21.0, -30.0, along));
      const feederNotchDip = streamNotchMask * 1.15;
      const headwallRise = smoothstep(-26.0, -64.0, along) * 14.0 * (1 - streamNotchMask);
      const sideShoulder =
        smoothstep(halfW * 0.85, halfW + 18, lat) *
        10.0 *
        (1 - dropFrac * 0.92) *
        (1 - smoothstep(-2.0, 10.0, along));
      const lipHeight = a.lipY - feederNotchDip + headwallRise + sideShoulder;

      const targetH = lerp(lipHeight, poolH, dropFrac);
      // In front of the lip, carve downward cleanly; at/behind the lip, snap cliff rim cleanly to lipHeight
      h = lerp(h, targetH, alcoveMask);
    }

    return h;
  }

  /**
   * Deterministic meandering river/lake/oasis centerline X coordinate for a given Z.
   */
  public riverCenterX(z: number): number {
    const { biome, safeCorridorCenterX, seed } = this.config;
    const phase = ((seed % 997) / 997) * 0.45;
    if (biome === 'aurelia_mesa') {
      // Sweeps gracefully directly beneath Act 00 Spawn & Gates 01..05 through the Alpine Tarn Lake
      return safeCorridorCenterX + 60 + 60 * Math.sin((-z - 460) * 0.0033);
    }
    if (biome === 'calypso_canyon') {
      // Passes through safeCorridorCenterX at z = 0 for Twin Karst Venturi Portal physics
      return (
        safeCorridorCenterX +
        140 * Math.sin(z * 0.00155 + phase) +
        52 * Math.sin(z * 0.0036 - phase * 1.4) -
        140 * Math.sin(phase) +
        52 * Math.sin(phase * 1.4)
      );
    }
    if (biome === 'hyperion_trench') {
      // Tracks the Circular Artesian Spring Oasis Caldera (-120, -420) & its south-east spring brook
      const t = clamp((z + 420) / 260, 0, 1);
      return -120 + t * 78 + Math.sin(t * Math.PI * 2.0) * 18;
    }
    if (biome === 'orrery_lab') {
      // Winds from northern alpine cirque through western tepui jungle basin into southern ocean
      const westBend = -145 * Math.exp(-Math.pow((z + 110) / 380, 2));
      return safeCorridorCenterX + westBend + 58 * Math.sin(z * 0.0024);
    }
    if (biome === 'obsidian_caldera') {
      return safeCorridorCenterX + 42 * Math.sin(z * 0.0022 + phase);
    }
    if (biome === 'aurora_fjord') {
      return safeCorridorCenterX + 75 * Math.sin(z * 0.0018);
    }
    if (biome === 'orion_ridge') {
      return safeCorridorCenterX - 38 + 46 * Math.sin((z + 420) * 0.0028);
    }
    return safeCorridorCenterX + 190 * Math.sin(z * 0.0013 + phase) - 190 * Math.sin(phase);
  }

  /**
   * Smooth regional biome weights summing to 1.0.
   * Used by both the 3D terrain PBR shader and instanced foliage scatterer.
   */
  public biomeWeightsAt(x: number, z: number, out?: BiomeWeights): BiomeWeights {
    const target = out ?? { alpine: 0, jungle: 0, desert: 0, ocean: 0 };
    const biome = this.config.biome;
    if (biome === 'aurelia_mesa' || biome === 'aurora_fjord' || biome === 'orion_ridge') {
      target.alpine = 1;
      target.jungle = 0;
      target.desert = 0;
      target.ocean = 0;
      return target;
    }
    if (biome === 'calypso_canyon') {
      target.alpine = 0;
      target.jungle = 1;
      target.desert = 0;
      target.ocean = 0;
      return target;
    }
    if (biome === 'saturnia_spires') {
      target.alpine = 0;
      target.jungle = 0;
      target.desert = 0;
      target.ocean = 1;
      return target;
    }
    if (biome === 'hyperion_trench' || biome === 'obsidian_caldera') {
      target.alpine = 0;
      target.jungle = 0;
      target.desert = 1;
      target.ocean = 0;
      return target;
    }

    // Gaia-79 Grand Traverse (orrery_lab): seamless multi-biome world
    const safeX = Number.isFinite(x) ? x : 0;
    const safeZ = Number.isFinite(z) ? z : 0;
    const warp = gradNoise2D(safeX * 0.00085, safeZ * 0.00085, (this.config.seed | 0) + 313) * 110;

    // North (z < -300): Alpine glacial cirque & snow peaks
    const wAlpine = smoothstep(-100, -440, safeZ + warp) * 1.2 + 0.03;
    // South (z > 220): Open ocean & coral atoll coastline
    const wOcean = smoothstep(70, 380, safeZ + warp) * 1.35 + 0.02;
    // West (x < -150): Tepui tropical rainforest delta & karst pillars
    const southFade = 1 - smoothstep(230, 480, safeZ);
    const wJungle = smoothstep(30, -320, safeX - warp * 0.65) * southFade * 1.2 + 0.03;
    // East (x > 250): Erg sand sea, Monument buttes & salt playa
    const wDesert = smoothstep(70, 410, safeX + warp * 0.65) * southFade * 1.2 + 0.03;

    const total = wAlpine + wJungle + wDesert + wOcean;
    target.alpine = wAlpine / total;
    target.jungle = wJungle / total;
    target.desert = wDesert / total;
    target.ocean = wOcean / total;
    return target;
  }

  /**
   * Smooth river / alpine tarn / flooded delta / circular oasis water mask in [0, 1].
   */
  public riverMaskAt(x: number, z: number): number {
    const cfg = this.config;
    if (cfg.maxRelief <= 0.001 || !Number.isFinite(x) || !Number.isFinite(z)) {
      return 0;
    }
    if (cfg.biome === 'saturnia_spires') {
      return 0;
    }

    const seed = cfg.seed | 0;
    const cx = this.riverCenterX(z);
    const dist = Math.abs(x - cx);

    if (cfg.biome === 'aurelia_mesa') {
      const halfW = this.aureliaLakeHalfWidth(z);
      const shoreWarp = gradNoise2D(x * 0.0052, z * 0.0052, seed + 611) * 16;
      const effDist = Math.max(0, dist + shoreWarp);
      return 1 - smoothstep(Math.max(22, halfW - 24), halfW + 18, effDist);
    }
    if (cfg.biome === 'calypso_canyon') {
      const halfW = this.calypsoDeltaHalfWidth(z);
      const bankWarp = gradNoise2D(x * 0.0058, z * 0.0058, seed + 467) * 14;
      const effDist = Math.max(0, dist + bankWarp);
      const baseWater = 1 - smoothstep(Math.max(20, halfW - 22), halfW + 14, effDist);
      // Braided forested delta islands gently emerge inside the wide flooded delta (away from Venturi gate z=0)
      const wideDeltaZone = smoothstep(85, 165, Math.abs(z));
      const islandNoise = fbm2D(x, z, seed + 823, 0.0068);
      const islandMask = smoothstep(0.62, 0.78, islandNoise) * wideDeltaZone * (1 - smoothstep(25, halfW - 28, effDist));
      return clamp(baseWater * (1 - islandMask * 0.92), 0, 1);
    }
    if (cfg.biome === 'hyperion_trench') {
      return this.saharaOasisMaskAt(x, z);
    }
    if (cfg.biome === 'obsidian_caldera') {
      return this.vulcanCalderaInfo(x, z).lakeMask;
    }
    if (cfg.biome === 'aurora_fjord') {
      const halfW = this.borealisFjordHalfWidth(z);
      const shoreWarp = gradNoise2D(x * 0.0044, z * 0.0044, seed + 577) * 18;
      const effDist = Math.max(0, dist + shoreWarp);
      return 1 - smoothstep(Math.max(30, halfW - 26), halfW + 16, effDist);
    }
    if (cfg.biome === 'orion_ridge') {
      const halfW = this.orionTarnHalfWidth(z);
      const shoreWarp = gradNoise2D(x * 0.0062, z * 0.0062, seed + 733) * 14;
      const effDist = Math.max(0, dist + shoreWarp);
      return 1 - smoothstep(Math.max(28, halfW - 22), halfW + 14, effDist);
    }
    if (cfg.biome === 'orrery_lab') {
      // River flows from northern alpine glacial tarn through western tepui jungle delta into southern ocean
      const oceanMerge = 1 - smoothstep(240, 420, z);
      const northTarnExpand = 42 * Math.exp(-Math.pow((z + 500) / 170, 2));
      const westDeltaExpand = 22 * Math.exp(-Math.pow((z + 120) / 140, 2));
      const halfW = 36 + northTarnExpand + westDeltaExpand;
      return (1 - smoothstep(halfW - 16, halfW + 22, dist)) * oceanMerge;
    }
    return 0;
  }

  /**
   * Water surface elevation Y (m) at world (x, z), or -999 if terrain has no water datum.
   */
  public waterHeightAt(x: number, z: number): number {
    const cfg = this.config;
    if (cfg.maxRelief <= 0.001 || !Number.isFinite(x) || !Number.isFinite(z)) {
      return cfg.waterLevel !== undefined && cfg.waterLevel > -900 ? cfg.waterLevel : -999;
    }
    const wl = cfg.waterLevel;
    if (wl === undefined || wl <= -900) {
      return -999;
    }
    return wl;
  }

  /**
   * Deterministic procedural ground elevation (meters Y) at world (x, z).
   * Guaranteed smooth and finite across |x|, |z| <= 4000 (and beyond).
   */
  public heightAt(x: number, z: number): number {
    const cfg = this.config;
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      return cfg.baseAltitude;
    }
    if (cfg.maxRelief <= 0.001) {
      return cfg.baseAltitude;
    }

    const seed = cfg.seed | 0;
    const ridgeSharp = clamp(cfg.ridgeSharpness, 1, 3);
    const canyonDepth = clamp(cfg.canyonDepth, 0, 1);
    const terracing = clamp(cfg.plateauTerracing, 0, 1);
    const waterY = cfg.waterLevel ?? -999;

    switch (cfg.biome) {
      case 'aurelia_mesa': {
        // Aurelia-79: Jagged Matterhorn / Dolomite Alpine Peaks, Serrated Arêtes, Carved Glacial Couloirs,
        // Wide Sweeping Turquoise Alpine Tarn Lake (420..540m) & Monumental Granite Observatory Spurs!
        const riverX = this.riverCenterX(z);
        const dRiver = Math.abs(x - riverX);
        const lakeHalfW = this.aureliaLakeHalfWidth(z);
        const shoreWarp = gradNoise2D(x * 0.0052, z * 0.0052, seed + 611) * 16;
        const effDist = Math.max(0, dRiver + shoreWarp);
        const rawRiverMask = 1 - smoothstep(Math.max(22, lakeHalfW - 24), lakeHalfW + 18, effDist);

        // Intersecting primary & oblique (~54°) razor-sharp alpine arêtes form true 3/4-sided pyramidal Matterhorn horns!
        // ZERO flat-top terracing or ceiling clamping — every summit rises to a sharp serrated peak separated by deep glacial saddles.
        const macroRange = fbm2D(x, z, seed, 0.00078);
        const primaryArete = ridgedFbm2D(x, z, seed + 37, 0.00132, Math.max(2.3, ridgeSharp), 4);
        const rotX = x * 0.588 - z * 0.809;
        const rotZ = x * 0.809 + z * 0.588;
        const crossArete = ridgedFbm2D(rotX, rotZ, seed + 139, 0.00148, 2.45, 4);
        // Fine vertical glacial couloir chutes & sharp granite crags carving the steep alpine flanks
        const couloirX = x * 0.82 + z * 0.57;
        const couloirZ = -x * 0.57 + z * 0.82;
        const couloirChute = ridgedFbm2D(couloirX, couloirZ, seed + 173, 0.0033, 2.38, 3);
        const asymSkew = gradNoise2D(x * 0.0021, z * 0.0021, seed + 257) * 0.14;

        const ridgeSkeleton =
          0.44 * Math.pow(primaryArete, 1.32) +
          0.36 * Math.pow(crossArete, 1.42) +
          0.20 * Math.pow(clamp(primaryArete * crossArete, 0, 1), 0.84);
        const matterhornHorn = Math.pow(clamp(primaryArete * crossArete, 0, 1), 1.48);
        const couloirCarve = 1.0 - 0.24 * Math.pow(1.0 - couloirChute, 1.65);
        const cirqueRingBoost =
          Math.exp(-Math.pow((z + 520) / 560, 2)) *
          smoothstep(lakeHalfW + 30, lakeHalfW + 195, effDist) *
          0.22;
        const massifScale = 0.74 + 0.36 * macroRange + asymSkew + cirqueRingBoost;
        const jaggedPeakFactor =
          (0.15 + 0.86 * ridgeSkeleton + 0.44 * matterhornHorn + 0.13 * couloirChute) *
          couloirCarve *
          massifScale;

        // Broad sunlit alpine moraine apron curving organically upward into steep serrated Matterhorn walls
        const valleyWallMask = Math.pow(smoothstep(lakeHalfW + 8, lakeHalfW + 172, effDist), 0.92);
        const moraineSkirt =
          smoothstep(lakeHalfW + 8, lakeHalfW + 86, effDist) *
          (1 - smoothstep(lakeHalfW + 160, lakeHalfW + 310, effDist)) *
          (15 + 18 * macroRange);

        const dryFloor = Math.max(cfg.baseAltitude + 12, waterY + 2.8);
        let mountainHeight = dryFloor + valleyWallMask * jaggedPeakFactor * (cfg.maxRelief - 46) + moraineSkirt;

        // Craggy, faceted pyramidal alpine granite mountain ridge spurs (padR = 23..24m so octagonal plinth,
        // foundation skirt & radial buttress piers seat solidly on rock without cliff overhang!)
        const eastPromX = this.riverCenterX(-385) + Math.round(this.aureliaLakeHalfWidth(-385) + 76);
        const eastSpur = alpineGraniteSpur(
          x,
          z,
          eastPromX,
          -385,
          1,
          194,
          waterY > -900 ? waterY : 18,
          156,
          24,
          seed + 911
        );
        if (eastSpur.footMask > 0.001) {
          mountainHeight = Math.max(mountainHeight, eastSpur.height);
          mountainHeight = lerp(mountainHeight, eastSpur.height, eastSpur.crownLock * 0.96);
        }

        const westPromX = this.riverCenterX(-680) - Math.round(this.aureliaLakeHalfWidth(-680) + 74);
        const westSpur = alpineGraniteSpur(
          x,
          z,
          westPromX,
          -680,
          -1,
          188,
          waterY > -900 ? waterY : 18,
          162,
          23,
          seed + 947
        );
        if (westSpur.footMask > 0.001) {
          mountainHeight = Math.max(mountainHeight, westSpur.height);
          mountainHeight = lerp(mountainHeight, westSpur.height, westSpur.crownLock * 0.96);
        }

        // Localized flat spur crown seating aurelia_solar_outer_w (-1420, -680) without cliff burial or outer-shelf blend slope
        const outerSolarWestSpur = alpineGraniteSpur(
          x,
          z,
          -1420,
          -680,
          -1,
          189,
          waterY > -900 ? waterY : 18,
          104,
          28,
          seed + 1009
        );
        if (outerSolarWestSpur.footMask > 0.001) {
          mountainHeight = Math.max(mountainHeight, outerSolarWestSpur.height);
          mountainHeight = lerp(mountainHeight, outerSolarWestSpur.height, outerSolarWestSpur.crownLock);
        }

        // Gentle bench crown seating aurelia_observatory_outer_e (1580, -1120) flat; targetY=38 matches
        // the RegionTerrain outer shelf (~26.5 m) closely enough that blend gradient drop stays < 2 m.
        mountainHeight = applyFlatCrownPad(mountainHeight, x, z, 1580, -1120, 38, 34, 135);

        // Let the turquoise tarn shoreline wrap organically around the broad granite spur toes (no vertical cliff slice!)
        const spurShoreProtect = clamp(Math.max(eastSpur.footMask, westSpur.footMask), 0, 1);
        const riverMask = rawRiverMask * (1 - spurShoreProtect * 0.94);

        // Carve glistening turquoise alpine tarn lakebed cleanly below waterLevel (18m -> ~8.5..12.5m)
        const deepTarnFactor = smoothstep(95, 230, lakeHalfW);
        const riverBedY =
          waterY > -900
            ? waterY - (6.8 + 2.8 * deepTarnFactor) + 1.6 * fbm2D(x, z, seed + 701, 0.006)
            : cfg.baseAltitude + 2;
        let h = this.applyWaterfallAlcoves(lerp(mountainHeight, riverBedY, riverMask), x, z);
        h = applyPoiCrownPads(cfg.biome, h, x, z, false);
        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      case 'calypso_canyon': {
        // Calypso-4: Broad Flooded Rainforest Delta, Sheer Roraima Tepui Mesas & Zhangjiajie Karst Monoliths
        const spineX = this.riverCenterX(z);
        const dCanyon = Math.abs(x - spineX);
        const halfW = this.calypsoDeltaHalfWidth(z);
        const bankWarp = gradNoise2D(x * 0.0058, z * 0.0058, seed + 467) * 14;
        const effDist = Math.max(0, dCanyon + bankWarp);

        // Braided emerald delta water vs lush forested delta islands
        const baseWater = 1 - smoothstep(Math.max(20, halfW - 22), halfW + 14, effDist);
        const wideDeltaZone = smoothstep(85, 165, Math.abs(z));
        const islandNoise = fbm2D(x, z, seed + 823, 0.0068);
        const islandMask =
          smoothstep(0.62, 0.78, islandNoise) *
          wideDeltaZone *
          (1 - smoothstep(25, halfW - 28, effDist));
        const riverMask = clamp(baseWater * (1 - islandMask * 0.92), 0, 1);

        // Sheer flat-topped Mount Roraima Tepui Mesas flanking the wide flooded basin
        const ridges = ridgedFbm2D(x, z, seed, 0.00145, ridgeSharp, 4);
        const strata = fbm2D(x, z, seed + 91, 0.00105);
        let tepuiNorm = clamp(0.46 + 0.34 * ridges + 0.24 * strata, 0, 1);
        // Strong plateau flat-topping for iconic Roraima table-mountain escarpments
        tepuiNorm = smoothTerrace(tepuiNorm, 4, Math.max(0.72, terracing), 0.76);

        const wallMask = smoothstep(halfW - 2, halfW + 58, effDist);
        const carvedFactor = lerp(1 - canyonDepth * 0.94, 1.0, wallMask);
        const rimEscarpment =
          smoothstep(halfW + 4, halfW + 54, effDist) *
          (1 - smoothstep(halfW + 150, halfW + 340, effDist)) *
          0.26 *
          canyonDepth;
        const plateauNorm = clamp(tepuiNorm * carvedFactor + rimEscarpment, 0, 1);

        const dryBase = Math.max(cfg.baseAltitude + 19, waterY + 3.8);
        let landH = dryBase + plateauNorm * (cfg.maxRelief - 19);

        // Lush low forested delta island elevation (+4..18m above water)
        const islandH = waterY + 4.5 + 13.5 * clamp((islandNoise - 0.58) / 0.35, 0, 1);
        landH = lerp(landH, islandH, islandMask * (1 - wallMask));

        // Twin Zhangjiajie Karst Monolith Venturi Portal flanking (0, 0) at x = ±96m (guarantees strong Venturi boost!)
        const portalLeft = monumentButteMask(x, z, -96, 0, 38, 46, seed + 307);
        const portalRight = monumentButteMask(x, z, 96, 0, 38, 46, seed + 311);
        const portalPillar = Math.max(portalLeft, portalRight);
        landH = lerp(landH, Math.max(landH, 168 + 26 * ridges), portalPillar * 0.95);

        // Isolated moss-draped Zhangjiajie Karst Monolith spires rising straight out of the flooded rainforest delta!
        const karstRaw = ridgedFbm2D(x, z, seed + 541, 0.0034, 2.65, 3);
        const karstSpire = smoothstep(0.68, 0.86, karstRaw);
        // Keep spawn (0, 240), rival (40, -340), and central Venturi lane (0, 0) cleanly open
        const clearSpawn = smoothstep(60, 130, Math.hypot(x, z - 240));
        const clearRival = smoothstep(55, 115, Math.hypot(x - 40, z + 340));
        const clearGate0 = smoothstep(42, 72, Math.hypot(x, z));
        const karstPresence = karstSpire * clearSpawn * clearRival * clearGate0 * smoothstep(28, 72, effDist);
        const karstPeakH = waterY + 95 + 115 * smoothTerrace(karstRaw, 3, 0.7, 0.72);
        landH = lerp(landH, Math.max(landH, karstPeakH), karstPresence * 0.85);

        // Localized bench crown seating calypso_volcano_vent_outer_w (-1420, -1180) flat across its magma throat
        const outerVentWestPad = alpineGraniteSpur(
          x,
          z,
          -1420,
          -1180,
          -1,
          195,
          waterY > -900 ? waterY : 24,
          122,
          42,
          seed + 1013
        );
        if (outerVentWestPad.footMask > 0.001) {
          landH = Math.max(landH, outerVentWestPad.height);
          landH = lerp(landH, outerVentWestPad.height, outerVentWestPad.crownLock);
        }

        const riverBedY =
          waterY > -900
            ? waterY - 9.2 + 2.0 * fbm2D(x, z, seed + 419, 0.005)
            : cfg.baseAltitude + 2;

        let h = this.applyWaterfallAlcoves(lerp(landH, riverBedY, riverMask * (1 - karstPresence * 0.75)), x, z);
        // Scoured delta reaches taper into the existing shallow karst portal.
        const channel = 1 - smoothstep(18, 65, dCanyon);
        h -= 16 * channel * smoothstep(4, 8, waterY - h) * smoothstep(50, 150, Math.abs(z));
        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      case 'saturnia_spires': {
        // Pelagia-54: Boundless Open Sapphire Ocean, Crescent Bora-Bora Turquoise Coral Atoll,
        // Low Palm-Fringed Eastern/Northeastern Coral Motu Sandbars & Dramatic W/NW Steaming Volcanic Caldera Island!
        const seabedBase = cfg.baseAltitude; // 8m
        const seaLevel = waterY > -900 ? waterY : 42;

        // Deep endless sapphire ocean floor (y = 8..15.5m => waterDepth = 26.5..34m)
        const seabedH = seabedBase + 7.5 * fbm2D(x, z, seed + 613, 0.0021);
        const reefMicro = fbm2D(x, z, seed + 389, 0.0054);
        const spireNoise = ridgedFbm2D(x, z, seed, 0.0021, Math.min(2.6, ridgeSharp + 0.15), 4);
        const basaltGullies = ridgedFbm2D(x, z, seed + 251, 0.0046, 2.25, 3);

        // Crescent Bora-Bora Coral Atoll centered around (35, -380)
        const ax = 35;
        const az = -380;
        const dxA = x - ax;
        const dzA = z - az;
        const rRaw = Math.hypot(dxA, dzA);
        const ang = Math.atan2(dzA, dxA);
        const rWarp = rRaw + gradNoise2D(x * 0.0022, z * 0.0022, seed + 83) * 52;

        // Open southern & southwestern navigable sapphire ocean approach + wide eastern/northeastern sea-facing arc!
        // Volcanic island massif frames strictly the W / NW / NNW arc (ang ~ +2.85 rad through ±π to -1.52 rad, centered at -2.46 rad)
        const dVolcArc = Math.abs(angleDiff(ang, -2.46));
        const volcanicArcMask = 1 - smoothstep(0.84, 1.24, dVolcArc);

        // Low palm-fringed coral motu sandbar crescent along the E / NE / SE outer reef (ang ~ -1.05..+0.92 rad)
        // Broken by natural turquoise reef passes so the open sapphire Pacific horizon shines seamlessly beyond!
        const dEastArc = Math.abs(angleDiff(ang, -0.14));
        const eastMotuArc = 1 - smoothstep(0.78, 1.18, dEastArc);
        const neReefPass = Math.exp(-Math.pow(angleDiff(ang, -0.52) / 0.19, 2));
        const seReefPass = Math.exp(-Math.pow(angleDiff(ang, 0.42) / 0.21, 2));
        const motuIsletMask = clamp(eastMotuArc * (1 - neReefPass * 1.1 - seReefPass * 1.1), 0, 1);

        // Keep central south channel (|x| < 75, z > -90) deep open sapphire ocean for ocean-skim approaches
        const southDeepChannel =
          (1 - smoothstep(42, 110, Math.abs(x))) * smoothstep(-140, -45, z);

        // Broad glowing turquoise coral atoll lagoon floor (waterDepth 2.4..10.5m across ~680m diameter!)
        const lagoonFootprint = (1 - smoothstep(350, 525, rWarp)) * (1 - southDeepChannel * 0.85);
        const outerRigShoal = 1 - smoothstep(44, 132, Math.hypot(x - 140, z + 35));
        const shoalPresence = clamp(Math.max(lagoonFootprint, outerRigShoal), 0, 1);

        // Gently shelving turquoise coral sandbar & reef apron inside the lagoon (y = 32..39.4m => depth 2.6..10m)
        const rimShallow = smoothstep(145, 355, rWarp) * Math.max(volcanicArcMask, eastMotuArc);
        const lagoonBedY =
          seaLevel - 9.8 + rimShallow * 6.8 + (reefMicro - 0.5) * 2.2 + outerRigShoal * 1.6;
        let hBase = lerp(seabedH, Math.min(seaLevel - 2.6, lagoonBedY), shoalPresence);

        // Keep Offshore Research Rig (140, -35), Sea-Arch 1 (185, -195) & Sea-Arch 2 (-135, -245) in open turquoise water!
        const rigWaterClear = smoothstep(60, 112, Math.hypot(x - 140, z + 35));
        const arch1WaterClear = smoothstep(74, 124, Math.hypot(x - 185, z + 195));
        const arch2WaterClear = smoothstep(74, 124, Math.hypot(x + 135, z + 245));
        const landmarkWaterClear = rigWaterClear * arch1WaterClear * arch2WaterClear;

        // 1. Dramatic W/NW Volcanic Barrier Cliffs framing the left/far-left side of the Bora-Bora lagoon
        const volcanicRingBand =
          smoothstep(305, 362, rWarp) *
          (1 - smoothstep(462, 550, rWarp)) *
          volcanicArcMask *
          landmarkWaterClear;
        const cragFactor = clamp(0.28 + 0.44 * Math.pow(spireNoise, 0.85) + 0.28 * basaltGullies, 0, 1);
        const tieredBasalt = smoothTerrace(cragFactor, 5, Math.max(0.52, terracing), 0.74);
        const barrierCliffH = seaLevel + 28 + tieredBasalt * 116;
        hBase = lerp(hBase, barrierCliffH, smoothstep(0.18, 0.56, volcanicRingBand));

        // 2. Low Palm-Fringed Coral Motu Sandbars along the E/NE/SE outer atoll arc (h = waterY + 2..11.5m!)
        // Keeps the ENTIRE eastern & northeastern horizon wide open to boundless deep sapphire ocean!
        const motuBand =
          smoothstep(348, 386, rWarp) *
          (1 - smoothstep(426, 468, rWarp)) *
          motuIsletMask *
          landmarkWaterClear;
        if (motuBand > 0.001) {
          const motuDune = 0.35 + 0.65 * reefMicro;
          const motuH = seaLevel + 2.2 + motuDune * 8.6;
          hBase = lerp(hBase, Math.max(hBase, motuH), smoothstep(0.08, 0.52, motuBand));
        }

        // 3. Towering Steaming Volcanic Caldera Peak at (-265, -520) with unobstructed summit caldera crown!
        const rVolc = Math.hypot(x + 265, z + 520);
        if (rVolc < 260) {
          const vWarp = gradNoise2D(x * 0.007, z * 0.007, seed + 971) * 14;
          const rv = Math.max(0, rVolc + vWarp);
          const coneMask = 1 - smoothstep(60, 235, rv);
          const calderaRim = Math.exp(-Math.pow((rv - 46) / 28, 2));
          const craterDip = 1 - smoothstep(10, 42, rv);
          const coneElev =
            seaLevel +
            176 * Math.pow(clamp(1 - rv / 235, 0, 1), 0.76) +
            calderaRim * 10 -
            craterDip * 4 +
            basaltGullies * 10 * (1 - craterDip);
          hBase = lerp(hBase, Math.max(hBase, coneElev), smoothstep(0.02, 0.28, coneMask));
        }

        // 4. Sparse distant volcanic sea-stacks strictly off the far western flank (x < -460) —
        // NEVER blocking the boundless eastern, northeastern, or northern open sapphire ocean horizon!
        const farWestOceanZone = smoothstep(760, 960, rRaw) * smoothstep(-420, -560, x);
        const farStack = smoothstep(0.78, 0.90, spireNoise) * farWestOceanZone;
        if (farStack > 0.001) {
          const stackH = seaLevel + 28 + tieredBasalt * 96;
          hBase = lerp(hBase, stackH, farStack);
        }

        // The eastern surf break follows a shallow finger of coral. Lift
        // the bed where runners leave the tide pier, feathering both
        // ends back into the shelf and leaving the deeper swim channel.
        if (x > 374 && x < 382 && z > -338 && z < -300) {
          const ledge = (1 - smoothstep(1.25, 4, Math.abs(x - 378))) *
            smoothstep(-338, -331, z) * (1 - smoothstep(-310, -300, z));
          const bed = seaLevel - .31 + .052 * Math.sin(z * .67 + x);
          hBase = lerp(hBase, Math.max(hBase, bed), ledge);
        }

        const h = this.applyWaterfallAlcoves(hBase, x, z);
        return Number.isFinite(h) ? h : seabedBase;
      }

      case 'hyperion_trench': {
        // Sahara-Prime: Boundless Namibian Erg Sand Sea, Monument Valley Terracotta Buttes,
        // Mirror-Flat Sun-Bleached Salt Playa & Wide Circular Artesian Spring Oasis Caldera!
        const dunes = desertDuneField(x, z, seed);
        const ergSwell = fbm2D(x, z, seed + 47, 0.00072);
        // Sweeping rolling Erg Sand Sea (~70%+ of the horizon: razor-crested star & barchan dunes 26..98m)
        const duneElev = 26 + dunes * 56 + ergSwell * 18;

        // Sparse far-field Monument Valley flat-topped sandstone mesas (high threshold keeps >70% open Erg dunes!)
        const mesaWarpX = gradNoise2D(x * 0.0011, z * 0.0011, seed + 71) * 85;
        const mesaWarpZ = gradNoise2D(x * 0.0011 + 4.3, z * 0.0011 - 6.1, seed + 97) * 85;
        const mesaMacro = fbm2D(x + mesaWarpX, z + mesaWarpZ, seed + 131, 0.0009);
        const ridgesRaw = ridgedFbm2D(x, z, seed, 0.00135, Math.min(2.15, ridgeSharp), 4);
        const ridges = Math.min(0.88, Math.pow(ridgesRaw, 0.88));
        const proceduralMesaMask = smoothstep(0.67, 0.78, mesaMacro);
        const mesaStrata = smoothTerrace(clamp(0.45 + 0.52 * ridges, 0, 0.96), 4, Math.max(0.88, terracing), 0.76);
        const proceduralMesaElev = 42 + (0.42 + 0.56 * mesaStrata) * (cfg.maxRelief - 38);

        let landH = lerp(duneElev, proceduralMesaElev, proceduralMesaMask);

        // Iconic Sculpted Monument Valley Flat-Topped Terracotta Buttes framing the Erg & Oasis!
        const heroButtes: Array<[number, number, number, number, number, number]> = [
          // [cx, cz, rx, rz, topY, seedOffset]
          [-325, -455, 82, 92, 168, 211], // Western Oasis Rim Tabletop Mesa (feeds oasis_wf_1!)
          [-168, -638, 92, 74, 176, 223], // Northern Oasis Rim Tabletop Mesa (feeds oasis_wf_2!)
          [-355, -75, 76, 68, 206, 239], // Western Sentinel Monument Butte
          [280, -610, 88, 78, 214, 251], // Eastern Observatory Monument Butte
          [-440, -780, 105, 88, 236, 263], // Far Northwest Cathedral Mesa
          [595, 85, 92, 82, 198, 277], // Far Southeast Erg Butte
        ];
        for (let i = 0; i < heroButtes.length; i++) {
          const [bx, bz, rx, rz, topY, sOff] = heroButtes[i];
          const bm = monumentButteMask(x, z, bx, bz, rx, rz, seed + sOff);
          if (bm > 0.001) {
            const capDetail = (fbm2D(x, z, seed + sOff + 7, 0.008) - 0.5) * 6;
            landH = lerp(landH, Math.max(landH, topY + capDetail), bm);
          }
        }

        // Keep spawn (0, 340) and rival (0, -380) cleanly over sweeping erg dunes (zero blocked spawns)
        const playaMask = this.saltPlayaMaskAt(x, z);
        if (playaMask > 0.001) {
          // Mirror-flat crystalline salt-crust pan (dry above waterLevel=14m, < 0.15m micro-undulation)
          const playaY = 20.5 + 0.12 * gradNoise2D(x * 0.008, z * 0.008, seed + 769);
          landH = lerp(landH, playaY, playaMask);
        }

        // Organic Artesian Spring Oasis Coves (-120, -420), stepped rocky sandbar peninsulas & palm-grove beaches!
        const { rRaw, rimR, coveMod } = this.saharaOasisRimInfo(x, z);
        const oasisBeachRing = (1 - smoothstep(rimR - 8, rimR + 82, rRaw)) * (1 - playaMask);
        // Preserve western/northern tabletop mesa cliffs behind the waterfall rims while opening palm beaches on E/S
        const mesaCliffKeep =
          Math.max(
            monumentButteMask(x, z, -325, -455, 82, 92, seed + 211),
            monumentButteMask(x, z, -168, -638, 92, 74, seed + 223)
          );
        const beachNoise = fbm2D(x, z, seed + 719, 0.009);
        const rockyOutcropNoise = ridgedFbm2D(x, z, seed + 853, 0.016, 1.85, 3);
        // Gentle stepped rocky sandstone outcrops along inward-jutting peninsula headlands between coves
        const headlandBias = clamp((1.04 - coveMod) / 0.24, 0, 1);
        const peninsulaBand =
          smoothstep(rimR - 6, rimR + 14, rRaw) *
          (1 - smoothstep(rimR + 34, rimR + 70, rRaw)) *
          headlandBias;
        const steppedShelf = smoothTerrace(clamp(0.28 + 0.72 * rockyOutcropNoise, 0, 1), 3, 0.74, 0.64);
        const palmBeachY =
          waterY + 3.4 + 4.4 * beachNoise + peninsulaBand * (2.6 + 6.8 * steppedShelf);
        landH = lerp(landH, palmBeachY, oasisBeachRing * (1 - mesaCliffKeep * 0.92));

        const oasisMask = this.saharaOasisMaskAt(x, z);
        // Subtle submerged sandbar shelves along cove margins transitioning into deep emerald spring pool
        const coveSandbar =
          smoothstep(rimR - 32, rimR - 4, rRaw) * (1 - smoothstep(rimR - 2, rimR + 10, rRaw));
        const oasisBedY =
          waterY > -900
            ? waterY - 6.6 + coveSandbar * 3.4 + 1.5 * fbm2D(x, z, seed + 809, 0.0065)
            : cfg.baseAltitude + 2;

        let h = this.applyWaterfallAlcoves(lerp(landH, oasisBedY, oasisMask), x, z);
        h = applyPoiCrownPads(cfg.biome, h, x, z, false);
        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      case 'orrery_lab': {
        // Gaia-79 Grand Planetary Traverse — Alpine Glacial Cirque (N), Tepui Karst Delta (W),
        // Erg Sand Sea & Mirror Salt Playa (E), and Coral Atoll Lagoon (S)!
        const w = this.biomeWeightsAt(x, z, this._biomeScratch);
        const waterDatum = waterY > -900 ? waterY : 26;

        // 1. North Alpine Glacial Cirque & Jagged Peaks (up to 280m)
        const alpRidge = ridgedFbm2D(x, z, seed + 37, 0.00148, 2.25, 4);
        const alpMacro = fbm2D(x, z, seed + 101, 0.00088);
        const hAlpine = 34 + clamp(0.22 + 0.62 * alpRidge + 0.24 * alpMacro, 0, 1) * (cfg.maxRelief - 28);

        // 2. West Tepui Rainforest Mesas & Karst Pillars (flat-topped plateaus 45..220m)
        const junRidge = ridgedFbm2D(x, z, seed + 211, 0.00155, 1.95, 4);
        const junTerrace = smoothTerrace(clamp(0.35 + 0.65 * junRidge, 0, 1), 4, 0.64, 0.74);
        const hJungle = 34 + junTerrace * (cfg.maxRelief * 0.7);

        // 3. East Erg Sand Sea, Monument Buttes & Mirror Salt Playa
        const dunes = desertDuneField(x, z, seed + 409);
        const desMesa = smoothstep(0.62, 0.76, fbm2D(x, z, seed + 457, 0.001));
        let hDesert = lerp(32 + dunes * 58, 134 + smoothTerrace(dunes, 4, 0.88, 0.74) * 86, desMesa);
        const playaMask = this.saltPlayaMaskAt(x, z);
        if (playaMask > 0.001) {
          hDesert = lerp(hDesert, waterDatum + 6.5 + 0.12 * gradNoise2D(x * 0.008, z * 0.008, seed + 773), playaMask);
        }

        // 4. South Coral Atoll Turquoise Lagoon Shelf -> Deep Sapphire Ocean & Offshore Sea-Stacks
        const archSouthClear = smoothstep(65, 115, Math.hypot(x - 35, z - 340));
        const coastSlope = (1 - smoothstep(140, 320, z)) * archSouthClear;
        const coralShelf = smoothstep(230, 320, z) * (1 - smoothstep(395, 470, z)) * archSouthClear;
        const seaStack =
          smoothstep(0.75, 0.9, ridgedFbm2D(x, z, seed + 601, 0.0022, 2.3, 3)) *
          smoothstep(340, 540, z) *
          archSouthClear;
        const hOcean =
          cfg.baseAltitude +
          4 +
          coastSlope * 28 +
          coralShelf * 10.5 +
          seaStack * 148;

        // Blend all four biome elevations smoothly
        let h = w.alpine * hAlpine + w.jungle * hJungle + w.desert * hDesert + w.ocean * hOcean;

        // Flatten Eastern Salt Playa cleanly through the blend
        if (playaMask > 0.001) {
          h = lerp(h, waterDatum + 6.5, playaMask * 0.92);
        }

        // Keep central launch hub around (0, 120) and northern glacial vista corridor open overlooking all 4 quadrants
        const dHub = Math.hypot(x - cfg.safeCorridorCenterX, z - 120);
        const hubClear = smoothstep(75, 220, dHub);
        h = lerp(waterDatum + 14, h, hubClear);

        // Open northern glacial amphitheater vista corridor from central hub (0, 120) into the northern alpine tarn (z = -560)
        if (z < 120 && z > -640) {
          const vistaCenterX = -8 + (z - 120) * 0.05;
          const vistaHalfW = 142 + smoothstep(100, -460, z) * 38;
          const vistaDist = Math.abs(x - vistaCenterX);
          const vistaMask =
            (1 - smoothstep(vistaHalfW * 0.62, vistaHalfW, vistaDist)) *
            smoothstep(120, -60, z) *
            (1 - smoothstep(-490, -610, z));
          h = lerp(h, waterDatum + 12, vistaMask * 0.88);
        }

        // Carve the Grand Traverse River & Northern Glacial Tarn through Western Tepui Delta into Southern Ocean
        const riverMask = this.riverMaskAt(x, z);
        const riverBedY = waterDatum - 8.5 + 1.8 * fbm2D(x, z, seed + 907, 0.006);
        h = lerp(h, riverBedY, riverMask);
        h = this.applyWaterfallAlcoves(h, x, z);
        // Flat terrace seating gaia_solar_array_east (425, -185) across r=70m ring without touching gaia_playa_pad
        h = applyPoiCrownPads(cfg.biome, h, x, z, false);
        // The southern shelf falls away to a cross-current beyond the sea arch.
        h -= 19 * smoothstep(470, 610, z) * smoothstep(3, 6, waterDatum - h);

        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      case 'obsidian_caldera': {
        // Vulcan-79: Obsidian Caldera Rim, Columnar Basalt Crags, Crater Lake Moat &
        // Raised Central Volcanic Island Cone (peaking ~y=34m above waterY=16m so vent never submerges!)
        const lakeDatum = waterY > -900 ? waterY : 16;
        const { dCone, outerRimR, islandMask, lakeMask } = this.vulcanCalderaInfo(x, z);

        // Outer volcanic shield & jagged columnar basalt ridges rising outside caldera rim
        const primaryRidge = ridgedFbm2D(x, z, seed + 17, 0.00142, Math.max(2.3, ridgeSharp), 4);
        const crossRidge = ridgedFbm2D(x * 0.7 - z * 0.71, x * 0.71 + z * 0.7, seed + 97, 0.0019, 2.35, 3);
        const basaltDetail = fbm2D(x, z, seed + 241, 0.0046);
        const cragRaw = clamp(0.45 * primaryRidge + 0.35 * crossRidge + 0.2 * basaltDetail, 0, 1);
        const basaltTerrace = smoothTerrace(cragRaw, 5, Math.max(0.32, terracing), 0.72);

        // Caldera wall rises steeply from outerRimR to ~outerRimR + 145m, then slopes onto broad volcanic ash fields
        const rimBoost = Math.exp(-Math.pow((dCone - (outerRimR + 95)) / 135, 2)) * 0.36;
        const outerShieldFade = 1 - smoothstep(1100, 2600, dCone) * 0.28;
        const wallRise = smoothstep(outerRimR - 18, outerRimR + 78, dCone);
        // Parasitic volcanic cinder cones on distant shield for dramatic long-range flights
        const outerCones =
          smoothstep(0.72, 0.88, ridgedFbm2D(x, z, seed + 433, 0.00095, 2.1, 3)) *
          smoothstep(950, 1400, dCone) *
          88;

        let landH =
          lakeDatum +
          18 +
          wallRise * (0.28 + 0.72 * basaltTerrace + rimBoost) * (cfg.maxRelief - 38) * outerShieldFade +
          outerCones;

        // Open south spawn approach notch around (0, 320) overlooking the glowing moat & central cone
        const spawnClear = 1 - smoothstep(95, 260, Math.hypot(x, z - 320));
        landH = lerp(landH, lakeDatum + 72, spawnClear * 0.72);

        // Raised central volcanic island & vent cone at (10, -460):
        // crater rim peaks ~52m around r=48m, central steaming vent mound sits solidly at ~34.5m (> waterY=16m!)
        let coneH = lakeDatum - 8.5;
        if (dCone < 175) {
          const rimRing = Math.exp(-Math.pow((dCone - 50) / 28, 2));
          const skirtSlope = Math.pow(clamp(1 - dCone / 138, 0, 1), 1.35);
          const ventPlug = 1 - smoothstep(8, 34, dCone);
          const ribNoise = (basaltDetail - 0.5) * 6.5 * smoothstep(22, 65, dCone);
          coneH = lerp(lakeDatum - 8.5, lakeDatum + 26, skirtSlope) + rimRing * 18 + ribNoise;
          coneH = lerp(coneH, lakeDatum + 18.5, ventPlug);
        }

        // Diveable geothermal crater-lake moat trench (r in [165, 310] => bed <= 0.5m, depth >= 15.5m vs waterY=16m)
        // with deeper south hotspot around (10, -225) matching depths.ts VULCAN_MOAT_VENT.
        const trenchBand = smoothstep(140, 165, dCone) * (1 - smoothstep(310, 338, dCone));
        const trenchHotspot = Math.exp(-Math.pow(Math.hypot(x - 10, z + 225) / 85, 2));
        const moatBedY =
          lakeDatum - 8.5 - 10.5 * trenchBand - 3.0 * trenchHotspot + 1.8 * fbm2D(x, z, seed + 613, 0.006);
        let h = lerp(landH, moatBedY, lakeMask);
        h = lerp(h, coneH, islandMask);

        // Keep volcanic central vent mound safely raised & solid even against nearby noise
        if (dCone < 32) {
          h = Math.max(h, lakeDatum + 17.5);
        }

        // Localized volcanic bench crowns seating outer Vulcan POIs flat without cliff burial
        const outerVentNwPad = alpineGraniteSpur(x, z, -1420, -1380, -1, 210, lakeDatum, 124, 44, seed + 1019);
        if (outerVentNwPad.footMask > 0.001) {
          h = Math.max(h, outerVentNwPad.height);
          h = lerp(h, outerVentNwPad.height, outerVentNwPad.crownLock);
        }
        const outerSolarEPad = alpineGraniteSpur(x, z, 1560, -940, 1, 184, lakeDatum, 98, 28, seed + 1021);
        if (outerSolarEPad.footMask > 0.001) {
          h = Math.max(h, outerSolarEPad.height);
          h = lerp(h, outerSolarEPad.height, outerSolarEPad.crownLock);
        }
        // Flat rim crown seating vulcan_observatory_rim (-465, -640) cleanly inside the basalt rim crest
        h = applyFlatCrownPad(h, x, z, -465, -640, 260, 32, 88);

        h = this.applyWaterfallAlcoves(h, x, z);
        // Preserve full diveable moat trench depth even where outer-rim waterfall plunge pools (waterY - 5.5) overlap r <= 310
        if (trenchBand > 0.001 && lakeMask > 0.85) {
          h = Math.min(h, moatBedY);
        }
        h = applyPoiCrownPads(cfg.biome, h, x, z, false);
        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      case 'aurora_fjord': {
        // Borealis-9: Polar Twilight Deep Glacial Fjord, Steep Snow-Capped Cliffs &
        // Steep-Walled Flat-Topped Tabular Icebergs rising 20..36m above waterY=20m!
        const fjordWaterY = waterY > -900 ? waterY : 20;
        const spineX = this.riverCenterX(z);
        const halfW = this.borealisFjordHalfWidth(z);
        const shoreWarp = gradNoise2D(x * 0.0044, z * 0.0044, seed + 577) * 18;
        const effDist = Math.max(0, Math.abs(x - spineX) + shoreWarp);
        const fjordWaterMask = 1 - smoothstep(Math.max(30, halfW - 26), halfW + 16, effDist);

        // Glaciated fjord massif walls with stepped glacial benches & sharp horn crests
        const fjordRidge = ridgedFbm2D(x, z, seed + 41, 0.00145, Math.max(2.1, ridgeSharp), 4);
        const fjordMacro = fbm2D(x, z, seed + 127, 0.00086);
        const bench = smoothTerrace(clamp(0.32 + 0.56 * fjordRidge + 0.2 * fjordMacro, 0, 1), 4, terracing, 0.72);
        const cliffRise = smoothstep(halfW - 14, halfW + 96, effDist);
        const coastalLandH = fjordWaterY + 8 + cliffRise * bench * (cfg.maxRelief - 26);

        // Deep glacial fjord bed (y = 2..11m => 9..18m deep arctic water!)
        const fjordBedY = fjordWaterY - 14 + 4.5 * fbm2D(x, z, seed + 709, 0.0045);
        let h = lerp(coastalLandH, fjordBedY, fjordWaterMask);

        // Flat-topped steep-walled tabular icebergs rising cleanly 20..36m above waterY=20m (summit y=40..56m!)
        // Clear of spawn (0, 340), arch (riverCenterX(-320), -320), rival (30, -260) & central fjord sightline!
        const bergs: Array<[number, number, number, number, number, number]> = [
          // [cx, cz, rx, rz, heightAboveWaterM, seedOffset]
          [-135, -80, 42, 32, 26, 811],
          [145, -145, 46, 36, 32, 823],
          [-155, -520, 52, 38, 34, 839],
          [-145, -760, 48, 38, 28, 853],
          // Outer fjord bay & southern icy sea tabular bergs for long flights
          [-260, -1180, 66, 48, 36, 863],
          [240, -1420, 72, 52, 31, 877],
          [-380, -1980, 82, 56, 35, 887],
          [310, 760, 64, 46, 24, 907],
          [-340, 980, 74, 52, 29, 919],
          [190, 1480, 68, 48, 33, 929],
        ];
        for (let i = 0; i < bergs.length; i++) {
          const [bx, bz, rx, rz, topAboveM, sOff] = bergs[i];
          const bm = this.tabularIcebergMask(x, z, bx, bz, rx, rz, seed + sOff);
          if (bm > 0.001) {
            const deckRelief = (fbm2D(x, z, seed + sOff + 5, 0.015) - 0.5) * 1.2;
            const bergTopY = fjordWaterY + topAboveM + deckRelief;
            h = lerp(h, Math.max(h, bergTopY), bm);
          }
        }

        // Localized granite spur crown seating borealis_observatory_1 (-380, -420) flat without cliff burial
        const obsSpur = alpineGraniteSpur(x, z, -380, -420, -1, 182, fjordWaterY, 112, 32, seed + 977);
        if (obsSpur.footMask > 0.001) {
          h = Math.max(h, obsSpur.height);
          h = lerp(h, obsSpur.height, obsSpur.crownLock);
        }
        // Localized granite spur crown seating borealis_observatory_outer_e (1320, -1180) flat without cliff burial
        const obsOuterESpur = alpineGraniteSpur(x, z, 1320, -1180, 1, 198, fjordWaterY, 112, 32, seed + 1031);
        if (obsOuterESpur.footMask > 0.001) {
          h = Math.max(h, obsOuterESpur.height);
          h = lerp(h, obsOuterESpur.height, obsOuterESpur.crownLock);
        }

        h = this.applyWaterfallAlcoves(h, x, z);
        h = applyPoiCrownPads(cfg.biome, h, x, z, false);
        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      case 'orion_ridge': {
        // Orion-79: Twilight Fractured Slate/Quartz Ridges, Twin Gravity-Shear Cathedral Spires
        // framing Castor-79 & Pollux-79, and a Wide Sapphire Glacial Crater Tarn (waterY = 24m)!
        const tarnY = waterY > -900 ? waterY : 24;
        const spineX = this.riverCenterX(z);
        const halfW = this.orionTarnHalfWidth(z);
        const shoreWarp = gradNoise2D(x * 0.0062, z * 0.0062, seed + 733) * 14;
        const effDist = Math.max(0, Math.abs(x - spineX) + shoreWarp);
        const tarnMask = 1 - smoothstep(Math.max(28, halfW - 22), halfW + 14, effDist);

        // Rotated tectonic cleavage arêtes (~38° and ~-62°) for crisp fractured slate-quartz blades
        const f1x = x * 0.788 - z * 0.616;
        const f1z = x * 0.616 + z * 0.788;
        const f2x = x * 0.469 + z * 0.883;
        const f2z = -x * 0.883 + z * 0.469;
        const slateBladeA = ridgedFbm2D(f1x, f1z, seed + 29, 0.00158, Math.max(2.5, ridgeSharp), 4);
        const slateBladeB = ridgedFbm2D(f2x, f2z, seed + 163, 0.00192, 2.55, 4);
        const quartzFracture = ridgedFbm2D(x, z, seed + 277, 0.0038, 2.45, 3);
        const macroCrater = fbm2D(x, z, seed + 89, 0.00084);

        const rawSpire = clamp(
          0.44 * Math.pow(slateBladeA, 1.38) +
            0.36 * Math.pow(slateBladeB, 1.48) +
            0.20 * quartzFracture,
          0,
          1
        );
        // Light metamorphic slate stepping gives fractured tectonic facets unlike Aurelia's smooth horns
        const slateFacet = smoothTerrace(rawSpire, 5, terracing, 0.72);
        const hornSharp = Math.pow(clamp(slateBladeA * slateBladeB, 0, 1), 1.58) * 0.46;

        // Steep gravity-shear amphitheater wall rising cleanly outside the sapphire tarn
        const wallRise = Math.pow(smoothstep(halfW + 10, halfW + 220, effDist), 0.92);
        const rimBoost =
          Math.exp(-Math.pow((z + 420) / 560, 2)) *
          smoothstep(halfW + 130, halfW + 310, effDist) *
          0.26;
        const dryShelf = tarnY + 4.2;
        let mountainH =
          dryShelf +
          wallRise * (0.18 + 0.84 * slateFacet + hornSharp) * (0.76 + 0.34 * macroCrater + rimBoost) * (cfg.maxRelief - 52);

        // Keep Pollux-79's low-skimming orbit annulus (center (0,-420), r=545) well clear of ridges (> 95m clearance)
        // while letting fractured slate peaks soar dramatically to 320m+ just behind the moons!
        const dRoche = Math.hypot(x, z + 420);
        const moonSkimClear = 1 - smoothstep(540, 690, dRoche);
        if (moonSkimClear > 0.001) {
          mountainH = lerp(mountainH, Math.min(mountainH, 232), moonSkimClear * 0.95);
        }

        // Twin flanking fractured quartz cathedral spires towering behind Castor-79 & Pollux-79 (r ~ 770m)
        const addQuartzSpire = (sx: number, sz: number, radius: number, peakAboveM: number, sOff: number) => {
          const dx = x - sx;
          const dz = z - sz;
          const r = Math.hypot(dx, dz);
          if (r > radius * 1.35) return;
          const ang = Math.atan2(dz, dx);
          const facet = 1 + 0.14 * Math.cos(ang * 4.0 + sOff * 0.1);
          const rEff = r / (radius * facet);
          if (rEff >= 1.0) return;
          const bladeProfile = Math.pow(1 - rEff, 1.42);
          const crag = (ridgedFbm2D(x, z, seed + sOff, 0.011, 2.3, 3) - 0.35) * 26 * smoothstep(0.12, 0.55, rEff);
          const spireY = tarnY + 14 + peakAboveM * bladeProfile + crag;
          mountainH = Math.max(mountainH, spireY);
        };
        addQuartzSpire(-765, -445, 195, 312, 601);
        addQuartzSpire(775, -395, 200, 322, 617);

        // Localized slate-quartz spur crowns seating orion_observatory_e (445, -720) & orion_solar_w (-445, -180)
        const obsEastSpur = alpineGraniteSpur(x, z, 445, -720, 1, 202, tarnY, 116, 33, seed + 983);
        if (obsEastSpur.footMask > 0.001) {
          mountainH = Math.max(mountainH, obsEastSpur.height);
          mountainH = lerp(mountainH, obsEastSpur.height, obsEastSpur.crownLock);
        }
        const solarWestSpur = alpineGraniteSpur(x, z, -445, -180, -1, 135, tarnY, 120, 40, seed + 991);
        if (solarWestSpur.footMask > 0.001) {
          mountainH = Math.max(mountainH, solarWestSpur.height);
          mountainH = lerp(mountainH, solarWestSpur.height, solarWestSpur.crownLock);
        }
        // Wide crown pad seating orion_solar_outer_n (380, -1620) across its full 54m-span heliostat ring
        const solarOuterNSpur = alpineGraniteSpur(x, z, 380, -1620, 1, 122, tarnY, 124, 42, seed + 997);
        if (solarOuterNSpur.footMask > 0.001) {
          mountainH = Math.max(mountainH, solarOuterNSpur.height);
          mountainH = lerp(mountainH, solarOuterNSpur.height, solarOuterNSpur.crownLock);
        }

        // Clean glacial crater tarn bed (y = 10..16m => 8..14m crisp sapphire water depth)
        const tarnBedY = tarnY - 11.2 + 2.4 * fbm2D(x, z, seed + 751, 0.0052);
        let h = this.applyWaterfallAlcoves(lerp(mountainH, tarnBedY, tarnMask), x, z);
        h = applyPoiCrownPads(cfg.biome, h, x, z, false);
        return Number.isFinite(h) ? h : cfg.baseAltitude;
      }

      default:
        assertNever(cfg.biome, 'TerrainBiomeId');
    }
  }

  /**
   * Place evocative, terrain-snapped inner, mid-range, and outer-ring scenic landmark POIs per biome
   * along dramatic sightlines (<= 10 per biome, strictly clear of spawns, open horizons & Act 00 gates).
   */
  public placeLandmarksForBiome(): ScenicLandmarkDef[] {
    const cfg = this.config;
    if (cfg.maxRelief <= 0.001) {
      return [];
    }
    const waterY = this.waterHeightAt(0, 0);
    const snapSurfaceY = (x: number, z: number): number => {
      const gh = this.heightAt(x, z);
      return waterY > -900 ? Math.max(gh, waterY) : gh;
    };
    const snapGroundY = (x: number, z: number): number => this.heightAt(x, z);
    const all = this.buildLandmarksForBiome(waterY, snapSurfaceY, snapGroundY);
    return this.extended
      ? all
      : all.filter((lm) => Math.max(Math.abs(lm.pos.x), Math.abs(lm.pos.z + 250)) <= 1650);
  }

  private buildLandmarksForBiome(
    waterY: number,
    snapSurfaceY: (x: number, z: number) => number,
    snapGroundY: (x: number, z: number) => number
  ): ScenicLandmarkDef[] {
    const cfg = this.config;

    switch (cfg.biome) {
      case 'aurelia_mesa': {
        const obsX = this.riverCenterX(-385) + Math.round(this.aureliaLakeHalfWidth(-385) + 76);
        const obsWestX = this.riverCenterX(-680) - Math.round(this.aureliaLakeHalfWidth(-680) + 74);
        const arch1X = this.riverCenterX(-415) - 18;
        const arch2X = this.riverCenterX(-770) + 32;
        const outerArchX = this.riverCenterX(-1780);
        return [
          {
            id: 'aurelia_ice_arch_1',
            kind: 'ice_arch',
            name: 'Aurelia Sky-Arch',
            poiTag: 'ARCH',
            pos: vec3(arch1X, snapSurfaceY(arch1X, -415), -415),
            yaw: 0.22,
            span: 135,
            height: 115,
          },
          {
            id: 'aurelia_observatory_1',
            kind: 'observatory_dome',
            name: 'East Cirque Dome',
            poiTag: 'OBS',
            pos: vec3(obsX, snapGroundY(obsX, -385), -385),
            yaw: -1.15,
            span: 52,
            height: 61,
          },
          {
            id: 'aurelia_ice_arch_2',
            kind: 'ice_arch',
            name: 'Glacier Gate Arch',
            poiTag: 'ARCH',
            pos: vec3(arch2X, snapSurfaceY(arch2X, -770), -770),
            yaw: -0.32,
            span: 126,
            height: 106,
          },
          {
            id: 'aurelia_observatory_2',
            kind: 'observatory_dome',
            name: 'West Ridge Dome',
            poiTag: 'OBS',
            pos: vec3(obsWestX, snapGroundY(obsWestX, -680), -680),
            yaw: 0.95,
            span: 42,
            height: 48,
          },
          // Outer / mid-range long-flight POIs (1100..4000 m range)
          {
            id: 'aurelia_ice_arch_outer_n',
            kind: 'ice_arch',
            name: 'North Saddle Arch',
            poiTag: 'ARCH',
            pos: vec3(outerArchX, snapSurfaceY(outerArchX, -1780), -1780),
            yaw: 0.12,
            span: 148,
            height: 122,
          },
          {
            id: 'aurelia_observatory_outer_e',
            kind: 'observatory_dome',
            name: 'Zenith Outpost',
            poiTag: 'OBS',
            pos: vec3(1580, snapGroundY(1580, -1120), -1120),
            yaw: -0.78,
            span: 48,
            height: 58,
          },
          {
            id: 'aurelia_solar_outer_w',
            kind: 'solar_array',
            name: 'Solstice Collector',
            poiTag: 'SOLAR',
            pos: vec3(-1420, snapGroundY(-1420, -680), -680),
            yaw: 0.54,
            span: 50,
            height: 82,
          },
          {
            id: 'aurelia_ice_arch_outer_nw',
            kind: 'ice_arch',
            name: 'Castor Pass Arch',
            poiTag: 'ARCH',
            pos: vec3(-2450, snapSurfaceY(-2450, -3100), -3100),
            yaw: 0.48,
            span: 156,
            height: 128,
          },
          {
            id: 'aurelia_observatory_outer_s',
            kind: 'observatory_dome',
            name: 'Perigee Beacon',
            poiTag: 'OBS',
            pos: vec3(1980, snapGroundY(1980, 2650), 2650),
            yaw: -2.4,
            span: 50,
            height: 60,
          },
        ];
      }

      case 'calypso_canyon': {
        const br1X = this.riverCenterX(-185) + 12;
        const br2X = this.riverCenterX(-515) - 18;
        const tepuiObsX = this.riverCenterX(-350) - 210;
        const outerBrX = this.riverCenterX(-1650);
        return [
          {
            id: 'calypso_karst_bridge_1',
            kind: 'karst_bridge',
            name: 'Emerald Span',
            poiTag: 'BRIDGE',
            pos: vec3(br1X, snapSurfaceY(br1X, -185), -185),
            yaw: 0.18,
            span: 132,
            height: 96,
          },
          {
            id: 'calypso_karst_bridge_2',
            kind: 'karst_bridge',
            name: 'Cenote Vault',
            poiTag: 'BRIDGE',
            pos: vec3(br2X, snapSurfaceY(br2X, -515), -515),
            yaw: -0.26,
            span: 142,
            height: 108,
          },
          {
            id: 'calypso_tepui_observatory',
            kind: 'observatory_dome',
            name: 'Roraima Dome',
            poiTag: 'OBS',
            pos: vec3(tepuiObsX, snapGroundY(tepuiObsX, -350), -350),
            yaw: 0.85,
            span: 45,
            height: 55,
          },
          // Outer / mid-range long-flight POIs
          {
            id: 'calypso_karst_bridge_outer_n',
            kind: 'karst_bridge',
            name: 'Monsoon Causeway',
            poiTag: 'BRIDGE',
            pos: vec3(outerBrX, snapSurfaceY(outerBrX, -1650), -1650),
            yaw: -0.15,
            span: 146,
            height: 112,
          },
          {
            id: 'calypso_observatory_outer_e',
            kind: 'observatory_dome',
            name: 'Canopy Relay',
            poiTag: 'OBS',
            pos: vec3(1340, snapGroundY(1340, -820), -820),
            yaw: -0.92,
            span: 48,
            height: 56,
          },
          {
            id: 'calypso_volcano_vent_outer_w',
            kind: 'volcano_vent',
            name: 'West Tepui Fumarole',
            poiTag: 'VENT',
            pos: vec3(-1420, snapGroundY(-1420, -1180), -1180),
            yaw: 0.25,
            span: 60,
            height: 46,
          },
          {
            id: 'calypso_solar_outer_se',
            kind: 'solar_array',
            name: 'Delta Helio-Tower',
            poiTag: 'SOLAR',
            pos: vec3(2420, snapGroundY(2420, 1850), 1850),
            yaw: -0.74,
            span: 52,
            height: 84,
          },
          {
            id: 'calypso_karst_bridge_outer_nw',
            kind: 'karst_bridge',
            name: 'Cloud-Forest Arch',
            poiTag: 'BRIDGE',
            pos: vec3(-2850, snapSurfaceY(-2850, -2750), -2750),
            yaw: 0.62,
            span: 152,
            height: 118,
          },
        ];
      }

      case 'saturnia_spires': {
        const seaY = waterY > -900 ? waterY : 42;
        return [
          {
            id: 'pelagia_sea_arch_1',
            kind: 'sea_arch',
            name: 'East Coral Arch',
            poiTag: 'ARCH',
            pos: vec3(185, seaY, -195),
            yaw: 0.45,
            span: 115,
            height: 78,
          },
          {
            id: 'pelagia_sea_arch_2',
            kind: 'sea_arch',
            name: 'Lagoon Mirror Arch',
            poiTag: 'ARCH',
            pos: vec3(-135, seaY, -245),
            yaw: -0.36,
            span: 120,
            height: 80,
          },
          {
            id: 'pelagia_volcano_vent_1',
            kind: 'volcano_vent',
            name: 'Pelagia Caldera',
            poiTag: 'VENT',
            pos: vec3(-265, snapGroundY(-265, -520), -520),
            yaw: 0,
            span: 58,
            height: 44,
          },
          {
            id: 'pelagia_ocean_rig_1',
            kind: 'ocean_rig',
            name: 'Atoll Platform 54',
            poiTag: 'RIG',
            pos: vec3(140, snapSurfaceY(140, -35), -35),
            yaw: -0.4,
            span: 44,
            height: 68,
          },
          // Outer ocean POIs placed strictly outside E/NE open horizon corridor (az +20°..+80°)
          {
            id: 'pelagia_sea_arch_outer_nw',
            kind: 'sea_arch',
            name: 'Stormbreak Arch',
            poiTag: 'ARCH',
            pos: vec3(-1320, seaY, -1160),
            yaw: 0.52,
            span: 136,
            height: 92,
          },
          {
            id: 'pelagia_ocean_rig_outer_se',
            kind: 'ocean_rig',
            name: 'Tradewind Station',
            poiTag: 'RIG',
            pos: vec3(1180, snapSurfaceY(1180, 1340), 1340),
            yaw: -0.64,
            span: 48,
            height: 72,
          },
          {
            id: 'pelagia_ocean_rig_outer_w',
            kind: 'ocean_rig',
            name: 'West Reef Rig',
            poiTag: 'RIG',
            pos: vec3(-1380, snapSurfaceY(-1380, 680), 680),
            yaw: 0.28,
            span: 46,
            height: 70,
          },
          {
            id: 'pelagia_sea_arch_outer_sw',
            kind: 'sea_arch',
            name: 'Trenchbreak Arch',
            poiTag: 'ARCH',
            pos: vec3(-2680, seaY, 2240),
            yaw: -0.44,
            span: 148,
            height: 98,
          },
          {
            id: 'pelagia_ocean_rig_outer_far_s',
            kind: 'ocean_rig',
            name: 'Pelagic Array 79',
            poiTag: 'RIG',
            pos: vec3(420, snapSurfaceY(420, 3450), 3450),
            yaw: 0.12,
            span: 52,
            height: 76,
          },
        ];
      }

      case 'hyperion_trench': {
        return [
          {
            id: 'sahara_desert_arch_1',
            kind: 'desert_arch',
            name: 'East Erg Arch',
            poiTag: 'ARCH',
            pos: vec3(145, snapGroundY(145, -150), -150),
            yaw: 0.38,
            span: 120,
            height: 92,
          },
          {
            id: 'sahara_desert_arch_2',
            kind: 'desert_arch',
            name: 'Oasis Gateway',
            poiTag: 'ARCH',
            pos: vec3(-220, snapGroundY(-220, -185), -185),
            yaw: -0.46,
            span: 124,
            height: 96,
          },
          {
            id: 'sahara_solar_array_1',
            kind: 'solar_array',
            name: 'Playa Helios Tower',
            poiTag: 'SOLAR',
            pos: vec3(325, snapGroundY(325, -235), -235),
            yaw: -0.62,
            span: 48,
            height: 86,
          },
          {
            id: 'sahara_butte_observatory',
            kind: 'observatory_dome',
            name: 'Hyperion Mesa Dome',
            poiTag: 'OBS',
            pos: vec3(280, snapGroundY(280, -610), -610),
            yaw: 1.15,
            span: 48,
            height: 55,
          },
          // Outer desert erg long-flight POIs
          {
            id: 'sahara_desert_arch_outer_n',
            kind: 'desert_arch',
            name: 'North Dune Span',
            poiTag: 'ARCH',
            pos: vec3(-420, snapGroundY(-420, -1720), -1720),
            yaw: 0.28,
            span: 138,
            height: 108,
          },
          {
            id: 'sahara_solar_outer_e',
            kind: 'solar_array',
            name: 'Mirage Relay East',
            poiTag: 'SOLAR',
            pos: vec3(1680, snapGroundY(1680, -820), -820),
            yaw: -0.85,
            span: 52,
            height: 88,
          },
          {
            id: 'sahara_observatory_outer_sw',
            kind: 'observatory_dome',
            name: 'Starlight Butte',
            poiTag: 'OBS',
            pos: vec3(-1460, snapGroundY(-1460, 960), 960),
            yaw: 0.65,
            span: 48,
            height: 56,
          },
          {
            id: 'sahara_desert_arch_outer_se',
            kind: 'desert_arch',
            name: 'Sirocco Vault',
            poiTag: 'ARCH',
            pos: vec3(2780, snapGroundY(2780, 2150), 2150),
            yaw: -0.52,
            span: 148,
            height: 114,
          },
          {
            id: 'sahara_solar_outer_nw',
            kind: 'solar_array',
            name: 'Chronos Sundial',
            poiTag: 'SOLAR',
            pos: vec3(-2920, snapGroundY(-2920, -2450), -2450),
            yaw: 0.72,
            span: 54,
            height: 92,
          },
        ];
      }

      case 'orrery_lab': {
        const seaY = waterY > -900 ? waterY : 26;
        const northArchX = this.riverCenterX(-490);
        const outerNorthArchX = this.riverCenterX(-1680);
        return [
          {
            id: 'gaia_ice_arch_north',
            kind: 'ice_arch',
            name: 'Alpine Cirque Arch',
            poiTag: 'ARCH',
            pos: vec3(northArchX, snapSurfaceY(northArchX, -490), -490),
            yaw: 0.14,
            span: 132,
            height: 112,
          },
          {
            id: 'gaia_karst_bridge_west',
            kind: 'karst_bridge',
            name: 'Tepui Jungle Span',
            poiTag: 'BRIDGE',
            pos: vec3(-220, snapSurfaceY(-220, -265), -265),
            yaw: 0.56,
            span: 128,
            height: 96,
          },
          {
            id: 'gaia_desert_arch_east',
            kind: 'desert_arch',
            name: 'Red-Erg Arch',
            poiTag: 'ARCH',
            pos: vec3(268, snapGroundY(268, -295), -295),
            yaw: -0.48,
            span: 122,
            height: 94,
          },
          {
            id: 'gaia_sea_arch_south',
            kind: 'sea_arch',
            name: 'Coral Atoll Arch',
            poiTag: 'ARCH',
            pos: vec3(35, seaY, 340),
            yaw: 0.18,
            span: 118,
            height: 80,
          },
          {
            id: 'gaia_solar_array_east',
            kind: 'solar_array',
            name: 'Salt-Pan Solar',
            poiTag: 'SOLAR',
            pos: vec3(425, snapGroundY(425, -185), -185),
            yaw: -0.65,
            span: 48,
            height: 82,
          },
          // Outer four-quadrant long-flight POIs
          {
            id: 'gaia_ice_arch_outer_n',
            kind: 'ice_arch',
            name: 'North Divide Arch',
            poiTag: 'ARCH',
            pos: vec3(outerNorthArchX, snapSurfaceY(outerNorthArchX, -1680), -1680),
            yaw: -0.1,
            span: 146,
            height: 118,
          },
          {
            id: 'gaia_ocean_rig_outer_s',
            kind: 'ocean_rig',
            name: 'South Reef Rig',
            poiTag: 'RIG',
            pos: vec3(-280, snapSurfaceY(-280, 1950), 1950),
            yaw: 0.42,
            span: 48,
            height: 70,
          },
          {
            id: 'gaia_observatory_outer_e',
            kind: 'observatory_dome',
            name: 'Meridian Dome',
            poiTag: 'OBS',
            pos: vec3(1740, snapGroundY(1740, -640), -640),
            yaw: -1.08,
            span: 48,
            height: 58,
          },
          {
            id: 'gaia_karst_bridge_outer_w',
            kind: 'karst_bridge',
            name: 'Western Canopy Gate',
            poiTag: 'BRIDGE',
            pos: vec3(-3180, snapSurfaceY(-3180, -460), -460),
            yaw: 0.34,
            span: 150,
            height: 116,
          },
          {
            id: 'gaia_solar_outer_se',
            kind: 'solar_array',
            name: 'Tradewind Collector',
            poiTag: 'SOLAR',
            pos: vec3(2480, snapGroundY(2480, -320), -320),
            yaw: -0.68,
            span: 54,
            height: 86,
          },
        ];
      }

      case 'obsidian_caldera': {
        return [
          {
            id: 'vulcan_caldera_vent',
            kind: 'volcano_vent',
            name: 'Central Obsidian Vent',
            poiTag: 'VENT',
            pos: vec3(10, snapGroundY(10, -460), -460),
            yaw: 0,
            span: 62,
            height: 48,
          },
          {
            id: 'vulcan_obsidian_arch_1',
            kind: 'desert_arch',
            name: 'Basalt Rift Arch',
            poiTag: 'ARCH',
            pos: vec3(365, snapGroundY(365, -20), -20),
            yaw: -0.58,
            span: 126,
            height: 98,
          },
          {
            id: 'vulcan_observatory_rim',
            kind: 'observatory_dome',
            name: 'Caldera Rim Station',
            poiTag: 'OBS',
            pos: vec3(-465, snapGroundY(-465, -640), -640),
            yaw: 0.88,
            span: 48,
            height: 56,
          },
          // Outer obsidian shield long-flight POIs
          {
            id: 'vulcan_outer_vent_nw',
            kind: 'volcano_vent',
            name: 'Pyre Parasite Cone',
            poiTag: 'VENT',
            pos: vec3(-1420, snapGroundY(-1420, -1380), -1380),
            yaw: 0.35,
            span: 68,
            height: 52,
          },
          {
            id: 'vulcan_outer_solar_e',
            kind: 'solar_array',
            name: 'Geothermal Array',
            poiTag: 'SOLAR',
            pos: vec3(1560, snapGroundY(1560, -940), -940),
            yaw: -0.72,
            span: 52,
            height: 84,
          },
          {
            id: 'vulcan_outer_arch_s',
            kind: 'desert_arch',
            name: 'South Lava Bridge',
            poiTag: 'ARCH',
            pos: vec3(480, snapGroundY(480, 1480), 1480),
            yaw: 0.22,
            span: 132,
            height: 102,
          },
          {
            id: 'vulcan_outer_vent_ne',
            kind: 'volcano_vent',
            name: 'Ashfall Fissure',
            poiTag: 'VENT',
            pos: vec3(2650, snapGroundY(2650, -2580), -2580),
            yaw: -0.45,
            span: 72,
            height: 54,
          },
          {
            id: 'vulcan_outer_obs_sw',
            kind: 'observatory_dome',
            name: 'Cinder Watch',
            poiTag: 'OBS',
            pos: vec3(-2720, snapGroundY(-2720, 1980), 1980),
            yaw: 0.94,
            span: 50,
            height: 58,
          },
        ];
      }

      case 'aurora_fjord': {
        const arch1X = this.riverCenterX(-320);
        const outerArchX = this.riverCenterX(-1640);
        const rig1X = this.riverCenterX(-820);
        return [
          {
            id: 'borealis_ice_arch_1',
            kind: 'ice_arch',
            name: 'Aurora Sky-Arch',
            poiTag: 'ARCH',
            pos: vec3(arch1X, snapSurfaceY(arch1X, -320), -320),
            yaw: 0.16,
            span: 142,
            height: 112,
          },
          {
            id: 'borealis_observatory_1',
            kind: 'observatory_dome',
            name: 'Fjord Cliff Dome',
            poiTag: 'OBS',
            pos: vec3(-380, snapGroundY(-380, -420), -420),
            yaw: 0.92,
            span: 46,
            height: 56,
          },
          {
            id: 'borealis_ocean_rig_1',
            kind: 'ocean_rig',
            name: 'Ice-Sea Research Rig',
            poiTag: 'RIG',
            pos: vec3(rig1X, snapSurfaceY(rig1X, -820), -820),
            yaw: -0.35,
            span: 44,
            height: 64,
          },
          // Outer glacial bay & fjord rim long-flight POIs
          {
            id: 'borealis_ice_arch_outer_n',
            kind: 'ice_arch',
            name: 'Drift-Bay Arch',
            poiTag: 'ARCH',
            pos: vec3(outerArchX, snapSurfaceY(outerArchX, -1640), -1640),
            yaw: -0.14,
            span: 152,
            height: 120,
          },
          {
            id: 'borealis_observatory_outer_e',
            kind: 'observatory_dome',
            name: 'Polaris Station',
            poiTag: 'OBS',
            pos: vec3(1320, snapGroundY(1320, -1180), -1180),
            yaw: -0.82,
            span: 48,
            height: 58,
          },
          {
            id: 'borealis_solar_outer_s',
            kind: 'solar_array',
            name: 'Twilight Collector',
            poiTag: 'SOLAR',
            pos: vec3(-1180, snapGroundY(-1180, 1320), 1320),
            yaw: 0.48,
            span: 48,
            height: 78,
          },
          {
            id: 'borealis_ocean_rig_outer_nw',
            kind: 'ocean_rig',
            name: 'Glacia Buoy Station',
            poiTag: 'RIG',
            pos: vec3(-106, snapSurfaceY(-106, -3280), -3280),
            yaw: 0.36,
            span: 48,
            height: 70,
          },
          {
            id: 'borealis_ice_arch_outer_s',
            kind: 'ice_arch',
            name: 'Southern Flank Arch',
            poiTag: 'ARCH',
            pos: vec3(1680, snapSurfaceY(1680, 2740), 2740),
            yaw: -0.28,
            span: 150,
            height: 122,
          },
        ];
      }

      case 'orion_ridge': {
        const arch1X = this.riverCenterX(-510) + 18;
        const arch2X = this.riverCenterX(-1140) - 22;
        return [
          {
            id: 'orion_ice_arch_1',
            kind: 'ice_arch',
            name: 'Roche Spire Arch',
            poiTag: 'ARCH',
            pos: vec3(arch1X, snapSurfaceY(arch1X, -510), -510),
            yaw: -0.18,
            span: 144,
            height: 116,
          },
          {
            id: 'orion_solar_w',
            kind: 'solar_array',
            name: 'Castor Relay Array',
            poiTag: 'SOLAR',
            pos: vec3(-445, snapGroundY(-445, -180), -180),
            yaw: 0.72,
            span: 50,
            height: 78,
          },
          {
            id: 'orion_observatory_e',
            kind: 'observatory_dome',
            name: 'Pollux Watch Dome',
            poiTag: 'OBS',
            pos: vec3(445, snapGroundY(445, -720), -720),
            yaw: -0.96,
            span: 48,
            height: 58,
          },
          {
            id: 'orion_ice_arch_2',
            kind: 'ice_arch',
            name: 'Tidal Pass Arch',
            poiTag: 'ARCH',
            pos: vec3(arch2X, snapSurfaceY(arch2X, -1140), -1140),
            yaw: 0.24,
            span: 138,
            height: 112,
          },
          // Outer twilight slate massif long-flight POIs
          {
            id: 'orion_solar_outer_n',
            kind: 'solar_array',
            name: 'Perigee Collector',
            poiTag: 'SOLAR',
            pos: vec3(380, snapGroundY(380, -1620), -1620),
            yaw: -0.34,
            span: 54,
            height: 86,
          },
          {
            id: 'orion_observatory_outer_nw',
            kind: 'observatory_dome',
            name: 'Apogee Citadel',
            poiTag: 'OBS',
            pos: vec3(-1780, snapGroundY(-1780, -1480), -1480),
            yaw: 0.68,
            span: 52,
            height: 62,
          },
          {
            id: 'orion_ice_arch_outer_e',
            kind: 'ice_arch',
            name: 'Quartz Rift Arch',
            poiTag: 'ARCH',
            pos: vec3(1960, snapSurfaceY(1960, -520), -520),
            yaw: -0.52,
            span: 152,
            height: 124,
          },
          {
            id: 'orion_solar_outer_sw',
            kind: 'solar_array',
            name: 'Binary Tether Dish',
            poiTag: 'SOLAR',
            pos: vec3(-1640, snapGroundY(-1640, 1680), 1680),
            yaw: 0.44,
            span: 50,
            height: 82,
          },
          {
            id: 'orion_observatory_outer_s',
            kind: 'observatory_dome',
            name: 'Lagrange Beacon',
            poiTag: 'OBS',
            pos: vec3(1820, snapGroundY(1820, 2420), 2420),
            yaw: -1.18,
            span: 50,
            height: 60,
          },
        ];
      }

      default:
        assertNever(cfg.biome, 'TerrainBiomeId');
    }
  }

  /**
   * Auto-snap hero cliff waterfalls for the active biome onto sheer carved cliff alcoves
   * overlooking the lake, delta, oasis, or ocean lagoon so every cascading curtain sits cleanly
   * IN FRONT OF rock and NEVER floats in mid-air or gets buried inside a gentle slope.
   */
  public placeWaterfallsForBiome(): WaterfallDef[] {
    const cfg = this.config;
    const waterY = this.waterHeightAt(0, 0);
    if (cfg.maxRelief <= 0.001 || waterY <= -900) {
      return [];
    }

    if (this.heroAlcoves.length > 0) {
      return this.heroAlcoves.map((a) => {
        const groundY = this.heightAt(a.lipX, a.lipZ);
        // Nest topPos 1.2m into the sheer cliff lip rock so water emerges solidly from terrain
        const lipY = groundY - 1.2;
        const dropHeight = Math.max(35, lipY - waterY);
        return {
          id: a.id,
          topPos: vec3(a.lipX, lipY, a.lipZ),
          dropHeight,
          width: a.width,
          facingDir: vNorm(vec3(a.fx, 0, a.fz)),
          mistRadius: clamp(dropHeight * 0.88, 68, 128),
        };
      });
    }

    return [];
  }

  /**
   * Sample the 3D parabolic waterfall curtain arc against terrain elevation to verify
   * unobstructed front clearance (`clearanceY > 0` along the falling sheet) and plunge-pool entry.
   */
  public sampleWaterfallClearProfile(
    wf: WaterfallDef,
    steps = 10
  ): WaterfallClearProfileSample[] {
    const count = Math.max(2, Math.floor(steps));
    const drop = Math.max(8, wf.dropHeight);
    const fLen = Math.hypot(wf.facingDir.x, wf.facingDir.z) || 1;
    const fx = wf.facingDir.x / fLen;
    const fz = wf.facingDir.z / fLen;
    const forwardReach = Math.min(20, drop * 0.16);

    const out: WaterfallClearProfileSample[] = [];
    for (let i = 0; i <= count; i++) {
      const v = i / count;
      const arch = -3.0 * (1 - v) * (1 - v) + forwardReach * Math.sqrt(v);
      const cx = wf.topPos.x + fx * arch;
      const cz = wf.topPos.z + fz * arch;
      const cy = wf.topPos.y - v * drop;
      const terrainY = this.heightAt(cx, cz);
      out.push({
        v,
        curtainPos: vec3(cx, cy, cz),
        terrainY,
        clearanceY: cy - terrainY,
      });
    }
    return out;
  }

  /**
   * Accurate central-difference upward unit surface normal (-dh/dx, 1, -dh/dz).
   */
  public normalAt(x: number, z: number, out?: Vec3): Vec3 {
    if (this.config.maxRelief <= 0.001) {
      if (out) {
        out.x = 0;
        out.y = 1;
        out.z = 0;
        return out;
      }
      return vec3(0, 1, 0);
    }
    const eps = 2.0;
    const hL = this.heightAt(x - eps, z);
    const hR = this.heightAt(x + eps, z);
    const hD = this.heightAt(x, z - eps);
    const hU = this.heightAt(x, z + eps);
    const dhdx = (hR - hL) / (2 * eps);
    const dhdz = (hU - hD) / (2 * eps);
    const nx = -dhdx;
    const ny = 1;
    const nz = -dhdz;
    const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
    if (out) {
      out.x = nx * invLen;
      out.y = ny * invLen;
      out.z = nz * invLen;
      return out;
    }
    return vec3(nx * invLen, ny * invLen, nz * invLen);
  }

  /**
   * Full 120 Hz aerodynamic & hydrological terrain sample at craft world position `pos`.
   */
  public sample(pos: Vec3, wingspan = 12): TerrainSample {
    const x = pos.x;
    const z = pos.z;

    if (this.config.maxRelief <= 0.001) {
      const height = this.config.baseAltitude;
      const waterH = this.waterHeightAt(x, z);
      const waterDepth = waterH > -900 ? Math.max(0, waterH - height) : 0;
      const overWater = waterDepth > 0.05;
      const surfaceH = overWater ? waterH : height;
      const agl = pos.y - surfaceH;
      const groundEffectFactor = groundProximity(agl, wingspan);
      return {
        height,
        normal: vec3(0, 1, 0),
        slopeGradX: 0,
        slopeGradZ: 0,
        agl,
        venturiFactor: 0,
        groundEffectFactor,
        ridgeIntensity: 0,
        waterDepth,
        overWater,
        riverFactor: 0,
        saltPlayaFactor: 0,
        biomeMix: this.biomeWeightsAt(x, z),
      };
    }

    const eps = 2.0;
    const height = this.heightAt(x, z);
    const hL = this.heightAt(x - eps, z);
    const hR = this.heightAt(x + eps, z);
    const hD = this.heightAt(x, z - eps);
    const hU = this.heightAt(x, z + eps);

    const slopeGradX = (hR - hL) / (2 * eps);
    const slopeGradZ = (hU - hD) / (2 * eps);
    const normal = vNorm(vec3(-slopeGradX, 1, -slopeGradZ));

    const waterH = this.waterHeightAt(x, z);
    const waterDepth = waterH > -900 ? Math.max(0, waterH - height) : 0;
    const overWater = waterDepth > 0.05;
    const riverFactor = this.riverMaskAt(x, z);
    const surfaceH = overWater ? waterH : height;
    const agl = pos.y - surfaceH;

    // Wieselsberger ground-effect proximity metric (0..1) — works cleanly over both land & water!
    const groundEffectFactor = groundProximity(agl, wingspan);

    // Flanking canyon wall heights at ±75m (and ±135m for wide gorges) along X & Z axes
    const flankNear = 75;
    const flankWide = 135;
    const hLeftNear = this.heightAt(x - flankNear, z);
    const hRightNear = this.heightAt(x + flankNear, z);
    const hBackNear = this.heightAt(x, z - flankNear);
    const hFrontNear = this.heightAt(x, z + flankNear);

    const hLeftWall = Math.max(hLeftNear, this.heightAt(x - flankWide, z));
    const hRightWall = Math.max(hRightNear, this.heightAt(x + flankWide, z));
    const hBackWall = Math.max(hBackNear, this.heightAt(x, z - flankWide));
    const hFrontWall = Math.max(hFrontNear, this.heightAt(x, z + flankWide));

    const computeAxisVenturi = (wallA: number, wallB: number): number => {
      const minWall = Math.min(wallA, wallB);
      const wallRelief = minWall - height;
      if (wallRelief <= 12) return 0;
      const reliefStrength = smoothstep(12, 72, wallRelief);
      // Strongest when craft flies below or just near the canyon rim
      const submersion = clamp((minWall + 22 - pos.y) / 68, 0, 1);
      return reliefStrength * submersion;
    };

    const venturiX = computeAxisVenturi(hLeftWall, hRightWall);
    const venturiZ = computeAxisVenturi(hBackWall, hFrontWall);
    const venturiFactor = agl > -8 ? clamp(Math.max(venturiX, venturiZ), 0, 1) : 0;

    // Technical elevated ridge crest intensity (0..1)
    const elevNorm = clamp((height - this.config.baseAltitude) / Math.max(1, this.config.maxRelief), 0, 1);
    const slopeMag = Math.hypot(slopeGradX, slopeGradZ);
    const avgFlank = 0.25 * (hLeftNear + hRightNear + hBackNear + hFrontNear);
    const prominence = clamp((height - avgFlank) / Math.max(18, this.config.maxRelief * 0.32), 0, 1);
    const ridgeIntensity = clamp(
      elevNorm * (0.48 * smoothstep(0.12, 0.82, slopeMag) + 0.72 * prominence),
      0,
      1
    );

    return {
      height,
      normal,
      slopeGradX,
      slopeGradZ,
      agl,
      venturiFactor,
      groundEffectFactor,
      ridgeIntensity,
      waterDepth,
      overWater,
      riverFactor,
      saltPlayaFactor: this.saltPlayaMaskAt(x, z),
      biomeMix: this.biomeWeightsAt(x, z),
    };
  }

  /**
   * Sample upcoming terrain elevations ahead of the craft for the cockpit CRT terrain radar.
   * Returns an array of length `samples` containing RELATIVE elevations `(terrainHeight - pos.y)`
   * in meters (negative = safe clearance below craft; positive = terrain rising above craft altitude).
   */
  public sampleForwardProfile(
    pos: Vec3,
    forwardDir: Vec3,
    samples = 24,
    stepMeters = 35,
    submerged = false,
    waveTime?: number
  ): number[] {
    const count = Math.max(1, Math.floor(samples));
    const step = Math.max(1, stepMeters);
    const fxRaw = Number.isFinite(forwardDir.x) ? forwardDir.x : 0;
    const fzRaw = Number.isFinite(forwardDir.z) ? forwardDir.z : -1;
    const horizLen = Math.hypot(fxRaw, fzRaw);
    const dirX = horizLen > 1e-6 ? fxRaw / horizLen : 0;
    const dirZ = horizLen > 1e-6 ? fzRaw / horizLen : -1;

    const out = new Array<number>(count);
    const ocean = !submerged && waveTime !== undefined && this.config.maxRelief > .001 &&
      (this.config.biome === 'saturnia_spires' || this.config.biome === 'orrery_lab');
    let peaks = 0;
    for (let i = 0; i < count; i++) {
      const dist = (i + 1) * step;
      const sx = pos.x + dirX * dist;
      const sz = pos.z + dirZ * dist;
      const h = this.heightAt(sx, sz);
      const wl = this.waterHeightAt(sx, sz);
      const face = ocean ? coastalSurface(this, sx, sz, waveTime, h, wl)?.height ?? h : wl;
      const surface = !submerged && wl > -900 ? Math.max(h, face) : h;
      out[i] = surface - pos.y;
      if (i < 5 && out[i] > 2 && Math.max(h, wl) <= pos.y + 2) peaks |= 1 << i;
    }
    if (peaks) wavePeaks.set(out, peaks);
    return out;
  }
}
