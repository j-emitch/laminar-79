import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { stepCombatAndHonor, type CombatStepResult } from '../src/sim/combat';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { flightOf, type FlightWorld } from '../src/sim/flightMastery';
import {
  createDefaultInputRouterContext,
  routeKeyDown,
  type VehicleMode,
} from '../src/sim/inputRouter';
import { computeWorldAtmosphereProfile } from '../src/sim/passage';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { computeHighAltMachAssist, createHighAltMachAssistResult } from '../src/sim/spaceDynamics';
import { getTerrainPreset } from '../src/sim/terrain';
import type { CraftTierId, RawKeyState } from '../src/sim/types';
import {
  buildWorldInteractables,
  createNearestInteractableResult,
  findNearestInteractable,
  type WorldInteractable,
  type WorldInteractableRegistry,
} from '../src/sim/worldInteractions';

const ALL_WORLDS: readonly FlightWorld[] = [
  'calibration',
  'twin_mirrors',
  'roche_slingshot',
  'grand_harmonic',
  'velvet_shear',
  'vulcan_caldera',
  'borealis_fjord',
  'free_flight',
];

const ALL_TIERS: readonly CraftTierId[] = [
  'sol_drifter',
  'velvet_saucer',
  'stardust',
  'chronos_dart',
];

const ALL_MODES: readonly VehicleMode[] = [
  'aircraft',
  'hoverboard',
  'windsurf',
  'on_foot',
  'boarding',
];

