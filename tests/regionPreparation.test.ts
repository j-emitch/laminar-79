import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BufferGeometry } from 'three';
import { region } from '../src/campaign/expedition';
import { buildLandGrid, buildWaterGrid, placeBiomeProps } from '../src/render/environmentBuilders';
import { outerGrid } from '../src/render/outerTerrain';
import { RegionPreparation } from '../src/render/regionPreparation';
import { sampleRegion, unpack, type RegionRequest, type RegionScenery } from '../src/render/regionScenery';
import { FluidSimEngine } from '../src/sim/engine';
import { adjacentWorld, FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';

class TestWorker {
  static all: TestWorker[] = [];
  requests: RegionRequest[] = [];
  terminate = vi.fn();
  onmessage?: (event: { data: RegionScenery }) => void;
  onerror?: () => void;
  constructor() { TestWorker.all.push(this); }
  postMessage(request: RegionRequest) { this.requests.push(request); }
}

function visit(world: FlightWorld) {
  const sim = new FluidSimEngine(1979);
  sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [] });
  const request = { world, terrain: sim.terrain.config, climate: sim.climate.config };
  return { sim, request };
}

function deliver(worker: TestWorker, index: number) {
  const transfer: Transferable[] = [];
  const result = sampleRegion(worker.requests[index], transfer);
  const data = structuredClone(result, { transfer });
  expect(result.land.index.byteLength).toBe(0);
  worker.onmessage?.({ data });
  return data;
}

function sameGrid(a: BufferGeometry, b: BufferGeometry) {
  expect(a.boundingSphere).toEqual(b.boundingSphere);
  expect(Buffer.from(a.index!.array.buffer).equals(Buffer.from(b.index!.array.buffer))).toBe(true);
  expect(Object.keys(a.attributes)).toEqual(Object.keys(b.attributes));
  for (const [name, attr] of Object.entries(a.attributes)) {
    expect(attr.itemSize).toBe(b.attributes[name].itemSize);
    expect(Buffer.from(attr.array.buffer).equals(Buffer.from(b.attributes[name].array.buffer))).toBe(true);
  }
}

describe('Expedition scenery preparation', () => {
  beforeEach(() => {
    TestWorker.all = [];
    vi.stubGlobal('Worker', TestWorker);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(FLIGHT_WORLDS)('matches live grids, bounds and vegetation in %s', world => {
    const prep = new RegionPreparation();
    const origin = adjacentWorld(world, -1);
    prep.enter(visit(origin).request, 'golden_hour');
    const worker = TestWorker.all[0];
    expect(worker.requests.map(r => r.world)).toEqual([world, adjacentWorld(origin, -1)]);
    const data = deliver(worker, 0);
    const { sim, request } = visit(world);
    expect(prep.enter(request, sim.lightingPreset)).toBe(data);
    expect(worker.terminate).toHaveBeenCalledOnce();
    const land = buildLandGrid(sim.terrain, request.climate);
    sameGrid(unpack(data.land), land);
    sameGrid(unpack(data.landRim), outerGrid(land, sim.terrain, false));
    const water = buildWaterGrid(sim.terrain, request.climate);
    expect(Boolean(data.water)).toBe(Boolean(water));
    if (water) {
      sameGrid(unpack(data.water!), water);
      sameGrid(unpack(data.waterRim!), outerGrid(water, sim.terrain, true));
    }
    expect(data.props).toEqual(placeBiomeProps(sim.terrain, request.climate, []));
    prep.dispose();
  }, 15_000);

  it('keeps the prepared return after relighting and switches both sides of the shadow seam', () => {
    const prep = new RegionPreparation();
    const start = visit('calibration');
    const active = prep.enter(start.request, 'golden_hour');
    const worker = TestWorker.all[0];
    const south = deliver(worker, 1);
    expect(south.shadows.size).toBe(3);
    start.sim.setLightingPreset('high_noon');
    const relit = prep.enter({ ...start.request, climate: start.sim.climate.config }, 'high_noon');
    expect(active === relit).toBe(true);
    expect(worker.terminate).not.toHaveBeenCalled();
    const { sim, request } = visit('free_flight');
    for (const preset of ['high_noon', 'alpenglow', 'golden_hour'] as const) {
      sim.setLightingPreset(preset);
      const climate = sim.climate.config;
      const prepared = prep.enter({ ...request, climate }, preset);
      expect(prepared === south).toBe(true);
      expect(south.land.attributes.aSunVis.array === south.shadows.get(JSON.stringify(climate.sunDir))).toBe(true);
      const land = buildLandGrid(sim.terrain, climate);
      sameGrid(unpack(south.land), land);
      sameGrid(unpack(south.landRim), outerGrid(land, sim.terrain, false));
    }
    expect(TestWorker.all).toHaveLength(2);
    prep.dispose();
  }, 30_000);

  it.each(['unavailable', 'failed'] as const)('prepares exits in slices with a %s worker and cancels on exit', mode => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const prep = new RegionPreparation();
    try {
      if (mode === 'unavailable') vi.stubGlobal('Worker', undefined);
      const start = visit('calibration').request;
      prep.enter(start, 'golden_hour');
      if (mode === 'failed') TestWorker.all[0].onerror?.();
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersToNextTimer();
      expect(vi.getTimerCount()).toBe(1);
      vi.runAllTimers();
      const south = prep.enter(visit('free_flight').request, 'golden_hour');
      // Only ahead-of-time samples contain all three shadow masks.
      expect(south?.shadows.size).toBe(3);
      if (mode === 'failed') TestWorker.all[1].onerror?.();
      expect(vi.getTimerCount()).toBe(1);
      prep.enter(undefined, 'golden_hour');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      prep.dispose();
      vi.useRealTimers();
    }
  }, 30_000);

  it('rejects late, mismatched and failed work and stops on leaving expedition', () => {
    const prep = new RegionPreparation();
    const start = visit('calibration').request;
    const target = visit('twin_mirrors').request;
    prep.enter(start, 'golden_hour');
    const stale = TestWorker.all[0];
    prep.dispose();
    prep.enter(start, 'golden_hour');
    expect(stale.terminate).toHaveBeenCalledOnce();
    const late = deliver(stale, 0);
    expect(prep.enter(target, 'golden_hour') === late).toBe(false);
    const next = TestWorker.all[2];
    const wrongSeed = deliver(next, 1);
    const changed = { ...start, terrain: { ...start.terrain, seed: start.terrain.seed + 1 } };
    expect(prep.enter(changed, 'golden_hour') === wrongSeed).toBe(false);
    TestWorker.all[3].onerror?.();
    expect(TestWorker.all[3].terminate).toHaveBeenCalledOnce();
    expect(prep.enter(target, 'golden_hour')?.water).toBeTruthy();
    prep.enter(undefined, 'golden_hour');
    expect(TestWorker.all[4].terminate).toHaveBeenCalledOnce();
    expect(TestWorker.all).toHaveLength(5);
  }, 15_000);
});
