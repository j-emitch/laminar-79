import * as THREE from 'three';
import { batchStaticSubtree } from '../../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../../sim/craftSpecs';
import { clamp, lerp, smoothstep } from '../../sim/math';
import { bakeVertexCreviceAO } from '../ambientOcclusion';
import {
  applyCraftWeathering,
  createCraftWeatheringUniforms,
  type CraftWeatherableMaterial,
  type CraftWeatheringUniforms,
} from './craftWeathering';

/** Hard drawable budget for the CHRONOS-X hero exterior. */
export const CHRONOS_EXTERIOR_MAX_DRAWABLES = 32;
/** Minimum shadow-casting meshes required for crisp ground contact shadows. */
export const CHRONOS_EXTERIOR_MIN_SHADOW_CASTERS = 2;
/** Maximum shadow-casting meshes allowed within budget. */
export const CHRONOS_EXTERIOR_MAX_SHADOW_CASTERS = 6;

const WING_HALF_SPAN_M = CRAFT_SPECS.chronos_dart.wingspan * 0.5; // 5.10 m
const CANOPY_SLIDE_DIST_M = 1.35;
const AIRLOCK_HATCH_MAX_RAD = 0.78;
const HULL_STANCE_LIFT_Y = 0.24;
const GEAR_NOSE_PIVOT_Y = 0.80;
const GEAR_NOSE_PIVOT_Z = -3.75;
const GEAR_MAIN_PIVOT_X = 1.12;
const GEAR_MAIN_PIVOT_Y = 0.80;
const GEAR_MAIN_PIVOT_Z = 1.18;

const MAX_CANARD_PITCH_RAD = 0.34;
const MAX_CANARD_ROLL_RAD = 0.16;
const MAX_ELEVON_RAD = 0.38;
const MAX_HYDROFOIL_PITCH_RAD = 0.36;
const MAX_HYDROFOIL_ROLL_RAD = 0.24;
const MAX_HYDROFOIL_SHOCK_DROP_M = 0.14;
const MAX_LOUVER_OPEN_RAD = 0.52;
const MAX_NOZZLE_PITCH_RAD = 0.22;
const MAX_NOZZLE_YAW_RAD = 0.20;

/**
 * Configuration options for {@link createChronosExterior}.
 */
export interface ChronosExteriorOptions {
  /**
   * Optional shared weathering uniform container so all four craft share a
   * single live weather state and `'craft-weather-pbr-v1'` WebGL2 program.
   */
  weatheringUniforms?: CraftWeatheringUniforms;
  /**
   * Strength `[0..1]` passed to {@link bakeVertexCreviceAO} for static hull
   * seam and underside occlusion. Defaults to `0.62`.
   */
  creviceAOStrength?: number;
  /**
   * Build detail level: `'hero'` (default, full cockpit/gear/hatch/louvers) or
   * `'rival'` (~17 dc, `castShadow = false`, full PBR hull + weathering + glass).
   */
  lod?: 'hero' | 'rival';
}

/**
 * Articulated hero exterior handle for the Tier 4 CHRONOS-X forward-swept
 * waverider (`chronos_dart`).
 */
export interface ChronosExteriorHandle {
  /** Root `THREE.Group` (nose points along `-Z`, dorsal `+Y`, landing pads at `y = 0`). */
  group: THREE.Group;
  /** Shared weathering uniform block bound to all weathered hull/trim/glass materials. */
  weatheringUniforms: CraftWeatheringUniforms;
  /** All PBR materials patched with `applyCraftWeathering`. */
  weatheredMaterials: readonly CraftWeatherableMaterial[];
  /** Surviving shadow-casting meshes after static subtree batching (`2..6`). */
  shadowCasters: readonly THREE.Mesh[];
  /** Deploy (`1`) or retract (`0`) the articulated tri-gear landing skids. */
  setGearDeploy(deploy: number): void;
  /** Tilt deployed landing skid shoes flush with terrain slope and apply per-leg oleo offsets `[port, starboard, nose]` (m). */
  setTerrainConform(pitchRad: number, rollRad: number, offsets?: readonly number[]): void;
  /** Open (`1`) or close (`0`) the forward-sliding canopy rail, dorsal airlock hatch, and boarding rails. */
  setHatchOpen(open: number): void;
  /**
   * Drive articulated canards, trailing elevons, shock-wave hydrofoil strakes,
   * thermal louvers, and twin vectored nozzles. Zero heap allocations.
   * All control inputs are clamped to `[-1, 1]`; `shockTrim` defaults to `0` (`[0, 1]`).
   */
  setControlSurfaces(pitch: number, roll: number, yaw: number, shockTrim?: number): void;
  /**
   * Advance subtle zero-GC idle animations (cockpit emerald boot sweep bar and
   * low-amplitude diffuser pulse).
   */
  update(dt: number, simTime: number): void;
  /** Idempotently dispose all surviving geometries, materials, and scene children. */
  dispose(): void;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

const MAX_PAD_TILT_RAD = 0.28;
const MAX_OLEO_OFFSET_M = 0.16;

interface ChronosPanelTextureSet {
  albedoTex: THREE.DataTexture;
  roughnessTex: THREE.DataTexture;
  normalTex: THREE.DataTexture;
}

let cachedChronosTexSet: ChronosPanelTextureSet | null = null;
let chronosTexRefCount = 0;

function hash2i(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0;
  n = ((n ^ (n >> 13)) * 1274126177) | 0;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

/**
 * DOM-free 256×256 procedural supersonic carbon-weave & titanium panel maps
 * (neutral-cool albedo preserving slate/titanium/emerald colors, satin
 * roughness `0.80..1.0`, and tangent-space panel seam + fastener normal map).
 */
function createChronosPanelTextures(): ChronosPanelTextureSet {
  const size = 256;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const cell = 32;

  for (let y = 0; y < size; y++) {
    const py = y % cell;
    const tileY = (y / cell) | 0;
    for (let x = 0; x < size; x++) {
      const px = x % cell;
      const tileX = (x / cell) | 0;
      const pIdx = y * size + x;
      const idx = pIdx * 4;

      const panelHash = hash2i(tileX + 23, tileY + 5);
      // Subtle supersonic diagonal carbon-weave twill micro-pattern
      const twill = ((x + y) & 3) < 2 ? 0.03 : -0.025;
      const fine = (hash2i(x, y) - 0.5) * 0.04;
      const onSeam = px === 0 || py === 0;
      const onBevel = px === 1 || py === 1;
      const isRivet =
        (px === 3 || px === cell - 3) && (py === 3 || py === cell - 3 || py === cell / 2) ||
        (py === 3 || py === cell - 3) && px === cell / 2;

      let lum = 0.90 + (panelHash - 0.5) * 0.07 + twill + fine;
      let rFactor = 0.86 + (panelHash - 0.5) * 0.08 - twill * 0.8;
      let h = 0.56 + (panelHash - 0.5) * 0.06 + twill * 1.4 + fine * 0.3;

      if (onSeam) {
        lum = 0.44;
        rFactor = 1.0;
        h = 0.08;
      } else if (onBevel) {
        lum = Math.min(1.0, lum + 0.06);
        rFactor = Math.max(0.80, rFactor - 0.05);
        h = 0.72;
      } else if (isRivet) {
        lum = 0.62;
        rFactor = 0.94;
        h = 0.24;
      }

      heights[pIdx] = h;
      albedoData[idx] = clamp(Math.round(lum * 244), 0, 255);
      albedoData[idx + 1] = clamp(Math.round(lum * 252), 0, 255);
      albedoData[idx + 2] = clamp(Math.round(lum * 250), 0, 255);
      albedoData[idx + 3] = 255;

      const rg = clamp(Math.round(rFactor * 255), 0, 255);
      roughData[idx] = rg;
      roughData[idx + 1] = rg;
      roughData[idx + 2] = rg;
      roughData[idx + 3] = 255;
    }
  }

  const strength = 2.6;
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

  const configure = (tex: THREE.DataTexture, isColor: boolean): THREE.DataTexture => {
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.repeat.set(3, 3);
    tex.needsUpdate = true;
    return tex;
  };

  return {
    albedoTex: configure(new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat), true),
    roughnessTex: configure(new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat), false),
    normalTex: configure(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat), false),
  };
}

function acquireChronosPanelTextures(): ChronosPanelTextureSet {
  if (!cachedChronosTexSet) {
    cachedChronosTexSet = createChronosPanelTextures();
  }
  chronosTexRefCount++;
  return cachedChronosTexSet;
}

function releaseChronosPanelTextures(): void {
  if (chronosTexRefCount <= 0) return;
  chronosTexRefCount--;
  if (chronosTexRefCount === 0 && cachedChronosTexSet) {
    cachedChronosTexSet.albedoTex.dispose();
    cachedChronosTexSet.roughnessTex.dispose();
    cachedChronosTexSet.normalTex.dispose();
    cachedChronosTexSet = null;
  }
}

/**
 * Build a closed or open lofted quad-strip mesh with outward CCW winding and
 * normalized UVs so AO baking and surface normals stay clean.
 */
