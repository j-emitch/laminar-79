import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createMountOrchestrator,
  FIRST_PERSON_MOUNT_DURATION_SEC,
  FIRST_PERSON_SWAP_DURATION_SEC,
} from '../src/boarding/mountOrchestrator';
import { createSpeederScene, type SpeederSceneCameraOut } from '../src/render/speederScene';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { RegionTerrain } from '../src/sim/regionTerrain';
import type { CraftTierId } from '../src/sim/types';
import { createEmptyBoardingState, type VehicleMode } from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';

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
  it('completes all 96 1P transitions (4 tiers × 12 pairs × land/water) in <= 0.95s with < 0.24 m/frame and < 6°/frame', () => {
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

            expect(posDelta, `${label} posDelta@${tick}`).toBeLessThan(0.24);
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
    expect(worstPosDelta).toBeLessThan(0.24);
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
          expect(orch.state.durationSec, label).toBeLessThanOrEqual(0.86 + 1e-6);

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
      expect(posDelta).toBeLessThan(0.24);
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
    expect(orch.state.durationSec).toBeCloseTo(0.86, 6);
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

  it('completes 8.5-9.5m 1P dock boarding in <= 0.82s and scales longer recalls to stay < 0.24 m/frame @ 60 Hz', () => {
    const dt = 1 / 60;
    const orch = createMountOrchestrator('on_foot');
    const craftPos = { x: 0, y: 0, z: 0 };
    const cases: Array<{ from: RestingMode; to: RestingMode; distX: number; tier: CraftTierId; expectScaled: boolean }> = [
      { from: 'on_foot', to: 'aircraft', distX: 8.5, tier: 'sol_drifter', expectScaled: false },
      { from: 'on_foot', to: 'aircraft', distX: 9.5, tier: 'sol_drifter', expectScaled: true },
      { from: 'on_foot', to: 'aircraft', distX: 12.0, tier: 'sol_drifter', expectScaled: true },
      { from: 'on_foot', to: 'aircraft', distX: 25.0, tier: 'stardust', expectScaled: true },
      { from: 'on_foot', to: 'aircraft', distX: 45.0, tier: 'chronos_dart', expectScaled: true },
      { from: 'on_foot', to: 'hoverboard', distX: 15.0, tier: 'velvet_saucer', expectScaled: true },
    ];

    for (const c of cases) {
      const label = `recall ${c.tier} ${c.from}->${c.to} distX=${c.distX}`;
      orch.setActiveMode(c.from);
      const started = orch.startTransition(c.to, {
        craftTier: c.tier,
        craftPos,
        craftYaw: 0,
        targetPos: { x: c.distX, y: 0, z: 0 },
        targetYaw: 0.4,
        onWater: false,
        firstPerson: true,
        startCameraPos:
          c.to === 'aircraft'
            ? { x: c.distX, y: 1.62, z: 0 }
            : { x: 0, y: 1.62, z: 0 },
        startCameraRollRad: 0.05,
        targetCameraRollRad: -0.04,
      });
      expect(started, label).toBe(true);
      if (c.expectScaled) {
        expect(orch.state.durationSec, `${label} scaled duration`).toBeGreaterThan(
          FIRST_PERSON_MOUNT_DURATION_SEC
        );
      } else {
        expect(orch.state.durationSec, `${label} base duration`).toBeCloseTo(
          FIRST_PERSON_MOUNT_DURATION_SEC,
          6
        );
      }
      if (c.distX <= 9.5) {
        expect(orch.state.durationSec, `${label} <= 0.82s`).toBeLessThanOrEqual(0.82);
      }

      let prevCam = { ...orch.state.cameraPos };
      let prevLook = { ...orch.state.cameraLookAt };
      let worstPosDelta = 0;
      let worstLookDeg = 0;
      let completed: VehicleMode | null = null;
      const maxTicks = Math.ceil(orch.state.durationSec * 60) + 10;

      for (let tick = 1; tick <= maxTicks; tick++) {
        const res = orch.step(dt, tick * dt);
        const posDelta = Math.hypot(
          orch.state.cameraPos.x - prevCam.x,
          orch.state.cameraPos.y - prevCam.y,
          orch.state.cameraPos.z - prevCam.z
        );
        const lookDeg = lookAngleDeg(prevCam, prevLook, orch.state.cameraPos, orch.state.cameraLookAt);
        if (posDelta > worstPosDelta) worstPosDelta = posDelta;
        if (lookDeg > worstLookDeg) worstLookDeg = lookDeg;
        expect(posDelta, `${label} posDelta@${tick}`).toBeLessThan(0.24);
        expect(lookDeg, `${label} lookDeg@${tick}`).toBeLessThan(6.0);
        prevCam = { ...orch.state.cameraPos };
        prevLook = { ...orch.state.cameraLookAt };
        if (res !== null) {
          completed = res;
          break;
        }
      }

      expect(completed, label).toBe(c.to);
      expect(orch.state.progress, label).toBe(1);
      expect(orch.rollRad, label).toBeCloseTo(-0.04, 6);
      expect(worstPosDelta, label).toBeLessThan(0.24);
      expect(worstLookDeg, label).toBeLessThan(6.0);
    }

    orch.dispose();
  });

  it('hides rider head/neck/hose/chains in speeder & boarding 1P and disables transition camera lag', () => {
    const enc = ENCOUNTERS.find((e) => e.id === 'calibration');
    if (!enc) throw new Error('calibration encounter missing');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const scene = createSpeederScene();
    scene.syncWorld(enc.terrainConfig.biome, terrain, enc.climateConfig, []);

    const groundY = terrain.heightAt(0, 0);
    const hb = createHoverboardState({ x: 0, y: groundY + 0.5, z: 0 }, 0);
    hb.active = true;
    const ws = createWindsurfState({ x: 0, y: groundY + 0.5, z: 0 }, 0);
    ws.active = true;
    const trans = createEmptyBoardingState();
    const camOut: SpeederSceneCameraOut = {
      active: false,
      pos: { x: 0, y: 0, z: 0 },
      lookAt: { x: 0, y: 0, z: 0 },
      fovDeg: 64,
    };

    const getPilotPart = (name: string): THREE.Object3D | undefined =>
      scene.root.getObjectByName(name);

    const baseParams = {
      mode: 'hoverboard' as VehicleMode,
      transition: trans,
      hoverboard: hb,
      windsurf: ws,
      hoverDeployAlpha: 1,
      windsurfRigRaiseAlpha: 0,
      tierAccentHex: 0x38bdf8,
      biome: enc.terrainConfig.biome,
      terrain,
      climate: enc.climateConfig,
      docks: [],
      cameraMode: 'chase' as const,
      dt: 1 / 60,
      simTime: 1.0,
    };

    try {
      // Hoverboard 3P keeps full helmet/head/neck/hose/chains visible.
      scene.update({ ...baseParams, mode: 'hoverboard', firstPerson: false }, camOut);
      expect(getPilotPart('pilot3d_head_visual')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_neck_visual')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_o2_hose')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_secondary_chains')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_head_shadow_proxy')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_head_shadow_proxy')?.castShadow).toBe(true);

      // Hoverboard 1P hides opaque head/neck/hose/chains while preserving shadow proxy.
      scene.update({ ...baseParams, mode: 'hoverboard', firstPerson: true }, camOut);
      expect(getPilotPart('pilot3d_head_visual')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_neck_visual')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_o2_hose')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_secondary_chains')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_head_shadow_proxy')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_head_shadow_proxy')?.castShadow).toBe(true);

      // Windsurf 1P also keeps them hidden; switching back to 3P restores them.
      scene.update(
        { ...baseParams, mode: 'windsurf', hoverDeployAlpha: 0, windsurfRigRaiseAlpha: 1, firstPerson: true },
        camOut
      );
      expect(getPilotPart('pilot3d_head_visual')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_neck_visual')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_o2_hose')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_secondary_chains')?.visible).toBe(false);

      scene.update(
        { ...baseParams, mode: 'windsurf', hoverDeployAlpha: 0, windsurfRigRaiseAlpha: 1, firstPerson: false },
        camOut
      );
      expect(getPilotPart('pilot3d_head_visual')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_neck_visual')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_o2_hose')?.visible).toBe(true);
      expect(getPilotPart('pilot3d_secondary_chains')?.visible).toBe(true);

      // setFirstPersonMode(true) applies to boarding transitions even when params.firstPerson is omitted.
      const safeCamY = (x: number, z: number): number =>
        Math.max(terrain.heightAt(x, z), enc.climateConfig.waterLevel) + 4.0;
      trans.active = true;
      trans.fromMode = 'aircraft';
      trans.toMode = 'hoverboard';
      trans.progress = 0.4;
      trans.pilotWorldPos = { x: 0, y: groundY, z: 0 };
      const p1Y = safeCamY(2.0, 3.0);
      trans.cameraPos = { x: 2.0, y: p1Y, z: 3.0 };
      trans.cameraLookAt = { x: 2.0, y: p1Y - 0.2, z: -7.0 };

      scene.resetCamera({ x: 0, y: groundY, z: 0 }, 0);
      scene.setFirstPersonMode(true);
      scene.update({ ...baseParams, mode: 'boarding' }, camOut);
      expect(getPilotPart('pilot3d_head_visual')?.visible).toBe(false);
      expect(getPilotPart('pilot3d_o2_hose')?.visible).toBe(false);
      // Zero exp(-14*dt) lag during 1P boarding.
      expect(camOut.pos.x).toBeCloseTo(trans.cameraPos.x, 6);
      expect(camOut.pos.y).toBeCloseTo(trans.cameraPos.y, 6);
      expect(camOut.pos.z).toBeCloseTo(trans.cameraPos.z, 6);
      expect(camOut.lookAt.x).toBeCloseTo(trans.cameraLookAt.x, 6);
      expect(camOut.lookAt.y).toBeCloseTo(trans.cameraLookAt.y, 6);
      expect(camOut.lookAt.z).toBeCloseTo(trans.cameraLookAt.z, 6);

      // Subsequent 1P boarding step tracks exactly with zero lag.
      const p2Y = safeCamY(5.5, -1.5);
      trans.cameraPos = { x: 5.5, y: p2Y, z: -1.5 };
      trans.cameraLookAt = { x: 1.5, y: p2Y - 0.2, z: -11.0 };
      scene.update({ ...baseParams, mode: 'boarding', firstPerson: true }, camOut);
      expect(camOut.pos.x).toBeCloseTo(trans.cameraPos.x, 6);
      expect(camOut.pos.y).toBeCloseTo(trans.cameraPos.y, 6);
      expect(camOut.pos.z).toBeCloseTo(trans.cameraPos.z, 6);
      expect(camOut.lookAt.x).toBeCloseTo(trans.cameraLookAt.x, 6);
      expect(camOut.lookAt.y).toBeCloseTo(trans.cameraLookAt.y, 6);
      expect(camOut.lookAt.z).toBeCloseTo(trans.cameraLookAt.z, 6);

      // instantFirstPersonCam=true disables lag even if firstPerson=false.
      const p3Y = safeCamY(-1.2, 4.0);
      trans.cameraPos = { x: -1.2, y: p3Y, z: 4.0 };
      trans.cameraLookAt = { x: -1.2, y: p3Y - 0.2, z: -6.0 };
      scene.update(
        { ...baseParams, mode: 'boarding', firstPerson: false, instantFirstPersonCam: true },
        camOut
      );
      expect(getPilotPart('pilot3d_head_visual')?.visible).toBe(true);
      expect(camOut.pos.x).toBeCloseTo(trans.cameraPos.x, 6);
      expect(camOut.pos.y).toBeCloseTo(trans.cameraPos.y, 6);
      expect(camOut.pos.z).toBeCloseTo(trans.cameraPos.z, 6);

      // Standard 3P boarding retains exp(-14*dt) smoothing.
      const prevX = camOut.pos.x;
      trans.cameraPos = { x: prevX + 4.0, y: safeCamY(prevX + 4.0, 4.0), z: 4.0 };
      scene.update(
        { ...baseParams, mode: 'boarding', firstPerson: false, instantFirstPersonCam: false },
        camOut
      );
      expect(camOut.pos.x).toBeGreaterThan(prevX);
      expect(camOut.pos.x).toBeLessThan(trans.cameraPos.x - 1.0);
    } finally {
      scene.dispose();
    }
  });

  it('guarantees all 24/24 stationary 1P and 3P mode pairs have durationSec <= 0.86s and scales 3P windsurf <-> on_foot cleanly', () => {
    const dt = 1 / 60;
    const craftPos = { x: 0, y: 0, z: 0 };
    const targetPos = realisticTargetPos('sol_drifter', craftPos, 0, false);
    const orch = createMountOrchestrator('aircraft');
    let pairCount = 0;

    for (const firstPerson of [false, true] as const) {
      for (const [fromMode, toMode] of ALL_12_ORDERED_PAIRS) {
        orch.setActiveMode(fromMode);
        const started = orch.startTransition(toMode, {
          craftTier: 'sol_drifter',
          craftPos,
          craftYaw: 0,
          targetPos,
          targetYaw: 0,
          onWater: false,
          firstPerson,
        });
        const label = `${firstPerson ? '1P' : '3P'} ${fromMode}->${toMode}`;
        expect(started, label).toBe(true);
        expect(orch.state.durationSec, label).toBeLessThanOrEqual(0.86 + 1e-6);

        let midRigAlpha: number | null = null;
        let completed: VehicleMode | null = null;
        for (let tick = 1; tick <= 55; tick++) {
          const res = orch.step(dt, tick * dt);
          if (tick === 26 && !firstPerson && (fromMode === 'on_foot' && toMode === 'windsurf')) {
            midRigAlpha = orch.windsurfRigRaiseAlpha;
          }
          if (tick === 26 && !firstPerson && (fromMode === 'windsurf' && toMode === 'on_foot')) {
            midRigAlpha = orch.windsurfRigRaiseAlpha;
          }
          if (res !== null) {
            completed = res;
            break;
          }
        }
        expect(completed, label).toBe(toMode);
        if (!firstPerson && fromMode === 'on_foot' && toMode === 'windsurf') {
          expect(orch.state.durationSec).toBeCloseTo(0.86, 6);
          expect(midRigAlpha).toBeGreaterThan(0.2);
          expect(midRigAlpha).toBeLessThan(0.95);
          expect(orch.windsurfRigRaiseAlpha).toBe(1);
        } else if (!firstPerson && fromMode === 'windsurf' && toMode === 'on_foot') {
          expect(orch.state.durationSec).toBeCloseTo(0.86, 6);
          expect(midRigAlpha).toBeGreaterThan(0.05);
          expect(midRigAlpha).toBeLessThan(0.8);
          expect(orch.windsurfRigRaiseAlpha).toBe(0);
        }
        pairCount++;
      }
    }

    expect(pairCount).toBe(24);
    orch.dispose();
  });
});

