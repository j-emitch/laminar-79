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

  it('hides head/helmet/neck, O2 hose, and secondary chains in 1P mode while keeping shadow-casting head proxy active', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.update('standing_idle', makeBaseParams(), 0, 0);

    const headVisual = pilot.group.getObjectByName('pilot3d_head_visual')!;
    const neckVisual = pilot.group.getObjectByName('pilot3d_neck_visual')!;
    const hoseMesh = pilot.group.getObjectByName('pilot3d_o2_hose') as THREE.Mesh;
    const secMesh = pilot.group.getObjectByName('pilot3d_secondary_chains') as THREE.Mesh;
    const headProxy = pilot.group.getObjectByName('pilot3d_head_shadow_proxy') as THREE.Mesh;
    const chest = pilot.group.getObjectByName('pilot3d_chest_armor')!;
    const handL = pilot.group.getObjectByName('pilot3d_hand_l')!;
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    const bootL = pilot.group.getObjectByName('pilot3d_boot_l')!;
    const bootR = pilot.group.getObjectByName('pilot3d_boot_r')!;
    const wristLed = pilot.group.getObjectByName('pilot3d_wrist_led_l') as THREE.Mesh;

    expect(headVisual).toBeDefined();
    expect(neckVisual).toBeDefined();
    expect(hoseMesh).toBeDefined();
    expect(secMesh).toBeDefined();
    expect(headProxy).toBeDefined();
    expect(wristLed).toBeDefined();

    // 3P default: visual head, neck, O2 hose & secondary chains visible, proxy shadow-only
    expect(headVisual.visible).toBe(true);
    expect(neckVisual.visible).toBe(true);
    expect(hoseMesh.visible).toBe(true);
    expect(secMesh.visible).toBe(true);
    expect(headProxy.visible).toBe(true);
    expect(headProxy.castShadow).toBe(true);
    expect(headProxy.receiveShadow).toBe(false);
    const proxyMat = headProxy.material as THREE.MeshStandardMaterial;
    expect(proxyMat.colorWrite).toBe(false);
    expect(proxyMat.depthWrite).toBe(false);

    // 1P enabled: hide head/neck visuals + severed O2 hose + secondary chains; keep body + limbs + wrist LED + shadow proxy
    pilot.setFirstPersonMode(true);
    expect(headVisual.visible).toBe(false);
    expect(neckVisual.visible).toBe(false);
    expect(hoseMesh.visible).toBe(false);
    expect(secMesh.visible).toBe(false);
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

    // Restoring 3P restores visual head/neck/hose/chains cleanly
    pilot.setFirstPersonMode(false);
    expect(headVisual.visible).toBe(true);
    expect(neckVisual.visible).toBe(true);
    expect(hoseMesh.visible).toBe(true);
    expect(secMesh.visible).toBe(true);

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

    // Moving hand grab pin converges smoothly under <= 23.2 rad/s arm slew during vine_swing
    const vineTarget = { x: 0.08, y: 1.95, z: -0.45 };
    pilot.group.position.set(0, 0, 0);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetR: vineTarget,
      handLockR: 1.0,
    });
    for (let s = 0; s < 12; s++) {
      pilot.update('vine_swing', makeBaseParams({ walkPhase: 0.4, airborne: true }), 1 / 60, 0.5 + s / 60);
    }
    pilot.group.updateMatrixWorld(true);
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    const handWorldPos = new THREE.Vector3();
    handR.getWorldPosition(handWorldPos);
    // Right hand should converge directly toward the pinned target (bounded only by max arm reach)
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

  it('clears stale hand contact pins on release (null target or lock <= 0.5) and re-grabs within < 0.01 m', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    const handL = pilot.group.getObjectByName('pilot3d_hand_l')!;
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    const worldPos = new THREE.Vector3();

    // 1. Grab left hand at (-0.3, 1.5, -0.3)
    pilot.group.position.set(0, 0, 0);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetL: { x: -0.3, y: 1.5, z: -0.3 },
      handLockL: 1.0,
    });
    pilot.update('wall_climb', makeBaseParams({ airborne: true }), 1 / 60, 0.0);
    pilot.group.updateMatrixWorld(true);
    handL.getWorldPosition(worldPos);
    expect(worldPos.distanceTo(new THREE.Vector3(-0.3, 1.5, -0.3))).toBeLessThan(0.01);

    // Release via null target + lock = 0
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetL: null,
      handLockL: 0.0,
    });
    pilot.update('wall_climb', makeBaseParams({ airborne: true }), 1 / 60, 1 / 60);

    // Move pilot 10m forward and re-grab (-0.3, 1.5, -10.3): must NOT stick at -0.3!
    pilot.group.position.set(0, 0, -10.0);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetL: { x: -0.3, y: 1.5, z: -10.3 },
      handLockL: 1.0,
    });
    for (let s = 0; s < 12; s++) {
      pilot.update('wall_climb', makeBaseParams({ airborne: true }), 1 / 60, (2 + s) / 60);
    }
    pilot.group.updateMatrixWorld(true);
    handL.getWorldPosition(worldPos);
    expect(worldPos.distanceTo(new THREE.Vector3(-0.3, 1.5, -10.3))).toBeLessThan(0.01);

    // 2. Grab right hand, release via handLockR <= 0.5 with non-null target, then re-grab 10m further
    pilot.group.position.set(0, 0, -10.0);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetR: { x: 0.3, y: 1.5, z: -10.3 },
      handLockR: 1.0,
    });
    for (let s = 0; s < 12; s++) {
      pilot.update('wall_climb', makeBaseParams({ airborne: true }), 1 / 60, (14 + s) / 60);
    }
    pilot.group.updateMatrixWorld(true);
    handR.getWorldPosition(worldPos);
    expect(worldPos.distanceTo(new THREE.Vector3(0.3, 1.5, -10.3))).toBeLessThan(0.01);

    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetR: { x: 0.3, y: 1.5, z: -10.3 },
      handLockR: 0.2,
    });
    pilot.update('wall_climb', makeBaseParams({ airborne: true }), 1 / 60, 26 / 60);

    pilot.group.position.set(0, 0, -20.0);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: false,
      handTargetR: { x: 0.3, y: 1.5, z: -20.3 },
      handLockR: 1.0,
    });
    for (let s = 0; s < 12; s++) {
      pilot.update('wall_climb', makeBaseParams({ airborne: true }), 1 / 60, (27 + s) / 60);
    }
    pilot.group.updateMatrixWorld(true);
    handR.getWorldPosition(worldPos);
    expect(worldPos.distanceTo(new THREE.Vector3(0.3, 1.5, -20.3))).toBeLessThan(0.01);

    pilot.dispose();
  });

  it('allows downhill boot to drop below pilot root Y on slopes', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.group.position.set(0, 0, 0);
    const slopeNormal = { x: 0.4226, y: 0.9063, z: 0 };
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      grounded: true,
      slopeDeg: 25,
      footContactL: { x: -0.15, y: -0.22, z: 0 },
      footContactR: { x: 0.15, y: 0.12, z: 0 },
      footLockL: 1.0,
      footLockR: 1.0,
      footNormalL: slopeNormal,
      footNormalR: slopeNormal,
    });
    for (let f = 0; f < 10; f++) {
      pilot.update('standing_idle', makeBaseParams(), 1 / 60, f / 60);
    }
    const bootL = pilot.group.getObjectByName('pilot3d_boot_l')!;
    const bootR = pilot.group.getObjectByName('pilot3d_boot_r')!;
    const pelvis = pilot.group.getObjectByName('pilot3d_pelvis')!;
    // Downhill ankle sits at ~-0.22 + 0.095 = -0.125 (sole drops to -0.22, well below root Y=0)
    expect(bootL.position.y).toBeLessThan(0.0);
    expect(Math.abs(bootL.position.y - (-0.22 + 0.095))).toBeLessThan(0.02);
    expect(bootR.position.y).toBeGreaterThan(bootL.position.y + 0.25);
    expect(pelvis.position.y).toBeLessThan(0.8);
    pilot.dispose();
  });

  it('samples un-aliased O2 hose corrugation ribs and transports ribbon frames cleanly through +Z', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.setLocomotionContext({
      surfaceGravity: 9.81,
      wind: { x: 0, y: 1.5, z: 18 },
      grounded: true,
    });
    for (let f = 0; f < 45; f++) {
      pilot.update('standing_idle', makeBaseParams(), 1 / 60, f / 60);
    }

    const hoseMesh = pilot.group.getObjectByName('pilot3d_o2_hose') as THREE.Mesh;
    const hosePos = hoseMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const radial = 8;
    const rings = hosePos.count / radial;
    expect(rings).toBeGreaterThanOrEqual(65);

    let minR = Infinity;
    let maxR = -Infinity;
    for (let i = 11; i < rings - 11; i++) {
      let cx = 0, cy = 0, cz = 0;
      for (let j = 0; j < radial; j++) {
        const idx = i * radial + j;
        cx += hosePos.getX(idx);
        cy += hosePos.getY(idx);
        cz += hosePos.getZ(idx);
      }
      cx /= radial; cy /= radial; cz /= radial;
      for (let j = 0; j < radial; j++) {
        const idx = i * radial + j;
        const r = Math.hypot(hosePos.getX(idx) - cx, hosePos.getY(idx) - cy, hosePos.getZ(idx) - cz);
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
    }
    expect(minR).toBeLessThan(0.0122);
    expect(maxR).toBeGreaterThan(0.0168);

    // Scarf ribbon (16 Catmull-Rom segments starting at vert 72 after 4-sided x 3-seg antenna) must have no twist snap
    const secMesh = pilot.group.getObjectByName('pilot3d_secondary_chains') as THREE.Mesh;
    const secPos = secMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const scarfVertStart = 3 * 4 * 2 * 3;
    const prevSide = new THREE.Vector3();
    const curSide = new THREE.Vector3();
    const vL = new THREE.Vector3();
    const vR = new THREE.Vector3();
    for (let seg = 0; seg < 16; seg++) {
      const base = scarfVertStart + seg * 6;
      vL.fromBufferAttribute(secPos, base);
      vR.fromBufferAttribute(secPos, base + 2);
      curSide.subVectors(vR, vL);
      expect(curSide.length()).toBeGreaterThan(0.02);
      curSide.normalize();
      if (seg > 0) {
        expect(prevSide.dot(curSide)).toBeGreaterThan(0.85);
      }
      prevSide.copy(curSide);
    }

    assertAllFinite(pilot.group);
    pilot.dispose();
  });

  it('triggers identical landing compression squat for both positive and negative landingImpulseVy', () => {
    const runImpulse = (vy: number): number => {
      const pilot = createPilot3DModel(0x42ffd2);
      pilot.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, landingImpulseVy: 0 });
      pilot.update('standing_idle', makeBaseParams(), 1 / 60, 0);
      const idlePelvisY = pilot.group.getObjectByName('pilot3d_pelvis')!.position.y;

      pilot.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, landingImpulseVy: vy });
      let minPelvisY = idlePelvisY;
      for (let f = 1; f <= 18; f++) {
        pilot.update('standing_idle', makeBaseParams(), 1 / 60, f / 60);
        const y = pilot.group.getObjectByName('pilot3d_pelvis')!.position.y;
        if (y < minPelvisY) minPelvisY = y;
        if (f === 2) {
          pilot.setLocomotionContext({ surfaceGravity: 9.81, grounded: true, landingImpulseVy: 0 });
        }
      }
      pilot.dispose();
      return idlePelvisY - minPelvisY;
    };

    const negSquat = runImpulse(-9.5);
    const posSquat = runImpulse(9.5);
    expect(negSquat).toBeGreaterThan(0.03);
    expect(Math.abs(posSquat - negSquat)).toBeLessThan(1e-4);
  });

  it('keeps windsurf hands locked to boom grips (< 0.02 m) on frame-1 tack flip', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    const handL = pilot.group.getObjectByName('pilot3d_hand_l')!;
    const handR = pilot.group.getObjectByName('pilot3d_hand_r')!;
    const posL = new THREE.Vector3();
    const posR = new THREE.Vector3();

    const starboardBoomL = { x: 0.24, y: 1.24, z: -0.32 };
    const starboardBoomR = { x: 0.24, y: 1.24, z: 0.04 };
    const portBoomL = { x: -0.24, y: 1.24, z: 0.04 };
    const portBoomR = { x: -0.24, y: 1.24, z: -0.32 };

    for (let f = 0; f < 10; f++) {
      pilot.update(
        'windsurf_stance',
        makeBaseParams({
          sailSide: 1,
          windPull: 0.55,
          boomLeftLocal: starboardBoomL,
          boomRightLocal: starboardBoomR,
        }),
        1 / 60,
        f / 60
      );
    }

    // Immediate frame-1 tack flip 1 -> -1 with non-zero dt
    pilot.update(
      'windsurf_stance',
      makeBaseParams({
        sailSide: -1,
        windPull: 0.55,
        boomLeftLocal: portBoomL,
        boomRightLocal: portBoomR,
      }),
      1 / 60,
      10 / 60
    );
    pilot.group.updateMatrixWorld(true);
    handL.getWorldPosition(posL);
    handR.getWorldPosition(posR);
    expect(posL.distanceTo(new THREE.Vector3(portBoomL.x, portBoomL.y, portBoomL.z))).toBeLessThan(0.02);
    expect(posR.distanceTo(new THREE.Vector3(portBoomR.x, portBoomR.y, portBoomR.z))).toBeLessThan(0.02);

    pilot.dispose();
  });

  it('wires evalSuitVisorFresnelRim onto suit & visor materials with 0 dead uniforms and 0 reserved words', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    let bodyMat: THREE.MeshStandardMaterial | null = null;
    let visorMat: THREE.MeshPhysicalMaterial | null = null;

    pilot.group.getObjectByName('pilot3d_pelvis')!.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh && m.material instanceof THREE.MeshStandardMaterial) {
        bodyMat = m.material;
      }
    });
    pilot.group.getObjectByName('pilot3d_head_visual')!.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh && m.material instanceof THREE.MeshPhysicalMaterial) {
        visorMat = m.material;
      }
    });

    expect(bodyMat).not.toBeNull();
    expect(visorMat).not.toBeNull();
    expect(bodyMat!.customProgramCacheKey()).not.toBe(visorMat!.customProgramCacheKey());

    const forbiddenRe = /\b(active|input|output|filter|sample|half|fixed)\b/g;
    const dummyRenderer = {} as THREE.WebGLRenderer;
    for (const mat of [bodyMat!, visorMat!]) {
      const shader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: '#include <common>',
        fragmentShader: '#include <common>\n#include <emissivemap_fragment>',
      };
      mat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, dummyRenderer);
      expect(shader.fragmentShader).toContain('vec3 evalSuitVisorFresnelRim(');
      expect(shader.fragmentShader).toContain('evalSuitVisorFresnelRim(');

      // Every declared uniform must appear in fragmentShader body (0 dead uniforms)
      for (const uniformName of Object.keys(shader.uniforms)) {
        const declRe = new RegExp(`uniform\\s+\\w+\\s+${uniformName}\\s*;`);
        expect(shader.fragmentShader).toMatch(declRe);
        const strippedDecl = shader.fragmentShader.replace(declRe, '');
        expect(strippedDecl).toContain(uniformName);
      }

      // Live accent color sync
      const uAccent = shader.uniforms.uRimAccentColor?.value as THREE.Color;
      expect(uAccent).toBeInstanceOf(THREE.Color);
      pilot.setTierAccent(0xff5890);
      expect(uAccent.getHex()).toBe(0xff5890);

      // 0 GLSL ES reserved words outside comments
      const glslNoComments = shader.fragmentShader
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ');
      expect(glslNoComments.match(forbiddenRe)).toBeNull();
    }

    pilot.dispose();
  });

  it('aligns wall_run palm flush into -wallNormal at grazing yaw ±0.60 with zero penetration, fast-clasps vine fingers, and places vine eyeZ at +0.02m', () => {
    const pilot = createPilot3DModel(0x42ffd2);
    pilot.setFirstPersonMode(true);

    // 1. World-space wall_run wrist palmDot >= 0.95 and zero wall penetration > 0.005m at grazing yaw ±0.60
    const vVert = new THREE.Vector3();
    const palmW = new THREE.Vector3();
    const hq = new THREE.Quaternion();
    for (const side of [-1, 1] as const) {
      const wallFaceX = side * 0.37;
      const yaw = side * -0.6;
      pilot.resetContactPinState();
      pilot.group.position.set(0, 0, 0);
      pilot.group.rotation.y = yaw;
      for (let w = 0; w < 12; w++) {
        pilot.setLocomotionContext({ eyePitchRad: 0, grounded: false });
        pilot.update('airborne_fall', makeBaseParams({ airborne: true }), 1 / 60, w / 60);
      }
      const handName = side < 0 ? 'pilot3d_hand_l' : 'pilot3d_hand_r';
      const foreName = side < 0 ? 'pilot3d_arm_fore_l' : 'pilot3d_arm_fore_r';
      const handObj = pilot.group.getObjectByName(handName)!;
      const foreObj = pilot.group.getObjectByName(foreName)!;
      const tgt = { x: wallFaceX - side * 0.042, y: 1.44, z: -0.45 };
      let maxPen = -Infinity;
      for (let i = 0; i < 45; i++) {
        pilot.setLocomotionContext({
          eyePitchRad: 0,
          handTargetL: side < 0 ? tgt : null,
          handTargetR: side > 0 ? tgt : null,
          handLockL: side < 0 ? 1 : 0,
          handLockR: side > 0 ? 1 : 0,
          wallNormalX: -side,
          wallNormalZ: 0,
          wallDirX: 0,
          wallDirZ: -1,
          wallFaceX,
          wallFaceZ: 0,
        });
        pilot.update(
          side < 0 ? 'wall_run_left' : 'wall_run_right',
          makeBaseParams({ airborne: true, walkPhase: i * 0.14 }),
          1 / 60,
          1 + i / 60
        );
        pilot.group.updateMatrixWorld(true);
        for (const limbObj of [handObj, foreObj]) {
          limbObj.traverse((ch) => {
            const m = ch as THREE.Mesh;
            if (!m.isMesh || !m.visible || m.name === 'pilot3d_head_shadow_proxy' || !m.geometry) return;
            const pa = m.geometry.getAttribute('position');
            if (!pa) return;
            for (let k = 0; k < pa.count; k++) {
              vVert.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
              const pen = side > 0 ? vVert.x - wallFaceX : wallFaceX - vVert.x;
              if (pen > maxPen) maxPen = pen;
            }
          });
        }
      }
      handObj.getWorldQuaternion(hq);
      palmW.set(0, 0, -1).applyQuaternion(hq);
      expect(palmW.x * side).toBeGreaterThanOrEqual(0.95);
      expect(maxPen).toBeLessThanOrEqual(0.005);
    }

    // 2. Fast vine fingerCurl clasp (>= 0.85 * target within 60ms) and cranial eyeZ = +0.02m aft of skull center
    pilot.resetContactPinState();
    pilot.group.position.set(0, 0, 0);
    pilot.group.rotation.y = 0;
    pilot.setLocomotionContext({ eyePitchRad: 0, grounded: false });
    for (let i = 0; i < 15; i++) {
      pilot.update('airborne_fall', makeBaseParams({ airborne: true }), 1 / 60, 2 + i / 60);
    }
    const fingersL = pilot.group.getObjectByName('pilot3d_fingers_l')!;
    const fingersR = pilot.group.getObjectByName('pilot3d_fingers_r')!;
    for (let i = 0; i < 4; i++) {
      pilot.update('vine_swing', makeBaseParams({ airborne: true }), 1 / 60, 3 + i / 60);
    }
    expect(fingersL.rotation.x).toBeGreaterThan(0.95);
    expect(fingersR.rotation.x).toBeGreaterThan(0.95);

    for (let i = 0; i < 30; i++) {
      pilot.update('vine_swing', makeBaseParams({ airborne: true }), 1 / 60, 4 + i / 60);
    }
    pilot.group.updateMatrixWorld(true);
    const headPos = pilot.headPivot.getWorldPosition(new THREE.Vector3());
    const headInvQ = pilot.headPivot.getWorldQuaternion(new THREE.Quaternion()).invert();
    const eyeLocal = pilot.getFirstPersonEyeWorldPos(new THREE.Vector3(), 0).sub(headPos).applyQuaternion(headInvQ);
    expect(eyeLocal.z).toBeCloseTo(0.02, 2);

    pilot.dispose();
  });
});