function buildLoftedQuadStrip(
  sections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>,
  closeLoop: boolean,
  capStart: boolean,
  capEnd: boolean
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const sCount = sections.length;
  const ringCount = sections[0].length;
  const sDenom = Math.max(1, sCount - 1);
  const rDenom = closeLoop ? ringCount : Math.max(1, ringCount - 1);

  const pushTri = (
    a: readonly [number, number, number],
    ua: number,
    va: number,
    b: readonly [number, number, number],
    ub: number,
    vb: number,
    c: readonly [number, number, number],
    uc: number,
    vc: number
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua, va, ub, vb, uc, vc);
  };

  for (let s = 0; s < sCount - 1; s++) {
    const r0 = sections[s];
    const r1 = sections[s + 1];
    const v0 = s / sDenom;
    const v1 = (s + 1) / sDenom;
    const edgeCount = closeLoop ? ringCount : ringCount - 1;
    for (let i = 0; i < edgeCount; i++) {
      const ni = (i + 1) % ringCount;
      const u0 = i / rDenom;
      const u1 = (i + 1) / rDenom;
      const a = r0[i];
      const b = r0[ni];
      const c = r1[ni];
      const d = r1[i];
      // CCW outward winding for rings ordered CW when viewed from +Z toward -Z.
      pushTri(a, u0, v0, c, u1, v1, b, u1, v0);
      pushTri(a, u0, v0, d, u0, v1, c, u1, v1);
    }
  }

  if (capStart && sCount > 0 && ringCount >= 3) {
    const r0 = sections[0];
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < ringCount; i++) {
      cx += r0[i][0];
      cy += r0[i][1];
      cz += r0[i][2];
    }
    const center: readonly [number, number, number] = [
      cx / ringCount,
      cy / ringCount,
      cz / ringCount,
    ];
    for (let i = 0; i < ringCount; i++) {
      const ni = (i + 1) % ringCount;
      pushTri(center, 0.5, 0.5, r0[i], i / rDenom, 0, r0[ni], (i + 1) / rDenom, 0);
    }
  }

  if (capEnd && sCount > 0 && ringCount >= 3) {
    const rN = sections[sCount - 1];
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < ringCount; i++) {
      cx += rN[i][0];
      cy += rN[i][1];
      cz += rN[i][2];
    }
    const center: readonly [number, number, number] = [
      cx / ringCount,
      cy / ringCount,
      cz / ringCount,
    ];
    for (let i = 0; i < ringCount; i++) {
      const ni = (i + 1) % ringCount;
      pushTri(center, 0.5, 0.5, rN[ni], (i + 1) / rDenom, 1, rN[i], i / rDenom, 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Mirror a non-indexed BufferGeometry across the YZ plane (`x -> -x`) while
 * flipping triangle winding so CCW outward normals remain intact.
 */
function mirrorGeometryX(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const src = geo.index ? geo.toNonIndexed() : geo;
  const pos = src.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setX(i, -pos.getX(i));
  }
  const uv = src.getAttribute('uv') as THREE.BufferAttribute | undefined;
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const bx = pos.getX(i + 1);
    const by = pos.getY(i + 1);
    const bz = pos.getZ(i + 1);
    pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
    pos.setXYZ(i + 2, bx, by, bz);
    if (uv) {
      const bu = uv.getX(i + 1);
      const bv = uv.getY(i + 1);
      uv.setXY(i + 1, uv.getX(i + 2), uv.getY(i + 2));
      uv.setXY(i + 2, bu, bv);
    }
  }
  pos.needsUpdate = true;
  if (uv) uv.needsUpdate = true;
  src.computeVertexNormals();
  if (src !== geo) geo.dispose();
  return src;
}

/**
 * Taper an extruded airfoil/fin thickness smoothly along its span axis so
 * leading/trailing surfaces read as razor supersonic blades.
 */
function taperExtrudeThickness(
  geo: THREE.BufferGeometry,
  spanAxis: 'x' | 'y',
  spanStart: number,
  spanEnd: number,
  thickAxis: 'x' | 'y' | 'z',
  midVal: number,
  rootScale: number,
  tipScale: number
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const invSpan = Math.abs(spanEnd - spanStart) > 1e-5 ? 1 / (spanEnd - spanStart) : 0;
  for (let i = 0; i < pos.count; i++) {
    const spanVal = spanAxis === 'x' ? Math.abs(pos.getX(i)) : pos.getY(i);
    const t = clamp((spanVal - spanStart) * invSpan, 0, 1);
    const scale = lerp(rootScale, tipScale, t);
    if (thickAxis === 'x') {
      pos.setX(i, midVal + (pos.getX(i) - midVal) * scale);
    } else if (thickAxis === 'y') {
      pos.setY(i, midVal + (pos.getY(i) - midVal) * scale);
    } else {
      pos.setZ(i, midVal + (pos.getZ(i) - midVal) * scale);
    }
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

type Vec3Tuple = readonly [number, number, number];

function subdivideClosedRingChaikin(
  ring: ReadonlyArray<Vec3Tuple>,
  passes: number,
  sharpMask?: ReadonlySet<number>
): Vec3Tuple[] {
  let cur: Vec3Tuple[] = ring.map((p) => [p[0], p[1], p[2]]);
  for (let pass = 0; pass < passes; pass++) {
    const n = cur.length;
    const next: Vec3Tuple[] = [];
    for (let i = 0; i < n; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % n];
      const wA = pass === 0 && sharpMask?.has(i) ? 0.14 : 0.25;
      const wB = pass === 0 && sharpMask?.has((i + 1) % n) ? 0.14 : 0.25;
      next.push([
        lerp(a[0], b[0], wA),
        lerp(a[1], b[1], wA),
        lerp(a[2], b[2], wA),
      ]);
      next.push([
        lerp(b[0], a[0], wB),
        lerp(b[1], a[1], wB),
        lerp(b[2], a[2], wB),
      ]);
    }
    cur = next;
  }
  return cur;
}

function subdivideSectionsSmooth(
  sections: ReadonlyArray<ReadonlyArray<Vec3Tuple>>,
  ringPasses: number,
  axialSubdiv: number,
  sharpMask?: ReadonlySet<number>
): Vec3Tuple[][] {
  const smoothedRings = sections.map((r) => subdivideClosedRingChaikin(r, ringPasses, sharpMask));
  if (axialSubdiv <= 1 || smoothedRings.length < 2) return smoothedRings;
  const out: Vec3Tuple[][] = [];
  for (let s = 0; s < smoothedRings.length - 1; s++) {
    const r0 = smoothedRings[s];
    const r1 = smoothedRings[s + 1];
    const steps = axialSubdiv;
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const ring: Vec3Tuple[] = [];
      for (let i = 0; i < r0.length; i++) {
        ring.push([
          lerp(r0[i][0], r1[i][0], t),
          lerp(r0[i][1], r1[i][1], t),
          lerp(r0[i][2], r1[i][2], t),
        ]);
      }
      out.push(ring);
    }
  }
  out.push(smoothedRings[smoothedRings.length - 1]);
  return out;
}

function smoothCanopySections(
  sections: ReadonlyArray<ReadonlyArray<Vec3Tuple>>,
  archPasses: number,
  axialSubdiv: number
): Vec3Tuple[][] {
  // Original ring order: [0:crown, 1:stbdMid, 2:stbdSill, 3:portSill, 4:portMid]
  // Smooth the open arch [portSill, portMid, crown, stbdMid, stbdSill] keeping sills pinned.
  const smoothArchRing = (r: ReadonlyArray<Vec3Tuple>): Vec3Tuple[] => {
    let arch: Vec3Tuple[] = [r[3], r[4], r[0], r[1], r[2]];
    for (let p = 0; p < archPasses; p++) {
      const next: Vec3Tuple[] = [arch[0]];
      for (let i = 0; i < arch.length - 1; i++) {
        const a = arch[i];
        const b = arch[i + 1];
        if (i > 0) {
          next.push([lerp(a[0], b[0], 0.25), lerp(a[1], b[1], 0.25), lerp(a[2], b[2], 0.25)]);
        }
        if (i < arch.length - 2) {
          next.push([lerp(a[0], b[0], 0.75), lerp(a[1], b[1], 0.75), lerp(a[2], b[2], 0.75)]);
        }
      }
      next.push(arch[arch.length - 1]);
      arch = next;
    }
    // Matches original CW order (viewed from +Z toward -Z): portSill -> portMid -> crown -> stbdMid -> stbdSill.
    return arch;
  };

  const rings = sections.map(smoothArchRing);
  if (axialSubdiv <= 1 || rings.length < 2) return rings;
  const out: Vec3Tuple[][] = [];
  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    for (let k = 0; k < axialSubdiv; k++) {
      const t = k / axialSubdiv;
      out.push(
        r0.map((p, i) => [lerp(p[0], r1[i][0], t), lerp(p[1], r1[i][1], t), lerp(p[2], r1[i][2], t)])
      );
    }
  }
  out.push(rings[rings.length - 1]);
  return out;
}

/**
 * Build a chamfered box with exact outer dimensions `(w, h, d)` centered at origin.
 */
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

/**
 * Build the upgraded Tier 4 **CHRONOS-X** (`chronos_dart`) forward-swept
 * waverider hero exterior with shared dynamic weathering, baked vertex crevice
 * AO, batched static subtrees, articulated tri-gear skids, forward-sliding
 * canopy + dorsal airlock hatch, articulating shock-wave hydrofoil strakes,
 * thermal louvers, canards, elevons, and vectored nozzles.
 *
 * Hard budgets:
 * - `<= 32` total drawables (`meshes + instancedMeshes`)
 * - `2–6` shadow-casting meshes
 * - Zero per-frame heap allocations in articulation and `update()`
 * - Clean idempotent `dispose()`
 */
