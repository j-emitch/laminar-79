import { rotateBinauralPan } from '../cockpit/headKinematics';
import type { ScannerBearingCone } from '../sim/discoveryAtlas';
import { clamp } from '../sim/math';
import { ALL_SURFACE_MATERIALS, type SurfaceMaterialKind } from '../sim/vehicleMode';

export const WALL_RUN_PAN_MAGNITUDE = 0.72;
export const SCANNER_BEAR_PAN_MAX = 0.72;
export const RCS_PAN_MAX = 0.8;
export const FOOTSTEP_ALTERNATE_PAN = 0.14;
export const MIN_AUDIO_GAIN = 0.0001;
export const MIN_AUDIO_FREQ_HZ = 20;
export const MAX_AUDIO_FREQ_HZ = 20000;

export type NoiseBufferKind = 'white' | 'pink' | 'brown' | 'crackle';
export type TraversalContact = 'grip' | 'release' | 'spring';
export type InteractableCueKind =
  | 'tidal_bell'
  | 'alpine_windsock'
  | 'solar_relay'
  | 'biome_cairn'
  | 'gravity_monolith'
  | 'aurora_beacon_tuner'
  | 'biolum_flora'
  | 'ice_core_beacon'
  | 'generic';

export interface SurfaceFootstepRecipe {
  readonly kind: SurfaceMaterialKind;
  readonly label: string;
  readonly noiseBufferKind: NoiseBufferKind;
  readonly filterType: BiquadFilterType;
  readonly noiseFreqHz: number;
  readonly noiseQ: number;
  readonly noiseGain: number;
  readonly attackSec: number;
  readonly decaySec: number;
  readonly bodyFreqHz: number;
  readonly bodyEndFreqHz: number;
  readonly bodyGain: number;
  readonly bodyDecaySec: number;
  readonly toneType: OscillatorType | null;
  readonly toneFreqHz: number;
  readonly toneEndFreqHz: number;
  readonly toneGain: number;
  readonly toneDecaySec: number;
  readonly reverbSendGain: number;
  /** Secondary grain impulse offset in seconds (0 = none, >0 = snow/salt/ice multi-grain crunch) */
  readonly grainOffsetSec: number;
  readonly grainGainRatio: number;
}

/**
 * Exhaustive spectral and envelope recipes for all 9 SurfaceMaterialKind surfaces.
 * Every surface has a distinct filter center, Q resonance, buffer texture, body pitch,
 * optional tonal signature, and envelope decay.
 */
export const SURFACE_FOOTSTEP_RECIPES: Readonly<Record<SurfaceMaterialKind, SurfaceFootstepRecipe>> = {
  snow: {
    kind: 'snow',
    label: 'snow_crunch',
    noiseBufferKind: 'crackle',
    filterType: 'bandpass',
    noiseFreqHz: 1180,
    noiseQ: 1.35,
    noiseGain: 0.42,
    attackSec: 0.008,
    decaySec: 0.145,
    bodyFreqHz: 82,
    bodyEndFreqHz: 46,
    bodyGain: 0.16,
    bodyDecaySec: 0.075,
    toneType: null,
    toneFreqHz: 0,
    toneEndFreqHz: 0,
    toneGain: 0,
    toneDecaySec: 0,
    reverbSendGain: 0.22,
    grainOffsetSec: 0.032,
    grainGainRatio: 0.62,
  },
  sand: {
    kind: 'sand',
    label: 'sand_grit',
    noiseBufferKind: 'pink',
    filterType: 'bandpass',
    noiseFreqHz: 1760,
    noiseQ: 0.92,
    noiseGain: 0.38,
    attackSec: 0.012,
    decaySec: 0.175,
    bodyFreqHz: 68,
    bodyEndFreqHz: 42,
    bodyGain: 0.14,
    bodyDecaySec: 0.085,
    toneType: null,
    toneFreqHz: 0,
    toneEndFreqHz: 0,
    toneGain: 0,
    toneDecaySec: 0,
    reverbSendGain: 0.18,
    grainOffsetSec: 0.044,
    grainGainRatio: 0.45,
  },
  obsidian: {
    kind: 'obsidian',
    label: 'obsidian_glassy_click',
    noiseBufferKind: 'white',
    filterType: 'highpass',
    noiseFreqHz: 3450,
    noiseQ: 4.8,
    noiseGain: 0.34,
    attackSec: 0.0015,
    decaySec: 0.044,
    bodyFreqHz: 310,
    bodyEndFreqHz: 155,
    bodyGain: 0.20,
    bodyDecaySec: 0.034,
    toneType: 'sine',
    toneFreqHz: 2140,
    toneEndFreqHz: 1620,
    toneGain: 0.19,
    toneDecaySec: 0.052,
    reverbSendGain: 0.38,
    grainOffsetSec: 0,
    grainGainRatio: 0,
  },
  ice: {
    kind: 'ice',
    label: 'ice_crampon_bite',
    noiseBufferKind: 'crackle',
    filterType: 'bandpass',
    noiseFreqHz: 2680,
    noiseQ: 3.6,
    noiseGain: 0.44,
    attackSec: 0.002,
    decaySec: 0.095,
    bodyFreqHz: 185,
    bodyEndFreqHz: 95,
    bodyGain: 0.22,
    bodyDecaySec: 0.05,
    toneType: 'triangle',
    toneFreqHz: 1460,
    toneEndFreqHz: 1120,
    toneGain: 0.16,
    toneDecaySec: 0.072,
    reverbSendGain: 0.44,
    grainOffsetSec: 0.021,
    grainGainRatio: 0.58,
  },
  grass: {
    kind: 'grass',
    label: 'grass_brush',
    noiseBufferKind: 'pink',
    filterType: 'bandpass',
    noiseFreqHz: 1420,
    noiseQ: 0.72,
    noiseGain: 0.31,
    attackSec: 0.016,
    decaySec: 0.155,
    bodyFreqHz: 64,
    bodyEndFreqHz: 38,
    bodyGain: 0.13,
    bodyDecaySec: 0.08,
    toneType: null,
    toneFreqHz: 0,
    toneEndFreqHz: 0,
    toneGain: 0,
    toneDecaySec: 0,
    reverbSendGain: 0.16,
    grainOffsetSec: 0,
    grainGainRatio: 0,
  },
  rock: {
    kind: 'rock',
    label: 'rock_boot_clack',
    noiseBufferKind: 'white',
    filterType: 'bandpass',
    noiseFreqHz: 980,
    noiseQ: 2.35,
    noiseGain: 0.38,
    attackSec: 0.0025,
    decaySec: 0.068,
    bodyFreqHz: 225,
    bodyEndFreqHz: 92,
    bodyGain: 0.28,
    bodyDecaySec: 0.058,
    toneType: 'triangle',
    toneFreqHz: 520,
    toneEndFreqHz: 310,
    toneGain: 0.09,
    toneDecaySec: 0.036,
    reverbSendGain: 0.34,
    grainOffsetSec: 0,
    grainGainRatio: 0,
  },
  salt: {
    kind: 'salt',
    label: 'salt_dry_crust',
    noiseBufferKind: 'crackle',
    filterType: 'bandpass',
    noiseFreqHz: 2320,
    noiseQ: 2.85,
    noiseGain: 0.41,
    attackSec: 0.003,
    decaySec: 0.112,
    bodyFreqHz: 118,
    bodyEndFreqHz: 62,
    bodyGain: 0.15,
    bodyDecaySec: 0.048,
    toneType: 'sine',
    toneFreqHz: 3180,
    toneEndFreqHz: 2540,
    toneGain: 0.07,
    toneDecaySec: 0.028,
    reverbSendGain: 0.24,
    grainOffsetSec: 0.026,
    grainGainRatio: 0.7,
  },
  water: {
    kind: 'water',
    label: 'water_splash',
    noiseBufferKind: 'pink',
    filterType: 'bandpass',
    noiseFreqHz: 1040,
    noiseQ: 1.08,
    noiseGain: 0.48,
    attackSec: 0.006,
    decaySec: 0.245,
    bodyFreqHz: 175,
    bodyEndFreqHz: 90,
    bodyGain: 0.22,
    bodyDecaySec: 0.11,
    toneType: 'sine',
    toneFreqHz: 280,
    toneEndFreqHz: 520,
    toneGain: 0.08,
    toneDecaySec: 0.065,
    reverbSendGain: 0.30,
    grainOffsetSec: 0.048,
    grainGainRatio: 0.52,
  },
  dock: {
    kind: 'dock',
    label: 'dock_hollow_plank',
    noiseBufferKind: 'brown',
    filterType: 'bandpass',
    noiseFreqHz: 430,
    noiseQ: 2.75,
    noiseGain: 0.32,
    attackSec: 0.003,
    decaySec: 0.132,
    bodyFreqHz: 148,
    bodyEndFreqHz: 76,
    bodyGain: 0.36,
    bodyDecaySec: 0.115,
    toneType: 'triangle',
    toneFreqHz: 262,
    toneEndFreqHz: 178,
    toneGain: 0.24,
    toneDecaySec: 0.125,
    reverbSendGain: 0.42,
    grainOffsetSec: 0.018,
    grainGainRatio: 0.42,
  },
};

export interface JourneymanScannerInput {
  active: boolean;
  signalStrength: number;
  bearingCone: ScannerBearingCone;
  pulseRateHz?: number;
  resonanceFreqHz?: number;
}

export interface JourneymanAudioState {
  /** Linear speed in m/s driving Runner's Flow wind-rush bandpass */
  speedMs?: number;
  /** Normalized Runner's Flow intensity (0..1) */
  flowFactor?: number;
  /** Explicit vacuum flag (derives vacuumFactor = 1 if omitted) */
  inVacuum?: boolean;
  /** Continuous vacuum transition factor (0..1) */
  vacuumFactor?: number;
  /** Cavern / enclosed overhang reverb wetness factor (0..1) */
  cavernFactor?: number;
  /** Camera/ear submersion depth in meters (> 0.1 enables low-pass underwater muffle & bubble bed) */
  underwaterDepthM?: number;
  /** Max-Q aerodynamic structural load (0..1) */
  maxQFactor?: number;
  /** Atmospheric reentry thermal load (0..1) */
  reentryHeat?: number;
  /** Alias for AeroState / engine reentryHeatFactor (0..1) */
  reentryHeatFactor?: number;
  /** Suppress plasma roar bed when another audio layer owns it while keeping pre-blackout VHF static ramp active */
  suppressReentryRoar?: boolean;
  /** Active VHF plasma ionization blackout state */
  isVhfBlackout?: boolean;
  /** Alias for vhfBlackoutActive */
  vhfBlackoutActive?: boolean;
  /** One-tick carrier reacquisition edge; triggers squelch pop automatically */
  carrierReacquired?: boolean;
  /**
   * Optional head yaw (rad, + = looking left) for binaural scanner panning.
   * NOTE: `evaluateHarmonicScanner` outputs `bearingCone` in the player's facing frame (`ofs.yaw`).
   * Pass ONLY relative head-look offset (never cumulative world `totalHeadYawRad`), or prefer
   * `scannerLookYawRad` / `scannerYawAlreadyApplied: true` to prevent double-rotation.
   */
  headYawRad?: number;
  /** Explicit relative head-look yaw (rad, + = looking left) for scanner panning; overrides `headYawRad`. */
  scannerLookYawRad?: number;
  /** When `true`, forces scanner pan rotation angle to `0` even if `headYawRad` carries world yaw. */
  scannerYawAlreadyApplied?: boolean;
  /** Optional mute override */
  muted?: boolean;
  /** Passive Harmonic Resonance Scanner output (compatible with HarmonicScannerOutput) */
  scanner?: JourneymanScannerInput | null;
  /** Zero-allocation flat scanner fields (used if `scanner` object is omitted) */
  scannerActive?: boolean;
  scannerSignalStrength?: number;
  scannerBearingCone?: ScannerBearingCone;
  scannerPulseRateHz?: number;
  scannerResonanceFreqHz?: number;
}

export type JourneymanAudioInput = JourneymanAudioState;

/**
 * Pure helper computing clamped cavern / enclosed-space wetness factor (0..1)
 * from arch, overhang, and cenote proximity cues for `cavernFactor`.
 */
export function computeCavernFactor(
  overhangProximity: number,
  cenoteDepthFactor = 0,
  archProximity = 0
): number {
  const o = finite01(overhangProximity);
  const c = finite01(cenoteDepthFactor);
  const a = finite01(archProximity);
  return clamp(Math.max(o, c, a * 0.85), 0, 1);
}

