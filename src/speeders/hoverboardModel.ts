/**
 * Procedural 3D Retro-1979 Amphibious Mag-Lev Carve Hoverboard (R8).
 *
 * Coordinate frame (Right-handed Y-up, matching worldRenderer.ts):
 *   - Forward (nose): -Z
 *   - Aft (tail / boost nozzle): +Z
 *   - Up (grip deck / pilot stance): +Y
 *   - Right: +X
 *
 * Visual discipline:
 *   - Every metallic / brushed trim material keeps roughness >= 0.42.
 *   - Every emissive intensity and shader RGB output is capped <= 0.88 so zero
 *     whiteout bloom blobs appear under UnrealBloomPass (threshold 0.94).
 *   - Strictly zero per-frame heap allocations inside update().
 *   - Complete dispose() releasing every geometry, material, and canvas texture.
 */

import * as THREE from 'three';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import type { HoverboardState, SurfaceMaterialKind } from '../sim/vehicleMode';

export interface HoverboardVisual {
  group: THREE.Group;
  deckPivot: THREE.Group;
  pilotAnchor: THREE.Object3D;
  update(state: HoverboardState, dt: number, simTime: number): void;
  setDeployAlpha(alpha: number): void;
  dispose(): void;
}

interface DisposableResource {
  dispose(): void;
}

interface SurfaceWakeProfile {
  r: number;
  g: number;
  b: number;
  altR: number;
  altG: number;
  altB: number;
  altChance: number;
  sizeMin: number;
  sizeMax: number;
  liftMin: number;
  liftMax: number;
  spreadRad: number;
  backSpeedMult: number;
  lifeMin: number;
  lifeMax: number;
  gravity: number;
  drag: number;
  baseAlpha: number;
  glowMix: number;
}

/**
 * Exhaustive surface wake profiles covering all 9 SurfaceMaterialKind values.
 * Bright particles (snow, salt, water) stay below 0.88 luminance to avoid
 * bloom blowout on sunlit surfaces.
 */
const SURFACE_WAKE_PROFILES: Record<SurfaceMaterialKind, SurfaceWakeProfile> = {
  water: {
    r: 0.62,
    g: 0.88,
    b: 0.92,
    altR: 0.36,
    altG: 0.78,
    altB: 0.86,
    altChance: 0.35,
    sizeMin: 0.14,
    sizeMax: 0.40,
    liftMin: 1.0,
    liftMax: 2.6,
    spreadRad: 0.55,
    backSpeedMult: 0.38,
    lifeMin: 0.32,
    lifeMax: 0.68,
    gravity: 3.6,
    drag: 1.8,
    baseAlpha: 0.58,
    glowMix: 0.18,
  },
  snow: {
    r: 0.78,
    g: 0.83,
    b: 0.88,
    altR: 0.66,
    altG: 0.75,
    altB: 0.84,
    altChance: 0.3,
    sizeMin: 0.16,
    sizeMax: 0.44,
    liftMin: 0.65,
    liftMax: 1.85,
    spreadRad: 0.72,
    backSpeedMult: 0.32,
    lifeMin: 0.38,
    lifeMax: 0.82,
    gravity: 1.9,
    drag: 2.2,
    baseAlpha: 0.56,
    glowMix: 0.08,
  },
  ice: {
    r: 0.62,
    g: 0.82,
    b: 0.90,
    altR: 0.42,
    altG: 0.74,
    altB: 0.86,
    altChance: 0.45,
    sizeMin: 0.07,
    sizeMax: 0.21,
    liftMin: 0.8,
    liftMax: 2.2,
    spreadRad: 0.62,
    backSpeedMult: 0.44,
    lifeMin: 0.24,
    lifeMax: 0.54,
    gravity: 2.8,
    drag: 1.5,
    baseAlpha: 0.62,
    glowMix: 0.24,
  },
  sand: {
    r: 0.78,
    g: 0.64,
    b: 0.44,
    altR: 0.68,
    altG: 0.52,
    altB: 0.34,
    altChance: 0.4,
    sizeMin: 0.18,
    sizeMax: 0.48,
    liftMin: 0.45,
    liftMax: 1.45,
    spreadRad: 0.85,
    backSpeedMult: 0.26,
    lifeMin: 0.42,
    lifeMax: 0.92,
    gravity: 1.6,
    drag: 2.5,
    baseAlpha: 0.54,
    glowMix: 0.04,
  },
  obsidian: {
    r: 0.88,
    g: 0.44,
    b: 0.16,
    altR: 0.28,
    altG: 0.24,
    altB: 0.24,
    altChance: 0.48,
    sizeMin: 0.05,
    sizeMax: 0.22,
    liftMin: 0.75,
    liftMax: 2.5,
    spreadRad: 0.78,
    backSpeedMult: 0.34,
    lifeMin: 0.28,
    lifeMax: 0.66,
    gravity: 2.6,
    drag: 1.6,
    baseAlpha: 0.72,
    glowMix: 0.45,
  },
  salt: {
    r: 0.78,
    g: 0.80,
    b: 0.78,
    altR: 0.68,
    altG: 0.74,
    altB: 0.74,
    altChance: 0.35,
    sizeMin: 0.14,
    sizeMax: 0.36,
    liftMin: 0.35,
    liftMax: 1.15,
    spreadRad: 0.68,
    backSpeedMult: 0.30,
    lifeMin: 0.36,
    lifeMax: 0.76,
    gravity: 1.3,
    drag: 2.4,
    baseAlpha: 0.46,
    glowMix: 0.08,
  },
  grass: {
    r: 0.46,
    g: 0.58,
    b: 0.36,
    altR: 0.58,
    altG: 0.66,
    altB: 0.44,
    altChance: 0.35,
    sizeMin: 0.12,
    sizeMax: 0.30,
    liftMin: 0.45,
    liftMax: 1.3,
    spreadRad: 0.82,
    backSpeedMult: 0.24,
    lifeMin: 0.30,
    lifeMax: 0.64,
    gravity: 2.1,
    drag: 2.4,
    baseAlpha: 0.42,
    glowMix: 0.05,
  },
  rock: {
    r: 0.56,
    g: 0.58,
    b: 0.60,
    altR: 0.44,
    altG: 0.46,
    altB: 0.48,
    altChance: 0.45,
    sizeMin: 0.11,
    sizeMax: 0.28,
    liftMin: 0.55,
    liftMax: 1.5,
    spreadRad: 0.74,
    backSpeedMult: 0.28,
    lifeMin: 0.30,
    lifeMax: 0.65,
    gravity: 2.9,
    drag: 2.1,
    baseAlpha: 0.44,
    glowMix: 0.06,
  },
  dock: {
    r: 0.42,
    g: 0.72,
    b: 0.80,
    altR: 0.64,
    altG: 0.66,
    altB: 0.68,
    altChance: 0.5,
    sizeMin: 0.08,
    sizeMax: 0.20,
    liftMin: 0.25,
    liftMax: 0.85,
    spreadRad: 0.9,
    backSpeedMult: 0.20,
    lifeMin: 0.18,
    lifeMax: 0.42,
    gravity: 1.2,
    drag: 2.8,
    baseAlpha: 0.30,
    glowMix: 0.30,
  },
};

const WAKE_COUNT = 128;

