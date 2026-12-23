import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three';
import { RegionTerrain } from '../sim/regionTerrain';
import type { FlightWorld } from '../sim/flightMastery';
import type { ClimateConfig, TerrainConfig } from '../sim/types';
import { biomeSteps, landSteps, landSunVisibility, placeBiomeProps, sunSteps, waterSteps } from './environmentBuilders';
import { outerSteps, perimeterIndex } from './outerTerrain';
import { ridgeSites } from './ridgeSites';
import { finishSampling } from './sampling';

export interface RegionRequest {
  world: FlightWorld;
  terrain: TerrainConfig;
  climate: ClimateConfig;
  alternateSuns?: ClimateConfig['sunDir'][];
}

// Only values used by the sampler belong in this key. Waterfalls and landmarks
// are derived from the terrain, and the live shader palettes are bound on arrival.
export function sceneryKey({ terrain, climate, world }: RegionRequest): string {
  const { waterLevel, hasOcean, hasRiver } = climate;
  return JSON.stringify([world, terrain, waterLevel, hasOcean, hasRiver]);
}

interface Grid {
  attributes: Record<string, { array: Float32Array; itemSize: number }>;
  index: Uint32Array;
  center: number[];
  radius: number;
}

export interface RegionScenery {
  key: string;
  land: Grid;
  landRim: Grid;
  shadows: Map<string, Float32Array>;
  water: Grid | null;
  waterRim: Grid | null;
  props: ReturnType<typeof placeBiomeProps>;
  ridges: Array<{ x: number; y: number; z: number; strength: number }>;
}

// Transfer just the sampled arrays. The live renderer owns every GPU resource.
function pack(geo: BufferGeometry, buffers: Transferable[]): Grid {
  const attributes: Grid['attributes'] = {};
  for (const [name, attr] of Object.entries(geo.attributes)) {
    const { array, itemSize } = attr;
    if (!(array instanceof Float32Array)) throw new Error('Unsupported region attribute');
    attributes[name] = { array, itemSize };
    buffers.push(array.buffer);
  }
  const index = geo.index?.array;
  if (!(index instanceof Uint32Array) || !geo.boundingSphere) throw new Error('Incomplete region grid');
  buffers.push(index.buffer);
  return { attributes, index, center: geo.boundingSphere.center.toArray(), radius: geo.boundingSphere.radius };
}

export function unpack(grid: Grid): BufferGeometry {
  const geo = new BufferGeometry();
  for (const [name, { array, itemSize }] of Object.entries(grid.attributes)) {
    geo.setAttribute(name, new BufferAttribute(array, itemSize));
  }
  geo.setIndex(new BufferAttribute(grid.index, 1));
  geo.boundingSphere = new Sphere(new Vector3().fromArray(grid.center), grid.radius);
  return geo;
}

export function sampleRegion(request: RegionRequest, buffers: Transferable[]): RegionScenery {
  return finishSampling(regionSteps(request, buffers));
}

export function* regionSteps(request: RegionRequest, buffers: Transferable[]): Generator<void, RegionScenery> {
  const field = new RegionTerrain(request.terrain);
  field.extended = true;
  const land = yield* landSteps(field, request.climate);
  const water = yield* waterSteps(field, request.climate);
  const grid = pack(land, buffers);
  const shadows = new Map([[JSON.stringify(request.climate.sunDir), grid.attributes.aSunVis.array]]);
  for (const sun of request.alternateSuns ?? []) {
    const mask = yield* sunSteps(field, sun, grid.attributes.position.array);
    shadows.set(JSON.stringify(sun), mask);
    buffers.push(mask.buffer);
  }
  return {
    key: sceneryKey(request),
    shadows,
    land: grid,
    landRim: pack(yield* outerSteps(land, field, false), buffers),
    water: water && pack(water, buffers),
    waterRim: water && pack(yield* outerSteps(water, field, true), buffers),
    ridges: yield* ridgeSites(field),
    props: yield* biomeSteps(field, request.climate, []),
  };
}

// A relight reuses all sampled arrays except the shadow mask. Copy the matching
// perimeter into the rim too, so no lighting seam forms at the central grid.
export function relight(scene: RegionScenery, request: RegionRequest): RegionScenery {
  const { sunDir } = request.climate;
  const key = JSON.stringify(sunDir);
  let mask = scene.shadows.get(key);
  if (!mask) {
    // A cold launch samples only its initial sun to keep startup work unchanged.
    const field = new RegionTerrain(request.terrain);
    field.extended = true;
    mask = landSunVisibility(field, sunDir, scene.land.attributes.position.array);
    if (scene.shadows.size < 3) scene.shadows.set(key, mask);
  }
  if (scene.land.attributes.aSunVis.array !== mask) {
    scene.land.attributes.aSunVis.array = mask;
    const edge = scene.landRim.attributes.aSunVis.array;
    const cols = Math.sqrt(mask.length);
    const stride = 4 * (cols - 1);
    for (let i = 0; i < stride; i++) {
      const row0 = mask[perimeterIndex(i, cols)];
      edge[i] = row0;
      for (let row = 1; row < 4; row++) {
        const t = row * 0.25;
        const aoFade = t * t * (3 - 2 * t);
        edge[row * stride + i] = row0 + (1 - row0) * aoFade;
      }
    }
  }
  return scene;
}