export function createChronosExterior(
  options: ChronosExteriorOptions = {}
): ChronosExteriorHandle {
  const spec = CRAFT_SPECS.chronos_dart;
  const isRival = options.lod === 'rival';
  const weatheringUniforms = options.weatheringUniforms ?? createCraftWeatheringUniforms();
  const aoStrength = clamp(finiteOr(options.creviceAOStrength ?? 0.62, 0.62), 0, 1);

  const group = new THREE.Group();
  group.name = 'chronos_exterior';

  const hullRoot = new THREE.Group();
  hullRoot.name = 'chronos_hull_root';
  group.add(hullRoot);

  // Lifts body/wings/canopy/fins/nozzles +0.24 m above y=0 while keeping hullRoot.position.y=0
  // for mountChronosDart water-hover offsets and gear pivots grounded at y=0.00 m.
  const hullLiftGroup = new THREE.Group();
  hullLiftGroup.name = 'chronos_hull_lift';
  hullLiftGroup.position.y = HULL_STANCE_LIFT_Y;
  hullRoot.add(hullLiftGroup);

  const mats: THREE.Material[] = [];
  const weatheredMaterials: CraftWeatherableMaterial[] = [];
  const mergedGeos = new Set<THREE.BufferGeometry>();
  const sharedGeos = new Set<THREE.BufferGeometry>();

  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };
  const weatherMat = <T extends CraftWeatherableMaterial>(m: T): T => {
    applyCraftWeathering(m, weatheringUniforms);
    weatheredMaterials.push(m);
    mats.push(m);
    return m;
  };
  const prepAO = <T extends THREE.BufferGeometry>(geo: T, strength = aoStrength): T => {
    bakeVertexCreviceAO(geo, strength, {
      writeAAO: true,
      writeColor: true,
      multiplyExistingColor: true,
      baseWeight: 0.24,
      baseBand: 0.26,
      minAO: 0.28,
    });
    return geo;
  };
  const trackSharedGeo = <T extends THREE.BufferGeometry>(geo: T): T => {
    sharedGeos.add(geo);
    return geo;
  };

  // =========================================================================
  // Materials: dark carbon-slate + brushed titanium + anodized emerald-titanium
  // All weathered materials share `'craft-weather-pbr-v1'`; emissive <= 0.78.
  // =========================================================================
  const { albedoTex, roughnessTex, normalTex } = acquireChronosPanelTextures();
  const hullNormalScale = new THREE.Vector2(0.44, 0.44);
  const trimNormalScale = new THREE.Vector2(0.38, 0.38);

  const carbonSlateMat = weatherMat(
    new THREE.MeshStandardMaterial({
      color: 0x182528,
      map: albedoTex,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: hullNormalScale,
      metalness: 0.70,
      roughness: 0.46,
      envMapIntensity: 0.58,
      vertexColors: true,
    })
  );
  const brushedTitaniumMat = weatherMat(
    new THREE.MeshStandardMaterial({
      color: 0x70827e,
      map: albedoTex,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: hullNormalScale,
      metalness: 0.80,
      roughness: 0.44,
      envMapIntensity: 0.64,
      vertexColors: true,
    })
  );
  const emeraldTrimMat = weatherMat(
    new THREE.MeshStandardMaterial({
      color: 0x1fb382,
      map: albedoTex,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: trimNormalScale,
      metalness: 0.72,
      roughness: 0.42,
      envMapIntensity: 0.60,
      vertexColors: true,
    })
  );
  const satinCavityMat = weatherMat(
    new THREE.MeshStandardMaterial({
      color: 0x0c1313,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: trimNormalScale,
      metalness: 0.28,
      roughness: 0.78,
      envMapIntensity: 0.24,
      vertexColors: true,
    })
  );
  const canopyGlassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: spec.canopyTintHex, // 0x1e6e58 emerald prism glass
      emissive: 0x0a2e24,
      emissiveIntensity: 0.18,
      metalness: 0.22,
      roughness: 0.28,
      clearcoat: 0.65,
      clearcoatRoughness: 0.22,
      transparent: true,
      opacity: 0.52,
      envMapIntensity: 0.68,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  const emeraldGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2de09f,
      emissive: 0x26e29d,
      emissiveIntensity: 0.58,
      metalness: 0.22,
      roughness: 0.44,
    })
  );
  const cyanGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x18c6d8,
      emissive: 0x14b8cc,
      emissiveIntensity: 0.46,
      metalness: 0.22,
      roughness: 0.44,
    })
  );
  const navPortMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe85842,
      emissive: 0xe85842,
      emissiveIntensity: 0.72,
      metalness: 0.12,
      roughness: 0.44,
    })
  );
  const navStbdMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x38f8b0,
      emissive: 0x38f8b0,
      emissiveIntensity: 0.72,
      metalness: 0.12,
      roughness: 0.44,
    })
  );

  // Helpers assigning exact shadow flags so static buckets merge tightly (0 casters in rival LOD).
  const addHullMesh = (
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = !isRival && castShadow;
    mesh.receiveShadow = receiveShadow;
    parent.add(mesh);
    return mesh;
  };

  // =========================================================================
  // 1. FORWARD-SWEPT LIFTING-BODY FUSELAGE (nose z = -5.85 -> nozzle deck +4.58)
  // =========================================================================
  const noseSections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
    [
      [0.0, 0.76, -5.85],
      [0.07, 0.74, -5.82],
      [0.10, 0.72, -5.80],
      [0.07, 0.68, -5.80],
      [0.0, 0.66, -5.82],
      [-0.07, 0.68, -5.80],
      [-0.10, 0.72, -5.80],
      [-0.07, 0.74, -5.82],
    ],
    [
      [0.0, 0.90, -5.05],
      [0.18, 0.86, -5.05],
      [0.28, 0.79, -5.05],
      [0.18, 0.66, -5.05],
      [0.0, 0.62, -5.05],
      [-0.18, 0.66, -5.05],
      [-0.28, 0.79, -5.05],
      [-0.18, 0.86, -5.05],
    ],
    [
      [0.0, 1.08, -3.95],
      [0.34, 1.04, -3.95],
      [0.52, 0.92, -3.95],
      [0.36, 0.64, -3.95],
      [0.0, 0.56, -3.95],
      [-0.36, 0.64, -3.95],
      [-0.52, 0.92, -3.95],
      [-0.34, 1.04, -3.95],
    ],
    [
      [0.0, 1.18, -3.05],
      [0.46, 1.16, -3.05],
      [0.72, 0.98, -3.05],
      [0.54, 0.60, -3.05],
      [0.0, 0.52, -3.05],
      [-0.54, 0.60, -3.05],
      [-0.72, 0.98, -3.05],
      [-0.46, 1.16, -3.05],
    ],
    [
      [0.0, 1.24, -2.28],
      [0.56, 1.22, -2.28],
      [0.86, 1.02, -2.28],
      [0.64, 0.56, -2.28],
      [0.0, 0.48, -2.28],
      [-0.64, 0.56, -2.28],
      [-0.86, 1.02, -2.28],
      [-0.56, 1.22, -2.28],
    ],
  ];
  addHullMesh(
    hullLiftGroup,
    prepAO(buildLoftedQuadStrip(subdivideSectionsSmooth(noseSections, 2, 2, new Set([0, 2, 6])), true, true, true)),
    carbonSlateMat,
    true,
    true
  );

  // Dorsal titanium spine & supersonic pitot compression needle.
  const noseSpine = addHullMesh(
    hullLiftGroup,
    prepAO(createChamferedBoxGeo(0.14, 0.045, 1.85, 0.012, 2)),
    brushedTitaniumMat,
    true,
    true
  );
  noseSpine.position.set(0, 0.99, -4.45);
  noseSpine.rotation.x = 0.14;

  const pitotGeo = new THREE.ConeGeometry(0.032, 0.50, 16, 2);
  pitotGeo.rotateX(-Math.PI * 0.5);
  const pitot = addHullMesh(hullLiftGroup, prepAO(pitotGeo), brushedTitaniumMat, true, true);
  pitot.position.set(0, 0.72, -6.08);

  // Recessed canopy rail trough forward of cockpit bulkhead.
  const railTrough = addHullMesh(
    hullLiftGroup,
    prepAO(new THREE.BoxGeometry(1.08, 0.05, 1.56)),
    satinCavityMat,
    false,
    true
  );
  railTrough.position.set(0, 1.19, -3.06);
  railTrough.rotation.x = 0.035;

  // Aft lifting-body fuselage loft (z = -0.32 -> +4.58).
  const aftSections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
    [
      [0.0, 1.44, -0.32],
      [0.58, 1.24, -0.32],
      [0.98, 1.00, -0.32],
      [0.82, 0.50, -0.32],
      [0.0, 0.46, -0.32],
      [-0.82, 0.50, -0.32],
      [-0.98, 1.00, -0.32],
      [-0.58, 1.24, -0.32],
    ],
    [
      [0.0, 1.52, 0.95],
      [0.72, 1.38, 0.95],
      [1.22, 1.04, 0.95],
      [1.08, 0.48, 0.95],
      [0.0, 0.45, 0.95],
      [-1.08, 0.48, 0.95],
      [-1.22, 1.04, 0.95],
      [-0.72, 1.38, 0.95],
    ],
    [
      [0.0, 1.46, 2.55],
      [0.86, 1.38, 2.55],
      [1.46, 1.04, 2.55],
      [1.24, 0.50, 2.55],
      [0.0, 0.48, 2.55],
      [-1.24, 0.50, 2.55],
      [-1.46, 1.04, 2.55],
      [-0.86, 1.38, 2.55],
    ],
    [
      [0.0, 1.32, 4.58],
      [0.96, 1.30, 4.58],
      [1.36, 1.04, 4.58],
      [1.14, 0.58, 4.58],
      [0.0, 0.60, 4.58],
      [-1.14, 0.58, 4.58],
      [-1.36, 1.04, 4.58],
      [-0.96, 1.30, 4.58],
    ],
  ];
  addHullMesh(
    hullLiftGroup,
    prepAO(buildLoftedQuadStrip(subdivideSectionsSmooth(aftSections, 2, 2, new Set([2, 6])), true, true, true)),
    carbonSlateMat,
    true,
    true
  );

  // Dorsal spine fairing + emerald accent line.
  const dorsalSpine = addHullMesh(
    hullLiftGroup,
    prepAO(createChamferedBoxGeo(0.28, 0.14, 3.85, 0.035, 3)),
    carbonSlateMat,
    true,
    true
  );
  dorsalSpine.position.set(0, 1.46, 1.82);
  dorsalSpine.rotation.x = -0.04;

  const dorsalLine = addHullMesh(
    hullLiftGroup,
    new THREE.BoxGeometry(0.045, 0.024, 3.2),
    emeraldGlowMat,
    false,
    false
  );
  dorsalLine.position.set(0, 1.54, 1.85);
  dorsalLine.rotation.x = -0.04;

  // Recessed dorsal airlock service bay cavity sitting beneath the hinged hatch.
  const airlockBay = addHullMesh(
    hullLiftGroup,
    prepAO(new THREE.BoxGeometry(0.56, 0.08, 0.72)),
    satinCavityMat,
    false,
    true
  );
  airlockBay.position.set(0, 1.41, 0.24);

  // Belly bridge floor under cockpit + beveled recessed chin wedge (world y >= 0.72m -> exposes nose strut).
  const bellyBridge = addHullMesh(
    hullLiftGroup,
    prepAO(createChamferedBoxGeo(1.42, 0.18, 2.04, 0.04, 2)),
    carbonSlateMat,
    true,
    true
  );
  bellyBridge.position.set(0, 0.54, -1.30);

  const chinShape = new THREE.Shape();
  chinShape.moveTo(-0.32, -1.02);
  chinShape.lineTo(0.32, -1.02);
  chinShape.lineTo(0.42, 1.02);
  chinShape.lineTo(-0.42, 1.02);
  chinShape.closePath();
  const chinGeo = new THREE.ExtrudeGeometry(chinShape, {
    depth: 0.05,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: 0.022,
    bevelThickness: 0.016,
  });
  chinGeo.rotateX(Math.PI * 0.5);
  chinGeo.translate(0, 0.025, 0);
  const chinWedge = addHullMesh(
    hullLiftGroup,
    prepAO(chinGeo),
    brushedTitaniumMat,
    true,
    true
  );
  // Local y=0.58 => world y=0.82; tilts gently upward forward (+0.04 rad) so lowest corner stays >= 0.73m world.
  chinWedge.position.set(0, 0.58, -3.52);
  chinWedge.rotation.x = 0.04;

  // Cockpit cheek sills, beveled chines, supersonic diverterless intakes, thermal bays & fixed rails.
  const sillGeoShared = trackSharedGeo(prepAO(createChamferedBoxGeo(0.42, 0.72, 2.06, 0.04, 2)));
  const chineGeoShared = trackSharedGeo(prepAO(createChamferedBoxGeo(0.32, 0.22, 2.85, 0.045, 2)));
  const nacelleGeoShared = trackSharedGeo(prepAO(createChamferedBoxGeo(0.68, 0.54, 4.95, 0.075, 3)));
  const intakeLipGeoShared = trackSharedGeo(prepAO(createChamferedBoxGeo(0.64, 0.44, 0.82, 0.055, 3)));
  const intakeMouthGeoShared = trackSharedGeo(prepAO(createChamferedBoxGeo(0.50, 0.30, 0.14, 0.024, 2)));
  for (const side of [-1, 1] as const) {
    const sill = addHullMesh(hullLiftGroup, sillGeoShared, carbonSlateMat, true, true);
    sill.position.set(side * 0.75, 0.87, -1.30);

    const chine = addHullMesh(hullLiftGroup, chineGeoShared, carbonSlateMat, true, true);
    chine.position.set(side * 0.94, 0.96, -1.25);
    chine.rotation.z = side * -0.32;

    const nacelle = addHullMesh(hullLiftGroup, nacelleGeoShared, carbonSlateMat, true, true);
    nacelle.position.set(side * 0.92, 0.78, 1.42);

    const lip = addHullMesh(hullLiftGroup, intakeLipGeoShared, brushedTitaniumMat, true, true);
    lip.position.set(side * 0.96, 0.78, -1.32);
    lip.rotation.y = side * 0.08;

    const mouth = addHullMesh(hullLiftGroup, intakeMouthGeoShared, satinCavityMat, false, true);
    mouth.position.set(side * 0.97, 0.78, -1.70);
    mouth.rotation.y = side * 0.08;

    const intakeTrim = addHullMesh(
      hullLiftGroup,
      new THREE.BoxGeometry(0.036, 0.32, 0.06),
      emeraldGlowMat,
      false,
      false
    );
    intakeTrim.position.set(side * 1.24, 0.78, -1.72);

    const shoulderChevron = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.055, 0.035, 1.72)),
      emeraldTrimMat,
      false,
      true
    );
    shoulderChevron.position.set(side * 0.82, 1.215, -1.28);

    // Dark recessed dorsal thermal radiator bay underneath each articulating louver bank.
    const louverBay = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.52, 0.06, 1.44)),
      satinCavityMat,
      false,
      true
    );
    louverBay.position.set(side * 0.72, 1.32, 2.52);
    louverBay.rotation.z = side * -0.14;

    // Fixed canopy guide rails + cyan track grooves.
    const guideRail = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.06, 0.055, 3.44)),
      brushedTitaniumMat,
      true,
      true
    );
    guideRail.position.set(side * 0.56, 1.245, -1.98);

    const railGroove = addHullMesh(
      hullLiftGroup,
      new THREE.BoxGeometry(0.025, 0.02, 3.38),
      cyanGlowMat,
      false,
      false
    );
    railGroove.position.set(side * 0.56, 1.275, -1.98);
  }

  // =========================================================================
  // 2. INTERIOR COCKPIT TUB, PRISM SEAT & BOOT-UP SWEEP BAR
  // =========================================================================
  const tubFloor = addHullMesh(
    hullLiftGroup,
    prepAO(new THREE.BoxGeometry(1.06, 0.06, 1.92)),
    satinCavityMat,
    false,
    true
  );
  tubFloor.position.set(0, 0.66, -1.30);

  const dashCowl = addHullMesh(
    hullLiftGroup,
    prepAO(createChamferedBoxGeo(0.88, 0.36, 0.38, 0.036, 2)),
    carbonSlateMat,
    true,
    true
  );
  dashCowl.position.set(0, 1.00, -2.06);

  let bootSweepHead: THREE.Mesh | null = null;
  if (!isRival) {
    for (const side of [-1, 1] as const) {
      const consoleMesh = addHullMesh(
        hullLiftGroup,
        prepAO(new THREE.BoxGeometry(0.14, 0.34, 1.65)),
        carbonSlateMat,
        true,
        true
      );
      consoleMesh.position.set(side * 0.45, 0.86, -1.32);

      const statusStrip = addHullMesh(
        hullLiftGroup,
        new THREE.BoxGeometry(0.035, 0.022, 0.92),
        cyanGlowMat,
        false,
        false
      );
      statusStrip.position.set(side * 0.44, 1.045, -1.38);
    }

    const seatBase = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.56, 0.14, 0.54)),
      brushedTitaniumMat,
      true,
      true
    );
    seatBase.position.set(0, 0.78, -1.08);

    const seatCushion = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.44, 0.08, 0.46)),
      satinCavityMat,
      false,
      true
    );
    seatCushion.position.set(0, 0.86, -1.10);

    const seatBack = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.48, 0.66, 0.12)),
      brushedTitaniumMat,
      true,
      true
    );
    seatBack.position.set(0, 1.15, -0.82);
    seatBack.rotation.x = -0.24;

    const headrest = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.28, 0.18, 0.11)),
      emeraldTrimMat,
      false,
      true
    );
    headrest.position.set(0, 1.50, -0.72);
    headrest.rotation.x = -0.20;

    const yokeStem = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.CylinderGeometry(0.026, 0.036, 0.34, 8)),
      brushedTitaniumMat,
      true,
      true
    );
    yokeStem.position.set(0, 0.90, -1.78);
    yokeStem.rotation.x = -0.35;

    const yokeBar = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.38, 0.04, 0.05)),
      emeraldTrimMat,
      false,
      true
    );
    yokeBar.position.set(0, 1.05, -1.72);

    const bootBezel = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.76, 0.045, 0.08)),
      satinCavityMat,
      false,
      true
    );
    bootBezel.position.set(0, 1.195, -1.96);

    bootSweepHead = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.026, 0.042),
      emeraldGlowMat
    );
    bootSweepHead.name = 'chronos_boot_sweep_head';
    bootSweepHead.castShadow = false;
    bootSweepHead.receiveShadow = false;
    bootSweepHead.position.set(0, 1.216, -1.94);
    hullLiftGroup.add(bootSweepHead);
  }

  // =========================================================================
  // 3. FORWARD-SWEPT DELTA WINGS (wingspan = 10.2 m, drooped wingtip fences)
  // =========================================================================
  for (const side of [-1, 1] as const) {
    const wShape = new THREE.Shape();
    wShape.moveTo(0.88, 0.45);
    wShape.lineTo(WING_HALF_SPAN_M, -1.05);
    wShape.lineTo(WING_HALF_SPAN_M, 0.55);
    wShape.lineTo(0.88, 4.05);
    wShape.closePath();

    let wGeo: THREE.BufferGeometry = new THREE.ExtrudeGeometry(wShape, {
      depth: 0.28,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: 0.024,
      bevelThickness: 0.024,
    });
    wGeo.rotateX(Math.PI * 0.5);
    if (side < 0) wGeo = mirrorGeometryX(wGeo);
    taperExtrudeThickness(wGeo, 'x', 0.88, WING_HALF_SPAN_M, 'y', -0.14, 1.0, 0.24);
    wGeo.translate(0, 0.14, 0);

    const wing = addHullMesh(hullLiftGroup, prepAO(wGeo), carbonSlateMat, true, true);
    wing.position.set(0, 0.96, 0);
    wing.rotation.z = side * -0.028;

    const rootPlate = addHullMesh(
      hullLiftGroup,
      prepAO(createChamferedBoxGeo(0.95, 0.24, 3.85, 0.032, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    rootPlate.position.set(side * 1.18, 0.96, 2.25);
    rootPlate.rotation.z = side * -0.08;

    // Restrained emerald leading-edge shock-compression strip.
    const wleDx = WING_HALF_SPAN_M - 1.08;
    const wleDz = -1.05 - 0.36;
    const wleLen = Math.hypot(wleDx, wleDz);
    const wle = addHullMesh(
      hullLiftGroup,
      new THREE.BoxGeometry(wleLen, 0.036, 0.06),
      emeraldGlowMat,
      false,
      false
    );
    wle.position.set(side * (1.08 + wleDx * 0.5), 0.905, 0.36 + wleDz * 0.5);
    wle.rotation.y = side * -Math.atan2(wleDz, wleDx);
    wle.rotation.z = side * -0.028;

    // Beveled titanium forward-swept strake leading-edge lip fairing.
    const wleCuff = addHullMesh(
      hullLiftGroup,
      prepAO(createChamferedBoxGeo(wleLen * 0.96, 0.065, 0.12, 0.018, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    wleCuff.position.set(side * (1.08 + wleDx * 0.5), 0.915, 0.42 + wleDz * 0.5);
    wleCuff.rotation.y = side * -Math.atan2(wleDz, wleDx);
    wleCuff.rotation.z = side * -0.028;

    // Drooped titanium wingtip compression fence / winglet.
    const wlShape = new THREE.Shape();
    wlShape.moveTo(-1.08, 0.0);
    wlShape.lineTo(0.62, 0.0);
    wlShape.lineTo(0.84, -0.46);
    wlShape.lineTo(-0.42, -0.46);
    wlShape.closePath();
    const wlGeo = new THREE.ExtrudeGeometry(wlShape, {
      depth: 0.06,
      bevelEnabled: true,
      bevelSegments: 3,
      bevelSize: 0.012,
      bevelThickness: 0.012,
    });
    wlGeo.rotateY(Math.PI * 0.5);
    taperExtrudeThickness(wlGeo, 'y', -0.46, 0.0, 'x', 0.03, 0.45, 1.0);
    const winglet = addHullMesh(hullLiftGroup, prepAO(wlGeo), brushedTitaniumMat, true, true);
    winglet.position.set(side * (WING_HALF_SPAN_M - 0.02), 0.84, -0.22);
    winglet.rotation.z = side * -0.22;

    // Wingtip nav beacon (port coral-red, starboard emerald).
    const nav = addHullMesh(
      hullLiftGroup,
      new THREE.BoxGeometry(0.06, 0.045, 0.24),
      side < 0 ? navPortMat : navStbdMat,
      false,
      false
    );
    nav.position.set(side * (WING_HALF_SPAN_M + 0.04), 0.82, -0.82);
  }

  // =========================================================================
  // 4. TWIN CANTED VERTICAL FINS
  // =========================================================================
  for (const side of [-1, 1] as const) {
    const finShape = new THREE.Shape();
    finShape.moveTo(0.0, 0.0);
    finShape.lineTo(2.15, 0.0);
    finShape.lineTo(2.58, 1.48);
    finShape.lineTo(1.52, 1.48);
    finShape.closePath();

    const finGeo = new THREE.ExtrudeGeometry(finShape, {
      depth: 0.12,
      bevelEnabled: true,
      bevelSegments: 3,
      bevelSize: 0.015,
      bevelThickness: 0.015,
    });
    finGeo.translate(0, 0, -0.06);
    finGeo.rotateY(-Math.PI * 0.5);
    taperExtrudeThickness(finGeo, 'y', 0, 1.48, 'x', 0, 1.0, 0.35);

    const finPivot = new THREE.Group();
    finPivot.position.set(side * 1.18, 1.18, 2.25);
    finPivot.rotation.z = side * -0.44;
    hullLiftGroup.add(finPivot);

    addHullMesh(finPivot, prepAO(finGeo), carbonSlateMat, true, true);

    const fCollar = addHullMesh(
      finPivot,
      prepAO(createChamferedBoxGeo(0.24, 0.16, 2.28, 0.025, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    fCollar.position.set(0, 0.06, 1.08);

    const fAccent = addHullMesh(
      finPivot,
      new THREE.BoxGeometry(0.036, 1.56, 0.055),
      emeraldGlowMat,
      false,
      false
    );
    fAccent.position.set(0, 0.72, 0.76);
    fAccent.rotation.x = 0.799;

    const fBand = addHullMesh(
      finPivot,
      prepAO(new THREE.BoxGeometry(0.11, 0.16, 1.04)),
      emeraldTrimMat,
      false,
      true
    );
    fBand.position.set(0, 0.24, 1.15);
  }

  // Static twin nozzle mounting collars, soot liners & emerald diffuser glow rings.
  const diffuserRingGeo = new THREE.TorusGeometry(0.26, 0.034, 12, 36);
  const collarGeo = new THREE.CylinderGeometry(0.41, 0.44, 0.30, 32, 2);
  collarGeo.rotateX(Math.PI * 0.5);
  const linerGeo = new THREE.CylinderGeometry(0.32, 0.28, 0.68, 32, 2, true);
  linerGeo.rotateX(Math.PI * 0.5);
  for (const side of [-1, 1] as const) {
    const collar = addHullMesh(
      hullLiftGroup,
      prepAO(collarGeo.clone()),
      brushedTitaniumMat,
      true,
      true
    );
    collar.position.set(side * 0.62, 0.96, 4.64);

    const liner = addHullMesh(
      hullLiftGroup,
      prepAO(linerGeo.clone()),
      satinCavityMat,
      false,
      true
    );
    liner.position.set(side * 0.62, 0.96, 4.92);

    const diffuser = addHullMesh(
      hullLiftGroup,
      diffuserRingGeo.clone(),
      emeraldGlowMat,
      false,
      false
    );
    diffuser.position.set(side * 0.62, 0.96, 4.90);
  }
  diffuserRingGeo.dispose();
  collarGeo.dispose();
  linerGeo.dispose();

  // =========================================================================
  // 5. ARTICULATED FORWARD-SLIDING CANOPY RAIL (CASTER #3 on titanium frame)
  // =========================================================================
  const canopyGroup = new THREE.Group();
  canopyGroup.name = 'chronos_canopy_rail';
  hullLiftGroup.add(canopyGroup);
  const canopyFrameParent = isRival ? hullLiftGroup : canopyGroup;

  const canopySections: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
    [
      [0.0, 1.30, -2.38],
      [0.34, 1.28, -2.34],
      [0.54, 1.25, -2.28],
      [-0.54, 1.25, -2.28],
      [-0.34, 1.28, -2.34],
    ],
    [
      [0.0, 1.72, -1.62],
      [0.38, 1.62, -1.62],
      [0.56, 1.26, -1.62],
      [-0.56, 1.26, -1.62],
      [-0.38, 1.62, -1.62],
    ],
    [
      [0.0, 1.70, -0.82],
      [0.38, 1.60, -0.82],
      [0.56, 1.26, -0.82],
      [-0.56, 1.26, -0.82],
      [-0.38, 1.60, -0.82],
    ],
    [
      [0.0, 1.44, -0.28],
      [0.34, 1.38, -0.28],
      [0.56, 1.26, -0.28],
      [-0.56, 1.26, -0.28],
      [-0.34, 1.38, -0.28],
    ],
  ];
  const canopyGlass = addHullMesh(
    canopyGroup,
    buildLoftedQuadStrip(smoothCanopySections(canopySections, 2, 3), true, true, true),
    canopyGlassMat,
    false,
    false
  );
  canopyGlass.name = 'chronos_canopy_glass';
  canopyGlass.renderOrder = 3;

  const canopySpine = addHullMesh(
    canopyFrameParent,
    prepAO(new THREE.BoxGeometry(0.044, 0.044, 0.86)),
    brushedTitaniumMat,
    true,
    true
  );
  canopySpine.position.set(0, 1.72, -1.22);

  for (const zPos of [-2.26, -1.62, -0.82, -0.32]) {
    const hPeak = zPos < -2.0 ? 1.33 : zPos < -0.5 ? 1.70 : 1.45;
    const bow = addHullMesh(
      canopyFrameParent,
      prepAO(new THREE.BoxGeometry(0.044, 0.042, 0.055)),
      brushedTitaniumMat,
      true,
      true
    );
    bow.position.set(0, hPeak + 0.015, zPos);
  }
  for (const side of [-1, 1] as const) {
    const skirt = addHullMesh(
      canopyFrameParent,
      prepAO(new THREE.BoxGeometry(0.075, 0.06, 2.02)),
      brushedTitaniumMat,
      true,
      true
    );
    skirt.position.set(side * 0.56, 1.275, -1.30);

    const frontStrut = addHullMesh(
      canopyFrameParent,
      prepAO(new THREE.BoxGeometry(0.042, 0.042, 0.90)),
      brushedTitaniumMat,
      true,
      true
    );
    frontStrut.position.set(side * 0.45, 1.44, -1.96);
    frontStrut.rotation.x = 0.48;
    frontStrut.rotation.y = side * 0.22;

    const aftStrut = addHullMesh(
      canopyFrameParent,
      prepAO(new THREE.BoxGeometry(0.042, 0.042, 0.66)),
      brushedTitaniumMat,
      true,
      true
    );
    aftStrut.position.set(side * 0.45, 1.46, -0.56);
    aftStrut.rotation.x = -0.44;
    aftStrut.rotation.y = side * -0.18;

    for (const bz of [-2.02, -0.58]) {
      const bogie = addHullMesh(
        canopyFrameParent,
        prepAO(new THREE.BoxGeometry(0.11, 0.08, 0.16)),
        emeraldTrimMat,
        false,
        true
      );
      bogie.position.set(side * 0.56, 1.245, bz);
    }
  }

  // =========================================================================
  // 6. HINGED DORSAL AIRLOCK HATCH & DEPLOYABLE BOARDING STEP RAILS
  // =========================================================================
  const airlockHatchPivot = new THREE.Group();
  airlockHatchPivot.name = 'chronos_airlock_hatch';
  airlockHatchPivot.position.set(0, 1.49, 0.62);
  hullLiftGroup.add(airlockHatchPivot);

  if (!isRival) {
    const hatchLid = addHullMesh(
      airlockHatchPivot,
      prepAO(new THREE.BoxGeometry(0.64, 0.055, 0.78)),
      brushedTitaniumMat,
      false,
      true
    );
    hatchLid.position.set(0, 0.0, -0.39);
    const hatchRib = addHullMesh(
      airlockHatchPivot,
      prepAO(new THREE.BoxGeometry(0.14, 0.035, 0.68)),
      brushedTitaniumMat,
      false,
      true
    );
    hatchRib.position.set(0, 0.04, -0.39);
  } else {
    const hatchLid = addHullMesh(
      hullLiftGroup,
      prepAO(new THREE.BoxGeometry(0.64, 0.055, 0.78)),
      brushedTitaniumMat,
      false,
      true
    );
    hatchLid.position.set(0, 1.49, 0.23);
  }

  const boardingRailLeft = new THREE.Group();
  boardingRailLeft.name = 'chronos_boarding_rail_left';
  const boardingRailRight = new THREE.Group();
  boardingRailRight.name = 'chronos_boarding_rail_right';
  hullRoot.add(boardingRailLeft, boardingRailRight);

  if (!isRival) {
    const railArmGeo = trackSharedGeo(prepAO(new THREE.BoxGeometry(0.62, 0.065, 0.09)));
    const railBeamGeo = trackSharedGeo(prepAO(new THREE.BoxGeometry(0.065, 0.06, 1.48)));
    const railTreadGeo = trackSharedGeo(prepAO(new THREE.BoxGeometry(0.30, 0.035, 0.22)));
    const railStanchionGeo = trackSharedGeo(prepAO(new THREE.BoxGeometry(0.032, 0.40, 0.032)));
    const railHandrailGeo = trackSharedGeo(prepAO(new THREE.BoxGeometry(0.032, 0.032, 1.44)));

    for (const [side, pivot] of [
      [-1, boardingRailLeft],
      [1, boardingRailRight],
    ] as const) {
      pivot.position.set(side * 0.92, 0.72, -1.16);
      for (const az of [-0.52, 0.52]) {
        const arm = addHullMesh(pivot, railArmGeo, brushedTitaniumMat, false, true);
        arm.position.set(side * 0.28, -0.18, az);
        arm.rotation.z = side * -0.58;
      }
      const beam = addHullMesh(pivot, railBeamGeo, brushedTitaniumMat, false, true);
      beam.position.set(side * 0.56, -0.36, 0);
      for (let i = 0; i < 4; i++) {
        const t = i / 3;
        const tread = addHullMesh(pivot, railTreadGeo, brushedTitaniumMat, false, true);
        tread.position.set(
          side * lerp(0.56, 0.14, t),
          lerp(-0.34, 0.18, t),
          lerp(0.44, -0.30, t)
        );
      }
      for (const sz of [-0.60, 0.60]) {
        const st = addHullMesh(pivot, railStanchionGeo, brushedTitaniumMat, false, true);
        st.position.set(side * 0.62, -0.14, sz);
      }
      const rail = addHullMesh(pivot, railHandrailGeo, brushedTitaniumMat, false, true);
      rail.position.set(side * 0.62, 0.06, 0);
    }
  }

  // =========================================================================
  // 7. ARTICULATED TRI-GEAR LANDING SKIDS (CASTERS #4, #5, #6; pads at y = 0.00)
  // =========================================================================
  const noseGearPivot = new THREE.Group();
  noseGearPivot.name = 'chronos_gear_nose';
  noseGearPivot.position.set(0, GEAR_NOSE_PIVOT_Y, GEAR_NOSE_PIVOT_Z);
  hullRoot.add(noseGearPivot);

  const nosePadPivot = new THREE.Group();
  nosePadPivot.name = 'chronos_gear_nose_pad';
  // Bottom strictly at y = GEAR_NOSE_PIVOT_Y - 0.765 - 0.035 = 0.000 m.
  nosePadPivot.position.set(0, -0.765, -0.08);
  noseGearPivot.add(nosePadPivot);

  const mainGearLeftPivot = new THREE.Group();
  mainGearLeftPivot.name = 'chronos_gear_main_left';
  const mainGearRightPivot = new THREE.Group();
  mainGearRightPivot.name = 'chronos_gear_main_right';
  hullRoot.add(mainGearLeftPivot, mainGearRightPivot);

  const mainLeftPadPivot = new THREE.Group();
  mainLeftPadPivot.name = 'chronos_gear_main_left_pad';
  const mainRightPadPivot = new THREE.Group();
  mainRightPadPivot.name = 'chronos_gear_main_right_pad';

  if (!isRival) {
    const noseStrut = addHullMesh(
      noseGearPivot,
      prepAO(new THREE.CylinderGeometry(0.044, 0.056, 0.78, 24, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    noseStrut.position.set(0, -0.37, -0.04);
    noseStrut.rotation.x = 0.12;
    // Merged upper/lower oleo collars and aft torque scissor arms (0 extra DC / casters).
    const noseUpperCollar = addHullMesh(
      noseGearPivot,
      prepAO(new THREE.CylinderGeometry(0.072, 0.082, 0.22, 24, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    noseUpperCollar.position.set(0, -0.14, -0.012);
    noseUpperCollar.rotation.x = 0.12;
    const noseLowerCollar = addHullMesh(
      noseGearPivot,
      prepAO(new THREE.CylinderGeometry(0.068, 0.066, 0.09, 24, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    noseLowerCollar.position.set(0, -0.52, -0.058);
    noseLowerCollar.rotation.x = 0.12;
    const noseScissorUpper = addHullMesh(
      noseGearPivot,
      prepAO(createChamferedBoxGeo(0.052, 0.16, 0.075, 0.01, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    noseScissorUpper.position.set(0, -0.38, 0.045);
    noseScissorUpper.rotation.x = -0.38;
    const noseScissorLower = addHullMesh(
      noseGearPivot,
      prepAO(createChamferedBoxGeo(0.048, 0.16, 0.070, 0.01, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    noseScissorLower.position.set(0, -0.51, 0.032);
    noseScissorLower.rotation.x = 0.42;

    const noseBrace = addHullMesh(
      noseGearPivot,
      prepAO(createChamferedBoxGeo(0.055, 0.045, 0.50, 0.009, 2)),
      brushedTitaniumMat,
      true,
      true
    );
    noseBrace.position.set(0, -0.22, 0.16);
    noseBrace.rotation.x = -0.68;
    addHullMesh(
      nosePadPivot,
      prepAO(createChamferedBoxGeo(0.24, 0.07, 0.66, 0.016, 2)),
      satinCavityMat,
      false,
      true
    );

    const mainStrutGeo = trackSharedGeo(prepAO(new THREE.CylinderGeometry(0.055, 0.068, 0.78, 24, 2)));
    const mainUpperCollarGeo = trackSharedGeo(prepAO(new THREE.CylinderGeometry(0.088, 0.10, 0.24, 24, 2)));
    const mainLowerCollarGeo = trackSharedGeo(prepAO(new THREE.CylinderGeometry(0.082, 0.080, 0.10, 24, 2)));
    const mainScissorUpperGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.058, 0.17, 0.082, 0.011, 2)));
    const mainScissorLowerGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.054, 0.17, 0.076, 0.011, 2)));
    const mainBraceGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.065, 0.055, 0.54, 0.011, 2)));
    const mainPadGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.28, 0.08, 0.96, 0.018, 2)));

    for (const [side, pivot, padPivot] of [
      [-1, mainGearLeftPivot, mainLeftPadPivot],
      [1, mainGearRightPivot, mainRightPadPivot],
    ] as const) {
      pivot.position.set(side * GEAR_MAIN_PIVOT_X, GEAR_MAIN_PIVOT_Y, GEAR_MAIN_PIVOT_Z);
      const strut = addHullMesh(pivot, mainStrutGeo, brushedTitaniumMat, true, true);
      strut.position.set(side * 0.06, -0.37, 0);
      strut.rotation.z = side * 0.22;

      const upperCollar = addHullMesh(pivot, mainUpperCollarGeo, brushedTitaniumMat, true, true);
      upperCollar.position.set(side * 0.01, -0.14, 0);
      upperCollar.rotation.z = side * 0.22;

      const lowerCollar = addHullMesh(pivot, mainLowerCollarGeo, brushedTitaniumMat, true, true);
      lowerCollar.position.set(side * 0.093, -0.52, 0);
      lowerCollar.rotation.z = side * 0.22;

      const scissorUpper = addHullMesh(pivot, mainScissorUpperGeo, brushedTitaniumMat, true, true);
      scissorUpper.position.set(side * 0.072, -0.38, 0.072);
      scissorUpper.rotation.set(0.36, 0, side * 0.22);

      const scissorLower = addHullMesh(pivot, mainScissorLowerGeo, brushedTitaniumMat, true, true);
      scissorLower.position.set(side * 0.102, -0.52, 0.062);
      scissorLower.rotation.set(-0.40, 0, side * 0.22);

      const brace = addHullMesh(pivot, mainBraceGeo, brushedTitaniumMat, true, true);
      brace.position.set(side * 0.05, -0.22, -0.18);
      brace.rotation.x = 0.68;

      // Bottom strictly at y = GEAR_MAIN_PIVOT_Y - 0.76 - 0.04 = 0.000 m.
      padPivot.position.set(side * 0.14, -0.76, 0);
      pivot.add(padPivot);
      addHullMesh(padPivot, mainPadGeo, satinCavityMat, false, true);
    }
  } else {
    mainGearLeftPivot.position.set(-GEAR_MAIN_PIVOT_X, GEAR_MAIN_PIVOT_Y, GEAR_MAIN_PIVOT_Z);
    mainGearRightPivot.position.set(GEAR_MAIN_PIVOT_X, GEAR_MAIN_PIVOT_Y, GEAR_MAIN_PIVOT_Z);
    mainGearLeftPivot.add(mainLeftPadPivot);
    mainGearRightPivot.add(mainRightPadPivot);
  }

  // =========================================================================
  // 8. ARTICULATING FORWARD CANARDS & TRAILING ELEVONS
  // =========================================================================
  const canardLeftPivot = new THREE.Group();
  canardLeftPivot.name = 'chronos_canard_left';
  const canardRightPivot = new THREE.Group();
  canardRightPivot.name = 'chronos_canard_right';
  hullLiftGroup.add(canardLeftPivot, canardRightPivot);

  for (const [side, pivot] of [
    [-1, canardLeftPivot],
    [1, canardRightPivot],
  ] as const) {
    pivot.position.set(side * 0.55, 0.94, -3.35);

    const shape = new THREE.Shape();
    shape.moveTo(0.0, -0.82);
    shape.lineTo(1.57, 0.43);
    shape.lineTo(1.49, 0.73);
    shape.lineTo(0.0, 0.63);
    shape.closePath();

    let cGeo: THREE.BufferGeometry = new THREE.ExtrudeGeometry(shape, {
      depth: 0.13,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.016,
      bevelThickness: 0.016,
    });
    cGeo.rotateX(Math.PI * 0.5);
    if (side < 0) cGeo = mirrorGeometryX(cGeo);
    taperExtrudeThickness(cGeo, 'x', 0.0, 1.57, 'y', -0.065, 1.0, 0.28);
    cGeo.translate(0, 0.065, 0);

    const mesh = addHullMesh(pivot, prepAO(cGeo), carbonSlateMat, false, true);
    mesh.rotation.z = side * 0.065;
  }

  const elevonLeftPivot = new THREE.Group();
  elevonLeftPivot.name = 'chronos_elevon_left';
  const elevonRightPivot = new THREE.Group();
  elevonRightPivot.name = 'chronos_elevon_right';
  hullLiftGroup.add(elevonLeftPivot, elevonRightPivot);

  const elevonGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(2.65, 0.048, 0.28, 0.012, 2)));
  for (const [side, pivot] of [
    [-1, elevonLeftPivot],
    [1, elevonRightPivot],
  ] as const) {
    pivot.position.set(side * 3.10, 0.94, 2.24);
    pivot.rotation.y = side * -Math.atan2(0.55 - 3.65, WING_HALF_SPAN_M - 1.35);
    pivot.rotation.z = side * -0.028;
    const flap = addHullMesh(pivot, elevonGeo, brushedTitaniumMat, false, true);
    flap.position.set(0, 0, 0.14);
  }

  // =========================================================================
  // 9. ARTICULATING SHOCK-WAVE HYDROFOIL STRAKES (anodized emerald-titanium)
  // =========================================================================
  const hydrofoilLeftPivot = new THREE.Group();
  hydrofoilLeftPivot.name = 'chronos_hydrofoil_strake_left';
  const hydrofoilRightPivot = new THREE.Group();
  hydrofoilRightPivot.name = 'chronos_hydrofoil_strake_right';
  hullLiftGroup.add(hydrofoilLeftPivot, hydrofoilRightPivot);

  for (const [side, pivot] of [
    [-1, hydrofoilLeftPivot],
    [1, hydrofoilRightPivot],
  ] as const) {
    pivot.position.set(side * 1.38, 0.60, 0.15);

    const strakeShape = new THREE.Shape();
    strakeShape.moveTo(0.0, -1.10);
    strakeShape.lineTo(1.22, -0.35);
    strakeShape.lineTo(1.10, 0.72);
    strakeShape.lineTo(0.0, 0.85);
    strakeShape.closePath();

    let sGeo: THREE.BufferGeometry = new THREE.ExtrudeGeometry(strakeShape, {
      depth: 0.075,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.014,
      bevelThickness: 0.014,
    });
    sGeo.rotateX(Math.PI * 0.5);
    if (side < 0) sGeo = mirrorGeometryX(sGeo);
    taperExtrudeThickness(sGeo, 'x', 0.0, 1.22, 'y', -0.0375, 1.0, 0.34);
    sGeo.translate(0, 0.0375, 0);

    const blade = addHullMesh(pivot, prepAO(sGeo), emeraldTrimMat, false, true);
    blade.rotation.z = side * -0.36; // aggressive downward waverider hydrofoil dihedral

    // Integral root pylon mounting blade cleanly into lower fuselage chine.
    const pylon = addHullMesh(
      pivot,
      prepAO(createChamferedBoxGeo(0.16, 0.22, 1.48, 0.025, 2)),
      emeraldTrimMat,
      false,
      true
    );
    pylon.position.set(side * 0.04, 0.09, -0.10);
  }

  // =========================================================================
  // 10. ARTICULATING DORSAL THERMAL LOUVERS (5-slat shutter bank per side)
  // =========================================================================
  const thermalLouverLeftPivot = new THREE.Group();
  thermalLouverLeftPivot.name = 'chronos_thermal_louvers_left';
  const thermalLouverRightPivot = new THREE.Group();
  thermalLouverRightPivot.name = 'chronos_thermal_louvers_right';
  hullLiftGroup.add(thermalLouverLeftPivot, thermalLouverRightPivot);

  if (!isRival) {
    const louverVaneGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.46, 0.032, 0.18, 0.008, 2)));
    const louverBarGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.04, 0.04, 1.38, 0.008, 1)));
    for (const [side, pivot] of [
      [-1, thermalLouverLeftPivot],
      [1, thermalLouverRightPivot],
    ] as const) {
      // Hinged along forward edge (z = 1.82) so negative rotation.x swings aft edge upward (+Y).
      pivot.position.set(side * 0.72, 1.355, 1.82);
      pivot.rotation.z = side * -0.14;
      for (let i = 0; i < 5; i++) {
        const vane = addHullMesh(pivot, louverVaneGeo, brushedTitaniumMat, false, true);
        vane.position.set(0, 0.02, 0.14 + i * 0.27);
        vane.rotation.x = -0.18;
      }
      const bar = addHullMesh(pivot, louverBarGeo, brushedTitaniumMat, false, true);
      bar.position.set(side * 0.21, 0.015, 0.68);
    }
  }

  // =========================================================================
  // 11. ARTICULATING TWIN VECTORED 10-PETAL NOZZLES
  // =========================================================================
  const nozzleLeftPivot = new THREE.Group();
  nozzleLeftPivot.name = 'chronos_nozzle_left';
  const nozzleRightPivot = new THREE.Group();
  nozzleRightPivot.name = 'chronos_nozzle_right';
  hullLiftGroup.add(nozzleLeftPivot, nozzleRightPivot);

  const petalGeo = trackSharedGeo(prepAO(createChamferedBoxGeo(0.16, 0.05, 0.76, 0.012, 2)));
  const exhaustConeGeoRaw = new THREE.ConeGeometry(0.13, 0.56, 28, 3);
  exhaustConeGeoRaw.rotateX(Math.PI * 0.5);
  const exhaustConeGeo = trackSharedGeo(prepAO(exhaustConeGeoRaw));

  for (const [side, pivot] of [
    [-1, nozzleLeftPivot],
    [1, nozzleRightPivot],
  ] as const) {
    pivot.position.set(side * 0.62, 0.96, 4.62);
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      const pHolder = new THREE.Group();
      pHolder.rotation.z = ang;
      const petal = addHullMesh(pHolder, petalGeo, brushedTitaniumMat, false, true);
      petal.position.set(0, 0.36, 0.38);
      petal.rotation.x = 0.14;
      pivot.add(pHolder);
    }
    const cone = addHullMesh(pivot, exhaustConeGeo, brushedTitaniumMat, false, true);
    cone.position.set(0, 0, 0.42);
  }

  // =========================================================================
  // Static Batching (preserveVertexColors: true for baked crevice AO!)
  // =========================================================================
  const protectedFromHull = new Set<THREE.Object3D>([
    canopyGroup,
    airlockHatchPivot,
    boardingRailLeft,
    boardingRailRight,
    noseGearPivot,
    mainGearLeftPivot,
    mainGearRightPivot,
    canardLeftPivot,
    canardRightPivot,
    elevonLeftPivot,
    elevonRightPivot,
    hydrofoilLeftPivot,
    hydrofoilRightPivot,
    thermalLouverLeftPivot,
    thermalLouverRightPivot,
    nozzleLeftPivot,
    nozzleRightPivot,
  ]);
  if (bootSweepHead) protectedFromHull.add(bootSweepHead);

  const batchOpts = {
    preserveVertexColors: true,
    disposableGeometries: mergedGeos,
    sharedCacheGeometries: sharedGeos,
  };

  batchStaticSubtree(hullRoot, {
    ...batchOpts,
    protectedObjects: protectedFromHull,
  });
  batchStaticSubtree(canopyGroup, batchOpts);
  batchStaticSubtree(airlockHatchPivot, batchOpts);
  batchStaticSubtree(boardingRailLeft, batchOpts);
  batchStaticSubtree(boardingRailRight, batchOpts);
  batchStaticSubtree(noseGearPivot, {
    ...batchOpts,
    protectedObjects: new Set<THREE.Object3D>([nosePadPivot]),
  });
  batchStaticSubtree(mainGearLeftPivot, {
    ...batchOpts,
    protectedObjects: new Set<THREE.Object3D>([mainLeftPadPivot]),
  });
  batchStaticSubtree(mainGearRightPivot, {
    ...batchOpts,
    protectedObjects: new Set<THREE.Object3D>([mainRightPadPivot]),
  });
  batchStaticSubtree(canardLeftPivot, batchOpts);
  batchStaticSubtree(canardRightPivot, batchOpts);
  batchStaticSubtree(elevonLeftPivot, batchOpts);
  batchStaticSubtree(elevonRightPivot, batchOpts);
  batchStaticSubtree(hydrofoilLeftPivot, batchOpts);
  batchStaticSubtree(hydrofoilRightPivot, batchOpts);
  batchStaticSubtree(thermalLouverLeftPivot, batchOpts);
  batchStaticSubtree(thermalLouverRightPivot, batchOpts);
  batchStaticSubtree(nozzleLeftPivot, batchOpts);
  batchStaticSubtree(nozzleRightPivot, batchOpts);

  // Collect surviving shadow casters once at build time.
  const shadowCasters: THREE.Mesh[] = [];
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.castShadow) {
      shadowCasters.push(mesh);
    }
  });

  // Capture every surviving geometry (merged + unmerged) so dispose() disposes each exactly once.
  const liveGeos = new Set<THREE.BufferGeometry>(mergedGeos);
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      liveGeos.add(mesh.geometry);
    }
  });

  // =========================================================================
  // Zero-Allocation Articulation & Runtime Update
  // =========================================================================
  let disposed = false;
  let gearDeploy = 1;
  let groundPitchRad = 0;
  let groundRollRad = 0;
  let portOffsetY = 0;
  let stbdOffsetY = 0;
  let noseOffsetY = 0;
  let hatchOpen = 0;

  const elevonLeftBaseRotY = elevonLeftPivot.rotation.y;
  const elevonRightBaseRotY = elevonRightPivot.rotation.y;
  const elevonLeftBaseRotZ = elevonLeftPivot.rotation.z;
  const elevonRightBaseRotZ = elevonRightPivot.rotation.z;

  function applyGear(): void {
    const d = gearDeploy;
    const ease = smoothstep(0, 1, d);
    const retracted = 1 - ease;
    const visible = d > 0.01;
    const conformW = smoothstep(0.65, 1.0, d);
    const pTilt = clamp(finiteOr(groundPitchRad, 0), -MAX_PAD_TILT_RAD, MAX_PAD_TILT_RAD) * conformW;
    const rTilt = clamp(finiteOr(groundRollRad, 0), -MAX_PAD_TILT_RAD, MAX_PAD_TILT_RAD) * conformW;
    const pOff = clamp(finiteOr(portOffsetY, 0), -MAX_OLEO_OFFSET_M, MAX_OLEO_OFFSET_M) * conformW;
    const sOff = clamp(finiteOr(stbdOffsetY, 0), -MAX_OLEO_OFFSET_M, MAX_OLEO_OFFSET_M) * conformW;
    const nOff = clamp(finiteOr(noseOffsetY, 0), -MAX_OLEO_OFFSET_M, MAX_OLEO_OFFSET_M) * conformW;

    noseGearPivot.visible = visible;
    noseGearPivot.position.y = lerp(GEAR_NOSE_PIVOT_Y + 0.16, GEAR_NOSE_PIVOT_Y + nOff, ease);
    noseGearPivot.rotation.x = -retracted * 1.42;
    noseGearPivot.scale.setScalar(lerp(0.55, 1.0, ease));
    nosePadPivot.rotation.set(pTilt, 0, rTilt);

    mainGearLeftPivot.visible = visible;
    mainGearLeftPivot.position.y = lerp(GEAR_MAIN_PIVOT_Y + 0.16, GEAR_MAIN_PIVOT_Y + pOff, ease);
    mainGearLeftPivot.rotation.z = -retracted * 1.38;
    mainGearLeftPivot.scale.setScalar(lerp(0.55, 1.0, ease));
    mainLeftPadPivot.rotation.set(pTilt, 0, rTilt);

    mainGearRightPivot.visible = visible;
    mainGearRightPivot.position.y = lerp(GEAR_MAIN_PIVOT_Y + 0.16, GEAR_MAIN_PIVOT_Y + sOff, ease);
    mainGearRightPivot.rotation.z = retracted * 1.38;
    mainGearRightPivot.scale.setScalar(lerp(0.55, 1.0, ease));
    mainRightPadPivot.rotation.set(pTilt, 0, rTilt);
  }

  function setGearDeploy(deployRaw: number): void {
    if (disposed) return;
    gearDeploy = clamp(finiteOr(deployRaw, 1), 0, 1);
    applyGear();
  }

  function setTerrainConform(
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void {
    if (disposed) return;
    groundPitchRad = finiteOr(pitchRad, 0);
    groundRollRad = finiteOr(rollRad, 0);
    if (offsets) {
      // Public offset order matches Sol: [port, starboard, nose].
      if (offsets[0] !== undefined) portOffsetY = finiteOr(offsets[0], 0);
      if (offsets[1] !== undefined) stbdOffsetY = finiteOr(offsets[1], 0);
      if (offsets[2] !== undefined) noseOffsetY = finiteOr(offsets[2], 0);
    }
    applyGear();
  }

  function setHatchOpen(openRaw: number): void {
    if (disposed) return;
    const o = clamp(finiteOr(openRaw, 0), 0, 1);
    hatchOpen = o;
    const ease = smoothstep(0, 1, o);

    // 1. Forward-sliding emerald prism canopy rail (0 -> 1.35 m along -Z).
    canopyGroup.position.z = o === 0 ? 0 : -ease * CANOPY_SLIDE_DIST_M;
    canopyGroup.position.y = ease * 0.025;

    // 2. Aft dorsal pressurized airlock hatch tilts open upward.
    airlockHatchPivot.rotation.x = ease * AIRLOCK_HATCH_MAX_RAD;

    // 3. Port & starboard titanium boarding step rails unfold from fuselage sills.
    const railVisible = ease > 0.015;
    boardingRailLeft.visible = railVisible;
    boardingRailLeft.position.x = lerp(-0.46, -0.92, ease);
    boardingRailLeft.position.y = lerp(0.92, 0.72, ease);
    boardingRailLeft.rotation.z = lerp(-0.68, 0.0, ease);
    boardingRailLeft.scale.setScalar(lerp(0.18, 1.0, ease));

    boardingRailRight.visible = railVisible;
    boardingRailRight.position.x = lerp(0.46, 0.92, ease);
    boardingRailRight.position.y = lerp(0.92, 0.72, ease);
    boardingRailRight.rotation.z = lerp(0.68, 0.0, ease);
    boardingRailRight.scale.setScalar(lerp(0.18, 1.0, ease));
  }

  function setControlSurfaces(
    pitchRaw: number,
    rollRaw: number,
    yawRaw: number,
    shockTrimRaw = 0
  ): void {
    if (disposed) return;
    const pitch = clamp(finiteOr(pitchRaw, 0), -1, 1);
    const roll = clamp(finiteOr(rollRaw, 0), -1, 1);
    const yaw = clamp(finiteOr(yawRaw, 0), -1, 1);
    const shockTrim = clamp(finiteOr(shockTrimRaw, 0), 0, 1);

    // Forward canards: symmetric pitch + subtle differential roll authority.
    canardLeftPivot.rotation.x = pitch * MAX_CANARD_PITCH_RAD + roll * MAX_CANARD_ROLL_RAD;
    canardRightPivot.rotation.x = pitch * MAX_CANARD_PITCH_RAD - roll * MAX_CANARD_ROLL_RAD;

    // Trailing elevons: opposite pitch sense + differential roll (preserving sweep yaw/dihedral).
    elevonLeftPivot.rotation.set(
      -pitch * MAX_ELEVON_RAD - roll * MAX_ELEVON_RAD * 0.65,
      elevonLeftBaseRotY,
      elevonLeftBaseRotZ
    );
    elevonRightPivot.rotation.set(
      -pitch * MAX_ELEVON_RAD + roll * MAX_ELEVON_RAD * 0.65,
      elevonRightBaseRotY,
      elevonRightBaseRotZ
    );

    // Shock-wave hydrofoil strakes: pitch + roll cant + downward shock-compression trim drop.
    const drop = -shockTrim * MAX_HYDROFOIL_SHOCK_DROP_M;
    hydrofoilLeftPivot.position.y = 0.60 + drop;
    hydrofoilRightPivot.position.y = 0.60 + drop;
    hydrofoilLeftPivot.rotation.x = pitch * MAX_HYDROFOIL_PITCH_RAD + roll * MAX_HYDROFOIL_ROLL_RAD;
    hydrofoilRightPivot.rotation.x = pitch * MAX_HYDROFOIL_PITCH_RAD - roll * MAX_HYDROFOIL_ROLL_RAD;
    hydrofoilLeftPivot.rotation.z = -shockTrim * 0.22;
    hydrofoilRightPivot.rotation.z = shockTrim * 0.22;

    // Dorsal thermal louvers: open on shock compression, yaw deflection, or high pitch load.
    const thermalDemand = clamp(Math.max(shockTrim, Math.abs(yaw) * 0.65 + Math.abs(pitch) * 0.35), 0, 1);
    const leftOpen = clamp(thermalDemand + Math.max(0, -yaw) * 0.35, 0, 1);
    const rightOpen = clamp(thermalDemand + Math.max(0, yaw) * 0.35, 0, 1);
    thermalLouverLeftPivot.rotation.x = -leftOpen * MAX_LOUVER_OPEN_RAD;
    thermalLouverRightPivot.rotation.x = -rightOpen * MAX_LOUVER_OPEN_RAD;

    // Twin vectored 10-petal nozzles: pitch + yaw thrust vectoring.
    const nPitch = -pitch * MAX_NOZZLE_PITCH_RAD;
    const nYaw = yaw * MAX_NOZZLE_YAW_RAD;
    nozzleLeftPivot.rotation.set(nPitch, nYaw, 0);
    nozzleRightPivot.rotation.set(nPitch, nYaw, 0);
  }

  function update(_dt: number, simTime: number): void {
    if (disposed) return;
    const t = finiteOr(simTime, 0);
    if (bootSweepHead) {
      const sweepPhase = (t * 1.45) % 2.0;
      const normPhase = sweepPhase < 0 ? sweepPhase + 2.0 : sweepPhase;
      const pingPong = normPhase <= 1.0 ? normPhase : 2.0 - normPhase;
      bootSweepHead.position.x = lerp(-0.25, 0.25, pingPong);
      bootSweepHead.scale.x = lerp(0.55, 1.35, hatchOpen);
    }
    emeraldGlowMat.emissiveIntensity = clamp(
      0.54 + (1 - gearDeploy) * 0.08 + hatchOpen * 0.06 + Math.sin(t * 3.4) * 0.04,
      0.42,
      0.74
    );
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const geo of liveGeos) {
      geo.dispose();
    }
    liveGeos.clear();
    mergedGeos.clear();
    sharedGeos.clear();
    for (let i = 0; i < mats.length; i++) {
      mats[i].dispose();
    }
    mats.length = 0;
    releaseChronosPanelTextures();
    group.clear();
  }

  // Initialize parked on-ground rest configuration (skids strictly at y = 0.00 m).
  setGearDeploy(1);
  setHatchOpen(0);
  setControlSurfaces(0, 0, 0, 0);

  return {
    group,
    weatheringUniforms,
    weatheredMaterials,
    shadowCasters,
    setGearDeploy,
    setTerrainConform,
    setHatchOpen,
    setControlSurfaces,
    update,
    dispose,
  };
}
