import { jetValve } from '../cockpit/jetValve';
import { rotateBinauralPan, rotateScalarPanByHeadYaw } from '../cockpit/headKinematics';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import { clamp } from '../sim/math';
import { instruments } from '../cockpit/flightInstruments';
import type { AircraftState, SimSignals } from '../sim/types';
import type { SurfaceMaterialKind, VehicleMode } from '../sim/vehicleMode';
import {
  JourneymanAudioEngine,
  type InteractableCueKind,
  type JourneymanAudioInput,
  type JourneymanAudioState,
  type JourneymanAudioTelemetry,
  type TraversalContact,
} from './journeymanAudio';

export type { InteractableCueKind, JourneymanAudioInput, JourneymanAudioState, JourneymanAudioTelemetry };

export interface FlightAcousticsContext {
  craft?: AircraftState;
  /** Smoothly ramped flap / airbrake / signature deployment (0..1) */
  flapDeployment?: number;
  /** Raw Space key held state for instant hydraulic actuator edge detection */
  flapKeyHeld?: boolean;
  /** Proximity (0..1) to nearest steaming volcanic caldera / geothermal vent */
  volcanoProximity?: number;
  /** Stereo azimuth pan (-1 port .. +1 starboard) of nearest volcanic caldera relative to cockpit */
  volcanoPan?: number;
  /** Forward-axis projection (-1 behind .. +1 ahead) of nearest volcanic caldera for 360° head tracking */
  volcanoForward?: number;
  /** Forward-axis projection (-1 behind .. +1 ahead) of nearest waterfall for 360° head tracking */
  waterfallForward?: number;
  /** Live pilot head yaw angle (rad, + = looking left) for head-tracked binaural exterior panning */
  headLookYaw?: number;
  /** Cumulative 1P head yaw angle (rad, + = looking left, unwrapped) for 360° exterior binaural panning */
  totalHeadYawRad?: number;
  /** Local upward thermal / geothermal plume velocity (m/s) */
  thermalUpdraft?: number;
  /** Orographic upward ridge lift experienced by craft (m/s) */
  ridgeLift?: number;
  /** Canyon Venturi speedup factor (0..1) */
  venturiBoost?: number;
  /** Fallback volcanic magma ambience factor (0..1) when exterior mode lacks a live aircraft reference */
  worldVolcanicFactor?: number;
  /** Fallback polar aurora shimmer ambience factor (0..1) when exterior mode lacks a live aircraft reference */
  worldAuroraFactor?: number;
}

/**
 * Procedural Web Audio Pure Flight Acoustics & Optional 70s Disco-Synth Engine.
 * Default mode is Pure Flight Acoustics (`musicEnabled = false`) with optional Hangar DISCO SCORE toggle.
 *
 * True Dual-Bus Spatial Flight & Headset Acoustics (Round 6A):
 *  - Physically separated `cabinBus` (feeds 135ms pressurized acrylic-cockpit `cabinConvolver` + dry cabin mix)
 *    vs `headsetBus` (routes 100% DRY directly to master output inside sealed pilot earcups, bypassing `cabinConvolver`!)
 *  - `cabinBus`: slipstream wind, stall aerodynamic rumble, airframe high-G flex creak, canopy rain/hail/sand/sea-spray
 *    impact patter, waterfall roar, ocean surf, deep sub-bass geothermal caldera rumble (`volcano_vent` proximity /
 *    geothermal updraft), eerie howling alpine ridge/Venturi shear wind (`ridgeLift` / `venturiBoost`), and crisp
 *    hydraulic/pneumatic flap & airbrake deployment whoosh + latch thump when `Space` flaps deploy/retract!
 *  - `headsetBus`: VHF radio bandpass intercom squelch (`triggerHeadsetRadioSquelch`), GPWS `"whoop-whoop"` terrain
 *    pull-up, stall reed horn + stick-shaker tactile buzz, Master Caution 880/660 Hz dual-chime, pressurized O2-mask
 *    breathing valve hiss (`inhale/exhale` cadence), and anti-G suit pneumatic trouser inflation valve above `3.2G`!
 *  - 100% of ephemeral one-shot WebAudio nodes disconnect cleanly inside `onended` (zero node accumulation).
 */
export class DiscoSynthAudio {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private cabinBus: GainNode | null = null;
  private worldAmbienceBus: GainNode | null = null;
  private glocMuffleFilter: BiquadFilterNode | null = null;
  private headsetBus: GainNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private choirGain: GainNode | null = null;
  private choirOscs: OscillatorNode[] = [];
  private lockGain: GainNode | null = null;
  private lockOsc: OscillatorNode | null = null;

  // --- Stereo Wake Vortex Phaser Layer (cabinBus) ---
  private wakeFilterL: BiquadFilterNode | null = null;
  private wakeFilterR: BiquadFilterNode | null = null;
  private wakePannerL: StereoPannerNode | null = null;
  private wakePannerR: StereoPannerNode | null = null;
  private wakeGain: GainNode | null = null;

  // --- Airframe Buffet, Ground Effect & Eerie Howling Ridge/Venturi Shear Layers (cabinBus) ---
  private buffetFilter: BiquadFilterNode | null = null;
  private buffetGain: GainNode | null = null;
  private groundEffectOsc: OscillatorNode | null = null;
  private groundEffectFilter: BiquadFilterNode | null = null;
  private groundEffectGain: GainNode | null = null;
  private venturiFilter: BiquadFilterNode | null = null;
  private ridgeHowlFilterL: BiquadFilterNode | null = null;
  private ridgeHowlFilterR: BiquadFilterNode | null = null;
  private ridgeHowlPannerL: StereoPannerNode | null = null;
  private ridgeHowlPannerR: StereoPannerNode | null = null;
  private ridgeHowlOsc: OscillatorNode | null = null;
  private ridgeHowlToneGain: GainNode | null = null;
  private venturiGain: GainNode | null = null;

  // --- Deep Sub-Bass Geothermal Caldera Rumble Layer (cabinBus) ---
  private calderaSubFilter: BiquadFilterNode | null = null;
  private calderaBoilFilter: BiquadFilterNode | null = null;
  private calderaSubOsc: OscillatorNode | null = null;
  private calderaPanner: StereoPannerNode | null = null;
  private calderaGain: GainNode | null = null;

  // --- Deployed Flap / Airbrake Aerodynamic Drag Rush Layer (cabinBus) ---
  private flapRushFilter: BiquadFilterNode | null = null;
  private flapRushGain: GainNode | null = null;
  private valvePan: StereoPannerNode | null = null;

  // --- High-G Airframe Structural Stress Groan Layer (cabinBus) ---
  private gStressNoiseFilter: BiquadFilterNode | null = null;
  private gStressToneFilter: BiquadFilterNode | null = null;
  private gStressOsc1: OscillatorNode | null = null;
  private gStressOsc2: OscillatorNode | null = null;
  private gStressGain: GainNode | null = null;

  // --- Chronos-X Emerald Waverider Harmonic Shimmer, Shock-Wave Compression & Hydrofoil Trim (cabinBus) ---
  private waveriderOsc1: OscillatorNode | null = null;
  private waveriderOsc2: OscillatorNode | null = null;
  private waveriderFilter: BiquadFilterNode | null = null;
  private waveriderNoiseFilter: BiquadFilterNode | null = null;
  private waveriderGain: GainNode | null = null;

  // --- AGSM Exertion Breathing & Chest-Strain Resonance (cabinBus, respects mute & musicEnabled separation) ---
  private agsmStrainFilter: BiquadFilterNode | null = null;
  private agsmStrainOsc: OscillatorNode | null = null;
  private agsmStrainGain: GainNode | null = null;

  // --- Re-Entry / Max-Q Plasma Crackle & Aerothermal Wind Roar (cabinBus) ---
  private reentryRoarFilter: BiquadFilterNode | null = null;
  private reentryCrackleFilter: BiquadFilterNode | null = null;
  private reentryGain: GainNode | null = null;

  // --- Simulated Pilot Helmet Headset: Pressurized O2 Mask, Anti-G Suit & Stick-Shaker (headsetBus, 100% DRY!) ---
  private o2BreathFilter: BiquadFilterNode | null = null;
  private o2BreathGain: GainNode | null = null;
  private gSuitFilter: BiquadFilterNode | null = null;
  private gSuitGain: GainNode | null = null;
  private stallShakerOsc: OscillatorNode | null = null;
  private stallShakerGain: GainNode | null = null;

  // --- Hyper-Realistic Environmental & Stereo Cockpit Acoustic Layers (cabinBus) ---
  private windFilter: BiquadFilterNode | null = null;
  private windSheenFilterL: BiquadFilterNode | null = null;
  private windSheenFilterR: BiquadFilterNode | null = null;
  private windSheenPannerL: StereoPannerNode | null = null;
  private windSheenPannerR: StereoPannerNode | null = null;
  private windGain: GainNode | null = null;
  private turbineOsc1: OscillatorNode | null = null;
  private turbineOsc2: OscillatorNode | null = null;
  private turbineHarmMix: GainNode | null = null;
  private turbineFilter: BiquadFilterNode | null = null;
  private turbineGain: GainNode | null = null;
  private lastTurbineTier: string | null = null;
  private volcanicSubFilter: BiquadFilterNode | null = null;
  private volcanicMidFilter: BiquadFilterNode | null = null;
  private volcanicGain: GainNode | null = null;
  private auroraOsc1: OscillatorNode | null = null;
  private auroraOsc2: OscillatorNode | null = null;
  private auroraOsc3: OscillatorNode | null = null;
  private auroraPadFilter: BiquadFilterNode | null = null;
  private auroraWindFilter: BiquadFilterNode | null = null;
  private auroraPanner: StereoPannerNode | null = null;
  private auroraGain: GainNode | null = null;
  private waterfallLowFilter: BiquadFilterNode | null = null;
  private waterfallMidFilter: BiquadFilterNode | null = null;
  private waterfallPanner: StereoPannerNode | null = null;
  private waterfallGain: GainNode | null = null;
  private biomeTexFilter: BiquadFilterNode | null = null;
  private biomeTexPanner: StereoPannerNode | null = null;
  private biomeTexGain: GainNode | null = null;

  // --- Amphibious Speeder Synthesis Bus (dry direct to masterGain, bypasses pressurized cabinConvolver) ---
  private speederBus: GainNode | null = null;
  private hbHumOsc1: OscillatorNode | null = null;
  private hbHumOsc2: OscillatorNode | null = null;
  private hbHumFilter: BiquadFilterNode | null = null;
  private hbHumGain: GainNode | null = null;
  private hbCarveFilter: BiquadFilterNode | null = null;
  private hbCarveGain: GainNode | null = null;
  private wsSailFilter: BiquadFilterNode | null = null;
  private wsSailGain: GainNode | null = null;
  private wsFoilFilter: BiquadFilterNode | null = null;
  private wsFoilOsc: OscillatorNode | null = null;
  private wsFoilGain: GainNode | null = null;
  private speederPersistentSources: AudioScheduledSourceNode[] = [];
  private speederPersistentNodes: AudioNode[] = [];
  private trackedSources: AudioScheduledSourceNode[] = [];
  private trackedNodes: AudioNode[] = [];
  private lastSpeederTrickTime = -10;
  private lastMountFoleyTime = -10;
  private lastPropHitTime = -10;

  // --- Pre-allocated 5s Decorrelated Noise Buffers & Short Foley Buffers (zero runtime churn) ---
  private brownNoiseBuf: AudioBuffer | null = null;
  private pinkNoiseBuf: AudioBuffer | null = null;
  private whiteNoiseBuf: AudioBuffer | null = null;
  private dropletNoiseBuf: AudioBuffer | null = null;
  private clapNoiseBuf: AudioBuffer | null = null;
  private hiHatOpenBuf: AudioBuffer | null = null;
  private hiHatClosedBuf: AudioBuffer | null = null;
  private scrapeNoiseBuf: AudioBuffer | null = null;
  private waterSplashBodyBuf: AudioBuffer | null = null;
  private waterSprayFoamBuf: AudioBuffer | null = null;
  private creakNoiseBuf: AudioBuffer | null = null;
  private radioSquelchOpenBuf: AudioBuffer | null = null;
  private radioSquelchCloseBuf: AudioBuffer | null = null;
  private flapHydraulicBuf: AudioBuffer | null = null;

  private muted = false;
  private musicEnabled = false;
  private paused = false;
  private initialized = false;
  private playerThrottle = 0;
  private turbineSpool = 0;
  private lastDropletTime = -10;
  private lastCreakTime = -10;
  private lastWaterSplashTime = -10;
  private lastScrapeTime = -10;
  private lastFlapActuationTime = -10;
  private prevFlapDeployed = false;
  private lastSixteenthIndex = -1;
  private prevStalled = false;
  private prevSoarPulse = 0;
  private prevTrimNotch: number | null = null;
  private prevSasActive: boolean | null = null;
  private lastTerrainPingTime = -10;
  private lastStallHornTime = -10;
  private lastMasterCautionTime = -10;
  private prevMasterCautionActive = false;
  private lastRadioSquelchTime = -10;
  private lastWhipSnapTime = -10;
  private lastHeartbeatTime = -10;
  private lastCabinHeartTime = -10;
  private lastGlocWakeTime = -10;
  private lastPlasmaCrackleTime = -10;
  private lastCinderCrackleTime = -10;
  private lastSkillSeqTime = -10;
  private lastKarmanBreakoutTime = -10;
  private lastArchThreadTime = -10;
  private lastCockpitLatchFoleyTime = -10;
  private lastToolScannerTime = -10;
  private lastToolGrappleCastTime = -10;
  private lastToolGrappleLatchTime = -10;
  private lastToolRepairWeldTime = -10;
  private lastToolRangefinderLockTime = -10;
  private prevSeatG = 1;
  private releasing = false;
  private breaching = false;
  private lastCueTime = -10;
  private lastUpdateAudioTime = -1;
  private avionicsGain: GainNode | null = null;
  private aircraftAudioActive = true;
  private aircraftAudioSilenced = false;
  private worldAmbienceActive = false;
  private exteriorUnderwaterCutoffHz = 20000;
  private readonly journeyman = new JourneymanAudioEngine(null);

  // D Dorian 1979 cosmic-disco bassline (16 steps, Hz)
  private readonly bassPatternHz = [
    73.42, 146.83, 73.42, 146.83, // D2 D3 D2 D3
    87.31, 174.61, 98.0, 196.0,   // F2 F3 G2 G3
    110.0, 220.0, 98.0, 196.0,    // A2 A3 G2 G3
    87.31, 174.61, 65.41, 130.81, // F2 F3 C2 C3
  ];

  private safeSetTarget(param: AudioParam | undefined | null, value: number, now: number, tau: number): void {
    if (!param || !Number.isFinite(value) || !Number.isFinite(now) || !Number.isFinite(tau) || tau <= 0) {
      return;
    }
    param.setTargetAtTime(value, now, tau);
  }

  private createPanner(ctx: AudioContext, initialPan = 0): StereoPannerNode | null {
    if (typeof ctx.createStereoPanner !== 'function') return null;
    const panner = ctx.createStereoPanner();
    panner.pan.value = Number.isFinite(initialPan) ? clamp(initialPan, -1, 1) : 0;
    return panner;
  }

  private connectWithPan(node: AudioNode, panner: StereoPannerNode | null, dest: AudioNode): void {
    if (panner) {
      node.connect(panner);
      panner.connect(dest);
    } else {
      node.connect(dest);
    }
  }

  /**
   * Build a seamlessly loopable 5-second procedural noise buffer with an equal-power seam crossfade.
   * Brown, pink, and white generators use completely independent noise walks so layers never phase-correlate.
   */
  private createLoopableNoiseBuffer(
    ctx: AudioContext,
    durationSec: number,
    kind: 'brown' | 'pink' | 'white'
  ): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.max(4096, Math.floor(sampleRate * durationSec));
    const fadeLen = Math.min(2048, Math.floor(length * 0.04));
    const rawLen = length + fadeLen;
    const raw = new Float32Array(rawLen);

