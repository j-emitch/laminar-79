import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CAUSTICS_LUT_SIZE,
  CAUSTICS_MAX_DEPTH_M,
  CAUSTICS_MAX_DIST_M,
  VORONOI_CAUSTICS_GLSL,
  createVoronoiCausticsUniforms,
  disposeSharedCausticsTexture,
  generateVoronoiCausticsData,
  getSharedCausticsTexture,
} from '../src/render/causticsShader';

interface ChannelStats {
  min: number;
  max: number;
  mean: number;
  std: number;
}

function computeChannelStats(data: Uint8Array, channel: number): ChannelStats {
  const count = data.length / 4;
  let min = 255;
  let max = 0;
  let sum = 0;
  let sumSq = 0;
  for (let i = channel; i < data.length; i += 4) {
    const v = data[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  return { min, max, mean, std: Math.sqrt(variance) };
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx];
}

function findDeadUniformsInChunk(glsl: string): string[] {
  const clean = glsl.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  const declRe = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z0-9_]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*;/g;
  const dead: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(clean)) !== null) {
    const name = match[1];
    const withoutDecl = clean.replace(match[0], ' ');
    const usageRe = new RegExp(`\\b${name}\\b`);
    if (!usageRe.test(withoutDecl)) {
      dead.push(name);
    }
  }
  return dead;
}

function findInvertedSmoothsteps(glsl: string): string[] {
  const clean = glsl.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  const constNumRe = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  const re = /\bsmoothstep\s*\(/g;
  const inverted: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    let idx = match.index + match[0].length;
    let depth = 1;
    const args: string[] = [];
    let cur = '';
    while (idx < clean.length && depth > 0) {
      const c = clean[idx];
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) {
          args.push(cur.trim());
          break;
        }
      } else if (c === ',' && depth === 1) {
        args.push(cur.trim());
        cur = '';
        idx++;
        continue;
      }
      cur += c;
      idx++;
    }
    if (args.length === 3 && constNumRe.test(args[0]) && constNumRe.test(args[1])) {
      if (Number(args[0]) > Number(args[1])) {
        inverted.push(`smoothstep(${args[0]}, ${args[1]}, ${args[2]})`);
      }
    }
  }
  return inverted;
}

