import { assertNever } from './craftSpecs';
import { lerp, smoothstep, type Vec3 } from './math';
import { applyPoiCrownPads, groundProximity, TerrainField, type TerrainConfig, type TerrainSample } from './terrain';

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
        // Broad glacial cordillera massifs flanking an open central alpine approach valley.
        const valley = smoothstep(340, 1650, Math.abs(x - 80 * Math.sin(z / 1500)));
        const outerPeaks = outerReach * valley * (0.16 + 0.12 * (0.5 + 0.5 * macroA));
        const crestEnv = 1 - smoothstep(3400, 4400, -z);
        const ridgePeak = Math.cos(x * 0.0024 + 0.65);
        const subPeak = 0.5 + 0.5 * Math.cos(x * 0.0044 - 0.9);
        const northWall =
          smoothstep(2380, 3300, -z) *
          (1 - smoothstep(1150, 2400, Math.abs(x))) *
          (0.48 + (0.34 * ridgePeak * ridgePeak + 0.10 * subPeak) * crestEnv + 0.14 * (0.5 + 0.5 * macroA));
        rel = 0.08 + outerPeaks + northWall + 0.115 * macroA + 0.065 * macroB + 0.04 * swell;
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
    if (distance >= 2050) return applyPoiCrownPads(biome, safeShelf, x, z, true);
    const innerH = super.heightAt(x, z);
    const out = lerp(Number.isFinite(innerH) ? innerH : baseAltitude, safeShelf, blend);
    return applyPoiCrownPads(biome, Number.isFinite(out) ? out : baseAltitude, x, z, true);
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
