/**
 * Cohesive Three.js renderer for Item 2 aerodynamic thermodynamics & ground-effect wakes:
 *  1. Dewpoint-driven Wing / LEX Volumetric Vapor Condensation Cones (craft-local, seated
 *     directly over the actual T1/T2/T3 wing/rim planforms and flexing at the exact wing-root
 *     hinges in sync with aeroelastic bending & asymmetric stall separation).
 *  2. World-space Counter-Rotating Ground-Effect Downwash Surface Wakes (Water Spray Rooster-Tails,
 *     Alpine Snow Spindrift, Sahara Sand Billows, Jungle Canopy Mist) rendered in a single
 *     volumetric InstancedMesh draw call so they appear both out the cockpit glass AND in the
 *     live Rear-View Mirror!
 *
 * Strictly zero per-frame heap allocations and zero GLSL ES reserved words.
 */

import * as THREE from 'three';
import { jetValve } from '../cockpit/jetValve';
import { assertNever } from '../sim/craftSpecs';
import { clamp, smoothstep } from '../sim/math';
import type { AircraftState, CraftTierId, SurfaceWakeKind } from '../sim/types';

const MAX_WAKE_PUFFS = 144;
const KINETIC_STREAK_COUNT = 48;
const MAX_RCS_PUFFS = 72;
const RCS_CHANNEL_COUNT = 12;
const RCS_AXIS_Z = new THREE.Vector3(0, 0, 1);

const RCS_PUFF_VERT = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  varying vec3 vColor;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;

  void main() {
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(0.84, 0.96, 1.0);
    #endif
    vLocalPos = position;
    vec4 instPos = instanceMatrix * vec4(position, 1.0);
    vec4 mvPos = modelViewMatrix * instPos;
    vViewPos = -mvPos.xyz;
    vec3 nWorld = mat3(instanceMatrix) * normal;
    vec3 nRaw = normalMatrix * nWorld;
    float nLen = length(nRaw);
    vNormalView = nLen > 1e-4 ? nRaw / nLen : vec3(0.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const RCS_PUFF_FRAG = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;

  void main() {
    if (vAlpha < 0.005) discard;
    vec3 nView = length(vNormalView) > 1e-4 ? normalize(vNormalView) : vec3(0.0, 0.0, 1.0);
    vec3 vDir = length(vViewPos) > 1e-4 ? normalize(vViewPos) : vec3(0.0, 0.0, 1.0);
    float ndotv = clamp(abs(dot(nView, vDir)), 0.0, 1.0);
    float softEdge = pow(max(ndotv, 1e-4), 1.55);
    // Smooth axial taper from sharp nozzle throat (-0.5) into translucent flared N2 fan (+0.5)
    float axialIn = smoothstep(-0.50, -0.34, vLocalPos.z);
    float axialOut = 1.0 - smoothstep(-0.08, 0.50, vLocalPos.z);
    float axialFade = axialIn * axialOut;
    float wisp = 0.84 + 0.16 * sin(vLocalPos.z * 11.0);
    float throatCore =
      smoothstep(-0.48, -0.30, vLocalPos.z) * (1.0 - smoothstep(-0.24, 0.06, vLocalPos.z));
    // Keep RGB strictly below bloom threshold (1.02) and prevent bow-bar blowout
    vec3 baseCol = clamp(vColor * 0.64, 0.0, 0.64);
    vec3 col = clamp(mix(baseCol, vec3(0.70, 0.76, 0.79), throatCore * 0.50), 0.0, 0.74);
    float alpha = clamp(vAlpha * softEdge * axialFade * wisp, 0.0, 0.31);
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Closed tapered cone-ellipsoid mist puff aligned along +Z (`-0.5` narrow throat to `+0.5` soft tail)
 * so `FrontSide` shades every view angle at most once with zero hard polygon rims.
 */
function createRcsPuffGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.5, 12, 8);
  geo.rotateX(Math.PI * 0.5);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = clamp(z + 0.5, 0, 1);
    const taper = (0.14 + 0.86 * Math.pow(Math.max(t, 1e-4), 0.78)) * 0.46;
    pos.setXYZ(i, x * taper, y * taper, z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < norm.count; i++) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-4) {
      norm.setXYZ(i, 0, 0, pos.getZ(i) < 0 ? -1 : 1);
    }
  }
  norm.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

interface RcsPuffSlot {
  inUse: boolean;
  age: number;
  maxAge: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  dx: number;
  dy: number;
  dz: number;
  baseRadius: number;
  baseLen: number;
  peakAlpha: number;
}

const VAPOR_CONE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  uniform float uFlowPhase;
  uniform float uSepX;
  uniform float uIntensity;

  void main() {
    vUv = uv;
    vec3 pos = position;
    // Gentle high-frequency aerodynamic shimmer & turbulent flutter when flow separates
    float turb = (1.0 - uSepX) * 0.14 + 0.02;
    float wave = sin(uv.y * 14.0 - uFlowPhase * 12.0 + uv.x * 6.0) * turb * uv.y * uIntensity;
    pos.y += wave;
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VAPOR_CONE_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  uniform float uFlowPhase;
  uniform float uIntensity;
  uniform float uSpanFrac;
  uniform float uSepX;
  uniform vec3 uSunTint;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    if (uIntensity < 0.01) discard;

    // uv.x: 0 = wing root -> 1 = outboard tip; uv.y: 0 = leading edge -> 1 = trailing edge
    float spanLimit = clamp(0.30 + uSpanFrac * 0.70, 0.25, 1.0);
    float spanMask = smoothstep(0.0, 0.14, vUv.x) * (1.0 - smoothstep(spanLimit * 0.65, spanLimit, vUv.x));
    float chordMask = smoothstep(0.0, 0.18, vUv.y) * (1.0 - smoothstep(0.45, 1.0, vUv.y));

    // Advected laminar streaks flowing swiftly aft along chord
    vec2 flowUv = vec2(vUv.x * 5.2, vUv.y * 3.4 - uFlowPhase * 3.8);
    float n1 = vNoise(flowUv);
    float n2 = vNoise(flowUv * 2.15 + vec2(3.7, -uFlowPhase * 2.2));
    float streaks = mix(n1, n2, 0.42);

    // Attached laminar flow produces crisp silky sheets; stalled flow breaks into ragged wisps
    float breakup = mix(0.22, 0.85, uSepX);
    float wisp = smoothstep(0.18, 0.78, streaks * 0.65 + breakup * 0.55);

    // Soft grazing-angle fade so sheet edges never look hard-polygonal
    vec3 nView = normalize(vNormalView);
    vec3 vDir = normalize(vViewPos);
    float facing = pow(clamp(abs(dot(nView, vDir)), 0.0, 1.0), 0.55);

    float alpha = spanMask * chordMask * wisp * facing * uIntensity * 0.60;
    if (alpha < 0.008) discard;

    // Bright sunlit vapor scattering with delicate cool mist shadow core
    vec3 baseCol = mix(vec3(0.84, 0.92, 0.98), uSunTint, 0.45);
    vec3 brightCol = baseCol + vec3(0.14) * (1.0 - vUv.y);
    gl_FragColor = vec4(brightCol, clamp(alpha, 0.0, 0.72));
  }
`;

const WAKE_PUFF_VERT = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  varying vec3 vColor;
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;

  void main() {
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif
    vLocalPos = position;
    vec4 instPos = instanceMatrix * vec4(position, 1.0);
    vec4 mvPos = modelViewMatrix * instPos;
    vViewPos = -mvPos.xyz;
    mat3 instMat3 = mat3(instanceMatrix);
    vec3 nWorld = normalize(instMat3 * normal);
    vNormalWorld = nWorld;
    vNormalView = normalize(normalMatrix * nWorld);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const WAKE_PUFF_FRAG = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  uniform vec3 uSunDirWorld;
  uniform vec3 uSunColor;

  void main() {
    if (vAlpha < 0.01) discard;
    vec3 nView = normalize(vNormalView);
    vec3 vDir = normalize(vViewPos);
    // Volumetric soft edge falloff works identically from both forward camera and rear-view mirror!
    float ndotv = clamp(abs(dot(nView, vDir)), 0.0, 1.0);
    float edgeSoft = pow(ndotv, 1.45);

    // Subtle procedural fluff modulation using object-space position
    float fluff = 0.84 + 0.16 * sin(vLocalPos.x * 5.3 + vLocalPos.y * 4.7) * cos(vLocalPos.z * 5.1);
    float sunWrap = clamp(dot(normalize(vNormalWorld), normalize(uSunDirWorld)) * 0.5 + 0.55, 0.25, 1.15);

    vec3 litColor = vColor * mix(vec3(0.76, 0.84, 0.92), uSunColor * 1.15, sunWrap);
    float alpha = clamp(vAlpha * edgeSoft * fluff, 0.0, 0.78);
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(litColor, alpha);
  }
`;

interface WakePuffSlot {
  inUse: boolean;
  age: number;
  maxAge: number;
  px: number;
  py: number;
  pz: number;
  floorY: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
  growRate: number;
  gravityY: number;
  dragRate: number;
  rotY: number;
  peakAlpha: number;
  r: number;
  g: number;
  b: number;
}

interface VaporUniformSet {
  uFlowPhase: { value: number };
  uIntensity: { value: number };
  uSpanFrac: { value: number };
  uSepX: { value: number };
  uSunTint: { value: THREE.Color };
}

export interface AeroVisualsUpdateOpts {
  timingGrade?: '' | 'CLEAN' | 'PERFECT';
  reentryHeatFactor?: number;
  worldVolcanicFactor?: number;
  worldAuroraFactor?: number;
  boostActive?: boolean;
}

