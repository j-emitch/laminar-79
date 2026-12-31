import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { computeWorldAtmosphereProfile } from '../src/sim/passage';
import {
  computeReentryForces,
  createReentryForcesResult,
} from '../src/sim/spaceDynamics';
import type { CraftTierId, RawKeyState } from '../src/sim/types';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';

function createExpeditionSim(
  worldId: FlightWorld,
  tier: CraftTierId,
  startAltFrac: number,
  startSpeedZ = -151,
  startVy = -58
): FluidSimEngine {
  const enc = region(worldId);
  const sim = new FluidSimEngine(1979);
  const karmanM = computeWorldAtmosphereProfile(enc.planetarySystem).karmanAltitudeM;
  const startY = karmanM * startAltFrac;
  sim.initWorld({
    expedition: true,
    encounterId: enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    skylabActive: enc.skylabActive,
    hudDisabledPureFlow: false,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    spawns: [
      {
        id: 'player',
        name: 'Operator',
        isPlayer: true,
        tier,
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: true,
          vortexSculptor: true,
        },
        pos: { x: 0, y: startY, z: 0 },
        vel: { x: 0, y: startVy, z: startSpeedZ },
        harmony: 100,
        autoTrim: true,
      },
    ],
  });
  return sim;
}

function setupHotSteepReentry(
  worldId: FlightWorld,
  tier: CraftTierId,
  throttle: number,
  pitchAligned: boolean
): FluidSimEngine {
  const sim = createExpeditionSim(worldId, tier, 0.75, -151, -58);
  const player = sim.getPlayer()!;
  player.pos.x = 0;
  player.pos.y = 900;
  player.pos.z = 0;
  player.prevPos.x = 0;
  player.prevPos.y = 900;
  player.prevPos.z = 0;
  player.vel.x = 0;
  player.vel.y = -58;
  player.vel.z = -151;
  const halfPitch = pitchAligned ? Math.atan2(-58, 151) * 0.5 : 0;
  player.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
  player.prevQuat = { ...player.quat };
  player.omega.x = 0;
  player.omega.y = 0;
  player.omega.z = 0;
  player.controls.throttle = throttle;
  player.controls.throttleLever = throttle;
  flightOf(player).reentryHeat = 0.88;
  player.aero.reentryHeatFactor = 0.88;
  return sim;
}

