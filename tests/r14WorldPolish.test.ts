import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import {
  buildWorldInteractionsVisual,
  WORLD_INTERACTIONS_MAX_DRAWABLES,
} from '../src/render/worldInteractionsVisual';
import {
  checkSecretDiscoveryClaim,
  createEmptyClaimResult,
  getSecretsForWorld,
  toAntiSpoilerSecretCard,
} from '../src/sim/discoveryAtlas';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { qFromAxisAngle } from '../src/sim/math';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';
import {
  buildWorldInteractables,
  type WorldInteractable,
  type WorldInteractableRegistry,
} from '../src/sim/worldInteractions';

function createSimForWorld(worldId: string, expedition = true): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === worldId);
  if (!enc) throw new Error(`Encounter not found: ${worldId}`);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    encounterId: enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    expedition,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    spawns: [
      {
        id: 'player',
        name: 'PLAYER',
        isPlayer: true,
        tier: 'chronos_dart',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: 0, y: 120, z: 0 },
        vel: { x: 0, y: 0, z: -28 },
        autoTrim: true,
      },
    ],
  });
  return sim;
}

function makeRegistry(worldId: WorldInteractableRegistry['worldId'], items: WorldInteractable[]): WorldInteractableRegistry {
  return {
    worldId,
    items,
    thinIcePatches: items.filter((it) => it.kind === 'thin_ice_patch'),
    grappleAnchors: items.filter((it) => it.grappleable),
  };
}

