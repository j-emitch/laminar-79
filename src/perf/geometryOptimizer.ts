import * as THREE from 'three';

/**
 * Drawable and triangle counters returned by {@link countSceneDrawables}.
 */
export interface SceneDrawableCounts {
  meshes: number;
  instancedMeshes: number;
  triangles: number;
}

/**
 * World-space center point used by {@link DistanceCullRegistry}.
 */
export interface CullCenter {
  x: number;
  y: number;
  z: number;
}

const QUANTIZE_SCALE = 100; // 1 cm quantization maximizes reuse without collapsing distinct trims
const MIN_POSITIVE_DIM = 0.01;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function quantizeNonNegative(value: number): number {
  const clean = Math.max(0, finiteOr(value, 0));
  const rounded = Math.round(clean * QUANTIZE_SCALE) / QUANTIZE_SCALE;
  return rounded === 0 ? 0 : rounded;
}

function quantizePositive(value: number): number {
  const clean = Math.max(MIN_POSITIVE_DIM, finiteOr(value, 1));
  const rounded = Math.round(clean * QUANTIZE_SCALE) / QUANTIZE_SCALE;
  return rounded < MIN_POSITIVE_DIM ? MIN_POSITIVE_DIM : rounded;
}

function quantizeSegments(segs: number): number {
  return Math.max(3, Math.round(finiteOr(segs, 8)));
}

function readAttrScalar(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  index: number
): number {
  return attr.getX(index);
}

type AttrLike = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/**
 * Lightweight zero-dependency static geometry merger.
 * Safely merges indexed and non-indexed geometries into a single non-indexed
 * BufferGeometry containing `position`, and (when present on any input)
 * `normal`, `uv`, `color` (RGB/RGBA, default fill `1.0`), `aAO` (scalar float,
 * default fill `1.0`), `aCueState` (scalar or vec2-4, default fill `0.0`), and
 * `tangent` (vec4, default fill `(1, 0, 0, 1)`). Drops triangles with
 * non-finite vertex positions and returns a clean empty BufferGeometry if no
 * valid triangles remain. Never mutates or disposes the input geometries.
 */
