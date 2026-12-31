/**
 * 4-slot analytical contact AO (zero-GC CPU updater + GLSL chunk) and
 * geometric vertex crevice AO baker outputting `aAO` / `color` compatible with
 * the extended `mergeStaticGeometries()` pipeline.
 *
 * Slot convention:
 * - 0: left boot
 * - 1: right boot
 * - 2: speeder / craft hull
 * - 3: secondary body (companion, prop, or parked vehicle)
 */

import * as THREE from 'three';
import { clamp, type Vec3 } from '../sim/math';

export const CONTACT_AO_SLOT_COUNT = 4;

/**
 * Two oriented soles and two spheres. The zero-length axis case also
 * supports spherical foot contacts from callers without a posed rig.
 */
export const CONTACT_AO_GLSL = /* glsl */ `
uniform vec4 uContactOccluders[4];
uniform float uContactFade[4];
uniform vec3 uBootAxis[2];

float aoEvalContactSphere(
  vec3 worldPos,
  vec3 worldNormal,
  vec4 occ,
  float fade
) {
  float r = occ.w;
  if (r <= 1e-4 || fade <= 1e-4) {
    return 0.0;
  }
  vec3 toOcc = occ.xyz - worldPos;
  float distSq = dot(toOcc, toOcc);
  float reach = max(r * 4.5, r * 1.16);
  if (distSq >= reach * reach) return 0.0;
  float invDist = inversesqrt(max(distSq, 1e-6));
  float dist = distSq * invDist;
  float reachFade = 1.0 - smoothstep(r * 1.15, reach, dist);
  if (reachFade <= 1e-4) {
    return 0.0;
  }
  float nLenSq = dot(worldNormal, worldNormal);
  vec3 n = nLenSq > 1e-8 ? worldNormal * inversesqrt(nLenSq) : vec3(0.0, 1.0, 0.0);
  // Slight floor bias keeps resting sole/hull spheres grounded without darkening from below
  float horizon = clamp((dot(n, toOcc) + 0.20 * r) * invDist, 0.0, 1.0);
  float rSq = r * r;
  float solidAngle = clamp(rSq / max(distSq, rSq * 0.65), 0.0, 1.0);
  return clamp(solidAngle * horizon * reachFade * clamp(fade, 0.0, 1.0), 0.0, 0.92);
}

float aoEvalContactOccluders(vec3 worldPos, vec3 worldNormal, out float soleVis) {
  soleVis = 1.0;
  for (int i = 0; i < 2; i++) {
    if (uContactFade[i] <= 1e-4) continue;
    vec4 boot = uContactOccluders[i];
    vec3 rel = worldPos - boot.xyz;
    // Reject distant fragments before projecting onto the heel-to-ball
    // segment. Occlusion ends at the receiver, including ledges and slopes.
    float reach = 5.0 * boot.w + 0.09;
    if (dot(rel, rel) >= reach * reach) continue;
    vec3 axis = uBootAxis[i];
    float along = clamp(dot(rel, axis) / max(dot(axis, axis), 1e-6), -1.0, 1.0);
    boot.xyz += axis * along;
    boot.w *= 1.0 + 0.07 * along;
    soleVis *= 1.0 - aoEvalContactSphere(worldPos, worldNormal, boot, uContactFade[i]);
  }
  float vis = soleVis;
  for (int i = 2; i < 4; i++) {
    vis *= 1.0 - aoEvalContactSphere(worldPos, worldNormal, uContactOccluders[i], uContactFade[i]);
  }
  return clamp(vis, 0.12, 1.0);
}

float aoEvalContactOccluders(vec3 worldPos, vec3 worldNormal) {
  float soleVis;
  return aoEvalContactOccluders(worldPos, worldNormal, soleVis);
}

float aoCombineCreviceAndContact(
  float creviceAO,
  float contactAO,
  float creviceStrength
) {
  float c = mix(1.0, clamp(creviceAO, 0.0, 1.0), clamp(creviceStrength, 0.0, 1.0));
  return clamp(c * clamp(contactAO, 0.0, 1.0), 0.0, 1.0);
}
`;

export interface ContactOccluderEntry {
  x: number;
  y: number;
  z: number;
  radius: number;
  fade?: number;
  /** World-space half segment from the centre of a sole towards the ball. */
  bootAxis?: Vec3;
}

