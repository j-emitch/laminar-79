import { describe, expect, it } from 'vitest';
import {
  CAPSULE_COIL_HEIGHT,
  CAPSULE_RADIUS,
  CAPSULE_SLIDE_HEIGHT,
  CAPSULE_STANDING_HEIGHT,
  ICE_WALL_BONUS_MULT,
  ORION_LOW_G_WALL_RUN_MULT,
  PARKOUR_FIXED_DT,
  SPRINT_BASE_SPEED,
  SPRINT_FLOW_MAX_SPEED,
  SPRINT_FLOW_MIN_SPEED,
  STANDARD_GRAVITY,
  THERMAL_VENT_MIN_VY,
  VERT_CLIMB_MAX_REACH_1G,
  createParkourOutput,
  createParkourState,
  stepParkour,
  sweepCapsuleVsOBB,
  createSweptOBBHit,
  type ParkourInput,
} from '../src/sim/parkourEngine';
import {
  FOUNDATION_EMBED_DEPTH_M,
  resolveCoursePiece,
  type ParkourPieceKind,
  type ResolvedParkourPiece,
} from '../src/sim/surface/parkourTypes';
import {
  computeGravityLocomotionProfile,
  createEmptyGravityProfile,
} from '../src/sim/onFootLocomotion';
import {
  SECRET_SITES,
  TIER1_LANDMARKS,
  TIER2_POIS,
} from '../src/sim/discoveryAtlas';
import {
  REPAIR_MAX_DIST_M,
  createJourneymanToolOutput,
  createJourneymanToolState,
  stepJourneymanTools,
  type JourneymanToolInput,
} from '../src/sim/journeymanTools';
import { buildWorldInteractables } from '../src/sim/worldInteractions';

const ALL_KINDS: readonly ParkourPieceKind[] = [
  'wall',
  'vault_block',
  'vault_rail',
  'ledge',
  'springboard',
  'hex_pillar',
  'vine_anchor',
  'snow_cushion',
  'thermal_vent',
  'ice_wall',
  'chimney_pair',
];

function makeInput(overrides: Partial<ParkourInput> = {}): ParkourInput {
  return {
    moveForward: 0,
    moveRight: 0,
    yawRad: 0,
    upHeld: false,
    upPressed: false,
    downHeld: false,
    downPressed: false,
    quickTurnPressed: false,
    ...overrides,
  };
}

const flatGround = () => 0;
const dryWater = () => -999;