const MACH_CONE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  uniform float uFlowPhase;
  uniform float uIntensity;

  void main() {
    vUv = uv;
    vec3 pos = position;
    float rLen = max(length(pos.xy), 1e-4);
    vec2 radDir = pos.xy / rLen;
    float flutter = sin(uv.x * 25.1327412 + uFlowPhase * 16.0 + uv.y * 9.0) * 0.022 * uIntensity;
    pos.xy += radDir * flutter;
    vLocalPos = pos;
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vViewPos = -mvPos.xyz;
    vec3 nRaw = normalMatrix * normal;
    float nLen = length(nRaw);
    vNormalView = nLen > 1e-4 ? nRaw / nLen : vec3(0.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const MACH_CONE_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  uniform float uFlowPhase;
  uniform float uIntensity;
  uniform float uMach;
  uniform vec3 uShockTint;
  uniform vec3 uSunTint;

  float machHash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.5);
    return fract(p.x * p.y);
  }

  float machNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = machHash21(i);
    float b = machHash21(i + vec2(1.0, 0.0));
    float c = machHash21(i + vec2(0.0, 1.0));
    float d = machHash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float machTurb(float ang, float vAxial, float phase) {
    // Sample on periodic polar coordinates so u=0/1 joins seamlessly around both collars.
    vec2 ring = vec2(cos(ang), sin(ang));
    float n1 = machNoise2(ring * 3.2 + vec2(vAxial * 2.4 - phase * 1.9, phase * 0.45));
    float n2 = machNoise2(ring * 6.8 + vec2(vAxial * 5.6 - phase * 3.6, -phase * 0.8 + 4.1));
    float n3 = machNoise2(ring * 13.5 + vec2(vAxial * 11.2 - phase * 6.2, phase * 1.2 + 9.3));
    return n1 * 0.50 + n2 * 0.32 + n3 * 0.18;
  }

  void main() {
    if (uIntensity < 0.01) discard;

    // Crisp forward condensation lip tapering smoothly aft into turbulent wisps
    float lipSharp = smoothstep(0.0, 0.075, vUv.y);
    float tailFade = 1.0 - smoothstep(0.28, 0.98, vUv.y);
    float axial = lipSharp * tailFade;
    float lipCore = smoothstep(0.025, 0.10, vUv.y) * (1.0 - smoothstep(0.14, 0.44, vUv.y));
    float lipRimEdge = smoothstep(0.015, 0.06, vUv.y) * (1.0 - smoothstep(0.06, 0.17, vUv.y));

    // Seamless multi-octave azimuthal + axial turbulent supersonic vapor streaks & Mach diamond ripples
    float ang = vUv.x * 6.2831853;
    float turb = machTurb(ang, vUv.y, uFlowPhase);
    float streakHi = 0.62 + 0.38 * sin(ang * 13.0 + turb * 3.8 + uFlowPhase * 4.2 + vUv.y * 10.0);
    float streakMid = 0.66 + 0.34 * cos(ang * 23.0 - turb * 4.5 - uFlowPhase * 5.8 + vUv.y * 18.0);
    float diamondWave = 0.80 + 0.20 * sin(vUv.y * (22.0 + uMach * 14.0) - uFlowPhase * 15.0 + sin(ang * 3.0) * 0.85);
    float wispyBreakup = smoothstep(0.16, 0.86, turb * 0.85 + lipCore * 0.45);
    float wisps = mix(0.42, 1.08, wispyBreakup) * streakHi * streakMid * diamondWave;

    // Raised grazing rim floor so sideways wing/pillar glances read clearly while central 24° windscreen stays clear
    vec3 nView = length(vNormalView) > 1e-4 ? normalize(vNormalView) : vec3(0.0, 0.0, 1.0);
    vec3 vDir = length(vViewPos) > 1e-4 ? normalize(vViewPos) : vec3(0.0, 0.0, 1.0);
    float ndotv = clamp(abs(dot(nView, vDir)), 0.0, 1.0);
    float rim = pow(max(1.0 - ndotv, 1e-4), 0.95) * 0.52 + 0.48;

    // Strict central 24° full-cone clear sightline guard in aircraft-local space (sin 12° ≈ 0.2079 < 0.22)
    // anchored to cockpit eye (0, 0.06, 0.08) along aircraft -Z so head glances never shift the cutout.
    vec3 localFromEye = vLocalPos - vec3(0.0, 0.06, 0.08);
    float offAxis = length(localFromEye.xy) / max(length(localFromEye), 1e-4);
    float centerClear = smoothstep(0.22, 0.36, offAxis);

    float alpha = axial * wisps * rim * centerClear * uIntensity * (0.78 + 0.42 * lipCore);
    if (alpha < 0.005) discard;

    // Crisp bright-edged white-cyan Prandtl-Glauert vapor (minimal cool mist body + luminous shock-lip rim)
    vec3 shadowCore = mix(vec3(0.62, 0.86, 0.98), uSunTint * 0.92, 0.10);
    vec3 shockLip = mix(vec3(0.88, 0.98, 1.0), uShockTint, 0.48 + 0.20 * lipCore + 0.14 * lipRimEdge);
    float lipMix = smoothstep(0.08, 0.56, lipCore * 0.86 + lipRimEdge * 0.68 + (1.0 - ndotv) * 0.42 + (wispyBreakup - 0.5) * 0.32);
    vec3 finalCol = min(mix(shadowCore, shockLip, lipMix) * (0.96 + 0.10 * lipCore + 0.12 * lipRimEdge), vec3(1.0));
    gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.72));
  }
