import {
  Box3, BufferAttribute, type BufferGeometry, type Camera, DynamicDrawUsage,
  Frustum, Matrix4, type Mesh, Sphere,
} from 'three';
import type { TerrainVisualHandle, WaterVisualHandle } from './environmentBuilders';
import { createRangeUploader } from './rangeUpload';

interface Tile {
  bounds: Box3;
  indices: Uint16Array | Uint32Array;
  rows?: (Uint16Array | Uint32Array)[];
  version: number;
  distance: number;
  offset: number;
  dry: boolean;
}

// All four surfaces are in world space. Keep one mesh and one draw per
// surface, including the views that borrow these grids from underwater.
function prepareGrid(geometry: BufferGeometry, water: boolean, rim: boolean, inland = false) {
  const source = geometry.index;
  const position = geometry.getAttribute('position');
  if (!(position instanceof BufferAttribute) || position.itemSize !== 3 || !source ||
      !(source.array instanceof Uint16Array || source.array instanceof Uint32Array)) return;
  const tiles: Tile[] = [];
  let markEditedTiles: (() => void) | undefined;
  const vertices = position.array;
  const depths = inland ? geometry.getAttribute('aSignedDepth') : undefined;
  // The sum of the four Gerstner amplitudes is under 7 m on every axis.
  // Leave some room for high-speed camera movement and shader rounding.
  const margin = water ? 9 : .1;
  if (rim) {
    // Consecutive faces follow the perimeter. The 2:1 transition bands
    // have a different winding pattern and stride, so use the actual faces.
    const step = 64 * 3;
    for (let start = 0; start < source.count; start += step) {
      const row = source.array.subarray(start, start + step);
      const bounds = new Box3();
      for (let i = 0; i < row.length; i++) {
        const k = row[i] * 3;
        const x = vertices[k], y = vertices[k + 1], z = vertices[k + 2];
        bounds.min.x = Math.min(bounds.min.x, x);
        bounds.min.y = Math.min(bounds.min.y, y);
        bounds.min.z = Math.min(bounds.min.z, z);
        bounds.max.x = Math.max(bounds.max.x, x);
        bounds.max.y = Math.max(bounds.max.y, y);
        bounds.max.z = Math.max(bounds.max.z, z);
      }
      const dry = !!depths && row.every(i => depths.getX(i) < -.5);
      tiles.push({ bounds: bounds.expandByScalar(margin), indices: row, version: -1, distance: 0, offset: -1, dry });
    }
  } else {
    const side = Math.sqrt(position.count), segments = side - 1;
    if (!Number.isInteger(side) || source.count !== segments * segments * 6) return;
    // Single-row spans retain exact transparent water draw order, even
    // where two displaced crests overlap at a grazing camera angle.
    const span = water ? 32 : 16, rowsPerTile = water ? 1 : 16;
    // The inland shader discards signed depths below -.08 m. Keep a
    // conservative apron and group neighbouring dry cells by their actual
    // grid samples, independent of temporary holes in the moving channel.
    function dryAt(i: number) {
      return !!depths && depths.getX(i) < -.5 && depths.getX(i + 1) < -.5 &&
        depths.getX(i + side) < -.5 && depths.getX(i + side + 1) < -.5;
    }
    for (let z = 0; z < segments; z += rowsPerTile) {
      for (let x = 0; x < segments;) {
        const depth = Math.min(segments - z, rowsPerTile);
        let width = Math.min(segments - x, span);
        const dry = dryAt(z * side + x);
        if (depths) {
          let n = 1;
          while (n < width && dryAt(z * side + x + n) === dry) n++;
          width = n;
        }
        const bounds = new Box3();
        const rows: (Uint16Array | Uint32Array)[] = [];
        // X and Z increase monotonically, but an interior peak can be
        // much higher than the corners. Keep live index views for the coast.
        bounds.min.fromArray(vertices, (z * side + x) * 3);
        bounds.max.fromArray(vertices, ((z + depth) * side + x + width) * 3);
        for (let j = z; j <= z + depth; j++) {
          if (!water) {
            for (let i = x; i <= x + width; i++) {
              const y = vertices[(j * side + i) * 3 + 1];
              bounds.min.y = Math.min(bounds.min.y, y);
              bounds.max.y = Math.max(bounds.max.y, y);
            }
          }
          if (j < z + depth) {
            const start = (j * segments + x) * 6;
            rows.push(source.array.subarray(start, start + width * 6));
          }
        }
        // Water spans are already contiguous. Pack the opaque slopes once
        // so changes of draw order cost one copy per tile.
        const indices = depth === 1 ? rows[0] : new Uint32Array(width * depth * 6);
        tiles.push({
          bounds: bounds.expandByScalar(margin), indices, rows: depth === 1 ? undefined : rows,
          version: -1, distance: 0, offset: -1, dry,
        });
        x += width;
      }
    }
    if (!water && source.usage === DynamicDrawUsage) {
      // Keep source order separate from the changing near-to-far draw order.
      // The moving beach cuts short index spans out of the regular land grid.
      const lattice = tiles.slice();
      const columns = Math.ceil(segments / span), pitch = segments * 6;
      markEditedTiles = () => {
        for (const { start, count } of source.updateRanges) {
          for (let i = start; i < start + count;) {
            const row = Math.floor(i / pitch);
            const col = Math.floor((i % pitch) / (span * 6));
            lattice[Math.floor(row / rowsPerTile) * columns + col].offset = -1;
            // A single edit may cross both tile and source-row boundaries.
            i = row * pitch + Math.min((col + 1) * span * 6, pitch);
          }
        }
      };
    }
  }

  // Install the draw buffer once, before the first upload. Prepared regions
  // retain their original index arrays, even on return visits.
  const output = position.count <= 65535 ? new Uint16Array(source.count) : new Uint32Array(source.count);
  const index = new BufferAttribute(output, 1).setUsage(DynamicDrawUsage);
  const upload = createRangeUploader(index);
  geometry.setIndex(index);
  let version = source.version;
  let eyeX = Infinity, eyeZ = Infinity;
  function distanceSquared(tile: Tile) {
    const { min, max } = tile.bounds;
    const x = .5 * (min.x + max.x) - eyeX;
    const z = .5 * (min.z + max.z) - eyeZ;
    return x * x + z * z;
  }
  const nearerFirst = (a: Tile, b: Tile) => a.distance - b.distance;
  return (frustum: Frustum, camera: Camera, sameView: boolean, skipDry: boolean, shell?: Sphere) => {
    if (sameView && source.version === version) return;
    // Opaque slopes can reject distant terrain before its costly material
    // runs. Reorder at most once per half central tile of travel. Rims
    // already run outwards, and water must keep its blending order.
    if (!water && !rim) {
      const x = camera.matrixWorld.elements[12], z = camera.matrixWorld.elements[14];
      if ((x - eyeX) ** 2 + (z - eyeZ) ** 2 >= 64 * 64) {
        eyeX = x;
        eyeZ = z;
        for (const tile of tiles) tile.distance = distanceSquared(tile);
        tiles.sort(nearerFirst);
      }
    }
    let rewriteAll = source.version !== version;
    if (rewriteAll) {
      version = source.version;
      if (markEditedTiles && source.updateRanges.length) {
        markEditedTiles();
        rewriteAll = false;
      }
      // This is now a CPU-only index. Three no longer consumes its ranges.
      source.clearUpdateRanges();
    }
    let count = 0, start = Infinity, end = 0;
    for (const tile of tiles) {
      if ((skipDry && tile.dry) || !frustum.intersectsBox(tile.bounds) ||
          (shell && !tile.bounds.intersectsSphere(shell))) {
        tile.offset = -1;
        continue;
      }
      if (!rewriteAll && tile.offset === count) {
        count += tile.indices.length;
        continue;
      }
      tile.offset = count;
      start = Math.min(start, count);
      // A shore can move while this tile is outside the camera's view.
      if (tile.rows && tile.version !== version) {
        let cursor = 0;
        for (const row of tile.rows) {
          tile.indices.set(row, cursor);
          cursor += row.length;
        }
        tile.version = version;
      }
      output.set(tile.indices, count);
      count += tile.indices.length;
      end = count;
    }
    geometry.setDrawRange(0, count);
    if (end) upload(start, end);
  };
}

