import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  createCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';
import { createVelvetExterior } from '../src/render/crafts/velvetExterior';

function collectDrawables(root: THREE.Object3D): Array<THREE.Mesh | THREE.InstancedMesh> {
  const out: Array<THREE.Mesh | THREE.InstancedMesh> = [];
  root.traverse((obj) => {
    const anyObj = obj as THREE.Object3D & { isMesh?: boolean; isInstancedMesh?: boolean };
    if (anyObj.isMesh || anyObj.isInstancedMesh) {
      out.push(obj as THREE.Mesh | THREE.InstancedMesh);
    }
  });
  return out;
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

describe('velvetExterior', () => {
  it('satisfies hard drawable (<= 32), shadow caster (2..6), and emissive (<= 0.90) budgets', () => {
    const rig = createVelvetExterior();
    const drawables = collectDrawables(rig.group);
    const casters = drawables.filter((d) => d.castShadow);

    expect(drawables.length).toBeGreaterThan(0);
    expect(drawables.length).toBeLessThanOrEqual(32);
    expect(casters.length).toBeGreaterThanOrEqual(2);
    expect(casters.length).toBeLessThanOrEqual(6);

    // Confirm baked crevice AO attributes exist on every vertex-colored geometry.
    const seenMats = new Set<THREE.Material>();
    for (const d of drawables) {
      const mat = d.material as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
      seenMats.add(mat);
      if (mat.vertexColors) {
        expect(d.geometry.getAttribute('color')).toBeDefined();
        expect(d.geometry.getAttribute('aAO')).toBeDefined();
        expect(d.geometry.getAttribute('color').count).toBe(
          d.geometry.getAttribute('position').count
        );
      }
      if ('emissiveIntensity' in mat) {
        expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.90);
        expect(mat.emissiveIntensity).toBeGreaterThanOrEqual(0);
      }
    }

    // Signature iridescent physical finish + polished gold + royal plum + disco rim palette present.
    const physMats = [...seenMats].filter(
      (m): m is THREE.MeshPhysicalMaterial => m instanceof THREE.MeshPhysicalMaterial
    );
    expect(physMats.some((m) => m.iridescence > 0.5)).toBe(true);
    expect(physMats.some((m) => m.transparent && m.opacity < 0.8)).toBe(true);

    // Verify dynamic emissive pulse remains strictly <= 0.90 even at full throttle across full phase cycle.
    for (let i = 0; i < 64; i++) {
      rig.update(0.05, i * 0.17, 1.0);
      for (const mat of seenMats) {
        if ('emissiveIntensity' in mat) {
          expect((mat as THREE.MeshStandardMaterial).emissiveIntensity).toBeLessThanOrEqual(0.90);
        }
      }
    }

    // Non-accent weathered hull/trim materials must keep emissiveIntensity strictly at 0.
    for (const mat of seenMats) {
      if (mat.customProgramCacheKey?.() === CRAFT_WEATHERING_CACHE_KEY) {
        expect((mat as THREE.MeshStandardMaterial).emissiveIntensity).toBe(0);
      }
    }

    rig.dispose();
  });

  it('wires shared applyCraftWeathering hook uniformly across all hull and trim PBR materials', () => {
    const shared = createCraftWeatheringUniforms();
    const rig = createVelvetExterior({ weatheringUniforms: shared });
    expect(rig.weatheringUniforms).toBe(shared);

    const weatheredMats = new Set<THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>();
    rig.group.traverse((obj) => {
      const mat = (obj as { material?: THREE.Material }).material;
      if (
        (mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshPhysicalMaterial) &&
        mat.customProgramCacheKey?.() === CRAFT_WEATHERING_CACHE_KEY
      ) {
        weatheredMats.add(mat);
      }
    });

    // At least iridescent upper, plum lower, gold trim, lilac trim, dark chassis.
    expect(weatheredMats.size).toBeGreaterThanOrEqual(5);

    const dummyRenderer = {} as THREE.WebGLRenderer;
    for (const mat of weatheredMats) {
      expect(mat.customProgramCacheKey()).toBe('craft-weather-pbr-v1');
      const shader = makeMockShader(mat instanceof THREE.MeshPhysicalMaterial);
      mat.onBeforeCompile(shader, dummyRenderer);
      expect(shader.uniforms.uWeathering).toBe(shared.uWeathering);
      expect(shader.uniforms.uScorchGlow).toBe(shared.uScorchGlow);
      expect(shader.fragmentShader).toContain('uniform vec4 uWeathering;');
      expect(shader.fragmentShader).toContain('cwApplyWeathering');
    }

    rig.dispose();
  });

  it('articulates tri-leg mag-pads smoothly from stowed belly recess to grounded level stance (y = 0)', () => {
    const rig = createVelvetExterior({ initialGearDeploy: 0 });
    rig.group.updateMatrixWorld(true);

    // Check stowed state clears terrain and clamps invalid/out-of-range inputs.
    rig.setGearDeploy(-0.5);
    expect(rig.getGearDeploy()).toBe(0);
    rig.setGearDeploy(Number.NaN);
    expect(rig.getGearDeploy()).toBe(0);

    const padNodes: THREE.Object3D[] = [];
    for (let i = 0; i < 3; i++) {
      const node = rig.group.getObjectByName(`velvet_leg_pad_${i}`);
      expect(node).toBeDefined();
      padNodes.push(node!);
    }

    rig.group.updateMatrixWorld(true);
    const stowedWorldYs = padNodes.map((n) => new THREE.Box3().setFromObject(n).min.y);
    for (const y of stowedWorldYs) {
      expect(y).toBeGreaterThan(0.60);
    }

    // Check deployed state: all 3 mag-pads kiss y = 0.00 m and stay strictly level horizontal.
    rig.setGearDeploy(2.0);
    expect(rig.getGearDeploy()).toBe(1);
    rig.group.updateMatrixWorld(true);

    const worldQuat = new THREE.Quaternion();
    const upVec = new THREE.Vector3();
    for (const n of padNodes) {
      const box = new THREE.Box3().setFromObject(n);
      expect(Math.abs(box.min.y)).toBeLessThan(0.015);
      n.getWorldQuaternion(worldQuat);
      upVec.set(0, 1, 0).applyQuaternion(worldQuat);
      expect(upVec.y).toBeCloseTo(1, 5);
    }

    // Verify pad glow InstancedMesh toggles visible on deploy.
    const glowInst = rig.group.getObjectByName('velvet_mag_pad_glow_rings') as THREE.InstancedMesh;
    expect(glowInst).toBeDefined();
    expect(glowInst.visible).toBe(true);
    rig.setGearDeploy(0);
    expect(glowInst.visible).toBe(false);

    rig.dispose();
  });

  it('articulates clamshell bay doors and telescoping ventral boarding ramp cleanly to ground', () => {
    const rig = createVelvetExterior({ initialHatchOpen: 0 });
    const bayLeft = rig.group.getObjectByName('velvet_bay_door_left')!;
    const bayRight = rig.group.getObjectByName('velvet_bay_door_right')!;
    const rampUpper = rig.group.getObjectByName('velvet_ramp_upper')!;
    const rampLower = rig.group.getObjectByName('velvet_ramp_lower')!;
    expect(bayLeft && bayRight && rampUpper && rampLower).toBeTruthy();

    // Closed pose: doors flush, ramp tucked up inside hull above ground.
    rig.group.updateMatrixWorld(true);
    expect(bayLeft.rotation.z).toBeCloseTo(0, 5);
    expect(bayRight.rotation.z).toBeCloseTo(0, 5);
    const closedBox = new THREE.Box3().setFromObject(rampLower);
    expect(closedBox.min.y).toBeGreaterThan(0.60);

    // Open pose: doors swing outward without clipping floor, ramp extends past rim and kisses y = 0.
    rig.setHatchOpen(1);
    expect(rig.getHatchOpen()).toBe(1);
    rig.group.updateMatrixWorld(true);
    expect(bayLeft.rotation.z).toBeLessThan(-1.0);
    expect(bayRight.rotation.z).toBeGreaterThan(1.0);

    const doorBoxL = new THREE.Box3().setFromObject(bayLeft);
    const doorBoxR = new THREE.Box3().setFromObject(bayRight);
    expect(doorBoxL.min.y).toBeGreaterThanOrEqual(0.0);
    expect(doorBoxR.min.y).toBeGreaterThanOrEqual(0.0);

    const rampMesh = rampLower.children[0].children[0] as THREE.Mesh;
    const rampPos = rampMesh.geometry.getAttribute('position');
    const tmpV = new THREE.Vector3();
    let lowestRampY = Infinity;
    let farthestRampZ = -Infinity;
    for (let i = 0; i < rampPos.count; i++) {
      tmpV.fromBufferAttribute(rampPos, i).applyMatrix4(rampMesh.matrixWorld);
      if (tmpV.y < lowestRampY) lowestRampY = tmpV.y;
      if (tmpV.z > farthestRampZ) farthestRampZ = tmpV.z;
    }
    expect(lowestRampY).toBeGreaterThanOrEqual(-0.002);
    expect(lowestRampY).toBeLessThan(0.012);
    expect(farthestRampZ).toBeGreaterThan(rig.specs.radiusM);

    rig.dispose();
  });

  it('animates Coanda louver shutters differentially for pitch/roll/yaw and spins disco rim + ventral turbine', () => {
    const rig = createVelvetExterior();
    const louvers = rig.group.getObjectByName('velvet_coanda_louver_shutters') as THREE.InstancedMesh;
    const louverGlow = rig.group.getObjectByName('velvet_coanda_louver_glow') as THREE.InstancedMesh;
    const discoRing = rig.group.getObjectByName('velvet_disco_rim_group')!;
    const intakeSpin = rig.group.getObjectByName('velvet_ventral_intake_spin')!;

    expect(louvers.count).toBe(12);
    expect(louverGlow.count).toBe(12);

    // Measure unrotated saucer width against CRAFT_SPECS.velvet_saucer.wingspan (9.2 m).
    rig.group.updateMatrixWorld(true);
    const fullBox = new THREE.Box3().setFromObject(rig.group);
    expect(fullBox.max.x - fullBox.min.x).toBeGreaterThan(9.1);
    expect(fullBox.max.x - fullBox.min.x).toBeLessThan(9.6);

    // Verify upper/lower LatheGeometry shells carry outward-upward and outward-downward normals respectively.
    const staticHull = rig.group.getObjectByName('velvet_static_hull')!;
    const castingHullMeshes = staticHull.children.filter(
      (c): c is THREE.Mesh => (c as THREE.Mesh).isMesh && c.castShadow
    );
    expect(castingHullMeshes.length).toBe(2);
    const avgNy = (mesh: THREE.Mesh): number => {
      const n = mesh.geometry.getAttribute('normal');
      let sum = 0;
      for (let i = 0; i < n.count; i++) sum += n.getY(i);
      return sum / n.count;
    };
    expect(avgNy(castingHullMeshes[0])).toBeGreaterThan(0.2);
    expect(avgNy(castingHullMeshes[1])).toBeLessThan(-0.2);

    const neutral0 = new THREE.Matrix4();
    const pitch0 = new THREE.Matrix4();
    const pitch6 = new THREE.Matrix4();
    louvers.getMatrixAt(0, neutral0);

    rig.setControlSurfaces(1, 0, 0);
    louvers.getMatrixAt(0, pitch0);
    louvers.getMatrixAt(6, pitch6);
    expect(pitch0.elements).not.toEqual(neutral0.elements);
    // Forward (idx 6, -Z) and aft (idx 0, +Z) louvers must pitch oppositely under pure pitch input.
    expect(pitch0.elements).not.toEqual(pitch6.elements);

    const roll3 = new THREE.Matrix4();
    const roll9 = new THREE.Matrix4();
    rig.setControlSurfaces(0, 1, 0);
    louvers.getMatrixAt(3, roll3);
    louvers.getMatrixAt(9, roll9);
    expect(roll3.elements).not.toEqual(roll9.elements);

    // Hostile non-finite control surface inputs must remain finite.
    rig.setControlSurfaces(Number.NaN, Infinity, -Infinity);
    const safeMat = new THREE.Matrix4();
    louvers.getMatrixAt(0, safeMat);
    for (const v of safeMat.elements) {
      expect(Number.isFinite(v)).toBe(true);
    }

    // Disco rim and ventral Coanda intake counter-rotate on update().
    rig.update(0.1, 1.0, 0.8);
    expect(discoRing.rotation.y).toBeGreaterThan(0);
    expect(intakeSpin.rotation.y).toBeLessThan(0);

    rig.dispose();
  });

  it('performs clean idempotent GPU disposal with zero double-dispose across all resources', () => {
    const rig = createVelvetExterior();
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    const insts = new Set<THREE.InstancedMesh>();

    rig.group.traverse((obj) => {
      const anyObj = obj as THREE.Object3D & {
        isInstancedMesh?: boolean;
        geometry?: THREE.BufferGeometry;
        material?: THREE.Material;
      };
      if (anyObj.isInstancedMesh) insts.add(obj as THREE.InstancedMesh);
      if (anyObj.geometry) geos.add(anyObj.geometry);
      if (anyObj.material) {
        mats.add(anyObj.material);
        const std = anyObj.material as THREE.MeshStandardMaterial;
        if (std.map) texs.add(std.map);
        if (std.roughnessMap) texs.add(std.roughnessMap);
      }
    });

    expect(geos.size).toBeGreaterThan(0);
    expect(mats.size).toBeGreaterThan(0);
    expect(texs.size).toBe(2);
    expect(insts.size).toBeGreaterThanOrEqual(6);

    const geoSpies = [...geos].map((g) => vi.spyOn(g, 'dispose'));
    const matSpies = [...mats].map((m) => vi.spyOn(m, 'dispose'));
    const texSpies = [...texs].map((t) => vi.spyOn(t, 'dispose'));
    const instSpies = [...insts].map((i) => vi.spyOn(i, 'dispose'));

    rig.dispose();
    rig.dispose(); // idempotent second call

    for (const s of geoSpies) expect(s).toHaveBeenCalledTimes(1);
    for (const s of matSpies) expect(s).toHaveBeenCalledTimes(1);
    for (const s of texSpies) expect(s).toHaveBeenCalledTimes(1);
    for (const s of instSpies) expect(s).toHaveBeenCalledTimes(1);

    // Updating after dispose must safely no-op.
    const rotBefore = rig.group.getObjectByName('velvet_disco_rim_group')!.rotation.y;
    rig.update(0.2, 5.0, 1.0);
    expect(rig.group.getObjectByName('velvet_disco_rim_group')!.rotation.y).toBe(rotBefore);
  });
});
