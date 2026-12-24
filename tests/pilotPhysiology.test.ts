import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { createHelmetVisor } from '../src/cockpit/helmetVisor';
import { disposeCockpitPbrMaps } from '../src/cockpit/pbrTextures';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { stepInertialSupport } from '../src/sim/inertialSupport';
import { qFromAxisAngle, vec3 } from '../src/sim/math';
import {
  createPilotPhysiologyState,
  GLOC_INCAPACITATION_SEC,
  resetPilotPhysiologyState,
  stepPilotPhysiology,
  type PilotPhysiologyInput,
} from '../src/sim/pilotPhysiology';

function makePhysInput(overrides: Partial<PilotPhysiologyInput> = {}): PilotPhysiologyInput {
  return {
    dt: FIXED_DT,
    gLoad: 1.0,
    bankRad: 0,
    aglM: 250,
    decohered: false,
    ...overrides,
  };
}

describe('Item B — Two-Stage Visceral High-G Physiology & Ultra-High-G G-LOC Blackout Stall Recovery', () => {
  it('1. Band 1 (3.2G..7.5G) delivers exhilarating adrenaline with ZERO greyout and ZERO blackout', () => {
    const state = createPilotPhysiologyState();

    // Hold an intense, thrilling 6.8G canyon carve for 6 full seconds -> ZERO vision fade!
    for (let i = 0; i < 6 * 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 6.8, bankRad: 1.1 }));
    }
    expect(state.adrenalineIntensity).toBeGreaterThan(0.9);
    expect(state.cerebralPerfusion).toBe(1.0);
    expect(state.greyoutFactor).toBe(0);
    expect(state.blackoutFactor).toBe(0);
    expect(state.glocActive).toBe(false);
  });

  it('2. Band 2 (>7.5G) drains cerebral perfusion into progressive greyout and recovers cleanly when unloading before blackout', () => {
    const state = createPilotPhysiologyState();

    // Pull 9.2G for 1.6s -> perfusion drops into greyout band without full G-LOC yet
    for (let i = 0; i < Math.round(1.6 * 120); i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 9.2, bankRad: 1.2 }));
    }
    expect(state.cerebralPerfusion).toBeLessThan(0.5);
    expect(state.greyoutFactor).toBeGreaterThan(0.2);
    expect(state.earMuffleFactor).toBeGreaterThan(0.15);
    expect(state.glocActive).toBe(false);

    // Unload stick cleanly to 1.2G -> arterial perfusion & vision recover rapidly!
    for (let i = 0; i < 2 * 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 1.2 }));
    }
    expect(state.cerebralPerfusion).toBeGreaterThan(0.95);
    expect(state.greyoutFactor).toBeLessThan(0.05);
    expect(state.glocActive).toBe(false);
  });

  it('3. Band 3 (sustained ultra-G to perfusion 0) triggers full G-LOC blackout, limp slump commands, and wake-up bloom', () => {
    const state = createPilotPhysiologyState();

    // Sustained 10.0G pull until G-LOC blackout triggers
    let entered = false;
    for (let i = 0; i < 4 * 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 10.0, bankRad: 0.9, aglM: 320 }));
      if (state.glocEnteredThisTick) {
        entered = true;
        break;
      }
    }
    expect(entered).toBe(true);
    expect(state.glocActive).toBe(true);
    expect(state.limpPitchCmd).toBeGreaterThan(0.5);
    expect(state.limpRollCmd).toBeGreaterThan(0.2); // positive bankRad -> positive slump roll sign

    // During blackout, blackoutFactor saturates near 1.0 and earMuffleFactor -> 1.0
    for (let i = 0; i < Math.round((GLOC_INCAPACITATION_SEC - 0.5) * 120); i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 1.8, bankRad: 0.9, aglM: 320 }));
    }
    expect(state.glocActive).toBe(true);
    expect(state.blackoutFactor).toBeGreaterThan(0.95);
    expect(state.earMuffleFactor).toBeGreaterThan(0.95);

    // Run until wake-up fires -> glocWokeUpThisTick edge triggers and blackout blooms back open!
    let woke = false;
    for (let i = 0; i < 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 1.2, aglM: 280 }));
      if (state.glocWokeUpThisTick) {
        woke = true;
        break;
      }
    }
    expect(woke).toBe(true);
    expect(state.glocActive).toBe(false);
    expect(state.glocRecoveryTimerSec).toBeGreaterThan(0.9);

    for (let i = 0; i < 2 * 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 1.0, aglM: 260 }));
    }
    expect(state.blackoutFactor).toBeLessThan(0.05);
  });

  it('4. Harsh negative G (<-2.6G) triggers venous redout haze and recovers smoothly at +1G', () => {
    const state = createPilotPhysiologyState();
    for (let i = 0; i < 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: -3.6 }));
    }
    expect(state.redoutFactor).toBeGreaterThan(0.5);

    for (let i = 0; i < 2 * 120; i++) {
      stepPilotPhysiology(state, makePhysInput({ gLoad: 1.0 }));
    }
    expect(state.redoutFactor).toBe(0);
  });

  it('5. Full FluidSimEngine G-LOC integration exerts full limp stick authority, blocks TRIM_HOLD & Boost, induces genuine aerodynamic stall, and wakes with recentGlocWakeUp', () => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'gloc_stall_recovery_test',
      title: 'G-LOC Lab',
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
          pos: vec3(0, 420, 0),
          vel: vec3(0, 8, -58),
          quat: qFromAxisAngle(vec3(1, 0, 0), 0.28),
        },
      ],
    });
    const player = sim.getPlayer()!;
    // Engage TRIM_HOLD prior to G-LOC to prove TRIM_HOLD cannot re-capture & stabilize the aircraft during blackout!
    player.controls.flightLaw = 'TRIM_HOLD';
    player.controls.governorActive = true;
    player._physiology!.cerebralPerfusion = 0.0005;
    player.aero.gLoad = 9.5;
    // The pilot now receives the previous seat sample, independently of the hull dial.
    stepInertialSupport(flightOf(player), player.aero.gLoad, 0);

    let enteredSig = false;
    let wokeSig = false;
    let observedTrueStall = false;
    let peakLimpPitch = 0;
    let peakLimpAbsRoll = 0;
    let boostRemainedLocked = true;
    let trimHoldStayedOff = true;

    // Even if pilot holds nose-down + Boost during blackout, unconscious limp slump overrides controls cleanly!
    const fightingKeys = {
      ...createEmptyRawKeys(),
      pitchDown: true,
      boost: true,
      throttleMode: 'persistent' as const,
    };

    for (let i = 0; i < Math.round(3.4 * 120); i++) {
      const sig = sim.step({ player: fightingKeys }, FIXED_DT);
      if (sig.recentGlocEnter) enteredSig = true;
      if (sig.recentGlocWakeUp) {
        wokeSig = true;
        break;
      }
      if (sig.playerGlocActive) {
        if (player.aero.boostActive) boostRemainedLocked = false;
        if (player.controls._holdEngaged) trimHoldStayedOff = false;
        peakLimpPitch = Math.max(peakLimpPitch, player.controls.pitch);
        peakLimpAbsRoll = Math.max(peakLimpAbsRoll, Math.abs(player.controls.roll));
        if (player.aero.isStalled) {
          observedTrueStall = true;
        }
      }
    }

    expect(enteredSig).toBe(true);
    expect(wokeSig).toBe(true);
    expect(boostRemainedLocked).toBe(true);
    expect(trimHoldStayedOff).toBe(true);
    expect(peakLimpPitch).toBeGreaterThan(0.65);
    expect(peakLimpAbsRoll).toBeGreaterThan(0.38);
    expect(observedTrueStall).toBe(true);
  });

  it('6. Low-AGL terrain safeguard eases limp slump below 70m AGL & state is strictly zero-GC and NaN-resilient', () => {
    const highState = createPilotPhysiologyState();
    highState.cerebralPerfusion = 0;
    stepPilotPhysiology(highState, makePhysInput({ gLoad: 9.5, aglM: 300 }));
    stepPilotPhysiology(highState, makePhysInput({ gLoad: 2.0, aglM: 300 }));

    const lowState = createPilotPhysiologyState();
    lowState.cerebralPerfusion = 0;
    stepPilotPhysiology(lowState, makePhysInput({ gLoad: 9.5, aglM: 35 }));
    stepPilotPhysiology(lowState, makePhysInput({ gLoad: 2.0, aglM: 35 }));

    expect(lowState.limpPitchCmd).toBeLessThan(highState.limpPitchCmd * 0.4);

    // Zero-GC identity + NaN/Infinity resilience
    const out = stepPilotPhysiology(highState, makePhysInput());
    expect(out).toBe(highState);

    highState.cerebralPerfusion = Number.NaN;
    highState.blackoutFactor = Number.POSITIVE_INFINITY;
    highState.greyoutFactor = Number.NEGATIVE_INFINITY;
    const rec = stepPilotPhysiology(
      highState,
      makePhysInput({
        dt: Number.NaN,
        gLoad: Number.POSITIVE_INFINITY,
        bankRad: Number.NaN,
        aglM: Number.NaN,
      })
    );
    expect(rec).toBe(highState);
    expect(Number.isFinite(rec.cerebralPerfusion)).toBe(true);
    expect(Number.isFinite(rec.greyoutFactor)).toBe(true);
    expect(Number.isFinite(rec.blackoutFactor)).toBe(true);
    expect(Number.isFinite(rec.redoutFactor)).toBe(true);
    expect(Number.isFinite(rec.adrenalineIntensity)).toBe(true);
    resetPilotPhysiologyState(rec);
    expect(rec.cerebralPerfusion).toBe(1);
    expect(rec.glocActive).toBe(false);
  });

  it('7. HelmetVisor live ShaderMaterial has G-physiology uniforms, strictly ascending smoothstep edges, and DiscoSynthAudio keeps music OFF', () => {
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

    const extractSmoothstepArgs = (glsl: string): Array<[string, string, string]> => {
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
    };

    const visor = createHelmetVisor('sol_drifter');
    try {
      const helmetScene = visor.root.userData.helmetScene as THREE.Scene | undefined;
      expect(helmetScene).toBeInstanceOf(THREE.Scene);
      let visorMat: THREE.ShaderMaterial | null = null;
      helmetScene!.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) {
          visorMat = obj.material;
        }
      });
      expect(visorMat).not.toBeNull();
      const mat = visorMat!;
      expect(mat.vertexShader.length).toBeGreaterThan(50);
      expect(mat.fragmentShader.length).toBeGreaterThan(200);

      for (const uniformName of [
        'uAdrenaline',
        'uGloc',
        'uBlackout',
        'uRedout',
        'uTanHalfH',
        'uTanHalfV',
      ]) {
        expect(mat.uniforms[uniformName], `uniform ${uniformName} present`).toBeDefined();
        expect(mat.fragmentShader, `GLSL declares ${uniformName}`).toContain(
          `uniform float ${uniformName};`
        );
      }

      const calls = [
        ...extractSmoothstepArgs(mat.vertexShader),
        ...extractSmoothstepArgs(mat.fragmentShader),
      ];
      expect(calls.length).toBeGreaterThan(10);
      let literalEdgePairs = 0;
      for (const [loRaw, hiRaw, xExpr] of calls) {
        const lo = Number(loRaw);
        const hi = Number(hiRaw);
        if (loRaw !== '' && hiRaw !== '' && Number.isFinite(lo) && Number.isFinite(hi)) {
          literalEdgePairs += 1;
          expect(lo, `smoothstep(${loRaw}, ${hiRaw}, ${xExpr}) must satisfy lo < hi`).toBeLessThan(hi);
        }
      }
      expect(literalEdgePairs).toBeGreaterThan(10);

      // Confirm live G-physiology uniform updates drive the shader material
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'visor_runtime_test',
        title: 'Visor Test',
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
            pos: vec3(0, 300, 0),
            vel: vec3(0, 0, -60),
          },
        ],
      });
      const signals = sim.step({}, FIXED_DT);
      const craft = sim.getPlayer()!;
      craft.aero.adrenalineIntensity = 0.85;
      craft.aero.blackoutFactor = 0.6;
      craft.aero.redoutFactor = 0.45;
      for (let i = 0; i < 40; i++) {
        visor.update(craft, signals, 0.05);
      }
      expect(mat.uniforms.uAdrenaline.value).toBeGreaterThan(0.5);
      expect(mat.uniforms.uBlackout.value).toBeGreaterThan(0.4);
      expect(mat.uniforms.uRedout.value).toBeGreaterThan(0.3);

      // Confirm G-physiology blocks contain live ascending radOval smoothsteps
      for (const blockUniform of ['uAdrenaline', 'uRedout', 'uBlackout']) {
        const blockStart = mat.fragmentShader.indexOf(`if (${blockUniform} >`);
        expect(blockStart, `${blockUniform} shader block`).toBeGreaterThan(-1);
        const blockCalls = extractSmoothstepArgs(
          mat.fragmentShader.slice(blockStart, blockStart + 420)
        );
        const hasAscendingRadOval = blockCalls.some(
          ([lo, hi, expr]) =>
            expr === 'radOval' &&
            Number.isFinite(Number(lo)) &&
            Number.isFinite(Number(hi)) &&
            Number(lo) < Number(hi)
        );
        expect(hasAscendingRadOval, `${blockUniform} ascending radOval smoothstep`).toBe(true);
      }
    } finally {
      visor.dispose();
      disposeCockpitPbrMaps();
      vi.unstubAllGlobals();
    }

    const audio = new DiscoSynthAudio();
    expect(audio.isMusicEnabled()).toBe(false);
  });
});
