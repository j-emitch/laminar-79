import { region } from '../campaign/expedition';
import { ClimateField } from '../sim/climate';
import { adjacentWorld, type FlightWorld } from '../sim/flightMastery';
import { applyLightingPresetToClimate, nextLightingPreset, type LightingTimePreset } from '../sim/shadowProbe';
import { regionSteps, relight, sampleRegion, sceneryKey, type RegionRequest, type RegionScenery } from './regionScenery';
import { sampleInBackground } from './sampling';

/** Sample both courses (and any locked orbital destination) while the pilot is flying.
 * No waiting at the boundary: the fallback schedules the same samples in short slices between frames. */
export class RegionPreparation {
  private active?: RegionScenery;
  private worker?: Worker;
  private cancelFallback?: () => void;
  private readonly ready = new Map<string, RegionScenery>();
  private readonly pending = new Map<string, RegionRequest>();

  constructor(private readonly stage?: (request: RegionRequest, scene: RegionScenery) => void) {}

  enter(current: RegionRequest | undefined, preset: LightingTimePreset): RegionScenery | undefined {
    if (!current) {
      this.dispose();
      return;
    }
    const key = sceneryKey(current);
    // A lighting change on this terrain must not discard either prepared exit.
    if (this.active?.key === key) return relight(this.active, current);
    const hit = this.ready.get(key);
    this.dispose();
    this.active = hit ? relight(hit, current) : sampleRegion(current, []);
    for (const direction of [1, -1] as const) {
      const world = adjacentWorld(current.world, direction);
      const request = this.buildRequest(world, preset);
      this.pending.set(sceneryKey(request), request);
    }
    this.startSampling();
    return this.active;
  }

  /** Pre-bake and stage an orbital target (such as a non-circuit world) ahead of arrival. */
  prepareTarget(world: FlightWorld, preset: LightingTimePreset): void {
    const request = this.buildRequest(world, preset);
    const key = sceneryKey(request);
    if (this.active?.key === key || this.ready.has(key) || this.pending.has(key)) return;
    this.pending.set(key, request);
    if (this.worker) {
      this.worker.postMessage(request);
      return;
    }
    if (this.cancelFallback) {
      // The running sampleRemaining() loop drains newly added entries from this.pending.
      return;
    }
    this.startSampling();
  }

  private buildRequest(world: FlightWorld, preset: LightingTimePreset): RegionRequest {
    const { terrainConfig: terrain, climateConfig } = region(world);
    const lit = (time: LightingTimePreset) => new ClimateField(applyLightingPresetToClimate(climateConfig, time)).config;
    const next = nextLightingPreset(preset);
    return {
      world,
      terrain,
      climate: lit(preset),
      alternateSuns: [lit(next).sunDir, lit(nextLightingPreset(next)).sunDir],
    };
  }

  private startSampling(): void {
    if (!this.pending.size) return;
    const fallback = () => {
      this.stop();
      this.cancelFallback = sampleInBackground(this.sampleRemaining());
    };
    if (typeof Worker === 'undefined') {
      fallback();
      return;
    }
    try {
      const worker = new Worker(new URL('./region.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onmessage = ({ data }: MessageEvent<RegionScenery>) => {
        const request = this.pending.get(data.key);
        if (this.worker !== worker || !request) return;
        this.pending.delete(data.key);
        this.stage?.(request, data);
        this.ready.set(data.key, data);
        if (!this.pending.size) this.stop();
      };
      worker.onerror = worker.onmessageerror = () => {
        if (this.worker === worker) fallback();
      };
      for (const request of this.pending.values()) worker.postMessage(request);
    } catch {
      fallback();
    }
  }

  private *sampleRemaining() {
    while (this.pending.size > 0) {
      const nextEntry = this.pending.entries().next();
      if (nextEntry.done) break;
      const [key, request] = nextEntry.value;
      const scene = yield* regionSteps(request, []);
      this.pending.delete(key);
      this.stage?.(request, scene);
      this.ready.set(key, scene);
    }
    this.cancelFallback = undefined;
  }

  private stop(): void {
    this.cancelFallback?.();
    this.cancelFallback = undefined;
    this.worker?.terminate();
    this.worker = undefined;
  }

  dispose(): void {
    this.stop();
    this.pending.clear();
    this.active = undefined;
    this.ready.clear();
  }
}
