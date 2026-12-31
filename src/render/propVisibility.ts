import {
  type Camera, DynamicDrawUsage, Frustum, InstancedBufferAttribute, type InstancedMesh, Matrix4, Sphere,
} from 'three';
import { createRangeUploader } from './rangeUpload';

/** Store immutable rows so a change of view can restore every per-instance
 * attribute together, including wind phase, tint and local water current. */
function packInstances(mesh: InstancedMesh, bounds: Float32Array, draw: InstancedBufferAttribute[]) {
  const original = draw.map(attribute => attribute.clone());
  const upload = draw.map(createRangeUploader);
  for (const attribute of draw) attribute.setUsage(DynamicDrawUsage);
  const slots = new Int32Array(mesh.count);
  for (let i = 0; i < slots.length; i++) slots[i] = i;
  const sphere = new Sphere();
  return (frustum: Frustum, shell?: Sphere) => {
    if (!mesh.visible || (mesh.frustumCulled && !frustum.intersectsObject(mesh))) return;
    let count = 0, first = Infinity, end = 0;
    for (let i = 0; i < slots.length; i++) {
      sphere.center.fromArray(bounds, i * 4);
      sphere.radius = bounds[i * 4 + 3];
      if (!frustum.intersectsSphere(sphere) || (shell && !shell.intersectsSphere(sphere))) continue;
      if (slots[count] !== i) {
        for (let k = 0; k < draw.length; k++) draw[k].copyAt(count, original[k], i);
        slots[count] = i;
        first = Math.min(first, count);
        end = count + 1;
      }
      count++;
    }
    mesh.count = count;
    if (end) for (const update of upload) update(first, end);
  };
}

/** Far stands may span half a valley. Cull within each visible stand while
 * retaining its original bounds and leaving secondary views untouched. */
export function propVisibility(meshes: readonly InstancedMesh[]) {
  const frustum = new Frustum(), matrix = new Matrix4(), sphere = new Sphere();
  const stands = meshes.map(mesh => {
    if (mesh.castShadow || mesh.layers.isEnabled(2) || !mesh.boundingSphere) return;
    const geometry = mesh.geometry;
    const transform = geometry.getAttribute('aTransform');
    const meta = geometry.getAttribute('aMeta');
    const extra = geometry.getAttribute('aExtra');
    if (!(transform instanceof InstancedBufferAttribute && meta instanceof InstancedBufferAttribute &&
          extra instanceof InstancedBufferAttribute) || !geometry.boundingSphere) return;
    const bounds = new Float32Array(mesh.count * 4);
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      sphere.copy(geometry.boundingSphere).applyMatrix4(matrix);
      sphere.center.toArray(bounds, i * 4);
      // The largest trunk + frond displacement is 0.51 * length(1, .45).
      bounds[i * 4 + 3] = sphere.radius + .65 * transform.getW(i) + .1;
    }
    return packInstances(mesh, bounds, [transform, meta, extra, mesh.instanceMatrix]);
  });
  return (camera: Camera, shell?: Sphere) => {
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const select of stands) select?.(frustum, shell);
  };
}

/** The seabed forest spans kilometres, while the moving water column
 * occludes anything outside its opaque shell. Keep full-length blades. */
export function frondVisibility(mesh: InstancedMesh) {
  const flow = mesh.geometry.getAttribute('flow');
  if (!(flow instanceof InstancedBufferAttribute) || !mesh.instanceColor) return;
  // The shader can bend tips beyond Three's undisturbed instance bounds.
  // Rely on our expanded per-blade bounds even after an entirely empty view.
  mesh.frustumCulled = false;
  const frustum = new Frustum(), matrix = new Matrix4();
  const bounds = new Float32Array(mesh.count * 4);
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    const m = matrix.elements;
    const height = Math.hypot(m[4], m[5], m[6]);
    bounds[i * 4] = m[12] + .5 * m[4];
    bounds[i * 4 + 1] = m[13] + .5 * m[5];
    bounds[i * 4 + 2] = m[14] + .5 * m[6];
    // Half the blade plus at most one length sideways and .64 down,
    // with an apron for its tapered cross section and float rounding.
    bounds[i * 4 + 3] = 1.7 * height + .5;
  }
  const select = packInstances(mesh, bounds, [mesh.instanceMatrix, mesh.instanceColor, flow]);
  return (camera: Camera, shell?: Sphere) => {
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    select(frustum, shell);
  };
}
