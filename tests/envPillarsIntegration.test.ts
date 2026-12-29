import * as THREE from 'three';
import { afterAll, describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import {
  buildClimateWeatherParticles,
  buildHyperRealTerrain,
  buildHyperRealWater,
  buildInstancedBiomeProps,
  buildVolumetricCloudDeck,
  buildVolumetricGodRays,
  buildWaterfallsAndMist,
  createAtmosphericSkyDome,
  disposeEnvironmentStaticCaches,
  SKY_SCATTER_GLSL,
} from '../src/render/environmentBuilders';
import { AERIAL_FOG_GLSL } from '../src/render/atmosphericFog';
import { getSharedCausticsTexture } from '../src/render/causticsShader';
import {
  PlanarReflectionController,
  REFLECTION_LAYER,
  computeWaterClipY,
} from '../src/render/planarReflection';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { SWELL_EPOCH } from '../src/sim/swell';

const GLSL_RESERVED_RE = /\b(?:sample|half|fixed|active|input|output|filter)\b/;

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function extractDeclaredGlslUniforms(src: string): string[] {
  const out: string[] = [];
  const stripped = stripGlslComments(src);
  const re = /\buniform\s+(?:highp|mediump|lowp\s+)?\w+\s+([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    for (const part of m[1].split(',')) {
      const name = part.trim().replace(/\s*\[[^\]]*\]\s*$/, '');
      if (/^[A-Za-z_]\w*$/.test(name)) out.push(name);
    }
  }
  return out;
}

function findDeadGlslUniforms(mat: THREE.ShaderMaterial): string[] {
  const dead: string[] = [];
  const vert = stripGlslComments(mat.vertexShader);
  const frag = stripGlslComments(mat.fragmentShader);
  const declared = new Set([
    ...extractDeclaredGlslUniforms(vert),
    ...extractDeclaredGlslUniforms(frag),
  ]);
  const stripUniformStmts = (s: string) =>
    s.replace(/\buniform\s+(?:highp|mediump|lowp\s+)?\w+\s+[^;]+;/g, '');
  const body = `${stripUniformStmts(vert)}\n${stripUniformStmts(frag)}`;
  for (const name of Object.keys(mat.uniforms)) {
    if (!declared.has(name) || !new RegExp(`\\b${name}\\b`).test(body)) {
      dead.push(name);
    }
  }
  return dead;
}

function findInvertedSmoothsteps(src: string, label: string): string[] {
  const out: string[] = [];
  const stripped = stripGlslComments(src);
  const re = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    if (Number(m[1]) >= Number(m[2])) {
      out.push(`${label}: smoothstep(${m[1]}, ${m[2]}, ...)`);
    }
  }
  return out;
}

function findReservedWords(src: string, label: string): string[] {
  const stripped = stripGlslComments(src);
  const match = GLSL_RESERVED_RE.exec(stripped);
  return match ? [`${label}: ${match[0]}`] : [];
}

function disposeAll(items: Array<{ dispose(): void }>): void {
  const seen = new Set<{ dispose(): void }>();
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      item.dispose();
    }
  }
}