describe('parkourTypes — 4-corner + center terrain probing', () => {
  it('resolves all 11 ParkourPieceKind values with grounding invariants on steep slopes and water', () => {
    // Steep diagonal terrain rising toward (+X, +Z)
    const slopedHeight = (x: number, z: number) => 2.0 + 0.5 * x + 0.35 * z;
    const lagoonWater = (x: number, z: number) => (x < 0 ? 5.2 : -999);

    for (const kind of ALL_KINDS) {
      const piece = resolveCoursePiece(
        {
          id: `test_${kind}`,
          kind,
          biomeTag: 'aurelia_mesa',
          x: 2,
          z: -1,
          yaw: 0.65, // rotated non-axis-aligned footprint
          width: 4.0,
          depth: 6.0,
          deckClearance: 0.35,
        },
        slopedHeight,
        lagoonWater,
      );

      const maxCorner = Math.max(...piece.cornerHeights);
      const minCorner = Math.min(...piece.cornerHeights);
      const maxAll = Math.max(maxCorner, piece.centerHeight);
      const minAll = Math.min(minCorner, piece.centerHeight);
      const waterFloor = piece.waterY > -500 ? piece.waterY : -Infinity;

      // Never buried on slope or under water
      expect(piece.deckY).toBeGreaterThanOrEqual(Math.max(maxAll, waterFloor) + 0.35 - 1e-9);
      // Never floating above lowest terrain corner/center
      expect(piece.foundationBottomY).toBeCloseTo(minAll - FOUNDATION_EMBED_DEPTH_M, 9);
      expect(piece.cueColorHex).toMatch(/^#[0-9a-f]{6}$/i);
      expect(piece.biomeTag).toBe('aurelia_mesa');

      if (kind === 'chimney_pair') {
        expect(piece.extraObbs).toHaveLength(2);
        const gapMeasured =
          Math.hypot(
            piece.extraObbs[1].cx - piece.extraObbs[0].cx,
            piece.extraObbs[1].cz - piece.extraObbs[0].cz,
          ) -
          (piece.extraObbs[0].hx + piece.extraObbs[1].hx);
        expect(gapMeasured).toBeCloseTo(piece.chimneyGap, 6);
      } else {
        expect(piece.extraObbs).toHaveLength(0);
      }
    }
  });

  it('elevates decks cleanly above water when terrain bed is submerged', () => {
    const deepBed = () => -4.0;
    const ocean = () => 6.0;
    const block = resolveCoursePiece(
      {
        id: 'ocean_vault',
        kind: 'vault_block',
        biomeTag: 'saturnia_spires',
        x: 0,
        z: 0,
        yaw: 0,
        width: 2.5,
        depth: 1.0,
        height: 1.15,
        deckClearance: 0.4,
      },
      deepBed,
      ocean,
    );

    expect(block.deckY).toBeGreaterThanOrEqual(6.0 + 0.4);
    expect(block.foundationBottomY).toBeCloseTo(-4.0 - 3.0, 9);
  });
});

describe('parkourEngine — swept-capsule vs OBB collision', () => {
  it('prevents tunneling at 25 m/s (and 60 m/s) across thin axis-aligned and yaw-rotated walls', () => {
    const yaws = [0, Math.PI / 4, -Math.PI / 3];
    const hit = createSweptOBBHit();

    for (const yaw of yaws) {
      const thinWall = resolveCoursePiece(
        {
          id: `thin_${yaw.toFixed(2)}`,
          kind: 'wall',
          biomeTag: 'aurelia_mesa',
          x: 0,
          z: 0,
          yaw,
          width: 8.0,
          depth: 0.15,
          height: 5.0,
        },
        flatGround,
        dryWater,
      );

      // Move straight perpendicular through the wall along local -Z
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const startX = fx * 0.45;
      const startZ = fz * 0.45;
      const dx = -fx * 1.0; // > 60 m/s equivalent in 1 tick!
      const dz = -fz * 1.0;

      const collided = sweepCapsuleVsOBB(
        startX,
        0.1,
        startZ,
        dx,
        0,
        dz,
        CAPSULE_RADIUS,
        CAPSULE_STANDING_HEIGHT,
        thinWall.obb,
        hit,
      );
      expect(collided).toBe(true);
      expect(hit.toi).toBeGreaterThanOrEqual(0);
      expect(hit.toi).toBeLessThan(1);
      // Normal must point back toward start side (+local Z)
      expect(hit.nx * fx + hit.nz * fz).toBeGreaterThan(0.95);
    }

    // End-to-end 120 Hz step test at 25 m/s straight into a 0.15 m wall
    const wall = resolveCoursePiece(
      {
        id: 'thin_step_wall',
        kind: 'wall',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: 0,
        width: 10.0,
        depth: 0.15,
        height: 5.0,
      },
      flatGround,
      dryWater,
    );
    const state = createParkourState(0, 0, 1.0, 0);
    state.vx = 0;
    state.vz = -25.0; // 25 m/s toward z = 0
    const out = createParkourOutput();
    for (let i = 0; i < 60; i++) {
      stepParkour(state, out, makeInput({ moveForward: 0 }), [wall], flatGround, dryWater, STANDARD_GRAVITY, PARKOUR_FIXED_DT);
      expect(state.z).toBeGreaterThan(0.075 + CAPSULE_RADIUS - 0.01);
    }
  });
});

describe('parkourEngine — all 9 Mirror’s Edge verbs', () => {
  it('1. sprint_ramp accelerates smoothly to 8.8 m/s in ~2.5s (within 2.2-2.8s)', () => {
    const state = createParkourState(0, 0, 0, 0);
    const out = createParkourOutput();
    let reachedAtSec = -1;

    for (let i = 1; i <= Math.round(3.5 / PARKOUR_FIXED_DT); i++) {
      stepParkour(state, out, makeInput({ moveForward: 1 }), [], flatGround, dryWater, STANDARD_GRAVITY, PARKOUR_FIXED_DT);
      if (reachedAtSec < 0 && out.horizSpeed >= SPRINT_BASE_SPEED - 0.08) {
        reachedAtSec = i * PARKOUR_FIXED_DT;
      }
    }
    expect(reachedAtSec).toBeGreaterThanOrEqual(2.2);
    expect(reachedAtSec).toBeLessThanOrEqual(2.8);
    expect(out.horizSpeed).toBeCloseTo(SPRINT_BASE_SPEED, 1);
  });

  it('2. slide drops capsule height to 0.82m and preserves brisk entry momentum', () => {
    const state = createParkourState(0, 0, 0, 0);
    state.vz = -8.8;
    const out = createParkourOutput();
    stepParkour(state, out, makeInput({ moveForward: 1, downPressed: true, downHeld: true }), [], flatGround, dryWater);
    expect(out.mode).toBe('slide');
    expect(out.activeVerb).toBe('slide');
    expect(out.capsuleHeight).toBeCloseTo(CAPSULE_SLIDE_HEIGHT, 4);
    expect(out.horizSpeed).toBeGreaterThanOrEqual(8.8);
  });

  it('3. speed_vault & kong_vault retain >= 95% entry horizontal speed across blocks and rails', () => {
    const rail = resolveCoursePiece(
      {
        id: 'vault_rail_1',
        kind: 'vault_rail',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -0.9,
        yaw: 0,
        width: 4.0,
        depth: 0.25,
        height: 0.16,
      },
      flatGround,
      dryWater,
    );
    const s1 = createParkourState(0, 0, 0, 0);
    s1.vz = -6.0;
    const o1 = createParkourOutput();
    stepParkour(s1, o1, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(o1.vaultTriggeredThisTick).toBe(true);
    expect(o1.activeVerb).toBe('speed_vault');
    expect(o1.horizSpeed / 6.0).toBeGreaterThanOrEqual(0.95);

    const block = resolveCoursePiece(
      {
        id: 'vault_block_1',
        kind: 'vault_block',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -1.3,
        yaw: 0,
        width: 3.0,
        depth: 1.4,
        height: 1.15,
      },
      flatGround,
      dryWater,
    );
    const s2 = createParkourState(0, 0, 0, 0);
    s2.vz = -8.8;
    const o2 = createParkourOutput();
    stepParkour(s2, o2, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [block], flatGround, dryWater);
    expect(o2.vaultTriggeredThisTick).toBe(true);
    expect(o2.activeVerb).toBe('kong_vault');
    expect(o2.horizSpeed / 8.8).toBeGreaterThanOrEqual(0.95);
    // Step through full vault arc and verify clear landing beyond the block
    for (let i = 0; i < 60; i++) {
      stepParkour(s2, o2, makeInput({ moveForward: 1 }), [block], flatGround, dryWater);
    }
    expect(s2.z).toBeLessThan(-2.0);
  });

  it('4. horiz_wall_run engages at grazing 25-72°, with ice_wall +25% and Orion low-G +35% bonuses', () => {
    const buildWall = (kind: 'wall' | 'ice_wall') =>
      resolveCoursePiece(
        {
          id: `run_${kind}`,
          kind,
          biomeTag: kind === 'ice_wall' ? 'aurora_fjord' : 'aurelia_mesa',
          x: 0,
          z: 0,
          yaw: 0,
          width: 40,
          depth: 0.5,
          height: 5.0,
        },
        flatGround,
        dryWater,
      );

    const concreteWall = buildWall('wall');
    const iceWall = buildWall('ice_wall');

    const runDuration = (wall: ResolvedParkourPiece, gravity: number) => {
      const s = createParkourState(0, 1.0, 0.25 + 0.38, 0);
      s.grounded = false;
      s.mode = 'air';
      // 45° grazing into south face (normal +Z)
      const spd = 8.8;
      s.vx = spd * Math.SQRT1_2;
      s.vz = -spd * Math.SQRT1_2;
      const o = createParkourOutput();
      stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [wall], flatGround, dryWater, gravity);
      expect(o.wallRunStartedThisTick).toBe(true);
      expect(o.activeVerb).toBe('horiz_wall_run');
      return { maxDur: s.wallRunMaxDuration, speed: o.horizSpeed };
    };

    const aureliaConcrete = runDuration(concreteWall, STANDARD_GRAVITY);
    const aureliaIce = runDuration(iceWall, STANDARD_GRAVITY);
    const orionConcrete = runDuration(concreteWall, 6.67);

    // Ice wall crampon +25%
    expect(aureliaIce.speed / aureliaConcrete.speed).toBeCloseTo(ICE_WALL_BONUS_MULT, 2);
    expect(aureliaIce.maxDur / aureliaConcrete.maxDur).toBeCloseTo(ICE_WALL_BONUS_MULT, 2);
    // Orion low-G +35%
    expect(orionConcrete.maxDur / aureliaConcrete.maxDur).toBeCloseTo(ORION_LOW_G_WALL_RUN_MULT, 2);
  });

  it('5. vert_wall_climb triggers within ±25° and caps reach at <= 3.6m at 1g', () => {
    const tallWall = resolveCoursePiece(
      {
        id: 'tall_wall',
        kind: 'wall',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: 0,
        width: 8,
        depth: 0.6,
        height: 12.0,
      },
      flatGround,
      dryWater,
    );
    const s = createParkourState(0, 0.5, 0.3 + CAPSULE_RADIUS + 0.12, 0);
    s.grounded = false;
    s.mode = 'air';
    s.vz = -6.0; // 0° perpendicular into south face
    const o = createParkourOutput();
    let maxY = s.y;
    let started = false;
    for (let i = 0; i < 240; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [tallWall], flatGround, dryWater, STANDARD_GRAVITY);
      if (o.wallClimbStartedThisTick) started = true;
      if (o.y > maxY) maxY = o.y;
    }
    expect(started).toBe(true);
    expect(maxY - 0.5).toBeLessThanOrEqual(VERT_CLIMB_MAX_REACH_1G + 1e-4);
    expect(maxY - 0.5).toBeGreaterThan(2.8);
  });

  it('6. wall_kick_180 flips yaw by pi and kicks away; chimney_pair supports opposing kicks', () => {
    const chimney = resolveCoursePiece(
      {
        id: 'chimney_1',
        kind: 'chimney_pair',
        biomeTag: 'orion_ridge',
        x: 0,
        z: 0,
        yaw: 0,
        width: 1.0,
        depth: 4.0,
        height: 9.0,
        chimneyGap: 1.4,
        wallThickness: 0.5,
      },
      flatGround,
      dryWater,
    );

    const s = createParkourState(-0.3, 0.5, 0, Math.PI / 2); // facing -X toward left wall
    s.grounded = false;
    s.mode = 'air';
    s.vx = -6.0;
    const o = createParkourOutput();
    stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [chimney], flatGround, dryWater);
    expect(o.wallClimbStartedThisTick).toBe(true);

    // Hold briefly then press quickTurn to execute wall_kick_180
    for (let i = 0; i < 12; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [chimney], flatGround, dryWater);
    }
    stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true, quickTurnPressed: true }), [chimney], flatGround, dryWater);
    expect(o.wallKickTriggeredThisTick).toBe(true);
    expect(o.quickTurnDeltaRad).toBeCloseTo(Math.PI, 6);
    expect(o.vx).toBeGreaterThan(5.0); // propelled across gap toward right wall!
  });

  it('7. ledge_mantle & cat_leap grab cleanly, mantle to deckY, and cancel/drop in <= 0.10s', () => {
    const ledge = resolveCoursePiece(
      {
        id: 'ledge_1',
        kind: 'ledge',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -1.0,
        yaw: 0,
        width: 8.0,
        depth: 2.0,
        height: 0.45,
        elevationOffset: 2.6,
      },
      flatGround,
      dryWater,
    );

    // Test grab + cat_leap + instant drop cancel
    const sDrop = createParkourState(0, 1.2, 0.4, 0);
    sDrop.grounded = false;
    sDrop.mode = 'air';
    sDrop.vz = -7.0; // high speed -> cat_leap
    const o = createParkourOutput();
    stepParkour(sDrop, o, makeInput({ moveForward: 1, upHeld: true }), [ledge], flatGround, dryWater);
    expect(o.ledgeGrabbedThisTick).toBe(true);
    expect(o.activeVerb).toBe('cat_leap');
    expect(o.mode).toBe('ledge_hang');

    // Drop cancel resolves on the very next tick (0.0083s <= 0.10s!)
    stepParkour(sDrop, o, makeInput({ downPressed: true, downHeld: true }), [ledge], flatGround, dryWater);
    expect(o.ledgeDroppedThisTick).toBe(true);
    expect(o.mode).toBe('air');
    expect(PARKOUR_FIXED_DT).toBeLessThanOrEqual(0.10);

    // Test grab + full mantle onto deckY
    const sMantle = createParkourState(0, 1.2, 0.4, 0);
    sMantle.grounded = false;
    sMantle.mode = 'air';
    sMantle.vz = -4.0;
    stepParkour(sMantle, o, makeInput({ moveForward: 1, upHeld: true }), [ledge], flatGround, dryWater);
    expect(o.mode).toBe('ledge_hang');
    stepParkour(sMantle, o, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [ledge], flatGround, dryWater);
    expect(o.mode).toBe('ledge_mantle');
    // The pilot faces -Z. Plant inside the south face without crossing wrists.
    expect(o.handTargetLX).toBeCloseTo(-.24);
    expect(o.handTargetRX).toBeCloseTo(.24);
    expect(o.handTargetLZ).toBeCloseTo(-.045, 3);
    expect(o.handTargetRZ).toBeCloseTo(o.handTargetLZ);
    expect(o.handTargetLY).toBeCloseTo(ledge.deckY + .029, 3);
    expect(o.handTargetRY).toBeCloseTo(o.handTargetLY);
    let released = false;
    let lock = 1;
    for (let i = 0; i < 60; i++) {
      stepParkour(sMantle, o, makeInput({ moveForward: 1 }), [ledge], flatGround, dryWater);
      if (o.mode !== 'ledge_mantle') continue;
      const phase = sMantle.stateTimer / sMantle.ledgeDuration;
      expect(o.contactLockR).toBe(o.contactLockL);
      expect(o.contactLockL).toBeLessThanOrEqual(lock);
      if (phase < .4) expect(o.contactLockL).toBe(1);
      if (phase > .7) {
        expect(o.contactLockL).toBe(0);
        released = true;
      }
      lock = o.contactLockL;
    }
    expect(released).toBe(true);
    expect(o.grounded).toBe(true);
    expect(o.y).toBeCloseTo(ledge.deckY, 2);
  });

  it('does not force the feet below a low ledge approach during the grab', () => {
    const lip = resolveCoursePiece({
      id: 'low_ledge', kind: 'vault_block', biomeTag: 'calypso_canyon',
      x: 0, z: -1, yaw: 0, width: 4, depth: 2, height: 1.05, elevationOffset: 0,
    }, flatGround, dryWater);
    const s = createParkourState(0, .02, .4, 0);
    s.mode = 'air';
    s.grounded = false;
    const out = createParkourOutput();
    const held = makeInput({ moveForward: 1, upHeld: true });
    stepParkour(s, out, held, [lip], flatGround, dryWater);
    expect(out.ledgeGrabbedThisTick).toBe(true);
    expect(out.y).toBeGreaterThanOrEqual(.02);
    let last = out.y;
    for (let i = 0; i < 45; i++) {
      stepParkour(s, out, held, [lip], flatGround, dryWater);
      expect(out.y).toBeGreaterThanOrEqual(last - .021);
      last = out.y;
      if (out.grounded) break;
    }
    expect(out.grounded).toBe(true);
    expect(last).toBeCloseTo(lip.deckY + .02, 2);
  });

  it('8. coil_jump tucks legs with extra vertical pop; springboard launches cleanly upward', () => {
    const sCoil = createParkourState(0, 0, 0, 0);
    const sNorm = createParkourState(0, 0, 0, 0);
    const oCoil = createParkourOutput();
    const oNorm = createParkourOutput();
    stepParkour(sCoil, oCoil, makeInput({ upPressed: true, upHeld: true, downHeld: true }), [], flatGround, dryWater);
    stepParkour(sNorm, oNorm, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater);
    expect(oCoil.activeVerb).toBe('coil_jump');
    expect(oCoil.capsuleHeight).toBeCloseTo(CAPSULE_COIL_HEIGHT, 4);
    expect(oNorm.capsuleHeight).toBeCloseTo(CAPSULE_STANDING_HEIGHT, 4);
    expect(oCoil.vy).toBeGreaterThan(oNorm.vy);

    const spring = resolveCoursePiece(
      {
        id: 'spring_1',
        kind: 'springboard',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: 0,
        width: 3.0,
        depth: 3.0,
        height: 0.5,
        springLaunchSpeed: 12.5,
      },
      flatGround,
      dryWater,
    );
    const sSpring = createParkourState(0, spring.deckY + 0.15, 0, 0);
    sSpring.grounded = false;
    sSpring.mode = 'air';
    sSpring.vy = -5.0;
    const oSpring = createParkourOutput();
    let bounced = false;
    for (let i = 0; i < 10; i++) {
      stepParkour(sSpring, oSpring, makeInput(), [spring], flatGround, dryWater);
      if (oSpring.springboardTriggeredThisTick) {
        bounced = true;
        break;
      }
    }
    expect(bounced).toBe(true);
    expect(oSpring.vy).toBeGreaterThanOrEqual(12.5);
  });

  it('9. timed_skill_roll ([-0.30s, +0.12s]) retains >= 85% speed vs missed-roll stumble 45-60% drop, and snow_cushion prevents stumble', () => {
    // Pre-impact roll (-0.18s before impact)
    const sPre = createParkourState(0, 1.8, 0, 0);
    sPre.grounded = false;
    sPre.mode = 'air';
    sPre.vy = -9.5;
    sPre.vz = -10.0;
    const oPre = createParkourOutput();
    stepParkour(sPre, oPre, makeInput({ downPressed: true, downHeld: true }), [], flatGround, dryWater);
    for (let i = 0; i < 40 && !oPre.rollTriggeredThisTick; i++) {
      stepParkour(sPre, oPre, makeInput({ downHeld: true }), [], flatGround, dryWater);
    }
    expect(oPre.rollTriggeredThisTick).toBe(true);
    expect(sPre.lastRollRetainedRatio).toBeGreaterThanOrEqual(0.85);
    expect(oPre.horizSpeed / 10.0).toBeGreaterThanOrEqual(0.85);

    // Post-impact roll (+0.07s inside +0.12s grace window)
    const sPost = createParkourState(0, 0.05, 0, 0);
    sPost.grounded = false;
    sPost.mode = 'air';
    sPost.vy = -10.0;
    sPost.vz = -10.0;
    const oPost = createParkourOutput();
    stepParkour(sPost, oPost, makeInput(), [], flatGround, dryWater);
    expect(sPost.rollGraceTimer).toBeGreaterThan(0);
    for (let i = 0; i < 8; i++) {
      stepParkour(sPost, oPost, makeInput(), [], flatGround, dryWater);
    }
    stepParkour(sPost, oPost, makeInput({ downPressed: true, downHeld: true }), [], flatGround, dryWater);
    expect(oPost.rollTriggeredThisTick).toBe(true);
    expect(oPost.horizSpeed / 10.0).toBeGreaterThanOrEqual(0.85);

    // Missed roll -> stumble (45-60% drop => retained ratio 0.40-0.55)
    const sMiss = createParkourState(0, 0.05, 0, 0);
    sMiss.grounded = false;
    sMiss.mode = 'air';
    sMiss.vy = -10.0;
    sMiss.vz = -10.0;
    const oMiss = createParkourOutput();
    stepParkour(sMiss, oMiss, makeInput(), [], flatGround, dryWater);
    let stumbled = false;
    for (let i = 0; i < 30; i++) {
      stepParkour(sMiss, oMiss, makeInput(), [], flatGround, dryWater);
      if (oMiss.stumbleTriggeredThisTick) {
        stumbled = true;
        break;
      }
    }
    expect(stumbled).toBe(true);
    const dropFrac = 1 - oMiss.horizSpeed / 10.0;
    expect(dropFrac).toBeGreaterThanOrEqual(0.45);
    expect(dropFrac).toBeLessThanOrEqual(0.60);

    // Snow cushion absorbs hard drop with zero stumble
    const cushion = resolveCoursePiece(
      {
        id: 'snow_1',
        kind: 'snow_cushion',
        biomeTag: 'aurora_fjord',
        x: 0,
        z: 0,
        yaw: 0,
        width: 5,
        depth: 5,
        height: 0.7,
      },
      flatGround,
      dryWater,
    );
    const sSnow = createParkourState(0, cushion.deckY + 0.05, 0, 0);
    sSnow.grounded = false;
    sSnow.mode = 'air';
    sSnow.vy = -12.0;
    sSnow.vz = -8.0;
    const oSnow = createParkourOutput();
    let sawSnowCushion = false;
    for (let i = 0; i < 45; i++) {
      stepParkour(sSnow, oSnow, makeInput(), [cushion], flatGround, dryWater);
      expect(oSnow.stumbleTriggeredThisTick).toBe(false);
      if (oSnow.activeVerb === 'snow_cushion') sawSnowCushion = true;
    }
    expect(sawSnowCushion).toBe(true);
    expect(oSnow.activeVerb).toBe('none');
    expect(sSnow.lastVerb).toBe('none');
  });
});

