import { RECORDER } from '../sim/recorder';
import { recorderBuoy } from './recorderBuoy';
import * as THREE from 'three';
import { currentAtTide, VENT, waterCurrent } from '../sim/depths';
import { SeededRNG, type Vec3 } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import { depthOptics, markSurfaceCurrent } from './depthOptics';
import { reefFloor } from './reefFloor';
import { COAST } from './coastalPatch';

type Optics = ReturnType<typeof depthOptics>;

function buildPassage(root: THREE.Group, optics: Optics) {
  const y = optics.uniforms.surface.value;
  // Open, permeable ribbons of bioluminescence mark the channel, folding skyward in the plume.
  const strand = (points: THREE.Vector3[], width: number) => {
    const path = new THREE.CatmullRomCurve3(points);
    const geo = new THREE.TubeGeometry(path, 64, width, 6);
    root.add(new THREE.Mesh(geo, optics.ribbons));
  };
  for (const side of [-1, 1]) {
    for (let lane = 0; lane < 3; lane++) {
      const points = Array.from({ length: 26 }, (_, i) => {
        const z = 399 - i * 12;
        const phase = i * 0.63 + lane * 2.09;
        const rise = Math.max(0, (i - 21) / 4);
        return new THREE.Vector3(
          side * (14 + 2.2 * Math.cos(phase) - 6 * rise),
          y - 15 + 3 * Math.sin(phase) + 11 * rise * rise, z
        );
      });
      strand(points, lane === 0 ? 0.21 : 0.095);
    }
  }
  for (let z = 175; z <= 350; z += 35) {
    const points = Array.from({ length: 25 }, (_, i) => {
      const a = (i / 24 - .5) * 4.15;
      return new THREE.Vector3(17 * Math.sin(a), y - 16 + 12 * Math.cos(a), z + 3 * Math.sin(2 * a));
    });
    strand(points, .18);
  }
}

function buildFronds(terrain: TerrainField, optics: Optics, rng: SeededRNG) {
  const biome = terrain.config.biome;
  const delta = biome === 'calypso_canyon';
  const ocean = biome === 'saturnia_spires';
  const blade = new THREE.ConeGeometry(.42, 1, 5, 5, true).translate(0, .5, 0);
  const forest = new THREE.InstancedMesh(blade, optics.vegetation, 3600);
  const flow = new THREE.InstancedBufferAttribute(new Float32Array(forest.count * 4), 4);
  blade.setAttribute('flow', flow);
  const node = new THREE.Object3D();
  const tint = new THREE.Color();
  let count = 0;
  for (let k = 0; k < 720; k++) {
    const passage = ocean && k < 180;
    const reef = biome === 'orrery_lab' && k < 200;
    const z = passage ? 85 + rng.next() * 320 : reef ? 705 + rng.next() * 410
      : delta ? rng.signed() * 1150 : 740 + rng.signed() * 710;
    const x = passage || reef ? (k % 2 ? 1 : -1) * (reef ? 13 + rng.next() * 27 : 21 + rng.next() * 18)
      : delta ? terrain.riverCenterX(z) + rng.signed() * 52 : rng.signed() * 1150;
    const bed = terrain.heightAt(x, z);
    const depth = optics.uniforms.surface.value - bed;
    if (depth < 8) continue;
    const height = Math.min(depth - 4, reef ? 17 + 11 * rng.next()
      : passage ? 9 + 14 * rng.next() : (delta ? 15 : 8) * rng.next() + 2);
    tint.setHex(delta ? 0x39bc7b : ocean ? 0x138eab : 0x766de8);
    if (k % 6 === 0) tint.setHex(delta ? 0xc1b749 : 0xf97977);
    for (let j = -2; j <= 2; j++) {
      const px = x + j * .29, pz = z + rng.signed();
      const root = terrain.heightAt(px, pz) - 1;
      const limit = optics.uniforms.surface.value - root - 4;
      if (limit < 3) continue;
      node.position.set(px, root, pz);
      node.rotation.set(rng.signed() * .11, rng.next() * 6, j * .08);
      node.scale.set(ocean ? 1.8 : 2.5, Math.min(height, limit) * (.65 + rng.next() * .35), 1);
      const mean = currentAtTide(biome, node.position, 0);
      const high = currentAtTide(biome, node.position, 1);
      flow.setXYZW(count, mean.x, mean.z, high.x - mean.x, high.z - mean.z);
      node.updateMatrix();
      forest.setMatrixAt(count, node.matrix);
      forest.setColorAt(count++, tint);
    }
  }
  forest.count = count;
  return forest;
}

