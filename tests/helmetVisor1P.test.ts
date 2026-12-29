import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeHelmetNdcBounds,
  createHelmetVisor,
  type HelmetVisorSystem,
} from '../src/cockpit/helmetVisor';
import { disposeCockpitPbrMaps } from '../src/cockpit/pbrTextures';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { qFromAxisAngle, vec3 } from '../src/sim/math';
import {
  createEmptyLocomotionVisorTelemetry,
  type LocomotionVisorTelemetry,
  type VehicleMode,
} from '../src/sim/vehicleMode';

function installCanvasMock(): void {
  const makeGradient = () => ({ addColorStop: vi.fn() });
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: vi.fn(makeGradient),
    createRadialGradient: vi.fn(makeGradient),
    createPattern: vi.fn(() => null),
    setLineDash: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    createImageData: (w: number, h: number) => ({
      width: Math.max(1, w),
      height: Math.max(1, h),
      data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: Math.max(1, w),
      height: Math.max(1, h),
      data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
    }),
  };
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 256,
      height: 256,
      style: {},
      getContext: () => ctx,
    }),
  });
}

function getVisorShaderMaterial(visor: HelmetVisorSystem): THREE.ShaderMaterial {
  const helmetScene = visor.root.userData.helmetScene as THREE.Scene;
  let found: THREE.ShaderMaterial | null = null;
  helmetScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) {
      found = obj.material;
    }
  });
  expect(found).not.toBeNull();
  return found!;
}

function makeLocomotionTelemetry(
  overrides: Partial<LocomotionVisorTelemetry> = {}
): LocomotionVisorTelemetry {
  return {
    ...createEmptyLocomotionVisorTelemetry(),
    mode: 'on_foot',
    cameraMode: 'first_person',
    firstPerson: true,
    grounded: true,
    stamina: 1,
    breathRateHz: 0.25,
    heartRateBpm: 68,
    ...overrides,
  };
}

function stripGlslComments(glsl: string): string {
  return glsl
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function extractSmoothstepArgs(glsl: string): Array<[string, string, string]> {
  const results: Array<[string, string, string]> = [];
  const token = 'smoothstep(';
  let idx = 0;
  while ((idx = glsl.indexOf(token, idx)) !== -1) {
    let pos = idx + token.length;
    let depth = 1;
    const args: string[] = [];
    let start = pos;
    while (pos < glsl.length && depth > 0) {
      const ch = glsl[pos];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          args.push(glsl.slice(start, pos).trim());
          break;
        }
      } else if (ch === ',' && depth === 1) {
        args.push(glsl.slice(start, pos).trim());
        start = pos + 1;
      }
      pos += 1;
    }
    if (args.length === 3) {
      results.push([args[0], args[1], args[2]]);
    }
    idx = pos + 1;
  }
  return results;
}

