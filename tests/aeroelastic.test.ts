import { describe, expect, it } from 'vitest';
import {
  computePrandtlGlauertFactor,
  computeSpeedOfSound,
  createAeroelasticWingState,
  stepAeroelasticWings,
  stepTailDownwashLag,
} from '../src/sim/aeroelastic';
import { BladeElementAero, CoandaRadialAero, PlasmaSheathAero } from '../src/sim/aero';
import { FluidSimEngine } from '../src/sim/engine';
import { FlowField } from '../src/sim/flowField';
import { qFromAxisAngle, vec3 } from '../src/sim/math';
import type { AircraftState, FlowSample } from '../src/sim/types';

function spawnTestSolDrifter(): AircraftState {
  const sim = new FluidSimEngine(79);
  sim.initWorld({
    encounterId: 'test_aeroelastic',
    title: 'Aeroelastic Lab',
    subtitle: '',
    bpm: 120,
    shearLayers: [],
    thermals: [],
    spawns: [
      {
        id: 'player',
        name: 'Sol-Drifter',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: vec3(0, 240, 0),
        vel: vec3(0, 0, -70),
      },
    ],
  });
  return sim.getPlayer() as AircraftState;
}

function makeCalmFlow(): FlowSample {
  return {
    velocity: vec3(0, 0, 0),
    density: 1.225,
    turbulence: 0,
    shearProximity: 0,
    shearDeltaU: 0,
    thermalUpdraft: 0,
    wakeUpwash: 0,
    wakeCoreHazard: 0,
    wakeOwnerId: null,
    terrainAgl: 240,
  };
}

