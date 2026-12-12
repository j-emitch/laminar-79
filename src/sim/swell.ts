import { clamp, smoothstep, vCross, vLerp, vNorm, vSub, vec3, type Vec3 } from './math';
import { STANDARD_GRAVITY } from './gravity';
import { REGION_RADIUS } from './passage';
import type { TerrainField } from './terrain';

export const TERRAIN_SPAN = 4200;
export const WATER_SEGMENTS = 224;
export const TERRAIN_CENTER_X = 0;
export const TERRAIN_CENTER_Z = -250;
export const OUTER_ROWS = 80;
export const OUTER_EXTENT = REGION_RADIUS + 2450;
const half = TERRAIN_SPAN / 2;
const spacing = (OUTER_EXTENT - half) / OUTER_ROWS;

export function radialClusterCoord(u: number) {
  return u * (0.38 + 0.62 * u * u);
}

// The GPU and the contact solver consume the same spectrum. The fourth, short
// train follows the local channel. Speed multiplies deep water phase velocity.
export const SWELLS = [
  { dx: .84, dz: .54, steep: .18, length: 122, speed: 1.08 },
  { dx: -.42, dz: .91, steep: .15, length: 74, speed: 1.15 },
  { dx: .95, dz: -.31, steep: .12, length: 42, speed: 1.24 },
  { dx: 0, dz: 0, steep: .09, length: 24, speed: 1.45 },
] as const;

// Both the geometry builder and the sampler operate on terrain, even in
// offline region workers with no running simulation. Keep the two ocean
// biomes tied to their encounter surface gravities (m/s²).
const pelagiaGravity = 5.6;
export function oceanGravity(field?: TerrainField) {
  switch (field?.config.biome) {
    case 'saturnia_spires': return pelagiaGravity;
    case 'orrery_lab': return 8.8;
    default: return STANDARD_GRAVITY;
  }
}

// Deep-water wave groups travel at half the phase velocity. Quiet intervals
// give a pilot a window to dive, or a trough to chase on the next set.
// Start 600 ms into the train. This sets a common launch phase
// for all four waves, so the two lessons meet the face and trough.
export const SWELL_EPOCH = .6;
export const WAVE_TIME_GLSL = `(uTime + ${SWELL_EPOCH})`;
const dominant = SWELLS[0];
export const groupVelocity = (gravity: number) => Math.sqrt(gravity * dominant.length / (2 * Math.PI)) * dominant.speed / 2;
const width = dominant.length * 7;
const phaseRate = 2 * Math.PI / width;
const offset = .16 * width;
export const packetGLSL = (gravity: number) => `smoothstep(-.35,.85,-cos(${phaseRate} * (dot(pos.xz,vec2(${dominant.dx},${dominant.dz})) - ${offset} - ${groupVelocity(gravity)}*${WAVE_TIME_GLSL})))`;

export function waveGroup(x: number, z: number, time: number, gravity = pelagiaGravity) {
  const groupSpeed = groupVelocity(gravity);
  const phase = phaseRate * (dominant.dx * x + dominant.dz * z - offset - groupSpeed * (time + SWELL_EPOCH));
  const w = clamp((.35 - Math.cos(phase)) / 1.2, 0, 1);
  return {
    amplitude: w*w*(3 - 2*w),
    rate: -6*w*(1 - w)*Math.sin(phase)*phaseRate*groupSpeed / 1.2,
  };
}

export const SWELL_GLSL = SWELLS.map(({ dx, dz, steep, length, speed }) => {
  const direction = dx ? `vec2(${dx},${dz})` : 'aFlowDir';
  const scale = dx ? 'waveScale' : 'waveScale * (.45 + .55 * aRiverMask)';
  return `addGerstner(pos.xz, ${direction}, ${steep}, ${length}.0, ${speed}, ${scale}, disp, tangent, binormal);`;
}).join('\n');

export function angularFrequency(w: typeof SWELLS[number], gravity = pelagiaGravity) {
  return Math.sqrt(gravity * (2 * Math.PI / w.length)) * w.speed;
}

/** A glassy seam shows the fast, ventilated current into Pelagia's vent.
 * Landlocked pools have surface texture, but no ocean swell. The outside
 * ring is coarser, so reduce amplitude before the sampling limit. */
