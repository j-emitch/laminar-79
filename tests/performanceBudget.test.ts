import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { region } from '../src/campaign/expedition';
import {
  FrameGovernor,
  type PerfRendererLike,
} from '../src/perf/frameGovernor';
import {
  countSceneDrawables,
  DistanceCullRegistry,
  disposeSharedPrimitiveCache,
  getSharedBox,
  getSharedCone,
  getSharedCylinder,
  mergeStaticGeometries,
} from '../src/perf/geometryOptimizer';
import {
  analyzeShaderSource,
  CachedEnvMapRegistry,
  computeClimateCacheKey,
  setUniformIfChanged,
  type DisposableEnvMap,
} from '../src/perf/shaderOptimizer';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { ENCOUNTERS } from '../src/campaign/encounters';
import {
  buildInstancedBiomeProps,
  buildLandGrid,
  buildWaterGrid,
} from '../src/render/environmentBuilders';
import { triggerHapticPulse, type HapticPulseKind } from '../src/perf/haptics';
import { FlightHud } from '../src/render/hud';
import { outerGrid } from '../src/render/outerTerrain';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { getClimatePreset, type WorldClimateId } from '../src/sim/climate';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import {
  computeMaxQAndReentry,
  computeWorldAtmosphereProfile,
  getOrbitalDestinations,
  type MaxQReentryResult,
} from '../src/sim/passage';
import { OUTER_ROWS } from '../src/sim/swell';
import type { SimSignals } from '../src/sim/types';
import type { PerfMetricsSnapshot } from '../src/sim/vehicleMode';

const REPO_ROOT = path.resolve(process.cwd());
const SRC_DIR = path.join(REPO_ROOT, 'src');

const ALL_CLIMATE_IDS: readonly WorldClimateId[] = [
  'alpine_mountains',
  'tropical_jungle',
  'open_ocean',
  'arid_desert',
  'grand_traverse',
  'volcanic_caldera',
  'polar_aurora',
  'twilight_ridge',
];

function makeMockRenderer(
  calls: number,
  triangles: number,
  geometries: number,
  textures: number,
  pixelRatio?: number
): PerfRendererLike {
  return {
    info: {
      render: { calls, triangles },
      memory: { geometries, textures },
    },
    ...(pixelRatio !== undefined ? { getPixelRatio: () => pixelRatio } : {}),
  };
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (ent.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  out.sort();
  return out;
}

interface ExtractedTemplate {
  startLine: number;
  text: string;
}

function extractTemplateLiterals(src: string): ExtractedTemplate[] {
  const results: ExtractedTemplate[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') {
          if (src[i + 1] === '\n') line++;
          i += 2;
          continue;
        }
        if (src[i] === '\n') line++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '`') {
      const startLine = line;
      i++;
      let depth = 0;
      let text = '';
      while (i < n) {
        const c = src[i];
        if (depth === 0 && c === '`') {
          i++;
          break;
        }
        if (c === '\\') {
          const next = src[i + 1] ?? '';
          if (next === '\n') line++;
          text += c + next;
          i += 2;
          continue;
        }
        if (c === '\n') {
          line++;
          text += c;
          i++;
          continue;
        }
        if (c === '$' && src[i + 1] === '{') {
          depth++;
          text += '${';
          i += 2;
          continue;
        }
        if (depth > 0 && c === '}') {
          depth--;
          text += '}';
          i++;
          continue;
        }
        if (depth > 0 && c === '`') {
          i++;
          while (i < n && src[i] !== '`') {
            if (src[i] === '\\') {
              if (src[i + 1] === '\n') line++;
              i += 2;
              continue;
            }
            if (src[i] === '\n') line++;
            i++;
          }
          i++;
          continue;
        }
        text += c;
        i++;
      }
      results.push({ startLine, text });
      continue;
    }
    i++;
  }
  return results;
}

function stripGlslComments(src: string): string {
  // Preserve line counts so reported line numbers stay exact.
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, ' ');
}

function lineOffsetAt(src: string, index: number): number {
  let off = 0;
  for (let i = 0; i < index; i++) {
    if (src.charCodeAt(i) === 10) off++;
  }
  return off;
}

interface UniformDecl {
  name: string;
  lineOffset: number;
}

function parseGlslUniformDecls(cleanGlsl: string): UniformDecl[] {
  const decls: UniformDecl[] = [];
  const re =
    /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z_]\w*\s+([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleanGlsl)) !== null) {
    const lineOffset = lineOffsetAt(cleanGlsl, match.index);
    const names = match[1].split(',');
    for (const raw of names) {
      const parsed = /^\s*([A-Za-z_]\w*)(?:\s*\[[^\]]*\])?\s*$/.exec(raw);
      if (parsed) {
        decls.push({ name: parsed[1], lineOffset });
      }
    }
  }
  return decls;
}

interface InvertedSmoothstepFinding {
  file: string;
  line: number;
  a: number;
  b: number;
  expr: string;
}

const CONST_NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function findInvertedSmoothsteps(
  cleanGlsl: string,
  relFile: string,
  startLine: number
): InvertedSmoothstepFinding[] {
  const findings: InvertedSmoothstepFinding[] = [];
  const re = /\bsmoothstep\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleanGlsl)) !== null) {
    let idx = match.index + match[0].length;
    let depth = 1;
    const args: string[] = [];
    let cur = '';
    while (idx < cleanGlsl.length && depth > 0) {
      const c = cleanGlsl[idx];
      if (c === '(') {
        depth++;
      } else if (c === ')') {
        depth--;
        if (depth === 0) {
          args.push(cur.trim());
          break;
        }
      } else if (c === ',' && depth === 1) {
        args.push(cur.trim());
        cur = '';
        idx++;
        continue;
      }
      cur += c;
      idx++;
    }
    if (args.length === 3 && CONST_NUM_RE.test(args[0]) && CONST_NUM_RE.test(args[1])) {
      const a = Number(args[0]);
      const b = Number(args[1]);
      if (a > b) {
        findings.push({
          file: relFile,
          line: startLine + lineOffsetAt(cleanGlsl, match.index),
          a,
          b,
          expr: `smoothstep(${args[0]}, ${args[1]}, ${args[2]})`,
        });
      }
    }
  }
  return findings;
}

