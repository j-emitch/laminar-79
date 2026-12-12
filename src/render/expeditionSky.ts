import * as THREE from 'three';
import type { FluidSimEngine } from '../sim/engine';
import { adjacentWorld, flightOf, type FlightWorld } from '../sim/flightMastery';
import { clamp, smoothstep, type Vec3 } from '../sim/math';
import { SPACE_ALTITUDE } from '../sim/passage';
import { NOISE_GLSL } from './environmentBuilders';

const surfaces: Record<FlightWorld, [number, number]> = {
  calibration: [0x35517a, 0xe1f8ff],
  twin_mirrors: [0x092995, 0x22dacc],
  roche_slingshot: [0x352453, 0xb693f7],
  grand_harmonic: [0x843719, 0xffb753],
  velvet_shear: [0x074036, 0x64db94],
  free_flight: [0x165d8f, 0xb9d06e],
};

// The navigation meter resets instantly on abort. Retain just the apparent
// approach of each disc through the turn, including a quick recapture.
class DiscApproach {
  private from = 0;
  private releasedAt = -Infinity;
  private last = 0;
  private tracking = false;

  update(progress: number, time: number): number {
    if (this.tracking && progress === 0) {
      this.from = this.last;
      this.releasedAt = time;
    }
    this.tracking = progress > 0;
    const retreat = this.from * (1 - smoothstep(0, 1.25, time - this.releasedAt));
    this.last = Math.max(progress, retreat);
    return this.last;
  }
}

function skyMotion(sim: FluidSimEngine) {
  return { passage: sim.passage, north: new DiscApproach(), south: new DiscApproach() };
}

/** A continuous celestial sphere. The last outbound frame and the first
 * inbound frame share the same disc, heading, noise phase and starfield. */
