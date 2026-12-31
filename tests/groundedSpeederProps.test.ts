import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { courseClearance, trackClearance } from '../src/render/courseClearance';
import { getClimatePreset } from '../src/sim/climate';
import { getAllParkourCourses } from '../src/sim/parkourRunnerbot';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { sampleRenderedInnerGridHeight } from '../src/sim/surface/surfacePhysicsData';
import { getClimateIdForBiome, getTerrainPreset } from '../src/sim/terrain';
import {
  buildWorldInteractables, createNearestInteractableResult, findNearestInteractable, stepInteractableAction,
} from '../src/sim/worldInteractions';
import {
  buildSpeederPropsGroup, createSpeederPropRuntime, getSpeederPropsForBiome,
} from '../src/surface/speederProps';

describe('grounded speeder equipment', () => {
  for (const { world, biome } of getAllParkourCourses()) {
    it(`${world} has two-way approaches, buried gate feet and low rail plates`, () => {
      const terrain = new RegionTerrain(getTerrainPreset(biome));
      terrain.extended = true;
      const climate = getClimatePreset(getClimateIdForBiome(biome));
      const props = getSpeederPropsForBiome(biome, terrain, climate);
      const runtime = createSpeederPropRuntime(props);
      const tracks = props.filter(p => p.kind === 'skim_rail' || p.kind === 'boost_gate');
      const assets: Array<{ dispose(): void }> = [];
      const material = new THREE.MeshStandardMaterial();
      const scene = buildSpeederPropsGroup(tracks, climate, assets, terrain, material);
      expect(assets).not.toContain(material);
      expect(scene.group.children.length).toBeLessThanOrEqual(3);
      const fixed = scene.group.getObjectByName('speeder_ground_tracks') as THREE.Mesh;
      const points = fixed.geometry.getAttribute('position');
      const clearOfRoute = courseClearance(terrain);
      const clearOfTrack = trackClearance(terrain, climate);
      for (const p of tracks) {
        const gate = p.kind === 'boost_gate', half = p.lengthM / 2;
        const c = Math.cos(p.yawRad), s = Math.sin(p.yawRad);
        const ride = (d: number) => {
          const x = p.pos.x + d * s, z = p.pos.z + d * c;
          const floor = Math.max(terrain.heightAt(x, z), sampleRenderedInnerGridHeight(terrain, x, z),
            terrain.waterHeightAt(x, z));
          expect(clearOfRoute(x, z, 0), p.id).toBe(true);
          expect(clearOfTrack(x, z, .25), p.id).toBe(false);
          return { x, z, y: floor + .85 };
        };
        for (const side of [-1, 1]) {
          runtime.resetCooldowns();
          const d = side * (gate ? 18 : half + 3.3);
          expect(runtime.checkTrigger(ride(-d), ride(d), 31, 0)?.id, p.id).toBe(p.id);
          if (p.onWater) continue;
          // At each post find the lowest vertex of its own footing. On
          // rails check the two edges of the centre plate against the mesh.
          const u = side * (gate ? half : .54);
          const x = p.pos.x + u * c, z = p.pos.z - u * s;
          let bottom = Infinity;
          for (let i = 0; i < points.count; i++) {
            const dx = x - points.getX(i), dz = z - points.getZ(i);
            if (dx * dx + dz * dz < (gate ? 2.4 ** 2 : .05 ** 2)) bottom = Math.min(bottom, points.getY(i));
          }
          const relief = bottom - sampleRenderedInnerGridHeight(terrain, x, z);
          if (gate) expect(relief, p.id).toBeLessThan(-.4);
          else {
            expect(relief, p.id).toBeGreaterThan(.03);
            expect(relief, p.id).toBeLessThan(.12);
          }
        }
      }
      assets.forEach(asset => asset.dispose());
      material.dispose();
    });
  }

  it('keeps the Roche monolith within scanner range and out of the double vault runout', () => {
    const t = new RegionTerrain(getTerrainPreset('orion_ridge'));
    t.extended = true;
    const registry = buildWorldInteractables('roche_slingshot', (x, z) => t.heightAt(x, z), (x, z) => t.waterHeightAt(x, z));
    const runner = { x: 300, y: t.heightAt(300, -80), z: -80 };
    const target = findNearestInteractable(createNearestInteractableResult(), registry, runner, 14, false, 'scanner');
    expect(target.item?.id).toBe('orion_gravity_monolith_n');
    expect(target.canInteract).toBe(true);
    const monolith = target.item!;
    expect(Math.abs(monolith.pos.x - runner.x)).toBeGreaterThan(3);
    for (let i = 0; i < 180; i++) stepInteractableAction(monolith, 1 / 60, true, 'scanner');
    expect(monolith.completed).toBe(true);
  });
});
