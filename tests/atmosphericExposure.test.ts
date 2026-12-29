import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AERIAL_FOG_GLSL,
  AERIAL_FOG_MAX_HEIGHT_EXPONENT,
  AERIAL_FOG_MIN_HEIGHT_EXPONENT,
  AERIAL_FOG_TAYLOR_THRESHOLD,
  DEFAULT_AERIAL_FOG_SCALE_HEIGHT,
  aerialFogHgPhase,
  evalAerialFogScatterWeight,
  evalAerialHeightFactor,
  evalAerialOpticalDepth,
  evalDualLobeMie,
} from '../src/render/atmosphericFog';
import {
  AUTO_EXPOSURE_BASELINE,
  AUTO_EXPOSURE_MAX,
  AUTO_EXPOSURE_MIN,
  AUTO_EXPOSURE_TAU_BRIGHT,
  AUTO_EXPOSURE_TAU_DARK,
  AutoExposureController,
  computeAutoExposureEv100,
  computeAutoExposureTarget,
  computeClimateAlbedoBrightness,
  createAutoExposureInput,
  ev100ToExposure,
  hexColorToLinearLuma,
  stepAutoExposure,
} from '../src/render/autoExposure';
import { getClimatePreset } from '../src/sim/climate';

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function findInvertedSmoothsteps(glsl: string): string[] {
  const hits: string[] = [];
  const re = /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(glsl)) !== null) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= b) hits.push(m[0]);
  }
  return hits;
}