describe('Wave 14A world polish regressions', () => {
  const mainSource = readFileSync(resolve('src/main.ts'), 'utf8');
  const engineSource = readFileSync(resolve('src/sim/engine.ts'), 'utf8');
  const synthSource = readFileSync(resolve('src/audio/discoSynth.ts'), 'utf8');

  it('1. wires handleCraftRecall -> reclampParkedCraftLateral, uses getParkourPhysicsPieces(), and removes dead fallback loop', () => {
    const sim = createSimForWorld('calibration', true);
    const pieces = sim.getParkourPhysicsPieces();
    expect(Array.isArray(pieces)).toBe(true);
    expect(pieces.length).toBeGreaterThanOrEqual(sim.getParkourCourse()?.pieces.length ?? 0);

    // reclampParkedCraftLateral prefers getParkourPhysicsPieces() so secret-approach decks clamp craft overhang
    expect(mainSource).toMatch(
      /const pieces =\s*typeof this\.sim\.getParkourPhysicsPieces === 'function'\s*\?\s*this\.sim\.getParkourPhysicsPieces\(\)\s*:\s*this\.sim\.getParkourCourse\(\)\?\.pieces;/
    );

    // handleCraftRecall reclamps scratch pos, re-samples stageY/onWater, and copies clamped x/y/z into orchestrator state before parkPlayerCraftAt
    expect(mainSource).toMatch(
      /this\.reclampParkedCraftLateral\(this\.parkedCraftPosScratch, ofs\.pos\.y, 2\.5, craftYaw\);\s*const reclampedSurf = this\.sampleCraftParkingSurface\(\s*this\.parkedCraftPosScratch\.x,\s*ofs\.pos\.y,\s*this\.parkedCraftPosScratch\.z,\s*s\s*\);\s*stageY = reclampedSurf\.y;\s*stageOnWater = reclampedSurf\.onWater;\s*this\.parkedCraftPosScratch\.y = stageY;\s*this\.orchestrator\.state\.parkedCraftPos\.x = this\.parkedCraftPosScratch\.x;\s*this\.orchestrator\.state\.parkedCraftPos\.y = this\.parkedCraftPosScratch\.y;\s*this\.orchestrator\.state\.parkedCraftPos\.z = this\.parkedCraftPosScratch\.z;[\s\S]{0,200}this\.sim\.parkPlayerCraftAt\(this\.parkedCraftPosScratch, craftYaw, stageOnWater\);/
    );

    // Duplicate fallback loop inside sampleParkourDeckSupport is removed
    const deckSupportStart = mainSource.indexOf('private sampleParkourDeckSupport(');
    const deckSupportEnd = mainSource.indexOf('private sampleCraftParkingSurface(');
    expect(deckSupportStart).toBeGreaterThan(0);
    expect(deckSupportEnd).toBeGreaterThan(deckSupportStart);
    const deckSupportBody = mainSource.slice(deckSupportStart, deckSupportEnd);
    expect(deckSupportBody).not.toContain('getParkourCourse');
    expect(deckSupportBody).toMatch(/return null;\s*\}/);
  });

  it('2. reuses module-level UNIT_Y in hotBoardAircraft without allocating an axis object', () => {
    expect(engineSource).toMatch(/const UNIT_Y: Vec3 = \{ x: 0, y: 1, z: 0 \};/);
    expect(engineSource).toMatch(/const q = qFromAxisAngle\(UNIT_Y, srcYaw\);/);

    const sim = createSimForWorld('calibration', true);
    const yaw = 1.15;
    sim.deploySpeeder('hoverboard', { x: 20, y: 120, z: -30 }, 0);
    sim.hotBoardAircraft({ pos: { x: 20, y: 140, z: -30 }, vel: { x: 0, y: 0, z: -20 }, yaw });
    const expected = qFromAxisAngle({ x: 0, y: 1, z: 0 }, yaw);
    const q = sim.getPlayer()!.quat;
    expect(q.x).toBeCloseTo(expected.x, 6);
    expect(q.y).toBeCloseTo(expected.y, 6);
    expect(q.z).toBeCloseTo(expected.z, 6);
    expect(q.w).toBeCloseTo(expected.w, 6);
  });

  it('3. allows pelagia_western_seamount_shrine to be claimed by both hoverboard and windsurf while preserving claimMode', () => {
    const shrine = getSecretsForWorld('twin_mirrors').find(
      (s) => s.id === 'pelagia_western_seamount_shrine'
    )!;
    expect(shrine).toBeDefined();
    expect(shrine.claimMode).toBe('hoverboard');
    expect(shrine.altClaimModes).toEqual(['windsurf']);

    // Anti-spoiler card preserves altClaimModes without leaking name/pos when redacted
    const redacted = toAntiSpoilerSecretCard(shrine);
    expect(redacted.claimMode).toBe('hoverboard');
    expect(redacted.altClaimModes).toEqual(['windsurf']);
    expect('name' in redacted).toBe(false);
    expect('pos' in redacted).toBe(false);

    const revealed = toAntiSpoilerSecretCard(shrine, new Set([shrine.id]));
    expect(revealed.altClaimModes).toEqual(['windsurf']);

    // Direct claim evaluator accepts hoverboard and windsurf, rejects on_foot with wrongModeHint='hoverboard / windsurf'
    const out = createEmptyClaimResult();
    checkSecretDiscoveryClaim(
      { worldId: 'twin_mirrors', pos: shrine.pos, activeMode: 'hoverboard', includeOuterFrontier: true },
      out
    );
    expect(out.claimed).toBe(true);
    expect(out.secretId).toBe(shrine.id);

    checkSecretDiscoveryClaim(
      { worldId: 'twin_mirrors', pos: shrine.pos, activeMode: 'windsurf', includeOuterFrontier: true },
      out
    );
    expect(out.claimed).toBe(true);
    expect(out.secretId).toBe(shrine.id);
    expect(out.wrongModeHint).toBeNull();

    checkSecretDiscoveryClaim(
      { worldId: 'twin_mirrors', pos: shrine.pos, activeMode: 'on_foot', includeOuterFrontier: true },
      out
    );
    expect(out.claimed).toBe(false);
    expect(out.wrongModeHint).toBe('hoverboard / windsurf');

    // Engine windsurf step actually records the discovery in expedition mode
    const sim = createSimForWorld('twin_mirrors', true);
    sim.deploySpeeder('windsurf', { ...shrine.pos }, 0);
    sim.getWindsurfState().pos = { ...shrine.pos };
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sim.getDiscoveredSecrets().has(shrine.id)).toBe(true);
    expect(sim.getWrongModeHint()).toBeNull();

    // Sortie mode still excludes requiresCrownPad outer-frontier shrine
    const sortie = createSimForWorld('twin_mirrors', false);
    sortie.deploySpeeder('windsurf', { ...shrine.pos }, 0);
    sortie.getWindsurfState().pos = { ...shrine.pos };
    sortie.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    expect(sortie.getDiscoveredSecrets().has(shrine.id)).toBe(false);
    expect(sortie.getWrongModeHint()).toBeNull();
  });

  it('4a. fixes inverted AO on submerged recorder_buoy surface marker float and ensures aoTop > aoBottom on all marker parts', () => {
    const buoy: WorldInteractable = {
      id: 'test_buoy',
      worldId: 'twin_mirrors',
      kind: 'recorder_buoy',
      category: 'interact',
      label: 'Test Buoy',
      actionVerb: 'SCAN',
      pos: { x: 0, y: 0, z: 0 },
      anchorPos: { x: 0, y: 1.8, z: 0 },
      groundHeight: 0,
      interactRadius: 10,
      grappleable: false,
      grappleRangeM: 0,
      requiredDurationSec: 2,
      colorHex: 0x38bdf8,
      submerged: true,
      waterHeight: 12,
      active: true,
      completed: false,
      progress: 0,
      fractureState: 'intact',
      fractureLoad: 0,
      stressTimer: 0,
      cooldownSec: 0,
      metaValue: 1,
      requiresTool: 'none',
    };

    const handle = buildWorldInteractionsVisual(makeRegistry('twin_mirrors', [buoy]));
    const solidMesh = handle.group.getObjectByName('world_interactables_solid') as THREE.Mesh;
    expect(solidMesh).toBeInstanceOf(THREE.Mesh);

    const pos = solidMesh.geometry.getAttribute('position');
    const ao = solidMesh.geometry.getAttribute('aAO');
    expect(ao).toBeDefined();

    // Check every surface marker part band (tether, float, mast, cap) has strictly higher AO at top than bottom
    const bands = [
      { name: 'tether', yMin: 1.18, yMax: 12.02, expectedMin: 0.52, expectedMax: 0.85 },
      { name: 'float', yMin: 11.7, yMax: 12.5, expectedMin: 0.58, expectedMax: 0.96 },
      { name: 'mast', yMin: 12.26, yMax: 13.84, expectedMin: 0.62, expectedMax: 0.94 },
      { name: 'cap', yMin: 13.5, yMax: 13.74, expectedMin: 0.68, expectedMax: 0.98 },
    ];
    for (const band of bands) {
      let lowY = Infinity;
      let highY = -Infinity;
      let aoAtLowSum = 0;
      let aoAtLowCount = 0;
      let aoAtHighSum = 0;
      let aoAtHighCount = 0;
      for (let i = 0; i < pos.count; i++) {
        const py = pos.getY(i);
        if (py < band.yMin || py > band.yMax) continue;
        // Narrow to float/cap/mast/tether by radius so overlapping parts stay cleanly separated
        const r = Math.hypot(pos.getX(i), pos.getZ(i));
        if (band.name === 'tether' && Math.abs(r - 0.045) > 0.01) continue;
        if (band.name === 'float' && r < 0.5) continue;
        if (band.name === 'mast' && (r < 0.06 || r > 0.11)) continue;
        if (band.name === 'cap' && Math.abs(r - 0.36) > 0.02) continue;
        if (py < lowY) lowY = py;
        if (py > highY) highY = py;
      }
      for (let i = 0; i < pos.count; i++) {
        const py = pos.getY(i);
        if (py < band.yMin || py > band.yMax) continue;
        const r = Math.hypot(pos.getX(i), pos.getZ(i));
        if (band.name === 'tether' && Math.abs(r - 0.045) > 0.01) continue;
        if (band.name === 'float' && r < 0.5) continue;
        if (band.name === 'mast' && (r < 0.06 || r > 0.11)) continue;
        if (band.name === 'cap' && Math.abs(r - 0.36) > 0.02) continue;
        if (Math.abs(py - lowY) < 0.02) {
          aoAtLowSum += ao.getX(i);
          aoAtLowCount++;
        } else if (Math.abs(py - highY) < 0.02) {
          aoAtHighSum += ao.getX(i);
          aoAtHighCount++;
        }
      }
      expect(aoAtLowCount, band.name).toBeGreaterThan(0);
      expect(aoAtHighCount, band.name).toBeGreaterThan(0);
      const avgLow = aoAtLowSum / aoAtLowCount;
      const avgHigh = aoAtHighSum / aoAtHighCount;
      expect(avgHigh, `${band.name} aoTop > aoBottom`).toBeGreaterThan(avgLow);
      expect(avgLow, `${band.name} aoBottom`).toBeCloseTo(band.expectedMin, 2);
      expect(avgHigh, `${band.name} aoTop`).toBeCloseTo(band.expectedMax, 2);
    }

    handle.dispose();
  });

  it('4b. stops solar_relay mast below tilted panel with yoke collar cap and offsets strobe sphere to rear panel edge', () => {
    const relay: WorldInteractable = {
      id: 'test_relay',
      worldId: 'grand_harmonic',
      kind: 'solar_relay',
      category: 'interact',
      label: 'Test Relay',
      actionVerb: 'EXCAVATE',
      pos: { x: 0, y: 10, z: 0 },
      anchorPos: { x: 0, y: 12.2, z: 0 }, // anchorRelY = 2.2 => mastH = 1.78, panelY = 11.85
      groundHeight: 10,
      interactRadius: 5.5,
      grappleable: true,
      grappleRangeM: 38,
      requiredDurationSec: 3,
      colorHex: 0xf4a261,
      submerged: false,
      waterHeight: -999,
      active: true,
      completed: false,
      progress: 0,
      fractureState: 'intact',
      fractureLoad: 0,
      stressTimer: 0,
      cooldownSec: 0,
      metaValue: 1,
      requiresTool: 'none',
    };

    const handle = buildWorldInteractionsVisual(makeRegistry('grand_harmonic', [relay]));
    const solidMesh = handle.group.getObjectByName('world_interactables_solid') as THREE.Mesh;
    const emissiveMesh = handle.group.children.find(
      (c) => c instanceof THREE.Mesh && c.material instanceof THREE.ShaderMaterial && c.geometry.getAttribute('position').count > 0 && c.name === 'world_interactables_emissive'
    ) as THREE.Mesh | undefined;
    const solidPos = solidMesh.geometry.getAttribute('position');

    // Mast & collar vertices (radial radius <= 0.25 and above pedestal top y=10.45) must stop at y <= 11.78 (below tilted panel bottom)
    let mastMaxY = -Infinity;
    let sawCollarRim = false;
    for (let i = 0; i < solidPos.count; i++) {
      const px = solidPos.getX(i);
      const py = solidPos.getY(i);
      const pz = solidPos.getZ(i);
      const r = Math.hypot(px, pz);
      if (r <= 0.25 && py > 10.6) {
        if (py > mastMaxY) mastMaxY = py;
        if (Math.abs(r - 0.24) < 0.01 && Math.abs(py - 11.78) < 0.02) {
          sawCollarRim = true;
        }
      }
    }
    expect(mastMaxY).toBeCloseTo(11.78, 3);
    expect(mastMaxY).toBeLessThan(11.85 - 0.05);
    expect(sawCollarRim).toBe(true);

    // Strobe sphere vertices in emissive mesh are offset away from the mast axis (x=0, z=0) to the rear edge
    const eMesh =
      emissiveMesh ??
      (handle.group.children.find(
        (c) => c instanceof THREE.Mesh && c !== solidMesh && (c.material as THREE.ShaderMaterial).vertexShader?.includes('aCueState')
      ) as THREE.Mesh);
    expect(eMesh).toBeDefined();
    const ePos = eMesh.geometry.getAttribute('position');
    let maxStrobeY = -Infinity;
    let strobeSumX = 0;
    let strobeSumZ = 0;
    let strobeCount = 0;
    for (let i = 0; i < ePos.count; i++) {
      const py = ePos.getY(i);
      if (py > 12.1) {
        strobeSumX += ePos.getX(i);
        strobeSumZ += ePos.getZ(i);
        strobeCount++;
        if (py > maxStrobeY) maxStrobeY = py;
      }
    }
    expect(strobeCount).toBeGreaterThan(0);
    const strobeCenterR = Math.hypot(strobeSumX / strobeCount, strobeSumZ / strobeCount);
    expect(strobeCenterR).toBeGreaterThan(0.4);
    expect(maxStrobeY).toBeGreaterThan(12.2);

    handle.dispose();
  });

  it('4c. perturbs thin_ice_patch disc and skirt rims with matching 3-harmonic modulation and zero extra drawables', () => {
    const reg = buildWorldInteractables(
      'borealis_fjord',
      () => -8,
      () => 0
    );
    const patch = reg.thinIcePatches[0];
    expect(patch).toBeDefined();

    const handle = buildWorldInteractionsVisual(makeRegistry('borealis_fjord', [patch]));
    expect(handle.group.children.length).toBeLessThanOrEqual(WORLD_INTERACTIONS_MAX_DRAWABLES);
    const iceMesh = handle.group.getObjectByName('world_interactables_thin_ice') as THREE.Mesh;
    expect(iceMesh).toBeInstanceOf(THREE.Mesh);

    const pos = iceMesh.geometry.getAttribute('position');
    const uv = iceMesh.geometry.getAttribute('uv');
    const cx = patch.pos.x;
    const cz = patch.pos.z;
    const topY = patch.pos.y + 0.14;
    const radius = Math.max(4.0, patch.interactRadius * 0.95);

    const discPerim: Array<{ theta: number; r: number }> = [];
    const skirtTop: Array<{ theta: number; r: number; rNorm: number }> = [];
    const skirtBot: Array<{ theta: number; r: number; rNorm: number }> = [];
    let sawCenter = false;

    for (let i = 0; i < pos.count; i++) {
      const dx = pos.getX(i) - cx;
      const dy = pos.getY(i);
      const dz = pos.getZ(i) - cz;
      const r = Math.hypot(dx, dz);
      const rNorm = Math.hypot(uv.getX(i) - 0.5, uv.getY(i) - 0.5) * 2;
      if (Math.abs(dy - topY) < 0.01) {
        if (r < 1e-3) {
          sawCenter = true;
        } else if (Math.abs(rNorm - 0.82) < 0.02) {
          skirtTop.push({ theta: Math.atan2(dz, dx), r, rNorm });
        } else {
          discPerim.push({ theta: Math.atan2(dz, dx), r });
        }
      } else {
        skirtBot.push({ theta: Math.atan2(dz, dx), r, rNorm });
      }
    }

    expect(sawCenter).toBe(true);
    expect(discPerim.length).toBeGreaterThanOrEqual(28);
    expect(skirtTop.length).toBeGreaterThanOrEqual(28);
    expect(skirtBot.length).toBeGreaterThanOrEqual(28);

    const radii = discPerim.map((p) => p.r);
    const minR = Math.min(...radii);
    const maxR = Math.max(...radii);
    expect(maxR - minR).toBeGreaterThan(radius * 0.12);

    // Every skirt top rim vertex matches the top disc perimeter radius at the same angle
    for (const st of skirtTop) {
      expect(st.rNorm).toBeCloseTo(0.82, 2);
      const nearest = discPerim.reduce((best, p) =>
        Math.abs(p.theta - st.theta) < Math.abs(best.theta - st.theta) ? p : best
      );
      expect(st.r).toBeCloseTo(nearest.r, 2);
    }

    // Skirt bottom rim flares proportionally (0.96 / 0.90) and keeps rNorm=0.82
    for (const sb of skirtBot) {
      expect(sb.rNorm).toBeCloseTo(0.82, 2);
      const nearestTop = skirtTop.reduce((best, p) =>
        Math.abs(p.theta - sb.theta) < Math.abs(best.theta - sb.theta) ? p : best
      );
      expect(sb.r / nearestTop.r).toBeCloseTo(0.96 / 0.9, 2);
    }

    handle.dispose();
  });

  it('5. allows Vulcan cinder crackles in exterior/on-foot mode and routes them to worldAmbienceBus', () => {
    expect(synthSource).not.toMatch(/!exteriorMode\s*&&\s*safeVolcanic\s*>\s*0\.18/);
    expect(synthSource).toMatch(/if\s*\(safeVolcanic\s*>\s*0\.18\s*&&\s*now\s*-\s*this\.lastCinderCrackleTime\s*>=\s*0\.22\)/);
    expect(synthSource).toMatch(
      /private triggerVolcanicCinderCrackle\([\s\S]*?const dest = this\.worldAmbienceBus \?\? this\.cabinBus \?\? this\.masterGain;/
    );

    const synth = new DiscoSynthAudio();
    const worldAmbienceBus = { tag: 'worldAmbienceBus' };
    const cabinBus = { tag: 'cabinBus' };
    const masterGain = { tag: 'masterGain' };
    const connectedDests: unknown[] = [];
    const startedTimes: number[] = [];
    const makeParam = () => ({
      value: 0,
      setTargetAtTime: () => {},
      setValueAtTime: () => {},
      linearRampToValueAtTime: () => {},
      exponentialRampToValueAtTime: () => {},
    });
    const makeNode = (kind: string) => ({
      kind,
      type: '',
      buffer: null as unknown,
      frequency: makeParam(),
      Q: { value: 0 },
      gain: makeParam(),
      pan: { value: 0 },
      onended: null as (() => void) | null,
      connect(dest: unknown) {
        connectedDests.push(dest);
        return dest;
      },
      disconnect() {},
      start(t: number) {
        startedTimes.push(t);
      },
    });
    const internal = synth as unknown as {
      initialized: boolean;
      ctx: {
        state: string;
        currentTime: number;
        createBufferSource: () => unknown;
        createBiquadFilter: () => unknown;
        createGain: () => unknown;
        createStereoPanner: () => unknown;
      } | null;
      worldAmbienceBus: unknown;
      cabinBus: unknown;
      masterGain: unknown;
      dropletNoiseBuf: unknown;
      volcanicGain: { gain: { value: number; setTargetAtTime: () => void } };
      volcanicSubFilter: { frequency: { value: number; setTargetAtTime: () => void } };
      volcanicMidFilter: { frequency: { value: number; setTargetAtTime: () => void } };
      muted: boolean;
      paused: boolean;
      lastCinderCrackleTime: number;
    };
    const stubParam = () => ({ value: 0, setTargetAtTime: () => {} });
    internal.initialized = true;
    internal.ctx = {
      state: 'running',
      currentTime: 10,
      createBufferSource: () => makeNode('src'),
      createBiquadFilter: () => makeNode('bp'),
      createGain: () => makeNode('gain'),
      createStereoPanner: () => makeNode('panner'),
    };
    internal.worldAmbienceBus = worldAmbienceBus;
    internal.cabinBus = cabinBus;
    internal.masterGain = masterGain;
    internal.dropletNoiseBuf = { length: 1024 };
    internal.volcanicGain = { gain: stubParam() };
    internal.volcanicSubFilter = { frequency: stubParam() };
    internal.volcanicMidFilter = { frequency: stubParam() };
    internal.muted = false;
    internal.paused = false;
    internal.lastCinderCrackleTime = -10;
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0);

    try {
      synth.updateWorldAmbience(
        {
          simTime: 10,
          playerAirspeed: 4,
          playerAgl: 2,
          worldVolcanicFactor: 0.7,
        } as Parameters<DiscoSynthAudio['updateWorldAmbience']>[0],
        {
          worldVolcanicFactor: 0.7,
        } as Parameters<DiscoSynthAudio['updateWorldAmbience']>[1]
      );
      expect(startedTimes).toHaveLength(1);
      expect(startedTimes[0]).toBe(10);
      expect(connectedDests).toContain(worldAmbienceBus);
      expect(connectedDests).not.toContain(cabinBus);
      expect(connectedDests).not.toContain(masterGain);
    } finally {
      randSpy.mockRestore();
      synth.dispose();
    }
  });
});
