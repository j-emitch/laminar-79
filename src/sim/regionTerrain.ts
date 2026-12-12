import { lerp, smoothstep, type Vec3 } from './math';
import { groundProximity, TerrainField, type TerrainConfig, type TerrainSample } from './terrain';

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
    const distance = Math.max(Math.abs(x), Math.abs(z + 250));
    if (!this.extended || distance < 1450 || !Number.isFinite(distance)) return super.heightAt(x, z);
    const { seed, maxRelief, baseAltitude, biome } = this.config;
    const coast = biome === 'saturnia_spires' ? -0.17 : biome === 'orrery_lab' ? -0.12 * Math.tanh(z / 800) : 0.09;
    const shelf = baseAltitude + maxRelief * (
      coast + 0.12 * Math.sin(x / 450 + seed) * Math.cos(z / 370) + 0.06 * Math.sin((z + x) / 370 + seed)
    );
    if (distance >= 2050) return shelf;
    return lerp(super.heightAt(x, z), shelf, smoothstep(1450, 2050, distance));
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
