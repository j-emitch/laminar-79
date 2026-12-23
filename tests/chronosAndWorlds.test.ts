import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier, loadDossier, updateDossierPeaks } from '../src/ai/dossier';
import { computeAiVirtualKeys } from '../src/ai/maneuvers';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { getHotspotSpecsForTier } from '../src/cockpit/cockpitBuilder';
import { createEngravedPlacardTexture, type EngravedPlacardSpec } from '../src/cockpit/pbrTextures';
import { blendWaterWrench, createAeroModel, WaveriderAero } from '../src/sim/aero';
import { getClimatePreset } from '../src/sim/climate';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { CRAFT_SPECS, CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { bodyAxes, qFromAxisAngle, vDot, vec3, vLen, vSub } from '../src/sim/math';
import { REGION_RADIUS } from '../src/sim/passage';
import { createPropulsionState } from '../src/sim/propulsion';
import { applyLightingPresetToClimate } from '../src/sim/shadowProbe';
import type { CraftTierId } from '../src/sim/types';

const BASE_UPGRADES = {
  governorStripped: false,
  harmonicCapacitor: false,
  counterRotatingRotor: false,
  vortexSculptor: false,
  laminarBoundaryPump: false,
};

function spawnSingle(tier: CraftTierId, encounterId = 'calibration', laminarBoundaryPump = false, pos = vec3(0, 320, 0), vel = vec3(0, 0, -90)) {
  const enc = ENCOUNTERS.find((e) => e.id === encounterId)!;
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    encounterId: enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    spawns: [
      {
        id: 'p',
        name: 'Test',
        isPlayer: true,
        tier,
        upgrades: { ...BASE_UPGRADES, laminarBoundaryPump },
        pos,
        vel,
        autoTrim: true,
      },
    ],
  });
  return { sim, craft: sim.getPlayer()! };
}

