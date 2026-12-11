import * as THREE from 'three';
import type { FluidSimEngine } from '../sim/engine';
import { flightOf } from '../sim/flightMastery';
import { SeededRNG, vec3 } from '../sim/math';

/** Wind travellers are sampled at the actual survey volume, ahead of the pilot.
 * Keep moving emitters local so dust, foam and spray cannot trail a moving fix. */
export function surveyScenery(sim: FluidSimEngine) {
  const survey = sim.survey!;
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  const world = f.world;
  const dust = world === 'grand_harmonic';
  const water = world === 'twin_mirrors';
  const binary = world === 'roche_slingshot';
  const count = dust ? 340 : 160;
  const random = new SeededRNG(1979);
  const geo = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  const size = new THREE.BufferAttribute(new Float32Array(count), 1);
  geo.setAttribute('position', position);
  geo.setAttribute('aSize', size);
  const tint = dust ? 0xffb361 : binary ? 0xbe92ff : world === 'free_flight' ? 0xc4ffc6 : 0xb2f5ff;
  const material = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(tint) }, uDust: { value: dust ? 1 : 0 } },
    transparent: true, depthWrite: false,
    vertexShader: `
      attribute float aSize;
      varying float fade;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position,1.);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aSize * 490. / max(1.,-mv.z),1.,120.);
        fade = smoothstep(12.,82.,-mv.z) * (1. - smoothstep(1200.,2600.,-mv.z));
      }`,
    fragmentShader: `
      varying float fade;
      uniform vec3 uColor;
      uniform float uDust;
      void main(){
        float r = length(gl_PointCoord - .5) * 2.;
        float core = 1. - smoothstep(0.,1.,r);
        gl_FragColor = vec4(uColor * mix(1.45, .78, uDust), fade * core * core * .42);
      }`,
  });
  const plume = new THREE.Points(geo, material);
  plume.frustumCulled = false;
  const root = new THREE.Group();
  root.add(plume);

  // Pairs of sunlit dashes bound the opening. They remain visible in Pure Flow.
  const marks = new THREE.BufferGeometry();
  const points: THREE.Vector3[] = [];
  for (const side of [-1, 1]) {
    for (let i = -4; i <= 4; i++) {
      for (const a of [i * 0.14, i * 0.14 + 0.08]) {
        points.push(new THREE.Vector3(side * Math.cos(a), Math.sin(a), 0));
      }
    }
  }
  marks.setFromPoints(points);
  const marker = new THREE.LineSegments(marks, new THREE.LineBasicMaterial({
    color: 0xffdb80, transparent: true, depthWrite: false, opacity: 0.85,
  }));
  root.add(marker);
  const seeds = Array.from({ length: count }, () => ({
    phase: random.next(), theta: random.next() * 2 * Math.PI,
    radius: Math.sqrt(random.next()), size: random.next(),
  }));
  const winds = Array.from({ length: 6 }, () => vec3());
  let lastTime = -1;
  let lastIndex = -1;
  return {
    root,
    update() {
      const t = sim.simTime;
      const target = survey.target;
      root.visible = survey.available && player.pos.y < 1200;
      if (!root.visible) return;
      marker.position.set(target.x, target.y, target.z);
      marker.scale.setScalar(target.radius);
      marker.material.color.setHex(f.chart.discoveries.includes(world) ? 0x65ffdf : 0xffdb80);
      // Surface glint only. The submerged channel belongs to the underwater scene.
      marker.visible = !water;
      const centerY = water ? sim.terrain.waterHeightAt(target.x, target.z) + 5 : target.y;
      plume.position.set(target.x, centerY, target.z);
      const span = dust ? 310 : water ? 22 : target.radius * 1.5;
      const base = water ? 0 : -span / 2;
      if (t - lastTime > 0.1 || lastIndex !== survey.index) {
        for (let j = 0; j < winds.length; j++) {
          const pos = vec3(target.x, centerY + base + span * (j + 0.5) / winds.length, target.z);
          winds[j] = sim.flowField.sample(pos, t, player.id, sim.terrain, sim.gravity, sim.climate).velocity;
        }
        lastTime = t;
        lastIndex = survey.index;
      }
      for (let i = 0; i < count; i++) {
        const s = seeds[i];
        const layer = i % winds.length;
        const wind = winds[layer];
        const age = (s.phase + t / 4) % 1;
        const travel = (age - 0.5) * (dust ? 1.8 : 3);
        const level = (layer + s.size) / winds.length;
        const a = s.theta + (dust ? level * 6 + t * 1.2 : 0);
        const r = target.radius * s.radius * (dust ? 0.18 + level * 0.64 : 0.58);
        const x = r * Math.cos(a) + wind.x * travel;
        const y = base + level * span + wind.y * travel;
        const z = r * Math.sin(a) + wind.z * travel;
        position.setXYZ(i, x, water ? Math.max(-4, y) : y, z);
        size.setX(i, (dust ? 45 : binary ? 8 : 22) * (0.45 + s.size) * Math.sin(age * Math.PI));
      }
      position.needsUpdate = size.needsUpdate = true;
    },
    dispose() {
      geo.dispose();
      material.dispose();
      marks.dispose();
      marker.material.dispose();
    },
  };
}
