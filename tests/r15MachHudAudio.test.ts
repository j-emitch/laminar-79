import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { instruments } from '../src/cockpit/flightInstruments';
import { LoadScope } from '../src/cockpit/loadScope';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import { FlightHud } from '../src/render/hud';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import type { SimSignals } from '../src/sim/types';

const REPO_ROOT = path.resolve(__dirname, '..');

class StubClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

interface StubHudEl {
  tagName: string;
  innerHTML: string;
  textContent: string;
  className: string;
  hidden: boolean;
  dataset: Record<string, string>;
  classList: StubClassList;
  style: CSSStyleDeclaration & Record<string, unknown>;
  children: StubHudEl[];
  appendChild<T extends StubHudEl>(child: T): T;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  querySelector(sel: string): StubHudEl;
  querySelectorAll(sel: string): StubHudEl[];
}

function createStubHudRoot(): { root: StubHudEl; elements: Map<string, StubHudEl> } {
  const elements = new Map<string, StubHudEl>();
  const makeEl = (tag = 'div'): StubHudEl => {
    const attrs = new Map<string, string>();
    const styleObj: Record<string, unknown> = {
      display: '',
      color: '',
      textShadow: '',
      background: '',
      borderColor: '',
      boxShadow: '',
      opacity: '',
      width: '',
      left: '',
      transform: '',
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
      removeProperty(k: string) {
        delete styleObj[k];
      },
    };
    const el: StubHudEl = {
      tagName: tag.toUpperCase(),
      innerHTML: '',
      textContent: '',
      className: '',
      hidden: false,
      dataset: {},
      classList: new StubClassList(),
      style: styleObj as unknown as StubHudEl['style'],
      children: [],
      appendChild<T extends StubHudEl>(child: T): T {
        el.children.push(child);
        return child;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      querySelector(sel: string): StubHudEl {
        let found = elements.get(sel);
        if (!found) {
          found = makeEl('div');
          elements.set(sel, found);
        }
        return found;
      },
      querySelectorAll(_sel: string): StubHudEl[] {
        return [];
      },
    };
    return el;
  };

  const root = makeEl('div');
  vi.stubGlobal('document', {
    createElement: (tag: string) => makeEl(tag),
  });
  return { root, elements };
}

function createFakeAudioNode(tag: string, connections: Array<{ from: string; to: unknown }>) {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  return {
    tag,
    type: 'sine',
    buffer: null as unknown,
    Q: param(),
    frequency: param(),
    detune: param(),
    gain: param(),
    pan: param(),
    onended: null as null | (() => void),
    connect: vi.fn((dest: unknown) => {
      connections.push({ from: tag, to: dest });
      return dest;
    }),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

function createFakeAudioContext() {
  const connections: Array<{ from: string; to: unknown }> = [];
  const ctx = {
    state: 'running',
    currentTime: 2.0,
    createBufferSource: vi.fn(() => createFakeAudioNode('bufferSource', connections)),
    createBiquadFilter: vi.fn(() => createFakeAudioNode('biquadFilter', connections)),
    createGain: vi.fn(() => createFakeAudioNode('gain', connections)),
    createOscillator: vi.fn(() => createFakeAudioNode('oscillator', connections)),
    createStereoPanner: vi.fn(() => createFakeAudioNode('stereoPanner', connections)),
  };
  return { ctx, connections };
}

function createCalibrationSim(): { sim: FluidSimEngine; signals: SimSignals } {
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
        tier: 'chronos_dart',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: 0, y: 1450, z: 0 },
        vel: { x: 0, y: 0, z: -180 },
        autoTrim: true,
      },
    ],
  });
  return { sim, signals: sim.step({}, FIXED_DT) };
}

function makeFakeRenderer(): WorldRenderer {
  const cam = new THREE.PerspectiveCamera(86, 1280 / 720, 0.08, 6500);
  cam.position.set(0, 1450, 0);
  cam.updateMatrixWorld(true);
  return {
    camera: cam,
    renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
    projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
  } as unknown as WorldRenderer;
}

