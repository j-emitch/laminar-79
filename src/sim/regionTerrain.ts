import { assertNever } from './craftSpecs';
import { getCrownPadSitesForWorld, type SecretSiteId } from './discoveryAtlas';
import type { FlightWorld } from './flightMastery';
import { lerp, smoothstep, type Vec3 } from './math';
import {
  applyPoiCrownPads,
  groundProximity,
  TerrainField,
  type TerrainBiomeId,
  type TerrainConfig,
  type TerrainSample,
} from './terrain';

export interface OuterSecretCrownPadDef {
  readonly id: SecretSiteId;
  readonly cx: number;
  readonly cz: number;
  readonly targetY: number;
  readonly padR: number;
  readonly skirtR: number;
  /** C1 piecewise-quadratic inflection in (0, 1); defaults to symmetric 0.5. */
  readonly inflection: number;
  /** Blend strength toward targetY in (0, 1]; defaults to 1.0 (exact plateau). */
  readonly flatten: number;
}

const DEFAULT_OUTER_PAD_RADII = { padR: 64, skirtR: 460, inflection: 0.5, flatten: 1 } as const;

/**
 * Per-site plateau and C1-smoothstep skirt radii tuned to keep outerTerrain (47.6m radial rows)
 * triangle sag < 1.0m while seating each outer_frontier secret cleanly above terrain/water
 * and leaving inner terrain (r < 2050m from both origin and terrain center) untouched.
 */
const OUTER_PAD_RADII_BY_ID: Readonly<
  Partial<
    Record<
      SecretSiteId,
      { readonly padR: number; readonly skirtR: number; readonly inflection?: number; readonly flatten?: number }
    >
  >
> = {
  // Partial flatten on the steep northWall flank preserves adjacent ridge crests (> 220 m at x=900, z=-3100)
  // while keeping outerTerrain centroid sag < 0.88 m and seating the saddle shrine within 0.11 m at center.
  aurelia_wind_bell_saddle: { padR: 58, skirtR: 480, inflection: 0.3, flatten: 0.5 },
  pelagia_western_seamount_shrine: { padR: 72, skirtR: 480 },
  orion_lagrange_monolith: { padR: 64, skirtR: 460 },
  sahara_helios_obelisk: { padR: 68, skirtR: 360 },
  calypso_tepui_sanctum: { padR: 64, skirtR: 460 },
  vulcan_pyre_archive: { padR: 68, skirtR: 360 },
  borealis_midnight_lighthouse: { padR: 60, skirtR: 360 },
  gaia_pelagic_vault: { padR: 68, skirtR: 540 },
};

function buildOuterSecretPads(world: FlightWorld): readonly OuterSecretCrownPadDef[] {
  return Object.freeze(
    getCrownPadSitesForWorld(world).map((site) => {
      const radii = OUTER_PAD_RADII_BY_ID[site.id] ?? DEFAULT_OUTER_PAD_RADII;
      return Object.freeze({
        id: site.id,
        cx: site.pos.x,
        cz: site.pos.z,
        targetY: site.pos.y,
        padR: radii.padR,
        skirtR: radii.skirtR,
        inflection: radii.inflection ?? 0.5,
        flatten: radii.flatten ?? 1,
      });
    })
  );
}

/** Deterministic plateau pads for all 8 outer_frontier secret sites (sourced from discoveryAtlas). */
export const POI_CROWN_PADS: Readonly<Record<TerrainBiomeId, readonly OuterSecretCrownPadDef[]>> = Object.freeze({
  aurelia_mesa: buildOuterSecretPads('calibration'),
  saturnia_spires: buildOuterSecretPads('twin_mirrors'),
  orion_ridge: buildOuterSecretPads('roche_slingshot'),
  hyperion_trench: buildOuterSecretPads('grand_harmonic'),
  calypso_canyon: buildOuterSecretPads('velvet_shear'),
  obsidian_caldera: buildOuterSecretPads('vulcan_caldera'),
  aurora_fjord: buildOuterSecretPads('borealis_fjord'),
  orrery_lab: buildOuterSecretPads('free_flight'),
});

/**
 * Zero-GC application of outer_frontier secret crown pads with AABB early-out and
 * minimum-curvature C1 piecewise-quadratic easing, keeping outerTerrain (47.6m radial rows)
 * triangle sag < 1.0m on all 8 worlds while returning exact `targetY` on full-flatten plateaus.
 */
