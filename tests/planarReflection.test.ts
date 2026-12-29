import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  PLANAR_REFLECTION_BALANCED_MAX_AGL_M,
  PLANAR_REFLECTION_CLIP_OFFSET_M,
  PLANAR_REFLECTION_HIGH_MAX_AGL_M,
  PLANAR_REFLECTION_TIERS,
  PlanarReflectionController,
  REFLECTION_LAYER,
  computeReflectedCameraMatrix,
  computeWaterClipY,
  enableReflectionLayer,
  getFrameRtSlot,
  getPlanarReflectionTierConfig,
  shouldRenderPlanarReflection,
  writeHorizontalReflectionMatrix,
  type PlanarReflectionRendererLike,
} from '../src/render/planarReflection';
import type { QualityTier } from '../src/sim/vehicleMode';

function createMockRenderer(initialTarget: THREE.WebGLRenderTarget | null = null) {
  let currentTarget = initialTarget;
  const setRenderTarget = vi.fn((target: THREE.WebGLRenderTarget | null) => {
    currentTarget = target;
  });
  const getRenderTarget = vi.fn(() => currentTarget);
  const render = vi.fn();
  const clear = vi.fn();
  const renderer: PlanarReflectionRendererLike = {
    getRenderTarget,
    setRenderTarget,
    render,
    clear,
    autoClear: true,
    shadowMap: { needsUpdate: true },
  };
  return { renderer, setRenderTarget, getRenderTarget, render, clear };
}

function createCamera(
  pos: [number, number, number],
  euler: [number, number, number] = [0, 0, 0],
  fov = 60,
  aspect = 16 / 9
): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(fov, aspect, 0.2, 6500);
  cam.rotation.order = 'YXZ';
  cam.position.set(pos[0], pos[1], pos[2]);
  cam.rotation.set(euler[0], euler[1], euler[2]);
  cam.updateMatrixWorld(true);
  return cam;
}

describe('planarReflection constants & layer isolation', () => {
  it('exports REFLECTION_LAYER = 2 and tier configurations matching the budget table', () => {
    expect(REFLECTION_LAYER).toBe(2);
    expect(PLANAR_REFLECTION_HIGH_MAX_AGL_M).toBe(450);
    expect(PLANAR_REFLECTION_BALANCED_MAX_AGL_M).toBe(260);
    expect(PLANAR_REFLECTION_CLIP_OFFSET_M).toBe(0.5);

    expect(PLANAR_REFLECTION_TIERS.ULTRA).toEqual({
      enabled: true,
      width: 512,
      height: 256,
      cadenceFrames: 2,
      maxAglM: 450,
    });
    expect(PLANAR_REFLECTION_TIERS.HIGH).toEqual({
      enabled: true,
      width: 384,
      height: 192,
      cadenceFrames: 3,
      maxAglM: 450,
    });
    expect(PLANAR_REFLECTION_TIERS.BALANCED).toEqual({
      enabled: true,
      width: 256,
      height: 128,
      cadenceFrames: 4,
      maxAglM: 260,
    });
    expect(PLANAR_REFLECTION_TIERS.PERF).toEqual({
      enabled: false,
      width: 0,
      height: 0,
      cadenceFrames: 0,
      maxAglM: 0,
    });
    expect(getPlanarReflectionTierConfig('UNKNOWN' as QualityTier)).toEqual(
      PLANAR_REFLECTION_TIERS.PERF
    );
  });

  it('isolates reflectionCamera to Layer 2 and enableReflectionLayer preserves Layer 0', () => {
    const controller = new PlanarReflectionController();
    expect(controller.reflectionCamera.layers.isEnabled(0)).toBe(false);
    expect(controller.reflectionCamera.layers.isEnabled(1)).toBe(false);
    expect(controller.reflectionCamera.layers.isEnabled(REFLECTION_LAYER)).toBe(true);

    const parent = new THREE.Group();
    const child = new THREE.Mesh();
    parent.add(child);
    enableReflectionLayer(parent);
    expect(parent.layers.isEnabled(0)).toBe(true);
    expect(parent.layers.isEnabled(REFLECTION_LAYER)).toBe(true);
    expect(child.layers.isEnabled(0)).toBe(true);
    expect(child.layers.isEnabled(REFLECTION_LAYER)).toBe(true);
    controller.dispose();
  });
});

