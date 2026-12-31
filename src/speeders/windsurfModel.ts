import * as THREE from 'three';
import type { ResolvedParkourPiece } from '../sim/surface/parkourTypes';
import { RigClearance } from './rigClearance';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import type { SurfaceMaterialKind, WindsurfState } from '../sim/vehicleMode';

export interface WindsurfVisual {
  group: THREE.Group;
  boardPivot: THREE.Group;
  rigPivot: THREE.Group;
  pilotAnchor: THREE.Object3D;
  boomAnchor: THREE.Object3D;
  getSailSide(): -1 | 1;
  /** Signed footwork across the board, passing through zero at the mast. */
  getRiderTrim(): number;
  getGripSpread(): number;
  update(state: WindsurfState, dt: number, simTime: number): void;
  setRigRaiseAlpha(alpha: number): void;
  setContactPieces(pieces: readonly ResolvedParkourPiece[]): void;
  dispose(): void;
}

const BOARD_LENGTH = 2.58;
const BOARD_Z_BOW = -1.28;
const BOARD_Z_STERN = 1.3;
const BOARD_HALF_BEAM = 0.39;
const BOARD_THICKNESS = 0.082;
const BOARD_DECK_Y = 0.095;

const MAST_BASE_Y = BOARD_DECK_Y + 0.05;
const MAST_BASE_Z = -0.34;
const MAST_HEIGHT = 4.22;
const SAIL_V_FOOT = 0.048;
const SAIL_V_BOOM = 0.275;
const BOOM_HEIGHT_LOCAL = MAST_HEIGHT * SAIL_V_BOOM;

const FOIL_MAX_DEPTH = 1.38;
const MAX_SPRAY_PARTICLES = 72;

const SURFACE_SPRAY_RGB: Record<SurfaceMaterialKind, readonly [number, number, number]> = {
  water: [0.48, 0.84, 0.88],
  snow: [0.76, 0.82, 0.86],
  ice: [0.54, 0.86, 0.9],
  sand: [0.78, 0.62, 0.38],
  salt: [0.8, 0.8, 0.76],
  obsidian: [0.68, 0.42, 0.22],
  grass: [0.42, 0.6, 0.38],
  rock: [0.56, 0.54, 0.5],
  dock: [0.36, 0.76, 0.74],
};

const SKATE_GLOW_RGB: Record<SurfaceMaterialKind, readonly [number, number, number]> = {
  water: [0.16, 0.82, 0.86],
  snow: [0.24, 0.86, 0.92],
  ice: [0.2, 0.88, 0.96],
  sand: [0.2, 0.84, 0.66],
  salt: [0.22, 0.86, 0.72],
  obsidian: [0.28, 0.84, 0.68],
  grass: [0.18, 0.82, 0.62],
  rock: [0.2, 0.8, 0.72],
  dock: [0.22, 0.84, 0.78],
};

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Smooth cubic mast bend along normalized height v in [0, 1]. */
function getMastZAt(v: number): number {
  return 0.06 * v + 0.44 * v * v * v;
}

/** Modern high-aspect square-top wing-sail chord length along normalized height v in [0, 1]. */
function getSailChordAt(v: number): number {
  if (v < 0.24) {
    const t = smoothstepJS(0.0, 0.24, v);
    return lerp(0.96, 1.98, t);
  }
  const t = (v - 0.24) / 0.76;
  const roach = Math.sin(t * Math.PI) * 0.14;
  return lerp(1.98, 0.56, Math.pow(t, 1.18)) + roach;
}

function getSailFootYAt(u: number): number {
  return Math.sin(u * Math.PI * 0.72) * 0.04;
}

function register<T extends { dispose(): void }>(
  disposables: Array<{ dispose(): void }>,
  resource: T
): T {
  disposables.push(resource);
  return resource;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

/**
 * Procedural deck livery + twill carbon base + brushed-alloy rail border + retro-1979 stripes.
 * Roughness map stays strictly >= 115/255 (~0.45) to keep daylight reflections disciplined.
 */
function buildBoardDeckTextures(disposables: Array<{ dispose(): void }>): {
  map: THREE.CanvasTexture | null;
  roughnessMap: THREE.CanvasTexture | null;
  bumpMap: THREE.CanvasTexture | null;
} {
  const cColor = makeCanvas(512, 512);
  const cRough = makeCanvas(512, 512);
  const cBump = makeCanvas(512, 512);
  if (!cColor || !cRough || !cBump) {
    return { map: null, roughnessMap: null, bumpMap: null };
  }

  const ctx = cColor.getContext('2d');
  const rCtx = cRough.getContext('2d');
  const bCtx = cBump.getContext('2d');
  if (!ctx || !rCtx || !bCtx) {
    return { map: null, roughnessMap: null, bumpMap: null };
  }

  // Dark satin carbon-titanium base hull (slightly warm slate-charcoal, not pure black)
  ctx.fillStyle = '#202830';
  ctx.fillRect(0, 0, 512, 512);
  rCtx.fillStyle = '#787878'; // ~0.47 roughness floor
  rCtx.fillRect(0, 0, 512, 512);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, 512, 512);

  // Subtle diagonal carbon twill weave
  ctx.strokeStyle = 'rgba(130, 152, 168, 0.08)';
  ctx.lineWidth = 2;
  bCtx.strokeStyle = '#929292';
  bCtx.lineWidth = 1.5;
  for (let i = -512; i < 1024; i += 8) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 512, 512);
    ctx.stroke();

    bCtx.beginPath();
    bCtx.moveTo(i, 0);
    bCtx.lineTo(i + 512, 512);
    bCtx.stroke();
  }

  // Brushed titanium outer rail framing
  ctx.fillStyle = '#6c7a86';
  ctx.fillRect(0, 0, 58, 512);
  ctx.fillRect(454, 0, 58, 512);
  rCtx.fillStyle = '#707070'; // ~0.44 metallic brushed alloy
  rCtx.fillRect(0, 0, 58, 512);
  rCtx.fillRect(454, 0, 58, 512);

  // Fine longitudinal bow-deck ivory-pearl aerospace panel
  ctx.fillStyle = '#c8cfd4';
  ctx.beginPath();
  ctx.moveTo(190, 0);
  ctx.lineTo(322, 0);
  ctx.lineTo(380, 232);
  ctx.lineTo(132, 232);
  ctx.closePath();
  ctx.fill();
  rCtx.fillStyle = '#7a7a7a'; // ~0.48 satin composite
  rCtx.beginPath();
  rCtx.moveTo(190, 0);
  rCtx.lineTo(322, 0);
  rCtx.lineTo(380, 232);
  rCtx.lineTo(132, 232);
  rCtx.closePath();
  rCtx.fill();

  // Retro-1979 cyan / emerald / solar-gold racing chevron stripes across forward deck
  const drawChevron = (yTop: number, bandH: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(58, yTop + 44);
    ctx.lineTo(256, yTop);
    ctx.lineTo(454, yTop + 44);
    ctx.lineTo(454, yTop + 44 + bandH);
    ctx.lineTo(256, yTop + bandH);
    ctx.lineTo(58, yTop + 44 + bandH);
    ctx.closePath();
    ctx.fill();
  };
  drawChevron(96, 18, '#1fa8be');
  drawChevron(120, 14, '#1eae84');
  drawChevron(140, 11, '#d99e32');

  // Subtle centerline pinstripe down the bow
  ctx.fillStyle = '#24404d';
  ctx.fillRect(251, 0, 10, 215);

  // Recessed EVA foam traction pad over stance deck (y=215..500 -> mid to stern)
  ctx.fillStyle = '#1d242a';
  ctx.beginPath();
  ctx.moveTo(86, 224);
  ctx.lineTo(426, 224);
  ctx.lineTo(408, 496);
  ctx.lineTo(104, 496);
  ctx.closePath();
  ctx.fill();

  rCtx.fillStyle = '#dcdcdc'; // ~0.86 matte rubberized EVA deck pad
  rCtx.fillRect(86, 224, 340, 276);

  // Diamond-tread EVA groove pattern
  ctx.strokeStyle = 'rgba(20, 26, 32, 0.72)';
  ctx.lineWidth = 2;
  bCtx.strokeStyle = '#5c5c5c';
  bCtx.lineWidth = 2;
  for (let i = -280; i < 600; i += 14) {
    ctx.beginPath();
    ctx.moveTo(86 + i, 224);
    ctx.lineTo(86 + i + 276, 500);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(86 + i + 276, 224);
    ctx.lineTo(86 + i, 500);
    ctx.stroke();

    bCtx.beginPath();
    bCtx.moveTo(86 + i, 224);
    bCtx.lineTo(86 + i + 276, 500);
    bCtx.stroke();
    bCtx.beginPath();
    bCtx.moveTo(86 + i + 276, 224);
    bCtx.lineTo(86 + i, 500);
    bCtx.stroke();
  }

  // Cyan/emerald side piping along EVA pad border
  ctx.strokeStyle = '#22b2b8';
  ctx.lineWidth = 4;
  ctx.strokeRect(86, 224, 340, 270);

  // Stencil centerline chevron & retro "79" deck mark on fore-pad
  ctx.strokeStyle = 'rgba(217, 158, 50, 0.8)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(222, 430);
  ctx.lineTo(256, 408);
  ctx.lineTo(290, 430);
  ctx.stroke();

  ctx.fillStyle = 'rgba(220, 226, 232, 0.65)';
  ctx.font = 'bold 28px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('L-79', 256, 474);

  const map = register(disposables, new THREE.CanvasTexture(cColor));
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const roughnessMap = register(disposables, new THREE.CanvasTexture(cRough));
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 2;
  roughnessMap.needsUpdate = true;

  const bumpMap = register(disposables, new THREE.CanvasTexture(cBump));
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.needsUpdate = true;

  return { map, roughnessMap, bumpMap };
}

