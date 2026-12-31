import { type BufferAttribute, type BufferGeometry, DataTexture, LinearFilter, RedFormat, Vector4 } from 'three';
import type { ScenicLandmarkDef } from '../sim/terrain';
import { heliostatRows } from './aridMaterials';

type Roots = Pick<BufferAttribute, 'count' | 'getX' | 'getZ' | 'getW'>;
export type GroundCover = (roots: Roots) => void;

interface Footprint {
  x: number;
  z: number;
  scale: number;
  yaw: number;
}

interface Stands<P extends Footprint = Footprint> {
  pines: P[];
  jungleEmergents: P[];
  jungleMidstory: P[];
  palms: P[];
  sandstoneSpires: P[];
  sandstoneFins: P[];
  sandstoneTalus: P[];
}

/**
 * Recover the two rendered triangles in a non-uniform terrain cell. Draw
 * indices may be empty while the view is being staged. The result is
 * borrowed until the next probe, so a whole stand needs just one scratch.
 */
export function groundProbe(geometry: BufferGeometry, includeLight = false) {
  const pos = geometry.getAttribute('position');
  if (!pos) return;
  const cols = Math.sqrt(pos.count);
  if (!Number.isInteger(cols) || cols < 2) return;
  const light = includeLight ? geometry.getAttribute('aSunVis') : undefined;
  const result = { y: 0, dx: 0, dz: 0, sun: 1 };
  function cell(coord: number, alongX: boolean) {
    let lo = 0, hi = cols - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((alongX ? pos.getX(mid) : pos.getZ(mid * cols)) <= coord) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  return (x: number, z: number) => {
    const a = cell(z, false) * cols + cell(x, true);
    const b = a + 1, c = a + cols, d = c + 1;
    const width = pos.getX(b) - pos.getX(a), depth = pos.getZ(c) - pos.getZ(a);
    if (width <= 0 || depth <= 0) return;
    const u = (x - pos.getX(a)) / width, v = (z - pos.getZ(a)) / depth;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;
    const lower = u + v <= 1;
    const y0 = pos.getY(lower ? a : d);
    result.dx = (lower ? pos.getY(b) - y0 : y0 - pos.getY(c)) / width;
    result.dz = (lower ? pos.getY(c) - y0 : y0 - pos.getY(b)) / depth;
    result.y = y0 + result.dx * width * (lower ? u : u - 1) + result.dz * depth * (lower ? v : v - 1);
    if (light) {
      result.sun = lower
        ? light.getX(a) * (1 - u - v) + light.getX(b) * u + light.getX(c) * v
        : light.getX(d) * (u + v - 1) + light.getX(c) * (1 - u) + light.getX(b) * (1 - v);
    }
    return result;
  };
}

/** Settle roots and talus on the visible grid before building the color and
 * shadow instances. Leave cached regional placements and root sinks intact. */
export function groundStands<P extends Footprint & { y: number }>(
  stands: Stands<P>, geometry: BufferGeometry, waterY: number
): Stands<P & { groundSun?: number }> {
  const probe = groundProbe(geometry, true);
  if (!probe) return stands;
  const seat = (batch: P[], rock = false) => {
    const output: (P & { groundSun?: number })[] = [];
    for (const p of batch) {
      const point = probe(p.x, p.z);
      if (point) {
        const gap = p.y - point.y;
        // Narrow offshore peaks can vanish between distant grid samples.
        // A tree needs dry land on both the coarse coast and the fine beach.
        if (!rock && (point.y < waterY + 0.5 || gap > 6 * p.scale)) continue;
        // A sun-facing trunk can still stand in a mountain's shadow.
        // Retain the same light interpolation that illuminates its roots.
        if (gap > p.scale * 0.25 || point.sun < 1) {
          const rooted: P & { groundSun?: number } = { ...p };
          if (gap > p.scale * 0.25) rooted.y = point.y;
          if (point.sun < 1) rooted.groundSun = point.sun;
          output.push(rooted);
          continue;
        }
      }
      output.push(p);
    }
    return output;
  };
  return {
    pines: seat(stands.pines),
    palms: seat(stands.palms),
    jungleEmergents: seat(stands.jungleEmergents),
    jungleMidstory: seat(stands.jungleMidstory),
    sandstoneSpires: seat(stands.sandstoneSpires, true),
    sandstoneFins: seat(stands.sandstoneFins, true),
    sandstoneTalus: seat(stands.sandstoneTalus, true),
  };
}

/**
 * Ground contact below roots and overhangs. The coarse mountain grid often
 * spans several trunks per triangle. Bake soft footprints once in world
 * space, shared by the large terrain and the fine rolling beach mesh.
 */
export function terrainShelter(
  stands: Stands,
  anchors: readonly { x: number; z: number }[],
  rocks?: readonly { x: number; z: number; width: number; depth: number }[],
  station?: ScenicLandmarkDef,
) {
  if (!anchors.length) return;
  let xMin = Infinity, zMin = Infinity, xMax = -Infinity, zMax = -Infinity;
  for (const { x, z } of anchors) {
    xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
    zMin = Math.min(zMin, z); zMax = Math.max(zMax, z);
  }
  const cx = (xMin + xMax) * 0.5, cz = (zMin + zMax) * 0.5;
  // Long bays can start hundreds of metres from the run. Fit the texture
  // to both launch areas with square texels and a 256 KiB ceiling.
  const spanX = Math.max(512, xMax - xMin + 256);
  const spanZ = Math.max(512, zMax - zMin + 256);
  const density = Math.min(0.8, 512 / Math.sqrt(spanX * spanZ));
  const width = Math.floor(spanX * density), height = Math.floor(spanZ * density);
  let data: Uint8Array | undefined;
  function stamp(x: number, z: number, metres: number, strength: number) {
    const u = (x - cx) * density + width * 0.5 - 0.5;
    const v = (z - cz) * density + height * 0.5 - 0.5;
    const r = Math.max(1.45, metres * density);
    if (u + r < 0 || v + r < 0 || u - r >= width || v - r >= height) return;
    data ??= new Uint8Array(width * height);
    const x0 = Math.max(0, Math.ceil(u - r)), x1 = Math.min(width - 1, Math.floor(u + r));
    const z0 = Math.max(0, Math.ceil(v - r)), z1 = Math.min(height - 1, Math.floor(v + r));
    const falloff = 1 / (r * r);
    for (let j = z0; j <= z1; j++) {
      const dz2 = (j - v) * (j - v);
      for (let i = x0; i <= x1; i++) {
        const weight = 1 - ((i - u) * (i - u) + dz2) * falloff;
        if (weight <= 0) continue;
        const k = j * width + i;
        data[k] += Math.round((255 - data[k]) * strength * weight * weight);
      }
    }
  }

  function scatter(batch: Footprint[], width: number, canopy: number) {
    for (const p of batch) {
      stamp(p.x, p.z, width * p.scale, 0.9);
      if (!canopy) continue;
      const reach = canopy * p.scale;
      stamp(p.x + 0.25 * reach * Math.cos(p.yaw), p.z + 0.25 * reach * Math.sin(p.yaw), reach, 0.36);
    }
  }
  scatter(stands.pines, 2.55, 7.2);
  scatter(stands.palms, 2.12, 5.8);
  scatter(stands.jungleEmergents, 4.4, 15.5);
  scatter(stands.jungleMidstory, 3.3, 9.8);
  scatter(stands.sandstoneTalus, 8.2, 0);
  scatter(stands.sandstoneSpires, 8.8, 0);
  scatter(stands.sandstoneFins, 6.2, 0);
  if (rocks) {
    for (const p of rocks) {
      stamp(p.x, p.z, 1.25 * Math.max(p.width, p.depth) + 1.8, .96);
    }
  }
  if (!data) return;
  // The existing tree and rock map also spans the adjacent solar basin.
  // Paint a broad, soft sky occlusion under each mirror and a tighter
  // contact at the foot. Direct shadows still follow the sun at runtime.
  if (station) {
    // The tapered plinth is already about 9 m in radius at grade.
    stamp(station.pos.x, station.pos.z, 15.5, 0.96);
    for (const row of heliostatRows(station.span)) {
      for (let i = 0; i < row.count; i++) {
        const angle = i / row.count * Math.PI * 2 + row.phase - station.yaw;
        const x = station.pos.x + Math.cos(angle) * row.radius;
        const z = station.pos.z + Math.sin(angle) * row.radius;
        stamp(x, z, 4.7, 0.32);
        stamp(x, z, 2.0, 0.87);
      }
    }
  }
  const map = new DataTexture(data, width, height, RedFormat);
  map.name = 'Ground shelter';
  map.minFilter = map.magFilter = LinearFilter;
  map.needsUpdate = true;
  // Grasses are seated after the trees. Add their softer contact just
  // once, before the first frame, without another sampler or draw.
  let planted = false;
  const addGroundCover: GroundCover = roots => {
    if (planted) return;
    planted = true;
    for (let i = 0; i < roots.count; i++) {
      const scale = Math.min(1.5, roots.getW(i));
      stamp(roots.getX(i), roots.getZ(i), 0.9 + scale * 1.05, 0.32 * scale);
    }
    map.needsUpdate = true;
  };
  return { map, transform: new Vector4(cx, cz, density / width, density / height), addGroundCover };
}
