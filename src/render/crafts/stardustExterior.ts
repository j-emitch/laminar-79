/**
 * Tier 3 `Stardust` Vortex-9 Hero Exterior (R1-WB).
 *
 * Coordinate frame (right-handed Y-up, matching `worldRenderer.ts` & `mountStardust.ts`):
 *   - Forward (nose): -Z
 *   - Aft (twin MHD exhaust nozzles): +Z
 *   - Up (dorsal spine / prismatic hatch / gyro halo): +Y
 *   - Right (starboard): +X
 *   - Wingspan: 9.6 m (matching `CRAFT_SPECS.stardust.wingspan`)
 *   - Resting stance (`gearDeploy = 1`): magnetic landing footpads flush at y = 0.0
 *
 * Architecture & budgets:
 *   - Glossy clearcoat obsidian lacquer + burnished liquid-gold MHD fins.
 *   - Reuses `applyCraftWeathering` (`'craft-weather-pbr-v1'`), `bakeVertexCreviceAO`,
 *     and `batchStaticSubtree(..., { preserveVertexColors: true })`.
 *   - Hard budget: <= 32 total drawables (31 built), 2-6 shadow casters (6 built).
 *   - Zero per-frame allocations across `update()` and all articulation setters.
 *   - Idempotent `dispose()` releasing every owned geometry, material, and texture once.
 */

import * as THREE from 'three';
import { batchStaticSubtree } from '../../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../../sim/craftSpecs';
import { clamp, lerp, smoothstep } from '../../sim/math';
import { bakeVertexCreviceAO } from '../ambientOcclusion';
import {
  applyCraftWeathering,
  createCraftWeatheringUniforms,
  syncCraftWeatheringUniforms,
  type CraftWeatheringState,
  type CraftWeatheringUniforms,
} from './craftWeathering';

const SPEC = CRAFT_SPECS.stardust;
const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;
const GULL_WING_MAX_ANGLE_RAD = (68 * Math.PI) / 180;
const MAX_NON_ACCENT_EMISSIVE = 0.85;
const MAX_LOUVER_PITCH_ROLL_RAD = 0.52;
const MAX_LOUVER_YAW_RAD = 0.44;
const MAX_GYRO_GIMBAL_RAD = 0.035;
const FOOTPAD_BOTTOM_OFFSET_M = 0.14;
const GEAR_RETRACT_SCALE = 0.28;

// Dorsal spine / prismatic hatch hinge coordinates
const HINGE_X = 0.14;
const HINGE_Y = 2.94;
const HINGE_Z = -0.4;

export const STARDUST_EXTERIOR_BUDGET = {
  maxDrawables: 32,
  minShadowCasters: 2,
  maxShadowCasters: 6,
  maxNonAccentEmissive: MAX_NON_ACCENT_EMISSIVE,
  wingspanM: SPEC.wingspan,
} as const;

export interface StardustExteriorOptions {
  /** Optional shared uniform block so all craft share one dynamic weathering update. */
  weatheringUniforms?: CraftWeatheringUniforms;
  /** Build detail level: `'hero'` (default, full interior/gear/hatch) or `'rival'` (~17 dc, no shadows). */
  lod?: 'hero' | 'rival';
}

export interface StardustExteriorParts {
  readonly hullGroup: THREE.Group;
  readonly portHatchPivot: THREE.Group;
  readonly stbdHatchPivot: THREE.Group;
  readonly outerGyroTiltGroup: THREE.Group;
  readonly outerGyroPivot: THREE.Group;
  readonly ventralGyroPivot: THREE.Group;
  readonly gearLegPivots: readonly [THREE.Group, THREE.Group, THREE.Group];
  readonly gearFootPivots: readonly [THREE.Group, THREE.Group, THREE.Group];
  readonly portElevonLouver: THREE.Group;
  readonly stbdElevonLouver: THREE.Group;
  readonly portYawLouver: THREE.Group;
  readonly stbdYawLouver: THREE.Group;
}

export interface StardustExteriorHandle {
  readonly group: THREE.Group;
  readonly weatheringUniforms: CraftWeatheringUniforms;
  readonly parts: StardustExteriorParts;
  /** Deploy or retract articulated tri-pod magnetic landing feet (`0` retracted, `1` deployed flush at y = 0). */
  setGearDeploy(deploy01: number): void;
  /** Tilt deployed magnetic landing feet flush with terrain slope and apply per-leg vertical offsets `[port, starboard, nose]` (m). */
  setTerrainConform(pitchRad: number, rollRad: number, offsets?: readonly number[]): void;
  /** Open or close dorsal prismatic gull-wing boarding hatch (`0` sealed, `1` open 68°). */
  setHatchOpen(open01: number): void;
  /** Drive MHD plasma trim louvers and subtle gyro gimbal tilt (`pitch`, `roll`, `yaw` in `[-1, 1]`). */
  setControlSurfaces(pitch: number, roll: number, yaw: number): void;
  /** Modulate plasma trim intensity and outer gyro spin rate (`0..1`). */
  setThrottle(throttle01: number): void;
  /** Sync shared weathering uniforms in place from pure simulation state (zero GC). */
  setWeatheringState(state: CraftWeatheringState): void;
  /** Advance continuous gyro spin, ventral counter-spin, and subtle MHD glow pulse (zero GC). */
  update(dt: number, simTime?: number): void;
  /** Idempotently dispose every owned GPU geometry, material, and texture once. */
  dispose(): void;
}

interface GearLegRig {
  readonly legPivot: THREE.Group;
  readonly footPivot: THREE.Group;
  readonly strutMesh: THREE.Mesh | null;
  readonly deployedLength: number;
  readonly invVertCos: number;
  readonly qDeployed: THREE.Quaternion;
  readonly qRetracted: THREE.Quaternion;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function safeEmissive(intensity: number): number {
  return clamp(finiteOr(intensity, 0), 0, MAX_NON_ACCENT_EMISSIVE);
}

/** Bake subtle geometric crevice + underside AO onto a uniquely owned geometry. */
function bakeAO(
  geo: THREE.BufferGeometry,
  strength: number,
  baseWeight = 0.24
): THREE.BufferGeometry {
  return bakeVertexCreviceAO(geo, strength, {
    writeAAO: true,
    writeColor: true,
    multiplyExistingColor: false,
    baseWeight,
    baseBand: 0.34,
    minAO: 0.32,
  });
}

function registerGeo(
  ownedGeos: Set<THREE.BufferGeometry>,
  geo: THREE.BufferGeometry
): THREE.BufferGeometry {
  ownedGeos.add(geo);
  return geo;
}

function flipNonIndexedWinding(geo: THREE.BufferGeometry): void {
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
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const bx = pos.getX(i + 1);
    const by = pos.getY(i + 1);
    const bz = pos.getZ(i + 1);
    pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
    pos.setXYZ(i + 2, bx, by, bz);
  }
  pos.needsUpdate = true;
}

const MAX_PAD_TILT_RAD = 0.28;
const MAX_OLEO_OFFSET_M = 0.16;

interface StardustPanelTextureSet {
  albedoTex: THREE.DataTexture;
  roughnessTex: THREE.DataTexture;
  normalTex: THREE.DataTexture;
}

let cachedStardustTexSet: StardustPanelTextureSet | null = null;
let stardustTexRefCount = 0;

