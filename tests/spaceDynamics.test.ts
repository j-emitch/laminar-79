import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { ChorusFlight } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { CRAFT_SPECS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { qClone, qFromAxisAngle, qMul } from '../src/sim/math';
import {
  computeCurvedHorizonParams,
  computeHighAltMachAssist,
  computeMaxQEnvelope,
  computeReentryForces,
  createCloudPunchThroughState,
  createCurvedHorizonParams,
  createHighAltMachAssistResult,
  createMachBoomDetectorState,
  createMaxQEnvelopeResult,
  createReentryForcesResult,
  createVhfPlasmaBlackoutState,
  DEFAULT_PLANET_RADIUS_M,
  DEFAULT_SCALE_HEIGHT_M,
  MACH_BOOM_MIN_RHO,
  resetCloudPunchThroughState,
  resetMachBoomDetectorState,
  resetVhfPlasmaBlackoutState,
  stepCloudPunchThrough,
  stepMachBoomDetector,
  stepVhfPlasmaBlackout,
} from '../src/sim/spaceDynamics';

describe('D8 spaceDynamics pure-TS physics helpers', () => {
  describe('stepMachBoomDetector', () => {
    it('emits sonicBoomCrossedThisTick once when crossing >= 1.0 in air and enforces < 0.94 hysteresis', () => {
      const s = createMachBoomDetectorState();

      // Subsonic approach -> no boom
      stepMachBoomDetector(s, 0.88, 0.65);
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(s.boomCount).toBe(0);
      expect(s.armed).toBe(true);

      // Cross Mach 1.0 upward in air -> single boom!
      stepMachBoomDetector(s, 1.01, 0.55);
      expect(s.sonicBoomCrossedThisTick).toBe(true);
      expect(s.supersonic).toBe(true);
      expect(s.armed).toBe(false);
      expect(s.boomCount).toBe(1);
      expect(s.boomStrength).toBeGreaterThan(0.5);

      // Staying supersonic does not re-emit
      stepMachBoomDetector(s, 1.15, 0.5);
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(s.boomStrength).toBe(0);

      // Dip into hysteresis band [0.94, 1.0) -> remains disarmed, no chatter boom on re-cross!
      stepMachBoomDetector(s, 0.95, 0.5);
      expect(s.armed).toBe(false);
      expect(s.supersonic).toBe(false);

      stepMachBoomDetector(s, 0.94, 0.5);
      expect(s.armed).toBe(false);

      stepMachBoomDetector(s, 1.03, 0.5);
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(s.boomCount).toBe(1);

      // Dip strictly below 0.94 -> re-arms, then crossing >= 1.0 emits second boom
      stepMachBoomDetector(s, 0.93, 0.5);
      expect(s.armed).toBe(true);

      stepMachBoomDetector(s, 1.0, 0.45);
      expect(s.sonicBoomCrossedThisTick).toBe(true);
      expect(s.boomCount).toBe(2);

      // Reset returns clean armed initial state
      resetMachBoomDetectorState(s);
      expect(s.armed).toBe(true);
      expect(s.boomCount).toBe(0);
      expect(s.prevMach).toBe(0);
    });

    it('suppresses sonic booms in vacuum (rho <= 0.02) and booms when entering dense air while supersonic', () => {
      const s = createMachBoomDetectorState();

      stepMachBoomDetector(s, 0.8, 0.004);
      stepMachBoomDetector(s, 1.25, 0.02); // Exact threshold is suppressed (> 0.02 required)
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(s.supersonic).toBe(false);
      expect(s.boomCount).toBe(0);

      stepMachBoomDetector(s, 1.4, 0.0);
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(s.boomCount).toBe(0);

      // Descending into sensible air while supersonic produces reentry boom once
      stepMachBoomDetector(s, 1.2, MACH_BOOM_MIN_RHO + 0.05);
      expect(s.sonicBoomCrossedThisTick).toBe(true);
      expect(s.boomCount).toBe(1);

      // Leaving to vacuum and re-entering dense air without slowing < 0.94 does not chatter
      stepMachBoomDetector(s, 1.2, 0.005);
      stepMachBoomDetector(s, 1.2, 0.4);
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(s.boomCount).toBe(1);
    });

    it('handles NaN / negative inputs safely', () => {
      const s = createMachBoomDetectorState();
      stepMachBoomDetector(s, Number.NaN, Number.POSITIVE_INFINITY);
      expect(s.sonicBoomCrossedThisTick).toBe(false);
      expect(Number.isFinite(s.prevMach)).toBe(true);
      expect(Number.isFinite(s.boomStrength)).toBe(true);
    });
  });

  describe('computeHighAltMachAssist', () => {
    it('leaves low-altitude flight strictly untouched even with boost, Chronos-X, or fast dive', () => {
      const out = createHighAltMachAssistResult();
      const res = computeHighAltMachAssist(240, 1200, true, true, -70, out);
      expect(res).toBe(out);
      expect(res.active).toBe(false);
      expect(res.regime).toBe('NONE');
      expect(res.assistFactor).toBe(0);
      expect(res.extraAccelMs2).toBe(0);
      expect(res.waveDragScale).toBe(1);
      expect(res.targetSpeedMs).toBe(0);

      // Boundary at exact 0.55 * karman with climb boost stays inactive
      const edge = computeHighAltMachAssist(660, 1200, true, false, 15);
      expect(edge.active).toBe(false);
      expect(edge.extraAccelMs2).toBe(0);
    });

    it('engages climb boost (> 0.55 * karman), Chronos-X shock dive, and steep reentry in 295–330 m/s band', () => {
      const climb = computeHighAltMachAssist(960, 1200, true, false, 18);
      expect(climb.active).toBe(true);
      expect(climb.regime).toBe('CLIMB_BOOST');
      expect(climb.extraAccelMs2).toBeGreaterThan(20);
      expect(climb.waveDragScale).toBeLessThan(0.5);
      expect(climb.targetSpeedMs).toBeGreaterThanOrEqual(295);
      expect(climb.targetSpeedMs).toBeLessThanOrEqual(330);

      const chronosDive = computeHighAltMachAssist(780, 1200, false, true, -48);
      expect(chronosDive.active).toBe(true);
      expect(chronosDive.regime).toBe('CHRONOS_DIVE');
      expect(chronosDive.targetSpeedMs).toBeGreaterThanOrEqual(295);
      expect(chronosDive.targetSpeedMs).toBeLessThanOrEqual(330);

      const steepReentry = computeHighAltMachAssist(1020, 1200, false, false, -60);
      expect(steepReentry.active).toBe(true);
      expect(steepReentry.regime).toBe('STEEP_REENTRY');
      expect(steepReentry.targetSpeedMs).toBeGreaterThanOrEqual(295);
      expect(steepReentry.targetSpeedMs).toBeLessThanOrEqual(330);

      const steepWithSpeed = computeHighAltMachAssist(1020, 1200, false, false, -60, undefined, 180);
      expect(steepWithSpeed.active).toBe(true);
      expect(steepWithSpeed.regime).toBe('STEEP_REENTRY');
      expect(steepWithSpeed.targetSpeedMs).toBeGreaterThanOrEqual(295);
      expect(steepWithSpeed.targetSpeedMs).toBeLessThanOrEqual(330);
    });

    it('never triggers STEEP_REENTRY during <= 0.55 * karman dives or subsonic high-altitude descents', () => {
      // Unconscious climb/descent trace peak (0.475 * karman, subsonic vy/speed)
      const unconscious = computeHighAltMachAssist(570.4, 1200, false, false, -45, undefined, 95);
      expect(unconscious.active).toBe(false);
      expect(unconscious.regime).toBe('NONE');
      expect(unconscious.extraAccelMs2).toBe(0);
      expect(unconscious.waveDragScale).toBe(1);

      // Even supersonic steep dive at 0.55 * karman or exact 0.60 * karman boundary stays inactive
      const below60 = computeHighAltMachAssist(660, 1200, false, false, -60, undefined, 180);
      expect(below60.active).toBe(false);
      expect(below60.regime).toBe('NONE');

      const edge60 = computeHighAltMachAssist(720, 1200, false, false, -60, undefined, 180);
      expect(edge60.active).toBe(false);
      expect(edge60.extraAccelMs2).toBe(0);

      // High-altitude subsonic dive (< 110 m/s) stays inactive when speedMs is passed
      const subsonicHigh = computeHighAltMachAssist(1020, 1200, false, false, -60, undefined, 95);
      expect(subsonicHigh.active).toBe(false);
      expect(subsonicHigh.regime).toBe('NONE');
      expect(subsonicHigh.extraAccelMs2).toBe(0);
      expect(subsonicHigh.waveDragScale).toBe(1);

      const speedEdge = computeHighAltMachAssist(1020, 1200, false, false, -60, undefined, 110);
      expect(speedEdge.active).toBe(false);
      expect(speedEdge.extraAccelMs2).toBe(0);

      // NaN speedMs stays safely inactive
      const nanSpeed = computeHighAltMachAssist(1020, 1200, false, false, -60, undefined, Number.NaN);
      expect(nanSpeed.active).toBe(false);
    });
  });

  describe('computeMaxQEnvelope', () => {
    it('normalizes dynamic pressure to 0..1.5 and scales rumble and condensation collar', () => {
      const out = createMaxQEnvelopeResult();
      const calm = computeMaxQEnvelope(4000, 14500, out);
      expect(calm).toBe(out);
      expect(calm.normalizedLoad).toBeCloseTo(4000 / 14500, 5);
      expect(calm.structuralRumble).toBe(0);
      expect(calm.condensationCollar).toBe(0);
      expect(calm.overstressed).toBe(false);

      const peak = computeMaxQEnvelope(14500, 14500);
      expect(peak.normalizedLoad).toBeCloseTo(1.0, 5);
      expect(peak.structuralRumble).toBeGreaterThan(0.5);
      expect(peak.condensationCollar).toBeCloseTo(1.0, 3);
      expect(peak.overstressed).toBe(false);

      const extreme = computeMaxQEnvelope(30000, 14500);
      expect(extreme.normalizedLoad).toBe(1.5);
      expect(extreme.structuralRumble).toBe(1);
      expect(extreme.condensationCollar).toBeGreaterThan(0.75);
      expect(extreme.overstressed).toBe(true);
    });
  });

  describe('computeReentryForces', () => {
    it('strictly zeroes all forces when isChorus is true', () => {
      const out = createReentryForcesResult();
      const res = computeReentryForces(-65, 220, 0.9, 0, 0.95, true, out);
      expect(res).toBe(out);
      expect(res.dragSurgeAccel).toBe(0);
      expect(res.skipLiftAccel).toBe(0);
      expect(res.heatDelta).toBe(0);
      expect(res.gLoadHint).toBe(0);
    });

    it('produces 4–6G braking surge during STEEP entry', () => {
      const steep = computeReentryForces(-55, 190, 0.6, 0, 0.72, false);
      expect(steep.gLoadHint).toBeGreaterThanOrEqual(4.0);
      expect(steep.gLoadHint).toBeLessThanOrEqual(6.0);
      expect(steep.dragSurgeAccel).toBeGreaterThan(steep.skipLiftAccel * 5);
      expect(steep.heatDelta).toBeGreaterThan(0.2);

      // High-heat STEEP corridor (heat > 0.58 && vy < -20)
      const hotSteep = computeReentryForces(-25, 175, 0.55, 0, 0.75, false);
      expect(hotSteep.gLoadHint).toBeGreaterThanOrEqual(4.0);
      expect(hotSteep.gLoadHint).toBeLessThanOrEqual(6.0);

      // Extreme plunge remains bounded <= 6G
      const extreme = computeReentryForces(-95, 340, 1.225, 0, 1.0, false);
      expect(extreme.gLoadHint).toBeGreaterThanOrEqual(4.0);
      expect(extreme.gLoadHint).toBeLessThanOrEqual(6.0);
    });

    it('produces Apollo-style bank-modulated skip lift cushion during SHALLOW entry', () => {
      const level = computeReentryForces(-4, 155, 0.4, 0, 0.35, false);
      const banked60 = computeReentryForces(-4, 155, 0.4, Math.PI / 3, 0.35, false);
      const knifeEdge = computeReentryForces(-4, 155, 0.4, Math.PI / 2, 0.35, false);

      expect(level.skipLiftAccel).toBeGreaterThan(level.dragSurgeAccel);
      expect(banked60.skipLiftAccel).toBeCloseTo(level.skipLiftAccel * 0.5, 4);
      expect(knifeEdge.skipLiftAccel).toBeCloseTo(0, 6);
      expect(level.heatDelta).toBeLessThan(
        computeReentryForces(-55, 155, 0.4, 0, 0.35, false).heatDelta
      );
    });

    it('returns zero in vacuum, while climbing, or below real reentry heat/speed thresholds', () => {
      const vacuum = computeReentryForces(-60, 220, 0.0, 0, 0.8, false);
      expect(vacuum.dragSurgeAccel).toBe(0);
      expect(vacuum.skipLiftAccel).toBe(0);
      expect(vacuum.heatDelta).toBe(0);
      expect(vacuum.gLoadHint).toBe(0);

      const climb = computeReentryForces(15, 220, 0.8, 0, 0.5, false);
      expect(climb.dragSurgeAccel).toBe(0);
      expect(climb.skipLiftAccel).toBe(0);
      expect(climb.heatDelta).toBe(0);
      expect(climb.gLoadHint).toBe(0);

      // Exact loadContinuity.test.ts:248 unconscious-dive regime (heat=0.012..0.066, speed=74..95)
      for (const [vy, speed, heat] of [
        [-45, 74.9, 0.012],
        [-50, 85.0, 0.04],
        [-55, 95.2, 0.066],
      ] as const) {
        const subsonic = computeReentryForces(vy, speed, 0.9, 0, heat, false);
        expect(subsonic.dragSurgeAccel).toBe(0);
        expect(subsonic.skipLiftAccel).toBe(0);
        expect(subsonic.heatDelta).toBe(0);
        expect(subsonic.gLoadHint).toBe(0);
      }

      // High-speed low-heat steep dive (< 0.15) stays strictly zero
      const lowHeatSteep = computeReentryForces(-55, 220, 0.7, 0, 0.14, false);
      expect(lowHeatSteep.dragSurgeAccel).toBe(0);
      expect(lowHeatSteep.skipLiftAccel).toBe(0);
      expect(lowHeatSteep.heatDelta).toBe(0);
      expect(lowHeatSteep.gLoadHint).toBe(0);

      // High-heat sub-95 m/s dive stays strictly zero
      const slowHot = computeReentryForces(-55, 90, 0.7, 0, 0.85, false);
      expect(slowHot.dragSurgeAccel).toBe(0);
      expect(slowHot.skipLiftAccel).toBe(0);
      expect(slowHot.heatDelta).toBe(0);
      expect(slowHot.gLoadHint).toBe(0);

      // Widened speedRamp [95, 115] ramps smoothly above 95 m/s and saturates at 115 m/s
      const rampMid = computeReentryForces(-55, 105, 0.7, 0, 0.85, false);
      expect(rampMid.dragSurgeAccel).toBeGreaterThan(0);
      expect(rampMid.gLoadHint).toBeLessThan(4.0);

      // Widened steepHeatBlend [14, 20] holds STEEP cleanly at vy=-20 and blends across -14..-20
      const steepVy14 = computeReentryForces(-14, 130, 0.7, 0, 0.85, false);
      const steepVy17 = computeReentryForces(-17, 130, 0.7, 0, 0.85, false);
      const steepVy20 = computeReentryForces(-20, 130, 0.7, 0, 0.85, false);
      expect(steepVy17.gLoadHint).toBeGreaterThan(steepVy14.gLoadHint);
      expect(steepVy20.gLoadHint).toBeGreaterThanOrEqual(4.0);
      expect(steepVy20.gLoadHint).toBeLessThanOrEqual(5.8);

      // Steep plunge right at (heat=0.35, speed=115, vy=-45) still delivers crisp 4–6G braking surge
      const crispSteep = computeReentryForces(-45, 115, 0.6, 0, 0.35, false);
      expect(crispSteep.gLoadHint).toBeGreaterThanOrEqual(4.0);
      expect(crispSteep.gLoadHint).toBeLessThanOrEqual(6.0);
      expect(crispSteep.dragSurgeAccel).toBeGreaterThan(39);
      expect(crispSteep.heatDelta).toBeGreaterThan(0.1);
    });

    it('delivers smooth independent skipLiftAccel for shallow bank=0 skips at speed >= 95 && heatFactor >= 0.10', () => {
      // At exact onset boundaries, outputs start smoothly at zero
      const heatEdge = computeReentryForces(-4, 140, 0.5, 0, 0.10, false);
      expect(heatEdge.skipLiftAccel).toBe(0);
      expect(heatEdge.dragSurgeAccel).toBe(0);

      const speedEdge = computeReentryForces(-4, 95, 0.5, 0, 0.25, false);
      expect(speedEdge.skipLiftAccel).toBe(0);
      expect(speedEdge.dragSurgeAccel).toBe(0);

      // In [0.10, 0.15) shallow bank=0 skip regime, skipLiftAccel fires while drag/heat remain strictly zero
      const shallowSkipOnly = computeReentryForces(-4, 140, 0.5, 0, 0.12, false);
      expect(shallowSkipOnly.dragSurgeAccel).toBe(0);
      expect(shallowSkipOnly.heatDelta).toBe(0);
      expect(shallowSkipOnly.skipLiftAccel).toBeGreaterThan(0);
      expect(shallowSkipOnly.gLoadHint).toBeGreaterThan(0);

      const bankedKnife = computeReentryForces(-4, 140, 0.5, Math.PI / 2, 0.12, false);
      expect(bankedKnife.skipLiftAccel).toBeCloseTo(0, 6);
      expect(bankedKnife.dragSurgeAccel).toBe(0);
      expect(bankedKnife.gLoadHint).toBeCloseTo(0, 6);

      // At heat=0.15 drag/heat begin smoothly at 0 while shallow skipLiftAccel remains continuous
      const dragOnset = computeReentryForces(-4, 140, 0.5, 0, 0.15, false);
      expect(dragOnset.dragSurgeAccel).toBe(0);
      expect(dragOnset.heatDelta).toBe(0);
      expect(dragOnset.skipLiftAccel).toBeGreaterThan(shallowSkipOnly.skipLiftAccel);

      // Density-compensated Apollo lifting-body normalization targets 2.48 + 0.24*heat normal G,
      // keeps hypot(dragG, aeroNormalG + skipG) inside [2.3, 3.0]G across densities, and damps > 2.45G -> 0 at 3.30G.
      const unscaled = computeReentryForces(-4, 155, 0.4, 0, 0.35, false, undefined, 1.2);
      const scaled = computeReentryForces(-4, 155, 0.4, 0, 0.35, false, undefined, 2.5);
      const cappedHigh = computeReentryForces(-4, 155, 0.4, 0, 0.35, false, undefined, 3.4);
      const unscaledDragG = unscaled.dragSurgeAccel / 9.80665;
      const unscaledSkipG = unscaled.skipLiftAccel / 9.80665;
      const scaledSkipG = scaled.skipLiftAccel / 9.80665;
      expect(unscaledSkipG).toBeCloseTo(2.48 + 0.24 * 0.35 - 1.2, 4);
      expect(Math.hypot(unscaledDragG, 1.2 + unscaledSkipG)).toBeGreaterThanOrEqual(2.3);
      expect(Math.hypot(unscaledDragG, 1.2 + unscaledSkipG)).toBeLessThanOrEqual(3.0);
      expect(scaledSkipG).toBeLessThan(unscaledSkipG * 0.25);
      expect(scaledSkipG).toBeGreaterThan(0);
      expect(Math.hypot(scaled.dragSurgeAccel / 9.80665, 2.5 + scaledSkipG)).toBeGreaterThanOrEqual(2.3);
      expect(Math.hypot(scaled.dragSurgeAccel / 9.80665, 2.5 + scaledSkipG)).toBeLessThanOrEqual(3.0);
      expect(cappedHigh.skipLiftAccel).toBe(0);

      for (const heat of [0.25, 0.35, 0.50]) {
        for (const aeroN of [0.28, 0.85, 1.20, 1.75, 2.25, 2.45, 2.65, 2.80]) {
          const r = computeReentryForces(-4, 132, 0.85, 0, heat, false, undefined, aeroN);
          const felt = Math.hypot(r.dragSurgeAccel / 9.80665, aeroN + r.skipLiftAccel / 9.80665);
          expect(felt, `heat=${heat} aeroN=${aeroN}`).toBeGreaterThanOrEqual(2.3);
          expect(felt, `heat=${heat} aeroN=${aeroN}`).toBeLessThanOrEqual(3.0);
          expect(r.skipLiftAccel, `heat=${heat} aeroN=${aeroN} skip`).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('stepVhfPlasmaBlackout', () => {
    it('enforces >= 0.42 ON and < 0.30 OFF hysteresis and emits carrierReacquiredThisTick', () => {
      const s = createVhfPlasmaBlackoutState();

      stepVhfPlasmaBlackout(s, 0.41, false);
      expect(s.blackoutActive).toBe(false);
      expect(s.blackoutEnteredThisTick).toBe(false);
      expect(s.signalStrength).toBeGreaterThan(0.6);

      stepVhfPlasmaBlackout(s, 0.42, false);
      expect(s.blackoutActive).toBe(true);
      expect(s.blackoutEnteredThisTick).toBe(true);
      expect(s.carrierReacquiredThisTick).toBe(false);
      expect(s.signalStrength).toBe(0);
      expect(s.blackoutEvents).toBe(1);

      // Inside hysteresis window [0.30, 0.42) -> stays in blackout
      stepVhfPlasmaBlackout(s, 0.36, false);
      expect(s.blackoutActive).toBe(true);
      expect(s.blackoutEnteredThisTick).toBe(false);
      stepVhfPlasmaBlackout(s, 0.30, false);
      expect(s.blackoutActive).toBe(true);
      expect(s.carrierReacquiredThisTick).toBe(false);

      // Drops strictly below 0.30 -> clears and emits squelch pop edge!
      stepVhfPlasmaBlackout(s, 0.299, false);
      expect(s.blackoutActive).toBe(false);
      expect(s.carrierReacquiredThisTick).toBe(true);
      expect(s.signalStrength).toBe(1);

      // Next tick clears edge
      stepVhfPlasmaBlackout(s, 0.2, false);
      expect(s.carrierReacquiredThisTick).toBe(false);

      resetVhfPlasmaBlackoutState(s);
      expect(s.blackoutEvents).toBe(0);
    });

    it('is strictly disabled when isChorus is true', () => {
      const s = createVhfPlasmaBlackoutState();
      stepVhfPlasmaBlackout(s, 0.99, true);
      expect(s.blackoutActive).toBe(false);
      expect(s.blackoutEnteredThisTick).toBe(false);
      expect(s.carrierReacquiredThisTick).toBe(false);
      expect(s.signalStrength).toBe(1);
      expect(s.blackoutEvents).toBe(0);

      // Even if previously active, chorus bypasses silently with zero edge flags
      stepVhfPlasmaBlackout(s, 0.85, false);
      expect(s.blackoutActive).toBe(true);
      stepVhfPlasmaBlackout(s, 0.85, true);
      expect(s.blackoutActive).toBe(false);
      expect(s.carrierReacquiredThisTick).toBe(false);
      expect(s.signalStrength).toBe(1);
    });
  });

  describe('stepCloudPunchThrough', () => {
    it('detects base entry, top breakout with whiteout/moisture/impulse, and decays smoothly', () => {
      const s = createCloudPunchThroughState();

      // First tick initializes without fake spike
      stepCloudPunchThrough(s, 0.0, 340, 365, 570, 0.05);
      expect(s.initialized).toBe(true);
      expect(s.punchedInThisTick).toBe(false);
      expect(s.whiteoutBloom).toBe(0);

      // Punch into cloud base
      stepCloudPunchThrough(s, 0.65, 382, 365, 570, 0.05);
      expect(s.punchedInThisTick).toBe(true);
      expect(s.lastEvent).toBe('ENTER_BASE');
      expect(s.inCloudRate).toBeCloseTo(13, 3);
      expect(s.whiteoutBloom).toBeGreaterThan(0.4);
      expect(s.canopyMoistureBurst).toBeGreaterThan(0.6);

      // Cruise inside cloud -> no re-trigger
      stepCloudPunchThrough(s, 0.8, 480, 365, 570, 0.05);
      expect(s.punchedInThisTick).toBe(false);
      expect(s.punchedOutThisTick).toBe(false);

      // Punch out through cloud top into sunlight
      stepCloudPunchThrough(s, 0.05, 590, 365, 570, 0.05);
      expect(s.punchedOutThisTick).toBe(true);
      expect(s.lastEvent).toBe('EXIT_TOP');
      expect(s.inCloudRate).toBeCloseTo(-15, 3);
      expect(s.whiteoutBloom).toBeGreaterThan(0.8);
      expect(s.canopyMoistureBurst).toBeGreaterThan(0.5);
      expect(s.breakoutImpulse).toBeGreaterThan(0.8);

      // Subsequent clear air ticks decay all envelopes smoothly toward zero
      for (let i = 0; i < 60; i++) {
        stepCloudPunchThrough(s, 0.0, 620 + i, 365, 570, 0.05);
      }
      expect(s.whiteoutBloom).toBeLessThan(0.01);
      expect(s.canopyMoistureBurst).toBeLessThan(0.05);
      expect(s.breakoutImpulse).toBeLessThan(0.01);

      resetCloudPunchThroughState(s);
      expect(s.initialized).toBe(false);
      expect(s.lastEvent).toBe('NONE');
    });

    it('detects pure derivative punch-out inside a stratum and base dive exit', () => {
      const s = createCloudPunchThroughState();
      stepCloudPunchThrough(s, 0.85, 460, 365, 570, 0.05);
      stepCloudPunchThrough(s, 0.10, 470, 365, 570, 0.05);
      expect(s.punchedOutThisTick).toBe(true);
      expect(s.breakoutImpulse).toBeGreaterThan(0.4);

      const dive = createCloudPunchThroughState();
      stepCloudPunchThrough(dive, 0.7, 380, 365, 570, 0.05);
      stepCloudPunchThrough(dive, 0.05, 350, 365, 570, 0.05);
      expect(dive.punchedOutThisTick).toBe(true);
      expect(dive.lastEvent).toBe('EXIT_BASE');
    });
  });

  describe('computeCurvedHorizonParams', () => {
    it('satisfies exact sin(theta) = R_vis / (R_vis + h_eff) and contracts limb monotonically with altitude', () => {
      const out = createCurvedHorizonParams();
      const sea = computeCurvedHorizonParams(0, DEFAULT_PLANET_RADIUS_M, DEFAULT_SCALE_HEIGHT_M, out);
      expect(sea).toBe(out);
      expect(sea.sinTheta).toBe(1);
      expect(sea.horizonDipRad).toBe(0);
      expect(sea.rayleighBlend).toBe(1);
      expect(sea.starfieldBlend).toBe(0);
      expect(sea.limbGlow).toBe(0);

      const mid = computeCurvedHorizonParams(600, DEFAULT_PLANET_RADIUS_M, DEFAULT_SCALE_HEIGHT_M);
      const karman = computeCurvedHorizonParams(1200, DEFAULT_PLANET_RADIUS_M, DEFAULT_SCALE_HEIGHT_M);
      const orbit = computeCurvedHorizonParams(2400, DEFAULT_PLANET_RADIUS_M, DEFAULT_SCALE_HEIGHT_M);

      for (const sample of [sea, mid, karman, orbit]) {
        expect(sample.sinTheta).toBeCloseTo(sample.rVisM / (sample.rVisM + sample.hEffM), 12);
        expect(sample.horizonDipRad).toBeCloseTo(Math.acos(sample.sinTheta), 12);
      }

      expect(mid.sinTheta).toBeLessThan(sea.sinTheta);
      expect(karman.sinTheta).toBeLessThan(mid.sinTheta);
      expect(orbit.sinTheta).toBeLessThan(karman.sinTheta);
      expect(orbit.horizonDipRad).toBeGreaterThan(karman.horizonDipRad);
      expect(karman.rayleighBlend).toBeLessThan(0.1);
      expect(karman.starfieldBlend).toBe(1);
      expect(mid.limbGlow).toBeGreaterThan(0);

      // Smaller planet shows stronger curvature (smaller sinTheta) at same altitude
      const smallWorld = computeCurvedHorizonParams(1200, 4_800_000, DEFAULT_SCALE_HEIGHT_M);
      const largeWorld = computeCurvedHorizonParams(1200, 7_800_000, DEFAULT_SCALE_HEIGHT_M);
      expect(smallWorld.sinTheta).toBeLessThan(karman.sinTheta);
      expect(largeWorld.sinTheta).toBeGreaterThan(karman.sinTheta);
    });
  });

  describe('FluidSimEngine reentry axial G coupling', () => {
    function createExpeditionSim(world: FlightWorld = 'calibration'): FluidSimEngine {
      const sim = new FluidSimEngine(1979);
      const enc = region(world);
      sim.initWorld({
        ...enc,
        encounterId: world,
        expedition: true,
        spawns: [
          {
            id: 'player',
            name: 'SOL-79',
            isPlayer: true,
            tier: 'chronos_dart',
            upgrades: { ...createDefaultDossier().upgrades },
            pos: { x: 0, y: 120, z: 0 },
            vel: { x: 0, y: 0, z: -48 },
            autoTrim: true,
          },
        ],
      });
      return sim;
    }

    it('couples axial braking into SEAT G during solo STEEP entry (4.0-5.8G, zero G-LOC) across all 8 worlds', () => {
      const rawKeys = createEmptyRawKeys();
      for (const world of FLIGHT_WORLDS) {
        const sim = createExpeditionSim(world);
        sim.applyReentryTestState({
          karmanFraction: 0.75,
          heatFactor: 0.88,
          machNumber: 5.5,
          vhfBlackout: true,
        });
        for (let i = 0; i < 60; i++) {
          sim.step({ player: rawKeys }, FIXED_DT);
          const p = sim.getPlayer()!;
          const seatG = p.flight?.pilotG ?? p.aero.gLoad;
          expect(p.aero.entryCorridor).toBe('STEEP');
          expect(seatG, `${world} tick ${i} pilotG`).toBeGreaterThanOrEqual(4.0);
          expect(seatG, `${world} tick ${i} pilotG`).toBeLessThanOrEqual(5.8);
          expect(p.aero.gLoad, `${world} tick ${i} aero.gLoad`).toBeGreaterThanOrEqual(4.0);
          expect(p.aero.gLoad, `${world} tick ${i} aero.gLoad`).toBeLessThanOrEqual(5.8);
          expect(p.aero.glocActive).toBe(false);
          expect(p.aero.blackoutFactor).toBe(0);
        }
      }
    });

    it('keeps SHALLOW entry within 2.2-3.1G with positive skip-rebound Δvy > 0 and dragSurgeAccel below coupling gate', () => {
      const rawKeys = createEmptyRawKeys();
      const sim = createExpeditionSim('calibration');
      const p = sim.getPlayer()!;
      flightOf(p).reentryHeat = 0.35;
      p.pos = { x: 0, y: sim.atmoProfile.karmanAltitudeM * 0.72, z: 0 };
      const vx = 0;
      const vy = -4;
      const vz = -155;
      const len = Math.hypot(vx, vy, vz);
      const yaw = Math.atan2(-vx / len, -vz / len);
      const pitch = Math.atan2(vy / len, Math.hypot(vx / len, vz / len));
      p.quat = qMul(qFromAxisAngle({ x: 0, y: 1, z: 0 }, yaw), qFromAxisAngle({ x: 1, y: 0, z: 0 }, pitch));
      p.prevQuat = qClone(p.quat);
      p.vel = { x: vx, y: vy, z: vz };
      p.controls.trimPitch = 0;
      p.omega = { x: 0, y: 0, z: 0 };

      for (let i = 0; i <= 10; i++) {
        sim.step({ player: rawKeys }, FIXED_DT);
        const rf = sim.getSpaceDynamicsTelemetry().reentryForces;
        expect(rf.dragSurgeAccel / 9.81).toBeLessThan(2.2);
        expect(p.aero.entryCorridor).toBe('SHALLOW');
        expect(p.aero.glocActive).toBe(false);
      }
      const seatG = p.flight?.pilotG ?? p.aero.gLoad;
      expect(seatG).toBeGreaterThanOrEqual(2.2);
      expect(seatG).toBeLessThanOrEqual(3.1);
      expect(p.vel.y - vy).toBeGreaterThan(0);
    });

    it('keeps Chorus reentry forces strictly 0 and SEAT G bit-identical regardless of reentryHeat', () => {
      const rawKeys = createEmptyRawKeys();
      const runChorus = (heat: number) => {
        const sim = createExpeditionSim('calibration');
        const p = sim.getPlayer()!;
        flightOf(p).chorus = new ChorusFlight('rescue', 'calibration');
        flightOf(p).reentryHeat = heat;
        p.pos = { x: 0, y: sim.atmoProfile.karmanAltitudeM * 0.75, z: 0 };
        p.vel = { x: 0, y: -55, z: -220 };
        sim.step({ player: rawKeys }, FIXED_DT);
        return {
          rf: sim.getSpaceDynamicsTelemetry().reentryForces,
          pilotG: p.flight?.pilotG ?? 0,
          gLoad: p.aero.gLoad,
        };
      };

      const cold = runChorus(0);
      const hot = runChorus(0.85);
      expect(hot.rf.dragSurgeAccel).toBe(0);
      expect(hot.rf.skipLiftAccel).toBe(0);
      expect(hot.rf.heatDelta).toBe(0);
      expect(hot.rf.gLoadHint).toBe(0);
      expect(hot.pilotG).toBe(cold.pilotG);
      expect(hot.gLoad).toBe(cold.gLoad);
    });

    it('holds chronos_dart STEEP (>=120 ticks) and sol_drifter SHALLOW (10..60 ticks) within corridor G envelopes with zero G-LOC', () => {
      const rawKeys = createEmptyRawKeys();

      // chronos_dart STEEP via applyReentryTestState across >= 120 ticks (1.0s)
      const steepSim = createExpeditionSim('calibration');
      steepSim.applyReentryTestState({
        karmanFraction: 0.75,
        heatFactor: 0.88,
        machNumber: 5.5,
        vhfBlackout: true,
      });
      const steepP = steepSim.getPlayer()!;
      for (let i = 0; i < 120; i++) {
        steepSim.step({ player: rawKeys }, FIXED_DT);
        const seatG = steepP.flight?.pilotG ?? steepP.aero.gLoad;
        expect(steepP.aero.entryCorridor, `STEEP tick ${i}`).toBe('STEEP');
        expect(seatG, `STEEP tick ${i} pilotG`).toBeGreaterThanOrEqual(4.0);
        expect(seatG, `STEEP tick ${i} pilotG`).toBeLessThanOrEqual(5.8);
        expect(steepP.aero.glocActive, `STEEP tick ${i} gloc`).toBe(false);
      }

      // sol_drifter SHALLOW via applyReentryTestState across 10..60 ticks
      const shallowSim = new FluidSimEngine(1979);
      const enc = region('calibration');
      shallowSim.initWorld({
        ...enc,
        encounterId: 'calibration',
        expedition: true,
        spawns: [
          {
            id: 'player',
            name: 'SOL-79',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: { ...createDefaultDossier().upgrades },
            pos: { x: 0, y: 120, z: 0 },
            vel: { x: 0, y: 0, z: -48 },
            autoTrim: true,
          },
        ],
      });
      shallowSim.applyReentryTestState({
        karmanFraction: 0.72,
        heatFactor: 0.25,
        machNumber: 4.5,
        speedDir: { x: 0, y: -4 / 132, z: -1 },
      });
      const shallowP = shallowSim.getPlayer()!;
      const initialVy = shallowP.vel.y;
      for (let i = 1; i <= 60; i++) {
        shallowSim.step({ player: rawKeys }, FIXED_DT);
        if (i >= 10) {
          const seatG = shallowP.flight?.pilotG ?? shallowP.aero.gLoad;
          expect(shallowP.aero.entryCorridor, `SHALLOW tick ${i}`).toBe('SHALLOW');
          if (shallowP.vel.y < -1.5) {
            expect(seatG, `SHALLOW tick ${i} active-skip pilotG`).toBeGreaterThanOrEqual(2.3);
            expect(seatG, `SHALLOW tick ${i} active-skip pilotG`).toBeLessThanOrEqual(3.0);
          } else {
            expect(seatG, `SHALLOW tick ${i} handoff pilotG`).toBeGreaterThanOrEqual(2.1);
            expect(seatG, `SHALLOW tick ${i} handoff pilotG`).toBeLessThanOrEqual(3.1);
          }
          expect(shallowP.vel.y - initialVy, `SHALLOW tick ${i} deltaVy`).toBeGreaterThan(0);
          expect(shallowP.aero.glocActive, `SHALLOW tick ${i} gloc`).toBe(false);
        }
      }
    });

    it('holds STEEP (<5.85G) after setPlayerCraftTier(chronos_dart), SHALLOW (heat=0.35), and real Mach>=1.02 speed for near-sonic collar tests', () => {
      const rawKeys = createEmptyRawKeys();

      // Start as sol_drifter, hot-switch tier to chronos_dart via setPlayerCraftTier
      const steepSim = new FluidSimEngine(1979);
      steepSim.initWorld({
        ...region('calibration'),
        encounterId: 'calibration',
        expedition: true,
        spawns: [
          {
            id: 'player',
            name: 'SOL-79',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: { ...createDefaultDossier().upgrades },
            pos: { x: 0, y: 120, z: 0 },
            vel: { x: 0, y: 0, z: -48 },
            autoTrim: true,
          },
        ],
      });
      steepSim.setPlayerCraftTier('chronos_dart');
      expect(steepSim.getPlayer()!.mass).toBe(CRAFT_SPECS.chronos_dart.mass);
      steepSim.applyReentryTestState({
        karmanFraction: 0.75,
        heatFactor: 0.88,
        machNumber: 5.5,
        vhfBlackout: true,
      });
      const steepP = steepSim.getPlayer()!;
      let maxSteepG = 0;
      let minSteepG = Infinity;
      for (let i = 0; i < 120; i++) {
        steepSim.step({ player: rawKeys }, FIXED_DT);
        const seatG = steepP.flight?.pilotG ?? steepP.aero.gLoad;
        minSteepG = Math.min(minSteepG, seatG);
        maxSteepG = Math.max(maxSteepG, seatG);
        expect(steepP.aero.entryCorridor).toBe('STEEP');
        expect(steepP.aero.glocActive).toBe(false);
      }
      expect(minSteepG).toBeGreaterThanOrEqual(4.0);
      expect(maxSteepG).toBeLessThan(5.85);

      // sol_drifter SHALLOW at heat=0.35
      const shallowSim = new FluidSimEngine(1979);
      shallowSim.initWorld({
        ...region('calibration'),
        encounterId: 'calibration',
        expedition: true,
        spawns: [
          {
            id: 'player',
            name: 'SOL-79',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: { ...createDefaultDossier().upgrades },
            pos: { x: 0, y: 120, z: 0 },
            vel: { x: 0, y: 0, z: -48 },
            autoTrim: true,
          },
        ],
      });
      shallowSim.applyReentryTestState({
        karmanFraction: 0.72,
        heatFactor: 0.35,
        machNumber: 4.5,
        speedDir: { x: 0, y: -4 / 132, z: -1 },
      });
      const shallowP = shallowSim.getPlayer()!;
      const vy0 = shallowP.vel.y;
      let minShallowG = Infinity;
      let maxShallowG = 0;
      let minActiveSkipG = Infinity;
      let maxActiveSkipG = 0;
      for (let i = 1; i <= 60; i++) {
        shallowSim.step({ player: rawKeys }, FIXED_DT);
        if (i >= 10) {
          const seatG = shallowP.flight?.pilotG ?? shallowP.aero.gLoad;
          minShallowG = Math.min(minShallowG, seatG);
          maxShallowG = Math.max(maxShallowG, seatG);
          if (shallowP.vel.y < -1.5) {
            minActiveSkipG = Math.min(minActiveSkipG, seatG);
            maxActiveSkipG = Math.max(maxActiveSkipG, seatG);
          }
          expect(shallowP.aero.entryCorridor).toBe('SHALLOW');
          expect(shallowP.vel.y - vy0).toBeGreaterThan(0);
          expect(shallowP.aero.glocActive).toBe(false);
        }
      }
      expect(minActiveSkipG).toBeGreaterThanOrEqual(2.3);
      expect(maxActiveSkipG).toBeLessThanOrEqual(3.0);
      expect(minShallowG).toBeGreaterThanOrEqual(2.1);
      expect(maxShallowG).toBeLessThanOrEqual(3.1);

      // Near-sonic low-heat collar capture allows real speed up to 360 m/s (M >= 1.02)
      const machSim = createExpeditionSim('calibration');
      machSim.applyReentryTestState({
        karmanFraction: 0.72,
        heatFactor: 0,
        machNumber: 1.02,
      });
      const mp = machSim.getPlayer()!;
      expect(mp.aero.airspeed).toBeGreaterThan(330);
      expect(mp.aero.airspeed).toBeLessThanOrEqual(360);
      machSim.applyReentryTestState({
        karmanFraction: 0.72,
        heatFactor: 0,
        machNumber: 1.25,
      });
      expect(mp.aero.airspeed).toBeLessThanOrEqual(360);
      expect(mp.aero.airspeed).toBeGreaterThan(350);
    });

    it('eliminates the Chronos-X M=1.04 @ 0.465*karman lift spike (<6G) while leaving Chorus untouched', () => {
      const rawKeys = createEmptyRawKeys();
      const soloSim = createExpeditionSim('calibration');
      soloSim.applyReentryTestState({
        karmanFraction: 0.465,
        heatFactor: 0,
        machNumber: 1.04,
      });
      const soloP = soloSim.getPlayer()!;
      let peakSoloG = 0;
      for (let i = 0; i < 20; i++) {
        soloSim.step({ player: rawKeys }, FIXED_DT);
        peakSoloG = Math.max(peakSoloG, soloP.flight?.pilotG ?? soloP.aero.gLoad);
      }
      expect(peakSoloG).toBeLessThan(6.0);

      // Chorus flight at the same supersonic state must NOT engage soloHypersonicGate
      const chorusSim = createExpeditionSim('calibration');
      const cp = chorusSim.getPlayer()!;
      flightOf(cp).chorus = new ChorusFlight('rescue', 'calibration');
      chorusSim.applyReentryTestState({
        karmanFraction: 0.465,
        heatFactor: 0,
        machNumber: 1.04,
      });
      chorusSim.step({ player: rawKeys }, FIXED_DT);
      expect(cp.flight?.pilotG ?? cp.aero.gLoad).toBeGreaterThan(10.0);
    });

    it('holds SHALLOW active skip inside [2.3, 3.0]G with +dVy across all 8 worlds for sol_drifter and chronos_dart', () => {
      const rawKeys = createEmptyRawKeys();
      for (const tier of ['sol_drifter', 'chronos_dart'] as const) {
        for (const world of FLIGHT_WORLDS) {
          const sim = new FluidSimEngine(1979);
          sim.initWorld({
            ...region(world),
            encounterId: world,
            expedition: true,
            spawns: [
              {
                id: 'player',
                name: 'SOL-79',
                isPlayer: true,
                tier,
                upgrades: { ...createDefaultDossier().upgrades },
                pos: { x: 0, y: 120, z: 0 },
                vel: { x: 0, y: 0, z: -48 },
                autoTrim: true,
              },
            ],
          });
          sim.applyReentryTestState({
            karmanFraction: 0.72,
            heatFactor: 0.35,
            machNumber: 4.5,
            speedDir: { x: 0, y: -4 / 132, z: -1 },
          });
          const p = sim.getPlayer()!;
          const vy0 = p.vel.y;
          let activeSkipCount = 0;
          for (let i = 1; i <= 60; i++) {
            sim.step({ player: rawKeys }, FIXED_DT);
            const seatG = p.flight?.pilotG ?? p.aero.gLoad;
            expect(p.aero.entryCorridor, `${tier} ${world} f${i}`).toBe('SHALLOW');
            expect(p.aero.glocActive, `${tier} ${world} f${i} gloc`).toBe(false);
            if (i <= 6 || p.vel.y < -1.5) {
              activeSkipCount += 1;
              expect(seatG, `${tier} ${world} f${i} pilotG`).toBeGreaterThanOrEqual(2.3);
              expect(seatG, `${tier} ${world} f${i} pilotG`).toBeLessThanOrEqual(3.0);
            }
          }
          expect(activeSkipCount, `${tier} ${world} activeSkipCount`).toBeGreaterThanOrEqual(10);
          expect(p.vel.y - vy0, `${tier} ${world} dVy`).toBeGreaterThan(0);
        }
      }
    });
  });
});