`;

/**
 * Single merged double-collar Prandtl-Glauert transonic condensation cone (`BufferGeometry`,
 * 1 draw call total). Spans `z ∈ [-4.1, -0.2]` so `v=0.10..0.35` frames the A-pillars, canopy
 * bow & wing roots at ~26°–44° off-axis from the pilot's eye `(0, 0.06, 0.08)` while staying
 * strictly outside the central 24° forward windscreen sightline and inside a 16:9 cockpit FOV.
 */
function createMachConeCollarGeometry(): THREE.BufferGeometry {
  const collars: ReadonlyArray<{
    zFront: number;
    zAft: number;
    rFront: number;
    rAft: number;
    shoulder: number;
    uOffset: number;
    radSegs: number;
    axialSegs: number;
  }> = [
    { zFront: -4.1, zAft: -0.2, rFront: 1.72, rAft: 3.65, shoulder: 0.08, uOffset: 0.0, radSegs: 48, axialSegs: 12 },
    { zFront: -3.75, zAft: -0.65, rFront: 1.58, rAft: 3.15, shoulder: 0.05, uOffset: 0.5, radSegs: 40, axialSegs: 10 },
  ];

  let totalVerts = 0;
  let totalIndices = 0;
  for (const c of collars) {
    totalVerts += (c.radSegs + 1) * (c.axialSegs + 1);
    totalIndices += c.radSegs * c.axialSegs * 6;
  }

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint16Array(totalIndices);

  let vOffset = 0;
  let iPtr = 0;
  for (const c of collars) {
    const stride = c.radSegs + 1;
    for (let j = 0; j <= c.axialSegs; j++) {
      const v = j / c.axialSegs;
      const z = c.zFront + (c.zAft - c.zFront) * v;
      const r = c.rFront + (c.rAft - c.rFront) * Math.pow(v, 0.94) + Math.sin(v * Math.PI) * c.shoulder;
      for (let i = 0; i <= c.radSegs; i++) {
        const u = i / c.radSegs;
        const theta = u * Math.PI * 2;
        const vi = vOffset + j * stride + i;
        positions[vi * 3] = Math.cos(theta) * r;
        positions[vi * 3 + 1] = Math.sin(theta) * r;
        positions[vi * 3 + 2] = z;
        uvs[vi * 2] = u + c.uOffset;
        uvs[vi * 2 + 1] = v;
      }
    }
    for (let j = 0; j < c.axialSegs; j++) {
      for (let i = 0; i < c.radSegs; i++) {
        const a = vOffset + j * stride + i;
        const b = a + 1;
        const d = a + stride;
        const e = d + 1;
        indices[iPtr++] = a;
        indices[iPtr++] = b;
        indices[iPtr++] = d;
        indices[iPtr++] = b;
        indices[iPtr++] = e;
        indices[iPtr++] = d;
      }
    }
    vOffset += (c.radSegs + 1) * (c.axialSegs + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a wing-root-relative swept upper-surface suction vapor sheet aligned strictly to
 * the physical wing planform in cockpitBuilder.ts (root x = 0 .. tip x = side * spanLen).
 */
function buildWingVaporGeometry(
  side: -1 | 1,
  spanLen: number,
  rootLeZ: number,
  tipLeZ: number,
  rootTeZ: number,
  tipTeZ: number,
  domeHeight: number
): THREE.BufferGeometry {
  const segSpan = 12;
  const segChord = 8;
  const vertCount = (segSpan + 1) * (segChord + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  let ptr = 0;
  let uvPtr = 0;
  for (let i = 0; i <= segSpan; i++) {
    const u = i / segSpan; // 0 = wing root, 1 = wingtip
    const spanX = side * (0.04 + u * (spanLen - 0.06));
    const leZ = rootLeZ + (tipLeZ - rootLeZ) * u;
    const teZ = rootTeZ + (tipTeZ - rootTeZ) * u;
    // Slight aft plume extension beyond trailing edge
    const chordStart = leZ + 0.06;
    const chordEnd = teZ + 0.24 * (1 - u * 0.4);
    for (let j = 0; j <= segChord; j++) {
      const v = j / segChord; // 0 = leading edge, 1 = trailing edge
      const z = chordStart + (chordEnd - chordStart) * v;
      // Tight upper-surface suction dome hugging the physical upper wing skin (y ~ +0.03..+0.24)
      const camberArch = Math.sin(v * Math.PI) * domeHeight * (1 - u * 0.42);
      const wakeRise = v * 0.075 * (1 - u * 0.35);
      positions[ptr++] = spanX;
      positions[ptr++] = 0.032 + camberArch + wakeRise;
      positions[ptr++] = z;
      uvs[uvPtr++] = u;
      uvs[uvPtr++] = v;
    }
  }

  const stride = segChord + 1;
  for (let i = 0; i < segSpan; i++) {
    for (let j = 0; j < segChord; j++) {
      const a = i * stride + j;
      const b = a + stride;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds one flank (-1 port or +1 starboard) of the Tier 2 Velvet Saucer curved upper-rim
 * Coanda condensation collar, hugging the exact LatheGeometry deck height & nose dip in
 * cockpitBuilder.ts (centered at z = -0.18, radius 1.24..3.46 m).
 */
function buildSaucerRimVaporGeometry(side: -1 | 1): THREE.BufferGeometry {
  const segRadial = 10;
  const segArc = 14;
  const vertCount = (segRadial + 1) * (segArc + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  let ptr = 0;
  let uvPtr = 0;
  for (let i = 0; i <= segRadial; i++) {
    const u = i / segRadial; // 0 = inner canopy collar (r=1.24), 1 = outer rim lip (r=3.46)
    const r = 1.24 + u * 2.22;
    // Match rimProfile deck surface elevation: -0.42 at r=1.22 -> -0.35 at r=2.48 -> -0.45 at r=3.50
    const baseDeckY = -0.35 - Math.pow((u - 0.52) * 1.4, 2) * 0.085;
    for (let j = 0; j <= segArc; j++) {
      const v = j / segArc; // 0 = forward bow-flank -> 1 = aft flank
      // Sweep from 22 deg off nose to 148 deg aft on the chosen side
      const ang = (0.38 + v * 2.2) * side;
      const px = Math.sin(ang) * r;
      const pzLocal = -Math.cos(ang) * r;
      const fwdFactor = Math.max(0, -pzLocal / r);
      const sideFactor = Math.abs(px) / r;
      const deckY = baseDeckY - fwdFactor * fwdFactor * 0.1 + sideFactor * 0.055;
      const suctionDome = Math.sin(v * Math.PI) * (0.14 - u * 0.04) + 0.03;

      positions[ptr++] = px;
      positions[ptr++] = deckY + suctionDome;
      positions[ptr++] = pzLocal - 0.18;
      uvs[uvPtr++] = u;
      uvs[uvPtr++] = v;
    }
  }

  const stride = segArc + 1;
  for (let i = 0; i < segRadial; i++) {
    for (let j = 0; j < segArc; j++) {
      const a = i * stride + j;
      const b = a + stride;
      const c = a + 1;
      const d = b + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class AeroVisualsSystem {
  public readonly craftVaporGroup = new THREE.Group();
  public readonly surfaceWakeGroup = new THREE.Group();
  public readonly kineticStreaksGroup = new THREE.Group();
  public readonly machConeGroup = new THREE.Group();

  // Tier 1, Tier 3 & Tier 4 wing-root-hinged vapor pivots (exact cockpitBuilder wing hinge alignment)
  private readonly t1LeftPivot = new THREE.Group();
  private readonly t1RightPivot = new THREE.Group();
  private readonly t3LeftPivot = new THREE.Group();
  private readonly t3RightPivot = new THREE.Group();
  private readonly t4LeftPivot = new THREE.Group();
  private readonly t4RightPivot = new THREE.Group();
  // Tier 2 rigid rim pivot matching cockpitBuilder saucer rim roll-flex
  private readonly t2RimPivot = new THREE.Group();

  private readonly streakGeo: THREE.BufferGeometry;
  private readonly streakMat: THREE.LineBasicMaterial;
  private readonly streakLines: THREE.LineSegments;
  private readonly streakPosArr = new Float32Array(KINETIC_STREAK_COUNT * 2 * 3);
  private readonly streakColArr = new Float32Array(KINETIC_STREAK_COUNT * 2 * 3);
  private readonly streakAngles = new Float32Array(KINETIC_STREAK_COUNT);
  private readonly streakRadii = new Float32Array(KINETIC_STREAK_COUNT);
  private readonly streakPhases = new Float32Array(KINETIC_STREAK_COUNT);
  private readonly streakSpeeds = new Float32Array(KINETIC_STREAK_COUNT);
  private streakIntensitySmooth = 0;
  private warpIntensitySmooth = 0;

  private readonly machConeGeo: THREE.BufferGeometry;
  private readonly machConeMat: THREE.ShaderMaterial;
  private readonly machConeMesh: THREE.Mesh;
  private readonly machConeUniforms: {
    uFlowPhase: { value: number };
    uIntensity: { value: number };
    uMach: { value: number };
    uShockTint: { value: THREE.Color };
    uSunTint: { value: THREE.Color };
  };
  private machIntensitySmooth = 0;
  private perfectStreakFlash = 0;
  private prevTimingGrade: '' | 'CLEAN' | 'PERFECT' = '';

  private readonly vaporGeometries: THREE.BufferGeometry[] = [];
  private readonly leftUniforms: VaporUniformSet;
  private readonly rightUniforms: VaporUniformSet;
  private readonly leftVaporMat: THREE.ShaderMaterial;
  private readonly rightVaporMat: THREE.ShaderMaterial;

  private readonly wakeMesh: THREE.InstancedMesh;
  private readonly wakeMat: THREE.ShaderMaterial;
  private readonly wakeGeo: THREE.SphereGeometry;
  private readonly wakeAlphaArray = new Float32Array(MAX_WAKE_PUFFS);
  private readonly wakeAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly wakePool: WakePuffSlot[] = [];
  private wakeCursor = 0;
  private wakeColorDirty = false;

  // Single zero-GC InstancedMesh cold-gas 6-DOF RCS puff emitter (mounted inside machConeGroup, <= 1 DC)
  public readonly rcsPuffMesh: THREE.InstancedMesh;
  private readonly rcsPuffGeo: THREE.BufferGeometry;
  private readonly rcsPuffMat: THREE.ShaderMaterial;
  private readonly rcsAlphaArray = new Float32Array(MAX_RCS_PUFFS);
  private readonly rcsAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly rcsPool: RcsPuffSlot[] = [];
  private readonly rcsEmitAccum = new Float32Array(RCS_CHANNEL_COUNT);
  private readonly rcsPrevActive = new Uint8Array(RCS_CHANNEL_COUNT);
  private rcsCursor = 0;
  private rcsColorDirty = false;
  private activeRcsPuffCount = 0;

  private emitAccum = 0;
  private flowPhase = 0;
  private currentTier: CraftTierId = 'sol_drifter';
  private rngState = 0x51a7c3;
  private disposed = false;

  // Pre-allocated scratch objects (zero per-frame heap allocations!)
  private readonly scratchDummy = new THREE.Object3D();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchRight = new THREE.Vector3();
  private readonly scratchFwd = new THREE.Vector3();
  private readonly scratchRcsDir = new THREE.Vector3();
  private readonly scratchSunWorld = new THREE.Vector3(0, 1, 0);
  private readonly scratchColor = new THREE.Color();
  private prevPosValid = false;
  private prevPx = 0;
  private prevPy = 0;
  private prevPz = 0;

  constructor() {
    this.craftVaporGroup.name = 'AeroVaporCones';
    this.surfaceWakeGroup.name = 'SurfaceDownwashWakes';
    this.kineticStreaksGroup.name = 'PeripheralKineticStreaks';

    this.leftUniforms = {
      uFlowPhase: { value: 0 },
      uIntensity: { value: 0 },
      uSpanFrac: { value: 0.5 },
      uSepX: { value: 1 },
      uSunTint: { value: new THREE.Color(0xfff4e0) },
    };
    this.rightUniforms = {
      uFlowPhase: { value: 0 },
      uIntensity: { value: 0 },
      uSpanFrac: { value: 0.5 },
      uSepX: { value: 1 },
      uSunTint: { value: new THREE.Color(0xfff4e0) },
    };

    this.leftVaporMat = new THREE.ShaderMaterial({
      vertexShader: VAPOR_CONE_VERT,
      fragmentShader: VAPOR_CONE_FRAG,
      uniforms: this.leftUniforms as unknown as Record<string, THREE.IUniform>,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.rightVaporMat = new THREE.ShaderMaterial({
      vertexShader: VAPOR_CONE_VERT,
      fragmentShader: VAPOR_CONE_FRAG,
      uniforms: this.rightUniforms as unknown as Record<string, THREE.IUniform>,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    // Tier 1 Sol-Drifter wing vapor sheets — exact wing-root hinges (±1.05, -0.34, -0.18), dihedral ±0.065
    const t1LeftGeo = buildWingVaporGeometry(-1, 2.82, -0.78, -0.02, 0.68, 0.56, 0.19);
    const t1RightGeo = buildWingVaporGeometry(1, 2.82, -0.78, -0.02, 0.68, 0.56, 0.19);
    this.vaporGeometries.push(t1LeftGeo, t1RightGeo);
    const t1LeftMesh = new THREE.Mesh(t1LeftGeo, this.leftVaporMat);
    const t1RightMesh = new THREE.Mesh(t1RightGeo, this.rightVaporMat);
    t1LeftMesh.frustumCulled = false;
    t1RightMesh.frustumCulled = false;
    t1LeftMesh.renderOrder = 3;
    t1RightMesh.renderOrder = 3;
    this.t1LeftPivot.position.set(-1.05, -0.34, -0.18);
    this.t1RightPivot.position.set(1.05, -0.34, -0.18);
    this.t1LeftPivot.rotation.z = -0.065;
    this.t1RightPivot.rotation.z = 0.065;
    this.t1LeftPivot.add(t1LeftMesh);
    this.t1RightPivot.add(t1RightMesh);

    // Tier 3 Stardust delta LEX vapor sheets — exact wing-root hinges (±1.04, -0.34, -0.22), dihedral ±0.04
    const t3LeftGeo = buildWingVaporGeometry(-1, 2.78, -0.92, 0.38, 0.74, 0.82, 0.22);
    const t3RightGeo = buildWingVaporGeometry(1, 2.78, -0.92, 0.38, 0.74, 0.82, 0.22);
    this.vaporGeometries.push(t3LeftGeo, t3RightGeo);
    const t3LeftMesh = new THREE.Mesh(t3LeftGeo, this.leftVaporMat);
    const t3RightMesh = new THREE.Mesh(t3RightGeo, this.rightVaporMat);
    t3LeftMesh.frustumCulled = false;
    t3RightMesh.frustumCulled = false;
    t3LeftMesh.renderOrder = 3;
    t3RightMesh.renderOrder = 3;
    this.t3LeftPivot.position.set(-1.04, -0.34, -0.22);
    this.t3RightPivot.position.set(1.04, -0.34, -0.22);
    this.t3LeftPivot.rotation.z = -0.04;
    this.t3RightPivot.rotation.z = 0.04;
    this.t3LeftPivot.add(t3LeftMesh);
    this.t3RightPivot.add(t3RightMesh);

    // Tier 2 Velvet Saucer curved upper-rim Coanda condensation collar
    const t2LeftGeo = buildSaucerRimVaporGeometry(-1);
    const t2RightGeo = buildSaucerRimVaporGeometry(1);
    this.vaporGeometries.push(t2LeftGeo, t2RightGeo);
    const t2LeftMesh = new THREE.Mesh(t2LeftGeo, this.leftVaporMat);
    const t2RightMesh = new THREE.Mesh(t2RightGeo, this.rightVaporMat);
    t2LeftMesh.frustumCulled = false;
    t2RightMesh.frustumCulled = false;
    t2LeftMesh.renderOrder = 3;
    t2RightMesh.renderOrder = 3;
    this.t2RimPivot.add(t2LeftMesh, t2RightMesh);

    // Tier 4 Chronos-X forward-swept LEX / wingtip vapor sheets (leading edge sweeps forward outboard!)
    const t4LeftGeo = buildWingVaporGeometry(-1, 3.05, -0.92, -1.48, 0.72, 0.14, 0.20);
    const t4RightGeo = buildWingVaporGeometry(1, 3.05, -0.92, -1.48, 0.72, 0.14, 0.20);
    this.vaporGeometries.push(t4LeftGeo, t4RightGeo);
    const t4LeftMesh = new THREE.Mesh(t4LeftGeo, this.leftVaporMat);
    const t4RightMesh = new THREE.Mesh(t4RightGeo, this.rightVaporMat);
    t4LeftMesh.frustumCulled = false;
    t4RightMesh.frustumCulled = false;
    t4LeftMesh.renderOrder = 3;
    t4RightMesh.renderOrder = 3;
    this.t4LeftPivot.position.set(-1.02, -0.32, -0.22);
    this.t4RightPivot.position.set(1.02, -0.32, -0.22);
    this.t4LeftPivot.rotation.z = -0.025;
    this.t4RightPivot.rotation.z = 0.025;
    this.t4LeftPivot.add(t4LeftMesh);
    this.t4RightPivot.add(t4RightMesh);

    this.craftVaporGroup.add(
      this.t1LeftPivot,
      this.t1RightPivot,
      this.t2RimPivot,
      this.t3LeftPivot,
      this.t3RightPivot,
      this.t4LeftPivot,
      this.t4RightPivot
    );

    // Subtle peripheral kinetic Mach / speed-line streaks (outer cylinder only -> zero HUD clutter!)
    let sRng = 0x79c0d1 >>> 0;
    const nextSRand = (): number => {
      sRng = (Math.imul(sRng, 1664525) + 1013904223) >>> 0;
      return sRng / 4294967296;
    };
    for (let i = 0; i < KINETIC_STREAK_COUNT; i++) {
      this.streakAngles[i] = (i / KINETIC_STREAK_COUNT) * Math.PI * 2 + (nextSRand() - 0.5) * 0.18;
      this.streakRadii[i] = 4.5 + nextSRand() * 4.2;
      this.streakPhases[i] = nextSRand();
      this.streakSpeeds[i] = 0.8 + nextSRand() * 0.9;
    }
    this.streakGeo = new THREE.BufferGeometry();
    this.streakGeo.setAttribute('position', new THREE.BufferAttribute(this.streakPosArr, 3));
    this.streakGeo.setAttribute('color', new THREE.BufferAttribute(this.streakColArr, 3));
    this.streakMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.streakLines = new THREE.LineSegments(this.streakGeo, this.streakMat);
    this.streakLines.frustumCulled = false;
    this.streakLines.renderOrder = 6;
    this.kineticStreaksGroup.visible = false;
    this.kineticStreaksGroup.add(this.streakLines);

    // Forward-swept Prandtl-Glauert transonic Mach vapor double-collar framing canopy pillars & wing roots (1 draw call)
    this.machConeGroup.name = 'PrandtlGlauertMachCone';
    this.machConeUniforms = {
      uFlowPhase: { value: 0 },
      uIntensity: { value: 0 },
      uMach: { value: 0.68 },
      uShockTint: { value: new THREE.Color(0x9eeaff) },
      uSunTint: { value: new THREE.Color(0xfff4e0) },
    };
    this.machConeGeo = createMachConeCollarGeometry();
    this.machConeMat = new THREE.ShaderMaterial({
      vertexShader: MACH_CONE_VERT,
      fragmentShader: MACH_CONE_FRAG,
      uniforms: this.machConeUniforms as unknown as Record<string, THREE.IUniform>,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.machConeMesh = new THREE.Mesh(this.machConeGeo, this.machConeMat);
    this.machConeMesh.position.set(0, 0.0, 0);
    this.machConeMesh.frustumCulled = false;
    this.machConeMesh.renderOrder = 4;
    this.machConeMesh.visible = false;
    this.machConeGroup.visible = false;
    this.machConeGroup.add(this.machConeMesh);

    // Cold-gas 6-DOF nitrogen RCS puff emitter (single zero-GC InstancedMesh <= 1 DC inside machConeGroup)
    this.rcsPuffGeo = createRcsPuffGeometry();
    this.rcsAlphaAttr = new THREE.InstancedBufferAttribute(this.rcsAlphaArray, 1);
    this.rcsAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.rcsPuffGeo.setAttribute('aAlpha', this.rcsAlphaAttr);
    this.rcsPuffMat = new THREE.ShaderMaterial({
      vertexShader: RCS_PUFF_VERT,
      fragmentShader: RCS_PUFF_FRAG,
      uniforms: {},
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      blending: THREE.NormalBlending,
    });
    this.rcsPuffMesh = new THREE.InstancedMesh(this.rcsPuffGeo, this.rcsPuffMat, MAX_RCS_PUFFS);
    this.rcsPuffMesh.name = 'ColdGasRcsPuffs';
    this.rcsPuffMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rcsPuffMesh.frustumCulled = false;
    this.rcsPuffMesh.renderOrder = 5;
    this.rcsPuffMesh.visible = false;

    this.scratchDummy.position.set(0, -9999, 0);
    this.scratchDummy.scale.set(0.001, 0.001, 0.001);
    this.scratchDummy.updateMatrix();
    this.scratchColor.setRGB(0.84, 0.94, 1.0);
    for (let i = 0; i < MAX_RCS_PUFFS; i++) {
      this.rcsPuffMesh.setMatrixAt(i, this.scratchDummy.matrix);
      this.rcsPuffMesh.setColorAt(i, this.scratchColor);
      this.rcsAlphaArray[i] = 0;
      this.rcsPool.push({
        inUse: false,
        age: 0,
        maxAge: 0.28,
        px: 0,
        py: -9999,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        dx: 0,
        dy: 0,
        dz: 1,
        baseRadius: 0.26,
        baseLen: 1.0,
        peakAlpha: 0.28,
      });
    }
    this.rcsPuffMesh.instanceMatrix.needsUpdate = true;
    if (this.rcsPuffMesh.instanceColor) {
      this.rcsPuffMesh.instanceColor.needsUpdate = true;
    }
    this.machConeGroup.add(this.rcsPuffMesh);

    // Volumetric ground-effect downwash surface wake pool (single InstancedMesh draw call)
    this.wakeGeo = new THREE.SphereGeometry(1.0, 9, 7);
    this.wakeAlphaAttr = new THREE.InstancedBufferAttribute(this.wakeAlphaArray, 1);
    this.wakeAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.wakeGeo.setAttribute('aAlpha', this.wakeAlphaAttr);

    this.wakeMat = new THREE.ShaderMaterial({
      vertexShader: WAKE_PUFF_VERT,
      fragmentShader: WAKE_PUFF_FRAG,
      uniforms: {
        uSunDirWorld: { value: new THREE.Vector3(0.2, 0.8, 0.5) },
        uSunColor: { value: new THREE.Color(0xfff5e4) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.wakeMesh = new THREE.InstancedMesh(this.wakeGeo, this.wakeMat, MAX_WAKE_PUFFS);
    this.wakeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.wakeMesh.frustumCulled = false;
    this.wakeMesh.renderOrder = 2;
    this.wakeMesh.visible = false;

    this.scratchDummy.position.set(0, -9999, 0);
    this.scratchDummy.scale.set(0.001, 0.001, 0.001);
    this.scratchDummy.updateMatrix();
    this.scratchColor.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_WAKE_PUFFS; i++) {
      this.wakeMesh.setMatrixAt(i, this.scratchDummy.matrix);
      this.wakeMesh.setColorAt(i, this.scratchColor);
      this.wakeAlphaArray[i] = 0;
      this.wakePool.push({
        inUse: false,
        age: 0,
        maxAge: 1,
        px: 0,
        py: -9999,
        pz: 0,
        floorY: -9999,
        vx: 0,
        vy: 0,
        vz: 0,
        baseScale: 1,
        growRate: 1,
        gravityY: -3,
        dragRate: 1.5,
        rotY: 0,
        peakAlpha: 0.4,
        r: 1,
        g: 1,
        b: 1,
      });
    }
    this.wakeMesh.instanceMatrix.needsUpdate = true;
    if (this.wakeMesh.instanceColor) {
      this.wakeMesh.instanceColor.needsUpdate = true;
    }
    this.surfaceWakeGroup.add(this.wakeMesh);
    this.applyTierVisibility('sol_drifter');
  }

  public getActiveRcsPuffCount(): number {
    return this.activeRcsPuffCount;
  }

  public setTier(tier: CraftTierId): void {
    if (tier === this.currentTier) return;
    this.currentTier = tier;
    this.applyTierVisibility(tier);
  }

  public reset(): void {
    this.emitAccum = 0;
    this.prevPosValid = false;
    this.scratchDummy.position.set(0, -9999, 0);
    this.scratchDummy.scale.set(0.001, 0.001, 0.001);
    this.scratchDummy.updateMatrix();
    for (let i = 0; i < MAX_WAKE_PUFFS; i++) {
      this.wakePool[i].inUse = false;
      this.wakeAlphaArray[i] = 0;
      this.wakeMesh.setMatrixAt(i, this.scratchDummy.matrix);
    }
    this.wakeAlphaAttr.needsUpdate = true;
    this.wakeMesh.instanceMatrix.needsUpdate = true;
    this.wakeMesh.visible = false;
    for (let i = 0; i < MAX_RCS_PUFFS; i++) {
      this.rcsPool[i].inUse = false;
      this.rcsAlphaArray[i] = 0;
      this.rcsPuffMesh.setMatrixAt(i, this.scratchDummy.matrix);
    }
    this.rcsEmitAccum.fill(0);
    this.rcsPrevActive.fill(0);
    this.activeRcsPuffCount = 0;
    this.rcsAlphaAttr.needsUpdate = true;
    this.rcsPuffMesh.instanceMatrix.needsUpdate = true;
    this.rcsPuffMesh.visible = false;
    this.streakIntensitySmooth = 0;
    this.warpIntensitySmooth = 0;
    this.kineticStreaksGroup.visible = false;
    this.machIntensitySmooth = 0;
    this.machConeMesh.visible = false;
    this.machConeGroup.visible = false;
    this.perfectStreakFlash = 0;
    this.prevTimingGrade = '';
  }

  public update(
    player: AircraftState,
    pPos: { x: number; y: number; z: number },
    pQuat: { x: number; y: number; z: number; w: number },
    surfaceY: number,
    sunDirWorld: { x: number; y: number; z: number },
    sunColor: THREE.Color,
    dt: number,
    opts?: AeroVisualsUpdateOpts,
    condensationCollarBoost = 0
  ): void {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.08);
    this.setTier(player.tier);

    // 1. Update Dewpoint Wing / LEX Vapor Condensation Cones
    const safeCollarBoost = Number.isFinite(condensationCollarBoost)
      ? clamp(condensationCollarBoost, 0, 1)
      : 0;
    const cond = Math.max(clamp(player.aero.condensationIntensity ?? 0, 0, 1), safeCollarBoost);
    const spanFrac = Math.max(
      clamp(player.aero.condensationSpanFraction ?? cond, 0, 1),
      safeCollarBoost * 0.85
    );
    const leftSep = clamp(player.aero.leftWingSepX ?? player.aero.separationX ?? 1, 0, 1);
    const rightSep = clamp(player.aero.rightWingSepX ?? player.aero.separationX ?? 1, 0, 1);
    const bendL = player.aero.wingBendLeftRad ?? 0;
    const bendR = player.aero.wingBendRightRad ?? 0;
    const fltL = player.aero.wingFlutterLeftRad ?? 0;
    const fltR = player.aero.wingFlutterRightRad ?? 0;

    this.flowPhase += safeDt * clamp(player.aero.airspeed * 0.055, 0.8, 7.5);
    const showCones = cond > 0.015;
    this.craftVaporGroup.visible = showCones;
    if (showCones) {
      // Exact cockpitBuilder dihedral & flex match per craft tier (exhaustive!)
      switch (this.currentTier) {
        case 'sol_drifter':
          this.t1LeftPivot.rotation.z = -0.065 - (bendL + fltL);
          this.t1RightPivot.rotation.z = 0.065 + (bendR + fltR);
          break;
        case 'velvet_saucer':
          this.t2RimPivot.rotation.z = clamp(
            (bendR - bendL) * 0.45 + (fltR - fltL) * 0.6,
            -0.04,
            0.04
          );
          break;
        case 'stardust':
          this.t3LeftPivot.rotation.z = -0.04 - (bendL + fltL);
          this.t3RightPivot.rotation.z = 0.04 + (bendR + fltR);
          break;
        case 'chronos_dart':
          this.t4LeftPivot.rotation.z = -0.025 - (bendL + fltL) * 0.85;
          this.t4RightPivot.rotation.z = 0.025 + (bendR + fltR) * 0.85;
          break;
        default:
          assertNever(this.currentTier, 'AeroVisualsSystem.update');
      }

      this.leftUniforms.uFlowPhase.value = this.flowPhase;
      this.leftUniforms.uIntensity.value = cond * (0.45 + 0.55 * leftSep);
      this.leftUniforms.uSpanFrac.value = spanFrac;
      this.leftUniforms.uSepX.value = leftSep;
      this.leftUniforms.uSunTint.value.copy(sunColor);

      this.rightUniforms.uFlowPhase.value = this.flowPhase;
      this.rightUniforms.uIntensity.value = cond * (0.45 + 0.55 * rightSep);
      this.rightUniforms.uSpanFrac.value = spanFrac;
      this.rightUniforms.uSepX.value = rightSep;
      this.rightUniforms.uSunTint.value.copy(sunColor);
    }

    const rawReentry = opts?.reentryHeatFactor ?? player.aero.reentryHeatFactor ?? 0;
    const reentryGlow = Number.isFinite(rawReentry) ? clamp(rawReentry, 0, 1) : 0;
    const airGate = smoothstep(0.005, 0.06, player.flowSample?.density ?? 1.225);

    // 1A. Prandtl-Glauert Transonic Mach Vapor Collar (frames pillars & wing roots at M 0.94..1.14, peaks at M 0.99..1.04)
    const rawMach = player.aero.machNumber ?? player.aero.airspeed / 340.3;
    const mach = Number.isFinite(rawMach) ? Math.max(0, rawMach) : 0;
    const rawShock = player.aero.shockCompression ?? 0;
    const shockComp = Number.isFinite(rawShock) ? clamp(rawShock, 0, 1) : 0;
    const preTransonic = 0.22 * smoothstep(0.68, 0.92, mach);
    const transonicSurge = 0.78 * smoothstep(0.89, 0.99, mach);
    const transonicRise = Math.min(1, preTransonic + transonicSurge);
    const supersonicTaper = 1.0 - 0.74 * smoothstep(1.04, 1.24, mach);
    const supersonicDecay = 1.0 - smoothstep(1.08, 1.38, mach);
    const reentrySuppression = 1.0 - smoothstep(0.08, 0.25, reentryGlow);
    const targetMachCone =
      mach > 0.68
        ? clamp(
            transonicRise *
              supersonicTaper *
              airGate *
              supersonicDecay *
              reentrySuppression *
              (0.68 + shockComp * 0.11 + cond * 0.05),
            0,
            0.84
          )
        : 0;
    const riseRate = targetMachCone > this.machIntensitySmooth ? 12.0 : 6.5;
    this.machIntensitySmooth += (targetMachCone - this.machIntensitySmooth) * Math.min(1, safeDt * riseRate);
    const showMach = this.machIntensitySmooth > 0.015;
    this.machConeMesh.visible = showMach;
    if (showMach) {
      this.machConeUniforms.uFlowPhase.value = this.flowPhase;
      this.machConeUniforms.uIntensity.value = this.machIntensitySmooth;
      this.machConeUniforms.uMach.value = clamp(mach, 0.68, 2.2);
      this.machConeUniforms.uSunTint.value.copy(sunColor);
      if (this.currentTier === 'chronos_dart') {
        this.machConeUniforms.uShockTint.value.setRGB(
          0.32 + (1 - shockComp) * 0.28,
          0.98,
          0.74 + (1 - shockComp) * 0.22
        );
      } else {
        this.machConeUniforms.uShockTint.value.setRGB(0.68, 0.92, 1.0);
      }
      // Subtle Mach angle sweep sin(mu) ~ 1/M while preserving >= 1.50m inner forward lip radius & central 24° clearance
      const coneScaleXY = clamp(1.04 - smoothstep(0.92, 1.35, mach) * 0.06, 0.98, 1.06);
      const coneScaleZ = clamp(0.98 + smoothstep(0.85, 1.35, mach) * 0.08, 0.98, 1.06);
      this.machConeMesh.scale.set(coneScaleXY, coneScaleXY, coneScaleZ);
    }
    this.machConeGroup.visible = showMach || this.activeRcsPuffCount > 0;

    // 1B. Dynamic Color-Shifting Peripheral Mach / Speed-Line Streaks (Apex sensation, visible in Pure Flow, zero GC!)
    const rawTimingGrade = opts?.timingGrade ?? player.aero.timingGrade ?? '';
    const timingGrade: '' | 'CLEAN' | 'PERFECT' =
      rawTimingGrade === 'PERFECT' || rawTimingGrade === 'CLEAN' ? rawTimingGrade : '';
    if (timingGrade === 'PERFECT' && this.prevTimingGrade !== 'PERFECT') {
      this.perfectStreakFlash = 1.0;
    } else {
      this.perfectStreakFlash *= Math.exp(-safeDt * 2.8);
      if (this.perfectStreakFlash < 0.01) this.perfectStreakFlash = 0;
    }
    this.prevTimingGrade = timingGrade;

    const rawVolcanic = opts?.worldVolcanicFactor ?? player.aero.worldVolcanicFactor ?? 0;
    const volcanicGlow = Number.isFinite(rawVolcanic) ? clamp(rawVolcanic, 0, 1) : 0;
    const rawAurora = opts?.worldAuroraFactor ?? player.aero.worldAuroraFactor ?? 0;
    const auroraGlow = Number.isFinite(rawAurora) ? clamp(rawAurora, 0, 1) : 0;
    const isSoloExpedition = Boolean(player.flight?.expedition && !player.flight?.chorus);
    const karmanAltRaw = player.flight?.karmanAltitudeM;
    const karmanAlt =
      typeof karmanAltRaw === 'number' && Number.isFinite(karmanAltRaw) && karmanAltRaw > 200
        ? karmanAltRaw
        : 1200;
    const rawKarmanFrac = player.aero.karmanFraction;
    const karmanFrac =
      typeof rawKarmanFrac === 'number' && Number.isFinite(rawKarmanFrac)
        ? rawKarmanFrac
        : pPos.y / karmanAlt;
    const boostActive = Boolean(opts?.boostActive ?? player.aero.boostActive);
    const boostLevel = Number.isFinite(player.aero.boostLevel)
      ? clamp(player.aero.boostLevel ?? 0, 0, 1)
      : boostActive
        ? 1
        : 0;
    const supercruiseActive = isSoloExpedition && boostActive && karmanFrac >= 0.85;
    const warpGate = supercruiseActive
      ? clamp(0.45 + 0.55 * smoothstep(0.85, 1.0, karmanFrac), 0, 1) *
        clamp(0.65 + 0.35 * boostLevel, 0, 1)
      : 0;
    this.warpIntensitySmooth += (warpGate - this.warpIntensitySmooth) * Math.min(1, safeDt * 6.0);
    if (this.warpIntensitySmooth < 0.005 && warpGate === 0) this.warpIntensitySmooth = 0;
    const warpBlend = this.warpIntensitySmooth;

    const chainRank = Number.isFinite(player.aero.flowChainRank) ? Math.max(0, player.aero.flowChainRank ?? 0) : 0;
    const speedFrac = clamp(smoothstep(72, 165, player.aero.airspeed) + smoothstep(0.62, 1.05, mach) * 0.25, 0, 1);
    const whipPulse = clamp(player.aero.whipCarvePulse ?? 0, 0, 1);
    const chainNorm = clamp(chainRank / 5, 0, 1);
    const targetStreak = clamp(
      (speedFrac * 0.55 +
        whipPulse * 0.55 +
        chainNorm * 0.35 +
        this.perfectStreakFlash * 0.42) *
        airGate +
        reentryGlow * 0.45 +
        warpGate * 0.92,
      0,
      1
    );
    this.streakIntensitySmooth += (targetStreak - this.streakIntensitySmooth) * Math.min(1, safeDt * 7.5);
    if (this.streakIntensitySmooth > 0.02) {
      this.kineticStreaksGroup.visible = true;
      const posArr = this.streakPosArr;
      const colArr = this.streakColArr;
      const travelRate =
        1.4 +
        speedFrac * 2.6 +
        whipPulse * 1.8 +
        this.perfectStreakFlash * 1.3 +
        (warpBlend > 0 ? warpBlend * 4.8 : 0);
      // Dynamic color grammar:
      // cool laminar cyan -> emerald (chronos_dart shock compression) -> gilded gold (chain >= 4 or PERFECT) -> incandescent orange-white (reentry > 0.25) -> star-white/cyan-indigo (solo orbital Boost Supercruise)
      let cr = 0.24;
      let cg = 0.92;
      let cb = 1.0;
      if (this.currentTier === 'chronos_dart' || shockComp > 0.12) {
        const emMix = this.currentTier === 'chronos_dart' ? clamp(0.68 + shockComp * 0.32, 0, 1) : shockComp;
        cr = cr + (0.18 - cr) * emMix;
        cg = cg + (0.98 - cg) * emMix;
        cb = cb + (0.68 - cb) * emMix;
      } else if (auroraGlow > 0.15) {
        const auMix = auroraGlow * 0.42;
        cr = cr + (0.34 - cr) * auMix;
        cg = cg + (0.99 - cg) * auMix;
        cb = cb + (0.86 - cb) * auMix;
      } else if (volcanicGlow > 0.2) {
        const voMix = volcanicGlow * 0.28;
        cr = cr + (0.98 - cr) * voMix;
        cg = cg + (0.64 - cg) * voMix;
        cb = cb + (0.32 - cb) * voMix;
      }
      if (chainRank >= 4 || timingGrade === 'PERFECT' || this.perfectStreakFlash > 0.18 || whipPulse > 0.35) {
        const goldLift = timingGrade === 'PERFECT' || this.perfectStreakFlash > 0.25 ? 0.35 : 0;
        cr = 1.0;
        cg = 0.84 + goldLift * 0.12;
        cb = 0.36 + goldLift * 0.36;
      }
      if (warpBlend > 0) {
        cr = cr + (0.80 - cr) * warpBlend;
        cg = cg + (0.94 - cg) * warpBlend;
        cb = cb + (1.0 - cb) * warpBlend;
      }
      if (reentryGlow > 0.25) {
        const whiteHot = smoothstep(0.25, 0.92, reentryGlow);
        cr = 1.0;
        cg = 0.54 + (0.94 - 0.54) * whiteHot;
        cb = 0.18 + (0.82 - 0.18) * whiteHot;
      }
      const lenBase =
        2.6 +
        speedFrac * 4.4 +
        whipPulse * 3.2 +
        this.perfectStreakFlash * 2.2 +
        (warpBlend > 0 ? warpBlend * 9.5 : 0);
      for (let i = 0; i < KINETIC_STREAK_COUNT; i++) {
        let ph = this.streakPhases[i] + safeDt * travelRate * this.streakSpeeds[i];
        if (ph > 1) ph -= Math.floor(ph);
        this.streakPhases[i] = ph;
        const ang = this.streakAngles[i];
        const radialExpand = warpBlend > 0 ? 1.0 + warpBlend * (0.35 + ph * 1.15) : 1.0;
        const rad =
          this.streakRadii[i] *
          (1.0 - whipPulse * 0.14 - this.perfectStreakFlash * 0.08) *
          radialExpand;
        const sx = Math.cos(ang) * rad;
        const sy = Math.sin(ang) * rad * 0.68;
        const zHead = warpBlend > 0 ? -18 - warpBlend * 14 + ph * (26 + warpBlend * 22) : -18 + ph * 26;
        const tailExpand = warpBlend > 0 ? 1.04 + warpBlend * (0.28 + ph * 0.42) : 1.04;
        const sLen = lenBase * (0.65 + 0.55 * (i % 3 === 0 ? 1 : 0.45));
        const base = i * 6;
        posArr[base] = sx;
        posArr[base + 1] = sy;
        posArr[base + 2] = zHead;
        posArr[base + 3] = sx * tailExpand;
        posArr[base + 4] = sy * tailExpand;
        posArr[base + 5] = zHead + sLen;

        const env =
          Math.sin(ph * Math.PI) *
          this.streakIntensitySmooth *
          (warpBlend > 0 ? 0.58 + warpBlend * 0.34 : 0.58);
        let scr = cr;
        let scg = cg;
        let scb = cb;
        if (warpBlend > 0 && reentryGlow <= 0.25 && (i & 3) === 0) {
          scr = cr + (1.0 - cr) * warpBlend * 0.85;
          scg = cg + (0.92 - cg) * warpBlend * 0.35;
          scb = cb + (0.82 - cb) * warpBlend * 0.85;
        }
        colArr[base] = scr * env;
        colArr[base + 1] = scg * env;
        colArr[base + 2] = scb * env;
        colArr[base + 3] = scr * env * 0.08;
        colArr[base + 4] = scg * env * 0.08;
        colArr[base + 5] = scb * env * 0.08;
      }
      (this.streakGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.streakGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    } else {
      this.kineticStreaksGroup.visible = false;
    }

    // 2. Teleport check for world-space wake puffs
    if (this.prevPosValid) {
      const dx = pPos.x - this.prevPx;
      const dy = pPos.y - this.prevPy;
      const dz = pPos.z - this.prevPz;
      if (dx * dx + dy * dy + dz * dz > 2500) {
        this.reset();
      }
    }
    this.prevPosValid = true;
    this.prevPx = pPos.x;
    this.prevPy = pPos.y;
    this.prevPz = pPos.z;

    // 3. Emit Counter-Rotating Ground-Effect Downwash Surface Wake Puffs
    const wakeInt = clamp(player.aero.surfaceWakeIntensity ?? 0, 0, 1);
    const wakeKind: SurfaceWakeKind = player.aero.surfaceWakeKind ?? 'none';
    const wakeRadius = clamp(player.aero.surfaceWakeRadiusM ?? player.wingspan * 0.5, 2.5, 22);
    const downwashMs = clamp(player.aero.downwashSpeedMs ?? 0, 0, 35);

    this.scratchQuat.set(pQuat.x, pQuat.y, pQuat.z, pQuat.w);
    this.scratchRight.set(1, 0, 0).applyQuaternion(this.scratchQuat);
    this.scratchRight.y = 0;
    const rLen = this.scratchRight.length();
    if (rLen > 0.001) {
      this.scratchRight.multiplyScalar(1 / rLen);
    } else {
      this.scratchRight.set(1, 0, 0);
    }
    this.scratchFwd.set(0, 0, -1).applyQuaternion(this.scratchQuat);
    this.scratchFwd.y = 0;
    const fLen = this.scratchFwd.length();
    if (fLen > 0.001) {
      this.scratchFwd.multiplyScalar(1 / fLen);
    } else {
      this.scratchFwd.set(0, 0, -1);
    }

    if (wakeInt > 0.04 && wakeKind !== 'none' && Number.isFinite(surfaceY)) {
      const pairsPerSec = 10 + wakeInt * 24 + smoothstep(25, 110, player.aero.airspeed) * 14;
      this.emitAccum += safeDt * pairsPerSec;
      const maxSpawnsThisFrame = 4;
      let spawned = 0;
      while (this.emitAccum >= 1 && spawned < maxSpawnsThisFrame) {
        this.emitAccum -= 1;
        spawned++;
        this.spawnWakePair(pPos, surfaceY, wakeRadius, wakeInt, downwashMs, wakeKind);
      }
      if (this.emitAccum > 2) this.emitAccum = 0;
    } else {
      this.emitAccum = 0;
    }

    // 4. Advance & Upload Active Surface Wake Puffs (zero allocations!)
    let activeCount = 0;
    const sunUniform = this.wakeMat.uniforms.uSunDirWorld.value as THREE.Vector3;
    const sunColorUniform = this.wakeMat.uniforms.uSunColor.value as THREE.Color;
    this.scratchSunWorld.set(sunDirWorld.x, sunDirWorld.y, sunDirWorld.z).normalize();
    sunUniform.copy(this.scratchSunWorld);
    sunColorUniform.copy(sunColor);

    for (let i = 0; i < MAX_WAKE_PUFFS; i++) {
      const p = this.wakePool[i];
      if (!p.inUse) {
        if (this.wakeAlphaArray[i] !== 0) {
          this.wakeAlphaArray[i] = 0;
        }
        continue;
      }

      p.age += safeDt;
      if (p.age >= p.maxAge) {
        p.inUse = false;
        this.wakeAlphaArray[i] = 0;
        this.scratchDummy.position.set(0, -9999, 0);
        this.scratchDummy.scale.set(0.001, 0.001, 0.001);
        this.scratchDummy.updateMatrix();
        this.wakeMesh.setMatrixAt(i, this.scratchDummy.matrix);
        continue;
      }

      activeCount++;
      const drag = Math.exp(-p.dragRate * safeDt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy = (p.vy + p.gravityY * safeDt) * Math.exp(-0.55 * safeDt);

      p.px += p.vx * safeDt;
      p.py += p.vy * safeDt;
      p.pz += p.vz * safeDt;
      if (p.py < p.floorY) {
        p.py = p.floorY;
        if (p.vy < 0) p.vy = -p.vy * 0.15;
      }

      const t = p.age / p.maxAge;
      const alphaEnv = smoothstep(0.0, 0.14, t) * (1 - smoothstep(0.32, 1.0, t));
      this.wakeAlphaArray[i] = p.peakAlpha * alphaEnv;

      const scaleXZ = p.baseScale * (1 + t * p.growRate);
      const scaleY = scaleXZ * (0.56 + 0.38 * Math.sin(clamp(t * 2.2, 0, Math.PI)));
      this.scratchDummy.position.set(p.px, p.py, p.pz);
      this.scratchDummy.rotation.set(0, p.rotY + p.age * 0.85, 0);
      this.scratchDummy.scale.set(scaleXZ, scaleY, scaleXZ * 1.22);
      this.scratchDummy.updateMatrix();
      this.wakeMesh.setMatrixAt(i, this.scratchDummy.matrix);
    }

    this.wakeMesh.visible = activeCount > 0;
    if (activeCount > 0 || this.wakeColorDirty) {
      this.wakeMesh.instanceMatrix.needsUpdate = true;
      this.wakeAlphaAttr.needsUpdate = true;
      if (this.wakeColorDirty && this.wakeMesh.instanceColor) {
        this.wakeMesh.instanceColor.needsUpdate = true;
        this.wakeColorDirty = false;
      }
    }

    // 5. Cold-gas 6-DOF nitrogen RCS puff emitter (zero GC, single InstancedMesh draw call)
    this.updateRcsPuffs(player, safeDt);
    this.machConeGroup.visible = this.machConeMesh.visible || this.activeRcsPuffCount > 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const geo of this.vaporGeometries) {
      geo.dispose();
    }
    this.leftVaporMat.dispose();
    this.rightVaporMat.dispose();
    this.streakGeo.dispose();
    this.streakMat.dispose();
    this.machConeGeo.dispose();
    this.machConeMat.dispose();
    this.rcsPuffMesh.dispose();
    this.rcsPuffGeo.dispose();
    this.rcsPuffMat.dispose();
    this.wakeMesh.dispose();
    this.wakeGeo.dispose();
    this.wakeMat.dispose();
  }

  private applyTierVisibility(tier: CraftTierId): void {
    this.t1LeftPivot.visible = false;
    this.t1RightPivot.visible = false;
    this.t2RimPivot.visible = false;
    this.t3LeftPivot.visible = false;
    this.t3RightPivot.visible = false;
    this.t4LeftPivot.visible = false;
    this.t4RightPivot.visible = false;
    switch (tier) {
      case 'sol_drifter':
        this.t1LeftPivot.visible = true;
        this.t1RightPivot.visible = true;
        break;
      case 'velvet_saucer':
        this.t2RimPivot.visible = true;
        break;
      case 'stardust':
        this.t3LeftPivot.visible = true;
        this.t3RightPivot.visible = true;
        break;
      case 'chronos_dart':
        this.t4LeftPivot.visible = true;
        this.t4RightPivot.visible = true;
        break;
      default:
        assertNever(tier, 'AeroVisualsSystem.applyTierVisibility');
    }
  }

  private nextRand(): number {
    // Fast deterministic xorshift32 (zero GC)
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0xffff) / 0xffff;
  }

  private spawnWakePair(
    pPos: { x: number; y: number; z: number },
    surfaceY: number,
    wakeRadius: number,
    wakeInt: number,
    downwashMs: number,
    kind: SurfaceWakeKind
  ): void {
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? -1 : 1;
      const slotIdx = this.wakeCursor;
      const slot = this.wakePool[slotIdx];
      this.wakeCursor = (this.wakeCursor + 1) % MAX_WAKE_PUFFS;

      const jitterLat = (this.nextRand() - 0.5) * 1.4;
      const jitterAft = -3.8 - this.nextRand() * 3.4;
      const lateralOffset = side * (wakeRadius * 0.48) + jitterLat;

      slot.inUse = true;
      slot.age = 0;
      slot.px = pPos.x + this.scratchRight.x * lateralOffset + this.scratchFwd.x * jitterAft;
      slot.py = surfaceY + 0.55 + this.nextRand() * 0.6;
      slot.pz = pPos.z + this.scratchRight.z * lateralOffset + this.scratchFwd.z * jitterAft;
      slot.floorY = surfaceY + 0.35;

      // Kelvin image-vortex pair drives surface spray/dust outward laterally & upward in twin rooster-tails!
      const outSpeed = (3.4 + downwashMs * 0.48) * (0.75 + this.nextRand() * 0.5);
      const aftDrift = -(4.0 + wakeInt * 6.5);
      slot.vx = this.scratchRight.x * side * outSpeed + this.scratchFwd.x * aftDrift;
      slot.vz = this.scratchRight.z * side * outSpeed + this.scratchFwd.z * aftDrift;
      slot.rotY = this.nextRand() * Math.PI * 2;

      if (kind === 'water') {
        slot.vy = 3.2 + wakeInt * 5.2 + this.nextRand() * 2.2;
        slot.gravityY = -6.8;
        slot.dragRate = 1.15;
        slot.maxAge = 1.05 + this.nextRand() * 0.55;
        slot.baseScale = 1.35 + wakeInt * 1.45;
        slot.growRate = 2.6;
        slot.peakAlpha = 0.34 + wakeInt * 0.34;
        const tint = this.nextRand();
        slot.r = 0.86 + tint * 0.12;
        slot.g = 0.96 + tint * 0.04;
        slot.b = 1.0;
      } else if (kind === 'snow') {
        slot.vy = 2.4 + wakeInt * 3.8 + this.nextRand() * 1.8;
        slot.gravityY = -2.2;
        slot.dragRate = 0.9;
        slot.maxAge = 1.55 + this.nextRand() * 0.85;
        slot.baseScale = 1.65 + wakeInt * 1.9;
        slot.growRate = 3.1;
        slot.peakAlpha = 0.3 + wakeInt * 0.32;
        const tint = this.nextRand();
        slot.r = 0.9 + tint * 0.08;
        slot.g = 0.94 + tint * 0.06;
        slot.b = 0.99;
      } else if (kind === 'sand') {
        slot.vy = 2.1 + wakeInt * 3.6 + this.nextRand() * 1.6;
        slot.gravityY = -3.4;
        slot.dragRate = 0.85;
        slot.maxAge = 1.65 + this.nextRand() * 0.95;
        slot.baseScale = 1.7 + wakeInt * 2.1;
        slot.growRate = 3.2;
        slot.peakAlpha = 0.32 + wakeInt * 0.34;
        const tint = this.nextRand();
        slot.r = 0.86 + tint * 0.1;
        slot.g = 0.69 + tint * 0.11;
        slot.b = 0.43 + tint * 0.1;
      } else {
        // Jungle foliage mist & swirling emerald canopy spray
        slot.vy = 2.2 + wakeInt * 3.4 + this.nextRand() * 1.6;
        slot.gravityY = -2.6;
        slot.dragRate = 1.05;
        slot.maxAge = 1.35 + this.nextRand() * 0.7;
        slot.baseScale = 1.5 + wakeInt * 1.65;
        slot.growRate = 2.5;
        slot.peakAlpha = 0.28 + wakeInt * 0.28;
        const tint = this.nextRand();
        slot.r = 0.72 + tint * 0.16;
        slot.g = 0.9 + tint * 0.08;
        slot.b = 0.8 + tint * 0.12;
      }
      this.scratchColor.setRGB(slot.r, slot.g, slot.b);
      this.wakeMesh.setColorAt(slotIdx, this.scratchColor);
      this.wakeColorDirty = true;
    }
  }

  private emitRcsChannel(
    channel: number,
    demand: number,
    dt: number,
    px: number,
    py: number,
    pz: number,
    dx: number,
    dy: number,
    dz: number
  ): number {
    const active = demand > 0.06;
    if (!active) {
      this.rcsEmitAccum[channel] = 0;
      this.rcsPrevActive[channel] = 0;
      return 0;
    }
    const rising = this.rcsPrevActive[channel] === 0;
    this.rcsPrevActive[channel] = 1;
    // Instant throat burst on solenoid opening edge, plus continuous high-rate vacuum plume stream.
    let spawned = 0;
    if (rising) {
      this.spawnRcsPuff(px, py, pz, dx, dy, dz, demand);
      spawned++;
    }
    const rate = 14 + demand * 7;
    this.rcsEmitAccum[channel] += dt * rate;
    while (this.rcsEmitAccum[channel] >= 1 && spawned < 3) {
      this.rcsEmitAccum[channel] -= 1;
      spawned++;
      this.spawnRcsPuff(px, py, pz, dx, dy, dz, demand);
    }
    if (this.rcsEmitAccum[channel] > 2) this.rcsEmitAccum[channel] = 0;
    return spawned;
  }

  private spawnRcsPuff(
    px: number,
    py: number,
    pz: number,
    dx: number,
    dy: number,
    dz: number,
    intensity: number
  ): void {
    const slotIdx = this.rcsCursor;
    const slot = this.rcsPool[slotIdx];
    this.rcsCursor = (this.rcsCursor + 1) % MAX_RCS_PUFFS;

    const len = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    const jitter = 0.22;
    const speed = (5.2 + intensity * 2.8) * (0.88 + this.nextRand() * 0.24);

    slot.inUse = true;
    slot.age = 0;
    slot.maxAge = 0.14 + this.nextRand() * 0.06 + intensity * 0.02;
    slot.px = px + ndx * 0.14;
    slot.py = py + ndy * 0.14;
    slot.pz = pz + ndz * 0.14;
    slot.dx = ndx;
    slot.dy = ndy;
    slot.dz = ndz;
    slot.vx = ndx * speed + (this.nextRand() - 0.5) * jitter;
    slot.vy = ndy * speed + (this.nextRand() - 0.5) * jitter;
    slot.vz = ndz * speed + (this.nextRand() - 0.5) * jitter;
    slot.baseRadius = 0.18 + intensity * 0.09 + this.nextRand() * 0.03;
    slot.baseLen = 0.42 + intensity * 0.22 + this.nextRand() * 0.08;
    slot.peakAlpha = clamp(0.20 + intensity * 0.11, 0.20, 0.31);

    const tint = this.nextRand();
    this.scratchColor.setRGB(
      0.82 + tint * 0.12,
      0.92 + tint * 0.06,
      1.0
    );
    this.rcsPuffMesh.setColorAt(slotIdx, this.scratchColor);
    this.rcsColorDirty = true;
  }

  private updateRcsPuffs(player: AircraftState, safeDt: number): void {
    const jet = jetValve(player);

    // Tier-aware craft-local nozzle coordinates strictly outside canopy glass & bow arch (noseX >= 1.85).
    let noseX = 1.88;
    let noseY = -0.08;
    let noseZ = -2.85;
    let wingX = 3.35;
    let wingY = -0.22;
    let wingZ = -0.45;
    if (this.currentTier === 'velvet_saucer') {
      noseX = 1.94;
      noseY = -0.14;
      noseZ = -3.15;
      wingX = 3.28;
      wingY = -0.26;
      wingZ = -0.78;
    } else if (this.currentTier === 'stardust') {
      noseX = 1.86;
      noseY = -0.10;
      noseZ = -2.92;
      wingX = 3.30;
      wingY = -0.24;
      wingZ = -0.12;
    } else if (this.currentTier === 'chronos_dart') {
      noseX = 1.85;
      noseY = -0.08;
      noseZ = -3.02;
      wingX = 3.55;
      wingY = -0.22;
      wingZ = -1.15;
    }

    if (jet) {
      const tx = Number.isFinite(jet.x) ? clamp(jet.x, -1, 1) : 0;
      const ty = Number.isFinite(jet.y) ? clamp(jet.y, -1, 1) : 0;
      const tz = Number.isFinite(jet.z) ? clamp(jet.z, -1, 1) : 0;
      const rollCmd = Number.isFinite(player.controls.roll) ? clamp(player.controls.roll, -1, 1) : 0;
      const pitchCmd = Number.isFinite(player.controls.pitch) ? clamp(player.controls.pitch, -1, 1) : 0;
      const yawCmd = Number.isFinite(player.controls.yaw) ? clamp(player.controls.yaw, -1, 1) : 0;

      // Translation thrusters (Newton's 3rd law: exhaust fires opposite acceleration vector)
      // 0: +x right (E) -> port pod fires -X; 1: -x left (Q) -> starboard pod fires +X
      this.emitRcsChannel(0, tx > 0 ? tx : 0, safeDt, -noseX, noseY, noseZ, -1, 0, 0);
      this.emitRcsChannel(1, tx < 0 ? -tx : 0, safeDt, noseX, noseY, noseZ, 1, 0, 0);
      // 2: +y up (S) -> ventral pods angle outboard/forward; 3: -y down (W) -> dorsal pods angle outboard/forward
      this.emitRcsChannel(2, ty > 0 ? ty : 0, safeDt, -noseX, noseY - 0.14, noseZ, -0.44, -0.86, -0.22);
      this.emitRcsChannel(3, ty < 0 ? -ty : 0, safeDt, noseX, noseY + 0.12, noseZ, 0.44, 0.86, -0.22);
      // Secondary opposing-flank vertical pulse paired to ±y so both sides frame the outer canopy cleanly
      if (ty > 0.06) {
        this.emitRcsChannel(4, ty, safeDt, noseX, noseY - 0.14, noseZ, 0.44, -0.86, -0.22);
        this.rcsEmitAccum[5] = 0;
        this.rcsPrevActive[5] = 0;
      } else if (ty < -0.06) {
        this.emitRcsChannel(5, -ty, safeDt, -noseX, noseY + 0.12, noseZ, -0.44, 0.86, -0.22);
        this.rcsEmitAccum[4] = 0;
        this.rcsPrevActive[4] = 0;
      } else {
        this.rcsEmitAccum[4] = 0;
        this.rcsPrevActive[4] = 0;
        this.rcsEmitAccum[5] = 0;
        this.rcsPrevActive[5] = 0;
      }
      // 6: +z forward (Shift) -> twin aft-firing pods; 7: -z brake (Ctrl/0) -> twin forward-firing pods
      const fwdSpawned = this.emitRcsChannel(6, tz > 0 ? tz : 0, safeDt, -noseX, noseY, -2.55, -0.14, 0, 1);
      for (let s = 0; s < fwdSpawned; s++) {
        this.spawnRcsPuff(noseX, noseY, -2.55, 0.14, 0, 1, tz);
      }
      const revSpawned = this.emitRcsChannel(7, tz < 0 ? -tz : 0, safeDt, -noseX, noseY, -2.95, -0.14, 0, -1);
      for (let s = 0; s < revSpawned; s++) {
        this.spawnRcsPuff(noseX, noseY, -2.95, 0.14, 0, -1, -tz);
      }

      // Attitude couples (visible wingtip/nose pulses while RCS manifold is open)
      // 8: roll right (+roll) -> right wing dorsal +Y, left wing ventral -Y
      // 9: roll left  (-roll) -> left wing dorsal +Y, right wing ventral -Y
      if (rollCmd > 0.06) {
        this.emitRcsChannel(8, rollCmd, safeDt, wingX, wingY + 0.12, wingZ, 0.12, 1, 0);
        this.emitRcsChannel(9, rollCmd, safeDt, -wingX, wingY - 0.12, wingZ, -0.12, -1, 0);
      } else if (rollCmd < -0.06) {
        this.emitRcsChannel(8, -rollCmd, safeDt, -wingX, wingY + 0.12, wingZ, -0.12, 1, 0);
        this.emitRcsChannel(9, -rollCmd, safeDt, wingX, wingY - 0.12, wingZ, 0.12, -1, 0);
      } else {
        this.rcsEmitAccum[8] = 0;
        this.rcsPrevActive[8] = 0;
        this.rcsEmitAccum[9] = 0;
        this.rcsPrevActive[9] = 0;
      }

      // 10: pitch couple (+pitch up -> twin nose ventral; -pitch down -> twin nose dorsal, framing outer canopy)
      if (Math.abs(pitchCmd) > 0.06) {
        const pMag = Math.abs(pitchCmd);
        const pSign = pitchCmd > 0 ? -1 : 1;
        const pSpawned = this.emitRcsChannel(
          10,
          pMag,
          safeDt,
          -noseX,
          noseY + pSign * 0.12,
          noseZ - 0.18,
          -0.44,
          pSign * 0.86,
          -0.22
        );
        for (let s = 0; s < pSpawned; s++) {
          this.spawnRcsPuff(
            noseX,
            noseY + pSign * 0.12,
            noseZ - 0.18,
            0.44,
            pSign * 0.86,
            -0.22,
            pMag
          );
        }
      } else {
        this.rcsEmitAccum[10] = 0;
        this.rcsPrevActive[10] = 0;
      }

      // 11: yaw couple (+yaw right -> port nose fires -X; -yaw left -> starboard nose fires +X)
      if (Math.abs(yawCmd) > 0.06) {
        const yDir = yawCmd > 0 ? -1 : 1;
        this.emitRcsChannel(11, Math.abs(yawCmd), safeDt, yDir * noseX, noseY + 0.04, noseZ - 0.22, yDir, 0, 0);
      } else {
        this.rcsEmitAccum[11] = 0;
        this.rcsPrevActive[11] = 0;
      }
    } else {
      for (let c = 0; c < RCS_CHANNEL_COUNT; c++) {
        this.rcsEmitAccum[c] = 0;
        this.rcsPrevActive[c] = 0;
      }
    }

    // Advance & upload active cold-gas puffs (zero allocations!)
    let activeCount = 0;
    let dirty = false;
    for (let i = 0; i < MAX_RCS_PUFFS; i++) {
      const p = this.rcsPool[i];
      if (!p.inUse) {
        if (this.rcsAlphaArray[i] !== 0) {
          this.rcsAlphaArray[i] = 0;
          dirty = true;
        }
        continue;
      }
      p.age += safeDt;
      if (p.age >= p.maxAge) {
        p.inUse = false;
        this.rcsAlphaArray[i] = 0;
        this.scratchDummy.position.set(0, -9999, 0);
        this.scratchDummy.scale.set(0.001, 0.001, 0.001);
        this.scratchDummy.updateMatrix();
        this.rcsPuffMesh.setMatrixAt(i, this.scratchDummy.matrix);
        dirty = true;
        continue;
      }

      activeCount++;
      dirty = true;
      p.px += p.vx * safeDt;
      p.py += p.vy * safeDt;
      p.pz += p.vz * safeDt;

      const t = p.age / p.maxAge;
      const env = smoothstep(0.0, 0.07, t) * (1 - smoothstep(0.18, 1.0, t));
      this.rcsAlphaArray[i] = p.peakAlpha * env;

      const radScale = p.baseRadius * (1.0 + t * 3.4);
      const lenScale = p.baseLen * (1.0 + t * 0.45);
      this.scratchRcsDir.set(p.dx, p.dy, p.dz);
      this.scratchQuat.setFromUnitVectors(RCS_AXIS_Z, this.scratchRcsDir);
      this.scratchDummy.position.set(p.px, p.py, p.pz);
      this.scratchDummy.quaternion.copy(this.scratchQuat);
      this.scratchDummy.scale.set(radScale, radScale, lenScale);
      this.scratchDummy.updateMatrix();
      this.rcsPuffMesh.setMatrixAt(i, this.scratchDummy.matrix);
    }

    this.activeRcsPuffCount = activeCount;
    this.rcsPuffMesh.visible = activeCount > 0;
    if (dirty || this.rcsColorDirty) {
      this.rcsPuffMesh.instanceMatrix.needsUpdate = true;
      this.rcsAlphaAttr.needsUpdate = true;
      if (this.rcsColorDirty && this.rcsPuffMesh.instanceColor) {
        this.rcsPuffMesh.instanceColor.needsUpdate = true;
        this.rcsColorDirty = false;
      }
    }
  }
}
