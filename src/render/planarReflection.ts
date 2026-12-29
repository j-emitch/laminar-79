import * as THREE from 'three';
import type { QualityTier } from '../sim/vehicleMode';

/** Three.js layer reserved for objects rendered into the planar water reflection pass. */
export const REFLECTION_LAYER = 2;

/** Maximum altitude above ground/water (m) where ULTRA/HIGH tiers render planar reflections. */
export const PLANAR_REFLECTION_HIGH_MAX_AGL_M = 450;

/** Maximum altitude above ground/water (m) where BALANCED tier renders planar reflections. */
export const PLANAR_REFLECTION_BALANCED_MAX_AGL_M = 260;

/** Oblique-safe vertical clip margin (m) subtracted from waterLevel for uWaterClipY. */
export const PLANAR_REFLECTION_CLIP_OFFSET_M = 0.5;

/** Ordered 3-slot render-target stagger cycle ensuring zero same-frame collisions. */
export const STAGGER_SLOT_ORDER = ['sunShadow', 'mirrorRT', 'planarReflRT'] as const;
export type RenderTargetSlot = (typeof STAGGER_SLOT_ORDER)[number];

export interface PlanarReflectionTierConfig {
  readonly enabled: boolean;
  readonly width: number;
  readonly height: number;
  /** Minimum frames between planar reflection updates (0 when disabled). */
  readonly cadenceFrames: number;
  /** Maximum AGL (m) allowed for planar reflection updates. */
  readonly maxAglM: number;
}

/**
 * Tier-governed half-resolution planar water reflection budgets:
 * - ULTRA:    512x256 every 2 frames, skipped above 450m AGL
 * - HIGH:     384x192 every 3 frames, skipped above 450m AGL
 * - BALANCED: 256x128 every 4 frames, skipped above 260m AGL
 * - PERF:     OFF (0 draw calls, 0 RT allocations, 0 RT binds)
 */
export const PLANAR_REFLECTION_TIERS: Readonly<Record<QualityTier, PlanarReflectionTierConfig>> = {
  ULTRA: {
    enabled: true,
    width: 512,
    height: 256,
    cadenceFrames: 2,
    maxAglM: PLANAR_REFLECTION_HIGH_MAX_AGL_M,
  },
  HIGH: {
    enabled: true,
    width: 384,
    height: 192,
    cadenceFrames: 3,
    maxAglM: PLANAR_REFLECTION_HIGH_MAX_AGL_M,
  },
  BALANCED: {
    enabled: true,
    width: 256,
    height: 128,
    cadenceFrames: 4,
    maxAglM: PLANAR_REFLECTION_BALANCED_MAX_AGL_M,
  },
  PERF: {
    enabled: false,
    width: 0,
    height: 0,
    cadenceFrames: 0,
    maxAglM: 0,
  },
};

export interface PlanarReflectionScheduleInput {
  /** Active quality tier from FrameGovernor. */
  tier: QualityTier;
  /** Monotonic integer frame counter (0, 1, 2, ...). */
  frameIndex: number;
  /** Viewer altitude above ground/water level in meters. */
  aglM: number;
  /** True when the active world/climate contains visible water. */
  hasWater: boolean;
  /** True when the viewer camera is submerged beneath the water plane. */
  submerged: boolean;
  /** True when above the Karman vacuum cutoff where atmosphere/water are suspended. */
  aboveKarmanVacuum: boolean;
  /** True if sunShadow, mirrorRT, or another offscreen RT pass already ran this frame. */
  otherRtRanThisFrame: boolean;
  /** Optional explicit flag for the sunShadow slot; combined with otherRtRanThisFrame. */
  sunShadowRanThisFrame?: boolean;
  /** Optional explicit flag for the mirrorRT slot; combined with otherRtRanThisFrame. */
  mirrorRtRanThisFrame?: boolean;
  /**
   * Optional frames elapsed since the last completed planar reflection pass.
   * When provided, cadence uses deferred-due throttling (never drops a due pass
   * after a 3-slot collision). When omitted, cadence uses frameIndex modulo.
   */
  framesSinceLastRender?: number;
  /**
   * Optional flag indicating whether at least one valid pass has already rendered
   * for the current RT size and water state. False allows immediate execution on the
   * first eligible unblocked frame.
   */
  hasRenderedOnce?: boolean;
  /**
   * Optional stagger slot offset when scheduling by frameIndex.
   * Defaults to `2 % cadenceFrames` so slot 2 (`planarReflRT`) aligns cleanly
   * with the 3-slot `sunShadow` (0) / `mirrorRT` (1) / `planarReflRT` (2) cycle.
   */
  slotOffset?: number;
}

