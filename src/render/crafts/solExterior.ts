import * as THREE from 'three';
import { getCockpitPbrMaps, type CockpitPbrLibrary } from '../../cockpit/pbrTextures';
import { batchStaticSubtree } from '../../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../../sim/craftSpecs';
import { clamp, lerp } from '../../sim/math';
import { bakeVertexCreviceAO } from '../ambientOcclusion';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  applyCraftWeathering,
  createCraftWeatheringUniforms,
  type CraftWeatheringUniforms,
} from './craftWeathering';

/** Hard drawable budget enforced for the Sol Drifter hero exterior. */
export const SOL_EXTERIOR_MAX_DRAWABLES = 32;
/** Minimum shadow-casting meshes for grounded landing & walk-around silhouettes. */
export const SOL_EXTERIOR_MIN_SHADOW_CASTERS = 2;
/** Maximum shadow-casting meshes allowed under the craft shadow budget. */
export const SOL_EXTERIOR_MAX_SHADOW_CASTERS = 6;
/** Shared WebGL2 program cache key reused from `./craftWeathering`. */
export const SOL_EXTERIOR_CACHE_KEY = CRAFT_WEATHERING_CACHE_KEY;

// --- Shared craft-local kinematics (nose -Z, tail +Z, dorsal +Y, resting skids y = 0) ---
const CANOPY_HINGE_Y = 1.46;
const CANOPY_HINGE_Z = -0.02;
const CANOPY_MAX_OPEN_RAD = (52 * Math.PI) / 180;

const STRUT_BASE_X = 0.54;
const STRUT_BASE_Y = 1.36;
const STRUT_BASE_Z = -0.34;
const STRUT_TOP_LOCAL_Y = 0.02;
const STRUT_TOP_LOCAL_Z = -0.82;

const HATCH_HINGE_X = -0.88;
const HATCH_HINGE_Y = 1.18;
const HATCH_HINGE_Z = -1.18;
const HATCH_MAX_OPEN_RAD = 1.85;

const NOSE_GEAR_PIVOT_Y = 0.72;
const NOSE_GEAR_PIVOT_Z = -2.75;
const NOSE_FOOT_DEPLOY_Y = -0.7; // Ski bottom (-0.02) -> exact world y = 0.000
const MAIN_GEAR_PIVOT_X = 1.48;
const MAIN_GEAR_PIVOT_Y = 0.88;
const MAIN_GEAR_PIVOT_Z = 0.68;
const MAIN_FOOT_DEPLOY_Y = -0.82; // Rub-sole bottom (-0.06) -> exact world y = 0.000
const SKID_MAX_TILT_RAD = 0.28;
const SKID_MAX_OLEO_OFFSET = 0.16;

const WING_ROOT_X = 0.92;
const WING_ROOT_Y = 0.96;
const WING_DIHEDRAL_RAD = 0.058;
const WING_TE_SWEEP_RAD = Math.atan2(0.66, 4.08);
const MAX_ELEVON_RAD = 0.42;
const MAX_RUDDER_RAD = 0.4;
const MAX_RUDDER_TAB_RAD = 0.22;
const MAX_NOZZLE_GIMBAL_RAD = 0.21;

// Disciplined PBR caps matching Laminar 79's bloom threshold (~0.94)
const MIN_ROUGHNESS = 0.42;
const MAX_EMISSIVE = 0.84;

export interface SolExteriorOptions {
  /** Shared weathering uniform block; a fresh clean block is created when omitted. */
  weatheringUniforms?: CraftWeatheringUniforms;
  /** Optional override for procedural PBR maps (auto-probed in browser when omitted). */
  pbrMaps?: CockpitPbrLibrary | null;
  /** Build detail level: `'hero'` (default, full interior/gear/hatch) or `'rival'` (~16 dc, no shadows). */
  lod?: 'hero' | 'rival';
}

export interface SolExteriorNodes {
  readonly canopyPivot: THREE.Group;
  readonly canopyStrutPair: THREE.Mesh;
  readonly hatchPivot: THREE.Group;
  readonly noseGearPivot: THREE.Group;
  readonly noseSkidFootPivot: THREE.Group;
  readonly portSkidPivot: THREE.Group;
  readonly portSkidFootPivot: THREE.Group;
  readonly stbdSkidPivot: THREE.Group;
  readonly stbdSkidFootPivot: THREE.Group;
  readonly portElevonPivot: THREE.Group;
  readonly stbdElevonPivot: THREE.Group;
  readonly rudderPivot: THREE.Group;
  readonly rudderTabPivot: THREE.Group;
  readonly nozzleGimbalPivot: THREE.Group;
}

export interface SolExteriorRig {
  readonly group: THREE.Group;
  readonly weatheringUniforms: CraftWeatheringUniforms;
  readonly nodes: SolExteriorNodes;
  setGearDeploy(deploy: number, groundPitchRad?: number, groundRollRad?: number): void;
  setTerrainConform(
    groundPitchRad: number,
    groundRollRad: number,
    portOffsetY?: number,
    stbdOffsetY?: number,
    noseOffsetY?: number
  ): void;
  setHatchOpen(open: number): void;
  setControlSurfaces(pitch: number, roll: number, yaw: number): void;
  update(dt: number, simTime?: number, throttle?: number): void;
  getDrawableCount(): number;
  getShadowCasterCount(): number;
  dispose(): void;
}

interface LoftStation {
  z: number;
  pts: ReadonlyArray<readonly [number, number]>;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  const span = Math.max(hi - lo, 1e-6);
  const t = clamp((x - lo) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

function getSafePbrMaps(): CockpitPbrLibrary | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const probe = document.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d')) {
    return null;
  }
  return getCockpitPbrMaps();
}

interface SolMaterialTextures {
  albedoTex: THREE.DataTexture;
  roughnessTex: THREE.DataTexture;
  normalTex: THREE.DataTexture;
}

interface SolPanelTextureSet {
  aluminum: SolMaterialTextures;
  walnut: SolMaterialTextures;
}

let cachedSolTexSet: SolPanelTextureSet | null = null;
let solTexRefCount = 0;

function hash2i(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0;
  n = ((n ^ (n >> 13)) * 1274126177) | 0;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function configureSolDataTexture(
  tex: THREE.DataTexture,
  isColor: boolean,
  repeatX: number,
  repeatY: number
): THREE.DataTexture {
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.repeat.set(repeatX, repeatY);
  tex.needsUpdate = true;
  return tex;
}

function bakeNormalData(heights: Float32Array, size: number, strength: number): Uint8Array {
  const normalData = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const yUp = (y + size - 1) % size;
    const yDn = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xLt = (x + size - 1) % size;
      const xRt = (x + 1) % size;
      const nx = (heights[y * size + xLt] - heights[y * size + xRt]) * strength;
      const ny = (heights[yUp * size + x] - heights[yDn * size + x]) * strength;
      const invLen = 1 / Math.hypot(nx, ny, 1.0);
      const idx = (y * size + x) * 4;
      normalData[idx] = clamp(Math.round((nx * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx + 1] = clamp(Math.round((ny * invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx + 2] = clamp(Math.round((invLen * 0.5 + 0.5) * 255), 0, 255);
      normalData[idx + 3] = 255;
    }
  }
  return normalData;
}

/** DOM-free 256×256 brushed aerospace aluminum panel maps calibrated for scalar roughness = 1.0. */
function createSolAluminumTextures(): SolMaterialTextures {
  const size = 256;
  const cell = 64;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const py = y % cell;
    const tileY = (y / cell) | 0;
    for (let x = 0; x < size; x++) {
      const px = x % cell;
      const tileX = (x / cell) | 0;
      const pIdx = y * size + x;
      const idx = pIdx * 4;

      const panelHash = hash2i(tileX + 17, tileY + 31);
      const brush =
        Math.sin((y * 1.15 + panelHash * 6.283) + Math.sin((x / size) * Math.PI * 4) * 0.35) * 0.5 + 0.5;
      const micro = (hash2i(x, y) - 0.5) * 0.04;
      const onSeam = px === 0 || py === 0;
      const onBevel = px === 1 || py === 1;
      const edgeDistX = Math.min(px, cell - px);
      const edgeDistY = Math.min(py, cell - py);
      const isRivet =
        (edgeDistX === 4 && py % 16 === 8) || (edgeDistY === 4 && px % 16 === 8);

      let lum = 0.90 + (panelHash - 0.5) * 0.06 + (brush - 0.5) * 0.06 + micro;
      let rough = 0.45 + (panelHash - 0.5) * 0.04 + (1 - brush) * 0.06;
      let h = 0.58 + (panelHash - 0.5) * 0.05 + (brush - 0.5) * 0.05 + micro * 0.25;

      if (onSeam) {
        lum = 0.48;
        rough = 0.64;
        h = 0.10;
      } else if (onBevel) {
        lum = Math.min(1.0, lum + 0.06);
        rough = 0.42;
        h = 0.74;
      } else if (isRivet) {
        lum = 0.68;
        rough = 0.56;
        h = 0.26;
      }

      heights[pIdx] = h;
      albedoData[idx] = clamp(Math.round(lum * 246), 0, 255);
      albedoData[idx + 1] = clamp(Math.round(lum * 250), 0, 255);
      albedoData[idx + 2] = clamp(Math.round(lum * 255), 0, 255);
      albedoData[idx + 3] = 255;

      const rg = clamp(Math.round(clamp(rough, MIN_ROUGHNESS, 1.0) * 255), 0, 255);
      roughData[idx] = rg;
      roughData[idx + 1] = rg;
      roughData[idx + 2] = rg;
      roughData[idx + 3] = 255;
    }
  }

  const normalData = bakeNormalData(heights, size, 2.6);
  return {
    albedoTex: configureSolDataTexture(new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat), true, 2, 2),
    roughnessTex: configureSolDataTexture(new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat), false, 2, 2),
    normalTex: configureSolDataTexture(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat), false, 2, 2),
  };
}