describe('parkourEngine — strict oblique rejection, buffer/coyote, pendulum, thermal & Flow', () => {
  it('rejects 0/100 unintended sticky ledge grabs across all oblique angles > 70°', () => {
    const ledge = resolveCoursePiece(
      {
        id: 'oblique_ledge',
        kind: 'ledge',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -1.0,
        yaw: 0,
        width: 40.0,
        depth: 2.0,
        height: 0.45,
        elevationOffset: 2.6,
      },
      flatGround,
      dryWater,
    );

    let grabs = 0;
    const o = createParkourOutput();
    for (let i = 0; i < 100; i++) {
      // Sweep 100 angles strictly from 70.5° through 179.5° off the inward normal (0, 0, -1)
      const deg = 70.5 + (i / 99) * 109.0;
      const rad = (deg * Math.PI) / 180;
      const s = createParkourState(0, 1.2, 0.38, 0);
      s.grounded = false;
      s.mode = 'air';
      s.vx = Math.sin(rad) * 7.5;
      s.vz = -Math.cos(rad) * 7.5;
      stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [ledge], flatGround, dryWater);
      if (o.ledgeGrabbedThisTick || o.mode === 'ledge_hang' || o.mode === 'ledge_mantle') {
        grabs += 1;
      }
    }
    expect(grabs).toBe(0);
  });

  it('fires a buffered jump (165ms) on landing tick 1 and honors 135ms coyote time', () => {
    // Drop from y = 0.25 with vy = -2.5 (~0.095s to land, inside 165ms buffer; post-jump so coyote=0)
    const s = createParkourState(0, 0.25, 0, 0);
    s.grounded = false;
    s.mode = 'air';
    s.coyoteTimer = 0;
    s.vy = -2.5;
    const o = createParkourOutput();
    stepParkour(s, o, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater);
    expect(o.jumpedThisTick).toBe(false);

    let landedAndJumpedTick1 = false;
    for (let i = 0; i < 40; i++) {
      stepParkour(s, o, makeInput({ upHeld: true }), [], flatGround, dryWater);
      if (o.jumpedThisTick) {
        landedAndJumpedTick1 = true;
        expect(o.y).toBeCloseTo(0, 3);
        break;
      }
    }
    expect(landedAndJumpedTick1).toBe(true);
    expect(o.vy).toBeGreaterThan(4.5);

    // Coyote time: step off elevated air at 0.10s -> allowed; at 0.15s -> rejected
    const sc = createParkourState(0, 2.0, 0, 0);
    sc.grounded = false;
    sc.mode = 'air';
    sc.coyoteTimer = 0.135;
    for (let i = 0; i < 12; i++) {
      stepParkour(sc, o, makeInput(), [], flatGround, dryWater); // 0.10s elapsed
    }
    stepParkour(sc, o, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater);
    expect(o.jumpedThisTick).toBe(true);

    const scExp = createParkourState(0, 2.0, 0, 0);
    scExp.grounded = false;
    scExp.mode = 'air';
    scExp.coyoteTimer = 0.135;
    for (let i = 0; i < 18; i++) {
      stepParkour(scExp, o, makeInput(), [], flatGround, dryWater); // 0.15s elapsed
    }
    stepParkour(scExp, o, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater);
    expect(o.jumpedThisTick).toBe(false);
  });

  it('scales vine_anchor pendulum period as T = 2π√(L/g) across Pelagia, Aurelia, and Sahara gravities', () => {
    const L = 4.0;
    const vine = resolveCoursePiece(
      {
        id: 'vine_1',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: 0,
        z: 0,
        yaw: 0,
        width: 0.6,
        depth: 0.6,
        elevationOffset: 7.5,
        ropeLength: L,
      },
      flatGround,
      dryWater,
    );

    const gravities = [5.6, STANDARD_GRAVITY, 12.6];
    for (const g of gravities) {
      const s = createParkourState(0, 7.5 - L - CAPSULE_STANDING_HEIGHT * 0.72, 0.8, 0);
      s.grounded = false;
      s.mode = 'air';
      s.vz = -1.0;
      const o = createParkourOutput();
      // Attach to vine
      stepParkour(s, o, makeInput({ upHeld: true, upPressed: true }), [vine], flatGround, dryWater, g);
      expect(o.vineAttachedThisTick).toBe(true);
      // Set pure small-angle initial release (zero pump) to measure natural period accurately
      s.vineTheta = 0.20;
      s.vineOmega = 0;

      const crossingTimes: number[] = [];
      let prevTheta = s.vineTheta;
      for (let step = 1; step <= Math.round(12.0 / PARKOUR_FIXED_DT); step++) {
        stepParkour(s, o, makeInput({ upHeld: true }), [vine], flatGround, dryWater, g);
        if (prevTheta > 0 && s.vineTheta <= 0) {
          crossingTimes.push(step * PARKOUR_FIXED_DT);
          if (crossingTimes.length >= 2) break;
        }
        prevTheta = s.vineTheta;
      }

      expect(crossingTimes).toHaveLength(2);
      const measuredT = crossingTimes[1] - crossingTimes[0];
      const analyticT = 2 * Math.PI * Math.sqrt(L / g);
      expect(Math.abs(measuredT - analyticT) / analyticT).toBeLessThan(0.03);
    }
  });

  it('thermal_vent drives updraft vault vy >= +5.5 m/s', () => {
    const vent = resolveCoursePiece(
      {
        id: 'vent_1',
        kind: 'thermal_vent',
        biomeTag: 'obsidian_caldera',
        x: 0,
        z: 0,
        yaw: 0,
        width: 3.0,
        depth: 3.0,
        height: 0.65,
      },
      flatGround,
      dryWater,
    );
    const s = createParkourState(0, vent.deckY + 0.5, 0, 0);
    s.grounded = false;
    s.mode = 'air';
    s.vy = -2.0;
    const o = createParkourOutput();
    stepParkour(s, o, makeInput(), [vent], flatGround, dryWater);
    expect(o.thermalVaultTriggeredThisTick).toBe(true);
    expect(o.vy).toBeGreaterThanOrEqual(THERMAL_VENT_MIN_VY);
  });

  it('ramps Runner’s Flow speed into 11.5–13.5 m/s with distinct moves and rejects spam repeats', () => {
    const rail = resolveCoursePiece(
      { id: 'f_rail', kind: 'vault_rail', biomeTag: 'aurelia_mesa', x: 0, z: -0.9, yaw: 0, width: 4, depth: 0.25 },
      flatGround,
      dryWater,
    );
    const wall = resolveCoursePiece(
      { id: 'f_wall', kind: 'wall', biomeTag: 'aurelia_mesa', x: 0.6, z: -4, yaw: Math.PI / 2, width: 10, depth: 0.4, height: 5 },
      flatGround,
      dryWater,
    );

    const s = createParkourState(0, 0, 0, 0);
    s.vz = -8.8;
    const o = createParkourOutput();

    // Verb 1: slide
    stepParkour(s, o, makeInput({ moveForward: 1, downPressed: true, downHeld: true }), [], flatGround, dryWater);
    const flowAfterFirstSlide = s.flowLevel;
    expect(flowAfterFirstSlide).toBeGreaterThan(0);

    // Spam repeat: slide again immediately after ending slide -> rejected!
    s.mode = 'ground';
    s.grounded = true;
    s.vz = -8.8;
    stepParkour(s, o, makeInput({ moveForward: 1, downPressed: true, downHeld: true }), [], flatGround, dryWater);
    expect(o.flowSpamRejectedThisTick).toBe(true);
    expect(s.flowLevel).toBeCloseTo(flowAfterFirstSlide, 6);

    // Verb 2: distinct speed_vault
    s.mode = 'ground';
    s.grounded = true;
    s.x = 0;
    s.y = 0;
    s.z = 0;
    s.vz = -6.0;
    stepParkour(s, o, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(s.flowLevel).toBeGreaterThan(flowAfterFirstSlide);

    // Verb 3: distinct horiz_wall_run
    s.mode = 'air';
    s.grounded = false;
    s.x = 0.0;
    s.y = 1.0;
    s.z = -4.0;
    s.vx = 5.5;
    s.vz = -5.5;
    stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [wall], flatGround, dryWater);
    expect(o.wallRunStartedThisTick).toBe(true);

    // Verb 4: distinct timed_skill_roll
    s.mode = 'air';
    s.grounded = false;
    s.x = 0;
    s.y = 0.05;
    s.z = 20;
    s.vx = 0;
    s.vz = -10.0;
    s.vy = -10.0;
    stepParkour(s, o, makeInput({ downPressed: true, downHeld: true }), [], flatGround, dryWater);
    expect(o.rollTriggeredThisTick).toBe(true);
    expect(s.flowLevel).toBeGreaterThanOrEqual(0.8);

    // Verify Flow sprint cap sits in 11.5–13.5 m/s range
    s.mode = 'ground';
    s.grounded = true;
    s.sprintRampTimer = 2.5;
    s.flowLevel = 1.0;
    for (let i = 0; i < 120; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1 }), [], flatGround, dryWater);
      expect(Number.isFinite(o.x)).toBe(true);
      expect(Number.isFinite(o.y)).toBe(true);
      expect(Number.isFinite(o.z)).toBe(true);
    }
    expect(o.horizSpeed).toBeGreaterThanOrEqual(SPRINT_FLOW_MIN_SPEED);
    expect(o.horizSpeed).toBeLessThanOrEqual(SPRINT_FLOW_MAX_SPEED + 0.01);
  });
});