/** Fine carbon fiber weave for mast, hydrofoil strut, and foil fuselage. */
function buildCarbonTexture(disposables: Array<{ dispose(): void }>): THREE.CanvasTexture | null {
  const c = makeCanvas(128, 128);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#242b33';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 8) {
      const parity = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = parity ? '#2d3640' : '#1d2329';
      ctx.fillRect(x, y, 4, 4);
      ctx.fillStyle = parity ? '#1d2329' : '#313b46';
      ctx.fillRect(x + 4, y + 4, 4, 4);
    }
  }
  const tex = register(disposables, new THREE.CanvasTexture(c));
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 6);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial mist puff for zero-GC spray/dust particle pool. */
function buildSpraySpriteTexture(disposables: Array<{ dispose(): void }>): THREE.CanvasTexture | null {
  const c = makeCanvas(64, 64);
  if (!c) return null;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
  g.addColorStop(0.35, 'rgba(235, 245, 250, 0.52)');
  g.addColorStop(0.75, 'rgba(215, 232, 242, 0.14)');
  g.addColorStop(1.0, 'rgba(200, 220, 235, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = register(disposables, new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Builds sculpted twin-rail hydrofoil board hull oriented with bow at -Z and stern at +Z. */
function buildBoardHullGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  // Shape coords: x = lateral beam, y = forward-to-aft (-y maps to +Z? Rotate X +90° maps +y -> +Z, -y -> -Z)
  shape.moveTo(0.0, BOARD_Z_BOW);
  shape.bezierCurveTo(0.14, -1.24, 0.31, -1.04, 0.365, -0.66);
  shape.bezierCurveTo(0.4, -0.28, BOARD_HALF_BEAM, 0.32, 0.355, 0.9);
  shape.bezierCurveTo(0.33, 1.15, 0.27, 1.27, 0.19, BOARD_Z_STERN);
  // Subtle twin swallow-tail notch at stern transom
  shape.lineTo(0.055, 1.25);
  shape.lineTo(-0.055, 1.25);
  shape.lineTo(-0.19, BOARD_Z_STERN);
  shape.bezierCurveTo(-0.27, 1.27, -0.33, 1.15, -0.355, 0.9);
  shape.bezierCurveTo(-BOARD_HALF_BEAM, 0.32, -0.4, -0.28, -0.365, -0.66);
  shape.bezierCurveTo(-0.31, -1.04, -0.14, -1.24, 0.0, BOARD_Z_BOW);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: BOARD_THICKNESS - 0.024,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.02,
    bevelSegments: 3,
    curveSegments: 20,
  });

  // Rotate so shape +Y lies along world +Z (stern), shape -Y lies along -Z (bow), extrusion along +Y
  geo.rotateX(Math.PI * 0.5);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  if (bb) {
    // Shift so lowest bottom point rests cleanly at y = 0.008 and deck crowns around y = 0.095
    geo.translate(0, BOARD_DECK_Y - bb.max.y, 0);
  }

  // Slight aerospace nose rocker upward lift on forward bow vertices (z < -0.55)
  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const uvAttr = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    let y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    if (z < -0.52) {
      const r = (-0.52 - z) / 0.78;
      y += r * r * 0.085;
    } else if (z > 0.95) {
      const r = (z - 0.95) / 0.38;
      y += r * r * 0.014;
    }

    // Subtle deck dome crown near center, tucked rail bevels
    if (y > 0.048) {
      const nx = x / BOARD_HALF_BEAM;
      y += (1.0 - Math.min(1.0, nx * nx)) * 0.01;
    }

    posAttr.setY(i, y);

    // Deterministic top-down UVs in [0, 1] aligned 1:1 with deck livery canvas
    const u = clamp((x + BOARD_HALF_BEAM) / (BOARD_HALF_BEAM * 2), 0, 1);
    const v = clamp(1.0 - (z - BOARD_Z_BOW) / BOARD_LENGTH, 0, 1);
    uvAttr.setXY(i, u, v);
  }

  posAttr.needsUpdate = true;
  uvAttr.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Symmetric airfoil ExtrudeGeometry swept wing centered at origin, spanning ±span/2 along X. */
function buildAirfoilWingGeometry(
  halfSpan: number,
  rootChord: number,
  tipChord: number,
  sweepZ: number,
  dihedralY: number,
  wingletUp: boolean
): THREE.BufferGeometry {
  const segSpan = 16;
  const segChord = 14;
  const verts: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segSpan; i++) {
    const s = (i / segSpan) * 2 - 1; // -1 (port) .. +1 (starboard)
    const ab = Math.abs(s);
    const chord = lerp(rootChord, tipChord, Math.pow(ab, 0.85));
    const zLead = -chord * 0.32 + Math.pow(ab, 1.35) * sweepZ;
    let yOff = ab * dihedralY;
    if (wingletUp && ab > 0.78) {
      const wt = (ab - 0.78) / 0.22;
      yOff -= wt * wt * 0.085; // downward hydrofoil winglet droop keeps tips submerged
    } else if (!wingletUp && ab > 0.78) {
      const wt = (ab - 0.78) / 0.22;
      yOff += wt * wt * 0.032;
    }
    const x = s * halfSpan;
    const thickness = lerp(0.024, 0.007, ab);

    for (let j = 0; j <= segChord; j++) {
      // Loop around NACA-style symmetric section: TE -> upper -> LE -> lower -> TE
      const angle = (j / segChord) * Math.PI * 2;
      const cFrac = 0.5 - 0.5 * Math.cos(angle); // 0 at LE, 1 at TE
      const sideSign = Math.sin(angle) >= 0 ? 1 : -1;
      const halfThick =
        thickness *
        5 *
        (0.2969 * Math.sqrt(Math.max(0, cFrac)) -
          0.126 * cFrac -
          0.3516 * cFrac * cFrac +
          0.2843 * cFrac * cFrac * cFrac -
          0.1015 * cFrac * cFrac * cFrac * cFrac);
      const camber = Math.sin(cFrac * Math.PI) * 0.004 * (1 - ab * 0.6);
      verts.push(x, yOff + camber + sideSign * halfThick, zLead + cFrac * chord);
      uvs.push(i / segSpan, j / segChord);
    }
  }

  const ring = segChord + 1;
  for (let i = 0; i < segSpan; i++) {
    for (let j = 0; j < segChord; j++) {
      const a = i * ring + j;
      const b = (i + 1) * ring + j;
      const c = (i + 1) * ring + (j + 1);
      const d = i * ring + (j + 1);
      indices.push(a, d, b, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds tapered airfoil hydrofoil mast strut section aligned vertically along Y in [0, 1]. */
function buildFoilStrutSectionGeometry(chord: number, thickness: number, height: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const z = (t - 0.3) * chord;
    const yt =
      thickness *
      5 *
      (0.2969 * Math.sqrt(t) -
        0.126 * t -
        0.3516 * t * t +
        0.2843 * t * t * t -
        0.1015 * t * t * t * t);
    if (i === 0) s.moveTo(yt, z);
    else s.lineTo(yt, z);
  }
  for (let i = steps; i >= 0; i--) {
    const t = i / steps;
    const z = (t - 0.3) * chord;
    const yt =
      thickness *
      5 *
      (0.2969 * Math.sqrt(t) -
        0.126 * t -
        0.3516 * t * t +
        0.2843 * t * t * t -
        0.1015 * t * t * t * t);
    s.lineTo(-yt, z);
  }
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: height,
    bevelEnabled: false,
    curveSegments: 8,
  });
  // Extrude depth lies along +Z, shape Y along +Y. Rotate X +90° puts depth downward along -Y and shape Y along +Z!
  geo.rotateX(Math.PI * 0.5);
  return geo;
}

/** Builds sculpted rocker titanium mag-skate runner geometry centered at x=0, extending z in [-0.88, +0.88]. */
function buildMagSkateRunnerGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  // Side profile in (z, y) extruded across skate width x
  s.moveTo(-0.88, 0.085); // upturned ski tip
  s.quadraticCurveTo(-0.74, -0.005, -0.45, -0.015);
  s.lineTo(0.55, -0.015);
  s.quadraticCurveTo(0.76, -0.005, 0.86, 0.042); // swept carving tail
  s.lineTo(0.84, 0.072);
  s.quadraticCurveTo(0.7, 0.032, 0.52, 0.032);
  s.lineTo(-0.46, 0.032);
  s.quadraticCurveTo(-0.7, 0.042, -0.84, 0.108);
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.078,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2,
    curveSegments: 16,
  });
  // Center extrusion width and align profile X -> +Z
  geo.translate(0, 0, -0.039);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Procedural cambered Mylar sail mesh whose luff (u=0) hugs getMastZAt(v) exactly. */