/** DOM-free 256×256 oiled walnut veneer grain maps calibrated for scalar roughness = 1.0. */
function createSolWalnutTextures(): SolMaterialTextures {
  const size = 256;
  const twoPi = Math.PI * 2;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const onPlankSeam = y % 64 === 0;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const pIdx = y * size + x;
      const idx = pIdx * 4;

      const warp = Math.sin(u * twoPi * 2.0) * 0.14 + Math.cos(u * twoPi * 5.0 + v * twoPi) * 0.04;
      const ring = Math.sin((v * 10.0 + warp) * twoPi) * 0.5 + 0.5;
      const fiber = Math.sin(v * twoPi * 36.0 + u * twoPi * 3.0) * 0.5 + 0.5;
      const micro = (hash2i(x + 9, y + 43) - 0.5) * 0.03;

      let lum = 0.78 + ring * 0.16 + (fiber - 0.5) * 0.07 + micro;
      let rough = 0.46 + (1 - ring) * 0.10 + (1 - fiber) * 0.06;
      let h = 0.54 + ring * 0.14 + (fiber - 0.5) * 0.08 + micro * 0.2;

      if (onPlankSeam) {
        lum = 0.52;
        rough = 0.66;
        h = 0.16;
      }

      heights[pIdx] = h;
      albedoData[idx] = clamp(Math.round(lum * 255), 0, 255);
      albedoData[idx + 1] = clamp(Math.round(lum * 234), 0, 255);
      albedoData[idx + 2] = clamp(Math.round(lum * 204), 0, 255);
      albedoData[idx + 3] = 255;

      const rg = clamp(Math.round(clamp(rough, MIN_ROUGHNESS, 1.0) * 255), 0, 255);
      roughData[idx] = rg;
      roughData[idx + 1] = rg;
      roughData[idx + 2] = rg;
      roughData[idx + 3] = 255;
    }
  }

  const normalData = bakeNormalData(heights, size, 2.2);
  return {
    albedoTex: configureSolDataTexture(new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat), true, 2, 2),
    roughnessTex: configureSolDataTexture(new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat), false, 2, 2),
    normalTex: configureSolDataTexture(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat), false, 2, 2),
  };
}

function acquireSolPanelTextures(): SolPanelTextureSet {
  if (!cachedSolTexSet) {
    cachedSolTexSet = {
      aluminum: createSolAluminumTextures(),
      walnut: createSolWalnutTextures(),
    };
  }
  solTexRefCount++;
  return cachedSolTexSet;
}

function releaseSolPanelTextures(): void {
  if (solTexRefCount <= 0) return;
  solTexRefCount--;
  if (solTexRefCount === 0 && cachedSolTexSet) {
    cachedSolTexSet.aluminum.albedoTex.dispose();
    cachedSolTexSet.aluminum.roughnessTex.dispose();
    cachedSolTexSet.aluminum.normalTex.dispose();
    cachedSolTexSet.walnut.albedoTex.dispose();
    cachedSolTexSet.walnut.roughnessTex.dispose();
    cachedSolTexSet.walnut.normalTex.dispose();
    cachedSolTexSet = null;
  }
}

/** Smooth 20-point closed cross-section ring wound CCW looking toward -Z so loft normals face outward. */
function chinedFuseRing(
  halfW: number,
  bellyY: number,
  chineY: number,
  deckY: number,
  shoulderFrac: number,
  chineFrac: number
): ReadonlyArray<readonly [number, number]> {
  const wChine = halfW * chineFrac;
  const wShoulder = halfW * shoulderFrac;
  const upperH = deckY - chineY;
  const lowerH = chineY - bellyY;
  // Right half from belly (0, bellyY) -> chine -> deck (0, deckY)
  const rightHalf: Array<readonly [number, number]> = [
    [0, bellyY],
    [wChine * 0.28, bellyY + lowerH * 0.04],
    [wChine * 0.54, bellyY + lowerH * 0.16],
    [wChine * 0.78, bellyY + lowerH * 0.39],
    [wChine * 0.94, bellyY + lowerH * 0.70],
    [wChine, chineY],
    [lerp(wChine, wShoulder, 0.34), chineY + upperH * 0.25],
    [lerp(wChine, wShoulder, 0.72), chineY + upperH * 0.52],
    [wShoulder, chineY + upperH * 0.72],
    [wShoulder * 0.52, chineY + upperH * 0.92],
  ];
  const ring: Array<readonly [number, number]> = [...rightHalf, [0, deckY]];
  for (let i = rightHalf.length - 1; i >= 1; i--) {
    ring.push([-rightHalf[i][0], rightHalf[i][1]]);
  }
  return ring;
}

/** Open-top cockpit cheek trough with curved outer cheeks leaving pilot bay exposed when canopy opens. */
function cockpitOuterRing(
  halfW: number,
  bellyY: number,
  chineY: number,
  sillY: number,
  innerFrac: number
): ReadonlyArray<readonly [number, number]> {
  const wInner = halfW * innerFrac;
  const lowerH = chineY - bellyY;
  const upperH = sillY - chineY;
  const yFloor = bellyY + 0.14;
  return [
    [-wInner, sillY - 0.04],
    [-halfW, sillY],
    [-halfW * 1.03, chineY + upperH * 0.52],
    [-halfW * 1.04, chineY],
    [-halfW * 0.92, bellyY + lowerH * 0.62],
    [-halfW * 0.66, bellyY + lowerH * 0.24],
    [-halfW * 0.32, bellyY + lowerH * 0.05],
    [0, bellyY],
    [halfW * 0.32, bellyY + lowerH * 0.05],
    [halfW * 0.66, bellyY + lowerH * 0.24],
    [halfW * 0.92, bellyY + lowerH * 0.62],
    [halfW * 1.04, chineY],
    [halfW * 1.03, chineY + upperH * 0.52],
    [halfW, sillY],
    [wInner, sillY - 0.04],
    [wInner * 0.88, yFloor],
    [-wInner * 0.88, yFloor],
  ];
}

function interpolateStations(stations: readonly LoftStation[], subdiv = 2): LoftStation[] {
  if (subdiv <= 1 || stations.length < 2) return [...stations];
  const out: LoftStation[] = [];
  for (let s = 0; s < stations.length - 1; s++) {
    const a = stations[s];
    const b = stations[s + 1];
    for (let k = 0; k < subdiv; k++) {
      const t = k / subdiv;
      out.push({
        z: lerp(a.z, b.z, t),
        pts: a.pts.map((p, i) => [lerp(p[0], b.pts[i][0], t), lerp(p[1], b.pts[i][1], t)] as const),
      });
    }
  }
  out.push(stations[stations.length - 1]);
  return out;
}

