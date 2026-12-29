import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createPilot3DModel,
  type Pilot3DPoseParams,
  type PilotLocomotionContext,
} from '../src/pilot/pilot3dModel';
import type { JourneymanToolKind, Pilot3DPoseKind } from '../src/sim/vehicleMode';

const ALL_24_PILOT_POSES: readonly Pilot3DPoseKind[] = [
  'seated',
  'standing_idle',
  'boarding_climb',
  'hoverboard_stance',
  'windsurf_stance',
  'walking',
  'jogging',
  'sprinting',
  'crouching',
  'sliding',
  'wall_run_left',
  'wall_run_right',
  'wall_climb',
  'vaulting',
  'mantling',
  'skill_roll',
  'stumble',
  'wading',
  'swimming',
  'vine_swing',
  'airborne_fall',
  'scanning',
  'bracing',
  'turn_pivot',
] as const;

function makeBaseParams(overrides: Partial<Pilot3DPoseParams> = {}): Pilot3DPoseParams {
  return {
    leanX: 0,
    leanZ: 0,
    crouch: 0,
    armReach: 0,
    sailSide: 1,
    windPull: 0.2,
    walkPhase: 0,
    breathRateHz: 0.28,
    agsmActive: false,
    boostLevel: 0,
    airborne: false,
    ...overrides,
  };
}

function assertAllFinite(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    expect(Number.isFinite(obj.position.x), `${obj.name || obj.type}.pos.x`).toBe(true);
    expect(Number.isFinite(obj.position.y), `${obj.name || obj.type}.pos.y`).toBe(true);
    expect(Number.isFinite(obj.position.z), `${obj.name || obj.type}.pos.z`).toBe(true);
    expect(Number.isFinite(obj.rotation.x), `${obj.name || obj.type}.rot.x`).toBe(true);
    expect(Number.isFinite(obj.rotation.y), `${obj.name || obj.type}.rot.y`).toBe(true);
    expect(Number.isFinite(obj.rotation.z), `${obj.name || obj.type}.rot.z`).toBe(true);
    expect(Number.isFinite(obj.scale.x), `${obj.name || obj.type}.scale.x`).toBe(true);
    expect(Number.isFinite(obj.scale.y), `${obj.name || obj.type}.scale.y`).toBe(true);
    expect(Number.isFinite(obj.scale.z), `${obj.name || obj.type}.scale.z`).toBe(true);

    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry) {
      const label = obj.name || 'mesh';
      const pos = mesh.geometry.getAttribute('position');
      if (pos) {
        let badPos = -1;
        for (let i = 0; i < pos.count; i++) {
          if (
            !Number.isFinite(pos.getX(i)) ||
            !Number.isFinite(pos.getY(i)) ||
            !Number.isFinite(pos.getZ(i))
          ) {
            badPos = i;
            break;
          }
        }
        expect(badPos, `${label} position attribute has non-finite vertex`).toBe(-1);
      }
      const norm = mesh.geometry.getAttribute('normal');
      if (norm) {
        let badNorm = -1;
        for (let i = 0; i < norm.count; i++) {
          if (
            !Number.isFinite(norm.getX(i)) ||
            !Number.isFinite(norm.getY(i)) ||
            !Number.isFinite(norm.getZ(i))
          ) {
            badNorm = i;
            break;
          }
        }
        expect(badNorm, `${label} normal attribute has non-finite vertex`).toBe(-1);
      }
    }
  });
}

function assertPbrDiscipline(root: THREE.Object3D, minRoughness = 0.42, maxEmissive = 0.85): void {
  const seen = new Set<THREE.Material>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      if (mat instanceof THREE.MeshStandardMaterial) {
        expect(mat.roughness, `${mat.name || mat.type} roughness`).toBeGreaterThanOrEqual(
          minRoughness - 1e-6
        );
        const hasEmissive =
          mat.emissiveMap !== null || mat.emissive.r + mat.emissive.g + mat.emissive.b > 0;
        if (hasEmissive) {
          expect(mat.emissiveIntensity, `${mat.name || mat.type} emissive`).toBeLessThanOrEqual(
            maxEmissive + 1e-6
          );
        }
      }
    }
  });
}