/** The planar pass uses the separate low-resolution land mesh, and none
 * of these grids casts shadows. Never crop a shared reflection fallback. */
export function gridVisibility(
  land: Pick<TerrainVisualHandle, 'mesh' | 'reflectionMesh'>,
  water: { mesh: Mesh; uniforms?: WaterVisualHandle['uniforms'] } | null,
  rims: readonly Mesh[],
) {
  const inland = water?.uniforms?.uHasOcean?.value === 0;
  const selectors = [
    land.mesh.geometry !== land.reflectionMesh?.geometry && prepareGrid(land.mesh.geometry, false, false),
    water && prepareGrid(water.mesh.geometry, true, false, inland),
    ...rims.map(rim => prepareGrid(rim.geometry, rim.userData.isOuterWater, true, inland && rim.userData.isOuterWater)),
  ];
  const frustum = new Frustum(), projection = new Matrix4(), last = new Matrix4();
  const lastShell = new Sphere();
  let previousDry: boolean | undefined;
  return (camera: Camera, shell?: Sphere) => {
    // The underside borrows the same geometry with a different material.
    const skipDry = inland && water?.mesh.visible === true && water.uniforms?.uHasOcean?.value === 0;
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const sameView = previousDry === skipDry && last.equals(projection) &&
      (shell ? lastShell.equals(shell) : lastShell.isEmpty());
    if (!sameView) {
      frustum.setFromProjectionMatrix(projection);
      last.copy(projection);
      previousDry = skipDry;
      if (shell) lastShell.copy(shell);
      else lastShell.makeEmpty();
    }
    for (const select of selectors) if (select) select(frustum, camera, sameView, skipDry, shell);
  };
}