describe('Item 1 — Per-Strip Asymmetric Stall, Prandtl-Glauert Mach, Downwash Lag & Aeroelastic Wing Flex', () => {
  it('1. Ideal-gas speed of sound increases physically with climate OAT (-6°C Alpine < +15°C ISA < +42°C Sahara)', () => {
    const aAlpine = computeSpeedOfSound(-6);
    const aIsa = computeSpeedOfSound(15);
    const aSahara = computeSpeedOfSound(42);
    expect(aAlpine).toBeCloseTo(327.6, 0);
    expect(aIsa).toBeCloseTo(340.3, 0);
    expect(aSahara).toBeCloseTo(355.9, 0);
    expect(aAlpine).toBeLessThan(aIsa);
    expect(aIsa).toBeLessThan(aSahara);
  });

  it('2. Prandtl-Glauert compressibility factor rises monotonically with Mach and saturates safely below transonic singularity', () => {
    const pg0 = computePrandtlGlauertFactor(0);
    const pg03 = computePrandtlGlauertFactor(0.3);
    const pg06 = computePrandtlGlauertFactor(0.6);
    const pg095 = computePrandtlGlauertFactor(0.95);
    expect(pg0).toBeCloseTo(1.0, 5);
    expect(pg03).toBeCloseTo(1 / Math.sqrt(1 - 0.09), 4);
    expect(pg06).toBeCloseTo(1 / Math.sqrt(1 - 0.36), 4);
    expect(pg03).toBeGreaterThan(pg0);
    expect(pg06).toBeGreaterThan(pg03);
    expect(Number.isFinite(pg095)).toBe(true);
    expect(pg095).toBeLessThanOrEqual(1.6);
  });

  it('3. Convective wing-to-tail downwash follows tau = l_t / V lag toward eps_inf = 2*Cl/(pi*AR)', () => {
    const epsTarget = (2 * 1.0) / (Math.PI * 6.5);
    const afterOneTau = stepTailDownwashLag(0, 1.0, 6.5, 4.45, 75, 4.45 / 75);
    // Exact 1-tau exponential response = (1 - 1/e) * target ≈ 0.6321 * target
    expect(afterOneTau).toBeCloseTo(epsTarget * (1 - Math.exp(-1)), 4);
    expect(afterOneTau).toBeLessThan(epsTarget);
  });

  it('4. Independent per-strip Goman-Khrabrov stall triggers authentic asymmetric wing-drop under sideslip or wingtip vortex', () => {
    const craft = spawnTestSolDrifter();
    const aero = new BladeElementAero();
    const field = new FlowField();
    const flow = makeCalmFlow();

    // 4a. Sub-stall right sideslip (alpha ≈ 3.4°, beta ≈ +5.3°): stabilizing dihedral rolls LEFT (+torqueBody.z)
    craft.pos = vec3(0, 240, 0);
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.06);
    craft.vel = vec3(6.5, 0, -70.0);
    craft.omega = vec3(0, 0, 0);
    craft.controls.pitch = 0;
    craft.controls.roll = 0;
    craft.controls.yaw = 0;
    craft.controls.governorActive = false;
    craft._gkSeparationX = 1.0;
    craft._stripSeparationX = [1, 1, 1, 1, 1, 1];
    craft._stripPrevAlpha = Array(6).fill(0.06);
    const subStallWrench = aero.computeWrench(craft, field, flow, 1 / 120, 0);
    expect(subStallWrench.torqueBody.z).toBeGreaterThan(0);

    // 4b. High-AoA right sideslip post-stall departure (alpha ≈ 18.9°, gentle right sideslip beta ≈ +5.3°):
    // windward right wing plunges past Cl_max while port wing remains near peak lift -> authentic right wing-drop (-torqueBody.z)!
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.33);
    craft.vel = vec3(6.5, 0, -70.0);
    craft.omega = vec3(0, 0, 0);
    craft._gkSeparationX = 1.0;
    craft._stripSeparationX = [1, 1, 1, 1, 1, 1];
    craft._stripPrevAlpha = Array(6).fill(0.33);

    let lastWrench = aero.computeWrench(craft, field, flow, 1 / 120, 0);
    for (let i = 1; i <= 90; i++) {
      lastWrench = aero.computeWrench(craft, field, flow, 1 / 120, i / 120);
    }

    // Windward right wing separates deeper than port wing -> right wing drops (-torqueBody.z)!
    expect(lastWrench.rightWingSepX).toBeLessThan(lastWrench.leftWingSepX - 0.12);
    expect(lastWrench.torqueBody.z).toBeLessThan(0);

    // Also verify rival vortex core hitting ONLY starboard wingtip causes asymmetric separation
    const craft2 = spawnTestSolDrifter();
    const vortexField = new FlowField();
    // Shed a strong rival vortex positioned just outboard of the starboard wingtip (+X = +5.6m) inducing sharp local upwash on right tip!
    vortexField.emitVortexSegment('rival_1', vec3(5.8, 240, -15), vec3(5.8, 240, 15), -380, 1.4, 8);
    craft2.pos = vec3(0, 240, 0);
    craft2.quat = qFromAxisAngle(vec3(1, 0, 0), 0.24);
    craft2.vel = vec3(0, 0, -68);
    craft2.omega = vec3(0, 0, 0);
    craft2.controls.governorActive = false;
    craft2._stripSeparationX = [1, 1, 1, 1, 1, 1];
    craft2._stripPrevAlpha = Array(6).fill(0.24);

    let wVortex = aero.computeWrench(craft2, vortexField, flow, 1 / 120, 0);
    for (let i = 1; i <= 45; i++) {
      wVortex = aero.computeWrench(craft2, vortexField, flow, 1 / 120, i / 120);
    }
    expect(Math.abs(wVortex.leftWingSepX - wVortex.rightWingSepX)).toBeGreaterThan(0.05);
  });

  it('5. Aeroelastic cantilever wing flexes UP under positive lift, DOWN under negative lift, and flutters in stall', () => {
    const state = createAeroelasticWingState();
    let out = stepAeroelasticWings(state, 'sol_drifter', 18000, 18000, 1, 1, 3200, 0, 1 / 120, 0);
    for (let i = 1; i <= 120; i++) {
      out = stepAeroelasticWings(state, 'sol_drifter', 24000, 12000, 1, 0.35, 3200, 0.2, 1 / 120, i / 120);
    }
    expect(out.bendLeftRad).toBeGreaterThan(0.05);
    expect(out.bendRightRad).toBeGreaterThan(0.02);
    expect(out.bendLeftRad).toBeGreaterThan(out.bendRightRad); // Asymmetric lift => asymmetric flex!

    // Stalled starboard wing produces larger aeroelastic buffet flutter envelope than attached port wing
    let maxFlutL = 0;
    let maxFlutR = 0;
    for (let i = 121; i <= 200; i++) {
      const s = stepAeroelasticWings(state, 'sol_drifter', 24000, 12000, 1.0, 0.2, 3200, 0, 1 / 120, i / 120);
      maxFlutL = Math.max(maxFlutL, Math.abs(s.flutterLeftRad));
      maxFlutR = Math.max(maxFlutR, Math.abs(s.flutterRightRad));
    }
    expect(maxFlutR).toBeGreaterThan(maxFlutL * 4);

    // Negative G pushover bends wings downward (< 0)
    for (let i = 201; i <= 340; i++) {
      out = stepAeroelasticWings(state, 'sol_drifter', -16000, -16000, 1, 1, 3200, 0, 1 / 120, i / 120);
    }
    expect(out.bendLeftRad).toBeLessThan(-0.03);
    expect(out.bendRightRad).toBeLessThan(-0.03);
    expect(Number.isFinite(out.bendLeftRad)).toBe(true);
    expect(Number.isFinite(out.flutterRightRad)).toBe(true);
    // Strict zero-GC identity: stepAeroelasticWings mutates & returns state in place!
    expect(out).toBe(state);

    // NaN/Inf resilience: invalid inputs must never poison state
    const safeOut = stepAeroelasticWings(
      state,
      'sol_drifter',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN
    );
    expect(Number.isFinite(safeOut.bendLeftRad)).toBe(true);
    expect(Number.isFinite(safeOut.bendRightRad)).toBe(true);
    expect(Number.isFinite(safeOut.flutterLeftRad)).toBe(true);
    expect(Number.isFinite(safeOut.flutterRightRad)).toBe(true);
  });

  it('6. Tier 2 CoandaRadialAero maps starboard (1,2,3) vs port (5,6,7) symmetrically in straight flight and asymmetrically under slide', () => {
    const sim = new FluidSimEngine(79);
    sim.initWorld({
      encounterId: 'test_t2_coanda',
      title: 'T2 Coanda Lab',
      subtitle: '',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      spawns: [
        {
          id: 'player',
          name: 'Velvet Saucer',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: true,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: vec3(0, 240, 0),
          vel: vec3(0, 0, -72),
        },
      ],
    });
    const craft = sim.getPlayer() as AircraftState;
    // Verify frame-0 trimmed telemetry is populated immediately on spawn
    expect(craft.aero.machNumber).toBeGreaterThan(0.15);
    expect(craft.aero.speedOfSound).toBeGreaterThan(300);

    const aero = new CoandaRadialAero();
    const field = new FlowField();
    const flow = makeCalmFlow();

    // Pure symmetric forward flight -> starboard (1,2,3) and port (5,6,7) must stay symmetric!
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.16);
    craft.vel = vec3(0, 0, -85);
    craft.controls.throttle = 0.2;
    craft.controls.yaw = 0;
    craft.controls.roll = 0;
    let wSym = aero.computeWrench(craft, field, flow, 1 / 120, 0);
    for (let i = 1; i <= 40; i++) {
      wSym = aero.computeWrench(craft, field, flow, 1 / 120, i / 120);
    }
    expect(Math.abs(wSym.leftWingSepX - wSym.rightWingSepX)).toBeLessThan(0.01);

    // Strong right sideslip + high AoA at low blowing -> windward starboard rim (1,2,3) exceeds
    // Coanda blowing detachment threshold while leeward port rim (5,6,7) stays attached!
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.32);
    craft.vel = vec3(75, 0, -55);
    craft.controls.throttle = 0.08;
    let wSlip = aero.computeWrench(craft, field, flow, 1 / 120, 0);
    for (let i = 1; i <= 50; i++) {
      wSlip = aero.computeWrench(craft, field, flow, 1 / 120, i / 120);
    }
    expect(wSlip.rightWingSepX).toBeLessThan(wSlip.leftWingSepX - 0.15);
  });

  it('7. Tier 3 PlasmaSheathAero applies physically consistent signs for beta & wake upwash on separation and wing bending', () => {
    const sim = new FluidSimEngine(79);
    sim.initWorld({
      encounterId: 'test_t3_stardust',
      title: 'T3 Stardust Lab',
      subtitle: '',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      spawns: [
        {
          id: 'player',
          name: 'Stardust',
          isPlayer: true,
          tier: 'stardust',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: vec3(0, 240, 0),
          vel: vec3(0, 0, -80),
        },
      ],
    });
    const craft = sim.getPlayer() as AircraftState;
    const aero = new PlasmaSheathAero();
    const vortexField = new FlowField();
    const flow = makeCalmFlow();

    // Place strong rival vortex outboard of starboard tip (+X = +6.5m) with negative gamma -> strong UPWASH on starboard tip!
    vortexField.emitVortexSegment('rival_1', vec3(6.5, 240, -18), vec3(6.5, 240, 18), -450, 1.5, 8);
    craft.pos = vec3(0, 240, 0);
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.22);
    craft.vel = vec3(8, 0, -78); // Right sideslip (beta > 0) + starboard tip upwash
    craft.controls.roll = 0;
    craft.controls.yaw = 0;
    craft._aeroelastic = createAeroelasticWingState();

    let w = aero.computeWrench(craft, vortexField, flow, 1 / 120, 0);
    for (let i = 1; i <= 60; i++) {
      w = aero.computeWrench(craft, vortexField, flow, 1 / 120, i / 120);
    }
    // Starboard tip experiences higher AoA -> lower separation AND higher upward bending than port!
    expect(w.rightWingSepX).toBeLessThan(w.leftWingSepX);
    expect(w.wingBendRightRad).toBeGreaterThan(w.wingBendLeftRad);
  });
});