function hash2i(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0;
  n = ((n ^ (n >> 13)) * 1274126177) | 0;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

/**
 * DOM-free 256×256 procedural obsidian lacquer & gold micro-flake panel maps
 * (neutral-bright albedo preserving `0x151224` obsidian tint, satin roughness,
 * and tangent-space panel seam + fastener normal map).
 */
function createStardustPanelTextures(): StardustPanelTextureSet {
  const size = 256;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const cell = 64;

  for (let y = 0; y < size; y++) {
    const py = y % cell;
    const tileY = (y / cell) | 0;
    for (let x = 0; x < size; x++) {
      const px = x % cell;
      const tileX = (x / cell) | 0;
      const pIdx = y * size + x;
      const idx = pIdx * 4;

      const panelHash = hash2i(tileX + 7, tileY + 19);
      const diag = ((x + y) & 7) === 0;
      const fine = (hash2i(x, y) - 0.5) * 0.05;
      const onSeam = px === 0 || py === 0;
      const onBevel = px === 1 || py === 1;
      const onCornerEdge = px === 5 || px === cell - 5 || py === 5 || py === cell - 5;
      const isRivet =
        onCornerEdge &&
        ((px === 5 || px === cell - 5) && (py === 5 || py === cell - 5 || py === cell / 2) ||
          (py === 5 || py === cell - 5) && px === cell / 2);

      let lum = 0.90 + (panelHash - 0.5) * 0.07 + fine;
      let rFactor = 0.84 + (panelHash - 0.5) * 0.08 + (diag ? -0.05 : 0);
      let h = 0.60 + (panelHash - 0.5) * 0.06 + fine * 0.35;
      let goldTint = diag ? 0.07 : 0;

      if (onSeam) {
        lum = 0.38;
        rFactor = 1.0;
        h = 0.08;
        goldTint = 0;
      } else if (onBevel) {
        lum = Math.min(1.0, lum + 0.07);
        rFactor = Math.max(0.78, rFactor - 0.04);
        h = 0.76;
      } else if (isRivet) {
        lum = 0.96;
        rFactor = 0.82;
        h = 0.28;
        goldTint = 0.16;
      }

      heights[pIdx] = h;
      albedoData[idx] = clamp(Math.round((lum + goldTint * 0.5) * 255), 0, 255);
      albedoData[idx + 1] = clamp(Math.round((lum + goldTint * 0.15) * 255), 0, 255);
      albedoData[idx + 2] = clamp(Math.round((lum - goldTint * 0.45) * 255), 0, 255);
      albedoData[idx + 3] = 255;

      const rg = clamp(Math.round(rFactor * 255), 0, 255);
      roughData[idx] = rg;
      roughData[idx + 1] = rg;
      roughData[idx + 2] = rg;
      roughData[idx + 3] = 255;
    }
  }

  const strength = 2.8;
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
    tex.repeat.set(2, 2);
    tex.needsUpdate = true;
    return tex;
  };

  return {
    albedoTex: configure(new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat), true),
    roughnessTex: configure(new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat), false),
    normalTex: configure(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat), false),
  };
}

function acquireStardustPanelTextures(): StardustPanelTextureSet {
  if (!cachedStardustTexSet) {
    cachedStardustTexSet = createStardustPanelTextures();
  }
  stardustTexRefCount++;
  return cachedStardustTexSet;
}

function releaseStardustPanelTextures(): void {
  if (stardustTexRefCount <= 0) return;
  stardustTexRefCount--;
  if (stardustTexRefCount === 0 && cachedStardustTexSet) {
    cachedStardustTexSet.albedoTex.dispose();
    cachedStardustTexSet.roughnessTex.dispose();
    cachedStardustTexSet.normalTex.dispose();
    cachedStardustTexSet = null;
  }
}

/** Build a sculpted swept delta MHD half-blade (starboard +X; mirrored cleanly for port). */
function createDeltaBladeGeometry(side: -1 | 1): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0.0, -0.34);
  shape.lineTo(0.76, -0.02);
  shape.lineTo(3.48, 1.48); // 1.32 + 3.48 = 4.80 m half-span -> 9.6 m total wingspan
  shape.lineTo(3.52, 2.26);
  shape.lineTo(2.42, 2.06);
  shape.lineTo(0.95, 2.46);
  shape.lineTo(0.0, 2.15);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.12,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.045,
    bevelSegments: 3,
    curveSegments: 2,
  });
  geo.rotateX(HALF_PI);
  geo.translate(0, 0.06, 0);
  if (side < 0) {
    geo.scale(-1, 1, 1);
    flipNonIndexedWinding(geo);
  }
  geo.computeVertexNormals();
  return bakeAO(geo, 0.42, 0.18);
}