function isGlslTemplate(text: string): boolean {
  return /\bvoid\s+main\s*\(|\bgl_FragColor\b|\bgl_Position\b|\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(?:float|int|uint|bool|vec[234]|ivec[234]|mat[234]|sampler[A-Za-z0-9_]+)\s+/.test(
    text
  );
}

function extractMethodBody(src: string, signatureNeedle: string): string {
  const startIdx = src.indexOf(signatureNeedle);
  if (startIdx < 0) throw new Error(`Missing signature: ${signatureNeedle}`);
  // Advance past parameter list parentheses before locating the method body brace.
  const paramOpen = src.indexOf('(', startIdx);
  let pDepth = 0;
  let i = paramOpen;
  for (; i < src.length; i++) {
    if (src[i] === '(') pDepth++;
    else if (src[i] === ')') {
      pDepth--;
      if (pDepth === 0) break;
    }
  }
  const bodyOpen = src.indexOf('{', i);
  if (bodyOpen < 0) throw new Error(`Missing body brace for: ${signatureNeedle}`);
  let bDepth = 0;
  for (let j = bodyOpen; j < src.length; j++) {
    const ch = src[j];
    if (ch === '/' && src[j + 1] === '/') {
      while (j < src.length && src[j] !== '\n') j++;
      continue;
    }
    if (ch === '/' && src[j + 1] === '*') {
      j += 2;
      while (j < src.length && !(src[j] === '*' && src[j + 1] === '/')) j++;
      j++;
      continue;
    }
    if (ch === '{') bDepth++;
    else if (ch === '}') {
      bDepth--;
      if (bDepth === 0) {
        return src.slice(bodyOpen, j + 1);
      }
    }
  }
  throw new Error(`Unterminated body brace for: ${signatureNeedle}`);
}

describe('R9 FrameGovernor', () => {
  it('observes the upgrade cooldown on a manual PERF drop and then resumes adaptive scaling', () => {
    const gov = new FrameGovernor({ initialTier: 'HIGH', upCooldownMs: 2000 });
    gov.setQualityTier('PERF', false);
    for (let i = 0; i < 199; i++) expect(gov.recordFrame(10)).toBe(false);
    expect(gov.qualityTier).toBe('PERF');
    expect(gov.emaFrameMs).toBe(10);
    expect(gov.isPinned).toBe(false);
    expect(gov.recordFrame(10)).toBe(true);
    expect(gov.qualityTier).toBe('BALANCED');
  });

  it('ignores non-finite/non-positive samples and clamps tiny/huge outliers', () => {
    const gov = new FrameGovernor({ nativePixelRatio: 2 });

    expect(gov.recordFrame(Number.NaN)).toBe(false);
    expect(gov.recordFrame(Number.POSITIVE_INFINITY)).toBe(false);
    expect(gov.recordFrame(Number.NEGATIVE_INFINITY)).toBe(false);
    expect(gov.recordFrame(0)).toBe(false);
    expect(gov.recordFrame(-16)).toBe(false);
    expect(gov.emaFrameMs).toBeCloseTo(16.67, 5);

    // Very tiny frame clamps up to 0.25 ms; fps caps at 999.
    expect(gov.recordFrame(0.001)).toBe(false);
    expect(gov.emaFrameMs).toBeCloseTo(0.25, 6);
    expect(gov.fps).toBe(999);

    // Huge outlier spike clamps down to 250 ms rather than destabilizing EMA.
    gov.reset();
    expect(gov.recordFrame(10_000)).toBe(false);
    expect(gov.emaFrameMs).toBe(250);
    expect(gov.qualityTier).toBe('ULTRA');
  });

  it('enforces the 10-sample warmup window before stepping down', () => {
    const gov = new FrameGovernor({
      nativePixelRatio: 2,
      downCooldownMs: 0,
      upCooldownMs: 0,
    });

    for (let i = 0; i < 9; i++) {
      expect(gov.recordFrame(45)).toBe(false);
      expect(gov.qualityTier).toBe('ULTRA');
    }

    // Samples 10..18 accumulate down streak 1..9 after warmup.
    for (let i = 0; i < 9; i++) {
      expect(gov.recordFrame(45)).toBe(false);
      expect(gov.qualityTier).toBe('ULTRA');
    }

    // Sample 19 completes streak of 10 post-warmup frames and steps down.
    expect(gov.recordFrame(45)).toBe(true);
    expect(gov.qualityTier).toBe('HIGH');
  });

  it('steps down ULTRA -> HIGH -> BALANCED -> PERF and back up with hysteresis cooldowns', () => {
    const gov = new FrameGovernor({
      nativePixelRatio: 2,
      emaAlpha: 0.2,
      downCooldownMs: 1500,
      upCooldownMs: 3500,
    });

    expect(gov.qualityTier).toBe('ULTRA');
    expect(gov.targetPixelRatio).toBe(1.5);
    expect(gov.shadowRefreshEveryNFrames).toBe(1);
    expect(gov.bloomEnabled).toBe(true);

    // Warm up + first step down ULTRA -> HIGH at 45 ms/frame.
    let changedAt: number[] = [];
    for (let i = 1; i <= 19; i++) {
      if (gov.recordFrame(45)) changedAt.push(i);
    }
    expect(changedAt).toEqual([19]);
    expect(gov.qualityTier).toBe('HIGH');
    expect(gov.targetPixelRatio).toBe(1.25);
    expect(gov.shadowRefreshEveryNFrames).toBe(2);
    expect(gov.bloomEnabled).toBe(true);

    // Cooldown (1500 ms) blocks an immediate second drop even past 10 slow frames.
    for (let i = 0; i < 30; i++) {
      // 30 * 45 = 1350 ms < 1500 ms
      expect(gov.recordFrame(45)).toBe(false);
      expect(gov.qualityTier).toBe('HIGH');
    }

    // Finish down cooldown -> HIGH -> BALANCED.
    let stepped = false;
    for (let i = 0; i < 6; i++) {
      if (gov.recordFrame(45)) {
        stepped = true;
        break;
      }
    }
    expect(stepped).toBe(true);
    expect(gov.qualityTier).toBe('BALANCED');
    expect(gov.targetPixelRatio).toBe(1.0);
    expect(gov.shadowRefreshEveryNFrames).toBe(3);
    expect(gov.bloomEnabled).toBe(true);

    // Wait out cooldown -> BALANCED -> PERF (bloom disables).
    stepped = false;
    for (let i = 0; i < 40; i++) {
      if (gov.recordFrame(45)) {
        stepped = true;
        break;
      }
    }
    expect(stepped).toBe(true);
    expect(gov.qualityTier).toBe('PERF');
    expect(gov.targetPixelRatio).toBe(0.85);
    expect(gov.shadowRefreshEveryNFrames).toBe(4);
    expect(gov.bloomEnabled).toBe(false);

    // Never steps below PERF.
    for (let i = 0; i < 120; i++) {
      expect(gov.recordFrame(250)).toBe(false);
      expect(gov.qualityTier).toBe('PERF');
    }

    // Step back up PERF -> BALANCED -> HIGH -> ULTRA using fast 10 ms frames.
    const upTransitions: string[] = [];
    for (let i = 0; i < 1200; i++) {
      if (gov.recordFrame(10)) {
        upTransitions.push(gov.qualityTier);
      }
    }
    expect(upTransitions).toEqual(['BALANCED', 'HIGH', 'ULTRA']);
    expect(gov.targetPixelRatio).toBe(1.5);
    expect(gov.shadowRefreshEveryNFrames).toBe(1);
    expect(gov.bloomEnabled).toBe(true);

    // Verify reset of up-streak when a single slow frame interrupts before cooldown finishes.
    const strict = new FrameGovernor({
      nativePixelRatio: 2,
      initialTier: 'PERF',
      emaAlpha: 1,
      downCooldownMs: 0,
      upCooldownMs: 0,
    });
    for (let i = 0; i < 9; i++) expect(strict.recordFrame(8)).toBe(false);
    // Warmup hits on frame 10 -> upStreak = 1; frames 11..32 -> upStreak = 23.
    for (let i = 0; i < 23; i++) expect(strict.recordFrame(8)).toBe(false);
    expect(strict.qualityTier).toBe('PERF');
    // One frame above 24 ms resets upStreak without stepping up.
    expect(strict.recordFrame(26)).toBe(false);
    expect(strict.qualityTier).toBe('PERF');
    for (let i = 0; i < 23; i++) expect(strict.recordFrame(8)).toBe(false);
    expect(strict.qualityTier).toBe('PERF');
    expect(strict.recordFrame(8)).toBe(true);
    expect(strict.qualityTier).toBe('BALANCED');
  });

  it('caps DPR inside [0.85, 1.5] and never exceeds native DPR', () => {
    const hiDpi = new FrameGovernor({ nativePixelRatio: 3.0 });
    expect(hiDpi.targetPixelRatio).toBe(1.5);

    const stdDpi = new FrameGovernor({ nativePixelRatio: 1.0 });
    expect(stdDpi.targetPixelRatio).toBe(1.0);
    expect(stdDpi.setNativePixelRatio(Number.NaN)).toBe(false);
    expect(stdDpi.setNativePixelRatio(-1)).toBe(false);
    expect(stdDpi.setNativePixelRatio(1.0)).toBe(false);
    expect(stdDpi.setNativePixelRatio(2.0)).toBe(true);
    expect(stdDpi.targetPixelRatio).toBe(1.5);

    const lowDpi = new FrameGovernor({ nativePixelRatio: 0.7 });
    expect(lowDpi.targetPixelRatio).toBe(0.7);
    for (let i = 0; i < 60; i++) {
      lowDpi.recordFrame(60);
      expect(lowDpi.targetPixelRatio).toBeLessThanOrEqual(0.7);
    }
    // Frame 19 steps ULTRA -> HIGH; after 1500 ms (25 x 60 ms) frame 44 steps HIGH -> BALANCED.
    expect(lowDpi.qualityTier).toBe('BALANCED');
    expect(lowDpi.targetPixelRatio).toBe(0.7);
    for (let i = 0; i < 30; i++) {
      lowDpi.recordFrame(60);
      expect(lowDpi.targetPixelRatio).toBe(0.7);
    }
    expect(lowDpi.qualityTier).toBe('PERF');
    expect(lowDpi.targetPixelRatio).toBe(0.7);
  });

  it('reuses internal snapshot when targetOut is omitted, writes into targetOut when given, and resets cleanly', () => {
    const gov = new FrameGovernor({ nativePixelRatio: 1.5, initialTier: 'HIGH' });
    const snapA = gov.getPerfSnapshot(makeMockRenderer(120, 45000, 32, 14, 1.25));
    const snapB = gov.getPerfSnapshot(
      makeMockRenderer(-5, Number.NaN, 40.6, 18.2)
    );
    expect(snapA).toBe(snapB);
    expect(snapB.drawCalls).toBe(0);
    expect(snapB.triangles).toBe(0);
    expect(snapB.geometries).toBe(41);
    expect(snapB.textures).toBe(18);
    expect(snapB.pixelRatio).toBe(1.25);
    expect(snapB.qualityTier).toBe('HIGH');

    const callerOut: PerfMetricsSnapshot = {
      fps: 0,
      frameMs: 0,
      drawCalls: 0,
      triangles: 0,
      pixelRatio: 0,
      qualityTier: 'PERF',
      geometries: 0,
      textures: 0,
    };
    const returned = gov.getPerfSnapshot(
      makeMockRenderer(88, 12345, 20, 9, 1.1),
      callerOut
    );
    expect(returned).toBe(callerOut);
    expect(callerOut.drawCalls).toBe(88);
    expect(callerOut.triangles).toBe(12345);
    expect(snapA.drawCalls).toBe(0);

    // Step down, capture dirty snapshot, then reset back to initialTier and clean EMA/warmup/snapshot state.
    for (let i = 0; i < 40; i++) gov.recordFrame(60);
    expect(gov.qualityTier).not.toBe('HIGH');
    gov.getPerfSnapshot(makeMockRenderer(10, 1000, 5, 5, 1.0));
    expect(snapA.frameMs).not.toBe(16.67);
    expect(snapA.fps).not.toBe(60);
    gov.reset();
    expect(gov.qualityTier).toBe('HIGH');
    expect(gov.emaFrameMs).toBeCloseTo(16.67, 5);
    expect(gov.targetPixelRatio).toBe(1.25);
    expect(snapA.frameMs).toBe(16.67);
    expect(snapA.fps).toBe(60);
    // Warmup must be active again after reset.
    for (let i = 0; i < 9; i++) {
      expect(gov.recordFrame(60)).toBe(false);
    }
    expect(gov.qualityTier).toBe('HIGH');

    // Pin to PERF, verify suppression, then reset() clears pin, syncs reusableSnapshot, and resumes adaptive stepping.
    gov.setQualityTier('PERF', true);
    expect(gov.isPinned).toBe(true);
    expect(gov.qualityTier).toBe('PERF');
    expect(snapA.qualityTier).toBe('PERF');
    expect(snapA.pixelRatio).toBe(0.85);
    for (let i = 0; i < 120; i++) {
      expect(gov.recordFrame(8)).toBe(false);
    }
    gov.getPerfSnapshot(makeMockRenderer(20, 2000, 6, 6, 0.85));
    expect(snapA.frameMs).not.toBe(16.67);
    expect(snapA.fps).not.toBe(60);
    expect(gov.qualityTier).toBe('PERF');

    gov.reset();
    expect(gov.isPinned).toBe(false);
    expect(gov.qualityTier).toBe('HIGH');
    expect(gov.targetPixelRatio).toBe(1.25);
    // Verify reusableSnapshot synced inside reset() even before calling getPerfSnapshot().
    expect(snapA.qualityTier).toBe('HIGH');
    expect(snapA.pixelRatio).toBe(1.25);
    expect(snapA.frameMs).toBe(16.67);
    expect(snapA.fps).toBe(60);

    let steppedAfterReset = false;
    for (let i = 0; i < 60; i++) {
      if (gov.recordFrame(60)) steppedAfterReset = true;
    }
    expect(steppedAfterReset).toBe(true);
    expect(gov.qualityTier).not.toBe('HIGH');
  });
});

describe('R9 CachedEnvMapRegistry, computeClimateCacheKey & setUniformIfChanged', () => {
  it('computes distinct canonical keys across all 8 climates and normalizes harmless variants', () => {
    const keys = new Set<string>();
    for (const id of ALL_CLIMATE_IDS) {
      keys.add(computeClimateCacheKey(getClimatePreset(id)));
    }
    expect(keys.size).toBe(ALL_CLIMATE_IDS.length);

    // Verify all 8 flight worlds yield distinct climate keys (Orion now has its own twilight_ridge climate).
    const worldKeys = new Map<string, string>();
    const sim = new FluidSimEngine(1979);
    for (const world of FLIGHT_WORLDS) {
      sim.initWorld({ ...region(world), expedition: true, encounterId: world, spawns: [] });
      worldKeys.set(world, computeClimateCacheKey(sim.climate.config));
    }
    expect(new Set(worldKeys.values()).size).toBe(8);
    expect(worldKeys.get('calibration')).not.toBe(worldKeys.get('roche_slingshot'));

    // Hex casing, sunDir magnitude scaling, and -0 vs 0 normalize identically.
    const base = getClimatePreset('polar_aurora');
    const variant = {
      ...base,
      skyZenithHex: base.skyZenithHex.toUpperCase(),
      skyHorizonHex: `  ${base.skyHorizonHex.toUpperCase()}  `,
      sunDir: {
        x: base.sunDir.x * 4.5,
        y: base.sunDir.y * 4.5,
        z: base.sunDir.z === 0 ? -0 : base.sunDir.z * 4.5,
      },
    };
    expect(computeClimateCacheKey(variant)).toBe(computeClimateCacheKey(base));

    // Mutating optical fields produces distinct keys.
    expect(computeClimateCacheKey({ ...base, auroraIntensity: (base.auroraIntensity ?? 0) + 0.25 })).not.toBe(
      computeClimateCacheKey(base)
    );
    expect(computeClimateCacheKey({ ...base, emberIntensity: 0.4 })).not.toBe(
      computeClimateCacheKey(base)
    );
    expect(computeClimateCacheKey({ ...base, seaLevelTempC: base.seaLevelTempC + 1.5 })).not.toBe(
      computeClimateCacheKey(base)
    );
    expect(computeClimateCacheKey({ ...base, hazeDensity: (base.hazeDensity ?? 0.001) + 0.0005 })).not.toBe(
      computeClimateCacheKey(base)
    );
  });

  it('caches hits, evicts and disposes LRU targets, handles factory throws safely, and disposeAll is idempotent', () => {
    const registry = new CachedEnvMapRegistry<DisposableEnvMap & { id: string }>(2);
    const created: Array<{ id: string; dispose: ReturnType<typeof vi.fn> }> = [];
    const makeTarget = (id: string) => {
      const target = { id, dispose: vi.fn() };
      created.push(target);
      return target;
    };

    const aFactory = vi.fn(() => makeTarget('A'));
    const bFactory = vi.fn(() => makeTarget('B'));
    const cFactory = vi.fn(() => makeTarget('C'));

    const a1 = registry.getOrCreate('A', aFactory);
    const a2 = registry.getOrCreate('A', aFactory);
    expect(a1).toBe(a2);
    expect(aFactory).toHaveBeenCalledTimes(1);
    expect(registry.size()).toBe(1);

    const b1 = registry.getOrCreate('B', bFactory);
    expect(registry.size()).toBe(2);

    // Touch A so B becomes least-recently-used.
    expect(registry.getOrCreate('A', aFactory)).toBe(a1);

    // Throwing factory must not evict existing entries.
    expect(() =>
      registry.getOrCreate('ERR', () => {
        throw new Error('pmrem boom');
      })
    ).toThrow('pmrem boom');
    expect(registry.size()).toBe(2);
    expect(a1.dispose).not.toHaveBeenCalled();
    expect(b1.dispose).not.toHaveBeenCalled();

    // Insert C -> evicts and disposes B while keeping A and C.
    const c1 = registry.getOrCreate('C', cFactory);
    expect(registry.size()).toBe(2);
    expect(b1.dispose).toHaveBeenCalledTimes(1);
    expect(a1.dispose).not.toHaveBeenCalled();
    expect(c1.dispose).not.toHaveBeenCalled();
    expect(registry.getOrCreate('A', aFactory)).toBe(a1);
    expect(registry.getOrCreate('C', cFactory)).toBe(c1);

    // disposeAll() clears and disposes remaining entries exactly once (idempotent).
    registry.disposeAll();
    expect(registry.size()).toBe(0);
    expect(a1.dispose).toHaveBeenCalledTimes(1);
    expect(b1.dispose).toHaveBeenCalledTimes(1);
    expect(c1.dispose).toHaveBeenCalledTimes(1);

    registry.disposeAll();
    expect(a1.dispose).toHaveBeenCalledTimes(1);
    expect(b1.dispose).toHaveBeenCalledTimes(1);
    expect(c1.dispose).toHaveBeenCalledTimes(1);
  });

  it('setUniformIfChanged guards non-finite values, epsilon deadbands, and -0', () => {
    const u = { value: 1.0 };
    expect(setUniformIfChanged(u, 1.0 + 5e-7)).toBe(false);
    expect(u.value).toBe(1.0);
    expect(setUniformIfChanged(u, Number.NaN)).toBe(false);
    expect(setUniformIfChanged(u, Number.POSITIVE_INFINITY)).toBe(false);
    expect(u.value).toBe(1.0);

    expect(setUniformIfChanged(u, 1.0 + 1e-4)).toBe(true);
    expect(u.value).toBeCloseTo(1.0001, 6);

    expect(setUniformIfChanged(u, 1.0002, 1e-3)).toBe(false);
    expect(setUniformIfChanged(u, -0)).toBe(true);
    expect(Object.is(u.value, 0)).toBe(true);

    const nanUniform = { value: Number.NaN };
    expect(setUniformIfChanged(nanUniform, 2.5)).toBe(true);
    expect(nanUniform.value).toBe(2.5);
  });
});

describe('R9 geometryOptimizer', () => {
  it('mergeStaticGeometries handles indexed + non-indexed, mixed normals/UVs, finite filtering, and never mutates inputs', () => {
    const indexed = new THREE.BoxGeometry(2, 2, 2); // 12 triangles, indexed, has normal & uv
    const nonIndexed = new THREE.PlaneGeometry(3, 3).toNonIndexed(); // 2 triangles, non-indexed, has normal & uv

    // Position-only geometry (no normal/uv) with 1 valid triangle + 1 NaN triangle + 1 Infinity triangle.
    const posOnly = new THREE.BufferGeometry();
    posOnly.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([
          0, 0, 0, 1, 0, 0, 0, 0, 1, // valid
          0, 0, 0, Number.NaN, 1, 0, 0, 0, 1, // dropped (NaN)
          0, 0, 0, 1, Number.POSITIVE_INFINITY, 0, 0, 0, 1, // dropped (Inf)
        ]),
        3
      )
    );

    // Indexed geometry with an out-of-bounds index triangle.
    const badIndexGeo = new THREE.BufferGeometry();
    badIndexGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3)
    );
    badIndexGeo.setAttribute(
      'normal',
      new THREE.BufferAttribute(
        new Float32Array([Number.NaN, 0, 0, 0, 1, 0, 0, 0, 1]),
        3
      )
    );
    badIndexGeo.setIndex([0, 1, 2, 0, 1, 99]);

    const indexedPosSnapshot = Array.from(indexed.getAttribute('position').array);
    const nonIdxPosSnapshot = Array.from(nonIndexed.getAttribute('position').array);
    const spyDisposeIndexed = vi.spyOn(indexed, 'dispose');
    const spyDisposeNonIdx = vi.spyOn(nonIndexed, 'dispose');

    const merged = mergeStaticGeometries([indexed, nonIndexed, posOnly, badIndexGeo]);
    expect(merged.index).toBeNull();

    const posAttr = merged.getAttribute('position');
    const normAttr = merged.getAttribute('normal');
    const uvAttr = merged.getAttribute('uv');
    const expectedTris = 12 + 2 + 1 + 1;
    expect(posAttr.count).toBe(expectedTris * 3);
    expect(normAttr.count).toBe(expectedTris * 3);
    expect(uvAttr.count).toBe(expectedTris * 3);

    for (let i = 0; i < posAttr.array.length; i++) {
      expect(Number.isFinite(posAttr.array[i])).toBe(true);
    }
    for (let i = 0; i < normAttr.array.length; i++) {
      expect(Number.isFinite(normAttr.array[i])).toBe(true);
    }
    for (let i = 0; i < uvAttr.array.length; i++) {
      expect(Number.isFinite(uvAttr.array[i])).toBe(true);
    }

    // Flat normal computed for posOnly triangle (verts 14*3 .. 14*3+2): (1,0,0) x (0,0,1) = (0,-1,0).
    const flatBase = 14 * 3;
    expect(normAttr.getX(flatBase)).toBeCloseTo(0, 5);
    expect(normAttr.getY(flatBase)).toBeCloseTo(-1, 5);
    expect(normAttr.getZ(flatBase)).toBeCloseTo(0, 5);
    // Missing UVs default to (0, 0).
    expect(uvAttr.getX(flatBase)).toBe(0);
    expect(uvAttr.getY(flatBase)).toBe(0);
    // Non-finite normal sanitized to (0, 1, 0).
    const sanitizedBase = 15 * 3;
    expect(normAttr.getX(sanitizedBase)).toBe(0);
    expect(normAttr.getY(sanitizedBase)).toBe(1);
    expect(normAttr.getZ(sanitizedBase)).toBe(0);

    // Inputs were neither mutated nor disposed.
    expect(Array.from(indexed.getAttribute('position').array)).toEqual(indexedPosSnapshot);
    expect(Array.from(nonIndexed.getAttribute('position').array)).toEqual(nonIdxPosSnapshot);
    expect(spyDisposeIndexed).not.toHaveBeenCalled();
    expect(spyDisposeNonIdx).not.toHaveBeenCalled();

    // Empty / all-invalid fallback returns clean 0-length attributes.
    const empty = mergeStaticGeometries([
      new THREE.BufferGeometry(),
    ]);
    expect(empty.getAttribute('position').count).toBe(0);
    expect(empty.getAttribute('normal').count).toBe(0);
    expect(empty.getAttribute('uv').count).toBe(0);

    indexed.dispose();
    nonIndexed.dispose();
    posOnly.dispose();
    badIndexGeo.dispose();
    merged.dispose();
    empty.dispose();
  });

  it('quantizes shared primitive caches and disposes/clears them cleanly', () => {
    disposeSharedPrimitiveCache();

    const c1 = getSharedCylinder(1.001, 2.004, 5.002, 12.2, false);
    const c2 = getSharedCylinder(1.004, 1.996, 4.998, 11.8, false);
    const cOpen = getSharedCylinder(1.0, 2.0, 5.0, 12, true);
    expect(c1).toBe(c2);
    expect(c1).not.toBe(cOpen);

    const b1 = getSharedBox(2.001, 3.004, 4.002);
    const b2 = getSharedBox(1.998, 2.999, 4.004);
    const bDiff = getSharedBox(2.05, 3.0, 4.0);
    expect(b1).toBe(b2);
    expect(b1).not.toBe(bDiff);

    const k1 = getSharedCone(1.501, 4.002, 8.1, false);
    const k2 = getSharedCone(1.499, 3.998, 7.9, false);
    const kOpen = getSharedCone(1.5, 4.0, 8, true);
    expect(k1).toBe(k2);
    expect(k1).not.toBe(kOpen);

    const spyC = vi.spyOn(c1, 'dispose');
    const spyB = vi.spyOn(b1, 'dispose');
    const spyK = vi.spyOn(k1, 'dispose');

    disposeSharedPrimitiveCache();
    expect(spyC).toHaveBeenCalledTimes(1);
    expect(spyB).toHaveBeenCalledTimes(1);
    expect(spyK).toHaveBeenCalledTimes(1);

    // Calling again is a safe no-op; subsequent requests create fresh instances.
    disposeSharedPrimitiveCache();
    expect(spyC).toHaveBeenCalledTimes(1);
    expect(getSharedCylinder(1.0, 2.0, 5.0, 12, false)).not.toBe(c1);
    expect(getSharedBox(2.0, 3.0, 4.0)).not.toBe(b1);
    expect(getSharedCone(1.5, 4.0, 8, false)).not.toBe(k1);

    disposeSharedPrimitiveCache();
  });

  it('DistanceCullRegistry transitions visibility strictly on <= maxDist vs > maxDist and clears cleanly', () => {
    const reg = new DistanceCullRegistry();
    const implicitObj = new THREE.Object3D();
    implicitObj.position.set(10, 0, 0);

    const explicitObj = new THREE.Object3D();
    explicitObj.position.set(999, 999, 999);

    reg.register(implicitObj, 10);
    reg.register(explicitObj, 5, { x: 0, y: 0, z: 0 });
    expect(reg.count()).toBe(2);

    // Re-registering updates in place without increasing count().
    reg.register(explicitObj, 20, { x: 0, y: 3, z: 4 });
    expect(reg.count()).toBe(2);

    // Distance to implicitObj from (0,0,0) is exactly 10 (<= 10 -> visible).
    // Distance to explicitObj center (0,3,4) from (0,0,0) is 5 (<= 20 -> visible).
    reg.update(0, 0, 0);
    expect(implicitObj.visible).toBe(true);
    expect(explicitObj.visible).toBe(true);

    // Move camera slightly past implicitObj boundary (dist = 10.01 > 10 -> hidden).
    reg.update(-0.01, 0, 0);
    expect(implicitObj.visible).toBe(false);
    expect(explicitObj.visible).toBe(true);

    // Move camera past explicitObj boundary (dist = 20.5 > 20 -> hidden).
    reg.update(0, 3, 24.5);
    expect(explicitObj.visible).toBe(false);

    // Non-finite camera coords are ignored safely.
    reg.update(Number.NaN, 0, 0);
    expect(explicitObj.visible).toBe(false);

    reg.clear();
    expect(reg.count()).toBe(0);
    // Subsequent updates must not mutate previously cleared objects.
    reg.update(0, 3, 4);
    expect(explicitObj.visible).toBe(false);
  });

  it('countSceneDrawables accurately counts Mesh, InstancedMesh, triangles, and visibleOnly filtering', () => {
    const root = new THREE.Group();
    const boxGeo = new THREE.BoxGeometry(1, 1, 1); // 12 tris indexed
    const planeNonIdx = new THREE.PlaneGeometry(1, 1).toNonIndexed(); // 2 tris non-indexed
    const mat = new THREE.MeshBasicMaterial();

    const m1 = new THREE.Mesh(boxGeo, mat);
    const inst = new THREE.InstancedMesh(boxGeo, mat, 5); // 60 tris
    const hiddenGroup = new THREE.Group();
    hiddenGroup.visible = false;
    const mHidden = new THREE.Mesh(planeNonIdx, mat);
    hiddenGroup.add(mHidden);
    root.add(m1, inst, hiddenGroup);

    const all = countSceneDrawables(root, false);
    expect(all).toEqual({ meshes: 2, instancedMeshes: 1, triangles: 74 });

    const visible = countSceneDrawables(root, true);
    expect(visible).toEqual({ meshes: 1, instancedMeshes: 1, triangles: 72 });

    boxGeo.dispose();
    planeNonIdx.dispose();
    mat.dispose();
  });
});