/** Build a chamfered box with exact outer dimensions `(w, h, d)` centered at origin. */
function createChamferedBoxGeo(
  w: number,
  h: number,
  d: number,
  bevel: number,
  bevelSegments = 2
): THREE.BufferGeometry {
  const b = Math.min(bevel, w * 0.42, h * 0.42, d * 0.42);
  const hw = Math.max(0.001, w * 0.5 - b);
  const hh = Math.max(0.001, h * 0.5 - b);
  const id = Math.max(0.002, d - 2 * b);
  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh);
  shape.lineTo(hw, -hh);
  shape.lineTo(hw, hh);
  shape.lineTo(-hw, hh);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: id,
    bevelEnabled: true,
    bevelSize: b,
    bevelThickness: b,
    bevelSegments,
    steps: 1,
  });
  geo.translate(0, 0, -id * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Loft stations along Z into a non-indexed BufferGeometry with outward CCW winding. */
function buildLoftGeometry(
  stations: readonly LoftStation[],
  closedLoop: boolean,
  capStart = false,
  capEnd = false
): THREE.BufferGeometry {
  const ringLen = stations[0].pts.length;
  const segCount = closedLoop ? ringLen : ringLen - 1;
  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    uvs.push(au, av, bu, bv, cu, cv);
  };

  const zMin = stations[0].z;
  const zSpan = Math.max(1e-4, stations[stations.length - 1].z - zMin);

  for (let s = 0; s < stations.length - 1; s++) {
    const a = stations[s];
    const b = stations[s + 1];
    const va = (a.z - zMin) / zSpan;
    const vb = (b.z - zMin) / zSpan;
    for (let i = 0; i < segCount; i++) {
      const iNext = (i + 1) % ringLen;
      const ua = i / segCount;
      const ub = (i + 1) / segCount;
      const p00 = a.pts[i];
      const p01 = a.pts[iNext];
      const p10 = b.pts[i];
      const p11 = b.pts[iNext];
      pushTri(
        p00[0], p00[1], a.z, ua, va,
        p01[0], p01[1], a.z, ub, va,
        p11[0], p11[1], b.z, ub, vb
      );
      pushTri(
        p00[0], p00[1], a.z, ua, va,
        p11[0], p11[1], b.z, ub, vb,
        p10[0], p10[1], b.z, ua, vb
      );
    }
  }

  if (capStart && closedLoop) {
    const st = stations[0];
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < ringLen; i++) {
      cx += st.pts[i][0];
      cy += st.pts[i][1];
    }
    cx /= ringLen;
    cy /= ringLen;
    for (let i = 0; i < ringLen; i++) {
      const p0 = st.pts[i];
      const p1 = st.pts[(i + 1) % ringLen];
      pushTri(
        cx, cy, st.z, 0.5, 0.5,
        p1[0], p1[1], st.z, 0.5 + p1[0] * 0.4, 0.5 + p1[1] * 0.4,
        p0[0], p0[1], st.z, 0.5 + p0[0] * 0.4, 0.5 + p0[1] * 0.4
      );
    }
  }

  if (capEnd && closedLoop) {
    const st = stations[stations.length - 1];
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < ringLen; i++) {
      cx += st.pts[i][0];
      cy += st.pts[i][1];
    }
    cx /= ringLen;
    cy /= ringLen;
    for (let i = 0; i < ringLen; i++) {
      const p0 = st.pts[i];
      const p1 = st.pts[(i + 1) % ringLen];
      pushTri(
        cx, cy, st.z, 0.5, 0.5,
        p0[0], p0[1], st.z, 0.5 + p0[0] * 0.4, 0.5 + p0[1] * 0.4,
        p1[0], p1[1], st.z, 0.5 + p1[0] * 0.4, 0.5 + p1[1] * 0.4
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function countDrawableObjects(root: THREE.Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    const d = obj as THREE.Object3D & {
      isMesh?: boolean;
      isInstancedMesh?: boolean;
      isLine?: boolean;
      isPoints?: boolean;
    };
    if (d.isMesh || d.isInstancedMesh || d.isLine || d.isPoints) {
      count++;
    }
  });
  return count;
}

function countShadowCasters(root: THREE.Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    const d = obj as THREE.Object3D & { isMesh?: boolean; isInstancedMesh?: boolean };
    if ((d.isMesh || d.isInstancedMesh) && obj.castShadow) {
      count++;
    }
  });
  return count;
}

/**
 * Create the upgraded **Sol Drifter** hero exterior rig engineered for close-up
 * 1P on-foot walk-arounds, orbital exteriors, and wingman views.
 *
 * Hard budget: `<= 32` drawables (29 constructed), `2–6` shadow casters (5 active),
 * single shared weathering cache key (`'craft-weather-pbr-v1'`), zero per-frame
 * allocations in `update()` / articulation setters, and idempotent `dispose()`.
 */
