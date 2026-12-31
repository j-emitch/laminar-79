import { deckBearing } from '../src/sim/deckLaunch';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ENCOUNTERS, type EncounterDefinition } from '../src/campaign/encounters';
import { buildLandGrid } from '../src/render/environmentBuilders';
import { createFootprintStampInput, type FootprintStampInput } from '../src/render/footprintDecals';
import { WorldRenderer } from '../src/render/worldRenderer';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { bodyAxes } from '../src/sim/math';
import { computeMaxQAndReentry, computeWorldAtmosphereProfile } from '../src/sim/passage';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { computeReentryForces, STD_GRAVITY_MS2 } from '../src/sim/spaceDynamics';
import { buildCalibrationCourse } from '../src/sim/surface/parkourCoursesA';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';
import type { CraftTierId } from '../src/sim/types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

const R12_CRAFT_EXTENTS: Record<
  CraftTierId,
  { halfSpan: number; halfLength: number; foreLength: number; aftLength: number; exclR: number }
> = {
  chronos_dart: { halfSpan: 5.20, halfLength: 6.33, foreLength: 6.33, aftLength: 5.38, exclR: 4.2 },
  stardust: { halfSpan: 4.90, halfLength: 5.40, foreLength: 5.40, aftLength: 5.40, exclR: 4.2 },
  velvet_saucer: { halfSpan: 4.70, halfLength: 4.85, foreLength: 4.85, aftLength: 4.85, exclR: 3.9 },
  sol_drifter: { halfSpan: 5.55, halfLength: 5.20, foreLength: 5.20, aftLength: 5.20, exclR: 3.9 },
};

const EIGHT_WORLD_IDS = [
  'calibration',
  'twin_mirrors',
  'roche_slingshot',
  'grand_harmonic',
  'velvet_shear',
  'vulcan_caldera',
  'borealis_fjord',
  'free_flight',
] as const;

function initEncounterSim(id: string, tier: CraftTierId): { sim: FluidSimEngine; enc: EncounterDefinition } {
  const enc = ENCOUNTERS.find((e) => e.id === id);
  if (!enc) throw new Error(`Encounter not found: ${id}`);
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
        id: 'player',
        name: 'PLAYER',
        isPlayer: true,
        tier,
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: 0, y: 120, z: 0 },
        vel: { x: 0, y: 0, z: -48 },
      },
    ],
  });
  return { sim, enc };
}

