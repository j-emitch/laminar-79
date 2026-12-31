import { BoxGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera } from 'three';
import { WebGLAttributes } from 'three/src/renderers/webgl/WebGLAttributes.js';
import { expect, it } from 'vitest';
import { propVisibility } from '../src/render/propVisibility';

function stand(extraSize = 3) {
  const positions = [[1, 10], [0, -10], [8.5, -5], [-3, 15], [5.6, -5]];
  const geo = new BoxGeometry(.1, .1, .1);
  const mesh = new InstancedMesh(geo, new MeshBasicMaterial(), positions.length);
  const transform = new InstancedBufferAttribute(new Float32Array(positions.length * 4), 4);
  const meta = new InstancedBufferAttribute(new Float32Array(positions.length * 4), 4);
  const extra = new InstancedBufferAttribute(new Float32Array(positions.length * extraSize), extraSize);
  geo.setAttribute('aTransform', transform);
  geo.setAttribute('aMeta', meta);
  geo.setAttribute('aExtra', extra);
  positions.forEach(([x, z], i) => {
    const yaw = i * .1;
    transform.setXYZW(i, x, 0, z, 1);
    meta.setXYZW(i, i * 2, i * 3, i * 4, yaw);
    if (extraSize === 3) extra.setXYZ(i, i * 5, i * 6, 1 / (1 + i));
    else extra.setXY(i, i * 5, i * 6);
    mesh.setMatrixAt(i, new Matrix4().makeRotationY(yaw).setPosition(x, 0, z));
  });
  mesh.computeBoundingSphere();
  return { mesh, attributes: [transform, meta, extra, mesh.instanceMatrix] };
}

it.each([2, 3])('retains swaying edges and aligns vec%i metadata through reversals and empty views', extraSize => {
  const camera = new PerspectiveCamera(90, 1, .08, 100);
  const { mesh, attributes } = stand(extraSize);
  const original = attributes.map(a => a.array.slice());
  const select = propVisibility([mesh]);
  function check(yaw: number, ids: number[]) {
    camera.rotation.y = yaw;
    camera.updateMatrixWorld();
    select(camera);
    expect(mesh.count).toBe(ids.length);
    const versions = attributes.map(a => a.version);
    for (const [k, a] of attributes.entries()) {
      for (const [dst, src] of ids.entries()) {
        const n = a.itemSize;
        expect(a.array.slice(dst * n, (dst + 1) * n)).toEqual(original[k].slice(src * n, (src + 1) * n));
      }
    }
    select(camera);
    expect(attributes.map(a => a.version)).toEqual(versions);
  }
  check(0, [1, 4]);
  check(Math.PI, [0, 3]);
  check(Math.PI / 2, []);
  check(0, [1, 4]);
  camera.position.z = 50;
  check(0, [0, 1, 2, 3, 4]);
});

it('keeps shadow casters and reflection layers independent of the main view', () => {
  const shadow = stand(), reflection = stand();
  shadow.mesh.castShadow = true;
  reflection.mesh.layers.enable(2);
  const select = propVisibility([shadow.mesh, reflection.mesh]);
  select(new PerspectiveCamera(90, 1, .08, 100));
  for (const { mesh, attributes } of [shadow, reflection]) {
    expect(mesh.count).toBe(5);
    expect(attributes.every(a => a.version === 0)).toBe(true);
  }
});

it('uploads only edited rows and retains changes from a skipped draw', () => {
  const { mesh, attributes } = stand();
  const camera = new PerspectiveCamera(90, 1, .08, 100);
  const select = propVisibility([mesh]);
  const storage = new Map<WebGLBuffer, Float32Array>();
  const writes: number[][] = [];
  let bound: WebGLBuffer;
  const gl = {
    ARRAY_BUFFER: 0x8892,
    FLOAT: 0x1406,
    createBuffer: () => ({}),
    deleteBuffer: (buffer: WebGLBuffer) => storage.delete(buffer),
    bindBuffer: (_target: number, buffer: WebGLBuffer) => { bound = buffer; },
    bufferData: (_target: number, data: Float32Array) => storage.set(bound, data.slice()),
    bufferSubData(_target: number, offset: number, data: Float32Array, start = 0, length = data.length) {
      writes.push([offset, start, length]);
      storage.get(bound)!.set(data.subarray(start, start + length), offset / data.BYTES_PER_ELEMENT);
    },
  };
  const cache = new WebGLAttributes(gl as unknown as WebGL2RenderingContext);
  function draw(first = 0, count = 0) {
    writes.length = 0;
    for (const a of attributes) {
      cache.update(a, gl.ARRAY_BUFFER);
      expect(storage.get(cache.get(a)!.buffer)).toEqual(a.array);
    }
    expect(writes).toEqual(count ? attributes.map(a => [
      first * a.itemSize * a.array.BYTES_PER_ELEMENT, first * a.itemSize, count * a.itemSize,
    ]) : []);
  }
  function view(z: number, yaw: number, fov: number) {
    camera.position.z = z;
    camera.rotation.y = yaw;
    camera.fov = fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    select(camera);
  }
  view(50, 0, 90);
  draw();
  view(0, 0, 90);
  draw(0, 2);
  view(0, 0, 120); // Mutate rows 1 and 2 without submitting this view.
  view(0, Math.PI, 90); // Mutate rows 0 and 1 before the next upload.
  draw(0, 3);
  view(0, 0, 120);
  draw(0, 2);
  view(0, 0, 90);
  draw(1, 1);
  view(0, 0, 90);
  draw();
  for (const a of attributes) cache.remove(a);
  expect(storage.size).toBe(0);
});
