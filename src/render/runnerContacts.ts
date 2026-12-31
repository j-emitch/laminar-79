import type { Object3D } from 'three';
import { PILOT_RIG_METRICS } from '../pilot/pilotIkRig';
import { clamp, smoothstep, type Vec3 } from '../sim/math';
import type { OnFootState } from '../sim/vehicleMode';
import type { ContactOccluderEntry, ContactOccludersInput } from './ambientOcclusion';

/** Frame scratch owns all entries, even when a mode only uses one. */
export type FrameContactSlots = Record<keyof ContactOccludersInput, ContactOccluderEntry>;

// The tip curls up during toe-off. Span the load-bearing heel and ball
// instead, with the centre of the occluding volume just inside the boot.
const HEEL = PILOT_RIG_METRICS.footHeelBack * 0.56;
const BALL = PILOT_RIG_METRICS.footBallFwd;
const HALF_SPAN = (HEEL + BALL) * 0.5;
const CENTRE_Z = (HEEL - BALL) * 0.5;
const SOLE_HEIGHT = 0.052;
const CENTRE_Y = SOLE_HEIGHT - PILOT_RIG_METRICS.ankleHeight;
const BOOT_RADIUS = 0.102;

/**
 * Sample only the three posed joints needed for ambient occlusion. Their
 * local pose is final before the scene-wide matrix update. Simulation foot
 * locks are IK goals and can both be zero between steps or in a slide.
 */
export class RunnerContacts {
  private readonly left: Object3D | undefined;
  private readonly right: Object3D | undefined;
  private readonly pelvis: Object3D | undefined;
  private readonly leftAxis = { x: 0, y: 0, z: 0 };
  private readonly rightAxis = { x: 0, y: 0, z: 0 };

  constructor(private readonly root: Object3D) {
    this.left = root.getObjectByName('pilot3d_boot_l');
    this.right = root.getObjectByName('pilot3d_boot_r');
    this.pelvis = root.getObjectByName('pilot3d_pelvis');
  }

  private sole(boot: Object3D, axis: Vec3, slot: ContactOccluderEntry, normal: Vec3, strength: number): void {
    boot.updateWorldMatrix(false, false);
    const m = boot.matrixWorld.elements;
    const floor = this.root.matrixWorld.elements;
    slot.x = m[12] + m[4] * CENTRE_Y + m[8] * CENTRE_Z;
    slot.y = m[13] + m[5] * CENTRE_Y + m[9] * CENTRE_Z;
    slot.z = m[14] + m[6] * CENTRE_Y + m[10] * CENTRE_Z;
    slot.radius = BOOT_RADIUS;
    axis.x = -m[8] * HALF_SPAN;
    axis.y = -m[9] * HALF_SPAN;
    axis.z = -m[10] * HALF_SPAN;
    slot.bootAxis = axis;

    // Fade the elevated swing foot, keeping the lower end of a rolling
    // heel visible. The receiver then evaluates its own actual distance.
    const height = (slot.x - floor[12]) * normal.x +
      (slot.y - floor[13]) * normal.y + (slot.z - floor[14]) * normal.z;
    const lowerEnd = Math.abs(axis.x * normal.x + axis.y * normal.y + axis.z * normal.z);
    const clearance = height - lowerEnd - SOLE_HEIGHT;
    slot.fade = strength * (1 - smoothstep(0.018, 0.11, clearance));
  }

  writePose(state: Readonly<OnFootState>, slots: FrameContactSlots): void {
    if (!this.root.visible || !this.left || !this.right || !this.pelvis) return;
    if (state.swimming || state.hydroSkipping) return;
    const gap = state.grounded ? 0 : Math.max(0, state.pos.y - state.groundHeight);
    const dry = state.wading ? 0.46 : 1;
    const shade = dry * (1 - smoothstep(0.04, 0.92, gap));
    if (shade <= 0) return;

    this.root.updateWorldMatrix(true, false);
    const strength = dry * (1 - smoothstep(0.0, 0.22, gap));
    if (strength > 0) {
      this.sole(this.left, this.leftAxis, slots.leftBoot, state.lastSurfaceNormal, strength);
      this.sole(this.right, this.rightAxis, slots.rightBoot, state.lastSurfaceNormal, strength);
    }
    // The torso blocks diffuse sky even while both heels are lifted.
    // Follow the pelvis through a crouch or slide and shrink the footprint.
    this.pelvis.updateWorldMatrix(false, false);
    const hip = this.pelvis.matrixWorld.elements;
    const floorY = this.root.matrixWorld.elements[13];
    const h = clamp((hip[13] - floorY) * 0.58 + 0.18, 0.34, 0.78);
    const body = slots.secondaryBody;
    body.x = hip[12];
    body.y = floorY + h;
    body.z = hip[14];
    body.radius = 0.29 + h * 0.32;
    body.fade = 0.84 * shade;
  }
}

/** Clear load and orientation on a hidden rig or when swapping modes. */
export function updateRunnerContacts(
  contacts: RunnerContacts | null, state: Readonly<OnFootState> | null, slots: FrameContactSlots,
): void {
  const left = slots.leftBoot, right = slots.rightBoot, body = slots.secondaryBody;
  left.fade = right.fade = body.fade = 0;
  left.radius = right.radius = state ? BOOT_RADIUS : 0;
  left.bootAxis = right.bootAxis = undefined;
  body.radius = 0;
  if (state) contacts?.writePose(state, slots);
}
