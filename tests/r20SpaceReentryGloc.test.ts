import { describe, expect, it } from 'vitest';
import { region, REGION_NAMES } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { computeWorldAtmosphereProfile } from '../src/sim/passage';
import {
  computeReentryForces,
  createReentryForcesResult,
  STD_GRAVITY_MS2,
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

describe('Shallow atmospheric skips', () => {
  it('limits adverse lift compensation and preserves roll authority and climb release', () => {
    const lift = (load: number, bank = 0, vy = 0) =>
      computeReentryForces(vy, 151, 0.7, bank, 0.88, false, undefined, load)
        .skipLiftAccel / STD_GRAVITY_MS2;
    expect(lift(-1.8) - 1.8).toBeCloseTo(lift(0), 5);
    expect(lift(-12)).toBeLessThanOrEqual(5);
    expect(lift(-1.8, Math.PI / 3)).toBeCloseTo(lift(-1.8) / 2, 5);
    expect(lift(-1.8, Math.PI / 2)).toBeCloseTo(0, 5);
    expect(lift(-1.8, 0, 3.2)).toBe(0);
  });

  it.each(Object.keys(REGION_NAMES) as FlightWorld[])(
    'rebounds under natural pitch evolution on %s without blacking out',
    world => {
      const sim = createExpeditionSim(world, 'chronos_dart', 0.75, -151, -7);
      const p = sim.getPlayer()!;
      const halfPitch = Math.atan2(-7, 151) * 0.5;
      p.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
      p.prevQuat = { ...p.quat };
      p.controls.throttle = p.controls.throttleLever = 1;
      p.aero.reentryHeatFactor = flightOf(p).reentryHeat = 0.88;
      const keys = { ...createEmptyRawKeys(), throttleUp: true };
      let samples = 0;
      for (let i = 0; i < 120; i++) {
        sim.step({ player: keys }, FIXED_DT);
        expect(p.aero.glocActive).toBe(false);
        // Check the actual pilot load, through the apex before lift starts fading.
        if (p.aero.entryCorridor !== 'SHALLOW' || p.vel.y > 0.2) continue;
        const g = p.flight?.pilotG ?? p.aero.gLoad;
        expect(g).toBeGreaterThanOrEqual(2.3);
        expect(g).toBeLessThanOrEqual(3);
        samples++;
      }
      expect(samples).toBeGreaterThan(10);
      expect(p.vel.y).toBeGreaterThan(0.2);
    }
  );
});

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

  it('eliminates idle-throttle phantom forward thrust, tapers prevHeat smoothly across 0.10..0.50 without cliff, and keeps waveDragScale === 1.0 during G-LOC, idle flight, and hot steep reentry', () => {
    // 1. Idle throttle (thr=0, !boostActive) in cool dive & reentry -> zero phantom forward thrust, d|v|/dt < 0, waveDragScale === 1.0
    const idleCases = [
      { label: 'cool_chronos_dive', altFrac: 0.72, vz: -190, vy: -35, heat: 0.05 },
      { label: 'cool_steep_reentry', altFrac: 0.75, vz: -151, vy: -58, heat: 0.10 },
      { label: 'mid_steep_reentry', altFrac: 0.75, vz: -151, vy: -58, heat: 0.25 },
      { label: 'hot_steep_reentry', altFrac: 0.75, vz: -151, vy: -58, heat: 0.45 },
    ];
    for (const c of idleCases) {
      const sim = createExpeditionSim('calibration', 'chronos_dart', c.altFrac, c.vz, c.vy);
      const p = sim.getPlayer()!;
      const halfPitch = Math.atan2(c.vy, Math.abs(c.vz)) * 0.5;
      p.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
      p.prevQuat = { ...p.quat };
      p.controls.throttle = 0;
      p.controls.throttleLever = 0;
      flightOf(p).reentryHeat = c.heat;
      p.aero.reentryHeatFactor = c.heat;
      const internal = sim as unknown as {
        _activeWaveDragScale: number;
        _highAltMachOut: { regime: string; extraAccelMs2: number };
      };
      const v0 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      const idleKeys: RawKeyState = {
        ...createEmptyRawKeys(),
        throttleMode: 'persistent',
      };
      sim.step({ player: idleKeys }, FIXED_DT);
      const v1 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      const dvDt = (v1 - v0) / FIXED_DT;
      const thrustWork = p.aero.energyBudget?.thrust ?? 0;
      console.log(
        `[R21_IDLE:${c.label}] regime=${internal._highAltMachOut.regime} dvDt=${dvDt.toFixed(2)} thrustWork=${thrustWork.toFixed(1)} waveDragScale=${internal._activeWaveDragScale.toFixed(3)} rawExtra=${internal._highAltMachOut.extraAccelMs2.toFixed(2)}`
      );
      expect(internal._activeWaveDragScale, `${c.label} idle waveDragScale`).toBe(1.0);
      expect(thrustWork, `${c.label} idle thrustWork === 0`).toBe(0);
      if (c.label === 'cool_steep_reentry') {
        // Before computeReentryForces drag engages (heat >= 0.15), gravity along -21° dive is +3.52 m/s²
        // minus ~2.75 m/s² aero drag (~+0.77 m/s²), with zero phantom Mach-assist thrust.
        expect(dvDt, `${c.label} idle dvDt gravity-only bound`).toBeLessThan(4.0);
      } else {
        expect(dvDt, `${c.label} idle dvDt < 0`).toBeLessThan(0);
      }
    }

    // 2. prevHeat sweep 0.10..0.50 (step 0.02) at thr=1.0, !boostActive (both pitchDown=true and false)
    for (const pitchDown of [true, false]) {
      const dvDtSamples: Array<{ heat: number; dvDt: number; wds: number }> = [];
      for (let stepIdx = 0; stepIdx <= 20; stepIdx++) {
        const heat = Number((0.10 + stepIdx * 0.02).toFixed(2));
        const sim = createExpeditionSim('calibration', 'chronos_dart', 0.75, -151, -58);
        const p = sim.getPlayer()!;
        const halfPitch = Math.atan2(-58, 151) * 0.5;
        p.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
        p.prevQuat = { ...p.quat };
        p.controls.throttle = 1.0;
        p.controls.throttleLever = 1.0;
        flightOf(p).reentryHeat = heat;
        p.aero.reentryHeatFactor = heat;
        const internal = sim as unknown as { _activeWaveDragScale: number };
        const keys: RawKeyState = {
          ...createEmptyRawKeys(),
          throttleMode: 'persistent',
          throttleUp: true,
          pitchDown,
        };
        const v0 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        sim.step({ player: keys }, FIXED_DT);
        const v1 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
        dvDtSamples.push({
          heat,
          dvDt: (v1 - v0) / FIXED_DT,
          wds: internal._activeWaveDragScale,
        });
      }
      let maxJump = 0;
      let maxJumpHeat = '';
      for (let i = 1; i < dvDtSamples.length; i++) {
        const jump = Math.abs(dvDtSamples[i].dvDt - dvDtSamples[i - 1].dvDt);
        if (jump > maxJump) {
          maxJump = jump;
          maxJumpHeat = `${dvDtSamples[i - 1].heat.toFixed(2)}->${dvDtSamples[i].heat.toFixed(2)}`;
        }
      }
      const hotSample = dvDtSamples.find((s) => s.heat === 0.36)!;
      console.log(
        `[R21_HEAT_SWEEP:pitchDown=${pitchDown}] maxJump=${maxJump.toFixed(2)}m/s²@${maxJumpHeat} h0.10=${dvDtSamples[0].dvDt.toFixed(2)} h0.24=${dvDtSamples[7].dvDt.toFixed(2)} h0.36=${hotSample.dvDt.toFixed(2)}(wds=${hotSample.wds.toFixed(3)}) h0.50=${dvDtSamples[20].dvDt.toFixed(2)}`
      );
      expect(maxJump, `pitchDown=${pitchDown} max dvDt jump per 0.02 heat`).toBeLessThanOrEqual(25);
      expect(hotSample.wds, `pitchDown=${pitchDown} hot steep waveDragScale`).toBe(1.0);
    }

    // 3. G-LOC forces _activeWaveDragScale === 1.0 even during cool boosted dive
    const glocSim = createExpeditionSim('grand_harmonic', 'chronos_dart', 0.72, -190, -45);
    const gp = glocSim.getPlayer()!;
    const gHalfPitch = Math.atan2(-45, 190) * 0.5;
    gp.quat = { x: Math.sin(gHalfPitch), y: 0, z: 0, w: Math.cos(gHalfPitch) };
    gp.prevQuat = { ...gp.quat };
    gp.controls.throttle = 1.0;
    gp.controls.throttleLever = 1.0;
    flightOf(gp).reentryHeat = 0.10;
    gp.aero.reentryHeatFactor = 0.10;
    if (gp._propulsion) {
      gp._propulsion.boostCharge = 1.0;
      gp._propulsion.boostOverheated = false;
    }
    const phys = gp._physiology!;
    phys.cerebralPerfusion = 0;
    phys.glocActive = true;
    phys.glocTimerSec = 3.0;
    phys.limpPitchCmd = 0;
    phys.limpRollCmd = 0;
    phys.limpYawCmd = 0;
    const glocInternal = glocSim as unknown as {
      _activeWaveDragScale: number;
      _highAltMachOut: { waveDragScale: number };
    };
    glocSim.step({ player: { ...createEmptyRawKeys(), throttleUp: true, boost: true, pitchDown: true } }, FIXED_DT);
    expect(gp.aero.glocActive).toBe(true);
    expect(glocInternal._activeWaveDragScale).toBe(1.0);
    expect(glocInternal._highAltMachOut.waveDragScale).toBeLessThan(1.0);

    // 4. Non-blacked-out cool boosted dive still gets < 1.0 waveDragScale relief
    const boostSim = createExpeditionSim('grand_harmonic', 'chronos_dart', 0.72, -190, -45);
    const bp = boostSim.getPlayer()!;
    bp.quat = { x: Math.sin(gHalfPitch), y: 0, z: 0, w: Math.cos(gHalfPitch) };
    bp.prevQuat = { ...bp.quat };
    bp.controls.throttle = 1.0;
    bp.controls.throttleLever = 1.0;
    flightOf(bp).reentryHeat = 0.10;
    bp.aero.reentryHeatFactor = 0.10;
    if (bp._propulsion) {
      bp._propulsion.boostCharge = 1.0;
      bp._propulsion.boostOverheated = false;
    }
    const boostInternal = boostSim as unknown as { _activeWaveDragScale: number };
    boostSim.step({ player: { ...createEmptyRawKeys(), throttleUp: true, boost: true, pitchDown: true } }, FIXED_DT);
    expect(boostInternal._activeWaveDragScale).toBeLessThan(1.0);
  });

  it('maintains continuous dv/dt and waveDragScale === 1.0 across full 2D (vy × prevHeat) sweep on unboosted Chronos-X', () => {
    const samplePoint = (vy: number, heat: number) => {
      const sim = createExpeditionSim('calibration', 'chronos_dart', 0.75, -151, vy);
      const p = sim.getPlayer()!;
      const halfPitch = Math.atan2(vy, 151) * 0.5;
      p.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
      p.prevQuat = { ...p.quat };
      p.controls.throttle = 1.0;
      p.controls.throttleLever = 1.0;
      flightOf(p).reentryHeat = heat;
      p.aero.reentryHeatFactor = heat;
      const internal = sim as unknown as {
        _activeWaveDragScale: number;
        _highAltMachOut: { regime: string; extraAccelMs2: number };
      };
      const keys: RawKeyState = {
        ...createEmptyRawKeys(),
        throttleMode: 'persistent',
        throttleUp: true,
        pitchDown: true,
      };
      const v0 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      sim.step({ player: keys }, FIXED_DT);
      const v1 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      return {
        vy,
        heat,
        dvDt: (v1 - v0) / FIXED_DT,
        wds: internal._activeWaveDragScale,
        regime: internal._highAltMachOut.regime,
        thrustWork: p.aero.energyBudget?.thrust ?? 0,
      };
    };

    // 1. vy sweep -20 .. -60 (step -1 m/s) at heat = 0.45
    const vySweep = [];
    for (let vy = -20; vy >= -60; vy -= 1) {
      vySweep.push(samplePoint(vy, 0.45));
    }
    let maxVyJump = 0;
    let maxVyJumpAt = '';
    for (let i = 0; i < vySweep.length; i++) {
      expect(vySweep[i].wds, `heat=0.45 vy=${vySweep[i].vy} waveDragScale`).toBe(1.0);
      if (i > 0) {
        const jump = Math.abs(vySweep[i].dvDt - vySweep[i - 1].dvDt);
        if (jump > maxVyJump) {
          maxVyJump = jump;
          maxVyJumpAt = `${vySweep[i - 1].vy}->${vySweep[i].vy}`;
        }
      }
    }
    const vy415 = samplePoint(-41.5, 0.45);
    const vy425 = samplePoint(-42.5, 0.45);
    const jump42 = Math.abs(vy425.dvDt - vy415.dvDt);
    console.log(
      `[R22_VY_SWEEP:h=0.45] maxJump=${maxVyJump.toFixed(2)}m/s²@${maxVyJumpAt} vy-20=${vySweep[0].dvDt.toFixed(2)} vy-30=${vySweep[10].dvDt.toFixed(2)} vy-41.5=${vy415.dvDt.toFixed(2)}(${vy415.regime},wds=${vy415.wds.toFixed(3)}) vy-42.5=${vy425.dvDt.toFixed(2)}(${vy425.regime},wds=${vy425.wds.toFixed(3)}) jump42=${jump42.toFixed(2)} vy-60=${vySweep[vySweep.length - 1].dvDt.toFixed(2)}`
    );
    expect(maxVyJump, 'vy sweep maxStepJump').toBeLessThanOrEqual(25);
    expect(vy415.dvDt, 'vy=-41.5 decelerating').toBeLessThan(0);
    expect(vy425.dvDt, 'vy=-42.5 decelerating').toBeLessThan(0);
    expect(vy415.wds, 'vy=-41.5 waveDragScale').toBe(1.0);
    expect(vy425.wds, 'vy=-42.5 waveDragScale').toBe(1.0);
    expect(jump42, 'vy -41.5->-42.5 jump').toBeLessThanOrEqual(25);

    // 2. prevHeat sweep 0.10 .. 0.68 (step 0.02) at vy = -30 AND vy = -58
    for (const vy of [-30, -58]) {
      const heatSweep = [];
      for (let idx = 0; idx <= 29; idx++) {
        const heat = Number((0.10 + idx * 0.02).toFixed(2));
        heatSweep.push(samplePoint(vy, heat));
      }
      let maxHeatJump = 0;
      let maxHeatJumpAt = '';
      for (let i = 0; i < heatSweep.length; i++) {
        if (heatSweep[i].heat >= 0.35) {
          expect(
            heatSweep[i].wds,
            `vy=${vy} heat=${heatSweep[i].heat.toFixed(2)} waveDragScale`
          ).toBe(1.0);
        }
        if (i > 0) {
          const jump = Math.abs(heatSweep[i].dvDt - heatSweep[i - 1].dvDt);
          if (jump > maxHeatJump) {
            maxHeatJump = jump;
            maxHeatJumpAt = `${heatSweep[i - 1].heat.toFixed(2)}->${heatSweep[i].heat.toFixed(2)}`;
          }
        }
      }
      const h058 = heatSweep.find((s) => s.heat === 0.58)!;
      const h060 = heatSweep.find((s) => s.heat === 0.60)!;
      const jump058 = Math.abs(h060.dvDt - h058.dvDt);
      console.log(
        `[R22_HEAT_SWEEP:vy=${vy}] maxJump=${maxHeatJump.toFixed(2)}m/s²@${maxHeatJumpAt} h0.10=${heatSweep[0].dvDt.toFixed(2)} h0.36=${heatSweep[13].dvDt.toFixed(2)}(wds=${heatSweep[13].wds.toFixed(3)}) h0.58=${h058.dvDt.toFixed(2)}(${h058.regime},wds=${h058.wds.toFixed(3)}) h0.60=${h060.dvDt.toFixed(2)}(${h060.regime},wds=${h060.wds.toFixed(3)}) jump58=${jump058.toFixed(2)} h0.68=${heatSweep[29].dvDt.toFixed(2)}`
      );
      expect(maxHeatJump, `vy=${vy} prevHeat sweep maxStepJump`).toBeLessThanOrEqual(25);
      expect(jump058, `vy=${vy} prevHeat 0.58->0.60 jump`).toBeLessThanOrEqual(25);
      expect(h058.wds, `vy=${vy} prevHeat=0.58 waveDragScale`).toBe(1.0);
      expect(h060.wds, `vy=${vy} prevHeat=0.60 waveDragScale`).toBe(1.0);
      if (vy === -30) {
        expect(h058.dvDt, 'vy=-30 prevHeat=0.58 decelerating').toBeLessThan(0);
        expect(h060.dvDt, 'vy=-30 prevHeat=0.60 decelerating').toBeLessThan(0);
      }
    }

    // 3. Full 2D (vy × prevHeat) grid continuity and phantom-assist check
    const vyValues: number[] = [];
    for (let vy = -20; vy >= -60; vy -= 2) vyValues.push(vy);
    const heatValues: number[] = [];
    for (let idx = 0; idx <= 29; idx += 1) {
      heatValues.push(Number((0.10 + idx * 0.02).toFixed(2)));
    }
    const grid = vyValues.map((vy) => heatValues.map((heat) => samplePoint(vy, heat)));
    let maxGridVyJump = 0;
    let maxGridVyAt = '';
    let maxGridHeatJump = 0;
    let maxGridHeatAt = '';
    let maxHotDiveDvDt = -Infinity;
    let hotDiveCount = 0;
    for (let r = 0; r < vyValues.length; r++) {
      for (let c = 0; c < heatValues.length; c++) {
        const cur = grid[r][c];
        if (cur.heat >= 0.35) {
          expect(cur.wds, `grid vy=${cur.vy} heat=${cur.heat} wds`).toBe(1.0);
        }
        if (cur.vy > -42 && cur.vy < -20 && cur.heat >= 0.35 && cur.heat <= 0.58) {
          hotDiveCount += 1;
          maxHotDiveDvDt = Math.max(maxHotDiveDvDt, cur.dvDt);
          // Compare against idle/zero-assist ceiling: no phantom +98 m/s² CHRONOS_DIVE acceleration.
          expect(cur.dvDt, `hot dive vy=${cur.vy} heat=${cur.heat} no phantom accel`).toBeLessThan(10);
        }
        if (r > 0) {
          const j = Math.abs(cur.dvDt - grid[r - 1][c].dvDt);
          if (j > maxGridVyJump) {
            maxGridVyJump = j;
            maxGridVyAt = `vy=${grid[r - 1][c].vy}->${cur.vy}@h=${cur.heat.toFixed(2)}`;
          }
        }
        if (c > 0) {
          const j = Math.abs(cur.dvDt - grid[r][c - 1].dvDt);
          if (j > maxGridHeatJump) {
            maxGridHeatJump = j;
            maxGridHeatAt = `h=${grid[r][c - 1].heat.toFixed(2)}->${cur.heat.toFixed(2)}@vy=${cur.vy}`;
          }
        }
      }
    }
    console.log(
      `[R22_2D_GRID] ${vyValues.length}x${heatValues.length} maxVyStep2Jump=${maxGridVyJump.toFixed(2)}@${maxGridVyAt} maxHeatStep002Jump=${maxGridHeatJump.toFixed(2)}@${maxGridHeatAt} hotDiveCells=${hotDiveCount} maxHotDiveDvDt=${maxHotDiveDvDt.toFixed(2)}`
    );
    expect(maxGridVyJump, '2D grid vy jump (step 2 m/s)').toBeLessThanOrEqual(25);
    expect(maxGridHeatJump, '2D grid heat jump (step 0.02)').toBeLessThanOrEqual(25);
  });

  it('keeps boosted Chronos dive drag-cut smooth across 0.94..0.82 karman with no step cliff', () => {
    const fracs: number[] = [];
    for (let f = 94; f >= 82; f -= 1) fracs.push(f / 100);
    const dvDts: number[] = [];
    const boostKeys: RawKeyState = {
      ...createEmptyRawKeys(),
      throttleUp: true,
      boost: true,
      pitchDown: true,
    };

    for (const frac of fracs) {
      const sim = createExpeditionSim('calibration', 'chronos_dart', frac, -151, -58);
      const p = sim.getPlayer()!;
      p.controls.throttle = 1;
      p.controls.throttleLever = 1;
      if (p._propulsion) {
        p._propulsion.boostActive = true;
        p._propulsion.boostCharge = 1;
        p._propulsion.boostLevel = 1;
      }
      sim.applyReentryTestState({
        karmanFraction: frac,
        heatFactor: 0.88,
        machNumber: 5.5,
        vhfBlackout: true,
      });
      // Re-assert vy=-58 and active boost immediately before the single-tick probe
      p.vel.y = -58;
      if (p._propulsion) {
        p._propulsion.boostActive = true;
        p._propulsion.boostCharge = 1;
        p._propulsion.boostLevel = 1;
      }
      const v0 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      sim.step({ player: boostKeys }, FIXED_DT);
      const v1 = Math.hypot(p.vel.x, p.vel.y, p.vel.z);
      dvDts.push((v1 - v0) / FIXED_DT);
    }

    let maxStepJump = 0;
    let maxStepAt = '';
    for (let i = 1; i < dvDts.length; i++) {
      const jump = Math.abs(dvDts[i] - dvDts[i - 1]);
      if (jump > maxStepJump) {
        maxStepJump = jump;
        maxStepAt = `${fracs[i - 1].toFixed(2)}->${fracs[i].toFixed(2)}`;
      }
    }
    console.log(
      `[GR22_DIVE_RAMP] maxStepJump=${maxStepJump.toFixed(2)}@${maxStepAt} dvDts=${dvDts.map((v) => v.toFixed(1)).join(',')}`
    );
    expect(maxStepJump, `boosted dive 0.01K step jump at ${maxStepAt}`).toBeLessThanOrEqual(12);
  });
});
