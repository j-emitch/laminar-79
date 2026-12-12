import { describe, expect, it } from 'vitest';
import { createAeroModel } from '../src/sim/aero';
import { createEmptyRawKeys, createInitialControlState, updateControlLaw } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { getDefaultSystem } from '../src/sim/gravity';
import { vLen, vec3 } from '../src/sim/math';
import {
  createPropulsionState,
  resolveThrottleDetentLabel,
  shapeControlAxis,
  stepPropulsionAndBoost,
  type PropulsionInput,
} from '../src/sim/propulsion';
import type { CraftTierId } from '../src/sim/types';

function makePropInput(overrides: Partial<PropulsionInput> = {}): PropulsionInput {
  return {
    dt: FIXED_DT,
    tier: 'sol_drifter',
    boostRequested: false,
    throttleLever: 0.6,
    signature: 0,
    airspeed: 72,
    gLoad: 1.0,
    bankAbsRad: 0,
    isStalled: false,
    decohered: false,
    laminarFlowScore: 0.72,
    soarBoostPulse: 0,
    groundEffectFactor: 0,
    ridgeLift: 0,
    inPeriapsisZone: false,
    slingshotPulse: 0,
    ...overrides,
  };
}

describe('Item A — Persistent Smooth Throttle Quadrant, Cohesive Boost & Apex-Style Energy Chains', () => {
  it('1. Persistent throttle mode holds dialed power output hands-free on Shift/X release and cuts cleanly to 0 N glide', () => {
    const ctrl = createInitialControlState(true);
    ctrl.throttle = 0.25;
    ctrl.throttleLever = 0.25;

    // Hold Shift (throttleUp) for 0.6s in persistent mode -> lever rises toward ~0.68
    for (let i = 0; i < 72; i++) {
      updateControlLaw(
        ctrl,
        { ...createEmptyRawKeys(), throttleUp: true, throttleMode: 'persistent' },
        FIXED_DT,
        'sol_drifter',
        3000,
        0,
        1,
        true
      );
    }
    const dialedLever = ctrl.throttleLever!;
    expect(dialedLever).toBeGreaterThan(0.6);

    // Release Shift completely for 3 full seconds -> throttle MUST HOLD the dialed power output!
    for (let i = 0; i < 360; i++) {
      updateControlLaw(
        ctrl,
        { ...createEmptyRawKeys(), throttleMode: 'persistent' },
        FIXED_DT,
        'sol_drifter',
        3000,
        0,
        1,
        true
      );
    }
    expect(ctrl.throttleLever).toBeCloseTo(dialedLever, 4);
    expect(ctrl.throttle).toBeCloseTo(dialedLever, 2);

    // Instant idle cut (throttleCut: true) spools cleanly all the way down to exact 0.0
    updateControlLaw(
      ctrl,
      { ...createEmptyRawKeys(), throttleCut: true, throttleMode: 'persistent' },
      FIXED_DT,
      'sol_drifter',
      3000,
      0,
      1,
      true
    );
    expect(ctrl.throttleLever).toBe(0);
    for (let i = 0; i < 420; i++) {
      updateControlLaw(
        ctrl,
        { ...createEmptyRawKeys(), throttleMode: 'persistent' },
        FIXED_DT,
        'sol_drifter',
        3000,
        0,
        1,
        true
      );
    }
    expect(ctrl.throttle).toBe(0);
  });

  it('2. Progressive control axis shaping is odd-symmetric, silky near center, and reaches full ±1.0 authority without fixed-point sag', () => {
    expect(shapeControlAxis(0)).toBe(0);
    expect(shapeControlAxis(1)).toBe(1);
    expect(shapeControlAxis(-1)).toBe(-1);
    expect(shapeControlAxis(0.5)).toBeCloseTo(-shapeControlAxis(-0.5), 6);
    expect(shapeControlAxis(0.3)).toBeLessThan(0.3); // finer micro-precision around neutral stick

    // Holding full pitchUp in updateControlLaw must converge cleanly to +1.0 (zero fixed-point sag!)
    const ctrl = createInitialControlState(true);
    for (let i = 0; i < 120; i++) {
      updateControlLaw(
        ctrl,
        { ...createEmptyRawKeys(), pitchUp: true },
        FIXED_DT,
        'sol_drifter',
        2200,
        0,
        1,
        true
      );
    }
    expect(ctrl.pitch).toBeGreaterThan(0.99);
  });

  it('3. Cohesive Laminar Boost surges forward airspeed, drains capacitor, triggers overheat lockout, and cools cleanly', () => {
    const state = createPropulsionState(0.65);
    expect(state.boostCharge).toBe(1);

    // Burn boost until depletion -> triggers overheat lockout
    let peakBoostFrac = 0;
    for (let i = 0; i < 480; i++) {
      stepPropulsionAndBoost(state, makePropInput({ boostRequested: true }));
      peakBoostFrac = Math.max(peakBoostFrac, state.boostThrustFraction);
    }
    expect(peakBoostFrac).toBeGreaterThan(0.55);
    expect(state.boostOverheated).toBe(true);
    expect(state.boostActive).toBe(false);

    // Trying to re-ignite immediately while charge < 0.24 stays locked out
    stepPropulsionAndBoost(state, makePropInput({ boostRequested: true }));
    expect(state.boostActive).toBe(false);

    // Cool down passively until capacitor recovers above 0.24 -> lockout clears and boost re-ignites!
    for (let i = 0; i < 360; i++) {
      stepPropulsionAndBoost(state, makePropInput({ boostRequested: false }));
    }
    expect(state.boostOverheated).toBe(false);
    stepPropulsionAndBoost(state, makePropInput({ boostRequested: true }));
    expect(state.boostActive).toBe(true);
  });

  it('4. Apex Whip-Carve primes during high-G banked turns/flaps, snaps on Boost exit, builds Momentum Chain & harvests capacitor', () => {
    const state = createPropulsionState(0.7);

    // Sustain the load, then actually unload before the ignition window opens.
    for (let i = 0; i < 12; i++) {
      stepPropulsionAndBoost(state, makePropInput({ gLoad: 4.2, bankAbsRad: 0.96, airspeed: 78 }));
    }
    expect(state.carve).toBe('loaded');
    expect(state.whipWindowSec).toBe(0);
    for (let i = 0; i < 3; i++) {
      stepPropulsionAndBoost(state, makePropInput({ gLoad: 1.5, bankAbsRad: 0.2 }));
    }
    expect(state.carve).toBe('released');
    expect(state.whipWindowSec).toBeGreaterThan(0);

    // Snap Boost right on turn exit -> triggers Apex Whip-Carve + increments Momentum Chain!
    stepPropulsionAndBoost(state, makePropInput({ boostRequested: true, gLoad: 1.5, bankAbsRad: 0.2 }));
    expect(state.whipTriggeredThisTick).toBe(true);
    expect(state.whipCarvePulse).toBeCloseTo(1.0, 2);
    expect(state.whipBonusThrustFraction).toBeGreaterThan(0.2);
    expect(state.momentumChain).toBe(1);
    expect(state.controlCrispness).toBeGreaterThan(0.1);

    // Environmental + gravity energy harvesting recharges capacitor significantly faster than passive regen
    const passiveState = createPropulsionState(0.6);
    const harvestState = createPropulsionState(0.6);
    passiveState.boostCharge = 0.2;
    harvestState.boostCharge = 0.2;
    for (let i = 0; i < 120; i++) {
      stepPropulsionAndBoost(passiveState, makePropInput({ laminarFlowScore: 0.4 }));
      stepPropulsionAndBoost(
        harvestState,
        makePropInput({ groundEffectFactor: 0.85, ridgeLift: 8.0, inPeriapsisZone: true, laminarFlowScore: 0.9 })
      );
    }
    expect(harvestState.boostCharge).toBeGreaterThan(passiveState.boostCharge + 0.35);
    expect(harvestState.harvestRate).toBeGreaterThan(0.8);
  });

  it('5. Full FluidSimEngine integration delivers real Boost delta-V across all 3 tiers, syncs spawn detent cleanly, and cuts to exact 0 N glide', () => {
    const tiers: CraftTierId[] = ['sol_drifter', 'velvet_saucer', 'stardust'];
    for (const tier of tiers) {
      const runSortie = (withBoost: boolean) => {
        const sim = new FluidSimEngine(1979);
        sim.initWorld({
          encounterId: `boost_integration_${tier}`,
          title: 'Boost Lab',
          subtitle: '',
          bpm: 120,
          shearLayers: [],
          thermals: [],
          spawns: [
            {
              id: 'player',
              name: 'Pilot',
              isPlayer: true,
              tier,
              upgrades: {
                governorStripped: false,
                counterRotatingRotor: true,
                harmonicCapacitor: false,
                vortexSculptor: false,
              },
              pos: vec3(0, 220, 0),
              vel: vec3(0, 0, -72),
              autoTrim: true,
            },
          ],
        });
        // Tick 1 after autoTrim must NEVER emit a spurious detent crossing click!
        const firstSig = sim.step(
          { player: { ...createEmptyRawKeys(), throttleMode: 'persistent', boost: withBoost } },
          FIXED_DT
        );
        expect(firstSig.recentThrottleDetent).toBe(false);

        const baseKeys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, boost: withBoost };
        for (let i = 1; i < 180; i++) {
          sim.step({ player: baseKeys }, FIXED_DT);
        }
        return sim;
      };

      const cruiseSim = runSortie(false);
      const boostSim = runSortie(true);
      const cruiseCraft = cruiseSim.getPlayer()!;
      const boostCraft = boostSim.getPlayer()!;

      expect(boostCraft.aero.airspeed).toBeGreaterThan(cruiseCraft.aero.airspeed + 9);
      expect(boostCraft.aero.boostCharge!).toBeLessThan(0.75);
      expect(boostCraft.aero.boostActive).toBe(true);
      expect(cruiseCraft.aero.throttleDetent).toBe(resolveThrottleDetentLabel(cruiseCraft.controls.throttleLever!));

      // Verify instant throttleCut in persistent mode spools cleanly to exact 0.0 and produces literally 0 N static thrust!
      cruiseSim.step(
        { player: { ...createEmptyRawKeys(), throttleMode: 'persistent', throttleCut: true } },
        FIXED_DT
      );
      expect(cruiseCraft.controls.throttleLever).toBe(0);
      for (let i = 0; i < 420; i++) {
        cruiseSim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent' } }, FIXED_DT);
      }
      expect(cruiseCraft.controls.throttle).toBe(0);
      cruiseCraft.vel = vec3(0, 0, 0);
      const model = createAeroModel(tier);
      const staticFlow = cruiseSim.flowField.sample(cruiseCraft.pos, 0, cruiseCraft.id, cruiseSim.terrain, cruiseSim.gravity);
      const zeroWrench = model.computeWrench(cruiseCraft, cruiseSim.flowField, staticFlow, FIXED_DT, 0);
      expect(vLen(zeroWrench.forceWorld)).toBeLessThan(1e-6);
    }
  });

  it('7. Boost compounds with Oberth Periapsis slingshot (strictly greater ΔV in well than open space) & recovers NaN throttle cleanly', () => {
    const runPass = (withMoon: boolean, withBoost: boolean) => {
      const sim = new FluidSimEngine(1979);
      const baseSys = getDefaultSystem();
      sim.initWorld({
        encounterId: 'oberth_boost_test',
        title: 'Oberth Boost Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: {
          ...baseSys,
          orbitingBodies: withMoon
            ? [
                {
                  id: 'oberth_moon',
                  name: 'Oberth-79',
                  appearance: 'disco_moon',
                  radius: 70,
                  mu: 5.5e5,
                  softeningRadius: 85,
                  orbitCenter: vec3(120, 360, -110),
                  orbitRadius: 0,
                  orbitSpeed: 0,
                  orbitPhase: 0,
                  orbitTilt: 0,
                  hasRings: false,
                  ringInnerRatio: 1.4,
                  ringOuterRatio: 2.0,
                  primaryColor: 0xffffff,
                  atmosphereColor: 0x00f5ff,
                  ringColor: 0xffd166,
                  periapsisShellRadius: 210,
                },
              ]
            : [],
        },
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
            pos: vec3(0, 360, 0),
            vel: vec3(0, 0, -78),
            autoTrim: true,
          },
        ],
      });
      const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, boost: withBoost };
      let peakSpeed = 0;
      for (let i = 0; i < 150; i++) {
        sim.step({ player: keys }, FIXED_DT);
        const spd = vLen(sim.getPlayer()!.vel);
        if (spd > peakSpeed) peakSpeed = spd;
      }
      return peakSpeed;
    };

    const openCruise = runPass(false, false);
    const openBoost = runPass(false, true);
    const wellCruise = runPass(true, false);
    const wellBoost = runPass(true, true);
    expect(wellBoost).toBeGreaterThan(wellCruise + 8);
    // True Oberth compounding: identical Boost burn yields strictly greater ΔV inside the gravity well!
    expect(wellBoost - wellCruise).toBeGreaterThan(openBoost - openCruise + 0.5);

    // Corrupted NaN throttle in persistent mode recovers cleanly without latching NaN
    const ctrl = createInitialControlState(true);
    ctrl.throttle = Number.NaN;
    ctrl.throttleLever = Number.NaN;
    updateControlLaw(
      ctrl,
      { ...createEmptyRawKeys(), throttleMode: 'persistent', throttleUp: true },
      FIXED_DT,
      'sol_drifter',
      2500,
      0,
      1,
      true
    );
    expect(Number.isFinite(ctrl.throttle)).toBe(true);
    expect(Number.isFinite(ctrl.throttleLever!)).toBe(true);
  });

  it('6. Strictly zero-GC in-place mutation and full NaN/Infinity resilience', () => {
    const state = createPropulsionState(0.5);
    const out = stepPropulsionAndBoost(state, makePropInput());
    expect(out).toBe(state);

    state.boostCharge = Number.NaN;
    state.boostLevel = Number.POSITIVE_INFINITY;
    state.whipCarvePulse = Number.NaN;
    state.momentumTimer = Number.NEGATIVE_INFINITY;
    const rec = stepPropulsionAndBoost(
      state,
      makePropInput({
        dt: Number.NaN,
        throttleLever: Number.POSITIVE_INFINITY,
        airspeed: Number.NaN,
        gLoad: Number.NaN,
        bankAbsRad: Number.NaN,
        laminarFlowScore: Number.NaN,
        soarBoostPulse: Number.NaN,
        groundEffectFactor: Number.NaN,
        ridgeLift: Number.NaN,
        slingshotPulse: Number.NaN,
        boostRequested: true,
      })
    );
    expect(rec).toBe(state);
    expect(Number.isFinite(rec.boostCharge)).toBe(true);
    expect(Number.isFinite(rec.boostLevel)).toBe(true);
    expect(Number.isFinite(rec.boostThrustFraction)).toBe(true);
    expect(Number.isFinite(rec.whipBonusThrustFraction)).toBe(true);
    expect(Number.isFinite(rec.controlCrispness)).toBe(true);
  });
});