function buildSuspension(optics: Optics, rng: SeededRNG) {
  const geometry = new THREE.BufferGeometry();
  const seeds = Float32Array.from({ length: 2200 * 3 }, () => rng.next());
  geometry.setAttribute('position', new THREE.BufferAttribute(seeds, 3));
  const material = new THREE.ShaderMaterial({
    uniforms: optics.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float surface, t, ocean;
      uniform vec2 vent;
      uniform vec3 drift;
      varying float fade, warm;
      void main() {
        vec3 span = vec3(96.,34.,96.);
        vec3 pos = position*span + drift;
        pos.y += t*(.3+position.x*.35);
        pos = mod(pos-cameraPosition,span) - .5*span + cameraPosition;
        warm = step(.76,position.z)*ocean;
        if (warm > .5) {
          float h = fract(position.x + t*(.27+.16*position.y));
          float a = position.z*286. + 2.8*h;
          float r = (1. + 8.*position.y) * (.42+h);
          pos = vec3(vent.x+cos(a)*r,surface-29.+h*29.,vent.y+sin(a)*r);
        }
        float d = length(cameraPosition-pos);
        fade = smoothstep(1.4,5.,d)*(1.-smoothstep(25.+40.*warm,48.+80.*warm,d));
        fade *= smoothstep(0.,1.5,surface-pos.y);
        gl_PointSize = clamp((44.+145.*warm)/max(d,1.),1.,13.);
        gl_Position = projectionMatrix * viewMatrix * vec4(pos,1.);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float fade, warm;
      void main(){
        float r = length(gl_PointCoord-.5)*2.;
        vec3 c = mix(vec3(.28,.85,.93),vec3(2.7,1.45,.28),warm);
        gl_FragColor = vec4(c,fade*(1.-smoothstep(.12,1.,r))*(.48+.5*warm));
      }
    `,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return points;
}

/** Owned by one encounter. Borrow terrain and water geometry, and restore the surface on exit. */
export function buildDepthScenery(
  terrain: TerrainField, bed: THREE.Mesh, water: THREE.Mesh, sun: THREE.Vector3
) {
  const root = new THREE.Group();
  root.name = 'Submerged scenery';
  root.visible = false;
  const optics = depthOptics(terrain, sun);
  const rng = new SeededRNG(terrain.config.seed);
  const ceiling = new THREE.Mesh(new THREE.SphereGeometry(165, 32, 20), optics.ceiling);
  // Write depth at the waterline too. Otherwise airborne spray inside the
  // distant sphere draws over Snell's window and hides the submerged vent.
  const live = water.material instanceof THREE.ShaderMaterial && water.geometry.hasAttribute('aSwell')
    ? new THREE.ShaderMaterial({
        uniforms: { ...water.material.uniforms, ...optics.uniforms },
        vertexShader: water.material.vertexShader, side: THREE.BackSide,
        fragmentShader: '#define LIVE_SWELL\n#define wp vWorldPos\n' + optics.ceiling.fragmentShader,
      }) : undefined;
  const underside = live
    ? new THREE.Mesh(water.geometry, live)
    : new THREE.Mesh(new THREE.PlaneGeometry(330, 330), optics.ceiling);
  underside.name = 'Waterline';
  if (!live) underside.rotation.x = -Math.PI / 2;
  const forest = buildFronds(terrain, optics, rng);
  const particles = buildSuspension(optics, rng);
  const reef = terrain.config.biome === 'orrery_lab' ? reefFloor(terrain) : null;
  const floor = new THREE.Mesh(reef?.grid ?? bed.geometry, optics.floor);
  floor.name = 'Seabed';
  // The rolling grid always encloses the camera.
  floor.frustumCulled = !reef;
  root.add(floor, ceiling, underside, forest, particles);
  const pelagia = terrain.config.biome === 'saturnia_spires';
  if (pelagia) buildPassage(root, optics);
  const buoy = pelagia ? recorderBuoy(root, optics.uniforms.surface.value) : undefined;
  const clearGlints = pelagia ? markSurfaceCurrent(water) : undefined;
  const drift = new THREE.Vector3();
  // Expedition rims are built after the arrival view. Borrow the exact
  // extended grids and switch both sides of the seam in a single update.
  const outdoors = [water, bed];
  const borrowed = new Set(outdoors.map(mesh => mesh.geometry));
  const shore = bed.getObjectByName(COAST);
  if (shore instanceof THREE.Mesh) {
    const section = new THREE.Mesh(shore.geometry, optics.floor);
    section.name = COAST;
    section.frustumCulled = false;
    borrowed.add(shore.geometry);
    root.add(section);
  }
  let lastTime = 0;
  return {
    root,
    includeRim(mesh: THREE.Mesh, surface: boolean) {
      if (!live) return;
      outdoors.push(mesh);
      borrowed.add(mesh.geometry);
      mesh.visible = !root.visible;
      const view = new THREE.Mesh(mesh.geometry, surface ? live : optics.floor);
      view.name = surface ? 'Outer waterline' : 'Outer seabed';
      root.add(view);
    },
    update(pos: Vec3, time: number, depth: number, search = false) {
      const active = depth > 0;
      if (root.visible !== active) {
        root.visible = active;
        for (const mesh of outdoors) mesh.visible = !active;
      }
      if (reef && (active || pos.y < optics.uniforms.surface.value + 16)) reef.update(pos, active);
      if (!active) return;
      buoy?.update(time, Math.hypot(pos.x - RECORDER.x, pos.z - RECORDER.z), search);
      ceiling.position.copy(pos);
      // Use the pressure datum under the interpolated eye for Snell's window.
      optics.uniforms.surface.value = pos.y + depth;
      if (!live) underside.position.set(pos.x, optics.uniforms.surface.value, pos.z);
      const v = waterCurrent(terrain.config.biome, pos, time);
      optics.uniforms.drift.value.addScaledVector(drift.copy(v), Math.min(.1, Math.max(0, time - lastTime)));
      optics.uniforms.t.value = lastTime = time;
    },
    dispose() {
      if (root.visible) for (const mesh of outdoors) mesh.visible = true;
      buoy?.dispose();
      live?.dispose();
      clearGlints?.();
      root.removeFromParent();
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh && !borrowed.has(obj.geometry)) obj.geometry.dispose();
      });
      forest.dispose();
      particles.geometry.dispose();
      particles.material.dispose();
      optics.floor.dispose();
      optics.ceiling.dispose();
      optics.vegetation.dispose();
      optics.ribbons.dispose();
      root.clear();
    },
  };
}