export function mergeStaticGeometries(
  geometries: readonly THREE.BufferGeometry[]
): THREE.BufferGeometry {
  const merged = new THREE.BufferGeometry();
  const validGeos: Array<{
    pos: AttrLike;
    norm: AttrLike | null;
    uv: AttrLike | null;
    color: AttrLike | null;
    ao: AttrLike | null;
    cue: AttrLike | null;
    tangent: AttrLike | null;
    index: THREE.BufferAttribute | null;
    triCount: number;
  }> = [];

  let hasAnyNormal = false;
  let hasAnyUv = false;
  let hasAnyColor = false;
  let colorSize = 3;
  let hasAnyAO = false;
  let hasAnyCueState = false;
  let cueStateSize = 1;
  let hasAnyTangent = false;
  let validTriTotal = 0;

  for (let g = 0; g < geometries.length; g++) {
    const geo = geometries[g];
    if (!geo) continue;
    const pos = geo.getAttribute('position');
    if (!pos || pos.itemSize < 3 || pos.count < 3) continue;

    const index = geo.index;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    if (triCount <= 0) continue;

    const normAttr = geo.getAttribute('normal');
    const norm = normAttr && normAttr.itemSize >= 3 && normAttr.count >= pos.count ? normAttr : null;
    const uvAttr = geo.getAttribute('uv');
    const uv = uvAttr && uvAttr.itemSize >= 2 && uvAttr.count >= pos.count ? uvAttr : null;
    const colorAttr = geo.getAttribute('color');
    const color =
      colorAttr && colorAttr.itemSize >= 3 && colorAttr.count >= pos.count ? colorAttr : null;
    const aoAttr = geo.getAttribute('aAO');
    const ao = aoAttr && aoAttr.itemSize >= 1 && aoAttr.count >= pos.count ? aoAttr : null;
    const cueAttr = geo.getAttribute('aCueState');
    const cue = cueAttr && cueAttr.itemSize >= 1 && cueAttr.count >= pos.count ? cueAttr : null;
    const tangentAttr = geo.getAttribute('tangent');
    const tangent =
      tangentAttr && tangentAttr.itemSize >= 4 && tangentAttr.count >= pos.count
        ? tangentAttr
        : null;

    if (norm) hasAnyNormal = true;
    if (uv) hasAnyUv = true;

    let geoValidTris = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? readAttrScalar(index, t * 3) : t * 3;
      const i1 = index ? readAttrScalar(index, t * 3 + 1) : t * 3 + 1;
      const i2 = index ? readAttrScalar(index, t * 3 + 2) : t * 3 + 2;
      if (
        i0 < 0 || i1 < 0 || i2 < 0 ||
        i0 >= pos.count || i1 >= pos.count || i2 >= pos.count
      ) {
        continue;
      }
      const ax = pos.getX(i0);
      const ay = pos.getY(i0);
      const az = pos.getZ(i0);
      const bx = pos.getX(i1);
      const by = pos.getY(i1);
      const bz = pos.getZ(i1);
      const cx = pos.getX(i2);
      const cy = pos.getY(i2);
      const cz = pos.getZ(i2);
      if (
        !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
        !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
        !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
      ) {
        continue;
      }
      geoValidTris++;
    }

    if (geoValidTris > 0) {
      // Only let optional attributes on surviving geometries enable extra output buffers.
      if (color) {
        hasAnyColor = true;
        if (color.itemSize >= 4) colorSize = 4;
      }
      if (ao) hasAnyAO = true;
      if (cue) {
        hasAnyCueState = true;
        const clampedCueSize = Math.min(4, cue.itemSize);
        if (clampedCueSize > cueStateSize) cueStateSize = clampedCueSize;
      }
      if (tangent) hasAnyTangent = true;

      validGeos.push({ pos, norm, uv, color, ao, cue, tangent, index, triCount });
      validTriTotal += geoValidTris;
    }
  }

  if (validTriTotal === 0) {
    merged.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(0), 2));
    return merged;
  }

  const outVerts = validTriTotal * 3;
  const outPos = new Float32Array(outVerts * 3);
  const outNorm = hasAnyNormal ? new Float32Array(outVerts * 3) : null;
  const outUv = hasAnyUv ? new Float32Array(outVerts * 2) : null;
  const outColor = hasAnyColor ? new Float32Array(outVerts * colorSize) : null;
  const outAO = hasAnyAO ? new Float32Array(outVerts) : null;
  const outCueState = hasAnyCueState ? new Float32Array(outVerts * cueStateSize) : null;
  const outTangent = hasAnyTangent ? new Float32Array(outVerts * 4) : null;

  let vCursor = 0;

  for (let g = 0; g < validGeos.length; g++) {
    const { pos, norm, uv, color, ao, cue, tangent, index, triCount } = validGeos[g];
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? readAttrScalar(index, t * 3) : t * 3;
      const i1 = index ? readAttrScalar(index, t * 3 + 1) : t * 3 + 1;
      const i2 = index ? readAttrScalar(index, t * 3 + 2) : t * 3 + 2;
      if (
        i0 < 0 || i1 < 0 || i2 < 0 ||
        i0 >= pos.count || i1 >= pos.count || i2 >= pos.count
      ) {
        continue;
      }

      const ax = pos.getX(i0);
      const ay = pos.getY(i0);
      const az = pos.getZ(i0);
      const bx = pos.getX(i1);
      const by = pos.getY(i1);
      const bz = pos.getZ(i1);
      const cx = pos.getX(i2);
      const cy = pos.getY(i2);
      const cz = pos.getZ(i2);
      if (
        !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
        !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
        !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
      ) {
        continue;
      }

      const pBase = vCursor * 3;
      outPos[pBase] = ax;
      outPos[pBase + 1] = ay;
      outPos[pBase + 2] = az;
      outPos[pBase + 3] = bx;
      outPos[pBase + 4] = by;
      outPos[pBase + 5] = bz;
      outPos[pBase + 6] = cx;
      outPos[pBase + 7] = cy;
      outPos[pBase + 8] = cz;

      if (outNorm) {
        if (norm) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const nx = norm.getX(idx);
            const ny = norm.getY(idx);
            const nz = norm.getZ(idx);
            const dst = pBase + k * 3;
            if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
              outNorm[dst] = nx;
              outNorm[dst + 1] = ny;
              outNorm[dst + 2] = nz;
            } else {
              outNorm[dst] = 0;
              outNorm[dst + 1] = 1;
              outNorm[dst + 2] = 0;
            }
          }
        } else {
          // Flat face normal fallback when another geometry in the batch carries normals.
          const ux = bx - ax;
          const uy = by - ay;
          const uz = bz - az;
          const vx = cx - ax;
          const vy = cy - ay;
          const vz = cz - az;
          let fnx = uy * vz - uz * vy;
          let fny = uz * vx - ux * vz;
          let fnz = ux * vy - uy * vx;
          const len = Math.hypot(fnx, fny, fnz);
          if (Number.isFinite(len) && len > 1e-8) {
            fnx /= len;
            fny /= len;
            fnz /= len;
          } else {
            fnx = 0;
            fny = 1;
            fnz = 0;
          }
          for (let k = 0; k < 3; k++) {
            const dst = pBase + k * 3;
            outNorm[dst] = fnx;
            outNorm[dst + 1] = fny;
            outNorm[dst + 2] = fnz;
          }
        }
      }

      if (outUv) {
        const uBase = vCursor * 2;
        if (uv) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const u = uv.getX(idx);
            const v = uv.getY(idx);
            const dst = uBase + k * 2;
            outUv[dst] = Number.isFinite(u) ? u : 0;
            outUv[dst + 1] = Number.isFinite(v) ? v : 0;
          }
        }
        // Else leave pre-zeroed Float32Array values as (0, 0).
      }

      if (outColor) {
        const cBase = vCursor * colorSize;
        if (color) {
          const hasAlpha = color.itemSize >= 4;
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const dst = cBase + k * colorSize;
            const r = color.getX(idx);
            const gVal = color.getY(idx);
            const b = color.getZ(idx);
            outColor[dst] = Number.isFinite(r) ? r : 1;
            outColor[dst + 1] = Number.isFinite(gVal) ? gVal : 1;
            outColor[dst + 2] = Number.isFinite(b) ? b : 1;
            if (colorSize === 4) {
              const a = hasAlpha ? color.getW(idx) : 1;
              outColor[dst + 3] = Number.isFinite(a) ? a : 1;
            }
          }
        } else {
          // Neutral unoccluded white fallback when another geometry carries vertex colors / crevice AO.
          const end = cBase + 3 * colorSize;
          for (let dst = cBase; dst < end; dst++) {
            outColor[dst] = 1;
          }
        }
      }

      if (outAO) {
        if (ao) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const v = ao.getX(idx);
            outAO[vCursor + k] = Number.isFinite(v) ? v : 1;
          }
        } else {
          // Unoccluded scalar crevice AO fallback.
          outAO[vCursor] = 1;
          outAO[vCursor + 1] = 1;
          outAO[vCursor + 2] = 1;
        }
      }

      if (outCueState) {
        if (cue) {
          const srcSize = cue.itemSize;
          const qBase = vCursor * cueStateSize;
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const dst = qBase + k * cueStateSize;
            const x = cue.getX(idx);
            outCueState[dst] = Number.isFinite(x) ? x : 0;
            if (cueStateSize >= 2 && srcSize >= 2) {
              const y = cue.getY(idx);
              outCueState[dst + 1] = Number.isFinite(y) ? y : 0;
            }
            if (cueStateSize >= 3 && srcSize >= 3) {
              const z = cue.getZ(idx);
              outCueState[dst + 2] = Number.isFinite(z) ? z : 0;
            }
            if (cueStateSize >= 4 && srcSize >= 4) {
              const w = cue.getW(idx);
              outCueState[dst + 3] = Number.isFinite(w) ? w : 0;
            }
          }
        }
        // Else leave pre-zeroed Float32Array values as 0.0 (inactive cue state).
      }

      if (outTangent) {
        const tBase = vCursor * 4;
        if (tangent) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const dst = tBase + k * 4;
            const tx = tangent.getX(idx);
            const ty = tangent.getY(idx);
            const tz = tangent.getZ(idx);
            const tw = tangent.getW(idx);
            if (
              Number.isFinite(tx) &&
              Number.isFinite(ty) &&
              Number.isFinite(tz) &&
              Number.isFinite(tw)
            ) {
              outTangent[dst] = tx;
              outTangent[dst + 1] = ty;
              outTangent[dst + 2] = tz;
              outTangent[dst + 3] = tw;
            } else {
              outTangent[dst] = 1;
              outTangent[dst + 1] = 0;
              outTangent[dst + 2] = 0;
              outTangent[dst + 3] = 1;
            }
          }
        } else {
          // Unit-length right-handed tangent fallback avoids NaN from normalize(vec3(0)).
          for (let k = 0; k < 3; k++) {
            const dst = tBase + k * 4;
            outTangent[dst] = 1;
            outTangent[dst + 1] = 0;
            outTangent[dst + 2] = 0;
            outTangent[dst + 3] = 1;
          }
        }
      }

      vCursor += 3;
    }
  }

  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  if (outNorm) {
    merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  }
  if (outUv) {
    merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  }
  if (outColor) {
    merged.setAttribute('color', new THREE.BufferAttribute(outColor, colorSize));
  }
  if (outAO) {
    merged.setAttribute('aAO', new THREE.BufferAttribute(outAO, 1));
  }
  if (outCueState) {
    merged.setAttribute('aCueState', new THREE.BufferAttribute(outCueState, cueStateSize));
  }
  if (outTangent) {
    merged.setAttribute('tangent', new THREE.BufferAttribute(outTangent, 4));
  }
  merged.computeBoundingSphere();
  return merged;
}