describe('parkourEngine — GR1 P0/P1 regression fixes', () => {
  it('clears lastVerb and reports activeVerb === "none" when grounded/idle after sprinting', () => {
    const s = createParkourState(0, 0, 0, 0);
    const o = createParkourOutput();
    for (let i = 0; i < 60; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1 }), [], flatGround, dryWater);
    }
    expect(o.activeVerb).toBe('sprint_ramp');

    // Stop moving on ground -> immediately clears activeVerb & lastVerb
    stepParkour(s, o, makeInput({ moveForward: 0 }), [], flatGround, dryWater);
    expect(o.activeVerb).toBe('none');
    expect(s.lastVerb).toBe('none');
  });

  it('projects vault thickness along approach dir, clamps rising terrain, and aborts on behind-rail wall', () => {
    // Wide thin rail: 8m x 0.3m (hx=4, hz=0.15)
    const rail = resolveCoursePiece(
      {
        id: 'wide_rail',
        kind: 'vault_rail',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -0.9,
        yaw: 0,
        width: 8.0,
        depth: 0.3,
        height: 0.9,
      },
      flatGround,
      dryWater,
    );
    const sPerp = createParkourState(0, 0, 0, 0);
    sPerp.vz = -8.0;
    const oPerp = createParkourOutput();
    stepParkour(sPerp, oPerp, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(oPerp.vaultTriggeredThisTick).toBe(true);
    const farFaceZ = rail.obb.cz - rail.obb.hz; // -1.05
    const pastFarFace = farFaceZ - sPerp.vaultTargetZ;
    // Previously ~5.49m past near face; now cleanly ~0.9-1.5m past far face!
    expect(pastFarFace).toBeGreaterThan(0.75);
    expect(pastFarFace).toBeLessThan(1.5);

    // Diagonal 45° vault across wide rail must not warp sideways along the 8m axis
    const sDiag = createParkourState(0, 0, 0, Math.PI / 4);
    sDiag.vx = -8.0 * Math.SQRT1_2;
    sDiag.vz = -8.0 * Math.SQRT1_2;
    const oDiag = createParkourOutput();
    stepParkour(sDiag, oDiag, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(oDiag.vaultTriggeredThisTick).toBe(true);
    const diagDist = Math.hypot(sDiag.vaultTargetX - sDiag.vaultStartX, sDiag.vaultTargetZ - sDiag.vaultStartZ);
    expect(diagDist).toBeLessThan(2.5);

    // Rising slope behind rail clamps vaultTargetY and every arc frame >= heightAt(x,z) + 0.05
    const risingSlope = (_x: number, z: number) => (z < -1.0 ? 2.4 : 0);
    const sSlope = createParkourState(0, 0, 0, 0);
    sSlope.vz = -7.0;
    const oSlope = createParkourOutput();
    stepParkour(sSlope, oSlope, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], risingSlope, dryWater);
    expect(oSlope.vaultTriggeredThisTick).toBe(true);
    expect(sSlope.vaultTargetY).toBeGreaterThanOrEqual(risingSlope(sSlope.vaultTargetX, sSlope.vaultTargetZ) + 0.05 - 1e-6);
    for (let i = 0; i < 30; i++) {
      stepParkour(sSlope, oSlope, makeInput({ moveForward: 1 }), [rail], risingSlope, dryWater);
      expect(sSlope.y).toBeGreaterThanOrEqual(risingSlope(sSlope.x, sSlope.z) - 1e-4);
    }

    // Solid wall right behind rail blocks clip-through and aborts vault to 'air'
    const backWall = resolveCoursePiece(
      {
        id: 'back_wall',
        kind: 'wall',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -1.6,
        yaw: 0,
        width: 8.0,
        depth: 0.5,
        height: 4.5,
      },
      flatGround,
      dryWater,
    );
    const wallFrontZ = backWall.obb.cz + backWall.obb.hz; // -1.35
    const sWall = createParkourState(0, 0, 0, 0);
    sWall.vz = -8.0;
    const oWall = createParkourOutput();
    stepParkour(sWall, oWall, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail, backWall], flatGround, dryWater);
    expect(oWall.vaultTriggeredThisTick).toBe(true);
    let abortedToAir = false;
    for (let i = 0; i < 40; i++) {
      stepParkour(sWall, oWall, makeInput({ moveForward: 1 }), [rail, backWall], flatGround, dryWater);
      if (i < 30 && sWall.mode === 'air') abortedToAir = true;
      expect(sWall.z).toBeGreaterThanOrEqual(wallFrontZ + CAPSULE_RADIUS - 0.01);
    }
    expect(abortedToAir).toBe(true);
  });

  it('caps zero-flow AIR_ACCEL to SPRINT_BASE_SPEED across gravities instead of inflating to 13.5 m/s', () => {
    const profile = createEmptyGravityProfile();
    const gravities = [5.6, 9.81, 12.6];

    for (const g of gravities) {
      computeGravityLocomotionProfile(g, profile);
      const s = createParkourState(0, 0, 0, 0);
      s.vz = -SPRINT_BASE_SPEED;
      s.sprintRampTimer = 2.5;
      s.flowLevel = 0;
      const o = createParkourOutput();

      // Jump straight forward holding W with zero flow
      stepParkour(s, o, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [], flatGround, dryWater, g);
      let maxHoriz = o.horizSpeed;
      for (let i = 0; i < 300; i++) {
        stepParkour(s, o, makeInput({ moveForward: 1 }), [], flatGround, dryWater, g);
        if (o.horizSpeed > maxHoriz) maxHoriz = o.horizSpeed;
        if (o.grounded) break;
      }
      expect(maxHoriz).toBeLessThanOrEqual(SPRINT_BASE_SPEED + 1e-4);
      const expectedReach = SPRINT_BASE_SPEED * ((2 * profile.jumpVelocityMps) / g);
      const measuredReach = Math.abs(s.z);
      expect(Math.abs(measuredReach - expectedReach) / expectedReach).toBeLessThan(0.05);
    }
  });

  it('releases vine swing cleanly after pre-latch Space tap (no buffer-latch trap)', () => {
    const vine = resolveCoursePiece(
      {
        id: 'trap_vine',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: 0,
        z: 0,
        yaw: 0,
        width: 0.6,
        depth: 0.6,
        elevationOffset: 7.5,
        ropeLength: 4.0,
      },
      flatGround,
      dryWater,
    );
    const vineAnchorY = vine.obb.cy - vine.obb.hy + 0.04;
    const s = createParkourState(0, vineAnchorY - 4.0 - CAPSULE_STANDING_HEIGHT * 0.72, 4.05, 0);
    s.grounded = false;
    s.mode = 'air';
    s.coyoteTimer = 0;
    s.vy = 1.0;
    s.vz = -10.0;
    const o = createParkourOutput();

    // Tap Space briefly before entering latch radius (dist ~5.69m > 5.4m) so upBufferTimer stays armed after release
    stepParkour(s, o, makeInput({ upPressed: true, upHeld: true }), [vine], flatGround, dryWater);
    expect(o.vineAttachedThisTick).toBe(false);

    let attached = false;
    let releasedTick = -1;
    for (let i = 0; i < 40; i++) {
      stepParkour(s, o, makeInput({ upHeld: false }), [vine], flatGround, dryWater);
      if (o.vineAttachedThisTick) attached = true;
      if (attached && s.mode === 'air') {
        releasedTick = i;
        break;
      }
    }
    expect(attached).toBe(true);
    expect(releasedTick).toBeGreaterThanOrEqual(0);
    expect(releasedTick * PARKOUR_FIXED_DT).toBeLessThanOrEqual(0.25);
  });

  it('blocks jump-cancel stumble exploit during post-impact roll grace and on landing tick 1', () => {
    // Case A: press jump within 0.12s after hard drop landing
    const sPost = createParkourState(0, 0.05, 0, 0);
    sPost.grounded = false;
    sPost.mode = 'air';
    sPost.vy = -10.0;
    sPost.vz = -10.0;
    const oPost = createParkourOutput();
    stepParkour(sPost, oPost, makeInput(), [], flatGround, dryWater);
    expect(sPost.rollGraceTimer).toBeGreaterThan(0);

    // Press jump during grace window without pressing crouch
    stepParkour(sPost, oPost, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater);
    expect(oPost.jumpedThisTick).toBe(false);
    expect(sPost.rollGraceTimer).toBeGreaterThan(0);

    let stumbledPost = false;
    for (let i = 0; i < 30; i++) {
      stepParkour(sPost, oPost, makeInput({ upHeld: true }), [], flatGround, dryWater);
      if (oPost.stumbleTriggeredThisTick) {
        stumbledPost = true;
        break;
      }
    }
    expect(stumbledPost).toBe(true);
    const dropPost = 1 - oPost.horizSpeed / 10.0;
    expect(dropPost).toBeGreaterThanOrEqual(0.45);
    expect(dropPost).toBeLessThanOrEqual(0.60);

    // Case B: buffer jump just before landing hard
    const sBuf = createParkourState(0, 0.05, 0, 0);
    sBuf.grounded = false;
    sBuf.mode = 'air';
    sBuf.coyoteTimer = 0;
    sBuf.vy = -10.0;
    sBuf.vz = -10.0;
    const oBuf = createParkourOutput();
    stepParkour(sBuf, oBuf, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater);
    expect(oBuf.jumpedThisTick).toBe(false);
    let stumbledBuf = false;
    for (let i = 0; i < 30; i++) {
      stepParkour(sBuf, oBuf, makeInput({ upHeld: true }), [], flatGround, dryWater);
      if (oBuf.stumbleTriggeredThisTick) {
        stumbledBuf = true;
        break;
      }
    }
    expect(stumbledBuf).toBe(true);
  });

  it('matches onFootLocomotion.ts jump velocity & apex within < 2% at 0.57g, 1.0g, and 1.28g', () => {
    const profile = createEmptyGravityProfile();
    const gravities = [5.6, 9.81, 12.6];

    for (const g of gravities) {
      computeGravityLocomotionProfile(g, profile);
      const s = createParkourState(0, 0, 0, 0);
      const o = createParkourOutput();
      stepParkour(s, o, makeInput({ upPressed: true, upHeld: true }), [], flatGround, dryWater, g);
      expect(Math.abs(o.vy - profile.jumpVelocityMps) / profile.jumpVelocityMps).toBeLessThan(0.005);

      let maxApex = o.y;
      for (let i = 0; i < 400; i++) {
        stepParkour(s, o, makeInput(), [], flatGround, dryWater, g);
        if (o.y > maxApex) maxApex = o.y;
        if (o.grounded) break;
      }
      // Both solvers use identical tick-0 jump + semi-implicit Euler integration (v0 * dt / 2 offset vs continuous v0²/2g)
      const eulerExpectedApex = profile.expectedApexM + profile.jumpVelocityMps * (PARKOUR_FIXED_DT * 0.5);
      expect(Math.abs(maxApex - eulerExpectedApex) / eulerExpectedApex).toBeLessThan(0.02);
    }
  });
});

