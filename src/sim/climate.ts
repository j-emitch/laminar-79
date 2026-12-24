import { clamp, lerp, smoothstep, vNorm, vec3, type Vec3 } from './math';

export type WorldClimateId =
  | 'alpine_mountains'
  | 'tropical_jungle'
  | 'open_ocean'
  | 'arid_desert'
  | 'grand_traverse'
  | 'volcanic_caldera'
  | 'polar_aurora'
  | 'twilight_ridge';

export type ClimateTreeStyle =
  | 'alpine_pine'
  | 'tropical_jungle'
  | 'coastal_palm'
  | 'desert_rock'
  | 'mixed';

export interface WaterfallDef {
  id: string;
  topPos: Vec3;
  dropHeight: number;
  width: number;
  facingDir: Vec3;
  mistRadius: number;
}

export const CLOUD_WIND_VX = 5.2;
export const CLOUD_WIND_VZ = 2.4;
export const CLOUD_FIELD_SPAN = 3200;

export interface CloudCellDef {
  cx: number;
  cz: number;
  radiusX: number;
  radiusZ: number;
  heightY: number;
  thickness: number;
  density: number;
  stratum: 0 | 1 | 2; // 0 = cumulus, 1 = altocumulus, 2 = cirrus
}

export interface ClimateConfig {
  id: WorldClimateId;
  name: string;
  seaLevelTempC: number;
  lapseRateCPerKm: number;
  baseHumidity: number; // 0..1
  rainIntensity: number; // 0..1
  dustIntensity: number; // 0..1
  cloudBaseY: number;
  cloudTopY: number;
  cloudDensity: number; // 0..1 volumetric cumulus deck
  sunDir: Vec3; // Normalized directional sun vector
  sunColorHex: string;
  skyZenithHex: string;
  skyHorizonHex: string;
  hazeColorHex: string;
  hazeDensity?: number; // Atmospheric exponential fog/haze density (lower = razor-sharp peaks)
  groundBounceHex: string;
  waterDeepHex: string;
  waterShallowHex: string;
  waterLevel: number; // Meters Y — ocean & river surface datum; -999 if dry
  hasOcean: boolean;
  hasRiver: boolean;
  treeDensity: number; // 0..1
  treeStyle: ClimateTreeStyle;
  waterfalls: WaterfallDef[];
  auroraIntensity?: number; // 0..1 polar aurora curtain emission
  emberIntensity?: number; // 0..1 volcanic ember/ash sky scatter
  volcanicIntensity?: number; // 0..1 volcanic caldera geothermal activity
}

export interface ClimateSample {
  tempC: number;
  humidity: number;
  rainOnGlass: number; // 0..1
  mistOnGlass: number; // 0..1
  seaSprayOnGlass: number; // 0..1
  frostOnGlass: number; // 0..1 — builds up when tempC < -1°C & humid
  dustOnGlass: number; // 0..1
  inCloudFactor: number; // 0..1
  overWater: boolean;
  waterfallProximity: number; // 0..1
  waterfallOutflow: Vec3; // Real radial mist/downdraft airflow near plunging waterfalls (m/s)
  airDensityKgM3: number; // Ideal-gas + humidity + exponential pressure altitude model (kg/m^3)
}

const GAS_CONST_DRY_AIR = 287.058; // J / (kg * K)
const GAS_CONST_WATER_VAPOR = 461.495; // J / (kg * K)
const SEA_LEVEL_PRESSURE_PA = 101_325; // Pa
const STD_GRAVITY = 9.80665; // m / s^2

function cloneWaterfall(wf: WaterfallDef): WaterfallDef {
  return {
    id: wf.id,
    topPos: { ...wf.topPos },
    dropHeight: wf.dropHeight,
    width: wf.width,
    facingDir: vNorm(wf.facingDir),
    mistRadius: wf.mistRadius,
  };
}

function cloneClimateConfig(cfg: ClimateConfig): ClimateConfig {
  return {
    ...cfg,
    sunDir: vNorm(cfg.sunDir),
    waterfalls: cfg.waterfalls.map(cloneWaterfall),
  };
}

