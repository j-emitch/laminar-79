import { Box3, BufferAttribute, BufferGeometry, DynamicDrawUsage, Frustum, Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, Raycaster, Sphere, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { COAST } from '../src/render/coastalPatch';
import { buildHyperRealTerrain, buildHyperRealWater } from '../src/render/environmentBuilders';
import { gridVisibility } from '../src/render/gridVisibility';
import { outerTerrain } from '../src/render/outerTerrain';
import { FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';

// Require the original winding for every face whose (possibly displaced)
// bounds meet the frustum, even when none of its vertices are in shot.
function faceCheck(geometry: BufferGeometry, swell = 0) {
  const source = geometry.index!;
  const position = geometry.getAttribute('position');
  const key = (indices: ArrayLike<number>, i: number) => indices[i] + ',' + indices[i + 1] + ',' + indices[i + 2];
  return (camera: PerspectiveCamera, shell?: Sphere) => {
    const bounds = new Box3(), point = new Vector3();
    const frustum = new Frustum().setFromProjectionMatrix(
      new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const visible = new Set<string>();
    for (let i = 0; i < geometry.drawRange.count; i += 3) visible.add(key(geometry.index!.array, i));
    expect(visible.size * 3).toBe(geometry.drawRange.count);
    let nextWaterFace = 0;
    for (let i = 0; i < source.count; i += 3) {
      const face = key(source.array, i);
      if (swell && visible.has(face)) {
        if (key(geometry.index!.array, nextWaterFace) !== face) throw new Error('Changed water blending order');
        nextWaterFace += 3;
      }
      bounds.makeEmpty();
      for (let j = i; j < i + 3; j++) bounds.expandByPoint(point.fromBufferAttribute(position, source.getX(j)));
      if (frustum.intersectsBox(bounds.expandByScalar(swell)) && (!shell || bounds.intersectsSphere(shell)) && !visible.has(face)) {
        throw new Error('Missing visible triangle ' + i / 3);
      }
    }
  };
}

it('preserves interior peaks, wave crests and partial edge tiles through fast camera turns', () => {
  const sea = new PlaneGeometry(98, 98, 49, 49).rotateX(-Math.PI / 2);
  const ridge = sea.clone();
  ridge.getAttribute('position').setY(8 * 50 + 24, 30);
  const reflectionMesh = new Mesh(ridge.clone());
  const original = reflectionMesh.geometry.index;
  const checkLand = faceCheck(ridge), checkSea = faceCheck(sea, 7);
  const select = gridVisibility({ mesh: new Mesh(ridge), reflectionMesh }, { mesh: new Mesh(sea) }, []);
  const camera = new PerspectiveCamera(12, 1, .01, 115);
  const draw = ridge.index;
  for (const [altitude, pitch, yaw] of [[30, 0, 0], [8, 0, 0], [3, -.2, 2.65], [6, .5, 1.1], [100, 1, 0], [30, 0, 0]]) {
    camera.position.set(0, altitude, 0);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    select(camera);
    checkLand(camera);
    checkSea(camera);
    if (altitude === 30) expect(ridge.drawRange.count).toBeGreaterThan(0);
    if (altitude === 8) expect(sea.drawRange.count).toBeGreaterThan(0);
    if (altitude === 100) expect(sea.drawRange.count + ridge.drawRange.count).toBe(0);
    const version = draw!.version;
    select(camera);
    expect(ridge.index).toBe(draw);
    expect(draw!.version).toBe(version);
    expect(reflectionMesh.geometry.index).toBe(original);
    expect(reflectionMesh.geometry.drawRange.count).toBe(Infinity);
  }
});

it('keeps the visible seabed and wave crests when the submerged horizon moves past a still camera', () => {
  const grid = new PlaneGeometry(960, 960, 96, 96).rotateX(-Math.PI / 2);
  const water = grid.clone();
  const checkLand = faceCheck(grid), checkWater = faceCheck(water, 7);
  const select = gridVisibility({ mesh: new Mesh(grid), reflectionMesh: new Mesh() }, { mesh: new Mesh(water) }, []);
  const camera = new PerspectiveCamera(90, 1, .08, 900);
  camera.position.set(0, 6, 180);
  camera.updateMatrixWorld();
  select(camera);
  const before = grid.drawRange.count + water.drawRange.count;
  const shell = new Sphere(camera.position.clone(), 166);
  for (const x of [0, 145, -145]) {
    shell.center.x = x;
    select(camera, shell);
    checkLand(camera, shell);
    checkWater(camera, shell);
    expect(grid.drawRange.count + water.drawRange.count).toBeLessThan(before * .4);
  }
  select(camera);
  checkLand(camera);
  checkWater(camera);
  expect(grid.drawRange.count + water.drawRange.count).toBe(before);
});

it('does not crop geometry shared with the reflection camera', () => {
  const mesh = new Mesh(new PlaneGeometry(100, 100, 32, 32));
  const source = mesh.geometry.index;
  const select = gridVisibility({ mesh, reflectionMesh: new Mesh(mesh.geometry) }, null, []);
  select(new PerspectiveCamera());
  expect(mesh.geometry.index).toBe(source);
  expect(mesh.geometry.drawRange.count).toBe(Infinity);
});

it('keeps wet and borderline inland cells, restores the underside and follows edits at a fixed camera', () => {
  const water = new PlaneGeometry(48, 48, 24, 24).rotateX(-Math.PI / 2);
  const source = water.index!;
  const depths = new Float32Array(25 * 25).fill(-2);
  depths[10 * 25 + 10] = 1;
  depths[14 * 25 + 18] = -.12;
  water.setAttribute('aSignedDepth', new BufferAttribute(depths, 1));
  const mesh = new Mesh(water);
  const uniforms = { uHasOcean: { value: 0 } };
  const select = gridVisibility({ mesh: new Mesh(), reflectionMesh: new Mesh() }, { mesh, uniforms }, []);
  const camera = new PerspectiveCamera(90, 1, .08, 150);
  camera.position.y = 100;
  camera.rotation.x = -Math.PI / 2;
  camera.updateMatrixWorld();
  select(camera);
  expect(water.drawRange.count).toBe(8 * 6);
  const original = water.index!.array.slice(0, 8 * 6);
  const start = (9 * 24 + 9) * 6;
  source.array.fill(0, start, start + 6);
  source.needsUpdate = true;
  select(camera);
  expect(water.index!.array.slice(0, 6).every(n => n === 0)).toBe(true);
  source.array.set(original.subarray(0, 6), start);
  source.needsUpdate = true;
  select(camera);
  expect(water.index!.array.slice(0, 8 * 6)).toEqual(original);
  mesh.visible = false;
  select(camera);
  expect(water.drawRange.count).toBe(source.count);
  expect(water.index!.array).toEqual(source.array);
  mesh.visible = true;
  select(camera);
  expect(water.drawRange.count).toBe(8 * 6);
  uniforms.uHasOcean.value = 1;
  select(camera);
  expect(water.drawRange.count).toBe(source.count);
});

it('submits near land first and coalesces edits made before the next GPU upload', () => {
  const land = new PlaneGeometry(640, 640, 64, 64).rotateX(-Math.PI / 2);
  const select = gridVisibility({ mesh: new Mesh(land), reflectionMesh: new Mesh() }, null, []);
  const camera = new PerspectiveCamera(90, 1, .08, 1500);
  camera.rotation.x = -Math.PI / 2;
  const draw = land.index!;
  const uploaded = draw.array.slice();
  for (const x of [240, -240, 240]) {
    camera.position.set(x, 800, x);
    camera.updateMatrixWorld();
    select(camera);
    expect(land.drawRange.count).toBe(draw.count);
    const corner = draw.getX(0);
    expect(land.getAttribute('position').getX(corner)).toBe(x - 80);
    expect(land.getAttribute('position').getZ(corner)).toBeCloseTo(x - 80);
  }
  expect(draw.updateRanges).toHaveLength(1);
  for (const { start, count } of draw.updateRanges) {
    uploaded.set(draw.array.subarray(start, start + count), start);
  }
  expect(uploaded.every((value, i) => value === draw.array[i])).toBe(true);
});

it('uploads a local shore edit and handles spans across partial tiles and hidden rows', () => {
  const n = 49;
  const land = new PlaneGeometry(196, 196, n, n).rotateX(-Math.PI / 2);
  const full = land.clone();
  const local = land.index!.setUsage(DynamicDrawUsage), reference = full.index!;
  const original = reference.array.slice();
  const select = gridVisibility({ mesh: new Mesh(land), reflectionMesh: new Mesh() }, null, []);
  const repack = gridVisibility({ mesh: new Mesh(full), reflectionMesh: new Mesh() }, null, []);
  const draw = land.index!;
  const camera = new PerspectiveCamera(80, 1, .08, 600);
  function compare(x: number, pitch = -Math.PI / 2) {
    camera.position.set(x, 380, -35);
    camera.rotation.x = pitch;
    camera.updateMatrixWorld();
    select(camera);
    repack(camera);
    expect(local.updateRanges).toHaveLength(0);
    expect(land.drawRange).toEqual(full.drawRange);
    expect(draw.array.subarray(0, land.drawRange.count).every((v, i) => v === full.index!.array[i])).toBe(true);
  }
  function edit(cell: number, cells: number, hide: boolean) {
    const start = cell * 6, count = cells * 6;
    for (const index of [local, reference]) {
      if (hide) index.array.fill(0, start, start + count);
      else index.array.set(original.subarray(start, start + count), start);
      index.needsUpdate = true;
    }
    local.addUpdateRange(start, count);
  }
  compare(-80);
  draw.clearUpdateRanges();
  edit(8 * n + 7, 2, true);
  compare(-80);
  expect(draw.updateRanges).toHaveLength(1);
  expect(draw.updateRanges[0].count).toBe(16 * 16 * 6);
  edit(15 * n + 15, n + 37, true);
  edit(48 * n + 47, 2, true);
  compare(-80);
  compare(80);
  compare(80, Math.PI / 2);
  edit(15 * n + 15, n + 37, false);
  compare(80, Math.PI / 2);
  compare(80);
  edit(0, n * n, false);
  compare(-80);
});

it('refreshes packed terrain after a coastline edit made behind the camera', () => {
  const land = new PlaneGeometry(64, 64, 32, 32).rotateX(-Math.PI / 2);
  const source = land.index!;
  const select = gridVisibility({ mesh: new Mesh(land), reflectionMesh: new Mesh() }, null, []);
  const camera = new PerspectiveCamera(80, 1, .08, 150);
  camera.position.set(-8, 80, -8);
  function point(pitch: number) {
    camera.rotation.x = pitch;
    camera.updateMatrixWorld();
    select(camera);
  }
  point(-Math.PI / 2);
  expect(land.index!.getX(1)).toBe(33);
  point(Math.PI / 2);
  source.array.fill(0, 0, 6);
  source.needsUpdate = true;
  point(Math.PI / 2);
  expect(land.drawRange.count).toBe(0);
  point(-Math.PI / 2);
  expect(land.index!.array.slice(0, 6).every(n => n === 0)).toBe(true);
  expect(land.index!.getX(7)).toBe(34);
});

it('culls the real expedition rims while keeping moving coarse cells covered only at the current shore', () => {
  const sim = new FluidSimEngine(8034);
  sim.initWorld({ ...region('twin_mirrors'), encounterId: 'twin_mirrors', expedition: true, spawns: [] });
  const resources: Array<{ dispose(): void }> = [];
  const land = buildHyperRealTerrain(sim.terrain, sim.climate.config, resources);
  const water = buildHyperRealWater(sim.terrain, sim.climate.config, resources)!;
  const rims = [outerTerrain(land.mesh, sim.terrain, false), outerTerrain(water.mesh, sim.terrain, true)];
  const coarse = land.mesh.geometry.index!;
  const before = coarse.array.slice();
  const checkRim = faceCheck(rims[0].geometry);
  const checkSea = faceCheck(rims[1].geometry, 7);
  const select = gridVisibility(land, water, rims);
  const camera = new PerspectiveCamera(86, 16 / 9, .08, 6500);
  camera.position.set(0, 285, 281);
  camera.updateMatrixWorld();
  select(camera);
  checkRim(camera);
  checkSea(camera);
  const grids = [land.mesh, water.mesh, ...rims];
  const count = grids.reduce((n, m) => n + m.geometry.drawRange.count, 0);
  const original = grids.reduce((n, m) => n + m.geometry.index!.count, 0);
  expect(count).toBeLessThan(original * .6);
  expect(land.mesh.geometry.index!.array).toBeInstanceOf(Uint32Array);
  expect(water.mesh.geometry.index!.array).toBeInstanceOf(Uint16Array);

  camera.position.set(-1260, 100, -368);
  camera.rotation.x = -Math.PI / 2;
  camera.updateMatrixWorld();
  const patch = land.mesh.getObjectByName(COAST);
  for (const [x, z] of [[-1280.2, -368.8], [-1253.8, -361.2], [-1245, -343], [-1273, -375.5]]) {
    land.update(3, vec3(x, 47, z), 4, 0);
    select(camera);
    const ray = new Raycaster(new Vector3(x, 300, z), new Vector3(0, -1, 0));
    const hits = ray.intersectObject(land.mesh);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(hit => hit.object === patch)).toBe(true);
    expect(coarse.updateRanges).toHaveLength(0);
  }
  land.update(4, vec3(0, 450, 0), 300, 0);
  select(camera);
  expect(coarse.array.every((n, i) => n === before[i])).toBe(true);
  const ray = new Raycaster(new Vector3(-1273, 300, -375.5), new Vector3(0, -1, 0));
  expect(ray.intersectObject(land.mesh)[0]?.object).toBe(land.mesh);
  rims.forEach(rim => rim.geometry.dispose());
  resources.forEach(resource => resource.dispose());
}, 30_000);
