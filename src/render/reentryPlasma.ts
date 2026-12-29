/**
 * D8 multi-layer ionized plasma bow shock, trailing incandescent ember streaks,
 * and pulsing cockpit glow light system (`ReentryPlasmaVisual`).
 *
 * Draw budget (strictly <= 4 total drawables, <= 4 scene-graph children):
 * - 1 chroma-preserving `NormalBlending` inner burnt-vermilion/amber compression nose shell (`Mesh`)
 * - 1 chroma-preserving `NormalBlending` outer vermilion/electric-violet ionization slipstream sheath (`Mesh`)
 * - 1 additive instanced incandescent ember streak mesh (`InstancedMesh`)
 * - 1 cockpit fill `PointLight` (non-drawable illumination)
 *
 * Design guarantees:
 * - Strictly hidden (root, meshes, light) when `heatFactor <= 0.03`.
 * - Zero GLSL ES reserved words in shaders.
 * - Zero inverted numeric `smoothstep(a, b, x)` bounds.
 * - Zero dead uniforms (every declared uniform is referenced inside its own shader stage).
 * - Zero per-frame heap allocations inside `update()`.
 * - Clean, idempotent `dispose()`.
 */

import * as THREE from 'three';
import { setUniformIfChanged } from '../perf/shaderOptimizer';
import { clamp, smoothstep } from '../sim/math';
import type { EntryCorridorStatus } from '../sim/passage';

export const REENTRY_PLASMA_HEAT_THRESHOLD = 0.03;
export const REENTRY_PLASMA_DEFAULT_EMBER_COUNT = 72;
export const REENTRY_PLASMA_MAX_DRAWABLES = 4;
/** Minimum radial clearance (m) enforced for all plasma shells and embers where `z > REENTRY_CANOPY_EXCLUSION_Z`. */
export const REENTRY_CANOPY_EXCLUSION_RADIUS_M = 1.65;
export const REENTRY_CANOPY_EXCLUSION_Z = -2.5;

const MIN_EMBER_COUNT = 1;
const MAX_EMBER_COUNT = 160;
const INNER_NOSE_Z = -3.65;
const OUTER_NOSE_Z = -4.05;
const LIGHT_POS_X = 0;
const LIGHT_POS_Y = 0.42;
const LIGHT_POS_Z = -2.35;
const LIGHT_DISTANCE = 16;
const LIGHT_DECAY = 1.6;
const TAU = Math.PI * 2;

export interface ReentryPlasmaInput {
  /** Normalized aerothermal reentry heating factor (`0..1`). Hidden at `<= 0.03`. */
  heatFactor: number;
  /** Local flight Mach number (`>= 0`). Drives shock cone opening angle and ember stretch. */
  machNumber?: number;
  /** Atmospheric entry corridor classification driving color temperature and glow intensity. */
  corridorStatus?: EntryCorridorStatus;
  /** Hysteresis-guarded VHF plasma blackout flag boosting violet ionization and flicker. */
  isVhfBlackout?: boolean;
  /** Frame delta time in seconds (sanitized to `[0, 0.25]`). */
  dt?: number;
  /** Optional monotonic simulation clock in seconds (otherwise advances internally by `dt`). */
  simTime?: number;
  /** Optional cockpit visibility gate for the interior fill light (defaults to `true`). */
  cockpitVisible?: boolean;
}

export interface ReentryPlasmaStats {
  visible: boolean;
  heatFactor: number;
  machNumber: number;
  corridorStatus: EntryCorridorStatus;
  isVhfBlackout: boolean;
  shockConeAngleRad: number;
  flicker: number;
  lightIntensity: number;
  emberCount: number;
}

// ---------------------------------------------------------------------------
// GLSL Shaders (GLSL ES 1.00 compatible, zero reserved words, zero dead uniforms)
// ---------------------------------------------------------------------------

