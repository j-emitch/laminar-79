import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh, StaticDrawUsage } from 'three';
import { clamp, smoothstep, type Vec3 } from '../sim/math';
import { getPrimaryDockOrigin } from '../sim/surface/shoreDocksData';
import type { TerrainField } from '../sim/terrain';

export const COAST = 'Local volcanic shore';
const radius = 2;

// Nested sampling gives the pilot's cell twice the detail of its
// neighbours. Shared dyadic coordinates survive a one-cell shift.
function lattice(divisions: number[]) {
  const cells = divisions.length;
  const axis = divisions.flatMap((n, cell) => Array.from({ length: n }, (_, i) => cell + i/n)).concat(cells);
  const stride = axis.length;
  const reuse = Array.from({ length: 2 * cells + 1 }, (_, k) =>
    axis.map(v => axis.indexOf(v + k - cells)));
  return { divisions, cells, axis, stride, end: stride - 1, size: stride * stride, reuse, none: axis.map(() => -1) };
}
const beach = lattice([4, 8, 16, 8, 4]);
const delta = lattice([2, 8, 8, 2]);
// The delta cells are much longer along the current. Spend the same
// number of samples closer to the tip, retaining every coarse edge.
const deltaZ = delta.axis.map(v => {
  const d = v - radius;
  return Math.abs(d) < 1 ? radius + d * (0.18 + 0.82 * Math.abs(d)) : v;
});

/** Low islets near the delta quay can be just a single point on the coarse
 * grid. Find the nearest isolated crest with a fully submerged border. */
function deltaShoal(grid: ReturnType<BufferGeometry['getAttribute']>, cols: number, level: number) {
  const dock = getPrimaryDockOrigin('calypso_canyon');
  if (!dock) return;
  let best = 112 * 112;
  let result: { x: number; z: number } | undefined;
  for (let j = radius; j < cols - radius; ++j) {
    const dz = grid.getZ(j * cols) - dock.z;
    if (dz * dz >= best) continue;
    for (let i = radius; i < cols - radius; ++i) {
      const k = j * cols + i;
      const dx = grid.getX(k) - dock.x;
      const distance = dx * dx + dz * dz;
      if (distance >= best) continue;
      const h = grid.getY(k);
      if (h < level || h > level + 5 || h < grid.getY(k - 1) || h < grid.getY(k + 1) ||
          h < grid.getY(k - cols) || h < grid.getY(k + cols)) continue;
      let rim = -Infinity;
      for (let d = -radius; d <= radius; ++d) {
        rim = Math.max(rim, grid.getY(k + d - cols * radius), grid.getY(k + d + cols * radius),
          grid.getY(k + d * cols - radius), grid.getY(k + d * cols + radius));
      }
      if (rim > level - 1) continue;
      best = distance;
      result = { x: i - radius, z: j - radius };
    }
  }
  return result;
}

/**
 * A volcanic stack can cross a whole coarse cell. Replace only the 5 × 5 cells
 * around the pilot when they span a steep Pelagia beach. Calypso's lower
 * shoal uses a smaller fixed grid, built once for the encounter. Keep the same
 * outer edge and coarse lighting. Both sides of the water borrow this
 * geometry. The prepared region's index must survive the next visit.
 */