describe('carve timing boundaries', () => {
  const load = { gLoad: 15.8, pitch: 0.85, bankAbsRad: 0.7 };
  const release = { gLoad: 1.2, pitch: 0.1, bankAbsRad: 0.7 };

  function advance(state: ReturnType<typeof createPropulsionState>, count: number, input: Partial<PropulsionInput>) {
    for (let i = 0; i < count; i++) stepPropulsionAndBoost(state, makePropInput(input));
  }

  it('requires sustained load, stick release and measured unloading even beyond 12 g', () => {
    const state = createPropulsionState();
    advance(state, 1, load);
    advance(state, 4, release);
    expect(state.carve).toBe('ready');
    advance(state, 12, load);
    expect(state._peakG).toBe(15.8);
    advance(state, 12, { ...load, gLoad: 1.1 });
    advance(state, 12, { ...release, gLoad: 4.1 });
    advance(state, 2, release);
    expect(state.carve).toBe('loaded');
    advance(state, 1, release);
    expect(state.carve).toBe('released');
    advance(state, 1, { ...load, boostRequested: true });
    expect(state.boostActive).toBe(true);
    expect(state.whipTriggeredThisTick).toBe(false);
  });

  it.each([
    { isStalled: true }, { glocIncapacitated: true }, { decohered: true },
    { airspeed: 30 }, { gLoad: NaN }, { gLoad: -4 },
  ])('cancels on %o and requires a fresh maneuver after recovery', interruption => {
    const state = createPropulsionState();
    advance(state, 12, load);
    advance(state, 4, release);
    advance(state, 1, { ...release, ...interruption });
    expect(state.carve).toBe('ready');
    advance(state, 1, { ...release, boostRequested: true });
    expect(state.momentumChain).toBe(0);
    advance(state, 12, load);
    advance(state, 4, release);
    advance(state, 1, { ...release, boostRequested: true });
    expect(state.whipTriggeredThisTick).toBe(true);
    advance(state, 1, { glocIncapacitated: true, boostRequested: true, soarBoostPulse: 1 });
    expect(state.boostActive).toBe(false);
    expect(state.whipCarvePulse).toBe(0);
    expect(state.momentumChain).toBe(1);
  });

  it('spends the same release window while cooling and cannot store an exit for later', () => {
    for (const charge of [0.03, 0.20, 1]) {
      const state = createPropulsionState();
      state.boostCharge = charge;
      state.boostOverheated = charge < 1;
      advance(state, 12, load);
      advance(state, 3, release);
      const offers: number[] = [];
      for (let i = 0; i < 54; i++) {
        if (state.carve === 'released') offers.push(i);
        advance(state, 1, release);
      }
      if (charge === 0.03) expect(offers).toEqual([]);
      else {
        expect(offers[0]).toBe(charge === 1 ? 0 : 29);
        expect(offers.at(-1)).toBe(52); // Last signal before the final valid ignition step.
      }
      expect(state.carve).toBe('ready');
      advance(state, 240, release);
      advance(state, 1, { ...release, boostRequested: true });
      expect(state.boostActive).toBe(true);
      expect(state.whipTriggeredThisTick).toBe(false);
    }
  });

  it('keeps low-g signature turns deliberate and automatic relight ordinary', () => {
    const state = createPropulsionState();
    advance(state, 20, { signature: 1, bankAbsRad: 0.7 });
    expect(state.carve).toBe('ready');
    advance(state, 12, { signature: 1, bankAbsRad: 0.7, gLoad: 2 });
    advance(state, 4, release);
    expect(state.carve).toBe('released');
    state.boostOverheated = true;
    state.boostCharge = 0.2399;
    advance(state, 1, { ...release, boostRequested: true });
    expect(state.boostActive).toBe(false);
    advance(state, 1, { ...release, boostRequested: true });
    expect(state.boostActive).toBe(true);
    expect(state.momentumChain).toBe(0);
  });
});
