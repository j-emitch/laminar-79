/**
 * Pure-TypeScript solar occlusion ray-probe, radiative shade OAT offset, desert heat-haze
 * shimmer model, and Hangar Time-of-Day Lighting Presets (Item 5).
 *
 * Strictly zero Three.js / DOM / WebAudio imports, strictly zero-GC hot path,
 * full NaN / Infinity guards.
 */

import { clamp, smoothstep, vNorm, vec3, type Vec3 } from './math';
import type { TerrainField } from './terrain';
import type { ClimateConfig, ScenicLandmarkDef, ScenicLandmarkKind } from './types';

export type LightingTimePreset = 'golden_hour' | 'high_noon' | 'alpenglow';

export interface SolarOcclusionSample {
  directSunlight: number; // 0..1 direct solar irradiance reaching cockpit (0 = deep cliff/arch shade, 1 = full sun)
  terrainShadow: number; // 0..1 occlusion from mountains, canyon walls & tepuis
  landmarkShadow: number; // 0..1 occlusion from sky-arches, bridges, towers & spires
  shadeOatDropC: number; // 0..-2.8 °C radiative cooling inside deep terrain/arch shadow
  heatShimmer: number; // 0..1 Sahara-Prime convective heat-haze shimmer over sunlit desert floor
}

// 12 progressive ray-march distances along sunDir (meters) — fine near arches/cliffs, far for peaks
const SOLAR_MARCH_DISTANCES: readonly number[] = [
  14, 30, 52, 80, 118, 168, 232, 312, 412, 535, 680, 860,
];

export function createSolarOcclusionSample(): SolarOcclusionSample {
  return {
    directSunlight: 1,
    terrainShadow: 0,
    landmarkShadow: 0,
    shadeOatDropC: 0,
    heatShimmer: 0,
  };
}

export function nextLightingPreset(current: LightingTimePreset): LightingTimePreset {
  if (current === 'golden_hour') return 'high_noon';
  if (current === 'high_noon') return 'alpenglow';
  return 'golden_hour';
}

export function formatLightingPresetLabel(preset: LightingTimePreset): string {
  if (preset === 'high_noon') return 'HIGH NOON';
  if (preset === 'alpenglow') return 'ALPENGLOW';
  return 'GOLDEN HOUR';
}

/**
 * Applies a Time-of-Day lighting preset (`golden_hour`, `high_noon`, `alpenglow`) onto any
 * world's base `ClimateConfig`, preserving azimuth character while adjusting true solar elevation
 * and Rayleigh/Mie sky, sun, haze, and ground-bounce palettes consistently across sim & renderer.
 */
