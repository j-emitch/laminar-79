import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import {
  CHRONOS_EXTERIOR_MAX_DRAWABLES,
  CHRONOS_EXTERIOR_MAX_SHADOW_CASTERS,
  CHRONOS_EXTERIOR_MIN_SHADOW_CASTERS,
  createChronosExterior,
} from '../src/render/crafts/chronosExterior';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  createCraftWeatheringState,
  createCraftWeatheringUniforms,
  syncCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';
import { CRAFT_SPECS } from '../src/sim/craftSpecs';

function makeMockShader(isPhysical: boolean): THREE.WebGLProgramParametersWithUniforms {
  const lib = isPhysical ? THREE.ShaderLib.physical : THREE.ShaderLib.standard;
  return {
    shaderID: isPhysical ? 'physical' : 'standard',
    shaderName: isPhysical ? 'MeshPhysicalMaterial' : 'MeshStandardMaterial',
    vertexShader: lib.vertexShader,
    fragmentShader: lib.fragmentShader,
    uniforms: {},
    defines: {},
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
}

describe('chronosExterior', () => {
  it('enforces hard drawable (<= 32) and shadow-caster (2..6) budgets with non-zero triangles', () => {
    const ext = createChronosExterior();
    try {
      const counts = countSceneDrawables(ext.group, false);
      const totalDrawables = counts.meshes + counts.instancedMeshes;
      expect(totalDrawables).toBeGreaterThan(0);
      expect(totalDrawables).toBeLessThanOrEqual(CHRONOS_EXTERIOR_MAX_DRAWABLES);
      expect(totalDrawables).toBeLessThanOrEqual(32);
      expect(counts.triangles).toBeGreaterThan(400);

      let traversedCasters = 0;
      ext.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh && obj.castShadow) {
          traversedCasters++;
        }
      });
      expect(traversedCasters).toBe(ext.shadowCasters.length);
      expect(traversedCasters).toBeGreaterThanOrEqual(CHRONOS_EXTERIOR_MIN_SHADOW_CASTERS);
      expect(traversedCasters).toBeLessThanOrEqual(CHRONOS_EXTERIOR_MAX_SHADOW_CASTERS);
      expect(traversedCasters).toBeGreaterThanOrEqual(2);
      expect(traversedCasters).toBeLessThanOrEqual(6);
    } finally {
      ext.dispose();
    }
  });

  it('wires shared craftWeathering hook and preserves baked vertex crevice AO after batching', () => {
    const shared = createCraftWeatheringUniforms();
    const ext = createChronosExterior({ weatheringUniforms: shared, creviceAOStrength: 0.72 });
    const dummyRenderer = {} as THREE.WebGLRenderer;

    try {
      expect(ext.weatheringUniforms).toBe(shared);
      expect(ext.weatheredMaterials.length).toBeGreaterThanOrEqual(4);

      const state = createCraftWeatheringState();
      state.scorch = 0.65;
      state.scorchGlow = 0.42;
      state.frost = 0.35;
      state.wetSalt = 0.25;
      state.sand = 0.15;
      syncCraftWeatheringUniforms(shared, state);

      for (const mat of ext.weatheredMaterials) {
        expect(mat.customProgramCacheKey()).toBe(CRAFT_WEATHERING_CACHE_KEY);
        expect(mat.customProgramCacheKey()).toBe('craft-weather-pbr-v1');
        const shader = makeMockShader(mat instanceof THREE.MeshPhysicalMaterial);
        mat.onBeforeCompile(shader, dummyRenderer);
        expect(shader.uniforms.uWeathering).toBe(shared.uWeathering);
        expect(shader.uniforms.uScorchGlow).toBe(shared.uScorchGlow);
        expect(shared.uWeathering.value.x).toBeCloseTo(0.65, 5);
        expect(shared.uScorchGlow.value).toBeCloseTo(0.42, 5);
        expect(shader.fragmentShader).toContain('cwApplyWeathering');
        expect(shader.fragmentShader).toContain('totalEmissiveRadiance += cwScorchEmissive;');
      }

      // Check baked crevice AO (`color` + `aAO`) survived static subtree batching.
      let aoVerifiedMeshes = 0;
      ext.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (!mat.vertexColors) return;
        const colorAttr = mesh.geometry.getAttribute('color');
        const aoAttr = mesh.geometry.getAttribute('aAO');
        expect(colorAttr, `${mat.name || 'vertexColor mesh'} color attr`).toBeDefined();
        expect(aoAttr, `${mat.name || 'vertexColor mesh'} aAO attr`).toBeDefined();
        let minAO = Infinity;
        let maxAO = -Infinity;
        for (let i = 0; i < aoAttr.count; i++) {
          const v = aoAttr.getX(i);
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThan(0);
          expect(v).toBeLessThanOrEqual(1.0001);
          if (v < minAO) minAO = v;
          if (v > maxAO) maxAO = v;
        }
        expect(minAO).toBeLessThan(0.99);
        expect(maxAO).toBeGreaterThan(minAO);
        aoVerifiedMeshes++;
      });
      expect(aoVerifiedMeshes).toBeGreaterThanOrEqual(4);
    } finally {
      ext.dispose();
    }
  });

  it('keeps disciplined PBR roughness and bloom-safe emissive levels across all materials', () => {
    const ext = createChronosExterior();
    try {
      const seenMats = new Set<THREE.Material>();
      ext.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material;
        if (!Array.isArray(mat)) seenMats.add(mat);
      });
      expect(seenMats.size).toBeGreaterThanOrEqual(6);
      for (const mat of seenMats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (!mat.transparent) {
          expect(mat.roughness).toBeGreaterThanOrEqual(0.38);
        }
        if (mat.emissive.getHex() !== 0 && mat.emissiveIntensity > 0) {
          expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.90);
        }
      }
    } finally {
      ext.dispose();
    }
  });

  it('builds a forward-swept waverider planform matching Chronos-X wingspan and resting skid height', () => {
    const ext = createChronosExterior();
    try {
      ext.setGearDeploy(1);
      ext.group.updateMatrixWorld(true);

      const overallBox = new THREE.Box3().setFromObject(ext.group);
      const span = overallBox.max.x - overallBox.min.x;
      expect(span).toBeGreaterThan(CRAFT_SPECS.chronos_dart.wingspan - 0.15);
      expect(span).toBeLessThan(CRAFT_SPECS.chronos_dart.wingspan + 0.40);

      // Nose tip along -Z and tail aft along +Z.
      expect(overallBox.min.z).toBeLessThan(-5.8);
      expect(overallBox.max.z).toBeGreaterThan(5.0);

      // Verify all three deployed landing gear pads rest cleanly at y = 0.00 m.
      for (const name of [
        'chronos_gear_nose',
        'chronos_gear_main_left',
        'chronos_gear_main_right',
      ]) {
        const gear = ext.group.getObjectByName(name)!;
        expect(gear, name).toBeDefined();
        const gearBox = new THREE.Box3().setFromObject(gear);
        expect(gearBox.min.y, `${name} pad bottom`).toBeCloseTo(0.0, 2);
      }

      // Forward-swept wing check: hull shadow caster vertex z near wingtip (|x| > 4.8)
      // must lie significantly ahead (-Z) of the wing trailing root (|x| in [1.4, 2.0]).
      const mainHull = ext.shadowCasters.find((m) => {
        const box = new THREE.Box3().setFromObject(m);
        return box.max.x - box.min.x > 9.5;
      });
      expect(mainHull).toBeDefined();
      const pos = mainHull!.geometry.getAttribute('position');
      let minZTip = Infinity;
      let minZMidRoot = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(pos.getX(i));
        const z = pos.getZ(i);
        if (ax > 4.8) {
          if (z < minZTip) minZTip = z;
        } else if (ax > 1.4 && ax < 2.0 && z > 0.0) {
          if (z < minZMidRoot) minZMidRoot = z;
        }
      }
      expect(minZTip).toBeLessThan(minZMidRoot - 0.8);
    } finally {
      ext.dispose();
    }
  });

  it('articulates tri-gear skids, canopy/airlock hatch, hydrofoil strakes, louvers, nozzles, and sweep bar', () => {
    const ext = createChronosExterior();
    try {
      const noseGear = ext.group.getObjectByName('chronos_gear_nose')!;
      const leftGear = ext.group.getObjectByName('chronos_gear_main_left')!;
      const rightGear = ext.group.getObjectByName('chronos_gear_main_right')!;
      const canopy = ext.group.getObjectByName('chronos_canopy_rail')!;
      const airlock = ext.group.getObjectByName('chronos_airlock_hatch')!;
      const railL = ext.group.getObjectByName('chronos_boarding_rail_left')!;
      const railR = ext.group.getObjectByName('chronos_boarding_rail_right')!;
      const canardL = ext.group.getObjectByName('chronos_canard_left')!;
      const canardR = ext.group.getObjectByName('chronos_canard_right')!;
      const elevonL = ext.group.getObjectByName('chronos_elevon_left')!;
      const elevonR = ext.group.getObjectByName('chronos_elevon_right')!;
      const foilL = ext.group.getObjectByName('chronos_hydrofoil_strake_left')!;
      const foilR = ext.group.getObjectByName('chronos_hydrofoil_strake_right')!;
      const louverL = ext.group.getObjectByName('chronos_thermal_louvers_left')!;
      const louverR = ext.group.getObjectByName('chronos_thermal_louvers_right')!;
      const nozzleL = ext.group.getObjectByName('chronos_nozzle_left')!;
      const nozzleR = ext.group.getObjectByName('chronos_nozzle_right')!;
      const sweep = ext.group.getObjectByName('chronos_boot_sweep_head')!;

      // Initial parked rest pose.
      expect(noseGear.visible).toBe(true);
      expect(leftGear.visible).toBe(true);
      expect(rightGear.visible).toBe(true);
      expect(canopy.position.z).toBe(0);
      expect(airlock.rotation.x).toBe(0);
      expect(railL.visible).toBe(false);
      expect(railR.visible).toBe(false);

      // Gear retract & clamping.
      ext.setGearDeploy(0);
      expect(noseGear.visible).toBe(false);
      expect(leftGear.visible).toBe(false);
      expect(rightGear.visible).toBe(false);
      ext.setGearDeploy(0.5);
      expect(noseGear.visible).toBe(true);
      expect(noseGear.rotation.x).toBeLessThan(-0.3);
      expect(leftGear.rotation.z).toBeLessThan(-0.3);
      expect(rightGear.rotation.z).toBeGreaterThan(0.3);
      ext.setGearDeploy(Number.NaN);
      expect(noseGear.visible).toBe(true);
      expect(noseGear.rotation.x).toBeCloseTo(0, 5);

      // Hatch & canopy open.
      ext.setHatchOpen(1);
      expect(canopy.position.z).toBeCloseTo(-1.35, 3);
      expect(airlock.rotation.x).toBeGreaterThan(0.7);
      expect(railL.visible).toBe(true);
      expect(railR.visible).toBe(true);
      ext.setHatchOpen(5);
      expect(canopy.position.z).toBeCloseTo(-1.35, 3);
      ext.setHatchOpen(-2);
      expect(canopy.position.z).toBe(0);
      expect(airlock.rotation.x).toBe(0);
      expect(railL.visible).toBe(false);

      // Control surfaces, shock-wave hydrofoil strakes, thermal louvers, and nozzles.
      const baseFoilY = foilL.position.y;
      ext.setControlSurfaces(0.6, 0.5, -0.8, 0.9);
      expect(canardL.rotation.x).toBeGreaterThan(canardR.rotation.x);
      expect(elevonL.rotation.x).toBeLessThan(elevonR.rotation.x);
      expect(foilL.position.y).toBeLessThan(baseFoilY - 0.08);
      expect(foilR.position.y).toBeLessThan(baseFoilY - 0.08);
      expect(foilL.rotation.z).toBeLessThan(-0.1);
      expect(foilR.rotation.z).toBeGreaterThan(0.1);
      expect(louverL.rotation.x).toBeLessThan(-0.35);
      expect(louverR.rotation.x).toBeLessThan(-0.2);
      expect(louverL.rotation.x).toBeLessThan(louverR.rotation.x);
      expect(nozzleL.rotation.x).toBeLessThan(0);
      expect(nozzleL.rotation.y).toBeLessThan(0);
      expect(nozzleR.rotation.y).toBeLessThan(0);

      // NaN sanitization.
      ext.setControlSurfaces(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN);
      expect(Number.isFinite(canardL.rotation.x)).toBe(true);
      expect(Number.isFinite(louverL.rotation.x)).toBe(true);
      expect(Number.isFinite(foilL.position.y)).toBe(true);

      // Update idle animations across multiple times, keeping emissive bloom-safe.
      ext.update(1 / 60, 0.0);
      const x0 = sweep.position.x;
      ext.update(1 / 60, 0.35);
      expect(sweep.position.x).not.toBeCloseTo(x0, 2);
      const sweepMat = (sweep as THREE.Mesh).material as THREE.MeshStandardMaterial;
      expect(sweepMat.emissiveIntensity).toBeLessThanOrEqual(0.90);
      ext.update(1 / 60, Number.NaN);
      expect(Number.isFinite(sweep.position.x)).toBe(true);
    } finally {
      ext.dispose();
    }
  });

  it('disposes every surviving geometry and material exactly once and is idempotent', () => {
    const ext = createChronosExterior();
    const geoSpies: ReturnType<typeof vi.spyOn>[] = [];
    const matSpies: ReturnType<typeof vi.spyOn>[] = [];
    const seenGeos = new Set<THREE.BufferGeometry>();
    const seenMats = new Set<THREE.Material>();

    ext.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!seenGeos.has(mesh.geometry)) {
        seenGeos.add(mesh.geometry);
        geoSpies.push(vi.spyOn(mesh.geometry, 'dispose'));
      }
      const mat = mesh.material;
      if (!Array.isArray(mat) && !seenMats.has(mat)) {
        seenMats.add(mat);
        matSpies.push(vi.spyOn(mat, 'dispose'));
      }
    });

    expect(geoSpies.length).toBeGreaterThan(0);
    expect(matSpies.length).toBeGreaterThan(0);

    ext.dispose();
    expect(ext.group.children.length).toBe(0);
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Second dispose + post-dispose mutations are clean no-ops.
    ext.dispose();
    ext.setGearDeploy(0);
    ext.setHatchOpen(1);
    ext.setControlSurfaces(1, -1, 1, 1);
    ext.update(0.016, 2.5);
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('exposes the forward nose strut with >= 0.55m chin clearance and bevel-recessed chin >= 0.68m', () => {
    const ext = createChronosExterior();
    try {
      ext.setGearDeploy(1);
      ext.group.updateMatrixWorld(true);

      const noseGear = ext.group.getObjectByName('chronos_gear_nose')!;
      const leftGear = ext.group.getObjectByName('chronos_gear_main_left')!;
      const rightGear = ext.group.getObjectByName('chronos_gear_main_right')!;
      expect(noseGear.position.y).toBeGreaterThanOrEqual(0.78);
      expect(noseGear.position.y).toBeLessThanOrEqual(0.84);
      expect(noseGear.position.z).toBeLessThanOrEqual(-3.70);
      expect(leftGear.position.y).toBeGreaterThanOrEqual(0.78);
      expect(rightGear.position.y).toBeGreaterThanOrEqual(0.78);

      const gearSet = new Set<THREE.Object3D>([noseGear, leftGear, rightGear]);
      const hydroSet = new Set<THREE.Object3D>([
        ext.group.getObjectByName('chronos_hydrofoil_strake_left')!,
        ext.group.getObjectByName('chronos_hydrofoil_strake_right')!,
      ]);
      const isUnder = (obj: THREE.Object3D, set: Set<THREE.Object3D>): boolean => {
        let cur: THREE.Object3D | null = obj;
        while (cur) {
          if (set.has(cur)) return true;
          cur = cur.parent;
        }
        return false;
      };

      const v = new THREE.Vector3();
      let minHullY = Infinity;
      let minChinY = Infinity;
      let minHydroY = Infinity;
      ext.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.visible || isUnder(mesh, gearSet)) return;
        const inHydro = isUnder(mesh, hydroSet);
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          if (inHydro) {
            if (v.y < minHydroY) minHydroY = v.y;
          } else {
            if (v.y < minHullY) minHullY = v.y;
            if (v.z < -2.6 && Math.abs(v.x) < 0.7 && v.y < minChinY) {
              minChinY = v.y;
            }
          }
        }
      });

      expect(minHydroY).toBeGreaterThanOrEqual(0.35);
      expect(minHullY).toBeGreaterThanOrEqual(0.55);
      expect(minChinY).toBeGreaterThanOrEqual(0.68);
    } finally {
      ext.dispose();
    }
  });

  it('supports rival LOD (12..18 dc, zero shadows, full PBR + weathering + unweathered transparent glass)', () => {
    const shared = createCraftWeatheringUniforms();
    const ext = createChronosExterior({ lod: 'rival', weatheringUniforms: shared });
    const counts = countSceneDrawables(ext.group, false);
    const totalDrawables = counts.meshes + counts.instancedMeshes;

    expect(totalDrawables).toBeGreaterThanOrEqual(12);
    expect(totalDrawables).toBeLessThanOrEqual(18);
    expect(ext.shadowCasters.length).toBe(0);

    let glassMat: THREE.MeshPhysicalMaterial | undefined;
    let hasPbrHull = false;
    ext.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      expect(mesh.castShadow).toBe(false);
      const mat = mesh.material;
      if (mat instanceof THREE.MeshPhysicalMaterial && mat.transparent) {
        glassMat = mat;
        expect(mat.customProgramCacheKey?.() ?? '').not.toBe(CRAFT_WEATHERING_CACHE_KEY);
      } else if (mat instanceof THREE.MeshStandardMaterial) {
        if (mat.map && mat.normalMap && mat.roughnessMap) hasPbrHull = true;
      }
    });
    expect(glassMat).toBeDefined();
    expect(hasPbrHull).toBe(true);
    expect(ext.weatheredMaterials.length).toBeGreaterThanOrEqual(4);

    ext.update(0.016, 1.5);
    ext.setControlSurfaces(0.5, -0.4, 0.2, 0.6);
    ext.dispose();
    ext.dispose();
    expect(ext.group.children.length).toBe(0);
  });
});
