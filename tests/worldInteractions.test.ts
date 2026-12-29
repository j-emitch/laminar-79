import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';
import { RegionTerrain } from '../src/sim/regionTerrain';
import {
  radialClusterCoord,
  TERRAIN_CENTER_X,
  TERRAIN_CENTER_Z,
  TERRAIN_SPAN,
} from '../src/sim/swell';
import { getTerrainPreset, type TerrainBiomeId } from '../src/sim/terrain';
import {
  buildWorldInteractables,
  createInteractableStepResult,
  createNearestGrappleAnchorResult,
  createNearestInteractableResult,
  findNearestGrappleAnchor,
  findNearestInteractable,
  getInteractablePromptText,
  getRequiredToolHint,
  resetWorldInteractables,
  stepInteractableAction,
  stepInteractableActionDetailed,
  stepThinIcePatches,
  type InteractableKind,
} from '../src/sim/worldInteractions';
import {
  createJourneymanToolOutput,
  createJourneymanToolState,
  cycleJourneymanTool,
  GRAPPLE_COOLDOWN_SEC,
  GRAPPLE_MAX_ACCEL_MPS2,
  GRAPPLE_RELEASE_DIST_M,
  GRAPPLE_STAMINA_COST,
  isValidToolTransition,
  JOURNEYMAN_TOOL_ORDER,
  RANGEFINDER_MAX_RANGE_M,
  SCANNER_COOLDOWN_SEC,
  SCANNER_MAX_RADIUS_M,
  SCANNER_PULSE_DURATION_SEC,
  stepJourneymanTools,
  type JourneymanToolInput,
} from '../src/sim/journeymanTools';
import {
  BEACON_HALO_FRAG,
  BEACON_HALO_VERT,
  buildWorldInteractionsVisual,
  GRAPPLE_CUE_FRAG,
  GRAPPLE_CUE_VERT,
  INTERACTABLE_EMISSIVE_FRAG,
  INTERACTABLE_EMISSIVE_VERT,
  THIN_ICE_FRAG,
  THIN_ICE_VERT,
  WORLD_INTERACTIONS_MAX_DRAWABLES,
  WORLD_INTERACTIONS_MAX_EMISSIVE,
} from '../src/render/worldInteractionsVisual';

const WORLD_TO_BIOME: Record<FlightWorld, TerrainBiomeId> = {
  calibration: 'aurelia_mesa',
  twin_mirrors: 'saturnia_spires',
  roche_slingshot: 'orion_ridge',
  grand_harmonic: 'hyperion_trench',
  velvet_shear: 'calypso_canyon',
  vulcan_caldera: 'obsidian_caldera',
  borealis_fjord: 'aurora_fjord',
  free_flight: 'orrery_lab',
};

const INTENTIONAL_WATER_IDS = new Set([
  'pelagia_buoy_channel',
  'pelagia_buoy_lagoon',
  'pelagia_tidal_bell',
  'borealis_thin_ice_1',
  'borealis_thin_ice_2',
]);

const EXPECTED_KINDS_BY_WORLD: Record<FlightWorld, InteractableKind[]> = {
  calibration: ['crampon_anchor', 'ice_core_beacon', 'alpine_windsock'],
  twin_mirrors: ['recorder_buoy', 'sea_stack_hold', 'tidal_bell'],
  roche_slingshot: ['gravity_monolith', 'tether_pylon'],
  grand_harmonic: ['solar_relay', 'oasis_well'],
  velvet_shear: ['karst_vine_anchor', 'visor_wipe_station', 'biolum_flora'],
  vulcan_caldera: ['geothermal_vent', 'thermal_shelter', 'basalt_grapple_post'],
  borealis_fjord: ['thin_ice_patch', 'aurora_beacon_tuner', 'ice_cavern_scan'],
  free_flight: ['biome_cairn', 'field_repair_beacon', 'weather_relay_mount'],
};

function mockTerrain(x: number, z: number): number {
  return 12 + Math.sin(x * 0.02) * 8 + Math.cos(z * 0.015) * 6;
}

function mockWaterForWorld(worldId: FlightWorld): (x: number, z: number) => number {
  if (worldId === 'twin_mirrors') return () => 42;
  if (worldId === 'borealis_fjord') return () => 20;
  return () => -999;
}

function baseToolInput(overrides: Partial<JourneymanToolInput> = {}): JourneymanToolInput {
  return {
    requestedTool: null,
    cycleNext: false,
    cyclePrev: false,
    primaryHeld: false,
    primaryPressed: false,
    cancelPressed: false,
    playerPos: { x: 0, y: 12, z: 0 },
    playerVel: { x: 0, y: 0, z: 0 },
    eyePos: { x: 0, y: 13.62, z: 0 },
    aimDir: { x: 0, y: 0, z: -1 },
    surfaceGravity: 9.80665,
    stamina: 1.0,
    craftPos: null,
    craftIntegrity: 1.0,
    isOnFoot: true,
    ...overrides,
  };
}

