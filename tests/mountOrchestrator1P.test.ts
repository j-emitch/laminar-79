import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createMountOrchestrator,
  FIRST_PERSON_MOUNT_DURATION_SEC,
  FIRST_PERSON_SWAP_DURATION_SEC,
} from '../src/boarding/mountOrchestrator';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import type { CraftTierId } from '../src/sim/types';
import type { VehicleMode } from '../src/sim/vehicleMode';

type RestingMode = Exclude<VehicleMode, 'boarding'>;

const RESTING_MODES: readonly RestingMode[] = [
  'aircraft',
  'hoverboard',
  'windsurf',
  'on_foot',
];

const ALL_12_ORDERED_PAIRS: readonly [RestingMode, RestingMode][] = RESTING_MODES.flatMap((from) =>
  RESTING_MODES.filter((to) => to !== from).map((to) => [from, to] as [RestingMode, RestingMode])
);

const ON_FOOT_PAIRS: readonly [RestingMode, RestingMode][] = ALL_12_ORDERED_PAIRS.filter(
  ([from, to]) => from === 'on_foot' || to === 'on_foot'
);

const RAD_TO_DEG = 180 / Math.PI;

/** Realistic standing/speeder boarding target offset per craft tier (craft-local forward = -Z). */
function realisticTargetPos(
  tier: CraftTierId,
  craftPos: { x: number; y: number; z: number },
  craftYaw: number,
  onWater: boolean
): { x: number; y: number; z: number } {
  let lx = -2.55;
  let lz = -1.32;
  switch (tier) {
    case 'sol_drifter':
      lx = -2.55;
      lz = -1.32;
      break;
    case 'velvet_saucer':
      lx = 0.0;
      lz = 6.76;
      break;
    case 'stardust':
      lx = -2.72;
      lz = -0.18;
      break;
    case 'chronos_dart':
      lx = onWater ? -1.96 : -2.35;
      lz = -0.78;
      break;
  }
  const c = Math.cos(craftYaw);
  const s = Math.sin(craftYaw);
  return {
    x: craftPos.x + lx * c + lz * s,
    y: craftPos.y,
    z: craftPos.z - lx * s + lz * c,
  };
}

function buildCameraQuat(
  camPos: { x: number; y: number; z: number },
  lookAt: { x: number; y: number; z: number },
  rollRad: number
): THREE.Quaternion {
  const dir = new THREE.Vector3(lookAt.x - camPos.x, lookAt.y - camPos.y, lookAt.z - camPos.z).normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const m = new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), dir, up);
  const q = new THREE.Quaternion().setFromRotationMatrix(m);
  const qRoll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, -1), rollRad);
  q.multiply(qRoll);
  return q;
}

function lookAngleDeg(
  posA: { x: number; y: number; z: number },
  lookA: { x: number; y: number; z: number },
  posB: { x: number; y: number; z: number },
  lookB: { x: number; y: number; z: number }
): number {
  const a = new THREE.Vector3(lookA.x - posA.x, lookA.y - posA.y, lookA.z - posA.z).normalize();
  const b = new THREE.Vector3(lookB.x - posB.x, lookB.y - posB.y, lookB.z - posB.z).normalize();
  const dot = Math.max(-1, Math.min(1, a.dot(b)));
  return Math.acos(dot) * RAD_TO_DEG;
}

