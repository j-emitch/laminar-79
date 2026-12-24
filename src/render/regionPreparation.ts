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
  private lastPreset?: LightingTimePreset;
  private readonly ready = new Map<string, RegionScenery>();
  private readonly readyWorld = new Map<string, FlightWorld>();
  private readonly stagedPreset = new Map<string, LightingTimePreset>();
  private readonly pending = new Map<string, RegionRequest>();
  private readonly pendingPreset = new Map<string, LightingTimePreset>();

  constructor(private readonly stage?: (request: RegionRequest, scene: RegionScenery) => void) {}

  enter(current: RegionRequest | undefined, preset: LightingTimePreset): RegionScenery | undefined {
    if (!current) {
      this.dispose();
      return;
    }
    const key = sceneryKey(current);
    // A lighting change on this terrain must not discard either prepared exit.
    if (this.active?.key === key) {
      this.lastPreset = preset;
      const active = relight(this.active, current);
      for (const [k, scene] of this.ready) {
        if (this.stagedPreset.get(k) !== preset) {
          const world = this.readyWorld.get(k);
          if (!world) continue;
          const req = this.buildRequest(world, preset);
          const relit = relight(scene, req);
          this.ready.set(k, relit);
          this.stagedPreset.set(k, preset);
          this.stage?.(req, relit);
        }
      }
      for (const [k, req] of this.pending) {
        if (this.pendingPreset.get(k) !== preset) {
          this.pending.set(k, this.buildRequest(req.world, preset));
          this.pendingPreset.set(k, preset);
        }
      }
      return active;
    }
    const hit = this.ready.get(key);
    this.dispose();
    this.lastPreset = preset;
    this.active = hit ? relight(hit, current) : sampleRegion(current, []);
    for (const direction of [1, -1] as const) {
      const world = adjacentWorld(current.world, direction);
      const request = this.buildRequest(world, preset);
      const adjKey = sceneryKey(request);
      this.pending.set(adjKey, request);
      this.pendingPreset.set(adjKey, preset);
    }
    this.startSampling(preset);
    return this.active;
  }

  /** Pre-bake and stage an orbital target (such as a non-circuit world) ahead of arrival. */
  prepareTarget(world: FlightWorld, preset: LightingTimePreset): void {
    const request = this.buildRequest(world, preset);
    const key = sceneryKey(request);
    if (this.active?.key === key) return;
    if (this.ready.has(key)) {
      if (this.stagedPreset.get(key) === preset) return;
      const relit = relight(this.ready.get(key)!, request);
      this.ready.set(key, relit);
      this.readyWorld.set(key, world);
      this.stagedPreset.set(key, preset);
      this.stage?.(request, relit);
      return;
    }
    if (this.pending.has(key)) {
      this.pending.set(key, request);
      this.pendingPreset.set(key, preset);
      return;
    }
    this.lastPreset = preset;
    this.pending.set(key, request);
    this.pendingPreset.set(key, preset);
    if (this.worker) {
      this.worker.postMessage(request);
      return;
    }
    if (this.cancelFallback) {
      // The running sampleRemaining() loop drains newly added entries from this.pending.
      return;
    }
    this.startSampling(preset);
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

  private startSampling(preset?: LightingTimePreset): void {
    if (!this.pending.size) return;
    const fallback = () => {
      this.stop();
      this.cancelFallback = sampleInBackground(this.sampleRemaining(preset));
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
        const resolvedPreset = this.pendingPreset.get(data.key) ?? preset ?? this.lastPreset;
        this.pending.delete(data.key);
        this.pendingPreset.delete(data.key);
        const relit = relight(data, request);
        this.stage?.(request, relit);
        this.ready.set(data.key, relit);
        this.readyWorld.set(data.key, request.world);
        if (resolvedPreset !== undefined) this.stagedPreset.set(data.key, resolvedPreset);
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

  private *sampleRemaining(preset?: LightingTimePreset) {
    while (this.pending.size > 0) {
      const nextEntry = this.pending.entries().next();
      if (nextEntry.done) break;
      const [key, request] = nextEntry.value;
      const scene = yield* regionSteps(request, []);
      const latestRequest = this.pending.get(key);
      if (!latestRequest) continue;
      const resolvedPreset = this.pendingPreset.get(key) ?? preset ?? this.lastPreset;
      this.pending.delete(key);
      this.pendingPreset.delete(key);
      const relit = relight(scene, latestRequest);
      this.stage?.(latestRequest, relit);
      this.ready.set(key, relit);
      this.readyWorld.set(key, latestRequest.world);
      if (resolvedPreset !== undefined) this.stagedPreset.set(key, resolvedPreset);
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
    this.pendingPreset.clear();
    this.active = undefined;
    this.ready.clear();
    this.readyWorld.clear();
    this.stagedPreset.clear();
    this.lastPreset = undefined;
  }
}