const cylinderCache = new Map<string, THREE.CylinderGeometry>();
const boxCache = new Map<string, THREE.BoxGeometry>();
const coneCache = new Map<string, THREE.ConeGeometry>();
const sharedPrimitiveSet = new Set<THREE.BufferGeometry>();

/**
 * Return a cached CylinderGeometry keyed by quantized dimensions to maximize
 * buffer reuse across landmarks. Callers MUST NOT dispose cached geometries
 * individually; call {@link disposeSharedPrimitiveCache} on full teardown.
 */
export function getSharedCylinder(
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  openEnded = false
): THREE.CylinderGeometry {
  const qt = quantizeNonNegative(rTop);
  const qb = quantizeNonNegative(rBot);
  const qh = quantizePositive(h);
  const qs = quantizeSegments(segs);
  const oe = openEnded ? 1 : 0;
  const key = `cyl:${qt}:${qb}:${qh}:${qs}:${oe}`;
  const existing = cylinderCache.get(key);
  if (existing) return existing;
  const geo = new THREE.CylinderGeometry(qt, qb, qh, qs, 1, openEnded);
  cylinderCache.set(key, geo);
  sharedPrimitiveSet.add(geo);
  return geo;
}

/**
 * Return a cached BoxGeometry keyed by quantized dimensions to maximize
 * buffer reuse across landmarks. Callers MUST NOT dispose cached geometries
 * individually; call {@link disposeSharedPrimitiveCache} on full teardown.
 */
