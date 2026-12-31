import { Mesh, PerspectiveCamera, ShaderMaterial } from 'three';
import { expect, it, vi } from 'vitest';
import { region } from '../src/campaign/expedition';
import { markSurfaceCurrent } from '../src/render/depthOptics';
import { buildHyperRealWater } from '../src/render/environmentBuilders';
import { gridVisibility } from '../src/render/gridVisibility';
import { VENT } from '../src/sim/depths';
import { FluidSimEngine } from '../src/sim/engine';
import { SWELLS } from '../src/sim/swell';

it('keeps every ocean triangle that can cross the glints at any swell phase', () => {
  const sim = new FluidSimEngine(1979);
  sim.initWorld({ ...region('twin_mirrors'), expedition: true, encounterId: 'twin_mirrors', spawns: [] });
  const resources: Array<{ dispose(): void }> = [];
  const water = buildHyperRealWater(sim.terrain, sim.climate.config, resources)!;
  const ocean = water.mesh.geometry;
  const release = markSurfaceCurrent(water.mesh)!;
  const glint = water.mesh.children[0];
  if (!(glint instanceof Mesh && glint.material instanceof ShaderMaterial)) throw Error('missing glints');
  const ribbon = glint.geometry;
  const p = ocean.getAttribute('position'), full = ocean.index!.array, kept = ribbon.index!.array;
  expect(ribbon).not.toBe(ocean);
  expect(ribbon.boundingSphere).toBe(ocean.boundingSphere);
  for (const [name, attr] of Object.entries(ocean.attributes)) expect(ribbon.getAttribute(name)).toBe(attr);
  expect(glint.material.vertexShader).toBe((water.mesh.material as ShaderMaterial).vertexShader);
  expect(glint.material.uniforms.uTime).toBe(water.uniforms.uTime);
  expect(kept.byteLength).toBeLessThan(8192);

  // A triangle can move at most the sum of the individual wave amplitudes
  // along either axis. Check all original faces in their transparent order.
  const margin = SWELLS.reduce((sum, wave) => sum + wave.steep * wave.length / (2 * Math.PI), .01);
  let next = 0;
  for (let i = 0; i < full.length; i += 3) {
    const a = full[i], b = full[i + 1], c = full[i + 2];
    if (kept[next] === a && kept[next + 1] === b && kept[next + 2] === c) {
      next += 3;
      continue;
    }
    if (Math.min(p.getX(a), p.getX(b), p.getX(c)) <= VENT.x + 45 + margin &&
        Math.max(p.getX(a), p.getX(b), p.getX(c)) >= VENT.x - 45 - margin &&
        Math.min(p.getZ(a), p.getZ(b), p.getZ(c)) <= VENT.z + 340 + margin &&
        Math.max(p.getZ(a), p.getZ(b), p.getZ(c)) >= VENT.z - 40 - margin) {
      throw Error('Missing potential current face ' + i / 3);
    }
  }
  expect(next).toBe(kept.length);
  const copy = kept.slice();
  const select = gridVisibility({ mesh: new Mesh(), reflectionMesh: new Mesh() }, water, []);
  const camera = new PerspectiveCamera(80, 1, .1, 600);
  camera.position.set(0, 46, 250);
  for (const heading of [0, Math.PI, .5]) {
    camera.rotation.y = heading;
    camera.updateMatrixWorld();
    select(camera);
    expect(kept).toEqual(copy);
  }

  const dispose = vi.spyOn(ocean, 'dispose');
  const detached = vi.fn();
  ribbon.addEventListener('dispose', () => detached(Object.keys(ribbon.attributes)));
  release();
  expect(detached).toHaveBeenCalledWith([]);
  expect(dispose).not.toHaveBeenCalled();
  expect(ocean.getAttribute('position')).toBe(p);
  expect(water.mesh.children).not.toContain(glint);
  for (const resource of resources) resource.dispose();
});
