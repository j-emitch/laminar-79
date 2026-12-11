import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { buildDepthScenery } from '../src/render/depthScenery';
import { TerrainField, type TerrainBiomeId } from '../src/sim/terrain';

describe('submerged encounter ownership', () => {
  const regions: TerrainBiomeId[] = ['saturnia_spires', 'calypso_canyon', 'orrery_lab'];
  it.each(regions)('restores surface and disposes only owned GPU resources in %s', biome => {
    const air = new THREE.Group();
    const bed = new THREE.Mesh();
    const water = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial());
    const depth = buildDepthScenery(new TerrainField({ biome }), bed, water, new THREE.Vector3(0, 1, 0));
    air.add(bed, water, depth.root);
    expect(depth.root.visible).toBe(false);
    const pos = new THREE.Vector3(0, 30, 275);
    depth.update(pos, 1, 10);
    expect([depth.root.visible, bed.visible, water.visible]).toEqual([true, false, false]);
    const geometry = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const instances: THREE.InstancedMesh[] = [];
    depth.root.traverse(obj => {
      if (obj instanceof THREE.InstancedMesh) instances.push(obj);
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
        geometry.add(obj.geometry);
        materials.add(obj.material);
      }
    });
    expect([...geometry].some(g => g instanceof THREE.TubeGeometry)).toBe(biome === 'saturnia_spires');
    expect(instances[0].count).toBeGreaterThan(0);
    expect(geometry.delete(bed.geometry)).toBe(true);
    expect(water.children.length).toBe(biome === 'saturnia_spires' ? 1 : 0);
    const glints = water.children[0];
    if (glints instanceof THREE.Mesh) materials.add(glints.material);
    const surface = vi.spyOn(water.geometry, 'dispose');
    const borrowed = vi.spyOn(bed.geometry, 'dispose');
    const owned = [...materials, ...geometry, ...instances].map(resource => vi.spyOn(resource, 'dispose'));
    depth.update(pos, 2, 0);
    expect([depth.root.visible, bed.visible, water.visible]).toEqual([false, true, true]);
    depth.update(pos, 3, 12);
    depth.dispose();
    expect(air.children).toEqual([bed, water]);
    expect(bed.visible && water.visible).toBe(true);
    expect(water.children).toHaveLength(0);
    expect(surface).not.toHaveBeenCalled();
    expect(borrowed).not.toHaveBeenCalled();
    for (const dispose of owned) expect(dispose).toHaveBeenCalledOnce();
  });
});
