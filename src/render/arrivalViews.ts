import * as THREE from 'three';
import { RegionTerrain } from '../sim/regionTerrain';
import type { ClimateConfig } from '../sim/types';
import type { QualityTier } from '../sim/vehicleMode';
import { buildDepthScenerySteps } from './depthScenery';
import {
  buildHyperRealTerrain, buildHyperRealWater, buildInstancedBiomeProps,
  buildWaterfallsAndMistSteps,
} from './environmentBuilders';
import { unpack, type RegionRequest, type RegionScenery } from './regionScenery';
import { buildScenicLandmarksSteps } from './scenicLandmarks';

type Reflections = (climate: ClimateConfig) => THREE.WebGLRenderTarget;
type Resource = { dispose(): void };

function palette(climate: ClimateConfig): string {
  // Falls come from the terrain. The engine already resolves them on entry.
  const { waterfalls, ...lighting } = climate;
  return JSON.stringify(lighting);
}

/** Build detached objects, never attaching a partial landscape to the scene.
 * Each expensive builder gets its own browser task while the pilot approaches. */
function* assemble(
  reflect: Reflections,
  request: RegionRequest,
  data: RegionScenery,
  resources: Resource[],
  canBakePmrem: () => boolean = () => true,
  stepBudget?: { total: number }
) {
  const { climate } = request;
  const terrain = new RegionTerrain(request.terrain);
  terrain.extended = true;
  const landmarkDefs = terrain.placeLandmarksForBiome();
  const fallDefs = terrain.placeWaterfallsForBiome();
  const activeFalls = fallDefs.length ? fallDefs : climate.waterfalls;
  if (stepBudget) {
    let rigExtra = 0;
    for (let i = 0; i < landmarkDefs.length; i++) {
      if (landmarkDefs[i].kind === 'ocean_rig') rigExtra += 14;
    }
    const lifeSteps = terrain.config.maxRelief > 0.001 ? 2 : 0;
    const mergeEstimate = landmarkDefs.length > 0 ? 5 : 0;
    const depthsEstimate = 6;
    // landmarks + life + merges + waterfalls + terrain + water + depths + props + reflections
    stepBudget.total = Math.max(
      1,
      landmarkDefs.length + rigExtra + lifeSteps + mergeEstimate + activeFalls.length + depthsEstimate + 4
    );
  }
  const landmarks = yield* buildScenicLandmarksSteps(landmarkDefs, terrain, climate, resources);
  const waterfalls = yield* buildWaterfallsAndMistSteps(activeFalls, terrain, climate, resources);
  const land = buildHyperRealTerrain(terrain, climate, resources, unpack(data.land));
  yield 'terrain';
  const water = buildHyperRealWater(terrain, climate, resources, data.water && unpack(data.water), land.mesh);
  yield 'water';
  const depths = water
    ? yield* buildDepthScenerySteps(terrain, land.mesh, water.mesh, new THREE.Vector3().copy(climate.sunDir))
    : undefined;
  if (depths) resources.push(depths);
  yield 'depths';
  const props = buildInstancedBiomeProps(terrain, climate, [], resources, data.props, land);
  yield 'props';
  const reflections = canBakePmrem() ? reflect(climate) : undefined;
  return { landmarks, waterfalls, land, water, depths, props, reflections };
}

type Views = ReturnType<typeof assemble> extends Generator<unknown, infer V> ? V : never;

export type ArrivalViewBuildResult = Views;

export interface BuildArrivalViewAsyncOptions {
  /** Optional AbortSignal to cancel chunked assembly and release partial resources. */
  signal?: AbortSignal;
  /** Delay between macrotask yields in milliseconds (defaults to 0). */
  yieldMs?: number;
  /** Optional custom yield function (e.g. requestAnimationFrame or scheduler.yield). */
  yieldFn?: () => Promise<void>;
  /** Optional progress callback invoked after each completed build stage. */
  onProgress?: (completedSteps: number, totalSteps: number, stage: string) => void;
  /** Optional sink populated with created disposables only if the build completes without abort/error. */
  resources?: Resource[];
  /** Allow Stage-6 `reflect(climate)` PMREM bake (defaults to true). Always skipped on `'PERF'`. */
  allowPmremBake?: boolean;
  /** Quality tier gate; Stage-6 PMREM bake is skipped when `'PERF'`. */
  qualityTier?: QualityTier;
}

export interface AsyncArrivalViewHandle extends ArrivalViewBuildResult {
  /** Disposables owned by this result (empty when transferred into `options.resources`). */
  resources: Resource[];
  /** Idempotently dispose `reflections` and any retained `resources`. */
  dispose(): void;
}

