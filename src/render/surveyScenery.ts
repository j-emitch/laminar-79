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
  const count = dust ? 340 : vulcan ? 300 : borealis ? 260 : 160;
  const random = new SeededRNG(1979);
  const geo = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
  const size = new THREE.BufferAttribute(new Float32Array(count), 1);
  const kind = new THREE.BufferAttribute(new Float32Array(count), 1);
  const phaseAttr = new THREE.BufferAttribute(new Float32Array(count), 1);
  geo.setAttribute('position', position);
  geo.setAttribute('aSize', size);
  geo.setAttribute('aKind', kind);
  geo.setAttribute('aPhase', phaseAttr);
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
      uDust: { value: dust ? 1 : 0 },
      uVulcan: { value: vulcan ? 1 : 0 },
      uBorealis: { value: borealis ? 1 : 0 },
      uTime: { value: 0 },
      uGlowBoost: { value: vulcan ? 2.05 : borealis ? 1.85 : 1.45 },
    },
    transparent: true, depthWrite: false,
    vertexShader: `
      attribute float aSize;
      attribute float aKind;
      attribute float aPhase;
      varying float fade;
      varying float vKind;
      varying float vPhase;
      void main(){
        vKind = aKind;
        vPhase = aPhase;
        vec4 mv = modelViewMatrix * vec4(position,1.);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aSize * 510. / max(1.,-mv.z),1.,136.);
        fade = smoothstep(10.,72.,-mv.z) * (1. - smoothstep(1400.,3100.,-mv.z));
      }`,
    fragmentShader: `
      varying float fade;
      varying float vKind;
      varying float vPhase;
      uniform vec3 uColor;
      uniform float uDust;
      uniform float uVulcan;
      uniform float uBorealis;
      uniform float uTime;
      uniform float uGlowBoost;
      void main(){
        vec2 uv = gl_PointCoord - .5;
        float r = length(uv) * 2.;
        float core = 1. - smoothstep(0.,1.,r);
        vec3 col = uColor * mix(uGlowBoost, .78, uDust);
        float alpha = fade * core * core * .44;
        if (uVulcan > 0.5) {
          // Separate billowing soot-ash wisps (vKind < 0.55) from hot rising embers (vKind >= 0.55)
          if (vKind < 0.55) {
            vec3 soot = mix(vec3(0.09, 0.075, 0.08), vec3(0.32, 0.16, 0.10), smoothstep(0.0, 0.55, vKind));
            col = soot;
            alpha = fade * pow(core, 1.8) * 0.42;
          } else {
            float sparkPulse = 0.65 + 0.35 * sin(uTime * 11.0 + vPhase * 42.0);
            col = mix(vec3(1.6, 0.38, 0.06), vec3(2.2, 1.15, 0.28), core) * sparkPulse;
            alpha = fade * smoothstep(0.0, 0.72, core) * 0.88;
          }
        } else if (uBorealis > 0.5) {
          // Crisp 4-point diamond aurora crystal glints readable cleanly against pale glacial sky in Pure Flow
          float rot = vPhase * 6.283 + uTime * 0.45;
          float cs = cos(rot);
          float sn = sin(rot);
          vec2 ruv = vec2(uv.x * cs - uv.y * sn, uv.x * sn + uv.y * cs);
          float diamond = max(0.0, 1.0 - (abs(ruv.x) + abs(ruv.y)) * 3.1);
          float spike = max(0.0, 1.0 - abs(ruv.x) * 10.5) * max(0.0, 1.0 - abs(ruv.y) * 2.1)
                      + max(0.0, 1.0 - abs(ruv.y) * 10.5) * max(0.0, 1.0 - abs(ruv.x) * 2.1);
          float twinkle = 0.55 + 0.45 * sin(uTime * 3.8 + vPhase * 37.0);
          vec3 aurShift = mix(vec3(0.18, 1.0, 0.78), vec3(0.56, 0.42, 1.0), 0.5 + 0.5 * sin(vPhase * 12.0 + uTime * 0.8));
          col = mix(aurShift, vec3(0.88, 0.99, 1.0), clamp(diamond * 0.8, 0.0, 1.0)) * (1.25 + 0.55 * twinkle);
          alpha = fade * clamp(diamond * 0.85 + spike * 0.55 + core * core * 0.25, 0.0, 1.0) * 0.78;
        }
        gl_FragColor = vec4(col, alpha);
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
    radius: Math.sqrt(random.next()), size: random.next(), kind: random.next(),
  }));
  for (let i = 0; i < count; i++) {
    kind.setX(i, seeds[i].kind);
    phaseAttr.setX(i, seeds[i].phase);
  }
  kind.needsUpdate = phaseAttr.needsUpdate = true;
  const winds = Array.from({ length: 6 }, () => vec3());
  let lastTime = -1;
  let lastIndex = -1;
  return {
    root,
    update() {
      const t = sim.simTime;
      material.uniforms.uTime.value = t;
      const target = survey.target;
      const preview = survey.binary?.opensAt !== undefined;
      root.visible = (survey.available || preview) && player.pos.y < 1200;
      if (!root.visible) return;
      marker.position.set(target.x, target.y, target.z);
      marker.lookAt(player.pos.x, player.pos.y, player.pos.z);
      marker.scale.setScalar(target.radius);
      // Amber brackets pulse at the predicted opening. Only the live field
      // carries a violet plume, so the timing remains visible with the visor off.
      intensity.value = preview ? 0.76 + 0.2 * Math.cos(t * 4) : 0.94;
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
      const span = dust ? 310 : vulcan ? 310 : borealis ? 220 : water ? 22 : target.radius * 1.5;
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
        const isAsh = vulcan && s.kind < 0.55;
        const isEmber = vulcan && s.kind >= 0.55;
        const age = (s.phase + t / (isEmber ? 2.6 : 4)) % 1;
        const travel = (age - 0.5) * (dust ? 1.8 : vulcan ? 2.2 : 3);
        const level = (layer + s.size) / winds.length;
        const a = s.theta + (dust ? level * 6 + t * 1.2 : vulcan ? level * (isEmber ? 7.2 : 4.2) + t * (isEmber ? 2.2 : 1.35) : borealis ? Math.sin(t * 0.8 + level * 4.2) * 0.95 : 0);
        const r = target.radius * s.radius * (dust ? 0.18 + level * 0.64 : vulcan ? (isAsh ? 0.24 + level * 0.68 : 0.16 + level * 0.52) : 0.62);
        const x = r * Math.cos(a) + wind.x * travel;
        const y = base + level * span + wind.y * travel + (vulcan ? age * (isEmber ? 46 : 30) : borealis ? Math.sin(t * 1.1 + s.phase * 6.283) * 8 : 0);
        const z = r * Math.sin(a) + wind.z * travel;
        position.setXYZ(i, x, water ? Math.max(-4, y) : y, z);
        const baseSz = dust ? 45 : isAsh ? 44 : isEmber ? 14 : borealis ? 24 : binary ? 18 : 22;
        size.setX(i, baseSz * (0.45 + s.size) * Math.sin(age * Math.PI));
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