export function expeditionSky(sim: FluidSimEngine, previous?: ReturnType<typeof skyMotion>) {
  const motion = previous?.passage === sim.passage ? previous : skyMotion(sim);
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  const north = adjacentWorld(f.world, 1);
  const south = adjacentWorld(f.world, -1);
  const inboundSign = sim.passage.arrivalSign ?? Math.sign(player.vel.z);
  const uniforms = {
    uBlend: { value: 0 }, uProgress: { value: 0 }, uTime: { value: 0 },
    uDirection: { value: 0 }, uOpposite: { value: 0 }, uArrival: { value: 0 },
    uNorth: { value: new THREE.Color() }, uSouth: { value: new THREE.Color() },
    uNorthLand: { value: new THREE.Color() }, uSouthLand: { value: new THREE.Color() },
    uAir: { value: new THREE.Color(sim.climate.config.skyHorizonHex) },
  };
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, transparent: true, uniforms,
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + mat3(modelMatrix) * position, 1.);
      }`,
    fragmentShader: `
      varying vec3 ray;
      uniform float uBlend, uProgress, uTime, uDirection, uOpposite, uArrival;
      uniform vec3 uNorth, uSouth, uNorthLand, uSouthLand, uAir;
      ${NOISE_GLSL}

      float stars(vec3 p) {
        float s = hash13(floor(p));
        float r = length(fract(p) - .5);
        return smoothstep(.93, 1., s) * (1. - smoothstep(.02, .20, r));
      }

      void main() {
        vec3 d = normalize(ray);
        float signZ = sign(d.z);
        bool north = signZ < 0.;
        vec3 sea = north ? uNorth : uSouth;
        vec3 land = north ? uNorthLand : uSouthLand;
        float p = uDirection == signZ ? uProgress : uOpposite;
        float band = exp(-abs(d.y - .24 * d.x - .24) * 7.);
        vec3 sky = vec3(.003,.005,.02) + vec3(.09,.04,.14) * band * fbm3Fast(d * 12.);
        sky += vec3(.8,.91,1.) * (stars(d * 80.) * 2.1 + stars(d * 153.) * .82);
        vec3 air = mix(vec3(.09,.33,.65), uAir, .12);
        float horizon = smoothstep(.16,.48,-d.y);
        sky = mix(sky, air * .04, horizon);
        sky += air * .24 * exp(-abs(d.y + .38) * 34.);

        // Broken orbit traces converge on cardinal bearings. Their lit beads
        // travel in the direction of flight, even when viewed through the mirror.
        float heading = atan(d.x, abs(d.z));
        float trace = d.y + .16 - .23 * abs(heading);
        float bead = pow(max(0.,cos(abs(heading) * 45. + uTime * 3.)), 5.);
        vec3 route = north ? vec3(1.,.64,.14) : vec3(.13,.92,1.);
        sky += route * (.16 + .84 * bead) * exp(-abs(trace) * 390.) * (1. - smoothstep(.55,1.4,abs(heading)));

        vec3 axis = normalize(vec3(0., -.17 - .13 * p, signZ));
        float radius = .083 + .47 * p * p + .43 * uArrival * p;
        vec2 uv = vec2(d.x, dot(d, vec3(0.,abs(axis.z),-axis.y * signZ))) / radius;
        float r = length(uv);
        if (dot(d,axis) > 0.) {
          float rim = exp(-abs(r - 1.) * 18.);
          if (r < 1.) {
            vec3 normal = vec3(uv, sqrt(1. - r*r));
            vec3 map = normal * 4. + land * 9. + vec3(uTime * .006,0.,0.);
            float continents = fbm3Fast(map) + .16 * fbm3Fast(map * 5.);
            float vapor = fbm2(vec2(map.x + map.z, map.y*2.) * 3. + continents * 4.);
            vec3 surface = mix(sea,land,smoothstep(.56,.66,continents));
            surface = mix(surface, vec3(.93,.98,1.), smoothstep(.41,.72,vapor) * .85);
            float sunlight = max(0.,dot(normal, normalize(vec3(-.8,.55,.28))));
            sky = surface * (.055 + 1.32 * sunlight) + land * pow(1. - normal.z,3.) * .74;
          }
          sky += mix(land,vec3(.5,.8,1.),.5) * rim * .7;
        }
        gl_FragColor = vec4(sky, uBlend);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(18, 48, 32), material);
  mesh.frustumCulled = false;
  // Draw over transparent oceans and cloud decks throughout the fade.
  mesh.renderOrder = 20;
  return {
    mesh, motion,
    update(pos: Vec3) {
      const inbound = sim.passage.inbound;
      const a = inbound && inboundSign < 0 ? f.world : north;
      const b = inbound && inboundSign > 0 ? f.world : south;
      uniforms.uNorth.value.setHex(surfaces[a][0]);
      uniforms.uNorthLand.value.setHex(surfaces[a][1]);
      uniforms.uSouth.value.setHex(surfaces[b][0]);
      uniforms.uSouthLand.value.setHex(surfaces[b][1]);
      const n = motion.north.update(f.destination === north ? f.transit : 0, sim.simTime);
      const s = motion.south.update(f.destination === south ? f.transit : 0, sim.simTime);
      const northbound = f.destination ? f.destination === north : n > s;
      uniforms.uDirection.value = inbound ? inboundSign : northbound ? -1 : 1;
      uniforms.uProgress.value = inbound ? 1 : northbound ? n : s;
      uniforms.uOpposite.value = inbound ? 0 : northbound ? s : n;
      uniforms.uTime.value = sim.simTime;
      uniforms.uArrival.value = inbound ? clamp((SPACE_ALTITUDE - pos.y) / 280, 0, 1) : 0;
      uniforms.uBlend.value = smoothstep(820, SPACE_ALTITUDE, pos.y);
      // At 18 m the transit veil occluded the real companion. During
      // approach clear the close formation envelope, then place the sky
      // behind the orbital traffic once the scenery is fully masked.
      if (f.chorus) {
        const vacuum = uniforms.uBlend.value === 1;
        mesh.scale.setScalar(vacuum ? 180 : 12);
        // Transparent halo, jet plumes and cockpit glass need a background
        // before blending. In air the veil instead covers the distant water.
        mesh.renderOrder = vacuum ? -1 : 20;
      }
      mesh.visible = uniforms.uBlend.value > 0;
      return uniforms.uBlend.value;
    },
  };
}
