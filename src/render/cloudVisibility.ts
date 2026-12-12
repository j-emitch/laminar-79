import { type Camera, DynamicDrawUsage, Frustum, InstancedBufferAttribute, Matrix4, Sphere } from 'three';
import { CLOUD_FIELD_SPAN, CLOUD_WIND_VX, CLOUD_WIND_VZ } from '../sim/climate';
import type { CloudDeckHandle } from './environmentBuilders';

const half = CLOUD_FIELD_SPAN / 2;

function wrap(offset: number): number {
  return offset - CLOUD_FIELD_SPAN * Math.floor((offset + half) / CLOUD_FIELD_SPAN);
}

/** The cloud shaders place each instance in world space with a moving,
 * repeating origin. Three's mesh bounds see only identity matrices.
 * Keep the deck's sorted inputs intact and compact each camera's visible
 * subset into separate draw attributes in the same transparency order. */
export function cloudVisibility(deck: CloudDeckHandle) {
  const frustum = new Frustum(), projection = new Matrix4(), bounds = new Sphere();
  const layers = (deck.strataMeshes ?? [deck.mesh]).map((mesh, index) => {
    const prefix = ['aPuff', 'aAlto', 'aCirrus'][index];
    const { geometry } = mesh;
    const origin = geometry.getAttribute(prefix + 'Origin');
    const shape = geometry.getAttribute(prefix + 'Shape');
    if (!(origin instanceof InstancedBufferAttribute && shape instanceof InstancedBufferAttribute)) return;
    const drawOrigin = origin.clone().setUsage(DynamicDrawUsage);
    const drawShape = shape.clone().setUsage(DynamicDrawUsage);
    geometry.setAttribute(prefix + 'Origin', drawOrigin);
    geometry.setAttribute(prefix + 'Shape', drawShape);
    // Fix Three's transparent object sort point before a pass can have zero instances.
    mesh.computeBoundingSphere();
    const sphere = geometry.boundingSphere!;
    const radius = sphere.radius + sphere.center.length();
    return { mesh, origin, shape, drawOrigin, drawShape, radius };
  });

  return (camera: Camera) => {
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const time: number = deck.uniforms.uTime.value;
    const { x, z } = deck.uniforms.uPlayerPos.value;
    const driftX = time * CLOUD_WIND_VX, driftZ = time * CLOUD_WIND_VZ;
    // Allow for shader float rounding. At a wrap seam either copy can
    // be the one chosen by the GPU, so always submit those instances.
    const margin = 1 + 2e-6 * (Math.abs(driftX) + Math.abs(driftZ) + Math.abs(x) + Math.abs(z));
    for (const layer of layers) {
      if (!layer) continue;
      const { mesh, origin, shape, drawOrigin, drawShape, radius } = layer;
      let count = 0;
      for (let i = 0; i < origin.count; i++) {
        const dx = wrap(origin.getX(i) + driftX - x);
        const dz = wrap(origin.getZ(i) + driftZ - z);
        bounds.center.set(x + dx, origin.getY(i), z + dz);
        // Cumulus uses origin.w on both horizontal axes. Higher layers
        // have a separate Z scale in shape.y. Yaw preserves this bound.
        bounds.radius = radius * Math.max(origin.getW(i), shape.getX(i), shape.getY(i)) + margin;
        if (Math.max(Math.abs(dx), Math.abs(dz)) < half - margin && !frustum.intersectsSphere(bounds)) continue;
        drawOrigin.copyAt(count, origin, i);
        drawShape.copyAt(count, shape, i);
        count++;
      }
      mesh.count = count;
      drawOrigin.needsUpdate = drawShape.needsUpdate = true;
    }
  };
}
