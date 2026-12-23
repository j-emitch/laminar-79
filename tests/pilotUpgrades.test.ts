import { describe, expect, it } from 'vitest';
import {
  createPilotHeadState,
  stepPilotHeadKinematics,
} from '../src/cockpit/headKinematics';
import {
  createPilotPhysiologyState,
  stepPilotPhysiology,
} from '../src/sim/pilotPhysiology';
import { vec3 } from '../src/sim/math';

describe('AGSM brace physiology, stamina, thermal stress, and head kinematics', () => {
  it('raises +G tolerance by +1.4 g, slows perfusion drain, spends stamina while braced, and recovers unloaded', () => {
    const unbraced = createPilotPhysiologyState();
    const braced = createPilotPhysiologyState();

    // At 8.4 g (between 7.5 g unbraced and 8.9 g braced), unbraced drains perfusion while braced stays at 1.0!
    for (let i = 0; i < 120; i++) {
      stepPilotPhysiology(unbraced, {
        dt: 1 / 120,
        gLoad: 8.4,
        bankRad: 0.4,
        aglM: 300,
        decohered: false,
        agsmBrace: false,
      });
      stepPilotPhysiology(braced, {
        dt: 1 / 120,
        gLoad: 8.4,
        bankRad: 0.4,
        aglM: 300,
        decohered: false,
        agsmBrace: true,
      });
    }
    expect(unbraced.cerebralPerfusion).toBeLessThan(0.95);
    expect(braced.agsmActive).toBe(true);
    expect(braced.cerebralPerfusion).toBeCloseTo(1.0, 2);
    expect(braced.stamina).toBeLessThan(0.9);
    expect(braced.heartRateBpm).toBeGreaterThan(unbraced.heartRateBpm);

    // At extreme 11.5 g, braced slows perfusion drain meaningfully relative to unbraced
    const uHi = createPilotPhysiologyState();
    const bHi = createPilotPhysiologyState();
    for (let i = 0; i < 120; i++) {
      stepPilotPhysiology(uHi, { dt: 1 / 120, gLoad: 11.5, bankRad: 0, aglM: 300, decohered: false, agsmBrace: false });
      stepPilotPhysiology(bHi, { dt: 1 / 120, gLoad: 11.5, bankRad: 0, aglM: 300, decohered: false, agsmBrace: true });
    }
    expect(bHi.cerebralPerfusion).toBeGreaterThan(uHi.cerebralPerfusion);

    // Unloading below 4.0 g recovers stamina cleanly
    const depletedStamina = braced.stamina;
    for (let i = 0; i < 240; i++) {
      stepPilotPhysiology(braced, { dt: 1 / 120, gLoad: 1.0, bankRad: 0, aglM: 300, decohered: false, agsmBrace: false });
    }
    expect(braced.agsmActive).toBe(false);
    expect(braced.stamina).toBeGreaterThan(depletedStamina + 0.15);
  });

  it('accumulates thermal stress from reentry heat, hot volcanic worlds, and polar cold', () => {
    const mild = createPilotPhysiologyState();
    const hot = createPilotPhysiologyState();
    const cold = createPilotPhysiologyState();
    const reentry = createPilotPhysiologyState();
    for (let i = 0; i < 240; i++) {
      stepPilotPhysiology(mild, { dt: 1 / 120, gLoad: 1, bankRad: 0, aglM: 300, decohered: false, ambientTempC: 18, reentryHeatFactor: 0 });
      stepPilotPhysiology(hot, { dt: 1 / 120, gLoad: 1, bankRad: 0, aglM: 300, decohered: false, ambientTempC: 52, reentryHeatFactor: 0 });
      stepPilotPhysiology(cold, { dt: 1 / 120, gLoad: 1, bankRad: 0, aglM: 300, decohered: false, ambientTempC: -14, reentryHeatFactor: 0 });
      stepPilotPhysiology(reentry, { dt: 1 / 120, gLoad: 1, bankRad: 0, aglM: 800, decohered: false, ambientTempC: 10, reentryHeatFactor: 0.9 });
    }
    expect(mild.thermalStress).toBeLessThan(0.05);
    expect(hot.thermalStress).toBeGreaterThan(mild.thermalStress + 0.1);
    expect(cold.thermalStress).toBeGreaterThan(mild.thermalStress + 0.05);
    expect(reentry.thermalStress).toBeGreaterThan(hot.thermalStress);
  });

  it('drives G-LOC head droop and Max-Q tremor in pilot head kinematics', () => {
    const calm = createPilotHeadState();
    const gloc = createPilotHeadState();
    const tremor = createPilotHeadState();
    const base = {
      gLoad: 1,
      longAccelG: 0,
      bankRad: 0,
      rollCmd: 0,
      yawCmd: 0,
      alphaRad: 0.04,
      betaRad: 0,
      buffet: 0,
      rotorTurbulence: 0,
      targetGlanceYaw: 0,
      targetHeadLookYaw: 0,
      targetHeadLookPitch: 0,
      dt: 1 / 120,
      simTime: 1,
    };
    for (let i = 0; i < 60; i++) {
      const t = i / 120;
      stepPilotHeadKinematics(calm, { ...base, simTime: t });
      stepPilotHeadKinematics(gloc, { ...base, simTime: t, glocActive: true });
      stepPilotHeadKinematics(tremor, { ...base, simTime: t, maxQFactor: 0.95, reentryHeatFactor: 0.85 });
    }
    expect(gloc.glocDroop).toBeGreaterThan(0.5);
    expect(gloc.rotX).toBeLessThan(calm.rotX - 0.05);
    expect(Math.abs(tremor.camX) + Math.abs(tremor.camY) + Math.abs(tremor.rotX)).toBeGreaterThan(
      Math.abs(calm.camX) + Math.abs(calm.camY) + Math.abs(calm.rotX)
    );
  });

  it('drops motorSteadiness to 0.25 on G-LOC, recovers smoothly over ~1.6s post-wake, and dips on fatigue or thermal stress', () => {
    const p = createPilotPhysiologyState();
    expect(p.motorSteadiness).toBe(1);

    // Drive into G-LOC via sustained extreme +13 g unbraced pull
    let woke = false;
    let entered = false;
    for (let i = 0; i < 600 && !entered; i++) {
      stepPilotPhysiology(p, { dt: 1 / 60, gLoad: 13.0, bankRad: 0, aglM: 400, decohered: false });
      if (p.glocActive) entered = true;
    }
    expect(entered).toBe(true);
    expect(p.motorSteadiness).toBeCloseTo(0.25, 3);

    // Unload until wake-up
    for (let i = 0; i < 600 && !woke; i++) {
      stepPilotPhysiology(p, { dt: 1 / 60, gLoad: 1.0, bankRad: 0, aglM: 400, decohered: false });
      if (!p.glocActive) woke = true;
    }
    expect(woke).toBe(true);
    const wakeSteadiness = p.motorSteadiness;
    expect(wakeSteadiness).toBeLessThan(0.35);

    // Mid-recovery (~0.8s post-wake) should be smoothly between 0.35 and 0.8
    for (let i = 0; i < 48; i++) {
      stepPilotPhysiology(p, { dt: 1 / 60, gLoad: 1.0, bankRad: 0, aglM: 400, decohered: false });
    }
    expect(p.motorSteadiness).toBeGreaterThan(0.45);
    expect(p.motorSteadiness).toBeLessThan(0.8);

    // After ~1.6s total post-wake, recovered near 1.0
    for (let i = 0; i < 60; i++) {
      stepPilotPhysiology(p, { dt: 1 / 60, gLoad: 1.0, bankRad: 0, aglM: 400, decohered: false });
    }
    expect(p.motorSteadiness).toBeGreaterThan(0.98);

    // Fatigue dip (stamina < 0.25)
    const tired = createPilotPhysiologyState();
    for (let i = 0; i < 120; i++) {
      tired.stamina = 0.05;
      stepPilotPhysiology(tired, { dt: 1 / 120, gLoad: 1.0, bankRad: 0, aglM: 300, decohered: false });
    }
    expect(tired.motorSteadiness).toBeLessThan(0.9);

    // Thermal dip (thermalStress > 0.7)
    const overheated = createPilotPhysiologyState();
    for (let i = 0; i < 120; i++) {
      overheated.thermalStress = 0.95;
      stepPilotPhysiology(overheated, {
        dt: 1 / 120,
        gLoad: 1.0,
        bankRad: 0,
        aglM: 300,
        decohered: false,
        reentryHeatFactor: 0.9,
      });
    }
    expect(overheated.motorSteadiness).toBeLessThan(0.9);
  });

  it('produces rhythmic ~2.5s AGSM Valsalva breathing pulses and elevated exosphere breathing/HR near Karman', () => {
    const agsm = createPilotPhysiologyState();
    const samples: number[] = [];
    for (let i = 0; i < 500; i++) {
      stepPilotPhysiology(agsm, {
        dt: 0.01,
        gLoad: 6.5,
        bankRad: 0,
        aglM: 300,
        decohered: false,
        agsmBrace: true,
      });
      samples.push(agsm.breathRateHz);
    }
    // Check that breathing oscillates clearly (peak significantly exceeds trough) across ~2.5s cadence
    expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(0.2);

    const low = createPilotPhysiologyState();
    const exo = createPilotPhysiologyState();
    for (let i = 0; i < 360; i++) {
      stepPilotPhysiology(low, {
        dt: 1 / 60,
        gLoad: 1.0,
        bankRad: 0,
        aglM: 300,
        altitudeM: 300,
        karmanAltitudeM: 1200,
        decohered: false,
      });
      stepPilotPhysiology(exo, {
        dt: 1 / 60,
        gLoad: 1.0,
        bankRad: 0,
        aglM: 1350,
        altitudeM: 1350,
        karmanAltitudeM: 1200,
        decohered: false,
      });
    }
    expect(exo.heartRateBpm).toBeGreaterThan(low.heartRateBpm + 8);
    expect(exo.breathRateHz).toBeGreaterThan(low.breathRateHz + 0.08);
  });

  it('drives sustained turn-apex look-ahead yaw and ALOC wake-up head jolt in headKinematics', () => {
    const straight = createPilotHeadState();
    const turning = createPilotHeadState();
    const base = {
      gLoad: 2.0,
      longAccelG: 0,
      bankRad: 0,
      rollCmd: 0,
      yawCmd: 0,
      alphaRad: 0.04,
      betaRad: 0,
      buffet: 0,
      rotorTurbulence: 0,
      targetGlanceYaw: 0,
      targetHeadLookYaw: 0,
      targetHeadLookPitch: 0,
      dt: 1 / 120,
      simTime: 0,
    };
    for (let i = 0; i < 180; i++) {
      const t = i / 120;
      stepPilotHeadKinematics(straight, { ...base, simTime: t, bankRad: 0 });
      stepPilotHeadKinematics(turning, { ...base, simTime: t, bankRad: 0.95 });
    }
    // Sustained right bank produces non-zero turn-apex look-ahead yaw & pitch distinct from straight flight
    expect(Math.abs(turning.rotY - straight.rotY)).toBeGreaterThan(0.02);

    // ALOC wake-up head jolt triggers on glocActive: true -> false transition
    const wake = createPilotHeadState();
    for (let i = 0; i < 60; i++) {
      stepPilotHeadKinematics(wake, { ...base, simTime: i / 120, glocActive: true });
    }
    const droopRotX = wake.rotX;
    for (let i = 0; i < 18; i++) {
      stepPilotHeadKinematics(wake, { ...base, simTime: (60 + i) / 120, glocActive: false });
    }
    expect(wake.rotX).toBeGreaterThan(droopRotX + 0.04);
  });
});