export interface JourneymanAudioOptions {
  /** Optional explicit destination node (defaults to ctx.destination) */
  destination?: AudioNode;
  /** Initial master gain (0..1, default 0.75) */
  masterGain?: number;
  /** Start muted (default false) */
  muted?: boolean;
}

export interface JourneymanAudioTelemetry {
  ready: boolean;
  muted: boolean;
  stepCount: number;
  lastSurface: SurfaceMaterialKind | null;
  lastWetBoot: boolean;
  lastStepPan: number;
  wallTapCount: number;
  lastWallTapPan: number;
  vaultSlapCount: number;
  landingCount: number;
  lastLandingRolledClean: boolean;
  hydraulicCount: number;
  lastHydraulicDeploying: boolean;
  machBoomCount: number;
  vhfCarrierPopCount: number;
  scannerPulseCount: number;
  windFreqHz: number;
  windGain: number;
  reverbWetGain: number;
  dryGain: number;
  maxQGain: number;
  vacuumGain: number;
  reentryGain: number;
  vhfStaticGain: number;
  scannerPan: number;
  scannerFreqHz: number;
  scannerPulseRateHz: number;
  slideActive: boolean;
  lastSlideSurface: SurfaceMaterialKind | null;
  slideFreqHz: number;
  slideGain: number;
  slideTriggerCount: number;
  rcsPuffCount: number;
  lastRcsPan: number;
  rcsJetActive: boolean;
  rcsJetLevel: number;
  rcsJetGain: number;
  rcsJetPan: number;
  underwaterActive: boolean;
  underwaterMuffleFreqHz: number;
  underwaterBubbleGain: number;
  interactableCueCount: number;
  lastInteractableCueKind: InteractableCueKind | null;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function finite01(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return clamp(value, 0, 1);
}

function safeFreq(hz: number): number {
  if (!Number.isFinite(hz)) return 440;
  return clamp(hz, MIN_AUDIO_FREQ_HZ, MAX_AUDIO_FREQ_HZ);
}

function safeGain(g: number): number {
  if (!Number.isFinite(g)) return MIN_AUDIO_GAIN;
  return clamp(g, MIN_AUDIO_GAIN, 1.5);
}

function setParamValue(param: AudioParam | null | undefined, value: number, now: number): void {
  if (!param || !Number.isFinite(value)) return;
  if (typeof param.setValueAtTime === 'function' && Number.isFinite(now)) {
    param.setValueAtTime(value, now);
  }
  param.value = value;
}

function setParamTarget(param: AudioParam | null | undefined, value: number, now: number, tau: number): void {
  if (!param || !Number.isFinite(value)) return;
  if (
    typeof param.setTargetAtTime === 'function' &&
    Number.isFinite(now) &&
    Number.isFinite(tau) &&
    tau > 0
  ) {
    param.setTargetAtTime(value, now, tau);
    return;
  }
  param.value = value;
}

function rampParamExp(param: AudioParam | null | undefined, value: number, endTime: number): void {
  if (!param || !Number.isFinite(value)) return;
  const clamped = Math.max(MIN_AUDIO_GAIN, value);
  if (typeof param.exponentialRampToValueAtTime === 'function' && Number.isFinite(endTime)) {
    param.exponentialRampToValueAtTime(clamped, endTime);
  }
}

function rampParamLin(param: AudioParam | null | undefined, value: number, endTime: number): void {
  if (!param || !Number.isFinite(value)) return;
  if (typeof param.linearRampToValueAtTime === 'function' && Number.isFinite(endTime)) {
    param.linearRampToValueAtTime(value, endTime);
  }
}

function cancelParam(param: AudioParam | null | undefined, now: number): void {
  if (!param) return;
  if (typeof param.cancelScheduledValues === 'function' && Number.isFinite(now)) {
    param.cancelScheduledValues(now);
  }
}

function disconnectSafe(node: AudioNode | null | undefined): void {
  if (!node || typeof node.disconnect !== 'function') return;
  try {
    node.disconnect();
  } catch {
    // Already disconnected or torn down
  }
}

function stopSafe(node: AudioScheduledSourceNode | null | undefined): void {
  if (!node || typeof node.stop !== 'function') return;
  try {
    node.stop();
  } catch {
    // Already stopped or never started
  }
}

function getContextCtor(): (new () => AudioContext) | null {
  const win = (globalThis as { window?: { AudioContext?: new () => AudioContext; webkitAudioContext?: new () => AudioContext } }).window;
  if (win) {
    if (typeof win.AudioContext === 'function') return win.AudioContext;
    if (typeof win.webkitAudioContext === 'function') return win.webkitAudioContext;
  }
  const globalCtor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext;
  return typeof globalCtor === 'function' ? globalCtor : null;
}

export function getSurfaceFootstepRecipe(kind: SurfaceMaterialKind): SurfaceFootstepRecipe {
  return SURFACE_FOOTSTEP_RECIPES[kind] ?? SURFACE_FOOTSTEP_RECIPES.rock;
}

export function getAllSurfaceMaterialKinds(): readonly SurfaceMaterialKind[] {
  return ALL_SURFACE_MATERIALS;
}

/**
 * D9 Procedural Binaural Spatial WebAudio Subsystem for Journeyman Surface,
 * Parkour, Max-Q / Vacuum / Reentry / VHF Blackout, and Harmonic Resonance Scanner audio.
 *
 * Safe to instantiate and drive in Node/Vitest with `null` or minimal mock `AudioContext`.
 * `update(state, dt)` performs strictly zero heap allocations.
 */
export class JourneymanAudioEngine {
  private ctx: AudioContext | null = null;
  private ownsContext = false;
  private destinationOverride: AudioNode | null = null;
  private headsetDestinationOverride: AudioNode | null = null;
  private dualBusMode = false;
  private initialized = false;
  private disposed = false;
  private muted = false;
  private masterGainLevel = 0.75;

  // Core routing buses
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private headsetDryBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private cavernConvolver: ConvolverNode | null = null;
  private reverbWetGain: GainNode | null = null;

  // Pre-generated procedural noise buffers (created once on init)
  private whiteBuf: AudioBuffer | null = null;
  private pinkBuf: AudioBuffer | null = null;
  private brownBuf: AudioBuffer | null = null;
  private crackleBuf: AudioBuffer | null = null;
  private cavernIrBuf: AudioBuffer | null = null;

  // Persistent continuous beds (zero-GC modulation inside update())
  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private maxQNoiseSource: AudioBufferSourceNode | null = null;
  private maxQBandpass: BiquadFilterNode | null = null;
  private maxQOsc: OscillatorNode | null = null;
  private maxQGain: GainNode | null = null;

  private vacuumOsc1: OscillatorNode | null = null;
  private vacuumOsc2: OscillatorNode | null = null;
  private vacuumLowpass: BiquadFilterNode | null = null;
  private vacuumGain: GainNode | null = null;

  private reentrySource: AudioBufferSourceNode | null = null;
  private reentryFilter: BiquadFilterNode | null = null;
  private reentryGain: GainNode | null = null;

  private vhfStaticSource: AudioBufferSourceNode | null = null;
  private vhfStaticFilter: BiquadFilterNode | null = null;
  private vhfStaticGain: GainNode | null = null;

  // Persistent Harmonic Resonance Scanner pulse voice (zero-GC pulse triggering)
  private scannerOsc: OscillatorNode | null = null;
  private scannerHarmonicOsc: OscillatorNode | null = null;
  private scannerHarmonicGain: GainNode | null = null;
  private scannerFilter: BiquadFilterNode | null = null;
  private scannerPanner: StereoPannerNode | null = null;
  private scannerGain: GainNode | null = null;

  // Persistent 9-surface on-foot slide scrape bed (zero-GC modulation via setSlideScrape)
  private slideWhiteSource: AudioBufferSourceNode | null = null;
  private slidePinkSource: AudioBufferSourceNode | null = null;
  private slideBrownSource: AudioBufferSourceNode | null = null;
  private slideCrackleSource: AudioBufferSourceNode | null = null;
  private slideWhiteGain: GainNode | null = null;
  private slidePinkGain: GainNode | null = null;
  private slideBrownGain: GainNode | null = null;
  private slideCrackleGain: GainNode | null = null;
  private slideFilter: BiquadFilterNode | null = null;
  private slideGain: GainNode | null = null;
  private slideReverbTap: GainNode | null = null;

  // Persistent binaural cold-gas RCS hiss bed (zero-GC modulation via setRcsJetLevel)
  private rcsSource: AudioBufferSourceNode | null = null;
  private rcsFilter: BiquadFilterNode | null = null;
  private rcsGain: GainNode | null = null;
  private rcsPanner: StereoPannerNode | null = null;

  // Persistent underwater low-pass muffle & bubble bed (placed after RCS bed to keep biquad indices intact)
  private waterMuffleFilter: BiquadFilterNode | null = null;
  private underwaterBubbleSource: AudioBufferSourceNode | null = null;
  private underwaterBubbleFilter: BiquadFilterNode | null = null;
  private underwaterBubbleGain: GainNode | null = null;

  // Deterministic phase / PRNG accumulators (primitive fields, zero GC)
  private lcgState = 0x51a7f3c9;
  private continuousTime = 0;
  private scannerPhase = 0;
  private creakPhase = 0;
  private underwaterPhase = 0;
  private underwaterWasActive = false;
  private lastCarrierReacquired = false;

  // Pre-allocated telemetry snapshot (mutated in place for zero-GC inspection)
  private readonly telemetry: JourneymanAudioTelemetry = {
    ready: false,
    muted: false,
    stepCount: 0,
    lastSurface: null,
    lastWetBoot: false,
    lastStepPan: 0,
    wallTapCount: 0,
    lastWallTapPan: 0,
    vaultSlapCount: 0,
    landingCount: 0,
    lastLandingRolledClean: false,
    hydraulicCount: 0,
    lastHydraulicDeploying: false,
    machBoomCount: 0,
    vhfCarrierPopCount: 0,
    scannerPulseCount: 0,
    windFreqHz: 260,
    windGain: MIN_AUDIO_GAIN,
    reverbWetGain: 0.02,
    dryGain: 1,
    maxQGain: MIN_AUDIO_GAIN,
    vacuumGain: MIN_AUDIO_GAIN,
    reentryGain: MIN_AUDIO_GAIN,
    vhfStaticGain: MIN_AUDIO_GAIN,
    scannerPan: 0,
    scannerFreqHz: 440,
    scannerPulseRateHz: 0,
    slideActive: false,
    lastSlideSurface: null,
    slideFreqHz: 1180,
    slideGain: MIN_AUDIO_GAIN,
    slideTriggerCount: 0,
    rcsPuffCount: 0,
    lastRcsPan: 0,
    rcsJetActive: false,
    rcsJetLevel: 0,
    rcsJetGain: MIN_AUDIO_GAIN,
    rcsJetPan: 0,
    underwaterActive: false,
    underwaterMuffleFreqHz: MAX_AUDIO_FREQ_HZ,
    underwaterBubbleGain: MIN_AUDIO_GAIN,
    interactableCueCount: 0,
    lastInteractableCueKind: null,
  };

  constructor(ctx: AudioContext | null = null, options: JourneymanAudioOptions = {}) {
    if (options.masterGain !== undefined && Number.isFinite(options.masterGain)) {
      this.masterGainLevel = clamp(options.masterGain, 0, 1);
    }
    this.muted = Boolean(options.muted);
    this.telemetry.muted = this.muted;
    this.destinationOverride = options.destination ?? null;
    if (ctx) {
      this.attachContext(ctx, options.destination);
    }
  }

  public isReady(): boolean {
    return this.initialized && !this.disposed && this.ctx !== null;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    this.telemetry.muted = this.muted;
    if (this.ctx && this.masterGain) {
      const target = this.muted ? MIN_AUDIO_GAIN : Math.max(MIN_AUDIO_GAIN, this.masterGainLevel);
      setParamTarget(this.masterGain.gain, target, this.now(), 0.025);
      if (this.dualBusMode && this.headsetDryBus) {
        setParamTarget(this.headsetDryBus.gain, target, this.now(), 0.025);
      }
    }
    if (this.muted) {
      this.telemetry.slideGain = MIN_AUDIO_GAIN;
      this.telemetry.rcsJetGain = MIN_AUDIO_GAIN;
      this.telemetry.underwaterBubbleGain = MIN_AUDIO_GAIN;
      if (this.ctx && this.slideGain) {
        setParamTarget(this.slideGain.gain, MIN_AUDIO_GAIN, this.now(), 0.025);
      }
      if (this.ctx && this.rcsGain) {
        setParamTarget(this.rcsGain.gain, MIN_AUDIO_GAIN, this.now(), 0.02);
      }
      if (this.ctx && this.underwaterBubbleGain) {
        setParamTarget(this.underwaterBubbleGain.gain, MIN_AUDIO_GAIN, this.now(), 0.025);
      }
    }
  }