describe('shouldRenderPlanarReflection stagger scheduler', () => {
  const baseInput = {
    tier: 'ULTRA' as QualityTier,
    frameIndex: 0,
    aglM: 80,
    hasWater: true,
    submerged: false,
    aboveKarmanVacuum: false,
    otherRtRanThisFrame: false,
  };

  it('enforces exact tier cadences when unblocked', () => {
    const runFrames = (tier: QualityTier, count: number) => {
      const fired: number[] = [];
      for (let f = 0; f < count; f++) {
        if (shouldRenderPlanarReflection({ ...baseInput, tier, frameIndex: f })) {
          fired.push(f);
        }
      }
      return fired;
    };

    expect(runFrames('ULTRA', 12)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(runFrames('HIGH', 12)).toEqual([2, 5, 8, 11]);
    expect(runFrames('BALANCED', 16)).toEqual([2, 6, 10, 14]);
    expect(runFrames('PERF', 16)).toEqual([]);
  });

  it('skips BALANCED strictly above 260m AGL and ULTRA/HIGH strictly above 450m AGL', () => {
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'BALANCED', frameIndex: 2, aglM: 260 })
    ).toBe(true);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'BALANCED', frameIndex: 2, aglM: 260.01 })
    ).toBe(false);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'BALANCED', frameIndex: 2, aglM: 400 })
    ).toBe(false);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'BALANCED', frameIndex: 2, aglM: Number.NaN })
    ).toBe(false);

    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'ULTRA', frameIndex: 0, aglM: 450 })
    ).toBe(true);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'ULTRA', frameIndex: 0, aglM: 450.01 })
    ).toBe(false);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'ULTRA', frameIndex: 0, aglM: 600 })
    ).toBe(false);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'HIGH', frameIndex: 2, aglM: 450 })
    ).toBe(true);
    expect(
      shouldRenderPlanarReflection({ ...baseInput, tier: 'HIGH', frameIndex: 2, aglM: 600 })
    ).toBe(false);
  });

  it('skips when hasWater is false, submerged, aboveKarmanVacuum, or another RT ran', () => {
    expect(shouldRenderPlanarReflection({ ...baseInput, hasWater: false })).toBe(false);
    expect(shouldRenderPlanarReflection({ ...baseInput, submerged: true })).toBe(false);
    expect(shouldRenderPlanarReflection({ ...baseInput, aboveKarmanVacuum: true })).toBe(false);
    expect(shouldRenderPlanarReflection({ ...baseInput, otherRtRanThisFrame: true })).toBe(false);
    expect(shouldRenderPlanarReflection({ ...baseInput, sunShadowRanThisFrame: true })).toBe(false);
    expect(shouldRenderPlanarReflection({ ...baseInput, mirrorRtRanThisFrame: true })).toBe(false);

    // Even when uninitialized (hasRenderedOnce === false), guards still block rendering.
    expect(
      shouldRenderPlanarReflection({
        ...baseInput,
        hasRenderedOnce: false,
        otherRtRanThisFrame: true,
      })
    ).toBe(false);
    expect(
      shouldRenderPlanarReflection({
        ...baseInput,
        hasRenderedOnce: false,
        tier: 'PERF',
      })
    ).toBe(false);
  });

  it('guarantees zero same-frame collisions in the 3-slot sunShadow/mirrorRT/planarReflRT cycle', () => {
    const tiers: QualityTier[] = ['ULTRA', 'HIGH', 'BALANCED', 'PERF'];
    for (const tier of tiers) {
      let planarRenders = 0;
      for (let f = 0; f < 60; f++) {
        const slot = getFrameRtSlot(f);
        const sunShadow = slot === 'sunShadow';
        const mirrorRT = slot === 'mirrorRT';
        const planar = shouldRenderPlanarReflection({
          ...baseInput,
          tier,
          frameIndex: f,
          otherRtRanThisFrame: sunShadow || mirrorRT,
        });
        const activeCount = Number(sunShadow) + Number(mirrorRT) + Number(planar);
        expect(activeCount).toBeLessThanOrEqual(1);
        if (planar) {
          expect(slot).toBe('planarReflRT');
          planarRenders++;
        }
      }
      if (tier === 'PERF') {
        expect(planarRenders).toBe(0);
      } else if (tier === 'HIGH') {
        expect(planarRenders).toBe(20);
      } else if (tier === 'ULTRA') {
        // ULTRA has cadence 2 aligned at slotOffset=0, colliding with sunShadow/mirrorRT on 2 of 3 cycles
        expect(planarRenders).toBeGreaterThan(0);
      } else if (tier === 'BALANCED') {
        expect(planarRenders).toBeGreaterThan(0);
      }
    }
  });
});