const CLIMATE_PRESETS: Record<WorldClimateId, ClimateConfig> = {
  alpine_mountains: {
    id: 'alpine_mountains',
    name: 'Aurelia-79 Glacial Amphitheater, Alpine Tarn & Ice Sky-Arch',
    seaLevelTempC: 8,
    lapseRateCPerKm: 6.5,
    baseHumidity: 0.56,
    rainIntensity: 0.14,
    dustIntensity: 0.0,
    cloudBaseY: 365,
    cloudTopY: 570,
    cloudDensity: 0.56,
    sunDir: vNorm(vec3(-0.56, 0.48, -0.67)),
    sunColorHex: '#fff2d6',
    skyZenithHex: '#1b4f9c',
    skyHorizonHex: '#b8d9ee',
    hazeColorHex: '#c2def0',
    hazeDensity: 0.000148,
    groundBounceHex: '#637887',
    waterDeepHex: '#0b4a68',
    waterShallowHex: '#38c8c5',
    waterLevel: 18,
    hasOcean: false,
    hasRiver: true,
    treeDensity: 0.72,
    treeStyle: 'alpine_pine',
    waterfalls: [
      {
        id: 'alpine_wf_1',
        topPos: vec3(-244.23, 130, -300),
        dropHeight: 112,
        width: 32,
        facingDir: vNorm(vec3(0.683, 0, 0.73)),
        mistRadius: 98.6,
      },
      {
        id: 'alpine_wf_2',
        topPos: vec3(330.8, 146, -520),
        dropHeight: 128,
        width: 36,
        facingDir: vNorm(vec3(-0.683, 0, 0.73)),
        mistRadius: 112.6,
      },
      {
        id: 'alpine_wf_3',
        topPos: vec3(-37.22, 138, -910),
        dropHeight: 120,
        width: 30,
        facingDir: vNorm(vec3(0.661, 0, 0.75)),
        mistRadius: 105.6,
      },
      {
        id: 'alpine_wf_4',
        topPos: vec3(281.15, 150, -885),
        dropHeight: 132,
        width: 32,
        facingDir: vNorm(vec3(-0.661, 0, 0.75)),
        mistRadius: 116.2,
      },
    ],
  },

  tropical_jungle: {
    id: 'tropical_jungle',
    name: 'Calypso-4 Flooded Rainforest Delta, Tepui Mesas & Karst Monoliths',
    seaLevelTempC: 29,
    lapseRateCPerKm: 6.0,
    baseHumidity: 0.84,
    rainIntensity: 0.56,
    dustIntensity: 0.0,
    cloudBaseY: 335,
    cloudTopY: 560,
    cloudDensity: 0.70,
    sunDir: vNorm(vec3(0.42, 0.72, -0.55)),
    sunColorHex: '#fff5dc',
    skyZenithHex: '#1e608f',
    skyHorizonHex: '#9ec7be',
    hazeColorHex: '#a8cfc6',
    hazeDensity: 0.000205,
    groundBounceHex: '#2b663a',
    waterDeepHex: '#09474a',
    waterShallowHex: '#22ba9d',
    waterLevel: 24,
    hasOcean: false,
    hasRiver: true,
    treeDensity: 0.96,
    treeStyle: 'tropical_jungle',
    waterfalls: [
      {
        id: 'jungle_wf_1',
        topPos: vec3(-88, 148, -215),
        dropHeight: 124,
        width: 36,
        facingDir: vNorm(vec3(0.68, 0, 0.733)),
        mistRadius: 109.1,
      },
      {
        id: 'jungle_wf_2',
        topPos: vec3(52, 162, -385),
        dropHeight: 138,
        width: 40,
        facingDir: vNorm(vec3(-0.68, 0, 0.733)),
        mistRadius: 121.4,
      },
      {
        id: 'jungle_wf_3',
        topPos: vec3(-284.1, 154, -615),
        dropHeight: 130,
        width: 34,
        facingDir: vNorm(vec3(0.683, 0, 0.73)),
        mistRadius: 114.4,
      },
      {
        id: 'jungle_wf_4',
        topPos: vec3(128, 144, 32),
        dropHeight: 120,
        width: 32,
        facingDir: vNorm(vec3(-0.68, 0, 0.733)),
        mistRadius: 105.6,
      },
    ],
  },

  open_ocean: {
    id: 'open_ocean',
    name: 'Pelagia-54 Endless Open Ocean, Bora-Bora Coral Atoll & Volcanic Sea-Arches',
    seaLevelTempC: 21,
    lapseRateCPerKm: 6.2,
    baseHumidity: 0.79,
    rainIntensity: 0.12,
    dustIntensity: 0.0,
    cloudBaseY: 360,
    cloudTopY: 565,
    cloudDensity: 0.42,
    sunDir: vNorm(vec3(-0.48, 0.58, -0.66)),
    sunColorHex: '#fff8e6',
    skyZenithHex: '#0d428c',
    skyHorizonHex: '#72bfe8',
    hazeColorHex: '#7ec4e8',
    hazeDensity: 0.000095,
    groundBounceHex: '#186382',
    waterDeepHex: '#032356',
    waterShallowHex: '#14e2d8',
    waterLevel: 42,
    hasOcean: true,
    hasRiver: false,
    treeDensity: 0.45,
    treeStyle: 'coastal_palm',
    waterfalls: [
      {
        id: 'ocean_wf_1',
        topPos: vec3(-285, 130, -385),
        dropHeight: 88,
        width: 26,
        facingDir: vNorm(vec3(0.62, 0, 0.785)),
        mistRadius: 77.4,
      },
      {
        id: 'ocean_wf_2',
        topPos: vec3(-318, 128, -275),
        dropHeight: 86,
        width: 26,
        facingDir: vNorm(vec3(0.68, 0, 0.733)),
        mistRadius: 75.7,
      },
      {
        id: 'ocean_wf_3',
        topPos: vec3(-85, 136, -715),
        dropHeight: 94,
        width: 26,
        facingDir: vNorm(vec3(0.34, 0, 0.94)),
        mistRadius: 82.7,
      },
    ],
  },

  arid_desert: {
    id: 'arid_desert',
    name: 'Sahara-Prime Great Erg Sand Sea, Monument Buttes, Salt Playa & Oasis',
    seaLevelTempC: 44,
    lapseRateCPerKm: 8.2,
    baseHumidity: 0.135,
    rainIntensity: 0.0,
    dustIntensity: 0.54,
    cloudBaseY: 620,
    cloudTopY: 790,
    cloudDensity: 0.16,
    sunDir: vNorm(vec3(0.54, 0.62, -0.57)),
    sunColorHex: '#ffe8b8',
    skyZenithHex: '#1e5694',
    skyHorizonHex: '#e4b982',
    hazeColorHex: '#ddb078',
    hazeDensity: 0.000185,
    groundBounceHex: '#c98448',
    waterDeepHex: '#0c5a5c',
    waterShallowHex: '#35c9a6',
    waterLevel: 14,
    hasOcean: false,
    hasRiver: true,
    treeDensity: 0.22,
    treeStyle: 'desert_rock',
    waterfalls: [
      {
        id: 'oasis_wf_1',
        topPos: vec3(-256, 110, -442),
        dropHeight: 96,
        width: 24,
        facingDir: vNorm(vec3(0.66, 0, 0.75)),
        mistRadius: 84.5,
      },
      {
        id: 'oasis_wf_2',
        topPos: vec3(-155, 118, -572),
        dropHeight: 104,
        width: 26,
        facingDir: vNorm(vec3(0.24, 0, 0.97)),
        mistRadius: 91.5,
      },
    ],
  },

  grand_traverse: {
    id: 'grand_traverse',
    name: 'Gaia-79 Grand Planetary Traverse — Four-Quadrant Sanctuary',
    seaLevelTempC: 18,
    lapseRateCPerKm: 6.5,
    baseHumidity: 0.62,
    rainIntensity: 0.20,
    dustIntensity: 0.14,
    cloudBaseY: 375,
    cloudTopY: 605,
    cloudDensity: 0.55,
    sunDir: vNorm(vec3(-0.52, 0.56, -0.64)),
    sunColorHex: '#fff4dc',
    skyZenithHex: '#185296',
    skyHorizonHex: '#abd3ea',
    hazeColorHex: '#bddbee',
    hazeDensity: 0.000168,
    groundBounceHex: '#597a5e',
    waterDeepHex: '#083a5e',
    waterShallowHex: '#24c7be',
    waterLevel: 26,
    hasOcean: true,
    hasRiver: true,
    treeDensity: 0.78,
    treeStyle: 'mixed',
    waterfalls: [
      {
        id: 'traverse_wf_1',
        topPos: vec3(-215, 136, -240),
        dropHeight: 110,
        width: 32,
        facingDir: vNorm(vec3(0.68, 0, 0.733)),
        mistRadius: 96.8,
      },
      {
        id: 'traverse_wf_2',
        topPos: vec3(76, 150, -420),
        dropHeight: 124,
        width: 34,
        facingDir: vNorm(vec3(-0.68, 0, 0.733)),
        mistRadius: 109.1,
      },
      {
        id: 'traverse_wf_3',
        topPos: vec3(-128, 158, -595),
        dropHeight: 132,
        width: 30,
        facingDir: vNorm(vec3(0.68, 0, 0.733)),
        mistRadius: 116.2,
      },
    ],
  },

  volcanic_caldera: {
    id: 'volcanic_caldera',
    name: 'Vulcan-79 Obsidian Caldera, Columnar Basalt Crags & Geothermal Magma Rift',
    seaLevelTempC: 52,
    lapseRateCPerKm: 8.6,
    baseHumidity: 0.15,
    rainIntensity: 0.0,
    dustIntensity: 0.56,
    cloudBaseY: 495,
    cloudTopY: 735,
    cloudDensity: 0.38,
    sunDir: vNorm(vec3(0.46, 0.34, -0.82)),
    sunColorHex: '#ff9a56',
    skyZenithHex: '#1a0c1e',
    skyHorizonHex: '#e06c38',
    hazeColorHex: '#96452c',
    hazeDensity: 0.000205,
    groundBounceHex: '#7a341f',
    waterDeepHex: '#2c100c',
    waterShallowHex: '#ff6e24',
    waterLevel: 16,
    hasOcean: false,
    hasRiver: true,
    treeDensity: 0.08,
    treeStyle: 'desert_rock',
    auroraIntensity: 0,
    emberIntensity: 0.88,
    volcanicIntensity: 1.0,
    waterfalls: [
      {
        id: 'vulcan_wf_1',
        topPos: vec3(-325, 118, -310),
        dropHeight: 102,
        width: 26,
        facingDir: vNorm(vec3(0.882, 0, -0.471)),
        mistRadius: 89.8,
      },
      {
        id: 'vulcan_wf_2',
        topPos: vec3(350, 126, -565),
        dropHeight: 110,
        width: 28,
        facingDir: vNorm(vec3(-0.921, 0, 0.39)),
        mistRadius: 96.8,
      },
    ],
  },

  polar_aurora: {
    id: 'polar_aurora',
    name: 'Borealis-9 Polar Twilight Aurora Fjord, Tabular Icebergs & Sea Ice',
    seaLevelTempC: -14,
    lapseRateCPerKm: 5.8,
    baseHumidity: 0.65,
    rainIntensity: 0.06,
    dustIntensity: 0.0,
    cloudBaseY: 465,
    cloudTopY: 685,
    cloudDensity: 0.26,
    sunDir: vNorm(vec3(-0.62, 0.22, -0.75)),
    sunColorHex: '#b8e0ff',
    skyZenithHex: '#060c24',
    skyHorizonHex: '#2e587a',
    hazeColorHex: '#21405e',
    hazeDensity: 0.000148,
    groundBounceHex: '#466a88',
    waterDeepHex: '#061c38',
    waterShallowHex: '#2498b8',
    waterLevel: 20,
    hasOcean: true,
    hasRiver: true,
    treeDensity: 0.28,
    treeStyle: 'alpine_pine',
    auroraIntensity: 0.94,
    emberIntensity: 0,
    volcanicIntensity: 0,
    waterfalls: [
      {
        id: 'borealis_wf_1',
        topPos: vec3(-241.4, 128, -290),
        dropHeight: 108,
        width: 28,
        facingDir: vNorm(vec3(0.76, 0, 0.65)),
        mistRadius: 95,
      },
      {
        id: 'borealis_wf_2',
        topPos: vec3(107.23, 134, -610),
        dropHeight: 114,
        width: 30,
        facingDir: vNorm(vec3(-0.742, 0, 0.67)),
        mistRadius: 100.3,
      },
    ],
  },

  twilight_ridge: {
    id: 'twilight_ridge',
    name: 'Orion-79 Twilight Fractured Slate Ridges, Sapphire Crater Tarn & Binary Moons',
    seaLevelTempC: -2,
    lapseRateCPerKm: 3.0,
    baseHumidity: 0.44,
    rainIntensity: 0.04,
    dustIntensity: 0.0,
    cloudBaseY: 440,
    cloudTopY: 650,
    cloudDensity: 0.28,
    sunDir: vNorm(vec3(0.58, 0.26, -0.77)),
    sunColorHex: '#d8e4ff',
    skyZenithHex: '#101b3d',
    skyHorizonHex: '#7890bc',
    hazeColorHex: '#586d99',
    hazeDensity: 0.000138,
    groundBounceHex: '#3c4c70',
    waterDeepHex: '#07244d',
    waterShallowHex: '#2f82bd',
    waterLevel: 24,
    hasOcean: false,
    hasRiver: true,
    treeDensity: 0.34,
    treeStyle: 'alpine_pine',
    auroraIntensity: 0.32,
    emberIntensity: 0,
    volcanicIntensity: 0,
    waterfalls: [
      {
        id: 'orion_wf_1',
        topPos: vec3(-348.78, 138, -340),
        dropHeight: 114,
        width: 30,
        facingDir: vNorm(vec3(0.76, 0, 0.65)),
        mistRadius: 100.3,
      },
      {
        id: 'orion_wf_2',
        topPos: vec3(267.83, 146, -540),
        dropHeight: 122,
        width: 32,
        facingDir: vNorm(vec3(-0.742, 0, 0.67)),
        mistRadius: 107.4,
      },
      {
        id: 'orion_wf_3',
        topPos: vec3(-382.46, 150, -840),
        dropHeight: 126,
        width: 28,
        facingDir: vNorm(vec3(0.724, 0, 0.69)),
        mistRadius: 110.9,
      },
    ],
  },
};