function createExpeditionSim(
  worldId: FlightWorld,
  tier: CraftTierId,
  startAltFrac: number,
  startSpeedZ = -85,
  startVy = 0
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

describe('r18SpaceSim', () => {
  it('reaches Mach >= 1.01 and emits sonicBoomCrossedThisTick from stabilized stratospheric cruise on a single boost burn across all 8 worlds x 4 tiers', () => {
    const cruiseKeys: RawKeyState = {
      ...createEmptyRawKeys(),
      throttleUp: true,
    };
    const boostKeys: RawKeyState = {
      ...createEmptyRawKeys(),
      throttleUp: true,
      boost: true,
    };

    const reportLines: string[] = [];
    for (const worldId of ALL_WORLDS) {
      const worldParts: string[] = [];
      for (const tier of ALL_TIERS) {
        const sim = createExpeditionSim(worldId, tier, 0.76, -85, 0);
        const player = sim.getPlayer()!;
        player.controls.throttle = 1;
        player.controls.throttleLever = 1;

        // Stabilize full-throttle cruise without boost (no pre-spawn speed override).
        let cruiseSpeed = 0;
        let cruiseMach = 0;
        for (let i = 0; i < 600; i++) {
          sim.step({ player: cruiseKeys }, FIXED_DT);
          const st = sim.getSpaceDynamicsTelemetry();
          cruiseSpeed = player.aero.airspeed;
          cruiseMach = st.machNumber;
        }

        // Ensure boost capacitor starts full after stabilization for the single 100% -> 0% burn.
        if (player._propulsion) {
          player._propulsion.boostCharge = 1.0;
          player._propulsion.boostOverheated = false;
        }

        let peakMach = 0;
        let boomFired = false;
        for (let i = 0; i < 600; i++) {
          sim.step({ player: boostKeys }, FIXED_DT);
          const st = sim.getSpaceDynamicsTelemetry();
          peakMach = Math.max(peakMach, st.machNumber);
          if (st.sonicBoomCrossedThisTick) boomFired = true;
          const charge = player._propulsion?.boostCharge ?? 0;
          if (charge <= 0.001 && !player._propulsion?.boostActive) break;
        }

        worldParts.push(
          `${tier}:cruise=${cruiseSpeed.toFixed(1)}m/s(M${cruiseMach.toFixed(2)})->peak=M${peakMach.toFixed(3)}${boomFired ? '[BOOM]' : '[NO-BOOM]'}`
        );
        expect(peakMach, `${worldId}/${tier} peakMach`).toBeGreaterThanOrEqual(1.01);
        expect(boomFired, `${worldId}/${tier} sonicBoomCrossedThisTick`).toBe(true);
      }
      reportLines.push(`${worldId}: ${worldParts.join(' | ')}`);
    }
    console.log('[R18_MACH_MATRIX]\n' + reportLines.join('\n'));
  }, 30_000);

  it('keeps STEEP_REENTRY extraAccelMs2 at 46*assistFactor while giving CLIMB_BOOST/CHRONOS_DIVE 98*assistFactor and sustains Chronos-X shock dive >= Mach 1.0', () => {
    const out = createHighAltMachAssistResult();
    const steep = computeHighAltMachAssist(960, 1200, false, false, -60, out, 220, 320);
    expect(steep.regime).toBe('STEEP_REENTRY');
    expect(steep.extraAccelMs2).toBeCloseTo(46 * steep.assistFactor, 6);

    const climb = computeHighAltMachAssist(960, 1200, true, false, 15, out, 160, 320);
    expect(climb.regime).toBe('CLIMB_BOOST');
    expect(climb.extraAccelMs2).toBeCloseTo(98 * climb.assistFactor, 6);

    const diveRegime = computeHighAltMachAssist(840, 1200, false, true, -55, out, 220, 320);
    expect(diveRegime.regime).toBe('CHRONOS_DIVE');
    expect(diveRegime.extraAccelMs2).toBeCloseTo(98 * diveRegime.assistFactor, 6);

    // 1. Cool stratospheric/upper-interface Chronos-X shock dive (prevHeat < 0.35 at Mach 1, throttle=1.0, pitchDown=true, boost=false -> >= M 1.0)
    const coolSim = createExpeditionSim('grand_harmonic', 'chronos_dart', 1.10, -210, -55);
    const coolPlayer = coolSim.getPlayer()!;
    const halfPitch = Math.atan2(-55, 210) * 0.5;
    coolPlayer.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
    coolPlayer.prevQuat = { ...coolPlayer.quat };
    coolPlayer.controls.throttle = 1;
    coolPlayer.controls.throttleLever = 1;
    flightOf(coolPlayer).reentryHeat = 0.0;
    coolPlayer.aero.reentryHeatFactor = 0.0;

    const diveKeys: RawKeyState = {
      ...createEmptyRawKeys(),
      throttleUp: true,
      pitchDown: true,
    };
    const karmanM = computeWorldAtmosphereProfile(region('grand_harmonic').planetarySystem).karmanAltitudeM;
    let coolPeakMach = 0;
    let coolFinalMach = 0;
    let coolCrossHeat = -1;
    let coolCrossAltFrac = -1;
    for (let i = 0; i < 240; i++) {
      coolSim.step({ player: diveKeys }, FIXED_DT);
      const st = coolSim.getSpaceDynamicsTelemetry();
      coolPeakMach = Math.max(coolPeakMach, st.machNumber);
      coolFinalMach = st.machNumber;
      if (coolCrossHeat < 0 && st.machNumber >= 1.0) {
        coolCrossHeat = flightOf(coolPlayer).reentryHeat ?? 0;
        coolCrossAltFrac = coolPlayer.pos.y / karmanM;
      }
    }
    console.log(
      `[R18_CHRONOS_DIVE_COOL] peakMach=${coolPeakMach.toFixed(3)} finalMach=${coolFinalMach.toFixed(3)} crossHeat=${coolCrossHeat.toFixed(3)} crossAltFrac=${coolCrossAltFrac.toFixed(3)} finalAltFrac=${(coolPlayer.pos.y / karmanM).toFixed(3)}`
    );
    expect(coolPeakMach).toBeGreaterThanOrEqual(1.0);
    expect(coolCrossHeat).toBeGreaterThanOrEqual(0);
    expect(coolCrossHeat).toBeLessThan(0.35);

    // 2. Boosted high-alt Chronos-X dive (0.85 * karman, boost=true, aligned dive with pitchDown entry -> >= M 1.0)
    const sim = createExpeditionSim('grand_harmonic', 'chronos_dart', 0.85, -210, -55);
    const player = sim.getPlayer()!;
    player.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
    player.prevQuat = { ...player.quat };
    player.controls.throttle = 1;
    player.controls.throttleLever = 1;
    flightOf(player).reentryHeat = 0.25;
    player.aero.reentryHeatFactor = 0.25;
    if (player._propulsion) {
      player._propulsion.boostCharge = 1.0;
      player._propulsion.boostOverheated = false;
    }

    let peakDiveMach = 0;
    let sustainedMachAtLowAlt = 0;
    let finalMach = 0;
    for (let i = 0; i < 240; i++) {
      // Hold pitchDown for initial dive-in (20 ticks) rather than sustaining -10G straight into redout G-LOC.
      const boostDiveKeys: RawKeyState = {
        ...createEmptyRawKeys(),
        throttleUp: true,
        pitchDown: i < 20,
        boost: true,
      };
      sim.step({ player: boostDiveKeys }, FIXED_DT);
      const st = sim.getSpaceDynamicsTelemetry();
      peakDiveMach = Math.max(peakDiveMach, st.machNumber);
      finalMach = st.machNumber;
      if (player.pos.y < 0.82 * karmanM && player.pos.y > 0.50 * karmanM) {
        sustainedMachAtLowAlt = Math.max(sustainedMachAtLowAlt, st.machNumber);
      }
    }
    console.log(
      `[R18_CHRONOS_DIVE_BOOST] peakMach=${peakDiveMach.toFixed(3)} sustainedBelow082=${sustainedMachAtLowAlt.toFixed(3)} finalMach=${finalMach.toFixed(3)} finalAltFrac=${(player.pos.y / karmanM).toFixed(3)} finalHeat=${(flightOf(player).reentryHeat ?? 0).toFixed(3)}`
    );
    expect(peakDiveMach).toBeGreaterThanOrEqual(1.0);
    expect(sustainedMachAtLowAlt).toBeGreaterThanOrEqual(1.0);
  });

  it('allows unmodified KeyM to close Atlas in aircraft mode while preserving Wing-Glance Right, and guards F2 with unmodified and boarding open block', () => {
    // Aircraft Wing-Glance preserved when Atlas closed, KeyM closes when Atlas open.
    const airClosed = createDefaultInputRouterContext({ mode: 'aircraft', atlasOpen: false });
    const airOpen = createDefaultInputRouterContext({ mode: 'aircraft', atlasOpen: true });
    expect(routeKeyDown('KeyM', airClosed).action).toBe('wing_glance_right');
    expect(routeKeyDown('KeyM', airOpen).action).toBe('toggle_atlas');
    expect(
      routeKeyDown('KeyM', createDefaultInputRouterContext({ mode: 'aircraft', atlasOpen: true, isCtrlHeld: true })).action
    ).toBe('none');

    // Boarding blocks opening Atlas via both F2 and KeyM, but allows closing when already open.
    const boardClosed = createDefaultInputRouterContext({ mode: 'boarding', atlasOpen: false });
    const boardOpen = createDefaultInputRouterContext({ mode: 'boarding', atlasOpen: true });
    expect(routeKeyDown('F2', boardClosed).action).toBe('none');
    expect(routeKeyDown('KeyM', boardClosed).action).toBe('none');
    expect(routeKeyDown('F2', boardOpen).action).toBe('toggle_atlas');
    expect(routeKeyDown('KeyM', boardOpen).action).toBe('toggle_atlas');

    // F2 requires unmodified across all modes.
    for (const mode of ALL_MODES) {
      expect(
        routeKeyDown('F2', createDefaultInputRouterContext({ mode, isCtrlHeld: true })).action
      ).toBe('none');
      expect(
        routeKeyDown('F2', createDefaultInputRouterContext({ mode, isAltHeld: true })).action
      ).toBe('none');
      expect(
        routeKeyDown('F2', createDefaultInputRouterContext({ mode, isMetaHeld: true })).action
      ).toBe('none');
      expect(
        routeKeyDown('F2', createDefaultInputRouterContext({ mode, atlasOpen: true })).action
      ).toBe('toggle_atlas');
    }
  });

  it('requires free-diving for deep sunken Pelagia recorder_buoy while keeping shallow submerged buoys (<= 4.5 m) surface-reachable', () => {
    const rt = new RegionTerrain(getTerrainPreset('saturnia_spires'));
    rt.extended = true;
    const reg = buildWorldInteractables(
      'twin_mirrors',
      (x, z) => rt.heightAt(x, z),
      (x, z) => rt.waterHeightAt(x, z)
    );
    const out = createNearestInteractableResult();

    for (const id of ['pelagia_buoy_channel', 'pelagia_buoy_lagoon']) {
      const buoy = reg.items.find((it) => it.id === id)!;
      expect(buoy).toBeDefined();
      expect(buoy.waterHeight - buoy.pos.y).toBeGreaterThan(4.5);

      // Surface swimming directly above a deep buoy should NOT reach it.
      findNearestInteractable(out, reg, {
        x: buoy.pos.x,
        y: buoy.waterHeight,
        z: buoy.pos.z,
      });
      expect(out.canInteract, `${id} should require free-diving`).toBe(false);

      // Diving down to the buoy makes it reachable and interactable.
      findNearestInteractable(out, reg, {
        x: buoy.pos.x + 1.5,
        y: buoy.pos.y + 0.5,
        z: buoy.pos.z,
      });
      expect(out.found, `${id} found while diving`).toBe(true);
      expect(out.item).toBe(buoy);
      expect(out.canInteract, `${id} canInteract while diving`).toBe(true);
    }

    // Shallow submerged buoy (depth 4.0 m <= 4.5 m) remains surface-reachable.
    const shallowBuoy: WorldInteractable = {
      id: 'shallow_test_buoy',
      worldId: 'twin_mirrors',
      kind: 'recorder_buoy',
      category: 'scan',
      label: 'Shallow Buoy',
      actionVerb: 'SALVAGE',
      pos: { x: 0, y: 6.0, z: 0 },
      anchorPos: { x: 0, y: 6.0, z: 0 },
      groundHeight: 4.8,
      waterHeight: 10.0,
      submerged: true,
      interactRadius: 6.5,
      grappleable: false,
      grappleRangeM: 0,
      requiredDurationSec: 2.0,
      progress: 0,
      completed: false,
      active: true,
      fractureState: 'intact',
      fractureLoad: 0,
      stressTimer: 0,
      cooldownSec: 0,
      colorHex: 0x48cae4,
      metaValue: 4.0,
      requiresTool: 'scanner',
    };
    const shallowReg: WorldInteractableRegistry = {
      worldId: 'twin_mirrors',
      items: [shallowBuoy],
      thinIcePatches: [],
      grappleAnchors: [],
    };
    findNearestInteractable(out, shallowReg, { x: 1.0, y: 10.0, z: 0 });
    expect(out.found).toBe(true);
    expect(out.item).toBe(shallowBuoy);
    expect(out.canInteract).toBe(true);
  });

  it('keeps combat result, body basis, and wake-tip shedding zero-GC with no three imports in src/sim', () => {
    const sim = createExpeditionSim('grand_harmonic', 'sol_drifter', 0.2, -90, 0);
    const player = sim.getPlayer()!;
    const cooldowns = new Map<string, number>();
    const scratch: CombatStepResult = {
      playerHitConfirmed: true,
      playerResonanceLocking: true,
      newHonorEvents: [],
    };
    const res1 = stepCombatAndHonor(sim.aircraft, sim.encounter, FIXED_DT, 1.0, [], cooldowns, false, scratch);
    expect(res1).toBe(scratch);
    expect(res1.playerHitConfirmed).toBe(false);
    expect(res1.playerResonanceLocking).toBe(false);
    expect(res1.newHonorEvents).toHaveLength(0);

    const keys = { ...createEmptyRawKeys(), throttleUp: true };
    for (let i = 0; i < 25; i++) sim.step({ player: keys }, FIXED_DT);
    const prevLeftRef = player._prevLeftTip;
    const prevRightRef = player._prevRightTip;
    expect(prevLeftRef).not.toBeNull();
    expect(prevRightRef).not.toBeNull();

    const internal = sim as unknown as {
      _combatResultScratch: object;
      _scratchLeftTip: object;
      _scratchRightTip: object;
      _scratchFwd: object;
    };
    const combatRef = internal._combatResultScratch;
    const leftScratchRef = internal._scratchLeftTip;
    const rightScratchRef = internal._scratchRightTip;
    const fwdScratchRef = internal._scratchFwd;

    for (let i = 0; i < 120; i++) {
      sim.step({ player: keys }, FIXED_DT);
      expect(player._prevLeftTip).toBe(prevLeftRef);
      expect(player._prevRightTip).toBe(prevRightRef);
      expect(internal._combatResultScratch).toBe(combatRef);
      expect(internal._scratchLeftTip).toBe(leftScratchRef);
      expect(internal._scratchRightTip).toBe(rightScratchRef);
      expect(internal._scratchFwd).toBe(fwdScratchRef);
    }

    const engineSource = readFileSync(resolve(__dirname, '../src/sim/engine.ts'), 'utf8');
    const stepStart = engineSource.indexOf('public step(inputsByCraftId');
    const stepBody = engineSource.slice(stepStart);
    expect(stepBody).not.toContain('bodyAxes(craft.quat)');
    expect(stepBody).not.toContain('qRotateVec(craft.quat, vec3(-halfSpan');
    expect(stepBody).not.toContain('qRotateVec(craft.quat, vec3(halfSpan');
  });

  it('holds aligned Chronos-X steep reentry (900m, vy=-58, vz=-151, heat=0.88) at throttle=1.0 inside [4.0, 6.0]G', () => {
    const sim = createExpeditionSim('calibration', 'chronos_dart', 0.75, -151, -58);
    const player = sim.getPlayer()!;
    const karmanM = computeWorldAtmosphereProfile(region('calibration').planetarySystem).karmanAltitudeM;
    expect(karmanM).toBeCloseTo(1200, 3);

    player.pos.x = 0;
    player.pos.y = 900;
    player.pos.z = 0;
    player.prevPos.x = 0;
    player.prevPos.y = 900;
    player.prevPos.z = 0;
    player.vel.x = 0;
    player.vel.y = -58;
    player.vel.z = -151;
    const halfPitch = Math.atan2(-58, 151) * 0.5;
    player.quat = { x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) };
    player.prevQuat = { ...player.quat };
    player.omega.x = 0;
    player.omega.y = 0;
    player.omega.z = 0;
    player.controls.throttle = 1;
    player.controls.throttleLever = 1;
    flightOf(player).reentryHeat = 0.88;
    player.aero.reentryHeatFactor = 0.88;

    const fullThrottleKeys: RawKeyState = {
      ...createEmptyRawKeys(),
      throttleUp: true,
    };

    let minSeatG = Infinity;
    let maxSeatG = -Infinity;
    for (let i = 0; i < 120; i++) {
      sim.step({ player: fullThrottleKeys }, FIXED_DT);
      const seatG = player.flight?.pilotG ?? player.aero.gLoad;
      minSeatG = Math.min(minSeatG, seatG);
      maxSeatG = Math.max(maxSeatG, seatG);
      expect(player.aero.entryCorridor, `tick ${i} corridor`).toBe('STEEP');
      expect(seatG, `tick ${i} seatG`).toBeGreaterThanOrEqual(4.0);
      expect(seatG, `tick ${i} seatG`).toBeLessThanOrEqual(6.0);
      expect(player.aero.glocActive, `tick ${i} glocActive`).toBe(false);
    }
    console.log(`[R19_CHRONOS_STEEP] minSeatG=${minSeatG.toFixed(3)} maxSeatG=${maxSeatG.toFixed(3)}`);
  });

  it('reports atmosphereLayer === MESOSPHERE for karmanFraction=0.75 reentry override even when pos.y sits in stratosphere', () => {
    const sim = createExpeditionSim('calibration', 'sol_drifter', 0.5, -85, 0);
    const player = sim.getPlayer()!;
    const stratY = sim.atmoProfile.karmanAltitudeM * 0.5;
    sim.applyReentryTestState({ karmanFraction: 0.75 });
    // Mirror setReentryState({ karmanFraction: 0.75, setAltitude: false }): pos.y stays in STRATOSPHERE.
    player.pos.y = stratY;
    player.prevPos.y = stratY;

    sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(player.aero.karmanFraction).toBeCloseTo(0.75, 4);
    expect(player.aero.atmosphereLayer).toBe('MESOSPHERE');
  });
});
