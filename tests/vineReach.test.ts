import { Mesh, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createPilot3DModel } from '../src/pilot/pilot3dModel';

it('keeps the arms and gloves beyond the visor when reaching for a second vine', () => {
  // The next rope can come into range just as the player presses jump.
  // This changes both hand targets and contact strength in a single tick.
  const rig = createPilot3DModel();
  const eye = new Vector3(), point = new Vector3();
  const near = .13;
  const slope = Math.tan(43 * Math.PI / 180);
  const dt = 1 / 60;
  const arms = ['l', 'r'].flatMap(side => ['arm_upper', 'elbow', 'arm_fore', 'hand'].map(part =>
    rig.group.getObjectByName('pilot3d_' + part + '_' + side)!));
  const xAxis = new Vector3(1, 0, 0);
  try {
    rig.setFirstPersonMode(true);
    for (const pitch of [0, -.68, -1.04, -1.25]) {
      let inside = 0, samples = 0;
      for (let f = -30; f < 42; f++) {
        const t = f * dt;
        const lock = f < 0 || f >= 30 ? 0 : Math.min(.92, .71 + .05 * f);
        // Draw the wrists together as weight transfers to the loaded braid.
        const held = f >= 17 && f < 30;
        const z = -Math.min(t, 17 * dt) * 10;
        const y = 4 * t - 4.2 * t * t;
        rig.group.position.set(0, y, z);
        rig.setLocomotionContext({
          grounded: false, surfaceGravity: 8.4, forwardSpeedMps: 10,
          velocity: { x: 0, y: 4 - 8.4 * t, z: -10 }, pilotWorldPos: rig.group.position,
          handLockL: held ? 1 : lock, handLockR: held ? 1 : lock, eyePitchRad: pitch,
          handTargetL: lock ? { x: held ? -.003 : -.068, y: y + 1.565, z: z - .37 } : null,
          handTargetR: lock ? { x: held ? .003 : .068, y: y + 1.675, z: z - .37 } : null,
        });
        rig.update(held ? 'vine_swing' : 'airborne_fall', {
          leanX: 0, leanZ: 10 / 12, crouch: 0, armReach: .15, sailSide: 1, windPull: 0,
          walkPhase: 0, breathRateHz: .26, agsmActive: false, boostLevel: .1, airborne: true,
        }, dt, 7.6 + t);
        if (f < 0) continue;
        rig.group.updateMatrixWorld(true);
        rig.getFirstPersonEyeWorldPos(eye, pitch);
        for (const arm of arms) arm.traverseVisible(mesh => {
          if (!(mesh instanceof Mesh) || mesh.name.includes('shadow_proxy')) return;
          const vertices = mesh.geometry.getAttribute('position');
          for (let i = 0; i < vertices.count; i++) {
            point.fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld)
              .sub(eye).applyAxisAngle(xAxis, -pitch);
            const depth = -point.z;
            if (Math.abs(point.y) > slope * depth || Math.abs(point.x) > slope * depth * 16 / 9) continue;
            samples++;
            if (depth < near) inside++;
          }
        });
      }
      expect(samples).toBeGreaterThan(0);
      expect(inside, 'visor pitch ' + pitch).toBe(0);
    }
  } finally {
    rig.dispose();
  }
});