describe('parkourEngine — R4 wall-run hand IK & vault distinction', () => {
  it('emits wall-side hand IK locked 4.2cm off the wall face on both left and right wall runs', () => {
    const wall = resolveCoursePiece(
      {
        id: 'ik_wall',
        kind: 'wall',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: 0,
        width: 40,
        depth: 0.5, // south face sits at z = +0.25
        height: 5.0,
      },
      flatGround,
      dryWater,
    );
    const southFaceZ = 0.25;

    // Running East (+X) along south face => wall is on LEFT (-Z), wallSideSign = -1
    const sLeft = createParkourState(0, 1.0, southFaceZ + CAPSULE_RADIUS + 0.25, -Math.PI / 2);
    sLeft.grounded = false;
    sLeft.mode = 'air';
    sLeft.vx = 6.2;
    sLeft.vz = -6.2;
    const oLeft = createParkourOutput();
    for (let i = 0; i < 15; i++) {
      stepParkour(sLeft, oLeft, makeInput({ moveForward: 1, upHeld: true }), [wall], flatGround, dryWater);
      expect(oLeft.mode).toBe('wall_run');
      expect(oLeft.wallSideSign).toBe(-1);
      expect(oLeft.contactLockL).toBe(1);
      expect(oLeft.contactLockR).toBe(0);
      expect(oLeft.handTargetLZ - southFaceZ).toBeCloseTo(0.027, 4);
      expect(oLeft.wallNormalX).toBeCloseTo(0, 4);
      expect(oLeft.wallNormalZ).toBeCloseTo(1, 4);
      expect(oLeft.wallDirX).toBeCloseTo(1, 4);
      expect(oLeft.wallDirZ).toBeCloseTo(0, 4);
      expect(oLeft.wallFaceZ).toBeCloseTo(southFaceZ, 4);
    }

    // Running West (-X) along south face => wall is on RIGHT (-Z), wallSideSign = +1
    const sRight = createParkourState(0, 1.0, southFaceZ + CAPSULE_RADIUS + 0.25, Math.PI / 2);
    sRight.grounded = false;
    sRight.mode = 'air';
    sRight.vx = -6.2;
    sRight.vz = -6.2;
    const oRight = createParkourOutput();
    for (let i = 0; i < 15; i++) {
      stepParkour(sRight, oRight, makeInput({ moveForward: 1, upHeld: true }), [wall], flatGround, dryWater);
      expect(oRight.mode).toBe('wall_run');
      expect(oRight.wallSideSign).toBe(1);
      expect(oRight.contactLockL).toBe(0);
      expect(oRight.contactLockR).toBe(1);
      expect(oRight.handTargetRZ - southFaceZ).toBeCloseTo(0.027, 4);
      expect(oRight.wallNormalX).toBeCloseTo(0, 4);
      expect(oRight.wallNormalZ).toBeCloseTo(1, 4);
      expect(oRight.wallDirX).toBeCloseTo(-1, 4);
      expect(oRight.wallDirZ).toBeCloseTo(0, 4);
      expect(oRight.wallFaceZ).toBeCloseTo(southFaceZ, 4);
    }
    // Exit clears wall-plane fields back to 0
    stepParkour(sRight, oRight, makeInput({ downPressed: true }), [wall], flatGround, dryWater);
    expect(oRight.mode).not.toBe('wall_run');
    expect(oRight.wallNormalX).toBe(0);
    expect(oRight.wallNormalZ).toBe(0);
    expect(oRight.wallDirX).toBe(0);
    expect(oRight.wallDirZ).toBe(0);
    expect(oRight.wallFaceX).toBe(0);
    expect(oRight.wallFaceZ).toBe(0);
  });

  it('uses single-hand speed_vault on narrow vault_rail even at sprint speed and two-hand kong_vault on vault_block', () => {
    const rail = resolveCoursePiece(
      {
        id: 'fast_rail',
        kind: 'vault_rail',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -0.9,
        yaw: 0,
        width: 4.0,
        depth: 0.25,
        height: 0.16,
      },
      flatGround,
      dryWater,
    );
    const sRail = createParkourState(0, 0, 0, 0);
    sRail.vz = -9.2; // above old 7.2 m/s threshold
    const oRail = createParkourOutput();
    stepParkour(sRail, oRail, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(oRail.vaultTriggeredThisTick).toBe(true);
    expect(oRail.activeVerb).toBe('speed_vault');
    expect(oRail.contactLockL).toBe(1);
    expect(oRail.contactLockR).toBe(0);

    const block = resolveCoursePiece(
      {
        id: 'slow_block',
        kind: 'vault_block',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -1.1,
        yaw: 0,
        width: 3.0,
        depth: 0.9,
        height: 1.05,
      },
      flatGround,
      dryWater,
    );
    const sBlock = createParkourState(0, 0, 0, 0);
    sBlock.vz = -5.5;
    const oBlock = createParkourOutput();
    stepParkour(sBlock, oBlock, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [block], flatGround, dryWater);
    expect(oBlock.vaultTriggeredThisTick).toBe(true);
    expect(oBlock.activeVerb).toBe('kong_vault');
    expect(oBlock.contactLockL).toBe(1);
    expect(oBlock.contactLockR).toBe(1);
  });

  it('advances wall-run bracing hand lead to 0.62m at y + 1.44m (2.7cm off wall face)', () => {
    const wall = resolveCoursePiece(
      {
        id: 'ik_wall_lead',
        kind: 'wall',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: 0,
        width: 40,
        depth: 0.5, // south face sits at z = +0.25
        height: 5.0,
      },
      flatGround,
      dryWater,
    );
    const southFaceZ = 0.25;
    const s = createParkourState(0, 1.0, southFaceZ + CAPSULE_RADIUS + 0.25, -Math.PI / 2);
    s.grounded = false;
    s.mode = 'air';
    s.vx = 6.2;
    s.vz = -6.2;
    const o = createParkourOutput();
    for (let i = 0; i < 8; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1, upHeld: true }), [wall], flatGround, dryWater);
      expect(o.mode).toBe('wall_run');
      expect(o.handTargetLX - o.x).toBeCloseTo(0.62, 3);
      expect(o.handTargetLY - o.y).toBeCloseTo(1.44, 3);
      expect(o.handTargetLZ - southFaceZ).toBeCloseTo(0.027, 4);
    }
  });

  it('unifies vine anchor Y (slabBottomY + 0.04), hangs pilot at (-0.37m fwd, -1.66m y), and places front-braid hands inside reach', () => {
    const vine = resolveCoursePiece(
      {
        id: 'ik_vine',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: 0,
        z: 0,
        yaw: 0,
        width: 0.6,
        depth: 0.6,
        elevationOffset: 7.5,
        ropeLength: 4.0,
      },
      flatGround,
      dryWater,
    );
    const expectedAnchorY = vine.obb.cy - vine.obb.hy + 0.04;
    const s = createParkourState(0, expectedAnchorY - 4.0 - 1.62, 0.8, 0);
    s.grounded = false;
    s.mode = 'air';
    s.vz = -1.0;
    const o = createParkourOutput();
    stepParkour(s, o, makeInput({ upHeld: true, upPressed: true }), [vine], flatGround, dryWater);
    expect(o.mode).toBe('vine_swing');
    expect(s.vineAnchorY).toBeCloseTo(expectedAnchorY, 6);
    expect(o.contactLockL).toBe(1);
    expect(o.contactLockR).toBe(1);
    expect(o.activeVinePieceId).toBe('ik_vine');
    expect(o.activeVineTheta).toBeCloseTo(s.vineTheta, 6);
    expect(o.activeVineDirX).toBeCloseTo(s.vineDirX, 6);
    expect(o.activeVineDirZ).toBeCloseTo(s.vineDirZ, 6);

    const checkVineGeometry = () => {
      const L = s.vineLength;
      const sinT = Math.sin(s.vineTheta);
      const cosT = Math.cos(s.vineTheta);
      const ropeEndX = s.vineAnchorX + s.vineDirX * (L * sinT);
      const ropeEndY = s.vineAnchorY - L * cosT;
      const ropeEndZ = s.vineAnchorZ + s.vineDirZ * (L * sinT);

      // Pilot sits 0.37m aft of ropeEnd (Wave 11A: natural bent elbows + >=0.32m eye clearance)
      expect(ropeEndZ - o.z).toBeCloseTo(-0.37, 4);
      expect(ropeEndX - o.x).toBeCloseTo(0, 4);
      expect(o.y).toBeCloseTo(ropeEndY - 1.66, 4);

      // Unit rope tangent pointing up toward anchor
      const dx = s.vineAnchorX - ropeEndX;
      const dy = s.vineAnchorY - ropeEndY;
      const dz = s.vineAnchorZ - ropeEndZ;
      const dLen = Math.hypot(dx, dy, dz);
      const ux = dx / dLen;
      const uy = dy / dLen;
      const uz = dz / dLen;

      // Exact front-braid live rope placement with smooth circular pullT blend (stack 0.133m -> 0.180m)
      const pullRaw = Math.max(0, Math.min(1, -sinT / 0.25));
      const pullT = pullRaw * pullRaw * (3 - 2 * pullRaw);
      const backStack = 0.075 + (0.146 - 0.075) * pullT;
      const fwdStack = 0.058 + (0.048 - 0.058) * pullT;
      const cArc = Math.cos(pullT * Math.PI * 0.5);
      const sArc = Math.sin(pullT * Math.PI * 0.5);
      const frontBias = 0.018 + (0.065 - 0.018) * cArc;
      const gripLateral = 0.003 + (0.024 - 0.003) * sArc;
      const nPerpX = -cosT * s.vineDirX;
      const nPerpY = -sinT;
      const nPerpZ = -cosT * s.vineDirZ;
      expect(o.handTargetLX - ropeEndX).toBeCloseTo(-ux * backStack + nPerpX * frontBias - gripLateral, 4);
      expect(o.handTargetRX - ropeEndX).toBeCloseTo(ux * fwdStack + nPerpX * frontBias + gripLateral, 4);
      expect(o.handTargetLY - o.y).toBeCloseTo(1.66 - uy * backStack + nPerpY * frontBias, 4);
      expect(o.handTargetRY - o.y).toBeCloseTo(1.66 + uy * fwdStack + nPerpY * frontBias, 4);
      expect(o.handTargetLZ - ropeEndZ).toBeCloseTo(-uz * backStack + nPerpZ * frontBias, 4);
      expect(o.handTargetRZ - ropeEndZ).toBeCloseTo(uz * fwdStack + nPerpZ * frontBias, 4);
      expect(o.handTargetRY).toBeGreaterThan(o.handTargetLY);

      // Hands stay strictly at frontBias along the rope outward normal
      const frontL =
        (o.handTargetLX - (ropeEndX - ux * backStack)) * nPerpX +
        (o.handTargetLY - (ropeEndY - uy * backStack)) * nPerpY +
        (o.handTargetLZ - (ropeEndZ - uz * backStack)) * nPerpZ;
      const frontR =
        (o.handTargetRX - (ropeEndX + ux * fwdStack)) * nPerpX +
        (o.handTargetRY - (ropeEndY + uy * fwdStack)) * nPerpY +
        (o.handTargetRZ - (ropeEndZ + uz * fwdStack)) * nPerpZ;
      expect(frontL).toBeCloseTo(frontBias, 4);
      expect(frontR).toBeCloseTo(frontBias, 4);

      // Both hands remain comfortably inside clavicle-protracted arm reach (0.135 + 0.305 + 0.275 = 0.715m) from rest shoulders (±0.232, y + 1.359, 0)
      const reachL = Math.hypot(o.handTargetLX - (o.x - 0.232), o.handTargetLY - (o.y + 1.359), o.handTargetLZ - o.z);
      const reachR = Math.hypot(o.handTargetRX - (o.x + 0.232), o.handTargetRY - (o.y + 1.359), o.handTargetRZ - o.z);
      expect(reachL).toBeLessThanOrEqual(0.65);
      expect(reachR).toBeLessThanOrEqual(0.65);
    };

    checkVineGeometry();

    // Extreme swing angles keep vine ahead of eye, hands on live rope, and inside 0.65m arm reach
    for (const extremeTheta of [-0.95, 0.95]) {
      s.vineTheta = extremeTheta;
      s.vineOmega = 0;
      stepParkour(s, o, makeInput({ upHeld: true }), [vine], flatGround, dryWater);
      expect(o.mode).toBe('vine_swing');
      checkVineGeometry();
      expect(o.activeVinePieceId).toBe('ik_vine');
      expect(o.activeVineTheta).toBeCloseTo(s.vineTheta, 6);
    }

    // Release clears active vine pendulum outputs back to '' / 0
    stepParkour(s, o, makeInput({ downPressed: true, upHeld: false }), [vine], flatGround, dryWater);
    expect(o.mode).not.toBe('vine_swing');
    expect(o.activeVinePieceId).toBe('');
    expect(o.activeVineTheta).toBe(0);
    expect(o.activeVineDirX).toBe(0);
    expect(o.activeVineDirZ).toBe(0);
  });

  it('sweeps vault rail hand targets inside deckY + 0.026..0.038m during plant and lifts smoothly on entry/release', () => {
    const rail = resolveCoursePiece(
      {
        id: 'ik_sweep_rail',
        kind: 'vault_rail',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -0.9,
        yaw: 0,
        width: 4.0,
        depth: 0.35,
        height: 0.16,
      },
      flatGround,
      dryWater,
    );
    const s = createParkourState(0, 0, 0, 0);
    s.vz = -8.5;
    const o = createParkourOutput();
    stepParkour(s, o, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(o.mode).toBe('vault');
    const initialZ = o.handTargetLZ;
    const initialY = o.handTargetLY;
    // Entry lift (+0.115m) eases from deckY + 0.141m down to palm seat deckY + 0.026m at t=0.16
    expect(initialY).toBeCloseTo(rail.deckY + 0.026 + 0.115, 3);
    expect(o.contactLockL).toBe(1);
    // Entry forward offset is clamped inside anatomical upright-vault clavicle reach (<= 0.86m ahead of capsule)
    expect(o.z - o.handTargetLZ).toBeLessThanOrEqual(0.86);

    let midSeen = false;
    let lateDecaySeen = false;
    for (let i = 0; i < 60 && s.mode === 'vault'; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1 }), [rail], flatGround, dryWater);
      if (s.mode !== 'vault') break;
      const t = s.stateTimer / Math.max(0.08, s.vaultDuration);
      expect(o.handTargetLY).toBeGreaterThanOrEqual(rail.deckY + 0.026 - 1e-4);
      if (t >= 0.16 && t <= 0.42) {
        expect(o.handTargetLY).toBeLessThanOrEqual(rail.deckY + 0.038 + 1e-4);
      } else {
        expect(o.handTargetLY).toBeLessThanOrEqual(rail.deckY + 0.026 + 0.012 + 0.12 + 1e-4);
      }
      if (t >= 0.25 && t <= 0.45) {
        midSeen = true;
        expect(o.contactLockL).toBe(1);
        expect(o.handTargetLZ).toBeLessThan(initialZ);
      }
      if (t > 0.48 && t < 0.60) {
        lateDecaySeen = true;
        expect(o.contactLockL).toBeLessThan(1);
        expect(o.contactLockL).toBeGreaterThan(0);
      }
    }
    expect(midSeen).toBe(true);
    expect(lateDecaySeen).toBe(true);

    // Triggering at max distance (0.99m from near face) still clamps pre-reach inside upright clavicle range
    const sFar = createParkourState(0, 0, -0.725 + 0.99, 0);
    sFar.vz = -8.5;
    const oFar = createParkourOutput();
    stepParkour(sFar, oFar, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(oFar.mode).toBe('vault');
    const clavDist0 = Math.hypot(
      oFar.handTargetLX - (oFar.x - 0.097),
      oFar.handTargetLY - (oFar.y + 1.06),
      oFar.handTargetLZ - (oFar.z - 0.20),
    );
    expect(clavDist0).toBeLessThanOrEqual(0.625);
  });

  it('bounds vault arcLift to 0.18m, speed_vault duration to 0.34..0.38s, and kong_vault to 0.22..0.30s', () => {
    const rail = resolveCoursePiece(
      {
        id: 'arc_rail',
        kind: 'vault_rail',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: -0.9,
        yaw: 0,
        width: 4.0,
        depth: 0.25,
        height: 0.16,
      },
      flatGround,
      dryWater,
    );
    const s = createParkourState(0, 0, 0, 0);
    s.vz = -12.0; // fast enough that clearDist / exitSpeed < 0.34s without floor
    const o = createParkourOutput();
    stepParkour(s, o, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [rail], flatGround, dryWater);
    expect(o.mode).toBe('vault');
    expect(o.activeVerb).toBe('speed_vault');
    expect(s.vaultTargetY).toBeCloseTo(0.06, 4);
    expect(s.vaultDuration).toBeGreaterThanOrEqual(0.34);
    expect(s.vaultDuration).toBeLessThanOrEqual(0.38);

    let maxArcExcess = -Infinity;
    for (let i = 0; i < 60 && s.mode === 'vault'; i++) {
      stepParkour(s, o, makeInput({ moveForward: 1 }), [rail], flatGround, dryWater);
      if (s.mode !== 'vault') break;
      const t = s.stateTimer / s.vaultDuration;
      const linearY = s.vaultStartY + (s.vaultTargetY - s.vaultStartY) * t;
      const excess = o.y - linearY;
      if (excess > maxArcExcess) maxArcExcess = excess;
    }
    expect(maxArcExcess).toBeGreaterThan(0.15);
    expect(maxArcExcess).toBeLessThanOrEqual(0.18 + 1e-4);

    // kong_vault keeps brisk 0.22..0.30s duration and clears block top
    const block = resolveCoursePiece(
      { id: 'arc_block', kind: 'vault_block', biomeTag: 'aurelia_mesa', x: 0, z: -1.3, yaw: 0, width: 3.0, depth: 1.4, height: 1.15 },
      flatGround,
      dryWater,
    );
    const sk = createParkourState(0, 0, 0, 0);
    sk.vz = -12.0;
    const ok = createParkourOutput();
    stepParkour(sk, ok, makeInput({ moveForward: 1, upPressed: true, upHeld: true }), [block], flatGround, dryWater);
    expect(ok.activeVerb).toBe('kong_vault');
    expect(sk.vaultTargetY).toBeCloseTo(block.deckY + 0.08, 4);
    expect(sk.vaultDuration).toBeGreaterThanOrEqual(0.22);
    expect(sk.vaultDuration).toBeLessThanOrEqual(0.30);
  });

  it('clamps inward wall_run entry yaw <= 0.12 rad and smoothly steers toward wallYaw', () => {
    // Wall on RIGHT (+X), normal (-1, 0), running North (-Z) => wallYaw = 0
    const wall = resolveCoursePiece(
      { id: 'yaw_wall', kind: 'wall', biomeTag: 'aurora_fjord', x: 1.0, z: 0, yaw: 0, width: 0.5, depth: 20, height: 5 },
      flatGround,
      dryWater,
    );
    const s = createParkourState(0.75 - CAPSULE_RADIUS - 0.15, 1.0, 4.0, -0.60);
    s.grounded = false;
    s.mode = 'air';
    s.vx = 5.0; // grazing ~34° into right wall
    s.vz = -7.2;
    const o = createParkourOutput();
    stepParkour(s, o, makeInput({ moveForward: 1, yawRad: -0.60, upHeld: true }), [wall], flatGround, dryWater);
    expect(o.mode).toBe('wall_run');
    expect(o.wallSideSign).toBe(1);
    expect(Math.abs(o.yawRad)).toBeLessThanOrEqual(0.12);
    const entryYawAbs = Math.abs(o.yawRad);
    for (let i = 0; i < 15; i++) {
      // Feed stale grazing input yaw to verify active tick steering converges toward wallYaw
      stepParkour(s, o, makeInput({ moveForward: 1, yawRad: -0.60, upHeld: true }), [wall], flatGround, dryWater);
    }
    expect(Math.abs(o.yawRad)).toBeLessThan(entryYawAbs * 0.25);
  });

  it('emits vault and vine approach pre-reach hand targets when upHeld', () => {
    const rail = resolveCoursePiece(
      { id: 'pre_rail', kind: 'vault_rail', biomeTag: 'aurelia_mesa', x: 0, z: -1.6, yaw: 0, width: 4.0, depth: 0.25, height: 0.16 },
      flatGround,
      dryWater,
    );
    const sv = createParkourState(0, 0, 0, 0);
    sv.vz = -6.0;
    const ov = createParkourOutput();
    // Near face z = -1.475 => dist = 1.475m (inside 1.8m pre-reach, outside 0.99m vault trigger)
    stepParkour(sv, ov, makeInput({ moveForward: 1, upHeld: true }), [rail], flatGround, dryWater);
    expect(ov.mode).toBe('ground');
    expect(ov.contactLockL).toBeGreaterThan(0);
    expect(ov.contactLockL).toBeLessThanOrEqual(0.85);
    expect(ov.contactLockR).toBe(0);
    expect(ov.handTargetLY).toBeCloseTo(rail.deckY + 0.135, 3);

    const vine = resolveCoursePiece(
      { id: 'pre_vine', kind: 'vine_anchor', biomeTag: 'calypso_canyon', x: 0, z: -4.2, yaw: 0, width: 0.6, depth: 0.6, elevationOffset: 7.5, ropeLength: 4.0 },
      flatGround,
      dryWater,
    );
    const ay = vine.obb.cy - vine.obb.hy + 0.04;
    const svine = createParkourState(0, ay - 4.0 - CAPSULE_STANDING_HEIGHT * 0.72, 0, 0);
    svine.grounded = false;
    svine.mode = 'air';
    svine.vz = -4.0;
    const ovine = createParkourOutput();
    stepParkour(svine, ovine, makeInput({ moveForward: 1, upHeld: true }), [vine], flatGround, dryWater);
    expect(ovine.mode).toBe('air');
    expect(ovine.vineAttachedThisTick).toBe(false);
    expect(ovine.contactLockL).toBeGreaterThan(0);
    expect(ovine.contactLockR).toBeGreaterThan(0);
    expect(ovine.handTargetLY).toBeGreaterThan(ovine.y + 1.45);
    expect(ovine.handTargetRY).toBeGreaterThan(ovine.y + 1.45);
  });
});

