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

/**
 * Lightweight zero-dependency static geometry merger.
 * Safely merges indexed and non-indexed geometries into a single non-indexed
 * BufferGeometry containing `position`, and (when present on any input)
 * `normal` and `uv`. Drops triangles with non-finite vertex positions and
 * returns a clean empty BufferGeometry if no valid triangles remain.
 * Never mutates or disposes the input geometries.
 */
export function mergeStaticGeometries(
  geometries: readonly THREE.BufferGeometry[]
): THREE.BufferGeometry {
  const merged = new THREE.BufferGeometry();
  const validGeos: Array<{
    pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    norm: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    index: THREE.BufferAttribute | null;
    triCount: number;
  }> = [];

  let hasAnyNormal = false;
  let hasAnyUv = false;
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
      validGeos.push({ pos, norm, uv, index, triCount });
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

  let vCursor = 0;

  for (let g = 0; g < validGeos.length; g++) {
    const { pos, norm, uv, index, triCount } = validGeos[g];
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
  merged.computeBoundingSphere();
  return merged;
}

const cylinderCache = new Map<string, THREE.CylinderGeometry>();
const boxCache = new Map<string, THREE.BoxGeometry>();
const coneCache = new Map<string, THREE.ConeGeometry>();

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