export const PLANAR_PASS_UNIFORM_NAME = 'uIsPlanarPass' as const;

export interface PlanarClipUniforms {
  uIsPlanarPass: { value: number };
  uWaterClipY: { value: number };
}

export interface PlanarReflectionUniforms {
  uPlanarReflectionMap: { value: THREE.Texture | null };
  uPlanarReflectionMatrix: { value: THREE.Matrix4 };
  uWaterClipY: { value: number };
  uHasPlanarReflection: { value: number };
  uIsPlanarPass: { value: number };
}

/**
 * Minimal structural subset of THREE.WebGLRenderer required for planar reflection
 * passes, keeping unit tests independent of a live WebGL context.
 */
export interface PlanarReflectionRendererLike {
  getRenderTarget(): THREE.WebGLRenderTarget | null;
  setRenderTarget(target: THREE.WebGLRenderTarget | null): void;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
  autoClear?: boolean;
  clear?(color?: boolean, depth?: boolean, stencil?: boolean): void;
  shadowMap?: {
    needsUpdate: boolean;
  };
}

export interface PlanarReflectionRenderInput {
  renderer: PlanarReflectionRendererLike;
  scene: THREE.Object3D;
  camera: THREE.PerspectiveCamera;
  tier: QualityTier;
  frameIndex: number;
  waterLevel: number;
  aglM: number;
  hasWater: boolean;
  submerged: boolean;
  aboveKarmanVacuum: boolean;
  otherRtRanThisFrame: boolean;
  sunShadowRanThisFrame?: boolean;
  mirrorRtRanThisFrame?: boolean;
  /** Optional hook invoked right before rendering (e.g., cloud selection or hiding water mesh). */
  onBeforeRender?: (reflectionCamera: THREE.PerspectiveCamera) => void;
  /** Optional hook invoked in finally after renderer state is restored. */
  onAfterRender?: () => void;
}

/** Return the planar reflection tier budget (defaults safely to PERF on unknown values). */
export function getPlanarReflectionTierConfig(tier: QualityTier): PlanarReflectionTierConfig {
  return PLANAR_REFLECTION_TIERS[tier] ?? PLANAR_REFLECTION_TIERS.PERF;
}

/** Map a monotonic frame index onto the 3-slot RT stagger cycle (0=sunShadow, 1=mirrorRT, 2=planarReflRT). */
export function getFrameRtSlot(frameIndex: number): RenderTargetSlot {
  const safeFrame = Number.isFinite(frameIndex) ? Math.trunc(frameIndex) : 0;
  const slot = ((safeFrame % 3) + 3) % 3;
  return STAGGER_SLOT_ORDER[slot];
}

/** Compute the oblique-safe horizontal water clip threshold `waterLevel - 0.5`. */
export function computeWaterClipY(waterLevel: number): number {
  return waterLevel - PLANAR_REFLECTION_CLIP_OFFSET_M;
}

const registeredPlanarClipTargets = new Set<PlanarClipUniforms>();

/** Allocate a zero-churn `{ uIsPlanarPass, uWaterClipY }` uniform pair for Layer-2 shaders. */
export function createPlanarClipUniforms(waterLevel = 0): PlanarClipUniforms {
  return {
    uIsPlanarPass: { value: 0 },
    uWaterClipY: { value: computeWaterClipY(waterLevel) },
  };
}