describe('HelmetVisor D12 Full-Body 1P Mode', () => {
  beforeEach(() => {
    installCanvasMock();
  });

  afterEach(() => {
    disposeCockpitPbrMaps();
    vi.unstubAllGlobals();
  });

  it('tracks sun glare strictly by live cameraWorldQuat (never parked craft.quat)', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'visor_1p_sun_test',
        title: 'Sun Test',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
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
            pos: vec3(0, 180, 0),
            vel: vec3(0, 0, -40),
            // Intentionally rotated parked craft quaternion pointing elsewhere
            quat: qFromAxisAngle(vec3(0, 1, 0), Math.PI * 0.75),
          },
        ],
      });
      const signals = sim.step({}, FIXED_DT);
      const craft = sim.getPlayer()!;
      visor.update(craft, signals, 0.05);

      const sunDirWorld = new THREE.Vector3(0, 0, -1).normalize();
      const tel = makeLocomotionTelemetry();

      // Looking straight toward the sun (-Z): camera-local sunDir is (0, 0, -1)
      const camForward = new THREE.Quaternion();
      for (let i = 0; i < 40; i++) {
        visor.updateFromLocomotion(tel, camForward, sunDirWorld, 15, 0.05, i * 0.05);
      }
      const sunCamForward = (mat.uniforms.uSunDirCam.value as THREE.Vector3).clone();
      expect(sunCamForward.x).toBeCloseTo(0, 4);
      expect(sunCamForward.y).toBeCloseTo(0, 4);
      expect(sunCamForward.z).toBeCloseTo(-1, 4);
      const photoFacingSun = Number(mat.uniforms.uPhotochromic.value);

      // Rotate live camera 90° left (+Y): world -Z sun moves to camera's RIGHT (+X)
      const camTurnLeft90 = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        Math.PI * 0.5
      );
      visor.updateFromLocomotion(tel, camTurnLeft90, sunDirWorld, 15, 0.016, 2.016);
      const sunCamLeft90 = (mat.uniforms.uSunDirCam.value as THREE.Vector3).clone();
      expect(sunCamLeft90.x).toBeCloseTo(1, 4);
      expect(sunCamLeft90.y).toBeCloseTo(0, 4);
      expect(sunCamLeft90.z).toBeCloseTo(0, 4);

      // Rotate live camera 180° away from sun: world -Z sun moves behind camera (+Z) and glare eases
      const camAway = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        Math.PI
      );
      for (let i = 0; i < 45; i++) {
        visor.updateFromLocomotion(tel, camAway, sunDirWorld, 15, 0.05, 2.1 + i * 0.05);
      }
      const sunCamAway = (mat.uniforms.uSunDirCam.value as THREE.Vector3).clone();
      expect(sunCamAway.z).toBeCloseTo(1, 4);
      expect(Number(mat.uniforms.uPhotochromic.value)).toBeLessThan(photoFacingSun - 0.35);

      // Verify parked craft.quat changes have zero effect during locomotion mode
      craft.quat = qFromAxisAngle(vec3(1, 0, 0), 1.1);
      const arbitQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, -0.8, 0.1, 'YXZ'));
      const arbitSun = new THREE.Vector3(0.4, 0.65, -0.64).normalize();
      const expected = arbitSun.clone().applyQuaternion(arbitQuat.clone().invert()).normalize();
      visor.updateFromLocomotion(tel, arbitQuat, arbitSun, 15, 0.016, 5.0);
      const actual = mat.uniforms.uSunDirCam.value as THREE.Vector3;
      expect(actual.distanceTo(expected)).toBeLessThan(1e-5);
    } finally {
      visor.dispose();
    }
  });

  it('drives cold breath condensation in Borealis (<0°C) vs Vulcan thermal shimmer and heartRateBpm pulse', () => {
    const coldVisor = createHelmetVisor('sol_drifter');
    const hotVisor = createHelmetVisor('sol_drifter');
    const exertedVisor = createHelmetVisor('sol_drifter');
    try {
      const coldMat = getVisorShaderMaterial(coldVisor);
      const hotMat = getVisorShaderMaterial(hotVisor);
      const exertedMat = getVisorShaderMaterial(exertedVisor);
      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(-0.3, 0.6, -0.7).normalize();

      // Borealis freezing cold (-14°C), resting breath/HR
      const coldTel = makeLocomotionTelemetry({
        heatLoad: 0,
        frostLoad: 0.25,
        breathRateHz: 0.25,
        heartRateBpm: 68,
      });
      let coldMaxWave = 0;
      let coldMaxPulse = 0;
      for (let i = 0; i < 80; i++) {
        coldVisor.updateFromLocomotion(coldTel, quat, sun, -14, 0.05, i * 0.05);
        coldMaxWave = Math.max(coldMaxWave, Number(coldMat.uniforms.uBreathWave.value));
        coldMaxPulse = Math.max(coldMaxPulse, Number(coldMat.uniforms.uHeartbeatPulse.value));
      }

      // Vulcan hot (+58°C) + high heatLoad, resting breath/HR
      const hotTel = makeLocomotionTelemetry({
        heatLoad: 0.82,
        frostLoad: 0,
        breathRateHz: 0.25,
        heartRateBpm: 68,
      });
      for (let i = 0; i < 80; i++) {
        hotVisor.updateFromLocomotion(hotTel, quat, sun, 58, 0.05, i * 0.05);
      }

      // Cold has strong breath condensation & zero thermal shimmer; hot has strong thermal shimmer & zero condensation
      expect(Number(coldMat.uniforms.uBreathCondense.value)).toBeGreaterThan(0.8);
      expect(coldMaxWave).toBeGreaterThan(0.4);
      expect(Number(coldMat.uniforms.uVolcanicFactor.value)).toBeLessThan(0.01);
      expect(coldMaxPulse).toBe(0);

      expect(Number(hotMat.uniforms.uVolcanicFactor.value)).toBeGreaterThan(0.7);
      expect(Number(hotMat.uniforms.uBreathCondense.value)).toBeLessThan(0.01);

      // High breathRateHz + high heartRateBpm drives condensation even in mild air AND lub-dub pulse
      const exertedTel = makeLocomotionTelemetry({
        heatLoad: 0,
        frostLoad: 0,
        breathRateHz: 1.15,
        heartRateBpm: 175,
        stamina: 0.25,
      });
      let exertedMaxPulse = 0;
      for (let i = 0; i < 80; i++) {
        exertedVisor.updateFromLocomotion(exertedTel, quat, sun, 18, 0.03, i * 0.03);
        exertedMaxPulse = Math.max(
          exertedMaxPulse,
          Number(exertedMat.uniforms.uHeartbeatPulse.value)
        );
      }
      expect(Number(exertedMat.uniforms.uBreathCondense.value)).toBeGreaterThan(0.6);
      expect(exertedMaxPulse).toBeGreaterThan(0.5);
    } finally {
      coldVisor.dispose();
      hotVisor.dispose();
      exertedVisor.dispose();
    }
  });

  it('gates the 2-3 px anti-nausea fixation dot strictly to firstPerson && mode === on_foot', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(0, 0.6, -0.8).normalize();

      const cases: Array<{ mode: VehicleMode; firstPerson: boolean; expected: number }> = [
        { mode: 'on_foot', firstPerson: true, expected: 1 },
        { mode: 'on_foot', firstPerson: false, expected: 0 },
        { mode: 'hoverboard', firstPerson: true, expected: 0 },
        { mode: 'windsurf', firstPerson: true, expected: 0 },
        { mode: 'boarding', firstPerson: true, expected: 0 },
        { mode: 'aircraft', firstPerson: true, expected: 0 },
      ];

      for (const c of cases) {
        visor.updateFromLocomotion(
          makeLocomotionTelemetry({ mode: c.mode, firstPerson: c.firstPerson }),
          quat,
          sun,
          15,
          0.016,
          1.0
        );
        expect(
          Number(mat.uniforms.uFixationDot.value),
          `mode=${c.mode}, firstPerson=${c.firstPerson}`
        ).toBe(c.expected);
      }

      // renderPass updates uViewportSize from renderer drawing buffer without throwing
      const mockRenderer = {
        autoClear: true,
        getDrawingBufferSize: (out: THREE.Vector2) => out.set(1920, 1080),
        clearDepth: vi.fn(),
        render: vi.fn(),
      } as unknown as THREE.WebGLRenderer;
      const cam = new THREE.PerspectiveCamera(86, 16 / 9, 0.08, 10000);
      visor.renderPass(mockRenderer, cam);
      const vp = mat.uniforms.uViewportSize.value as THREE.Vector2;
      expect(vp.x).toBe(1920);
      expect(vp.y).toBe(1080);

      // Verify dot smoothstep spans 2-3 px diameter (radius 0.85..1.45 px -> diameter 1.7..2.9 px)
      const dotIdx = mat.fragmentShader.indexOf('if (uFixationDot >');
      expect(dotIdx).toBeGreaterThan(-1);
      const dotCalls = extractSmoothstepArgs(mat.fragmentShader.slice(dotIdx, dotIdx + 280));
      expect(dotCalls.length).toBeGreaterThanOrEqual(1);
      const [loStr, hiStr] = dotCalls[0];
      const loPx = Number(loStr);
      const hiPx = Number(hiStr);
      expect(loPx).toBeLessThan(hiPx);
      expect(hiPx * 2).toBeGreaterThanOrEqual(2.0);
      expect(hiPx * 2).toBeLessThanOrEqual(3.0);
    } finally {
      visor.dispose();
    }
  });

  it('activates peripheral Runner Flow streaks smoothly above speedMps > 9.5 with >= 88% clear aperture', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(0, 0.5, -0.85).normalize();

      // Strictly 0 at or below 9.5 m/s
      for (const speed of [0, 5.2, 9.5]) {
        for (let i = 0; i < 15; i++) {
          visor.updateFromLocomotion(
            makeLocomotionTelemetry({ speedMps: speed, flowMeter: 0.9 }),
            quat,
            sun,
            15,
            0.03,
            i * 0.03
          );
        }
        expect(Number(mat.uniforms.uFlowStreaks.value), `speed=${speed}`).toBe(0);
      }

      // Smooth ramp above 9.5 m/s
      const sampleSpeed = (speedMps: number, flowMeter = 0.8) => {
        for (let i = 0; i < 50; i++) {
          visor.updateFromLocomotion(
            makeLocomotionTelemetry({ speedMps, flowMeter }),
            quat,
            sun,
            15,
            0.04,
            i * 0.04
          );
        }
        return Number(mat.uniforms.uFlowStreaks.value);
      };
      const v9_8 = sampleSpeed(9.8, 0.8);
      const v11_5 = sampleSpeed(11.5, 0.8);
      const v13_5 = sampleSpeed(13.5, 0.8);
      const v13_5HighFlow = sampleSpeed(13.5, 1.0);
      expect(v9_8).toBeGreaterThan(0);
      expect(v9_8).toBeLessThan(0.08);
      expect(v11_5).toBeGreaterThan(v9_8);
      expect(v13_5).toBeGreaterThan(v11_5);
      expect(v13_5HighFlow).toBeGreaterThanOrEqual(v13_5);

      // Shader enforces clear central 70%+ aperture (radOval > 0.76)
      expect(mat.fragmentShader).toContain('if (uFlowStreaks > 0.005 && radOval > 0.76)');

      // Physical helmet aperture stays >= 88% open across supported FOVs and aspects
      for (const aspect of [4 / 3, 16 / 10, 16 / 9, 21 / 9]) {
        for (const fov of [84, 86, 95, 104]) {
          const bounds = computeHelmetNdcBounds(fov, aspect);
          expect(
            bounds.openAreaFraction,
            `openAreaFraction fov=${fov} aspect=${aspect.toFixed(2)}`
          ).toBeGreaterThanOrEqual(0.88);
        }
      }
    } finally {
      visor.dispose();
    }
  });

  it('suppresses all false aircraft STALL / TERRAIN / GLOC / blackout / redout alarms when mode !== aircraft', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'visor_alarm_suppress',
        title: 'Alarm Suppress',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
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
            pos: vec3(0, 120, 0),
            vel: vec3(0, -15, -20),
          },
        ],
      });
      const signals = sim.step({}, FIXED_DT);
      const craft = sim.getPlayer()!;
      craft.aero.isStalled = true;
      craft.aero.greyoutFactor = 0.85;
      craft.aero.blackoutFactor = 0.75;
      craft.aero.redoutFactor = 0.4;
      craft.aero.adrenalineIntensity = 0.9;
      craft.aero.reentryHeatFactor = 0.95;
      signals.playerTerrainWarn = true;
      signals.playerStallMargin = -0.15;

      for (let i = 0; i < 40; i++) {
        visor.update(craft, signals, 0.05, undefined, true, 86, 1.6, {
          reentryHeatFactor: 0.95,
        });
      }
      expect(Number(mat.uniforms.uWarnLevel.value)).toBeGreaterThan(0.5);
      expect(Number(mat.uniforms.uGloc.value)).toBeGreaterThan(0.7);
      expect(Number(mat.uniforms.uBlackout.value)).toBeGreaterThan(0.6);
      expect(Number(mat.uniforms.uRedout.value)).toBeGreaterThan(0.3);
      expect(Number(mat.uniforms.uAdrenaline.value)).toBeGreaterThan(0.8);

      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(0, 0.5, -0.85).normalize();
      for (const mode of ['on_foot', 'hoverboard', 'windsurf', 'boarding'] as const) {
        visor.updateFromLocomotion(
          makeLocomotionTelemetry({ mode, firstPerson: mode === 'on_foot' }),
          quat,
          sun,
          15,
          0.016,
          3.0
        );
        expect(Number(mat.uniforms.uWarnLevel.value), `${mode} uWarnLevel`).toBe(0);
        expect(Number(mat.uniforms.uAdvisoryLevel.value), `${mode} uAdvisoryLevel`).toBe(0);
        expect(Number(mat.uniforms.uGloc.value), `${mode} uGloc`).toBe(0);
        expect(Number(mat.uniforms.uBlackout.value), `${mode} uBlackout`).toBe(0);
        expect(Number(mat.uniforms.uRedout.value), `${mode} uRedout`).toBe(0);
        expect(Number(mat.uniforms.uAdrenaline.value), `${mode} uAdrenaline`).toBe(0);
      }

      // Returning to aircraft mode clears on-foot fixation dot & flow streaks cleanly
      visor.updateFromLocomotion(
        makeLocomotionTelemetry({ mode: 'on_foot', firstPerson: true, speedMps: 13.5 }),
        quat,
        sun,
        15,
        0.05,
        4.0
      );
      expect(Number(mat.uniforms.uFixationDot.value)).toBe(1);
      expect(Number(mat.uniforms.uFlowStreaks.value)).toBeGreaterThan(0);

      visor.update(craft, signals, 0.05);
      expect(Number(mat.uniforms.uFixationDot.value)).toBe(0);
      expect(Number(mat.uniforms.uFlowStreaks.value)).toBe(0);
    } finally {
      visor.dispose();
    }
  });

  it('keeps zero-GC uniform object stability and finite outputs under hostile NaN inputs', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const sunRef = mat.uniforms.uSunDirCam.value;
      const sunColRef = mat.uniforms.uSunColor.value;
      const skyRef = mat.uniforms.uSkyBounce.value;
      const vpRef = mat.uniforms.uViewportSize.value;

      const tel = makeLocomotionTelemetry({ speedMps: 12.2, breathRateHz: 0.7, heartRateBpm: 145 });
      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(0.3, 0.5, -0.8).normalize();
      for (let i = 0; i < 200; i++) {
        quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), i * 0.03);
        visor.updateFromLocomotion(tel, quat, sun, -6, 0.016, i * 0.016);
      }
      expect(mat.uniforms.uSunDirCam.value).toBe(sunRef);
      expect(mat.uniforms.uSunColor.value).toBe(sunColRef);
      expect(mat.uniforms.uSkyBounce.value).toBe(skyRef);
      expect(mat.uniforms.uViewportSize.value).toBe(vpRef);

      // Hostile NaN / Infinity / zero-vector input resilience
      const hostileTel = makeLocomotionTelemetry({
        speedMps: Number.NaN,
        flowMeter: Number.POSITIVE_INFINITY,
        breathRateHz: Number.NaN,
        heartRateBpm: Number.NEGATIVE_INFINITY,
        heatLoad: Number.NaN,
        frostLoad: Number.POSITIVE_INFINITY,
        stamina: Number.NaN,
      });
      visor.updateFromLocomotion(
        hostileTel,
        new THREE.Quaternion(0, 0, 0, 0),
        new THREE.Vector3(0, 0, 0),
        Number.NaN,
        Number.NaN,
        Number.POSITIVE_INFINITY
      );
      for (const [name, entry] of Object.entries(mat.uniforms)) {
        const val = entry.value;
        if (typeof val === 'number') {
          expect(Number.isFinite(val), `${name} finite`).toBe(true);
        } else if (val instanceof THREE.Vector3) {
          expect(Number.isFinite(val.x) && Number.isFinite(val.y) && Number.isFinite(val.z), `${name} finite`).toBe(true);
        } else if (val instanceof THREE.Vector2) {
          expect(Number.isFinite(val.x) && Number.isFinite(val.y), `${name} finite`).toBe(true);
        } else if (val instanceof THREE.Color) {
          expect(Number.isFinite(val.r) && Number.isFinite(val.g) && Number.isFinite(val.b), `${name} finite`).toBe(true);
        }
      }
    } finally {
      visor.dispose();
    }
  });

  it('passes GLSL shader hygiene (zero reserved words, zero inverted smoothstep, zero dead uniforms)', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const vertClean = stripGlslComments(mat.vertexShader);
      const fragClean = stripGlslComments(mat.fragmentShader);
      const combined = `${vertClean}\n${fragClean}`;

      // 1. Zero GLSL ES reserved words used as identifiers
      const reservedWords = ['sample', 'half', 'fixed', 'active', 'input', 'output', 'filter'];
      for (const word of reservedWords) {
        const re = new RegExp(`\\b${word}\\b`);
        expect(re.test(combined), `GLSL must not contain reserved word "${word}"`).toBe(false);
      }

      // 2. Zero inverted smoothstep(a, b, x)
      const calls = [
        ...extractSmoothstepArgs(vertClean),
        ...extractSmoothstepArgs(fragClean),
      ];
      expect(calls.length).toBeGreaterThan(15);
      for (const [loRaw, hiRaw, xExpr] of calls) {
        const lo = Number(loRaw);
        const hi = Number(hiRaw);
        if (loRaw !== '' && hiRaw !== '' && Number.isFinite(lo) && Number.isFinite(hi)) {
          expect(lo, `smoothstep(${loRaw}, ${hiRaw}, ${xExpr})`).toBeLessThan(hi);
        }
      }

      // 3. Zero dead uniforms: every declared uniform is referenced in shader body & present in mat.uniforms
      const declaredUniforms = new Set<string>();
      const declRegex = /\buniform\s+\w+\s+(\w+)\s*;/g;
      for (const src of [vertClean, fragClean]) {
        let m: RegExpExecArray | null;
        while ((m = declRegex.exec(src)) !== null) {
          declaredUniforms.add(m[1]);
        }
      }
      expect(declaredUniforms.size).toBeGreaterThanOrEqual(20);
      for (const uName of declaredUniforms) {
        expect(mat.uniforms[uName], `mat.uniforms must define ${uName}`).toBeDefined();
        const bodyWithoutDecl = combined.replace(
          new RegExp(`\\buniform\\s+\\w+\\s+${uName}\\s*;`, 'g'),
          ''
        );
        expect(
          new RegExp(`\\b${uName}\\b`).test(bodyWithoutDecl),
          `uniform ${uName} must be referenced in GLSL body`
        ).toBe(true);
      }
      for (const uName of Object.keys(mat.uniforms)) {
        expect(declaredUniforms.has(uName), `mat.uniforms.${uName} must be declared in GLSL`).toBe(
          true
        );
      }

      // 4. Zero unsafe pow(neg) on breath lobes
      expect(fragClean).not.toContain('pow((ndc.x');
    } finally {
      visor.dispose();
    }
  });

  it('hides boom-mic group outside aircraft mode and anchors boom arm past left cheek bezel', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const helmetScene = visor.root.userData.helmetScene as THREE.Scene;
      const micGroup = helmetScene.getObjectByName('PilotHelmetBoomMicGroup');
      expect(micGroup).toBeDefined();

      // Verify gooseneck boom tube starts past -1.0 NDC at z=-0.182 (no floating gap in aircraft mode)
      const baseTanH = Math.tan((86 * Math.PI) / 360) * 1.6;
      const tubeMesh = micGroup!.children.find(
        (c) => c instanceof THREE.Mesh && c.geometry instanceof THREE.TubeGeometry
      ) as THREE.Mesh | undefined;
      expect(tubeMesh).toBeDefined();
      const posAttr = tubeMesh!.geometry.getAttribute('position') as THREE.BufferAttribute;
      let minRootNdcX = Infinity;
      for (let i = 0; i < posAttr.count; i++) {
        const ndcX = posAttr.getX(i) / (Math.max(0.04, -posAttr.getZ(i)) * baseTanH);
        if (ndcX < minRootNdcX) minRootNdcX = ndcX;
      }
      expect(minRootNdcX).toBeLessThanOrEqual(-1.0);

      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(0, 0.5, -0.85).normalize();
      for (const mode of ['on_foot', 'hoverboard', 'windsurf', 'boarding'] as const) {
        visor.updateFromLocomotion(
          makeLocomotionTelemetry({ mode, firstPerson: true }),
          quat,
          sun,
          15,
          0.016,
          1.0
        );
        expect(micGroup!.visible, `micGroup hidden in ${mode}`).toBe(false);
      }

      // Restores boom-mic inside aircraft cockpit update()
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'visor_mic_restore',
        title: 'Mic Restore',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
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
            pos: vec3(0, 200, 0),
            vel: vec3(0, 0, -50),
          },
        ],
      });
      const signals = sim.step({}, FIXED_DT);
      visor.update(sim.getPlayer()!, signals, 0.016);
      expect(micGroup!.visible).toBe(true);
    } finally {
      visor.dispose();
    }
  });

  it('preserves optional worldAuroraFactor on foot and gates breath condensation strictly off >= 20°C', () => {
    const visor = createHelmetVisor('sol_drifter');
    try {
      const mat = getVisorShaderMaterial(visor);
      const quat = new THREE.Quaternion();
      const sun = new THREE.Vector3(0, 0.5, -0.85).normalize();

      // Borealis on-foot with optional worldAuroraFactor keeps subtle aurora rim & cold breath mist
      const borealisTel = {
        ...makeLocomotionTelemetry({
          mode: 'on_foot',
          firstPerson: true,
          frostLoad: 0.4,
          breathRateHz: 0.9,
          stamina: 0.4,
        }),
        worldAuroraFactor: 0.85,
      } as LocomotionVisorTelemetry;
      for (let i = 0; i < 60; i++) {
        visor.updateFromLocomotion(borealisTel, quat, sun, -14, 0.04, i * 0.04);
      }
      expect(Number(mat.uniforms.uAuroraFactor.value)).toBeGreaterThan(0.7);
      expect(Number(mat.uniforms.uBreathCondense.value)).toBeGreaterThan(0.7);

      // Instant jump to Vulcan (+48°C) with heavy breathing & stale frostLoad zeroes breath mist immediately
      const vulcanTel = {
        ...makeLocomotionTelemetry({
          mode: 'on_foot',
          firstPerson: true,
          frostLoad: 0.5,
          heatLoad: 0.7,
          breathRateHz: 1.25,
          stamina: 0.1,
        }),
        worldAuroraFactor: 0,
      } as LocomotionVisorTelemetry;
      visor.updateFromLocomotion(vulcanTel, quat, sun, 48, 0.016, 3.0);
      expect(Number(mat.uniforms.uBreathCondense.value)).toBe(0);
      expect(Number(mat.uniforms.uBreathWave.value)).toBe(0);

      // Boundary 20°C stays strictly zero even under exertion
      visor.updateFromLocomotion(vulcanTel, quat, sun, 20, 0.05, 3.1);
      expect(Number(mat.uniforms.uBreathCondense.value)).toBe(0);

      // Omitting worldAuroraFactor decays aurora smoothly to zero (backwards compatible)
      for (let i = 0; i < 50; i++) {
        visor.updateFromLocomotion(
          makeLocomotionTelemetry({ mode: 'on_foot', firstPerson: true }),
          quat,
          sun,
          48,
          0.04,
          3.2 + i * 0.04
        );
      }
      expect(Number(mat.uniforms.uAuroraFactor.value)).toBeLessThan(0.05);

      // Aircraft mode: climate switch clears Borealis aurora/breath AND pilotThermalStress at +48°C produces zero mist
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'visor_climate_reset',
        title: 'Climate Reset',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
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
            pos: vec3(0, 500, 0),
            vel: vec3(0, 0, -60),
          },
        ],
      });
      const signals = sim.step({}, FIXED_DT);
      const craft = sim.getPlayer()!;
      craft.aero.tempC = -16;
      craft.aero.worldAuroraFactor = 0.9;
      for (let i = 0; i < 50; i++) {
        visor.update(craft, { ...signals, climateId: 'polar_aurora', tempC: -16 }, 0.04);
      }
      expect(Number(mat.uniforms.uAuroraFactor.value)).toBeGreaterThan(0.7);
      expect(Number(mat.uniforms.uBreathCondense.value)).toBeGreaterThan(0.5);

      // Switch to Vulcan (+48°C, pilotThermalStress = 1.0): env smoothers reset & breath mist stays strictly 0
      craft.aero.tempC = 48;
      craft.aero.pilotThermalStress = 1.0;
      craft.aero.worldAuroraFactor = 0;
      visor.update(craft, { ...signals, climateId: 'volcanic_caldera', tempC: 48 }, 0.016);
      expect(Number(mat.uniforms.uAuroraFactor.value)).toBe(0);
      expect(Number(mat.uniforms.uBreathCondense.value)).toBe(0);
      expect(Number(mat.uniforms.uBreathWave.value)).toBe(0);

      // Explicit resetEnvSmoothers() clears photochromic/volcanic/reentry immediately
      craft.aero.reentryHeatFactor = 0.9;
      for (let i = 0; i < 30; i++) {
        visor.update(craft, { ...signals, climateId: 'volcanic_caldera', tempC: 48 }, 0.04);
      }
      expect(Number(mat.uniforms.uReentryHeat.value)).toBeGreaterThan(0.6);
      visor.resetEnvSmoothers();
      expect(Number(mat.uniforms.uReentryHeat.value)).toBe(0);
      expect(Number(mat.uniforms.uVolcanicFactor.value)).toBe(0);
      expect(Number(mat.uniforms.uPhotochromic.value)).toBe(0);
      expect(Number(mat.uniforms.uBreathCondense.value)).toBe(0);
    } finally {
      visor.dispose();
    }
  });
});
