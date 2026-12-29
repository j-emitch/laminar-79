import { describe, expect, it } from 'vitest';
import {
  SSS_FUNCTION_SIGNATURES,
  SUBSURFACE_SCATTER_GLSL,
} from '../src/render/subsurfaceShaders';

const GLSL_RESERVED_WORDS = ['active', 'input', 'output', 'filter', 'sample', 'half', 'fixed'] as const;

function stripGlslComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

function normalizeWs(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+,/g, ',').trim();
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

type Vec3 = [number, number, number];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function sssSafePow(base: number, exponent: number): number {
  const b = Math.max(base, 0);
  const e = Math.max(exponent, 0);
  return b > 1e-5 ? Math.pow(Math.max(b, 1e-5), e) : 0;
}

function evalSssWrapDiffuse(N: Vec3, L: Vec3, wrapAmount: number): number {
  const w = clamp(wrapAmount, 0, 1);
  const denom = (1 + w) * (1 + w);
  return Math.max((dot3(N, L) + w) / denom, 0);
}

function evalSssForwardScatter(N: Vec3, V: Vec3, L: Vec3, distortion: number, power: number): number {
  const raw: Vec3 = [L[0] + N[0] * distortion, L[1] + N[1] * distortion, L[2] + N[2] * distortion];
  const d = len3(raw);
  const transDir: Vec3 = d > 1e-4 ? [raw[0] / d, raw[1] / d, raw[2] / d] : L;
  const vDot = clamp(dot3(V, [-transDir[0], -transDir[1], -transDir[2]]), 0, 1);
  return sssSafePow(vDot, Math.max(power, 0.25));
}

function evalSssBeerLambert(sigma: Vec3, thickness: number): Vec3 {
  const t = Math.max(thickness, 0);
  return [
    Math.exp(-Math.max(sigma[0], 0) * t),
    Math.exp(-Math.max(sigma[1], 0) * t),
    Math.exp(-Math.max(sigma[2], 0) * t),
  ];
}

function evalSssSchlickFresnel(ndotv: number, f0: number, power: number): number {
  const safeF0 = clamp(f0, 0, 1);
  const m = clamp(1 - clamp(ndotv, 0, 1), 0, 1);
  return clamp(safeF0 + (1 - safeF0) * sssSafePow(m, Math.max(power, 1)), 0, 1);
}

function evalSssSchlickFresnelRough(ndotv: number, f0: number, roughness: number, power: number): number {
  const safeF0 = clamp(f0, 0, 1);
  const maxF = Math.max(1 - clamp(roughness, 0, 1), safeF0);
  const m = clamp(1 - clamp(ndotv, 0, 1), 0, 1);
  return clamp(safeF0 + (maxF - safeF0) * sssSafePow(m, Math.max(power, 1)), 0, 1);
}

function evalGlacierIceSSS(
  N: Vec3,
  V: Vec3,
  L: Vec3,
  sunColor: Vec3,
  thickness: number,
  creviceMask: number,
  sunVis: number,
  auroraIntensity: number
): Vec3 {
  const safeVis = clamp(sunVis, 0, 1);
  const litGate = mix(0.3, 1.0, safeVis);
  const safeCrevice = clamp(creviceMask, 0, 1);
  const iceTrans = evalSssBeerLambert([1.9, 0.34, 0.16], thickness);
  const aquaScatter: Vec3 = [
    mix(0.06, 0.18, safeCrevice),
    mix(0.56, 0.92, safeCrevice),
    mix(0.72, 0.98, safeCrevice),
  ];
  const scatterTint: Vec3 = [
    mix(aquaScatter[0], aquaScatter[0] * (0.45 + 0.85 * iceTrans[0]), 0.75),
    mix(aquaScatter[1], aquaScatter[1] * (0.45 + 0.85 * iceTrans[1]), 0.75),
    mix(aquaScatter[2], aquaScatter[2] * (0.45 + 0.85 * iceTrans[2]), 0.75),
  ];
  const wrapTerm = evalSssWrapDiffuse(N, L, 0.42);
  const forwardTerm = evalSssForwardScatter(N, V, L, 0.35, 3.0);
  const ndotv = clamp(dot3(N, V), 0, 1);
  const iceFresnel = evalSssSchlickFresnel(ndotv, 0.018, 3.0);
  const rimDelta = Math.max(iceFresnel - 0.018, 0);
  const thinGlow = mix(0.1, 1.0, clamp(iceTrans[1], 0, 1));
  const sssFactor = forwardTerm * 0.62 * thinGlow + wrapTerm * 0.26 * (0.4 + 0.6 * safeCrevice);
  const aur = clamp(auroraIntensity, 0, 1.5) * 0.34;
  return [
    scatterTint[0] * sssFactor * sunColor[0] * litGate + rimDelta * (0.28 * (0.28 + 0.42 * litGate) + 0.14 * aur),
    scatterTint[1] * sssFactor * sunColor[1] * litGate + rimDelta * (0.92 * (0.28 + 0.42 * litGate) + 0.9 * aur),
    scatterTint[2] * sssFactor * sunColor[2] * litGate + rimDelta * (1.0 * (0.28 + 0.42 * litGate) + 0.68 * aur),
  ];
}

