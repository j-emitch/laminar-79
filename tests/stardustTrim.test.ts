import { Box3, Ray, Vector3 } from 'three';
import { it, expect } from 'vitest';
import { CORE_HALF_SIZE, gyroPosition, PILLAR } from '../src/cockpit/stardust';

it('does not change throttle when the pilot clicks the Stardust trim mark', () => {
  const eye = new Vector3(0, 0.06, 0.08);
  const ray = new Ray(eye);
  const mark = new Vector3(-PILLAR.x, PILLAR.y, PILLAR.z);
  const gyro = new Vector3();
  const hit = new Box3();
  const size = new Vector3(...CORE_HALF_SIZE).multiplyScalar(2);
  for (const x of [-0.015, 0, 0.015]) for (const y of [0.04, 0.06, 0.08]) {
    for (const z of [0.074, 0.096]) {
      eye.set(x, y, z);
      for (const yaw of [-1, -0.5, 0, 0.5, 1]) for (const power of [0, 0.35, 0.65, 0.85, 1.14]) {
        for (const charge of [0, 1]) for (const time of [Math.PI / 9, Math.PI / 3]) {
          gyroPosition(gyro, time, yaw, power, charge);
          hit.setFromCenterAndSize(gyro, size);
          ray.direction.subVectors(mark, eye).normalize();
          expect(ray.intersectsBox(hit)).toBe(false);
          ray.direction.subVectors(gyro, eye).normalize();
          expect(ray.intersectsBox(hit)).toBe(true);
        }
      }
    }
  }
});
