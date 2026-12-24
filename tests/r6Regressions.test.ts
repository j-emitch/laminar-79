import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import {
  computeChronosDartKeyframes,
  createChronosDartMount,
} from '../src/boarding/mountChronosDart';
import { createMountOrchestrator } from '../src/boarding/mountOrchestrator';
import { computeStardustKeyframes } from '../src/boarding/mountStardust';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import {
  buildCockpitForTier,
  disposeCockpitStaticTextureCaches,
} from '../src/cockpit/cockpitBuilder';
import { EmbodiedPilotRig, disposeIkHandStaticCaches } from '../src/cockpit/ikHands';
import { createDefaultDossier } from '../src/ai/dossier';
import type { JevTelemetrySnapshot } from '../src/ai/jevClient';
import { DirectiveDirector } from '../src/hud/directiveDirector';
import { expeditionSky } from '../src/render/expeditionSky';
import { FlightHud } from '../src/render/hud';
import { RegionPreparation } from '../src/render/regionPreparation';
import type { WorldRenderer } from '../src/render/worldRenderer';
import { CoandaRadialAero, PlasmaSheathAero, WaveriderAero } from '../src/sim/aero';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { quatIdentity, vec3, type Quat, type Vec3 } from '../src/sim/math';
import { computeWorldAtmosphereProfile } from '../src/sim/passage';
import { spawnHarmonicDisc, stepHarmonicDiscs } from '../src/sim/projectiles';
import { RegionTerrain } from '../src/sim/regionTerrain';
import type { ScenicLandmarkKind } from '../src/sim/terrain';
import type { AircraftState, CraftTierId, FlowSample, SimSignals } from '../src/sim/types';
import {
  createEmptyBoardingState,
  type BoardingTransitionState,
} from '../src/sim/vehicleMode';
import { createSpeederScene } from '../src/render/speederScene';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';
import { createWindsurfVisual } from '../src/speeders/windsurfModel';
import { getGroundRampsForBiome } from '../src/surface/groundRamps';
import { createEmptyWaterSample, sampleWaterSurface } from '../src/surface/waterWaves';

// ============================================================================
// Shared Headless Helpers
// ============================================================================

function getEncounterById(id: string): EncounterDefinition {
  const enc = ENCOUNTERS.find((e) => e.id === id);
  if (!enc) throw new Error(`Encounter not found: ${id}`);
  return enc;
}

function createSimForTier(
  tier: CraftTierId,
  encounterId = 'calibration',
  options?: {
    expedition?: boolean;
    pos?: Vec3;
    vel?: Vec3;
    quat?: Quat;
    step?: boolean;
  }
): { sim: FluidSimEngine; enc: EncounterDefinition; craft: AircraftState } {
  const enc = getEncounterById(encounterId);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...enc,
    encounterId: enc.id,
    expedition: options?.expedition ?? false,
    spawns: [
      {
        id: 'player',
        name: 'Pilot',
        isPlayer: true,
        tier,
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: options?.pos ?? enc.playerSpawnPos,
        vel: options?.vel ?? enc.playerSpawnVel,
        quat: options?.quat,
        autoTrim: false,
      },
    ],
  });
  if (options?.step !== false) {
    sim.step({}, FIXED_DT);
  }
  const craft = sim.getPlayer()!;
  return { sim, enc, craft };
}

function makeFlowSample(
  density: number,
  velocity: Vec3 = vec3(0, 0, 0),
  terrainAgl?: number
): FlowSample {
  return {
    velocity,
    density,
    turbulence: 0,
    shearProximity: 0,
    shearDeltaU: 0,
    thermalUpdraft: 0,
    wakeUpwash: 0,
    wakeCoreHazard: 0,
    wakeOwnerId: null,
    terrainAgl,
  };
}

function stubCanvasDocument(): void {
  const makeCtx = () => {
    const grad = () => ({ addColorStop: vi.fn() });
    return {
      fillStyle: '#000',
      strokeStyle: '#000',
      font: '12px monospace',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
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
      createLinearGradient: vi.fn(grad),
      createRadialGradient: vi.fn(grad),
      createPattern: vi.fn(() => null),
      setLineDash: vi.fn(),
      getLineDash: vi.fn(() => []),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      resetTransform: vi.fn(),
      drawImage: vi.fn(),
      putImageData: vi.fn(),
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
    };
  };
  const makeEl = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const styleObj: Record<string, unknown> = {
      display: '',
      color: '',
      background: '',
      borderColor: '',
      boxShadow: '',
      opacity: '',
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
      removeProperty(k: string) {
        delete styleObj[k];
      },
    };
    const elements = new Map<string, Record<string, unknown>>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      width: 256,
      height: 256,
      innerHTML: '',
      textContent: '',
      className: '',
      hidden: false,
      dataset: {},
      style: styleObj,
      children: [] as unknown[],
      classList: {
        add: (...names: string[]) => names.forEach((n) => classes.add(n)),
        remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
        contains: (n: string) => classes.has(n),
        toggle: (n: string, force?: boolean) => {
          const next = force ?? !classes.has(n);
          if (next) classes.add(n);
          else classes.delete(n);
          return next;
        },
      },
      getContext: (type: string) => (type === '2d' ? makeCtx() : null),
      toDataURL: () => 'data:image/png;base64,',
      appendChild: <T>(c: T): T => {
        (el.children as unknown[]).push(c);
        return c;
      },
      setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => attrs.delete(k),
      querySelector: (sel: string) => {
        let found = elements.get(sel);
        if (!found) {
          found = makeEl('div');
          elements.set(sel, found);
        }
        return found;
      },
      querySelectorAll: () => [],
    };
    return el;
  };
  vi.stubGlobal('document', {
    createElement: (tag: string) => makeEl(tag),
  });
}

