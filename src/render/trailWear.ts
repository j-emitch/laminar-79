import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, Vector4 } from 'three';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import { getBiomeRoute } from './courseClearance';

// Surface exposed by repeated landings and foot traffic. Course decks have
// their own safety paint. Only courses that start on natural ground use this.
const soils: Partial<Record<TerrainBiomeId, [number, number]>> = {
  orion_ridge:      [0x818b99, 0x82e8ff], // crushed quartz, polar blue survey marks
  hyperion_trench:  [0x9a6547, 0x4e2c22], // compacted sand, fired clay
  obsidian_caldera: [0x514744, 0xffb74e], // black cinder, sulphur
  orrery_lab:       [0x91aab7, 0xd76532], // compressed firn, rescue orange
};

type Point = { x: number; z: number };
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Bake the two actual paths in metres. RGBA = packed soil, grooves, chalk, pigment. */
export function buildTrailWear(terrain: TerrainField) {
  const colors = soils[terrain.config.biome];
  if (!colors) return;
  const course = getBiomeRoute(terrain);
  if (!course) return;
  const { startPos, finishPos, waypoints, alternateWaypoints } = course;
  const primary = [startPos, ...waypoints, finishPos];
  const shared = new Set<Point>(waypoints);
  const alternate = alternateWaypoints ? [startPos, ...alternateWaypoints] : [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, z } of [...primary, ...alternate]) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const pad = 3;
  const rate = Math.min(12, 3072 / (Math.max(maxX - minX, maxZ - minZ) + 2 * pad));
  const width = Math.ceil((maxX - minX + 2 * pad) * rate);
  const height = Math.ceil((maxZ - minZ + 2 * pad) * rate);
  minX -= pad;
  minZ -= pad;
  const data = new Uint8Array(width * height * 4);
  const dune = terrain.config.biome === 'hyperion_trench';
  const glacier = terrain.config.biome === 'orrery_lab';

  function trace(points: Point[], detour: boolean): void {
    let travelled = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      // The alternate rejoins the original waypoint objects. Avoid a second
      // set of stencils with a different distance phase after the junction.
      if (detour && shared.has(a)) break;
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.1) continue;
      const tx = dx / len, tz = dz / len;
      const x0 = Math.floor((Math.min(a.x, b.x) - minX - pad) * rate);
      const x1 = Math.ceil((Math.max(a.x, b.x) - minX + pad) * rate);
      const z0 = Math.floor((Math.min(a.z, b.z) - minZ - pad) * rate);
      const z1 = Math.ceil((Math.max(a.z, b.z) - minZ + pad) * rate);
      const radius = detour ? 1.08 : dune ? 1.85 : 1.48;
      for (let j = Math.max(0, z0); j < Math.min(height, z1); j++) {
        const z = minZ + (j + .5) / rate - a.z;
        for (let k = Math.max(0, x0); k < Math.min(width, x1); k++) {
          const x = minX + (k + .5) / rate - a.x;
          const along = x * tx + z * tz;
          const cross = x * tz - z * tx;
          const end = Math.max(0, -along, along - len);
          if (end > 2.2 || Math.abs(cross) > 2.5) continue;
          const d = travelled + along;
          const arc = 0.09 * Math.sin(d * .65) + .06 * Math.sin(d * 1.73);
          const w = Math.abs(cross + arc);
          const edge = Math.sqrt(w * w + end * end);
          const grain = (Math.imul(k, 73856093) ^ Math.imul(j, 19349663)) >>> 0;
          const grit = ((Math.imul(grain ^ (grain >>> 13), 1597334677) >>> 24) / 255);
          const wear = clamp01((radius + .48 - edge) * 1.48 + (grit - .5) * .45);
          if (wear <= 0) continue;
          const fade = detour ? .65 * clamp01((d - 1) * .4) : 1;
          const idx = (j * width + k) * 4;
          const rut = Math.abs(w - radius * .56);
          const grooves = clamp01(1.1 - rut * (dune ? 4.1 : 6.6));
          const streak = glacier ? .4 : dune ? .9 : .58;
          const tread = (Math.floor(d * 6 + w * 3.2) & 1) ? 1 : .65;
          data[idx] = Math.max(data[idx], 255 * wear * fade * (.73 + .27 * grit));
          data[idx + 1] = Math.max(data[idx + 1], 255 * grooves * wear * fade * streak * tread);
          if (end > 0 || d < .1 || grit < .13) continue;
          // Broken edge marks and spaced survey chevrons. Paint accumulates
          // on the high spots, leaving the scan's cracks and grit visible.
          const u = Math.abs(cross);
          if (dune && !detour && d < 6 && u > .68 && u < 2.06) {
            // A pair of broad fired-clay fins at the break of slope. Cant
            // both toward the fall line, with a chalk leading edge. Baking
            // into the trail keeps them flush through every dune LOD.
            const lip = d + .92 * u - 3.88;
            if (lip >= 0 && lip < 2.36 && lip % 1.36 < 1) {
              const chalk = lip % 1.36 > .62;
              data[idx + (chalk ? 2 : 3)] = 255 * (.84 + .16 * grit);
              continue;
            }
          }
          const chevron = (d + .66 * u + 11.8) % 18;
          const arrow = u < .60 && (chevron < .18 || (chevron > .61 && chevron < .76));
          const edgeMark = Math.abs(u - radius * .91) < .075 && d % 5.25 < 1.25;
          const stripe = !detour && u < 1.5 && ((d > 1 && d < 1.16) || (d > 1.34 && d < 1.43));
          if (arrow || edgeMark || stripe) {
            const channel = idx + (edgeMark || detour ? 3 : 2);
            data[channel] = Math.max(data[channel], 255 * fade * (.51 + .49 * grit));
          }
        }
      }
      travelled += len;
    }
  }
  trace(primary, false);
  trace(alternate, true);
  const map = new DataTexture(data, width, height);
  map.name = 'Trail wear';
  map.generateMipmaps = true;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.needsUpdate = true;
  return {
    map, bounds: new Vector4(minX, minZ, rate / width, rate / height),
    soil: new Color(colors[0]), marker: new Color(colors[1]),
  };
}

