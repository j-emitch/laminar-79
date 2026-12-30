import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createStardustMount } from '../src/boarding/mountStardust';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import {
  CHRONOS_EXTERIOR_MAX_DRAWABLES,
  CHRONOS_EXTERIOR_MAX_SHADOW_CASTERS,
  CHRONOS_EXTERIOR_MIN_SHADOW_CASTERS,
  createChronosExterior,
} from '../src/render/crafts/chronosExterior';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  CRAFT_WEATHERING_FRAGMENT_PARS,
  createCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';
import {
  SOL_EXTERIOR_MAX_DRAWABLES,
  SOL_EXTERIOR_MAX_SHADOW_CASTERS,
  SOL_EXTERIOR_MIN_SHADOW_CASTERS,
  createSolExterior,
} from '../src/render/crafts/solExterior';
import {
  STARDUST_EXTERIOR_BUDGET,
  createStardustExterior,
} from '../src/render/crafts/stardustExterior';
import { createVelvetExterior } from '../src/render/crafts/velvetExterior';

function glslSmoothstep(lo: number, hi: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

function evalScorchForward(nz: number, pz: number): number {
  const aeroForward = glslSmoothstep(0.14, 0.78, -nz);
  const noseGradient = 1.0 - glslSmoothstep(-3.2, 1.2, pz);
  const noseTip = 1.0 - glslSmoothstep(-5.8, -2.5, pz);
  const flatVerticalDamp =
    1.0 - 0.84 * glslSmoothstep(0.86, 0.99, -nz) * glslSmoothstep(-3.0, -1.2, pz);
  const tipStagnation = noseTip * glslSmoothstep(0.0, 0.3, -nz) * 0.78;
  return Math.max(
    0,
    Math.min(
      1,
      Math.max(aeroForward * (0.28 + 0.72 * noseGradient), tipStagnation) * flatVerticalDamp
    )
  );
}

describe('r14 crafts geometry & weathering fixes', () => {
  it('upgrades chronos, stardust, and sol exteriors to >= 8,500 tris within drawable and shadow-caster budgets', () => {
    const shared = createCraftWeatheringUniforms();

    const chronos = createChronosExterior({ weatheringUniforms: shared });
    const stardust = createStardustExterior({ weatheringUniforms: shared });
    const sol = createSolExterior({ weatheringUniforms: shared });
    const velvet = createVelvetExterior({ weatheringUniforms: shared });

    try {
      const chronosCounts = countSceneDrawables(chronos.group, false);
      expect(chronosCounts.triangles).toBeGreaterThanOrEqual(8500);
      expect(chronosCounts.meshes + chronosCounts.instancedMeshes).toBeLessThanOrEqual(
        CHRONOS_EXTERIOR_MAX_DRAWABLES
      );
      expect(chronos.shadowCasters.length).toBeGreaterThanOrEqual(
        CHRONOS_EXTERIOR_MIN_SHADOW_CASTERS
      );
      expect(chronos.shadowCasters.length).toBeLessThanOrEqual(
        CHRONOS_EXTERIOR_MAX_SHADOW_CASTERS
      );

      const stardustCounts = countSceneDrawables(stardust.group, false);
      let stardustCasters = 0;
      stardust.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh && obj.castShadow) stardustCasters++;
      });
      expect(stardustCounts.triangles).toBeGreaterThanOrEqual(8500);
      expect(stardustCounts.meshes + stardustCounts.instancedMeshes).toBeLessThanOrEqual(
        STARDUST_EXTERIOR_BUDGET.maxDrawables
      );
      expect(stardustCasters).toBeGreaterThanOrEqual(STARDUST_EXTERIOR_BUDGET.minShadowCasters);
      expect(stardustCasters).toBeLessThanOrEqual(STARDUST_EXTERIOR_BUDGET.maxShadowCasters);

      const solCounts = countSceneDrawables(sol.group, false);
      expect(solCounts.triangles).toBeGreaterThanOrEqual(8500);
      expect(sol.getDrawableCount()).toBeLessThanOrEqual(SOL_EXTERIOR_MAX_DRAWABLES);
      expect(sol.getShadowCasterCount()).toBeGreaterThanOrEqual(SOL_EXTERIOR_MIN_SHADOW_CASTERS);
      expect(sol.getShadowCasterCount()).toBeLessThanOrEqual(SOL_EXTERIOR_MAX_SHADOW_CASTERS);

      // Sol rival LOD keeps 12..18 visible meshes and zero shadow casters.
      const solRival = createSolExterior({ lod: 'rival', weatheringUniforms: shared });
      try {
        let solRivalVisible = 0;
        solRival.group.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh && obj.visible) solRivalVisible++;
        });
        expect(solRivalVisible).toBeGreaterThanOrEqual(12);
        expect(solRivalVisible).toBeLessThanOrEqual(18);
        expect(solRival.getShadowCasterCount()).toBe(0);
      } finally {
        solRival.dispose();
      }

      // Velvet preserves drawable/caster budgets, 12 louvers, and 9.1..9.6 wingspan.
      const velvetCounts = countSceneDrawables(velvet.group, false);
      let velvetCasters = 0;
      velvet.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh && obj.castShadow) velvetCasters++;
      });
      expect(velvetCounts.meshes + velvetCounts.instancedMeshes).toBeLessThanOrEqual(32);
      expect(velvetCasters).toBeGreaterThanOrEqual(2);
      expect(velvetCasters).toBeLessThanOrEqual(6);
      const louvers = velvet.group.getObjectByName(
        'velvet_coanda_louver_shutters'
      ) as THREE.InstancedMesh;
      expect(louvers.count).toBe(12);
      velvet.group.updateMatrixWorld(true);
      const velvetBox = new THREE.Box3().setFromObject(velvet.group);
      const velvetSpan = velvetBox.max.x - velvetBox.min.x;
      expect(velvetSpan).toBeGreaterThan(9.1);
      expect(velvetSpan).toBeLessThan(9.6);
    } finally {
      chronos.dispose();
      stardust.dispose();
      sol.dispose();
      velvet.dispose();
    }
  });

  it('weights scorchForward by axial nose gradient, damps flat vertical mid-body intakes, and keeps lo < hi smoothsteps', () => {
    expect(CRAFT_WEATHERING_CACHE_KEY).toBe('craft-weather-pbr-v1');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('cwAeroForward = smoothstep(0.14, 0.78, -cwN.z)');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('cwNoseGradient = 1.0 - smoothstep(-3.2, 1.2, cwP.z)');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('cwNoseTip = 1.0 - smoothstep(-5.8, -2.5, cwP.z)');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain(
      'cwFlatVerticalDamp = 1.0 - 0.84 * smoothstep(0.86, 0.99, -cwN.z) * smoothstep(-4.4, -3.2, cwP.z)'
    );
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('cwForward * cwFlatVerticalDamp');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain(
      'cwScorchEmissive = min(cwEmberColor * cwHotCore * 0.48, vec3(0.65))'
    );

    // Every numeric smoothstep(lo, hi, ...) in the weathering shader strictly obeys lo < hi.
    const smoothstepRe = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    let match: RegExpExecArray | null;
    let checked = 0;
    while ((match = smoothstepRe.exec(CRAFT_WEATHERING_FRAGMENT_PARS)) !== null) {
      checked++;
      expect(Number(match[1])).toBeLessThan(Number(match[2]));
    }
    expect(checked).toBeGreaterThanOrEqual(4);

    // Verify response curve: nose tip hot, tapered nose lit, flat mid-body intakes/bulkhead damped.
    const noseTip = evalScorchForward(-0.95, -5.5);
    const taperedNose = evalScorchForward(-0.5, -4.5);
    const midIntake = evalScorchForward(-0.98, -0.6);
    const stardustBulkhead = evalScorchForward(-1.0, 0.0);

    expect(noseTip).toBeCloseTo(1.0, 3);
    expect(taperedNose).toBeGreaterThan(0.3);
    expect(midIntake).toBeLessThan(noseTip * 0.45);
    expect(stardustBulkhead).toBeLessThan(0.28);
  });

  it('grounds and hides Stardust liftNodeRing while idle (rampDeploy 0 and 0.05) and fades it in with active beam', () => {
    const mount = createStardustMount();
    try {
      const ring = mount.visual.group.getObjectByName('stardust_lift_node_ring') as THREE.Mesh;
      expect(ring).toBeDefined();
      const mat = ring.material as THREE.MeshStandardMaterial;

      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
      expect(ring.position.y).toBeCloseTo(0.016, 4);

      const pos = { x: 0, y: 0, z: 0 };

      // Idle parked pose: rampDeploy = 0
      mount.visual.setParkedPose(pos, 0, 0, 0, false);
      expect(ring.visible).toBe(false);
      expect(mat.opacity).toBe(0);
      expect(mat.emissiveIntensity).toBe(0);

      // Early pre-beam threshold: rampDeploy = 0.05
      mount.visual.setParkedPose(pos, 0, 0.2, 0.05, false);
      expect(ring.visible).toBe(false);
      expect(mat.opacity).toBe(0);
      expect(mat.emissiveIntensity).toBe(0);

      // Below idle walk-around threshold (0.62): rampDeploy = 0.25 stays hidden
      mount.visual.setParkedPose(pos, 0, 0.5, 0.25, false);
      expect(ring.visible).toBe(false);
      expect(mat.opacity).toBe(0);
      expect(mat.emissiveIntensity).toBe(0);

      // Mid-beam & full-beam: smoothly visible and bloom-safe
      mount.visual.setParkedPose(pos, 0, 0.8, 0.75, false);
      expect(ring.visible).toBe(true);
      expect(mat.opacity).toBeGreaterThan(0.2);
      expect(mat.opacity).toBeLessThan(0.72);
      expect(mat.emissiveIntensity).toBeGreaterThan(0.1);
      expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.85);

      mount.visual.setParkedPose(pos, 0, 1.0, 1.0, false);
      expect(ring.visible).toBe(true);
      expect(mat.opacity).toBeCloseTo(0.72, 4);
      expect(mat.emissiveIntensity).toBeGreaterThanOrEqual(0.42);
      expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.85);
    } finally {
      mount.visual.dispose();
    }
  });
});
