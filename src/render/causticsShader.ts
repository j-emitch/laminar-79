import * as THREE from 'three';

/** Default edge length (texels) for the shared periodic Voronoi caustics LUT. */
export const CAUSTICS_LUT_SIZE = 256;

/** Upper submerged depth bound (meters) beyond which shallow caustics vanish. */
export const CAUSTICS_MAX_DEPTH_M = 14.0;

/** Maximum camera distance (meters) at which Voronoi caustics are evaluated. */
export const CAUSTICS_MAX_DIST_M = 420.0;

/** Coarse periodic Voronoi site count and spatial bucket resolution. */
const COARSE_SITES = 64;
const COARSE_GRID = 8;

/** Fine periodic Voronoi site count and spatial bucket resolution. */
const FINE_SITES = 256;
const FINE_GRID = 16;

/** Deterministic integer seeds kept distinct so layers never align. */
const SEED_COARSE = 0x27d4eb2d;
const SEED_FINE = 0x165667b1;
const SEED_NOISE_0 = 0x85ebca6b;
const SEED_NOISE_1 = 0xc2b2ae35;
const SEED_NOISE_2 = 0x2c1b3c6d;

let sharedCausticsTexture: THREE.DataTexture | null = null;

/** Uniform bundle matching the declarations inside {@link VORONOI_CAUSTICS_GLSL}. */
export interface VoronoiCausticsUniforms {
  uCausticsTex: { value: THREE.DataTexture };
  uCausticsChromatic: { value: number };
}

interface PeriodicPointSet {
  count: number;
  grid: number;
  px: Float32Array;
  py: Float32Array;
  head: Int32Array;
  next: Int32Array;
}

