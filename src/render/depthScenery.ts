import * as THREE from 'three';
import { currentAtTide, VENT, waterCurrent } from '../sim/depths';
import { SeededRNG, type Vec3 } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import { depthOptics, markSurfaceCurrent } from './depthOptics';
import { reefFloor } from './reefFloor';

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
  const biome = terrain.config.biome as string;
  const delta = biome === 'calypso_canyon';
  const ocean = biome === 'saturnia_spires';
  const volcanic = biome === 'obsidian_caldera';
  const polar = biome === 'aurora_fjord';
  const blade = new THREE.ConeGeometry(.42, 1, 5, 5, true).translate(0, .5, 0);
  const forest = new THREE.InstancedMesh(blade, optics.vegetation, 3600);
  const flow = new THREE.InstancedBufferAttribute(new Float32Array(forest.count * 4), 4);
  blade.setAttribute('flow', flow);
  const node = new THREE.Object3D();
  const tint = new THREE.Color();
  let count = 0;
  const kLimit = volcanic ? 180 : polar ? 260 : 720;
  for (let k = 0; k < kLimit; k++) {
    const passage = ocean && k < 180;
    const reef = biome === 'orrery_lab' && k < 200;
    const z = passage ? 85 + rng.next() * 320 : reef ? 705 + rng.next() * 410
      : volcanic ? -460 + rng.signed() * 260
      : delta ? rng.signed() * 1150 : 740 + rng.signed() * 710;
    const x = passage || reef ? (k % 2 ? 1 : -1) * (reef ? 13 + rng.next() * 27 : 21 + rng.next() * 18)
      : volcanic ? 10 + rng.signed() * 240
      : delta ? terrain.riverCenterX(z) + rng.signed() * 52 : rng.signed() * 1150;
    const bed = terrain.heightAt(x, z);
    const depth = optics.uniforms.surface.value - bed;
    if (depth < 8) continue;
    const height = Math.min(depth - 4, reef ? 17 + 11 * rng.next()
      : passage ? 9 + 14 * rng.next()
      : volcanic ? 4 + 7 * rng.next()
      : polar ? 6 + 9 * rng.next()
      : (delta ? 15 : 8) * rng.next() + 2);
    tint.setHex(
      delta ? 0x39bc7b
      : volcanic ? 0x382018
      : polar ? 0x3ea6c8
      : ocean ? 0x138eab : 0x766de8
    );
    if (k % 6 === 0) {
      tint.setHex(
        delta ? 0xc1b749
        : volcanic ? 0xff7020
        : polar ? 0x62ffd8
        : 0xf97977
      );
    }
    for (let j = -2; j <= 2; j++) {
      const px = x + j * .29, pz = z + rng.signed();
      const root = terrain.heightAt(px, pz) - 1;
      const limit = optics.uniforms.surface.value - root - 4;
      if (limit < 3) continue;
      node.position.set(px, root, pz);
      node.rotation.set(rng.signed() * .11, rng.next() * 6, j * .08);
      node.scale.set(ocean ? 1.8 : volcanic ? 1.4 : 2.5, Math.min(height, limit) * (.65 + rng.next() * .35), 1);
      const mean = currentAtTide(terrain.config.biome, node.position, 0);
      const high = currentAtTide(terrain.config.biome, node.position, 1);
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
      uniform float surface, t, ocean, volcanic, polar;
      uniform vec2 vent;
      uniform vec3 drift;
      varying float fade, warm, iceSpark;
      void main() {
        vec3 span = vec3(96.,34.,96.);
        vec3 pos = position*span + drift;
        pos.y += t*(mix(.3, 1.35, volcanic)+position.x*(.35 + volcanic*.45));
        pos = mod(pos-cameraPosition,span) - .5*span + cameraPosition;
        warm = step(mix(.76, .38, volcanic),position.z)*ocean;
        iceSpark = polar * step(.42, position.x);
        if (warm > .5) {
          float h = fract(position.x + t*(.27+.16*position.y + volcanic*.18));
          float a = position.z*286. + 2.8*h;
          float r = (1. + (8. + volcanic*18.)*position.y) * (.42+h);
          pos = vec3(vent.x+cos(a)*r,surface-29.+h*29.,vent.y+sin(a)*r);
        }
        float d = length(cameraPosition-pos);
        fade = smoothstep(1.4,5.,d)*(1.-smoothstep(25.+40.*warm,48.+80.*warm,d));
        fade *= smoothstep(0.,1.5,surface-pos.y);
        gl_PointSize = clamp((44.+145.*warm+40.*iceSpark)/max(d,1.),1.,13.);
        gl_Position = projectionMatrix * viewMatrix * vec4(pos,1.);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float volcanic, polar;
      varying float fade, warm, iceSpark;
      void main(){
        float r = length(gl_PointCoord-.5)*2.;
        vec3 cool = mix(vec3(.28,.85,.93), vec3(.58,.96,1.0), iceSpark);
        cool = mix(cool, vec3(.95,.46,.16), volcanic * .65);
        vec3 hot = mix(vec3(2.7,1.45,.28), vec3(3.1,1.05,.22), volcanic);
        vec3 c = mix(cool, hot, warm);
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
  const underside = new THREE.Mesh(new THREE.PlaneGeometry(330, 330), optics.ceiling);
  underside.rotation.x = -Math.PI / 2;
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
  const clearGlints = pelagia ? markSurfaceCurrent(water) : undefined;
  const drift = new THREE.Vector3();
  let lastTime = 0;
  return {
    root,
    update(pos: Vec3, time: number, depth: number) {
      const active = depth > 0;
      if (root.visible !== active) {
        root.visible = active;
        water.visible = bed.visible = !active;
      }
      if (reef && (active || pos.y < optics.uniforms.surface.value + 16)) reef.update(pos, active);
      if (!active) return;
      ceiling.position.copy(pos);
      underside.position.set(pos.x, optics.uniforms.surface.value, pos.z);
      const v = waterCurrent(terrain.config.biome, pos, time);
      optics.uniforms.drift.value.addScaledVector(drift.copy(v), Math.min(.1, Math.max(0, time - lastTime)));
      optics.uniforms.t.value = lastTime = time;
    },
    dispose() {
      if (root.visible) water.visible = bed.visible = true;
      clearGlints?.();
      root.removeFromParent();
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh && obj.geometry !== bed.geometry) obj.geometry.dispose();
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
