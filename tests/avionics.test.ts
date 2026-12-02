import { describe, expect, it } from 'vitest';
import { BladeElementAero, CoandaRadialAero, PlasmaSheathAero } from '../src/sim/aero';
import {
  BLEED_ANTI_ICE_THRUST_FRACTION,
  computeCalibratedAirspeedMs,
  computeDensityAltitudeM,
  computeFlightLawAugmentation,
  createAvionicsState,
  createFlightLawAugmentation,
  nextFlightLawMode,
  stepAvionics,
  type AvionicsStepInput,
} from '../src/sim/avionics';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { FlowField } from '../src/sim/flowField';
import { qFromAxisAngle, vec3 } from '../src/sim/math';
import type { AircraftState, FlowSample } from '../src/sim/types';

function makeCalmFlow(rho = 1.225): FlowSample {
  return {
    velocity: vec3(0, 0, 0),
    density: rho,
    turbulence: 0,
    shearProximity: 0,
    shearDeltaU: 0,
    thermalUpdraft: 0,
    wakeUpwash: 0,
    wakeCoreHazard: 0,
    wakeOwnerId: null,
    ridgeLift: 0,
    leeSink: 0,
    rotorTurbulence: 0,
    venturiBoost: 0,
    terrainAgl: 250,
  };
}

function makeAvionicsInput(overrides: Partial<AvionicsStepInput> = {}): AvionicsStepInput {
  return {
    airspeedMs: 85,
    dynamicPressurePa: 0.5 * 1.225 * 85 * 85,
    machNumber: 85 / 340.3,
    rhoKgM3: 1.225,
    altitudeM: 250,
    tempC: 15,
    frostOnGlass: 0,
    icingFactor: 0,
    buffet: 0,
    rotorTurbulence: 0,
    antiIceEnabled: false,
    dt: 1 / 120,
    simTime: 1.0,
    ...overrides,
  };
}