export function createSolExterior(options: SolExteriorOptions = {}): SolExteriorRig {
  const spec = CRAFT_SPECS.sol_drifter;
  const isRival = options.lod === 'rival';
  const weatheringUniforms = options.weatheringUniforms ?? createCraftWeatheringUniforms();
  const explicitPbr = options.pbrMaps !== undefined;
  const pbr = explicitPbr ? options.pbrMaps! : getSafePbrMaps();
  const solTex = options.pbrMaps !== null ? acquireSolPanelTextures() : null;
  const aluNormalScale = new THREE.Vector2(0.55, 0.55);
  const trimNormalScale = new THREE.Vector2(0.45, 0.45);
  const walnutNormalScale = new THREE.Vector2(0.5, 0.5);

  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();

  const trackMat = <T extends THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>(
    mat: T,
    applyWeather = true
  ): T => {
    if (applyWeather) {
      applyCraftWeathering(mat, weatheringUniforms);
    }
    materials.add(mat);
    return mat;
  };

  const trackGeo = <T extends THREE.BufferGeometry>(geo: T, aoStrength = 0): T => {
    if (aoStrength > 0) {
      bakeVertexCreviceAO(geo, aoStrength, { baseWeight: 0.24, minAO: 0.34 });
    }
    geometries.add(geo);
    return geo;
  };

  // --- Retro-1979 Aerospace Brushed-Silver + Oiled Walnut Signature Palette ---
  // Keep scalar roughness at 1.0 whenever roughnessMap is attached so Three.js
  // does not double-multiply roughness * roughnessMap into mirror glare.
  const brushedSilverMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb6bec8,
      map: solTex ? solTex.aluminum.albedoTex : pbr ? pbr.brushedAluminum.map : null,
      roughnessMap: solTex ? solTex.aluminum.roughnessTex : pbr ? pbr.brushedAluminum.roughnessMap : null,
      normalMap: solTex ? solTex.aluminum.normalTex : null,
      normalScale: aluNormalScale,
      bumpMap: !solTex && pbr ? pbr.brushedAluminum.bumpMap : null,
      bumpScale: 0.0042,
      metalness: 0.78,
      roughness: solTex || pbr ? 1.0 : Math.max(MIN_ROUGHNESS, 0.43),
      envMapIntensity: 0.58,
      vertexColors: true,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const darkTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: spec.shellColorHex, // 0x222634
      map: solTex ? solTex.aluminum.albedoTex : pbr ? pbr.brushedAluminum.map : null,
      roughnessMap: solTex ? solTex.aluminum.roughnessTex : pbr ? pbr.brushedAluminum.roughnessMap : null,
      normalMap: solTex ? solTex.aluminum.normalTex : null,
      normalScale: trimNormalScale,
      bumpMap: !solTex && pbr ? pbr.brushedAluminum.bumpMap : null,
      bumpScale: 0.0034,
      metalness: 0.62,
      roughness: solTex || pbr ? 1.0 : Math.max(MIN_ROUGHNESS, 0.48),
      envMapIntensity: 0.46,
      vertexColors: true,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  // Matches Sol's warm 1979 oiled walnut cockpit consoles (cockpitBuilder.ts)
  const walnutMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x824c2a,
      map: solTex ? solTex.walnut.albedoTex : pbr ? pbr.walnutVeneer.map : null,
      roughnessMap: solTex ? solTex.walnut.roughnessTex : pbr ? pbr.walnutVeneer.roughnessMap : null,
      normalMap: solTex ? solTex.walnut.normalTex : null,
      normalScale: walnutNormalScale,
      bumpMap: !solTex && pbr ? pbr.walnutVeneer.bumpMap : null,
      bumpScale: 0.0038,
      metalness: 0.12,
      roughness: solTex || pbr ? 1.0 : 0.5,
      envMapIntensity: 0.4,
      vertexColors: true,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const goldAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: spec.secondaryColorHex, // 0xffd166
      metalness: 0.72,
      roughness: Math.max(MIN_ROUGHNESS, 0.44),
      envMapIntensity: 0.52,
      vertexColors: true,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const cyanAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x16a8b8,
      metalness: 0.36,
      roughness: Math.max(MIN_ROUGHNESS, 0.48),
      envMapIntensity: 0.42,
      vertexColors: true,
      emissive: spec.accentColorHex, // 0x00f5ff
      emissiveIntensity: 0.34,
    })
  );

  const rubberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1c22,
      map: pbr ? pbr.rubberGasket.map : null,
      roughnessMap: pbr ? pbr.rubberGasket.roughnessMap : null,
      metalness: 0.08,
      roughness: pbr ? 1.0 : 0.86,
      envMapIntensity: 0.24,
      vertexColors: true,
      emissive: 0x000000,
      emissiveIntensity: 0,
    })
  );

  const canopyGlassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: spec.canopyTintHex, // 0x28627a
      metalness: 0.14,
      roughness: 0.18,
      clearcoat: 0.54,
      clearcoatRoughness: 0.14,
      iridescence: 0.65,
      iridescenceIOR: 1.4,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 0.58,
      emissive: 0x0e2a38,
      emissiveIntensity: 0.14,
    }),
    false
  );

  const amberBeaconMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdca03a,
      metalness: 0.14,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      vertexColors: true,
      emissive: 0xffb340,
      emissiveIntensity: 0.62,
    })
  );

  const navRedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc82c2c,
      metalness: 0.15,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      vertexColors: true,
      emissive: 0xe03232,
      emissiveIntensity: 0.72,
    })
  );

  const navGreenMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x24a85a,
      metalness: 0.15,
      roughness: Math.max(MIN_ROUGHNESS, 0.46),
      vertexColors: true,
      emissive: 0x28c864,
      emissiveIntensity: 0.72,
    })
  );

  const exhaustCoreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x243440,
      metalness: 0.52,
      roughness: Math.max(MIN_ROUGHNESS, 0.52),
      vertexColors: true,
      emissive: 0x3bc8e8,
      emissiveIntensity: 0.38,
    })
  );

  // Helper keeping shadow flags disciplined inside the 2..6 budget (0 in rival LOD)
  const addMesh = (
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    castShadow = false,
    receiveShadow = true
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = !isRival && castShadow;
    mesh.receiveShadow = receiveShadow;
    parent.add(mesh);
    return mesh;
  };

  // --- Root Hierarchy ---
  const group = new THREE.Group();
  group.name = 'sol_drifter_exterior_root';

  const airframeRoot = new THREE.Group();
  airframeRoot.name = 'sol_drifter_airframe_static';
  group.add(airframeRoot);

  // =========================================================================
  // 1. Sculpted Retro-1979 Fuselage, Open Cockpit Bay & Rivet/Walnut Trim
  // =========================================================================
  const fwdHullGeo = trackGeo(
    buildLoftGeometry(
      interpolateStations(
        [
          { z: -3.72, pts: chinedFuseRing(0.24, 0.88, 1.0, 1.14, 0.44, 1.02) },
          { z: -3.2, pts: chinedFuseRing(0.46, 0.74, 0.98, 1.26, 0.54, 1.05) },
          { z: -2.52, pts: chinedFuseRing(0.72, 0.64, 1.0, 1.38, 0.62, 1.06) },
          { z: -1.8, pts: chinedFuseRing(0.9, 0.58, 1.04, 1.46, 0.7, 1.04) },
        ],
        2
      ),
      true,
      true,
      true
    ),
    0.58
  );
  addMesh(airframeRoot, fwdHullGeo, brushedSilverMat, true, true);

  const cockpitOuterGeo = trackGeo(
    buildLoftGeometry(
      interpolateStations(
        [
          { z: -1.8, pts: cockpitOuterRing(0.9, 0.58, 1.04, 1.46, 0.62) },
          { z: -1.18, pts: cockpitOuterRing(0.94, 0.56, 1.04, 1.38, 0.62) },
          { z: -0.62, pts: cockpitOuterRing(0.97, 0.56, 1.04, 1.44, 0.6) },
          { z: -0.02, pts: cockpitOuterRing(1.0, 0.57, 1.04, 1.46, 0.56) },
        ],
        2
      ),
      false
    ),
    0.6
  );
  addMesh(airframeRoot, cockpitOuterGeo, brushedSilverMat, true, true);

  const aftHullGeo = trackGeo(
    buildLoftGeometry(
      interpolateStations(
        [
          { z: -0.02, pts: chinedFuseRing(1.0, 0.57, 1.04, 1.46, 0.6, 1.02) },
          { z: 0.48, pts: chinedFuseRing(1.02, 0.58, 1.04, 1.7, 0.54, 1.03) },
          { z: 1.4, pts: chinedFuseRing(1.0, 0.6, 1.02, 1.56, 0.52, 1.02) },
          { z: 2.6, pts: chinedFuseRing(0.94, 0.63, 1.0, 1.38, 0.5, 1.0) },
          { z: 3.68, pts: chinedFuseRing(0.84, 0.68, 0.99, 1.28, 0.48, 0.98) },
        ],
        2
      ),
      true,
      true,
      true
    ),
    0.58
  );
  addMesh(airframeRoot, aftHullGeo, brushedSilverMat, true, true);

  // Dark anodized nose radome + pitot boom + anti-glare + cockpit interior tub
  const radomeGeo = trackGeo(new THREE.ConeGeometry(0.24, 0.58, 24, 2), 0.45);
  radomeGeo.rotateX(-Math.PI * 0.5);
  const radome = addMesh(airframeRoot, radomeGeo, darkTrimMat, true, true);
  radome.position.set(0, 1.0, -4.0);
  radome.scale.set(1.0, 0.68, 1.0);

  const pitotGeo = trackGeo(new THREE.CylinderGeometry(0.008, 0.022, 0.36, 12), 0.35);
  pitotGeo.rotateX(-Math.PI * 0.5);
  const pitot = addMesh(airframeRoot, pitotGeo, darkTrimMat, true, true);
  pitot.position.set(0, 1.0, -4.42);

  const antiGlareGeo = trackGeo(createChamferedBoxGeo(0.66, 0.026, 1.34, 0.008, 2), 0.4);
  const antiGlare = addMesh(airframeRoot, antiGlareGeo, darkTrimMat, true, true);
  antiGlare.position.set(0, 1.39, -2.42);
  antiGlare.rotation.x = -0.14;

  // Cockpit interior tub (omitted in rival LOD)
  if (!isRival) {
    const seatBaseGeo = trackGeo(new THREE.BoxGeometry(0.56, 0.24, 0.52), 0.55);
    const seatBase = addMesh(airframeRoot, seatBaseGeo, darkTrimMat, true, true);
    seatBase.position.set(0, 0.84, -0.78);
    const seatBackGeo = trackGeo(new THREE.BoxGeometry(0.54, 0.66, 0.14), 0.55);
    const seatBack = addMesh(airframeRoot, seatBackGeo, darkTrimMat, true, true);
    seatBack.position.set(0, 1.2, -0.5);
    seatBack.rotation.x = -0.22;
    const headrestGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.18, 0.12), 0.45);
    const headrest = addMesh(airframeRoot, headrestGeo, darkTrimMat, true, true);
    headrest.position.set(0, 1.56, -0.44);
    const bulkheadGeo = trackGeo(new THREE.BoxGeometry(1.12, 0.72, 0.09), 0.55);
    const bulkhead = addMesh(airframeRoot, bulkheadGeo, darkTrimMat, true, true);
    bulkhead.position.set(0, 1.12, -1.78);
    const coamingGeo = trackGeo(new THREE.BoxGeometry(1.06, 0.08, 0.28), 0.48);
    const coaming = addMesh(airframeRoot, coamingGeo, darkTrimMat, true, true);
    coaming.position.set(0, 1.44, -1.64);
    const pocketGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.66, 0.64), 0.58);
    const pocket = addMesh(airframeRoot, pocketGeo, darkTrimMat, true, true);
    pocket.position.set(HATCH_HINGE_X + 0.02, 0.9, HATCH_HINGE_Z);
  }

  // Signature Sol Drifter oiled walnut accent trim (exterior beltline + cockpit consoles + spine)
  const noseWalnutGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.09, 1.72), 0.48);
  const sillWalnutGeo = trackGeo(new THREE.BoxGeometry(0.065, 0.044, 1.74), 0.48);
  const consoleWalnutGeo = !isRival ? trackGeo(new THREE.BoxGeometry(0.18, 0.12, 1.22), 0.52) : null;
  const wingFilletWalnutGeo = trackGeo(createChamferedBoxGeo(0.14, 0.046, 2.2, 0.012, 2), 0.5);
  for (const side of [-1, 1] as const) {
    const noseWalnut = addMesh(airframeRoot, noseWalnutGeo, walnutMat, false, true);
    noseWalnut.position.set(side * 0.74, 1.05, -2.5);
    noseWalnut.rotation.y = side * -0.22;

    const sillWalnut = addMesh(airframeRoot, sillWalnutGeo, walnutMat, false, true);
    sillWalnut.position.set(side * 0.74, 1.44, -0.9);

    if (consoleWalnutGeo) {
      const consoleWalnut = addMesh(airframeRoot, consoleWalnutGeo, walnutMat, false, true);
      consoleWalnut.position.set(side * 0.42, 0.94, -0.98);
    }

    const filletWalnut = addMesh(airframeRoot, wingFilletWalnutGeo, walnutMat, false, true);
    filletWalnut.position.set(side * 0.98, 1.02, 1.08);
  }
  const spineWalnutGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.038, 1.62), 0.42);
  const spineWalnut = addMesh(airframeRoot, spineWalnutGeo, walnutMat, false, true);
  spineWalnut.position.set(0, 1.62, 0.62);
  spineWalnut.rotation.x = 0.09;
  const coamingWalnutGeo = trackGeo(new THREE.BoxGeometry(0.94, 0.03, 0.08), 0.4);
  const coamingWalnut = addMesh(airframeRoot, coamingWalnutGeo, walnutMat, false, true);
  coamingWalnut.position.set(0, 1.48, -1.52);

  // Retro-1979 cyan & gold fuselage chevrons + physical 3D rivet bead rows
  const noseCyanGeo = trackGeo(new THREE.BoxGeometry(0.024, 0.056, 1.48), 0.25);
  const noseGoldGeo = trackGeo(new THREE.BoxGeometry(0.022, 0.034, 1.28), 0.35);
  const chineSeamGeo = trackGeo(new THREE.BoxGeometry(0.022, 0.022, 6.2), 0.48);
  const rivetGeo = trackGeo(new THREE.BoxGeometry(0.024, 0.022, 0.024), 0.35);
  for (const side of [-1, 1] as const) {
    const cyan = addMesh(airframeRoot, noseCyanGeo, cyanAccentMat, false, false);
    cyan.position.set(side * 0.72, 1.16, -2.56);
    cyan.rotation.y = side * -0.22;
    const gold = addMesh(airframeRoot, noseGoldGeo, goldAccentMat, false, true);
    gold.position.set(side * 0.71, 1.1, -2.52);
    gold.rotation.y = side * -0.22;
    const seam = addMesh(airframeRoot, chineSeamGeo, darkTrimMat, true, true);
    seam.position.set(side * 0.96, 0.94, 0.55);

    // Physical rivet rows along forward & aft fuselage chines (batched into darkTrimMesh!)
    for (let i = 0; i < 12; i++) {
      const rz = -3.1 + i * 0.58;
      const rx = side * (rz < -1.8 ? lerp(0.5, 0.92, (rz + 3.1) / 1.3) : 0.99);
      const rivet = addMesh(airframeRoot, rivetGeo, darkTrimMat, true, true);
      rivet.position.set(rx, 1.0, rz);
    }
  }

  // =========================================================================
  // 2. Swept Delta Wings (10.2 m span) + Riveted Panels + Nav Optics
  // =========================================================================
  const tipPodGeo = trackGeo(new THREE.CapsuleGeometry(0.064, 0.72, 4, 12), 0.48);
  tipPodGeo.rotateX(Math.PI * 0.5);
  const navLensGeo = trackGeo(new THREE.SphereGeometry(0.052, 8, 6), 0.2);
  const wingFenceGeo = trackGeo(createChamferedBoxGeo(0.032, 0.16, 1.38, 0.008, 1), 0.5);
  const canoeGeo = trackGeo(new THREE.CapsuleGeometry(0.045, 0.62, 3, 10), 0.5);
  canoeGeo.rotateX(Math.PI * 0.5);
  const wingCyanGeo = trackGeo(new THREE.BoxGeometry(3.8, 0.016, 0.13), 0.25);
  const wingGoldGeo = trackGeo(new THREE.BoxGeometry(3.55, 0.016, 0.072), 0.35);
  const wingletGeo = trackGeo(createChamferedBoxGeo(0.038, 0.44, 0.56, 0.009, 1), 0.45);
  const wingSeamGeo = trackGeo(new THREE.BoxGeometry(3.7, 0.016, 0.024), 0.45);
  const rootFilletGeo = trackGeo(createChamferedBoxGeo(0.32, 0.22, 3.35, 0.065, 2), 0.54);

  for (const side of [-1, 1] as const) {
    const rootFillet = addMesh(airframeRoot, rootFilletGeo, brushedSilverMat, true, true);
    rootFillet.position.set(side * 0.96, 0.92, 0.96);
    rootFillet.rotation.z = side * -0.18;

    const wingPivot = new THREE.Group();
    wingPivot.position.set(side * WING_ROOT_X, WING_ROOT_Y, 0);
    wingPivot.rotation.z = side * WING_DIHEDRAL_RAD;
    airframeRoot.add(wingPivot);

    // Cut trailing edge slightly ahead of elevon hinge so moving elevons never z-fight
    const shape = new THREE.Shape();
    shape.moveTo(0, -0.78);
    shape.lineTo(side * 4.1, 1.24);
    shape.lineTo(side * 4.08, 2.02);
    shape.lineTo(0, 2.68);
    shape.closePath();

    const wingGeo = trackGeo(
      new THREE.ExtrudeGeometry(shape, {
        depth: 0.11,
        bevelEnabled: true,
        bevelThickness: 0.034,
        bevelSize: 0.036,
        bevelSegments: 3,
      }),
      0.56
    );
    wingGeo.rotateX(Math.PI * 0.5);
    addMesh(wingPivot, wingGeo, brushedSilverMat, true, true);

    const leCurve = new THREE.LineCurve3(
      new THREE.Vector3(0, -0.055, -0.78),
      new THREE.Vector3(side * 4.1, -0.055, 1.24)
    );
    const leGeo = trackGeo(new THREE.TubeGeometry(leCurve, 6, 0.052, 10, false), 0.48);
    addMesh(wingPivot, leGeo, darkTrimMat, true, true);

    const cyanStrip = addMesh(wingPivot, wingCyanGeo, cyanAccentMat, false, false);
    cyanStrip.position.set(side * 2.0, 0.04, 1.15);
    cyanStrip.rotation.y = side * -0.4;
    const goldStrip = addMesh(wingPivot, wingGoldGeo, goldAccentMat, false, true);
    goldStrip.position.set(side * 2.04, 0.04, 1.32);
    goldStrip.rotation.y = side * -0.4;
    const seam = addMesh(wingPivot, wingSeamGeo, darkTrimMat, true, true);
    seam.position.set(side * 1.98, 0.042, 1.88);
    seam.rotation.y = side * WING_TE_SWEEP_RAD;

    const fence = addMesh(wingPivot, wingFenceGeo, darkTrimMat, true, true);
    fence.position.set(side * 1.85, 0.08, 1.18);

    for (const [cx, cz] of [
      [0.95, 2.38],
      [2.15, 2.18],
      [3.15, 2.02],
    ] as const) {
      const canoe = addMesh(wingPivot, canoeGeo, darkTrimMat, true, true);
      canoe.position.set(side * cx, -0.14, cz);
    }

    const winglet = addMesh(wingPivot, wingletGeo, darkTrimMat, true, true);
    winglet.position.set(side * 4.14, 0.16, 1.66);
    winglet.rotation.z = side * -0.22;
    const tipPod = addMesh(wingPivot, tipPodGeo, darkTrimMat, true, true);
    tipPod.position.set(side * 4.1, -0.04, 1.62);

    const navLed = addMesh(wingPivot, navLensGeo, side < 0 ? navRedMat : navGreenMat, false, false);
    navLed.position.set(side * 4.1, -0.04, 1.21);
    const rearStrobe = addMesh(wingPivot, navLensGeo, amberBeaconMat, false, false);
    rearStrobe.scale.setScalar(0.72);
    rearStrobe.position.set(side * 4.1, -0.04, 2.01);

    // Wing-root landing light housing + amber lens
    const lampHousingGeo = trackGeo(new THREE.CylinderGeometry(0.11, 0.13, 0.18, 16), 0.45);
    lampHousingGeo.rotateX(Math.PI * 0.5);
    const lampHousing = addMesh(airframeRoot, lampHousingGeo, darkTrimMat, true, true);
    lampHousing.position.set(side * 1.62, 0.84, -0.34);
    const lampDiscGeo = trackGeo(new THREE.CircleGeometry(0.09, 16), 0.2);
    lampDiscGeo.rotateY(Math.PI);
    const lampLens = addMesh(airframeRoot, lampDiscGeo, amberBeaconMat, false, false);
    lampLens.position.set(side * 1.62, 0.84, -0.432);
  }

  // Forward nose taxi light
  const noseLampHousingGeo = trackGeo(new THREE.CylinderGeometry(0.068, 0.082, 0.12, 16), 0.45);
  noseLampHousingGeo.rotateX(Math.PI * 0.5);
  const noseLampHousing = addMesh(airframeRoot, noseLampHousingGeo, darkTrimMat, true, true);
  noseLampHousing.position.set(0, 0.44, -2.84);
  const noseLampDiscGeo = trackGeo(new THREE.CircleGeometry(0.056, 16), 0.2);
  noseLampDiscGeo.rotateY(Math.PI);
  const noseLamp = addMesh(airframeRoot, noseLampDiscGeo, amberBeaconMat, false, false);
  noseLamp.position.set(0, 0.44, -2.902);

  // =========================================================================
  // 3. Tall Swept Dorsal Fin (Fixed Forward) + Twin Horizontal Stabilators
  // =========================================================================
  const finShape = new THREE.Shape();
  finShape.moveTo(0.86, 1.48);
  finShape.lineTo(3.04, 3.22);
  finShape.lineTo(3.32, 3.18);
  finShape.lineTo(3.22, 1.26);
  finShape.closePath();
  const finGeo = trackGeo(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.09,
      bevelEnabled: true,
      bevelThickness: 0.028,
      bevelSize: 0.024,
      bevelSegments: 3,
    }),
    0.52
  );
  finGeo.translate(0, 0, -0.045);
  finGeo.rotateY(-Math.PI * 0.5);
  addMesh(airframeRoot, finGeo, brushedSilverMat, true, true);

  const finLeCurve = new THREE.LineCurve3(
    new THREE.Vector3(0, 1.48, 0.86),
    new THREE.Vector3(0, 3.22, 3.04)
  );
  const finLeGeo = trackGeo(new THREE.TubeGeometry(finLeCurve, 6, 0.044, 10, false), 0.45);
  addMesh(airframeRoot, finLeGeo, darkTrimMat, true, true);

  const finCyanGeo = trackGeo(new THREE.BoxGeometry(0.155, 0.16, 0.56), 0.25);
  const finCyan = addMesh(airframeRoot, finCyanGeo, cyanAccentMat, false, false);
  finCyan.position.set(0, 2.74, 2.9);
  const finGoldGeo = trackGeo(new THREE.BoxGeometry(0.158, 0.08, 0.52), 0.35);
  const finGold = addMesh(airframeRoot, finGoldGeo, goldAccentMat, false, true);
  finGold.position.set(0, 2.58, 2.86);
  const finBeaconGeo = trackGeo(new THREE.SphereGeometry(0.056, 10, 6), 0.2);
  const finBeacon = addMesh(airframeRoot, finBeaconGeo, amberBeaconMat, false, false);
  finBeacon.position.set(0, 3.28, 3.18);

  for (const side of [-1, 1] as const) {
    const hShape = new THREE.Shape();
    hShape.moveTo(0, 2.38);
    hShape.lineTo(side * 1.62, 3.16);
    hShape.lineTo(side * 1.56, 3.56);
    hShape.lineTo(0, 3.52);
    hShape.closePath();
    const hGeo = trackGeo(
      new THREE.ExtrudeGeometry(hShape, {
        depth: 0.068,
        bevelEnabled: true,
        bevelThickness: 0.018,
        bevelSize: 0.02,
        bevelSegments: 3,
      }),
      0.52
    );
    hGeo.rotateX(Math.PI * 0.5);
    const hMesh = addMesh(airframeRoot, hGeo, brushedSilverMat, true, true);
    hMesh.position.set(side * 0.68, 0.99, 0);
    hMesh.rotation.z = side * -0.05;
  }

  // Twin cheek supersonic intakes (aft of boarding bay at z = -1.18!)
  const intakeBodyGeo = trackGeo(createChamferedBoxGeo(0.46, 0.5, 3.45, 0.065, 2), 0.56);
  const intakeLipGeo = trackGeo(createChamferedBoxGeo(0.5, 0.54, 0.16, 0.042, 2), 0.48);
  const intakeThroatGeo = trackGeo(createChamferedBoxGeo(0.36, 0.4, 0.12, 0.028, 1), 0.6);
  const splitterGeo = trackGeo(createChamferedBoxGeo(0.05, 0.54, 0.48, 0.014, 1), 0.5);
  const intakeCollarGeo = trackGeo(createChamferedBoxGeo(0.51, 0.04, 0.18, 0.012, 1), 0.35);
  for (const side of [-1, 1] as const) {
    const body = addMesh(airframeRoot, intakeBodyGeo, brushedSilverMat, true, true);
    body.position.set(side * 1.12, 1.0, 1.08);
    const lip = addMesh(airframeRoot, intakeLipGeo, darkTrimMat, true, true);
    lip.position.set(side * 1.12, 1.0, -0.62);
    lip.rotation.y = side * -0.14;
    const throat = addMesh(airframeRoot, intakeThroatGeo, darkTrimMat, true, true);
    throat.position.set(side * 1.12, 1.0, -0.66);
    throat.rotation.y = side * -0.14;
    const splitter = addMesh(airframeRoot, splitterGeo, darkTrimMat, true, true);
    splitter.position.set(side * 0.88, 1.0, -0.56);
    const collar = addMesh(airframeRoot, intakeCollarGeo, goldAccentMat, false, true);
    collar.position.set(side * 1.12, 1.27, -0.6);
    collar.rotation.y = side * -0.14;
  }

  // Batch static airframe strictly preserving baked vertex AO colors -> 8 drawables, 2 casters
  batchStaticSubtree(airframeRoot, {
    preserveVertexColors: true,
    disposableGeometries: geometries,
  });

  // =========================================================================
  // 4. Hinged Teardrop Canopy + Walnut Sill Rail + Coupled Hydraulic Struts
  // =========================================================================
  const canopyPivot = new THREE.Group();
  canopyPivot.name = 'sol_drifter_canopy_pivot';
  canopyPivot.position.set(0, CANOPY_HINGE_Y, CANOPY_HINGE_Z);
  group.add(canopyPivot);

  const canopyBowGeo = trackGeo(new THREE.TorusGeometry(0.6, 0.044, 10, 28, Math.PI), 0.35);
  const rearBow = addMesh(canopyPivot, canopyBowGeo, darkTrimMat, false, true);
  rearBow.position.set(0, 0.0, -0.02);
  const midBow = addMesh(canopyPivot, canopyBowGeo, darkTrimMat, false, true);
  midBow.position.set(0, 0.02, -0.82);
  midBow.scale.set(0.96, 0.94, 1);
  const fwdBow = addMesh(canopyPivot, canopyBowGeo, darkTrimMat, false, true);
  fwdBow.position.set(0, -0.02, -1.68);
  fwdBow.scale.set(0.84, 0.72, 1);
  const spineBarGeo = trackGeo(createChamferedBoxGeo(0.06, 0.045, 1.72, 0.012, 2), 0.35);
  const spineBar = addMesh(canopyPivot, spineBarGeo, darkTrimMat, false, true);
  spineBar.position.set(0, 0.56, -0.88);
  spineBar.rotation.x = 0.09;

  const railWalnutGeo = trackGeo(new THREE.BoxGeometry(0.048, 0.042, 1.74), 0.4);
  for (const side of [-1, 1] as const) {
    const rail = addMesh(canopyPivot, railWalnutGeo, walnutMat, false, true);
    rail.position.set(side * 0.58, 0.02, -0.88);
  }

  const glassGeo = trackGeo(new THREE.SphereGeometry(0.6, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.5));
  const canopyGlass = addMesh(canopyPivot, glassGeo, canopyGlassMat, false, false);
  canopyGlass.name = 'sol_canopy_glass';
  canopyGlass.position.set(0, -0.02, -0.88);
  canopyGlass.scale.set(0.98, 0.98, 1.48);

  batchStaticSubtree(canopyPivot, {
    preserveVertexColors: true,
    disposableGeometries: geometries,
  });

  let canopyStrutPair: THREE.Mesh;
  if (!isRival) {
    // Single merged pair mesh for twin telescoping hydraulic canopy actuators (1 drawable!)
    const strutPairGroup = new THREE.Group();
    const unitStrutGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.024, 1.0, 14), 0.35);
    for (const side of [-1, 1] as const) {
      const s = addMesh(strutPairGroup, unitStrutGeo, darkTrimMat, false, true);
      s.position.set(side * STRUT_BASE_X, 0, 0);
    }
    const strutBatch = batchStaticSubtree(strutPairGroup, {
      preserveVertexColors: true,
      disposableGeometries: geometries,
    });
    canopyStrutPair = strutBatch.createdMeshes[0];
    canopyStrutPair.name = 'sol_drifter_canopy_strut_pair';
    group.add(canopyStrutPair);
  } else {
    canopyStrutPair = new THREE.Mesh(trackGeo(new THREE.BufferGeometry()), darkTrimMat);
    canopyStrutPair.name = 'sol_drifter_canopy_strut_pair';
    canopyStrutPair.visible = false;
    group.add(canopyStrutPair);
  }

  // =========================================================================
  // 5. Hinged Port Boarding Hatch with Warm Walnut Inner Frame & Step Cleats
  // =========================================================================
  const hatchPivot = new THREE.Group();
  hatchPivot.name = 'sol_drifter_hatch_pivot';
  hatchPivot.position.set(HATCH_HINGE_X, HATCH_HINGE_Y, HATCH_HINGE_Z);
  group.add(hatchPivot);

  if (!isRival) {
    const hatchSkinGeo = trackGeo(new THREE.BoxGeometry(0.044, 0.56, 0.62), 0.42);
    const hatchSkin = addMesh(hatchPivot, hatchSkinGeo, brushedSilverMat, false, true);
    hatchSkin.position.set(-0.024, -0.28, 0);
    const hatchStepGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.026, 0.42), 0.4);
    for (const sy of [-0.18, -0.4]) {
      const step = addMesh(hatchPivot, hatchStepGeo, brushedSilverMat, false, true);
      step.position.set(0.028, sy, 0);
    }

    const hatchFrameGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.048, 0.58), 0.42);
    const hatchFrameSideGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.52, 0.048), 0.42);
    const topTrim = addMesh(hatchPivot, hatchFrameGeo, walnutMat, false, true);
    topTrim.position.set(0.018, -0.04, 0);
    const botTrim = addMesh(hatchPivot, hatchFrameGeo, walnutMat, false, true);
    botTrim.position.set(0.018, -0.52, 0);
    for (const sz of [-0.27, 0.27]) {
      const sideTrim = addMesh(hatchPivot, hatchFrameSideGeo, walnutMat, false, true);
      sideTrim.position.set(0.018, -0.28, sz);
    }

    batchStaticSubtree(hatchPivot, {
      preserveVertexColors: true,
      disposableGeometries: geometries,
    });
  } else {
    // Closed hatch skin folded onto airframe so rival silhouette has zero port-side gap.
    const hatchSkinGeo = trackGeo(new THREE.BoxGeometry(0.044, 0.56, 0.62), 0.42);
    const hatchSkin = addMesh(airframeRoot, hatchSkinGeo, brushedSilverMat, false, true);
    hatchSkin.position.set(HATCH_HINGE_X - 0.024, HATCH_HINGE_Y - 0.28, HATCH_HINGE_Z);
    batchStaticSubtree(airframeRoot, {
      preserveVertexColors: true,
      disposableGeometries: geometries,
    });
  }

  // =========================================================================
  // 6. Articulated Terrain-Conforming Landing Skids (EXACT flush y = 0.000!)
  // =========================================================================
  const noseGearPivot = new THREE.Group();
  noseGearPivot.name = 'sol_drifter_nose_gear_pivot';
  noseGearPivot.position.set(0, NOSE_GEAR_PIVOT_Y, NOSE_GEAR_PIVOT_Z);
  group.add(noseGearPivot);

  const noseSkidFootPivot = new THREE.Group();
  noseSkidFootPivot.name = 'sol_drifter_nose_skid_foot';
  noseSkidFootPivot.position.set(0, NOSE_FOOT_DEPLOY_Y, 0);
  noseGearPivot.add(noseSkidFootPivot);

  if (!isRival) {
    const noseStrutGeo = trackGeo(new THREE.CylinderGeometry(0.048, 0.04, 0.62, 16), 0.48);
    const noseStrut = addMesh(noseGearPivot, noseStrutGeo, brushedSilverMat, false, true);
    noseStrut.position.set(0, -0.31, 0);

    const noseSkiShoeGeo = trackGeo(createChamferedBoxGeo(0.26, 0.04, 0.8, 0.01, 2), 0.54);
    addMesh(noseSkidFootPivot, noseSkiShoeGeo, darkTrimMat, true, true); // Shadow caster #3

    const noseWheelGeo = trackGeo(new THREE.CylinderGeometry(0.15, 0.15, 0.11, 24), 0.52);
    noseWheelGeo.rotateZ(Math.PI * 0.5);
    const noseWheel = addMesh(noseSkidFootPivot, noseWheelGeo, rubberMat, false, true);
    noseWheel.position.set(0, 0.15, 0.03);
  }

  const buildMainSkid = (side: -1 | 1): { pivot: THREE.Group; footPivot: THREE.Group } => {
    const label = side < 0 ? 'port' : 'stbd';
    const pivot = new THREE.Group();
    pivot.name = `sol_drifter_${label}_skid_pivot`;
    pivot.position.set(side * MAIN_GEAR_PIVOT_X, MAIN_GEAR_PIVOT_Y, MAIN_GEAR_PIVOT_Z);
    group.add(pivot);

    const footPivot = new THREE.Group();
    footPivot.name = `sol_drifter_${label}_skid_foot`;
    footPivot.position.set(0, MAIN_FOOT_DEPLOY_Y, 0);
    pivot.add(footPivot);

    if (!isRival) {
      const strutWrap = new THREE.Group();
      pivot.add(strutWrap);
      const mainStrutGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.046, 0.88, 16), 0.48);
      const braceGeo = trackGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.94, 14), 0.48);
      const strutFwd = addMesh(strutWrap, mainStrutGeo, brushedSilverMat, false, true);
      strutFwd.position.set(-side * 0.16, -0.4, -0.73);
      strutFwd.rotation.z = side * -0.34;
      const strutAft = addMesh(strutWrap, mainStrutGeo, brushedSilverMat, false, true);
      strutAft.position.set(-side * 0.16, -0.4, 0.7);
      strutAft.rotation.z = side * -0.34;
      const brace = addMesh(strutWrap, braceGeo, brushedSilverMat, false, true);
      brace.position.set(-side * 0.32, -0.32, -0.02);
      brace.rotation.z = side * 0.72;
      batchStaticSubtree(strutWrap, {
        preserveVertexColors: true,
        disposableGeometries: geometries,
      });

      const skidBeamWrap = new THREE.Group();
      footPivot.add(skidBeamWrap);
      const skidBeamGeo = trackGeo(createChamferedBoxGeo(0.18, 0.072, 2.38, 0.015, 2), 0.56);
      const skidTipGeo = trackGeo(createChamferedBoxGeo(0.18, 0.056, 0.38, 0.012, 2), 0.52);
      addMesh(skidBeamWrap, skidBeamGeo, brushedSilverMat, true, true);
      const tipFwd = addMesh(skidBeamWrap, skidTipGeo, brushedSilverMat, true, true);
      tipFwd.position.set(0, 0.06, -1.3);
      tipFwd.rotation.x = 0.34;
      const tipAft = addMesh(skidBeamWrap, skidTipGeo, brushedSilverMat, true, true);
      tipAft.position.set(0, 0.04, 1.3);
      tipAft.rotation.x = -0.26;
      batchStaticSubtree(skidBeamWrap, {
        preserveVertexColors: true,
        disposableGeometries: geometries,
      }); // Shadow caster #4 (port) & #5 (starboard)

      const skidSoleGeo = trackGeo(new THREE.BoxGeometry(0.21, 0.024, 2.42), 0.52);
      const sole = addMesh(footPivot, skidSoleGeo, rubberMat, false, true);
      sole.position.set(0, -0.048, 0); // Bottom at -0.060 -> world y = 0.88 - 0.82 - 0.06 = 0.000
    }

    return { pivot, footPivot };
  };

  const portSkid = buildMainSkid(-1);
  const stbdSkid = buildMainSkid(1);

  // =========================================================================
  // 7. Moving Elevons, Dorsal Rudder & Gold Anti-Servo Trim Tab
  // =========================================================================
  const buildElevon = (side: -1 | 1): THREE.Group => {
    const label = side < 0 ? 'port' : 'stbd';
    const pivot = new THREE.Group();
    pivot.name = `sol_drifter_${label}_elevon_pivot`;
    pivot.rotation.order = 'ZYX';
    const spanOffset = 2.02;
    const worldX = side * (WING_ROOT_X + spanOffset);
    const worldY = WING_ROOT_Y + Math.sin(WING_DIHEDRAL_RAD) * spanOffset;
    const worldZ = 2.68 - 0.66 * (spanOffset / 4.08) + 0.02;
    pivot.position.set(worldX, worldY, worldZ);
    pivot.rotation.set(0, side * WING_TE_SWEEP_RAD, side * WING_DIHEDRAL_RAD);
    group.add(pivot);

    const bladeGeo = trackGeo(createChamferedBoxGeo(2.68, 0.048, 0.34, 0.012, 2), 0.36);
    const blade = addMesh(pivot, bladeGeo, brushedSilverMat, false, true);
    blade.position.set(0, 0, 0.17);
    return pivot;
  };

  const portElevonPivot = buildElevon(-1);
  const stbdElevonPivot = buildElevon(1);

  const rudderPivot = new THREE.Group();
  rudderPivot.name = 'sol_drifter_rudder_pivot';
  rudderPivot.position.set(0, 2.22, 3.24);
  group.add(rudderPivot);

  const rudderBladeGeo = trackGeo(createChamferedBoxGeo(0.088, 1.84, 0.38, 0.016, 2), 0.36);
  const rudderBlade = addMesh(rudderPivot, rudderBladeGeo, brushedSilverMat, false, true);
  rudderBlade.position.set(0, 0, 0.19);

  const rudderTabPivot = new THREE.Group();
  rudderTabPivot.name = 'sol_drifter_rudder_tab_pivot';
  rudderTabPivot.position.set(0, -0.06, 0.38);
  rudderPivot.add(rudderTabPivot);

  if (!isRival) {
    const tabGeo = trackGeo(createChamferedBoxGeo(0.056, 0.86, 0.14, 0.012, 2), 0.35);
    const tabMesh = addMesh(rudderTabPivot, tabGeo, goldAccentMat, false, true);
    tabMesh.position.set(0, 0, 0.07);
  }

  // =========================================================================
  // 8. Twin Coupled Gimbaled Thruster Nozzles (Vectoring Shrouds + Glow Cores)
  // =========================================================================
  const nozzleGimbalPivot = new THREE.Group();
  nozzleGimbalPivot.name = 'sol_drifter_nozzle_gimbal_pivot';
  nozzleGimbalPivot.position.set(0, 0.98, 3.74);
  group.add(nozzleGimbalPivot);

  const shroudWrap = new THREE.Group();
  nozzleGimbalPivot.add(shroudWrap);
  const coreWrap = new THREE.Group();
  nozzleGimbalPivot.add(coreWrap);

  const nozzleOuterGeo = trackGeo(new THREE.CylinderGeometry(0.32, 0.38, 0.56, 28, 2, true), 0.55);
  nozzleOuterGeo.rotateX(Math.PI * 0.5);
  const nozzleLipGeo = trackGeo(new THREE.TorusGeometry(0.34, 0.032, 12, 32), 0.45);
  const petalGeo = trackGeo(createChamferedBoxGeo(0.11, 0.026, 0.32, 0.007, 1), 0.48);
  const nozzleCoreGeo = trackGeo(new THREE.CircleGeometry(0.27, 24), 0.18);

  for (const side of [-1, 1] as const) {
    const ox = side * 0.52;
    const outer = addMesh(shroudWrap, nozzleOuterGeo, darkTrimMat, false, true);
    outer.position.set(ox, 0, 0.24);
    const lip = addMesh(shroudWrap, nozzleLipGeo, darkTrimMat, false, true);
    lip.position.set(ox, 0, 0.52);

    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const petal = addMesh(shroudWrap, petalGeo, darkTrimMat, false, true);
      petal.position.set(ox + Math.cos(ang) * 0.35, Math.sin(ang) * 0.35, 0.36);
      petal.rotation.z = ang + Math.PI * 0.5;
    }

    const core = addMesh(coreWrap, nozzleCoreGeo, exhaustCoreMat, false, false);
    core.position.set(ox, 0, 0.04);
  }

  batchStaticSubtree(shroudWrap, {
    preserveVertexColors: true,
    disposableGeometries: geometries,
  });
  batchStaticSubtree(coreWrap, {
    preserveVertexColors: true,
    disposableGeometries: geometries,
  });

  // Drop references to original geometries already disposed inside batchStaticSubtree
  const liveGeos = new Set<THREE.BufferGeometry>();
  group.traverse((obj) => {
    const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
    if (geo) liveGeos.add(geo);
  });
  for (const g of geometries) {
    if (!liveGeos.has(g)) {
      geometries.delete(g);
    }
  }
  for (const g of liveGeos) {
    geometries.add(g);
  }

  // --- Dynamic Zero-GC State ---
  let disposed = false;
  let gearDeploy = 1;
  let groundPitchRad = 0;
  let groundRollRad = 0;
  let portOffsetY = 0;
  let stbdOffsetY = 0;
  let noseOffsetY = 0;
  let simClock = 0;
  let lastThrottle = 0.25;

  function applyGear(): void {
    const d = clamp(finiteOr(gearDeploy, 1), 0, 1);
    const e = smoothstep01(0, 1, d);
    const conformW = smoothstep01(0.65, 1.0, d);
    const pTilt = clamp(finiteOr(groundPitchRad, 0), -SKID_MAX_TILT_RAD, SKID_MAX_TILT_RAD) * conformW;
    const rTilt = clamp(finiteOr(groundRollRad, 0), -SKID_MAX_TILT_RAD, SKID_MAX_TILT_RAD) * conformW;
    const pOff = clamp(finiteOr(portOffsetY, 0), -SKID_MAX_OLEO_OFFSET, SKID_MAX_OLEO_OFFSET) * conformW;
    const sOff = clamp(finiteOr(stbdOffsetY, 0), -SKID_MAX_OLEO_OFFSET, SKID_MAX_OLEO_OFFSET) * conformW;
    const nOff = clamp(finiteOr(noseOffsetY, 0), -SKID_MAX_OLEO_OFFSET, SKID_MAX_OLEO_OFFSET) * conformW;

    const showGear = d > 0.02;
    noseGearPivot.visible = showGear;
    portSkid.pivot.visible = showGear;
    stbdSkid.pivot.visible = showGear;

    // Nose gear swings aft and compresses cleanly into forward belly bay
    noseGearPivot.position.set(0, lerp(0.92, NOSE_GEAR_PIVOT_Y, e), lerp(-2.4, NOSE_GEAR_PIVOT_Z, e));
    noseGearPivot.rotation.set(lerp(-1.35, 0, e), 0, 0);
    noseSkidFootPivot.position.set(0, lerp(-0.22, NOSE_FOOT_DEPLOY_Y + nOff, e), 0);
    noseSkidFootPivot.rotation.set(pTilt, 0, rTilt);

    // Main skids swing inward & upward under wing root fairings
    portSkid.pivot.position.set(
      lerp(-1.12, -MAIN_GEAR_PIVOT_X, e),
      lerp(0.96, MAIN_GEAR_PIVOT_Y, e),
      lerp(0.76, MAIN_GEAR_PIVOT_Z, e)
    );
    portSkid.pivot.rotation.set(0, 0, lerp(1.18, 0, e));
    portSkid.footPivot.position.set(0, lerp(-0.24, MAIN_FOOT_DEPLOY_Y + pOff, e), 0);
    portSkid.footPivot.rotation.set(pTilt, 0, rTilt);

    stbdSkid.pivot.position.set(
      lerp(1.12, MAIN_GEAR_PIVOT_X, e),
      lerp(0.96, MAIN_GEAR_PIVOT_Y, e),
      lerp(0.76, MAIN_GEAR_PIVOT_Z, e)
    );
    stbdSkid.pivot.rotation.set(0, 0, lerp(-1.18, 0, e));
    stbdSkid.footPivot.position.set(0, lerp(-0.24, MAIN_FOOT_DEPLOY_Y + sOff, e), 0);
    stbdSkid.footPivot.rotation.set(pTilt, 0, rTilt);
  }

  function applyHatch(openAmount: number): void {
    const h = clamp(finiteOr(openAmount, 0), 0, 1);
    const canopyEase = smoothstep01(0.05, 1.0, h);
    const hatchEase = smoothstep01(0.0, 0.55, h);
    const theta = canopyEase * CANOPY_MAX_OPEN_RAD;
    canopyPivot.rotation.x = theta;

    // Exact top-lug tracking in craft frame (pure scalar trig, zero GC)
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const topY = CANOPY_HINGE_Y + STRUT_TOP_LOCAL_Y * cosT - STRUT_TOP_LOCAL_Z * sinT;
    const topZ = CANOPY_HINGE_Z + STRUT_TOP_LOCAL_Y * sinT + STRUT_TOP_LOCAL_Z * cosT;
    const dy = topY - STRUT_BASE_Y;
    const dz = topZ - STRUT_BASE_Z;
    const len = Math.max(0.05, Math.hypot(dy, dz));
    canopyStrutPair.position.set(0, (STRUT_BASE_Y + topY) * 0.5, (STRUT_BASE_Z + topZ) * 0.5);
    canopyStrutPair.scale.set(1, len, 1);
    canopyStrutPair.rotation.set(Math.atan2(dz, dy), 0, 0);

    // Port gullwing boarding hatch swings outward (-X) and upward
    hatchPivot.rotation.z = -hatchEase * HATCH_MAX_OPEN_RAD;
  }

  function applyControlSurfaces(pitch: number, roll: number, yaw: number): void {
    const p = clamp(finiteOr(pitch, 0), -1, 1);
    const r = clamp(finiteOr(roll, 0), -1, 1);
    const y = clamp(finiteOr(yaw, 0), -1, 1);

    // Positive pitch -> trailing edge UP (-X); positive roll -> right wing down (stbd UP, port DOWN)
    portElevonPivot.rotation.x = clamp(-p + r, -1, 1) * MAX_ELEVON_RAD;
    stbdElevonPivot.rotation.x = clamp(-p - r, -1, 1) * MAX_ELEVON_RAD;

    rudderPivot.rotation.y = -y * MAX_RUDDER_RAD;
    rudderTabPivot.rotation.y = y * MAX_RUDDER_TAB_RAD;

    nozzleGimbalPivot.rotation.x = -p * MAX_NOZZLE_GIMBAL_RAD;
    nozzleGimbalPivot.rotation.y = y * MAX_NOZZLE_GIMBAL_RAD;
  }

  // Initialize cleanly to resting parked pose (gear deployed flush at y = 0, hatch sealed, neutral controls)
  applyGear();
  applyHatch(0);
  applyControlSurfaces(0, 0, 0);

  return {
    group,
    weatheringUniforms,
    nodes: {
      canopyPivot,
      canopyStrutPair,
      hatchPivot,
      noseGearPivot,
      noseSkidFootPivot,
      portSkidPivot: portSkid.pivot,
      portSkidFootPivot: portSkid.footPivot,
      stbdSkidPivot: stbdSkid.pivot,
      stbdSkidFootPivot: stbdSkid.footPivot,
      portElevonPivot,
      stbdElevonPivot,
      rudderPivot,
      rudderTabPivot,
      nozzleGimbalPivot,
    },

    setGearDeploy(deploy: number, nextPitchRad?: number, nextRollRad?: number): void {
      if (disposed) return;
      gearDeploy = clamp(finiteOr(deploy, 1), 0, 1);
      if (nextPitchRad !== undefined) {
        groundPitchRad = finiteOr(nextPitchRad, 0);
      }
      if (nextRollRad !== undefined) {
        groundRollRad = finiteOr(nextRollRad, 0);
      }
      applyGear();
    },

    setTerrainConform(
      nextPitchRad: number,
      nextRollRad: number,
      nextPortOffsetY?: number,
      nextStbdOffsetY?: number,
      nextNoseOffsetY?: number
    ): void {
      if (disposed) return;
      groundPitchRad = finiteOr(nextPitchRad, 0);
      groundRollRad = finiteOr(nextRollRad, 0);
      if (nextPortOffsetY !== undefined) portOffsetY = finiteOr(nextPortOffsetY, 0);
      if (nextStbdOffsetY !== undefined) stbdOffsetY = finiteOr(nextStbdOffsetY, 0);
      if (nextNoseOffsetY !== undefined) noseOffsetY = finiteOr(nextNoseOffsetY, 0);
      applyGear();
    },

    setHatchOpen(open: number): void {
      if (disposed) return;
      applyHatch(open);
    },

    setControlSurfaces(pitch: number, roll: number, yaw: number): void {
      if (disposed) return;
      applyControlSurfaces(pitch, roll, yaw);
    },

    update(dt: number, simTime?: number, throttle?: number): void {
      if (disposed) return;
      const safeDt = Math.max(0, finiteOr(dt, 0));
      simClock = simTime !== undefined && Number.isFinite(simTime) ? simTime : simClock + safeDt;
      if (throttle !== undefined && Number.isFinite(throttle)) {
        lastThrottle = clamp(throttle, 0, 1);
      }
      // Disciplined retro-1979 strobe & exhaust core modulation (zero GC, strictly < 0.94 bloom)
      const pulse = 0.5 + 0.5 * Math.sin(simClock * 3.8);
      amberBeaconMat.emissiveIntensity = Math.min(MAX_EMISSIVE, 0.52 + pulse * 0.26);
      const thrShimmer = 0.95 + 0.05 * Math.sin(simClock * 17.3);
      exhaustCoreMat.emissiveIntensity = Math.min(
        MAX_EMISSIVE,
        (0.2 + lastThrottle * 0.62) * thrShimmer
      );
    },

    getDrawableCount(): number {
      return countDrawableObjects(group);
    },

    getShadowCasterCount(): number {
      return countShadowCasters(group);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const geo of geometries) {
        geo.dispose();
      }
      for (const mat of materials) {
        mat.dispose();
      }
      if (solTex) {
        releaseSolPanelTextures();
      }
      geometries.clear();
      materials.clear();
    },
  };
}
