import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import { getClimatePreset } from '../src/sim/climate';
import { getClimateIdForBiome, getTerrainPreset, TerrainField } from '../src/sim/terrain';

describe('arch flight clearance', () => {
  for (const biome of [
    'aurelia_mesa', 'orion_ridge', 'aurora_fjord', 'orrery_lab',
    'hyperion_trench', 'obsidian_caldera', 'calypso_canyon',
  ] as const) {
    it(`${biome} keeps both piers and an open passage through every arch`, () => {
      const terrain = new TerrainField(getTerrainPreset(biome));
      terrain.extended = true;
      const climate = getClimatePreset(getClimateIdForBiome(biome));
      const arches = terrain.placeLandmarksForBiome().filter(l =>
        l.kind === 'ice_arch' || l.kind === 'desert_arch' || l.kind === 'karst_bridge');
      const resources: Array<{ dispose(): void }> = [];
      try {
        const scene = buildScenicLandmarksAndLife(arches, terrain, climate, resources)!;
        scene.group.updateMatrixWorld(true);
        const surfaces: THREE.Mesh[] = [];
        scene.group.traverse(o => {
          if (!(o instanceof THREE.Mesh)) return;
          const attributes = ['aArchT', 'aTipFrac', 'aSway', 'aHFrac'];
          if (attributes.some(key => o.geometry.hasAttribute(key))) surfaces.push(o);
          if (o.geometry.hasAttribute('aArchT')) {
            // Preserve the shared rock grid when it is batched with the footings.
            const { index, attributes: { position } } = o.geometry as THREE.BufferGeometry;
            expect(index!.count).toBeGreaterThan(position.count);
            expect(index!.array.every(i => i < position.count)).toBe(true);
          }
        });
        expect(arches.length).toBeGreaterThan(0);
        for (const { id, yaw, pos, span, height } of arches) {
          // Check the submitted meshes, including the ice fringe, vines and canopy.
          const local = new THREE.Matrix4().makeRotationY(yaw).setPosition(pos.x, pos.y, pos.z);
          const ray = new THREE.Raycaster(undefined, undefined, 0, span);
          ray.ray.direction.set(0, 0, -1).transformDirection(local);
          const hits = (across: number, up: number) => {
            ray.ray.origin.set(span * across, height * up, span * 0.5).applyMatrix4(local);
            return ray.intersectObjects(surfaces, false).length > 0;
          };
          for (const side of [-1, 1]) expect(hits(side * 0.47, 0.34), id).toBe(true);
          expect(hits(0, 1.04), id).toBe(true);
          for (const x of [-0.17, 0, 0.17]) {
            for (const h of [0.12, 0.38, 0.68, 1.36]) expect(hits(x, h), id).toBe(false);
          }
        }
      } finally {
        for (const item of resources) item.dispose();
      }
    });
  }
});
