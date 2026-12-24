/**
 * Pure-TypeScript mesoscale atmospheric dynamics module (Item 3):
 *  1. Orographic ridge lift, leeward mountain-wave sink (katabatic / Scorer wave), and
 *     trapped lee-side hydraulic rotor turbulence where grad(h) · W < 0.
 *  2. Physical wind-bent waterfall deflection from fall time t_f = sqrt(2H / g) and crosswind drag,
 *     strictly constrained never to deflect water backward into the cliff face.
 *  3. Deterministic lenticular cap-cloud anchors over prominent high mountain ridges and
 *     readable living-sky thermal cues (soaring raptors/seabirds, desert dust whorls, and
 *     thermal-capped cumulus turrets) strictly co-located with real FlowField thermals.
 *
 * Strictly zero Three.js / DOM / WebAudio imports, zero per-tick allocations, NaN/Inf-safe.
 */

import { assertNever } from './craftSpecs';
import { clamp, smoothstep, type Vec3 } from './math';
import type { TerrainField } from './terrain';
import type { ClimateConfig, ThermalColumnDef, WorldClimateId } from './types';

export interface OrographicWaveResult {
  ridgeLift: number; // Positive windward upslope lift (m/s)
  leeSink: number; // Positive magnitude of leeward downward mountain-wave sink (m/s)
  rotorTurbulence: number; // 0..1 trapped leeward rotor turbulence severity
  velX: number; // Horizontal rotor eddy velocity X (m/s)
  velY: number; // Net vertical orographic + wave + rotor velocity (m/s)
  velZ: number; // Horizontal rotor eddy velocity Z (m/s)
}

export interface LenticularCloudDef {
  id: string;
  x: number;
  y: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  thickness: number;
  yawRad: number; // Aligned perpendicular to prevailing ridge-crossing wind
  layers: 2 | 3;
}

export type ThermalBirdKind = 'eagle' | 'seabird' | 'macaw' | 'kestrel';

export interface LivingThermalCueDef {
  thermalId: string;
  x: number;
  z: number;
  baseY: number;
  topY: number;
  radius: number;
  peakUpdraft: number;
  birdKind: ThermalBirdKind;
  birdCount: number;
  hasDustWhorl: boolean;
  hasCumulusCap: boolean;
}

export function createOrographicWaveResult(): OrographicWaveResult {
  return {
    ridgeLift: 0,
    leeSink: 0,
    rotorTurbulence: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
  };
}

/**
 * Evaluates orographic windward ridge lift, leeward mountain-wave sink, standing-wave aloft
 * modulation, and trapped leeward hydraulic rotor turbulence strictly in place on `out`.
 *
 * Sign convention:
 *   slopeDot = windX * dh/dx + windZ * dh/dz
 *   - slopeDot > 0: wind blowing UPHILL (windward face) -> positive ridgeLift
 *   - slopeDot < 0: wind blowing DOWNHILL (leeward face) -> leeward sink + trapped rotor eddy
 */
