import { Frustum, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { cloudVisibility } from '../src/render/cloudVisibility';
import { buildVolumetricCloudDeck } from '../src/render/environmentBuilders';
import { CLOUD_FIELD_SPAN, CLOUD_WIND_VX, CLOUD_WIND_VZ, getClimatePreset } from '../src/sim/climate';

it('keeps visible cloud centres and transparency order through mirror passes, wind and re-sorts', () => {
  const resources: Array<{ dispose(): void }> = [];
  const deck = buildVolumetricCloudDeck(getClimatePreset('alpine_mountains'), 1979, resources)!;
  const layers = deck.strataMeshes!.map((mesh, i) => {
    const prefix = ['aPuff', 'aAlto', 'aCirrus'][i];
    return {
      mesh, prefix,
      origin: mesh.geometry.getAttribute(prefix + 'Origin'),
      shape: mesh.geometry.getAttribute(prefix + 'Shape'),
    };
  });
  const select = cloudVisibility(deck);
  const camera = new PerspectiveCamera(86, 16 / 9, .08, 6500);
  const wrap = (v: number) => v - Math.round(v / CLOUD_FIELD_SPAN) * CLOUD_FIELD_SPAN;
  for (const time of [0, 32, 1600]) {
    camera.position.set(time * 2, 280, -time);
    deck.update(time, camera.position);
    for (const yaw of [0, Math.PI, 0]) {
      camera.rotation.set(.2, yaw, time ? .8 : 0, 'YXZ');
      camera.updateMatrixWorld();
      select(camera);
      const frustum = new Frustum().setFromProjectionMatrix(
        new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (const { mesh, prefix, origin, shape } of layers) {
        const visible = mesh.geometry.getAttribute(prefix + 'Origin');
        const drawnShape = mesh.geometry.getAttribute(prefix + 'Shape');
        if (mesh === deck.mesh) {
          expect(mesh.count).toBeGreaterThan(0);
          expect(mesh.count).toBeLessThan(origin.count * .75);
        }
        let j = 0;
        const { x, z } = camera.position;
        for (let i = 0; i < origin.count; i++) {
          const centre = new Vector3(x + wrap(origin.getX(i) + time * CLOUD_WIND_VX - x), origin.getY(i),
            z + wrap(origin.getZ(i) + time * CLOUD_WIND_VZ - z));
          if (j < mesh.count && shape.getZ(i) === drawnShape.getZ(j)) {
            expect(visible.getX(j)).toBe(origin.getX(i));
            expect(visible.getZ(j)).toBe(origin.getZ(i));
            j++;
          } else if (frustum.containsPoint(centre)) {
            throw new Error('Culled a visible ' + prefix + ' centre');
          }
        }
        expect(j).toBe(mesh.count);
      }
    }
  }
  for (const resource of resources) resource.dispose();
});

it('submits an intersecting cloud edge and a wrap seam even when their centres are outside', () => {
  const resources: Array<{ dispose(): void }> = [];
  const deck = buildVolumetricCloudDeck(getClimatePreset('arid_desert'), 4079, resources)!;
  const camera = new PerspectiveCamera(90, 1, 1, 6500);
  const positions = deck.mesh.geometry.getAttribute('aPuffOrigin');
  deck.update(0, camera.position);
  for (let i = 0; i < positions.count; i++) positions.setXYZW(i, 0, 0, 900, 50);
  const select = cloudVisibility(deck);
  select(camera);
  expect(deck.mesh.count).toBe(0);
  positions.setXYZW(0, 910, 0, -900, 50);
  positions.setXYZW(1, 0, 0, CLOUD_FIELD_SPAN / 2 - .01, 50);
  select(camera);
  expect(deck.mesh.count).toBe(2);
  for (const resource of resources) resource.dispose();
});
