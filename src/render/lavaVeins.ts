import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGFormat, Vector4 } from 'three';
import type { TerrainField } from '../sim/terrain';
import { getBiomeRoute } from './courseClearance';

/** Sparse fractures radiating from the updrafts on both routes. In world
 * metres, each split loses heat and narrows. Bake the hot core and the
 * band of cooling glass together so distant hairlines filter cleanly. */
export function bakeLavaVeins(terrain: TerrainField) {
  if (terrain.config.biome !== 'obsidian_caldera') return;
  const vents = getBiomeRoute(terrain)?.pieces.filter(p => p.kind === 'thermal_vent');
  if (!vents?.length) return;
  const scale = 11;
  const xs = vents.map(p => p.x);
  const zs = vents.map(p => p.z);
  const left = Math.min(...xs) - 19, top = Math.min(...zs) - 19;
  const width = Math.ceil((Math.max(...xs) - left + 19) * scale);
  const height = Math.ceil((Math.max(...zs) - top + 19) * scale);
  const pixels = new Uint8Array(width * height * 2);
  let seed = 1979;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;

  function stroke(x: number, z: number, angle: number, length: number, radius: number, heat: number) {
    let along = 0, next = 2.1 + random() * 2;
    let drift = angle;
    while (along < length) {
      const life = 1 - along / length;
      const breadth = radius * (.24 + .76 * life) * (.5 + random());
      const strength = heat * (.32 + .68 * life) * (.38 + .62 * random());
      drift += .48 * (random() - .5) + .11 * (angle - drift);
      const yaw = drift + 1.3 * (random() - .5);
      const span = .16 + .65 * random() ** 2;
      const dx = span * Math.cos(yaw), dz = span * Math.sin(yaw);
      const a = (x - left) * scale - .5, b = (z - top) * scale - .5;
      const u = dx * scale, v = dz * scale;
      const inv = 1 / (u * u + v * v);
      const core = breadth * scale, reach = core * 3.2 + 2;
      const i0 = Math.max(0, Math.ceil(a + Math.min(u, 0) - reach));
      const i1 = Math.min(width - 1, Math.floor(a + Math.max(u, 0) + reach));
      const j0 = Math.max(0, Math.ceil(b + Math.min(v, 0) - reach));
      const j1 = Math.min(height - 1, Math.floor(b + Math.max(v, 0) + reach));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const t = Math.max(0, Math.min(1, ((i - a) * u + (j - b) * v) * inv));
        const s = i - a - u * t, q = j - b - v * t;
        const d = Math.sqrt(s * s + q * q);
        if (d >= reach) continue;
        const k = (j * width + i) * 2;
        const w = 1 - d / reach;
        const coverage = Math.min(1, 2 * core, core + .5 - d);
        pixels[k] = Math.max(pixels[k], 255 * strength * coverage);
        pixels[k + 1] = Math.max(pixels[k + 1], 255 * w * w * (.52 + .48 * strength));
      }
      along += span;
      x += dx;
      z += dz;
      if (along >= next && radius > .064 && life > .17) {
        next += 1.1 + 3.2 * random();
        const branch = drift + (.63 + random()) * (random() < .5 ? -1 : 1);
        stroke(x, z, branch, Math.min(length - along, 1.7 + 4.4 * random()), radius * .46, heat * .61);
      }
    }
  }

  for (const p of vents) {
    const rays = p.width > 4 ? 6 : 4;
    const bearing = random() * Math.PI;
    for (let i = 0; i < rays; i++) {
      const yaw = bearing + (i + .65 * random()) * Math.PI * 2 / rays;
      stroke(p.x, p.z, yaw, 8 + random() * 9, .093 + .099 * random(), .68 + .32 * random());
    }
  }
  const map = new DataTexture(pixels, width, height, RGFormat);
  map.name = 'Cooling fractures';
  map.generateMipmaps = true;
  map.minFilter = LinearMipmapLinearFilter;
  map.magFilter = LinearFilter;
  map.needsUpdate = true;
  return { map, bounds: new Vector4(left, top, scale / width, scale / height) };
}

/** Domain perturbation shares the local rock field. Read both channels
 * once, with the footprint of the continuous underlying surface so the
 * lava does not wink out as a facet or a grain crosses a pixel. */
export const LAVA_VEINS_GLSL = /* glsl */ `
uniform sampler2D uCoolingMap;
uniform vec4 uCoolingArea;
vec2 coolingFractures(vec2 wp, vec2 ash, float facet, float fade) {
  vec2 uv = (wp - uCoolingArea.xy) * uCoolingArea.zw;
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  if (fade < .001 || min(uv.x, uv.y) < .0 || max(uv.x,uv.y) > 1.) return vec2(0.);
  vec2 warp = (ash - .5) * .18 + (facet - .5) * vec2(.086,-.042);
  return textureGrad(uCoolingMap, uv + uCoolingArea.zw * warp, dx, dy).rg * fade;
}
`;
