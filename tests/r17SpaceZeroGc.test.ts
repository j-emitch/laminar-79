import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { region } from '../src/campaign/expedition';
import { CHORUS, ChorusFlight, chorusInputs, wingSpawn } from '../src/sim/chorus';
import { stepCombatAndHonor } from '../src/sim/combat';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { flightOf, type FlightWorld } from '../src/sim/flightMastery';
import {
  createDefaultInputRouterContext,
  routeKeyDown,
  type VehicleMode,
} from '../src/sim/inputRouter';
import {
  createJourneymanToolOutput,
  createJourneymanToolState,
  stepJourneymanTools,
  type JourneymanToolInput,
} from '../src/sim/journeymanTools';
import { vec3 } from '../src/sim/math';
import { computeWorldAtmosphereProfile } from '../src/sim/passage';
import { computeHighAltMachAssist, createHighAltMachAssistResult } from '../src/sim/spaceDynamics';
import type { RawKeyState } from '../src/sim/types';
import type { WorldInteractableRegistry } from '../src/sim/worldInteractions';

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

const ALL_MODES: readonly VehicleMode[] = [
  'aircraft',
  'hoverboard',
  'windsurf',
  'on_foot',
  'boarding',
];

const engineSource = readFileSync(resolve(__dirname, '../src/sim/engine.ts'), 'utf8');
const combatSource = readFileSync(resolve(__dirname, '../src/sim/combat.ts'), 'utf8');

function createChronosExpeditionSim(worldId: FlightWorld, startAltFrac: number, startVy: number): FluidSimEngine {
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
        tier: 'chronos_dart',
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: true,
          vortexSculptor: true,
        },
        pos: { x: 0, y: startY, z: 0 },
        vel: { x: 0, y: startVy, z: -260 },
        harmony: 100,
        autoTrim: true,
      },
    ],
  });
  return sim;
}

function createChorusSim(seed = 1979): FluidSimEngine {
  const sim = new FluidSimEngine(seed);
  const world: FlightWorld = 'grand_harmonic';
  const enc = region(world);
  const playerSpawn: CraftSpawnConfig = {
    id: 'player',
    isPlayer: true,
    name: 'Pilot',
    tier: 'sol_drifter',
    autoTrim: true,
    pos: vec3(340, 220, 2220),
    vel: vec3(0, 0, -74),
    upgrades: {
      governorStripped: false,
      harmonicCapacitor: false,
      counterRotatingRotor: false,
      vortexSculptor: false,
    },
  };
  const companion = wingSpawn(playerSpawn, world);
  sim.initWorld({ ...enc, encounterId: world, expedition: true, spawns: [playerSpawn, companion] });
  const player = sim.getPlayer()!;
  flightOf(player).chorus = new ChorusFlight('practice', world);
  return sim;
}

function createRivalSim(seed = 1979): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === 'twin_mirrors') ?? ENCOUNTERS[0];
  const sim = new FluidSimEngine(seed);
  sim.initWorld({
    expedition: false,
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
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: true,
          vortexSculptor: true,
        },
        pos: { ...enc.playerSpawnPos },
        vel: { ...enc.playerSpawnVel },
        harmony: 100,
        autoTrim: true,
      },
      {
        id: 'rival-1',
        name: 'Rival',
        isPlayer: false,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: enc.playerSpawnPos.x, y: enc.playerSpawnPos.y, z: enc.playerSpawnPos.z - 120 },
        vel: { ...enc.playerSpawnVel },
        harmony: 100,
        autoTrim: true,
      },
    ],
  });
  return sim;
}