describe('Pilot3DModel 1P & D1/D12 fidelity upgrade', () => {
  it('meets <= 36 drawables, 4..8 shadow casters, and bakes vertex crevice AO on rigid static limbs', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.update('standing_idle', makeBaseParams(), 0, 0);

    const stats = pilot.getDrawableStats();
    expect(stats.totalDrawables).toBeLessThanOrEqual(36);
    expect(stats.totalDrawables).toBeGreaterThan(10);
    expect(stats.shadowCasters).toBeGreaterThanOrEqual(4);
    expect(stats.shadowCasters).toBeLessThanOrEqual(8);
    expect(stats.visibleShadowCasters).toBeGreaterThanOrEqual(4);
    expect(stats.visibleShadowCasters).toBeLessThanOrEqual(8);

    // Standing height ~1.79 m with boot soles at y = 0
    pilot.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(pilot.group);
    expect(box.max.y - box.min.y).toBeGreaterThan(1.74);
    expect(box.max.y - box.min.y).toBeLessThan(1.84);
    expect(Math.abs(box.min.y)).toBeLessThan(0.03);

    // Verify batched crevice-AO meshes carry aAO and color attributes
    let aoMeshCount = 0;
    pilot.group.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh || !m.geometry) return;
      if (m.geometry.getAttribute('aAO') && m.geometry.getAttribute('color')) {
        aoMeshCount++;
      }
    });
    expect(aoMeshCount).toBeGreaterThanOrEqual(8);

    assertPbrDiscipline(pilot.group);
    pilot.dispose();
  });

  it('hides ONLY visual head/helmet/neck meshes in 1P mode while keeping shadow-casting head proxy active', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.update('standing_idle', makeBaseParams(), 0, 0);

    const headVisual = pilot.group.getObjectByName('pilot3d_head_visual')!;
    const neckVisual = pilot.group.getObjectByName('pilot3d_neck_visual')!;
    const headProxy = pilot.group.getObjectByName('pilot3d_head_shadow_proxy') as THREE.Mesh;
    const chest = pilot.group.getObjectByName('pilot3d_chest_armor')!;
    const handL = pilot.group.getObjectByName('pilot3d_hand_l')!;
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    const bootL = pilot.group.getObjectByName('pilot3d_boot_l')!;
    const bootR = pilot.group.getObjectByName('pilot3d_boot_r')!;
    const wristLed = pilot.group.getObjectByName('pilot3d_wrist_led_l') as THREE.Mesh;

    expect(headVisual).toBeDefined();
    expect(neckVisual).toBeDefined();
    expect(headProxy).toBeDefined();
    expect(wristLed).toBeDefined();

    // 3P default: visual head & neck visible, proxy shadow-only
    expect(headVisual.visible).toBe(true);
    expect(neckVisual.visible).toBe(true);
    expect(headProxy.visible).toBe(true);
    expect(headProxy.castShadow).toBe(true);
    expect(headProxy.receiveShadow).toBe(false);
    const proxyMat = headProxy.material as THREE.MeshStandardMaterial;
    expect(proxyMat.colorWrite).toBe(false);
    expect(proxyMat.depthWrite).toBe(false);

    // 1P enabled: hide head/neck visuals ONLY; keep body + limbs + wrist LED + shadow proxy visible
    pilot.setFirstPersonMode(true);
    expect(headVisual.visible).toBe(false);
    expect(neckVisual.visible).toBe(false);
    expect(headProxy.visible).toBe(true);
    expect(headProxy.castShadow).toBe(true);
    expect(chest.visible).toBe(true);
    expect(handL.visible).toBe(true);
    expect(handR.visible).toBe(true);
    expect(bootL.visible).toBe(true);
    expect(bootR.visible).toBe(true);
    expect(wristLed.visible).toBe(true);

    const stats1P = pilot.getDrawableStats();
    expect(stats1P.visibleShadowCasters).toBeGreaterThanOrEqual(4);
    expect(stats1P.visibleShadowCasters).toBeLessThanOrEqual(8);

    // Restoring 3P restores visual head/neck cleanly
    pilot.setFirstPersonMode(false);
    expect(headVisual.visible).toBe(true);
    expect(neckVisual.visible).toBe(true);

    pilot.dispose();
  });

  it('includes upgraded beveled 1P hands, articulated fingers/thumbs, and live LED wrist telemetry', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.update('standing_idle', makeBaseParams({ agsmActive: false, boostLevel: 0 }), 0, 0);

    const fingersL = pilot.group.getObjectByName('pilot3d_fingers_l')!;
    const thumbL = pilot.group.getObjectByName('pilot3d_thumb_l')!;
    const fingersR = pilot.group.getObjectByName('pilot3d_fingers_r')!;
    const thumbR = pilot.group.getObjectByName('pilot3d_thumb_r')!;
    const wristLed = pilot.group.getObjectByName('pilot3d_wrist_led_l') as THREE.Mesh;

    expect(fingersL).toBeDefined();
    expect(thumbL).toBeDefined();
    expect(fingersR).toBeDefined();
    expect(thumbR).toBeDefined();
    expect(wristLed).toBeDefined();

    const idleCurl = fingersL.rotation.x;
    const ledMat = wristLed.material as THREE.MeshStandardMaterial;
    const idleEmissive = ledMat.emissiveIntensity;

    pilot.update('standing_idle', makeBaseParams({ agsmActive: true, boostLevel: 1.0 }), 0.25, 0.5);
    expect(fingersL.rotation.x).toBeGreaterThan(idleCurl);
    expect(ledMat.emissiveIntensity).toBeGreaterThan(idleEmissive);
    expect(ledMat.emissiveIntensity).toBeLessThanOrEqual(0.85);

    pilot.dispose();
  });

  it('handles ALL 24 Pilot3DPoseKind values with finite transforms, buffers, and PBR bounds (plus NaN resilience)', () => {
    expect(ALL_24_PILOT_POSES.length).toBe(24);
    const pilot = createPilot3DModel(0x42ffd2);

    for (let i = 0; i < ALL_24_PILOT_POSES.length; i++) {
      const pose = ALL_24_PILOT_POSES[i];
      for (let frame = 0; frame < 4; frame++) {
        pilot.update(
          pose,
          makeBaseParams({
            walkPhase: frame * 1.15 + i * 0.3,
            leanX: frame % 2 === 0 ? 0.35 : -0.35,
            leanZ: 0.2,
            crouch: 0.3,
            armReach: 0.45,
            windPull: 0.7,
            boostLevel: 0.8,
            airborne: pose === 'airborne_fall' || pose === 'vine_swing',
          }),
          1 / 60,
          i * 0.2 + frame * (1 / 60)
        );
      }
      assertAllFinite(pilot.group);
      assertPbrDiscipline(pilot.group);
    }

    // Hostile NaN/Infinity inputs must never corrupt transforms or Verlet buffers
    pilot.setLocomotionContext({
      surfaceGravity: NaN,
      wind: { x: NaN, y: Infinity, z: -Infinity },
      velocity: { x: Infinity, y: NaN, z: 5 },
      acceleration: { x: NaN, y: NaN, z: NaN },
      slopeDeg: NaN,
      dustIntensity: NaN,
      tempC: NaN,
    });
    pilot.update(
      'sprinting',
      makeBaseParams({
        leanX: Infinity,
        leanZ: NaN,
        crouch: NaN,
        walkPhase: NaN,
        breathRateHz: NaN,
        boostLevel: NaN,
      }),
      NaN,
      NaN
    );
    assertAllFinite(pilot.group);

    pilot.dispose();
  });

  it('bypasses exp(-9*dt) lag on contact-pinned feet & hands for zero foot-slide', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.group.position.set(0, 0, 0);
    pilot.group.updateMatrixWorld(true);

    const anchorFootWorld = { x: -0.14, y: 0.0, z: -0.1 };
    const ctx: PilotLocomotionContext = {
      surfaceGravity: 9.81,
      grounded: true,
      footContactL: anchorFootWorld,
      footLockL: 1.0,
      footNormalL: { x: 0, y: 1, z: 0 },
      footNormalR: { x: 0, y: 1, z: 0 },
    };
    pilot.setLocomotionContext(ctx);
    pilot.update('walking', makeBaseParams({ walkPhase: 0.2 }), 1 / 60, 0.0);

    const bootL = pilot.group.getObjectByName('pilot3d_boot_l')!;
    const bootWorldPos = new THREE.Vector3();
    pilot.group.updateMatrixWorld(true);
    bootL.getWorldPosition(bootWorldPos);
    const startZ = bootWorldPos.z;

    // Move pilot root forward while left foot remains locked at world anchor
    for (let step = 1; step <= 6; step++) {
      pilot.group.position.set(0, 0, -step * 0.045);
      // Even if upstream target drifts slightly, pin holds touchdown anchor at alpha=1!
      pilot.setLocomotionContext({
        ...ctx,
        footContactL: { x: anchorFootWorld.x, y: 0.0, z: anchorFootWorld.z - step * 0.02 },
      });
      pilot.update('walking', makeBaseParams({ walkPhase: 0.2 + step * 0.05 }), 1 / 60, step / 60);
      pilot.group.updateMatrixWorld(true);
      bootL.getWorldPosition(bootWorldPos);
      expect(Math.abs(bootWorldPos.z - startZ)).toBeLessThan(0.015);
    }

    // Moving hand grab pin snaps immediately during vine_swing
    const vineTarget = { x: 0.08, y: 1.95, z: -0.45 };
    pilot.group.position.set(0, 0, 0);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetR: vineTarget,
      handLockR: 1.0,
    });
    pilot.update('vine_swing', makeBaseParams({ walkPhase: 0.4, airborne: true }), 1 / 60, 0.5);
    pilot.group.updateMatrixWorld(true);
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    const handWorldPos = new THREE.Vector3();
    handR.getWorldPosition(handWorldPos);
    // Right hand should track directly toward the pinned target (bounded only by max arm reach)
    expect(handWorldPos.y).toBeGreaterThan(1.7);

    pilot.dispose();
  });

  it('animates secondary Verlet chains under wind & gravity and responds to expressive weather/slope cues', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.update('standing_idle', makeBaseParams(), 0, 0);

    const secMesh = pilot.group.getObjectByName('pilot3d_secondary_chains') as THREE.Mesh;
    const hoseMesh = pilot.group.getObjectByName('pilot3d_o2_hose') as THREE.Mesh;
    expect(secMesh).toBeDefined();
    expect(hoseMesh).toBeDefined();

    const secPosAttr = secMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const initialSnapshot = new Float32Array(secPosAttr.array as Float32Array);

    // Strong crosswind + Sahara dust + sub-zero test
    pilot.setLocomotionContext({
      surfaceGravity: 12.6,
      wind: { x: 14, y: 0, z: 22 },
      dustIntensity: 0.72,
      slopeDeg: 28,
      grounded: true,
      landingImpulseVy: -9.5,
    });
    for (let f = 0; f < 30; f++) {
      pilot.update('standing_idle', makeBaseParams(), 1 / 60, f / 60);
    }

    let maxDelta = 0;
    const afterArr = secPosAttr.array as Float32Array;
    for (let i = 0; i < afterArr.length; i++) {
      const d = Math.abs(afterArr[i] - initialSnapshot[i]);
      if (d > maxDelta) maxDelta = d;
    }
    expect(maxDelta).toBeGreaterThan(0.02);
    assertAllFinite(pilot.group);

    // Cold shiver context stays finite and elevates/hunches shoulders cleanly
    pilot.setLocomotionContext({
      surfaceGravity: 9.22,
      tempC: -18,
      grounded: true,
    });
    for (let f = 0; f < 20; f++) {
      pilot.update('standing_idle', makeBaseParams(), 1 / 60, 1 + f / 60);
    }
    assertAllFinite(pilot.group);

    pilot.dispose();
  });

  it('mounts Journeyman tool visuals cleanly with PBR discipline and grapple cable support', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    const tools: readonly JourneymanToolKind[] = ['scanner', 'rangefinder', 'grapple', 'repair', 'none'];
    const toolGroup = pilot.group.getObjectByName('journeyman_tool_visuals')!;
    expect(toolGroup).toBeDefined();

    for (const tool of tools) {
      pilot.setLocomotionContext({
        activeTool: tool,
        scanPulse: 0.8,
        grappleLatched: tool === 'grapple',
        repairProgress: tool === 'repair' ? 0.5 : 0,
        toolAnchorWorldPos: tool === 'grapple' ? { x: 2.0, y: 4.5, z: -6.0 } : null,
      });
      pilot.update(tool === 'scanner' ? 'scanning' : 'standing_idle', makeBaseParams(), 1 / 60, 0.5);
      expect(toolGroup.visible).toBe(tool !== 'none');
      assertAllFinite(pilot.group);
      assertPbrDiscipline(pilot.group);
    }

    pilot.setTierAccent(0xff5890);
    pilot.dispose();
  });

  it('disposes every owned geometry and material strictly once and no-ops afterward', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.update('walking', makeBaseParams({ walkPhase: 0.6 }), 1 / 60, 0.2);

    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const seenGeo = new Set<THREE.BufferGeometry>();
    const seenMat = new Set<THREE.Material>();

    pilot.group.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.geometry && !seenGeo.has(m.geometry)) {
        seenGeo.add(m.geometry);
        geoSpies.push(vi.spyOn(m.geometry, 'dispose'));
      }
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (mat && !seenMat.has(mat)) {
          seenMat.add(mat);
          matSpies.push(vi.spyOn(mat, 'dispose'));
        }
      }
    });

    pilot.dispose();
    pilot.dispose();

    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    expect(() => pilot.update('standing_idle', makeBaseParams(), 1 / 60, 0.5)).not.toThrow();
    expect(() => pilot.setFirstPersonMode(true)).not.toThrow();
    expect(() => pilot.setLocomotionContext(null)).not.toThrow();
    expect(() => pilot.setTierAccent(0x00ff00)).not.toThrow();
  });
});