/** Toggle `uIsPlanarPass` (and optionally update `uWaterClipY`) on a Layer-2 shader material's uniforms. */
export function applyPlanarClipPass(
  uniforms: PlanarClipUniforms,
  enabled: boolean,
  clipY?: number
): void {
  uniforms.uIsPlanarPass.value = enabled ? 1 : 0;
  if (typeof clipY === 'number' && Number.isFinite(clipY)) {
    uniforms.uWaterClipY.value = clipY;
  }
}

/**
 * Register a Layer-2 shader's `{ uIsPlanarPass, uWaterClipY }` uniforms so
 * `PlanarReflectionController.renderIfDue` automatically enables clipping during
 * its reflection render pass and restores `0` in `finally`. Returns an unregister fn.
 */
export function registerPlanarClipTarget(uniforms: PlanarClipUniforms): () => void {
  registeredPlanarClipTargets.add(uniforms);
  return () => {
    registeredPlanarClipTargets.delete(uniforms);
  };
}

function setRegisteredPlanarClipTargets(enabled: boolean, clipY?: number): void {
  if (registeredPlanarClipTargets.size === 0) return;
  for (const target of registeredPlanarClipTargets) {
    applyPlanarClipPass(target, enabled, clipY);
  }
}

/**
 * Pure stagger scheduler deciding whether the Layer-2 planar reflection RT pass
 * should run on this frame. Enforces tier budgets, BALANCED AGL cutoff, water/vacuum
 * guards, and strict mutual exclusion against sunShadow and mirrorRT passes.
 */
export function shouldRenderPlanarReflection(input: PlanarReflectionScheduleInput): boolean {
  const cfg = getPlanarReflectionTierConfig(input.tier);
  if (!cfg.enabled || cfg.cadenceFrames <= 0) {
    return false;
  }
  if (!input.hasWater || input.submerged || input.aboveKarmanVacuum) {
    return false;
  }
  if (input.otherRtRanThisFrame || input.sunShadowRanThisFrame || input.mirrorRtRanThisFrame) {
    return false;
  }
  if (!Number.isFinite(input.aglM) || input.aglM > cfg.maxAglM) {
    return false;
  }
  if (input.hasRenderedOnce === false) {
    return true;
  }
  if (input.framesSinceLastRender !== undefined) {
    return Number.isFinite(input.framesSinceLastRender) && input.framesSinceLastRender >= cfg.cadenceFrames;
  }
  if (!Number.isFinite(input.frameIndex)) {
    return false;
  }
  const cadence = cfg.cadenceFrames;
  const offset = input.slotOffset !== undefined ? Math.trunc(input.slotOffset) : 2 % cadence;
  const mod = (((Math.trunc(input.frameIndex) - offset) % cadence) + cadence) % cadence;
  return mod === 0;
}

/**
 * Write the homogeneous world-space reflection matrix across the horizontal plane
 * `y = waterLevel` into `out` without allocating.
 */
export function writeHorizontalReflectionMatrix(
  waterLevel: number,
  out: THREE.Matrix4
): THREE.Matrix4 {
  const e = out.elements;
  e[0] = 1;
  e[1] = 0;
  e[2] = 0;
  e[3] = 0;

  e[4] = 0;
  e[5] = -1;
  e[6] = 0;
  e[7] = 0;

  e[8] = 0;
  e[9] = 0;
  e[10] = 1;
  e[11] = 0;

  e[12] = 0;
  e[13] = 2 * waterLevel;
  e[14] = 0;
  e[15] = 1;
  return out;
}

