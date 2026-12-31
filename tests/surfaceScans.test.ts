import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

function captureLoads() {
  vi.stubGlobal('document', {});
  const jobs: { url: string; texture: THREE.Texture; finish: () => void }[] = [];
  vi.spyOn(THREE.TextureLoader.prototype, 'load').mockImplementation((url, onLoad) => {
    const texture = new THREE.Texture();
    jobs.push({ url, texture, finish: () => onLoad?.(texture) });
    return texture;
  });
  return jobs;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Surface scans', () => {
  it('enables relief only once both maps are available and releases both on world changes', async () => {
    const jobs = captureLoads();
    const { loadScan } = await import('../src/render/surfaceScans');
    const layer = loadScan('aurora_fjord');
    expect(jobs).toHaveLength(2);
    expect(jobs[0].url).toContain('snow_02.webp');
    expect(jobs[1].url).toContain('snow_02.n.webp');
    const released = jobs.map(job => vi.spyOn(job.texture, 'dispose'));
    jobs[1].finish();
    expect(layer.params.value.z).toBe(0);
    jobs[0].finish();
    expect(layer.params.value.z).toBe(1);
    expect(layer.diffuse.value).toBe(jobs[0].texture);
    expect(layer.normal.value).toBe(jobs[1].texture);
    for (const { texture } of jobs) {
      expect(texture.wrapS).toBe(THREE.RepeatWrapping);
      expect(texture.wrapT).toBe(THREE.RepeatWrapping);
    }
    layer.dispose();
    expect(layer.params.value.z).toBe(0);
    expect(layer.diffuse.value).toBeNull();
    expect(layer.normal.value).toBeNull();
    for (const dispose of released) expect(dispose).toHaveBeenCalledOnce();
  });

  it('disposes a late normal without reactivating the old world', async () => {
    const jobs = captureLoads();
    const { loadScan } = await import('../src/render/surfaceScans');
    const layer = loadScan('cliff');
    expect(jobs).toHaveLength(2);
    const late = vi.spyOn(jobs[1].texture, 'dispose');
    jobs[0].finish();
    layer.dispose();
    jobs[1].finish();
    expect(late).toHaveBeenCalledOnce();
    expect(layer.params.value.z).toBe(0);
    expect(layer.normal.value).toBeNull();
  });

  it.each(['cliff', 'aurora_fjord'] as const)('keeps %s shared across independent terrain and prop lifetimes', async kind => {
    const jobs = captureLoads();
    const { loadScan } = await import('../src/render/surfaceScans');
    const terrain = loadScan(kind);
    const arch = loadScan(kind);
    expect(jobs).toHaveLength(2);
    const released = jobs.map(job => vi.spyOn(job.texture, 'dispose'));
    jobs[0].finish();
    terrain.dispose();
    terrain.dispose();
    jobs[1].finish();
    expect(arch.params.value.z).toBe(1);
    expect(arch.normal.value).toBe(jobs[1].texture);
    for (const dispose of released) expect(dispose).not.toHaveBeenCalled();
    arch.dispose();
    for (const dispose of released) expect(dispose).toHaveBeenCalledOnce();
    const arrival = loadScan(kind);
    expect(jobs).toHaveLength(4);
    expect(arrival.params.value.z).toBe(0);
    arrival.dispose();
  });
});