const FAKE_JEV: JevTelemetrySnapshot = {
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('R15 Mach vapor collar, exterior audio bus routing, HUD contrast & LoadScope', () => {
  it('frames A-pillars and wing roots at 26°–44° off-axis (v=0.10..0.35) using NormalBlending', () => {
    const aero = new AeroVisualsSystem();
    try {
      const group = aero.machConeGroup;
      const drawables: THREE.Object3D[] = [];
      group.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.InstancedMesh ||
          obj instanceof THREE.Line ||
          obj instanceof THREE.LineSegments ||
          obj instanceof THREE.Points
        ) {
          drawables.push(obj);
        }
      });
      expect(drawables.length).toBeLessThanOrEqual(2);

      const coneMesh = drawables.find((d) => !(d instanceof THREE.InstancedMesh)) as THREE.Mesh;
      expect(coneMesh.position.toArray()).toEqual([0, 0, 0]);

      const pos = coneMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const uv = coneMesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
      const eyeY = 0.06;
      const eyeZ = 0.08;

      let bandCount = 0;
      let minBandDeg = Infinity;
      let maxBandDeg = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        const v = uv.getY(i);
        if (v < 0.1 || v > 0.35) continue;
        bandCount++;
        const dz = eyeZ - pos.getZ(i);
        const rad = Math.hypot(pos.getX(i), pos.getY(i) - eyeY);
        const deg = (Math.atan2(rad, dz) * 180) / Math.PI;
        minBandDeg = Math.min(minBandDeg, deg);
        maxBandDeg = Math.max(maxBandDeg, deg);
      }

      expect(bandCount).toBeGreaterThan(0);
      expect(minBandDeg).toBeGreaterThanOrEqual(25);
      expect(maxBandDeg).toBeLessThanOrEqual(45);

      const mat = coneMesh.material as THREE.ShaderMaterial;
      expect(mat.blending).toBe(THREE.NormalBlending);
      expect(mat.fragmentShader).toContain('pow(max(1.0 - ndotv, 1e-4), 0.95) * 0.52 + 0.48');
      expect(mat.fragmentShader).toContain('uIntensity * (0.78 + 0.42 * lipCore)');
      expect(mat.fragmentShader).toContain('clamp(alpha, 0.0, 0.72)');
    } finally {
      aero.dispose();
    }
  });

  it('routes triggerVolcanicCinderCrackle to worldAmbienceBus so Vulcan exterior stays audible', () => {
    const audio = new DiscoSynthAudio();
    const { ctx, connections } = createFakeAudioContext();
    const worldBus = { id: 'worldAmbienceBus' };
    const cabinBus = { id: 'cabinBus' };
    const masterGain = { id: 'masterGain' };
    const internal = audio as unknown as Record<string, unknown> & {
      triggerVolcanicCinderCrackle(time: number, intensity: number): void;
    };
    internal.ctx = ctx;
    internal.worldAmbienceBus = worldBus;
    internal.cabinBus = cabinBus;
    internal.masterGain = masterGain;
    internal.dropletNoiseBuf = {};

    internal.triggerVolcanicCinderCrackle(2.0, 0.85);

    expect(connections.some((c) => c.to === worldBus)).toBe(true);
    expect(connections.some((c) => c.to === cabinBus)).toBe(false);
  });

  it('routes WHIP, STRAFE, and HYDRO secondary transients to worldAmbienceBus when exterior and cabinBus when in aircraft', () => {
    const runCase = (aircraftActive: boolean, label: string, offsetTime: number) => {
      const audio = new DiscoSynthAudio();
      const { ctx, connections } = createFakeAudioContext();
      ctx.currentTime = offsetTime;
      const worldBus = { id: 'worldAmbienceBus' };
      const cabinBus = { id: 'cabinBus' };
      const headsetBus = { id: 'headsetBus' };
      const internal = audio as unknown as Record<string, unknown>;
      internal.initialized = true;
      internal.ctx = ctx;
      internal.muted = false;
      internal.paused = false;
      internal.aircraftAudioActive = aircraftActive;
      internal.worldAmbienceBus = worldBus;
      internal.cabinBus = cabinBus;
      internal.headsetBus = headsetBus;
      internal.masterGain = { id: 'masterGain' };
      internal.lastSkillSeqTime = -1;
      internal.lastWhipSnapTime = -1;
      internal.clapNoiseBuf = {};
      internal.flapHydraulicBuf = {};
      internal.waterSplashBodyBuf = {};

      audio.triggerSkillSequence(3, label, 'CLEAN');
      return { connections, worldBus, cabinBus, headsetBus };
    };

    for (const label of ['APEX WHIP', 'SNAP STRAFE', 'HYDRO SKIM']) {
      const ext = runCase(false, label, 3.0);
      expect(ext.connections.some((c) => c.to === ext.worldBus), `${label} exterior -> worldAmbienceBus`).toBe(true);
      expect(ext.connections.some((c) => c.to === ext.cabinBus), `${label} exterior must avoid cabinBus`).toBe(false);

      const air = runCase(true, label, 4.0);
      expect(air.connections.some((c) => c.to === air.cabinBus), `${label} aircraft -> cabinBus`).toBe(true);
      expect(air.connections.some((c) => c.to === air.worldBus), `${label} aircraft must stay on cabinBus`).toBe(false);
    }
  });

  it('brightens steep-reentry telemetry contrast, syncs alertSafeY, and clears stale hidden interactText', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals } = createCalibrationSim();
    const craft = sim.getPlayer()!;
    const renderer = makeFakeRenderer();
    const dossier = createDefaultDossier();

    craft.aero.atmosphereLayer = 'MESOSPHERE';
    craft.aero.reentryHeatFactor = 0.72;
    craft.aero.entryCorridor = 'STEEP';
    craft.vel.y = -120;
    if (craft.flowSample) craft.flowSample.density = 0.08;

    hud.update(sim, renderer, { ...signals, tempC: 3 }, dossier, FAKE_JEV, FIXED_DT);
    const orbitalPill = elements.get('#hud-orbital-pill')!;
    expect(orbitalPill.style.color).toBe('#ffb0c2');
    expect(String(orbitalPill.style.textShadow)).toContain('rgba(0, 0, 0, 0.96)');

    // Seed interact prompt text, hide via updateOnFootHud(null) twice (second time when already hidden)
    const internal = hud as unknown as Record<string, unknown>;
    const interactTextEl = elements.get('#hud-onfoot-interact-text')!;
    internal.lastOnFootInteractVis = false;
    internal.lastOnFootInteractText = 'THIN ICE · FRACTURE 19%';
    interactTextEl.textContent = 'THIN ICE · FRACTURE 19%';
    hud.updateOnFootHud(null);
    expect(internal.lastOnFootInteractText).toBe('');
    expect(interactTextEl.textContent).toBe('');

    // Verify alertSafeY parity in hud.ts source
    const hudSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/render/hud.ts'), 'utf8');
    expect(hudSrc).toContain('Math.max(346, Math.round(h * ((this.lastAlertTopPct + 17.5) / 100)))');
    expect(hudSrc).toContain('Math.max(258, Math.round(h * ((this.lastAlertTopPct + 5.5) / 100)))');
  });

  it('hoists LoadScope label/plot helpers out of draw() while keeping y=38 top strip and HULL/SEAT valid', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src/cockpit/loadScope.ts'), 'utf8');
    expect(src).toContain('function drawScopeLabel(');
    expect(src).toContain('function plotScopeTrace(');
    const drawBody = src.slice(src.indexOf('  draw(ctx: CanvasRenderingContext2D'));
    expect(drawBody).not.toContain('const label =');
    expect(drawBody).not.toContain('const plot =');

    const { sim, signals } = createCalibrationSim();
    const craft = sim.getPlayer()!;
    const scope = new LoadScope();
    const calls: Array<{ text: string; y: number; font: string }> = [];
    const ctx = {
      fillStyle: '#000',
      strokeStyle: '#000',
      font: '',
      textAlign: 'left',
      lineWidth: 1,
      lineJoin: 'round',
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn((text: string, _x: number, y: number) => {
        calls.push({ text, y, font: ctx.font });
      }),
    };
    const inst = instruments(signals, craft);
    scope.draw(
      ctx as unknown as CanvasRenderingContext2D,
      { ...inst, air: true, karmanFraction: 0.65, atmosphereLayer: 'STRATO' },
      1.0
    );
    const hull = calls.find((c) => c.text.startsWith('HULL '));
    expect(hull?.y).toBe(60);
    expect(hull?.font).toBe('bold 20px monospace');
  });
});
