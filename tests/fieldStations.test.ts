import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { ON_FOOT_BASE_FOV_DEG } from '../src/cockpit/headKinematics';
import { buildFieldStation } from '../src/render/fieldStations';
import { getClimatePreset } from '../src/sim/climate';
import { GravityField } from '../src/sim/gravity';
import { getAllParkourCourses } from '../src/sim/parkourRunnerbot';
import { getWorldLandingDocks, sampleDockSurface } from '../src/sim/surface/shoreDocksData';
import { sideRoute } from '../src/sim/surface/sideRoutes';
import { TerrainField, getClimateIdForBiome, getTerrainPreset } from '../src/sim/terrain';

describe('field stations', () => {
  it('seats starter lamps in the launch decks and drives a single sweep from the course clock', () => {
    const course = getAllParkourCourses().find(c => c.world === 'calibration')!;
    const lane = sideRoute(course, new TerrainField(getTerrainPreset(course.biome)));
    const station = buildFieldStation(course, lane)!;
    try {
      const decks = [...course.pieces, ...lane].filter(p => p.kind === 'ledge');
      const mesh = station.group.getObjectByName('survey_station') as THREE.Mesh;
      const { position, aFieldFinish } = mesh.geometry.attributes;
      const delays = new Set<number>();
      for (let i = 0; i < position.count; i++) {
        const response = aFieldFinish.getW(i);
        if (response <= .75) continue;
        delays.add(response);
        expect(decks.some(({ obb, deckY }) => {
          const dx = position.getX(i) - obb.cx, dz = position.getZ(i) - obb.cz;
          return Math.abs(dx * obb.rx + dz * obb.rz) < obb.hx &&
            Math.abs(dx * obb.fx + dz * obb.fz) < obb.hz &&
            Math.abs(position.getY(i) - deckY) < .02;
        })).toBe(true);
      }
      expect(delays.size).toBeGreaterThan(3);
      const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' } as unknown as THREE.WebGLProgramParametersWithUniforms;
      station.equipmentMaterial.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      const clock = (elapsed?: number, pureFlow = false) => {
        const { x, y, z } = course.startPos;
        station.update(x, y, z, 63.4, pureFlow, undefined, undefined, elapsed);
        return shader.uniforms.uFieldLighting.value.z;
      };
      expect(clock()).toBeLessThan(0);
      expect(clock(.38)).toBe(.38);
      expect(clock(.38, true)).toBeLessThan(0);
      expect(clock(34)).toBeLessThan(0);
      expect(clock(0)).toBe(0);
      expect(clock()).toBeLessThan(0);
    } finally {
      station.dispose();
    }
  });

  for (const course of getAllParkourCourses()) {
    it(`${course.world} stays clear of the bypass and retires its entire render batch`, () => {
      const terrain = new TerrainField(getTerrainPreset(course.biome));
      const climate = getClimatePreset(getClimateIdForBiome(course.biome));
      const docks = getWorldLandingDocks(course.biome, terrain, climate);
      const lane = sideRoute(course, terrain);
      const wall = lane.find(p => p.kind === 'wall' || p.kind === 'ice_wall')!.obb;
      const station = buildFieldStation(course, lane, docks)!;
      const site = new THREE.Group();
      site.add(station.group);
      const { x, y, z } = course.startPos;
      const side = Math.sign((wall.cx - x) * wall.rx + (wall.cz - z) * wall.rz);
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      let calls = 0, triangles = 0;
      station.update(x, y, z, 0, false);
      site.traverseVisible(o => { if (o instanceof THREE.Mesh) calls++; });
      site.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        const geometry: THREE.BufferGeometry = object.geometry;
        triangles += (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
        expect(object.castShadow).toBe(false);
        expect(object.frustumCulled).toBe(true);
        for (const attr of Object.values(geometry.attributes)) {
          expect(attr.array.every(Number.isFinite)).toBe(true);
          expect(attr.count).toBe(geometry.getAttribute('position').count);
        }
        // A point swatch can turn solid paint into black speckles on
        // anisotropic drivers. Every triangle needs a finite UV footprint.
        const uv = geometry.getAttribute('uv'), index = geometry.index!;
        let minArea = Infinity;
        for (let i = 0; i < index.count; i += 3) {
          const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
          const area = (uv.getX(b) - uv.getX(a)) * (uv.getY(c) - uv.getY(a))
            - (uv.getX(c) - uv.getX(a)) * (uv.getY(b) - uv.getY(a));
          minArea = Math.min(minArea, Math.abs(area));
        }
        expect(minArea).toBeGreaterThan(0);
        geometries.add(geometry);
        materials.add(object.material);
      });
      expect(calls).toBeGreaterThan(0);
      expect(geometries.size).toBeLessThanOrEqual(3);
      expect(triangles).toBeLessThanOrEqual(6000);
      expect(materials.size).toBe(1);

      const part = site.getObjectByName('survey_instrument') as THREE.Mesh;
      const position = part.geometry.getAttribute('position');
      const point = new THREE.Vector3();
      const camera = new THREE.PerspectiveCamera(ON_FOOT_BASE_FOV_DEG, 16 / 9, 0.12, 1000);
      camera.position.set(x, Math.max(y, terrain.waterHeightAt(x, z)) + 1.62, z);
      camera.rotation.y = course.startYaw;
      camera.updateMatrixWorld();
      const initial = new THREE.Matrix4();
      const gravity = course.world === 'roche_slingshot'
        ? new GravityField(ENCOUNTERS.find(e => e.id === course.world)!.planetarySystem)
        : undefined;
      const pollux = gravity?.bodies.find(body => body.id === 'pollux_79');
      if (gravity) expect(pollux).toBeDefined();
      const duration = pollux ? 2 * Math.PI / Math.abs(pollux.orbitSpeed) : 31;
      let clearance = Infinity, edge = 0;
      for (let t = 0; t < duration; t += 0.5) {
        gravity?.step(t);
        station.update(x, y, z, t, true, undefined, gravity?.bodies);
        site.updateMatrixWorld(true);
        if (!t) initial.copy(part.matrixWorld);
        if (pollux) {
          // Even on the mirrored bank, the feed points at the moving moon.
          const toMoon = new THREE.Vector3().copy(pollux.pos).sub(point.setFromMatrixPosition(part.matrixWorld)).normalize();
          const axis = point.set(0, 0, 1).transformDirection(part.matrixWorld);
          expect(axis.dot(toMoon)).toBeCloseTo(1, 8);
        }
        for (let i = 0; i < position.count; i++) {
          point.fromBufferAttribute(position, i).applyMatrix4(part.matrixWorld);
          const lateral = (point.x - wall.cx) * wall.rx + (point.z - wall.cz) * wall.rz;
          clearance = Math.min(clearance, side * lateral - wall.hx);
          point.project(camera);
          edge = Math.max(edge, Math.abs(point.x), Math.abs(point.y), Math.abs(point.z));
        }
      }
      expect(clearance).toBeGreaterThan(0);
      expect(edge).toBeLessThan(1);
      expect(part.matrixWorld.equals(initial)).toBe(false);

      if (course.world === 'grand_harmonic' || course.world === 'velvet_shear') {
        const calm = { x: 0, z: 0 }, gust = { x: 7, z: 4 };
        const turn = (steps: number) => {
          station.update(x, y, z, 0, false, calm);
          station.update(x, y, z, 1, false, calm);
          expect(part.rotation.y).toBe(0);
          for (let i = 1; i <= steps; i++) station.update(x, y, z, 1 + i / steps, false, gust);
          return part.rotation.y;
        };
        const angle = turn(1);
        expect(angle).toBeGreaterThan(0);
        expect(turn(60)).toBeCloseTo(angle, 8);
        station.update(x, y, z, 2.5, false, calm);
        expect(part.rotation.y).toBeGreaterThan(angle);
      }

      // Walk the submitted index range at each berth. All added hardware
      // stays at the curb, and the paint follows both slope transitions.
      const pads = site.getObjectByName('berth_fittings') as THREE.Mesh;
      const vertices = pads.geometry.getAttribute('position'), index = pads.geometry.index!;
      for (const dock of docks) {
        const p = dock.pos, c = Math.cos(dock.yawRad), s = Math.sin(dock.yawRad);
        station.update(p.x, p.y, p.z, 31, false);
        expect(pads.visible).toBe(true);
        const { start, count } = pads.geometry.drawRange;
        let stripes = 0, error = 0;
        for (let i = start; i < start + count; i++) {
          point.fromBufferAttribute(vertices, index.getX(i));
          const dx = point.x - p.x, dz = point.z - p.z;
          if (Math.abs(dx * c - dz * s) > dock.widthM / 2 - 1.41 ||
              Math.abs(dx * s + dz * c) > dock.lengthM / 2) continue;
          const height = sampleDockSurface(docks, point.x, point.z)!.deckY;
          if (height < dock.deckY - 0.05) stripes++;
          error = Math.max(error, Math.abs(point.y - height - 0.014));
        }
        expect(stripes).toBeGreaterThan(0);
        expect(error).toBeLessThan(0.001);
      }
      station.update(x + 2000, y, z + 2000, 31, false);
      let distantCalls = 0;
      site.traverseVisible(o => { if (o instanceof THREE.Mesh) distantCalls++; });
      expect(distantCalls).toBe(0);
      station.update(x, y, z, 32, false);
      let returningCalls = 0;
      site.traverseVisible(o => { if (o instanceof THREE.Mesh) returningCalls++; });
      expect(returningCalls).toBe(calls);
      const resources = [...geometries, ...materials];
      const released = new Map<THREE.BufferGeometry | THREE.Material, number>();
      for (const resource of resources) {
        resource.addEventListener('dispose', () => {
          released.set(resource, (released.get(resource) ?? 0) + 1);
        });
      }
      station.dispose();
      station.dispose();
      expect(site.children).toHaveLength(0);
      for (const resource of resources) expect(released.get(resource)).toBe(1);
    });
  }
});
