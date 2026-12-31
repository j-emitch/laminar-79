import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh } from 'three';
import type { Vec3 } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import { getBiomeRoute } from './courseClearance';
import { groundProbe } from './terrainShelter';

export const RIVER_PATCH = 'Channel wave detail';
export const PIER_LIMIT = 12;

/** The tall delta swell can rise above the low footbridges. Take the
 * actual rectangle and height of each exposed deck, including side lanes.
 * The first unused rectangle has zero width and ends the shader loop. */
export function pierBreaks(terrain: TerrainField, level: number, swell: number) {
  const bounds = new Float32Array(4 * PIER_LIMIT);
  const tops = new Float32Array(PIER_LIMIT);
  if (terrain.config.biome === 'calypso_canyon') {
    let n = 0;
    for (const piece of getBiomeRoute(terrain)?.pieces ?? []) {
      const top = piece.deckY - level;
      if (piece.kind !== 'ledge' || top <= 0 || top > swell || n >= PIER_LIMIT) continue;
      const box = piece.obb;
      bounds[4 * n] = box.cx;
      bounds[4 * n + 1] = box.cz;
      bounds[4 * n + 2] = Math.abs(box.rx) * box.hx + Math.abs(box.fx) * box.hz;
      bounds[4 * n + 3] = Math.abs(box.rz) * box.hx + Math.abs(box.fz) * box.hz;
      tops[n++] = top;
    }
  }
  return { uPierBounds: { value: bounds }, uPierFreeboard: { value: tops } };
}

// The central five cells use the same 8 × 8 subdivision as the pilot moves.
// The outer row fans out to the *original* corners. Both sides of each seam
// therefore see exactly the same Gerstner displacement, even at glancing angles.
const radius = 3;
const cells = 2 * radius + 1;
const divisions = 8;
const end = (cells - 2) * divisions + 2;
const stride = end + 1;
const axis = Array.from({ length: stride }, (_, i) => {
  const u = i === 0 ? 0 : i === end ? cells : 1 + (i - 1) / divisions;
  const lo = Math.min(cells - 1, Math.floor(u));
  return { lo, t: u - lo };
});

function boundaryIndex(i: number) {
  return i === 0 || i === end ? i : 1 + Math.round((i - 1) / divisions) * divisions;
}

function vertex(x: number, z: number) {
  if (x === 0 || x === end) z = boundaryIndex(z);
  if (z === 0 || z === end) x = boundaryIndex(x);
  return z * stride + x;
}

function triangulate() {
  const faces: number[] = [];
  for (let j = 0; j < end; j++) {
    for (let i = 0; i < end; i++) {
      const a = vertex(i, j), b = vertex(i + 1, j);
      const c = vertex(i, j + 1), d = vertex(i + 1, j + 1);
      if (a !== b && a !== c) faces.push(a, c, b);
      if (d !== b && d !== c) faces.push(b, c, d);
    }
  }
  return new Uint16Array(faces);
}

/**
 * Inland water physics integrates the continuous wave spectrum. A 13–70 m
 * rendering cell can bridge an entire trough and clip the pilot's sail.
 * Split just the nearby water. Ocean biomes instead simulate intersections
 * with their original displaced triangles and must retain their exact mesh.
 */