export function swellScale(field: TerrainField, x: number, z: number, depth: number, river: number) {
  const biome = field.config.biome;
  if (biome !== 'saturnia_spires' && biome !== 'orrery_lab') return 0;
  const channel = biome === 'saturnia_spires'
    ? (1 - smoothstep(24, 85, Math.abs(x))) * smoothstep(-80, 20, z) * (1 - smoothstep(425, 520, z))
    : (1 - smoothstep(32, 120, Math.abs(x))) * smoothstep(620, 720, z) * (1 - smoothstep(1050, 1170, z));
  const far = smoothstep(1350, half, Math.max(Math.abs(x), Math.abs(z - TERRAIN_CENTER_Z)));
  return (1 - channel) * (1 - .68 * far) * (1 - smoothstep(.25, .75, river)) * smoothstep(7, 23, depth);
}

const axis = Array.from({length: WATER_SEGMENTS + 1}, (_, i) =>
  radialClusterCoord(2 * i / WATER_SEGMENTS - 1) * half);

function cell(v: number) {
  let lo = 0, hi = WATER_SEGMENTS;
  while (hi > lo + 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] > v) hi = mid;
    else lo = mid;
  }
  return lo;
}

export interface SwellSample {
  height: number;
  /** Interpolated shoreline mask from the displaced water triangle. */
  signedDepth?: number;
  normal: Vec3;
  velocity: Vec3;
}

interface Vertex { pos: Vec3; velocity: Vec3; depth: number }

/** Gerstner position and its material derivative. Preserve the horizontal
 * motion when projecting a hull onto the rendered triangles. */
export function waveVertex(field: TerrainField, x: number, z: number, time: number, outer = false, cachedScale?: number, cachedDepth?: number): Vertex {
  const level = field.waterHeightAt(x, z);
  const river = field.riverMaskAt(x, z);
  const depth = cachedDepth ?? Math.fround(level - field.heightAt(x, z));
  const scale = cachedScale ?? swellScale(field, x, z, depth, river);
  const pos = vec3(x, level, z), velocity = vec3();
  if (scale <= .005) return { pos, velocity, depth };
  const gravity = oceanGravity(field);
  const packet = waveGroup(x, z, time, gravity);
  if (packet.amplitude === 0) return { pos, velocity, depth };
  const follows = outer || river > .08;
  const dx = follows ? field.riverCenterX(z + 12) - field.riverCenterX(z - 12) : .72;
  const dz = follows ? 24 : .69;
  for (const wave of SWELLS) {
    let u = wave.dx || dx, v = wave.dz || dz;
    const norm = Math.hypot(u, v);
    u /= norm;
    v /= norm;
    const k = 2 * Math.PI / wave.length;
    const omega = angularFrequency(wave, gravity);
    const phase = k * (x * u + z * v) - omega * (time + SWELL_EPOCH);
    const a = scale * wave.steep / k * (wave.dx ? 1 : .45 + .55 * river);
    const s = a * Math.sin(phase), c = a * Math.cos(phase);
    const drift = packet.amplitude * omega * s + packet.rate * c;
    pos.x += u * c * packet.amplitude;
    pos.y += s * packet.amplitude;
    pos.z += v * c * packet.amplitude;
    velocity.x += u * drift;
    velocity.y += packet.rate * s - packet.amplitude * omega * c;
    velocity.z += v * drift;
  }
  return { pos, velocity, depth };
}

function triangle(x: number, z: number, a: Vertex, b: Vertex, c: Vertex): SwellSample | undefined {
  const ab = vSub(b.pos, a.pos), ac = vSub(c.pos, a.pos);
  const cross = vCross(ab, ac);
  if (cross.y < 1e-6) return;
  const u = ((z - a.pos.z) * ac.x - (x - a.pos.x) * ac.z) / cross.y;
  const v = ((x - a.pos.x) * ab.z - (z - a.pos.z) * ab.x) / cross.y;
  if (u < -1e-7 || v < -1e-7 || u + v > 1.0000001) return;
  const lerp = vLerp(a.velocity, b.velocity, u);
  const delta = vSub(c.velocity, a.velocity);
  return {
    height: a.pos.y + ab.y * u + ac.y * v,
    signedDepth: a.depth + (b.depth - a.depth) * u + (c.depth - a.depth) * v,
    normal: vNorm(cross),
    velocity: vec3(lerp.x + v * delta.x, lerp.y + v * delta.y, lerp.z + v * delta.z),
  };
}