function createStubHudRoot(): HTMLElement {
  const elements = new Map<string, Record<string, unknown>>();
  const makeEl = (): Record<string, unknown> => {
    const classes = new Set<string>();
    const styleObj: Record<string, unknown> = {
      display: '',
      color: '',
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
      removeProperty(k: string) {
        delete styleObj[k];
      },
    };
    const el: Record<string, unknown> = {
      innerHTML: '',
      textContent: '',
      hidden: false,
      dataset: {},
      style: styleObj,
      classList: {
        add: (...names: string[]) => names.forEach((n) => classes.add(n)),
        remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
        contains: (n: string) => classes.has(n),
        toggle: (n: string, force?: boolean) => {
          const next = force ?? !classes.has(n);
          if (next) classes.add(n);
          else classes.delete(n);
          return next;
        },
      },
      appendChild: <T>(c: T): T => c,
      setAttribute: vi.fn(),
      getAttribute: () => null,
      removeAttribute: vi.fn(),
      querySelector: (sel: string) => {
        let found = elements.get(sel);
        if (!found) {
          found = makeEl();
          elements.set(sel, found);
        }
        return found;
      },
      querySelectorAll: () => [],
    };
    return el;
  };
  vi.stubGlobal('document', { createElement: () => makeEl() });
  return makeEl() as unknown as HTMLElement;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ============================================================================
// 1. Vacuum Aero, Hydrofoil Trim, Ballistic Orbital Discs & Ceiling Guards
// ============================================================================

describe('R6 vacuum aerodynamics, hydrofoil trim, orbital discs & ceiling', () => {
  it('produces zero aero lift, drag, and torque at rho = 0 on CoandaRadialAero, PlasmaSheathAero, and WaveriderAero', () => {
    const field = new FlowField();
    const vacFlow = makeFlowSample(0, vec3(25, 10, -15), 3.0);
    const cases: Array<{
      tier: CraftTierId;
      model: CoandaRadialAero | PlasmaSheathAero | WaveriderAero;
    }> = [
      { tier: 'velvet_saucer', model: new CoandaRadialAero() },
      { tier: 'stardust', model: new PlasmaSheathAero() },
      { tier: 'chronos_dart', model: new WaveriderAero() },
    ];

    for (const { tier, model } of cases) {
      const { craft } = createSimForTier(tier, 'twin_mirrors', {
        pos: vec3(0, 1800, 0),
        vel: vec3(10, -12, -160),
        quat: quatIdentity(),
      });
      craft.controls.throttle = 0;
      craft.controls.pitch = 1;
      craft.controls.roll = 1;
      craft.controls.yaw = 1;
      craft.controls.signature = 0;
      craft.omega = vec3(1.2, -0.8, 0.9);
      craft.upgrades.counterRotatingRotor = true;
      craft.aero.overWater = true;

      const wrench = model.computeWrench(craft, field, vacFlow, FIXED_DT, 0, 0);
      expect(wrench.liftTotal, `${tier} vacuum lift`).toBe(0);
      expect(wrench.dragTotal, `${tier} vacuum drag`).toBe(0);
      expect(wrench.torqueBody.x, `${tier} vacuum torque.x`).toBeCloseTo(0, 6);
      expect(wrench.torqueBody.y, `${tier} vacuum torque.y`).toBeCloseTo(0, 6);
      expect(wrench.torqueBody.z, `${tier} vacuum torque.z`).toBeCloseTo(0, 6);
    }
  });

  it('activates CHRONOS-X hydrofoilTrim strictly when skimming <= 8 m over water and boosts WaveriderAero cushion/spray', () => {
    const enc = getEncounterById('twin_mirrors');
    const wl = enc.climateConfig.waterLevel;

    const sigKeys = {
      pitchUp: false,
      pitchDown: false,
      rollLeft: false,
      rollRight: false,
      yawLeft: false,
      yawRight: false,
      throttleUp: false,
      throttleDown: false,
      signature: true,
      resonanceLock: false,
      fireDisc: false,
    };

    // 500 m above water -> hydrofoilTrim === 0
    const high = createSimForTier('chronos_dart', 'twin_mirrors', {
      pos: vec3(0, wl + 500, 0),
      vel: vec3(0, 0, -90),
      step: false,
    });
    high.sim.step({ player: sigKeys }, FIXED_DT);
    expect(high.craft.aero.overWater).toBe(true);
    expect(high.craft.aero.hydrofoilTrim).toBe(0);

    // Skimming 4 m above water -> hydrofoilTrim > 0
    const low = createSimForTier('chronos_dart', 'twin_mirrors', {
      pos: vec3(0, wl + 4, 0),
      vel: vec3(0, 0, -90),
      step: false,
    });
    low.sim.step({ player: sigKeys }, FIXED_DT);
    expect(low.craft.aero.overWater).toBe(true);
    expect(low.craft.aero.hydrofoilTrim).toBeGreaterThan(0);

    // WaveriderAero hydro cushion: higher lift & lower drag when skimming over water with sig = 1
    const field = new FlowField();
    const air = makeFlowSample(1.225, vec3(0, 0, 0), 3.0);
    const aero = new WaveriderAero();

    const makeCraft = (overWater: boolean, sig: number): AircraftState => {
      const { craft } = createSimForTier('chronos_dart', 'twin_mirrors', {
        pos: vec3(0, wl + 3, 0),
        vel: vec3(0, 0, -80),
        quat: quatIdentity(),
      });
      craft.controls.throttle = 0;
      craft.controls.signature = sig;
      craft.aero.overWater = overWater;
      craft.aero.agl = 3.0;
      return craft;
    };

    const dry = aero.computeWrench(makeCraft(false, 1), field, air, FIXED_DT, 0, 0);
    const skimSig0 = aero.computeWrench(makeCraft(true, 0), field, air, FIXED_DT, 0, 0);
    const skimSig1 = aero.computeWrench(makeCraft(true, 1), field, air, FIXED_DT, 0, 0);

    expect(skimSig1.effectiveCl).toBeGreaterThan(dry.effectiveCl);
    expect(skimSig1.effectiveCl).toBeGreaterThan(skimSig0.effectiveCl);
    expect(skimSig1.effectiveCd).toBeLessThan(skimSig0.effectiveCd);
  });

  it('steps orbital harmonic discs ballistically with zero drag/entrainment/Magnus above Karman', () => {
    const enc = getEncounterById('calibration');
    const atmo = computeWorldAtmosphereProfile(enc.planetarySystem);
    const spawnY = atmo.karmanAltitudeM + 600;
    const { craft } = createSimForTier('stardust', 'calibration', {
      expedition: true,
      pos: vec3(0, spawnY, 0),
      vel: vec3(0, 0, -120),
    });
    craft.controls.roll = 1.0;

    const windyField = new FlowField();
    windyField.shearLayers = [
      {
        id: 'orbital_crosswind',
        altitude: spawnY,
        thickness: 400,
        upperWind: vec3(65, 18, -30),
        lowerWind: vec3(55, 12, -25),
        radius: 5000,
        centerX: 0,
        centerZ: 0,
        phaseOffset: 0,
      },
    ];
    const stillField = new FlowField();

    const dWindy = spawnHarmonicDisc(craft, true);
    dWindy.spinRate = 40;
    const dBallistic = {
      ...dWindy,
      pos: { ...dWindy.pos },
      prevPos: { ...dWindy.prevPos },
      vel: { ...dWindy.vel },
      spinAxis: { ...dWindy.spinAxis },
      spinRate: 0,
      trail: [{ ...dWindy.pos }],
    };

    for (let i = 0; i < 60; i++) {
      stepHarmonicDiscs(
        [dWindy],
        [craft],
        windyField,
        FIXED_DT,
        i * FIXED_DT,
        undefined,
        undefined,
        atmo,
        true
      );
      stepHarmonicDiscs(
        [dBallistic],
        [craft],
        stillField,
        FIXED_DT,
        i * FIXED_DT,
        undefined,
        undefined,
        atmo,
        true
      );
    }

    expect(dWindy.pos.x).toBeCloseTo(dBallistic.pos.x, 6);
    expect(dWindy.pos.y).toBeCloseTo(dBallistic.pos.y, 6);
    expect(dWindy.pos.z).toBeCloseTo(dBallistic.pos.z, 6);
    expect(dWindy.vel.x).toBeCloseTo(dBallistic.vel.x, 6);
    expect(dWindy.vel.z).toBeCloseTo(dBallistic.vel.z, 6);
  });

  it('spawns vacuum craft with machNumber === 0 on frame 0', () => {
    const enc = getEncounterById('calibration');
    const atmo = computeWorldAtmosphereProfile(enc.planetarySystem);
    const { craft } = createSimForTier('chronos_dart', 'calibration', {
      expedition: true,
      pos: vec3(0, atmo.karmanAltitudeM + 500, 0),
      vel: vec3(0, 0, -280),
      step: false,
    });
    expect(craft.aero.machNumber).toBe(0);
  });

  it('keeps non-expedition campaign ceiling (1100 m) on twin_mirrors and roche_slingshot below EXOSPHERE and karmanFraction < 1', () => {
    for (const world of ['twin_mirrors', 'roche_slingshot'] as const) {
      const { craft, sim } = createSimForTier('chronos_dart', world, {
        expedition: false,
        pos: vec3(0, 1100, 0),
        vel: vec3(0, 0, -140),
        step: false,
      });
      expect(craft.aero.atmosphereLayer, `${world} frame-0 layer`).not.toBe('EXOSPHERE');
      expect(craft.aero.karmanFraction, `${world} frame-0 karmanFraction`).toBeLessThan(1);

      sim.step({}, FIXED_DT);
      expect(craft.aero.atmosphereLayer, `${world} stepped layer`).not.toBe('EXOSPHERE');
      expect(craft.aero.karmanFraction, `${world} stepped karmanFraction`).toBeLessThan(1);
    }
  });
});

// ============================================================================
// 2. RegionPreparation, expeditionSky Rings & DiscoSynthAudio Lifecycle
// ============================================================================

describe('R6 RegionPreparation, expeditionSky arrival rings & DiscoSynthAudio', () => {
  it('queues/stages non-circuit worlds via RegionPreparation.prepareTarget without throwing', () => {
    const prep = new RegionPreparation();
    for (const target of ['vulcan_caldera', 'borealis_fjord', 'free_flight'] as const) {
      expect(() => prep.prepareTarget(target, 'golden_hour')).not.toThrow();
    }
    const pending = (prep as unknown as { pending: Map<string, unknown> }).pending;
    expect(pending.size).toBe(3);
    prep.dispose();
    expect(pending.size).toBe(0);
  });

  it('sets expeditionSky uArrivalHasRings === 1.0 on ringed worlds and 0.0 on vulcan_caldera during inbound bearing descent', () => {
    for (const [world, expected] of [
      ['twin_mirrors', 1.0],
      ['vulcan_caldera', 0.0],
    ] as const) {
      const { sim } = createSimForTier('chronos_dart', world, { expedition: true });
      sim.passage.inbound = true;
      sim.passage.arrivalBearingRad = 0.6;
      const sky = expeditionSky(sim);
      sky.update(vec3(0, 900, 0), 1200);
      const uniforms = (sky.mesh.material as THREE.ShaderMaterial).uniforms;
      expect(uniforms.uArrivalBearingActive.value, `${world} bearing active`).toBe(1);
      expect(uniforms.uArrivalHasRings.value, `${world} uArrivalHasRings`).toBe(expected);
      sky.mesh.geometry.dispose();
      (sky.mesh.material as THREE.Material).dispose();
    }
  });

  it('silences aircraft gains on setAircraftAudioActive(false), no-ops update(), deactivates on speeder mode, and nulls refs on dispose()', () => {
    const makeParam = (initial = 0) => ({
      value: initial,
      setTargetAtTime: vi.fn(),
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    });
    const makeGain = (initial = 1) => ({
      gain: makeParam(initial),
      connect: vi.fn(),
      disconnect: vi.fn(),
    });
    const makeOsc = () => ({
      frequency: makeParam(440),
      detune: makeParam(0),
      stop: vi.fn(),
      disconnect: vi.fn(),
      connect: vi.fn(),
    });

    const synth = new DiscoSynthAudio();
    const s = synth as unknown as Record<string, unknown>;
    const cabinBus = makeGain(1);
    const avionicsGain = makeGain(0.0042);
    const windGain = makeGain(0.2);
    const turbineGain = makeGain(0.15);
    const o2BreathGain = makeGain(0.1);
    const lockOsc = makeOsc();
    const turbineOsc1 = makeOsc();

    s.ctx = {
      state: 'running',
      currentTime: 1.5,
      close: vi.fn().mockResolvedValue(undefined),
    };
    s.initialized = true;
    s.cabinBus = cabinBus;
    s.avionicsGain = avionicsGain;
    s.windGain = windGain;
    s.turbineGain = turbineGain;
    s.o2BreathGain = o2BreathGain;
    s.lockOsc = lockOsc;
    s.turbineOsc1 = turbineOsc1;
    s.choirOscs = [makeOsc()];

    // Deactivation ramps cabinBus & continuous cockpit gains down to 0.0001
    synth.setAircraftAudioActive(false);
    expect(cabinBus.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 1.5, 0.06);
    expect(avionicsGain.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 1.5, 0.06);
    expect(windGain.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 1.5, 0.06);
    expect(turbineGain.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 1.5, 0.06);
    expect(o2BreathGain.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 1.5, 0.06);

    // update() no-ops while inactive
    cabinBus.gain.setTargetAtTime.mockClear();
    windGain.gain.setTargetAtTime.mockClear();
    const { sim } = createSimForTier('sol_drifter', 'calibration');
    const sigs = sim.step({}, FIXED_DT);
    synth.update(sigs);
    expect(cabinBus.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(windGain.gain.setTargetAtTime).not.toHaveBeenCalled();

    // Reactivate then verify setSpeederAudio('hoverboard', ...) calls deactivation
    synth.setAircraftAudioActive(true);
    cabinBus.gain.setTargetAtTime.mockClear();
    synth.setSpeederAudio('hoverboard', 20, 0, 0.5, true, false, 0);
    expect(cabinBus.gain.setTargetAtTime).toHaveBeenCalledWith(0.0001, 1.5, 0.06);

    // dispose() stops oscs and nulls non-speeder node refs cleanly
    synth.dispose();
    expect(lockOsc.stop).toHaveBeenCalled();
    expect(turbineOsc1.stop).toHaveBeenCalled();
    expect(s.cabinBus).toBeNull();
    expect(s.avionicsGain).toBeNull();
    expect(s.windGain).toBeNull();
    expect(s.turbineGain).toBeNull();
    expect(s.o2BreathGain).toBeNull();
    expect(s.lockOsc).toBeNull();
    expect(s.turbineOsc1).toBeNull();
    expect((s.choirOscs as unknown[]).length).toBe(0);
  });
});

// ============================================================================
// 3. EmbodiedPilotRig, Static Texture Caches, Mounts & Windsurf Spray
// ============================================================================

describe('R6 pilot rig cuff/PBR/caches, mount continuity & windsurf waterline spray', () => {
  it('widens EmbodiedPilotRig cuff on +Z matching pipeBack, respects <=36 drawables & <=4 casters, preserves PBR maps, and rebuilds caches after dispose', () => {
    stubCanvasDocument();
    const rig = new EmbodiedPilotRig();
    const cuffGeo = (rig as unknown as { cuffGeo: THREE.BufferGeometry }).cuffGeo;
    const posAttr = cuffGeo.getAttribute('position');
    let maxRPosZ = 0;
    let maxRNegZ = 0;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const r = Math.hypot(x, y);
      if (z > 0.02) maxRPosZ = Math.max(maxRPosZ, r);
      else if (z < -0.02) maxRNegZ = Math.max(maxRNegZ, r);
    }
    expect(maxRPosZ).toBeGreaterThan(maxRNegZ);
    expect(Math.abs(maxRPosZ - 0.0445)).toBeLessThanOrEqual(0.0005);

    let drawables = 0;
    let casters = 0;
    let nonCasterWithPbrMap = 0;
    rig.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
        drawables += 1;
        if (obj.castShadow) casters += 1;
        if (!obj.castShadow) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial && (m.map || m.normalMap || m.roughnessMap)) {
              nonCasterWithPbrMap += 1;
            }
          }
        }
      }
    });
    expect(drawables).toBeLessThanOrEqual(36);
    expect(casters).toBeLessThanOrEqual(4);
    expect(nonCasterWithPbrMap).toBeGreaterThan(0);

    rig.dispose();

    // Dispose both static texture caches and confirm clean rebuild
    expect(() => disposeIkHandStaticCaches()).not.toThrow();
    expect(() => disposeCockpitStaticTextureCaches()).not.toThrow();
    const rebuiltRig = new EmbodiedPilotRig();
    const rebuiltCockpit = buildCockpitForTier('sol_drifter');
    rebuiltRig.dispose();
    rebuiltCockpit.pilotRig.dispose();
    rebuiltCockpit.disposableTextures?.forEach((t) => t.dispose());
    disposeIkHandStaticCaches();
    disposeCockpitStaticTextureCaches();
  });

  it('maintains C0 canopyOpen & rampDeploy continuity across Stardust dismount -> parked -> mount', () => {
    const out = createEmptyBoardingState();
    const dismountSrc: BoardingTransitionState = {
      ...createEmptyBoardingState(),
      active: true,
      direction: 'dismount',
      fromMode: 'aircraft',
      toMode: 'hoverboard',
      craftTier: 'stardust',
      parkedCraftPos: vec3(0, 0, 0),
      parkedCraftYaw: 0,
      parkedOnWater: false,
    };
    const mountSrc: BoardingTransitionState = {
      ...dismountSrc,
      direction: 'mount',
      fromMode: 'hoverboard',
      toMode: 'aircraft',
    };

    computeStardustKeyframes(dismountSrc, 1.0, out);
    expect(out.canopyOpen).toBeCloseTo(0.25, 6);
    expect(out.rampDeploy).toBeCloseTo(0.25, 6);

    computeStardustKeyframes(mountSrc, 0.0, out);
    expect(out.canopyOpen).toBeCloseTo(0.25, 6);
    expect(out.rampDeploy).toBeCloseTo(0.25, 6);

    computeStardustKeyframes(mountSrc, 1.0, out);
    expect(out.canopyOpen).toBeCloseTo(0, 6);
    expect(out.rampDeploy).toBeCloseTo(0, 6);

    // Orchestrator preserves starting canopy/ramp when initiating hoverboard_to_aircraft
    const orch = createMountOrchestrator('aircraft');
    orch.startTransition('hoverboard', {
      craftTier: 'stardust',
      craftPos: vec3(0, 0, 0),
      craftYaw: 0,
      targetPos: vec3(4, 0, 2),
      targetYaw: 0,
      onWater: false,
    });
    for (let i = 0; i < 400 && orch.state.active; i++) {
      orch.step(0.02, i * 0.02);
    }
    const parkedCanopy = orch.state.canopyOpen;
    const parkedRamp = orch.state.rampDeploy;
    expect(parkedCanopy).toBeCloseTo(0.25, 4);
    expect(parkedRamp).toBeCloseTo(0.25, 4);

    orch.startTransition('aircraft', {
      craftTier: 'stardust',
      craftPos: vec3(0, 0, 0),
      craftYaw: 0,
      targetPos: vec3(4, 0, 2),
      targetYaw: 0,
      onWater: false,
    });
    expect(orch.state.canopyOpen).toBeCloseTo(parkedCanopy, 6);
    expect(orch.state.rampDeploy).toBeCloseTo(parkedRamp, 6);
    orch.dispose();
  });

  it('satisfies mountChronosDart maxLandY >= 3.6, maxWaterY >= 4.0, and canopy margin >= 0.35 m', () => {
    const mount = createChronosDartMount();
    const canopyMeshes: THREE.Mesh[] = [];
    mount.visual.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      let cur: THREE.Object3D | null = obj;
      while (cur) {
        if (cur.name === 'chronos_canopy_rail') {
          canopyMeshes.push(obj);
          break;
        }
        cur = cur.parent;
      }
    });
    expect(canopyMeshes.length).toBeGreaterThan(0);

    const out = createEmptyBoardingState();
    const box = new THREE.Box3();
    const camV = new THREE.Vector3();
    let maxLandY = -Infinity;
    let maxWaterY = -Infinity;
    let minMargin = Infinity;

    for (const onWater of [false, true]) {
      for (const phase of ['mount', 'dismount'] as const) {
        const src: BoardingTransitionState = {
          ...createEmptyBoardingState(),
          active: true,
          direction: phase,
          fromMode: phase === 'mount' ? 'hoverboard' : 'aircraft',
          toMode: phase === 'mount' ? 'aircraft' : 'hoverboard',
          craftTier: 'chronos_dart',
          parkedCraftPos: vec3(0, 0, 0),
          parkedCraftYaw: 0,
          parkedOnWater: onWater,
        };
        for (let i = 0; i <= 20; i++) {
          computeChronosDartKeyframes(src, i * 0.05, out);
          if (onWater) maxWaterY = Math.max(maxWaterY, out.cameraPos.y);
          else maxLandY = Math.max(maxLandY, out.cameraPos.y);
          if (i === 0 || i === 20) continue;
          mount.visual.setParkedPose(vec3(0, 0, 0), 0, out.canopyOpen, out.rampDeploy, onWater);
          mount.visual.group.updateMatrixWorld(true);
          camV.set(out.cameraPos.x, out.cameraPos.y, out.cameraPos.z);
          for (const mesh of canopyMeshes) {
            box.setFromObject(mesh);
            minMargin = Math.min(minMargin, box.distanceToPoint(camV));
          }
        }
      }
    }

    expect(maxLandY).toBeGreaterThanOrEqual(3.6);
    expect(maxWaterY).toBeGreaterThanOrEqual(4.0);
    expect(minMargin).toBeGreaterThanOrEqual(0.35);
    mount.visual.dispose();
  });

  it('spawns windsurfModel foil spray within 0.20 m of the waterline at foilHeightM = 0.85', () => {
    const wsVis = createWindsurfVisual();
    const plume = wsVis.group.getObjectByName('windsurf-spray-plume') as THREE.Points;
    expect(plume).toBeDefined();
    const posAttr = plume.geometry.getAttribute('position') as THREE.BufferAttribute;
    const alphaAttr = plume.geometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    const prevActive = new Uint8Array(posAttr.count);

    const ws = createWindsurfState(vec3(0, 0, 0), 0);
    ws.isOverWater = true;
    ws.foiling = true;
    ws.foilHeightM = 0.85;
    ws.foilDeploy = 1;
    ws.landSkateDeploy = 0;
    ws.vel = vec3(0, 0, -32);
    ws.sprayIntensity = 1;
    ws.airtimeSec = 0;
    ws.active = true;

    const dt = 0.004;
    let spawnCount = 0;
    let maxWaterlineOffset = 0;
    for (let step = 0; step < 30; step++) {
      wsVis.update(ws, dt, step * dt);
      for (let i = 0; i < posAttr.count; i++) {
        const isActive = alphaAttr.getX(i) > 0.001;
        if (isActive && !prevActive[i]) {
          const yNow = posAttr.getY(i);
          spawnCount += 1;
          maxWaterlineOffset = Math.max(maxWaterlineOffset, Math.abs(yNow - -ws.foilHeightM));
        }
        prevActive[i] = isActive ? 1 : 0;
      }
    }
    expect(spawnCount).toBeGreaterThan(5);
    expect(maxWaterlineOffset).toBeLessThanOrEqual(0.20);
    wsVis.dispose();
  });
});

