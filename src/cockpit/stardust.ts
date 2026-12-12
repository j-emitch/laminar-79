import type { Vector3 } from 'three';

// Shared by the Stardust hardware and its physical click targets. A fixed
// box around the full arc of the moving gyro also catches the trim scale.
export const PILLAR = { x: 0.49, y: -0.164, z: -0.625 } as const;
export const CORE_HALF_SIZE = [0.034, 0.034, 0.016] as const;

export function gyroPosition(out: Vector3, time: number, yaw: number, power: number, charge: number): void {
  out.set(-0.316 + yaw * 0.072, -0.22 + Math.sin(time * 4.5) * 0.011 + charge * 0.032,
    -0.42 - power * 0.095);
}