describe('CHRONOS-X waverider aerodynamics, boundary-layer pump, and new worlds', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps WaveriderAero drag strictly opposing velocity with exact effectiveCd and finite telemetry', () => {
    const { sim, craft } = spawnSingle('chronos_dart', 'calibration', false, vec3(0, 350, 0), vec3(0, -6, -120));
    const aero = createAeroModel('chronos_dart');
    expect(aero).toBeInstanceOf(WaveriderAero);
    craft.controls.throttle = 0;
    craft.controls.pitch = 0;
    craft.controls.roll = 0;
    craft.controls.yaw = 0;
    craft.controls.signature = 0;
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.06);
    const rawFlow = sim.flowField.sample(craft.pos, sim.simTime, craft.id, sim.terrain, sim.gravity, sim.climate);
    const centerFlow = { ...rawFlow, velocity: vec3(0, 0, 0) };
    const vRel = vSub(craft.vel, centerFlow.velocity);
    const speed = vLen(vRel);
    const w = aero.computeWrench(craft, sim.flowField, centerFlow, FIXED_DT, sim.simTime);

    const forceAlongNegVel = -vDot(w.forceWorld, vRel) / speed;
    expect(forceAlongNegVel).toBeCloseTo(w.dragTotal, 2);
    expect(w.dragTotal).toBeGreaterThan(100);
    expect(w.stallMargin).toBeGreaterThanOrEqual(0);
    expect(w.stallMargin).toBeLessThanOrEqual(1);
    expect(Number.isFinite(w.tailDownwashRad)).toBe(true);
    expect(Number.isFinite(w.effectiveCd)).toBe(true);
    expect(w.effectiveCd).toBeCloseTo(w.dragTotal / Math.max(1, 0.5 * centerFlow.density * speed * speed * craft.wingArea), 4);
  });

  it('decays airspeed and specific energy at 0% throttle (no perpetual motion)', () => {
    const { sim, craft } = spawnSingle('chronos_dart', 'free_flight', false, vec3(0, 520, 0), vec3(0, 0, -110));
    craft.controls.throttle = 0;
    craft.controls.throttleLever = 0;
    craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0);
    const startSpeed = vLen(craft.vel);
    const startEnergy = craft.pos.y + (startSpeed * startSpeed) / (2 * sim.gravity.system.surfaceGravity);
    const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, throttleCut: true };
    for (let i = 0; i < 360; i++) {
      sim.step({ p: { ...keys, throttleCut: i === 0 } });
    }
    const endSpeed = vLen(craft.vel);
    const endEnergy = craft.pos.y + (endSpeed * endSpeed) / (2 * sim.gravity.system.surfaceGravity);
    expect(endEnergy).toBeLessThan(startEnergy - 15);
    expect(craft.aero.stallMargin).toBeGreaterThanOrEqual(0);
    expect(craft.aero.stallMargin).toBeLessThanOrEqual(1);
    expect(Number.isFinite(craft.aero.tailDownwashRad ?? NaN)).toBe(true);
  });

  it('produces real boost and whip-carve thrust on chronos_dart', () => {
    const base = spawnSingle('chronos_dart', 'free_flight', false, vec3(0, 420, 0), vec3(0, 0, -100));
    const boosted = spawnSingle('chronos_dart', 'free_flight', false, vec3(0, 420, 0), vec3(0, 0, -100));
    const aero = createAeroModel('chronos_dart');
    base.craft.controls.throttle = 0.85;
    boosted.craft.controls.throttle = 0.85;
    base.craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.02);
    boosted.craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.02);
    boosted.craft._propulsion = createPropulsionState(0.85);
    boosted.craft._propulsion.boostThrustFraction = 0.36;
    boosted.craft._propulsion.whipBonusThrustFraction = 0.14;

    const fBase = base.sim.flowField.sample(base.craft.pos, 0, 'p', base.sim.terrain, base.sim.gravity, base.sim.climate);
    const wBase = aero.computeWrench(base.craft, base.sim.flowField, fBase, FIXED_DT, 0);
    const wBoost = aero.computeWrench(boosted.craft, boosted.sim.flowField, fBase, FIXED_DT, 0);
    const fwd = bodyAxes(base.craft.quat).forward;
    expect(vDot(wBoost.forceWorld, fwd)).toBeGreaterThan(vDot(wBase.forceWorld, fwd) + 2500);
  });

  it.each(CRAFT_TIER_IDS)('laminarBoundaryPump reduces drag and delays stall on %s', (tier) => {
    const stock = spawnSingle(tier, 'calibration', false, vec3(0, 320, 0), vec3(0, 0, -90));
    const pumped = spawnSingle(tier, 'calibration', true, vec3(0, 320, 0), vec3(0, 0, -90));
    const aero = createAeroModel(tier);
    stock.craft.controls.throttle = 0;
    pumped.craft.controls.throttle = 0;
    stock.craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.05);
    pumped.craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.05);
    const flow = stock.sim.flowField.sample(stock.craft.pos, 0, 'p', stock.sim.terrain, stock.sim.gravity, stock.sim.climate);
    const wStock = aero.computeWrench(stock.craft, stock.sim.flowField, flow, FIXED_DT, 0);
    const wPumped = aero.computeWrench(pumped.craft, pumped.sim.flowField, flow, FIXED_DT, 0);
    expect(wPumped.dragTotal).toBeLessThan(wStock.dragTotal);

    // High-AoA stall delay check (T2 uses blowing-ratio separation delay; T1/T3/T4 delay AoA stall angle)
    const highStock = spawnSingle(tier, 'calibration', false, vec3(0, 320, 0), vec3(0, 0, -55));
    const highPumped = spawnSingle(tier, 'calibration', true, vec3(0, 320, 0), vec3(0, 0, -55));
    highStock.craft.controls.throttle = 0.25;
    highPumped.craft.controls.throttle = 0.25;
    highStock.craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.28);
    highPumped.craft.quat = qFromAxisAngle(vec3(1, 0, 0), 0.28);
    highStock.craft._prevAlpha = 0.28;
    highPumped.craft._prevAlpha = 0.28;
    highStock.craft._gkSeparationX = 0.9;
    highPumped.craft._gkSeparationX = 0.9;
    const hFlow = highStock.sim.flowField.sample(highStock.craft.pos, 0, 'p', highStock.sim.terrain, highStock.sim.gravity, highStock.sim.climate);
    let ws = aero.computeWrench(highStock.craft, highStock.sim.flowField, hFlow, FIXED_DT, 0);
    let wp = aero.computeWrench(highPumped.craft, highPumped.sim.flowField, hFlow, FIXED_DT, 0);
    for (let i = 0; i < 60; i++) {
      ws = aero.computeWrench(highStock.craft, highStock.sim.flowField, hFlow, FIXED_DT, (i + 1) * FIXED_DT);
      wp = aero.computeWrench(highPumped.craft, highPumped.sim.flowField, hFlow, FIXED_DT, (i + 1) * FIXED_DT);
    }
    expect(wp.separationX).toBeGreaterThanOrEqual(ws.separationX);
    expect(wp.effectiveCd).toBeLessThanOrEqual(ws.effectiveCd);
    if (tier === 'velvet_saucer') {
      expect(wp.dragTotal).toBeLessThan(ws.dragTotal);
    } else {
      expect(wp.stallMargin).toBeGreaterThanOrEqual(ws.stallMargin);
    }
  });

  it('applies hydrofoil drag trim and planing lift in blendWaterWrench for chronos_dart', () => {
    const clean = spawnSingle('chronos_dart', 'twin_mirrors', false, vec3(0, 10, 0), vec3(0, -1, -72));
    const foil = spawnSingle('chronos_dart', 'twin_mirrors', false, vec3(0, 10, 0), vec3(0, -1, -72));
    clean.craft.controls.signature = 0;
    foil.craft.controls.signature = 1;
    clean.craft.controls.throttle = 0.6;
    foil.craft.controls.throttle = 0.6;

    const wClean = {
      forceWorld: vec3(0, 0, 0),
      poweredWorld: vec3(0, 0, 0),
      torqueBody: vec3(0, 0, 0),
      alpha: 0.04,
      beta: 0,
      alphaDot: 0,
      effectiveCl: 0.4,
      effectiveCd: 0.04,
      separationX: 1,
      stallMargin: 1,
      buffet: 0,
      liftTotal: 0,
      dragTotal: 0,
      coandaSectors: Array(8).fill(1),
      sculptRingTriggered: false,
      machNumber: 0.2,
      speedOfSound: 340,
      prandtlGlauertFactor: 1,
      tailDownwashRad: 0,
      leftWingSepX: 1,
      rightWingSepX: 1,
      wingBendLeftRad: 0,
      wingBendRightRad: 0,
      wingFlutterLeftRad: 0,
      wingFlutterRightRad: 0,
    };
    const wFoil = structuredClone(wClean);
    blendWaterWrench(clean.craft, wClean, vec3(0, 0, 0), 0.75, -9.8);
    blendWaterWrench(foil.craft, wFoil, vec3(0, 0, 0), 0.75, -9.8);
    // Hydrofoil trim cuts forward hydrodynamic drag and adds upward planing lift
    expect(wFoil.forceWorld.z).toBeLessThan(wClean.forceWorld.z);
    expect(wFoil.forceWorld.y).toBeGreaterThan(wClean.forceWorld.y);
  });

  it('seats vulcan_caldera_vent dry above waterY with a single deduplicated ~24 m/s thermal', () => {
    const { sim } = spawnSingle('chronos_dart', 'vulcan_caldera');
    const vent = sim.landmarks.find((lm) => lm.id === 'vulcan_caldera_vent')!;
    expect(vent).toBeDefined();
    const waterY = sim.terrain.waterHeightAt(vent.pos.x, vent.pos.z);
    const groundY = sim.terrain.heightAt(vent.pos.x, vent.pos.z);
    expect(vent.pos.y).toBeGreaterThan(waterY + 10);
    expect(groundY).toBeGreaterThan(waterY);
    expect(sim.terrain.sample(vent.pos, 10).overWater).toBe(false);

    // Confirm geothermal_vulcan_caldera_vent was NOT double-stacked!
    const nearThermals = sim.flowField.thermals.filter(
      (th) => Math.hypot(th.x - vent.pos.x, th.z - vent.pos.z) <= 90
    );
    expect(nearThermals).toHaveLength(1);
    expect(nearThermals[0].peakUpdraft).toBeCloseTo(24, 1);
    expect(sim.flowField.thermals.some((th) => th.id === 'geothermal_vulcan_caldera_vent')).toBe(false);
  });

  it('builds borealis_fjord at -14 C with tabular icebergs rising above fjord water', () => {
    const { sim } = spawnSingle('chronos_dart', 'borealis_fjord');
    expect(sim.climate.config.seaLevelTempC).toBeCloseTo(-14, 1);
    expect(sim.climate.config.auroraIntensity ?? 0).toBeGreaterThan(0.5);
    const iceArch = sim.landmarks.find((lm) => lm.kind === 'ice_arch');
    expect(iceArch).toBeDefined();
    const waterY = sim.terrain.waterHeightAt(0, -500);
    let maxIcebergHeight = -Infinity;
    for (let x = -220; x <= 220; x += 20) {
      for (let z = -900; z <= -200; z += 20) {
        const h = sim.terrain.heightAt(x, z);
        if (h > waterY + 18 && h < waterY + 50) {
          maxIcebergHeight = Math.max(maxIcebergHeight, h - waterY);
        }
      }
    }
    expect(maxIcebergHeight).toBeGreaterThan(20);
  });

  it('preserves volcanic and polar palettes across all 3 lighting presets', () => {
    const volcanic = getClimatePreset('volcanic_caldera');
    const polar = getClimatePreset('polar_aurora');
    for (const preset of ['high_noon', 'golden_hour', 'alpenglow'] as const) {
      const v = applyLightingPresetToClimate(volcanic, preset);
      const p = applyLightingPresetToClimate(polar, preset);
      expect(v.id).toBe('volcanic_caldera');
      expect(p.id).toBe('polar_aurora');
      expect(v.seaLevelTempC).toBeCloseTo(52, 0);
      expect(p.seaLevelTempC).toBeCloseTo(-14, 0);
      expect(v.emberIntensity ?? 0).toBeGreaterThan(0.5);
      expect(p.auroraIntensity ?? 0).toBeGreaterThan(0.5);
      expect(v.skyHorizonHex).not.toBe('#ffffff');
      expect(p.skyZenithHex).not.toBe('#ffffff');
    }
  });

  it('enforces REGION_RADIUS = 6400 across 8 worlds with clear outer POIs and valid hotspot specs for all 4 craft', () => {
    expect(REGION_RADIUS).toBe(6400);
    expect(ENCOUNTERS).toHaveLength(8);
    for (const enc of ENCOUNTERS) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        ...enc,
        encounterId: enc.id,
        expedition: true,
        spawns: [
          {
            id: 'p',
            name: 'Pilot',
            isPlayer: true,
            tier: enc.recommendedTier,
            upgrades: BASE_UPGRADES,
            pos: enc.playerSpawnPos,
            vel: enc.playerSpawnVel,
            autoTrim: true,
          },
        ],
      });
      expect(sim.landmarks.length).toBeGreaterThanOrEqual(6);
      for (const lm of sim.landmarks) {
        expect(Math.hypot(lm.pos.x, lm.pos.z)).toBeLessThan(REGION_RADIUS - 100);
      }
    }
    for (const tier of CRAFT_TIER_IDS) {
      const specs = getHotspotSpecsForTier(tier);
      expect(specs.length).toBeGreaterThanOrEqual(10);
      expect(specs.some((s) => s.id === 'crt')).toBe(true);
      expect(specs.some((s) => s.id === 'flap')).toBe(true);
      expect(CRAFT_SPECS[tier].hudTag.length).toBeGreaterThan(0);
    }
  });

  it('triggers IGNIS-01 chronos_dart signature AI during high-speed dives or separation', () => {
    const { sim, craft: player } = spawnSingle('sol_drifter', 'vulcan_caldera');
    const ignis = spawnSingle('chronos_dart', 'vulcan_caldera', false, vec3(0, 420, -250), vec3(0, -12, -98)).craft;
    ignis.aero.airspeed = 98;
    ignis.aero.separationX = 0.92;
    ignis.aero.gLoad = 1.6;
    const diveKeys = computeAiVirtualKeys({
      enemy: ignis,
      enemyIndex: 0,
      player,
      policy: null,
      shearAltitude: 250,
      beatPhase: 0,
      isDownbeatWindow: false,
      simTime: 1,
      honorScore: 60,
      terrain: sim.terrain,
      gravity: sim.gravity,
    });
    expect(diveKeys.signature).toBe(true);

    ignis.vel = vec3(0, 0, -55);
    ignis.aero.airspeed = 55;
    ignis.aero.separationX = 0.95;
    ignis.aero.gLoad = 1.1;
    const calmKeys = computeAiVirtualKeys({
      enemy: ignis,
      enemyIndex: 0,
      player,
      policy: null,
      shearAltitude: 250,
      beatPhase: 0,
      isDownbeatWindow: false,
      simTime: 1,
      honorScore: 60,
      terrain: sim.terrain,
      gravity: sim.gravity,
    });
    expect(calmKeys.signature).toBe(false);
  });

  it('migrates v1 dossiers cleanly, tracks peaks monotonically, and clamps corrupted upper bounds', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });

    // Legacy v1 payload missing new fields
    store.set('laminar79_player_dossier_v1', JSON.stringify({ xp: 450, credits: 900, selectedTier: 'sol_drifter' }));
    const migrated = loadDossier();
    expect(migrated.xp).toBe(450);
    expect(migrated.credits).toBe(900);
    expect(migrated.upgrades.laminarBoundaryPump).toBe(false);
    expect(migrated.maxMachReached).toBe(0);
    expect(migrated.maxGLoaded).toBe(1);
    expect(migrated.bestFlowChain).toBe(0);

    // Out-of-range corrupted peaks are rejected back to safe defaults
    store.set(
      'laminar79_player_dossier_v1',
      JSON.stringify({ maxMachReached: 99, maxGLoaded: 500, bestFlowChain: 42 })
    );
    const clamped = loadDossier();
    expect(clamped.maxMachReached).toBe(0);
    expect(clamped.maxGLoaded).toBe(1);
    expect(clamped.bestFlowChain).toBe(0);

    // Continuous peak tracking only updates when strictly higher
    const { craft } = spawnSingle('chronos_dart');
    const dossier = createDefaultDossier();
    craft.aero.machNumber = 0.88;
    craft.aero.gLoad = 8.4;
    craft.aero.flowChainRank = 4;
    expect(updateDossierPeaks(dossier, craft)).toBe(true);
    expect(dossier.maxMachReached).toBeCloseTo(0.88, 3);
    expect(dossier.maxGLoaded).toBeCloseTo(8.4, 3);
    expect(dossier.bestFlowChain).toBe(4);
    craft.aero.machNumber = 0.5;
    craft.aero.gLoad = 2.0;
    craft.aero.flowChainRank = 1;
    expect(updateDossierPeaks(dossier, craft)).toBe(false);
    expect(dossier.maxMachReached).toBeCloseTo(0.88, 3);
    expect(dossier.maxGLoaded).toBeCloseTo(8.4, 3);
    expect(dossier.bestFlowChain).toBe(4);
  });

  it('gives every landmark across all 8 worlds a non-empty name and poiTag plus finite outer continental relief', () => {
    expect(REGION_RADIUS).toBe(6400);
    for (const enc of ENCOUNTERS) {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        ...enc,
        encounterId: enc.id,
        expedition: true,
        spawns: [
          {
            id: 'p',
            name: 'Pilot',
            isPlayer: true,
            tier: enc.recommendedTier,
            upgrades: BASE_UPGRADES,
            pos: enc.playerSpawnPos,
            vel: enc.playerSpawnVel,
            autoTrim: true,
          },
        ],
      });
      expect(sim.landmarks.length).toBeGreaterThanOrEqual(8);
      for (const lm of sim.landmarks) {
        expect(typeof lm.name).toBe('string');
        expect((lm.name ?? '').trim().length).toBeGreaterThan(0);
        expect(typeof lm.poiTag).toBe('string');
        expect((lm.poiTag ?? '').trim().length).toBeGreaterThan(0);
        expect(Math.hypot(lm.pos.x, lm.pos.z)).toBeLessThan(REGION_RADIUS);
      }
      // Verify outer continental terrain (1450..6400 m) remains finite in all 4 cardinal quadrants
      for (const [sx, sz] of [
        [2400, 0],
        [-2400, 0],
        [0, 3200],
        [0, -3200],
        [4200, -4200],
      ]) {
        const h = sim.terrain.heightAt(sx, sz);
        expect(Number.isFinite(h)).toBe(true);
      }
    }
  });

  it('caches engraved cockpit placard textures cleanly and preserves hotspot specs for all 4 craft', () => {
    const drawTextCalls: string[] = [];
    const noop = () => {};
    const mockCtx = {
      createLinearGradient: () => ({ addColorStop: noop }),
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      closePath: noop,
      fill: noop,
      stroke: noop,
      measureText: (text: string) => ({ width: text.length * 8 }),
      fillText: (text: string) => {
        drawTextCalls.push(text);
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => mockCtx,
      }),
    });

    const tierPlacards: Record<CraftTierId, EngravedPlacardSpec> = {
      sol_drifter: { title: 'IAS / VMO', subtext: 'SOL-01' },
      velvet_saucer: { title: 'COANDA HALO', subtext: 'VLV-02' },
      stardust: { title: 'MHD FLUX ARC', subtext: 'STR-03' },
      chronos_dart: { title: 'CHRONOS-X', subtext: 'WVR-04 · 1979' },
    };

    for (const tier of CRAFT_TIER_IDS) {
      const spec = tierPlacards[tier];
      const texA = createEngravedPlacardTexture(spec);
      const texB = createEngravedPlacardTexture(spec);
      expect(texA).toBe(texB);
      expect(drawTextCalls).toContain(spec.title);

      const specs = getHotspotSpecsForTier(tier);
      expect(specs.length).toBeGreaterThanOrEqual(10);
      expect(specs.some((s) => s.id === 'crt')).toBe(true);
      expect(specs.some((s) => s.id === 'throttle')).toBe(true);
      expect(specs.some((s) => s.id === 'trim')).toBe(true);
      expect(specs.some((s) => s.id === 'flap')).toBe(true);
      if (tier === 'sol_drifter' || tier === 'chronos_dart') {
        expect(specs.some((s) => s.id === 'ias')).toBe(true);
        expect(specs.some((s) => s.id === 'alt')).toBe(true);
      }
    }
  });
});
