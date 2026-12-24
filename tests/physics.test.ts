import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import {
  createAeroModel,
  evaluateAirfoilPolar,
  gomanKhrabrovStaticX0,
  stepGomanKhrabrov,
} from '../src/sim/aero';
import { ClimateField, getClimatePreset } from '../src/sim/climate';
import {
  createEmptyRawKeys,
  createInitialControlState,
  updateControlLaw,
} from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, GRAVITY } from '../src/sim/engine';
import { FlowField } from '../src/sim/flowField';
import { GravityField, getDefaultSystem } from '../src/sim/gravity';
import { qFromAxisAngle, vLen, vec3 } from '../src/sim/math';
import { spawnHarmonicDisc, stepHarmonicDiscs } from '../src/sim/projectiles';
import { computeWieselsbergerFactor, getTerrainPreset, TerrainField } from '../src/sim/terrain';
import type { CraftTierId, CraftUpgrades, RawKeyState } from '../src/sim/types';

const BASE_UPGRADES: CraftUpgrades = {
  governorStripped: true,
  counterRotatingRotor: false,
  harmonicCapacitor: false,
  vortexSculptor: false,
};

describe('LAMINAR // 79 — Scientific Fluid Mechanics Verification Suite', () => {
  it('1. Airfoil polar matches finite-wing lift slope, induced drag, and Viterna post-stall drop', () => {
    const p0 = evaluateAirfoilPolar(0, 1.0, 0.2, 4.9, 0.022, 6.5, 0.82);
    const p8 = evaluateAirfoilPolar((8 * Math.PI) / 180, 1.0, 0.2, 4.9, 0.022, 6.5, 0.82);
    const pStalled = evaluateAirfoilPolar((26 * Math.PI) / 180, 0.08, 0.2, 4.9, 0.022, 6.5, 0.82);

    expect(p0.cl).toBeCloseTo(0.2, 2);
    expect(p8.cl).toBeGreaterThan(0.8);
    // Induced drag must grow quadratically with Cl: Cd(8 deg) > Cd(0 deg)
    const expectedIndDelta = (p8.cl ** 2 - p0.cl ** 2) / (Math.PI * 0.82 * 6.5);
    expect(p8.cd - p0.cd).toBeCloseTo(expectedIndDelta, 2);
    // Separated post-stall drag spikes sharply and lift drops below attached linear extrapolation
    expect(pStalled.cd).toBeGreaterThan(p8.cd * 4);
    expect(pStalled.cl).toBeLessThan(1.1);
  });

  it('2. Goman-Khrabrov dynamic stall exhibits real lift overshoot and Cl-alpha hysteresis loop', () => {
    let x = 1.0;
    const dt = FIXED_DT;
    const upClAt17Deg: number[] = [];
    const downClAt17Deg: number[] = [];

    // Ramp alpha rapidly from 0 deg -> 24 deg in 0.28s, then back down to 0 deg
    const totalUpSteps = Math.round(0.28 / dt);
    const maxAlpha = (24 * Math.PI) / 180;
    const rate = maxAlpha / 0.28;

    for (let i = 0; i <= totalUpSteps; i++) {
      const alpha = (i / totalUpSteps) * maxAlpha;
      x = stepGomanKhrabrov(x, alpha, rate, dt);
      if (Math.abs(alpha - (17 * Math.PI) / 180) < 0.008) {
        upClAt17Deg.push(evaluateAirfoilPolar(alpha, x, 0.2, 4.9, 0.022, 6.5).cl);
      }
    }

    // Hold briefly at deep stall so separation completes
    for (let i = 0; i < 30; i++) {
      x = stepGomanKhrabrov(x, maxAlpha, 0, dt);
    }

    for (let i = totalUpSteps; i >= 0; i--) {
      const alpha = (i / totalUpSteps) * maxAlpha;
      x = stepGomanKhrabrov(x, alpha, -rate, dt);
      if (Math.abs(alpha - (17 * Math.PI) / 180) < 0.008) {
        downClAt17Deg.push(evaluateAirfoilPolar(alpha, x, 0.2, 4.9, 0.022, 6.5).cl);
      }
    }

    const staticX17 = gomanKhrabrovStaticX0((17 * Math.PI) / 180);
    const staticCl17 = evaluateAirfoilPolar((17 * Math.PI) / 180, staticX17, 0.2, 4.9, 0.022, 6.5).cl;

    expect(upClAt17Deg.length).toBeGreaterThan(0);
    expect(downClAt17Deg.length).toBeGreaterThan(0);
    // Dynamic pitch-up overshoots static Cl at 17 deg!
    expect(upClAt17Deg[0]).toBeGreaterThan(staticCl17 + 0.25);
    // Downstroke reattachment lags behind upstroke -> genuine hysteresis loop!
    expect(upClAt17Deg[0] - downClAt17Deg[0]).toBeGreaterThan(0.35);
  });

  it('3. Tier 1 Sol-Drifter exhibits stable trimmed cruise and classical phugoid oscillation', () => {
    const sim = new FluidSimEngine(42);
    sim.initWorld({
      encounterId: 'test_phugoid',
      title: 'Phugoid Lab',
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
          upgrades: BASE_UPGRADES,
          pos: vec3(0, 420, 0),
          vel: vec3(0, 0, -72), // Perturbed slightly from trim speed to excite phugoid
        },
      ],
    });

    const player = sim.getPlayer()!;
    const cruiseThrottle = 0.24; // Low cruise throttle near equilibrium drag
    player.controls.throttle = cruiseThrottle;
    const emptyKeys = createEmptyRawKeys();

    const speeds: number[] = [];
    const altitudes: number[] = [];
    // Simulate 38 seconds hands-off at fixed cruise throttle to verify classical powered phugoid
    const steps = 38 * 120;
    for (let i = 0; i < steps; i++) {
      player.controls.throttle = cruiseThrottle;
      sim.step({ player: emptyKeys }, FIXED_DT);
      if (i % 12 === 0) {
        speeds.push(player.aero.airspeed);
        altitudes.push(player.pos.y);
      }
    }

    // Must remain flying cleanly (no tumbling, no crashing into ground)
    expect(player.pos.y).toBeGreaterThan(100);
    expect(Math.abs(player.aero.alpha)).toBeLessThan(0.28);
    expect(player.aero.airspeed).toBeGreaterThan(35);
    expect(player.aero.airspeed).toBeLessThan(140);

    // Verify oscillatory altitude/speed phugoid exchange exists and is bounded
    const maxAlt = Math.max(...altitudes);
    const minAlt = Math.min(...altitudes);
    expect(maxAlt - minAlt).toBeGreaterThan(5);
    expect(maxAlt - minAlt).toBeLessThan(320);

    // Classical Lanchester period sanity check T_p = pi*sqrt(2)*V/g (~25-40s for V ~ 60-85 m/s)
    const meanV = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    const theoreticalTp = (Math.PI * Math.SQRT2 * meanV) / GRAVITY;
    expect(theoreticalTp).toBeGreaterThan(18);
    expect(theoreticalTp).toBeLessThan(55);
  });

  it('4. Dynamic soaring across a disco shear layer harvests genuine air-relative specific energy', () => {
    const sim = new FluidSimEngine(79);
    sim.initWorld({
      encounterId: 'test_soar',
      title: 'Shear Lab',
      subtitle: '',
      bpm: 120,
      shearLayers: [
        {
          id: 'disco_floor_1',
          altitude: 260,
          thickness: 14,
          upperWind: vec3(0, 0, +34), // Strong headwind along +Z for craft flying toward -Z!
          lowerWind: vec3(0, 0, -10), // Mild tailwind below floor
          radius: 1200,
          centerX: 0,
          centerZ: 0,
          phaseOffset: 0,
        },
      ],
      thermals: [],
      spawns: [
        {
          id: 'player',
          name: 'Sol-Drifter',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: vec3(0, 232, 0), // Start just below disco shear floor
          vel: vec3(0, 14, -75), // Climbing up into the strong upper headwind!
        },
      ],
    });

    const player = sim.getPlayer()!;
    player.controls.throttle = 0.05; // Engine at idle so energy gain MUST come from wind shear!
    const initialSpecificEnergy =
      player.pos.y + (player.aero.airspeed * player.aero.airspeed) / (2 * GRAVITY);

    const climbKeys: RawKeyState = { ...createEmptyRawKeys(), pitchUp: true };
    for (let i = 0; i < 240; i++) {
      // Climb gently across y = 260 shear floor
      sim.step({ player: i < 45 ? climbKeys : createEmptyRawKeys() }, FIXED_DT);
    }

    expect(player.pos.y).toBeGreaterThan(265);
    const finalSpecificEnergy = player.aero.specificEnergy;
    // Crossing into a 44 m/s headwind shear adds massive airspeed energy even at idle throttle!
    expect(finalSpecificEnergy - initialSpecificEnergy).toBeGreaterThan(150);
  });

  it('5. Biot-Savart Lamb-Oseen wake vortex creates outboard upwash, inboard downwash, and induced roll', () => {
    const field = new FlowField();
    field.reset([], [], false);

    // Emit a right-wingtip vortex segment trailing from z = 0 to z = +40 with +Gamma = +90 m^2/s
    field.emitVortexSegment('rival', vec3(5, 200, 0), vec3(5, 200, 40), 90, 2.0, 20);

    // Outboard right (+X = 11, 6m outside tip): should feel UPWASH (+Y)!
    const outboard = field.sample(vec3(11, 200, 20), 1.0);
    // Inboard (-X = -1, 6m inside tip): should feel DOWNWASH (-Y)!
    const inboard = field.sample(vec3(-1, 200, 20), 1.0);
    // Exactly at core axis (x=5, y=200): Lamb-Oseen regularization must be finite and near zero (no singularity!)
    const core = field.sample(vec3(5, 200, 20), 1.0);

    expect(outboard.velocity.y).toBeGreaterThan(1.5);
    expect(inboard.velocity.y).toBeLessThan(-1.5);
    expect(Number.isFinite(core.velocity.y)).toBe(true);
    expect(Math.abs(core.velocity.y)).toBeLessThan(0.5);
    expect(core.wakeCoreHazard).toBeGreaterThan(0.5);

    // Flying a Sol-Drifter with one wing clipping the vortex induces real asymmetric roll!
    const sim = new FluidSimEngine(101);
    sim.initWorld({
      encounterId: 'test_wake',
      title: 'Wake Lab',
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
          upgrades: BASE_UPGRADES,
          pos: vec3(2.5, 200, 20), // Right wingtip sits right across x = +5 vortex!
          vel: vec3(0, 0, -70),
        },
      ],
    });
    sim.flowField.emitVortexSegment('rival', vec3(5, 200, -40), vec3(5, 200, 60), 120, 2.2, 20);
    for (let i = 0; i < 30; i++) {
      sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    }
    const player = sim.getPlayer()!;
    expect(Math.abs(player.omega.z)).toBeGreaterThan(0.08);
  });

  it('6. Tier 2 Velvet Saucer exhibits holonomic Coanda slide and Avrocar gyroscopic precession (cancelled by upgrade)', () => {
    const runSaucer = (counterRotatingRotor: boolean, keys: RawKeyState) => {
      const sim = new FluidSimEngine(77);
      sim.initWorld({
        encounterId: 'test_saucer',
        title: 'Saucer Lab',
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
            upgrades: { ...BASE_UPGRADES, counterRotatingRotor },
            pos: vec3(0, 300, 0),
            vel: vec3(0, 0, -50),
          },
        ],
      });
      for (let i = 0; i < 60; i++) {
        sim.step({ player: keys }, FIXED_DT);
      }
      return sim.getPlayer()!;
    };

    // Holonomic lateral slide via E (yawRight) moves craft toward +X without requiring roll!
    const slider = runSaucer(true, { ...createEmptyRawKeys(), yawRight: true });
    expect(slider.vel.x).toBeGreaterThan(1.5);
    expect(slider.aero.coandaSectors.length).toBe(8);

    // Pitch-up with single turborotor triggers real Avrocar gyroscopic roll precession!
    const stockPitch = runSaucer(false, { ...createEmptyRawKeys(), pitchUp: true });
    const upgradedPitch = runSaucer(true, { ...createEmptyRawKeys(), pitchUp: true });
    expect(Math.abs(stockPitch.omega.z)).toBeGreaterThan(Math.abs(upgradedPitch.omega.z) + 0.05);
  });

  it('7. Tier 3 Stardust Plasma-Sheath suppresses drag and sculpts neon vortex rings on Space', () => {
    const sim = new FluidSimEngine(99);
    sim.initWorld({
      encounterId: 'test_stardust',
      title: 'Stardust Lab',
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
          upgrades: { ...BASE_UPGRADES, vortexSculptor: true },
          pos: vec3(0, 320, 0),
          vel: vec3(0, 0, -95),
        },
      ],
    });

    const sigKeys: RawKeyState = { ...createEmptyRawKeys(), signature: true };
    for (let i = 0; i < 40; i++) {
      sim.step({ player: sigKeys }, FIXED_DT);
    }

    const ringSegments = sim.flowField.segments.filter((s) => s.isRing);
    expect(ringSegments.length).toBeGreaterThanOrEqual(4);
    expect(sim.getPlayer()!.aero.separationX).toBeGreaterThan(0.8);
  });

  it('8. Fluid-integrated retro-UFO Harmonic Discs curve via Magnus spin and bend across wind shear', () => {
    const field = new FlowField();
    field.reset(
      [
        {
          id: 'crosswind_floor',
          altitude: 200,
          thickness: 10,
          upperWind: vec3(45, 0, 0), // Strong +X crosswind above y = 200
          lowerWind: vec3(0, 0, 0),
          radius: 1000,
          centerX: 0,
          centerZ: 0,
          phaseOffset: 0,
        },
      ],
      [],
      false
    );

    const sim = new FluidSimEngine(54);
    sim.initWorld({
      encounterId: 'test_disc',
      title: 'Disc Lab',
      subtitle: '',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      spawns: [
        {
          id: 'player',
          name: 'Shooter',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: vec3(0, 230, 0),
          vel: vec3(0, 0, -70),
        },
      ],
    });
    const shooter = sim.getPlayer()!;
    shooter.controls.roll = 0.8; // Put right-bank spin on disc!
    const disc = spawnHarmonicDisc(shooter, true);
    const discs = [disc];

    for (let i = 0; i < 120; i++) {
      stepHarmonicDiscs(discs, [], field, FIXED_DT, i * FIXED_DT);
    }

    // Disc fired straight along -Z should curve substantially in X due to Magnus spin + crosswind shear!
    expect(Math.abs(disc.pos.x)).toBeGreaterThan(4.0);
    expect(disc.overdrive).toBe(true);
  });

  it('9. Shared Control-Law detects rapid A-D-A Wing-Rock Honor Salute and eases smoothly', () => {
    const ctrl = createInitialControlState(true);
    let saluteDetected = false;

    // Sequence: A (0.15s) -> D (0.15s) -> A (0.15s)
    const phases: Array<Partial<RawKeyState>> = [
      { rollLeft: true },
      { rollRight: true },
      { rollLeft: true },
    ];
    for (const p of phases) {
      const keys = { ...createEmptyRawKeys(), ...p };
      for (let i = 0; i < 18; i++) {
        updateControlLaw(ctrl, keys, FIXED_DT, 'sol_drifter', 2500, 0, 1, false);
        if (ctrl.wingRockSalutePulse) saluteDetected = true;
      }
    }

    expect(saluteDetected).toBe(true);
    // Smooth release returns toward 0
    for (let i = 0; i < 30; i++) {
      updateControlLaw(ctrl, createEmptyRawKeys(), FIXED_DT, 'sol_drifter', 2500, 0, 1, false);
    }
    expect(Math.abs(ctrl.roll)).toBeLessThan(0.15);
  });

  it('10. Tier 3 Stardust remains strictly finite & physically bounded during 5s sustained Space Vortex Sculpting + high-G pitch', () => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'test_stardust_stability',
      title: 'Stardust Stress',
      subtitle: '',
      bpm: 124,
      shearLayers: [
        {
          id: 'gh_floor',
          altitude: 270,
          thickness: 16,
          upperWind: vec3(34, 0, 20),
          lowerWind: vec3(-22, 0, -14),
          radius: 1550,
          centerX: 0,
          centerZ: 0,
          phaseOffset: 0,
        },
      ],
      thermals: [],
      skylabActive: true,
      spawns: [
        {
          id: 'player',
          name: 'Stardust',
          isPlayer: true,
          tier: 'stardust',
          upgrades: { ...BASE_UPGRADES, vortexSculptor: true },
          pos: vec3(0, 295, 200),
          vel: vec3(0, 0, -105),
        },
      ],
    });

    const player = sim.getPlayer()!;
    player.controls.throttle = 1.0;
    const hardManeuver: RawKeyState = {
      ...createEmptyRawKeys(),
      signature: true,
      pitchUp: true,
      rollRight: true,
      throttleUp: true,
    };

    // Simulate 5 full seconds (600 steps) of max-stress vortex sculpting + hard pitch/roll!
    for (let i = 0; i < 600; i++) {
      sim.step({ player: hardManeuver }, FIXED_DT);
      expect(Number.isFinite(player.aero.airspeed)).toBe(true);
      expect(Number.isFinite(player.pos.y)).toBe(true);
      expect(Number.isFinite(player.aero.alpha)).toBe(true);
    }

    // Transonic wave-drag & orthogonal lift vector keep airspeed fast yet physically bounded!
    expect(player.aero.airspeed).toBeGreaterThan(40);
    expect(player.aero.airspeed).toBeLessThan(225);
  });

  it('11. Physical Pitch Trim (T/G) biases aerodynamic pitch authority and B auto-trims for level flight', () => {
    const runTrim = (trimKey: 'trimUp' | 'trimDown') => {
      const sim = new FluidSimEngine(79);
      sim.initWorld({
        encounterId: 'test_trim',
        title: 'Trim Lab',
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
            upgrades: BASE_UPGRADES,
            pos: vec3(0, 300, 0),
            vel: vec3(0, 0, -76),
            autoTrim: true,
          },
        ],
      });
      const player = sim.getPlayer()!;
      const startTrim = player.controls.trimPitch;
      const trimKeys: RawKeyState = { ...createEmptyRawKeys(), [trimKey]: true };

      // Hold trim key for 1.5s, then fly hands-off for 1.5s to verify real aerodynamic pitch response
      for (let i = 0; i < 180; i++) {
        sim.step({ player: trimKeys }, FIXED_DT);
      }
      const afterHoldTrim = player.controls.trimPitch;
      const afterHoldWheel = player.controls.trimWheelAngle;
      for (let i = 0; i < 180; i++) {
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      }
      return {
        startTrim,
        afterHoldTrim,
        afterHoldWheel,
        finalAlt: player.pos.y,
        finalVy: player.vel.y,
        sim,
        player,
      };
    };

    const upRun = runTrim('trimUp');
    const downRun = runTrim('trimDown');

    // T winds trim positive & climbs; G winds trim negative & dives
    expect(upRun.afterHoldTrim).toBeGreaterThan(upRun.startTrim + 0.35);
    expect(downRun.afterHoldTrim).toBeLessThan(downRun.startTrim - 0.35);
    expect(upRun.afterHoldWheel).toBeGreaterThan(downRun.afterHoldWheel + 5);
    expect(upRun.finalAlt).toBeGreaterThan(downRun.finalAlt + 18);

    // Deliberately wind trim far nose-up, then press B (trimReset) to solve 1-G equilibrium trim!
    upRun.player.controls.trimPitch = 0.88;
    upRun.sim.step({ player: { ...createEmptyRawKeys(), trimReset: true } }, FIXED_DT);
    expect(upRun.player.controls.trimPitch).toBeLessThan(0.45);
    expect(upRun.player.controls.trimPitch).toBeGreaterThan(-0.65);
  });

  it('12. Sol-Drifter 1979 Hydromechanical SAS Governor damps pitch/roll oscillations and levels wings (H toggles raw)', () => {
    const runDisturbance = (sasEnabled: boolean) => {
      const sim = new FluidSimEngine(79);
      sim.initWorld({
        encounterId: 'test_sas',
        title: 'SAS Lab',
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
            upgrades: { ...BASE_UPGRADES, governorStripped: !sasEnabled },
            pos: vec3(0, 320, 0),
            vel: vec3(0, 0, -76),
            autoTrim: true,
          },
        ],
      });
      const player = sim.getPlayer()!;
      // Inject a sharp pitch + roll PIO impulse
      player.omega = vec3(0.95, 0, 1.35);

      let rmsOmega = 0;
      let maxSasAuth = 0;
      const steps = 240; // 2.0s hands-off recovery
      for (let i = 0; i < steps; i++) {
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
        rmsOmega += player.omega.x * player.omega.x + player.omega.z * player.omega.z;
        maxSasAuth = Math.max(maxSasAuth, player.controls.sasAuthority);
      }
      const finalRate = Math.hypot(player.omega.x, player.omega.z);
      return { rmsOmega: Math.sqrt(rmsOmega / steps), finalRate, maxSasAuth, sim, player };
    };

    const sasOn = runDisturbance(true);
    const sasOff = runDisturbance(false);

    // SAS visibly engages and damps pitch/roll oscillation significantly better than raw
    expect(sasOn.maxSasAuth).toBeGreaterThan(0.3);
    expect(sasOff.maxSasAuth).toBe(0);
    expect(sasOn.rmsOmega).toBeLessThan(sasOff.rmsOmega * 0.78);
    expect(sasOn.finalRate).toBeLessThan(0.18);

    // Toggling H disengages SAS cleanly for raw flick authority
    sasOn.sim.step({ player: { ...createEmptyRawKeys(), toggleGovernor: true } }, FIXED_DT);
    expect(sasOn.player.controls.governorActive).toBe(false);
    expect(sasOn.player.controls.sasAuthority).toBe(0);
  });

  it('13. Act 00 (Laminar Calibration) spawns cleanly trimmed in level laminar flight and threads Gate 01 hands-off', () => {
    const cal = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    expect(cal.calibrationRings?.length).toBe(5);

    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: cal.id,
      title: cal.title,
      subtitle: cal.subtitle,
      bpm: cal.bpm,
      shearLayers: cal.shearLayers,
      thermals: cal.thermals,
      calibrationRings: cal.calibrationRings,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: { ...BASE_UPGRADES, governorStripped: false },
          pos: cal.playerSpawnPos,
          vel: cal.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });

    const player = sim.getPlayer()!;
    const spawnAlt = cal.playerSpawnPos.y;
    let maxAltDev = 0;
    let maxGDev = 0;

    // Fly 100% hands-off for 4.5 seconds (540 ticks) — throttle smoothly spools down to 0 N unpowered glide!
    for (let i = 0; i < 540; i++) {
      sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      maxAltDev = Math.max(maxAltDev, Math.abs(player.pos.y - spawnAlt));
      maxGDev = Math.max(maxGDev, Math.abs(player.aero.gLoad - 1.0));
    }

    // Smooth serene unpowered glide on spawn (no nose-dive, no stall, throttle spooled down cleanly)
    expect(player.controls.throttle).toBeLessThan(0.01);
    expect(maxAltDev).toBeLessThan(12.0);
    expect(maxGDev).toBeLessThan(0.25);
    expect(Math.abs(player.aero.alpha)).toBeLessThan(0.14);
    expect(player.aero.separationX).toBeGreaterThan(0.95);
    expect(player.aero.isStalled).toBe(false);
    // Hands-off trimmed glide threads Gate 01 cleanly!
    expect(sim.encounter.calibrationRings[0].passed).toBe(true);
  });

  it('14. Tier 2 Velvet Saucer exhibits Coanda detachment hysteresis, Space overblow reattachment, and smooth B auto-trim', () => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'test_saucer_coanda',
      title: 'Saucer Coanda Lab',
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
          upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true },
          pos: vec3(0, 300, 0),
          vel: vec3(0, 0, -82),
          autoTrim: true,
        },
      ],
    });

    const player = sim.getPlayer()!;
    // Spawn auto-trim on T2 solves positive level-flight attitude & full attachment
    expect(player.aero.separationX).toBeGreaterThan(0.95);
    expect(Math.abs(player.controls.trimPitch)).toBeLessThan(0.65);

    // Place windward sectors in detached state inside the [0.72, 0.96] hysteresis band (high AoA / low throttle)
    player._coandaAttachment = [0.22, 0.25, 0.95, 1.0, 1.0, 1.0, 0.95, 0.25];
    player.controls.throttle = 0.22;
    player.vel = vec3(0, -14, -88); // High downward body inflow -> blowingRatio inside hysteresis band (< 0.96)
    for (let i = 0; i < 15; i++) {
      sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    }
    const detachedNose = player.aero.coandaSectors[0];
    expect(detachedNose).toBeLessThan(0.65);

    // Trigger Space (Coandă Rim Overblow Burst) -> forces rapid boundary-layer reattachment!
    const overblowKeys: RawKeyState = { ...createEmptyRawKeys(), signature: true };
    for (let i = 0; i < 45; i++) {
      sim.step({ player: overblowKeys }, FIXED_DT);
    }
    expect(player.aero.coandaSectors[0]).toBeGreaterThan(0.92);
    expect(player.aero.separationX).toBeGreaterThan(0.94);

    // Perturb pitch trim & angular rate, then press B (trimReset) to verify smooth convergence & rate damping
    player.controls.trimPitch = 0.85;
    player.omega.x = 0.6;
    sim.step({ player: { ...createEmptyRawKeys(), trimReset: true } }, FIXED_DT);
    expect(player.controls.trimPitch).toBeLessThan(0.45);
    expect(Math.abs(player.omega.x)).toBeLessThan(0.45);
  });

  it('15. Act 00 sequential gate progression requires Harmonic Disc impact on Gate 05 and emits hitBurstPos + victory', () => {
    const cal = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: cal.id,
      title: cal.title,
      subtitle: cal.subtitle,
      bpm: cal.bpm,
      shearLayers: cal.shearLayers,
      thermals: cal.thermals,
      calibrationRings: cal.calibrationRings,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: { ...BASE_UPGRADES, governorStripped: false },
          pos: cal.playerSpawnPos,
          vel: cal.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });

    const player = sim.getPlayer()!;
    const rings = sim.encounter.calibrationRings;

    // Thread Gates 01 through 04 sequentially and verify tutorialStep advances 0 -> 1 -> 2 -> 3 -> 4
    for (let idx = 0; idx < 4; idx++) {
      player.prevPos = vec3(rings[idx].pos.x, rings[idx].pos.y, rings[idx].pos.z + 12);
      player.pos = vec3(rings[idx].pos.x, rings[idx].pos.y, rings[idx].pos.z - 4);
      const sig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      expect(rings[idx].passed).toBe(true);
      expect(sig.recentHitConfirm).toBe(true);
      expect(sig.tutorialStep).toBe(idx + 1);
    }

    // Gate 05 (requiresDiscHit: true) must NOT pass merely by flying the aircraft body near it
    const gate5 = rings[4];
    expect(gate5.requiresDiscHit).toBe(true);
    player.prevPos = vec3(gate5.pos.x, gate5.pos.y, gate5.pos.z + 10);
    player.pos = vec3(gate5.pos.x, gate5.pos.y, gate5.pos.z);
    sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(gate5.passed).toBe(false);
    expect(sim.encounter.phase).toBe('active');

    // Line up 110m in front of Gate 05 and fire a Harmonic Disc (K) straight into the mirror-ball aperture
    player.pos = vec3(gate5.pos.x, gate5.pos.y, gate5.pos.z + 110);
    player.prevPos = { ...player.pos };
    player.vel = vec3(0, 0, -82);
    sim.solveLevelTrim(player, sim['aeroModels'].get(player.id)!);

    let ringHitObserved = false;
    let burstPosObserved = null;
    for (let i = 0; i < 60; i++) {
      const keys = i === 0 ? { ...createEmptyRawKeys(), fireDisc: true } : createEmptyRawKeys();
      const sig = sim.step({ player: keys }, FIXED_DT);
      if (sig.recentDiscHitRing) {
        ringHitObserved = true;
        burstPosObserved = sig.hitBurstPos;
        break;
      }
    }

    expect(ringHitObserved).toBe(true);
    expect(burstPosObserved).not.toBeNull();
    expect(burstPosObserved!.z).toBeCloseTo(gate5.pos.z, 1);
    expect(gate5.passed).toBe(true);
    expect(sim.encounter.phase).toBe('victory');
  });

  it('16. Wieselsberger Ground Effect slashes induced drag & improves glide efficiency when flying at AGL = 4m vs AGL = 120m', () => {
    expect(computeWieselsbergerFactor(0.5, 10.2)).toBeLessThan(0.5);
    expect(computeWieselsbergerFactor(120, 10.2)).toBeGreaterThan(0.99);

    const evalAtAgl = (agl: number) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_ground_effect',
        title: 'Ground Effect Lab',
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
            upgrades: BASE_UPGRADES,
            pos: vec3(0, agl, 0),
            vel: vec3(0, 0, -68),
            quat: qFromAxisAngle(vec3(1, 0, 0), 0.12), // Positive AoA to generate strong induced drag
          },
        ],
      });
      const player = sim.getPlayer()!;
      player.controls.throttle = 0; // Pure unpowered glide
      // Hold identical air density so only ground effect differs
      sim.gravity.system.atmosphereScaleHeight = 1_000_000;
      sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      return {
        cl: player.aero.cl,
        cd: player.aero.cd,
        ldRatio: player.aero.cl / player.aero.cd,
        groundEffectFactor: player.aero.groundEffectFactor ?? 0,
      };
    };

    const low = evalAtAgl(4);
    const high = evalAtAgl(120);

    // At AGL = 4m, induced drag is slashed and lift efficiency is boosted compared to AGL = 120m
    expect(low.cd).toBeLessThan(high.cd * 0.85);
    expect(low.cl).toBeGreaterThan(high.cl);
    expect(low.ldRatio).toBeGreaterThan(high.ldRatio * 1.25);
  });

  it('17. Orographic Ridge Lift (windward positive vy) & Leeward Rotor Turbulence + Canyon Venturi horizontal speed boost in calypso_canyon', () => {
    const terrain = new TerrainField(getTerrainPreset('calypso_canyon'));
    const field = new FlowField();
    field.reset(
      [
        {
          id: 'canyon_wind',
          altitude: 100,
          thickness: 20,
          upperWind: vec3(24, 0, 18),
          lowerWind: vec3(24, 0, 18),
          radius: 2500,
          centerX: 0,
          centerZ: 0,
          phaseOffset: 0,
        },
      ],
      [],
      false
    );

    // 1. Verify Canyon Venturi horizontal wind acceleration deep inside the gorge at (0, h + 15, 0)
    const hGorge = terrain.heightAt(0, 0);
    const gorgePos = vec3(0, hGorge + 15, 0);
    const tsGorge = terrain.sample(gorgePos);
    expect(tsGorge.venturiFactor).toBeGreaterThan(0.5);

    const rawWind = field.sample(gorgePos, 1.0);
    const venturiWind = field.sample(gorgePos, 1.0, undefined, terrain);
    const rawHoriz = Math.hypot(rawWind.velocity.x, rawWind.velocity.z);
    const venturiHoriz = Math.hypot(venturiWind.velocity.x, venturiWind.velocity.z);
    expect(venturiHoriz).toBeGreaterThan(rawHoriz * 1.25);
    expect(venturiWind.venturiBoost).toBeGreaterThan(0.5);

    // 2. Scan across canyon wall slopes to verify windward Orographic Ridge Lift (vy > 0) and Leeward Rotor Turbulence
    let maxRidgeLift = 0;
    let maxLeeTurbulence = 0;
    for (let x = -220; x <= 220; x += 10) {
      const h = terrain.heightAt(x, -120);
      const samplePos = vec3(x, h + 18, -120);
      const flow = field.sample(samplePos, 1.0, undefined, terrain);
      if ((flow.ridgeLift ?? 0) > maxRidgeLift) {
        maxRidgeLift = flow.ridgeLift ?? 0;
      }
      const ts = terrain.sample(samplePos);
      const slopeDot = flow.velocity.x * ts.slopeGradX + flow.velocity.z * ts.slopeGradZ;
      if (slopeDot < -2.5 && flow.turbulence > maxLeeTurbulence) {
        maxLeeTurbulence = flow.turbulence;
      }
    }

    expect(maxRidgeLift).toBeGreaterThan(3.5);
    expect(maxLeeTurbulence).toBeGreaterThan(0.25);
  });

  it('18. Inverse-square orbiting planetoid gravity well pulls craft trajectory & visibly curves a spinning Harmonic Disc toward the planetoid', () => {
    const sysWithMoon = {
      ...getDefaultSystem(),
      orbitingBodies: [
        {
          id: 'test_moon',
          name: 'Phobos-Test',
          appearance: 'disco_moon' as const,
          radius: 75,
          mu: 4.8e6,
          softeningRadius: 45,
          orbitCenter: vec3(220, 300, -180),
          orbitRadius: 0, // Stationary at (220, 300, -180) for clean trajectory comparison
          orbitSpeed: 0,
          orbitPhase: 0,
          orbitTilt: 0,
          hasRings: true,
          ringInnerRatio: 1.3,
          ringOuterRatio: 2.0,
          primaryColor: 0xffffff,
          atmosphereColor: 0x00f5ff,
          ringColor: 0xff3ea5,
          periapsisShellRadius: 190,
        },
      ],
    };

    const runTrajectory = (withMoon: boolean) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_moon_pull',
        title: 'Gravity Well Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: withMoon ? sysWithMoon : getDefaultSystem(),
        spawns: [
          {
            id: 'player',
            name: 'Sol-Drifter',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: BASE_UPGRADES,
            pos: vec3(0, 300, 0),
            vel: vec3(0, 0, -82),
            autoTrim: true,
          },
        ],
      });
      const player = sim.getPlayer()!;
      // Fire an unbanked disc straight along -Z past the moon at +X = 220
      player.controls.roll = 0;
      const disc = spawnHarmonicDisc(player, true);
      disc.spinRate = 0; // Zero Magnus spin so lateral deflection is 100% pure gravitational pull!
      sim.projectiles.push(disc);

      for (let i = 0; i < 150; i++) {
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      }
      return { craftX: player.pos.x, discX: disc.pos.x, pull: player.aero.gravityWellPull ?? 0 };
    };

    const baseRun = runTrajectory(false);
    const moonRun = runTrajectory(true);

    // Planetoid at +X = 220 visibly pulls both the aircraft and the Harmonic Disc toward +X!
    expect(moonRun.pull).toBeGreaterThan(0.1);
    expect(moonRun.craftX).toBeGreaterThan(baseRun.craftX + 2.5);
    expect(moonRun.discX).toBeGreaterThan(baseRun.discX + 12.0);
  });

  it('19. Variable planetary surface gravity (5.6 m/s² Saturnia low-G vs 12.6 m/s² Hyperion high-G) changes trim equilibrium accurately and trims both hands-off', () => {
    const runPlanetTrim = (surfaceGravity: number) => {
      const sim = new FluidSimEngine(1979);
      const sys = {
        ...getDefaultSystem(),
        surfaceGravity,
      };
      sim.initWorld({
        encounterId: 'test_planet_g',
        title: 'Planetary Gravity Trim Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: sys,
        spawns: [
          {
            id: 'player',
            name: 'Sol-Drifter',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: { ...BASE_UPGRADES, governorStripped: false },
            pos: vec3(0, 280, 0),
            vel: vec3(0, 0, -82),
            autoTrim: true,
          },
        ],
      });

      const player = sim.getPlayer()!;
      const trimAlpha = player.aero.alpha;
      const trimCl = player.aero.cl;
      const trimThrottle = player.controls.throttle;
      const startY = player.pos.y;

      let maxAltDev = 0;
      for (let i = 0; i < 360; i++) {
        // Hold solved equilibrium cruise throttle to verify pure level-flight trim accuracy
        player.controls.throttle = trimThrottle;
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
        maxAltDev = Math.max(maxAltDev, Math.abs(player.pos.y - startY));
      }

      return {
        trimAlpha,
        trimCl,
        trimThrottle,
        maxAltDev,
        localG: player.aero.localG ?? 1,
      };
    };

    const saturnia = runPlanetTrim(5.6);
    const hyperion = runPlanetTrim(12.6);

    // High-G Hyperion requires significantly higher lift coefficient, AoA, and thrust than low-G Saturnia
    expect(saturnia.localG).toBeCloseTo(5.6 / 9.80665, 1);
    expect(hyperion.localG).toBeCloseTo(12.6 / 9.80665, 1);
    expect(hyperion.trimCl).toBeGreaterThan(saturnia.trimCl * 1.9);
    expect(hyperion.trimAlpha).toBeGreaterThan(saturnia.trimAlpha + 0.02);
    expect(hyperion.trimThrottle).toBeGreaterThan(saturnia.trimThrottle);

    // Both low-G and high-G planets hold level trimmed flight hands-off!
    expect(saturnia.maxAltDev).toBeLessThan(6.0);
    expect(hyperion.maxAltDev).toBeLessThan(6.0);
  });

  it('20. Terrain bounce recovery deflects craft safely above terrain.heightAt() with zero NaN and sets recentTerrainScrape', () => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'test_terrain_bounce',
      title: 'Terrain Bounce Lab',
      subtitle: '',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      terrainConfig: getTerrainPreset('calypso_canyon'),
      spawns: [
        {
          id: 'player',
          name: 'Sol-Drifter',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: vec3(45, 50, -100),
          vel: vec3(0, -18, -75),
        },
      ],
    });

    const player = sim.getPlayer()!;
    const groundH = sim.terrain.heightAt(player.pos.x, player.pos.z);
    // Place craft dipping right into terrain surface
    player.pos.y = groundH + 0.5;
    player.vel.y = -20;

    const sig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    const postGroundH = sim.terrain.heightAt(player.pos.x, player.pos.z);

    expect(sig.recentTerrainScrape).toBe(true);
    expect(sig.hitBurstPos).not.toBeNull();
    expect(player.pos.y).toBeGreaterThanOrEqual(postGroundH + 2.75);
    expect(player.vel.y).toBeGreaterThan(0);
    expect(player.harmony).toBeGreaterThan(0);
    expect(player.decohered).toBe(false);
    expect(Number.isFinite(player.pos.x)).toBe(true);
    expect(Number.isFinite(player.pos.y)).toBe(true);
    expect(Number.isFinite(player.pos.z)).toBe(true);
    expect(Number.isFinite(player.vel.y)).toBe(true);
  });

  it('21. All campaign encounters spawn player, rivals, and calibration gates cleanly above terrain with zero underground spawns, and Act 00 still threads Gate 01 hands-off on aurelia_mesa', () => {
    expect(ENCOUNTERS.length).toBeGreaterThanOrEqual(5);

    for (const enc of ENCOUNTERS) {
      const terrain = new TerrainField(enc.terrainConfig);
      const playerGround = terrain.heightAt(enc.playerSpawnPos.x, enc.playerSpawnPos.z);
      expect(enc.playerSpawnPos.y).toBeGreaterThan(playerGround + 90);

      for (const rival of enc.rivals) {
        const rivalGround = terrain.heightAt(rival.spawnPos.x, rival.spawnPos.z);
        expect(rival.spawnPos.y).toBeGreaterThan(rivalGround + 90);
      }

      for (const ring of enc.calibrationRings ?? []) {
        const ringGround = terrain.heightAt(ring.pos.x, ring.pos.z);
        expect(ring.pos.y - ring.radius).toBeGreaterThan(ringGround + 40);
      }
    }

    // Verify Act 00 with full aurelia_mesa terrainConfig + planetarySystem threads Gate 01 hands-off
    const cal = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: cal.id,
      title: cal.title,
      subtitle: cal.subtitle,
      bpm: cal.bpm,
      shearLayers: cal.shearLayers,
      thermals: cal.thermals,
      calibrationRings: cal.calibrationRings,
      terrainConfig: cal.terrainConfig,
      planetarySystem: cal.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: { ...BASE_UPGRADES, governorStripped: false },
          pos: cal.playerSpawnPos,
          vel: cal.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });

    const player = sim.getPlayer()!;
    for (let i = 0; i < 540; i++) {
      sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    }
    expect(sim.encounter.calibrationRings[0].passed).toBe(true);
    expect(player.aero.agl).toBeGreaterThan(150);
  });

  it('22. Across all 5 encounters, orbiting planetoid close passes stay strictly bounded (localG <= 3.2g, zero 45g spikes) while curving Harmonic Discs and triggering Oberth slingshot harvest', () => {
    for (const enc of ENCOUNTERS) {
      const grav = new GravityField(enc.planetarySystem);
      grav.step(0);

      // 1. At spawn point, player reads & feels the planet's exact base surface gravity
      const spawnSample = grav.sample(enc.playerSpawnPos);
      const expectedBaseG = enc.planetarySystem.surfaceGravity / GRAVITY;
      expect(spawnSample.localG).toBeCloseTo(expectedBaseG, 2);

      // 2. Sample closest surface skim & periapsis around every orbiting planetoid in the system
      for (const body of grav.bodies) {
        const offsets = [
          vec3(body.radius + 2, 0, 0),
          vec3(-(body.radius + 8), 0, 0),
          vec3(0, body.radius + 6, 0),
          vec3(0, -(body.radius + 6), 0),
          vec3(0, 0, body.radius + 15),
          vec3(0, 0, (body.radius + body.periapsisShellRadius) * 0.5),
        ];
        for (const off of offsets) {
          const samplePos = vec3(body.pos.x + off.x, body.pos.y + off.y, body.pos.z + off.z);
          const s = grav.sample(samplePos);
          expect(Number.isFinite(s.localG)).toBe(true);
          expect(s.localG).toBeLessThanOrEqual(3.2);
          expect(s.localG).toBeGreaterThanOrEqual(0);
        }

        // Verify individual planetoid surface/periapsis pull magnitude matches physical targets
        const skimPos = vec3(body.pos.x + body.radius + 8, body.pos.y, body.pos.z);
        const skimSample = grav.sample(skimPos);
        const bodyPullX = Math.abs(skimSample.accel.x);
        if (body.id === 'chronos_79') {
          expect(bodyPullX).toBeGreaterThanOrEqual(17.5);
          expect(bodyPullX).toBeLessThanOrEqual(22.0);
        } else {
          expect(bodyPullX).toBeGreaterThanOrEqual(5.5);
          expect(bodyPullX).toBeLessThanOrEqual(12.5);
        }
      }
    }

    // 3. Verify Oberth slingshot harvest + Harmonic Disc curve around Calypso-4's Phobos-54
    const calypso = ENCOUNTERS.find((e) => e.id === 'velvet_shear')!;
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: calypso.id,
      title: calypso.title,
      subtitle: calypso.subtitle,
      bpm: calypso.bpm,
      shearLayers: [],
      thermals: [],
      terrainConfig: calypso.terrainConfig,
      planetarySystem: calypso.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: calypso.playerSpawnPos,
          vel: calypso.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });

    const phobos = sim.gravity.bodies[0];
    const player = sim.getPlayer()!;
    // Position craft skimming inside Phobos-54's periapsis slingshot shell
    player.pos = vec3(phobos.pos.x - (phobos.radius + 45), phobos.pos.y, phobos.pos.z + 110);
    player.vel = vec3(0, 0, -88);

    const disc = spawnHarmonicDisc(player, true);
    disc.spinRate = 0;
    sim.projectiles.push(disc);
    const startDiscX = disc.pos.x;
    const startHonor = sim.encounter.honorScore;

    let slingshotTriggered = false;
    for (let i = 0; i < 95; i++) {
      const sig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      if (sig.recentSlingshot) slingshotTriggered = true;
      expect(sig.playerLocalG).toBeLessThanOrEqual(3.2);
    }

    expect(slingshotTriggered).toBe(true);
    expect(sim.encounter.honorScore).toBeGreaterThanOrEqual(startHonor + 8);
    expect(player.aero.slingshotPulse).toBeGreaterThan(0.35);
    // Disc curves markedly toward Phobos-54 (+X)
    expect(disc.pos.x).toBeGreaterThan(startDiscX + 3.5);
  });

  it('23. Proper felt G-load reads Einsteinian normal acceleration (~0.57G Saturnia, ~1.00G Aurelia, ~1.28G Hyperion, ~0.0G freefall) and stall/trim speed scales with sqrt(W/(rho*S*CLmax))', () => {
    const measurePlanetTrimAndStall = (surfaceGravity: number, seaLevelDensity: number) => {
      const sys = {
        ...getDefaultSystem(),
        surfaceGravity,
        seaLevelDensity,
        atmosphereScaleHeight: 1_000_000, // Constant rho for exact analytical scaling comparison
      };
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_felt_g_and_stall',
        title: 'Felt G & Stall Scaling Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: sys,
        spawns: [
          {
            id: 'player',
            name: 'Sol-Drifter',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: BASE_UPGRADES,
            pos: vec3(0, 300, 0),
            vel: vec3(0, 0, -78),
            autoTrim: true,
          },
        ],
      });
      const player = sim.getPlayer()!;
      const eqThrottle = player.controls.throttle;
      // Fly 1.0s at solved 1-G equilibrium throttle and sample steady felt normal G-load
      for (let i = 0; i < 120; i++) {
        player.controls.throttle = eqThrottle;
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      }
      const trimmedFeltG = player.aero.gLoad;

      // Measure true aerodynamic stall speed: lowest speed where attached wing (alpha = 0.22 rad < stallAngle 0.265)
      // supports full planetary weight W = m * g_local via real BladeElementAero forces
      const aeroModel = createAeroModel('sol_drifter');
      const flow = sim.flowField.sample(player.pos, sim.simTime, player.id, sim.terrain, sim.gravity);
      const weight = player.mass * surfaceGravity;
      let loV = 10;
      let hiV = 80;
      for (let iter = 0; iter < 18; iter++) {
        const midV = 0.5 * (loV + hiV);
        const probe = {
          ...player,
          vel: vec3(0, 0, -midV),
          quat: qFromAxisAngle(vec3(1, 0, 0), 0.22),
          omega: vec3(0, 0, 0),
          controls: { ...player.controls, pitch: 0, roll: 0, yaw: 0, trimPitch: 0, throttle: 0, signature: 0 },
          _prevAlpha: 0.22,
          _gkSeparationX: 1.0,
          _wagnerClLag: 1.2,
          _coandaAttachment: Array(8).fill(1),
        };
        const w = aeroModel.computeWrench(probe, sim.flowField, flow, FIXED_DT, 0);
        if (w.forceWorld.y < weight) loV = midV;
        else hiV = midV;
      }
      const stallSpeed = 0.5 * (loV + hiV);
      return { trimmedFeltG, stallSpeed, trimAlpha: player.aero.alpha };
    };

    const saturnia = measurePlanetTrimAndStall(5.6, 0.98);
    const calypso = measurePlanetTrimAndStall(8.4, 1.32);
    const aurelia = measurePlanetTrimAndStall(GRAVITY, 1.225);
    const hyperion = measurePlanetTrimAndStall(12.6, 1.28);

    // Proper Einsteinian felt normal acceleration matches each planet's true gravity in standard g!
    expect(saturnia.trimmedFeltG).toBeCloseTo(5.6 / GRAVITY, 1);
    expect(Math.abs(saturnia.trimmedFeltG - 0.57)).toBeLessThan(0.05);
    expect(calypso.trimmedFeltG).toBeCloseTo(8.4 / GRAVITY, 1);
    expect(aurelia.trimmedFeltG).toBeCloseTo(1.0, 1);
    expect(Math.abs(aurelia.trimmedFeltG - 1.0)).toBeLessThan(0.05);
    expect(hyperion.trimmedFeltG).toBeCloseTo(12.6 / GRAVITY, 1);
    expect(Math.abs(hyperion.trimmedFeltG - 1.285)).toBeLessThan(0.06);

    // Pure ballistic freefall (zero airspeed, zero thrust -> F_aero+thrust = 0) reads ~0.0G!
    const ffSim = new FluidSimEngine(1979);
    ffSim.initWorld({
      encounterId: 'test_freefall',
      title: 'Freefall Lab',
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
          upgrades: BASE_UPGRADES,
          pos: vec3(0, 600, 0),
          vel: vec3(0, 0, 0),
        },
      ],
    });
    const ffCraft = ffSim.getPlayer()!;
    ffCraft.controls.throttle = 0;
    ffSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(Math.abs(ffCraft.aero.gLoad)).toBeLessThan(0.05);

    // Real physical stall-speed scaling: V_stall ~ sqrt(g / rho) -> Hyperion > Aurelia > Saturnia!
    expect(hyperion.stallSpeed).toBeGreaterThan(aurelia.stallSpeed + 2.0);
    expect(aurelia.stallSpeed).toBeGreaterThan(saturnia.stallSpeed + 3.0);
    const expectedRatio = Math.sqrt((12.6 / 1.28) / (5.6 / 0.98));
    const actualRatio = hyperion.stallSpeed / saturnia.stallSpeed;
    expect(actualRatio).toBeCloseTo(expectedRatio, 2);
  });

  it('24. True Oberth periapsis thrust & moving-body gravity-assist slingshot yield genuine orbital kinetic energy gains', () => {
    // Part A: True Oberth Effect around a stationary massive planetoid
    const stationaryWellSys = {
      ...getDefaultSystem(),
      surfaceGravity: 9.80665,
      orbitingBodies: [
        {
          id: 'oberth_well',
          name: 'Chronos-Test',
          appearance: 'singularity_gold' as const,
          radius: 70,
          mu: 7.5e5,
          softeningRadius: 82,
          orbitCenter: vec3(105, 340, -70), // Craft starts at (0, 340, 0) -> r ~ 126m inside periapsis shell 195m!
          orbitRadius: 0,
          orbitSpeed: 0,
          orbitPhase: 0,
          orbitTilt: 0,
          hasRings: false,
          ringInnerRatio: 1.3,
          ringOuterRatio: 2.0,
          primaryColor: 0xffd166,
          atmosphereColor: 0xff9f1c,
          ringColor: 0xfff3c4,
          periapsisShellRadius: 195,
        },
      ],
    };

    const runOberthPass = (withWell: boolean, fullThrottle: boolean) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_oberth',
        title: 'Oberth Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: withWell ? stationaryWellSys : getDefaultSystem(),
        spawns: [
          {
            id: 'player',
            name: 'Sol-Drifter',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: BASE_UPGRADES,
            pos: vec3(0, 340, 0),
            vel: vec3(0, 0, -86),
            autoTrim: true,
          },
        ],
      });
      const player = sim.getPlayer()!;
      player.controls.throttle = fullThrottle ? 1.0 : 0.0;
      const startSpeed = vLen(player.vel);
      const startEk = 0.5 * startSpeed * startSpeed;
      const keys: RawKeyState = fullThrottle
        ? { ...createEmptyRawKeys(), throttleUp: true }
        : createEmptyRawKeys();

      let maxPulse = 0;
      let maxSpeed = startSpeed;
      for (let i = 0; i < 96; i++) {
        sim.step({ player: keys }, FIXED_DT);
        const spd = vLen(player.vel);
        expect(Number.isFinite(spd)).toBe(true);
        maxSpeed = Math.max(maxSpeed, spd);
        maxPulse = Math.max(maxPulse, player.aero.slingshotPulse ?? 0);
      }
      const endSpeed = vLen(player.vel);
      const deltaEk = 0.5 * endSpeed * endSpeed - startEk;
      return { deltaEk, endSpeed, maxSpeed, maxPulse };
    };

    const oberthFull = runOberthPass(true, true);
    const oberthIdle = runOberthPass(true, false);
    const freeSpaceFull = runOberthPass(false, true);

    // Applying full throttle at periapsis yields massively greater kinetic energy gain than coasting at idle!
    expect(oberthFull.deltaEk).toBeGreaterThan(oberthIdle.deltaEk + 600);
    // True Oberth effect: identical full throttle inside the gravity well gains measurably MORE kinetic energy than in free space!
    expect(oberthFull.deltaEk).toBeGreaterThan(freeSpaceFull.deltaEk + 250);
    expect(oberthFull.maxPulse).toBeGreaterThan(0.5);
    expect(oberthFull.maxSpeed).toBeLessThan(220);

    // Part B: Moving-Body Gravity Assist (passing BEHIND planetoid's orbital velocity vs AHEAD of it)
    // At t = 0 with orbitPhase = -PI/2, sin(-PI/2) = -1, cos(-PI/2) = 0 ->
    // body.pos = orbitCenter + (0, 0, -R), body.vel = (+R * w, 0, 0) = (+56, 0, 0) m/s!
    const movingMoonSys = {
      ...getDefaultSystem(),
      orbitingBodies: [
        {
          id: 'moving_moon',
          name: 'Slingshot-79',
          appearance: 'disco_moon' as const,
          radius: 70,
          mu: 5.2e5,
          softeningRadius: 84,
          orbitCenter: vec3(0, 360, 350),
          orbitRadius: 400,
          orbitSpeed: 0.14, // |body.vel| = 56 m/s along +X at t = 0!
          orbitPhase: -Math.PI / 2,
          orbitTilt: 0,
          hasRings: true,
          ringInnerRatio: 1.3,
          ringOuterRatio: 2.0,
          primaryColor: 0xffffff,
          atmosphereColor: 0x00f5ff,
          ringColor: 0xff3ea5,
          periapsisShellRadius: 190,
        },
      ],
    };

    const runMovingPass = (passBehind: boolean) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_moving_assist',
        title: 'Gravity Assist Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: movingMoonSys,
        spawns: [
          {
            id: 'player',
            name: 'Sol-Drifter',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: BASE_UPGRADES,
            // body starts at (0, 360, -50) moving along +X at +56 m/s.
            // Craft flies from z=+20 past z=-50 (mid-pass at t~0.75s when body is at x~+42):
            // Behind = x_mid - 108 = -66 (symmetric 108m trailing clearance);
            // Ahead  = x_mid + 108 = +150 (symmetric 108m leading clearance)!
            pos: vec3(passBehind ? -66 : 150, 360, 20),
            vel: vec3(0, 0, -86),
            autoTrim: true,
          },
        ],
      });
      const player = sim.getPlayer()!;
      player.controls.throttle = 0; // Pure unpowered gravity assist!
      for (let i = 0; i < 150; i++) {
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      }
      return { endSpeed: vLen(player.vel), endVx: player.vel.x };
    };

    const behind = runMovingPass(true);
    const ahead = runMovingPass(false);

    // Passing BEHIND the moving planetoid harvests positive +X momentum and exits faster than passing AHEAD!
    expect(behind.endVx).toBeGreaterThan(ahead.endVx + 5.0);
    expect(behind.endSpeed).toBeGreaterThan(ahead.endSpeed + 2.5);
  });

  it('25. Zero-thrust active spool-down causes craft to glide/fall purely by size, shape, and weight toward any planet or orbiting moon', () => {
    // 1. Verify zero-airspeed, zero-throttle force is literally 0 N on all 3 craft (no phantom hover thrust!)
    const tiers: CraftTierId[] = ['sol_drifter', 'velvet_saucer', 'stardust'];
    for (const tier of tiers) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_zero_thrust_static',
        title: 'Zero Thrust Static Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        spawns: [
          {
            id: 'player',
            name: tier,
            isPlayer: true,
            tier,
            upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true },
            pos: vec3(0, 400, 0),
            vel: vec3(0, 0, 0),
          },
        ],
      });
      const craft = sim.getPlayer()!;
      craft.controls.throttle = 0;
      craft.controls.signature = 0;
      const model = createAeroModel(tier);
      const flow = sim.flowField.sample(craft.pos, 0, craft.id, sim.terrain, sim.gravity);
      const w = model.computeWrench(craft, sim.flowField, flow, FIXED_DT, 0);
      expect(vLen(w.forceWorld)).toBeLessThan(1e-6);
    }

    // 2. Verify active-thrust spool-down to 0.0 when Shift is unpressed, and distinct glide ratios by craft shape/size/weight
    const runUnpoweredGlide = (tier: CraftTierId, surfaceGravity = GRAVITY, seaLevelDensity = 1.225) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: `test_glide_${tier}`,
        title: 'Unpowered Glide Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        planetarySystem: {
          ...getDefaultSystem(),
          surfaceGravity,
          seaLevelDensity,
          atmosphereScaleHeight: 1_000_000,
        },
        spawns: [
          {
            id: 'player',
            name: tier,
            isPlayer: true,
            tier,
            upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true, governorStripped: false },
            pos: vec3(0, 680, 0),
            vel: vec3(0, 0, -64),
            autoTrim: true,
          },
        ],
      });
      const craft = sim.getPlayer()!;
      // Start with non-zero solved throttle and release Shift completely (createEmptyRawKeys)
      expect(craft.controls.throttle).toBeGreaterThan(0.05);

      let sumLD = 0;
      let ldCount = 0;
      // Simulate 18 seconds hands-off with zero thrust keys pressed
      for (let i = 0; i < 18 * 120; i++) {
        sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
        if (i >= 5 * 120) {
          sumLD += craft.aero.cl / Math.max(0.001, craft.aero.cd);
          ldCount++;
        }
      }
      const altDrop = 680 - craft.pos.y;
      const horizDist = Math.hypot(craft.pos.x, craft.pos.z);
      return {
        finalThrottle: craft.controls.throttle,
        altDrop,
        horizDist,
        effectiveGlideRatio: horizDist / Math.max(0.1, altDrop),
        meanLD: sumLD / Math.max(1, ldCount),
        finalVy: craft.vel.y,
      };
    };

    const t1 = runUnpoweredGlide('sol_drifter');
    const t2 = runUnpoweredGlide('velvet_saucer');
    const t3 = runUnpoweredGlide('stardust');

    // Releasing Shift spools throttle all the way down to literal 0.0 (0 N thrust) on all 3 tiers!
    expect(t1.finalThrottle).toBe(0);
    expect(t2.finalThrottle).toBe(0);
    expect(t3.finalThrottle).toBe(0);

    // Every unpowered craft genuinely glides/falls downward toward the planet!
    expect(t1.altDrop).toBeGreaterThan(25);
    expect(t2.altDrop).toBeGreaterThan(60);
    expect(t3.altDrop).toBeGreaterThan(15);

    // Shape, size & weight strictly differentiate glide efficiency: Stardust > Sol-Drifter > Velvet Saucer!
    expect(t3.meanLD).toBeGreaterThan(t1.meanLD * 1.15);
    expect(t1.meanLD).toBeGreaterThan(t2.meanLD * 1.45);
    expect(t2.altDrop).toBeGreaterThan(t1.altDrop + 20);
    expect(t1.altDrop).toBeGreaterThan(t3.altDrop + 5);

    // 3. Heavier planetary gravity (Hyperion 12.6 m/s²) causes steeper unpowered sink than low-G Saturnia (5.6 m/s²)!
    const saturniaGlide = runUnpoweredGlide('sol_drifter', 5.6, 0.98);
    const hyperionGlide = runUnpoweredGlide('sol_drifter', 12.6, 1.28);
    expect(hyperionGlide.altDrop).toBeGreaterThan(saturniaGlide.altDrop * 1.35);

    // 4. Cutting thrust inside an orbiting planetoid's gravity well makes craft physically fall toward THAT planetoid!
    const moonFallSys = {
      ...getDefaultSystem(),
      surfaceGravity: 9.80665,
      orbitingBodies: [
        {
          id: 'chronos_79',
          name: 'Chronos-79',
          appearance: 'singularity_gold' as const,
          radius: 68,
          mu: 7.8e5,
          softeningRadius: 82,
          orbitCenter: vec3(120, 480, 0),
          orbitRadius: 0,
          orbitSpeed: 0,
          orbitPhase: 0,
          orbitTilt: 0,
          hasRings: false,
          ringInnerRatio: 1.3,
          ringOuterRatio: 2.0,
          primaryColor: 0xffd166,
          atmosphereColor: 0xff9f1c,
          ringColor: 0xfff3c4,
          periapsisShellRadius: 195,
        },
      ],
    };
    const moonSim = new FluidSimEngine(1979);
    moonSim.initWorld({
      encounterId: 'test_fall_to_moon',
      title: 'Moon Fall Lab',
      subtitle: '',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      planetarySystem: moonFallSys,
      spawns: [
        {
          id: 'player',
          name: 'Velvet Saucer',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true },
          // Released at rest inside Chronos-79's gravity well (zero thrust, zero initial velocity):
          // Chronos-79's local gravitational pull pulls the unpowered craft directly toward +X and +Y!
          pos: vec3(40, 390, 0),
          vel: vec3(0, 0, 0),
        },
      ],
    });
    const moonCraft = moonSim.getPlayer()!;
    moonCraft.controls.throttle = 0; // 0 N thrust!
    const moonCenter = vec3(120, 480, 0);
    const startX = moonCraft.pos.x;
    const startDistToMoon = Math.hypot(
      moonCraft.pos.x - moonCenter.x,
      moonCraft.pos.y - moonCenter.y,
      moonCraft.pos.z - moonCenter.z
    );
    for (let i = 0; i < 120; i++) {
      moonSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    }
    const endDistToMoon = Math.hypot(
      moonCraft.pos.x - moonCenter.x,
      moonCraft.pos.y - moonCenter.y,
      moonCraft.pos.z - moonCenter.z
    );
    // Unpowered craft physically accelerates & falls directly toward Chronos-79 (+X and closer to moon)!
    expect(moonCraft.controls.throttle).toBe(0);
    expect(moonCraft.pos.x).toBeGreaterThan(startX + 4.5);
    expect(moonCraft.vel.x).toBeGreaterThan(4.5);
    expect(endDistToMoon).toBeLessThan(startDistToMoon - 4.0);
  });

  it('26. Atmospheric Lapse Rate, Alpine Frost & Moist-Air Density (Aurelia-79 vs Sahara-Prime)', () => {
    const alpineClimate = new ClimateField(getClimatePreset('alpine_mountains'));
    const desertClimate = new ClimateField(getClimatePreset('arid_desert'));

    // 1. Altitude lapse rate: temperature at 600m is measurably colder than at 80m
    const sample80 = alpineClimate.sample(vec3(0, 80, 0), 60, false, 0);
    const sample600 = alpineClimate.sample(vec3(0, 600, 0), 480, false, 0);
    expect(sample600.tempC).toBeLessThan(sample80.tempC - 3.0);
    expect(sample80.frostOnGlass).toBe(0);

    // 2. Above freezing altitude on Aurelia-79 (tempC < -1°C), canopy frost builds up cleanly
    const sampleHighAlpine = alpineClimate.sample(vec3(0, 2150, 0), 1700, false, 0);
    expect(sampleHighAlpine.tempC).toBeLessThan(-5.0);
    expect(sampleHighAlpine.frostOnGlass).toBeGreaterThan(0.2);

    // Also verify inside FluidSimEngine on Aurelia-79 when flying in cold sub-zero alpine air
    const cal = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: cal.id,
      title: cal.title,
      subtitle: cal.subtitle,
      bpm: cal.bpm,
      shearLayers: cal.shearLayers,
      thermals: cal.thermals,
      terrainConfig: cal.terrainConfig,
      climateConfig: { ...cal.climateConfig, seaLevelTempC: -1, lapseRateCPerKm: 8.5 },
      planetarySystem: cal.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: vec3(0, 600, -200),
          vel: vec3(0, 0, -78),
          autoTrim: true,
        },
      ],
    });
    const highSig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(highSig.tempC!).toBeLessThan(-5.0);
    expect(highSig.frostOnGlass!).toBeGreaterThan(0.2);
    expect(sim.getPlayer()!.aero.frostOnGlass!).toBeGreaterThan(0.2);

    // 3. Moist-air ideal-gas density: superheated arid Sahara-Prime (44°C) air is measurably less dense than cool alpine air (8°C)
    const alpineRho150 = alpineClimate.sample(vec3(0, 150, 0), 120, false, 0).airDensityKgM3;
    const desertRho150 = desertClimate.sample(vec3(0, 150, 0), 120, false, 0).airDensityKgM3;
    expect(desertRho150).toBeLessThan(alpineRho150 * 0.91);

    const sahara = ENCOUNTERS.find((e) => e.id === 'grand_harmonic')!;
    const flowField = new FlowField();
    flowField.reset([], [], false);
    const aureliaGrav = new GravityField(cal.planetarySystem);
    const saharaGrav = new GravityField(sahara.planetarySystem);
    const aureliaFlow = flowField.sample(
      vec3(0, 150, 0),
      0,
      undefined,
      new TerrainField(cal.terrainConfig),
      aureliaGrav,
      alpineClimate
    );
    const saharaFlow = flowField.sample(
      vec3(0, 150, 0),
      0,
      undefined,
      new TerrainField(sahara.terrainConfig),
      saharaGrav,
      desertClimate
    );
    expect(saharaFlow.density).toBeLessThan(aureliaFlow.density * 0.89);
  });

  it('27. Hydrology, Waterfall Outflow Shear & Ocean Sea-Spray Ground Effect', () => {
    // 1. Verify placeWaterfallsForBiome() snaps waterfalls onto genuine steep cliff ledges across all 5 biomes
    for (const enc of ENCOUNTERS) {
      const terrain = new TerrainField(enc.terrainConfig);
      const waterfalls = terrain.placeWaterfallsForBiome();
      expect(waterfalls.length).toBeGreaterThanOrEqual(2);
      const waterY = terrain.waterHeightAt(0, 0);
      for (const wf of waterfalls) {
        const cliffGroundY = terrain.heightAt(wf.topPos.x, wf.topPos.z);
        // Waterfall topPos is nested 1.2m into the cliff lip rock
        expect(Math.abs(cliffGroundY - (wf.topPos.y + 1.2))).toBeLessThan(0.05);
        expect(wf.dropHeight).toBeGreaterThanOrEqual(35);
        // Terrain 20m forward in facingDir drops steeply toward the river/ocean
        const frontH = terrain.heightAt(
          wf.topPos.x + wf.facingDir.x * 20,
          wf.topPos.z + wf.facingDir.z * 20
        );
        expect(cliffGroundY - frontH).toBeGreaterThanOrEqual(10);
        expect(wf.topPos.y - wf.dropHeight).toBeCloseTo(waterY, 1);
      }
    }

    // 2. Flying near a plunging waterfall on Calypso-4 triggers waterfallProximity > 0.4, real outflow velocity, turbulence, and mistOnGlass > 0.3
    const calypso = ENCOUNTERS.find((e) => e.id === 'velvet_shear')!;
    const wfSim = new FluidSimEngine(1979);
    wfSim.initWorld({
      encounterId: calypso.id,
      title: calypso.title,
      subtitle: calypso.subtitle,
      bpm: calypso.bpm,
      shearLayers: [],
      thermals: [],
      terrainConfig: calypso.terrainConfig,
      climateConfig: calypso.climateConfig,
      planetarySystem: calypso.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: calypso.playerSpawnPos,
          vel: calypso.playerSpawnVel,
        },
      ],
    });
    const wf = wfSim.climate.config.waterfalls[0];
    expect(wf).toBeDefined();
    // Position craft in clear air right in front of the plunging waterfall lip / upper curtain
    const probeX = wf.topPos.x + wf.facingDir.x * 16;
    const probeZ = wf.topPos.z + wf.facingDir.z * 16;
    const probeGround = wfSim.terrain.heightAt(probeX, probeZ);
    const probePos = vec3(
      probeX,
      Math.max(probeGround + 10, wf.topPos.y - 6),
      probeZ
    );
    const wfPlayer = wfSim.getPlayer()!;
    wfPlayer.pos = { ...probePos };
    const wfClimateSample = wfSim.climate.sample(probePos, 15, true, 0);
    expect(wfClimateSample.waterfallProximity).toBeGreaterThan(0.4);
    expect(vLen(wfClimateSample.waterfallOutflow)).toBeGreaterThan(3.0);
    expect(wfClimateSample.mistOnGlass).toBeGreaterThan(0.3);

    const wfFlow = wfSim.flowField.sample(
      probePos,
      0,
      undefined,
      wfSim.terrain,
      wfSim.gravity,
      wfSim.climate
    );
    expect(vLen(wfFlow.velocity)).toBeGreaterThan(3.0);
    expect(wfFlow.turbulence).toBeGreaterThan(0.18);

    const wfSig = wfSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(wfSig.waterfallProximity!).toBeGreaterThan(0.4);
    expect(wfSig.mistOnGlass!).toBeGreaterThan(0.3);
    expect(wfPlayer.aero.waterfallProximity!).toBeGreaterThan(0.4);
    expect(wfPlayer.aero.mistOnGlass!).toBeGreaterThan(0.3);

    // 3. Skimming < 16m over Pelagia-54 open ocean triggers overWater: true, seaSprayOnGlass > 0.3, and hydroplane bounce at agl < 2.8m
    const pelagia = ENCOUNTERS.find((e) => e.id === 'twin_mirrors')!;
    const oceanSim = new FluidSimEngine(1979);
    const seaLevel = pelagia.terrainConfig.waterLevel ?? 42;
    oceanSim.initWorld({
      encounterId: pelagia.id,
      title: pelagia.title,
      subtitle: pelagia.subtitle,
      bpm: pelagia.bpm,
      shearLayers: [],
      thermals: [],
      terrainConfig: pelagia.terrainConfig,
      climateConfig: pelagia.climateConfig,
      planetarySystem: pelagia.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Saucer',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true },
          pos: vec3(0, seaLevel + 4.5, 0), // 4.5m (< 16m) above open ocean in central marine channel!
          vel: vec3(0, 0, -76),
        },
      ],
    });
    const oceanSig = oceanSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    const oceanPlayer = oceanSim.getPlayer()!;
    expect(oceanSig.overWater).toBe(true);
    expect(oceanPlayer.aero.overWater).toBe(true);
    expect(oceanSig.seaSprayOnGlass!).toBeGreaterThan(0.3);
    expect(oceanPlayer.aero.seaSprayOnGlass!).toBeGreaterThan(0.3);
    expect(oceanPlayer.aero.groundEffectFactor!).toBeGreaterThan(0.15);

    // Dip to agl = 1.2m (< 2.8m) over water with downward velocity -> gentle hydroplane water-skip splash (NOT rock scrape)!
    oceanPlayer.pos = vec3(0, seaLevel + 1.2, -20);
    oceanPlayer.vel = vec3(0, -10, -75);
    const skimSig = oceanSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(skimSig.recentWaterSplash).toBe(true);
    expect(skimSig.recentTerrainScrape).toBe(false);
    expect(skimSig.hitBurstPos).not.toBeNull();
    expect(oceanPlayer.pos.y).toBeGreaterThanOrEqual(seaLevel + 2.8);
    expect(oceanPlayer.vel.y).toBeGreaterThanOrEqual(2.0);
    expect(Number.isFinite(oceanPlayer.pos.y)).toBe(true);
  });

  it('28. Gaia-79 Grand Traverse All-6-Biomes Coverage & All-5-Encounters Climate Telemetry Integrity', () => {
    const gaia = ENCOUNTERS.find((e) => e.id === 'free_flight')!;
    const terrain = new TerrainField(gaia.terrainConfig);
    const climate = new ClimateField(gaia.climateConfig);
    climate.config.waterfalls = terrain.placeWaterfallsForBiome();

    // 1. North (z = -520): Alpine Snow Mountains
    const northWeights = terrain.biomeWeightsAt(0, -520);
    const northClimate = climate.sample(vec3(0, 140, -520), 60, false, 0);
    expect(northWeights.alpine).toBeGreaterThan(0.6);

    // 2. West (x = -280, z = -120): Tropical Jungle & Winding River + Waterfalls
    const westWeights = terrain.biomeWeightsAt(-280, -120);
    const westClimate = climate.sample(vec3(-280, 110, -120), 45, false, 0);
    expect(westWeights.jungle).toBeGreaterThan(0.55);
    expect(westClimate.humidity).toBeGreaterThan(0.75);

    const riverX = terrain.riverCenterX(-120);
    const riverSample = terrain.sample(vec3(riverX, 45, -120));
    expect(riverSample.riverFactor).toBeGreaterThan(0.85);
    expect(riverSample.overWater).toBe(true);
    expect(riverSample.waterDepth).toBeGreaterThan(4.0);
    expect(climate.config.waterfalls.length).toBeGreaterThanOrEqual(3);

    // 3. East (x = 460, z = -60): Arid Desert Sand Dunes & Mesas
    const eastWeights = terrain.biomeWeightsAt(460, -60);
    const eastGround = terrain.heightAt(460, -60);
    const eastClimate = climate.sample(vec3(460, eastGround + 18, -60), 18, false, 0);
    expect(eastWeights.desert).toBeGreaterThan(0.6);
    expect(eastClimate.tempC).toBeGreaterThan(northClimate.tempC + 15);
    expect(eastClimate.humidity).toBeLessThan(westClimate.humidity - 0.35);
    expect(eastClimate.dustOnGlass).toBeGreaterThan(0.15);

    // 4. South (z > 420): Open Ocean Coastline & Offshore Sea-Stacks
    const southWeights = terrain.biomeWeightsAt(0, 520);
    expect(southWeights.ocean).toBeGreaterThan(0.65);
    let maxSouthWaterDepth = 0;
    let foundSouthOpenWater = false;
    for (let sx = -160; sx <= 160; sx += 40) {
      const s = terrain.sample(vec3(sx, 42, 520));
      if (s.overWater) {
        foundSouthOpenWater = true;
        maxSouthWaterDepth = Math.max(maxSouthWaterDepth, s.waterDepth);
      }
    }
    expect(foundSouthOpenWater).toBe(true);
    expect(maxSouthWaterDepth).toBeGreaterThan(8);

    // 5. Verify all 5 campaign encounters initialize with matching climateConfig, safe spawns above ground & water, and finite telemetry
    for (const enc of ENCOUNTERS) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: enc.id,
        title: enc.title,
        subtitle: enc.subtitle,
        bpm: enc.bpm,
        shearLayers: enc.shearLayers,
        thermals: enc.thermals,
        skylabActive: enc.skylabActive,
        hudDisabledPureFlow: enc.hudDisabledPureFlow,
        calibrationRings: enc.calibrationRings,
        terrainConfig: enc.terrainConfig,
        climateConfig: enc.climateConfig,
        planetarySystem: enc.planetarySystem,
        spawns: [
          {
            id: 'player',
            name: 'Operator',
            isPlayer: true,
            tier: enc.recommendedTier,
            upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true, governorStripped: false },
            pos: enc.playerSpawnPos,
            vel: enc.playerSpawnVel,
            autoTrim: true,
          },
        ],
      });

      const sig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      const p = sim.getPlayer()!;
      const surfaceY = Math.max(
        sim.terrain.heightAt(p.pos.x, p.pos.z),
        sim.terrain.waterHeightAt(p.pos.x, p.pos.z)
      );
      expect(p.pos.y).toBeGreaterThan(surfaceY + 80);
      expect(sig.climateId).toBe(enc.climateConfig.id);
      expect(p.aero.climateId).toBe(enc.climateConfig.id);
      expect(Number.isFinite(sig.tempC)).toBe(true);
      expect(Number.isFinite(sig.humidity)).toBe(true);
      expect(Number.isFinite(p.aero.airspeed)).toBe(true);
      expect(sim.climate.config.waterfalls.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('29. Round 2A Deep Hyper-Realism: Unified Hero Waterfalls + Stereo Pan, 38m Sea-Spray Sync, Water-Skip Splash vs Rock Scrape, In-Cloud Convective Buoyancy & Alpine Wing Icing', () => {
    // (a) Unified hero waterfall coordinates in Aurelia-79 & Calypso-4 sit cleanly above/in-front of rock
    //     along the opening river sightline and emit accurate left/right stereo waterfallPan!
    for (const encId of ['calibration', 'velvet_shear'] as const) {
      const enc = ENCOUNTERS.find((e) => e.id === encId)!;
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: enc.id,
        title: enc.title,
        subtitle: enc.subtitle,
        bpm: enc.bpm,
        shearLayers: [],
        thermals: [],
        terrainConfig: enc.terrainConfig,
        climateConfig: enc.climateConfig,
        planetarySystem: enc.planetarySystem,
        spawns: [
          {
            id: 'player',
            name: 'Operator',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: BASE_UPGRADES,
            pos: enc.playerSpawnPos,
            vel: enc.playerSpawnVel,
            autoTrim: true,
          },
        ],
      });

      const terrainFalls = sim.terrain.placeWaterfallsForBiome();
      expect(sim.climate.config.waterfalls.length).toBe(terrainFalls.length);
      expect(terrainFalls.length).toBeGreaterThanOrEqual(2);

      // At least 2 hero 80m-145m waterfalls sit along the opening canyon sightline (z in [-680, -200])
      const openingHeroFalls = terrainFalls.filter(
        (wf) => wf.topPos.z <= -200 && wf.topPos.z >= -680 && wf.dropHeight >= 80 && wf.dropHeight <= 145
      );
      expect(openingHeroFalls.length).toBeGreaterThanOrEqual(2);

      // Verify 1:1 coordinate sync and unobstructed parabolic curtain clearance in front of sheer cliff alcove!
      const waterY = sim.terrain.waterHeightAt(0, 0);
      for (let i = 0; i < terrainFalls.length; i++) {
        const wf = sim.climate.config.waterfalls[i];
        expect(wf.id).toBe(terrainFalls[i].id);
        expect(wf.topPos.x).toBeCloseTo(terrainFalls[i].topPos.x, 4);
        expect(wf.topPos.y).toBeCloseTo(terrainFalls[i].topPos.y, 4);
        expect(wf.topPos.z).toBeCloseTo(terrainFalls[i].topPos.z, 4);

        const profile = sim.terrain.sampleWaterfallClearProfile(wf, 10);
        // Mid-curtain points (v = 0.2..0.8) sit cleanly IN FRONT OF / ABOVE terrain (never buried!)
        const midSamples = profile.filter((pt) => pt.v >= 0.2 && pt.v <= 0.8);
        expect(midSamples.length).toBeGreaterThanOrEqual(5);
        for (const pt of midSamples) {
          expect(pt.clearanceY).toBeGreaterThan(8.0);
        }
        // Plunge base enters water cleanly (terrain beneath plunge pool is below waterY)
        const basePt = profile[profile.length - 1];
        expect(basePt.terrainY).toBeLessThan(waterY);
      }

      // Stereo waterfallPan: place level player in clear air above the canyon river beside a LEFT-wall
      // waterfall (facing +X) vs a RIGHT-wall waterfall (facing -X)!
      const wfLeft = sim.climate.config.waterfalls.find((w) => w.facingDir.x > 0.5)!;
      const wfRight = sim.climate.config.waterfalls.find((w) => w.facingDir.x < -0.5)!;
      expect(wfLeft).toBeDefined();
      expect(wfRight).toBeDefined();

      const player = sim.getPlayer()!;
      player.quat = qFromAxisAngle(vec3(0, 1, 0), 0); // Facing -Z, rightWorld = (+1, 0, 0)
      player.omega = vec3(0, 0, 0);
      player.vel = vec3(0, 0, -75);

      // Clear air in front of LEFT-wall waterfall => waterfall is in player's LEFT ear (waterfallPan < -0.5)
      player.pos = vec3(wfLeft.topPos.x + 85, wfLeft.topPos.y - 25, wfLeft.topPos.z);
      const sigLeftWf = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      expect(sigLeftWf.waterfallPan!).toBeLessThan(-0.5);

      // Clear air in front of RIGHT-wall waterfall => waterfall is in player's RIGHT ear (waterfallPan > +0.5)
      player.quat = qFromAxisAngle(vec3(0, 1, 0), 0);
      player.omega = vec3(0, 0, 0);
      player.vel = vec3(0, 0, -75);
      player.pos = vec3(wfRight.topPos.x - 85, wfRight.topPos.y - 25, wfRight.topPos.z);
      const sigRightWf = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      expect(sigRightWf.waterfallPan!).toBeGreaterThan(0.5);

      // Far away (> 900m) => waterfallPan cleanly attenuates to 0
      player.pos = vec3(wfLeft.topPos.x, 700, 1600);
      const sigFarWf = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      expect(Math.abs(sigFarWf.waterfallPan!)).toBeLessThan(0.01);
    }

    // (b) Sea-spray AGL sync (AGL = 26m over Pelagia-54 ocean produces seaSprayOnGlass > 0.1, matching 38m HUD banner!)
    const pelagia = ENCOUNTERS.find((e) => e.id === 'twin_mirrors')!;
    const seaLevel = pelagia.terrainConfig.waterLevel ?? 42;
    const oceanSim = new FluidSimEngine(1979);
    oceanSim.initWorld({
      encounterId: pelagia.id,
      title: pelagia.title,
      subtitle: pelagia.subtitle,
      bpm: pelagia.bpm,
      shearLayers: [],
      thermals: [],
      terrainConfig: pelagia.terrainConfig,
      climateConfig: pelagia.climateConfig,
      planetarySystem: pelagia.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Saucer',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: { ...BASE_UPGRADES, counterRotatingRotor: true },
          pos: vec3(0, seaLevel + 26, 0), // AGL = 26m (< 38m banner threshold!)
          vel: vec3(0, 0, -78),
        },
      ],
    });
    const spray26Sig = oceanSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(spray26Sig.overWater).toBe(true);
    expect(spray26Sig.playerAgl!).toBeGreaterThan(24);
    expect(spray26Sig.playerAgl!).toBeLessThan(28);
    expect(spray26Sig.seaSprayOnGlass!).toBeGreaterThan(0.1);
    expect(oceanSim.getPlayer()!.aero.seaSprayOnGlass!).toBeGreaterThan(0.1);

    // Above 38m AGL, seaSprayOnGlass clears smoothly to 0
    const pelagiaClimate = new ClimateField(pelagia.climateConfig);
    expect(pelagiaClimate.sample(vec3(0, seaLevel + 42, 0), 42, true, 0, 78).seaSprayOnGlass).toBe(0);

    // Also verify Pelagia-54 has submerged turquoise coral shoal shelves (waterDepth 1..12m) around island perimeters!
    let foundCoralShoal = false;
    for (let x = 160; x <= 700 && !foundCoralShoal; x += 25) {
      for (let z = -600; z <= 200 && !foundCoralShoal; z += 25) {
        const ts = oceanSim.terrain.sample(vec3(x, seaLevel + 20, z));
        if (ts.overWater && ts.waterDepth >= 1.0 && ts.waterDepth <= 12.0) {
          foundCoralShoal = true;
        }
      }
    }
    expect(foundCoralShoal).toBe(true);

    // (c) Hydrodynamic water-skip splash triggers recentWaterSplash = true WITHOUT recentTerrainScrape!
    const oceanCraft = oceanSim.getPlayer()!;
    oceanCraft.pos = vec3(0, seaLevel + 1.4, -40);
    oceanCraft.vel = vec3(0, -12, -80);
    const speedBeforeSkip = Math.hypot(oceanCraft.vel.x, oceanCraft.vel.z);
    const waterSkipSig = oceanSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(waterSkipSig.recentWaterSplash).toBe(true);
    expect(waterSkipSig.recentTerrainScrape).toBe(false);
    expect(oceanCraft.vel.y).toBeGreaterThanOrEqual(2.0);
    // Mild hydrodynamic speed damping applied during water skip
    expect(Math.hypot(oceanCraft.vel.x, oceanCraft.vel.z)).toBeLessThan(speedBeforeSkip);

    // Dry rock contact strictly triggers recentTerrainScrape = true WITHOUT recentWaterSplash!
    const calypso = ENCOUNTERS.find((e) => e.id === 'velvet_shear')!;
    const rockSim = new FluidSimEngine(1979);
    rockSim.initWorld({
      encounterId: calypso.id,
      title: calypso.title,
      subtitle: calypso.subtitle,
      bpm: calypso.bpm,
      shearLayers: [],
      thermals: [],
      terrainConfig: calypso.terrainConfig,
      climateConfig: calypso.climateConfig,
      planetarySystem: calypso.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: BASE_UPGRADES,
          pos: vec3(220, 220, -120),
          vel: vec3(0, -15, -70),
        },
      ],
    });
    const rockCraft = rockSim.getPlayer()!;
    const dryGroundH = rockSim.terrain.heightAt(220, -120);
    expect(dryGroundH).toBeGreaterThan(rockSim.terrain.waterHeightAt(220, -120) + 10);
    rockCraft.pos = vec3(220, dryGroundH + 0.6, -120);
    rockCraft.vel = vec3(0, -15, -70);
    const rockSig = rockSim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(rockSig.recentTerrainScrape).toBe(true);
    expect(rockSig.recentWaterSplash).toBe(false);

    // (d) In-cloud convective cumulus buoyancy updraft core & mild cloud turbulence
    const jungleClimate = new ClimateField(getClimatePreset('tropical_jungle'));
    const cloudFlowField = new FlowField();
    cloudFlowField.reset([], [], false);
    // Find a dense cumulus cloud core inside tropical_jungle's cloud deck
    let cloudCorePos = vec3(0, 400, 0);
    let maxCloudDensity = 0;
    for (let x = -600; x <= 600; x += 40) {
      for (let z = -600; z <= 600; z += 40) {
        const probe = vec3(x, 405, z);
        const d = jungleClimate.sampleCloudDensity(probe, 0);
        if (d > maxCloudDensity) {
          maxCloudDensity = d;
          cloudCorePos = probe;
        }
      }
    }
    expect(maxCloudDensity).toBeGreaterThan(0.5);
    const cloudFlow = cloudFlowField.sample(cloudCorePos, 0, undefined, undefined, undefined, jungleClimate);
    expect(cloudFlow.velocity.y).toBeGreaterThan(1.0);
    expect(cloudFlow.thermalUpdraft).toBeGreaterThan(1.0);
    expect(cloudFlow.turbulence).toBeGreaterThan(0.18);

    // (e) Alpine wing icing accumulates in freezing moist air, adds parasitic drag & tightens stall margin,
    //     and melts quickly when descending into warm air (> 2°C)!
    const runIcingCase = (freezing: boolean) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'test_icing',
        title: 'Icing Lab',
        subtitle: '',
        bpm: 120,
        shearLayers: [],
        thermals: [],
        climateConfig: {
          ...getClimatePreset('alpine_mountains'),
          seaLevelTempC: freezing ? -4.0 : 18.0,
          baseHumidity: 0.85,
          lapseRateCPerKm: 6.5,
        },
        spawns: [
          {
            id: 'player',
            name: 'Operator',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: BASE_UPGRADES,
            pos: vec3(0, 520, 0),
            vel: vec3(0, 0, -78),
            autoTrim: true,
          },
        ],
      });
      const craft = sim.getPlayer()!;
      const holdThrottle = 0.28;
      let lastSig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      for (let i = 0; i < 360; i++) {
        craft.controls.throttle = holdThrottle;
        lastSig = sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
      }
      return { sim, craft, lastSig };
    };

    const iced = runIcingCase(true);
    const clean = runIcingCase(false);
    expect(iced.lastSig.icingFactor!).toBeGreaterThan(0.35);
    expect(iced.craft.aero.icingFactor!).toBeGreaterThan(0.35);
    expect(clean.lastSig.icingFactor!).toBe(0);
    // Wing ice adds parasitic drag (higher Cd) and reduces stall margin compared to clean air!
    expect(iced.craft.aero.cd).toBeGreaterThan(clean.craft.aero.cd * 1.04);
    expect(iced.craft.aero.stallMargin).toBeLessThan(clean.craft.aero.stallMargin);

    // Warm air (> 2°C) melts accumulated wing ice rapidly
    const iceBeforeMelt = iced.craft.aero.icingFactor!;
    iced.sim.climate.config.seaLevelTempC = 22.0;
    for (let i = 0; i < 240; i++) {
      iced.sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    }
    expect(iced.craft.aero.icingFactor!).toBeLessThan(iceBeforeMelt * 0.25);
  });

  it('30. Round 5A Scenic Open-World Geography & Landmark Contracts: all 5 worlds generate terrain-snapped landmarks, diverse open landscapes, mirror salt playa, Bora-Bora atoll & volcano geothermal plume', () => {
    const allSeenKinds = new Set<string>();

    // (a) Verify all 5 worlds generate 3-5 valid terrain-snapped ScenicLandmarkDef[] synced on sim.landmarks
    //     and never collide with spawn points or Act 00 calibration gates!
    for (const enc of ENCOUNTERS) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: enc.id,
        title: enc.title,
        subtitle: enc.subtitle,
        bpm: enc.bpm,
        shearLayers: [],
        thermals: [],
        calibrationRings: enc.calibrationRings,
        terrainConfig: enc.terrainConfig,
        climateConfig: enc.climateConfig,
        planetarySystem: enc.planetarySystem,
        spawns: [
          {
            id: 'player',
            name: 'Operator',
            isPlayer: true,
            tier: enc.recommendedTier,
            upgrades: BASE_UPGRADES,
            pos: enc.playerSpawnPos,
            vel: enc.playerSpawnVel,
            autoTrim: true,
          },
        ],
      });

      const fromTerrain = sim.terrain.placeLandmarksForBiome();
      expect(sim.landmarks.length).toBe(fromTerrain.length);
      expect(sim.landmarks.length).toBeGreaterThanOrEqual(3);
      expect(sim.landmarks.length).toBeLessThanOrEqual(10);

      const waterY = sim.terrain.waterHeightAt(0, 0);
      for (let i = 0; i < sim.landmarks.length; i++) {
        const lm = sim.landmarks[i];
        allSeenKinds.add(lm.kind);
        expect(lm.id).toBe(fromTerrain[i].id);
        expect(Number.isFinite(lm.pos.x)).toBe(true);
        expect(Number.isFinite(lm.pos.y)).toBe(true);
        expect(Number.isFinite(lm.pos.z)).toBe(true);
        expect(Number.isFinite(lm.yaw)).toBe(true);
        expect(lm.span).toBeGreaterThan(20);
        expect(lm.height).toBeGreaterThan(20);

        // Strictly terrain- or water-surface snapped!
        const groundY = sim.terrain.heightAt(lm.pos.x, lm.pos.z);
        const expectedAnchorY =
          lm.kind === 'sea_arch'
            ? waterY
            : lm.kind === 'ice_arch' || lm.kind === 'karst_bridge' || lm.kind === 'ocean_rig'
              ? Math.max(groundY, waterY)
              : groundY;
        expect(lm.pos.y).toBeCloseTo(expectedAnchorY, 3);

        // Must never collide with player spawn
        const spawnDist = Math.hypot(
          lm.pos.x - enc.playerSpawnPos.x,
          lm.pos.z - enc.playerSpawnPos.z
        );
        expect(spawnDist).toBeGreaterThan(lm.span * 0.7 + 45);

        // Must never collide with Act 00 calibration gates
        for (const ring of enc.calibrationRings ?? []) {
          const gateDist = Math.hypot(lm.pos.x - ring.pos.x, lm.pos.z - ring.pos.z);
          expect(gateDist).toBeGreaterThan(lm.span * 0.5 + ring.radius);
        }
      }
    }

    // All 8 iconic landmark kinds exist across the 5 campaign worlds
    for (const kind of [
      'ice_arch',
      'karst_bridge',
      'sea_arch',
      'desert_arch',
      'observatory_dome',
      'ocean_rig',
      'solar_array',
      'volcano_vent',
    ]) {
      expect(allSeenKinds.has(kind)).toBe(true);
    }

    // (b) Aurelia-79: Wide Glacial Amphitheater, Broad Alpine Tarn Lake (>= 240m wide), Soaring Peaks & Ice Arch + Observatory
    const aurelia = new TerrainField(getTerrainPreset('aurelia_mesa'));
    const aureliaLandmarks = aurelia.placeLandmarksForBiome();
    expect(aureliaLandmarks.some((l) => l.kind === 'ice_arch')).toBe(true);
    expect(aureliaLandmarks.some((l) => l.kind === 'observatory_dome')).toBe(true);
    const tarnCenterX = aurelia.riverCenterX(-560);
    let tarnWetSamples = 0;
    let maxCirquePeak = 0;
    for (let x = tarnCenterX - 360; x <= tarnCenterX + 360; x += 15) {
      const ts = aurelia.sample(vec3(x, 220, -560));
      if (ts.overWater) tarnWetSamples++;
      if (ts.height > maxCirquePeak) maxCirquePeak = ts.height;
    }
    expect(tarnWetSamples * 15).toBeGreaterThanOrEqual(240);
    expect(maxCirquePeak).toBeGreaterThan(250);

    // (c) Calypso-4: Wide Flooded Rainforest Delta, Flat-Topped Roraima Tepui Mesas, Karst Bridges & 120m+ Cataracts
    const calypso = new TerrainField(getTerrainPreset('calypso_canyon'));
    const calypsoLandmarks = calypso.placeLandmarksForBiome();
    expect(calypsoLandmarks.filter((l) => l.kind === 'karst_bridge').length).toBeGreaterThanOrEqual(2);
    const calypsoFalls = calypso.placeWaterfallsForBiome();
    expect(calypsoFalls.filter((wf) => wf.dropHeight >= 120).length).toBeGreaterThanOrEqual(3);
    const deltaCenterX = calypso.riverCenterX(-430);
    let deltaWetCount = 0;
    let maxTepuiH = 0;
    for (let x = deltaCenterX - 320; x <= deltaCenterX + 320; x += 15) {
      const ts = calypso.sample(vec3(x, 240, -430));
      if (ts.overWater) deltaWetCount++;
      if (ts.height > maxTepuiH) maxTepuiH = ts.height;
    }
    expect(deltaWetCount * 15).toBeGreaterThanOrEqual(150);
    expect(maxTepuiH).toBeGreaterThan(160);

    // (d) Pelagia-54: Broad Crescent Bora-Bora Coral Lagoon + Deep Open Ocean + Sea-Arches + Ocean Rig + Steaming Volcano Geothermal Plume
    const pelagiaEnc = ENCOUNTERS.find((e) => e.id === 'twin_mirrors')!;
    const pelagiaSim = new FluidSimEngine(1979);
    pelagiaSim.initWorld({
      encounterId: pelagiaEnc.id,
      title: pelagiaEnc.title,
      subtitle: pelagiaEnc.subtitle,
      bpm: pelagiaEnc.bpm,
      shearLayers: [],
      thermals: [], // Empty encounter thermals: volcano_vent MUST synthesize its own geothermal plume!
      terrainConfig: pelagiaEnc.terrainConfig,
      climateConfig: pelagiaEnc.climateConfig,
      planetarySystem: pelagiaEnc.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Saucer',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: BASE_UPGRADES,
          pos: pelagiaEnc.playerSpawnPos,
          vel: pelagiaEnc.playerSpawnVel,
        },
      ],
    });
    expect(pelagiaSim.landmarks.filter((l) => l.kind === 'sea_arch').length).toBeGreaterThanOrEqual(2);
    expect(pelagiaSim.landmarks.some((l) => l.kind === 'ocean_rig')).toBe(true);
    const volcanoLm = pelagiaSim.landmarks.find((l) => l.kind === 'volcano_vent')!;
    expect(volcanoLm).toBeDefined();
    expect(volcanoLm.pos.y).toBeGreaterThan(150);

    // Geothermal updraft plume rises cleanly above the steaming volcano caldera!
    const plumeProbe = vec3(volcanoLm.pos.x, volcanoLm.pos.y + 140, volcanoLm.pos.z);
    const plumeFlow = pelagiaSim.flowField.sample(
      plumeProbe,
      1.0,
      undefined,
      pelagiaSim.terrain,
      pelagiaSim.gravity,
      pelagiaSim.climate
    );
    expect(plumeFlow.thermalUpdraft).toBeGreaterThan(4.0);
    expect(plumeFlow.velocity.y).toBeGreaterThan(4.0);

    // Verify broad turquoise coral lagoon (waterDepth 1.5..11m) AND deep endless open ocean (waterDepth > 22m)
    let lagoonCells = 0;
    let deepOceanCells = 0;
    for (let x = -500; x <= 700; x += 40) {
      for (let z = -700; z <= 500; z += 40) {
        const ts = pelagiaSim.terrain.sample(vec3(x, 120, z));
        if (ts.overWater && ts.waterDepth >= 1.5 && ts.waterDepth <= 11.0) lagoonCells++;
        if (ts.overWater && ts.waterDepth >= 22.0) deepOceanCells++;
      }
    }
    expect(lagoonCells).toBeGreaterThanOrEqual(45);
    expect(deepOceanCells).toBeGreaterThanOrEqual(80);

    // (e) Sahara-Prime: Sweeping Namibian Erg Dunes + Monument Valley Buttes + Mirror Salt Playa + Circular Artesian Oasis Caldera
    const sahara = new TerrainField(getTerrainPreset('hyperion_trench'));
    const saharaLandmarks = sahara.placeLandmarksForBiome();
    expect(saharaLandmarks.filter((l) => l.kind === 'desert_arch').length).toBeGreaterThanOrEqual(2);
    expect(saharaLandmarks.some((l) => l.kind === 'solar_array')).toBe(true);

    // Mirror-flat Salt Playa basin (saltPlayaMaskAt > 0.5, ultra-low slope, dry above waterLevel)
    const playaCenterMask = sahara.saltPlayaMaskAt(340, -240);
    const playaSample = sahara.sample(vec3(340, 80, -240));
    expect(playaCenterMask).toBeGreaterThan(0.85);
    expect(playaSample.overWater).toBe(false);
    expect(Math.hypot(playaSample.slopeGradX, playaSample.slopeGradZ)).toBeLessThan(0.05);

    // Wide Circular Emerald Artesian Spring Oasis Caldera centered near (-120, -420)
    const oasisCenter = sahara.sample(vec3(-120, 80, -420));
    expect(oasisCenter.overWater).toBe(true);
    expect(oasisCenter.riverFactor).toBeGreaterThan(0.85);
    expect(oasisCenter.waterDepth).toBeGreaterThan(3.5);
    let oasisRingWet = 0;
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const sx = -120 + Math.cos(ang) * 105;
      const sz = -420 + Math.sin(ang) * 105;
      if (sahara.sample(vec3(sx, 80, sz)).overWater) oasisRingWet++;
    }
    expect(oasisRingWet).toBe(8);

    // Sweeping Erg sand dunes dominate open desert while Monument Buttes tower > 175m
    let ergDuneCells = 0;
    let totalSampled = 0;
    let maxButteH = 0;
    for (let x = -700; x <= 700; x += 70) {
      for (let z = -800; z <= 500; z += 70) {
        const ts = sahara.sample(vec3(x, 260, z));
        totalSampled++;
        if (!ts.overWater && ts.height >= 24 && ts.height <= 110 && (ts.saltPlayaFactor ?? 0) < 0.5) {
          ergDuneCells++;
        }
        if (ts.height > maxButteH) maxButteH = ts.height;
      }
    }
    expect(ergDuneCells / totalSampled).toBeGreaterThan(0.55);
    expect(maxButteH).toBeGreaterThan(175);

    // (f) Gaia-79 Grand Planetary Traverse: 4 quadrant iconic landmarks + Eastern Salt Playa
    const gaia = new TerrainField(getTerrainPreset('orrery_lab'));
    const gaiaLandmarks = gaia.placeLandmarksForBiome();
    expect(gaiaLandmarks.some((l) => l.kind === 'ice_arch' && l.pos.z < -300)).toBe(true);
    expect(gaiaLandmarks.some((l) => l.kind === 'karst_bridge' && l.pos.x < -150)).toBe(true);
    expect(gaiaLandmarks.some((l) => l.kind === 'desert_arch' && l.pos.x > 250)).toBe(true);
    expect(gaiaLandmarks.some((l) => l.kind === 'sea_arch' && l.pos.z > 220)).toBe(true);
    expect(gaia.saltPlayaMaskAt(560, -180)).toBeGreaterThan(0.5);
  });
});