export function applyLightingPresetToClimate(
  base: ClimateConfig,
  preset: LightingTimePreset
): ClimateConfig {
  const bx = Number.isFinite(base.sunDir.x) ? base.sunDir.x : -0.56;
  const bz = Number.isFinite(base.sunDir.z) ? base.sunDir.z : -0.67;
  const hLen = Math.hypot(bx, bz);
  const hx = hLen > 1e-4 ? bx / hLen : -0.64;
  const hz = hLen > 1e-4 ? bz / hLen : -0.768;

  if (preset === 'high_noon') {
    const elevSin = 0.78; // ~51° high midday sun: bright open valleys, crisp overhead shadows
    const elevCos = Math.sqrt(1 - elevSin * elevSin);
    if (base.id === 'volcanic_caldera') {
      return {
        ...base,
        sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
        sunColorHex: '#ffb86c',
        skyZenithHex: '#2c0f1e',
        skyHorizonHex: '#ed6e36',
        hazeColorHex: '#a8442c',
        groundBounceHex: '#823420',
        emberIntensity: Math.max(base.emberIntensity ?? 0, 0.8),
        waterfalls: base.waterfalls,
      };
    }
    if (base.id === 'polar_aurora') {
      return {
        ...base,
        sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
        sunColorHex: '#d8f2ff',
        skyZenithHex: '#0a1a3e',
        skyHorizonHex: '#3f7ea2',
        hazeColorHex: '#2f5c80',
        groundBounceHex: '#5680a0',
        auroraIntensity: Math.max(base.auroraIntensity ?? 0, 0.72),
        waterfalls: base.waterfalls,
      };
    }
    if (base.id === 'twilight_ridge') {
      return {
        ...base,
        sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
        sunColorHex: '#e2ecff',
        skyZenithHex: '#182b5a',
        skyHorizonHex: '#92a8d2',
        hazeColorHex: '#6c82ac',
        groundBounceHex: '#4b5c82',
        auroraIntensity: Math.max(base.auroraIntensity ?? 0, 0.18),
        waterfalls: base.waterfalls,
      };
    }
    return {
      ...base,
      sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
      sunColorHex: base.id === 'arid_desert' ? '#fff7e6' : '#fffaf0',
      skyZenithHex: base.id === 'arid_desert' ? '#2c68b8' : '#1b58b4',
      skyHorizonHex: base.id === 'arid_desert' ? '#e8d8b8' : '#b8dcf6',
      hazeColorHex: base.id === 'arid_desert' ? '#e4cfa8' : '#c6def2',
      waterfalls: base.waterfalls,
    };
  }

  if (preset === 'alpenglow') {
    const elevSin = 0.175; // ~10° dramatic low alpine twilight: long cliff shadows & rose-gold peaks!
    const elevCos = Math.sqrt(1 - elevSin * elevSin);
    if (base.id === 'volcanic_caldera') {
      return {
        ...base,
        sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
        sunColorHex: '#ff522c',
        skyZenithHex: '#100510',
        skyHorizonHex: '#be2e1c',
        hazeColorHex: '#681e16',
        groundBounceHex: '#581912',
        emberIntensity: Math.max(base.emberIntensity ?? 0, 0.96),
        waterfalls: base.waterfalls,
      };
    }
    if (base.id === 'polar_aurora') {
      return {
        ...base,
        sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
        sunColorHex: '#8ec8fa',
        skyZenithHex: '#03081a',
        skyHorizonHex: '#1a4268',
        hazeColorHex: '#142c4a',
        groundBounceHex: '#304d68',
        auroraIntensity: Math.max(base.auroraIntensity ?? 0, 1.0),
        waterfalls: base.waterfalls,
      };
    }
    if (base.id === 'twilight_ridge') {
      return {
        ...base,
        sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
        sunColorHex: '#b8c8f8',
        skyZenithHex: '#09112b',
        skyHorizonHex: '#4f5e94',
        hazeColorHex: '#3b4a78',
        groundBounceHex: '#2c3758',
        auroraIntensity: Math.max(base.auroraIntensity ?? 0, 0.44),
        waterfalls: base.waterfalls,
      };
    }
    return {
      ...base,
      sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
      sunColorHex: '#ff9e68',
      skyZenithHex: '#18244a',
      skyHorizonHex: '#e68c74',
      hazeColorHex: '#c87e74',
      groundBounceHex: '#5a4452',
      waterfalls: base.waterfalls,
    };
  }

  // 'golden_hour': warm grazing ~22° sun (long dramatic canyon shadows & rich specular water/snow)
  const elevSin = 0.375;
  const elevCos = Math.sqrt(1 - elevSin * elevSin);
  if (base.id === 'volcanic_caldera') {
    return {
      ...base,
      sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
      sunColorHex: '#ff8e4c',
      skyZenithHex: '#1c0918',
      skyHorizonHex: '#e0542c',
      hazeColorHex: '#923624',
      groundBounceHex: '#74291a',
      emberIntensity: Math.max(base.emberIntensity ?? 0, 0.9),
      waterfalls: base.waterfalls,
    };
  }
  if (base.id === 'polar_aurora') {
    return {
      ...base,
      sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
      sunColorHex: '#b8e4ff',
      skyZenithHex: '#060d26',
      skyHorizonHex: '#29587e',
      hazeColorHex: '#1d3f5f',
      groundBounceHex: '#446a88',
      auroraIntensity: Math.max(base.auroraIntensity ?? 0, 0.92),
      waterfalls: base.waterfalls,
    };
  }
  if (base.id === 'twilight_ridge') {
    return {
      ...base,
      sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
      sunColorHex: '#d8e4ff',
      skyZenithHex: '#101b3d',
      skyHorizonHex: '#7890bc',
      hazeColorHex: '#586d99',
      groundBounceHex: '#3c4c70',
      auroraIntensity: Math.max(base.auroraIntensity ?? 0, 0.32),
      waterfalls: base.waterfalls,
    };
  }
  return {
    ...base,
    sunDir: vNorm(vec3(hx * elevCos, elevSin, hz * elevCos)),
    sunColorHex: base.id === 'arid_desert' ? '#ffd99a' : '#ffe2b0',
    skyZenithHex: base.id === 'arid_desert' ? '#295796' : '#214d94',
    skyHorizonHex: base.id === 'arid_desert' ? '#f0c48a' : '#e6c8a8',
    hazeColorHex: base.id === 'arid_desert' ? '#e2ba86' : '#d6c2ae',
    waterfalls: base.waterfalls,
  };
}