export const DEFAULT_CLIMATE_CONFIG: ClimateConfig = cloneClimateConfig(
  CLIMATE_PRESETS.alpine_mountains
);

/**
 * Return a fresh copy of the canonical living-world climate preset.
 */
export function getClimatePreset(id: WorldClimateId): ClimateConfig {
  return cloneClimateConfig(CLIMATE_PRESETS[id] ?? CLIMATE_PRESETS.alpine_mountains);
}

// Fast deterministic 3D lattice value noise in [0, 1] for volumetric cumulus puffs & rain cells.
function hash3(ix: number, iy: number, iz: number): number {
  let h =
    Math.imul(ix | 0, 374761393) +
    Math.imul(iy | 0, 668265263) +
    Math.imul(iz | 0, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function valueNoise3D(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const c000 = hash3(ix, iy, iz);
  const c100 = hash3(ix + 1, iy, iz);
  const c010 = hash3(ix, iy + 1, iz);
  const c110 = hash3(ix + 1, iy + 1, iz);
  const c001 = hash3(ix, iy, iz + 1);
  const c101 = hash3(ix + 1, iy, iz + 1);
  const c011 = hash3(ix, iy + 1, iz + 1);
  const c111 = hash3(ix + 1, iy + 1, iz + 1);

  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

/**
 * Compute moist-air density via ideal-gas law + Tetens vapor pressure + barometric scale height.
 */
function computeMoistAirDensity(altitudeY: number, tempC: number, humidity: number, seaLevelTempC: number): number {
  const h = Math.max(0, Number.isFinite(altitudeY) ? altitudeY : 0);
  const safeTempC = clamp(Number.isFinite(tempC) ? tempC : 15, -80, 75);
  const safeSeaTempC = clamp(Number.isFinite(seaLevelTempC) ? seaLevelTempC : 15, -50, 70);
  const rh = clamp(Number.isFinite(humidity) ? humidity : 0.5, 0, 1);

  const tK = safeTempC + 273.15;
  const tMeanK = 0.5 * (tK + (safeSeaTempC + 273.15));
  const scaleHeight = Math.max(4000, (GAS_CONST_DRY_AIR * tMeanK) / STD_GRAVITY);
  const pressurePa = SEA_LEVEL_PRESSURE_PA * Math.exp(-h / scaleHeight);

  // Tetens formula for saturation water-vapor pressure (Pa)
  const eSatPa = 610.94 * Math.exp((17.625 * safeTempC) / (safeTempC + 243.04));
  const pVapor = Math.min(pressurePa * 0.2, rh * eSatPa);
  const pDry = Math.max(100, pressurePa - pVapor);

  const rho = pDry / (GAS_CONST_DRY_AIR * tK) + pVapor / (GAS_CONST_WATER_VAPOR * tK);
  return clamp(Number.isFinite(rho) ? rho : 1.225, 0.05, 1.8);
}

const EMPTY_CLOUD_CELLS: readonly CloudCellDef[] = Object.freeze([]);
const SHARED_CLOUD_CELL_CACHE = new Map<string, readonly CloudCellDef[]>();

function hashClimateSeed(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministic single-source multi-strata volumetric cloud cells shared across:
 * 1) 3D volumetric cloud deck rendering (cumulus, altocumulus, cirrus),
 * 2) Ground/water/landmark projected cloud shadows,
 * 3) Flight physics `sampleCloudDensity` & convective cloud buoyancy.
 * Cached per climate configuration for zero per-frame allocations.
 */
export function getSharedCloudCells(climate: ClimateConfig): readonly CloudCellDef[] {
  if (!climate || climate.cloudDensity <= 0.001 || climate.cloudTopY <= climate.cloudBaseY + 1) {
    return EMPTY_CLOUD_CELLS;
  }

  const cacheKey = `${climate.id}_${Math.round(climate.cloudBaseY)}_${Math.round(climate.cloudTopY)}_${climate.cloudDensity.toFixed(3)}`;
  const cached = SHARED_CLOUD_CELL_CACHE.get(cacheKey);
  if (cached) {
    return cached;
  }

  let rng = (hashClimateSeed(climate.id) ^ 0x541979) >>> 0;
  const nextRand = (): number => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  const cov = clamp(climate.cloudDensity, 0, 1);
  const baseThickness = Math.max(40, climate.cloudTopY - climate.cloudBaseY);
  const halfSpan = CLOUD_FIELD_SPAN * 0.5;
  const cells: CloudCellDef[] = [];

  // Stratum 0: Primary convective cumulus / stratocumulus towers (first 24 are major shadow-casting cores)
  const gridN = 6;
  const cellStep = CLOUD_FIELD_SPAN / gridN;
  const primaryCount = Math.round(28 + cov * 32);

  for (let i = 0; i < primaryCount; i++) {
    let cx: number;
    let cz: number;
    if (i < gridN * gridN) {
      const gx = i % gridN;
      const gz = Math.floor(i / gridN);
      cx = -halfSpan + (gx + 0.18 + nextRand() * 0.64) * cellStep;
      cz = -halfSpan + (gz + 0.18 + nextRand() * 0.64) * cellStep;
    } else {
      cx = (nextRand() - 0.5) * CLOUD_FIELD_SPAN;
      cz = (nextRand() - 0.5) * CLOUD_FIELD_SPAN;
    }
    const isHeroCore = i < 24;
    const radiusX = (isHeroCore ? 175 + nextRand() * 95 : 135 + nextRand() * 85) * (0.82 + 0.32 * cov);
    const radiusZ = (isHeroCore ? 165 + nextRand() * 90 : 125 + nextRand() * 80) * (0.82 + 0.32 * cov);
    const thickness = baseThickness * (isHeroCore ? 0.78 + nextRand() * 0.24 : 0.62 + nextRand() * 0.28);
    const heightY = climate.cloudBaseY + thickness * 0.48 + nextRand() * baseThickness * 0.16;
    const density = clamp((isHeroCore ? 0.68 : 0.54) + cov * 0.32 + nextRand() * 0.14, 0.35, 1.0);

    cells.push({
      cx,
      cz,
      radiusX,
      radiusZ,
      heightY,
      thickness,
      density,
      stratum: 0,
    });
  }

  // Stratum 1: Mid-altitude altocumulus wave bands (~cloudBaseY + 240m)
  const altoCount = Math.round(14 + cov * 16);
  const altoBaseY = climate.cloudBaseY + 240;
  for (let i = 0; i < altoCount; i++) {
    const cx = (nextRand() - 0.5) * CLOUD_FIELD_SPAN;
    const cz = (nextRand() - 0.5) * CLOUD_FIELD_SPAN;
    const radiusX = 190 + nextRand() * 145;
    const radiusZ = 140 + nextRand() * 115;
    const thickness = 44 + nextRand() * 32;
    const heightY = altoBaseY + (nextRand() - 0.5) * 38;
    const density = clamp(0.34 + cov * 0.34 + nextRand() * 0.14, 0.22, 0.82);

    cells.push({
      cx,
      cz,
      radiusX,
      radiusZ,
      heightY,
      thickness,
      density,
      stratum: 1,
    });
  }

  // Stratum 2: High-altitude fibrous cirrus ice-crystal filaments (~cloudBaseY + 580m)
  const cirrusCount = Math.round(12 + cov * 12);
  const cirrusBaseY = climate.cloudBaseY + 580;
  for (let i = 0; i < cirrusCount; i++) {
    const cx = (nextRand() - 0.5) * CLOUD_FIELD_SPAN;
    const cz = (nextRand() - 0.5) * CLOUD_FIELD_SPAN;
    const radiusX = 260 + nextRand() * 210;
    const radiusZ = 95 + nextRand() * 90;
    const thickness = 24 + nextRand() * 22;
    const heightY = cirrusBaseY + (nextRand() - 0.5) * 44;
    const density = clamp(0.22 + cov * 0.26 + nextRand() * 0.12, 0.16, 0.64);

    cells.push({
      cx,
      cz,
      radiusX,
      radiusZ,
      heightY,
      thickness,
      density,
      stratum: 2,
    });
  }

  const frozen = Object.freeze(cells);
  SHARED_CLOUD_CELL_CACHE.set(cacheKey, frozen);
  return frozen;
}

/**
 * Evaluate smooth volumetric 3D cloud density in [0, 1] at world position `pos` and `simTime`
 * from the unified single-source cloud cells advected at `(+CLOUD_WIND_VX, +CLOUD_WIND_VZ)` m/s.
 */
export function sampleCloudDensity(pos: Vec3, simTime: number, climate: ClimateConfig): number {
  if (!climate || climate.cloudDensity <= 0.001 || climate.cloudTopY <= climate.cloudBaseY + 1) {
    return 0;
  }
  const y = pos.y;
  const minCloudY = climate.cloudBaseY - 28;
  const maxCloudY = Math.max(climate.cloudTopY + 32, climate.cloudBaseY + 640);
  if (y < minCloudY || y > maxCloudY) {
    return 0;
  }

  const cells = getSharedCloudCells(climate);
  if (cells.length === 0) return 0;

  const t = Number.isFinite(simTime) ? simTime : 0;
  const driftX = CLOUD_WIND_VX * t;
  const driftZ = CLOUD_WIND_VZ * t;
  const halfSpan = CLOUD_FIELD_SPAN * 0.5;
  const invSpan = 1 / CLOUD_FIELD_SPAN;

  // Evaluate coherent 3D cauliflower detail in the advected cloud rest frame (+5.2, +2.4 m/s)
  const restX = pos.x - driftX;
  const restZ = pos.z - driftZ;

  let maxCellDensity = 0;

  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const halfH = c.thickness * 0.58;
    const dy = y - c.heightY;
    if (Math.abs(dy) >= halfH) continue;

    // Wrapped offset from advected cell center (c.cx + driftX, c.cz + driftZ) in [-1600, +1600)
    const rawDx = pos.x - (c.cx + driftX);
    const dx = rawDx - CLOUD_FIELD_SPAN * Math.floor((rawDx + halfSpan) * invSpan);
    if (Math.abs(dx) >= c.radiusX) continue;

    const rawDz = pos.z - (c.cz + driftZ);
    const dz = rawDz - CLOUD_FIELD_SPAN * Math.floor((rawDz + halfSpan) * invSpan);
    if (Math.abs(dz) >= c.radiusZ) continue;

    const nx = dx / c.radiusX;
    const ny = dy / halfH;
    const nz = dz / c.radiusZ;
    // Flat-bottomed convective cumulus base, domed cauliflower top
    const vertShape = ny < 0 ? ny * 1.15 : ny * 0.92;
    const r2 = nx * nx + vertShape * vertShape + nz * nz;
    if (r2 >= 1.0) continue;

    const radialEnv = 1 - r2;
    const smoothCore = radialEnv * radialEnv * (3 - 2 * radialEnv);
    const cellDensity = c.density * (0.45 + 0.55 * smoothCore);
    if (cellDensity > maxCellDensity) {
      maxCellDensity = cellDensity;
    }
  }

  if (maxCellDensity <= 0.001) {
    return 0;
  }

  // Modulate cell envelope with fine 3D cauliflower billow in the advected rest frame
  const sx = restX * 0.0038;
  const sy = (y - climate.cloudBaseY) * 0.0072;
  const sz = restZ * 0.0038;
  const n1 = valueNoise3D(sx, sy, sz);
  const n2 = valueNoise3D(sx * 2.15 + 11.3, sy * 2.15 + 4.7, sz * 2.15 - 8.1);
  const billow = 0.68 * n1 + 0.32 * n2;

  return clamp(maxCellDensity * (0.72 + 0.48 * billow), 0, 1);
}

