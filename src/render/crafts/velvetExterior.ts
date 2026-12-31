import * as THREE from 'three';
import { batchStaticSubtree } from '../../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../../sim/craftSpecs';
import { clamp, lerp, smoothstep } from '../../sim/math';
import { bakeVertexCreviceAO } from '../ambientOcclusion';
import {
  applyCraftWeathering,
  createCraftWeatheringUniforms,
  type CraftWeatheringUniforms,
} from './craftWeathering';

const SPEC = CRAFT_SPECS.velvet_saucer;

const SAUCER_OUTER_RADIUS = SPEC.wingspan * 0.5; // 4.60 m (9.2 m nominal diameter)
const LEG_COUNT = 3;
// 60 deg, 180 deg (-Z nose), 300 deg keep the +Z (0 deg) ventral ramp corridor wide open.
const LEG_ANGLES_RAD: readonly number[] = [Math.PI / 3, Math.PI, (Math.PI * 5) / 3];
const LEG_HIP_RADIUS = 1.95;
const LEG_HIP_Y = 0.78;
const LEG_LENGTH = 1.06;
const LEG_PAD_HEIGHT = 0.13;
const LEG_ROT_STOWED = -0.18;
const LEG_ROT_DEPLOYED = Math.asin((LEG_HIP_Y - LEG_PAD_HEIGHT) / LEG_LENGTH); // ~0.6599 rad -> pad bottom y = 0.000 m

const RAMP_WIDTH = 1.16;
const RAMP_UPPER_LEN = 1.65;
const RAMP_LOWER_LEN = 1.48;
const RAMP_DECK_THICKNESS = 0.06;
const RAMP_UPPER_HINGE_Y_STOW = 0.84;
const RAMP_UPPER_HINGE_Z_STOW = 1.65;
const RAMP_UPPER_HINGE_Y_OPEN = 0.76;
const RAMP_UPPER_HINGE_Z_OPEN = 2.02;
const RAMP_UPPER_ROT_OPEN = 0.255;
const RAMP_LOWER_Z_STOW = 0.18;
// Exact ground contact including rampLowerPivot local offset (-0.01, RAMP_UPPER_LEN - 0.02) and beveled underside toe.
const RAMP_LOWER_HINGE_Y_OPEN =
  RAMP_UPPER_HINGE_Y_OPEN -
  0.01 * Math.cos(RAMP_UPPER_ROT_OPEN) -
  (RAMP_UPPER_LEN - 0.02) * Math.sin(RAMP_UPPER_ROT_OPEN);
const RAMP_LOWER_TOE_UNDERSIDE = RAMP_DECK_THICKNESS * 0.85 * 0.48 + 0.011;
const RAMP_LOWER_WORLD_ROT_OPEN = Math.asin(
  Math.max(0, RAMP_LOWER_HINGE_Y_OPEN - RAMP_LOWER_TOE_UNDERSIDE) / (RAMP_LOWER_LEN - 0.06)
);
const RAMP_LOWER_LOCAL_ROT_OPEN = RAMP_LOWER_WORLD_ROT_OPEN - RAMP_UPPER_ROT_OPEN;
const RAMP_TOE_Z_OPEN =
  RAMP_UPPER_HINGE_Z_OPEN +
  RAMP_UPPER_LEN * Math.cos(RAMP_UPPER_ROT_OPEN) +
  RAMP_LOWER_LEN * Math.cos(RAMP_LOWER_WORLD_ROT_OPEN);

const LOUVER_COUNT = 12;
const LOUVER_RING_RADIUS = 3.56;
const LOUVER_RING_Y = 1.70;
const DISCO_BEZEL_COUNT = 36;
const DISCO_PER_CHANNEL = 12;

// Emissive discipline: non-accent structural trims = 0.0, secondary accents <= 0.65, disco lenses <= 0.88.
const NON_ACCENT_EMISSIVE_CAP = 0.0;
const SECONDARY_ACCENT_EMISSIVE = 0.62;
const DISCO_BASE_EMISSIVE: readonly [number, number, number] = [0.78, 0.74, 0.72];
const DISCO_PULSE_AMP = 0.10; // peak <= 0.88 (strictly <= 0.90)

const ROYAL_PLUM_HEX = SPEC.shellColorHex; // 0x35264e
const IRIDESCENT_LILAC_HEX = SPEC.accentTrimHex; // 0xa292d4
const POLISHED_GOLD_HEX = 0xe4b95c;
const DARK_CHASSIS_HEX = 0x1a1326;
const CANOPY_SMOKE_HEX = SPEC.canopyTintHex; // 0x523688
const COANDA_MAGENTA_HEX = SPEC.accentColorHex; // 0xff3ea5
const RIM_PALETTE = SPEC.rimPalette; // [0xff3ea5, 0xffd166, 0x00f5ff]

// Avrocar / Studio-54 stepped lenticular profiles (parked bottom at y = 0.00 m via tri-leg mag-pads).
// Upper profile ordered outer -> inner (+Y increasing) so LatheGeometry normals face outward/upward.
const UPPER_HULL_PROFILE: readonly { r: number; y: number }[] = [
  { r: 4.46, y: 1.30 },
  { r: 4.40, y: 1.36 },
  { r: 4.10, y: 1.50 },
  { r: 3.45, y: 1.72 },
  { r: 2.75, y: 1.96 },
  { r: 2.05, y: 2.15 },
  { r: 1.52, y: 2.26 },
  { r: 1.34, y: 2.28 },
];

// Lower profile ordered inner -> outer (+Y rising at outer edge) so LatheGeometry normals face outward/downward.
const LOWER_HULL_PROFILE: readonly { r: number; y: number }[] = [
  { r: 0.02, y: 0.62 },
  { r: 1.05, y: 0.60 },
  { r: 1.62, y: 0.56 },
  { r: 2.35, y: 0.61 },
  { r: 3.18, y: 0.72 },
  { r: 3.92, y: 0.89 },
  { r: 4.38, y: 1.07 },
  { r: 4.46, y: 1.15 },
];

/**
 * Configuration options for {@link createVelvetExterior}.
 */
export interface VelvetExteriorOptions {
  /** Shared weathering uniforms from `createCraftWeatheringUniforms()` (one compiled shader across all 4 craft). */
  weatheringUniforms?: CraftWeatheringUniforms;
  /** Initial articulated landing-gear deployment `[0..1]` (default `0`). */
  initialGearDeploy?: number;
  /** Initial ventral boarding ramp & hatch opening `[0..1]` (default `0`). */
  initialHatchOpen?: number;
  /** Build detail level: `'hero'` (default, full interior/gear/ramp) or `'rival'` (~15 dc, no shadows). */
  lod?: 'hero' | 'rival';
}

/**
 * Dimensional metadata exported by the Velvet Saucer exterior rig.
 */
export interface VelvetExteriorSpecs {
  readonly radiusM: number;
  readonly diameterM: number;
  readonly heightM: number;
  readonly parkedDeckY: number;
  readonly legCount: number;
  readonly legAnglesRad: readonly number[];
  readonly maxDrawables: number;
  readonly rampToeZOpen: number;
}

/**
 * Hero exterior rig controller for the Tier 2 Velvet Saucer.
 */
export interface VelvetExteriorRig {
  readonly group: THREE.Group;
  readonly weatheringUniforms: CraftWeatheringUniforms;
  readonly specs: VelvetExteriorSpecs;
  /** Deploy/retract articulated tri-leg mag-pads (`0` stowed inside wells .. `1` pads grounded at `y = 0`). */
  setGearDeploy(alpha: number): void;
  /** Tilt deployed mag-pads flush with terrain slope and apply per-leg vertical oleo offsets `[port, starboard, nose]` (m). */
  setTerrainConform(pitchRad: number, rollRad: number, offsets?: readonly number[]): void;
  /** Open/close ventral clamshell bay doors and telescoping boarding ramp (`0` flush .. `1` grounded at `y = 0`). */
  setHatchOpen(alpha: number): void;
  /** Articulate the 12 radial Coanda louver shutters (`pitch`, `roll`, `yaw` in `[-1..1]`). */
  setControlSurfaces(pitch: number, roll: number, yaw: number): void;
  /** Advance disco rim optic shimmer, louver glow response, and counter-rotating ventral Coanda intake (zero GC). */
  update(dt: number, simTime: number, throttle?: number): void;
  getGearDeploy(): number;
  getHatchOpen(): number;
  /** Idempotent full teardown of all surviving geometries, materials, DataTextures, and InstancedMeshes. */
  dispose(): void;
}