// Several aerodynamic strips, the keel and the canopy can sample the same
// triangle in one tick. Reuse only identical vertex times, never a whole
// intersection. A region change replaces field.config and releases the cache.
interface ShorePoint {
  scale: number;
  time: number;
  vertex: Vertex;
}
const shore = new WeakMap<TerrainField['config'], Map<number, ShorePoint>>();
function point(field: TerrainField, i: number, j: number, time: number, row = 0) {
  const scale = 1 + row * spacing / half;
  const x = Math.fround(axis[i]) * scale;
  const z = TERRAIN_CENTER_Z + (Math.fround(axis[j] + TERRAIN_CENTER_Z) - TERRAIN_CENTER_Z) * scale;
  let map = shore.get(field.config);
  if (!map) shore.set(field.config, map = new Map());
  const key = (row * axis.length + j) * axis.length + i;
  const entry = map.get(key);
  if (entry) {
    if (entry.time !== time) {
      entry.time = time;
      entry.vertex = waveVertex(field, x, z, time, row > 0, entry.scale, entry.vertex.depth);
    }
    return entry.vertex;
  }
  if (map.size >= 128) map.clear();
  const depth = field.waterHeightAt(x,z) - field.heightAt(x,z);
  const coefficient = swellScale(field, x, z, depth, field.riverMaskAt(x,z));
  const vertex = waveVertex(field, x, z, time, row > 0, coefficient, Math.fround(depth));
  map.set(key, { scale: coefficient, time, vertex });
  return vertex;
}

/** Ocean coverage follows the rock itself, including flooded ledges.
 * Inland water retains the signed-depth clip. The full spectrum
 * cannot reach a point 6.5 m above mean sea level. The radar and hull
 * must agree even on a crest crossing a steep, partly flooded ledge. */
export function coastalSurface(field: TerrainField, x: number, z: number, time: number, bed: number, level: number) {
  if (level <= -900 || bed >= level + 6.5) return;
  const sea = surfaceAt(field, x, z, time);
  if (level - bed <= .05 && (sea.signedDepth ?? 0) < -.08 && field.riverMaskAt(x, z) >= .75) return;
  return sea;
}

/** Exact intersection with the displaced triangle, including the diagonal
 * and the outer expeditions grid. Maximum horizontal offset is 6.3 m,
 * smaller than one cell. Checking neighbours avoids an iterative inverse. */
export function surfaceAt(field: TerrainField, x: number, z: number, time: number): SwellSample {
  const local = z - TERRAIN_CENTER_Z;
  const radius = Math.max(Math.abs(x), Math.abs(local));
  const flat = { height: field.waterHeightAt(x, z), velocity: vec3(), normal: vec3(0, 1, 0) };
  if (field.config.maxRelief <= .001 ||
      (field.config.biome !== 'saturnia_spires' && field.config.biome !== 'orrery_lab')) return flat;
  if (radius <= half + 7) {
    const i = cell(x), j = cell(local);
    for (const dj of [0, -1, 1]) for (const di of [0, -1, 1]) {
      const u = i + di, v = j + dj;
      if (u < 0 || u >= WATER_SEGMENTS || v < 0 || v >= WATER_SEGMENTS) continue;
      const b = point(field, u + 1, v, time), c = point(field, u, v + 1, time);
      const hit = triangle(x, z, point(field, u, v, time), c, b)
        ?? triangle(x, z, b, c, point(field, u + 1, v + 1, time));
      if (hit) return hit;
    }
  }
  if (radius < half - 7) return flat;
  const row = clamp(Math.floor((radius - half) / spacing), 0, OUTER_ROWS - 1);
  for (const side of [0, 1, 2, 3]) {
    const end = side === 0 || side === 3 ? 0 : WATER_SEGMENTS;
    const edge = side % 2 ? x : local;
    if (Math.abs(edge - Math.sign(axis[end]) * radius) > 8) continue;
    const j = cell((side % 2 ? local : x) * half / radius);
    const rim = (i: number, r: number) => side % 2
      ? point(field, end, i, time, r) : point(field, i, end, time, r);
    for (let r = Math.max(row - 1, 0); r <= Math.min(OUTER_ROWS - 1, row + 1); r++) {
      for (let k = Math.max(j - 1, 0); k <= Math.min(j + 1, WATER_SEGMENTS - 1); k++) {
        const i = side < 2 ? k : k + 1, next = side < 2 ? k + 1 : k;
        const a = rim(i, r), b = rim(next, r + 1);
        const hit = triangle(x, z, rim(i, r + 1), a, b) ?? triangle(x, z, b, a, rim(next, r));
        if (hit) return hit;
      }
    }
  }
  return flat;
}
