import { Mesh, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createPilot3DModel } from '../src/pilot/pilot3dModel';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';

const flat = () => 0;
const dry = () => -999;

// Use the visible vertices, including the soles, fingertips, wrist and knee
// pads. A clean path for the wrist or ankle alone can miss the actual contact.
for (const [kind, distance, height, speed, fps] of [
  ['vault_block', .46, 1.08, 8.6, 60],
  ['vault_block', .74, 1.18, 11.4, 20],
  ['vault_block', 1.94, 1.08, 6.1, 60],
  ['vault_rail', .46, 1.28, 11.4, 60],
  ['vault_rail', 1.66, 1.08, 8.6, 20],
] as const) {
  it(`clears a ${kind} on a ${distance}m approach at ${fps} Hz`, () => {
    const block = kind === 'vault_block';
    const depth = block ? 1.3 : .35;
    const bar = resolveCoursePiece({
      id: 'obstacle', kind, biomeTag: 'aurelia_mesa', x: 0, z: -depth / 2,
      width: 4, yaw: 0, depth, height: block ? height : .16, elevationOffset: block ? 0 : height,
    }, flat, dry);
    const obstacles = [bar];
    const rig = createPilot3DModel();
    const state = createParkourState(0, 0, distance, 0);
    const output = createParkourOutput();
    const input = {
      moveForward: 1, moveRight: 0, yawRad: 0, upPressed: false, upHeld: false,
      downHeld: false, downPressed: false, quickTurnPressed: false,
    };
    state.vz = -speed;
    let worst = 0;
    let grip = Infinity;
    let phase = 0;
    const point = new Vector3();
    const hand = rig.group.getObjectByName('pilot3d_hand_l')!;
    const right = rig.group.getObjectByName('pilot3d_hand_r')!;
    const pointToTop = (mesh: typeof hand) => {
      mesh.getWorldPosition(point);
      if (point.z > 0 || point.z < -depth) return Infinity;
      return Math.abs(point.y - bar.deckY);
    };
    const dt = 1 / fps;
    try {
      for (let frame = -Math.floor(.4 * fps); frame < .78 * fps; frame++) {
        const t = frame * dt;
        // Feed the actual approach locks into the swinging arms before the
        // jump. Keep the chosen run-up speed and distance deterministic.
        if (frame < 0) {
          const run = createParkourState(0, 0, distance - speed * (t - 1 / 120), 0);
          run.vz = -speed;
          stepParkour(run, output, input, obstacles, flat, dry);
        } else {
          input.upHeld = true;
          input.upPressed = frame === 0;
          for (let k = 0; k < 120 / fps; k++) {
            stepParkour(state, output, input, obstacles, flat, dry);
            input.upPressed = false;
          }
        }
        const z = frame < 0 ? distance - speed * t : state.z;
        const grounded = frame < 0 || state.grounded;
        const vault = state.mode === 'vault';
        if (vault) phase = state.stateTimer / state.vaultDuration;
        if (z < -depth - 1 && !vault) break;
        rig.group.position.set(0, state.y, z);
        rig.setLocomotionContext({
          grounded, surfaceGravity: 9.81, forwardSpeedMps: speed,
          velocity: { x: 0, y: state.vy, z: -speed }, pilotWorldPos: rig.group.position,
          handLockL: output.contactLockL, handLockR: output.contactLockR,
          handTargetL: output.contactLockL ? { x: output.handTargetLX, y: output.handTargetLY, z: output.handTargetLZ } : null,
          handTargetR: output.contactLockR ? { x: output.handTargetRX, y: output.handTargetRY, z: output.handTargetRZ } : null,
        });
        rig.update(vault ? 'vaulting' : grounded ? 'sprinting' : 'airborne_fall', {
          leanX: 0, leanZ: speed / 12, crouch: 0, armReach: .15, sailSide: 1, windPull: 0,
          walkPhase: grounded ? 4 * Math.PI * t : 0, breathRateHz: .26, agsmActive: false,
          boostLevel: .1, airborne: !grounded, vaultPhase: vault ? phase : undefined,
          vaultStyle: vault ? (block ? 'kong_vault' : 'speed_vault') : undefined,
          vaultTop: vault ? bar.deckY - state.y : undefined,
        }, dt, t + 1);
        if (!vault) continue;
        rig.group.updateMatrixWorld(true);
        grip = Math.min(grip, Math.max(pointToTop(hand), block ? pointToTop(right) : 0));
        rig.group.traverseVisible(obj => {
          if (!(obj instanceof Mesh) || obj.name.includes('shadow_proxy')) return;
          const vertices = obj.geometry.getAttribute('position');
          for (let i = 0; i < vertices.count; i++) {
            point.fromBufferAttribute(vertices, i).applyMatrix4(obj.matrixWorld);
            const intrusion = Math.min(bar.deckY - point.y, point.y - bar.obb.cy + bar.obb.hy,
              bar.obb.hx - Math.abs(point.x), -point.z, depth + point.z);
            worst = Math.max(worst, intrusion);
          }
        });
      }
      expect(phase).toBeGreaterThan(.75);
      expect(state.z).toBeLessThan(-depth);
      expect(worst).toBeLessThan(.01);
      expect(grip).toBeLessThan(.085);
    } finally {
      rig.dispose();
    }
  });
}
