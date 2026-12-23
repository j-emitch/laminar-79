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
});