  public setMasterGain(gain: number): void {
    if (!Number.isFinite(gain)) return;
    this.masterGainLevel = clamp(gain, 0, 1);
    if (this.ctx && this.masterGain && !this.muted) {
      const target = Math.max(MIN_AUDIO_GAIN, this.masterGainLevel);
      setParamTarget(this.masterGain.gain, target, this.now(), 0.025);
      if (this.dualBusMode && this.headsetDryBus) {
        setParamTarget(this.headsetDryBus.gain, target, this.now(), 0.025);
      }
    }
  }

  /**
   * Attaches a live or mock AudioContext and initializes the persistent audio graph.
   * When `headsetDest` is distinct from `dryDest`, world ambience/foley routes through `dryDest`
   * (e.g. DiscoSynth `glocMuffleFilter`) while sealed headset cues (VHF, scanner, vacuum hum,
   * RCS) route directly to `headsetDest` without duplicate compression or gain staging.
   * Passing `null` safely detaches and switches back to silent no-op mode.
   */
  public attachContext(
    ctx: AudioContext | null,
    dryDest?: AudioNode,
    headsetDest?: AudioNode
  ): void {
    if (this.initialized) {
      this.teardownGraph(this.ownsContext);
    }
    this.disposed = false;
    this.ownsContext = false;
    if (dryDest !== undefined) {
      this.destinationOverride = dryDest;
    }
    this.headsetDestinationOverride = headsetDest ?? null;
    this.ctx = ctx;
    if (!ctx) {
      this.telemetry.ready = false;
      return;
    }
    this.initGraph(ctx);
  }

