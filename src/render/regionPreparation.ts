import { region } from '../campaign/expedition';
import { ClimateField } from '../sim/climate';
import { adjacentWorld } from '../sim/flightMastery';
import { applyLightingPresetToClimate, type LightingTimePreset } from '../sim/shadowProbe';
import { sceneryKey, type RegionRequest, type RegionScenery } from './regionScenery';

/** Sample both courses while the pilot is flying. No waiting at the boundary:
 * a cold arrival or unavailable worker uses the identical synchronous builders. */
export class RegionPreparation {
  private worker?: Worker;
  private readonly ready = new Map<string, RegionScenery>();

  enter(current: RegionRequest | undefined, preset: LightingTimePreset): RegionScenery | undefined {
    const hit = current && this.ready.get(sceneryKey(current));
    this.dispose();
    if (!current || typeof Worker === 'undefined') return hit;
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
        const climate = new ClimateField(applyLightingPresetToClimate(climateConfig, preset)).config;
        const request: RegionRequest = { world, terrain, climate };
        pending.add(sceneryKey(request));
        worker.postMessage(request);
      }
    } catch {
      this.stop();
    }
    return hit;
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }

  dispose(): void {
    this.stop();
    this.ready.clear();
  }
}