export function getSharedBox(w: number, h: number, d: number): THREE.BoxGeometry {
  const qw = quantizePositive(w);
  const qh = quantizePositive(h);
  const qd = quantizePositive(d);
  const key = `box:${qw}:${qh}:${qd}`;
  const existing = boxCache.get(key);
  if (existing) return existing;
  const geo = new THREE.BoxGeometry(qw, qh, qd);
  boxCache.set(key, geo);
  sharedPrimitiveSet.add(geo);
  return geo;
}

/**
 * Return a cached ConeGeometry keyed by quantized dimensions to maximize
 * buffer reuse across landmarks. Callers MUST NOT dispose cached geometries
 * individually; call {@link disposeSharedPrimitiveCache} on full teardown.
 */
export function getSharedCone(
  r: number,
  h: number,
  segs: number,
  openEnded = false
): THREE.ConeGeometry {
  const qr = quantizeNonNegative(r);
  const qh = quantizePositive(h);
  const qs = quantizeSegments(segs);
  const oe = openEnded ? 1 : 0;
  const key = `cone:${qr}:${qh}:${qs}:${oe}`;
  const existing = coneCache.get(key);
  if (existing) return existing;
  const geo = new THREE.ConeGeometry(qr, qh, qs, 1, openEnded);
  coneCache.set(key, geo);
  sharedPrimitiveSet.add(geo);
  return geo;
}

/**
 * Dispose all geometries held in the shared primitive caches and clear every entry.
 */
export function disposeSharedPrimitiveCache(): void {
  for (const geo of cylinderCache.values()) {
    geo.dispose();
  }
  cylinderCache.clear();
  for (const geo of boxCache.values()) {
    geo.dispose();
  }
  boxCache.clear();
  for (const geo of coneCache.values()) {
    geo.dispose();
  }
  coneCache.clear();
  sharedPrimitiveSet.clear();
}