describe('reflected camera matrix math & oblique-safe uWaterClipY', () => {
  it('writes a self-inverse horizontal reflection matrix across y = waterLevel', () => {
    const waterLevel = 12.5;
    const mat = writeHorizontalReflectionMatrix(waterLevel, new THREE.Matrix4());
    const p = new THREE.Vector3(34.2, 48.0, -91.5).applyMatrix4(mat);
    expect(p.x).toBeCloseTo(34.2, 6);
    expect(p.y).toBeCloseTo(2 * waterLevel - 48.0, 6);
    expect(p.z).toBeCloseTo(-91.5, 6);

    const sq = mat.clone().multiply(mat);
    const identity = new THREE.Matrix4().identity();
    for (let i = 0; i < 16; i++) {
      expect(sq.elements[i]).toBeCloseTo(identity.elements[i], 6);
    }
    expect(computeWaterClipY(waterLevel)).toBeCloseTo(12.0, 6);
  });

  it('produces orthonormal right-handed reflected cameras (det = +1) across orientations', () => {
    const cases: Array<{
      label: string;
      pos: [number, number, number];
      euler: [number, number, number];
      waterLevel: number;
    }> = [
      { label: 'level forward', pos: [0, 10, 0], euler: [0, 0, 0], waterLevel: 0 },
      { label: 'pitched down & yawed', pos: [120, 45, -80], euler: [-0.35, 0.9, 0], waterLevel: 6 },
      { label: 'banked roll', pos: [-25, 22, 40], euler: [-0.18, -1.2, 0.52], waterLevel: -4.5 },
      { label: 'straight down', pos: [5, 30, 5], euler: [-Math.PI / 2, 0.3, 0], waterLevel: 2 },
    ];

    const outWorld = new THREE.Matrix4();
    const outInv = new THREE.Matrix4();
    const product = new THREE.Matrix4();
    const identity = new THREE.Matrix4().identity();

    for (const c of cases) {
      const cam = createCamera(c.pos, c.euler);
      computeReflectedCameraMatrix(cam.matrixWorld, c.waterLevel, outWorld, outInv);

      // Exact position reflection across y = waterLevel
      expect(outWorld.elements[12]).toBeCloseTo(c.pos[0], 5);
      expect(outWorld.elements[13]).toBeCloseTo(2 * c.waterLevel - c.pos[1], 5);
      expect(outWorld.elements[14]).toBeCloseTo(c.pos[2], 5);

      // Positive unit determinant preserves triangle winding (no inverted culling)
      expect(outWorld.determinant()).toBeCloseTo(1, 5);

      // Exact inverse
      product.multiplyMatrices(outWorld, outInv);
      for (let i = 0; i < 16; i++) {
        expect(product.elements[i]).toBeCloseTo(identity.elements[i], 5);
      }

      // Reflected camera looks along R_lin(forward)
      const mainFwd = new THREE.Vector3(0, 0, -1).transformDirection(cam.matrixWorld);
      const reflFwd = new THREE.Vector3(0, 0, -1).transformDirection(outWorld);
      expect(reflFwd.x).toBeCloseTo(mainFwd.x, 5);
      expect(reflFwd.y).toBeCloseTo(-mainFwd.y, 5);
      expect(reflFwd.z).toBeCloseTo(mainFwd.z, 5);
    }
  });

  it('aligns reflected object projection with water hit point and (screenUV.x, 1 - screenUV.y)', () => {
    const waterLevel = 4.0;
    const cam = createCamera([15, 22, 30], [-0.28, 0.42, 0.31], 55, 16 / 9);
    const controller = new PlanarReflectionController();
    controller.updateReflectedCamera(cam, waterLevel);

    // Real landmark point Q above water
    const q = new THREE.Vector3(-40, 62, -110);
    // Mirror image of Q across y = waterLevel
    const qMirrored = new THREE.Vector3(q.x, 2 * waterLevel - q.y, q.z);
    // Intersection H of eye -> qMirrored with the water plane y = waterLevel
    const s = (waterLevel - cam.position.y) / (qMirrored.y - cam.position.y);
    const h = cam.position.clone().lerp(qMirrored, s);
    expect(h.y).toBeCloseTo(waterLevel, 5);

    // In uPlanarReflectionMatrix UV space, H and Q lie on the exact same virtual ray.
    const uvQ = new THREE.Vector4(q.x, q.y, q.z, 1).applyMatrix4(
      controller.reflectionTextureMatrix
    );
    const uvH = new THREE.Vector4(h.x, h.y, h.z, 1).applyMatrix4(
      controller.reflectionTextureMatrix
    );
    expect(uvQ.x / uvQ.w).toBeCloseTo(uvH.x / uvH.w, 5);
    expect(uvQ.y / uvQ.w).toBeCloseTo(uvH.y / uvH.w, 5);

    // Main-camera screen UV of H maps to (u, 1 - v) in the reflection RT even under roll!
    const hMainNdc = h.clone().project(cam);
    const mainU = hMainNdc.x * 0.5 + 0.5;
    const mainV = hMainNdc.y * 0.5 + 0.5;
    expect(uvH.x / uvH.w).toBeCloseTo(mainU, 5);
    expect(uvH.y / uvH.w).toBeCloseTo(1 - mainV, 5);

    expect(controller.uniforms.uWaterClipY.value).toBeCloseTo(waterLevel - 0.5, 6);
    controller.dispose();
  });

  it('reuses matrix and uniform references across repeated updates (zero churn)', () => {
    const controller = new PlanarReflectionController();
    const cam = createCamera([0, 20, 0]);
    const planeRef = controller.reflectionPlaneMatrix;
    const vpRef = controller.reflectionViewProjection;
    const texRef = controller.reflectionTextureMatrix;
    const matUniformRef = controller.uniforms.uPlanarReflectionMatrix;

    controller.updateReflectedCamera(cam, 0);
    cam.position.set(10, 35, -20);
    cam.rotation.set(-0.2, 0.4, 0.1);
    cam.updateMatrixWorld(true);
    controller.updateReflectedCamera(cam, 8);

    expect(controller.reflectionPlaneMatrix).toBe(planeRef);
    expect(controller.reflectionViewProjection).toBe(vpRef);
    expect(controller.reflectionTextureMatrix).toBe(texRef);
    expect(controller.uniforms.uPlanarReflectionMatrix).toBe(matUniformRef);
    expect(controller.uniforms.uPlanarReflectionMatrix.value).toBe(texRef);
    expect(controller.uniforms.uWaterClipY.value).toBeCloseTo(7.5, 6);
    controller.dispose();
  });
});