export interface ArrivalViewsOptions {
  /**
   * Allow background Stage-6 `reflect(climate)` PMREM bakes.
   * Defaults to `true` for backward compatibility; pass `false` in `WorldRenderer`
   * and toggle via `setAllowPmremBake(true)` only during flight transit.
   */
  allowPmremBake?: boolean;
  /** Optional live quality-tier provider; Stage-6 PMREM bakes are always skipped on `'PERF'`. */
  getQualityTier?: () => QualityTier;
  /** Optional initial quality tier when `getQualityTier` is omitted. */
  qualityTier?: QualityTier;
}

function createAbortError(): Error {
  const err = new Error('Arrival view build aborted');
  err.name = 'AbortError';
  return err;
}

function disposePartial(resources: Resource[], reflections?: THREE.WebGLRenderTarget): void {
  reflections?.dispose();
  for (let i = 0; i < resources.length; i++) {
    resources[i].dispose();
  }
  resources.length = 0;
}

/**
 * Chunked async arrival view builder that yields between expensive terrain,
 * landmark, waterfall, water, prop, and PMREM reflection stages without blocking
 * the main thread. Cleans up all partial GPU resources if aborted or if a stage throws.
 *
 * When `options.resources` is provided, ownership of created disposables transfers
 * to that array on completion (leaving `handle.dispose()` to release `reflections` only).
 */
export async function buildArrivalViewAsync(
  reflect: Reflections,
  request: RegionRequest,
  data: RegionScenery,
  options?: BuildArrivalViewAsyncOptions
): Promise<AsyncArrivalViewHandle> {
  const signal = options?.signal;
  const yieldMs =
    typeof options?.yieldMs === 'number' && Number.isFinite(options.yieldMs) && options.yieldMs >= 0
      ? options.yieldMs
      : 0;
  const yieldStep =
    options?.yieldFn ??
    (() => new Promise<void>((resolve) => {
      setTimeout(resolve, yieldMs);
    }));
  const canBakePmrem = () =>
    (options?.allowPmremBake ?? true) && options?.qualityTier !== 'PERF';

  const localResources: Resource[] = [];
  if (signal?.aborted) {
    throw createAbortError();
  }

  const stepBudget = { total: 6 };
  const tasks = assemble(reflect, request, data, localResources, canBakePmrem, stepBudget);
  let completedSteps = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        tasks.return(undefined as never);
        disposePartial(localResources);
        throw createAbortError();
      }
      const step = tasks.next();
      completedSteps++;
      if (step.done) {
        if (signal?.aborted) {
          disposePartial(localResources, step.value.reflections);
          throw createAbortError();
        }
        options?.onProgress?.(completedSteps, completedSteps, 'reflections');
        const views = step.value;
        const ownedResources: Resource[] = [];
        if (options?.resources) {
          options.resources.push(...localResources);
          localResources.length = 0;
        } else {
          ownedResources.push(...localResources);
          localResources.length = 0;
        }
        let disposed = false;
        return {
          ...views,
          resources: ownedResources,
          dispose(): void {
            if (disposed) return;
            disposed = true;
            disposePartial(ownedResources, views.reflections);
          },
        };
      }
      if (stepBudget.total <= completedSteps) {
        stepBudget.total = completedSteps + 1;
      }
      options?.onProgress?.(completedSteps, stepBudget.total, String(step.value));
      await yieldStep();
    }
  } catch (err) {
    tasks.return(undefined as never);
    disposePartial(localResources);
    throw err;
  }
}

class Pending {
  private readonly resources: Resource[] = [];
  private readonly tasks: ReturnType<typeof assemble>;
  private readonly climate: ClimateConfig;
  private timer?: ReturnType<typeof setTimeout>;
  private bakeTimer?: ReturnType<typeof setTimeout>;
  private views?: Views;
  private awaitingPmrem = false;
  private disposed = false;
  readonly lighting: string;

  constructor(
    private readonly reflect: Reflections,
    request: RegionRequest,
    scene: RegionScenery,
    private readonly canBakePmrem: () => boolean
  ) {
    this.climate = request.climate;
    this.lighting = palette(request.climate);
    this.tasks = assemble(reflect, request, scene, this.resources, canBakePmrem);
    const advance = () => {
      if (this.disposed) return;
      const step = this.tasks.next();
      if (step.done) {
        this.views = step.value;
        this.awaitingPmrem = !step.value.reflections;
      } else {
        this.timer = setTimeout(advance, 8);
      }
    };
    this.timer = setTimeout(advance, 8);
  }