function makeRangefinderInput(overrides: Partial<JourneymanToolInput> = {}): JourneymanToolInput {
  return {
    requestedTool: 'rangefinder',
    cycleNext: false,
    cyclePrev: false,
    primaryHeld: false,
    primaryPressed: false,
    cancelPressed: false,
    playerPos: { x: 0, y: 20, z: 0 },
    playerVel: { x: 0, y: 0, z: 0 },
    eyePos: { x: 0, y: 21.62, z: 0 },
    aimDir: { x: 0, y: 0, z: -1 },
    surfaceGravity: STANDARD_GRAVITY,
    stamina: 1,
    craftPos: null,
    craftIntegrity: 1,
    isOnFoot: true,
    ...overrides,
  };
}

describe('journeymanTools rangefinder locks', () => {
  it('locks TIER1_LANDMARKS and TIER2_POIS and formats activePrompt with uppercase target label', () => {
    const reg = buildWorldInteractables('calibration', () => 0, () => -999);
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();

    const lm = TIER1_LANDMARKS.find((e) => e.worldId === 'calibration')!;
    const lmEye = { x: lm.pos.x, y: lm.pos.y + 8, z: lm.pos.z + 184 };
    const lmDx = lm.pos.x - lmEye.x;
    const lmDy = lm.pos.y - lmEye.y;
    const lmDz = lm.pos.z - lmEye.z;
    const lmDist = Math.hypot(lmDx, lmDy, lmDz);
    stepJourneymanTools(
      state,
      out,
      makeRangefinderInput({
        eyePos: lmEye,
        aimDir: { x: lmDx / lmDist, y: lmDy / lmDist, z: lmDz / lmDist },
      }),
      0.016,
      reg,
      () => 0,
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(out.rangefinderTargetLabel).toBe(lm.name);
    expect(Math.abs(out.rangefinderDistM - lmDist)).toBeLessThan(0.5);
    expect(out.activePrompt).toBe(`LOCK ${Math.round(lmDist)}M · ${lm.name.toUpperCase()}`);

    const poi = TIER2_POIS.find((e) => e.worldId === 'calibration')!;
    const poiEye = { x: poi.pos.x + 120, y: poi.pos.y + 10, z: poi.pos.z + 120 };
    const poiDx = poi.pos.x - poiEye.x;
    const poiDy = poi.pos.y - poiEye.y;
    const poiDz = poi.pos.z - poiEye.z;
    const poiDist = Math.hypot(poiDx, poiDy, poiDz);
    stepJourneymanTools(
      state,
      out,
      makeRangefinderInput({
        eyePos: poiEye,
        aimDir: { x: poiDx / poiDist, y: poiDy / poiDist, z: poiDz / poiDist },
      }),
      0.016,
      reg,
      () => 0,
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(out.rangefinderTargetLabel).toBe(poi.name);
    expect(out.activePrompt).toBe(`LOCK ${Math.round(poiDist)}M · ${poi.name.toUpperCase()}`);
  });

  it('never locks undiscovered Tier-3 secrets in rangefinder scan', () => {
    const reg = buildWorldInteractables('calibration', () => 0, () => -999);
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();
    const secret = SECRET_SITES.find((s) => s.worldId === 'calibration')!;
    const eye = { x: secret.pos.x, y: secret.pos.y + 20, z: secret.pos.z + 200 };
    const dx = secret.pos.x - eye.x;
    const dy = secret.pos.y - eye.y;
    const dz = secret.pos.z - eye.z;
    const d = Math.hypot(dx, dy, dz);

    stepJourneymanTools(
      state,
      out,
      makeRangefinderInput({
        eyePos: eye,
        aimDir: { x: dx / d, y: dy / d, z: dz / d },
      }),
      0.016,
      reg,
      () => 0,
    );
    expect(out.rangefinderTargetLabel).not.toBe(secret.name);
    expect(out.rangefinderTargetLabel).not.toBe(secret.hintTitle);
    expect(out.activePrompt).not.toContain(secret.name.toUpperCase());
    expect(out.activePrompt).not.toContain(secret.hintTitle.toUpperCase());
  });

  it('locks water surface hits via explicit waterHeightAt and registry fallback, without underwater self-lock', () => {
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();
    const regWithWater = buildWorldInteractables('calibration', () => 8, () => 18);

    // Above water looking down at water plane y=18 over lakebed y=8 (registry fallback, no 7th arg)
    stepJourneymanTools(
      state,
      out,
      makeRangefinderInput({
        eyePos: { x: 0, y: 38, z: 0 },
        aimDir: { x: 0, y: -0.5, z: -Math.sqrt(3) * 0.5 },
      }),
      0.016,
      regWithWater,
      () => 8,
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(out.rangefinderTargetLabel).toBe('WATER');
    expect(Math.abs(out.rangefinderDistM - 40)).toBeLessThan(0.5);
    expect(out.activePrompt).toMatch(/^LOCK 40M · WATER$/);

    // Explicit waterHeightAt without registry
    stepJourneymanTools(
      state,
      out,
      makeRangefinderInput({
        eyePos: { x: 0, y: 50, z: 0 },
        aimDir: { x: 0, y: -1, z: 0 },
      }),
      0.016,
      undefined,
      () => 0,
      () => 20,
    );
    expect(out.rangefinderHasLock).toBe(true);
    expect(out.rangefinderTargetLabel).toBe('WATER');
    expect(Math.abs(out.rangefinderDistM - 30)).toBeLessThan(0.5);
    expect(out.activePrompt).toBe('LOCK 30M · WATER');

    // Underwater camera looking horizontally must not self-lock onto the water ceiling
    stepJourneymanTools(
      state,
      out,
      makeRangefinderInput({
        eyePos: { x: 0, y: 12, z: 0 },
        aimDir: { x: 0, y: 0, z: -1 },
      }),
      0.016,
      undefined,
      () => 8,
      () => 18,
    );
    expect(out.rangefinderHasLock).toBe(false);
    expect(out.rangefinderTargetLabel).toBe('');
    expect(out.activePrompt).toBe('AIM RANGEFINDER');
  });
});

describe('journeymanTools repair range and repairActive guard', () => {
  it('sets REPAIR_MAX_DIST_M to 6.8 and sets repairActive strictly when inRange && primaryHeld && damaged', () => {
    expect(REPAIR_MAX_DIST_M).toBe(6.8);
    const state = createJourneymanToolState();
    const out = createJourneymanToolOutput();
    const craftPos = { x: 0, y: 20, z: -6.2 };

    const cases = [
      { dist: 6.2, held: true, integrity: 0.7, expected: true },
      { dist: 6.2, held: false, integrity: 0.7, expected: false },
      { dist: 6.2, held: true, integrity: 1.0, expected: false },
      { dist: 7.2, held: true, integrity: 0.7, expected: false },
    ] as const;

    for (const c of cases) {
      stepJourneymanTools(
        state,
        out,
        makeRangefinderInput({
          requestedTool: 'repair',
          primaryHeld: c.held,
          playerPos: { x: 0, y: 20, z: 0 },
          craftPos: { x: craftPos.x, y: craftPos.y, z: -c.dist },
          craftIntegrity: c.integrity,
        }),
        0.016,
      );
      expect(out.repairActive, `dist=${c.dist} held=${c.held} integrity=${c.integrity}`).toBe(c.expected);
    }
  });

  it('keeps ikAimWeight >= 0.82 whenever repair, grapple, or rangefinder is equipped (including idle)', () => {
    for (const tool of ['repair', 'grapple', 'rangefinder'] as const) {
      const state = createJourneymanToolState();
      const out = createJourneymanToolOutput();
      stepJourneymanTools(
        state,
        out,
        makeRangefinderInput({
          requestedTool: tool,
          primaryHeld: false,
          craftPos: { x: 0, y: 20, z: -2.5 },
          craftIntegrity: 1.0,
        }),
        0.016,
      );
      expect(out.ikAimWeight, `${tool} idle equip frame 1`).toBeGreaterThanOrEqual(0.82);
      for (let i = 0; i < 30; i++) {
        stepJourneymanTools(
          state,
          out,
          makeRangefinderInput({
            requestedTool: tool,
            primaryHeld: false,
            craftPos: { x: 0, y: 20, z: -12.0 },
            craftIntegrity: 0.7,
          }),
          0.016,
        );
      }
      expect(out.ikAimWeight, `${tool} idle out-of-range`).toBeGreaterThanOrEqual(0.82);
    }
  });
});

describe('linked movement', () => {
  function slideHop(turn: number, ticks: number) {
    const state = createParkourState(0, 0, 0, 0);
    const out = createParkourOutput();
    state.vz = -8.8;
    for (let i = 0; i <= ticks; i++) {
      stepParkour(state, out, makeInput({
        moveForward: 1, moveRight: turn, sprintHeld: true,
        downHeld: true, downPressed: i === 0, upPressed: i === ticks, upHeld: i === ticks,
      }), [], flatGround, dryWater);
    }
    return out;
  }

  it('turns a downhill grade into speed and loses momentum uphill', () => {
    function coast(grade: number) {
      const state = createParkourState(0, 0, 0, 0);
      const out = createParkourOutput();
      state.vz = -7;
      for (let i = 0; i < 60; i++) {
        stepParkour(state, out, makeInput({ moveForward: 1, downHeld: true, downPressed: i === 0 }),
          [], (_x, z) => z * grade, dryWater, STANDARD_GRAVITY);
      }
      return out.horizSpeed;
    }
    const level = coast(0);
    expect(coast(0.55)).toBeGreaterThan(7.8);
    expect(level).toBeLessThan(7);
    expect(coast(-0.55)).toBeLessThan(level - 1);
  });

  it('carves in both directions without gaining speed from steering', () => {
    const left = slideHop(-1, 24);
    const right = slideHop(1, 24);
    expect(left.vx).toBeLessThan(-2);
    expect(right.vx).toBeCloseTo(-left.vx, 5);
    expect(left.horizSpeed).toBeCloseTo(slideHop(0, 24).horizSpeed, 5);
  });

  it('rewards a timed push and still allows a late slide cancel', () => {
    const timed = slideHop(0, 24);
    const late = slideHop(0, 52);
    expect(timed.activeVerb).toBe('coil_jump');
    expect(late.jumpedThisTick).toBe(true);
    expect(timed.horizSpeed).toBeGreaterThan(8.8);
    expect(timed.horizSpeed).toBeLessThanOrEqual(SPRINT_FLOW_MAX_SPEED);
    expect(timed.horizSpeed - late.horizSpeed).toBeGreaterThan(2);
  });
});

it('releases the runner at a wall end without pinning velocity to the corner', () => {
  const wall = resolveCoursePiece({
    id: 'short_wall', kind: 'wall', biomeTag: 'aurelia_mesa',
    x: 0, z: 0, yaw: 0, width: 5, depth: 0.5, height: 5,
  }, flatGround, dryWater);
  const state = createParkourState(1.4, 1, 0.63, -Math.PI / 2);
  state.grounded = false;
  state.mode = 'air';
  state.vx = 6;
  state.vz = -6;
  const output = createParkourOutput();
  const input = makeInput({ moveForward: 1, upHeld: true, yawRad: -Math.PI / 2 });
  stepParkour(state, output, input, [wall], flatGround, dryWater, STANDARD_GRAVITY);
  expect(output.wallRunStartedThisTick).toBe(true);
  for (let tick = 0; tick < 48; tick++) {
    stepParkour(state, output, input, [wall], flatGround, dryWater, STANDARD_GRAVITY);
  }
  expect(state.mode).toBe('air');
  expect(state.x).toBeGreaterThan(4);
  expect(state.vx).toBeGreaterThan(7);
});

it('can push over a rail from a stop only with a fresh jump into the rail', () => {
  const rail = resolveCoursePiece({
    id: 'pier', kind: 'vault_rail', biomeTag: 'aurelia_mesa',
    x: 0, z: 0, yaw: 0, width: 4, depth: .42, elevationOffset: 1.15,
  }, flatGround, dryWater);
  function tryPlant(z: number, moveForward: number, upPressed: boolean) {
    const state = createParkourState(0, 0, z, 0);
    state.grounded = true;
    const out = createParkourOutput();
    stepParkour(state, out, makeInput({moveForward, upHeld: true, upPressed}),
      [rail], flatGround, dryWater, STANDARD_GRAVITY);
    return {state, out};
  }
  const z = rail.obb.hz + CAPSULE_RADIUS + .005;
  expect(tryPlant(z, -1, true).out.vaultTriggeredThisTick).toBe(false);
  expect(tryPlant(z, 1, false).out.vaultTriggeredThisTick).toBe(false);
  expect(tryPlant(z + .52, 1, true).out.vaultTriggeredThisTick).toBe(false);
  const {state, out} = tryPlant(z, 1, true);
  expect(out.vaultTriggeredThisTick).toBe(true);
  expect(state.vaultDuration).toBeGreaterThan(.38);
  expect(Math.abs(state.vaultExitVz)).toBeLessThan(3);
  for (let i = 0; i < 84; i++) {
    stepParkour(state, out, makeInput({moveForward: 1}), [rail], flatGround, dryWater, STANDARD_GRAVITY);
  }
  expect(state.z).toBeLessThan(-rail.obb.hz - CAPSULE_RADIUS);
});

it('returns a diminishing share of impact speed on a late plant without refilling on push', () => {
  const rail = resolveCoursePiece({
    id: 'pier', kind: 'vault_rail', biomeTag: 'aurelia_mesa',
    x: 0, z: 0, yaw: 0, width: 4, depth: .42, elevationOffset: 1.15,
  }, flatGround, dryWater);
  const z = rail.obb.hz + CAPSULE_RADIUS + .005;
  function impact(delay: number, otherRail = false) {
    const state = createParkourState(0, 0, z, 0);
    state.grounded = true;
    state.vz = -8.8;
    const out = createParkourOutput();
    const run = makeInput({ moveForward: 1, sprintHeld: true });
    stepParkour(state, out, run, [rail], flatGround, dryWater, STANDARD_GRAVITY);
    expect(out.sideHitThisTick).toBe(true);
    expect(state.vz).toBeCloseTo(0);
    expect(state.vaultPlantId).toBe(rail.id);
    for (let i = 0; i < delay; i++) stepParkour(state, out, run, [rail], flatGround, dryWater, STANDARD_GRAVITY);
    stepParkour(state, out, { ...run, upPressed: true, upHeld: true },
      [otherRail ? { ...rail, id: 'different' } : rail], flatGround, dryWater, STANDARD_GRAVITY);
    expect(out.vaultTriggeredThisTick).toBe(true);
    expect(state.vaultPlantTimer).toBe(0);
    return -state.vaultExitVz;
  }
  const immediate = impact(0);
  const late = impact(8);
  expect(immediate).toBeLessThan(8.8);
  expect(immediate).toBeGreaterThan(late);
  expect(late).toBeGreaterThan(4);
  expect(impact(0, true)).toBeLessThan(3);
  expect(impact(48)).toBeLessThan(3);
});

describe('directional rebound', () => {
  function touchDown(velocityY = -5, velocityZ = -8.8, changes: Partial<ParkourInput> = {}, buffer = 0) {
    const state = createParkourState(0, .02, 0);
    const out = createParkourOutput();
    state.grounded = false;
    state.coyoteTimer = 0;
    state.mode = 'air';
    state.vy = velocityY;
    state.vz = velocityZ;
    state.upBufferTimer = buffer;
    const input = makeInput({
      moveForward: 1, moveRight: 1, upPressed: true, upHeld: true, sprintHeld: true, ...changes,
    });
    stepParkour(state, out, input, [], flatGround, dryWater);
    return { state, out };
  }

  it('redirects a bounded amount of falling energy at touchdown and consumes one press', () => {
    const { state, out } = touchDown();
    const exit = Math.hypot(state.vx, state.vz);
    expect(out.reboundThisTick).toBe(true);
    expect(out.jumpedThisTick).toBe(true);
    expect(state.upBufferTimer).toBe(0);
    expect(state.vx).toBeGreaterThan(5);
    expect(state.vz).toBeLessThan(-6);
    expect(exit).toBeGreaterThan(9);
    expect(exit ** 2 - 8.8 ** 2).toBeLessThanOrEqual((5 + STANDARD_GRAVITY * PARKOUR_FIXED_DT) ** 2 / 3 + .001);
    stepParkour(state, out, makeInput({ upHeld: true }), [], flatGround, dryWater);
    expect(out.reboundThisTick).toBe(false);
    expect(out.jumpedThisTick).toBe(false);
    const capped = touchDown(-7, -10.3).state;
    expect(Math.hypot(capped.vx, capped.vz)).toBeCloseTo(10.4);
  });

  it('preserves straight jumps, stale buffers, slow steps and hard-landing priority', () => {
    for (const overrides of [{moveRight: 0}, {moveForward: -1}, {sprintHeld: false}, {downHeld: true}]) {
      expect(touchDown(-5, -8.8, overrides).out.reboundThisTick).toBe(false);
    }
    const early = touchDown(-5, -8.8, { upPressed: false }, .03);
    expect(early.out.jumpedThisTick).toBe(true);
    expect(early.out.reboundThisTick).toBe(false);
    expect(touchDown(-5, -3).out.reboundThisTick).toBe(false);
    const hard = touchDown(-10, -8.8, { downHeld: true, downPressed: true });
    expect(hard.out.reboundThisTick).toBe(false);
    expect(hard.out.jumpedThisTick).toBe(false);
    expect(hard.out.rollTriggeredThisTick).toBe(true);
  });
});

it('allows a second Space stroke late in a wall run and keeps deliberate drops immediate', () => {
  const wall = resolveCoursePiece({
    id: 'long_wall', kind: 'wall', biomeTag: 'aurelia_mesa',
    x: 0, z: 0, yaw: 0, width: 32, depth: .5, height: 6,
  }, flatGround, dryWater);
  for (const action of ['kick', 'drop', 'release']) {
    const state = createParkourState(-6, 1, .63, -Math.PI / 2);
    state.grounded = false;
    state.mode = 'air';
    state.vx = 6;
    state.vz = -6;
    const out = createParkourOutput();
    function tick(upHeld: boolean, upPressed = false, downPressed = false) {
      stepParkour(state, out, makeInput({ moveForward: 1, upHeld, upPressed, downPressed,
        yawRad: -Math.PI / 2 }), [wall], flatGround, dryWater, STANDARD_GRAVITY);
    }
    for (let i = 0; i < 48; ++i) tick(true);
    expect(state.mode).toBe('wall_run');
    if (action === 'drop') tick(false, false, true);
    else {
      for (let i = 0; i < 12; ++i) tick(false);
      expect(state.mode).toBe('wall_run');
      if (action === 'kick') tick(true, true);
      else for (let i = 0; i < 6; ++i) tick(false);
    }
    expect(state.mode).toBe('air');
    expect(out.wallKickTriggeredThisTick).toBe(action === 'kick');
    if (action === 'kick') {
      expect(state.vy).toBeGreaterThan(4);
      expect(state.vx).toBeGreaterThan(4);
      expect(state.vz).toBeGreaterThan(4);
    }
  }
});

it('catches a short sprint jump by hand, without pulling ordinary falls or crouches over rails', () => {
  const rail = resolveCoursePiece({
    id: 'catch', kind: 'vault_rail', biomeTag: 'orrery_lab',
    x: 0, z: 0, yaw: 0, width: 4, depth: .35, elevationOffset: 1.15,
  }, flatGround, dryWater);
  function attempt(peak: number, vy: number, rise: number, down = false, sprint = true) {
    const state = createParkourState(0, rail.deckY - rise, .82, 0);
    state.grounded = false;
    state.mode = 'air';
    state.vz = -7;
    state.vy = vy;
    state.airTime = 1.1;
    state.airPeakVy = peak;
    state.airDistHoriz = 7;
    const out = createParkourOutput();
    const controls = makeInput({ moveForward: 1, sprintHeld: sprint, downHeld: down });
    stepParkour(state, out, controls, [rail], flatGround, dryWater, STANDARD_GRAVITY);
    return { state, out, controls };
  }
  expect(attempt(0, -4, .18).out.vaultTriggeredThisTick).toBe(false);
  expect(attempt(5, -9, .18).out.vaultTriggeredThisTick).toBe(false);
  expect(attempt(5, -4, .18, true).out.vaultTriggeredThisTick).toBe(false);
  expect(attempt(5, -4, .18, false, false).out.vaultTriggeredThisTick).toBe(false);
  expect(attempt(5, -4, .84).out.vaultTriggeredThisTick).toBe(false);
  const { state, out, controls } = attempt(5, -4, .18);
  expect(out.activeVerb).toBe('speed_vault');
  for (let i = 0; i < 60 && state.mode === 'vault'; ++i) {
    const z = state.z;
    stepParkour(state, out, controls, [rail], flatGround, dryWater, STANDARD_GRAVITY);
    if (state.mode === 'vault') expect(z - state.z).toBeGreaterThan(5 * PARKOUR_FIXED_DT);
  }
  expect(state.z).toBeLessThan(-.6);
  expect(state.vz).toBeLessThan(-6);
});

it('preserves cross-line velocity on oblique vine grabs and mirrors the swing on each side', () => {
  const rope = resolveCoursePiece({
    id: 'sweep', kind: 'vine_anchor', biomeTag: 'calypso_canyon', x: 0, z: 0, yaw: 0,
    width: .6, depth: .6, elevationOffset: 10, ropeLength: 7.2,
  }, flatGround, dryWater);
  const pivotY = rope.obb.cy - rope.obb.hy + .04;
  const out = createParkourOutput();
  for (const side of [-1, 1]) {
    const s = createParkourState(2.6 * side, pivotY - 1.66 - 5, .37, 0);
    s.mode = 'air';
    s.grounded = false;
    s.vx = -3 * side;
    s.vz = -10;
    const input = makeInput({ upHeld: true, upPressed: true });
    stepParkour(s, out, input, [rope], flatGround, dryWater);
    expect(out.vineAttachedThisTick).toBe(true);
    expect(s.vz).toBeLessThan(-9.8);
    expect(s.vx * side).toBeLessThan(0);
    input.upPressed = false;
    let worstStep = 0;
    for (let i = 0; i < 90; i++) {
      const { x, y, z } = s;
      stepParkour(s, out, input, [rope], flatGround, dryWater);
      worstStep = Math.max(worstStep, Math.hypot(s.x - x, s.y - y, s.z - z));
      const chord = Math.hypot(s.x, s.y + 1.66 - pivotY, s.z - .37);
      expect(chord).toBeCloseTo(s.vineLength, 5);
    }
    expect(s.z).toBeLessThan(-3);
    expect(worstStep).toBeLessThan(.12);
  }
});

it('falls under gravity past a ledge during a slide, roll or stumble', () => {
  for (const mode of ['skill_roll', 'stumble', 'slide'] as const) {
    const s = createParkourState(0, 3, .05, 0);
    s.grounded = true;
    s.mode = mode;
    s.vz = -8;
    const out = createParkourOutput();
    const ledge = (_x: number, z: number) => z > 0 ? 3 : 0;
    const input = makeInput({ downHeld: mode === 'slide' });
    for (let i = 0; i < 25; i++) stepParkour(s, out, input, [], ledge, dryWater);
    expect(s.grounded).toBe(false);
    expect(s.vy).toBeCloseTo(-.2 * STANDARD_GRAVITY, 3);
    expect(s.y).toBeCloseTo(3 - .5 * STANDARD_GRAVITY * .2 * (.2 + PARKOUR_FIXED_DT), 3);
    expect(s.mode).toBe(mode === 'slide' ? 'air' : mode);
  }
});