describe('R9 Static GLSL Dead-Uniform & Smoothstep Audit across ALL src/**/*.ts', () => {
  it('analyzeShaderSource detects dead uniforms and ignores commented-out declarations', () => {
    const stats = analyzeShaderSource(/* glsl */ `
      // uniform float uCommentedOut;
      /* uniform vec3 uBlockCommented; */
      uniform float uUsed;
      uniform float uDead;
      void main() {
        gl_FragColor = vec4(uUsed);
      }
    `);
    expect(stats.uniformCount).toBe(2);
    expect(stats.deadUniforms).toEqual(['uDead']);
  });

  it('finds ZERO dead uniforms across every GLSL shader block in src/**/*.ts', () => {
    const files = walkTsFiles(SRC_DIR);
    const deadUniforms: string[] = [];
    let scannedBlocks = 0;

    for (const absPath of files) {
      const relFile = path.relative(REPO_ROOT, absPath);
      const src = fs.readFileSync(absPath, 'utf8');
      if (!/\buniform\s+/.test(src)) continue;

      const templates = extractTemplateLiterals(src);
      for (const tpl of templates) {
        if (!isGlslTemplate(tpl.text)) continue;
        scannedBlocks++;
        const clean = stripGlslComments(tpl.text);
        const decls = parseGlslUniformDecls(clean);
        for (const decl of decls) {
          const refRe = new RegExp(`\\b${decl.name}\\b`, 'g');
          const matches = clean.match(refRe);
          if (!matches || matches.length <= 1) {
            deadUniforms.push(`${relFile}:${tpl.startLine + decl.lineOffset}:${decl.name}`);
          }
        }
      }
    }

    expect(scannedBlocks).toBeGreaterThan(20);
    expect(deadUniforms).toEqual([]);
  });

  it('audits all GLSL smoothstep(a, b, x) calls for inverted constant bounds (a > b)', () => {
    const files = walkTsFiles(SRC_DIR);
    const allFindings: InvertedSmoothstepFinding[] = [];
    let scannedBlocks = 0;

    for (const absPath of files) {
      const relFile = path.relative(REPO_ROOT, absPath);
      const src = fs.readFileSync(absPath, 'utf8');
      if (!/\bsmoothstep\s*\(/.test(src)) continue;

      const templates = extractTemplateLiterals(src);
      for (const tpl of templates) {
        if (!isGlslTemplate(tpl.text)) continue;
        scannedBlocks++;
        const clean = stripGlslComments(tpl.text);
        allFindings.push(...findInvertedSmoothsteps(clean, relFile, tpl.startLine));
      }
    }

    expect(scannedBlocks).toBeGreaterThan(20);
    const legacyCount = allFindings.length;
    const summary = allFindings.map((f) => `${f.file}:${f.line} ${f.expr}`).join(', ');
    // Strict zero inverted smoothstep(a > b) calls anywhere in src/**/*.ts.
    expect(legacyCount, summary).toBe(0);
  });
});

describe('R9 Zero Hot-Loop Allocations & Architectural Invariants', () => {
  it('getOrbitalDestinations returns frozen cached array with strict === reference identity', () => {
    for (const world of FLIGHT_WORLDS) {
      const first = getOrbitalDestinations(world);
      const second = getOrbitalDestinations(world);
      expect(first).toBe(second);
      expect(Object.isFrozen(first)).toBe(true);
      expect(first.length).toBe(FLIGHT_WORLDS.length - 1);
      for (const entry of first) {
        expect(Object.isFrozen(entry)).toBe(true);
      }
    }
  });

  it('computeMaxQAndReentry writes strictly into caller out object in both atmospheric and vacuum regimes', () => {
    const profile = computeWorldAtmosphereProfile(region('calibration').planetarySystem!);
    const out: MaxQReentryResult = {
      maxQFactor: -1,
      reentryHeatFactor: -1,
      karmanFraction: -1,
    };

    const atmoRef = computeMaxQAndReentry(820, 155, -48, 0.72, profile);
    const atmoOut = computeMaxQAndReentry(820, 155, -48, 0.72, profile, out);
    expect(atmoOut).toBe(out);
    expect(out).toEqual(atmoRef);

    const vacRef = computeMaxQAndReentry(1800, 160, -50, 0, profile);
    const vacOut = computeMaxQAndReentry(1800, 160, -50, 0, profile, out);
    expect(vacOut).toBe(out);
    expect(out).toEqual(vacRef);
  });

  it('FlightHud.update() allocates no baseParts/tailParts arrays (0 Array.push/join calls in steady state)', () => {
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const makeEl = (tag = 'div'): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const tokens = new Set<string>();
      const style: Record<string, unknown> = {
        setProperty(k: string, v: string) {
          style[k] = v;
        },
        removeProperty(k: string) {
          delete style[k];
        },
      };
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        innerHTML: '',
        textContent: '',
        className: '',
        hidden: false,
        dataset: {},
        style,
        children: [] as unknown[],
        classList: {
          add: (...names: string[]) => names.forEach((n) => n && tokens.add(n)),
          remove: (...names: string[]) => names.forEach((n) => tokens.delete(n)),
          toggle: (name: string, force?: boolean) => {
            const next = force !== undefined ? force : !tokens.has(name);
            if (next) tokens.add(name);
            else tokens.delete(name);
            return next;
          },
          contains: (name: string) => tokens.has(name),
        },
        appendChild: (c: unknown) => c,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
        querySelector: () => makeEl(),
        querySelectorAll: () => [],
      };
      return el;
    };
    const cache = new Map<string, Record<string, unknown>>();
    const root = makeEl();
    root.querySelector = (sel: string) => {
      let node = cache.get(sel);
      if (!node) {
        node = makeEl();
        cache.set(sel, node);
      }
      return node;
    };
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    vi.stubGlobal('document', { createElement: (tag: string) => makeEl(tag) });
    try {
      const hud = new FlightHud(root as unknown as HTMLElement);
      const enc = ENCOUNTERS.find((e) => e.id === 'calibration')!;
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        ...enc,
        encounterId: enc.id,
        expedition: true,
        spawns: [
          {
            id: 'player',
            name: 'Pilot',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: {
              governorStripped: false,
              counterRotatingRotor: false,
              harmonicCapacitor: false,
              vortexSculptor: false,
            },
            pos: enc.playerSpawnPos,
            vel: enc.playerSpawnVel,
            autoTrim: true,
          },
        ],
      });
      const signals: SimSignals = sim.step({}, FIXED_DT);
      const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 10000);
      cam.position.set(enc.playerSpawnPos.x, enc.playerSpawnPos.y, enc.playerSpawnPos.z);
      cam.updateMatrixWorld(true);
      const fakeRenderer = {
        camera: cam,
        renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
        projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
      } as unknown as WorldRenderer;
      const dossier = createDefaultDossier();
      const fakeJev: JevTelemetrySnapshot = {
        configured: false,
        mode: 'local_student_fallback',
        model: 'local',
        liveCalls: 0,
        studentGateSaved: 0,
        totalInputTokens: 0,
        estimatedCostUsd: 0,
        lastLatencyMs: 0,
        p95LatencyMs: 0,
        lastError: null,
        latestPolicy: null,
        lastWeatherDirective: '',
      };

      // Warm up caches across steady flight and orbital transit
      hud.update(sim, fakeRenderer, signals, dossier, fakeJev, 1 / 60);
      hud.update(sim, fakeRenderer, signals, dossier, fakeJev, 1 / 60);

      const joinSpy = vi.spyOn(Array.prototype, 'join');
      const pushSpy = vi.spyOn(Array.prototype, 'push');
      try {
        for (let i = 0; i < 5; i++) {
          hud.update(sim, fakeRenderer, signals, dossier, fakeJev, 1 / 60);
        }
        expect(joinSpy).not.toHaveBeenCalled();
        expect(pushSpy).not.toHaveBeenCalled();
      } finally {
        joinSpy.mockRestore();
        pushSpy.mockRestore();
      }
    } finally {
      vi.stubGlobal('document', prevDoc);
      vi.stubGlobal('window', prevWin);
    }
  });

  it('scenicLandmarks keeps optimized mesh counts (saturnia_spires < 600, aurora_fjord < 400)', () => {
    const budgets: Array<{ world: 'twin_mirrors' | 'borealis_fjord'; biome: string; maxMeshes: number }> = [
      { world: 'twin_mirrors', biome: 'saturnia_spires', maxMeshes: 600 },
      { world: 'borealis_fjord', biome: 'aurora_fjord', maxMeshes: 400 },
    ];

    for (const budget of budgets) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({ ...region(budget.world), expedition: true, encounterId: budget.world, spawns: [] });
      expect(sim.terrain.config.biome).toBe(budget.biome);

      const disposables: Array<{ dispose(): void }> = [];
      const handle = buildScenicLandmarksAndLife(
        sim.terrain.placeLandmarksForBiome(),
        sim.terrain,
        sim.climate.config,
        disposables
      );
      expect(handle).not.toBeNull();
      const counts = countSceneDrawables(handle!.group, false);
      expect(counts.meshes).toBeGreaterThan(0);
      expect(counts.meshes).toBeLessThan(budget.maxMeshes);
      expect(handle!.group.userData.cullRegistry).toBeInstanceOf(DistanceCullRegistry);

      for (const item of disposables) {
        item.dispose();
      }
    }

    disposeSharedPrimitiveCache();
  });

  it('keeps single-pass instanced terrain prop triangle budgets < 1_000_000 for calypso_canyon and orrery_lab', () => {
    const budgets: Array<{
      world: 'velvet_shear' | 'free_flight';
      biome: string;
      maxTriangles: number;
    }> = [
      { world: 'velvet_shear', biome: 'calypso_canyon', maxTriangles: 1_000_000 },
      { world: 'free_flight', biome: 'orrery_lab', maxTriangles: 1_000_000 },
    ];

    for (const budget of budgets) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({ ...region(budget.world), expedition: true, encounterId: budget.world, spawns: [] });
      expect(sim.terrain.config.biome).toBe(budget.biome);

      const disposables: Array<{ dispose(): void }> = [];
      try {
        const handle = buildInstancedBiomeProps(
          sim.terrain,
          sim.climate.config,
          sim.encounter.calibrationRings,
          disposables
        );
        expect(handle).not.toBeNull();

        const root = new THREE.Group();
        for (const mesh of handle!.meshes) {
          root.add(mesh);
        }
        const counts = countSceneDrawables(root, false);
        expect(counts.instancedMeshes).toBeGreaterThan(0);
        expect(counts.triangles).toBeGreaterThan(0);
        expect(
          counts.triangles,
          `${budget.world} (${budget.biome}) instanced terrain props: ${counts.triangles} tris across ${counts.instancedMeshes} meshes`
        ).toBeLessThan(budget.maxTriangles);
      } finally {
        for (const item of disposables) {
          item.dispose();
        }
      }
    }
  });

  it('keeps OUTER_ROWS <= 24 and per-world terrain+water+prop static budget below 750_000 tris across all 8 worlds', () => {
    expect(
      OUTER_ROWS,
      `OUTER_ROWS (${OUTER_ROWS}) must stay <= 24 for ocean-swell outer water parity headroom`
    ).toBeLessThanOrEqual(24);

    const LIVE_CEILING = 750_000;
    const countGeoTris = (geo: THREE.BufferGeometry | null): number => {
      if (!geo) return 0;
      if (geo.index) return geo.index.count / 3;
      const pos = geo.getAttribute('position');
      return pos ? pos.count / 3 : 0;
    };

    const report: string[] = [];
    let maxWorldTris = 0;
    let worstWorld = '';

    for (const world of FLIGHT_WORLDS) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({ ...region(world), expedition: true, encounterId: world, spawns: [] });

      const disposables: Array<{ dispose(): void }> = [];
      let landGeo: THREE.BufferGeometry | null = null;
      let outerLandGeo: THREE.BufferGeometry | null = null;
      let waterGeo: THREE.BufferGeometry | null = null;
      let outerWaterGeo: THREE.BufferGeometry | null = null;

      try {
        landGeo = buildLandGrid(sim.terrain, sim.climate.config);
        outerLandGeo = outerGrid(landGeo, sim.terrain, false);
        waterGeo = buildWaterGrid(sim.terrain, sim.climate.config);
        if (waterGeo) {
          outerWaterGeo = outerGrid(waterGeo, sim.terrain, true);
        }

        const propsHandle = buildInstancedBiomeProps(
          sim.terrain,
          sim.climate.config,
          sim.encounter.calibrationRings,
          disposables
        );
        let propTris = 0;
        if (propsHandle) {
          const propRoot = new THREE.Group();
          for (const mesh of propsHandle.meshes) {
            propRoot.add(mesh);
          }
          propTris = countSceneDrawables(propRoot, false).triangles;
        }

        const landTris = countGeoTris(landGeo);
        const outerLandTris = countGeoTris(outerLandGeo);
        const waterTris = countGeoTris(waterGeo);
        const outerWaterTris = countGeoTris(outerWaterGeo);
        const totalTris = landTris + outerLandTris + waterTris + outerWaterTris + propTris;

        if (totalTris > maxWorldTris) {
          maxWorldTris = totalTris;
          worstWorld = world;
        }
        report.push(
          `${world}: total=${totalTris} (land=${landTris}, outerLand=${outerLandTris}, water=${waterTris}, outerWater=${outerWaterTris}, props=${propTris})`
        );
        expect(
          totalTris,
          `${world} static terrain+water+prop budget exceeded ${LIVE_CEILING}: ${report[report.length - 1]}`
        ).toBeLessThan(LIVE_CEILING);
      } finally {
        landGeo?.dispose();
        outerLandGeo?.dispose();
        waterGeo?.dispose();
        outerWaterGeo?.dispose();
        for (const item of disposables) {
          item.dispose();
        }
      }
    }

    expect(maxWorldTris, `worst=${worstWorld}\n${report.join('\n')}`).toBeLessThan(LIVE_CEILING);
  }, 30_000);

  it('triggerHapticPulse guards missing navigator/errors and reuses static effect & vibrate references', async () => {
    const allKinds: readonly HapticPulseKind[] = [
      'mach_boom',
      'vault_slap',
      'landing_roll',
      'landing_slam',
      'thin_ice_rupture',
      'kinetic_transfer',
      'secret_discover',
    ];

    // Safe with navigator undefined in headless Node.
    vi.stubGlobal('navigator', undefined);
    try {
      for (const kind of allKinds) {
        expect(() => triggerHapticPulse(kind)).not.toThrow();
      }
    } finally {
      vi.unstubAllGlobals();
    }

    // Verify vibrate + Gamepad playEffect invocations, static object identity, and error/rejection guards.
    const vibrateMock = vi.fn((_pattern: number | readonly number[]) => true);
    const rejectingPlayEffect = vi.fn((_type: string, _params: unknown) =>
      Promise.reject(new Error('tab unfocused'))
    );
    const throwingPlayEffect = vi.fn((_type: string, _params: unknown) => {
      throw new Error('gamepad disconnected');
    });
    const fakeNavigator = {
      vibrate: vibrateMock,
      getGamepads: vi.fn(() => [
        null,
        { vibrationActuator: { playEffect: rejectingPlayEffect } },
        { vibrationActuator: { playEffect: throwingPlayEffect } },
        { vibrationActuator: null },
      ]),
    };

    vi.stubGlobal('navigator', fakeNavigator);
    try {
      for (const kind of allKinds) {
        vibrateMock.mockClear();
        rejectingPlayEffect.mockClear();
        throwingPlayEffect.mockClear();

        triggerHapticPulse(kind);
        triggerHapticPulse(kind);

        expect(vibrateMock).toHaveBeenCalledTimes(2);
        expect(rejectingPlayEffect).toHaveBeenCalledTimes(2);
        expect(throwingPlayEffect).toHaveBeenCalledTimes(2);

        // Strict === reference reuse guarantees zero per-call pattern/effect heap allocations.
        expect(vibrateMock.mock.calls[0][0]).toBe(vibrateMock.mock.calls[1][0]);
        expect(rejectingPlayEffect.mock.calls[0][0]).toBe('dual-rumble');
        expect(rejectingPlayEffect.mock.calls[0][1]).toBe(rejectingPlayEffect.mock.calls[1][1]);
        expect(Object.isFrozen(rejectingPlayEffect.mock.calls[0][1])).toBe(true);
      }

      // Unknown runtime key and prototype property names must be ignored safely.
      vibrateMock.mockClear();
      rejectingPlayEffect.mockClear();
      triggerHapticPulse('toString' as HapticPulseKind);
      triggerHapticPulse('unknown_kind' as HapticPulseKind);
      expect(vibrateMock).not.toHaveBeenCalled();
      expect(rejectingPlayEffect).not.toHaveBeenCalled();

      // Flush microtask queue so any unhandled promise rejection from playEffect would surface.
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
