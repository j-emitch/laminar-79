import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { region } from '../src/campaign/expedition';
import { waterCurrent } from '../src/sim/depths';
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
    expect(geometry.delete(bed.geometry)).toBe(biome !== 'orrery_lab');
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

it.each([
  ['free_flight', 0, 940],
  ['velvet_shear', 160, 700],
  ['twin_mirrors', 0, 280],
] as const)('bends rooted fronds and drifts suspension with local flow on %s', (id, x, z) => {
  const terrain = new TerrainField(region(id).terrainConfig);
  const depth = buildDepthScenery(terrain, new THREE.Mesh(), new THREE.Mesh(), new THREE.Vector3(0, 1, 0));
  const forest = depth.root.children.find(obj => obj instanceof THREE.InstancedMesh);
  if (!forest || !(forest.material instanceof THREE.ShaderMaterial)) throw Error('missing underwater forest');
  const flow = forest.geometry.getAttribute('flow');
  const { tide, drift } = forest.material.uniforms;
  const camera = new THREE.Vector3(x, terrain.waterHeightAt(x, z) - 10, z);
  const matrix = new THREE.Matrix4();
  const root = new THREE.Vector3();
  for (const time of [2.13, 8.67]) {
    depth.update(camera, time, 10);
    const before = drift.value.clone();
    depth.update(camera, time + 0.05, 10);
    const current = waterCurrent(terrain.config.biome, camera, time + 0.05);
    expect(drift.value.distanceTo(before.addScaledVector(current, 0.05))).toBeLessThan(1e-6);
    let visible = 0;
    for (let i = 0; i < forest.count; i++) {
      forest.getMatrixAt(i, matrix);
      root.setFromMatrixPosition(matrix);
      if (root.distanceTo(camera) > 85 || root.z > z) continue;
      const local = waterCurrent(terrain.config.biome, root, time);
      const phase = Math.sin(tide.value.x * time + tide.value.y * root.z);
      expect(flow.getX(i) + flow.getZ(i) * phase).toBeCloseTo(local.x, 4);
      expect(flow.getY(i) + flow.getW(i) * phase).toBeCloseTo(local.z, 4);
      visible++;
    }
    expect(visible).toBeGreaterThan(10);
  }
  depth.dispose();
});

it('occludes the airborne survey plume at the physical waterline while leaving the submerged vent visible', () => {
  const terrain = new TerrainField(region('twin_mirrors').terrainConfig);
  const depth = buildDepthScenery(terrain, new THREE.Mesh(), new THREE.Mesh(), new THREE.Vector3(0, 1, 0));
  const surface = terrain.waterHeightAt(0, 100);
  const underside = depth.root.children.find(obj => obj instanceof THREE.Mesh && obj.geometry instanceof THREE.PlaneGeometry);
  if (!(underside instanceof THREE.Mesh)) throw Error('missing waterline');
  for (const z of [220, 165]) {
    const eye = new THREE.Vector3(0, surface - 18, z);
    depth.update(eye, 2, 18);
    depth.root.updateMatrixWorld();
    const aim = (y: number) => {
      const ray = new THREE.Vector3(0, surface + y, 100).sub(eye);
      return new THREE.Raycaster(eye, ray.clone().normalize(), 0, ray.length()).intersectObject(underside);
    };
    expect(aim(5)[0].point.y).toBeCloseTo(surface);
    expect(aim(-3)).toHaveLength(0);
  }
  depth.dispose();
});

it('resolves narrow Gaia crests on approach, after lateral shifts and on a return from a distant reef', () => {
  const terrain = new TerrainField(region('free_flight').terrainConfig);
  const water = new THREE.Mesh(), bed = new THREE.Mesh();
  const depth = buildDepthScenery(terrain, bed, water, new THREE.Vector3(0, 1, 0));
  const camera = new THREE.Vector3(0, 30, 940);
  const height = vi.spyOn(terrain, 'heightAt');
  for (let i = 0; i < 50; i++) depth.update(camera, i / 60, 0);
  const floor = depth.root.getObjectByName('Seabed');
  if (!(floor instanceof THREE.Mesh)) throw Error('missing reef floor');
  height.mockClear();
  camera.set(0, 16, 938);
  depth.update(camera, 1, 10);
  // The central peaks sit in a gap of over 20 m in the atmospheric mesh.
  expect(height.mock.calls.length).toBeLessThanOrEqual(200);
  expect(height.mock.calls.length).toBeGreaterThan(0);
  height.mockRestore();
  const ray = new THREE.Raycaster();
  for (const [x, z] of [[0, 938], [-21, 826], [12, 808], [630, 1100], [8, 864]]) {
    camera.set(x, 16, z);
    depth.update(camera, 2, 10);
    if (x === 630) continue;
    for (const [rx, rz] of [[-10, 790], [-12, 788], [0, 820], [18, 850]]) {
      ray.set(new THREE.Vector3(rx, 300, rz), new THREE.Vector3(0, -1, 0));
      const contact = ray.intersectObject(floor)[0];
      expect(contact.point.y).toBeCloseTo(terrain.heightAt(rx, rz), 4);
    }
  }
  depth.dispose();
});

it('shows the first collidable face at keel height between Gaia grid rows from either heading', () => {
  const terrain = new TerrainField(region('free_flight').terrainConfig);
  const depth = buildDepthScenery(terrain, new THREE.Mesh(), new THREE.Mesh(), new THREE.Vector3(0, 1, 0));
  const floor = depth.root.getObjectByName('Seabed');
  if (!(floor instanceof THREE.Mesh)) throw Error('missing reef floor');
  const ray = new THREE.Raycaster();
  // First three rays bracket the stock Drifter's x at impact on the 106 m/s approach.
  for (const [x, z, keel, yaw] of [
    [-3.1645, 791.4, 9.43, 0], [-4.1645, 791.4, 9.43, 0], [-2.1645, 791.4, 9.43, 0],
    // These two grazing intersections are only about 7.5 cm wide.
    [16.485, 790.97, 7.54, 0], [18.165, 792.33, 10.60, Math.PI + 0.214],
    [-3.1645, 791.4, 9.43, -0.198], [-8.35, 790.5, 13.25, Math.PI - 0.3],
    [23.27, 794.99, 14.9, 0.31], [24.28, 794.99, 12.7, -0.29], [-7.03, 790.87, 20.1, Math.PI + 0.39],
    [23.27, 794.99, 14.9, Math.PI / 2], [-6.1, 790.5, 11.8, -Math.PI / 2],
  ]) {
    const dir = new THREE.Vector3(Math.sin(yaw), 0, -Math.cos(yaw));
    const from = new THREE.Vector3(x, keel, z).addScaledVector(dir, -10);
    let distance = 0;
    while (distance < 20 && terrain.heightAt(from.x + dir.x * distance, from.z + dir.z * distance) < keel) {
      distance += 0.01;
    }
    expect(distance).toBeGreaterThan(5);
    expect(distance).toBeLessThan(15);
    for (const back of [38, 0]) {
      depth.update(from.clone().addScaledVector(dir, -back), 2, 12);
      ray.set(from, dir);
      const face = ray.intersectObject(floor)[0];
      expect(Math.abs(face.distance - distance)).toBeLessThan(0.1);
    }
  }
  depth.dispose();
});