function wrapMod(value: number, period: number): number {
  const m = value % period;
  return m < 0 ? m + period : m;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function toByte(unit: number): number {
  return Math.round(clamp01(unit) * 255);
}

/** Deterministic 32-bit integer hash mapped to [0, 1). */
function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix | 0, 0x1f1f1f1f) ^ Math.imul(iy | 0, 0x5f356495) ^ (seed | 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/** Deterministic Mulberry32 stream returning floats in [0, 1). */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toroidalDistSq(ax: number, ay: number, bx: number, by: number): number {
  let dx = Math.abs(ax - bx);
  if (dx > 0.5) dx = 1.0 - dx;
  let dy = Math.abs(ay - by);
  if (dy > 0.5) dy = 1.0 - dy;
  return dx * dx + dy * dy;
}

/**
 * Generates isotropic, deterministically spaced toroidal blue-noise feature points
 * indexed into a flat GxG linked-list spatial grid (zero axis-aligned grid banding).
 */
function buildPeriodicPointSet(targetCount: number, grid: number, seed: number): PeriodicPointSet {
  const rng = createRng(seed);
  const px = new Float32Array(targetCount);
  const py = new Float32Array(targetCount);
  const head = new Int32Array(grid * grid);
  head.fill(-1);
  const next = new Int32Array(targetCount);
  next.fill(-1);

  let count = 0;
  let minDist = 0.72 / Math.sqrt(targetCount);
  let attempts = 0;
  const relaxStep = targetCount * 32;

  while (count < targetCount) {
    const cx = rng();
    const cy = rng();
    const gx = Math.min(grid - 1, Math.floor(cx * grid));
    const gy = Math.min(grid - 1, Math.floor(cy * grid));
    const minDistSq = minDist * minDist;

    let tooClose = false;
    const searchCells = Math.min(grid, Math.max(1, Math.ceil(minDist * grid)));
    const searchSpan = Math.min(searchCells, Math.floor(grid * 0.5));
    for (let dy = -searchSpan; dy <= searchSpan && !tooClose; dy++) {
      const ny = (gy + dy + grid) % grid;
      const rowOff = ny * grid;
      for (let dx = -searchSpan; dx <= searchSpan; dx++) {
        const nx = (gx + dx + grid) % grid;
        let idx = head[rowOff + nx];
        while (idx !== -1) {
          if (toroidalDistSq(cx, cy, px[idx], py[idx]) < minDistSq) {
            tooClose = true;
            break;
          }
          idx = next[idx];
        }
        if (tooClose) break;
      }
    }

    if (!tooClose) {
      px[count] = cx;
      py[count] = cy;
      const bucket = gy * grid + gx;
      next[count] = head[bucket];
      head[bucket] = count;
      count++;
      attempts = 0;
    } else {
      attempts++;
      if (attempts >= relaxStep) {
        minDist *= 0.88;
        attempts = 0;
      }
    }
  }

  return { count, grid, px, py, head, next };
}

/**
 * Exact toroidal Voronoi F2 - F1 distance scaled to cell units (sqrt(count)).
 * Searches the 5x5 wrapped bucket neighborhood and falls back to all sites only
 * if the 2nd-closest distance exceeds the guaranteed 2-cell radius.
 */
function evalPeriodicVoronoiEdge(u: number, v: number, pts: PeriodicPointSet): number {
  const { grid, px, py, head, next, count } = pts;
  const gx = Math.min(grid - 1, Math.floor(u * grid));
  const gy = Math.min(grid - 1, Math.floor(v * grid));

  let d1Sq = 1e9;
  let d2Sq = 1e9;

  for (let dy = -2; dy <= 2; dy++) {
    const ny = (gy + dy + grid) % grid;
    const rowOff = ny * grid;
    for (let dx = -2; dx <= 2; dx++) {
      const nx = (gx + dx + grid) % grid;
      let idx = head[rowOff + nx];
      while (idx !== -1) {
        const dSq = toroidalDistSq(u, v, px[idx], py[idx]);
        if (dSq < d1Sq) {
          d2Sq = d1Sq;
          d1Sq = dSq;
        } else if (dSq < d2Sq) {
          d2Sq = dSq;
        }
        idx = next[idx];
      }
    }
  }

  const safeRadius = 2.0 / grid;
  if (d2Sq > safeRadius * safeRadius) {
    d1Sq = 1e9;
    d2Sq = 1e9;
    for (let i = 0; i < count; i++) {
      const dSq = toroidalDistSq(u, v, px[i], py[i]);
      if (dSq < d1Sq) {
        d2Sq = d1Sq;
        d1Sq = dSq;
      } else if (dSq < d2Sq) {
        d2Sq = dSq;
      }
    }
  }

  return (Math.sqrt(d2Sq) - Math.sqrt(d1Sq)) * grid;
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Seamless tileable 2D value noise on a periodic integer lattice. */
function evalPeriodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const gx = u * period;
  const gy = v * period;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = quintic(gx - ix);
  const fy = quintic(gy - iy);

  const x0 = wrapMod(ix, period);
  const x1 = wrapMod(ix + 1, period);
  const y0 = wrapMod(iy, period);
  const y1 = wrapMod(iy + 1, period);

  const n00 = hash2i(x0, y0, seed);
  const n10 = hash2i(x1, y0, seed);
  const n01 = hash2i(x0, y1, seed);
  const n11 = hash2i(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * fx;
  const nx1 = n01 + (n11 - n01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

/**
 * Generates deterministic, seamlessly tileable RGBA8 Voronoi/Detail caustic LUT data.
 * Pure CPU with zero DOM dependencies so Node/Vitest can invoke it directly.
 *
 * Channel layout (linear, NoColorSpace):
 * - `R`: coarse periodic Voronoi `F2 - F1` edge distance (0 on ridges, higher in cell centers)
 * - `G`: fine periodic Voronoi `F2 - F1` edge distance (0 on ridges, higher in cell centers)
 * - `B`: soft caustic halo glow concentrated along coarse+fine ridges and intersections
 * - `A`: 3-octave periodic value noise for UV flow warping and subtle shimmer breakup
 */
export function generateVoronoiCausticsData(size: number = CAUSTICS_LUT_SIZE): Uint8Array {
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError(`generateVoronoiCausticsData size must be a positive integer, got ${size}`);
  }

  const out = new Uint8Array(size * size * 4);
  const coarsePts = buildPeriodicPointSet(COARSE_SITES, COARSE_GRID, SEED_COARSE);
  const finePts = buildPeriodicPointSet(FINE_SITES, FINE_GRID, SEED_FINE);
  const invSize = 1.0 / size;

  let offset = 0;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) * invSize;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * invSize;

      const edgeCoarse = evalPeriodicVoronoiEdge(u, v, coarsePts);
      const edgeFine = evalPeriodicVoronoiEdge(u, v, finePts);

      const haloCoarse = Math.exp(-edgeCoarse * 3.4);
      const haloFine = Math.exp(-edgeFine * 4.2);
      const halo = 0.62 * haloCoarse + 0.38 * haloFine + 0.25 * haloCoarse * haloFine;

      const noise =
        0.55 * evalPeriodicValueNoise(u, v, 4, SEED_NOISE_0) +
        0.28 * evalPeriodicValueNoise(u, v, 8, SEED_NOISE_1) +
        0.17 * evalPeriodicValueNoise(u, v, 16, SEED_NOISE_2);

      out[offset] = toByte(edgeCoarse);
      out[offset + 1] = toByte(edgeFine);
      out[offset + 2] = toByte(halo);
      out[offset + 3] = toByte(noise);
      offset += 4;
    }
  }

  return out;
}

/**
 * Returns the lazily allocated, cached 256x256 linear RGBA8 Voronoi caustics texture.
 * Call {@link disposeSharedCausticsTexture} during static cache teardown to avoid GPU leaks.
 */