export function coastalPatch(terrain: TerrainField, land: Mesh, resources: Array<{ dispose(): void }>) {
  const river = terrain.config.biome === 'calypso_canyon';
  if (!river && terrain.config.biome !== 'saturnia_spires') return;
  const { divisions, cells, axis, stride, end, size, reuse, none } = river ? delta : beach;
  const axisZ = river ? deltaZ : axis;
  const base = land.geometry;
  const grid = base.getAttribute('position');
  const cols = Math.sqrt(grid.count), segs = cols - 1;
  const original = base.index;
  if (!original || !Number.isInteger(cols) || segs < cells) return;
  const level = terrain.config.waterLevel ?? -999;
  const shoal = river ? deltaShoal(grid, cols, level) : undefined;
  if (river && !shoal) return;
  const usage = river ? StaticDrawUsage : DynamicDrawUsage;
  const patch = new BufferGeometry();
  const mesh = new Mesh(patch, land.material);
  mesh.name = COAST;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = river;
  land.add(mesh);
  resources.push(patch);

  const attrs = Object.entries(base.attributes).map(([key, source]) => {
    const n = source.itemSize;
    const target = new BufferAttribute(new Float32Array(size * n), n).setUsage(usage);
    patch.setAttribute(key, target);
    return { key, source: source.array, target, n };
  });
  const pos = patch.getAttribute('position'), detail = patch.getAttribute('aDetail');
  const faces = new Uint16Array(end * end * 6);
  let cursor = 0;
  for (let j = 0; j < end; j++) for (let i = 0; i < end; i++) {
    const a = j * stride + i;
    faces[cursor++] = a;
    faces[cursor++] = a + stride;
    faces[cursor++] = a + 1;
    faces[cursor++] = a + 1;
    faces[cursor++] = a + stride;
    faces[cursor++] = a + stride + 1;
  }
  patch.setIndex(new BufferAttribute(faces, 1));
  patch.setDrawRange(0, 0);
  const index = original.clone().setUsage(usage);
  base.setIndex(index);

  function cell(value: number, alongZ: boolean) {
    let lo = 0, hi = segs;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      const v = alongZ ? grid.getZ(mid * cols) : grid.getX(mid);
      if (value < v) hi = mid;
      else lo = mid;
    }
    return lo - radius;
  }

  function crossesCoast(x: number, z: number) {
    if (x < 0 || z < 0 || x + cells > segs || z + cells > segs) return false;
    let low = Infinity, high = -Infinity;
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) {
      const h = grid.getY((z + j) * cols + x + i);
      low = Math.min(h, low);
      high = Math.max(h, high);
    }
    return low < level + 6.5 && high > level - 6.5 && high - low > 10;
  }

  // Hide just the covered coarse faces. Degenerate triangles keep row
  // offsets stable so the same small ranges can be restored on departure.
  function cover(x: number, z: number, hide: boolean) {
    for (let j = 0; j < cells; j++) {
      const start = ((z + j) * segs + x) * 6;
      const stop = start + cells * 6;
      if (hide) index.array.fill(0, start, stop);
      else index.array.set(original!.array.subarray(start, stop), start);
      index.addUpdateRange(start, stop - start);
    }
    index.needsUpdate = true;
  }

  // Centre one sample beneath the hull. On a steep face even a one-metre
  // interval can hide the first rock strike. Move sampling coordinates
  // only, then evaluate the same immutable bed as the contact solver.
  // Taper the shift through adjacent samples so no triangle can flip.
  const fixed = new Float32Array(size * 3);
  let anchor = -1, lastX = NaN, lastZ = NaN;
  function moveSamples(k: number, dx: number, dz: number, restore: boolean) {
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const n = k + i + j * stride;
      const weight = (1 - .5 * Math.abs(i)) * (1 - .5 * Math.abs(j));
      const x = fixed[3*n] + dx * weight, z = fixed[3*n+2] + dz * weight;
      const y = restore ? fixed[3*n+1] : terrain.heightAt(x, z);
      pos.setXYZ(n, x, y, z);
      detail.setX(n, clamp((y - terrain.config.baseAltitude) / terrain.config.maxRelief, 0, 1));
      detail.setW(n, level - y);
    }
  }

  const first = divisions[0] + divisions[1], last = first + divisions[radius];
  function follow(pilot: Vec3) {
    if (anchor !== -1 && lastX === pilot.x && lastZ === pilot.z) return;
    lastX = pilot.x;
    lastZ = pilot.z;
    if (anchor !== -1) moveSamples(anchor, 0, 0, true);
    const u = (pilot.x - pos.getX(first)) / (pos.getX(last) - pos.getX(first));
    const v = (pilot.z - pos.getZ(first * stride)) / (pos.getZ(last * stride) - pos.getZ(first * stride));
    const i = first + Math.round(clamp(u, 0, 1) * divisions[radius]);
    const j = first + Math.round(clamp(v, 0, 1) * divisions[radius]);
    anchor = j * stride + i;
    moveSamples(anchor, pilot.x - pos.getX(anchor), pilot.z - pos.getZ(anchor), false);
    updateNormals();
  }

  function updateNormals() {
    patch.computeVertexNormals();
    patch.computeBoundingSphere();
    const normals = patch.getAttribute('normal');
    for (let k = 0; k < size; k++) detail.setY(k, 1 - normals.getY(k));
    pos.needsUpdate = true;
    detail.needsUpdate = true;
  }

  let heights = new Float32Array(size), next = new Float32Array(size);
  let prevX = -Infinity, prevZ = -Infinity, active = false;
  function refresh(x: number, z: number, pilot?: Vec3) {
    if (x === prevX && z === prevZ) {
      if (active && pilot) follow(pilot);
      return;
    }
    if (active) cover(prevX, prevZ, false);
    anchor = -1;
    const sx = active ? reuse[x - prevX + cells] ?? none : none;
    const sz = active ? reuse[z - prevZ + cells] ?? none : none;
    prevX = x;
    prevZ = z;
    active = river || crossesCoast(x, z);
    patch.setDrawRange(0, active ? faces.length : 0);
    if (!active) return;
    cover(x, z, true);
    for (let j = 0; j <= end; j++) for (let i = 0; i <= end; i++) {
      const k = j * stride + i;
      const u = Math.min(cells - 1, Math.floor(axis[i]));
      const v = Math.min(cells - 1, Math.floor(axisZ[j]));
      const a = (z + v) * cols + x + u;
      const fu = axis[i] - u, fv = axisZ[j] - v;
      const diagonal = fu + fv > 1;
      const corner = diagonal ? a + cols + 1 : a;
      const b = diagonal ? 1 - fv : fu, c = diagonal ? 1 - fu : fv;
      for (const attr of attrs) {
        const { source, target, n, key } = attr;
        if (key === 'normal') continue;
        for (let d = 0; d < n; d++) {
          target.array[k*n+d] = (1-b-c)*source[corner*n+d] + b*source[(a+1)*n+d] + c*source[(a+cols)*n+d];
        }
      }
      // The fixed shoal never reuses its perimeter on a later move.
      // Its rim and original coarse vertices already have exact heights.
      const weight = smoothstep(0, divisions[0], Math.min(i, j, end-i, end-j));
      if (river && (weight === 0 || (fu === 0 && fv === 0))) continue;
      // Shift the cached samples by whole coarse cells. A one-cell
      // crossing only needs a new strip, even in a steep bank.
      const h = next[k] = sx[i] >= 0 && sz[j] >= 0
        ? heights[sz[j] * stride + sx[i]] : terrain.heightAt(pos.getX(k), pos.getZ(k));
      const y = pos.getY(k) + (h - pos.getY(k)) * weight;
      pos.setY(k, y);
      detail.setX(k, clamp((y - terrain.config.baseAltitude) / terrain.config.maxRelief, 0, 1));
      detail.setW(k, level - y);
    }
    [heights, next] = [next, heights];
    if (pilot) {
      fixed.set(pos.array);
      follow(pilot);
    } else updateNormals();
    for (const { target } of attrs) target.needsUpdate = true;
  }
  if (shoal) {
    refresh(shoal.x, shoal.z);
    return;
  }
  return (pilot: Vec3) => {
    const x = pilot.y > level + 180 ? -1 : cell(pilot.x, false);
    const z = x < 0 ? -1 : cell(pilot.z, true);
    refresh(x, z, pilot);
  };
}