export function evalOrographicWave(
  out: OrographicWaveResult,
  windX: number,
  windZ: number,
  slopeGradX: number,
  slopeGradZ: number,
  aglM: number,
  ridgeIntensity: number,
  posX: number,
  posZ: number,
  simTime: number
): OrographicWaveResult {
  const wx = Number.isFinite(windX) ? windX : 0;
  const wz = Number.isFinite(windZ) ? windZ : 0;
  const gx = Number.isFinite(slopeGradX) ? clamp(slopeGradX, -4, 4) : 0;
  const gz = Number.isFinite(slopeGradZ) ? clamp(slopeGradZ, -4, 4) : 0;
  const agl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const ridge = Number.isFinite(ridgeIntensity) ? clamp(ridgeIntensity, 0, 1) : 0;
  const px = Number.isFinite(posX) ? posX : 0;
  const pz = Number.isFinite(posZ) ? posZ : 0;
  const t = Number.isFinite(simTime) ? simTime : 0;

  const slopeDot = wx * gx + wz * gz;
  const windHoriz = Math.hypot(wx, wz);

  let ridgeLift = 0;
  let leeSink = 0;
  let rotorTurbulence = 0;
  let velX = 0;
  let velY = 0;
  let velZ = 0;

  if (slopeDot > 0) {
    // Laminar windward orographic upslope lift decaying smoothly with altitude above terrain
    const atten = Math.exp(-agl / 145);
    ridgeLift = clamp(slopeDot * 0.85 * atten, 0, 18);
    velY = ridgeLift;
  } else if (slopeDot < -0.5) {
    // Leeward mountain-wave sink & trapped hydraulic rotor zone (ramps continuously from 0 at -0.5)
    const leeMag = -slopeDot - 0.5;
    const sinkAtten = Math.exp(-agl / 170);
    leeSink = clamp(leeMag * 0.62 * sinkAtten * (0.85 + 0.3 * ridge), 0, 14.5);

    // Rotor zone peaks between 20 m and 175 m AGL behind steep lee slopes and decays cleanly aloft
    const rotorBand =
      smoothstep(6, 32, agl) * (1 - smoothstep(145, 250, agl)) * (0.65 + 0.35 * ridge);
    const leeSeverity = smoothstep(0.7, 13.5, leeMag);
    rotorTurbulence = clamp(leeSeverity * (0.25 * sinkAtten + 0.75 * rotorBand) * 0.92, 0, 0.92);

    // Coherent horizontal-axis tumbling eddy aligned across the wind vector
    if (rotorTurbulence > 0.04 && windHoriz > 0.5) {
      const invW = 1 / windHoriz;
      const wHatX = wx * invW;
      const wHatZ = wz * invW;
      // Eddy wavelength ~85 m advecting slowly downwind
      const wavePhase = (px * wHatX + pz * wHatZ) * 0.072 - t * 2.1;
      const eddyAmp = rotorTurbulence * clamp(windHoriz * 0.34, 1.5, 6.2);
      const swirlVert = Math.sin(wavePhase) * eddyAmp;
      const swirlBack = -Math.cos(wavePhase) * eddyAmp * 0.65;
      velX = wHatX * swirlBack;
      velZ = wHatZ * swirlBack;
      velY = -leeSink + swirlVert;
    } else {
      velY = -leeSink;
    }
  }

  // Gentle high-altitude standing lee-wave harmonic aloft over prominent ridges (Scorer wave)
  if (ridge > 0.3 && windHoriz > 3.5 && agl > 95 && agl < 420) {
    const invW = 1 / windHoriz;
    const wHatX = wx * invW;
    const wHatZ = wz * invW;
    const waveEnv =
      smoothstep(95, 165, agl) * (1 - smoothstep(300, 420, agl)) * smoothstep(0.3, 0.8, ridge);
    const crestPhase = (px * wHatX + pz * wHatZ) * 0.018;
    const standingWaveY = Math.sin(crestPhase) * clamp(windHoriz * 0.18, 0.5, 3.4) * waveEnv;
    velY += standingWaveY;
    if (standingWaveY > 0) {
      ridgeLift = Math.max(ridgeLift, standingWaveY);
    } else {
      leeSink = Math.max(leeSink, -standingWaveY);
    }
  }

  out.ridgeLift = ridgeLift;
  out.leeSink = leeSink;
  out.rotorTurbulence = rotorTurbulence;
  out.velX = velX;
  out.velY = velY;
  out.velZ = velZ;
  return out;
}

/**
 * Computes physical horizontal downwind deflection vector (meters at plunge bottom) for a
 * plunging waterfall of height `dropHeightM` under ambient horizontal wind `(windX, windZ)`.
 *
 * Uses free-fall time t_f = sqrt(2H / g) with aerodynamic droplet drag coupling, clamped so
 * water never deflects backward into the cliff wall (`facingDir`).
 */
