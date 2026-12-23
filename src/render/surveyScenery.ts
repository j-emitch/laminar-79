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
  const vulcan = world === 'vulcan_caldera';
  const borealis = world === 'borealis_fjord';
  const count = dust ? 340 : vulcan ? 260 : borealis ? 220 : 160;
  const random = new SeededRNG(1979);
  const geo = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  const size = new THREE.BufferAttribute(new Float32Array(count), 1);
  geo.setAttribute('position', position);
  geo.setAttribute('aSize', size);
  const tint = dust
    ? 0xffb361
    : vulcan
      ? 0xff6a28
      : borealis
        ? 0x58ffd2
        : binary
          ? 0xbe92ff
          : world === 'free_flight'
            ? 0xc4ffc6
            : 0xb2f5ff;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(tint) },
      uDust: { value: dust ? 1 : vulcan ? 0.55 : 0 },
      uGlowBoost: { value: vulcan ? 1.85 : borealis ? 1.65 : 1.45 },
    },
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
      uniform float uGlowBoost;
      void main(){
        float r = length(gl_PointCoord - .5) * 2.;
        float core = 1. - smoothstep(0.,1.,r);
        gl_FragColor = vec4(uColor * mix(uGlowBoost, .78, uDust), fade * core * core * .42);
      }`,
  });
  const plume = new THREE.Points(geo, material);
  plume.frustumCulled = false;
  const root = new THREE.Group();
  root.add(plume);

  // Pairs of sunlit dashes bound the opening. They remain visible in Pure Flow.
  const marks = new THREE.PlaneGeometry(2.4, 2.4);
  const glow = { value: new THREE.Color() };
  const intensity = { value: 1 };
  const marker = new THREE.Mesh(marks, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { glow, intensity },
    vertexShader: `
      varying vec2 local;
      void main() {
        local = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 local;
      uniform vec3 glow;
      uniform float intensity;
      void main() {
        float r = length(local);
        float pixel = max(fwidth(r), .003);
        float turn = atan(local.y, abs(local.x));
        float dash = abs(fract(turn / .17 + .5) - .5) * .17;
        // A dark edge against sunlit cloud, a bright core against shadow.
        float dist = max(abs(r - 1.) - .009, dash - .047) / pixel;
        float ink = 1. - smoothstep(.65, 1.65, dist);
        float core = 1. - smoothstep(-.2, .75, dist);
        float fade = 1. - smoothstep(.64, .74, abs(turn));
        gl_FragColor = vec4(mix(vec3(.02,.01,.04), glow * 1.8, core), intensity * ink * fade);
      }`,
  }));
  marker.renderOrder = 9;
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
      const preview = survey.binary?.opensAt !== undefined;
      root.visible = (survey.available || preview) && player.pos.y < 1200;
      if (!root.visible) return;
      marker.position.set(target.x, target.y, target.z);
      marker.lookAt(player.pos.x, player.pos.y, player.pos.z);
      marker.scale.setScalar(target.radius);
      // Amber brackets pulse at the predicted opening. Only the live field
      // carries a violet plume, so the timing remains visible with the visor off.
      intensity.value = preview ? 0.76 + 0.2 * Math.cos(t * 4) : 0.93;
      glow.value.setHex(preview ? 0xffb74a
        : f.chart.discoveries.includes(world) ? 0x65ffdf
        : binary ? 0xd4a2ff
        : vulcan ? 0xff7b36
        : borealis ? 0x38f8b0
        : 0xffdb80);
      plume.visible = !preview;
      if (preview) return;
      // Surface glint only. The submerged channel belongs to the underwater scene.
      marker.visible = !water;
      const centerY = water ? sim.terrain.waterHeightAt(target.x, target.z) + 5 : target.y;
      plume.position.set(target.x, centerY, target.z);
      const span = dust ? 310 : vulcan ? 280 : borealis ? 190 : water ? 22 : target.radius * 1.5;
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
        const travel = (age - 0.5) * (dust ? 1.8 : vulcan ? 2.2 : 3);
        const level = (layer + s.size) / winds.length;
        const a = s.theta + (dust ? level * 6 + t * 1.2 : vulcan ? level * 4.5 + t * 1.5 : borealis ? Math.sin(t * 0.8 + level * 4) * 0.8 : 0);
        const r = target.radius * s.radius * (dust ? 0.18 + level * 0.64 : vulcan ? 0.22 + level * 0.56 : 0.58);
        const x = r * Math.cos(a) + wind.x * travel;
        const y = base + level * span + wind.y * travel + (vulcan ? age * 28 : 0);
        const z = r * Math.sin(a) + wind.z * travel;
        position.setXYZ(i, x, water ? Math.max(-4, y) : y, z);
        size.setX(i, (dust ? 45 : vulcan ? 26 : borealis ? 20 : binary ? 18 : 22) * (0.45 + s.size) * Math.sin(age * Math.PI));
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