export const REENTRY_INNER_SHELL_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uHeat;
  uniform float uFlicker;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    vUv = uv;
    vec3 displaced = position;
    float aftFrac = smoothstep(0.05, 1.0, uv.y);
    float rippleA = sin(uv.y * 18.0 - uTime * 28.0 + uv.x * 12.5663706);
    float rippleB = cos(uv.y * 31.0 - uTime * 42.0 - uv.x * 18.8495559);
    float amp = (0.014 + 0.026 * uHeat) * aftFrac * (0.75 + 0.45 * uFlicker);
    displaced += normal * ((rippleA * 0.65 + rippleB * 0.35) * amp);

    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    vViewPos = -mvPos.xyz;
    vec3 nRaw = normalMatrix * normal;
    float nLen = length(nRaw);
    vNormalView = nLen > 1e-4 ? nRaw / nLen : vec3(0.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const REENTRY_INNER_SHELL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uHeat;
  uniform float uMach;
  uniform float uBlackout;
  uniform float uFlicker;
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  float plasmaHash21(vec2 p) {
    vec2 q = fract(p * vec2(127.1, 311.7));
    q += dot(q, q + 34.23);
    return fract(q.x * q.y);
  }

  float plasmaNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = plasmaHash21(cell);
    float b = plasmaHash21(cell + vec2(1.0, 0.0));
    float c = plasmaHash21(cell + vec2(0.0, 1.0));
    float d = plasmaHash21(cell + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float plasmaFbm(vec2 p) {
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    float acc = 0.0;
    float amp = 0.52;
    acc += amp * plasmaNoise(p);
    p = rot * p * 2.04 + vec2(13.1, 7.7);
    amp *= 0.50;
    acc += amp * plasmaNoise(p);
    p = rot * p * 2.07 + vec2(-5.3, 19.4);
    amp *= 0.50;
    acc += amp * plasmaNoise(p);
    return acc / 0.91;
  }

  void main() {
    float heatNorm = clamp(uHeat, 0.0, 1.0);
    if (heatNorm <= 0.03) discard;

    float machScale = clamp((uMach - 1.0) * 0.14, 0.0, 1.0);
    float speed = 9.5 + machScale * 14.0;
    // Seamless circular azimuthal coordinates eliminate the u=0/1 seam with zero rigid spokes.
    float ang = vUv.x * 6.2831853;
    vec2 ring = vec2(cos(ang), sin(ang));
    vec2 flowA = vec2(0.0, uTime * speed * 0.22);
    vec2 flowB = vec2(0.0, uTime * speed * 0.34);
    vec2 baseUv = ring * 2.6 + vec2(0.0, vUv.y * 3.1) - flowA;

    // Two-stage multi-octave domain-warped curl advection (>= 2.6x warp).
    vec2 warp1 = vec2(
      plasmaFbm(baseUv + vec2(1.7, 9.2)),
      plasmaFbm(baseUv + vec2(8.3, 2.8) - flowB * 0.25)
    ) - 0.5;
    vec2 curl1 = vec2(-warp1.y, warp1.x);
    vec2 warp2 = vec2(
      plasmaFbm(baseUv * 1.45 + warp1 * 2.85 + vec2(4.1, -3.7) - flowB * 0.35),
      plasmaFbm(baseUv * 1.45 + curl1 * 2.85 + vec2(-2.9, 6.4) - flowA * 0.28)
    ) - 0.5;
    float fA = plasmaFbm(baseUv + warp1 * 1.85 + warp2 * 2.85);
    float fB = plasmaFbm(baseUv * 1.7 + vec2(warp2.y, -warp2.x) * 2.65 + vec2(-7.1, 4.3) - flowB * 0.30);

    // Contrast-stretch 3-octave fBm so sky/terrain glow through open gaps between fiery ribbons.
    float cA = clamp((fA - 0.22) / 0.56, 0.0, 1.0);
    float cB = clamp((fB - 0.22) / 0.56, 0.0, 1.0);
    float ridgeA = 1.0 - abs(cA * 2.0 - 1.0);
    float ridgeB = 1.0 - abs(cB * 2.0 - 1.0);
    float ribbonA = smoothstep(0.45, 0.90, ridgeA);
    float ribbonB = smoothstep(0.48, 0.92, ridgeB);
    float ribbon = clamp(ribbonA * 0.72 + ribbonB * 0.44, 0.0, 1.0) * smoothstep(0.32, 0.72, cA + 0.12);
    float hotCore = smoothstep(0.52, 0.92, ribbon);

    // Taper smoothly past the forward canopy bow with zero milky stagnation floor.
    float tipFade = smoothstep(0.02, 0.14, vUv.y);
    float tailFade = 1.0 - smoothstep(0.56, 1.0, vUv.y);
    float noseHot = pow(max(1.0 - vUv.y, 1e-4), 1.45);

    vec3 nView = length(vNormalView) > 1e-4 ? normalize(vNormalView) : vec3(0.0, 0.0, 1.0);
    vec3 vDir = length(vViewPos) > 1e-4 ? normalize(vViewPos) : vec3(0.0, 0.0, 1.0);
    float ndotv = clamp(abs(dot(nView, vDir)), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndotv, 1e-4), 1.65);
    float fresnelRim = smoothstep(0.14, 0.70, fresnel);
    // Combine exterior Fresnel with interior view-ray off-axis framing (sin angle from -Z axis)
    // and enforce exact 0.00% plasma inside the central 18° sightline (sin 9° ≈ 0.1564 < 0.18).
    float offAxis = length(vViewPos.xy) / max(length(vViewPos), 1e-4);
    float centerClear = smoothstep(0.18, 0.28, offAxis);
    float periphRim = smoothstep(0.28, 0.72, offAxis);
    float rimWrap = max(periphRim, fresnelRim * centerClear);
    float rimGate = rimWrap * centerClear;

    float rfPulse = 1.0 + uBlackout * (0.20 * sin(vUv.y * 32.0 - uTime * 42.0 + fA * 4.5));
    float energy = (0.94 + 0.30 * hotCore) * (0.90 + 0.20 * uFlicker) * rfPulse;

    float coreMix = clamp(hotCore * 0.62 + noseHot * 0.24 * heatNorm + fresnel * 0.16 * machScale, 0.0, 1.0);
    vec3 pureCore = vec3(max(uCoreColor.r, 1.06), max(uCoreColor.g, uCoreColor.r * 0.24), min(uCoreColor.b, 0.01));
    vec3 vividAmber = mix(pureCore, vec3(1.16, 0.38, 0.008), hotCore * 0.56 * heatNorm);
    vec3 burntMid = vec3(max(uMidColor.r, 0.90), max(uMidColor.g, 0.088), min(uMidColor.b, 0.005));
    vec3 shockCol = mix(burntMid, vividAmber, coreMix);
    vec3 rimBacking = vec3(0.66, 0.068, 0.002) * (0.84 + 0.16 * heatNorm);
    float leadRim = (1.0 - smoothstep(0.14, 0.52, vUv.y)) * rimWrap;
    vec3 col = mix(rimBacking, shockCol, clamp(ribbon * 0.96 + hotCore * 0.30, 0.0, 1.0));
    col = mix(col, vec3(1.08, 0.20, 0.004), leadRim * 0.42 * (1.0 - hotCore));
    // Clamp into ACES Filmic high-chroma burnt-vermilion/amber range so bright daylight sky never washes it out.
    col *= (1.04 + 0.34 * heatNorm + 0.10 * machScale) * energy;
    col = min(col, vec3(1.52, 0.56, 0.025));

    float heatGate = smoothstep(0.03, 0.28, heatNorm);
    float backingMask = max(smoothstep(0.32, 0.66, offAxis), fresnelRim * centerClear);
    float backingCover = backingMask * (0.24 + 0.30 * ribbon);
    float alpha = tipFade * tailFade * rimGate * max(ribbon * 0.92, backingCover) * heatGate * clamp(0.96 + 0.14 * heatNorm, 0.0, 1.0);
    alpha = clamp(alpha, 0.0, 0.70);
    if (alpha < 0.008) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

export const REENTRY_OUTER_SHELL_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uHeat;
  uniform float uBlackout;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    vUv = uv;
    vec3 displaced = position;
    float aftMask = smoothstep(0.04, 1.0, uv.y);
    float waveA = sin(uv.y * 13.0 - uTime * 19.0 + uv.x * 18.8495559);
    float waveB = sin(uv.y * 23.0 - uTime * 29.0 - uv.x * 12.5663706);
    float amp = (0.032 + 0.055 * uHeat + 0.028 * uBlackout) * aftMask;
    displaced += normal * ((waveA * 0.6 + waveB * 0.4) * amp);

    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    vViewPos = -mvPos.xyz;
    vec3 nRaw = normalMatrix * normal;
    float nLen = length(nRaw);
    vNormalView = nLen > 1e-4 ? nRaw / nLen : vec3(0.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const REENTRY_OUTER_SHELL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uHeat;
  uniform float uMach;
  uniform float uBlackout;
  uniform float uFlicker;
  uniform vec3 uLeadingColor;
  uniform vec3 uWakeColor;

  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  float sheathHash21(vec2 p) {
    vec2 q = fract(p * vec2(269.5, 183.3));
    q += dot(q, q + 19.19);
    return fract(q.x * q.y);
  }

  float sheathNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = sheathHash21(cell);
    float b = sheathHash21(cell + vec2(1.0, 0.0));
    float c = sheathHash21(cell + vec2(0.0, 1.0));
    float d = sheathHash21(cell + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float sheathFbm(vec2 p) {
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    float acc = 0.0;
    float amp = 0.52;
    acc += amp * sheathNoise(p);
    p = rot * p * 2.04 + vec2(13.1, 7.7);
    amp *= 0.50;
    acc += amp * sheathNoise(p);
    p = rot * p * 2.07 + vec2(-5.3, 19.4);
    amp *= 0.50;
    acc += amp * sheathNoise(p);
    return acc / 0.91;
  }

  void main() {
    float heatNorm = clamp(uHeat, 0.0, 1.0);
    if (heatNorm <= 0.03) discard;

    float machFactor = clamp((uMach - 0.8) * 0.12, 0.0, 1.0);
    float flowSpeed = 8.2 + machFactor * 12.0;
    // Seamless circular azimuthal domain removes both the u=0/1 seam and any rigid starburst spokes.
    float ang = vUv.x * 6.2831853;
    vec2 ring = vec2(cos(ang), sin(ang));
    vec2 driftA = vec2(0.0, uTime * flowSpeed * 0.20);
    vec2 driftB = vec2(0.0, uTime * flowSpeed * 0.31);
    vec2 baseUv = ring * 2.9 + vec2(0.0, vUv.y * 3.4) - driftA;

    // Strong multi-octave domain-warped fBm/curl advection (>= 2.6x warp).
    vec2 w1 = vec2(
      sheathFbm(baseUv + vec2(2.3, 7.1)),
      sheathFbm(baseUv + vec2(9.4, 1.8) - driftB * 0.25)
    ) - 0.5;
    vec2 curl1 = vec2(-w1.y, w1.x);
    vec2 w2 = vec2(
      sheathFbm(baseUv * 1.48 + w1 * 2.90 + vec2(3.7, -4.2) - driftB * 0.34),
      sheathFbm(baseUv * 1.48 + curl1 * 2.90 + vec2(-5.1, 2.6) - driftA * 0.28)
    ) - 0.5;
    float f1 = sheathFbm(baseUv + w1 * 1.90 + w2 * 2.80);
    float f2 = sheathFbm(baseUv * 1.65 + vec2(w2.y, -w2.x) * 2.70 + vec2(-6.3, 5.7) - driftB * 0.30);

    float c1 = clamp((f1 - 0.22) / 0.56, 0.0, 1.0);
    float c2 = clamp((f2 - 0.22) / 0.56, 0.0, 1.0);
    float ridge1 = 1.0 - abs(c1 * 2.0 - 1.0);
    float ridge2 = 1.0 - abs(c2 * 2.0 - 1.0);
    // Softly feathered translucent slipstream wisps with organic open sky gaps.
    float wisp = clamp(smoothstep(0.45, 0.90, ridge1) * 0.64 + smoothstep(0.50, 0.92, ridge2) * 0.42, 0.0, 1.0)
      * smoothstep(0.28, 0.72, c1 + 0.14);

    // Leading vermilion-amber bow lip transitions swiftly into electric violet ionization wake.
    float tipFade = smoothstep(0.02, 0.14, vUv.y);
    float tailFade = 1.0 - smoothstep(0.52, 1.0, vUv.y);
    float wakeMix = smoothstep(0.04, 0.24, vUv.y + uBlackout * 0.14);

    vec3 nView = length(vNormalView) > 1e-4 ? normalize(vNormalView) : vec3(0.0, 0.0, 1.0);
    vec3 vDir = length(vViewPos) > 1e-4 ? normalize(vViewPos) : vec3(0.0, 0.0, 1.0);
    float ndotv = clamp(abs(dot(nView, vDir)), 0.0, 1.0);
    float limb = pow(max(1.0 - ndotv, 1e-4), 1.60);
    float fresnelLimb = smoothstep(0.12, 0.68, limb);
    // Combine exterior limb Fresnel with interior view-ray off-axis framing so outer violet
    // ionization tendrils frame the periphery while central 18° sightline stays strictly clear.
    float offAxis = length(vViewPos.xy) / max(length(vViewPos), 1e-4);
    float centerClear = smoothstep(0.17, 0.26, offAxis);
    float periphLimb = smoothstep(0.26, 0.70, offAxis);
    float limbMask = max(periphLimb, fresnelLimb * centerClear);

    vec3 leadBacking = vec3(0.54, 0.055, 0.004) * (0.82 + 0.22 * heatNorm);
    vec3 wakeBacking = vec3(0.18, 0.012, 0.56) * (0.86 + 0.38 * uBlackout);
    vec3 backingCol = mix(leadBacking, wakeBacking, wakeMix);

    vec3 leadShock = uLeadingColor * (1.04 + 0.20 * heatNorm);
    vec3 wakeViolet = mix(uWakeColor * (1.00 + 0.30 * uBlackout), vec3(0.48, 0.04, 1.38), 0.62 * uBlackout);
    vec3 bandCol = mix(leadShock, wakeViolet, wakeMix);

    // Organic curl-advected electric-violet ionization tendrils (zero radial starburst periodicity).
    float ionWeight = 0.42 + 0.88 * uBlackout;
    float tendrilA = smoothstep(0.56, 0.88, ridge1 * (0.48 + 0.52 * c2));
    float tendrilB = smoothstep(0.60, 0.90, ridge2 * (0.48 + 0.52 * c1));
    float ionTendril = clamp(ionWeight * max(tendrilA, tendrilB * (0.55 + 0.45 * uBlackout)), 0.0, 1.0);

    vec3 col = mix(backingCol, bandCol, clamp(wisp * 0.90 + limbMask * 0.24, 0.0, 1.0));
    col = mix(col, vec3(0.48, 0.04, 1.38), clamp(ionTendril * wakeMix * (0.74 + 0.30 * uBlackout), 0.0, 0.96));
    col *= (0.94 + 0.28 * heatNorm + 0.12 * uFlicker + 0.10 * machFactor);
    // Keep colors inside ACES Filmic high-chroma electric-violet range without washing out orange ribbons.
    col = min(col, vec3(1.14, 0.22, 1.46));

    float heatGate = smoothstep(0.03, 0.30, heatNorm);
    float tendrilCover = ionTendril * wakeMix * (0.44 + 0.24 * uBlackout);
    float wispCover = wisp * wakeMix * 0.44;
    float alpha = tipFade * tailFade * limbMask * centerClear * max(wispCover, tendrilCover) * heatGate * (0.86 + 0.18 * heatNorm + 0.16 * uBlackout);
    alpha = clamp(alpha, 0.0, 0.54);
    if (alpha < 0.008) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

export const REENTRY_EMBER_VERT = /* glsl */ `
  attribute float aAlpha;

  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vInstanceTint;

  void main() {
    vUv = uv;
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vInstanceTint = instanceColor;
    #else
      vInstanceTint = vec3(1.0);
    #endif
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const REENTRY_EMBER_FRAG = /* glsl */ `
  uniform float uHeat;
  uniform vec3 uEmberCore;
  uniform vec3 uEmberTail;

  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vInstanceTint;

  void main() {
    float heatNorm = clamp(uHeat, 0.0, 1.0);
    if (heatNorm <= 0.03 || vAlpha <= 0.005) discard;

    // uv.y = 0 at hot forward head, 1 at trailing aft tail (cylinder rotated along +Z).
    float taper = smoothstep(0.0, 0.08, vUv.y) * pow(max(1.0 - smoothstep(0.16, 1.0, vUv.y), 1e-4), 1.45);
    float headBias = pow(max(1.0 - vUv.y, 1e-4), 1.65);
    vec3 baseCol = mix(uEmberTail, uEmberCore, headBias) * vInstanceTint;
    vec3 finalCol = baseCol * (1.55 + 1.25 * heatNorm);

    float alpha = clamp(taper * vAlpha * smoothstep(0.03, 0.22, heatNorm), 0.0, 1.0);
    if (alpha < 0.005) discard;

    gl_FragColor = vec4(finalCol, alpha);
  }
`;

// ---------------------------------------------------------------------------
// Palette constants (immutable; copied into scratch colors in update())
// ---------------------------------------------------------------------------

interface CorridorPalette {
  coreLow: THREE.Color;
  coreHigh: THREE.Color;
  midLow: THREE.Color;
  midHigh: THREE.Color;
  leadLow: THREE.Color;
  leadHigh: THREE.Color;
  wakeLow: THREE.Color;
  wakeHigh: THREE.Color;
  emberCore: THREE.Color;
  emberTail: THREE.Color;
  lightLow: THREE.Color;
  lightHigh: THREE.Color;
  lightScale: number;
}

const PALETTE_OPTIMAL: CorridorPalette = {
  coreLow: new THREE.Color(0xff7a00),
  coreHigh: new THREE.Color(0xffb424),
  midLow: new THREE.Color(0xe03c00),
  midHigh: new THREE.Color(0xff6814),
  leadLow: new THREE.Color(0xd92c00),
  leadHigh: new THREE.Color(0xff5a0a),
  wakeLow: new THREE.Color(0x4c14c8),
  wakeHigh: new THREE.Color(0x8c2eff),
  emberCore: new THREE.Color(0xffcf40),
  emberTail: new THREE.Color(0xff3a00),
  lightLow: new THREE.Color(0xff580a),
  lightHigh: new THREE.Color(0xff9b28),
  lightScale: 1.05,
};

const PALETTE_STEEP: CorridorPalette = {
  coreLow: new THREE.Color(0xff2800),
  coreHigh: new THREE.Color(0xff7e18),
  midLow: new THREE.Color(0xb80814),
  midHigh: new THREE.Color(0xf01c10),
  leadLow: new THREE.Color(0xc20618),
  leadHigh: new THREE.Color(0xff3008),
  wakeLow: new THREE.Color(0x5a0cd6),
  wakeHigh: new THREE.Color(0xa826ff),
  emberCore: new THREE.Color(0xffb830),
  emberTail: new THREE.Color(0xff1408),
  lightLow: new THREE.Color(0xff2408),
  lightHigh: new THREE.Color(0xff6e1c),
  lightScale: 1.45,
};

const PALETTE_SHALLOW: CorridorPalette = {
  coreLow: new THREE.Color(0xff8f08),
  coreHigh: new THREE.Color(0xffd23a),
  midLow: new THREE.Color(0xd95f00),
  midHigh: new THREE.Color(0xffa81c),
  leadLow: new THREE.Color(0xe86400),
  leadHigh: new THREE.Color(0xff9e1a),
  wakeLow: new THREE.Color(0x681c8c),
  wakeHigh: new THREE.Color(0xa43ec4),
  emberCore: new THREE.Color(0xffe066),
  emberTail: new THREE.Color(0xff6e00),
  lightLow: new THREE.Color(0xff840a),
  lightHigh: new THREE.Color(0xffc240),
  lightScale: 0.85,
};

const BLACKOUT_WAKE_TINT = new THREE.Color(0x9a2bff);
const BLACKOUT_LIGHT_TINT = new THREE.Color(0xc444ff);
const FORWARD_Z_AXIS = new THREE.Vector3(0, 0, 1);

function sanitizeFinite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function getCorridorPalette(status: EntryCorridorStatus): CorridorPalette {
  if (status === 'STEEP') return PALETTE_STEEP;
  if (status === 'SHALLOW') return PALETTE_SHALLOW;
  return PALETTE_OPTIMAL;
}

/**
 * Compute detached bow-shock half-angle in radians from flight Mach number.
 * Monotonically decreases from a broad subsonic/transonic detached bow (`~0.74 rad`)
 * down toward a tight hypersonic shock cone (`~0.28 rad`) following `asin(1 / M)`.
 */
export function computeShockConeAngleRad(machNumber: number): number {
  const safeMach = Math.max(0, sanitizeFinite(machNumber, 0));
  const sinMu = safeMach > 1.0 ? clamp(1.0 / safeMach, 0.08, 1.0) : 1.0;
  const machAngle = Math.asin(sinMu);
  return 0.28 + (machAngle / (Math.PI * 0.5)) * 0.46;
}

/**
 * Build a smooth blunt-nosed unit hyperboloid bow-shock shell facing `-Z`
 * (stagnation nose at `z = 0`, trailing aft rim at `z = 1`, outer rim radius `1`).
 */
function createBowShockShellGeometry(
  radialSegments: number,
  axialSegments: number,
  tipRadius: number,
  flarePower: number
): THREE.BufferGeometry {
  const cols = radialSegments + 1;
  const rows = axialSegments + 1;
  const vertexCount = cols * rows;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices: number[] = [];

  for (let row = 0; row < rows; row++) {
    const v = row / axialSegments;
    const z = v;
    const rFactor = Math.pow(Math.max(v, 1e-4), flarePower);
    const r = tipRadius + (1.0 - tipRadius) * rFactor;
    // Analytical dr/dv derivative with safe clamp near nose cap to guarantee unit normals.
    const drdv = (1.0 - tipRadius) * flarePower * Math.pow(Math.max(v, 0.015), flarePower - 1.0);
    const nRad = 1.0;
    const nZ = -drdv * 0.65;
    const nLen = Math.hypot(nRad, nZ) || 1.0;
    const nrUnit = nRad / nLen;
    const nzUnit = nZ / nLen;

    for (let col = 0; col < cols; col++) {
      const u = col / radialSegments;
      const theta = u * TAU;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const idx = row * cols + col;
      const p3 = idx * 3;
      const p2 = idx * 2;

      positions[p3] = r * cosT;
      positions[p3 + 1] = r * sinT;
      positions[p3 + 2] = z;

      normals[p3] = nrUnit * cosT;
      normals[p3 + 1] = nrUnit * sinT;
      normals[p3 + 2] = nzUnit;

      uvs[p2] = u;
      uvs[p2 + 1] = v;
    }
  }

  for (let row = 0; row < axialSegments; row++) {
    for (let col = 0; col < radialSegments; col++) {
      const a = row * cols + col;
      const b = a + 1;
      const c = (row + 1) * cols + col;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// ReentryPlasmaVisual
// ---------------------------------------------------------------------------

export class ReentryPlasmaVisual {
  public readonly root: THREE.Group;
  public readonly innerShellMesh: THREE.Mesh;
  public readonly outerShellMesh: THREE.Mesh;
  public readonly emberMesh: THREE.InstancedMesh;
  public readonly cockpitLight: THREE.PointLight;

  public readonly innerMaterial: THREE.ShaderMaterial;
  public readonly outerMaterial: THREE.ShaderMaterial;
  public readonly emberMaterial: THREE.ShaderMaterial;

  public readonly emberCount: number;

  private readonly innerGeo: THREE.BufferGeometry;
  private readonly outerGeo: THREE.BufferGeometry;
  private readonly emberGeo: THREE.BufferGeometry;
  private readonly emberAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly emberAlphaArray: Float32Array;

  // Deterministic per-ember parameters (allocated once at construction)
  private readonly emberAngles: Float32Array;
  private readonly emberRadialOffsets: Float32Array;
  private readonly emberPhases: Float32Array;
  private readonly emberSpeeds: Float32Array;
  private readonly emberLengths: Float32Array;
  private readonly emberWidths: Float32Array;
  private readonly emberHotWeights: Float32Array;
  private readonly emberWobbleFreqs: Float32Array;
  private readonly emberWobbleAmps: Float32Array;
  private readonly emberAlphaScales: Float32Array;

  // Pre-allocated scratch math objects for zero-GC update()
  private readonly scratchCoreColor = new THREE.Color();
  private readonly scratchMidColor = new THREE.Color();
  private readonly scratchLeadColor = new THREE.Color();
  private readonly scratchWakeColor = new THREE.Color();
  private readonly scratchEmberCoreColor = new THREE.Color();
  private readonly scratchEmberTailColor = new THREE.Color();
  private readonly scratchLightColor = new THREE.Color();
  private readonly scratchEmberTint = new THREE.Color();
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchDir = new THREE.Vector3();
  private readonly scratchScale = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchMatrix = new THREE.Matrix4();

  // Internal state
  private clockSec = 0;
  private disposed = false;
  private currentHeat = 0;
  private currentMach = 0;
  private currentCorridor: EntryCorridorStatus = 'OPTIMAL';
  private currentBlackout = false;
  private currentShockConeAngleRad = computeShockConeAngleRad(0);
  private currentFlicker = 0;

  constructor(emberCount = REENTRY_PLASMA_DEFAULT_EMBER_COUNT) {
    const safeCount = Number.isFinite(emberCount)
      ? Math.round(clamp(emberCount, MIN_EMBER_COUNT, MAX_EMBER_COUNT))
      : REENTRY_PLASMA_DEFAULT_EMBER_COUNT;
    this.emberCount = safeCount;

    this.root = new THREE.Group();
    this.root.name = 'ReentryPlasmaVisual';
    this.root.visible = false;

    // 1. Inner white-amber compression nose shell (blunt flare guarantees r >= 1.65m for z > -2.5)
    this.innerGeo = createBowShockShellGeometry(28, 12, 0.22, 0.34);
    this.innerMaterial = new THREE.ShaderMaterial({
      vertexShader: REENTRY_INNER_SHELL_VERT,
      fragmentShader: REENTRY_INNER_SHELL_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uHeat: { value: 0 },
        uMach: { value: 0 },
        uBlackout: { value: 0 },
        uFlicker: { value: 0 },
        uCoreColor: { value: PALETTE_OPTIMAL.coreLow.clone() },
        uMidColor: { value: PALETTE_OPTIMAL.midLow.clone() },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.innerShellMesh = new THREE.Mesh(this.innerGeo, this.innerMaterial);
    this.innerShellMesh.name = 'ReentryInnerBowShock';
    this.innerShellMesh.position.set(0, -0.06, INNER_NOSE_Z);
    // Above expeditionSky mesosphere veil (20), helmetVisor (10), and canopyGlass (4).
    this.innerShellMesh.renderOrder = 24;
    this.innerShellMesh.frustumCulled = false;
    this.innerShellMesh.visible = false;

    // 2. Outer vermilion-to-violet ionization slipstream sheath
    this.outerGeo = createBowShockShellGeometry(28, 14, 0.26, 0.38);
    this.outerMaterial = new THREE.ShaderMaterial({
      vertexShader: REENTRY_OUTER_SHELL_VERT,
      fragmentShader: REENTRY_OUTER_SHELL_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uHeat: { value: 0 },
        uMach: { value: 0 },
        uBlackout: { value: 0 },
        uFlicker: { value: 0 },
        uLeadingColor: { value: PALETTE_OPTIMAL.leadLow.clone() },
        uWakeColor: { value: PALETTE_OPTIMAL.wakeLow.clone() },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.outerShellMesh = new THREE.Mesh(this.outerGeo, this.outerMaterial);
    this.outerShellMesh.name = 'ReentryOuterIonSheath';
    this.outerShellMesh.position.set(0, -0.06, OUTER_NOSE_Z);
    this.outerShellMesh.renderOrder = 25;
    this.outerShellMesh.frustumCulled = false;
    this.outerShellMesh.visible = false;

    // 3. Trailing incandescent ember streaks (single InstancedMesh draw call)
    const emberGeo = new THREE.CylinderGeometry(0.010, 0.028, 1.0, 6, 1, false);
    // Cylinder top (+Y, uv.y=1) maps to +Z (aft tail); bottom (-Y, uv.y=0) maps to -Z (hot nose head).
    emberGeo.rotateX(Math.PI * 0.5);
    this.emberGeo = emberGeo;

    this.emberAlphaArray = new Float32Array(safeCount);
    this.emberAlphaAttr = new THREE.InstancedBufferAttribute(this.emberAlphaArray, 1);
    this.emberAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.emberGeo.setAttribute('aAlpha', this.emberAlphaAttr);

    this.emberMaterial = new THREE.ShaderMaterial({
      vertexShader: REENTRY_EMBER_VERT,
      fragmentShader: REENTRY_EMBER_FRAG,
      uniforms: {
        uHeat: { value: 0 },
        uEmberCore: { value: PALETTE_OPTIMAL.emberCore.clone() },
        uEmberTail: { value: PALETTE_OPTIMAL.emberTail.clone() },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.emberMesh = new THREE.InstancedMesh(this.emberGeo, this.emberMaterial, safeCount);
    this.emberMesh.name = 'ReentryEmberStreaks';
    this.emberMesh.renderOrder = 26;
    this.emberMesh.frustumCulled = false;
    this.emberMesh.visible = false;

    this.emberAngles = new Float32Array(safeCount);
    this.emberRadialOffsets = new Float32Array(safeCount);
    this.emberPhases = new Float32Array(safeCount);
    this.emberSpeeds = new Float32Array(safeCount);
    this.emberLengths = new Float32Array(safeCount);
    this.emberWidths = new Float32Array(safeCount);
    this.emberHotWeights = new Float32Array(safeCount);
    this.emberWobbleFreqs = new Float32Array(safeCount);
    this.emberWobbleAmps = new Float32Array(safeCount);
    this.emberAlphaScales = new Float32Array(safeCount);

    let seed = 0xd8a79c31 >>> 0;
    const nextRand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < safeCount; i++) {
      this.emberAngles[i] = (i / safeCount) * TAU + (nextRand() - 0.5) * 0.28;
      this.emberRadialOffsets[i] = 0.58 + nextRand() * 0.50;
      this.emberPhases[i] = nextRand();
      this.emberSpeeds[i] = 0.68 + nextRand() * 0.98;
      this.emberLengths[i] = 0.36 + nextRand() * 1.22;
      this.emberWidths[i] = 0.45 + nextRand() * 0.72;
      this.emberHotWeights[i] = nextRand();
      this.emberWobbleFreqs[i] = 7.0 + nextRand() * 11.0;
      this.emberWobbleAmps[i] = 0.04 + nextRand() * 0.14;
      this.emberAlphaScales[i] = 0.45 + nextRand() * 0.55;

      this.scratchEmberTint.setRGB(1, 0.85, 0.7);
      this.emberMesh.setColorAt(i, this.scratchEmberTint);
      this.emberAlphaArray[i] = 0;
      this.emberMesh.setMatrixAt(i, this.scratchMatrix);
    }
    if (this.emberMesh.instanceColor) {
      this.emberMesh.instanceColor.needsUpdate = true;
    }
    this.emberMesh.instanceMatrix.needsUpdate = true;

    // 4. Pulsing cockpit plasma glow light
    this.cockpitLight = new THREE.PointLight(0xff7b29, 0, LIGHT_DISTANCE, LIGHT_DECAY);
    this.cockpitLight.name = 'ReentryCockpitGlowLight';
    this.cockpitLight.position.set(LIGHT_POS_X, LIGHT_POS_Y, LIGHT_POS_Z);
    this.cockpitLight.visible = false;

    this.root.add(this.innerShellMesh, this.outerShellMesh, this.emberMesh, this.cockpitLight);
  }

  public isVisible(): boolean {
    return this.root.visible;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public getShockConeAngleRad(): number {
    return this.currentShockConeAngleRad;
  }

  public getLightIntensity(): number {
    return this.cockpitLight.intensity;
  }

  public getStats(out?: ReentryPlasmaStats): ReentryPlasmaStats {
    if (out) {
      out.visible = this.root.visible;
      out.heatFactor = this.currentHeat;
      out.machNumber = this.currentMach;
      out.corridorStatus = this.currentCorridor;
      out.isVhfBlackout = this.currentBlackout;
      out.shockConeAngleRad = this.currentShockConeAngleRad;
      out.flicker = this.currentFlicker;
      out.lightIntensity = this.cockpitLight.intensity;
      out.emberCount = this.emberCount;
      return out;
    }
    return {
      visible: this.root.visible,
      heatFactor: this.currentHeat,
      machNumber: this.currentMach,
      corridorStatus: this.currentCorridor,
      isVhfBlackout: this.currentBlackout,
      shockConeAngleRad: this.currentShockConeAngleRad,
      flicker: this.currentFlicker,
      lightIntensity: this.cockpitLight.intensity,
      emberCount: this.emberCount,
    };
  }

  /**
   * Update plasma bow shock shells, trailing embers, and cockpit glow light in place
   * with strictly zero heap allocations per frame.
   */
  public update(input: ReentryPlasmaInput): void {
    if (this.disposed) return;

    const heat = clamp(sanitizeFinite(input.heatFactor, 0), 0, 1);
    const mach = Math.max(0, sanitizeFinite(input.machNumber, 0));
    const corridor: EntryCorridorStatus =
      input.corridorStatus === 'STEEP' || input.corridorStatus === 'SHALLOW'
        ? input.corridorStatus
        : 'OPTIMAL';
    const isBlackout = input.isVhfBlackout === true;
    const blackoutFactor = isBlackout ? 1 : 0;
    const cockpitVisible = input.cockpitVisible !== false;
    const safeDt = clamp(sanitizeFinite(input.dt, 1 / 60), 0, 0.25);

    if (typeof input.simTime === 'number' && Number.isFinite(input.simTime)) {
      this.clockSec = input.simTime;
    } else {
      this.clockSec += safeDt;
    }

    this.currentHeat = heat;
    this.currentMach = mach;
    this.currentCorridor = corridor;
    this.currentBlackout = isBlackout;
    const coneAngleRad = computeShockConeAngleRad(mach);
    this.currentShockConeAngleRad = coneAngleRad;

    if (heat <= REENTRY_PLASMA_HEAT_THRESHOLD) {
      this.currentFlicker = 0;
      this.root.visible = false;
      this.innerShellMesh.visible = false;
      this.outerShellMesh.visible = false;
      this.emberMesh.visible = false;
      this.cockpitLight.visible = false;
      this.cockpitLight.intensity = 0;
      setUniformIfChanged(this.innerMaterial.uniforms.uHeat, 0);
      setUniformIfChanged(this.outerMaterial.uniforms.uHeat, 0);
      setUniformIfChanged(this.emberMaterial.uniforms.uHeat, 0);
      return;
    }

    this.root.visible = true;
    this.innerShellMesh.visible = true;
    this.outerShellMesh.visible = true;
    this.emberMesh.visible = true;

    const heatTemp = smoothstep(REENTRY_PLASMA_HEAT_THRESHOLD, 0.96, heat);
    const machBoost = smoothstep(1.0, 6.0, mach);
    const palette = getCorridorPalette(corridor);

    // Deterministic multi-harmonic flicker amplified during STEEP corridor & VHF blackout.
    const t = this.clockSec;
    const flickerFreq = 11.0 + machBoost * 6.0 + blackoutFactor * 14.0;
    const rawFlicker =
      0.5 +
      0.30 * Math.sin(t * flickerFreq) +
      0.20 * Math.sin(t * flickerFreq * 1.73 + 1.37);
    const corridorFlickerAmp = corridor === 'STEEP' ? 0.34 : corridor === 'SHALLOW' ? 0.16 : 0.24;
    const flickerAmp = clamp(corridorFlickerAmp + blackoutFactor * 0.22, 0, 0.65);
    const flicker = (rawFlicker * 2.0 - 1.0) * flickerAmp * heatTemp;
    this.currentFlicker = flicker;

    // Color temperature blending (zero allocation via scratch Colors).
    this.scratchCoreColor.lerpColors(palette.coreLow, palette.coreHigh, heatTemp);
    this.scratchMidColor.lerpColors(palette.midLow, palette.midHigh, heatTemp);
    this.scratchLeadColor.lerpColors(palette.leadLow, palette.leadHigh, heatTemp);
    this.scratchWakeColor.lerpColors(palette.wakeLow, palette.wakeHigh, heatTemp);
    this.scratchEmberCoreColor.copy(palette.emberCore);
    this.scratchEmberTailColor.copy(palette.emberTail);
    this.scratchLightColor.lerpColors(palette.lightLow, palette.lightHigh, heatTemp);

    if (isBlackout) {
      this.scratchWakeColor.lerp(BLACKOUT_WAKE_TINT, 0.62);
      this.scratchLightColor.lerp(BLACKOUT_LIGHT_TINT, 0.22);
    }

    // Shock cone opening angle -> physical shell radius & axial elongation.
    // Blunt-flared radius pulls the rim slightly into the 84-deg 1P windshield periphery while
    // keeping both shells strictly >= 1.70m from centerline for all z > -2.5.
    const tanCone = Math.tan(coneAngleRad);
    const innerRadius = 2.52 + 2.0 * tanCone;
    const innerLength = 5.2 + 0.85 * heat + 0.08 * clamp(mach, 0, 14);
    this.innerShellMesh.scale.set(innerRadius, innerRadius * 0.92, innerLength);

    const outerRadius = innerRadius * (1.20 + 0.06 * blackoutFactor);
    const outerLength = 7.8 + 2.4 * heat + 0.22 * clamp(mach, 0, 14);
    this.outerShellMesh.scale.set(outerRadius, outerRadius * 0.92, outerLength);

    // Update shader uniforms without redundant dirty flags.
    const innerUniforms = this.innerMaterial.uniforms;
    setUniformIfChanged(innerUniforms.uTime, t);
    setUniformIfChanged(innerUniforms.uHeat, heat);
    setUniformIfChanged(innerUniforms.uMach, mach);
    setUniformIfChanged(innerUniforms.uBlackout, blackoutFactor);
    setUniformIfChanged(innerUniforms.uFlicker, flicker);
    (innerUniforms.uCoreColor.value as THREE.Color).copy(this.scratchCoreColor);
    (innerUniforms.uMidColor.value as THREE.Color).copy(this.scratchMidColor);

    const outerUniforms = this.outerMaterial.uniforms;
    setUniformIfChanged(outerUniforms.uTime, t);
    setUniformIfChanged(outerUniforms.uHeat, heat);
    setUniformIfChanged(outerUniforms.uMach, mach);
    setUniformIfChanged(outerUniforms.uBlackout, blackoutFactor);
    setUniformIfChanged(outerUniforms.uFlicker, flicker);
    (outerUniforms.uLeadingColor.value as THREE.Color).copy(this.scratchLeadColor);
    (outerUniforms.uWakeColor.value as THREE.Color).copy(this.scratchWakeColor);

    const emberUniforms = this.emberMaterial.uniforms;
    setUniformIfChanged(emberUniforms.uHeat, heat);
    (emberUniforms.uEmberCore.value as THREE.Color).copy(this.scratchEmberCoreColor);
    (emberUniforms.uEmberTail.value as THREE.Color).copy(this.scratchEmberTailColor);

    // Update trailing incandescent ember streaks curling cleanly outside the canopy exclusion zone.
    const emberTravelSpeed = (1.15 + heat * 1.45 + machBoost * 1.3) * (1.0 + blackoutFactor * 0.24);
    const emberTrailSpan = innerLength * 1.15;
    const streakLenBase = 0.48 + heat * 0.68 + machBoost * 0.82;
    const radialSlope = (innerRadius * 0.72) / Math.max(innerLength, 1.0);
    const activeEmberWeight = smoothstep(REENTRY_PLASMA_HEAT_THRESHOLD, 0.40, heat);
    // Include 0.19m margin (1.84m) with conservative 0.075*width envelope so emberMinWallR >= 1.76m.
    const minWallClearR = REENTRY_CANOPY_EXCLUSION_RADIUS_M + 0.19;

    for (let i = 0; i < this.emberCount; i++) {
      let phase = this.emberPhases[i] + safeDt * emberTravelSpeed * this.emberSpeeds[i];
      phase -= Math.floor(phase);
      this.emberPhases[i] = phase;

      const angle =
        this.emberAngles[i] +
        Math.sin(t * (1.8 + 0.3 * (i % 5)) + phase * TAU + i * 0.73) * (0.06 + 0.12 * phase);
      const axialDist = phase * emberTrailSpan;
      const shellNorm = Math.pow(Math.max(phase, 0.02), 0.62);
      const radialBase =
        innerRadius * (0.48 + 0.56 * shellNorm) * this.emberRadialOffsets[i];
      const wobble =
        Math.sin(phase * this.emberWobbleFreqs[i] - t * 9.5 + i * 1.9) *
        this.emberWobbleAmps[i] *
        (0.45 + 0.9 * phase);
      const r = radialBase + wobble;

      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const width = this.emberWidths[i] * (0.72 + 0.30 * heat);
      const length = streakLenBase * this.emberLengths[i];
      const halfLen = length * 0.5;
      const wallRadius = 0.075 * width;
      const emberZ = INNER_NOSE_Z + 0.25 + axialDist;
      let px = cosA * r;
      let py = sinA * r * 0.86 - 0.06;

      // Align streak tangent outward along the shock cone slope and aft (+Z) BEFORE clamping
      // so the fore-tip (-halfLen), aft-tip (+halfLen), and tilted cylinder wall are all guarded.
      this.scratchDir.set(cosA * radialSlope, sinA * radialSlope * 0.86, 1.0).normalize();
      const dx = this.scratchDir.x;
      const dy = this.scratchDir.y;
      const dz = this.scratchDir.z;
      const dxy = Math.hypot(dx, dy);

      // Account for the tilted fore-cap extent in Z plus a 0.02m slack margin.
      const zEnter = REENTRY_CANOPY_EXCLUSION_Z - wallRadius * dxy - 0.02;
      const foreZ = emberZ - dz * halfLen;
      const aftZ = emberZ + dz * halfLen;
      const guardBlend = smoothstep(zEnter - 0.90, zEnter, aftZ);
      if (guardBlend > 0) {
        const minClearCenterR = minWallClearR + wallRadius;
        if (dxy > 1e-6) {
          // Sub-segment s in [s0, 1] overlapping z >= zEnter; s0 = -1 checks full cylinder including p_fore.
          const s0 =
            foreZ >= zEnter
              ? -1.0
              : clamp((zEnter - emberZ) / Math.max(dz * halfLen, 1e-6), -1.0, 1.0);
          const ux = dx / dxy;
          const uy = dy / dxy;
          const vx = -uy;
          const vy = ux;
          const cPerp = px * vx + py * vy;
          if (Math.abs(cPerp) < minClearCenterR) {
            // Because cPar(s) increases strictly with s along +u, ensuring cPar(s0) >= reqPar0
            // guarantees hypot(p_xy(s)) >= minClearCenterR across every point on [s0, 1] (fore, mid, aft).
            const p0x = px + dx * halfLen * s0;
            const p0y = py + dy * halfLen * s0;
            const cPar0 = p0x * ux + p0y * uy;
            const reqPar0 = Math.sqrt(minClearCenterR * minClearCenterR - cPerp * cPerp);
            if (cPar0 < reqPar0) {
              const shift = (reqPar0 - cPar0) * guardBlend;
              px += ux * shift;
              py += uy * shift;
            }
          }
        } else {
          const curR = Math.hypot(px, py);
          if (curR < minClearCenterR) {
            const targetR = curR + (minClearCenterR - curR) * guardBlend;
            if (curR > 1e-4) {
              const s = targetR / curR;
              px *= s;
              py *= s;
            } else {
              px = cosA * targetR;
              py = sinA * targetR;
            }
          }
        }
      }

      this.scratchPos.set(px, py, emberZ);
      this.scratchQuat.setFromUnitVectors(FORWARD_Z_AXIS, this.scratchDir);

      this.scratchScale.set(width, width, length);
      this.scratchMatrix.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.emberMesh.setMatrixAt(i, this.scratchMatrix);

      const lifeEnvelope = Math.sin(phase * Math.PI);
      const sparkPulse = 0.78 + 0.22 * Math.sin(t * 24.0 + i * 3.17);
      this.emberAlphaArray[i] = clamp(
        lifeEnvelope * lifeEnvelope * activeEmberWeight * this.emberAlphaScales[i] * sparkPulse,
        0,
        1
      );

      const hotW = this.emberHotWeights[i];
      if (isBlackout && hotW > 0.74) {
        this.scratchEmberTint.lerpColors(this.scratchEmberCoreColor, BLACKOUT_WAKE_TINT, 0.55);
      } else {
        this.scratchEmberTint.lerpColors(this.scratchEmberTailColor, this.scratchEmberCoreColor, hotW);
      }
      this.emberMesh.setColorAt(i, this.scratchEmberTint);
    }

    this.emberMesh.instanceMatrix.needsUpdate = true;
    this.emberAlphaAttr.needsUpdate = true;
    if (this.emberMesh.instanceColor) {
      this.emberMesh.instanceColor.needsUpdate = true;
    }

    // Pulsing cockpit plasma glow light.
    if (cockpitVisible) {
      const blackoutBoost = isBlackout ? 1.16 : 1.0;
      const baseIntensity =
        heatTemp * 2.4 * palette.lightScale * (1.0 + 0.18 * machBoost) * blackoutBoost;
      const pulsedIntensity = Math.max(0, baseIntensity * (1.0 + flicker * 0.55));
      this.cockpitLight.visible = true;
      this.cockpitLight.color.copy(this.scratchLightColor);
      this.cockpitLight.intensity = pulsedIntensity;
    } else {
      this.cockpitLight.visible = false;
      this.cockpitLight.intensity = 0;
    }
  }

  /**
   * Hide plasma effects and reset timers/intensity without reallocating resources.
   */
  public reset(): void {
    if (this.disposed) return;
    this.clockSec = 0;
    this.currentHeat = 0;
    this.currentMach = 0;
    this.currentCorridor = 'OPTIMAL';
    this.currentBlackout = false;
    this.currentShockConeAngleRad = computeShockConeAngleRad(0);
    this.currentFlicker = 0;
    this.root.visible = false;
    this.innerShellMesh.visible = false;
    this.outerShellMesh.visible = false;
    this.emberMesh.visible = false;
    this.cockpitLight.visible = false;
    this.cockpitLight.intensity = 0;
    setUniformIfChanged(this.innerMaterial.uniforms.uHeat, 0);
    setUniformIfChanged(this.outerMaterial.uniforms.uHeat, 0);
    setUniformIfChanged(this.emberMaterial.uniforms.uHeat, 0);
  }

  /**
   * Idempotently dispose all geometries and materials and silence the glow light.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.root.visible = false;
    this.innerShellMesh.visible = false;
    this.outerShellMesh.visible = false;
    this.emberMesh.visible = false;
    this.cockpitLight.visible = false;
    this.cockpitLight.intensity = 0;

    this.innerGeo.dispose();
    this.outerGeo.dispose();
    this.emberGeo.dispose();
    this.innerMaterial.dispose();
    this.outerMaterial.dispose();
    this.emberMaterial.dispose();
    this.emberMesh.dispose();

    this.root.remove(this.innerShellMesh, this.outerShellMesh, this.emberMesh, this.cockpitLight);
  }
}