describe('worldInteractions registry', () => {
  it('builds deterministic, grounded interactables and keeps dry props at groundHeight even with water above terrain', () => {
    for (const worldId of FLIGHT_WORLDS) {
      const waterFn = mockWaterForWorld(worldId);
      const regA = buildWorldInteractables(worldId, mockTerrain, waterFn);
      const regB = buildWorldInteractables(worldId, mockTerrain, waterFn);

      expect(regA.worldId).toBe(worldId);
      expect(regA.items.length).toBeGreaterThanOrEqual(4);
      expect(regA.grappleAnchors.length).toBeGreaterThanOrEqual(2);
      expect(regA.items.map((i) => i.id)).toEqual(regB.items.map((i) => i.id));

      const uniqueIds = new Set(regA.items.map((i) => i.id));
      expect(uniqueIds.size).toBe(regA.items.length);

      const kinds = new Set(regA.items.map((i) => i.kind));
      for (const expectedKind of EXPECTED_KINDS_BY_WORLD[worldId]) {
        expect(kinds.has(expectedKind), `${worldId} missing ${expectedKind}`).toBe(true);
      }

      for (const item of regA.items) {
        const expectedGround = mockTerrain(item.pos.x, item.pos.z);
        const expectedWater = waterFn(item.pos.x, item.pos.z);
        expect(item.groundHeight).toBeCloseTo(expectedGround, 5);
        expect(item.waterHeight).toBeCloseTo(expectedWater, 5);
        expect(Number.isFinite(item.pos.y)).toBe(true);
        expect(Number.isFinite(item.anchorPos.y)).toBe(true);
        expect(item.anchorPos.y).toBeGreaterThanOrEqual(item.pos.y);

        if (item.kind === 'recorder_buoy' && expectedWater > expectedGround + 0.15) {
          expect(item.submerged).toBe(true);
          expect(item.pos.y).toBeGreaterThanOrEqual(expectedGround);
          expect(item.pos.y).toBeLessThan(expectedWater);
        } else if (
          (item.kind === 'tidal_bell' || item.kind === 'thin_ice_patch') &&
          expectedWater > -900 &&
          expectedWater > expectedGround + 0.15
        ) {
          expect(item.pos.y).toBeCloseTo(expectedWater, 5);
          expect(item.submerged).toBe(false);
        } else {
          // Dry-land props must NEVER float onto the water surface.
          expect(item.pos.y).toBeCloseTo(expectedGround, 5);
          expect(item.submerged).toBe(false);
        }
      }
    }
  });

  it('places ZERO dry-land interactables over water across all 8 worlds on RegionTerrain(extended = true)', () => {
    let drownedDryCount = 0;
    const drownedDetails: string[] = [];

    for (const worldId of FLIGHT_WORLDS) {
      const terrain = new RegionTerrain(getTerrainPreset(WORLD_TO_BIOME[worldId]));
      terrain.extended = true;
      const reg = buildWorldInteractables(
        worldId,
        (x, z) => terrain.heightAt(x, z),
        (x, z) => terrain.waterHeightAt(x, z)
      );

      for (const item of reg.items) {
        const gY = terrain.heightAt(item.pos.x, item.pos.z);
        const wY = terrain.waterHeightAt(item.pos.x, item.pos.z);
        const hasWater = wY > -900;

        if (INTENTIONAL_WATER_IDS.has(item.id)) {
          expect(hasWater && wY > gY + 0.5, `${worldId}/${item.id} should sit over water`).toBe(true);
          continue;
        }

        if (hasWater && gY <= wY + 0.5) {
          drownedDryCount++;
          drownedDetails.push(`${worldId}/${item.id}: gY=${gY.toFixed(2)} wY=${wY.toFixed(2)}`);
        }

        expect(item.pos.y).toBeCloseTo(gY, 5);
        expect(item.submerged).toBe(false);
        const sample = terrain.sample({ x: item.pos.x, y: gY, z: item.pos.z });
        expect(sample.normal.y, `${worldId}/${item.id} slope`).toBeGreaterThanOrEqual(0.7);
      }
    }

    expect(drownedDryCount, drownedDetails.join('\n')).toBe(0);
  });

  it('finds nearest interactable zero-GC with prompt label, action verb, and progress', () => {
    const reg = buildWorldInteractables('grand_harmonic', mockTerrain, () => -999);
    const relay = reg.items.find((i) => i.kind === 'solar_relay')!;
    const out = createNearestInteractableResult();

    // Out of range returns empty sentinel without allocating a new result object.
    const sameRefEmpty = findNearestInteractable(out, reg, { x: 2000, y: 0, z: 2000 }, 15);
    expect(sameRefEmpty).toBe(out);
    expect(out.found).toBe(false);
    expect(out.promptLabel).toBe('');

    // Approach and hold interact to excavate partially.
    stepInteractableAction(relay, 0.05, true);
    stepInteractableAction(relay, 0.05, true);

    const sameRefHit = findNearestInteractable(
      out,
      reg,
      { x: relay.pos.x + 1.5, y: relay.pos.y, z: relay.pos.z },
      14
    );
    expect(sameRefHit).toBe(out);
    expect(out.found).toBe(true);
    expect(out.item).toBe(relay);
    expect(out.canInteract).toBe(true);
    expect(out.promptLabel).toBe(relay.label);
    expect(out.actionVerb).toBe('EXCAVATE');
    expect(out.progress).toBeGreaterThan(0);
    expect(out.completed).toBe(false);

    // Complete excavation.
    let completed = false;
    for (let i = 0; i < 80; i++) {
      if (stepInteractableAction(relay, 0.05, true)) completed = true;
    }
    expect(completed).toBe(true);
    expect(relay.completed).toBe(true);

    // Completed non-repeatable item is hidden unless includeCompleted = true.
    findNearestInteractable(out, reg, relay.pos, 14, false);
    expect(out.found).toBe(false);
    findNearestInteractable(out, reg, relay.pos, 14, true);
    expect(out.found).toBe(true);
    expect(out.completed).toBe(true);
    expect(out.canInteract).toBe(false);

    resetWorldInteractables(reg);
    expect(relay.completed).toBe(false);
    expect(relay.progress).toBe(0);
  });

  it('requires matching tool when specified and handles repeatable visor-wipe cooldown', () => {
    const reg = buildWorldInteractables('velvet_shear', mockTerrain, () => -999);
    const flora = reg.items.find((i) => i.kind === 'biolum_flora')!;
    const wipe = reg.items.find((i) => i.kind === 'visor_wipe_station')!;

    // Wrong tool blocks scan progress.
    expect(stepInteractableAction(flora, 0.05, true, 'repair')).toBe(false);
    expect(flora.progress).toBe(0);

    // Matching scanner tool advances progress.
    expect(stepInteractableAction(flora, 0.05, true, 'scanner')).toBe(false);
    expect(flora.progress).toBeGreaterThan(0);

    // Instant repeatable visor wipe enters cooldown then becomes reusable.
    expect(stepInteractableAction(wipe, 0.016, true)).toBe(true);
    expect(wipe.completed).toBe(false);
    expect(stepInteractableAction(wipe, 0.016, true)).toBe(false);
    for (let i = 0; i < 40; i++) {
      stepInteractableAction(wipe, 0.05, false);
    }
    expect(stepInteractableAction(wipe, 0.016, true)).toBe(true);
  });

  it('exposes requiredToolMissing, requiredToolHint, actionVerb, and holdProgress cleanly for empty-handed [E]', () => {
    const reg = buildWorldInteractables('free_flight', mockTerrain, () => -999);
    const beacon = reg.items.find((i) => i.kind === 'field_repair_beacon')!;
    const out = createNearestInteractableResult();
    const stepOut = createInteractableStepResult();

    expect(getRequiredToolHint('scanner')).toBe('[1] EQUIP SCANNER');
    expect(getRequiredToolHint('rangefinder')).toBe('[2] EQUIP RANGEFINDER');
    expect(getRequiredToolHint('grapple')).toBe('[3] EQUIP GRAPPLE');
    expect(getRequiredToolHint('repair')).toBe('[G] EQUIP REPAIR');
    expect(getRequiredToolHint('none')).toBe('');

    // Empty-handed query surfaces explicit missing-tool hint without hiding the interactable.
    findNearestInteractable(out, reg, beacon.pos, 14, false, 'none');
    expect(out.found).toBe(true);
    expect(out.canInteract).toBe(true);
    expect(out.requiredTool).toBe('repair');
    expect(out.requiredToolMissing).toBe(true);
    expect(out.requiredToolHint).toBe('[G] EQUIP REPAIR');
    expect(out.actionVerb).toBe('REPAIR / RE-TRIM');
    expect(out.holdProgress).toBe(0);
    expect(getInteractablePromptText(out)).toContain('[G] EQUIP REPAIR');

    // Empty-handed step reports missing tool without mutating hold progress.
    stepInteractableActionDetailed(stepOut, beacon, 0.05, true, 'none');
    expect(stepOut.completed).toBe(false);
    expect(stepOut.requiredToolMissing).toBe(true);
    expect(stepOut.requiredToolHint).toBe('[G] EQUIP REPAIR');
    expect(stepOut.holdProgress).toBe(0);

    // Equipping matching tool clears requiredToolMissing and advances holdProgress.
    stepInteractableActionDetailed(stepOut, beacon, 0.05, true, 'repair');
    expect(stepOut.requiredToolMissing).toBe(false);
    expect(stepOut.holdProgress).toBeGreaterThan(0);
    findNearestInteractable(out, reg, beacon.pos, 14, false, 'repair');
    expect(out.requiredToolMissing).toBe(false);
    expect(out.requiredToolHint).toBe('');
    expect(out.holdProgress).toBeCloseTo(stepOut.holdProgress, 6);
    expect(getInteractablePromptText(out)).toMatch(/REPAIR \/ RE-TRIM · .*\(\d+%\)/);
  });

  it('keeps |meshTriY - exactY| <= 0.35m on all 34 dry interactables across the 256x256 radial-clustered terrain mesh', () => {
    const segs = 256;
    const cols = segs + 1;
    const half = TERRAIN_SPAN * 0.5;
    const axisX = new Float32Array(cols);
    const axisZ = new Float32Array(cols);
    for (let g = 0; g < cols; g++) {
      const c = radialClusterCoord((g / segs) * 2 - 1) * half;
      axisX[g] = TERRAIN_CENTER_X + c;
      axisZ[g] = TERRAIN_CENTER_Z + c;
    }
    const findCell = (axis: Float32Array, v: number): number => {
      let lo = 0;
      let hi = segs - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (axis[mid] <= v) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };

    let dryCount = 0;
    const offenders: string[] = [];
    for (const worldId of FLIGHT_WORLDS) {
      const terrain = new RegionTerrain(getTerrainPreset(WORLD_TO_BIOME[worldId]));
      terrain.extended = true;
      const reg = buildWorldInteractables(
        worldId,
        (x, z) => terrain.heightAt(x, z),
        (x, z) => terrain.waterHeightAt(x, z)
      );
      for (const item of reg.items) {
        if (INTENTIONAL_WATER_IDS.has(item.id)) continue;
        dryCount++;
        const gx = findCell(axisX, item.pos.x);
        const gz = findCell(axisZ, item.pos.z);
        const x0 = axisX[gx];
        const x1 = axisX[gx + 1];
        const z0 = axisZ[gz];
        const z1 = axisZ[gz + 1];
        const tx = (item.pos.x - x0) / (x1 - x0);
        const tz = (item.pos.z - z0) / (z1 - z0);
        const ha = terrain.heightAt(x0, z0);
        const hb = terrain.heightAt(x1, z0);
        const hc = terrain.heightAt(x0, z1);
        const hd = terrain.heightAt(x1, z1);
        const triY =
          tx + tz <= 1
            ? ha + (hb - ha) * tx + (hc - ha) * tz
            : hd + (hc - hd) * (1 - tx) + (hb - hd) * (1 - tz);
        const diff = triY - item.groundHeight;
        if (Math.abs(diff) > 0.35) {
          offenders.push(`${worldId}/${item.id}: diff=${diff.toFixed(2)}m`);
        }
      }
    }
    expect(dryCount).toBe(34);
    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  it('transitions Borealis thin-ice fracture patches intact -> warning -> cracking -> ruptured', () => {
    const reg = buildWorldInteractables('borealis_fjord', () => 8, () => 20);
    expect(reg.thinIcePatches.length).toBeGreaterThanOrEqual(2);
    const patch = reg.thinIcePatches[0];

    expect(patch.fractureState).toBe('intact');

    // Light step triggers warning, then stepping off recovers back to intact.
    const stepped = stepThinIcePatches(reg, patch.pos, 0.4, 0.05, false);
    expect(stepped).toBe(patch);
    expect(patch.fractureState).toBe('warning');

    const offPos = { x: patch.pos.x + 100, y: patch.pos.y, z: patch.pos.z };
    for (let i = 0; i < 15; i++) {
      expect(stepThinIcePatches(reg, offPos, 0.4, 0.05, false)).toBeNull();
    }
    expect(patch.fractureState).toBe('intact');

    // Sustained load advances warning -> cracking -> ruptured.
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      stepThinIcePatches(reg, patch.pos, 0.4, 0.05, true);
      seen.add(patch.fractureState);
    }
    expect(seen.has('warning')).toBe(true);
    expect(seen.has('cracking')).toBe(true);
    expect(seen.has('ruptured')).toBe(true);
    expect(patch.fractureState).toBe('ruptured');
    expect(patch.fractureLoad).toBe(1);
  });
});

describe('journeymanTools state machine', () => {
  it('validates tool transitions, cycling, and on-foot gating', () => {
    expect(JOURNEYMAN_TOOL_ORDER).toEqual(['none', 'scanner', 'rangefinder', 'grapple', 'repair']);
    expect(cycleJourneymanTool('none', 1)).toBe('scanner');
    expect(cycleJourneymanTool('none', -1)).toBe('repair');
    expect(cycleJourneymanTool('repair', 1)).toBe('none');

    expect(isValidToolTransition('none', 'scanner', 'idle')).toBe(true);
    expect(isValidToolTransition('grapple', 'repair', 'pulling')).toBe(false);
    expect(isValidToolTransition('grapple', 'none', 'pulling')).toBe(true);
    expect(isValidToolTransition('grapple', 'grapple', 'pulling')).toBe(true);

    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();
    stepJourneymanTools(state, out, baseToolInput({ requestedTool: 'scanner', isOnFoot: false }), 0.016);
    expect(out.activeTool).toBe('none');
    expect(state.activeTool).toBe('none');
  });

  it('runs scanner sweep pulse with rising trigger, expansion, and cooldown', () => {
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();

    stepJourneymanTools(
      state,
      out,
      baseToolInput({ requestedTool: 'scanner', primaryPressed: true, primaryHeld: true }),
      0.016
    );
    expect(out.activeTool).toBe('scanner');
    expect(out.toolTransitionedThisTick).toBe(true);
    expect(out.scannerTriggeredThisTick).toBe(true);
    expect(state.scannerPhase).toBe('sweeping');
    expect(out.ikAimWeight).toBeGreaterThan(0);

    // Advance partway through sweep.
    let peakRadius = 0;
    let peakAlpha = 0;
    const ticks = Math.ceil((SCANNER_PULSE_DURATION_SEC + 0.1) / 0.05);
    for (let i = 0; i < ticks; i++) {
      stepJourneymanTools(state, out, baseToolInput(), 0.05);
      peakRadius = Math.max(peakRadius, out.scannerPulseRadiusM);
      peakAlpha = Math.max(peakAlpha, out.scannerPulseAlpha);
    }
    expect(peakRadius).toBeCloseTo(SCANNER_MAX_RADIUS_M, 0);
    expect(peakAlpha).toBeGreaterThan(0.9);
    expect(state.scannerPhase).toBe('cooldown');

    // Cooldown prevents immediate re-trigger.
    stepJourneymanTools(state, out, baseToolInput({ primaryPressed: true }), 0.05);
    expect(out.scannerTriggeredThisTick).toBe(false);

    // After cooldown expires, scanner returns to idle and can trigger again.
    const coolTicks = Math.ceil((SCANNER_COOLDOWN_SEC + 0.1) / 0.05);
    for (let i = 0; i < coolTicks; i++) {
      stepJourneymanTools(state, out, baseToolInput(), 0.05);
    }
    expect(state.scannerPhase).toBe('idle');
    stepJourneymanTools(state, out, baseToolInput({ primaryPressed: true }), 0.016);
    expect(out.scannerTriggeredThisTick).toBe(true);
  });

  it('locks rangefinder onto world anchors and falls back to terrain ray march', () => {
    const reg = buildWorldInteractables('roche_slingshot', () => 10, () => -999);
    const monolith = reg.items.find((i) => i.kind === 'gravity_monolith')!;
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();

    const eyePos = { x: monolith.anchorPos.x, y: monolith.anchorPos.y, z: monolith.anchorPos.z + 80 };
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        requestedTool: 'rangefinder',
        eyePos,
        playerPos: { x: eyePos.x, y: eyePos.y - 1.6, z: eyePos.z },
        aimDir: { x: 0, y: 0, z: -1 },
      }),
      0.016,
      reg
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(out.rangefinderDistM).toBeCloseTo(80, 0);
    expect(out.rangefinderTargetLabel).toBe(monolith.label);

    // Looking downward hits flat terrain at y=0.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        eyePos: { x: 0, y: 50, z: 0 },
        aimDir: { x: 0, y: -1, z: 0 },
      }),
      0.016,
      undefined,
      () => 0
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(out.rangefinderDistM).toBeGreaterThanOrEqual(48);
    expect(out.rangefinderDistM).toBeLessThanOrEqual(64);
    expect(out.rangefinderTargetLabel).toBe('TERRAIN');

    // Looking at open sky reports max range unlocked.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        eyePos: { x: 0, y: 50, z: 0 },
        aimDir: { x: 0, y: 1, z: 0 },
      }),
      0.016,
      undefined,
      () => 0
    );
    expect(out.rangefinderHasLock).toBe(false);
    expect(out.rangefinderDistM).toBe(RANGEFINDER_MAX_RANGE_M);
  });

  it('casts, pulls toward anchor, drains stamina once, enforces release/accel bounds, and handles emergency stow', () => {
    const reg = buildWorldInteractables('vulcan_caldera', () => 10, () => -999);
    const post = reg.grappleAnchors[0];
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();
    const anchorOut = createNearestGrappleAnchorResult();

    const startPos = { x: post.anchorPos.x, y: 10, z: post.anchorPos.z + 24 };
    const aimDir = { x: 0, y: (post.anchorPos.y - (startPos.y + 1.62)) / 24, z: -1 };
    findNearestGrappleAnchor(anchorOut, reg, startPos, aimDir, 45);
    expect(anchorOut.found).toBe(true);
    expect(anchorOut.anchor).toBe(post);

    // Equip and fire grapple.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        requestedTool: 'grapple',
        primaryPressed: true,
        primaryHeld: true,
        playerPos: startPos,
        eyePos: { x: startPos.x, y: startPos.y + 1.62, z: startPos.z },
        aimDir,
        surfaceGravity: 10.98,
      }),
      0.016,
      reg
    );
    expect(state.grapplePhase).toBe('casting');
    expect(out.grappleAnchorId).toBe(post.id);

    // Simulate hook flight until pulling starts, then integrate body velocity/position.
    const pos = { ...startPos };
    const vel = { x: 0, y: 0, z: 0 };
    let totalStaminaDrain = 0;
    let sawPull = false;
    let released = false;

    for (let i = 0; i < 120; i++) {
      stepJourneymanTools(
        state,
        out,
        baseToolInput({
          primaryHeld: true,
          playerPos: pos,
          playerVel: vel,
          eyePos: { x: pos.x, y: pos.y + 1.62, z: pos.z },
          aimDir,
          surfaceGravity: 10.98,
        }),
        0.05,
        reg
      );
      totalStaminaDrain += out.grappleStaminaDrain;
      if (out.grapplePhase === 'pulling') {
        sawPull = true;
        const accMag = Math.hypot(out.grappleAccel.x, out.grappleAccel.y, out.grappleAccel.z);
        expect(accMag).toBeLessThanOrEqual(GRAPPLE_MAX_ACCEL_MPS2 + 1e-5);
        expect(out.grappleCableTension).toBeGreaterThan(0);
        expect(out.grappleCableTension).toBeLessThanOrEqual(1);
        vel.x += out.grappleAccel.x * 0.05;
        vel.y += out.grappleAccel.y * 0.05;
        vel.z += out.grappleAccel.z * 0.05;
        pos.x += vel.x * 0.05;
        pos.y += vel.y * 0.05;
        pos.z += vel.z * 0.05;
      }
      if (out.grappleReleasedThisTick) {
        released = true;
        break;
      }
    }

    expect(sawPull).toBe(true);
    expect(totalStaminaDrain).toBeCloseTo(GRAPPLE_STAMINA_COST, 5);
    expect(released).toBe(true);
    const finalDist = Math.hypot(
      post.anchorPos.x - pos.x,
      post.anchorPos.y - pos.y,
      post.anchorPos.z - pos.z
    );
    expect(finalDist).toBeLessThanOrEqual(GRAPPLE_RELEASE_DIST_M + 1.5);

    // Emergency stow mid-cast cleanly releases grapple.
    for (let i = 0; i < 15; i++) {
      stepJourneymanTools(state, out, baseToolInput({ playerPos: startPos }), 0.05, reg);
    }
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        primaryPressed: true,
        primaryHeld: true,
        playerPos: startPos,
        eyePos: { x: startPos.x, y: startPos.y + 1.62, z: startPos.z },
        aimDir,
      }),
      0.016,
      reg
    );
    expect(state.grapplePhase).toBe('casting');
    stepJourneymanTools(
      state,
      out,
      baseToolInput({ requestedTool: 'none', playerPos: startPos }),
      0.016,
      reg
    );
    expect(out.activeTool).toBe('none');
    expect(out.grappleReleasedThisTick).toBe(true);
    expect(state.grappleAnchorId).toBe('');
  });

  it('progresses craft field repair from damaged to 1.0 and emits completion exactly once', () => {
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();
    const craftPos = { x: 2, y: 12, z: -2 };
    let integrity = 0.5;
    let completions = 0;

    // Out-of-range does not repair.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        requestedTool: 'repair',
        primaryHeld: true,
        playerPos: { x: 20, y: 12, z: 0 },
        craftPos,
        craftIntegrity: integrity,
      }),
      0.05
    );
    expect(out.repairActive).toBe(false);

    // In-range completes repair smoothly.
    for (let i = 0; i < 80; i++) {
      stepJourneymanTools(
        state,
        out,
        baseToolInput({
          primaryHeld: true,
          playerPos: { x: 0, y: 12, z: 0 },
          craftPos,
          craftIntegrity: integrity,
        }),
        0.05
      );
      integrity = Math.min(1, integrity + out.repairDelta);
      if (out.repairCompletedThisTick) completions += 1;
      if (integrity >= 1) break;
    }

    expect(integrity).toBe(1);
    expect(completions).toBe(1);
    expect(out.ikAimWeight).toBeGreaterThan(0.5);

    // Holding primary after completion does not double-emit even with stale integrity.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        primaryHeld: true,
        playerPos: { x: 0, y: 12, z: 0 },
        craftPos,
        craftIntegrity: 0.9,
      }),
      0.05
    );
    expect(out.repairCompletedThisTick).toBe(false);
  });

  it('refines terrain rangefinder ray-march with 5-step binary search to < 0.5m precision', () => {
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();

    // Flat plane at y=0 probed from several non-grid altitudes.
    for (const h of [50, 123.7, 317.4, 612.8]) {
      stepJourneymanTools(
        state,
        out,
        baseToolInput({
          requestedTool: 'rangefinder',
          eyePos: { x: 0, y: h, z: 0 },
          aimDir: { x: 0, y: -1, z: 0 },
        }),
        0.016,
        undefined,
        () => 0
      );
      expect(out.rangefinderHasLock).toBe(true);
      expect(out.rangefinderTargetLabel).toBe('TERRAIN');
      expect(Math.abs(out.rangefinderDistM - h)).toBeLessThan(0.5);
    }

    // Sloped ridge: ground rises to y=20 at z=-100 along a pitched ray.
    const slopeZ = 100;
    const slopeY = 20;
    const expectedDist = Math.hypot(slopeZ, slopeY);
    const invLen = 1 / expectedDist;
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        requestedTool: 'rangefinder',
        eyePos: { x: 0, y: 0, z: 0 },
        aimDir: { x: 0, y: slopeY * invLen, z: -slopeZ * invLen },
      }),
      0.016,
      undefined,
      (_x, z) => (z <= -slopeZ ? 80 : 0)
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(Math.abs(out.rangefinderDistM - expectedDist)).toBeLessThan(0.5);
  });

  it('releases, stows immediately, and queues requested tool on blocked mid-grapple switch', () => {
    const reg = buildWorldInteractables('vulcan_caldera', () => 10, () => -999);
    const post = reg.grappleAnchors[0];
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();

    const startPos = { x: post.anchorPos.x, y: 10, z: post.anchorPos.z + 24 };
    const aimDir = { x: 0, y: (post.anchorPos.y - (startPos.y + 1.62)) / 24, z: -1 };

    // Cast grapple toward anchor.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({
        requestedTool: 'grapple',
        primaryPressed: true,
        primaryHeld: true,
        playerPos: startPos,
        eyePos: { x: startPos.x, y: startPos.y + 1.62, z: startPos.z },
        aimDir,
      }),
      0.016,
      reg
    );
    expect(state.grapplePhase).toBe('casting');

    // Request scanner while casting (blocked transition): releases cable, stows to 'none', queues 'scanner'.
    stepJourneymanTools(
      state,
      out,
      baseToolInput({ requestedTool: 'scanner', primaryHeld: true, playerPos: startPos, aimDir }),
      0.016,
      reg
    );
    expect(out.grappleReleasedThisTick).toBe(true);
    expect(out.activeTool).toBe('none');
    expect(out.toolTransitionedThisTick).toBe(true);
    expect(state.pendingTool).toBe('scanner');
    expect(state.grapplePhase).toBe('cooldown');

    // Advance past grapple cooldown; queued scanner auto-equips cleanly.
    const ticks = Math.ceil((GRAPPLE_COOLDOWN_SEC + 0.1) / 0.05);
    let autoEquipped = false;
    for (let i = 0; i < ticks; i++) {
      stepJourneymanTools(state, out, baseToolInput({ playerPos: startPos, aimDir }), 0.05, reg);
      if (out.activeTool === 'scanner' && out.toolTransitionedThisTick) {
        autoEquipped = true;
        break;
      }
    }
    expect(autoEquipped).toBe(true);
    expect(state.pendingTool).toBeNull();
    expect(state.activeTool).toBe('scanner');
  });
});

