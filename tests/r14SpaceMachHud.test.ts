import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import { FlightHud } from '../src/render/hud';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { FluidSimEngine } from '../src/sim/engine';
import type { AircraftState, SimSignals } from '../src/sim/types';

const REPO_ROOT = path.resolve(__dirname, '..');
const FIXED_DT = 1 / 60;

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

function createCalibrationSim(): {
  sim: FluidSimEngine;
  signals: SimSignals;
  craft: AircraftState;
} {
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
  const signals = sim.step({}, FIXED_DT);
  return { sim, signals, craft: sim.getPlayer()! };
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

describe('R14 Space / Transonic Mach Vapor Collar & HUD Clarity', () => {
  it('shapes PrandtlGlauertMachCone for forward cockpit visibility, <= 2 drawables, central 24° sightline clearance, and clean disposal', () => {
    const aero = new AeroVisualsSystem();
    try {
      const group = aero.machConeGroup;
      expect(group.name).toBe('PrandtlGlauertMachCone');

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
      expect(coneMesh).toBeDefined();
      const geo = coneMesh.geometry as THREE.BufferGeometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      expect(pos.count).toBeGreaterThan(0);

      let minZ = Infinity;
      let maxZ = -Infinity;
      let minForwardLipR = Infinity;
      let maxAftR = 0;
      let minSightlineDeg = Infinity;

      const eyeX = 0;
      const eyeY = 0.06;
      const eyeZ = 0.08;
      const offsetY = coneMesh.position.y;
      const offsetZ = coneMesh.position.z;

      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const worldZ = vz + offsetZ;
        const r = Math.hypot(vx, vy);

        if (worldZ < minZ) minZ = worldZ;
        if (worldZ > maxZ) maxZ = worldZ;
        if (worldZ <= -3.7) minForwardLipR = Math.min(minForwardLipR, r);
        if (worldZ >= -0.25) maxAftR = Math.max(maxAftR, r);

        const dzForward = eyeZ - worldZ;
        if (dzForward > 0) {
          const radialFromEye = Math.hypot(vx - eyeX, vy + offsetY - eyeY);
          const halfAngleDeg = (Math.atan2(radialFromEye, dzForward) * 180) / Math.PI;
          if (halfAngleDeg < minSightlineDeg) minSightlineDeg = halfAngleDeg;
        }
      }

      // Forward-swept collar spans z ∈ [-4.1, -0.2] with inner forward lip >= 1.55m and aft flare ~3.65m
      expect(coneMesh.position.x).toBe(0);
      expect(coneMesh.position.y).toBe(0);
      expect(coneMesh.position.z).toBe(0);
      expect(minZ).toBeGreaterThanOrEqual(-4.11);
      expect(minZ).toBeLessThanOrEqual(-4.05);
      expect(maxZ).toBeGreaterThanOrEqual(-0.25);
      expect(maxZ).toBeLessThanOrEqual(-0.19);
      expect(minForwardLipR).toBeGreaterThanOrEqual(1.55);
      expect(maxAftR).toBeGreaterThanOrEqual(3.6);
      expect(maxAftR).toBeLessThanOrEqual(3.7);

      // Strictly outside central 24° full-cone (12° half-angle) forward windscreen sightline
      expect(minSightlineDeg).toBeGreaterThan(12);

      const mat = coneMesh.material as THREE.ShaderMaterial;
      expect(mat.blending).toBe(THREE.NormalBlending);
      expect(mat.vertexShader).toContain('varying vec3 vLocalPos;');
      expect(mat.fragmentShader).toContain('localFromEye');
      expect(mat.fragmentShader).toContain('offAxis');
      expect(mat.fragmentShader).toContain('centerClear');
      expect(mat.fragmentShader).toContain('clamp(alpha, 0.0, 0.66)');

      // Check peak intensity at M 0.99..1.04 sits cleanly inside [0.55, 0.85] without whiteout glare.
      // createCalibrationSim() spawns at y=1450m (vacuum above Karman line), so test the vapor collar at stratospheric density.
      const { craft } = createCalibrationSim();
      craft.flowSample.density = 0.6;
      craft.aero.reentryHeatFactor = 0;
      const sunDir = { x: 0.3, y: 0.8, z: 0.2 };
      const sunColor = new THREE.Color(0xfff4e0);
      const settleIntensity = (mach: number, shockCompression: number, cond: number): number => {
        craft.aero.machNumber = mach;
        craft.aero.shockCompression = shockCompression;
        craft.aero.condensationIntensity = cond;
        for (let i = 0; i < 60; i++) {
          aero.update(craft, craft.pos, craft.quat, 0, sunDir, sunColor, 0.05);
        }
        return (mat.uniforms.uIntensity as { value: number }).value;
      };

      const peakBase = settleIntensity(1.0, 0, 0);
      const peakMax = settleIntensity(1.02, 1, 1);
      expect(peakBase).toBeGreaterThanOrEqual(0.55);
      expect(peakBase).toBeLessThanOrEqual(0.85);
      expect(peakMax).toBeGreaterThanOrEqual(0.55);
      expect(peakMax).toBeLessThanOrEqual(0.85);

      const subsonic = settleIntensity(0.8, 0, 0);
      const supersonic = settleIntensity(1.3, 0, 0);
      expect(peakBase).toBeGreaterThan(subsonic);
      expect(peakBase).toBeGreaterThan(supersonic);
      expect(coneMesh.visible).toBe(true);
      expect(group.visible).toBe(true);

      // Verify scaled forward lip stays >= 1.50m under peak supersonic tightening
      settleIntensity(1.35, 1, 0);
      expect(minForwardLipR * coneMesh.scale.x).toBeGreaterThanOrEqual(1.5);

      // Idempotent disposal
      aero.dispose();
      aero.dispose();
    } finally {
      aero.dispose();
    }
  });

  it('positions .hud-alert-stack at top 31% and .stage-hero at 31% while preserving .crew-flight .hud-radio', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/--hud-alert-top\s*:\s*31(?:\.0+)?%/i);

    const baseAlert = css.match(/\.hud-alert-stack\s*\{([^}]*)\}/);
    expect(baseAlert, 'base .hud-alert-stack rule must exist').not.toBeNull();
    expect(baseAlert![1]).toMatch(/\btop\s*:\s*var\(\s*--hud-alert-top\s*,\s*31(?:\.0+)?%\s*\)/i);

    const crewAlertMatches = [...css.matchAll(/\.crew-flight\s+\.hud-alert-stack\s*\{([^}]*)\}/g)];
    expect(crewAlertMatches.length).toBeGreaterThanOrEqual(2);
    for (const m of crewAlertMatches) {
      expect(m[1]).toMatch(/\btop\s*:\s*var\(\s*--hud-alert-top\s*,\s*31(?:\.0+)?%\s*\)/i);
    }

    const heroRule = css.match(/\.hud-directive-banner\.stage-hero\s*\{([^}]*)\}/);
    expect(heroRule, '.hud-directive-banner.stage-hero rule must exist').not.toBeNull();
    expect(heroRule![1]).toMatch(/\btop\s*:\s*var\(\s*--hud-alert-top\s*,\s*31(?:\.0+)?%\s*\)/i);

    const crewRadioMatches = [...css.matchAll(/\.crew-flight\s+\.hud-radio\s*\{([^}]*)\}/g)];
    expect(crewRadioMatches.length).toBeGreaterThanOrEqual(2);
    expect(crewRadioMatches[0][1]).toMatch(/\btop\s*:\s*calc\(\s*var\(\s*--hud-alert-top\s*,\s*31(?:\.0+)?%\s*\)\s*\+\s*0\.5%\s*\)/i);
    expect(crewRadioMatches[1][1]).toMatch(/\btop\s*:\s*calc\(\s*var\(\s*--hud-alert-top\s*,\s*31(?:\.0+)?%\s*\)\s*\+\s*0\.5%\s*\)/i);
  });

  it('displays TPS SKIN temperature on #hud-planet-chip during reentry, VAC in orbit, and normal °C otherwise', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root, elements } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const { sim, signals, craft } = createCalibrationSim();
    const fakeRenderer = makeFakeRenderer();
    const dossier = createDefaultDossier();

    // 1. Reentry heating (reentryHeat = 0.88, ambient +3°C -> SKIN 1253°C)
    craft.aero.atmosphereLayer = 'MESOSPHERE';
    if (craft.flowSample) craft.flowSample.density = 0.08;
    craft.aero.reentryHeatFactor = 0.88;
    hud.update(sim, fakeRenderer, { ...signals, tempC: 3 }, dossier, FAKE_JEV, FIXED_DT);
    expect(elements.get('#hud-planet-chip')!.textContent).toContain('• SKIN 1253°C •');

    // 2. Fallback to flight.reentryHeat when reentryHeatFactor is undefined
    craft.aero.reentryHeatFactor = undefined;
    if (craft.flight) craft.flight.reentryHeat = 0.5;
    hud.update(sim, fakeRenderer, { ...signals, tempC: 10 }, dossier, FAKE_JEV, FIXED_DT);
    expect(elements.get('#hud-planet-chip')!.textContent).toContain('• SKIN 720°C •');

    // 3. Orbit / Exosphere always reports VAC even if heat residual is present
    craft.aero.atmosphereLayer = 'EXOSPHERE';
    if (craft.flowSample) craft.flowSample.density = 0;
    craft.aero.reentryHeatFactor = 0.88;
    hud.update(sim, fakeRenderer, { ...signals, tempC: -65 }, dossier, FAKE_JEV, FIXED_DT);
    const vacChip = elements.get('#hud-planet-chip')!.textContent;
    expect(vacChip).toContain('• VAC •');
    expect(vacChip).not.toContain('°C');
    expect(vacChip).not.toContain('SKIN');

    // 4. Normal atmospheric flight at threshold (0.15) reports ambient +8°C
    craft.aero.atmosphereLayer = 'TROPOSPHERE';
    if (craft.flowSample) craft.flowSample.density = 1.1;
    craft.aero.reentryHeatFactor = 0.15;
    hud.update(sim, fakeRenderer, { ...signals, tempC: 8 }, dossier, FAKE_JEV, FIXED_DT);
    const normalChip = elements.get('#hud-planet-chip')!.textContent;
    expect(normalChip).toContain('• +8°C •');
    expect(normalChip).not.toContain('SKIN');

    // 5. Non-finite reentryHeatFactor safely falls back to ambient temp
    craft.aero.reentryHeatFactor = Number.NaN;
    hud.update(sim, fakeRenderer, { ...signals, tempC: 8 }, dossier, FAKE_JEV, FIXED_DT);
    expect(elements.get('#hud-planet-chip')!.textContent).toContain('• +8°C •');
  });
});