const VELVET_EXTERIOR_SPECS: VelvetExteriorSpecs = Object.freeze({
  radiusM: SAUCER_OUTER_RADIUS,
  diameterM: SPEC.wingspan,
  heightM: 3.04,
  parkedDeckY: 1.24,
  legCount: LEG_COUNT,
  legAnglesRad: Object.freeze([...LEG_ANGLES_RAD]),
  maxDrawables: 32,
  rampToeZOpen: RAMP_TOE_Z_OPEN,
});

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Deterministic integer hash for crisp DOM-free procedural panel maps. */
function hash2i(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0;
  n = ((n ^ (n >> 13)) * 1274126177) | 0;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

const MAX_PAD_TILT_RAD = 0.28;
const MAX_OLEO_OFFSET_M = 0.16;

interface VelvetPanelTextureSet {
  albedoTex: THREE.DataTexture;
  roughnessTex: THREE.DataTexture;
  normalTex: THREE.DataTexture;
}

let cachedVelvetTexSet: VelvetPanelTextureSet | null = null;
let velvetTexRefCount = 0;

/**
 * Create DOM-free 256×256 brushed lilac-plum hull panel albedo, roughness &
 * tangent-space normal DataTextures (radial seam grooves, alternating plate grain,
 * and subtle micro-rivet trim).
 */
function createVelvetPanelTextures(): VelvetPanelTextureSet {
  const size = 256;
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  const cell = 32; // 8×8 panel plates across the wrapped UV shell
  for (let y = 0; y < size; y++) {
    const py = y % cell;
    const tileY = (y / cell) | 0;
    for (let x = 0; x < size; x++) {
      const px = x % cell;
      const tileX = (x / cell) | 0;

      const pIdx = y * size + x;
      const idx = pIdx * 4;
      const panelHash = hash2i(tileX + 11, tileY + 29);
      const streak = Math.sin((y * 0.42 + panelHash * 6.283) + Math.sin(x * 0.08) * 1.1) * 0.5 + 0.5;
      const microGrain = (hash2i(x, y) - 0.5) * 0.06;

      // Panel seam groove & adjacent rivet line
      const onSeam = px === 0 || py === 0;
      const onHighlight = px === 1 || py === 1;
      const nearSeamEdge = px === 3 || px === cell - 3 || py === 3 || py === cell - 3;
      const rivetSpacing = (px % 8 === 4 && (py === 3 || py === cell - 3)) || (py % 8 === 4 && (px === 3 || px === cell - 3));
      const isRivet = nearSeamEdge && rivetSpacing;

      const plateShift = (panelHash - 0.5) * 0.08;
      let lum = 0.88 + plateShift + (streak - 0.5) * 0.07 + microGrain;
      let rFactor = 0.78 + (panelHash - 0.5) * 0.08 + (1 - streak) * 0.08;
      let h = 0.58 + plateShift * 0.45 + (streak - 0.5) * 0.06 + microGrain * 0.35;

      if (onSeam) {
        lum = 0.48;
        rFactor = 0.98;
        h = 0.08;
      } else if (onHighlight) {
        lum = Math.min(1.0, lum + 0.07);
        rFactor = Math.max(0.68, rFactor - 0.06);
        h = 0.74;
      } else if (isRivet) {
        lum = 0.62;
        rFactor = 0.92;
        h = 0.24;
      }

      heights[pIdx] = h;

      // Faint lilac-violet tint preserved so base material color controls royal-plum vs lilac balance.
      albedoData[idx] = clamp(Math.round(lum * 246), 0, 255);
      albedoData[idx + 1] = clamp(Math.round(lum * 238), 0, 255);
      albedoData[idx + 2] = clamp(Math.round(lum * 255), 0, 255);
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

  const albedoTex = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  albedoTex.colorSpace = THREE.SRGBColorSpace;
  albedoTex.wrapS = THREE.RepeatWrapping;
  albedoTex.wrapT = THREE.RepeatWrapping;
  albedoTex.magFilter = THREE.LinearFilter;
  albedoTex.minFilter = THREE.LinearMipmapLinearFilter;
  albedoTex.generateMipmaps = true;
  albedoTex.repeat.set(3, 1);
  albedoTex.needsUpdate = true;

  const roughnessTex = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessTex.colorSpace = THREE.NoColorSpace;
  roughnessTex.wrapS = THREE.RepeatWrapping;
  roughnessTex.wrapT = THREE.RepeatWrapping;
  roughnessTex.magFilter = THREE.LinearFilter;
  roughnessTex.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessTex.generateMipmaps = true;
  roughnessTex.repeat.set(3, 1);
  roughnessTex.needsUpdate = true;

  const normalTex = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  normalTex.colorSpace = THREE.NoColorSpace;
  normalTex.wrapS = THREE.RepeatWrapping;
  normalTex.wrapT = THREE.RepeatWrapping;
  normalTex.magFilter = THREE.LinearFilter;
  normalTex.minFilter = THREE.LinearMipmapLinearFilter;
  normalTex.generateMipmaps = true;
  normalTex.repeat.set(3, 1);
  normalTex.needsUpdate = true;

  return { albedoTex, roughnessTex, normalTex };
}

function acquireVelvetPanelTextures(): VelvetPanelTextureSet {
  if (!cachedVelvetTexSet) {
    cachedVelvetTexSet = createVelvetPanelTextures();
  }
  velvetTexRefCount++;
  return cachedVelvetTexSet;
}

function releaseVelvetPanelTextures(): void {
  if (velvetTexRefCount <= 0) return;
  velvetTexRefCount--;
  if (velvetTexRefCount === 0 && cachedVelvetTexSet) {
    cachedVelvetTexSet.albedoTex.dispose();
    cachedVelvetTexSet.roughnessTex.dispose();
    cachedVelvetTexSet.normalTex.dispose();
    cachedVelvetTexSet = null;
  }
}

/** Multiply a subtle flat vertex tint into geometry `color` before baking crevice AO. */
function tintGeometryColor(geo: THREE.BufferGeometry, r: number, g: number, b: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos) return geo;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    colors[o] = r;
    colors[o + 1] = g;
    colors[o + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** Build contoured ventral boarding ramp segment extending along +Z from `0` to `length`, top deck at `y = 0`. */
function buildRampDeckGeometry(length: number, width: number, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  // Cross-section in (x = local Z, y = vertical thickness), tapered nose/toe tip kissing y = 0.00.
  shape.moveTo(0, 0);
  shape.lineTo(length, 0);
  shape.lineTo(length - 0.06, -thickness * 0.48);
  shape.lineTo(0.05, -thickness);
  shape.lineTo(0, -thickness * 0.85);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.01,
    bevelSegments: 1,
    curveSegments: 4,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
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

/** Build sleek tapered radial Coanda louver shutter vane centered around its hinge line. */
function buildCoandaVaneGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.34, 0.0);
  shape.lineTo(0.34, 0.0);
  shape.lineTo(0.28, 0.021);
  shape.lineTo(0.06, 0.030);
  shape.lineTo(-0.22, 0.032);
  shape.lineTo(-0.36, 0.018);
  shape.lineTo(-0.38, 0.009);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.62,
    bevelEnabled: true,
    bevelThickness: 0.009,
    bevelSize: 0.009,
    bevelSegments: 3,
    curveSegments: 6,
  });
  geo.translate(0, -0.016, -0.31);
  geo.rotateY(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Build the upgraded Tier 2 Velvet Saucer hero exterior rig. */
export function createVelvetExterior(options?: VelvetExteriorOptions): VelvetExteriorRig {
  const isRival = options?.lod === 'rival';
  const group = new THREE.Group();
  group.name = 'velvet_saucer_hero_exterior';

  const weatheringUniforms = options?.weatheringUniforms ?? createCraftWeatheringUniforms();
  const mergedGeos = new Set<THREE.BufferGeometry>();
  const trackedMaterials = new Set<THREE.Material>();
  const trackedInstanced: THREE.InstancedMesh[] = [];

  const trackMat = <T extends THREE.Material>(m: T): T => {
    trackedMaterials.add(m);
    return m;
  };
  const trackInst = <T extends THREE.InstancedMesh>(inst: T): T => {
    trackedInstanced.push(inst);
    return inst;
  };

  // --- Shared cached DOM-free procedural panel textures ---
  const { albedoTex, roughnessTex, normalTex } = acquireVelvetPanelTextures();
  const hullNormalScale = new THREE.Vector2(0.42, 0.42);
  const trimNormalScale = new THREE.Vector2(0.32, 0.32);

  // --- Signature Iridescent Lilac / Royal-Plum / Polished-Gold PBR Palette ---
  // All hull/trim PBR materials share `applyCraftWeathering` ('craft-weather-pbr-v1').
  const iridescentShellMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xa790dc,
      map: albedoTex,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: hullNormalScale,
      vertexColors: true,
      metalness: 0.78,
      roughness: 0.54, // effective ~0.41..0.53 via roughnessMap -> satin sheen without whiteout
      iridescence: 0.78,
      iridescenceIOR: 1.42,
      iridescenceThicknessRange: [240, 480],
      clearcoat: 0.42,
      clearcoatRoughness: 0.34,
      emissive: 0x000000,
      emissiveIntensity: NON_ACCENT_EMISSIVE_CAP,
      envMapIntensity: 0.65,
    })
  );
  applyCraftWeathering(iridescentShellMat, weatheringUniforms);

  const plumHullMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: ROYAL_PLUM_HEX,
      map: albedoTex,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: hullNormalScale,
      vertexColors: true,
      metalness: 0.68,
      roughness: 0.58,
      emissive: 0x000000,
      emissiveIntensity: NON_ACCENT_EMISSIVE_CAP,
      envMapIntensity: 0.52,
    })
  );
  applyCraftWeathering(plumHullMat, weatheringUniforms);

  const goldTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: POLISHED_GOLD_HEX,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: trimNormalScale,
      vertexColors: true,
      metalness: 0.90,
      roughness: 0.44,
      emissive: 0x000000,
      emissiveIntensity: NON_ACCENT_EMISSIVE_CAP,
      envMapIntensity: 0.70,
    })
  );
  applyCraftWeathering(goldTrimMat, weatheringUniforms);

  const lilacTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: IRIDESCENT_LILAC_HEX,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: trimNormalScale,
      vertexColors: true,
      metalness: 0.80,
      roughness: 0.50,
      emissive: 0x000000,
      emissiveIntensity: NON_ACCENT_EMISSIVE_CAP,
      envMapIntensity: 0.58,
    })
  );
  applyCraftWeathering(lilacTrimMat, weatheringUniforms);

  const darkChassisMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: DARK_CHASSIS_HEX,
      roughnessMap: roughnessTex,
      normalMap: normalTex,
      normalScale: trimNormalScale,
      vertexColors: true,
      metalness: 0.56,
      roughness: 0.66,
      emissive: 0x000000,
      emissiveIntensity: NON_ACCENT_EMISSIVE_CAP,
      envMapIntensity: 0.38,
    })
  );
  applyCraftWeathering(darkChassisMat, weatheringUniforms);

  // Smoked faceted dorsal dome glass (zero transmission overhead, crisp clearcoat highlight).
  const domeGlassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: CANOPY_SMOKE_HEX,
      metalness: 0.16,
      roughness: 0.22,
      clearcoat: 0.75,
      clearcoatRoughness: 0.18,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      emissive: 0x000000,
      emissiveIntensity: NON_ACCENT_EMISSIVE_CAP,
      envMapIntensity: 0.80,
    })
  );

  // Secondary non-disco accent trim emissive (<= 0.62, well below 0.90 cap).
  const coandaAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: COANDA_MAGENTA_HEX,
      emissive: COANDA_MAGENTA_HEX,
      emissiveIntensity: SECONDARY_ACCENT_EMISSIVE,
      metalness: 0.28,
      roughness: 0.46,
      envMapIntensity: 0.24,
    })
  );

  // Three signature disco rim optic jewel materials pulled from CRAFT_SPECS.velvet_saucer.rimPalette.
  const discoMats: [
    THREE.MeshStandardMaterial,
    THREE.MeshStandardMaterial,
    THREE.MeshStandardMaterial,
  ] = [
    trackMat(
      new THREE.MeshStandardMaterial({
        color: RIM_PALETTE[0],
        emissive: RIM_PALETTE[0],
        emissiveIntensity: DISCO_BASE_EMISSIVE[0],
        metalness: 0.22,
        roughness: 0.38,
        envMapIntensity: 0.30,
      })
    ),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: RIM_PALETTE[1],
        emissive: RIM_PALETTE[1],
        emissiveIntensity: DISCO_BASE_EMISSIVE[1],
        metalness: 0.30,
        roughness: 0.34,
        envMapIntensity: 0.36,
      })
    ),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: RIM_PALETTE[2],
        emissive: RIM_PALETTE[2],
        emissiveIntensity: DISCO_BASE_EMISSIVE[2],
        metalness: 0.22,
        roughness: 0.38,
        envMapIntensity: 0.30,
      })
    ),
  ];

  // --- 1. Static Hull Assembly (batched by material -> 6 drawables, 2 shadow casters) ---
  const staticHullGroup = new THREE.Group();
  staticHullGroup.name = 'velvet_static_hull';
  group.add(staticHullGroup);

  const upperLathePts = UPPER_HULL_PROFILE.map((p) => new THREE.Vector2(p.r, p.y));
  const upperShellGeo = bakeVertexCreviceAO(new THREE.LatheGeometry(upperLathePts, 48), 0.52, {
    baseWeight: 0.16,
    minAO: 0.38,
  });
  const upperShell = new THREE.Mesh(upperShellGeo, iridescentShellMat);
  upperShell.castShadow = true;
  upperShell.receiveShadow = true;
  staticHullGroup.add(upperShell);

  // Subtle dorsal apron crown blending iridescent lilac collar into royal-plum deck ring.
  const upperCapLipGeo = bakeVertexCreviceAO(
    new THREE.TorusGeometry(2.75, 0.042, 8, 48),
    0.45,
    { baseWeight: 0.10 }
  );
  upperCapLipGeo.rotateX(Math.PI * 0.5);
  upperCapLipGeo.translate(0, 1.97, 0);
  const upperCapLip = new THREE.Mesh(upperCapLipGeo, iridescentShellMat);
  upperCapLip.castShadow = true;
  upperCapLip.receiveShadow = true;
  staticHullGroup.add(upperCapLip);

  const lowerLathePts = LOWER_HULL_PROFILE.map((p) => new THREE.Vector2(p.r, p.y));
  const lowerShellGeo = bakeVertexCreviceAO(new THREE.LatheGeometry(lowerLathePts, 48), 0.62, {
    baseWeight: 0.28,
    minAO: 0.34,
  });
  const lowerShell = new THREE.Mesh(lowerShellGeo, plumHullMat);
  lowerShell.castShadow = true;
  lowerShell.receiveShadow = true;
  staticHullGroup.add(lowerShell);

  // 3 sculpted ventral landing-gear well fairings aligned with leg azimuths (60°, 180°, 300°).
  for (let i = 0; i < LEG_COUNT; i++) {
    const a = LEG_ANGLES_RAD[i];
    const wellGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.68, 0.18, 1.24), 0.58);
    const well = new THREE.Mesh(wellGeo, plumHullMat);
    well.position.set(Math.sin(a) * 2.42, 0.69, Math.cos(a) * 2.42);
    well.rotation.y = a;
    well.castShadow = true;
    well.receiveShadow = true;
    staticHullGroup.add(well);
  }

  // Twin aft Coanda plasma thruster exhaust cowls (+Z aft side-by-side shrouds).
  for (const side of [-1, 1]) {
    const cowlGeo = bakeVertexCreviceAO(new THREE.CylinderGeometry(0.32, 0.38, 1.05, 16), 0.55);
    cowlGeo.rotateX(Math.PI * 0.5);
    cowlGeo.scale(1.32, 0.68, 1.0);
    const cowl = new THREE.Mesh(cowlGeo, plumHullMat);
    cowl.position.set(side * 1.92, 1.18, 3.86);
    cowl.castShadow = true;
    cowl.receiveShadow = true;
    staticHullGroup.add(cowl);

    const nozzleTrimGeo = bakeVertexCreviceAO(new THREE.TorusGeometry(0.31, 0.032, 8, 20), 0.45);
    nozzleTrimGeo.scale(1.26, 0.66, 1.0);
    const nozzleTrim = new THREE.Mesh(nozzleTrimGeo, goldTrimMat);
    nozzleTrim.position.set(side * 1.92, 1.18, 4.38);
    nozzleTrim.receiveShadow = true;
    staticHullGroup.add(nozzleTrim);

    const throatGeo = new THREE.CircleGeometry(0.27, 16);
    throatGeo.scale(1.24, 0.64, 1.0);
    const throat = new THREE.Mesh(throatGeo, coandaAccentMat);
    throat.position.set(side * 1.92, 1.18, 4.35);
    staticHullGroup.add(throat);
  }

  // Ventral boarding ramp bay recessed surround collar (+Z aft corridor).
  const bayRimLeftGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.11, 0.14, 1.72), 0.55);
  const bayRimLeft = new THREE.Mesh(bayRimLeftGeo, goldTrimMat);
  bayRimLeft.position.set(-(RAMP_WIDTH * 0.5 + 0.09), 0.72, 2.75);
  bayRimLeft.receiveShadow = true;
  staticHullGroup.add(bayRimLeft);

  const bayRimRightGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.11, 0.14, 1.72), 0.55);
  const bayRimRight = new THREE.Mesh(bayRimRightGeo, goldTrimMat);
  bayRimRight.position.set(RAMP_WIDTH * 0.5 + 0.09, 0.72, 2.75);
  bayRimRight.receiveShadow = true;
  staticHullGroup.add(bayRimRight);

  const bayThresholdGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(RAMP_WIDTH + 0.28, 0.14, 0.16), 0.55);
  const bayThreshold = new THREE.Mesh(bayThresholdGeo, goldTrimMat);
  bayThreshold.position.set(0, 0.74, 1.94);
  bayThreshold.receiveShadow = true;
  staticHullGroup.add(bayThreshold);

  // Polished gold concentric hull trims, bumper retaining lips, and dorsal collar bezel.
  const goldRings: Array<{ r: number; tube: number; y: number; segs: number }> = [
    { r: SAUCER_OUTER_RADIUS - 0.08, tube: 0.032, y: 1.315, segs: 56 },
    { r: SAUCER_OUTER_RADIUS - 0.08, tube: 0.032, y: 1.135, segs: 56 },
    { r: 3.16, tube: 0.024, y: 1.82, segs: 48 },
    { r: 1.44, tube: 0.072, y: 2.30, segs: 48 },
    { r: 1.56, tube: 0.052, y: 0.57, segs: 36 },
  ];
  for (const ring of goldRings) {
    const geo = bakeVertexCreviceAO(new THREE.TorusGeometry(ring.r, ring.tube, 8, ring.segs), 0.40);
    geo.rotateX(Math.PI * 0.5);
    const mesh = new THREE.Mesh(geo, goldTrimMat);
    mesh.position.y = ring.y;
    mesh.receiveShadow = true;
    staticHullGroup.add(mesh);
  }

  // 6 arched geodesic polished-gold canopy frame ribs curving across the smoked dome.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const ribGeo = bakeVertexCreviceAO(new THREE.TorusGeometry(1.36, 0.028, 6, 20, Math.PI), 0.42);
    ribGeo.scale(1.0, 0.56, 1.0);
    const rib = new THREE.Mesh(ribGeo, goldTrimMat);
    rib.position.y = 2.28;
    rib.rotation.y = a;
    rib.receiveShadow = true;
    staticHullGroup.add(rib);
  }

  // 12 radial lilac upper-deck vent plate rims + 12 gold louver hinge pins flanking the louver ring.
  const strakeGeoShared = bakeVertexCreviceAO(createChamferedBoxGeo(0.085, 0.04, 1.18, 0.011, 2), 0.48);
  const ventRimGeoShared = bakeVertexCreviceAO(createChamferedBoxGeo(0.70, 0.022, 0.075, 0.007, 2), 0.48);
  const pinGeoShared = bakeVertexCreviceAO(new THREE.CylinderGeometry(0.024, 0.024, 0.72, 12), 0.40);
  pinGeoShared.rotateZ(Math.PI * 0.5);
  for (let i = 0; i < LOUVER_COUNT; i++) {
    const ribAngle = ((i + 0.5) / LOUVER_COUNT) * Math.PI * 2;
    const strake = new THREE.Mesh(strakeGeoShared, lilacTrimMat);
    strake.position.set(Math.sin(ribAngle) * 3.52, 1.72, Math.cos(ribAngle) * 3.52);
    strake.rotation.order = 'YXZ';
    strake.rotation.set(0.32, ribAngle, 0);
    strake.receiveShadow = true;
    staticHullGroup.add(strake);

    const pinAngle = (i / LOUVER_COUNT) * Math.PI * 2;
    const sa = Math.sin(pinAngle);
    const ca = Math.cos(pinAngle);
    const pin = new THREE.Mesh(pinGeoShared, goldTrimMat);
    pin.position.set(sa * LOUVER_RING_RADIUS, LOUVER_RING_Y + 0.015, ca * LOUVER_RING_RADIUS);
    pin.rotation.y = pinAngle;
    pin.receiveShadow = true;
    staticHullGroup.add(pin);

    // Chamfered inner/outer vent plate collar strips framing each louver bay.
    for (const rOff of [-0.36, 0.36]) {
      const r = LOUVER_RING_RADIUS + rOff;
      const rim = new THREE.Mesh(ventRimGeoShared, lilacTrimMat);
      rim.position.set(sa * r, LOUVER_RING_Y - rOff * 0.31, ca * r);
      rim.rotation.order = 'YXZ';
      rim.rotation.set(0.32, pinAngle, 0);
      rim.receiveShadow = true;
      staticHullGroup.add(rim);
    }
  }
  // Forward (-Z) sensor nose blister & delicate pitot probe for 1P walk-around orientation clarity.
  const noseBlisterGeo = bakeVertexCreviceAO(createChamferedBoxGeo(0.64, 0.14, 0.48, 0.024, 2), 0.46);
  const noseBlister = new THREE.Mesh(noseBlisterGeo, lilacTrimMat);
  noseBlister.position.set(0, 1.46, -4.18);
  noseBlister.rotation.x = -0.32;
  noseBlister.receiveShadow = true;
  staticHullGroup.add(noseBlister);

  const pitotGeo = bakeVertexCreviceAO(new THREE.CylinderGeometry(0.016, 0.028, 0.56, 8), 0.35);
  pitotGeo.rotateX(Math.PI * 0.5);
  const pitot = new THREE.Mesh(pitotGeo, goldTrimMat);
  pitot.position.set(0, 1.41, -4.56);
  pitot.receiveShadow = true;
  staticHullGroup.add(pitot);

  // Dark anodized disco bumper rub-rail channel + interior cockpit tub/seat visible through smoked dome.
  const bumperCoreGeo = bakeVertexCreviceAO(
    new THREE.TorusGeometry(SAUCER_OUTER_RADIUS - 0.10, 0.125, 12, 56),
    0.58
  );
  bumperCoreGeo.rotateX(Math.PI * 0.5);
  bumperCoreGeo.scale(1.0, 0.72, 1.0);
  const bumperCore = new THREE.Mesh(bumperCoreGeo, darkChassisMat);
  bumperCore.position.y = 1.225;
  bumperCore.receiveShadow = true;
  staticHullGroup.add(bumperCore);

  if (!isRival) {
    const cabinBaseGeo = bakeVertexCreviceAO(new THREE.CylinderGeometry(1.30, 1.18, 0.24, 24), 0.65);
    const cabinBase = new THREE.Mesh(cabinBaseGeo, darkChassisMat);
    cabinBase.position.y = 2.16;
    cabinBase.receiveShadow = true;
    staticHullGroup.add(cabinBase);

    const seatBackGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.54, 0.58, 0.14), 0.52);
    const seatBack = new THREE.Mesh(seatBackGeo, darkChassisMat);
    seatBack.position.set(0, 2.52, 0.22);
    seatBack.rotation.x = -0.18;
    seatBack.receiveShadow = true;
    staticHullGroup.add(seatBack);

    const dashGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.92, 0.22, 0.34), 0.50);
    const dash = new THREE.Mesh(dashGeo, lilacTrimMat);
    dash.position.set(0, 2.38, -0.58);
    dash.receiveShadow = true;
    staticHullGroup.add(dash);
  }

  // Upper Coanda rim glowing slit & ventral intake accent collar.
  const rimSlitGeo = new THREE.TorusGeometry(SAUCER_OUTER_RADIUS - 0.17, 0.024, 8, 56);
  rimSlitGeo.rotateX(Math.PI * 0.5);
  const rimSlit = new THREE.Mesh(rimSlitGeo, coandaAccentMat);
  rimSlit.position.y = 1.35;
  staticHullGroup.add(rimSlit);

  const dorsalRingAccentGeo = new THREE.TorusGeometry(1.22, 0.026, 8, 32);
  dorsalRingAccentGeo.rotateX(Math.PI * 0.5);
  const dorsalRingAccent = new THREE.Mesh(dorsalRingAccentGeo, coandaAccentMat);
  dorsalRingAccent.position.y = 2.31;
  staticHullGroup.add(dorsalRingAccent);

  if (isRival) {
    staticHullGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = false;
      }
    });
  }

  // Merge all static hull sub-meshes by exact material & shadow flags, preserving baked vertex crevice AO.
  // batchStaticSubtree disposes replaced source geometries (strakeGeoShared, ventRimGeoShared, pinGeoShared).
  batchStaticSubtree(staticHullGroup, {
    preserveVertexColors: true,
    disposableGeometries: mergedGeos,
  });

  // --- 2. Faceted Smoked-Plum Dorsal Dome Glass (1 drawable, non-shadow-casting) ---
  const domeGeo = new THREE.SphereGeometry(1.36, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.52);
  domeGeo.scale(1.0, 0.56, 1.0);
  const domeMesh = new THREE.Mesh(domeGeo, domeGlassMat);
  domeMesh.name = 'velvet_dome_glass';
  domeMesh.position.y = 2.28;
  domeMesh.castShadow = false;
  domeMesh.receiveShadow = false;
  domeMesh.renderOrder = 2;
  group.add(domeMesh);

  // --- 3. Rotating Signature Disco Rim Optics (4 InstancedMeshes = 36 gold bezels + 36 faceted jewels) ---
  const discoRimGroup = new THREE.Group();
  discoRimGroup.name = 'velvet_disco_rim_group';
  discoRimGroup.position.y = 1.225;
  group.add(discoRimGroup);

  const bezelGeo = bakeVertexCreviceAO(new THREE.CylinderGeometry(0.115, 0.13, 0.06, 6), 0.35);
  bezelGeo.rotateX(Math.PI * 0.5);
  const discoBezelInst = trackInst(new THREE.InstancedMesh(bezelGeo, goldTrimMat, DISCO_BEZEL_COUNT));
  discoBezelInst.name = 'velvet_disco_bezels';
  discoBezelInst.castShadow = false;
  discoBezelInst.receiveShadow = true;

  const jewelGeo = new THREE.OctahedronGeometry(0.088, 0);
  const discoOpticInsts: THREE.InstancedMesh[] = [];
  for (let ch = 0; ch < 3; ch++) {
    const inst = trackInst(new THREE.InstancedMesh(jewelGeo, discoMats[ch], DISCO_PER_CHANNEL));
    inst.name = `velvet_disco_optics_ch${ch}`;
    inst.castShadow = false;
    inst.receiveShadow = false;
    discoOpticInsts.push(inst);
    discoRimGroup.add(inst);
  }
  discoRimGroup.add(discoBezelInst);

  const initDummy = new THREE.Object3D();
  for (let i = 0; i < DISCO_BEZEL_COUNT; i++) {
    const ang = ((i + 0.5) / DISCO_BEZEL_COUNT) * Math.PI * 2;
    const sx = Math.sin(ang);
    const cz = Math.cos(ang);

    initDummy.position.set(sx * (SAUCER_OUTER_RADIUS - 0.02), 0, cz * (SAUCER_OUTER_RADIUS - 0.02));
    initDummy.rotation.set(0, ang, 0);
    initDummy.scale.set(1.22, 0.72, 1.0);
    initDummy.updateMatrix();
    discoBezelInst.setMatrixAt(i, initDummy.matrix);

    const ch = i % 3;
    const chIdx = (i / 3) | 0;
    initDummy.position.set(sx * (SAUCER_OUTER_RADIUS + 0.012), 0, cz * (SAUCER_OUTER_RADIUS + 0.012));
    initDummy.rotation.set(0, ang, Math.PI * 0.25);
    initDummy.scale.set(1.28, 0.62, 0.76);
    initDummy.updateMatrix();
    discoOpticInsts[ch].setMatrixAt(chIdx, initDummy.matrix);
  }
  discoBezelInst.instanceMatrix.needsUpdate = true;
  for (let ch = 0; ch < 3; ch++) {
    discoOpticInsts[ch].instanceMatrix.needsUpdate = true;
  }

  // --- 4. Counter-Rotating Ventral Coanda Intake Turbine (2 drawables) ---
  const ventralIntakeGroup = new THREE.Group();
  ventralIntakeGroup.name = 'velvet_ventral_intake_spin';
  ventralIntakeGroup.position.y = 0.57;
  group.add(ventralIntakeGroup);

  const turbineBladeGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.11, 0.04, 0.88), 0.48);
  const turbineInst = trackInst(new THREE.InstancedMesh(turbineBladeGeo, lilacTrimMat, 12));
  turbineInst.name = 'velvet_ventral_turbine_blades';
  turbineInst.castShadow = false;
  turbineInst.receiveShadow = true;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    initDummy.position.set(Math.sin(a) * 1.12, 0, Math.cos(a) * 1.12);
    initDummy.rotation.set(0.22, a + 0.34, 0.28);
    initDummy.scale.set(1, 1, 1);
    initDummy.updateMatrix();
    turbineInst.setMatrixAt(i, initDummy.matrix);
  }
  turbineInst.instanceMatrix.needsUpdate = true;
  ventralIntakeGroup.add(turbineInst);

  const intakeGlowGeo = new THREE.TorusGeometry(1.16, 0.032, 8, 32);
  intakeGlowGeo.rotateX(Math.PI * 0.5);
  const intakeGlowMesh = new THREE.Mesh(intakeGlowGeo, discoMats[2]); // cyan signature under-ring
  intakeGlowMesh.name = 'velvet_ventral_intake_glow';
  intakeGlowMesh.castShadow = false;
  intakeGlowMesh.receiveShadow = false;
  ventralIntakeGroup.add(intakeGlowMesh);

  // --- 5. Animated Radial Coanda Louver Shutters (2 InstancedMeshes = 12 vanes + 12 reactive slot strips) ---
  const louverVaneGeo = bakeVertexCreviceAO(buildCoandaVaneGeometry(), 0.48);
  const louverVaneInst = trackInst(new THREE.InstancedMesh(louverVaneGeo, lilacTrimMat, LOUVER_COUNT));
  louverVaneInst.name = 'velvet_coanda_louver_shutters';
  louverVaneInst.castShadow = false;
  louverVaneInst.receiveShadow = true;
  group.add(louverVaneInst);

  const louverGlowGeo = new THREE.BoxGeometry(0.54, 0.022, 0.14);
  const louverGlowInst = trackInst(new THREE.InstancedMesh(louverGlowGeo, coandaAccentMat, LOUVER_COUNT));
  louverGlowInst.name = 'velvet_coanda_louver_glow';
  louverGlowInst.castShadow = false;
  louverGlowInst.receiveShadow = false;
  group.add(louverGlowInst);

  // Precomputed radial trig for zero-GC louver updates.
  const louverSin = new Float32Array(LOUVER_COUNT);
  const louverCos = new Float32Array(LOUVER_COUNT);
  for (let i = 0; i < LOUVER_COUNT; i++) {
    const a = (i / LOUVER_COUNT) * Math.PI * 2;
    louverSin[i] = Math.sin(a);
    louverCos[i] = Math.cos(a);
  }

  // --- 6. Articulated Tri-Leg Mag-Pads (6 per-leg meshes + 1 pad glow InstancedMesh = 7 drawables, 3 shadow casters) ---
  const legUpperPivots: THREE.Group[] = [];
  const legPadPivots: THREE.Group[] = [];
  let legGlowInst: THREE.InstancedMesh | null = null;

  if (!isRival) {
    legGlowInst = trackInst(
      new THREE.InstancedMesh(
        new THREE.TorusGeometry(0.32, 0.024, 6, 20),
        discoMats[0],
        LEG_COUNT
      )
    );
    legGlowInst.name = 'velvet_mag_pad_glow_rings';
    legGlowInst.castShadow = false;
    legGlowInst.receiveShadow = false;
    group.add(legGlowInst);

    // Build reusable prototype geometries once per leg pair (each leg gets its own mesh for real Object3D articulation).
    const createLegStrutMergedGeo = (): THREE.BufferGeometry => {
      const tmp = new THREE.Group();
      const beamGeo = bakeVertexCreviceAO(
        tintGeometryColor(new THREE.BoxGeometry(0.22, 0.12, LEG_LENGTH), 0.92, 0.88, 0.98),
        0.56
      );
      const beam = new THREE.Mesh(beamGeo, plumHullMat);
      beam.position.set(0, 0, LEG_LENGTH * 0.5);
      tmp.add(beam);

      const hydraulicGeo = bakeVertexCreviceAO(
        tintGeometryColor(new THREE.CylinderGeometry(0.048, 0.058, LEG_LENGTH * 0.78, 10), 1.0, 0.95, 0.85),
        0.42
      );
      hydraulicGeo.rotateX(Math.PI * 0.5);
      const hydraulic = new THREE.Mesh(hydraulicGeo, plumHullMat);
      hydraulic.position.set(0, 0.08, LEG_LENGTH * 0.44);
      tmp.add(hydraulic);

      const knuckleGeo = bakeVertexCreviceAO(new THREE.CylinderGeometry(0.09, 0.09, 0.28, 10), 0.45);
      knuckleGeo.rotateZ(Math.PI * 0.5);
      const knuckle = new THREE.Mesh(knuckleGeo, plumHullMat);
      knuckle.position.set(0, 0, 0);
      tmp.add(knuckle);

      batchStaticSubtree(tmp, { preserveVertexColors: true, disposableGeometries: mergedGeos });
      const mesh = tmp.children[0] as THREE.Mesh;
      const geo = mesh.geometry;
      tmp.remove(mesh);
      return geo;
    };

    const createLegPadMergedGeo = (): THREE.BufferGeometry => {
      const tmp = new THREE.Group();
      const dishGeo = bakeVertexCreviceAO(
        new THREE.CylinderGeometry(0.32, 0.43, LEG_PAD_HEIGHT, 16),
        0.62,
        { baseWeight: 0.34, minAO: 0.30 }
      );
      const dish = new THREE.Mesh(dishGeo, darkChassisMat);
      dish.position.set(0, -LEG_PAD_HEIGHT * 0.5, 0);
      tmp.add(dish);

      const collarGeo = bakeVertexCreviceAO(
        tintGeometryColor(new THREE.TorusGeometry(0.34, 0.028, 6, 16), 1.0, 0.95, 0.82),
        0.40
      );
      collarGeo.rotateX(Math.PI * 0.5);
      const collar = new THREE.Mesh(collarGeo, darkChassisMat);
      collar.position.set(0, -0.028, 0);
      tmp.add(collar);

      batchStaticSubtree(tmp, { preserveVertexColors: true, disposableGeometries: mergedGeos });
      const mesh = tmp.children[0] as THREE.Mesh;
      const geo = mesh.geometry;
      tmp.remove(mesh);
      return geo;
    };

    const sharedLegStrutGeo = createLegStrutMergedGeo();
    const sharedLegPadGeo = createLegPadMergedGeo();

    for (let i = 0; i < LEG_COUNT; i++) {
      const a = LEG_ANGLES_RAD[i];
      const legRoot = new THREE.Group();
      legRoot.name = `velvet_leg_root_${i}`;
      legRoot.position.set(Math.sin(a) * LEG_HIP_RADIUS, LEG_HIP_Y, Math.cos(a) * LEG_HIP_RADIUS);
      legRoot.rotation.y = a;
      group.add(legRoot);

      const upperPivot = new THREE.Group();
      upperPivot.name = `velvet_leg_upper_${i}`;
      legRoot.add(upperPivot);

      const strutMesh = new THREE.Mesh(sharedLegStrutGeo, plumHullMat);
      strutMesh.castShadow = true; // casters #3, #4, #5
      strutMesh.receiveShadow = true;
      upperPivot.add(strutMesh);

      const padPivot = new THREE.Group();
      padPivot.name = `velvet_leg_pad_${i}`;
      padPivot.position.set(0, 0, LEG_LENGTH);
      upperPivot.add(padPivot);

      const padMesh = new THREE.Mesh(sharedLegPadGeo, darkChassisMat);
      padMesh.castShadow = false;
      padMesh.receiveShadow = true;
      padPivot.add(padMesh);

      legUpperPivots.push(upperPivot);
      legPadPivots.push(padPivot);
    }
  }

  // --- 7. Articulated Ventral Boarding Ramp & Clamshell Bay Doors (5 drawables, 1 shadow caster) ---
  const bayDoorLeftPivot = new THREE.Group();
  bayDoorLeftPivot.name = 'velvet_bay_door_left';
  const bayDoorRightPivot = new THREE.Group();
  bayDoorRightPivot.name = 'velvet_bay_door_right';
  const rampUpperPivot = new THREE.Group();
  rampUpperPivot.name = 'velvet_ramp_upper';
  const rampLowerPivot = new THREE.Group();
  rampLowerPivot.name = 'velvet_ramp_lower';
  let rampGuideAssembly: THREE.Group | null = null;

  if (!isRival) {
    const hatchBayGroup = new THREE.Group();
    hatchBayGroup.name = 'velvet_ventral_hatch_bay';
    group.add(hatchBayGroup);

    const doorHalfW = RAMP_WIDTH * 0.5 + 0.04;
    const bayDoorGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(doorHalfW, 0.045, 1.56), 0.52);
    bayDoorLeftPivot.position.set(-doorHalfW, 0.66, 2.75);
    const bayDoorLeftMesh = new THREE.Mesh(bayDoorGeo, darkChassisMat);
    bayDoorLeftMesh.position.set(doorHalfW * 0.5, 0, 0);
    bayDoorLeftMesh.receiveShadow = true;
    bayDoorLeftPivot.add(bayDoorLeftMesh);
    hatchBayGroup.add(bayDoorLeftPivot);

    bayDoorRightPivot.position.set(doorHalfW, 0.66, 2.75);
    const bayDoorRightMesh = new THREE.Mesh(bayDoorGeo, darkChassisMat);
    bayDoorRightMesh.position.set(-doorHalfW * 0.5, 0, 0);
    bayDoorRightMesh.receiveShadow = true;
    bayDoorRightPivot.add(bayDoorRightMesh);
    hatchBayGroup.add(bayDoorRightPivot);

    rampUpperPivot.position.set(0, RAMP_UPPER_HINGE_Y_STOW, RAMP_UPPER_HINGE_Z_STOW);
    hatchBayGroup.add(rampUpperPivot);

    // Batch upper ramp deck + side structural rails + traction ribs into 1 casting drawable (caster #6).
    const rampUpperAssembly = new THREE.Group();
    const rampUpperDeckMesh = new THREE.Mesh(
      bakeVertexCreviceAO(buildRampDeckGeometry(RAMP_UPPER_LEN, RAMP_WIDTH, RAMP_DECK_THICKNESS), 0.54),
      plumHullMat
    );
    rampUpperDeckMesh.castShadow = true;
    rampUpperDeckMesh.receiveShadow = true;
    rampUpperAssembly.add(rampUpperDeckMesh);

    for (const side of [-1, 1]) {
      const railGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(0.065, 0.14, RAMP_UPPER_LEN - 0.08), 0.45);
      const rail = new THREE.Mesh(railGeo, plumHullMat);
      rail.position.set(side * (RAMP_WIDTH * 0.5 + 0.02), 0.05, RAMP_UPPER_LEN * 0.5);
      rail.castShadow = true;
      rail.receiveShadow = true;
      rampUpperAssembly.add(rail);
    }
    for (let r = 0; r < 5; r++) {
      const ribGeo = bakeVertexCreviceAO(new THREE.BoxGeometry(RAMP_WIDTH - 0.16, 0.018, 0.05), 0.42);
      const rib = new THREE.Mesh(ribGeo, plumHullMat);
      rib.position.set(0, 0.008, 0.24 + r * 0.30);
      rib.receiveShadow = true;
      rib.castShadow = true;
      rampUpperAssembly.add(rib);
    }
    batchStaticSubtree(rampUpperAssembly, {
      preserveVertexColors: true,
      disposableGeometries: mergedGeos,
    });
    rampUpperPivot.add(rampUpperAssembly);

    // Guide strips inside upper ramp rails (1 drawable, subtle non-bloom accent).
    rampGuideAssembly = new THREE.Group();
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(0.024, 0.02, RAMP_UPPER_LEN - 0.20),
        coandaAccentMat
      );
      strip.position.set(side * (RAMP_WIDTH * 0.5 - 0.03), 0.095, RAMP_UPPER_LEN * 0.5);
      rampGuideAssembly.add(strip);
    }
    batchStaticSubtree(rampGuideAssembly, { disposableGeometries: mergedGeos });
    rampUpperPivot.add(rampGuideAssembly);

    // Lower telescoping ramp segment (1 drawable, lilac metallic trim).
    rampLowerPivot.position.set(0, -0.01, RAMP_LOWER_Z_STOW);
    rampUpperPivot.add(rampLowerPivot);

    const rampLowerAssembly = new THREE.Group();
    const rampLowerDeck = new THREE.Mesh(
      bakeVertexCreviceAO(buildRampDeckGeometry(RAMP_LOWER_LEN, RAMP_WIDTH - 0.10, RAMP_DECK_THICKNESS * 0.85), 0.52),
      lilacTrimMat
    );
    rampLowerDeck.receiveShadow = true;
    rampLowerAssembly.add(rampLowerDeck);
    for (const side of [-1, 1]) {
      const guide = new THREE.Mesh(
        bakeVertexCreviceAO(new THREE.BoxGeometry(0.05, 0.11, RAMP_LOWER_LEN - 0.12), 0.44),
        lilacTrimMat
      );
      guide.position.set(side * ((RAMP_WIDTH - 0.10) * 0.5 + 0.01), 0.035, RAMP_LOWER_LEN * 0.5 - 0.04);
      guide.receiveShadow = true;
      rampLowerAssembly.add(guide);
    }
    batchStaticSubtree(rampLowerAssembly, {
      preserveVertexColors: true,
      disposableGeometries: mergedGeos,
    });
    rampLowerPivot.add(rampLowerAssembly);
  }

  // --- Pre-allocated zero-GC scratch math objects ---
  const scratchMat = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchScale = new THREE.Vector3(1, 1, 1);
  const scratchQuat = new THREE.Quaternion();
  const scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const scratchConformEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  const scratchConformQuat = new THREE.Quaternion();
  const scratchRingBaseQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    Math.PI * 0.5
  );
  const scratchLegPitchQuat = new THREE.Quaternion();
  const scratchYawQuat = new THREE.Quaternion();
  const scratchYawInvQuat = new THREE.Quaternion();
  const scratchAxisX = new THREE.Vector3(1, 0, 0);
  const scratchAxisY = new THREE.Vector3(0, 1, 0);

  let gearDeploy = 0;
  let groundPitchRad = 0;
  let groundRollRad = 0;
  const legOffsetsY: [number, number, number] = [0, 0, 0]; // [stbd(0), nose(1), port(2)] matching LEG_ANGLES_RAD
  let hatchOpen = 0;
  let ctrlPitch = 0;
  let ctrlRoll = 0;
  let ctrlYaw = 0;
  let rimSpinAngle = 0;
  let intakeSpinAngle = 0;
  let disposed = false;

  const syncLegPadGlow = (): void => {
    if (!legGlowInst) return;
    const glowScale = lerp(0.001, 1.0, smoothstep(0.18, 0.85, gearDeploy));
    scratchScale.set(glowScale, glowScale, glowScale);
    scratchQuat.copy(scratchConformQuat).multiply(scratchRingBaseQuat);
    for (let i = 0; i < LEG_COUNT; i++) {
      const a = LEG_ANGLES_RAD[i];
      const legRot = legUpperPivots[i].rotation.x;
      const rPad = LEG_HIP_RADIUS + LEG_LENGTH * Math.cos(legRot);
      const yPad = LEG_HIP_Y - LEG_LENGTH * Math.sin(legRot) - LEG_PAD_HEIGHT + 0.012;
      scratchPos.set(Math.sin(a) * rPad, yPad, Math.cos(a) * rPad);
      scratchMat.compose(scratchPos, scratchQuat, scratchScale);
      legGlowInst.setMatrixAt(i, scratchMat);
    }
    legGlowInst.instanceMatrix.needsUpdate = true;
    legGlowInst.visible = gearDeploy > 0.12;
  };

  const applyGear = (): void => {
    if (legUpperPivots.length === 0) return;
    const eased = smoothstep(0, 1, gearDeploy);
    const conformW = smoothstep(0.65, 1.0, gearDeploy);
    const pTilt = clamp(finiteOr(groundPitchRad, 0), -MAX_PAD_TILT_RAD, MAX_PAD_TILT_RAD) * conformW;
    const rTilt = clamp(finiteOr(groundRollRad, 0), -MAX_PAD_TILT_RAD, MAX_PAD_TILT_RAD) * conformW;
    scratchConformEuler.set(pTilt, 0, rTilt);
    scratchConformQuat.setFromEuler(scratchConformEuler);

    for (let i = 0; i < LEG_COUNT; i++) {
      const offY = clamp(finiteOr(legOffsetsY[i], 0), -MAX_OLEO_OFFSET_M, MAX_OLEO_OFFSET_M) * conformW;
      const deployedRot = Math.asin(clamp((LEG_HIP_Y - LEG_PAD_HEIGHT - offY) / LEG_LENGTH, -0.95, 0.95));
      const legRot = lerp(LEG_ROT_STOWED, deployedRot, eased);
      const a = LEG_ANGLES_RAD[i];
      legUpperPivots[i].rotation.x = legRot;
      // Tilt pad flush with craft-frame terrain slope while keeping strut joined and yaw invariant.
      scratchLegPitchQuat.setFromAxisAngle(scratchAxisX, -legRot);
      scratchYawInvQuat.setFromAxisAngle(scratchAxisY, -a);
      scratchYawQuat.setFromAxisAngle(scratchAxisY, a);
      legPadPivots[i].quaternion
        .copy(scratchLegPitchQuat)
        .multiply(scratchYawInvQuat)
        .multiply(scratchConformQuat)
        .multiply(scratchYawQuat);
    }
    syncLegPadGlow();
  };

  const setGearDeploy = (alpha: number): void => {
    if (disposed) return;
    gearDeploy = clamp(finiteOr(alpha, gearDeploy), 0, 1);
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
      // Public offset order matches Sol: [port, starboard, nose] -> LEG_ANGLES_RAD [2, 0, 1].
      if (offsets[0] !== undefined) legOffsetsY[2] = finiteOr(offsets[0], 0);
      if (offsets[1] !== undefined) legOffsetsY[0] = finiteOr(offsets[1], 0);
      if (offsets[2] !== undefined) legOffsetsY[1] = finiteOr(offsets[2], 0);
    }
    applyGear();
  };

  const setHatchOpen = (alpha: number): void => {
    if (disposed) return;
    const clean = clamp(finiteOr(alpha, hatchOpen), 0, 1);
    hatchOpen = clean;
    if (!rampGuideAssembly) return;

    const doorT = smoothstep(0.0, 0.38, clean);
    bayDoorLeftPivot.rotation.z = -doorT * 1.42;
    bayDoorRightPivot.rotation.z = doorT * 1.42;

    const dropT = smoothstep(0.12, 0.72, clean);
    const slideT = smoothstep(0.28, 1.0, clean);
    rampUpperPivot.position.set(
      0,
      lerp(RAMP_UPPER_HINGE_Y_STOW, RAMP_UPPER_HINGE_Y_OPEN, dropT),
      lerp(RAMP_UPPER_HINGE_Z_STOW, RAMP_UPPER_HINGE_Z_OPEN, dropT)
    );
    rampUpperPivot.rotation.x = lerp(0.0, RAMP_UPPER_ROT_OPEN, dropT);
    rampLowerPivot.position.z = lerp(RAMP_LOWER_Z_STOW, RAMP_UPPER_LEN - 0.02, slideT);
    rampLowerPivot.rotation.x = lerp(0.0, RAMP_LOWER_LOCAL_ROT_OPEN, slideT);
    rampGuideAssembly.visible = clean > 0.06;
  };

  const applyLouvers = (pitch: number, roll: number, yaw: number): void => {
    for (let i = 0; i < LOUVER_COUNT; i++) {
      const sa = louverSin[i];
      const ca = louverCos[i];
      // Differential Coanda pitch (-Z forward -> -ca), roll (+X right -> +sa), collective swirl yaw.
      const tilt = clamp(pitch * -ca * 0.42 + roll * sa * 0.42 + Math.abs(yaw) * 0.14, -0.52, 0.56);
      const yawDeflect = yaw * 0.24;

      scratchPos.set(sa * LOUVER_RING_RADIUS, LOUVER_RING_Y + 0.02, ca * LOUVER_RING_RADIUS);
      // Base pitch follows upper saucer slope (~0.32 rad outward-down).
      scratchEuler.set(0.32 + tilt, Math.atan2(sa, ca) + yawDeflect, 0);
      scratchQuat.setFromEuler(scratchEuler);
      scratchScale.set(1, 1, 1);
      scratchMat.compose(scratchPos, scratchQuat, scratchScale);
      louverVaneInst.setMatrixAt(i, scratchMat);

      const openAmt = clamp(0.18 + Math.abs(tilt) * 1.45 + Math.abs(yaw) * 0.4, 0.18, 1.0);
      scratchPos.set(sa * LOUVER_RING_RADIUS, LOUVER_RING_Y - 0.008, ca * LOUVER_RING_RADIUS);
      scratchEuler.set(0.32, Math.atan2(sa, ca), 0);
      scratchQuat.setFromEuler(scratchEuler);
      scratchScale.set(1.0, 0.65 + openAmt * 0.9, 0.55 + openAmt * 0.65);
      scratchMat.compose(scratchPos, scratchQuat, scratchScale);
      louverGlowInst.setMatrixAt(i, scratchMat);
    }
    louverVaneInst.instanceMatrix.needsUpdate = true;
    louverGlowInst.instanceMatrix.needsUpdate = true;
  };

  const setControlSurfaces = (pitch: number, roll: number, yaw: number): void => {
    if (disposed) return;
    ctrlPitch = clamp(finiteOr(pitch, 0), -1, 1);
    ctrlRoll = clamp(finiteOr(roll, 0), -1, 1);
    ctrlYaw = clamp(finiteOr(yaw, 0), -1, 1);
    applyLouvers(ctrlPitch, ctrlRoll, ctrlYaw);
  };

  const update = (dt: number, simTime: number, throttle = 0.25): void => {
    if (disposed) return;
    const safeDt = Math.max(0, Math.min(finiteOr(dt, 0), 0.25));
    const safeTime = finiteOr(simTime, 0);
    const thr = clamp(finiteOr(throttle, 0.25), 0, 1);

    // Classic Studio-54 slow disco rim chase & counter-rotating ventral Coanda turbine.
    rimSpinAngle = (rimSpinAngle + safeDt * (0.42 + thr * 1.45)) % (Math.PI * 2);
    intakeSpinAngle = (intakeSpinAngle - safeDt * (1.2 + thr * 4.8)) % (Math.PI * 2);
    discoRimGroup.rotation.y = rimSpinAngle;
    ventralIntakeGroup.rotation.y = intakeSpinAngle;

    // Gentle non-blooming 3-phase disco shimmer (strictly clamped <= 0.90).
    for (let ch = 0; ch < 3; ch++) {
      const wave = 0.5 + 0.5 * Math.sin(safeTime * (2.6 + thr * 2.2) + ch * ((Math.PI * 2) / 3));
      const base = DISCO_BASE_EMISSIVE[ch];
      discoMats[ch].emissiveIntensity = clamp(base - 0.08 + wave * (DISCO_PULSE_AMP + 0.06), 0.36, 0.88);
    }
    coandaAccentMat.emissiveIntensity = clamp(
      SECONDARY_ACCENT_EMISSIVE * (0.72 + thr * 0.42),
      0.32,
      0.86
    );
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;

    for (let i = 0; i < trackedInstanced.length; i++) {
      trackedInstanced[i].dispose();
    }
    trackedInstanced.length = 0;

    const liveGeos = new Set<THREE.BufferGeometry>(mergedGeos);
    group.traverse((obj) => {
      const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
      if (geo) liveGeos.add(geo);
    });
    for (const geo of liveGeos) {
      geo.dispose();
    }
    mergedGeos.clear();

    for (const mat of trackedMaterials) {
      mat.dispose();
    }
    trackedMaterials.clear();

    releaseVelvetPanelTextures();
  };

  // Initialize deterministic poses immediately (zero uninitialized matrices on frame 0).
  setGearDeploy(options?.initialGearDeploy ?? 0);
  setHatchOpen(options?.initialHatchOpen ?? 0);
  setControlSurfaces(0, 0, 0);

  return {
    group,
    weatheringUniforms,
    specs: VELVET_EXTERIOR_SPECS,
    setGearDeploy,
    setTerrainConform,
    setHatchOpen,
    setControlSurfaces,
    update,
    getGearDeploy: () => gearDeploy,
    getHatchOpen: () => hatchOpen,
    dispose,
  };
}
