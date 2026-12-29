import { describe, expect, it } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import {
  BASE_HEAD_Y,
  BASE_HEAD_Z,
  createPilotHeadState,
  resetPilotHeadState,
  rotateBinauralPan,
  rotateScalarPanByHeadYaw,
  stepPilotHeadKinematics,
  type PilotHeadInput,
} from '../src/cockpit/headKinematics';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';

function makeHeadInput(overrides: Partial<PilotHeadInput> = {}): PilotHeadInput {
  return {
    gLoad: 1,
    longAccelG: 0,
    bankRad: 0,
    rollCmd: 0,
    yawCmd: 0,
    alphaRad: 0,
    betaRad: 0,
    buffet: 0,
    rotorTurbulence: 0,
    targetGlanceYaw: 0,
    targetHeadLookYaw: 0,
    targetHeadLookPitch: 0,
    dt: 1 / 60,
    simTime: 1.0,
    ...overrides,
  };
}

describe('Item 6 — Inertial Pilot Head-Kinematics & Head-Tracked Binaural Spatial Audio', () => {
  it('1. Longitudinal acceleration presses pilot head back into headrest (+Z) and braking leans forward (-Z)', () => {
    const state = createPilotHeadState();

    // Positive +2.5G forward surge -> presses head back (+Z) into headrest
    const accelIn = makeHeadInput({ longAccelG: 2.5 });
    for (let i = 0; i < 45; i++) {
      stepPilotHeadKinematics(state, accelIn);
    }
    expect(state.camZ).toBeGreaterThan(BASE_HEAD_Z + 0.025);

    // Braking / airbrake deceleration (-2.0G) -> leans pilot gently forward (-Z) into shoulder harness
    const brakeIn = makeHeadInput({ longAccelG: -2.0 });
    for (let i = 0; i < 60; i++) {
      stepPilotHeadKinematics(state, brakeIn);
    }
    expect(state.camZ).toBeLessThan(BASE_HEAD_Z - 0.015);
  });

  it('2. High +G compresses pilot into seat cushion (-Y) while negative/0G floats pilot upward (+Y)', () => {
    const state = createPilotHeadState();

    // 4.5G hard pull-up -> vertical compression down into seat cushion
    const highG = makeHeadInput({ gLoad: 4.5 });
    for (let i = 0; i < 50; i++) {
      stepPilotHeadKinematics(state, highG);
    }
    expect(state.camY).toBeLessThan(BASE_HEAD_Y - 0.025);

    // 5.5–5.9G reentry -> downward sag clamped to avoid clipping overhead compass / ICE / LAW switches
    const reentryG = makeHeadInput({
      gLoad: 5.9,
      longAccelG: -1.5,
      reentryHeatFactor: 0.9,
      reentrySurgeG: 4.5,
    });
    for (let i = 0; i < 90; i++) {
      stepPilotHeadKinematics(state, reentryG);
    }
    expect(state.camY).toBeGreaterThanOrEqual(BASE_HEAD_Y - 0.032);
    expect(state.offsetY).toBeGreaterThanOrEqual(-0.032);
    expect(state.offsetZ).toBeGreaterThanOrEqual(-0.0285);
    expect(state.rotX).toBeGreaterThan(-0.058);

    // -0.8G push-over -> floats pilot upward against shoulder straps
    const negG = makeHeadInput({ gLoad: -0.8 });
    for (let i = 0; i < 60; i++) {
      stepPilotHeadKinematics(state, negG);
    }
    expect(state.camY).toBeGreaterThan(BASE_HEAD_Y + 0.02);
  });

  it('3. Coordinated bank leans pilot toward turn apex with natural horizon head-roll & buffet tremor', () => {
    const state = createPilotHeadState();

    // Coordinated right bank (+0.65 rad right wing down)
    const bankIn = makeHeadInput({ bankRad: 0.65, rollCmd: 0.4 });
    for (let i = 0; i < 50; i++) {
      stepPilotHeadKinematics(state, bankIn);
    }
    expect(state.camX).toBeGreaterThan(0.015); // leans into right apex
    expect(state.rotY).toBeLessThan(-0.02); // looks slightly right (-Y) into the turn
    expect(state.rotZ).toBeGreaterThan(0.02); // counter-tilts subtly toward horizon (+Z)

    // Stall buffet + leeward rotor turbulence injects deterministic bounded tremor
    resetPilotHeadState(state);
    const calm = stepPilotHeadKinematics(state, makeHeadInput({ dt: 0, simTime: 0.5 }));
    const calmX = calm.camX;
    const shaken = stepPilotHeadKinematics(
      state,
      makeHeadInput({ dt: 0, buffet: 0.9, rotorTurbulence: 0.7, simTime: 0.5 })
    );
    expect(Math.abs(shaken.camX - calmX)).toBeGreaterThan(0.001);
    expect(Math.abs(shaken.rotZ)).toBeGreaterThan(0.002);
  });

  it('4. Exact 360° head-tracked binaural pan projection rotates world sources accurately across earcups', () => {
    // Source dead ahead (0, +1):
    //  - Head straight (0 rad) -> dead center (0.0)
    expect(rotateBinauralPan(0, 1, 0)).toBeCloseTo(0, 4);
    //  - Glancing LEFT (+45° = +PI/4) -> ahead source shifts into RIGHT ear (+0.707)!
    expect(rotateBinauralPan(0, 1, Math.PI / 4)).toBeCloseTo(Math.SQRT1_2, 3);
    //  - Glancing RIGHT (-45° = -PI/4) -> ahead source shifts into LEFT ear (-0.707)!
    expect(rotateBinauralPan(0, 1, -Math.PI / 4)).toBeCloseTo(-Math.SQRT1_2, 3);

    // Source directly off PORT wing (-1, 0):
    //  - Head straight -> hard LEFT ear (-0.92 clamped)
    expect(rotateBinauralPan(-1, 0, 0)).toBeCloseTo(-0.92, 3);
    //  - Glancing LEFT (+90° = +PI/2) directly at the waterfall -> dead CENTER (0.0)!
    expect(rotateBinauralPan(-1, 0, Math.PI / 2)).toBeCloseTo(0, 4);

    // Source directly off STARBOARD wing (+1, 0):
    //  - Glancing RIGHT (-90° = -PI/2) directly at it -> dead CENTER (0.0)!
    expect(rotateBinauralPan(1, 0, -Math.PI / 2)).toBeCloseTo(0, 4);

    // Source directly AFT (0, -1):
    //  - Glancing LEFT (+45°) puts the aft source into the LEFT ear (-0.707) — exact 360° inversion!
    expect(rotateBinauralPan(0, -1, Math.PI / 4)).toBeCloseTo(-Math.SQRT1_2, 3);

    // Scalar forward-hemisphere helper matches full 2D projection
    expect(rotateScalarPanByHeadYaw(0, Math.PI / 4)).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it('5. Strictly zero-GC in-place mutation, clean reset & full NaN/Infinity resilience', () => {
    const state = createPilotHeadState();
    const out = stepPilotHeadKinematics(state, makeHeadInput());
    expect(out).toBe(state);

    // Corrupt state and inputs with NaN/Infinity
    state.offsetX = Number.NaN;
    state.velY = Number.POSITIVE_INFINITY;
    state.currentHeadLookYaw = Number.NEGATIVE_INFINITY;
    const rec = stepPilotHeadKinematics(
      state,
      makeHeadInput({
        gLoad: Number.NaN,
        longAccelG: Number.POSITIVE_INFINITY,
        bankRad: Number.NaN,
        rollCmd: Number.NaN,
        yawCmd: Number.NaN,
        alphaRad: Number.NaN,
        betaRad: Number.NaN,
        buffet: Number.NaN,
        rotorTurbulence: Number.NaN,
        targetGlanceYaw: Number.NaN,
        targetHeadLookYaw: Number.NaN,
        targetHeadLookPitch: Number.NaN,
        dt: Number.NaN,
        simTime: Number.NaN,
      })
    );
    expect(rec).toBe(state);
    expect(Number.isFinite(rec.camX)).toBe(true);
    expect(Number.isFinite(rec.camY)).toBe(true);
    expect(Number.isFinite(rec.camZ)).toBe(true);
    expect(Number.isFinite(rec.rotX)).toBe(true);
    expect(Number.isFinite(rec.rotY)).toBe(true);
    expect(Number.isFinite(rec.rotZ)).toBe(true);
    expect(Number.isFinite(rec.totalHeadYaw)).toBe(true);

    expect(Number.isFinite(rotateBinauralPan(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN))).toBe(true);
    expect(Number.isFinite(rotateScalarPanByHeadYaw(Number.NaN, Number.NaN))).toBe(true);
  });

  it('6. 360° inverted-roll continuity, 3D elevation pan attenuation, SimSignals waterfall vector pair & music OFF default', () => {
    // Full 360° aileron roll across ±PI inverted flight must stay smoothly continuous (zero snap!)
    const sPos = stepPilotHeadKinematics(
      createPilotHeadState(),
      makeHeadInput({ dt: 0, bankRad: Math.PI - 0.01 })
    );
    const sNeg = stepPilotHeadKinematics(
      createPilotHeadState(),
      makeHeadInput({ dt: 0, bankRad: -Math.PI + 0.01 })
    );
    expect(Math.abs(sPos.camX - sNeg.camX)).toBeLessThan(0.001);
    expect(Math.abs(sPos.rotZ - sNeg.rotZ)).toBeLessThan(0.002);

    // Overhead/underneath 3D source (0, 0) stays centered; 45°-elevated source preserves natural attenuation
    expect(rotateBinauralPan(0, 0, Math.PI / 3)).toBe(0);
    expect(rotateBinauralPan(0.5, 0, 0)).toBeCloseTo(0.5, 4);
    expect(rotateBinauralPan(0, 0.5, Math.PI / 2)).toBeCloseTo(0.5, 4);

    // Engine emits paired (waterfallPan, waterfallForward) from the same nearest waterfall
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'wf_binaural_test',
      title: 'Waterfall Binaural',
      subtitle: 'Head-Tracked Audio',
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
          pos: vec3(0, 135, 0),
          vel: vec3(0, 0, -70),
        },
      ],
    });
    sim.climate.config.waterfalls = [
      {
        id: 'wf_starboard_ahead',
        topPos: vec3(60, 180, -80),
        dropHeight: 90,
        width: 24,
        mistRadius: 90,
        facingDir: vec3(0, 0, 1),
      },
    ];
    const sig = sim.step({
      player: {
        pitchUp: false,
        pitchDown: false,
        rollLeft: false,
        rollRight: false,
        yawLeft: false,
        yawRight: false,
        throttleUp: false,
        throttleDown: false,
        signature: false,
        resonanceLock: false,
        fireDisc: false,
      },
    });
    // Waterfall is to the starboard (+X = +60) and ahead (-Z = -80) of player facing -Z
    expect(sig.waterfallPan).toBeGreaterThan(0.35);
    expect(sig.waterfallForward).toBeGreaterThan(0.45);
    // Turning head RIGHT toward the waterfall (-atan2(pan, fwd)) centers it in both earcups!
    const bearingRightYaw = -Math.atan2(sig.waterfallPan!, sig.waterfallForward!);
    expect(Math.abs(rotateBinauralPan(sig.waterfallPan!, sig.waterfallForward!, bearingRightYaw))).toBeLessThan(0.02);

    // Default audio policy: Disco music remains strictly OFF by default
    const audio = new DiscoSynthAudio();
    expect(audio.isMusicEnabled()).toBe(false);
  });

  it('7. Sideslip d’Alembert inertia matches slip-skid ball (+beta -> +camX), overhead waterfalls stay smooth, and DiscoSynthAudio rotates cabinBus panners while centering thermal updrafts', () => {
    // 7A. Sideslip d'Alembert inertial sign: +beta (wind from starboard +X -> craft accelerates port -X -> pilot & slip ball thrown starboard +X!)
    const posBetaState = createPilotHeadState();
    const posBetaIn = makeHeadInput({ betaRad: 0.35 });
    for (let i = 0; i < 50; i++) {
      stepPilotHeadKinematics(posBetaState, posBetaIn);
    }
    expect(posBetaState.camX).toBeGreaterThan(0.008);

    const negBetaState = createPilotHeadState();
    const negBetaIn = makeHeadInput({ betaRad: -0.35 });
    for (let i = 0; i < 50; i++) {
      stepPilotHeadKinematics(negBetaState, negBetaIn);
    }
    expect(negBetaState.camX).toBeLessThan(-0.008);

    // 7B. Overhead waterfall flyover produces smooth near-zero pan/forward (no L/R jump directly over cataract)
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'wf_overhead_test',
      title: 'Waterfall Overhead',
      subtitle: '3D Elevation Attenuation',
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
          pos: vec3(0, 215, 0),
          vel: vec3(0, 0, -70),
        },
      ],
    });
    sim.climate.config.waterfalls = [
      {
        id: 'wf_directly_below',
        topPos: vec3(0, 175, -9.36),
        dropHeight: 90,
        width: 24,
        mistRadius: 90,
        facingDir: vec3(0, 0, 1),
      },
    ];
    const sigOverhead = sim.step({
      player: {
        pitchUp: false,
        pitchDown: false,
        rollLeft: false,
        rollRight: false,
        yawLeft: false,
        yawRight: false,
        throttleUp: false,
        throttleDown: false,
        signature: false,
        resonanceLock: false,
        fireDisc: false,
      },
    });
    expect(Math.abs(sigOverhead.waterfallPan ?? 1)).toBeLessThan(0.08);
    expect(Math.abs(sigOverhead.waterfallForward ?? 1)).toBeLessThan(0.08);

    // 7C. Lightweight mock AudioContext verifies DiscoSynthAudio.update() head-tracks cabinBus panners
    //     and keeps vertical thermal updrafts (volcanoPan=0, volcanoForward=0) centered across all head yaws!
    const makeParam = (initial = 0) => {
      const p = {
        value: initial,
        lastTarget: initial,
        setValueAtTime(v: number) {
          p.value = v;
          p.lastTarget = v;
        },
        setTargetAtTime(v: number) {
          p.value = v;
          p.lastTarget = v;
        },
        linearRampToValueAtTime(v: number) {
          p.value = v;
          p.lastTarget = v;
        },
        exponentialRampToValueAtTime(v: number) {
          p.value = v;
          p.lastTarget = v;
        },
      };
      return p;
    };
    const makeNode = () => ({
      connect: () => {},
      disconnect: () => {},
    });
    const wfPanner = { ...makeNode(), pan: makeParam(0) };
    const calderaPanner = { ...makeNode(), pan: makeParam(0) };
    const windPannerL = { ...makeNode(), pan: makeParam(-0.62) };
    const windPannerR = { ...makeNode(), pan: makeParam(0.62) };
    const makeGainNode = () => ({ ...makeNode(), gain: makeParam(0.0001) });
    const makeFilterNode = () => ({
      ...makeNode(),
      frequency: makeParam(500),
      Q: makeParam(1),
    });
    const makeOscNode = () => ({ ...makeNode(), frequency: makeParam(100) });

    const audio = new DiscoSynthAudio();
    const internal = audio as unknown as Record<string, unknown>;
    internal.initialized = true;
    internal.ctx = { state: 'running', currentTime: 10.0 };
    internal.waterfallGain = makeGainNode();
    internal.waterfallLowFilter = makeFilterNode();
    internal.waterfallMidFilter = makeFilterNode();
    internal.waterfallPanner = wfPanner;
    internal.calderaGain = makeGainNode();
    internal.calderaSubFilter = makeFilterNode();
    internal.calderaBoilFilter = makeFilterNode();
    internal.calderaSubOsc = makeOscNode();
    internal.calderaPanner = calderaPanner;
    internal.windGain = makeGainNode();
    internal.windFilter = makeFilterNode();
    internal.windSheenFilterL = makeFilterNode();
    internal.windSheenFilterR = makeFilterNode();
    internal.windSheenPannerL = windPannerL;
    internal.windSheenPannerR = windPannerR;

    const baseSignals = {
      ...sigOverhead,
      simTime: 10.0,
      playerAirspeed: 80,
      waterfallProximity: 0.75,
      waterfallPan: 0, // Waterfall dead ahead
      waterfallForward: 1,
    };

    // Glancing LEFT (+45°): ahead waterfall shifts into RIGHT ear (+0.707);
    // centered vertical thermal updraft (volcanoPan=0, volcanoForward=0) stays dead CENTER (0.0)!
    audio.update(baseSignals, {
      headLookYaw: Math.PI / 4,
      volcanoProximity: 0,
      volcanoPan: 0,
      volcanoForward: 0,
      thermalUpdraft: 8.5,
      waterfallForward: 1,
    });
    expect(wfPanner.pan.lastTarget).toBeCloseTo(Math.SQRT1_2, 2);
    expect(calderaPanner.pan.lastTarget).toBeCloseTo(0, 4);
    expect(windPannerL.pan.lastTarget).toBeGreaterThan(-0.2); // port canopy sheen rotated rightward

    // Glancing RIGHT (-45°) with active caldera dead ahead (0, 1): caldera shifts into LEFT ear (-0.707)!
    audio.update(baseSignals, {
      headLookYaw: -Math.PI / 4,
      volcanoProximity: 0.8,
      volcanoPan: 0,
      volcanoForward: 1,
      thermalUpdraft: 0,
      waterfallForward: 1,
    });
    expect(wfPanner.pan.lastTarget).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(calderaPanner.pan.lastTarget).toBeCloseTo(-Math.SQRT1_2, 2);
  });
});
