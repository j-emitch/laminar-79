import { clamp } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import { TERRAIN_CENTER_X, TERRAIN_CENTER_Z } from './environmentBuilders';

export function* ridgeSites(terrain: TerrainField) {
  const cfg = terrain.config;
  // Scan deterministic grid over the active arena to find elevated ridge crests & canyon rims
  const candidates: Array<{ x: number; y: number; z: number; strength: number }> = [];
  const invMaxRelief = 1 / Math.max(1, cfg.maxRelief);
  const scanStep = 85;
  for (let z = TERRAIN_CENTER_Z - 1450; z <= TERRAIN_CENTER_Z + 1450; z += scanStep) {
    yield;
    for (let x = TERRAIN_CENTER_X - 1450; x <= TERRAIN_CENTER_X + 1450; x += scanStep) {
      const h = terrain.heightAt(x, z);
      const elevNorm = (h - cfg.baseAltitude) * invMaxRelief;
      if (elevNorm < 0.34) continue;
      const n = terrain.normalAt(x, z);
      const steep = 1 - n.y;
      const avgAround =
        0.25 *
        (terrain.heightAt(x - 65, z) +
          terrain.heightAt(x + 65, z) +
          terrain.heightAt(x, z - 65) +
          terrain.heightAt(x, z + 65));
      const prominence = clamp((h - avgAround) / Math.max(14, cfg.maxRelief * 0.25), 0, 1);
      const score = elevNorm * 0.55 + prominence * 0.75 + steep * 0.45;
      if (score >= 0.48) {
        candidates.push({ x, y: h, z, strength: clamp(score, 0.35, 1.0) });
      }
    }
  }

  candidates.sort((a, b) => b.strength - a.strength);
  return candidates.slice(0, 340);
}