function evalFoliageTranslucencySSS(
  N: Vec3,
  V: Vec3,
  L: Vec3,
  albedo: Vec3,
  sunColor: Vec3,
  thickness: number,
  heightFrac: number,
  branchAO: number,
  sunVis: number
): Vec3 {
  const safeVis = clamp(sunVis, 0, 1);
  const crownMask = clamp(heightFrac, 0, 1) * clamp(branchAO, 0, 1);
  const leafTrans = evalSssBeerLambert([0.85, 0.3, 1.75], thickness);
  const chlorophyll: Vec3 = [
    mix(albedo[0], 0.52, 0.56),
    mix(albedo[1], 0.86, 0.56),
    mix(albedo[2], 0.16, 0.56),
  ];
  const sunBounce = 0.22 * evalSssWrapDiffuse(N, L, 0.38) + 0.68 * evalSssForwardScatter(N, V, L, 0.28, 3.0);
  const gain = sunBounce * crownMask * safeVis;
  return [
    chlorophyll[0] * leafTrans[0] * sunColor[0] * gain,
    chlorophyll[1] * leafTrans[1] * sunColor[1] * gain,
    chlorophyll[2] * leafTrans[2] * sunColor[2] * gain,
  ];
}

function evalWaveCrestBeerLambertSSS(
  N: Vec3,
  V: Vec3,
  L: Vec3,
  sunColor: Vec3,
  shallowTint: Vec3,
  depth: number,
  crestHeight: number,
  sunVis: number
): Vec3 {
  const safeVis = clamp(sunVis, 0, 1);
  const litGate = mix(0.28, 1.0, safeVis);
  const waterSigma: Vec3 = [0.42, 0.14, 0.065];
  const safeDepth = Math.max(depth, 0);
  const safeCrest = Math.max(crestHeight, 0);
  const depthTrans = evalSssBeerLambert(waterSigma, safeDepth);
  const crestMask = smoothstep(0.12, 1.35, safeCrest);
  const crestChord = Math.max(0.35, 2.4 - clamp(safeCrest, 0, 1.9));
  const crestTrans = evalSssBeerLambert(waterSigma, crestChord * 1.15);
  const shallowW = clamp(depthTrans[1] * 0.85, 0, 1);
  const oceanTint: Vec3 = [
    mix(0.04, shallowTint[0], shallowW),
    mix(0.5, shallowTint[1], shallowW),
    mix(0.58, shallowTint[2], shallowW),
  ];
  const forwardSharp = evalSssForwardScatter(N, V, L, 0.42, 3.0);
  const forwardBroad = evalSssForwardScatter(N, V, L, 0.62, 1.8);
  const energy = crestMask * (0.34 + 0.56 * forwardBroad) + forwardSharp * (0.2 + 0.55 * crestMask) + depthTrans[0] * 0.24;
  const g = energy * litGate;
  return [
    oceanTint[0] * mix(0.35, crestTrans[0], 0.55) * sunColor[0] * g,
    oceanTint[1] * mix(0.65, crestTrans[1], 0.55) * sunColor[1] * g,
    oceanTint[2] * mix(0.78, crestTrans[2], 0.55) * sunColor[2] * g,
  ];
}