export interface ContactOccludersInput {
  leftBoot?: ContactOccluderEntry | null;
  rightBoot?: ContactOccluderEntry | null;
  craftHull?: ContactOccluderEntry | null;
  secondaryBody?: ContactOccluderEntry | null;
}

export interface ContactAOUniforms {
  uContactOccluders: {
    value: [THREE.Vector4, THREE.Vector4, THREE.Vector4, THREE.Vector4];
  };
  uContactFade: {
    value: Float32Array;
  };
  uBootAxis: { value: Float32Array };
}

/**
 * Allocate the reusable 4-slot contact-AO uniform bag once during material setup.
 */
export function createContactAOUniforms(): ContactAOUniforms {
  return {
    uContactOccluders: {
      value: [
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
      ],
    },
    uContactFade: {
      value: new Float32Array(CONTACT_AO_SLOT_COUNT),
    },
    uBootAxis: { value: new Float32Array(6) },
  };
}

function writeOccluderSlot(
  uniforms: ContactAOUniforms,
  slot: number,
  entry: ContactOccluderEntry | null | undefined
): void {
  const vec = uniforms.uContactOccluders.value[slot];
  const fades = uniforms.uContactFade.value;
  if (slot < 2) {
    const axis = entry?.bootAxis;
    const values = uniforms.uBootAxis.value;
    const i = slot * 3;
    if (axis && Number.isFinite(axis.x) && Number.isFinite(axis.y) && Number.isFinite(axis.z)) {
      values[i] = axis.x;
      values[i + 1] = axis.y;
      values[i + 2] = axis.z;
    } else {
      values[i] = values[i + 1] = values[i + 2] = 0;
    }
  }
  if (!entry) {
    vec.set(0, 0, 0, 0);
    fades[slot] = 0;
    return;
  }
  const { x, y, z, radius } = entry;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    !Number.isFinite(radius) ||
    radius <= 0
  ) {
    vec.set(0, 0, 0, 0);
    fades[slot] = 0;
    return;
  }
  const rawFade = entry.fade === undefined ? 1 : entry.fade;
  const fade = Number.isFinite(rawFade) ? clamp(rawFade, 0, 1) : 0;
  vec.set(x, y, z, radius);
  fades[slot] = fade;
}

/**
 * Zero-GC per-frame updater filling all 4 analytical contact-AO slots:
 * 0 = left boot, 1 = right boot, 2 = speeder/craft hull, 3 = secondary body.
 */
export function updateContactOccluders(
  uniforms: ContactAOUniforms,
  input: ContactOccludersInput
): ContactAOUniforms {
  writeOccluderSlot(uniforms, 0, input.leftBoot);
  writeOccluderSlot(uniforms, 1, input.rightBoot);
  writeOccluderSlot(uniforms, 2, input.craftHull);
  writeOccluderSlot(uniforms, 3, input.secondaryBody);
  return uniforms;
}

/**
 * Zero-GC updater for a single contact-AO slot (0..3). Out-of-range indices are ignored.
 */
export function setContactOccluderSlot(
  uniforms: ContactAOUniforms,
  slot: number,
  x: number,
  y: number,
  z: number,
  radius: number,
  fade = 1
): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= CONTACT_AO_SLOT_COUNT) {
    return;
  }
  if (slot < 2) uniforms.uBootAxis.value.fill(0, slot * 3, slot * 3 + 3);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    !Number.isFinite(radius) ||
    radius <= 0
  ) {
    uniforms.uContactOccluders.value[slot].set(0, 0, 0, 0);
    uniforms.uContactFade.value[slot] = 0;
    return;
  }
  uniforms.uContactOccluders.value[slot].set(x, y, z, radius);
  uniforms.uContactFade.value[slot] = Number.isFinite(fade) ? clamp(fade, 0, 1) : 0;
}

