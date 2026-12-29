import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  createCraftWeatheringState,
  createCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';
import {
  STARDUST_EXTERIOR_BUDGET,
  createStardustExterior,
} from '../src/render/crafts/stardustExterior';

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

describe('stardustExterior', () => {
  it('stays within strict drawable (<= 32), shadow caster (2..6), wingspan, and bloom-safe emissive budgets', () => {
    const ext = createStardustExterior();
    ext.group.updateMatrixWorld(true);

    const counts = countSceneDrawables(ext.group);
    const totalDrawables = counts.meshes + counts.instancedMeshes;
    expect(totalDrawables).toBeGreaterThan(0);
    expect(totalDrawables).toBeLessThanOrEqual(STARDUST_EXTERIOR_BUDGET.maxDrawables);
    expect(totalDrawables).toBeLessThanOrEqual(32);

    let shadowCasters = 0;
    const materials = new Set<THREE.Material>();
    ext.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (mesh.castShadow) shadowCasters++;
        const mat = mesh.material;
        if (!Array.isArray(mat)) materials.add(mat);
      }
    });

    expect(shadowCasters).toBeGreaterThanOrEqual(STARDUST_EXTERIOR_BUDGET.minShadowCasters);
    expect(shadowCasters).toBeLessThanOrEqual(STARDUST_EXTERIOR_BUDGET.maxShadowCasters);
    expect(shadowCasters).toBeGreaterThanOrEqual(2);
    expect(shadowCasters).toBeLessThanOrEqual(6);

    for (const mat of materials) {
      const std = mat as THREE.MeshStandardMaterial;
      if (typeof std.emissiveIntensity === 'number') {
        expect(std.emissiveIntensity).toBeLessThanOrEqual(
          STARDUST_EXTERIOR_BUDGET.maxNonAccentEmissive
        );
        expect(std.emissiveIntensity).toBeLessThan(0.94);
      }
    }

    const box = new THREE.Box3().setFromObject(ext.group);
    const spanX = box.max.x - box.min.x;
    expect(spanX).toBeGreaterThanOrEqual(9.4);
    expect(spanX).toBeLessThanOrEqual(9.9);

    ext.dispose();
  });

  it('uses clearcoat obsidian lacquer, burnished liquid gold, prismatic glass, shared weathering hook, and preserved vertex crevice AO', () => {
    const sharedWeathering = createCraftWeatheringUniforms();
    const ext = createStardustExterior({ weatheringUniforms: sharedWeathering });

    const weatheredMats = new Set<THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>();
    let hasObsidianClearcoat = false;
    let hasLiquidGold = false;
    let hasPrismaticGlass = false;
    let vertexColorAOMeshCount = 0;
    let hasAOVariation = false;

    const dummyRenderer = {} as THREE.WebGLRenderer;
    const vsSet = new Set<string>();
    const fsSet = new Set<string>();

    ext.group.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      const mat = mesh.material;
      if (Array.isArray(mat)) return;

      if (mat instanceof THREE.MeshPhysicalMaterial) {
        if (!mat.transparent && mat.clearcoat >= 0.85 && mat.roughness <= 0.3 && mat.color.getHex() === 0x151224) {
          hasObsidianClearcoat = true;
        }
        if (!mat.transparent && mat.metalness >= 0.85 && mat.clearcoat >= 0.3 && mat.color.getHex() === 0xc6a252) {
          hasLiquidGold = true;
        }
        if (mat.transparent && mat.iridescence > 0.5) {
          hasPrismaticGlass = true;
        }
      }

      if (
        mat instanceof THREE.MeshStandardMaterial ||
        mat instanceof THREE.MeshPhysicalMaterial
      ) {
        if (mat.customProgramCacheKey() === CRAFT_WEATHERING_CACHE_KEY) {
          weatheredMats.add(mat);
        }
        if (mat.vertexColors) {
          const colorAttr = mesh.geometry.getAttribute('color');
          const aoAttr = mesh.geometry.getAttribute('aAO');
          expect(colorAttr, `mesh ${mesh.name || 'batched'} missing color attr`).toBeDefined();
          expect(aoAttr, `mesh ${mesh.name || 'batched'} missing aAO attr`).toBeDefined();
          vertexColorAOMeshCount++;
          let minAO = Infinity;
          let maxAO = -Infinity;
          for (let i = 0; i < aoAttr.count; i++) {
            const v = aoAttr.getX(i);
            if (v < minAO) minAO = v;
            if (v > maxAO) maxAO = v;
          }
          if (maxAO - minAO > 0.05) {
            hasAOVariation = true;
          }
        }
      }
    });

    expect(hasObsidianClearcoat).toBe(true);
    expect(hasLiquidGold).toBe(true);
    expect(hasPrismaticGlass).toBe(true);
    expect(weatheredMats.size).toBeGreaterThanOrEqual(4);
    expect(vertexColorAOMeshCount).toBeGreaterThanOrEqual(6);
    expect(hasAOVariation).toBe(true);

    for (const mat of weatheredMats) {
      expect(mat.customProgramCacheKey()).toBe('craft-weather-pbr-v1');
      const shader = makeMockShader(mat instanceof THREE.MeshPhysicalMaterial);
      mat.onBeforeCompile(shader, dummyRenderer);
      expect(shader.uniforms.uWeathering).toBe(sharedWeathering.uWeathering);
      expect(shader.uniforms.uScorchGlow).toBe(sharedWeathering.uScorchGlow);
      vsSet.add(shader.vertexShader);
      fsSet.add(shader.fragmentShader);
    }
    expect(vsSet.size).toBe(1);
    expect(fsSet.size).toBe(1);

    // Syncing weathering mutates the shared uniform Vector4 in place (zero allocation).
    const vecRef = sharedWeathering.uWeathering.value;
    const state = createCraftWeatheringState();
    state.scorch = 0.55;
    state.frost = 0.25;
    state.wetSalt = 0.4;
    state.sand = 0.7;
    state.scorchGlow = 0.35;
    ext.setWeatheringState(state);

    expect(sharedWeathering.uWeathering.value).toBe(vecRef);
    expect(vecRef.x).toBeCloseTo(0.55, 6);
    expect(vecRef.y).toBeCloseTo(0.25, 6);
    expect(vecRef.z).toBeCloseTo(0.4, 6);
    expect(vecRef.w).toBeCloseTo(0.7, 6);
    expect(sharedWeathering.uScorchGlow.value).toBeCloseTo(0.35, 6);

    ext.dispose();
  });

  it('articulates magnetic landing feet flush at y = 0 when deployed and tucked above keel when retracted', () => {
    const ext = createStardustExterior();

    // Deployed stance (default = 1)
    ext.setGearDeploy(1);
    ext.group.updateMatrixWorld(true);
    const up = new THREE.Vector3();
    const worldQuat = new THREE.Quaternion();
    const footBox = new THREE.Box3();
    for (const foot of ext.parts.gearFootPivots) {
      foot.getWorldQuaternion(worldQuat);
      up.set(0, 1, 0).applyQuaternion(worldQuat);
      expect(up.y).toBeCloseTo(1, 5);
      footBox.setFromObject(foot);
      expect(footBox.min.y).toBeCloseTo(0, 2);
    }

    // Halfway deployment keeps feet level and mid-stroke
    ext.setGearDeploy(0.5);
    ext.group.updateMatrixWorld(true);
    for (const foot of ext.parts.gearFootPivots) {
      foot.getWorldQuaternion(worldQuat);
      up.set(0, 1, 0).applyQuaternion(worldQuat);
      expect(up.y).toBeCloseTo(1, 5);
      footBox.setFromObject(foot);
      expect(footBox.min.y).toBeGreaterThan(0.25);
      expect(footBox.min.y).toBeLessThan(1.1);
    }

    // Retracted stance hides all 3 feet cleanly above hull keel (y >= 1.0)
    ext.setGearDeploy(0);
    ext.group.updateMatrixWorld(true);
    for (const foot of ext.parts.gearFootPivots) {
      footBox.setFromObject(foot);
      expect(footBox.min.y).toBeGreaterThanOrEqual(1.0);
    }
    const fullRetractedBox = new THREE.Box3().setFromObject(ext.group);
    expect(fullRetractedBox.min.y).toBeGreaterThanOrEqual(1.0);

    // Non-finite input leaves state intact without poisoning transforms
    ext.setGearDeploy(Number.NaN);
    ext.group.updateMatrixWorld(true);
    const afterNaNBox = new THREE.Box3().setFromObject(ext.group);
    expect(Number.isFinite(afterNaNBox.min.y)).toBe(true);
    expect(afterNaNBox.min.y).toBeCloseTo(fullRetractedBox.min.y, 5);

    ext.dispose();
  });

  it('opens dorsal prismatic hatch symmetrically, spins gyro rings in opposite directions, and drives MHD trim louvers', () => {
    const ext = createStardustExterior();

    // Dorsal prismatic gull-wing boarding hatch
    ext.setHatchOpen(0);
    expect(ext.parts.portHatchPivot.rotation.z).toBeCloseTo(0, 6);
    expect(ext.parts.stbdHatchPivot.rotation.z).toBeCloseTo(0, 6);

    ext.setHatchOpen(1);
    const expectedRad = (68 * Math.PI) / 180;
    expect(ext.parts.portHatchPivot.rotation.z).toBeCloseTo(-expectedRad, 5);
    expect(ext.parts.stbdHatchPivot.rotation.z).toBeCloseTo(expectedRad, 5);

    ext.setHatchOpen(0.5);
    expect(ext.parts.portHatchPivot.rotation.z).toBeCloseTo(-expectedRad * 0.5, 5);
    expect(ext.parts.stbdHatchPivot.rotation.z).toBeCloseTo(expectedRad * 0.5, 5);

    // MHD plasma trim louvers + elevated outer gyro gimbal tilt
    ext.setControlSurfaces(0.6, 0.8, -0.5);
    expect(ext.parts.portElevonLouver.rotation.x).toBeGreaterThan(
      ext.parts.stbdElevonLouver.rotation.x
    );
    expect(ext.parts.portYawLouver.rotation.y).toBeCloseTo(
      ext.parts.stbdYawLouver.rotation.y,
      6
    );
    expect(ext.parts.portYawLouver.rotation.y).toBeLessThan(0);
    expect(ext.parts.outerGyroTiltGroup.rotation.x).toBeGreaterThan(0);
    expect(ext.parts.outerGyroTiltGroup.rotation.z).toBeLessThan(0);

    // Extreme pitch + roll still keeps outer gyro halo well clear above swept delta wings
    ext.setControlSurfaces(1, 1, 1);
    ext.group.updateMatrixWorld(true);
    const outerBox = new THREE.Box3().setFromObject(ext.parts.outerGyroPivot);
    expect(outerBox.min.y).toBeGreaterThan(1.92);

    // Continuous counter-rotation & throttle scaling
    ext.setThrottle(0);
    ext.update(0.1, 0.1);
    const idleOuterDelta = ext.parts.outerGyroPivot.rotation.y;
    const idleVentralDelta = ext.parts.ventralGyroPivot.rotation.y;
    expect(idleOuterDelta).toBeGreaterThan(0);
    expect(idleVentralDelta).toBeLessThan(0);

    ext.setThrottle(1);
    ext.update(0.1, 0.2);
    const boostOuterDelta = ext.parts.outerGyroPivot.rotation.y - idleOuterDelta;
    expect(boostOuterDelta).toBeGreaterThan(idleOuterDelta * 1.8);

    // Stress NaN/dt spikes + emissive ceiling across 300 frames
    for (let i = 0; i < 300; i++) {
      ext.update(i === 10 ? Number.NaN : 1 / 60, i / 60);
    }
    expect(Number.isFinite(ext.parts.outerGyroPivot.rotation.y)).toBe(true);
    ext.group.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
      if (typeof mat.emissiveIntensity === 'number') {
        expect(mat.emissiveIntensity).toBeLessThanOrEqual(
          STARDUST_EXTERIOR_BUDGET.maxNonAccentEmissive
        );
      }
    });

    ext.dispose();
  });

  it('disposes every owned geometry and material cleanly and idempotently', () => {
    const ext = createStardustExterior();

    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const seenGeos = new Set<THREE.BufferGeometry>();
    const seenMats = new Set<THREE.Material>();

    ext.group.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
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
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(ext.group.children.length).toBe(0);

    // Second dispose + post-dispose setters must be safe no-ops
    ext.dispose();
    ext.setGearDeploy(0.5);
    ext.setHatchOpen(0.5);
    ext.setControlSurfaces(0.5, 0.5, 0.5);
    ext.setThrottle(1);
    ext.update(0.1, 1);
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
  });
});