function evalMagmaCrustGlowSSS(
  N: Vec3,
  V: Vec3,
  crustThickness: number,
  crackMask: number,
  pulse: number,
  emberIntensity: number
): Vec3 {
  const safeEmber = clamp(emberIntensity, 0, 2);
  const safePulse = Math.max(pulse, 0);
  const safeThick = Math.max(crustThickness, 0);
  const safeCrack = clamp(crackMask, 0, 1);
  const crustTrans = evalSssBeerLambert([1.15, 2.4, 4.8], safeThick);
  const subsurfaceBleed = 1 - smoothstep(0.12, 1.15, safeThick);
  const heat = clamp((safeCrack * 0.88 + subsurfaceBleed * 0.48) * safePulse, 0, 1.35);
  const t1 = smoothstep(0.08, 0.42, heat);
  const t2 = smoothstep(0.38, 0.78, heat);
  const t3 = smoothstep(0.76, 1.18, heat);
  let r = mix(0.42, 1.08, t1);
  let g = mix(0.05, 0.22, t1);
  let b = mix(0.01, 0.02, t1);
  r = mix(r, 1.44, t2);
  g = mix(g, 0.62, t2);
  b = mix(b, 0.1, t2);
  r = mix(r, 1.78, t3);
  g = mix(g, 1.2, t3);
  b = mix(b, 0.38, t3);
  const ndotv = clamp(dot3(N, V), 0, 1);
  const edgeBoost = 0.78 + 0.38 * evalSssSchlickFresnel(ndotv, 0.04, 3.2);
  const mask = clamp(safeCrack + subsurfaceBleed * 0.52, 0, 1);
  const gain = mask * edgeBoost * safeEmber;
  return [
    r * mix(crustTrans[0] * 0.85, 1, safeCrack) * gain,
    g * mix(crustTrans[1] * 0.85, 1, safeCrack) * gain,
    b * mix(crustTrans[2] * 0.85, 1, safeCrack) * gain,
  ];
}

function evalSuitVisorFresnelRim(
  N: Vec3,
  V: Vec3,
  L: Vec3,
  skyRimColor: Vec3,
  accentColor: Vec3,
  roughness: number,
  iridescence: number,
  metalness: number
): Vec3 {
  const ndotv = clamp(dot3(N, V), 0, 1);
  const safeRough = clamp(roughness, 0, 1);
  const safeMetal = clamp(metalness, 0, 1);
  const f0 = mix(0.04, 0.58, safeMetal);
  const fresnelBroad = evalSssSchlickFresnelRough(ndotv, f0, safeRough, 3.0);
  const grazingDelta = Math.max(fresnelBroad - f0, 0);
  const edgePower = mix(4.6, 3.0, safeRough);
  const tightRim = sssSafePow(1 - ndotv, edgePower) * (1 - safeRough * 0.55);
  const filmPhase = (1 - ndotv) * 4.4 + 0.65;
  const irid: Vec3 = [
    0.5 + 0.5 * Math.cos(filmPhase * 2.1),
    0.5 + 0.5 * Math.cos(2.094 + filmPhase * 2.1),
    0.5 + 0.5 * Math.cos(4.188 + filmPhase * 2.1),
  ];
  const iridW = clamp(iridescence, 0, 1) * 0.68;
  const rimTint: Vec3 = [
    mix(mix(skyRimColor[0], accentColor[0], 0.32 + 0.24 * safeMetal), irid[0] * (0.55 + 0.45 * skyRimColor[0]), iridW),
    mix(mix(skyRimColor[1], accentColor[1], 0.32 + 0.24 * safeMetal), irid[1] * (0.55 + 0.45 * skyRimColor[1]), iridW),
    mix(mix(skyRimColor[2], accentColor[2], 0.32 + 0.24 * safeMetal), irid[2] * (0.55 + 0.45 * skyRimColor[2]), iridW),
  ];
  const sunLift = 0.38 + 0.62 * evalSssWrapDiffuse(N, L, 0.55);
  const rimAmp = grazingDelta * (0.48 + 0.42 * safeMetal) + tightRim * (0.42 + 0.32 * safeMetal);
  return [rimTint[0] * rimAmp * sunLift, rimTint[1] * rimAmp * sunLift, rimTint[2] * rimAmp * sunLift];
}