/**
 * Compute a right-handed reflected virtual camera `matrixWorld` (and optional
 * `matrixWorldInverse`) across the horizontal plane `y = waterLevel` with zero
 * heap allocations.
 *
 * Preserving positive determinant (`+1`) prevents inverted triangle winding and
 * back-face culling artifacts during the reflection pass; local `+Y` is negated
 * relative to the raw mirror reflection (`yv = -R(u)`), so reflected clip coords
 * match `vec2(screenUV.x, 1.0 - screenUV.y)` or `uPlanarReflectionMatrix * worldPos`.
 */
export function computeReflectedCameraMatrix(
  sourceMatrixWorld: THREE.Matrix4,
  waterLevel: number,
  outMatrixWorld: THREE.Matrix4,
  outMatrixWorldInverse?: THREE.Matrix4
): THREE.Matrix4 {
  const m = sourceMatrixWorld.elements;

  // Source orthonormal basis columns (+X right, +Y up, +Z back) and position.
  const rx = m[0];
  const ry = m[1];
  const rz = m[2];
  const ux = m[4];
  const uy = m[5];
  const uz = m[6];
  const bx = m[8];
  const by = m[9];
  const bz = m[10];
  const px = m[12];
  const py = m[13];
  const pz = m[14];

  // Reflect camera position across y = waterLevel.
  const rpx = px;
  const rpy = 2 * waterLevel - py;
  const rpz = pz;

  // Reflect +Z (back) across y = waterLevel and normalize.
  let zvx = bx;
  let zvy = -by;
  let zvz = bz;
  let zvLen = Math.hypot(zvx, zvy, zvz);
  if (zvLen > 1e-8) {
    const inv = 1 / zvLen;
    zvx *= inv;
    zvy *= inv;
    zvz *= inv;
  } else {
    zvx = 0;
    zvy = 0;
    zvz = 1;
  }

  // Right-handed +Y hint: -R(u) = (-ux, uy, -uz), giving (+X) = (-R(u)) x R(b) = +R(r).
  const yhx = -ux;
  const yhy = uy;
  const yhz = -uz;

  let xvx = yhy * zvz - yhz * zvy;
  let xvy = yhz * zvx - yhx * zvz;
  let xvz = yhx * zvy - yhy * zvx;
  let xvLen = Math.hypot(xvx, xvy, xvz);
  if (xvLen <= 1e-8) {
    // Fallback to raw reflected right axis if up hint is collinear with back axis.
    xvx = rx;
    xvy = -ry;
    xvz = rz;
    xvLen = Math.hypot(xvx, xvy, xvz);
  }
  if (xvLen > 1e-8) {
    const inv = 1 / xvLen;
    xvx *= inv;
    xvy *= inv;
    xvz *= inv;
  } else {
    xvx = 1;
    xvy = 0;
    xvz = 0;
  }

  // Complete orthonormal right-handed frame: yv = zv x xv.
  const yvx = zvy * xvz - zvz * xvy;
  const yvy = zvz * xvx - zvx * xvz;
  const yvz = zvx * xvy - zvy * xvx;

  const out = outMatrixWorld.elements;
  out[0] = xvx;
  out[1] = xvy;
  out[2] = xvz;
  out[3] = 0;

  out[4] = yvx;
  out[5] = yvy;
  out[6] = yvz;
  out[7] = 0;

  out[8] = zvx;
  out[9] = zvy;
  out[10] = zvz;
  out[11] = 0;

  out[12] = rpx;
  out[13] = rpy;
  out[14] = rpz;
  out[15] = 1;

  if (outMatrixWorldInverse) {
    const inv = outMatrixWorldInverse.elements;
    inv[0] = xvx;
    inv[1] = yvx;
    inv[2] = zvx;
    inv[3] = 0;

    inv[4] = xvy;
    inv[5] = yvy;
    inv[6] = zvy;
    inv[7] = 0;

    inv[8] = xvz;
    inv[9] = yvz;
    inv[10] = zvz;
    inv[11] = 0;

    inv[12] = -(xvx * rpx + xvy * rpy + xvz * rpz);
    inv[13] = -(yvx * rpx + yvy * rpy + yvz * rpz);
    inv[14] = -(zvx * rpx + zvy * rpy + zvz * rpz);
    inv[15] = 1;
  }

  return outMatrixWorld;
}

