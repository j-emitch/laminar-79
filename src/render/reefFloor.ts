import * as THREE from 'three';
import type { TerrainField } from '../sim/terrain';
import type { Vec3 } from '../sim/math';

const CELL = 2;
const HALF = 84;
const WIDTH = 2 * HALF + 1;
const COUNT = WIDTH * WIDTH;
const DETAIL = 32; // refine steep faces within 64 m of the pilot
const DIVISIONS = 8;
const STRIDE = DIVISIONS + 1;
const MAX_PATCHES = (2 * DETAIL) ** 2;

interface Patch {
  x: number;
  z: number;
  heights: Float32Array;
}

function samplePatch(terrain: TerrainField, x: number, z: number): Patch {
  const heights = new Float32Array(STRIDE * STRIDE);
  for (let j = 0; j < STRIDE; j++) {
    for (let i = 0; i < STRIDE; i++) {
      heights[j * STRIDE + i] = terrain.heightAt(x + CELL * i / DIVISIONS, z + CELL * j / DIVISIONS);
    }
  }
  return { x, z, heights };
}

/**
 * Gaia's stacks can rise between two rows of the atmospheric terrain mesh.
 * Keep a world-aligned lattice inside the 165 m underwater sightline and
 * sample the collision surface directly. Shift by whole cells so stationary
 * crests don't swim with the camera. The returned grid belongs to the scene.
 */
export function reefFloor(terrain: TerrainField) {
  const surface = terrain.waterHeightAt(0, 0);
  const grid = new THREE.BufferGeometry();
  const points = new THREE.BufferAttribute(new Float32Array(3 * (COUNT + MAX_PATCHES * STRIDE ** 2)), 3);
  const faces = new THREE.BufferAttribute(new Uint32Array(6 * (COUNT + MAX_PATCHES * DIVISIONS ** 2)), 1);
  grid.setAttribute('position', points.setUsage(THREE.DynamicDrawUsage));
  grid.setIndex(faces.setUsage(THREE.DynamicDrawUsage));
  const xyz = points.array.subarray(0, 3 * COUNT);
  xyz.fill(NaN);
  const patches = new Array<Patch | undefined>(COUNT);
  const fine = new Uint8Array(COUNT);
  let originX = 0, originZ = 0, cursor = 0, indices = 0;

  function quad(a: number, width: number) {
    faces.array[indices++] = a;
    faces.array[indices++] = a + width;
    faces.array[indices++] = a + 1;
    faces.array[indices++] = a + 1;
    faces.array[indices++] = a + width;
    faces.array[indices++] = a + width + 1;
  }

  function edge(a: number, step: number, i: number) {
    return points.getY(a) + (points.getY(a + step) - points.getY(a)) * i / DIVISIONS;
  }

  function triangulate() {
    // A ridge can be narrower than CELL. Include the neighbours of each
    // slope so the crest is still sampled where its two sides converge.
    fine.fill(0);
    for (let z = HALF - DETAIL + 1; z < HALF + DETAIL - 1; z++) {
      for (let x = HALF - DETAIL + 1; x < HALF + DETAIL - 1; x++) {
        const k = z * WIDTH + x;
        const a = points.getY(k), b = points.getY(k + 1);
        const c = points.getY(k + WIDTH), d = points.getY(k + WIDTH + 1);
        const low = Math.min(a, b, c, d);
        if (low > surface || Math.max(a, b, c, d) - low < 0.5) continue;
        for (let row = k - WIDTH; row <= k + WIDTH; row += WIDTH) fine.fill(1, row - 1, row + 2);
      }
    }

    let count = COUNT;
    indices = 0;
    for (let k = 0; k < COUNT - WIDTH; k++) {
      if (k % WIDTH === WIDTH - 1) continue;
      if (!fine[k]) {
        quad(k, WIDTH);
        continue;
      }
      const x = points.getX(k), z = points.getZ(k);
      let patch = patches[k];
      if (!patch || patch.x !== x || patch.z !== z) patch = patches[k] = samplePatch(terrain, x, z);
      for (let j = 0; j < STRIDE; j++) {
        for (let i = 0; i < STRIDE; i++) {
          let h = patch.heights[j * STRIDE + i];
          // Stitch only the outside edge to the adjacent unsplit triangle.
          if (j === 0 && !fine[k - WIDTH]) h = edge(k, 1, i);
          if (j === DIVISIONS && !fine[k + WIDTH]) h = edge(k + WIDTH, 1, i);
          if (i === 0 && !fine[k - 1]) h = edge(k, WIDTH, j);
          if (i === DIVISIONS && !fine[k + 1]) h = edge(k + 1, WIDTH, j);
          if (i < DIVISIONS && j < DIVISIONS) quad(count, STRIDE);
          points.setXYZ(count++, x + CELL * i / DIVISIONS, h, z + CELL * j / DIVISIONS);
        }
      }
    }
    grid.setDrawRange(0, indices);
    points.clearUpdateRanges();
    points.addUpdateRange(0, count * 3);
    faces.clearUpdateRanges();
    faces.addUpdateRange(0, indices);
    faces.needsUpdate = points.needsUpdate = true;
    grid.boundingSphere = null;
  }

  function update(pos: Vec3, active: boolean) {
    const x = Math.round(pos.x / CELL) - HALF;
    const z = Math.round(pos.z / CELL) - HALF;
    if (x !== originX || z !== originZ) {
      // Overlapping rows and columns move together. Check both coordinates
      // below to reject wrapped edges, unfilled slots and jumps on retry.
      const offset = x - originX + WIDTH * (z - originZ);
      xyz.copyWithin(Math.max(0, -3 * offset), Math.max(0, 3 * offset));
      patches.copyWithin(Math.max(0, -offset), Math.max(0, offset));
      originX = x;
      originZ = z;
      cursor = 0;
    }
    if (cursor === COUNT) return;
    // Warm the lattice on approach, then sample only newly exposed strips.
    let budget = active ? COUNT : 800;
    for (; cursor < COUNT; cursor++) {
      const wx = CELL * (x + cursor % WIDTH);
      const wz = CELL * (z + Math.floor(cursor / WIDTH));
      if (xyz[cursor * 3] === wx && xyz[cursor * 3 + 2] === wz) continue;
      if (budget-- === 0) return;
      points.setXYZ(cursor, wx, terrain.heightAt(wx, wz), wz);
    }
    triangulate();
  }
  return { grid, update };
}
