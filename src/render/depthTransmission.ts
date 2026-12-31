import * as THREE from 'three';
import type { TerrainBiomeId } from '../sim/terrain';

const WATER_HAZE: Partial<Record<TerrainBiomeId, number>> = {
  obsidian_caldera: 0x4b1c0a,
  aurora_fjord: 0x063858,
  orion_ridge: 0x0b2a58,
  calypso_canyon: 0x107467,
  orrery_lab: 0x244a87,
};

export function waterMedium(biome: TerrainBiomeId) {
  return {
    haze: new THREE.Color(WATER_HAZE[biome] ?? 0x035378),
    volcanic: biome === 'obsidian_caldera' ? 1 : 0,
    polar: biome === 'aurora_fjord' ? 1 : 0,
  };
}

/** Same wavelength-dependent losses per metre for seabed, shafts, rock and piers. */
export const WATER_TRANSMISSION_GLSL = /* glsl */ `
  vec3 waterAbsorption(float volcanic, float polar) {
    vec3 absorption = mix(vec3(.046, .018, .014), vec3(.018, .036, .052), volcanic);
    return mix(absorption, vec3(.052, .016, .010), polar);
  }
  vec3 waterPath(vec3 light, float distanceM, float depth, vec3 haze, float volcanic, float polar) {
    vec3 transmission = exp(-waterAbsorption(volcanic, polar) * distanceM);
    return mix(haze * exp(-depth * .038), light, transmission);
  }
`;