export const TRAIL_GLSL = /* glsl */ `
uniform sampler2D uTrailMap;
uniform vec4 uTrailBounds;
uniform vec3 uTrailSoil;
uniform vec3 uTrailMarker;
void applyTrailWear(vec3 world, vec3 baseN, float dist, float grit, inout vec3 albedo,
                    inout vec3 N, inout float roughness) {
  if (uTrailBounds.z <= 0.0 || dist > 180.0) return;
  vec2 uv = (world.xz - uTrailBounds.xy) * uTrailBounds.zw;
  if (min(uv.x, uv.y) < 0.0 || max(uv.x, uv.y) > 1.0) return;
  vec4 trace = texture2D(uTrailMap, uv) * smoothstep(0.49, 0.8, baseN.y)
    * (1.0 - smoothstep(94.0, 180.0, dist));
  float granule = clamp(grit * 1.3 + .33, .44, 1.22);
  float lightness = dot(albedo, vec3(.25, .60, .15));
  vec3 packedSoil = uTrailSoil * (.71 + .29 * granule) + .22 * albedo;
  albedo = mix(albedo, packedSoil, trace.r * .64) * (1.0 - .38 * trace.g);
  float chip = clamp(.35 + .55 * granule + .32 * lightness, .40, 1.0);
  albedo = mix(albedo, vec3(.87,.84,.74), .86 * chip * trace.b);
  albedo = mix(albedo, uTrailMarker, .94 * chip * trace.a);
  N = normalize(mix(N, baseN, .21 * trace.r));
  roughness = mix(roughness, .61 + .12 * trace.g, trace.r * .65);
}
`;
