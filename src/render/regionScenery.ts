import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three';
import { RegionTerrain } from '../sim/regionTerrain';
import type { FlightWorld } from '../sim/flightMastery';
import type { ClimateConfig, TerrainConfig } from '../sim/types';
import { buildLandGrid, buildWaterGrid, placeBiomeProps } from './environmentBuilders';
import { outerGrid } from './outerTerrain';

export interface RegionRequest {
  world: FlightWorld;
  terrain: TerrainConfig;
  climate: ClimateConfig;
}

// Only values used by the sampler belong in this key. Waterfalls and landmarks
// are derived from the terrain, and the live shader palettes are bound on arrival.
export function sceneryKey({ terrain, climate, world }: RegionRequest): string {
  const { waterLevel, hasOcean, hasRiver, sunDir } = climate;
  return JSON.stringify([world, terrain, waterLevel, hasOcean, hasRiver, sunDir]);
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
  water: Grid | null;
  waterRim: Grid | null;
  props: ReturnType<typeof placeBiomeProps>;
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
  const field = new RegionTerrain(request.terrain);
  field.extended = true;
  const land = buildLandGrid(field, request.climate);
  const water = buildWaterGrid(field, request.climate);
  return {
    key: sceneryKey(request),
    land: pack(land, buffers),
    landRim: pack(outerGrid(land, field, false), buffers),
    water: water && pack(water, buffers),
    waterRim: water && pack(outerGrid(water, field, true), buffers),
    props: placeBiomeProps(field, request.climate, []),
  };
}
