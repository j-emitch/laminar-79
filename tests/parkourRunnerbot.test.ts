import { describe, expect, it } from 'vitest';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import { PARKOUR_FIXED_DT } from '../src/sim/parkourEngine';
import {
  auditParkourCourse,
  formatRunnerbotSummary,
  getAllParkourCourses,
  getParkourCourseById,
  getParkourCourseByWorld,
  runCourseWithBot,
  type ParkourCourse,
  type RunnerbotResult,
} from '../src/sim/parkourRunnerbot';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';

describe('parkourRunnerbot — unified 8-world catalog & headless physics verification', () => {
  const allCourses = getAllParkourCourses();

  it('exposes all 8 FlightWorld courses through the unified catalog barrel', () => {
    expect(allCourses).toHaveLength(8);

    const worlds = new Set(allCourses.map((c) => c.world));
    const ids = new Set(allCourses.map((c) => c.id));
    expect(worlds.size).toBe(8);
    expect(ids.size).toBe(8);

    for (const world of FLIGHT_WORLDS) {
      expect(worlds.has(world), `missing course for world "${world}"`).toBe(true);
      const byWorld = getParkourCourseByWorld(world);
      expect(byWorld).toBeDefined();
      expect(byWorld!.world).toBe(world);
      expect(getParkourCourseById(byWorld!.id)).toBeDefined();
    }
  });

  it('audits geometry invariants (length >= 120m, >= 6 pieces, zero floating, zero buried, finite)', () => {
    for (const course of allCourses) {
      const report = auditParkourCourse(course);
      expect(report.lengthOk, `${course.world}: lengthM=${report.lengthM}`).toBe(true);
      expect(report.pieceCountOk, `${course.world}: pieces=${report.pieceCount}`).toBe(true);
      expect(report.zeroFloatingOk, `${course.world}: floating=${report.floatingPieces.join(',')}`).toBe(true);
      expect(report.zeroBuriedOk, `${course.world}: buried=${report.buriedPieces.join(',')}`).toBe(true);
      expect(report.finiteOk, `${course.world}: invalid=${report.invalidNumberPieces.join(',')}`).toBe(true);
      expect(report.passed).toBe(true);
    }
  });

  it('detects floating, buried, short, and NaN courses in auditParkourCourse()', () => {
    const basePiece = resolveCoursePiece(
      {
        id: 'ok_block',
        kind: 'vault_block',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: 0,
        width: 2,
        depth: 1.5,
      },
      () => 10,
      () => 12,
    );

    const floating = { ...basePiece, id: 'floating', foundationBottomY: 8.0 };
    const buried = { ...basePiece, id: 'buried', deckY: 11.5 };
    const nanPiece = { ...basePiece, id: 'nan_piece', deckY: Number.NaN };

    const badCourse: ParkourCourse = {
      id: 'bad_course',
      name: 'Bad Course',
      world: 'calibration',
      biome: 'aurelia_mesa',
      gravityMs2: 9.81,
      startPos: { x: 0, y: 10, z: 10 },
      startYaw: 0,
      finishPos: { x: 0, y: 10, z: -20 },
      finishRadius: 3,
      lengthM: 30,
      pieces: [floating, buried, nanPiece],
      waypoints: [{ x: 0, y: 10, z: -20 }],
    };

    const report = auditParkourCourse(badCourse);
    expect(report.passed).toBe(false);
    expect(report.lengthOk).toBe(false);
    expect(report.pieceCountOk).toBe(false);
    expect(report.floatingPieces).toEqual(['floating']);
    expect(report.buriedPieces).toEqual(['buried']);
    expect(report.invalidNumberPieces).toEqual(['nan_piece']);
  });

  it('completes all 8 worlds via real stepParkour() 120 Hz physics in <= 24.5 s with 100% waypoints and signature verbs', () => {
    const results: RunnerbotResult[] = [];

    for (const course of allCourses) {
      const result = runCourseWithBot(course, PARKOUR_FIXED_DT, 24.5);
      results.push(result);

      expect(result.hadNaN, `${course.world}: NaN encountered (${result.failureReason})`).toBe(false);
      expect(
        result.deadEndDetected,
        `${course.world}: dead-end detected (${result.failureReason})`,
      ).toBe(false);
      expect(
        result.completed,
        `${course.world}: failed to finish (${result.failureReason}, dist=${result.distanceToFinishM.toFixed(1)}m, wp=${result.waypointsReached}/${result.totalWaypoints})`,
      ).toBe(true);
      expect(result.completionTimeSec).toBeGreaterThan(0);
      expect(result.completionTimeSec).toBeLessThanOrEqual(24.5);
      expect(
        result.waypointsReached,
        `${course.world}: missed waypoints (${result.waypointsReached}/${result.totalWaypoints})`,
      ).toBe(result.totalWaypoints);
      expect(result.peakHorizSpeedMs).toBeGreaterThan(0);
      expect(result.distanceTraveledM).toBeGreaterThanOrEqual(course.lengthM * 0.65);

      expect(
        result.distinctVerbs.includes('horiz_wall_run'),
        `${course.world}: expected horiz_wall_run, got [${result.distinctVerbs.join(',')}]`,
      ).toBe(true);

      if (course.world === 'twin_mirrors' || course.world === 'grand_harmonic') {
        expect(
          result.distinctVerbs.includes('wall_kick_180'),
          `${course.world}: expected wall_kick_180 on chimney course, got [${result.distinctVerbs.join(',')}]`,
        ).toBe(true);
      }

      if (
        course.world === 'borealis_fjord' ||
        course.world === 'grand_harmonic' ||
        course.world === 'vulcan_caldera'
      ) {
        expect(
          result.distinctVerbs.includes('slide'),
          `${course.world}: expected slide, got [${result.distinctVerbs.join(',')}]`,
        ).toBe(true);
      }
    }

    // Emit structured summary table for Wave B verification logs
    console.info(`\n[parkourRunnerbot 8-world summary]\n${formatRunnerbotSummary(results)}`);
    expect(results).toHaveLength(8);
  });
});