function assertFiniteVec3(v: { x: number; y: number; z: number }, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z`).toBe(true);
}

describe('MountOrchestrator 1P unbroken boarding & on_foot transitions', () => {
  it('completes all 96 1P transitions (4 tiers × 12 pairs × land/water) in <= 0.95s with < 0.15 m/frame and < 6°/frame', () => {
    const dt = 1 / 60;
    const craftPos = { x: 40, y: 12, z: -25 };
    const craftYaw = 0.55;
    const targetYaw = -0.35;
    const windDirXZ = { x: 0.7, y: 0, z: -0.7 };
    const orch = createMountOrchestrator('aircraft');

    let count = 0;
    let worstPosDelta = 0;
    let worstLookDeg = 0;
    let worstQuatDeg = 0;

    for (const tier of CRAFT_TIER_IDS) {
      for (const [fromMode, toMode] of ALL_12_ORDERED_PAIRS) {
        for (const onWater of [false, true] as const) {
          const targetPos = realisticTargetPos(tier, craftPos, craftYaw, onWater);
          const startRoll = fromMode === 'aircraft' ? 0.08 : fromMode === 'hoverboard' ? -0.10 : 0;
          const endRoll = toMode === 'aircraft' ? 0.04 : toMode === 'windsurf' ? 0.09 : 0;
          const label = `${tier} ${fromMode}->${toMode} w=${onWater}`;

          orch.setActiveMode(fromMode);
          const started = orch.startTransition(toMode, {
            craftTier: tier,
            craftPos,
            craftYaw,
            targetPos,
            targetYaw,
            onWater,
            windDirXZ,
            firstPerson: true,
            startCameraRollRad: startRoll,
            targetCameraRollRad: endRoll,
          });
          expect(started, label).toBe(true);
          expect(orch.isFirstPerson, label).toBe(true);
          expect(orch.state.durationSec, label).toBeLessThanOrEqual(0.95);
          expect(orch.rollRad, `${label} start roll`).toBeCloseTo(startRoll, 6);

          let prevCam = { ...orch.state.cameraPos };
          let prevLook = { ...orch.state.cameraLookAt };
          let prevQuat = buildCameraQuat(prevCam, prevLook, orch.rollRad);
          let prevProgress = orch.state.progress;
          let elapsed = 0;
          let completions = 0;

          for (let tick = 1; tick <= 80; tick++) {
            elapsed += dt;
            const res = orch.step(dt, elapsed);

            assertFiniteVec3(orch.state.cameraPos, `${label} cam@${tick}`);
            assertFiniteVec3(orch.state.cameraLookAt, `${label} look@${tick}`);
            assertFiniteVec3(orch.state.pilotWorldPos, `${label} pilot@${tick}`);
            expect(Number.isFinite(orch.rollRad), `${label} roll@${tick}`).toBe(true);
            expect(orch.state.progress, `${label} mono@${tick}`).toBeGreaterThanOrEqual(prevProgress - 1e-9);
            prevProgress = orch.state.progress;

            const posDelta = Math.hypot(
              orch.state.cameraPos.x - prevCam.x,
              orch.state.cameraPos.y - prevCam.y,
              orch.state.cameraPos.z - prevCam.z
            );
            const lookDeg = lookAngleDeg(prevCam, prevLook, orch.state.cameraPos, orch.state.cameraLookAt);
            const curQuat = buildCameraQuat(orch.state.cameraPos, orch.state.cameraLookAt, orch.rollRad);
            const quatDeg = prevQuat.angleTo(curQuat) * RAD_TO_DEG;

            if (posDelta > worstPosDelta) worstPosDelta = posDelta;
            if (lookDeg > worstLookDeg) worstLookDeg = lookDeg;
            if (quatDeg > worstQuatDeg) worstQuatDeg = quatDeg;

            expect(posDelta, `${label} posDelta@${tick}`).toBeLessThan(0.15);
            expect(lookDeg, `${label} lookDeg@${tick}`).toBeLessThan(6.0);
            expect(quatDeg, `${label} quatDeg@${tick}`).toBeLessThan(6.0);

            prevCam = { ...orch.state.cameraPos };
            prevLook = { ...orch.state.cameraLookAt };
            prevQuat = curQuat;

            if (res !== null) {
              completions++;
              expect(res, label).toBe(toMode);
              expect(elapsed, `${label} elapsed`).toBeLessThanOrEqual(0.95);
              expect(orch.activeMode, label).toBe(toMode);
              expect(orch.state.active, label).toBe(false);
              expect(orch.state.progress, label).toBe(1);
              expect(orch.rollRad, `${label} end roll`).toBeCloseTo(endRoll, 6);
              expect(orch.hoverDeployAlpha, label).toBe(toMode === 'hoverboard' ? 1 : 0);
              expect(orch.windsurfRigRaiseAlpha, label).toBe(toMode === 'windsurf' ? 1 : 0);
              expect(orch.step(dt, elapsed + dt), `${label} extra step`).toBeNull();
              break;
            }
          }

          expect(completions, `${label} completions`).toBe(1);
          count++;
        }
      }
    }

    expect(count).toBe(96);
    expect(worstPosDelta).toBeLessThan(0.15);
    expect(worstLookDeg).toBeLessThan(6.0);
    expect(worstQuatDeg).toBeLessThan(6.0);
    orch.dispose();
  });

  it('completes all 48 3P on_foot transitions cleanly without stalling (4 tiers × 6 pairs × land/water)', () => {
    const dt = 1 / 60;
    const craftPos = { x: -18, y: 5, z: 62 };
    const craftYaw = -0.8;
    const targetYaw = 1.1;
    const windDirXZ = { x: -0.6, y: 0, z: 0.8 };
    const orch = createMountOrchestrator('aircraft');

    let count = 0;
    for (const tier of CRAFT_TIER_IDS) {
      for (const [fromMode, toMode] of ON_FOOT_PAIRS) {
        for (const onWater of [false, true] as const) {
          const targetPos = realisticTargetPos(tier, craftPos, craftYaw, onWater);
          const label = `3P ${tier} ${fromMode}->${toMode} w=${onWater}`;

          orch.setActiveMode(fromMode);
          expect(orch.startTransition(toMode, {
            craftTier: tier,
            craftPos,
            craftYaw,
            targetPos,
            targetYaw,
            onWater,
            windDirXZ,
          }), label).toBe(true);
          expect(orch.isFirstPerson, label).toBe(false);
          expect(orch.rollRad, label).toBe(0);
          expect(orch.state.fromMode, label).toBe(fromMode);
          expect(orch.state.toMode, label).toBe(toMode);
          expect(orch.state.durationSec, label).toBeLessThanOrEqual(1.0);

          let elapsed = 0;
          let prevProgress = orch.state.progress;
          let completed: VehicleMode | null = null;
          for (let tick = 1; tick <= 90; tick++) {
            elapsed += dt;
            const res = orch.step(dt, elapsed);
            assertFiniteVec3(orch.state.cameraPos, `${label} cam`);
            assertFiniteVec3(orch.state.cameraLookAt, `${label} look`);
            assertFiniteVec3(orch.state.pilotWorldPos, `${label} pilot`);
            expect(orch.state.progress).toBeGreaterThanOrEqual(prevProgress - 1e-9);
            prevProgress = orch.state.progress;
            if (res !== null) {
              completed = res;
              break;
            }
          }

          expect(completed, label).toBe(toMode);
          expect(orch.activeMode, label).toBe(toMode);
          expect(orch.state.active, label).toBe(false);
          expect(orch.state.progress, label).toBe(1);
          expect(orch.hoverDeployAlpha, label).toBe(toMode === 'hoverboard' ? 1 : 0);
          expect(orch.windsurfRigRaiseAlpha, label).toBe(toMode === 'windsurf' ? 1 : 0);

          const expectedPose =
            toMode === 'aircraft'
              ? 'seated'
              : toMode === 'hoverboard'
                ? 'hoverboard_stance'
                : toMode === 'windsurf'
                  ? 'windsurf_stance'
                  : 'standing_idle';
          expect(orch.state.pilotPose, label).toBe(expectedPose);

          if (fromMode === 'aircraft' && toMode === 'on_foot') {
            expect(orch.state.pilotWorldPos.x).toBeCloseTo(targetPos.x, 4);
            expect(orch.state.pilotWorldPos.y).toBeCloseTo(targetPos.y, 4);
            expect(orch.state.pilotWorldPos.z).toBeCloseTo(targetPos.z, 4);
            const expectedParkedOpen = tier === 'stardust' ? 0.25 : 1;
            expect(orch.state.canopyOpen).toBeCloseTo(expectedParkedOpen, 4);
            expect(orch.state.rampDeploy).toBeCloseTo(expectedParkedOpen, 4);
          } else if (fromMode === 'on_foot' && toMode === 'aircraft') {
            expect(orch.state.canopyOpen).toBeCloseTo(0, 4);
            expect(orch.state.rampDeploy).toBeCloseTo(0, 4);
          }
          count++;
        }
      }
    }

    expect(count).toBe(48);
    orch.dispose();
  });

  it('hands off seamlessly from live kinetic 1P camera, handles 180° turn + mid-transition reversal with zero jump', () => {
    const dt = 1 / 60;
    const orch = createMountOrchestrator('on_foot');
    const craftPos = { x: 0, y: 0, z: 0 };
    const targetPos = { x: -2.55, y: 0, z: -1.32 };
    const liveCamPos = { x: -3.2, y: 1.55, z: -1.6 };
    const liveLookAt = { x: -3.2, y: 1.45, z: 8.4 }; // Facing +Z (180° opposite craft -Z!)

    expect(
      orch.startTransition('aircraft', {
        craftTier: 'sol_drifter',
        craftPos,
        craftYaw: 0,
        targetPos,
        targetYaw: Math.PI,
        onWater: false,
        firstPerson: true,
        startCameraPos: liveCamPos,
        startCameraLookAt: liveLookAt,
        startCameraRollRad: 0.16,
        targetCameraRollRad: -0.08,
      })
    ).toBe(true);

    // Frame-0 exact handoff match
    expect(orch.state.cameraPos.x).toBeCloseTo(liveCamPos.x, 6);
    expect(orch.state.cameraPos.y).toBeCloseTo(liveCamPos.y, 6);
    expect(orch.state.cameraPos.z).toBeCloseTo(liveCamPos.z, 6);
    expect(orch.rollRad).toBeCloseTo(0.16, 6);
    expect(lookAngleDeg(liveCamPos, liveLookAt, orch.state.cameraPos, orch.state.cameraLookAt)).toBeLessThan(0.01);

    // Advance halfway, then reverse back to on_foot with NO custom startCameraPos
    for (let i = 0; i < 24; i++) {
      expect(orch.step(dt, (i + 1) * dt)).toBeNull();
    }
    const midCam = { ...orch.state.cameraPos };
    const midLook = { ...orch.state.cameraLookAt };
    const midRoll = orch.rollRad;

    expect(
      orch.startTransition('on_foot', {
        craftTier: 'sol_drifter',
        craftPos,
        craftYaw: 0,
        targetPos,
        targetYaw: Math.PI * 0.5,
        onWater: false,
        firstPerson: true,
      })
    ).toBe(true);
    expect(orch.state.fromMode).toBe('aircraft');
    expect(orch.state.toMode).toBe('on_foot');
    expect(
      Math.hypot(
        orch.state.cameraPos.x - midCam.x,
        orch.state.cameraPos.y - midCam.y,
        orch.state.cameraPos.z - midCam.z
      )
    ).toBeLessThan(1e-6);
    expect(lookAngleDeg(midCam, midLook, orch.state.cameraPos, orch.state.cameraLookAt)).toBeLessThan(0.01);
    expect(orch.rollRad).toBeCloseTo(midRoll, 6);

    let prevCam = { ...orch.state.cameraPos };
    let prevLook = { ...orch.state.cameraLookAt };
    let done: VehicleMode | null = null;
    for (let i = 0; i < 80; i++) {
      const res = orch.step(dt, 0.4 + (i + 1) * dt);
      const posDelta = Math.hypot(
        orch.state.cameraPos.x - prevCam.x,
        orch.state.cameraPos.y - prevCam.y,
        orch.state.cameraPos.z - prevCam.z
      );
      const angDelta = lookAngleDeg(prevCam, prevLook, orch.state.cameraPos, orch.state.cameraLookAt);
      expect(posDelta).toBeLessThan(0.15);
      expect(angDelta).toBeLessThan(6.0);
      prevCam = { ...orch.state.cameraPos };
      prevLook = { ...orch.state.cameraLookAt };
      if (res !== null) {
        done = res;
        break;
      }
    }
    expect(done).toBe('on_foot');
    expect(orch.rollRad).toBeCloseTo(0, 6);
    orch.dispose();
  });

  it('guards NaN 1P inputs, resets flags on cancel/setActiveMode, and preserves exact 3P duration defaults', () => {
    expect(FIRST_PERSON_MOUNT_DURATION_SEC).toBeLessThanOrEqual(0.95);
    expect(FIRST_PERSON_SWAP_DURATION_SEC).toBeLessThanOrEqual(0.95);

    const orch = createMountOrchestrator('aircraft');
    expect(
      orch.startTransition('hoverboard', {
        craftTier: 'sol_drifter',
        craftPos: { x: 0, y: 0, z: 0 },
        craftYaw: 0,
        targetPos: { x: 3, y: 0, z: 0 },
        targetYaw: 0,
        onWater: false,
      })
    ).toBe(true);
    expect(orch.isFirstPerson).toBe(false);
    expect(orch.rollRad).toBe(0);
    expect(orch.state.durationSec).toBeCloseTo(1.1, 6);
    orch.cancel();

    expect(
      orch.startTransition('on_foot', {
        craftTier: 'stardust',
        craftPos: { x: 0, y: 0, z: 0 },
        craftYaw: Number.NaN,
        targetPos: { x: -2.72, y: 0, z: -0.18 },
        targetYaw: Number.POSITIVE_INFINITY,
        onWater: false,
        firstPerson: true,
        startCameraPos: { x: Number.NaN, y: 1, z: 2 },
        startCameraLookAt: { x: 0, y: 0, z: 0 },
        startCameraRollRad: Number.NaN,
        targetCameraRollRad: 99,
      })
    ).toBe(true);
    assertFiniteVec3(orch.state.cameraPos, 'guarded cam');
    assertFiniteVec3(orch.state.cameraLookAt, 'guarded look');
    expect(Number.isFinite(orch.rollRad)).toBe(true);
    orch.step(1 / 60, 1 / 60);
    orch.cancel();
    expect(orch.isFirstPerson).toBe(false);
    expect(orch.rollRad).toBe(0);
    expect(orch.activeMode).toBe('aircraft');
    orch.dispose();
  });
});
