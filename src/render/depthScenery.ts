import { RECORDER } from '../sim/recorder';
import { recorderBuoy } from './recorderBuoy';
import * as THREE from 'three';
import { currentAtTide, VENT, waterCurrent } from '../sim/depths';
import { SeededRNG, type Vec3 } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import { depthOptics, markSurfaceCurrent } from './depthOptics';
import { frondVisibility } from './propVisibility';
import { groundProbe } from './terrainShelter';
import { pelagiaReef } from './pelagiaReef';
import { reefFloor } from './reefFloor';
import { COAST } from './coastalPatch';
import { RIVER_PATCH } from './riverWaterPatch';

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

const DEPTH_FROND_CHUNK = 180;

function* buildFrondsSteps(
  terrain: TerrainField,
  optics: Optics,
  rng: SeededRNG,
  seabed: ReturnType<typeof groundProbe>,
  out?: { forest: THREE.InstancedMesh | null }
): Generator<string, THREE.InstancedMesh, void> {
  const biome = terrain.config.biome as string;
  const delta = biome === 'calypso_canyon';
  const ocean = biome === 'saturnia_spires';
  const volcanic = biome === 'obsidian_caldera';
  const polar = biome === 'aurora_fjord';
  const orion = biome === 'orion_ridge';
  const blade = new THREE.ConeGeometry(.16, 1, 4, 10, true).translate(0, .5, 0);
  const forest = new THREE.InstancedMesh(blade, optics.vegetation, 3600);
  if (out) out.forest = forest;
  const flow = new THREE.InstancedBufferAttribute(new Float32Array(forest.count * 4), 4);
  blade.setAttribute('flow', flow);
  const node = new THREE.Object3D();
  const tint = new THREE.Color();
  let count = 0;
  const kLimit = volcanic ? 180 : polar ? 360 : orion ? 280 : 720;
  for (let k = 0; k < kLimit; k++) {
    const passage = ocean && k < 180;
    const polarGrove = polar && k < 120;
    const reef = biome === 'orrery_lab' && k < 200;
    const z = passage ? 85 + rng.next() * 320 : polarGrove ? 290 + rng.next() * 100 : reef ? 705 + rng.next() * 410
      : volcanic ? -460 + rng.signed() * 260
      : orion ? -420 + rng.signed() * 380
      : delta ? rng.signed() * 1150 : 740 + rng.signed() * 710;
    const x = passage || reef ? (k % 2 ? 1 : -1) * (reef ? 13 + rng.next() * 27 : 21 + rng.next() * 18)
      : polarGrove ? rng.signed() * 40
      : volcanic ? 10 + rng.signed() * 240
      : orion ? rng.signed() * 220
      : delta ? terrain.riverCenterX(z) + rng.signed() * 52 : rng.signed() * 1150;
    const bed = terrain.heightAt(x, z);
    const depth = optics.uniforms.surface.value - bed;
    if (depth < 8) {
      if ((k + 1) % DEPTH_FROND_CHUNK === 0 && k + 1 < kLimit) {
        yield `depths:fronds:${Math.floor((k + 1) / DEPTH_FROND_CHUNK)}`;
      }
      continue;
    }
    const height = Math.min(depth - 4, reef ? 17 + 11 * rng.next()
      : passage ? 9 + 14 * rng.next()
      : volcanic ? 4 + 7 * rng.next()
      : polar ? 6 + 9 * rng.next()
      : orion ? 5 + 8 * rng.next()
      : (delta ? 15 : 8) * rng.next() + 2);
    tint.setHex(
      delta ? 0x39bc7b
      : volcanic ? 0x382018
      : polar ? 0x3ea6c8
      : orion ? 0x4b6cb7
      : ocean ? 0x138eab : 0x766de8
    );
    if (k % 6 === 0) {
      tint.setHex(
        delta ? 0xc1b749
        : volcanic ? 0xff7020
        : polar ? 0x62ffd8
        : orion ? 0x9aa4ff
        : 0xf97977
      );
    }
    for (let j = -2; j <= 2; j++) {
      const px = x + j * .29, pz = z + rng.signed();
      const root = terrain.heightAt(px, pz) - 1;
      const limit = optics.uniforms.surface.value - root - 4;
      if (limit < 3) continue;
      // Narrow peaks can fall between the static grid samples. Keep the
      // root embedded in both that floor and the moving coastal detail.
      const floor = seabed?.(px, pz);
      node.position.set(px, floor ? Math.min(root, floor.y - .35) : root, pz);
      node.rotation.set(rng.signed() * .11, rng.next() * 6, j * .08);
      const frondW = (ocean ? 0.65 : volcanic ? 0.55 : 0.58) + rng.next() * 0.28;
      node.scale.set(frondW, Math.min(height, limit) * (.65 + rng.next() * .35), 0.72 + rng.next() * 0.23);
      const mean = currentAtTide(terrain.config.biome, node.position, 0);
      const high = currentAtTide(terrain.config.biome, node.position, 1);
      flow.setXYZW(count, mean.x, mean.z, high.x - mean.x, high.z - mean.z);
      node.updateMatrix();
      forest.setMatrixAt(count, node.matrix);
      forest.setColorAt(count++, tint);
    }
    if ((k + 1) % DEPTH_FROND_CHUNK === 0 && k + 1 < kLimit) {
      yield `depths:fronds:${Math.floor((k + 1) / DEPTH_FROND_CHUNK)}`;
    }
  }
  forest.count = count;
  return forest;
}

