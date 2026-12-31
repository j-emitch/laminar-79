import type { TerrainField } from '../terrain';
import { resolveCoursePiece, type ParkourPieceDef, type ResolvedParkourPiece } from './parkourTypes';

// Rows of jointed rock along the old lava flow. Adjacent blocks share a
// vertical face and a tangent so a run can carry across their seams.
// Each row is [centre X, centre Z, strike, width, spacing, heights].
type Row = [number, number, number, number, number, number[]];
const flows: Row[] = [
  [-37, 269, -.26, 3.1, 2.7, [.78, 1.61, 2.3, 3.12, 4.4, 5.1, 2.6]],
  [-42.8, 274, -.26, 4.1, 3.6, [4.9, 6.3, 7.9, 10.4, 8.6, 8.3]],
  [-4, 276, .36, 4.5, 3.3, [3.5, 6.3, 7.2, 4.5, 3.2]],
  // Leave the survey posts (-35,290), (4,288) and arrival pad free.
  [-40.1, 302, .33, 3.7, 3.4, [1.4, 3.6, 4, 6, 8.2, 7.4]],
  [-12, 302, -.21, 3.2, 2.3, [.86, 1.55, 2.4, 3.3, 4.15, 3.45, 3.18]],
  [-9.43, 302.55, -.21, 2.05, 3, [6, 6.7, 8.3, 9.8, 11.1]],
  [-35, 321, -.18, 2.7, 3.1, [1.1, 2.07, 2.8, 3.6, 4.42, 5.1]],
  [-40, 326, -.18, 4.3, 3.8, [6, 9.8, 14.1, 16.2, 14, 8, 12.5]],
  [-11.6, 339, .33, 3.6, 3.6, [2.9, 3.3, 4.15, 6.3, 4.5, 3.9]],
  [-34.6, 353, -.14, 3.6, 2.8, [1, 2.04, 2.6, 5.2, 3.1, 2.4, 1.38]],
  [-43, 361, .24, 5.3, 3.6, [3.1, 7.6, 7, 6.1, 3]],
  [-37.5, 390, .15, 4.1, 3.4, [3.5, 5, 4.1, 3.7, 2.4, 1.7, .9]],
  [21, 401, -.26, 3.5, 2.8, [1.1, 2, 2.95, 3.7, 4.4, 4.7]],
  [28.5, 402, -.26, 5, 4.5, [5.5, 7.5, 9.5, 7, 6.7, 4]],
  [-45, 432, -.83, 5, 3.8, [6.5, 11.1, 11.5, 10, 7.9, 4.6, 2]],
];

export const basaltBeds: readonly ParkourPieceDef[] = flows.flatMap(
  ([cx, cz, yaw, width, depth, heights], row) =>
    heights.map((height, i): ParkourPieceDef => {
      const d = depth * (i - .5 * (heights.length - 1));
      return {
        id: 'vc_column_' + row + '_' + i,
        kind: 'wall', biomeTag: 'obsidian_caldera', materialTag: 'stone',
        x: cx + Math.sin(yaw) * d, z: cz + Math.cos(yaw) * d, yaw,
        width, depth, height, label: 'Basalt column',
      };
    }),
);

export function basaltColumns(terrain: TerrainField): ResolvedParkourPiece[] {
  if (terrain.config.biome !== 'obsidian_caldera') return [];
  const ground = (x: number, z: number) => terrain.heightAt(x, z);
  return basaltBeds.map(def => resolveCoursePiece(def, ground));
}