/** Enable Layer-2 planar reflection visibility on an object (preserving existing layers). */
export function enableReflectionLayer(obj: THREE.Object3D, recursive = true): void {
  obj.layers.enable(REFLECTION_LAYER);
  if (!recursive) return;
  const children = obj.children;
  for (let i = 0; i < children.length; i++) {
    enableReflectionLayer(children[i], true);
  }
}

/**
 * Tier-governed Layer-2 planar water reflection controller with zero per-frame
 * heap allocations, 3-slot stagger compatibility, and explicit GPU cleanup.
 *
 * Uses the `uWaterClipY = waterLevel - 0.5` shader uniform instead of mutating
 * `renderer.clippingPlanes` (avoiding shader recompiles) or distorting the
 * projection matrix with oblique near-plane clipping (preserving depth precision).
 */
export class PlanarReflectionController {
  public readonly reflectionCamera: THREE.PerspectiveCamera;
  public readonly reflectionPlaneMatrix: THREE.Matrix4;
  public readonly reflectionViewProjection: THREE.Matrix4;
  public readonly reflectionTextureMatrix: THREE.Matrix4;
  public readonly uniforms: PlanarReflectionUniforms;

  private readonly biasMatrix: THREE.Matrix4;
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private targetWidth = 0;
  private targetHeight = 0;
  private hasRendered = false;
  private framesSinceLastRender = 0;
  private lastRenderedFrameIndex = -999;
  private disposed = false;

  constructor() {
    this.reflectionCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 6500);
    this.reflectionCamera.layers.set(REFLECTION_LAYER);
    this.reflectionCamera.matrixAutoUpdate = false;
    this.reflectionCamera.matrixWorldAutoUpdate = false;

