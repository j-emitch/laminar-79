import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebGLRenderTarget } from 'three';
import { region } from '../src/campaign/expedition';
import { ArrivalViews } from '../src/render/arrivalViews';
import { sampleRegion } from '../src/render/regionScenery';
import { FluidSimEngine } from '../src/sim/engine';

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => vi.useRealTimers());

it('adopts only the matching detached scene and releases interrupted or stale preparation', () => {
  const targets: WebGLRenderTarget[] = [];
  const views = new ArrivalViews(() => {
    const target = new WebGLRenderTarget(1, 1);
    vi.spyOn(target, 'dispose');
    targets.push(target);
    return target;
  });
  const sim = new FluidSimEngine(1979);
  const world = 'twin_mirrors';
  sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [] });
  const request = { world, terrain: sim.terrain.config, climate: sim.climate.config } as const;
  const scene = sampleRegion(request, []);
  const resources: Array<{ dispose(): void }> = [];

  views.stage(request, scene);
  vi.advanceTimersToNextTimer();
  views.dispose();
  expect(vi.getTimerCount()).toBe(0);
  expect(targets).toHaveLength(0);

  views.stage(request, scene);
  vi.runAllTimers();
  sim.setLightingPreset('high_noon');
  expect(views.enter(scene, sim.climate.config, resources)).toBeUndefined();
  expect(targets[0].dispose).toHaveBeenCalledOnce();
  expect(resources).toHaveLength(0);
  views.dispose();

  views.stage(request, scene);
  vi.runAllTimers();
  const accepted = views.enter(scene, request.climate, resources)!;
  expect(accepted.land.mesh.geometry.attributes.position.array === scene.land.attributes.position.array).toBe(true);
  expect(accepted.depths?.root.visible).toBe(false);
  expect(accepted.landmarks?.group.parent).toBeNull();
  expect(accepted.reflections === targets[1]).toBe(true);
  views.dispose();
  expect(targets[1].dispose).not.toHaveBeenCalled();
  expect(resources).toContain(accepted.depths);
  for (const resource of resources) resource.dispose();
  accepted.reflections.dispose();
  expect(targets[1].dispose).toHaveBeenCalledOnce();
}, 15_000);