export function computeWaterfallWindDeflection(
  out: Vec3,
  windX: number,
  windZ: number,
  facingDir: Vec3,
  dropHeightM: number,
  gravityMs2 = 9.80665
): Vec3 {
  const wx = Number.isFinite(windX) ? windX : 0;
  const wz = Number.isFinite(windZ) ? windZ : 0;
  const drop = Number.isFinite(dropHeightM) ? clamp(dropHeightM, 8, 500) : 60;
  const g = Number.isFinite(gravityMs2) ? clamp(gravityMs2, 2.0, 25.0) : 9.80665;
  const fxRaw = Number.isFinite(facingDir.x) ? facingDir.x : 0;
  const fzRaw = Number.isFinite(facingDir.z) ? facingDir.z : 1;
  const fLen = Math.hypot(fxRaw, fzRaw) || 1;
  const fx = fxRaw / fLen;
  const fz = fzRaw / fLen;

  // Free-fall duration t_f = sqrt(2H / g); droplets couple ~26% of horizontal wind over fall
  const fallTime = Math.sqrt((2 * drop) / g);
  const coupling = 0.26 * fallTime;
  let dx = wx * coupling;
  let dz = wz * coupling;

  // Clamp maximum drift to 28% of drop height for clean visual realism
  const maxDrift = drop * 0.28;
  const driftMag = Math.hypot(dx, dz);
  if (driftMag > maxDrift && driftMag > 1e-4) {
    const s = maxDrift / driftMag;
    dx *= s;
    dz *= s;
  }

  // Prevent wind blowing INTO the cliff from pushing water backward through the cliff wall!
  const intoCliff = dx * fx + dz * fz;
  if (intoCliff < -0.6) {
    const excess = intoCliff + 0.6;
    dx -= fx * excess;
    dz -= fz * excess;
  }

  out.x = dx;
  out.y = 0;
  out.z = dz;
  return out;
}

/**
 * Deterministically scans the terrain for prominent high mountain peaks/ridges to anchor
 * sculpted lenticular cap clouds hovering in the standing wave crest above & slightly leeward.
 */
