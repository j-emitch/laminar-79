import * as THREE from 'three';
import type { TerrainField } from '../sim/terrain';
import type { Vec3 } from '../sim/math';

const CELL = 2;
const HALF = 84;
const WIDTH = 2 * HALF + 1;

/**
 * Gaia's stacks can rise between two rows of the atmospheric terrain mesh.
 * Keep a world-aligned lattice inside the 165 m underwater sightline and
 * sample the collision surface directly. Shift by whole cells so stationary
 * crests don't swim with the camera. The returned grid belongs to the scene.
 */
export function reefFloor(terrain: TerrainField) {
  const grid = new THREE.PlaneGeometry(1, 1, WIDTH - 1, WIDTH - 1);
  const points = grid.getAttribute('position');
  const xyz = points.array;
  xyz.fill(NaN);
  let originX = 0, originZ = 0, cursor = 0;
  function update(pos: Vec3, active: boolean) {
    const x = Math.round(pos.x / CELL) - HALF;
    const z = Math.round(pos.z / CELL) - HALF;
    if (x !== originX || z !== originZ) {
      // Overlapping rows and columns move together. Check both coordinates
      // below to reject wrapped edges, unfilled slots and jumps on retry.
      const offset = 3 * (x - originX + WIDTH * (z - originZ));
      xyz.copyWithin(Math.max(0, -offset), Math.max(0, offset));
      originX = x;
      originZ = z;
      cursor = 0;
    }
    if (cursor === points.count) return;
    // Warm the lattice on the approach. Once caught up, only the newly
    // exposed strips need height queries (169 per axial two-metre step).
    let budget = active ? points.count : 800;
    for (; cursor < points.count; cursor++) {
      const wx = CELL * (x + cursor % WIDTH);
      const wz = CELL * (z + Math.floor(cursor / WIDTH));
      if (xyz[cursor * 3] === wx && xyz[cursor * 3 + 2] === wz) continue;
      if (budget-- === 0) return;
      points.setXYZ(cursor, wx, terrain.heightAt(wx, wz), wz);
    }
    points.needsUpdate = true;
    grid.boundingSphere = null;
  }
  return { grid, update };
}