    this.reflectionPlaneMatrix = new THREE.Matrix4();
    this.reflectionViewProjection = new THREE.Matrix4();
    this.reflectionTextureMatrix = new THREE.Matrix4();
    this.biasMatrix = new THREE.Matrix4().set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0, 1
    );

    this.uniforms = {
      uPlanarReflectionMap: { value: null },
      uPlanarReflectionMatrix: { value: this.reflectionTextureMatrix },
      uWaterClipY: { value: computeWaterClipY(0) },
      uHasPlanarReflection: { value: 0 },
      uIsPlanarPass: { value: 0 },
    };
  }

  /** Active half-resolution render target (null in PERF tier, before first render, or after dispose). */
  public getRenderTarget(): THREE.WebGLRenderTarget | null {
    return this.renderTarget;
  }

  /** Active texture bound to water materials, or null when unavailable. */
  public getTexture(): THREE.Texture | null {
    return this.renderTarget ? this.renderTarget.texture : null;
  }

  /** Current RT dimensions (0x0 when unallocated / PERF / disposed). */
  public getWidth(): number {
    return this.targetWidth;
  }

  public getHeight(): number {
    return this.targetHeight;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public hasValidReflection(): boolean {
    return this.uniforms.uHasPlanarReflection.value > 0.5 && this.renderTarget !== null;
  }

  /**
   * Reset cadence tracking and cached-reflection validity without reallocating the
   * render target. Call from world switches (`syncEncounterWorld`) or teleports so
   * the next eligible unblocked frame immediately refreshes the reflection pass.
   */
  public reset(): void {
    this.hasRendered = false;
    this.framesSinceLastRender = 0;
    this.lastRenderedFrameIndex = -999;
    this.uniforms.uHasPlanarReflection.value = 0;
  }

  /**
   * Synchronize the reflected camera matrices, plane matrix, texture projection
   * matrix, and `uWaterClipY` uniform against `sourceCamera` and `waterLevel`.
   * Zero heap allocations.
   */
  public updateReflectedCamera(sourceCamera: THREE.PerspectiveCamera, waterLevel: number): void {
    writeHorizontalReflectionMatrix(waterLevel, this.reflectionPlaneMatrix);
    computeReflectedCameraMatrix(
      sourceCamera.matrixWorld,
      waterLevel,
      this.reflectionCamera.matrixWorld,
      this.reflectionCamera.matrixWorldInverse
    );

    const e = this.reflectionCamera.matrixWorld.elements;
    this.reflectionCamera.position.set(e[12], e[13], e[14]);
    this.reflectionCamera.quaternion.setFromRotationMatrix(this.reflectionCamera.matrixWorld);
    this.reflectionCamera.scale.set(1, 1, 1);

    let projDirty = false;
    if (this.reflectionCamera.fov !== sourceCamera.fov) {
      this.reflectionCamera.fov = sourceCamera.fov;
      projDirty = true;
    }
    if (this.reflectionCamera.aspect !== sourceCamera.aspect) {
      this.reflectionCamera.aspect = sourceCamera.aspect;
      projDirty = true;
    }
    if (this.reflectionCamera.near !== sourceCamera.near) {
      this.reflectionCamera.near = sourceCamera.near;
      projDirty = true;
    }
    if (this.reflectionCamera.far !== sourceCamera.far) {
      this.reflectionCamera.far = sourceCamera.far;
      projDirty = true;
    }
    if (this.reflectionCamera.zoom !== sourceCamera.zoom) {
      this.reflectionCamera.zoom = sourceCamera.zoom;
      projDirty = true;
    }
    if (projDirty) {
      this.reflectionCamera.updateProjectionMatrix();
    }

    this.reflectionCamera.layers.set(REFLECTION_LAYER);
    this.reflectionViewProjection.multiplyMatrices(
      this.reflectionCamera.projectionMatrix,
      this.reflectionCamera.matrixWorldInverse
    );
    this.reflectionTextureMatrix.multiplyMatrices(
      this.biasMatrix,
      this.reflectionViewProjection
    );
    this.uniforms.uWaterClipY.value = computeWaterClipY(waterLevel);
  }

  /**
   * Run the Layer-2 planar reflection pass when allowed by tier budget, AGL limit,
   * water/vacuum state, and 3-slot mutual exclusion. Returns true strictly when a
   * reflection render occurred on this frame.
   */
  public renderIfDue(input: PlanarReflectionRenderInput): boolean {
    if (this.disposed) {
      return false;
    }

    const cfg = getPlanarReflectionTierConfig(input.tier);
    if (!cfg.enabled) {
      this.releaseRenderTarget();
      this.uniforms.uHasPlanarReflection.value = 0;
      this.hasRendered = false;
      this.framesSinceLastRender = 0;
      this.lastRenderedFrameIndex = -999;
      return false;
    }

    const blockedByEnvironment =
      !input.hasWater ||
      input.submerged ||
      input.aboveKarmanVacuum ||
      !Number.isFinite(input.waterLevel) ||
      !Number.isFinite(input.aglM) ||
      input.aglM > cfg.maxAglM;

    if (blockedByEnvironment) {
      this.uniforms.uHasPlanarReflection.value = 0;
      this.hasRendered = false;
      this.framesSinceLastRender = 0;
      this.lastRenderedFrameIndex = -999;
      return false;
    }

    // Resize before scheduling so a size change forces an immediate refresh (avoiding stale/blank RT sampling).
    const sizeChanged =
      this.renderTarget !== null &&
      (this.targetWidth !== cfg.width || this.targetHeight !== cfg.height);
    if (sizeChanged) {
      this.renderTarget!.setSize(cfg.width, cfg.height);
      this.targetWidth = cfg.width;
      this.targetHeight = cfg.height;
      this.hasRendered = false;
      this.framesSinceLastRender = 0;
      this.lastRenderedFrameIndex = -999;
      this.uniforms.uHasPlanarReflection.value = 0;
    }

    if (this.hasRendered) {
      this.framesSinceLastRender++;
      // Track true render-frame cadence even when the caller only invokes renderIfDue on slot-2 frames.
      if (
        Number.isFinite(input.frameIndex) &&
        this.lastRenderedFrameIndex > -999 &&
        input.frameIndex >= this.lastRenderedFrameIndex
      ) {
        const frameDelta = Math.trunc(input.frameIndex) - this.lastRenderedFrameIndex;
        if (frameDelta > this.framesSinceLastRender) {
          this.framesSinceLastRender = frameDelta;
        }
      }
    }

    const due = shouldRenderPlanarReflection({
      tier: input.tier,
      frameIndex: input.frameIndex,
      aglM: input.aglM,
      hasWater: input.hasWater,
      submerged: input.submerged,
      aboveKarmanVacuum: input.aboveKarmanVacuum,
      otherRtRanThisFrame: input.otherRtRanThisFrame,
      sunShadowRanThisFrame: input.sunShadowRanThisFrame,
      mirrorRtRanThisFrame: input.mirrorRtRanThisFrame,
      framesSinceLastRender: this.framesSinceLastRender,
      hasRenderedOnce: this.hasRendered,
    });

    if (!due) {
      return false;
    }

    const rt = this.ensureRenderTarget(cfg.width, cfg.height);
    this.updateReflectedCamera(input.camera, input.waterLevel);

    const { renderer, scene } = input;
    const prevTarget = renderer.getRenderTarget();
    const prevShadowNeedsUpdate = renderer.shadowMap ? renderer.shadowMap.needsUpdate : false;
    try {
      if (renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = false;
      }
      const clipY = this.uniforms.uWaterClipY.value;
      this.uniforms.uIsPlanarPass.value = 1;
      setRegisteredPlanarClipTargets(true, clipY);
      input.onBeforeRender?.(this.reflectionCamera);
      renderer.setRenderTarget(rt);
      if (renderer.autoClear === false && renderer.clear) {
        renderer.clear(true, true, false);
      }
      renderer.render(scene, this.reflectionCamera);
      this.hasRendered = true;
      this.framesSinceLastRender = 0;
      this.lastRenderedFrameIndex = Number.isFinite(input.frameIndex)
        ? Math.trunc(input.frameIndex)
        : 0;
      this.uniforms.uPlanarReflectionMap.value = rt.texture;
      this.uniforms.uHasPlanarReflection.value = 1;
      return true;
    } finally {
      this.uniforms.uIsPlanarPass.value = 0;
      setRegisteredPlanarClipTargets(false);
      renderer.setRenderTarget(prevTarget);
      if (renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate;
      }
      input.onAfterRender?.();
    }
  }

  /** Dispose the owned WebGLRenderTarget and clear uniform references. Safe to call repeatedly. */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.releaseRenderTarget();
    this.uniforms.uHasPlanarReflection.value = 0;
    this.hasRendered = false;
    this.framesSinceLastRender = 0;
    this.lastRenderedFrameIndex = -999;
  }

  private ensureRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
    if (this.renderTarget === null) {
      this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: true,
        stencilBuffer: false,
        generateMipmaps: false,
      });
      this.targetWidth = width;
      this.targetHeight = height;
      this.uniforms.uPlanarReflectionMap.value = this.renderTarget.texture;
    } else if (this.targetWidth !== width || this.targetHeight !== height) {
      this.renderTarget.setSize(width, height);
      this.targetWidth = width;
      this.targetHeight = height;
      this.hasRendered = false;
      this.framesSinceLastRender = 0;
      this.lastRenderedFrameIndex = -999;
      this.uniforms.uHasPlanarReflection.value = 0;
    }
    return this.renderTarget;
  }

  private releaseRenderTarget(): void {
    if (this.renderTarget !== null) {
      this.renderTarget.dispose();
      this.renderTarget = null;
    }
    this.targetWidth = 0;
    this.targetHeight = 0;
    this.uniforms.uPlanarReflectionMap.value = null;
  }
}
