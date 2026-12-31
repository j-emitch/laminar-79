import * as THREE from 'three';
import { clamp, smoothstep } from '../sim/math';
import { WAVE_TIME_GLSL, oceanGravity } from '../sim/swell';
import type { TerrainField } from '../sim/terrain';
import type { ClimateConfig, ScenicLandmarkDef } from '../sim/types';
import { NOISE_GLSL, SKY_SCATTER_GLSL } from './environmentBuilders';
import { AERIAL_FOG_GLSL } from './atmosphericFog';
import { waterMedium, WATER_TRANSMISSION_GLSL } from './depthTransmission';
import { heliostatRows, SANDSTONE_GLSL } from './aridMaterials';
import { loadScan, OUTCROP_GLSL } from './surfaceScans';
import { SUBSURFACE_SCATTER_GLSL } from './subsurfaceShaders';
import {
  DistanceCullRegistry,
  batchStaticSubtree,
  getSharedBox,
  getSharedCylinder,
  mergeStaticGeometries,
} from '../perf/geometryOptimizer';
import { enableReflectionLayer } from './planarReflection';

export interface ScenicLandmarksHandle {
  group: THREE.Group;
  update(simTime: number, playerPos: THREE.Vector3): void;
  setSunShadow?: (shadowMap: THREE.Texture | null, shadowMatrix: THREE.Matrix4, enabled: boolean) => void;
  setShadowTapCount?: (count: number) => void;
  setPlanarClipPass?: (enabled: boolean, clipY: number) => void;
}

// ============================================================================
// Shared Helpers: Deterministic Math, World Transforms & Atmospheric Config
// ============================================================================

function resolveHazeDensity(climate: ClimateConfig): number {
  if (typeof climate.hazeDensity === 'number' && Number.isFinite(climate.hazeDensity) && climate.hazeDensity > 0) {
    return climate.hazeDensity;
  }
  return 0.00018 + climate.baseHumidity * 0.0001 + climate.dustIntensity * 0.00014;
}

const LANDMARK_AERIAL_HAZE_GLSL = /* glsl */ `
${AERIAL_FOG_GLSL}

vec3 applyLandmarkAerialHaze(
  vec3 baseCol,
  vec3 worldPos,
  vec3 viewDir,
  float distToCam,
  float strength,
  vec3 sunDir,
  vec3 sunColor,
  vec3 skyZenith,
  vec3 skyHorizon,
  vec3 hazeColor,
  float hazeDensity,
  float valleyBaseY,
  vec3 groundBounce,
  float dustFactor,
  float humidity
) {
  float safeDist = max(distToCam, 0.0);
  if (safeDist <= 420.0 || strength <= 0.001) return baseCol;
  vec3 skyAerial = evalRayleighMieSky(
    vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
    sunDir,
    sunColor,
    skyZenith,
    skyHorizon,
    hazeColor,
    groundBounce,
    dustFactor,
    humidity,
    false
  );
  vec3 midAerialTint = mix(hazeColor * 0.80, mix(skyZenith, hazeColor, 0.48), 0.44 * (1.0 - dustFactor * 0.72));
  vec3 fogged = evalAerialVolumetricFog(
    baseCol,
    cameraPosition,
    worldPos,
    sunDir,
    sunColor,
    midAerialTint,
    skyAerial,
    hazeDensity * 0.82,
    valleyBaseY,
    115.0,
    420.0,
    0.85,
    dustFactor,
    0.78
  );
  return mix(baseCol, fogged, clamp(strength, 0.0, 1.0));
}
`;

function makeRng(seed: number): () => number {
  let state = (seed >>> 0) || 19790711;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hashStringSeed(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function hash3(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise3D(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function fbm3D(x: number, y: number, z: number): number {
  let v = 0.56 * valueNoise3D(x, y, z);
  v += 0.29 * valueNoise3D(x * 2.04 + 13.7, y * 2.04 + 7.1, z * 2.04 + 19.3);
  v += 0.15 * valueNoise3D(x * 4.11 + 29.2, y * 4.11 + 17.5, z * 4.11 + 5.8);
  return v;
}

function ridged3D(x: number, y: number, z: number): number {
  return 1.0 - Math.abs(valueNoise3D(x, y, z) * 2.0 - 1.0);
}

/**
 * Transform local landmark coordinates (lx, lz) with rotation.y = lm.yaw into world XZ.
 * Matches Three.js Object3D rotation.y convention:
 *   wx = cx + lx * cos(yaw) + lz * sin(yaw)
 *   wz = cz - lx * sin(yaw) + lz * cos(yaw)
 */
function localToWorldXZ(
  lm: ScenicLandmarkDef,
  lx: number,
  lz: number
): { wx: number; wz: number } {
  const cy = Math.cos(lm.yaw);
  const sy = Math.sin(lm.yaw);
  return {
    wx: lm.pos.x + lx * cy + lz * sy,
    wz: lm.pos.z - lx * sy + lz * cy,
  };
}

function localToWorldXYZ(
  lm: ScenicLandmarkDef,
  lx: number,
  ly: number,
  lz: number
): { x: number; y: number; z: number } {
  const xz = localToWorldXZ(lm, lx, lz);
  return { x: xz.wx, y: lm.pos.y + ly, z: xz.wz };
}

const GEO_CUSTOM_ATTRS = ['aPart', 'aArchT', 'aRockAO'] as const;
const COLLAR_CUSTOM_ATTRS = ['aDepthAtten', 'aCollarMeta', 'aCollarLocalXZ'] as const;

interface StrobeBatchEntry {
  mesh: THREE.Mesh;
  colorValue: THREE.Color;
  intensity: { value: number };
  baseRadius: number;
  maxRadius: number;
  maxDist: number;
}

interface LandmarkMaterialCaches {
  geoMats: Map<number, THREE.ShaderMaterial>;
  archMats: Map<string, THREE.ShaderMaterial>;
  emissiveMats: Map<string, { mat: THREE.ShaderMaterial; colorValue: THREE.Color }>;
  lanternGlassMat: THREE.ShaderMaterial | null;
  solarCollectorMat: THREE.ShaderMaterial | null;
  solarHaloMat: THREE.ShaderMaterial | null;
  solarMirrorMat: THREE.ShaderMaterial | null;
  surfCollarMat: THREE.ShaderMaterial | null;
  icicleMat: THREE.ShaderMaterial | null;
  vinesMat: THREE.ShaderMaterial | null;
  crownFoliageMat: THREE.ShaderMaterial | null;
  oceanBeamMat: THREE.ShaderMaterial | null;
  strobeEntries: StrobeBatchEntry[];
  reflectionMacroMats: Set<THREE.Material>;
  planarClipUniforms: Array<Record<string, THREE.IUniform>>;
}

function createLandmarkMaterialCaches(): LandmarkMaterialCaches {
  return {
    geoMats: new Map(),
    archMats: new Map(),
    emissiveMats: new Map(),
    lanternGlassMat: null,
    solarCollectorMat: null,
    solarHaloMat: null,
    solarMirrorMat: null,
    surfCollarMat: null,
    icicleMat: null,
    vinesMat: null,
    crownFoliageMat: null,
    oceanBeamMat: null,
    strobeEntries: [],
    reflectionMacroMats: new Set(),
    planarClipUniforms: [],
  };
}

/**
 * The same arch is merged locally and then into its world batch. Preserve
 * shared vertices at both stages. Unusual layouts and damaged geometry go
 * through the triangle converter below, which can rebuild missing normals.
 */
function joinLandmarkBuffers(geometries: readonly THREE.BufferGeometry[], custom: readonly string[]) {
  const first = geometries[0];
  if (!first) return null;
  const fields = new Map([['position', 3], ['normal', 3]]);
  // Sculpted rock has no UVs, while its footings often have sphere UVs.
  if (geometries.some(g => g?.hasAttribute('uv'))) fields.set('uv', 2);
  for (const name of custom) {
    const size = first.getAttribute(name)?.itemSize;
    if (!size || size > 4) return null;
    fields.set(name, size);
  }

  let vertices = 0, corners = 0, indexed = false;
  for (const geometry of geometries) {
    const count = geometry?.getAttribute('position')?.count;
    if (!count || (geometry.index?.count ?? count) % 3) return null;
    for (const [name, size] of fields) {
      const attr = geometry.getAttribute(name);
      if (!attr && name === 'uv') continue;
      if (!(attr instanceof THREE.BufferAttribute) || !(attr.array instanceof Float32Array) ||
          attr.normalized || attr.count !== count || attr.itemSize !== size) return null;
      const values = attr.array;
      for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return null;
    }
    if (geometry.index) {
      const values = geometry.index.array;
      if (!(values instanceof Uint16Array || values instanceof Uint32Array)) return null;
      for (let i = 0; i < values.length; i++) if (values[i] >= count) return null;
      indexed = true;
    }
    vertices += count;
    corners += geometry.index?.count ?? count;
  }

  const merged = new THREE.BufferGeometry();
  for (const [name, size] of fields) {
    const buffer = new Float32Array(vertices * size);
    let offset = 0;
    for (const geometry of geometries) {
      const src = geometry.getAttribute(name);
      if (src) buffer.set(src.array, offset);
      offset += geometry.getAttribute('position').count * size;
    }
    merged.setAttribute(name, new THREE.BufferAttribute(buffer, size));
  }
  if (indexed) {
    const index = vertices < 65536 ? new Uint16Array(corners) : new Uint32Array(corners);
    let offset = 0, cursor = 0;
    for (const geometry of geometries) {
      const src = geometry.index?.array;
      const count = geometry.getAttribute('position').count;
      const length = src?.length ?? count;
      for (let i = 0; i < length; i++) index[cursor++] = offset + (src ? src[i] : i);
      offset += count;
    }
    merged.setIndex(new THREE.BufferAttribute(index, 1));
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Merge indexed or non-indexed BufferGeometries while preserving `position`,
 * `normal`, `uv`, and the listed custom float/vec attributes (since
 * `mergeStaticGeometries` only carries standard attributes). Drops invalid or
 * non-finite triangles and never mutates or disposes input geometries.
 */
function mergeGeometriesWithCustomAttrs(
  geometries: readonly THREE.BufferGeometry[],
  customAttrs: readonly string[]
): THREE.BufferGeometry {
  const direct = joinLandmarkBuffers(geometries, customAttrs);
  if (direct) return direct;

  const merged = new THREE.BufferGeometry();
  const valid: Array<{
    pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    norm: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    custom: Array<THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null>;
    index: THREE.BufferAttribute | null;
    triCount: number;
  }> = [];

  let hasNorm = false;
  let hasUv = false;
  const customSizes = new Int32Array(customAttrs.length);
  const hasCustom = new Uint8Array(customAttrs.length);
  let totalTris = 0;

  for (let g = 0; g < geometries.length; g++) {
    const geo = geometries[g];
    if (!geo) continue;
    const pos = geo.getAttribute('position');
    if (!pos || pos.itemSize < 3 || pos.count < 3) continue;
    const index = geo.index;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    if (triCount <= 0) continue;

    const posInterleaved = (pos as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true;
    const posArr = !posInterleaved ? (pos.array as ArrayLike<number>) : null;
    const posStride = pos.itemSize;
    const idxArr = index ? (index.array as ArrayLike<number>) : null;
    const posCount = pos.count;

    let geoValidTris = 0;
    if (posArr) {
      for (let t = 0; t < triCount; t++) {
        const b = t * 3;
        const i0 = idxArr ? idxArr[b] : b;
        const i1 = idxArr ? idxArr[b + 1] : b + 1;
        const i2 = idxArr ? idxArr[b + 2] : b + 2;
        if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= posCount || i1 >= posCount || i2 >= posCount) {
          continue;
        }
        const o0 = i0 * posStride;
        const o1 = i1 * posStride;
        const o2 = i2 * posStride;
        if (
          !Number.isFinite(posArr[o0]) || !Number.isFinite(posArr[o0 + 1]) || !Number.isFinite(posArr[o0 + 2]) ||
          !Number.isFinite(posArr[o1]) || !Number.isFinite(posArr[o1 + 1]) || !Number.isFinite(posArr[o1 + 2]) ||
          !Number.isFinite(posArr[o2]) || !Number.isFinite(posArr[o2 + 1]) || !Number.isFinite(posArr[o2 + 2])
        ) {
          continue;
        }
        geoValidTris++;
      }
    } else {
      for (let t = 0; t < triCount; t++) {
        const b = t * 3;
        const i0 = idxArr ? idxArr[b] : b;
        const i1 = idxArr ? idxArr[b + 1] : b + 1;
        const i2 = idxArr ? idxArr[b + 2] : b + 2;
        if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= posCount || i1 >= posCount || i2 >= posCount) {
          continue;
        }
        if (
          !Number.isFinite(pos.getX(i0)) || !Number.isFinite(pos.getY(i0)) || !Number.isFinite(pos.getZ(i0)) ||
          !Number.isFinite(pos.getX(i1)) || !Number.isFinite(pos.getY(i1)) || !Number.isFinite(pos.getZ(i1)) ||
          !Number.isFinite(pos.getX(i2)) || !Number.isFinite(pos.getY(i2)) || !Number.isFinite(pos.getZ(i2))
        ) {
          continue;
        }
        geoValidTris++;
      }
    }
    if (geoValidTris === 0) continue;

    const normAttr = geo.getAttribute('normal');
    const norm = normAttr && normAttr.itemSize >= 3 && normAttr.count >= posCount ? normAttr : null;
    const uvAttr = geo.getAttribute('uv');
    const uv = uvAttr && uvAttr.itemSize >= 2 && uvAttr.count >= posCount ? uvAttr : null;
    if (norm) hasNorm = true;
    if (uv) hasUv = true;

    const custom: Array<THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null> = [];
    for (let c = 0; c < customAttrs.length; c++) {
      const attr = geo.getAttribute(customAttrs[c]);
      if (attr && attr.itemSize >= 1 && attr.count >= posCount) {
        custom.push(attr);
        hasCustom[c] = 1;
        if (attr.itemSize > customSizes[c]) customSizes[c] = Math.min(4, attr.itemSize);
      } else {
        custom.push(null);
      }
    }

    valid.push({ pos, norm, uv, custom, index, triCount });
    totalTris += geoValidTris;
  }

  if (totalTris === 0) {
    merged.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    return merged;
  }

  const outVerts = totalTris * 3;
  const outPos = new Float32Array(outVerts * 3);
  const outNorm = hasNorm ? new Float32Array(outVerts * 3) : null;
  const outUv = hasUv ? new Float32Array(outVerts * 2) : null;
  const outCustom: Array<Float32Array | null> = customAttrs.map((_, c) =>
    hasCustom[c] ? new Float32Array(outVerts * customSizes[c]) : null
  );

  let vCursor = 0;
  for (let g = 0; g < valid.length; g++) {
    const { pos, norm, uv, custom, index, triCount } = valid[g];
    const posCount = pos.count;
    const idxArr = index ? (index.array as ArrayLike<number>) : null;
    const posArr = (pos as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? null : (pos.array as ArrayLike<number>);
    const posStride = pos.itemSize;
    const normArr = norm && (norm as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute !== true ? (norm.array as ArrayLike<number>) : null;
    const normStride = norm ? norm.itemSize : 0;
    const uvArr = uv && (uv as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute !== true ? (uv.array as ArrayLike<number>) : null;
    const uvStride = uv ? uv.itemSize : 0;
    const customArrs = custom.map((attr) =>
      attr && (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute !== true
        ? (attr.array as ArrayLike<number>)
        : null
    );
    const customStrides = custom.map((attr) => (attr ? attr.itemSize : 0));

    for (let t = 0; t < triCount; t++) {
      const b = t * 3;
      const i0 = idxArr ? idxArr[b] : b;
      const i1 = idxArr ? idxArr[b + 1] : b + 1;
      const i2 = idxArr ? idxArr[b + 2] : b + 2;
      if (i0 < 0 || i1 < 0 || i2 < 0 || i0 >= posCount || i1 >= posCount || i2 >= posCount) {
        continue;
      }
      let ax: number, ay: number, az: number;
      let bx: number, by: number, bz: number;
      let cx: number, cy: number, cz: number;
      if (posArr) {
        const o0 = i0 * posStride;
        const o1 = i1 * posStride;
        const o2 = i2 * posStride;
        ax = posArr[o0]; ay = posArr[o0 + 1]; az = posArr[o0 + 2];
        bx = posArr[o1]; by = posArr[o1 + 1]; bz = posArr[o1 + 2];
        cx = posArr[o2]; cy = posArr[o2 + 1]; cz = posArr[o2 + 2];
      } else {
        ax = pos.getX(i0); ay = pos.getY(i0); az = pos.getZ(i0);
        bx = pos.getX(i1); by = pos.getY(i1); bz = pos.getZ(i1);
        cx = pos.getX(i2); cy = pos.getY(i2); cz = pos.getZ(i2);
      }
      if (
        !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
        !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
        !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
      ) {
        continue;
      }
      const pBase = vCursor * 3;
      outPos[pBase] = ax; outPos[pBase + 1] = ay; outPos[pBase + 2] = az;
      outPos[pBase + 3] = bx; outPos[pBase + 4] = by; outPos[pBase + 5] = bz;
      outPos[pBase + 6] = cx; outPos[pBase + 7] = cy; outPos[pBase + 8] = cz;

      if (outNorm) {
        if (normArr) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const s = idx * normStride;
            const nx = normArr[s], ny = normArr[s + 1], nz = normArr[s + 2];
            const dst = pBase + k * 3;
            if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
              outNorm[dst] = nx; outNorm[dst + 1] = ny; outNorm[dst + 2] = nz;
            } else {
              outNorm[dst] = 0; outNorm[dst + 1] = 1; outNorm[dst + 2] = 0;
            }
          }
        } else if (norm) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const nx = norm.getX(idx), ny = norm.getY(idx), nz = norm.getZ(idx);
            const dst = pBase + k * 3;
            if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
              outNorm[dst] = nx; outNorm[dst + 1] = ny; outNorm[dst + 2] = nz;
            } else {
              outNorm[dst] = 0; outNorm[dst + 1] = 1; outNorm[dst + 2] = 0;
            }
          }
        } else {
          const ux = bx - ax, uy = by - ay, uz = bz - az;
          const vx = cx - ax, vy = cy - ay, vz = cz - az;
          let fnx = uy * vz - uz * vy;
          let fny = uz * vx - ux * vz;
          let fnz = ux * vy - uy * vx;
          const len = Math.hypot(fnx, fny, fnz);
          if (Number.isFinite(len) && len > 1e-8) {
            fnx /= len; fny /= len; fnz /= len;
          } else {
            fnx = 0; fny = 1; fnz = 0;
          }
          for (let k = 0; k < 3; k++) {
            const dst = pBase + k * 3;
            outNorm[dst] = fnx; outNorm[dst + 1] = fny; outNorm[dst + 2] = fnz;
          }
        }
      }

      if (outUv && uv) {
        const uBase = vCursor * 2;
        if (uvArr) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const s = idx * uvStride;
            const u = uvArr[s], v = uvArr[s + 1];
            const dst = uBase + k * 2;
            outUv[dst] = Number.isFinite(u) ? u : 0;
            outUv[dst + 1] = Number.isFinite(v) ? v : 0;
          }
        } else {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const u = uv.getX(idx), v = uv.getY(idx);
            const dst = uBase + k * 2;
            outUv[dst] = Number.isFinite(u) ? u : 0;
            outUv[dst + 1] = Number.isFinite(v) ? v : 0;
          }
        }
      }

      for (let c = 0; c < customAttrs.length; c++) {
        const outArr = outCustom[c];
        const attr = custom[c];
        if (!outArr || !attr) continue;
        const size = customSizes[c];
        const srcSize = customStrides[c];
        const srcArr = customArrs[c];
        const base = vCursor * size;
        if (srcArr) {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const s = idx * srcSize;
            const dst = base + k * size;
            const vx = srcArr[s];
            outArr[dst] = Number.isFinite(vx) ? vx : 0;
            if (size >= 2 && srcSize >= 2) {
              const vy = srcArr[s + 1];
              outArr[dst + 1] = Number.isFinite(vy) ? vy : 0;
            }
            if (size >= 3 && srcSize >= 3) {
              const vz = srcArr[s + 2];
              outArr[dst + 2] = Number.isFinite(vz) ? vz : 0;
            }
            if (size >= 4 && srcSize >= 4) {
              const vw = srcArr[s + 3];
              outArr[dst + 3] = Number.isFinite(vw) ? vw : 0;
            }
          }
        } else {
          for (let k = 0; k < 3; k++) {
            const idx = k === 0 ? i0 : k === 1 ? i1 : i2;
            const dst = base + k * size;
            const vx = attr.getX(idx);
            outArr[dst] = Number.isFinite(vx) ? vx : 0;
            if (size >= 2 && srcSize >= 2) {
              const vy = attr.getY(idx);
              outArr[dst + 1] = Number.isFinite(vy) ? vy : 0;
            }
            if (size >= 3 && srcSize >= 3) {
              const vz = attr.getZ(idx);
              outArr[dst + 2] = Number.isFinite(vz) ? vz : 0;
            }
            if (size >= 4 && srcSize >= 4) {
              const vw = attr.getW(idx);
              outArr[dst + 3] = Number.isFinite(vw) ? vw : 0;
            }
          }
        }
      }

      vCursor += 3;
    }
  }

  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  if (outNorm) merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  if (outUv) merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  for (let c = 0; c < customAttrs.length; c++) {
    const outArr = outCustom[c];
    if (outArr) {
      merged.setAttribute(customAttrs[c], new THREE.BufferAttribute(outArr, customSizes[c]));
    }
  }
  merged.computeBoundingSphere();
  return merged;
}

class StaticMeshBatcher {
  private readonly buckets = new Map<
    string,
    {
      parent: THREE.Object3D;
      mat: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      geos: THREE.BufferGeometry[];
    }
  >();
  private readonly parentIds = new Map<THREE.Object3D, number>();
  private readonly matIds = new Map<THREE.Material, number>();
  private nextParentId = 1;
  private nextMatId = 1;

  constructor(private readonly disposables: Array<{ dispose(): void }>) {}

  public add(
    parent: THREE.Object3D,
    mat: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean,
    sourceGeo: THREE.BufferGeometry,
    matrix: THREE.Matrix4
  ): void {
    let pId = this.parentIds.get(parent);
    if (pId === undefined) {
      pId = this.nextParentId++;
      this.parentIds.set(parent, pId);
    }
    let mId = this.matIds.get(mat);
    if (mId === undefined) {
      mId = this.nextMatId++;
      this.matIds.set(mat, mId);
    }
    const key = `${pId}:${mId}:${castShadow ? 1 : 0}:${receiveShadow ? 1 : 0}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { parent, mat, castShadow, receiveShadow, geos: [] };
      this.buckets.set(key, bucket);
    }
    const cloned = sourceGeo.clone();
    cloned.applyMatrix4(matrix);
    bucket.geos.push(cloned);
  }

  public disposePending(): void {
    for (const bucket of this.buckets.values()) {
      for (let i = 0; i < bucket.geos.length; i++) {
        bucket.geos[i].dispose();
      }
    }
    this.buckets.clear();
  }

  public *flushSteps(labelPrefix = 'batch'): Generator<string, THREE.Mesh[], void> {
    const created: THREE.Mesh[] = [];
    let bucketIdx = 0;
    for (const bucket of this.buckets.values()) {
      if (bucket.geos.length === 0) continue;
      let hasGeoAttrs = false;
      for (let i = 0; i < bucket.geos.length; i++) {
        const g = bucket.geos[i];
        if (g.getAttribute('aPart') || g.getAttribute('aArchT') || g.getAttribute('aRockAO')) {
          hasGeoAttrs = true;
          break;
        }
      }
      const mergedGeo = hasGeoAttrs
        ? mergeGeometriesWithCustomAttrs(bucket.geos, GEO_CUSTOM_ATTRS)
        : mergeStaticGeometries(bucket.geos);
      for (let i = 0; i < bucket.geos.length; i++) {
        bucket.geos[i].dispose();
      }
      bucket.geos.length = 0;
      this.disposables.push(mergedGeo);
      const mesh = new THREE.Mesh(mergedGeo, bucket.mat);
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      bucket.parent.add(mesh);
      created.push(mesh);
      yield `${labelPrefix}:${bucketIdx++}`;
    }
    this.buckets.clear();
    return created;
  }

  public flush(): THREE.Mesh[] {
    const gen = this.flushSteps();
    while (true) {
      const step = gen.next();
      if (step.done) return step.value;
    }
  }
}

/**
 * Sample minimum ground elevation in a multi-ring disk around a local footprint offset so buried
 * footings NEVER float above sloped terrain, dunes, cliffs, or deep coral seabeds.
 */
function sampleMinLocalGroundY(
  terrain: TerrainField,
  lm: ScenicLandmarkDef,
  lx: number,
  lz: number,
  footprintRadius: number
): number {
  const center = localToWorldXZ(lm, lx, lz);
  let minY = terrain.heightAt(center.wx, center.wz);
  const innerRings = 8;
  for (let i = 0; i < innerRings; i++) {
    const a = (i / innerRings) * Math.PI * 2;
    const p = localToWorldXZ(
      lm,
      lx + Math.cos(a) * footprintRadius * 0.72,
      lz + Math.sin(a) * footprintRadius * 0.72
    );
    const h = terrain.heightAt(p.wx, p.wz);
    if (h < minY) minY = h;
  }
  const outerRings = 16;
  for (let i = 0; i < outerRings; i++) {
    const a = (i / outerRings) * Math.PI * 2;
    const p = localToWorldXZ(
      lm,
      lx + Math.cos(a) * footprintRadius * 1.15,
      lz + Math.sin(a) * footprintRadius * 1.15
    );
    const h = terrain.heightAt(p.wx, p.wz);
    if (h < minY) minY = h;
  }
  return minY - lm.pos.y;
}

function createFallbackWhiteShadowTexture(): THREE.DataTexture {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

// Mirrored cameras sit below sea level while looking at the dry landscape.
const LANDMARK_WATER_GLSL = /* glsl */ `
  ${WATER_TRANSMISSION_GLSL}
  uniform vec3 uWaterHaze;
  uniform vec2 uWaterType;
  vec3 submergedColor(vec3 light, float distanceM, float surface, float planarPass) {
    float depth = surface - cameraPosition.y;
    if (planarPass > .5 || depth <= 0.) return light;
    return waterPath(light, distanceM, depth, uWaterHaze, uWaterType.x, uWaterType.y);
  }
`;

interface SharedEnvUniforms {
  water: ReturnType<typeof waterMedium>;
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  skyZenith: THREE.Color;
  skyHorizon: THREE.Color;
  hazeColor: THREE.Color;
  hazeDensity: number;
  valleyBaseY: number;
  groundBounce: THREE.Color;
  dustFactor: number;
  humidity: number;
  cloudDensity: number;
  cloudBaseY: number;
  waterLevel: number;
  auroraIntensity: number;
  isTwilightRidge: boolean;
  emberIntensity: number;
  fallbackShadowTex: THREE.DataTexture;
}

function createSharedEnvUniforms(
  climate: ClimateConfig,
  terrain: TerrainField,
  disposables: Array<{ dispose(): void }>
): SharedEnvUniforms {
  const waterLevel = climate.waterLevel > -900 ? climate.waterLevel : terrain.waterHeightAt(0, 0);
  const fallbackShadowTex = createFallbackWhiteShadowTexture();
  disposables.push(fallbackShadowTex);
  return {
    sunDir: new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize(),
    sunColor: new THREE.Color(climate.sunColorHex),
    skyZenith: new THREE.Color(climate.skyZenithHex),
    skyHorizon: new THREE.Color(climate.skyHorizonHex),
    hazeColor: new THREE.Color(climate.hazeColorHex),
    hazeDensity: resolveHazeDensity(climate),
    valleyBaseY: waterLevel > -900 ? waterLevel : terrain.config.baseAltitude,
    groundBounce: new THREE.Color(climate.groundBounceHex),
    dustFactor: climate.dustIntensity,
    humidity: climate.baseHumidity,
    cloudDensity: climate.cloudDensity,
    cloudBaseY: climate.cloudBaseY,
    waterLevel,
    water: waterMedium(terrain.config.biome),
    auroraIntensity: (climate as { auroraIntensity?: number }).auroraIntensity ?? 0,
    isTwilightRidge: (climate.id as string) === 'twilight_ridge',
    emberIntensity: (climate as { emberIntensity?: number }).emberIntensity ?? 0,
    fallbackShadowTex,
  };
}

/**
 * Tier-scaled single-fetch rotated Vogel-disk PCF real-time sun shadow sampler
 * (ULTRA=9, HIGH=5, BALANCED/PERF=4; gated > 360m) matching environmentBuilders.ts.
 */
const SUN_SHADOW_PCF_GLSL = /* glsl */ `
uniform sampler2D uSunShadowMap;
uniform mat4 uSunShadowMatrix;
uniform float uHasSunShadow;
uniform float uShadowTapCount;

float unpackSunShadowDepth(const in vec4 rgba) {
  const float UnpackDownscale = 255.0 / 256.0;
  const vec4 PackFactors = vec4(1.0, 256.0, 256.0 * 256.0, 256.0 * 256.0 * 256.0);
  const vec4 UnpackFactors4 = vec4(UnpackDownscale / PackFactors.rgb, 1.0 / PackFactors.a);
  return dot(rgba, UnpackFactors4);
}

float evalRealSunShadowPCF(vec3 worldPos, vec3 worldNorm, vec3 sunDir, float distToCam) {
  if (uHasSunShadow < 0.5 || distToCam > 360.0) return 1.0;

  float ndl = clamp(dot(worldNorm, sunDir), 0.0, 1.0);
  float ndlFade = smoothstep(0.08, 0.28, ndl);
  if (ndlFade <= 0.001) return 1.0;

  float safeNdl = clamp(ndl, 0.08, 0.9995);
  float slopeTan = clamp(tan(acos(safeNdl)), 0.0, 6.0);

  vec3 biasedPos = worldPos + worldNorm * (0.44 + 0.36 * min(slopeTan, 3.0)) + sunDir * 0.26;
  vec4 sc4 = uSunShadowMatrix * vec4(biasedPos, 1.0);
  vec3 sc = sc4.xyz / max(sc4.w, 0.0001);
  vec2 ndcAbs = abs(sc.xy * 2.0 - 1.0);
  float maxEdge = max(ndcAbs.x, max(ndcAbs.y, abs(sc.z * 2.0 - 1.0)));
  if (maxEdge >= 0.995) return 1.0;
  float edgeFade = 1.0 - smoothstep(0.85, 0.995, maxEdge);
  float distFade = 1.0 - smoothstep(260.0, 360.0, distToCam);

  float depthBias = 0.00085 + 0.00068 * slopeTan;
  float refDepth = sc.z - depthBias;
  float spread = 1.85 / 2048.0;

  float rotAng = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float tapF = clamp(floor(uShadowTapCount + 0.5), 1.0, 9.0);
  int tapCount = int(tapF);

  float litSum = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= tapCount) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / tapF);
    float theta = fi * 2.39996323 + rotAng;
    vec2 uvOff = sc.xy + vec2(cos(theta), sin(theta)) * (r * spread);
    float mapDepth = unpackSunShadowDepth(texture2D(uSunShadowMap, uvOff));
    litSum += step(refDepth, mapDepth);
  }
  float pcf = litSum / tapF;
  return mix(1.0, pcf, ndlFade * edgeFade * distFade);
}
`;

// ============================================================================
// 1. Museum-Grade Triplanar Geological Landmark PBR Shader
//    Styles: 0 = ice_arch | 1 = karst_bridge | 2 = sea_arch
//            3 = desert_arch | 4 = volcano_vent
// ============================================================================

const RELIEF_GLSL = /* glsl */ `
  // Fragment-space micro-relief normal perturbation via dFdx/dFdy height derivatives
  vec3 perturbNormalDeriv(vec3 worldPos, vec3 surfN, float heightVal, float strength) {
    vec3 dPdx = dFdx(worldPos);
    vec3 dPdy = dFdy(worldPos);
    vec3 r1 = cross(dPdy, surfN);
    vec3 r2 = cross(surfN, dPdx);
    float det = dot(dPdx, r1);
    float dHdx = dFdx(heightVal);
    float dHdy = dFdy(heightVal);
    if (abs(det) < 1e-6) return surfN;
    vec3 surfGrad = (r1 * dHdx + r2 * dHdy) / det;
    float gradLen = length(surfGrad);
    if (gradLen > 2.2) surfGrad *= 2.2 / gradLen;
    return normalize(surfN - surfGrad * strength);
  }
`;

function createGeologicalLandmarkMaterial(
  styleId: number,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  caches?: LandmarkMaterialCaches
): THREE.ShaderMaterial {
  const cached = caches?.geoMats.get(styleId);
  if (cached) {
    return cached;
  }
  // Reuse the terrain's rock maps. The handle releases this material's
  // reference independently of the terrain and scattered outcrops.
  const stone = loadScan('cliff');
  disposables.push(stone);
  const uniforms: Record<string, THREE.IUniform> = {
    uStoneColor: stone.diffuse, uStoneNormal: stone.normal, uStoneParams: stone.params,
    uStoneBalance: stone.balance, uStoneResponse: stone.response,
    uTime: { value: 0 },
    uStyle: { value: styleId },
    uWaterLevel: { value: env.waterLevel },
    uWaterHaze: { value: env.water.haze },
    uWaterType: { value: new THREE.Vector2(env.water.volcanic, env.water.polar) },
    uWaterClipY: { value: env.waterLevel - 0.5 },
    uIsPlanarPass: { value: 0.0 },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
    uCloudDensity: { value: env.cloudDensity },
    uCloudBaseY: { value: env.cloudBaseY },
    uSunShadowMap: { value: env.fallbackShadowTex },
    uSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasSunShadow: { value: 0.0 },
    uShadowTapCount: { value: 9.0 },
    uAuroraIntensity: { value: env.auroraIntensity },
    uTwilightIce: { value: env.isTwilightRidge ? 1.0 : 0.0 },
    uEmberIntensity: { value: env.emberIntensity },
  };

  const mat = new THREE.ShaderMaterial({
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aPart;
      attribute float aArchT;
      attribute float aRockAO;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vPart;
      varying float vArchT;
      varying float vRockAO;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vPart = aPart;
        vArchT = aArchT;
        vRockAO = aRockAO;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStyle;
      uniform float uWaterLevel;
      uniform float uWaterClipY;
      uniform float uIsPlanarPass;
      ${LANDMARK_WATER_GLSL}
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uCloudDensity;
      uniform float uCloudBaseY;
      uniform float uAuroraIntensity;
      uniform float uTwilightIce;
      uniform float uEmberIntensity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vPart;
      varying float vArchT;
      varying float vRockAO;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${AERIAL_FOG_GLSL}
      ${SUBSURFACE_SCATTER_GLSL}
      ${SUN_SHADOW_PCF_GLSL}
      ${OUTCROP_GLSL}
      ${SANDSTONE_GLSL}

      float triFbm(vec3 wp, vec3 tw, float sc) {
        return
          fbm2Fast(wp.xy * sc) * tw.z +
          fbm2Fast(wp.zy * sc) * tw.x +
          fbm2Fast(wp.xz * sc) * tw.y;
      }

      float triCrag(vec3 wp, vec3 tw, float sc) {
        float cXY = ridgedNoise2(wp.xy * sc + vec2(0.0, wp.z * sc * 0.32));
        float cZY = ridgedNoise2(wp.zy * sc + vec2(wp.x * sc * 0.32, 0.0));
        float cXZ = ridgedNoise2(wp.xz * sc);
        return cXY * tw.z + cZY * tw.x + cXZ * tw.y;
      }

      float triCragRot(vec3 wp, vec3 tw, float sc) {
        mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
        float cXY = ridgedNoise2(rot * (wp.xy * sc) + vec2(0.0, wp.z * sc * 0.32));
        float cZY = ridgedNoise2(rot * (wp.zy * sc) + vec2(wp.x * sc * 0.32, 0.0));
        float cXZ = ridgedNoise2(rot * (wp.xz * sc));
        return cXY * tw.z + cZY * tw.x + cXZ * tw.y;
      }

      // 2D Hexagonal columnar basalt cleavage lattice:
      // returns vec4(jointCrack, cellHash, facetGradX, facetGradZ)
      vec4 evalHexBasalt(vec2 p) {
        vec2 sc = vec2(1.0, 1.7320508);
        vec2 mid = sc * 0.5;
        vec2 cellA = mod(p, sc) - mid;
        vec2 cellB = mod(p - mid, sc) - mid;
        vec2 gv = dot(cellA, cellA) < dot(cellB, cellB) ? cellA : cellB;
        vec2 cellCenter = p - gv;
        vec2 ag = abs(gv);
        float dHoriz = ag.x;
        float dDiag = dot(ag, normalize(sc));
        float hexEdge = max(dHoriz, dDiag);
        float joint = smoothstep(0.415, 0.495, hexEdge);
        float cid = hash12(floor(cellCenter * 2.0 + 0.5));
        vec2 fDir = dHoriz > dDiag
          ? vec2(gv.x >= 0.0 ? 1.0 : -1.0, 0.0)
          : vec2(gv.x >= 0.0 ? 0.5 : -0.5, gv.y >= 0.0 ? 0.8660254 : -0.8660254);
        float bevel = smoothstep(0.30, 0.49, hexEdge);
        return vec4(joint, cid, fDir.x * bevel, fDir.y * bevel);
      }

      ${RELIEF_GLSL}

      void main() {
        if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;
        vec3 smoothN = normalize(vWorldNormal);
        vec3 dPdx = dFdx(vWorldPos);
        vec3 dPdy = dFdy(vWorldPos);
        vec3 rawFace = cross(dPdx, dPdy);
        float rawFaceLen = length(rawFace);
        vec3 faceN = rawFaceLen > 1e-6 ? (rawFace / rawFaceLen) : smoothN;
        if (dot(faceN, smoothN) < 0.0) faceN = -faceN;

        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        // Blend sculpted angular triangle facets into base normal so natural arches read as chiseled rock/ice
        float facetFade = 1.0 - smoothstep(420.0, 1550.0, distToCam) * 0.42;
        float facetMix = uStyle < 0.5
          ? 0.40
          : (uStyle < 1.5 ? 0.42 : (uStyle < 2.5 ? 0.62 : (uStyle < 3.5 ? 0.44 : 0.34)));
        vec3 baseN = normalize(mix(smoothN, faceN, facetMix * facetFade));

        vec3 triW = pow(abs(baseN), vec3(4.0));
        triW /= max(triW.x + triW.y + triW.z, 0.0001);

        float broadN = fbm2Fast(vWorldPos.xz * 0.012);
        vec3 warpPos = vWorldPos + vec3((broadN - 0.5) * 14.0, (broadN - 0.5) * 8.0, (broadN - 0.5) * 14.0);
        float triBase = triFbm(warpPos, triW, 0.042);
        float triFracture = triCrag(warpPos * vec3(1.0, 0.62, 1.0), triW, 0.095);
        float triFine = triCrag(vWorldPos, triW, 0.24);
        float crevice = smoothstep(0.62, 0.94, triFracture);
        float aboveWater = uWaterLevel > -500.0 ? (vWorldPos.y - uWaterLevel) : 999.0;

        vec3 albedo = vec3(0.4);
        float roughness = 0.82;
        float specStrength = 0.14;
        float sssWeight = 0.0;
        vec3 sssTint = vec3(0.0);
        vec3 extraGlow = vec3(0.0);
        vec3 waterBounceLight = vec3(0.0);
        float fresnelBoost = 0.06;
        float derivHeight = triFine * 0.55 + triFracture * 0.45;
        float derivStrength = 0.18;
        vec3 extraNormalBias = vec3(0.0);

        if (uStyle < 0.5) {
          // ---- Style 0: ICE ARCH (Fractured Alpine Granite Abutments + Faceted Glacial Blue-White Ice + Crisp Snow Shelves) ----
          // Vertical joints and thin mineral beds cut across the load-bearing rock.
          float along = dot(vWorldPos.xz, vec2(0.79, -0.61));
          vec2 bed = vec2(along + vWorldPos.y * 0.21, vWorldPos.y - along * 0.16);
          bed += vec2(broadN * 3.6, triBase * 2.2);
          float granJoint = fbm2Fast(bed * vec2(0.37, 0.065));
          float granStrata = fbm2Fast(bed * vec2(0.073, 0.36));
          float granTone = smoothstep(0.18, 0.82, 0.58 * granJoint + 0.24 * granStrata + 0.18 * triBase);
          vec3 granCol = mix(vec3(0.115, 0.124, 0.155), vec3(0.45, 0.46, 0.48), granTone);

          // Faceted blue-white glacial ice keystone with crisp crystalline cleavage planes
          float iceBlend = clamp(smoothstep(0.16, 0.74, vPart + (triBase - 0.5) * 0.24), 0.0, 1.0);
          float iceCleavage = fbm2Fast(vec2(bed.x - bed.y * 0.51, bed.y) * vec2(0.39, 0.085));
          float iceVein = 1.0 - abs(granStrata * 2.0 - 1.0);
          float crystalFacet = smoothstep(0.74, 0.92, iceCleavage);
          // Compressed snow lenses bend into the ice. Suppress subpixel
          // layers during the approach, before filtering makes them sparkle.
          float layer = vWorldPos.y * 0.18 + dot(vWorldPos.xz, vec2(0.045, -0.03)) + broadN * 1.75 + 0.68 * triBase;
          float layerAA = 1.0 - smoothstep(0.13, 0.48, fwidth(layer));
          float snowLens = (1.0 - smoothstep(0.02, 0.14, abs(fract(layer) - 0.5))) * layerAA;
          vec3 iceDeep = mix(vec3(0.065, 0.275, 0.42), vec3(0.19, 0.22, 0.40), uTwilightIce);
          vec3 iceBright = vec3(0.71, 0.88, 0.95);
          vec3 iceCol = mix(iceDeep, iceBright, smoothstep(0.21, 0.85, iceCleavage * 0.74 + triBase * 0.26));
          iceCol = mix(iceCol, vec3(0.94, 0.985, 1.0), crystalFacet * 0.26 + snowLens * 0.14);
          iceCol *= 1.0 - smoothstep(0.79, 0.99, iceVein) * 0.08;
          albedo = mix(granCol, iceCol, iceBlend);

          // Crisp slope-driven alpine snow ledges anchored to flat granite/ice shelves
          float ledgeUp = max(baseN.y, faceN.y * 0.96);
          float topSnow = smoothstep(0.46, 0.78, ledgeUp + (triBase - 0.5) * 0.18) * smoothstep(-0.18, 0.42, vRockAO);
          vec3 snowCol = mix(vec3(0.80, 0.88, 0.96), vec3(0.96, 0.985, 1.0), 0.48 + 0.44 * triFine);
          albedo = mix(albedo, snowCol, topSnow * 0.88);

          roughness = mix(0.82, 0.12, iceBlend * (1.0 - topSnow * 0.72));
          specStrength = mix(0.12, 0.90, iceBlend * (1.0 - topSnow * 0.54));
          sssWeight = iceBlend * 0.52;
          sssTint = vec3(0.32, 0.70, 0.94);
          fresnelBoost = mix(0.10, 0.38, iceBlend);
          float shore = (1.0 - smoothstep(0.0, 32.0, aboveWater)) * (1.0 - smoothstep(0.08, 0.88, baseN.y));
          waterBounceLight = vec3(0.38, 0.68, 0.84) * (0.045 + 0.097 * shore);
          derivHeight = mix(granJoint * 0.55 + granStrata * 0.45, iceCleavage * 0.66 + iceVein * 0.40, iceBlend);
          derivStrength = mix(0.28, 0.26, topSnow);
          extraGlow += vec3(0.42, 0.76, 0.96) * crystalFacet * iceBlend * pow(clamp(1.0 - max(dot(baseN, V), 0.0), 0.0, 1.0), 2.8) * 0.22;
        } else if (uStyle < 1.5) {
          // ---- Style 1: KARST BRIDGE (Zhangjiajie Limestone Arch + Emerald Moss Crown + Matte Wet Seepage) ----
          float vertStreak = fbm2Fast(vec2((vWorldPos.x + vWorldPos.z) * 0.19, vWorldPos.y * 0.038));
          float strata = triFbm(vec3(warpPos.x * 0.26, warpPos.y * 1.45, warpPos.z * 0.26), triW, 0.055);
          // 2-octave close-range (< 150m) triplanar limestone fracture breakup fading smoothly past 150m
          float closeFade = 1.0 - smoothstep(120.0, 190.0, distToCam);
          float closeFracA = 0.5;
          float closeFracB = 0.5;
          if (closeFade > 0.005) {
            mat2 karstRot = mat2(0.8, -0.6, 0.6, 0.8);
            vec3 karstRotP = vec3(karstRot * vWorldPos.xy, vWorldPos.z);
            karstRotP.xz = karstRot * karstRotP.xz;
            closeFracA = triCragRot(vWorldPos, triW, 0.58);
            closeFracB = triFbm(karstRotP + vec3(7.3, -4.1, 11.7), triW, 1.24);
          }
          float closeFrac = clamp(closeFracA * 0.62 + closeFracB * 0.38, 0.0, 1.0);
          float closeCrack = smoothstep(0.60, 0.94, closeFracA) * closeFade;
          float microRough = (closeFracB - 0.5) * 0.22 * closeFade;

          vec3 limeDark = vec3(0.14, 0.16, 0.155);
          vec3 limeMid = vec3(0.36, 0.38, 0.35);
          vec3 limePale = vec3(0.56, 0.55, 0.48);
          vec3 karstRock = mix(limeDark, limeMid, clamp(triBase * 0.58 + strata * 0.42, 0.0, 1.0));
          karstRock = mix(karstRock, limePale, smoothstep(0.54, 0.88, triFine) * 0.38);
          karstRock *= 1.0 - crevice * 0.12;
          karstRock *= mix(1.0, 0.78 + 0.36 * closeFrac, closeFade * 0.75);
          karstRock *= 1.0 - closeCrack * 0.28;

          // Dark matte wet tropical seepage streaks weeping down limestone faces & underside soffit
          float wetSeep = smoothstep(0.46, 0.84, vertStreak) * (0.45 + 0.55 * (1.0 - smoothstep(-0.35, 0.35, baseN.y)));
          karstRock *= mix(1.0, 0.54, wetSeep * 0.75);

          // Velvety emerald jungle moss blanketing upper bridge crown & cliff ledges
          float mossMask = smoothstep(0.28, 0.68, baseN.y + (triBase - 0.48) * 0.32 + vPart * 0.25);
          vec3 mossDeep = vec3(0.045, 0.165, 0.055);
          vec3 mossSun = vec3(0.135, 0.32, 0.088);
          vec3 mossCol = mix(mossDeep, mossSun, clamp(triFine * 0.6 + broadN * 0.4, 0.0, 1.0));

          albedo = mix(karstRock, mossCol, mossMask * 0.92);
          float wetRough = clamp(mix(0.46, 0.60, closeFracB) + microRough * 0.35, 0.46, 0.60);
          float dryRough = clamp(0.76 + microRough, 0.66, 0.90);
          roughness = mix(mix(dryRough, wetRough, wetSeep), 0.88, mossMask);
          specStrength = mix(mix(0.12, 0.22, wetSeep), 0.05, mossMask);
          fresnelBoost = mix(0.06, 0.12, wetSeep * (1.0 - mossMask));
          derivHeight = strata * 0.55 + triFine * 0.45 + (closeFrac - 0.5) * 0.55 * closeFade - closeCrack * 0.26;
          derivStrength = mix(0.30, 0.08, mossMask);
        } else if (uStyle < 2.5) {
          // ---- Style 2: SEA ARCH (Hexagonal Columnar Volcanic Basalt + +8m Glossy Wet Tidal Spray + Lagoon Bounce + Lichen) ----
          vec2 hexCoord = vWorldPos.xz * 0.34 + vec2((broadN - 0.5) * 0.55, (0.5 - broadN) * 0.48);
          vec4 hexData = evalHexBasalt(hexCoord);
          float hexJoint = hexData.x;
          float colTone = hexData.y;
          // Horizontal stepped basalt cooling joints staggered per hexagonal column!
          float coolPhase = fract(vWorldPos.y * 0.23 + colTone * 3.9 + broadN * 0.65);
          float coolJoint = smoothstep(0.435, 0.50, abs(coolPhase - 0.5));
          float sideMask = clamp(1.0 - abs(baseN.y) * 0.78, 0.22, 1.0);
          float basaltCols = triCrag(vec3(vWorldPos.x * 1.65, vWorldPos.y * 0.18, vWorldPos.z * 1.65), triW, 0.16);
          float rockChip = triCrag(vWorldPos * 1.45, triW, 0.34);

          vec3 bObsidian = vec3(0.038, 0.044, 0.058);
          vec3 bMid = vec3(0.125, 0.138, 0.156);
          vec3 bHighlight = vec3(0.265, 0.262, 0.254);
          vec3 bIronRust = vec3(0.24, 0.185, 0.135);

          vec3 basalt = mix(bObsidian, bMid, clamp(triBase * 0.55 + colTone * 0.30 + basaltCols * 0.15, 0.0, 1.0));
          basalt = mix(basalt, bHighlight, smoothstep(0.50, 0.88, basaltCols * 0.62 + rockChip * 0.38) * 0.52);
          // Subtle oxidized volcanic iron staining on high windward crags
          float ironMask = smoothstep(14.0, 48.0, aboveWater) * smoothstep(0.52, 0.86, triBase) * (1.0 - hexJoint);
          basalt = mix(basalt, bIronRust, ironMask * 0.26);
          // Deep crisp hexagonal cleavage cracks & stepped horizontal cooling breaks
          basalt *= 1.0 - crevice * 0.46;
          basalt *= 1.0 - hexJoint * sideMask * 0.58;
          basalt *= 1.0 - coolJoint * 0.44;
          // Per-column volcanic mineral albedo contrast
          basalt *= 0.84 + 0.32 * colTone;

          // Wind-sculpted high-crown coastal volcanic lichen flecks (golden-olive lichen + dark cliff moss on upper steps)
          float windLichenN = ridgedNoise2(vec2(vWorldPos.x * 0.19 + vWorldPos.z * 0.08, vWorldPos.z * 0.26));
          float crownUp = smoothstep(0.42, 0.78, max(baseN.y, faceN.y * 0.94));
          float crownAlt = smoothstep(22.0, 46.0, aboveWater);
          float lichenFleck = crownAlt * crownUp * smoothstep(0.42, 0.78, windLichenN * 0.65 + triFine * 0.35);
          vec3 lichenGold = vec3(0.34, 0.36, 0.14);
          vec3 cliffMoss = vec3(0.085, 0.195, 0.082);
          vec3 crownBio = mix(cliffMoss, lichenGold, smoothstep(0.38, 0.78, rockChip));
          basalt = mix(basalt, crownBio, lichenFleck * 0.68);

          // Rich dark glossy wet tidal spray zone (0..+8.5m above ocean) + animated rising wave-splash wet line!
          float surgeWave =
            sin(uTime * 2.1 + vWorldPos.x * 0.14 + vWorldPos.z * 0.12) * 0.85 +
            cos(uTime * 1.35 - vWorldPos.x * 0.09 + vWorldPos.z * 0.17) * 0.48 +
            (triFine - 0.45) * 1.85;
          float tideH = aboveWater - surgeWave;
          float wetBand = (1.0 - smoothstep(1.8, 8.6, tideH)) * smoothstep(-10.0, -1.2, tideH);
          float drenchCore = (1.0 - smoothstep(0.3, 4.8, tideH)) * smoothstep(-10.0, -0.8, tideH);
          float sprayBand = clamp(max(wetBand, drenchCore), 0.0, 1.0);
          // Subtle pale barnacle & sea-salt mineral line right above surge (+1.5..+4.4m)
          float saltRim = (1.0 - smoothstep(1.7, 4.4, tideH)) * smoothstep(0.6, 1.6, tideH) * smoothstep(0.50, 0.84, rockChip);
          basalt = mix(basalt, vec3(0.30, 0.32, 0.31), saltRim * 0.18);
          // Deep glossy obsidian-wet darkening across tidal spray band (0..+8.5m)
          basalt *= mix(1.0, 0.24, clamp(wetBand * 0.86 + drenchCore * 0.14, 0.0, 1.0));
          basalt = mix(basalt, basalt * vec3(0.84, 0.96, 1.08), wetBand * 0.56);

          // Crisp lacy sea-foam splash wisps broken up by high-frequency vertical noise & wave-height modulation!
          float foamLaceA = ridgedNoise2(vWorldPos.xz * 0.42 + vec2(uTime * 0.36, -uTime * 0.28));
          float foamLaceB = vnoise2(vWorldPos.xz * 1.35 - vec2(uTime * 0.48, uTime * 0.24));
          float foamVertHi = vnoise2(vec2(vWorldPos.x * 1.25 + vWorldPos.z * 0.95, aboveWater * 2.35 - uTime * 0.58));
          float foamVertMid = ridgedNoise2(vec2(vWorldPos.x * 0.72 - vWorldPos.z * 0.88, aboveWater * 1.45 + uTime * 0.32));
          float waveMod = clamp(
            0.22 + 0.78 * smoothstep(-0.65, 1.05, sin(uTime * 2.3 + vWorldPos.x * 0.16 - vWorldPos.z * 0.13) + 0.65 * (foamVertMid - 0.45)),
            0.0,
            1.0
          );
          float tideHBreak = tideH + (foamVertHi - 0.5) * 1.65 + (foamVertMid - 0.5) * 1.15;
          float splashCrest = (1.0 - smoothstep(0.08, 2.25, abs(tideHBreak - 0.82))) * waveMod;
          float waterContact = (1.0 - smoothstep(-0.22, 0.95, tideHBreak)) * smoothstep(-2.1, -0.35, tideHBreak);
          float foamDrive = foamLaceA * 0.34 + foamLaceB * 0.26 + foamVertHi * 0.24 + foamVertMid * 0.16 + hexJoint * 0.18 + waterContact * 0.24;
          float splashLine = clamp(
            max(splashCrest * smoothstep(0.42, 0.84, foamDrive), waterContact * smoothstep(0.36, 0.76, foamDrive) * 0.72),
            0.0,
            1.0
          );
          vec3 seaFoamCol = vec3(0.94, 0.99, 1.0);
          albedo = mix(basalt, seaFoamCol, splashLine * 0.78);

          // Turquoise coral-lagoon upward caustic bounce light kissing wet tidal basalt & overhanging sea-cave soffit!
          float causticShim = 0.74 + 0.26 * sin(vWorldPos.x * 0.38 + uTime * 1.9) * cos(vWorldPos.z * 0.38 - uTime * 1.6);
          float soffitUpMask = (1.0 - smoothstep(-0.58, 0.38, baseN.y));
          float lagoonBounce = (1.0 - smoothstep(0.0, 26.0, max(aboveWater, 0.0))) * (0.34 + 0.66 * soffitUpMask);
          float sprayBounce = sprayBand * (0.52 + 0.48 * (1.0 - abs(baseN.y)));
          waterBounceLight = vec3(0.055, 0.44, 0.52) * max(lagoonBounce * 0.92, sprayBounce * 0.76) * causticShim;

          roughness = mix(0.86, 0.075, sprayBand * 0.96 * (1.0 - splashLine * 0.86));
          specStrength = mix(0.14, 0.96, sprayBand * (1.0 - splashLine * 0.82));
          fresnelBoost = mix(0.08, 0.60, sprayBand * (1.0 - splashLine * 0.72));
          derivHeight = basaltCols * 0.42 + rockChip * 0.34 - hexJoint * 0.52 * sideMask - coolJoint * 0.38;
          derivStrength = 0.34 * (1.0 - splashLine * 0.55);
          extraNormalBias = vec3(hexData.z * sideMask * 0.55, (coolPhase - 0.5) * coolJoint * 0.45, hexData.w * sideMask * 0.55);
        } else if (uStyle < 3.5) {
          // ---- Style 3: DESERT ARCH (cross-bedded iron-rich sandstone) ----
          float pixelM = max(length(dPdx), length(dPdy));
          vec4 sandBeds = sandstoneBeds(vWorldPos, broadN, triFracture, pixelM);
          float bandA = sandBeds.x;
          float bandB = sandBeds.y;
          float bedJoint = sandBeds.z;
          float varnish = sandBeds.w;
          float vertJoint = smoothstep(0.75, 0.95, varnish) * smoothstep(0.43, 0.89, triBase)
            * (1.0 - smoothstep(0.38, 1.80, pixelM));

          // Rotated 2-octave close-range (< 150m) triplanar sandstone fracture breakup & grain relief
          float sandCloseFade = 1.0 - smoothstep(85.0, 150.0, distToCam);
          float sandCloseA = 0.5;
          float sandCloseB = 0.5;
          if (sandCloseFade > 0.005) {
            mat2 sandRot = mat2(0.8, -0.6, 0.6, 0.8);
            vec3 sandRotA = vec3(vWorldPos.x * 0.92, vWorldPos.y * 1.38, vWorldPos.z * 0.92);
            sandRotA.xz = sandRot * sandRotA.xz;
            vec3 sandRotB = vec3(sandRot * vWorldPos.xy, vWorldPos.z);
            sandRotB.xz = sandRot * sandRotB.xz;
            sandCloseA = triCragRot(sandRotA, triW, 0.56);
            sandCloseB = triFbm(sandRotB + vec3(-5.7, 3.4, 9.2), triW, 1.28);
          }
          float sandCloseFrac = clamp(sandCloseA * 0.58 + sandCloseB * 0.42, 0.0, 1.0);
          float sandCloseCrack = smoothstep(0.62, 0.94, sandCloseA) * sandCloseFade;
          float sandMicroRough = (sandCloseB - 0.5) * 0.18 * sandCloseFade;

          vec3 sandCol = mix(vec3(0.328, 0.105, 0.063), vec3(0.695, 0.308, 0.137), bandA);
          sandCol = mix(sandCol, vec3(0.87, 0.575, 0.325), bandB * 0.78);
          sandCol *= 0.97 + 0.32 * (triBase - 0.5) + 0.16 * (triFine - 0.5);
          sandCol *= 1.0 - crevice * 0.44;
          sandCol *= 1.0 - bedJoint * 0.16;
          sandCol *= 1.0 - vertJoint * 0.30;
          sandCol *= mix(1.0, 0.80 + 0.36 * sandCloseFrac, sandCloseFade * 0.78);
          sandCol *= 1.0 - sandCloseCrack * 0.26;
          // Dark vertical manganese desert varnish streaks on wind-sheltered flanks
          sandCol *= mix(1.0, 0.59, varnish * 0.81 * (1.0 - abs(baseN.y)));

          // Subtle pale sand dusting settled on flat top caprock shelves
          float sandCap = smoothstep(0.62, 0.90, max(baseN.y, faceN.y * 0.94)) * smoothstep(0.42, 0.80, triBase);
          albedo = mix(sandCol, vec3(0.87, 0.65, 0.39), sandCap * 0.40);
          roughness = clamp(0.87 + sandMicroRough, 0.74, 0.96);
          specStrength = 0.09;
          float volMix = smoothstep(0.10, 0.55, uEmberIntensity);
          if (volMix > 0.001) {
            vec3 basaltDark = vec3(0.055, 0.052, 0.058);
            vec3 basaltMid = vec3(0.16, 0.145, 0.14);
            vec3 basaltCol = mix(basaltDark, basaltMid, clamp(triBase * 0.62 + triFine * 0.38, 0.0, 1.0));
            basaltCol *= 1.0 - crevice * 0.46;
            basaltCol *= 1.0 - bedJoint * 0.28;
            basaltCol *= 1.0 - vertJoint * 0.36;
            basaltCol *= mix(1.0, 0.82 + 0.34 * sandCloseFrac, sandCloseFade * 0.65);
            basaltCol *= 1.0 - sandCloseCrack * 0.24;
            albedo = mix(albedo, basaltCol, volMix);
            roughness = mix(roughness, clamp(0.48 + sandMicroRough * 0.75, 0.36, 0.66), volMix);
            specStrength = mix(0.09, 0.28, volMix);
            float crackVein = smoothstep(0.74, 0.96, max(max(crevice, vertJoint), bedJoint * 0.86));
            float veinPulse = 0.72 + 0.28 * sin(uTime * 1.85 + broadN * 6.283 + vWorldPos.y * 0.08);
            extraGlow += mix(vec3(0.92, 0.16, 0.02), vec3(1.42, 0.48, 0.08), crackVein) * crackVein * veinPulse * 0.42 * volMix * uEmberIntensity;
          }
          derivHeight = bandB * 0.48 + triFine * 0.28 - bedJoint * 0.36 - vertJoint * 0.28 + (sandCloseFrac - 0.5) * 0.58 * sandCloseFade - sandCloseCrack * 0.28;
          derivStrength = 0.32 + 0.08 * sandCloseFade;
          extraNormalBias = vec3(0.0, (triFine - 0.5) * bedJoint * 0.23, 0.0);
        } else {
          // ---- Style 4: VOLCANO VENT (Scorched Volcanic Caldera Rim & Glowing Geothermal Fissures) ----
          vec3 charDark = vec3(0.045, 0.045, 0.052);
          vec3 ashMid = vec3(0.14, 0.135, 0.13);
          vec3 sulfurCrust = vec3(0.46, 0.41, 0.22);
          albedo = mix(charDark, ashMid, triBase * 0.72 + triFine * 0.28);
          float sulfurMask = smoothstep(0.55, 0.88, triFine) * smoothstep(0.25, 0.75, vPart) * smoothstep(0.15, 0.65, baseN.y);
          albedo = mix(albedo, sulfurCrust, sulfurMask * 0.42);
          albedo *= 1.0 - crevice * 0.46;
          roughness = 0.88;
          specStrength = 0.08;

          // Deep glowing geothermal magma fissures inside the sunken caldera bowl & pulsing rim veins!
          float fissureCrack = smoothstep(0.56, 0.92, triCrag(vWorldPos * 1.15, triW, 0.14));
          float rimVein = smoothstep(0.68, 0.95, triCrag(vWorldPos * 0.72 + vec3(4.1, 0.0, -2.7), triW, 0.18));
          float pulseA = 0.72 + 0.28 * sin(uTime * 1.45 + broadN * 6.283);
          float pulseB = 0.68 + 0.32 * sin(uTime * 2.65 - vArchT * 9.0 + broadN * 4.0);
          float emberBoost = 1.0 + uEmberIntensity * 1.25;
          float throatMask = smoothstep(0.28, 0.88, vPart) * fissureCrack;
          float collarMask = smoothstep(0.10, 0.45, vPart) * (1.0 - smoothstep(0.62, 0.95, vArchT)) * rimVein;
          vec3 throatLava = mix(vec3(0.95, 0.18, 0.02), vec3(1.52, 0.62, 0.12), fissureCrack) * throatMask * pulseA;
          vec3 rimLava = mix(vec3(0.92, 0.14, 0.02), vec3(1.42, 0.46, 0.08), rimVein) * collarMask * pulseB * 0.85;
          extraGlow = (throatLava + rimLava) * emberBoost;
          derivHeight = triFracture * 0.6 + triFine * 0.4;
          derivStrength = 0.28;
        }

        // ---- Triplanar + Screen-Space Fragment Derivative Micro-Normal Crag & Cleavage Relief ----
        float detailFade = 1.0 - smoothstep(280.0, 1500.0, distToCam);
        // Differentiate the existing height field once. A full triplanar
        // sample at each of four neighbours used to supply this relief.
        vec3 N = normalize(baseN + extraNormalBias * detailFade);
        N = perturbNormalDeriv(vWorldPos, N, derivHeight + 0.65 * triFine, derivStrength * detailFade);
        vec3 stoneColor = albedo;
        vec3 stoneNormal = N;
        // Large cliffs remain prominent well beyond the loose boulders'
        // detail range. The texture gradients still use the same metre scale.
        weatherOutcrop(vWorldPos, faceN, distToCam * 0.35, broadN, stoneColor, stoneNormal);
        float stoneWeight = uStyle < 0.5 ? mix(0.90, 0.32, smoothstep(0.12, 0.56, vPart)) : 0.64;
        albedo = mix(albedo, stoneColor, stoneWeight);
        N = normalize(mix(N, stoneNormal, stoneWeight));

        // ---- Daylight PBR Lighting + Live Cloud Shadow + Vogel PCF Real Sun Shadow + Ambient Occlusion ----
        float cloudShadow = evalCloudShadow(vWorldPos.xz, vWorldPos.y, uSunDir, uTime, uCloudDensity, uCloudBaseY);
        float sunShadow = evalRealSunShadowPCF(vWorldPos, baseN, uSunDir, distToCam);
        float totalSunVis = cloudShadow * sunShadow;
        float ndl = max(dot(N, uSunDir), 0.0);
        float macroVis = smoothstep(-0.18, 0.26, dot(baseN, uSunDir));
        float ao = clamp(0.46 + 0.54 * vRockAO, 0.34, 1.0);
        vec3 sunKey = uSunColor * (ndl * 1.62 * totalSunVis * mix(0.26, 1.0, macroVis));
        vec3 skyFill = mix(uSkyHorizon, uSkyZenith, 0.46) * 0.72;
        vec3 hemiFill = mix(uGroundBounce * 0.62, skyFill, N.y * 0.5 + 0.5) * ao;
        if (uStyle > 0.5 && uStyle < 2.5) {
          // Wet stone receives diffuse horizon light from the open lagoon.
          hemiFill += vec3(0.072, 0.089, 0.094) * ao;
        }

        vec3 H = normalize(uSunDir + V);
        float specExp = mix(14.0, 128.0, clamp(1.0 - roughness, 0.0, 1.0));
        float spec = pow(max(dot(N, H), 0.0), specExp) * specStrength * totalSunVis * macroVis;
        float fresnel = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 4.0);

        vec3 lit = albedo * (hemiFill + sunKey * (0.68 + 0.32 * ao) + waterBounceLight);
        lit += uSunColor * spec * 0.88;
        lit += mix(uSkyHorizon, uHazeColor, 0.45) * fresnel * fresnelBoost * ao;
        lit += waterBounceLight * (0.14 + 0.24 * fresnel);

        // Glacial ice physical turquoise Beer-Lambert SSS (toned down Borealis aurora rim, zero neon magenta)
        if (sssWeight > 0.01) {
          float iceThick = mix(2.5, 0.42, clamp(vPart * 0.78 + crevice * 0.22, 0.0, 1.0));
          float aurWeight = uAuroraIntensity * mix(0.32, 0.08, uTwilightIce);
          vec3 iceSSS = evalGlacierIceSSS(N, V, uSunDir, uSunColor, iceThick, clamp(1.0 - crevice * 0.65, 0.15, 1.0), totalSunVis, aurWeight);
          lit += mix(sssTint * 0.18, iceSSS, 0.88) * sssWeight * (0.72 + 0.28 * ao);
        }
        if (uAuroraIntensity > 0.01 && uStyle < 0.5) {
          float aurWave = 0.5 + 0.5 * sin(vWorldPos.x * 0.015 + uTime * 0.52 + sin(vWorldPos.z * 0.012 - uTime * 0.22));
          vec3 aurCol = mix(vec3(0.20, 0.78, 0.68), vec3(0.42, 0.62, 0.86), aurWave);
          vec3 twilightQuartzRim = mix(vec3(0.50, 0.58, 0.74), vec3(0.68, 0.74, 0.86), aurWave);
          vec3 iceRimCol = mix(aurCol, twilightQuartzRim, uTwilightIce);
          float rimStrength = mix(0.08, 0.06, uTwilightIce);
          lit += iceRimCol * (0.14 + 0.48 * fresnel + 0.22 * max(N.y, 0.0)) * uAuroraIntensity * rimStrength;
        }
        if (uEmberIntensity > 0.01 && (uStyle > 3.5 || (uStyle > 2.5 && uStyle < 3.5))) {
          float emberPart = (uStyle > 2.5 && uStyle < 3.5) ? max(vPart, 0.55) : vPart;
          lit += vec3(0.95, 0.34, 0.08) * (0.25 + 0.75 * (1.0 - smoothstep(-0.5, 0.35, N.y))) * uEmberIntensity * 0.24 * emberPart;
        }

        // Unified analytical height-stratified volumetric aerial fog (onset > 420m, matching terrain/water)
        float totalHaze = clamp(1.0 - exp(-evalAerialOpticalDepth(cameraPosition.y, vWorldPos.y, distToCam, 420.0, uHazeDensity * 0.82, uValleyBaseY, 115.0)), 0.0, 0.78);
        vec3 skyAerial = evalRayleighMieSky(
          vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
        vec3 finalCol = evalAerialVolumetricFog(
          min(lit, vec3(0.93)),
          cameraPosition,
          vWorldPos,
          uSunDir,
          uSunColor,
          midAerialTint,
          skyAerial,
          uHazeDensity * 0.82,
          uValleyBaseY,
          115.0,
          420.0,
          cloudShadow,
          uDustFactor,
          0.78
        );
        // Disciplined daylight ceiling (< 0.94) + controlled volcanic caldera ember vein warmth
        finalCol = min(finalCol, vec3(0.93)) + extraGlow * (1.0 - totalHaze * 0.65);
        gl_FragColor = vec4(submergedColor(finalCol, distToCam, uWaterLevel, uIsPlanarPass), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(mat);
  timeUniforms.push(uniforms);
  shadowUniforms.push(uniforms);
  if (caches) {
    caches.geoMats.set(styleId, mat);
    caches.planarClipUniforms.push(uniforms);
  }
  return mat;
}

// ============================================================================
// 1B. Unified Terrain-Matched Architectural Landmark PBR Shader
//     Used by observatory_dome, ocean_rig & solar_array so metallic, painted-steel,
//     concrete & glass structures share identical evalCloudShadow, 3x3 PCF sun shadows,
//     and exponential valleyMist + skyAerial perspective with the surrounding terrain!
// ============================================================================

interface ArchitecturalPbrOptions {
  color: number | THREE.Color;
  roughness: number;
  metalness: number;
  emissive?: THREE.Color;
  side?: THREE.Side;
  weathering?:
    | 'none'
    | 'marine_steel'
    | 'marine_hull'
    | 'helipad_deck'
    | 'marine_white'
    | 'alpine_granite_concrete';
}

function createArchitecturalLandmarkMaterial(
  opts: ArchitecturalPbrOptions,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  caches?: LandmarkMaterialCaches
): THREE.ShaderMaterial {
  const baseColor = opts.color instanceof THREE.Color ? opts.color.clone() : new THREE.Color(opts.color);
  const emissiveColor = opts.emissive ? opts.emissive.clone() : new THREE.Color(0, 0, 0);
  const weatherMode =
    opts.weathering === 'marine_steel'
      ? 1.0
      : opts.weathering === 'marine_hull'
        ? 2.0
        : opts.weathering === 'helipad_deck'
          ? 3.0
          : opts.weathering === 'marine_white'
            ? 4.0
            : opts.weathering === 'alpine_granite_concrete'
              ? 5.0
              : 0.0;
  const cacheKey = `${baseColor.getHexString()}|${clamp(opts.roughness, 0.06, 0.98).toFixed(3)}|${clamp(opts.metalness, 0.0, 1.0).toFixed(3)}|${emissiveColor.r.toFixed(3)},${emissiveColor.g.toFixed(3)},${emissiveColor.b.toFixed(3)}|${opts.side ?? THREE.FrontSide}|${weatherMode}`;
  const cached = caches?.archMats.get(cacheKey);
  if (cached) {
    return cached;
  }

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uBaseColor: { value: baseColor },
    uRoughness: { value: clamp(opts.roughness, 0.06, 0.98) },
    uMetalness: { value: clamp(opts.metalness, 0.0, 1.0) },
    uEmissive: { value: emissiveColor },
    uWeatherMode: { value: weatherMode },
    uWaterLevel: { value: env.waterLevel },
    uWaterHaze: { value: env.water.haze },
    uWaterType: { value: new THREE.Vector2(env.water.volcanic, env.water.polar) },
    uWaterClipY: { value: env.waterLevel - 0.5 },
    uIsPlanarPass: { value: 0.0 },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
    uCloudDensity: { value: env.cloudDensity },
    uCloudBaseY: { value: env.cloudBaseY },
    uSunShadowMap: { value: env.fallbackShadowTex },
    uSunShadowMatrix: { value: new THREE.Matrix4() },
    uHasSunShadow: { value: 0.0 },
    uShadowTapCount: { value: 9.0 },
  };

  const mat = new THREE.ShaderMaterial({
    fog: false,
    side: opts.side ?? THREE.FrontSide,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        vec3 localPos = position;
        vec3 localNorm = normal;
        #ifdef USE_INSTANCING
          localPos = (instanceMatrix * vec4(localPos, 1.0)).xyz;
          mat3 im = mat3(instanceMatrix);
          mat3 instNormalMat = mat3(
            cross(im[1], im[2]),
            cross(im[2], im[0]),
            cross(im[0], im[1])
          );
          localNorm = normalize(instNormalMat * localNorm);
        #endif
        vec4 wp = modelMatrix * vec4(localPos, 1.0);
        vWorldPos = wp.xyz;
        mat3 mm = mat3(modelMatrix);
        mat3 worldNormMat = mat3(
          cross(mm[1], mm[2]),
          cross(mm[2], mm[0]),
          cross(mm[0], mm[1])
        );
        vWorldNormal = normalize(worldNormMat * localNorm);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uBaseColor;
      uniform float uRoughness;
      uniform float uMetalness;
      uniform vec3 uEmissive;
      uniform float uWeatherMode;
      uniform float uWaterLevel;
      uniform float uWaterClipY;
      uniform float uIsPlanarPass;
      ${LANDMARK_WATER_GLSL}
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uCloudDensity;
      uniform float uCloudBaseY;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${AERIAL_FOG_GLSL}
      ${SUN_SHADOW_PCF_GLSL}

      void main() {
        if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;
        vec3 N = normalize(vWorldNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);
        vec3 viewDir = -V;

        // Subtle architectural surface patination / brushed-metal grain
        float grain = fbm2Fast(vWorldPos.xz * 0.22 + vec2(vWorldPos.y * 0.18));
        vec3 surfaceAlbedo = uBaseColor * mix(0.95 + 0.10 * grain, 0.90 + 0.18 * grain, uRoughness);
        float effRough = uRoughness;
        float effMetal = uMetalness;

        if (uWeatherMode > 0.5) {
          float aboveWater = uWaterLevel > -500.0 ? (vWorldPos.y - uWaterLevel) : 999.0;
          float fineRustN = fbm2Fast(vWorldPos.xz * 0.55 + vec2(vWorldPos.y * 0.42));
          float streakN = ridgedNoise2(vec2((vWorldPos.x + vWorldPos.z) * 0.36, vWorldPos.y * 0.095));
          float plateX = smoothstep(0.46, 0.50, abs(fract(vWorldPos.x * 0.38) - 0.5));
          float plateZ = smoothstep(0.46, 0.50, abs(fract(vWorldPos.z * 0.38) - 0.5));
          float plateY = smoothstep(0.45, 0.50, abs(fract(vWorldPos.y * 0.44) - 0.5));
          float panelSeam = max(plateY, max(plateX, plateZ) * (1.0 - abs(N.y) * 0.5));

          vec3 rustOxide = vec3(0.32, 0.125, 0.055);
          vec3 saltChalk = vec3(0.76, 0.79, 0.80);

          float weatherReliefH = fineRustN * 0.55 - panelSeam * 0.65;
          float weatherReliefStrength = 0.12;

          if (uWeatherMode < 1.5) {
            // Mode 1: Dark slate-navy offshore structural steel + rust-oxide streaks + waterline biofouling!
            float rustPatch = smoothstep(0.54, 0.86, fineRustN * 0.55 + streakN * 0.45);
            surfaceAlbedo = mix(surfaceAlbedo, rustOxide, rustPatch * 0.46);
            surfaceAlbedo *= 1.0 - panelSeam * 0.26;
            // Sea-salt mineral dry-spray bloom in mid-air zone (+4..+16m)
            float saltZone = (1.0 - smoothstep(5.0, 18.0, aboveWater)) * smoothstep(2.0, 5.5, aboveWater) * smoothstep(0.55, 0.85, grain);
            surfaceAlbedo = mix(surfaceAlbedo, saltChalk, saltZone * 0.22);
            // Dark olive-charcoal algae/barnacle biofouling + wet splash sheen at waterline (-5..+4.2m)!
            float bioBand = (1.0 - smoothstep(0.2, 4.2, aboveWater)) * smoothstep(-6.0, -0.5, aboveWater);
            vec3 bioFoul = mix(vec3(0.032, 0.068, 0.048), vec3(0.075, 0.105, 0.055), fineRustN);
            surfaceAlbedo = mix(surfaceAlbedo, bioFoul, bioBand * 0.82);
            effRough = mix(mix(effRough, 0.88, rustPatch * 0.55), 0.16, bioBand * 0.86);
            effMetal = mix(effMetal, 0.18, max(rustPatch * 0.65, bioBand * 0.85));
          } else if (uWeatherMode < 2.5) {
            // Mode 2: Salt-weathered burnt-ochre 1979 industrial hull & bulkhead steel
            float corrRib = 0.5 + 0.5 * sin((vWorldPos.x + vWorldPos.z) * 5.2);
            float rustDrip = smoothstep(0.50, 0.84, streakN * 0.65 + fineRustN * 0.35) * (1.0 - abs(N.y) * 0.7);
            float saltFade = smoothstep(0.56, 0.88, grain * 0.65 + fineRustN * 0.35);
            surfaceAlbedo *= 0.88 + 0.16 * corrRib * (1.0 - abs(N.y));
            surfaceAlbedo = mix(surfaceAlbedo, rustOxide * 0.82, rustDrip * 0.42);
            surfaceAlbedo = mix(surfaceAlbedo, mix(surfaceAlbedo, saltChalk, 0.32), saltFade * 0.34);
            surfaceAlbedo *= 1.0 - panelSeam * 0.24;
            effRough = clamp(effRough + rustDrip * 0.28 + saltFade * 0.16, 0.28, 0.94);
          } else if (uWeatherMode < 3.5) {
            // Mode 3: Weathered oil-stained industrial helipad non-skid deck grating
            float grate = max(
              smoothstep(0.40, 0.50, abs(fract(vWorldPos.x * 1.4) - 0.5)),
              smoothstep(0.40, 0.50, abs(fract(vWorldPos.z * 1.4) - 0.5))
            );
            float oilPatch = smoothstep(0.38, 0.78, fbm2Fast(vWorldPos.xz * 0.24 + vec2(4.2, -3.1)));
            float scuff = smoothstep(0.56, 0.86, ridgedNoise2(vWorldPos.xz * 0.65));
            surfaceAlbedo *= mix(1.0, 0.52, oilPatch * 0.68);
            surfaceAlbedo = mix(surfaceAlbedo, vec3(0.36, 0.39, 0.41), scuff * 0.22);
            surfaceAlbedo *= 1.0 - grate * 0.18 - panelSeam * 0.22;
            effRough = mix(0.84, 0.32, oilPatch * 0.65);
          } else if (uWeatherMode < 4.5) {
            // Mode 4: Salt-weathered marine off-white painted steel (bulkheads & lighthouse bands)
            float weep = smoothstep(0.55, 0.88, streakN * 0.62 + fineRustN * 0.38) * (1.0 - abs(N.y) * 0.65);
            float grime = smoothstep(0.42, 0.82, grain);
            surfaceAlbedo = mix(surfaceAlbedo, vec3(0.62, 0.64, 0.63), grime * 0.32);
            surfaceAlbedo = mix(surfaceAlbedo, rustOxide * 1.15, weep * 0.34);
            surfaceAlbedo *= 1.0 - panelSeam * 0.22;
            effRough = clamp(effRough + weep * 0.24 + grime * 0.14, 0.24, 0.92);
          } else {
            // Mode 5: Weathered dark alpine granite-concrete (#2f353e-#484f58) with triplanar rock weathering
            vec3 triW = pow(abs(N), vec3(4.0));
            triW /= max(triW.x + triW.y + triW.z, 0.0001);
            float triMacro =
              fbm2Fast(vWorldPos.xy * 0.052) * triW.z +
              fbm2Fast(vWorldPos.zy * 0.052) * triW.x +
              fbm2Fast(vWorldPos.xz * 0.052) * triW.y;
            float triCrag =
              ridgedNoise2(vWorldPos.xy * 0.125 + vec2(0.0, vWorldPos.z * 0.04)) * triW.z +
              ridgedNoise2(vWorldPos.zy * 0.125 + vec2(vWorldPos.x * 0.04, 0.0)) * triW.x +
              ridgedNoise2(vWorldPos.xz * 0.125) * triW.y;
            float triChip =
              ridgedNoise2(vWorldPos.xy * 0.28) * triW.z +
              ridgedNoise2(vWorldPos.zy * 0.28) * triW.x +
              ridgedNoise2(vWorldPos.xz * 0.28) * triW.y;
            float rockCrevice = smoothstep(0.60, 0.92, triCrag);
            float freezeStreak = smoothstep(0.48, 0.84, streakN * 0.62 + fineRustN * 0.38) * (1.0 - abs(N.y) * 0.72);
            vec3 graniteDeep = uBaseColor * vec3(0.62, 0.65, 0.70);
            vec3 graniteWeathered = uBaseColor * vec3(1.28, 1.30, 1.32);
            surfaceAlbedo = mix(graniteDeep, uBaseColor, clamp(triMacro * 0.64 + triChip * 0.36, 0.0, 1.0));
            surfaceAlbedo = mix(surfaceAlbedo, graniteWeathered, smoothstep(0.52, 0.88, triChip * 0.6 + triMacro * 0.4) * 0.52);
            surfaceAlbedo *= 1.0 - rockCrevice * 0.42;
            surfaceAlbedo *= 1.0 - freezeStreak * 0.28;
            surfaceAlbedo *= 1.0 - panelSeam * 0.18;
            effRough = clamp(mix(0.84, 0.96, triMacro * 0.55 + rockCrevice * 0.45), 0.78, 0.97);
            effMetal = 0.04;
            weatherReliefH = triCrag * 0.56 + triChip * 0.32 - panelSeam * 0.34;
            weatherReliefStrength = 0.24;
          }

          // Subtle micro-normal weathering relief on marine steel, corrugated plates & alpine granite-concrete
          float wDetailFade = 1.0 - smoothstep(180.0, 920.0, distToCam);
          vec3 dPdx = dFdx(vWorldPos);
          vec3 dPdy = dFdy(vWorldPos);
          vec3 r1 = cross(dPdy, N);
          vec3 r2 = cross(N, dPdx);
          float det = dot(dPdx, r1);
          if (abs(det) > 1e-6) {
            vec3 sg = (r1 * dFdx(weatherReliefH) + r2 * dFdy(weatherReliefH)) / det;
            float sLen = length(sg);
            if (sLen > 1.5) sg *= 1.5 / sLen;
            N = normalize(N - sg * weatherReliefStrength * wDetailFade);
          }
        }

        float cloudShadow = evalCloudShadow(vWorldPos.xz, vWorldPos.y, uSunDir, uTime, uCloudDensity, uCloudBaseY);
        float sunShadow = evalRealSunShadowPCF(vWorldPos, N, uSunDir, distToCam);
        float totalSunVis = cloudShadow * sunShadow;

        float ndl = max(dot(N, uSunDir), 0.0);
        float ndv = max(dot(N, V), 0.0);
        vec3 F0 = mix(vec3(0.04), surfaceAlbedo, effMetal);
        vec3 F = F0 + (max(vec3(1.0 - effRough), F0) - F0) * pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0);
        vec3 diffuseCol = surfaceAlbedo * (1.0 - effMetal * 0.80);

        vec3 sunKey = uSunColor * (ndl * 1.54 * totalSunVis);
        vec3 skyFill = mix(uSkyHorizon, uSkyZenith, 0.48) * 0.74;
        vec3 hemiFill = mix(uGroundBounce * 0.58, skyFill, N.y * 0.5 + 0.5);

        // Climate-matched Rayleigh+Mie sky reflection on brushed titanium, glass viewports & marine steel
        vec3 R = reflect(-V, N);
        vec3 skyRefl = evalRayleighMieSky(
          vec3(R.x, max(R.y, 0.02), R.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        float envSpecWeight = mix(0.18, 0.88, 1.0 - effRough);
        vec3 envRefl = skyRefl * F * envSpecWeight * (0.52 + 0.48 * cloudShadow);

        vec3 H = normalize(uSunDir + V);
        float specExp = mix(18.0, 168.0, 1.0 - effRough);
        float specLobe = pow(max(dot(N, H), 0.0), specExp) * mix(0.16, 1.24, 1.0 - effRough) * totalSunVis;

        vec3 lit = diffuseCol * (hemiFill + sunKey) + envRefl + uSunColor * F * specLobe;

        // Unified analytical height-stratified volumetric aerial fog (onset > 420m, matched to terrain!)
        float totalHaze = clamp(1.0 - exp(-evalAerialOpticalDepth(cameraPosition.y, vWorldPos.y, distToCam, 420.0, uHazeDensity * 0.82, uValleyBaseY, 115.0)), 0.0, 0.78);
        vec3 skyAerial = evalRayleighMieSky(
          vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
        vec3 finalCol = evalAerialVolumetricFog(
          min(lit, vec3(0.93)),
          cameraPosition,
          vWorldPos,
          uSunDir,
          uSunColor,
          midAerialTint,
          skyAerial,
          uHazeDensity * 0.82,
          uValleyBaseY,
          115.0,
          420.0,
          cloudShadow,
          uDustFactor,
          0.78
        );
        finalCol = min(finalCol, vec3(0.93)) + uEmissive * (1.0 - totalHaze * 0.78);
        gl_FragColor = vec4(submergedColor(finalCol, distToCam, uWaterLevel, uIsPlanarPass), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  disposables.push(mat);
  timeUniforms.push(uniforms);
  shadowUniforms.push(uniforms);
  if (caches) {
    caches.archMats.set(cacheKey, mat);
    caches.planarClipUniforms.push(uniforms);
  }
  return mat;
}

/**
 * Emissive beacon / lantern / control-room slit material that attenuates naturally
 * into unified terrain-matched skyAerial distance haze instead of glowing unattenuated at 2000m.
 */
function createHazeFadedEmissiveMaterial(
  initialColor: THREE.Color,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  caches?: LandmarkMaterialCaches
): { mat: THREE.ShaderMaterial; colorValue: THREE.Color } {
  const cacheKey = initialColor.getHexString();
  const cached = caches?.emissiveMats.get(cacheKey);
  if (cached) {
    return cached;
  }
  const colorValue = initialColor.clone();
  const mat = new THREE.ShaderMaterial({
    fog: false,
    uniforms: {
      uGlowColor: { value: colorValue },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uGlowColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      varying vec3 vWorldPos;

      ${SKY_SCATTER_GLSL}
      ${AERIAL_FOG_GLSL}

      void main() {
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 viewDir = -toCam / max(distToCam, 0.001);
        vec3 skyAerial = evalRayleighMieSky(
          vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uGroundBounce,
          uDustFactor,
          uHumidity,
          false
        );
        vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
        vec3 fogged = evalAerialVolumetricFog(
          uGlowColor,
          cameraPosition,
          vWorldPos,
          uSunDir,
          uSunColor,
          midAerialTint,
          skyAerial,
          uHazeDensity * 0.82,
          uValleyBaseY,
          115.0,
          420.0,
          0.85,
          uDustFactor,
          0.78
        );
        vec3 finalCol = mix(uGlowColor, fogged, 0.86);
        gl_FragColor = vec4(finalCol, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  disposables.push(mat);
  const entry = { mat, colorValue };
  caches?.emissiveMats.set(cacheKey, entry);
  return entry;
}

/**
 * Long-range camera-facing aviation strobe / mast beacon flare halo so outer POIs
 * (observatory_dome, solar_array, ocean_rig) remain readable across 2–4+ km vistas
 * without blowing out up close or turning opaque in dense haze.
 */
function createLongRangeStrobeMesh(
  initialColor: THREE.Color,
  baseRadius: number,
  maxRadius: number,
  disposables: Array<{ dispose(): void }>,
  caches?: LandmarkMaterialCaches,
  maxDist = 2600
): { mesh: THREE.Mesh; colorValue: THREE.Color; intensity: { value: number } } {
  const geo = new THREE.PlaneGeometry(1, 1);
  const colorValue = initialColor.clone();
  const intensity = { value: 1.0 };
  const uniforms: Record<string, THREE.IUniform> = {
    uGlowColor: { value: colorValue },
    uIntensity: intensity,
    uBaseRadius: { value: baseRadius },
    uMaxRadius: { value: maxRadius },
  };
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uBaseRadius;
      uniform float uMaxRadius;
      varying vec2 vUv;
      varying float vDist;
      void main() {
        vUv = uv * 2.0 - 1.0;
        vec3 centerWorld = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float dist = length(cameraPosition - centerWorld);
        vDist = dist;
        float radius = clamp(uBaseRadius + dist * 0.0115, uBaseRadius, uMaxRadius);
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 wp = centerWorld + (right * position.x + up * position.y) * radius * 2.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uGlowColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying float vDist;
      void main() {
        float r = length(vUv);
        if (r > 1.0) discard;
        // Tight incandescent bulb core + broad soft atmospheric halo + razor-thin diffraction cross
        float core = exp(-r * r * 26.0);
        float halo = exp(-r * 3.8) * 0.56;
        float crossH = exp(-abs(vUv.y) * 28.0) * exp(-abs(vUv.x) * 2.8) * 0.44;
        float crossV = exp(-abs(vUv.x) * 28.0) * exp(-abs(vUv.y) * 2.8) * 0.34;
        float farFade = 1.0 - smoothstep(4600.0, 6800.0, vDist);
        float nearCalm = mix(0.65, 1.0, smoothstep(80.0, 480.0, vDist));
        float lum = (core * 1.45 + halo + crossH + crossV) * uIntensity * farFade * nearCalm;
        if (lum < 0.004) discard;
        vec3 col = mix(uGlowColor, vec3(1.0, 0.96, 0.92), core * 0.62);
        gl_FragColor = vec4(col * lum, clamp(lum, 0.0, 1.0));
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  disposables.push(geo, mat);
  if (caches) {
    caches.strobeEntries.push({ mesh, colorValue, intensity, baseRadius, maxRadius, maxDist });
  }
  return { mesh, colorValue, intensity };
}

// ============================================================================
// 2. Sculpted Smooth-Normal Natural Arch Tube & Bedrock Buttress Builder
// ============================================================================

interface ArchSculptSpec {
  span: number;
  height: number;
  leftBottomY: number;
  rightBottomY: number;
  seed: number;
  pierThicknessX: number; // radial half-width along span at ground
  crownThicknessY: number; // radial half-height at keystone
  depthZBase: number; // radial half-depth along flight axis at ground
  depthZCrown: number; // radial half-depth at keystone
  cragAmp: number;
  fluteFreq: number; // vertical/radial fluting (e.g. columnar basalt or eroded sandstone)
  partMode: 'ice' | 'karst' | 'basalt' | 'sandstone';
  crest?: readonly number[];
  flatTopCrown: number; // 0..1 flattens upper bridge deck for karst foliage
}

// Elevation as a percentage of the authored arch height, read from left
// shoulder to right shoulder. These only displace the outside of the arch.
// The underside, the flight corridor and the buried feet share the same spine.
const ARCH_CRESTS: Readonly<Record<string, readonly number[]>> = {
  aurelia_ice_arch_1:             [33, 72,  86, 115, 117, 125, 120, 113, 116, 112, 110, 104, 104,  96, 71, 57, 32],
  aurelia_ice_arch_2:             [33, 54,  68,  88, 102, 103, 110, 111, 114, 122, 123, 119, 125, 112, 94, 68, 33],
  aurelia_ice_arch_outer_n:       [32, 53,  80,  86, 119, 124, 112, 113, 114, 113, 112, 123, 113, 105, 76, 49, 32],
  aurelia_ice_arch_outer_nw:      [32, 60,  74,  87,  99, 110, 112, 124, 117, 113, 110, 105,  99, 108, 76, 54, 32],
  borealis_ice_arch_1:            [34, 79,  85,  90, 104, 106, 120, 122, 124, 123, 118, 105, 104, 101, 99, 54, 34],
  borealis_ice_arch_outer_n:      [32, 64,  82, 113, 115, 118, 120, 115, 118, 114, 111, 108, 110,  93, 72, 61, 31],
  borealis_ice_arch_outer_s:      [33, 48,  82,  92, 103, 107, 109, 118, 114, 117, 121, 117, 120, 111, 87, 61, 33],
  orion_ice_arch_1:               [32, 58,  74,  94, 102, 111, 116, 114, 124, 114, 111, 121, 102,  87, 82, 49, 32],
  orion_ice_arch_2:               [31, 60,  82, 102, 120, 107, 111, 112, 115, 119, 113, 115,  99,  88, 73, 52, 31],
  orion_ice_arch_outer_e:         [32, 53,  70,  87,  97, 113, 110, 118, 114, 121, 112, 118, 107, 108, 77, 48, 32],
  gaia_ice_arch_north:            [33, 65,  98, 103, 104, 117, 110, 115, 118, 120, 115, 109, 108,  95, 72, 54, 32],
  gaia_ice_arch_outer_n:          [32, 59,  73,  89,  99, 103, 109, 112, 115, 118, 124, 113, 106,  97, 95, 72, 32],
  // Eroded mesa shoulders, long caprock shelves and split volcanic fins.
  sahara_desert_arch_1:           [30, 61,  86,  87,  94, 108, 116, 116, 116, 115, 115, 115, 103, 102, 90, 63, 30],
  sahara_desert_arch_2:           [31, 71,  99,  99, 103, 121, 121, 121, 115, 114, 115, 110, 109,  89, 88, 48, 31],
  sahara_desert_arch_outer_n:     [31, 49,  73,  87, 101, 100, 112, 112, 115, 115, 122, 122, 121,  98, 97, 67, 32],
  sahara_desert_arch_outer_se:    [32, 67,  81, 107, 107, 107, 110, 117, 117, 117, 110, 108, 102,  88, 75, 58, 31],
  gaia_desert_arch_east:          [31, 64,  91,  91, 115, 116, 116, 115, 115, 118, 118, 118, 100, 100, 74, 52, 31],
  vulcan_obsidian_arch_1:         [31, 56,  82, 112, 102, 106, 112, 116, 114, 117, 125, 111, 123,  95, 83, 59, 31],
  vulcan_outer_arch_s:            [31, 64,  89,  97, 100, 119, 111, 123, 119, 115, 114, 110,  99, 107, 83, 62, 31],
  // Limestone shelves support taller vegetation on the river-facing slopes.
  calypso_karst_bridge_1:         [31, 52,  79, 113, 113, 105, 108, 113, 114, 113, 110, 113, 111,  94, 88, 55, 31],
  calypso_karst_bridge_2:         [31, 64,  96,  93, 105, 106, 114, 114, 114, 115, 112, 117, 117, 111, 83, 53, 31],
  calypso_karst_bridge_outer_n:   [31, 47,  94,  94, 101, 116, 109, 114, 112, 113, 114, 100,  97, 102, 96, 54, 31],
  calypso_karst_bridge_outer_nw:  [31, 70,  83,  89,  98, 107, 113, 112, 115, 114, 110, 112, 103,  99, 89, 58, 31],
  gaia_karst_bridge_west:         [31, 65,  83,  86, 109, 107, 117, 114, 113, 116, 116, 109,  97, 108, 86, 64, 31],
  gaia_karst_bridge_outer_w:      [31, 48,  89,  94, 101, 103, 113, 112, 114, 115, 107, 110, 109, 105, 92, 63, 31],
};

function crestHeight(spec: ArchSculptSpec, u: number): number {
  const crest = spec.crest;
  if (!crest) return 0;
  // The control points cover rows 10–42 on the reference 52-segment mesh.
  const sample = (u * 52 - 10) * (crest.length - 1) / 32;
  if (sample < 0 || sample > crest.length - 1) return 0;
  const i = Math.min(Math.floor(sample), crest.length - 2);
  return (crest[i] + (crest[i + 1] - crest[i]) * (sample - i)) * spec.height * 0.01;
}

interface ArchCenterSample {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  radN: number;
  radB: number;
}

function evalArchSpine(spec: ArchSculptSpec, u: number): ArchCenterSample {
  const halfSpan = spec.span * 0.5;
  const keystoneCenterY = spec.height * 1.04;
  // Asymmetric subtle organic twist so every arch feels hand-carved by geology
  const zSway = Math.sin(u * Math.PI * 2.0 + spec.seed * 0.13) * (spec.span * 0.045);

  let x = 0;
  let y = 0;
  if (u < 0.22) {
    // Left buried bedrock footing rising smoothly up into left haunch
    const t = u / 0.22;
    const ease = t * t * (3 - 2 * t);
    x = -halfSpan * (1.10 - 0.16 * ease);
    y = spec.leftBottomY + (spec.height * 0.34 - spec.leftBottomY) * t;
  } else if (u > 0.78) {
    // Right haunch plunging solidly down into right buried footing
    const t = (u - 0.78) / 0.22;
    const ease = t * t * (3 - 2 * t);
    x = halfSpan * (0.94 + 0.16 * ease);
    y = spec.height * 0.34 + (spec.rightBottomY - spec.height * 0.34) * t;
  } else {
    // Sweeping catenary-parabolic sky arch spanning wide open fly-through aperture!
    const s = ((u - 0.22) / 0.56) * 2.0 - 1.0; // -1 .. +1
    const s2 = s * s;
    const s4 = s2 * s2;
    x = s * halfSpan * 0.94;
    // Broad shoulder clearance near s = ±0.7 keeps horizontal aperture inviting & generous
    const archCurve = 1.0 - (0.68 * s2 + 0.32 * s4);
    const asymCrown = Math.sin(s * Math.PI) * (spec.height * 0.025) * Math.cos(spec.seed);
    y = spec.height * 0.34 + (keystoneCenterY - spec.height * 0.34) * archCurve + asymCrown;
  }

  // Cross-section thickness profile: wide buttressed footings tapering gracefully to sculpted keystone
  const distFromCenter = Math.abs(u - 0.5) * 2.0; // 0 at keystone, 1 at buried foot
  const footFlare =
    spec.partMode === 'ice'
      ? Math.pow(smoothstep(0.16, 0.96, distFromCenter), 1.18)
      : spec.partMode === 'basalt'
        ? Math.pow(smoothstep(0.24, 0.98, distFromCenter), 1.38)
        : smoothstep(0.32, 0.95, distFromCenter);
  const radN =
    spec.partMode === 'basalt'
      ? spec.crownThicknessY * 0.86 + (spec.pierThicknessX * 1.14 - spec.crownThicknessY * 0.86) * footFlare
      : spec.crownThicknessY + (spec.pierThicknessX - spec.crownThicknessY) * footFlare;
  const radB =
    spec.partMode === 'basalt'
      ? spec.depthZCrown * 0.84 + (spec.depthZBase * 1.16 - spec.depthZCrown * 0.84) * footFlare
      : spec.depthZCrown + (spec.depthZBase - spec.depthZCrown) * footFlare;

  return { x, y, z: zSway, tx: 1, ty: 0, tz: 0, radN, radB };
}

function buildSculptedArchGeometry(spec: ArchSculptSpec): {
  geo: THREE.BufferGeometry;
  spine: ArchCenterSample[];
} {
  const isBasalt = spec.partMode === 'basalt';
  const isIce = spec.partMode === 'ice';
  const isSandstone = spec.partMode === 'sandstone';
  const segU = isBasalt ? 38 : 52;
  const segV = isBasalt ? 16 : 24;
  const rows = segU + 1;
  const cols = segV + 1;

  // Precompute centerline samples & smooth tangents
  const spine: ArchCenterSample[] = [];
  for (let iu = 0; iu < rows; iu++) {
    spine.push(evalArchSpine(spec, iu / segU));
  }
  for (let iu = 0; iu < rows; iu++) {
    const prev = spine[Math.max(0, iu - 1)];
    const next = spine[Math.min(segU, iu + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    spine[iu].tx = dx / len;
    spine[iu].ty = dy / len;
    spine[iu].tz = dz / len;
  }

  const vertCount = rows * cols;
  const positions = new Float32Array(vertCount * 3);
  const parts = new Float32Array(vertCount);
  const archTs = new Float32Array(vertCount);
  const rockAOs = new Float32Array(vertCount);

  const seedX = (spec.seed % 97) * 0.37;
  const seedZ = ((spec.seed * 7) % 89) * 0.41;
  const peakU = spec.seed % 2 === 0 ? 0.39 : 0.61;
  const subPeakU = spec.seed % 2 === 0 ? 0.65 : 0.35;

  for (let iu = 0; iu < rows; iu++) {
    const u = iu / segU;
    const c = spine[iu];
    // Outward-upward normal in XY plane perpendicular to tangent (for left-to-right arch, (-ty, tx, 0) points outward/up!)
    let nx = -c.ty;
    let ny = c.tx;
    let nz = 0;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    // Binormal along Z (cross(T, N))
    let bx = c.ty * nz - c.tz * ny;
    let by = c.tz * nx - c.tx * nz;
    let bz = c.tx * ny - c.ty * nx;
    const bLen = Math.hypot(bx, by, bz) || 1;
    bx /= bLen;
    by /= bLen;
    bz /= bLen;

    const archSpanWeight = smoothstep(0.18, 0.38, u) * smoothstep(0.82, 0.62, u);
    const pierWeight = 1.0 - archSpanWeight;
    const crest = crestHeight(spec, u);
    const crestLift = crest ? Math.max(0, crest - c.y - ny * c.radN) : 0;

    for (let iv = 0; iv < cols; iv++) {
      const vIdx = iv % segV; // exact periodic seam matching at iv === segV
      const ang = (vIdx / segV) * Math.PI * 2;
      const cosA = Math.cos(ang); // +1 = extrados (top/outer), -1 = intrados (inner/underside)
      const sinA = Math.sin(ang); // ±1 = front/back faces along Z

      let rN = c.radN;
      let rB = c.radB;

      // Angular polygonal cross-section shaping so natural arches read as chiseled rock/ice crags, never smooth balloons!
      let shapedCos = cosA;
      let shapedSin = sinA;
      let crownVerticalLift = 0.0;

      if (isBasalt) {
        // Faceted hexagonal/polygonal volcanic cliff cross-section: flat sheared side slabs + terraced crown + ribbed sea-cave soffit
        const hexSector = Math.PI / 3;
        const localAng = ((ang % hexSector) + hexSector) % hexSector;
        const hexFlatten = 0.86 / Math.max(0.76, Math.cos(localAng - hexSector * 0.5));
        // Push side walls into steep angular slabs rather than a round hose
        const signS = sinA >= 0 ? 1 : -1;
        shapedSin = signS * Math.pow(Math.abs(sinA), 0.74) * (0.94 + 0.14 * hexFlatten);
        shapedCos = (cosA >= 0 ? 1 : -1) * Math.pow(Math.abs(cosA), 0.86) * (0.92 + 0.12 * hexFlatten);

        // Stepped asymmetric volcanic pinnacle crown strictly on upper extrados (zero loss of fly-through clearance!)
        if (cosA > 0.10) {
          const extradosW = smoothstep(0.10, 0.72, cosA);
          const ridgePinA = Math.exp(-Math.pow((u - peakU) / 0.105, 2));
          const ridgePinB = Math.exp(-Math.pow((u - subPeakU) / 0.085, 2));
          const steppedCrag = Math.floor(ridged3D(u * 15.0 + seedX, 2.3, seedZ) * 4.0) * 1.65;
          const spineNarrow = 1.0 - 0.34 * Math.abs(sinA) * ridgePinA;
          crownVerticalLift =
            (ridgePinA * 14.5 + ridgePinB * 7.8 + steppedCrag) * archSpanWeight * extradosW * spineNarrow;
          // Terraced basalt steps along upper flanks
          const terrace = Math.floor((cosA * 3.2 + 0.5) * 2.0) / 2.0;
          shapedCos = shapedCos * 0.84 + (terrace / 3.2) * 0.16;
        }

        // Wave-carved jagged sea-cave soffit ribs recessed gently upward so aperture stays vast & cavernous!
        if (cosA < -0.12) {
          const soffitW = smoothstep(-0.12, -0.68, cosA) * archSpanWeight;
          const ribTooth = Math.abs(((u * 18.0 + seedX * 0.5) % 1.0) - 0.5) * 2.0;
          const ribRecess = ribTooth > 0.45 ? 0.16 : -0.03;
          rN *= 0.88 - ribRecess * soffitW;
        }
      } else if (isIce) {
        // Bold angular glacial serac & cleaved granite buttress cross-section (zero smooth pool-noodle tubes!)
        const facetSector = Math.PI / 2.5;
        const localAng = ((ang % facetSector) + facetSector) % facetSector;
        const crystalFacet = 0.83 / Math.max(0.70, Math.cos(localAng - facetSector * 0.5));
        const slabStep = Math.floor(ridged3D(u * 11.0 + seedX * 0.8, cosA * 1.6, sinA * 1.6 + seedZ) * 3.0) / 3.0;
        shapedCos = (cosA >= 0 ? 1 : -1) * Math.pow(Math.abs(cosA), 0.78) * crystalFacet * (0.94 + 0.16 * slabStep);
        shapedSin = (sinA >= 0 ? 1 : -1) * Math.pow(Math.abs(sinA), 0.72) * crystalFacet * (0.96 + 0.14 * slabStep);
        if (cosA > 0.12) {
          const extradosW = smoothstep(0.12, 0.74, cosA);
          const ridgeCarve = 1.0 - 0.28 * Math.abs(sinA);
          crownVerticalLift = (crestLift + 2.6 * slabStep) * extradosW * ridgeCarve;
        }
        if (cosA < -0.15) {
          const soffitW = smoothstep(-0.15, -0.72, cosA) * archSpanWeight;
          const iceRib = Math.abs(((u * 14.0 + seedX * 0.4) % 1.0) - 0.5) * 2.0;
          rN *= 0.86 - (iceRib > 0.5 ? 0.14 : -0.02) * soffitW;
        }
        // Broad chiseled granite-and-ice haunch flare near both abutments
        if (pierWeight > 0.05) {
          rB *= 1.0 + pierWeight * 0.22;
        }
      } else if (isSandstone) {
        // Flat weathered caprock shelf + recessed wind-carved Navajo sandstone soffit
        if (cosA > 0.22 && archSpanWeight > 0.08) {
          shapedCos = 0.22 + (cosA - 0.22) * (1.0 - spec.flatTopCrown * 0.52 * archSpanWeight);
          shapedSin *= 1.0 + 0.18 * spec.flatTopCrown * archSpanWeight;
          crownVerticalLift = crestLift * smoothstep(0.22, 0.66, cosA);
        }
        if (cosA < -0.16) {
          rN *= 0.84;
        }
      } else if (spec.flatTopCrown > 0.01 && cosA > 0.25 && archSpanWeight > 0.1) {
        // Flatten upper deck gently for mossy karst bridges
        shapedCos = 0.25 + (cosA - 0.25) * (1.0 - spec.flatTopCrown * 0.42 * archSpanWeight);
        shapedSin *= 1.0 + 0.16 * spec.flatTopCrown * archSpanWeight;
        crownVerticalLift = crestLift * smoothstep(0.25, 0.74, cosA);
      }

      const rawX = c.x + nx * (shapedCos * rN) + bx * (shapedSin * rB);
      const rawY = c.y + ny * (shapedCos * rN) + by * (shapedSin * rB) + crownVerticalLift;
      const rawZ = c.z + nz * (shapedCos * rN) + bz * (shapedSin * rB);

      // Multi-octave angular geological sculpting (clamped cleanly on inner soffit so fly-through aperture stays HUGE!)
      const nMacro = fbm3D(rawX * 0.034 + seedX, rawY * 0.032, rawZ * 0.034 + seedZ) - 0.5;
      const nCrag = ridged3D(rawX * 0.092 + seedX, rawY * 0.068, rawZ * 0.092 + seedZ) - 0.48;

      let structuralDisp = 0.0;
      if (isBasalt) {
        // Vertical fractured columnar basalt pilasters & stepped cooling ledges breaking the horizontal tube!
        const colCoord = rawX * 0.24 + rawZ * 0.14 + seedX;
        const colIdx = Math.floor(colCoord);
        const colFrac = colCoord - colIdx;
        const colStep = (hash3(colIdx, Math.floor(rawY * 0.085), sinA >= 0 ? 5.0 : -5.0) - 0.48) * 2.0;
        const cleft = Math.min(colFrac, 1.0 - colFrac) < 0.16 ? -0.62 : 0.14;
        const flankW = Math.min(1.0, Math.abs(sinA) * 1.15 + pierWeight * 0.55);
        structuralDisp = (colStep * 0.62 + cleft * 0.42) * flankW;
      } else if (isSandstone) {
        // Crisp horizontal stepped sedimentary rock-bed ledges along sandstone flanks
        const strataCell = Math.floor(rawY * 0.28 + nMacro * 1.4);
        const strataLedge = (hash3(strataCell, 4.7, seedZ) - 0.48) * 1.65;
        structuralDisp = strataLedge * (0.45 + 0.55 * Math.abs(sinA));
      } else if (isIce) {
        // Diagonal crystalline crevasse & granite fracture ridges
        const diagFlute = Math.abs(((ang * 3.0 / Math.PI + rawY * 0.04) % 1.0) - 0.5) * 2.0 - 0.5;
        structuralDisp = diagFlute * 0.48;
      } else if (spec.fluteFreq > 0.01) {
        structuralDisp =
          Math.sin(ang * spec.fluteFreq + fbm3D(rawX * 0.05, rawY * 0.025, rawZ * 0.05) * 3.2) * 0.14;
      }

      // Keep underside soffit (cosA < -0.15) cleanly recessed rather than jutting downward into flight path
      const soffitClamp = cosA < -0.15 ? 0.42 : 1.0;
      const radialDisp = (nMacro * 0.56 + nCrag * 0.54 + structuralDisp * 0.62) * spec.cragAmp * soffitClamp;

      const fx = rawX + (nx * cosA + bx * sinA) * radialDisp;
      let fy = rawY + (ny * cosA + by * sinA) * radialDisp;
      const fz = rawZ + (nz * cosA + bz * sinA) * radialDisp;
      if (spec.crest && cosA > 0.12) {
        // Steeper bedding in the glacial valleys, nearly level benches in
        // the desert. Leave the full inside of the arch untouched.
        const dip = (fx * 0.13 - fz * 0.09) * (isIce ? 1 : 0.14) + seedX;
        const layer = isIce ? 5.6 : 4.15;
        const shelf = Math.round((fy + dip) / layer) * layer - dip;
        fy += (shelf - fy) * 0.82 * smoothstep(0.12, 0.72, cosA) * archSpanWeight;
      }

      const idx = iu * cols + iv;
      positions[idx * 3] = fx;
      positions[idx * 3 + 1] = fy;
      positions[idx * 3 + 2] = fz;

      // Material part blend per arch type
      if (isIce) {
        // Expose stone on the steeper flanks and let tongues of ice reach down the runnels.
        const tongue = 0.5 + 0.5 * Math.sin(u * 27 + sinA * 1.2 + seedX);
        parts[idx] = clamp(archSpanWeight * (0.65 + 0.23 * cosA + tongue * 0.35) + 0.18 * nMacro, 0, 1);
      } else if (spec.partMode === 'karst') {
        parts[idx] = clamp(smoothstep(0.15, 0.85, cosA) * (0.45 + 0.55 * archSpanWeight), 0, 1);
      } else {
        parts[idx] = clamp(0.5 + 0.5 * cosA, 0, 1);
      }

      archTs[idx] = u;
      // Soffit underside gets natural ambient occlusion; upper crown faces open sky
      rockAOs[idx] = clamp(0.42 + 0.58 * (cosA * 0.65 + 0.35), 0.14, 1.0);
    }
  }

  const indices = new Uint32Array(segU * segV * 6);
  let ptr = 0;
  for (let iu = 0; iu < segU; iu++) {
    const rowA = iu * cols;
    const rowB = (iu + 1) * cols;
    for (let iv = 0; iv < segV; iv++) {
      const a = rowA + iv;
      const b = a + 1;
      const c = rowB + iv;
      const d = c + 1;
      // Right-handed outward-facing CCW winding: cross(b - a, c - a) = cross(+B, +T) = +N (outward)
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aPart', new THREE.BufferAttribute(parts, 1));
  geo.setAttribute('aArchT', new THREE.BufferAttribute(archTs, 1));
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(rockAOs, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();

  // Seam-average normals at iv === 0 & iv === segV for continuous topology without seam splits
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  for (let iu = 0; iu < rows; iu++) {
    const i0 = iu * cols;
    const i1 = iu * cols + segV;
    const sx = normAttr.getX(i0) + normAttr.getX(i1);
    const sy = normAttr.getY(i0) + normAttr.getY(i1);
    const sz = normAttr.getZ(i0) + normAttr.getZ(i1);
    const len = Math.hypot(sx, sy, sz) || 1;
    normAttr.setXYZ(i0, sx / len, sy / len, sz / len);
    normAttr.setXYZ(i1, sx / len, sy / len, sz / len);
  }
  normAttr.needsUpdate = true;
  geo.computeBoundingSphere();

  return { geo, spine };
}

/**
 * Build true hard-edged 6-sided hexagonal columnar basalt clusters framing sea_arch landmarks:
 *  - Stepped wave-battered Giant's Causeway sea-stack footings plunging deep into the seabed
 *  - Bundled vertical hexagonal buttress pilasters clasping both arch legs
 *  - Jagged asymmetric volcanic basalt pinnacle spires crowning the upper arch ridge
 *  - Wave-carved sea-cave soffit haunch corbel ribs preserving vast fly-through clearance!
 */
interface BasaltGeomBuffers {
  pos: number[];
  norm: number[];
  aPart: number[];
  aArchT: number[];
  aRockAO: number[];
}

function buildHexBasaltColumnClusterGeometry(
  spec: ArchSculptSpec,
  spine: ArchCenterSample[],
  waterLocalY: number
): { mainGeo: THREE.BufferGeometry; detailGeo: THREE.BufferGeometry | null } {
  const rng = makeRng((spec.seed ^ 0xb45a17) >>> 0);
  const mainBuf: BasaltGeomBuffers = { pos: [], norm: [], aPart: [], aArchT: [], aRockAO: [] };
  const detailBuf: BasaltGeomBuffers = { pos: [], norm: [], aPart: [], aArchT: [], aRockAO: [] };
  let activeBuf = mainBuf;

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    partVal: number, archT: number, aoA: number, aoB: number, aoC: number
  ) => {
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      return;
    }
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || len < 1e-6) return;
    nx /= len;
    ny /= len;
    nz /= len;
    activeBuf.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    activeBuf.norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    activeBuf.aPart.push(partVal, partVal, partVal);
    activeBuf.aArchT.push(archT, archT, archT);
    activeBuf.aRockAO.push(aoA, aoB, aoC);
  };

  const pushRingStrip = (
    lowRing: Array<[number, number, number]>,
    highRing: Array<[number, number, number]>,
    partVal: number,
    archT: number,
    lowAO: number,
    highAO: number
  ) => {
    for (let s = 0; s < 6; s++) {
      const n = (s + 1) % 6;
      const b0 = lowRing[s];
      const b1 = lowRing[n];
      const t0 = highRing[s];
      const t1 = highRing[n];
      pushTri(b0[0], b0[1], b0[2], t0[0], t0[1], t0[2], b1[0], b1[1], b1[2], partVal, archT, lowAO, highAO, lowAO);
      pushTri(t0[0], t0[1], t0[2], t1[0], t1[1], t1[2], b1[0], b1[1], b1[2], partVal, archT, highAO, highAO, lowAO);
    }
  };

  const addHexPrism = (
    cx: number,
    cz: number,
    bottomY: number,
    topY: number,
    radiusBot: number,
    radiusTop: number,
    rotY: number,
    leanX: number,
    leanZ: number,
    capSlopeX: number,
    capSlopeZ: number,
    archT: number,
    baseAO: number,
    splashFlare = 0.0
  ) => {
    const h = topY - bottomY;
    if (!Number.isFinite(h) || h < 0.8 || radiusBot < 0.4 || radiusTop < 0.35) return;
    const topCx = cx + leanX;
    const topCz = cz + leanZ;

    const makeRing = (
      fracY: number,
      ringY: number,
      rad: number,
      applyCapSlope: boolean,
      jaggedAmp = 0.0
    ): Array<[number, number, number]> => {
      const ringCx = cx + leanX * fracY;
      const ringCz = cz + leanZ * fracY;
      const out: Array<[number, number, number]> = [];
      for (let s = 0; s < 6; s++) {
        const a = rotY + (s / 6) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const jag = jaggedAmp > 0 ? 1.0 + (hash3(cx * 0.27 + s, ringY * 0.19, cz * 0.27) - 0.42) * jaggedAmp : 1.0;
        const rHere = rad * jag;
        const vx = ringCx + ca * rHere;
        const vz = ringCz + sa * rHere;
        const vy = applyCapSlope ? ringY + (ca * capSlopeX + sa * capSlopeZ) * rad : ringY;
        out.push([vx, vy, vz]);
      }
      return out;
    };

    const topAO = clamp(baseAO + 0.24, 0.35, 1.0);
    const botAO = clamp(baseAO - 0.20, 0.20, 0.90);
    const midAO = clamp(baseAO - 0.06, 0.28, 0.94);

    // Taper & flare lower hexagonal basalt splash-zone footings below waterLocalY + 4m!
    const splashShoulderY = waterLocalY + 4.0;
    const subShelfY = waterLocalY - 3.2;
    const hasSplashFlare =
      splashFlare > 0.01 &&
      bottomY < splashShoulderY - 1.5 &&
      topY > waterLocalY - 1.0;

    let topRing: Array<[number, number, number]>;
    if (hasSplashFlare && topY > splashShoulderY + 1.2) {
      const fSub = clamp((subShelfY - bottomY) / h, 0.06, 0.72);
      const fSplash = clamp((splashShoulderY - bottomY) / h, fSub + 0.06, 0.90);
      const rAtSplash = radiusBot + (radiusTop - radiusBot) * fSplash;
      const rDeep = radiusBot * (1.0 + splashFlare * 1.38);

      const botRing = makeRing(0.0, bottomY, rDeep, false, 0.14);
      const splashRing = makeRing(fSplash, bottomY + fSplash * h, rAtSplash * (1.0 + splashFlare * 0.16), false, 0.04);
      topRing = makeRing(1.0, topY, radiusTop, true, 0.0);

      pushRingStrip(botRing, splashRing, 0.34, archT, botAO, midAO);
      pushRingStrip(splashRing, topRing, 0.45, archT, midAO, topAO);
    } else if (hasSplashFlare) {
      // Low tide-washed coastal basalt shelves (topY <= waterY + 5.2m): organic bevel/taper into irregular sloped rocks!
      const rDeep = radiusBot * (1.0 + splashFlare * 1.44);
      const rBevel = radiusTop * (0.62 + splashFlare * 0.14);
      const slopeBoost = 1.65;
      const botRing = makeRing(0.0, bottomY, rDeep, false, 0.22);
      topRing = makeRing(1.0, topY, rBevel, false, 0.24);
      // Apply stronger organic slope across top ring vertices instead of boxy flat-topped step
      for (let s = 0; s < 6; s++) {
        const a = rotY + (s / 6) * Math.PI * 2;
        const slopeTilt = (Math.cos(a) * capSlopeX + Math.sin(a) * capSlopeZ) * radiusTop * slopeBoost;
        const stepJag = (hash3(cx * 0.37 + s, topY * 0.29, cz * 0.37) - 0.52) * Math.min(1.4, h * 0.16);
        topRing[s][1] += slopeTilt + stepJag;
      }

      pushRingStrip(botRing, topRing, 0.40, archT, botAO, topAO);
    } else {
      const botRing = makeRing(0.0, bottomY, radiusBot, false, 0.0);
      topRing = makeRing(1.0, topY, radiusTop, true, 0.0);
      pushRingStrip(botRing, topRing, 0.45, archT, botAO, topAO);
    }

    const capRidge = hasSplashFlare && topY <= splashShoulderY + 1.2 ? 0.52 : 0.18;
    const capCenterY = topY + capRidge * radiusTop;
    for (let s = 0; s < 6; s++) {
      const n = (s + 1) % 6;
      const t0 = topRing[s];
      const t1 = topRing[n];
      // Upward fractured hexagonal cap triangle (CCW upward: Center -> T1 -> T0)
      pushTri(topCx, capCenterY, topCz, t1[0], t1[1], t1[2], t0[0], t0[1], t0[2], 0.85, archT, topAO, topAO, topAO);
    }
  };

  const halfSpan = spec.span * 0.5;
  const peakU = spec.seed % 2 === 0 ? 0.39 : 0.61;

  // 1. Rugged Wave-Battered Hexagonal Sea-Stack Footings & Organ-Pipe Pier Buttresses (BOTH legs!)
  const legDefs: Array<{ sign: -1 | 1; bottomY: number }> = [
    { sign: -1, bottomY: spec.leftBottomY - 6 },
    { sign: 1, bottomY: spec.rightBottomY - 6 },
  ];

  for (const leg of legDefs) {
    const s = leg.sign;
    const pierX = s * halfSpan * 1.02;

    // 1A. Outer Giant's Causeway stepped hexagonal sea-stack footings (tide-washed low steps -> tall outer crags)
    const stackCols = 11;
    for (let k = 0; k < stackCols; k++) {
      const ringFrac = k / stackCols;
      const ang = ringFrac * Math.PI * 2 * 2.618 + rng() * 0.45;
      const radialDist = spec.pierThicknessX * (0.68 + Math.sqrt(ringFrac) * 1.38);
      // Bias slightly outboard away from central fly-through aperture!
      let lx = pierX + Math.cos(ang) * radialDist + s * (3.5 + ringFrac * 8.5);
      const lz = Math.sin(ang) * radialDist * 1.18 + (rng() - 0.5) * 4.5;
      // Strict fly-through lane guard: never intrude past ±halfSpan * 0.82
      if (s < 0 && lx > -halfSpan * 0.82) lx = -halfSpan * 0.82 - rng() * 6.0;
      if (s > 0 && lx < halfSpan * 0.82) lx = halfSpan * 0.82 + rng() * 6.0;

      const distFromPier = Math.hypot(lx - pierX, lz);
      const prox = clamp(1.0 - distFromPier / (spec.pierThicknessX * 2.35), 0.05, 1.0);
      // Dramatic stepped volcanic spire silhouettes: low wave-washed basalt slopes rising nonlinearly to tapered crag spires!
      const spireCurve = Math.pow(prox, 1.45);
      const tierStep = Math.floor(rng() * 5) * 4.8;
      const topY = waterLocalY + 1.8 + spireCurve * spec.height * 0.50 + tierStep * (0.35 + prox * 0.72);
      const rad = 2.8 + rng() * 3.0 + prox * 1.5;
      const rot = (Math.floor(rng() * 6) * Math.PI) / 3 + (rng() - 0.5) * 0.22;
      const outerFlare = 0.30 + (1.0 - prox) * 0.24;
      const topTaper = 0.54 + rng() * 0.09; // 0.54-0.63x base radius for organic spire silhouette
      const baseRad = rad * 1.30;
      addHexPrism(
        lx,
        lz,
        leg.bottomY,
        topY,
        baseRad,
        baseRad * topTaper,
        rot,
        -s * (0.6 + prox * 1.4) + (rng() - 0.5) * 1.6,
        (rng() - 0.5) * 1.8,
        (rng() - 0.5) * 0.72,
        (rng() - 0.5) * 0.72,
        s < 0 ? 0.08 : 0.92,
        0.56 + prox * 0.22,
        outerFlare
      );
    }

    // 1B. Tall Fractured Tapered Basalt Buttress Spires rising tightly up both pier flanks & front/back faces
    const pilasterCount = 7;
    for (let k = 0; k < pilasterCount; k++) {
      const a = (k / pilasterCount) * Math.PI * 2 + rng() * 0.25;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Skip inner-facing sector so fly-through throat stays wide open!
      if (s * ca < -0.32) continue;
      const lx = s * halfSpan * 0.96 + ca * spec.pierThicknessX * (0.68 + rng() * 0.34);
      const lz = sa * spec.depthZBase * (0.72 + rng() * 0.38);
      const topY = spec.height * (0.34 + Math.pow(rng(), 0.82) * 0.54);
      const rad = 2.6 + rng() * 2.4;
      const baseRad = rad * 1.26;
      const topTaper = 0.52 + rng() * 0.11; // 0.52-0.63x base radius
      const leanTowardCenter = -s * (1.8 + rng() * 2.6) * (topY / Math.max(40, spec.height));
      addHexPrism(
        lx,
        lz,
        leg.bottomY,
        topY,
        baseRad,
        baseRad * topTaper,
        (rng() - 0.5) * 0.22,
        leanTowardCenter,
        (rng() - 0.5) * 1.4,
        (rng() - 0.5) * 0.68,
        (rng() - 0.5) * 0.68,
        s < 0 ? 0.16 : 0.84,
        0.64,
        0.30
      );
    }

    // 1C. Low Wave-Washed Outer Tidal Basalt Splash-Zone Reef Shelves (below waterY + 3.6m)
    //     Organically tapering the outer Giant's Causeway perimeter down into breaking surf collars!
    const reefStepCount = 5;
    for (let k = 0; k < reefStepCount; k++) {
      const ang = (k / reefStepCount) * Math.PI * 2 + (rng() - 0.5) * 0.32;
      const radialDist = spec.pierThicknessX * (1.72 + rng() * 0.82);
      let lx = pierX + Math.cos(ang) * radialDist + s * (6.5 + rng() * 6.5);
      const lz = Math.sin(ang) * radialDist * 1.14 + (rng() - 0.5) * 3.8;
      // Keep fly-through lagoon channel strictly clear!
      if (s < 0 && lx > -halfSpan * 0.78) lx = -halfSpan * 0.78 - rng() * 5.0;
      if (s > 0 && lx < halfSpan * 0.78) lx = halfSpan * 0.78 + rng() * 5.0;

      const topY = waterLocalY + 0.55 + rng() * 2.85;
      const rad = 3.4 + rng() * 2.5;
      const baseRad = rad * 1.42;
      const topTaper = 0.50 + rng() * 0.08;
      const rot = (Math.floor(rng() * 6) * Math.PI) / 3 + (rng() - 0.5) * 0.28;
      activeBuf = detailBuf;
      addHexPrism(
        lx,
        lz,
        leg.bottomY,
        topY,
        baseRad,
        baseRad * topTaper,
        rot,
        (rng() - 0.5) * 1.8,
        (rng() - 0.5) * 1.8,
        (rng() - 0.5) * 0.72,
        (rng() - 0.5) * 0.72,
        s < 0 ? 0.04 : 0.96,
        0.46,
        0.52
      );
      activeBuf = mainBuf;
    }
  }

  // 2. Stepped Asymmetric Volcanic Basalt Pinnacle Crown (strictly rooted atop upper arch extrados!)
  const crownCount = 8;
  for (let k = 0; k < crownCount; k++) {
    const t = k / Math.max(1, crownCount - 1);
    const u = 0.25 + t * 0.50;
    const sIdx = clamp(Math.round(u * (spine.length - 1)), 1, spine.length - 2);
    const c = spine[sIdx];
    const peakBoost = Math.exp(-Math.pow((u - peakU) / 0.11, 2));
    const zOff = (rng() - 0.5) * c.radB * 1.15;
    const xOff = (rng() - 0.5) * 3.8;
    const rad = 2.1 + rng() * 2.4 + peakBoost * 1.6;
    // Root securely inside upper half of arch cross-section (never protruding beneath soffit!)
    const botY = c.y + c.radN * 0.12;
    const spireH = 6.5 + rng() * 9.5 + peakBoost * 18.5;
    const topY = c.y + c.radN * 0.95 + spireH;
    addHexPrism(
      c.x + xOff,
      c.z + zOff,
      botY,
      topY,
      rad * 1.15,
      rad * 0.78,
      rng() * Math.PI,
      (rng() - 0.5) * 1.6,
      (rng() - 0.5) * 1.2,
      (rng() - 0.5) * 0.62,
      (rng() - 0.5) * 0.62,
      u,
      0.82
    );
  }

  // 3. Wave-Carved Sea-Cave Soffit Haunch Corbel Ribs (strictly flanking outer haunches, aperture 100% clear!)
  for (const haunchSign of [-1, 1] as const) {
    for (let r = 0; r < 3; r++) {
      const u = haunchSign < 0 ? 0.23 + r * 0.036 : 0.77 - r * 0.036;
      const sIdx = clamp(Math.round(u * (spine.length - 1)), 1, spine.length - 2);
      const c = spine[sIdx];
      // Strict inner aperture safety check
      if (Math.abs(c.x) < halfSpan * 0.66) continue;
      for (const zSide of [-1, 1] as const) {
        const lz = c.z + zSide * c.radB * (0.58 + rng() * 0.22);
        const rad = 2.0 + rng() * 1.5;
        const botY = c.y - c.radN * (0.76 - r * 0.05);
        const topY = c.y + c.radN * 0.35;
        addHexPrism(
          c.x,
          lz,
          botY,
          topY,
          rad * 0.88,
          rad * 1.10,
          (r * Math.PI) / 6,
          haunchSign * 0.8,
          0,
          (rng() - 0.5) * 0.3,
          (rng() - 0.5) * 0.3,
          u,
          0.34
        );
      }
    }
  }

  const buildGeo = (buf: BasaltGeomBuffers): THREE.BufferGeometry => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf.pos), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(buf.norm), 3));
    geo.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(buf.aPart), 1));
    geo.setAttribute('aArchT', new THREE.BufferAttribute(new Float32Array(buf.aArchT), 1));
    geo.setAttribute('aRockAO', new THREE.BufferAttribute(new Float32Array(buf.aRockAO), 1));
    geo.computeBoundingSphere();
    return geo;
  };
  return {
    mainGeo: buildGeo(mainBuf),
    detailGeo: detailBuf.pos.length > 0 ? buildGeo(detailBuf) : null,
  };
}

/**
 * Build a rugged rock buttress / boulder mound with buried footings.
 * Supports smooth organic (karst), faceted alpine crag (ice_arch), and stepped sedimentary strata (desert_arch).
 */
function buildSculptedRockMoundGeometry(
  rx: number,
  ryTop: number,
  ryBottom: number,
  rz: number,
  seed: number,
  partVal: number,
  cragAmt = 0.24,
  angularMode: 'smooth' | 'faceted' | 'stratified' = 'smooth'
): THREE.BufferGeometry {
  const segW = angularMode === 'smooth' ? 20 : 14;
  const segH = angularMode === 'smooth' ? 14 : 11;
  const geo = new THREE.SphereGeometry(1.0, segW, segH);
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const count = posAttr.count;
  const aPart = new Float32Array(count);
  const aArchT = new Float32Array(count);
  const aRockAO = new Float32Array(count);

  const sx = (seed % 73) * 0.43;
  const sz = ((seed * 13) % 67) * 0.31;

  for (let i = 0; i < count; i++) {
    const nx = posAttr.getX(i);
    const ny = posAttr.getY(i);
    const nz = posAttr.getZ(i);

    const n1 = fbm3D(nx * 2.2 + sx, ny * 2.0, nz * 2.2 + sz) - 0.5;
    const n2 = ridged3D(nx * 4.1 + sx, ny * 3.4, nz * 4.1 + sz) - 0.5;
    let disp = 1.0 + (n1 * 0.62 + n2 * 0.42) * cragAmt * 2.1;

    let baseFlare = ny < 0 ? 1.0 + Math.abs(ny) * 0.36 : 1.0 - ny * 0.14;
    let py = ny >= 0 ? ny * ryTop * disp : ny * Math.abs(ryBottom);

    if (angularMode === 'faceted') {
      // Sculpted beveled glacial ice shelves tapering smoothly upward toward wind-carved tabular shoulders
      const shelfWave = Math.sin(ny * 7.2 + n1 * 3.1) * 0.055;
      const shoulderTaper = ny > 0.42 ? 1.0 - (ny - 0.42) * 0.62 : 1.0 - Math.max(0.0, ny) * 0.14;
      const undercut = ny < 0.08 && ny > -0.25 ? 0.90 + Math.abs(ny + 0.08) * 0.45 : 1.0;
      const ang = Math.atan2(nz, nx);
      const ridgeMod = 0.94 + 0.08 * Math.cos(ang * 3.0 + sx) + 0.05 * Math.sin(ang * 5.0 - sz);
      disp *= ridgeMod * (1.0 + shelfWave);
      baseFlare *= shoulderTaper * undercut;
      if (ny > 0.56) {
        py = (0.56 + (ny - 0.56) * 0.46) * ryTop * (0.94 + n1 * 0.24);
      } else if (ny > 0.0) {
        py = ny * ryTop * (0.98 + n2 * 0.14);
      }
    } else if (angularMode === 'stratified') {
      // Terraced horizontal Navajo sandstone benches with flat weathered mesa cap
      const tier = Math.floor((ny + 1.0) * 3.5);
      const shelf = 0.86 + hash3(tier, sx, sz) * 0.28;
      disp *= shelf;
      if (ny > 0.62) {
        py = (0.62 + (ny - 0.62) * 0.34) * ryTop * disp;
      }
    }

    const px = nx * rx * baseFlare * disp;
    const pz = nz * rz * baseFlare * disp;
    posAttr.setXYZ(i, px, py, pz);

    aPart[i] = partVal;
    aArchT[i] = 0.0;
    aRockAO[i] = clamp(0.42 + 0.58 * (ny * 0.5 + 0.5), 0.2, 1.0);
  }

  geo.setAttribute('aPart', new THREE.BufferAttribute(aPart, 1));
  geo.setAttribute('aArchT', new THREE.BufferAttribute(aArchT, 1));
  geo.setAttribute('aRockAO', new THREE.BufferAttribute(aRockAO, 1));
  geo.computeVertexNormals();

  // Seamless UV seam normal averaging
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  const cols = segW + 1;
  for (let row = 0; row <= segH; row++) {
    const i0 = row * cols;
    const i1 = row * cols + segW;
    const ax = normAttr.getX(i0) + normAttr.getX(i1);
    const ay = normAttr.getY(i0) + normAttr.getY(i1);
    const az = normAttr.getZ(i0) + normAttr.getZ(i1);
    const len = Math.hypot(ax, ay, az) || 1;
    normAttr.setXYZ(i0, ax / len, ay / len, az / len);
    normAttr.setXYZ(i1, ax / len, ay / len, az / len);
  }
  normAttr.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

// ============================================================================
// 3. Natural Arch Feature Builders: Icicles, Swaying Vines, Crown Canopy, Surf Collars
// ============================================================================

/**
 * Translucent glacial icicle fringes suspended cleanly beneath the ice arch soffit
 * (kept compact <= 7% of arch height so the fly-through aperture stays vast & open!).
 */
function buildIcicleFringeMesh(
  spine: ArchCenterSample[],
  lm: ScenicLandmarkDef,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms?: Array<Record<string, THREE.IUniform>>,
  caches?: LandmarkMaterialCaches
): THREE.Mesh {
  const rng = makeRng(hashStringSeed(lm.id) ^ 0x51c1c1e);
  const pos: number[] = [];
  const norm: number[] = [];
  const fracY: number[] = [];
  const sides = 5;

  for (let i = 13; i <= spine.length - 14; i++) {
    const c = spine[i];
    const u = i / (spine.length - 1);
    const centerFactor = 1.0 - Math.abs(u - 0.5) * 2.0; // 1 at keystone
    const countHere = 2 + Math.floor(rng() * 2);

    for (let k = 0; k < countHere; k++) {
      const zOff = (rng() - 0.5) * c.radB * 1.15;
      const xOff = (rng() - 0.5) * 3.8;
      // Shorter icicles right in center apex so aperture clearance stays huge!
      const icicleLen = (3.4 + rng() * 5.8) * (0.65 + (1.0 - centerFactor) * 0.55);
      const icicleRad = 0.55 + rng() * 0.72;
      // Bury the root even where a deep rib has been cut into the soffit.
      const topY = c.y - c.radN * 0.26;
      const tipY = c.y - c.radN * 0.74 - icicleLen;
      const cx = c.x + xOff;
      const cz = c.z + zOff;

      for (let s = 0; s < sides; s++) {
        const a0 = (s / sides) * Math.PI * 2;
        const a1 = ((s + 1) / sides) * Math.PI * 2;
        const x0 = cx + Math.cos(a0) * icicleRad;
        const z0 = cz + Math.sin(a0) * icicleRad;
        const x1 = cx + Math.cos(a1) * icicleRad;
        const z1 = cz + Math.sin(a1) * icicleRad;
        const n0x = Math.cos(a0);
        const n0z = Math.sin(a0);
        const n1x = Math.cos(a1);
        const n1z = Math.sin(a1);
        const nmX = Math.cos((a0 + a1) * 0.5);
        const nmZ = Math.sin((a0 + a1) * 0.5);

        pos.push(x0, topY, z0, x1, topY, z1, cx, tipY, cz);
        norm.push(n0x, -0.18, n0z, n1x, -0.18, n1z, nmX, -0.45, nmZ);
        fracY.push(0.0, 0.0, 1.0);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norm), 3));
  geo.setAttribute('aTipFrac', new THREE.BufferAttribute(new Float32Array(fracY), 1));
  geo.computeBoundingSphere();

  let mat = caches?.icicleMat ?? null;
  if (!mat) {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
      uAuroraIntensity: { value: env.auroraIntensity },
      uTwilightIce: { value: env.isTwilightRidge ? 1.0 : 0.0 },
    };
    mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      uniforms,
      vertexShader: /* glsl */ `
        attribute float aTipFrac;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vTipFrac;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vTipFrac = aTipFrac;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        uniform float uAuroraIntensity;
        uniform float uTwilightIce;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vTipFrac;

        ${SKY_SCATTER_GLSL}
        ${LANDMARK_AERIAL_HAZE_GLSL}

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          vec3 H = normalize(uSunDir + V);

          float fres = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.4);
          float spec = pow(max(abs(dot(N, H)), 0.0), 96.0) * 1.08;
          float backGlow = pow(max(dot(-V, uSunDir), 0.0), 3.0) * 0.46;

          vec3 iceBase = mix(vec3(0.46, 0.80, 0.98), vec3(0.88, 0.96, 1.0), 0.42 + 0.44 * fres + 0.14 * vTipFrac);
          vec3 col = iceBase * mix(vec3(0.75, 0.86, 0.96), uSunColor, 0.50) + uSunColor * (spec + backGlow);
          if (uAuroraIntensity > 0.01) {
            float aurWave = 0.5 + 0.5 * sin(vWorldPos.x * 0.025 + uTime * 0.65 + vWorldPos.z * 0.018);
            vec3 aurCol = mix(vec3(0.08, 0.78, 0.60), vec3(0.24, 0.46, 0.72), aurWave);
            vec3 twilightCol = mix(vec3(0.42, 0.52, 0.72), vec3(0.66, 0.72, 0.88), aurWave);
            col += mix(aurCol, twilightCol, uTwilightIce) * (0.14 + 0.34 * fres + 0.14 * vTipFrac) * uAuroraIntensity * mix(0.16, 0.08, uTwilightIce);
          }

          col = applyLandmarkAerialHaze(
            col,
            vWorldPos,
            -V,
            distToCam,
            1.0,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uHazeDensity,
            uValleyBaseY,
            uGroundBounce,
            uDustFactor,
            uHumidity
          );
          col = min(col, vec3(0.94));

          float alpha = clamp(mix(0.80, 0.50, vTipFrac) + fres * 0.24, 0.0, 0.90);
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    disposables.push(mat);
    if (timeUniforms) timeUniforms.push(uniforms);
    if (caches) caches.icicleMat = mat;
  }

  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 2;
  mesh.userData.isIcicleFringe = true;
  return mesh;
}

// Use an edge of the actual sculpted ring for each plant's root. A radius
// from the centreline misses the rock on steep shoulders or a cleaved face.
function bridgeRoot(rock: THREE.BufferGeometry, rows: number, row: number, turn: number) {
  const pos = rock.getAttribute('position');
  const cols = pos.count / rows;
  const sector = (turn < 0 ? turn + 1 : turn) * (cols - 1);
  const a = row * cols + Math.floor(sector);
  const t = sector - Math.floor(sector);
  return {
    x: pos.getX(a) * (1 - t) + pos.getX(a + 1) * t,
    y: pos.getY(a) * (1 - t) + pos.getY(a + 1) * t,
    z: pos.getZ(a) * (1 - t) + pos.getZ(a + 1) * t,
  };
}

// Account for the vertex animation on individual meshes and merged batches.
const VINE_SWAY = Math.hypot(1.45, 0.72);
const CROWN_SWAY = 0.45;

/** Swaying vines drape from the front and back edges of the karst bridges. */
function buildHangingJungleVinesMesh(
  rock: THREE.BufferGeometry,
  rows: number,
  lm: ScenicLandmarkDef,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  caches?: LandmarkMaterialCaches
): THREE.Mesh {
  const rng = makeRng(hashStringSeed(lm.id) ^ 0x71e5);
  const pos: number[] = [];
  const norm: number[] = [];
  const uvArr: number[] = [];
  const swayArr: number[] = []; // x: hangFrac (0 top..1 tip), y: phase

  const addVineRibbon = (
    topX: number,
    topY: number,
    topZ: number,
    vineLen: number,
    vineW: number,
    yaw: number,
    phase: number
  ) => {
    const segs = 4;
    const dx = Math.cos(yaw) * vineW * 0.5;
    const dz = Math.sin(yaw) * vineW * 0.5;
    const nx = -Math.sin(yaw);
    const nz = Math.cos(yaw);

    for (let s = 0; s < segs; s++) {
      const f0 = s / segs;
      const f1 = (s + 1) / segs;
      const w0 = 1.0 - f0 * 0.55;
      const w1 = 1.0 - f1 * 0.55;
      const y0 = topY - f0 * vineLen;
      const y1 = topY - f1 * vineLen;
      const curl0 = Math.sin(f0 * 4.5 + phase) * 0.45 * f0;
      const curl1 = Math.sin(f1 * 4.5 + phase) * 0.45 * f1;

      const ax = topX + curl0 - dx * w0;
      const az = topZ - dz * w0;
      const bx = topX + curl0 + dx * w0;
      const bz = topZ + dz * w0;
      const cx = topX + curl1 - dx * w1;
      const cz = topZ - dz * w1;
      const ex = topX + curl1 + dx * w1;
      const ez = topZ + dz * w1;

      pos.push(ax, y0, az, cx, y1, cz, bx, y0, bz, bx, y0, bz, cx, y1, cz, ex, y1, ez);
      for (let k = 0; k < 6; k++) norm.push(nx, 0.15, nz);
      // Metres along a vine keep the leaf spacing stable across lengths.
      const v0 = phase + f0 * vineLen, v1 = phase + f1 * vineLen;
      uvArr.push(0, v0, 0, v1, 1, v0, 1, v0, 0, v1, 1, v1);
      swayArr.push(f0, phase, f1, phase, f0, phase, f0, phase, f1, phase, f1, phase);
    }
  };

  for (let i = 9; i <= rows - 10; i++) {
    const u = i / (rows - 1);
    const edgeBias = Math.abs(u - 0.5) * 2.0; // 0 at center apex, ~0.7 at haunches
    const countHere = edgeBias > 0.35 ? 3 : 2;
    for (let k = 0; k < countHere; k++) {
      const side = rng() < 0.5 ? 1 : -1;
      const { x, y, z } = bridgeRoot(rock, rows, i, side * (0.27 + rng() * 0.12));
      // Long outer curtains and a shorter fringe above the flight path.
      const length = edgeBias > 0.38 ? 8 + rng() * 22 : 4 + rng() ** 2 * 11;
      const vineLen = Math.abs(x) < lm.span * 0.21 ? Math.min(length, y - lm.height * 0.71) : length;
      if (vineLen < 2) continue;
      const vineW = 1.12 + rng() * 1.45;
      const yaw = rng() * Math.PI * 2;
      const phase = rng() * Math.PI * 2;
      addVineRibbon(x, y, z, vineLen, vineW, yaw, phase);
      // Crossed second plane for 3D volumetric leafy-vine thickness from every angle
      addVineRibbon(x, y, z, vineLen, vineW * 0.9, yaw + Math.PI * 0.5, phase);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norm), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvArr), 2));
  geo.setAttribute('aSway', new THREE.BufferAttribute(new Float32Array(swayArr), 2));
  geo.computeBoundingSphere();
  geo.boundingSphere!.radius += VINE_SWAY;

  let mat = caches?.vinesMat ?? null;
  if (!mat) {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
    };

    mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      fog: false,
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec2 aSway;
        uniform float uTime;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHang;

        void main() {
          vec3 p = position;
          float hang = aSway.x;
          float phase = aSway.y;
          // Graceful jungle breeze pendulum sway increasing toward vine tips
          float breeze = sin(uTime * 1.35 + phase + hang * 2.4) * 1.45 * hang * hang;
          float gust = cos(uTime * 0.85 + phase * 1.7) * 0.72 * hang;
          p.x += breeze;
          p.z += gust;

          vec4 wp = modelMatrix * vec4(p, 1.0);
          vUv = uv;
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vHang = hang;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyHorizon;
        uniform vec3 uSkyZenith;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;

        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying float vHang;

        ${NOISE_GLSL}
        ${SKY_SCATTER_GLSL}
        ${LANDMARK_AERIAL_HAZE_GLSL}

        void main() {
          // Alternating sprays of pinnae. Keep the pattern attached to the
          // moving stem and combine it into a continuous silhouette at range.
          float lateral = abs(vUv.x - 0.5) * 2.0;
          float spray = vnoise2(vec2(vUv.x * 1.8, vUv.y * 0.65));
          float leaf = vUv.y * 0.84 - lateral * 0.38 + spray * 0.45;
          float phase = fract(leaf + step(0.5, vUv.x) * 0.5);
          float leafWave = 4.0 * phase * (1.0 - phase);
          float farLeaf = smoothstep(0.14, 0.84, fwidth(leaf));
          leafWave = mix(leafWave * leafWave, 0.54, farLeaf);
          float width = mix(0.23, 0.68 + spray * 0.45, leafWave) * (1.0 - vHang * vHang * 0.51);
          if (lateral > width) discard;

          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 viewDir = -toCam / max(distToCam, 0.001);

          float ndl = max((abs(dot(N, uSunDir)) + 0.35) / 1.35, 0.0);
          float sss = pow(max(dot(viewDir, uSunDir), 0.0), 2.5) * 0.34;
          vec3 deepEmerald = vec3(0.016, 0.068, 0.031);
          vec3 sunlitMoss = vec3(0.14, 0.32, 0.07);
          vec3 albedo = mix(deepEmerald, sunlitMoss, vHang * 0.27 + 0.29 * leafWave + 0.2 * lateral + 0.22 * spray);
          vec3 hemi = mix(uGroundBounce * 0.45, mix(uSkyHorizon, uSkyZenith, 0.45) * 0.65, 0.55);
          vec3 col = albedo * (hemi + uSunColor * (ndl * 1.38 + sss));

          col = applyLandmarkAerialHaze(
            col,
            vWorldPos,
            viewDir,
            distToCam,
            1.0,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uHazeDensity,
            uValleyBaseY,
            uGroundBounce,
            uDustFactor,
            uHumidity
          );
          col = min(col, vec3(0.90));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    disposables.push(mat);
    timeUniforms.push(uniforms);
    if (caches) caches.vinesMat = mat;
  }

  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.isKarstVines = true;
  return mesh;
}

/** Layered canopies growing from ledges on the top face of each bridge. */
function buildArchCrownFoliageMesh(
  rock: THREE.BufferGeometry,
  rows: number,
  lm: ScenicLandmarkDef,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  caches?: LandmarkMaterialCaches
): THREE.Mesh {
  const rng = makeRng(hashStringSeed(lm.id) ^ 0x4ca90);
  const pos: number[] = [];
  const norm: number[] = [];
  const tint: number[] = [];
  const hFrac: number[] = [];

  const addDome = (
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    rCol: number,
    gCol: number,
    bCol: number,
    sd: number,
    small = false
  ) => {
    // One broad crown and a smaller side tuft share 62 triangles.
    const segU = small ? 5 : 7;
    const segV = small ? 3 : 4;
    const vert = (iu: number, iv: number): [number, number, number, number, number, number, number] => {
      const uIdx = iu % segU;
      const phi = (uIdx / segU) * Math.PI * 2;
      const theta = (iv / segV) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const nx = sinT * Math.cos(phi);
      let ny = cosT;
      const nz = sinT * Math.sin(phi);
      if (ny < -0.15) ny = -0.15 + (ny + 0.15) * 0.45;
      const j = iv === 0 || iv === segV ? 1.0 : 0.77 + hash3(uIdx + sd, iv, sd) * 0.44;
      const vx = cx + nx * rx * j;
      const vy = cy + ny * ry * j;
      const vz = cz + nz * rz * j;
      const nl = Math.hypot(nx, ny * 1.15, nz) || 1;
      return [vx, vy, vz, nx / nl, (ny * 1.15) / nl, nz / nl, clamp(ny * 0.5 + 0.5, 0, 1)];
    };
    const pushT = (
      a: [number, number, number, number, number, number, number],
      b: [number, number, number, number, number, number, number],
      c: [number, number, number, number, number, number, number]
    ) => {
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      norm.push(a[3], a[4], a[5], b[3], b[4], b[5], c[3], c[4], c[5]);
      tint.push(rCol, gCol, bCol, rCol, gCol, bCol, rCol, gCol, bCol);
      hFrac.push(a[6], b[6], c[6]);
    };
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const v00 = vert(iu, iv);
        const v10 = vert(iu + 1, iv);
        const v01 = vert(iu, iv + 1);
        const v11 = vert(iu + 1, iv + 1);
        if (iv > 0) pushT(v00, v10, v01);
        if (iv < segV - 1) pushT(v10, v11, v01);
      }
    }
  };

  for (let i = 10; i <= rows - 11; i += 2) {
    const clusterCount = 2 + Math.floor(rng() * 2);
    for (let k = 0; k < clusterCount; k++) {
      const turn = (k === 0 ? -0.08 : k === 1 ? 0.08 : 0) + (rng() - 0.5) * 0.17;
      const { x, y, z } = bridgeRoot(rock, rows, i, turn);
      const angle = rng() * Math.PI * 2;
      const radius = 4.9 + rng() * 6.2, height = 3.5 + rng() * 5.8;
      const shade = 0.72 + rng() * 0.45;
      const r = (0.048 + rng() * 0.059) * shade;
      const g = (0.15 + rng() * 0.15) * shade;
      const b = (0.047 + rng() * 0.035) * shade;
      const seed = i * 17 + k * 31;
      addDome(x, y + height * 0.06, z, radius, height, radius * 0.92, r, g, b, seed);
      addDome(
        x + Math.cos(angle) * radius * 0.52, y + height * 0.56, z + Math.sin(angle) * radius * 0.52,
        radius * 0.57, height * 0.61, radius * 0.54, r * 1.35, g * 1.16, b * 0.92, seed + 1, true
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norm), 3));
  geo.setAttribute('aTint', new THREE.BufferAttribute(new Float32Array(tint), 3));
  geo.setAttribute('aHFrac', new THREE.BufferAttribute(new Float32Array(hFrac), 1));
  geo.computeBoundingSphere();
  geo.boundingSphere!.radius += CROWN_SWAY;

  let mat = caches?.crownFoliageMat ?? null;
  if (!mat) {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
      uCloudDensity: { value: env.cloudDensity },
      uCloudBaseY: { value: env.cloudBaseY },
    };

    mat = new THREE.ShaderMaterial({
      fog: false,
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aTint;
        attribute float aHFrac;
        uniform float uTime;
        varying vec3 vRestPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec3 vTint;
        varying float vHFrac;

        void main() {
          float sway = sin(uTime * 1.45 + position.x * 0.09 + position.z * 0.07) * 0.45 * aHFrac;
          vec4 root = modelMatrix * vec4(position, 1.0);
          vRestPos = root.xyz;
          vec4 wp = root + modelMatrix[0] * sway;
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vTint = aTint;
          vHFrac = aHFrac;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        uniform float uCloudDensity;
        uniform float uCloudBaseY;

        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec3 vTint;
        varying float vHFrac;
        varying vec3 vRestPos;

        ${NOISE_GLSL}
        ${SKY_SCATTER_GLSL}
        ${LANDMARK_AERIAL_HAZE_GLSL}
        ${RELIEF_GLSL}

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 viewDir = -toCam / max(distToCam, 0.001);

          // Sample the undeformed crown so individual leaves travel with
          // the branch. At range only the larger gaps remain resolvable.
          float leafMacro = fbm3Fast(vRestPos * 0.22);
          float tuft = fbm3Fast(vRestPos * 0.68);
          float leafFine = vnoise3(vRestPos * 1.85);
          float leafMicro = vnoise3(vRestPos * 4.15);
          float fade = 1.0 - smoothstep(44.0, 260.0, distToCam);
          float relief = tuft * 0.55 + leafFine * 0.31 + leafMicro * 0.14;
          float gap = mix(leafMacro * 0.44 + tuft * 0.56, relief, fade);
          float rimView = 1.0 - clamp(abs(dot(N, -viewDir)), 0.0, 1.0);
          float cut = smoothstep(0.17, 0.95, rimView) * (1.0 - smoothstep(190.0, 640.0, distToCam));
          N = perturbNormalDeriv(vWorldPos, N, relief, 0.51 * fade);
          if (gap < 0.65 * cut) discard;
          vec3 varied = vec3(tuft - leafFine, leafMicro - leafMacro, leafFine - leafMicro);
          N = normalize(N + varied * (0.52 * fade));
          float shade = smoothstep(0.23, 0.71, 0.54 * leafMacro + 0.46 * gap);
          vec3 shadedLeaf = vTint * vec3(0.49, 0.43, 0.51);
          vec3 sunLeaf = vTint * vec3(1.18, 1.08, 0.8);
          vec3 albedo = mix(shadedLeaf, sunLeaf, 0.55 * vHFrac + 0.45 * shade);
          albedo *= 0.46 + 0.22 * shade + 0.63 * gap;

          float cloudShadow = evalCloudShadow(vWorldPos.xz, vWorldPos.y, uSunDir, uTime, uCloudDensity, uCloudBaseY);
          float wrapNdl = max((dot(N, uSunDir) + 0.38) / 1.38, 0.0);
          float leafSSS = pow(max(dot(viewDir, uSunDir), 0.0), 3.0) * 0.26 * vHFrac * cloudShadow;
          vec3 hemi = mix(uGroundBounce * 0.44, mix(uSkyHorizon, uSkyZenith, 0.44) * 0.68, N.y * 0.5 + 0.5);
          vec3 lit = albedo * (hemi * (0.48 + 0.52 * vHFrac) + uSunColor * (wrapNdl * 1.44 * cloudShadow + leafSSS));

          vec3 col = applyLandmarkAerialHaze(
            lit,
            vWorldPos,
            viewDir,
            distToCam,
            1.0,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uHazeDensity,
            uValleyBaseY,
            uGroundBounce,
            uDustFactor,
            uHumidity
          );
          col = min(col, vec3(0.92));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    disposables.push(mat);
    timeUniforms.push(uniforms);
    if (caches) caches.crownFoliageMat = mat;
  }

  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.isKarstCrown = true;
  return mesh;
}

/**
 * Animated frothy breaking white ocean surf collar aprons encircling ocean piers
 * (sea_arch hexagonal basalt column clusters & ocean_rig caissons).
 * Conforms directly to the ocean's live Gerstner swell so breaking white surf NEVER clips
 * beneath ocean wave crests, with organic domain-warped radial lacy erosion (ZERO hard circles!).
 */
interface SurfCollarWaveOpts {
  terrain: TerrainField;
  lm: ScenicLandmarkDef;
  offsetX: number;
  offsetZ: number;
  scaleX: number;
  scaleZ: number;
  isSeaArch?: boolean;
}

function buildSurfFoamCollarMesh(
  innerR: number,
  outerR: number,
  seed: number,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  waveOpts?: SurfCollarWaveOpts,
  caches?: LandmarkMaterialCaches
): THREE.Mesh {
  const isSeaArch = Boolean(waveOpts?.isSeaArch);
  const safeInnerR = Math.max(0.25, innerR);
  const safeOuterR = Math.max(safeInnerR + 0.5, outerR);
  const geo = new THREE.RingGeometry(safeInnerR, safeOuterR, isSeaArch ? 20 : 16, isSeaArch ? 3 : 2);
  geo.rotateX(-Math.PI * 0.5);

  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const vertCount = posAttr.count;
  const depthAttenArr = new Float32Array(vertCount);
  const collarMetaArr = new Float32Array(vertCount * 4);
  const collarLocalXZArr = new Float32Array(vertCount * 2);
  const seaArchFlag = isSeaArch ? 1.0 : 0.0;
  const waterWorldY = env.waterLevel > -900 ? env.waterLevel : (waveOpts?.lm.pos.y ?? 0);
  for (let i = 0; i < vertCount; i++) {
    const px = posAttr.getX(i);
    const pz = posAttr.getZ(i);
    collarLocalXZArr[i * 2] = px;
    collarLocalXZArr[i * 2 + 1] = pz;
    collarMetaArr[i * 4] = seed;
    collarMetaArr[i * 4 + 1] = safeInnerR;
    collarMetaArr[i * 4 + 2] = safeOuterR;
    collarMetaArr[i * 4 + 3] = seaArchFlag;
    if (waveOpts) {
      const lx = waveOpts.offsetX + px * waveOpts.scaleX;
      const lz = waveOpts.offsetZ + pz * waveOpts.scaleZ;
      const wXZ = localToWorldXZ(waveOpts.lm, lx, lz);
      const signedDepth = waterWorldY - waveOpts.terrain.heightAt(wXZ.wx, wXZ.wz);
      depthAttenArr[i] = smoothstep(0.0, 11.0, signedDepth);
    } else {
      depthAttenArr[i] = 0.55;
    }
  }
  geo.setAttribute('aDepthAtten', new THREE.BufferAttribute(depthAttenArr, 1));
  geo.setAttribute('aCollarMeta', new THREE.BufferAttribute(collarMetaArr, 4));
  geo.setAttribute('aCollarLocalXZ', new THREE.BufferAttribute(collarLocalXZArr, 2));
  geo.computeBoundingSphere();

  let mat = caches?.surfCollarMat ?? null;
  if (!mat) {
    const uniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uWaterLevel: { value: env.waterLevel },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
    };

    mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      fog: false,
      uniforms,
      vertexShader: /* glsl */ `
        attribute float aDepthAtten;
        attribute vec4 aCollarMeta;
        attribute vec2 aCollarLocalXZ;
        uniform float uTime;
        uniform float uWaterLevel;

        varying vec2 vCollarXZ;
        varying vec3 vWorldPos;
        varying float vRadialT;
        varying float vSeed;
        varying float vIsSeaArch;

        void addOceanGerstner(
          vec2 p,
          vec2 dir,
          float steepness,
          float wavelength,
          float speed,
          float ampScale,
          inout vec3 disp
        ) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(${oceanGravity(waveOpts?.terrain)} / k) * speed;
          vec2 d = normalize(dir);
          float f = k * (dot(d, p) - c * ${WAVE_TIME_GLSL});
          float a = (steepness / k) * ampScale;
          disp.x += d.x * (a * cos(f));
          disp.y += a * sin(f);
          disp.z += d.y * (a * cos(f));
        }

        void main() {
          // Foam lies on the air side of the interface, never on the seabed.
          if (cameraPosition.y < uWaterLevel) {
            gl_Position = vec4(0., 0., 2., 1.);
            return;
          }
          vCollarXZ = aCollarLocalXZ;
          vSeed = aCollarMeta.x;
          float innerR = aCollarMeta.y;
          float outerR = aCollarMeta.z;
          float isSeaArch = aCollarMeta.w;
          vIsSeaArch = isSeaArch;

          float r = length(aCollarLocalXZ);
          float t = clamp((r - innerR) / max(outerR - innerR, 0.01), 0.0, 1.0);
          vRadialT = t;

          vec4 wp = modelMatrix * vec4(position, 1.0);
          vec3 waveDisp = vec3(0.0);
          if (aDepthAtten > 0.005) {
            addOceanGerstner(wp.xz, vec2(0.84, 0.54), 0.18, 122.0, 1.08, aDepthAtten, waveDisp);
            addOceanGerstner(wp.xz, vec2(-0.42, 0.91), 0.15, 74.0, 1.15, aDepthAtten, waveDisp);
            addOceanGerstner(wp.xz, vec2(0.95, -0.31), 0.12, 42.0, 1.24, aDepthAtten, waveDisp);
          }

          // Ride cleanly atop the live ocean surface + gentle breaking surf swell near basalt rock!
          float swellSway = smoothstep(0.08, 0.52, t) * 0.55;
          float breakerLift = mix(0.12, 0.34, isSeaArch) * (1.0 - smoothstep(0.45, 0.96, t)) *
            (0.65 + 0.35 * sin(t * 11.0 - uTime * 2.8 + wp.x * 0.06));
          wp.x += waveDisp.x * swellSway;
          wp.z += waveDisp.z * swellSway;
          wp.y += waveDisp.y + breakerLift;

          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;

        varying vec2 vCollarXZ;
        varying vec3 vWorldPos;
        varying float vRadialT;
        varying float vSeed;
        varying float vIsSeaArch;

        ${NOISE_GLSL}
        ${SKY_SCATTER_GLSL}
        ${AERIAL_FOG_GLSL}

        void main() {
          float rawT = clamp(vRadialT, 0.0, 1.0);
          float ang = atan(vCollarXZ.y, vCollarXZ.x);
          vec2 angDir = vec2(cos(ang), sin(ang));

          // Organic jagged rocky-coastline radial domain warping so ZERO circular edge ever reads!
          float coastLobeA = fbm2Fast(angDir * 2.1 + vec2(vSeed * 1.37, -vSeed * 0.83) + vWorldPos.xz * 0.018);
          float coastLobeB = fbm2Fast(angDir * 4.6 - vec2(uTime * 0.14, -uTime * 0.11) + vWorldPos.xz * 0.045);
          float shoreBreak = ridgedNoise2(vWorldPos.xz * 0.095 - angDir * uTime * 0.36 + vec2(vSeed));
          float radialWarp = (coastLobeA - 0.5) * 0.28 + (coastLobeB - 0.5) * 0.15 + (shoreBreak - 0.5) * 0.10;
          float t = clamp(rawT + radialWarp, 0.0, 1.0);

          // Multi-octave lacy sea-foam web & aerated bubble breakup
          vec2 driftFlow = angDir * (uTime * 0.62);
          float lacyA = ridgedNoise2(vWorldPos.xz * 0.16 - driftFlow + vec2(coastLobeA * 1.6, -coastLobeB * 1.4));
          float lacyB = ridgedNoise2(vWorldPos.xz * 0.36 + driftFlow * 0.65 + vec2(uTime * 0.28, -uTime * 0.34));
          float bubbles = vnoise2(vWorldPos.xz * 0.92 - vec2(uTime * 0.52, uTime * 0.38));
          float lacy = clamp(lacyA * 0.50 + lacyB * 0.35 + bubbles * 0.15, 0.0, 1.0);
          float fineWeb = smoothstep(0.36, 0.84, lacyA * 0.56 + lacyB * 0.44);

          // Surging concentric breaking wave fronts expanding and receding around the basalt columns!
          float waveFreqA = mix(14.0, 18.5, vIsSeaArch);
          float waveFreqB = mix(22.0, 29.0, vIsSeaArch);
          float swashA = smoothstep(0.24, 0.82, 0.5 + 0.5 * sin(t * waveFreqA - uTime * 3.05 + coastLobeA * 5.2));
          float swashB = smoothstep(0.30, 0.86, 0.5 + 0.5 * sin(t * waveFreqB - uTime * 4.35 - coastLobeB * 4.1));
          float swashC = smoothstep(0.42, 0.90, 0.5 + 0.5 * sin(t * 11.5 + uTime * 2.15 + shoreBreak * 3.6));

          // Feathered breaking whitewater apron hugging both sea-arch basalt clusters vs compact rig leg collar
          float innerCoreEnd = mix(0.30, 0.38, vIsSeaArch);
          float innerApron = (1.0 - smoothstep(0.02, innerCoreEnd, t)) * mix(0.88, 0.92, vIsSeaArch);
          float breakerRing = max(swashA, max(swashB * 0.90, swashC * 0.72)) *
            smoothstep(0.02, 0.14, t) * (1.0 - smoothstep(mix(0.34, 0.48, vIsSeaArch), 0.96, t));

          // Wide lacy erosion mask so inner core and outer tendrils dissolve organically with ZERO white tape edge!
          float outerFeather = (1.0 - smoothstep(0.48, 0.96, t)) * (1.0 - smoothstep(0.80, 1.0, rawT));
          float erosionGate = smoothstep(0.20, 0.72, lacy * 0.64 + coastLobeB * 0.28 + innerApron * 0.34);
          float whiteCrest = clamp((innerApron * (0.68 + 0.48 * fineWeb) + breakerRing * (0.62 + 0.62 * fineWeb)) * erosionGate, 0.0, 1.0);
          // Turbulent turquoise-aqua aerated under-foam glowing right around breaking surf
          float aquaChurn = clamp(
            (innerApron * 0.66 + breakerRing * 0.54) * smoothstep(0.14, 0.54, coastLobeA * 0.55 + lacy * 0.45) * outerFeather,
            0.0,
            1.0
          );

          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 viewDir = -toCam / max(distToCam, 0.001);

          vec3 aquaCol = vec3(0.16, 0.84, 0.90);
          vec3 crispWhite = vec3(0.98, 1.0, 1.0);
          vec3 foamBase = mix(aquaCol, crispWhite, smoothstep(0.12, 0.56, whiteCrest));
          vec3 litFoam = foamBase * mix(vec3(0.90, 0.94, 0.97), uSunColor * 1.06, 0.52);

          // Unified terrain-matched analytical volumetric aerial perspective
          vec3 skyAerial = evalRayleighMieSky(
            vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
          vec3 finalCol = evalAerialVolumetricFog(
            litFoam,
            cameraPosition,
            vWorldPos,
            uSunDir,
            uSunColor,
            midAerialTint,
            skyAerial,
            uHazeDensity * 0.82,
            uValleyBaseY,
            115.0,
            420.0,
            0.85,
            uDustFactor,
            0.78
          );
          finalCol = min(finalCol, vec3(0.96));

          float alpha = clamp(max(whiteCrest * 0.88, aquaChurn * 0.50) * outerFeather, 0.0, 0.86);
          if (alpha < 0.015) discard;
          gl_FragColor = vec4(finalCol, alpha);
        }
      `,
    });

    disposables.push(mat);
    timeUniforms.push(uniforms);
    if (caches) {
      caches.surfCollarMat = mat;
    }
  }

  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 3;
  mesh.userData.isSurfCollar = true;
  return mesh;
}

// ============================================================================
// 4. Individual Hero Landmark Assemblers (All 8 ScenicLandmarkKind Variants)
// ============================================================================

function buildNaturalArchLandmark(
  lm: ScenicLandmarkDef,
  terrain: TerrainField,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  cullRegistry: DistanceCullRegistry,
  caches: LandmarkMaterialCaches,
  protectedObjects: Set<THREE.Object3D>
): THREE.Group {
  const root = new THREE.Group();
  root.position.set(lm.pos.x, lm.pos.y, lm.pos.z);
  root.rotation.y = lm.yaw;

  const seed = hashStringSeed(lm.id);
  const halfSpan = lm.span * 0.5;
  const leftGroundLocalY = sampleMinLocalGroundY(terrain, lm, -halfSpan * 1.06, 0, 24);
  const rightGroundLocalY = sampleMinLocalGroundY(terrain, lm, halfSpan * 1.06, 0, 24);
  // Plunge buried footings deeply below sampled terrain/seabed so ZERO floating bases ever occur!
  const leftBottomY = Math.min(-22, leftGroundLocalY - 24);
  const rightBottomY = Math.min(-22, rightGroundLocalY - 24);

  const isIce = lm.kind === 'ice_arch';
  const isKarst = lm.kind === 'karst_bridge';
  const isSea = lm.kind === 'sea_arch';

  const styleId = isIce ? 0.0 : isKarst ? 1.0 : isSea ? 2.0 : 3.0;
  const rockMat = createGeologicalLandmarkMaterial(
    styleId,
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );

  const iceCrownY = clamp(lm.height * 0.088, 7.6, 11.8);
  const iceCrownZ = clamp(lm.span * 0.105, 10.0, 16.0);
  const spec: ArchSculptSpec = {
    span: lm.span,
    height: lm.height,
    leftBottomY,
    rightBottomY,
    seed,
    pierThicknessX: isIce
      ? iceCrownY * 2.55
      : clamp(lm.span * (isSea ? 0.128 : 0.145), 13.5, 21),
    crownThicknessY: isIce
      ? iceCrownY
      : clamp(lm.height * (isKarst ? 0.115 : isSea ? 0.102 : 0.105), 8.0, 13.0),
    depthZBase: isIce
      ? iceCrownZ * 2.45
      : clamp(lm.span * (isKarst ? 0.175 : isSea ? 0.165 : 0.155), 16, 24),
    depthZCrown: isIce
      ? iceCrownZ
      : clamp(lm.span * (isKarst ? 0.125 : isSea ? 0.108 : 0.095), 9.5, 16.5),
    cragAmp: isIce ? 7.4 : isSea ? 5.6 : 4.8,
    fluteFreq: isSea ? 12.0 : isIce ? 7.5 : isKarst ? 5.0 : 7.0,
    partMode: isIce ? 'ice' : isKarst ? 'karst' : isSea ? 'basalt' : 'sandstone',
    crest: ARCH_CRESTS[lm.id],
    flatTopCrown: isKarst ? 0.85 : isIce ? 0.08 : isSea ? 0.20 : 0.45,
  };

  // Every stone in this arch is unique to one batch. Transform the pieces
  // in place and retain only the combined geometry for the lifetime of the region.
  const { geo: archGeo, spine } = buildSculptedArchGeometry(spec);
  const stones: THREE.BufferGeometry[] = [];
  function appendStone(geo: THREE.BufferGeometry, transform?: THREE.Matrix4) {
    if (transform) geo.applyMatrix4(transform);
    else geo.normalizeNormals();
    stones.push(geo);
  }
  appendStone(archGeo);

  const waterLocalY = (env.waterLevel > -900 ? env.waterLevel : lm.pos.y) - lm.pos.y;

  if (isSea) {
    // Dramatic Giant's Causeway hexagonal columnar basalt pilasters, flared splash-zone sea-stack footings,
    // stepped asymmetric volcanic pinnacle crown & wave-carved sea-cave haunch ribs!
    // Low outer tidal reef basalt prisms are split out so they cull past 1500m without hurting the silhouette.
    const { mainGeo: hexClusterGeo, detailGeo: basaltDetailGeo } = buildHexBasaltColumnClusterGeometry(
      spec,
      spine,
      waterLocalY
    );
    appendStone(hexClusterGeo);
    if (basaltDetailGeo) appendStone(basaltDetailGeo);
  } else {
    // Sculpted flanking rock abutment shoulders deeply anchored around BOTH legs
    const moundMode = isIce ? 'faceted' : isKarst ? 'smooth' : 'stratified';
    const shoulderSides: Array<{ sign: -1 | 1; bottomY: number; sdOff: number }> = [
      { sign: -1, bottomY: leftBottomY, sdOff: 17 },
      { sign: 1, bottomY: rightBottomY, sdOff: 43 },
    ];
    const moundMat4 = new THREE.Matrix4();
    for (const s of shoulderSides) {
      const moundGeo = buildSculptedRockMoundGeometry(
        spec.pierThicknessX * (isIce ? 0.96 : 1.18),
        lm.height * (isKarst ? 0.42 : isIce ? 0.46 : 0.36),
        Math.max(26, Math.abs(s.bottomY) + 12),
        spec.depthZBase * (isIce ? 1.08 : 1.24),
        seed + s.sdOff,
        0.0,
        isIce ? 0.42 : 0.28,
        moundMode
      );
      moundMat4.makeTranslation(s.sign * halfSpan * 1.16, 0, s.sign * 2.5);
      appendStone(moundGeo, moundMat4);
    }
  }

  // Biome-specific signature craft details!
  if (isIce) {
    const icicles = buildIcicleFringeMesh(spine, lm, env, disposables, timeUniforms, caches);
    root.add(icicles);
    protectedObjects.add(icicles);
  } else if (isKarst) {
    const vines = buildHangingJungleVinesMesh(archGeo, spine.length, lm, env, disposables, timeUniforms, caches);
    root.add(vines);
    protectedObjects.add(vines);
    const crownFoliage = buildArchCrownFoliageMesh(archGeo, spine.length, lm, env, disposables, timeUniforms, caches);
    root.add(crownFoliage);
    protectedObjects.add(crownFoliage);
  } else if (isSea) {
    // Animated frothy breaking white ocean surf collar aprons hugging BOTH left & right basalt abutment clusters!
    const surfY = waterLocalY + 0.35;
    for (const sign of [-1, 1] as const) {
      const collarX = sign * (halfSpan * 1.08 + 5.0);
      const scaleX = 1.14;
      const scaleZ = 1.08;
      const collar = buildSurfFoamCollarMesh(
        spec.pierThicknessX * 0.32,
        spec.pierThicknessX * 3.18,
        (seed % 100) * 0.17 + sign * 3.1,
        env,
        disposables,
        timeUniforms,
        {
          terrain,
          lm,
          offsetX: collarX,
          offsetZ: 0,
          scaleX,
          scaleZ,
          isSeaArch: true,
        },
        caches
      );
      collar.position.set(collarX, surfY, 0);
      collar.scale.set(scaleX, 1.0, scaleZ);
      root.add(collar);
      protectedObjects.add(collar);
    }
  } else {
    // Desert Arch: clustered stratified red Navajo sandstone talus slabs merged into the arch batch
    // so all 40 talus boulders across a world collapse cleanly with their parent arches (zero extra casters!).
    const rng = makeRng(seed ^ 0xde5e7);
    const bPos = new THREE.Vector3();
    const bEuler = new THREE.Euler();
    const bQuat = new THREE.Quaternion();
    const bScale = new THREE.Vector3(1, 1, 1);
    const bMat4 = new THREE.Matrix4();
    for (const sign of [-1, 1] as const) {
      for (let b = 0; b < 5; b++) {
        const ang = (b / 5) * Math.PI * 2 + rng() * 0.65;
        const rad = spec.pierThicknessX * (0.95 + rng() * 0.85);
        const lx = sign * halfSpan * 1.08 + Math.cos(ang) * rad;
        const lz = Math.sin(ang) * rad * 1.1;
        const wXZ = localToWorldXZ(lm, lx, lz);
        const localGroundY = terrain.heightAt(wXZ.wx, wXZ.wz) - lm.pos.y;
        const bRx = 4.2 + rng() * 5.8;
        const bRy = 3.6 + rng() * 5.2;
        const bRz = 3.8 + rng() * 5.4;
        const bGeo = buildSculptedRockMoundGeometry(
          bRx,
          bRy,
          bRy + 6.5,
          bRz,
          seed + b * 29 + sign * 11,
          0.25,
          0.32,
          'stratified'
        );
        bPos.set(lx, localGroundY - 0.8, lz);
        bEuler.set(0, rng() * Math.PI * 2, 0);
        bQuat.setFromEuler(bEuler);
        bMat4.compose(bPos, bQuat, bScale);
        appendStone(bGeo, bMat4);
      }
    }
  }

  const shell = mergeGeometriesWithCustomAttrs(stones, GEO_CUSTOM_ATTRS);
  for (const part of stones) part.dispose();
  disposables.push(shell);
  const mesh = new THREE.Mesh(shell, rockMat);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.userData.geoStyleId = styleId;
  mesh.userData.reflectionMacro = true;
  protectedObjects.add(mesh);
  root.add(mesh);

  return root;
}

/**
 * 1979 Retro-Futurist High-Altitude Weather Observatory Dome & Rotating Parabolic Radar Spire:
 * Monumental geodesic dome with deeply buried concrete foundation piers, geodesic structural ribs,
 * slit telescope aperture, warm amber control-room glow slit, and crisp red aviation warning strobe.
 */
function buildObservatoryDomeLandmark(
  lm: ScenicLandmarkDef,
  terrain: TerrainField,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  updaters: Array<(simTime: number) => void>,
  cullRegistry: DistanceCullRegistry,
  caches: LandmarkMaterialCaches,
  protectedObjects: Set<THREE.Object3D>
): THREE.Group {
  const root = new THREE.Group();
  root.position.set(lm.pos.x, lm.pos.y, lm.pos.z);
  root.rotation.y = lm.yaw;

  const explicitScale = (lm as ScenicLandmarkDef & { scale?: number }).scale ?? 1.0;
  const sizeBoost = explicitScale > 1.01 ? explicitScale : lm.span < 36 ? 1.52 : 1.0;
  const rBase = Math.max(20, lm.span * 0.56 * sizeBoost);
  const totalH = Math.max(44, lm.height * sizeBoost);
  const minRimLocalY = sampleMinLocalGroundY(terrain, lm, 0, 0, rBase * 0.92);
  const plinthBottomY = Math.min(-32, minRimLocalY - 30);
  const plinthTopY = 5.4;
  const plinthH = plinthTopY - plinthBottomY;

  // Unified terrain-matched architectural PBR materials with live evalCloudShadow + 3x3 PCF sun shadows!
  // Weathered dark alpine granite-concrete (#2f353e-#484f58) with triplanar rock weathering so the
  // observatory's octagonal buttresses & deep anchor skirt merge seamlessly into dark alpine granite spurs!
  const foundationGraniteMat = createArchitecturalLandmarkMaterial(
    { color: 0x3b424c, roughness: 0.90, metalness: 0.05, weathering: 'alpine_granite_concrete' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const terraceConcreteMat = createArchitecturalLandmarkMaterial(
    { color: 0x484f58, roughness: 0.86, metalness: 0.08, weathering: 'alpine_granite_concrete' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const titaniumMat = createArchitecturalLandmarkMaterial(
    { color: 0xcbd4dc, roughness: 0.30, metalness: 0.58 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const darkSteelMat = createArchitecturalLandmarkMaterial(
    { color: 0x353c46, roughness: 0.44, metalness: 0.74 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const accentOrangeMat = createArchitecturalLandmarkMaterial(
    { color: 0xc25b2a, roughness: 0.42, metalness: 0.26 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const glassMat = createArchitecturalLandmarkMaterial(
    { color: 0x162636, roughness: 0.12, metalness: 0.88 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const controlSlitMat = createArchitecturalLandmarkMaterial(
    {
      color: 0x3a2510,
      roughness: 0.22,
      metalness: 0.45,
      emissive: new THREE.Color(0.95, 0.58, 0.18),
    },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  caches.reflectionMacroMats.add(foundationGraniteMat);
  caches.reflectionMacroMats.add(titaniumMat);
  caches.reflectionMacroMats.add(darkSteelMat);
  const { mat: beaconMat, colorValue: beaconColor } = createHazeFadedEmissiveMaterial(
    new THREE.Color(1.55, 0.16, 0.08),
    env,
    disposables,
    caches
  );

  const obsBatcher = new StaticMeshBatcher(disposables);
  const obsPos = new THREE.Vector3();
  const obsEuler = new THREE.Euler();
  const obsQuat = new THREE.Quaternion();
  const obsScale = new THREE.Vector3(1, 1, 1);
  const obsMat4 = new THREE.Matrix4();

  // 1. Tightened octagonal alpine granite-concrete bastion + deep -30 m rock foundation skirt
  //    + 8 spur-hugging radial buttress piers (zero cliff overhang on narrow alpine spurs!)
  const plinthGeo = getSharedCylinder(rBase * 0.80, rBase * 0.72, plinthH, 10);
  obsPos.set(0, plinthBottomY + plinthH * 0.5, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, foundationGraniteMat, true, true, plinthGeo, obsMat4);

  const skirtTopY = -1.5;
  const skirtBottomY = Math.min(-34, minRimLocalY - 32);
  const skirtH = skirtTopY - skirtBottomY;
  const skirtGeo = getSharedCylinder(rBase * 0.70, rBase * 0.90, skirtH, 12);
  obsPos.set(0, skirtBottomY + skirtH * 0.5, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, foundationGraniteMat, true, true, skirtGeo, obsMat4);

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const px = Math.cos(a) * rBase * 0.72;
    const pz = Math.sin(a) * rBase * 0.72;
    const pierMinGroundY = sampleMinLocalGroundY(terrain, lm, px, pz, 5.5);
    const pierBottomY = Math.min(plinthBottomY - 6, pierMinGroundY - 30);
    const pierTopY = plinthTopY + 0.4;
    const pierH = pierTopY - pierBottomY;
    const pierGeo = getSharedBox(rBase * 0.16, pierH, rBase * 0.22);
    obsPos.set(px, pierBottomY + pierH * 0.5, pz);
    obsEuler.set(0, -a + Math.PI * 0.5, 0);
    obsQuat.setFromEuler(obsEuler);
    obsMat4.compose(obsPos, obsQuat, obsScale);
    obsBatcher.add(root, foundationGraniteMat, true, true, pierGeo, obsMat4);

    // Lower tucked granite-concrete haunch footing gripping inside the steep mountain spur flank
    const haunchH = Math.max(8.0, pierH * 0.52);
    const haunchGeo = getSharedCylinder(rBase * 0.10, rBase * 0.18, haunchH, 6);
    obsPos.set(
      Math.cos(a) * rBase * 0.72,
      pierBottomY + haunchH * 0.5,
      Math.sin(a) * rBase * 0.72
    );
    obsEuler.set(0, -a, 0);
    obsQuat.setFromEuler(obsEuler);
    obsMat4.compose(obsPos, obsQuat, obsScale);
    obsBatcher.add(root, foundationGraniteMat, true, true, haunchGeo, obsMat4);
  }

  // Upper weathered alpine granite-concrete terrace deck pad
  const padGeo = getSharedCylinder(rBase * 0.78, rBase * 0.75, 1.6, 16);
  obsPos.set(0, plinthTopY + 0.8, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, terraceConcreteMat, true, true, padGeo, obsMat4);

  // 2. Main Observatory Cylindrical Drum + Panoramic Glass + Warm Amber Control-Room Glow Slit
  const domeR = rBase * 0.66;
  const drumH = totalH * 0.28;
  const drumBaseY = plinthTopY + 1.6;

  const drumGeo = getSharedCylinder(domeR, domeR * 1.05, drumH, 24);
  obsPos.set(0, drumBaseY + drumH * 0.5, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, titaniumMat, true, true, drumGeo, obsMat4);

  // Recessed panoramic dark glass viewport band encircling the drum
  const windowBandGeo = getSharedCylinder(domeR * 1.024, domeR * 1.024, drumH * 0.28, 24);
  obsPos.set(0, drumBaseY + drumH * 0.62, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, glassMat, true, true, windowBandGeo, obsMat4);

  // Warm amber control-room glow slit nestled inside the panoramic observation deck!
  const glowSlitGeo = getSharedCylinder(domeR * 1.029, domeR * 1.029, drumH * 0.11, 24);
  obsPos.set(0, drumBaseY + drumH * 0.61, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, controlSlitMat, false, true, glowSlitGeo, obsMat4);

  // Retro-futurist 1979 aerospace orange trim band around upper drum collar
  const trimBandGeo = getSharedCylinder(domeR * 1.04, domeR * 1.04, drumH * 0.10, 24);
  obsPos.set(0, drumBaseY + drumH * 0.92, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, accentOrangeMat, true, true, trimBandGeo, obsMat4);

  // 3. Cantilevered Steel Catwalk Balcony & Guardrail Ring (solid 3D slab visible from above & below!)
  const catwalkY = drumBaseY + drumH * 0.34;
  const catwalkGeo = getSharedCylinder(domeR * 1.32, domeR * 1.28, 0.76, 28);
  obsPos.set(0, catwalkY, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, darkSteelMat, true, true, catwalkGeo, obsMat4);

  const railGeo = new THREE.TorusGeometry(domeR * 1.30, 0.18, 6, 32);
  railGeo.rotateX(Math.PI * 0.5);
  disposables.push(railGeo);
  obsPos.set(0, catwalkY + 1.3, 0);
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, darkSteelMat, true, true, railGeo, obsMat4);

  // Support struts under catwalk
  const strutGeo = getSharedBox(0.36, 2.4, domeR * 0.34);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    obsPos.set(Math.sin(a) * domeR * 1.14, catwalkY - 0.95, Math.cos(a) * domeR * 1.14);
    obsEuler.set(0.48, a, 0);
    obsQuat.setFromEuler(obsEuler);
    obsMat4.compose(obsPos, obsQuat, obsScale);
    obsBatcher.add(root, darkSteelMat, true, true, strutGeo, obsMat4);
  }

  // 4. Sculpted Geodesic Brushed-Titanium Observatory Hemisphere + Rich Geodesic Structural Ribs + Slit Telescope Aperture
  const domeCenterY = drumBaseY + drumH;
  const domeGeo = new THREE.SphereGeometry(domeR, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.52);
  disposables.push(domeGeo);
  obsPos.set(0, domeCenterY, 0);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, titaniumMat, true, true, domeGeo, obsMat4);

  // Rich 3D Geodesic Meridian & Latitude Structural Ribs wrapping the dome hemisphere!
  const meridianRibGeo = new THREE.TorusGeometry(domeR * 1.008, domeR * 0.022, 6, 28, Math.PI);
  disposables.push(meridianRibGeo);
  for (let i = 0; i < 6; i++) {
    obsPos.set(0, domeCenterY, 0);
    obsEuler.set(0, (i / 6) * Math.PI, 0);
    obsQuat.setFromEuler(obsEuler);
    obsMat4.compose(obsPos, obsQuat, obsScale);
    obsBatcher.add(root, darkSteelMat, true, true, meridianRibGeo, obsMat4);
  }
  for (const latDeg of [26, 52]) {
    const latRad = (latDeg * Math.PI) / 180;
    const ringR = Math.cos(latRad) * domeR * 1.008;
    const ringY = domeCenterY + Math.sin(latRad) * domeR;
    const latRibGeo = new THREE.TorusGeometry(ringR, domeR * 0.020, 6, 32);
    latRibGeo.rotateX(Math.PI * 0.5);
    disposables.push(latRibGeo);
    obsPos.set(0, ringY, 0);
    obsQuat.identity();
    obsMat4.compose(obsPos, obsQuat, obsScale);
    obsBatcher.add(root, darkSteelMat, true, true, latRibGeo, obsMat4);
  }

  // Slit shutter dark arched housing + twin shutter rail ribs + optical Cassegrain telescope barrel!
  const slitArcGeo = new THREE.TorusGeometry(domeR * 1.022, domeR * 0.062, 8, 22, Math.PI * 0.54);
  disposables.push(slitArcGeo);
  for (const offset of [-domeR * 0.165, domeR * 0.165]) {
    obsPos.set(offset, domeCenterY, 0);
    obsEuler.set(0, Math.PI * 0.5, Math.PI * 0.02);
    obsQuat.setFromEuler(obsEuler);
    obsMat4.compose(obsPos, obsQuat, obsScale);
    obsBatcher.add(root, darkSteelMat, true, true, slitArcGeo, obsMat4);
  }
  const slitVoidGeo = getSharedBox(domeR * 0.28, domeR * 0.92, domeR * 0.98);
  obsPos.set(0, domeCenterY + domeR * 0.44, domeR * 0.18);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, glassMat, true, true, slitVoidGeo, obsMat4);

  const scopeGeo = getSharedCylinder(domeR * 0.115, domeR * 0.135, domeR * 0.88, 16);
  const scopeRingGeo = new THREE.TorusGeometry(domeR * 0.122, domeR * 0.02, 6, 16);
  scopeRingGeo.rotateX(Math.PI * 0.5);
  disposables.push(scopeRingGeo);
  const scopeMat4 = new THREE.Matrix4();
  obsPos.set(0, domeCenterY + domeR * 0.48, domeR * 0.43);
  obsEuler.set(Math.PI * 0.28, 0, 0);
  obsQuat.setFromEuler(obsEuler);
  scopeMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, darkSteelMat, true, true, scopeGeo, scopeMat4);
  const scopeRingLocal = new THREE.Matrix4().makeTranslation(0, domeR * 0.42, 0);
  obsMat4.multiplyMatrices(scopeMat4, scopeRingLocal);
  obsBatcher.add(root, accentOrangeMat, true, true, scopeRingGeo, obsMat4);

  // 5. Flanking Radar Spire Tower (seated cleanly inside tightened terrace pad) + Rotating Parabolic Dish + Red Beacon!
  const spireX = rBase * 0.56;
  const spireZ = -rBase * 0.34;
  const spireH = Math.max(18, totalH - 6);
  const spireGeo = getSharedCylinder(0.72, 1.68, spireH, 8);
  obsPos.set(spireX, plinthTopY + spireH * 0.5, spireZ);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, darkSteelMat, true, true, spireGeo, obsMat4);

  // Rotating parabolic aerospace radar dish assembly
  const dishPivot = new THREE.Group();
  dishPivot.position.set(spireX, plinthTopY + spireH * 0.72, spireZ);
  const dishPts: THREE.Vector2[] = [];
  const dishR = clamp(rBase * 0.34, 4.8, 8.6);
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const rad = t * dishR;
    const depth = t * t * dishR * 0.34;
    dishPts.push(new THREE.Vector2(rad, depth));
  }
  const dishGeo = new THREE.LatheGeometry(dishPts, 20);
  const dishMat = createArchitecturalLandmarkMaterial(
    { color: 0xd0d8df, roughness: 0.26, metalness: 0.66, side: THREE.DoubleSide },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  disposables.push(dishGeo);
  const dishMesh = new THREE.Mesh(dishGeo, dishMat);
  dishMesh.rotation.x = Math.PI * 0.34; // tilted upward scanning the sky!
  dishMesh.castShadow = true;
  dishMesh.receiveShadow = true;
  dishPivot.add(dishMesh);

  // Parabolic feed-horn mast
  const feedGeo = getSharedCylinder(0.16, 0.28, dishR * 0.62, 6);
  const feedMesh = new THREE.Mesh(feedGeo, accentOrangeMat);
  feedMesh.position.set(0, dishR * 0.24, dishR * 0.28);
  feedMesh.rotation.x = Math.PI * 0.34;
  feedMesh.castShadow = false;
  feedMesh.receiveShadow = true;
  dishPivot.add(feedMesh);
  root.add(dishPivot);
  protectedObjects.add(dishPivot);

  // Crisp Blinking Aviation Red Obstruction Beacons (Radar Spire Apex + Geodesic Dome Crown)
  const beaconApexY = plinthTopY + spireH + 1.0;
  const beaconGeo = new THREE.SphereGeometry(0.88, 12, 8);
  disposables.push(beaconGeo);
  obsPos.set(spireX, beaconApexY, spireZ);
  obsQuat.identity();
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsBatcher.add(root, beaconMat, false, false, beaconGeo, obsMat4);
  const domeBeaconPosY = domeCenterY + domeR + 0.55;
  const domeBeaconPosZ = -domeR * 0.14;
  obsPos.set(0, domeBeaconPosY, domeBeaconPosZ);
  obsScale.setScalar(0.75);
  obsMat4.compose(obsPos, obsQuat, obsScale);
  obsScale.set(1, 1, 1);
  obsBatcher.add(root, beaconMat, false, false, beaconGeo, obsMat4);
  const spireStrobe = createLongRangeStrobeMesh(new THREE.Color(1.0, 0.16, 0.08), 3.2, 52.0, disposables, caches, 2200);
  spireStrobe.mesh.position.set(spireX, beaconApexY, spireZ);
  const domeStrobe = createLongRangeStrobeMesh(new THREE.Color(1.0, 0.18, 0.08), 2.4, 38.0, disposables, caches, 2200);
  domeStrobe.mesh.position.set(0, domeBeaconPosY, domeBeaconPosZ);
  protectedObjects.add(spireStrobe.mesh);
  protectedObjects.add(domeStrobe.mesh);
  root.add(spireStrobe.mesh, domeStrobe.mesh);
  obsBatcher.flush();

  const phaseOffset = (hashStringSeed(lm.id) % 100) * 0.0628;
  updaters.push((simTime: number) => {
    dishPivot.rotation.y = simTime * 0.55 + phaseOffset;
    // Crisp aviation beacon blink cadence (~0.85 Hz double-sharp pulse)
    const blinkCycle = (simTime * 0.85 + phaseOffset) % 1.0;
    const flashA = blinkCycle < 0.14 ? Math.sin((blinkCycle / 0.14) * Math.PI) : 0.0;
    const flashB = blinkCycle > 0.22 && blinkCycle < 0.34 ? Math.sin(((blinkCycle - 0.22) / 0.12) * Math.PI) : 0.0;
    const flash = Math.max(flashA, flashB * 0.78, 0.08);
    beaconColor.setRGB(0.45 + flash * 1.55, 0.04 + flash * 0.16, 0.02 + flash * 0.08);
    spireStrobe.intensity.value = 0.24 + flash * 1.15;
    domeStrobe.intensity.value = 0.18 + flash * 0.85;
  });

  return root;
}

/**
 * Museum-Grade 1979 Offshore Oceanographic Research Platform, Latticework Pedestal Crane,
 * 2-Story Telemetry Bridge, Helipad ('H') & Architectural Fresnel Lighthouse
 */
function* buildOceanRigLandmarkSteps(
  lm: ScenicLandmarkDef,
  terrain: TerrainField,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  updaters: Array<(simTime: number) => void>,
  cullRegistry: DistanceCullRegistry,
  caches: LandmarkMaterialCaches,
  protectedObjects: Set<THREE.Object3D>,
  yieldTag: string
): Generator<string, THREE.Group, void> {
  const root = new THREE.Group();
  root.position.set(lm.pos.x, lm.pos.y, lm.pos.z);
  root.rotation.y = lm.yaw;

  const legSpread = clamp(lm.span * 0.36, 12, 18);
  const deckY = 19.5;
  const cellarY = deckY - 3.8;
  const mainDeckTopY = deckY + 1.55;
  const towerTopY = Math.max(60, lm.height);
  const waterLocalY = (env.waterLevel > -900 ? env.waterLevel : lm.pos.y) - lm.pos.y;

  const legOffsets: Array<[number, number]> = [
    [-legSpread, -legSpread],
    [legSpread, -legSpread],
    [legSpread, legSpread],
    [-legSpread, legSpread],
  ];

  // Sample deepest seabed elevation across the full rig footprint AND each individual caisson leg!
  let minSeabedLocalY = sampleMinLocalGroundY(terrain, lm, 0, 0, legSpread * 1.65);
  for (let i = 0; i < legOffsets.length; i++) {
    const [lx, lz] = legOffsets[i];
    const legGroundY = sampleMinLocalGroundY(terrain, lm, lx, lz, 8.5);
    if (legGroundY < minSeabedLocalY) minSeabedLocalY = legGroundY;
  }
  const legBottomY = Math.min(waterLocalY - 32, minSeabedLocalY - 18);
  const legH = deckY - legBottomY;

  // ---- Weather-Patina 1979 Marine Architectural PBR Materials ----
  const slateSteelMat = createArchitecturalLandmarkMaterial(
    { color: 0x2a3541, roughness: 0.54, metalness: 0.72, weathering: 'marine_steel' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const darkTrussMat = createArchitecturalLandmarkMaterial(
    { color: 0x1e2730, roughness: 0.58, metalness: 0.74, weathering: 'marine_steel' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const weatheredOchreMat = createArchitecturalLandmarkMaterial(
    { color: 0x9b4622, roughness: 0.52, metalness: 0.24, weathering: 'marine_hull' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const marineWhiteMat = createArchitecturalLandmarkMaterial(
    { color: 0xbec5c8, roughness: 0.46, metalness: 0.20, weathering: 'marine_white' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const helipadDeckMat = createArchitecturalLandmarkMaterial(
    { color: 0x262f36, roughness: 0.78, metalness: 0.28, weathering: 'helipad_deck' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const safetyYellowMat = createArchitecturalLandmarkMaterial(
    { color: 0xc99a24, roughness: 0.48, metalness: 0.16, weathering: 'marine_hull' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const marineGlassMat = createArchitecturalLandmarkMaterial(
    { color: 0x0d2130, roughness: 0.10, metalness: 0.90 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const brassMat = createArchitecturalLandmarkMaterial(
    { color: 0xb98d3c, roughness: 0.22, metalness: 0.88 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const copperRoofMat = createArchitecturalLandmarkMaterial(
    { color: 0x3b5852, roughness: 0.48, metalness: 0.58, weathering: 'marine_steel' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const amberSlitMat = createArchitecturalLandmarkMaterial(
    {
      color: 0x3b2410,
      roughness: 0.22,
      metalness: 0.40,
      emissive: new THREE.Color(1.05, 0.62, 0.18),
    },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  caches.reflectionMacroMats.add(slateSteelMat);
  caches.reflectionMacroMats.add(darkTrussMat);
  caches.reflectionMacroMats.add(weatheredOchreMat);
  caches.reflectionMacroMats.add(marineWhiteMat);
  const { mat: lanternGlowMat } = createHazeFadedEmissiveMaterial(
    new THREE.Color(1.52, 1.12, 0.54),
    env,
    disposables,
    caches
  );
  const { mat: amberNavMat, colorValue: amberNavColor } = createHazeFadedEmissiveMaterial(
    new THREE.Color(1.38, 0.82, 0.18),
    env,
    disposables,
    caches
  );
  const { mat: redBeaconMat, colorValue: redBeaconColor } = createHazeFadedEmissiveMaterial(
    new THREE.Color(1.52, 0.16, 0.08),
    env,
    disposables,
    caches
  );

  // Shared open-ended low-poly struts from global primitive cache (NEVER pushed to per-world disposables!)
  const unitCyl6Geo = getSharedCylinder(1, 1, 1, 4, true);
  const unitCyl8Geo = getSharedCylinder(1, 1, 1, 6, true);
  const unitBoxGeo = getSharedBox(1, 1, 1);
  const batcher = new StaticMeshBatcher(disposables);
  try {

  const upVec = new THREE.Vector3(0, 1, 0);
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpMid = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler();
  const tmpMat4 = new THREE.Matrix4();
  const identQuat = new THREE.Quaternion();
  let curTransform: THREE.Matrix4 | null = null;

  const addStrut = (
    parent: THREE.Object3D,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    radius: number,
    mat: THREE.Material,
    highSegs = false,
    castShadow = true
  ) => {
    tmpA.set(ax, ay, az);
    tmpB.set(bx, by, bz);
    tmpDir.subVectors(tmpB, tmpA);
    const len = tmpDir.length();
    if (len < 1e-4) return;
    tmpMid.addVectors(tmpA, tmpB).multiplyScalar(0.5);
    tmpScale.set(radius, len, radius);
    tmpQuat.setFromUnitVectors(upVec, tmpDir.normalize());
    tmpMat4.compose(tmpMid, tmpQuat, tmpScale);
    if (curTransform) tmpMat4.premultiply(curTransform);
    batcher.add(parent, mat, castShadow, true, highSegs ? unitCyl8Geo : unitCyl6Geo, tmpMat4);
  };

  const addBox = (
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    mat: THREE.Material,
    castShadow = true
  ): void => {
    tmpMid.set(x, y, z);
    tmpScale.set(sx, sy, sz);
    tmpMat4.compose(tmpMid, identQuat, tmpScale);
    if (curTransform) tmpMat4.premultiply(curTransform);
    batcher.add(parent, mat, castShadow, true, unitBoxGeo, tmpMat4);
  };

  const addBatched = (
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    castShadow = true,
    _receiveShadow = true,
    rx = 0,
    ry = 0,
    rz = 0,
    sx = 1,
    sy = 1,
    sz = 1
  ): void => {
    tmpMid.set(x, y, z);
    if (rx !== 0 || ry !== 0 || rz !== 0) {
      tmpEuler.set(rx, ry, rz);
      tmpQuat.setFromEuler(tmpEuler);
    } else {
      tmpQuat.identity();
    }
    tmpScale.set(sx, sy, sz);
    tmpMat4.compose(tmpMid, tmpQuat, tmpScale);
    if (curTransform) tmpMat4.premultiply(curTransform);
    batcher.add(parent, mat, castShadow, true, geo, tmpMat4);
  };

  // =========================================================================
  // 1. Open Cross-Braced X-Truss Jacket Legs, Submerged Pile Footings & Moonpool Riser
  // =========================================================================
  const legGeo = getSharedCylinder(1.65, 2.35, legH, 12);
  const pileGeo = getSharedCylinder(3.2, 4.2, 11.0, 10);
  const collarRingGeo = getSharedCylinder(2.15, 2.22, 1.05, 12);

  const jacketTiers = [waterLocalY - 9.5, waterLocalY + 4.2, cellarY - 0.5];

  for (let i = 0; i < legOffsets.length; i++) {
    const [lx, lz] = legOffsets[i];
    addBatched(root, legGeo, slateSteelMat, lx, legBottomY + legH * 0.5, lz, true, true);

    // Welded steel collar sleeves at each truss joint elevation
    for (const ty of jacketTiers) {
      addBatched(root, collarRingGeo, darkTrussMat, lx, ty, lz, true, true);
    }

    // Submerged seabed pile anchor footing at base of each caisson
    const localSeabedY = sampleMinLocalGroundY(terrain, lm, lx, lz, 4.5);
    addBatched(root, pileGeo, darkTrussMat, lx, localSeabedY - 2.0, lz, true, true);

    // Animated frothy ocean surf collar lapping each jacket leg at water level!
    const collar = buildSurfFoamCollarMesh(
      2.15,
      9.8,
      i * 4.3 + 1.7,
      env,
      disposables,
      timeUniforms,
      {
        terrain,
        lm,
        offsetX: lx,
        offsetZ: lz,
        scaleX: 1.0,
        scaleZ: 1.0,
        isSeaArch: false,
      },
      caches
    );
    collar.position.set(lx, waterLocalY + 0.35, lz);
    root.add(collar);
    protectedObjects.add(collar);
  }

  // Central oceanographic moonpool / deep-sea sensor riser pipe cluster descending from cellar deck into ocean!
  const riserH = cellarY - (waterLocalY - 22.0);
  const riserCenterY = (cellarY + (waterLocalY - 22.0)) * 0.5;
  for (const [rx, rz, rr] of [
    [0, 0, 0.92],
    [1.65, 0.65, 0.44],
    [-1.55, -0.75, 0.44],
  ] as const) {
    addStrut(root, rx, riserCenterY - riserH * 0.5, rz, rx, riserCenterY + riserH * 0.5, rz, rr, darkTrussMat, true);
  }
  const riserCollar = buildSurfFoamCollarMesh(
    1.4,
    6.2,
    19.4,
    env,
    disposables,
    timeUniforms,
    {
      terrain,
      lm,
      offsetX: 0,
      offsetZ: 0,
      scaleX: 1.0,
      scaleZ: 1.0,
      isSeaArch: false,
    },
    caches
  );
  riserCollar.position.set(0, waterLocalY + 0.35, 0);
  root.add(riserCollar);
  protectedObjects.add(riserCollar);

  // Horizontal perimeter ring girders + 2-tier open X-truss diagonal bracing + interior cross-ties to moonpool riser
  for (const ty of jacketTiers) {
    for (let side = 0; side < 4; side++) {
      const [ax, az] = legOffsets[side];
      const [bx, bz] = legOffsets[(side + 1) % 4];
      addStrut(root, ax, ty, az, bx, ty, bz, 0.46, slateSteelMat, true);
    }
    // Interior X tie-beams linking all 4 jacket legs into the central riser shaft
    addStrut(root, -legSpread, ty, -legSpread, legSpread, ty, legSpread, 0.34, darkTrussMat);
    addStrut(root, legSpread, ty, -legSpread, -legSpread, ty, legSpread, 0.34, darkTrussMat);
  }

  // Two full open X-truss diagonal tiers (submerged/splash tier + above-water air tier!)
  const diagTierPairs: Array<[number, number]> = [
    [jacketTiers[0], jacketTiers[1]],
    [jacketTiers[1], jacketTiers[2]],
  ];
  for (const [yLow, yHigh] of diagTierPairs) {
    for (let side = 0; side < 4; side++) {
      const [ax, az] = legOffsets[side];
      const [bx, bz] = legOffsets[(side + 1) % 4];
      addStrut(root, ax, yLow, az, bx, yHigh, bz, 0.36, slateSteelMat);
      addStrut(root, bx, yLow, bz, ax, yHigh, az, 0.36, slateSteelMat);
    }
  }

  // Boat-landing bumper fender frame on the +Z leg face descending to waterline
  const fZ = legSpread + 1.45;
  addStrut(root, -3.4, waterLocalY - 1.5, fZ, -3.4, cellarY, fZ, 0.24, safetyYellowMat);
  addStrut(root, 3.4, waterLocalY - 1.5, fZ, 3.4, cellarY, fZ, 0.24, safetyYellowMat);
  for (let fy = waterLocalY + 1.5; fy <= cellarY - 1.0; fy += 3.2) {
    addStrut(root, -3.4, fy, fZ, 3.4, fy, fZ, 0.16, darkTrussMat);
  }
  yield `${yieldTag}:legs`;

  // =========================================================================
  // 2. Multi-Deck Structural Truss Framework (Cellar Deck + Open Warren Truss + Main Ops Deck)
  // =========================================================================
  const deckW = legSpread * 2.38;
  const halfDeck = deckW * 0.5;
  const cellarW = deckW * 0.88;

  // Lower Cellar Equipment Deck slab (dark weathered slate-navy)
  addBox(root, 0, cellarY, 0, cellarW, 0.85, cellarW, darkTrussMat);

  // Open Perimeter Warren-Truss Web spanning between Cellar Deck (cellarY) and Main Deck (deckY + 0.6)!
  const trussBotY = cellarY + 0.25;
  const trussTopY = deckY + 0.65;
  const trussEdge = halfDeck - 0.65;
  const bayCount = 6;

  // 4 upper & 4 lower perimeter chord I-beams + open vertical stanchions + zigzag diagonal truss bars
  const trussCorners: Array<[number, number]> = [
    [-trussEdge, -trussEdge],
    [trussEdge, -trussEdge],
    [trussEdge, trussEdge],
    [-trussEdge, trussEdge],
  ];
  for (let side = 0; side < 4; side++) {
    const [ax, az] = trussCorners[side];
    const [bx, bz] = trussCorners[(side + 1) % 4];
    addStrut(root, ax, trussBotY, az, bx, trussBotY, bz, 0.34, slateSteelMat);
    addStrut(root, ax, trussTopY, az, bx, trussTopY, bz, 0.38, slateSteelMat);
    for (let b = 0; b <= bayCount; b++) {
      const f = b / bayCount;
      const px = ax + (bx - ax) * f;
      const pz = az + (bz - az) * f;
      addStrut(root, px, trussBotY, pz, px, trussTopY, pz, 0.24, darkTrussMat);
      if (b < bayCount) {
        const fNext = (b + 1) / bayCount;
        const nx = ax + (bx - ax) * fNext;
        const nz = az + (bz - az) * fNext;
        if (b % 2 === 0) {
          addStrut(root, px, trussBotY, pz, nx, trussTopY, nz, 0.21, slateSteelMat);
        } else {
          addStrut(root, px, trussTopY, pz, nx, trussBotY, nz, 0.21, slateSteelMat);
        }
      }
    }
  }

  // Cellar-deck industrial equipment tucked inside the open truss bay (fuel/ballast drums + manifold skids)
  const tankGeo = new THREE.CylinderGeometry(1.45, 1.45, 8.6, 12);
  tankGeo.rotateZ(Math.PI * 0.5);
  disposables.push(tankGeo);
  for (const [tx, tz, tMat] of [
    [-6.5, -5.8, weatheredOchreMat],
    [-6.5, -2.2, marineWhiteMat],
    [5.8, -4.5, slateSteelMat],
  ] as const) {
    addBatched(root, tankGeo, tMat, tx, cellarY + 1.95, tz, true, true);
  }
  addBox(root, 4.5, cellarY + 1.55, 5.4, 6.2, 2.2, 4.4, slateSteelMat);

  // Main Operations Deck Plate (dark weathered slate-navy non-skid steel — NOT a flat orange block!)
  addBox(root, 0, deckY + 1.05, 0, deckW, 0.95, deckW, slateSteelMat);

  // Salt-weathered burnt-ochre structural outer fascia coaming girders trimming the deck perimeter
  const fasciaH = 1.15;
  const fasciaT = 0.42;
  addBox(root, 0, deckY + 1.02, -halfDeck - 0.08, deckW + 0.3, fasciaH, fasciaT, weatheredOchreMat);
  addBox(root, 0, deckY + 1.02, halfDeck + 0.08, deckW + 0.3, fasciaH, fasciaT, weatheredOchreMat);
  addBox(root, -halfDeck - 0.08, deckY + 1.02, 0, fasciaT, fasciaH, deckW + 0.3, weatheredOchreMat);
  addBox(root, halfDeck + 0.08, deckY + 1.02, 0, fasciaT, fasciaH, deckW + 0.3, weatheredOchreMat);

  // Perimeter Safety-Yellow Walkway Stripes & 3D Industrial Steel Hand-Railing Posts!
  const walkInset = halfDeck - 0.92;
  const walkY = mainDeckTopY + 0.04;
  addBox(root, 0, walkY, -walkInset, deckW - 1.2, 0.08, 1.05, safetyYellowMat, false);
  addBox(root, 0, walkY, walkInset, deckW - 1.2, 0.08, 1.05, safetyYellowMat, false);
  addBox(root, -walkInset, walkY, 0, 1.05, 0.08, deckW - 2.4, safetyYellowMat, false);
  addBox(root, walkInset, walkY, 0, 1.05, 0.08, deckW - 2.4, safetyYellowMat, false);

  const railEdge = halfDeck - 0.22;
  const railTopY = mainDeckTopY + 1.42;
  const railMidY = mainDeckTopY + 0.74;
  const railSegments: Array<[number, number, number, number]> = [
    [-railEdge, -railEdge, railEdge, -railEdge], // North (-Z)
    [-railEdge, railEdge, railEdge * 0.42, railEdge], // South (+Z, clear of helipad gangway)
    [-railEdge, -railEdge, -railEdge, railEdge], // West (-X)
    [railEdge, -railEdge, railEdge, -1.8], // East (+X north of helipad)
  ];
  for (const [ax, az, bx, bz] of railSegments) {
    addStrut(root, ax, railTopY, az, bx, railTopY, bz, 0.09, safetyYellowMat, false, false);
    addStrut(root, ax, railMidY, az, bx, railMidY, bz, 0.065, darkTrussMat, false, false);
    const segLen = Math.hypot(bx - ax, bz - az);
    const posts = Math.max(2, Math.round(segLen / 3.4));
    for (let p = 0; p <= posts; p++) {
      const f = p / posts;
      const px = ax + (bx - ax) * f;
      const pz = az + (bz - az) * f;
      addStrut(root, px, mainDeckTopY, pz, px, railTopY, pz, 0.075, darkTrussMat, false, false);
    }
  }
  yield `${yieldTag}:decks`;

  // =========================================================================
  // 3. 2-Story Oceanographic Operations Cabin, Recessed Amber Control-Room Slits & Radar Mast
  // =========================================================================
  const cabX = -2.2;
  const cabZ = -7.2;
  const cabW = 16.0;
  const cabD = 10.6;
  const story1H = 4.8;
  const story1Y = mainDeckTopY + story1H * 0.5;

  // Story 1: Lower steel wainscot + marine off-white corrugated lab bulkhead + external structural ribs
  addBox(root, cabX, mainDeckTopY + 0.85, cabZ, cabW + 0.25, 1.7, cabD + 0.25, slateSteelMat);
  addBox(root, cabX, story1Y + 0.65, cabZ, cabW, story1H - 1.3, cabD, marineWhiteMat);
  for (let rx = -cabW * 0.42; rx <= cabW * 0.43; rx += 3.2) {
    addBox(root, cabX + rx, story1Y, cabZ + cabD * 0.5 + 0.14, 0.34, story1H, 0.28, slateSteelMat);
    addBox(root, cabX + rx, story1Y, cabZ - cabD * 0.5 - 0.14, 0.34, story1H, 0.28, slateSteelMat);
  }
  // Recessed warm-amber Story 1 telemetry lab window slits with dark overhanging steel storm hoods!
  const addWindowSlitBand = (
    cx: number,
    cy: number,
    cz: number,
    w: number,
    h: number,
    facingAxis: 'z+' | 'z-' | 'x+' | 'x-'
  ) => {
    const out = facingAxis === 'z+' || facingAxis === 'x+' ? 1 : -1;
    const isZ = facingAxis === 'z+' || facingAxis === 'z-';
    if (isZ) {
      // Dark outer steel frame + overhanging storm eyebrow hood
      addBox(root, cx, cy, cz + out * 0.10, w + 0.55, h + 0.42, 0.26, darkTrussMat);
      addBox(root, cx, cy + h * 0.5 + 0.22, cz + out * 0.32, w + 0.72, 0.18, 0.58, darkTrussMat);
      // Recessed tinted marine glass + warm-amber interior instrument slit
      addBox(root, cx, cy, cz + out * 0.19, w, h, 0.14, marineGlassMat, false);
      addBox(root, cx, cy - h * 0.08, cz + out * 0.24, w * 0.94, h * 0.48, 0.08, amberSlitMat, false);
      // Crisp dark vertical window mullions dividing the slit into 1979 ship-bridge panes
      const panes = Math.max(2, Math.round(w / 2.2));
      for (let p = 1; p < panes; p++) {
        const mx = cx - w * 0.5 + (p / panes) * w;
        addBox(root, mx, cy, cz + out * 0.27, 0.14, h + 0.1, 0.14, darkTrussMat, false);
      }
    } else {
      addBox(root, cx + out * 0.10, cy, cz, 0.26, h + 0.42, w + 0.55, darkTrussMat);
      addBox(root, cx + out * 0.32, cy + h * 0.5 + 0.22, cz, 0.58, 0.18, w + 0.72, darkTrussMat);
      addBox(root, cx + out * 0.19, cy, cz, 0.14, h, w, marineGlassMat, false);
      addBox(root, cx + out * 0.24, cy - h * 0.08, cz, 0.08, h * 0.48, w * 0.94, amberSlitMat, false);
      const panes = Math.max(2, Math.round(w / 2.2));
      for (let p = 1; p < panes; p++) {
        const mz = cz - w * 0.5 + (p / panes) * w;
        addBox(root, cx + out * 0.27, cy, mz, 0.14, h + 0.1, 0.14, darkTrussMat, false);
      }
    }
  };
  addWindowSlitBand(cabX - 1.2, mainDeckTopY + 3.05, cabZ + cabD * 0.5, 9.6, 1.05, 'z+');
  addWindowSlitBand(cabX + cabW * 0.5, mainDeckTopY + 3.05, cabZ, 6.4, 1.05, 'x+');
  addWindowSlitBand(cabX - cabW * 0.5, mainDeckTopY + 3.05, cabZ, 6.4, 1.05, 'x-');

  // Story 2: Stepped-back 1979 Command Bridge House + Cantilevered Catwalk Deck + Wrap-Around Amber Bridge Slits!
  const deck2Y = mainDeckTopY + story1H;
  const bridgeW = 13.4;
  const bridgeD = 8.4;
  const bridgeH = 4.1;
  addBox(root, cabX, deck2Y + 0.25, cabZ + 0.35, cabW + 1.4, 0.48, cabD + 1.6, slateSteelMat);
  // Exterior Story 2 steel balcony handrail
  const bHalfX = (cabW + 1.2) * 0.5;
  const bHalfZ = (cabD + 1.4) * 0.5;
  addStrut(root, cabX - bHalfX, deck2Y + 1.48, cabZ + 0.35 + bHalfZ, cabX + bHalfX, deck2Y + 1.48, cabZ + 0.35 + bHalfZ, 0.07, safetyYellowMat, false, false);
  // Exterior steel companionway stair linking Main Deck to Story 2 Bridge Catwalk
  addStrut(root, cabX + cabW * 0.5 + 0.95, mainDeckTopY + 0.2, cabZ + 3.6, cabX + cabW * 0.5 + 0.95, deck2Y + 0.2, cabZ - 1.6, 0.18, darkTrussMat);
  addStrut(root, cabX + cabW * 0.5 + 1.95, mainDeckTopY + 0.2, cabZ + 3.6, cabX + cabW * 0.5 + 1.95, deck2Y + 0.2, cabZ - 1.6, 0.18, darkTrussMat);

  addBox(root, cabX, deck2Y + 0.48 + bridgeH * 0.5, cabZ - 0.2, bridgeW, bridgeH, bridgeD, slateSteelMat);
  // Weathered burnt-ochre 1979 identification stripe & brow visor crowning the command bridge
  addBox(root, cabX, deck2Y + 0.48 + bridgeH + 0.28, cabZ - 0.05, bridgeW + 0.85, 0.62, bridgeD + 0.95, weatheredOchreMat);
  addWindowSlitBand(cabX, deck2Y + 2.68, cabZ - 0.2 + bridgeD * 0.5, 11.2, 1.22, 'z+');
  addWindowSlitBand(cabX + bridgeW * 0.5, deck2Y + 2.68, cabZ - 0.2, 5.8, 1.15, 'x+');
  addWindowSlitBand(cabX - bridgeW * 0.5, deck2Y + 2.68, cabZ - 0.2, 5.8, 1.15, 'x-');
  addWindowSlitBand(cabX, deck2Y + 2.68, cabZ - 0.2 - bridgeD * 0.5, 8.8, 1.05, 'z-');

  // Aft diesel generator exhaust stacks + rooftop HVAC unit + leeward enclosed survival lifeboat capsule!
  const roofY = deck2Y + 0.48 + bridgeH + 0.58;
  for (const exOff of [-4.4, -2.6]) {
    addStrut(root, cabX + exOff, mainDeckTopY + 1.0, cabZ - cabD * 0.5 - 0.75, cabX + exOff, roofY + 3.6, cabZ - cabD * 0.5 - 0.75, 0.36, darkTrussMat, true);
  }
  addBox(root, cabX + 4.0, roofY + 0.85, cabZ - 0.8, 3.6, 1.65, 2.8, marineWhiteMat);
  // Enclosed burnt-ochre offshore survival lifeboat capsule slung from twin steel davits on the -Z edge
  const boatGeo = new THREE.CapsuleGeometry(1.15, 3.6, 6, 10);
  boatGeo.rotateZ(Math.PI * 0.5);
  disposables.push(boatGeo);
  addBatched(root, boatGeo, weatheredOchreMat, cabX - 1.5, mainDeckTopY + 2.2, -halfDeck - 1.55, true, true);
  for (const dx of [-2.2, 2.2]) {
    addStrut(root, cabX - 1.5 + dx, mainDeckTopY, -halfDeck + 0.2, cabX - 1.5 + dx, mainDeckTopY + 3.6, -halfDeck - 1.6, 0.16, darkTrussMat);
  }

  // ---- Communications Lattice Radar Mast & Parabolic Microwave Dishes atop Command Bridge ----
  const mastX = cabX - 1.2;
  const mastZ = cabZ - 0.4;
  const mastH = 14.8;
  const mastBaseR = 1.65;
  const mastTopR = 0.52;
  const mastLegs: Array<[number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  const mastTiers = 4;
  for (let i = 0; i < 4; i++) {
    const [sx, sz] = mastLegs[i];
    addStrut(
      root,
      mastX + sx * mastBaseR,
      roofY,
      mastZ + sz * mastBaseR,
      mastX + sx * mastTopR,
      roofY + mastH,
      mastZ + sz * mastTopR,
      0.13,
      slateSteelMat
    );
  }
  for (let t = 0; t < mastTiers; t++) {
    const f0 = t / mastTiers;
    const f1 = (t + 1) / mastTiers;
    const y0 = roofY + f0 * mastH;
    const y1 = roofY + f1 * mastH;
    const r0 = mastBaseR + (mastTopR - mastBaseR) * f0;
    const r1 = mastBaseR + (mastTopR - mastBaseR) * f1;
    for (let side = 0; side < 4; side++) {
      const [ax, az] = mastLegs[side];
      const [bx, bz] = mastLegs[(side + 1) % 4];
      addStrut(root, mastX + ax * r1, y1, mastZ + az * r1, mastX + bx * r1, y1, mastZ + bz * r1, 0.085, darkTrussMat);
      addStrut(root, mastX + ax * r0, y0, mastZ + az * r0, mastX + bx * r1, y1, mastZ + bz * r1, 0.075, darkTrussMat);
    }
  }
  // Cross-arm telemetry yardarm + whip antennas
  const yardY = roofY + mastH * 0.72;
  addStrut(root, mastX - 3.6, yardY, mastZ, mastX + 3.6, yardY, mastZ, 0.09, slateSteelMat);
  for (const wx of [-3.3, 3.3]) {
    addStrut(root, mastX + wx, yardY, mastZ, mastX + wx, yardY + 3.8, mastZ, 0.045, marineWhiteMat, false, false);
  }

  // Twin Parabolic Microwave Telemetry Dishes mounted on the communications mast
  const mwPts: THREE.Vector2[] = [];
  const mwR = 2.15;
  for (let i = 0; i <= 8; i++) {
    const f = i / 8;
    mwPts.push(new THREE.Vector2(f * mwR, f * f * mwR * 0.36));
  }
  const mwDishGeo = new THREE.LatheGeometry(mwPts, 18);
  const mwDishMat = createArchitecturalLandmarkMaterial(
    { color: 0xc8cfd4, roughness: 0.34, metalness: 0.42, side: THREE.DoubleSide, weathering: 'marine_white' },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  disposables.push(mwDishGeo);
  const dishMat4 = new THREE.Matrix4();
  for (const dishCfg of [
    { dy: roofY + mastH * 0.56, dx: 1.55, dz: 0.55, yaw: 0.65, scale: 1.0 },
    { dy: roofY + mastH * 0.42, dx: -1.45, dz: 0.95, yaw: -0.95, scale: 0.78 },
  ]) {
    tmpMid.set(mastX + dishCfg.dx, dishCfg.dy, mastZ + dishCfg.dz);
    tmpEuler.set(0, dishCfg.yaw, 0);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(1, 1, 1);
    dishMat4.compose(tmpMid, tmpQuat, tmpScale);
    curTransform = dishMat4;
    addBatched(root, mwDishGeo, mwDishMat, 0, 0, 0, true, true, Math.PI * 0.5, 0, 0, dishCfg.scale, dishCfg.scale, dishCfg.scale);
    addStrut(root, 0, 0, 0.1, 0, 0, 1.25 * dishCfg.scale, 0.08, weatheredOchreMat);
    curTransform = null;
  }

  // Spinning Marine X-Band Radar Scanner mounted at mast top + Blinking Aviation Red Beacon!
  const radarPivot = new THREE.Group();
  radarPivot.position.set(mastX, roofY + mastH + 0.85, mastZ);
  addBox(radarPivot, 0, 0.45, 0, 5.4, 0.38, 0.52, marineWhiteMat);
  addBox(radarPivot, 0, -0.15, 0, 0.95, 0.75, 0.95, slateSteelMat, false);
  root.add(radarPivot);
  protectedObjects.add(radarPivot);

  const beaconGeo = new THREE.SphereGeometry(0.46, 10, 8);
  disposables.push(beaconGeo);
  const mastBeaconY = roofY + mastH + 3.2;
  addBatched(root, beaconGeo, redBeaconMat, mastX, mastBeaconY, mastZ, false, false);
  addStrut(root, mastX, roofY + mastH + 0.8, mastZ, mastX, roofY + mastH + 3.0, mastZ, 0.07, darkTrussMat);
  yield `${yieldTag}:cabin`;

  // =========================================================================
  // 4. Articulated Latticework Pedestal Deck Crane with Angled Boom & Cable Jib
  // =========================================================================
  const craneMat4 = new THREE.Matrix4();
  tmpMid.set(12.6, mainDeckTopY, -11.4);
  tmpEuler.set(0, Math.PI * 0.72, 0); // Angles cleanly out over open water (+X, -Z), 100% clear of cabin/helipad/lighthouse!
  tmpQuat.setFromEuler(tmpEuler);
  tmpScale.set(1, 1, 1);
  craneMat4.compose(tmpMid, tmpQuat, tmpScale);
  curTransform = craneMat4;

  // Cylindrical slewing pedestal + ring collar
  const pedGeo = getSharedCylinder(1.75, 2.05, 5.4, 14);
  const slewRingGeo = getSharedCylinder(2.15, 2.15, 0.55, 14);
  addBatched(root, pedGeo, slateSteelMat, 0, 2.7, 0, true, true);
  addBatched(root, slewRingGeo, darkTrussMat, 0, 5.45, 0, true, true);

  // Crane rotating machinery cab house + side operator window + rear counterweight + A-frame gantry mast
  const cabBaseY = 5.75;
  addBox(root, 0, cabBaseY + 1.45, -0.45, 3.6, 2.8, 5.2, weatheredOchreMat);
  addBox(root, 0, cabBaseY + 1.35, -3.45, 3.3, 2.2, 1.3, slateSteelMat); // counterweight
  addBox(root, 1.88, cabBaseY + 1.55, 1.15, 0.22, 1.45, 1.85, marineGlassMat); // operator window
  // Twin steel A-frame gantry mast rising above crane house
  const gantryTopY = cabBaseY + 8.6;
  const gantryTopZ = -1.6;
  for (const gx of [-1.25, 1.25]) {
    addStrut(root, gx, cabBaseY + 2.6, -2.5, gx * 0.62, gantryTopY, gantryTopZ, 0.16, slateSteelMat);
    addStrut(root, gx, cabBaseY + 2.6, 1.2, gx * 0.62, gantryTopY, gantryTopZ, 0.14, slateSteelMat);
  }
  addStrut(root, -0.82, gantryTopY, gantryTopZ, 0.82, gantryTopY, gantryTopZ, 0.18, darkTrussMat);

  // Articulated Open 3D Latticework Crane Boom (+Z along boom length, pitched upward 34°!)
  const boomLen = 23.5;
  const boomPitch = 0.59; // ~34 degrees upward elevation
  const boomPivotY = cabBaseY + 1.2;
  const boomPivotZ = 1.95;
  const boomLocalMat4 = new THREE.Matrix4();
  const boomWorldMat4 = new THREE.Matrix4();
  tmpMid.set(0, boomPivotY, boomPivotZ);
  tmpEuler.set(-boomPitch, 0, 0);
  tmpQuat.setFromEuler(tmpEuler);
  tmpScale.set(1, 1, 1);
  boomLocalMat4.compose(tmpMid, tmpQuat, tmpScale);
  boomWorldMat4.multiplyMatrices(craneMat4, boomLocalMat4);
  curTransform = boomWorldMat4;

  const boomBays = 9;
  const bW0 = 0.72;
  const bH0 = 0.68;
  const bW1 = 0.34;
  const bH1 = 0.34;
  const boomCornerSigns: Array<[number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  // 4 tapered main tubular steel chord rails
  for (const [sx, sy] of boomCornerSigns) {
    addStrut(root, sx * bW0, sy * bH0, 0, sx * bW1, sy * bH1, boomLen, 0.11, safetyYellowMat);
  }
  // Open zigzag latticework cross-bracing across all 4 boom faces
  for (let b = 0; b < boomBays; b++) {
    const f0 = b / boomBays;
    const f1 = (b + 1) / boomBays;
    const z0 = f0 * boomLen;
    const z1 = f1 * boomLen;
    const w0 = bW0 + (bW1 - bW0) * f0;
    const h0 = bH0 + (bH1 - bH0) * f0;
    const w1 = bW0 + (bW1 - bW0) * f1;
    const h1 = bH0 + (bH1 - bH0) * f1;
    for (let s = 0; s < 4; s++) {
      const [ax, ay] = boomCornerSigns[s];
      const [bx, by] = boomCornerSigns[(s + 1) % 4];
      addStrut(root, ax * w1, ay * h1, z1, bx * w1, by * h1, z1, 0.065, darkTrussMat, false, false);
      if (b % 2 === 0) {
        addStrut(root, ax * w0, ay * h0, z0, bx * w1, by * h1, z1, 0.06, darkTrussMat, false, false);
      } else {
        addStrut(root, bx * w0, by * h0, z0, ax * w1, ay * h1, z1, 0.06, darkTrussMat, false, false);
      }
    }
  }
  // Boom-tip jib pulley sheave head
  addBox(root, 0, 0, boomLen + 0.55, 0.85, 0.95, 1.15, weatheredOchreMat);
  curTransform = craneMat4;

  // Taut luffing gantry stay cables from gantry peak to boom tip + hanging vertical steel hoist cable & hook block!
  const tipLocalY = boomPivotY + Math.sin(boomPitch) * (boomLen + 0.45);
  const tipLocalZ = boomPivotZ + Math.cos(boomPitch) * (boomLen + 0.45);
  for (const cx of [-0.55, 0.55]) {
    addStrut(root, cx, gantryTopY, gantryTopZ, cx * 0.65, tipLocalY + 0.35, tipLocalZ, 0.055, darkTrussMat, false, false);
  }
  const hookDropY = tipLocalY - 12.5;
  addStrut(root, 0, tipLocalY - 0.35, tipLocalZ, 0, hookDropY, tipLocalZ, 0.05, darkTrussMat, false, false);
  // Suspended crane headache-ball & yellow/black hook block
  addBox(root, 0, hookDropY - 0.55, tipLocalZ, 0.72, 1.15, 0.58, safetyYellowMat);
  addBox(root, 0, hookDropY - 1.35, tipLocalZ, 0.38, 0.55, 0.38, darkTrussMat);
  curTransform = null;
  yield `${yieldTag}:crane`;

  // =========================================================================
  // 5. Weathered Oil-Stained Industrial Helipad Deck ('H' Circle + Safety Catch-Net + Amber Nav Lights)
  // =========================================================================
  const heliR = 10.4;
  const heliX = legSpread * 1.18;
  const heliY = deckY + 3.05;
  const heliZ = legSpread * 0.55;

  const heliPadGeo = getSharedCylinder(heliR, heliR * 0.96, 0.82, 8);
  const heliRingGeo = new THREE.RingGeometry(heliR * 0.69, heliR * 0.78, 32);
  heliRingGeo.rotateX(-Math.PI * 0.5);
  const hBarVGeo = getSharedBox(1.12, 0.12, 6.9);
  const hBarHGeo = getSharedBox(4.6, 0.12, 1.12);
  const navLightGeo = new THREE.OctahedronGeometry(0.28, 0);
  disposables.push(heliRingGeo, navLightGeo);

  addBatched(root, heliPadGeo, helipadDeckMat, heliX, heliY, heliZ, true, true);

  // Heavy diagonal open steel truss struts bracing cantilevered helipad cleanly to jacket leg & cellar deck
  for (const zOff of [-4.4, 0.0, 4.4]) {
    addStrut(root, legSpread * 0.88, cellarY + 0.3, heliZ + zOff * 0.72, heliX + 4.8, heliY - 0.45, heliZ + zOff, 0.34, slateSteelMat);
    addStrut(root, legSpread * 1.02, mainDeckTopY - 0.2, heliZ + zOff * 0.85, heliX + 6.2, heliY - 0.42, heliZ + zOff, 0.24, darkTrussMat);
  }
  // Access gangway steps from main deck up to helideck
  addStrut(root, halfDeck - 0.8, mainDeckTopY + 0.1, heliZ - 2.6, heliX - heliR * 0.76, heliY + 0.2, heliZ - 2.6, 0.22, darkTrussMat);
  addStrut(root, halfDeck - 0.8, mainDeckTopY + 0.1, heliZ - 0.8, heliX - heliR * 0.76, heliY + 0.2, heliZ - 0.8, 0.22, darkTrussMat);

  addBatched(root, heliRingGeo, safetyYellowMat, heliX, heliY + 0.46, heliZ, false, true);
  addBatched(root, hBarVGeo, marineWhiteMat, heliX - 2.2, heliY + 0.46, heliZ, false, true);
  addBatched(root, hBarVGeo, marineWhiteMat, heliX + 2.2, heliY + 0.46, heliZ, false, true);
  addBatched(root, hBarHGeo, marineWhiteMat, heliX, heliY + 0.46, heliZ, false, true);

  // Outward-canted perimeter safety catch-netting frames + 8 Perimeter Amber Helideck Nav Lights!
  const netOuterR = heliR + 1.55;
  const netInnerR = heliR * 0.96;
  const navLightGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 8; i++) {
    const a0 = ((i + 0.5) / 8) * Math.PI * 2;
    const a1 = ((i + 1.5) / 8) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    // Outrigger support bars + canted outer catch-net rim rail
    addStrut(root, heliX + c0 * netInnerR, heliY + 0.15, heliZ + s0 * netInnerR, heliX + c0 * netOuterR, heliY + 0.65, heliZ + s0 * netOuterR, 0.09, darkTrussMat, false, false);
    addStrut(root, heliX + c0 * netOuterR, heliY + 0.65, heliZ + s0 * netOuterR, heliX + c1 * netOuterR, heliY + 0.65, heliZ + s1 * netOuterR, 0.085, slateSteelMat, false, false);
    // Mid-rail along catch-net
    const midR = (netInnerR + netOuterR) * 0.5;
    addStrut(root, heliX + c0 * midR, heliY + 0.40, heliZ + s0 * midR, heliX + c1 * midR, heliY + 0.40, heliZ + s1 * midR, 0.055, darkTrussMat, false, false);
    // Perimeter amber helipad navigation light perched cleanly on each octagonal vertex!
    const navPart = navLightGeo.clone();
    navPart.translate(heliX + c0 * (heliR * 0.92), heliY + 0.66, heliZ + s0 * (heliR * 0.92));
    navLightGeos.push(navPart);
  }
  const mergedNavGeo = mergeStaticGeometries(navLightGeos);
  for (let i = 0; i < navLightGeos.length; i++) navLightGeos[i].dispose();
  disposables.push(mergedNavGeo);
  root.add(new THREE.Mesh(mergedNavGeo, amberNavMat));
  yield `${yieldTag}:helipad`;

  // =========================================================================
  // 6. Architectural Steel-Plate Lighthouse Tower, Gallery Catwalk,
  //    Glass Fresnel Lantern Room w/ Dark Mullions & Rotating Brass Optic Core
  // =========================================================================
  const lhX = -11.2;
  const lhZ = 9.4;
  const lhBaseY = mainDeckTopY;
  const lhShaftH = Math.max(25, towerTopY - lhBaseY - 9.0);
  const lanternY = lhBaseY + lhShaftH;

  // Heavy octagonal steel foundation collar + tapered riveted marine-steel daymark shaft
  const lhPlinthGeo = getSharedCylinder(4.0, 4.45, 2.8, 8);
  const lhLowerGeo = getSharedCylinder(3.05, 3.85, lhShaftH * 0.44, 16);
  const lhBandGeo = getSharedCylinder(2.65, 3.05, lhShaftH * 0.28, 16);
  const lhUpperGeo = getSharedCylinder(2.38, 2.65, lhShaftH * 0.28, 16);
  const lhFlangeGeo = getSharedCylinder(3.38, 3.38, 0.42, 16);
  const galleryDeckGeo = getSharedCylinder(4.25, 3.95, 0.68, 16);
  const parapetGeo = getSharedCylinder(2.65, 2.75, 1.35, 16);
  const cupolaDomeGeo = new THREE.SphereGeometry(2.72, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.54);
  const cupolaEaveGeo = getSharedCylinder(3.08, 3.12, 0.34, 16);
  const finialBallGeo = new THREE.SphereGeometry(0.55, 12, 8);
  disposables.push(cupolaDomeGeo, finialBallGeo);

  addBatched(root, lhPlinthGeo, slateSteelMat, lhX, lhBaseY + 1.4, lhZ, true, true);
  addBatched(root, lhLowerGeo, marineWhiteMat, lhX, lhBaseY + lhShaftH * 0.22, lhZ, true, true);
  addBatched(root, lhBandGeo, weatheredOchreMat, lhX, lhBaseY + lhShaftH * 0.58, lhZ, true, true);
  addBatched(root, lhUpperGeo, marineWhiteMat, lhX, lhBaseY + lhShaftH * 0.86, lhZ, true, true);

  // Horizontal bolted steel flange collar rings + recessed stair portholes + vertical exterior ladder spine
  for (const [frac, scaleR] of [
    [0.44, 0.96],
    [0.72, 0.84],
    [0.96, 0.78],
  ] as const) {
    addBatched(root, lhFlangeGeo, darkTrussMat, lhX, lhBaseY + lhShaftH * frac, lhZ, true, true, 0, 0, 0, scaleR, 1.0, scaleR);
  }
  for (const pFrac of [0.30, 0.58, 0.82]) {
    const rAtH = 3.85 - pFrac * 1.45;
    addBox(root, lhX + rAtH * 0.96, lhBaseY + lhShaftH * pFrac, lhZ, 0.28, 1.35, 0.72, darkTrussMat);
    addBox(root, lhX + rAtH * 1.01, lhBaseY + lhShaftH * pFrac, lhZ, 0.14, 1.05, 0.46, amberSlitMat, false);
  }
  addStrut(root, lhX - 3.65, lhBaseY + 2.2, lhZ - 0.35, lhX - 2.65, lanternY - 0.4, lhZ - 0.35, 0.08, darkTrussMat);
  addStrut(root, lhX - 3.65, lhBaseY + 2.2, lhZ + 0.35, lhX - 2.65, lanternY - 0.4, lhZ + 0.35, 0.08, darkTrussMat);

  // Detailed Cantilevered Steel Gallery Catwalk + 12 Radial Corbel Brackets + Full 3D Guardrail!
  addBatched(root, galleryDeckGeo, slateSteelMat, lhX, lanternY + 0.34, lhZ, true, true);

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    addStrut(
      root,
      lhX + ca * 2.42,
      lanternY - 2.15,
      lhZ + sa * 2.42,
      lhX + ca * 4.02,
      lanternY + 0.12,
      lhZ + sa * 4.02,
      0.13,
      darkTrussMat
    );
  }

  const galRailTopGeo = new THREE.TorusGeometry(4.12, 0.085, 4, 16);
  galRailTopGeo.rotateX(Math.PI * 0.5);
  const galRailMidGeo = new THREE.TorusGeometry(4.12, 0.062, 4, 16);
  galRailMidGeo.rotateX(Math.PI * 0.5);
  disposables.push(galRailTopGeo, galRailMidGeo);
  addBatched(root, galRailTopGeo, safetyYellowMat, lhX, lanternY + 1.85, lhZ, false, false);
  addBatched(root, galRailMidGeo, darkTrussMat, lhX, lanternY + 1.18, lhZ, false, false);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    addStrut(
      root,
      lhX + Math.cos(a) * 4.12,
      lanternY + 0.62,
      lhZ + Math.sin(a) * 4.12,
      lhX + Math.cos(a) * 4.12,
      lanternY + 1.88,
      lhZ + Math.sin(a) * 4.12,
      0.062,
      darkTrussMat,
      false,
      false
    );
  }

  // Watchroom Parapet + Translucent Cylindrical Glass Fresnel Lantern Room + 12 Dark Mullions!
  addBatched(root, parapetGeo, darkTrussMat, lhX, lanternY + 1.35, lhZ, true, true);

  const glassCenterY = lanternY + 3.92;
  const glassH = 3.85;
  const glassR = 2.52;
  const lanternGlassGeo = getSharedCylinder(glassR, glassR, glassH, 24, true);
  let lanternGlassMat = caches.lanternGlassMat;
  if (!lanternGlassMat) {
    lanternGlassMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      uniforms: {
        uSunDir: { value: env.sunDir.clone() },
        uSunColor: { value: env.sunColor.clone() },
        uSkyZenith: { value: env.skyZenith.clone() },
        uSkyHorizon: { value: env.skyHorizon.clone() },
        uHazeColor: { value: env.hazeColor.clone() },
        uHazeDensity: { value: env.hazeDensity },
        uValleyBaseY: { value: env.valleyBaseY },
        uGroundBounce: { value: env.groundBounce.clone() },
        uDustFactor: { value: env.dustFactor },
        uHumidity: { value: env.humidity },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        ${SKY_SCATTER_GLSL}
        ${LANDMARK_AERIAL_HAZE_GLSL}

        void main() {
          vec3 N = normalize(vWorldNormal);
          if (!gl_FrontFacing) N = -N;
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          vec3 H = normalize(uSunDir + V);

          float fres = pow(clamp(1.0 - abs(dot(N, V)), 0.0, 1.0), 2.4);
          float spec = pow(max(dot(N, H), 0.0), 110.0) * 1.15;
          vec3 col = mix(vec3(0.32, 0.48, 0.56), uSkyHorizon * 0.92, fres) + uSunColor * spec;
          col = applyLandmarkAerialHaze(
            col,
            vWorldPos,
            -V,
            distToCam,
            1.0,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uHazeDensity,
            uValleyBaseY,
            uGroundBounce,
            uDustFactor,
            uHumidity
          );
          col = min(col, vec3(0.93));
          float alpha = clamp(0.18 + fres * 0.34 + spec * 0.25, 0.16, 0.56);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    disposables.push(lanternGlassMat);
    caches.lanternGlassMat = lanternGlassMat;
  }
  const lanternGlass = new THREE.Mesh(lanternGlassGeo, lanternGlassMat);
  lanternGlass.position.set(lhX, glassCenterY, lhZ);
  lanternGlass.renderOrder = 3;
  root.add(lanternGlass);

  // 12 crisp dark slate-steel vertical lantern mullions + 2 astragal compression rings
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const mx = lhX + Math.cos(a) * (glassR + 0.04);
    const mz = lhZ + Math.sin(a) * (glassR + 0.04);
    addStrut(root, mx, glassCenterY - glassH * 0.5, mz, mx, glassCenterY + glassH * 0.5, mz, 0.085, darkTrussMat);
  }
  const astragalGeo = new THREE.TorusGeometry(glassR + 0.05, 0.075, 4, 14);
  astragalGeo.rotateX(Math.PI * 0.5);
  disposables.push(astragalGeo);
  for (const ry of [glassCenterY - glassH * 0.18, glassCenterY + glassH * 0.18]) {
    addBatched(root, astragalGeo, darkTrussMat, lhX, ry, lhZ, false, false);
  }

  // Curved Architectural Copper-Patina Cupola Dome + Eaves Cornice + Brass Ventilator Finial & Lightning Rod!
  const cupolaBaseY = glassCenterY + glassH * 0.5;
  addBatched(root, cupolaEaveGeo, darkTrussMat, lhX, cupolaBaseY + 0.16, lhZ, true, false);
  addBatched(root, cupolaDomeGeo, copperRoofMat, lhX, cupolaBaseY + 0.25, lhZ, true, true);
  addBatched(root, finialBallGeo, brassMat, lhX, cupolaBaseY + 3.25, lhZ, true, false);
  addStrut(root, lhX, cupolaBaseY + 3.2, lhZ, lhX, cupolaBaseY + 6.4, lhZ, 0.065, brassMat);

  // ---- Rotating Brass Fresnel Reflector Core + Whisper-Subtle Daylight Atmospheric Glint ----
  const beamPivot = new THREE.Group();
  beamPivot.position.set(lhX, glassCenterY, lhZ);

  // Physical rotating multi-tier brass Fresnel optic drum & twin opposing bullseye condenser lenses!
  const fresnelRingGeo = new THREE.TorusGeometry(1.32, 0.11, 4, 12);
  fresnelRingGeo.rotateX(Math.PI * 0.5);
  const bullseyeGeo = new THREE.CylinderGeometry(0.76, 0.92, 0.42, 10);
  bullseyeGeo.rotateX(Math.PI * 0.5);
  const lampCoreGeo = new THREE.SphereGeometry(0.92, 8, 6);
  disposables.push(fresnelRingGeo, bullseyeGeo, lampCoreGeo);

  addBatched(beamPivot, lampCoreGeo, lanternGlowMat, 0, 0, 0, false, false);
  for (const ry of [-1.05, 0.0, 1.05]) {
    addBatched(beamPivot, fresnelRingGeo, brassMat, 0, ry, 0, false, false);
  }
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
    addStrut(beamPivot, Math.cos(a) * 1.28, -1.15, Math.sin(a) * 1.28, Math.cos(a) * 1.28, 1.15, Math.sin(a) * 1.28, 0.075, brassMat, false, false);
  }
  for (const zSign of [-1, 1] as const) {
    addBatched(beamPivot, bullseyeGeo, brassMat, 0, 0, zSign * 1.25, false, false, 0, zSign < 0 ? Math.PI : 0, 0);
    addBatched(beamPivot, lampCoreGeo, lanternGlowMat, 0, 0, zSign * 1.38, false, false, 0, 0, 0, 0.62, 0.62, 0.28);
  }

  // Whisper-Subtle Daylight Volumetric Fresnel Glint (~75-80% opacity reduction, single-sided cone,
  // zero milky solid cone cutting across bright Pelagia-54 daylight ocean!)
  const beamLen = 190;
  const beamRad = 18.0;
  const beamSingleGeo = new THREE.ConeGeometry(beamRad, beamLen, 16, 1, true);
  // Shift cone so narrow apex starts cleanly at the Fresnel lens bullseye and fans outward along +Z
  beamSingleGeo.translate(0, -beamLen * 0.5, 0);
  beamSingleGeo.rotateX(-Math.PI * 0.5);
  const beamHalfA = beamSingleGeo.clone();
  beamHalfA.rotateX(0.055);
  beamHalfA.translate(0, 0, 1.4);
  const beamHalfB = beamSingleGeo.clone();
  beamHalfB.rotateY(Math.PI);
  beamHalfB.rotateX(0.055);
  beamHalfB.translate(0, 0, -1.4);
  const beamGeo = mergeStaticGeometries([beamHalfA, beamHalfB]);
  beamSingleGeo.dispose();
  beamHalfA.dispose();
  beamHalfB.dispose();

  let beamMat = caches.oceanBeamMat;
  if (!beamMat) {
    const beamUniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uBeamLen: { value: beamLen },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
    };
    beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      fog: false,
      uniforms: beamUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec3 vBeamAxis;
        void main() {
          vLocalPos = position;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vBeamAxis = normalize(mat3(modelMatrix) * vec3(0.0, 0.0, 1.0));
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uBeamLen;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        varying vec3 vLocalPos;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        varying vec3 vBeamAxis;

        ${NOISE_GLSL}
        ${SKY_SCATTER_GLSL}
        ${AERIAL_FOG_GLSL}

        void main() {
          float axial = clamp(abs(vLocalPos.z) / max(uBeamLen, 1.0), 0.0, 1.0);
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          vec3 viewDir = -V;

          // Feather-soft edge Fresnel + steep distance attenuation + view-angle atmospheric scatter fade
          float edgeSoft = pow(clamp(dot(N, V), 0.0, 1.0), 2.45);
          float startFade = smoothstep(0.0, 0.055, axial);
          float distAtten = pow(1.0 - axial, 2.35);
          // Subtle Mie forward-glint when beam sweeps near pilot sightline, ultra-faint when viewed broadside in daylight!
          float angleGlint = 0.42 + 0.58 * pow(clamp(abs(dot(V, normalize(vBeamAxis))), 0.0, 1.0), 1.6);
          float mistMotes = 0.80 + 0.20 * fbm3Fast(vWorldPos * 0.032 + vec3(uTime * 0.30, 0.0, uTime * 0.20));

          // Unified terrain-matched analytical volumetric aerial fog attenuation
          float totalHaze = clamp(1.0 - exp(-evalAerialOpticalDepth(cameraPosition.y, vWorldPos.y, distToCam, 420.0, uHazeDensity * 0.82, uValleyBaseY, 115.0)), 0.0, 0.78);
          vec3 skyAerial = evalRayleighMieSky(
            vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
          vec3 hazeCol = mix(midAerialTint, skyAerial, smoothstep(0.28, 0.94, totalHaze));
          float hazeFade = 1.0 - totalHaze * 0.90;

          vec3 warmGlint = mix(vec3(0.96, 0.78, 0.44), vec3(0.84, 0.60, 0.26), axial);
          warmGlint = mix(warmGlint, hazeCol * 0.42, totalHaze * 0.65) * hazeFade;
          // ~75-80% daylight attenuation vs prior milky cone: whisper-subtle translucent atmospheric glint!
          float alpha = clamp(edgeSoft * startFade * distAtten * angleGlint * mistMotes * 0.062 * hazeFade, 0.0, 0.066);
          if (alpha < 0.002) discard;
          gl_FragColor = vec4(warmGlint, alpha);
        }
      `,
    });
    disposables.push(beamMat);
    timeUniforms.push(beamUniforms);
    caches.oceanBeamMat = beamMat;
  }

  disposables.push(beamGeo);
  const beamPair = new THREE.Mesh(beamGeo, beamMat);
  beamPair.renderOrder = 4;
  beamPivot.add(beamPair);
  root.add(beamPivot);
  protectedObjects.add(beamPivot);

  const mastStrobe = createLongRangeStrobeMesh(new THREE.Color(1.0, 0.16, 0.08), 2.8, 48.0, disposables, caches, 2200);
  mastStrobe.mesh.position.set(mastX, mastBeaconY, mastZ);
  const lighthouseStrobe = createLongRangeStrobeMesh(new THREE.Color(1.0, 0.72, 0.24), 3.6, 56.0, disposables, caches, 3000);
  lighthouseStrobe.mesh.position.copy(beamPivot.position);
  protectedObjects.add(mastStrobe.mesh);
  protectedObjects.add(lighthouseStrobe.mesh);
  root.add(mastStrobe.mesh, lighthouseStrobe.mesh);

  // Collapse static struts, trusses, rails, mullions, and window boxes into 1 merged mesh per (parent, material, castShadow).
  yield `${yieldTag}:lighthouse`;
  yield* batcher.flushSteps(`${yieldTag}:batch`);

  const phaseOff = (hashStringSeed(lm.id) % 100) * 0.0628;
  updaters.push((simTime: number) => {
    beamPivot.rotation.y = simTime * 0.42 + phaseOff;
    radarPivot.rotation.y = -simTime * 2.15;
    // Gentle marine amber nav-light breathing + crisp red aviation mast strobe + lighthouse sweep glint
    const navPulse = 0.82 + 0.18 * Math.sin(simTime * 2.2 + phaseOff);
    amberNavColor.setRGB(1.32 * navPulse, 0.78 * navPulse, 0.16 * navPulse);
    const blinkCycle = (simTime * 0.88 + phaseOff) % 1.0;
    const flashA = blinkCycle < 0.14 ? Math.sin((blinkCycle / 0.14) * Math.PI) : 0.0;
    const flashB = blinkCycle > 0.22 && blinkCycle < 0.34 ? Math.sin(((blinkCycle - 0.22) / 0.12) * Math.PI) : 0.0;
    const flash = Math.max(flashA, flashB * 0.72, 0.08);
    redBeaconColor.setRGB(0.42 + flash * 1.56, 0.04 + flash * 0.15, 0.02 + flash * 0.06);
    mastStrobe.intensity.value = 0.22 + flash * 1.15;
    lighthouseStrobe.intensity.value = 0.34 + 0.42 * (0.5 + 0.5 * Math.sin(simTime * 0.84 + phaseOff));
  });

  return root;
  } finally {
    batcher.disposePending();
  }
}

/**
 * 1979 Concentrating Solar-Mirror Collector Tower & Concentric Brushed-Mirror Heliostat Rings
 * (Standing dramatically on the mirror-flat Bonneville / Salar de Uyuni Salt Playa!)
 */
function buildSolarArrayLandmark(
  lm: ScenicLandmarkDef,
  terrain: TerrainField,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  updaters: Array<(simTime: number) => void>,
  cullRegistry: DistanceCullRegistry,
  caches: LandmarkMaterialCaches,
  protectedObjects: Set<THREE.Object3D>
): THREE.Group {
  const root = new THREE.Group();
  root.position.set(lm.pos.x, lm.pos.y, lm.pos.z);
  root.rotation.y = lm.yaw;

  const towerH = Math.max(72, lm.height);
  const collectorY = towerH * 0.85;
  const minGroundLocalY = sampleMinLocalGroundY(terrain, lm, 0, 0, 16);
  const plinthBottomY = Math.min(-14, minGroundLocalY - 14);

  // Unified terrain-matched architectural PBR materials with live evalCloudShadow + 3x3 PCF sun shadows!
  const towerConcreteMat = createArchitecturalLandmarkMaterial(
    { color: 0xc2c6ca, roughness: 0.62, metalness: 0.16 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const titaniumTrimMat = createArchitecturalLandmarkMaterial(
    { color: 0xd0d8de, roughness: 0.24, metalness: 0.78 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  const steelDarkMat = createArchitecturalLandmarkMaterial(
    { color: 0x383e46, roughness: 0.44, metalness: 0.74 },
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );
  caches.reflectionMacroMats.add(towerConcreteMat);
  const { mat: beaconMat, colorValue: beaconColor } = createHazeFadedEmissiveMaterial(
    new THREE.Color(1.5, 0.22, 0.10),
    env,
    disposables,
    caches
  );

  // 1. Sleek Tapered Central Receiver Tower + Buried Foundation Plinth
  const plinthH = 4.0 - plinthBottomY;
  const plinthGeo = getSharedCylinder(8.5, 11.5, plinthH, 12);
  const shaftGeo = getSharedCylinder(3.4, 6.2, towerH * 0.74, 16);
  const collarGeo = getSharedCylinder(5.2, 4.4, 2.4, 16);
  const crownCapGeo = getSharedCylinder(3.8, 5.1, 3.6, 16);
  const mastGeo = getSharedCylinder(0.18, 0.35, 9.5, 8);
  const beaconGeo = new THREE.SphereGeometry(0.62, 10, 8);
  disposables.push(beaconGeo);

  const solarBatcher = new StaticMeshBatcher(disposables);
  const solarMat4 = new THREE.Matrix4();
  solarMat4.makeTranslation(0, plinthBottomY + plinthH * 0.5, 0);
  solarBatcher.add(root, towerConcreteMat, true, true, plinthGeo, solarMat4);
  solarMat4.makeTranslation(0, 4.0 + towerH * 0.37, 0);
  solarBatcher.add(root, towerConcreteMat, true, true, shaftGeo, solarMat4);
  solarMat4.makeTranslation(0, towerH * 0.78, 0);
  solarBatcher.add(root, titaniumTrimMat, true, true, collarGeo, solarMat4);
  solarMat4.makeTranslation(0, towerH * 0.94, 0);
  solarBatcher.add(root, titaniumTrimMat, true, true, crownCapGeo, solarMat4);
  solarMat4.makeTranslation(0, towerH + 3.2, 0);
  solarBatcher.add(root, steelDarkMat, true, true, mastGeo, solarMat4);
  solarBatcher.flush();
  const beacon = new THREE.Mesh(beaconGeo, beaconMat);
  beacon.position.y = towerH + 8.2;
  root.add(beacon);

  // 2. Glowing Sunlit Golden Thermal Collector Core (with terrain-matched skyAerial distance-haze fade!)
  const collectorH = towerH * 0.135;
  const collectorGeo = getSharedCylinder(4.05, 4.05, collectorH, 24);
  let collectorMat = caches.solarCollectorMat;
  if (!collectorMat) {
    const collectorUniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uWaterClipY: { value: env.waterLevel - 0.5 },
      uIsPlanarPass: { value: 0.0 },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
    };
    collectorMat = new THREE.ShaderMaterial({
      fog: false,
      uniforms: collectorUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uWaterClipY;
        uniform float uIsPlanarPass;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        ${SKY_SCATTER_GLSL}
        ${AERIAL_FOG_GLSL}

        void main() {
          if (uIsPlanarPass > 0.5 && vWorldPos.y < uWaterClipY) discard;
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          vec3 viewDir = -V;

          // Vertical absorber tube louvers glowing hot golden-white from concentrated heliostat flux!
          float ribs = 0.72 + 0.28 * sin(vUv.x * 113.097);
          float verticalHeat = smoothstep(0.0, 0.28, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
          float shimmer = 0.94 + 0.06 * sin(uTime * 3.1 + vUv.y * 9.0);
          float centerGlow = 0.65 + 0.35 * clamp(abs(dot(N, V)), 0.0, 1.0);

          vec3 hotGold = mix(vec3(0.92, 0.56, 0.16), vec3(1.52, 1.24, 0.76), verticalHeat * centerGlow) * ribs * shimmer;

          vec3 skyAerial = evalRayleighMieSky(
            vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
          vec3 fogged = evalAerialVolumetricFog(
            hotGold,
            cameraPosition,
            vWorldPos,
            uSunDir,
            uSunColor,
            midAerialTint,
            skyAerial,
            uHazeDensity * 0.82,
            uValleyBaseY,
            115.0,
            420.0,
            0.85,
            uDustFactor,
            0.78
          );
          vec3 col = mix(hotGold, fogged, 0.82);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    disposables.push(collectorMat);
    timeUniforms.push(collectorUniforms);
    caches.solarCollectorMat = collectorMat;
    caches.planarClipUniforms.push(collectorUniforms);
  }
  caches.reflectionMacroMats.add(collectorMat);
  const collectorMesh = new THREE.Mesh(collectorGeo, collectorMat);
  collectorMesh.position.y = collectorY;
  collectorMesh.castShadow = true;
  collectorMesh.receiveShadow = true;
  root.add(collectorMesh);

  // Subtle Atmospheric Solar Glare Halo encircling the sunlit thermal receiver
  // with Unified Terrain-Matched skyAerial Distance-Haze Fade!
  const haloGeo = new THREE.SphereGeometry(9.8, 18, 12);
  let haloMat = caches.solarHaloMat;
  if (!haloMat) {
    haloMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: {
        uSunDir: { value: env.sunDir.clone() },
        uSunColor: { value: env.sunColor.clone() },
        uSkyZenith: { value: env.skyZenith.clone() },
        uSkyHorizon: { value: env.skyHorizon.clone() },
        uHazeColor: { value: env.hazeColor.clone() },
        uHazeDensity: { value: env.hazeDensity },
        uValleyBaseY: { value: env.valleyBaseY },
        uGroundBounce: { value: env.groundBounce.clone() },
        uDustFactor: { value: env.dustFactor },
        uHumidity: { value: env.humidity },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        ${SKY_SCATTER_GLSL}
        ${AERIAL_FOG_GLSL}

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          vec3 viewDir = -V;

          float core = pow(clamp(abs(dot(N, V)), 0.0, 1.0), 3.2);

          // Unified terrain-matched analytical volumetric aerial fog attenuation
          float totalHaze = clamp(1.0 - exp(-evalAerialOpticalDepth(cameraPosition.y, vWorldPos.y, distToCam, 420.0, uHazeDensity * 0.82, uValleyBaseY, 115.0)), 0.0, 0.78);
          vec3 skyAerial = evalRayleighMieSky(
            vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
          vec3 hazeCol = mix(midAerialTint, skyAerial, smoothstep(0.28, 0.94, totalHaze));
          float hazeFade = 1.0 - totalHaze * 0.88;

          vec3 col = mix(vec3(1.0, 0.78, 0.34), uSunColor, 0.45);
          col = mix(col, hazeCol * 0.65, totalHaze * 0.65) * hazeFade;
          float alpha = core * 0.34 * hazeFade;
          if (alpha < 0.003) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    disposables.push(haloMat);
    caches.solarHaloMat = haloMat;
  }
  disposables.push(haloGeo);
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.y = collectorY;
  haloMesh.renderOrder = 3;
  root.add(haloMesh);

  // 3. Concentric Rings of Angled Brushed-Mirror Heliostat Panels (GPU-Instanced!)
  const ringConfigs = heliostatRows(lm.span);
  const totalHelios = ringConfigs.reduce((acc, r) => acc + r.count, 0);

  // Pre-bake physical (8.0, 5.2, 0.22) panel dimensions directly into BufferGeometry so instanceMatrix
  // is pure rigid rotation + translation (unit scale 1,1,1), AND compute exact inverse-transpose normal in GLSL!
  const panelGeo = getSharedBox(8.0, 5.2, 0.22);
  const pylonGeo = getSharedCylinder(0.28, 0.42, 6.2, 6);

  let mirrorMat = caches.solarMirrorMat;
  if (!mirrorMat) {
    const mirrorUniforms: Record<string, THREE.IUniform> = {
      uTime: { value: 0 },
      uSunDir: { value: env.sunDir.clone() },
      uSunColor: { value: env.sunColor.clone() },
      uSkyZenith: { value: env.skyZenith.clone() },
      uSkyHorizon: { value: env.skyHorizon.clone() },
      uHazeColor: { value: env.hazeColor.clone() },
      uHazeDensity: { value: env.hazeDensity },
      uValleyBaseY: { value: env.valleyBaseY },
      uGroundBounce: { value: env.groundBounce.clone() },
      uDustFactor: { value: env.dustFactor },
      uHumidity: { value: env.humidity },
      uCloudDensity: { value: env.cloudDensity },
      uCloudBaseY: { value: env.cloudBaseY },
      uSunShadowMap: { value: env.fallbackShadowTex },
      uSunShadowMatrix: { value: new THREE.Matrix4() },
      uHasSunShadow: { value: 0.0 },
      uShadowTapCount: { value: 9.0 },
    };
    mirrorMat = new THREE.ShaderMaterial({
      fog: false,
      uniforms: mirrorUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;
        void main() {
          vUv = uv;
          vec4 localP = instanceMatrix * vec4(position, 1.0);
          vec4 wp = modelMatrix * localP;
          vWorldPos = wp.xyz;
          // Exact inverse-transpose (cofactor) normal transform for instanced heliostat panels:
          mat3 im = mat3(instanceMatrix);
          mat3 instNormalMat = mat3(
            cross(im[1], im[2]),
            cross(im[2], im[0]),
            cross(im[0], im[1])
          );
          vWorldNormal = normalize(mat3(modelMatrix) * normalize(instNormalMat * normal));
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyZenith;
        uniform vec3 uSkyHorizon;
        uniform vec3 uHazeColor;
        uniform float uHazeDensity;
        uniform float uValleyBaseY;
        uniform vec3 uGroundBounce;
        uniform float uDustFactor;
        uniform float uHumidity;
        uniform float uCloudDensity;
        uniform float uCloudBaseY;

        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        ${NOISE_GLSL}
        ${SKY_SCATTER_GLSL}
        ${AERIAL_FOG_GLSL}
        ${SUN_SHADOW_PCF_GLSL}

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 toCam = cameraPosition - vWorldPos;
          float distToCam = length(toCam);
          vec3 V = toCam / max(distToCam, 0.001);
          vec3 viewDir = -V;

          float cloudShadow = evalCloudShadow(vWorldPos.xz, vWorldPos.y, uSunDir, uTime, uCloudDensity, uCloudBaseY);
          float sunShadow = evalRealSunShadowPCF(vWorldPos, N, uSunDir, distToCam);
          float totalSunVis = cloudShadow * sunShadow;

          // Panel mullion frame seams (4x2 mirror sub-panes)
          float borderX = smoothstep(0.03, 0.07, vUv.x) * smoothstep(0.03, 0.07, 1.0 - vUv.x);
          float borderY = smoothstep(0.04, 0.09, vUv.y) * smoothstep(0.04, 0.09, 1.0 - vUv.y);
          float seamX = 1.0 - smoothstep(0.012, 0.032, abs(fract(vUv.x * 4.0) - 0.5));
          float seamY = 1.0 - smoothstep(0.015, 0.040, abs(fract(vUv.y * 2.0) - 0.5));
          float isMirror = borderX * borderY * (1.0 - max(seamX, seamY) * 0.72);

          vec3 R = reflect(-V, N);
          R.y = max(R.y, 0.02);
          vec3 skyRefl = evalRayleighMieSky(
            R,
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );

          vec3 H = normalize(uSunDir + V);
          // Razor-crisp brushed heliostat sun glint catching the eye across the white Salt Playa!
          float ndoth = max(dot(N, H), 0.0);
          float sunGlint = (pow(ndoth, 180.0) * 1.45 + pow(ndoth, 28.0) * 0.35) * totalSunVis;

          vec3 frameCol = vec3(0.22, 0.24, 0.27) * (0.48 + 0.52 * max(dot(N, uSunDir), 0.0) * totalSunVis);
          vec3 mirrorCol = skyRefl * (0.58 + 0.28 * cloudShadow) + uSunColor * sunGlint;
          vec3 lit = mix(frameCol, mirrorCol, isMirror);

          // Unified terrain-matched analytical volumetric aerial fog
          vec3 skyAerial = evalRayleighMieSky(
            vec3(viewDir.x, max(viewDir.y, 0.015), viewDir.z),
            uSunDir,
            uSunColor,
            uSkyZenith,
            uSkyHorizon,
            uHazeColor,
            uGroundBounce,
            uDustFactor,
            uHumidity,
            false
          );
          vec3 midAerialTint = mix(uHazeColor * 0.80, mix(uSkyZenith, uHazeColor, 0.48), 0.44 * (1.0 - uDustFactor * 0.72));
          vec3 col = evalAerialVolumetricFog(
            lit,
            cameraPosition,
            vWorldPos,
            uSunDir,
            uSunColor,
            midAerialTint,
            skyAerial,
            uHazeDensity * 0.82,
            uValleyBaseY,
            115.0,
            420.0,
            cloudShadow,
            uDustFactor,
            0.78
          );
          // Allow crisp heliostat sun glints slightly above 0.94 while base mirror stays disciplined!
          col = min(col, vec3(1.18));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    disposables.push(mirrorMat);
    timeUniforms.push(mirrorUniforms);
    shadowUniforms.push(mirrorUniforms);
    caches.solarMirrorMat = mirrorMat;
  }

  const mirrorInst = new THREE.InstancedMesh(panelGeo, mirrorMat, totalHelios);
  mirrorInst.castShadow = true;
  mirrorInst.receiveShadow = true;
  mirrorInst.userData.isSolarMirrorInst = true;
  const pylonInst = new THREE.InstancedMesh(pylonGeo, steelDarkMat, totalHelios);
  pylonInst.castShadow = false;
  pylonInst.receiveShadow = true;
  pylonInst.userData.isSolarPylonInst = true;
  disposables.push(mirrorInst, pylonInst);

  // Transform world sunDir into landmark local coordinates so heliostats physically aim the sun into collectorY!
  const invYaw = -lm.yaw;
  const cInv = Math.cos(invYaw);
  const sInv = Math.sin(invYaw);
  const localSunDir = new THREE.Vector3(
    env.sunDir.x * cInv + env.sunDir.z * sInv,
    env.sunDir.y,
    -env.sunDir.x * sInv + env.sunDir.z * cInv
  ).normalize();

  const dummyPos = new THREE.Vector3();
  const dummyQuat = new THREE.Quaternion();
  const unitScale = new THREE.Vector3(1.0, 1.0, 1.0);
  const dummyMat = new THREE.Matrix4();
  const toReceiver = new THREE.Vector3();
  const bisector = new THREE.Vector3();
  const zForward = new THREE.Vector3(0, 0, 1);

  let idx = 0;
  for (let rIdx = 0; rIdx < ringConfigs.length; rIdx++) {
    const rc = ringConfigs[rIdx];
    const phase = rc.phase;
    for (let k = 0; k < rc.count; k++) {
      const ang = (k / rc.count) * Math.PI * 2 + phase;
      const lx = Math.cos(ang) * rc.radius;
      const lz = Math.sin(ang) * rc.radius;
      const wXZ = localToWorldXZ(lm, lx, lz);
      const localGroundY = terrain.heightAt(wXZ.wx, wXZ.wz) - lm.pos.y;

      // Grounded vertical steel pylon buried -2.2m into the playa floor
      dummyPos.set(lx, localGroundY + 0.9, lz);
      dummyQuat.identity();
      dummyMat.compose(dummyPos, dummyQuat, unitScale);
      pylonInst.setMatrixAt(idx, dummyMat);

      // Angled mirror panel physically bisecting sunDir & vector to central receiver core (pure rigid transform!)
      const mountY = localGroundY + 3.9;
      toReceiver.set(-lx, collectorY - mountY, -lz).normalize();
      bisector.copy(toReceiver).add(localSunDir).normalize();
      if (bisector.y < 0.18) {
        bisector.y = 0.18;
        bisector.normalize();
      }
      dummyQuat.setFromUnitVectors(zForward, bisector);
      dummyPos.set(lx, mountY, lz);
      dummyMat.compose(dummyPos, dummyQuat, unitScale);
      mirrorInst.setMatrixAt(idx, dummyMat);
      idx++;
    }
  }
  pylonInst.instanceMatrix.needsUpdate = true;
  mirrorInst.instanceMatrix.needsUpdate = true;
  root.add(pylonInst, mirrorInst);

  const mastStrobe = createLongRangeStrobeMesh(new THREE.Color(1.0, 0.16, 0.08), 3.4, 54.0, disposables, caches, 2200);
  mastStrobe.mesh.position.copy(beacon.position);
  const collectorGlint = createLongRangeStrobeMesh(new THREE.Color(1.0, 0.78, 0.30), 6.2, 72.0, disposables, caches, 3000);
  collectorGlint.mesh.position.set(0, towerH * 0.86, 0);
  protectedObjects.add(mastStrobe.mesh);
  protectedObjects.add(collectorGlint.mesh);
  root.add(mastStrobe.mesh, collectorGlint.mesh);

  const phaseOff = (hashStringSeed(lm.id) % 100) * 0.0628;
  updaters.push((simTime: number) => {
    const blink = (simTime * 0.9 + phaseOff) % 1.0;
    const fA = blink < 0.14 ? Math.sin((blink / 0.14) * Math.PI) : 0.0;
    const fB = blink > 0.22 && blink < 0.33 ? Math.sin(((blink - 0.22) / 0.11) * Math.PI) : 0.0;
    const f = Math.max(fA, fB * 0.74, 0.06);
    beaconColor.setRGB(0.4 + f * 1.56, 0.05 + f * 0.16, 0.02 + f * 0.06);
    mastStrobe.intensity.value = 0.24 + f * 1.18;
    collectorGlint.intensity.value = 0.26 + 0.08 * Math.sin(simTime * 1.4 + phaseOff);
  });

  return root;
}

/**
 * Pelagia-54 Steaming Volcanic Caldera Peak:
 * Scorched volcanic crater rim with subtle glowing geothermal magma fissures +
 * 48 GPU-instanced smooth indexed spheres forming towering billowing sunlit geothermal steam plumes!
 */
function buildVolcanoVentLandmark(
  lm: ScenicLandmarkDef,
  terrain: TerrainField,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>,
  shadowUniforms: Array<Record<string, THREE.IUniform>>,
  caches: LandmarkMaterialCaches,
  protectedObjects: Set<THREE.Object3D>
): THREE.Group {
  const root = new THREE.Group();
  root.position.set(lm.pos.x, lm.pos.y, lm.pos.z);
  root.rotation.y = lm.yaw;

  const seed = hashStringSeed(lm.id);
  const rng = makeRng(seed ^ 0x701ca0);
  const rimR = Math.max(36, lm.span * 0.88);
  const rockMat = createGeologicalLandmarkMaterial(
    4.0,
    env,
    disposables,
    timeUniforms,
    shadowUniforms,
    caches
  );

  // 1. Sculpted Scorched Volcanic Crater Rim Crags & Inner Glowing Geothermal Fissure Bed
  const segAng = 40;
  const segRad = 12;
  const rows = segRad + 1;
  const cols = segAng + 1;
  const vertCount = rows * cols;
  const positions = new Float32Array(vertCount * 3);
  const parts = new Float32Array(vertCount);
  const archTs = new Float32Array(vertCount);
  const rockAOs = new Float32Array(vertCount);

  for (let ir = 0; ir < rows; ir++) {
    const t = ir / segRad; // 0 = crater throat center, 1 = outer caldera rim apron
    const r = t * rimR * 1.28;
    for (let ia = 0; ia < cols; ia++) {
      const aIdx = ia % segAng;
      const ang = (aIdx / segAng) * Math.PI * 2;
      const lx = Math.cos(ang) * r;
      const lz = Math.sin(ang) * r;
      const wXZ = localToWorldXZ(lm, lx, lz);
      const localTerrainY = terrain.heightAt(wXZ.wx, wXZ.wz) - lm.pos.y;

      // Sculpt craggy raised scorched rim collar around t = 0.65..0.85, tapering smoothly into mountain slope at outer edge!
      const rimCrest = Math.exp(-Math.pow((t - 0.72) / 0.17, 2));
      const crag = ridged3D(lx * 0.055 + 3.1, 1.2, lz * 0.055 + 7.4);
      const innerFloorLift = (1.0 - smoothstep(0.0, 0.45, t)) * 2.2;
      const outerSink = smoothstep(0.84, 1.0, t) * -7.5;
      const ly = localTerrainY + rimCrest * (10.5 + crag * 11.5) + innerFloorLift + outerSink;

      const idx = ir * cols + ia;
      positions[idx * 3] = lx;
      positions[idx * 3 + 1] = ly;
      positions[idx * 3 + 2] = lz;
      // High aPart inside sunken crater throat drives glowing deep geothermal magma fissure veins!
      parts[idx] = clamp(1.0 - smoothstep(0.18, 0.68, t), 0, 1);
      archTs[idx] = t;
      rockAOs[idx] = clamp(0.32 + 0.68 * smoothstep(0.15, 0.78, t), 0.25, 1.0);
    }
  }

  const indices = new Uint32Array(segRad * segAng * 6);
  let ptr = 0;
  for (let ir = 0; ir < segRad; ir++) {
    const rA = ir * cols;
    const rB = (ir + 1) * cols;
    for (let ia = 0; ia < segAng; ia++) {
      const a = rA + ia;
      const b = a + 1;
      const c = rB + ia;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  const calderaGeo = new THREE.BufferGeometry();
  calderaGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  calderaGeo.setAttribute('aPart', new THREE.BufferAttribute(parts, 1));
  calderaGeo.setAttribute('aArchT', new THREE.BufferAttribute(archTs, 1));
  calderaGeo.setAttribute('aRockAO', new THREE.BufferAttribute(rockAOs, 1));
  calderaGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  calderaGeo.computeVertexNormals();
  // Seam-average crater normals along ia === 0 & ia === segAng
  const cNorm = calderaGeo.getAttribute('normal') as THREE.BufferAttribute;
  for (let ir = 0; ir < rows; ir++) {
    const i0 = ir * cols;
    const i1 = ir * cols + segAng;
    const ax = cNorm.getX(i0) + cNorm.getX(i1);
    const ay = cNorm.getY(i0) + cNorm.getY(i1);
    const az = cNorm.getZ(i0) + cNorm.getZ(i1);
    const len = Math.hypot(ax, ay, az) || 1;
    cNorm.setXYZ(i0, ax / len, ay / len, az / len);
    cNorm.setXYZ(i1, ax / len, ay / len, az / len);
  }
  cNorm.needsUpdate = true;
  calderaGeo.computeBoundingSphere();

  disposables.push(calderaGeo);
  const calderaMesh = new THREE.Mesh(calderaGeo, rockMat);
  calderaMesh.castShadow = true;
  calderaMesh.receiveShadow = true;
  calderaMesh.userData.geoStyleId = 4.0;
  calderaMesh.userData.reflectionMacro = true;
  protectedObjects.add(calderaMesh);
  root.add(calderaMesh);

  // 1A. Stepped Hexagonal Basalt Column Clusters flanking the caldera rim collar (deeply grounded!)
  {
    const bPos: number[] = [];
    const bNorm: number[] = [];
    const bPart: number[] = [];
    const bArchT: number[] = [];
    const bAO: number[] = [];
    const pushBasaltTri = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number,
      partVal: number, archT: number, aoA: number, aoB: number, aoC: number
    ) => {
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(len) || len < 1e-6) return;
      nx /= len; ny /= len; nz /= len;
      bPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      bNorm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      bPart.push(partVal, partVal, partVal);
      bArchT.push(archT, archT, archT);
      bAO.push(aoA, aoB, aoC);
    };
    const addRimHexColumn = (
      cx: number, cz: number, botY: number, topY: number, rBot: number, rTop: number,
      rotY: number, innerGlowPart: number, archT: number
    ) => {
      if (topY - botY < 2.0) return;
      const low: Array<[number, number, number]> = [];
      const high: Array<[number, number, number]> = [];
      for (let s = 0; s < 6; s++) {
        const a = rotY + (s / 6) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        low.push([cx + ca * rBot, botY, cz + sa * rBot]);
        high.push([cx + ca * rTop, topY + (ca * 0.22 - sa * 0.14) * rTop, cz + sa * rTop]);
      }
      for (let s = 0; s < 6; s++) {
        const n = (s + 1) % 6;
        pushBasaltTri(low[s][0], low[s][1], low[s][2], high[s][0], high[s][1], high[s][2], low[n][0], low[n][1], low[n][2], innerGlowPart, archT, 0.34, 0.82, 0.34);
        pushBasaltTri(high[s][0], high[s][1], high[s][2], high[n][0], high[n][1], high[n][2], low[n][0], low[n][1], low[n][2], innerGlowPart, archT, 0.82, 0.82, 0.34);
        pushBasaltTri(cx, topY + 0.18 * rTop, cz, high[n][0], high[n][1], high[n][2], high[s][0], high[s][1], high[s][2], innerGlowPart * 0.65, archT, 0.92, 0.86, 0.86);
      }
    };

    const clusterCenters = 5;
    for (let c = 0; c < clusterCenters; c++) {
      const baseAng = (c / clusterCenters) * Math.PI * 2 + rng() * 0.55;
      const colsInCluster = 8;
      for (let k = 0; k < colsInCluster; k++) {
        const prox = 1.0 - k / colsInCluster; // inner rim-shoulder -> outer stepped flank
        const radialFrac = 0.72 + (1.0 - prox) * 0.42 + rng() * 0.08;
        const ang = baseAng + (rng() - 0.5) * 0.38;
        const lx = Math.cos(ang) * rimR * radialFrac;
        const lz = Math.sin(ang) * rimR * radialFrac;
        const wXZ = localToWorldXZ(lm, lx, lz);
        const groundY = terrain.heightAt(wXZ.wx, wXZ.wz) - lm.pos.y;
        const stepH = 6.0 + prox * 22.0 + Math.floor(rng() * 4) * 4.5;
        const rad = 2.8 + rng() * 2.6 + prox * 1.4;
        const innerGlowPart = clamp(0.22 + prox * 0.46, 0.18, 0.72);
        addRimHexColumn(
          lx,
          lz,
          groundY - 12.0,
          groundY + stepH,
          rad * 1.12,
          rad * 0.94,
          (Math.floor(rng() * 6) * Math.PI) / 3 + (rng() - 0.5) * 0.12,
          innerGlowPart,
          clamp(radialFrac * 0.62, 0.35, 0.88)
        );
      }
    }
    if (bPos.length > 0) {
      const rimBasaltGeo = new THREE.BufferGeometry();
      rimBasaltGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bPos), 3));
      rimBasaltGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bNorm), 3));
      rimBasaltGeo.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(bPart), 1));
      rimBasaltGeo.setAttribute('aArchT', new THREE.BufferAttribute(new Float32Array(bArchT), 1));
      rimBasaltGeo.setAttribute('aRockAO', new THREE.BufferAttribute(new Float32Array(bAO), 1));
      rimBasaltGeo.computeBoundingSphere();
      const rimBasaltMesh = new THREE.Mesh(rimBasaltGeo, rockMat);
      rimBasaltMesh.castShadow = true;
      rimBasaltMesh.receiveShadow = true;
      rimBasaltMesh.userData.geoStyleId = 4.0;
      rimBasaltMesh.userData.reflectionMacro = true;
      protectedObjects.add(rimBasaltMesh);
      root.add(rimBasaltMesh);
      disposables.push(rimBasaltGeo);
    }
  }

  // 1B. Cleanly grounded glowing molten magma pool seated inside the sunken caldera throat
  const throatRadius = rimR * 0.56;
  const centerGroundY = terrain.heightAt(lm.pos.x, lm.pos.z) - lm.pos.y;
  const magmaPoolY = Math.max(centerGroundY + 3.2, env.waterLevel - lm.pos.y + 1.4);
  const magmaDiscGeo = new THREE.CircleGeometry(throatRadius, 36);
  const magmaUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uEmberBoost: { value: 1.0 + env.emberIntensity * 0.95 },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
  };
  const magmaMat = new THREE.ShaderMaterial({
    fog: false,
    uniforms: magmaUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vLocal;
      varying vec3 vWorldPos;
      void main() {
        vLocal = position.xy;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uEmberBoost;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      varying vec2 vLocal;
      varying vec3 vWorldPos;
      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${LANDMARK_AERIAL_HAZE_GLSL}
      void main() {
        float r = length(vLocal) / ${throatRadius.toFixed(2)};
        vec2 uv = vLocal * 0.065;
        float warp = fbm2Fast(uv * 1.35 + vec2(uTime * 0.065, -uTime * 0.045));
        float crustA = ridgedNoise2(uv * 2.4 + vec2(warp * 1.8 - uTime * 0.055, uTime * 0.04));
        float crustB = ridgedNoise2(uv * 4.2 - vec2(uTime * 0.03, warp * 1.4));
        float hotCrack = smoothstep(0.42, 0.90, max(crustA, crustB * 0.85) + (1.0 - r) * 0.28);
        float whiteHot = smoothstep(0.82, 0.98, crustA + (1.0 - r) * 0.16);
        float pulse = 0.78 + 0.22 * sin(uTime * 1.85 + r * 5.6);
        vec3 darkCrust = vec3(0.055, 0.025, 0.022);
        vec3 crimson = vec3(0.98, 0.16, 0.02);
        vec3 moltenGold = vec3(1.58, 0.78, 0.16);
        vec3 lavaCol = mix(darkCrust, mix(crimson, moltenGold, hotCrack * hotCrack), hotCrack);
        lavaCol = mix(lavaCol, vec3(1.85, 1.32, 0.56), whiteHot * 0.65);
        float edgeFade = 1.0 - smoothstep(0.76, 1.0, r);
        vec3 finalCol = mix(darkCrust, lavaCol * pulse * uEmberBoost, edgeFade);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 viewDir = -toCam / max(distToCam, 0.001);
        finalCol = applyLandmarkAerialHaze(
          finalCol,
          vWorldPos,
          viewDir,
          distToCam,
          0.90,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uHazeDensity,
          uValleyBaseY,
          uGroundBounce,
          uDustFactor,
          uHumidity
        );
        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
  });
  const magmaDisc = new THREE.Mesh(magmaDiscGeo, magmaMat);
  magmaDisc.rotation.x = -Math.PI * 0.5;
  magmaDisc.position.y = magmaPoolY;
  root.add(magmaDisc);
  disposables.push(magmaDiscGeo, magmaMat);
  timeUniforms.push(magmaUniforms);

  // 2. Tall, Billowing Geothermal Steam / Volcanic Ash Plumes (60 feathered spheres @ 6x4)
  const puffCount = 60;
  const puffGeo = new THREE.SphereGeometry(1.0, 6, 4);
  const aOrigin = new Float32Array(puffCount * 4); // lx, ly, lz, baseRadius
  const aMotion = new Float32Array(puffCount * 4); // riseHeight, driftX, driftZ, speed
  const aSeed = new Float32Array(puffCount * 4); // phase, swirlAmp, spinOff, opacity

  for (let i = 0; i < puffCount; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * rimR * 0.44;
    const i4 = i * 4;
    aOrigin[i4] = Math.cos(ang) * rad;
    aOrigin[i4 + 1] = magmaPoolY + 1.5 + rng() * 6.5;
    aOrigin[i4 + 2] = Math.sin(ang) * rad;
    aOrigin[i4 + 3] = 15.0 + rng() * 16.0; // base radius at throat

    // Rise 265..410m up into the deck with prevailing wind drift!
    aMotion[i4] = 265.0 + rng() * 145.0;
    aMotion[i4 + 1] = 74.0 + rng() * 72.0;
    aMotion[i4 + 2] = 42.0 + rng() * 58.0;
    aMotion[i4 + 3] = 0.036 + rng() * 0.028;

    aSeed[i4] = i / puffCount + rng() * 0.04;
    aSeed[i4 + 1] = 11.0 + rng() * 16.0;
    aSeed[i4 + 2] = rng() * Math.PI * 2;
    aSeed[i4 + 3] = 0.60 + rng() * 0.30;
  }

  puffGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 4));
  puffGeo.setAttribute('aMotion', new THREE.InstancedBufferAttribute(aMotion, 4));
  puffGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 4));

  const steamUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
    uAshFactor: { value: clamp(env.emberIntensity, 0, 1) },
  };

  const steamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: steamUniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aOrigin;
      attribute vec4 aMotion;
      attribute vec4 aSeed;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vLife;
      varying float vEnv;
      varying float vPhase;
      varying float vOpacity;

      void main() {
        float life = fract(aSeed.x + uTime * aMotion.w);
        float envAlpha = smoothstep(0.0, 0.14, life) * (1.0 - smoothstep(0.42, 1.0, life));

        // Convective turbulent plume column expanding gracefully into a high sunlit anvil drift
        float driftCurve = pow(life, 1.38);
        float swirlX = sin(uTime * 0.65 + aSeed.z + life * 4.8) * aSeed.y * life;
        float swirlZ = cos(uTime * 0.58 + aSeed.z * 1.4 + life * 4.2) * aSeed.y * life;
        vec3 center = vec3(
          aOrigin.x + aMotion.y * driftCurve + swirlX,
          aOrigin.y + aMotion.x * pow(life, 0.84),
          aOrigin.z + aMotion.z * driftCurve + swirlZ
        );

        float puffScale = aOrigin.w * (0.72 + pow(life, 0.78) * 3.15);
        vec3 localP = vec3(
          position.x * puffScale * (1.0 + life * 0.35),
          position.y * puffScale * (0.94 - life * 0.18),
          position.z * puffScale * (1.0 + life * 0.35)
        );
        vec4 wp = modelMatrix * vec4(center + localP, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * position);
        vLife = life;
        vEnv = envAlpha;
        vPhase = aSeed.z;
        vOpacity = aSeed.w;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;
      uniform float uAshFactor;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vLife;
      varying float vEnv;
      varying float vPhase;
      varying float vOpacity;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${LANDMARK_AERIAL_HAZE_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);

        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        // Ultra-feathered Gaussian geothermal vapor wisps (ZERO hard spheres or polygons!)
        float billowA = fbm3Fast(vWorldPos * 0.026 + vec3(vPhase, -vLife * 2.4, vPhase * 0.7));
        float billowB = vnoise3(vWorldPos * 0.068 - vec3(vPhase * 1.3));
        float wisp = 0.44 + 0.38 * billowA + 0.18 * billowB;
        float softEdge = pow(ndotv, 2.25) * smoothstep(0.11, 0.56, ndotv * wisp);
        float nearFade = smoothstep(10.0, 38.0, distToCam);
        if (softEdge * vEnv * nearFade < 0.008) discard;

        float sunLit = smoothstep(-0.38, 0.86, dot(N, uSunDir) + (billowA - 0.5) * 0.42);
        float silverRim = pow(max(dot(-V, uSunDir), 0.0), 4.5) * 0.32 * pow(1.0 - ndotv, 1.6);

        // Sunlit steam OR dramatic dark billowing volcanic ash plume under-lit by magma glow!
        vec3 coolShadow = mix(uSkyZenith * 0.38 + vec3(0.24, 0.28, 0.34), uHazeColor * 0.72, 0.45);
        coolShadow = mix(coolShadow, vec3(0.055, 0.045, 0.052), uAshFactor * 0.86);
        vec3 sunlitSteam = mix(vec3(0.96, 0.94, 0.90), uSunColor * 1.06, 0.52);
        sunlitSteam = mix(sunlitSteam, vec3(0.26, 0.18, 0.16), uAshFactor * 0.78);
        vec3 col = mix(coolShadow, sunlitSteam, 0.28 + 0.72 * sunLit) + uSunColor * silverRim * (1.0 - uAshFactor * 0.55);

        // Fiery molten under-scatter lighting the lower ash/steam plume straight out of the caldera!
        float throatGlow = (1.0 - smoothstep(0.0, mix(0.30, 0.54, uAshFactor), vLife)) * (1.0 - smoothstep(-0.78, 0.38, N.y));
        col += vec3(1.38, 0.42, 0.08) * throatGlow * (0.56 + uAshFactor * 1.08);

        col = applyLandmarkAerialHaze(
          col,
          vWorldPos,
          -V,
          distToCam,
          0.78,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uHazeDensity,
          uValleyBaseY,
          uGroundBounce,
          uDustFactor,
          uHumidity
        );
        col = min(col, vec3(0.93));

        float alpha = clamp(vEnv * softEdge * nearFade * vOpacity * (0.66 + uAshFactor * 0.20), 0.0, 0.78);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  disposables.push(puffGeo, steamMat);
  timeUniforms.push(steamUniforms);

  const steamMesh = new THREE.InstancedMesh(puffGeo, steamMat, puffCount);
  disposables.push(steamMesh);
  steamMesh.frustumCulled = false;
  steamMesh.renderOrder = 4;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < puffCount; i++) {
    steamMesh.setMatrixAt(i, ident);
  }
  steamMesh.instanceMatrix.needsUpdate = true;
  root.add(steamMesh);

  // 3. Rising glowing volcanic ember sparks swirling up out of the caldera throat (72 flickering sparks!)
  const emberCount = 72;
  const emberGeo = new THREE.OctahedronGeometry(0.85, 0);
  const aEmberSeed = new Float32Array(emberCount * 4);
  for (let i = 0; i < emberCount; i++) {
    const i4 = i * 4;
    aEmberSeed[i4] = rng() * Math.PI * 2; // angle
    aEmberSeed[i4 + 1] = 0.14 + rng() * 0.92; // radial frac
    aEmberSeed[i4 + 2] = rng(); // phase
    aEmberSeed[i4 + 3] = 0.09 + rng() * 0.16; // rise speed
  }
  emberGeo.setAttribute('aEmberSeed', new THREE.InstancedBufferAttribute(aEmberSeed, 4));
  const emberUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uBaseY: { value: magmaPoolY + 2.0 },
    uThroatR: { value: throatRadius * 0.88 },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uDustFactor: { value: env.dustFactor },
  };
  const emberMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: emberUniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aEmberSeed;
      uniform float uTime;
      uniform float uBaseY;
      uniform float uThroatR;
      varying float vLife;
      varying float vSeed;
      varying vec3 vWorldPos;
      void main() {
        float life = fract(aEmberSeed.z + uTime * aEmberSeed.w);
        vLife = life;
        vSeed = aEmberSeed.x;
        float ang = aEmberSeed.x + life * 5.4 + uTime * 0.82;
        float r = uThroatR * aEmberSeed.y * (0.52 + life * 1.65);
        vec3 center = vec3(cos(ang) * r + life * 56.0, uBaseY + life * 220.0, sin(ang) * r + life * 32.0);
        float sc = (0.85 + 0.72 * fract(aEmberSeed.x * 1.7)) * (1.0 - life * 0.58);
        vec4 wp = modelMatrix * vec4(center + position * sc, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform float uDustFactor;
      varying float vLife;
      varying float vSeed;
      varying vec3 vWorldPos;
      ${AERIAL_FOG_GLSL}
      void main() {
        float flicker = 0.65 + 0.35 * sin(uTime * 10.5 + vSeed * 21.0);
        float fade = smoothstep(0.0, 0.10, vLife) * (1.0 - smoothstep(0.58, 1.0, vLife));
        // Additive blending cannot mix toward haze color without brightening distant silhouettes,
        // so attenuate radiance & alpha with analytical volumetric aerial optical depth.
        float distToCam = length(cameraPosition - vWorldPos);
        float opticalDist = evalAerialOpticalDepth(cameraPosition.y, vWorldPos.y, distToCam, 420.0, uHazeDensity * 0.82, uValleyBaseY, 115.0);
        float hazeVis = 1.0 - clamp(1.0 - exp(-opticalDist * (0.72 + 0.28 * clamp(uDustFactor, 0.0, 1.0))), 0.0, 0.85);
        vec3 col = mix(vec3(1.85, 0.96, 0.24), vec3(1.32, 0.26, 0.04), vLife) * flicker * hazeVis;
        gl_FragColor = vec4(col, fade * 0.95 * hazeVis);
      }
    `,
  });
  const emberMesh = new THREE.InstancedMesh(emberGeo, emberMat, emberCount);
  disposables.push(emberMesh);
  emberMesh.frustumCulled = false;
  emberMesh.renderOrder = 5;
  for (let i = 0; i < emberCount; i++) {
    emberMesh.setMatrixAt(i, ident);
  }
  emberMesh.instanceMatrix.needsUpdate = true;
  root.add(emberMesh);
  disposables.push(emberGeo, emberMat);
  timeUniforms.push(emberUniforms);

  return root;
}

// ============================================================================
// 5. Living Ambient World Wildlife & Atmospheric Spectacles (GPU-Instanced!)
// ============================================================================

/**
 * Sleek aerodynamic sculpted bird geometry with articulated inner/outer gull-wings & forked tail.
 * Local axes: +Z = forward beak, +X/-X = wingspan, +Y = dorsal back.
 */
function createFlappingBirdGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const wingW: number[] = []; // 0 body -> 1 wingtip (drives GPU articulated flap bend!)
  const partAttr: number[] = []; // 0 body, 1 primary wing, 2 wingtip/tail accent

  const pushTri = (
    ax: number, ay: number, az: number, aw: number, ap: number,
    bx: number, by: number, bz: number, bw: number, bp: number,
    cx: number, cy: number, cz: number, cw: number, cp: number
  ) => {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    wingW.push(aw, bw, cw);
    partAttr.push(ap, bp, cp);
  };

  // Streamlined avian body (beak at +0.72, tail base at -0.58)
  pushTri(0, 0.04, 0.72, 0, 0, -0.14, 0.02, 0.05, 0, 0, 0.14, 0.02, 0.05, 0, 0);
  pushTri(-0.14, 0.02, 0.05, 0, 0, 0, 0.0, -0.58, 0, 0, 0.14, 0.02, 0.05, 0, 0);
  // Forked tail feathers
  pushTri(0, 0.0, -0.45, 0.05, 2, -0.26, 0.02, -0.96, 0.12, 2, 0, 0.01, -0.74, 0.08, 2);
  pushTri(0, 0.0, -0.45, 0.05, 2, 0, 0.01, -0.74, 0.08, 2, 0.26, 0.02, -0.96, 0.12, 2);

  // Articulated swept gull-wings (both sides: inner shoulder -> mid elbow -> swept primary wingtip)
  for (const s of [-1, 1] as const) {
    const r0x = s * 0.12;
    const mX = s * 0.68;
    const tX = s * 1.48;
    // Inner wing panel
    pushTri(r0x, 0.02, 0.28, 0.06, 1, mX, 0.08, 0.22, 0.52, 1, r0x, 0.0, -0.24, 0.06, 1);
    pushTri(r0x, 0.0, -0.24, 0.06, 1, mX, 0.08, 0.22, 0.52, 1, mX, 0.04, -0.18, 0.52, 1);
    // Outer primary swept feathers
    pushTri(mX, 0.08, 0.22, 0.52, 1, tX, 0.02, -0.22, 1.0, 2, mX, 0.04, -0.18, 0.52, 1);
    pushTri(mX, 0.04, -0.18, 0.52, 1, tX, 0.02, -0.22, 1.0, 2, s * 1.18, 0.0, -0.34, 0.85, 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norm), 3));
  geo.setAttribute('aWingW', new THREE.BufferAttribute(new Float32Array(wingW), 1));
  geo.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(partAttr), 1));
  geo.computeBoundingSphere();
  return geo;
}

interface BirdFlockCenter {
  x: number;
  y: number;
  z: number;
  radius: number;
  count: number;
  style: 'macaw' | 'seabird';
}

function buildLivingBirdFlocks(
  landmarks: ScenicLandmarkDef[],
  terrain: TerrainField,
  climate: ClimateConfig,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>
): THREE.InstancedMesh | null {
  const flocks: BirdFlockCenter[] = [];
  const waterY = env.waterLevel > -900 ? env.waterLevel : terrain.config.baseAltitude;

  if (climate.id === 'tropical_jungle' || climate.id === 'grand_traverse') {
    const karstLms = landmarks.filter((l) => l.kind === 'karst_bridge');
    if (karstLms.length > 0) {
      for (let i = 0; i < karstLms.length; i++) {
        const k = karstLms[i];
        flocks.push({
          x: k.pos.x + (i % 2 === 0 ? -38 : 42),
          y: k.pos.y + k.height * 0.92 + 24,
          z: k.pos.z - 22,
          radius: 78 + i * 18,
          count: climate.id === 'tropical_jungle' ? 20 : 18,
          style: 'macaw',
        });
      }
    }
    if (climate.id === 'tropical_jungle') {
      // Third high thermal flock wheeling above the sunlit Tepui escarpment & delta basin!
      const rx = terrain.riverCenterX(-340);
      flocks.push({
        x: rx + 65,
        y: waterY + 135,
        z: -340,
        radius: 105,
        count: 16,
        style: 'macaw',
      });
    }
  }

  if (climate.id === 'open_ocean' || climate.id === 'grand_traverse') {
    const seaLms = landmarks.filter((l) => l.kind === 'sea_arch' || l.kind === 'ocean_rig');
    for (let i = 0; i < Math.min(3, seaLms.length); i++) {
      const s = seaLms[i];
      flocks.push({
        x: s.pos.x,
        y: s.pos.y + s.height * 0.96 + 18,
        z: s.pos.z,
        radius: 82 + i * 16,
        count: 14,
        style: 'seabird',
      });
    }
  }

  const totalBirds = flocks.reduce((acc, f) => acc + f.count, 0);
  if (totalBirds === 0) return null;

  const rng = makeRng((terrain.config.seed | 0) ^ 0xb14d5);
  const aOrbit = new Float32Array(totalBirds * 4); // cx, cy, cz, orbitRadius
  const aKin = new Float32Array(totalBirds * 4);   // angSpeed, phase, flapFreq, scale
  const aColA = new Float32Array(totalBirds * 3);  // primary plumage RGB
  const aColB = new Float32Array(totalBirds * 3);  // wingtip/tail accent RGB

  const macawPalettes: Array<[[number, number, number], [number, number, number]]> = [
    [[0.82, 0.16, 0.12], [0.92, 0.74, 0.14]], // Scarlet-gold macaw
    [[0.08, 0.62, 0.30], [0.88, 0.76, 0.16]], // Emerald-gold amazon parrot
    [[0.10, 0.48, 0.78], [0.92, 0.68, 0.15]], // Blue-and-gold macaw
  ];

  let idx = 0;
  for (let fIdx = 0; fIdx < flocks.length; fIdx++) {
    const fl = flocks[fIdx];
    const cwSign = fIdx % 2 === 0 ? 1 : -1;
    for (let k = 0; k < fl.count; k++) {
      const i4 = idx * 4;
      const i3 = idx * 3;
      const spreadR = fl.radius * (0.68 + rng() * 0.52);
      aOrbit[i4] = fl.x + (rng() - 0.5) * 32;
      aOrbit[i4 + 1] = fl.y + (rng() - 0.5) * 28;
      aOrbit[i4 + 2] = fl.z + (rng() - 0.5) * 32;
      aOrbit[i4 + 3] = spreadR;

      // Angular velocity ~16..24 m/s thermal wheeling
      const linSpeed = fl.style === 'macaw' ? 18.0 + rng() * 6.0 : 21.0 + rng() * 7.0;
      aKin[i4] = (linSpeed / Math.max(25, spreadR)) * cwSign;
      aKin[i4 + 1] = (k / fl.count) * Math.PI * 2 + rng() * 0.45;
      aKin[i4 + 2] = fl.style === 'macaw' ? 7.8 + rng() * 2.4 : 4.8 + rng() * 1.6;
      aKin[i4 + 3] = fl.style === 'macaw' ? 1.55 + rng() * 0.75 : 2.1 + rng() * 0.85;

      if (fl.style === 'macaw') {
        const pal = macawPalettes[(k + fIdx) % macawPalettes.length];
        aColA[i3] = pal[0][0];
        aColA[i3 + 1] = pal[0][1];
        aColA[i3 + 2] = pal[0][2];
        aColB[i3] = pal[1][0];
        aColB[i3 + 1] = pal[1][1];
        aColB[i3 + 2] = pal[1][2];
      } else {
        // Ivory-white coastal albatross / tropical tern with slate wingtips
        aColA[i3] = 0.88;
        aColA[i3 + 1] = 0.90;
        aColA[i3 + 2] = 0.92;
        aColB[i3] = 0.22;
        aColB[i3 + 1] = 0.26;
        aColB[i3 + 2] = 0.32;
      }
      idx++;
    }
  }

  const baseGeo = createFlappingBirdGeometry();
  baseGeo.setAttribute('aOrbit', new THREE.InstancedBufferAttribute(aOrbit, 4));
  baseGeo.setAttribute('aKin', new THREE.InstancedBufferAttribute(aKin, 4));
  baseGeo.setAttribute('aColA', new THREE.InstancedBufferAttribute(aColA, 3));
  baseGeo.setAttribute('aColB', new THREE.InstancedBufferAttribute(aColB, 3));

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
  };

  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aWingW;
      attribute float aPart;
      attribute vec4 aOrbit;
      attribute vec4 aKin;
      attribute vec3 aColA;
      attribute vec3 aColB;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vColor;

      void main() {
        float angSpeed = aKin.x;
        float phase = aKin.y;
        float flapFreq = aKin.z;
        float birdScale = aKin.w;
        float rad = aOrbit.w;

        float theta = phase + uTime * angSpeed;
        float ct = cos(theta);
        float st = sin(theta);

        // Smooth thermal spiral orbit + gentle vertical soaring undulation
        float ellipZ = 0.84;
        vec3 center = vec3(
          aOrbit.x + ct * rad,
          aOrbit.y + sin(theta * 2.0 + phase * 1.3) * 11.5,
          aOrbit.z + st * rad * ellipZ
        );

        // Exact analytical tangent velocity for flight alignment
        vec3 velDir = normalize(vec3(
          -st * rad * angSpeed,
          cos(theta * 2.0 + phase * 1.3) * 23.0 * angSpeed,
          ct * rad * ellipZ * angSpeed
        ));

        // Natural banking roll inward toward thermal center
        float bankAngle = sign(angSpeed) * 0.42;
        vec3 upRef = vec3(0.0, 1.0, 0.0);
        vec3 rightBase = normalize(cross(upRef, velDir));
        vec3 upBase = cross(velDir, rightBase);
        float cb = cos(bankAngle);
        float sb = sin(bankAngle);
        vec3 rightVec = rightBase * cb + upBase * sb;
        vec3 upVec = -rightBase * sb + upBase * cb;

        // Articulated gull-wing flap-and-glide cadence (alternates energetic wingbeats with thermal glides!)
        float glideCycle = smoothstep(-0.35, 0.45, sin(uTime * 0.65 + phase * 2.3));
        float flapWave = sin(uTime * flapFreq + phase * 3.1 - aWingW * 0.85);
        float wingLift = mix(0.14 * aWingW, flapWave * 0.68 * pow(aWingW, 1.25), glideCycle);

        vec3 lp = position;
        lp.y += wingLift;
        lp.x *= 1.0 - abs(wingLift) * 0.18;
        lp *= birdScale;

        vec3 wp = center + rightVec * lp.x + upVec * lp.y + velDir * lp.z;
        vec3 wn = normalize(rightVec * normal.x + upVec * normal.y + velDir * normal.z);

        vWorldPos = wp;
        vWorldNormal = wn;
        vColor = aPart > 1.5 ? aColB : mix(aColA, aColB, aPart * 0.25);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vColor;

      ${SKY_SCATTER_GLSL}
      ${LANDMARK_AERIAL_HAZE_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 viewDir = -toCam / max(distToCam, 0.001);
        float ndl = max((abs(dot(N, uSunDir)) + 0.32) / 1.32, 0.0);
        vec3 lit = vColor * (uSkyHorizon * 0.48 + uSunColor * ndl * 1.18);

        vec3 col = applyLandmarkAerialHaze(
          lit,
          vWorldPos,
          viewDir,
          distToCam,
          1.0,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uHazeDensity,
          uValleyBaseY,
          uGroundBounce,
          uDustFactor,
          uHumidity
        );
        col = min(col, vec3(0.92));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  disposables.push(baseGeo, mat);
  timeUniforms.push(uniforms);

  const mesh = new THREE.InstancedMesh(baseGeo, mat, totalBirds);
  disposables.push(mesh);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < totalBirds; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

/**
 * Smooth graceful giant manta-ray silhouette mesh for submerged Bora-Bora coral atoll shadows.
 * Local axes: +Z = forward head, ±X = sweeping pectoral wingtips.
 */
function createMantaRaySilhouetteGeometry(): THREE.BufferGeometry {
  const segX = 10;
  const segZ = 8;
  const cols = segX + 1;
  const rows = segZ + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);

  for (let iz = 0; iz < rows; iz++) {
    const v = iz / segZ; // 0 tail -> 1 nose
    const z = (v - 0.42) * 2.0; // -0.84..+1.16
    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX; // 0 left -> 1 right
      const x = (u - 0.5) * 2.6; // -1.3..+1.3
      const idx = iz * cols + ix;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  const indices = new Uint16Array(segX * segZ * 6);
  let ptr = 0;
  for (let iz = 0; iz < segZ; iz++) {
    const rA = iz * cols;
    const rB = (iz + 1) * cols;
    for (let ix = 0; ix < segX; ix++) {
      const a = rA + ix;
      const b = a + 1;
      const c = rB + ix;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Translucent giant manta-ray & whale shadows gliding smoothly ~3m beneath the glowing
 * turquoise coral atoll surface in Pelagia-54 (`open_ocean`) and Southern Gaia-79 (`grand_traverse`).
 */
function buildUnderwaterMarineLife(
  terrain: TerrainField,
  climate: ClimateConfig,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>
): THREE.InstancedMesh | null {
  if ((climate.id !== 'open_ocean' && climate.id !== 'grand_traverse') || env.waterLevel <= -900) {
    return null;
  }

  const waterY = env.waterLevel;
  const rng = makeRng((terrain.config.seed | 0) ^ 0xaa17a);

  interface MarineSpec {
    cx: number;
    cz: number;
    radX: number;
    radZ: number;
    speed: number;
    phase: number;
    scale: number;
    species: number; // 0 = giant manta ray, 1 = graceful reef whale silhouette
  }

  const specs: MarineSpec[] = [];
  const candidates: Array<[number, number, number, number, number, number]> =
    climate.id === 'open_ocean'
      ? [
          // Glowing Bora-Bora turquoise coral lagoon interior & sea-arch passes!
          [40, -340, 88, 66, 9.5, 0],
          [-25, -420, 74, 58, 10.5, 0],
          [110, -290, 66, 54, 8.8, 0],
          [-80, -260, 72, 60, 9.2, 0],
          [145, -180, 58, 48, 8.4, 0],
          [-135, -395, 64, 52, 9.6, 0],
          [15, -210, 78, 62, 10.0, 0],
          [85, -455, 68, 56, 8.6, 0],
          [-35, -125, 84, 68, 13.5, 1], // Deep channel gentle whale shadow
          [190, -75, 92, 74, 15.0, 1],  // Outer coral reef whale shadow
          [12, -310, 56, 46, 12.8, 1],  // Lagoon whale-shark silhouette
        ]
      : [
          // Gaia-79 Southern Coral Atoll Lagoon!
          [20, 390, 76, 54, 9.2, 0],
          [120, 435, 68, 52, 9.8, 0],
          [-95, 420, 72, 56, 8.8, 0],
          [210, 495, 84, 62, 13.8, 1],
          [-30, 515, 80, 58, 14.2, 1],
          [75, 360, 54, 42, 8.5, 0],
          [-165, 480, 76, 56, 9.4, 0],
          [165, 395, 58, 44, 9.0, 0],
        ];

  for (let i = 0; i < candidates.length; i++) {
    const [cx, cz, rx, rz, scale, species] = candidates[i];
    // Verify entire elliptical swim path stays strictly over water (depth >= 1.8m) so shadows NEVER cross dry rock!
    let clearWater = true;
    for (let s = 0; s < 12; s++) {
      const a = (s / 12) * Math.PI * 2;
      const px = cx + Math.cos(a) * rx;
      const pz = cz + Math.sin(a) * rz;
      if (waterY - terrain.heightAt(px, pz) < 1.8) {
        clearWater = false;
        break;
      }
    }
    if (!clearWater) continue;
    const cw = i % 2 === 0 ? 1 : -1;
    const linVel = species > 0.5 ? 5.8 + rng() * 2.4 : 7.5 + rng() * 3.2;
    specs.push({
      cx,
      cz,
      radX: rx,
      radZ: rz,
      speed: (linVel / Math.max(30, rx)) * cw,
      phase: rng() * Math.PI * 2,
      scale,
      species,
    });
  }

  if (specs.length === 0) return null;

  const count = specs.length;
  const aPath = new Float32Array(count * 4); // cx, cz, radX, radZ
  const aMeta = new Float32Array(count * 4); // angSpeed, phase, scale, species

  for (let i = 0; i < count; i++) {
    const s = specs[i];
    const i4 = i * 4;
    aPath[i4] = s.cx;
    aPath[i4 + 1] = s.cz;
    aPath[i4 + 2] = s.radX;
    aPath[i4 + 3] = s.radZ;
    aMeta[i4] = s.speed;
    aMeta[i4 + 1] = s.phase;
    aMeta[i4 + 2] = s.scale;
    aMeta[i4 + 3] = s.species;
  }

  const baseGeo = createMantaRaySilhouetteGeometry();
  baseGeo.setAttribute('aPath', new THREE.InstancedBufferAttribute(aPath, 4));
  baseGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(aMeta, 4));

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uWaterLevel: { value: waterY },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aPath;
      attribute vec4 aMeta;
      uniform float uTime;
      uniform float uWaterLevel;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vSpecies;
      varying float vPhase;

      float shallowWaveY(vec2 p) {
        float w1 = sin(6.2831853 / 122.0 * (dot(normalize(vec2(0.84, 0.54)), p) - sqrt(${oceanGravity(terrain)} * 122.0 / 6.2831853) * 1.08 * ${WAVE_TIME_GLSL}));
        float w2 = sin(6.2831853 / 74.0 * (dot(normalize(vec2(-0.42, 0.91)), p) - sqrt(${oceanGravity(terrain)} * 74.0 / 6.2831853) * 1.15 * ${WAVE_TIME_GLSL}));
        return (w1 * 0.45 + w2 * 0.30) * 0.52;
      }

      void main() {
        float speed = aMeta.x;
        float phase = aMeta.y;
        float sc = aMeta.z;
        float species = aMeta.w;

        float theta = phase + uTime * speed;
        float ct = cos(theta);
        float st = sin(theta);

        vec2 centerXZ = vec2(aPath.x + ct * aPath.z, aPath.y + st * aPath.w);
        vec2 fwdXZ = normalize(vec2(-st * aPath.z * speed, ct * aPath.w * speed));
        vec2 rightXZ = vec2(fwdXZ.y, -fwdXZ.x);

        // Hypnotic travelling sinusoidal pectoral-fin swimming undulation
        vec3 lp = position;
        float swimWave = sin(lp.z * 2.2 - uTime * (species > 0.5 ? 1.65 : 2.55) + phase);
        if (species < 0.5) {
          lp.z += swimWave * abs(lp.x) * 0.14;
        } else {
          // Graceful whale lateral fluke sweep
          lp.x += swimWave * (1.0 - smoothstep(-0.8, 0.2, lp.z)) * 0.24;
        }
        lp *= sc;

        vec2 wxz = centerXZ + rightXZ * lp.x + fwdXZ * lp.z;
        // Conform seamlessly to the lagoon wave surface while rendering Snell-refracted 3m-deep silhouette!
        float wy = uWaterLevel + shallowWaveY(wxz) + 0.16;
        vec3 wp = vec3(wxz.x, wy, wxz.y);

        vUv = uv;
        vWorldPos = wp;
        vSpecies = species;
        vPhase = phase;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vSpecies;
      varying float vPhase;

      ${SKY_SCATTER_GLSL}
      ${LANDMARK_AERIAL_HAZE_GLSL}

      ${NOISE_GLSL}

      void main() {
        // Signed coordinates: x in [-1, 1] across wingspan, z in [-1, 1] tail -> nose
        float x = abs(vUv.x - 0.5) * 2.0;
        float z = vUv.y * 2.0 - 1.0;

        float bodyMask = 0.0;
        if (vSpecies < 0.5) {
          // Iconic diamond-swept giant manta-ray pectoral silhouette + cephalic horns + slender whip tail!
          float wingSweepZ = 0.18 - x * 0.36;
          float leadEdge = 0.62 - x * 0.68;
          float trailEdge = -0.34 + pow(x, 0.72) * 0.38;
          float inWings = (1.0 - smoothstep(leadEdge - 0.06, leadEdge + 0.08, z)) * smoothstep(trailEdge - 0.08, trailEdge + 0.06, z);
          float wingSpanEnv = (1.0 - smoothstep(0.80, 0.98, x));
          // Graceful curved trailing tips
          float wingShape = inWings * wingSpanEnv * (1.0 - smoothstep(0.18, 0.62, abs(z - wingSweepZ) / max(0.32, 1.0 - x * 0.65)));
          // Slender whip tail trailing behind
          float tail = (1.0 - smoothstep(0.015, 0.055, x)) * smoothstep(-0.98, -0.78, z) * (1.0 - smoothstep(-0.36, -0.18, z));
          // Subtle cephalic lobe notch at nose
          float headNotch = (1.0 - smoothstep(0.04, 0.14, x)) * smoothstep(0.52, 0.64, z);
          bodyMask = clamp(max(wingShape * (1.0 - headNotch * 0.55), tail * 0.82), 0.0, 1.0);
        } else {
          // Graceful gliding baleen whale / whale-shark silhouette with broad pectoral flippers & crescent fluke!
          float hullW = 0.24 * (1.0 - smoothstep(0.55, 0.95, z)) * smoothstep(-0.85, 0.25, z);
          float hull = (1.0 - smoothstep(hullW - 0.03, hullW + 0.05, x));
          float flipper = (1.0 - smoothstep(0.18, 0.72, x)) * (1.0 - smoothstep(0.12, 0.28, abs(z - (0.28 - x * 0.42))));
          float fluke = (1.0 - smoothstep(0.10, 0.42, x)) * (1.0 - smoothstep(0.03, 0.14, abs(z - (-0.82 - x * 0.14))));
          bodyMask = clamp(max(hull, max(flipper * 0.82, fluke * 0.88)), 0.0, 1.0);
        }

        if (bodyMask < 0.02) discard;

        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);

        // Realistic Snell underwater visibility: crisp when banking above the lagoon, fading at grazing Fresnel!
        float lookDown = clamp(V.y, 0.0, 1.0);
        float snellVis = smoothstep(0.08, 0.44, lookDown);
        float distFade = 1.0 - smoothstep(420.0, 1050.0, distToCam);

        // Subtle dappled ocean caustic light dancing over the submerged creature's back (~3m underwater)
        float caust = pow(0.5 + 0.5 * sin(vWorldPos.x * 0.42 + uTime * 1.4 + vPhase) * cos(vWorldPos.z * 0.42 - uTime * 1.1), 2.5);
        vec3 deepShadow = mix(vec3(0.012, 0.072, 0.145), vec3(0.045, 0.22, 0.27), caust * 0.35 + (1.0 - bodyMask) * 0.25);

        vec3 col = applyLandmarkAerialHaze(
          deepShadow,
          vWorldPos,
          -V,
          distToCam,
          0.72,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uHazeDensity,
          uValleyBaseY,
          uGroundBounce,
          uDustFactor,
          uHumidity
        );

        float alpha = clamp(bodyMask * snellVis * distFade * 0.54, 0.0, 0.56);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  disposables.push(baseGeo, mat);
  timeUniforms.push(uniforms);

  const mesh = new THREE.InstancedMesh(baseGeo, mat, count);
  disposables.push(mesh);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

/**
 * Subtle drifting high-altitude wind-blown spindrift snow plumes streaming off
 * jagged alpine granite summits & ice_arch crowns in Aurelia-79 & Northern Gaia-79!
 */
function buildAlpineSpindriftPlumes(
  landmarks: ScenicLandmarkDef[],
  terrain: TerrainField,
  climate: ClimateConfig,
  env: SharedEnvUniforms,
  disposables: Array<{ dispose(): void }>,
  timeUniforms: Array<Record<string, THREE.IUniform>>
): THREE.InstancedMesh | null {
  const cid = climate.id as string;
  if (
    cid !== 'alpine_mountains' &&
    cid !== 'grand_traverse' &&
    cid !== 'polar_aurora' &&
    cid !== 'twilight_ridge'
  ) {
    return null;
  }

  const emitters: Array<{ x: number; y: number; z: number; span: number }> = [];

  // 1. Stream crisp spindrift banners directly off every ice_arch crown ridge!
  for (const lm of landmarks) {
    if (lm.kind === 'ice_arch') {
      emitters.push({
        x: lm.pos.x,
        y: lm.pos.y + lm.height * 1.12,
        z: lm.pos.z,
        span: lm.span * 0.42,
      });
    }
  }

  // 2. Auto-detect high prominent alpine granite peaks flanking the glacial cirque
  const peakCandidates: Array<{ x: number; y: number; z: number; prom: number }> = [];
  for (let z = -1050; z <= 50; z += 110) {
    for (let x = -720; x <= 720; x += 110) {
      const bw = terrain.biomeWeightsAt(x, z);
      if (bw.alpine < 0.55) continue;
      const h = terrain.heightAt(x, z);
      if (h < 205) continue;
      const avgNear =
        0.25 *
        (terrain.heightAt(x - 65, z) +
          terrain.heightAt(x + 65, z) +
          terrain.heightAt(x, z - 65) +
          terrain.heightAt(x, z + 65));
      const prom = h - avgNear;
      if (prom > 14) {
        peakCandidates.push({ x, y: h + 3, z, prom });
      }
    }
  }
  peakCandidates.sort((a, b) => b.y + b.prom * 1.5 - (a.y + a.prom * 1.5));
  const maxPeaks =
    climate.id === 'alpine_mountains' ? 10 : climate.id === 'twilight_ridge' ? 8 : 5;
  for (let i = 0; i < Math.min(maxPeaks, peakCandidates.length); i++) {
    const p = peakCandidates[i];
    emitters.push({ x: p.x, y: p.y, z: p.z, span: 24 });
  }

  if (emitters.length === 0) return null;

  const wispsPerEmitter = 8;
  const totalWisps = emitters.length * wispsPerEmitter;
  const rng = makeRng((terrain.config.seed | 0) ^ 0x591d7);

  const aOrigin = new Float32Array(totalWisps * 4); // x, y, z, scaleXZ
  const aStream = new Float32Array(totalWisps * 4); // windDistX, windLiftY, windDistZ, speed
  const aSeed = new Float32Array(totalWisps * 4);   // phase, scaleY, swirl, opacity

  // High-altitude alpine jet stream streaming WSW -> ENE off serrated peaks
  const jetX = 0.86;
  const jetZ = 0.51;

  let idx = 0;
  for (let e = 0; e < emitters.length; e++) {
    const em = emitters[e];
    for (let w = 0; w < wispsPerEmitter; w++) {
      const i4 = idx * 4;
      aOrigin[i4] = em.x + (rng() - 0.5) * em.span;
      aOrigin[i4 + 1] = em.y + (rng() - 0.35) * 8.0;
      aOrigin[i4 + 2] = em.z + (rng() - 0.5) * em.span;
      aOrigin[i4 + 3] = 18.0 + rng() * 18.0;

      const streamLen = 115.0 + rng() * 95.0;
      aStream[i4] = jetX * streamLen;
      aStream[i4 + 1] = 8.0 + rng() * 18.0;
      aStream[i4 + 2] = jetZ * streamLen;
      aStream[i4 + 3] = 0.085 + rng() * 0.055;

      aSeed[i4] = w / wispsPerEmitter + rng() * 0.1;
      aSeed[i4 + 1] = 5.5 + rng() * 6.5;
      aSeed[i4 + 2] = rng() * Math.PI * 2;
      aSeed[i4 + 3] = 0.16 + rng() * 0.14;
      idx++;
    }
  }

  const baseGeo = new THREE.SphereGeometry(1.0, 10, 7);
  baseGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 4));
  baseGeo.setAttribute('aStream', new THREE.InstancedBufferAttribute(aStream, 4));
  baseGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 4));

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uSunDir: { value: env.sunDir.clone() },
    uSunColor: { value: env.sunColor.clone() },
    uSkyZenith: { value: env.skyZenith.clone() },
    uSkyHorizon: { value: env.skyHorizon.clone() },
    uHazeColor: { value: env.hazeColor.clone() },
    uHazeDensity: { value: env.hazeDensity },
    uValleyBaseY: { value: env.valleyBaseY },
    uGroundBounce: { value: env.groundBounce.clone() },
    uDustFactor: { value: env.dustFactor },
    uHumidity: { value: env.humidity },
  };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 aOrigin;
      attribute vec4 aStream;
      attribute vec4 aSeed;
      uniform float uTime;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vEnv;
      varying float vPhase;
      varying float vOpacity;

      void main() {
        float life = fract(aSeed.x + uTime * aStream.w);
        float envAlpha = smoothstep(0.0, 0.18, life) * (1.0 - smoothstep(0.32, 1.0, life));

        float wave = sin(uTime * 1.15 + aSeed.z + life * 4.5) * 6.5 * life;
        vec3 center = vec3(
          aOrigin.x + aStream.x * life,
          aOrigin.y + aStream.y * sin(life * 2.4) + wave * 0.45,
          aOrigin.z + aStream.z * life + wave * 0.55
        );

        // Elongate snow plume along jet-stream vector into crisp wind-blown spindrift banner
        float stretch = (0.85 + life * 1.65);
        vec3 lp = vec3(
          position.x * aOrigin.w * stretch * 1.45,
          position.y * aSeed.y * (0.75 + life * 0.85),
          position.z * aOrigin.w * stretch * 0.72
        );
        // Align elongated X axis with jet stream (0.86, 0.51)
        vec3 rotP = vec3(lp.x * 0.86 - lp.z * 0.51, lp.y, lp.x * 0.51 + lp.z * 0.86);
        vec3 wp = center + rotP;

        vWorldPos = wp;
        vWorldNormal = normalize(position);
        vEnv = envAlpha;
        vPhase = aSeed.z;
        vOpacity = aSeed.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeColor;
      uniform float uHazeDensity;
      uniform float uValleyBaseY;
      uniform vec3 uGroundBounce;
      uniform float uDustFactor;
      uniform float uHumidity;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vEnv;
      varying float vPhase;
      varying float vOpacity;

      ${NOISE_GLSL}
      ${SKY_SCATTER_GLSL}
      ${LANDMARK_AERIAL_HAZE_GLSL}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 toCam = cameraPosition - vWorldPos;
        float distToCam = length(toCam);
        vec3 V = toCam / max(distToCam, 0.001);

        float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
        float wisp = 0.45 + 0.55 * fbm3Fast(vWorldPos * 0.045 + vec3(vPhase));
        float softEdge = pow(ndotv, 2.35) * smoothstep(0.14, 0.58, ndotv * wisp);
        float nearFade = smoothstep(14.0, 48.0, distToCam);
        if (softEdge * vEnv * nearFade < 0.006) discard;

        float sunLit = 0.58 + 0.42 * max(dot(N, uSunDir), 0.0);
        float silver = pow(max(dot(-V, uSunDir), 0.0), 4.0) * 0.28;
        vec3 col = mix(vec3(0.78, 0.88, 0.98), vec3(0.96, 0.98, 1.0), sunLit) * mix(vec3(0.86), uSunColor, 0.42) + uSunColor * silver;

        col = applyLandmarkAerialHaze(
          col,
          vWorldPos,
          -V,
          distToCam,
          0.65,
          uSunDir,
          uSunColor,
          uSkyZenith,
          uSkyHorizon,
          uHazeColor,
          uHazeDensity,
          uValleyBaseY,
          uGroundBounce,
          uDustFactor,
          uHumidity
        );
        col = min(col, vec3(0.92));

        float alpha = clamp(vEnv * softEdge * nearFade * vOpacity, 0.0, 0.24);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  disposables.push(baseGeo, mat);
  timeUniforms.push(uniforms);

  const mesh = new THREE.InstancedMesh(baseGeo, mat, totalWisps);
  disposables.push(mesh);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  const ident = new THREE.Matrix4();
  for (let i = 0; i < totalWisps; i++) {
    mesh.setMatrixAt(i, ident);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

// ============================================================================
// 6. Main Public Entrypoint: Build All Scenic Landmarks & Living Wildlife
// ============================================================================

export function* buildScenicLandmarksSteps(
  landmarks: ScenicLandmarkDef[],
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): Generator<string, ScenicLandmarksHandle | null, void> {
  if (landmarks.length === 0 && terrain.config.maxRelief <= 0.001) {
    return null;
  }

  const group = new THREE.Group();
  const env = createSharedEnvUniforms(climate, terrain, disposables);
  const timeUniforms: Array<Record<string, THREE.IUniform>> = [];
  const shadowUniforms: Array<Record<string, THREE.IUniform>> = [];
  const updaters: Array<(simTime: number) => void> = [];
  const cullRegistry = new DistanceCullRegistry();
  const caches = createLandmarkMaterialCaches();
  const protectedObjects = new Set<THREE.Object3D>();
  group.userData.cullRegistry = cullRegistry;

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i];
    switch (lm.kind) {
      case 'ice_arch':
      case 'karst_bridge':
      case 'sea_arch':
      case 'desert_arch':
        group.add(
          buildNaturalArchLandmark(
            lm,
            terrain,
            env,
            disposables,
            timeUniforms,
            shadowUniforms,
            cullRegistry,
            caches,
            protectedObjects
          )
        );
        yield `landmark:${i}:${lm.kind}`;
        break;
      case 'observatory_dome':
        group.add(
          buildObservatoryDomeLandmark(
            lm,
            terrain,
            env,
            disposables,
            timeUniforms,
            shadowUniforms,
            updaters,
            cullRegistry,
            caches,
            protectedObjects
          )
        );
        yield `landmark:${i}:${lm.kind}`;
        break;
      case 'ocean_rig': {
        const rigGroup = yield* buildOceanRigLandmarkSteps(
          lm,
          terrain,
          env,
          disposables,
          timeUniforms,
          shadowUniforms,
          updaters,
          cullRegistry,
          caches,
          protectedObjects,
          `landmark:${i}:ocean_rig`
        );
        group.add(rigGroup);
        break;
      }
      case 'solar_array':
        group.add(
          buildSolarArrayLandmark(
            lm,
            terrain,
            env,
            disposables,
            timeUniforms,
            shadowUniforms,
            updaters,
            cullRegistry,
            caches,
            protectedObjects
          )
        );
        yield `landmark:${i}:${lm.kind}`;
        break;
      case 'volcano_vent':
        group.add(
          buildVolcanoVentLandmark(
            lm,
            terrain,
            env,
            disposables,
            timeUniforms,
            shadowUniforms,
            caches,
            protectedObjects
          )
        );
        yield `landmark:${i}:${lm.kind}`;
        break;
    }
  }

  // Living Ambient World Wildlife & High-Altitude Atmospheric Spectacles (100% GPU-Instanced!)
  if (terrain.config.maxRelief > 0.001) {
    const birds = buildLivingBirdFlocks(landmarks, terrain, climate, env, disposables, timeUniforms);
    if (birds) group.add(birds);
    yield 'wildlife:birds';

    // Duplicate underwater marine pass disabled; livingEcosystems.ts owns the sole marine silhouette layer.
    const spindrift = buildAlpineSpindriftPlumes(landmarks, terrain, climate, env, disposables, timeUniforms);
    if (spindrift) group.add(spindrift);
    yield 'wildlife:spindrift';
  }

  if (group.children.length === 0) {
    return null;
  }

  // Collapse static landmark sub-parts across the world while preserving custom attributes,
  // animated pivots, billboard strobes, and distance-culled micro details.
  group.updateMatrixWorld(true);
  const removedGeos = new Set<THREE.BufferGeometry>();
  const removedMats = new Set<THREE.Material>();
  const removedInstanced = new Set<THREE.InstancedMesh>();

  const geoStyleBuckets = new Map<number, THREE.Mesh[]>();
  const surfCollars: THREE.Mesh[] = [];
  const icicleMeshes: THREE.Mesh[] = [];
  const vineMeshes: THREE.Mesh[] = [];
  const crownMeshes: THREE.Mesh[] = [];
  const solarMirrorInsts: THREE.InstancedMesh[] = [];
  const solarPylonInsts: THREE.InstancedMesh[] = [];

  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      const im = mesh as THREE.InstancedMesh;
      if (im.userData.isSolarMirrorInst === true && im.material === caches.solarMirrorMat) {
        solarMirrorInsts.push(im);
      } else if (im.userData.isSolarPylonInst === true) {
        solarPylonInsts.push(im);
      }
      return;
    }
    if (typeof mesh.userData.geoStyleId === 'number') {
      const styleId = mesh.userData.geoStyleId as number;
      let list = geoStyleBuckets.get(styleId);
      if (!list) {
        list = [];
        geoStyleBuckets.set(styleId, list);
      }
      list.push(mesh);
    } else if (mesh.userData.isSurfCollar === true && mesh.material === caches.surfCollarMat) {
      surfCollars.push(mesh);
    } else if (mesh.userData.isIcicleFringe === true && mesh.material === caches.icicleMat) {
      icicleMeshes.push(mesh);
    } else if (mesh.userData.isKarstVines === true && mesh.material === caches.vinesMat) {
      vineMeshes.push(mesh);
    } else if (mesh.userData.isKarstCrown === true && mesh.material === caches.crownFoliageMat) {
      crownMeshes.push(mesh);
    }
  });

  // 1. Merge macro geological meshes per styleId (preserving aPart, aArchT, aRockAO) & enable Layer-2 reflection.
  for (const [styleId, meshes] of geoStyleBuckets.entries()) {
    const mat = caches.geoMats.get(styleId);
    if (!mat) continue;
    if (meshes.length === 1) {
      if (meshes[0].userData.reflectionMacro === true) {
        enableReflectionLayer(meshes[0], false);
      }
      continue;
    }
    const clones: THREE.BufferGeometry[] = new Array(meshes.length);
    for (let i = 0; i < meshes.length; i++) {
      const cloned = meshes[i].geometry.clone();
      cloned.applyMatrix4(meshes[i].matrixWorld);
      clones[i] = cloned;
    }
    const mergedGeo = mergeGeometriesWithCustomAttrs(clones, GEO_CUSTOM_ATTRS);
    for (let i = 0; i < clones.length; i++) clones[i].dispose();
    for (let i = 0; i < meshes.length; i++) {
      const orig = meshes[i];
      removedGeos.add(orig.geometry);
      orig.parent?.remove(orig);
    }
    const mergedMesh = new THREE.Mesh(mergedGeo, mat);
    mergedMesh.castShadow = true;
    mergedMesh.receiveShadow = true;
    mergedMesh.userData.geoStyleId = styleId;
    mergedMesh.userData.reflectionMacro = true;
    enableReflectionLayer(mergedMesh, false);
    protectedObjects.add(mergedMesh);
    group.add(mergedMesh);
    disposables.push(mergedGeo);
    yield `merge:geo:${styleId}`;
  }

  // 2. Merge all ocean surf foam collars into a single draw call (preserving aDepthAtten, aCollarMeta, aCollarLocalXZ).
  if (surfCollars.length >= 2 && caches.surfCollarMat) {
    const clones: THREE.BufferGeometry[] = new Array(surfCollars.length);
    for (let i = 0; i < surfCollars.length; i++) {
      const cloned = surfCollars[i].geometry.clone();
      cloned.applyMatrix4(surfCollars[i].matrixWorld);
      clones[i] = cloned;
    }
    const mergedCollarGeo = mergeGeometriesWithCustomAttrs(clones, COLLAR_CUSTOM_ATTRS);
    for (let i = 0; i < clones.length; i++) clones[i].dispose();
    for (let i = 0; i < surfCollars.length; i++) {
      const orig = surfCollars[i];
      removedGeos.add(orig.geometry);
      orig.parent?.remove(orig);
    }
    const mergedCollarMesh = new THREE.Mesh(mergedCollarGeo, caches.surfCollarMat);
    mergedCollarMesh.renderOrder = 3;
    mergedCollarMesh.userData.isSurfCollar = true;
    protectedObjects.add(mergedCollarMesh);
    group.add(mergedCollarMesh);
    disposables.push(mergedCollarGeo);
    yield 'merge:collars';
  }

  // 2B. Merge the icicle fringe across the valley, preserving aTipFrac.
  if (caches.icicleMat && icicleMeshes.length >= 2) {
    const clones: THREE.BufferGeometry[] = [];
    for (let i = 0; i < icicleMeshes.length; i++) {
      const cloned = icicleMeshes[i].geometry.clone();
      cloned.applyMatrix4(icicleMeshes[i].matrixWorld);
      clones.push(cloned);
    }
    const mergedIceGeo = mergeGeometriesWithCustomAttrs(clones, ['aTipFrac']);
    for (let i = 0; i < clones.length; i++) clones[i].dispose();
    for (let i = 0; i < icicleMeshes.length; i++) {
      const orig = icicleMeshes[i];
      removedGeos.add(orig.geometry);
      orig.parent?.remove(orig);
    }
    const mergedIceMesh = new THREE.Mesh(mergedIceGeo, caches.icicleMat);
    mergedIceMesh.renderOrder = 2;
    protectedObjects.add(mergedIceMesh);
    group.add(mergedIceMesh);
    disposables.push(mergedIceGeo);
    yield 'merge:icicles';
  }

  // 2C. Merge karst hanging vines into 1 draw call (preserving aSway).
  if (caches.vinesMat && vineMeshes.length >= 2) {
    const clones: THREE.BufferGeometry[] = new Array(vineMeshes.length);
    for (let i = 0; i < vineMeshes.length; i++) {
      const cloned = vineMeshes[i].geometry.clone();
      cloned.applyMatrix4(vineMeshes[i].matrixWorld);
      clones[i] = cloned;
    }
    const mergedVinesGeo = mergeGeometriesWithCustomAttrs(clones, ['aSway']);
    mergedVinesGeo.boundingSphere!.radius += VINE_SWAY;
    for (let i = 0; i < clones.length; i++) clones[i].dispose();
    for (let i = 0; i < vineMeshes.length; i++) {
      const orig = vineMeshes[i];
      removedGeos.add(orig.geometry);
      orig.parent?.remove(orig);
    }
    const mergedVinesMesh = new THREE.Mesh(mergedVinesGeo, caches.vinesMat);
    protectedObjects.add(mergedVinesMesh);
    group.add(mergedVinesMesh);
    disposables.push(mergedVinesGeo);
    yield 'merge:vines';
  }

  // 2D. Merge karst crown foliage domes into 1 draw call (preserving aTint, aHFrac).
  if (caches.crownFoliageMat && crownMeshes.length >= 2) {
    const clones: THREE.BufferGeometry[] = new Array(crownMeshes.length);
    for (let i = 0; i < crownMeshes.length; i++) {
      const cloned = crownMeshes[i].geometry.clone();
      cloned.applyMatrix4(crownMeshes[i].matrixWorld);
      clones[i] = cloned;
    }
    const mergedCrownGeo = mergeGeometriesWithCustomAttrs(clones, ['aTint', 'aHFrac']);
    mergedCrownGeo.boundingSphere!.radius += CROWN_SWAY;
    for (let i = 0; i < clones.length; i++) clones[i].dispose();
    for (let i = 0; i < crownMeshes.length; i++) {
      const orig = crownMeshes[i];
      removedGeos.add(orig.geometry);
      orig.parent?.remove(orig);
    }
    const mergedCrownMesh = new THREE.Mesh(mergedCrownGeo, caches.crownFoliageMat);
    mergedCrownMesh.castShadow = true;
    mergedCrownMesh.receiveShadow = true;
    protectedObjects.add(mergedCrownMesh);
    group.add(mergedCrownMesh);
    disposables.push(mergedCrownGeo);
    yield 'merge:crowns';
  }

  // 2E. Collapse multiple solar_array mirror/pylon InstancedMeshes into 1 InstancedMesh each.
  const mergeInstGroup = (insts: THREE.InstancedMesh[], castShadow: boolean, receiveShadow: boolean) => {
    if (insts.length < 2) return;
    let total = 0;
    for (let i = 0; i < insts.length; i++) total += insts[i].count;
    const mergedInst = new THREE.InstancedMesh(insts[0].geometry, insts[0].material, total);
    mergedInst.castShadow = castShadow;
    mergedInst.receiveShadow = receiveShadow;
    const localM = new THREE.Matrix4();
    const worldM = new THREE.Matrix4();
    let cursor = 0;
    for (let i = 0; i < insts.length; i++) {
      const im = insts[i];
      for (let k = 0; k < im.count; k++) {
        im.getMatrixAt(k, localM);
        worldM.multiplyMatrices(im.matrixWorld, localM);
        mergedInst.setMatrixAt(cursor++, worldM);
      }
      removedInstanced.add(im);
      im.parent?.remove(im);
    }
    mergedInst.instanceMatrix.needsUpdate = true;
    protectedObjects.add(mergedInst);
    group.add(mergedInst);
    disposables.push(mergedInst);
  };
  if (solarMirrorInsts.length >= 2) {
    mergeInstGroup(solarMirrorInsts, true, true);
    yield 'merge:solar_mirrors';
  }
  if (solarPylonInsts.length >= 2) {
    mergeInstGroup(solarPylonInsts, false, true);
    yield 'merge:solar_pylons';
  }

  // 2F. Collapse all long-range aviation strobes / beacon flares into 1 InstancedMesh draw call.
  const strobes = caches.strobeEntries;
  if (strobes.length >= 2) {
    const strobeCount = strobes.length;
    const strobeGeo = new THREE.PlaneGeometry(1, 1);
    const centerArr = new Float32Array(strobeCount * 3);
    const colorArr = new Float32Array(strobeCount * 3);
    const intensityArr = new Float32Array(strobeCount);
    const paramsArr = new Float32Array(strobeCount * 3);
    const wpScratch = new THREE.Vector3();

    for (let i = 0; i < strobeCount; i++) {
      const s = strobes[i];
      s.mesh.getWorldPosition(wpScratch);
      centerArr[i * 3] = wpScratch.x;
      centerArr[i * 3 + 1] = wpScratch.y;
      centerArr[i * 3 + 2] = wpScratch.z;
      colorArr[i * 3] = s.colorValue.r;
      colorArr[i * 3 + 1] = s.colorValue.g;
      colorArr[i * 3 + 2] = s.colorValue.b;
      intensityArr[i] = s.intensity.value;
      paramsArr[i * 3] = s.baseRadius;
      paramsArr[i * 3 + 1] = s.maxRadius;
      paramsArr[i * 3 + 2] = s.maxDist;
    }

    const colorAttr = new THREE.InstancedBufferAttribute(colorArr, 3);
    const intensityAttr = new THREE.InstancedBufferAttribute(intensityArr, 1);
    strobeGeo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(centerArr, 3));
    strobeGeo.setAttribute('aGlowColor', colorAttr);
    strobeGeo.setAttribute('aIntensity', intensityAttr);
    strobeGeo.setAttribute('aParams', new THREE.InstancedBufferAttribute(paramsArr, 3));

    const strobeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      vertexShader: /* glsl */ `
        attribute vec3 aCenter;
        attribute vec3 aGlowColor;
        attribute float aIntensity;
        attribute vec3 aParams;
        varying vec2 vUv;
        varying float vDist;
        varying vec3 vGlowColor;
        varying float vIntensity;
        void main() {
          vUv = uv * 2.0 - 1.0;
          vGlowColor = aGlowColor;
          vIntensity = aIntensity;
          float dist = length(cameraPosition - aCenter);
          vDist = dist;
          if (dist > aParams.z) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          float radius = clamp(aParams.x + dist * 0.0115, aParams.x, aParams.y);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 wp = aCenter + (right * position.x + up * position.y) * radius * 2.0;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vDist;
        varying vec3 vGlowColor;
        varying float vIntensity;
        void main() {
          float r = length(vUv);
          if (r > 1.0) discard;
          float core = exp(-r * r * 26.0);
          float halo = exp(-r * 3.8) * 0.56;
          float crossH = exp(-abs(vUv.y) * 28.0) * exp(-abs(vUv.x) * 2.8) * 0.44;
          float crossV = exp(-abs(vUv.x) * 28.0) * exp(-abs(vUv.y) * 2.8) * 0.34;
          float farFade = 1.0 - smoothstep(4600.0, 6800.0, vDist);
          float nearCalm = mix(0.65, 1.0, smoothstep(80.0, 480.0, vDist));
          float lum = (core * 1.45 + halo + crossH + crossV) * vIntensity * farFade * nearCalm;
          if (lum < 0.004) discard;
          vec3 col = mix(vGlowColor, vec3(1.0, 0.96, 0.92), core * 0.62);
          gl_FragColor = vec4(col * lum, clamp(lum, 0.0, 1.0));
        }
      `,
    });

    const strobeInst = new THREE.InstancedMesh(strobeGeo, strobeMat, strobeCount);
    strobeInst.frustumCulled = false;
    strobeInst.renderOrder = 6;
    const ident = new THREE.Matrix4();
    for (let i = 0; i < strobeCount; i++) {
      strobeInst.setMatrixAt(i, ident);
      const orig = strobes[i].mesh;
      removedGeos.add(orig.geometry);
      removedMats.add(orig.material as THREE.Material);
      orig.parent?.remove(orig);
    }
    strobeInst.instanceMatrix.needsUpdate = true;
    protectedObjects.add(strobeInst);
    group.add(strobeInst);
    disposables.push(strobeGeo, strobeMat, strobeInst);

    updaters.push(() => {
      let dirty = false;
      for (let i = 0; i < strobeCount; i++) {
        const s = strobes[i];
        const ni = s.intensity.value;
        if (intensityArr[i] !== ni) {
          intensityArr[i] = ni;
          dirty = true;
        }
        const b3 = i * 3;
        if (
          colorArr[b3] !== s.colorValue.r ||
          colorArr[b3 + 1] !== s.colorValue.g ||
          colorArr[b3 + 2] !== s.colorValue.b
        ) {
          colorArr[b3] = s.colorValue.r;
          colorArr[b3 + 1] = s.colorValue.g;
          colorArr[b3 + 2] = s.colorValue.b;
          colorAttr.needsUpdate = true;
        }
      }
      if (dirty) intensityAttr.needsUpdate = true;
    });
    yield 'merge:strobes';
  }

  // 3. Batch remaining standard static architectural meshes via shared batchStaticSubtree.
  const preBatchGeos = new Set<THREE.BufferGeometry>();
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && !(mesh as THREE.InstancedMesh).isInstancedMesh && mesh.geometry) {
      preBatchGeos.add(mesh.geometry);
    }
  });
  batchStaticSubtree(group, {
    protectedObjects,
    preserveVertexColors: true,
    disposableGeometries: disposables,
  });
  const liveAfterStaticBatch = new Set<THREE.BufferGeometry>();
  group.traverse((obj) => {
    const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
    if (geo) liveAfterStaticBatch.add(geo);
  });
  let staticPruneWrite = 0;
  for (let i = 0; i < disposables.length; i++) {
    const item = disposables[i];
    const isReplacedPreBatchGeo =
      item instanceof THREE.BufferGeometry &&
      preBatchGeos.has(item) &&
      !liveAfterStaticBatch.has(item);
    if (!isReplacedPreBatchGeo) {
      disposables[staticPruneWrite++] = item;
    }
  }
  disposables.length = staticPruneWrite;
  yield 'merge:static_subtree';

  // 3B. Collapse static FrontSide architectural PBR meshes across materials into <= 3 attribute-packed draw calls
  //     (preserving exact color, roughness, metalness, emissive, weatherMode, shadows, planar clipping, and Layer-2 reflection).
  const archMatSet = new Set<THREE.ShaderMaterial>(caches.archMats.values());
  const isInsideProtected = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== group) {
      if (protectedObjects.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };
  const archBuckets: Array<{ castShadow: boolean; refl: boolean; meshes: THREE.Mesh[] }> = [
    { castShadow: true, refl: true, meshes: [] },
    { castShadow: true, refl: false, meshes: [] },
    { castShadow: false, refl: false, meshes: [] },
  ];
  group.updateMatrixWorld(true);
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
    if (isInsideProtected(mesh)) return;
    const mat = mesh.material as THREE.ShaderMaterial;
    if (!archMatSet.has(mat) || mat.side !== THREE.FrontSide) return;
    if (mesh.castShadow) {
      archBuckets[caches.reflectionMacroMats.has(mat) ? 0 : 1].meshes.push(mesh);
    } else {
      archBuckets[2].meshes.push(mesh);
    }
  });
  let batchedArchMat: THREE.ShaderMaterial | null = null;
  for (let b = 0; b < archBuckets.length; b++) {
    const bucket = archBuckets[b];
    if (bucket.meshes.length < 2) continue;
    if (!batchedArchMat) {
      const sampleMat = bucket.meshes[0].material as THREE.ShaderMaterial;
      const srcU = sampleMat.uniforms;
      const clonedUniforms: Record<string, THREE.IUniform> = {};
      for (const key of Object.keys(srcU)) {
        if (
          key === 'uBaseColor' ||
          key === 'uRoughness' ||
          key === 'uMetalness' ||
          key === 'uEmissive' ||
          key === 'uWeatherMode'
        ) {
          continue;
        }
        const val = srcU[key].value;
        clonedUniforms[key] = {
          value: val && typeof val.clone === 'function' ? val.clone() : val,
        };
      }
      const vert = sampleMat.vertexShader
        .replace(
          'varying vec3 vWorldNormal;',
          `attribute vec3 aArchColor;
      attribute vec3 aArchPbr;
      attribute vec3 aArchEmissive;
      varying vec3 vWorldNormal;
      varying vec3 vArchColor;
      varying vec3 vArchPbr;
      varying vec3 vArchEmissive;`
        )
        .replace(
          'vWorldNormal = normalize(worldNormMat * localNorm);',
          `vWorldNormal = normalize(worldNormMat * localNorm);
        vArchColor = aArchColor;
        vArchPbr = aArchPbr;
        vArchEmissive = aArchEmissive;`
        );
      const frag = sampleMat.fragmentShader
        .replace(/\buniform vec3 uBaseColor;\s*/, '')
        .replace(/\buniform float uRoughness;\s*/, '')
        .replace(/\buniform float uMetalness;\s*/, '')
        .replace(/\buniform vec3 uEmissive;\s*/, '')
        .replace(/\buniform float uWeatherMode;\s*/, '')
        .replace(
          'varying vec3 vWorldNormal;',
          `varying vec3 vWorldNormal;
      varying vec3 vArchColor;
      varying vec3 vArchPbr;
      varying vec3 vArchEmissive;`
        )
        .replace(/\buBaseColor\b/g, 'vArchColor')
        .replace(/\buRoughness\b/g, 'vArchPbr.x')
        .replace(/\buMetalness\b/g, 'vArchPbr.y')
        .replace(/\buWeatherMode\b/g, 'vArchPbr.z')
        .replace(/\buEmissive\b/g, 'vArchEmissive');
      batchedArchMat = new THREE.ShaderMaterial({
        fog: false,
        side: THREE.FrontSide,
        uniforms: clonedUniforms,
        vertexShader: vert,
        fragmentShader: frag,
      });
      disposables.push(batchedArchMat);
      timeUniforms.push(clonedUniforms);
      shadowUniforms.push(clonedUniforms);
      caches.planarClipUniforms.push(clonedUniforms);
    }
    const clones: THREE.BufferGeometry[] = new Array(bucket.meshes.length);
    for (let i = 0; i < bucket.meshes.length; i++) {
      const m = bucket.meshes[i];
      const u = (m.material as THREE.ShaderMaterial).uniforms;
      const baseC = u.uBaseColor.value as THREE.Color;
      const rough = Number(u.uRoughness.value);
      const metal = Number(u.uMetalness.value);
      const weather = Number(u.uWeatherMode.value);
      const emisC = u.uEmissive.value as THREE.Color;
      const cloned = m.geometry.clone();
      cloned.applyMatrix4(m.matrixWorld);
      const pCount = cloned.getAttribute('position').count;
      const colArr = new Float32Array(pCount * 3);
      const pbrArr = new Float32Array(pCount * 3);
      const emArr = new Float32Array(pCount * 3);
      for (let v = 0; v < pCount; v++) {
        const v3 = v * 3;
        colArr[v3] = baseC.r;
        colArr[v3 + 1] = baseC.g;
        colArr[v3 + 2] = baseC.b;
        pbrArr[v3] = rough;
        pbrArr[v3 + 1] = metal;
        pbrArr[v3 + 2] = weather;
        emArr[v3] = emisC.r;
        emArr[v3 + 1] = emisC.g;
        emArr[v3 + 2] = emisC.b;
      }
      cloned.setAttribute('aArchColor', new THREE.BufferAttribute(colArr, 3));
      cloned.setAttribute('aArchPbr', new THREE.BufferAttribute(pbrArr, 3));
      cloned.setAttribute('aArchEmissive', new THREE.BufferAttribute(emArr, 3));
      clones[i] = cloned;
    }
    const mergedArchGeo = mergeGeometriesWithCustomAttrs(clones, [
      'aArchColor',
      'aArchPbr',
      'aArchEmissive',
    ]);
    for (let i = 0; i < clones.length; i++) clones[i].dispose();
    for (let i = 0; i < bucket.meshes.length; i++) {
      const orig = bucket.meshes[i];
      removedGeos.add(orig.geometry);
      orig.parent?.remove(orig);
    }
    const mergedArchMesh = new THREE.Mesh(mergedArchGeo, batchedArchMat);
    mergedArchMesh.castShadow = bucket.castShadow;
    mergedArchMesh.receiveShadow = true;
    if (bucket.refl) {
      enableReflectionLayer(mergedArchMesh, false);
    }
    protectedObjects.add(mergedArchMesh);
    group.add(mergedArchMesh);
    disposables.push(mergedArchGeo);
    yield `merge:arch:${b}`;
  }

  // Dispose custom-merged originals and prune all replaced geometries/materials/instanced meshes from disposables (zero double-dispose).
  const stillReferenced = new Set<THREE.BufferGeometry>();
  group.traverse((obj) => {
    const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
    if (geo) stillReferenced.add(geo);
  });
  for (const geo of removedGeos) {
    if (!stillReferenced.has(geo)) {
      geo.dispose();
    }
  }
  for (const mat of removedMats) {
    mat.dispose();
  }
  for (const im of removedInstanced) {
    im.dispose();
  }
  let writeIdx = 0;
  for (let i = 0; i < disposables.length; i++) {
    const item = disposables[i];
    const isReplacedGeo =
      item instanceof THREE.BufferGeometry &&
      (removedGeos.has(item) || preBatchGeos.has(item)) &&
      !stillReferenced.has(item);
    const isReplacedMat = item instanceof THREE.Material && removedMats.has(item);
    const isReplacedInst = item instanceof THREE.InstancedMesh && removedInstanced.has(item);
    if (!isReplacedGeo && !isReplacedMat && !isReplacedInst) {
      disposables[writeIdx++] = item;
    }
  }
  disposables.length = writeIdx;

  // 4. Enable Layer-2 planar water reflection on static macro architectural silhouettes (skipping rotating pivots/strobes/micro details).
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
    if (!mesh.castShadow) return;
    if (mesh.parent && protectedObjects.has(mesh.parent)) return;
    if (caches.reflectionMacroMats.has(mesh.material as THREE.Material)) {
      enableReflectionLayer(mesh, false);
    }
  });

  return {
    group,
    update(simTime: number, playerPos: THREE.Vector3): void {
      for (let i = 0; i < timeUniforms.length; i++) {
        timeUniforms[i].uTime.value = simTime;
      }
      for (let i = 0; i < updaters.length; i++) {
        updaters[i](simTime);
      }
      if (playerPos) {
        cullRegistry.update(playerPos.x, playerPos.y, playerPos.z);
      }
    },
    setSunShadow(
      shadowMap: THREE.Texture | null,
      shadowMatrix: THREE.Matrix4,
      enabled: boolean
    ): void {
      const resolvedTex = shadowMap ?? env.fallbackShadowTex;
      const enabledFlag = enabled && shadowMap !== null ? 1.0 : 0.0;
      for (let i = 0; i < shadowUniforms.length; i++) {
        const u = shadowUniforms[i];
        u.uSunShadowMap.value = resolvedTex;
        (u.uSunShadowMatrix.value as THREE.Matrix4).copy(shadowMatrix);
        u.uHasSunShadow.value = enabledFlag;
      }
    },
    setShadowTapCount(count: number): void {
      const clamped = Number.isFinite(count) ? clamp(Math.round(count), 1, 9) : 9;
      for (let i = 0; i < shadowUniforms.length; i++) {
        const u = shadowUniforms[i];
        if (u.uShadowTapCount) {
          u.uShadowTapCount.value = clamped;
        }
      }
    },
    setPlanarClipPass(enabled: boolean, clipY: number): void {
      const flag = enabled ? 1.0 : 0.0;
      const validY = Number.isFinite(clipY);
      const list = caches.planarClipUniforms;
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (u.uIsPlanarPass) {
          u.uIsPlanarPass.value = flag;
        }
        if (validY && u.uWaterClipY) {
          u.uWaterClipY.value = clipY;
        }
      }
    },
  };
}

export function buildScenicLandmarksAndLife(
  landmarks: ScenicLandmarkDef[],
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): ScenicLandmarksHandle | null {
  const gen = buildScenicLandmarksSteps(landmarks, terrain, climate, disposables);
  while (true) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}