// Shared immutable palette constants (zero-GC references during update)
const COL_CYAN = new THREE.Color(0x00cde4);
const COL_AQUA_FOAM = new THREE.Color(0x28e2cc);
const COL_EMERALD = new THREE.Color(0x1fd88a);
const COL_GOLD = new THREE.Color(0xe6ac36);
const COL_AMBER_CHEVRON = new THREE.Color(0xe29a32);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function smooth01(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministic PRNG (Mulberry32) for procedural PBR textures & spray seeds. */
function makeRng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hasCanvasSupport(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function createDeckTopTexture(disposables: DisposableResource[]): THREE.CanvasTexture | null {
  if (!hasCanvasSupport()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rng = makeRng(197907);

  // Dark carbon-titanium base
  ctx.fillStyle = '#1d242d';
  ctx.fillRect(0, 0, 512, 1024);

  // Subtle diagonal twill carbon weave
  ctx.fillStyle = '#252e39';
  const step = 12;
  for (let y = 0; y < 1024; y += step) {
    for (let x = 0; x < 512; x += step) {
      if (((x / step + y / step) & 1) === 0) {
        ctx.fillRect(x, y, step * 0.62, step * 0.52);
      }
    }
  }

  // Fine brushed grain streaks
  for (let i = 0; i < 420; i++) {
    const x = rng() * 512;
    const y = rng() * 1024;
    const h = 18 + rng() * 90;
    const alpha = 0.02 + rng() * 0.04;
    ctx.fillStyle = rng() > 0.5 ? `rgba(180,205,220,${alpha})` : `rgba(8,10,14,${alpha})`;
    ctx.fillRect(x, y, 1 + rng() * 1.4, h);
  }

  // Recessed brushed-alloy center corridor
  const grad = ctx.createLinearGradient(154, 0, 358, 0);
  grad.addColorStop(0.0, '#46515c');
  grad.addColorStop(0.18, '#6f7c89');
  grad.addColorStop(0.5, '#7c8894');
  grad.addColorStop(0.82, '#6d7a87');
  grad.addColorStop(1.0, '#434e59');
  ctx.fillStyle = grad;
  ctx.fillRect(156, 70, 200, 884);

  // Alloy horizontal machining scratches
  for (let i = 0; i < 240; i++) {
    const y = 70 + rng() * 884;
    const alpha = 0.03 + rng() * 0.05;
    ctx.fillStyle = rng() > 0.5 ? `rgba(220,235,244,${alpha})` : `rgba(20,28,36,${alpha})`;
    ctx.fillRect(158, y, 196, 1);
  }

  // Center spine dark titanium groove
  ctx.fillStyle = '#1f2832';
  ctx.fillRect(236, 40, 40, 944);

  // Retro-1979 Ron Cobb pin-stripes flanking center alloy inlay
  ctx.fillStyle = '#d38a2e';
  ctx.fillRect(142, 110, 6, 804);
  ctx.fillRect(364, 110, 6, 804);
  ctx.fillStyle = '#1fa8b8';
  ctx.fillRect(130, 150, 4, 720);
  ctx.fillRect(378, 150, 4, 720);

  // Panel seam lines & aerospace rivets
  ctx.strokeStyle = 'rgba(10,14,18,0.55)';
  ctx.lineWidth = 2;
  for (const seamY of [210, 420, 610, 800]) {
    ctx.beginPath();
    ctx.moveTo(40, seamY);
    ctx.lineTo(472, seamY);
    ctx.stroke();

    ctx.fillStyle = '#4f5d6b';
    for (const rx of [92, 174, 338, 420]) {
      ctx.beginPath();
      ctx.arc(rx, seamY - 10, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Amber-etched directional chevrons on upper deck surface (pointing toward nose = top/UV +Y)
  ctx.strokeStyle = 'rgba(224,154,54,0.75)';
  ctx.lineWidth = 7;
  ctx.lineCap = 'square';
  for (let i = 0; i < 4; i++) {
    const cy = 215 + i * 56;
    ctx.beginPath();
    ctx.moveTo(190, cy + 28);
    ctx.lineTo(256, cy - 4);
    ctx.lineTo(322, cy + 28);
    ctx.stroke();
  }

  // Stenciled Ron Cobb aerospace typography
  ctx.save();
  ctx.fillStyle = 'rgba(218,162,72,0.8)';
  ctx.font = 'bold 22px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('LAMINAR // 79', 256, 760);
  ctx.font = 'bold 16px monospace';
  ctx.fillStyle = 'rgba(220,234,242,0.68)';
  ctx.fillText('COANDA-II  HB-079', 256, 788);
  ctx.fillStyle = 'rgba(220,164,72,0.72)';
  ctx.font = 'bold 15px monospace';
  ctx.fillText('MAG-LEV CARVE UNIT', 256, 152);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

function createDeckRoughnessTexture(disposables: DisposableResource[]): THREE.CanvasTexture | null {
  if (!hasCanvasSupport()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rng = makeRng(79019);
  // Base carbon matte roughness ~0.68 (174/255) — strictly >= 0.42 everywhere!
  ctx.fillStyle = 'rgb(174,174,174)';
  ctx.fillRect(0, 0, 256, 512);

  // Subtle weave roughness variation (0.60 - 0.78)
  for (let y = 0; y < 512; y += 6) {
    for (let x = 0; x < 256; x += 6) {
      const v = Math.round(154 + rng() * 44);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(x, y, 4, 4);
    }
  }

  // Brushed alloy center inlay roughness ~0.46 - 0.56 (118 - 143) -> strictly >= 0.42
  ctx.fillStyle = 'rgb(122,122,122)';
  ctx.fillRect(78, 35, 100, 442);
  for (let i = 0; i < 160; i++) {
    const v = Math.round(114 + rng() * 34); // min 114/255 = 0.447
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(79, 36 + rng() * 440, 98, 2);
  }

  // Grip pad patches extra matte (~0.84)
  ctx.fillStyle = 'rgb(214,214,214)';
  ctx.fillRect(58, 128, 140, 92);
  ctx.fillRect(58, 292, 140, 106);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

function createBrushedAlloyTexture(disposables: DisposableResource[]): THREE.CanvasTexture | null {
  if (!hasCanvasSupport()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rng = makeRng(441979);
  ctx.fillStyle = '#8b97a2';
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y++) {
    const tone = Math.round(126 + (rng() - 0.5) * 32);
    ctx.fillStyle = `rgb(${tone},${tone + 5},${tone + 10})`;
    ctx.fillRect(0, y, 256, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

/**
 * Generates the swept hoverboard deck planform in Shape XY space.
 * After `rotateX(-PI/2)`, shape `+Y` points forward (`-Z`), `-Y` aft (`+Z`).
 */
function buildDeckOutlinePoints(): Array<[number, number]> {
  // Ordered CCW starting from right-side nose splitter tip
  return [
    // Right nose splitter fork outer tip
    [0.145, 1.22],
    [0.255, 1.06],
    [0.315, 0.80],
    // Forward shoulder flare
    [0.320, 0.54],
    // Sculpted athletic waist (subtle concave carve profile)
    [0.278, 0.22],
    [0.268, -0.06],
    [0.285, -0.34],
    // Rear haunch flare around aft repulsor ring
    [0.338, -0.62],
    [0.312, -0.88],
    [0.215, -1.04],
    // Notched tail housing for rear vectored boost nozzle
    [0.132, -1.02],
    [0.095, -0.94],
    [-0.095, -0.94],
    [-0.132, -1.02],
    [-0.215, -1.04],
    [-0.312, -0.88],
    [-0.338, -0.62],
    [-0.285, -0.34],
    [-0.268, -0.06],
    [-0.278, 0.22],
    [-0.320, 0.54],
    [-0.315, 0.80],
    [-0.255, 1.06],
    [-0.145, 1.22],
    // Central notched bow intake splitter slot
    [-0.075, 1.08],
    [0.0, 1.03],
    [0.075, 1.08],
  ];
}

function buildShapeFromPoints(points: Array<[number, number]>, scaleX = 1, scaleY = 1): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0] * scaleX, points[0][1] * scaleY);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0] * scaleX, points[i][1] * scaleY);
  }
  shape.closePath();
  return shape;
}

/**
 * Custom GLSL shader for the twin underside Coandă magnetic core discs.
 * GLSL ES 1.00 safe, zero dead uniforms, output RGB capped <= 0.84.
 */
const REPULSOR_CORE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const REPULSOR_CORE_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uPower;
  uniform vec3 uColor;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float angle = atan(p.y, p.x);
    float ringWave = 0.5 + 0.5 * sin(r * 22.0 - uTime * 9.5);
    float spin = 0.5 + 0.5 * sin(angle * 6.0 + uTime * 5.0 - r * 4.5);
    float core = 1.0 - smoothstep(0.0, 0.42, r);
    float outerRim = smoothstep(0.55, 0.92, r) * (1.0 - smoothstep(0.92, 1.0, r));

    float energy = (core * 0.65 + ringWave * 0.28 + outerRim * 0.55 + spin * 0.14) * uPower;
    float alpha = clamp((1.0 - smoothstep(0.75, 1.0, r)) * (0.35 + energy * 0.65), 0.0, 0.92);
    vec3 col = clamp(uColor * (0.48 + energy * 0.42) + vec3(0.10, 0.12, 0.14) * core * uPower, vec3(0.0), vec3(0.84));
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Custom GLSL shader for the downward surface-hugging ground-glow projection halo.
 * Renders dual Coandă elliptical pools + concentric water ripple rings over water.
 * Strictly capped <= 0.78 so bright snow/sand never blooms white.
 */
const GROUND_HALO_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const GROUND_HALO_FRAG = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uAlpha;
  uniform float uWaterBlend;
  uniform float uBoost;
  uniform vec3 uColor;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    // Map elliptical board footprint: fore/aft repulsors spaced along Y (maps to local Z)
    vec2 fore = vec2(p.x * 1.65, (p.y - 0.34) * 1.55);
    vec2 aft = vec2(p.x * 1.55, (p.y + 0.30) * 1.48);
    float dFore = length(fore);
    float dAft = length(aft);
    float dBoard = length(vec2(p.x * 1.45, p.y * 0.92));

    float poolFore = exp(-dFore * dFore * 3.8);
    float poolAft = exp(-dAft * dAft * 3.5);
    float ringFore = smoothstep(0.32, 0.56, dFore) * (1.0 - smoothstep(0.56, 0.76, dFore));
    float ringAft = smoothstep(0.34, 0.58, dAft) * (1.0 - smoothstep(0.58, 0.78, dAft));

    // Expanding acoustic depression ripples when hovering across water
    float ripplePhase = fract(dBoard * 1.35 - uTime * 1.4);
    float rippleMask = (1.0 - smoothstep(0.2, 1.0, dBoard)) * uWaterBlend;
    float ripples = smoothstep(0.0, 0.14, ripplePhase) * (1.0 - smoothstep(0.14, 0.42, ripplePhase)) * rippleMask * 0.55;

    float mask = clamp((poolFore + poolAft) * 0.48 + (ringFore + ringAft) * (0.28 + uBoost * 0.18) + ripples, 0.0, 1.0);
    float edgeFade = 1.0 - smoothstep(0.76, 1.0, dBoard);
    float alpha = mask * edgeFade * uAlpha;
    if (alpha < 0.006) discard;

    vec3 col = clamp(uColor * (0.62 + 0.22 * (ringFore + ringAft) + uBoost * 0.10), vec3(0.0), vec3(0.78));
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.72));
  }
`;

/**
 * Custom GLSL shader for the rear vectored magnetic boost plasma plume.
 * Diamond shock rings travel down the plume along local +Z (`along = 1.0 - vUv.y`).
 */
const PLUME_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uBoost;

  void main() {
    vUv = uv;
    float along = 1.0 - uv.y;
    vec3 pos = position;
    float wobble = sin(along * 18.0 - uTime * 34.0) * 0.012 * along * (0.4 + uBoost * 0.6);
    pos.x += wobble;
    pos.y += cos(along * 15.0 - uTime * 29.0) * 0.010 * along * (0.4 + uBoost * 0.6);
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PLUME_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform float uBoost;
  uniform vec3 uOuterColor;
  uniform vec3 uCoreColor;

  void main() {
    if (uBoost < 0.01) discard;
    float along = 1.0 - vUv.y;
    float axialFade = smoothstep(0.0, 0.10, along) * (1.0 - smoothstep(0.28, 1.0, along));

    // Mach shock diamonds
    float shockWave = 0.5 + 0.5 * sin(along * 26.0 - uTime * 32.0);
    float diamonds = smoothstep(0.45, 0.96, shockWave) * (1.0 - along * 0.65);

    float ndv = clamp(abs(dot(normalize(vNormalView), normalize(vViewPos))), 0.0001, 1.0);
    float edgeSoft = pow(ndv, 1.15);

    vec3 col = mix(uOuterColor, uCoreColor, clamp(diamonds * 0.72 + (1.0 - along) * 0.35, 0.0, 1.0));
    col = clamp(col, vec3(0.0), vec3(0.86));
    float alpha = clamp(axialFade * edgeSoft * (0.48 + diamonds * 0.42) * uBoost, 0.0, 0.85);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Custom GLSL shader for zero-GC ambient surface-aware wake spray ring particles.
 * Supports smooth per-particle colors (water mist, snow, sand, obsidian embers, frost)
 * with strictly capped RGB <= 0.86 so daylight snow & sparks never whiteout bloom.
 */
const WAKE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  uniform float uPixelRatio;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vAlpha = aAlpha;
    vColor = aColor;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(-mvPos.z, 0.6);
    gl_PointSize = clamp(aSize * uPixelRatio * 290.0 / dist, 1.0, 56.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const WAKE_FRAG = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    if (vAlpha < 0.01) discard;
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(c, c);
    if (r2 > 1.0) discard;
    float r = sqrt(r2);
    float soft = 1.0 - smoothstep(0.15, 1.0, r);
    float puff = soft * soft;
    vec3 col = clamp(vColor, vec3(0.0), vec3(0.86));
    gl_FragColor = vec4(col, clamp(vAlpha * puff, 0.0, 0.78));
  }
`;

/**
 * Custom GLSL shader collapsing all 5 forward-rippling deck chevron pairs into 1 draw call.
 * Uses standard `uv.x` in [0..4]; strictly capped <= 0.82 to prevent bloom blowout.
 */
const CHEVRON_VERT = /* glsl */ `
  varying float vChevronIndex;

  void main() {
    vChevronIndex = uv.x;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CHEVRON_FRAG = /* glsl */ `
  varying float vChevronIndex;
  uniform float uTime;
  uniform float uSpeedEnergy;
  uniform float uBoost;
  uniform float uDeployAlpha;
  uniform vec3 uAmberColor;
  uniform vec3 uGoldColor;

  void main() {
    float wave = 0.5 + 0.5 * sin(uTime * (5.0 + uSpeedEnergy * 9.0) - vChevronIndex * 1.15);
    float intensity = clamp((0.24 + wave * 0.30 + uBoost * 0.22) * uDeployAlpha, 0.0, 0.78);
    vec3 baseCol = mix(uAmberColor, uGoldColor, step(0.20, uBoost));
    vec3 col = clamp(baseCol * (0.35 + intensity * 0.75), vec3(0.0), vec3(0.82));
    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createHoverboardVisual(): HoverboardVisual {
  const disposables: DisposableResource[] = [];
  let disposed = false;

  const track = <T extends DisposableResource>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Root groups:
  //   group -> world position + heading yaw
  //     deckPivot -> pitch + roll + subtle hover bob + deploy transform (holds board + pilotAnchor)
  //     groundGlowPivot -> stays strictly horizontal parallel to ground at y = -hoverHeightM
  const group = new THREE.Group();
  group.name = 'hoverboard_root';

  const deckPivot = new THREE.Group();
  deckPivot.name = 'hoverboard_deck_pivot';
  deckPivot.rotation.order = 'YXZ';
  group.add(deckPivot);

  const groundGlowPivot = new THREE.Group();
  groundGlowPivot.name = 'hoverboard_ground_glow_pivot';
  group.add(groundGlowPivot);

  const pilotAnchor = new THREE.Object3D();
  pilotAnchor.name = 'hoverboard_pilot_anchor';
  // Centered neatly between fore/aft stance pads atop grip deck inlay
  pilotAnchor.position.set(0, 0.072, 0.03);
  deckPivot.add(pilotAnchor);

  // ── Procedural PBR textures ────────────────────────────────────────────────
  const deckTopTex = createDeckTopTexture(disposables);
  const deckRoughTex = createDeckRoughnessTexture(disposables);
  const alloyTex = createBrushedAlloyTexture(disposables);

  // ── Shared disciplined PBR materials (all metal/trim roughness >= 0.42!) ──
  const hullCarbonMat = track(
    new THREE.MeshStandardMaterial({
      color: deckTopTex ? 0xffffff : 0x212934,
      roughness: deckRoughTex ? 1.0 : 0.62,
      metalness: 0.36,
    })
  );
  if (deckTopTex) hullCarbonMat.map = deckTopTex;
  if (deckRoughTex) hullCarbonMat.roughnessMap = deckRoughTex;

  const darkCarbonMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x1e252e,
      roughness: 0.64,
      metalness: 0.28,
    })
  );

  const brushedAlloyMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xb0bac4,
      roughness: 0.44, // strictly >= 0.42
      metalness: 0.78,
    })
  );
  if (alloyTex) brushedAlloyMat.map = alloyTex;

  const titaniumTrimMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x4c5866,
      roughness: 0.48, // strictly >= 0.42
      metalness: 0.72,
    })
  );

  const gripPadMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x191d22,
      roughness: 0.88,
      metalness: 0.08,
    })
  );

  const ceramicHeatMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x262220,
      roughness: 0.76,
      metalness: 0.22,
    })
  );

  const chevronUniforms = {
    uTime: { value: 0 },
    uSpeedEnergy: { value: 0 },
    uBoost: { value: 0 },
    uDeployAlpha: { value: 1 },
    uAmberColor: { value: new THREE.Color(COL_AMBER_CHEVRON) },
    uGoldColor: { value: new THREE.Color(COL_GOLD) },
  };
  const chevronMat = track(
    new THREE.ShaderMaterial({
      uniforms: chevronUniforms,
      vertexShader: CHEVRON_VERT,
      fragmentShader: CHEVRON_FRAG,
    })
  );

  const edgeStripMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x0b161b,
      emissive: 0x00cde4,
      emissiveIntensity: 0.72, // dynamically modulated in [0.0, 0.86]
      roughness: 0.42,
      metalness: 0.15,
    })
  );

  const repulsorRingMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x132028,
      emissive: 0x00cde4,
      emissiveIntensity: 0.68, // dynamically modulated in [0.0, 0.86]
      roughness: 0.42,
      metalness: 0.25,
    })
  );

  // ── 1. Sculpted Swept Carbon-Titanium Beveled Deck ─────────────────────────
  const outlinePts = buildDeckOutlinePoints();
  const deckShape = buildShapeFromPoints(outlinePts, 1.0, 1.0);
  const deckGeo = track(
    new THREE.ExtrudeGeometry(deckShape, {
      depth: 0.044,
      bevelEnabled: true,
      bevelThickness: 0.022,
      bevelSize: 0.024,
      bevelSegments: 4,
      curveSegments: 12,
    })
  );
  // Rotate so shape +Y points forward (-Z), depth +Z becomes +Y
  deckGeo.rotateX(-Math.PI / 2);
  deckGeo.translate(0, -0.022, 0);

  // Remap top UVs cleanly across [-0.36..0.36] x [-1.24..1.08] so canvas texture lines up
  const posAttr = deckGeo.getAttribute('position') as THREE.BufferAttribute;
  const uvAttr = deckGeo.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const px = posAttr.getX(i);
    const pz = posAttr.getZ(i);
    const u = clamp((px + 0.36) / 0.72, 0, 1);
    const v = clamp((-pz + 1.08) / 2.34, 0, 1);
    uvAttr.setXY(i, u, v);
  }
  uvAttr.needsUpdate = true;

  const mainDeckMesh = new THREE.Mesh(deckGeo, hullCarbonMat);
  mainDeckMesh.name = 'hoverboard_main_deck';
  mainDeckMesh.castShadow = true;
  mainDeckMesh.receiveShadow = true;
  deckPivot.add(mainDeckMesh);

  // Two raised tips frame the forward intake. The titanium lip rises out
  // of the deck so a rider can still read its bank in the visor at speed.
  const bow = new THREE.Group();
  bow.position.set(0, 0.012, -0.82);
  bow.rotation.x = 0.285;
  deckPivot.add(bow);
  const splitter = buildShapeFromPoints([
    [-0.142, 0], [0.142, 0], [0.238, 0.13], [0.207, 0.32],
    [0.159, 0.501], [0.112, 0.479], [0.067, 0.293], [0, 0.234],
    [-0.067, 0.293], [-0.112, 0.479], [-0.159, 0.501],
    [-0.207, 0.32], [-0.238, 0.13],
  ]);
  const scoop = track(
    new THREE.ExtrudeGeometry(splitter, {
      depth: 0.033,
      bevelEnabled: true,
      bevelThickness: 0.009,
      bevelSize: 0.009,
      bevelSegments: 2,
    })
  );
  scoop.rotateX(-Math.PI / 2);
  bow.add(new THREE.Mesh(scoop, titaniumTrimMat));
  // Inset wear plates and the two end lights use the existing static batches.
  const guard = track(new THREE.BoxGeometry(0.061, 0.009, 0.29));
  const tip = track(new THREE.BoxGeometry(0.072, 0.013, 0.024));
  const clip = track(new THREE.BoxGeometry(0.065, 0.012, 0.012));
  for (const side of [-1, 1]) {
    const pad = new THREE.Mesh(guard, gripPadMat);
    pad.position.set(side * 0.146, 0.044, -0.305);
    pad.rotation.y = side * 0.048;
    const light = new THREE.Mesh(tip, edgeStripMat);
    light.position.set(side * 0.138, 0.043, -0.462);
    light.rotation.y = -side * 0.28;
    const clamp = new THREE.Mesh(clip, brushedAlloyMat);
    clamp.position.set(side * 0.142, 0.048, -0.378);
    clamp.rotation.y = light.rotation.y;
    bow.add(pad, light, clamp);
  }

  // Upturned rear kick-tail spoiler lip
  const kickTailShape = buildShapeFromPoints([
    [-0.23, 0.0],
    [0.23, 0.0],
    [0.29, -0.18],
    [0.19, -0.31],
    [0.11, -0.22],
    [-0.11, -0.22],
    [-0.19, -0.31],
    [-0.29, -0.18],
  ]);
  const kickTailGeo = track(
    new THREE.ExtrudeGeometry(kickTailShape, {
      depth: 0.028,
      bevelEnabled: true,
      bevelThickness: 0.012,
      bevelSize: 0.012,
      bevelSegments: 2,
    })
  );
  kickTailGeo.rotateX(-Math.PI / 2);
  const kickTailMesh = new THREE.Mesh(kickTailGeo, darkCarbonMat);
  kickTailMesh.position.set(0, 0.022, 0.72);
  kickTailMesh.rotation.x = -0.20; // rear kick-tail rises upward toward +Z
  deckPivot.add(kickTailMesh);

  // Twin side stabilizer winglet bevel bars flanking rear kick-tail
  const tailWingGeo = track(new THREE.BoxGeometry(0.036, 0.068, 0.42));
  const tailWingL = new THREE.Mesh(tailWingGeo, brushedAlloyMat);
  tailWingL.position.set(-0.31, 0.056, 0.72);
  tailWingL.rotation.set(0.14, -0.16, 0.34);
  const tailWingR = new THREE.Mesh(tailWingGeo, brushedAlloyMat);
  tailWingR.position.set(0.31, 0.056, 0.72);
  tailWingR.rotation.set(0.14, 0.16, -0.34);
  deckPivot.add(tailWingL, tailWingR);

  // ── 2. Brushed-Alloy Recessed Grip Deck Inlay & Center Spine ───────────────
  const inlayShape = buildShapeFromPoints(outlinePts, 0.72, 0.78);
  const inlayGeo = track(
    new THREE.ExtrudeGeometry(inlayShape, {
      depth: 0.010,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.005,
      bevelSegments: 1,
    })
  );
  inlayGeo.rotateX(-Math.PI / 2);
  const inlayMesh = new THREE.Mesh(inlayGeo, brushedAlloyMat);
  inlayMesh.position.set(0, 0.044, -0.02);
  deckPivot.add(inlayMesh);

  // Raised center structural spine running bow-to-stern
  const spineShape = buildShapeFromPoints([
    [-0.036, 0.90],
    [0.036, 0.90],
    [0.046, 0.45],
    [0.040, -0.45],
    [0.052, -0.82],
    [-0.052, -0.82],
    [-0.040, -0.45],
    [-0.046, 0.45],
  ]);
  const spineGeo = track(
    new THREE.ExtrudeGeometry(spineShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelThickness: 0.005,
      bevelSize: 0.005,
      bevelSegments: 2,
    })
  );
  spineGeo.rotateX(-Math.PI / 2);
  const spineMesh = new THREE.Mesh(spineGeo, titaniumTrimMat);
  spineMesh.position.set(0, 0.050, 0);
  deckPivot.add(spineMesh);

  // Front & rear knurled boot-placement grip pads
  const padGeo = track(new THREE.BoxGeometry(0.36, 0.010, 0.30));
  const frontPad = new THREE.Mesh(padGeo, gripPadMat);
  frontPad.position.set(0, 0.058, -0.34);
  const rearPad = new THREE.Mesh(padGeo, gripPadMat);
  rearPad.position.set(0, 0.058, 0.38);
  deckPivot.add(frontPad, rearPad);

  // Subtle amber-etched raised deck chevrons along spine (1 draw call, shader-driven forward ripple)
  const chevronGroup = new THREE.Group();
  const chevronArmGeoBase = new THREE.BoxGeometry(0.088, 0.006, 0.018);
  const chevronZList = [0.64, 0.14, -0.02, -0.58, -0.74];
  for (let i = 0; i < chevronZList.length; i++) {
    const cz = chevronZList[i];
    const chevArmGeo = chevronArmGeoBase.clone();
    const chevUv = chevArmGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let v = 0; v < chevUv.count; v++) {
      chevUv.setX(v, i);
    }
    chevUv.needsUpdate = true;
    const armL = new THREE.Mesh(chevArmGeo, chevronMat);
    armL.position.set(-0.032, 0.068, cz + 0.014);
    armL.rotation.y = 0.56;
    const armR = new THREE.Mesh(chevArmGeo, chevronMat);
    armR.position.set(0.032, 0.068, cz + 0.014);
    armR.rotation.y = -0.56;
    chevronGroup.add(armL, armR);
  }
  chevronArmGeoBase.dispose();
  // Merge all 10 chevron meshes right away so they become 1 draw call (disposing per-index source clones).
  batchStaticSubtree(chevronGroup, { disposableGeometries: disposables });
  deckPivot.add(chevronGroup);

  // Side utility grab handles (classic Ron Cobb aerospace touch)
  const grabBarGeo = track(new THREE.CylinderGeometry(0.011, 0.011, 0.34, 8));
  grabBarGeo.rotateX(Math.PI / 2);
  const grabStandGeo = track(new THREE.BoxGeometry(0.032, 0.014, 0.032));
  for (const side of [-1, 1] as const) {
    const bar = new THREE.Mesh(grabBarGeo, brushedAlloyMat);
    bar.position.set(side * 0.295, 0.038, 0.02);
    deckPivot.add(bar);
    for (const sz of [-0.14, 0.18]) {
      const stand = new THREE.Mesh(grabStandGeo, titaniumTrimMat);
      stand.position.set(side * 0.278, 0.038, sz);
      deckPivot.add(stand);
    }
  }

  // ── 3. Twin Angled Nose Splitter Fins (unfold smoothly on deploy) ──────────
  const finShape = buildShapeFromPoints([
    [0.0, 0.10],
    [0.14, 0.02],
    [0.24, -0.22],
    [0.11, -0.34],
    [0.0, -0.22],
  ]);
  const finGeo = track(
    new THREE.ExtrudeGeometry(finShape, {
      depth: 0.018,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.006,
      bevelSegments: 2,
    })
  );
  finGeo.rotateX(-Math.PI / 2);

  const finGeoL = track(
    new THREE.ExtrudeGeometry(
      buildShapeFromPoints([
        [0.0, 0.10],
        [0.0, -0.22],
        [-0.11, -0.34],
        [-0.24, -0.22],
        [-0.14, 0.02],
      ]),
      {
        depth: 0.018,
        bevelEnabled: true,
        bevelThickness: 0.006,
        bevelSize: 0.006,
        bevelSegments: 2,
      }
    )
  );
  finGeoL.rotateX(-Math.PI / 2);

  const noseFinLeftPivot = new THREE.Group();
  noseFinLeftPivot.position.set(-0.185, 0.016, -0.98);
  const noseFinL = new THREE.Mesh(finGeoL, brushedAlloyMat);
  noseFinL.rotation.z = 0.24;
  noseFinLeftPivot.add(noseFinL);
  deckPivot.add(noseFinLeftPivot);

  const noseFinRightPivot = new THREE.Group();
  noseFinRightPivot.position.set(0.185, 0.016, -0.98);
  const noseFinR = new THREE.Mesh(finGeo, brushedAlloyMat);
  noseFinR.rotation.z = -0.24;
  noseFinRightPivot.add(noseFinR);
  deckPivot.add(noseFinRightPivot);

  // Small leading-edge bumper pips on nose splitters
  const pipGeo = track(new THREE.SphereGeometry(0.018, 10, 8));
  const pipL = new THREE.Mesh(pipGeo, edgeStripMat);
  pipL.position.set(-0.125, -0.02, -0.18);
  pipL.scale.set(0.8, 0.65, 2.2);
  noseFinLeftPivot.add(pipL);
  const pipR = new THREE.Mesh(pipGeo, edgeStripMat);
  pipR.position.set(0.125, -0.02, -0.18);
  pipR.scale.set(0.8, 0.65, 2.2);
  noseFinRightPivot.add(pipR);

  // ── 4. Full-Perimeter Kinetic Edge-Carve Light Strips ──────────────────────
  const edgeCurvePts: THREE.Vector3[] = [];
  for (let i = 0; i < outlinePts.length; i++) {
    const [sx, sy] = outlinePts[i];
    // Scale slightly outside bevel crest to guarantee zero z-fighting
    edgeCurvePts.push(new THREE.Vector3(sx * 1.072, 0.008, -sy * 1.022));
  }
  const edgeCurve = new THREE.CatmullRomCurve3(edgeCurvePts, true, 'centripetal', 0.25);
  const perimeterTubeGeo = track(new THREE.TubeGeometry(edgeCurve, 108, 0.014, 8, true));
  const perimeterStripMesh = new THREE.Mesh(perimeterTubeGeo, edgeStripMat);
  perimeterStripMesh.name = 'hoverboard_perimeter_strip';
  deckPivot.add(perimeterStripMesh);

  // Underside secondary kinetic carve rail strips visible from low chase angles
  const underRailCurveL = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.26, -0.036, -0.82),
    new THREE.Vector3(-0.24, -0.038, -0.12),
    new THREE.Vector3(-0.29, -0.036, 0.68),
  ]);
  const underRailCurveR = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.26, -0.036, -0.82),
    new THREE.Vector3(0.24, -0.038, -0.12),
    new THREE.Vector3(0.29, -0.036, 0.68),
  ]);
  const underRailGeoL = track(new THREE.TubeGeometry(underRailCurveL, 28, 0.010, 6, false));
  const underRailGeoR = track(new THREE.TubeGeometry(underRailCurveR, 28, 0.010, 6, false));
  deckPivot.add(new THREE.Mesh(underRailGeoL, edgeStripMat));
  deckPivot.add(new THREE.Mesh(underRailGeoR, edgeStripMat));

  // ── 5. Twin Underside Coandă Repulsor Hover Rings & Magnetic Core Discs ────
  const shroudGeo = track(new THREE.TorusGeometry(0.215, 0.032, 12, 32));
  shroudGeo.rotateX(Math.PI / 2);

  const glowRingGeo = track(new THREE.TorusGeometry(0.188, 0.016, 10, 32));
  glowRingGeo.rotateX(Math.PI / 2);

  const statorVaneGeo = track(new THREE.BoxGeometry(0.32, 0.012, 0.022));

  const coreDiscGeo = track(new THREE.CircleGeometry(0.175, 28));
  coreDiscGeo.rotateX(Math.PI / 2); // face downward (-Y)

  const repulsorUniforms = {
    uTime: { value: 0 },
    uPower: { value: 0.75 },
    uColor: { value: new THREE.Color(0x00cde4) },
  };
  const repulsorCoreMat = track(
    new THREE.ShaderMaterial({
      uniforms: repulsorUniforms,
      vertexShader: REPULSOR_CORE_VERT,
      fragmentShader: REPULSOR_CORE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  const repulsorPodsStaticGroup = new THREE.Group();
  repulsorPodsStaticGroup.name = 'hoverboard_repulsor_pods_static';
  deckPivot.add(repulsorPodsStaticGroup);

  const repulsorPodGroupFore = new THREE.Group();
  const repulsorPodGroupAft = new THREE.Group();
  const repulsorRotors: THREE.Group[] = [];

  const podSpecs: Array<{ group: THREE.Group; z: number; scale: number }> = [
    { group: repulsorPodGroupFore, z: -0.58, scale: 0.94 },
    { group: repulsorPodGroupAft, z: 0.44, scale: 1.06 },
  ];

  for (const spec of podSpecs) {
    spec.group.position.set(0, -0.056, spec.z);
    spec.group.scale.setScalar(spec.scale);

    const staticPod = new THREE.Group();
    staticPod.position.set(0, 0, spec.z);
    staticPod.scale.setScalar(spec.scale);

    const shroud = new THREE.Mesh(shroudGeo, brushedAlloyMat);
    staticPod.add(shroud);

    const glowRing = new THREE.Mesh(glowRingGeo, repulsorRingMat);
    glowRing.position.y = -0.020;
    staticPod.add(glowRing);

    const coreDisc = new THREE.Mesh(coreDiscGeo, repulsorCoreMat);
    coreDisc.position.y = -0.016;
    coreDisc.renderOrder = 3;
    staticPod.add(coreDisc);

    repulsorPodsStaticGroup.add(staticPod);

    const rotor = new THREE.Group();
    rotor.position.y = -0.004;
    for (let v = 0; v < 3; v++) {
      const vane = new THREE.Mesh(statorVaneGeo, titaniumTrimMat);
      vane.rotation.y = (v * Math.PI) / 3;
      vane.rotation.x = 0.22;
      rotor.add(vane);
    }
    spec.group.add(rotor);
    repulsorRotors.push(rotor);

    deckPivot.add(spec.group);
  }

  // Lower keel spine conduit connecting fore and aft repulsor pods
  const keelGeo = track(new THREE.BoxGeometry(0.11, 0.036, 0.72));
  const keelMesh = new THREE.Mesh(keelGeo, darkCarbonMat);
  keelMesh.position.set(0, -0.044, -0.07);
  deckPivot.add(keelMesh);

  // ── 6. Rear Vectored Magnetic Boost Nozzle & Animated Plasma Plume ─────────
  const nozzleGimbal = new THREE.Group();
  nozzleGimbal.name = 'hoverboard_boost_nozzle';
  nozzleGimbal.position.set(0, -0.002, 0.96);
  deckPivot.add(nozzleGimbal);

  const nozzleProfile = [
    new THREE.Vector2(0.105, 0.12),
    new THREE.Vector2(0.132, 0.02),
    new THREE.Vector2(0.138, -0.08),
    new THREE.Vector2(0.116, -0.17),
  ];
  const nozzleShellGeo = track(new THREE.LatheGeometry(nozzleProfile, 24));
  // Lathe Y-axis -> +Z tail axis under rotateX(-PI/2) (so -0.17 becomes +0.17 aft!)
  nozzleShellGeo.rotateX(-Math.PI / 2);
  const nozzleShell = new THREE.Mesh(nozzleShellGeo, brushedAlloyMat);
  nozzleGimbal.add(nozzleShell);

  const nozzleLinerGeo = track(new THREE.CylinderGeometry(0.095, 0.112, 0.22, 20, 1, true));
  nozzleLinerGeo.rotateX(-Math.PI / 2);
  const nozzleLiner = new THREE.Mesh(nozzleLinerGeo, ceramicHeatMat);
  nozzleLiner.position.z = 0.05;
  nozzleGimbal.add(nozzleLiner);

  const nozzleRimGeo = track(new THREE.TorusGeometry(0.114, 0.013, 8, 24));
  const nozzleRim = new THREE.Mesh(nozzleRimGeo, repulsorRingMat);
  nozzleRim.position.z = 0.168;
  nozzleGimbal.add(nozzleRim);

  // 4 petaled thrust-vectoring vanes
  const petalGeo = track(new THREE.BoxGeometry(0.072, 0.012, 0.096));
  for (let p = 0; p < 4; p++) {
    const a = (p * Math.PI) / 2 + Math.PI / 4;
    const petal = new THREE.Mesh(petalGeo, titaniumTrimMat);
    petal.position.set(Math.cos(a) * 0.118, Math.sin(a) * 0.118, 0.14);
    petal.rotation.z = a + Math.PI / 2;
    nozzleGimbal.add(petal);
  }

  // Outer & core plasma plume cones shooting straight aft (+Z)
  const outerPlumeGeo = track(new THREE.CylinderGeometry(0.104, 0.016, 1.0, 20, 8, true));
  outerPlumeGeo.translate(0, -0.5, 0);
  outerPlumeGeo.rotateX(-Math.PI / 2);

  const corePlumeGeo = track(new THREE.CylinderGeometry(0.058, 0.008, 0.72, 16, 4, true));
  corePlumeGeo.translate(0, -0.36, 0);
  corePlumeGeo.rotateX(-Math.PI / 2);

  const plumeUniforms = {
    uTime: { value: 0 },
    uBoost: { value: 0 },
    uOuterColor: { value: new THREE.Color(0x00cde4) },
    uCoreColor: { value: new THREE.Color(0xe6ac36) },
  };
  const plumeMat = track(
    new THREE.ShaderMaterial({
      uniforms: plumeUniforms,
      vertexShader: PLUME_VERT,
      fragmentShader: PLUME_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  );

  const outerPlumeMesh = new THREE.Mesh(outerPlumeGeo, plumeMat);
  outerPlumeMesh.position.z = 0.14;
  outerPlumeMesh.renderOrder = 3;
  outerPlumeMesh.visible = false;
  nozzleGimbal.add(outerPlumeMesh);

  const corePlumeMesh = new THREE.Mesh(corePlumeGeo, plumeMat);
  corePlumeMesh.position.z = 0.14;
  corePlumeMesh.renderOrder = 3;
  corePlumeMesh.visible = false;
  nozzleGimbal.add(corePlumeMesh);

  // ── 7. Downward Ground-Glow Projection Halo (flat on surface below board!) ─
  const haloGeo = track(new THREE.PlaneGeometry(2.15, 3.35));
  haloGeo.rotateX(-Math.PI / 2); // face upward (+Y) parallel to ground

  const haloUniforms = {
    uTime: { value: 0 },
    uAlpha: { value: 0.45 },
    uWaterBlend: { value: 0 },
    uBoost: { value: 0 },
    uColor: { value: new THREE.Color(0x00cde4) },
  };
  const haloMat = track(
    new THREE.ShaderMaterial({
      uniforms: haloUniforms,
      vertexShader: GROUND_HALO_VERT,
      fragmentShader: GROUND_HALO_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const groundHaloMesh = new THREE.Mesh(haloGeo, haloMat);
  groundHaloMesh.name = 'hoverboard_ground_halo';
  groundHaloMesh.renderOrder = 2;
  groundGlowPivot.add(groundHaloMesh);

  // ── 8. Surface-Aware Ambient Wake Spray Ring (Zero-GC Pre-Allocated Pool) ──
  const wakePositions = new Float32Array(WAKE_COUNT * 3);
  const wakeColors = new Float32Array(WAKE_COUNT * 3);
  const wakeSizes = new Float32Array(WAKE_COUNT);
  const wakeAlphas = new Float32Array(WAKE_COUNT);

  const wakeVelX = new Float32Array(WAKE_COUNT);
  const wakeVelY = new Float32Array(WAKE_COUNT);
  const wakeVelZ = new Float32Array(WAKE_COUNT);
  const wakeAge = new Float32Array(WAKE_COUNT);
  const wakeMaxAge = new Float32Array(WAKE_COUNT);
  const wakeBaseSize = new Float32Array(WAKE_COUNT);
  const wakeBaseAlpha = new Float32Array(WAKE_COUNT);
  const wakeGravity = new Float32Array(WAKE_COUNT);
  const wakeDrag = new Float32Array(WAKE_COUNT);

  const sprayRng = makeRng(791979);
  for (let i = 0; i < WAKE_COUNT; i++) {
    wakeAge[i] = sprayRng() * 0.6;
    wakeMaxAge[i] = 0.5;
    wakeAlphas[i] = 0;
  }

  const wakeGeo = track(new THREE.BufferGeometry());
  const wakePosAttr = new THREE.BufferAttribute(wakePositions, 3);
  wakePosAttr.setUsage(THREE.DynamicDrawUsage);
  const wakeColAttr = new THREE.BufferAttribute(wakeColors, 3);
  wakeColAttr.setUsage(THREE.DynamicDrawUsage);
  const wakeSizeAttr = new THREE.BufferAttribute(wakeSizes, 1);
  wakeSizeAttr.setUsage(THREE.DynamicDrawUsage);
  const wakeAlphaAttr = new THREE.BufferAttribute(wakeAlphas, 1);
  wakeAlphaAttr.setUsage(THREE.DynamicDrawUsage);

  wakeGeo.setAttribute('position', wakePosAttr);
  wakeGeo.setAttribute('aColor', wakeColAttr);
  wakeGeo.setAttribute('aSize', wakeSizeAttr);
  wakeGeo.setAttribute('aAlpha', wakeAlphaAttr);

  const wakeUniforms = {
    uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
  };
  const wakeMat = track(
    new THREE.ShaderMaterial({
      uniforms: wakeUniforms,
      vertexShader: WAKE_VERT,
      fragmentShader: WAKE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    })
  );
  const wakePoints = new THREE.Points(wakeGeo, wakeMat);
  wakePoints.name = 'hoverboard_wake_spray';
  wakePoints.renderOrder = 4;
  wakePoints.frustumCulled = false;
  groundGlowPivot.add(wakePoints);

  // ── Pre-allocated zero-GC scratch state ────────────────────────────────────
  let deployAlpha = 1.0;
  let spawnCursor = 0;
  let spawnAccum = 0;
  let rotorAngle = 0;
  const currentEdgeColor = new THREE.Color().copy(COL_CYAN);
  const targetEdgeColor = new THREE.Color().copy(COL_CYAN);
  const tmpColor = new THREE.Color();

  function spawnWakeParticle(
    profile: SurfaceWakeProfile,
    speed: number,
    carve: number,
    boost: number,
    edgeCol: THREE.Color
  ): void {
    const i = spawnCursor;
    spawnCursor = (spawnCursor + 1) % WAKE_COUNT;

    const i3 = i * 3;
    const angle = sprayRng() * Math.PI * 2;
    const isRoosterTail = speed > 4.0 && sprayRng() < clamp(speed / 28.0, 0.25, 0.78);

    if (isRoosterTail) {
      // Swept rooster-tail arc behind tail (+Z) kicking sideways opposite carve direction
      const lateralOffset = (sprayRng() - 0.5) * 0.62;
      wakePositions[i3] = lateralOffset;
      wakePositions[i3 + 1] = 0.04 + sprayRng() * 0.08;
      wakePositions[i3 + 2] = 0.78 + sprayRng() * 0.34;

      const backVel = clamp(speed * profile.backSpeedMult, 1.4, 9.5) * (0.75 + sprayRng() * 0.5);
      const sideKick = -carve * 2.8 + (sprayRng() - 0.5) * Math.tan(profile.spreadRad) * 2.4;
      wakeVelX[i] = sideKick;
      wakeVelY[i] =
        profile.liftMin + sprayRng() * (profile.liftMax - profile.liftMin) * (0.75 + boost * 0.45);
      wakeVelZ[i] = backVel;
    } else {
      // Repulsor ring cushion radial spray encircling both hover rings
      const centerZ = sprayRng() > 0.5 ? -0.52 : 0.42;
      const rad = 0.32 + sprayRng() * 0.22;
      wakePositions[i3] = Math.cos(angle) * rad;
      wakePositions[i3 + 1] = 0.02 + sprayRng() * 0.05;
      wakePositions[i3 + 2] = centerZ + Math.sin(angle) * rad;

      const radialSpeed = 1.1 + sprayRng() * 1.9 + boost * 1.2;
      wakeVelX[i] = Math.cos(angle) * radialSpeed;
      wakeVelY[i] = 0.35 + sprayRng() * (profile.liftMax * 0.55);
      wakeVelZ[i] = Math.sin(angle) * radialSpeed + clamp(speed * 0.14, 0, 3.2);
    }

    const useAlt = sprayRng() < profile.altChance;
    let pr = useAlt ? profile.altR : profile.r;
    let pg = useAlt ? profile.altG : profile.g;
    let pb = useAlt ? profile.altB : profile.b;
    const gm = profile.glowMix;
    pr = pr * (1 - gm) + edgeCol.r * gm;
    pg = pg * (1 - gm) + edgeCol.g * gm;
    pb = pb * (1 - gm) + edgeCol.b * gm;

    wakeColors[i3] = clamp(pr, 0, 0.86);
    wakeColors[i3 + 1] = clamp(pg, 0, 0.86);
    wakeColors[i3 + 2] = clamp(pb, 0, 0.86);

    wakeAge[i] = 0;
    wakeMaxAge[i] = profile.lifeMin + sprayRng() * (profile.lifeMax - profile.lifeMin);
    wakeBaseSize[i] = profile.sizeMin + sprayRng() * (profile.sizeMax - profile.sizeMin);
    wakeBaseAlpha[i] = profile.baseAlpha * (0.75 + sprayRng() * 0.25);
    wakeGravity[i] = profile.gravity;
    wakeDrag[i] = profile.drag;
  }

  function applyDeployAlpha(alpha: number): void {
    const a = clamp(finite(alpha, 1), 0, 1);
    deployAlpha = a;
    group.visible = a > 0.008;

    const ease = smooth01(0, 1, a);
    const sx = 0.38 + 0.62 * ease;
    const sy = 0.45 + 0.55 * ease;
    const sz = 0.34 + 0.66 * ease;
    deckPivot.scale.set(sx, sy, sz);

    // Nose splitter fins unfold outward from tucked stow angle
    const finSplay = (1 - ease) * 0.48;
    noseFinLeftPivot.rotation.y = finSplay;
    noseFinRightPivot.rotation.y = -finSplay;

    // Repulsor hover pods drop slightly down into deployed stance
    const podDrop = -0.022 - 0.034 * ease;
    repulsorPodsStaticGroup.position.y = podDrop;
    repulsorPodGroupFore.position.y = podDrop;
    repulsorPodGroupAft.position.y = podDrop;

    groundGlowPivot.visible = a > 0.04;
  }

  function update(state: HoverboardState, dt: number, simTime: number): void {
    if (disposed) return;

    const safeDt = clamp(finite(dt, 0.016), 0, 0.1);
    const safeTime = finite(simTime, 0);

    // World position & yaw heading on root group
    group.position.set(finite(state.pos.x), finite(state.pos.y), finite(state.pos.z));
    group.rotation.set(0, finite(state.yaw), 0);

    if (deployAlpha <= 0.008) {
      group.visible = false;
      return;
    }
    group.visible = true;

    const vx = finite(state.vel.x);
    const vy = finite(state.vel.y);
    const vz = finite(state.vel.z);
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const hoverH = clamp(finite(state.hoverHeightM, 0.6), 0.08, 12.0);
    const carve = clamp(finite(state.carveAngle), -1.5, 1.5);
    const carveMag = clamp(Math.abs(carve), 0, 1);
    const charge = clamp(finite(state.charge), 0, 1);
    const boost = clamp(finite(state.boostLevel), 0, 1);
    const shoreBlend = clamp(finite(state.shoreBlend, state.isOverWater ? 1 : 0), 0, 1);
    const waterActive = state.isOverWater ? Math.max(shoreBlend, 0.72) : shoreBlend;
    const trickActive = clamp(finite(state.trickTimer), 0, 1);
    const sprayInt = clamp(finite(state.sprayIntensity, 0.45), 0, 1.5);

    // Subtle organic magnetic suspension hover-bob when near surface
    const bobWeight = (1 - smooth01(1.4, 4.0, hoverH)) * deployAlpha;
    const bobY = Math.sin(safeTime * 4.4) * 0.018 * bobWeight;
    const bobPitch = Math.sin(safeTime * 2.9 + 0.6) * 0.012 * bobWeight;
    const bobRoll = Math.cos(safeTime * 3.4) * 0.014 * bobWeight;

    deckPivot.position.y = bobY;
    deckPivot.rotation.set(
      finite(state.pitch) + bobPitch,
      0,
      finite(state.roll) + bobRoll + clamp(carve * 0.10, -0.14, 0.14)
    );

    // ── Kinetic edge-carve color blending (cyan -> aqua-foam -> emerald -> gold)
    targetEdgeColor.copy(COL_CYAN);
    if (waterActive > 0.02) {
      targetEdgeColor.lerp(COL_AQUA_FOAM, waterActive);
    }
    const emeraldMix = clamp(Math.max(charge * 0.9, carveMag * 0.65), 0, 1);
    if (emeraldMix > 0.02) {
      targetEdgeColor.lerp(COL_EMERALD, emeraldMix);
    }
    const goldMix = clamp(Math.max(boost, trickActive > 0.01 ? 0.92 : 0), 0, 1);
    if (goldMix > 0.02) {
      targetEdgeColor.lerp(COL_GOLD, goldMix);
    }

    const colorLerpAlpha = 1 - Math.exp(-safeDt * 8.5);
    currentEdgeColor.lerp(targetEdgeColor, colorLerpAlpha);

    const speedEnergy = clamp(speed / 36.0, 0, 1);
    const pulse = 0.5 + 0.5 * Math.sin(safeTime * (4.0 + speedEnergy * 6.0));
    const clampedEmissive = clamp(
      (0.38 + speedEnergy * 0.24 + carveMag * 0.10 + boost * 0.14 + pulse * 0.05) * deployAlpha,
      0,
      0.86 // strictly <= 0.88 bloom cap!
    );

    edgeStripMat.emissive.copy(currentEdgeColor);
    edgeStripMat.emissiveIntensity = clampedEmissive;

    repulsorRingMat.emissive.copy(currentEdgeColor);
    repulsorRingMat.emissiveIntensity = clamp(
      (0.42 + (state.grounded ? 0.20 : 0.08) + boost * 0.20) * deployAlpha,
      0,
      0.86
    );

    // Amber-etched center spine chevrons ripple forward dynamically toward nose (single draw call)
    chevronUniforms.uTime.value = safeTime;
    chevronUniforms.uSpeedEnergy.value = speedEnergy;
    chevronUniforms.uBoost.value = boost;
    chevronUniforms.uDeployAlpha.value = deployAlpha;

    // ── Coandă repulsor rotors & magnetic core shaders ───────────────────────
    rotorAngle += safeDt * (5.5 + speedEnergy * 9.0 + boost * 8.0);
    repulsorRotors[0].rotation.y = rotorAngle;
    repulsorRotors[1].rotation.y = -rotorAngle * 1.08;

    repulsorUniforms.uTime.value = safeTime;
    repulsorUniforms.uPower.value = clamp(
      (0.55 + speedEnergy * 0.24 + boost * 0.30) * deployAlpha,
      0,
      1.0
    );
    repulsorUniforms.uColor.value.copy(currentEdgeColor);

    // ── Rear vectored boost nozzle gimbal & plasma plume ─────────────────────
    nozzleGimbal.rotation.y = clamp(-carve * 0.28, -0.34, 0.34);
    nozzleGimbal.rotation.x = clamp(finite(state.pitch) * -0.25 + boost * 0.04, -0.22, 0.22);

    const effectivePlume = clamp(Math.max(boost, speedEnergy * 0.18) * deployAlpha, 0, 1);
    const plumeVisible = effectivePlume > 0.02;
    outerPlumeMesh.visible = plumeVisible;
    corePlumeMesh.visible = plumeVisible;
    if (plumeVisible) {
      const flutter = 0.94 + 0.08 * Math.sin(safeTime * 42.0);
      const lenScale = (0.32 + effectivePlume * 1.65) * flutter;
      const radScale = 0.65 + effectivePlume * 0.42;
      outerPlumeMesh.scale.set(radScale, radScale, lenScale);
      corePlumeMesh.scale.set(radScale * 0.85, radScale * 0.85, lenScale * 0.78);

      plumeUniforms.uTime.value = safeTime;
      plumeUniforms.uBoost.value = effectivePlume;
      plumeUniforms.uOuterColor.value.copy(currentEdgeColor);
      tmpColor.copy(COL_GOLD).lerp(currentEdgeColor, 0.28);
      plumeUniforms.uCoreColor.value.copy(tmpColor);
    }

    // ── Downward ground-glow projection halo hugs surface height below board ─
    const clampedGlowDrop = clamp(hoverH, 0.06, 6.0);
    groundGlowPivot.position.set(0, -clampedGlowDrop + 0.03, 0);

    const haloSpread = 1.0 + clamp(hoverH - 0.5, 0, 4.5) * 0.22;
    groundHaloMesh.scale.set(haloSpread, 1, haloSpread);
    const heightAtten = Math.exp(-Math.max(0, hoverH - 0.45) * 0.55);
    haloUniforms.uTime.value = safeTime;
    haloUniforms.uAlpha.value = clamp(
      heightAtten * (0.48 + boost * 0.22 + carveMag * 0.12) * deployAlpha,
      0,
      0.72
    );
    haloUniforms.uWaterBlend.value = waterActive;
    haloUniforms.uBoost.value = boost;
    haloUniforms.uColor.value.copy(currentEdgeColor);

    // ── Surface-aware zero-GC ambient wake spray ring ────────────────────────
    const profile = SURFACE_WAKE_PROFILES[state.surfaceKind] ?? SURFACE_WAKE_PROFILES.rock;
    const nearSurface = hoverH < 2.6 && finite(state.airtimeSec) < 0.35;
    const emitRate =
      nearSurface && deployAlpha > 0.15
        ? (18 + speedEnergy * 68 + boost * 36 + carveMag * 28) *
          clamp(0.42 + sprayInt * 0.75, 0.25, 1.45) *
          heightAtten
        : 0;

    spawnAccum += emitRate * safeDt;
    const maxSpawnsThisTick = 12;
    let spawned = 0;
    while (spawnAccum >= 1 && spawned < maxSpawnsThisTick) {
      spawnAccum -= 1;
      spawned++;
      spawnWakeParticle(profile, speed, carve, boost, currentEdgeColor);
    }

    // Integrate active wake particles in-place (zero allocations)
    for (let i = 0; i < WAKE_COUNT; i++) {
      const nextAge = wakeAge[i] + safeDt;
      const life = wakeMaxAge[i];
      if (nextAge >= life) {
        wakeAge[i] = life;
        wakeAlphas[i] = 0;
        continue;
      }
      wakeAge[i] = nextAge;
      const i3 = i * 3;
      const damp = Math.exp(-wakeDrag[i] * safeDt);
      wakeVelX[i] *= damp;
      wakeVelZ[i] *= damp;
      wakeVelY[i] -= wakeGravity[i] * safeDt;

      wakePositions[i3] += wakeVelX[i] * safeDt;
      wakePositions[i3 + 1] += wakeVelY[i] * safeDt;
      wakePositions[i3 + 2] += wakeVelZ[i] * safeDt;
      if (wakePositions[i3 + 1] < 0.01) {
        wakePositions[i3 + 1] = 0.01;
        wakeVelY[i] *= -0.22;
      }

      const normAge = nextAge / life;
      const fadeIn = smooth01(0.0, 0.14, normAge);
      const fadeOut = 1.0 - smooth01(0.32, 1.0, normAge);
      wakeAlphas[i] = wakeBaseAlpha[i] * fadeIn * fadeOut * deployAlpha;
      wakeSizes[i] = wakeBaseSize[i] * (0.65 + normAge * 1.15);
    }

    wakePosAttr.needsUpdate = true;
    wakeColAttr.needsUpdate = true;
    wakeSizeAttr.needsUpdate = true;
    wakeAlphaAttr.needsUpdate = true;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < disposables.length; i++) {
      disposables[i].dispose();
    }
    disposables.length = 0;
  }

  // Batch static same-material sub-meshes while keeping animated fins, rotors, nozzle, plumes, and wake spray intact.
  batchStaticSubtree(deckPivot, {
    protectedObjects: new Set<THREE.Object3D>([
      pilotAnchor,
      chevronGroup,
      noseFinLeftPivot,
      noseFinRightPivot,
      repulsorPodsStaticGroup,
      repulsorPodGroupFore,
      repulsorPodGroupAft,
      nozzleGimbal,
    ]),
    disposableGeometries: disposables,
  });
  batchStaticSubtree(repulsorPodsStaticGroup, { disposableGeometries: disposables });
  const rotorSharedGeos = new Set<THREE.BufferGeometry>([statorVaneGeo]);
  batchStaticSubtree(repulsorRotors[0], {
    disposableGeometries: disposables,
    sharedCacheGeometries: rotorSharedGeos,
  });
  batchStaticSubtree(repulsorRotors[1], { disposableGeometries: disposables });
  batchStaticSubtree(nozzleGimbal, {
    protectedObjects: new Set<THREE.Object3D>([outerPlumeMesh, corePlumeMesh]),
    disposableGeometries: disposables,
  });

  // Initialize cleanly in fully deployed state
  applyDeployAlpha(1.0);

  return {
    group,
    deckPivot,
    pilotAnchor,
    update,
    setDeployAlpha: applyDeployAlpha,
    dispose,
  };
}
