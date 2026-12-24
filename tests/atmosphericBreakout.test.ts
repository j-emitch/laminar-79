import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import {
  classifyAtmosphereLayer,
  computeBreakoutDeltaVRemaining,
  computeMaxQAndReentry,
  computeWorldAtmosphereProfile,
  evaluateEntryCorridor,
  getOrbitalDestinations,
  vectorInSpace,
} from '../src/sim/passage';
import { vec3, quatIdentity } from '../src/sim/math';

function profileForWorld(worldId: string) {
  const enc = ENCOUNTERS.find((e) => e.id === worldId)!;
  return computeWorldAtmosphereProfile(enc.planetarySystem!);
}

describe('Atmospheric breakout, Max-Q, reentry heat, and orbital destination bearings', () => {
  it('orders planet-specific Karman altitudes physically and preserves exact Aurelia 1200/760 baseline', () => {
    const pelagia = profileForWorld('twin_mirrors');
    const orion = profileForWorld('roche_slingshot');
    const calypso = profileForWorld('velvet_shear');
    const aurelia = profileForWorld('calibration');
    const vulcan = profileForWorld('vulcan_caldera');
    const sahara = profileForWorld('grand_harmonic');

    expect(aurelia.karmanAltitudeM).toBe(1200);
    expect(aurelia.breakoutStartM).toBe(760);
    expect(pelagia.karmanAltitudeM).toBeLessThan(orion.karmanAltitudeM);
    expect(orion.karmanAltitudeM).toBeLessThan(calypso.karmanAltitudeM);
    expect(calypso.karmanAltitudeM).toBeLessThan(aurelia.karmanAltitudeM);
    expect(aurelia.karmanAltitudeM).toBeLessThan(vulcan.karmanAltitudeM);
    expect(vulcan.karmanAltitudeM).toBeLessThan(sahara.karmanAltitudeM);
  });

  it('computes Max-Q dynamic pressure load and steep reentry heating across interface band', () => {
    const profile = profileForWorld('calibration');
    const maxQ = computeMaxQAndReentry(300, 145, 10, 1.15, profile);
    expect(maxQ.maxQFactor).toBeGreaterThan(0.75);
    expect(maxQ.reentryHeatFactor).toBeLessThan(0.05);

    const reentry = computeMaxQAndReentry(820, 155, -48, 0.72, profile);
    expect(reentry.reentryHeatFactor).toBeGreaterThan(0.5);
    expect(reentry.karmanFraction).toBeCloseTo(820 / 1200, 3);

    const vacuum = computeMaxQAndReentry(1800, 160, -50, 0, profile);
    expect(vacuum.maxQFactor).toBe(0);
    expect(vacuum.reentryHeatFactor).toBe(0);
    expect(vacuum.karmanFraction).toBeGreaterThan(1.4);
  });

  it('scales vacuum escape thrust inversely with gravity across low-g and high-g worlds', () => {
    const lowEnc = ENCOUNTERS.find((e) => e.id === 'twin_mirrors')!;
    const highEnc = ENCOUNTERS.find((e) => e.id === 'grand_harmonic')!;
    const lowProfile = computeWorldAtmosphereProfile(lowEnc.planetarySystem!);
    const highProfile = computeWorldAtmosphereProfile(highEnc.planetarySystem!);

    const makeCraft = () => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        ...lowEnc,
        encounterId: lowEnc.id,
        expedition: true,
        spawns: [
          {
            id: 'p',
            name: 'Pilot',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
            pos: vec3(0, 1600, 0),
            vel: vec3(0, 0, -90),
          },
        ],
      });
      const c = sim.getPlayer()!;
      c.quat = quatIdentity();
      c.controls.throttle = 1.0;
      return c;
    };

    const cLow = makeCraft();
    const cHigh = makeCraft();
    const makeWrench = () => ({
      forceWorld: vec3(0, 0, 0),
      poweredWorld: vec3(0, 0, 0),
      torqueBody: vec3(0, 0, 0),
      alpha: 0,
      beta: 0,
      alphaDot: 0,
      effectiveCl: 0,
      effectiveCd: 0,
      separationX: 1,
      stallMargin: 1,
      buffet: 0,
      liftTotal: 0,
      dragTotal: 0,
      coandaSectors: Array(8).fill(1),
      sculptRingTriggered: false,
      machNumber: 0.3,
      speedOfSound: 340,
      prandtlGlauertFactor: 1,
      tailDownwashRad: 0,
      leftWingSepX: 1,
      rightWingSepX: 1,
      wingBendLeftRad: 0,
      wingBendRightRad: 0,
      wingFlutterLeftRad: 0,
      wingFlutterRightRad: 0,
    });
    const wLow = makeWrench();
    const wHigh = makeWrench();
    vectorInSpace(cLow, wLow, 1, lowProfile.surfaceGravity, lowProfile);
    vectorInSpace(cHigh, wHigh, 1, highProfile.surfaceGravity, highProfile);
    // Low-g Pelagia gives stronger forward drive delta-V than high-g Sahara
    expect(Math.abs(wLow.forceWorld.z)).toBeGreaterThan(Math.abs(wHigh.forceWorld.z));
  });

  it('exposes 7 distinct orbital destination bearings per world with N=+1 and S=-1', () => {
    for (const world of FLIGHT_WORLDS) {
      const dests = getOrbitalDestinations(world);
      expect(dests).toHaveLength(7);
      const uniqueWorlds = new Set(dests.map((d) => d.world));
      expect(uniqueWorlds.size).toBe(7);
      expect(uniqueWorlds.has(world)).toBe(false);
      const uniqueBearings = new Set(dests.map((d) => Number(d.bearingRad.toFixed(3))));
      expect(uniqueBearings.size).toBe(7);
      expect(dests[0].isCircuitNorth).toBe(true);
      expect(dests[0].bearingRad).toBe(0);
      expect(dests[1].isCircuitSouth).toBe(true);
      expect(dests[1].bearingRad).toBeCloseTo(Math.PI, 6);
    }
  });

  it('classifies all 4 atmospheric strata relative to each planet Karman interface', () => {
    for (const worldId of ['twin_mirrors', 'calibration', 'grand_harmonic'] as const) {
      const p = profileForWorld(worldId);
      const k = p.karmanAltitudeM;
      expect(classifyAtmosphereLayer(k * 0.12, p)).toBe('TROPOSPHERE');
      expect(classifyAtmosphereLayer(k * 0.45, p)).toBe('STRATOSPHERE');
      expect(classifyAtmosphereLayer(k * 0.78, p)).toBe('MESOSPHERE');
      expect(classifyAtmosphereLayer(k * 1.02, p)).toBe('EXOSPHERE');
    }
    const aurelia = profileForWorld('calibration');
    expect(classifyAtmosphereLayer(-50, aurelia)).toBe('TROPOSPHERE');
    expect(classifyAtmosphereLayer(Number.NaN, aurelia)).toBe('TROPOSPHERE');
  });

  it('evaluates OPTIMAL, STEEP, and SHALLOW re-entry corridors from descent rate and heat', () => {
    expect(evaluateEntryCorridor(-22, 110, 0.25)).toBe('OPTIMAL');
    expect(evaluateEntryCorridor(-48, 110, 0.58)).toBe('STEEP');
    expect(evaluateEntryCorridor(-4, 110, 0.02)).toBe('SHALLOW');
  });

  it('orders breakout delta-V physically across worlds, zeros at Karman, and drops with climb rate', () => {
    const pelagia = profileForWorld('twin_mirrors');
    const orion = profileForWorld('roche_slingshot');
    const aurelia = profileForWorld('calibration');
    const vulcan = profileForWorld('vulcan_caldera');
    const sahara = profileForWorld('grand_harmonic');

    const dvPelagia = computeBreakoutDeltaVRemaining(300, 90, 0, pelagia);
    const dvOrion = computeBreakoutDeltaVRemaining(300, 90, 0, orion);
    const dvAurelia = computeBreakoutDeltaVRemaining(300, 90, 0, aurelia);
    const dvVulcan = computeBreakoutDeltaVRemaining(300, 90, 0, vulcan);
    const dvSahara = computeBreakoutDeltaVRemaining(300, 90, 0, sahara);

    expect(dvPelagia).toBeLessThan(dvOrion);
    expect(dvOrion).toBeLessThan(dvAurelia);
    expect(dvAurelia).toBeLessThan(dvVulcan);
    expect(dvVulcan).toBeLessThan(dvSahara);

    expect(computeBreakoutDeltaVRemaining(aurelia.karmanAltitudeM, 90, 0, aurelia)).toBe(0);
    expect(computeBreakoutDeltaVRemaining(aurelia.karmanAltitudeM + 200, 90, 20, aurelia)).toBe(0);

    const dvClimbing = computeBreakoutDeltaVRemaining(300, 90, 60, aurelia);
    expect(dvClimbing).toBeLessThan(dvAurelia);
  });
});
