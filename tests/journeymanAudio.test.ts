import { describe, expect, it, vi } from 'vitest';
import {
  FOOTSTEP_ALTERNATE_PAN,
  JourneymanAudioEngine,
  MAX_AUDIO_FREQ_HZ,
  MIN_AUDIO_GAIN,
  SCANNER_BEAR_PAN_MAX,
  SURFACE_FOOTSTEP_RECIPES,
  WALL_RUN_PAN_MAGNITUDE,
  computeCavernFactor,
  type InteractableCueKind,
} from '../src/audio/journeymanAudio';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { ALL_SURFACE_MATERIALS } from '../src/sim/vehicleMode';
import { FrameGovernor } from '../src/perf/frameGovernor';
import { triggerHapticPulse, type HapticPulseKind } from '../src/perf/haptics';

interface ParamCall {
  op: 'set' | 'target' | 'lin' | 'exp' | 'cancel';
  value: number;
  time: number;
}

interface MockAudioParam {
  value: number;
  calls: ParamCall[];
  setValueAtTime: (value: number, startTime: number) => void;
  setTargetAtTime: (target: number, startTime: number, timeConstant: number) => void;
  linearRampToValueAtTime: (value: number, endTime: number) => void;
  exponentialRampToValueAtTime: (value: number, endTime: number) => void;
  cancelScheduledValues: (cancelTime: number) => void;
}

interface MockAudioNode {
  kind: string;
  id: number;
  connections: MockAudioNode[];
  disconnected: boolean;
  connect: (dest: MockAudioNode) => MockAudioNode;
  disconnect: () => void;
  onended: (() => void) | null;
  gain?: MockAudioParam;
  frequency?: MockAudioParam;
  Q?: MockAudioParam;
  pan?: MockAudioParam;
  type?: string;
  buffer?: unknown;
  loop?: boolean;
  startTimes?: number[];
  stopTimes?: number[];
  started?: boolean;
  stopped?: boolean;
  start?: (when?: number) => void;
  stop?: (when?: number) => void;
  threshold?: MockAudioParam;
  knee?: MockAudioParam;
  ratio?: MockAudioParam;
  attack?: MockAudioParam;
  release?: MockAudioParam;
}

function createMockAudioContext(options: { minimal?: boolean } = {}) {
  let nextId = 1;
  const nodes: MockAudioNode[] = [];
  let buffersCreated = 0;
  let closed = false;

  const makeParam = (initial = 0): MockAudioParam => {
    const param: MockAudioParam = {
      value: initial,
      calls: [],
      setValueAtTime(value: number, time: number) {
        this.value = value;
        this.calls.push({ op: 'set', value, time });
      },
      setTargetAtTime(value: number, time: number) {
        this.value = value;
        this.calls.push({ op: 'target', value, time });
      },
      linearRampToValueAtTime(value: number, time: number) {
        this.calls.push({ op: 'lin', value, time });
      },
      exponentialRampToValueAtTime(value: number, time: number) {
        this.calls.push({ op: 'exp', value, time });
      },
      cancelScheduledValues(time: number) {
        this.calls.push({ op: 'cancel', value: 0, time });
      },
    };
    return param;
  };

  const makeNode = (kind: string, extra: Partial<MockAudioNode> = {}): MockAudioNode => {
    const node: MockAudioNode = {
      kind,
      id: nextId++,
      connections: [],
      disconnected: false,
      onended: null,
      connect(dest: MockAudioNode) {
        this.connections.push(dest);
        return dest;
      },
      disconnect() {
        this.disconnected = true;
      },
      ...extra,
    };
    nodes.push(node);
    return node;
  };

  const ctx = {
    state: 'running' as AudioContextState,
    sampleRate: 48000,
    currentTime: 10.0,
    destination: makeNode('destination'),
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => {
      closed = true;
      return Promise.resolve();
    }),
    createGain: () => makeNode('gain', { gain: makeParam(1) }),
    createBiquadFilter: () =>
      makeNode('biquad', {
        type: 'lowpass',
        frequency: makeParam(800),
        Q: makeParam(1),
        gain: makeParam(0),
      }),
    createOscillator: () => {
      const startTimes: number[] = [];
      const stopTimes: number[] = [];
      return makeNode('oscillator', {
        type: 'sine',
        frequency: makeParam(440),
        startTimes,
        stopTimes,
        started: false,
        stopped: false,
        start(when = 0) {
          this.started = true;
          startTimes.push(when);
        },
        stop(when = 0) {
          this.stopped = true;
          stopTimes.push(when);
        },
      });
    },
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      buffersCreated += 1;
      const chData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (c: number) => chData[c],
      };
    },
    createBufferSource: () => {
      const startTimes: number[] = [];
      const stopTimes: number[] = [];
      return makeNode('bufferSource', {
        buffer: null,
        loop: false,
        startTimes,
        stopTimes,
        started: false,
        stopped: false,
        start(when = 0) {
          this.started = true;
          startTimes.push(when);
        },
        stop(when = 0) {
          this.stopped = true;
          stopTimes.push(when);
        },
      });
    },
  } as Record<string, unknown>;

  if (!options.minimal) {
    ctx.createStereoPanner = () => makeNode('panner', { pan: makeParam(0) });
    ctx.createConvolver = () => makeNode('convolver', { buffer: null });
    ctx.createDynamicsCompressor = () =>
      makeNode('compressor', {
        threshold: makeParam(-12),
        knee: makeParam(16),
        ratio: makeParam(4),
        attack: makeParam(0.004),
        release: makeParam(0.16),
      });
  }

  return {
    ctx: ctx as unknown as AudioContext,
    nodes,
    getBuffersCreated: () => buffersCreated,
    isClosed: () => closed,
    setTime: (t: number) => {
      (ctx as { currentTime: number }).currentTime = t;
    },
    canReach: (start: MockAudioNode, target: MockAudioNode): boolean => {
      const seen = new Set<MockAudioNode>();
      const stack = [start];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === target) return true;
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const next of cur.connections) stack.push(next);
      }
      return false;
    },
  };
}