function buildSuspension(optics: Optics, rng: SeededRNG) {
  const geometry = new THREE.BufferGeometry();
  const seeds = Float32Array.from({ length: 2600 * 3 }, () => rng.next());
  geometry.setAttribute('position', new THREE.BufferAttribute(seeds, 3));
  const particleScale = { value: 1 };
  const material = new THREE.ShaderMaterial({
    uniforms: { ...optics.uniforms, particleScale }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float surface, t, ocean, volcanic, polar, particleScale;
      uniform vec2 vent;
      uniform vec3 drift;
      varying float fade, warm, iceSpark, hazeMote, twinkle;
      void main() {
        vec3 span = vec3(96.,34.,96.);
        vec3 pos = position*span + drift;
        pos.y += t*(mix(.3, 1.42, volcanic)+position.x*(.35 + volcanic*.48));
        pos = mod(pos-cameraPosition,span) - .5*span + cameraPosition;
        warm = step(mix(.76, .42, volcanic),position.z)*ocean;
        hazeMote = volcanic * step(0.18, position.z) * (1.0 - step(0.42, position.z));
        iceSpark = polar * step(.36, position.x);
        twinkle = 1.0;
        if (warm > .5) {
          float h = fract(position.x + t*(.27+.16*position.y + volcanic*.20));
          float a = position.z*286. + 2.8*h;
          float wobble = volcanic * sin(h * 18.0 + position.z * 43.0) * 1.45;
          float r = (1. + (8. + volcanic*20.)*position.y) * (.42+h) + wobble;
          pos = vec3(vent.x+cos(a)*r,surface-29.+h*29.,vent.y+sin(a)*r);
        } else if (hazeMote > .5) {
          float h = fract(position.y + t * (0.09 + 0.08 * position.x));
          float a = position.z * 190.0 + h * 1.6;
          float r = 4.0 + 38.0 * position.x;
          pos = vec3(vent.x + cos(a) * r, surface - 28.0 + h * 26.0, vent.y + sin(a) * r);
        } else if (iceSpark > .5) {
          pos.x += sin(t * 0.45 + position.z * 31.0) * 0.65;
          twinkle = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(t * (2.6 + position.y * 4.5) + position.z * 91.0), 5.0);
        }
        float d = length(cameraPosition-pos);
        fade = smoothstep(1.4,5.,d)*(1.-smoothstep(25.+40.*warm+30.*hazeMote,48.+80.*warm+58.*hazeMote,d));
        fade *= smoothstep(0.,1.5,surface-pos.y);
        float pSize = (44.+150.*warm+46.*iceSpark*twinkle+320.*hazeMote)/max(d,1.);
        float diameter = mix(1., .54+.62*position.x, warm);
        gl_PointSize = max(1., min(pSize, mix(14., 42., hazeMote)) * diameter * particleScale);
        gl_Position = projectionMatrix * viewMatrix * vec4(pos,1.);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float volcanic;
      varying float fade, warm, iceSpark, hazeMote, twinkle;
      void main(){
        vec2 uv = gl_PointCoord - .5;
        float r = length(uv) * 2.;
        // Crisp 4-point glacial crystal glint for aurora_fjord ice sparks
        float starCross = iceSpark * max(0.0, 1.0 - abs(uv.x) * 9.0) * max(0.0, 1.0 - abs(uv.y) * 2.2)
                        + iceSpark * max(0.0, 1.0 - abs(uv.y) * 9.0) * max(0.0, 1.0 - abs(uv.x) * 2.2);
        vec3 cool = mix(vec3(.28,.85,.93), mix(vec3(.62,.96,1.0), vec3(.32,1.0,.82), 0.35), iceSpark);
        cool = mix(cool, vec3(.95,.46,.16), volcanic * .65);
        vec3 hot = mix(vec3(1.7,1.04,.36), vec3(1.85,.66,.14), volcanic);
        vec3 c = mix(cool, hot, warm);
        c = mix(c, vec3(1.15, 0.42, 0.08), hazeMote * 0.92);
        float shape = (1. - smoothstep(.10, 1., r)) + clamp(starCross * 0.55, 0.0, 0.85);
        if (warm > .5) {
          // Transparent interior, silvered upper arc and a soft glint.
          float ring = smoothstep(.38, .72, r) * (1. - smoothstep(.74, 1., r));
          float spec = 1. - smoothstep(.02, .21, length(uv + vec2(.15, .22)));
          shape = .17*shape + (.47 - .47*uv.y)*ring + .53*spec;
          c += vec3(.22,.58,.45)*spec;
        }
        float alpha = fade * clamp(shape, 0.0, 1.0) * mix(.48 + .20*warm, .16, hazeMote) * mix(1.0, 0.55 + 0.85 * twinkle, iceSpark);
        gl_FragColor = vec4(c, alpha);
      }
    `,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  // Point sprites use physical pixels. Keep the plume in scale in the
  // low-resolution mirror and when the quality governor changes density.
  const viewport = new THREE.Vector4();
  points.onBeforeRender = renderer => {
    particleScale.value = THREE.MathUtils.clamp(renderer.getCurrentViewport(viewport).w / 720, .25, 1.5);
  };
  return points;
}

/** Owned by one encounter. Borrow terrain and water geometry, and restore the surface on exit. */
export function* buildDepthScenerySteps(
  terrain: TerrainField, bed: THREE.Mesh, water: THREE.Mesh, sun: THREE.Vector3
): Generator<string, {
  root: THREE.Group;
  includeRim(mesh: THREE.Mesh, surface: boolean): void;
  selectView(camera: THREE.Camera): THREE.Sphere | undefined;
  update(pos: Vec3, time: number, depth: number, search?: boolean): void;
  dispose(): void;
}, void> {
  const root = new THREE.Group();
  root.name = 'Submerged scenery';
  root.visible = false;
  const optics = depthOptics(terrain, sun);
  const rng = new SeededRNG(terrain.config.seed);
  const outdoors = [water, bed];
  const borrowed = new Set(outdoors.map(mesh => mesh.geometry));
  const frondRef: { forest: THREE.InstancedMesh | null } = { forest: null };
  let live: THREE.ShaderMaterial | undefined;
  let forest: THREE.InstancedMesh | null = null;
  let particles: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  let colonies: ReturnType<typeof pelagiaReef> | undefined;
  let buoy: ReturnType<typeof recorderBuoy> | undefined;
  let clearGlints: (() => void) | undefined;
  let completed = false;
  let disposed = false;

  const releaseAll = () => {
    if (disposed) return;
    disposed = true;
    if (root.visible) for (const mesh of outdoors) mesh.visible = true;
    colonies?.dispose();
    buoy?.dispose();
    live?.dispose();
    clearGlints?.();
    root.removeFromParent();
    root.traverse(obj => {
      if (obj instanceof THREE.Mesh && !(obj instanceof THREE.InstancedMesh) && !borrowed.has(obj.geometry)) {
        obj.geometry.dispose();
      }
    });
    const activeForest = forest ?? frondRef.forest;
    if (activeForest) {
      activeForest.geometry.dispose();
      activeForest.dispose();
    }
    if (particles) {
      particles.geometry.dispose();
      particles.material.dispose();
    }
    optics.floor.dispose();
    optics.ceiling.dispose();
    optics.vegetation.dispose();
    optics.ribbons.dispose();
    root.clear();
  };

  try {
    const ceiling = new THREE.Mesh(new THREE.SphereGeometry(165, 32, 20), optics.ceiling);
    const eye = new THREE.Vector3();
    const radius = ceiling.geometry.parameters.radius;
    const shell = new THREE.Sphere(ceiling.position, radius + 1);
    // Write depth at the waterline too. Otherwise airborne spray inside the
    // distant sphere draws over Snell's window and hides the submerged vent.
    live = water.material instanceof THREE.ShaderMaterial && water.geometry.hasAttribute('aSwell')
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
    root.add(ceiling, underside);
    const channel = water.getObjectByName(RIVER_PATCH);
    if (live && channel instanceof THREE.Mesh) {
      const detail = new THREE.Mesh(channel.geometry, live);
      detail.name = RIVER_PATCH;
      detail.frustumCulled = false;
      borrowed.add(channel.geometry);
      root.add(detail);
    }
    yield 'depths:init';

    const seabed = terrain.config.biome === 'orrery_lab' ? undefined : groundProbe(bed.geometry);
    forest = yield* buildFrondsSteps(terrain, optics, rng, seabed, frondRef);
    root.add(forest);
    const selectFronds = frondVisibility(forest);
    yield 'depths:fronds';

    particles = buildSuspension(optics, rng);
    root.add(particles);
    yield 'depths:suspension';

    const reef = terrain.config.biome === 'orrery_lab' ? reefFloor(terrain) : null;
    const soil = bed.material instanceof THREE.ShaderMaterial ? bed.material.uniforms : undefined;
    if (soil?.uSoilColor && soil.uSoilNormal && soil.uSoilParams && soil.uSoilBalance && soil.uSoilResponse) {
      optics.floor.defines.BED_SCAN = 1;
      for (const key of ['uSoilColor', 'uSoilNormal', 'uSoilParams', 'uSoilBalance', 'uSoilResponse']) {
        optics.floor.uniforms[key] = soil[key];
      }
    }
    const floor = new THREE.Mesh(reef?.grid ?? bed.geometry, optics.floor);
    floor.name = 'Seabed';
    // The rolling grid always encloses the camera.
    floor.frustumCulled = !reef;
    root.add(floor);
    if (reef) yield 'depths:reef';

    const pelagia = terrain.config.biome === 'saturnia_spires';
    if (pelagia) {
      colonies = pelagiaReef(root, terrain, seabed, optics);
      buildPassage(root, optics);
      yield 'depths:passage';
    }
    buoy = pelagia ? recorderBuoy(root, optics.uniforms.surface.value) : undefined;
    clearGlints = pelagia ? markSurfaceCurrent(water) : undefined;
    const drift = new THREE.Vector3();
    // Expedition rims are built after the arrival view. Borrow the exact
    // extended grids and switch both sides of the seam in a single update.
    const shore = bed.getObjectByName(COAST);
    if (shore instanceof THREE.Mesh) {
      const section = new THREE.Mesh(shore.geometry, optics.floor);
      section.name = COAST;
      section.frustumCulled = false;
      borrowed.add(shore.geometry);
      root.add(section);
    }
    let lastTime = 0;
    completed = true;
    return {
      root,
      selectView(camera: THREE.Camera) {
        // The opaque horizon writes depth, so points beyond it cannot be
        // seen from inside. Leave a margin for the sphere's flat facets,
        // and allow distant chase cameras to look back into the scene.
        eye.setFromMatrixPosition(camera.matrixWorld);
        const limit = eye.distanceToSquared(shell.center) < (.95 * radius) ** 2 ? shell : undefined;
        selectFronds?.(camera, limit);
        colonies?.select(camera);
        return limit;
      },
      includeRim(mesh: THREE.Mesh, surface: boolean) {
        outdoors.push(mesh);
        borrowed.add(mesh.geometry);
        mesh.visible = !root.visible;
        if (surface) {
          if (!live) return;
          const view = new THREE.Mesh(mesh.geometry, live);
          view.name = 'Outer waterline';
          root.add(view);
          return;
        }
        const view = new THREE.Mesh(mesh.geometry, optics.floor);
        view.name = 'Outer seabed';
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
        colonies?.update(pos);
        buoy?.update(time, Math.hypot(pos.x - RECORDER.x, pos.z - RECORDER.z), search);
        ceiling.position.copy(pos);
        // Use the pressure datum under the interpolated eye for Snell's window.
        optics.uniforms.surface.value = pos.y + depth;
        if (!live) underside.position.set(pos.x, optics.uniforms.surface.value, pos.z);
        const v = waterCurrent(terrain.config.biome, pos, time);
        optics.uniforms.drift.value.addScaledVector(drift.copy(v), Math.min(.1, Math.max(0, time - lastTime)));
        optics.uniforms.t.value = lastTime = time;
      },
      dispose: releaseAll,
    };
  } finally {
    if (!completed) releaseAll();
  }
}

/** Owned by one encounter. Borrow terrain and water geometry, and restore the surface on exit. */
export function buildDepthScenery(
  terrain: TerrainField, bed: THREE.Mesh, water: THREE.Mesh, sun: THREE.Vector3
) {
  const gen = buildDepthScenerySteps(terrain, bed, water, sun);
  while (true) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}