/** Build a smooth curved dorsal prismatic gull-wing canopy glass dome. */
function createPrismaticHatchGlassGeometry(side: -1 | 1): THREE.BufferGeometry {
  const pts: number[] = [];
  const uSteps = 8;
  const vSteps = 12;

  const evalPt = (u: number, v: number): [number, number, number] => {
    // u: 0 (hinge) -> 1 (outer edge), v: 0 (forward) -> 1 (aft)
    const archX = u <= 0.5
      ? lerp(side * 0.03, side * 0.62, u * 2)
      : lerp(side * 0.62, side * 1.1, (u - 0.5) * 2);
    // Smooth quadratic Bezier crown bowing gently outward above the mid-chine chord
    const b0 = (1 - u) * (1 - u);
    const b1 = 2 * (1 - u) * u;
    const b2 = u * u;
    const archY = b0 * 0.0 + b1 * -0.10 + b2 * -0.84;
    const zMin = lerp(-1.04, -0.936, u * u);
    const zMax = lerp(1.04, 0.936, u * u);
    const z = lerp(zMin, zMax, v);
    const endTaper = Math.sin(v * Math.PI);
    const x = archX * (0.86 + 0.14 * endTaper);
    const y = archY * (0.90 + 0.10 * endTaper);
    return [x, y, z];
  };

  for (let iu = 0; iu < uSteps; iu++) {
    const u0 = iu / uSteps;
    const u1 = (iu + 1) / uSteps;
    for (let iv = 0; iv < vSteps; iv++) {
      const v0 = iv / vSteps;
      const v1 = (iv + 1) / vSteps;
      const a = evalPt(u0, v0);
      const b = evalPt(u0, v1);
      const c = evalPt(u1, v1);
      const d = evalPt(u1, v0);
      if (side > 0) {
        pts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        pts.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      } else {
        pts.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
        pts.push(a[0], a[1], a[2], d[0], d[1], d[2], c[0], c[1], c[2]);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Add a straight strut oriented from `a` to `b` using a shared unit cylinder. */
function makeStrutMesh(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  unitCylGeo: THREE.BufferGeometry,
  mat: THREE.Material,
  upAxis: THREE.Vector3,
  scratchDir: THREE.Vector3
): THREE.Mesh {
  scratchDir.subVectors(b, a);
  const len = scratchDir.length();
  const mesh = new THREE.Mesh(unitCylGeo, mat);
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.scale.set(radius, Math.max(0.01, len), radius);
  if (len > 1e-5) {
    scratchDir.divideScalar(len);
    mesh.quaternion.setFromUnitVectors(upAxis, scratchDir);
  }
  return mesh;
}

/** Build a single 3-vane liquid-gold MHD trim louver bank in local pivot space. */
function createLouverBankGroup(
  width: number,
  depth: number,
  slatCount: number,
  vertical: boolean,
  unitBoxGeo: THREE.BufferGeometry,
  mat: THREE.Material
): THREE.Group {
  const bank = new THREE.Group();
  const span = vertical ? width : depth;
  for (let i = 0; i < slatCount; i++) {
    const t = slatCount > 1 ? i / (slatCount - 1) - 0.5 : 0;
    const slat = new THREE.Mesh(unitBoxGeo, mat);
    if (vertical) {
      slat.scale.set(0.045, width, depth / (slatCount + 0.3));
      slat.position.set(0, 0, t * (depth * 0.72));
      slat.rotation.y = 0.14;
    } else {
      slat.scale.set(width, 0.042, depth / (slatCount + 0.45));
      slat.position.set(0, t * 0.06, t * (span * 0.72));
      slat.rotation.x = 0.12;
    }
    bank.add(slat);
  }
  // Structural louver spine bar joining slats into a single rigid vane assembly
  const spine = new THREE.Mesh(unitBoxGeo, mat);
  if (vertical) {
    spine.scale.set(0.055, width * 0.18, depth * 0.96);
    spine.position.set(0, 0, 0);
  } else {
    spine.scale.set(width * 0.96, 0.052, 0.075);
    spine.position.set(0, 0, -depth * 0.34);
  }
  bank.add(spine);
  return bank;
}

/** Build a dual-strut telescoping landing leg + parallel hydraulic damper aligned along local -Y. */
function createLegStrutGroup(
  length: number,
  unitCylGeo: THREE.BufferGeometry,
  mat: THREE.Material
): THREE.Group {
  const g = new THREE.Group();
  const main = new THREE.Mesh(unitCylGeo, mat);
  main.scale.set(0.068, length, 0.068);
  main.position.set(0, -length * 0.5, 0);
  g.add(main);

  const piston = new THREE.Mesh(unitCylGeo, mat);
  piston.scale.set(0.036, length * 0.88, 0.036);
  piston.position.set(0.095, -length * 0.48, 0.04);
  piston.rotation.z = 0.06;
  g.add(piston);

  const collar = new THREE.Mesh(unitCylGeo, mat);
  collar.scale.set(0.1, 0.14, 0.1);
  collar.position.set(0, -length * 0.16, 0);
  g.add(collar);
  return g;
}

/**
 * Build the upgraded Tier 3 `Stardust` hero exterior with clearcoat obsidian lacquer,
 * burnished liquid-gold MHD fins, articulated magnetic landing feet, dorsal prismatic
 * boarding hatch, rotating outer gyro halo ring, and articulating MHD plasma trim louvers.
 */
export function createStardustExterior(
  options?: StardustExteriorOptions
): StardustExteriorHandle {
  const isRival = options?.lod === 'rival';
  const weatheringUniforms = options?.weatheringUniforms ?? createCraftWeatheringUniforms();
  const ownedGeos = new Set<THREE.BufferGeometry>();
  const ownedMats = new Set<THREE.Material>();

  const root = new THREE.Group();
  root.name = 'stardust_hero_exterior';

  const hullGroup = new THREE.Group();
  hullGroup.name = 'stardust_hull_group';
  root.add(hullGroup);

  const hullStaticGroup = new THREE.Group();
  hullStaticGroup.name = 'stardust_hull_static';
  hullGroup.add(hullStaticGroup);

  const { albedoTex, roughnessTex, normalTex } = acquireStardustPanelTextures();
  const hullNormalScale = new THREE.Vector2(0.42, 0.42);
  const trimNormalScale = new THREE.Vector2(0.36, 0.36);

  // ---------------------------------------------------------------------------
  // 1. Signature PBR Materials (clearcoat obsidian + burnished liquid gold)
  // ---------------------------------------------------------------------------
  const obsidianLacquerMat = new THREE.MeshPhysicalMaterial({
    color: SPEC.shellColorHex,
    map: albedoTex,
    roughnessMap: roughnessTex,
    normalMap: normalTex,
    normalScale: hullNormalScale,
    metalness: 0.72,
    roughness: 0.24,
    clearcoat: 0.96,
    clearcoatRoughness: 0.08,
    reflectivity: 0.92,
    envMapIntensity: 1.15,
    vertexColors: true,
    emissiveIntensity: 0,
  });
  const liquidGoldMat = new THREE.MeshPhysicalMaterial({
    color: SPEC.accentTrimHex,
    roughnessMap: roughnessTex,
    normalMap: normalTex,
    normalScale: trimNormalScale,
    metalness: 0.92,
    roughness: 0.22,
    clearcoat: 0.48,
    clearcoatRoughness: 0.14,
    reflectivity: 0.9,
    envMapIntensity: 1.25,
    vertexColors: true,
    emissiveIntensity: 0,
  });
  const obsidianFrameMat = new THREE.MeshStandardMaterial({
    color: 0x0e0c18,
    roughnessMap: roughnessTex,
    normalMap: normalTex,
    normalScale: trimNormalScale,
    metalness: 0.48,
    roughness: 0.56,
    vertexColors: true,
    emissiveIntensity: 0,
  });
  const gunmetalMat = new THREE.MeshStandardMaterial({
    color: 0x353b4d,
    roughnessMap: roughnessTex,
    normalMap: normalTex,
    normalScale: trimNormalScale,
    metalness: 0.72,
    roughness: 0.46,
    vertexColors: true,
    emissiveIntensity: 0,
  });
  const cockpitLeatherMat = new THREE.MeshStandardMaterial({
    color: 0x221b2b,
    metalness: 0.06,
    roughness: 0.82,
    vertexColors: true,
    emissiveIntensity: 0,
  });
  const prismaticGlassMat = new THREE.MeshPhysicalMaterial({
    color: SPEC.canopyTintHex,
    transparent: true,
    opacity: 0.28,
    metalness: 0.12,
    roughness: 0.10,
    clearcoat: 0.9,
    clearcoatRoughness: 0.06,
    iridescence: 0.72,
    iridescenceIOR: 1.46,
    iridescenceThicknessRange: [180, 520],
    reflectivity: 0.86,
    side: THREE.DoubleSide,
    depthWrite: false,
    emissive: 0x5c461e,
    emissiveIntensity: safeEmissive(0.05),
  });
  const goldGlowMat = new THREE.MeshStandardMaterial({
    color: SPEC.accentColorHex,
    emissive: SPEC.accentColorHex,
    emissiveIntensity: safeEmissive(0.58),
    metalness: 0.25,
    roughness: 0.34,
  });
  const cyanGlowMat = new THREE.MeshStandardMaterial({
    color: SPEC.secondaryColorHex,
    emissive: SPEC.secondaryColorHex,
    emissiveIntensity: safeEmissive(0.54),
    metalness: 0.25,
    roughness: 0.34,
  });
  const portNavMat = new THREE.MeshStandardMaterial({
    color: 0xe6624f,
    emissive: 0xe6533e,
    emissiveIntensity: safeEmissive(0.62),
    metalness: 0.2,
    roughness: 0.48,
  });
  const stbdNavMat = new THREE.MeshStandardMaterial({
    color: 0x38dcb8,
    emissive: 0x2dd2ae,
    emissiveIntensity: safeEmissive(0.62),
    metalness: 0.2,
    roughness: 0.48,
  });

  // Apply shared dynamic airframe weathering under single cache key 'craft-weather-pbr-v1'
  applyCraftWeathering(obsidianLacquerMat, weatheringUniforms);
  applyCraftWeathering(liquidGoldMat, weatheringUniforms);
  applyCraftWeathering(obsidianFrameMat, weatheringUniforms);
  applyCraftWeathering(gunmetalMat, weatheringUniforms);

  ownedMats.add(obsidianLacquerMat);
  ownedMats.add(liquidGoldMat);
  ownedMats.add(obsidianFrameMat);
  ownedMats.add(gunmetalMat);
  ownedMats.add(cockpitLeatherMat);
  ownedMats.add(prismaticGlassMat);
  ownedMats.add(goldGlowMat);
  ownedMats.add(cyanGlowMat);
  ownedMats.add(portNavMat);
  ownedMats.add(stbdNavMat);

  // Owned unit primitives with crevice AO pre-baked (baseWeight: 0 for orientation-agnostic struts/bars)
  const unitCylGeo = registerGeo(ownedGeos, bakeAO(new THREE.CylinderGeometry(1, 1, 1, 16, 1), 0.3, 0));
  const unitBoxGeo = registerGeo(ownedGeos, bakeAO(new THREE.BoxGeometry(1, 1, 1), 0.28, 0));
  const nodeGeo = registerGeo(ownedGeos, bakeAO(new THREE.SphereGeometry(0.14, 12, 8), 0.22, 0));
  const navPipGeo = registerGeo(ownedGeos, new THREE.SphereGeometry(0.085, 8, 6));

  const upAxis = new THREE.Vector3(0, 1, 0);
  const scratchDir = new THREE.Vector3();

  // ---------------------------------------------------------------------------
  // 2. Sculpted Obsidian-Lacquer Core Hull + Cockpit Well + Swept Delta Fins
  // ---------------------------------------------------------------------------
  const bellyProfile = [
    new THREE.Vector2(0.001, -0.31),
    new THREE.Vector2(0.98, -0.31),
    new THREE.Vector2(1.12, -0.27),
    new THREE.Vector2(1.36, -0.02),
    new THREE.Vector2(1.50, 0.24),
    new THREE.Vector2(1.52, 0.28),
    new THREE.Vector2(1.42, 0.31),
    new THREE.Vector2(0.001, 0.31),
  ];
  const bellyGeo = registerGeo(ownedGeos, new THREE.LatheGeometry(bellyProfile, 32));
  bellyGeo.scale(1.06, 1.0, 1.98);
  bakeAO(bellyGeo, 0.48, 0.32);
  const bellyMesh = new THREE.Mesh(bellyGeo, obsidianLacquerMat);
  bellyMesh.position.set(0, 1.59, 0.05);
  bellyMesh.castShadow = true;
  bellyMesh.receiveShadow = true;

  const keelProfile = [
    new THREE.Vector2(0.001, -0.11),
    new THREE.Vector2(0.64, -0.11),
    new THREE.Vector2(0.76, -0.07),
    new THREE.Vector2(1.01, 0.06),
    new THREE.Vector2(1.06, 0.095),
    new THREE.Vector2(0.98, 0.11),
    new THREE.Vector2(0.001, 0.11),
  ];
  const keelGeo = registerGeo(ownedGeos, new THREE.LatheGeometry(keelProfile, 32));
  keelGeo.scale(1.12, 1.0, 1.48);
  bakeAO(keelGeo, 0.5, 0.34);
  const keelMesh = new THREE.Mesh(keelGeo, liquidGoldMat);
  keelMesh.position.set(0, 1.24, -0.05);
  keelMesh.castShadow = true;
  keelMesh.receiveShadow = true;

  // Chiseled beveled prism forward nose prow (-Z) with chamfered bulkhead corners
  const noseShape = new THREE.Shape();
  noseShape.moveTo(-1.31, -0.06);
  noseShape.lineTo(-1.31, 0.06);
  noseShape.lineTo(-0.88, 0.52);
  noseShape.lineTo(-0.76, 0.56);
  noseShape.lineTo(0.76, 0.56);
  noseShape.lineTo(0.88, 0.52);
  noseShape.lineTo(1.31, 0.06);
  noseShape.lineTo(1.31, -0.06);
  noseShape.lineTo(0.99, -0.40);
  noseShape.lineTo(0.87, -0.44);
  noseShape.lineTo(-0.87, -0.44);
  noseShape.lineTo(-0.99, -0.40);
  noseShape.closePath();

  const noseGeo = registerGeo(
    ownedGeos,
    new THREE.ExtrudeGeometry(noseShape, {
      depth: 1.72,
      bevelEnabled: true,
      bevelThickness: 0.14,
      bevelSize: 0.08,
      bevelSegments: 4,
      curveSegments: 2,
    })
  );
  noseGeo.translate(0, 0, -0.86);
  const nosePos = noseGeo.attributes.position;
  for (let i = 0; i < nosePos.count; i++) {
    const zVal = nosePos.getZ(i);
    if (zVal < 0) {
      const f = clamp(-zVal, 0, 1);
      nosePos.setX(i, nosePos.getX(i) * (1 - 0.62 * f));
      nosePos.setY(i, nosePos.getY(i) * (1 - 0.56 * f) - 0.18 * f);
    }
  }
  noseGeo.computeVertexNormals();
  bakeAO(noseGeo, 0.44, 0.25);
  const noseMesh = new THREE.Mesh(noseGeo, obsidianLacquerMat);
  noseMesh.position.set(0, 1.88, -2.35);
  noseMesh.castShadow = true;
  noseMesh.receiveShadow = true;

  const prowCrestMesh = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
  prowCrestMesh.scale.set(0.18, 0.1, 1.78);
  prowCrestMesh.position.set(0, 2.08, -2.38);
  prowCrestMesh.rotation.x = 0.24;
  prowCrestMesh.castShadow = true;
  prowCrestMesh.receiveShadow = true;

  hullStaticGroup.add(bellyMesh, keelMesh, noseMesh, prowCrestMesh);

  // Twin recessed nose MHD chin scoop bars
  for (const side of [-1, 1] as const) {
    const scoop = new THREE.Mesh(unitBoxGeo, cyanGlowMat);
    scoop.scale.set(0.58, 0.055, 0.08);
    scoop.position.set(side * 0.44, 1.56, -2.72);
    scoop.rotation.y = side * -0.45;
    hullStaticGroup.add(scoop);
  }

  // Side sponsons framing open cockpit well + liquid-gold cheek flares & sill trim
  for (const side of [-1, 1] as const) {
    const sponson = new THREE.Mesh(unitBoxGeo, obsidianLacquerMat);
    sponson.scale.set(0.46, 0.48, 2.38);
    sponson.position.set(side * 1.32, 1.86, -0.35);
    sponson.castShadow = true;
    sponson.receiveShadow = true;

    const sillTrim = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    sillTrim.scale.set(0.16, 0.065, 2.26);
    sillTrim.position.set(side * 1.24, 2.11, -0.38);
    sillTrim.castShadow = true;
    sillTrim.receiveShadow = true;

    const cheek = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    cheek.scale.set(0.32, 0.22, 2.75);
    cheek.position.set(side * 1.56, 1.72, -0.25);
    cheek.rotation.z = side * -0.42;
    cheek.castShadow = true;
    cheek.receiveShadow = true;

    hullStaticGroup.add(sponson, sillTrim, cheek);
  }

  // Aft dorsal engine deck & beveled chamfered housing
  const aftDeckShape = new THREE.Shape();
  aftDeckShape.moveTo(-1.38, -0.06);
  aftDeckShape.lineTo(-1.38, 0.06);
  aftDeckShape.lineTo(-0.98, 0.82);
  aftDeckShape.lineTo(-0.86, 0.88);
  aftDeckShape.lineTo(0.86, 0.88);
  aftDeckShape.lineTo(0.98, 0.82);
  aftDeckShape.lineTo(1.38, 0.06);
  aftDeckShape.lineTo(1.38, -0.06);
  aftDeckShape.lineTo(1.22, -0.38);
  aftDeckShape.lineTo(1.10, -0.44);
  aftDeckShape.lineTo(-1.10, -0.44);
  aftDeckShape.lineTo(-1.22, -0.38);
  aftDeckShape.closePath();

  const aftDeckGeo = registerGeo(
    ownedGeos,
    new THREE.ExtrudeGeometry(aftDeckShape, {
      depth: 2.32,
      bevelEnabled: true,
      bevelThickness: 0.12,
      bevelSize: 0.08,
      bevelSegments: 4,
      curveSegments: 2,
    })
  );
  aftDeckGeo.translate(0, 0, -1.16);
  const aftPos = aftDeckGeo.attributes.position;
  for (let i = 0; i < aftPos.count; i++) {
    const zVal = aftPos.getZ(i);
    if (zVal > 0.2) {
      const f = clamp((zVal - 0.2) / 1.1, 0, 1);
      aftPos.setY(i, aftPos.getY(i) * (1 - 0.26 * f));
      aftPos.setX(i, aftPos.getX(i) * (1 - 0.12 * f));
    }
  }
  aftDeckGeo.computeVertexNormals();
  bakeAO(aftDeckGeo, 0.46, 0.24);
  const aftDeckMesh = new THREE.Mesh(aftDeckGeo, obsidianLacquerMat);
  aftDeckMesh.position.set(0, 1.98, 1.96);
  aftDeckMesh.castShadow = true;
  aftDeckMesh.receiveShadow = true;

  // Dorsal spine arch & structural hinge beam over open cockpit
  const spineBeam = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
  spineBeam.scale.set(0.28, 0.14, 2.28);
  spineBeam.position.set(0, HINGE_Y, HINGE_Z);
  spineBeam.castShadow = true;
  spineBeam.receiveShadow = true;

  const frontPillarL = makeStrutMesh(
    new THREE.Vector3(-0.1, HINGE_Y - 0.02, -1.5),
    new THREE.Vector3(-1.18, 2.12, -1.56),
    0.048,
    unitCylGeo,
    liquidGoldMat,
    upAxis,
    scratchDir
  );
  frontPillarL.castShadow = true;
  frontPillarL.receiveShadow = true;
  const frontPillarR = makeStrutMesh(
    new THREE.Vector3(0.1, HINGE_Y - 0.02, -1.5),
    new THREE.Vector3(1.18, 2.12, -1.56),
    0.048,
    unitCylGeo,
    liquidGoldMat,
    upAxis,
    scratchDir
  );
  frontPillarR.castShadow = true;
  frontPillarR.receiveShadow = true;

  const aftArch = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
  aftArch.scale.set(1.96, 0.22, 0.28);
  aftArch.position.set(0, 2.8, 0.72);
  aftArch.castShadow = true;
  aftArch.receiveShadow = true;

  const spineFinGeo = registerGeo(ownedGeos, new THREE.ConeGeometry(0.22, 1.38, 16, 2));
  spineFinGeo.rotateX(HALF_PI);
  spineFinGeo.scale(0.55, 1.15, 1.0);
  bakeAO(spineFinGeo, 0.36, 0.16);
  const spineFin = new THREE.Mesh(spineFinGeo, liquidGoldMat);
  spineFin.position.set(0, 2.96, 1.48);
  spineFin.castShadow = true;
  spineFin.receiveShadow = true;

  // Fixed smoked prismatic forward windscreen (smooth curved arch)
  const wsPts: number[] = [];
  const wsSegs = 12;
  for (let i = 0; i < wsSegs; i++) {
    const t0 = i / wsSegs;
    const t1 = (i + 1) / wsSegs;
    const bx0 = lerp(-1.18, 1.18, t0);
    const bx1 = lerp(-1.18, 1.18, t1);
    const tx0 = lerp(-0.12, 0.12, t0);
    const tx1 = lerp(-0.12, 0.12, t1);
    const arch0 = Math.sin(t0 * Math.PI) * 0.08;
    const arch1 = Math.sin(t1 * Math.PI) * 0.08;
    const zB0 = -1.56 - arch0;
    const zB1 = -1.56 - arch1;
    wsPts.push(
      tx0, HINGE_Y - 0.02, -1.5,
      tx1, HINGE_Y - 0.02, -1.5,
      bx1, 2.12, zB1,
      tx0, HINGE_Y - 0.02, -1.5,
      bx1, 2.12, zB1,
      bx0, 2.12, zB0
    );
  }
  const windshieldGeo = registerGeo(ownedGeos, new THREE.BufferGeometry());
  windshieldGeo.setAttribute('position', new THREE.Float32BufferAttribute(wsPts, 3));
  windshieldGeo.computeVertexNormals();
  const windshieldMesh = new THREE.Mesh(windshieldGeo, prismaticGlassMat);
  windshieldMesh.name = 'stardust_canopy_glass';
  windshieldMesh.renderOrder = 3;

  hullStaticGroup.add(
    aftDeckMesh,
    spineBeam,
    frontPillarL,
    frontPillarR,
    aftArch,
    spineFin,
    windshieldMesh
  );

  // Cockpit interior tub (minimal floor in rival LOD; full seat/dash/yoke/HUD in hero LOD)
  const floorMesh = new THREE.Mesh(unitBoxGeo, obsidianFrameMat);
  floorMesh.scale.set(2.14, 0.08, 2.1);
  floorMesh.position.set(0, 1.56, -0.35);
  floorMesh.castShadow = true;
  floorMesh.receiveShadow = true;
  hullStaticGroup.add(floorMesh);

  if (!isRival) {
    const dashMesh = new THREE.Mesh(unitBoxGeo, obsidianFrameMat);
    dashMesh.scale.set(1.74, 0.34, 0.54);
    dashMesh.position.set(0, 2.02, -1.24);
    dashMesh.castShadow = true;
    dashMesh.receiveShadow = true;

    const seatBase = new THREE.Mesh(unitBoxGeo, cockpitLeatherMat);
    seatBase.scale.set(0.62, 0.24, 0.56);
    seatBase.position.set(0, 1.7, -0.34);
    seatBase.receiveShadow = true;
    const seatBack = new THREE.Mesh(unitBoxGeo, cockpitLeatherMat);
    seatBack.scale.set(0.58, 0.72, 0.14);
    seatBack.position.set(0, 2.1, -0.02);
    seatBack.rotation.x = -0.22;
    seatBack.receiveShadow = true;
    const headrest = new THREE.Mesh(unitBoxGeo, cockpitLeatherMat);
    headrest.scale.set(0.32, 0.22, 0.14);
    headrest.position.set(0, 2.52, 0.06);
    headrest.rotation.x = -0.18;
    headrest.receiveShadow = true;

    const hudBarC = new THREE.Mesh(unitBoxGeo, cyanGlowMat);
    hudBarC.scale.set(0.52, 0.16, 0.03);
    hudBarC.position.set(0, 2.18, -1.16);
    hudBarC.rotation.x = -0.45;
    const hudBarL = new THREE.Mesh(unitBoxGeo, goldGlowMat);
    hudBarL.scale.set(0.32, 0.115, 0.03);
    hudBarL.position.set(-0.56, 2.14, -1.1);
    hudBarL.rotation.set(-0.4, 0.35, 0);
    const hudBarR = new THREE.Mesh(unitBoxGeo, goldGlowMat);
    hudBarR.scale.set(0.32, 0.115, 0.03);
    hudBarR.position.set(0.56, 2.14, -1.1);
    hudBarR.rotation.set(-0.4, -0.35, 0);

    const yokeStem = new THREE.Mesh(unitCylGeo, gunmetalMat);
    yokeStem.position.set(0, 1.84, -0.96);
    yokeStem.scale.set(0.036, 0.42, 0.036);
    yokeStem.rotation.x = 0.25;
    yokeStem.receiveShadow = true;

    const yokeBar = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    yokeBar.position.set(0, 2.02, -0.9);
    yokeBar.scale.set(0.36, 0.04, 0.05);
    yokeBar.castShadow = true;
    yokeBar.receiveShadow = true;

    hullStaticGroup.add(
      dashMesh,
      seatBase,
      seatBack,
      headrest,
      hudBarC,
      hudBarL,
      hudBarR,
      yokeStem,
      yokeBar
    );

    for (const side of [-1, 1] as const) {
      const sillSeal = new THREE.Mesh(unitBoxGeo, cyanGlowMat);
      sillSeal.scale.set(0.035, 0.035, 1.65);
      sillSeal.position.set(side * 1.08, 2.07, -0.35);
      hullStaticGroup.add(sillSeal);
    }
  }

  // Swept Delta Blades (9.6 m span) seated at y = 1.68 so outer gyro halo clears cleanly above
  const portBladeGeo = registerGeo(ownedGeos, createDeltaBladeGeometry(-1));
  const stbdBladeGeo = registerGeo(ownedGeos, createDeltaBladeGeometry(1));

  for (const side of [-1, 1] as const) {
    const wx = side * 1.28;
    const wy = 1.68;
    const wz = 0.02;

    const blade = new THREE.Mesh(side < 0 ? portBladeGeo : stbdBladeGeo, obsidianLacquerMat);
    blade.position.set(wx, wy, wz);
    blade.castShadow = true;
    blade.receiveShadow = true;

    const fairing = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    fairing.scale.set(0.85, 0.3, 2.32);
    fairing.position.set(wx + side * 0.25, wy + 0.06, wz + 0.96);
    fairing.castShadow = true;
    fairing.receiveShadow = true;

    const leFinStrip = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    leFinStrip.scale.set(3.12, 0.065, 0.11);
    leFinStrip.position.set(wx + side * 2.115, wy + 0.13, wz + 0.73);
    leFinStrip.rotation.y = side * -0.502;
    leFinStrip.castShadow = true;
    leFinStrip.receiveShadow = true;

    // Wing trailing-edge MHD plasma trim slit directly backing the articulating louvers
    const tePlasmaSlit = new THREE.Mesh(unitBoxGeo, cyanGlowMat);
    tePlasmaSlit.scale.set(1.52, 0.046, 0.056);
    tePlasmaSlit.position.set(wx + side * 1.685, wy + 0.07, wz + 2.2);
    tePlasmaSlit.rotation.y = side * 0.266;

    // Canted downward liquid-gold bladelet winglet (span ±4.80 m)
    const winglet = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    winglet.scale.set(0.088, 0.56, 0.9);
    winglet.position.set(wx + side * 3.48, wy - 0.14, wz + 1.88);
    winglet.rotation.z = side * 0.32;
    winglet.castShadow = true;
    winglet.receiveShadow = true;

    const navLed = new THREE.Mesh(navPipGeo, side < 0 ? portNavMat : stbdNavMat);
    navLed.position.set(wx + side * 3.52, wy + 0.14, wz + 1.54);

    hullStaticGroup.add(blade, fairing, leFinStrip, tePlasmaSlit, winglet, navLed);
  }

  // Fixed magnetic stator stanchions cradling the elevated outer gyro halo ring (y = 2.02)
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const stator = new THREE.Mesh(unitBoxGeo, obsidianFrameMat);
    stator.scale.set(0.18, 0.12, 1.85);
    stator.position.set(Math.sin(ang) * 2.08, 2.02, 0.48 + Math.cos(ang) * 2.08);
    stator.rotation.y = ang;
    stator.castShadow = true;
    stator.receiveShadow = true;
    hullStaticGroup.add(stator);
  }

  // Ventral MHD shroud + 3 liquid-gold keel mount brackets
  const ventralShroudGeo = registerGeo(
    ownedGeos,
    new THREE.TorusGeometry(1.52, 0.105, 12, 40)
  );
  ventralShroudGeo.rotateX(HALF_PI);
  bakeAO(ventralShroudGeo, 0.45, 0.25);
  const ventralShroud = new THREE.Mesh(ventralShroudGeo, obsidianFrameMat);
  ventralShroud.position.set(0, 1.18, -0.35);
  ventralShroud.castShadow = true;
  ventralShroud.receiveShadow = true;
  hullStaticGroup.add(ventralShroud);

  for (let i = 0; i < 3; i++) {
    const ang = (i * TWO_PI) / 3;
    const bracket = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    bracket.scale.set(0.14, 0.26, 0.56);
    bracket.position.set(Math.sin(ang) * 1.24, 1.29, -0.35 + Math.cos(ang) * 1.24);
    bracket.rotation.y = ang;
    bracket.castShadow = true;
    bracket.receiveShadow = true;
    hullStaticGroup.add(bracket);
  }

  // Twin recessed aft MHD thruster exhaust bells (smooth 32-seg revolved shells) + tail marker pip
  const nozzleBellProfile = [
    new THREE.Vector2(0.37, -0.24),
    new THREE.Vector2(0.46, -0.24),
    new THREE.Vector2(0.49, -0.10),
    new THREE.Vector2(0.54, 0.08),
    new THREE.Vector2(0.56, 0.21),
    new THREE.Vector2(0.53, 0.24),
    new THREE.Vector2(0.48, 0.23),
    new THREE.Vector2(0.42, 0.02),
    new THREE.Vector2(0.37, -0.24),
  ];
  const nozzleOuterGeo = registerGeo(
    ownedGeos,
    new THREE.LatheGeometry(nozzleBellProfile, 32)
  );
  nozzleOuterGeo.rotateX(HALF_PI);
  bakeAO(nozzleOuterGeo, 0.45, 0.15);
  const nozzleInnerGeo = registerGeo(
    ownedGeos,
    new THREE.CylinderGeometry(0.32, 0.36, 0.14, 24, 1)
  );
  nozzleInnerGeo.rotateX(HALF_PI);

  for (const side of [-1, 1] as const) {
    const nzOuter = new THREE.Mesh(nozzleOuterGeo, gunmetalMat);
    nzOuter.position.set(side * 0.86, 1.96, 3.16);
    nzOuter.receiveShadow = true;
    const nzInner = new THREE.Mesh(nozzleInnerGeo, side < 0 ? cyanGlowMat : goldGlowMat);
    nzInner.position.set(side * 0.86, 1.96, 3.24);
    hullStaticGroup.add(nzOuter, nzInner);
  }
  const tailNav = new THREE.Mesh(navPipGeo, goldGlowMat);
  tailNav.position.set(0, 2.74, 2.18);
  hullStaticGroup.add(tailNav);

  if (isRival) {
    for (const side of [-1, 1] as const) {
      const hGlassGeo = registerGeo(ownedGeos, createPrismaticHatchGlassGeometry(side));
      const hGlassMesh = new THREE.Mesh(hGlassGeo, prismaticGlassMat);
      hGlassMesh.position.set(side * HINGE_X, HINGE_Y, HINGE_Z);
      hGlassMesh.renderOrder = 3;
      hullStaticGroup.add(hGlassMesh);

      const hF = new THREE.Vector3(side * 0.03 + side * HINGE_X, HINGE_Y, -1.04 + HINGE_Z);
      const hFN = new THREE.Vector3(side * 0.03 + side * HINGE_X, HINGE_Y, -0.68 + HINGE_Z);
      const hAN = new THREE.Vector3(side * 0.03 + side * HINGE_X, HINGE_Y, 0.68 + HINGE_Z);
      const hA = new THREE.Vector3(side * 0.03 + side * HINGE_X, HINGE_Y, 1.04 + HINGE_Z);
      const mFN = new THREE.Vector3(side * 0.62 + side * HINGE_X, -0.22 + HINGE_Y, -0.71 + HINGE_Z);
      const mAN = new THREE.Vector3(side * 0.62 + side * HINGE_X, -0.22 + HINGE_Y, 0.71 + HINGE_Z);
      const eF = new THREE.Vector3(side * 1.1 + side * HINGE_X, -0.84 + HINGE_Y, -0.94 + HINGE_Z);
      const eA = new THREE.Vector3(side * 1.1 + side * HINGE_X, -0.84 + HINGE_Y, 0.94 + HINGE_Z);
      const framePairs: Array<[THREE.Vector3, THREE.Vector3, number]> = [
        [hF, hA, 0.045],
        [eF, eA, 0.048],
        [hF, eF, 0.042],
        [hA, eA, 0.042],
        [hFN, mFN, 0.036],
        [mFN, eF, 0.032],
        [hAN, mAN, 0.036],
        [mAN, eA, 0.032],
        [mFN, mAN, 0.038],
      ];
      for (let i = 0; i < framePairs.length; i++) {
        const [a, b, r] = framePairs[i];
        hullStaticGroup.add(makeStrutMesh(a, b, r, unitCylGeo, liquidGoldMat, upAxis, scratchDir));
      }
    }
    hullStaticGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = false;
      }
    });
  }

  // Batch static hull once (preserving baked vertex AO colors & shadow flags)
  const hullBatch = batchStaticSubtree(hullStaticGroup, {
    preserveVertexColors: true,
    disposableGeometries: ownedGeos,
    sharedCacheGeometries: ownedGeos,
  });
  if (isRival) {
    for (let i = 0; i < hullBatch.createdMeshes.length; i++) {
      if (hullBatch.createdMeshes[i].material === prismaticGlassMat) {
        hullBatch.createdMeshes[i].name = 'stardust_canopy_glass';
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Dorsal Prismatic Boarding Hatch (twin gull-wing doors, 0° -> 68°)
  // ---------------------------------------------------------------------------
  const buildHatchDoor = (side: -1 | 1): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.name = side < 0 ? 'stardust_hatch_port' : 'stardust_hatch_starboard';
    pivot.position.set(side * HINGE_X, HINGE_Y, HINGE_Z);
    if (isRival) return pivot;

    const glassGeo = registerGeo(ownedGeos, createPrismaticHatchGlassGeometry(side));
    const glassMesh = new THREE.Mesh(glassGeo, prismaticGlassMat);
    glassMesh.name = side < 0 ? 'stardust_hatch_glass_port' : 'stardust_hatch_glass_starboard';
    glassMesh.renderOrder = 3;
    pivot.add(glassMesh);

    const frameGroup = new THREE.Group();
    const hF = new THREE.Vector3(side * 0.03, 0.0, -1.04);
    const hFN = new THREE.Vector3(side * 0.03, 0.0, -0.68);
    const hAN = new THREE.Vector3(side * 0.03, 0.0, 0.68);
    const hA = new THREE.Vector3(side * 0.03, 0.0, 1.04);
    const mFN = new THREE.Vector3(side * 0.62, -0.22, -0.71);
    const mAN = new THREE.Vector3(side * 0.62, -0.22, 0.71);
    const eF = new THREE.Vector3(side * 1.1, -0.84, -0.94);
    const eA = new THREE.Vector3(side * 1.1, -0.84, 0.94);

    const framePairs: Array<[THREE.Vector3, THREE.Vector3, number]> = [
      [hF, hA, 0.045],
      [eF, eA, 0.048],
      [hF, eF, 0.042],
      [hA, eA, 0.042],
      [hFN, mFN, 0.036],
      [mFN, eF, 0.032],
      [hAN, mAN, 0.036],
      [mAN, eA, 0.032],
      [mFN, mAN, 0.038],
    ];
    for (let i = 0; i < framePairs.length; i++) {
      const [a, b, r] = framePairs[i];
      const rib = makeStrutMesh(a, b, r, unitCylGeo, liquidGoldMat, upAxis, scratchDir);
      rib.castShadow = true;
      rib.receiveShadow = true;
      frameGroup.add(rib);
    }

    const knuckleGeo = registerGeo(ownedGeos, new THREE.CylinderGeometry(0.068, 0.068, 0.24, 20));
    knuckleGeo.rotateX(HALF_PI);
    bakeAO(knuckleGeo, 0.35, 0);
    for (const zOff of [-0.52, 0.52]) {
      const knuckle = new THREE.Mesh(knuckleGeo, liquidGoldMat);
      knuckle.position.set(0, 0, zOff);
      knuckle.castShadow = true;
      knuckle.receiveShadow = true;
      frameGroup.add(knuckle);
    }

    pivot.add(frameGroup);
    batchStaticSubtree(frameGroup, {
      preserveVertexColors: true,
      disposableGeometries: ownedGeos,
      sharedCacheGeometries: ownedGeos,
    });
    return pivot;
  };

  const portHatchPivot = buildHatchDoor(-1);
  const stbdHatchPivot = buildHatchDoor(1);
  hullGroup.add(portHatchPivot, stbdHatchPivot);

  // ---------------------------------------------------------------------------
  // 4. Elevated Rotating Outer Gyro Ring + Counter-Rotating Ventral Ring
  // ---------------------------------------------------------------------------
  const outerGyroTiltGroup = new THREE.Group();
  outerGyroTiltGroup.name = 'stardust_outer_gyro_tilt';
  outerGyroTiltGroup.position.set(0, 2.30, 0.48); // clears swept delta wings even at max combined gimbal tilt
  hullGroup.add(outerGyroTiltGroup);

  const outerGyroPivot = new THREE.Group();
  outerGyroPivot.name = 'stardust_outer_gyro_ring';
  outerGyroTiltGroup.add(outerGyroPivot);

  const outerShroudGeo = registerGeo(ownedGeos, new THREE.TorusGeometry(3.08, 0.1, 10, 44));
  outerShroudGeo.rotateX(HALF_PI);
  bakeAO(outerShroudGeo, 0.35, 0.1);
  const outerShroud = new THREE.Mesh(outerShroudGeo, liquidGoldMat);
  outerShroud.castShadow = !isRival;
  outerShroud.receiveShadow = true;
  outerGyroPivot.add(outerShroud);

  // 8 radial liquid-gold harmonic vane fin brackets welded around outer gyro shroud
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TWO_PI;
    const fin = new THREE.Mesh(unitBoxGeo, liquidGoldMat);
    fin.scale.set(0.14, 0.18, 0.28);
    fin.position.set(Math.cos(ang) * 3.08, 0.0, Math.sin(ang) * 3.08);
    fin.rotation.y = -ang;
    fin.castShadow = !isRival;
    fin.receiveShadow = true;
    outerGyroPivot.add(fin);
  }

  const outerPlasmaGeo = registerGeo(ownedGeos, new THREE.TorusGeometry(3.08, 0.056, 8, 36));
  outerPlasmaGeo.rotateX(HALF_PI);
  const outerPlasma = new THREE.Mesh(outerPlasmaGeo, goldGlowMat);
  outerGyroPivot.add(outerPlasma);

  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TWO_PI;
    const isCyan = i % 2 === 0;
    const node = new THREE.Mesh(nodeGeo, isCyan ? cyanGlowMat : goldGlowMat);
    node.position.set(Math.cos(ang) * 3.08, 0.0, Math.sin(ang) * 3.08);
    node.scale.setScalar(0.76);
    outerGyroPivot.add(node);
  }
  batchStaticSubtree(outerGyroPivot, {
    preserveVertexColors: true,
    disposableGeometries: ownedGeos,
    sharedCacheGeometries: ownedGeos,
  });

  const ventralGyroPivot = new THREE.Group();
  ventralGyroPivot.name = 'stardust_ventral_gyro_ring';
  ventralGyroPivot.position.set(0, 1.18, -0.35);
  hullGroup.add(ventralGyroPivot);

  const ventralPlasmaGeo = registerGeo(ownedGeos, new THREE.TorusGeometry(1.48, 0.055, 8, 32));
  ventralPlasmaGeo.rotateX(HALF_PI);
  const ventralPlasma = new THREE.Mesh(ventralPlasmaGeo, cyanGlowMat);
  ventralGyroPivot.add(ventralPlasma);

  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * TWO_PI;
    const pip = new THREE.Mesh(navPipGeo, cyanGlowMat);
    pip.position.set(Math.cos(ang) * 1.48, -0.02, Math.sin(ang) * 1.48);
    ventralGyroPivot.add(pip);
  }
  batchStaticSubtree(ventralGyroPivot, {
    preserveVertexColors: true,
    disposableGeometries: ownedGeos,
    sharedCacheGeometries: ownedGeos,
  });

  // ---------------------------------------------------------------------------
  // 5. Articulated Tri-Pod Magnetic Landing Feet (bottom flush at y = 0.0)
  // ---------------------------------------------------------------------------
  const localDown = new THREE.Vector3(0, -1, 0);
  const legDefs: Array<{
    name: string;
    hipX: number; hipY: number; hipZ: number;
    footX: number; footZ: number;
    retractDir: [number, number, number];
  }> = [
    {
      name: 'stardust_gear_nose',
      hipX: 0.0, hipY: 1.44, hipZ: -1.92,
      footX: 0.0, footZ: -2.52,
      retractDir: [0.0, -0.05, 1.0],
    },
    {
      name: 'stardust_gear_port',
      hipX: -1.26, hipY: 1.5, hipZ: 0.88,
      footX: -2.52, footZ: 1.46,
      retractDir: [0.78, 0.05, 0.62],
    },
    {
      name: 'stardust_gear_starboard',
      hipX: 1.26, hipY: 1.5, hipZ: 0.88,
      footX: 2.52, footZ: 1.46,
      retractDir: [-0.78, 0.05, 0.62],
    },
  ];

  const gearLegs: GearLegRig[] = [];
  if (!isRival) {
    const footPadProfile = [
      new THREE.Vector2(0.001, -FOOTPAD_BOTTOM_OFFSET_M),
      new THREE.Vector2(0.40, -FOOTPAD_BOTTOM_OFFSET_M),
      new THREE.Vector2(0.42, -FOOTPAD_BOTTOM_OFFSET_M + 0.025),
      new THREE.Vector2(0.35, -0.025),
      new THREE.Vector2(0.30, 0.0),
      new THREE.Vector2(0.001, 0.0),
    ];
    const footPadGeo = registerGeo(ownedGeos, new THREE.LatheGeometry(footPadProfile, 24));
    bakeAO(footPadGeo, 0.46, 0.42);

    const magCoilGeo = registerGeo(ownedGeos, new THREE.TorusGeometry(0.28, 0.032, 6, 20));
    magCoilGeo.rotateX(HALF_PI);

    for (let i = 0; i < legDefs.length; i++) {
      const def = legDefs[i];
      const legPivot = new THREE.Group();
      legPivot.name = def.name;
      legPivot.position.set(def.hipX, def.hipY, def.hipZ);

      const dx = def.footX - def.hipX;
      const dy = FOOTPAD_BOTTOM_OFFSET_M - def.hipY;
      const dz = def.footZ - def.hipZ;
      const deployedLength = Math.hypot(dx, dy, dz);

      const deployedDir = new THREE.Vector3(dx, dy, dz).normalize();
      const retractDir = new THREE.Vector3(
        def.retractDir[0],
        def.retractDir[1],
        def.retractDir[2]
      ).normalize();

      const qDeployed = new THREE.Quaternion().setFromUnitVectors(localDown, deployedDir);
      const qRetracted = new THREE.Quaternion().setFromUnitVectors(localDown, retractDir);

      const strutHolder = createLegStrutGroup(deployedLength, unitCylGeo, gunmetalMat);
      batchStaticSubtree(strutHolder, {
        preserveVertexColors: true,
        disposableGeometries: ownedGeos,
        sharedCacheGeometries: ownedGeos,
      });
      const strutMesh = strutHolder.children[0] as THREE.Mesh;
      strutMesh.castShadow = false;
      strutMesh.receiveShadow = true;
      legPivot.add(strutMesh);

      const footPivot = new THREE.Group();
      footPivot.name = `${def.name}_foot`;
      footPivot.position.set(0, -deployedLength, 0);

      const footPad = new THREE.Mesh(footPadGeo, liquidGoldMat);
      footPad.castShadow = false;
      footPad.receiveShadow = true;

      const magCoil = new THREE.Mesh(magCoilGeo, cyanGlowMat);
      magCoil.position.set(0, -FOOTPAD_BOTTOM_OFFSET_M + 0.036, 0);

      footPivot.add(footPad, magCoil);
      legPivot.add(footPivot);
      hullGroup.add(legPivot);

      const invVertCos = 1 / Math.max(0.35, -deployedDir.y);
      gearLegs.push({
        legPivot,
        footPivot,
        strutMesh,
        deployedLength,
        invVertCos,
        qDeployed,
        qRetracted,
      });
    }
  } else {
    for (let i = 0; i < legDefs.length; i++) {
      const def = legDefs[i];
      const legPivot = new THREE.Group();
      legPivot.name = def.name;
      legPivot.position.set(def.hipX, def.hipY, def.hipZ);
      legPivot.visible = false;
      const footPivot = new THREE.Group();
      footPivot.name = `${def.name}_foot`;
      legPivot.add(footPivot);
      hullGroup.add(legPivot);
      gearLegs.push({
        legPivot,
        footPivot,
        strutMesh: null,
        deployedLength: 1,
        invVertCos: 1,
        qDeployed: new THREE.Quaternion(),
        qRetracted: new THREE.Quaternion(),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Articulated MHD Plasma Trim Louvers (4 independent liquid-gold banks)
  // ---------------------------------------------------------------------------
  const buildLouverPivot = (
    name: string,
    x: number,
    y: number,
    z: number,
    yawOffset: number,
    width: number,
    depth: number,
    vertical: boolean
  ): THREE.Group => {
    const mount = new THREE.Group();
    mount.position.set(x, y, z);
    mount.rotation.y = yawOffset;
    hullGroup.add(mount);

    const pivot = new THREE.Group();
    pivot.name = name;
    const bank = createLouverBankGroup(width, depth, 3, vertical, unitBoxGeo, liquidGoldMat);
    batchStaticSubtree(bank, {
      preserveVertexColors: true,
      disposableGeometries: ownedGeos,
      sharedCacheGeometries: ownedGeos,
    });
    const louverMesh = bank.children[0] as THREE.Mesh;
    louverMesh.castShadow = false;
    louverMesh.receiveShadow = true;
    pivot.add(louverMesh);
    mount.add(pivot);
    return pivot;
  };

  const portElevonLouver = buildLouverPivot(
    'stardust_louver_port_elevon',
    -2.96, 1.75, 2.22, -0.266, 1.48, 0.42, false
  );
  const stbdElevonLouver = buildLouverPivot(
    'stardust_louver_stbd_elevon',
    2.96, 1.75, 2.22, 0.266, 1.48, 0.42, false
  );
  const portYawLouver = buildLouverPivot(
    'stardust_louver_port_yaw',
    -1.36, 1.96, 3.04, 0, 0.56, 0.46, true
  );
  const stbdYawLouver = buildLouverPivot(
    'stardust_louver_stbd_yaw',
    1.36, 1.96, 3.04, 0, 0.56, 0.46, true
  );

  // ---------------------------------------------------------------------------
  // 7. Zero-Allocation Runtime State & Articulation Control
  // ---------------------------------------------------------------------------
  const scratchConformEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  const scratchConformQuat = new THREE.Quaternion();
  let disposed = false;
  let simTimeSec = 0;
  let gearDeploy = 1;
  let groundPitchRad = 0;
  let groundRollRad = 0;
  // Indexed to gearLegs order: [nose(0), port(1), stbd(2)]
  const legOffsetsY: [number, number, number] = [0, 0, 0];
  let hatchOpen = 0;
  let pitchCmd = 0;
  let rollCmd = 0;
  let yawCmd = 0;
  let throttle = 0;

  const applyGear = (): void => {
    if (isRival) return;
    const eased = smoothstep(0, 1, gearDeploy);
    const conformW = smoothstep(0.65, 1.0, gearDeploy);
    const lenScale = lerp(GEAR_RETRACT_SCALE, 1, eased);
    const pTilt = clamp(finiteOr(groundPitchRad, 0), -MAX_PAD_TILT_RAD, MAX_PAD_TILT_RAD) * conformW;
    const rTilt = clamp(finiteOr(groundRollRad, 0), -MAX_PAD_TILT_RAD, MAX_PAD_TILT_RAD) * conformW;
    scratchConformEuler.set(pTilt, 0, rTilt);
    scratchConformQuat.setFromEuler(scratchConformEuler);

    for (let i = 0; i < gearLegs.length; i++) {
      const leg = gearLegs[i];
      const offY = clamp(finiteOr(legOffsetsY[i], 0), -MAX_OLEO_OFFSET_M, MAX_OLEO_OFFSET_M) * conformW;
      const adjScale = clamp(
        lenScale - (offY * leg.invVertCos) / leg.deployedLength,
        GEAR_RETRACT_SCALE,
        1.35
      );
      leg.legPivot.quaternion.slerpQuaternions(leg.qRetracted, leg.qDeployed, eased);
      if (leg.strutMesh) leg.strutMesh.scale.y = adjScale;
      leg.footPivot.position.y = -leg.deployedLength * adjScale;
      // Tilt magnetic footpad flush with craft-frame terrain slope
      leg.footPivot.quaternion.copy(leg.legPivot.quaternion).invert().multiply(scratchConformQuat);
    }
  };

  const applyHatch = (): void => {
    const angle = hatchOpen * GULL_WING_MAX_ANGLE_RAD;
    portHatchPivot.rotation.z = -angle;
    stbdHatchPivot.rotation.z = angle;
  };

  const applyControlSurfaces = (): void => {
    portElevonLouver.rotation.x = clamp(pitchCmd + rollCmd * 0.85, -1, 1) * MAX_LOUVER_PITCH_ROLL_RAD;
    stbdElevonLouver.rotation.x = clamp(pitchCmd - rollCmd * 0.85, -1, 1) * MAX_LOUVER_PITCH_ROLL_RAD;
    portYawLouver.rotation.y = yawCmd * MAX_LOUVER_YAW_RAD;
    stbdYawLouver.rotation.y = yawCmd * MAX_LOUVER_YAW_RAD;

    // Subtle elevated gyro ring gimbal tilt (stays >= 0.25 m clear above wings)
    outerGyroTiltGroup.rotation.x = pitchCmd * MAX_GYRO_GIMBAL_RAD;
    outerGyroTiltGroup.rotation.z = -rollCmd * MAX_GYRO_GIMBAL_RAD;
  };

  const applyGlow = (): void => {
    const pulse = 0.5 + 0.5 * Math.sin(simTimeSec * 2.6);
    const controlEnergy = Math.min(1, (Math.abs(pitchCmd) + Math.abs(rollCmd) + Math.abs(yawCmd)) * 0.35);
    goldGlowMat.emissiveIntensity = safeEmissive(0.5 + 0.14 * pulse + 0.14 * throttle + 0.04 * controlEnergy);
    cyanGlowMat.emissiveIntensity = safeEmissive(0.46 + 0.12 * (1 - pulse) + 0.16 * throttle + 0.06 * controlEnergy);
  };

  const setGearDeploy = (deploy01: number): void => {
    if (disposed) return;
    gearDeploy = clamp(finiteOr(deploy01, gearDeploy), 0, 1);
    applyGear();
  };

  const setTerrainConform = (
    pitchRad: number,
    rollRad: number,
    offsets?: readonly number[]
  ): void => {
    if (disposed) return;
    groundPitchRad = finiteOr(pitchRad, 0);
    groundRollRad = finiteOr(rollRad, 0);
    if (offsets) {
      // Public offset order matches Sol: [port, starboard, nose] -> gearLegs [1, 2, 0].
      if (offsets[0] !== undefined) legOffsetsY[1] = finiteOr(offsets[0], 0);
      if (offsets[1] !== undefined) legOffsetsY[2] = finiteOr(offsets[1], 0);
      if (offsets[2] !== undefined) legOffsetsY[0] = finiteOr(offsets[2], 0);
    }
    applyGear();
  };

  const setHatchOpen = (open01: number): void => {
    if (disposed) return;
    hatchOpen = clamp(finiteOr(open01, hatchOpen), 0, 1);
    applyHatch();
  };

  const setControlSurfaces = (pitch: number, roll: number, yaw: number): void => {
    if (disposed) return;
    pitchCmd = clamp(finiteOr(pitch, pitchCmd), -1, 1);
    rollCmd = clamp(finiteOr(roll, rollCmd), -1, 1);
    yawCmd = clamp(finiteOr(yaw, yawCmd), -1, 1);
    applyControlSurfaces();
    applyGlow();
  };

  const setThrottle = (throttle01: number): void => {
    if (disposed) return;
    throttle = clamp(finiteOr(throttle01, throttle), 0, 1);
    applyGlow();
  };

  const setWeatheringState = (state: CraftWeatheringState): void => {
    if (disposed) return;
    syncCraftWeatheringUniforms(weatheringUniforms, state);
  };

  const update = (dt: number, simTime?: number): void => {
    if (disposed) return;
    const safeDt = clamp(finiteOr(dt, 0), 0, 0.25);
    simTimeSec =
      simTime !== undefined && Number.isFinite(simTime) ? simTime : simTimeSec + safeDt;

    const spinRate = 1 + throttle * 1.65 + Math.abs(yawCmd) * 0.45;
    outerGyroPivot.rotation.y += safeDt * 0.55 * spinRate;
    ventralGyroPivot.rotation.y -= safeDt * 0.92 * spinRate;
    applyGlow();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const geo of ownedGeos) {
      geo.dispose();
    }
    ownedGeos.clear();
    for (const mat of ownedMats) {
      mat.dispose();
    }
    ownedMats.clear();
    releaseStardustPanelTextures();
    root.clear();
  };

  // Initialize deterministic resting hero pose (gear deployed flush at y = 0, hatch sealed)
  applyGear();
  applyHatch();
  applyControlSurfaces();
  applyGlow();

  return {
    group: root,
    weatheringUniforms,
    parts: {
      hullGroup,
      portHatchPivot,
      stbdHatchPivot,
      outerGyroTiltGroup,
      outerGyroPivot,
      ventralGyroPivot,
      gearLegPivots: [gearLegs[0].legPivot, gearLegs[1].legPivot, gearLegs[2].legPivot],
      gearFootPivots: [gearLegs[0].footPivot, gearLegs[1].footPivot, gearLegs[2].footPivot],
      portElevonLouver,
      stbdElevonLouver,
      portYawLouver,
      stbdYawLouver,
    },
    setGearDeploy,
    setTerrainConform,
    setHatchOpen,
    setControlSurfaces,
    setThrottle,
    setWeatheringState,
    update,
    dispose,
  };
}