describe('atmosphericFog (Pillar 10)', () => {
  it('passes static GLSL ES hygiene (0 reserved words, 0 inverted smoothsteps, 0 dead uniforms, balanced syntax)', () => {
    const glsl = stripGlslComments(AERIAL_FOG_GLSL);
    const forbiddenRe = /\b(active|input|output|filter|sample|half|fixed)\b/g;
    const reservedHits = glsl.match(forbiddenRe) ?? [];
    expect(reservedHits).toEqual([]);
    expect(findInvertedSmoothsteps(glsl)).toEqual([]);
    expect(glsl).not.toMatch(/\buniform\b/);
    // Must not collide with SKY_SCATTER_GLSL's hgPhase helper name
    expect(glsl).not.toMatch(/\bfloat\s+hgPhase\s*\(/);
    expect(glsl).toContain('aerialFogHgPhase');
    expect(glsl).toContain('evalDualLobeMie');
    expect(glsl).toContain('evalAerialHeightFactor');
    expect(glsl).toContain('evalAerialOpticalDepth');
    expect(glsl).toContain('evalAerialVolumetricFog');
    expect(glsl).toContain('u < 0.02');
    expect(glsl).toContain('0.16666667');
    expect(glsl).toContain('0.04166667');

    let braces = 0;
    let parens = 0;
    for (const ch of glsl) {
      if (ch === '{') braces++;
      else if (ch === '}') braces--;
      else if (ch === '(') parens++;
      else if (ch === ')') parens--;
      expect(braces).toBeGreaterThanOrEqual(0);
      expect(parens).toBeGreaterThanOrEqual(0);
    }
    expect(braces).toBe(0);
    expect(parens).toBe(0);
  });

  it('maintains Taylor stability, continuity at the switch threshold, symmetry, and zero NaN', () => {
    const H = DEFAULT_AERIAL_FOG_SCALE_HEIGHT;
    const b = 1 / H;
    const y0 = 20;

    // Exact identity when dy == 0
    expect(evalAerialHeightFactor(y0, y0, y0, b)).toBeCloseTo(1, 12);
    expect(evalAerialHeightFactor(y0 + H, y0 + H, y0, b)).toBeCloseTo(Math.exp(-1), 12);

    // Extremely small dy stays finite, exact, and smooth (no cancellation / div-by-zero)
    const tinyDeltas = [0, 1e-12, 1e-9, 1e-6, 1e-4, 1e-2, 0.1, 1.0];
    for (const dy of tinyDeltas) {
      const fUp = evalAerialHeightFactor(y0 + 30, y0 + 30 + dy, y0, b);
      const fDn = evalAerialHeightFactor(y0 + 30, y0 + 30 - dy, y0, b);
      expect(Number.isFinite(fUp)).toBe(true);
      expect(Number.isFinite(fDn)).toBe(true);
      expect(fUp).toBeGreaterThan(0);
      expect(fDn).toBeGreaterThan(0);
      // Symmetry check
      expect(evalAerialHeightFactor(y0 + 30 + dy, y0 + 30, y0, b)).toBeCloseTo(fUp, 14);
      // Reference linear midpoint check for tiny dy
      const midExpected = Math.exp(-b * (30 + dy * 0.5));
      expect(Math.abs(fUp - midExpected)).toBeLessThan(1e-3);
    }

    // Continuity right across u = AERIAL_FOG_TAYLOR_THRESHOLD (0.02)
    const dyLo = (AERIAL_FOG_TAYLOR_THRESHOLD - 1e-6) / b;
    const dyHi = (AERIAL_FOG_TAYLOR_THRESHOLD + 1e-6) / b;
    const fLo = evalAerialHeightFactor(y0, y0 + dyLo, y0, b);
    const fHi = evalAerialHeightFactor(y0, y0 + dyHi, y0, b);
    expect(Math.abs(fHi - fLo)).toBeLessThan(2e-6);

    // Exact match against closed form (exp(-b*(yCam-y0)) - exp(-b*(yFrag-y0))) / (b*dy)
    const testPairs: Array<[number, number]> = [
      [20, 135],
      [135, 20],
      [-50, 190],
      [400, 60],
      [20, 420],
      [1200, 50],
    ];
    for (const [yCam, yFrag] of testPairs) {
      const actual = evalAerialHeightFactor(yCam, yFrag, y0, b);
      const dy = yFrag - yCam;
      const closed = (Math.exp(-b * (yCam - y0)) - Math.exp(-b * (yFrag - y0))) / (b * dy);
      expect(actual).toBeCloseTo(closed, 10);
      expect(evalAerialHeightFactor(yFrag, yCam, y0, b)).toBeCloseTo(actual, 14);
    }

    // Extreme orbital & trench bounds: no overflow, no NaN
    expect(evalAerialHeightFactor(100_000, 120_000, 0, b)).toBe(0);
    expect(evalAerialHeightFactor(80_000, 0, 0, b) * 80_000).toBeCloseTo(H, 6);
    const trench = evalAerialHeightFactor(-2000, -1800, 0, b);
    expect(Number.isFinite(trench)).toBe(true);
    expect(trench).toBeCloseTo(Math.exp(-AERIAL_FOG_MIN_HEIGHT_EXPONENT), 10);
    expect(evalAerialHeightFactor(AERIAL_FOG_MAX_HEIGHT_EXPONENT * H + 100, AERIAL_FOG_MAX_HEIGHT_EXPONENT * H + 200, 0, b)).toBe(0);

    // Non-finite guards
    expect(evalAerialHeightFactor(Number.NaN, 10, 0, b)).toBe(0);
    expect(evalAerialHeightFactor(10, Number.POSITIVE_INFINITY, 0, b)).toBe(0);
    expect(evalAerialHeightFactor(10, 20, 0, Number.NaN)).toBe(0);
  });

  it('computes onset-gated optical depth and exact vertical atmospheric column depth', () => {
    const density = 0.0002;
    const H = 115;
    // Inside onset distance -> 0 optical depth
    expect(evalAerialOpticalDepth(50, 50, 200, 420, density, 0, H)).toBe(0);
    expect(evalAerialOpticalDepth(50, 50, 420, 420, density, 0, H)).toBe(0);

    // Monotonic with distance beyond onset
    const d1 = evalAerialOpticalDepth(50, 50, 800, 420, density, 0, H);
    const d2 = evalAerialOpticalDepth(50, 50, 1600, 420, density, 0, H);
    expect(d1).toBeGreaterThan(0);
    expect(d2).toBeGreaterThan(d1);

    // Exact column integral from space (onset = 0): tau = density * scaleHeight
    expect(evalAerialOpticalDepth(80_000, 0, 80_000, 0, density, 0, H)).toBeCloseTo(density * H, 8);

    // Non-finite guards
    expect(evalAerialOpticalDepth(Number.NaN, 0, 1000, 420, density, 0, H)).toBe(0);
    expect(evalAerialOpticalDepth(0, 0, Number.POSITIVE_INFINITY, 420, density, 0, H)).toBe(0);
  });

  it('computes forward-peaked dual-lobe Mie scattering modulated by cloud shadow', () => {
    expect(aerialFogHgPhase(1.0, 0.68)).toBeGreaterThan(aerialFogHgPhase(0.0, 0.68));
    expect(evalDualLobeMie(1.0)).toBeGreaterThan(evalDualLobeMie(0.8));
    expect(evalDualLobeMie(0.8)).toBeGreaterThan(evalDualLobeMie(0.0));
    expect(evalDualLobeMie(0.0)).toBeGreaterThan(evalDualLobeMie(-1.0));

    const litScatter = evalAerialFogScatterWeight(0.95, 0.08, 0.45, 1.0, 0.3);
    const shadowScatter = evalAerialFogScatterWeight(0.95, 0.08, 0.45, 0.0, 0.3);
    expect(litScatter).toBeGreaterThan(0);
    expect(shadowScatter).toBeCloseTo(litScatter * 0.16, 10);

    // Below-horizon sun suppresses direct solar Mie glare
    expect(evalAerialFogScatterWeight(1.0, 0.05, -0.2, 1.0, 0.5)).toBe(0);
    expect(Number.isFinite(evalAerialFogScatterWeight(Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN))).toBe(true);
  });
});

describe('autoExposure (Pillar 12)', () => {
  it('contains zero GPU readback calls in autoExposure.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/autoExposure.ts'), 'utf8');
    expect(src).not.toMatch(/readPixels|WebGL/);
  });

  it('parses climate albedo brightness across all worlds cleanly', () => {
    expect(hexColorToLinearLuma('#000000')).toBeCloseTo(0, 6);
    expect(hexColorToLinearLuma('#ffffff')).toBeCloseTo(1, 6);
    expect(hexColorToLinearLuma('#fff')).toBeCloseTo(1, 6);
    expect(hexColorToLinearLuma('not-a-hex', 0.33)).toBe(0.33);

    const desert = computeClimateAlbedoBrightness(getClimatePreset('arid_desert'));
    const borealis = computeClimateAlbedoBrightness(getClimatePreset('polar_aurora'));
    const vulcan = computeClimateAlbedoBrightness(getClimatePreset('volcanic_caldera'));
    const pelagia = computeClimateAlbedoBrightness(getClimatePreset('open_ocean'));

    for (const val of [desert, borealis, vulcan, pelagia]) {
      expect(val).toBeGreaterThanOrEqual(0.05);
      expect(val).toBeLessThanOrEqual(1.0);
    }
    expect(desert).toBeGreaterThan(pelagia);
    expect(desert).toBeGreaterThan(borealis);
    expect(desert).toBeGreaterThan(vulcan);
  });

  it('responds monotonically to sun elevation, sun glare, albedo, shadowProbe, underwater depth, and reentry heat', () => {
    const base = createAutoExposureInput();
    const baseOut = computeAutoExposureTarget(base);

    // Higher sun -> brighter scene -> lower exposure
    const highSun = computeAutoExposureTarget({ ...base, sunDirY: 0.9 });
    const lowSun = computeAutoExposureTarget({ ...base, sunDirY: 0.1 });
    expect(highSun.ev100).toBeGreaterThan(lowSun.ev100);
    expect(highSun.targetExposure).toBeLessThan(lowSun.targetExposure);

    // Looking into sun -> brighter -> lower exposure
    const intoSun = computeAutoExposureTarget({ ...base, sunViewDot: 1.0 });
    const awaySun = computeAutoExposureTarget({ ...base, sunViewDot: -1.0 });
    expect(intoSun.targetExposure).toBeLessThan(awaySun.targetExposure);

    // Brighter climate albedo -> lower exposure
    const brightAlbedo = computeAutoExposureTarget({ ...base, climateAlbedoBrightness: 0.65 });
    const darkAlbedo = computeAutoExposureTarget({ ...base, climateAlbedoBrightness: 0.12 });
    expect(brightAlbedo.targetExposure).toBeLessThan(darkAlbedo.targetExposure);

    // Deep canyon shadow -> darker -> higher exposure
    const inShade = computeAutoExposureTarget({ ...base, shadowProbe: 0.0 });
    expect(inShade.targetExposure).toBeGreaterThan(baseOut.targetExposure);

    // Deeper underwater -> darker -> higher exposure
    const deepWater = computeAutoExposureTarget({ ...base, underwaterDepth: 30 });
    expect(deepWater.targetExposure).toBeGreaterThan(baseOut.targetExposure);

    // Peak reentry plasma glow -> brighter -> lower exposure
    const reentry = computeAutoExposureTarget({ ...base, reentryHeatFactor: 1.0 });
    expect(reentry.targetExposure).toBeLessThan(baseOut.targetExposure);
  });

  it('adapts asymmetrically (tau_bright = 0.35s faster than tau_dark = 1.1s)', () => {
    expect(AUTO_EXPOSURE_TAU_BRIGHT).toBe(0.35);
    expect(AUTO_EXPOSURE_TAU_DARK).toBe(1.1);

    const start = 1.05;
    const delta = 0.25;
    const dt = 0.35;

    // Brightening (target < current) uses tau_bright = 0.35 -> 1 - e^-1 of the delta
    const afterBright = stepAutoExposure(start, start - delta, dt);
    const brightFrac = (start - afterBright) / delta;
    expect(brightFrac).toBeCloseTo(1 - Math.exp(-1), 6);

    // Darkening (target > current) uses tau_dark = 1.1 -> much slower in 0.35s
    const afterDark = stepAutoExposure(start, start + delta, dt);
    const darkFrac = (afterDark - start) / delta;
    expect(darkFrac).toBeCloseTo(1 - Math.exp(-dt / 1.1), 6);
    expect(brightFrac).toBeGreaterThan(darkFrac * 2.0);

    // After dt = 1.1s, dark adaptation hits 1 - e^-1
    const afterDarkTau = stepAutoExposure(start, start + delta, 1.1);
    expect((afterDarkTau - start) / delta).toBeCloseTo(1 - Math.exp(-1), 6);
  });

  it('strictly enforces [0.78, 1.32] clamp bounds and eliminates all NaN/Infinity', () => {
    expect(AUTO_EXPOSURE_MIN).toBe(0.78);
    expect(AUTO_EXPOSURE_MAX).toBe(1.32);

    // Extreme bright: noon desert staring at sun during peak reentry
    const extremeBright = computeAutoExposureTarget({
      sunDirY: 1,
      sunViewDot: 1,
      climateAlbedoBrightness: 1,
      shadowProbe: 1,
      underwaterDepth: 0,
      reentryHeatFactor: 1,
    });
    expect(extremeBright.targetExposure).toBe(0.78);

    // Extreme dark: night deep underwater in shadow
    const extremeDark = computeAutoExposureTarget({
      sunDirY: -1,
      sunViewDot: -1,
      climateAlbedoBrightness: 0.04,
      shadowProbe: 0,
      underwaterDepth: 100,
      reentryHeatFactor: 0,
    });
    expect(extremeDark.targetExposure).toBe(1.32);

    // Extreme out-of-range EV100 & NaN guards
    expect(ev100ToExposure(1000)).toBe(0.78);
    expect(ev100ToExposure(-1000)).toBe(1.32);
    expect(ev100ToExposure(Number.NaN)).toBe(AUTO_EXPOSURE_BASELINE);
    expect(stepAutoExposure(Number.NaN, 5, 0.5)).toBeGreaterThanOrEqual(0.78);
    expect(stepAutoExposure(0.1, Number.POSITIVE_INFINITY, Number.NaN)).toBe(0.78);
    expect(stepAutoExposure(9.0, 0.2, -1)).toBe(1.32);

    const ctrl = new AutoExposureController(Number.NaN);
    expect(ctrl.getExposure()).toBe(AUTO_EXPOSURE_BASELINE);

    const badInput = {
      sunDirY: Number.NaN,
      sunViewDot: Number.POSITIVE_INFINITY,
      climateAlbedoBrightness: Number.NEGATIVE_INFINITY,
      shadowProbe: Number.NaN,
      underwaterDepth: Number.NaN,
      reentryHeatFactor: Number.POSITIVE_INFINITY,
    };
    const ev = computeAutoExposureEv100(badInput);
    expect(Number.isFinite(ev)).toBe(true);
    const out = ctrl.update(badInput, Number.NaN);
    expect(Number.isFinite(out)).toBe(true);
    expect(out).toBeGreaterThanOrEqual(0.78);
    expect(out).toBeLessThanOrEqual(1.32);

    // Zero-GC tight loop speed sanity check (< 0.02 ms/frame target)
    const input = createAutoExposureInput();
    const t0 = performance.now();
    let acc = 0;
    const iters = 10_000;
    for (let i = 0; i < iters; i++) {
      input.sunViewDot = Math.sin(i * 0.01);
      input.shadowProbe = 0.5 + 0.5 * Math.cos(i * 0.02);
      acc += ctrl.update(input, 1 / 60);
    }
    const msPerFrame = (performance.now() - t0) / iters;
    expect(Number.isFinite(acc)).toBe(true);
    expect(ctrl.getExposure()).toBeGreaterThanOrEqual(0.78);
    expect(ctrl.getExposure()).toBeLessThanOrEqual(1.32);
    expect(msPerFrame).toBeLessThan(0.02);
  });
});
