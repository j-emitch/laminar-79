import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';

const REPO_ROOT = path.resolve(__dirname, '..');

type FakeNode = {
  tag: string;
  type: string;
  buffer: unknown;
  Q: ReturnType<typeof makeParam>;
  frequency: ReturnType<typeof makeParam>;
  detune: ReturnType<typeof makeParam>;
  gain: ReturnType<typeof makeParam>;
  pan: ReturnType<typeof makeParam>;
  onended: null | (() => void);
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
};

function makeParam() {
  return {
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  };
}

function createFakeAudioContext(initialTime = 5.0) {
  const nodes: FakeNode[] = [];
  const connections: Array<{ from: FakeNode; to: unknown }> = [];
  const makeNode = (tag: string): FakeNode => {
    const node: FakeNode = {
      tag,
      type: 'sine',
      buffer: null,
      Q: makeParam(),
      frequency: makeParam(),
      detune: makeParam(),
      gain: makeParam(),
      pan: makeParam(),
      onended: null,
      connect: vi.fn((dest: unknown) => {
        connections.push({ from: node, to: dest });
        return dest;
      }),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    nodes.push(node);
    return node;
  };
  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: initialTime,
    createOscillator: vi.fn(() => makeNode('oscillator')),
    createBufferSource: vi.fn(() => makeNode('bufferSource')),
    createBiquadFilter: vi.fn(() => makeNode('biquadFilter')),
    createGain: vi.fn(() => makeNode('gain')),
    createStereoPanner: vi.fn(() => makeNode('stereoPanner')),
  };
  return { ctx, nodes, connections };
}

function makeAudioHarness(opts: {
  headsetBusNull?: boolean;
  worldBusNull?: boolean;
  speederBusNull?: boolean;
  cabinBusNull?: boolean;
  withBuffers?: boolean;
  muted?: boolean;
  paused?: boolean;
  state?: AudioContextState;
  initialized?: boolean;
  currentTime?: number;
} = {}) {
  const audio = new DiscoSynthAudio();
  const { ctx, nodes, connections } = createFakeAudioContext(opts.currentTime ?? 5.0);
  if (opts.state) ctx.state = opts.state;
  const headsetBus = opts.headsetBusNull ? null : { id: 'headsetBus' };
  const worldAmbienceBus = opts.worldBusNull ? null : { id: 'worldAmbienceBus' };
  const speederBus = opts.speederBusNull ? null : { id: 'speederBus' };
  const cabinBus = opts.cabinBusNull ? null : { id: 'cabinBus' };
  const masterGain = { id: 'masterGain' };
  const internal = audio as unknown as Record<string, unknown>;
  internal.initialized = opts.initialized ?? true;
  internal.ctx = ctx;
  internal.muted = opts.muted ?? false;
  internal.paused = opts.paused ?? false;
  internal.headsetBus = headsetBus;
  internal.worldAmbienceBus = worldAmbienceBus;
  internal.speederBus = speederBus;
  internal.cabinBus = cabinBus;
  internal.masterGain = masterGain;
  if (opts.withBuffers !== false) {
    internal.flapHydraulicBuf = { duration: 0.24 };
    internal.scrapeNoiseBuf = { duration: 0.19 };
    internal.clapNoiseBuf = { duration: 0.09 };
    internal.dropletNoiseBuf = { duration: 0.018 };
    internal.waterSprayFoamBuf = { duration: 0.52 };
  }
  return {
    audio,
    ctx,
    nodes,
    connections,
    headsetBus,
    worldAmbienceBus,
    speederBus,
    cabinBus,
    masterGain,
  };
}

function triggerAllOnEnded(nodes: FakeNode[]): void {
  for (const n of nodes) {
    if (n.tag === 'oscillator' || n.tag === 'bufferSource') {
      expect(typeof n.onended).toBe('function');
      n.onended?.();
    }
  }
  for (const n of nodes) {
    expect(n.disconnect).toHaveBeenCalledTimes(1);
  }
}