// ============================================================================
// 4. Arrival Briefs, 70 POIs & 71 Ground Ramps, HUD Boresight Exclusion
// ============================================================================

describe('R6 arrival briefs, 8-world POI/ramp geometry & HUD boresight exclusion', () => {
  it('provides a bespoke WORLD_ARRIVAL_BRIEFS entry for all 8 worlds without hitting fallback text', () => {
    const director = new DirectiveDirector();
    const headlines = new Set<string>();
    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      director.resetForEncounter({
        encounterId: enc.id,
        planetName: enc.planetarySystem.planetName,
        title: enc.title,
        calibrationGateCount: enc.calibrationRings?.length ?? 0,
        rivalCount: enc.rivals.length,
        hasOrbitingMoons: false,
      });
      const dir = director.getSnapshot().directive;
      expect(dir.body, `${world} must not use generic moon fallback`).not.toContain(
        'Use overhead moon gravity wells for Oberth Boost slingshots'
      );
      expect(dir.body, `${world} must not use generic rival fallback`).not.toContain(
        'Lock rivals in your forward resonance cone'
      );
      expect(dir.body, `${world} must not use generic explore fallback`).not.toContain(
        'Explore living thermals, wind-shear layers, and ground-effect valleys.'
      );
      expect(dir.dockLabel, `${world} must not use generic dock fallback`).not.toMatch(
        /^(ENGAGE \d+ RIVALS?|EXPLORE [A-Z0-9-]+)$/
      );
      headlines.add(dir.headline);
    }
    expect(headlines.size).toBe(FLIGHT_WORLDS.length);
  });

  it('validates all 70 POIs (0 dry-wet, 7 ocean rigs >= 8 m deep, 5 padded POIs drop < 3.5 m) and all 71 ground ramps across all 8 worlds', () => {
    const DRY_KINDS = new Set<ScenicLandmarkKind>(['observatory_dome', 'solar_array', 'volcano_vent']);
    const PADDED_POI_IDS = new Set([
      'aurelia_observatory_outer_e',
      'gaia_solar_array_east',
      'vulcan_observatory_rim',
      'orion_solar_w',
      'orion_solar_outer_n',
    ]);

    let totalPois = 0;
    let dryUnder = 0;
    let oceanRigs = 0;
    const paddedSeen = new Set<string>();
    let totalRamps = 0;
    let wetRamps = 0;

    for (const world of FLIGHT_WORLDS) {
      const enc = getEncounterById(world);
      const terrain = new RegionTerrain(enc.terrainConfig);
      terrain.extended = true;
      const wl = enc.climateConfig.waterLevel;
      const pois = terrain.placeLandmarksForBiome();
      totalPois += pois.length;

      for (const poi of pois) {
        const hCenter = terrain.heightAt(poi.pos.x, poi.pos.z);
        if (DRY_KINDS.has(poi.kind) && wl > -900) {
          const dryM = hCenter - wl;
          if (dryM <= 0) dryUnder += 1;
          expect(dryM, `${world}/${poi.id} dry clearance`).toBeGreaterThan(0);
        }
        if (poi.kind === 'ocean_rig') {
          oceanRigs += 1;
          const depth = wl - hCenter;
          expect(depth, `${world}/${poi.id} ocean rig depth`).toBeGreaterThanOrEqual(8.0);
        }
        if (PADDED_POI_IDS.has(poi.id)) {
          paddedSeen.add(poi.id);
          const rBase = poi.kind === 'solar_array' ? 16 : poi.span * 0.56;
          let maxDrop = 0;
          for (const rad of [rBase * 0.5, rBase]) {
            for (let i = 0; i < 16; i++) {
              const ang = (i / 16) * Math.PI * 2;
              const hSample = terrain.heightAt(
                poi.pos.x + Math.cos(ang) * rad,
                poi.pos.z + Math.sin(ang) * rad
              );
              maxDrop = Math.max(maxDrop, hCenter - hSample);
            }
          }
          expect(maxDrop, `${world}/${poi.id} pad drop`).toBeLessThan(3.5);
        }
      }

      const ramps = getGroundRampsForBiome(enc.terrainConfig.biome);
      totalRamps += ramps.length;
      for (const ramp of ramps) {
        const cosY = Math.cos(ramp.yaw);
        const sinY = Math.sin(ramp.yaw);
        const eps = 2.0;
        const dhdx =
          (terrain.heightAt(ramp.x + eps, ramp.z) - terrain.heightAt(ramp.x - eps, ramp.z)) /
          (2 * eps);
        const dhdz =
          (terrain.heightAt(ramp.x, ramp.z + eps) - terrain.heightAt(ramp.x, ramp.z - eps)) /
          (2 * eps);
        const slopeDeg = Math.atan(Math.hypot(dhdx, dhdz)) * (180 / Math.PI);
        expect(slopeDeg, `${world}/${ramp.id} center slope`).toBeLessThanOrEqual(18);

        const halfL = ramp.length * 0.5;
        const halfW = ramp.width * 0.5;
        let minH = Infinity;
        let maxH = -Infinity;
        for (const lx of [-halfW, 0, halfW]) {
          for (const lz of [-halfL, 0, halfL]) {
            const wx = ramp.x + lx * cosY + lz * sinY;
            const wz = ramp.z - lx * sinY + lz * cosY;
            const h = terrain.heightAt(wx, wz);
            minH = Math.min(minH, h);
            maxH = Math.max(maxH, h);
          }
        }
        expect(maxH - minH, `${world}/${ramp.id} footprint drop`).toBeLessThanOrEqual(10);
        if (wl > -900 && minH <= wl) {
          wetRamps += 1;
        }
      }
    }

    expect(totalPois).toBe(70);
    expect(dryUnder).toBe(0);
    expect(oceanRigs).toBe(7);
    expect(paddedSeen.size).toBe(5);
    expect(totalRamps).toBe(71);
    expect(wetRamps).toBe(0);
  }, 20_000);

  it('pushes center boresight markers outside (cx ± 118, cy ± 62) in applyMarkerExclusionZones', () => {
    const hud = new FlightHud(createStubHudRoot());
    const applyExclusion = (
      hud as unknown as {
        applyMarkerExclusionZones(
          m: { x: number; y: number; halfW: number; topExtent: number; botExtent: number },
          w: number,
          h: number
        ): void;
      }
    ).applyMarkerExclusionZones.bind(hud);

    const w = 1280;
    const h = 720;
    const cx = w * 0.5;
    const cy = h * 0.5;

    const above = { x: cx, y: cy - 12, halfW: 24, topExtent: 12, botExtent: 12 };
    applyExclusion(above, w, h);
    expect(
      above.y + above.botExtent <= cy - 62 ||
        above.y - above.topExtent >= cy + 62 ||
        above.x + above.halfW <= cx - 118 ||
        above.x - above.halfW >= cx + 118
    ).toBe(true);

    const below = { x: cx + 10, y: cy + 12, halfW: 24, topExtent: 12, botExtent: 12 };
    applyExclusion(below, w, h);
    expect(
      below.y + below.botExtent <= cy - 62 ||
        below.y - below.topExtent >= cy + 62 ||
        below.x + below.halfW <= cx - 118 ||
        below.x - below.halfW >= cx + 118
    ).toBe(true);

    // Tight vertical viewport forces lateral push outside cx ± 118
    const shortW = 1280;
    const shortH = 260;
    const scx = shortW * 0.5;
    const scy = shortH * 0.5;
    const tight = { x: scx + 8, y: scy, halfW: 24, topExtent: 12, botExtent: 12 };
    applyExclusion(tight, shortW, shortH);
    expect(
      tight.x - tight.halfW >= scx + 118 || tight.x + tight.halfW <= scx - 118
    ).toBe(true);
  });

  it('preserves bespoke WORLD_ARRIVAL_BRIEFS on frame 1 when sim.encounter.encounterId is expedition', () => {
    const enc = getEncounterById('grand_harmonic');
    const sim = new FluidSimEngine();
    sim.initWorld({
      ...enc,
      encounterId: enc.id,
      expedition: true,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          tier: 'sol_drifter',
          isPlayer: true,
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
            laminarBoundaryPump: false,
          },
          pos: { ...enc.playerSpawnPos },
          vel: { ...enc.playerSpawnVel },
        },
      ],
    } as Parameters<FluidSimEngine['initWorld']>[0]);
    expect(sim.encounter.encounterId).toBe('expedition');
    expect(sim.getPlayer()!.flight?.world).toBe('grand_harmonic');

    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const root = createStubHudRoot();
    const hud = new FlightHud(root);
    hud.notifyEncounterLoaded({
      encounterId: enc.id,
      title: enc.title,
      planetName: enc.planetarySystem.planetName,
      hasOrbitingMoons: true,
      rivalCount: enc.rivals.length,
      calibrationGateCount: enc.calibrationRings?.length ?? 0,
    });

    const cam = new THREE.PerspectiveCamera(75, 1280 / 720, 0.5, 20000);
    cam.updateMatrixWorld(true);
    const fakeRenderer = {
      camera: cam,
      renderer: { domElement: { clientWidth: 1280, clientHeight: 720 } },
      projectWorldToScreen: () => ({ x: 640, y: 360, inFront: false, ndcX: 0, ndcY: 0 }),
    } as unknown as WorldRenderer;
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
    const signals = {
      simTime: 0.05,
      bpm: 120,
      beatPhase: 0,
      barIndex: 0,
      playerSpeed: 80,
      playerAlpha: 0,
      playerBeta: 0,
      playerGLoad: 1,
      playerBuffet: 0,
      playerSeparationX: 1,
      playerThrottle: 0.5,
      playerBoost: 0,
      playerStalled: false,
      playerTerrainWarning: false,
      playerOverGWarning: false,
      playerGlocActive: false,
      recentPassRing: false,
      recentHitRival: false,
      recentHitPlayer: false,
      recentSalute: false,
      recentDiscHitRing: false,
      recentTerrainScrape: false,
      recentWaterSplash: false,
      recentSlingshot: false,
      recentWhipCarve: false,
      recentThrottleDetent: false,
      recentGlocEnter: false,
      recentGlocWakeUp: false,
      playerRidgeLift: 0,
      playerSlingshotPulse: 0,
      playerGravityPull: 0,
    } as unknown as SimSignals;

    hud.update(sim, fakeRenderer, signals, createDefaultDossier(), fakeJev, 1 / 60);

    const headlineEl = root.querySelector('#hud-directive-headline') as { textContent: string };
    const bodyEl = root.querySelector('#hud-directive-body') as { textContent: string };
    expect(headlineEl.textContent).toContain('SAHARA-PRIME');
    expect(bodyEl.textContent).not.toContain('Use overhead moon gravity wells for Oberth Boost slingshots');
  });

  it('positions deploying hoverboard and windsurf rigs at pilotWorldPos above the surface during swaps', () => {
    const enc = getEncounterById('calibration');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const scene = createSpeederScene();
    const hb = createHoverboardState(vec3(0, 0, 0), 0);
    hb.active = false;
    const ws = createWindsurfState(vec3(0, 0, 0), 0);
    ws.active = false;
    const camOut = {
      active: false,
      pos: vec3(0, 0, 0),
      lookAt: vec3(0, 0, 0),
      fovDeg: 64,
    };

    const px = 140;
    const pz = -120;
    const groundY = terrain.heightAt(px, pz);
    const waveSample = createEmptyWaterSample();
    const surfAt = (t: number): number => {
      sampleWaterSurface(
        enc.terrainConfig.biome,
        enc.climateConfig.waterLevel,
        px,
        pz,
        t,
        undefined,
        waveSample,
        terrain
      );
      return Math.max(groundY, waveSample.waterY);
    };
    const surf100 = surfAt(1.0);
    const surf102 = surfAt(1.02);
    const surf104 = surfAt(1.04);

    // 1. hoverboard -> windsurf at progress 0.45, rigAlpha 0, on dock: board must stay visible (no empty-dock gap frame)
    const transToWs: BoardingTransitionState = {
      ...createEmptyBoardingState(),
      active: true,
      direction: 'mount',
      fromMode: 'hoverboard',
      toMode: 'windsurf',
      craftTier: 'sol_drifter',
      progress: 0.45,
      parkedOnWater: false,
      pilotWorldPos: vec3(px, surf100, pz),
      pilotYaw: 0.4,
      pilotPose: 'standing_idle',
      cameraPos: vec3(px, surf100 + 2, pz + 6),
      cameraLookAt: vec3(px, surf100 + 1, pz),
    };
    scene.update(
      {
        mode: 'boarding',
        transition: transToWs,
        hoverboard: hb,
        windsurf: ws,
        hoverDeployAlpha: 0,
        windsurfRigRaiseAlpha: 0,
        tierAccentHex: 0x00f5ff,
        biome: enc.terrainConfig.biome,
        terrain,
        climate: enc.climateConfig,
        docks: [],
        cameraMode: 'chase',
        dt: 0.016,
        simTime: 1.0,
      },
      camOut
    );
    const wsGroup = scene.root.children[2];
    const cosY = Math.cos(transToWs.pilotYaw);
    const sinY = Math.sin(transToWs.pilotYaw);
    const expectedWsX = px - (cosY * 0.15 + sinY * 0.38);
    const expectedWsZ = pz + (sinY * 0.15 - cosY * 0.38);
    expect(wsGroup.visible).toBe(true);
    expect(wsGroup.position.x).toBeCloseTo(expectedWsX, 5);
    expect(wsGroup.position.z).toBeCloseTo(expectedWsZ, 5);
    expect(wsGroup.position.y).toBeGreaterThanOrEqual(surf100 + 0.09);

    // 1b. hoverboard -> windsurf over water: exact aft-deck offset & elevated water clearance
    const transToWsWater: BoardingTransitionState = {
      ...transToWs,
      parkedOnWater: true,
      pilotWorldPos: vec3(px, surf102, pz),
    };
    scene.update(
      {
        mode: 'boarding',
        transition: transToWsWater,
        hoverboard: hb,
        windsurf: ws,
        hoverDeployAlpha: 0,
        windsurfRigRaiseAlpha: 0.4,
        tierAccentHex: 0x00f5ff,
        biome: enc.terrainConfig.biome,
        terrain,
        climate: enc.climateConfig,
        docks: [],
        cameraMode: 'chase',
        dt: 0.016,
        simTime: 1.02,
      },
      camOut
    );
    expect(wsGroup.visible).toBe(true);
    expect(wsGroup.position.x).toBeCloseTo(expectedWsX, 5);
    expect(wsGroup.position.z).toBeCloseTo(expectedWsZ, 5);
    expect(wsGroup.position.y).toBeGreaterThanOrEqual(surf102 + 0.15);

    // 2. windsurf -> hoverboard over water during pilot mid-hop: board stays hovering at water clearance
    const transToHbWater: BoardingTransitionState = {
      ...transToWs,
      fromMode: 'windsurf',
      toMode: 'hoverboard',
      progress: 0.7,
      parkedOnWater: true,
      pilotWorldPos: vec3(px, surf102 + 0.9, pz),
    };
    scene.update(
      {
        mode: 'boarding',
        transition: transToHbWater,
        hoverboard: hb,
        windsurf: ws,
        hoverDeployAlpha: 0.6,
        windsurfRigRaiseAlpha: 0,
        tierAccentHex: 0x00f5ff,
        biome: enc.terrainConfig.biome,
        terrain,
        climate: enc.climateConfig,
        docks: [],
        cameraMode: 'chase',
        dt: 0.016,
        simTime: 1.02,
      },
      camOut
    );
    const hbGroup = scene.root.children[1];
    expect(hbGroup.visible).toBe(true);
    expect(Math.hypot(hbGroup.position.x - px, hbGroup.position.z - pz)).toBeLessThan(0.01);
    expect(hbGroup.position.y).toBeGreaterThanOrEqual(surf102 + 0.34);
    expect(hbGroup.position.y).toBeLessThan(surf102 + 0.65);

    // 3. windsurf -> hoverboard on land/dock: board hovers at land clearance
    const transToHbLand: BoardingTransitionState = {
      ...transToHbWater,
      parkedOnWater: false,
      pilotWorldPos: vec3(px, surf104 + 0.6, pz),
    };
    scene.update(
      {
        mode: 'boarding',
        transition: transToHbLand,
        hoverboard: hb,
        windsurf: ws,
        hoverDeployAlpha: 0.6,
        windsurfRigRaiseAlpha: 0,
        tierAccentHex: 0x00f5ff,
        biome: enc.terrainConfig.biome,
        terrain,
        climate: enc.climateConfig,
        docks: [],
        cameraMode: 'chase',
        dt: 0.016,
        simTime: 1.04,
      },
      camOut
    );
    expect(hbGroup.visible).toBe(true);
    expect(hbGroup.position.y).toBeGreaterThanOrEqual(surf104 + 0.22);
    expect(hbGroup.position.y).toBeLessThan(surf104 + 0.45);
    scene.dispose();
  });
});