/**
 * Allocation-free squared-distance visibility culler for fine sub-details
 * (beacon diffraction crosses, small basalt prisms, ice shard clusters, talus).
 */
export class DistanceCullRegistry {
  private readonly objects: THREE.Object3D[] = [];
  private readonly centersX: number[] = [];
  private readonly centersY: number[] = [];
  private readonly centersZ: number[] = [];
  private readonly hasExplicitCenter: boolean[] = [];
  private readonly maxDistSq: number[] = [];
  private readonly indexByObject = new Map<THREE.Object3D, number>();

  /**
   * Register (or update) an Object3D to remain visible only while within `maxDistM`
   * of the camera. Pass an explicit world-space `center` for child objects inside
   * transformed landmark groups.
   */
  public register(obj: THREE.Object3D, maxDistM: number, center?: CullCenter): void {
    const safeDist = Number.isFinite(maxDistM) && maxDistM > 0 ? maxDistM : 0;
    const distSq = safeDist * safeDist;
    const explicit =
      center !== undefined &&
      Number.isFinite(center.x) &&
      Number.isFinite(center.y) &&
      Number.isFinite(center.z);
    const cx = explicit ? center.x : 0;
    const cy = explicit ? center.y : 0;
    const cz = explicit ? center.z : 0;

    const existingIdx = this.indexByObject.get(obj);
    if (existingIdx !== undefined) {
      this.centersX[existingIdx] = cx;
      this.centersY[existingIdx] = cy;
      this.centersZ[existingIdx] = cz;
      this.hasExplicitCenter[existingIdx] = explicit;
      this.maxDistSq[existingIdx] = distSq;
      return;
    }

    const idx = this.objects.length;
    this.objects.push(obj);
    this.centersX.push(cx);
    this.centersY.push(cy);
    this.centersZ.push(cz);
    this.hasExplicitCenter.push(explicit);
    this.maxDistSq.push(distSq);
    this.indexByObject.set(obj, idx);
  }

  /**
   * Update visibility flags for every registered object using squared distance.
   * Performs zero heap allocations.
   */
  public update(camX: number, camY: number, camZ: number): void {
    if (!Number.isFinite(camX) || !Number.isFinite(camY) || !Number.isFinite(camZ)) {
      return;
    }
    const objs = this.objects;
    const len = objs.length;
    for (let i = 0; i < len; i++) {
      const obj = objs[i];
      const cx = this.hasExplicitCenter[i] ? this.centersX[i] : obj.position.x;
      const cy = this.hasExplicitCenter[i] ? this.centersY[i] : obj.position.y;
      const cz = this.hasExplicitCenter[i] ? this.centersZ[i] : obj.position.z;
      const dx = cx - camX;
      const dy = cy - camY;
      const dz = cz - camZ;
      const visible = dx * dx + dy * dy + dz * dz <= this.maxDistSq[i];
      if (obj.visible !== visible) {
        obj.visible = visible;
      }
    }
  }

  /**
   * Remove all registered entries.
   */
  public clear(): void {
    this.objects.length = 0;
    this.centersX.length = 0;
    this.centersY.length = 0;
    this.centersZ.length = 0;
    this.hasExplicitCenter.length = 0;
    this.maxDistSq.length = 0;
    this.indexByObject.clear();
  }

  /**
   * Number of registered cullable objects.
   */
  public count(): number {
    return this.objects.length;
  }
}

/**
 * Count regular Mesh drawables, InstancedMesh drawables, and total rendered
 * triangles under `root` for performance verification.
 */