describe('PlanarReflectionController lifecycle, PERF 0-bind & tier switching', () => {
  it('performs zero RT allocation, zero bind, and zero draw calls in PERF tier', () => {
    const controller = new PlanarReflectionController();
    const mock = createMockRenderer();
    const scene = new THREE.Scene();
    const cam = createCamera([0, 18, 0]);

    for (let f = 0; f < 10; f++) {
      const ran = controller.renderIfDue({
        renderer: mock.renderer,
        scene,
        camera: cam,
        tier: 'PERF',
        frameIndex: f,
        waterLevel: 0,
        aglM: 18,
        hasWater: true,
        submerged: false,
        aboveKarmanVacuum: false,
        otherRtRanThisFrame: false,
      });
      expect(ran).toBe(false);
    }

    expect(controller.getRenderTarget()).toBeNull();
    expect(controller.getTexture()).toBeNull();
    expect(controller.getWidth()).toBe(0);
    expect(controller.getHeight()).toBe(0);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);
    expect(mock.setRenderTarget).not.toHaveBeenCalled();
    expect(mock.render).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('staggers cleanly with deferred-due throttling under the 3-slot cycle across all tiers', () => {
    const controller = new PlanarReflectionController();
    const mock = createMockRenderer();
    const scene = new THREE.Scene();
    const cam = createCamera([0, 20, 0]);

    const runSeries = (tier: QualityTier, frames: number) => {
      const ranFrames: number[] = [];
      for (let f = 0; f < frames; f++) {
        const slot = getFrameRtSlot(f);
        const sunShadow = slot === 'sunShadow';
        const mirrorRT = slot === 'mirrorRT';
        const ran = controller.renderIfDue({
          renderer: mock.renderer,
          scene,
          camera: cam,
          tier,
          frameIndex: f,
          waterLevel: 3,
          aglM: 20,
          hasWater: true,
          submerged: false,
          aboveKarmanVacuum: false,
          otherRtRanThisFrame: sunShadow || mirrorRT,
        });
        expect(Number(sunShadow) + Number(mirrorRT) + Number(ran)).toBeLessThanOrEqual(1);
        if (ran) ranFrames.push(f);
      }
      return ranFrames;
    };

    expect(runSeries('HIGH', 12)).toEqual([2, 5, 8, 11]);
    expect(controller.getWidth()).toBe(384);
    expect(controller.getHeight()).toBe(192);
    expect(controller.hasValidReflection()).toBe(true);

    // Switching down to BALANCED resizes the SAME RT in place (zero new RT allocation).
    const rtBefore = controller.getRenderTarget()!;
    const setSizeSpy = vi.spyOn(rtBefore, 'setSize');
    expect(runSeries('BALANCED', 12)).toEqual([2, 8]);
    expect(controller.getRenderTarget()).toBe(rtBefore);
    expect(setSizeSpy).toHaveBeenCalledWith(256, 128);
    expect(controller.getWidth()).toBe(256);
    expect(controller.getHeight()).toBe(128);

    // Stepping up to ULTRA resizes in place again to 512x256.
    expect(runSeries('ULTRA', 12)).toEqual([2, 5, 8, 11]);
    expect(controller.getRenderTarget()).toBe(rtBefore);
    expect(setSizeSpy).toHaveBeenCalledWith(512, 256);

    // Stepping down to PERF disposes the RT and clears uniform binding.
    const disposeSpy = vi.spyOn(rtBefore, 'dispose');
    expect(
      controller.renderIfDue({
        renderer: mock.renderer,
        scene,
        camera: cam,
        tier: 'PERF',
        frameIndex: 12,
        waterLevel: 3,
        aglM: 20,
        hasWater: true,
        submerged: false,
        aboveKarmanVacuum: false,
        otherRtRanThisFrame: false,
      })
    ).toBe(false);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(controller.getRenderTarget()).toBeNull();
    expect(controller.uniforms.uPlanarReflectionMap.value).toBeNull();
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);

    controller.dispose();
  });

  it('clears uHasPlanarReflection when submerged, dry, above Karman vacuum, or BALANCED > 260m AGL', () => {
    const controller = new PlanarReflectionController();
    const mock = createMockRenderer();
    const scene = new THREE.Scene();
    const cam = createCamera([0, 20, 0]);
    const render = (overrides: Partial<Parameters<typeof controller.renderIfDue>[0]>) =>
      controller.renderIfDue({
        renderer: mock.renderer,
        scene,
        camera: cam,
        tier: 'BALANCED',
        frameIndex: 2,
        waterLevel: 0,
        aglM: 50,
        hasWater: true,
        submerged: false,
        aboveKarmanVacuum: false,
        otherRtRanThisFrame: false,
        ...overrides,
      });

    expect(render({})).toBe(true);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(1);

    // Cadence skip keeps cached reflection valid.
    expect(render({ frameIndex: 3 })).toBe(false);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(1);

    // Environmental skips invalidate uHasPlanarReflection and refresh immediately upon return.
    expect(render({ aglM: 261 })).toBe(false);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);
    expect(render({ aglM: 259 })).toBe(true);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(1);

    expect(render({ submerged: true })).toBe(false);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);
    expect(render({ submerged: false })).toBe(true);

    expect(render({ aboveKarmanVacuum: true })).toBe(false);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);
    expect(render({ aboveKarmanVacuum: false })).toBe(true);

    expect(render({ hasWater: false })).toBe(false);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);
    controller.dispose();
  });

  it('restores renderer target & shadowMap.needsUpdate even if render throws, and disposes cleanly', () => {
    const controller = new PlanarReflectionController();
    const sentinelTarget = new THREE.WebGLRenderTarget(16, 16);
    const mock = createMockRenderer(sentinelTarget);
    mock.renderer.autoClear = false;
    const scene = new THREE.Scene();
    const cam = createCamera([0, 20, 0]);
    const onBefore = vi.fn();
    const onAfter = vi.fn();

    mock.render.mockImplementationOnce(() => {
      expect(mock.renderer.shadowMap!.needsUpdate).toBe(false);
      expect(mock.renderer.getRenderTarget()).toBe(controller.getRenderTarget());
      throw new Error('simulated GL error');
    });

    expect(() =>
      controller.renderIfDue({
        renderer: mock.renderer,
        scene,
        camera: cam,
        tier: 'ULTRA',
        frameIndex: 0,
        waterLevel: 5,
        aglM: 20,
        hasWater: true,
        submerged: false,
        aboveKarmanVacuum: false,
        otherRtRanThisFrame: false,
        onBeforeRender: onBefore,
        onAfterRender: onAfter,
      })
    ).toThrow('simulated GL error');

    expect(onBefore).toHaveBeenCalledWith(controller.reflectionCamera);
    expect(onAfter).toHaveBeenCalledTimes(1);
    expect(mock.clear).toHaveBeenCalledWith(true, true, false);
    expect(mock.renderer.getRenderTarget()).toBe(sentinelTarget);
    expect(mock.renderer.shadowMap!.needsUpdate).toBe(true);
    expect(controller.uniforms.uHasPlanarReflection.value).toBe(0);

    const rt = controller.getRenderTarget()!;
    const rtDispose = vi.spyOn(rt, 'dispose');
    controller.dispose();
    controller.dispose();
    expect(rtDispose).toHaveBeenCalledTimes(1);
    expect(controller.isDisposed()).toBe(true);
    expect(controller.getRenderTarget()).toBeNull();
    expect(controller.uniforms.uPlanarReflectionMap.value).toBeNull();
    expect(
      controller.renderIfDue({
        renderer: mock.renderer,
        scene,
        camera: cam,
        tier: 'ULTRA',
        frameIndex: 1,
        waterLevel: 5,
        aglM: 20,
        hasWater: true,
        submerged: false,
        aboveKarmanVacuum: false,
        otherRtRanThisFrame: false,
      })
    ).toBe(false);

    sentinelTarget.dispose();
  });
});
