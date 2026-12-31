import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createChronosDartMount } from '../src/boarding/mountChronosDart';
import { createMountOrchestrator } from '../src/boarding/mountOrchestrator';
import { createSolDrifterMount } from '../src/boarding/mountSolDrifter';
import { createStardustMount } from '../src/boarding/mountStardust';
import { createVelvetSaucerMount } from '../src/boarding/mountVelvetSaucer';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { instruments } from '../src/cockpit/flightInstruments';
import { BASE_HEAD_Y, BASE_HEAD_Z } from '../src/cockpit/headKinematics';
import { createHelmetVisor } from '../src/cockpit/helmetVisor';
import { LoadScope } from '../src/cockpit/loadScope';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import { getClimatePreset } from '../src/sim/climate';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import type { CraftTierId } from '../src/sim/types';
import {
  createEmptyBoardingState,
  type Pilot3DPoseKind,
  type VehicleMode,
} from '../src/sim/vehicleMode';

type RestingMode = Exclude<VehicleMode, 'boarding'>;

const ORDERED_MODE_TRANSITIONS: readonly [RestingMode, RestingMode][] = [
  ['aircraft', 'hoverboard'],
  ['hoverboard', 'aircraft'],
  ['aircraft', 'windsurf'],
  ['windsurf', 'aircraft'],
  ['hoverboard', 'windsurf'],
  ['windsurf', 'hoverboard'],
];

const ALL_PILOT_POSES: readonly Pilot3DPoseKind[] = [
  'seated',
  'standing_idle',
  'boarding_climb',
  'hoverboard_stance',
  'windsurf_stance',
];

function makeBasePilotParams(overrides: Partial<Pilot3DPoseParams> = {}): Pilot3DPoseParams {
  return {
    leanX: 0,
    leanZ: 0,
    crouch: 0,
    armReach: 0,
    sailSide: 1,
    windPull: 0.4,
    walkPhase: 0,
    breathRateHz: 0.28,
    agsmActive: false,
    boostLevel: 0,
    airborne: false,
    ...overrides,
  };
}