describe('causticsShader', () => {
  afterEach(() => {
    disposeSharedCausticsTexture();
  });

  it('generates deterministic RGBA8 Voronoi/Detail LUT data of size 256x256 in pure Node without DOM', () => {
    const a = generateVoronoiCausticsData();
    const b = generateVoronoiCausticsData(CAUSTICS_LUT_SIZE);

    expect(a).toBeInstanceOf(Uint8Array);
    expect(a.length).toBe(256 * 256 * 4);
    expect(b).toEqual(a);

    const small = generateVoronoiCausticsData(64);
    expect(small.length).toBe(64 * 64 * 4);

    expect(() => generateVoronoiCausticsData(0)).toThrow(RangeError);
    expect(() => generateVoronoiCausticsData(-8)).toThrow(RangeError);
    expect(() => generateVoronoiCausticsData(12.5)).toThrow(RangeError);
  });

  it('produces well-distributed, bounded channel statistics across R (coarse), G (fine), B (halo), and A (noise)', () => {
    const data = generateVoronoiCausticsData(256);

    const r = computeChannelStats(data, 0);
    const g = computeChannelStats(data, 1);
    const b = computeChannelStats(data, 2);
    const a = computeChannelStats(data, 3);

    // Every channel spans well across [0, 255] with healthy contrast (non-flat, non-saturated).
    for (const [label, s] of [
      ['R coarse F2-F1', r],
      ['G fine F2-F1', g],
      ['B soft halo', b],
      ['A value noise', a],
    ] as const) {
      expect(s.min, `${label} min`).toBeGreaterThanOrEqual(0);
      expect(s.max, `${label} max`).toBeLessThanOrEqual(255);
      expect(s.std, `${label} std`).toBeGreaterThan(20);
      expect(s.mean, `${label} mean low`).toBeGreaterThan(35);
      expect(s.mean, `${label} mean high`).toBeLessThan(215);
    }

    // Coarse & fine Voronoi ridges reach near 0 (exact cell boundaries) while interiors rise clearly above 128.
    expect(r.min).toBeLessThanOrEqual(3);
    expect(g.min).toBeLessThanOrEqual(4);
    expect(r.max).toBeGreaterThan(150);
    expect(g.max).toBeGreaterThan(150);

    // Soft caustic halo peaks bright on intersections and dims in cell interiors.
    expect(b.max).toBeGreaterThan(220);
    expect(b.min).toBeLessThan(70);

    // Periodic value noise stays balanced near mid-range.
    expect(a.mean).toBeGreaterThan(95);
    expect(a.mean).toBeLessThan(160);
    expect(a.max - a.min).toBeGreaterThan(120);

    // Coarse and fine layers must be decorrelated (distinct seeds & frequencies).
    let diffSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      diffSum += Math.abs(data[i] - data[i + 1]);
    }
    expect(diffSum / (data.length / 4)).toBeGreaterThan(25);
  });

  it('is seamlessly tileable across horizontal and vertical wrap seams for all 4 channels', () => {
    const size = 128;
    const data = generateVoronoiCausticsData(size);

    for (let ch = 0; ch < 4; ch++) {
      const interiorX: number[] = [];
      const seamX: number[] = [];
      for (let y = 0; y < size; y++) {
        const right = data[(y * size + (size - 1)) * 4 + ch];
        const left = data[(y * size) * 4 + ch];
        seamX.push(Math.abs(right - left));
        for (let x = 0; x < size - 1; x++) {
          const c0 = data[(y * size + x) * 4 + ch];
          const c1 = data[(y * size + x + 1) * 4 + ch];
          interiorX.push(Math.abs(c1 - c0));
        }
      }

      const interiorY: number[] = [];
      const seamY: number[] = [];
      for (let x = 0; x < size; x++) {
        const bottom = data[((size - 1) * size + x) * 4 + ch];
        const top = data[x * 4 + ch];
        seamY.push(Math.abs(bottom - top));
        for (let y = 0; y < size - 1; y++) {
          const c0 = data[(y * size + x) * 4 + ch];
          const c1 = data[((y + 1) * size + x) * 4 + ch];
          interiorY.push(Math.abs(c1 - c0));
        }
      }

      const maxInteriorX = Math.max(...interiorX);
      const maxSeamX = Math.max(...seamX);
      const maxInteriorY = Math.max(...interiorY);
      const maxSeamY = Math.max(...seamY);
      const meanInteriorX = interiorX.reduce((s, v) => s + v, 0) / interiorX.length;
      const meanSeamX = seamX.reduce((s, v) => s + v, 0) / seamX.length;
      const meanInteriorY = interiorY.reduce((s, v) => s + v, 0) / interiorY.length;
      const meanSeamY = seamY.reduce((s, v) => s + v, 0) / seamY.length;

      expect(maxSeamX, `ch${ch} X seam max vs interior max`).toBeLessThanOrEqual(
        Math.max(maxInteriorX * 1.15, quantile(interiorX, 0.99) + 2)
      );
      expect(maxSeamY, `ch${ch} Y seam max vs interior max`).toBeLessThanOrEqual(
        Math.max(maxInteriorY * 1.15, quantile(interiorY, 0.99) + 2)
      );
      expect(meanSeamX, `ch${ch} X seam mean`).toBeLessThanOrEqual(meanInteriorX * 1.35 + 1);
      expect(meanSeamY, `ch${ch} Y seam mean`).toBeLessThanOrEqual(meanInteriorY * 1.35 + 1);
    }
  });

  it('lazily caches the shared DataTexture, configures linear repeat wrapping, and disposes cleanly', () => {
    // Disposing before allocation is a safe no-op.
    expect(() => disposeSharedCausticsTexture()).not.toThrow();

    const first = getSharedCausticsTexture();
    const second = getSharedCausticsTexture();
    expect(first).toBeInstanceOf(THREE.DataTexture);
    expect(second).toBe(first);

    expect(first.image.width).toBe(CAUSTICS_LUT_SIZE);
    expect(first.image.height).toBe(CAUSTICS_LUT_SIZE);
    expect(first.wrapS).toBe(THREE.RepeatWrapping);
    expect(first.wrapT).toBe(THREE.RepeatWrapping);
    expect(first.magFilter).toBe(THREE.LinearFilter);
    expect(first.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(first.generateMipmaps).toBe(true);
    expect(first.colorSpace).toBe(THREE.NoColorSpace);
    expect(first.format).toBe(THREE.RGBAFormat);
    expect(first.type).toBe(THREE.UnsignedByteType);
    expect(first.unpackAlignment).toBe(1);

    const uniformsOff = createVoronoiCausticsUniforms(false);
    const uniformsOn = createVoronoiCausticsUniforms(true);
    expect(uniformsOff.uCausticsTex.value).toBe(first);
    expect(uniformsOff.uCausticsChromatic.value).toBe(0);
    expect(uniformsOn.uCausticsTex.value).toBe(first);
    expect(uniformsOn.uCausticsChromatic.value).toBe(1);

    const disposeSpy = vi.spyOn(first, 'dispose');
    disposeSharedCausticsTexture();
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    // Repeating disposal is idempotent and does not call dispose again.
    disposeSharedCausticsTexture();
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    // Subsequent fetch allocates a brand-new texture instance.
    const rebuilt = getSharedCausticsTexture();
    expect(rebuilt).not.toBe(first);
    expect(rebuilt.image.width).toBe(CAUSTICS_LUT_SIZE);
  });

  it('passes strict GLSL hygiene: zero reserved words, zero dead uniforms, zero inverted smoothsteps, and explicit gates', () => {
    const reservedRe = /\b(sample|half|fixed|active|input|output|filter)\b/g;
    const stripped = VORONOI_CAUSTICS_GLSL.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    expect(stripped.match(reservedRe)).toBeNull();
    expect(VORONOI_CAUSTICS_GLSL.match(reservedRe)).toBeNull();

    expect(findDeadUniformsInChunk(VORONOI_CAUSTICS_GLSL)).toEqual([]);
    expect(findInvertedSmoothsteps(VORONOI_CAUSTICS_GLSL)).toEqual([]);

    // Confirm depth/distance gates match exported constants and chromatic branch exists.
    expect(VORONOI_CAUSTICS_GLSL).toContain(`depth >= ${CAUSTICS_MAX_DEPTH_M.toFixed(1)}`);
    expect(VORONOI_CAUSTICS_GLSL).toContain(`distToCam >= ${CAUSTICS_MAX_DIST_M.toFixed(1)}`);
    expect(VORONOI_CAUSTICS_GLSL).toContain('depth <= 0.0');
    expect(VORONOI_CAUSTICS_GLSL).toContain('uCausticsChromatic > 0.5');
    expect(VORONOI_CAUSTICS_GLSL).toContain('evalVoronoiCaustics');
    expect(VORONOI_CAUSTICS_GLSL).toContain('uCausticsTex');

    // Verify all 4 LUT channels are actually consumed in the GLSL chunk.
    expect(VORONOI_CAUSTICS_GLSL).toMatch(/\.r\b/);
    expect(VORONOI_CAUSTICS_GLSL).toMatch(/\.g\b/);
    expect(VORONOI_CAUSTICS_GLSL).toMatch(/\.b\b/);
    expect(VORONOI_CAUSTICS_GLSL).toMatch(/\.a\b/);

    // Verify counter-drifting UV signs exist for dual layers.
    expect(VORONOI_CAUSTICS_GLSL).toContain('+ flow *');
    expect(VORONOI_CAUSTICS_GLSL).toContain('- flow *');

    // Verify RGB chromatic dispersion fetches symmetric +dispVec and -dispVec taps.
    expect(VORONOI_CAUSTICS_GLSL).toContain('+ dispVec');
    expect(VORONOI_CAUSTICS_GLSL).toContain('- dispVec');
  });
});