    if (kind === 'white') {
      for (let i = 0; i < rawLen; i++) {
        raw[i] = Math.random() * 2 - 1;
      }
    } else if (kind === 'pink') {
      // Paul Kellet 7-pole -3 dB/oct natural aerodynamic pink noise
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;
      let b5 = 0;
      let b6 = 0;
      for (let i = 0; i < rawLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.14;
        b6 = white * 0.115926;
      }
    } else {
      // Warm leaky-integrated -6 dB/oct brown noise with gentle DC block
      let lastOut = 0;
      let dcMean = 0;
      for (let i = 0; i < rawLen; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.024 * white) / 1.024;
        dcMean = dcMean * 0.9992 + lastOut * 0.0008;
        raw[i] = (lastOut - dcMean) * 3.4;
      }
    }

    const buf = ctx.createBuffer(1, length, sampleRate);
    const out = buf.getChannelData(0);
    let peak = 0.001;
    for (let i = 0; i < length; i++) {
      let s = raw[i];
      if (i < fadeLen) {
        const t = i / fadeLen;
        const fadeIn = Math.sin(t * Math.PI * 0.5);
        const fadeOut = Math.cos(t * Math.PI * 0.5);
        s = raw[i] * fadeIn + raw[length + i] * fadeOut;
      }
      out[i] = s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }

    const norm = peak > 0.001 ? 0.88 / peak : 1;
    for (let i = 0; i < length; i++) {
      out[i] = clamp(out[i] * norm, -0.95, 0.95);
    }
    return buf;
  }

  private createLoopSource(ctx: AudioContext, buf: AudioBuffer, offsetSec: number): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = buf.duration;
    const safeOffset = clamp(offsetSec, 0, Math.max(0, buf.duration - 0.1));
    src.start(0, safeOffset);
    this.trackedSources.push(src);
    return src;
  }

  private createEnvelopedFoleyBuffer(
    ctx: AudioContext,
    durationSec: number,
    shape:
      | 'droplet'
      | 'clap'
      | 'hat_open'
      | 'hat_closed'
      | 'scrape'
      | 'water_body'
      | 'water_foam'
      | 'creak'
      | 'radio_squelch_open'
      | 'radio_squelch_close'
      | 'flap_hydraulic'
  ): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const len = Math.max(32, Math.floor(sampleRate * durationSec));
    const buf = ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);

    let pinkState = 0;
    let brownState = 0;

    for (let i = 0; i < len; i++) {
      const u = i / len;
      const white = Math.random() * 2 - 1;
      pinkState = pinkState * 0.72 + white * 0.28;
      brownState = (brownState + 0.045 * white) / 1.045;

      if (shape === 'droplet') {
        const env = Math.exp(-u / 0.24);
        data[i] = white * env;
      } else if (shape === 'clap') {
        // Multi-burst 70s disco handclap transient
        const burst =
          Math.exp(-Math.abs(u - 0.02) / 0.035) * 0.65 +
          Math.exp(-Math.abs(u - 0.12) / 0.04) * 0.8 +
          Math.exp(-u / 0.28);
        data[i] = clamp(white * burst * 0.62, -0.95, 0.95);
      } else if (shape === 'hat_open' || shape === 'hat_closed') {
        const env = Math.exp(-u / 0.35);
        data[i] = white * env;
      } else if (shape === 'scrape') {
        // Gritty dry-rock metallic spark crunch
        const crackle = Math.random() < 0.09 ? 1.45 : 0.85;
        const env = Math.exp(-u / 0.36);
        data[i] = clamp((white * 0.75 + pinkState * 0.45) * crackle * env, -0.95, 0.95);
      } else if (shape === 'water_body') {
        // Lush rushing liquid sheet displacement with soft attack & gentle turbulent surge
        const attack = Math.min(1, u / 0.045);
        const decay = Math.exp(-Math.max(0, u - 0.045) / 0.34);
        const surge = 0.82 + 0.18 * Math.sin(u * Math.PI * 7.0);
        data[i] = clamp((pinkState * 1.15 + brownState * 1.8) * attack * decay * surge, -0.95, 0.95);
      } else if (shape === 'water_foam') {
        // Sparkling effervescent surf foam hiss
        const attack = Math.min(1, u / 0.03);
        const decay = Math.exp(-Math.max(0, u - 0.03) / 0.38);
        const fizz = 0.76 + 0.24 * Math.sin(u * Math.PI * 19.0 + white * 0.5);
        data[i] = clamp((white * 0.78 + pinkState * 0.42) * attack * decay * fizz, -0.95, 0.95);
      } else if (shape === 'radio_squelch_open') {
        // Authentic 1979 VHF aviation headset carrier-open squelch: sharp relay 'chk' + static 'ksssh'
        const clickSpike = u < 0.06 ? Math.sin((u / 0.06) * Math.PI) * 1.35 : 0;
        const bodyEnv = u < 0.14 ? u / 0.14 : Math.exp(-(u - 0.14) / 0.36);
        const grit = Math.random() < 0.06 ? 1.4 : 0.92;
        data[i] = clamp((white * 0.76 + pinkState * 0.42) * bodyEnv * grit + clickSpike * white * 0.55, -0.95, 0.95);
      } else if (shape === 'radio_squelch_close') {
        // Crisp 1979 VHF carrier-drop squelch tail: quick 'ksh-t' cutoff
        const attack = Math.min(1, u / 0.08);
        const cutoff = u < 0.78 ? 1 - u * 0.45 : Math.max(0, (1 - u) / 0.22);
        const tailClick = u > 0.72 && u < 0.86 ? Math.sin(((u - 0.72) / 0.14) * Math.PI) * 0.95 : 0;
        data[i] = clamp((white * 0.8 + pinkState * 0.32) * attack * cutoff + tailClick * white * 0.45, -0.95, 0.95);
      } else if (shape === 'flap_hydraulic') {
        // Crisp pneumatic/hydraulic flap & airbrake actuator rush with end-of-travel valve hiss
        const attack = Math.min(1, u / 0.055);
        const sustain = u < 0.72 ? 1.0 - u * 0.25 : Math.exp(-(u - 0.72) / 0.12);
        const valveRipple = 0.84 + 0.16 * Math.sin(u * Math.PI * 16.0);
        data[i] = clamp((pinkState * 0.95 + white * 0.48 + brownState * 1.1) * attack * sustain * valveRipple, -0.95, 0.95);
      } else {
        // Muffled structural composite/aluminum creak burst
        const attack = Math.min(1, u / 0.14);
        const decay = Math.exp(-Math.max(0, u - 0.14) / 0.34);
        const grain = 0.75 + 0.25 * Math.sin(u * Math.PI * 11.0);
        data[i] = clamp((brownState * 2.4 + pinkState * 0.55) * attack * decay * grain, -0.95, 0.95);
      }
    }

    return buf;
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Gentle master dynamics compressor prevents multi-voice clipping during high-flow + foley peaks
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    comp.connect(ctx.destination);
    this.compressor = comp;

    const master = ctx.createGain();
    master.gain.value = this.muted || this.paused ? 0 : 0.32;
    master.connect(comp);
    this.masterGain = master;

    // BUS 1: cabinBus -> physiological G-LOC low-pass muffle filter (20kHz transparent when conscious -> 260Hz underwater during blackout!) -> master
    const glocMuffleFilter = ctx.createBiquadFilter();
    glocMuffleFilter.type = 'lowpass';
    glocMuffleFilter.frequency.value = 20000;
    glocMuffleFilter.Q.value = 0.7;
    glocMuffleFilter.connect(master);
    this.glocMuffleFilter = glocMuffleFilter;

    const cabinBus = ctx.createGain();
    cabinBus.gain.value = this.aircraftAudioActive ? 1.0 : 0.0001;
    cabinBus.connect(glocMuffleFilter);
    this.cabinBus = cabinBus;

    // BUS 1B: worldAmbienceBus -> routes binaural world ambience (wind, waterfall, caldera, aurora, biome)
    // directly to glocMuffleFilter (bypassing pressurized cabinConvolver) so ambience stays alive outside aircraft!
    const worldAmbienceBus = ctx.createGain();
    worldAmbienceBus.gain.value = this.aircraftAudioActive || this.worldAmbienceActive ? 1.0 : 0.0001;
    worldAmbienceBus.connect(glocMuffleFilter);
    this.worldAmbienceBus = worldAmbienceBus;

    // BUS 2: headsetBus -> routes DIRECTLY to master output (100% DRY inside sealed acoustic earcups, BYPASSING cabinConvolver!)
    const headsetBus = ctx.createGain();
    headsetBus.gain.value = 1.0;
    headsetBus.connect(master);
    this.headsetBus = headsetBus;

    // Subtle 135ms pressurized acrylic-cockpit convolution reverb (fed strictly by cabinBus, NEVER by headsetBus!)
    try {
      const irLen = Math.floor(ctx.sampleRate * 0.135);
      const irBuf = ctx.createBuffer(2, irLen, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = irBuf.getChannelData(ch);
        let lp = 0;
        for (let i = 0; i < irLen; i++) {
          const t = i / irLen;
          // Crisp early acrylic reflection taps + rapid damped metallic cockpit tail
          const env = Math.pow(1 - t, 3.2) * (i < 420 ? 1.0 : 0.45);
          const raw = (Math.random() * 2 - 1) * env;
          lp = lp * 0.62 + raw * 0.38;
          data[i] = lp;
        }
      }
      const cabinConvolver = ctx.createConvolver();
      cabinConvolver.buffer = irBuf;
      this.trackedNodes.push(cabinConvolver);
      const cabinWet = ctx.createGain();
      cabinWet.gain.value = 0.135;
      this.trackedNodes.push(cabinWet);
      const cabinHp = ctx.createBiquadFilter();
      cabinHp.type = 'highpass';
      cabinHp.frequency.value = 280;
      this.trackedNodes.push(cabinHp);
      cabinBus.connect(cabinHp);
      cabinHp.connect(cabinConvolver);
      cabinConvolver.connect(cabinWet);
      cabinWet.connect(glocMuffleFilter);
    } catch {
      // Graceful fallback if browser AudioContext omits ConvolverNode
    }

    // Pre-allocate 3 independent 5-second decorrelated procedural noise buffers
    const brownBuf = this.createLoopableNoiseBuffer(ctx, 5.0, 'brown');
    const pinkBuf = this.createLoopableNoiseBuffer(ctx, 5.0, 'pink');
    const whiteBuf = this.createLoopableNoiseBuffer(ctx, 5.0, 'white');
    this.brownNoiseBuf = brownBuf;
    this.pinkNoiseBuf = pinkBuf;
    this.whiteNoiseBuf = whiteBuf;

    // Pre-allocate all short foley & percussion buffers ONCE (ZERO runtime ctx.createBuffer calls!)
    this.dropletNoiseBuf = this.createEnvelopedFoleyBuffer(ctx, 0.018, 'droplet');
    this.clapNoiseBuf = this.createEnvelopedFoleyBuffer(ctx, 0.09, 'clap');
    this.hiHatOpenBuf = this.createEnvelopedFoleyBuffer(ctx, 0.12, 'hat_open');
    this.hiHatClosedBuf = this.createEnvelopedFoleyBuffer(ctx, 0.038, 'hat_closed');
    this.scrapeNoiseBuf = this.createEnvelopedFoleyBuffer(ctx, 0.19, 'scrape');
    this.waterSplashBodyBuf = this.createEnvelopedFoleyBuffer(ctx, 0.42, 'water_body');
    this.waterSprayFoamBuf = this.createEnvelopedFoleyBuffer(ctx, 0.52, 'water_foam');
    this.creakNoiseBuf = this.createEnvelopedFoleyBuffer(ctx, 0.26, 'creak');
    this.radioSquelchOpenBuf = this.createEnvelopedFoleyBuffer(ctx, 0.14, 'radio_squelch_open');
    this.radioSquelchCloseBuf = this.createEnvelopedFoleyBuffer(ctx, 0.095, 'radio_squelch_close');
    this.flapHydraulicBuf = this.createEnvelopedFoleyBuffer(ctx, 0.24, 'flap_hydraulic');

    // Shared resonant low-pass filter for optional disco bassline (cutoff driven by real airspeed)
    const bassFilter = ctx.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.frequency.value = 600;
    bassFilter.Q.value = 4.2;
    bassFilter.connect(headsetBus);
    this.bassFilter = bassFilter;

    // Continuous Vocoder Choir Pad (D minor 9 chord) -> swells in during Full Flow when music is enabled
    const choirGain = ctx.createGain();
    choirGain.gain.value = 0.0001;
    const choirFormant = ctx.createBiquadFilter();
    choirFormant.type = 'bandpass';
    choirFormant.frequency.value = 1150;
    choirFormant.Q.value = 2.4;
    choirFormant.connect(choirGain);
    choirGain.connect(cabinBus);
    this.choirGain = choirGain;
    this.trackedNodes.push(choirFormant);

    const choirFreqs = [293.66, 349.23, 440.0, 523.25, 659.25]; // D4 F4 A4 C5 E5
    for (const f of choirFreqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = 0.055;
      osc.connect(g);
      g.connect(choirFormant);
      osc.start();
      this.choirOscs.push(osc);
      this.trackedSources.push(osc);
      this.trackedNodes.push(g);
    }

    // Continuous Resonance Lock crystalline harmonic hum (routes to dry headsetBus)
    const lockOsc = ctx.createOscillator();
    lockOsc.type = 'triangle';
    lockOsc.frequency.value = 587.33; // D5
    const lockGain = ctx.createGain();
    lockGain.gain.value = 0.0001;
    lockOsc.connect(lockGain);
    lockGain.connect(headsetBus);
    lockOsc.start();
    this.lockOsc = lockOsc;
    this.lockGain = lockGain;
    this.trackedSources.push(lockOsc);

    // 1. Dynamic Stereo Lamb-Oseen Wake Vortex Phaser Swoosh (decorrelated white noise L/R -> cabinBus)
    const wakeSrcL = this.createLoopSource(ctx, whiteBuf, 0.37);
    const wakeSrcR = this.createLoopSource(ctx, whiteBuf, 2.83);
    const wakeFilterL = ctx.createBiquadFilter();
    wakeFilterL.type = 'bandpass';
    wakeFilterL.frequency.value = 680;
    wakeFilterL.Q.value = 5.4;
    const wakeFilterR = ctx.createBiquadFilter();
    wakeFilterR.type = 'bandpass';
    wakeFilterR.frequency.value = 740;
    wakeFilterR.Q.value = 5.4;
    const wakePannerL = this.createPanner(ctx, -0.68);
    const wakePannerR = this.createPanner(ctx, 0.68);
    const wakeGain = ctx.createGain();
    wakeGain.gain.value = 0.0001;
    wakeSrcL.connect(wakeFilterL);
    wakeSrcR.connect(wakeFilterR);
    this.connectWithPan(wakeFilterL, wakePannerL, wakeGain);
    this.connectWithPan(wakeFilterR, wakePannerR, wakeGain);
    wakeGain.connect(cabinBus);

    // 2. Low-End Airframe Stall-Buffet Rumble (warm brown noise sub-bass shudder -> cabinBus)
    const buffetSrc = this.createLoopSource(ctx, brownBuf, 1.67);
    const buffetFilter = ctx.createBiquadFilter();
    buffetFilter.type = 'lowpass';
    buffetFilter.frequency.value = 125;
    buffetFilter.Q.value = 2.6;
    const buffetGain = ctx.createGain();
    buffetGain.gain.value = 0.0001;
    buffetSrc.connect(buffetFilter);
    buffetFilter.connect(buffetGain);
    buffetGain.connect(cabinBus);

    // 3. Eerie Howling Alpine Ridge & Canyon Venturi Shear Wind (dual stereo formant howl + aeolian whistle -> cabinBus)
    const venturiSrc = this.createLoopSource(ctx, whiteBuf, 1.51);
    const ridgeHowlSrcL = this.createLoopSource(ctx, pinkBuf, 0.64);
    const ridgeHowlSrcR = this.createLoopSource(ctx, pinkBuf, 2.94);
    const venturiFilter = ctx.createBiquadFilter();
    venturiFilter.type = 'bandpass';
    venturiFilter.frequency.value = 1180;
    venturiFilter.Q.value = 3.8;
    const ridgeHowlFilterL = ctx.createBiquadFilter();
    ridgeHowlFilterL.type = 'bandpass';
    ridgeHowlFilterL.frequency.value = 640;
    ridgeHowlFilterL.Q.value = 6.8;
    const ridgeHowlFilterR = ctx.createBiquadFilter();
    ridgeHowlFilterR.type = 'bandpass';
    ridgeHowlFilterR.frequency.value = 780;
    ridgeHowlFilterR.Q.value = 6.8;
    const ridgeHowlPannerL = this.createPanner(ctx, -0.72);
    const ridgeHowlPannerR = this.createPanner(ctx, 0.72);
    const ridgeHowlOsc = ctx.createOscillator();
    ridgeHowlOsc.type = 'sine';
    ridgeHowlOsc.frequency.value = 510;
    const ridgeHowlToneGain = ctx.createGain();
    ridgeHowlToneGain.gain.value = 0.085;
    const venturiGain = ctx.createGain();
    venturiGain.gain.value = 0.0001;
    venturiSrc.connect(venturiFilter);
    venturiFilter.connect(venturiGain);
    ridgeHowlSrcL.connect(ridgeHowlFilterL);
    ridgeHowlSrcR.connect(ridgeHowlFilterR);
    this.connectWithPan(ridgeHowlFilterL, ridgeHowlPannerL, venturiGain);
    this.connectWithPan(ridgeHowlFilterR, ridgeHowlPannerR, venturiGain);
    ridgeHowlOsc.connect(ridgeHowlToneGain);
    ridgeHowlToneGain.connect(venturiGain);
    venturiGain.connect(cabinBus);
    ridgeHowlOsc.start();

    // 3B. Deep Sub-Bass Geothermal Caldera Rumble (volcano_vent proximity / geothermal updraft -> cabinBus)
    const calderaSubSrc = this.createLoopSource(ctx, brownBuf, 2.41);
    const calderaBoilSrc = this.createLoopSource(ctx, pinkBuf, 3.83);
    const calderaSubFilter = ctx.createBiquadFilter();
    calderaSubFilter.type = 'lowpass';
    calderaSubFilter.frequency.value = 78;
    calderaSubFilter.Q.value = 3.5;
    const calderaBoilFilter = ctx.createBiquadFilter();
    calderaBoilFilter.type = 'bandpass';
    calderaBoilFilter.frequency.value = 165;
    calderaBoilFilter.Q.value = 2.8;
    const calderaBoilMix = ctx.createGain();
    calderaBoilMix.gain.value = 0.42;
    const calderaSubOsc = ctx.createOscillator();
    calderaSubOsc.type = 'sine';
    calderaSubOsc.frequency.value = 43.0;
    const calderaOscMix = ctx.createGain();
    calderaOscMix.gain.value = 0.36;
    const calderaPanner = this.createPanner(ctx, 0);
    const calderaGain = ctx.createGain();
    calderaGain.gain.value = 0.0001;
    calderaSubSrc.connect(calderaSubFilter);
    calderaSubFilter.connect(calderaGain);
    calderaBoilSrc.connect(calderaBoilFilter);
    calderaBoilFilter.connect(calderaBoilMix);
    calderaBoilMix.connect(calderaGain);
    calderaSubOsc.connect(calderaOscMix);
    calderaOscMix.connect(calderaSubFilter);
    this.connectWithPan(calderaGain, calderaPanner, worldAmbienceBus);
    calderaSubOsc.start();

    // 3C. Continuous Deployed Flap / Airbrake Aerodynamic Drag Rush (cabinBus)
    const flapRushSrc = this.createLoopSource(ctx, pinkBuf, 1.88);
    const flapRushFilter = ctx.createBiquadFilter();
    flapRushFilter.type = 'bandpass';
    flapRushFilter.frequency.value = 460;
    flapRushFilter.Q.value = 1.8;
    const flapRushGain = ctx.createGain();
    flapRushGain.gain.value = 0.0001;
    flapRushSrc.connect(flapRushFilter);
    flapRushFilter.connect(flapRushGain);
    this.valvePan = this.createPanner(ctx);
    this.connectWithPan(flapRushGain, this.valvePan, cabinBus);

    // 4. Ground-Effect Air-Cushion Sub-Hum (D2 resonant drone + warm brown-noise cushion -> cabinBus)
    const groundSrc = this.createLoopSource(ctx, brownBuf, 3.21);
    const groundEffectOsc = ctx.createOscillator();
    groundEffectOsc.type = 'triangle';
    groundEffectOsc.frequency.value = 73.42;
    const groundEffectFilter = ctx.createBiquadFilter();
    groundEffectFilter.type = 'lowpass';
    groundEffectFilter.frequency.value = 105;
    groundEffectFilter.Q.value = 3.6;
    const groundEffectGain = ctx.createGain();
    groundEffectGain.gain.value = 0.0001;
    const groundNoiseMix = ctx.createGain();
    groundNoiseMix.gain.value = 0.34;
    groundSrc.connect(groundNoiseMix);
    groundNoiseMix.connect(groundEffectFilter);
    groundEffectOsc.connect(groundEffectFilter);
    groundEffectFilter.connect(groundEffectGain);
    groundEffectGain.connect(cabinBus);
    groundEffectOsc.start();

    // 5. High-G Airframe Structural Stress Groan (warm brown-noise strain + muffled composite resonance -> cabinBus)
    const gStressSrc = this.createLoopSource(ctx, brownBuf, 4.19);
    const gStressNoiseFilter = ctx.createBiquadFilter();
    gStressNoiseFilter.type = 'bandpass';
    gStressNoiseFilter.frequency.value = 148;
    gStressNoiseFilter.Q.value = 4.2;
    const gStressNoiseMix = ctx.createGain();
    gStressNoiseMix.gain.value = 0.72;

    const gStressOsc1 = ctx.createOscillator();
    gStressOsc1.type = 'triangle';
    gStressOsc1.frequency.value = 82;
    const gStressOsc2 = ctx.createOscillator();
    gStressOsc2.type = 'sawtooth';
    gStressOsc2.frequency.value = 127;
    const gStressOsc2Mix = ctx.createGain();
    gStressOsc2Mix.gain.value = 0.32;
    const gStressToneFilter = ctx.createBiquadFilter();
    gStressToneFilter.type = 'lowpass';
    gStressToneFilter.frequency.value = 235;
    gStressToneFilter.Q.value = 2.6;
    const gStressToneMix = ctx.createGain();
    gStressToneMix.gain.value = 0.28;

    const gStressGain = ctx.createGain();
    gStressGain.gain.value = 0.0001;
    gStressSrc.connect(gStressNoiseFilter);
    gStressNoiseFilter.connect(gStressNoiseMix);
    gStressNoiseMix.connect(gStressGain);
    gStressOsc1.connect(gStressToneFilter);
    gStressOsc2.connect(gStressOsc2Mix);
    gStressOsc2Mix.connect(gStressToneFilter);
    gStressToneFilter.connect(gStressToneMix);
    gStressToneMix.connect(gStressGain);
    gStressGain.connect(cabinBus);
    gStressOsc1.start();
    gStressOsc2.start();

    // 6. True Dynamic-Pressure Slipstream Wind Roar + Dynamic Stereo Air Sheen (decorrelated pink noise -> cabinBus)
    const windBodySrc = this.createLoopSource(ctx, pinkBuf, 0.0);
    const windSheenSrcL = this.createLoopSource(ctx, pinkBuf, 1.47);
    const windSheenSrcR = this.createLoopSource(ctx, pinkBuf, 3.59);
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 320;
    windFilter.Q.value = 1.3;
    const windSheenFilterL = ctx.createBiquadFilter();
    windSheenFilterL.type = 'bandpass';
    windSheenFilterL.frequency.value = 1040;
    windSheenFilterL.Q.value = 2.1;
    const windSheenFilterR = ctx.createBiquadFilter();
    windSheenFilterR.type = 'bandpass';
    windSheenFilterR.frequency.value = 1170;
    windSheenFilterR.Q.value = 2.1;
    const windSheenMixL = ctx.createGain();
    windSheenMixL.gain.value = 0.28;
    const windSheenMixR = ctx.createGain();
    windSheenMixR.gain.value = 0.28;
    const windSheenPannerL = this.createPanner(ctx, -0.62);
    const windSheenPannerR = this.createPanner(ctx, 0.62);
    const windGain = ctx.createGain();
    windGain.gain.value = 0.0001;
    windBodySrc.connect(windFilter);
    windFilter.connect(windGain);
    windSheenSrcL.connect(windSheenFilterL);
    windSheenFilterL.connect(windSheenMixL);
    this.connectWithPan(windSheenMixL, windSheenPannerL, windGain);
    windSheenSrcR.connect(windSheenFilterR);
    windSheenFilterR.connect(windSheenMixR);
    this.connectWithPan(windSheenMixR, windSheenPannerR, windGain);
    windGain.connect(worldAmbienceBus);

    // 7. Authentic Twin-Harmonic Turbine Spool Whine (340–980 Hz, silky volume <= 0.045 -> cabinBus)
    const turbineOsc1 = ctx.createOscillator();
    turbineOsc1.type = 'sine';
    turbineOsc1.frequency.value = 340;
    const turbineOsc2 = ctx.createOscillator();
    turbineOsc2.type = 'triangle';
    turbineOsc2.frequency.value = 510;
    const turbineHarmMix = ctx.createGain();
    turbineHarmMix.gain.value = 0.32;
    const turbineFilter = ctx.createBiquadFilter();
    turbineFilter.type = 'lowpass';
    turbineFilter.frequency.value = 1180;
    turbineFilter.Q.value = 1.4;
    const turbineGain = ctx.createGain();
    turbineGain.gain.value = 0.0001;
    turbineOsc1.connect(turbineFilter);
    turbineOsc2.connect(turbineHarmMix);
    turbineHarmMix.connect(turbineFilter);
    turbineFilter.connect(turbineGain);
    turbineGain.connect(cabinBus);
    turbineOsc1.start();
    turbineOsc2.start();

    // 8. True Stereo Spatialized Thundering Waterfall Rush (brown bass + pink cascade -> StereoPannerNode -> cabinBus!)
    const waterfallBassSrc = this.createLoopSource(ctx, brownBuf, 0.0);
    const waterfallMidSrc = this.createLoopSource(ctx, pinkBuf, 2.13);
    const waterfallLowFilter = ctx.createBiquadFilter();
    waterfallLowFilter.type = 'lowpass';
    waterfallLowFilter.frequency.value = 240;
    waterfallLowFilter.Q.value = 1.25;
    const waterfallMidFilter = ctx.createBiquadFilter();
    waterfallMidFilter.type = 'bandpass';
    waterfallMidFilter.frequency.value = 480;
    waterfallMidFilter.Q.value = 1.5;
    const waterfallMidMix = ctx.createGain();
    waterfallMidMix.gain.value = 0.68;
    const waterfallGain = ctx.createGain();
    waterfallGain.gain.value = 0.0001;
    const waterfallPanner = this.createPanner(ctx, 0);
    waterfallBassSrc.connect(waterfallLowFilter);
    waterfallMidSrc.connect(waterfallMidFilter);
    waterfallLowFilter.connect(waterfallGain);
    waterfallMidFilter.connect(waterfallMidMix);
    waterfallMidMix.connect(waterfallGain);
    this.connectWithPan(waterfallGain, waterfallPanner, worldAmbienceBus);

    // 9. Ocean Surf Shimmer / Dry Canyon Sand Wind Texture (decorrelated pink noise + subtle stereo sway -> worldAmbienceBus)
    const biomeTexSrc = this.createLoopSource(ctx, pinkBuf, 4.11);
    const biomeTexFilter = ctx.createBiquadFilter();
    biomeTexFilter.type = 'bandpass';
    biomeTexFilter.frequency.value = 360;
    biomeTexFilter.Q.value = 1.9;
    const biomeTexGain = ctx.createGain();
    biomeTexGain.gain.value = 0.0001;
    const biomeTexPanner = this.createPanner(ctx, 0);
    biomeTexSrc.connect(biomeTexFilter);
    biomeTexFilter.connect(biomeTexGain);
    this.connectWithPan(biomeTexGain, biomeTexPanner, worldAmbienceBus);

    // 10. Simulated Pilot Helmet Pressurized Oxygen-Mask Breathing Regulator (100% DRY -> headsetBus!)
    const o2BreathSrc = this.createLoopSource(ctx, pinkBuf, 0.91);
    const o2BreathFilter = ctx.createBiquadFilter();
    o2BreathFilter.type = 'bandpass';
    o2BreathFilter.frequency.value = 1050;
    o2BreathFilter.Q.value = 2.6;
    const o2BreathGain = ctx.createGain();
    o2BreathGain.gain.value = 0.0001;
    o2BreathSrc.connect(o2BreathFilter);
    o2BreathFilter.connect(o2BreathGain);
    o2BreathGain.connect(headsetBus);

    // 11. Anti-G Suit Pneumatic Inflation Valve Hiss (crisp pressurized hiss above 3.2G, 100% DRY -> headsetBus!)
    const gSuitSrc = this.createLoopSource(ctx, whiteBuf, 3.67);
    const gSuitFilter = ctx.createBiquadFilter();
    gSuitFilter.type = 'bandpass';
    gSuitFilter.frequency.value = 2850;
    gSuitFilter.Q.value = 2.0;
    const gSuitGain = ctx.createGain();
    gSuitGain.gain.value = 0.0001;
    gSuitSrc.connect(gSuitFilter);
    gSuitFilter.connect(gSuitGain);
    gSuitGain.connect(headsetBus);

    // 12. Tactile Control-Column Stall Stick-Shaker Thrum (28 Hz modulated low buzz, 100% DRY -> headsetBus!)
    const stallShakerOsc = ctx.createOscillator();
    stallShakerOsc.type = 'triangle';
    stallShakerOsc.frequency.value = 29;
    const stallShakerLp = ctx.createBiquadFilter();
    stallShakerLp.type = 'lowpass';
    stallShakerLp.frequency.value = 95;
    const stallShakerGain = ctx.createGain();
    stallShakerGain.gain.value = 0.0001;
    stallShakerOsc.connect(stallShakerLp);
    stallShakerLp.connect(stallShakerGain);
    stallShakerGain.connect(headsetBus);
    stallShakerOsc.start();

    // 13. Chronos-X Emerald Waverider Harmonic Shimmer, Shock-Wave Compression & Hydrofoil Trim (cabinBus)
    const waveriderOsc1 = ctx.createOscillator();
    waveriderOsc1.type = 'sine';
    waveriderOsc1.frequency.value = 530;
    const waveriderOsc2 = ctx.createOscillator();
    waveriderOsc2.type = 'triangle';
    waveriderOsc2.frequency.value = 795;
    const waveriderOsc2Mix = ctx.createGain();
    waveriderOsc2Mix.gain.value = 0.28;
    const waveriderFilter = ctx.createBiquadFilter();
    waveriderFilter.type = 'bandpass';
    waveriderFilter.frequency.value = 980;
    waveriderFilter.Q.value = 3.2;
    const waveriderNoiseSrc = this.createLoopSource(ctx, pinkBuf, 2.27);
    const waveriderNoiseFilter = ctx.createBiquadFilter();
    waveriderNoiseFilter.type = 'bandpass';
    waveriderNoiseFilter.frequency.value = 720;
    waveriderNoiseFilter.Q.value = 2.4;
    const waveriderNoiseMix = ctx.createGain();
    waveriderNoiseMix.gain.value = 0.58;
    const waveriderGain = ctx.createGain();
    waveriderGain.gain.value = 0.0001;
    waveriderOsc1.connect(waveriderFilter);
    waveriderOsc2.connect(waveriderOsc2Mix);
    waveriderOsc2Mix.connect(waveriderFilter);
    waveriderFilter.connect(waveriderGain);
    waveriderNoiseSrc.connect(waveriderNoiseFilter);
    waveriderNoiseFilter.connect(waveriderNoiseMix);
    waveriderNoiseMix.connect(waveriderGain);
    waveriderGain.connect(cabinBus);
    waveriderOsc1.start();
    waveriderOsc2.start();

    // 14. AGSM Exertion Breathing & Chest-Strain Resonance (cabinBus, respects mute & musicEnabled separation)
    const agsmNoiseSrc = this.createLoopSource(ctx, pinkBuf, 4.43);
    const agsmStrainFilter = ctx.createBiquadFilter();
    agsmStrainFilter.type = 'bandpass';
    agsmStrainFilter.frequency.value = 380;
    agsmStrainFilter.Q.value = 2.2;
    const agsmStrainOsc = ctx.createOscillator();
    agsmStrainOsc.type = 'sine';
    agsmStrainOsc.frequency.value = 92;
    const agsmOscMix = ctx.createGain();
    agsmOscMix.gain.value = 0.24;
    const agsmStrainGain = ctx.createGain();
    agsmStrainGain.gain.value = 0.0001;
    agsmNoiseSrc.connect(agsmStrainFilter);
    agsmStrainFilter.connect(agsmStrainGain);
    agsmStrainOsc.connect(agsmOscMix);
    agsmOscMix.connect(agsmStrainGain);
    agsmStrainGain.connect(cabinBus);
    agsmStrainOsc.start();

    // 15. Re-Entry / Max-Q Plasma Crackle & Aerothermal Wind Roar (cabinBus)
    const reentryRoarSrc = this.createLoopSource(ctx, brownBuf, 0.73);
    const reentryRoarFilter = ctx.createBiquadFilter();
    reentryRoarFilter.type = 'bandpass';
    reentryRoarFilter.frequency.value = 210;
    reentryRoarFilter.Q.value = 1.4;
    const reentryCrackleSrc = this.createLoopSource(ctx, whiteBuf, 3.19);
    const reentryCrackleFilter = ctx.createBiquadFilter();
    reentryCrackleFilter.type = 'bandpass';
    reentryCrackleFilter.frequency.value = 2250;
    reentryCrackleFilter.Q.value = 4.2;
    const reentryCrackleMix = ctx.createGain();
    reentryCrackleMix.gain.value = 0.42;
    const reentryGain = ctx.createGain();
    reentryGain.gain.value = 0.0001;
    reentryRoarSrc.connect(reentryRoarFilter);
    reentryRoarFilter.connect(reentryGain);
    reentryCrackleSrc.connect(reentryCrackleFilter);
    reentryCrackleFilter.connect(reentryCrackleMix);
    reentryCrackleMix.connect(reentryGain);
    reentryGain.connect(cabinBus);

    // 16. World-Specific Volcanic Magma Rumble Ambience (cabinBus, independent of musicEnabled)
    const volcanicSubSrc = this.createLoopSource(ctx, brownBuf, 1.13);
    const volcanicSubFilter = ctx.createBiquadFilter();
    volcanicSubFilter.type = 'lowpass';
    volcanicSubFilter.frequency.value = 68;
    volcanicSubFilter.Q.value = 2.8;
    const volcanicMidSrc = this.createLoopSource(ctx, pinkBuf, 3.41);
    const volcanicMidFilter = ctx.createBiquadFilter();
    volcanicMidFilter.type = 'bandpass';
    volcanicMidFilter.frequency.value = 185;
    volcanicMidFilter.Q.value = 1.9;
    const volcanicMidMix = ctx.createGain();
    volcanicMidMix.gain.value = 0.36;
    const volcanicGain = ctx.createGain();
    volcanicGain.gain.value = 0.0001;
    volcanicSubSrc.connect(volcanicSubFilter);
    volcanicSubFilter.connect(volcanicGain);
    volcanicMidSrc.connect(volcanicMidFilter);
    volcanicMidFilter.connect(volcanicMidMix);
    volcanicMidMix.connect(volcanicGain);
    volcanicGain.connect(worldAmbienceBus);

    // 17. World-Specific Aurora Ethereal Harmonic Pad & Polar Fjord Wind (worldAmbienceBus, independent of musicEnabled)
    const auroraOsc1 = ctx.createOscillator();
    auroraOsc1.type = 'sine';
    auroraOsc1.frequency.value = 587.33; // D5
    const auroraOsc2 = ctx.createOscillator();
    auroraOsc2.type = 'sine';
    auroraOsc2.frequency.value = 880.0; // A5
    const auroraOsc3 = ctx.createOscillator();
    auroraOsc3.type = 'sine';
    auroraOsc3.frequency.value = 1174.66; // D6 shimmer
    const auroraOsc2Mix = ctx.createGain();
    auroraOsc2Mix.gain.value = 0.55;
    const auroraOsc3Mix = ctx.createGain();
    auroraOsc3Mix.gain.value = 0.30;
    const auroraPadFilter = ctx.createBiquadFilter();
    auroraPadFilter.type = 'bandpass';
    auroraPadFilter.frequency.value = 1180;
    auroraPadFilter.Q.value = 1.6;
    const auroraPadMix = ctx.createGain();
    auroraPadMix.gain.value = 0.32;
    const auroraWindSrc = this.createLoopSource(ctx, whiteBuf, 2.57);
    const auroraWindFilter = ctx.createBiquadFilter();
    auroraWindFilter.type = 'bandpass';
    auroraWindFilter.frequency.value = 1650;
    auroraWindFilter.Q.value = 2.4;
    const auroraWindMix = ctx.createGain();
    auroraWindMix.gain.value = 0.48;
    const auroraPanner = this.createPanner(ctx, 0);
    const auroraGain = ctx.createGain();
    auroraGain.gain.value = 0.0001;
    auroraOsc1.connect(auroraPadFilter);
    auroraOsc2.connect(auroraOsc2Mix);
    auroraOsc2Mix.connect(auroraPadFilter);
    auroraOsc3.connect(auroraOsc3Mix);
    auroraOsc3Mix.connect(auroraPadFilter);
    auroraPadFilter.connect(auroraPadMix);
    auroraPadMix.connect(auroraGain);
    auroraWindSrc.connect(auroraWindFilter);
    auroraWindFilter.connect(auroraWindMix);
    auroraWindMix.connect(auroraGain);
    this.connectWithPan(auroraGain, auroraPanner, worldAmbienceBus);
    auroraOsc1.start();
    auroraOsc2.start();
    auroraOsc3.start();

    this.wakeFilterL = wakeFilterL;
    this.wakeFilterR = wakeFilterR;
    this.wakePannerL = wakePannerL;
    this.wakePannerR = wakePannerR;
    this.wakeGain = wakeGain;
    this.buffetFilter = buffetFilter;
    this.buffetGain = buffetGain;
    this.venturiFilter = venturiFilter;
    this.ridgeHowlFilterL = ridgeHowlFilterL;
    this.ridgeHowlFilterR = ridgeHowlFilterR;
    this.ridgeHowlPannerL = ridgeHowlPannerL;
    this.ridgeHowlPannerR = ridgeHowlPannerR;
    this.ridgeHowlOsc = ridgeHowlOsc;
    this.ridgeHowlToneGain = ridgeHowlToneGain;
    this.venturiGain = venturiGain;
    this.calderaSubFilter = calderaSubFilter;
    this.calderaBoilFilter = calderaBoilFilter;
    this.calderaSubOsc = calderaSubOsc;
    this.calderaPanner = calderaPanner;
    this.calderaGain = calderaGain;
    this.flapRushFilter = flapRushFilter;
    this.flapRushGain = flapRushGain;
    this.groundEffectOsc = groundEffectOsc;
    this.groundEffectFilter = groundEffectFilter;
    this.groundEffectGain = groundEffectGain;
    this.gStressNoiseFilter = gStressNoiseFilter;
    this.gStressToneFilter = gStressToneFilter;
    this.gStressOsc1 = gStressOsc1;
    this.gStressOsc2 = gStressOsc2;
    this.gStressGain = gStressGain;
    this.waveriderOsc1 = waveriderOsc1;
    this.waveriderOsc2 = waveriderOsc2;
    this.waveriderFilter = waveriderFilter;
    this.waveriderNoiseFilter = waveriderNoiseFilter;
    this.waveriderGain = waveriderGain;
    this.agsmStrainFilter = agsmStrainFilter;
    this.agsmStrainOsc = agsmStrainOsc;
    this.agsmStrainGain = agsmStrainGain;
    this.reentryRoarFilter = reentryRoarFilter;
    this.reentryCrackleFilter = reentryCrackleFilter;
    this.reentryGain = reentryGain;
    this.volcanicSubFilter = volcanicSubFilter;
    this.volcanicMidFilter = volcanicMidFilter;
    this.volcanicGain = volcanicGain;
    this.auroraOsc1 = auroraOsc1;
    this.auroraOsc2 = auroraOsc2;
    this.auroraOsc3 = auroraOsc3;
    this.auroraPadFilter = auroraPadFilter;
    this.auroraWindFilter = auroraWindFilter;
    this.auroraPanner = auroraPanner;
    this.auroraGain = auroraGain;
    this.o2BreathFilter = o2BreathFilter;
    this.o2BreathGain = o2BreathGain;
    this.gSuitFilter = gSuitFilter;
    this.gSuitGain = gSuitGain;
    this.stallShakerOsc = stallShakerOsc;
    this.stallShakerGain = stallShakerGain;
    this.windFilter = windFilter;
    this.windSheenFilterL = windSheenFilterL;
    this.windSheenFilterR = windSheenFilterR;
    this.windSheenPannerL = windSheenPannerL;
    this.windSheenPannerR = windSheenPannerR;
    this.windGain = windGain;
    this.turbineOsc1 = turbineOsc1;
    this.turbineOsc2 = turbineOsc2;
    this.turbineHarmMix = turbineHarmMix;
    this.turbineFilter = turbineFilter;
    this.turbineGain = turbineGain;
    this.waterfallLowFilter = waterfallLowFilter;
    this.waterfallMidFilter = waterfallMidFilter;
    this.waterfallPanner = waterfallPanner;
    this.waterfallGain = waterfallGain;
    this.biomeTexFilter = biomeTexFilter;
    this.biomeTexPanner = biomeTexPanner;
    this.biomeTexGain = biomeTexGain;

    // Subtle 1979 cockpit 400 Hz avionics / gyro-inverter cabin floor hum (whisper-quiet authentic presence -> cabinBus!)
    const avionicsOsc = ctx.createOscillator();
    avionicsOsc.type = 'sine';
    avionicsOsc.frequency.value = 400.0;
    const avionicsSubOsc = ctx.createOscillator();
    avionicsSubOsc.type = 'triangle';
    avionicsSubOsc.frequency.value = 199.6; // subtle beating gyro-rotor undertone
    const avionicsFilter = ctx.createBiquadFilter();
    avionicsFilter.type = 'lowpass';
    avionicsFilter.frequency.value = 540;
    const avionicsGain = ctx.createGain();
    avionicsGain.gain.value = this.aircraftAudioActive ? 0.0042 : 0.0001;
    avionicsOsc.connect(avionicsFilter);
    avionicsSubOsc.connect(avionicsFilter);
    avionicsFilter.connect(avionicsGain);
    avionicsGain.connect(cabinBus);
    avionicsOsc.start();
    avionicsSubOsc.start();
    this.avionicsGain = avionicsGain;
    this.trackedSources.push(
      ridgeHowlOsc,
      calderaSubOsc,
      groundEffectOsc,
      gStressOsc1,
      gStressOsc2,
      waveriderOsc1,
      waveriderOsc2,
      agsmStrainOsc,
      auroraOsc1,
      auroraOsc2,
      auroraOsc3,
      stallShakerOsc,
      turbineOsc1,
      turbineOsc2,
      avionicsOsc,
      avionicsSubOsc
    );
    this.trackedNodes.push(
      calderaBoilMix,
      calderaOscMix,
      groundNoiseMix,
      gStressNoiseMix,
      gStressOsc2Mix,
      gStressToneMix,
      windSheenMixL,
      windSheenMixR,
      waterfallMidMix,
      stallShakerLp,
      waveriderOsc2Mix,
      waveriderNoiseMix,
      agsmOscMix,
      reentryCrackleMix,
      volcanicMidMix,
      auroraOsc2Mix,
      auroraOsc3Mix,
      auroraPadMix,
      auroraWindMix,
      avionicsFilter
    );

    // Amphibious Speeder dry bus (direct to masterGain so external speeder rides bypass cockpit cabinConvolver)
    const speederBus = ctx.createGain();
    speederBus.gain.value = 1.0;
    speederBus.connect(master);
    this.speederBus = speederBus;
    this.speederPersistentNodes.push(speederBus);

    // Hoverboard Coandă mag-lev harmonic hum (sine + triangle fifth -> lowpass -> gain)
    const hbHumOsc1 = ctx.createOscillator();
    hbHumOsc1.type = 'sine';
    hbHumOsc1.frequency.value = 96;
    const hbHumOsc2 = ctx.createOscillator();
    hbHumOsc2.type = 'triangle';
    hbHumOsc2.frequency.value = 144;
    const hbHumOsc2Mix = ctx.createGain();
    hbHumOsc2Mix.gain.value = 0.34;
    const hbHumFilter = ctx.createBiquadFilter();
    hbHumFilter.type = 'lowpass';
    hbHumFilter.frequency.value = 420;
    hbHumFilter.Q.value = 2.4;
    const hbHumGain = ctx.createGain();
    hbHumGain.gain.value = 0.0001;
    hbHumOsc1.connect(hbHumFilter);
    hbHumOsc2.connect(hbHumOsc2Mix);
    hbHumOsc2Mix.connect(hbHumFilter);
    hbHumFilter.connect(hbHumGain);
    hbHumGain.connect(speederBus);
    hbHumOsc1.start();
    hbHumOsc2.start();

    // Hoverboard edge-carve bandpass air/ground whoosh
    const hbCarveSrc = this.createLoopSource(ctx, pinkBuf, 0.91);
    const hbCarveFilter = ctx.createBiquadFilter();
    hbCarveFilter.type = 'bandpass';
    hbCarveFilter.frequency.value = 520;
    hbCarveFilter.Q.value = 3.1;
    const hbCarveGain = ctx.createGain();
    hbCarveGain.gain.value = 0.0001;
    hbCarveSrc.connect(hbCarveFilter);
    hbCarveFilter.connect(hbCarveGain);
    hbCarveGain.connect(speederBus);

    // Windsurf sail-wind whistle (high-Q pink noise bandpass)
    const wsSailSrc = this.createLoopSource(ctx, pinkBuf, 2.37);
    const wsSailFilter = ctx.createBiquadFilter();
    wsSailFilter.type = 'bandpass';
    wsSailFilter.frequency.value = 780;
    wsSailFilter.Q.value = 4.2;
    const wsSailGain = ctx.createGain();
    wsSailGain.gain.value = 0.0001;
    wsSailSrc.connect(wsSailFilter);
    wsSailFilter.connect(wsSailGain);
    wsSailGain.connect(speederBus);

    // Windsurf hydrofoil water hiss + subtle singing foil lift harmonic
    const wsFoilSrc = this.createLoopSource(ctx, whiteBuf, 1.13);
    const wsFoilFilter = ctx.createBiquadFilter();
    wsFoilFilter.type = 'bandpass';
    wsFoilFilter.frequency.value = 2100;
    wsFoilFilter.Q.value = 1.6;
    const wsFoilOsc = ctx.createOscillator();
    wsFoilOsc.type = 'sine';
    wsFoilOsc.frequency.value = 340;
    const wsFoilOscMix = ctx.createGain();
    wsFoilOscMix.gain.value = 0.14;
    const wsFoilGain = ctx.createGain();
    wsFoilGain.gain.value = 0.0001;
    wsFoilSrc.connect(wsFoilFilter);
    wsFoilFilter.connect(wsFoilGain);
    wsFoilOsc.connect(wsFoilOscMix);
    wsFoilOscMix.connect(wsFoilGain);
    wsFoilGain.connect(speederBus);
    wsFoilOsc.start();

    this.hbHumOsc1 = hbHumOsc1;
    this.hbHumOsc2 = hbHumOsc2;
    this.hbHumFilter = hbHumFilter;
    this.hbHumGain = hbHumGain;
    this.hbCarveFilter = hbCarveFilter;
    this.hbCarveGain = hbCarveGain;
    this.wsSailFilter = wsSailFilter;
    this.wsSailGain = wsSailGain;
    this.wsFoilFilter = wsFoilFilter;
    this.wsFoilOsc = wsFoilOsc;
    this.wsFoilGain = wsFoilGain;
    this.speederPersistentSources.push(hbHumOsc1, hbHumOsc2, hbCarveSrc, wsSailSrc, wsFoilSrc, wsFoilOsc);
    this.trackedSources.push(hbHumOsc1, hbHumOsc2, wsFoilOsc);
    this.speederPersistentNodes.push(
      hbHumOsc2Mix,
      hbHumFilter,
      hbHumGain,
      hbCarveFilter,
      hbCarveGain,
      wsSailFilter,
      wsSailGain,
      wsFoilFilter,
      wsFoilOscMix,
      wsFoilGain
    );

    this.journeyman.attachContext(ctx, glocMuffleFilter, headsetBus);
    this.journeyman.setMuted(this.muted || this.paused);

    this.initialized = true;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.journeyman.setMuted(this.muted || this.paused);
    this.syncMasterGain();
  }

  public setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = Boolean(enabled);
    if (!this.musicEnabled && this.ctx && this.initialized) {
      const now = this.ctx.currentTime;
      this.safeSetTarget(this.choirGain?.gain, 0.0001, now, 0.06);
    }
  }

  public isMusicEnabled(): boolean {
    return this.musicEnabled;
  }

  public setPlayerThrottle(throttle: number): void {
    this.playerThrottle = Number.isFinite(throttle) ? clamp(throttle, 0, 1) : 0;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.journeyman.setMuted(this.muted || this.paused);
    this.syncMasterGain();
    if (!this.ctx || !this.initialized) return;
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;
    if (paused) {
      this.safeSetTarget(this.choirGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.lockGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.wakeGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.buffetGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.groundEffectGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.venturiGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.calderaGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.flapRushGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.gStressGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.waveriderGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.agsmStrainGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.reentryGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.volcanicGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.auroraGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.o2BreathGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.gSuitGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.stallShakerGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.windGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.turbineGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.waterfallGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.biomeTexGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.worldAmbienceBus?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.hbHumGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.hbCarveGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.wsSailGain?.gain, 0.0001, now, 0.04);
      this.safeSetTarget(this.wsFoilGain?.gain, 0.0001, now, 0.04);
    } else if (this.aircraftAudioActive || this.worldAmbienceActive) {
      this.safeSetTarget(this.worldAmbienceBus?.gain, 1.0, now, 0.08);
      if (!this.aircraftAudioActive && this.ctx.state === 'running') {
        this.safeSetTarget(this.glocMuffleFilter?.frequency, this.exteriorUnderwaterCutoffHz, now, 0.08);
      }
    }
  }

  private syncMasterGain(): void {
    if (this.masterGain && this.ctx) {
      const target = this.muted || this.paused ? 0 : 0.32;
      this.safeSetTarget(this.masterGain.gain, target, this.ctx.currentTime, 0.045);
    }
  }

  /**
   * Explicitly keep binaural world ambience (wind, waterfall, caldera, aurora, biome bed)
   * alive or silenced while outside the aircraft (`on_foot`, `hoverboard`, `windsurf`).
   */
  public setWorldAmbienceActive(active: boolean): void {
    this.worldAmbienceActive = Boolean(active);
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;
    if (this.worldAmbienceActive && !this.paused) {
      this.safeSetTarget(this.worldAmbienceBus?.gain, 1.0, now, 0.08);
      if (!this.aircraftAudioActive) {
        this.safeSetTarget(this.glocMuffleFilter?.frequency, this.exteriorUnderwaterCutoffHz, now, 0.08);
      }
    } else if (!this.aircraftAudioActive) {
      this.safeSetTarget(this.worldAmbienceBus?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.calderaGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.volcanicGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.auroraGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.windGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.waterfallGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.biomeTexGain?.gain, 0.0001, now, 0.06);
    }
  }

  /**
   * Silence or restore aircraft cabin + continuous headset-only loops when switching
   * between `'aircraft'` flight and external `'boarding'` / `'on_foot'` / `'hoverboard'` / `'windsurf'` modes.
   * When `keepWorldAmbience` is true (or `setWorldAmbienceActive(true)` / speeder ambience is already active),
   * binaural world ambience layers stay alive outside the aircraft!
   */
  public setAircraftAudioActive(active: boolean, keepWorldAmbience?: boolean): void {
    const prevActive = this.aircraftAudioActive;
    this.aircraftAudioActive = active;
    if (keepWorldAmbience !== undefined) {
      this.worldAmbienceActive = Boolean(keepWorldAmbience);
    } else if (active) {
      this.worldAmbienceActive = false;
    }
    if (active) {
      this.exteriorUnderwaterCutoffHz = 20000;
    }
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;

    const preserveWorld = this.worldAmbienceActive;

    if (!active) {
      if (this.aircraftAudioSilenced) {
        if (preserveWorld && !this.paused) {
          this.safeSetTarget(this.worldAmbienceBus?.gain, 1.0, now, 0.08);
          this.safeSetTarget(this.glocMuffleFilter?.frequency, this.exteriorUnderwaterCutoffHz, now, 0.08);
        }
        return;
      }
      this.aircraftAudioSilenced = true;
      this.safeSetTarget(this.cabinBus?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.o2BreathGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.gSuitGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.stallShakerGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.lockGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.avionicsGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.choirGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.wakeGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.buffetGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.groundEffectGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.venturiGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.ridgeHowlToneGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.flapRushGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.gStressGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.waveriderGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.agsmStrainGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.reentryGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.turbineGain?.gain, 0.0001, now, 0.06);
      if (preserveWorld) {
        if (!this.paused) {
          this.safeSetTarget(this.worldAmbienceBus?.gain, 1.0, now, 0.08);
        }
        this.safeSetTarget(this.glocMuffleFilter?.frequency, this.exteriorUnderwaterCutoffHz, now, 0.08);
      } else {
        this.safeSetTarget(this.worldAmbienceBus?.gain, 0.0001, now, 0.06);
        this.safeSetTarget(this.calderaGain?.gain, 0.0001, now, 0.06);
        this.safeSetTarget(this.volcanicGain?.gain, 0.0001, now, 0.06);
        this.safeSetTarget(this.auroraGain?.gain, 0.0001, now, 0.06);
        this.safeSetTarget(this.windGain?.gain, 0.0001, now, 0.06);
        this.safeSetTarget(this.waterfallGain?.gain, 0.0001, now, 0.06);
        this.safeSetTarget(this.biomeTexGain?.gain, 0.0001, now, 0.06);
      }
      return;
    }

    if (prevActive && !this.aircraftAudioSilenced) return;
    this.aircraftAudioSilenced = false;
    this.safeSetTarget(this.cabinBus?.gain, 1.0, now, 0.08);
    this.safeSetTarget(this.worldAmbienceBus?.gain, 1.0, now, 0.08);
    this.safeSetTarget(this.avionicsGain?.gain, 0.0042, now, 0.08);
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private cavernFactor = 0;

  /**
   * Set enclosed overhang / arch / cenote reverb wetness factor (0..1) used as fallback
   * when `state.cavernFactor` is omitted from `updateJourneymanAudio`.
   */
  public setCavernFactor(factor: number): void {
    this.cavernFactor = Number.isFinite(factor) ? clamp(factor, 0, 1) : 0;
  }

  /**
   * D9 Journeyman continuous spatial audio update (Runner's Flow wind, cavern reverb,
   * Max-Q creak, vacuum hum, reentry plasma roar, VHF blackout static, Harmonic Scanner pulses).
   * NOTE: `evaluateHarmonicScanner` outputs `bearingCone` in the player's facing frame (`ofs.yaw`).
   * Pass ONLY relative look yaw via `state.scannerLookYawRad` (or `state.scannerYawAlreadyApplied: true`),
   * never cumulative world `totalHeadYawRad`, to avoid double-rotating binaural scanner panning.
   */
  public updateJourneymanAudio(state: JourneymanAudioState, dt: number): void {
    const effectiveMuted = this.muted || this.paused || Boolean(state.muted);
    if (effectiveMuted !== this.journeyman.isMuted()) {
      this.journeyman.setMuted(effectiveMuted);
    }
    const cavernOverride =
      state.cavernFactor !== undefined ? state.cavernFactor : this.cavernFactor;
    this.journeyman.update(state, dt, effectiveMuted, cavernOverride);

    const rawUnderwaterDepth = state.underwaterDepthM;
    const underwaterDepthM =
      rawUnderwaterDepth !== undefined && Number.isFinite(rawUnderwaterDepth) && rawUnderwaterDepth > 0
        ? rawUnderwaterDepth
        : 0;
    this.exteriorUnderwaterCutoffHz =
      underwaterDepthM > 0.1
        ? 1600 * Math.pow(280 / 1600, clamp((underwaterDepthM - 0.1) / 4.0, 0, 1))
        : 20000;
    if (
      !this.aircraftAudioActive &&
      !this.paused &&
      this.initialized &&
      this.ctx &&
      this.ctx.state === 'running'
    ) {
      const now = this.ctx.currentTime;
      if (Number.isFinite(now)) {
        this.safeSetTarget(this.glocMuffleFilter?.frequency, this.exteriorUnderwaterCutoffHz, now, 0.08);
      }
    }
  }

  public triggerFootstep(
    surfaceKind: SurfaceMaterialKind,
    intensity = 0.8,
    wetBoot = false,
    isLeft = true
  ): void {
    this.journeyman.triggerFootstep(surfaceKind, intensity, wetBoot, isLeft);
  }

  public triggerWallRunTap(side: -1 | 1, intensity = 0.85): void {
    this.journeyman.triggerWallRunTap(side, intensity);
  }

  public triggerTraversalContact(kind: TraversalContact, speedMs: number): void {
    this.journeyman.triggerTraversalContact(kind, speedMs);
  }

  public triggerVaultSlap(intensity = 0.85): void {
    this.journeyman.triggerVaultSlap(intensity);
  }

  public triggerLandingImpact(
    vy: number,
    surfaceKind: SurfaceMaterialKind,
    rolledClean: boolean
  ): void {
    this.journeyman.triggerLandingImpact(vy, surfaceKind, rolledClean);
  }

  public triggerHydraulicGear(deploying: boolean): void {
    this.journeyman.triggerHydraulicGear(deploying);
  }

  public triggerMachBoom(intensity = 1.0): void {
    this.journeyman.triggerMachBoom(intensity);
  }

  public triggerVhfCarrierPop(intensity = 0.85): void {
    this.journeyman.triggerVhfCarrierPop(intensity);
  }

  /**
   * Continuous zero-GC 9-surface on-foot slide scrape bed modulation.
   * Forwards directly to `JourneymanAudioEngine.setSlideScrape`.
   */
  public setSlideScrape(
    active: boolean,
    surfaceKind: SurfaceMaterialKind,
    speedMs: number
  ): void {
    this.journeyman.setSlideScrape(active, surfaceKind, speedMs);
  }

  /**
   * One-shot surface-tinted slide scrape transient with automatic `onended` disposal.
   * Forwards directly to `JourneymanAudioEngine.triggerSlideScrape`.
   */
  public triggerSlideScrape(
    surfaceKind: SurfaceMaterialKind,
    speedMs: number,
    durationSec = 0.24
  ): void {
    this.journeyman.triggerSlideScrape(surfaceKind, speedMs, durationSec);
  }

  /**
   * One-shot cold-gas nitrogen RCS puff transient on the dry headset bus.
   * Forwards directly to `JourneymanAudioEngine.triggerRcsPuff`.
   */
  public triggerRcsPuff(panX = 0, intensity = 0.85): void {
    this.journeyman.triggerRcsPuff(panX, intensity);
  }

  /**
   * Modulates the persistent zero-GC binaural cold-gas RCS hiss bed.
   * Forwards directly to `JourneymanAudioEngine.setRcsJetLevel`.
   */
  public setRcsJetLevel(level: number, panX = 0): void {
    this.journeyman.setRcsJetLevel(level, panX);
  }

  /**
   * Triggers a world interactable audio cue (tidal bell harmonic chord or telemetry chime).
   * Forwards directly to `JourneymanAudioEngine.triggerInteractableCue`.
   */
  public triggerInteractableCue(kind: InteractableCueKind): void {
    this.journeyman.triggerInteractableCue(kind);
  }

  public getJourneymanAudioTelemetry(): Readonly<JourneymanAudioTelemetry> {
    return this.journeyman.getTelemetry();
  }

  /**
   * Wrap cumulative head yaw (rad, + = looking left) cleanly to [-pi, pi]
   * so 360° exterior panning rotates continuously without clamping past ±180°.
   */
  private resolveHeadYaw(
    signals: Partial<FlightAcousticsContext>,
    acousticsCtx?: FlightAcousticsContext
  ): number {
    const rawHeadYaw =
      acousticsCtx?.totalHeadYawRad ??
      acousticsCtx?.headLookYaw ??
      signals.totalHeadYawRad ??
      signals.headLookYaw ??
      0;
    if (!Number.isFinite(rawHeadYaw)) return 0;
    return Math.atan2(Math.sin(rawHeadYaw), Math.cos(rawHeadYaw));
  }

  /**
   * Update only binaural world ambience beds (wind, waterfalls, caldera rumble,
   * volcanic magma, aurora shimmer, biome bed) rotated by `safeHeadYaw`.
   * Safe to call in `on_foot`, `hoverboard`, and `windsurf` modes while cabin audio is muted.
   *
   * Reference-frame contract (prevents 2× yaw double-rotation):
   * `volcanoPan`/`volcanoForward` and `waterfallPan`/`waterfallForward` MUST match `totalHeadYawRad`:
   * - Either pass facing-basis `(dot(d, right), dot(d, forward))` with `totalHeadYawRad = 0` & `headLookYaw = 0`,
   * - OR pass world-basis `(dx/dist, -dz/dist)` with `totalHeadYawRad = yawRad` (recommended so aurora/wind/biome also rotate).
   */
  public updateWorldAmbience(
    signals: SimSignals & Partial<FlightAcousticsContext>,
    acousticsCtx?: FlightAcousticsContext
  ): void {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;
    const craft = acousticsCtx?.craft;
    const safeSpeed = Number.isFinite(signals.playerAirspeed) ? signals.playerAirspeed : 0;
    const safeTime = Number.isFinite(signals.simTime) ? signals.simTime : 0;
    const safeHeadYaw = this.resolveHeadYaw(signals, acousticsCtx);
    const rhoSample = craft?.flowSample?.density;
    const validRho = typeof rhoSample === 'number' && Number.isFinite(rhoSample);
    const hasStaleRho = validRho && rhoSample <= 0.02;
    const rawKarman = craft?.flight?.karmanAltitudeM;
    const karmanAlt =
      typeof rawKarman === 'number' && Number.isFinite(rawKarman) && rawKarman > 200
        ? rawKarman
        : 1200;
    const extAlt = Number.isFinite(signals.playerAgl)
      ? Math.max(0, signals.playerAgl!)
      : Number.isFinite(craft?.pos?.y)
        ? Math.max(0, craft!.pos.y)
        : 0;
    const exteriorHasAir = this.worldAmbienceActive && extAlt < karmanAlt * 0.75;
    const inVacuum =
      Boolean((signals as { inVacuum?: boolean }).inVacuum) ||
      (!exteriorHasAir && hasStaleRho);
    const ambientAir = !inVacuum;
    const densityRatio = !ambientAir
      ? 0
      : !craft || !validRho || (this.worldAmbienceActive && hasStaleRho)
        ? 1
        : clamp(rhoSample / 1.225, 0, 1.3);
    if (!this.paused) {
      this.safeSetTarget(this.worldAmbienceBus?.gain, 1.0, now, 0.08);
      if (!this.aircraftAudioActive) {
        this.safeSetTarget(this.glocMuffleFilter?.frequency, this.exteriorUnderwaterCutoffHz, now, 0.08);
      }
    }
    this.updateWorldAmbienceLayers(
      signals,
      acousticsCtx,
      now,
      safeTime,
      safeHeadYaw,
      ambientAir,
      false,
      densityRatio,
      craft,
      safeSpeed,
      0,
      0,
      0,
      true
    );
  }

  private updateWorldAmbienceLayers(
    signals: SimSignals & Partial<FlightAcousticsContext>,
    acousticsCtx: FlightAcousticsContext | undefined,
    now: number,
    safeTime: number,
    safeHeadYaw: number,
    panelAir: boolean,
    panelWet: boolean,
    densityRatio: number,
    craft: AircraftState | undefined,
    safeSpeed: number,
    safeAlpha: number,
    safeBeta: number,
    safeMaxQ: number,
    exteriorMode: boolean
  ): void {
    // Deep Sub-Bass Geothermal Caldera Rumble (volcano_vent proximity / strong geothermal updraft -> worldAmbienceBus)
    const rawVolcanoProx = acousticsCtx?.volcanoProximity ?? signals.volcanoProximity ?? 0;
    const safeVolcanoProx = Number.isFinite(rawVolcanoProx) ? clamp(rawVolcanoProx, 0, 1) : 0;
    const rawThermalUp = acousticsCtx?.thermalUpdraft ?? signals.thermalUpdraft ?? 0;
    const safeThermalNorm = Number.isFinite(rawThermalUp) ? clamp(Math.max(0, rawThermalUp - 1.2) / 14, 0, 0.78) : 0;
    const geothermalAmt = clamp(Math.max(safeVolcanoProx, safeThermalNorm), 0, 1);
    const rawVolcanoPan = acousticsCtx?.volcanoPan ?? signals.volcanoPan ?? 0;
    const safeVolcanoBodyPan = Number.isFinite(rawVolcanoPan) ? clamp(rawVolcanoPan, -1, 1) : 0;
    const rawVolcanoFwd = acousticsCtx?.volcanoForward;
    const safeVolcanoPan =
      typeof rawVolcanoFwd === 'number' && Number.isFinite(rawVolcanoFwd)
        ? rotateBinauralPan(safeVolcanoBodyPan, rawVolcanoFwd, safeHeadYaw, 0.9)
        : rotateScalarPanByHeadYaw(safeVolcanoBodyPan, safeHeadYaw, 1, 0.9);

    if (this.calderaGain && this.calderaSubFilter && this.calderaBoilFilter && this.calderaSubOsc) {
      if (panelAir && geothermalAmt > 0.015 && !this.muted && !this.paused) {
        const magmaPulse = 0.78 + 0.22 * Math.sin(safeTime * 2.9 + Math.sin(safeTime * 1.1));
        const calderaVol = clamp(Math.pow(geothermalAmt, 1.12) * magmaPulse * 0.24, 0.0001, 0.25);
        const subCutoff = 54 + geothermalAmt * 62 + Math.sin(safeTime * 2.2) * 9;
        const boilFreq = 135 + geothermalAmt * 115 + Math.cos(safeTime * 3.7) * 22;
        const droneFreq = 39.5 + geothermalAmt * 11.5 + Math.sin(safeTime * 1.7) * 2.2;
        this.safeSetTarget(this.calderaGain.gain, calderaVol, now, 0.07);
        this.safeSetTarget(this.calderaSubFilter.frequency, subCutoff, now, 0.06);
        this.safeSetTarget(this.calderaBoilFilter.frequency, boilFreq, now, 0.06);
        this.safeSetTarget(this.calderaSubOsc.frequency, droneFreq, now, 0.06);
        this.safeSetTarget(this.calderaPanner?.pan, safeVolcanoPan, now, 0.08);
      } else {
        this.safeSetTarget(this.calderaGain.gain, 0.0001, now, 0.09);
      }
    }

    // World-Specific Volcanic Magma Rumble + Sparse Cinder Crackle (worldAmbienceBus, independent of musicEnabled!)
    const rawVolcanic = craft?.aero.worldVolcanicFactor ?? acousticsCtx?.worldVolcanicFactor ?? 0;
    const safeVolcanic = Number.isFinite(rawVolcanic) ? clamp(rawVolcanic, 0, 1) : 0;
    if (this.volcanicGain && this.volcanicSubFilter && this.volcanicMidFilter) {
      if (safeVolcanic > 0.02 && (panelAir || panelWet) && !this.muted && !this.paused) {
        const rumbleWave = 0.8 + 0.2 * Math.sin(safeTime * 1.4 + Math.cos(safeTime * 0.57));
        const volVol = clamp(safeVolcanic * rumbleWave * 0.095, 0.0001, 0.11);
        this.safeSetTarget(this.volcanicGain.gain, volVol, now, 0.12);
        this.safeSetTarget(this.volcanicSubFilter.frequency, 52 + safeVolcanic * 38 + Math.sin(safeTime * 1.9) * 6, now, 0.1);
        this.safeSetTarget(this.volcanicMidFilter.frequency, 150 + safeVolcanic * 95 + Math.cos(safeTime * 2.6) * 18, now, 0.1);
        if (safeVolcanic > 0.18 && now - this.lastCinderCrackleTime >= 0.22) {
          if (Math.random() < clamp(safeVolcanic * 0.22, 0.04, 0.24)) {
            this.lastCinderCrackleTime = now;
            this.triggerVolcanicCinderCrackle(now, safeVolcanic);
          }
        }
      } else {
        this.safeSetTarget(this.volcanicGain.gain, 0.0001, now, 0.14);
      }
    }

    // World-Specific Aurora Ethereal Harmonic Pad + Polar Fjord Wind (worldAmbienceBus, head-tracked & independent of musicEnabled!)
    const rawAurora = craft?.aero.worldAuroraFactor ?? acousticsCtx?.worldAuroraFactor ?? 0;
    const safeAurora = Number.isFinite(rawAurora) ? clamp(rawAurora, 0, 1) : 0;
    if (
      this.auroraGain &&
      this.auroraOsc1 &&
      this.auroraOsc2 &&
      this.auroraOsc3 &&
      this.auroraPadFilter &&
      this.auroraWindFilter
    ) {
      if (safeAurora > 0.02 && (panelAir || panelWet) && !this.muted && !this.paused) {
        const breathWave = 0.72 + 0.28 * Math.sin(safeTime * 0.55);
        const auroraVol = clamp(safeAurora * breathWave * 0.048, 0.0001, 0.056);
        this.safeSetTarget(this.auroraGain.gain, auroraVol, now, 0.16);
        this.safeSetTarget(this.auroraOsc1.frequency, 587.33 + Math.sin(safeTime * 0.42) * 2.2, now, 0.18);
        this.safeSetTarget(this.auroraOsc2.frequency, 880.0 + Math.cos(safeTime * 0.37) * 3.1, now, 0.18);
        this.safeSetTarget(this.auroraOsc3.frequency, 1174.66 + Math.sin(safeTime * 0.61) * 4.5, now, 0.18);
        this.safeSetTarget(this.auroraPadFilter.frequency, 1020 + safeAurora * 520 + Math.sin(safeTime * 0.33) * 180, now, 0.16);
        this.safeSetTarget(this.auroraWindFilter.frequency, 1480 + safeAurora * 640 + Math.cos(safeTime * 0.9) * 210, now, 0.14);
        const auroraPan = rotateBinauralPan(Math.sin(safeTime * 0.25) * 0.3, 0.5, safeHeadYaw, 0.72);
        this.safeSetTarget(this.auroraPanner?.pan, auroraPan, now, 0.12);
      } else {
        this.safeSetTarget(this.auroraGain.gain, 0.0001, now, 0.18);
      }
    }

    // Dynamic-Pressure Slipstream / Exterior Ambient Wind + Stereo Sheen (pink noise -> worldAmbienceBus)
    if (this.windGain && this.windFilter && this.windSheenFilterL && this.windSheenFilterR) {
      const qNorm = exteriorMode
        ? clamp(safeSpeed / 36, 0, 0.45)
        : clamp(densityRatio * (safeSpeed * safeSpeed) / (114 * 114), 0, 1.25);
      const qClamped = clamp(qNorm, 0, 1);
      const windCutoff = exteriorMode
        ? 240 + qClamped * 680 + Math.sin(safeTime * 0.7) * 32
        : 180 + qClamped * 1220 + safeMaxQ * 420;
      const sheenBase = exteriorMode
        ? 680 + qClamped * 620
        : 760 + qClamped * 1840 + safeMaxQ * 520;
      const sheenDrift = Math.sin(safeTime * 1.45) * 68;
      const aoaBoost = exteriorMode ? 0 : clamp(Math.abs(safeAlpha) * 0.028, 0, 0.03);
      const windVol = exteriorMode
        ? clamp(0.018 + qClamped * 0.048 + Math.sin(safeTime * 0.52) * 0.004, 0.008, 0.08)
        : clamp(0.014 + Math.pow(qClamped, 1.15) * 0.145 + aoaBoost + safeMaxQ * 0.055, 0.008, 0.22);

      this.safeSetTarget(this.windFilter.frequency, windCutoff, now, 0.055);
      this.safeSetTarget(this.windSheenFilterL.frequency, sheenBase * 0.93 + sheenDrift, now, 0.06);
      this.safeSetTarget(this.windSheenFilterR.frequency, sheenBase * 1.07 - sheenDrift, now, 0.06);
      const windTarget =
        this.muted || this.paused
          ? 0.0001
          : panelAir
          ? windVol * Math.min(1, densityRatio * 3)
          : panelWet
          ? windVol * 0.42
          : 0.0001;
      this.safeSetTarget(this.windGain.gain, windTarget, now, 0.055);

      const betaBias = exteriorMode ? 0 : clamp(safeBeta * 0.75, -0.22, 0.22);
      const gentleSpread = Math.sin(safeTime * 0.85) * 0.08;
      const windPanL = rotateScalarPanByHeadYaw(clamp(-0.62 + betaBias + gentleSpread, -0.9, -0.22), safeHeadYaw, 1, 0.92);
      const windPanR = rotateScalarPanByHeadYaw(clamp(0.62 + betaBias - gentleSpread, 0.22, 0.9), safeHeadYaw, 1, 0.92);
      this.safeSetTarget(this.windSheenPannerL?.pan, windPanL, now, 0.06);
      this.safeSetTarget(this.windSheenPannerR?.pan, windPanR, now, 0.06);
    }

    // True Stereo Spatialized Thundering Waterfall Rush (tracks paired signals.waterfallPan/Forward + pilot head yaw!)
    const safeWaterfall = Number.isFinite(signals.waterfallProximity)
      ? clamp(signals.waterfallProximity!, 0, 1)
      : 0;
    const safeWaterfallPan = Number.isFinite(signals.waterfallPan) ? clamp(signals.waterfallPan!, -1, 1) : 0;
    const rawWfFwd = acousticsCtx?.waterfallForward ?? signals.waterfallForward;
    const trackedWfPan =
      typeof rawWfFwd === 'number' && Number.isFinite(rawWfFwd)
        ? rotateBinauralPan(safeWaterfallPan, rawWfFwd, safeHeadYaw, 0.9)
        : rotateScalarPanByHeadYaw(safeWaterfallPan, safeHeadYaw, 1, 0.9);
    if (this.waterfallGain && this.waterfallLowFilter && this.waterfallMidFilter) {
      const wfGain =
        panelAir && safeWaterfall > 0.015 && !this.muted && !this.paused
          ? clamp(Math.pow(safeWaterfall, 1.1) * 0.25, 0.0001, 0.26)
          : 0.0001;
      const wfLowFreq = 135 + safeWaterfall * 155;
      const wfMidFreq = 340 + safeWaterfall * 380 + Math.sin(safeTime * 4.6) * 30;
      this.safeSetTarget(this.waterfallGain.gain, wfGain, now, 0.065);
      this.safeSetTarget(this.waterfallLowFilter.frequency, wfLowFreq, now, 0.06);
      this.safeSetTarget(this.waterfallMidFilter.frequency, wfMidFreq, now, 0.06);
      this.safeSetTarget(this.waterfallPanner?.pan, trackedWfPan, now, 0.055);
    }

    // Ocean Surf Shimmer (overWater && agl < 65) / Desert Canyon Sand Hiss (dustOnGlass > 0.25)
    const safeAgl = Number.isFinite(signals.playerAgl) ? Math.max(0, signals.playerAgl!) : exteriorMode ? 2 : 120;
    const isOverWater = Boolean(signals.overWater);
    const safeDust = Number.isFinite(signals.dustOnGlass) ? clamp(signals.dustOnGlass!, 0, 1) : 0;
    if (this.biomeTexGain && this.biomeTexFilter) {
      let texGain = 0.0001;
      let texFreq = 380;
      let texQ = 1.9;
      if (panelAir && !this.muted && !this.paused) {
        if (isOverWater && safeAgl < 65) {
          const surfProx = 1 - clamp(safeAgl / 65, 0, 1);
          const swellMod = 0.65 + 0.35 * Math.sin(safeTime * 1.65);
          texGain = clamp(surfProx * swellMod * 0.115, 0.0001, 0.13);
          texFreq = 210 + surfProx * 290 + Math.sin(safeTime * 1.65) * 45;
          texQ = 1.5;
        } else if (safeDust > 0.25) {
          const dustAmt = clamp((safeDust - 0.25) / 0.75, 0, 1);
          texGain = clamp(dustAmt * 0.095, 0.0001, 0.11);
          texFreq = 1750 + dustAmt * 950 + Math.sin(safeTime * 6.4) * 180;
          texQ = 3.2;
        }
      }
      this.safeSetTarget(this.biomeTexGain.gain, texGain, now, 0.07);
      this.safeSetTarget(this.biomeTexFilter.frequency, texFreq, now, 0.06);
      this.safeSetTarget(this.biomeTexFilter.Q, texQ, now, 0.06);
      const biomePan = rotateScalarPanByHeadYaw(Math.sin(safeTime * 0.62) * 0.26, safeHeadYaw, 1, 0.88);
      this.safeSetTarget(this.biomeTexPanner?.pan, biomePan, now, 0.08);
    }
  }

  public update(
    signals: SimSignals & Partial<FlightAcousticsContext>,
    acousticsCtx?: FlightAcousticsContext
  ): void {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;
    if (!this.aircraftAudioActive) {
      if (this.worldAmbienceActive) {
        this.updateWorldAmbience(signals, acousticsCtx);
      }
      return;
    }

    // 1. Continuous physics-coupled timbre layers (strictly finite-guarded!)
    const safeSpeed = Number.isFinite(signals.playerAirspeed) ? signals.playerAirspeed : 70;
    const safeAlpha = Number.isFinite(signals.playerAlpha) ? signals.playerAlpha : 0;
    const safeBeta = Number.isFinite(signals.playerBeta) ? signals.playerBeta : 0;
    const craft = acousticsCtx?.craft;
    const panel = instruments(signals, craft);
    const stallAlarm = panel.hazard === 'STALL';
    const resonance = craft ? CRAFT_SPECS[craft.tier].audioResonance : 1;
    const safeInWake = Number.isFinite(signals.playerInWake) ? signals.playerInWake : 0;
    const safeBuffet = panel.air && Number.isFinite(signals.playerBuffet) ? signals.playerBuffet : 0;
    const safeTime = Number.isFinite(signals.simTime) ? signals.simTime : 0;
    const safeWaterfallPan = Number.isFinite(signals.waterfallPan) ? clamp(signals.waterfallPan!, -1, 1) : 0;

    if (this.bassFilter) {
      const cutoff = 240 + clamp(safeSpeed / 135, 0, 1) * 2150;
      const targetFreq = stallAlarm ? 190 : cutoff;
      this.safeSetTarget(this.bassFilter.frequency, targetFreq, now, 0.06);
    }

    if (this.choirGain) {
      const targetChoir = !this.musicEnabled
        ? 0.0001
        : signals.playerFullFlow
        ? 0.24
        : signals.playerFlowScore > 0.72
        ? 0.07
        : 0.0001;
      this.safeSetTarget(this.choirGain.gain, targetChoir, now, 0.22);
    }

    if (this.lockGain && this.lockOsc) {
      const targetLock = signals.playerResonanceLocking ? 0.14 : 0.0001;
      const lockFreq = 587.33 + Math.sin(safeTime * 12) * 14;
      this.safeSetTarget(this.lockGain.gain, targetLock, now, 0.05);
      this.safeSetTarget(this.lockOsc.frequency, lockFreq, now, 0.04);
    }

    // Live pilot head-look yaw (rad, + = looking left) for true head-tracked binaural exterior panning
    // (Rotates world/cabinBus sources across earcups while keeping sealed headsetBus 100% ear-locked!)
    const safeHeadYaw = this.resolveHeadYaw(signals, acousticsCtx);

    // Dynamic stereo Lamb-Oseen wake vortex phaser swoosh (cabinBus, head-tracked)
    if (this.wakeGain && this.wakeFilterL && this.wakeFilterR) {
      const wakeAmt = clamp(safeInWake, 0, 1);
      const wakeTarget = panel.air ? wakeAmt * 0.22 + safeBuffet * 0.045 : 0.0001;
      this.safeSetTarget(this.wakeGain.gain, wakeTarget, now, 0.05);

      const phaserL = 410 + (Math.sin(safeTime * 5.2) * 0.5 + 0.5) * 1580;
      const phaserR = 450 + (Math.sin(safeTime * 5.2 + 1.18) * 0.5 + 0.5) * 1680;
      this.safeSetTarget(this.wakeFilterL.frequency, phaserL, now, 0.04);
      this.safeSetTarget(this.wakeFilterR.frequency, phaserR, now, 0.04);

      const swirl = Math.sin(safeTime * 2.35) * 0.18;
      const wakePanL = rotateScalarPanByHeadYaw(clamp(-0.68 + swirl, -0.92, -0.25), safeHeadYaw, 1, 0.92);
      const wakePanR = rotateScalarPanByHeadYaw(clamp(0.68 - swirl, 0.25, 0.92), safeHeadYaw, 1, 0.92);
      this.safeSetTarget(this.wakePannerL?.pan, wakePanL, now, 0.06);
      this.safeSetTarget(this.wakePannerR?.pan, wakePanR, now, 0.06);
    }

    if (this.buffetGain && this.buffetFilter) {
      const bufAmt = clamp(safeBuffet, 0, 1);
      const bufTarget = bufAmt * 0.26;
      const bufFreq = 85 + bufAmt * 110;
      this.safeSetTarget(this.buffetGain.gain, bufTarget, now, 0.045);
      this.safeSetTarget(this.buffetFilter.frequency, bufFreq, now, 0.05);
    }

    const safeGroundEffect = panel.air && Number.isFinite(signals.playerGroundEffect)
      ? clamp(signals.playerGroundEffect!, 0, 1)
      : 0;
    if (this.groundEffectGain && this.groundEffectFilter && this.groundEffectOsc) {
      const geGain = safeGroundEffect > 0.02 ? safeGroundEffect * 0.21 : 0.0001;
      const geCutoff = 95 + safeGroundEffect * 40;
      const gePitch = 73.42 + Math.sin(safeTime * 3.2) * 0.45;
      this.safeSetTarget(this.groundEffectGain.gain, geGain, now, 0.06);
      this.safeSetTarget(this.groundEffectFilter.frequency, geCutoff, now, 0.06);
      this.safeSetTarget(this.groundEffectOsc.frequency, gePitch, now, 0.06);
    }

    // Eerie Howling Alpine Ridge & Canyon Venturi Shear Wind (cabinBus)
    const rawVenturi = acousticsCtx?.venturiBoost ?? signals.venturiBoost ?? signals.playerVenturiBoost ?? 0;
    const safeVenturi = Number.isFinite(rawVenturi) ? clamp(rawVenturi, 0, 1) : 0;
    const rawRidgeLift = acousticsCtx?.ridgeLift ?? signals.ridgeLift ?? signals.playerRidgeLift ?? 0;
    const safeRidgeLift = Number.isFinite(rawRidgeLift) ? Math.max(0, rawRidgeLift) : 0;
    const ridgeNorm = clamp(safeRidgeLift / 11.5, 0, 1);
    const shearHowlAmt = clamp(Math.max(safeVenturi, ridgeNorm * 0.96), 0, 1);

    if (
      this.venturiGain &&
      this.venturiFilter &&
      this.ridgeHowlFilterL &&
      this.ridgeHowlFilterR &&
      this.ridgeHowlOsc &&
      this.ridgeHowlToneGain
    ) {
      const vGain =
        panel.air && shearHowlAmt > 0.025
          ? clamp(Math.pow(shearHowlAmt, 1.08) * 0.175, 0.0001, 0.19)
          : 0.0001;
      const vFreq = 920 + safeVenturi * 860 + ridgeNorm * 380 + Math.sin(safeTime * 3.8) * 140;
      const howlFreqL = 560 + shearHowlAmt * 620 + Math.sin(safeTime * 2.15) * 95;
      const howlFreqR = 680 + shearHowlAmt * 740 + Math.cos(safeTime * 2.45 + 0.9) * 110;
      const howlQ = 5.4 + ridgeNorm * 3.2;
      const whistleFreq = 440 + shearHowlAmt * 290 + Math.sin(safeTime * 1.8) * 28;
      const whistleVol = panel.air
        ? ridgeNorm > 0.08
          ? clamp(ridgeNorm * 0.095, 0.01, 0.1)
          : 0.015
        : 0.0001;

      this.safeSetTarget(this.venturiGain.gain, vGain, now, 0.055);
      this.safeSetTarget(this.venturiFilter.frequency, vFreq, now, 0.05);
      this.safeSetTarget(this.ridgeHowlFilterL.frequency, howlFreqL, now, 0.05);
      this.safeSetTarget(this.ridgeHowlFilterR.frequency, howlFreqR, now, 0.05);
      this.safeSetTarget(this.ridgeHowlFilterL.Q, howlQ, now, 0.06);
      this.safeSetTarget(this.ridgeHowlFilterR.Q, howlQ, now, 0.06);
      this.safeSetTarget(this.ridgeHowlOsc.frequency, whistleFreq, now, 0.06);
      this.safeSetTarget(this.ridgeHowlToneGain.gain, whistleVol, now, 0.06);

      const gustPan = Math.sin(safeTime * 1.35) * 0.22;
      const howlPanL = rotateScalarPanByHeadYaw(clamp(-0.72 + gustPan, -0.92, -0.25), safeHeadYaw, 1, 0.92);
      const howlPanR = rotateScalarPanByHeadYaw(clamp(0.72 - gustPan, 0.25, 0.92), safeHeadYaw, 1, 0.92);
      this.safeSetTarget(this.ridgeHowlPannerL?.pan, howlPanL, now, 0.06);
      this.safeSetTarget(this.ridgeHowlPannerR?.pan, howlPanR, now, 0.06);
    }

    // (Geothermal caldera rumble is updated in updateWorldAmbienceLayers() on worldAmbienceBus.)

    // Hydraulic / Pneumatic Flap & Airbrake Deployment Whoosh + Latch Thump + Deployed Drag Rush (cabinBus)
    const rawFlap = acousticsCtx?.flapDeployment ?? craft?.controls.signature ?? signals.flapDeployment ?? 0;
    const safeFlap = Number.isFinite(rawFlap) ? clamp(rawFlap, 0, 1) : 0;
    const saucer = craft?.tier === 'velvet_saucer';
    const prism = craft?.tier === 'stardust';
    const yaw = craft && Number.isFinite(craft.controls.yaw) ? clamp(craft.controls.yaw, -1, 1) : 0;
    // Space operates the jet manifold in orbit. In atmosphere it works
    // three different controls. Follow gimbal travel and field excitation,
    // preserving the instantaneous mechanical paddle on the Sol-Drifter.
    const jet = jetValve(craft);
    const actuated = !jet && (panel.air || (panel.wet && !prism));
    const flapDeployedNow = actuated && (prism ? safeFlap > 0.72 : saucer ? safeFlap > 0.14 :
      acousticsCtx?.flapKeyHeld ?? (safeFlap > 0.14));
    if (flapDeployedNow !== this.prevFlapDeployed) {
      this.prevFlapDeployed = flapDeployedNow;
      if (actuated && !this.paused && !this.muted && !panel.hazard && !panel.recovering &&
          now - this.lastFlapActuationTime >= 0.09) {
        this.lastFlapActuationTime = now;
        if (saucer || prism) this.triggerRimMotion(now, flapDeployedNow, prism, yaw, safeHeadYaw);
        else this.triggerFlapAirbrakeActuation(now, flapDeployedNow, safeSpeed);
      }
    }
    if (this.flapRushGain && this.flapRushFilter) {
      const rhoSample = craft?.flowSample?.density;
      const hasAir =
        panel.air && (typeof rhoSample !== 'number' || !Number.isFinite(rhoSample) || rhoSample > 0.02);
      // The noise in orbit comes through the cabin plumbing. Bias it
      // toward the firing side (opposite lateral acceleration). Feed
      // the actual metered pressure back on every counterpulse.
      const pan = jet ? rotateBinauralPan(-jet.x * 0.72, -jet.z, safeHeadYaw, 0.8) : 0;
      this.safeSetTarget(this.valvePan?.pan, pan, now, 0.02);
      if (jet) {
        const flow = Math.hypot(jet.x, jet.y, jet.z);
        const pressure = Math.min(0.124, flow * 0.088);
        const timbre = (780 - jet.z * 210 + jet.y * 145 + Math.abs(jet.x) * 330) * resonance;
        this.safeSetTarget(this.flapRushGain.gain, Math.max(0.0001, pressure), now, 0.014);
        this.safeSetTarget(this.flapRushFilter.frequency, timbre, now, 0.014);
      } else if (actuated && (hasAir || panel.wet) && safeFlap > 0.03) {
        const qFactor = clamp(safeSpeed / 88, 0.35, 1.45);
        const rushVol = clamp(safeFlap * qFactor * (saucer ? 0.092 : prism ? 0.05 : 0.125), 0.0001, 0.16);
        const rushFreq = saucer ? 690 + safeFlap * 470 + Math.abs(yaw) * 580
          : prism ? 240 + safeFlap * 330 : 340 + safeFlap * 310 + qFactor * 220;
        this.safeSetTarget(this.flapRushGain.gain, rushVol, now, 0.05);
        this.safeSetTarget(this.flapRushFilter.frequency, rushFreq, now, 0.05);
      } else {
        this.safeSetTarget(this.flapRushGain.gain, 0.0001, now, 0.06);
      }
    }

    // 1A. High-G Airframe Structural Creak & Stress Groan (|playerGLoad| > 3.2 -> cabinBus)
    const excessG = Math.max(0, Math.abs(panel.hull) - 3.2);
    const gStressNorm = clamp(excessG / 3.3, 0, 1);
    if (
      this.gStressGain &&
      this.gStressNoiseFilter &&
      this.gStressToneFilter &&
      this.gStressOsc1 &&
      this.gStressOsc2
    ) {
      const groanGain = gStressNorm > 0.01 ? clamp(Math.pow(gStressNorm, 1.15) * 0.125, 0.0001, 0.13) : 0.0001;
      const noiseFreq = 128 + gStressNorm * 92 + Math.sin(safeTime * 7.4) * 14;
      const toneCutoff = 195 + gStressNorm * 145;
      const osc1Freq = 78 + gStressNorm * 34 + Math.sin(safeTime * 4.3) * 2.5;
      const osc2Freq = 122 + gStressNorm * 56 + Math.cos(safeTime * 5.1) * 3.5;

      this.safeSetTarget(this.gStressGain.gain, groanGain, now, 0.075);
      this.safeSetTarget(this.gStressNoiseFilter.frequency, noiseFreq, now, 0.06);
      this.safeSetTarget(this.gStressToneFilter.frequency, toneCutoff, now, 0.06);
      this.safeSetTarget(this.gStressOsc1.frequency, osc1Freq * resonance, now, 0.06);
      this.safeSetTarget(this.gStressOsc2.frequency, osc2Freq * resonance, now, 0.06);

      // Intermittent muffled wing-spar / canopy-frame creak ticks under sustained high G
      const minCreakGap = clamp(0.54 - gStressNorm * 0.3, 0.22, 0.56);
      if (gStressNorm > 0.07 && now - this.lastCreakTime >= minCreakGap) {
        if (Math.random() < clamp(0.28 + gStressNorm * 0.55, 0.2, 0.85)) {
          this.lastCreakTime = now;
          this.triggerAirframeCreak(now, gStressNorm);
        }
      }
    }

    // 1A-2. Pilot Helmet Pressurized Oxygen-Mask Breathing & Anti-G Suit Pneumatic Valve Hiss (100% DRY -> headsetBus!)
    const audioDt =
      this.lastUpdateAudioTime >= 0 ? clamp(now - this.lastUpdateAudioTime, 0.001, 0.08) : 0.016;
    this.lastUpdateAudioTime = now;
    const prevG = this.prevSeatG;
    const gRate = (panel.seat - prevG) / Math.max(0.008, audioDt);
    this.prevSeatG = panel.seat;
    const seatStress = clamp((Math.abs(panel.seat) - 3.2) / 3.3, 0, 1);

    const agsmActive = Boolean(craft?.aero.agsmActive);
    const rawHeartBpm = craft?.aero.pilotHeartRateBpm;
    const safeHeartBpm =
      typeof rawHeartBpm === 'number' && Number.isFinite(rawHeartBpm)
        ? clamp(rawHeartBpm, 58, 195)
        : null;

    // The valve opens on the same fixed-step breath cycle as the shoulder rise,
    // keeping immediate response under sustained seat load or AGSM straining.
    const exertionNorm = Math.max(
      panel.exertion,
      clamp(Math.max(0, Math.abs(panel.seat) - 1.6) / 4.2, 0, 1)
    );
    const inhaleFrac = agsmActive ? 0.32 : 0.44;
    const inhale = panel.cycle < inhaleFrac;
    const phaseU = inhale
      ? panel.cycle / inhaleFrac
      : (panel.cycle - inhaleFrac) / (1 - inhaleFrac);
    const breathEnvelope = Math.sin(phaseU * Math.PI);

    if (this.o2BreathGain && this.o2BreathFilter) {
      // Continuous pressurized O2 regulator inhale/exhale cadence synced to pilot physiology & AGSM straining maneuver
      const baseBreathVol = 0.0055 + exertionNorm * 0.014 + seatStress * 0.048 + (agsmActive ? 0.022 : 0);
      const o2Vol = clamp(
        baseBreathVol * Math.pow(Math.max(0, breathEnvelope), 0.78),
        0.0001,
        0.088
      );
      const o2Freq = inhale
        ? 1050 + breathEnvelope * 460 + exertionNorm * 140 + (agsmActive ? 220 : 0)
        : 540 + breathEnvelope * 190 + (agsmActive ? 140 : 0);
      const o2Q = inhale ? 2.5 : agsmActive ? 2.3 : 1.7;
      this.safeSetTarget(this.o2BreathGain.gain, o2Vol, now, 0.045);
      this.safeSetTarget(this.o2BreathFilter.frequency, o2Freq, now, 0.04);
      this.safeSetTarget(this.o2BreathFilter.Q, o2Q, now, 0.055);
    }

    // Subtle cabin-bus AGSM exertion breathing & chest-strain resonance (respects mute & musicEnabled separation)
    if (this.agsmStrainGain && this.agsmStrainFilter && this.agsmStrainOsc) {
      const strainDrive = agsmActive ? clamp(0.62 + seatStress * 0.38, 0.5, 1) : clamp(seatStress * 0.45, 0, 0.45);
      if (strainDrive > 0.04 && !this.muted && !this.paused) {
        const pulse = agsmActive
          ? inhale
            ? Math.pow(Math.max(0, breathEnvelope), 0.9) * 0.72
            : 0.42 + Math.pow(Math.max(0, breathEnvelope), 0.65) * 0.58
          : Math.pow(Math.max(0, breathEnvelope), 0.85) * 0.65;
        const strainVol = clamp(strainDrive * pulse * 0.048, 0.0001, 0.055);
        const strainFreq = inhale ? 420 + strainDrive * 240 : 260 + strainDrive * 180;
        const oscFreq = agsmActive ? 88 + seatStress * 26 + (inhale ? 8 : 0) : 78 + seatStress * 18;
        this.safeSetTarget(this.agsmStrainGain.gain, strainVol, now, 0.045);
        this.safeSetTarget(this.agsmStrainFilter.frequency, strainFreq, now, 0.05);
        this.safeSetTarget(this.agsmStrainOsc.frequency, oscFreq, now, 0.05);
      } else {
        this.safeSetTarget(this.agsmStrainGain.gain, 0.0001, now, 0.08);
      }
    }

    if (this.gSuitGain && this.gSuitFilter) {
      if (panel.seat > 3.2) {
        // Anti-G suit pneumatic trouser bladder inflation hiss spikes as G climbs and sustains softly under high-G bank
        const inflateSurge = clamp(Math.max(0, gRate) * 0.16, 0, 1);
        const suitVol = clamp(
          0.012 + seatStress * 0.036 + inflateSurge * 0.045,
          0.0001,
          0.088
        );
        const suitFreq = 2500 + seatStress * 1150 + inflateSurge * 780;
        this.safeSetTarget(this.gSuitGain.gain, suitVol, now, 0.045);
        this.safeSetTarget(this.gSuitFilter.frequency, suitFreq, now, 0.04);
      } else if (prevG > 3.2 && gRate < -1.8) {
        // Brief pneumatic dump-valve sigh as pilot unloads high G
        this.safeSetTarget(this.gSuitGain.gain, 0.022, now, 0.06);
        this.safeSetTarget(this.gSuitFilter.frequency, 1520, now, 0.06);
      } else {
        this.safeSetTarget(this.gSuitGain.gain, 0.0001, now, 0.09);
      }
    }

    // 1A-3. Ultra-High-G Physiological Cabin Muffling, Arterial Lub-Dub Heartbeat & G-LOC Wake-Up Gasp
    const safeEarMuffle =
      typeof signals.playerEarMuffle === 'number' && Number.isFinite(signals.playerEarMuffle)
        ? clamp(signals.playerEarMuffle, 0, 1)
        : 0;
    if (this.glocMuffleFilter) {
      // Exponential frequency sweep: 20000 Hz transparent -> 260 Hz deep underwater blackout muffle!
      const muffleCutoff = 20000 * Math.pow(260 / 20000, safeEarMuffle);
      const mediumCutoff = panel.wet ? 580 + 1770 * Math.exp(-panel.depth / 4) : 20000;
      this.safeSetTarget(this.glocMuffleFilter.frequency, Math.min(muffleCutoff, mediumCutoff), now, 0.08);
    }
    if (safeEarMuffle > 0.22) {
      const bpmHeart = safeHeartBpm ?? 76 + safeEarMuffle * 42;
      const beatInterval = 60 / clamp(bpmHeart, 58, 195);
      if (now - this.lastHeartbeatTime >= beatInterval) {
        this.lastHeartbeatTime = now;
        this.triggerArterialHeartbeat(now, safeEarMuffle);
      }
    } else if ((agsmActive || (safeHeartBpm !== null && safeHeartBpm >= 112)) && !this.muted && !this.paused) {
      const bpmHeart = safeHeartBpm ?? 116;
      const beatInterval = 60 / clamp(bpmHeart, 58, 195);
      if (now - this.lastCabinHeartTime >= beatInterval) {
        this.lastCabinHeartTime = now;
        const hrNorm = clamp((bpmHeart - 92) / 90, 0.15, 1);
        this.triggerCabinHeartbeatPulse(now, agsmActive ? Math.max(0.45, hrNorm) : hrNorm * 0.65);
      }
    }
    if (signals.recentGlocWakeUp && now - this.lastGlocWakeTime >= 0.45) {
      this.lastGlocWakeTime = now;
      this.triggerGlocWakeGasp(now);
    }

    // 1A-4. Chronos-X Emerald Waverider Harmonic Shimmer, Shock-Wave Compression & Hydrofoil Trim (cabinBus)
    const rawShock = craft?.aero.shockCompression ?? 0;
    const safeShock = Number.isFinite(rawShock) ? clamp(rawShock, 0, 1) : 0;
    const rawHydro = craft?.aero.hydrofoilTrim ?? 0;
    const safeHydro = Number.isFinite(rawHydro) ? clamp(rawHydro, 0, 1) : 0;
    if (
      this.waveriderGain &&
      this.waveriderOsc1 &&
      this.waveriderOsc2 &&
      this.waveriderFilter &&
      this.waveriderNoiseFilter
    ) {
      if (craft?.tier === 'chronos_dart' && !this.muted && !this.paused) {
        const machNorm = clamp((craft.aero.machNumber ?? safeSpeed / 340.3) / 1.15, 0, 1.2);
        const rawMach = Number.isFinite(craft.aero.machNumber) ? craft.aero.machNumber! : safeSpeed / 340.3;
        const shockHiss = clamp((rawMach - 0.62) / 0.42, 0, 1);
        const compAmt = clamp(safeShock, 0, 1);
        const hydroAmt = Boolean(signals.overWater ?? craft.aero.overWater) ? clamp(safeHydro, 0, 1) : 0;
        const baseShimmer = panel.air || panel.wet ? clamp(0.008 + machNorm * 0.016, 0.005, 0.026) : 0.0001;
        const activeLayer = compAmt * 0.052 + hydroAmt * 0.036 + shockHiss * 0.034;
        const wavVol = clamp(baseShimmer + activeLayer, 0.0001, 0.115);
        const baseF1 = 340 * resonance + machNorm * 95 + compAmt * 72 + hydroAmt * 44;
        const baseF2 = baseF1 * (hydroAmt > 0.15 ? 1.503 : 1.498) + Math.sin(safeTime * 6.2) * 4.5;
        const bpFreq = 720 + machNorm * 580 + compAmt * 740 + hydroAmt * 480 + shockHiss * 620;
        const noiseFreq =
          hydroAmt > 0.15
            ? 1320 + hydroAmt * 980
            : 540 + compAmt * 860 + machNorm * 320 + shockHiss * 1650;
        this.safeSetTarget(this.waveriderGain.gain, wavVol, now, 0.045);
        this.safeSetTarget(this.waveriderOsc1.frequency, baseF1, now, 0.045);
        this.safeSetTarget(this.waveriderOsc2.frequency, baseF2, now, 0.045);
        this.safeSetTarget(this.waveriderFilter.frequency, bpFreq, now, 0.045);
        this.safeSetTarget(this.waveriderNoiseFilter.frequency, noiseFreq, now, 0.045);
        this.safeSetTarget(this.waveriderNoiseFilter.Q, hydroAmt > 0.15 ? 3.8 : shockHiss > 0.18 ? 4.2 : 2.1, now, 0.06);
      } else {
        this.safeSetTarget(this.waveriderGain.gain, 0.0001, now, 0.08);
      }
    }

    // 1A-5. Re-Entry / Max-Q Plasma Crackle & Aerothermal Wind Roar (cabinBus)
    const rawReentry = craft?.aero.reentryHeatFactor ?? 0;
    const safeReentry = Number.isFinite(rawReentry) ? clamp(rawReentry, 0, 1) : 0;
    const rawMaxQ = craft?.aero.maxQFactor ?? 0;
    const safeMaxQ = Number.isFinite(rawMaxQ) ? clamp(rawMaxQ, 0, 1) : 0;
    if (this.reentryGain && this.reentryRoarFilter && this.reentryCrackleFilter) {
      const thermalDrive = clamp(Math.max(safeReentry, safeMaxQ * 0.62), 0, 1);
      if (thermalDrive > 0.03 && !this.muted && !this.paused) {
        const roarVol = clamp(Math.pow(thermalDrive, 1.05) * 0.165, 0.0001, 0.18);
        const roarFreq = 165 + safeMaxQ * 320 + safeReentry * 240 + Math.sin(safeTime * 9.5) * 28;
        const crackleFreq = 1650 + safeReentry * 2100 + Math.cos(safeTime * 13.7) * 280;
        const crackleQ = 3.2 + safeReentry * 3.4;
        this.safeSetTarget(this.reentryGain.gain, roarVol, now, 0.05);
        this.safeSetTarget(this.reentryRoarFilter.frequency, roarFreq, now, 0.045);
        this.safeSetTarget(this.reentryCrackleFilter.frequency, crackleFreq, now, 0.04);
        this.safeSetTarget(this.reentryCrackleFilter.Q, crackleQ, now, 0.05);

        if (safeReentry > 0.1 && now - this.lastPlasmaCrackleTime >= 0.036) {
          if (Math.random() < clamp(safeReentry * 0.72, 0.08, 0.72)) {
            this.lastPlasmaCrackleTime = now;
            this.triggerPlasmaCracklePop(now, safeReentry);
          }
        }
      } else {
        this.safeSetTarget(this.reentryGain.gain, 0.0001, now, 0.09);
      }
    }

    // 1A-6 / 1A-7 / 1B(a,c,d). Head-tracked binaural world ambience (worldAmbienceBus: caldera, volcanic, aurora, wind, waterfall, biome)
    const densityRatio = !panel.air || !craft ? 1 : clamp(craft.flowSample.density / 1.225, 0, 1.3);
    this.updateWorldAmbienceLayers(
      signals,
      acousticsCtx,
      now,
      safeTime,
      safeHeadYaw,
      panel.air,
      panel.wet,
      densityRatio,
      craft,
      safeSpeed,
      safeAlpha,
      safeBeta,
      safeMaxQ,
      false
    );

    // (b) Differentiated 4-Craft Cockpit Thruster / Airflow Harmonic Timbres + Afterburner Boost Surge
    const safeBoostLevel =
      typeof signals.playerBoostLevel === 'number' && Number.isFinite(signals.playerBoostLevel)
        ? clamp(signals.playerBoostLevel, 0, 1)
        : 0;
    if (this.turbineGain && this.turbineOsc1 && this.turbineOsc2 && this.turbineFilter) {
      const rawThr = clamp(this.playerThrottle, 0, 1);
      const spoolRate = rawThr > this.turbineSpool ? 0.11 : 0.065;
      this.turbineSpool = clamp(this.turbineSpool + (rawThr - this.turbineSpool) * spoolRate, 0, 1);
      const tier = craft?.tier ?? 'sol_drifter';
      if (tier !== this.lastTurbineTier) {
        this.lastTurbineTier = tier;
        if (tier === 'velvet_saucer') {
          this.turbineOsc1.type = 'triangle';
          this.turbineOsc2.type = 'sawtooth';
        } else if (tier === 'stardust') {
          this.turbineOsc1.type = 'sine';
          this.turbineOsc2.type = 'sine';
        } else if (tier === 'chronos_dart') {
          this.turbineOsc1.type = 'sawtooth';
          this.turbineOsc2.type = 'triangle';
        } else {
          this.turbineOsc1.type = 'sine';
          this.turbineOsc2.type = 'triangle';
        }
      }
      let f1 = 295 + this.turbineSpool * 295 + safeBoostLevel * 175;
      let f2 = f1 * 1.498;
      let lpFreq = 640 + this.turbineSpool * 940 + safeBoostLevel * 860;
      let lpQ = 1.3;
      let harmMix = 0.30;
      let volBase = 0.041;
      if (tier === 'velvet_saucer') {
        // Deep saucer rotor pulse
        const rotorRate = 9.0 + this.turbineSpool * 14.0 + safeBoostLevel * 5.0;
        const rotorPulse = 0.8 + 0.2 * Math.sin(safeTime * rotorRate);
        f1 = (118 + this.turbineSpool * 110 + safeBoostLevel * 65) * (0.985 + 0.015 * Math.sin(safeTime * rotorRate));
        f2 = f1 * 1.995;
        lpFreq = (360 + this.turbineSpool * 560 + safeBoostLevel * 420) * rotorPulse;
        lpQ = 2.6;
        harmMix = 0.42;
        volBase = 0.048 * rotorPulse;
      } else if (tier === 'stardust') {
        // Glassy MHD plasma whine
        f1 = 440 + this.turbineSpool * 400 + safeBoostLevel * 220;
        f2 = f1 * 1.618 + Math.sin(safeTime * 4.5) * 3.5;
        lpFreq = 1180 + this.turbineSpool * 1480 + safeBoostLevel * 920;
        lpQ = 3.1;
        harmMix = 0.36;
        volBase = 0.036;
      } else if (tier === 'chronos_dart') {
        // Razor emerald waverider harmonic hum
        f1 = 385 + this.turbineSpool * 375 + safeBoostLevel * 215;
        f2 = f1 * 1.502;
        lpFreq = 940 + this.turbineSpool * 1350 + safeBoostLevel * 1020;
        lpQ = 2.3;
        harmMix = 0.38;
        volBase = 0.039;
      }
      const turbVol =
        rawThr > 0.03 || this.turbineSpool > 0.025 || safeBoostLevel > 0.02
          ? clamp(this.turbineSpool * volBase + safeBoostLevel * 0.048, 0.0001, 0.095)
          : 0.0001;
      const safeRes = Number.isFinite(resonance) && resonance > 0 ? resonance : 1;
      this.safeSetTarget(this.turbineOsc1.frequency, clamp(f1 * safeRes, 40, 6000), now, 0.05);
      this.safeSetTarget(this.turbineOsc2.frequency, clamp(f2 * safeRes, 60, 8000), now, 0.05);
      this.safeSetTarget(this.turbineFilter.frequency, clamp(lpFreq, 120, 9000), now, 0.05);
      this.safeSetTarget(this.turbineFilter.Q, lpQ, now, 0.08);
      this.safeSetTarget(this.turbineHarmMix?.gain, harmMix, now, 0.08);
      this.safeSetTarget(
        this.turbineGain.gain,
        turbVol,
        now,
        rawThr > 0.03 || safeBoostLevel > 0.02 ? 0.06 : 0.16
      );
    }

    // (c)/(d) Waterfall & biome bed are modulated in updateWorldAmbienceLayers() on worldAmbienceBus;
    // keep safeWaterfall/trackedWfPan for mist droplet panning below.
    const safeWaterfall = Number.isFinite(signals.waterfallProximity)
      ? clamp(signals.waterfallProximity!, 0, 1)
      : 0;
    const rawWfFwd = acousticsCtx?.waterfallForward ?? signals.waterfallForward;
    const trackedWfPan =
      typeof rawWfFwd === 'number' && Number.isFinite(rawWfFwd)
        ? rotateBinauralPan(safeWaterfallPan, rawWfFwd, safeHeadYaw, 0.9)
        : rotateScalarPanByHeadYaw(safeWaterfallPan, safeHeadYaw, 1, 0.9);

    // (e) Stereo Canopy Dome Rain, Waterfall Mist & Ocean Sea-Spray Droplet Patter ([-0.85, +0.85] -> cabinBus)
    const safeRain = Number.isFinite(signals.rainOnGlass) ? clamp(signals.rainOnGlass!, 0, 1) : 0;
    const safeMist = Number.isFinite(signals.mistOnGlass) ? clamp(signals.mistOnGlass!, 0, 1) : 0;
    const safeSpray = Number.isFinite(signals.seaSprayOnGlass) ? clamp(signals.seaSprayOnGlass!, 0, 1) : 0;
    const canopyWetness = Math.max(safeRain, safeMist * 0.85, safeSpray);
    if (canopyWetness > 0.06 && now - this.lastDropletTime >= 0.022) {
      const speedFactor = clamp(safeSpeed / 95, 0.45, 1.45);
      const dropProb = clamp(canopyWetness * speedFactor * 0.75, 0, 0.92);
      if (Math.random() < dropProb) {
        this.lastDropletTime = now;
        const mistDominated = safeMist * 0.85 >= Math.max(safeRain, safeSpray) && safeWaterfall > 0.15;
        const panBias = mistDominated ? trackedWfPan * 0.35 : 0;
        this.triggerCanopyDropletPatter(now, canopyWetness, speedFactor, panBias, safeSpray > safeRain);
      }
    }

    // 2. Event SFX & Simulated Pilot Helmet Headset Warning Triggers
    if (stallAlarm && !this.prevStalled) {
      this.triggerStallTapeStop(now);
    }
    this.prevStalled = stallAlarm;

    // Intermittent Aviation Stall Reed Horn + Tactile Control-Column Stick-Shaker while stalled (100% DRY -> headsetBus!)
    if (this.stallShakerGain && this.stallShakerOsc) {
      if (stallAlarm) {
        const shakePulse = 0.5 + 0.5 * Math.sin(safeTime * 28.0);
        const shakerVol = clamp(0.085 + shakePulse * 0.055, 0.0001, 0.16);
        const shakerFreq = 26 + shakePulse * 6.5;
        this.safeSetTarget(this.stallShakerGain.gain, shakerVol, now, 0.025);
        this.safeSetTarget(this.stallShakerOsc.frequency, shakerFreq, now, 0.03);
        if (now - this.lastStallHornTime >= 0.27) {
          this.lastStallHornTime = now;
          this.triggerStallReedHorn(now);
        }
      } else {
        // Reuse the tactile transducer at a quieter, higher pitch for seat vibration.
        this.safeSetTarget(this.stallShakerOsc.frequency, 48 + seatStress * 12, now, 0.04);
        this.safeSetTarget(this.stallShakerGain.gain, 0.0001 + seatStress * 0.042, now, 0.045);
      }
    }

    if (signals.playerSoarPulse > 0.75 && this.prevSoarPulse <= 0.75 && this.musicEnabled) {
      this.triggerDiscoStringStab(now);
    }
    this.prevSoarPulse = signals.playerSoarPulse;

    if (signals.recentSlingshot) {
      this.triggerSlingshotThereminSweep(now);
    }
    if (signals.recentWhipCarve) {
      this.triggerApexWhipSnap(now);
    }
    if (signals.recentWaterSplash && now - this.lastWaterSplashTime >= 0.18) {
      this.lastWaterSplashTime = now;
      this.triggerWaterSplash(now, safeSpeed);
    }
    if (signals.recentTerrainScrape && now - this.lastScrapeTime >= 0.14) {
      this.lastScrapeTime = now;
      this.triggerTerrainScrapeCrunch(now);
    }
    // GPWS Low-Terrain Dual-Tone Aviation Warning ("whoop-whoop" 520 -> 960 Hz, 100% DRY -> headsetBus!)
    if (panel.hazard === 'TERRAIN' || panel.hazard === 'SEABED') {
      if (now - this.lastTerrainPingTime >= 0.92) {
        this.lastTerrainPingTime = now;
        if (panel.wet) this.triggerCockpitPulse(now, 640, 320);
        else this.triggerGpwsPullUpWhoop(now);
      }
    }

    const releasing = panel.releaseReady;
    const breaching = panel.flight?.medium === 'breaching';
    if (!panel.hazard && now - this.lastCueTime > 0.28) {
      if (breaching && !this.breaching) this.triggerCockpitPulse(now, 360, 920);
      else if (releasing && !this.releasing) this.triggerCockpitPulse(now, 1180, 790);
    }
    this.releasing = releasing;
    this.breaching = breaching;

    const masterCautionNow = !!panel.hazard && !stallAlarm && !panel.near;
    if (masterCautionNow) {
      const freshEntry = !this.prevMasterCautionActive && now - this.lastMasterCautionTime >= 1.8;
      const periodicReminder = now - this.lastMasterCautionTime >= 4.8;
      if (freshEntry || periodicReminder) {
        this.lastMasterCautionTime = now;
        this.triggerMasterCautionChime(now);
      }
    }
    this.prevMasterCautionActive = masterCautionNow;

    if (signals.recentDiscFire) {
      this.triggerHarmonicDiscPew(now, signals.recentDiscOverdrive);
    }
    if (signals.recentDiscHitRing) {
      this.triggerGatePassChime(now, true);
    } else if (signals.recentHitConfirm) {
      this.triggerHitChime(now);
    }
    if (signals.recentSalute) {
      this.triggerSaluteArpeggio(now);
    }

    // Mechanical pitch-trim wheel detent clicks & 1979 SAS relay snap (cabinBus)
    const trimNotch = Math.round((signals.playerTrimPitch ?? 0) * 24);
    if (this.prevTrimNotch !== null && trimNotch !== this.prevTrimNotch) {
      this.triggerTrimDetent(now, trimNotch > this.prevTrimNotch);
    }
    this.prevTrimNotch = trimNotch;

    const sasNow = Boolean(signals.playerSasActive);
    if (this.prevSasActive !== null && sasNow !== this.prevSasActive) {
      this.triggerSasRelay(now, sasNow);
    }
    this.prevSasActive = sasNow;

    // 3. Fixed-BPM 16th-note Disco Sequencer (tempo never wobbles; respects Pure Flight Acoustics default!)
    const sixteenthsPerSec = (signals.bpm / 60) * 4;
    const stepIdx = Math.floor(signals.simTime * sixteenthsPerSec);
    if (stepIdx !== this.lastSixteenthIndex && stepIdx >= 0) {
      this.lastSixteenthIndex = stepIdx;
      if (this.musicEnabled) {
        const step16 = stepIdx % 16;

        if (step16 % 4 === 0) {
          this.triggerKick(now);
        }

        if ((step16 === 4 || step16 === 12) && signals.playerAirspeed > 45) {
          this.triggerClap(now);
        }

        if (!stallAlarm || step16 % 4 === 0) {
          this.triggerBassNote(now, this.bassPatternHz[step16], step16 % 2 === 1 ? 0.14 : 0.2);
        }

        if (!stallAlarm && signals.playerFlowScore > 0.62 && (step16 === 6 || step16 === 14)) {
          this.triggerDiscoRhodesChord(
            now,
            step16 === 14,
            clamp((signals.playerFlowScore - 0.55) * 0.16, 0.03, 0.085)
          );
        }

        const margin = panel.air ? signals.playerStallMargin : 1;
        if (step16 % 4 === 2) {
          this.triggerHiHat(now, true, 0.14);
        } else if (margin < 0.65 && step16 % 2 === 1) {
          this.triggerHiHat(now, false, 0.09);
        } else if (margin < 0.38) {
          this.triggerHiHat(now, false, 0.12);
        }
      }
    }
  }

  /** Rim valves move across the two earcups with Velvet's left gimbal.
   * Stardust's paired wells converge in pitch as the sheath closes. */
  private triggerRimMotion(time: number, opening: boolean, prism: boolean, yaw: number, headYaw: number) {
    const ctx = this.ctx;
    if (!ctx || !this.cabinBus) return;
    for (const side of [-1, 1]) {
      const osc = ctx.createOscillator();
      osc.type = prism ? 'sine' : 'triangle';
      const env = ctx.createGain();
      const duration = prism ? 0.22 : 0.13;
      const t = time + (side > 0 && !prism ? 0.034 : 0);
      const neutral = prism ? 372 + side * 118 : 167 + side * 24;
      const extended = prism ? 633 + side * 4 : 365 + side * 32;
      const power = prism ? 0.037 : 0.052 * (1 + side * yaw * 0.6);
      osc.frequency.setValueAtTime(opening ? neutral : extended, t);
      osc.frequency.exponentialRampToValueAtTime(opening ? extended : neutral, t + duration * 0.76);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(power, t + (prism ? 0.036 : 0.007));
      env.gain.exponentialRampToValueAtTime(0.0001, t + duration);
      const pan = this.createPanner(ctx, rotateScalarPanByHeadYaw(side * 0.58, headYaw, 1, 0.88));
      osc.connect(env);
      this.connectWithPan(env, pan, this.cabinBus);
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
        pan?.disconnect();
      };
      osc.start(t);
      osc.stop(t + duration + 0.01);
    }
  }

  /**
   * Crisp Hydraulic / Pneumatic Flap & Airbrake Deployment Whoosh + Mechanical Lock Latch Thump (cabinBus).
   * Zero runtime buffer allocations; all one-shot nodes disconnect cleanly in `onended`.
   */
  public triggerFlapAirbrakeActuation(time: number, deploying: boolean, airspeed = 75): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.flapHydraulicBuf || !Number.isFinite(time)) return;

    const speedFactor = clamp((Number.isFinite(airspeed) ? airspeed : 75) / 90, 0.55, 1.35);

    // 1. Pneumatic/hydraulic actuator whoosh (pre-allocated buffer swept through resonant bandpass -> cabinBus)
    const src = this.ctx.createBufferSource();
    src.buffer = this.flapHydraulicBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    const startFreq = deploying ? 390 : 1460;
    const endFreq = deploying ? 1580 * speedFactor : 360;
    bp.frequency.setValueAtTime(startFreq, time);
    bp.frequency.exponentialRampToValueAtTime(clamp(endFreq, 240, 2600), time + 0.21);
    bp.Q.value = 2.6;

    const ng = this.ctx.createGain();
    const whooshPeak = clamp((deploying ? 0.13 : 0.1) * speedFactor, 0.06, 0.17);
    ng.gain.setValueAtTime(0.001, time);
    ng.gain.linearRampToValueAtTime(whooshPeak, time + 0.028);
    ng.gain.exponentialRampToValueAtTime(0.0008, time + 0.23);

    src.connect(bp);
    bp.connect(ng);
    ng.connect(dest);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      ng.disconnect();
    };
    src.start(time);

    // 2. High-torque hydraulic servo pitch whine + mechanical detent latch thump at end of travel
    const servo = this.ctx.createOscillator();
    const servoLp = this.ctx.createBiquadFilter();
    const sg = this.ctx.createGain();
    servo.type = 'triangle';
    servo.frequency.setValueAtTime(deploying ? 270 : 540, time);
    servo.frequency.exponentialRampToValueAtTime(deploying ? 580 : 250, time + 0.16);
    servoLp.type = 'lowpass';
    servoLp.frequency.setValueAtTime(920, time);
    sg.gain.setValueAtTime(0.0008, time);
    sg.gain.linearRampToValueAtTime(0.042, time + 0.018);
    sg.gain.exponentialRampToValueAtTime(0.0008, time + 0.175);

    servo.connect(servoLp);
    servoLp.connect(sg);
    sg.connect(dest);
    servo.onended = () => {
      servo.disconnect();
      servoLp.disconnect();
      sg.disconnect();
    };
    servo.start(time);
    servo.stop(time + 0.185);

    // 3. Mechanical lock latch thump (cabinBus)
    const latchTime = time + (deploying ? 0.045 : 0.06);
    const thump = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(deploying ? 138 : 112, latchTime);
    thump.frequency.exponentialRampToValueAtTime(46, latchTime + 0.065);
    tg.gain.setValueAtTime(deploying ? 0.145 : 0.115, latchTime);
    tg.gain.exponentialRampToValueAtTime(0.0008, latchTime + 0.075);

    thump.connect(tg);
    tg.connect(dest);
    thump.onended = () => {
      thump.disconnect();
      tg.disconnect();
    };
    thump.start(latchTime);
    thump.stop(latchTime + 0.085);
  }

  private triggerCanopyDropletPatter(
    time: number,
    intensity: number,
    speedFactor: number,
    panBias = 0,
    isSeaSpray = false
  ): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.dropletNoiseBuf || !Number.isFinite(time)) return;
    // Trigger 1 or 2 crisp stereo-panned acrylic canopy droplet impacts across [-0.85, +0.85] -> cabinBus
    const burstCount = intensity > 0.55 && Math.random() < 0.45 ? 2 : 1;
    for (let b = 0; b < burstCount; b++) {
      const t = time + b * (0.007 + Math.random() * 0.011);
      const baseFreq = isSeaSpray ? 1850 : 2200;
      const spanFreq = isSeaSpray ? 3600 : 4300;
      const centerFreq = baseFreq + Math.random() * spanFreq;
      const peakGain = clamp((0.025 + intensity * 0.065) * (0.7 + 0.3 * speedFactor), 0.01, 0.095);
      const rawPan = (Math.random() * 2 - 1) * 0.85 + panBias;
      const stereoPan = clamp(rawPan, -0.85, 0.85);
      if (
        !Number.isFinite(t) ||
        !Number.isFinite(centerFreq) ||
        !Number.isFinite(peakGain) ||
        !Number.isFinite(stereoPan)
      ) {
        continue;
      }

      const src = this.ctx.createBufferSource();
      src.buffer = this.dropletNoiseBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(centerFreq, t);
      bp.Q.value = (isSeaSpray ? 3.8 : 5.2) + Math.random() * 3.2;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(peakGain, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.017);
      const panner = this.createPanner(this.ctx, stereoPan);

      src.connect(bp);
      bp.connect(g);
      this.connectWithPan(g, panner, dest);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
        panner?.disconnect();
      };
      src.start(t);
    }
  }

  private triggerAirframeCreak(time: number, stressNorm: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.creakNoiseBuf || !Number.isFinite(time)) return;
    const safeStress = clamp(Number.isFinite(stressNorm) ? stressNorm : 0.3, 0.05, 1);
    const sparPan = clamp((Math.random() * 2 - 1) * 0.72, -0.75, 0.75);

    // 1. Muffled composite / aluminum spar friction burst (pre-allocated buffer -> cabinBus)
    const src = this.ctx.createBufferSource();
    src.buffer = this.creakNoiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    const startFreq = 260 + Math.random() * 240 + safeStress * 140;
    const endFreq = clamp(startFreq * (0.64 + Math.random() * 0.2), 140, 720);
    bp.frequency.setValueAtTime(startFreq, time);
    bp.frequency.exponentialRampToValueAtTime(endFreq, time + 0.23);
    bp.Q.value = 6.2 + Math.random() * 3.4;

    const g = this.ctx.createGain();
    const peakGain = clamp(0.022 + safeStress * 0.052, 0.012, 0.078);
    g.gain.setValueAtTime(0.0008, time);
    g.gain.linearRampToValueAtTime(peakGain, time + 0.032);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 0.24);
    const panner1 = this.createPanner(this.ctx, sparPan);

    src.connect(bp);
    bp.connect(g);
    this.connectWithPan(g, panner1, dest);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      g.disconnect();
      panner1?.disconnect();
    };
    src.start(time);

    // 2. Subtle damped bulkhead groan harmonic (cabinBus)
    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const og = this.ctx.createGain();
    const panner2 = this.createPanner(this.ctx, sparPan);
    osc.type = 'triangle';
    const f0 = 148 + Math.random() * 58;
    osc.frequency.setValueAtTime(f0, time);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.78, time + 0.19);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(320, time);
    og.gain.setValueAtTime(0.0008, time);
    og.gain.linearRampToValueAtTime(clamp(0.015 + safeStress * 0.032, 0.008, 0.05), time + 0.035);
    og.gain.exponentialRampToValueAtTime(0.0008, time + 0.21);
    osc.connect(lp);
    lp.connect(og);
    this.connectWithPan(og, panner2, dest);
    osc.onended = () => {
      osc.disconnect();
      lp.disconnect();
      og.disconnect();
      panner2?.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.23);
  }

  private triggerWaterSplash(time: number, airspeed: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (
      !this.ctx ||
      !dest ||
      !this.waterSplashBodyBuf ||
      !this.waterSprayFoamBuf ||
      !Number.isFinite(time)
    ) {
      return;
    }

    const speedNorm = clamp((Number.isFinite(airspeed) ? airspeed : 65) / 105, 0.45, 1.35);

    // 1. Lush enveloping L/R rushing liquid sheet displacement (pre-allocated buffer, stereo wide -> cabinBus)
    const sides = [-0.48, 0.48];
    for (let s = 0; s < sides.length; s++) {
      const t = time + s * 0.014;
      const src = this.ctx.createBufferSource();
      src.buffer = this.waterSplashBodyBuf;
      src.playbackRate.setValueAtTime(s === 0 ? 0.96 : 1.05, t);
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(360, t);
      bp.frequency.exponentialRampToValueAtTime(1480 * clamp(speedNorm, 0.75, 1.2), t + 0.085);
      bp.frequency.exponentialRampToValueAtTime(480, t + 0.4);
      bp.Q.value = 1.45;
      const g = this.ctx.createGain();
      const peak = clamp(0.18 * speedNorm, 0.09, 0.24);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.024);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.41);
      const panner = this.createPanner(this.ctx, sides[s]);
      src.connect(bp);
      bp.connect(g);
      this.connectWithPan(g, panner, dest);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
        panner?.disconnect();
      };
      src.start(t);
    }

    // 2. Crisp sparkling surf foam & spray hiss (pre-allocated foam buffer -> cabinBus)
    const foamSrc = this.ctx.createBufferSource();
    foamSrc.buffer = this.waterSprayFoamBuf;
    const foamHp = this.ctx.createBiquadFilter();
    foamHp.type = 'bandpass';
    foamHp.frequency.setValueAtTime(2200, time);
    foamHp.frequency.exponentialRampToValueAtTime(4600, time + 0.09);
    foamHp.frequency.exponentialRampToValueAtTime(1850, time + 0.5);
    foamHp.Q.value = 1.15;
    const foamG = this.ctx.createGain();
    foamG.gain.setValueAtTime(0.001, time);
    foamG.gain.linearRampToValueAtTime(clamp(0.145 * speedNorm, 0.08, 0.2), time + 0.02);
    foamG.gain.exponentialRampToValueAtTime(0.0008, time + 0.51);
    foamSrc.connect(foamHp);
    foamHp.connect(foamG);
    foamG.connect(dest);
    foamSrc.onended = () => {
      foamSrc.disconnect();
      foamHp.disconnect();
      foamG.disconnect();
    };
    foamSrc.start(time);

    // 3. Soft hydrodynamic hull-skip thump (warm lowpass sine -> cabinBus)
    const thump = this.ctx.createOscillator();
    const thumpLp = this.ctx.createBiquadFilter();
    const thumpG = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(118, time);
    thump.frequency.exponentialRampToValueAtTime(44, time + 0.095);
    thumpLp.type = 'lowpass';
    thumpLp.frequency.setValueAtTime(190, time);
    thumpG.gain.setValueAtTime(0.17, time);
    thumpG.gain.exponentialRampToValueAtTime(0.001, time + 0.12);
    thump.connect(thumpLp);
    thumpLp.connect(thumpG);
    thumpG.connect(dest);
    thump.onended = () => {
      thump.disconnect();
      thumpLp.disconnect();
      thumpG.disconnect();
    };
    thump.start(time);
    thump.stop(time + 0.13);

    // 4. Stereo canopy spray burst (3 crisp droplets splashing across [-0.82, +0.82])
    for (let i = 0; i < 3; i++) {
      this.triggerCanopyDropletPatter(time + 0.025 + i * 0.026, 0.85, speedNorm, 0, true);
    }
  }

  private triggerKick(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(142, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);
    g.gain.setValueAtTime(0.62, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.22);
    osc.connect(g);
    g.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.24);
  }

  private triggerClap(time: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.clapNoiseBuf || !Number.isFinite(time)) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.clapNoiseBuf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1450;
    const g = this.ctx.createGain();
    g.gain.value = 0.24;
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.onended = () => {
      src.disconnect();
      f.disconnect();
      g.disconnect();
    };
    src.start(time);
  }

  private triggerHiHat(time: number, open: boolean, vol: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time) || !Number.isFinite(vol)) return;
    const buf = open ? this.hiHatOpenBuf : this.hiHatClosedBuf;
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7200;
    const g = this.ctx.createGain();
    g.gain.value = clamp(vol, 0.001, 0.4);
    src.connect(hp);
    hp.connect(g);
    g.connect(dest);
    src.onended = () => {
      src.disconnect();
      hp.disconnect();
      g.disconnect();
    };
    src.start(time);
  }

  private triggerBassNote(time: number, freq: number, vol: number): void {
    if (!this.ctx || !this.bassFilter || !Number.isFinite(time) || !Number.isFinite(freq) || !Number.isFinite(vol)) {
      return;
    }
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);
    g.gain.setValueAtTime(clamp(vol, 0.001, 0.5), time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.14);
    osc.connect(g);
    g.connect(this.bassFilter);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.16);
  }

  private triggerDiscoStringStab(time: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const freqs = [880, 1174.66, 1396.91];
    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f * 0.96, time);
      osc.frequency.exponentialRampToValueAtTime(f, time + 0.08);
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(0.085, time + 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, time + 0.42);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(time);
      osc.stop(time + 0.45);
    }
  }

  private triggerStallTapeStop(time: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(420, time);
    osc.frequency.exponentialRampToValueAtTime(52, time + 0.34);
    g.gain.setValueAtTime(0.28, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.38);
    osc.connect(g);
    g.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.4);
  }

  private triggerHarmonicDiscPew(time: number, overdrive: boolean): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = overdrive ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(overdrive ? 1280 : 880, time);
    osc.frequency.exponentialRampToValueAtTime(overdrive ? 320 : 210, time + 0.16);
    g.gain.setValueAtTime(overdrive ? 0.32 : 0.22, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
    osc.connect(g);
    g.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.2);
  }

  private triggerHitChime(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1174.66, time);
    osc.frequency.setValueAtTime(1760, time + 0.05);
    g.gain.setValueAtTime(0.22, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
    osc.connect(g);
    g.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.26);
  }

  private triggerSaluteArpeggio(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const notes = [587.33, 698.46, 880, 1174.66];
    notes.forEach((f, idx) => {
      if (!this.ctx) return;
      const t = time + idx * 0.065;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.27);
    });
  }

  public triggerAutoTrimLock(): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.initialized || !this.ctx || !dest || this.ctx.state !== 'running') return;
    const time = this.ctx.currentTime;
    if (!Number.isFinite(time)) return;
    this.triggerTrimDetent(time, true);
    const notes = [659.25, 880.0];
    notes.forEach((f, idx) => {
      if (!this.ctx) return;
      const t = time + idx * 0.048;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.16);
    });
  }

  private triggerGatePassChime(time: number, isDiscTarget: boolean): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const notes = isDiscTarget ? [587.33, 880.0, 1174.66, 1760.0] : [587.33, 880.0, 1174.66];
    notes.forEach((f, idx) => {
      if (!this.ctx) return;
      const t = time + idx * 0.045;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.26);
    });
  }

  private triggerTrimDetent(time: number, noseUp: boolean): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(noseUp ? 920 : 720, time);
    osc.frequency.exponentialRampToValueAtTime(noseUp ? 540 : 410, time + 0.025);
    g.gain.setValueAtTime(0.11, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
    osc.connect(g);
    g.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.035);
  }

  public playGateAdvance(): void {
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running' || this.muted || this.paused) return;
    if (!Number.isFinite(this.ctx.currentTime)) return;
    this.triggerGatePassChime(this.ctx.currentTime, false);
  }

  private triggerDiscoRhodesChord(time: number, turnaround: boolean, vol: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time) || !Number.isFinite(vol)) return;
    const freqs = turnaround ? [392.0, 493.88, 587.33, 659.25] : [349.23, 440.0, 523.25, 659.25];
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1950, time);
    lp.frequency.exponentialRampToValueAtTime(620, time + 0.19);
    lp.connect(dest);

    let remaining = freqs.length;
    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, time);
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(clamp(vol * 0.42, 0.002, 0.12), time + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, time + 0.21);
      osc.connect(g);
      g.connect(lp);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
        remaining--;
        if (remaining <= 0) {
          lp.disconnect();
        }
      };
      osc.start(time);
      osc.stop(time + 0.23);
    }
  }

  private triggerSasRelay(time: number, engaged: boolean): void {
    const cabinDest = this.cabinBus ?? this.masterGain;
    const headsetDest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !cabinDest || !headsetDest || !Number.isFinite(time)) return;
    const thud = this.ctx.createOscillator();
    const thudG = this.ctx.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(145, time);
    thud.frequency.exponentialRampToValueAtTime(58, time + 0.04);
    thudG.gain.setValueAtTime(0.18, time);
    thudG.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    thud.connect(thudG);
    thudG.connect(cabinDest);
    thud.onended = () => {
      thud.disconnect();
      thudG.disconnect();
    };
    thud.start(time);
    thud.stop(time + 0.055);

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(engaged ? 440 : 660, time);
    osc.frequency.setValueAtTime(engaged ? 880 : 330, time + 0.045);
    g.gain.setValueAtTime(0.16, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
    osc.connect(g);
    g.connect(headsetDest);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.14);
  }

  private triggerCockpitPulse(time: number, start: number, end: number): void {
    if (!this.ctx || !this.headsetBus || this.muted || this.paused) return;
    this.lastCueTime = time;
    const tone = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    tone.frequency.setValueAtTime(start, time);
    tone.frequency.exponentialRampToValueAtTime(end, time + 0.11);
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.07, time + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.19);
    tone.connect(gain).connect(this.headsetBus);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(time);
    tone.stop(time + 0.2);
  }

  private triggerApexWhipSnap(time: number): void {
    const cabinDest = this.cabinBus ?? this.masterGain;
    const headsetDest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !cabinDest || !headsetDest || !Number.isFinite(time)) return;
    if (time - this.lastWhipSnapTime < 0.12) return;
    this.lastWhipSnapTime = time;

    // 1. Tactile afterburner ignition punch (cabinBus)
    const punch = this.ctx.createOscillator();
    const pg = this.ctx.createGain();
    punch.type = 'sawtooth';
    punch.frequency.setValueAtTime(165, time);
    punch.frequency.exponentialRampToValueAtTime(62, time + 0.14);
    pg.gain.setValueAtTime(0.001, time);
    pg.gain.linearRampToValueAtTime(0.14, time + 0.015);
    pg.gain.exponentialRampToValueAtTime(0.0008, time + 0.18);
    punch.connect(pg);
    pg.connect(cabinDest);
    punch.onended = () => {
      punch.disconnect();
      pg.disconnect();
    };
    punch.start(time);
    punch.stop(time + 0.2);

    // 2. Crisp rising harmonic two-tone Apex Whip confirmation inside headset (headsetBus)
    const freqs = [587.33, 880.0];
    for (let i = 0; i < freqs.length; i++) {
      const t = time + i * 0.045;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqs[i], t);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.14);
      osc.connect(g);
      g.connect(headsetDest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.16);
    }
  }

  private triggerArterialHeartbeat(time: number, intensity: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const safeInt = clamp(Number.isFinite(intensity) ? intensity : 0.4, 0.1, 1);
    const pulses = [
      { offset: 0, startF: 68, endF: 40, gain: 0.14 * safeInt },
      { offset: 0.14, startF: 58, endF: 36, gain: 0.095 * safeInt },
    ];
    for (let i = 0; i < pulses.length; i++) {
      const p = pulses[i];
      const t = time + p.offset;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.startF, t);
      osc.frequency.exponentialRampToValueAtTime(p.endF, t + 0.09);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(clamp(p.gain, 0.005, 0.18), t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.11);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.125);
    }
  }

  private triggerGlocWakeGasp(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    if (this.flapHydraulicBuf) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.flapHydraulicBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(860, time);
      bp.frequency.exponentialRampToValueAtTime(1650, time + 0.18);
      bp.Q.value = 2.1;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(0.12, time + 0.035);
      g.gain.exponentialRampToValueAtTime(0.0008, time + 0.24);
      src.connect(bp);
      bp.connect(g);
      g.connect(dest);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
      };
      src.start(time);
    }
  }

  private triggerSlingshotThereminSweep(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const layers: Array<{
      type: OscillatorType;
      detuneRatio: number;
      vol: number;
    }> = [
      { type: 'sine', detuneRatio: 1.0, vol: 0.17 },
      { type: 'triangle', detuneRatio: 1.0035, vol: 0.11 },
      { type: 'sine', detuneRatio: 0.9965, vol: 0.09 },
    ];
    for (const layer of layers) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const r = layer.detuneRatio;
      osc.type = layer.type;
      osc.frequency.setValueAtTime(587.33 * r, time);
      osc.frequency.exponentialRampToValueAtTime(880.0 * r, time + 0.16);
      osc.frequency.exponentialRampToValueAtTime(1174.66 * r, time + 0.34);
      osc.frequency.exponentialRampToValueAtTime(1318.51 * r, time + 0.52);
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(layer.vol, time + 0.055);
      g.gain.exponentialRampToValueAtTime(0.001, time + 0.58);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(time);
      osc.stop(time + 0.6);
    }
  }

  private triggerTerrainScrapeCrunch(time: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.scrapeNoiseBuf || !Number.isFinite(time)) return;
    // 1. Metallic dry-rock spark crunch noise burst (pre-allocated buffer -> cabinBus)
    const dur = 0.19;
    const src = this.ctx.createBufferSource();
    src.buffer = this.scrapeNoiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1850, time);
    bp.frequency.exponentialRampToValueAtTime(760, time + dur);
    bp.Q.value = 2.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.25, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(dest);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      g.disconnect();
    };
    src.start(time);

    // 2. Low basalt deflection thump (cabinBus)
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, time);
    osc.frequency.exponentialRampToValueAtTime(48, time + 0.14);
    og.gain.setValueAtTime(0.24, time);
    og.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
    osc.connect(og);
    og.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      og.disconnect();
    };
    osc.start(time);
    osc.stop(time + 0.17);
  }

  /**
   * Authentic 1979 VHF aviation headset radio squelch (100% DRY inside sealed pilot earcups -> headsetBus!):
   * - Bandpass 350–2900 Hz crisp static burst ('chk-ksssh') from pre-allocated buffers (zero runtime allocation!)
   * - Subtle 1150 Hz carbon-mic carrier chirp & relay snap inside the pilot's headset
   */
  public triggerHeadsetRadioSquelch(isClosing = false): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !dest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const time = this.ctx.currentTime;
    if (!Number.isFinite(time)) return;
    if (time - this.lastRadioSquelchTime < 0.12) return;
    this.lastRadioSquelchTime = time;

    const buf = isClosing ? this.radioSquelchCloseBuf : this.radioSquelchOpenBuf;
    if (!buf) return;

    // 1. VHF Band-limited static burst (350–2900 Hz carbon-mic radio channel -> dry headsetBus)
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(350, time);
    hp.Q.value = 0.85;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2900, time);
    lp.Q.value = 1.1;
    const midPeak = this.ctx.createBiquadFilter();
    midPeak.type = 'bandpass';
    midPeak.frequency.setValueAtTime(isClosing ? 1480 : 1260, time);
    midPeak.Q.value = 0.9;

    const ng = this.ctx.createGain();
    const dur = isClosing ? 0.09 : 0.135;
    const peakGain = isClosing ? 0.115 : 0.155;
    ng.gain.setValueAtTime(0.001, time);
    ng.gain.linearRampToValueAtTime(peakGain, time + 0.008);
    ng.gain.exponentialRampToValueAtTime(0.0008, time + dur);

    src.connect(hp);
    hp.connect(lp);
    lp.connect(midPeak);
    midPeak.connect(ng);
    ng.connect(dest);
    src.onended = () => {
      src.disconnect();
      hp.disconnect();
      lp.disconnect();
      midPeak.disconnect();
      ng.disconnect();
    };
    src.start(time);

    // 2. Subtle 1150 Hz carbon-mic carrier chirp / squelch relay blip -> dry headsetBus
    const chirp = this.ctx.createOscillator();
    const chirpBp = this.ctx.createBiquadFilter();
    const cg = this.ctx.createGain();
    chirp.type = 'sine';
    const startHz = isClosing ? 1150 : 1090;
    const endHz = isClosing ? 940 : 1175;
    const chirpDur = isClosing ? 0.032 : 0.044;
    chirp.frequency.setValueAtTime(startHz, time);
    chirp.frequency.exponentialRampToValueAtTime(endHz, time + chirpDur);
    chirpBp.type = 'bandpass';
    chirpBp.frequency.setValueAtTime(1150, time);
    chirpBp.Q.value = 2.0;
    cg.gain.setValueAtTime(0.0008, time);
    cg.gain.linearRampToValueAtTime(isClosing ? 0.036 : 0.048, time + 0.006);
    cg.gain.exponentialRampToValueAtTime(0.0008, time + chirpDur);

    chirp.connect(chirpBp);
    chirpBp.connect(cg);
    cg.connect(dest);
    chirp.onended = () => {
      chirp.disconnect();
      chirpBp.disconnect();
      cg.disconnect();
    };
    chirp.start(time);
    chirp.stop(time + chirpDur + 0.008);
  }

  /**
   * Authentic GPWS Low-Terrain Dual-Tone Aviation Warning ("whoop-whoop" 520 -> 960 Hz rising pulse × 2, 100% DRY -> headsetBus!)
   */
  private triggerGpwsPullUpWhoop(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const pulseOffsets = [0, 0.185];
    for (const offset of pulseOffsets) {
      const t = time + offset;
      const osc = this.ctx.createOscillator();
      const harm = this.ctx.createOscillator();
      const harmMix = this.ctx.createGain();
      const bp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(520, t);
      osc.frequency.exponentialRampToValueAtTime(960, t + 0.145);

      harm.type = 'triangle';
      harm.frequency.setValueAtTime(1040, t);
      harm.frequency.exponentialRampToValueAtTime(1920, t + 0.145);
      harmMix.gain.value = 0.24;

      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1120, t);
      bp.Q.value = 1.35;

      g.gain.setValueAtTime(0.0008, t);
      g.gain.linearRampToValueAtTime(0.14, t + 0.018);
      g.gain.setValueAtTime(0.135, t + 0.115);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.155);

      osc.connect(bp);
      harm.connect(harmMix);
      harmMix.connect(bp);
      bp.connect(g);
      g.connect(dest);

      osc.onended = () => {
        osc.disconnect();
        harm.disconnect();
        harmMix.disconnect();
        bp.disconnect();
        g.disconnect();
      };
      osc.start(t);
      harm.start(t);
      osc.stop(t + 0.165);
      harm.stop(t + 0.165);
    }
  }

  /**
   * Authentic intermittent 1979 aviation Stall Warning Reed Horn pulse inside helmet headset (100% DRY -> headsetBus!)
   */
  private triggerStallReedHorn(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const mix2 = this.ctx.createGain();
    const bp = this.ctx.createBiquadFilter();
    const g = this.ctx.createGain();

    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(845, time);
    osc2.type = 'square';
    osc2.frequency.setValueAtTime(1690, time);
    mix2.gain.value = 0.22;

    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1420, time);
    bp.Q.value = 2.6;

    g.gain.setValueAtTime(0.0008, time);
    g.gain.linearRampToValueAtTime(0.095, time + 0.012);
    g.gain.setValueAtTime(0.09, time + 0.095);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 0.125);

    osc1.connect(bp);
    osc2.connect(mix2);
    mix2.connect(bp);
    bp.connect(g);
    g.connect(dest);

    osc1.onended = () => {
      osc1.disconnect();
      osc2.disconnect();
      mix2.disconnect();
      bp.disconnect();
      g.disconnect();
    };
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + 0.135);
    osc2.stop(time + 0.135);
  }

  /**
   * Authentic 2-tone 880 Hz -> 660 Hz Aviation Master Caution Dual-Chime (Icing / Over-G, 100% DRY -> headsetBus!)
   */
  private triggerMasterCautionChime(time: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const notes: Array<{ freq: number; offset: number; dur: number }> = [
      { freq: 880, offset: 0, dur: 0.11 },
      { freq: 660, offset: 0.125, dur: 0.18 },
    ];
    for (const n of notes) {
      const t = time + n.offset;
      const osc = this.ctx.createOscillator();
      const overtone = this.ctx.createOscillator();
      const ovMix = this.ctx.createGain();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, t);
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(n.freq * 2, t);
      ovMix.gain.value = 0.18;

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2400, t);

      g.gain.setValueAtTime(0.0008, t);
      g.gain.linearRampToValueAtTime(0.115, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0008, t + n.dur);

      osc.connect(lp);
      overtone.connect(ovMix);
      ovMix.connect(lp);
      lp.connect(g);
      g.connect(dest);

      osc.onended = () => {
        osc.disconnect();
        overtone.disconnect();
        ovMix.disconnect();
        lp.disconnect();
        g.disconnect();
      };
      osc.start(t);
      overtone.start(t);
      osc.stop(t + n.dur + 0.01);
      overtone.stop(t + n.dur + 0.01);
    }
  }

  private triggerCabinHeartbeatPulse(time: number, intensity: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !Number.isFinite(time)) return;
    const safeInt = clamp(Number.isFinite(intensity) ? intensity : 0.4, 0.1, 1);
    const pulses: Array<{ offset: number; startF: number; endF: number; gain: number }> = [
      { offset: 0, startF: 64, endF: 38, gain: 0.072 * safeInt },
      { offset: 0.15, startF: 54, endF: 34, gain: 0.048 * safeInt },
    ];
    for (let i = 0; i < pulses.length; i++) {
      const p = pulses[i];
      const t = time + p.offset;
      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.startF, t);
      osc.frequency.exponentialRampToValueAtTime(p.endF, t + 0.095);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(140, t);
      g.gain.setValueAtTime(0.0008, t);
      g.gain.linearRampToValueAtTime(clamp(p.gain, 0.004, 0.09), t + 0.016);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.115);
      osc.connect(lp);
      lp.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        lp.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.13);
    }
  }

  private triggerPlasmaCracklePop(time: number, heat: number): void {
    const dest = this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.dropletNoiseBuf || !Number.isFinite(time)) return;
    const safeHeat = clamp(Number.isFinite(heat) ? heat : 0.3, 0.05, 1);
    const freq = 1550 + Math.random() * 2950;
    const peak = clamp(0.018 + safeHeat * 0.058, 0.008, 0.078);
    const pan = clamp((Math.random() * 2 - 1) * 0.82, -0.85, 0.85);
    const src = this.ctx.createBufferSource();
    src.buffer = this.dropletNoiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(freq, time);
    bp.Q.value = 3.2 + Math.random() * 2.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(peak, time);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 0.017);
    const panner = this.createPanner(this.ctx, pan);
    src.connect(bp);
    bp.connect(g);
    this.connectWithPan(g, panner, dest);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      g.disconnect();
      panner?.disconnect();
    };
    src.start(time);
  }

  private triggerVolcanicCinderCrackle(time: number, intensity: number): void {
    const dest = this.worldAmbienceBus ?? this.cabinBus ?? this.masterGain;
    if (!this.ctx || !dest || !this.dropletNoiseBuf || !Number.isFinite(time)) return;
    const safeInt = clamp(Number.isFinite(intensity) ? intensity : 0.3, 0.05, 1);
    const freq = 1950 + Math.random() * 2600;
    const peak = clamp(0.012 + safeInt * 0.028, 0.006, 0.042);
    const pan = clamp((Math.random() * 2 - 1) * 0.78, -0.85, 0.85);
    const src = this.ctx.createBufferSource();
    src.buffer = this.dropletNoiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(freq, time);
    bp.Q.value = 4.2 + Math.random() * 2.5;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0008, time);
    g.gain.linearRampToValueAtTime(peak, time + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 0.017);
    const panner = this.createPanner(this.ctx, pan);
    src.connect(bp);
    bp.connect(g);
    this.connectWithPan(g, panner, dest);
    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      g.disconnect();
      panner?.disconnect();
    };
    src.start(time);
  }

  /**
   * Escalating Apex Kinetic Chain & Sequence confirmation synth chime (rank 1..5).
   * Respects mute, pause, finite guards, cooldowns, and disconnects all one-shot nodes in `onended`.
   */
  public triggerSkillSequence(
    rank: number,
    label: string,
    timingGrade?: '' | 'CLEAN' | 'PERFECT'
  ): void {
    const headsetDest = this.headsetBus ?? this.masterGain;
    const cabinDest = this.cabinBus ?? this.masterGain;
    const bodyDest = this.aircraftAudioActive ? cabinDest : (this.worldAmbienceBus ?? headsetDest);
    if (
      !this.initialized ||
      !this.ctx ||
      !headsetDest ||
      !bodyDest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const time = this.ctx.currentTime;
    if (!Number.isFinite(time) || time - this.lastSkillSeqTime < 0.11) return;
    this.lastSkillSeqTime = time;

    const safeRank = clamp(Math.round(Number.isFinite(rank) ? rank : 1), 1, 5);
    const upper = (label || '').toUpperCase();
    const isPerfect = timingGrade === 'PERFECT';
    const isBigApex = upper.includes('ORBITAL') || upper.includes('GRAVITY');
    const isHydro = upper.includes('HYDRO') || upper.includes('SKIM');
    const isStrafe = upper.includes('STRAFE');
    // D minor pentatonic retro-synth scale matching Laminar-79's D Dorian palette
    const scale = [293.66, 349.23, 392.0, 440.0, 523.25, 587.33, 698.46, 783.99, 880.0, 1046.5];
    const baseIdx = safeRank - 1;
    const volScale = 0.085 + safeRank * 0.016;

    if (upper.includes('WHIP')) {
      // Crisp whip-crack transient on cabinBus (or worldAmbienceBus when exterior)
      const crackBuf = this.clapNoiseBuf ?? this.radioSquelchOpenBuf;
      if (crackBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = crackBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(3400, time);
        bp.frequency.exponentialRampToValueAtTime(680, time + 0.075);
        bp.Q.value = 3.2;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, time);
        g.gain.linearRampToValueAtTime(clamp(0.14 + safeRank * 0.015, 0.08, 0.22), time + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0008, time + 0.085);
        src.connect(bp);
        bp.connect(g);
        g.connect(bodyDest);
        src.onended = () => {
          src.disconnect();
          bp.disconnect();
          g.disconnect();
        };
        src.start(time);
      }
      // Subtle punch only if triggerApexWhipSnap didn't just punch inside the same frame window
      if (time - this.lastWhipSnapTime >= 0.08) {
        const p = this.ctx.createOscillator();
        const pg = this.ctx.createGain();
        p.type = 'triangle';
        p.frequency.setValueAtTime(175, time);
        p.frequency.exponentialRampToValueAtTime(68, time + 0.1);
        pg.gain.setValueAtTime(0.0008, time);
        pg.gain.linearRampToValueAtTime(0.09, time + 0.006);
        pg.gain.exponentialRampToValueAtTime(0.0008, time + 0.11);
        p.connect(pg);
        pg.connect(bodyDest);
        p.onended = () => {
          p.disconnect();
          pg.disconnect();
        };
        p.start(time);
        p.stop(time + 0.12);
      }
    } else if (isStrafe || isHydro) {
      // Crisp rising harmonic sweep for Snap-Strafe / Hydro-Skim Slingshot
      const sweep = this.ctx.createOscillator();
      const bp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      const fStart = scale[baseIdx];
      const fEnd = scale[Math.min(scale.length - 1, baseIdx + 4)] * 1.5;
      sweep.type = 'sawtooth';
      sweep.frequency.setValueAtTime(fStart, time);
      sweep.frequency.exponentialRampToValueAtTime(fEnd, time + 0.16);
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520, time);
      bp.frequency.exponentialRampToValueAtTime(isHydro ? 2600 : 2100, time + 0.18);
      bp.Q.value = 3.0;
      g.gain.setValueAtTime(0.0008, time);
      g.gain.linearRampToValueAtTime(clamp(volScale * 0.85, 0.05, 0.15), time + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0008, time + 0.22);
      sweep.connect(bp);
      bp.connect(g);
      g.connect(headsetDest);
      sweep.onended = () => {
        sweep.disconnect();
        bp.disconnect();
        g.disconnect();
      };
      sweep.start(time);
      sweep.stop(time + 0.24);

      if (isStrafe) {
        // Rising stereo air-slice sweep on cabinBus (or worldAmbienceBus when exterior)
        const airBuf = this.flapHydraulicBuf ?? this.waterSprayFoamBuf;
        if (airBuf) {
          const asrc = this.ctx.createBufferSource();
          asrc.buffer = airBuf;
          const abp = this.ctx.createBiquadFilter();
          abp.type = 'bandpass';
          abp.frequency.setValueAtTime(650, time);
          abp.frequency.exponentialRampToValueAtTime(3200, time + 0.18);
          abp.Q.value = 2.8;
          const ag = this.ctx.createGain();
          ag.gain.setValueAtTime(0.0008, time);
          ag.gain.linearRampToValueAtTime(0.145, time + 0.025);
          ag.gain.exponentialRampToValueAtTime(0.0008, time + 0.21);
          const apan = this.createPanner(this.ctx, -0.55);
          if (apan) {
            apan.pan.setValueAtTime(-0.55, time);
            apan.pan.linearRampToValueAtTime(0.55, time + 0.19);
          }
          asrc.connect(abp);
          abp.connect(ag);
          this.connectWithPan(ag, apan, bodyDest);
          asrc.onended = () => {
            asrc.disconnect();
            abp.disconnect();
            ag.disconnect();
            apan?.disconnect();
          };
          asrc.start(time);
        }
      } else if (isHydro) {
        // Resonant hydrodynamic water whoosh on cabinBus (or worldAmbienceBus when exterior)
        const bodyBuf = this.waterSplashBodyBuf ?? this.waterSprayFoamBuf;
        if (bodyBuf) {
          const wsrc = this.ctx.createBufferSource();
          wsrc.buffer = bodyBuf;
          const wbp = this.ctx.createBiquadFilter();
          wbp.type = 'bandpass';
          wbp.frequency.setValueAtTime(340, time);
          wbp.frequency.exponentialRampToValueAtTime(1480, time + 0.18);
          wbp.frequency.exponentialRampToValueAtTime(420, time + 0.36);
          wbp.Q.value = 2.4;
          const wg = this.ctx.createGain();
          wg.gain.setValueAtTime(0.0008, time);
          wg.gain.linearRampToValueAtTime(0.175, time + 0.045);
          wg.gain.exponentialRampToValueAtTime(0.0008, time + 0.39);
          wsrc.connect(wbp);
          wbp.connect(wg);
          wg.connect(bodyDest);
          wsrc.onended = () => {
            wsrc.disconnect();
            wbp.disconnect();
            wg.disconnect();
          };
          wsrc.start(time);
        }
      }
    }

    if (isBigApex) {
      // Booming retro brass-synth swell for GRAVITY SLINGSHOT / ORBITAL APEX
      const brassFreqs = [146.83, 220.0, 293.66]; // D3 + A3 + D4
      for (let i = 0; i < brassFreqs.length; i++) {
        const sub = this.ctx.createOscillator();
        const lp = this.ctx.createBiquadFilter();
        const sg = this.ctx.createGain();
        sub.type = i === 0 ? 'sawtooth' : 'triangle';
        sub.frequency.setValueAtTime(brassFreqs[i], time);
        if (i === 1) sub.detune.value = 4.5;
        if (i === 2) sub.detune.value = -4.5;
        lp.type = 'lowpass';
        lp.Q.value = 2.2;
        lp.frequency.setValueAtTime(260, time);
        lp.frequency.exponentialRampToValueAtTime(1920, time + 0.36);
        lp.frequency.exponentialRampToValueAtTime(640, time + 0.88);
        const peak = i === 0 ? 0.115 : i === 1 ? 0.075 : 0.055;
        sg.gain.setValueAtTime(0.0008, time);
        sg.gain.linearRampToValueAtTime(peak, time + 0.075);
        sg.gain.exponentialRampToValueAtTime(0.0008, time + 0.92);
        sub.connect(lp);
        lp.connect(sg);
        sg.connect(headsetDest);
        sub.onended = () => {
          sub.disconnect();
          lp.disconnect();
          sg.disconnect();
        };
        sub.start(time);
        sub.stop(time + 0.95);
      }
    }

    // Escalating pentatonic chord / chime scaled by rank 1..5
    const chordCount = isBigApex ? 4 : Math.min(3, 1 + Math.ceil(safeRank * 0.5));
    const stepDelay = isBigApex ? 0.055 : 0.036;
    const noteDur = isBigApex ? 0.62 : 0.28 + safeRank * 0.035;
    for (let i = 0; i < chordCount; i++) {
      const f = scale[Math.min(scale.length - 1, baseIdx + i * 2)];
      const t = time + i * stepDelay;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i === 0 && safeRank >= 4 ? 'sawtooth' : 'triangle';
      const lp = i === 0 && safeRank >= 4 ? this.ctx.createBiquadFilter() : null;
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.0008, t);
      g.gain.linearRampToValueAtTime(clamp(volScale / Math.sqrt(chordCount), 0.04, 0.13), t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0008, t + noteDur);
      if (lp) {
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(1850, t);
        osc.connect(lp);
        lp.connect(g);
      } else {
        osc.connect(g);
      }
      g.connect(headsetDest);
      osc.onended = () => {
        osc.disconnect();
        lp?.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + noteDur + 0.02);
    }

    // Golden sparkling harmonic overtone chord exclusively on PERFECT timing grade!
    if (isPerfect) {
      const sparkleFreqs = [1174.66, 1760.0, 2349.32, 2637.02]; // D6, A6, D7, E7 crystalline glint
      for (let i = 0; i < sparkleFreqs.length; i++) {
        const st = time + 0.018 + i * 0.026;
        const so = this.ctx.createOscillator();
        const sg = this.ctx.createGain();
        so.type = 'sine';
        so.frequency.setValueAtTime(sparkleFreqs[i], st);
        sg.gain.setValueAtTime(0.0008, st);
        sg.gain.linearRampToValueAtTime(clamp(0.062 - i * 0.008, 0.028, 0.068), st + 0.012);
        sg.gain.exponentialRampToValueAtTime(0.0008, st + 0.42);
        so.connect(sg);
        sg.connect(headsetDest);
        so.onended = () => {
          so.disconnect();
          sg.disconnect();
        };
        so.start(st);
        so.stop(st + 0.44);
      }
    }
  }

  /**
   * Awe-inspiring atmospheric-to-vacuum Karman breakout drop & cosmic harmonic chord swell.
   */
  public triggerKarmanBreakout(): void {
    const headsetDest = this.headsetBus ?? this.masterGain;
    const cabinDest = this.cabinBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !headsetDest ||
      !cabinDest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const time = this.ctx.currentTime;
    if (!Number.isFinite(time) || time - this.lastKarmanBreakoutTime < 1.5) return;
    this.lastKarmanBreakoutTime = time;

    // 1. Sub-bass pressure drop into orbital silence (cabinBus)
    const drop = this.ctx.createOscillator();
    const dg = this.ctx.createGain();
    drop.type = 'sine';
    drop.frequency.setValueAtTime(185, time);
    drop.frequency.exponentialRampToValueAtTime(38, time + 0.72);
    dg.gain.setValueAtTime(0.001, time);
    dg.gain.linearRampToValueAtTime(0.22, time + 0.05);
    dg.gain.exponentialRampToValueAtTime(0.0008, time + 0.85);
    drop.connect(dg);
    dg.connect(cabinDest);
    drop.onended = () => {
      drop.disconnect();
      dg.disconnect();
    };
    drop.start(time);
    drop.stop(time + 0.88);

    // 2. Filtered atmosphere-leaving air sweep down into vacuum hush (cabinBus)
    const airBuf = this.waterSprayFoamBuf ?? this.flapHydraulicBuf;
    if (airBuf) {
      const air = this.ctx.createBufferSource();
      air.buffer = airBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1850, time);
      bp.frequency.exponentialRampToValueAtTime(95, time + 0.5);
      bp.Q.value = 1.6;
      const ag = this.ctx.createGain();
      ag.gain.setValueAtTime(0.001, time);
      ag.gain.linearRampToValueAtTime(0.14, time + 0.04);
      ag.gain.exponentialRampToValueAtTime(0.0008, time + 0.51);
      air.connect(bp);
      bp.connect(ag);
      ag.connect(cabinDest);
      air.onended = () => {
        air.disconnect();
        bp.disconnect();
        ag.disconnect();
      };
      air.start(time);
    }

    // 3. Luminous D-major-9 vacuum chord blooming over 1.4s (headsetBus)
    const chord = [293.66, 369.99, 440.0, 587.33, 659.25];
    for (let i = 0; i < chord.length; i++) {
      const t = time + 0.14 + i * 0.06;
      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(chord[i], t);
      osc.frequency.exponentialRampToValueAtTime(chord[i] * 1.003, t + 1.25);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(480, t);
      lp.frequency.exponentialRampToValueAtTime(2200, t + 0.55);
      g.gain.setValueAtTime(0.0008, t);
      g.gain.linearRampToValueAtTime(0.072, t + 0.24);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 1.38);
      osc.connect(lp);
      lp.connect(g);
      g.connect(headsetDest);
      osc.onended = () => {
        osc.disconnect();
        lp.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 1.42);
    }
  }

  /**
   * Sleek Doppler-bandpass whoosh & crystalline chime when threading an arch, canyon gap, or spire gate.
   */
  public triggerArchThread(): void {
    const headsetDest = this.headsetBus ?? this.masterGain;
    const bodyDest =
      (this.aircraftAudioActive ? this.cabinBus : this.worldAmbienceBus) ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !headsetDest ||
      !bodyDest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const time = this.ctx.currentTime;
    if (!Number.isFinite(time) || time - this.lastArchThreadTime < 0.35) return;
    this.lastArchThreadTime = time;

    // 1. Stereo-swept Doppler air pass whoosh (cabinBus in aircraft, worldAmbienceBus otherwise)
    const whooshBuf = this.flapHydraulicBuf ?? this.waterSprayFoamBuf;
    if (whooshBuf) {
      const src = this.ctx.createBufferSource();
      src.buffer = whooshBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2450, time);
      bp.frequency.exponentialRampToValueAtTime(290, time + 0.23);
      bp.Q.value = 3.4;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(0.16, time + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0008, time + 0.24);
      const panner = this.createPanner(this.ctx, -0.72);
      if (panner) {
        panner.pan.setValueAtTime(-0.72, time);
        panner.pan.linearRampToValueAtTime(0.72, time + 0.22);
      }
      src.connect(bp);
      bp.connect(g);
      this.connectWithPan(g, panner, bodyDest);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
        panner?.disconnect();
      };
      src.start(time);
    }

    // 2. Crystalline Doppler-bent harmonic chime (headsetBus)
    const chime = this.ctx.createOscillator();
    const cg = this.ctx.createGain();
    chime.type = 'sine';
    chime.frequency.setValueAtTime(1318.51, time);
    chime.frequency.exponentialRampToValueAtTime(880.0, time + 0.19);
    cg.gain.setValueAtTime(0.0008, time);
    cg.gain.linearRampToValueAtTime(0.115, time + 0.014);
    cg.gain.exponentialRampToValueAtTime(0.0008, time + 0.34);
    chime.connect(cg);
    cg.connect(headsetDest);
    chime.onended = () => {
      chime.disconnect();
      cg.disconnect();
    };
    chime.start(time);
    chime.stop(time + 0.36);
  }

  /**
   * Continuously modulate reusable speeder synthesis layers on the dry `speederBus`.
   * Safely no-ops when AudioContext is suspended/unavailable; fades silently to 0 outside
   * active `'hoverboard'` / `'windsurf'` riding.
   */
  public setSpeederAudio(
    mode: VehicleMode,
    speedMs: number,
    boostLevel: number,
    carveLoad: number,
    onWater: boolean,
    foilActive: boolean,
    sailBillow: number
  ): void {
    if (mode !== 'aircraft') {
      const keepWorld =
        mode === 'on_foot' ||
        mode === 'hoverboard' ||
        mode === 'windsurf' ||
        (mode === 'boarding' && this.worldAmbienceActive);
      this.setAircraftAudioActive(false, keepWorld);
    }
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;

    if (
      this.muted ||
      this.paused ||
      mode === 'aircraft' ||
      mode === 'boarding' ||
      mode === 'on_foot'
    ) {
      this.safeSetTarget(this.hbHumGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.hbCarveGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.wsSailGain?.gain, 0.0001, now, 0.06);
      this.safeSetTarget(this.wsFoilGain?.gain, 0.0001, now, 0.06);
      return;
    }

    const speed = Number.isFinite(speedMs) ? Math.max(0, speedMs) : 0;
    const speedNorm = clamp(speed / 38, 0, 1);
    const boost = clamp(Number.isFinite(boostLevel) ? boostLevel : 0, 0, 1);
    const carve = clamp(Number.isFinite(carveLoad) ? Math.abs(carveLoad) : 0, 0, 1);
    const billow = clamp(Number.isFinite(sailBillow) ? Math.abs(sailBillow) : 0, 0, 1);

    if (mode === 'hoverboard') {
      const humBaseHz = 88 + speedNorm * 102 + boost * 56;
      this.safeSetTarget(this.hbHumOsc1?.frequency, humBaseHz, now, 0.06);
      this.safeSetTarget(this.hbHumOsc2?.frequency, humBaseHz * 1.5, now, 0.06);
      this.safeSetTarget(this.hbHumFilter?.frequency, 280 + speedNorm * 580 + boost * 620, now, 0.06);
      this.safeSetTarget(
        this.hbHumGain?.gain,
        clamp(0.032 + speedNorm * 0.055 + boost * 0.062, 0.0001, 0.16),
        now,
        0.07
      );

      this.safeSetTarget(
        this.hbCarveFilter?.frequency,
        360 + carve * 1240 + speedNorm * 420 + (onWater ? 260 : 0),
        now,
        0.05
      );
      this.safeSetTarget(this.hbCarveFilter?.Q, 2.2 + carve * 2.2, now, 0.06);
      this.safeSetTarget(
        this.hbCarveGain?.gain,
        clamp(speedNorm * 0.035 + carve * 0.11 + (onWater ? speedNorm * 0.03 : 0), 0.0001, 0.18),
        now,
        0.06
      );

      // Fade windsurf layers cleanly down when riding hoverboard
      this.safeSetTarget(this.wsSailGain?.gain, 0.0001, now, 0.07);
      this.safeSetTarget(this.wsFoilGain?.gain, 0.0001, now, 0.07);
    } else {
      // Windsurf mode: sail-wind whistle + hydrofoil water hiss / singing foil lift
      this.safeSetTarget(this.wsSailFilter?.frequency, 520 + billow * 1120 + speedNorm * 680, now, 0.07);
      this.safeSetTarget(this.wsSailFilter?.Q, 3.0 + billow * 2.6, now, 0.08);
      this.safeSetTarget(
        this.wsSailGain?.gain,
        clamp(0.015 + billow * 0.085 + speedNorm * 0.048 + boost * 0.03, 0.0001, 0.17),
        now,
        0.08
      );

      const waterPresence = onWater ? 1.0 : 0.25;
      const foilLift = foilActive ? 1.0 : 0.0;
      this.safeSetTarget(
        this.wsFoilFilter?.frequency,
        onWater ? 1500 + speedNorm * 2200 + foilLift * 550 : 620 + speedNorm * 900,
        now,
        0.06
      );
      this.safeSetTarget(this.wsFoilOsc?.frequency, 280 + speedNorm * 320 + boost * 90, now, 0.08);
      this.safeSetTarget(
        this.wsFoilGain?.gain,
        clamp(
          (speedNorm * 0.062 + foilLift * 0.048 + carve * 0.038) * waterPresence,
          0.0001,
          0.16
        ),
        now,
        0.07
      );

      // Fade hoverboard layers cleanly down when windsurfing
      this.safeSetTarget(this.hbHumGain?.gain, 0.0001, now, 0.07);
      this.safeSetTarget(this.hbCarveGain?.gain, 0.0001, now, 0.07);
    }
  }

  /**
   * Crisp ascending retro D-Dorian harmonic chime scaled by trick combo (`1..5`),
   * with an optional high-harmonic sparkle chord on manual/gate `PERFECT` tricks.
   */
  public playSpeederTrick(combo: number, isPerfect?: boolean): void {
    const dest = this.speederBus ?? this.headsetBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !dest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now) || now - this.lastSpeederTrickTime < 0.08) return;
    this.lastSpeederTrickTime = now;

    const safeCombo = clamp(Math.round(Number.isFinite(combo) ? combo : 1), 1, 5);
    const scale = [392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
    const startIdx = safeCombo - 1;
    const notes = safeCombo >= 4 ? 3 : 2;

    for (let i = 0; i < notes; i++) {
      const t = now + i * 0.045;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = i === notes - 1 && safeCombo >= 3 ? 'triangle' : 'sine';
      const freq = scale[Math.min(scale.length - 1, startIdx + i * 2)];
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.015, t + 0.16);
      g.gain.setValueAtTime(0.0008, t);
      g.gain.linearRampToValueAtTime(0.095 - i * 0.012, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 0.24 + i * 0.04);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.28 + i * 0.04);
    }

    if (isPerfect) {
      const sparkleFreqs = [1174.66, 1567.98, 2093.0];
      for (let i = 0; i < sparkleFreqs.length; i++) {
        const t = now + 0.03 + i * 0.028;
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = i === 1 ? 'triangle' : 'sine';
        const freq = sparkleFreqs[i];
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.008, t + 0.22);
        g.gain.setValueAtTime(0.0006, t);
        g.gain.linearRampToValueAtTime(0.048 - i * 0.009, t + 0.009);
        g.gain.exponentialRampToValueAtTime(0.0006, t + 0.28 + i * 0.035);
        osc.connect(g);
        g.connect(dest);
        osc.onended = () => {
          osc.disconnect();
          g.disconnect();
        };
        osc.start(t);
        osc.stop(t + 0.32 + i * 0.035);
      }
    }
  }

  /**
   * Tactile mount/dismount foley: pneumatic canopy hiss, magnetic boot clack, and sail snap.
   */
  public playMountFoley(direction: 'mount' | 'dismount', target: VehicleMode): void {
    const dest = this.speederBus ?? this.worldAmbienceBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !dest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now) || now - this.lastMountFoleyTime < 0.14) return;
    this.lastMountFoleyTime = now;

    // 1. Pneumatic canopy hiss
    const hissBuf = this.flapHydraulicBuf ?? this.waterSprayFoamBuf;
    if (hissBuf) {
      const src = this.ctx.createBufferSource();
      src.buffer = hissBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      if (direction === 'dismount') {
        bp.frequency.setValueAtTime(2100, now);
        bp.frequency.exponentialRampToValueAtTime(680, now + 0.22);
      } else {
        bp.frequency.setValueAtTime(720, now);
        bp.frequency.exponentialRampToValueAtTime(1950, now + 0.22);
      }
      bp.Q.value = 1.9;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.14, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.24);
      src.connect(bp);
      bp.connect(g);
      g.connect(dest);
      src.onended = () => {
        src.disconnect();
        bp.disconnect();
        g.disconnect();
      };
      src.start(now);
    }

    // 2. Magnetic boot clack
    const clackT = now + 0.09;
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(direction === 'mount' ? 190 : 145, clackT);
    osc.frequency.exponentialRampToValueAtTime(58, clackT + 0.075);
    og.gain.setValueAtTime(0.0008, clackT);
    og.gain.linearRampToValueAtTime(0.16, clackT + 0.005);
    og.gain.exponentialRampToValueAtTime(0.0008, clackT + 0.09);
    osc.connect(og);
    og.connect(dest);
    osc.onended = () => {
      osc.disconnect();
      og.disconnect();
    };
    osc.start(clackT);
    osc.stop(clackT + 0.11);

    // 3. Crisp Mylar sail snap when deploying or stowing windsurf rig
    if (target === 'windsurf' && this.clapNoiseBuf) {
      const snapT = now + 0.15;
      const sSrc = this.ctx.createBufferSource();
      sSrc.buffer = this.clapNoiseBuf;
      const sBp = this.ctx.createBiquadFilter();
      sBp.type = 'bandpass';
      sBp.frequency.setValueAtTime(1650, snapT);
      sBp.frequency.exponentialRampToValueAtTime(480, snapT + 0.08);
      sBp.Q.value = 1.6;
      const sGain = this.ctx.createGain();
      sGain.gain.setValueAtTime(0.001, snapT);
      sGain.gain.linearRampToValueAtTime(0.15, snapT + 0.006);
      sGain.gain.exponentialRampToValueAtTime(0.0008, snapT + 0.09);
      sSrc.connect(sBp);
      sBp.connect(sGain);
      sGain.connect(dest);
      sSrc.onended = () => {
        sSrc.disconnect();
        sBp.disconnect();
        sGain.disconnect();
      };
      sSrc.start(snapT);
    }
  }

  /**
   * Lightweight tactile 1979 cockpit hardware foley unified on the single AudioContext.
   * Routes dry through `headsetBus ?? masterGain`, calibrated relative to `masterGain = 0.32`.
   */
  public playCockpitFoley(kind: 'crt' | 'cwp_chime' | 'latch' | 'trim_up' | 'trim_down'): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !dest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;
    if (kind === 'latch') {
      const sinceLast = now - this.lastCockpitLatchFoleyTime;
      if (sinceLast >= 0 && sinceLast < 0.075) return;
      this.lastCockpitLatchFoleyTime = now;
    }

    if (kind === 'cwp_chime') {
      // Authentic 880 Hz -> 660 Hz Master Caution dual-chime for CWP BITE test
      const t1 = now;
      const osc1 = this.ctx.createOscillator();
      const g1 = this.ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(880, t1);
      g1.gain.setValueAtTime(0.001, t1);
      g1.gain.linearRampToValueAtTime(0.28, t1 + 0.01);
      g1.gain.exponentialRampToValueAtTime(0.0008, t1 + 0.11);
      osc1.connect(g1);
      g1.connect(dest);
      osc1.onended = () => {
        osc1.disconnect();
        g1.disconnect();
      };
      osc1.start(t1);
      osc1.stop(t1 + 0.12);

      const t2 = now + 0.13;
      const osc2 = this.ctx.createOscillator();
      const g2 = this.ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(660, t2);
      g2.gain.setValueAtTime(0.001, t2);
      g2.gain.linearRampToValueAtTime(0.28, t2 + 0.01);
      g2.gain.exponentialRampToValueAtTime(0.0008, t2 + 0.18);
      osc2.connect(g2);
      g2.connect(dest);
      osc2.onended = () => {
        osc2.disconnect();
        g2.disconnect();
      };
      osc2.start(t2);
      osc2.stop(t2 + 0.19);
    } else if (kind === 'crt') {
      // Crisp 1979 rotary CRT MFD switch click + subtle phosphor ping
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1420, now);
      osc.frequency.exponentialRampToValueAtTime(480, now + 0.028);
      g.gain.setValueAtTime(0.25, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.036);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.04);
    } else if (kind === 'latch') {
      // Solid mechanical throttle detent latch clunk
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(88, now + 0.045);
      g.gain.setValueAtTime(0.34, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.06);
    } else {
      // Crisp pitch-trim wheel detent click
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(kind === 'trim_up' ? 960 : 720, now);
      osc.frequency.exponentialRampToValueAtTime(kind === 'trim_up' ? 560 : 420, now + 0.022);
      g.gain.setValueAtTime(0.2, now);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.028);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.032);
    }
  }

  /**
   * Crisp procedural foley for on-foot Journeyman tools.
   * Electronic optics/pings route dry to `headsetBus`; mechanical/arc bursts route to `worldAmbienceBus`.
   */
  public playToolActionFoley(
    kind: 'scanner' | 'grapple_cast' | 'grapple_latch' | 'repair_weld' | 'rangefinder_lock'
  ): void {
    const headsetDest = this.headsetBus ?? this.masterGain;
    const worldDest = this.worldAmbienceBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !headsetDest ||
      !worldDest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;

    if (kind === 'scanner') {
      const since = now - this.lastToolScannerTime;
      if (since >= 0 && since < 0.25) return;
      this.lastToolScannerTime = now;

      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1180, now);
      osc.frequency.exponentialRampToValueAtTime(2360, now + 0.11);
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(0.18, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.14);
      osc.connect(g);
      g.connect(headsetDest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.15);

      const echoT = now + 0.095;
      const echoOsc = this.ctx.createOscillator();
      const echoG = this.ctx.createGain();
      echoOsc.type = 'sine';
      echoOsc.frequency.setValueAtTime(1760, echoT);
      echoOsc.frequency.exponentialRampToValueAtTime(1320, echoT + 0.12);
      echoG.gain.setValueAtTime(0.0008, echoT);
      echoG.gain.linearRampToValueAtTime(0.1, echoT + 0.01);
      echoG.gain.exponentialRampToValueAtTime(0.0008, echoT + 0.15);
      echoOsc.connect(echoG);
      echoG.connect(headsetDest);
      echoOsc.onended = () => {
        echoOsc.disconnect();
        echoG.disconnect();
      };
      echoOsc.start(echoT);
      echoOsc.stop(echoT + 0.16);

      const sweepBuf = this.flapHydraulicBuf ?? this.waterSprayFoamBuf;
      if (sweepBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = sweepBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1600, now);
        bp.frequency.exponentialRampToValueAtTime(620, now + 0.16);
        bp.Q.value = 2.2;
        const sg = this.ctx.createGain();
        sg.gain.setValueAtTime(0.0008, now);
        sg.gain.linearRampToValueAtTime(0.09, now + 0.015);
        sg.gain.exponentialRampToValueAtTime(0.0008, now + 0.17);
        src.connect(bp);
        bp.connect(sg);
        sg.connect(worldDest);
        src.onended = () => {
          src.disconnect();
          bp.disconnect();
          sg.disconnect();
        };
        src.start(now);
        src.stop(now + 0.18);
      }
    } else if (kind === 'grapple_cast') {
      const since = now - this.lastToolGrappleCastTime;
      if (since >= 0 && since < 0.15) return;
      this.lastToolGrappleCastTime = now;

      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(310, now);
      osc.frequency.exponentialRampToValueAtTime(96, now + 0.09);
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(0.2, now + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.11);
      osc.connect(g);
      g.connect(worldDest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.12);

      const hissBuf = this.flapHydraulicBuf ?? this.waterSprayFoamBuf;
      if (hissBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = hissBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(920, now);
        bp.frequency.exponentialRampToValueAtTime(2850, now + 0.13);
        bp.Q.value = 1.8;
        const sg = this.ctx.createGain();
        sg.gain.setValueAtTime(0.0008, now);
        sg.gain.linearRampToValueAtTime(0.22, now + 0.014);
        sg.gain.exponentialRampToValueAtTime(0.0008, now + 0.15);
        src.connect(bp);
        bp.connect(sg);
        sg.connect(worldDest);
        src.onended = () => {
          src.disconnect();
          bp.disconnect();
          sg.disconnect();
        };
        src.start(now);
        src.stop(now + 0.16);
      }
    } else if (kind === 'grapple_latch') {
      const since = now - this.lastToolGrappleLatchTime;
      if (since >= 0 && since < 0.12) return;
      this.lastToolGrappleLatchTime = now;

      const clank = this.ctx.createOscillator();
      const cg = this.ctx.createGain();
      clank.type = 'triangle';
      clank.frequency.setValueAtTime(420, now);
      clank.frequency.exponentialRampToValueAtTime(115, now + 0.065);
      cg.gain.setValueAtTime(0.0008, now);
      cg.gain.linearRampToValueAtTime(0.26, now + 0.004);
      cg.gain.exponentialRampToValueAtTime(0.0008, now + 0.08);
      clank.connect(cg);
      cg.connect(worldDest);
      clank.onended = () => {
        clank.disconnect();
        cg.disconnect();
      };
      clank.start(now);
      clank.stop(now + 0.09);

      const ring = this.ctx.createOscillator();
      const rg = this.ctx.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(1480, now);
      ring.frequency.exponentialRampToValueAtTime(1180, now + 0.09);
      rg.gain.setValueAtTime(0.0008, now);
      rg.gain.linearRampToValueAtTime(0.14, now + 0.005);
      rg.gain.exponentialRampToValueAtTime(0.0008, now + 0.1);
      ring.connect(rg);
      rg.connect(worldDest);
      ring.onended = () => {
        ring.disconnect();
        rg.disconnect();
      };
      ring.start(now);
      ring.stop(now + 0.11);

      const latchBuf = this.scrapeNoiseBuf ?? this.clapNoiseBuf ?? this.flapHydraulicBuf;
      if (latchBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = latchBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2200, now);
        bp.Q.value = 2.4;
        const sg = this.ctx.createGain();
        sg.gain.setValueAtTime(0.0008, now);
        sg.gain.linearRampToValueAtTime(0.18, now + 0.004);
        sg.gain.exponentialRampToValueAtTime(0.0008, now + 0.06);
        src.connect(bp);
        bp.connect(sg);
        sg.connect(worldDest);
        src.onended = () => {
          src.disconnect();
          bp.disconnect();
          sg.disconnect();
        };
        src.start(now);
        src.stop(now + 0.07);
      }
    } else if (kind === 'repair_weld') {
      const since = now - this.lastToolRepairWeldTime;
      if (since >= 0 && since < 0.16) return;
      this.lastToolRepairWeldTime = now;

      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(185, now);
      osc.frequency.linearRampToValueAtTime(240, now + 0.07);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(980, now);
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(0.11, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.085);
      osc.connect(lp);
      lp.connect(g);
      g.connect(worldDest);
      osc.onended = () => {
        osc.disconnect();
        lp.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.095);

      const arcBuf = this.scrapeNoiseBuf ?? this.dropletNoiseBuf ?? this.flapHydraulicBuf;
      if (arcBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = arcBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2600, now);
        bp.frequency.exponentialRampToValueAtTime(4400, now + 0.075);
        bp.Q.value = 2.6;
        const sg = this.ctx.createGain();
        sg.gain.setValueAtTime(0.0008, now);
        sg.gain.linearRampToValueAtTime(0.18, now + 0.005);
        sg.gain.exponentialRampToValueAtTime(0.0008, now + 0.085);
        src.connect(bp);
        bp.connect(sg);
        sg.connect(worldDest);
        src.onended = () => {
          src.disconnect();
          bp.disconnect();
          sg.disconnect();
        };
        src.start(now);
        src.stop(now + 0.095);
      }
    } else {
      // 'rangefinder_lock': crisp twin-pip optical lock beep on dry headsetBus
      const since = now - this.lastToolRangefinderLockTime;
      if (since >= 0 && since < 0.16) return;
      this.lastToolRangefinderLockTime = now;

      const osc1 = this.ctx.createOscillator();
      const g1 = this.ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(1567.98, now);
      g1.gain.setValueAtTime(0.0008, now);
      g1.gain.linearRampToValueAtTime(0.16, now + 0.004);
      g1.gain.exponentialRampToValueAtTime(0.0008, now + 0.042);
      osc1.connect(g1);
      g1.connect(headsetDest);
      osc1.onended = () => {
        osc1.disconnect();
        g1.disconnect();
      };
      osc1.start(now);
      osc1.stop(now + 0.05);

      const t2 = now + 0.048;
      const osc2 = this.ctx.createOscillator();
      const g2 = this.ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(2093.0, t2);
      g2.gain.setValueAtTime(0.0008, t2);
      g2.gain.linearRampToValueAtTime(0.18, t2 + 0.004);
      g2.gain.exponentialRampToValueAtTime(0.0008, t2 + 0.065);
      osc2.connect(g2);
      g2.connect(headsetDest);
      osc2.onended = () => {
        osc2.disconnect();
        g2.disconnect();
      };
      osc2.start(t2);
      osc2.stop(t2 + 0.075);
    }
  }

  /**
   * Course prop collision feedback: boost gate arpeggio, slalom buoy chime, rail spark, or wind pylon whoosh.
   */
  public playPropHit(kind: string): void {
    const dest = this.speederBus ?? this.headsetBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !dest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now) || now - this.lastPropHitTime < 0.05) return;
    this.lastPropHitTime = now;

    if (kind === 'boost_gate') {
      const arp = [293.66, 440.0, 587.33, 880.0];
      for (let i = 0; i < arp.length; i++) {
        const t = now + i * 0.036;
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = i === 0 ? 'sawtooth' : 'triangle';
        const lp = i === 0 ? this.ctx.createBiquadFilter() : null;
        osc.frequency.setValueAtTime(arp[i], t);
        g.gain.setValueAtTime(0.0008, t);
        g.gain.linearRampToValueAtTime(0.095, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.24);
        if (lp) {
          lp.type = 'lowpass';
          lp.frequency.setValueAtTime(1600, t);
          osc.connect(lp);
          lp.connect(g);
        } else {
          osc.connect(g);
        }
        g.connect(dest);
        osc.onended = () => {
          osc.disconnect();
          lp?.disconnect();
          g.disconnect();
        };
        osc.start(t);
        osc.stop(t + 0.27);
      }
    } else if (kind === 'slalom_buoy') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(783.99, now);
      osc.frequency.exponentialRampToValueAtTime(1046.5, now + 0.09);
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(0.1, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.24);
    } else if (kind === 'skim_rail') {
      const sparkBuf = this.scrapeNoiseBuf ?? this.clapNoiseBuf;
      if (sparkBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = sparkBuf;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2800, now);
        bp.frequency.exponentialRampToValueAtTime(4200, now + 0.14);
        bp.Q.value = 3.8;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(0.14, now + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 0.17);
        src.connect(bp);
        bp.connect(g);
        g.connect(dest);
        src.onended = () => {
          src.disconnect();
          bp.disconnect();
          g.disconnect();
        };
        src.start(now);
      }
      const ping = this.ctx.createOscillator();
      const pg = this.ctx.createGain();
      ping.type = 'triangle';
      ping.frequency.setValueAtTime(1174.66, now);
      ping.frequency.exponentialRampToValueAtTime(880.0, now + 0.12);
      pg.gain.setValueAtTime(0.0008, now);
      pg.gain.linearRampToValueAtTime(0.07, now + 0.008);
      pg.gain.exponentialRampToValueAtTime(0.0008, now + 0.15);
      ping.connect(pg);
      pg.connect(dest);
      ping.onended = () => {
        ping.disconnect();
        pg.disconnect();
      };
      ping.start(now);
      ping.stop(now + 0.17);
    } else if (kind === 'wind_pylon') {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.14);
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(0.09, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.28);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.3);
    } else {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(659.25, now);
      g.gain.setValueAtTime(0.0008, now);
      g.gain.linearRampToValueAtTime(0.08, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.16);
      osc.connect(g);
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
      };
      osc.start(now);
      osc.stop(now + 0.18);
    }
  }

  /**
   * Bespoke secret discovery harmonic triad pitched to the site's `scannerFreqHz`.
   * Routes dry to `headsetBus` (or `masterGain`) so it stays crisp across aircraft,
   * on-foot, speeder, and underwater modes, and safely no-ops in headless Node.
   */
  public playSecretDiscoveryChord(freqHz?: number): void {
    const dest = this.headsetBus ?? this.masterGain;
    if (
      !this.initialized ||
      !this.ctx ||
      !dest ||
      this.ctx.state !== 'running' ||
      this.muted ||
      this.paused
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return;

    const rootHz =
      freqHz !== undefined && Number.isFinite(freqHz) && freqHz > 0
        ? clamp(freqHz, 160, 1400)
        : 440;
    const triadRatios = [1.0, 1.25, 1.5];
    const peakGains = [0.085, 0.068, 0.062];

    for (let i = 0; i < triadRatios.length; i++) {
      const t = now + i * 0.032;
      const noteHz = rootHz * triadRatios[i];
      const decaySec = 1.15 + i * 0.1;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const lp = i === 0 ? this.ctx.createBiquadFilter() : null;

      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(noteHz, t);
      osc.frequency.exponentialRampToValueAtTime(noteHz * 1.0025, t + decaySec * 0.85);

      g.gain.setValueAtTime(0.0006, t);
      g.gain.linearRampToValueAtTime(peakGains[i], t + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0006, t + decaySec);

      if (lp) {
        lp.type = 'lowpass';
        lp.Q.value = 2.6;
        lp.frequency.setValueAtTime(clamp(rootHz * 4.5, 320, 12000), t);
        lp.frequency.exponentialRampToValueAtTime(clamp(rootHz * 2.1, 240, 8000), t + decaySec);
        osc.connect(lp);
        lp.connect(g);
      } else {
        osc.connect(g);
      }
      g.connect(dest);
      osc.onended = () => {
        osc.disconnect();
        lp?.disconnect();
        g.disconnect();
      };
      osc.start(t);
      osc.stop(t + decaySec + 0.04);
    }
  }

  /**
   * Idempotently stop/disconnect persistent speeder synthesis nodes and close AudioContext.
   */
  public dispose(): void {
    const allSources = new Set<AudioScheduledSourceNode>();
    for (let i = 0; i < this.trackedSources.length; i++) allSources.add(this.trackedSources[i]);
    for (let i = 0; i < this.speederPersistentSources.length; i++) {
      allSources.add(this.speederPersistentSources[i]);
    }
    for (let i = 0; i < this.choirOscs.length; i++) allSources.add(this.choirOscs[i]);
    const nonSpeederOscs: Array<OscillatorNode | null> = [
      this.lockOsc,
      this.groundEffectOsc,
      this.ridgeHowlOsc,
      this.calderaSubOsc,
      this.gStressOsc1,
      this.gStressOsc2,
      this.waveriderOsc1,
      this.waveriderOsc2,
      this.agsmStrainOsc,
      this.stallShakerOsc,
      this.turbineOsc1,
      this.turbineOsc2,
      this.auroraOsc1,
      this.auroraOsc2,
      this.auroraOsc3,
    ];
    for (let i = 0; i < nonSpeederOscs.length; i++) {
      const osc = nonSpeederOscs[i];
      if (osc) allSources.add(osc);
    }

    for (const src of allSources) {
      try {
        if (typeof src.stop === 'function') src.stop();
      } catch {
        // Ignore already-stopped sources during shutdown.
      }
      try {
        src.disconnect();
      } catch {
        // Ignore already-disconnected sources.
      }
    }
    this.trackedSources.length = 0;
    this.speederPersistentSources.length = 0;
    this.choirOscs.length = 0;

    const allNodes = new Set<AudioNode>();
    for (let i = 0; i < this.trackedNodes.length; i++) allNodes.add(this.trackedNodes[i]);
    for (let i = 0; i < this.speederPersistentNodes.length; i++) {
      allNodes.add(this.speederPersistentNodes[i]);
    }
    const nonSpeederNodes: Array<AudioNode | null> = [
      this.compressor,
      this.masterGain,
      this.cabinBus,
      this.worldAmbienceBus,
      this.glocMuffleFilter,
      this.headsetBus,
      this.bassFilter,
      this.choirGain,
      this.lockGain,
      this.wakeFilterL,
      this.wakeFilterR,
      this.wakePannerL,
      this.wakePannerR,
      this.wakeGain,
      this.buffetFilter,
      this.buffetGain,
      this.groundEffectFilter,
      this.groundEffectGain,
      this.venturiFilter,
      this.ridgeHowlFilterL,
      this.ridgeHowlFilterR,
      this.ridgeHowlPannerL,
      this.ridgeHowlPannerR,
      this.ridgeHowlToneGain,
      this.venturiGain,
      this.calderaSubFilter,
      this.calderaBoilFilter,
      this.calderaPanner,
      this.calderaGain,
      this.flapRushFilter,
      this.flapRushGain,
      this.valvePan,
      this.gStressNoiseFilter,
      this.gStressToneFilter,
      this.gStressGain,
      this.waveriderFilter,
      this.waveriderNoiseFilter,
      this.waveriderGain,
      this.agsmStrainFilter,
      this.agsmStrainGain,
      this.reentryRoarFilter,
      this.reentryCrackleFilter,
      this.reentryGain,
      this.o2BreathFilter,
      this.o2BreathGain,
      this.gSuitFilter,
      this.gSuitGain,
      this.stallShakerGain,
      this.windFilter,
      this.windSheenFilterL,
      this.windSheenFilterR,
      this.windSheenPannerL,
      this.windSheenPannerR,
      this.windGain,
      this.turbineHarmMix,
      this.turbineFilter,
      this.turbineGain,
      this.volcanicSubFilter,
      this.volcanicMidFilter,
      this.volcanicGain,
      this.auroraPadFilter,
      this.auroraWindFilter,
      this.auroraPanner,
      this.auroraGain,
      this.waterfallLowFilter,
      this.waterfallMidFilter,
      this.waterfallPanner,
      this.waterfallGain,
      this.biomeTexFilter,
      this.biomeTexPanner,
      this.biomeTexGain,
      this.avionicsGain,
    ];
    for (let i = 0; i < nonSpeederNodes.length; i++) {
      const node = nonSpeederNodes[i];
      if (node) allNodes.add(node);
    }
    for (const node of allNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    }
    this.trackedNodes.length = 0;
    this.speederPersistentNodes.length = 0;

    this.compressor = null;
    this.masterGain = null;
    this.cabinBus = null;
    this.worldAmbienceBus = null;
    this.glocMuffleFilter = null;
    this.headsetBus = null;
    this.bassFilter = null;
    this.choirGain = null;
    this.lockGain = null;
    this.lockOsc = null;
    this.wakeFilterL = null;
    this.wakeFilterR = null;
    this.wakePannerL = null;
    this.wakePannerR = null;
    this.wakeGain = null;
    this.buffetFilter = null;
    this.buffetGain = null;
    this.groundEffectOsc = null;
    this.groundEffectFilter = null;
    this.groundEffectGain = null;
    this.venturiFilter = null;
    this.ridgeHowlFilterL = null;
    this.ridgeHowlFilterR = null;
    this.ridgeHowlPannerL = null;
    this.ridgeHowlPannerR = null;
    this.ridgeHowlOsc = null;
    this.ridgeHowlToneGain = null;
    this.venturiGain = null;
    this.calderaSubFilter = null;
    this.calderaBoilFilter = null;
    this.calderaSubOsc = null;
    this.calderaPanner = null;
    this.calderaGain = null;
    this.flapRushFilter = null;
    this.flapRushGain = null;
    this.valvePan = null;
    this.gStressNoiseFilter = null;
    this.gStressToneFilter = null;
    this.gStressOsc1 = null;
    this.gStressOsc2 = null;
    this.gStressGain = null;
    this.waveriderOsc1 = null;
    this.waveriderOsc2 = null;
    this.waveriderFilter = null;
    this.waveriderNoiseFilter = null;
    this.waveriderGain = null;
    this.agsmStrainFilter = null;
    this.agsmStrainOsc = null;
    this.agsmStrainGain = null;
    this.reentryRoarFilter = null;
    this.reentryCrackleFilter = null;
    this.reentryGain = null;
    this.o2BreathFilter = null;
    this.o2BreathGain = null;
    this.gSuitFilter = null;
    this.gSuitGain = null;
    this.stallShakerOsc = null;
    this.stallShakerGain = null;
    this.windFilter = null;
    this.windSheenFilterL = null;
    this.windSheenFilterR = null;
    this.windSheenPannerL = null;
    this.windSheenPannerR = null;
    this.windGain = null;
    this.turbineOsc1 = null;
    this.turbineOsc2 = null;
    this.turbineHarmMix = null;
    this.turbineFilter = null;
    this.turbineGain = null;
    this.lastTurbineTier = null;
    this.volcanicSubFilter = null;
    this.volcanicMidFilter = null;
    this.volcanicGain = null;
    this.auroraOsc1 = null;
    this.auroraOsc2 = null;
    this.auroraOsc3 = null;
    this.auroraPadFilter = null;
    this.auroraWindFilter = null;
    this.auroraPanner = null;
    this.auroraGain = null;
    this.waterfallLowFilter = null;
    this.waterfallMidFilter = null;
    this.waterfallPanner = null;
    this.waterfallGain = null;
    this.biomeTexFilter = null;
    this.biomeTexPanner = null;
    this.biomeTexGain = null;
    this.avionicsGain = null;
    this.aircraftAudioActive = true;
    this.aircraftAudioSilenced = false;
    this.worldAmbienceActive = false;
    this.exteriorUnderwaterCutoffHz = 20000;

    this.speederBus = null;
    this.hbHumOsc1 = null;
    this.hbHumOsc2 = null;
    this.hbHumFilter = null;
    this.hbHumGain = null;
    this.hbCarveFilter = null;
    this.hbCarveGain = null;
    this.wsSailFilter = null;
    this.wsSailGain = null;
    this.wsFoilFilter = null;
    this.wsFoilOsc = null;
    this.wsFoilGain = null;

    this.journeyman.dispose();

    if (this.ctx && typeof this.ctx.close === 'function' && this.ctx.state !== 'closed') {
      try {
        void this.ctx.close();
      } catch {
        // Ignore teardown failures in headless/mocked environments.
      }
    }
    this.ctx = null;
    this.initialized = false;
  }
}
