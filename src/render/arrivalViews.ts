import * as THREE from 'three';
import { RegionTerrain } from '../sim/regionTerrain';
import type { ClimateConfig } from '../sim/types';
import { buildDepthScenery } from './depthScenery';
import {
  buildHyperRealTerrain, buildHyperRealWater, buildInstancedBiomeProps,
  buildWaterfallsAndMist,
} from './environmentBuilders';
import { unpack, type RegionRequest, type RegionScenery } from './regionScenery';
import { buildScenicLandmarksAndLife } from './scenicLandmarks';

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
  reflect: Reflections, request: RegionRequest, data: RegionScenery, resources: Resource[]
) {
  const { climate } = request;
  const terrain = new RegionTerrain(request.terrain);
  terrain.extended = true;
  const landmarks = buildScenicLandmarksAndLife(terrain.placeLandmarksForBiome(), terrain, climate, resources);
  yield 'landmarks';
  const falls = terrain.placeWaterfallsForBiome();
  const waterfalls = buildWaterfallsAndMist(falls.length ? falls : climate.waterfalls, terrain, climate, resources);
  yield 'waterfalls';
  const land = buildHyperRealTerrain(terrain, climate, resources, unpack(data.land));
  yield 'terrain';
  const water = buildHyperRealWater(terrain, climate, resources, data.water && unpack(data.water));
  const depths = water && buildDepthScenery(terrain, land.mesh, water.mesh, new THREE.Vector3().copy(climate.sunDir));
  if (depths) resources.push(depths);
  yield 'water';
  const props = buildInstancedBiomeProps(terrain, climate, [], resources, data.props);
  yield 'props';
  const reflections = reflect(climate);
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
}

export interface AsyncArrivalViewHandle extends ArrivalViewBuildResult {
  /** Disposables owned by this result (empty when transferred into `options.resources`). */
  resources: Resource[];
  /** Idempotently dispose `reflections` and any retained `resources`. */
  dispose(): void;
}

const ASSEMBLE_STAGE_COUNT = 6;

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

  const localResources: Resource[] = [];
  if (signal?.aborted) {
    throw createAbortError();
  }

  const tasks = assemble(reflect, request, data, localResources);
  let completedSteps = 0;

  try {
    while (true) {
      if (signal?.aborted) {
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
        options?.onProgress?.(ASSEMBLE_STAGE_COUNT, ASSEMBLE_STAGE_COUNT, 'reflections');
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
      options?.onProgress?.(completedSteps, ASSEMBLE_STAGE_COUNT, String(step.value));
      await yieldStep();
    }
  } catch (err) {
    disposePartial(localResources);
    throw err;
  }
}

class Pending {
  private readonly resources: Resource[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private views?: Views;
  readonly lighting: string;

  constructor(reflect: Reflections, request: RegionRequest, scene: RegionScenery) {
    this.lighting = palette(request.climate);
    const tasks = assemble(reflect, request, scene, this.resources);
    const advance = () => {
      const step = tasks.next();
      if (step.done) this.views = step.value;
      else this.timer = setTimeout(advance, 8);
    };
    this.timer = setTimeout(advance, 8);
  }

  take(resources: Resource[]) {
    if (!this.views) return;
    resources.push(...this.resources);
    this.resources.length = 0;
    const result = this.views;
    this.views = undefined;
    return result;
  }

  dispose() {
    clearTimeout(this.timer);
    this.views?.reflections.dispose();
    for (const item of this.resources) item.dispose();
  }
}

export class ArrivalViews {
  private activeKey?: string;
  private readonly pending = new Map<RegionScenery, Pending>();

  constructor(private readonly reflect: Reflections) {}

  stage(request: RegionRequest, scene: RegionScenery) {
    this.pending.get(scene)?.dispose();
    this.pending.set(scene, new Pending(this.reflect, request, scene));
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
