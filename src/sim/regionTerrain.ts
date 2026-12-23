import { assertNever } from './craftSpecs';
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
    let coast: number;
    switch (biome) {
      case 'saturnia_spires':
        coast = -0.17;
        break;
      case 'orrery_lab':
        coast = -0.12 * Math.tanh(z / 800);
        break;
      case 'obsidian_caldera':
        // Broad elevated volcanic caldera basalt shield rim keeping outer terrain above crater lake datum
        coast = 0.24 + 0.05 * Math.sin(z / 780 + seed * 0.13);
        break;
      case 'aurora_fjord':
        // Glaciated sea-level fjord channel opening along X≈0 between raised coastal snow shelves
        coast = lerp(-0.04, 0.14, smoothstep(260, 860, Math.abs(x)));
        break;
      case 'aurelia_mesa':
      case 'calypso_canyon':
      case 'hyperion_trench':
        coast = 0.09;
        break;
      default:
        assertNever(biome, 'TerrainBiomeId');
    }
    const shelf = baseAltitude + maxRelief * (
      coast + 0.12 * Math.sin(x / 450 + seed) * Math.cos(z / 370) + 0.06 * Math.sin((z + x) / 370 + seed)
    );
    if (distance >= 2050) return shelf;
    return lerp(super.heightAt(x, z), shelf, smoothstep(1450, 2050, distance));
  }
}