describe('Item 4 — Bleed-Air Anti-Ice, 3-Mode Flight Law & Pitot-Static Pneumatic Avionics', () => {
  it('1. ISA Density Altitude & Compressibility-Corrected Calibrated Airspeed match physical benchmarks', () => {
    // Sea-level ISA rho = 1.225 -> DA = 0 m
    expect(computeDensityAltitudeM(1.225)).toBeCloseTo(0, 1);
    // Hot thin Sahara air (rho = 1.09 kg/m^3) -> high positive density altitude (> +1000 m)
    const daHot = computeDensityAltitudeM(1.09);
    expect(daHot).toBeGreaterThan(1050);
    expect(daHot).toBeLessThan(1350);
    // Cold dense alpine air (rho = 1.32 kg/m^3) -> negative density altitude (< -600 m)
    expect(computeDensityAltitudeM(1.32)).toBeLessThan(-600);

    // At sea-level density, compressibility slightly elevates CAS above incompressible EAS
    const qSea = 0.5 * 1.225 * 100 * 100;
    const casSea = computeCalibratedAirspeedMs(qSea, 100 / 340.3);
    expect(casSea).toBeGreaterThan(100.5);
    expect(casSea).toBeLessThan(102.0);

    // In hot thin air (rho = 1.05), IAS/CAS reads noticeably LOWER than TAS (100 m/s)
    const qThin = 0.5 * 1.05 * 100 * 100;
    const casThin = computeCalibratedAirspeedMs(qThin, 100 / 355);
    expect(casThin).toBeLessThan(95);
  });

  it('2. Pitot-static pneumatic lag, freezing-cloud pitot icing freeze & active anti-ice thawing', () => {
    const av = createAvionicsState();
    // Initialize cleanly at 70 m/s
    stepAvionics(av, makeAvionicsInput({ airspeedMs: 70, dynamicPressurePa: 0.5 * 1.225 * 70 * 70, dt: 0 }));
    expect(av.indicatedAirspeedMs).toBeCloseTo(70.4, 0);

    // Instant airspeed step to 110 m/s -> 1-tick pneumatic lag keeps IAS well below 110 m/s!
    const stepIn = makeAvionicsInput({
      airspeedMs: 110,
      dynamicPressurePa: 0.5 * 1.225 * 110 * 110,
      machNumber: 110 / 340.3,
      dt: 1 / 120,
    });
    stepAvionics(av, stepIn);
    expect(av.indicatedAirspeedMs).toBeGreaterThan(71);
    expect(av.indicatedAirspeedMs).toBeLessThan(76);

    // Converges cleanly after ~0.8 s
    for (let i = 0; i < 100; i++) stepAvionics(av, stepIn);
    expect(av.indicatedAirspeedMs).toBeGreaterThan(110);

    // Enter freezing humid alpine cloud (-5°C, frost=0.8) with anti-ice OFF -> pitot freezes!
    for (let i = 0; i < 360; i++) {
      stepAvionics(
        av,
        makeAvionicsInput({
          airspeedMs: 110,
          dynamicPressurePa: 0.5 * 1.225 * 110 * 110,
          machNumber: 110 / 328,
          tempC: -5,
          frostOnGlass: 0.85,
          icingFactor: 0.7,
          antiIceEnabled: false,
          altitudeM: 400,
          dt: 1 / 120,
        })
      );
    }
    expect(av.pitotIceBlockage).toBeGreaterThan(0.8);

    // While pitot is blocked, real airspeed drops to 55 m/s, yet frozen IAS stays erroneously high!
    for (let i = 0; i < 60; i++) {
      stepAvionics(
        av,
        makeAvionicsInput({
          airspeedMs: 55,
          dynamicPressurePa: 0.5 * 1.225 * 55 * 55,
          machNumber: 55 / 328,
          tempC: -5,
          frostOnGlass: 0.85,
          icingFactor: 0.7,
          antiIceEnabled: false,
          altitudeM: 400,
          dt: 1 / 120,
        })
      );
    }
    const frozenIasAt400 = av.indicatedAirspeedMs;
    expect(frozenIasAt400).toBeGreaterThan(85);

    // Climbing +120 m while pitot-blocked produces authentic altimeter-style baro-drift (+IAS on climb!)
    for (let i = 0; i < 90; i++) {
      stepAvionics(
        av,
        makeAvionicsInput({
          airspeedMs: 55,
          dynamicPressurePa: 0.5 * 1.225 * 55 * 55,
          machNumber: 55 / 328,
          tempC: -5,
          frostOnGlass: 0.85,
          icingFactor: 0.7,
          antiIceEnabled: false,
          altitudeM: 520,
          dt: 1 / 120,
        })
      );
    }
    expect(av.indicatedAirspeedMs).toBeGreaterThan(frozenIasAt400 + 4);

    // Flip BLEED ANTI-ICE / PITOT HEAT ON -> thaws blockage rapidly & snaps IAS back to real ~55 m/s!
    for (let i = 0; i < 240; i++) {
      stepAvionics(
        av,
        makeAvionicsInput({
          airspeedMs: 55,
          dynamicPressurePa: 0.5 * 1.225 * 55 * 55,
          machNumber: 55 / 328,
          tempC: -5,
          frostOnGlass: 0.85,
          icingFactor: 0.2,
          antiIceEnabled: true,
          altitudeM: 400,
          dt: 1 / 120,
        })
      );
    }
    expect(av.pitotIceBlockage).toBeLessThan(0.05);
    expect(av.bleedThrustLossFrac).toBeCloseTo(BLEED_ANTI_ICE_THRUST_FRACTION, 5);
    expect(av.indicatedAirspeedMs).toBeLessThan(60);
  });

  it('3. Bleed-air Anti-Ice diverts exact 8% propulsion thrust across T1, T2, and T3 and actively melts alpine ice', () => {
    const field = new FlowField();
    const flow = makeCalmFlow(1.225);

    const tiers = [
      { tier: 'sol_drifter' as const, aero: new BladeElementAero() },
      { tier: 'velvet_saucer' as const, aero: new CoandaRadialAero() },
      { tier: 'stardust' as const, aero: new PlasmaSheathAero() },
    ];

    for (const { tier, aero } of tiers) {
      const sim = new FluidSimEngine(79);
      sim.initWorld({
        encounterId: `bleed_${tier}`,
        title: 'Bleed Test',
        subtitle: 'Thrust Penalty',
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
              governorStripped: true,
              counterRotatingRotor: true,
              harmonicCapacitor: false,
              vortexSculptor: false,
            },
            pos: vec3(0, 200, 0),
            vel: vec3(0, 0, -5), // low airspeed so forward force is dominated by propulsion thrust
          },
        ],
      });
      const craft = sim.getPlayer() as AircraftState;
      craft.controls.throttle = 1.0;
      craft.controls.antiIceEnabled = false;
      const wOff = aero.computeWrench(craft, field, flow, 1 / 120, 0);
      craft.controls.antiIceEnabled = true;
      const wOn = aero.computeWrench(craft, field, flow, 1 / 120, 0);
      // Forward thrust is along -Z -> -forceWorld.z must drop by ~8% when anti-ice bleed air is ON!
      const ratio = -wOn.forceWorld.z / -wOff.forceWorld.z;
      expect(ratio).toBeCloseTo(1 - BLEED_ANTI_ICE_THRUST_FRACTION, 1);
    }

    // Engine icing ODE check: engaging anti-ice actively melts wing ice in sub-zero alpine air!
    const simIce = new FluidSimEngine(1979);
    simIce.initWorld({
      encounterId: 'alpine_deice',
      title: 'Alpine De-Ice',
      subtitle: 'Active Melt',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      terrainConfig: {
        biome: 'aurelia_mesa',
        seed: 1979,
        baseAltitude: 10,
        maxRelief: 180,
        canyonDepth: 0.4,
        ridgeSharpness: 1.5,
        safeCorridorWidth: 200,
        safeCorridorCenterX: 0,
        plateauTerracing: 0.1,
        climateId: 'alpine_mountains',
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
          pos: vec3(0, 420, 0),
          vel: vec3(0, 0, -72),
          autoTrim: true,
        },
      ],
    });
    const craftIce = simIce.getPlayer() as AircraftState;
    craftIce._icingFactor = 0.8;
    const keys = { player: { ...createEmptyRawKeys(), toggleAntiIce: true } };
    simIce.step(keys, 1 / 120);
    keys.player.toggleAntiIce = false;
    expect(craftIce.controls.antiIceEnabled).toBe(true);
    for (let i = 0; i < 120; i++) {
      simIce.step(keys, 1 / 120);
    }
    expect(craftIce.aero.icingFactor ?? 1).toBeLessThan(0.35);
    expect(craftIce.aero.antiIceActive).toBe(true);
    expect(craftIce.aero.bleedThrustLossFrac).toBeCloseTo(0.08, 4);
  });

  it('4. 3-Mode Flight Law selector (SAS -> TRIM_HOLD -> DIRECT) changes real control authority & attitude hold', () => {
    expect(nextFlightLawMode('SAS')).toBe('TRIM_HOLD');
    expect(nextFlightLawMode('TRIM_HOLD')).toBe('DIRECT');
    expect(nextFlightLawMode('DIRECT')).toBe('SAS');

    const sim = new FluidSimEngine(101);
    sim.initWorld({
      encounterId: 'law_test',
      title: 'Law Test',
      subtitle: '3 Modes',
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
          pos: vec3(0, 260, 0),
          vel: vec3(0, 0, -72),
          autoTrim: true,
        },
      ],
    });
    const craft = sim.getPlayer() as AircraftState;
    const aug = createFlightLawAugmentation();

    // DIRECT mode -> strictly zero augmentation even with non-zero angular rates & bank!
    craft.controls.flightLaw = 'DIRECT';
    craft.omega = vec3(0.5, 0.3, -0.6);
    craft.quat = qFromAxisAngle(vec3(0, 0, 1), -0.35); // right wing down
    const outDir = computeFlightLawAugmentation(aug, craft, 0.28, 3000);
    expect(outDir).toBe(aug); // zero-GC
    expect(outDir.authority).toBe(0);
    expect(outDir.pitch).toBe(0);
    expect(outDir.roll).toBe(0);

    // SAS mode -> strong rate damping & neutral wing-leveller
    craft.controls.flightLaw = 'SAS';
    craft.controls.pitch = 0;
    craft.controls.roll = 0;
    computeFlightLawAugmentation(aug, craft, 0.1, 3000);
    expect(aug.authority).toBeGreaterThan(0.35);
    expect(aug.pitch).toBeLessThan(0); // damps +omega.x nose-up rate
    expect(aug.roll).toBeLessThan(0); // damps -omega.z right roll & levels right-wing-down bank!

    // TRIM_HOLD mode -> latches current pitch & bank when stick is neutral and opposes pitch perturbation
    craft.controls.flightLaw = 'TRIM_HOLD';
    craft.controls._holdEngaged = false;
    craft.omega = vec3(0, 0, 0);
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.12); // +6.9 deg climb attitude
    computeFlightLawAugmentation(aug, craft, 0.05, 3000);
    expect(craft.controls._holdEngaged).toBe(true);
    expect(craft.controls._holdPitchRad).toBeCloseTo(0.12, 2);

    // Perturb nose downward to -0.08 rad -> TRIM_HOLD actively commands +pitch back to +0.12 rad!
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), -0.08);
    computeFlightLawAugmentation(aug, craft, 0.05, 3000);
    expect(aug.pitch).toBeGreaterThan(0.15);

    // Moving stick releases hold latch immediately for crisp manual control
    craft.controls.pitch = 0.5;
    computeFlightLawAugmentation(aug, craft, 0.05, 3000);
    expect(craft.controls._holdEngaged).toBe(false);

    // TRIM_HOLD bank behavior: small residual bank (< 7° = 0.122 rad) snaps to wings-level 0;
    // steeper bank (> 7°, e.g. 22° = 0.384 rad) holds bank hands-off & restores on perturbation!
    craft.controls.pitch = 0;
    craft.controls.roll = 0;
    craft.omega = vec3(0, 0, 0);
    craft.quat = qFromAxisAngle(vec3(0, 0, 1), -0.07); // 4° right bank (< 7°)
    computeFlightLawAugmentation(aug, craft, 0.05, 3000);
    expect(craft.controls._holdBankRad).toBe(0);

    craft.controls._holdEngaged = false;
    craft.quat = qFromAxisAngle(vec3(0, 0, 1), -0.38); // 21.8° right bank (> 7°)
    computeFlightLawAugmentation(aug, craft, 0.05, 3000);
    expect(craft.controls._holdBankRad).toBeCloseTo(0.38, 2);
    // Perturb craft back toward wings-level (0.10 rad) -> TRIM_HOLD rolls right (+roll) to hold 0.38 rad!
    craft.quat = qFromAxisAngle(vec3(0, 0, 1), -0.1);
    computeFlightLawAugmentation(aug, craft, 0.05, 3000);
    expect(aug.roll).toBeGreaterThan(0.15);

    // [B] In-flight auto-trim (solveInFlightTrim) in TRIM_HOLD must produce identical trimPitch as DIRECT!
    const runTrimReset = (mode: 'DIRECT' | 'TRIM_HOLD') => {
      const s = new FluidSimEngine(777);
      s.initWorld({
        encounterId: `trim_inv_${mode}`,
        title: 'Trim Invariance',
        subtitle: mode,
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
            pos: vec3(0, 260, 0),
            vel: vec3(0, 0, -78),
          },
        ],
      });
      const p = s.getPlayer() as AircraftState;
      p.controls.flightLaw = mode;
      p.controls.governorActive = mode !== 'DIRECT';
      p.controls._holdEngaged = mode === 'TRIM_HOLD';
      p.controls._holdPitchRad = 0.35; // Deliberate steep latched climb attitude!
      p.controls.trimPitch = 0;
      s.step({ player: { ...createEmptyRawKeys(), trimReset: true } }, 1 / 120);
      return {
        trimPitch: p.controls.trimPitch,
        holdPitchRad: p.controls._holdPitchRad ?? 0,
      };
    };
    const trimDir = runTrimReset('DIRECT');
    const trimHold = runTrimReset('TRIM_HOLD');
    expect(trimHold.trimPitch).toBeCloseTo(trimDir.trimPitch, 4);
    // Stale 0.35 rad climb latch was cleared by solveInFlightTrim and cleanly re-captured to level (~0 rad)!
    expect(Math.abs(trimHold.holdPitchRad)).toBeLessThan(0.05);
  });

  it('5. Buffet-coupled mechanical needle jitter, zero-GC identity & full NaN/Infinity resilience', () => {
    const av = createAvionicsState();
    const out = stepAvionics(
      av,
      makeAvionicsInput({ buffet: 0.85, rotorTurbulence: 0.6, simTime: 0.42 })
    );
    expect(out).toBe(av);
    expect(Math.abs(out.needleJitterRad)).toBeGreaterThan(0.01);

    // Corrupt state & inputs with NaN/Infinity
    av.indicatedAirspeedMs = Number.NaN;
    av.pitotIceBlockage = Number.POSITIVE_INFINITY;
    av.trappedPitotCasMs = Number.NaN;
    av.trappedPitotAltM = Number.NEGATIVE_INFINITY;
    const rec = stepAvionics(
      av,
      makeAvionicsInput({
        airspeedMs: Number.NaN,
        dynamicPressurePa: Number.NaN,
        machNumber: Number.NaN,
        rhoKgM3: Number.NaN,
        altitudeM: Number.NaN,
        tempC: Number.NaN,
        frostOnGlass: Number.NaN,
        icingFactor: Number.NaN,
        buffet: Number.NaN,
        rotorTurbulence: Number.NaN,
        dt: Number.NaN,
        simTime: Number.NaN,
      })
    );
    expect(rec).toBe(av);
    expect(Number.isFinite(rec.indicatedAirspeedMs)).toBe(true);
    expect(Number.isFinite(rec.calibratedAirspeedMs)).toBe(true);
    expect(Number.isFinite(rec.densityAltitudeM)).toBe(true);
    expect(Number.isFinite(rec.pitotIceBlockage)).toBe(true);
    expect(Number.isFinite(rec.needleJitterRad)).toBe(true);

    // computeFlightLawAugmentation NaN/Infinity resilience across corrupted omega, quat, beta & stick
    const simNan = new FluidSimEngine(99);
    simNan.initWorld({
      encounterId: 'law_nan',
      title: 'Law NaN',
      subtitle: 'Resilience',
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
          vel: vec3(0, 0, -70),
        },
      ],
    });
    const pNan = simNan.getPlayer() as AircraftState;
    pNan.controls.flightLaw = 'TRIM_HOLD';
    pNan.omega = vec3(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
    pNan.quat = { x: Number.NaN, y: Number.NaN, z: Number.NaN, w: Number.NaN };
    pNan.aero.beta = Number.NaN;
    pNan.controls.pitch = Number.NaN;
    pNan.controls.roll = Number.NaN;
    const augNan = createFlightLawAugmentation();
    computeFlightLawAugmentation(augNan, pNan, Number.NaN, Number.NaN);
    expect(Number.isFinite(augNan.pitch)).toBe(true);
    expect(Number.isFinite(augNan.roll)).toBe(true);
    expect(Number.isFinite(augNan.yaw)).toBe(true);
    expect(Number.isFinite(augNan.authority)).toBe(true);
  });
});