describe('worldInteractionsVisual renderer', () => {
  it('stays <= 6 drawables across all 8 worlds, enforces emissive <= 0.65, updates Borealis thin-ice states, and disposes idempotently', () => {
    for (const worldId of FLIGHT_WORLDS) {
      const terrain = new RegionTerrain(getTerrainPreset(WORLD_TO_BIOME[worldId]));
      terrain.extended = true;
      const reg = buildWorldInteractables(
        worldId,
        (x, z) => terrain.heightAt(x, z),
        (x, z) => terrain.waterHeightAt(x, z)
      );
      const handle = buildWorldInteractionsVisual(reg, { maxEmissive: 1.5 });

      const counts = countSceneDrawables(handle.group);
      const total = counts.meshes + counts.instancedMeshes;
      expect(total, `${worldId} drawable count`).toBeLessThanOrEqual(WORLD_INTERACTIONS_MAX_DRAWABLES);
      expect(handle.getDrawableCount()).toBe(total);
      expect(handle.maxEmissive).toBe(WORLD_INTERACTIONS_MAX_EMISSIVE);

      handle.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
          const mat = obj.material;
          if (mat instanceof THREE.MeshStandardMaterial) {
            expect(mat.emissiveIntensity).toBeLessThanOrEqual(WORLD_INTERACTIONS_MAX_EMISSIVE);
          } else if (mat instanceof THREE.ShaderMaterial && mat.uniforms.uMaxEmissive) {
            expect(mat.uniforms.uMaxEmissive.value).toBeLessThanOrEqual(
              WORLD_INTERACTIONS_MAX_EMISSIVE
            );
          }
        }
      });

      const firstAnchor = reg.grappleAnchors[0];
      const firstItem = reg.items[0];
      handle.update(1.25, firstItem.pos, firstItem.id, firstAnchor?.id ?? null, { x: 1, z: 0 });

      if (firstAnchor) {
        const cueMesh = handle.group.getObjectByName(
          'world_interactables_grapple_cues'
        ) as THREE.InstancedMesh | null;
        expect(cueMesh).not.toBeNull();
        const cueAttr = cueMesh!.geometry.getAttribute('aInstanceCue') as THREE.InstancedBufferAttribute;
        expect(cueAttr.array[3]).toBeCloseTo(1.0, 4);
      }

      if (worldId === 'borealis_fjord') {
        expect(handle.thinIceCount).toBeGreaterThanOrEqual(2);
        expect(handle.thinIceMaterial).not.toBeNull();
        const patch = reg.thinIcePatches[0];
        expect(handle.getThinIceFractureState(patch.id)).toBe('intact');

        for (let i = 0; i < 60; i++) {
          stepThinIcePatches(reg, patch.pos, 0.4, 0.05, true);
        }
        handle.update(2.5, patch.pos);
        expect(handle.getThinIceFractureState(patch.id)).toBe('ruptured');
      } else {
        expect(handle.thinIceCount).toBe(0);
      }

      // Idempotent disposal check.
      expect(handle.isDisposed()).toBe(false);
      handle.dispose();
      expect(handle.isDisposed()).toBe(true);
      expect(handle.group.children.length).toBe(0);
      expect(() => handle.dispose()).not.toThrow();
    }
  });

  it('keeps all exported GLSL shaders free of reserved words, dead uniforms, and inverted smoothsteps', () => {
    const shaders: Array<[string, string]> = [
      ['INTERACTABLE_EMISSIVE_VERT', INTERACTABLE_EMISSIVE_VERT],
      ['INTERACTABLE_EMISSIVE_FRAG', INTERACTABLE_EMISSIVE_FRAG],
      ['GRAPPLE_CUE_VERT', GRAPPLE_CUE_VERT],
      ['GRAPPLE_CUE_FRAG', GRAPPLE_CUE_FRAG],
      ['BEACON_HALO_VERT', BEACON_HALO_VERT],
      ['BEACON_HALO_FRAG', BEACON_HALO_FRAG],
      ['THIN_ICE_VERT', THIN_ICE_VERT],
      ['THIN_ICE_FRAG', THIN_ICE_FRAG],
    ];
    const reservedRe = /\b(active|input|output|filter|sample|half|fixed|flat|centroid|patch)\b/g;
    const smoothRe = /\bsmoothstep\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,/g;
    const uniformRe = /\buniform\s+\w+\s+(\w+)\s*;/g;

    for (const [label, src] of shaders) {
      const clean = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
      expect(clean.match(reservedRe) ?? [], `${label} reserved words`).toEqual([]);

      smoothRe.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = smoothRe.exec(clean)) !== null) {
        expect(Number(sm[1]), `${label} smoothstep(${sm[1]}, ${sm[2]})`).toBeLessThan(Number(sm[2]));
      }

      uniformRe.lastIndex = 0;
      let um: RegExpExecArray | null;
      while ((um = uniformRe.exec(clean)) !== null) {
        const name = um[1];
        const refs = clean.match(new RegExp(`\\b${name}\\b`, 'g')) ?? [];
        expect(refs.length, `${label} dead uniform ${name}`).toBeGreaterThan(1);
      }
    }
  });
});