describe('R17 audio unification, tool foley, interactable cues, mount fallback & Atlas camera guard', () => {
  it('unifies playCockpitFoley onto DiscoSynthAudio single AudioContext with headsetBus routing, calibrated gain, latch rate limit & onended cleanup', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    expect(mainSrc).not.toContain('cockpitFoleyCtx');
    expect(mainSrc).not.toMatch(/window\.AudioContext/);
    const foleyBlockMatch = mainSrc.match(/private playCockpitFoley\([^)]*\): void \{([\s\S]*?)\n  \}/);
    expect(foleyBlockMatch?.[1]).toContain('this.audio.playCockpitFoley(kind);');

    const h = makeAudioHarness();
    const kinds = ['crt', 'cwp_chime', 'latch', 'trim_up', 'trim_down'] as const;
    for (const k of kinds) {
      const startNodes = h.nodes.length;
      const startConns = h.connections.length;
      h.audio.playCockpitFoley(k);
      const created = h.nodes.slice(startNodes);
      const conns = h.connections.slice(startConns);
      const oscCount = created.filter((n) => n.tag === 'oscillator').length;
      expect(oscCount).toBe(k === 'cwp_chime' ? 2 : 1);
      expect(conns.some((c) => c.to === h.headsetBus)).toBe(true);
      expect(conns.some((c) => c.to === h.cabinBus)).toBe(false);
      expect(conns.some((c) => c.to === h.masterGain)).toBe(false);
      triggerAllOnEnded(created);
    }

    // Calibrated gains relative to masterGain = 0.32
    const gainCheck = makeAudioHarness({ currentTime: 10.0 });
    gainCheck.audio.playCockpitFoley('crt');
    const crtGain = gainCheck.nodes.find((n) => n.tag === 'gain')!;
    expect(crtGain.gain.setValueAtTime).toHaveBeenCalledWith(0.25, 10.0);

    const chimeCheck = makeAudioHarness({ currentTime: 10.0 });
    chimeCheck.audio.playCockpitFoley('cwp_chime');
    const chimeGains = chimeCheck.nodes.filter((n) => n.tag === 'gain');
    expect(chimeGains[0].gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.28, expect.closeTo(10.01, 5));
    expect(chimeGains[1].gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.28, expect.closeTo(10.14, 5));

    // Fallback to masterGain when headsetBus is null
    const fb = makeAudioHarness({ headsetBusNull: true });
    fb.audio.playCockpitFoley('trim_up');
    expect(fb.connections.some((c) => c.to === fb.masterGain)).toBe(true);
    triggerAllOnEnded(fb.nodes);

    // Rate-limits 'latch' within 75ms and resets cleanly if currentTime rewinds
    const rl = makeAudioHarness({ currentTime: 2.0 });
    rl.audio.playCockpitFoley('latch');
    expect(rl.ctx.createOscillator).toHaveBeenCalledTimes(1);
    rl.ctx.currentTime = 2.04;
    rl.audio.playCockpitFoley('latch');
    expect(rl.ctx.createOscillator).toHaveBeenCalledTimes(1);
    rl.ctx.currentTime = 2.08;
    rl.audio.playCockpitFoley('latch');
    expect(rl.ctx.createOscillator).toHaveBeenCalledTimes(2);
    rl.ctx.currentTime = 1.0;
    rl.audio.playCockpitFoley('latch');
    expect(rl.ctx.createOscillator).toHaveBeenCalledTimes(3);

    // Muted, paused, suspended, and uninitialized guards
    for (const guardOpts of [
      { muted: true },
      { paused: true },
      { state: 'suspended' as AudioContextState },
      { initialized: false },
    ]) {
      const g = makeAudioHarness(guardOpts);
      g.audio.playCockpitFoley('crt');
      expect(g.nodes.length).toBe(0);
    }
  });

  it('routes playToolActionFoley to headsetBus/worldAmbienceBus, cleans up nodes in .onended, rate-limits per kind & guards state', () => {
    const h = makeAudioHarness({ currentTime: 4.0 });

    const cases: Array<{
      kind: 'scanner' | 'grapple_cast' | 'grapple_latch' | 'repair_weld' | 'rangefinder_lock';
      expectHeadset: boolean;
      expectWorld: boolean;
      cooldownSec: number;
    }> = [
      { kind: 'scanner', expectHeadset: true, expectWorld: true, cooldownSec: 0.25 },
      { kind: 'grapple_cast', expectHeadset: false, expectWorld: true, cooldownSec: 0.15 },
      { kind: 'grapple_latch', expectHeadset: false, expectWorld: true, cooldownSec: 0.12 },
      { kind: 'repair_weld', expectHeadset: false, expectWorld: true, cooldownSec: 0.16 },
      { kind: 'rangefinder_lock', expectHeadset: true, expectWorld: false, cooldownSec: 0.16 },
    ];

    // All 5 kinds fire independently on the same timestamp (no cross-kind suppression)
    for (const c of cases) {
      const startNodes = h.nodes.length;
      const startConns = h.connections.length;
      h.audio.playToolActionFoley(c.kind);
      const created = h.nodes.slice(startNodes);
      const conns = h.connections.slice(startConns);
      expect(created.length).toBeGreaterThan(0);
      expect(conns.some((x) => x.to === h.headsetBus)).toBe(c.expectHeadset);
      expect(conns.some((x) => x.to === h.worldAmbienceBus)).toBe(c.expectWorld);
      expect(conns.some((x) => x.to === h.cabinBus)).toBe(false);
      triggerAllOnEnded(created);

      // Immediate repeat is rate-limited
      const repeatNodes = h.nodes.length;
      h.audio.playToolActionFoley(c.kind);
      expect(h.nodes.length).toBe(repeatNodes);
    }

    // After cooldown expires, every kind fires again cleanly (even without noise buffers)
    const noBuf = makeAudioHarness({ currentTime: 8.0, withBuffers: false });
    for (const c of cases) {
      const start = noBuf.nodes.length;
      noBuf.audio.playToolActionFoley(c.kind);
      const created = noBuf.nodes.slice(start);
      expect(created.length).toBeGreaterThan(0);
      triggerAllOnEnded(created);
      noBuf.ctx.currentTime += c.cooldownSec + 0.01;
      const nextStart = noBuf.nodes.length;
      noBuf.audio.playToolActionFoley(c.kind);
      expect(noBuf.nodes.length).toBeGreaterThan(nextStart);
      triggerAllOnEnded(noBuf.nodes.slice(nextStart));
    }

    // Bus fallbacks to masterGain when headsetBus / worldAmbienceBus are null
    const fb = makeAudioHarness({ headsetBusNull: true, worldBusNull: true });
    fb.audio.playToolActionFoley('scanner');
    expect(fb.connections.some((c) => c.to === fb.masterGain)).toBe(true);
    triggerAllOnEnded(fb.nodes);

    // Muted, paused, suspended, and uninitialized guards
    for (const guardOpts of [
      { muted: true },
      { paused: true },
      { state: 'suspended' as AudioContextState },
      { initialized: false },
    ]) {
      const g = makeAudioHarness(guardOpts);
      g.audio.playToolActionFoley('grapple_cast');
      g.audio.playToolActionFoley('rangefinder_lock');
      expect(g.nodes.length).toBe(0);
    }

    // Verify main.ts wires all 5 tool-action foley triggers with previous state fields
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    expect(mainSrc).toContain('private prevToolGrapplePhase: GrapplePhase');
    expect(mainSrc).toContain('private prevToolRepairCompleted = false;');
    expect(mainSrc).toContain('private prevToolRangefinderLock = false;');
    expect(mainSrc).toContain("this.audio.playToolActionFoley('scanner');");
    expect(mainSrc).toContain("this.audio.playToolActionFoley('grapple_cast');");
    expect(mainSrc).toContain("this.audio.playToolActionFoley('grapple_latch');");
    expect(mainSrc).toContain("this.audio.playToolActionFoley('repair_weld');");
    expect(mainSrc).toContain("this.audio.playToolActionFoley('rangefinder_lock');");
    expect(mainSrc).toContain('if (toolOut.scannerTriggeredThisTick)');
    expect(mainSrc).toContain('toolOut.repairActive');
    expect(mainSrc).toContain('toolOut.repairCompletedThisTick && !this.prevToolRepairCompleted');
    expect(mainSrc).toContain('toolOut.rangefinderHasLock && !this.prevToolRangefinderLock');
  });

  it('removes double-stacked playGateAdvance() calls from interactable cue branches while keeping flight calibration gates', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    const startIdx = mainSrc.indexOf('const iEvents = this.sim.consumeInteractableEvents();');
    const endIdx = mainSrc.indexOf('// Track authored parkour course personal bests');
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const interactableBlock = mainSrc.slice(startIdx, endIdx);

    for (const kind of [
      'tidal_bell',
      'alpine_windsock',
      'solar_relay',
      'biome_cairn',
      'gravity_monolith',
      'aurora_beacon_tuner',
      'biolum_flora',
      'ice_core_beacon',
      'generic',
    ]) {
      expect(interactableBlock).toContain(`this.audio.triggerInteractableCue?.('${kind}');`);
    }
    expect(interactableBlock).not.toContain('playGateAdvance');

    // Genuine calibration ring gate advance remains intact
    const calIdx = mainSrc.indexOf("this.currentEncounter.id === 'calibration'");
    expect(calIdx).toBeGreaterThan(-1);
    expect(mainSrc.slice(calIdx, calIdx + 500)).toContain('this.audio.playGateAdvance();');
  });

  it('guards playGateAdvance against muted, paused, non-running & uninitialized states and disconnects chime nodes', () => {
    for (const guardOpts of [
      { muted: true },
      { paused: true },
      { state: 'suspended' as AudioContextState },
      { initialized: false },
    ]) {
      const g = makeAudioHarness(guardOpts);
      g.audio.playGateAdvance();
      expect(g.nodes.length).toBe(0);
    }

    const active = makeAudioHarness();
    active.audio.playGateAdvance();
    expect(active.nodes.filter((n) => n.tag === 'oscillator').length).toBe(3);
    expect(active.connections.some((c) => c.to === active.headsetBus)).toBe(true);
    triggerAllOnEnded(active.nodes);
  });

  it('falls back playMountFoley from speederBus to worldAmbienceBus to masterGain (never cabinBus)', () => {
    const withSpeeder = makeAudioHarness();
    withSpeeder.audio.playMountFoley('mount', 'hoverboard');
    expect(withSpeeder.connections.some((c) => c.to === withSpeeder.speederBus)).toBe(true);
    expect(withSpeeder.connections.some((c) => c.to === withSpeeder.cabinBus)).toBe(false);
    triggerAllOnEnded(withSpeeder.nodes);

    const noSpeeder = makeAudioHarness({ speederBusNull: true });
    noSpeeder.audio.playMountFoley('dismount', 'windsurf');
    expect(noSpeeder.connections.some((c) => c.to === noSpeeder.worldAmbienceBus)).toBe(true);
    expect(noSpeeder.connections.some((c) => c.to === noSpeeder.cabinBus)).toBe(false);
    expect(noSpeeder.connections.some((c) => c.to === noSpeeder.masterGain)).toBe(false);
    triggerAllOnEnded(noSpeeder.nodes);

    const onlyMaster = makeAudioHarness({ speederBusNull: true, worldBusNull: true });
    onlyMaster.audio.playMountFoley('mount', 'on_foot');
    expect(onlyMaster.connections.some((c) => c.to === onlyMaster.masterGain)).toBe(true);
    expect(onlyMaster.connections.some((c) => c.to === onlyMaster.cabinBus)).toBe(false);
    triggerAllOnEnded(onlyMaster.nodes);
  });

  it('guards toggleFirstPersonCamera() against open Atlas', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    const fnIdx = mainSrc.indexOf('private toggleFirstPersonCamera(): void {');
    expect(fnIdx).toBeGreaterThan(-1);
    const bodyStart = mainSrc.slice(fnIdx, fnIdx + 120);
    expect(bodyStart).toMatch(
      /private toggleFirstPersonCamera\(\): void \{\s*if \(this\.atlasOpen\) return;/
    );
  });
});
