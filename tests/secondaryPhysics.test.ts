import { describe, expect, it } from 'vitest';
import {
  computeChainMaxSegmentError,
  computeChainSag,
  computeChainTotalLength,
  computePilotTorsoCapsule,
  createPilotSecondaryState,
  DEFAULT_PILOT_ANCHORS,
  DEFAULT_PILOT_BACKPACK_AABB,
  DEFAULT_PILOT_TORSO_CAPSULE,
  isChainFinite,
  isPointInsideAABB,
  PELAGIA_GRAVITY,
  AURELIA_GRAVITY,
  SAHARA_GRAVITY,
  PILOT_CHAIN_CONFIGS,
  pushPointOutOfCapsule,
  readChainNode,
  resetPilotSecondaryState,
  SECONDARY_CHAIN_NAMES,
  stepPilotSecondaryPhysics,
  VERLET_RELAX_ITERATIONS,
  type BodyCapsule,
  type VerletChainState,
} from '../src/pilot/secondaryPhysics';
import type { Vec3 } from '../src/sim/math';

function distToCapsuleCenterline(p: Vec3, cap: Readonly<BodyCapsule>): number {
  const abx = cap.b.x - cap.a.x;
  const aby = cap.b.y - cap.a.y;
  const abz = cap.b.z - cap.a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const t = abLenSq > 1e-12
    ? Math.max(0, Math.min(1, ((p.x - cap.a.x) * abx + (p.y - cap.a.y) * aby + (p.z - cap.a.z) * abz) / abLenSq))
    : 0;
  const qx = cap.a.x + abx * t;
  const qy = cap.a.y + aby * t;
  const qz = cap.a.z + abz * t;
  return Math.hypot(p.x - qx, p.y - qy, p.z - qz);
}

function maxSegmentBendAngleRad(chain: VerletChainState): number {
  const pos = chain.positions;
  let maxAngle = 0;
  for (let i = 2; i < chain.nodeCount; i++) {
    const a = (i - 2) * 3;
    const b = (i - 1) * 3;
    const c = i * 3;
    const v1x = pos[b] - pos[a];
    const v1y = pos[b + 1] - pos[a + 1];
    const v1z = pos[b + 2] - pos[a + 2];
    const v2x = pos[c] - pos[b];
    const v2y = pos[c + 1] - pos[b + 1];
    const v2z = pos[c + 2] - pos[b + 2];
    const l1 = Math.hypot(v1x, v1y, v1z);
    const l2 = Math.hypot(v2x, v2y, v2z);
    if (l1 < 1e-9 || l2 < 1e-9) continue;
    const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (l1 * l2)));
    const ang = Math.acos(cosA);
    if (ang > maxAngle) maxAngle = ang;
  }
  return maxAngle;
}

function settle(
  gravity: number,
  steps = 240,
  wind?: Vec3,
  bodyCapsule: Readonly<BodyCapsule> | null = DEFAULT_PILOT_TORSO_CAPSULE
) {
  const state = createPilotSecondaryState();
  const dt = 1 / 60;
  for (let i = 0; i < steps; i++) {
    stepPilotSecondaryPhysics(
      state,
      {
        surfaceGravity: gravity,
        wind,
        bodyCapsule,
      },
      dt
    );
  }
  return state;
}

