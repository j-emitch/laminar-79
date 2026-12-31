import type { PerfMetricsSnapshot, QualityTier } from '../sim/vehicleMode';

/**
 * Minimal structural subset of THREE.WebGLRenderer needed to sample frame metrics
 * without pulling runtime Three.js into pure performance governance logic.
 */
export interface PerfRendererLike {
  info: {
    render: {
      calls: number;
      triangles: number;
    };
    memory: {
      geometries: number;
      textures: number;
    };
  };
  getPixelRatio?: () => number;
}

export interface FrameGovernorOptions {
  /** Native display pixel ratio (defaults to window.devicePixelRatio or 1). */
  nativePixelRatio?: number;
  /** Initial quality tier before adaptive samples accumulate. Defaults to 'ULTRA'. */
  initialTier?: QualityTier;
  /** Exponential moving average smoothing factor in (0, 1]. Defaults to 0.08. */
  emaAlpha?: number;
  /** Minimum cooldown (ms) after stepping quality down. Defaults to 1500 ms. */
  downCooldownMs?: number;
  /** Minimum cooldown (ms) after stepping quality up. Defaults to 3500 ms. */
  upCooldownMs?: number;
}

interface TierProfile {
  readonly tier: QualityTier;
  readonly maxDpr: number;
  readonly shadowRefreshEveryNFrames: 1 | 2 | 3 | 4;
  readonly bloomEnabled: boolean;
  /** EMA frame time (ms) above which governor prepares to step down. */
  readonly stepDownMs: number;
  /** EMA frame time (ms) below which governor prepares to step up. */
  readonly stepUpMs: number;
}

const TIER_ORDER: readonly TierProfile[] = [
  {
    tier: 'ULTRA',
    maxDpr: 1.5,
    shadowRefreshEveryNFrames: 1,
    bloomEnabled: true,
    stepDownMs: 20.5,
    stepUpMs: 0,
  },
  {
    tier: 'HIGH',
    maxDpr: 1.25,
    shadowRefreshEveryNFrames: 2,
    bloomEnabled: true,
    stepDownMs: 26.0,
    stepUpMs: 14.2,
  },
  {
    tier: 'BALANCED',
    maxDpr: 1.0,
    shadowRefreshEveryNFrames: 3,
    bloomEnabled: true,
    stepDownMs: 36.0,
    stepUpMs: 18.0,
  },
  {
    tier: 'PERF',
    maxDpr: 0.85,
    shadowRefreshEveryNFrames: 4,
    bloomEnabled: false,
    stepDownMs: Number.POSITIVE_INFINITY,
    stepUpMs: 24.0,
  },
] as const;

const MIN_MANAGED_DPR = 0.85;
const MAX_MANAGED_DPR = 1.5;
const MIN_SAMPLE_MS = 0.25;
const MAX_SAMPLE_MS = 250;
const SEVERE_FRAME_MS = 100;
const SEVERE_DOWN_STREAK_FRAMES = 3;
const SEVERE_DOWN_COOLDOWN_CAP_MS = 300;
const DOWN_STREAK_FRAMES = 10;
const UP_STREAK_FRAMES = 24;
const INITIAL_WARMUP_SAMPLES = 10;

function readDefaultNativeDpr(): number {
  if (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0) {
    return window.devicePixelRatio;
  }
  return 1;
}

function tierIndexFor(tier: QualityTier): number {
  for (let i = 0; i < TIER_ORDER.length; i++) {
    if (TIER_ORDER[i].tier === tier) return i;
  }
  return 0;
}

function clampDprForProfile(profileDpr: number, nativeDpr: number): number {
  const safeNative = Number.isFinite(nativeDpr) && nativeDpr > 0 ? nativeDpr : 1;
  const upper = Math.min(MAX_MANAGED_DPR, safeNative);
  const lower = Math.min(MIN_MANAGED_DPR, upper);
  if (profileDpr < lower) return lower;
  if (profileDpr > upper) return upper;
  return profileDpr;
}

