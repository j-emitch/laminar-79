import type { WebGLRenderTarget } from 'three';
import type { ClimateConfig } from '../sim/types';

/**
 * Minimal disposable render-target interface accepted by {@link CachedEnvMapRegistry}.
 */
export interface DisposableEnvMap {
  dispose(): void;
}

/**
 * Minimal numeric uniform shape accepted by {@link setUniformIfChanged}.
 */
export interface NumericUniformLike {
  value: number;
}

/**
 * Static complexity counters extracted from GLSL shader source by {@link analyzeShaderSource}.
 */
export interface ShaderComplexityStats {
  lineCount: number;
  uniformCount: number;
  textureLookups: number;
  fbmCalls: number;
  noiseCalls: number;
  triplanarCalls: number;
  powCalls: number;
  smoothstepCalls: number;
  loopCount: number;
  deadUniforms: string[];
}

function finiteOrZero(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return value === 0 ? 0 : value;
}

function quantize(value: number, scale = 10000): number {
  const clean = finiteOrZero(value);
  const rounded = Math.round(clean * scale);
  return rounded === 0 ? 0 : rounded;
}

function normalizeHex(hex: string | undefined): string {
  return typeof hex === 'string' ? hex.trim().toLowerCase() : '';
}

function mixHash32(h: number, str: string, prime: number): number {
  let acc = h >>> 0;
  for (let i = 0; i < str.length; i++) {
    acc ^= str.charCodeAt(i);
    acc = Math.imul(acc, prime) >>> 0;
  }
  return acc >>> 0;
}

/**
 * Compute a deterministic cache key over a climate's sky, sun, haze, aurora,
 * ember, and temperature fields so identical palettes reuse cached PMREM cubemaps.
 */
export function computeClimateCacheKey(climate: ClimateConfig): string {
  const sx = finiteOrZero(climate.sunDir.x);
  const sy = finiteOrZero(climate.sunDir.y);
  const sz = finiteOrZero(climate.sunDir.z);
  const sLen = Math.hypot(sx, sy, sz);
  const nx = sLen > 1e-8 ? sx / sLen : 0;
  const ny = sLen > 1e-8 ? sy / sLen : 1;
  const nz = sLen > 1e-8 ? sz / sLen : 0;

  const hazeDensity =
    typeof climate.hazeDensity === 'number' && Number.isFinite(climate.hazeDensity)
      ? quantize(climate.hazeDensity, 1000000)
      : -1;

  const canonical = [
    'v1',
    normalizeHex(climate.skyZenithHex),
    normalizeHex(climate.skyHorizonHex),
    normalizeHex(climate.sunColorHex),
    quantize(nx),
    quantize(ny),
    quantize(nz),
    normalizeHex(climate.hazeColorHex),
    hazeDensity,
    normalizeHex(climate.groundBounceHex),
    quantize(climate.dustIntensity),
    quantize(climate.baseHumidity),
    quantize(climate.auroraIntensity ?? 0),
    quantize(climate.emberIntensity ?? 0),
    quantize(climate.seaLevelTempC, 100),
  ].join('|');

  const hA = mixHash32(0x811c9dc5, canonical, 0x01000193);
  const hB = mixHash32(0x9e3779b9, canonical, 0x85ebca6b);
  return `env-${hA.toString(16).padStart(8, '0')}-${hB.toString(16).padStart(8, '0')}`;
}

/**
 * Bounded LRU cache for climate PMREM environment render targets.
 * Evicted entries are automatically disposed to prevent GPU memory leaks.
 */
export class CachedEnvMapRegistry<T extends DisposableEnvMap = WebGLRenderTarget> {
  private readonly entries = new Map<string, T>();
  private readonly maxEntries: number;

  constructor(maxEntries = 4) {
    this.maxEntries = Number.isFinite(maxEntries) && maxEntries >= 1 ? Math.floor(maxEntries) : 4;
  }

  /**
   * Return an existing cached environment map (refreshing LRU recency) or build,
   * cache, and return a new one while evicting and disposing the least-recently-used target.
   */
  public getOrCreate(key: string, createFn: () => T): T {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      // Refresh LRU insertion order without allocating wrapper objects.
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing;
    }

    // Create before evicting so a throwing factory leaves existing entries intact.
    const created = createFn();

    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.entries.get(oldestKey);
        this.entries.delete(oldestKey);
        if (oldest && typeof oldest.dispose === 'function') {
          oldest.dispose();
        }
      }
    }

    this.entries.set(key, created);
    return created;
  }

  /**
   * Dispose and clear every cached environment render target.
   */
  public disposeAll(): void {
    if (this.entries.size === 0) return;
    const toDispose = Array.from(this.entries.values());
    this.entries.clear();
    for (let i = 0; i < toDispose.length; i++) {
      const item = toDispose[i];
      if (item && typeof item.dispose === 'function') {
        item.dispose();
      }
    }
  }

  /**
   * Current number of cached environment maps.
   */
  public size(): number {
    return this.entries.size;
  }
}