function buildWingSailGeometry(): THREE.BufferGeometry {
  const segU = 22;
  const segV = 34;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iv = 0; iv <= segV; iv++) {
    const vNorm = iv / segV; // 0 (foot) .. 1 (head)
    const vMast = lerp(SAIL_V_FOOT, 0.992, vNorm);
    const yBase = vMast * MAST_HEIGHT;
    const zLuff = getMastZAt(vMast);
    const chord = getSailChordAt(vNorm);

    for (let iu = 0; iu <= segU; iu++) {
      const u = iu / segU;
      const footLift = (1.0 - smoothstepJS(0.0, 0.18, vNorm)) * getSailFootYAt(u);
      const y = yBase + footLift;
      const z = zLuff + u * chord;
      positions.push(0, y, z);
      uvs.push(u, vNorm);
    }
  }

  const row = segU + 1;
  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * row + iu;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const SAIL_VERTEX_SHADER = /* glsl */ `
uniform float uApparentWind;
uniform float uSailTrim;
uniform float uTime;
uniform float uSpeed;
uniform float uBoost;
uniform float uRigRaise;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying float vBillow;

void main() {
  vUv = uv;
  float u = uv.x;
  float v = uv.y;

  float raiseMask = smoothstep(0.08, 0.96, uRigRaise);
  float windNorm = clamp(uApparentWind / 22.0, 0.0, 1.85);
  float speedNorm = clamp(uSpeed / 30.0, 0.0, 1.5);

  // Pin sail sleeve tightly along mast luff (u = 0) and dampen near boom clew (u=1, v~0.24)
  float luffPin = smoothstep(0.0, 0.12, u);
  float clewDist = length(vec2((u - 1.0) * 1.15, (v - 0.24) * 2.2));
  float clewPin = smoothstep(0.04, 0.34, clewDist);
  float footHeadPin = smoothstep(0.0, 0.06, v) * (1.0 - 0.35 * smoothstep(0.92, 1.0, v));
  float freeMask = luffPin * clewPin * footHeadPin * raiseMask;

  // Airfoil draft pocket peaking near u = 0.34, inverting sign cleanly with uSailTrim during jibes
  float draftProfile = sin(pow(max(0.0001, u), 0.72) * 3.14159265);
  float draftAmp = (0.045 + 0.165 * windNorm + 0.025 * uBoost) * (0.28 + 0.72 * sin(v * 3.14159265));
  float trimSign = uSailTrim;

  // Authentic upper-leech twist bleeding gust pressure off the square-top wingtip
  float twist = smoothstep(0.42, 1.0, v) * smoothstep(0.2, 1.0, u) * (0.06 + 0.18 * windNorm) * trimSign;

  // High-frequency traveling wind flutter along trailing leech
  float flutterEnv = smoothstep(0.35, 1.0, u) * (0.008 + 0.028 * windNorm + 0.018 * speedNorm);
  float waveA = sin(u * 11.5 - uTime * (6.5 + 8.0 * windNorm) + v * 4.2);
  float waveB = sin(v * 16.0 - uTime * (9.0 + 7.5 * speedNorm) + u * 5.0) * 0.45;

  // Subtle batten stiffening lines restrain flutter right across the 5 carbon battens
  float bd1 = (v - 0.16) * 28.0;
  float bd2 = (v - 0.34) * 28.0;
  float bd3 = (v - 0.52) * 28.0;
  float bd4 = (v - 0.70) * 28.0;
  float bd5 = (v - 0.86) * 28.0;
  float battenMask = 1.0
    - 0.65 * exp(-bd1 * bd1)
    - 0.65 * exp(-bd2 * bd2)
    - 0.65 * exp(-bd3 * bd3)
    - 0.65 * exp(-bd4 * bd4)
    - 0.65 * exp(-bd5 * bd5);
  battenMask = max(0.25, battenMask);

  float dx = (draftProfile * draftAmp * trimSign + twist) * freeMask
           + (waveA + waveB) * flutterEnv * battenMask * luffPin * clewPin * raiseMask;

  vec3 displaced = position + vec3(dx, 0.0, -abs(dx) * 0.08 * luffPin);

  // Analytic tangent approximation for crisp dynamic specular Fresnel sheen across billowing curve
  float dDraftDu = cos(pow(max(0.0001, u), 0.72) * 3.14159265) * 2.1 * draftAmp * trimSign * freeMask;
  float dWaveDu = cos(u * 11.5 - uTime * (6.5 + 8.0 * windNorm) + v * 4.2) * 0.25 * flutterEnv * luffPin;
  vec3 localN = normalize(vec3(1.0, -dx * 0.18, -(dDraftDu + dWaveDu)));

  vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
  vWorldNormal = normalize(mat3(modelMatrix) * localN);
  vViewDir = normalize(cameraPosition - worldPos.xyz);
  vBillow = clamp(abs(dx) * 3.4, 0.0, 1.0);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const SAIL_FRAGMENT_SHADER = /* glsl */ `
uniform float uApparentWind;
uniform float uSailTrim;
uniform float uTime;
uniform float uSpeed;
uniform float uBoost;
uniform float uRigRaise;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying float vBillow;

void main() {
  float u = vUv.x;
  float v = vUv.y;

  // Flip double-sided normal toward viewer for crisp backlit & frontlit iridescent film
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(vViewDir);
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  float ndotv = max(0.0, dot(N, V));
  float fresnel = pow(max(0.0001, 1.0 - ndotv), 2.4);

  // Retro-1979 translucent Mylar film base + clear monofilm viewport window
  vec3 filmCyan = vec3(0.14, 0.56, 0.66);
  vec3 filmEmerald = vec3(0.12, 0.62, 0.48);
  vec3 filmGold = vec3(0.74, 0.54, 0.20);
  vec3 darkDacron = vec3(0.12, 0.16, 0.20);
  vec3 battenCarbon = vec3(0.10, 0.13, 0.16);

  // Iridescent thin-film shift across viewing angle & billow curvature
  vec3 irid = mix(filmCyan, filmEmerald, smoothstep(0.12, 0.68, v + u * 0.25));
  irid = mix(irid, filmGold, fresnel * 0.58);

  // Clear Mylar monofilm window in the pilot's visibility zone
  float winU = smoothstep(0.14, 0.20, u) * (1.0 - smoothstep(0.68, 0.74, u));
  float winV = smoothstep(0.20, 0.26, v) * (1.0 - smoothstep(0.54, 0.60, v));
  float windowMask = winU * winV;

  // Fine ripstop cross-hatch scrim inside monofilm panels
  float scrimU = abs(fract(u * 26.0) - 0.5);
  float scrimV = abs(fract(v * 38.0) - 0.5);
  float scrimLine = (1.0 - smoothstep(0.02, 0.075, scrimU)) + (1.0 - smoothstep(0.02, 0.075, scrimV));
  scrimLine = clamp(scrimLine * 0.35, 0.0, 0.45);

  vec3 col = mix(irid * 0.72, vec3(0.42, 0.58, 0.64), windowMask * 0.55);
  col = mix(col, vec3(0.66, 0.74, 0.78), scrimLine * 0.28);

  // Retro-1979 diagonal livery graphic stripes near upper-mid panel
  float diag = v - u * 0.28;
  float stripeCyan = smoothstep(0.56, 0.575, diag) * (1.0 - smoothstep(0.615, 0.63, diag));
  float stripeEmerald = smoothstep(0.505, 0.52, diag) * (1.0 - smoothstep(0.55, 0.565, diag));
  float stripeGold = smoothstep(0.46, 0.472, diag) * (1.0 - smoothstep(0.495, 0.508, diag));
  col = mix(col, filmCyan * 1.04, stripeCyan * 0.85);
  col = mix(col, filmEmerald * 1.02, stripeEmerald * 0.85);
  col = mix(col, filmGold * 1.04, stripeGold * 0.90);

  // Luff mast sleeve & clew/head reinforcement patches
  float luffSleeve = 1.0 - smoothstep(0.055, 0.095, u);
  float headPatch = smoothstep(0.89, 0.94, v);
  float tackPatch = (1.0 - smoothstep(0.0, 0.09, v)) * (1.0 - smoothstep(0.18, 0.34, u));
  float clewPatch = 1.0 - smoothstep(0.0, 0.22, length(vec2((u - 1.0) * 1.2, (v - 0.24) * 2.4)));
  float structural = clamp(luffSleeve + headPatch * 0.7 + tackPatch * 0.75 + clewPatch * 0.85, 0.0, 1.0);
  col = mix(col, darkDacron, structural * 0.88);

  // 5 carbon tension battens spanning chordwise
  float fb1 = (v - 0.16) * 90.0;
  float fb2 = (v - 0.34) * 90.0;
  float fb3 = (v - 0.52) * 90.0;
  float fb4 = (v - 0.70) * 90.0;
  float fb5 = (v - 0.86) * 90.0;
  float battens = clamp(
    exp(-fb1 * fb1) + exp(-fb2 * fb2) + exp(-fb3 * fb3) + exp(-fb4 * fb4) + exp(-fb5 * fb5),
    0.0,
    1.0
  );
  col = mix(col, battenCarbon, battens * 0.92);

  // Subtle flowing laminar speed-pulse sheen along leech & draft pocket
  float flowWave = 0.5 + 0.5 * sin(u * 9.0 - uTime * (2.6 + uSpeed * 0.12) + v * 3.0);
  float windGlow = clamp(uApparentWind / 32.0, 0.0, 1.0) * 0.08;
  float trimShade = 0.92 + 0.08 * abs(uSailTrim);
  float leechEdge = smoothstep(0.92, 1.0, u);

  col = col * trimShade
      + irid * (fresnel * 0.22 + vBillow * 0.10 + windGlow)
      + mix(filmCyan, filmGold, flowWave) * (uBoost * 0.22 * (0.35 + leechEdge * 0.65));

  // Disciplined luminance cap (<= 0.86 linear) prevents UnrealBloomPass whiteout blobs
  col = min(col, vec3(0.86));

  float baseAlpha = mix(0.66, 0.36, windowMask);
  baseAlpha = mix(baseAlpha, 0.94, max(structural, battens));
  baseAlpha = max(baseAlpha, (stripeCyan + stripeEmerald + stripeGold) * 0.78);
  baseAlpha *= 0.86 + 0.14 * smoothstep(0.05, 0.85, uRigRaise);

  gl_FragColor = vec4(col, clamp(baseAlpha, 0.32, 0.96));
}
`;

const SPRAY_VERTEX_SHADER = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;

varying float vAlpha;
varying vec3 vColor;

void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  float dist = max(1.0, -mvPos.z);
  gl_PointSize = clamp(aSize * (270.0 / dist), 1.5, 48.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const SPRAY_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uSprite;
varying float vAlpha;
varying vec3 vColor;

void main() {
  vec4 s = texture2D(uSprite, gl_PointCoord);
  float a = s.a * vAlpha;
  if (a < 0.015) discard;
  vec3 col = min(vColor * s.rgb, vec3(0.94));
  gl_FragColor = vec4(col, a);
}
`;