function isArchKind(kind: ScenicLandmarkKind): boolean {
  return (
    kind === 'ice_arch' ||
    kind === 'karst_bridge' ||
    kind === 'sea_arch' ||
    kind === 'desert_arch'
  );
}

/**
 * Analytic scalar ray-vs-landmark shadow test along ray P(t) = pos + t * sunDir (t > 0).
 * Tests arch crown slabs for arches/bridges and vertical cylinders for spires/towers.
 */
function evalLandmarkRayOcclusion(
  px: number,
  py: number,
  pz: number,
  sx: number,
  sy: number,
  sz: number,
  lm: ScenicLandmarkDef
): number {
  // Fast horizontal bounding cull (landmarks never cast shadows past ~450 m horizontally)
  const relX = lm.pos.x - px;
  const relZ = lm.pos.z - pz;
  const maxRange = Math.max(220, lm.height * 4.5 + lm.span);
  if (relX * relX + relZ * relZ > maxRange * maxRange) return 0;

  if (isArchKind(lm.kind)) {
    // Arch crown sits at y in [base + 0.78*H, base + 1.18*H]
    const crownBot = lm.pos.y + lm.height * 0.78;
    const crownTop = lm.pos.y + lm.height * 1.18;
    const crownMid = 0.5 * (crownBot + crownTop);
    if (py > crownTop + 4) return 0;

    // Intersect ray with mid-crown horizontal plane y = crownMid
    if (sy < 0.03) return 0;
    const t = (crownMid - py) / sy;
    if (t <= 0.5 || t > 480) return 0;

    const hitX = px + sx * t - lm.pos.x;
    const hitZ = pz + sz * t - lm.pos.z;
    // Rotate world offset into landmark-local frame (Three.js +Y yaw inverse: lx = x*cos - z*sin, lz = x*sin + z*cos)
    const cosY = Math.cos(lm.yaw);
    const sinY = Math.sin(lm.yaw);
    const lx = hitX * cosY - hitZ * sinY;
    const lz = hitX * sinY + hitZ * cosY;

    const halfSpan = Math.max(12, lm.span * 0.54);
    const halfThick = Math.max(10, lm.span * 0.24);
    const inSpan = 1 - smoothstep(halfSpan * 0.72, halfSpan * 1.12, Math.abs(lx));
    const inThick = 1 - smoothstep(halfThick * 0.65, halfThick * 1.15, Math.abs(lz));
    return clamp(inSpan * inThick * 0.92, 0, 0.92);
  }

  // Non-arch tall structures (lighthouse, temple spire, basalt tower, volcano flank)
  const topY = lm.pos.y + lm.height;
  if (py > topY + 6 || sy < 0.02) return 0;

  // Closest point of ray (in XZ) to landmark vertical axis
  const hLenSq = sx * sx + sz * sz;
  const tClosest = hLenSq > 1e-5 ? clamp((relX * sx + relZ * sz) / hLenSq, 0, 420) : 0;
  if (tClosest <= 0.5) return 0;

  const rayX = px + sx * tClosest;
  const rayY = py + sy * tClosest;
  const rayZ = pz + sz * tClosest;
  if (rayY > topY + 4 || rayY < lm.pos.y - 10) return 0;

  const distAxis = Math.hypot(rayX - lm.pos.x, rayZ - lm.pos.z);
  const rad = Math.max(8, lm.span * 0.42);
  return clamp((1 - smoothstep(rad * 0.7, rad * 1.15, distAxis)) * 0.88, 0, 0.88);
}