/**
 * Update a numeric uniform only when `nextValue` is finite and differs by more than `epsilon`,
 * avoiding redundant uniform dirty flags on hot render loops.
 */
export function setUniformIfChanged(
  uniform: NumericUniformLike,
  nextValue: number,
  epsilon = 1e-6
): boolean {
  if (!Number.isFinite(nextValue)) return false;
  const eps = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : 1e-6;
  const current = uniform.value;
  if (Number.isFinite(current) && Math.abs(nextValue - current) <= eps) {
    return false;
  }
  uniform.value = nextValue === 0 ? 0 : nextValue;
  return true;
}

const GLSL_TYPE_KEYWORDS = new Set([
  'void',
  'float',
  'int',
  'uint',
  'bool',
  'vec2',
  'vec3',
  'vec4',
  'ivec2',
  'ivec3',
  'ivec4',
  'uvec2',
  'uvec3',
  'uvec4',
  'bvec2',
  'bvec3',
  'bvec4',
  'mat2',
  'mat3',
  'mat4',
  'mat2x2',
  'mat2x3',
  'mat2x4',
  'mat3x2',
  'mat3x3',
  'mat3x4',
  'mat4x2',
  'mat4x3',
  'mat4x4',
]);

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function countNonDeclCalls(cleanSrc: string, pattern: RegExp): number {
  let count = 0;
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(cleanSrc)) !== null) {
    const before = cleanSrc.slice(Math.max(0, match.index - 24), match.index).trimEnd();
    const prevWordMatch = /([A-Za-z_]\w*)$/.exec(before);
    if (prevWordMatch && GLSL_TYPE_KEYWORDS.has(prevWordMatch[1])) {
      continue;
    }
    count++;
  }
  return count;
}

/**
 * Analyze raw GLSL shader source for texture fetches, procedural noise/fbm/triplanar calls,
 * transcendental `pow`/`smoothstep` usage, loop count, uniform count, and unused uniforms.
 * Useful for automated shader performance and dead-uniform regression tests.
 */
export function analyzeShaderSource(src: string): ShaderComplexityStats {
  const clean = stripGlslComments(src);
  const lineCount = src.length === 0 ? 0 : src.split(/\r?\n/).length;

  const uniformDeclRe =
    /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z_]\w*\s+([A-Za-z_]\w*)(?:\s*\[[^\]]*\])?\s*;/g;
  const declaredUniforms: string[] = [];
  let uMatch: RegExpExecArray | null;
  while ((uMatch = uniformDeclRe.exec(clean)) !== null) {
    declaredUniforms.push(uMatch[1]);
  }

  const deadUniforms: string[] = [];
  for (let i = 0; i < declaredUniforms.length; i++) {
    const name = declaredUniforms[i];
    const refRe = new RegExp(`\\b${name}\\b`, 'g');
    const matches = clean.match(refRe);
    if (!matches || matches.length <= 1) {
      deadUniforms.push(name);
    }
  }

  const textureLookups = countNonDeclCalls(
    clean,
    /\b(?:texture2DProj|texture2DLodEXT|textureCubeLodEXT|texture2D|textureCube|textureLod|textureGrad|texelFetch|texture)\s*\(/g
  );
  const fbmCalls = countNonDeclCalls(clean, /\b(?:triplanarFbm|fbm[A-Za-z0-9_]*)\s*\(/g);
  const noiseCalls = countNonDeclCalls(
    clean,
    /\b(?:vnoise[A-Za-z0-9_]*|ridgedNoise[A-Za-z0-9_]*|triplanarCrag|hash1[23]|snoise[A-Za-z0-9_]*|simplexNoise[A-Za-z0-9_]*)\s*\(/g
  );
  const triplanarCalls = countNonDeclCalls(
    clean,
    /\b(?:triplanarFbm|triplanarCrag|evalTriplanarHexBasalt)\s*\(/g
  );
  const powCalls = countNonDeclCalls(clean, /\bpow\s*\(/g);
  const smoothstepCalls = countNonDeclCalls(clean, /\bsmoothstep\s*\(/g);
  const loopMatches = clean.match(/\b(?:for|while)\s*\(/g);
  const loopCount = loopMatches ? loopMatches.length : 0;

  return {
    lineCount,
    uniformCount: declaredUniforms.length,
    textureLookups,
    fbmCalls,
    noiseCalls,
    triplanarCalls,
    powCalls,
    smoothstepCalls,
    loopCount,
    deadUniforms,
  };
}