export interface BakeCreviceAOOptions {
  /** Write scalar float `aAO` vertex attribute (default `true`). */
  writeAAO?: boolean;
  /** Write RGB `color` vertex attribute (default `true`). */
  writeColor?: boolean;
  /** Multiply AO into any existing `color` attribute instead of overwriting (default `true`). */
  multiplyExistingColor?: boolean;
  /** Ground-skirt base darkening weight `[0, 1]` (default `0.30`). */
  baseWeight?: number;
  /** Fraction of bounding-box height covered by base darkening (default `0.28`). */
  baseBand?: number;
  /** Floor preventing pitch-black crevices (default `0.22`). */
  minAO?: number;
  /** Spatial weld epsilon for associating split flat-shaded corners (default `1e-4`). */
  weldEpsilon?: number;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  const span = Math.max(hi - lo, 1e-6);
  const t = clamp((x - lo) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Bake static geometric crevice + base-contact ambient occlusion onto a
 * `BufferGeometry` in O(V + T) time. Outputs `aAO` (float scalar) and `color`
 * (RGB) attributes compatible with the extended `mergeStaticGeometries()`
 * pipeline. Mutates `geo` attributes in place and returns `geo`.
 *
 * Uses spatially welded smooth normals so both indexed and non-indexed
 * geometries darken concave inner seams/valleys without blackening convex corners.
 */
export function bakeVertexCreviceAO(
  geo: THREE.BufferGeometry,
  strength = 0.65,
  options: BakeCreviceAOOptions = {}
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos || pos.itemSize < 3 || pos.count === 0) {
    if (options.writeAAO !== false) {
      geo.setAttribute('aAO', new THREE.BufferAttribute(new Float32Array(0), 1));
    }
    if (options.writeColor !== false && !geo.getAttribute('color')) {
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(0), 3));
    }
    return geo;
  }

  const writeAAO = options.writeAAO !== false;
  const writeColor = options.writeColor !== false;
  const multiplyExistingColor = options.multiplyExistingColor !== false;
  const clampedStrength = Number.isFinite(strength) ? clamp(strength, 0, 1) : 0;
  const baseWeight = Number.isFinite(options.baseWeight ?? 0.30)
    ? clamp(options.baseWeight ?? 0.30, 0, 1)
    : 0.30;
  const baseBand = Number.isFinite(options.baseBand ?? 0.28)
    ? clamp(options.baseBand ?? 0.28, 0.02, 1)
    : 0.28;
  const minAO = Number.isFinite(options.minAO ?? 0.22)
    ? clamp(options.minAO ?? 0.22, 0.05, 1)
    : 0.22;
  const weldEps = Number.isFinite(options.weldEpsilon ?? 1e-4) && (options.weldEpsilon ?? 1e-4) > 0
    ? (options.weldEpsilon ?? 1e-4)
    : 1e-4;
  const invWeld = 1 / weldEps;

  const vertCount = pos.count;
  const aoOut = new Float32Array(vertCount);

  if (clampedStrength <= 0) {
    aoOut.fill(1);
    if (writeAAO) {
      geo.setAttribute('aAO', new THREE.BufferAttribute(aoOut, 1));
    }
    if (writeColor) {
      const existing = geo.getAttribute('color');
      if (!existing || !multiplyExistingColor) {
        const colors = new Float32Array(vertCount * 3);
        colors.fill(1);
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      }
    }
    return geo;
  }

  // Pass 1: spatially weld vertices and track bounding-box Y span.
  const weldKeyToId = new Map<string, number>();
  const vertToWeld = new Int32Array(vertCount);
  let weldCount = 0;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < vertCount; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      vertToWeld[i] = -1;
      continue;
    }
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const qx = Math.round(x * invWeld);
    const qy = Math.round(y * invWeld);
    const qz = Math.round(z * invWeld);
    const key = `${qx},${qy},${qz}`;
    let wid = weldKeyToId.get(key);
    if (wid === undefined) {
      wid = weldCount++;
      weldKeyToId.set(key, wid);
    }
    vertToWeld[i] = wid;
  }

  if (weldCount === 0 || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    aoOut.fill(1);
    if (writeAAO) {
      geo.setAttribute('aAO', new THREE.BufferAttribute(aoOut, 1));
    }
    if (writeColor) {
      const colors = new Float32Array(vertCount * 3);
      colors.fill(1);
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    return geo;
  }

  // Pass 2: accumulate area-weighted smooth normals per welded vertex.
  const smoothNx = new Float64Array(weldCount);
  const smoothNy = new Float64Array(weldCount);
  const smoothNz = new Float64Array(weldCount);

  const index = geo.index;
  const triCount = Math.floor((index ? index.count : vertCount) / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) {
      continue;
    }
    const w0 = vertToWeld[i0];
    const w1 = vertToWeld[i1];
    const w2 = vertToWeld[i2];
    if (w0 < 0 || w1 < 0 || w2 < 0) continue;

    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
    const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const fnx = uy * vz - uz * vy;
    const fny = uz * vx - ux * vz;
    const fnz = ux * vy - uy * vx;

    smoothNx[w0] += fnx; smoothNy[w0] += fny; smoothNz[w0] += fnz;
    smoothNx[w1] += fnx; smoothNy[w1] += fny; smoothNz[w1] += fnz;
    smoothNx[w2] += fnx; smoothNy[w2] += fny; smoothNz[w2] += fnz;
  }

  for (let w = 0; w < weldCount; w++) {
    const nx = smoothNx[w];
    const ny = smoothNy[w];
    const nz = smoothNz[w];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      smoothNx[w] = nx / len;
      smoothNy[w] = ny / len;
      smoothNz[w] = nz / len;
    } else {
      smoothNx[w] = 0;
      smoothNy[w] = 1;
      smoothNz[w] = 0;
    }
  }

  // Pass 3: accumulate neighbor-edge concavity at each welded vertex.
  // Positive dot(normalize(neighbor - vertex), smoothNormal) means neighbors rise
  // in front of the local tangent plane (concave crease / pocket / valley).
  const concSum = new Float64Array(weldCount);
  const concWeight = new Float64Array(weldCount);

  const accumulatePair = (wa: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void => {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-8) return;
    const proj = (dx * smoothNx[wa] + dy * smoothNy[wa] + dz * smoothNz[wa]) / len;
    if (proj > 0) {
      concSum[wa] += proj;
    }
    concWeight[wa] += 1;
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) {
      continue;
    }
    const w0 = vertToWeld[i0];
    const w1 = vertToWeld[i1];
    const w2 = vertToWeld[i2];
    if (w0 < 0 || w1 < 0 || w2 < 0) continue;

    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
    const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);

    accumulatePair(w0, ax, ay, az, bx, by, bz);
    accumulatePair(w0, ax, ay, az, cx, cy, cz);
    accumulatePair(w1, bx, by, bz, ax, ay, az);
    accumulatePair(w1, bx, by, bz, cx, cy, cz);
    accumulatePair(w2, cx, cy, cz, ax, ay, az);
    accumulatePair(w2, cx, cy, cz, bx, by, bz);
  }

  // Pass 4: evaluate final clamped AO per vertex (concavity + base contact + underside).
  const normAttr = geo.getAttribute('normal');
  const hasNorm = Boolean(normAttr && normAttr.itemSize >= 3 && normAttr.count >= vertCount);
  const height = maxY - minY;
  const heightSafe = height > 1e-4 ? height : 0;

  for (let i = 0; i < vertCount; i++) {
    const wid = vertToWeld[i];
    if (wid < 0) {
      aoOut[i] = 1;
      continue;
    }
    const conc = concWeight[wid] > 0 ? clamp((concSum[wid] / concWeight[wid]) * 2.1, 0, 1) : 0;
    const ny = hasNorm && Number.isFinite(normAttr.getY(i)) ? normAttr.getY(i) : smoothNy[wid];
    const underside = clamp((-ny - 0.1) * 0.55, 0, 0.45);
    const tY = heightSafe > 0 ? (pos.getY(i) - minY) / heightSafe : 1;
    const baseOcc = heightSafe > 0 ? (1 - smoothstep01(0, baseBand, tY)) : 0;
    const occ = clamp(conc * 0.85 + underside * 0.45 + baseOcc * baseWeight, 0, 1);
    aoOut[i] = clamp(1 - occ * clampedStrength, minAO, 1);
  }

  if (writeAAO) {
    geo.setAttribute('aAO', new THREE.BufferAttribute(aoOut, 1));
  }

  if (writeColor) {
    const existing = geo.getAttribute('color');
    const useExisting = Boolean(
      multiplyExistingColor && existing && existing.itemSize >= 3 && existing.count >= vertCount
    );
    const colors = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      const ao = aoOut[i];
      const base = i * 3;
      if (useExisting) {
        const er = Number.isFinite(existing.getX(i)) ? existing.getX(i) : 1;
        const eg = Number.isFinite(existing.getY(i)) ? existing.getY(i) : 1;
        const eb = Number.isFinite(existing.getZ(i)) ? existing.getZ(i) : 1;
        colors[base] = clamp(er * ao, 0, 1);
        colors[base + 1] = clamp(eg * ao, 0, 1);
        colors[base + 2] = clamp(eb * ao, 0, 1);
      } else {
        colors[base] = ao;
        colors[base + 1] = ao;
        colors[base + 2] = ao;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  return geo;
}