  /** Schedule a deferred Stage-6 PMREM bake if geometry completed while baking was gated off. */
  maybeBakePmrem(): void {
    if (this.disposed || !this.awaitingPmrem || !this.views || this.views.reflections) return;
    if (this.bakeTimer !== undefined || !this.canBakePmrem()) return;
    this.bakeTimer = setTimeout(() => {
      this.bakeTimer = undefined;
      if (this.disposed || !this.awaitingPmrem || !this.views || this.views.reflections) return;
      if (!this.canBakePmrem()) return;
      this.views.reflections = this.reflect(this.climate);
      this.awaitingPmrem = false;
    }, 8);
  }

  cancelPendingBake(): void {
    if (this.bakeTimer !== undefined) {
      clearTimeout(this.bakeTimer);
      this.bakeTimer = undefined;
    }
  }

  take(resources: Resource[]) {
    if (!this.views) return;
    this.cancelPendingBake();
    resources.push(...this.resources);
    this.resources.length = 0;
    const result = this.views;
    this.views = undefined;
    this.awaitingPmrem = false;
    return result;
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.cancelPendingBake();
    this.tasks.return(undefined as never);
    this.views?.reflections?.dispose();
    for (const item of this.resources) item.dispose();
    this.resources.length = 0;
  }
}

class ArrivalViewsImpl {
  private activeKey?: string;
  private allowPmremBake: boolean;
  private qualityTier?: QualityTier;
  private readonly getQualityTier?: () => QualityTier;
  private readonly pending = new Map<RegionScenery, Pending>();

  constructor(private readonly reflect: Reflections, options?: ArrivalViewsOptions) {
    this.allowPmremBake = options?.allowPmremBake ?? true;
    this.qualityTier = options?.qualityTier;
    this.getQualityTier = options?.getQualityTier;
  }

  /** Returns true iff Stage-6 background PMREM baking is allowed and active tier is not `'PERF'`. */
  public canBakePmrem(): boolean {
    const tier = this.getQualityTier ? this.getQualityTier() : this.qualityTier;
    return this.allowPmremBake && tier !== 'PERF';
  }

  /** Gate or ungate deferred Stage-6 `reflect(climate)` PMREM bakes (e.g. during flight transit). */
  public setAllowPmremBake(allow: boolean): void {
    this.allowPmremBake = Boolean(allow);
    if (this.canBakePmrem()) {
      for (const item of this.pending.values()) item.maybeBakePmrem();
    } else {
      for (const item of this.pending.values()) item.cancelPendingBake();
    }
  }

  /** Update the cached quality tier when `getQualityTier` was not provided. Always skips bake on `'PERF'`. */
  public setQualityTier(tier: QualityTier): void {
    this.qualityTier = tier;
    if (this.canBakePmrem()) {
      for (const item of this.pending.values()) item.maybeBakePmrem();
    } else {
      for (const item of this.pending.values()) item.cancelPendingBake();
    }
  }

  stage(request: RegionRequest, scene: RegionScenery) {
    this.pending.get(scene)?.dispose();
    this.pending.set(scene, new Pending(this.reflect, request, scene, () => this.canBakePmrem()));
  }

  enter(scene: RegionScenery | undefined, climate: ClimateConfig, resources: Resource[]) {
    if (scene && this.activeKey === scene.key) return;
    const next = scene && this.pending.get(scene);
    const views = next?.lighting === palette(climate) ? next.take(resources) : undefined;
    this.dispose();
    this.activeKey = scene?.key;
    return views;
  }

  dispose() {
    for (const item of this.pending.values()) item.dispose();
    this.pending.clear();
    this.activeKey = undefined;
  }
}

export interface ArrivalViewsInstance<
  TReflection extends THREE.WebGLRenderTarget | undefined = THREE.WebGLRenderTarget | undefined,
> {
  canBakePmrem(): boolean;
  /** Gate or ungate deferred Stage-6 PMREM bakes. Pass `options` to the constructor when gating so `reflections` is typed as optional. */
  setAllowPmremBake(allow: boolean): void;
  setQualityTier(tier: QualityTier): void;
  stage(request: RegionRequest, scene: RegionScenery): void;
  enter(
    scene: RegionScenery | undefined,
    climate: ClimateConfig,
    resources: Resource[]
  ): (Omit<Views, 'reflections'> & { reflections: TReflection }) | undefined;
  dispose(): void;
}

export interface ArrivalViewsConstructor {
  new (reflect: Reflections): ArrivalViewsInstance<THREE.WebGLRenderTarget>;
  new (
    reflect: Reflections,
    options: ArrivalViewsOptions
  ): ArrivalViewsInstance<THREE.WebGLRenderTarget | undefined>;
}

export type ArrivalViews<
  TReflection extends THREE.WebGLRenderTarget | undefined = THREE.WebGLRenderTarget | undefined,
> = ArrivalViewsInstance<TReflection>;

export const ArrivalViews: ArrivalViewsConstructor =
  ArrivalViewsImpl as unknown as ArrivalViewsConstructor;
