import { describe, expect, it } from 'vitest';
import {
  createSkillSequenceState,
  stepSkillSequences,
  type SkillSequenceInput,
} from '../src/sim/skillSequences';

function baseInput(overrides: Partial<SkillSequenceInput> = {}): SkillSequenceInput {
  return {
    dt: 1 / 120,
    simTime: 0,
    airspeed: 90,
    agl: 120,
    overWater: false,
    bankRad: 0.4,
    yawCmd: 0,
    rollCmd: 0,
    pitchCmd: 0,
    gLoad: 1.5,
    isStalled: false,
    decohered: false,
    glocActive: false,
    whipTriggeredThisTick: false,
    inShear: false,
    nearArchOrGap: false,
    threadId: '',
    inPeriapsisSlingshot: false,
    inWaterfallMist: false,
    inThermalPlume: false,
    karmanFraction: 0.3,
    reentryHeatFactor: 0,
    verticalSpeed: 0,
    signature: 0,
    ...overrides,
  };
}

describe('Apex Kinetic Flow Chain & Skill Sequences', () => {
  it('chains all 5 sequences sequentially up to x5 with boost grants and crispness bonuses', () => {
    const state = createSkillSequenceState();
    let t = 1.0;

    // 1. WHIP-CARVE SNAP -> x1
    stepSkillSequences(state, baseInput({ simTime: t, bankRad: 0.45, whipTriggeredThisTick: true }));
    expect(state.triggeredThisTick).toBe(true);
    expect(state.lastSequence).toBe('WHIP-CARVE SNAP');
    expect(state.chainRank).toBe(1);
    expect(state.boostGrant).toBeGreaterThan(0.05);
    expect(state.crispnessBoost).toBeGreaterThan(0.05);

    // 2. APEX SNAP-STRAFE within 0.50s (bank reversal >= 0.65 rad + coordinated yaw flick) -> x2
    t += 0.25;
    stepSkillSequences(state, baseInput({ simTime: t, bankRad: -0.45, yawCmd: -0.6 }));
    expect(state.triggeredThisTick).toBe(true);
    expect(state.lastSequence).toBe('APEX SNAP-STRAFE');
    expect(state.chainRank).toBe(2);

    // 3. HYDRO-SKIM SLINGSHOT (< 12 m AGL, > 78 m/s for >= 0.35s then pulling up) -> x3
    for (let i = 0; i < 46; i++) {
      t += 1 / 120;
      stepSkillSequences(
        state,
        baseInput({ simTime: t, agl: 6.5, overWater: true, airspeed: 88, bankRad: 0, pitchCmd: 0 })
      );
    }
    t += 1 / 120;
    stepSkillSequences(
      state,
      baseInput({ simTime: t, agl: 8, overWater: true, airspeed: 88, bankRad: 0, pitchCmd: 0.7, verticalSpeed: 8.5 })
    );
    expect(state.triggeredThisTick).toBe(true);
    expect(state.lastSequence).toBe('HYDRO-SKIM SLINGSHOT');
    expect(state.chainRank).toBe(3);

    // 4. APEX THREAD (arch/gap > 65 m/s) -> x4
    t += 0.5;
    stepSkillSequences(
      state,
      baseInput({ simTime: t, nearArchOrGap: true, threadId: 'ice_arch_1', airspeed: 84 })
    );
    expect(state.triggeredThisTick).toBe(true);
    expect(state.lastSequence).toBe('APEX THREAD');
    expect(state.chainRank).toBe(4);

    // 5. ORBITAL APEX (Karman breakout with active chain >= 1) -> x5
    t += 0.5;
    stepSkillSequences(
      state,
      baseInput({ simTime: t, karmanFraction: 1.02, airspeed: 140 })
    );
    expect(state.triggeredThisTick).toBe(true);
    expect(state.lastSequence).toBe('ORBITAL APEX');
    expect(state.chainRank).toBe(5);
    expect(state.speedPreserveImpulse).toBeGreaterThan(2);

    // Cap stays clamped at x5
    t += 1.0;
    stepSkillSequences(
      state,
      baseInput({ simTime: t, nearArchOrGap: true, threadId: 'ice_arch_2', airspeed: 85 })
    );
    expect(state.chainRank).toBe(5);
  });

  it('decays combo timer naturally and resets immediately on stall, decoherence, or G-LOC', () => {
    const state = createSkillSequenceState();
    stepSkillSequences(state, baseInput({ simTime: 1, whipTriggeredThisTick: true }));
    expect(state.chainRank).toBe(1);

    // Advance 8 seconds in valid 0.05s steps -> expires cleanly
    for (let i = 0; i < 160; i++) {
      stepSkillSequences(state, baseInput({ dt: 0.05, simTime: 1 + (i + 1) * 0.05 }));
    }
    expect(state.chainRank).toBe(0);
    expect(state.chainTimer).toBe(0);

    // Stall resets active chain immediately
    stepSkillSequences(state, baseInput({ simTime: 20, whipTriggeredThisTick: true }));
    expect(state.chainRank).toBe(1);
    stepSkillSequences(state, baseInput({ simTime: 20.1, isStalled: true }));
    expect(state.chainRank).toBe(0);
    expect(state.chainTimer).toBe(0);

    // G-LOC resets active chain immediately
    stepSkillSequences(state, baseInput({ simTime: 25, whipTriggeredThisTick: true }));
    expect(state.chainRank).toBe(1);
    stepSkillSequences(state, baseInput({ simTime: 25.1, glocActive: true }));
    expect(state.chainRank).toBe(0);
  });

  it('enforces anti-spam cooldowns on repeated same threadId and single Karman breakout per ascent', () => {
    const state = createSkillSequenceState();
    stepSkillSequences(
      state,
      baseInput({ simTime: 1, nearArchOrGap: true, threadId: 'sea_arch_1', airspeed: 82 })
    );
    expect(state.chainRank).toBe(1);

    // Immediate repeat on same threadId is ignored
    stepSkillSequences(
      state,
      baseInput({ simTime: 1.5, nearArchOrGap: true, threadId: 'sea_arch_1', airspeed: 82 })
    );
    expect(state.triggeredThisTick).toBe(false);
    expect(state.chainRank).toBe(1);

    // Distinct threadId awards immediately
    stepSkillSequences(
      state,
      baseInput({ simTime: 1.6, nearArchOrGap: true, threadId: 'sea_arch_2', airspeed: 82 })
    );
    expect(state.triggeredThisTick).toBe(true);
    expect(state.chainRank).toBe(2);

    // Karman breakout awards only once per ascent
    stepSkillSequences(state, baseInput({ simTime: 2.0, karmanFraction: 1.05 }));
    expect(state.lastSequence).toBe('ORBITAL APEX');
    expect(state.chainRank).toBe(3);
    stepSkillSequences(state, baseInput({ simTime: 5.0, karmanFraction: 1.08 }));
    expect(state.triggeredThisTick).toBe(false);
    expect(state.chainRank).toBe(3);

    // Descending below 0.85 and waiting past the 2.0 s orbital cooldown re-arms breakout
    for (let i = 0; i < 45; i++) {
      stepSkillSequences(state, baseInput({ dt: 0.05, simTime: 5.0 + (i + 1) * 0.05, karmanFraction: 0.7 }));
    }
    stepSkillSequences(state, baseInput({ simTime: 7.5, karmanFraction: 1.02 }));
    expect(state.triggeredThisTick).toBe(true);
    expect(state.chainRank).toBe(4);
  });
});