function finiteNonNegative(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Zero-GC adaptive frame-time governor with EMA smoothing and hysteresis cooldown.
 * Steps quality tiers ('ULTRA' -> 'HIGH' -> 'BALANCED' -> 'PERF') to stabilize frame pacing
 * without thrashing DPR or shadow refresh cadence on transient spikes.
 */
export class FrameGovernor {
  private nativePixelRatio: number;
  private tierIdx: number;
  private readonly emaAlpha: number;
  private readonly downCooldownMs: number;
  private readonly upCooldownMs: number;
  private readonly initialTierIdx: number;

  private _emaFrameMs = 16.67;
  private _targetPixelRatio: number;
  private hasSample = false;
  private sampleCount = 0;
  private cooldownRemainingMs = 0;
  private downStreak = 0;
  private upStreak = 0;
  private severeDownStreak = 0;
  private _pinned = false;

  private readonly reusableSnapshot: PerfMetricsSnapshot = {
    fps: 60,
    frameMs: 16.67,
    drawCalls: 0,
    triangles: 0,
    pixelRatio: 1,
    qualityTier: 'ULTRA',
    geometries: 0,
    textures: 0,
  };

  constructor(options: FrameGovernorOptions = {}) {
    const rawNative = options.nativePixelRatio ?? readDefaultNativeDpr();
    this.nativePixelRatio = Number.isFinite(rawNative) && rawNative > 0 ? rawNative : 1;
    this.initialTierIdx = options.initialTier ? tierIndexFor(options.initialTier) : 0;
    this.tierIdx = this.initialTierIdx;

    const alpha = options.emaAlpha ?? 0.08;
    this.emaAlpha = Number.isFinite(alpha) && alpha > 0 && alpha <= 1 ? alpha : 0.08;

    const downCd = options.downCooldownMs ?? 1500;
    this.downCooldownMs = Number.isFinite(downCd) && downCd >= 0 ? downCd : 1500;

    const upCd = options.upCooldownMs ?? 3500;
    this.upCooldownMs = Number.isFinite(upCd) && upCd >= 0 ? upCd : 3500;

    this._targetPixelRatio = clampDprForProfile(TIER_ORDER[this.tierIdx].maxDpr, this.nativePixelRatio);
    this.reusableSnapshot.qualityTier = TIER_ORDER[this.tierIdx].tier;
    this.reusableSnapshot.pixelRatio = this._targetPixelRatio;
  }

  public get qualityTier(): QualityTier {
    return TIER_ORDER[this.tierIdx].tier;
  }

  public get targetPixelRatio(): number {
    return this._targetPixelRatio;
  }

  public get shadowRefreshEveryNFrames(): 1 | 2 | 3 | 4 {
    return TIER_ORDER[this.tierIdx].shadowRefreshEveryNFrames;
  }

  public get bloomEnabled(): boolean {
    return TIER_ORDER[this.tierIdx].bloomEnabled;
  }

  public get emaFrameMs(): number {
    return this._emaFrameMs;
  }

  public get fps(): number {
    if (this._emaFrameMs <= 0 || !Number.isFinite(this._emaFrameMs)) return 0;
    const raw = 1000 / this._emaFrameMs;
    const clamped = raw > 999 ? 999 : raw < 0 ? 0 : raw;
    return Math.round(clamped * 10) / 10;
  }

  /**
   * Update native device pixel ratio (e.g. after moving window between displays).
   * Returns true if targetPixelRatio changed.
   */
  public setNativePixelRatio(nativeDpr: number): boolean {
    if (!Number.isFinite(nativeDpr) || nativeDpr <= 0) return false;
    this.nativePixelRatio = nativeDpr;
    const nextDpr = clampDprForProfile(TIER_ORDER[this.tierIdx].maxDpr, this.nativePixelRatio);
    if (Math.abs(nextDpr - this._targetPixelRatio) > 1e-4) {
      this._targetPixelRatio = nextDpr;
      return true;
    }
    return false;
  }

  public get isPinned(): boolean {
    return this._pinned;
  }

  /**
   * Manually select the active quality tier, recomputing `targetPixelRatio` and resetting
   * adaptive hysteresis streaks/samples so the requested tier takes effect immediately.
   * When `pinned` is `true`, adaptive tier stepping is suppressed (useful for deterministic
   * captures/benchmarks); defaults to `false` to preserve adaptive gameplay scaling.
   * Unknown tier strings are safely ignored.
   */
  public setQualityTier(tier: QualityTier, pinned?: boolean): void {
    let idx = -1;
    for (let i = 0; i < TIER_ORDER.length; i++) {
      if (TIER_ORDER[i].tier === tier) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return;
    this.tierIdx = idx;
    this._pinned = pinned === true;
    this._targetPixelRatio = clampDprForProfile(TIER_ORDER[idx].maxDpr, this.nativePixelRatio);
    this.downStreak = 0;
    this.upStreak = 0;
    this.severeDownStreak = 0;
    // PERF bypasses post-processing. Give that path the normal recovery
    // interval before a burst of cheap frames can turn the composer back on.
    this.cooldownRemainingMs = tier === 'PERF' && !this._pinned ? this.upCooldownMs : 0;
    this.hasSample = false;
    this.sampleCount = 0;
    this.reusableSnapshot.qualityTier = TIER_ORDER[idx].tier;
    this.reusableSnapshot.pixelRatio = this._targetPixelRatio;
  }

  /**
   * Record one rendered frame duration (wall-clock ms).
   * Returns true strictly when qualityTier or targetPixelRatio changed.
   */
  public recordFrame(frameMs: number): boolean {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return false;
    const sample =
      frameMs < MIN_SAMPLE_MS ? MIN_SAMPLE_MS : frameMs > MAX_SAMPLE_MS ? MAX_SAMPLE_MS : frameMs;

    if (!this.hasSample) {
      this._emaFrameMs = sample;
      this.hasSample = true;
    } else {
      this._emaFrameMs += (sample - this._emaFrameMs) * this.emaAlpha;
    }
    this.sampleCount++;

    if (this.cooldownRemainingMs > 0) {
      this.cooldownRemainingMs = Math.max(0, this.cooldownRemainingMs - sample);
    }

    if (this._pinned) {
      this.downStreak = 0;
      this.upStreak = 0;
      this.severeDownStreak = 0;
      return false;
    }

    if (sample > SEVERE_FRAME_MS) {
      this.severeDownStreak++;
      if (this.severeDownStreak >= SEVERE_DOWN_STREAK_FRAMES && this.tierIdx < TIER_ORDER.length - 1) {
        const prevTierIdx = this.tierIdx;
        const prevDpr = this._targetPixelRatio;
        this.tierIdx++;
        this.severeDownStreak = 0;
        this.downStreak = 0;
        this.upStreak = 0;
        this.cooldownRemainingMs = Math.min(this.downCooldownMs, SEVERE_DOWN_COOLDOWN_CAP_MS);
        this._targetPixelRatio = clampDprForProfile(TIER_ORDER[this.tierIdx].maxDpr, this.nativePixelRatio);
        return this.tierIdx !== prevTierIdx || Math.abs(this._targetPixelRatio - prevDpr) > 1e-4;
      }
    } else {
      this.severeDownStreak = 0;
    }

    if (this.sampleCount < INITIAL_WARMUP_SAMPLES) {
      return false;
    }

    const profile = TIER_ORDER[this.tierIdx];
    const wantsDown = this.tierIdx < TIER_ORDER.length - 1 && this._emaFrameMs > profile.stepDownMs;
    const wantsUp = this.tierIdx > 0 && this._emaFrameMs < profile.stepUpMs;

    if (wantsDown) {
      this.downStreak++;
      this.upStreak = 0;
    } else if (wantsUp) {
      this.upStreak++;
      this.downStreak = 0;
    } else {
      this.downStreak = 0;
      this.upStreak = 0;
      return false;
    }

    if (this.cooldownRemainingMs > 0) {
      return false;
    }

    const prevTierIdx = this.tierIdx;
    const prevDpr = this._targetPixelRatio;

    if (wantsDown && this.downStreak >= DOWN_STREAK_FRAMES) {
      this.tierIdx++;
      this.downStreak = 0;
      this.upStreak = 0;
      this.cooldownRemainingMs = this.downCooldownMs;
    } else if (wantsUp && this.upStreak >= UP_STREAK_FRAMES) {
      this.tierIdx--;
      this.downStreak = 0;
      this.upStreak = 0;
      this.cooldownRemainingMs = this.upCooldownMs;
    } else {
      return false;
    }

    this._targetPixelRatio = clampDprForProfile(TIER_ORDER[this.tierIdx].maxDpr, this.nativePixelRatio);
    return this.tierIdx !== prevTierIdx || Math.abs(this._targetPixelRatio - prevDpr) > 1e-4;
  }

  /**
   * Populate a zero-GC performance snapshot from the active WebGLRenderer.
   * When `targetOut` is omitted, reuses and returns an internal snapshot object.
   */
  public getPerfSnapshot(
    renderer: PerfRendererLike,
    targetOut?: PerfMetricsSnapshot
  ): PerfMetricsSnapshot {
    const out = targetOut ?? this.reusableSnapshot;
    const infoRender = renderer.info.render;
    const infoMem = renderer.info.memory;
    const liveDpr =
      typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : this._targetPixelRatio;

    out.fps = this.fps;
    out.frameMs = Math.round(finiteNonNegative(this._emaFrameMs) * 100) / 100;
    out.drawCalls = Math.round(finiteNonNegative(infoRender.calls));
    out.triangles = Math.round(finiteNonNegative(infoRender.triangles));
    out.pixelRatio = Number.isFinite(liveDpr) && liveDpr > 0 ? liveDpr : this._targetPixelRatio;
    out.qualityTier = TIER_ORDER[this.tierIdx].tier;
    out.geometries = Math.round(finiteNonNegative(infoMem.geometries));
    out.textures = Math.round(finiteNonNegative(infoMem.textures));
    return out;
  }

  public reset(): void {
    this.tierIdx = this.initialTierIdx;
    this._emaFrameMs = 16.67;
    this._targetPixelRatio = clampDprForProfile(TIER_ORDER[this.tierIdx].maxDpr, this.nativePixelRatio);
    this.reusableSnapshot.qualityTier = TIER_ORDER[this.tierIdx].tier;
    this.reusableSnapshot.pixelRatio = this._targetPixelRatio;
    this.reusableSnapshot.frameMs = 16.67;
    this.reusableSnapshot.fps = 60;
    this.hasSample = false;
    this.sampleCount = 0;
    this.cooldownRemainingMs = 0;
    this.downStreak = 0;
    this.upStreak = 0;
    this.severeDownStreak = 0;
    this._pinned = false;
  }
}