function applyOuterSecretCrownPads(biome: TerrainBiomeId, h: number, x: number, z: number): number {
  const pads = POI_CROWN_PADS[biome];
  let out = h;
  for (let i = 0; i < pads.length; i++) {
    const p = pads[i];
    const dx = x - p.cx;
    const dz = z - p.cz;
    if (Math.abs(dx) > p.skirtR || Math.abs(dz) > p.skirtR) continue;
    const r = Math.hypot(dx, dz);
    if (r >= p.skirtR) continue;
    if (r <= p.padR) {
      out = p.flatten >= 1 ? p.targetY : lerp(out, p.targetY, p.flatten);
      continue;
    }
    const t = (r - p.padR) / (p.skirtR - p.padR);
    const k = p.inflection;
    const mask = t < k ? 1 - (t * t) / k : ((1 - t) * (1 - t)) / (1 - k);
    out = lerp(out, p.targetY, mask * p.flatten);
  }
  return out;
}

/** The outer grid can resolve broad hills and shelving coasts, but not the
 * narrow karst towers and spires of the central basin. Blend out those features
 * inside the dense grid. Flight, radar and scenery all sample the same shelf. */
export class RegionTerrain extends TerrainField {
  extended = false;
  private readonly recent: (Vec3 & { sample: TerrainSample })[] = [];
  private next = 0;
  private source = this.config;
  private snapshot = { ...this.config, waterLevel: this.config.waterLevel };
  private shelf = this.extended;

  private unchanged(): boolean {
    if (this.config !== this.source || this.extended !== this.shelf) return false;
    let key: keyof TerrainConfig;
    for (key in this.snapshot) if (this.snapshot[key] !== this.config[key]) return false;
    return true;
  }

  /** The end of one integration step is the next flow probe's position.
   * Keep the static sample for both craft. Wave contact mutates its copy,
   * so never expose a stored sample or its vectors to a caller. */
  override sample(pos: Vec3, wingspan = 12): TerrainSample {
    if (this.config.maxRelief <= .001) return super.sample(pos, wingspan);
    if (!this.unchanged()) {
      this.source = this.config;
      this.snapshot = { ...this.config, waterLevel: this.config.waterLevel };
      this.shelf = this.extended;
      this.recent.length = this.next = 0;
    }
    const { x, y, z } = pos;
    for (const point of this.recent) {
      if (point.x !== x || point.y !== y || point.z !== z) continue;
      return copySample(point.sample, wingspan);
    }
    const sample = super.sample(pos, wingspan);
    this.recent[this.next] = { x, y, z, sample };
    this.next = (this.next + 1) % 4;
    return copySample(sample, wingspan);
  }

  /** A forecast needs only the same still-water clearance as sample(). */
  clearanceAt(x: number, y: number, z: number): number {
    const bed = this.config.maxRelief <= .001 ? this.config.baseAltitude : this.heightAt(x, z);
    const level = this.waterHeightAt(x, z);
    return y - (level > -900 && level - bed > .05 ? level : bed);
  }