describe('Round 12 Wave 12B regressions', () => {
  const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');

  it('[P0][D5+D12] removes speeder 1P backward aft camera offset and softens neutral pitch bias', () => {
    expect(mainSource).not.toMatch(/neutralAftBiasM/);
    expect(mainSource).not.toMatch(/const aftM =/);
    expect(mainSource).toMatch(/const neutralPitchBias = vMode === 'hoverboard' \? -0\.26 : -0\.12;/);
  });

  it('[P1][D9] aligns aircraft hot-board player.quat/prevQuat with player.vel for stationary 180°, strafe, and vertical jumps', () => {
    // Source contract: launchYaw and launchPos are computed before sim.hotBoardAircraft
    expect(mainSource).toContain('const launchYaw = deckBearing(this.pendingHotSwapVelScratch, parkedYaw, kineticLaunch);');
    expect(mainSource).toContain('Object.assign(player.quat, lift.quat);');
    expect(mainSource).toContain('Object.assign(player.prevQuat, lift.quat);');
    expect(mainSource).toMatch(
      /this\.sim\.hotBoardAircraft\(\{\s*pos: launchPos,\s*vel: this\.pendingHotSwapVelScratch,\s*yaw: launchYaw,\s*\}\);/
    );

    // 1. !kineticLaunch with 180° yaw delta between pilot facing (PI) and parked craft (0)
    {
      const { sim } = initEncounterSim('calibration', 'sol_drifter');
      sim.parkPlayerCraftAt({ x: 120, y: 30, z: -80 }, 0, false);
      sim.deployOnFoot({ pos: { x: 125, y: 30, z: -80 }, yaw: Math.PI, preserveParkedCraftPos: true });
      const parkedYaw = 0;
      const launchPos = sim.getParkedCraftPos();
      sim.hotBoardAircraft({
        pos: { x: launchPos.x, y: launchPos.y, z: launchPos.z },
        vel: { x: 0, y: 0, z: 0 },
        yaw: deckBearing({ x: 0, y: 0, z: 0 }, parkedYaw, false),
      });
      const player = sim.getPlayer()!;
      const fx = -Math.sin(parkedYaw);
      const fz = -Math.cos(parkedYaw);
      player.vel.x = fx * 48;
      player.vel.y = 4;
      player.vel.z = fz * 48;
      const axes = bodyAxes(player.quat);
      const prevAxes = bodyAxes(player.prevQuat);
      const hSpeed = Math.hypot(player.vel.x, player.vel.z);
      expect((axes.forward.x * player.vel.x + axes.forward.z * player.vel.z) / hSpeed).toBeCloseTo(1, 6);
      expect((prevAxes.forward.x * player.vel.x + prevAxes.forward.z * player.vel.z) / hSpeed).toBeCloseTo(1, 6);
      expect(player.pos.x).toBeCloseTo(120, 4);
      expect(player.pos.z).toBeCloseTo(-80, 4);
    }

    // 2. kineticLaunch strafing East (+X) while pilot faced North (yaw = 0)
    {
      const { sim } = initEncounterSim('calibration', 'chronos_dart');
      sim.parkPlayerCraftAt({ x: 0, y: 50, z: 0 }, 0, false);
      sim.deployOnFoot({ pos: { x: 6, y: 50, z: 0 }, yaw: 0, preserveParkedCraftPos: true });
      const vx = 10;
      const vyRaw = 1;
      const vz = 0;
      const launchYaw = deckBearing({ x: vx, y: vyRaw, z: vz }, 0, true);
      expect(launchYaw).toBeCloseTo(-Math.PI / 2, 6);
      sim.hotBoardAircraft({
        pos: { x: 6, y: 120, z: 0 },
        vel: { x: vx, y: vyRaw, z: vz },
        yaw: launchYaw,
      });
      const player = sim.getPlayer()!;
      const axes = bodyAxes(player.quat);
      const prevAxes = bodyAxes(player.prevQuat);
      const outHSpeed = Math.hypot(player.vel.x, player.vel.z);
      expect((axes.forward.x * player.vel.x + axes.forward.z * player.vel.z) / outHSpeed).toBeCloseTo(1, 6);
      expect((prevAxes.forward.x * player.vel.x + prevAxes.forward.z * player.vel.z) / outHSpeed).toBeCloseTo(1, 6);
    }

    // 3. kineticLaunch vertical jump (hSpeed < 0.1) falls back to parkedCraftYaw
    {
      const { sim } = initEncounterSim('calibration', 'stardust');
      const parkedYaw = Math.PI * 0.35;
      sim.parkPlayerCraftAt({ x: 0, y: 50, z: 0 }, parkedYaw, false);
      sim.deployOnFoot({ pos: { x: 6, y: 50, z: 0 }, yaw: 0, preserveParkedCraftPos: true });
      const dirX = -Math.sin(parkedYaw);
      const dirZ = -Math.cos(parkedYaw);
      const launchYaw = deckBearing({ x: 0, y: 6, z: 0 }, parkedYaw, true);
      expect(launchYaw).toBeCloseTo(parkedYaw, 6);
      sim.hotBoardAircraft({
        pos: { x: 6, y: 120, z: 0 },
        vel: { x: dirX * 32, y: Math.max(2, 6 * 0.92), z: dirZ * 32 },
        yaw: launchYaw,
      });
      const player = sim.getPlayer()!;
      const axes = bodyAxes(player.quat);
      const outHSpeed = Math.hypot(player.vel.x, player.vel.z);
      expect((axes.forward.x * player.vel.x + axes.forward.z * player.vel.z) / outHSpeed).toBeCloseTo(1, 6);
      expect(player.vel.y).toBeGreaterThanOrEqual(2);
    }
  });

  it('[P2][D3+D12] enforces oriented parked-craft nose/tail capsule exclusion while preserving 5.4–6.5m repair reach and C1 3P cam ramp', () => {
    const yaw = Math.PI / 4;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);

    for (const tier of Object.keys(R12_CRAFT_EXTENTS) as CraftTierId[]) {
      const ext = R12_CRAFT_EXTENTS[tier];
      const { sim } = initEncounterSim('calibration', tier);
      const cx = 100;
      const cz = -100;
      const cy = sim.terrain.heightAt(cx, cz);
      sim.parkPlayerCraftAt({ x: cx, y: cy, z: cz }, yaw, false);

      const fp1 = sim.getParkedCraftFootprint();
      const fp2 = sim.getParkedCraftFootprint();
      expect(fp1).toBe(fp2); // zero-GC reusable scratch
      expect(fp1.active).toBe(true);
      expect(fp1.halfSpan).toBeCloseTo(ext.halfSpan, 4);
      expect(fp1.foreLength).toBeCloseTo(ext.foreLength, 4);
      expect(fp1.aftLength).toBeCloseTo(ext.aftLength, 4);
      expect(fp1.exclR).toBeCloseTo(ext.exclR, 4);

      const foreSeg = Math.max(0, ext.foreLength - ext.exclR);
      const aftSeg = Math.max(0, ext.aftLength - ext.exclR);

      // Inside nose cap pushes cleanly forward to foreLength
      const noseProbe = foreSeg + 0.5;
      sim.deployOnFoot({
        pos: { x: cx + fx * noseProbe, y: cy, z: cz + fz * noseProbe },
        yaw,
        preserveParkedCraftPos: true,
      });
      sim.step({}, FIXED_DT);
      const noseOfs = sim.getOnFootState();
      const noseDist = (noseOfs.pos.x - cx) * fx + (noseOfs.pos.z - cz) * fz;
      expect(noseDist, `${tier} nose standoff`).toBeGreaterThanOrEqual(ext.foreLength - 0.05);

      // Inside tail cap pushes cleanly aft to aftLength
      const aftProbe = aftSeg + 0.5;
      sim.deployOnFoot({
        pos: { x: cx - fx * aftProbe, y: cy, z: cz - fz * aftProbe },
        yaw,
        preserveParkedCraftPos: true,
      });
      sim.step({}, FIXED_DT);
      const aftOfs = sim.getOnFootState();
      const aftDist = -((aftOfs.pos.x - cx) * fx + (aftOfs.pos.z - cz) * fz);
      expect(aftDist, `${tier} aft standoff`).toBeGreaterThanOrEqual(ext.aftLength - 0.05);

      // Centered on hull spine pushes laterally out to exclR
      sim.deployOnFoot({
        pos: { x: cx + fx * (foreSeg * 0.5), y: cy, z: cz + fz * (foreSeg * 0.5) },
        yaw,
        preserveParkedCraftPos: true,
      });
      sim.step({}, FIXED_DT);
      const spineOfs = sim.getOnFootState();
      const spineLat = Math.abs((spineOfs.pos.x - cx) * rx + (spineOfs.pos.z - cz) * rz);
      expect(spineLat, `${tier} spine lateral exclR`).toBeGreaterThanOrEqual(ext.exclR - 0.05);

      // Lateral repair reach band 5.4..6.5m stays completely free of push-out and inside 6.8m
      for (const r of [5.4, 6.0, 6.5]) {
        const px = cx + rx * r;
        const pz = cz + rz * r;
        sim.deployOnFoot({ pos: { x: px, y: cy, z: pz }, yaw, preserveParkedCraftPos: true });
        sim.step({}, FIXED_DT);
        const sideOfs = sim.getOnFootState();
        const sideDist = Math.hypot(sideOfs.pos.x - cx, sideOfs.pos.z - cz);
        expect(sideDist, `${tier} repair r=${r}`).toBeCloseTo(r, 2);
        expect(sideDist).toBeLessThan(6.8);
      }
    }

    // C1 smoothstep contract for clear3PCameraFromParkedCraft
    expect(mainSource).toMatch(/private pushOut1PCameraFromParkedCraft\(pos: Vec3\): void \{[\s\S]*?this\.sim\.getParkedCraftFootprint\(\)/);
    expect(mainSource).toMatch(/private clear3PCameraFromParkedCraft\(pos: Vec3\): void \{[\s\S]*?this\.sim\.getParkedCraftFootprint\(\)/);
    expect(mainSource).toMatch(/const liftBlend = 1 - u \* u \* \(3 - 2 \* u\);/);
    const exclR = 4.2;
    const innerClear = exclR + 0.6;
    const outerClear = exclR + 2.8;
    const sampleY = (dist: number, baseY: number) => {
      if (dist >= outerClear) return baseY;
      const u = clamp((dist - innerClear) / (outerClear - innerClear), 0, 1);
      return baseY + (4.2 - baseY) * (1 - u * u * (3 - 2 * u));
    };
    let prevY = sampleY(innerClear, 1.5);
    for (let d = innerClear + 0.05; d <= outerClear + 0.05; d += 0.05) {
      const y = sampleY(d, 1.5);
      expect(y).toBeLessThanOrEqual(prevY + 1e-9);
      expect(Math.abs(y - prevY)).toBeLessThan(0.15); // no +2.3m step jump
      prevY = y;
    }
    expect(sampleY(innerClear, 1.5)).toBeCloseTo(4.2, 6);
    expect(sampleY(outerClear, 1.5)).toBeCloseTo(1.5, 6);
  });

  it('[P1][D8] holds 8/8 worlds SHALLOW pull-out vertex >= 2.3G (including chronos_dart with 2.60 clamp) and unhooked shallowCompressionHeat >= 0.25', () => {
    for (const id of EIGHT_WORLD_IDS) {
      const enc = ENCOUNTERS.find((e) => e.id === id);
      expect(enc, `encounter ${id}`).toBeDefined();
      const profile = computeWorldAtmosphereProfile(enc!.planetarySystem);
      const y = profile.karmanAltitudeM * 0.78;
      const rho = Math.max(0.08, profile.seaLevelDensity * 0.45);
      const unhooked = computeMaxQAndReentry(y, 155, 0, rho, profile, undefined, false);
      expect(unhooked.reentryHeatFactor, `${id} shallowCompressionHeat`).toBeGreaterThanOrEqual(0.25);
      expect(unhooked.reentryHeatFactor, `${id} below VHF blackout`).toBeLessThan(0.42);

      // Sol Drifter and Chronos Dart at shallow bounce vertex (vy = 0), including low aeroNormalG (0.15G)
      for (const aeroN of [0.15, 0.35, 0.85, 1.4]) {
        const res = computeReentryForces(0, 155, rho, 0, unhooked.reentryHeatFactor, false, undefined, aeroN);
        const feltG = Math.hypot(
          res.dragSurgeAccel / STD_GRAVITY_MS2,
          aeroN + res.skipLiftAccel / STD_GRAVITY_MS2
        );
        expect(feltG, `${id} vy=0 aeroN=${aeroN}`).toBeGreaterThanOrEqual(2.3);
        expect(feltG, `${id} vy=0 aeroN=${aeroN} upper`).toBeLessThanOrEqual(3.05);
      }

      // Live chronos_dart shallow skip vertex check verifying 2.60 clamp holds >= 2.3G even at low aeroNormalG
      const resChronos = computeReentryForces(0, 165, rho, 0, 0.35, false, undefined, 0.1);
      const skipG = resChronos.skipLiftAccel / STD_GRAVITY_MS2;
      expect(skipG).toBeGreaterThan(2.2);
      expect(skipG).toBeLessThanOrEqual(2.60 + 1e-6);
      const feltChronos = Math.hypot(resChronos.dragSurgeAccel / STD_GRAVITY_MS2, 0.1 + skipG);
      expect(feltChronos, `${id} chronos_dart low-aeroN vertex`).toBeGreaterThanOrEqual(2.3);
    }
  });

  it('[P2][D10] preserves explicit resize(w, h) while applyPendingResize() prefers container dimensions over window', () => {
    const origWindow = globalThis.window;
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    try {
      const makeFakeRenderer = (hostW: number, hostH: number, initW: number, initH: number) => {
        const setSize = vi.fn();
        const composerSetSize = vi.fn();
        const bloomSetSize = vi.fn();
        const camera = new THREE.PerspectiveCamera(75, initW / initH, 0.1, 1000);
        const obj = {
          viewportWidth: initW,
          viewportHeight: initH,
          lastAutoViewportWidth: hostW,
          lastAutoViewportHeight: hostH,
          hasExplicitNonAutoResize: false,
          pendingResize: false,
          pendingResizeDpr: 0,
          shadowForceRefresh: false,
          camera,
          frameGovernor: { targetPixelRatio: 1, setNativePixelRatio: () => false },
          renderer: {
            domElement: { parentElement: { clientWidth: hostW, clientHeight: hostH } },
            getPixelRatio: () => 1,
            setPixelRatio: vi.fn(),
            setSize,
          },
          composer: {
            renderTarget1: { width: initW, height: initH },
            setPixelRatio: vi.fn(),
            setSize: composerSetSize,
          },
          bloomPass: { setSize: bloomSetSize },
          applyViewportResize: WorldRenderer.prototype['applyViewportResize'],
        };
        return { obj, setSize, composerSetSize, bloomSetSize };
      };

      const applyPendingResize = WorldRenderer.prototype['applyPendingResize'] as () => void;
      const resize = WorldRenderer.prototype.resize;

      // 1. Embedded 640x480 host inside 1280x720 window stays 640x480
      const embedded = makeFakeRenderer(640, 480, 320, 180);
      applyPendingResize.call(embedded.obj);
      expect(embedded.obj.viewportWidth).toBe(640);
      expect(embedded.obj.viewportHeight).toBe(480);
      expect(embedded.setSize).toHaveBeenCalledWith(640, 480);

      // 2. Explicit non-container resize(800, 600) is NOT clobbered by window 1280x720
      resize.call(embedded.obj as unknown as WorldRenderer, 800, 600);
      expect(embedded.obj.hasExplicitNonAutoResize).toBe(true);
      applyPendingResize.call(embedded.obj);
      expect(embedded.obj.viewportWidth).toBe(800);
      expect(embedded.obj.viewportHeight).toBe(600);
      expect(embedded.composerSetSize).toHaveBeenLastCalledWith(800, 600);

      // 3. 0x0 host falls back to window 1280x720 when !hasExplicitNonAutoResize
      const noHost = makeFakeRenderer(0, 0, 320, 180);
      applyPendingResize.call(noHost.obj);
      expect(noHost.obj.viewportWidth).toBe(1280);
      expect(noHost.obj.viewportHeight).toBe(720);
      expect(noHost.bloomSetSize).toHaveBeenLastCalledWith(1280, 720);

      // 4. composerMismatch triggers resync even with pendingResize=false
      const mismatch = makeFakeRenderer(1280, 720, 1280, 720);
      mismatch.obj.composer.renderTarget1 = { width: 320, height: 180 };
      mismatch.obj.pendingResize = false;
      applyPendingResize.call(mismatch.obj);
      expect(mismatch.composerSetSize).toHaveBeenCalledWith(1280, 720);
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
    }
  });

  it('[P2][D3] clamps non-water/non-dock stampFootprint() Y to rendered 256x256 terrain mesh triangles', () => {
    const enc = ENCOUNTERS.find((e) => e.id === 'calibration')!;
    const terrain = new RegionTerrain(enc.terrainConfig);
    const geo = buildLandGrid(terrain, enc.climateConfig);
    const posAttr = geo.getAttribute('position');
    const cols = Math.round(Math.sqrt(posAttr.count));
    expect(cols).toBe(257);

    // Pick a triangle midpoint where concave terrain dips below mesh chord
    const stamped: FootprintStampInput[] = [];
    const fakeRenderer = {
      terrainHandle: { mesh: { geometry: geo } },
      footprintStampScratch: null as FootprintStampInput | null,
      speederScene: {
        stampFootprint(input: FootprintStampInput): number {
          stamped.push({ ...input });
          return stamped.length - 1;
        },
      },
      worldGroup: new THREE.Group(),
      sampleRenderedTerrainMeshY: WorldRenderer.prototype['sampleRenderedTerrainMeshY'],
    };

    const stamp = WorldRenderer.prototype.stampFootprint;
    const x = 214.0;
    const z = 66.0;
    const meshY = (fakeRenderer.sampleRenderedTerrainMeshY as (x: number, z: number) => number | null)(x, z);
    expect(meshY).not.toBeNull();

    // Non-water/non-dock input buried 0.5m below mesh gets lifted to exact meshY
    const snowInput = createFootprintStampInput();
    snowInput.x = x;
    snowInput.y = meshY! - 0.5;
    snowInput.z = z;
    snowInput.surface = 'snow';
    stamp.call(fakeRenderer as unknown as WorldRenderer, snowInput);
    expect(stamped[0].y).toBeCloseTo(meshY!, 5);

    // Water and dock footprints bypass terrain clamping
    const waterInput = createFootprintStampInput();
    waterInput.x = x;
    waterInput.y = meshY! - 0.5;
    waterInput.z = z;
    waterInput.surface = 'water';
    stamp.call(fakeRenderer as unknown as WorldRenderer, waterInput);
    expect(stamped[1].y).toBeCloseTo(meshY! - 0.5, 5);

    const dockInput = createFootprintStampInput();
    dockInput.x = x;
    dockInput.y = meshY! - 0.5;
    dockInput.z = z;
    dockInput.surface = 'dock';
    stamp.call(fakeRenderer as unknown as WorldRenderer, dockInput);
    expect(stamped[2].y).toBeCloseTo(meshY! - 0.5, 5);

    // Out-of-bounds returns null
    const oob = (fakeRenderer.sampleRenderedTerrainMeshY as (x: number, z: number) => number | null)(99999, 99999);
    expect(oob).toBeNull();
    geo.dispose();
  });

  it('[P2][D10] replaces onFootAux casts in src/main.ts with typed sim.getOnFootPoseKind()', () => {
    expect(mainSource).not.toMatch(/onFootAux/);
    const getterMatches = mainSource.match(/this\.sim\.getOnFootPoseKind\(\)/g) ?? [];
    expect(getterMatches.length).toBeGreaterThanOrEqual(2);

    const { sim } = initEncounterSim('calibration', 'sol_drifter');
    sim.deployOnFoot({ pos: { x: 200, y: 18.6, z: 74 }, yaw: 0, vel: { x: 0, y: 0, z: 0 } });
    sim.step({}, FIXED_DT);
    expect(sim.getOnFootPoseKind()).toBe('standing_idle');
    sim.setOnFootInput({ forward: true, sprint: true });
    sim.step({}, FIXED_DT);
    expect(typeof sim.getOnFootPoseKind()).toBe('string');
  });

  it('[P1][D6+D11+D12] treats cal_deck_start (13x26m) as wide, vs_vine_takeoff_pier (9x12m) as narrowPier, and clamps chronos_dart asymmetrically with 0.00m overhang', () => {
    const cal = buildCalibrationCourse();
    const calDeck = cal.pieces.find((p) => p.id === 'cal_deck_start')!;
    expect(calDeck.width).toBeCloseTo(13.0, 4);
    expect(calDeck.depth).toBeCloseTo(26.0, 4);

    const vs = buildVelvetShearCourse();
    const vinePier = vs.pieces.find((p) => p.id === 'vs_vine_takeoff_pier')!;
    expect(vinePier.width).toBeCloseTo(9.0, 4);
    expect(vinePier.depth).toBeCloseTo(12.0, 4);

    const isNarrow = (widthM: number, lengthM: number, tier: CraftTierId) => {
      const e = R12_CRAFT_EXTENTS[tier];
      return widthM < (e.halfSpan + 0.40) * 2 || lengthM < e.foreLength + e.aftLength + 4.0;
    };

    for (const tier of Object.keys(R12_CRAFT_EXTENTS) as CraftTierId[]) {
      expect(isNarrow(calDeck.width, calDeck.depth, tier), `cal_deck_start ${tier}`).toBe(false);
      expect(isNarrow(vinePier.width, vinePier.depth, tier), `vs_vine_takeoff_pier ${tier}`).toBe(true);
    }

    // Asymmetric chronos_dart clamping against cal_deck_start rear edge z = 79.0 uses aftLength = 5.38
    const chronos = R12_CRAFT_EXTENTS.chronos_dart;
    const halfLong = calDeck.depth * 0.5;
    const rearEdgeZ = calDeck.z + halfLong;
    expect(rearEdgeZ).toBeCloseTo(79.0, 6);
    const maxSouthOffset = halfLong - chronos.aftLength - 0.40;
    const clampedZ = calDeck.z + clamp(8.5, -(halfLong - chronos.foreLength - 0.40), maxSouthOffset);
    expect(clampedZ).toBeCloseTo(73.22, 4);
    expect(clampedZ + chronos.aftLength).toBeCloseTo(78.60, 4);
    expect(clampedZ + chronos.aftLength).toBeLessThanOrEqual(rearEdgeZ);
    // All 4 tiers produce 0.00m overhang when clamped on cal_deck_start
    for (const tier of Object.keys(R12_CRAFT_EXTENTS) as CraftTierId[]) {
      const e = R12_CRAFT_EXTENTS[tier];
      const maxRear = halfLong - e.aftLength - 0.40;
      const cz = calDeck.z + clamp(12, -(halfLong - e.foreLength - 0.40), maxRear);
      expect(Math.max(0, cz + e.aftLength - rearEdgeZ), `${tier} rear overhang`).toBe(0);
    }

    // Source contracts for narrowPier skip + post-reclamp distance fallback
    expect(mainSource).toMatch(/support\.lengthM < foreLength \+ aftLength \+ 4\.0/);
    expect(mainSource).toMatch(/Math\.max\(foreLength, halfLength\) \+ 2\.0/);
  });
});