export function buildLenticularCloudAnchors(
  terrain: TerrainField | undefined,
  climate: ClimateConfig,
  prevailingWind: Vec3
): LenticularCloudDef[] {
  if (!terrain || terrain.config.maxRelief < 75 || climate.cloudDensity < 0.08) {
    return [];
  }
  // Open ocean & flat arenas don't generate mountain lenticular cap clouds
  if (climate.id === 'open_ocean') {
    return [];
  }

  const wx = Number.isFinite(prevailingWind.x) ? prevailingWind.x : 6;
  const wz = Number.isFinite(prevailingWind.z) ? prevailingWind.z : 3;
  const wLen = Math.hypot(wx, wz) || 1;
  const wHatX = wx / wLen;
  const wHatZ = wz / wLen;
  // Lenticular lenses elongate perpendicular to wind direction
  const yawRad = Math.atan2(wHatX, wHatZ);

  const candidates: Array<{ x: number; z: number; h: number; ridge: number }> = [];
  const minPeakHeight = terrain.config.baseAltitude + terrain.config.maxRelief * 0.52;

  for (let gx = -1150; gx <= 1150; gx += 190) {
    for (let gz = -1150; gz <= 1150; gz += 190) {
      // Keep central spawn corridor visually clean directly overhead
      if (Math.hypot(gx - terrain.config.safeCorridorCenterX, gz) < 180) continue;
      const s = terrain.sample({ x: gx, y: 400, z: gz });
      if (s.overWater || s.height < minPeakHeight || s.ridgeIntensity < 0.22) continue;

      // Local refinement (check 4 neighbors +/- 55m to snap to true ridge crest)
      let bestX = gx;
      let bestZ = gz;
      let bestH = s.height;
      let bestRidge = s.ridgeIntensity;
      for (const ox of [-55, 0, 55]) {
        for (const oz of [-55, 0, 55]) {
          if (ox === 0 && oz === 0) continue;
          const ns = terrain.sample({ x: gx + ox, y: 400, z: gz + oz });
          if (!ns.overWater && ns.height > bestH) {
            bestH = ns.height;
            bestX = gx + ox;
            bestZ = gz + oz;
            bestRidge = ns.ridgeIntensity;
          }
        }
      }
      candidates.push({ x: bestX, z: bestZ, h: bestH, ridge: bestRidge });
    }
  }

  // Sort highest prominent ridges first & enforce minimum 340 m horizontal spacing
  candidates.sort((a, b) => b.h + b.ridge * 45 - (a.h + a.ridge * 45));
  const maxClouds =
    climate.id === 'arid_desert' || climate.id === 'volcanic_caldera'
      ? 3
      : climate.id === 'polar_aurora'
        ? 4
        : 6;
  const anchors: LenticularCloudDef[] = [];

  for (const cand of candidates) {
    if (anchors.length >= maxClouds) break;
    let tooClose = false;
    for (const existing of anchors) {
      if (Math.hypot(cand.x - existing.x, cand.z - existing.z) < 340) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    // Standing cap cloud sits slightly leeward (20..38 m downwind) and 55..98 m above the peak
    const leeShift = 22 + cand.ridge * 18;
    const capClearance = 58 + (anchors.length % 3) * 18;
    const baseRadius = 78 + cand.ridge * 46;
    anchors.push({
      id: `lenticular_${anchors.length}`,
      x: cand.x + wHatX * leeShift,
      y: clamp(cand.h + capClearance, 165, 620),
      z: cand.z + wHatZ * leeShift,
      radiusX: baseRadius * 1.42, // Wider across the wind
      radiusZ: baseRadius * 0.78, // Sleeker chord along the wind
      thickness: 18 + cand.ridge * 12,
      yawRad,
      layers: anchors.length % 2 === 0 ? 3 : 2,
    });
  }

  return anchors;
}

function birdKindForClimate(climateId: WorldClimateId): ThermalBirdKind {
  switch (climateId) {
    case 'open_ocean':
    case 'polar_aurora':
      return 'seabird';
    case 'tropical_jungle':
      return 'macaw';
    case 'arid_desert':
    case 'volcanic_caldera':
      return 'kestrel';
    case 'alpine_mountains':
    case 'twilight_ridge':
    case 'grand_traverse':
      return 'eagle';
    default:
      assertNever(climateId, 'WorldClimateId');
  }
}

/**
 * Generates readable living-sky visual cues co-located 1-to-1 with every active FlowField thermal.
 * Pilots can spot circling birds, desert dust whorls, volcanic ash plumes, or thermal-capped
 * cumulus turrets out the windshield and fly directly into the real updraft column!
 */
export function buildLivingThermalCues(
  thermals: readonly ThermalColumnDef[],
  climate: ClimateConfig,
  terrain?: TerrainField
): LivingThermalCueDef[] {
  const cues: LivingThermalCueDef[] = [];
  const defaultBird = birdKindForClimate(climate.id);
  const isDesert = climate.id === 'arid_desert';
  const isVolcanic = climate.id === 'volcanic_caldera';
  const isPolar = climate.id === 'polar_aurora';
  const isTraverse = climate.id === 'grand_traverse';
  const humidEnoughForCap = climate.baseHumidity >= 0.42 && climate.cloudDensity >= 0.25;

  for (let i = 0; i < thermals.length; i++) {
    const th = thermals[i];
    let localDesert = isDesert;
    let localBird: ThermalBirdKind = defaultBird;
    if (isTraverse && terrain) {
      const bw = terrain.biomeWeightsAt(th.x, th.z);
      if (bw.desert >= bw.alpine && bw.desert >= bw.jungle && bw.desert > 0.3) {
        localDesert = true;
        localBird = 'kestrel';
      } else if (bw.jungle >= bw.alpine && bw.jungle > 0.3) {
        localBird = 'macaw';
      } else if (bw.ocean > 0.45) {
        localBird = 'seabird';
      } else {
        localBird = 'eagle';
      }
    } else if (localDesert || isVolcanic) {
      localBird = 'kestrel';
    }
    const hasDustWhorl = localDesert || isVolcanic;
    const hasCumulusCap = !hasDustWhorl && !isPolar && humidEnoughForCap;
    const safeUpdraft = Number.isFinite(th.peakUpdraft) ? Math.max(0, th.peakUpdraft) : 8;
    const birdCount = isVolcanic
      ? clamp(Math.round(3 + safeUpdraft * 0.05), 3, 4)
      : clamp(Math.round(3 + safeUpdraft * 0.35), 3, 7);

    cues.push({
      thermalId: th.id,
      x: th.x,
      z: th.z,
      baseY: th.baseY,
      topY: th.topY,
      radius: th.radius,
      peakUpdraft: th.peakUpdraft,
      birdKind: localBird,
      birdCount,
      hasDustWhorl,
      hasCumulusCap,
    });
  }
  return cues;
}
