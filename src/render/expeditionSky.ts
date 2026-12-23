import * as THREE from 'three';
import type { FluidSimEngine } from '../sim/engine';
import { adjacentWorld, flightOf, type FlightWorld } from '../sim/flightMastery';
import { clamp, smoothstep, type Vec3 } from '../sim/math';
import { getOrbitalDestinations, SPACE_ALTITUDE, type OrbitalDestinationBearing } from '../sim/passage';
import { NOISE_GLSL } from './environmentBuilders';

const MAX_ORBITAL_BEACONS = 5;

const surfaces: Record<FlightWorld, [number, number]> = {
  calibration: [0x35517a, 0xe1f8ff],
  twin_mirrors: [0x092995, 0x22dacc],
  roche_slingshot: [0x352453, 0xb693f7],
  grand_harmonic: [0x843719, 0xffb753],
  velvet_shear: [0x074036, 0x64db94],
  vulcan_caldera: [0x2a0f0e, 0xff6a28],
  borealis_fjord: [0x091c34, 0x38f8b0],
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
  return {
    passage: sim.passage,
    north: new DiscApproach(),
    south: new DiscApproach(),
    beacon: new DiscApproach(),
  };
}

/** A continuous celestial sphere. The last outbound frame and the first
 * inbound frame share the same disc, heading, noise phase and starfield. */