export function countSceneDrawables(
  root: THREE.Object3D,
  visibleOnly = false
): SceneDrawableCounts {
  let meshes = 0;
  let instancedMeshes = 0;
  let triangles = 0;

  const visit = (obj: THREE.Object3D): void => {
    const asInst = obj as THREE.InstancedMesh;
    if (asInst.isInstancedMesh) {
      instancedMeshes++;
      const geo = asInst.geometry;
      if (geo) {
        const index = geo.index;
        const pos = geo.getAttribute('position');
        const perInstanceTris = index
          ? Math.floor(index.count / 3)
          : pos
            ? Math.floor(pos.count / 3)
            : 0;
        const instanceCount = Number.isFinite(asInst.count) && asInst.count > 0 ? asInst.count : 0;
        triangles += perInstanceTris * instanceCount;
      }
      return;
    }

    const asMesh = obj as THREE.Mesh;
    if (asMesh.isMesh) {
      meshes++;
      const geo = asMesh.geometry;
      if (geo) {
        const index = geo.index;
        const pos = geo.getAttribute('position');
        triangles += index
          ? Math.floor(index.count / 3)
          : pos
            ? Math.floor(pos.count / 3)
            : 0;
      }
    }
  };

  if (visibleOnly) {
    root.traverseVisible(visit);
  } else {
    root.traverse(visit);
  }

  return { meshes, instancedMeshes, triangles };
}

/**
 * Options controlling static mesh batching inside {@link batchStaticSubtree}.
 */
export interface BatchStaticSubtreeOptions {
  /** Objects (and all of their descendants) excluded from merging and removal. */
  protectedObjects?: ReadonlySet<THREE.Object3D>;
  /** When true, meshes with a non-empty `name` are left unmerged. */
  preserveNamed?: boolean;
  /**
   * When true, static meshes using `material.vertexColors` with a `color` attribute
   * (such as baked vertex crevice AO) are eligible to merge into a single draw call.
   * Defaults to `false` to preserve backwards-compatible batch skipping.
   */
  preserveVertexColors?: boolean;
  /** Optional sink receiving newly created merged geometries for caller teardown. */
  disposableGeometries?: Set<THREE.BufferGeometry> | Array<{ dispose(): void }>;
  /** Additional shared/cached geometries that must never be disposed when originals are removed. */
  sharedCacheGeometries?: ReadonlySet<THREE.BufferGeometry>;
}

interface StaticBatchGroup {
  material: THREE.Material;
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
  visible: boolean;
  meshes: THREE.Mesh[];
  relMatrices: THREE.Matrix4[];
  determinants: number[];
}

function swapAttributeVertices(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  a: number,
  b: number
): void {
  const size = attr.itemSize;
  if (size >= 1) {
    const ax = attr.getX(a);
    attr.setX(a, attr.getX(b));
    attr.setX(b, ax);
  }
  if (size >= 2) {
    const ay = attr.getY(a);
    attr.setY(a, attr.getY(b));
    attr.setY(b, ay);
  }
  if (size >= 3) {
    const az = attr.getZ(a);
    attr.setZ(a, attr.getZ(b));
    attr.setZ(b, az);
  }
  if (size >= 4) {
    const aw = attr.getW(a);
    attr.setW(a, attr.getW(b));
    attr.setW(b, aw);
  }
}

/** Flip triangle winding (v1 <-> v2) after baking a reflection matrix so CCW culling stays outward. */
function flipGeometryWinding(geo: THREE.BufferGeometry): void {
  const tangent = geo.getAttribute('tangent');
  if (tangent && tangent.itemSize >= 4) {
    for (let i = 0; i < tangent.count; i++) {
      const w = tangent.getW(i);
      if (Number.isFinite(w)) {
        tangent.setW(i, -w);
      }
    }
    if ('needsUpdate' in tangent) {
      tangent.needsUpdate = true;
    }
  }
  const index = geo.index;
  if (index) {
    for (let i = 0; i + 2 < index.count; i += 3) {
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      index.setX(i + 1, c);
      index.setX(i + 2, b);
    }
    index.needsUpdate = true;
    return;
  }
  const pos = geo.getAttribute('position');
  if (!pos) return;
  const vertCount = pos.count;
  const attrs = Object.values(geo.attributes);
  for (let k = 0; k < attrs.length; k++) {
    const attr = attrs[k];
    if (!attr || attr.count < vertCount) continue;
    for (let i = 0; i + 2 < vertCount; i += 3) {
      swapAttributeVertices(attr, i + 1, i + 2);
    }
    if ('needsUpdate' in attr) {
      attr.needsUpdate = true;
    }
  }
}

/**
 * Merge eligible static {@link THREE.Mesh} descendants under `root` grouped by exact
 * material reference, shadow flags, `renderOrder`, and effective visibility.
 * Only groups with at least 2 meshes are merged; uniquely-owned replaced geometries
 * are disposed immediately unless still referenced under `root` or protected by a cache set.
 */
