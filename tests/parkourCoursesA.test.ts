import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PARKOUR_FIXED_DT,
  ROLL_TRIGGER_VY,
  createParkourOutput,
  createParkourState,
  stepParkour,
  type ParkourInput,
} from '../src/sim/parkourEngine';
import {
  FOUNDATION_EMBED_DEPTH_M,
  PARKOUR_COURSES_A,
  buildParkourCoursesA,
  computeFlatSprintJumpReachM,
  getParkourCourseA,
  getSecretApproachPiecesA,
  type ParkourCourse,
} from '../src/sim/surface/parkourCoursesA';
import { SECRET_SITES } from '../src/sim/discoveryAtlas';
import { TerrainField, getTerrainPreset } from '../src/sim/terrain';

function rotateCorners(
  x: number,
  z: number,
  width: number,
  depth: number,
  yaw: number,
): Array<[number, number]> {
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;
  return [
    [x - rx * hw - fx * hd, z - rz * hw - fz * hd],
    [x + rx * hw - fx * hd, z + rz * hw - fz * hd],
    [x + rx * hw + fx * hd, z + rz * hw + fz * hd],
    [x - rx * hw + fx * hd, z - rz * hw + fz * hd],
  ];
}

function assertFiniteVec3(v: { x: number; y: number; z: number }, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x finite`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y finite`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z finite`).toBe(true);
}

function runCourseWithSimpleBot(course: ParkourCourse, maxTimeSec = 25) {
  const hFn = course.heightAt!;
  const wFn = course.waterHeightAt!;
  const st = createParkourState(
    course.startPos.x,
    course.startPos.y,
    course.startPos.z,
    course.startYaw,
  );
  const out = createParkourOutput();

  let wpIdx = 0;
  let elapsed = 0;
  let finished = false;
  let sawNaN = false;
  let lastUp = false;
  let lastDown = false;
  let holdJumpTimer = 0;
  let holdVaultTimer = 0;
  let maxWaterDist = 0;
  let curWaterDist = 0;
  let lastX = st.x;
  let lastZ = st.z;
  let snowImpactVy = 0;
  let peakHorizSpeed = 0;
  const verbs = new Set<string>();

  const maxTicks = Math.ceil(maxTimeSec / PARKOUR_FIXED_DT);
  for (let tick = 0; tick < maxTicks; tick++) {
    const wp = wpIdx < course.waypoints.length ? course.waypoints[wpIdx] : null;
    const target = wp ?? course.finishPos;
    const dx = target.x - st.x;
    const dz = target.z - st.z;
    const dist = Math.hypot(dx, dz);
    const action = wp ? (wp.action ?? 'run') : 'run';

    if (!wp && dist <= course.finishRadius) {
      finished = true;
      break;
    }

    const wpPiece = wp?.pieceId ? course.pieces.find((p) => p.id === wp.pieceId) : undefined;
    const modeMatchesWp = wp?.pieceId !== undefined && st.activePieceId === wp.pieceId;
    const effectiveRad =
      action === 'vault'
        ? 0.9
        : action === 'jump'
          ? 1.4
          : action === 'springboard'
            ? 2.2
            : (wp?.radius ?? 2.6);

    const wallRunHold = action === 'wall_run' && wpPiece?.isWallRunnable;
    const wallClimbHold = action === 'wall_climb' && wpPiece?.isClimbable;
    const pastWallEnd = wallRunHold && wpPiece ? st.z <= wpPiece.z - wpPiece.depth * 0.5 + 1.0 : false;
    const clearedClimb =
      wallClimbHold && wpPiece ? st.y >= wpPiece.deckY - 0.35 || st.mode === 'ledge_mantle' : false;
    if (
      wp &&
      (wallRunHold
        ? (st.mode === 'wall_run' && modeMatchesWp) || pastWallEnd
        : wallClimbHold
          ? clearedClimb
          : dist <= effectiveRad ||
            (action === 'vault' && st.mode === 'vault' && modeMatchesWp) ||
            (action === 'springboard' && out.springboardTriggeredThisTick && modeMatchesWp) ||
            (action === 'springboard' && !st.grounded && st.z < wp.z - 2.0))
    ) {
      if (action === 'jump') holdJumpTimer = 0.25;
      if (action === 'vault') holdVaultTimer = 0.22;
      wpIdx++;
      continue;
    }

    if (holdJumpTimer > 0) holdJumpTimer = Math.max(0, holdJumpTimer - PARKOUR_FIXED_DT);
    if (holdVaultTimer > 0) holdVaultTimer = Math.max(0, holdVaultTimer - PARKOUR_FIXED_DT);

    let aimX = target.x;
    let aimZ = target.z;
    let wallRunReady = false;
    if (wallRunHold && wpPiece) {
      const side = st.x >= wpPiece.x ? 1 : -1;
      const faceX = wpPiece.x + side * (wpPiece.width * 0.5);
      const faceDist = Math.abs(st.x - faceX);
      if (st.z > wpPiece.z + wpPiece.depth * 0.5 - 0.5) {
        aimX = faceX + side * 1.25;
        aimZ = Math.min(wpPiece.z + wpPiece.depth * 0.5 - 2.0, st.z - 2.8);
      } else {
        aimX = faceX - side * 0.35;
        aimZ = Math.max(wpPiece.z - wpPiece.depth * 0.5 + 1.0, st.z - Math.max(0.85, faceDist * 0.92));
        wallRunReady = faceDist <= 1.5;
      }
    }
    const aimDx = aimX - st.x;
    const aimDz = aimZ - st.z;
    const ledgeFaceDist = wpPiece ? Math.max(0, dist - wpPiece.depth * 0.5) : dist;
    const raisedRunLedge =
      action === 'run' && wpPiece?.kind === 'ledge' && wpPiece.deckY > st.y + 0.35;
    const wantRoll =
      st.rollGraceTimer > 0 ||
      (!st.grounded && st.vy <= ROLL_TRIGGER_VY + 0.5 && st.y - target.y <= 2.5);
    let wantUp = holdJumpTimer > 0 || holdVaultTimer > 0;
    if (action === 'vault') wantUp = wantUp || dist < 1.5;
    else if (action === 'jump') wantUp = wantUp || dist < 1.9;
    else if (action === 'ledge_grab' || raisedRunLedge) {
      wantUp = !st.grounded || (ledgeFaceDist < 4.5 && !lastUp);
    } else if (action === 'wall_run') wantUp = wantUp || wallRunReady || st.mode === 'wall_run';
    else if (action === 'wall_climb') {
      const climbDist = wpPiece ? Math.max(0, Math.abs(st.z - wpPiece.z) - wpPiece.depth * 0.5) : dist;
      wantUp =
        wantUp ||
        st.mode === 'wall_climb' ||
        st.mode === 'ledge_mantle' ||
        (st.grounded && climbDist <= 2.6 && !lastUp) ||
        (!st.grounded && climbDist <= 3.6 && st.y < target.y - 0.35);
    } else if (action === 'wall_kick') wantUp = wantUp || (dist < 4.5 && st.mode === 'wall_run');
    else if (action === 'springboard') {
      wantUp = st.grounded && dist <= 4.3 && dist >= 2.8 && st.y < target.y + 0.05;
    }

    if (wantRoll) wantUp = false;
    const wantDown = wantRoll || (action === 'slide' && st.grounded && out.horizSpeed >= 4.5);

    const input: ParkourInput = {
      moveForward: 1,
      moveRight: 0,
      yawRad: Math.atan2(-aimDx, -aimDz),
      upHeld: wantUp,
      upPressed: wantUp && !lastUp,
      downHeld: wantDown,
      downPressed: wantDown && !lastDown,
      quickTurnPressed: false,
      sprintHeld: true,
    };
    lastUp = wantUp;
    lastDown = wantDown;

    const prevVy = st.vy;
    const prevGrounded = st.grounded;
    stepParkour(st, out, input, course.pieces, hFn, wFn, course.gravityMs2, PARKOUR_FIXED_DT);
    elapsed += PARKOUR_FIXED_DT;

    if (
      !Number.isFinite(out.x) ||
      !Number.isFinite(out.y) ||
      !Number.isFinite(out.z) ||
      !Number.isFinite(out.vx) ||
      !Number.isFinite(out.vy) ||
      !Number.isFinite(out.vz)
    ) {
      sawNaN = true;
      break;
    }

    if (out.activeVerb === 'snow_cushion' && !prevGrounded && out.grounded && prevVy < snowImpactVy) {
      snowImpactVy = prevVy;
    }

    const stepD = Math.hypot(out.x - lastX, out.z - lastZ);
    lastX = out.x;
    lastZ = out.z;
    if (out.inWater && out.waterDepth >= 0.05 && out.waterDepth <= 2.2) {
      curWaterDist += stepD;
      if (curWaterDist > maxWaterDist) maxWaterDist = curWaterDist;
    } else if (!out.inWater) {
      curWaterDist = 0;
    }

    if (out.horizSpeed > peakHorizSpeed) peakHorizSpeed = out.horizSpeed;
    if (out.activeVerb !== 'none') verbs.add(out.activeVerb);
  }

  return {
    finished,
    elapsed,
    sawNaN,
    wpIdx,
    totalWps: course.waypoints.length,
    maxWaterDist,
    snowImpactVy,
    peakHorizSpeed,
    verbs,
  };
}

describe('parkourCoursesA (Worlds 1–4)', () => {
  it('stays pure-TS with zero Three.js or DOM imports', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/sim/surface/parkourCoursesA.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/from\s+['"]three['"]/);
    expect(src).not.toMatch(/\bTHREE\b|\bwindow\b|\bdocument\b|\bHTMLCanvasElement\b/);
  });

  it('exports all 4 canonical worlds with expected gravities and lengths >= 120m', () => {
    const expected: Array<[string, number]> = [
      ['calibration', 9.81],
      ['twin_mirrors', 5.6],
      ['roche_slingshot', 6.67],
      ['grand_harmonic', 12.6],
    ];
    expect(PARKOUR_COURSES_A).toHaveLength(4);
    expect(buildParkourCoursesA()).toHaveLength(4);

    for (const [world, gravity] of expected) {
      const course = getParkourCourseA(world as Parameters<typeof getParkourCourseA>[0]);
      expect(course, `missing course ${world}`).toBeDefined();
      expect(course!.gravityMs2).toBeCloseTo(gravity, 4);
      expect(course!.lengthM).toBeGreaterThanOrEqual(120);
      expect(course!.pieces.length).toBeGreaterThanOrEqual(6);
      expect(course!.waypoints.length).toBeGreaterThanOrEqual(6);
      expect(course!.finishRadius).toBeGreaterThan(0);
      expect(typeof course!.heightAt).toBe('function');
      expect(typeof course!.waterHeightAt).toBe('function');
      assertFiniteVec3(course!.startPos, `${world}.startPos`);
      assertFiniteVec3(course!.finishPos, `${world}.finishPos`);
    }
  });

  it('grounds every piece against real TerrainField presets inside the dense inner grid', () => {
    for (const course of PARKOUR_COURSES_A) {
      const tf = new TerrainField(getTerrainPreset(course.biome));
      expect(Math.abs(course.startPos.x)).toBeLessThan(1200);
      expect(Math.abs(course.startPos.z + 250)).toBeLessThan(1200);
      expect(Math.abs(course.finishPos.x)).toBeLessThan(1200);
      expect(Math.abs(course.finishPos.z + 250)).toBeLessThan(1200);

      const seenIds = new Set<string>();
      for (const p of course.pieces) {
        expect(seenIds.has(p.id), `duplicate piece id ${p.id}`).toBe(false);
        seenIds.add(p.id);

        // Dense inner terrain grid bounds
        expect(Math.abs(p.x)).toBeLessThan(1200);
        expect(Math.abs(p.z + 250)).toBeLessThan(1200);

        // Zero NaN / Infinity
        for (const v of [p.x, p.z, p.yaw, p.width, p.depth, p.deckY, p.foundationBottomY, p.supportSurfaceY, p.centerHeight]) {
          expect(Number.isFinite(v), `${p.id} finite`).toBe(true);
        }

        // Exact 4-corner + center probe parity with real TerrainField
        const corners = rotateCorners(p.x, p.z, p.width, p.depth, p.yaw);
        const cornerHs = corners.map(([cx, cz]) => tf.heightAt(cx, cz));
        const cornerWs = corners.map(([cx, cz]) => tf.waterHeightAt(cx, cz));
        const centerH = tf.heightAt(p.x, p.z);
        const centerW = tf.waterHeightAt(p.x, p.z);
        const maxTerrain = Math.max(...cornerHs, centerH);
        const minTerrain = Math.min(...cornerHs, centerH);
        const maxWater = Math.max(...cornerWs, centerW);
        const maxSupport = maxWater > -500 ? Math.max(maxTerrain, maxWater) : maxTerrain;

        for (let i = 0; i < 4; i++) {
          expect(p.cornerHeights[i]).toBeCloseTo(cornerHs[i], 4);
        }
        expect(p.centerHeight).toBeCloseTo(centerH, 4);
        expect(p.deckY, `${p.id} deckY >= max(terrain,water)`).toBeGreaterThanOrEqual(maxSupport - 1e-6);
        expect(p.foundationBottomY, `${p.id} foundationBottomY <= minTerrain - 3.0`).toBeLessThanOrEqual(
          minTerrain - FOUNDATION_EMBED_DEPTH_M + 1e-6,
        );

        // OBB basis sanity
        expect(Math.hypot(p.obb.rx, p.obb.rz)).toBeCloseTo(1, 5);
        expect(Math.hypot(p.obb.fx, p.obb.fz)).toBeCloseTo(1, 5);
        expect(p.obb.rx * p.obb.fx + p.obb.rz * p.obb.fz).toBeCloseTo(0, 5);

        if (p.kind === 'chimney_pair') {
          expect(p.extraObbs).toHaveLength(2);
          expect(p.chimneyGap).toBeGreaterThanOrEqual(1.8);
        }
      }

      // Every waypoint referencing a pieceId points to a real piece in the course
      for (const wp of course.waypoints) {
        assertFiniteVec3(wp, `${course.world}.wp`);
        if (wp.pieceId) {
          expect(seenIds.has(wp.pieceId), `${course.world} missing wp piece ${wp.pieceId}`).toBe(true);
        }
      }
    }
  });

  it('authors world-specific signature mechanics and gravity-calibrated reach', () => {
    // 1. Aurelia (calibration): ice_wall, vault_rail, cat-leap ledge, ~5.5m snow_cushion drop
    const cal = getParkourCourseA('calibration')!;
    expect(cal.pieces.some((p) => p.kind === 'ice_wall')).toBe(true);
    expect(cal.pieces.some((p) => p.kind === 'vault_rail')).toBe(true);
    expect(cal.pieces.some((p) => p.kind === 'snow_cushion')).toBe(true);
    expect(cal.snowDropHeightM).toBeGreaterThanOrEqual(5.4);
    expect(cal.snowDropHeightM).toBeLessThanOrEqual(5.7);
    const calDropVy = -Math.sqrt(2 * cal.gravityMs2 * cal.snowDropHeightM!);
    expect(calDropVy).toBeLessThanOrEqual(ROLL_TRIGGER_VY);

    // 2. Pelagia (twin_mirrors): 0.57g super-leaps, chimney_pair, >= 12m shallow lagoon hydro-skip
    const tm = getParkourCourseA('twin_mirrors')!;
    expect(tm.pieces.some((p) => p.kind === 'chimney_pair')).toBe(true);
    expect(tm.hydroSkipLengthM).toBeGreaterThanOrEqual(12);
    const super1 = tm.pieces.find((p) => p.id === 'tm_super_ledge_1')!;
    const super2 = tm.pieces.find((p) => p.id === 'tm_super_ledge_2')!;
    const superGapM = Math.abs(super1.z - super2.z) - (super1.depth + super2.depth) * 0.5;
    expect(superGapM).toBeGreaterThanOrEqual(9.5);
    expect(superGapM).toBeLessThan(computeFlatSprintJumpReachM(tm.gravityMs2));

    // Verify shallow water depth directly on TerrainField across >= 12m
    const tfP = new TerrainField(getTerrainPreset(tm.biome));
    let shallowMeters = 0;
    for (let z = -296; z >= -328; z -= 1) {
      const depth = tfP.waterHeightAt(378, z) - tfP.heightAt(378, z);
      if (depth >= 0.05 && depth <= 2.2) shallowMeters += 1;
    }
    expect(shallowMeters).toBeGreaterThanOrEqual(12);

    // 3. Orion (roche_slingshot): +35% low-G wall-run chains, double-vault arcs, twilight cues
    const ori = getParkourCourseA('roche_slingshot')!;
    expect(ori.wallRunBonusMult).toBeCloseTo(1.35, 2);
    expect(ori.pieces.filter((p) => p.kind === 'wall' || p.kind === 'ice_wall').length).toBeGreaterThanOrEqual(3);
    expect(ori.pieces.filter((p) => p.kind === 'vault_rail' || p.kind === 'vault_block').length).toBeGreaterThanOrEqual(4);

    // 4. Sahara (grand_harmonic): high-G punchy ledges (NO impossible gaps), chimney_pair, >= 25° dune slide, springboards
    const gh = getParkourCourseA('grand_harmonic')!;
    const ghReach = computeFlatSprintJumpReachM(gh.gravityMs2);
    expect(gh.maxGapReachM).toBeCloseTo(ghReach, 2);
    expect(gh.slideTargetSpeedMs).toBeGreaterThanOrEqual(14);
    expect(gh.pieces.some((p) => p.kind === 'chimney_pair')).toBe(true);
    expect(gh.pieces.filter((p) => p.kind === 'springboard').length).toBeGreaterThanOrEqual(2);

    const punch1 = gh.pieces.find((p) => p.id === 'gh_punch_ledge_1')!;
    const punch2 = gh.pieces.find((p) => p.id === 'gh_punch_ledge_2')!;
    const punchGapM = Math.abs(punch1.z - punch2.z) - (punch1.depth + punch2.depth) * 0.5;
    expect(punchGapM).toBeGreaterThan(0);
    expect(punchGapM).toBeLessThan(ghReach - 2.0); // comfortable punchy high-G gap

    // Verify steep dune-crest downhill slope >= 20° on TerrainField
    const tfS = new TerrainField(getTerrainPreset(gh.biome));
    let maxSlopeDeg = 0;
    for (let z = 10; z >= -70; z -= 5) {
      const slopeDeg = Math.atan2(tfS.heightAt(340, z) - tfS.heightAt(340, z - 5), 5) * (180 / Math.PI);
      if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;
    }
    expect(maxSlopeDeg).toBeGreaterThanOrEqual(25);
  });

  it('allows a real 2-button stepParkour runnerbot to complete all 4 courses within 25s', () => {
    for (const course of PARKOUR_COURSES_A) {
      const res = runCourseWithSimpleBot(course, 25);
      expect(res.sawNaN, `${course.world} produced NaN`).toBe(false);
      expect(res.finished, `${course.world} did not finish (${res.wpIdx}/${res.totalWps} in ${res.elapsed.toFixed(2)}s)`).toBe(true);
      expect(res.elapsed).toBeLessThanOrEqual(25);
      expect(res.peakHorizSpeed).toBeGreaterThanOrEqual(11.5);
      expect(res.verbs.size).toBeGreaterThanOrEqual(2);

      if (course.world === 'calibration') {
        expect(res.verbs.has('snow_cushion')).toBe(true);
        expect(res.snowImpactVy).toBeLessThanOrEqual(ROLL_TRIGGER_VY);
      } else if (course.world === 'twin_mirrors') {
        expect(res.maxWaterDist).toBeGreaterThanOrEqual(12);
      } else if (course.world === 'grand_harmonic') {
        expect(res.verbs.has('slide')).toBe(true);
      }
    }
  });

  it('provides >= 2 grounded mini-parkour pieces within <= 35m of Aurelia and Orion parkour secrets', () => {
    expect(getSecretApproachPiecesA('twin_mirrors')).toEqual([]);
    expect(getSecretApproachPiecesA('grand_harmonic')).toEqual([]);

    const secretsA = SECRET_SITES.filter(
      (s) => s.claimMode === 'parkour' && (s.worldId === 'calibration' || s.worldId === 'roche_slingshot'),
    );
    expect(secretsA.map((s) => s.id).sort()).toEqual([
      'aurelia_glacier_chime',
      'orion_perigee_prism',
    ]);

    for (const secret of secretsA) {
      const course = getParkourCourseA(secret.worldId)!;
      const tf = new TerrainField(getTerrainPreset(course.biome));
      const mainIds = new Set(course.pieces.map((p) => p.id));
      const pieces = getSecretApproachPiecesA(secret.worldId, tf);

      expect(pieces.length, `${secret.id} piece count`).toBeGreaterThanOrEqual(3);
      const nearPieces = pieces.filter(
        (p) => Math.hypot(p.x - secret.pos.x, p.z - secret.pos.z) <= 35,
      );
      expect(nearPieces.length, `${secret.id} pieces within 35m`).toBeGreaterThanOrEqual(3);

      if (secret.worldId === 'calibration') {
        const cal = getParkourCourseA('calibration')!;
        const deckFin = cal.pieces.find((p) => p.id === 'cal_deck_finish')!;
        const climbWall = cal.pieces.find((p) => p.id === 'cal_climb_wall')!;
        expect(climbWall, 'cal_climb_wall exists').toBeDefined();
        expect(climbWall.deckY - deckFin.deckY).toBeLessThanOrEqual(3.6);
        const takeoffDeck = pieces.find((p) => p.id === 'sec_cal_chime_approach_deck')!;
        expect(takeoffDeck, 'sec_cal_chime_approach_deck exists').toBeDefined();
        expect(takeoffDeck.x - takeoffDeck.depth * 0.5).toBeLessThanOrEqual(-722);
        expect(takeoffDeck.x + takeoffDeck.depth * 0.5).toBeGreaterThanOrEqual(-711);
      }

      const seenIds = new Set<string>();
      for (const p of pieces) {
        expect(mainIds.has(p.id), `${p.id} must not collide with main course`).toBe(false);
        expect(seenIds.has(p.id), `duplicate secret piece id ${p.id}`).toBe(false);
        seenIds.add(p.id);
        expect(Math.abs(p.x)).toBeLessThan(1200);
        expect(Math.abs(p.z + 250)).toBeLessThan(1200);

        const corners = rotateCorners(p.x, p.z, p.width, p.depth, p.yaw);
        const ch = corners.map(([cx, cz]) => tf.heightAt(cx, cz));
        const cw = corners.map(([cx, cz]) => tf.waterHeightAt(cx, cz));
        const hc = tf.heightAt(p.x, p.z);
        const wc = tf.waterHeightAt(p.x, p.z);
        const minTerrain = Math.min(...ch, hc);
        const maxTerrain = Math.max(...ch, hc);
        const maxWater = Math.max(...cw, wc);
        const maxSupport = maxWater > -500 ? Math.max(maxTerrain, maxWater) : maxTerrain;

        expect(Number.isFinite(p.deckY) && Number.isFinite(p.foundationBottomY)).toBe(true);
        expect(maxWater <= -500 || minTerrain > maxWater, `${p.id} must stay dry (not drowned)`).toBe(true);
        expect(p.deckY, `${p.id} deckY >= maxSupport (not buried)`).toBeGreaterThanOrEqual(maxSupport - 1e-6);
        expect(p.foundationBottomY, `${p.id} foundationBottomY <= minTerrain - 3.0 (not floating)`).toBeLessThanOrEqual(
          minTerrain - FOUNDATION_EMBED_DEPTH_M + 1e-6,
        );
      }
    }
  });
});