export function expeditionSky(sim: FluidSimEngine, previous?: ReturnType<typeof skyMotion>) {
  const motion = previous?.passage === sim.passage ? previous : skyMotion(sim);
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  const inboundSign = sim.passage.arrivalSign ?? Math.sign(player.vel.z);

  const beaconDirs = Array.from({ length: MAX_ORBITAL_BEACONS }, () => new THREE.Vector3(1, -0.06, 0).normalize());
  const beaconColors = Array.from({ length: MAX_ORBITAL_BEACONS }, () => new THREE.Color(0x64b5f6));
  const beaconRings = Array.from({ length: MAX_ORBITAL_BEACONS }, () => new THREE.Color(0xffd166));
  const beaconHasRings = new Array<number>(MAX_ORBITAL_BEACONS).fill(0);
  const beaconSelected = new Array<number>(MAX_ORBITAL_BEACONS).fill(0);
  const beaconWorlds: Array<FlightWorld | null> = new Array(MAX_ORBITAL_BEACONS).fill(null);

  const uniforms = {
    uBlend: { value: 0 }, uProgress: { value: 0 }, uTime: { value: 0 },
    uDirection: { value: 0 }, uOpposite: { value: 0 }, uArrival: { value: 0 },
    uNorth: { value: new THREE.Color() }, uSouth: { value: new THREE.Color() },
    uNorthLand: { value: new THREE.Color() }, uSouthLand: { value: new THREE.Color() },
    uAir: { value: new THREE.Color(sim.climate.config.skyHorizonHex) },
    uBeaconCount: { value: 0 },
    uBeaconDirs: { value: beaconDirs },
    uBeaconColors: { value: beaconColors },
    uBeaconRings: { value: beaconRings },
    uBeaconHasRings: { value: beaconHasRings },
    uBeaconSelected: { value: beaconSelected },
    uSelectedDir: { value: new THREE.Vector3(0, -0.17, -1).normalize() },
    uSelectedColor: { value: new THREE.Color(0xffd166) },
    uSelectedActive: { value: 0 },
    uSelectedProgress: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, transparent: true, uniforms,
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + position, 1.);
      }`,
    fragmentShader: `
      varying vec3 ray;
      uniform float uBlend, uProgress, uTime, uDirection, uOpposite, uArrival;
      uniform vec3 uNorth, uSouth, uNorthLand, uSouthLand, uAir;
      uniform float uBeaconCount;
      uniform vec3 uBeaconDirs[${MAX_ORBITAL_BEACONS}];
      uniform vec3 uBeaconColors[${MAX_ORBITAL_BEACONS}];
      uniform vec3 uBeaconRings[${MAX_ORBITAL_BEACONS}];
      uniform float uBeaconHasRings[${MAX_ORBITAL_BEACONS}];
      uniform float uBeaconSelected[${MAX_ORBITAL_BEACONS}];
      uniform vec3 uSelectedDir;
      uniform vec3 uSelectedColor;
      uniform float uSelectedActive;
      uniform float uSelectedProgress;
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

        // Broken orbit traces converge on North/South circuit bearings. Their lit beads
        // travel in the direction of flight, even when viewed through the mirror.
        float heading = atan(d.x, abs(d.z));
        float trace = d.y + .16 - .23 * abs(heading);
        float bead = pow(max(0.,cos(abs(heading) * 45. + uTime * 3.)), 5.);
        vec3 route = north ? vec3(1.,.64,.14) : vec3(.13,.92,1.);
        sky += route * (.16 + .84 * bead) * exp(-abs(trace) * 390.) * (1. - smoothstep(.55,1.4,abs(heading)));

        // Dedicated luminous golden/cyan bead trajectory arc toward currently locked targetWorld / destination
        if (uSelectedActive > 0.5) {
          float selAng = acos(clamp(dot(d, uSelectedDir), -1.0, 1.0));
          vec3 arcStart = vec3(0.0, 0.36, 0.0);
          vec3 arcAxis = normalize(cross(arcStart, uSelectedDir) + vec3(0.0001, 0.0, 0.0001));
          float planeDist = abs(dot(d, arcAxis));
          float spanMask = smoothstep(0.02, 0.14, d.y + 0.24) * (1.0 - smoothstep(0.72, 1.45, selAng)) * smoothstep(0.03, 0.10, selAng);
          float arcBead = pow(max(0.0, cos(selAng * 42.0 + uTime * 4.4)), 6.0);
          float arcWidth = exp(-planeDist * 310.0);
          vec3 selArcCol = mix(vec3(0.08, 0.96, 1.0), vec3(1.0, 0.82, 0.32), 0.45 + 0.45 * uSelectedProgress);
          sky += mix(selArcCol, uSelectedColor, 0.28) * (0.25 + 0.95 * arcBead) * arcWidth * spanMask * (0.72 + 0.55 * uSelectedProgress);
        }

        // Primary giant North (+1) & South (-1) circuit worlds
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

        // 5 remaining orbital worlds arrayed around the 360° celestial sphere (from getOrbitalDestinations)
        for (int i = 0; i < ${MAX_ORBITAL_BEACONS}; i++) {
          if (float(i) >= uBeaconCount) break;
          vec3 bAxis = uBeaconDirs[i];
          float sel = uBeaconSelected[i];
          float bP = sel > 0.5 ? uSelectedProgress : 0.0;
          float bRad = 0.044 + 0.014 * sel + 0.28 * bP * bP;
          float bDot = dot(d, bAxis);
          if (bDot > 0.45) {
            vec3 bRight = normalize(cross(vec3(0.0, 1.0, 0.0), bAxis));
            vec3 bUp = cross(bAxis, bRight);
            vec2 bUv = vec2(dot(d, bRight), dot(d, bUp)) / bRad;
            float br = length(bUv);

            // Optional tilted planetary ring silhouette behind/across beacon disc
            if (uBeaconHasRings[i] > 0.5) {
              vec2 rUv = vec2(bUv.x * 0.92 + bUv.y * 0.38, -bUv.x * 0.38 + bUv.y * 0.92);
              float ringEll = length(vec2(rUv.x, rUv.y * 3.4));
              float ringBand = smoothstep(1.22, 1.32, ringEll) * (1.0 - smoothstep(1.92, 2.08, ringEll));
              if (br >= 0.98 || rUv.y < 0.0) {
                float rGap = 0.72 + 0.28 * sin(ringEll * 28.0);
                sky = mix(sky, uBeaconRings[i] * (0.68 + 0.35 * sel), ringBand * rGap * 0.65);
              }
            }

            float bRim = exp(-abs(br - 1.0) * mix(16.0, 10.0, sel));
            if (br < 1.0) {
              vec3 bN = vec3(bUv, sqrt(1.0 - br * br));
              vec3 bMap = bN * 3.5 + uBeaconColors[i] * 7.0 + vec3(uTime * 0.008, 0.0, 0.0);
              float bTex = fbm3Fast(bMap);
              vec3 bSurf = mix(uBeaconColors[i] * 0.35, uBeaconRings[i], smoothstep(0.45, 0.72, bTex));
              float bLit = max(0.0, dot(bN, normalize(vec3(-0.75, 0.5, 0.35))));
              sky = bSurf * (0.12 + 1.28 * bLit) + uBeaconColors[i] * pow(1.0 - bN.z, 2.6) * (0.65 + 0.45 * sel);
            }
            vec3 rimCol = mix(uBeaconColors[i], vec3(0.42, 0.98, 1.0), 0.32 + 0.28 * sel);
            sky += rimCol * bRim * (0.58 + 0.78 * sel);
          }
        }

        gl_FragColor = vec4(sky, uBlend);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(18, 48, 32), material);
  mesh.frustumCulled = false;
  // Draw over transparent oceans and cloud decks throughout the fade.
  mesh.renderOrder = 20;

  let cachedWorld: FlightWorld | null = null;
  let cachedDestList: OrbitalDestinationBearing[] = [];
  const refreshBeacons = (world: FlightWorld): void => {
    if (cachedWorld === world) return;
    cachedWorld = world;
    cachedDestList = getOrbitalDestinations(world);
    let idx = 0;
    for (let i = 0; i < cachedDestList.length && idx < MAX_ORBITAL_BEACONS; i++) {
      const dest = cachedDestList[i];
      if (dest.isCircuitNorth || dest.isCircuitSouth) continue;
      // Exact bearing convention: 0 = North (-Z), +PI/2 = East (+X), PI = South (+Z), -PI/2 = West (-X)
      const elev = -0.05 + (idx % 2 === 0 ? 0.08 : -0.04);
      beaconDirs[idx]
        .set(Math.sin(dest.bearingRad), elev, -Math.cos(dest.bearingRad))
        .normalize();
      beaconColors[idx].setHex(dest.colorHex);
      beaconRings[idx].setHex(dest.ringColorHex);
      beaconHasRings[idx] = dest.hasRings ? 1 : 0;
      beaconSelected[idx] = 0;
      beaconWorlds[idx] = dest.world;
      idx++;
    }
    uniforms.uBeaconCount.value = idx;
  };
  refreshBeacons(f.world);

  return {
    mesh, motion,
    update(pos: Vec3) {
      const curWorld = f.world;
      const curNorth = adjacentWorld(curWorld, 1);
      const curSouth = adjacentWorld(curWorld, -1);
      refreshBeacons(curWorld);

      const inbound = sim.passage.inbound;
      const a = inbound && inboundSign < 0 ? curWorld : curNorth;
      const b = inbound && inboundSign > 0 ? curWorld : curSouth;
      uniforms.uNorth.value.setHex(surfaces[a][0]);
      uniforms.uNorthLand.value.setHex(surfaces[a][1]);
      uniforms.uSouth.value.setHex(surfaces[b][0]);
      uniforms.uSouthLand.value.setHex(surfaces[b][1]);
      const n = motion.north.update(f.destination === curNorth ? f.transit : 0, sim.simTime);
      const s = motion.south.update(f.destination === curSouth ? f.transit : 0, sim.simTime);
      const locked = f.targetWorld ?? f.destination;

      let lockedIsBeacon = false;
      let lockedBeaconIdx = -1;
      for (let i = 0; i < uniforms.uBeaconCount.value; i++) {
        const isSel = locked !== null && beaconWorlds[i] === locked;
        beaconSelected[i] = isSel ? 1 : 0;
        if (isSel) {
          lockedIsBeacon = true;
          lockedBeaconIdx = i;
        }
      }
      const bProg = motion.beacon.update(
        lockedIsBeacon && f.destination === locked ? f.transit : 0,
        sim.simTime
      );

      if (locked && !inbound) {
        uniforms.uSelectedActive.value = 1;
        if (locked === curNorth) {
          uniforms.uSelectedDir.value.set(0, -0.17 - 0.13 * n, -1).normalize();
          uniforms.uSelectedColor.value.setHex(surfaces[curNorth][1]);
          uniforms.uSelectedProgress.value = n;
        } else if (locked === curSouth) {
          uniforms.uSelectedDir.value.set(0, -0.17 - 0.13 * s, 1).normalize();
          uniforms.uSelectedColor.value.setHex(surfaces[curSouth][1]);
          uniforms.uSelectedProgress.value = s;
        } else if (lockedBeaconIdx >= 0) {
          uniforms.uSelectedDir.value.copy(beaconDirs[lockedBeaconIdx]);
          uniforms.uSelectedColor.value.copy(beaconColors[lockedBeaconIdx]);
          uniforms.uSelectedProgress.value = bProg;
        } else {
          uniforms.uSelectedActive.value = 0;
          uniforms.uSelectedProgress.value = 0;
        }
      } else {
        uniforms.uSelectedActive.value = 0;
        uniforms.uSelectedProgress.value = 0;
      }

      const northbound = f.destination === curNorth ? true : f.destination === curSouth ? false : n > s;
      uniforms.uDirection.value = inbound ? inboundSign : northbound ? -1 : 1;
      uniforms.uProgress.value = inbound ? 1 : northbound ? n : s;
      uniforms.uOpposite.value = inbound ? 0 : northbound ? s : n;
      uniforms.uTime.value = sim.simTime;
      const karman = f.karmanAltitudeM ?? SPACE_ALTITUDE;
      const breakoutStart = Math.max(540, karman - 440);
      uniforms.uArrival.value = inbound ? clamp((karman - pos.y) / 280, 0, 1) : 0;
      uniforms.uBlend.value = smoothstep(breakoutStart + 60, karman, pos.y);
      mesh.visible = uniforms.uBlend.value > 0;
      return uniforms.uBlend.value;
    },
  };
}