export class ClimateField {
  public config: ClimateConfig = cloneClimateConfig(CLIMATE_PRESETS.alpine_mountains);

  constructor(config?: Partial<ClimateConfig>) {
    this.reset(config);
  }

  /**
   * Reset climate field. If `config.id` is provided, loads that preset before applying overrides.
   */
  public reset(config?: Partial<ClimateConfig>): void {
    if (!config) {
      this.config = cloneClimateConfig(CLIMATE_PRESETS.alpine_mountains);
      return;
    }
    const base = config.id ? getClimatePreset(config.id) : cloneClimateConfig(this.config);
    this.config = {
      ...base,
      ...config,
      sunDir: vNorm(config.sunDir ?? base.sunDir),
      waterfalls: config.waterfalls
        ? config.waterfalls.map(cloneWaterfall)
        : base.waterfalls.map(cloneWaterfall),
    };
  }

  /**
   * Sample smooth volumetric 3D cumulus puff density in [0, 1] at world position `pos`.
   */
  public sampleCloudDensity(pos: Vec3, simTime: number, climateOverride?: ClimateConfig): number {
    return sampleCloudDensity(pos, simTime, climateOverride ?? this.config);
  }

  /**
   * Sample complete atmospheric climate state at world `pos`, `agl`, `overWater`, `simTime`,
   * and optional craft `airspeed` (m/s, used to scale sea-spray on glass cleanly).
   * Pure deterministic math, zero allocations beyond the returned sample object, 120Hz safe.
   */
  public sample(
    pos: Vec3,
    agl: number,
    overWater: boolean,
    simTime: number,
    airspeed?: number
  ): ClimateSample {
    const cfg = this.config;
    const px = Number.isFinite(pos.x) ? pos.x : 0;
    const py = Number.isFinite(pos.y) ? pos.y : 0;
    const pz = Number.isFinite(pos.z) ? pos.z : 0;
    const safeAgl = Number.isFinite(agl) ? agl : Math.max(0, py);
    const t = Number.isFinite(simTime) ? simTime : 0;
    const safePos = vec3(px, py, pz);

    // 1. Regional microclimate adjustments for Grand Traverse multi-biome world
    let regionalSeaTempC = cfg.seaLevelTempC;
    let regionalBaseHum = cfg.baseHumidity;
    let regionalRain = cfg.rainIntensity;
    let regionalDust = cfg.dustIntensity;

    if (cfg.id === 'grand_traverse') {
      const wAlpine = smoothstep(-120, -480, pz);
      const wOcean = smoothstep(80, 420, pz);
      const wJungle = smoothstep(40, -340, px) * (1 - smoothstep(260, 520, pz));
      const wDesert = smoothstep(60, 420, px) * (1 - smoothstep(260, 520, pz));
      const sumW = Math.max(0.001, wAlpine + wOcean + wJungle + wDesert);
      const nA = wAlpine / sumW;
      const nO = wOcean / sumW;
      const nJ = wJungle / sumW;
      const nD = wDesert / sumW;

      regionalSeaTempC = lerp(
        cfg.seaLevelTempC,
        nA * 6 + nJ * 29 + nD * 43 + nO * 21,
        clamp(sumW, 0, 1)
      );
      regionalBaseHum = lerp(
        cfg.baseHumidity,
        nA * 0.6 + nJ * 0.92 + nD * 0.16 + nO * 0.85,
        clamp(sumW, 0, 1)
      );
      regionalRain = lerp(
        cfg.rainIntensity,
        nA * 0.18 + nJ * 0.64 + nD * 0.0 + nO * 0.14,
        clamp(sumW, 0, 1)
      );
      regionalDust = lerp(
        cfg.dustIntensity,
        nA * 0.0 + nJ * 0.0 + nD * 0.58 + nO * 0.0,
        clamp(sumW, 0, 1)
      );
    }

    // 2. Volumetric cloud deck immersion
    const inCloudFactor = this.sampleCloudDensity(safePos, t);

    // 3. Waterfall proximity & physical plunging downdraft + radial plunge-pool mist outflow
    let waterfallProximity = 0;
    let outX = 0;
    let outY = 0;
    let outZ = 0;

    for (let i = 0; i < cfg.waterfalls.length; i++) {
      const wf = cfg.waterfalls[i];
      const drop = Math.max(8, wf.dropHeight);
      const bottomY = wf.topPos.y - drop;
      const mistR = Math.max(12, wf.mistRadius);

      // Quick bounding reject for 120 Hz speed
      if (
        Math.abs(px - wf.topPos.x) > mistR * 1.8 + wf.width ||
        Math.abs(pz - wf.topPos.z) > mistR * 1.8 + wf.width ||
        py > wf.topPos.y + mistR * 1.1 ||
        py < bottomY - mistR
      ) {
        continue;
      }

      // Normalize horizontal facing direction
      const fLen = Math.hypot(wf.facingDir.x, wf.facingDir.z);
      const fx = fLen > 1e-5 ? wf.facingDir.x / fLen : 1;
      const fz = fLen > 1e-5 ? wf.facingDir.z / fLen : 0;
      const perpX = -fz;
      const perpZ = fx;

      // Closest point along the parabolic falling water sheet
      const clampedY = clamp(py, bottomY, wf.topPos.y);
      const fallFrac = clamp((wf.topPos.y - clampedY) / drop, 0, 1);
      const forwardArc = Math.min(20, drop * 0.16) * Math.sqrt(fallFrac);

      const sheetCenterX = wf.topPos.x + fx * forwardArc;
      const sheetCenterZ = wf.topPos.z + fz * forwardArc;

      const relX = px - sheetCenterX;
      const relZ = pz - sheetCenterZ;
      const latProj = clamp(relX * perpX + relZ * perpZ, -wf.width * 0.5, wf.width * 0.5);
      const closestX = sheetCenterX + perpX * latProj;
      const closestZ = sheetCenterZ + perpZ * latProj;

      const dSheet = Math.hypot(px - closestX, py - clampedY, pz - closestZ);

      // Plunge pool mist boil centered slightly forward of the base
      const poolX = wf.topPos.x + fx * (Math.min(20, drop * 0.16) + 10);
      const poolZ = wf.topPos.z + fz * (Math.min(20, drop * 0.16) + 10);
      const poolY = bottomY + Math.min(22, drop * 0.2);
      const dPool = Math.hypot(px - poolX, (py - poolY) * 1.25, pz - poolZ);

      const effDist = Math.min(dSheet, dPool * 0.85);
      const prox = 1 - smoothstep(0, mistR, effDist);
      if (prox > waterfallProximity) {
        waterfallProximity = prox;
      }

      if (prox > 0.001) {
        const dropScale = clamp(Math.sqrt(drop / 75), 0.65, 1.5);

        // Entrained vertical downdraft close to the falling water curtain
        const curtainZone =
          (1 - smoothstep(0, mistR * 0.62, dSheet)) *
          smoothstep(bottomY - 8, bottomY + 18, py) *
          (1 - smoothstep(wf.topPos.y - 4, wf.topPos.y + 18, py));
        outY -= 6.8 * dropScale * curtainZone;

        // Radial plunge-pool outflow + mist curl near waterfall base
        const poolZone = 1 - smoothstep(0, mistR, dPool);
        if (poolZone > 0.001) {
          const rx = px - poolX;
          const rz = pz - poolZ;
          const rHoriz = Math.hypot(rx, rz);
          // Blend radial vector with forward facing direction so air blasts away from cliff face
          const dirX = rHoriz > 1e-4 ? lerp(fx, rx / rHoriz, 0.55) : fx;
          const dirZ = rHoriz > 1e-4 ? lerp(fz, rz / rHoriz, 0.55) : fz;
          const dNorm = Math.hypot(dirX, dirZ) || 1;
          const radialSpeed = 7.2 * dropScale * poolZone;
          outX += (dirX / dNorm) * radialSpeed;
          outZ += (dirZ / dNorm) * radialSpeed;
          // Outer mist roll curls mildly upward at the perimeter of the splash zone
          const rimUp = smoothstep(mistR * 0.25, mistR * 0.72, rHoriz) * poolZone;
          outY += 1.8 * dropScale * rimUp;
        }
      }
    }

    // Cap waterfall outflow magnitude cleanly for flight-dynamics stability
    const outMag = Math.hypot(outX, outY, outZ);
    if (outMag > 14) {
      const s = 14 / outMag;
      outX *= s;
      outY *= s;
      outZ *= s;
    }

    // 4. Local temperature (°C) via real altitude lapse rate + cloud/waterfall evaporative cooling
    const altKm = Math.max(0, py) / 1000;
    const tempC =
      regionalSeaTempC -
      cfg.lapseRateCPerKm * altKm -
      1.2 * inCloudFactor -
      1.6 * waterfallProximity;

    // 5. Local relative humidity (0..1)
    const waterSurfaceBoost = overWater ? (1 - smoothstep(0, 70, safeAgl)) * 0.16 : 0;
    const humidity = clamp(
      regionalBaseHum +
        waterSurfaceBoost +
        (1 - regionalBaseHum) * Math.max(inCloudFactor * 0.88, waterfallProximity * 0.92),
      0.04,
      1.0
    );

    // 6. Canopy glass environmental effects (0..1)
    // Spatial rain-cell modulation (rain falls inside and below clouds, clears above cloudTopY)
    const rainCellNoise = valueNoise3D((px + t * 8) * 0.0014, 0.5, (pz - t * 5) * 0.0014);
    const rainCellMod = 0.7 + 0.55 * rainCellNoise;
    const belowCloudTop = 1 - smoothstep(cfg.cloudTopY - 30, cfg.cloudTopY + 45, py);
    const rainOnGlass =
      regionalRain > 0.001
        ? clamp(regionalRain * rainCellMod * belowCloudTop * (1 + 0.25 * inCloudFactor), 0, 1)
        : 0;

    // Mist/condensation from clouds, waterfall spray, and saturated tropical air
    const humidFog = smoothstep(0.82, 0.99, humidity) * (1 - smoothstep(30, 190, safeAgl)) * 0.22;
    const mistOnGlass = clamp(
      Math.max(inCloudFactor * 0.85, waterfallProximity * 0.95) + humidFog,
      0,
      1
    );

    // Sea/river spray when skimming low over water (agl < 42m, concave onset so AGL 30-32m drives vivid >=0.48 spray!)
    const spraySpeedScale =
      airspeed !== undefined && Number.isFinite(airspeed)
        ? clamp(0.42 + 0.58 * smoothstep(14, 72, airspeed), 0.30, 1.0)
        : 1.0;
    const seaSprayOnGlass =
      overWater && safeAgl < 42
        ? clamp(Math.pow(smoothstep(42, 1.5, safeAgl), 0.54) * spraySpeedScale * (cfg.hasOcean ? 1.0 : 0.76), 0, 1)
        : 0;

    // Canopy frost builds up when tempC < -1°C & humid
    const frostOnGlass =
      tempC < -1.0
        ? clamp(
            smoothstep(-1.0, -7.5, tempC) *
              smoothstep(0.28, 0.82, humidity) *
              (0.6 + 0.4 * Math.max(inCloudFactor, waterfallProximity)),
            0,
            1
          )
        : 0;

    // Wind-blown desert dust near dry arid terrain (suppressed over water & rain)
    const dustAltFactor = 1 - smoothstep(35, 380, safeAgl);
    const dustGust = 0.72 + 0.45 * valueNoise3D((px + t * 14) * 0.002, py * 0.003, (pz + t * 6) * 0.002);
    const dustOnGlass =
      regionalDust > 0.001 && !overWater
        ? clamp(regionalDust * dustAltFactor * dustGust * (1 - rainOnGlass * 0.85), 0, 1)
        : 0;

    // 7. Realistic moist-air density (kg/m^3)
    const airDensityKgM3 = computeMoistAirDensity(py, tempC, humidity, regionalSeaTempC);

    return {
      tempC,
      humidity,
      rainOnGlass,
      mistOnGlass,
      seaSprayOnGlass,
      frostOnGlass,
      dustOnGlass,
      inCloudFactor,
      overWater,
      waterfallProximity,
      waterfallOutflow: vec3(outX, outY, outZ),
      airDensityKgM3,
    };
  }
}
