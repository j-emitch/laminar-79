import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPilot3DModel, type Pilot3DPoseParams } from '../src/pilot/pilot3dModel';
import {
  runLocomotionLabReport,
  runRealRigChecks,
} from '../src/pilot/locomotionLab';
import { DEFAULT_PILOT_ANCHORS, DEFAULT_PILOT_BACKPACK_AABB, isPointInsideAABB } from '../src/pilot/secondaryPhysics';
import {
  VINE_ROPE_RADIUS_M,
  VINE_ROPE_TAIL_EXT_M,
  buildParkourMeshes,
} from '../src/render/surface/parkourMeshes';
import {
  SCARF_VERT_COUNT,
  SCARF_VERT_START,
} from '../src/pilot/pilotConstants';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';

const DT_60 = 1 / 60;
const BASE_PARAMS: Pilot3DPoseParams = {
  leanX: 0,
  leanZ: 0,
  crouch: 0,
  armReach: 0.15,
  sailSide: 1,
  windPull: 0,
  walkPhase: 0,
  breathRateHz: 0.3,
  agsmActive: false,
  boostLevel: 0,
  airborne: false,
};

function distPointToSeg(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t =
    lenSq > 1e-12
      ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq))
      : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
}

describe('Round 17 Wave 17A vine rope tail, 3D forearm clearance, lab parity, scarf & swim polish', () => {
  it('renders a real braided vine rope tail extending +0.18m past physics ropeEnd while pinning anchor at y=0 and clearing all left-hand vertices', () => {
    expect(VINE_ROPE_TAIL_EXT_M).toBe(0.18);
    const course = buildVelvetShearCourse();
    const vine = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
    const handle = buildParkourMeshes([vine]);
    const rig = createPilot3DModel();
    try {
      const ropeMesh = handle.vineRopeMesh!;
      expect(ropeMesh).not.toBeNull();
      const L = vine.ropeLength || 7.2;
      const anchor = new THREE.Vector3(vine.x, vine.obb.cy - vine.obb.hy + 0.04, vine.z);
      const mat = new THREE.Matrix4();
      const vv = new THREE.Vector3();

      for (const theta of [-0.90, 0, 0.85]) {
        handle.update(0.05, { pieceId: vine.id, theta, dirX: 0, dirZ: -1 });
        ropeMesh.getMatrixAt(0, mat);
        const topWorld = new THREE.Vector3(0, 0, 0).applyMatrix4(mat);
        const botWorld = new THREE.Vector3(0, -1, 0).applyMatrix4(mat);
        const ropeEnd = new THREE.Vector3(
          anchor.x,
          anchor.y - L * Math.cos(theta),
          anchor.z - L * Math.sin(theta)
        );
        const u = anchor.clone().sub(ropeEnd).normalize();
        expect(topWorld.distanceTo(anchor)).toBeLessThanOrEqual(1e-4);
        expect(botWorld.distanceTo(ropeEnd.clone().addScaledVector(u, -VINE_ROPE_TAIL_EXT_M))).toBeLessThanOrEqual(1e-4);

        const st = createParkourState();
        const out = createParkourOutput();
        st.mode = 'vine_swing';
        st.activePieceId = vine.id;
        st.activePieceKind = 'vine_anchor';
        st.vineAnchorX = anchor.x;
        st.vineAnchorY = anchor.y;
        st.vineAnchorZ = anchor.z;
        st.vineDirX = 0;
        st.vineDirZ = -1;
        st.vineLength = L;
        st.vineTheta = theta;
        st.vineOmega = 0;
        st.yawRad = 0;
        st.stateTimer = 0.2;
        st.lastUpHeld = true;
        stepParkour(
          st,
          out,
          { moveForward: 1, moveRight: 0, yawRad: 0, upHeld: true, upPressed: false, downHeld: false, downPressed: false, quickTurnPressed: false },
          course.pieces,
          () => 0,
          () => -500,
          9.81,
          DT_60
        );
        rig.resetContactPinState();
        rig.group.position.set(st.x, st.y, st.z);
        rig.group.rotation.y = 0;
        for (let i = 0; i < 45; i++) {
          rig.setLocomotionContext({
            eyePitchRad: 0,
            handTargetL: { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ },
            handTargetR: { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ },
            handLockL: 1,
            handLockR: 1,
          });
          rig.update('vine_swing', { ...BASE_PARAMS, airborne: true, walkPhase: theta * 1.2 }, DT_60, i * DT_60);
        }
        rig.group.updateMatrixWorld(true);
        let minSFromTail = Infinity;
        rig.group.getObjectByName('pilot3d_hand_l')!.traverse((ch) => {
          const m = ch as THREE.Mesh;
          if (!m.isMesh || !m.visible || !m.geometry) return;
          const pa = m.geometry.getAttribute('position');
          if (!pa) return;
          const sk = m as THREE.SkinnedMesh;
          const useSkin = sk.isSkinnedMesh && typeof sk.getVertexPosition === 'function';
          for (let k = 0; k < pa.count; k++) {
            if (useSkin) sk.getVertexPosition(k, vv).applyMatrix4(m.matrixWorld);
            else vv.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
            minSFromTail = Math.min(minSFromTail, vv.sub(botWorld).dot(u));
          }
        });
        expect(minSFromTail).toBeGreaterThanOrEqual(0.02);
      }
    } finally {
      handle.dispose();
      rig.dispose();
    }
  });

  it('clears opposite forearm centerline by >=0.044m across ALL hand vertices for theta in [-0.90, +0.85] in 1P and 3P', () => {
    const course = buildVelvetShearCourse();
    const vine = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
    const rig = createPilot3DModel();
    const vv = new THREE.Vector3();
    const elL = new THREE.Vector3();
    const elR = new THREE.Vector3();
    const hL = new THREE.Vector3();
    const hR = new THREE.Vector3();
    const fQ = new THREE.Quaternion();
    const hQ = new THREE.Quaternion();
    const fZ = new THREE.Vector3();
    const xAx = new THREE.Vector3();
    const yAx = new THREE.Vector3();
    try {
      let minOppClearM = Infinity;
      for (const fp of [true, false]) {
        rig.setFirstPersonMode(fp);
        for (const theta of [-0.90, -0.85, -0.45, 0, 0.45, 0.50, 0.85]) {
          const st = createParkourState();
          const out = createParkourOutput();
          st.mode = 'vine_swing';
          st.activePieceId = vine.id;
          st.activePieceKind = 'vine_anchor';
          st.vineAnchorX = vine.x;
          st.vineAnchorY = vine.obb.cy - vine.obb.hy + 0.04;
          st.vineAnchorZ = vine.z;
          st.vineDirX = 0;
          st.vineDirZ = -1;
          st.vineLength = vine.ropeLength || 7.2;
          st.vineTheta = theta;
          st.vineOmega = 0;
          st.yawRad = 0;
          st.stateTimer = 0.2;
          st.lastUpHeld = true;
          stepParkour(
            st,
            out,
            { moveForward: 1, moveRight: 0, yawRad: 0, upHeld: true, upPressed: false, downHeld: false, downPressed: false, quickTurnPressed: false },
            course.pieces,
            () => 0,
            () => -500,
            9.81,
            DT_60
          );
          const L = st.vineLength;
          const anchor = new THREE.Vector3(st.vineAnchorX, st.vineAnchorY, st.vineAnchorZ);
          const ropeEnd = new THREE.Vector3(
            anchor.x,
            anchor.y - L * Math.cos(st.vineTheta),
            anchor.z - L * Math.sin(st.vineTheta)
          );
          const ropeU = anchor.clone().sub(ropeEnd).normalize();

          rig.resetContactPinState();
          rig.group.position.set(st.x, st.y, st.z);
          rig.group.rotation.y = 0;
          for (let i = 0; i < 45; i++) {
            rig.setLocomotionContext({
              eyePitchRad: 0,
              handTargetL: { x: out.handTargetLX, y: out.handTargetLY, z: out.handTargetLZ },
              handTargetR: { x: out.handTargetRX, y: out.handTargetRY, z: out.handTargetRZ },
              handLockL: 1,
              handLockR: 1,
            });
            rig.update('vine_swing', { ...BASE_PARAMS, airborne: true, walkPhase: theta * 1.2 }, DT_60, i * DT_60);
          }
          rig.group.updateMatrixWorld(true);
          rig.group.getObjectByName('pilot3d_elbow_l')!.getWorldPosition(elL);
          rig.group.getObjectByName('pilot3d_elbow_r')!.getWorldPosition(elR);
          rig.group.getObjectByName('pilot3d_hand_l')!.getWorldPosition(hL);
          rig.group.getObjectByName('pilot3d_hand_r')!.getWorldPosition(hR);

          for (const tag of ['l', 'r'] as const) {
            const oppEl = tag === 'l' ? elR : elL;
            const oppWr = tag === 'l' ? hR : hL;
            rig.group.getObjectByName(`pilot3d_hand_${tag}`)!.traverse((ch) => {
              const m = ch as THREE.Mesh;
              if (!m.isMesh || !m.visible || !m.geometry) return;
              const pa = m.geometry.getAttribute('position');
              if (!pa) return;
              const sk = m as THREE.SkinnedMesh;
              const useSkin = sk.isSkinnedMesh && typeof sk.getVertexPosition === 'function';
              for (let k = 0; k < pa.count; k++) {
                if (useSkin) sk.getVertexPosition(k, vv).applyMatrix4(m.matrixWorld);
                else vv.set(pa.getX(k), pa.getY(k), pa.getZ(k)).applyMatrix4(m.matrixWorld);
                minOppClearM = Math.min(minOppClearM, distPointToSeg(vv, oppEl, oppWr));
              }
            });

            rig.group.getObjectByName(`pilot3d_arm_fore_${tag}`)!.getWorldQuaternion(fQ);
            fZ.set(0, 0, 1).applyQuaternion(fQ);
            expect(fZ.z).toBeGreaterThan(0.2);

            if (theta >= 0) {
              const s = tag === 'l' ? -1 : 1;
              rig.group.getObjectByName(`pilot3d_hand_${tag}`)!.getWorldQuaternion(hQ);
              xAx.set(1, 0, 0).applyQuaternion(hQ).multiplyScalar(s);
              yAx.set(0, -1, 0).applyQuaternion(hQ);
              expect(xAx.dot(ropeU)).toBeGreaterThanOrEqual(0.78);
              expect(Math.abs(yAx.dot(ropeU))).toBeLessThanOrEqual(0.56);
            }
          }
        }
      }
      expect(minOppClearM).toBeGreaterThanOrEqual(0.044);
    } finally {
      rig.dispose();
    }
  });

  it('exports runRealRigChecks() passing with closed blind spots and fails scorecard if R18 gates regress', async () => {
    const rrc = await runRealRigChecks();
    expect(VINE_ROPE_RADIUS_M).toBe(0.024);
    expect(rrc.passed).toBe(true);
    expect(rrc.totalDrawables).toBeLessThanOrEqual(36);
    expect(rrc.minEyeClearanceM).toBeGreaterThanOrEqual(0.175);
    // Matches expanded 13-regime matrix with downhill low-g stance compliance (Pelagia/Orion -20° sprints well under 23.5 rad/s).
    expect(rrc.liveMaxJointAngVelRadS).toBeLessThanOrEqual(23.5);
    expect(rrc.frustumPoseCount).toBeGreaterThanOrEqual(23);
    expect(rrc.liveSpeederFrustumPassed).toBe(true);
    expect(rrc.liveSpeederFrustumMinZM).toBeGreaterThanOrEqual(0.175);
    expect(rrc.liveSpeederFrustumStraddlingTris).toBe(0);
    expect(rrc.liveTransitionsMaxPelvisStepM).toBeLessThanOrEqual(0.025);
    expect(rrc.liveTransitionsMaxEyeStepM).toBeLessThanOrEqual(0.03);
    expect(rrc.nearPlaneStraddlingTris).toBe(0);
    expect(rrc.liveRomViolations).toBe(0);
    expect(rrc.vineHandOverlapCount).toBe(0);
    expect(rrc.vineMinHandToOppForeM).toBeGreaterThanOrEqual(0.044);
    expect(rrc.vineMinHandToOppForeSurfaceM).toBeGreaterThanOrEqual(0.012);
    expect(rrc.vineRopeChordMaxDistM).toBeLessThanOrEqual(0.025);
    expect(rrc.swimStrokePassed).toBe(true);
    expect(rrc.scarfRootVisibilityPassed).toBe(true);

    const badReport = runLocomotionLabReport({
      regimes: ['walk'],
      realRigChecks: {
        ...rrc,
        frustumPoseCount: 20,
        liveSpeederFrustumPassed: false,
        liveTransitionsMaxEyeStepM: 0.045,
        vineMinHandToOppForeM: 0.012,
        vineMinHandToOppForeSurfaceM: 0.004,
        scarfRootVisibilityPassed: false,
        swimStrokePassed: false,
      },
    });
    expect(badReport.passed).toBe(false);
    expect(badReport.failures.map((f) => f.check)).toEqual(
      expect.arrayContaining([
        'frustumPoseCount',
        'liveSpeederFrustum',
        'liveTransitionsEyeStep',
        'vineMinHandToOppForeM',
        'vineMinHandToOppForeSurfaceM',
        'scarfRootVisibility',
        'swimStroke',
      ])
    );
  }, 120_000);

  it('twists scarf ribbon continuously from root clasp for rear 3P & profile readability with alternating freestyle crawl swim', () => {
    const rig = createPilot3DModel();
    try {
      rig.setFirstPersonMode(false);
      rig.setLocomotionContext({ surfaceGravity: 9.81, wind: { x: 0, y: 0, z: 0 } });
      for (let i = 0; i < 60; i++) {
        rig.update('standing_idle', BASE_PARAMS, DT_60, i * DT_60);
      }
      const secMesh = rig.group.getObjectByName('pilot3d_secondary_chains') as THREE.Mesh;
      const pa = secMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      // Continuous root twist (evalScarfTwistRad(0) = 0.44 rad) yields >= 1.2cm rear-3P width right at the clasp
      const rootDx = Math.abs(pa.getX(SCARF_VERT_START + 2) - pa.getX(SCARF_VERT_START));
      expect(rootDx).toBeGreaterThanOrEqual(0.012);
      const rootMid = {
        x: 0.5 * (pa.getX(SCARF_VERT_START) + pa.getX(SCARF_VERT_START + 2)),
        y: 0.5 * (pa.getY(SCARF_VERT_START) + pa.getY(SCARF_VERT_START + 2)),
        z: 0.5 * (pa.getZ(SCARF_VERT_START) + pa.getZ(SCARF_VERT_START + 2)),
      };
      expect(
        Math.hypot(
          rootMid.x - DEFAULT_PILOT_ANCHORS.scarfTether.x,
          rootMid.y - DEFAULT_PILOT_ANCHORS.scarfTether.y,
          rootMid.z - DEFAULT_PILOT_ANCHORS.scarfTether.z
        )
      ).toBeLessThanOrEqual(0.015);
      // Downstream tip shows substantial projected width in BOTH X (rear 3P) and Y/Z (right profile)
      const tipBase = SCARF_VERT_START + 15 * 6;
      const tipDx = Math.abs(pa.getX(tipBase + 5) - pa.getX(tipBase + 1));
      const tipDyz = Math.hypot(
        pa.getY(tipBase + 5) - pa.getY(tipBase + 1),
        pa.getZ(tipBase + 5) - pa.getZ(tipBase + 1)
      );
      expect(tipDx).toBeGreaterThanOrEqual(0.05);
      expect(tipDyz).toBeGreaterThanOrEqual(0.025);
      for (let k = SCARF_VERT_START; k < SCARF_VERT_START + SCARF_VERT_COUNT; k++) {
        expect(isPointInsideAABB({ x: pa.getX(k), y: pa.getY(k), z: pa.getZ(k) }, DEFAULT_PILOT_BACKPACK_AABB, 0)).toBe(false);
      }

      // Swimming uses alternating freestyle crawl stroke (forward reach +Y >= 0.62m, |x| <= 0.36m, unclamped elbow ROM)
      const sh = new THREE.Vector3();
      const el = new THREE.Vector3();
      const wr = new THREE.Vector3();
      const spPos = new THREE.Vector3();
      const spQ = new THREE.Quaternion();
      const spInvQ = new THREE.Quaternion();
      let minBendDeg = Infinity;
      let maxBendDeg = 0;
      let minLY = Infinity;
      let maxLY = -Infinity;
      let maxAbsX = 0;
      for (let i = 0; i < 110; i++) {
        rig.update('swimming', { ...BASE_PARAMS, walkPhase: (i * Math.PI * 2) / 80 }, DT_60, 2 + i * DT_60);
        rig.group.updateMatrixWorld(true);
        if (i < 30) continue;
        const sp = rig.group.getObjectByName('pilot3d_spine')!;
        sp.getWorldPosition(spPos);
        sp.getWorldQuaternion(spQ);
        spInvQ.copy(spQ).invert();
        for (const tag of ['l', 'r'] as const) {
          rig.group.getObjectByName(`pilot3d_arm_upper_${tag}`)!.getWorldPosition(sh);
          rig.group.getObjectByName(`pilot3d_elbow_${tag}`)!.getWorldPosition(el);
          rig.group.getObjectByName(`pilot3d_hand_${tag}`)!.getWorldPosition(wr);
          const u1 = el.clone().sub(sh).normalize();
          const u2 = wr.clone().sub(el).normalize();
          const bendDeg = Math.acos(Math.max(-1, Math.min(1, u1.dot(u2)))) * (180 / Math.PI);
          minBendDeg = Math.min(minBendDeg, bendDeg);
          maxBendDeg = Math.max(maxBendDeg, bendDeg);
          const localH = wr.clone().sub(spPos).applyQuaternion(spInvQ);
          maxAbsX = Math.max(maxAbsX, Math.abs(localH.x));
          if (tag === 'l') {
            minLY = Math.min(minLY, localH.y);
            maxLY = Math.max(maxLY, localH.y);
          }
        }
      }
      expect(maxLY - minLY).toBeGreaterThanOrEqual(0.62);
      expect(maxAbsX).toBeLessThanOrEqual(0.36);
      expect(minBendDeg).toBeLessThan(80);
      expect(maxBendDeg).toBeLessThan(130);
    } finally {
      rig.dispose();
    }
  });
});