/** Builds the retro-1979 amphibious Hydro-Foil / Mag-Skate Windsurfing Speeder visual. */
export function createWindsurfVisual(): WindsurfVisual {
  const disposables: Array<{ dispose(): void }> = [];
  let disposed = false;

  const group = new THREE.Group();
  group.name = 'windsurf-speeder';
  group.rotation.order = 'YXZ';

  const boardPivot = new THREE.Group();
  boardPivot.name = 'windsurf-board-pivot';
  boardPivot.rotation.order = 'YXZ';
  group.add(boardPivot);

  const pilotAnchor = new THREE.Object3D();
  pilotAnchor.name = 'windsurf-pilot-anchor';
  pilotAnchor.position.set(0.15, BOARD_DECK_Y, 0.38);
  pilotAnchor.rotation.y = 0;
  boardPivot.add(pilotAnchor);

  const rigPivot = new THREE.Group();
  rigPivot.name = 'windsurf-rig-pivot';
  rigPivot.position.set(0, MAST_BASE_Y, MAST_BASE_Z);
  boardPivot.add(rigPivot);

  const mastGroup = new THREE.Group();
  mastGroup.name = 'windsurf-mast-group';
  rigPivot.add(mastGroup);

  const boomAnchor = new THREE.Object3D();
  boomAnchor.name = 'windsurf-boom-anchor';
  boomAnchor.position.set(0.248, BOOM_HEIGHT_LOCAL, getMastZAt(SAIL_V_BOOM) + 0.69);
  boomAnchor.rotation.y = 0;
  mastGroup.add(boomAnchor);

  // --- Shared procedural PBR textures & materials (strict roughness >= 0.42, emissive <= 0.88) ---
  const deckTex = buildBoardDeckTextures(disposables);
  const carbonTex = buildCarbonTexture(disposables);
  const sprayTex = buildSpraySpriteTexture(disposables);

  const deckMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: deckTex.map ? 0xffffff : 0x2a3540,
      map: deckTex.map,
      roughnessMap: deckTex.roughnessMap,
      bumpMap: deckTex.bumpMap,
      bumpScale: 0.008,
      roughness: 0.88,
      metalness: 0.22,
    })
  );

  const railCarbonMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x3b4854,
      map: carbonTex,
      roughness: 0.46,
      metalness: 0.42,
    })
  );

  const titaniumMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x9aa8b4,
      roughness: 0.42,
      metalness: 0.78,
    })
  );

  const darkAlloyMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x2a323b,
      roughness: 0.48,
      metalness: 0.62,
    })
  );

  const carbonFoilMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x303942,
      map: carbonTex,
      roughness: 0.44,
      metalness: 0.48,
    })
  );

  const rubberMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x1b2025,
      roughness: 0.88,
      metalness: 0.06,
    })
  );

  const cyanTrimMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x22b8cc,
      emissive: 0x188fa6,
      emissiveIntensity: 0.34,
      roughness: 0.44,
      metalness: 0.35,
    })
  );

  const goldTrimMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0xd99e32,
      emissive: 0x9e6c18,
      emissiveIntensity: 0.24,
      roughness: 0.44,
      metalness: 0.56,
    })
  );

  const cavitationMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x3dd8eb,
      emissive: 0x28c6e0,
      emissiveIntensity: 0.14,
      roughness: 0.42,
      metalness: 0.2,
    })
  );

  const skateGlowMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x22d1a8,
      emissive: 0x1cc4a4,
      emissiveIntensity: 0.16,
      roughness: 0.42,
      metalness: 0.25,
    })
  );

  const boostPortMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0x30d8be,
      emissive: 0x25c9b0,
      emissiveIntensity: 0.18,
      roughness: 0.42,
      metalness: 0.3,
    })
  );

  // --- 1. Sculpted Twin-Rail Carbon-Titanium Hull ---
  const hullGeo = register(disposables, buildBoardHullGeometry());
  const hullMesh = new THREE.Mesh(hullGeo, [deckMat, railCarbonMat]);
  hullMesh.name = 'windsurf-hull';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  boardPivot.add(hullMesh);

  // Twin beveled brushed-titanium nose splitter strakes & bow chevron accent
  const strakeGeo = register(disposables, new THREE.BoxGeometry(0.026, 0.024, 0.48));
  for (const side of [-1, 1] as const) {
    const strake = new THREE.Mesh(strakeGeo, titaniumMat);
    strake.position.set(side * 0.16, BOARD_DECK_Y + 0.036, -0.84);
    strake.rotation.x = 0.095;
    strake.rotation.y = side * -0.18;
    boardPivot.add(strake);

    const railLedGeo = register(disposables, new THREE.BoxGeometry(0.012, 0.012, 0.72));
    const railLed = new THREE.Mesh(railLedGeo, cyanTrimMat);
    railLed.position.set(side * 0.372, 0.056, -0.44);
    boardPivot.add(railLed);
  }

  // Subtle retro-1979 nose spine lip
  const noseCrestGeo = register(disposables, new THREE.BoxGeometry(0.036, 0.016, 0.34));
  const noseCrest = new THREE.Mesh(noseCrestGeo, goldTrimMat);
  noseCrest.position.set(0, BOARD_DECK_Y + 0.052, -0.96);
  noseCrest.rotation.x = 0.14;
  boardPivot.add(noseCrest);

  // Rear tail kick-pad (wedged EVA ramp with subtle gold crest lip)
  const kickPadGeo = register(disposables, new THREE.BoxGeometry(0.42, 0.044, 0.22));
  const kickPad = new THREE.Mesh(kickPadGeo, rubberMat);
  kickPad.position.set(0, BOARD_DECK_Y + 0.018, 1.13);
  kickPad.rotation.x = -0.18;
  boardPivot.add(kickPad);

  const kickLipGeo = register(disposables, new THREE.BoxGeometry(0.38, 0.012, 0.032));
  const kickLip = new THREE.Mesh(kickLipGeo, goldTrimMat);
  kickLip.position.set(0, BOARD_DECK_Y + 0.046, 1.22);
  boardPivot.add(kickLip);

  // Three sculpted arched footstraps (front twin V-straps + centered rear foil-drive strap)
  const strapArcGeo = register(disposables, new THREE.TorusGeometry(0.088, 0.018, 8, 18, Math.PI));
  const strapScrewGeo = register(disposables, new THREE.CylinderGeometry(0.012, 0.012, 0.014, 10));
  const strapConfigs: ReadonlyArray<[number, number, number]> = [
    [-0.17, 0.26, 0.24],
    [0.17, 0.26, -0.24],
    [0.0, 0.78, 0.0],
  ];
  for (const [sx, sz, sYaw] of strapConfigs) {
    const strap = new THREE.Mesh(strapArcGeo, rubberMat);
    strap.position.set(sx, BOARD_DECK_Y + 0.008, sz);
    strap.rotation.y = Math.PI * 0.5 + sYaw;
    strap.scale.set(1.0, 0.74, 1.9);
    boardPivot.add(strap);

    const pipe = new THREE.Mesh(strapArcGeo, cyanTrimMat);
    pipe.position.set(sx, BOARD_DECK_Y + 0.02, sz);
    pipe.rotation.y = Math.PI * 0.5 + sYaw;
    pipe.scale.set(0.95, 0.68, 0.32);
    boardPivot.add(pipe);

    const screwA = new THREE.Mesh(strapScrewGeo, titaniumMat);
    screwA.position.set(sx, BOARD_DECK_Y + 0.008, sz - 0.085);
    boardPivot.add(screwA);
    const screwB = new THREE.Mesh(strapScrewGeo, titaniumMat);
    screwB.position.set(sx, BOARD_DECK_Y + 0.008, sz + 0.085);
    boardPivot.add(screwB);
  }

  // Twin stern transom boost-diffuser vents
  const ventHousingGeo = register(disposables, new THREE.BoxGeometry(0.11, 0.044, 0.055));
  const ventGlowGeo = register(disposables, new THREE.BoxGeometry(0.082, 0.024, 0.018));
  for (const side of [-1, 1] as const) {
    const housing = new THREE.Mesh(ventHousingGeo, darkAlloyMat);
    housing.position.set(side * 0.13, 0.052, 1.24);
    boardPivot.add(housing);
    const glow = new THREE.Mesh(ventGlowGeo, boostPortMat);
    glow.position.set(side * 0.13, 0.052, 1.268);
    boardPivot.add(glow);
  }

  // Flush ventral foil-box recess & deck mast-track slot
  const mastTrackGeo = register(disposables, new THREE.BoxGeometry(0.072, 0.014, 0.38));
  const mastTrack = new THREE.Mesh(mastTrackGeo, darkAlloyMat);
  mastTrack.position.set(0, BOARD_DECK_Y + 0.004, MAST_BASE_Z);
  boardPivot.add(mastTrack);

  const foilWellGeo = register(disposables, new THREE.BoxGeometry(0.085, 0.014, 0.44));
  const foilWell = new THREE.Mesh(foilWellGeo, darkAlloyMat);
  foilWell.position.set(0, 0.01, 0.34);
  boardPivot.add(foilWell);

  // --- 2. Water Mode: 3-Stage Telescopic Retractable Hydrofoil + Swept Wings ---
  const foilGroup = new THREE.Group();
  foilGroup.name = 'windsurf-hydrofoil';
  foilGroup.position.set(0, 0.015, 0.34);
  boardPivot.add(foilGroup);

  const stageLen = FOIL_MAX_DEPTH / 3;
  const strutUpperGeo = register(disposables, buildFoilStrutSectionGeometry(0.16, 0.024, stageLen + 0.06));
  const strutMidGeo = register(disposables, buildFoilStrutSectionGeometry(0.14, 0.02, stageLen + 0.06));
  const strutLowerGeo = register(disposables, buildFoilStrutSectionGeometry(0.125, 0.017, stageLen + 0.06));

  const strutUpper = new THREE.Mesh(strutUpperGeo, carbonFoilMat);
  const strutMid = new THREE.Mesh(strutMidGeo, carbonFoilMat);
  const strutLower = new THREE.Mesh(strutLowerGeo, carbonFoilMat);
  foilGroup.add(strutUpper, strutMid, strutLower);

  const foilPod = new THREE.Group();
  foilPod.name = 'windsurf-foil-pod';
  foilPod.position.set(0, -FOIL_MAX_DEPTH, 0);
  foilGroup.add(foilPod);

  // Streamlined carbon-titanium fuselage boom connecting front wing & rear T-stabilizer
  const fuselageGeo = register(disposables, new THREE.CylinderGeometry(0.022, 0.016, 0.84, 14));
  fuselageGeo.rotateX(Math.PI * 0.5);
  const fuselage = new THREE.Mesh(fuselageGeo, titaniumMat);
  fuselage.position.set(0, 0, 0.14);
  foilPod.add(fuselage);

  const noseConeGeo = register(disposables, new THREE.ConeGeometry(0.022, 0.12, 14));
  noseConeGeo.rotateX(-Math.PI * 0.5);
  const noseCone = new THREE.Mesh(noseConeGeo, cavitationMat);
  noseCone.position.set(0, 0, -0.34);
  foilPod.add(noseCone);

  // Swept front hydrofoil main wing (1.16m span) + rear T-stabilizer (0.44m span)
  const frontWingGeo = register(
    disposables,
    buildAirfoilWingGeometry(0.58, 0.22, 0.082, 0.16, 0.025, true)
  );
  const frontWing = new THREE.Mesh(frontWingGeo, carbonFoilMat);
  frontWing.position.set(0, -0.008, -0.14);
  foilPod.add(frontWing);

  const stabWingGeo = register(
    disposables,
    buildAirfoilWingGeometry(0.22, 0.1, 0.048, 0.06, 0.012, false)
  );
  const stabWing = new THREE.Mesh(stabWingGeo, carbonFoilMat);
  stabWing.position.set(0, 0.006, 0.52);
  foilPod.add(stabWing);

  // Shimmering aqua cavitation leading-edge strips along swept front wing
  const cavStripGeo = register(disposables, new THREE.BoxGeometry(0.52, 0.012, 0.018));
  for (const side of [-1, 1] as const) {
    const cav = new THREE.Mesh(cavStripGeo, cavitationMat);
    cav.position.set(side * 0.26, -0.002, -0.14);
    cav.rotation.y = side * -0.26;
    foilPod.add(cav);
  }

  // Subtle translucent aqua foil-tip cavitation ribbons when actively foiling
  const tipRibbonMat = register(
    disposables,
    new THREE.MeshBasicMaterial({
      color: 0x56d8e8,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const tipRibbonGeo = register(disposables, new THREE.PlaneGeometry(0.024, 0.92));
  tipRibbonGeo.rotateX(Math.PI * 0.5);
  for (const side of [-1, 1] as const) {
    const ribbon = new THREE.Mesh(tipRibbonGeo, tipRibbonMat);
    ribbon.position.set(side * 0.57, -0.062, 0.48);
    ribbon.renderOrder = 3;
    foilPod.add(ribbon);
  }

  // --- 3. All-Land Mode: Twin Angled Titanium Magnetic Ground-Skate Carving Runners ---
  const skateRunnerGeo = register(disposables, buildMagSkateRunnerGeometry());
  const skateArmGeo = register(disposables, new THREE.BoxGeometry(0.036, 0.24, 0.055));
  const skateBladeGlowGeo = register(disposables, new THREE.BoxGeometry(0.024, 0.012, 1.38));
  const skatePadGeo = register(disposables, new THREE.CylinderGeometry(0.044, 0.048, 0.018, 12));
  const groundHaloGeo = register(disposables, new THREE.PlaneGeometry(0.46, 1.88));
  groundHaloGeo.rotateX(-Math.PI * 0.5);

  const groundHaloMat = register(
    disposables,
    new THREE.MeshBasicMaterial({
      color: 0x26d4b2,
      map: sprayTex,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  const skateSideGroups: THREE.Group[] = [];
  const skateGlowHalos: THREE.Mesh[] = [];
  const skateArmZCoords = [-0.52, 0.0, 0.52] as const;

  for (const side of [-1, 1] as const) {
    const sideGroup = new THREE.Group();
    sideGroup.name = side < 0 ? 'windsurf-magskate-port' : 'windsurf-magskate-stbd';
    // Initialize retracted and hidden cleanly inside hull chine until land deploy.
    sideGroup.position.set(side * 0.24, 0.068, 0.04);
    sideGroup.rotation.z = -side * 1.48;
    sideGroup.scale.setScalar(0.01);
    sideGroup.visible = false;
    boardPivot.add(sideGroup);

    const runnerPivot = new THREE.Group();
    sideGroup.add(runnerPivot);

    const runner = new THREE.Mesh(skateRunnerGeo, titaniumMat);
    runner.position.set(side * 0.06, -0.22, 0);
    runner.rotation.z = side * 0.28; // aggressive carving cant angle
    runnerPivot.add(runner);

    const glowStrip = new THREE.Mesh(skateBladeGlowGeo, skateGlowMat);
    glowStrip.position.set(side * 0.065, -0.238, 0.04);
    glowStrip.rotation.z = side * 0.28;
    runnerPivot.add(glowStrip);

    // 3 underside Coandă mag-repulsor discs along each runner
    for (const pz of [-0.52, 0.0, 0.52] as const) {
      const pad = new THREE.Mesh(skatePadGeo, skateGlowMat);
      pad.position.set(side * 0.066, -0.235, pz);
      pad.rotation.z = side * 0.28;
      runnerPivot.add(pad);
    }

    // 3 articulated brushed-titanium swing-arms connecting outer rail to runner ski
    for (const az of skateArmZCoords) {
      const arm = new THREE.Mesh(skateArmGeo, darkAlloyMat);
      arm.position.set(side * 0.035, -0.105, az);
      arm.rotation.z = side * 0.28;
      runnerPivot.add(arm);
    }

    batchStaticSubtree(runnerPivot, {
      disposableGeometries: disposables,
      sharedCacheGeometries:
        side < 0
          ? new Set([skateRunnerGeo, skateArmGeo, skateBladeGlowGeo, skatePadGeo])
          : undefined,
    });

    // Soft ground-glow halo beneath skate runner
    const halo = new THREE.Mesh(groundHaloGeo, groundHaloMat);
    halo.position.set(side * 0.48, -0.172, 0.04);
    halo.renderOrder = 2;
    halo.visible = false;
    boardPivot.add(halo);
    skateGlowHalos.push(halo);

    skateSideGroups.push(sideGroup);
  }

  // --- 4. Universal-Joint Mast Base, Curved Tapered Carbon Mast & Wishbone Boom ---
  const basePlateGeo = register(disposables, new THREE.CylinderGeometry(0.068, 0.076, 0.022, 16));
  const basePlate = new THREE.Mesh(basePlateGeo, titaniumMat);
  basePlate.position.set(0, BOARD_DECK_Y + 0.012, MAST_BASE_Z);
  boardPivot.add(basePlate);

  // Tendon hourglass universal joint flex-bellows
  const jointPts = [
    new THREE.Vector2(0.028, -0.026),
    new THREE.Vector2(0.038, -0.014),
    new THREE.Vector2(0.019, 0.0),
    new THREE.Vector2(0.038, 0.014),
    new THREE.Vector2(0.026, 0.03),
  ];
  const jointGeo = register(disposables, new THREE.LatheGeometry(jointPts, 14));
  const jointMesh = new THREE.Mesh(jointGeo, rubberMat);
  jointMesh.position.set(0, MAST_BASE_Y - 0.01, MAST_BASE_Z);
  boardPivot.add(jointMesh);

  const collarGeo = register(disposables, new THREE.CylinderGeometry(0.034, 0.038, 0.036, 14));
  const collarMesh = new THREE.Mesh(collarGeo, goldTrimMat);
  collarMesh.position.set(0, 0.02, 0);
  mastGroup.add(collarMesh);

  // Curved tapered carbon mast matching getMastZAt(v) exactly
  const mastCurvePts: THREE.Vector3[] = [];
  for (let i = 0; i <= 14; i++) {
    const v = i / 14;
    mastCurvePts.push(new THREE.Vector3(0, v * MAST_HEIGHT, getMastZAt(v)));
  }
  const mastCurve = new THREE.CatmullRomCurve3(mastCurvePts);
  const mastGeo = register(disposables, new THREE.TubeGeometry(mastCurve, 24, 0.022, 10, false));
  // Taper upper mast vertices smoothly from thick base to slender flexible head
  const mastPos = mastGeo.attributes.position as THREE.BufferAttribute;
  const _pt = new THREE.Vector3();
  for (let i = 0; i < mastPos.count; i++) {
    const x = mastPos.getX(i);
    const y = mastPos.getY(i);
    const z = mastPos.getZ(i);
    const v = clamp(y / MAST_HEIGHT, 0, 1);
    const centerZ = getMastZAt(v);
    const scale = lerp(1.18, 0.56, v);
    _pt.set(x * scale, y, centerZ + (z - centerZ) * scale);
    mastPos.setXYZ(i, _pt.x, _pt.y, _pt.z);
  }
  mastPos.needsUpdate = true;
  mastGeo.computeVertexNormals();
  const mastMesh = new THREE.Mesh(mastGeo, carbonFoilMat);
  mastMesh.castShadow = true;
  mastGroup.add(mastMesh);

  // Boom head clamp & wishbone boom tubes
  const boomGroup = new THREE.Group();
  boomGroup.name = 'windsurf-wishbone-boom';
  const boomMastZ = getMastZAt(SAIL_V_BOOM);
  boomGroup.position.set(0, BOOM_HEIGHT_LOCAL, boomMastZ);
  mastGroup.add(boomGroup);

  const boomClampGeo = register(disposables, new THREE.CylinderGeometry(0.044, 0.044, 0.14, 14));
  const boomClamp = new THREE.Mesh(boomClampGeo, rubberMat);
  boomClamp.rotation.x = 0.06;
  boomGroup.add(boomClamp);

  const boomLength = 1.98;
  const harnessLinesGroup = new THREE.Group();
  boomGroup.add(harnessLinesGroup);

  for (const side of [-1, 1] as const) {
    const bCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.04, 0, 0.02),
      new THREE.Vector3(side * 0.21, 0.01, 0.36),
      new THREE.Vector3(side * 0.255, 0.0, 0.84),
      new THREE.Vector3(side * 0.18, -0.01, 1.48),
      new THREE.Vector3(side * 0.032, -0.02, boomLength),
    ]);
    const tubeGeo = register(disposables, new THREE.TubeGeometry(bCurve, 22, 0.019, 10, false));
    const tube = new THREE.Mesh(tubeGeo, titaniumMat);
    boomGroup.add(tube);

    // Dark EVA hand-grip sleeve along pilot stance grip section
    const gripCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.215, 0.01, 0.38),
      new THREE.Vector3(side * 0.256, 0.0, 0.82),
      new THREE.Vector3(side * 0.228, -0.005, 1.18),
    ]);
    const gripGeo = register(disposables, new THREE.TubeGeometry(gripCurve, 12, 0.0225, 10, false));
    const grip = new THREE.Mesh(gripGeo, rubberMat);
    boomGroup.add(grip);

    // Retro-1979 cyan trim collar band on forward boom
    const bandGeo = register(disposables, new THREE.TorusGeometry(0.0235, 0.0045, 6, 12));
    const band = new THREE.Mesh(bandGeo, cyanTrimMat);
    band.position.set(side * 0.205, 0.01, 0.35);
    band.rotation.y = side * 0.24;
    boomGroup.add(band);

    // Dual braided pilot harness loops hanging gently from each boom rail
    const hCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.25, -0.01, 0.62),
      new THREE.Vector3(side * 0.26, -0.26, 0.72),
      new THREE.Vector3(side * 0.24, -0.01, 0.86),
    ]);
    const hGeo = register(disposables, new THREE.TubeGeometry(hCurve, 10, 0.007, 6, false));
    const hLine = new THREE.Mesh(hGeo, rubberMat);
    harnessLinesGroup.add(hLine);
  }

  // Boom clew tail-piece & outhaul tension line
  const clewCapGeo = register(disposables, new THREE.BoxGeometry(0.088, 0.044, 0.095));
  const clewCap = new THREE.Mesh(clewCapGeo, darkAlloyMat);
  clewCap.position.set(0, -0.02, boomLength);
  boomGroup.add(clewCap);

  // --- 5. Translucent Iridescent Cambered Mylar Wing-Sail (Custom GLSL ES 1.00 Shader) ---
  const sailGeo = register(disposables, buildWingSailGeometry());
  const sailUniforms = {
    uApparentWind: { value: 9.0 },
    uSailTrim: { value: 1.0 },
    uTime: { value: 0.0 },
    uSpeed: { value: 0.0 },
    uBoost: { value: 0.0 },
    uRigRaise: { value: 1.0 },
  };
  const sailMat = register(
    disposables,
    new THREE.ShaderMaterial({
      uniforms: sailUniforms,
      vertexShader: SAIL_VERTEX_SHADER,
      fragmentShader: SAIL_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const sailMesh = new THREE.Mesh(sailGeo, sailMat);
  sailMesh.name = 'windsurf-mylar-sail';
  sailMesh.renderOrder = 3;
  mastGroup.add(sailMesh);

  // Masthead aero cap + animated telltale wind ribbon
  const tipZ = getMastZAt(1.0);
  const tipCapGeo = register(disposables, new THREE.SphereGeometry(0.022, 10, 8));
  const tipCap = new THREE.Mesh(tipCapGeo, goldTrimMat);
  tipCap.position.set(0, MAST_HEIGHT, tipZ);
  mastGroup.add(tipCap);

  const ribbonPivot = new THREE.Group();
  ribbonPivot.position.set(0, MAST_HEIGHT + 0.015, tipZ);
  mastGroup.add(ribbonPivot);

  const RIBBON_SEGS = 8;
  const ribbonVerts = new Float32Array((RIBBON_SEGS + 1) * 2 * 3);
  const ribbonIndices: number[] = [];
  for (let i = 0; i < RIBBON_SEGS; i++) {
    const a = i * 2;
    ribbonIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const ribbonGeo = register(disposables, new THREE.BufferGeometry());
  const ribbonPosAttr = new THREE.BufferAttribute(ribbonVerts, 3);
  const ribbonNormals = new Float32Array((RIBBON_SEGS + 1) * 2 * 3);
  for (let i = 0; i < (RIBBON_SEGS + 1) * 2; i++) {
    ribbonNormals[i * 3] = 1;
  }
  ribbonGeo.setAttribute('position', ribbonPosAttr);
  ribbonGeo.setAttribute('normal', new THREE.BufferAttribute(ribbonNormals, 3));
  ribbonGeo.setIndex(ribbonIndices);

  const ribbonMat = register(
    disposables,
    new THREE.MeshStandardMaterial({
      color: 0xe65b3a,
      emissive: 0xa8381d,
      emissiveIntensity: 0.24,
      roughness: 0.62,
      metalness: 0.08,
      side: THREE.DoubleSide,
    })
  );
  const ribbonMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
  ribbonPivot.add(ribbonMesh);

  // --- 6. Zero-GC Pre-Allocated Surface-Matched Foil-Spray / Skate-Dust Plume ---
  const spPos = new Float32Array(MAX_SPRAY_PARTICLES * 3);
  const spVel = new Float32Array(MAX_SPRAY_PARTICLES * 3);
  const spAge = new Float32Array(MAX_SPRAY_PARTICLES);
  const spLife = new Float32Array(MAX_SPRAY_PARTICLES);
  const spSize = new Float32Array(MAX_SPRAY_PARTICLES);
  const spAlpha = new Float32Array(MAX_SPRAY_PARTICLES);
  const spBaseAlpha = new Float32Array(MAX_SPRAY_PARTICLES);
  const spColor = new Float32Array(MAX_SPRAY_PARTICLES * 3);

  const sprayGeo = register(disposables, new THREE.BufferGeometry());
  const spPosAttr = new THREE.BufferAttribute(spPos, 3);
  const spSizeAttr = new THREE.BufferAttribute(spSize, 1);
  const spAlphaAttr = new THREE.BufferAttribute(spAlpha, 1);
  const spColorAttr = new THREE.BufferAttribute(spColor, 3);
  sprayGeo.setAttribute('position', spPosAttr);
  sprayGeo.setAttribute('aSize', spSizeAttr);
  sprayGeo.setAttribute('aAlpha', spAlphaAttr);
  sprayGeo.setAttribute('aColor', spColorAttr);

  const sprayMat = register(
    disposables,
    new THREE.ShaderMaterial({
      uniforms: {
        uSprite: { value: sprayTex },
      },
      vertexShader: SPRAY_VERTEX_SHADER,
      fragmentShader: SPRAY_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
    })
  );
  const sprayPoints = new THREE.Points(sprayGeo, sprayMat);
  sprayPoints.name = 'windsurf-spray-plume';
  sprayPoints.renderOrder = 4;
  sprayPoints.frustumCulled = false;
  group.add(sprayPoints);

  // --- Reusable scalar animation state (ZERO heap allocations in update()) ---
  const clearance = new RigClearance();
  const mastFoot = new THREE.Vector3();
  let rigRaiseAlpha = 1.0;
  let lastSailSide = 1.0;
  let smoothedSailAngle = 0.0;
  let sheet = 0;
  let trim = -1, previousTime = -Infinity;
  let gripSpread = 1;
  let smoothedTrim = 1.0;
  let smoothedFoilDeploy = 1.0;
  let smoothedSkateDeploy = 0.0;
  let particleCursor = 0;
  let emitAccum = 0.0;
  let rngState = 19790523;
  const _glowColor = new THREE.Color();

  function rand01(): number {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return rngState / 4294967296;
  }

  function applyRigRaiseVisual(alpha: number): void {
    const a = clamp(finiteOr(alpha, 1.0), 0, 1);
    const e = a * a * (3 - 2 * a); // smoothstep easing
    // upright ~0.088 rad (5° aft rake) -> stowed flat horizontal aft (+88° around +X)
    rigPivot.rotation.x = lerp(Math.PI * 0.488, 0.088, e);
    boomGroup.scale.set(lerp(0.42, 1.0, e), 1.0, 1.0);
    ribbonPivot.scale.setScalar(lerp(0.2, 1.0, e));
    sailUniforms.uRigRaise.value = a;
  }

  // Batch static same-material sub-meshes while leaving hull (multi-material), animated foil/skates/halos/sail/ribbon intact.
  batchStaticSubtree(boardPivot, {
    protectedObjects: new Set([hullMesh, foilGroup, rigPivot, pilotAnchor, ...skateSideGroups, ...skateGlowHalos]),
    disposableGeometries: disposables,
  });
  batchStaticSubtree(foilPod, { disposableGeometries: disposables });
  batchStaticSubtree(boomGroup, {
    protectedObjects: new Set([boomAnchor]),
    disposableGeometries: disposables,
  });

  applyRigRaiseVisual(rigRaiseAlpha);

  function setRigRaiseAlpha(alpha: number): void {
    rigRaiseAlpha = clamp(finiteOr(alpha, 1.0), 0, 1);
    applyRigRaiseVisual(rigRaiseAlpha);
  }

  function getSailSide(): -1 | 1 {
    return trim < 0 ? -1 : 1;
  }

  function emitParticle(
    isWaterMode: boolean,
    surface: SurfaceMaterialKind,
    speed: number,
    sprayIntensity: number,
    sideSign: number,
    foilHeightM: number
  ): void {
    const idx = particleCursor;
    particleCursor = (particleCursor + 1) % MAX_SPRAY_PARTICLES;

    const i3 = idx * 3;
    const rgb = SURFACE_SPRAY_RGB[surface] ?? SURFACE_SPRAY_RGB.water;

    if (isWaterMode) {
      // Waterline hydrofoil strut entry aqua rooster-tail mist (kept strictly below knee/deck level)
      const safeFoilH = clamp(finiteOr(foilHeightM, 0), 0, 1.4);
      spPos[i3] = sideSign * (0.12 + rand01() * 0.18);
      spPos[i3 + 1] = -(safeFoilH + 0.12) + rand01() * 0.08;
      spPos[i3 + 2] = 0.38 + rand01() * 0.42;

      spVel[i3] = sideSign * (0.75 + rand01() * 1.35);
      spVel[i3 + 1] = clamp(0.32 + rand01() * 0.36 + sprayIntensity * 0.18, 0.32, 0.85);
      spVel[i3 + 2] = 2.8 + speed * 0.18 + rand01() * 1.6;
    } else {
      // Twin outer mag-skate tail dust / snow / ember plumes
      spPos[i3] = sideSign * (0.38 + rand01() * 0.12);
      spPos[i3 + 1] = -0.22 + rand01() * 0.08;
      spPos[i3 + 2] = 0.68 + rand01() * 0.26;

      spVel[i3] = sideSign * (0.45 + rand01() * 1.15);
      spVel[i3 + 1] = 0.35 + rand01() * 0.9 + sprayIntensity * 0.45;
      spVel[i3 + 2] = 2.2 + speed * 0.16 + rand01() * 1.3;
    }

    spAge[idx] = 0;
    spLife[idx] = 0.32 + rand01() * 0.38;
    spSize[idx] = isWaterMode
      ? 0.22 + rand01() * 0.24 + sprayIntensity * 0.16
      : 0.26 + rand01() * 0.34 + sprayIntensity * 0.24;
    const spawnAlpha = (isWaterMode ? 0.68 : 0.56) * clamp(sprayIntensity, 0.2, 1.0);
    spAlpha[idx] = spawnAlpha;
    spBaseAlpha[idx] = spawnAlpha;

    const tintJitter = 0.9 + rand01() * 0.16;
    spColor[i3] = Math.min(0.94, rgb[0] * tintJitter);
    spColor[i3 + 1] = Math.min(0.94, rgb[1] * tintJitter);
    spColor[i3 + 2] = Math.min(0.94, rgb[2] * tintJitter);
  }

  function update(state: WindsurfState, dt: number, simTime: number): void {
    if (disposed) return;

    const safeDt = clamp(finiteOr(dt, 0.016), 0, 0.1);
    const safeTime = finiteOr(simTime, 0);
    const px = finiteOr(state.pos.x, 0);
    const py = finiteOr(state.pos.y, 0);
    const pz = finiteOr(state.pos.z, 0);
    const vx = finiteOr(state.vel.x, 0);
    const vy = finiteOr(state.vel.y, 0);
    const vz = finiteOr(state.vel.z, 0);
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);

    const heading = finiteOr(state.headingRad, 0);
    const fullHeel = clamp(finiteOr(state.heelRad, 0), -0.85, 0.85);
    const fullPitch = clamp(finiteOr(state.pitchRad, 0), -0.65, 0.65);
    const targetSailAngle = clamp(finiteOr(state.sailAngleRad, 0), -1.35, 1.35);
    const apparentWind = clamp(finiteOr(state.apparentWindSpeed, 0), 0, 48);
    const apparentWindAngle = finiteOr(state.apparentWindAngleRad, 0);
    const boostLevel = clamp(finiteOr(state.boostLevel, 0), 0, 1);
    const sprayIntensity = clamp(finiteOr(state.sprayIntensity, 0), 0, 1);
    const surface: SurfaceMaterialKind = state.surfaceKind in SURFACE_SPRAY_RGB ? state.surfaceKind : 'water';

    const targetFoil = clamp(finiteOr(state.foilDeploy, state.isOverWater ? 1 : 0), 0, 1);
    const targetSkate = clamp(finiteOr(state.landSkateDeploy, state.isOverWater ? 0 : 1), 0, 1);

    const blend = 1 - Math.exp(-safeDt * 12);
    smoothedFoilDeploy = lerp(smoothedFoilDeploy, targetFoil, blend);
    smoothedSkateDeploy = lerp(smoothedSkateDeploy, targetSkate, blend);
    const continuing = safeTime >= previousTime && safeTime - previousTime < .28;
    previousTime = safeTime;
    smoothedSailAngle = continuing
      ? lerp(smoothedSailAngle, targetSailAngle, 1 - Math.exp(-safeDt * 10))
      : targetSailAngle;

    // Root placement & attitude (nose points -Z, stern +Z)
    group.position.set(px, py, pz);
    const raised = rigRaiseAlpha >= .99;
    const raiseEff = rigRaiseAlpha * rigRaiseAlpha * (3 - 2 * rigRaiseAlpha);
    const windFlex = clamp(apparentWind / 36, 0, 0.09) * raiseEff;
    const rake = lerp(Math.PI * 0.488, 0.088 + windFlex, raiseEff);
    group.rotation.y = raised
      ? clearance.measure(group.position, heading, continuing ? safeDt : Infinity) : heading;
    // Set the deck flat as the rail brushes a wall. Bracing just the mast
    // would leave the sailor leaning into the cloth, or out through the wall.
    const brace = raised ? clearance.brace(fullHeel, fullPitch + rake) : 0;
    const heel = fullHeel * (1 - brace);
    const pitch = fullPitch * (1 - brace);

    const foilChop = state.foiling ? Math.sin(safeTime * 4.6) * 0.008 : 0;
    boardPivot.position.y = foilChop;
    boardPivot.rotation.set(pitch, 0, heel, 'YXZ');

    // Determine windward rider side without jitter across zero
    if (smoothedSailAngle > 0.06) lastSailSide = -1;
    else if (smoothedSailAngle < -0.06) lastSailSide = 1;
    // Hold the current tack through a narrow passage. The ordinary hand
    // transfer resumes when the full arc across the bow is clear again.
    const targetTrim = continuing && raised && !clearance.roomToTack
      ? getSailSide() : lastSailSide < 0 ? 1.0 : -1.0;
    smoothedTrim = lerp(smoothedTrim, targetTrim, 1 - Math.exp(-safeDt * 7));

    // A loaded sail crosses in front of the mast. Swinging the clew straight
    // through the rider would require teleporting the head to the other side.
    // The step is reversible if the wind backs before the hands trade places.
    const changing = Math.abs(trim) < 1;
    if (continuing && raised && (changing || speed > .35)) {
      const travel = safeDt * (2 / .64);
      trim += clamp(targetTrim - trim, -travel, travel);
    } else {
      trim = targetTrim;
    }
    const transfer = 1 - Math.abs(trim);
    const stance = trim * (1.5 - .5*trim*trim);
    const side = getSailSide();
    gripSpread = 1 - smoothstepJS(0, .55, transfer);
    const underLoad = smoothstepJS(.15, 1.25, speed);
    // The simulation reports a signed sail angle. Smooth the distance
    // from the centreline separately so a reversal never drags the boom
    // through the rider. Ease the sheet before passing it over the bow.
    const stop = .34 * underLoad;
    const wanted = Math.max(Math.abs(targetSailAngle), stop);
    sheet = continuing ? lerp(sheet, wanted, 1 - Math.exp(-safeDt*10)) : wanted;
    const easedSheet = lerp(sheet, .50, smoothstepJS(0, .35, transfer));
    const arc = lerp(easedSheet, Math.PI, transfer ** 1.65);

    // --- Convertible Hydrofoil Deployment (3-stage telescope stays strictly below deck) ---
    const f = smoothedFoilDeploy;
    foilGroup.visible = f > 0.015;
    if (foilGroup.visible) {
      strutUpper.position.y = 0.0;
      strutUpper.scale.y = clamp(f * 1.35, 0.01, 1.0);

      const midDeploy = clamp((f - 0.14) / 0.86, 0, 1);
      strutMid.position.y = -stageLen * midDeploy * 0.96;
      strutMid.scale.y = clamp(midDeploy * 1.15, 0.01, 1.0);

      const lowDeploy = clamp((f - 0.28) / 0.72, 0, 1);
      strutLower.position.y = -stageLen * 2 * lowDeploy * 0.96;
      strutLower.scale.y = clamp(lowDeploy * 1.15, 0.01, 1.0);

      foilPod.position.y = -FOIL_MAX_DEPTH * f;
      const wingScale = smoothstepJS(0.18, 0.92, f);
      foilPod.scale.set(Math.max(0.001, wingScale), Math.max(0.001, wingScale), Math.max(0.001, 0.35 + 0.65 * wingScale));
    }

    // Aqua cavitation glow on foil leading edges when actively foiling (capped <= 0.85)
    const foilingBoost = state.foiling ? clamp(0.45 + speed * 0.018, 0.45, 0.85) : 0.12;
    const cavPulse = 0.9 + 0.1 * Math.sin(safeTime * 11.0);
    cavitationMat.emissiveIntensity = Math.min(0.85, foilingBoost * cavPulse * f);
    tipRibbonMat.opacity = state.foiling ? clamp(0.1 + speed * 0.012, 0, 0.38) * f : 0;

    // --- Convertible Twin Mag-Skate / Repulsor Runners (all land surfaces!) ---
    const sk = smoothedSkateDeploy;
    const skEase = sk * sk * (3 - 2 * sk);
    const skVis = skEase >= 0.04;
    const skScale = lerp(0.01, 1.0, smoothstepJS(0.04, 0.28, skEase));
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const sg = skateSideGroups[i];
      // Retract inward/upward flush inside the hull chine when sk = 0 (water foiling).
      sg.rotation.z = -side * (1.0 - skEase) * 1.48;
      sg.position.y = lerp(0.068, 0.084, skEase);
      sg.position.x = side * lerp(0.24, 0.36, skEase);
      sg.scale.setScalar(skScale);
      sg.visible = skVis;
    }

    const sRgb = SKATE_GLOW_RGB[surface] ?? SKATE_GLOW_RGB.rock;
    _glowColor.setRGB(sRgb[0], sRgb[1], sRgb[2]);
    skateGlowMat.emissive.copy(_glowColor);
    const speedGlow = clamp(0.28 + speed * 0.014 + boostLevel * 0.25, 0.18, 0.84);
    skateGlowMat.emissiveIntensity = Math.min(0.84, lerp(0.06, speedGlow, skEase));

    groundHaloMat.color.copy(_glowColor);
    groundHaloMat.opacity = skEase * clamp(0.12 + speed * 0.005 + boostLevel * 0.1, 0, 0.28);
    for (let i = 0; i < 2; i++) {
      skateGlowHalos[i].visible = skEase > 0.05;
    }

    // Rear transom boost diffuser glow
    boostPortMat.emissiveIntensity = Math.min(0.84, 0.16 + boostLevel * 0.64);
    cyanTrimMat.emissiveIntensity = Math.min(0.76, 0.26 + boostLevel * 0.36 + (state.jibing ? 0.14 : 0));

    // --- Rig Orientation, Sail Shader Uniforms & Anchors ---
    rigPivot.rotation.x = rake * (1 - brace);
    const angle = (transfer > 0 ? side * arc : lerp(smoothedSailAngle, side * sheet, underLoad)) * raiseEff;
    if (brace > 0) {
      // Take a neutral grip while passing close to the face. Use the real
      // mast foot, offset toward the nose from the board contact capsule.
      mastFoot.copy(rigPivot.position).applyQuaternion(boardPivot.quaternion).add(boardPivot.position)
        .applyQuaternion(group.quaternion).add(group.position);
      const working = transfer > 0 ? angle : lerp(angle, side * .65, brace);
      mastGroup.rotation.y = clearance.sheet(mastFoot, group.rotation.y, working);
    } else {
      mastGroup.rotation.y = angle;
    }

    // Slight sway on dangling harness lines during acceleration/turns
    harnessLinesGroup.rotation.x = clamp(-0.08 + speed * 0.005, -0.25, 0.22);
    harnessLinesGroup.rotation.z = clamp(-heel * 0.35 + Math.sin(safeTime * 3.8) * 0.04, -0.35, 0.35);

    // Update exposed rider & wishbone hand anchors cleanly (zero allocations)
    // Brace on the windward rail to send the rig around the bow. Keep
    // clear of the leech until the front hand has reached the clamp.
    // Straightening the mast brings the clamp forward. Follow it with
    // the crossing step while the hands are together at the boom head.
    const stepForward = (.045 + .18 * brace) * (1 - gripSpread);
    pilotAnchor.position.set(-stance * (.15 + .108*(1 - gripSpread)), BOARD_DECK_Y, .38 - stepForward);
    pilotAnchor.rotation.y = 0;
    boomAnchor.position.set(-side * .248 * Math.sqrt(gripSpread), BOOM_HEIGHT_LOCAL, boomMastZ + .69*gripSpread);
    boomAnchor.rotation.y = 0;

    // Push live dynamic uniforms to custom GLSL sail shader
    sailUniforms.uApparentWind.value = apparentWind;
    // Unload the sail in the wall's wind shadow. Keep its camber and
    // trailing-edge flutter inside the width of the wishbone at contact.
    sailUniforms.uSailTrim.value = smoothedTrim * (1 - .8 * brace);
    sailUniforms.uTime.value = safeTime;
    sailUniforms.uSpeed.value = speed;
    sailUniforms.uBoost.value = boostLevel;
    sailUniforms.uRigRaise.value = rigRaiseAlpha;

    // --- Animated Masthead Telltale Ribbon ---
    // The telltale streams along the relieved leech in the wind shadow.
    const ribbonAngle = apparentWindAngle - mastGroup.rotation.y;
    ribbonPivot.rotation.y = brace > 0
      ? (1 - brace) * Math.atan2(Math.sin(ribbonAngle), Math.cos(ribbonAngle))
      : ribbonAngle;
    const flutterAmp = clamp(0.015 + apparentWind * 0.0035, 0.015, 0.085);
    const flutterFreq = 7.5 + apparentWind * 0.55;
    const ribLen = 0.58;
    for (let i = 0; i <= RIBBON_SEGS; i++) {
      const t = i / RIBBON_SEGS;
      const z = t * ribLen;
      const yWave = Math.sin(t * 5.2 - safeTime * flutterFreq) * flutterAmp * t * 0.45;
      const xWave = Math.sin(t * 4.6 - safeTime * (flutterFreq * 0.85)) * flutterAmp * t;
      const halfW = lerp(0.022, 0.003, t);
      const base = i * 2 * 3;
      ribbonVerts[base] = xWave;
      ribbonVerts[base + 1] = halfW + yWave;
      ribbonVerts[base + 2] = z;
      ribbonVerts[base + 3] = xWave;
      ribbonVerts[base + 4] = -halfW + yWave;
      ribbonVerts[base + 5] = z;
    }
    ribbonPosAttr.needsUpdate = true;
    ribbonGeo.computeVertexNormals();

    // --- Zero-GC Foil-Spray / Skate-Dust Particle Pool ---
    const activeEmit = (speed > 2.2 || sprayIntensity > 0.12) && state.airtimeSec < 0.18;
    if (activeEmit) {
      const emitRate = (14 + speed * 1.45 + sprayIntensity * 32) * (0.35 + 0.65 * Math.max(f, sk));
      emitAccum += emitRate * safeDt;
      const isWaterMode = f >= sk;
      while (emitAccum >= 1) {
        emitAccum -= 1;
        emitParticle(
          isWaterMode,
          surface,
          speed,
          sprayIntensity,
          rand01() < 0.5 ? -1 : 1,
          state.foilHeightM
        );
      }
    }

    for (let i = 0; i < MAX_SPRAY_PARTICLES; i++) {
      const life = spLife[i];
      if (life <= 0) continue;
      spAge[i] += safeDt;
      if (spAge[i] >= life) {
        spLife[i] = 0;
        spAlpha[i] = 0;
        spSize[i] = 0;
        continue;
      }
      const i3 = i * 3;
      spPos[i3] += spVel[i3] * safeDt;
      spPos[i3 + 1] += spVel[i3 + 1] * safeDt;
      spPos[i3 + 2] += spVel[i3 + 2] * safeDt;
      spVel[i3 + 1] -= 4.8 * safeDt; // crisp gravity arc
      spVel[i3] *= Math.max(0, 1 - 1.4 * safeDt);
      spVel[i3 + 2] *= Math.max(0, 1 - 0.9 * safeDt);

      const t = spAge[i] / life;
      spAlpha[i] = (1 - t) * (1 - t) * spBaseAlpha[i];
      spSize[i] += safeDt * 0.34;
    }

    spPosAttr.needsUpdate = true;
    spSizeAttr.needsUpdate = true;
    spAlphaAttr.needsUpdate = true;
    spColorAttr.needsUpdate = true;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearance.setPieces([]);
    for (let i = 0; i < disposables.length; i++) {
      disposables[i].dispose();
    }
    disposables.length = 0;
  }

  return {
    group,
    boardPivot,
    rigPivot,
    pilotAnchor,
    boomAnchor,
    getSailSide,
    getRiderTrim: () => trim,
    getGripSpread: () => gripSpread,
    update,
    setRigRaiseAlpha,
    setContactPieces: pieces => clearance.setPieces(pieces),
    dispose,
  };
}
