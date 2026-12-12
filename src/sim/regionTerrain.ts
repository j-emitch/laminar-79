import { lerp, smoothstep } from './math';
import { TerrainField } from './terrain';

/** The outer grid can resolve broad hills and shelving coasts, but not the
 * narrow karst towers and spires of the central basin. Blend out those features
 * inside the dense grid. Flight, radar and scenery all sample the same shelf. */
export class RegionTerrain extends TerrainField {
  extended = false;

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