  override heightAt(x: number, z: number): number {
    if (!this.extended) return super.heightAt(x, z);
    const { seed, maxRelief, baseAltitude, biome } = this.config;
    const distance = Math.max(Math.abs(x), Math.abs(z + 250));
    if (distance < 1450 || !Number.isFinite(distance)) {
      const inner = super.heightAt(x, z);
      return Number.isFinite(inner) ? applyPoiCrownPads(biome, inner, x, z, true) : inner;
    }
    const blend = smoothstep(1450, 2050, distance);
    const outerReach = smoothstep(1850, 4800, distance);
    // Smooth rotated long-wavelength harmonics (wavelengths >= ~750-2400 m) keep outerTerrain sag < 1.0 m
    const rx = x * 0.819 - z * 0.574;
    const rz = x * 0.574 + z * 0.819;
    const macroA = Math.sin(rx / 1180 + seed * 0.37) * Math.cos(rz / 1040 - seed * 0.19);
    const macroB = Math.sin((x + z * 0.65) / 1680 + seed * 0.61);
    const swell = Math.cos((rx * 0.55 - rz) / 860 + seed * 0.23) * Math.sin((x - z * 0.45) / 960);

    let rel: number;
    switch (biome) {
      case 'saturnia_spires': {
        // Keep E/NE/N open sapphire horizon deep and unobstructed (well below waterY=42m);
        // gently raise only far-western outer seamount arcs (x < -2200) and subtle south reef rises.
        const westArc = smoothstep(-2550, -3800, x);
        const abyssal = -0.29 + 0.045 * macroA + 0.025 * swell;
        const farWestIsles = 0.22 * westArc * smoothstep(0.15, 0.85, 0.5 + 0.5 * macroB + 0.25 * swell);
        rel = abyssal + farWestIsles;
        break;
      }
      case 'orrery_lab': {
        // Continental cross-biome relief: alpine cordillera (N), rolling tepui plateaus (W),
        // broad erg swells (E), and shelving sapphire ocean (S).
        const nsGrad = -0.15 * Math.tanh((z - 120) / 980);
        const northCordillera = smoothstep(-1400, -3600, z) * (0.14 + 0.12 * (0.5 + 0.5 * macroA));
        const westTepui = smoothstep(-1400, -3400, x) * (1 - smoothstep(400, 1800, z)) * (0.12 + 0.08 * macroB);
        const eastErg = smoothstep(1400, 3400, x) * (1 - smoothstep(600, 2000, z)) * (0.06 + 0.09 * swell);
        const southShelf = smoothstep(1000, 2600, z) * -0.09;
        rel = nsGrad + northCordillera + westTepui + eastErg + southShelf + 0.065 * macroA + 0.035 * swell;
        break;
      }
      case 'obsidian_caldera': {
        // Broad elevated volcanic basalt shield apron sloping gradually away from the caldera rim,
        // ringed by smooth outer cinder ridges keeping shield terrain cleanly above crater lake datum.
        const shieldRing = 0.09 * Math.sin((Math.hypot(x - 10, z + 460) - 1800) / 760);
        const coast = 0.25 + 0.065 * Math.sin(z / 1120 + seed * 0.13) + shieldRing * outerReach;
        rel = coast + 0.11 * macroA + 0.075 * macroB + 0.04 * swell;
        break;
      }
      case 'aurora_fjord': {
        // Sweeping sea-level glacial fjord widening north/south between lofty snow-capped coastal ranges.
        const fjordCurve = 120 * Math.sin(z / 1600);
        const fjordOffset = Math.abs(x - fjordCurve);
        const corridor = lerp(-0.06, 0.18, smoothstep(320, 1180, fjordOffset));
        const coastalRange = smoothstep(1180, 3400, fjordOffset) * (0.14 + 0.1 * (0.5 + 0.5 * macroB));
        rel = corridor + coastalRange + 0.095 * macroA + 0.045 * swell;
        break;
      }
      case 'aurelia_mesa': {
        // Full-horizon jagged Dolomite alpine cordillera flanking an open central approach valley.
        const valley = smoothstep(340, 1650, Math.abs(x - 80 * Math.sin(z / 1500)));
        const outerPeaks = outerReach * valley * (0.16 + 0.12 * (0.5 + 0.5 * macroA));
        // C-infinity Gaussian glacial pass framing Castor Pass Arch (-2450, -3100) < 35m while peaks rise east & west.
        const pdx = x + 2450;
        const pdz = z + 3100;
        const castorPassMask = 1 - Math.exp(-(pdx * pdx + pdz * pdz) / (860 * 860));
        const farFlank = smoothstep(2100, 4800, Math.abs(x));
        const northEnv = smoothstep(lerp(2320, 950, farFlank), lerp(3320, 4850, farFlank), -z);
        // Smooth high-frequency curvature along Euclidean radius (no L-inf diagonal crease) for outerTerrain sag < 1m.
        const ridgeDetailEnv = 1 - smoothstep(2900, 4150, Math.hypot(x, z + 250));
        const crestEnv = lerp(1.0, 0.62, smoothstep(3650, 5200, -z));
        const warpX = x + 120 * macroA + 95 * macroB + 95 * Math.sin(z * 0.00118 + 0.7);
        const warpZ = z + 95 * macroB - 70 * macroA;
        const triRidge = (v: number, eps: number): number => {
          const s = Math.sin(v);
          return 1 - Math.sqrt(s * s + eps);
        };
        const r1 = triRidge(warpX * 0.00202 + 1.00, 0.24);
        const r2 = triRidge(warpX * 0.00300 - warpZ * 0.00078 - 0.35, 0.32);
        const r3 = triRidge(warpX * 0.00382 + warpZ * 0.00095 + 1.15, 0.40);
        const crossRidge = triRidge(warpZ * 0.00158 - x * 0.00055 + 0.45, 0.30);
        const jaggedRaw = 0.56 * r1 + 0.25 * r2 + 0.07 * r3 + 0.12 * crossRidge;
        const jagged = lerp(0.32, jaggedRaw, ridgeDetailEnv);
        const sbx = x - 580;
        const sbz = z + 2850;
        const windBellSaddle = 1 - 0.075 * Math.exp(-(sbx * sbx + sbz * sbz) / (320 * 320));
        const northWall =
          northEnv *
          windBellSaddle *
          (0.580 + 0.80 * jagged * crestEnv + 0.10 * (0.5 + 0.5 * macroA) + 0.05 * (0.5 + 0.5 * swell));
        const macroSum = (0.115 * macroA + 0.065 * macroB + 0.04 * swell) * lerp(0.12, 1.0, castorPassMask);
        rel = 0.08 + (outerPeaks + northWall) * castorPassMask + macroSum;
        break;
      }
      case 'calypso_canyon': {
        // Sweeping distant Roraima tepui plateau swells rising gently outside the flooded river basin.
        const basinFlank = smoothstep(420, 1850, Math.abs(x - 160 * Math.sin(z / 1450)));
        const plateauBand = Math.tanh(macroB * 1.45) * 0.085;
        const outerHighlands = outerReach * basinFlank * (0.13 + 0.09 * (0.5 + 0.5 * macroA));
        rel = 0.09 + plateauBand + outerHighlands + 0.085 * macroA + 0.04 * swell;
        break;
      }
      case 'hyperion_trench': {
        // Sweeping wind-aligned Saharan macro-erg waves and far continental escarpments.
        const ergWave = 0.095 * Math.sin((x * 0.72 + z * 0.69) / 920 + seed * 0.29);
        const escarpment = outerReach * (0.09 + 0.1 * Math.tanh(macroA * 1.35));
        rel = 0.085 + ergWave + escarpment + 0.075 * macroB + 0.04 * swell;
        break;
      }
      case 'orion_ridge': {
        // Twin steep twilight slate-quartz cordillera walls flanking a broad glacial crater rift valley.
        const riftCurve = -38 + 46 * Math.sin((z + 420) / 1450);
        const riftOffset = Math.abs(x - riftCurve);
        const twinWalls = smoothstep(380, 1520, riftOffset) * (0.20 + 0.14 * (0.5 + 0.5 * macroB));
        const slateStep = 0.04 * Math.tanh(macroA * 1.6);
        rel = 0.095 + twinWalls * (0.65 + 0.35 * outerReach) + slateStep + 0.09 * macroA + 0.045 * swell;
        break;
      }
      default:
        assertNever(biome, 'TerrainBiomeId');
    }

    let shelf = baseAltitude + maxRelief * rel;
    if (biome === 'calypso_canyon' || biome === 'hyperion_trench') {
      const wl = this.config.waterLevel ?? -999;
      const minDryY = (wl > -900 ? wl : 0) + 4;
      const diff = shelf - minDryY;
      const k = 4;
      shelf = diff < 60 ? minDryY + k * Math.log1p(Math.exp(diff / k)) : shelf;
    }
    const safeShelf = Number.isFinite(shelf) ? shelf : baseAltitude;
    if (distance >= 2050) {
      return applyOuterSecretCrownPads(biome, applyPoiCrownPads(biome, safeShelf, x, z, true), x, z);
    }
    const innerH = super.heightAt(x, z);
    const out = lerp(Number.isFinite(innerH) ? innerH : baseAltitude, safeShelf, blend);
    const safeOut = Number.isFinite(out) ? out : baseAltitude;
    return applyOuterSecretCrownPads(biome, applyPoiCrownPads(biome, safeOut, x, z, true), x, z);
  }
}

function copySample(sample: TerrainSample, wingspan: number): TerrainSample {
  return {
    ...sample,
    normal: { ...sample.normal },
    biomeMix: sample.biomeMix && { ...sample.biomeMix },
    groundEffectFactor: groundProximity(sample.agl, wingspan),
  };
}
