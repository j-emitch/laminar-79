import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  createCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';
import {
  SOL_EXTERIOR_CACHE_KEY,
  SOL_EXTERIOR_MAX_DRAWABLES,
  SOL_EXTERIOR_MAX_SHADOW_CASTERS,
  SOL_EXTERIOR_MIN_SHADOW_CASTERS,
  createSolExterior,
} from '../src/render/crafts/solExterior';
import { CRAFT_SPECS } from '../src/sim/craftSpecs';

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      meshes.push(obj as THREE.Mesh);
    }
  });
  return meshes;
}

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

describe('solExterior', () => {
  it('stays strictly within <= 32 drawables and 2..6 shadow casters with Sol wingspan & grounded skids', () => {
    const rig = createSolExterior();
    const meshes = collectMeshes(rig.group);
    const casters = meshes.filter((m) => m.castShadow);

    expect(rig.getDrawableCount()).toBe(meshes.length);
    expect(rig.getShadowCasterCount()).toBe(casters.length);
    expect(meshes.length).toBeLessThanOrEqual(SOL_EXTERIOR_MAX_DRAWABLES);
    expect(casters.length).toBeGreaterThanOrEqual(SOL_EXTERIOR_MIN_SHADOW_CASTERS);
    expect(casters.length).toBeLessThanOrEqual(SOL_EXTERIOR_MAX_SHADOW_CASTERS);

    rig.group.updateMatrixWorld(true);
    const fullBox = new THREE.Box3().setFromObject(rig.group);
    const spanX = fullBox.max.x - fullBox.min.x;
    expect(spanX).toBeGreaterThan(CRAFT_SPECS.sol_drifter.wingspan - 0.15);
    expect(spanX).toBeLessThan(CRAFT_SPECS.sol_drifter.wingspan + 0.15);
    expect(fullBox.min.y).toBeCloseTo(0, 2);

    // Every individual landing foot rests flush at y = 0.000 on level ground
    for (const foot of [
      rig.nodes.noseSkidFootPivot,
      rig.nodes.portSkidFootPivot,
      rig.nodes.stbdSkidFootPivot,
    ]) {
      const footBox = new THREE.Box3().setFromObject(foot);
      expect(footBox.min.y).toBeCloseTo(0, 3);
    }

    rig.dispose();
  });

  it('applies uniform craft-weather-pbr-v1 weathering hook and shared uniforms across every material', () => {
    const shared = createCraftWeatheringUniforms();
    const rig = createSolExterior({ weatheringUniforms: shared });
    expect(rig.weatheringUniforms).toBe(shared);
    expect(SOL_EXTERIOR_CACHE_KEY).toBe(CRAFT_WEATHERING_CACHE_KEY);

    const meshes = collectMeshes(rig.group);
    const uniqueMats = new Set<THREE.Material>();
    for (const mesh of meshes) {
      expect(Array.isArray(mesh.material)).toBe(false);
      uniqueMats.add(mesh.material as THREE.Material);
    }

    const dummyRenderer = {} as THREE.WebGLRenderer;
    let sawWalnut = false;
    let sawBrushedSilver = false;
    for (const mat of uniqueMats) {
      if (mat.transparent) continue;
      expect(mat.customProgramCacheKey()).toBe('craft-weather-pbr-v1');
      const std = mat as THREE.MeshStandardMaterial;
      expect(std.roughness).toBeGreaterThanOrEqual(0.42);
      expect(std.emissiveIntensity).toBeLessThanOrEqual(0.84);
      if (std.color.getHex() === 0x824c2a) sawWalnut = true;
      if (std.color.getHex() === 0xb6bec8) sawBrushedSilver = true;

      const isPhysical = (mat as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial === true;
      const shader = makeMockShader(isPhysical);
      mat.onBeforeCompile(shader, dummyRenderer);
      expect(shader.uniforms.uWeathering).toBe(shared.uWeathering);
      expect(shader.uniforms.uScorchGlow).toBe(shared.uScorchGlow);
      expect(shader.vertexShader).toContain('vWeatherLocalPos');
      expect(shader.fragmentShader).toContain('cwApplyWeathering');
    }

    expect(sawBrushedSilver).toBe(true);
    expect(sawWalnut).toBe(true);

    // Updating shared uniforms mutates no material references
    shared.uWeathering.value.set(0.7, 0.2, 0.1, 0.3);
    shared.uScorchGlow.value = 0.65;
    rig.update(1 / 60, 1.25, 0.9);
    for (const mesh of meshes) {
      expect(uniqueMats.has(mesh.material as THREE.Material)).toBe(true);
    }

    rig.dispose();
  });

  it('preserves baked vertex crevice AO color and aAO attributes after static batching', () => {
    const rig = createSolExterior();
    const meshes = collectMeshes(rig.group);

    let vertexColorMeshes = 0;
    for (const mesh of meshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (!mat.vertexColors) continue;
      vertexColorMeshes++;

      const color = mesh.geometry.getAttribute('color');
      const ao = mesh.geometry.getAttribute('aAO');
      expect(color).toBeDefined();
      expect(color.itemSize).toBe(3);
      expect(ao).toBeDefined();
      expect(ao.itemSize).toBe(1);
      expect(color.count).toBe(ao.count);

      for (let i = 0; i < Math.min(ao.count, 64); i++) {
        const v = ao.getX(i);
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0.34 - 1e-4);
        expect(v).toBeLessThanOrEqual(1 + 1e-4);
      }
    }

    expect(vertexColorMeshes).toBeGreaterThanOrEqual(10);
    rig.dispose();
  });

  it('articulates landing skids, terrain conformation, hinged canopy/hatch, elevons, rudder tab, and thruster gimbal', () => {
    const rig = createSolExterior();
    const {
      canopyPivot,
      canopyStrutPair,
      hatchPivot,
      noseGearPivot,
      noseSkidFootPivot,
      portSkidPivot,
      portSkidFootPivot,
      stbdSkidPivot,
      stbdSkidFootPivot,
      portElevonPivot,
      stbdElevonPivot,
      rudderPivot,
      rudderTabPivot,
      nozzleGimbalPivot,
    } = rig.nodes;

    // 1. Landing gear deploy / retract + clamping
    rig.setGearDeploy(0);
    expect(noseGearPivot.visible).toBe(false);
    expect(portSkidPivot.visible).toBe(false);
    expect(stbdSkidPivot.visible).toBe(false);

    rig.setGearDeploy(0.5);
    expect(noseGearPivot.visible).toBe(true);
    expect(portSkidPivot.rotation.z).toBeGreaterThan(0.4);
    expect(stbdSkidPivot.rotation.z).toBeLessThan(-0.4);
    expect(noseGearPivot.rotation.x).toBeLessThan(-0.4);

    rig.setGearDeploy(1.5, 0.2, -0.15); // clamped deploy = 1
    expect(portSkidPivot.rotation.z).toBeCloseTo(0, 5);
    expect(stbdSkidPivot.rotation.z).toBeCloseTo(0, 5);
    expect(noseSkidFootPivot.rotation.x).toBeCloseTo(0.2, 5);
    expect(portSkidFootPivot.rotation.z).toBeCloseTo(-0.15, 5);
    expect(stbdSkidFootPivot.rotation.z).toBeCloseTo(-0.15, 5);

    // Individual oleo offsets clamped to ±0.16 m
    rig.setTerrainConform(1.0, -1.0, 0.5, -0.5, 0.08);
    expect(portSkidFootPivot.rotation.x).toBeCloseTo(0.28, 5);
    expect(portSkidFootPivot.rotation.z).toBeCloseTo(-0.28, 5);
    expect(portSkidFootPivot.position.y).toBeCloseTo(-0.82 + 0.16, 5);
    expect(stbdSkidFootPivot.position.y).toBeCloseTo(-0.82 - 0.16, 5);
    expect(noseSkidFootPivot.position.y).toBeCloseTo(-0.7 + 0.08, 5);

    // Retracting zeros terrain tilt
    rig.setGearDeploy(Number.NaN); // falls back cleanly to deployed 1
    expect(noseGearPivot.visible).toBe(true);
    rig.setGearDeploy(0);
    expect(portSkidFootPivot.rotation.x).toBeCloseTo(0, 5);
    expect(portSkidFootPivot.rotation.z).toBeCloseTo(0, 5);

    // 2. Hinged canopy + boarding hatch + telescoping strut tracking
    const closedStrutLen = canopyStrutPair.scale.y;
    rig.setHatchOpen(0);
    expect(canopyPivot.rotation.x).toBeCloseTo(0, 5);
    expect(hatchPivot.rotation.z).toBeCloseTo(0, 5);

    rig.setHatchOpen(0.5);
    expect(canopyPivot.rotation.x).toBeGreaterThan(0.2);
    expect(canopyPivot.rotation.x).toBeLessThan(0.8);
    expect(hatchPivot.rotation.z).toBeLessThan(-1.5);

    rig.setHatchOpen(1);
    expect(canopyPivot.rotation.x).toBeCloseTo((52 * Math.PI) / 180, 4);
    expect(hatchPivot.rotation.z).toBeCloseTo(-1.85, 4);
    expect(canopyStrutPair.scale.y).toBeGreaterThan(closedStrutLen + 0.2);

    // Verify canopy strut top endpoint matches rotated canopy lug (within 1 mm)
    const theta = canopyPivot.rotation.x;
    const lugY = 1.46 + 0.02 * Math.cos(theta) - -0.82 * Math.sin(theta);
    const lugZ = -0.02 + 0.02 * Math.sin(theta) + -0.82 * Math.cos(theta);
    const halfLen = canopyStrutPair.scale.y * 0.5;
    const rx = canopyStrutPair.rotation.x;
    const strutTopY = canopyStrutPair.position.y + halfLen * Math.cos(rx);
    const strutTopZ = canopyStrutPair.position.z + halfLen * Math.sin(rx);
    expect(strutTopY).toBeCloseTo(lugY, 3);
    expect(strutTopZ).toBeCloseTo(lugZ, 3);

    // 3. Elevons (pitch symmetric, roll differential), rudder + anti-servo tab, gimbaled nozzles
    rig.setControlSurfaces(1, 0, 0);
    expect(portElevonPivot.rotation.x).toBeCloseTo(-0.42, 5);
    expect(stbdElevonPivot.rotation.x).toBeCloseTo(-0.42, 5);
    expect(nozzleGimbalPivot.rotation.x).toBeCloseTo(-0.21, 5);

    rig.setControlSurfaces(0, 1, 0);
    expect(portElevonPivot.rotation.x).toBeCloseTo(0.42, 5);
    expect(stbdElevonPivot.rotation.x).toBeCloseTo(-0.42, 5);

    rig.setControlSurfaces(0, 0, 1);
    expect(rudderPivot.rotation.y).toBeCloseTo(-0.4, 5);
    expect(rudderTabPivot.rotation.y).toBeCloseTo(0.22, 5);
    expect(nozzleGimbalPivot.rotation.y).toBeCloseTo(0.21, 5);

    rig.setControlSurfaces(Number.NaN, -5, 5);
    expect(Number.isFinite(portElevonPivot.rotation.x)).toBe(true);
    expect(rudderPivot.rotation.y).toBeCloseTo(-0.4, 5);
    expect(nozzleGimbalPivot.rotation.y).toBeCloseTo(0.21, 5);

    rig.dispose();
  });

  it('modulates lights safely below bloom threshold in update() and disposes idempotently once per resource', () => {
    const rig = createSolExterior();
    const meshes = collectMeshes(rig.group);
    const liveGeos = new Set<THREE.BufferGeometry>();
    const liveMats = new Set<THREE.Material>();
    for (const m of meshes) {
      liveGeos.add(m.geometry);
      liveMats.add(m.material as THREE.Material);
    }

    const geoSpies = Array.from(liveGeos).map((g) => vi.spyOn(g, 'dispose'));
    const matSpies = Array.from(liveMats).map((m) => vi.spyOn(m, 'dispose'));

    for (let i = 0; i < 120; i++) {
      rig.update(1 / 60, i / 60, i / 119);
    }
    for (const m of liveMats) {
      const std = m as THREE.MeshStandardMaterial;
      expect(Number.isFinite(std.emissiveIntensity)).toBe(true);
      expect(std.emissiveIntensity).toBeLessThanOrEqual(0.84);
    }

    // Calling dispose twice must invoke each geometry/material dispose exactly once
    rig.dispose();
    rig.dispose();
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Post-dispose mutations are safe no-ops
    const rotBefore = rig.nodes.rudderPivot.rotation.y;
    rig.setControlSurfaces(0.5, 0.5, 0.9);
    rig.setHatchOpen(1);
    rig.setGearDeploy(0);
    rig.update(0.1, 10, 1);
    expect(rig.nodes.rudderPivot.rotation.y).toBe(rotBefore);
  });

  it('sets roughness to 1.0 on PBR-mapped materials so roughnessMap is not double-multiplied', () => {
    const makeTex = () => new THREE.Texture();
    const makeMaps = () => ({
      map: makeTex(),
      roughnessMap: makeTex(),
      bumpMap: makeTex(),
    });
    const mockPbr = {
      brushedAluminum: makeMaps(),
      walnutVeneer: makeMaps(),
      rubberGasket: makeMaps(),
    } as unknown as import('../src/cockpit/pbrTextures').CockpitPbrLibrary;

    const rigWithPbr = createSolExterior({ pbrMaps: mockPbr });
    const matsWithPbr = new Set<THREE.MeshStandardMaterial>();
    for (const mesh of collectMeshes(rigWithPbr.group)) {
      matsWithPbr.add(mesh.material as THREE.MeshStandardMaterial);
    }

    const mappedColors = new Set<number>();
    for (const mat of matsWithPbr) {
      if (mat.roughnessMap) {
        expect(mat.roughness).toBe(1.0);
        mappedColors.add(mat.color.getHex());
      } else if (mat.transparent) {
        const phys = mat as THREE.MeshPhysicalMaterial;
        expect(phys.roughness).toBeCloseTo(0.18, 5);
        expect(phys.clearcoatRoughness).toBeCloseTo(0.14, 5);
      } else {
        expect(mat.roughness).toBeGreaterThanOrEqual(0.42);
        expect(mat.roughness).toBeLessThan(1.0);
      }
    }
    expect(mappedColors.has(0xb6bec8)).toBe(true); // brushedSilverMat
    expect(mappedColors.has(CRAFT_SPECS.sol_drifter.shellColorHex)).toBe(true); // darkTrimMat
    expect(mappedColors.has(0x824c2a)).toBe(true); // walnutMat
    expect(mappedColors.has(0x1a1c22)).toBe(true); // rubberMat
    rigWithPbr.dispose();

    const rigNoPbr = createSolExterior({ pbrMaps: null });
    const matsNoPbr = new Map<number, THREE.MeshStandardMaterial>();
    for (const mesh of collectMeshes(rigNoPbr.group)) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      matsNoPbr.set(mat.color.getHex(), mat);
    }
    expect(matsNoPbr.get(0xb6bec8)?.roughness).toBeCloseTo(0.43, 5);
    expect(matsNoPbr.get(CRAFT_SPECS.sol_drifter.shellColorHex)?.roughness).toBeCloseTo(0.48, 5);
    expect(matsNoPbr.get(0x824c2a)?.roughness).toBeCloseTo(0.5, 5);
    expect(matsNoPbr.get(0x1a1c22)?.roughness).toBeCloseTo(0.86, 5);
    rigNoPbr.dispose();
  });

  it('supports rival LOD (12..18 visible dc, zero shadows, full PBR + weathering + clear unweathered glass)', () => {
    const shared = createCraftWeatheringUniforms();
    const rig = createSolExterior({ lod: 'rival', weatheringUniforms: shared });
    const meshes = collectMeshes(rig.group);
    const visibleMeshes = meshes.filter((m) => m.visible);

    expect(visibleMeshes.length).toBeGreaterThanOrEqual(12);
    expect(visibleMeshes.length).toBeLessThanOrEqual(18);
    expect(rig.getShadowCasterCount()).toBe(0);
    for (const m of meshes) {
      expect(m.castShadow).toBe(false);
    }

    const uniqueMats = new Set<THREE.Material>();
    for (const m of visibleMeshes) {
      uniqueMats.add(m.material as THREE.Material);
    }
    let glassMat: THREE.MeshPhysicalMaterial | undefined;
    let hasPbrHull = false;
    for (const mat of uniqueMats) {
      if (mat.transparent && mat instanceof THREE.MeshPhysicalMaterial) {
        glassMat = mat;
        expect(mat.roughness).toBeCloseTo(0.18, 5);
        expect(mat.clearcoatRoughness).toBeCloseTo(0.14, 5);
        expect(mat.customProgramCacheKey?.() ?? '').not.toBe(CRAFT_WEATHERING_CACHE_KEY);
      } else {
        expect(mat.customProgramCacheKey()).toBe(CRAFT_WEATHERING_CACHE_KEY);
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map && std.normalMap && std.roughnessMap) hasPbrHull = true;
      }
    }
    expect(glassMat).toBeDefined();
    expect(hasPbrHull).toBe(true);

    // Rival articulation setters remain safe no-ops and dispose is idempotent
    rig.setGearDeploy(0);
    rig.setHatchOpen(1);
    rig.setControlSurfaces(0.4, -0.3, 0.2);
    rig.update(0.016, 1.0, 0.5);
    rig.dispose();
    rig.dispose();
  });
});