describe('environmentBuilders 12-pillar integration', () => {
  afterAll(() => {
    disposeEnvironmentStaticCaches();
  });

  it('wires Vogel PCF shadows, Voronoi caustics, planar reflections, fog, SSS, contact AO, and REFLECTION_LAYER with spotless GLSL across all 8 worlds', () => {
    const refLayerCheck = new THREE.Layers();
    refLayerCheck.set(REFLECTION_LAYER);

    const inverted: string[] = [];
    const reserved: string[] = [];
    const deadAll: string[] = [];

    const auditObject = (obj: THREE.Object3D, label: string) => {
      const seen = new Set<THREE.ShaderMaterial>();
      obj.traverse((child) => {
        if (!(child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.Line)) {
          return;
        }
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const mat of mats) {
          if (mat instanceof THREE.ShaderMaterial && !seen.has(mat)) {
            seen.add(mat);
            for (const d of findDeadGlslUniforms(mat)) deadAll.push(`${label}:${d}`);
            inverted.push(...findInvertedSmoothsteps(mat.vertexShader, `${label}:vert`));
            inverted.push(...findInvertedSmoothsteps(mat.fragmentShader, `${label}:frag`));
            reserved.push(...findReservedWords(mat.vertexShader, `${label}:vert`));
            reserved.push(...findReservedWords(mat.fragmentShader, `${label}:frag`));
          }
        }
      });
    };

    let checkedOceanSwell = false;

    for (const world of FLIGHT_WORLDS) {
      const enc = ENCOUNTERS.find((e) => e.id === world);
      expect(enc, `encounter ${world}`).toBeDefined();
      const terrain = new RegionTerrain(enc!.terrainConfig);
      terrain.extended = true;
      const disposables: Array<{ dispose(): void }> = [];

      const skyDome = createAtmosphericSkyDome(enc!.climateConfig);
      expect(skyDome.mesh.layers.test(refLayerCheck), `skyDome REFLECTION_LAYER on ${world}`).toBe(true);
      auditObject(skyDome.mesh, `skyDome:${world}`);
      skyDome.dispose?.();

      const tHandle = buildHyperRealTerrain(terrain, enc!.climateConfig, disposables);
      expect(tHandle.mesh.layers.test(refLayerCheck), `terrain REFLECTION_LAYER on ${world}`).toBe(true);
      tHandle.mesh.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          expect(child.layers.test(refLayerCheck), `terrain child ${child.name} REFLECTION_LAYER on ${world}`).toBe(true);
        }
      });
      auditObject(tHandle.mesh, `terrain:${world}`);

      const tMat = tHandle.mesh.material as THREE.ShaderMaterial;
      expect(tMat.fragmentShader).not.toContain('evalShadowBilinearTap');
      expect(tMat.fragmentShader).toContain('distToCam > 360.0');
      expect(tMat.fragmentShader).toContain('evalAerialVolumetricFog');
      expect(tMat.fragmentShader).toContain('evalGlacierIceSSS');
      expect(tMat.fragmentShader).toContain('evalMagmaCrustGlowSSS');
      expect(tMat.fragmentShader).toContain('aoEvalContactOccluders');
      expect(tMat.fragmentShader).toContain('if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;');
      expect(tMat.fragmentShader).toContain('pmMicroDetail2');
      expect(tMat.fragmentShader).toContain('pmWetnessFactor');
      expect(tMat.fragmentShader).toContain('pmApplyShorelineWetness');
      expect(tMat.fragmentShader).toContain('evalVoronoiCaustics');
      expect(tHandle.uniforms.uIsPlanarPass.value).toBe(0);
      expect(tHandle.uniforms.uCausticsTex.value).toBe(getSharedCausticsTexture());
      tHandle.setPlanarClipPass?.(true, 12.5);
      expect(tHandle.uniforms.uIsPlanarPass.value).toBe(1);
      expect(tHandle.uniforms.uWaterClipY.value).toBe(12.5);
      tHandle.setPlanarClipPass?.(false);
      expect(tHandle.uniforms.uIsPlanarPass.value).toBe(0);
      tHandle.setCausticsChromatic?.(true);
      expect(tHandle.uniforms.uCausticsChromatic.value).toBe(1.0);
      tHandle.setCausticsChromatic?.(false);
      expect(tHandle.uniforms.uCausticsChromatic.value).toBe(0.0);
      expect(tHandle.uniforms.uShadowTapCount.value).toBe(9.0);
      tHandle.setShadowTapCount?.(5);
      expect(tHandle.uniforms.uShadowTapCount.value).toBe(5);
      tHandle.setShadowTapCount?.(99);
      expect(tHandle.uniforms.uShadowTapCount.value).toBe(9);
      tHandle.setShadowTapCount?.(0);
      expect(tHandle.uniforms.uShadowTapCount.value).toBe(1);
      tHandle.setShadowTapCount?.(4);
      expect(tHandle.uniforms.uShadowTapCount.value).toBe(4);
      tHandle.setContactOccluders?.({
        craftHull: { x: 10, y: 2, z: -5, radius: 4.5, fade: 0.85 },
      });
      const occ2 = (tHandle.uniforms.uContactOccluders.value as THREE.Vector4[])[2];
      expect(occ2.x).toBe(10);
      expect(occ2.y).toBe(2);
      expect(occ2.z).toBe(-5);
      expect(occ2.w).toBe(4.5);
      expect((tHandle.uniforms.uContactFade.value as Float32Array)[2]).toBeCloseTo(0.85, 5);

      const wHandle = buildHyperRealWater(terrain, enc!.climateConfig, disposables);
      if (wHandle) {
        expect(wHandle.mesh.layers.test(refLayerCheck), `water excluded from REFLECTION_LAYER on ${world}`).toBe(false);
        auditObject(wHandle.mesh, `water:${world}`);

        const wMat = wHandle.mesh.material as THREE.ShaderMaterial;
        const expectedWaterY =
          enc!.climateConfig.waterLevel > -900
            ? enc!.climateConfig.waterLevel
            : terrain.waterHeightAt(0, 0);

        expect(wMat.fragmentShader).not.toContain('evalShadowBilinearTap');
        expect(wMat.fragmentShader).not.toMatch(/\bcaust[AB]\b/);
        expect(wMat.fragmentShader).toContain('evalVoronoiCaustics');
        expect(wMat.fragmentShader).toContain('depth > 0.0 && depth < 14.0 && distToCam < 420.0');
        expect(wMat.fragmentShader).toContain('tarnDistFade');
        expect(wMat.fragmentShader).toContain('pxFootprint');
        expect(wMat.fragmentShader).not.toContain('vec3(mix(0.94, 1.24, volcanicMask))');
        expect(wMat.fragmentShader).toContain('evalWaveCrestBeerLambertSSS');
        expect(wMat.fragmentShader).toContain('evalAerialVolumetricFog');
        expect(wMat.fragmentShader).toContain('aoEvalContactOccluders');
        expect(wMat.fragmentShader).toContain('uPlanarReflectionMap');
        expect(wHandle.uniforms.uHasPlanarReflection.value).toBe(0.0);
        expect(wHandle.uniforms.uWaterClipY.value).toBeCloseTo(computeWaterClipY(expectedWaterY), 5);
        expect(wHandle.uniforms.uCausticsTex.value).toBe(getSharedCausticsTexture());

        wHandle.setShadowTapCount?.(5);
        expect(wHandle.uniforms.uShadowTapCount.value).toBe(5);
        wHandle.setCausticsChromatic?.(true);
        expect(wHandle.uniforms.uCausticsChromatic.value).toBe(1.0);
        wHandle.setCausticsChromatic?.(false);
        expect(wHandle.uniforms.uCausticsChromatic.value).toBe(0.0);

        const dummyTex = new THREE.DataTexture(new Uint8Array([1, 2, 3, 255]), 1, 1);
        const m = new THREE.Matrix4().makeTranslation(1, 2, 3);
        wHandle.setPlanarReflection?.(dummyTex, m, true, -2.5);
        expect(wHandle.uniforms.uHasPlanarReflection.value).toBe(1.0);
        expect(wHandle.uniforms.uPlanarReflectionMap.value).toBe(dummyTex);
        expect(wHandle.uniforms.uWaterClipY.value).toBe(-2.5);
        wHandle.setPlanarReflection?.(null, m, false);
        expect(wHandle.uniforms.uHasPlanarReflection.value).toBe(0.0);
        expect(wHandle.uniforms.uPlanarReflectionMap.value).not.toBeNull();
        dummyTex.dispose();

        if (terrain.config.biome === 'saturnia_spires' || terrain.config.biome === 'orrery_lab') {
          expect(wMat.vertexShader).toContain('uniform float uTime;');
          expect(wMat.vertexShader).toContain(`(uTime + ${SWELL_EPOCH})`);
          checkedOceanSwell = true;
        }
      }

      const wfHandle = buildWaterfallsAndMist(
        terrain.placeWaterfallsForBiome(),
        terrain,
        enc!.climateConfig,
        disposables
      );
      if (wfHandle) auditObject(wfHandle.group, `waterfalls:${world}`);

      const propsHandle = buildInstancedBiomeProps(
        terrain,
        enc!.climateConfig,
        enc!.calibrationRings ?? [],
        disposables
      );
      if (propsHandle) {
        for (const pm of propsHandle.meshes) {
          auditObject(pm, `biomeProps:${world}`);
          const pMat = pm.material as THREE.ShaderMaterial;
          expect(pMat.fragmentShader).toContain('evalFoliageTranslucencySSS');
          expect(pMat.fragmentShader).toContain('evalAerialVolumetricFog');
        }
        propsHandle.setShadowTapCount?.(4);
        for (const u of propsHandle.uniformsList) {
          expect(u.uShadowTapCount.value).toBe(4);
        }
      }

      const raysHandle = buildVolumetricGodRays(enc!.climateConfig, terrain, disposables);
      if (raysHandle) auditObject(raysHandle.mesh, `godRays:${world}`);
      const cloudHandle = buildVolumetricCloudDeck(enc!.climateConfig, 1979, disposables);
      if (cloudHandle) {
        auditObject(cloudHandle.mesh, `cloudDeck:${world}`);
        if (cloudHandle.strataMeshes) {
          for (const sm of cloudHandle.strataMeshes) auditObject(sm, `cloudStrata:${world}`);
        }
        if (cloudHandle.godRaysMesh) auditObject(cloudHandle.godRaysMesh, `cloudGodRays:${world}`);
      }
      const weatherHandle = buildClimateWeatherParticles(enc!.climateConfig, disposables);
      auditObject(weatherHandle.mesh, `weather:${world}`);

      disposeAll(disposables);
    }

    expect(checkedOceanSwell).toBe(true);
    expect(deadAll).toEqual([]);
    expect(inverted).toEqual([]);
    expect(reserved).toEqual([]);
  }, 30_000);

  it('toggles terrain uIsPlanarPass/uWaterClipY automatically during PlanarReflectionController.renderIfDue and unregisters on dispose', () => {
    const enc = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    const terrain = new RegionTerrain(enc.terrainConfig);
    const disposables: Array<{ dispose(): void }> = [];
    const tHandle = buildHyperRealTerrain(terrain, enc.climateConfig, disposables);
    const ctrl = new PlanarReflectionController();
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 6500);
    cam.position.set(0, 45, 0);
    cam.updateMatrixWorld(true);
    let sawPlanarPass = 0;
    let sawClipY = Number.NaN;
    let currentTarget: THREE.WebGLRenderTarget | null = null;
    const mockRenderer = {
      getRenderTarget: () => currentTarget,
      setRenderTarget: (rt: THREE.WebGLRenderTarget | null) => {
        currentTarget = rt;
      },
      render: () => {
        sawPlanarPass = tHandle.uniforms.uIsPlanarPass.value;
        sawClipY = tHandle.uniforms.uWaterClipY.value;
      },
    };
    const ran = ctrl.renderIfDue({
      renderer: mockRenderer,
      scene: new THREE.Scene(),
      camera: cam,
      tier: 'ULTRA',
      frameIndex: 0,
      waterLevel: 18,
      aglM: 27,
      hasWater: true,
      submerged: false,
      aboveKarmanVacuum: false,
      otherRtRanThisFrame: false,
    });
    expect(ran).toBe(true);
    expect(sawPlanarPass).toBe(1);
    expect(sawClipY).toBeCloseTo(computeWaterClipY(18), 5);
    expect(tHandle.uniforms.uIsPlanarPass.value).toBe(0);
    expect(ctrl.uniforms.uIsPlanarPass.value).toBe(0);

    disposeAll(disposables);
    // After disposal, terrain target is unregistered and unaffected by later passes.
    tHandle.uniforms.uIsPlanarPass.value = 0;
    tHandle.uniforms.uWaterClipY.value = -77;
    ctrl.renderIfDue({
      renderer: mockRenderer,
      scene: new THREE.Scene(),
      camera: cam,
      tier: 'ULTRA',
      frameIndex: 2,
      waterLevel: 30,
      aglM: 27,
      hasWater: true,
      submerged: false,
      aboveKarmanVacuum: false,
      otherRtRanThisFrame: false,
    });
    expect(tHandle.uniforms.uIsPlanarPass.value).toBe(0);
    expect(tHandle.uniforms.uWaterClipY.value).toBe(-77);
    ctrl.dispose();
  });

  it('energy-conserves Mie scatter in AERIAL_FOG_GLSL and SKY_SCATTER_GLSL for high dustFactor', () => {
    expect(AERIAL_FOG_GLSL).toContain('dustCap');
    expect(AERIAL_FOG_GLSL).toContain('fogCeil');
    expect(SKY_SCATTER_GLSL).toContain('skyMie = skyMie /');
    expect(SKY_SCATTER_GLSL).toContain('maxSkyCh');
  });

  it('disposes and recreates the shared Voronoi caustics texture cleanly via disposeEnvironmentStaticCaches', () => {
    const texA = getSharedCausticsTexture();
    let disposeCalls = 0;
    const origDispose = texA.dispose.bind(texA);
    texA.dispose = () => {
      disposeCalls += 1;
      origDispose();
    };
    disposeEnvironmentStaticCaches();
    expect(disposeCalls).toBe(1);
    const texB = getSharedCausticsTexture();
    expect(texB).not.toBe(texA);
    disposeEnvironmentStaticCaches();
  });
});