  /**
   * Browser-friendly lazy unlock. Safely returns `false` in Node/Vitest when
   * `AudioContext` is unavailable on `window` / `globalThis`.
   */
  public unlock(): boolean {
    if (this.disposed) return false;
    if (this.initialized && this.ctx) {
      if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
        const res = this.ctx.resume();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          void (res as Promise<void>).catch(() => {});
        }
      }
      return true;
    }
    const Ctor = getContextCtor();
    if (!Ctor) return false;
    try {
      const ctx = new Ctor();
      this.ctx = ctx;
      this.ownsContext = true;
      this.initGraph(ctx);
      return this.initialized;
    } catch {
      this.ctx = null;
      this.ownsContext = false;
      this.telemetry.ready = false;
      return false;
    }
  }

  /**
   * Returns the pre-allocated telemetry snapshot (mutated in place; zero GC).
   */
  public getTelemetry(): Readonly<JourneymanAudioTelemetry> {
    return this.telemetry;
  }

  /**
   * Triggers a surface-distinct procedural footstep for all 9 `SurfaceMaterialKind` values,
   * with alternating left/right stereo micro-pan & pitch variation plus optional wet boot slap overlay.
   */
  public triggerFootstep(
    surfaceKind: SurfaceMaterialKind,
    intensity = 0.8,
    wetBoot = false,
    isLeft = true
  ): void {
    const recipe = getSurfaceFootstepRecipe(surfaceKind);
    const level = clamp(finiteOr(intensity, 0.8), 0.05, 1.4);
    const pan = isLeft ? -FOOTSTEP_ALTERNATE_PAN : FOOTSTEP_ALTERNATE_PAN;
    const pitchBias = (isLeft ? 0.965 : 1.035) * (0.97 + this.nextRand() * 0.06);

    this.telemetry.stepCount += 1;
    this.telemetry.lastSurface = recipe.kind;
    this.telemetry.lastWetBoot = Boolean(wetBoot);
    this.telemetry.lastStepPan = pan;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;

    // 1. Primary filtered surface texture burst (with optional secondary grain for snow/salt/ice/water/dock)
    this.playNoiseBurst(
      ctx,
      dest,
      this.getBuffer(recipe.noiseBufferKind),
      recipe.filterType,
      safeFreq(recipe.noiseFreqHz * pitchBias),
      recipe.noiseQ,
      recipe.noiseGain * level,
      recipe.attackSec,
      recipe.decaySec,
      now,
      pan,
      recipe.reverbSendGain
    );

    if (recipe.grainOffsetSec > 0 && recipe.grainGainRatio > 0) {
      this.playNoiseBurst(
        ctx,
        dest,
        this.getBuffer(recipe.noiseBufferKind),
        recipe.filterType,
        safeFreq(recipe.noiseFreqHz * pitchBias * 1.16),
        Math.max(0.6, recipe.noiseQ * 1.15),
        recipe.noiseGain * level * recipe.grainGainRatio,
        Math.max(0.002, recipe.attackSec * 0.8),
        Math.max(0.025, recipe.decaySec * 0.65),
        now + recipe.grainOffsetSec,
        pan,
        recipe.reverbSendGain * 0.65
      );
    }

    // 2. Low-frequency heel/sole body thump
    this.playToneEnv(
      ctx,
      dest,
      'sine',
      safeFreq(recipe.bodyFreqHz * pitchBias),
      safeFreq(recipe.bodyEndFreqHz * pitchBias),
      recipe.bodyGain * level,
      0.002,
      recipe.bodyDecaySec,
      now,
      pan,
      recipe.reverbSendGain * 0.5
    );

    // 3. Optional surface tonal transient (obsidian glass ping, ice ring, dock hollow knock, water bubble)
    if (recipe.toneType && recipe.toneGain > 0 && recipe.toneDecaySec > 0) {
      this.playToneEnv(
        ctx,
        dest,
        recipe.toneType,
        safeFreq(recipe.toneFreqHz * pitchBias),
        safeFreq(recipe.toneEndFreqHz * pitchBias),
        recipe.toneGain * level,
        0.0015,
        recipe.toneDecaySec,
        now,
        pan,
        recipe.reverbSendGain * 0.9
      );
    }

    // 4. Wet boot slap overlay (sticky suction pop + high-mid water film splash)
    if (wetBoot) {
      this.playNoiseBurst(
        ctx,
        dest,
        this.pinkBuf,
        'bandpass',
        safeFreq(1680 * pitchBias),
        1.4,
        0.26 * level,
        0.003,
        0.105,
        now + 0.004,
        pan,
        0.25
      );
      this.playToneEnv(
        ctx,
        dest,
        'sine',
        safeFreq(310 * pitchBias),
        safeFreq(140 * pitchBias),
        0.14 * level,
        0.002,
        0.055,
        now + 0.006,
        pan,
        0.18
      );
    }
  }

  /**
   * Modulates the persistent zero-GC 9-surface on-foot slide scrape bed.
   * Reuses the pre-generated noise buffers via 4 crossfaded looping buffer sources
   * routed through a shared surface-tuned `BiquadFilterNode` (zero heap or node allocs).
   */
  public setSlideScrape(
    active: boolean,
    surfaceKind: SurfaceMaterialKind,
    speedMs: number
  ): void {
    const recipe = getSurfaceFootstepRecipe(surfaceKind);
    const speed = Math.max(0, finiteOr(speedMs, 0));
    const speedNorm = clamp(speed / 14, 0, 1.4);
    const isActive = Boolean(active) && speed > 0.35;
    const freqHz = safeFreq(recipe.noiseFreqHz * (0.72 + speedNorm * 0.56));
    const q = Math.max(0.45, recipe.noiseQ * 0.78);
    const targetGain =
      isActive && !this.muted
        ? safeGain(recipe.noiseGain * 0.78 * clamp((speed - 0.35) / 10.5, 0.08, 1.0))
        : MIN_AUDIO_GAIN;

    this.telemetry.slideActive = isActive;
    if (isActive) {
      this.telemetry.lastSlideSurface = recipe.kind;
      this.telemetry.slideFreqHz = freqHz;
    }
    this.telemetry.slideGain = targetGain;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed) return;

    const now = this.now();
    if (isActive && !this.muted) {
      if (this.slideFilter) {
        this.slideFilter.type = recipe.filterType;
        setParamTarget(this.slideFilter.frequency, freqHz, now, 0.03);
        setParamTarget(this.slideFilter.Q, q, now, 0.035);
      }
      if (this.slideReverbTap) {
        setParamTarget(this.slideReverbTap.gain, clamp(recipe.reverbSendGain * 0.85, 0, 1), now, 0.04);
      }
      const activeKind = recipe.noiseBufferKind;
      if (this.slideWhiteGain) {
        setParamTarget(this.slideWhiteGain.gain, activeKind === 'white' ? 1.0 : MIN_AUDIO_GAIN, now, 0.02);
      }
      if (this.slidePinkGain) {
        setParamTarget(this.slidePinkGain.gain, activeKind === 'pink' ? 1.0 : MIN_AUDIO_GAIN, now, 0.02);
      }
      if (this.slideBrownGain) {
        setParamTarget(this.slideBrownGain.gain, activeKind === 'brown' ? 1.0 : MIN_AUDIO_GAIN, now, 0.02);
      }
      if (this.slideCrackleGain) {
        setParamTarget(this.slideCrackleGain.gain, activeKind === 'crackle' ? 1.0 : MIN_AUDIO_GAIN, now, 0.02);
      }
      if (this.slideGain) {
        setParamTarget(this.slideGain.gain, targetGain, now, 0.03);
      }
    } else if (this.slideGain) {
      setParamTarget(this.slideGain.gain, MIN_AUDIO_GAIN, now, 0.045);
    }
  }

  /**
   * Triggers a one-shot surface-tinted slide scrape sweep across all 9 `SurfaceMaterialKind`
   * values using existing noise buffers with clean `onended` node disposal.
   */
  public triggerSlideScrape(
    surfaceKind: SurfaceMaterialKind,
    speedMs: number,
    durationSec = 0.24
  ): void {
    const recipe = getSurfaceFootstepRecipe(surfaceKind);
    const speed = Math.max(0, finiteOr(speedMs, 0));
    const speedNorm = clamp(speed / 14, 0.1, 1.4);
    const dur = clamp(finiteOr(durationSec, 0.24), 0.06, 0.9);
    const startFreq = safeFreq(recipe.noiseFreqHz * (1.08 + speedNorm * 0.28));
    const endFreq = safeFreq(recipe.noiseFreqHz * (0.64 + speedNorm * 0.18));
    const peak = safeGain(recipe.noiseGain * 0.85 * clamp(speedNorm, 0.2, 1.1));

    this.telemetry.slideTriggerCount += 1;
    this.telemetry.lastSlideSurface = recipe.kind;
    this.telemetry.slideFreqHz = startFreq;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;
    this.playNoiseSweep(
      ctx,
      dest,
      this.getBuffer(recipe.noiseBufferKind),
      recipe.filterType,
      startFreq,
      endFreq,
      Math.max(0.45, recipe.noiseQ * 0.78),
      peak,
      0.015,
      dur,
      now,
      recipe.reverbSendGain * 0.85
    );
  }

  /**
   * Triggers a lateral wall-run foot tap strictly stereo-panned to
   * `-0.72` (left wall, `side === -1`) or `+0.72` (right wall, `side === 1`).
   */
  public triggerWallRunTap(side: -1 | 1, intensity = 0.85): void {
    const pan = side < 0 ? -WALL_RUN_PAN_MAGNITUDE : WALL_RUN_PAN_MAGNITUDE;
    const level = clamp(finiteOr(intensity, 0.85), 0.05, 1.4);

    this.telemetry.wallTapCount += 1;
    this.telemetry.lastWallTapPan = pan;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;
    const pitchBias = 0.96 + this.nextRand() * 0.08;

    // Grippy sole shear scrape
    this.playNoiseBurst(
      ctx,
      dest,
      this.whiteBuf,
      'bandpass',
      safeFreq(1320 * pitchBias),
      2.1,
      0.34 * level,
      0.002,
      0.072,
      now,
      pan,
      0.32
    );

    // Subtle high-traction scuff
    this.playNoiseBurst(
      ctx,
      dest,
      this.crackleBuf,
      'bandpass',
      safeFreq(2280 * pitchBias),
      2.6,
      0.20 * level,
      0.003,
      0.048,
      now + 0.012,
      pan,
      0.2
    );

    // Vertical masonry/rock wall thump
    this.playToneEnv(
      ctx,
      dest,
      'triangle',
      safeFreq(142 * pitchBias),
      safeFreq(64 * pitchBias),
      0.30 * level,
      0.002,
      0.068,
      now,
      pan,
      0.26
    );
  }

  /** Short physical contacts. Keep the links audible beneath a rank chime.
   * The glove stops before the tether takes load. The plate rings after
   * the boot is already clear. These are one-shots on the existing bus. */
  public triggerTraversalContact(kind: TraversalContact, speedMs: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;
    const t = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;
    const load = clamp(finiteOr(speedMs, 0) / 13, 0, 1);
    const force = .48 + .52 * load;
    if (kind === 'grip') {
      this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass',
        1860, .87, .23 * force, .002, .084, t, .1, .15);
      this.playNoiseBurst(ctx, dest, this.crackleBuf, 'bandpass',
        810 + 440 * load, 1.84, .21 * force, .009, .19, t + .021, -.1, .19);
      this.playToneEnv(ctx, dest, 'triangle',
        173 + 36 * load, 62, .17 * force, .008, .15, t + .025, 0, .08);
    } else if (kind === 'release') {
      this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass',
        2590, 1.58, .12 * force, .003, .07, t, -.14, .1);
      this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass',
        510 + 350 * load, .8, .21 * force, .05, .31, t, .16, .15);
    } else {
      this.playToneEnv(ctx, dest, 'triangle',
        124 + 19 * load, 48, .24 * force, .002, .125, t, 0, .16);
      this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass',
        1150, 1.8, .26 * force, .002, .078, t, -.11, .23);
      this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass',
        3420, 4.3, .12 * force, .003, .28, t + .064, .07, .31);
    }
  }

  /**
   * Triggers a crisp palm-on-ledge vault slap and brief gear-brush slide.
   */
  public triggerVaultSlap(intensity = 0.85): void {
    const level = clamp(finiteOr(intensity, 0.85), 0.05, 1.4);
    this.telemetry.vaultSlapCount += 1;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;

    // Crisp palm contact transient
    this.playNoiseBurst(
      ctx,
      dest,
      this.whiteBuf,
      'bandpass',
      1620,
      1.6,
      0.38 * level,
      0.0015,
      0.058,
      now,
      0,
      0.24
    );

    // Muted palm body thump
    this.playToneEnv(
      ctx,
      dest,
      'sine',
      225,
      92,
      0.28 * level,
      0.002,
      0.056,
      now,
      0,
      0.2
    );

    // Brief sleeve / hip vault brush
    this.playNoiseBurst(
      ctx,
      dest,
      this.pinkBuf,
      'bandpass',
      780,
      0.85,
      0.18 * level,
      0.012,
      0.115,
      now + 0.028,
      0.08,
      0.12
    );
  }

  /**
   * Triggers a vertical landing impact scaled by vertical speed `vy` (m/s),
   * tinted by `surfaceKind`, and differentiated between clean shoulder-roll recovery
   * and heavy heel-strike slam.
   */
  public triggerLandingImpact(
    vy: number,
    surfaceKind: SurfaceMaterialKind,
    rolledClean: boolean
  ): void {
    const recipe = getSurfaceFootstepRecipe(surfaceKind);
    const speed = Math.abs(finiteOr(vy, 0));
    const impact = clamp((speed - 0.6) / 13.5, 0.16, 1.15);

    this.telemetry.landingCount += 1;
    this.telemetry.lastSurface = recipe.kind;
    this.telemetry.lastLandingRolledClean = Boolean(rolledClean);

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;

    if (rolledClean) {
      // Smooth athletic shoulder-roll energy dissipation
      this.playToneEnv(
        ctx,
        dest,
        'sine',
        Math.max(48, recipe.bodyFreqHz * 0.72),
        38,
        0.30 * impact,
        0.004,
        0.115,
        now,
        0,
        recipe.reverbSendGain * 0.5
      );
      this.playNoiseBurst(
        ctx,
        dest,
        this.getBuffer(recipe.noiseBufferKind),
        recipe.filterType,
        safeFreq(recipe.noiseFreqHz * 0.85),
        Math.max(0.7, recipe.noiseQ * 0.8),
        0.28 * impact,
        0.006,
        0.165,
        now,
        -0.12,
        recipe.reverbSendGain * 0.7
      );
      // Roll-across fabric whoosh
      this.playNoiseBurst(
        ctx,
        dest,
        this.pinkBuf,
        'bandpass',
        560,
        0.9,
        0.22 * impact,
        0.025,
        0.21,
        now + 0.04,
        0.16,
        0.15
      );
    } else {
      // Heavy unrolled heel-strike slam
      this.playToneEnv(
        ctx,
        dest,
        'sine',
        98,
        34,
        0.58 * impact,
        0.002,
        0.19,
        now,
        0,
        recipe.reverbSendGain * 0.7
      );
      this.playNoiseBurst(
        ctx,
        dest,
        this.getBuffer(recipe.noiseBufferKind),
        recipe.filterType,
        safeFreq(recipe.noiseFreqHz * 0.95),
        recipe.noiseQ,
        0.54 * impact,
        0.002,
        Math.max(0.14, recipe.decaySec * 1.45),
        now,
        0,
        recipe.reverbSendGain
      );
      // Extra gear-jolt secondary scuff
      this.playNoiseBurst(
        ctx,
        dest,
        this.whiteBuf,
        'bandpass',
        1850,
        1.5,
        0.22 * impact,
        0.005,
        0.09,
        now + 0.025,
        0,
        0.22
      );
    }

    if (recipe.kind === 'water') {
      this.playNoiseBurst(
        ctx,
        dest,
        this.pinkBuf,
        'bandpass',
        820,
        0.75,
        0.48 * impact,
        0.008,
        0.38,
        now + 0.015,
        0,
        0.35
      );
    }
  }

  /**
   * Triggers hydraulic landing-gear / hatch actuation foley.
   */
  public triggerHydraulicGear(deploying: boolean): void {
    this.telemetry.hydraulicCount += 1;
    this.telemetry.lastHydraulicDeploying = Boolean(deploying);

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.headsetDryBus ?? this.dryBus ?? this.masterGain ?? ctx.destination;

    if (deploying) {
      // Pressurized actuator hiss rising
      this.playNoiseSweep(ctx, dest, this.whiteBuf, 'bandpass', 880, 2380, 2.2, 0.24, 0.015, 0.21, now, 0);
      // Hydraulic pump whine upward
      this.playToneEnv(ctx, dest, 'sawtooth', 176, 332, 0.14, 0.018, 0.22, now, 0, 0);
      // Down-lock metallic latch clunk
      this.playToneEnv(ctx, dest, 'triangle', 490, 138, 0.34, 0.002, 0.075, now + 0.21, 0, 0.15);
      this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass', 1420, 3.2, 0.26, 0.002, 0.048, now + 0.21, 0, 0.12);
    } else {
      // Pressure bleed hiss dropping
      this.playNoiseSweep(ctx, dest, this.whiteBuf, 'bandpass', 2160, 720, 2.0, 0.22, 0.012, 0.19, now, 0);
      // Servo pitch-down
      this.playToneEnv(ctx, dest, 'sawtooth', 308, 128, 0.13, 0.015, 0.20, now, 0, 0);
      // Flush bay-door thump
      this.playToneEnv(ctx, dest, 'triangle', 224, 74, 0.30, 0.003, 0.085, now + 0.19, 0, 0.14);
    }
  }

  /**
   * Triggers a classic dual-shock N-wave sonic boom (bow shock crack + ~88ms tail shock thump).
   */
  public triggerMachBoom(intensity = 1.0): void {
    const level = clamp(finiteOr(intensity, 1.0), 0.1, 1.5);
    this.telemetry.machBoomCount += 1;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dryDest = this.dryBus ?? this.masterGain ?? ctx.destination;
    const masterDest = this.masterGain ?? dryDest;

    // Shock 1: Bow shock compression snap + sub-bass N-wave drop
    this.playToneEnv(ctx, masterDest, 'sine', 118, 28, 0.68 * level, 0.002, 0.24, now, 0, 0);
    this.playNoiseBurst(ctx, dryDest, this.whiteBuf, 'highpass', 1200, 1.1, 0.56 * level, 0.001, 0.075, now, 0, 0.32);

    // Shock 2: Trailing tail shock (~88 ms N-wave separation) + echoing low pressure crack
    const tailTime = now + 0.088;
    this.playToneEnv(ctx, masterDest, 'sine', 94, 24, 0.58 * level, 0.002, 0.34, tailTime, 0, 0);
    this.playNoiseSweep(
      ctx,
      dryDest,
      this.brownBuf,
      'bandpass',
      860,
      165,
      1.05,
      0.48 * level,
      0.003,
      0.52,
      tailTime,
      0.38
    );
  }

  /**
   * Triggers dry VHF squelch-reacquisition carrier pop + narrowband FM lock chirp.
   * Always bypasses cavern reverb so it sounds sealed inside helmet/cockpit radio.
   */
  public triggerVhfCarrierPop(intensity = 0.85): void {
    const level = clamp(finiteOr(intensity, 0.85), 0.05, 1.4);
    this.telemetry.vhfCarrierPopCount += 1;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.headsetDryBus ?? this.masterGain ?? ctx.destination;

    // Crisp carrier-open RF click
    this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass', 1650, 3.8, 0.36 * level, 0.001, 0.026, now, 0, 0);
    // Brief squelch tail burst
    this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass', 1980, 2.2, 0.24 * level, 0.002, 0.088, now + 0.014, 0, 0);
    // Carrier lock tone chirp
    this.playToneEnv(ctx, dest, 'sine', 1240, 1520, 0.16 * level, 0.002, 0.036, now + 0.006, 0, 0);
  }

  /**
   * Triggers a binaural cold-gas RCS solenoid valve click + filtered pressurized nitrogen burst.
   * Bypasses cavern reverb (hull-conducted impulse inside sealed cockpit/space frame) and
   * automatically disconnects all one-shot nodes on `onended`.
   * @param panX Stereo pan in `[-1, 1]` (left nozzle `-`, right nozzle `+`; clamped safely).
   * @param intensity Normalized burst intensity in `[0.05, 1.4]` (default `0.85`).
   */
  public triggerRcsPuff(panX = 0, intensity = 0.85): void {
    const pan = clamp(finiteOr(panX, 0), -1, 1);
    const level = clamp(finiteOr(intensity, 0.85), 0.05, 1.4);

    this.telemetry.rcsPuffCount += 1;
    this.telemetry.lastRcsPan = pan;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.headsetDryBus ?? this.masterGain ?? ctx.destination;
    const pitchJitter = 0.94 + this.nextRand() * 0.12;

    // 1. Crisp metallic solenoid pop
    this.playToneEnv(
      ctx,
      dest,
      'triangle',
      safeFreq(1680 * pitchJitter),
      safeFreq(420 * pitchJitter),
      0.24 * level,
      0.001,
      0.018,
      now,
      pan,
      0
    );
    // 2. Micro valve-seat mechanical snap
    this.playNoiseBurst(
      ctx,
      dest,
      this.whiteBuf,
      'highpass',
      safeFreq(3200 * pitchJitter),
      2.4,
      0.22 * level,
      0.001,
      0.016,
      now,
      pan,
      0
    );
    // 3. Pressurized cold-gas nitrogen hiss burst
    this.playNoiseBurst(
      ctx,
      dest,
      this.whiteBuf,
      'bandpass',
      safeFreq(2450 * pitchJitter),
      0.95,
      0.36 * level,
      0.003,
      0.115,
      now + 0.002,
      pan,
      0
    );
  }

  /**
   * Modulates the persistent zero-GC binaural cold-gas RCS hiss bed (zero node/heap allocations).
   * Bypasses cavern reverb for dry hull-conducted pneumatic feedback during sustained thruster holds.
   * @param level Normalized thruster manifold flow `[0, 1]`.
   * @param panX Stereo pan in `[-1, 1]` (left nozzle `-`, right nozzle `+`; clamped safely).
   */
  public setRcsJetLevel(level: number, panX = 0): void {
    const safeLevel = finite01(level);
    const safePan = clamp(finiteOr(panX, 0), -1, 1);
    const isActive = safeLevel > 0.015;
    const targetGain =
      isActive && !this.muted ? safeGain(safeLevel * 0.28) : MIN_AUDIO_GAIN;
    const freqHz = safeFreq(1650 + safeLevel * 1850);

    this.telemetry.rcsJetActive = isActive;
    this.telemetry.rcsJetLevel = safeLevel;
    this.telemetry.rcsJetGain = targetGain;
    this.telemetry.rcsJetPan = safePan;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed) return;

    const now = this.now();
    if (this.rcsPanner) {
      setParamTarget(this.rcsPanner.pan, safePan, now, 0.018);
    }
    if (this.rcsFilter) {
      setParamTarget(this.rcsFilter.frequency, freqHz, now, 0.018);
    }
    if (this.rcsGain) {
      setParamTarget(this.rcsGain.gain, targetGain, now, 0.018);
    }
  }

  /**
   * Triggers a world interactable audio cue (`tidal_bell` bronze bell harmonic chord,
   * distinct chimes/transponders for `alpine_windsock`, `solar_relay`, `biome_cairn`,
   * `gravity_monolith`, `aurora_beacon_tuner`, `biolum_flora`, `ice_core_beacon`, `generic`).
   * All ephemeral one-shot nodes automatically disconnect on `onended`.
   */
  public triggerInteractableCue(kind: InteractableCueKind): void {
    const resolvedKind: InteractableCueKind =
      kind === 'tidal_bell' ||
      kind === 'alpine_windsock' ||
      kind === 'solar_relay' ||
      kind === 'biome_cairn' ||
      kind === 'gravity_monolith' ||
      kind === 'aurora_beacon_tuner' ||
      kind === 'biolum_flora' ||
      kind === 'ice_core_beacon'
        ? kind
        : 'generic';

    this.telemetry.interactableCueCount += 1;
    this.telemetry.lastInteractableCueKind = resolvedKind;

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed || this.muted) return;

    const now = this.now();
    const dest = this.dryBus ?? this.masterGain ?? ctx.destination;

    switch (resolvedKind) {
      case 'tidal_bell': {
        // Struck bronze marine bell inharmonic chord + crisp clapper attack
        this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass', 2400, 3.6, 0.24, 0.001, 0.038, now, 0, 0.55);
        this.playToneEnv(ctx, dest, 'sine', 293.66, 292.2, 0.34, 0.004, 1.85, now, 0, 0.65);
        this.playToneEnv(ctx, dest, 'sine', 351.2, 349.6, 0.22, 0.005, 1.45, now, -0.08, 0.62);
        this.playToneEnv(ctx, dest, 'triangle', 587.33, 585.0, 0.18, 0.003, 1.15, now, 0.08, 0.60);
        this.playToneEnv(ctx, dest, 'sine', 816.4, 811.0, 0.12, 0.002, 0.78, now, 0, 0.55);
        break;
      }
      case 'alpine_windsock': {
        // Ripstop nylon gust snap + dual-note brass wind-vane telemetry ping
        this.playNoiseSweep(ctx, dest, this.pinkBuf, 'bandpass', 680, 1480, 1.4, 0.24, 0.014, 0.22, now, 0.35);
        this.playToneEnv(ctx, dest, 'triangle', 523.25, 523.25, 0.18, 0.004, 0.24, now, -0.1, 0.32);
        this.playToneEnv(ctx, dest, 'sine', 659.25, 659.25, 0.16, 0.004, 0.34, now + 0.085, 0.1, 0.35);
        break;
      }
      case 'solar_relay': {
        // Relay switch click + ascending crystalline RF transponder triad
        this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass', 3100, 3.2, 0.18, 0.001, 0.022, now, 0, 0.18);
        this.playToneEnv(ctx, dest, 'sine', 659.25, 659.25, 0.16, 0.003, 0.22, now, -0.06, 0.22);
        this.playToneEnv(ctx, dest, 'sine', 880.0, 880.0, 0.15, 0.003, 0.24, now + 0.065, 0, 0.22);
        this.playToneEnv(ctx, dest, 'triangle', 1318.5, 1318.5, 0.13, 0.003, 0.36, now + 0.13, 0.06, 0.24);
        break;
      }
      case 'biome_cairn': {
        // Resonant carved-stone knock + warm fifth singing chime
        this.playNoiseBurst(ctx, dest, this.brownBuf, 'bandpass', 540, 2.4, 0.28, 0.002, 0.075, now, 0, 0.42);
        this.playToneEnv(ctx, dest, 'triangle', 392.0, 390.5, 0.24, 0.006, 0.72, now, -0.05, 0.48);
        this.playToneEnv(ctx, dest, 'sine', 587.33, 585.5, 0.16, 0.008, 0.58, now + 0.035, 0.05, 0.48);
        break;
      }
      case 'gravity_monolith': {
        // Low-G harmonic swell: deep descending gravity rumble + blooming fifth/octave stack
        this.playNoiseSweep(ctx, dest, this.brownBuf, 'lowpass', 180, 62, 1.35, 0.26, 0.18, 1.35, now, 0.68);
        this.playToneEnv(ctx, dest, 'sine', 55.0, 52.0, 0.36, 0.20, 1.65, now, 0, 0.62);
        this.playToneEnv(ctx, dest, 'triangle', 82.41, 79.8, 0.22, 0.26, 1.55, now + 0.04, -0.12, 0.66);
        this.playToneEnv(ctx, dest, 'sine', 110.0, 108.5, 0.16, 0.30, 1.40, now + 0.08, 0.12, 0.68);
        break;
      }
      case 'aurora_beacon_tuner': {
        // Shimmering crystalline fifths + airy upper-atmosphere shimmer sweep
        this.playNoiseSweep(ctx, dest, this.pinkBuf, 'highpass', 1800, 4200, 1.8, 0.13, 0.06, 0.68, now, 0.58);
        this.playToneEnv(ctx, dest, 'sine', 587.33, 587.33, 0.16, 0.015, 0.95, now, -0.18, 0.60);
        this.playToneEnv(ctx, dest, 'sine', 880.0, 880.0, 0.15, 0.025, 1.05, now + 0.055, 0.18, 0.62);
        this.playToneEnv(ctx, dest, 'triangle', 1318.51, 1318.51, 0.11, 0.03, 1.15, now + 0.11, -0.08, 0.66);
        this.playToneEnv(ctx, dest, 'sine', 1975.53, 1975.53, 0.08, 0.04, 0.90, now + 0.165, 0.08, 0.70);
        break;
      }
      case 'biolum_flora': {
        // Liquid resonant chime: rising bubble resonance + glowing droplet harmonics
        this.playNoiseSweep(ctx, dest, this.pinkBuf, 'bandpass', 420, 1180, 2.8, 0.20, 0.012, 0.26, now, 0.48);
        this.playToneEnv(ctx, dest, 'sine', 330.0, 660.0, 0.22, 0.008, 0.22, now, -0.08, 0.52);
        this.playToneEnv(ctx, dest, 'sine', 493.88, 496.5, 0.18, 0.014, 0.78, now + 0.03, 0.06, 0.56);
        this.playToneEnv(ctx, dest, 'sine', 739.99, 748.0, 0.12, 0.016, 0.62, now + 0.075, -0.06, 0.58);
        break;
      }
      case 'ice_core_beacon': {
        // Glacial crystal ping: frosted crackle micro-transient + pure high crystal partials
        this.playNoiseBurst(ctx, dest, this.crackleBuf, 'highpass', 3600, 3.8, 0.18, 0.001, 0.045, now, 0, 0.52);
        this.playToneEnv(ctx, dest, 'sine', 1046.5, 1044.0, 0.22, 0.002, 1.25, now, 0, 0.68);
        this.playToneEnv(ctx, dest, 'sine', 2098.0, 2092.0, 0.14, 0.002, 0.95, now, -0.10, 0.70);
        this.playToneEnv(ctx, dest, 'triangle', 3135.96, 3128.0, 0.09, 0.0015, 0.64, now + 0.018, 0.10, 0.72);
        break;
      }
      case 'generic':
      default: {
        // Clean single aerospace telemetry chime + soft tactile tick
        this.playNoiseBurst(ctx, dest, this.whiteBuf, 'bandpass', 2100, 2.6, 0.14, 0.001, 0.024, now, 0, 0.18);
        this.playToneEnv(ctx, dest, 'sine', 587.33, 587.33, 0.18, 0.003, 0.32, now, 0, 0.25);
        this.playToneEnv(ctx, dest, 'sine', 1174.66, 1174.66, 0.08, 0.003, 0.22, now, 0, 0.22);
        break;
      }
    }
  }

  /**
   * Continuous zero-allocation update modulating Runner's Flow wind-rush bandpass,
   * cavern reverb wet/dry mix, Max-Q structural hull creak, vacuum conduction hum,
   * reentry plasma roar + VHF blackout RF static, and passive Harmonic Resonance Scanner pulses.
   */
  public update(
    state: JourneymanAudioState,
    dt: number,
    forceMuted?: boolean,
    cavernOverride?: number
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? clamp(dt, 0, 0.25) : 0;
    this.continuousTime += safeDt;

    const resolvedMuted =
      forceMuted !== undefined
        ? Boolean(forceMuted)
        : state.muted !== undefined
          ? Boolean(state.muted)
          : undefined;
    if (resolvedMuted !== undefined && resolvedMuted !== this.muted) {
      this.setMuted(resolvedMuted);
    }

    // One-tick VHF carrier reacquisition edge detection
    const reacquired = Boolean(state.carrierReacquired);
    if (reacquired && !this.lastCarrierReacquired) {
      this.triggerVhfCarrierPop();
    }
    this.lastCarrierReacquired = reacquired;

    const speedMs = Math.max(0, finiteOr(state.speedMs, 0));
    const flow = finite01(state.flowFactor);
    const vacuum =
      state.vacuumFactor !== undefined
        ? finite01(state.vacuumFactor)
        : state.inVacuum
          ? 1
          : 0;
    const airFactor = 1 - vacuum;
    const cavern = finite01(cavernOverride !== undefined ? cavernOverride : state.cavernFactor);
    const rawUnderwaterDepth = state.underwaterDepthM;
    const underwaterDepthM =
      rawUnderwaterDepth !== undefined && Number.isFinite(rawUnderwaterDepth) && rawUnderwaterDepth > 0
        ? rawUnderwaterDepth
        : 0;
    const underwaterActive = underwaterDepthM > 0.1;
    const uwDepthNorm = underwaterActive ? clamp((underwaterDepthM - 0.1) / 4.0, 0, 1) : 0;
    if (underwaterActive) {
      this.underwaterPhase += safeDt * (1.4 + uwDepthNorm * 0.9);
      if (this.underwaterPhase > Math.PI * 20) {
        this.underwaterPhase -= Math.PI * 20;
      }
    } else {
      this.underwaterPhase = 0;
    }
    const bubbleLfo = 0.72 + 0.28 * Math.sin(this.underwaterPhase * 3.1 + Math.sin(this.underwaterPhase * 1.3));
    const underwaterMuffleFreqHz = underwaterActive
      ? safeFreq(1600 * Math.pow(280 / 1600, uwDepthNorm))
      : MAX_AUDIO_FREQ_HZ;
    const underwaterBubbleFreqHz = safeFreq(360 + uwDepthNorm * 140 + Math.sin(this.underwaterPhase * 5.7) * 140);
    const underwaterBubbleGain =
      underwaterActive && !this.muted ? safeGain((0.06 + uwDepthNorm * 0.14) * bubbleLfo) : MIN_AUDIO_GAIN;
    const maxQ = finite01(state.maxQFactor);
    const heat = finite01(state.reentryHeat !== undefined ? state.reentryHeat : state.reentryHeatFactor);
    const vhfBlackout = Boolean(state.isVhfBlackout || state.vhfBlackoutActive);
    const headYaw = state.scannerYawAlreadyApplied
      ? 0
      : finiteOr(
          state.scannerLookYawRad !== undefined ? state.scannerLookYawRad : state.headYawRad,
          0
        );

    // 1. Runner's Flow wind-rush bandpass (attenuates cleanly in vacuum)
    const speedNorm = clamp(speedMs / 18, 0, 1);
    const windMix = clamp(speedNorm * 0.55 + flow * 0.65, 0, 1) * airFactor;
    const windFreq = safeFreq(260 + windMix * 1940);
    const windQ = 0.65 + flow * 1.1;
    const windGain = windMix > 0.01 ? safeGain(windMix * 0.34) : MIN_AUDIO_GAIN;

    // 2. Cavern reverb wet/dry crossfade
    const reverbWet = clamp(0.02 + cavern * 0.70, 0.02, 0.78);
    const dryGain = clamp(1.0 - cavern * 0.28, 0.65, 1.0);

    // 3. Max-Q hull creak (deterministic modulation, zero allocations)
    this.creakPhase += safeDt * (1.8 + maxQ * 4.4);
    if (this.creakPhase > Math.PI * 2) {
      this.creakPhase -= Math.PI * 2;
    }
    const creakPulse = 0.55 + 0.45 * Math.sin(this.creakPhase * 2.0 + Math.sin(this.creakPhase));
    const maxQActive = maxQ > 0.08 ? clamp((maxQ - 0.08) / 0.92, 0, 1) : 0;
    const maxQGain = maxQActive > 0 ? safeGain(maxQActive * maxQActive * 0.24 * creakPulse) : MIN_AUDIO_GAIN;
    const maxQFreq = safeFreq(190 + maxQActive * 420 + Math.sin(this.creakPhase) * 85 * maxQActive);

    // 4. Vacuum internal conduction hum
    const vacuumGain = vacuum > 0.02 ? safeGain(vacuum * 0.16) : MIN_AUDIO_GAIN;

    // 5. Reentry plasma roar + VHF blackout RF static
    const roarRipple = 0.86 + 0.14 * Math.sin(this.continuousTime * 19.3);
    const reentryActive = heat > 0.03 ? clamp((heat - 0.03) / 0.97, 0, 1) : 0;
    const reentryGain = state.suppressReentryRoar
      ? MIN_AUDIO_GAIN
      : reentryActive > 0
        ? safeGain(reentryActive * 0.36 * roarRipple)
        : MIN_AUDIO_GAIN;
    const reentryFreq = safeFreq(320 + reentryActive * 1240);

    let vhfStaticGain = MIN_AUDIO_GAIN;
    if (vhfBlackout) {
      vhfStaticGain = 0.20;
    } else if (heat > 0.24) {
      vhfStaticGain = safeGain(clamp((heat - 0.24) / 0.18, 0, 1) * 0.055);
    }

    // 6. Passive Harmonic Resonance Scanner pulse
    const scannerObj = state.scanner;
    const scanActive = scannerObj ? Boolean(scannerObj.active) : Boolean(state.scannerActive);
    const scanStrength = finite01(scannerObj ? scannerObj.signalStrength : state.scannerSignalStrength);
    const scanCone: ScannerBearingCone = scannerObj
      ? scannerObj.bearingCone
      : (state.scannerBearingCone ?? 'NONE');
    const scanPulseRaw = scannerObj ? scannerObj.pulseRateHz : state.scannerPulseRateHz;
    const scanPulseRate =
      scanActive && scanStrength > 0.001 && scanCone !== 'NONE'
        ? clamp(finiteOr(scanPulseRaw, 0.6 + scanStrength * 5.9), 0.4, 8.0)
        : 0;
    const scanFreqBase = safeFreq(
      finiteOr(scannerObj ? scannerObj.resonanceFreqHz : state.scannerResonanceFreqHz, 440)
    );

    let scanPan = 0;
    let scanFilterFreq = 2200;
    let scanFreq = scanFreqBase;
    if (scanCone === 'LEFT') {
      scanPan = rotateBinauralPan(-1, 0, headYaw, SCANNER_BEAR_PAN_MAX);
      scanFilterFreq = 1950;
    } else if (scanCone === 'RIGHT') {
      scanPan = rotateBinauralPan(1, 0, headYaw, SCANNER_BEAR_PAN_MAX);
      scanFilterFreq = 1950;
    } else if (scanCone === 'AHEAD') {
      scanPan = rotateBinauralPan(0, 1, headYaw, SCANNER_BEAR_PAN_MAX);
      scanFilterFreq = 2600;
    } else if (scanCone === 'BEHIND') {
      scanPan = rotateBinauralPan(0, -1, headYaw, SCANNER_BEAR_PAN_MAX);
      scanFilterFreq = 880;
      scanFreq = safeFreq(scanFreqBase * 0.94);
    }

    // Update pre-allocated telemetry fields (zero heap alloc)
    this.telemetry.windFreqHz = windFreq;
    this.telemetry.windGain = windGain;
    this.telemetry.reverbWetGain = reverbWet;
    this.telemetry.dryGain = dryGain;
    this.telemetry.maxQGain = maxQGain;
    this.telemetry.vacuumGain = vacuumGain;
    this.telemetry.reentryGain = reentryGain;
    this.telemetry.vhfStaticGain = vhfStaticGain;
    this.telemetry.scannerPan = scanPan;
    this.telemetry.scannerFreqHz = scanFreq;
    this.telemetry.scannerPulseRateHz = scanPulseRate;
    this.telemetry.underwaterActive = underwaterActive;
    this.telemetry.underwaterMuffleFreqHz = underwaterMuffleFreqHz;
    this.telemetry.underwaterBubbleGain = underwaterBubbleGain;

    let shouldPulseScanner = false;
    if (scanPulseRate > 0) {
      this.scannerPhase += safeDt * scanPulseRate;
      if (this.scannerPhase >= 1) {
        this.scannerPhase -= Math.floor(this.scannerPhase);
        shouldPulseScanner = true;
        this.telemetry.scannerPulseCount += 1;
      }
    } else {
      this.scannerPhase = 0;
    }

    const ctx = this.ctx;
    if (!ctx || !this.initialized || this.disposed) return;

    const now = this.now();
    const tau = 0.05;

    if (this.windFilter) {
      setParamTarget(this.windFilter.frequency, windFreq, now, tau);
      setParamTarget(this.windFilter.Q, windQ, now, tau);
    }
    if (this.windGain) {
      setParamTarget(this.windGain.gain, windGain, now, tau);
    }
    if (this.reverbWetGain) {
      setParamTarget(this.reverbWetGain.gain, reverbWet, now, 0.08);
    }
    if (this.dryBus) {
      setParamTarget(this.dryBus.gain, dryGain, now, 0.08);
    }
    if (this.maxQBandpass) {
      setParamTarget(this.maxQBandpass.frequency, maxQFreq, now, 0.04);
    }
    if (this.maxQOsc) {
      setParamTarget(this.maxQOsc.frequency, safeFreq(72 + maxQActive * 44), now, 0.05);
    }
    if (this.maxQGain) {
      setParamTarget(this.maxQGain.gain, maxQGain, now, 0.045);
    }
    if (this.vacuumGain) {
      setParamTarget(this.vacuumGain.gain, vacuumGain, now, 0.09);
    }
    if (this.reentryFilter) {
      setParamTarget(this.reentryFilter.frequency, reentryFreq, now, 0.045);
    }
    if (this.reentryGain) {
      setParamTarget(this.reentryGain.gain, reentryGain, now, 0.045);
    }
    if (this.vhfStaticGain) {
      setParamTarget(this.vhfStaticGain.gain, vhfStaticGain, now, 0.03);
    }

    // Underwater muffle & bubble bed: strictly zero param scheduling when dry (0/undefined).
    if (underwaterActive || this.underwaterWasActive) {
      if (this.waterMuffleFilter) {
        // In dual-bus mode DiscoSynthAudio's glocMuffleFilter performs the single 12 dB/oct
        // underwater low-pass pass; keep waterMuffleFilter open to avoid 24 dB/oct double-muffle.
        const muffleCutoff = this.dualBusMode ? MAX_AUDIO_FREQ_HZ : underwaterMuffleFreqHz;
        setParamTarget(this.waterMuffleFilter.frequency, muffleCutoff, now, 0.08);
      }
      if (this.underwaterBubbleFilter) {
        setParamTarget(this.underwaterBubbleFilter.frequency, underwaterBubbleFreqHz, now, 0.06);
      }
      if (this.underwaterBubbleGain) {
        setParamTarget(this.underwaterBubbleGain.gain, underwaterBubbleGain, now, 0.08);
      }
      this.underwaterWasActive = underwaterActive;
    }

    if (this.scannerPanner) {
      setParamTarget(this.scannerPanner.pan, scanPan, now, 0.025);
    }
    if (this.scannerFilter) {
      setParamTarget(this.scannerFilter.frequency, scanFilterFreq, now, 0.04);
    }
    if (this.scannerOsc) {
      setParamTarget(this.scannerOsc.frequency, scanFreq, now, 0.025);
    }
    if (this.scannerHarmonicOsc) {
      setParamTarget(this.scannerHarmonicOsc.frequency, safeFreq(scanFreq * 1.5), now, 0.025);
    }

    if (this.scannerGain) {
      if (scanPulseRate <= 0 || this.muted) {
        setParamTarget(this.scannerGain.gain, MIN_AUDIO_GAIN, now, 0.03);
      } else if (shouldPulseScanner) {
        const peak = safeGain(0.06 + scanStrength * 0.20);
        const pulseDur = clamp(0.18 / Math.sqrt(Math.max(0.6, scanPulseRate)), 0.055, 0.22);
        cancelParam(this.scannerGain.gain, now);
        setParamValue(this.scannerGain.gain, MIN_AUDIO_GAIN, now);
        rampParamLin(this.scannerGain.gain, peak, now + 0.008);
        rampParamExp(this.scannerGain.gain, MIN_AUDIO_GAIN, now + pulseDur);
      }
    }
  }

  /**
   * Idempotent teardown disconnecting all persistent nodes.
   * Only closes the AudioContext if this engine created it via `unlock()`.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownGraph(this.ownsContext);
    this.ctx = null;
    this.ownsContext = false;
    this.telemetry.ready = false;
  }

  private now(): number {
    if (!this.ctx || !Number.isFinite(this.ctx.currentTime)) return 0;
    return this.ctx.currentTime;
  }

  private nextRand(): number {
    // Deterministic 32-bit xorshift/LCG
    this.lcgState = (Math.imul(this.lcgState, 1664525) + 1013904223) >>> 0;
    return this.lcgState / 0x100000000;
  }

  private getBuffer(kind: NoiseBufferKind): AudioBuffer | null {
    switch (kind) {
      case 'white':
        return this.whiteBuf;
      case 'pink':
        return this.pinkBuf;
      case 'brown':
        return this.brownBuf;
      case 'crackle':
        return this.crackleBuf;
      default:
        return this.whiteBuf;
    }
  }

  private createPanner(ctx: AudioContext, pan: number): StereoPannerNode | null {
    if (typeof ctx.createStereoPanner !== 'function') return null;
    const panner = ctx.createStereoPanner();
    panner.pan.value = Number.isFinite(pan) ? clamp(pan, -1, 1) : 0;
    return panner;
  }

  private initGraph(ctx: AudioContext): void {
    const dest = this.destinationOverride ?? ctx.destination;
    const headsetDest = this.headsetDestinationOverride;
    const dualBus = headsetDest !== null && headsetDest !== dest;
    this.dualBusMode = dualBus;
    const now = this.now();

    // Optional master dynamics compressor prevents clipping during layered impacts & booms.
    // Skip in dual-bus mode so dry/world audio routed to glocMuffleFilter and dry headset cues
    // routed to headsetBus remain strictly isolated without duplicate compression.
    let masterDest: AudioNode = dest;
    if (!dualBus && typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 16;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.16;
      comp.connect(dest);
      this.compressor = comp;
      masterDest = comp;
    }

    const master = ctx.createGain();
    master.gain.value = this.muted ? MIN_AUDIO_GAIN : Math.max(MIN_AUDIO_GAIN, this.masterGainLevel);
    master.connect(masterDest);
    this.masterGain = master;

    const dryBus = ctx.createGain();
    dryBus.gain.value = 1.0;
    this.dryBus = dryBus;

    // Sealed headset/suit dry bus (strictly bypasses cavernConvolver and underwater/G-LOC muffle)
    const headsetDryBus = ctx.createGain();
    if (dualBus) {
      headsetDryBus.gain.value = this.muted ? MIN_AUDIO_GAIN : Math.max(MIN_AUDIO_GAIN, this.masterGainLevel);
      headsetDryBus.connect(headsetDest);
    } else {
      headsetDryBus.gain.value = 1.0;
      headsetDryBus.connect(master);
    }
    this.headsetDryBus = headsetDryBus;

    // Generate shared procedural buffers once
    this.whiteBuf = this.buildNoiseBuffer(ctx, 'white', 1.2);
    this.pinkBuf = this.buildNoiseBuffer(ctx, 'pink', 1.5);
    this.brownBuf = this.buildNoiseBuffer(ctx, 'brown', 1.5);
    this.crackleBuf = this.buildNoiseBuffer(ctx, 'crackle', 0.9);
    this.cavernIrBuf = this.buildCavernImpulseBuffer(ctx, 1.35);

    // Cavern reverb send -> convolver -> wet gain -> waterMuffleFilter -> master
    const reverbSend = ctx.createGain();
    reverbSend.gain.value = 1.0;
    this.reverbSend = reverbSend;

    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0.02;
    this.reverbWetGain = reverbWet;

    if (typeof ctx.createConvolver === 'function' && this.cavernIrBuf) {
      const convolver = ctx.createConvolver();
      convolver.buffer = this.cavernIrBuf;
      reverbSend.connect(convolver);
      convolver.connect(reverbWet);
      this.cavernConvolver = convolver;
    } else {
      reverbSend.connect(reverbWet);
    }

    // Continuous 1: Runner's Flow wind-rush bandpass
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 260;
    windFilter.Q.value = 0.75;
    const windGain = ctx.createGain();
    windGain.gain.value = MIN_AUDIO_GAIN;
    windFilter.connect(windGain);
    windGain.connect(dryBus);
    this.windFilter = windFilter;
    this.windGain = windGain;
    this.windSource = this.startLoopBuffer(ctx, this.pinkBuf, windFilter, now);

    // Continuous 2: Max-Q structural hull creak
    const maxQBandpass = ctx.createBiquadFilter();
    maxQBandpass.type = 'bandpass';
    maxQBandpass.frequency.value = 220;
    maxQBandpass.Q.value = 3.2;
    const maxQGain = ctx.createGain();
    maxQGain.gain.value = MIN_AUDIO_GAIN;
    maxQBandpass.connect(maxQGain);
    maxQGain.connect(dryBus);
    this.maxQBandpass = maxQBandpass;
    this.maxQGain = maxQGain;
    this.maxQNoiseSource = this.startLoopBuffer(ctx, this.brownBuf, maxQBandpass, now);
    this.maxQOsc = this.startOsc(ctx, 'sawtooth', 72, maxQBandpass, now);

    // Continuous 3: Vacuum conduction hum (headsetDryBus — internal body/hull transmission)
    const vacuumLowpass = ctx.createBiquadFilter();
    vacuumLowpass.type = 'lowpass';
    vacuumLowpass.frequency.value = 220;
    vacuumLowpass.Q.value = 1.1;
    const vacuumGain = ctx.createGain();
    vacuumGain.gain.value = MIN_AUDIO_GAIN;
    vacuumLowpass.connect(vacuumGain);
    vacuumGain.connect(headsetDryBus);
    this.vacuumLowpass = vacuumLowpass;
    this.vacuumGain = vacuumGain;
    this.vacuumOsc1 = this.startOsc(ctx, 'sine', 58, vacuumLowpass, now);
    this.vacuumOsc2 = this.startOsc(ctx, 'triangle', 116.5, vacuumLowpass, now);

    // Continuous 4: Reentry plasma roar
    const reentryFilter = ctx.createBiquadFilter();
    reentryFilter.type = 'lowpass';
    reentryFilter.frequency.value = 360;
    reentryFilter.Q.value = 1.4;
    const reentryGain = ctx.createGain();
    reentryGain.gain.value = MIN_AUDIO_GAIN;
    reentryFilter.connect(reentryGain);
    reentryGain.connect(dryBus);
    this.reentryFilter = reentryFilter;
    this.reentryGain = reentryGain;
    this.reentrySource = this.startLoopBuffer(ctx, this.brownBuf, reentryFilter, now);

    // Continuous 5: VHF blackout RF static (headsetDryBus)
    const vhfFilter = ctx.createBiquadFilter();
    vhfFilter.type = 'bandpass';
    vhfFilter.frequency.value = 1850;
    vhfFilter.Q.value = 1.85;
    const vhfGain = ctx.createGain();
    vhfGain.gain.value = MIN_AUDIO_GAIN;
    vhfFilter.connect(vhfGain);
    vhfGain.connect(headsetDryBus);
    this.vhfStaticFilter = vhfFilter;
    this.vhfStaticGain = vhfGain;
    this.vhfStaticSource = this.startLoopBuffer(ctx, this.whiteBuf, vhfFilter, now);

    // Continuous 6: Persistent Harmonic Resonance Scanner voice (headsetDryBus)
    const scannerFilter = ctx.createBiquadFilter();
    scannerFilter.type = 'lowpass';
    scannerFilter.frequency.value = 2200;
    scannerFilter.Q.value = 1.6;
    const scannerGain = ctx.createGain();
    scannerGain.gain.value = MIN_AUDIO_GAIN;
    const scannerPanner = this.createPanner(ctx, 0);
    scannerFilter.connect(scannerGain);
    if (scannerPanner) {
      scannerGain.connect(scannerPanner);
      scannerPanner.connect(headsetDryBus);
    } else {
      scannerGain.connect(headsetDryBus);
    }

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.value = 0.25;
    harmonicGain.connect(scannerFilter);

    this.scannerFilter = scannerFilter;
    this.scannerGain = scannerGain;
    this.scannerPanner = scannerPanner;
    this.scannerHarmonicGain = harmonicGain;
    this.scannerOsc = this.startOsc(ctx, 'sine', 440, scannerFilter, now);
    this.scannerHarmonicOsc = this.startOsc(ctx, 'triangle', 660, harmonicGain, now);

    // Continuous 7: Persistent 9-surface slide scrape bed (reuses pre-generated noise buffers, zero GC)
    const slideFilter = ctx.createBiquadFilter();
    slideFilter.type = 'bandpass';
    slideFilter.frequency.value = 1180;
    slideFilter.Q.value = 1.2;
    const slideGain = ctx.createGain();
    slideGain.gain.value = MIN_AUDIO_GAIN;
    slideFilter.connect(slideGain);
    slideGain.connect(dryBus);
    const slideReverbTap = ctx.createGain();
    slideReverbTap.gain.value = 0.22;
    slideGain.connect(slideReverbTap);
    slideReverbTap.connect(reverbSend);

    const slideWhiteGain = ctx.createGain();
    slideWhiteGain.gain.value = MIN_AUDIO_GAIN;
    slideWhiteGain.connect(slideFilter);
    const slidePinkGain = ctx.createGain();
    slidePinkGain.gain.value = MIN_AUDIO_GAIN;
    slidePinkGain.connect(slideFilter);
    const slideBrownGain = ctx.createGain();
    slideBrownGain.gain.value = MIN_AUDIO_GAIN;
    slideBrownGain.connect(slideFilter);
    const slideCrackleGain = ctx.createGain();
    slideCrackleGain.gain.value = MIN_AUDIO_GAIN;
    slideCrackleGain.connect(slideFilter);

    this.slideFilter = slideFilter;
    this.slideGain = slideGain;
    this.slideReverbTap = slideReverbTap;
    this.slideWhiteGain = slideWhiteGain;
    this.slidePinkGain = slidePinkGain;
    this.slideBrownGain = slideBrownGain;
    this.slideCrackleGain = slideCrackleGain;
    this.slideWhiteSource = this.startLoopBuffer(ctx, this.whiteBuf, slideWhiteGain, now);
    this.slidePinkSource = this.startLoopBuffer(ctx, this.pinkBuf, slidePinkGain, now);
    this.slideBrownSource = this.startLoopBuffer(ctx, this.brownBuf, slideBrownGain, now);
    this.slideCrackleSource = this.startLoopBuffer(ctx, this.crackleBuf, slideCrackleGain, now);

    // Continuous 8: Persistent binaural cold-gas RCS nitrogen hiss bed (headsetDryBus, zero GC)
    // Placed after Continuous 7 slide bed to keep existing biquad/panner graph indices intact.
    const rcsFilter = ctx.createBiquadFilter();
    rcsFilter.type = 'bandpass';
    rcsFilter.frequency.value = 1950;
    rcsFilter.Q.value = 0.9;
    const rcsGain = ctx.createGain();
    rcsGain.gain.value = MIN_AUDIO_GAIN;
    const rcsPanner = this.createPanner(ctx, 0);
    rcsFilter.connect(rcsGain);
    if (rcsPanner) {
      rcsGain.connect(rcsPanner);
      rcsPanner.connect(headsetDryBus);
    } else {
      rcsGain.connect(headsetDryBus);
    }
    this.rcsFilter = rcsFilter;
    this.rcsGain = rcsGain;
    this.rcsPanner = rcsPanner;
    this.rcsSource = this.startLoopBuffer(ctx, this.whiteBuf, rcsFilter, now);

    // Continuous 9: Persistent underwater low-pass muffle & brown-noise bubble bed
    // Placed after Continuous 8 RCS bed to preserve biquad/panner indices [0..7] and keep 5 noise buffers.
    const waterMuffleFilter = ctx.createBiquadFilter();
    waterMuffleFilter.type = 'lowpass';
    waterMuffleFilter.frequency.value = MAX_AUDIO_FREQ_HZ;
    waterMuffleFilter.Q.value = 0.7;
    dryBus.connect(waterMuffleFilter);
    reverbWet.connect(waterMuffleFilter);
    waterMuffleFilter.connect(master);
    this.waterMuffleFilter = waterMuffleFilter;

    const underwaterBubbleFilter = ctx.createBiquadFilter();
    underwaterBubbleFilter.type = 'bandpass';
    underwaterBubbleFilter.frequency.value = 380;
    underwaterBubbleFilter.Q.value = 2.6;
    const underwaterBubbleGain = ctx.createGain();
    underwaterBubbleGain.gain.value = MIN_AUDIO_GAIN;
    underwaterBubbleFilter.connect(underwaterBubbleGain);
    underwaterBubbleGain.connect(dualBus ? headsetDryBus : master);
    this.underwaterBubbleFilter = underwaterBubbleFilter;
    this.underwaterBubbleGain = underwaterBubbleGain;
    this.underwaterBubbleSource = this.startLoopBuffer(ctx, this.brownBuf, underwaterBubbleFilter, now);

    this.initialized = true;
    this.telemetry.ready = true;
  }

  private teardownGraph(closeCtx: boolean): void {
    stopSafe(this.windSource);
    stopSafe(this.maxQNoiseSource);
    stopSafe(this.maxQOsc);
    stopSafe(this.vacuumOsc1);
    stopSafe(this.vacuumOsc2);
    stopSafe(this.reentrySource);
    stopSafe(this.vhfStaticSource);
    stopSafe(this.scannerOsc);
    stopSafe(this.scannerHarmonicOsc);
    stopSafe(this.slideWhiteSource);
    stopSafe(this.slidePinkSource);
    stopSafe(this.slideBrownSource);
    stopSafe(this.slideCrackleSource);
    stopSafe(this.rcsSource);
    stopSafe(this.underwaterBubbleSource);

    disconnectSafe(this.windSource);
    disconnectSafe(this.windFilter);
    disconnectSafe(this.windGain);
    disconnectSafe(this.maxQNoiseSource);
    disconnectSafe(this.maxQOsc);
    disconnectSafe(this.maxQBandpass);
    disconnectSafe(this.maxQGain);
    disconnectSafe(this.vacuumOsc1);
    disconnectSafe(this.vacuumOsc2);
    disconnectSafe(this.vacuumLowpass);
    disconnectSafe(this.vacuumGain);
    disconnectSafe(this.reentrySource);
    disconnectSafe(this.reentryFilter);
    disconnectSafe(this.reentryGain);
    disconnectSafe(this.vhfStaticSource);
    disconnectSafe(this.vhfStaticFilter);
    disconnectSafe(this.vhfStaticGain);
    disconnectSafe(this.scannerOsc);
    disconnectSafe(this.scannerHarmonicOsc);
    disconnectSafe(this.scannerHarmonicGain);
    disconnectSafe(this.scannerFilter);
    disconnectSafe(this.scannerPanner);
    disconnectSafe(this.scannerGain);
    disconnectSafe(this.slideWhiteSource);
    disconnectSafe(this.slidePinkSource);
    disconnectSafe(this.slideBrownSource);
    disconnectSafe(this.slideCrackleSource);
    disconnectSafe(this.slideWhiteGain);
    disconnectSafe(this.slidePinkGain);
    disconnectSafe(this.slideBrownGain);
    disconnectSafe(this.slideCrackleGain);
    disconnectSafe(this.slideFilter);
    disconnectSafe(this.slideGain);
    disconnectSafe(this.slideReverbTap);
    disconnectSafe(this.rcsSource);
    disconnectSafe(this.rcsFilter);
    disconnectSafe(this.rcsGain);
    disconnectSafe(this.rcsPanner);
    disconnectSafe(this.waterMuffleFilter);
    disconnectSafe(this.underwaterBubbleSource);
    disconnectSafe(this.underwaterBubbleFilter);
    disconnectSafe(this.underwaterBubbleGain);
    disconnectSafe(this.reverbSend);
    disconnectSafe(this.cavernConvolver);
    disconnectSafe(this.reverbWetGain);
    disconnectSafe(this.dryBus);
    disconnectSafe(this.headsetDryBus);
    disconnectSafe(this.masterGain);
    disconnectSafe(this.compressor);

    this.windSource = null;
    this.windFilter = null;
    this.windGain = null;
    this.maxQNoiseSource = null;
    this.maxQOsc = null;
    this.maxQBandpass = null;
    this.maxQGain = null;
    this.vacuumOsc1 = null;
    this.vacuumOsc2 = null;
    this.vacuumLowpass = null;
    this.vacuumGain = null;
    this.reentrySource = null;
    this.reentryFilter = null;
    this.reentryGain = null;
    this.vhfStaticSource = null;
    this.vhfStaticFilter = null;
    this.vhfStaticGain = null;
    this.scannerOsc = null;
    this.scannerHarmonicOsc = null;
    this.scannerHarmonicGain = null;
    this.scannerFilter = null;
    this.scannerPanner = null;
    this.scannerGain = null;
    this.slideWhiteSource = null;
    this.slidePinkSource = null;
    this.slideBrownSource = null;
    this.slideCrackleSource = null;
    this.slideWhiteGain = null;
    this.slidePinkGain = null;
    this.slideBrownGain = null;
    this.slideCrackleGain = null;
    this.slideFilter = null;
    this.slideGain = null;
    this.slideReverbTap = null;
    this.rcsSource = null;
    this.rcsFilter = null;
    this.rcsGain = null;
    this.rcsPanner = null;
    this.waterMuffleFilter = null;
    this.underwaterBubbleSource = null;
    this.underwaterBubbleFilter = null;
    this.underwaterBubbleGain = null;
    this.underwaterPhase = 0;
    this.underwaterWasActive = false;
    this.telemetry.slideActive = false;
    this.telemetry.slideGain = MIN_AUDIO_GAIN;
    this.telemetry.rcsJetActive = false;
    this.telemetry.rcsJetLevel = 0;
    this.telemetry.rcsJetGain = MIN_AUDIO_GAIN;
    this.telemetry.rcsJetPan = 0;
    this.telemetry.underwaterActive = false;
    this.telemetry.underwaterMuffleFreqHz = MAX_AUDIO_FREQ_HZ;
    this.telemetry.underwaterBubbleGain = MIN_AUDIO_GAIN;
    this.reverbSend = null;
    this.cavernConvolver = null;
    this.reverbWetGain = null;
    this.dryBus = null;
    this.headsetDryBus = null;
    this.masterGain = null;
    this.compressor = null;
    this.dualBusMode = false;

    this.whiteBuf = null;
    this.pinkBuf = null;
    this.brownBuf = null;
    this.crackleBuf = null;
    this.cavernIrBuf = null;

    if (closeCtx && this.ctx && typeof this.ctx.close === 'function') {
      try {
        const res = this.ctx.close();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          void (res as Promise<void>).catch(() => {});
        }
      } catch {
        // Ignore teardown close errors
      }
    }
    this.initialized = false;
  }

  private startLoopBuffer(
    ctx: AudioContext,
    buf: AudioBuffer | null,
    dest: AudioNode,
    now: number
  ): AudioBufferSourceNode | null {
    if (!buf || typeof ctx.createBufferSource !== 'function') return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(dest);
    if (typeof src.start === 'function') src.start(now);
    return src;
  }

  private startOsc(
    ctx: AudioContext,
    type: OscillatorType,
    freqHz: number,
    dest: AudioNode,
    now: number
  ): OscillatorNode | null {
    if (typeof ctx.createOscillator !== 'function') return null;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = safeFreq(freqHz);
    osc.connect(dest);
    if (typeof osc.start === 'function') osc.start(now);
    return osc;
  }

  private buildNoiseBuffer(
    ctx: AudioContext,
    kind: NoiseBufferKind,
    durationSec: number
  ): AudioBuffer | null {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sr = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
    const length = Math.max(128, Math.floor(sr * durationSec));
    const buf = ctx.createBuffer(1, length, sr);
    const data = buf.getChannelData(0);

    let pink0 = 0;
    let pink1 = 0;
    let pink2 = 0;
    let brown = 0;

    for (let i = 0; i < length; i++) {
      const white = this.nextRand() * 2 - 1;
      if (kind === 'white') {
        data[i] = white * 0.85;
      } else if (kind === 'pink') {
        pink0 = 0.997 * pink0 + white * 0.029;
        pink1 = 0.985 * pink1 + white * 0.032;
        pink2 = 0.950 * pink2 + white * 0.048;
        data[i] = clamp((pink0 + pink1 + pink2 + white * 0.18) * 1.4, -0.98, 0.98);
      } else if (kind === 'brown') {
        brown = clamp((brown + white * 0.06) * 0.985, -1, 1);
        data[i] = brown * 1.4;
      } else {
        // Sparse granular crackle (snow crystals, salt crust, ice crampon chips)
        const spike = this.nextRand() > 0.945 ? (this.nextRand() * 2 - 1) * 1.25 : 0;
        pink0 = 0.97 * pink0 + white * 0.06;
        data[i] = clamp(pink0 * 0.55 + spike, -0.98, 0.98);
      }
    }
    return buf;
  }

  private buildCavernImpulseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer | null {
    if (typeof ctx.createBuffer !== 'function') return null;
    const sr = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
    const length = Math.max(256, Math.floor(sr * durationSec));
    const buf = ctx.createBuffer(2, length, sr);

    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, 2.35);
        // Subtle early stone-wall reflections
        let reflection = 0;
        if (i === Math.floor(sr * (0.019 + ch * 0.004))) reflection = 0.55;
        else if (i === Math.floor(sr * (0.043 + ch * 0.006))) reflection = 0.36;
        else if (i === Math.floor(sr * (0.078 + ch * 0.005))) reflection = 0.22;
        data[i] = clamp((this.nextRand() * 2 - 1) * env * 0.72 + reflection, -1, 1);
      }
    }
    return buf;
  }

  private playNoiseBurst(
    ctx: AudioContext,
    dest: AudioNode,
    buf: AudioBuffer | null,
    filterType: BiquadFilterType,
    freqHz: number,
    Q: number,
    gainPeak: number,
    attackSec: number,
    decaySec: number,
    startTime: number,
    pan: number,
    reverbSendAmt: number
  ): void {
    if (!buf || typeof ctx.createBufferSource !== 'function') return;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    setParamValue(filter.frequency, safeFreq(freqHz), startTime);
    setParamValue(filter.Q, Math.max(0.2, Q), startTime);

    const env = ctx.createGain();
    const peak = safeGain(gainPeak);
    const atk = Math.max(0.001, attackSec);
    const dec = Math.max(0.015, decaySec);
    setParamValue(env.gain, MIN_AUDIO_GAIN, startTime);
    rampParamLin(env.gain, peak, startTime + atk);
    rampParamExp(env.gain, MIN_AUDIO_GAIN, startTime + atk + dec);

    const panner = this.createPanner(ctx, pan);
    if (panner) {
      setParamValue(panner.pan, clamp(pan, -1, 1), startTime);
    }

    src.connect(filter);
    filter.connect(env);
    let sendTap: GainNode | null = null;
    if (panner) {
      env.connect(panner);
      panner.connect(dest);
      if (reverbSendAmt > 0 && this.reverbSend) {
        sendTap = ctx.createGain();
        sendTap.gain.value = clamp(reverbSendAmt, 0, 1);
        panner.connect(sendTap);
        sendTap.connect(this.reverbSend);
      }
    } else {
      env.connect(dest);
      if (reverbSendAmt > 0 && this.reverbSend) {
        sendTap = ctx.createGain();
        sendTap.gain.value = clamp(reverbSendAmt, 0, 1);
        env.connect(sendTap);
        sendTap.connect(this.reverbSend);
      }
    }

    src.onended = () => {
      disconnectSafe(src);
      disconnectSafe(filter);
      disconnectSafe(env);
      disconnectSafe(panner);
      disconnectSafe(sendTap);
    };

    const endTime = startTime + atk + dec + 0.04;
    if (typeof src.start === 'function') src.start(startTime);
    if (typeof src.stop === 'function') src.stop(endTime);
  }

  private playNoiseSweep(
    ctx: AudioContext,
    dest: AudioNode,
    buf: AudioBuffer | null,
    filterType: BiquadFilterType,
    startFreqHz: number,
    endFreqHz: number,
    Q: number,
    gainPeak: number,
    attackSec: number,
    decaySec: number,
    startTime: number,
    reverbSendAmt: number
  ): void {
    if (!buf || typeof ctx.createBufferSource !== 'function') return;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    setParamValue(filter.frequency, safeFreq(startFreqHz), startTime);
    rampParamExp(filter.frequency, safeFreq(endFreqHz), startTime + Math.max(0.02, attackSec + decaySec));
    setParamValue(filter.Q, Math.max(0.2, Q), startTime);

    const env = ctx.createGain();
    const peak = safeGain(gainPeak);
    const atk = Math.max(0.001, attackSec);
    const dec = Math.max(0.02, decaySec);
    setParamValue(env.gain, MIN_AUDIO_GAIN, startTime);
    rampParamLin(env.gain, peak, startTime + atk);
    rampParamExp(env.gain, MIN_AUDIO_GAIN, startTime + atk + dec);

    src.connect(filter);
    filter.connect(env);
    env.connect(dest);

    let sendTap: GainNode | null = null;
    if (reverbSendAmt > 0 && this.reverbSend) {
      sendTap = ctx.createGain();
      sendTap.gain.value = clamp(reverbSendAmt, 0, 1);
      env.connect(sendTap);
      sendTap.connect(this.reverbSend);
    }

    src.onended = () => {
      disconnectSafe(src);
      disconnectSafe(filter);
      disconnectSafe(env);
      disconnectSafe(sendTap);
    };

    const endTime = startTime + atk + dec + 0.04;
    if (typeof src.start === 'function') src.start(startTime);
    if (typeof src.stop === 'function') src.stop(endTime);
  }

  private playToneEnv(
    ctx: AudioContext,
    dest: AudioNode,
    type: OscillatorType,
    startFreqHz: number,
    endFreqHz: number,
    gainPeak: number,
    attackSec: number,
    decaySec: number,
    startTime: number,
    pan: number,
    reverbSendAmt: number
  ): void {
    if (typeof ctx.createOscillator !== 'function') return;
    const osc = ctx.createOscillator();
    osc.type = type;
    setParamValue(osc.frequency, safeFreq(startFreqHz), startTime);
    const atk = Math.max(0.001, attackSec);
    const dec = Math.max(0.015, decaySec);
    rampParamExp(osc.frequency, safeFreq(endFreqHz), startTime + atk + dec);

    const env = ctx.createGain();
    const peak = safeGain(gainPeak);
    setParamValue(env.gain, MIN_AUDIO_GAIN, startTime);
    rampParamLin(env.gain, peak, startTime + atk);
    rampParamExp(env.gain, MIN_AUDIO_GAIN, startTime + atk + dec);

    const panner = this.createPanner(ctx, pan);
    if (panner) {
      setParamValue(panner.pan, clamp(pan, -1, 1), startTime);
    }

    osc.connect(env);
    let sendTap: GainNode | null = null;
    if (panner) {
      env.connect(panner);
      panner.connect(dest);
      if (reverbSendAmt > 0 && this.reverbSend) {
        sendTap = ctx.createGain();
        sendTap.gain.value = clamp(reverbSendAmt, 0, 1);
        panner.connect(sendTap);
        sendTap.connect(this.reverbSend);
      }
    } else {
      env.connect(dest);
      if (reverbSendAmt > 0 && this.reverbSend) {
        sendTap = ctx.createGain();
        sendTap.gain.value = clamp(reverbSendAmt, 0, 1);
        env.connect(sendTap);
        sendTap.connect(this.reverbSend);
      }
    }

    osc.onended = () => {
      disconnectSafe(osc);
      disconnectSafe(env);
      disconnectSafe(panner);
      disconnectSafe(sendTap);
    };

    const endTime = startTime + atk + dec + 0.03;
    if (typeof osc.start === 'function') osc.start(startTime);
    if (typeof osc.stop === 'function') osc.stop(endTime);
  }
}