describe('JourneymanAudioEngine (D9)', () => {
  it('1. Operates safely with null AudioContext and unavailable window.AudioContext in Node', () => {
    const engine = new JourneymanAudioEngine(null);
    expect(engine.isReady()).toBe(false);
    expect(engine.unlock()).toBe(false);

    for (const kind of ALL_SURFACE_MATERIALS) {
      engine.triggerFootstep(kind, 0.9, true, true);
      engine.triggerFootstep(kind, 0.7, false, false);
    }
    engine.triggerWallRunTap(-1, 0.9);
    engine.triggerWallRunTap(1, 0.9);
    engine.triggerVaultSlap();
    engine.triggerLandingImpact(-8.5, 'rock', false);
    engine.triggerLandingImpact(-12, 'water', true);
    engine.triggerHydraulicGear(true);
    engine.triggerHydraulicGear(false);
    engine.triggerMachBoom();
    engine.triggerVhfCarrierPop();
    engine.update(
      {
        speedMs: Number.NaN,
        flowFactor: Number.POSITIVE_INFINITY,
        cavernFactor: -1,
        maxQFactor: 4,
        reentryHeat: Number.NaN,
        scanner: {
          active: true,
          signalStrength: 0.9,
          bearingCone: 'LEFT',
        },
      },
      Number.NaN
    );
    engine.update({ carrierReacquired: true }, 1 / 60);
    engine.setMuted(true);
    engine.setMasterGain(0.5);
    expect(engine.getTelemetry().stepCount).toBe(18);
    expect(engine.getTelemetry().wallTapCount).toBe(2);
    expect(engine.getTelemetry().machBoomCount).toBe(1);
    expect(engine.getTelemetry().vhfCarrierPopCount).toBe(2);
    expect(Number.isFinite(engine.getTelemetry().windFreqHz)).toBe(true);

    // Idempotent dispose
    engine.dispose();
    engine.dispose();
    expect(engine.isReady()).toBe(false);
  });

  it('2. Wires persistent WebAudio graph with dry headset bypass of cavernConvolver and cleans up one-shots', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    expect(engine.isReady()).toBe(true);

    const convolvers = mock.nodes.filter((n) => n.kind === 'convolver');
    expect(convolvers.length).toBe(1);
    const convolver = convolvers[0];
    expect(convolver.buffer).toBeTruthy();

    // All 4 procedural noise buffers + 1 stereo cavern IR buffer built once
    expect(mock.getBuffersCreated()).toBe(5);
    const initNodeCount = mock.nodes.length;

    // VHF carrier pop must strictly bypass cavernConvolver (sealed dry radio path)
    engine.triggerVhfCarrierPop(0.9);
    const popNodes = mock.nodes.slice(initNodeCount);
    expect(popNodes.length).toBeGreaterThanOrEqual(6);
    const popSources = popNodes.filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
    expect(popSources.length).toBe(3); // RF click + squelch tail + lock chirp
    for (const s of popSources) {
      expect(mock.canReach(s, convolver)).toBe(false);
      expect(mock.canReach(s, mock.ctx.destination as unknown as MockAudioNode)).toBe(true);
      expect(typeof s.onended).toBe('function');
      s.onended?.();
      expect(s.disconnected).toBe(true);
    }

    // Minimal mock without StereoPanner / Convolver / DynamicsCompressor must still run cleanly
    const minimalMock = createMockAudioContext({ minimal: true });
    const minEngine = new JourneymanAudioEngine(minimalMock.ctx);
    expect(minEngine.isReady()).toBe(true);
    minEngine.triggerFootstep('ice', 0.8, true, true);
    minEngine.triggerWallRunTap(-1, 0.9);
    minEngine.triggerMachBoom();
    minEngine.triggerVhfCarrierPop();
    minEngine.update({ cavernFactor: 0.7, scannerActive: true, scannerSignalStrength: 0.8, scannerBearingCone: 'RIGHT' }, 0.5);
    minEngine.dispose();
    engine.dispose();
    // External AudioContext is NOT closed by dispose()
    expect(mock.isClosed()).toBe(false);
  });

  it('staggers grip, release and spring contacts and cleans up one-shots', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    for (const [kind, speed] of [['grip', 9], ['release', NaN], ['spring', 64]] as const) {
      const start = mock.nodes.length;
      engine.triggerTraversalContact(kind, speed);
      const sources = mock.nodes.slice(start).filter(n => n.started);
      expect(sources.length).toBe(kind === 'release' ? 2 : 3);
      const starts = sources.map(n => n.startTimes![0]);
      if (kind !== 'release') expect(Math.max(...starts)).toBeGreaterThan(Math.min(...starts));
      for (const source of sources) {
        expect(source.stopTimes![0]).toBeGreaterThan(source.startTimes![0]);
        source.onended!();
        expect(source.disconnected).toBe(true);
      }
    }
    engine.setMuted(true);
    const count = mock.nodes.length;
    engine.triggerTraversalContact('grip', 10);
    expect(mock.nodes).toHaveLength(count);
    engine.dispose();
  });

  it('3. Stereo wall-run tap panning is strictly -0.72 (left wall) and +0.72 (right wall)', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);

    const beforeLeft = mock.nodes.length;
    engine.triggerWallRunTap(-1, 0.9);
    const leftPanners = mock.nodes.slice(beforeLeft).filter((n) => n.kind === 'panner');
    expect(leftPanners.length).toBeGreaterThanOrEqual(3);
    for (const p of leftPanners) {
      expect(p.pan?.value).toBeCloseTo(-WALL_RUN_PAN_MAGNITUDE, 6);
      expect(p.pan?.value).toBeCloseTo(-0.72, 6);
    }
    expect(engine.getTelemetry().lastWallTapPan).toBeCloseTo(-0.72, 6);

    const beforeRight = mock.nodes.length;
    engine.triggerWallRunTap(1, 0.9);
    const rightPanners = mock.nodes.slice(beforeRight).filter((n) => n.kind === 'panner');
    expect(rightPanners.length).toBeGreaterThanOrEqual(3);
    for (const p of rightPanners) {
      expect(p.pan?.value).toBeCloseTo(WALL_RUN_PAN_MAGNITUDE, 6);
      expect(p.pan?.value).toBeCloseTo(0.72, 6);
    }
    expect(engine.getTelemetry().lastWallTapPan).toBeCloseTo(0.72, 6);
    engine.dispose();
  });

  it('4. Covers all 9 SurfaceMaterialKind recipes with distinct spectral signatures, L/R pan, and wetBoot overlay', () => {
    expect(ALL_SURFACE_MATERIALS).toHaveLength(9);
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);

    const labels = new Set<string>();
    const signatures = new Set<string>();

    for (const kind of ALL_SURFACE_MATERIALS) {
      const recipe = SURFACE_FOOTSTEP_RECIPES[kind];
      expect(recipe).toBeDefined();
      expect(recipe.kind).toBe(kind);
      labels.add(recipe.label);
      signatures.add(
        `${recipe.noiseBufferKind}:${recipe.filterType}:${recipe.noiseFreqHz}:${recipe.bodyFreqHz}:${recipe.decaySec}:${recipe.toneType ?? 'none'}`
      );

      const startIdx = mock.nodes.length;
      engine.triggerFootstep(kind, 0.85, false, true);
      const dryStepNodes = mock.nodes.slice(startIdx);
      const drySources = dryStepNodes.filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
      const dryPanners = dryStepNodes.filter((n) => n.kind === 'panner');
      expect(drySources.length).toBeGreaterThanOrEqual(2);
      for (const p of dryPanners) {
        expect(p.pan?.value).toBeCloseTo(-FOOTSTEP_ALTERNATE_PAN, 6);
      }

      // Wet boot overlay adds extra splash noise burst + suction pop oscillator
      const wetStartIdx = mock.nodes.length;
      engine.triggerFootstep(kind, 0.85, true, false);
      const wetStepNodes = mock.nodes.slice(wetStartIdx);
      const wetSources = wetStepNodes.filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
      const wetPanners = wetStepNodes.filter((n) => n.kind === 'panner');
      expect(wetSources.length).toBe(drySources.length + 2);
      for (const p of wetPanners) {
        expect(p.pan?.value).toBeCloseTo(FOOTSTEP_ALTERNATE_PAN, 6);
      }
    }

    expect(labels.size).toBe(9);
    expect(signatures.size).toBe(9);
    engine.dispose();
  });

  it('5. Differentiates vault slap, landing impact (clean roll vs slam + water splash), and hydraulic gear', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);

    const v0 = mock.nodes.length;
    engine.triggerVaultSlap();
    expect(mock.nodes.slice(v0).filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator').length).toBe(3);

    const rollStart = mock.nodes.length;
    engine.triggerLandingImpact(-10, 'rock', true);
    const rollOscPeak = Math.max(
      ...mock.nodes
        .slice(rollStart)
        .filter((n) => n.kind === 'gain')
        .flatMap((n) => n.gain?.calls.filter((c) => c.op === 'lin').map((c) => c.value) ?? [])
    );

    const slamStart = mock.nodes.length;
    engine.triggerLandingImpact(-10, 'rock', false);
    const slamOscPeak = Math.max(
      ...mock.nodes
        .slice(slamStart)
        .filter((n) => n.kind === 'gain')
        .flatMap((n) => n.gain?.calls.filter((c) => c.op === 'lin').map((c) => c.value) ?? [])
    );
    expect(slamOscPeak).toBeGreaterThan(rollOscPeak);

    const waterLandStart = mock.nodes.length;
    engine.triggerLandingImpact(-9, 'water', false);
    expect(
      mock.nodes.slice(waterLandStart).filter((n) => n.kind === 'bufferSource').length
    ).toBeGreaterThanOrEqual(3);

    // Hydraulic gear deploy sweeps filter UP; retract sweeps filter DOWN
    const deployStart = mock.nodes.length;
    engine.triggerHydraulicGear(true);
    const deploySweep = mock.nodes
      .slice(deployStart)
      .filter((n) => n.kind === 'biquad')
      .find((n) => n.frequency?.calls.some((c) => c.op === 'exp'));
    expect(deploySweep).toBeDefined();
    const dStart = deploySweep!.frequency!.calls.find((c) => c.op === 'set')!.value;
    const dEnd = deploySweep!.frequency!.calls.find((c) => c.op === 'exp')!.value;
    expect(dEnd).toBeGreaterThan(dStart);

    const retractStart = mock.nodes.length;
    engine.triggerHydraulicGear(false);
    const retractSweep = mock.nodes
      .slice(retractStart)
      .filter((n) => n.kind === 'biquad')
      .find((n) => n.frequency?.calls.some((c) => c.op === 'exp'));
    expect(retractSweep).toBeDefined();
    const rStart = retractSweep!.frequency!.calls.find((c) => c.op === 'set')!.value;
    const rEnd = retractSweep!.frequency!.calls.find((c) => c.op === 'exp')!.value;
    expect(rEnd).toBeLessThan(rStart);
    engine.dispose();
  });

  it('6. Mach boom emits dual-shock N-wave sub-bass crack and VHF squelch auto-triggers on rising edge', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);

    const boomStart = mock.nodes.length;
    engine.triggerMachBoom(1.0);
    const boomNodes = mock.nodes.slice(boomStart);
    const subOscs = boomNodes.filter((n) => n.kind === 'oscillator');
    expect(subOscs.length).toBe(2); // bow shock + tail shock
    const t0 = subOscs[0].startTimes![0];
    const t1 = subOscs[1].startTimes![0];
    expect(t1 - t0).toBeCloseTo(0.088, 3);
    // Both sub-bass drops sweep downward cleanly
    for (const osc of subOscs) {
      const fStart = osc.frequency!.calls.find((c) => c.op === 'set')!.value;
      const fEnd = osc.frequency!.calls.find((c) => c.op === 'exp')!.value;
      expect(fStart).toBeLessThan(150);
      expect(fEnd).toBeLessThan(40);
    }

    // Rising-edge carrierReacquired inside update() triggers squelch pop exactly once
    expect(engine.getTelemetry().vhfCarrierPopCount).toBe(0);
    engine.update({ carrierReacquired: true }, 1 / 60);
    expect(engine.getTelemetry().vhfCarrierPopCount).toBe(1);
    engine.update({ carrierReacquired: true }, 1 / 60);
    expect(engine.getTelemetry().vhfCarrierPopCount).toBe(1);
    engine.update({ carrierReacquired: false }, 1 / 60);
    engine.update({ carrierReacquired: true }, 1 / 60);
    expect(engine.getTelemetry().vhfCarrierPopCount).toBe(2);
    engine.dispose();
  });

  it('7. Modulates continuous beds (flow wind, cavern wet/dry, Max-Q, vacuum, reentry, VHF static, scanner)', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);

    // Calm atmosphere
    engine.update({ speedMs: 0, flowFactor: 0, cavernFactor: 0, maxQFactor: 0, reentryHeat: 0 }, 1 / 60);
    const calmWind = engine.getTelemetry().windGain;
    const calmFreq = engine.getTelemetry().windFreqHz;
    const calmWet = engine.getTelemetry().reverbWetGain;
    const calmDry = engine.getTelemetry().dryGain;
    expect(calmWind).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vacuumGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().reentryGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vhfStaticGain).toBe(MIN_AUDIO_GAIN);

    // High-speed Runner's Flow inside cavern + Max-Q stress
    engine.update({ speedMs: 16, flowFactor: 0.9, cavernFactor: 0.95, maxQFactor: 0.85 }, 0.1);
    expect(engine.getTelemetry().windGain).toBeGreaterThan(calmWind);
    expect(engine.getTelemetry().windFreqHz).toBeGreaterThan(calmFreq + 800);
    expect(engine.getTelemetry().reverbWetGain).toBeGreaterThan(calmWet + 0.5);
    expect(engine.getTelemetry().dryGain).toBeLessThan(calmDry);
    expect(engine.getTelemetry().maxQGain).toBeGreaterThan(0.05);

    // Vacuum silences aerodynamic wind-rush and engages internal conduction hum
    engine.update({ speedMs: 500, flowFactor: 1, inVacuum: true }, 1 / 60);
    expect(engine.getTelemetry().windGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vacuumGain).toBeGreaterThan(0.1);

    // Reentry plasma roar + VHF blackout RF static
    engine.update({ reentryHeatFactor: 0.85, isVhfBlackout: true }, 1 / 60);
    expect(engine.getTelemetry().reentryGain).toBeGreaterThan(0.2);
    expect(engine.getTelemetry().vhfStaticGain).toBeGreaterThan(0.15);

    // Passive Harmonic Resonance Scanner stereo pan + pulse rate scaling + head yaw rotation
    const scannerPanner = mock.nodes.find((n) => n.kind === 'panner')!;
    const scannerFilter = mock.nodes.filter((n) => n.kind === 'biquad')[5];

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.9, bearingCone: 'LEFT', resonanceFreqHz: 528 },
        headYawRad: 0,
      },
      0.2
    );
    expect(scannerPanner.pan?.value).toBeCloseTo(-SCANNER_BEAR_PAN_MAX, 5);
    const fastRate = engine.getTelemetry().scannerPulseRateHz;
    expect(engine.getTelemetry().scannerPulseCount).toBeGreaterThanOrEqual(1);

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.2, bearingCone: 'RIGHT', resonanceFreqHz: 528 },
        headYawRad: 0,
      },
      0.01
    );
    expect(scannerPanner.pan?.value).toBeCloseTo(SCANNER_BEAR_PAN_MAX, 5);
    expect(engine.getTelemetry().scannerPulseRateHz).toBeLessThan(fastRate);

    // AHEAD brighter than BEHIND; head turned +90° left shifts AHEAD into RIGHT ear
    engine.update(
      {
        scanner: { active: true, signalStrength: 0.5, bearingCone: 'AHEAD', resonanceFreqHz: 440 },
        headYawRad: 0,
      },
      0.01
    );
    const aheadFilter = scannerFilter.frequency!.value;
    expect(scannerPanner.pan?.value).toBeCloseTo(0, 5);

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.5, bearingCone: 'BEHIND', resonanceFreqHz: 440 },
        headYawRad: 0,
      },
      0.01
    );
    const behindFilter = scannerFilter.frequency!.value;
    expect(behindFilter).toBeLessThan(aheadFilter);

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.5, bearingCone: 'AHEAD', resonanceFreqHz: 440 },
        headYawRad: Math.PI / 2,
      },
      0.01
    );
    expect(scannerPanner.pan?.value).toBeCloseTo(SCANNER_BEAR_PAN_MAX, 5);

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.5, bearingCone: 'NONE', resonanceFreqHz: 440 },
      },
      1.0
    );
    expect(engine.getTelemetry().scannerPulseRateHz).toBe(0);
    engine.dispose();
  });

  it('8. update() performs zero node/buffer allocations across 1000 ticks and reuses telemetry snapshot', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);

    const nodesBefore = mock.nodes.length;
    const buffersBefore = mock.getBuffersCreated();
    const telemetryRef = engine.getTelemetry();

    const state = {
      speedMs: 14,
      flowFactor: 0.8,
      cavernFactor: 0.4,
      maxQFactor: 0.6,
      reentryHeat: 0.55,
      isVhfBlackout: true,
      scannerActive: true,
      scannerSignalStrength: 0.75,
      scannerBearingCone: 'LEFT' as const,
      scannerResonanceFreqHz: 480,
      headYawRad: 0.25,
    };

    for (let i = 0; i < 1000; i++) {
      mock.setTime(10 + i * (1 / 60));
      engine.update(state, 1 / 60);
    }

    expect(mock.nodes.length).toBe(nodesBefore);
    expect(mock.getBuffersCreated()).toBe(buffersBefore);
    expect(engine.getTelemetry()).toBe(telemetryRef);
    expect(telemetryRef.scannerPulseCount).toBeGreaterThan(50);
    engine.dispose();
  });

  it('9. Prevents double-rotated scanner panning, paused unmute spikes, and computes cavernFactor reverb wetness', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    const scannerPanner = mock.nodes.find((n) => n.kind === 'panner')!;

    // Cumulative world yaw +90 deg passed in headYawRad MUST be ignored when scannerLookYawRad=0 or scannerYawAlreadyApplied=true
    engine.update(
      {
        scanner: { active: true, signalStrength: 0.8, bearingCone: 'AHEAD', resonanceFreqHz: 528 },
        headYawRad: Math.PI / 2,
        scannerLookYawRad: 0,
      },
      0.01
    );
    expect(scannerPanner.pan?.value).toBeCloseTo(0, 5);

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.8, bearingCone: 'LEFT', resonanceFreqHz: 528 },
        headYawRad: Math.PI / 2,
        scannerYawAlreadyApplied: true,
      },
      0.01
    );
    expect(scannerPanner.pan?.value).toBeCloseTo(-SCANNER_BEAR_PAN_MAX, 5);

    engine.update(
      {
        scanner: { active: true, signalStrength: 0.8, bearingCone: 'RIGHT', resonanceFreqHz: 528 },
        headYawRad: -Math.PI / 2,
        scannerYawAlreadyApplied: true,
      },
      0.01
    );
    expect(scannerPanner.pan?.value).toBeCloseTo(SCANNER_BEAR_PAN_MAX, 5);

    // Paused forceMuted=true MUST NEVER invoke setMuted(false) even if state.muted is false
    engine.setMuted(true);
    const muteSpy = vi.spyOn(engine, 'setMuted');
    engine.update({ muted: false, speedMs: 12 }, 1 / 60, true);
    expect(muteSpy).not.toHaveBeenCalledWith(false);
    expect(engine.isMuted()).toBe(true);
    muteSpy.mockRestore();

    // computeCavernFactor & cavernOverride drive reverbWetGain > 0.25 inside arch/overhang/cenote
    const cavern = computeCavernFactor(0.4, 0.55, 0.6);
    expect(cavern).toBeCloseTo(0.55, 5);
    expect(computeCavernFactor(0, 0, 0.8)).toBeCloseTo(0.68, 5);
    engine.update({ cavernFactor: 0 }, 1 / 60, false, cavern);
    expect(engine.getTelemetry().reverbWetGain).toBeGreaterThan(0.25);

    engine.dispose();
  });

  it('10. Modulates zero-GC 9-surface slide scrape bed with distinct spectral routing and cleans up one-shot triggerSlideScrape', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    const nodesAfterInit = mock.nodes.length;
    const buffersAfterInit = mock.getBuffersCreated();
    const slideFilter = mock.nodes.filter((n) => n.kind === 'biquad')[6];
    expect(slideFilter).toBeDefined();

    // Zero node/buffer allocations across all 9 surfaces at two speeds
    const signatures = new Set<string>();
    for (const kind of ALL_SURFACE_MATERIALS) {
      const recipe = SURFACE_FOOTSTEP_RECIPES[kind];
      engine.setSlideScrape(true, kind, 4.0);
      const lowFreq = engine.getTelemetry().slideFreqHz;
      const lowGain = engine.getTelemetry().slideGain;
      expect(engine.getTelemetry().slideActive).toBe(true);
      expect(engine.getTelemetry().lastSlideSurface).toBe(kind);
      expect(lowGain).toBeGreaterThan(MIN_AUDIO_GAIN);

      engine.setSlideScrape(true, kind, 14.0);
      const highFreq = engine.getTelemetry().slideFreqHz;
      const highGain = engine.getTelemetry().slideGain;
      expect(highFreq).toBeGreaterThan(lowFreq);
      expect(highGain).toBeGreaterThan(lowGain);
      expect(slideFilter.type).toBe(recipe.filterType);

      signatures.add(`${recipe.noiseBufferKind}:${slideFilter.type}:${Math.round(highFreq)}:${recipe.noiseQ}`);
    }
    expect(signatures.size).toBe(9);
    expect(mock.nodes.length).toBe(nodesAfterInit);
    expect(mock.getBuffersCreated()).toBe(buffersAfterInit);

    // Turning off or dropping speed below threshold silences bed cleanly
    engine.setSlideScrape(false, 'ice', 12.0);
    expect(engine.getTelemetry().slideActive).toBe(false);
    expect(engine.getTelemetry().slideGain).toBe(MIN_AUDIO_GAIN);

    engine.setSlideScrape(true, 'snow', 0.1);
    expect(engine.getTelemetry().slideActive).toBe(false);
    expect(engine.getTelemetry().slideGain).toBe(MIN_AUDIO_GAIN);

    // Muting while sliding immediately clamps slideGain to MIN_AUDIO_GAIN
    engine.setSlideScrape(true, 'obsidian', 11.0);
    expect(engine.getTelemetry().slideGain).toBeGreaterThan(MIN_AUDIO_GAIN);
    engine.setMuted(true);
    expect(engine.getTelemetry().slideGain).toBe(MIN_AUDIO_GAIN);
    engine.setMuted(false);

    // One-shot triggerSlideScrape creates a sweep with clean onended disposal
    const beforeTrigger = mock.nodes.length;
    engine.triggerSlideScrape('ice', 10.0, 0.25);
    expect(engine.getTelemetry().slideTriggerCount).toBe(1);
    const triggerNodes = mock.nodes.slice(beforeTrigger);
    const sources = triggerNodes.filter((n) => n.kind === 'bufferSource');
    expect(sources.length).toBe(1);
    expect(typeof sources[0].onended).toBe('function');
    sources[0].onended?.();
    for (const node of triggerNodes) {
      expect(node.disconnected).toBe(true);
    }

    // Also safe when unattached (null AudioContext)
    const nullEngine = new JourneymanAudioEngine(null);
    nullEngine.setSlideScrape(true, 'salt', 8.0);
    nullEngine.triggerSlideScrape('dock', 9.0);
    expect(nullEngine.getTelemetry().lastSlideSurface).toBe('dock');
    expect(nullEngine.getTelemetry().slideTriggerCount).toBe(1);
    nullEngine.dispose();

    engine.dispose();
    expect(engine.getTelemetry().slideActive).toBe(false);
    expect(engine.getTelemetry().slideGain).toBe(MIN_AUDIO_GAIN);
  });

  it('11. Triggers dry binaural RCS solenoid+nitrogen puff with onended cleanup and modulates zero-GC RCS hiss bed', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    const convolver = mock.nodes.find((n) => n.kind === 'convolver')!;
    const nodesAfterInit = mock.nodes.length;
    const buffersAfterInit = mock.getBuffersCreated();

    // One-shot triggerRcsPuff: solenoid triangle click + highpass seat snap + bandpass nitrogen hiss
    engine.triggerRcsPuff(-0.72, 0.95);
    expect(mock.getBuffersCreated()).toBe(buffersAfterInit);
    expect(engine.getTelemetry().rcsPuffCount).toBe(1);
    expect(engine.getTelemetry().lastRcsPan).toBeCloseTo(-0.72, 6);
    const puffNodes = mock.nodes.slice(nodesAfterInit);
    const puffSources = puffNodes.filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
    const puffPanners = puffNodes.filter((n) => n.kind === 'panner');
    expect(puffSources.length).toBe(3);
    expect(puffPanners.length).toBe(3);
    for (const p of puffPanners) {
      expect(p.pan?.value).toBeCloseTo(-0.72, 6);
    }
    for (const s of puffSources) {
      expect(mock.canReach(s, convolver)).toBe(false);
      expect(mock.canReach(s, mock.ctx.destination as unknown as MockAudioNode)).toBe(true);
      expect(typeof s.onended).toBe('function');
      s.onended?.();
      expect(s.disconnected).toBe(true);
    }
    for (const node of puffNodes) {
      expect(node.disconnected).toBe(true);
    }

    // Clamp extreme/non-finite panX inputs safely
    engine.triggerRcsPuff(2.5, 1.0);
    expect(engine.getTelemetry().lastRcsPan).toBe(1);
    engine.triggerRcsPuff(Number.NaN, 0.8);
    expect(engine.getTelemetry().lastRcsPan).toBe(0);

    // Zero-GC continuous hiss bed modulation
    const nodesBeforeBed = mock.nodes.length;
    const buffersBeforeBed = mock.getBuffersCreated();
    engine.setRcsJetLevel(0.25, -0.6);
    const lowGain = engine.getTelemetry().rcsJetGain;
    expect(engine.getTelemetry().rcsJetActive).toBe(true);
    expect(engine.getTelemetry().rcsJetPan).toBeCloseTo(-0.6, 6);
    expect(lowGain).toBeGreaterThan(MIN_AUDIO_GAIN);

    engine.setRcsJetLevel(0.95, 0.72);
    const highGain = engine.getTelemetry().rcsJetGain;
    expect(highGain).toBeGreaterThan(lowGain);
    expect(engine.getTelemetry().rcsJetPan).toBeCloseTo(0.72, 6);

    const rcsFilter = mock.nodes.filter((n) => n.kind === 'biquad')[7];
    const rcsPanner = mock.nodes.filter((n) => n.kind === 'panner')[1];
    expect(rcsFilter).toBeDefined();
    expect(rcsPanner).toBeDefined();
    expect(rcsPanner.pan?.value).toBeCloseTo(0.72, 6);
    expect(mock.canReach(rcsPanner, convolver)).toBe(false);

    // Repeated modulation creates zero nodes/buffers
    for (let i = 0; i < 120; i++) {
      engine.setRcsJetLevel(Math.abs(Math.sin(i * 0.1)), Math.cos(i * 0.1));
    }
    expect(mock.nodes.length).toBe(nodesBeforeBed);
    expect(mock.getBuffersCreated()).toBe(buffersBeforeBed);

    // Low level & mute clamp cleanly to MIN_AUDIO_GAIN
    engine.setRcsJetLevel(0.005, 0);
    expect(engine.getTelemetry().rcsJetActive).toBe(false);
    expect(engine.getTelemetry().rcsJetGain).toBe(MIN_AUDIO_GAIN);

    engine.setRcsJetLevel(0.8, 0.4);
    expect(engine.getTelemetry().rcsJetGain).toBeGreaterThan(MIN_AUDIO_GAIN);
    engine.setMuted(true);
    expect(engine.getTelemetry().rcsJetGain).toBe(MIN_AUDIO_GAIN);
    engine.setMuted(false);

    // Safe with minimal mock (no StereoPanner / Convolver) and null AudioContext
    const minimalMock = createMockAudioContext({ minimal: true });
    const minEngine = new JourneymanAudioEngine(minimalMock.ctx);
    minEngine.triggerRcsPuff(-0.5, 0.7);
    minEngine.setRcsJetLevel(0.6, 0.5);
    expect(minEngine.getTelemetry().rcsPuffCount).toBe(1);
    expect(minEngine.getTelemetry().rcsJetActive).toBe(true);
    minEngine.dispose();

    const nullEngine = new JourneymanAudioEngine(null);
    nullEngine.triggerRcsPuff(0.4, 0.9);
    nullEngine.setRcsJetLevel(0.5, -0.3);
    expect(nullEngine.getTelemetry().rcsPuffCount).toBe(1);
    expect(nullEngine.getTelemetry().rcsJetLevel).toBeCloseTo(0.5, 6);
    nullEngine.dispose();

    engine.dispose();
    expect(engine.getTelemetry().rcsJetActive).toBe(false);
    expect(engine.getTelemetry().rcsJetLevel).toBe(0);
    expect(engine.getTelemetry().rcsJetGain).toBe(MIN_AUDIO_GAIN);
  });

  it('12. Drives smooth underwater low-pass muffle and bubble bed only when underwaterDepthM > 0.1', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    const convolver = mock.nodes.find((n) => n.kind === 'convolver')!;
    const waterMuffleFilter = mock.nodes.filter((n) => n.kind === 'biquad')[8];
    const bubbleFilter = mock.nodes.filter((n) => n.kind === 'biquad')[9];
    expect(waterMuffleFilter).toBeDefined();
    expect(bubbleFilter).toBeDefined();
    expect(waterMuffleFilter.type).toBe('lowpass');
    expect(waterMuffleFilter.frequency?.value).toBe(MAX_AUDIO_FREQ_HZ);
    expect(bubbleFilter.type).toBe('bandpass');
    expect(mock.canReach(bubbleFilter, convolver)).toBe(false);
    expect(mock.getBuffersCreated()).toBe(5);

    const nodesAfterInit = mock.nodes.length;
    const buffersAfterInit = mock.getBuffersCreated();

    // undefined / 0 / <= 0.1 / NaN / negative remain strictly dry with ZERO param calls on muffle/bubble nodes
    for (const depth of [undefined, 0, -2, 0.05, 0.1, Number.NaN]) {
      engine.update({ underwaterDepthM: depth, speedMs: 8 }, 1 / 60);
      expect(engine.getTelemetry().underwaterActive).toBe(false);
      expect(engine.getTelemetry().underwaterMuffleFreqHz).toBe(MAX_AUDIO_FREQ_HZ);
      expect(engine.getTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);
    }
    expect(waterMuffleFilter.frequency?.calls.length).toBe(0);
    expect(bubbleFilter.frequency?.calls.length).toBe(0);

    // Shallow submersion (0.5m) engages muffle + bubble bed smoothly
    engine.update({ underwaterDepthM: 0.5, speedMs: 4 }, 1 / 60);
    const shallowCutoff = engine.getTelemetry().underwaterMuffleFreqHz;
    const shallowBubble = engine.getTelemetry().underwaterBubbleGain;
    expect(engine.getTelemetry().underwaterActive).toBe(true);
    expect(shallowCutoff).toBeLessThan(2000);
    expect(shallowBubble).toBeGreaterThan(MIN_AUDIO_GAIN);
    expect(waterMuffleFilter.frequency?.calls.length).toBeGreaterThan(0);

    // Deeper submersion (4.5m) lowers cutoff further and boosts bubble bed
    engine.update({ underwaterDepthM: 4.5, speedMs: 4 }, 0.25);
    const deepCutoff = engine.getTelemetry().underwaterMuffleFreqHz;
    expect(deepCutoff).toBeLessThan(shallowCutoff);
    expect(deepCutoff).toBeCloseTo(280, 0);
    expect(engine.getTelemetry().underwaterBubbleGain).toBeGreaterThan(shallowBubble * 0.7);

    // Surfacing back to 0 restores dry 20kHz cutoff & silences bubble bed
    engine.update({ underwaterDepthM: 0 }, 1 / 60);
    expect(engine.getTelemetry().underwaterActive).toBe(false);
    expect(engine.getTelemetry().underwaterMuffleFreqHz).toBe(MAX_AUDIO_FREQ_HZ);
    expect(engine.getTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);
    expect(waterMuffleFilter.frequency?.value).toBe(MAX_AUDIO_FREQ_HZ);

    // Subsequent dry frame issues zero extra muffle param calls
    const muffleCallsAfterSurface = waterMuffleFilter.frequency!.calls.length;
    engine.update({ underwaterDepthM: 0 }, 1 / 60);
    expect(waterMuffleFilter.frequency!.calls.length).toBe(muffleCallsAfterSurface);

    expect(mock.nodes.length).toBe(nodesAfterInit);
    expect(mock.getBuffersCreated()).toBe(buffersAfterInit);

    // Muting while submerged clamps bubble gain cleanly
    engine.update({ underwaterDepthM: 2.0 }, 1 / 60);
    expect(engine.getTelemetry().underwaterBubbleGain).toBeGreaterThan(MIN_AUDIO_GAIN);
    engine.setMuted(true);
    expect(engine.getTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);
    engine.setMuted(false);

    engine.dispose();
    expect(engine.getTelemetry().underwaterActive).toBe(false);
    expect(engine.getTelemetry().underwaterMuffleFreqHz).toBe(MAX_AUDIO_FREQ_HZ);
    expect(engine.getTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);
  });

  it('13. Triggers distinct interactable cues (bronze tidal_bell chord + bespoke world voices) with onended cleanup and DiscoSynth forwarding', () => {
    const mock = createMockAudioContext();
    const engine = new JourneymanAudioEngine(mock.ctx);
    const kinds: readonly InteractableCueKind[] = [
      'tidal_bell',
      'alpine_windsock',
      'solar_relay',
      'biome_cairn',
      'gravity_monolith',
      'aurora_beacon_tuner',
      'biolum_flora',
      'ice_core_beacon',
      'generic',
    ];
    const signatures = new Set<string>();

    for (const kind of kinds) {
      const startIdx = mock.nodes.length;
      engine.triggerInteractableCue(kind);
      const cueNodes = mock.nodes.slice(startIdx);
      const sources = cueNodes.filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
      const oscs = cueNodes.filter((n) => n.kind === 'oscillator');
      expect(sources.length).toBeGreaterThanOrEqual(3);
      expect(engine.getTelemetry().lastInteractableCueKind).toBe(kind);

      if (kind === 'tidal_bell' || kind === 'aurora_beacon_tuner') {
        expect(oscs.length).toBe(4);
      } else if (kind === 'gravity_monolith') {
        // Deep low-G harmonic swell: fundamental <= 60 Hz
        const minFreq = Math.min(...oscs.map((o) => o.frequency?.calls[0]?.value ?? o.frequency?.value ?? 999));
        expect(oscs.length).toBe(3);
        expect(minFreq).toBeLessThanOrEqual(60);
      } else if (kind === 'biolum_flora') {
        // Liquid resonant chime includes an upward pitch-bend droplet
        const firstOsc = oscs[0];
        const fStart = firstOsc.frequency!.calls.find((c) => c.op === 'set')!.value;
        const fEnd = firstOsc.frequency!.calls.find((c) => c.op === 'exp')!.value;
        expect(oscs.length).toBe(3);
        expect(fEnd).toBeGreaterThan(fStart);
      } else if (kind === 'ice_core_beacon') {
        // Glacial crystal ping: high pure crystalline partials >= 1 kHz
        const minFreq = Math.min(...oscs.map((o) => o.frequency?.calls[0]?.value ?? o.frequency?.value ?? 0));
        expect(oscs.length).toBe(3);
        expect(minFreq).toBeGreaterThanOrEqual(1000);
      }

      const freqs = oscs.map((o) => Math.round(o.frequency?.calls[0]?.value ?? o.frequency?.value ?? 0));
      signatures.add(`${kind}:${freqs.join(',')}`);

      for (const s of sources) {
        expect(typeof s.onended).toBe('function');
        s.onended?.();
        expect(s.disconnected).toBe(true);
      }
      for (const node of cueNodes) {
        expect(node.disconnected).toBe(true);
      }
    }

    expect(signatures.size).toBe(9);
    expect(engine.getTelemetry().interactableCueCount).toBe(9);

    // Safe under null AudioContext and forwarded via DiscoSynthAudio
    const nullEngine = new JourneymanAudioEngine(null);
    nullEngine.triggerInteractableCue('tidal_bell');
    expect(nullEngine.getTelemetry().interactableCueCount).toBe(1);
    expect(nullEngine.getTelemetry().lastInteractableCueKind).toBe('tidal_bell');
    nullEngine.dispose();

    const synth = new DiscoSynthAudio();
    expect(typeof synth.triggerInteractableCue).toBe('function');
    synth.triggerInteractableCue('solar_relay');
    expect(synth.getJourneymanAudioTelemetry().interactableCueCount).toBe(1);
    expect(synth.getJourneymanAudioTelemetry().lastInteractableCueKind).toBe('solar_relay');
    synth.dispose();

    engine.dispose();
  });

  it('14. Applies exterior underwater cutoff to DiscoSynthAudio glocMuffleFilter in both updateJourneymanAudio and updateWorldAmbience when !aircraftAudioActive', () => {
    const mock = createMockAudioContext();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const synth = new DiscoSynthAudio();
    try {
      (globalThis as { window?: unknown }).window = {
        AudioContext: function MockAudioContext() {
          return mock.ctx;
        },
      };
      synth.unlock();
      const glocMuffleFilter = mock.nodes.find((n) => n.kind === 'biquad');
      expect(glocMuffleFilter).toBeDefined();
      expect(glocMuffleFilter!.type).toBe('lowpass');
      expect(glocMuffleFilter!.frequency!.value).toBe(20000);

      // While aircraftAudioActive is true, updateJourneymanAudio must not overwrite glocMuffleFilter.
      const callsBeforeAircraft = glocMuffleFilter!.frequency!.calls.length;
      synth.updateJourneymanAudio({ underwaterDepthM: 4.5, speedMs: 3 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.calls.length).toBe(callsBeforeAircraft);

      // Switch to exterior world ambience (!aircraftAudioActive).
      synth.setWorldAmbienceActive(true);
      synth.setAircraftAudioActive(false, true);

      // Deep submersion (> 4.1m) drives cutoff down to ~280 Hz (< 500 Hz) and stays muffled after updateWorldAmbience().
      const emptySignals = {
        playerAirspeed: 3,
        simTime: 10,
      } as Parameters<DiscoSynthAudio['updateWorldAmbience']>[0];
      synth.updateJourneymanAudio({ underwaterDepthM: 4.5, speedMs: 3 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.value).toBeLessThan(500);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);

      synth.updateWorldAmbience(emptySignals);
      expect(glocMuffleFilter!.frequency!.value).toBeLessThan(500);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);

      // Shallow submersion (0.5m) sits between 280 Hz and 1600 Hz.
      synth.updateJourneymanAudio({ underwaterDepthM: 0.5, speedMs: 2 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.value).toBeGreaterThan(500);
      expect(glocMuffleFilter!.frequency!.value).toBeLessThan(1600);
      synth.updateWorldAmbience(emptySignals);
      expect(glocMuffleFilter!.frequency!.value).toBeLessThan(1600);

      // Boundary/dry depths restore transparent 20000 Hz on both update paths.
      for (const depth of [0.1, 0, -1, Number.NaN, undefined]) {
        synth.updateJourneymanAudio({ underwaterDepthM: depth, speedMs: 2 }, 1 / 60);
        expect(glocMuffleFilter!.frequency!.value).toBe(20000);
        synth.updateWorldAmbience(emptySignals);
        expect(glocMuffleFilter!.frequency!.value).toBe(20000);
      }

      // Returning to aircraft resets tracked exterior cutoff so re-exit starts dry at 20000 Hz.
      synth.updateJourneymanAudio({ underwaterDepthM: 4.5, speedMs: 2 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.value).toBeLessThan(500);
      synth.setAircraftAudioActive(true);
      synth.setAircraftAudioActive(false, true);
      expect(glocMuffleFilter!.frequency!.value).toBe(20000);
    } finally {
      synth.dispose();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('15. Preserves exterior underwater muffle across pause/unpause and syncs surfacing changes made while paused', () => {
    const mock = createMockAudioContext();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const synth = new DiscoSynthAudio();
    try {
      (globalThis as { window?: unknown }).window = {
        AudioContext: function MockAudioContext() {
          return mock.ctx;
        },
      };
      synth.unlock();
      const masterGain = mock.nodes.find((n) => n.kind === 'gain');
      const glocMuffleFilter = mock.nodes.find((n) => n.kind === 'biquad');
      const worldAmbienceBus = mock.nodes.filter((n) => n.kind === 'gain')[2];
      expect(masterGain).toBeDefined();
      expect(glocMuffleFilter).toBeDefined();
      expect(worldAmbienceBus).toBeDefined();

      const emptySignals = {
        playerAirspeed: 2,
        simTime: 10,
      } as Parameters<DiscoSynthAudio['updateWorldAmbience']>[0];

      // Enter exterior mode and dive deep so muffle drops to ~280 Hz and bubbles engage.
      synth.setWorldAmbienceActive(true);
      synth.setAircraftAudioActive(false, true);
      synth.updateJourneymanAudio({ underwaterDepthM: 4.5, speedMs: 2.5 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);
      expect(synth.getJourneymanAudioTelemetry().underwaterActive).toBe(true);
      expect(synth.getJourneymanAudioTelemetry().underwaterBubbleGain).toBeGreaterThan(MIN_AUDIO_GAIN);

      // Pause while submerged: master/worldAmbience/bubble mute, muffle stays submerged.
      synth.setPaused(true);
      expect(masterGain!.gain!.value).toBe(0);
      expect(worldAmbienceBus!.gain!.value).toBeCloseTo(0.0001, 6);
      expect(synth.getJourneymanAudioTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);

      // Updating while paused must keep bubble muted and filter muffled without overwriting cutoff.
      const callsWhilePaused = glocMuffleFilter!.frequency!.calls.length;
      synth.updateJourneymanAudio({ underwaterDepthM: 4.5, speedMs: 2.5 }, 1 / 60);
      synth.updateWorldAmbience(emptySignals);
      expect(synth.getJourneymanAudioTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);
      expect(glocMuffleFilter!.frequency!.calls.length).toBe(callsWhilePaused);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);

      // Unpause while still submerged: master & worldAmbience restore, muffle remains ~280 Hz.
      synth.setPaused(false);
      expect(masterGain!.gain!.value).toBeCloseTo(0.32, 4);
      expect(worldAmbienceBus!.gain!.value).toBeCloseTo(1.0, 4);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);
      synth.updateWorldAmbience(emptySignals);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);
      synth.updateJourneymanAudio({ underwaterDepthM: 4.5, speedMs: 2.5 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);
      expect(synth.getJourneymanAudioTelemetry().underwaterBubbleGain).toBeGreaterThan(MIN_AUDIO_GAIN);

      // If surfaced while paused, unpause must immediately restore dry 20000 Hz cutoff.
      synth.setPaused(true);
      synth.updateJourneymanAudio({ underwaterDepthM: 0, speedMs: 2.5 }, 1 / 60);
      expect(glocMuffleFilter!.frequency!.value).toBeCloseTo(280, 0);
      synth.setPaused(false);
      expect(glocMuffleFilter!.frequency!.value).toBe(20000);
      expect(synth.getJourneymanAudioTelemetry().underwaterActive).toBe(false);
    } finally {
      synth.dispose();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('16. Guards playSecretDiscoveryChord in headless Node and synthesizes a resonant scannerFreqHz triad with cleanup', () => {
    // Headless Node (no window / no AudioContext): never throws across omitted/invalid/valid frequencies.
    const headless = new DiscoSynthAudio();
    expect(() => headless.playSecretDiscoveryChord()).not.toThrow();
    expect(() => headless.playSecretDiscoveryChord(528)).not.toThrow();
    expect(() => headless.playSecretDiscoveryChord(Number.NaN)).not.toThrow();
    expect(() => headless.playSecretDiscoveryChord(Number.POSITIVE_INFINITY)).not.toThrow();
    expect(() => headless.playSecretDiscoveryChord(-120)).not.toThrow();
    expect(() => headless.playSecretDiscoveryChord(0)).not.toThrow();
    headless.dispose();

    const mock = createMockAudioContext();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const synth = new DiscoSynthAudio();
    try {
      (globalThis as { window?: unknown }).window = {
        AudioContext: function MockAudioContext() {
          return mock.ctx;
        },
      };
      synth.unlock();
      // Even in exterior mode (cabinBus silenced), secret chord must route dry through headsetBus -> destination.
      synth.setAircraftAudioActive(false, true);

      const startIdx = mock.nodes.length;
      synth.playSecretDiscoveryChord(528);
      const chordNodes = mock.nodes.slice(startIdx);
      const oscs = chordNodes.filter((n) => n.kind === 'oscillator');
      expect(oscs).toHaveLength(3);
      expect(oscs[0].frequency?.calls[0]?.value).toBeCloseTo(528, 3);
      expect(oscs[1].frequency?.calls[0]?.value).toBeCloseTo(528 * 1.25, 3);
      expect(oscs[2].frequency?.calls[0]?.value).toBeCloseTo(528 * 1.5, 3);
      expect(oscs.every((o) => o.started && o.stopped)).toBe(true);
      expect(mock.canReach(oscs[0], mock.ctx.destination as unknown as MockAudioNode)).toBe(true);
      const filters = chordNodes.filter((n) => n.kind === 'biquad');
      expect(filters).toHaveLength(1);
      expect(filters[0].type).toBe('lowpass');

      for (const o of oscs) {
        expect(typeof o.onended).toBe('function');
        o.onended?.();
      }
      for (const node of chordNodes) {
        expect(node.disconnected).toBe(true);
      }

      // Omitted / non-finite / non-positive frequencies fall back cleanly to 440 Hz triad.
      for (const badFreq of [undefined, Number.NaN, Number.POSITIVE_INFINITY, -440, 0]) {
        const before = mock.nodes.length;
        synth.playSecretDiscoveryChord(badFreq);
        const fallbackOscs = mock.nodes.slice(before).filter((n) => n.kind === 'oscillator');
        expect(fallbackOscs).toHaveLength(3);
        expect(fallbackOscs[0].frequency?.calls[0]?.value).toBeCloseTo(440, 3);
        expect(fallbackOscs[1].frequency?.calls[0]?.value).toBeCloseTo(550, 3);
        expect(fallbackOscs[2].frequency?.calls[0]?.value).toBeCloseTo(660, 3);
        for (const o of fallbackOscs) o.onended?.();
      }

      // Muted and paused suppress chord synthesis.
      synth.setMuted(true);
      const mutedStart = mock.nodes.length;
      synth.playSecretDiscoveryChord(528);
      expect(mock.nodes.length).toBe(mutedStart);
      synth.setMuted(false);

      synth.setPaused(true);
      const pausedStart = mock.nodes.length;
      synth.playSecretDiscoveryChord(528);
      expect(mock.nodes.length).toBe(pausedStart);
      synth.setPaused(false);
    } finally {
      synth.dispose();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('17. setParamTarget preserves previous AudioParam.value when setTargetAtTime does not mutate it (no zipper snap)', () => {
    const createNonMutatingMockCtx = (withSetTarget: boolean) => {
      const nodes: Array<{
        kind: string;
        gain?: { value: number; calls: Array<{ value: number; time: number; tau: number }>; setTargetAtTime?: (v: number, t: number, tau: number) => void };
        frequency?: { value: number; calls: Array<{ value: number; time: number; tau: number }>; setTargetAtTime?: (v: number, t: number, tau: number) => void };
        Q?: { value: number; calls: Array<{ value: number; time: number; tau: number }>; setTargetAtTime?: (v: number, t: number, tau: number) => void };
        pan?: { value: number; calls: Array<{ value: number; time: number; tau: number }>; setTargetAtTime?: (v: number, t: number, tau: number) => void };
      }> = [];
      const makeParam = (initial: number) => {
        const calls: Array<{ value: number; time: number; tau: number }> = [];
        const param: {
          value: number;
          calls: Array<{ value: number; time: number; tau: number }>;
          setTargetAtTime?: (v: number, t: number, tau: number) => void;
          setValueAtTime: (v: number) => void;
          linearRampToValueAtTime: () => void;
          exponentialRampToValueAtTime: () => void;
          cancelScheduledValues: () => void;
        } = {
          value: initial,
          calls,
          setValueAtTime(v: number) {
            this.value = v;
          },
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
          cancelScheduledValues() {},
        };
        if (withSetTarget) {
          // Real Web Audio spec: setTargetAtTime schedules smoothing WITHOUT synchronously snapping .value.
          param.setTargetAtTime = (v: number, t: number, tau: number) => {
            calls.push({ value: v, time: t, tau });
          };
        }
        return param;
      };
      const makeNode = (kind: string, extra: Record<string, unknown> = {}) => {
        const node = {
          kind,
          connect: (d: unknown) => d,
          disconnect: () => {},
          ...extra,
        };
        nodes.push(node as (typeof nodes)[number]);
        return node;
      };
      const ctx = {
        state: 'running',
        sampleRate: 48000,
        currentTime: 5.0,
        destination: makeNode('destination'),
        createGain: () => makeNode('gain', { gain: makeParam(1) }),
        createBiquadFilter: () =>
          makeNode('biquad', { type: 'lowpass', frequency: makeParam(800), Q: makeParam(1) }),
        createOscillator: () =>
          makeNode('oscillator', { type: 'sine', frequency: makeParam(440), start: () => {}, stop: () => {} }),
        createBuffer: (ch: number, len: number, sr: number) => {
          const data = Array.from({ length: ch }, () => new Float32Array(len));
          return { numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: (c: number) => data[c] };
        },
        createBufferSource: () =>
          makeNode('bufferSource', { buffer: null, loop: false, start: () => {}, stop: () => {} }),
        createStereoPanner: () => makeNode('panner', { pan: makeParam(0) }),
      } as unknown as AudioContext;
      return { ctx, nodes };
    };

    const smoothMock = createNonMutatingMockCtx(true);
    const smoothEngine = new JourneymanAudioEngine(smoothMock.ctx);
    const masterGain = smoothMock.nodes.find((n) => n.kind === 'gain')!;
    const windFilter = smoothMock.nodes.find((n) => n.kind === 'biquad')!;
    const initMaster = masterGain.gain!.value;
    const initWindFreq = windFilter.frequency!.value;

    smoothEngine.setMasterGain(0.3);
    expect(masterGain.gain!.calls).toHaveLength(1);
    expect(masterGain.gain!.calls[0].value).toBeCloseTo(0.3, 6);
    expect(masterGain.gain!.value).toBe(initMaster);

    smoothEngine.update({ speedMs: 18, flowFactor: 1.0, cavernFactor: 0.8 }, 1 / 60);
    expect(windFilter.frequency!.calls.length).toBeGreaterThan(0);
    expect(windFilter.frequency!.calls[0].value).toBeGreaterThan(1500);
    expect(windFilter.frequency!.value).toBe(initWindFreq);
    smoothEngine.dispose();

    // Fallback when setTargetAtTime is absent assigns .value directly.
    const fallbackMock = createNonMutatingMockCtx(false);
    const fallbackEngine = new JourneymanAudioEngine(fallbackMock.ctx);
    const fbMaster = fallbackMock.nodes.find((n) => n.kind === 'gain')!;
    fallbackEngine.setMasterGain(0.25);
    expect(fbMaster.gain!.value).toBeCloseTo(0.25, 6);
    fallbackEngine.dispose();
  });

  it('18. Routes non-headset JourneymanAudioEngine buses through glocMuffleFilter while keeping headset cues on dry headsetBus', () => {
    const mock = createMockAudioContext();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const synth = new DiscoSynthAudio();
    try {
      (globalThis as { window?: unknown }).window = {
        AudioContext: function MockAudioContext() {
          return mock.ctx;
        },
      };
      synth.unlock();

      // Exactly one compressor exists (DiscoSynthAudio's own; dual-bus Journeyman skips duplicate).
      const compressors = mock.nodes.filter((n) => n.kind === 'compressor');
      expect(compressors).toHaveLength(1);

      const glocMuffleFilter = mock.nodes.find((n) => n.kind === 'biquad')!;
      const headsetBus = mock.nodes.filter((n) => n.kind === 'gain')[3];
      expect(glocMuffleFilter).toBeDefined();
      expect(headsetBus).toBeDefined();

      // World/on-foot one-shots must reach glocMuffleFilter and NOT reach headsetBus.
      const stepStart = mock.nodes.length;
      synth.triggerFootstep('rock', 0.9, false, true);
      const stepSources = mock.nodes.slice(stepStart).filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
      expect(stepSources.length).toBeGreaterThanOrEqual(2);
      for (const s of stepSources) {
        expect(mock.canReach(s, glocMuffleFilter)).toBe(true);
        expect(mock.canReach(s, headsetBus)).toBe(false);
      }

      const cueStart = mock.nodes.length;
      synth.triggerInteractableCue('gravity_monolith');
      const cueSources = mock.nodes.slice(cueStart).filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
      expect(cueSources.length).toBe(4);
      for (const s of cueSources) {
        expect(mock.canReach(s, glocMuffleFilter)).toBe(true);
        expect(mock.canReach(s, headsetBus)).toBe(false);
      }

      // Headset VHF carrier pop must route strictly through headsetBus and bypass glocMuffleFilter.
      const vhfStart = mock.nodes.length;
      synth.triggerVhfCarrierPop(0.9);
      const vhfSources = mock.nodes.slice(vhfStart).filter((n) => n.kind === 'bufferSource' || n.kind === 'oscillator');
      expect(vhfSources).toHaveLength(3);
      for (const s of vhfSources) {
        expect(mock.canReach(s, headsetBus)).toBe(true);
        expect(mock.canReach(s, glocMuffleFilter)).toBe(false);
      }

      // Standalone dual-bus attachContext mirrors setMuted / setMasterGain onto both buses
      // and clears headset override when re-attached with a single destination.
      const dualMock = createMockAudioContext();
      const dryDest = dualMock.ctx.createGain() as unknown as MockAudioNode;
      const hsDest = dualMock.ctx.createGain() as unknown as MockAudioNode;
      dryDest.connect(dualMock.ctx.destination as unknown as MockAudioNode);
      hsDest.connect(dualMock.ctx.destination as unknown as MockAudioNode);
      const standalone = new JourneymanAudioEngine(null);
      standalone.attachContext(dualMock.ctx, dryDest as unknown as AudioNode, hsDest as unknown as AudioNode);
      expect(dualMock.nodes.filter((n) => n.kind === 'compressor')).toHaveLength(0);

      const jmMaster = dualMock.nodes.find((n) => n.kind === 'gain' && n.connections.includes(dryDest))!;
      const jmHeadset = dualMock.nodes.find((n) => n.kind === 'gain' && n.connections.includes(hsDest))!;
      expect(jmMaster).toBeDefined();
      expect(jmHeadset).toBeDefined();

      standalone.setMasterGain(0.4);
      expect(jmMaster.gain!.value).toBeCloseTo(0.4, 5);
      expect(jmHeadset.gain!.value).toBeCloseTo(0.4, 5);

      standalone.setMuted(true);
      expect(jmMaster.gain!.value).toBeCloseTo(MIN_AUDIO_GAIN, 6);
      expect(jmHeadset.gain!.value).toBeCloseTo(MIN_AUDIO_GAIN, 6);

      standalone.attachContext(dualMock.ctx, dryDest as unknown as AudioNode);
      expect(dualMock.nodes.filter((n) => n.kind === 'compressor')).toHaveLength(1);
      standalone.dispose();
    } finally {
      synth.dispose();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('19. Supports wall_kick, speeder_trick, whip_carve, and touchdown with frozen zero-GC haptic recipes', () => {
    const newKinds: readonly HapticPulseKind[] = [
      'wall_kick',
      'speeder_trick',
      'whip_carve',
      'touchdown',
    ];
    const vibrateCalls: unknown[] = [];
    const effectCalls: Array<{ type: string; params: object }> = [];
    const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        vibrate: (pattern: unknown) => {
          vibrateCalls.push(pattern);
          return true;
        },
        getGamepads: () => [
          {
            vibrationActuator: {
              playEffect: (type: string, params: object) => {
                effectCalls.push({ type, params });
              },
            },
          },
        ],
      },
    });

    try {
      for (const kind of newKinds) {
        const vStart = vibrateCalls.length;
        const eStart = effectCalls.length;
        triggerHapticPulse(kind);
        triggerHapticPulse(kind);
        expect(vibrateCalls.length).toBe(vStart + 2);
        expect(effectCalls.length).toBe(eStart + 2);
        // Same static frozen references reused across calls (zero hot-loop allocations)
        expect(vibrateCalls[vStart]).toBe(vibrateCalls[vStart + 1]);
        expect(effectCalls[eStart].params).toBe(effectCalls[eStart + 1].params);
        expect(Object.isFrozen(effectCalls[eStart].params)).toBe(true);
        if (Array.isArray(vibrateCalls[vStart])) {
          expect(Object.isFrozen(vibrateCalls[vStart])).toBe(true);
        }
      }
    } finally {
      if (prevNavigator) {
        Object.defineProperty(globalThis, 'navigator', prevNavigator);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });

  it('20. Smooths scanner pan/osc via setTargetAtTime(0.025) and avoids dual-bus underwater double-muffle', () => {
    const dualMock = createMockAudioContext();
    const taus = new Map<MockAudioParam, number[]>();
    const wrapTau = (param?: MockAudioParam) => {
      if (!param) return;
      const orig = param.setTargetAtTime.bind(param);
      const list: number[] = [];
      taus.set(param, list);
      param.setTargetAtTime = (value: number, time: number, tau: number) => {
        list.push(tau);
        orig(value, time, tau);
      };
    };

    const dryDest = dualMock.ctx.createGain() as unknown as MockAudioNode;
    const hsDest = dualMock.ctx.createGain() as unknown as MockAudioNode;
    dryDest.connect(dualMock.ctx.destination as unknown as MockAudioNode);
    hsDest.connect(dualMock.ctx.destination as unknown as MockAudioNode);

    const engine = new JourneymanAudioEngine(null);
    engine.attachContext(dualMock.ctx, dryDest as unknown as AudioNode, hsDest as unknown as AudioNode);

    const biquads = dualMock.nodes.filter((n) => n.kind === 'biquad');
    const oscs = dualMock.nodes.filter((n) => n.kind === 'oscillator');
    const scannerPanner = dualMock.nodes.find((n) => n.kind === 'panner')!;
    // Osc order in initGraph: [0]=maxQ, [1]=vac1, [2]=vac2, [3]=scannerOsc, [4]=scannerHarmonicOsc
    const scannerOsc = oscs[3];
    const scannerHarmonicOsc = oscs[4];
    const waterMuffleFilter = biquads[8];
    const bubbleFilter = biquads[9];

    expect(scannerPanner).toBeDefined();
    expect(scannerOsc).toBeDefined();
    expect(scannerHarmonicOsc).toBeDefined();
    expect(waterMuffleFilter).toBeDefined();
    expect(bubbleFilter).toBeDefined();

    wrapTau(scannerPanner.pan);
    wrapTau(scannerOsc.frequency);
    wrapTau(scannerHarmonicOsc.frequency);

    // Rapid yaw pan updates must use setTargetAtTime(..., 0.025) with zero hard setValueAtTime snaps.
    engine.update(
      {
        scanner: { active: true, signalStrength: 0.85, bearingCone: 'LEFT', resonanceFreqHz: 528 },
        headYawRad: 0,
      },
      1 / 60
    );
    engine.update(
      {
        scanner: { active: true, signalStrength: 0.85, bearingCone: 'AHEAD', resonanceFreqHz: 528 },
        headYawRad: Math.PI / 2,
      },
      1 / 60
    );

    for (const [label, param] of [
      ['scannerPanner.pan', scannerPanner.pan!],
      ['scannerOsc.frequency', scannerOsc.frequency!],
      ['scannerHarmonicOsc.frequency', scannerHarmonicOsc.frequency!],
    ] as const) {
      expect(param.calls.some((c) => c.op === 'set'), `${label} no setValueAtTime`).toBe(false);
      expect(param.calls.filter((c) => c.op === 'target').length, `${label} target calls`).toBe(2);
      expect(taus.get(param), `${label} tau`).toEqual([0.025, 0.025]);
    }

    // In dual-bus mode, waterMuffleFilter stays wide open at MAX_AUDIO_FREQ_HZ (avoiding double-muffle)
    // and bubbles route to headsetDryBus -> hsDest so 360-500 Hz bubbles bypass glocMuffleFilter.
    expect(dualMock.canReach(bubbleFilter, hsDest)).toBe(true);
    expect(dualMock.canReach(bubbleFilter, dryDest)).toBe(false);
    expect(dualMock.canReach(bubbleFilter, waterMuffleFilter)).toBe(false);

    engine.update({ underwaterDepthM: 4.5, speedMs: 3.0 }, 1 / 60);
    expect(engine.getTelemetry().underwaterActive).toBe(true);
    expect(engine.getTelemetry().underwaterMuffleFreqHz).toBeCloseTo(280, 0);
    expect(engine.getTelemetry().underwaterBubbleGain).toBeGreaterThan(MIN_AUDIO_GAIN);
    expect(waterMuffleFilter.frequency?.value).toBe(MAX_AUDIO_FREQ_HZ);
    for (const call of waterMuffleFilter.frequency!.calls) {
      expect(call.value).toBe(MAX_AUDIO_FREQ_HZ);
    }

    // Surfacing still keeps waterMuffleFilter wide open and silences bubbles.
    engine.update({ underwaterDepthM: 0, speedMs: 1.0 }, 1 / 60);
    expect(waterMuffleFilter.frequency?.value).toBe(MAX_AUDIO_FREQ_HZ);
    expect(engine.getTelemetry().underwaterBubbleGain).toBe(MIN_AUDIO_GAIN);

    engine.dispose();
  });

  it('21. [P2][D9] Keeps exterior world ambience alive despite stale orbital craft.flowSample.density when worldAmbienceActive is true', () => {
    const mock = createMockAudioContext();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const synth = new DiscoSynthAudio();
    try {
      (globalThis as { window?: unknown }).window = {
        AudioContext: function MockAudioContext() {
          return mock.ctx;
        },
      };
      synth.unlock();
      synth.setWorldAmbienceActive(true);
      synth.setAircraftAudioActive(false, true);

      const internals = synth as unknown as {
        windGain: MockAudioNode;
        waterfallGain: MockAudioNode;
        calderaGain: MockAudioNode;
        volcanicGain: MockAudioNode;
        auroraGain: MockAudioNode;
        biomeTexGain: MockAudioNode;
      };
      const orbitalCraft = (density: number, posY = 1400, karmanAltitudeM = 1200) =>
        ({
          pos: { x: 0, y: posY, z: 0 },
          flowSample: { density },
          flight: { karmanAltitudeM },
          aero: { worldVolcanicFactor: 0.8, worldAuroraFactor: 0.9 },
        }) as unknown as NonNullable<Parameters<DiscoSynthAudio['updateWorldAmbience']>[1]>['craft'];

      const groundSignals = {
        playerAirspeed: 12,
        simTime: 10,
        playerAgl: 2,
        overWater: true,
        waterfallProximity: 0.85,
        volcanoProximity: 0.75,
      } as Parameters<DiscoSynthAudio['updateWorldAmbience']>[0];

      // 1) Dismounted on ground (playerAgl = 2m) with stale orbital craft (density = 0, pos.y = 1400):
      //    all exterior ambience beds must remain audible (densityRatio falls back to 1).
      synth.updateWorldAmbience(groundSignals, { craft: orbitalCraft(0) });
      expect(internals.windGain.gain!.value).toBeGreaterThan(0.01);
      expect(internals.waterfallGain.gain!.value).toBeGreaterThan(0.05);
      expect(internals.calderaGain.gain!.value).toBeGreaterThan(0.05);
      expect(internals.volcanicGain.gain!.value).toBeGreaterThan(0.02);
      expect(internals.auroraGain.gain!.value).toBeGreaterThan(0.01);
      expect(internals.biomeTexGain.gain!.value).toBeGreaterThan(0.02);
      const fallbackWind = internals.windGain.gain!.value;

      // 2) Non-finite density stays audible with safe fallback (no NaN propagation).
      synth.updateWorldAmbience(groundSignals, { craft: orbitalCraft(Number.NaN) });
      expect(Number.isFinite(internals.windGain.gain!.value)).toBe(true);
      expect(internals.windGain.gain!.value).toBeCloseTo(fallbackWind, 5);

      // 3) Valid thin-air density (> 0.02) preserves real density scaling instead of overriding to 1.
      synth.updateWorldAmbience(groundSignals, { craft: orbitalCraft(0.2) });
      expect(internals.windGain.gain!.value).toBeGreaterThan(0.005);
      expect(internals.windGain.gain!.value).toBeLessThan(fallbackWind);

      // 4) Exterior altitude above 0.75 * karmanAltitudeM with zero density still mutes in exosphere/vacuum.
      synth.updateWorldAmbience(
        { ...groundSignals, playerAgl: 950 },
        { craft: orbitalCraft(0, 1400, 1200) }
      );
      expect(internals.windGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.waterfallGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.calderaGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.volcanicGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.auroraGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.biomeTexGain.gain!.value).toBeCloseTo(0.0001, 6);

      // 5) Explicit inVacuum flag remains respected even at ground AGL.
      synth.updateWorldAmbience(
        { ...groundSignals, inVacuum: true } as Parameters<DiscoSynthAudio['updateWorldAmbience']>[0],
        { craft: orbitalCraft(1.225) }
      );
      expect(internals.windGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.waterfallGain.gain!.value).toBeCloseTo(0.0001, 6);

      // 6) Non-exterior mode (worldAmbienceActive = false) preserves vacuum silence on density <= 0.02.
      synth.setWorldAmbienceActive(false);
      synth.updateWorldAmbience(groundSignals, { craft: orbitalCraft(0) });
      expect(internals.windGain.gain!.value).toBeCloseTo(0.0001, 6);
      expect(internals.waterfallGain.gain!.value).toBeCloseTo(0.0001, 6);
    } finally {
      synth.dispose();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe('FrameGovernor.setQualityTier (D10)', () => {
  it('switches quality tier immediately, clamps targetPixelRatio, updates snapshot, and resets streaks', () => {
    const gov = new FrameGovernor({ nativePixelRatio: 2.0, initialTier: 'ULTRA' });
    expect(gov.qualityTier).toBe('ULTRA');
    expect(gov.targetPixelRatio).toBeCloseTo(1.5, 5);
    expect(gov.bloomEnabled).toBe(true);

    // Accumulate slow frames so internal streaks/samples are non-zero
    for (let i = 0; i < 8; i++) gov.recordFrame(60);

    gov.setQualityTier('PERF');
    expect(gov.qualityTier).toBe('PERF');
    expect(gov.targetPixelRatio).toBeCloseTo(0.85, 5);
    expect(gov.shadowRefreshEveryNFrames).toBe(4);
    expect(gov.bloomEnabled).toBe(false);

    const snap = gov.getPerfSnapshot({
      info: {
        render: { calls: 120, triangles: 250000 },
        memory: { geometries: 42, textures: 18 },
      },
    });
    expect(snap.qualityTier).toBe('PERF');
    expect(snap.pixelRatio).toBeCloseTo(0.85, 5);

    gov.setQualityTier('BALANCED');
    expect(gov.qualityTier).toBe('BALANCED');
    expect(gov.targetPixelRatio).toBeCloseTo(1.0, 5);
    expect(gov.shadowRefreshEveryNFrames).toBe(3);
    expect(gov.bloomEnabled).toBe(true);

    gov.setQualityTier('HIGH');
    expect(gov.qualityTier).toBe('HIGH');
    expect(gov.targetPixelRatio).toBeCloseTo(1.25, 5);
    expect(gov.shadowRefreshEveryNFrames).toBe(2);

    // Unknown tier string must be safely ignored without mutating current tier
    gov.setQualityTier('INVALID' as 'ULTRA');
    expect(gov.qualityTier).toBe('HIGH');
    expect(gov.targetPixelRatio).toBeCloseTo(1.25, 5);
  });
});
