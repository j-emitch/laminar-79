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
  yield;
  const falls = terrain.placeWaterfallsForBiome();
  const waterfalls = buildWaterfallsAndMist(falls.length ? falls : climate.waterfalls, terrain, climate, resources);
  yield;
  const land = buildHyperRealTerrain(terrain, climate, resources, unpack(data.land));
  const water = buildHyperRealWater(terrain, climate, resources, data.water && unpack(data.water));
  const depths = water && buildDepthScenery(terrain, land.mesh, water.mesh, new THREE.Vector3().copy(climate.sunDir));
  if (depths) resources.push(depths);
  yield;
  const props = buildInstancedBiomeProps(terrain, climate, [], resources, data.props);
  yield;
  const reflections = reflect(climate);
  return { landmarks, waterfalls, land, water, depths, props, reflections };
}

type Views = ReturnType<typeof assemble> extends Generator<unknown, infer V> ? V : never;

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