/**
 * Ray-marches from the craft cockpit along `sunDir` against `terrain` and `landmarks` to compute
 * real-time cliff/arch solar occlusion, radiative shade temperature drop, and desert heat-haze
 * shimmer strictly in place on `out` (zero heap allocations).
 */
export function sampleSolarOcclusion(
  out: SolarOcclusionSample,
  pos: Vec3,
  sunDir: Vec3,
  tempC: number,
  aglM: number,
  inCloudFactor: number,
  terrain?: TerrainField,
  landmarks?: readonly ScenicLandmarkDef[]
): SolarOcclusionSample {
  const px = Number.isFinite(pos.x) ? pos.x : 0;
  const py = Number.isFinite(pos.y) ? pos.y : 200;
  const pz = Number.isFinite(pos.z) ? pos.z : 0;

  const rawSx = Number.isFinite(sunDir.x) ? sunDir.x : -0.5;
  const rawSy = Number.isFinite(sunDir.y) ? sunDir.y : 0.5;
  const rawSz = Number.isFinite(sunDir.z) ? sunDir.z : -0.5;
  const sLen = Math.hypot(rawSx, rawSy, rawSz);
  const sx = sLen > 1e-5 ? rawSx / sLen : -0.5;
  const sy = sLen > 1e-5 ? rawSy / sLen : 0.7;
  const sz = sLen > 1e-5 ? rawSz / sLen : -0.5;

  const safeTemp = Number.isFinite(tempC) ? clamp(tempC, -80, 70) : 15;
  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 200;
  const safeCloud = Number.isFinite(inCloudFactor) ? clamp(inCloudFactor, 0, 1) : 0;

  // 1. Terrain ray-march toward sunDir
  let terrainShadow = 0;
  if (sy <= 0.01) {
    terrainShadow = 1;
  } else if (terrain && terrain.config.maxRelief > 1) {
    for (let i = 0; i < SOLAR_MARCH_DISTANCES.length; i++) {
      const dist = SOLAR_MARCH_DISTANCES[i];
      const rx = px + sx * dist;
      const ry = py + sy * dist;
      const rz = pz + sz * dist;
      // Early out once ray clears maximum possible terrain peak elevation
      if (ry > terrain.config.baseAltitude + terrain.config.maxRelief * 1.45 + 60) break;
      const groundH = terrain.heightAt(rx, rz);
      const excess = groundH - ry;
      if (excess > -6) {
        // Soft physical penumbra across ridge crest (-6 m .. +14 m)
        const occ = smoothstep(-6, 14, excess);
        if (occ > terrainShadow) terrainShadow = occ;
        if (terrainShadow >= 0.98) break;
      }
    }
  }

  // 2. Scenic Landmark occlusion (sky-arches, karst bridges, spires, towers)
  let landmarkShadow = 0;
  if (landmarks && landmarks.length > 0 && sy > 0.02) {
    for (let i = 0; i < landmarks.length; i++) {
      const occ = evalLandmarkRayOcclusion(px, py, pz, sx, sy, sz, landmarks[i]);
      if (occ > landmarkShadow) landmarkShadow = occ;
      if (landmarkShadow >= 0.92) break;
    }
  }

  const combinedShade = clamp(Math.max(terrainShadow, landmarkShadow), 0, 1);
  const directSunlight = clamp((1 - combinedShade * 0.92) * (1 - safeCloud * 0.72), 0, 1);

  // Subtle radiative cooling inside deep canyon/arch shadow (-2.6 °C max; +0 when unshaded)
  const shadeOatDropC = combinedShade > 0 ? -2.6 * combinedShade : 0;

  // Convective desert heat-haze shimmer over sun-baked low-altitude sand/playa (> 30°C & sunlit)
  const tempDrive = smoothstep(30.0, 41.0, safeTemp);
  const aglDrive = 1 - smoothstep(14, 115, safeAgl);
  const sunDrive = smoothstep(0.35, 0.85, directSunlight);
  const heatShimmer = clamp(tempDrive * aglDrive * sunDrive, 0, 1);

  out.directSunlight = directSunlight;
  out.terrainShadow = terrainShadow;
  out.landmarkShadow = landmarkShadow;
  out.shadeOatDropC = shadeOatDropC;
  out.heatShimmer = heatShimmer;
  return out;
}
