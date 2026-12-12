import { expect, it } from 'vitest';
import { Group, OctahedronGeometry, PerspectiveCamera, Vector3 } from 'three';
import { attachFormationLights } from '../src/render/formationLights';

it.each([30, 50])('shows the actual salute from either wake at %i m in the aft glass', range => {
  const hull = new Group();
  const prism = new OctahedronGeometry(0.42);
  const mats = attachFormationLights(hull, prism);
  const mirror = new PerspectiveCamera(46, 320 / 120, 2.5, 6500);
  mirror.position.set(0, 0.35, 0.45);
  mirror.rotation.set(0, Math.PI, 0);
  mirror.updateMatrixWorld();
  for (const lane of [-12, 12]) {
    hull.position.set(lane, -2, range);
    for (const bank of [-10, 0, 10]) {
      hull.rotation.z = bank * Math.PI / 180;
      hull.updateMatrixWorld();
      const [port, starboard] = hull.children.map(light => light.getWorldPosition(new Vector3()).project(mirror));
      for (const pos of [port, starboard]) {
        expect(Math.abs(pos.x)).toBeLessThan(0.9);
        expect(Math.abs(pos.y)).toBeLessThan(0.8);
        expect(Math.sign(-pos.x)).toBe(Math.sign(lane)); // horizontally reflected feed
      }
      // At 720p the projected aperture is at least 54 pixels high.
      const separation = (starboard.y - port.y) * 27;
      if (bank === 0) expect(separation).toBeCloseTo(0);
      else expect(separation * Math.sign(bank)).toBeGreaterThan(2.5);
    }
  }
  mats.forEach(material => material.dispose());
  prism.dispose();
});