export function riverWaterPatch(
  water: Mesh, resources: Array<{ dispose(): void }>, land?: BufferGeometry, shoal?: BufferGeometry
) {
  const base = water.geometry;
  const pos = base.getAttribute('position');
  const depths = base.getAttribute('aSignedDepth');
  const original = base.index;
  const cols = Math.sqrt(pos.count), segs = cols - 1;
  if (!original || !depths || !Number.isInteger(cols) || segs < cells ||
      original.count !== segs * segs * 6) return;

  const level = pos.getY(0);
  const geo = new BufferGeometry();
  const mesh = new Mesh(geo, water.material);
  mesh.name = RIVER_PATCH;
  mesh.frustumCulled = false;
  mesh.receiveShadow = water.receiveShadow;
  mesh.renderOrder = water.renderOrder;
  water.add(mesh);
  resources.push(geo);

  const attrs = ['position', 'aSignedDepth', 'aRiverMask', 'aShoreDist', 'aFlowDir'].map(name => {
    const attr = base.getAttribute(name);
    const n = attr.itemSize;
    const target = new BufferAttribute(new Float32Array(stride * stride * n), n).setUsage(DynamicDrawUsage);
    geo.setAttribute(name, target);
    return { n, source: attr.array, target };
  });
  const faces = triangulate();
  const bed = land?.getAttribute('position');
  const bar = shoal?.getAttribute('position');
  const probe = shoal && groundProbe(shoal);
  const x0 = bar?.getX(0) ?? Infinity, x1 = bar ? bar.getX(bar.count - 1) : -Infinity;
  const z0 = bar?.getZ(0) ?? Infinity, z1 = bar ? bar.getZ(bar.count - 1) : -Infinity;
  const bedCols = segs * 2 + 1;
  const bedX = new Uint32Array(stride), bedZ = new Uint32Array(stride);
  const u = new Float32Array(stride), v = new Float32Array(stride);
  const samples = geo.getAttribute('position');
  const depth = geo.getAttribute('aSignedDepth');
  geo.setIndex(new BufferAttribute(faces, 1));
  geo.setDrawRange(0, 0);
  // Prepared-region index data is reused. Edit a persistent clone, which
  // grid visibility also keeps live views of after installing its draw buffer.
  const source = original.clone().setUsage(DynamicDrawUsage);
  const initial = original.array;
  base.setIndex(source);

  function cell(coordinate: number, alongZ: boolean) {
    let low = 0, high = segs;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      const value = alongZ ? pos.getZ(mid * cols) : pos.getX(mid);
      if (coordinate < value) high = mid;
      else low = mid;
    }
    return low - radius;
  }

  function wet(x: number, z: number) {
    if (x < 0 || z < 0 || x + cells > segs || z + cells > segs) return false;
    for (let j = radius - 1; j <= radius + 2; j++) {
      for (let i = radius - 1; i <= radius + 2; i++) {
        if (depths.getX((z + j) * cols + x + i) > 0) return true;
      }
    }
    return false;
  }

  function replace(x: number, z: number, hide: boolean) {
    for (let row = 0; row < cells; row++) {
      const first = ((z + row) * segs + x) * 6;
      const stop = first + cells * 6;
      if (hide) source.array.fill(0, first, stop);
      else source.array.set(initial.subarray(first, stop), first);
    }
    source.needsUpdate = true;
  }

  // Interpolate static grid data only on cell changes. No new terrain samples,
  // no geometry allocation per frame and no rebuilding the shore distance field.
  function refine(x: number, z: number) {
    for (const { source: values, target, n } of attrs) {
      let k = 0;
      for (const row of axis) {
        const offset = (z + row.lo) * cols + x;
        for (const col of axis) {
          const corner = (offset + col.lo) * n;
          for (let a = corner; a < corner + n; a++) {
            const b = a + cols * n;
            const top = values[a] + (values[a + n] - values[a]) * col.t;
            const bottom = values[b] + (values[b + n] - values[b]) * col.t;
            target.array[k++] = top + (bottom - top) * row.t;
          }
        }
      }
      target.needsUpdate = true;
    }
    // The terrain has twice as many samples on each axis as the inland
    // water. On a concave bank, interpolating the coarser depth can mark
    // an entire shallow reach as dry. Read the visible bed inside the
    // refined cells, retaining the exact original displacement at the seam.
    if (bed && bed.count === bedCols * bedCols) {
      // Every other bed node coincides with a water node. Locate the
      // intermediate columns once per axis, respecting the curved spacing.
      for (let k = 1; k < end; k++) {
        const px = samples.getX(k), pz = samples.getZ(k * stride);
        let a = 2 * (x + axis[k].lo), b = 2 * (z + axis[k].lo) * bedCols;
        if (px > bed.getX(a + 1)) a++;
        if (pz > bed.getZ(b + bedCols)) b += bedCols;
        bedX[k] = a;
        bedZ[k] = b;
        u[k] = (px - bed.getX(a)) / (bed.getX(a + 1) - bed.getX(a));
        v[k] = (pz - bed.getZ(b)) / (bed.getZ(b + bedCols) - bed.getZ(b));
      }
      for (let row = 1; row < end; row++) {
        const pz = samples.getZ(row * stride);
        const crossesBar = probe && pz >= z0 && pz <= z1;
        for (let col = 1; col < end; col++) {
          if (crossesBar) {
            const px = samples.getX(col);
            const point = px >= x0 && px <= x1 ? probe(px, pz) : undefined;
            if (point) {
              depth.setX(row * stride + col, level - point.y);
              continue;
            }
          }
          const a = bedX[col] + bedZ[row];
          const b = a + 1, c = a + bedCols;
          const du = u[col], dv = v[row];
          const height = du + dv <= 1
            ? bed.getY(a) * (1 - du - dv) + bed.getY(b) * du + bed.getY(c) * dv
            : bed.getY(c + 1) * (du + dv - 1) + bed.getY(c) * (1 - du) + bed.getY(b) * (1 - dv);
          depth.setX(row * stride + col, level - height);
        }
      }
    }
  }

  let lastX = -1, lastZ = -1;
  return (player: Vec3) => {
    const near = Math.abs(player.y - level) < 48;
    let x = near ? cell(player.x, false) : -1;
    let z = near ? cell(player.z, true) : -1;
    if (x === lastX && z === lastZ) return lastX >= 0;
    if (lastX >= 0) replace(lastX, lastZ, false);
    if (wet(x, z)) {
      replace(x, z, true);
      refine(x, z);
      geo.setDrawRange(0, faces.length);
    } else {
      x = z = -1;
      geo.setDrawRange(0, 0);
    }
    lastX = x;
    lastZ = z;
    return lastX >= 0;
  };
}