describe('r20SpaceReentryGloc', () => {
  it('clears pitchCommand and disables Chronos dive / Mach assist during G-LOC blackout after pitchDown', () => {
    const sim = setupHotSteepReentry('calibration', 'chronos_dart', 1.0, true);
    const player = sim.getPlayer()!;
    const diveKeys: RawKeyState = {
      ...createEmptyRawKeys(),
      throttleUp: true,
      pitchDown: true,
    };

    // Prime active pitchDown stick command before blackout hits.
    for (let i = 0; i < 12; i++) {
      sim.step({ player: diveKeys }, FIXED_DT);
    }
    expect(player.controls.pitchCommand).toBe(-1);
    expect(player.controls.pitch).toBeLessThan(-0.25);

    // Trigger genuine G-LOC entry via cerebral perfusion exhaustion on high-G exposure.
    const phys = player._physiology!;
    phys.cerebralPerfusion = 0;
    phys.glocActive = true;
    phys.glocTimerSec = 3.0;
    phys.limpPitchCmd = 0.0;
    phys.limpRollCmd = 0.25;
    phys.limpYawCmd = 0.1;

    const internal = sim as unknown as {
      _highAltMachOut: { regime: string; extraAccelMs2: number; active: boolean };
    };
    const speedBefore = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    sim.step({ player: diveKeys }, FIXED_DT);
    const speedAfter = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    const dvDt = (speedAfter - speedBefore) / FIXED_DT;
    const seatG1 = player.flight?.pilotG ?? player.aero.gLoad;
    const thrustWork1 = player.aero.energyBudget?.thrust ?? 0;

    console.log(
      `[R20_GLOC_HOT] tick1 speed=${speedBefore.toFixed(2)}->${speedAfter.toFixed(2)} dvDt=${dvDt.toFixed(2)} pitchCmd=${player.controls.pitchCommand} glocActive=${player.aero.glocActive} seatG=${seatG1.toFixed(3)} thrustWork=${thrustWork1.toFixed(1)} regime=${internal._highAltMachOut.regime}`
    );

    expect(player.aero.glocActive).toBe(true);
    expect(player.controls.pitchCommand).toBe(0);
    expect(dvDt).toBeLessThan(0);

    // Also verify cool stratospheric Chronos dive (heat=0.20, boost=false, pitchDown=true) gets ZERO phantom Mach-assist thrust during G-LOC!
    const coolSim = createExpeditionSim('grand_harmonic', 'chronos_dart', 0.72, -190, -45);
    const coolPlayer = coolSim.getPlayer()!;
    const halfPitch = Math.atan2(-45, 190) * 0.5;
    coolPlayer.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
    coolPlayer.prevQuat = { ...coolPlayer.quat };
    coolPlayer.controls.throttle = 1.0;
    coolPlayer.controls.throttleLever = 1.0;
    flightOf(coolPlayer).reentryHeat = 0.20;
    coolPlayer.aero.reentryHeatFactor = 0.20;
    for (let i = 0; i < 8; i++) {
      coolSim.step({ player: diveKeys }, FIXED_DT);
    }
    expect(coolPlayer.controls.pitchCommand).toBe(-1);
    const coolSpeedPre = Math.hypot(coolPlayer.vel.x, coolPlayer.vel.y, coolPlayer.vel.z);

    // Keep heat cool right at G-LOC entry so only !playerBlackedOut blocks Mach assist / Chronos dive.
    flightOf(coolPlayer).reentryHeat = 0.20;
    coolPlayer.aero.reentryHeatFactor = 0.20;
    const coolPhys = coolPlayer._physiology!;
    coolPhys.cerebralPerfusion = 0;
    coolPhys.glocActive = true;
    coolPhys.glocTimerSec = 3.0;
    coolPhys.limpPitchCmd = 0.0;
    coolPhys.limpRollCmd = 0.0;
    coolPhys.limpYawCmd = 0.0;

    coolSim.step({ player: diveKeys }, FIXED_DT);
    const coolSpeedPost = Math.hypot(coolPlayer.vel.x, coolPlayer.vel.y, coolPlayer.vel.z);
    const coolDvDt = (coolSpeedPost - coolSpeedPre) / FIXED_DT;
    const coolSeatG = coolPlayer.flight?.pilotG ?? coolPlayer.aero.gLoad;
    console.log(
      `[R20_GLOC_COOL] speed=${coolSpeedPre.toFixed(2)}->${coolSpeedPost.toFixed(2)} dvDt=${coolDvDt.toFixed(2)} pitchCmd=${coolPlayer.controls.pitchCommand} glocActive=${coolPlayer.aero.glocActive} seatG=${coolSeatG.toFixed(3)}`
    );
    expect(coolPlayer.aero.glocActive).toBe(true);
    expect(coolPlayer.controls.pitchCommand).toBe(0);
    // Without 98 m/s² phantom Chronos dive thrust, speed cannot surge at ~+90 m/s² during blackout.
    expect(coolDvDt).toBeLessThan(35);
    expect(coolSeatG).toBeLessThan(6.0);
  });

  it('delivers real hot STEEP_REENTRY deceleration (<= -20 m/s²) with 1.0x dragSurgeAccel for idle and full-throttle Chronos-X holding pitchDown and tracks f1..f8 SEAT G', () => {
    const cases: Array<{ label: string; throttle: number; pitchDown: boolean; aligned: boolean }> = [
      { label: 'idle_aligned_level', throttle: 0.0, pitchDown: false, aligned: true },
      { label: 'idle_aligned_pitchDown', throttle: 0.0, pitchDown: true, aligned: true },
      { label: 'full_aligned_level', throttle: 1.0, pitchDown: false, aligned: true },
      { label: 'full_aligned_pitchDown', throttle: 1.0, pitchDown: true, aligned: true },
      { label: 'full_level_quat', throttle: 1.0, pitchDown: false, aligned: false },
    ];

    const expectedOut = createReentryForcesResult();
    const internalKey = '_reentryForcesOut';

    for (const c of cases) {
      const sim = setupHotSteepReentry('calibration', 'chronos_dart', c.throttle, c.aligned);
      const player = sim.getPlayer()!;
      const keys: RawKeyState = {
        ...createEmptyRawKeys(),
        throttleMode: 'persistent',
        throttleUp: c.throttle > 0.5,
        pitchDown: c.pitchDown,
      };
      const internal = sim as unknown as {
        [internalKey]: { dragSurgeAccel: number };
        _highAltMachOut: { regime: string; extraAccelMs2: number };
      };

      const v0 = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
      const vy0 = player.vel.y;
      const rho0 = player.flowSample?.density ?? 0.5;
      const heat0 = flightOf(player).reentryHeat ?? 0;

      sim.step({ player: keys }, FIXED_DT);

      const v1 = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
      const dvDt = (v1 - v0) / FIXED_DT;
      const seatG1 = player.flight?.pilotG ?? player.aero.gLoad;
      const actualDragSurge = internal[internalKey].dragSurgeAccel;
      const qx = player.quat.x;
      const qy = player.quat.y;
      const qz = player.quat.z;
      const qw = player.quat.w;
      const bankAbs = Math.abs(Math.atan2(-(2 * (qx * qy + qw * qz)), 1 - 2 * (qx * qx + qz * qz)));
      computeReentryForces(vy0, v0, player.flowSample?.density ?? rho0, bankAbs, heat0, false, expectedOut);

      const f1to8: string[] = [`f1=${seatG1.toFixed(3)}G`];
      let minSeatG = seatG1;
      let maxSeatG = seatG1;
      for (let f = 2; f <= 8; f++) {
        sim.step({ player: keys }, FIXED_DT);
        const sg = player.flight?.pilotG ?? player.aero.gLoad;
        minSeatG = Math.min(minSeatG, sg);
        maxSeatG = Math.max(maxSeatG, sg);
        f1to8.push(`f${f}=${sg.toFixed(3)}G`);
      }

      console.log(
        `[R20_HOT_STEEP:${c.label}] v=${v0.toFixed(2)}->${v1.toFixed(2)} dvDt=${dvDt.toFixed(2)}m/s² dragSurge=${actualDragSurge.toFixed(2)}(exp~${expectedOut.dragSurgeAccel.toFixed(2)}) regime=${internal._highAltMachOut.regime} gloc=${player.aero.glocActive} ${f1to8.join(' ')}`
      );

      if (c.aligned) {
        expect(player.aero.entryCorridor, `${c.label} entryCorridor`).toBe('STEEP');
        expect(dvDt, `${c.label} dvDt`).toBeLessThanOrEqual(-20);
        // Must apply 1.0x dragSurgeAccel (never 0.22x cut).
        expect(actualDragSurge, `${c.label} dragSurge >= 38 m/s²`).toBeGreaterThanOrEqual(38);
        expect(player.aero.glocActive, `${c.label} glocActive`).toBe(false);
        expect(minSeatG, `${c.label} min f1..8 seatG`).toBeGreaterThanOrEqual(4.3);
        expect(maxSeatG, `${c.label} max f1..8 seatG`).toBeLessThanOrEqual(5.6);
      }
    }

    // Also trace 120-tick Chronos-X hot steep with full throttle + level (plus sol_drifter 1..8)
    const solSim = setupHotSteepReentry('calibration', 'sol_drifter', 1.0, true);
    const solP = solSim.getPlayer()!;
    const solKeys: RawKeyState = { ...createEmptyRawKeys(), throttleUp: true };
    const solTrace: string[] = [];
    for (let f = 1; f <= 8; f++) {
      solSim.step({ player: solKeys }, FIXED_DT);
      const sg = solP.flight?.pilotG ?? solP.aero.gLoad;
      solTrace.push(`f${f}=${sg.toFixed(3)}G(v=${Math.hypot(solP.vel.x, solP.vel.y, solP.vel.z).toFixed(1)})`);
    }
    console.log(`[R20_HOT_STEEP_SOL_F1_8] ${solTrace.join(' ')}`);

    const sim120 = setupHotSteepReentry('calibration', 'chronos_dart', 1.0, true);
    const p120 = sim120.getPlayer()!;
    const fullKeys: RawKeyState = { ...createEmptyRawKeys(), throttleUp: true };
    let min120 = Infinity;
    let max120 = -Infinity;
    let min120Tick = -1;
    let max120Tick = -1;
    const sample120: string[] = [];
    for (let i = 0; i < 120; i++) {
      sim120.step({ player: fullKeys }, FIXED_DT);
      const sg = p120.flight?.pilotG ?? p120.aero.gLoad;
      if (sg < min120) {
        min120 = sg;
        min120Tick = i;
      }
      if (sg > max120) {
        max120 = sg;
        max120Tick = i;
      }
      if (i < 8 || i % 20 === 19 || i === 119) {
        sample120.push(`t${i}=${sg.toFixed(3)}G(v=${Math.hypot(p120.vel.x, p120.vel.y, p120.vel.z).toFixed(1)},vy=${p120.vel.y.toFixed(1)})`);
      }
    }
    const v120 = Math.hypot(p120.vel.x, p120.vel.y, p120.vel.z);
    console.log(
      `[R20_HOT_STEEP_120] minSeatG=${min120.toFixed(3)}@t${min120Tick} maxSeatG=${max120.toFixed(3)}@t${max120Tick} finalSpeed=${v120.toFixed(2)} finalVy=${p120.vel.y.toFixed(2)} finalAlt=${p120.pos.y.toFixed(1)} gloc=${p120.aero.glocActive}\n  ${sample120.join(' | ')}`
    );
  });

  it('tracks zero-GC pre-allocated prevPos and prevYaw on hoverboard and windsurf across deploy, hotSwap, and stepSpeeder', () => {
    const sim = createExpeditionSim('calibration', 'sol_drifter', 0.1, -60, 0);

    // After initWorld, both speeders have distinct pre-allocated prevPos snapped to pos & prevYaw.
    const hbInit = sim.getHoverboardState();
    const wsInit = sim.getWindsurfState();
    expect(hbInit.prevPos).toBeDefined();
    expect(hbInit.prevPos).not.toBe(hbInit.pos);
    expect(hbInit.prevPos).toEqual(hbInit.pos);
    expect(hbInit.prevYaw).toBe(hbInit.yaw);
    expect(wsInit.prevPos).toBeDefined();
    expect(wsInit.prevPos).not.toBe(wsInit.pos);
    expect(wsInit.prevPos).toEqual(wsInit.pos);
    expect(wsInit.prevYaw).toBe(wsInit.headingRad);

    // Hoverboard deploy -> zero first-tick jump -> 120 ticks zero-GC prevPos/prevYaw tracking
    sim.deploySpeeder('hoverboard', { x: 40, y: 20, z: 30 }, 0.75);
    const hb = sim.getHoverboardState();
    expect(hb.prevPos).toEqual(hb.pos);
    expect(hb.prevYaw).toBe(hb.yaw);
    const hbPrevRef = hb.prevPos!;
    expect(hbPrevRef).not.toBe(hb.pos);

    const rideInput = { ...createEmptySpeederControl(), forward: true, right: true };
    let prevX = hb.pos.x;
    let prevY = hb.pos.y;
    let prevZ = hb.pos.z;
    let prevYaw = hb.yaw;
    for (let i = 0; i < 120; i++) {
      sim.stepSpeeder(rideInput, FIXED_DT);
      expect(hb.prevPos).toBe(hbPrevRef);
      expect(hb.prevPos!.x).toBe(prevX);
      expect(hb.prevPos!.y).toBe(prevY);
      expect(hb.prevPos!.z).toBe(prevZ);
      expect(hb.prevYaw).toBe(prevYaw);
      prevX = hb.pos.x;
      prevY = hb.pos.y;
      prevZ = hb.pos.z;
      prevYaw = hb.yaw;
    }
    expect(Math.hypot(hb.pos.x - 40, hb.pos.z - 30)).toBeGreaterThan(1.0);
    expect(hb.yaw).not.toBeCloseTo(0.75, 2);

    // Defensive break of accidental alias on hoverboard prevPos
    hb.prevPos = hb.pos;
    sim.stepSpeeder(rideInput, FIXED_DT);
    expect(hb.prevPos).not.toBe(hb.pos);
    const hbNewRef = hb.prevPos!;
    sim.stepSpeeder(rideInput, FIXED_DT);
    expect(hb.prevPos).toBe(hbNewRef);

    // Windsurf deploy -> zero first-tick jump -> 120 ticks zero-GC prevPos/prevYaw tracking
    sim.deploySpeeder('windsurf', { x: -25, y: 12, z: -15 }, -0.6);
    const ws = sim.getWindsurfState();
    expect(ws.prevPos).toEqual(ws.pos);
    expect(ws.prevYaw).toBe(ws.headingRad);
    const wsPrevRef = ws.prevPos!;
    expect(wsPrevRef).not.toBe(ws.pos);

    prevX = ws.pos.x;
    prevY = ws.pos.y;
    prevZ = ws.pos.z;
    prevYaw = ws.headingRad;
    for (let i = 0; i < 120; i++) {
      sim.stepSpeeder(rideInput, FIXED_DT);
      expect(ws.prevPos).toBe(wsPrevRef);
      expect(ws.prevPos!.x).toBe(prevX);
      expect(ws.prevPos!.y).toBe(prevY);
      expect(ws.prevPos!.z).toBe(prevZ);
      expect(ws.prevYaw).toBe(prevYaw);
      prevX = ws.pos.x;
      prevY = ws.pos.y;
      prevZ = ws.pos.z;
      prevYaw = ws.headingRad;
    }
    expect(Math.hypot(ws.pos.x + 25, ws.pos.z + 15)).toBeGreaterThan(0.5);

    // Hot-swap windsurf -> hoverboard snaps prevPos/prevYaw after vertical clamp
    sim.exitOnFootToSpeeder('hoverboard');
    const hbSwap = sim.getHoverboardState();
    expect(hbSwap.prevPos).toBeDefined();
    expect(hbSwap.prevPos).not.toBe(hbSwap.pos);
    expect(hbSwap.prevPos).toEqual(hbSwap.pos);
    expect(hbSwap.prevYaw).toBe(hbSwap.yaw);
  });
});