function assertFiniteVec3(v: { x: number; y: number; z: number }, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x finite`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y finite`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z finite`).toBe(true);
}

function assertAllObjectTransformsFinite(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    assertFiniteVec3(obj.position, `${obj.name || obj.type}.position`);
    expect(Number.isFinite(obj.rotation.x), `${obj.name || obj.type}.rotation.x finite`).toBe(true);
    expect(Number.isFinite(obj.rotation.y), `${obj.name || obj.type}.rotation.y finite`).toBe(true);
    expect(Number.isFinite(obj.rotation.z), `${obj.name || obj.type}.rotation.z finite`).toBe(true);
    assertFiniteVec3(obj.scale, `${obj.name || obj.type}.scale`);
  });
}

function auditPbrDiscipline(root: THREE.Object3D, minRoughness = 0.42, maxEmissive = 0.85): {
  materialCount: number;
  meshCount: number;
} {
  const seen = new Set<THREE.Material>();
  let meshCount = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    meshCount++;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (!mat.transparent) {
          expect(mat.roughness, `${mat.name || mat.type} roughness >= ${minRoughness}`).toBeGreaterThanOrEqual(
            minRoughness - 1e-6
          );
        }
        const hasActiveEmissive =
          mat.emissiveMap !== null || mat.emissive.r + mat.emissive.g + mat.emissive.b > 0;
        if (hasActiveEmissive) {
          expect(
            mat.emissiveIntensity,
            `${mat.name || mat.type} emissiveIntensity <= ${maxEmissive}`
          ).toBeLessThanOrEqual(maxEmissive + 1e-6);
        }
      }
      if (mat instanceof THREE.MeshPhysicalMaterial && mat.clearcoat > 0 && !mat.transparent) {
        expect(
          mat.clearcoatRoughness,
          `${mat.name || mat.type} clearcoatRoughness >= ${minRoughness}`
        ).toBeGreaterThanOrEqual(minRoughness - 1e-6);
      }
    }
  });
  return { materialCount: seen.size, meshCount };
}

function createMockCanvas2DContext(drawTextCalls?: string[]) {
  const gradient = { addColorStop: () => {} };
  const ctx: Record<string, unknown> = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    bezierCurveTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    arcTo: () => {},
    ellipse: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    resetTransform: () => {},
    setLineDash: () => {},
    drawImage: () => {},
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createPattern: () => null,
    measureText: (text: string) => ({ width: text.length * 7 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      width: Math.max(1, w),
      height: Math.max(1, h),
    }),
    putImageData: () => {},
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      width: Math.max(1, w),
      height: Math.max(1, h),
    }),
    fillText: (text: string) => {
      if (drawTextCalls) drawTextCalls.push(String(text));
    },
    strokeText: (text: string) => {
      if (drawTextCalls) drawTextCalls.push(String(text));
    },
  };
  return ctx;
}

function projectMeshNdcBounds(
  root: THREE.Object3D,
  camera: THREE.PerspectiveCamera
): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minDepth: number;
  vertexCount: number;
} {
  root.updateWorldMatrix(true, true);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const v = new THREE.Vector3();
  const camV = new THREE.Vector3();
  const ndc = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minDepth = Infinity;
  let vertexCount = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    const posAttr = obj.geometry.getAttribute('position');
    if (!posAttr) return;
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(obj.matrixWorld);
      camV.copy(v).applyMatrix4(camera.matrixWorldInverse);
      const depth = -camV.z;
      if (depth < minDepth) minDepth = depth;
      ndc.copy(v).project(camera);
      if (ndc.x < minX) minX = ndc.x;
      if (ndc.x > maxX) maxX = ndc.x;
      if (ndc.y < minY) minY = ndc.y;
      if (ndc.y > maxY) maxY = ndc.y;
      vertexCount++;
    }
  });

  return { minX, maxX, minY, maxY, minDepth, vertexCount };
}

function projectPointNdc(
  localPoint: THREE.Vector3,
  parent: THREE.Object3D,
  camera: THREE.PerspectiveCamera
): { x: number; y: number; z: number; depth: number } {
  parent.updateWorldMatrix(true, true);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const world = localPoint.clone().applyMatrix4(parent.matrixWorld);
  const camSpace = world.clone().applyMatrix4(camera.matrixWorldInverse);
  const ndc = world.project(camera);
  return { x: ndc.x, y: ndc.y, z: ndc.z, depth: -camSpace.z };
}

describe('createMountOrchestrator', () => {
  it('completes all 48 transitions (4 tiers × 6 ordered pairs × land/water) cleanly within <= 1.15 s', () => {
    const dt = 1 / 60;
    const craftPos = { x: 120, y: 14, z: -80 };
    const targetPos = { x: 126, y: 14, z: -76 };
    const windDirXZ = { x: 0.8, y: 0, z: -0.6 };

    const orch = createMountOrchestrator('aircraft');
    let transitionCount = 0;

    for (const tier of CRAFT_TIER_IDS) {
      for (const [fromMode, toMode] of ORDERED_MODE_TRANSITIONS) {
        for (const onWater of [false, true] as const) {
          orch.setActiveMode(fromMode);
          expect(orch.activeMode).toBe(fromMode);

          const started = orch.startTransition(toMode, {
            craftTier: tier,
            craftPos,
            craftYaw: 0.45,
            targetPos,
            targetYaw: -0.3,
            onWater,
            windDirXZ,
          });
          expect(started, `${tier} ${fromMode}->${toMode} onWater=${onWater}`).toBe(true);
          expect(orch.activeMode).toBe('boarding');
          expect(orch.state.active).toBe(true);
          expect(orch.state.durationSec).toBeLessThanOrEqual(1.15);

          let elapsed = 0;
          let prevProgress = orch.state.progress;
          let completedResult: VehicleMode | null = null;
          let completionCount = 0;

          for (let tick = 1; tick <= 120; tick++) {
            elapsed += dt;
            const res = orch.step(dt, elapsed);

            assertFiniteVec3(orch.state.cameraPos, `${tier}/${fromMode}->${toMode}/w=${onWater} cam`);
            assertFiniteVec3(orch.state.cameraLookAt, `${tier}/${fromMode}->${toMode}/w=${onWater} look`);
            assertFiniteVec3(orch.state.pilotWorldPos, `${tier}/${fromMode}->${toMode}/w=${onWater} pilot`);
            expect(Number.isFinite(orch.state.pilotYaw)).toBe(true);
            expect(orch.state.progress).toBeGreaterThanOrEqual(prevProgress - 1e-9);
            expect(orch.state.progress).toBeLessThanOrEqual(1);
            prevProgress = orch.state.progress;

            if (res !== null) {
              completionCount++;
              completedResult = res;
              expect(res).toBe(toMode);
              expect(orch.state.active).toBe(false);
              expect(orch.state.progress).toBe(1);
              expect(elapsed).toBeLessThanOrEqual(1.15 + dt);
              // Subsequent step must return null (exact completion tick only)
              expect(orch.step(dt, elapsed + dt)).toBeNull();
              break;
            } else {
              expect(orch.state.active).toBe(true);
              expect(orch.activeMode).toBe('boarding');
            }
          }

          expect(completionCount, `${tier} ${fromMode}->${toMode} onWater=${onWater}`).toBe(1);
          expect(completedResult).toBe(toMode);
          expect(orch.activeMode).toBe(toMode);
          expect(orch.hoverDeployAlpha).toBe(toMode === 'hoverboard' ? 1 : 0);
          expect(orch.windsurfRigRaiseAlpha).toBe(toMode === 'windsurf' ? 1 : 0);
          transitionCount++;
        }
      }
    }

    expect(transitionCount).toBe(48);
    orch.dispose();
  });

  it('caches lazy craft mount visuals stably and supports guards, cancel(), and idempotent dispose()', () => {
    const orch = createMountOrchestrator('aircraft');

    expect(orch.startTransition('boarding', {
      craftTier: 'sol_drifter',
      craftPos: { x: 0, y: 0, z: 0 },
      craftYaw: 0,
      targetPos: { x: 3, y: 0, z: 0 },
      targetYaw: 0,
      onWater: false,
    })).toBe(false);

    expect(orch.startTransition('aircraft', {
      craftTier: 'sol_drifter',
      craftPos: { x: 0, y: 0, z: 0 },
      craftYaw: 0,
      targetPos: { x: 3, y: 0, z: 0 },
      targetYaw: 0,
      onWater: false,
    })).toBe(false);

    expect(
      orch.startTransition('hoverboard', {
        craftTier: 'chronos_dart',
        craftPos: { x: 0, y: 0, z: 0 },
        craftYaw: 0,
        targetPos: { x: 4, y: 0, z: 0 },
        targetYaw: 0,
        onWater: false,
      })
    ).toBe(true);
    expect(orch.step(Number.NaN, 0.1)).toBeNull();
    expect(orch.step(-0.5, 0.2)).toBeNull();
    expect(orch.step(0, 0.3)).toBeNull();
    orch.cancel();
    expect(orch.state.active).toBe(false);
    expect(orch.activeMode).toBe('aircraft');

    const cachedRefs = new Map<CraftTierId, ReturnType<typeof orch.getCraftMountVisual>>();
    for (const tier of CRAFT_TIER_IDS) {
      const a = orch.getCraftMountVisual(tier);
      const b = orch.getCraftMountVisual(tier);
      expect(a).toBe(b);
      expect(a.group).toBeInstanceOf(THREE.Group);
      cachedRefs.set(tier, a);
    }
    expect(cachedRefs.size).toBe(4);

    // Idempotent dispose()
    expect(() => orch.dispose()).not.toThrow();
    expect(() => orch.dispose()).not.toThrow();
  });
});

describe('individual craft mount factories', () => {
  const craftCases: readonly {
    tier: CraftTierId;
    create: () => {
      visual: {
        group: THREE.Group;
        updateTransition: (s: ReturnType<typeof createEmptyBoardingState>, dt: number, simTime: number) => void;
        setParkedPose: (pos: { x: number; y: number; z: number }, yaw: number, canopy: number, ramp: number, onWater: boolean) => void;
        dispose: () => void;
      };
      durationSec: number;
      computeKeyframes: (
        state: ReturnType<typeof createEmptyBoardingState>,
        progress: number,
        out: ReturnType<typeof createEmptyBoardingState>
      ) => void;
    };
    verifyArticulation: (group: THREE.Group, onWaterCheck: () => void) => void;
  }[] = [
    {
      tier: 'sol_drifter',
      create: createSolDrifterMount,
      verifyArticulation: (group, setOpenWater) => {
        const canopyPivot = group.getObjectByName('sol_drifter_canopy_pivot')!;
        const ladderUpper = group.getObjectByName('sol_drifter_ladder_upper')!;
        const ladderHatch = group.getObjectByName('sol_drifter_ladder_hatch')!;
        const waterFloats = group.getObjectByName('sol_drifter_water_floats')!;
        expect(canopyPivot).toBeDefined();
        expect(ladderUpper).toBeDefined();
        expect(ladderHatch).toBeDefined();
        expect(waterFloats).toBeDefined();

        expect(canopyPivot.rotation.x).toBeCloseTo(0, 4);
        expect(ladderUpper.visible).toBe(false);
        expect(waterFloats.visible).toBe(false);

        setOpenWater();
        expect(canopyPivot.rotation.x).toBeCloseTo((52 * Math.PI) / 180, 3);
        expect(ladderUpper.visible).toBe(true);
        expect(ladderHatch.rotation.z).toBeGreaterThan(1.5);
        expect(waterFloats.visible).toBe(true);
      },
    },
    {
      tier: 'velvet_saucer',
      create: createVelvetSaucerMount,
      verifyArticulation: (group, setOpenWater) => {
        const slide0 = group.getObjectByName('velvet_saucer_iris_slide_0')!;
        const petal0 = group.getObjectByName('velvet_saucer_iris_petal_0')!;
        const rampRoot = group.getObjectByName('velvet_saucer_boarding_ramp')!;
        const landingPads = group.getObjectByName('velvet_saucer_landing_pads')!;
        expect(slide0).toBeDefined();
        expect(petal0).toBeDefined();
        expect(rampRoot).toBeDefined();
        expect(landingPads).toBeDefined();

        const closedZ = slide0.position.z;
        expect(petal0.rotation.x).toBeCloseTo(0, 4);
        expect(rampRoot.visible).toBe(false);
        expect(landingPads.position.y).toBeCloseTo(0, 4);

        setOpenWater();
        expect(slide0.position.z).toBeGreaterThan(closedZ + 0.3);
        expect(petal0.rotation.x).toBeCloseTo(1.18, 2);
        expect(petal0.rotation.y).toBeCloseTo(0.42, 2);
        expect(rampRoot.visible).toBe(true);
        expect(landingPads.position.y).toBeCloseTo(0.09, 3);
      },
    },
    {
      tier: 'stardust',
      create: createStardustMount,
      verifyArticulation: (group, setOpenWater) => {
        const hullGroup = group.getObjectByName('stardust_hull_group')!;
        const portDoor = group.getObjectByName('stardust_gullwing_port')!;
        const stbdDoor = group.getObjectByName('stardust_gullwing_starboard')!;
        const plasmaPad = group.getObjectByName('stardust_plasma_pad')!;
        expect(hullGroup).toBeDefined();
        expect(portDoor).toBeDefined();
        expect(stbdDoor).toBeDefined();
        expect(plasmaPad).toBeDefined();

        expect(portDoor.rotation.z).toBeCloseTo(0, 4);
        expect(stbdDoor.rotation.z).toBeCloseTo(0, 4);
        expect(plasmaPad.visible).toBe(false);
        expect(hullGroup.position.y).toBeCloseTo(0, 3);

        setOpenWater();
        expect(portDoor.rotation.z).toBeCloseTo((-68 * Math.PI) / 180, 3);
        expect(stbdDoor.rotation.z).toBeCloseTo((68 * Math.PI) / 180, 3);
        expect(plasmaPad.visible).toBe(true);
        expect(hullGroup.position.y).toBeGreaterThan(0.45);
      },
    },
    {
      tier: 'chronos_dart',
      create: createChronosDartMount,
      verifyArticulation: (group, setOpenWater) => {
        const hullRoot = group.getObjectByName('chronos_hull_root')!;
        const canopyRail = group.getObjectByName('chronos_canopy_rail')!;
        const railLeft = group.getObjectByName('chronos_rail_left')!;
        const railRight = group.getObjectByName('chronos_rail_right')!;
        const hydroDock = group.getObjectByName('chronos_hydrofoil_dock')!;
        expect(hullRoot).toBeDefined();
        expect(canopyRail).toBeDefined();
        expect(railLeft).toBeDefined();
        expect(railRight).toBeDefined();
        expect(hydroDock).toBeDefined();

        expect(canopyRail.position.z).toBeCloseTo(0, 4);
        expect(railLeft.visible).toBe(false);
        expect(railRight.visible).toBe(false);
        expect(hydroDock.visible).toBe(false);
        expect(hullRoot.position.y).toBeCloseTo(0, 3);

        setOpenWater();
        expect(canopyRail.position.z).toBeCloseTo(-1.35, 3);
        expect(railLeft.visible).toBe(true);
        expect(railRight.visible).toBe(true);
        expect(hydroDock.visible).toBe(true);
        expect(hullRoot.position.y).toBeGreaterThan(0.44);
      },
    },
  ];

  for (const spec of craftCases) {
    it(`${spec.tier}: duration, land/water parked pose, articulation, PBR bounds, keyframes, and idempotent dispose()`, () => {
      const mount = spec.create();
      expect(mount.durationSec).toBeCloseTo(1.1, 4);

      const pos = { x: 10, y: 2, z: -15 };
      mount.visual.setParkedPose(pos, 0.35, 0, 0, false);
      expect(mount.visual.group.position.x).toBeCloseTo(10, 4);
      expect(mount.visual.group.position.y).toBeCloseTo(2, 4);
      expect(mount.visual.group.position.z).toBeCloseTo(-15, 4);
      expect(mount.visual.group.rotation.y).toBeCloseTo(0.35, 4);

      const stowedPbr = auditPbrDiscipline(mount.visual.group, 0.42, 0.85);
      expect(stowedPbr.meshCount).toBeGreaterThan(10);
      expect(stowedPbr.materialCount).toBeGreaterThan(3);

      spec.verifyArticulation(mount.visual.group, () => {
        mount.visual.setParkedPose(pos, 0.35, 1, 1, true);
      });
      auditPbrDiscipline(mount.visual.group, 0.42, 0.85);
      assertAllObjectTransformsFinite(mount.visual.group);

      // Verify keyframes across mount/dismount + land/water + alias safety (out === state)
      const state = createEmptyBoardingState(spec.tier);
      state.parkedCraftPos = { x: 5, y: 3, z: -7 };
      state.parkedCraftYaw = 0.6;
      for (const direction of ['mount', 'dismount'] as const) {
        for (const onWater of [false, true] as const) {
          state.direction = direction;
          state.parkedOnWater = onWater;
          mount.computeKeyframes(state, 0, state);
          assertFiniteVec3(state.pilotWorldPos, `${spec.tier} p=0 pilot`);
          assertFiniteVec3(state.cameraPos, `${spec.tier} p=0 cam`);
          mount.computeKeyframes(state, 0.5, state);
          assertFiniteVec3(state.pilotWorldPos, `${spec.tier} p=0.5 pilot`);
          mount.visual.updateTransition(state, 1 / 60, 1.25);
          auditPbrDiscipline(mount.visual.group, 0.42, 0.85);
          mount.computeKeyframes(state, 1, state);
          assertFiniteVec3(state.pilotWorldPos, `${spec.tier} p=1 pilot`);
          expect(state.progress).toBeCloseTo(1, 5);
        }
      }

      // NaN guard in setParkedPose
      mount.visual.setParkedPose({ x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY }, Number.NaN, 2, -1, false);
      assertAllObjectTransformsFinite(mount.visual.group);

      // Idempotent dispose()
      expect(() => mount.visual.dispose()).not.toThrow();
      expect(() => mount.visual.dispose()).not.toThrow();
      // Post-dispose calls safely no-op
      expect(() => mount.visual.setParkedPose(pos, 0, 1, 1, true)).not.toThrow();
    });
  }
});

describe('createPilot3DModel', () => {
  it('keeps both boots on the airborne deck until a one-foot grab', () => {
    const pilot = createPilot3DModel();
    const heights = (airborne: boolean, boardBound: boolean) => {
      pilot.update('hoverboard_stance', makeBasePilotParams({
        airborne, boardBound, crouch: .27, armReach: .36,
      }), 0, 1.13);
      pilot.group.updateMatrixWorld(true);
      return ['l', 'r'].map(side => new THREE.Box3()
        .setFromObject(pilot.group.getObjectByName('pilot3d_boot_' + side)!).min.y);
    };
    const ground = heights(false, true), air = heights(true, true), grab = heights(true, false);
    for (let i = 0; i < air.length; i++) expect(air[i]).toBeCloseTo(ground[i], 3);
    expect(grab[0]).toBeGreaterThan(air[0] + .12);
    expect(grab[1]).toBeCloseTo(ground[1], 3);
    pilot.dispose();
  });

  it('fills in the shin and arm shadows with the live joint positions in both cameras', () => {
    const pilot = createPilot3DModel();
    const shadow = pilot.group.getObjectByName('pilot3d_head_shadow_proxy') as THREE.SkinnedMesh;
    const point = new THREE.Vector3();
    for (const firstPerson of [false, true]) {
      pilot.setFirstPersonMode(firstPerson);
      pilot.update(firstPerson ? 'hoverboard_stance' : 'standing_idle',
        makeBasePilotParams({ leanX: .31, crouch: .56 }), 0, 2.36);
      pilot.group.updateMatrixWorld(true);
      expect(shadow.visible && shadow.castShadow).toBe(true);
      expect(pilot.getDrawableStats().shadowCasters).toBeLessThanOrEqual(8);
      // Every ankle, knee, elbow and wrist should be within the radius of
      // an overlapping cast. Measure deformed vertices in world space.
      for (const segment of ['boot', 'shin', 'arm_fore', 'hand']) {
        for (const side of ['l', 'r']) {
          const joint = pilot.group.getObjectByName('pilot3d_' + segment + '_' + side)!;
          const at = joint.getWorldPosition(new THREE.Vector3());
          let nearest = Infinity;
          for (let i = 0; i < shadow.geometry.getAttribute('position').count; i++) {
            shadow.getVertexPosition(i, point).applyMatrix4(shadow.matrixWorld);
            nearest = Math.min(nearest, point.distanceTo(at));
          }
          expect(nearest, joint.name).toBeLessThan(.09);
        }
      }
    }
    pilot.dispose();
  });

  it('supports all 5 poses, airborne/windward/agsmActive variants, tier accents, ~1.79 m standing height, PBR discipline, and idempotent dispose()', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    expect(pilot.group).toBeInstanceOf(THREE.Group);
    expect(pilot.headPivot).toBeInstanceOf(THREE.Group);

    // Standing height ~1.79 m
    pilot.update('standing_idle', makeBasePilotParams(), 0, 0);
    pilot.group.updateMatrixWorld(true);
    const standingBox = new THREE.Box3().setFromObject(pilot.group);
    const standingHeight = standingBox.max.y - standingBox.min.y;
    expect(standingHeight).toBeGreaterThan(1.74);
    expect(standingHeight).toBeLessThan(1.84);
    expect(Math.abs(standingBox.min.y)).toBeLessThan(0.03);

    // All 5 poses with finite transforms & PBR bounds
    for (const pose of ALL_PILOT_POSES) {
      pilot.update(pose, makeBasePilotParams({ walkPhase: 1.2, crouch: 0.35, leanX: 0.25 }), 0, 2.0);
      assertAllObjectTransformsFinite(pilot.group);
      auditPbrDiscipline(pilot.group, 0.42, 0.85);
    }

    // Hoverboard airborne variant lifts boots cleanly vs grounded stance
    pilot.update('hoverboard_stance', makeBasePilotParams({ airborne: false, crouch: 0.2 }), 0, 3.0);
    pilot.group.updateMatrixWorld(true);
    const groundedBootMinY = new THREE.Box3().setFromObject(pilot.group.getObjectByName('pilot3d_boot_l')!).min.y;

    pilot.update('hoverboard_stance', makeBasePilotParams({ airborne: true, crouch: 0.2 }), 0, 3.2);
    pilot.group.updateMatrixWorld(true);
    const airBootMinY = new THREE.Box3().setFromObject(pilot.group.getObjectByName('pilot3d_boot_l')!).min.y;
    expect(airBootMinY).toBeGreaterThan(groundedBootMinY + 0.1);

    // Windsurf windward variants mirror lateral spine/hand stance
    const handL = pilot.group.getObjectByName('pilot3d_hand_l')!;
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    pilot.update('windsurf_stance', makeBasePilotParams({ sailSide: 1, windPull: 0.9 }), 0, 4.0);
    pilot.group.updateMatrixWorld(true);
    const stbdDiffX = handL.getWorldPosition(new THREE.Vector3()).x + handR.getWorldPosition(new THREE.Vector3()).x;

    pilot.update('windsurf_stance', makeBasePilotParams({ sailSide: -1, windPull: 0.9 }), 0, 4.1);
    pilot.group.updateMatrixWorld(true);
    const portDiffX = handL.getWorldPosition(new THREE.Vector3()).x + handR.getWorldPosition(new THREE.Vector3()).x;
    expect(Math.sign(stbdDiffX)).not.toBe(Math.sign(portDiffX));

    // agsmActive expands chest & shifts LEDs warm gold within emissive cap
    const chestGroup = pilot.group.getObjectByName('pilot3d_chest_armor')!;
    pilot.update('seated', makeBasePilotParams({ agsmActive: false, boostLevel: 0 }), 0, 5.0);
    const chestRestScaleX = chestGroup.scale.x;
    pilot.update('seated', makeBasePilotParams({ agsmActive: true, boostLevel: 0 }), 0, 5.0);
    expect(chestGroup.scale.x).toBeGreaterThan(chestRestScaleX + 0.02);
    auditPbrDiscipline(pilot.group, 0.42, 0.85);

    // setTierAccent + params.tierAccentHex live updates
    expect(() => pilot.setTierAccent(0xff5890)).not.toThrow();
    pilot.update('standing_idle', makeBasePilotParams({ tierAccentHex: 0x38f8b0, boostLevel: 0.85 }), 0, 6.0);
    auditPbrDiscipline(pilot.group, 0.42, 0.85);

    // Idempotent dispose()
    expect(() => pilot.dispose()).not.toThrow();
    expect(() => pilot.dispose()).not.toThrow();
    expect(() => pilot.update('seated', makeBasePilotParams(), 0.016, 6.1)).not.toThrow();
  });
});

describe('3D projection regressions (real cockpit meshes & visor/scope calibration)', () => {
  const MIN_HEAD_PITCH_RAD = (-34 * Math.PI) / 180;
  const FOV_DEG = 86;
  const ASPECT = 16 / 9;

  beforeAll(() => {
    const mockCtx = createMockCanvas2DContext();
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => mockCtx,
      }),
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('keeps CHRONOS-X yoke and pilot hands clear of center CRT NDC [-0.196, +0.196] at pitch=0°, FOV 86°', () => {
    const sim = new FluidSimEngine(1979);
    const enc = ENCOUNTERS[0];
    sim.initWorld({
      ...enc,
      encounterId: enc.id,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'chronos_dart',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: enc.playerSpawnPos,
          vel: enc.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });
    const signals = sim.step({}, FIXED_DT);
    const craft = sim.getPlayer()!;
    const cockpit = buildCockpitForTier('chronos_dart');
    cockpit.update(craft, signals, FIXED_DT, enc.climateConfig);

    const camera = new THREE.PerspectiveCamera(FOV_DEG, ASPECT, 0.05, 1000);
    camera.rotation.order = 'YXZ';
    camera.position.set(0, BASE_HEAD_Y, BASE_HEAD_Z);
    camera.rotation.set(0, 0, 0);

    // Find the real CRT screen mesh via its dynamic CRT texture material
    let crtScreen: THREE.Mesh | null = null;
    cockpit.root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh &&
        obj.material instanceof THREE.MeshBasicMaterial &&
        obj.material.map === cockpit.crt.texture
      ) {
        crtScreen = obj;
      }
    });
    expect(crtScreen).not.toBeNull();
    const crtBounds = projectMeshNdcBounds(crtScreen!, camera);
    expect(crtBounds.minX).toBeLessThanOrEqual(-0.13);
    expect(crtBounds.maxX).toBeGreaterThanOrEqual(0.13);
    // CRT lies cleanly inside the target band [-0.196, +0.196]
    expect(crtBounds.minX).toBeGreaterThanOrEqual(-0.196);
    expect(crtBounds.maxX).toBeLessThanOrEqual(0.196);

    // Find real right-side yoke pivot (mounted at x = 0.305, y = -0.492, z = -0.445)
    let yokePivot: THREE.Group | null = null;
    for (const child of cockpit.root.children) {
      if (
        child instanceof THREE.Group &&
        Math.abs(child.position.x - 0.305) < 0.005 &&
        Math.abs(child.position.y + 0.492) < 0.005 &&
        Math.abs(child.position.z + 0.445) < 0.005
      ) {
        yokePivot = child;
        break;
      }
    }
    expect(yokePivot).not.toBeNull();

    const yokeNdc = projectMeshNdcBounds(yokePivot!, camera);
    expect(yokeNdc.vertexCount).toBeGreaterThan(20);
    expect(yokeNdc.minDepth).toBeGreaterThan(0.1);
    expect(yokeNdc.minX, 'CHRONOS-X yoke must clear center CRT NDC [+0.196]').toBeGreaterThan(0.196);

    // Verify right pilot hand group (children of pilotRig.group) also clears [+0.196] NDC X
    const pilotRightHand = cockpit.pilotRig.group.children.filter(
      (c) => c instanceof THREE.Group && c.position.x > 0.15
    );
    expect(pilotRightHand.length).toBeGreaterThan(0);
    for (const hand of pilotRightHand) {
      const handNdc = projectMeshNdcBounds(hand, camera);
      expect(handNdc.minX, 'CHRONOS-X right hand must clear center CRT NDC [+0.196]').toBeGreaterThan(0.196);
    }
  });

  it('frames pilot collar, chest O2/G-suit gauge, and kneeboard in [-0.95, +0.20] at -34° while hiding them below -0.95 at 0°', () => {
    const sim = new FluidSimEngine(1979);
    const enc = ENCOUNTERS[0];
    sim.initWorld({
      ...enc,
      encounterId: enc.id,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: enc.playerSpawnPos,
          vel: enc.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });
    const signals = sim.step({}, FIXED_DT);
    const craft = sim.getPlayer()!;
    const cockpit = buildCockpitForTier('sol_drifter');
    cockpit.update(craft, signals, FIXED_DT, enc.climateConfig);

    const rig = cockpit.pilotRig.group;
    rig.updateWorldMatrix(true, true);

    // Identify torsoGroup (has collar TorusGeometry(0.092, 0.021) + chestPlateGroup at (0, -0.342, -0.18))
    // and thighGroup (has kneeBoardGroup at (-0.142, -0.432, -0.285))
    let collarObj: THREE.Object3D | null = null;
    let chestPlateObj: THREE.Object3D | null = null;
    let kneeBoardObj: THREE.Object3D | null = null;

    rig.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.TorusGeometry) {
        if (Math.abs(obj.geometry.parameters.radius - 0.092) < 0.002) {
          collarObj = obj;
        }
      }
      if (
        obj instanceof THREE.Group &&
        Math.abs(obj.position.y + 0.342) < 0.005 &&
        Math.abs(obj.position.z + 0.18) < 0.005
      ) {
        chestPlateObj = obj;
      }
      if (
        obj instanceof THREE.Group &&
        Math.abs(obj.position.x + 0.142) < 0.005 &&
        Math.abs(obj.position.y + 0.432) < 0.005 &&
        Math.abs(obj.position.z + 0.285) < 0.005
      ) {
        kneeBoardObj = obj;
      }
    });

    expect(collarObj).not.toBeNull();
    expect(chestPlateObj).not.toBeNull();
    expect(kneeBoardObj).not.toBeNull();

    const camLevel = new THREE.PerspectiveCamera(FOV_DEG, ASPECT, 0.05, 1000);
    camLevel.rotation.order = 'YXZ';
    camLevel.position.set(0, BASE_HEAD_Y, BASE_HEAD_Z);
    camLevel.rotation.set(0, 0, 0);

    const camDown = new THREE.PerspectiveCamera(FOV_DEG, ASPECT, 0.05, 1000);
    camDown.rotation.order = 'YXZ';
    camDown.position.set(0, BASE_HEAD_Y, BASE_HEAD_Z);
    camDown.rotation.set(MIN_HEAD_PITCH_RAD, 0, 0);

    const targets: readonly [string, THREE.Object3D][] = [
      ['collar', collarObj!],
      ['chest O2/G-suit gauge', chestPlateObj!],
      ['kneeboard', kneeBoardObj!],
    ];

    for (const [label, obj] of targets) {
      const originLocal = new THREE.Vector3(0, 0, 0);
      const levelNdc = projectPointNdc(originLocal, obj, camLevel);
      expect(levelNdc.y, `${label} hidden below screen at pitch=0°`).toBeLessThan(-0.95);

      const downNdc = projectPointNdc(originLocal, obj, camDown);
      expect(downNdc.depth, `${label} in front of camera at -34°`).toBeGreaterThan(0.15);
      expect(downNdc.y, `${label} >= -0.95 at -34°`).toBeGreaterThanOrEqual(-0.95);
      expect(downNdc.y, `${label} <= +0.20 at -34°`).toBeLessThanOrEqual(0.20);
      expect(Math.abs(downNdc.x), `${label} inside horizontal frame at -34°`).toBeLessThan(0.95);
    }
  });

  it('calibrates polar_aurora and volcanic_caldera glare in helmetVisor and renders loadScope telemetry chips', () => {
    const sim = new FluidSimEngine(1979);
    const enc = ENCOUNTERS[0];
    sim.initWorld({
      ...enc,
      encounterId: enc.id,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: enc.playerSpawnPos,
          vel: enc.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });
    const signals = sim.step({}, FIXED_DT);
    const craft = sim.getPlayer()!;

    const readVisorUniforms = (visor: ReturnType<typeof createHelmetVisor>) => {
      const scene = visor.root.userData.helmetScene as THREE.Scene;
      let uPhoto = -1;
      let uVolcanic = -1;
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) {
          if (obj.material.uniforms.uPhotochromic) {
            uPhoto = Number(obj.material.uniforms.uPhotochromic.value);
          }
          if (obj.material.uniforms.uVolcanicFactor) {
            uVolcanic = Number(obj.material.uniforms.uVolcanicFactor.value);
          }
        }
      });
      return { uPhoto, uVolcanic };
    };

    const runVisor = (climateId: Parameters<typeof getClimatePreset>[0], tempC: number) => {
      const visor = createHelmetVisor('sol_drifter');
      const climate = getClimatePreset(climateId);
      craft.aero.tempC = tempC;
      craft.aero.worldVolcanicFactor = undefined;
      for (let i = 0; i < 60; i++) {
        visor.update(craft, { ...signals, tempC }, 0.05, climate, false, 86, 16 / 9);
      }
      const res = readVisorUniforms(visor);
      visor.dispose();
      return res;
    };

    const alpineNeutral = runVisor('alpine_mountains', 12);
    const polarCold = runVisor('polar_aurora', -8);
    const polarMild = runVisor('polar_aurora', 4);
    const volcanic = runVisor('volcanic_caldera', 45);

    expect(polarCold.uPhoto).toBeGreaterThan(polarMild.uPhoto);
    expect(polarMild.uPhoto).toBeGreaterThan(alpineNeutral.uPhoto);
    expect(volcanic.uPhoto).toBeGreaterThan(polarCold.uPhoto);
    expect(volcanic.uVolcanic).toBeGreaterThan(0.2);

    // LoadScope headless draw check for polar prompt & AGSM/STEADY/PERFECT chips
    const drawn: string[] = [];
    const ctx = createMockCanvas2DContext(drawn) as unknown as CanvasRenderingContext2D;
    const scope = new LoadScope();
    const baseInst = instruments(signals, craft);
    expect(baseInst.flight).toBeDefined();
    const inst = {
      ...baseInst,
      flight: { ...baseInst.flight!, expedition: true },
      air: true,
      agsmActive: true,
      motorSteadiness: 0.72,
      timingGrade: 'PERFECT' as const,
      reentryHeat: 0.35,
      karmanFraction: 0.65,
      atmosphereLayer: 'STRATO' as const,
    };
    scope.draw(ctx, inst, 1.5);
    expect(drawn).toContain('AGSM');
    expect(drawn).toContain('PERFECT');
    expect(drawn.some((t) => t.startsWith('STEADY '))).toBe(true);
    expect(drawn.some((t) => t.startsWith('HEAT '))).toBe(true);
    expect(drawn.some((t) => t.startsWith('KRM 65%'))).toBe(true);

    // Sortie mode (expedition: false) hides KRM / KARM orbital scope chips
    drawn.length = 0;
    scope.draw(ctx, { ...inst, flight: { ...baseInst.flight!, expedition: false } }, 1.5);
    expect(drawn.some((t) => t.startsWith('KRM 65%'))).toBe(false);
    expect(drawn.some((t) => t.startsWith('KARM '))).toBe(false);
  });
});
