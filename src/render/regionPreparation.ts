import { region } from '../campaign/expedition';
import { ClimateField } from '../sim/climate';
import { adjacentWorld } from '../sim/flightMastery';
import { applyLightingPresetToClimate, nextLightingPreset, type LightingTimePreset } from '../sim/shadowProbe';
import { regionSteps, relight, sampleRegion, sceneryKey, type RegionRequest, type RegionScenery } from './regionScenery';
import { sampleInBackground } from './sampling';

/** Sample both courses while the pilot is flying. No waiting at the boundary:
 * the fallback schedules the same samples in short slices between frames. */
export class RegionPreparation {
  private active?: RegionScenery;
  private worker?: Worker;
  private cancelFallback?: () => void;
  private readonly ready = new Map<string, RegionScenery>();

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
    const pending = new Map<string, RegionRequest>();
    for (const direction of [1, -1] as const) {
      const world = adjacentWorld(current.world, direction);
      const { terrainConfig: terrain, climateConfig } = region(world);
      const lit = (time: LightingTimePreset) => new ClimateField(applyLightingPresetToClimate(climateConfig, time)).config;
      const next = nextLightingPreset(preset);
      const request: RegionRequest = {
        world, terrain, climate: lit(preset),
        alternateSuns: [lit(next).sunDir, lit(nextLightingPreset(next)).sunDir],
      };
      pending.set(sceneryKey(request), request);
    }
    const fallback = () => {
      this.stop();
      this.cancelFallback = sampleInBackground(this.sampleRemaining(pending));
    };
    if (typeof Worker === 'undefined') {
      fallback();
      return this.active;
    }
    try {
      const worker = new Worker(new URL('./region.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.onmessage = ({ data }: MessageEvent<RegionScenery>) => {
        const request = pending.get(data.key);
        if (this.worker !== worker || !request) return;
        pending.delete(data.key);
        this.stage?.(request, data);
        this.ready.set(data.key, data);
        if (!pending.size) this.stop();
      };
      worker.onerror = worker.onmessageerror = () => {
        if (this.worker === worker) fallback();
      };
      for (const request of pending.values()) worker.postMessage(request);
    } catch {
      fallback();
    }
    return this.active;
  }

  private *sampleRemaining(pending: Map<string, RegionRequest>) {
    for (const [key, request] of pending) {
      const scene = yield* regionSteps(request, []);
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
    this.active = undefined;
    this.ready.clear();
  }
}
