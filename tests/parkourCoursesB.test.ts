import { describe, expect, it } from 'vitest';
import {
  PARKOUR_COURSES_B,
  buildBorealisFjordCourse,
  buildFreeFlightCourse,
  buildParkourCoursesB,
  buildVelvetShearCourse,
  buildVulcanCalderaCourse,
  getParkourCourseB,
  getSecretApproachPieces,
  getSecretApproachPiecesB,
  type ParkourCourse,
} from '../src/sim/surface/parkourCoursesB';
import { SECRET_SITES } from '../src/sim/discoveryAtlas';
import { FOUNDATION_EMBED_DEPTH_M } from '../src/sim/surface/parkourTypes';
import { SURFACE_PHYSICS_TABLE } from '../src/sim/surface/surfacePhysicsData';
import { TerrainField, getTerrainPreset } from '../src/sim/terrain';
import {
  CAPSULE_SLIDE_HEIGHT,
  CAPSULE_STANDING_HEIGHT,
  PARKOUR_FIXED_DT,
  createParkourOutput,
  createParkourState,
  stepParkour,
} from '../src/sim/parkourEngine';

function assertFiniteVec3(v: { x: number; y: number; z: number }, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x finite`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y finite`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z finite`).toBe(true);
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  expect(m, `valid hex cue ${hex}`).not.toBeNull();
  const n = parseInt(m![1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function dominantBiome(mix: {
  alpine: number;
  jungle: number;
  desert: number;
  ocean: number;
}): 'alpine' | 'jungle' | 'desert' | 'ocean' {
  if (mix.alpine >= mix.jungle && mix.alpine >= mix.desert && mix.alpine >= mix.ocean) {
    return 'alpine';
  }
  if (mix.jungle >= mix.desert && mix.jungle >= mix.ocean) {
    return 'jungle';
  }
  if (mix.desert >= mix.ocean) {
    return 'desert';
  }
  return 'ocean';
}

describe('parkourCoursesB (worlds 5–8)', () => {
  const expected: Array<{
    world: ParkourCourse['world'];
    biome: ParkourCourse['biome'];
    gravityMs2: number;
    minLengthM: number;
    minPieces: number;
  }> = [
    { world: 'velvet_shear', biome: 'calypso_canyon', gravityMs2: 9.81, minLengthM: 120, minPieces: 6 },
    { world: 'vulcan_caldera', biome: 'obsidian_caldera', gravityMs2: 10.98, minLengthM: 120, minPieces: 6 },
    { world: 'borealis_fjord', biome: 'aurora_fjord', gravityMs2: 9.22, minLengthM: 120, minPieces: 6 },
    { world: 'free_flight', biome: 'orrery_lab', gravityMs2: 9.81, minLengthM: 200, minPieces: 10 },
  ];

  it('exports all 4 worlds through catalog helpers', () => {
    expect(PARKOUR_COURSES_B.length).toBe(4);
    expect(buildParkourCoursesB().map((c) => c.world)).toEqual([
      'velvet_shear',
      'vulcan_caldera',
      'borealis_fjord',
      'free_flight',
    ]);
    for (const row of expected) {
      const course = getParkourCourseB(row.world);
      expect(course).toBeDefined();
      expect(course!.id).toBe(row.world);
      expect(course!.world).toBe(row.world);
      expect(course!.biome).toBe(row.biome);
      expect(course!.gravityMs2).toBeCloseTo(row.gravityMs2, 3);
    }
    expect(getParkourCourseB('calibration')).toBeUndefined();
  });

  it('grounds every piece on real TerrainField presets with zero floating, burying, or NaNs', () => {
    for (const row of expected) {
      const course = getParkourCourseB(row.world)!;
      const terrain = new TerrainField(getTerrainPreset(row.biome));

      expect(course.lengthM, `${course.id} lengthM`).toBeGreaterThanOrEqual(row.minLengthM);
      const pts = [course.startPos, ...course.waypoints, course.finishPos];
      let expectedLengthM = 0;
      for (let i = 1; i < pts.length; i++) {
        expectedLengthM += Math.hypot(
          pts[i].x - pts[i - 1].x,
          pts[i].y - pts[i - 1].y,
          pts[i].z - pts[i - 1].z,
        );
      }
      expect(course.lengthM, `${course.id} 3D lengthM includes start/finish`).toBeCloseTo(
        expectedLengthM,
        4,
      );
      expect(course.pieces.length, `${course.id} pieces`).toBeGreaterThanOrEqual(row.minPieces);
      expect(course.waypoints.length, `${course.id} waypoints`).toBeGreaterThanOrEqual(6);
      expect(course.finishRadius).toBeGreaterThan(0);
      expect(Number.isFinite(course.startYaw)).toBe(true);
      assertFiniteVec3(course.startPos, `${course.id}.startPos`);
      assertFiniteVec3(course.finishPos, `${course.id}.finishPos`);

      const ids = new Set<string>();
      for (const p of course.pieces) {
        expect(ids.has(p.id), `duplicate id ${p.id}`).toBe(false);
        ids.add(p.id);

        // Inside dense inner terrain grid
        expect(Math.abs(p.x), `${p.id}.x inner grid`).toBeLessThan(1200);
        expect(Math.abs(p.z + 250), `${p.id}.z inner grid`).toBeLessThan(1200);

        // Finite geometry & bounds
        for (const num of [
          p.x, p.z, p.yaw, p.width, p.depth, p.deckY,
          p.foundationBottomY, p.supportSurfaceY, p.centerHeight, p.waterY,
          p.obb.cx, p.obb.cy, p.obb.cz, p.obb.hx, p.obb.hy, p.obb.hz,
          ...p.cornerHeights,
        ]) {
          expect(Number.isFinite(num), `${p.id} finite field`).toBe(true);
        }

        // Exact 4-corner + center grounding check against independent TerrainField
        const rx = Math.cos(p.yaw);
        const rz = -Math.sin(p.yaw);
        const fx = Math.sin(p.yaw);
        const fz = Math.cos(p.yaw);
        const hw = p.width * 0.5;
        const hd = p.depth * 0.5;
        const corners = [
          [p.x - rx * hw - fx * hd, p.z - rz * hw - fz * hd],
          [p.x + rx * hw - fx * hd, p.z + rz * hw - fz * hd],
          [p.x + rx * hw + fx * hd, p.z + rz * hw + fz * hd],
          [p.x - rx * hw + fx * hd, p.z - rz * hw + fz * hd],
        ];
        const ch = corners.map(([cx, cz]) => terrain.heightAt(cx, cz));
        const cw = corners.map(([cx, cz]) => terrain.waterHeightAt(cx, cz));
        const hc = terrain.heightAt(p.x, p.z);
        const wc = terrain.waterHeightAt(p.x, p.z);
        const minTerrain = Math.min(...ch, hc);
        const maxTerrain = Math.max(...ch, hc);
        const maxWater = Math.max(...cw, wc);
        const minDatum = maxWater > -500 ? Math.max(maxTerrain, maxWater) : maxTerrain;

        // Zero floating & zero buried
        expect(p.foundationBottomY, `${p.id} foundation embed`).toBeLessThanOrEqual(minTerrain - 2.99);
        expect(p.deckY, `${p.id} deck above terrain/water`).toBeGreaterThanOrEqual(minDatum - 1e-4);

        // Valid Runner's Vision hex color
        hexToRgb(p.cueColorHex);
      }

      for (const wp of course.waypoints) {
        assertFiniteVec3(wp, `${course.id}.wp`);
        if (wp.pieceId !== undefined) {
          expect(ids.has(wp.pieceId), `${course.id} wp pieceId ${wp.pieceId}`).toBe(true);
        }
      }
    }
  });

  it('velvet_shear (Calypso): karst vaults, vine pendulum chain (>= 11.5 m/s release), cat-leap line, bioluminescent cues', () => {
    const course = buildVelvetShearCourse();
    const kinds = new Set(course.pieces.map((p) => p.kind));
    expect(kinds.has('vault_block')).toBe(true);
    expect(kinds.has('vault_rail')).toBe(true);
    expect(kinds.has('vine_anchor')).toBe(true);
    expect(kinds.has('wall')).toBe(true);
    expect(kinds.has('ledge')).toBe(true);
    expect(course.pieces.filter((p) => p.kind === 'vine_anchor').length).toBeGreaterThanOrEqual(2);
    expect(course.vineReleaseLaunchMs).toBeGreaterThanOrEqual(11.5);

    // Twilight bioluminescent palette: cool cyan/aqua/emerald (G or B dominates R)
    for (const p of course.pieces) {
      const [r, g, b] = hexToRgb(p.cueColorHex);
      expect(Math.max(g, b), `${p.id} bioluminescent hue ${p.cueColorHex}`).toBeGreaterThan(r);
    }

    // Real stepParkour physics: springboard ascends above elevated karst vine perch
    const spring = course.pieces.find((p) => p.id === 'vs_vine_launch_spring')!;
    const perch = course.pieces.find((p) => p.id === 'vs_vine_takeoff_pier')!;
    const midPier = course.pieces.find((p) => p.id === 'vs_karst_mid_pier_1')!;
    const springApexY =
      spring.deckY + (spring.springLaunchSpeed * spring.springLaunchSpeed) / (2 * course.gravityMs2);
    expect(springApexY).toBeGreaterThan(perch.deckY + 1.5);

    // Real stepParkour physics: karst vault triggers cleanly from start pier
    {
      const startPier = course.pieces.find((p) => p.id === 'vs_karst_start_pier')!;
      const st = createParkourState(-38, startPier.deckY, -31, 0);
      st.vz = -8.8;
      st.sprintRampTimer = 2.5;
      const out = createParkourOutput();
      let vaulted = false;
      for (let i = 0; i < 240; i++) {
        stepParkour(
          st,
          out,
          {
            moveForward: 1,
            moveRight: 0,
            yawRad: 0,
            upHeld: true,
            upPressed: false,
            downHeld: false,
            downPressed: false,
            quickTurnPressed: false,
          },
          course.pieces,
          course.heightAt!,
          course.waterHeightAt!,
          course.gravityMs2,
          PARKOUR_FIXED_DT,
        );
        if (out.vaultTriggeredThisTick) vaulted = true;
      }
      expect(vaulted).toBe(true);
    }

    // Real stepParkour physics: vine_anchor_1 dive-catch launches >= 11.5 m/s horizontally & total!
    {
      const st = createParkourState(-38, perch.deckY, -71, 0);
      st.vz = -10.2;
      st.sprintRampTimer = 2.5;
      st.flowLevel = 0.45;
      const out = createParkourOutput();
      let attached = false;
      let releaseHoriz = 0;
      let releaseTotal = 0;
      for (let i = 0; i < 500; i++) {
        const wantRelease = attached && st.vineTheta >= 0.05;
        stepParkour(
          st,
          out,
          {
            moveForward: 1,
            moveRight: 0,
            yawRad: 0,
            upHeld: attached ? !wantRelease : !st.grounded && st.z < -79,
            upPressed: false,
            downHeld: false,
            downPressed: false,
            quickTurnPressed: false,
          },
          course.pieces,
          course.heightAt!,
          course.waterHeightAt!,
          course.gravityMs2,
          PARKOUR_FIXED_DT,
        );
        if (out.vineAttachedThisTick) {
          attached = true;
        } else if (attached && st.mode !== 'vine_swing') {
          releaseHoriz = Math.hypot(st.vx, st.vz);
          releaseTotal = Math.hypot(st.vx, st.vy, st.vz);
          break;
        }
      }
      expect(attached).toBe(true);
      expect(releaseHoriz).toBeGreaterThanOrEqual(11.5);
      expect(releaseTotal).toBeGreaterThanOrEqual(11.5);
      // Verify bottom clearance over catch pier & midPier
      const vine1 = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
      expect(vine1.deckY - vine1.ropeLength - 1.28).toBeGreaterThan(midPier.deckY);
    }
  });

  it('vulcan_caldera (Vulcan 1.12g): hex_pillar cluster, thermal vents (vy >= +5.5), obsidian slide ramp, amber cues', () => {
    const course = buildVulcanCalderaCourse();
    expect(course.gravityMs2).toBeCloseTo(10.98, 2);

    const hexPillars = course.pieces.filter((p) => p.kind === 'hex_pillar');
    expect(hexPillars.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < hexPillars.length; i++) {
      const gap = Math.hypot(hexPillars[i].x - hexPillars[i - 1].x, hexPillars[i].z - hexPillars[i - 1].z);
      expect(gap).toBeLessThanOrEqual(8.5);
      expect(Math.abs(hexPillars[i].deckY - hexPillars[i - 1].deckY)).toBeLessThanOrEqual(1.2);
    }

    const vents = course.pieces.filter((p) => p.kind === 'thermal_vent');
    expect(vents.length).toBeGreaterThanOrEqual(2);
    for (const v of vents) {
      expect(v.updraftVy).toBeGreaterThanOrEqual(5.5);
    }

    // Real stepParkour physics: thermal vent launches vy >= +5.5 m/s at 10.98 m/s²
    {
      const v1 = vents[0];
      const st = createParkourState(v1.x, course.heightAt!(v1.x, v1.z - 6), v1.z - 6, Math.PI);
      const out = createParkourOutput();
      let triggered = false;
      let maxVy = 0;
      for (let i = 0; i < 300; i++) {
        stepParkour(
          st,
          out,
          {
            moveForward: 1,
            moveRight: 0,
            yawRad: Math.PI,
            upHeld: false,
            upPressed: false,
            downHeld: false,
            downPressed: false,
            quickTurnPressed: false,
          },
          course.pieces,
          course.heightAt!,
          course.waterHeightAt!,
          course.gravityMs2,
          PARKOUR_FIXED_DT,
        );
        if (out.thermalVaultTriggeredThisTick) triggered = true;
        if (st.vy > maxVy) maxVy = st.vy;
      }
      expect(triggered).toBe(true);
      expect(maxVy).toBeGreaterThanOrEqual(5.5);
    }

    // Obsidian slide friction & duck/slide archway clearance
    expect(course.slideFriction).toBeCloseTo(SURFACE_PHYSICS_TABLE.obsidian.friction, 4);
    expect(course.slideTargetSpeedMs).toBeGreaterThanOrEqual(11.0);
    const arch = course.pieces.find((p) => p.id === 'vc_obsidian_slide_arch')!;
    const clearance = arch.obb.cy - arch.obb.hy - course.heightAt!(arch.x, arch.z);
    expect(clearance).toBeGreaterThan(CAPSULE_SLIDE_HEIGHT + 0.25);
    expect(clearance).toBeLessThan(CAPSULE_STANDING_HEIGHT - 0.1);

    // Warm amber-rimmed Runner's Vision edges (R > G > B)
    for (const p of course.pieces) {
      const [r, g, b] = hexToRgb(p.cueColorHex);
      expect(r, `${p.id} warm amber R > G ${p.cueColorHex}`).toBeGreaterThan(g);
      expect(g, `${p.id} warm amber G >= B ${p.cueColorHex}`).toBeGreaterThanOrEqual(b);
    }
  });

  it('borealis_fjord (Borealis 0.94g): ice_wall crampon runs (+25%), ice slide ramp (0.08), vault rails & cat-leap finale', () => {
    const course = buildBorealisFjordCourse();
    expect(course.gravityMs2).toBeCloseTo(9.22, 2);

    const iceWalls = course.pieces.filter((p) => p.kind === 'ice_wall');
    expect(iceWalls.length).toBeGreaterThanOrEqual(2);
    for (const iw of iceWalls) {
      expect(iw.cramponSpeedMult).toBeCloseTo(1.25, 3);
    }
    expect(course.wallRunBonusMult).toBeCloseTo(1.25, 3);

    // Vault rails & cat-leap finale heading beneath borealis_ice_arch_1 (-41, 20, -320)
    expect(course.pieces.filter((p) => p.kind === 'vault_rail').length).toBeGreaterThanOrEqual(2);
    expect(course.finishPos.x).toBeCloseTo(-41, 1);
    expect(course.finishPos.z).toBeLessThan(-280);

    // Low-friction ice slide friction (0.08) + glacial arch clearance over ice slide deck
    expect(course.slideFriction).toBeCloseTo(0.08, 4);
    expect(course.slideFriction).toBeCloseTo(SURFACE_PHYSICS_TABLE.ice.friction, 4);
    expect(course.slideTargetSpeedMs).toBeGreaterThanOrEqual(12.0);
    const slideDeck = course.pieces.find((p) => p.id === 'bf_ice_slide_deck')!;
    const slideArch = course.pieces.find((p) => p.id === 'bf_ice_slide_arch')!;
    const clearance = slideArch.obb.cy - slideArch.obb.hy - slideDeck.deckY;
    expect(clearance).toBeGreaterThan(CAPSULE_SLIDE_HEIGHT + 0.25);
    expect(clearance).toBeLessThan(CAPSULE_STANDING_HEIGHT - 0.1);

    // Real stepParkour physics: crampon ice_wall run reaches >= 11.5 m/s (+25% over 9.2 m/s base)
    const iw = iceWalls[0];
    const berg2 = course.pieces.find((p) => p.id === 'bf_berg_2')!;
    const st = createParkourState(iw.x + 2.0, berg2.deckY, iw.z + 9, 0.52);
    st.vx = -Math.sin(0.52) * 8.8;
    st.vz = -Math.cos(0.52) * 8.8;
    st.sprintRampTimer = 2.5;
    const out = createParkourOutput();
    let startedWallRun = false;
    let maxWallRunSpeed = 0;
    for (let i = 0; i < 240; i++) {
      stepParkour(
        st,
        out,
        {
          moveForward: 1,
          moveRight: 0,
          yawRad: 0.52,
          upHeld: true,
          upPressed: i === 0,
          downHeld: false,
          downPressed: false,
          quickTurnPressed: false,
        },
        course.pieces,
        course.heightAt!,
        course.waterHeightAt!,
        course.gravityMs2,
        PARKOUR_FIXED_DT,
      );
      if (out.wallRunStartedThisTick) startedWallRun = true;
      if (st.mode === 'wall_run') maxWallRunSpeed = Math.max(maxWallRunSpeed, out.horizSpeed);
    }
    expect(startedWallRun).toBe(true);
    expect(maxWallRunSpeed).toBeGreaterThanOrEqual(11.5);
  });

  it('free_flight (Gaia): unbroken >= 200 m, >= 10 obstacle, >= 3-biome marathon (alpine -> tepui jungle -> coral ocean)', () => {
    const course = buildFreeFlightCourse();
    expect(course.lengthM).toBeGreaterThanOrEqual(200);
    expect(course.pieces.length).toBeGreaterThanOrEqual(10);
    expect(course.biomeSequence).toEqual(['aurelia_mesa', 'calypso_canyon', 'saturnia_spires']);

    const kinds = new Set(course.pieces.map((p) => p.kind));
    expect(kinds.has('ice_wall')).toBe(true);
    expect(kinds.has('vine_anchor')).toBe(true);
    expect(kinds.has('vault_block')).toBe(true);
    expect(kinds.has('vault_rail')).toBe(true);

    // Independently verify real TerrainField(orrery_lab) biomeMix dominance order!
    const terrain = new TerrainField(getTerrainPreset('orrery_lab'));
    const seenOrder: string[] = [];
    for (const p of course.pieces) {
      const sample = terrain.sample({ x: p.x, y: 0, z: p.z });
      expect(sample.overWater, `${p.id} stays on dry Gaia traverse land`).toBe(false);
      const dom = dominantBiome(sample.biomeMix!);
      if (seenOrder[seenOrder.length - 1] !== dom) {
        seenOrder.push(dom);
      }
    }
    expect(seenOrder).toEqual(['alpine', 'jungle', 'ocean']);

    // Verify all 3 biome segments have multiple pieces
    const tagCounts = new Map<string, number>();
    for (const p of course.pieces) {
      tagCounts.set(p.biomeTag, (tagCounts.get(p.biomeTag) ?? 0) + 1);
    }
    expect(tagCounts.get('aurelia_mesa')).toBeGreaterThanOrEqual(3);
    expect(tagCounts.get('calypso_canyon')).toBeGreaterThanOrEqual(5);
    expect(tagCounts.get('saturnia_spires')).toBeGreaterThanOrEqual(4);
  });

  it('provides >= 2 grounded mini-parkour pieces within <= 35m of all 4 parkour secrets via getSecretApproachPieces', () => {
    expect(getSecretApproachPiecesB('vulcan_caldera')).toEqual([]);
    expect(getSecretApproachPiecesB('free_flight')).toEqual([]);
    expect(getSecretApproachPieces('twin_mirrors')).toEqual([]);
    expect(getSecretApproachPieces('grand_harmonic')).toEqual([]);
    expect(getSecretApproachPieces('vulcan_caldera')).toEqual([]);
    expect(getSecretApproachPieces('free_flight')).toEqual([]);

    const parkourSecrets = SECRET_SITES.filter((s) => s.claimMode === 'parkour');
    expect(parkourSecrets.map((s) => s.id).sort()).toEqual([
      'aurelia_glacier_chime',
      'borealis_frost_orrery',
      'calypso_cenote_harp',
      'orion_perigee_prism',
    ]);

    const biomeByWorld: Partial<Record<ParkourCourse['world'], ParkourCourse['biome']>> = {
      calibration: 'aurelia_mesa',
      roche_slingshot: 'orion_ridge',
      velvet_shear: 'calypso_canyon',
      borealis_fjord: 'aurora_fjord',
    };

    for (const secret of parkourSecrets) {
      const biome = biomeByWorld[secret.worldId]!;
      const terrain = new TerrainField(getTerrainPreset(biome));
      const pieces = getSecretApproachPieces(secret.worldId, terrain);
      expect(pieces.length, `${secret.id} piece count`).toBeGreaterThanOrEqual(3);

      const within35 = pieces.filter(
        (p) => Math.hypot(p.x - secret.pos.x, p.z - secret.pos.z) <= 35,
      );
      expect(within35.length, `${secret.id} within 35m`).toBeGreaterThanOrEqual(3);

      if (secret.worldId === 'borealis_fjord') {
        const bf = getParkourCourseB('borealis_fjord')!;
        const berg4 = bf.pieces.find((p) => p.id === 'bf_berg_4')!;
        const climb = bf.pieces.find((p) => p.id === 'bf_ice_climb_wall')!;
        expect(climb, 'bf_ice_climb_wall exists').toBeDefined();
        expect(climb.deckY - berg4.deckY).toBeLessThanOrEqual(3.6);
      }

      const courseB = getParkourCourseB(secret.worldId);
      const mainIds = new Set(courseB ? courseB.pieces.map((p) => p.id) : []);

      for (const p of pieces) {
        expect(mainIds.has(p.id), `${p.id} collides with main course`).toBe(false);
        expect(Math.abs(p.x)).toBeLessThan(1200);
        expect(Math.abs(p.z + 250)).toBeLessThan(1200);

        const rx = Math.cos(p.yaw);
        const rz = -Math.sin(p.yaw);
        const fx = Math.sin(p.yaw);
        const fz = Math.cos(p.yaw);
        const hw = p.width * 0.5;
        const hd = p.depth * 0.5;
        const corners = [
          [p.x - rx * hw - fx * hd, p.z - rz * hw - fz * hd],
          [p.x + rx * hw - fx * hd, p.z + rz * hw - fz * hd],
          [p.x + rx * hw + fx * hd, p.z + rz * hw + fz * hd],
          [p.x - rx * hw + fx * hd, p.z - rz * hw + fz * hd],
        ];
        const ch = corners.map(([cx, cz]) => terrain.heightAt(cx, cz));
        const cw = corners.map(([cx, cz]) => terrain.waterHeightAt(cx, cz));
        const hc = terrain.heightAt(p.x, p.z);
        const wc = terrain.waterHeightAt(p.x, p.z);
        const minTerrain = Math.min(...ch, hc);
        const maxTerrain = Math.max(...ch, hc);
        const maxWater = Math.max(...cw, wc);
        const minDatum = maxWater > -500 ? Math.max(maxTerrain, maxWater) : maxTerrain;

        expect(Number.isFinite(p.deckY) && Number.isFinite(p.foundationBottomY)).toBe(true);
        expect(maxWater <= -500 || minTerrain > maxWater, `${p.id} not drowned`).toBe(true);
        expect(p.foundationBottomY, `${p.id} not floating`).toBeLessThanOrEqual(
          minTerrain - FOUNDATION_EMBED_DEPTH_M + 1e-4,
        );
        expect(p.deckY, `${p.id} not buried`).toBeGreaterThanOrEqual(minDatum - 1e-4);

        if (secret.worldId === 'velvet_shear') {
          const [r, g, b] = hexToRgb(p.cueColorHex);
          expect(Math.max(g, b), `${p.id} bioluminescent hue`).toBeGreaterThan(r);
        } else {
          hexToRgb(p.cueColorHex);
        }
      }
    }
  });
});