describe('secondaryPhysics — pilot damped Verlet soft/trailing props', () => {
  it('initializes all 5 chains with required node counts and relaxation iterations', () => {
    expect(VERLET_RELAX_ITERATIONS).toBe(4);
    expect(SECONDARY_CHAIN_NAMES).toEqual(['antenna', 'scarfTether', 'strapL', 'strapR', 'o2Hose']);

    const state = createPilotSecondaryState();
    expect(state.antenna.nodeCount).toBe(4);
    expect(state.scarfTether.nodeCount).toBe(6);
    expect(state.strapL.nodeCount).toBe(3);
    expect(state.strapR.nodeCount).toBe(3);
    expect(state.o2Hose.nodeCount).toBe(6);
    expect(state.o2Hose.dualPinned).toBe(true);
    expect(state.antenna.dualPinned).toBe(false);
    expect(state.scarfTether.dualPinned).toBe(false);
    expect(state.strapL.dualPinned).toBe(false);
    expect(state.strapR.dualPinned).toBe(false);
  });

  it('maintains zero NaN and zero explosion under 100 m/s gusts, drop impulses, dt spikes, and NaN inputs', () => {
    const state = createPilotSecondaryState();
    const out: Vec3 = { x: 0, y: 0, z: 0 };

    // 1. Extreme 100 m/s gusts (plus > 100 m/s spike) & shifting directions
    for (let i = 0; i < 120; i++) {
      const sign = i % 10 < 5 ? 1 : -1;
      stepPilotSecondaryPhysics(
        state,
        {
          wind: { x: sign * 100, y: sign * 45, z: 120 },
          velocity: { x: -sign * 20, y: 0, z: -25 },
          acceleration: { x: sign * 80, y: -60, z: -100 },
          landingDropImpulse: i % 15 === 0 ? 35 : 0,
          flowRatio: 1.0,
          surfaceGravity: SAHARA_GRAVITY,
          bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
        },
        i % 20 === 0 ? 2.5 : 1 / 60 // severe dt spike every 20 frames
      );

      for (const chain of state.chains) {
        expect(isChainFinite(chain)).toBe(true);
        const total = computeChainTotalLength(chain);
        const restTotal = chain.segmentLength * (chain.nodeCount - 1);
        expect(total).toBeLessThanOrEqual(restTotal * chain.config.maxStretchRatio + 0.03);
        expect(total).toBeGreaterThan(0);

        for (let n = 0; n < chain.nodeCount; n++) {
          readChainNode(chain, n, out);
          expect(Math.hypot(out.x, out.y, out.z)).toBeLessThan(2.5);
        }
      }
    }

    // 2. Hostile NaN/Infinity inputs and dt edge cases
    stepPilotSecondaryPhysics(
      state,
      {
        anchors: {
          antenna: { x: NaN, y: Infinity, z: -Infinity },
          o2HoseStart: { x: NaN, y: 0.242, z: -0.173 },
          o2HoseEnd: { x: 0.068, y: Infinity, z: -0.102 },
        },
        wind: { x: NaN, y: Infinity, z: NaN },
        velocity: { x: -Infinity, y: NaN, z: 10 },
        acceleration: { x: NaN, y: NaN, z: NaN },
        surfaceGravity: NaN,
        airDensity: Infinity,
        landingDropImpulse: NaN,
        speed: NaN,
        flowRatio: NaN,
        right: { x: NaN, y: 0, z: 0 },
        up: { x: 0, y: 0, z: 0 },
        forward: { x: Infinity, y: 0, z: -1 },
        bodyCapsule: { a: { x: NaN, y: 0, z: 0 }, b: { x: 0, y: 1, z: 0 }, radius: -2 },
      },
      NaN
    );
    for (const chain of state.chains) {
      expect(isChainFinite(chain)).toBe(true);
    }

    // Corrupt a buffer node directly with NaN and verify self-recovery on next step
    state.scarfTether.positions[6] = NaN;
    state.o2Hose.prevPositions[9] = Infinity;
    stepPilotSecondaryPhysics(
      state,
      {
        surfaceGravity: AURELIA_GRAVITY,
        wind: { x: 3, y: 0, z: 4 },
        landingDropImpulse: 12,
      },
      1 / 60
    );
    for (const chain of state.chains) {
      expect(isChainFinite(chain)).toBe(true);
    }
  });

  it('pins dual-pinned O2 hose endpoints exactly across head motion and stretched chords', () => {
    const state = createPilotSecondaryState();
    const chest: Vec3 = { x: 0.072, y: 0.242, z: -0.173 };
    const headBase: Vec3 = { x: 0.068, y: 0.546, z: -0.102 };
    const p0: Vec3 = { x: 0, y: 0, z: 0 };
    const pEnd: Vec3 = { x: 0, y: 0, z: 0 };

    // Normal head pitch/turn swings with wind & landing drop impulse
    for (let i = 0; i < 120; i++) {
      const t = i / 60;
      const chin: Vec3 = {
        x: headBase.x + Math.sin(t * 5) * 0.08,
        y: headBase.y + Math.cos(t * 4) * 0.04,
        z: headBase.z + Math.sin(t * 3) * 0.06,
      };
      stepPilotSecondaryPhysics(
        state,
        {
          anchors: { o2HoseStart: chest, o2HoseEnd: chin },
          wind: { x: 18, y: -4, z: 22 },
          landingDropImpulse: i === 40 ? 14 : 0,
          surfaceGravity: AURELIA_GRAVITY,
          bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
        },
        1 / 60
      );

      readChainNode(state.o2Hose, 0, p0);
      readChainNode(state.o2Hose, state.o2Hose.nodeCount - 1, pEnd);
      expect(p0.x).toBeCloseTo(chest.x, 9);
      expect(p0.y).toBeCloseTo(chest.y, 9);
      expect(p0.z).toBeCloseTo(chest.z, 9);
      expect(pEnd.x).toBeCloseTo(chin.x, 9);
      expect(pEnd.y).toBeCloseTo(chin.y, 9);
      expect(pEnd.z).toBeCloseTo(chin.z, 9);
    }

    // Over-stretched chord exceeding total rest hose length still pins endpoints exactly & stays finite
    const stretchedChin: Vec3 = { x: 0.12, y: 0.80, z: -0.05 };
    for (let i = 0; i < 30; i++) {
      stepPilotSecondaryPhysics(
        state,
        {
          anchors: { o2HoseStart: chest, o2HoseEnd: stretchedChin },
          surfaceGravity: SAHARA_GRAVITY,
        },
        1 / 60
      );
    }
    expect(isChainFinite(state.o2Hose)).toBe(true);
    readChainNode(state.o2Hose, 0, p0);
    readChainNode(state.o2Hose, 5, pEnd);
    expect(p0).toEqual(chest);
    expect(pEnd).toEqual(stretchedChin);
  });

  it('conserves segment lengths tightly across all 5 chains', () => {
    const state = settle(AURELIA_GRAVITY, 180, { x: 4, y: 0, z: 8 }, null);

    // Single-pinned chains conserve exact segment length to sub-millimeter precision when unobstructed
    expect(computeChainMaxSegmentError(state.antenna)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.scarfTether)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.strapL)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.strapR)).toBeLessThan(0.001);

    // Dual-pinned O2 hose with 4 symmetric relaxation iterations conserves segment lengths tightly
    expect(computeChainMaxSegmentError(state.o2Hose)).toBeLessThan(0.005);

    // Dynamic gust + drop impulse check
    stepPilotSecondaryPhysics(
      state,
      {
        wind: { x: 35, y: 2, z: 25 },
        landingDropImpulse: 12,
        surfaceGravity: SAHARA_GRAVITY,
        bodyCapsule: null,
      },
      1 / 60
    );
    expect(computeChainMaxSegmentError(state.antenna)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.scarfTether)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.strapL)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.strapR)).toBeLessThan(0.001);
    expect(computeChainMaxSegmentError(state.o2Hose)).toBeLessThan(0.01);
  });

  it('scales gravity droop monotonically: Sahara (12.60) > Aurelia (9.81) > Pelagia (5.60)', () => {
    // Calm air equilibrium: spring/arch stiffness opposes gravity across every chain
    const pelagia = settle(PELAGIA_GRAVITY, 300, { x: 0, y: 0, z: 0 }, null);
    const aurelia = settle(AURELIA_GRAVITY, 300, { x: 0, y: 0, z: 0 }, null);
    const sahara = settle(SAHARA_GRAVITY, 300, { x: 0, y: 0, z: 0 }, null);

    for (const name of SECONDARY_CHAIN_NAMES) {
      const sagPel = computeChainSag(pelagia[name]);
      const sagAur = computeChainSag(aurelia[name]);
      const sagSah = computeChainSag(sahara[name]);
      expect(sagAur, `${name} Aurelia > Pelagia`).toBeGreaterThan(sagPel);
      expect(sagSah, `${name} Sahara > Aurelia`).toBeGreaterThan(sagAur);
    }

    // With moderate crosswind, drape separation is even more pronounced
    const pelWind = settle(PELAGIA_GRAVITY, 300, { x: 5, y: 0, z: 5 }, null);
    const aurWind = settle(AURELIA_GRAVITY, 300, { x: 5, y: 0, z: 5 }, null);
    const sahWind = settle(SAHARA_GRAVITY, 300, { x: 5, y: 0, z: 5 }, null);
    expect(computeChainSag(sahWind.scarfTether)).toBeGreaterThan(computeChainSag(aurWind.scarfTether));
    expect(computeChainSag(aurWind.scarfTether)).toBeGreaterThan(computeChainSag(pelWind.scarfTether));
    expect(computeChainSag(sahWind.o2Hose)).toBeGreaterThan(computeChainSag(aurWind.o2Hose));
    expect(computeChainSag(aurWind.o2Hose)).toBeGreaterThan(computeChainSag(pelWind.o2Hose));
  });

  it('prevents clipping into chest/back body capsule and enforces angle clamps', () => {
    const state = createPilotSecondaryState();
    const node: Vec3 = { x: 0, y: 0, z: 0 };

    // Strong wind blowing front straps straight backward (+Z) into chest and scarf straight forward (-Z) into back
    for (let i = 0; i < 120; i++) {
      stepPilotSecondaryPhysics(
        state,
        {
          wind: { x: 0, y: 0, z: i < 60 ? 40 : -40 },
          surfaceGravity: AURELIA_GRAVITY,
          bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
        },
        1 / 60
      );

      for (const chain of state.chains) {
        const lastFree = chain.dualPinned ? chain.nodeCount - 2 : chain.nodeCount - 1;
        for (let k = 1; k <= lastFree; k++) {
          readChainNode(chain, k, node);
          expect(
            distToCapsuleCenterline(node, DEFAULT_PILOT_TORSO_CAPSULE),
            `${chain.name} node ${k} should stay outside torso capsule`
          ).toBeGreaterThanOrEqual(DEFAULT_PILOT_TORSO_CAPSULE.radius - 1e-6);
        }
      }
    }

    // Antenna stays stiff (tip remains well above anchor) and respects bend-angle limits
    const tip: Vec3 = { x: 0, y: 0, z: 0 };
    readChainNode(state.antenna, 3, tip);
    expect(tip.y).toBeGreaterThan(DEFAULT_PILOT_ANCHORS.antenna.y + 0.12);
    expect(maxSegmentBendAngleRad(state.antenna)).toBeLessThanOrEqual(
      PILOT_CHAIN_CONFIGS.antenna.maxAngleRad + 0.05
    );

    // Direct capsule helper handles exact centerline degenerate point without NaN
    const outBuf = new Float64Array(3);
    const pushed = pushPointOutOfCapsule(0, 0.25, 0.0075, DEFAULT_PILOT_TORSO_CAPSULE, 0.015, 0, 0, -1, outBuf, 0);
    expect(pushed).toBe(true);
    expect(Number.isFinite(outBuf[0]) && Number.isFinite(outBuf[1]) && Number.isFinite(outBuf[2])).toBe(true);
    expect(outBuf[2]).toBeLessThan(0.0075 - DEFAULT_PILOT_TORSO_CAPSULE.radius);

    // World-space torso capsule helper transforms pelvis + up cleanly
    const worldCap: BodyCapsule = { a: { x: 0, y: 0, z: 0 }, b: { x: 0, y: 0, z: 0 }, radius: 0 };
    computePilotTorsoCapsule({ x: 100, y: 10, z: -50 }, { x: 0, y: 1, z: 0 }, worldCap);
    expect(worldCap.a.x).toBe(100);
    expect(worldCap.a.y).toBeCloseTo(10.11, 6);
    expect(worldCap.b.y).toBeCloseTo(10.39, 6);
    expect(worldCap.radius).toBe(DEFAULT_PILOT_TORSO_CAPSULE.radius);
  });

  it('couples to pilot forward speed, Flow flutter, and landing drop impulse', () => {
    const calm = createPilotSecondaryState();
    const sprinting = createPilotSecondaryState();
    const nodeCalm: Vec3 = { x: 0, y: 0, z: 0 };
    const nodeSprint: Vec3 = { x: 0, y: 0, z: 0 };

    // Forward sprint is -Z -> relative airflow trails scarf toward +Z
    for (let i = 0; i < 90; i++) {
      stepPilotSecondaryPhysics(calm, { surfaceGravity: AURELIA_GRAVITY, velocity: { x: 0, y: 0, z: 0 } }, 1 / 60);
      stepPilotSecondaryPhysics(
        sprinting,
        { surfaceGravity: AURELIA_GRAVITY, velocity: { x: 0, y: 0, z: -12 }, flowRatio: 1.0 },
        1 / 60
      );
    }
    readChainNode(calm.scarfTether, 5, nodeCalm);
    readChainNode(sprinting.scarfTether, 5, nodeSprint);
    expect(nodeSprint.z).toBeGreaterThan(nodeCalm.z + 0.08);
    expect(nodeSprint.y).toBeGreaterThan(nodeCalm.y + 0.05);

    // Landing drop impulse produces immediate downward tip deflection
    const dropState = createPilotSecondaryState();
    for (let i = 0; i < 60; i++) {
      stepPilotSecondaryPhysics(dropState, { surfaceGravity: AURELIA_GRAVITY }, 1 / 60);
    }
    const before: Vec3 = { x: 0, y: 0, z: 0 };
    const after: Vec3 = { x: 0, y: 0, z: 0 };
    readChainNode(dropState.o2Hose, 2, before);
    for (let i = 0; i < 4; i++) {
      stepPilotSecondaryPhysics(
        dropState,
        { surfaceGravity: AURELIA_GRAVITY, landingDropImpulse: i === 0 ? 15 : 0 },
        1 / 60
      );
    }
    readChainNode(dropState.o2Hose, 2, after);
    expect(after.y).toBeLessThan(before.y - 0.01);

    // resetPilotSecondaryState cleanly returns to initial pose
    resetPilotSecondaryState(dropState);
    expect(dropState.simTime).toBe(0);
    expect(isChainFinite(dropState.o2Hose)).toBe(true);
  });

  it('keeps scarf anchor flush on right shoulder/pack collar clasp {0.183, 0.445, 0.155} with zero backpack AABB corner penetrations', () => {
    expect(DEFAULT_PILOT_ANCHORS.scarfTether).toEqual({ x: 0.183, y: 0.445, z: 0.155 });
    const state = createPilotSecondaryState(DEFAULT_PILOT_ANCHORS);
    const nA: Vec3 = { x: 0, y: 0, z: 0 };
    const nB: Vec3 = { x: 0, y: 0, z: 0 };
    let violations = 0;
    for (let i = 0; i < 240; i++) {
      const wind: Vec3 =
        i < 80 ? { x: 0, y: 0, z: -35 } : i < 160 ? { x: 35, y: 0, z: -12 } : { x: -35, y: 0, z: -12 };
      const accel: Vec3 = i >= 180 ? { x: 0, y: 0, z: 32 } : { x: 0, y: 0, z: 0 };
      stepPilotSecondaryPhysics(
        state,
        {
          anchors: DEFAULT_PILOT_ANCHORS,
          wind,
          velocity: i >= 180 ? { x: 0, y: 0, z: -12 } : { x: 0, y: 0, z: 0 },
          acceleration: accel,
          surfaceGravity: AURELIA_GRAVITY,
          bodyCapsule: DEFAULT_PILOT_TORSO_CAPSULE,
          backpackBox: DEFAULT_PILOT_BACKPACK_AABB,
        },
        1 / 60
      );
      for (let k = 0; k < state.scarfTether.nodeCount - 1; k++) {
        readChainNode(state.scarfTether, k, nA);
        readChainNode(state.scarfTether, k + 1, nB);
        if (k >= 1 && isPointInsideAABB(nA, DEFAULT_PILOT_BACKPACK_AABB, 0)) violations++;
        const mid: Vec3 = {
          x: 0.5 * (nA.x + nB.x),
          y: 0.5 * (nA.y + nB.y),
          z: 0.5 * (nA.z + nB.z),
        };
        if (isPointInsideAABB(mid, DEFAULT_PILOT_BACKPACK_AABB, 0)) violations++;
      }
    }
    expect(violations).toBe(0);
  });
});