describe('Round 1 — SUBSURFACE_SCATTER_GLSL hygiene & Round 2 wiring contract', () => {
  const cleanGlsl = stripGlslComments(SUBSURFACE_SCATTER_GLSL);

  it('contains ZERO GLSL ES reserved words in code', () => {
    const reservedRe = new RegExp(`\\b(${GLSL_RESERVED_WORDS.join('|')})\\b`, 'g');
    const hits = cleanGlsl.match(reservedRe) ?? [];
    expect(hits).toEqual([]);
  });

  it('contains ZERO uniform declarations (zero dead uniforms)', () => {
    expect(/\buniform\s+/.test(cleanGlsl)).toBe(false);
  });

  it('contains ZERO inverted or equal-bound smoothstep(a, b, x) literals', () => {
    const smoothstepRe = /\bsmoothstep\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,/g;
    let count = 0;
    let m: RegExpExecArray | null;
    while ((m = smoothstepRe.exec(cleanGlsl)) !== null) {
      count++;
      const lo = Number(m[1]);
      const hi = Number(m[2]);
      expect(lo, `smoothstep(${m[1]}, ${m[2]}, ...) must satisfy lo < hi`).toBeLessThan(hi);
    }
    expect(count).toBeGreaterThanOrEqual(5);
  });

  it('routes every pow() call through sssSafePow and stays ES 1.00 / ES 3.00 portable', () => {
    const rawPowCalls = cleanGlsl.match(/\bpow\s*\(/g) ?? [];
    // Only sssSafePow itself invokes GLSL pow().
    expect(rawPowCalls.length).toBe(1);
    expect(/\b\d+\.\d*f\b/.test(cleanGlsl)).toBe(false);
    expect(/#version\b/.test(cleanGlsl)).toBe(false);
    expect(/\b(?:varying|attribute|texture2D|textureCube|gl_FragColor|gl_FragData|layout\s*\()\b/.test(cleanGlsl)).toBe(false);

    // Verify balanced braces and parentheses.
    let braceDepth = 0;
    let parenDepth = 0;
    for (const ch of cleanGlsl) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
      else if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth--;
      expect(braceDepth).toBeGreaterThanOrEqual(0);
      expect(parenDepth).toBeGreaterThanOrEqual(0);
    }
    expect(braceDepth).toBe(0);
    expect(parenDepth).toBe(0);
  });

  /**
   * Round 2 Shader Wiring Signatures (authoritative contract verified verbatim against GLSL):
   *
   * Vector space convention:
   * - N: unit outward surface normal
   * - V: unit surface-to-camera vector (= -viewDir from environmentBuilders/scenicLandmarks)
   * - L: unit surface-to-light vector (= normalize(uSunDir))
   *   so dot(V, -L) == dot(viewDir, uSunDir).
   *
   * Primitives:
   * - float sssSafePow(float base, float exponent)
   * - float evalSssWrapDiffuse(vec3 N, vec3 L, float wrapAmount)
   * - float evalSssForwardScatter(vec3 N, vec3 V, vec3 L, float distortion, float power)
   * - vec3 evalSssBeerLambert(vec3 sigma, float thickness)
   * - float evalSssSchlickFresnel(float ndotv, float f0, float power)
   * - float evalSssSchlickFresnelRough(float ndotv, float f0, float roughness, float power)
   *
   * Biome & Pilot helpers:
   * - vec3 evalGlacierIceSSS(vec3 N, vec3 V, vec3 L, vec3 sunColor, float thickness, float creviceMask, float sunVis, float auroraIntensity)
   * - vec3 evalFoliageTranslucencySSS(vec3 N, vec3 V, vec3 L, vec3 albedo, vec3 sunColor, float thickness, float heightFrac, float branchAO, float sunVis)
   * - vec3 evalWaveCrestBeerLambertSSS(vec3 N, vec3 V, vec3 L, vec3 sunColor, vec3 shallowTint, float depth, float crestHeight, float sunVis)
   * - vec3 evalMagmaCrustGlowSSS(vec3 N, vec3 V, float crustThickness, float crackMask, float pulse, float emberIntensity)
   * - vec3 evalSuitVisorFresnelRim(vec3 N, vec3 V, vec3 L, vec3 skyRimColor, vec3 accentColor, float roughness, float iridescence, float metalness)
   */
  it('documents and matches every exported function signature verbatim inside SUBSURFACE_SCATTER_GLSL', () => {
    const expectedKeys = [
      'sssSafePow',
      'evalSssWrapDiffuse',
      'evalSssForwardScatter',
      'evalSssBeerLambert',
      'evalSssSchlickFresnel',
      'evalSssSchlickFresnelRough',
      'evalGlacierIceSSS',
      'evalFoliageTranslucencySSS',
      'evalWaveCrestBeerLambertSSS',
      'evalMagmaCrustGlowSSS',
      'evalSuitVisorFresnelRim',
    ] as const;

    expect(Object.keys(SSS_FUNCTION_SIGNATURES)).toEqual(expectedKeys);

    const normalizedGlsl = normalizeWs(cleanGlsl);
    for (const key of expectedKeys) {
      const sig = SSS_FUNCTION_SIGNATURES[key];
      expect(normalizedGlsl, `missing signature: ${sig}`).toContain(`${sig} {`);
    }
  });

  it('preserves seawater RGB Beer-Lambert sigma matching environmentBuilders.ts', () => {
    expect(cleanGlsl).toContain('vec3(0.42, 0.14, 0.065)');
  });
});

describe('Round 1 — Analytical SSS & Fresnel physical invariants', () => {
  it('evalSssWrapDiffuse is energy-conserving across wrapAmount values', () => {
    const N: Vec3 = [0, 1, 0];
    // Integral of max(mu + w, 0) / (1 + w)^2 over mu in [-1, 1] equals 0.5 for every w in [0, 1].
    const steps = 2000;
    const dMu = 2 / steps;
    for (const w of [0, 0.25, 0.42, 0.75, 1.0]) {
      let integral = 0;
      for (let i = 0; i < steps; i++) {
        const mu = -1 + (i + 0.5) * dMu;
        const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
        integral += evalSssWrapDiffuse(N, [sinTheta, mu, 0], w) * dMu;
      }
      expect(integral).toBeCloseTo(0.5, 3);
    }
  });

  it('evalSssForwardScatter peaks looking into light and avoids NaN on degenerate L + N*distortion == 0', () => {
    const N: Vec3 = [0, 1, 0];
    const L: Vec3 = [0, -1, 0];
    const VIntoLight: Vec3 = [0, 1, 0];
    const VAway: Vec3 = [0, -1, 0];
    // Degenerate rawDir = L + N * 1.0 = (0, 0, 0) falls back cleanly to L.
    const deg = evalSssForwardScatter(N, VIntoLight, L, 1.0, 3.0);
    expect(Number.isFinite(deg)).toBe(true);
    expect(deg).toBeCloseTo(1.0, 5);
    expect(evalSssForwardScatter(N, VAway, L, 1.0, 3.0)).toBe(0);
  });

  it('exhibits physical spectral Beer-Lambert attenuation ordering for ice, foliage, water, and magma crust', () => {
    const ice = evalSssBeerLambert([1.9, 0.34, 0.16], 1.2);
    expect(ice[2]).toBeGreaterThan(ice[1]);
    expect(ice[1]).toBeGreaterThan(ice[0]);

    const foliage = evalSssBeerLambert([0.85, 0.3, 1.75], 1.2);
    expect(foliage[1]).toBeGreaterThan(foliage[0]);
    expect(foliage[0]).toBeGreaterThan(foliage[2]);

    const water = evalSssBeerLambert([0.42, 0.14, 0.065], 4.0);
    expect(water[2]).toBeGreaterThan(water[1]);
    expect(water[1]).toBeGreaterThan(water[0]);

    const magmaCrust = evalSssBeerLambert([1.15, 2.4, 4.8], 0.6);
    expect(magmaCrust[0]).toBeGreaterThan(magmaCrust[1]);
    expect(magmaCrust[1]).toBeGreaterThan(magmaCrust[2]);
  });

  it('produces physically sound Borealis ice, Calypso foliage, Vulcan magma, and pilot suit/visor responses', () => {
    const N: Vec3 = [0, 0, 1];
    const VFront: Vec3 = [0, 0, 1];
    const VGrazing: Vec3 = [0.985, 0, Math.sqrt(1 - 0.985 * 0.985)];
    const LBack: Vec3 = [0, 0, -1];
    const sun: Vec3 = [1.0, 0.96, 0.9];

    // Borealis glacier ice: turquoise forward glow (blue/green >> red) and brighter on thin edges.
    const iceThin = evalGlacierIceSSS(N, VFront, LBack, sun, 0.3, 0.8, 1.0, 0.4);
    const iceThick = evalGlacierIceSSS(N, VFront, LBack, sun, 4.0, 0.8, 1.0, 0.4);
    expect(iceThin[2]).toBeGreaterThan(iceThin[0]);
    expect(iceThin[1]).toBeGreaterThan(iceThin[0]);
    expect(iceThin[1]).toBeGreaterThan(iceThick[1]);

    // Calypso foliage: zero under full shadow, warm green-yellow backlit glow when sunlit.
    const leafLit = evalFoliageTranslucencySSS(N, VFront, LBack, [0.18, 0.48, 0.14], sun, 0.35, 0.9, 0.95, 1.0);
    const leafShadow = evalFoliageTranslucencySSS(N, VFront, LBack, [0.18, 0.48, 0.14], sun, 0.35, 0.9, 0.95, 0.0);
    expect(leafShadow).toEqual([0, 0, 0]);
    expect(leafLit[1]).toBeGreaterThan(leafLit[2]);
    expect(leafLit[1]).toBeGreaterThan(0.15);

    // Pelagia wave crests: turquoise backlit crests glow brighter than troughs; red absorbed faster in deeper water.
    const shallowTurq: Vec3 = [0.12, 0.88, 0.82];
    const waveCrest = evalWaveCrestBeerLambertSSS(N, VFront, LBack, sun, shallowTurq, 2.0, 1.3, 1.0);
    const waveTrough = evalWaveCrestBeerLambertSSS(N, VFront, LBack, sun, shallowTurq, 14.0, 0.0, 1.0);
    expect(waveCrest[2]).toBeGreaterThan(waveCrest[0]);
    expect(waveCrest[1]).toBeGreaterThan(waveCrest[0]);
    expect(waveCrest[1]).toBeGreaterThan(waveTrough[1]);

    // Vulcan magma: zero when disabled or thick cold rock; red subsurface bleed through thin crust.
    expect(evalMagmaCrustGlowSSS(N, VFront, 0.2, 1.0, 1.0, 0.0)).toEqual([0, 0, 0]);
    expect(evalMagmaCrustGlowSSS(N, VFront, 2.0, 0.0, 1.0, 1.0)).toEqual([0, 0, 0]);
    const magmaThin = evalMagmaCrustGlowSSS(N, VFront, 0.35, 0.0, 1.0, 1.0);
    expect(magmaThin[0]).toBeGreaterThan(magmaThin[1]);
    expect(magmaThin[1]).toBeGreaterThan(magmaThin[2]);

    // Pilot suit / iridescent visor Fresnel rim: strictly 0 head-on, bright crisp edge at grazing angle.
    const visorFront = evalSuitVisorFresnelRim(N, VFront, [0, 1, 0], [0.7, 0.85, 1.0], [1.0, 0.55, 0.2], 0.42, 0.92, 0.7);
    const visorEdge = evalSuitVisorFresnelRim(N, VGrazing, [0, 1, 0], [0.7, 0.85, 1.0], [1.0, 0.55, 0.2], 0.42, 0.92, 0.7);
    expect(visorFront).toEqual([0, 0, 0]);
    expect(visorEdge[0] + visorEdge[1] + visorEdge[2]).toBeGreaterThan(0.2);
    expect(visorEdge.every((c) => Number.isFinite(c) && c >= 0)).toBe(true);
  });
});
