import { Vector4 } from 'three';
import { CLOUD_FIELD_SPAN, type CloudCellDef } from '../sim/climate';

// The 8×8 grid moves with the same wind as all 24 shadows. Each tile
// holds up to six 1-based indices in a positive integer. Empty slots
// are zero. Unusually crowded tiles fall back to the full list.
const SIDE = 8;
const HALF = CLOUD_FIELD_SPAN / (2 * SIDE);

function nearestEdge(delta: number): number {
  const wrapped = delta - Math.round(delta / CLOUD_FIELD_SPAN) * CLOUD_FIELD_SPAN;
  // Leave a metre of overlap for float32 wrapping on long flights.
  return Math.max(0, Math.abs(wrapped) - HALF - 1);
}

/** Input layout is (centre X, centre Z, inverse radius X, inverse radius Z). */
function cloudShadowBins(cells: readonly Vector4[]): Int32Array {
  const bins = new Int32Array(SIDE * SIDE);
  for (let z = 0; z < SIDE; z++) {
    const cz = (2 * z + 1 - SIDE) * HALF;
    for (let x = 0; x < SIDE; x++) {
      const cx = (2 * x + 1 - SIDE) * HALF;
      let list = 0;
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        if (cell.z <= 0.00001) continue;
        const dx = nearestEdge(cell.x - cx) * cell.z;
        const dz = nearestEdge(cell.y - cz) * cell.w;
        if (dx * dx + dz * dz > 1) continue;
        if (list >>> 25) {
          list = -1;
          break;
        }
        list = (list << 5) | (i + 1);
      }
      bins[z * SIDE + x] = list;
    }
  }
  return bins;
}

/** Terrain, water and foliage share the first 24 major cloud cores. */
export function cloudShadowUniforms(allCells: readonly CloudCellDef[]) {
  const primary = allCells.filter(cell => cell.stratum === 0);
  const source = primary.length ? primary : allCells;
  const cells: Vector4[] = [];
  for (let i = 0; i < 24; i++) {
    const cell = source[i];
    cells.push(cell ? new Vector4(
      cell.cx, cell.cz,
      1 / Math.max(45, cell.radiusX * 1.15),
      1 / Math.max(45, cell.radiusZ * 1.15),
    ) : new Vector4(99999, 99999, 0, 0));
  }
  return {
    uCloudCells: { value: cells },
    uCloudBins: { value: cloudShadowBins(cells) },
  };
}
