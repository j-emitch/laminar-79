import { region } from '../campaign/expedition';
import { ClimateField } from '../sim/climate';
import { adjacentWorld } from '../sim/flightMastery';
import { applyLightingPresetToClimate, nextLightingPreset, type LightingTimePreset } from '../sim/shadowProbe';
import { relight, sampleRegion, sceneryKey, type RegionRequest, type RegionScenery } from './regionScenery';

/** Sample both courses while the pilot is flying. No waiting at the boundary:
 * a cold arrival or unavailable worker uses the identical synchronous builders. */
export class RegionPreparation {
  private active?: RegionScenery;
  private worker?: Worker;
  private readonly ready = new Map<string, RegionScenery>();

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
    if (typeof Worker === 'undefined') return this.active;
    try {
      const worker = new Worker(new URL('./region.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      const pending = new Set<string>();
      worker.onmessage = ({ data }: MessageEvent<RegionScenery>) => {
        if (this.worker !== worker || !pending.delete(data.key)) return;
        this.ready.set(data.key, data);
        if (!pending.size) this.stop();
      };
      worker.onerror = worker.onmessageerror = () => {
        if (this.worker === worker) this.stop();
      };
      for (const direction of [1, -1] as const) {
        const world = adjacentWorld(current.world, direction);
        const { terrainConfig: terrain, climateConfig } = region(world);
        const lit = (time: LightingTimePreset) => new ClimateField(applyLightingPresetToClimate(climateConfig, time)).config;
        const next = nextLightingPreset(preset);
        const request: RegionRequest = {
          world, terrain, climate: lit(preset),
          alternateSuns: [lit(next).sunDir, lit(nextLightingPreset(next)).sunDir],
        };
        pending.add(sceneryKey(request));
        worker.postMessage(request);
      }
    } catch {
      this.stop();
    }
    return this.active;
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }

  dispose(): void {
    this.stop();
    this.active = undefined;
    this.ready.clear();
  }
}
