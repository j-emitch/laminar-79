import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EYE_CLEARANCE_MARGIN_M,
  DEFAULT_LAB_THRESHOLDS,
  DEFAULT_NEAR_PLANE_M,
  LAB_REGIME_IDS,
  evaluateFirstPersonEyeClearance,
  runLocomotionLabReport,
  serializeLocomotionLabReport,
} from '../src/pilot/locomotionLab';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Animation & Locomotion Lab', () => {
  it('passes all 8 hard kinematic checks across all 14 regimes at 120 Hz', () => {
    const report = runLocomotionLabReport();

    if (!report.passed) {
      // Surface exact failures immediately if any real module regresses.
      console.error('LocomotionLab failures:', JSON.stringify(report.failures, null, 2));
    }

    expect(report.schemaVersion).toBe('1.0.0');
    expect(report.labName).toBe('laminar-79-locomotion-lab');
    expect(report.passed).toBe(true);
    expect(report.score).toBe(100);
    expect(report.failures).toHaveLength(0);
    expect(report.romViolations).toHaveLength(0);

    // Every single required regime is evaluated and passes.
    expect(report.regimes.map((r) => r.id)).toEqual([...LAB_REGIME_IDS]);
    for (const r of report.regimes) {
      expect(r.passed).toBe(true);
      expect(r.sampleCount).toBeGreaterThanOrEqual(48);
      expect(r.nanCount).toBe(0);
      expect(r.romViolationCount).toBe(0);
      expect(r.maxBoneLengthErrorM).toBeLessThanOrEqual(0.001);
      if (r.checks.footSlide.limit > 0 && (r.id === 'walk' || r.id === 'jog' || r.id === 'sprint' || r.id === 'crouch' || r.id === 'wade' || r.id === 'turn_pivot' || r.id === 'wall_run_l' || r.id === 'wall_run_r' || r.id === 'wall_climb')) {
        expect(r.maxFootSlideM).toBeLessThan(0.015);
        expect(r.maxSkateSpeedMs).toBeLessThan(0.35);
      }
      if (r.id === 'walk' || r.id === 'jog' || r.id === 'sprint' || r.id === 'crouch' || r.id === 'slide' || r.id === 'skill_roll' || r.id === 'wade' || r.id === 'turn_pivot') {
        expect(r.maxGroundedSoleGapM).toBeLessThanOrEqual(0.04);
      }
      if (r.isCyclic) {
        expect(r.c1PosError).toBeLessThanOrEqual(DEFAULT_LAB_THRESHOLDS.c1PosTolerance);
        expect(r.c1DerivError).toBeLessThanOrEqual(DEFAULT_LAB_THRESHOLDS.c1DerivTolerance);
      }
    }

    // Aggregates summary
    expect(report.aggregates.maxFootSlideM).toBeLessThan(0.015);
    expect(report.aggregates.maxSkateSpeedMs).toBeLessThan(0.35);
    expect(report.aggregates.maxGroundedSoleGapM).toBeLessThanOrEqual(0.04);
    expect(report.aggregates.maxBoneLengthErrorM).toBeLessThanOrEqual(0.001);
    expect(report.aggregates.totalRomViolations).toBe(0);

    // Secondary physics under 35 m/s gust + 12 m/s drop impulse
    expect(report.secondaryPhysics.passed).toBe(true);
    expect(report.secondaryPhysics.allFinite).toBe(true);
    expect(report.secondaryPhysics.gustWindMs).toBeCloseTo(35, 0);
    expect(report.secondaryPhysics.dropImpulseMs).toBe(12);
    expect(report.secondaryPhysics.maxO2EndpointErrorM).toBeLessThanOrEqual(0.002);
    expect(report.secondaryPhysics.gravityDroopOrdered).toBe(true);
    expect(report.secondaryPhysics.chains).toHaveLength(5);

    // 1P eye clearance > nearPlane + 0.04 m across [-82°, +82°]
    expect(report.eyeClearance.passed).toBe(true);
    expect(report.eyeClearance.pitchMinDeg).toBe(-82);
    expect(report.eyeClearance.pitchMaxDeg).toBe(82);
    expect(report.eyeClearance.minClearanceM).toBeGreaterThan(
      DEFAULT_NEAR_PLANE_M + DEFAULT_EYE_CLEARANCE_MARGIN_M
    );

    // Expressive physicality checks
    expect(report.expressive.passed).toBe(true);
    expect(report.expressive.pivotTriggered).toBe(true);
    expect(report.expressive.slopeBraceTriggered).toBe(true);
    expect(report.expressive.visorShieldTriggered).toBe(true);
    expect(report.expressive.coldShiverTriggered).toBe(true);
    expect(report.expressive.landingSquatScaledWithGravity).toBe(true);
    expect(report.expressive.slopePelvisDropVerified).toBe(true);
  });

  it('produces byte-identical deterministic JSON scorecards consumable by Playwright/Blind Graders', () => {
    const r1 = runLocomotionLabReport();
    const r2 = runLocomotionLabReport();
    const s1 = serializeLocomotionLabReport(r1);
    const s2 = serializeLocomotionLabReport(r2);
    expect(s1).toBe(s2);

    const parsed = JSON.parse(s1);
    expect(parsed.passed).toBe(true);
    expect(parsed.summary.totalRegimes).toBe(14);
    expect(parsed.summary.passedRegimes).toBe(14);
    expect(parsed.summary.failedChecks).toBe(0);
    expect(Array.isArray(parsed.eyeClearance.samples)).toBe(true);
    expect(parsed.eyeClearance.samples.length).toBe(83); // -82..+82 step 2
  });

  it('passes across Pelagia (0.57g), Aurelia (1.0g), and Sahara (1.28g) gravity tiers', () => {
    for (const g of [5.6, 9.81, 12.6]) {
      const report = runLocomotionLabReport({
        gravityMs2: g,
        regimes: ['walk', 'jog', 'sprint', 'crouch', 'wade'],
      });
      if (!report.passed) {
        console.error(`Gravity ${g} failures:`, JSON.stringify(report.failures, null, 2));
      }
      expect(report.passed).toBe(true);
    }
  });

  it('detects injected foot-slide, bone-stretch, ROM hyperextension, snap spikes, and NaN faults', () => {
    // 1. Foot-slide + skate-speed fault
    const slideReport = runLocomotionLabReport({
      regimes: ['walk'],
      footPinModifier: (_r, side, frameIdx, pin) => {
        if (side === 'left' && pin.isPinned && frameIdx > 5 && frameIdx < 20) {
          pin.worldPos.z -= (frameIdx - 5) * 0.008;
        }
      },
    });
    expect(slideReport.passed).toBe(false);
    expect(slideReport.regimes[0].checks.footSlide.passed).toBe(false);
    expect(slideReport.regimes[0].checks.skateSpeed.passed).toBe(false);

    // 2. Bone-length conservation fault (> 1 mm)
    const boneReport = runLocomotionLabReport({
      regimes: ['walk'],
      ikResultModifier: (_r, limb, frameIdx, res) => {
        if (limb === 'leftLeg' && frameIdx === 10) {
          res.upperLenActual += 0.015;
        }
      },
    });
    expect(boneReport.passed).toBe(false);
    expect(boneReport.regimes[0].checks.boneLength.passed).toBe(false);

    // 3. Knee hyperextension ROM fault
    const romReport = runLocomotionLabReport({
      regimes: ['walk'],
      ikResultModifier: (_r, limb, frameIdx, res) => {
        if (limb === 'rightLeg' && frameIdx === 12) {
          res.midFlexionRad = -0.25;
        }
      },
    });
    expect(romReport.passed).toBe(false);
    expect(romReport.regimes[0].checks.romCompliance.passed).toBe(false);
    expect(romReport.romViolations.length).toBeGreaterThanOrEqual(1);
    expect(romReport.romViolations[0].joint).toBe('kneeR');

    // 4. Angular-velocity snap spike fault
    const snapReport = runLocomotionLabReport({
      regimes: ['walk'],
      ikResultModifier: (_r, limb, frameIdx, res) => {
        if (limb === 'leftArm' && frameIdx === 15) {
          res.midFlexionRad = 1.8;
        }
      },
    });
    expect(snapReport.passed).toBe(false);
    expect(snapReport.regimes[0].checks.angularVelocity.passed).toBe(false);

    // 5. NaN fault
    const nanReport = runLocomotionLabReport({
      regimes: ['walk'],
      gaitFrameModifier: (_r, frameIdx, frame) => {
        if (frameIdx === 3) {
          frame.pelvisYawRad = Number.NaN;
        }
      },
    });
    expect(nanReport.passed).toBe(false);
    expect(nanReport.regimes[0].checks.finiteOutputs.passed).toBe(false);
  });

  it('detects 1P eye-to-body near-plane clipping violations honestly', () => {
    // Realistic camera clears > 0.12 m across full [-82°, +82°]
    const clean = evaluateFirstPersonEyeClearance(0.08, 0.04, -82, 82);
    expect(clean.passed).toBe(true);
    expect(clean.minClearanceM).toBeGreaterThan(0.12);

    // Deliberately dropping eye straight into neck collar must FAIL
    const clipped = evaluateFirstPersonEyeClearance(
      0.08,
      0.04,
      -82,
      82,
      2,
      { x: 0, y: 0.01, z: -0.02 },
      0
    );
    expect(clipped.passed).toBe(false);
    expect(clipped.minClearanceM).toBeLessThanOrEqual(0.12);

    // Inflating near plane beyond physical clearance must also FAIL
    const hugeNear = runLocomotionLabReport({
      regimes: ['walk'],
      nearPlaneM: 0.35,
    });
    expect(hugeNear.passed).toBe(false);
    expect(hugeNear.eyeClearance.passed).toBe(false);
  });

  it('keeps locomotionLab.ts pure TypeScript (zero Three.js, DOM, Math.random, or Date.now)', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pilot', 'locomotionLab.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]three(?:\/|['"])/);
    expect(src).not.toMatch(/\b(document|window|HTMLElement|Math\.random|Date\.now|performance\.now)\b/);
  });
});