describe('r17SpaceZeroGc', () => {
  it('scales computeHighAltMachAssist targetSpeedMs to local speedOfSoundMs while keeping omitted default in 295..330 m/s', () => {
    const out = createHighAltMachAssistResult();
    const legacy = computeHighAltMachAssist(960, 1200, true, false, 18, out, 220);
    expect(legacy).toBe(out);
    expect(legacy.targetSpeedMs).toBeGreaterThanOrEqual(295);
    expect(legacy.targetSpeedMs).toBeLessThanOrEqual(330);
    expect(legacy.extraAccelMs2).toBeCloseTo(98 * legacy.assistFactor, 6);
    expect(legacy.regime).toBe('CLIMB_BOOST');

    const steep = computeHighAltMachAssist(960, 1200, false, false, -60, out, 220);
    expect(steep.regime).toBe('STEEP_REENTRY');
    expect(steep.extraAccelMs2).toBeCloseTo(46 * steep.assistFactor, 6);

    const vulcan = computeHighAltMachAssist(960, 1200, true, true, 18, out, 250, 357.7);
    expect(vulcan.active).toBe(true);
    expect(vulcan.targetSpeedMs).toBeCloseTo(357.7 * (1.05 + 0.05 * vulcan.assistFactor), 6);
    expect(vulcan.targetSpeedMs / 357.7).toBeGreaterThanOrEqual(1.05);

    const cool = computeHighAltMachAssist(960, 1200, true, true, 18, out, 250, 305.0);
    expect(cool.targetSpeedMs).toBeCloseTo(305.0 * (1.05 + 0.05 * cool.assistFactor), 6);
    expect(cool.targetSpeedMs / 305.0).toBeGreaterThanOrEqual(1.05);
  });

  it('crosses Mach >= 1.01 and emits sonicBoomCrossedThisTick across ALL 8/8 worlds without setReentryState override', () => {
    for (const worldId of ALL_WORLDS) {
      // Phase A: high-altitude Chronos-X boost climb (0.76 * karman)
      const climbSim = createChronosExpeditionSim(worldId, 0.76, 20);
      const climbPlayer = climbSim.getPlayer()!;
      const climbKeys: RawKeyState = {
        ...createEmptyRawKeys(),
        throttleUp: true,
        boost: true,
      };
      climbPlayer.controls.throttle = 1;
      climbPlayer.controls.throttleLever = 1;

      let maxMach = 0;
      let boomFired = false;
      for (let i = 0; i < 420; i++) {
        climbSim.step({ player: climbKeys }, FIXED_DT);
        const st = climbSim.getSpaceDynamicsTelemetry();
        maxMach = Math.max(maxMach, st.machNumber);
        if (st.sonicBoomCrossedThisTick) boomFired = true;
        if (maxMach >= 1.01 && boomFired) break;
      }

      // Phase B: if climb didn't already trigger both, verify Chronos-X shock dive too
      if (maxMach < 1.01 || !boomFired) {
        const diveSim = createChronosExpeditionSim(worldId, 0.72, -55);
        const divePlayer = diveSim.getPlayer()!;
        const diveKeys: RawKeyState = {
          ...createEmptyRawKeys(),
          throttleUp: true,
          boost: true,
          pitchDown: true,
        };
        divePlayer.controls.throttle = 1;
        divePlayer.controls.throttleLever = 1;
        for (let i = 0; i < 420; i++) {
          diveSim.step({ player: diveKeys }, FIXED_DT);
          const st = diveSim.getSpaceDynamicsTelemetry();
          maxMach = Math.max(maxMach, st.machNumber);
          if (st.sonicBoomCrossedThisTick) boomFired = true;
          if (maxMach >= 1.01 && boomFired) break;
        }
      }

      expect(maxMach, `${worldId} maxMach`).toBeGreaterThanOrEqual(1.01);
      expect(boomFired, `${worldId} sonicBoomCrossedThisTick`).toBe(true);
    }
  });

  it('blocks F3 and Backslash behind open Field Atlas across all modes', () => {
    for (const mode of ALL_MODES) {
      const openCtx = createDefaultInputRouterContext({ mode, atlasOpen: true });
      const closedCtx = createDefaultInputRouterContext({ mode, atlasOpen: false });
      expect(routeKeyDown('F3', openCtx).action, `${mode} F3 atlasOpen`).toBe('none');
      expect(routeKeyDown('Backslash', openCtx).action, `${mode} Backslash atlasOpen`).toBe('none');
      expect(routeKeyDown('F3', closedCtx).action, `${mode} F3 atlasClosed`).toBe('toggle_first_person');
      expect(routeKeyDown('Backslash', closedCtx).action, `${mode} Backslash atlasClosed`).toBe('toggle_first_person');
    }
  });

  it('formats grapple lock activePrompt in uppercase to match rangefinder and interact pills', () => {
    const state = createJourneymanToolState();
    state.activeTool = 'grapple';
    state.equipBlend = 1;
    const out = createJourneymanToolOutput();
    const registry: WorldInteractableRegistry = {
      worldId: 'calibration',
      items: [],
      thinIcePatches: [],
      grappleAnchors: [
        {
          id: 'anch-1',
          worldId: 'calibration',
          kind: 'crampon_anchor',
          category: 'grapple',
          label: 'Alpine Mast Pin',
          actionVerb: 'GRAPPLE',
          pos: { x: 0, y: 8, z: -14 },
          anchorPos: { x: 0, y: 8, z: -14 },
          groundHeight: 0,
          waterHeight: 0,
          submerged: false,
          interactRadius: 3,
          grappleable: true,
          grappleRangeM: 40,
          requiredDurationSec: 0,
          progress: 0,
          completed: false,
          active: true,
          fractureState: 'intact',
          fractureLoad: 0,
          stressTimer: 0,
          cooldownSec: 0,
          colorHex: 0xffffff,
          metaValue: 0,
          requiresTool: 'grapple',
        },
      ],
    };
    const input: JourneymanToolInput = {
      requestedTool: null,
      cycleNext: false,
      cyclePrev: false,
      primaryHeld: false,
      primaryPressed: false,
      cancelPressed: false,
      playerPos: { x: 0, y: 0, z: 0 },
      playerVel: { x: 0, y: 0, z: 0 },
      eyePos: { x: 0, y: 1.6, z: 0 },
      aimDir: { x: 0, y: 6.4, z: -14 },
      surfaceGravity: 9.81,
      stamina: 1,
      craftPos: null,
      craftIntegrity: 1,
      isOnFoot: true,
    };

    stepJourneymanTools(state, out, input, FIXED_DT, registry);
    expect(out.activePrompt).toBe('GRAPPLE · ALPINE MAST PIN');
  });

  it('reuses craft.aero, scratch Vec3s, and getBeatInfo() across 120 ticks without per-tick allocation', () => {
    const sim = createChorusSim(1979);
    const player = sim.getPlayer()!;
    const wing = sim.aircraft.find((c) => c.id === CHORUS)!;
    const internal = sim as unknown as {
      _scratchVelBefore: object;
      _scratchAccWorld: object;
      _scratchIw: object;
      _scratchGyroTerm: object;
      _scratchAlphaAng: object;
      _scratchDv: object;
      _beatInfoScratch: object;
    };

    const playerAeroRef = player.aero;
    const wingAeroRef = wing.aero;
    const velBeforeRef = internal._scratchVelBefore;
    const accWorldRef = internal._scratchAccWorld;
    const iwRef = internal._scratchIw;
    const gyroRef = internal._scratchGyroTerm;
    const alphaRef = internal._scratchAlphaAng;
    const dvRef = internal._scratchDv;
    const beatRef = sim.getBeatInfo();
    expect(beatRef).toBe(internal._beatInfoScratch);

    for (let i = 0; i < 120; i++) {
      const inputs: Record<string, RawKeyState> = { player: createEmptyRawKeys() };
      chorusInputs(sim, inputs);
      sim.step(inputs, FIXED_DT);

      expect(player.aero).toBe(playerAeroRef);
      expect(wing.aero).toBe(wingAeroRef);
      expect(Number.isFinite(player.aero.airspeed)).toBe(true);
      expect(player.aero.airspeed).toBeGreaterThan(10);
      expect(sim.getBeatInfo()).toBe(beatRef);
      expect(internal._scratchVelBefore).toBe(velBeforeRef);
      expect(internal._scratchAccWorld).toBe(accWorldRef);
      expect(internal._scratchIw).toBe(iwRef);
      expect(internal._scratchGyroTerm).toBe(gyroRef);
      expect(internal._scratchAlphaAng).toBe(alphaRef);
      expect(internal._scratchDv).toBe(dvRef);
    }

    // Static source checks
    const stepStart = engineSource.indexOf('public step(inputsByCraftId');
    expect(stepStart).toBeGreaterThan(-1);
    const stepBody = engineSource.slice(stepStart);
    expect(stepBody).not.toContain('craft.aero = {');
    expect(engineSource).not.toContain('return { beatPhase, barIndex, isDownbeatWindow }');
  });

  it('reuses empty newHonorEvents array in combat.ts when 0 honor events fire and removes aircraft.find()', () => {
    const sim = createRivalSim(1979);
    const cooldowns = new Map<string, number>();
    const out1 = stepCombatAndHonor(sim.aircraft, sim.encounter, FIXED_DT, 1.0, [], cooldowns, false);
    const out2 = stepCombatAndHonor(sim.aircraft, sim.encounter, FIXED_DT, 1.0 + FIXED_DT, [], cooldowns, false);
    expect(out1.newHonorEvents).toHaveLength(0);
    expect(out2.newHonorEvents).toHaveLength(0);
    expect(out1.newHonorEvents).toBe(out2.newHonorEvents);

    const outSalute = stepCombatAndHonor(sim.aircraft, sim.encounter, FIXED_DT, 2.0, [], cooldowns, true);
    expect(outSalute.newHonorEvents).toHaveLength(1);
    expect(outSalute.newHonorEvents[0].kind).toBe('wing_rock_salute');
    expect(outSalute.newHonorEvents).not.toBe(out1.newHonorEvents);

    expect(combatSource).not.toContain('aircraft.find(');
  });
});