export function batchStaticSubtree(
  root: THREE.Object3D,
  options?: BatchStaticSubtreeOptions
): { mergedCount: number; createdMeshes: THREE.Mesh[] } {
  const protectedObjects = options?.protectedObjects;
  const preserveNamed = options?.preserveNamed ?? false;
  const preserveVertexColors = options?.preserveVertexColors ?? false;
  const disposableGeometries = options?.disposableGeometries;
  const sharedCacheGeometries = options?.sharedCacheGeometries;

  if (protectedObjects?.has(root)) {
    return { mergedCount: 0, createdMeshes: [] };
  }

  root.updateMatrixWorld(true);
  const rootDet = root.matrixWorld.determinant();
  if (!Number.isFinite(rootDet) || Math.abs(rootDet) < 1e-12) {
    return { mergedCount: 0, createdMeshes: [] };
  }
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();

  const byMaterial = new Map<THREE.Material, Map<string, StaticBatchGroup>>();
  const allGroups: StaticBatchGroup[] = [];

  const walk = (obj: THREE.Object3D, parentVisible: boolean): void => {
    if (obj !== root && protectedObjects?.has(obj)) return;
    const effectiveVisible = obj === root ? true : parentVisible && obj.visible;

    if (obj !== root) {
      const asAny = obj as THREE.Object3D & {
        isMesh?: boolean;
        isInstancedMesh?: boolean;
        isPoints?: boolean;
        isLine?: boolean;
        isLineSegments?: boolean;
        isLineLoop?: boolean;
        isSkinnedMesh?: boolean;
        morphTargetInfluences?: unknown[];
        material?: THREE.Material | THREE.Material[];
        geometry?: THREE.BufferGeometry;
      };
      const isSpecialDrawable =
        Boolean(asAny.isInstancedMesh) ||
        Boolean(asAny.isPoints) ||
        Boolean(asAny.isLine) ||
        Boolean(asAny.isLineSegments) ||
        Boolean(asAny.isLineLoop) ||
        Boolean(asAny.isSkinnedMesh);

      if (
        asAny.isMesh &&
        !isSpecialDrawable &&
        !(asAny.morphTargetInfluences && asAny.morphTargetInfluences.length > 0) &&
        !(preserveNamed && Boolean(obj.name)) &&
        asAny.material &&
        !Array.isArray(asAny.material) &&
        asAny.geometry &&
        asAny.geometry.getAttribute('position')
      ) {
        const mat = asAny.material;
        const usesVertexColors =
          Boolean((mat as THREE.Material & { vertexColors?: boolean }).vertexColors) &&
          Boolean(asAny.geometry.getAttribute('color'));
        if (preserveVertexColors || !usesVertexColors) {
          const relMat = new THREE.Matrix4().multiplyMatrices(rootInv, obj.matrixWorld);
          const det = relMat.determinant();
          if (Number.isFinite(det) && Math.abs(det) >= 1e-12) {
            const mesh = obj as THREE.Mesh;
            const flagKey = `${mesh.castShadow ? 1 : 0}:${mesh.receiveShadow ? 1 : 0}:${mesh.renderOrder}:${effectiveVisible ? 1 : 0}`;
            let matBuckets = byMaterial.get(mat);
            if (!matBuckets) {
              matBuckets = new Map<string, StaticBatchGroup>();
              byMaterial.set(mat, matBuckets);
            }
            let group = matBuckets.get(flagKey);
            if (!group) {
              group = {
                material: mat,
                castShadow: mesh.castShadow,
                receiveShadow: mesh.receiveShadow,
                renderOrder: mesh.renderOrder,
                visible: effectiveVisible,
                meshes: [],
                relMatrices: [],
                determinants: [],
              };
              matBuckets.set(flagKey, group);
              allGroups.push(group);
            }
            group.meshes.push(mesh);
            group.relMatrices.push(relMat);
            group.determinants.push(det);
          }
        }
      }
    }

    const children = obj.children;
    for (let i = 0; i < children.length; i++) {
      walk(children[i], effectiveVisible);
    }
  };

  walk(root, true);

  // Never remove a candidate mesh that still parents a surviving node (protected, named, or singleton).
  const candidateSet = new Set<THREE.Mesh>();
  for (let g = 0; g < allGroups.length; g++) {
    const group = allGroups[g];
    if (group.meshes.length < 2) continue;
    for (let i = 0; i < group.meshes.length; i++) {
      candidateSet.add(group.meshes[i]);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (let g = 0; g < allGroups.length; g++) {
      const group = allGroups[g];
      if (group.meshes.length < 2) continue;
      let write = 0;
      for (let i = 0; i < group.meshes.length; i++) {
        const mesh = group.meshes[i];
        let hasSurvivingChild = false;
        for (let c = 0; c < mesh.children.length; c++) {
          if (!candidateSet.has(mesh.children[c] as THREE.Mesh)) {
            hasSurvivingChild = true;
            break;
          }
        }
        if (hasSurvivingChild) {
          candidateSet.delete(mesh);
          changed = true;
          continue;
        }
        group.meshes[write] = mesh;
        group.relMatrices[write] = group.relMatrices[i];
        group.determinants[write] = group.determinants[i];
        write++;
      }
      group.meshes.length = write;
      group.relMatrices.length = write;
      group.determinants.length = write;
      if (write === 1) {
        candidateSet.delete(group.meshes[0]);
        group.meshes.length = 0;
        group.relMatrices.length = 0;
        group.determinants.length = 0;
        changed = true;
      }
    }
  }

  const createdMeshes: THREE.Mesh[] = [];
  const replacedGeometries = new Set<THREE.BufferGeometry>();
  let mergedCount = 0;

  for (let g = 0; g < allGroups.length; g++) {
    const group = allGroups[g];
    if (group.meshes.length < 2) continue;

    const clones: THREE.BufferGeometry[] = new Array(group.meshes.length);
    for (let i = 0; i < group.meshes.length; i++) {
      const cloned = group.meshes[i].geometry.clone();
      cloned.applyMatrix4(group.relMatrices[i]);
      if (group.determinants[i] < 0) {
        flipGeometryWinding(cloned);
      }
      clones[i] = cloned;
    }

    const mergedGeo = mergeStaticGeometries(clones);
    for (let i = 0; i < clones.length; i++) {
      clones[i].dispose();
    }

    const mergedPos = mergedGeo.getAttribute('position');
    if (!mergedPos || mergedPos.count < 3) {
      mergedGeo.dispose();
      continue;
    }

    const mergedMesh = new THREE.Mesh(mergedGeo, group.material);
    mergedMesh.castShadow = group.castShadow;
    mergedMesh.receiveShadow = group.receiveShadow;
    mergedMesh.renderOrder = group.renderOrder;
    mergedMesh.visible = group.visible;
    mergedMesh.matrixAutoUpdate = true;
    mergedMesh.frustumCulled = group.meshes.every((m) => m.frustumCulled);

    if (disposableGeometries) {
      if (disposableGeometries instanceof Set) {
        disposableGeometries.add(mergedGeo);
      } else {
        disposableGeometries.push(mergedGeo);
      }
    }

    root.add(mergedMesh);
    createdMeshes.push(mergedMesh);

    for (let i = 0; i < group.meshes.length; i++) {
      const orig = group.meshes[i];
      replacedGeometries.add(orig.geometry);
      if (orig.parent) {
        orig.parent.remove(orig);
      }
    }
    mergedCount += group.meshes.length;
  }

  if (replacedGeometries.size > 0) {
    const stillReferenced = new Set<THREE.BufferGeometry>();
    root.traverse((obj) => {
      const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
      if (geo) {
        stillReferenced.add(geo);
      }
    });
    const disposedSet = new Set<THREE.BufferGeometry>();
    for (const geo of replacedGeometries) {
      if (
        stillReferenced.has(geo) ||
        sharedCacheGeometries?.has(geo) ||
        sharedPrimitiveSet.has(geo)
      ) {
        continue;
      }
      geo.dispose();
      disposedSet.add(geo);
    }
    if (disposedSet.size > 0 && disposableGeometries) {
      if (disposableGeometries instanceof Set) {
        for (const geo of disposedSet) {
          disposableGeometries.delete(geo);
        }
      } else {
        let write = 0;
        for (let i = 0; i < disposableGeometries.length; i++) {
          const item = disposableGeometries[i];
          if (disposedSet.has(item as THREE.BufferGeometry)) {
            continue;
          }
          disposableGeometries[write++] = item;
        }
        disposableGeometries.length = write;
      }
    }
  }

  return { mergedCount, createdMeshes };
}