export function getSharedCausticsTexture(): THREE.DataTexture {
  if (!sharedCausticsTexture) {
    const data = generateVoronoiCausticsData(CAUSTICS_LUT_SIZE);
    const tex = new THREE.DataTexture(
      data,
      CAUSTICS_LUT_SIZE,
      CAUSTICS_LUT_SIZE,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.colorSpace = THREE.NoColorSpace;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    sharedCausticsTexture = tex;
  }
  return sharedCausticsTexture;
}

/**
 * Disposes the cached shared Voronoi caustics DataTexture and clears the reference
 * so subsequent builds recreate it cleanly with zero GPU memory retention.
 */
export function disposeSharedCausticsTexture(): void {
  if (sharedCausticsTexture) {
    sharedCausticsTexture.dispose();
    sharedCausticsTexture = null;
  }
}

/**
 * Convenience factory binding the shared caustics LUT and chromatic dispersion toggle
 * for materials that include {@link VORONOI_CAUSTICS_GLSL}.
 */
export function createVoronoiCausticsUniforms(chromatic = false): VoronoiCausticsUniforms {
  return {
    uCausticsTex: { value: getSharedCausticsTexture() },
    uCausticsChromatic: { value: chromatic ? 1.0 : 0.0 },
  };
}

/**
 * Dual-layer animated Voronoi water caustics GLSL chunk (WebGL1/WebGL2 compatible).
 *
 * Expects LUT layout from {@link generateVoronoiCausticsData}:
 * - `.r`: coarse Voronoi F2-F1 edge distance
 * - `.g`: fine Voronoi F2-F1 edge distance
 * - `.b`: soft caustic halo
 * - `.a`: tileable value noise
 *
 * Strictly gated to submerged depth in (0.0, 14.0) m and distToCam < 420.0 m.
 * Uses 2 LUT fetches in standard mode, or 4 total fetches (3 symmetric RGB taps on the
 * counter-drifting layer plus 1 base layer tap) when uCausticsChromatic > 0.5.
 */
export const VORONOI_CAUSTICS_GLSL = /* glsl */ `
uniform sampler2D uCausticsTex;
uniform float uCausticsChromatic;

float evalVoronoiCausticsEnergy(vec4 tapA, vec4 tapB) {
  float ridgeCoarse = exp(-min(tapA.r, tapB.r) * 7.2);
  float ridgeFine = exp(-min(tapA.g, tapB.g) * 8.4);
  float knot = exp(-(tapA.r + tapB.r) * 5.0);
  float halo = 0.5 * (tapA.b + tapB.b);
  float noiseMod = 0.80 + 0.40 * (0.5 * (tapA.a + tapB.a));
  float energy = (ridgeCoarse * 0.58 + ridgeFine * 0.34 + knot * 0.42 + halo * 0.24) * noiseMod;
  return clamp(energy, 0.0, 1.85);
}

vec3 evalVoronoiCaustics(vec2 worldXZ, vec2 flowDir, float time, float depth, float distToCam) {
  if (depth <= 0.0 || depth >= 14.0 || distToCam >= 420.0) {
    return vec3(0.0);
  }

  float depthFade = smoothstep(0.0, 0.55, depth) * (1.0 - smoothstep(8.5, 14.0, depth));
  float distFade = 1.0 - smoothstep(260.0, 420.0, distToCam);
  float gate = depthFade * distFade;
  if (gate <= 0.001) {
    return vec3(0.0);
  }

  float flowLen = length(flowDir);
  vec2 flow = flowLen > 0.0001 ? flowDir / flowLen : vec2(1.0, 0.0);
  vec2 perp = vec2(-flow.y, flow.x);

  vec2 uv1 = worldXZ * 0.055 + flow * (time * 0.028) + perp * (time * 0.011);
  vec2 rippleWarp = vec2(
    sin(uv1.y * 6.2831853 + time * 0.65),
    cos(uv1.x * 6.2831853 - time * 0.55)
  ) * 0.018;
  vec4 tap1 = texture2D(uCausticsTex, uv1 + rippleWarp);

  float nWarp = tap1.a - 0.5;
  vec2 uv2 = worldXZ * 0.089 - flow * (time * 0.021) + perp * (time * 0.019) + vec2(0.37, 0.61);
  vec2 uv2Warped = uv2 + perp * (nWarp * 0.085) + flow * (sin(time * 0.45 + worldXZ.x * 0.09) * 0.012);
  vec4 tap2G = texture2D(uCausticsTex, uv2Warped);

  if (uCausticsChromatic > 0.5) {
    float disp = 0.0085 * distFade * (0.45 + 0.55 * smoothstep(0.0, 6.0, depth));
    vec2 dispVec = (flow * 0.72 + perp * 0.69) * disp;
    vec4 tap2R = texture2D(uCausticsTex, uv2Warped + dispVec);
    vec4 tap2B = texture2D(uCausticsTex, uv2Warped - dispVec);
    return vec3(
      evalVoronoiCausticsEnergy(tap1, tap2R),
      evalVoronoiCausticsEnergy(tap1, tap2G),
      evalVoronoiCausticsEnergy(tap1, tap2B)
    ) * gate;
  }

  float mono = evalVoronoiCausticsEnergy(tap1, tap2G);
  return vec3(mono) * gate;
}
`;