describe('first person boarding through the hatch', () => {
  for (const tier of CRAFT_TIER_IDS) {
    it(tier + ' clears the parked hull from the front, flank and stern', () => {
      const orc = createMountOrchestrator('on_foot');
      const visual = orc.getCraftMountVisual(tier);
      const pos = { x: 0, y: 0, z: 0 };
      visual.setParkedPose(pos, 0, 1, 1, false);
      visual.group.updateMatrixWorld(true);
      const meshes: THREE.Mesh[] = [];
      visual.group.traverseVisible(node => {
        if (!(node instanceof THREE.Mesh)) return;
        if (!node.material.transparent && node.material.visible) meshes.push(node);
      });
      expect(meshes.length).toBeGreaterThan(0);
      const cast = new THREE.Raycaster();
      cast.ray.direction.set(0, -1, 0);
      for (const [x, z] of [[-2, 13.8], [0, -9.2], [9, 0], [3.15, 8.65]]) {
        orc.setActiveMode('on_foot');
        orc.startTransition('aircraft', {
          craftTier: tier, craftPos: pos, craftYaw: 0,
          targetPos: { x, y: 0, z }, targetYaw: 0, onWater: false,
          firstPerson: true, startCameraPos: { x, y: 1.62, z },
        });
        let cabin = 0;
        let minimum = Infinity;
        for (let frame = 1; frame <= 120 && orc.state.active; frame++) {
          orc.step(1/60, frame/60);
          const { cameraPos, active, cabinBlend } = orc.state;
          if (!active) break;
          expect(cabinBlend).toBeGreaterThanOrEqual(cabin);
          cabin = cabinBlend ?? 0;
          if (cabin > 0) continue;
          cast.ray.origin.set(cameraPos.x, 12, cameraPos.z);
          const hit = cast.intersectObjects(meshes, false)[0];
          if (hit) minimum = Math.min(minimum, cameraPos.y - hit.point.y);
        }
        expect(minimum).toBeGreaterThan(.12);
        expect(cabin).toBeGreaterThan(.9);
        expect(orc.state.active).toBe(false);
      }
    });
  }
});
