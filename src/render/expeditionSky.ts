import * as THREE from 'three';
import type { FluidSimEngine } from '../sim/engine';
import { adjacentWorld, flightOf, type FlightWorld } from '../sim/flightMastery';
import { clamp, smoothstep, type Vec3 } from '../sim/math';
import { getOrbitalDestinations, SPACE_ALTITUDE, type OrbitalDestinationBearing } from '../sim/passage';
import {
  computeCurvedHorizonParams,
  createCurvedHorizonParams,
  DEFAULT_PLANET_RADIUS_M,
  DEFAULT_SCALE_HEIGHT_M,
} from '../sim/spaceDynamics';
import { NOISE_GLSL } from './environmentBuilders';

const MAX_ORBITAL_BEACONS = 5;
const AURELIA_DEFAULT_AIR_HEX = 0xb8d9ee;
const AURELIA_DEFAULT_SUN_DIR = new THREE.Vector3(-0.56, 0.48, -0.67).normalize();

export interface ExpeditionSkyOptions {
  /** Override planetary radius (m) for analytic curved horizon. Defaults to active world radius or Aurelia baseline. */
  planetRadiusM?: number;
  /** Override atmospheric scale height (m) for Rayleigh/limb profile. Defaults to active world scale height or Aurelia baseline. */
  scaleHeightM?: number;
  /** Override curved-horizon deep biome surface tint. Defaults to active world palette base (Aurelia: 0x35517a). */
  biomeBaseColor?: THREE.ColorRepresentation;
  /** Override curved-horizon accent/highland biome surface tint. Defaults to active world palette accent (Aurelia: 0xe1f8ff). */
  biomeAccentColor?: THREE.ColorRepresentation;
  /** Override Rayleigh atmospheric horizon tint. Defaults to sim.climate.config.skyHorizonHex (Aurelia: #b8d9ee). */
  atmosphereColor?: THREE.ColorRepresentation;
  /** Override normalized sun direction for the solar terminator & Mie scatter. */
  sunDir?: Vec3;
}

const WORLD_TYPE_INDEX: Record<FlightWorld, number> = {
  calibration: 0,
  twin_mirrors: 1,
  roche_slingshot: 2,
  grand_harmonic: 3,
  velvet_shear: 4,
  vulcan_caldera: 5,
  borealis_fjord: 6,
  free_flight: 7,
};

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
export function expeditionSky(
  sim: FluidSimEngine,
  previous?: ReturnType<typeof skyMotion>,
  options?: ExpeditionSkyOptions
) {
  const motion = previous?.passage === sim.passage ? previous : skyMotion(sim);
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  const inboundSign = sim.passage.arrivalSign ?? Math.sign(player.vel.z);

  const horizonParams = createCurvedHorizonParams();
  const initialRadiusM =
    typeof options?.planetRadiusM === 'number' && Number.isFinite(options.planetRadiusM) && options.planetRadiusM > 0
      ? options.planetRadiusM
      : (Number.isFinite(sim.gravity?.system?.planetRadiusMeters) && sim.gravity.system.planetRadiusMeters > 0
          ? sim.gravity.system.planetRadiusMeters
          : DEFAULT_PLANET_RADIUS_M);
  const initialScaleHeightM =
    typeof options?.scaleHeightM === 'number' && Number.isFinite(options.scaleHeightM) && options.scaleHeightM > 0
      ? options.scaleHeightM
      : (Number.isFinite(sim.atmoProfile?.scaleHeightM) && sim.atmoProfile.scaleHeightM > 0
          ? sim.atmoProfile.scaleHeightM
          : DEFAULT_SCALE_HEIGHT_M);
  const initialBaseColor = options?.biomeBaseColor !== undefined
    ? new THREE.Color(options.biomeBaseColor)
    : new THREE.Color(surfaces[f.world]?.[0] ?? surfaces.calibration[0]);
  const initialAccentColor = options?.biomeAccentColor !== undefined
    ? new THREE.Color(options.biomeAccentColor)
    : new THREE.Color(surfaces[f.world]?.[1] ?? surfaces.calibration[1]);
  const initialAirHex = sim.climate?.config?.skyHorizonHex;
  const initialAirColor = options?.atmosphereColor !== undefined
    ? new THREE.Color(options.atmosphereColor)
    : (initialAirHex !== undefined ? new THREE.Color(initialAirHex) : new THREE.Color(AURELIA_DEFAULT_AIR_HEX));
  const initialSunDir = new THREE.Vector3().copy(AURELIA_DEFAULT_SUN_DIR);
  const rawInitSun = options?.sunDir ?? sim.climate?.config?.sunDir;
  if (rawInitSun && Number.isFinite(rawInitSun.x) && Number.isFinite(rawInitSun.y) && Number.isFinite(rawInitSun.z)) {
    const lenSq = rawInitSun.x * rawInitSun.x + rawInitSun.y * rawInitSun.y + rawInitSun.z * rawInitSun.z;
    if (lenSq > 1e-8) {
      initialSunDir.set(rawInitSun.x, rawInitSun.y, rawInitSun.z).normalize();
    }
  }
  const hasAirOverride = options?.atmosphereColor !== undefined;
  const hasBaseOverride = options?.biomeBaseColor !== undefined;
  const hasAccentOverride = options?.biomeAccentColor !== undefined;
  const hasSunOverride = options?.sunDir !== undefined;
  let lastAirHex: string | number | undefined = hasAirOverride ? undefined : initialAirHex;

  computeCurvedHorizonParams(player.pos.y, initialRadiusM, initialScaleHeightM, horizonParams);
  const initKarman = f.karmanAltitudeM ?? SPACE_ALTITUDE;
  const initKarmanFactor = smoothstep(initKarman * 0.72, initKarman * 1.15, player.pos.y);

  const beaconDirs = Array.from({ length: MAX_ORBITAL_BEACONS }, () => new THREE.Vector3(1, -0.06, 0).normalize());
  const beaconColors = Array.from({ length: MAX_ORBITAL_BEACONS }, () => new THREE.Color(0x64b5f6));
  const beaconRings = Array.from({ length: MAX_ORBITAL_BEACONS }, () => new THREE.Color(0xffd166));
  const beaconHasRings = new Array<number>(MAX_ORBITAL_BEACONS).fill(0);
  const beaconSelected = new Array<number>(MAX_ORBITAL_BEACONS).fill(0);
  const beaconTypes = new Array<number>(MAX_ORBITAL_BEACONS).fill(0);
  const beaconWorlds: Array<FlightWorld | null> = new Array(MAX_ORBITAL_BEACONS).fill(null);

  const uniforms = {
    uBlend: { value: 0 }, uProgress: { value: 0 }, uTime: { value: 0 },
    uDirection: { value: 0 }, uOpposite: { value: 0 }, uArrival: { value: 0 },
    uNorthLand: { value: new THREE.Color() }, uSouthLand: { value: new THREE.Color() },
    uNorthType: { value: 0 }, uSouthType: { value: 0 },
    uAir: { value: initialAirColor },
    uSinTheta: { value: horizonParams.sinTheta },
    uHorizonDip: { value: horizonParams.horizonDipRad },
    uRayleighBlend: { value: horizonParams.rayleighBlend },
    uStarfieldBlend: { value: horizonParams.starfieldBlend },
    uLimbGlow: { value: horizonParams.limbGlow },
    uKarmanFactor: { value: initKarmanFactor },
    uHorizonBase: { value: initialBaseColor },
    uHorizonAccent: { value: initialAccentColor },
    uHorizonType: { value: WORLD_TYPE_INDEX[f.world] ?? 0 },
    uSunDir: { value: initialSunDir },
    uBeaconCount: { value: 0 },
    uBeaconDirs: { value: beaconDirs },
    uBeaconColors: { value: beaconColors },
    uBeaconRings: { value: beaconRings },
    uBeaconHasRings: { value: beaconHasRings },
    uBeaconSelected: { value: beaconSelected },
    uBeaconTypes: { value: beaconTypes },
    uSelectedDir: { value: new THREE.Vector3(0, -0.17, -1).normalize() },
    uSelectedColor: { value: new THREE.Color(0xffd166) },
    uSelectedActive: { value: 0 },
    uSelectedProgress: { value: 0 },
    uSelectedRadius: { value: 0.083 },
    uArrivalBearingActive: { value: 0 },
    uArrivalAxis: { value: new THREE.Vector3(0, -0.30, -1).normalize() },
    uArrivalLand: { value: new THREE.Color() },
    uArrivalType: { value: 0 },
    uArrivalHasRings: { value: 0 },
    uArrivalRingColor: { value: new THREE.Color() },
  };
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthTest: true, depthWrite: false, transparent: true, uniforms,
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + mat3(modelMatrix) * position, 1.);
      }`,
    fragmentShader: `
      varying vec3 ray;
      uniform float uBlend, uProgress, uTime, uDirection, uOpposite, uArrival;
      uniform vec3 uNorthLand, uSouthLand, uAir;
      uniform float uNorthType, uSouthType;
      uniform float uSinTheta, uHorizonDip, uRayleighBlend, uStarfieldBlend, uLimbGlow, uKarmanFactor, uHorizonType;
      uniform vec3 uHorizonBase, uHorizonAccent, uSunDir;
      uniform float uBeaconCount;
      uniform vec3 uBeaconDirs[${MAX_ORBITAL_BEACONS}];
      uniform vec3 uBeaconColors[${MAX_ORBITAL_BEACONS}];
      uniform vec3 uBeaconRings[${MAX_ORBITAL_BEACONS}];
      uniform float uBeaconHasRings[${MAX_ORBITAL_BEACONS}];
      uniform float uBeaconSelected[${MAX_ORBITAL_BEACONS}];
      uniform float uBeaconTypes[${MAX_ORBITAL_BEACONS}];
      uniform vec3 uSelectedDir;
      uniform vec3 uSelectedColor;
      uniform float uSelectedActive;
      uniform float uSelectedProgress;
      uniform float uSelectedRadius;
      uniform float uArrivalBearingActive;
      uniform vec3 uArrivalAxis;
      uniform vec3 uArrivalLand;
      uniform float uArrivalType;
      uniform float uArrivalHasRings;
      uniform vec3 uArrivalRingColor;
      ${NOISE_GLSL}

      float stars(vec3 p) {
        float s = hash13(floor(p));
        float r = length(fract(p) - .5);
        return smoothstep(.93, 1., s) * (1. - smoothstep(.02, .20, r));
      }

      // Distinct procedural planet surface, atmosphere limb, and nightside glow for all 8 worlds.
      vec3 shadePlanet(vec3 n, float wType, float time, float boost, out vec3 rimTint) {
        vec3 sunDir = normalize(vec3(-0.78, 0.52, 0.34));
        float ndl = max(0.0, dot(n, sunDir));
        float fres = pow(max(0.0, 1.0 - n.z), 2.7);
        float spin = time * 0.012;
        vec3 p = vec3(n.x * cos(spin) - n.z * sin(spin), n.y, n.x * sin(spin) + n.z * cos(spin));
        vec3 surf = vec3(0.2);
        vec3 emissive = vec3(0.0);
        rimTint = vec3(0.46, 0.86, 1.0);

        if (wType < 0.5) {
          // calibration (Aurelia): glacial alpine blue-white peaks & crisp cyan atmospheric limb
          vec3 mp = p * 3.8 + vec3(2.4, 0.9, -1.7);
          float baseN = fbm3Fast(mp);
          float peakRidge = ridgedNoise2(mp.xz * 1.9 + mp.y * 0.9);
          float elev = baseN * 0.62 + peakRidge * 0.44;
          vec3 deepSlate = vec3(0.11, 0.22, 0.42);
          vec3 granite = vec3(0.32, 0.42, 0.58);
          vec3 glacier = vec3(0.86, 0.96, 1.0);
          surf = mix(deepSlate, granite, smoothstep(0.40, 0.62, elev));
          surf = mix(surf, glacier, smoothstep(0.62, 0.84, elev + abs(n.y) * 0.24));
          float cirrus = smoothstep(0.54, 0.78, fbm2(vec2(p.x * 3.6 + p.z * 2.2 + time * 0.01, p.y * 6.0)));
          surf = mix(surf, vec3(0.92, 0.98, 1.0), cirrus * 0.34);
          rimTint = vec3(0.36, 0.90, 1.0);
        } else if (wType < 1.5) {
          // twin_mirrors (Pelagia): deep sapphire ocean with luminous cyan lagoon bands & cloud swirls
          vec3 mp = p * 3.6 + vec3(-3.1, 1.5, 4.2);
          float swirl = fbm2(vec2(mp.x + mp.z * 0.8, mp.y * 1.8) * 1.6 + time * 0.008);
          float lagoonBand = smoothstep(0.38, 0.74, 0.5 + 0.5 * sin(n.y * 7.5 + swirl * 4.6));
          float atoll = smoothstep(0.60, 0.74, fbm3Fast(mp * 1.4));
          vec3 sapphire = vec3(0.025, 0.13, 0.54);
          vec3 cyanLagoon = vec3(0.07, 0.82, 0.84);
          vec3 reefBright = vec3(0.28, 0.96, 0.94);
          surf = mix(sapphire, cyanLagoon, lagoonBand * 0.68);
          surf = mix(surf, reefBright, atoll * 0.72);
          float cloudSwirl = fbm2(vec2(mp.x * 2.3 - swirl * 1.6, mp.y * 3.1 + sin(mp.z * 2.4)));
          surf = mix(surf, vec3(0.92, 0.99, 1.0), smoothstep(0.49, 0.78, cloudSwirl) * 0.62);
          vec3 halfV = normalize(sunDir + vec3(0.0, 0.0, 1.0));
          float spec = pow(max(0.0, dot(n, halfV)), 26.0) * (1.0 - atoll) * 0.55;
          emissive += vec3(0.36, 0.88, 1.0) * spec + cyanLagoon * lagoonBand * 0.12;
          rimTint = vec3(0.20, 0.94, 0.98);
        } else if (wType < 2.5) {
          // roche_slingshot (Orion): violet-slate binary world (moons & crystalline rings drawn outside)
          vec3 mp = p * 4.2 + vec3(5.3, -2.1, 1.8);
          float slate = fbm3Fast(mp);
          float rift = ridgedNoise2(mp.xy * 1.7 + mp.z * 0.8);
          vec3 deepViolet = vec3(0.16, 0.11, 0.28);
          vec3 slateMid = vec3(0.40, 0.30, 0.62);
          vec3 lilacRidge = vec3(0.76, 0.64, 0.98);
          surf = mix(deepViolet, slateMid, smoothstep(0.34, 0.68, slate));
          surf = mix(surf, lilacRidge, smoothstep(0.62, 0.90, rift) * 0.68);
          float coreGlow = smoothstep(0.78, 0.96, rift) * (1.0 - ndl * 0.65);
          emissive += vec3(0.62, 0.44, 1.0) * coreGlow * 0.34;
          rimTint = vec3(0.74, 0.56, 1.0);
        } else if (wType < 3.5) {
          // grand_harmonic (Sahara): golden-ochre desert band world with dusty amber atmosphere
          vec3 mp = p * 3.5 + vec3(1.1, 4.6, -2.8);
          float turb = fbm3Fast(mp * vec3(1.0, 2.2, 1.0));
          float bands = 0.5 + 0.5 * sin(n.y * 12.5 + turb * 3.2);
          float dune = fbm2(vec2(mp.x * 2.5 + time * 0.01, mp.y * 4.5));
          vec3 burntOchre = vec3(0.44, 0.18, 0.07);
          vec3 goldenSand = vec3(0.86, 0.55, 0.21);
          vec3 paleDust = vec3(0.99, 0.83, 0.50);
          surf = mix(burntOchre, goldenSand, smoothstep(0.18, 0.78, bands));
          surf = mix(surf, paleDust, smoothstep(0.56, 0.86, dune) * 0.52);
          rimTint = vec3(1.0, 0.65, 0.24);
        } else if (wType < 4.5) {
          // velvet_shear (Calypso): deep emerald-jade rainforest world wrapped in swirling mist bands
          vec3 mp = p * 3.9 + vec3(-4.2, -1.7, 3.1);
          float canopy = fbm3Fast(mp);
          float rivers = ridgedNoise2(mp.xz * 2.1 + canopy * 2.2);
          vec3 deepTeal = vec3(0.025, 0.18, 0.14);
          vec3 emerald = vec3(0.09, 0.50, 0.31);
          vec3 jadeSun = vec3(0.32, 0.82, 0.52);
          surf = mix(deepTeal, emerald, smoothstep(0.36, 0.62, canopy));
          surf = mix(surf, jadeSun, smoothstep(0.60, 0.85, canopy + rivers * 0.22) * 0.72);
          float mistShear = fbm2(vec2(mp.x * 2.2 + sin(n.y * 8.0) * 1.4 - time * 0.014, n.y * 5.8));
          float mistRibbon = smoothstep(0.48, 0.79, mistShear) * (0.45 + 0.55 * abs(sin(n.y * 6.0 + canopy * 2.0)));
          surf = mix(surf, vec3(0.76, 0.98, 0.88), mistRibbon * 0.58);
          rimTint = vec3(0.28, 0.94, 0.66);
        } else if (wType < 5.5) {
          // vulcan_caldera (Vulcan): dark obsidian sphere threaded with glowing molten crimson-orange magma webs
          vec3 mp = p * 4.4 + vec3(7.1, -3.4, -1.2);
          float warp = fbm3Fast(mp * 0.95);
          float crackA = ridgedNoise2(mp.xy * 1.85 + vec2(warp * 1.9, mp.z * 1.1));
          float crackB = ridgedNoise2(mp.zy * 2.65 + vec2(-mp.x * 1.3, warp * 1.6));
          float web = smoothstep(0.64, 0.95, max(crackA, crackB * 0.92));
          float core = smoothstep(0.84, 0.98, max(crackA, crackB * 0.92));
          float pulse = 0.80 + 0.20 * sin(time * 1.6 + warp * 8.0);
          vec3 obsidian = vec3(0.045, 0.032, 0.038);
          vec3 basalt = vec3(0.15, 0.082, 0.070);
          surf = mix(obsidian, basalt, smoothstep(0.32, 0.72, warp));
          vec3 magma = mix(vec3(1.15, 0.18, 0.02), vec3(1.85, 0.68, 0.12), core) * web * pulse;
          emissive += magma * 1.25;
          rimTint = vec3(1.0, 0.34, 0.08);
        } else if (wType < 6.5) {
          // borealis_fjord (Borealis): crisp glacial-blue/white ice caps with shimmering emerald-violet polar aurora crown
          vec3 mp = p * 3.8 + vec3(-1.9, 3.3, 5.1);
          float relief = fbm3Fast(mp);
          float lat = abs(n.y) + (relief - 0.5) * 0.24;
          vec3 arcticSea = vec3(0.04, 0.15, 0.30);
          vec3 fjordIce = vec3(0.26, 0.62, 0.88);
          vec3 polarCap = vec3(0.88, 0.97, 1.0);
          surf = mix(arcticSea, fjordIce, smoothstep(0.34, 0.58, relief + lat * 0.28));
          surf = mix(surf, polarCap, smoothstep(0.50, 0.72, lat));
          float aurDist = (abs(n.y) - 0.72) / 0.16;
          float aurBand = exp(-(aurDist * aurDist));
          float aurWave = 0.5 + 0.5 * sin(atan(n.x, n.z + 0.001) * 5.0 + time * 1.15 + relief * 4.5);
          vec3 aurCol = mix(vec3(0.14, 1.0, 0.66), vec3(0.62, 0.28, 1.0), aurWave);
          emissive += aurCol * aurBand * (0.48 + 0.52 * aurWave) * (0.65 + 0.45 * fres);
          rimTint = mix(vec3(0.22, 0.98, 0.78), vec3(0.56, 0.72, 1.0), 0.42);
        } else {
          // free_flight (Gaia): multi-biome sapphire/emerald/gold Gaia globe
          vec3 mp = p * 3.7 + vec3(2.8, -0.6, 3.5);
          float cont = fbm3Fast(mp) + 0.18 * fbm3Fast(mp * 3.1);
          float isLand = smoothstep(0.53, 0.63, cont);
          float aridity = smoothstep(0.45, 0.76, fbm2(vec2(mp.x * 1.7, mp.y * 2.5)) + (1.0 - abs(n.y)) * 0.25);
          vec3 gaiaSea = vec3(0.05, 0.28, 0.60);
          vec3 gaiaForest = vec3(0.10, 0.50, 0.26);
          vec3 gaiaGold = vec3(0.80, 0.68, 0.30);
          vec3 landCol = mix(gaiaForest, gaiaGold, aridity * 0.65);
          surf = mix(gaiaSea, landCol, isLand);
          surf = mix(surf, vec3(0.92, 0.97, 1.0), smoothstep(0.76, 0.91, abs(n.y) + (cont - 0.5) * 0.16));
          float clouds = smoothstep(0.50, 0.78, fbm2(vec2(mp.x * 2.1 + mp.z + time * 0.008, mp.y * 3.0)));
          surf = mix(surf, vec3(0.96, 0.99, 1.0), clouds * 0.55);
          rimTint = vec3(0.44, 0.86, 1.0);
        }

        float lightTerm = 0.075 + 1.30 * ndl;
        vec3 lit = surf * lightTerm + emissive + rimTint * fres * (0.64 + 0.36 * boost);
        return lit;
      }

      // Rings, twin mini-moons (roche_slingshot), obsidian crescent ring (grand_harmonic),
      // icy ring & polar aurora halo (borealis_fjord), and fallback tilted ring.
      vec4 evalOrbExtras(vec2 uv, float r, float wType, float hasFallbackRing, vec3 fallbackRingCol, float time, float sel, bool isFront) {
        vec3 outRgb = vec3(0.0);
        float outA = 0.0;

        if (abs(wType - 2.0) < 0.5) {
          // roche_slingshot: crystalline violet-silver rings + twin glowing mini-moons!
          vec2 rUv = vec2(uv.x * 0.91 + uv.y * 0.41, -uv.x * 0.41 + uv.y * 0.91);
          float ell = length(vec2(rUv.x, rUv.y * 3.2));
          bool sideOk = isFront ? (rUv.y >= 0.0) : (rUv.y < 0.0 || r >= 0.98);
          if (sideOk && ell > 1.18 && ell < 2.16) {
            float band = smoothstep(1.18, 1.28, ell) * (1.0 - smoothstep(2.00, 2.16, ell));
            float gap = 0.65 + 0.35 * cos(ell * 34.0);
            float crystal = 0.8 + 0.2 * sin(rUv.x * 16.0 - time * 0.6);
            vec3 cCol = mix(vec3(0.62, 0.54, 0.98), vec3(0.86, 0.94, 1.0), gap * 0.55) * crystal;
            outRgb = cCol * (0.72 + 0.32 * sel);
            outA = max(outA, band * gap * 0.66);
          }
          // Twin glowing mini-moons flanking binary world
          for (int m = 0; m < 2; m++) {
            float phase = (m == 0 ? 0.55 : 3.69) + time * (m == 0 ? 0.34 : -0.26);
            float mx = cos(phase) * (m == 0 ? 1.56 : 1.78);
            float my = sin(phase) * (m == 0 ? 0.38 : 0.48) + (m == 0 ? 0.22 : -0.18);
            float moonFront = sin(phase) >= 0.0 ? 1.0 : 0.0;
            if ((isFront && moonFront > 0.5) || (!isFront && (moonFront < 0.5 || r >= 0.98))) {
              float mRad = m == 0 ? 0.165 : 0.125;
              float md = length(uv - vec2(mx, my)) / mRad;
              if (md < 2.1) {
                vec3 mTint = m == 0 ? vec3(0.86, 0.72, 1.0) : vec3(0.56, 0.92, 1.0);
                float core = 1.0 - smoothstep(0.65, 1.02, md);
                float halo = exp(-md * 2.2) * 0.62;
                outRgb = mix(outRgb, mTint * (1.05 + 0.35 * core), clamp(core + halo * 0.55, 0.0, 1.0));
                outA = max(outA, clamp(core * 0.96 + halo * 0.52, 0.0, 1.0));
              }
            }
          }
        } else if (abs(wType - 3.0) < 0.5) {
          // grand_harmonic: obsidian crescent ring (dark slate shadow band edged with sunlit amber rim!)
          vec2 rUv = vec2(uv.x * 0.94 - uv.y * 0.34, uv.x * 0.34 + uv.y * 0.94);
          float ell = length(vec2(rUv.x, rUv.y * 3.5));
          bool sideOk = isFront ? (rUv.y >= 0.0) : (rUv.y < 0.0 || r >= 0.98);
          if (sideOk && ell > 1.24 && ell < 2.08) {
            float band = smoothstep(1.24, 1.32, ell) * (1.0 - smoothstep(1.94, 2.08, ell));
            float crescent = smoothstep(-0.35, 0.75, -rUv.x * 0.65 + (ell - 1.55) * 0.8);
            vec3 obsCol = mix(vec3(0.06, 0.045, 0.055), vec3(0.98, 0.68, 0.28), crescent * (0.68 + 0.28 * sel));
            outRgb = obsCol;
            outA = max(outA, band * (0.58 + 0.26 * crescent));
          }
        } else if (abs(wType - 6.0) < 0.5) {
          // borealis_fjord: delicate icy ring + shimmering polar aurora crown past upper/lower limb!
          vec2 rUv = vec2(uv.x * 0.90 + uv.y * 0.43, -uv.x * 0.43 + uv.y * 0.90);
          float ell = length(vec2(rUv.x, rUv.y * 3.9));
          bool sideOk = isFront ? (rUv.y >= 0.0) : (rUv.y < 0.0 || r >= 0.98);
          if (sideOk && ell > 1.26 && ell < 1.98) {
            float band = smoothstep(1.26, 1.33, ell) * (1.0 - smoothstep(1.88, 1.98, ell));
            float sheen = 0.55 + 0.45 * cos(ell * 42.0);
            vec3 icyCol = mix(vec3(0.55, 0.88, 1.0), vec3(0.24, 1.0, 0.78), 0.32 * sin(rUv.x * 4.0 + time * 0.8) + 0.32);
            outRgb = icyCol * (0.74 + 0.28 * sel);
            outA = max(outA, band * sheen * 0.56);
          }
          if (!isFront && r > 0.88 && r < 1.38 && abs(uv.y) > 0.58) {
            float aurArc = exp(-abs(r - 1.08) * 14.0) * smoothstep(0.56, 0.95, abs(uv.y));
            float shimmer = 0.5 + 0.5 * sin(uv.x * 12.0 + time * 1.4);
            vec3 aurCol = mix(vec3(0.14, 1.0, 0.66), vec3(0.56, 0.26, 1.0), shimmer);
            outRgb += aurCol * aurArc * 0.92;
            outA = max(outA, clamp(aurArc * 0.68, 0.0, 0.9));
          }
        } else if (hasFallbackRing > 0.5) {
          vec2 rUv = vec2(uv.x * 0.92 + uv.y * 0.38, -uv.x * 0.38 + uv.y * 0.92);
          float ell = length(vec2(rUv.x, rUv.y * 3.4));
          bool sideOk = isFront ? (rUv.y >= 0.0) : (rUv.y < 0.0 || r >= 0.98);
          if (sideOk && ell > 1.22 && ell < 2.08) {
            float band = smoothstep(1.22, 1.32, ell) * (1.0 - smoothstep(1.92, 2.08, ell));
            float rGap = 0.72 + 0.28 * sin(ell * 28.0);
            outRgb = fallbackRingCol * (0.68 + 0.35 * sel);
            outA = max(outA, band * rGap * 0.52);
          }
        }
        return vec4(outRgb, outA);
      }

      void main() {
        vec3 d = normalize(ray);
        float signZ = sign(d.z);
        bool north = signZ < 0.;
        vec3 land = north ? uNorthLand : uSouthLand;
        float wType = north ? uNorthType : uSouthType;
        float p = uArrivalBearingActive > 0.5 ? 0.0 : (uDirection == signZ ? uProgress : uOpposite);
        vec3 sunD = normalize(uSunDir + vec3(0.0001, 0.0, 0.0));
        float mu = clamp(dot(d, sunD), -1.0, 1.0);
        float rayleighPhase = 0.75 * (1.0 + mu * mu);
        float hgG = 0.74;
        float mieDenom = pow(max(0.05, 1.0 + hgG * hgG - 2.0 * hgG * mu), 1.5);
        float miePhase = clamp((1.0 - hgG * hgG) / (12.5663706 * mieDenom), 0.0, 2.8);

        // Exact angular limb depression below horizontal: sin(theta) = R_vis / (R_vis + h_eff)
        float sinT = clamp(uSinTheta, 0.08, 1.0);
        float cosLimb = sqrt(max(0.0, 1.0 - sinT * sinT));
        float rayDip = asin(clamp(-d.y, -1.0, 1.0));
        float angAboveLimb = uHorizonDip - rayDip;

        // Deep space base + richer Milky Way galactic band, dust lanes, and 3-tier starfield emerging above karman
        vec3 air = mix(vec3(0.09, 0.34, 0.72), uAir, 0.32);
        vec3 galNormal = normalize(vec3(0.28, 0.90, -0.34));
        float galLat = dot(d, galNormal);
        float mwCore = exp(-galLat * galLat * 28.0);
        float mwSpine = exp(-galLat * galLat * 82.0);
        float mwCloud = fbm3Fast(d * 6.5 + vec3(1.4, -0.8, 2.6));
        float mwDust = smoothstep(0.40, 0.74, fbm3Fast(d * 9.8 + vec3(2.2, 4.1, -1.8)));
        float mwRift = 1.0 - mwDust * 0.72 * mwSpine;
        float coreBulge = exp(-acos(clamp(dot(d, normalize(vec3(-0.70, 0.36, -0.61))), -1.0, 1.0)) * 2.4);
        float starVis = clamp(0.18 + 0.82 * uStarfieldBlend, 0.0, 1.0);
        float mwGain = (0.26 + 1.02 * uKarmanFactor) * starVis;

        vec3 sky = vec3(0.001, 0.002, 0.008);
        vec3 atmoZenith = mix(vec3(0.010, 0.036, 0.14), air * 0.30, 0.45);
        sky += atmoZenith * uRayleighBlend * (0.24 + 0.34 * rayleighPhase) * (1.0 - smoothstep(0.15, 0.90, max(0.0, d.y)));

        vec3 mwArmCol = mix(vec3(0.055, 0.085, 0.22), vec3(0.17, 0.10, 0.27), smoothstep(0.38, 0.76, mwCloud));
        vec3 mwCoreCol = mix(vec3(0.34, 0.28, 0.48), vec3(0.68, 0.50, 0.30), coreBulge * 0.65);
        sky += (mwArmCol * mwCore * (0.38 + 0.82 * mwCloud) + mwCoreCol * mwSpine * (0.32 + 0.68 * coreBulge)) * mwRift * mwGain;

        float abovePlanetMask = smoothstep(-0.004, 0.014, angAboveLimb);
        float coarseStars = stars(d * 80.0);
        float midStars = stars(d * 153.0);
        float fineDustStars = stars(d * 240.0) * (0.22 + 1.35 * mwCore * mwRift) * uKarmanFactor;
        vec3 starTint = mix(vec3(0.80, 0.90, 1.0), vec3(1.0, 0.90, 0.74), coreBulge * 0.45);
        sky += starTint * (coarseStars * 2.2 + midStars * 0.92 + fineDustStars * 0.96) * starVis * abovePlanetMask;

        // Analytic Rayleigh/Mie curved planetary horizon hemisphere below y = 0
        float hLen = length(d.xz);
        vec2 hDir = hLen > 0.0001 ? d.xz / hLen : vec2(0.0, -1.0);
        vec3 hSunXZ = normalize(vec3(sunD.x, 0.0, sunD.z) + vec3(0.0001, 0.0, 0.0));
        float azSun = dot(vec3(hDir.x, 0.0, hDir.y), hSunXZ);
        vec3 limbNorm = normalize(vec3(hDir.x * cosLimb, sinT, hDir.y * cosLimb));
        float limbNdl = dot(limbNorm, sunD);
        float limbTerm = mix(limbNdl, azSun * 0.65 - 0.06, 0.72);
        float limbDay = smoothstep(-0.14, 0.28, limbTerm);
        float limbTwilight = exp(-abs(limbTerm - 0.04) * 14.0) * smoothstep(-0.30, 0.14, limbTerm);

        float limbFade = 1.0 - smoothstep(0.0, 0.10, max(0.0, d.y));
        float planetDiscMask = smoothstep(-0.003, 0.006, -angAboveLimb) * smoothstep(-0.002, 0.008, -d.y);
        if (planetDiscMask > 0.001) {
          float bDown = max(0.0, -d.y);
          float disc = bDown * bDown - (1.0 - sinT * sinT);
          float tHit = bDown - sqrt(max(0.0, disc));
          vec3 pHit = tHit * d + vec3(0.0, 1.0, 0.0);
          vec3 pNorm = normalize(pHit + vec3(0.0, 0.0001, 0.0));

          float pSpin = uTime * 0.0085;
          float cs = cos(pSpin);
          float sn = sin(pSpin);
          vec3 pRot = vec3(pNorm.x * cs - pNorm.z * sn, pNorm.y, pNorm.x * sn + pNorm.z * cs);
          // Scaled for rVis = 45 km so continents, ridges, and clouds read sharply across the visible limb cap.
          vec3 tp = pRot * 13.5 + vec3(1.8, -0.7, 2.9);
          float continent = fbm3Fast(tp);
          float ridge = ridgedNoise2(tp.xz * 2.15 + vec2(tp.y * 0.9, continent * 1.3));
          float elev = continent * 0.60 + ridge * 0.40;

          vec3 surfDeep = uHorizonBase * 0.46;
          vec3 surfMid = mix(uHorizonBase * 0.94, uHorizonAccent * 0.80, smoothstep(0.34, 0.62, elev));
          vec3 surfCol = mix(surfDeep, surfMid, smoothstep(0.28, 0.56, elev));
          surfCol = mix(surfCol, mix(uHorizonAccent, vec3(0.92, 0.97, 1.0), 0.55), smoothstep(0.60, 0.86, elev + abs(pNorm.y) * 0.08) * 0.52);

          float cSpin = uTime * 0.0125;
          float ccs = cos(cSpin);
          float csn = sin(cSpin);
          vec2 cloudUv = vec2(pNorm.x * ccs - pNorm.z * csn, pNorm.x * csn + pNorm.z * ccs) * 16.5 + vec2(pNorm.y * 4.2, -continent * 1.6);
          float cirrus = smoothstep(0.46, 0.76, fbm2(cloudUv));
          surfCol = mix(surfCol, mix(vec3(0.94, 0.98, 1.0), uHorizonAccent, 0.18), cirrus * 0.52);

          // Subtle biome night/surface accent keyed to uHorizonType
          vec3 surfNightGlow = vec3(0.0);
          float ndl = dot(pNorm, sunD);
          if (abs(uHorizonType - 5.0) < 0.5) {
            float crack = ridgedNoise2(tp.xz * 2.9 + vec2(continent * 2.1, -tp.y));
            float magmaMask = smoothstep(0.64, 0.94, crack) * (1.0 - smoothstep(-0.08, 0.22, ndl));
            surfNightGlow += mix(vec3(0.95, 0.20, 0.03), vec3(1.4, 0.58, 0.12), magmaMask) * magmaMask * 0.68;
          } else if (abs(uHorizonType - 6.0) < 0.5) {
            float aurArc = exp(-abs(length(pNorm.xz) - 0.56) * 14.0);
            float aurWave = 0.5 + 0.5 * sin(atan(pRot.x, pRot.z + 0.001) * 6.0 + uTime * 0.9);
            surfNightGlow += mix(vec3(0.14, 0.96, 0.66), vec3(0.56, 0.28, 1.0), aurWave) * aurArc * 0.34;
          } else if (abs(uHorizonType - 1.0) < 0.5) {
            vec3 halfSun = normalize(sunD - d);
            float glint = pow(max(0.0, dot(pNorm, halfSun)), 24.0) * (1.0 - cirrus * 0.7) * max(0.0, ndl);
            surfNightGlow += vec3(0.38, 0.86, 1.0) * glint * 0.45;
          }

          // Crisp solar terminator sweeping across the curved horizon with golden-coral twilight band
          float discTerm = mix(ndl, azSun * 0.65 - 0.06, 0.68);
          float dayMask = smoothstep(-0.10, 0.26, discTerm);
          float twilightBand = exp(-abs(discTerm - 0.03) * 15.0) * smoothstep(-0.28, 0.12, discTerm);
          float viewFres = pow(max(0.0, 1.0 - max(0.0, dot(pNorm, -d))), 3.4);
          vec3 dayCol = surfCol * (0.18 + 1.24 * max(0.0, ndl));
          vec3 nightCol = surfCol * 0.035 + vec3(0.004, 0.010, 0.028);
          vec3 twilightCol = mix(vec3(1.0, 0.44, 0.16), air, 0.22) * twilightBand * (0.62 + 0.38 * viewFres);
          vec3 planetCol = mix(nightCol, dayCol, dayMask) + twilightCol + surfNightGlow;

          // Aerial Rayleigh haze hugging the curved limb edge while keeping surface detail legible below
          vec3 hazeCol = mix(vec3(0.06, 0.34, 0.92), air, 0.22);
          float limbHaze = viewFres * (0.42 + 0.44 * max(uRayleighBlend, uLimbGlow)) * (0.26 + 0.74 * dayMask);
          planetCol = mix(planetCol, hazeCol * (0.62 + 0.52 * rayleighPhase), clamp(limbHaze, 0.0, 0.76));
          sky = mix(sky, planetCol, planetDiscMask);
        }

        // Sharp electric cyan-cobalt Fresnel atmospheric limb arc against ink-black starfield
        float atmoWeight = clamp(0.24 + 0.76 * max(uLimbGlow, uRayleighBlend * 0.52), 0.0, 1.0) * limbFade;
        if (atmoWeight > 0.001) {
          float innerCrisp = exp(-abs(angAboveLimb) * 115.0);
          float midRayleigh = exp(-max(0.0, angAboveLimb) * 28.0) * smoothstep(-0.022, 0.004, angAboveLimb);
          float outerIndigo = exp(-max(0.0, angAboveLimb) * 10.5) * smoothstep(-0.018, 0.012, angAboveLimb);
          vec3 nearLimbCol = mix(vec3(0.32, 0.90, 1.0), air, 0.16);
          vec3 midBlueCol = mix(vec3(0.04, 0.34, 0.96), air, 0.12);
          vec3 deepIndigoCol = vec3(0.02, 0.05, 0.28);
          vec3 twilightEdgeCol = mix(vec3(1.0, 0.44, 0.14), vec3(0.38, 0.22, 0.88), 0.28);

          float limbIllum = 0.26 + 0.74 * limbDay;
          vec3 limbSpectrum =
            nearLimbCol * innerCrisp * (0.86 + 0.38 * rayleighPhase) +
            midBlueCol * midRayleigh * (0.50 + 0.32 * rayleighPhase) +
            deepIndigoCol * outerIndigo * 0.52;
          limbSpectrum *= limbIllum;
          limbSpectrum += twilightEdgeCol * limbTwilight * (innerCrisp * 0.82 + midRayleigh * 0.52);
          limbSpectrum += mix(vec3(1.0, 0.86, 0.62), nearLimbCol, 0.38) * miePhase * (innerCrisp * 0.20 + midRayleigh * 0.24) * (0.28 + 0.72 * limbDay);
          sky += limbSpectrum * atmoWeight;
        }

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
          float spanMask = smoothstep(0.02, 0.14, d.y + 0.24) * (1.0 - smoothstep(0.72, 1.55, selAng)) * smoothstep(0.025, 0.09, selAng);
          float arcBead = pow(max(0.0, cos(selAng * 42.0 + uTime * 4.8)), 6.0);
          float arcPulse = pow(max(0.0, cos(selAng * 12.0 + uTime * 2.2)), 4.0);
          float arcWidth = exp(-planeDist * 310.0);
          float arcHalo = exp(-planeDist * 75.0) * 0.24;
          vec3 selArcCol = mix(vec3(0.08, 0.96, 1.0), vec3(1.0, 0.82, 0.32), 0.45 + 0.45 * uSelectedProgress);
          sky += mix(selArcCol, uSelectedColor, 0.28) * ((0.22 + 1.05 * arcBead) * arcWidth + arcPulse * arcHalo) * spanMask * (0.76 + 0.58 * uSelectedProgress);
        }

        // Primary giant North (+1) & South (-1) circuit worlds (procedural per-world shaders)
        vec3 axis = normalize(vec3(0., -.17 - .13 * p, signZ));
        float radius = .083 + .47 * p * p + .43 * uArrival * p;
        vec2 uv = vec2(d.x, dot(d, vec3(0.,abs(axis.z),-axis.y * signZ))) / radius;
        float r = length(uv);
        if (dot(d,axis) > 0. && r < 2.5) {
          vec4 backExtra = evalOrbExtras(uv, r, wType, 0.0, land, uTime, p, false);
          if (backExtra.a > 0.001) {
            sky = mix(sky, backExtra.rgb, clamp(backExtra.a, 0.0, 0.92));
          }
          vec3 pRimTint = land;
          float rim = exp(-abs(r - 1.) * 16.);
          if (r < 1.) {
            vec3 normal = vec3(uv, sqrt(max(0.0, 1. - r*r)));
            sky = shadePlanet(normal, wType, uTime, p, pRimTint);
          } else {
            vec3 dummyN = vec3(uv / max(r, 0.001), 0.0);
            shadePlanet(dummyN, wType, uTime, p, pRimTint);
          }
          sky += mix(pRimTint, vec3(0.56, 0.90, 1.0), 0.28) * rim * 0.68;
          vec4 frontExtra = evalOrbExtras(uv, r, wType, 0.0, land, uTime, p, true);
          if (frontExtra.a > 0.001) {
            sky = mix(sky, frontExtra.rgb, clamp(frontExtra.a, 0.0, 0.92));
          }
        }

        // 5 remaining orbital worlds arrayed around the 360° celestial sphere (from getOrbitalDestinations)
        for (int i = 0; i < ${MAX_ORBITAL_BEACONS}; i++) {
          if (float(i) >= uBeaconCount) break;
          vec3 rawBAxis = uBeaconDirs[i];
          float sel = uBeaconSelected[i];
          float bType = uBeaconTypes[i];
          float bP = sel > 0.5 ? uSelectedProgress : 0.0;
          float bHLen = max(length(rawBAxis.xz), 0.0001);
          float bElev = mix(rawBAxis.y / bHLen, -0.30, bP);
          vec3 bAxis = normalize(vec3(rawBAxis.x / bHLen, bElev, rawBAxis.z / bHLen));
          float bRad = 0.044 + 0.016 * sel + 0.493 * bP * bP;
          float bDot = dot(d, bAxis);
          if (bDot > 0.42) {
            vec3 bRight = normalize(cross(vec3(0.0, 1.0, 0.0), bAxis));
            vec3 bUp = cross(bAxis, bRight);
            vec2 bUv = vec2(dot(d, bRight), dot(d, bUp)) / bRad;
            float br = length(bUv);
            if (br < 2.6) {
              vec4 backEx = evalOrbExtras(bUv, br, bType, uBeaconHasRings[i], uBeaconRings[i], uTime, sel, false);
              if (backEx.a > 0.001) {
                sky = mix(sky, backEx.rgb, clamp(backEx.a, 0.0, 0.92));
              }
              vec3 bRimTint = uBeaconColors[i];
              float bRim = exp(-abs(br - 1.0) * mix(16.0, 10.0, sel));
              if (br < 1.0) {
                vec3 bN = vec3(bUv, sqrt(max(0.0, 1.0 - br * br)));
                sky = shadePlanet(bN, bType, uTime, sel, bRimTint);
              } else {
                vec3 dummyBN = vec3(bUv / max(br, 0.001), 0.0);
                shadePlanet(dummyBN, bType, uTime, sel, bRimTint);
              }
              vec3 rimCol = mix(bRimTint, vec3(0.42, 0.98, 1.0), 0.24 + 0.28 * sel);
              sky += rimCol * bRim * (0.58 + 0.72 * sel);
              vec4 frontEx = evalOrbExtras(bUv, br, bType, uBeaconHasRings[i], uBeaconRings[i], uTime, sel, true);
              if (frontEx.a > 0.001) {
                sky = mix(sky, frontEx.rgb, clamp(frontEx.a, 0.0, 0.92));
              }
            }
          }
        }

        // Giant inbound arrival globe oriented along continuous bearing when arrivalBearingRad is finite
        if (uArrivalBearingActive > 0.5) {
          float arrRadius = 0.083 + 0.47 + 0.43 * uArrival;
          vec3 arrRight = normalize(cross(uArrivalAxis, vec3(0.0, 1.0, 0.0)));
          vec3 arrUp = cross(arrRight, uArrivalAxis);
          vec2 arrUv = vec2(dot(d, arrRight), dot(d, arrUp)) / arrRadius;
          float arrR = length(arrUv);
          if (dot(d, uArrivalAxis) > 0.0 && arrR < 2.5) {
            vec4 backExtra = evalOrbExtras(arrUv, arrR, uArrivalType, uArrivalHasRings, uArrivalRingColor, uTime, 1.0, false);
            if (backExtra.a > 0.001) {
              sky = mix(sky, backExtra.rgb, clamp(backExtra.a, 0.0, 0.92));
            }
            vec3 arrRimTint = uArrivalLand;
            float arrRim = exp(-abs(arrR - 1.0) * 16.0);
            if (arrR < 1.0) {
              vec3 arrN = vec3(arrUv, sqrt(max(0.0, 1.0 - arrR * arrR)));
              sky = shadePlanet(arrN, uArrivalType, uTime, 1.0, arrRimTint);
            } else {
              vec3 dummyArrN = vec3(arrUv / max(arrR, 0.001), 0.0);
              shadePlanet(dummyArrN, uArrivalType, uTime, 1.0, arrRimTint);
            }
            sky += mix(arrRimTint, vec3(0.56, 0.90, 1.0), 0.28) * arrRim * 0.68;
            vec4 frontExtra = evalOrbExtras(arrUv, arrR, uArrivalType, uArrivalHasRings, uArrivalRingColor, uTime, 1.0, true);
            if (frontExtra.a > 0.001) {
              sky = mix(sky, frontExtra.rgb, clamp(frontExtra.a, 0.0, 0.92));
            }
          }
        }

        // Crisp target-lock orbital reticle ring (rotating segmented bracket ticks) framing locked targetWorld / destination
        if (uSelectedActive > 0.5 && dot(d, uSelectedDir) > 0.25) {
          vec3 sRight = normalize(cross(vec3(0.0, 1.0, 0.0), uSelectedDir) + vec3(0.0001, 0.0, 0.0));
          vec3 sUp = cross(uSelectedDir, sRight);
          float sRad = max(0.036, uSelectedRadius);
          vec2 sUv = vec2(dot(d, sRight), dot(d, sUp)) / sRad;
          float sr = length(sUv);
          if (sr > 1.05 && sr < 2.25) {
            float breath = 1.48 - 0.16 * uSelectedProgress + 0.04 * sin(uTime * 3.2);
            float sa = atan(sUv.y, sUv.x);
            float rotA = sa + uTime * 0.58;
            float sector = abs(fract(rotA / 1.5707963 + 0.5) - 0.5);
            // 4 crisp segmented corner brackets
            float bracketMask = 1.0 - smoothstep(0.19, 0.24, sector);
            float bracketRing = exp(-abs(sr - breath) * 34.0) * bracketMask;
            // Counter-rotating fine outer dashed vernier ring
            float rotB = sa - uTime * 0.34;
            float vernierSector = abs(fract(rotB / 0.5235988 + 0.5) - 0.5);
            float vernierMask = 1.0 - smoothstep(0.10, 0.16, vernierSector);
            float vernierRing = exp(-abs(sr - (breath + 0.24)) * 46.0) * vernierMask * 0.55;
            // 4 sharp cardinal radial tick marks pointing inward toward orb limb
            float tickSector = 1.0 - smoothstep(0.025, 0.055, abs(fract(sa / 1.5707963 + 0.5) - 0.5));
            float tickRad = smoothstep(breath - 0.22, breath - 0.14, sr) * (1.0 - smoothstep(breath + 0.02, breath + 0.09, sr));
            float tick = tickSector * tickRad * 0.92;
            vec3 lockCol = mix(vec3(0.24, 0.98, 1.0), vec3(1.0, 0.84, 0.30), 0.35 + 0.55 * uSelectedProgress);
            lockCol = mix(lockCol, uSelectedColor, 0.22);
            sky += lockCol * (bracketRing * 1.15 + vernierRing + tick * 0.95);
          }
        }

        gl_FragColor = vec4(sky, uBlend);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(18, 48, 32), material);
  mesh.frustumCulled = false;
  // Draw over transparent oceans and cloud decks throughout the fade.
  mesh.renderOrder = 20;

  let cachedWorld: FlightWorld | null = null;
  let cachedWorldHasRings = 0;
  let cachedWorldRingColorHex = 0xffd166;
  let cachedDestList: OrbitalDestinationBearing[] = [];
  const refreshBeacons = (world: FlightWorld): void => {
    if (cachedWorld === world) return;
    cachedWorld = world;
    cachedDestList = getOrbitalDestinations(world);
    const northDests = getOrbitalDestinations(adjacentWorld(world, 1));
    const selfSpec = northDests[1]?.world === world
      ? northDests[1]
      : northDests.find((d) => d.world === world);
    cachedWorldHasRings = selfSpec?.hasRings ? 1 : 0;
    cachedWorldRingColorHex = selfSpec?.ringColorHex ?? surfaces[world][1];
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
      beaconTypes[idx] = WORLD_TYPE_INDEX[dest.world];
      beaconWorlds[idx] = dest.world;
      idx++;
    }
    uniforms.uBeaconCount.value = idx;
  };
  refreshBeacons(f.world);

  return {
    mesh, motion,
    update(pos: Vec3, breakoutStartM?: number) {
      const curWorld = f.world;
      const curNorth = adjacentWorld(curWorld, 1);
      const curSouth = adjacentWorld(curWorld, -1);
      refreshBeacons(curWorld);

      const inbound = sim.passage.inbound;
      const arrivalBearing = sim.passage.arrivalBearingRad;
      const hasArrivalBearing =
        inbound && typeof arrivalBearing === 'number' && Number.isFinite(arrivalBearing);
      const a = inbound && !hasArrivalBearing && inboundSign < 0 ? curWorld : curNorth;
      const b = inbound && !hasArrivalBearing && inboundSign > 0 ? curWorld : curSouth;
      uniforms.uNorthLand.value.setHex(surfaces[a][1]);
      uniforms.uNorthType.value = WORLD_TYPE_INDEX[a];
      uniforms.uSouthLand.value.setHex(surfaces[b][1]);
      uniforms.uSouthType.value = WORLD_TYPE_INDEX[b];
      if (hasArrivalBearing) {
        uniforms.uArrivalBearingActive.value = 1;
        uniforms.uArrivalAxis.value
          .set(Math.sin(arrivalBearing), -0.30, -Math.cos(arrivalBearing))
          .normalize();
        uniforms.uArrivalLand.value.setHex(surfaces[curWorld][1]);
        uniforms.uArrivalType.value = WORLD_TYPE_INDEX[curWorld];
        uniforms.uArrivalHasRings.value = cachedWorldHasRings;
        uniforms.uArrivalRingColor.value.setHex(cachedWorldRingColorHex);
      } else {
        uniforms.uArrivalBearingActive.value = 0;
      }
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
          uniforms.uSelectedRadius.value = 0.083 + 0.47 * n * n;
        } else if (locked === curSouth) {
          uniforms.uSelectedDir.value.set(0, -0.17 - 0.13 * s, 1).normalize();
          uniforms.uSelectedColor.value.setHex(surfaces[curSouth][1]);
          uniforms.uSelectedProgress.value = s;
          uniforms.uSelectedRadius.value = 0.083 + 0.47 * s * s;
        } else if (lockedBeaconIdx >= 0) {
          const baseDir = beaconDirs[lockedBeaconIdx];
          const hLen = Math.hypot(baseDir.x, baseDir.z) || 1;
          const baseElev = baseDir.y / hLen;
          const selElev = baseElev + (-0.30 - baseElev) * bProg;
          uniforms.uSelectedDir.value
            .set(baseDir.x / hLen, selElev, baseDir.z / hLen)
            .normalize();
          uniforms.uSelectedColor.value.copy(beaconColors[lockedBeaconIdx]);
          uniforms.uSelectedProgress.value = bProg;
          uniforms.uSelectedRadius.value = 0.044 + 0.016 + 0.493 * bProg * bProg;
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
      const breakoutStart =
        typeof breakoutStartM === 'number' && Number.isFinite(breakoutStartM)
          ? breakoutStartM
          : (sim.atmoProfile?.breakoutStartM ?? Math.max(540, karman - 440));
      uniforms.uArrival.value = inbound ? clamp((karman - pos.y) / 280, 0, 1) : 0;
      uniforms.uBlend.value = smoothstep(breakoutStart + 60, karman, pos.y);

      const liveRadiusM =
        typeof options?.planetRadiusM === 'number' && Number.isFinite(options.planetRadiusM) && options.planetRadiusM > 0
          ? options.planetRadiusM
          : (Number.isFinite(sim.gravity?.system?.planetRadiusMeters) && sim.gravity.system.planetRadiusMeters > 0
              ? sim.gravity.system.planetRadiusMeters
              : DEFAULT_PLANET_RADIUS_M);
      const liveScaleHeightM =
        typeof options?.scaleHeightM === 'number' && Number.isFinite(options.scaleHeightM) && options.scaleHeightM > 0
          ? options.scaleHeightM
          : (Number.isFinite(sim.atmoProfile?.scaleHeightM) && sim.atmoProfile.scaleHeightM > 0
              ? sim.atmoProfile.scaleHeightM
              : DEFAULT_SCALE_HEIGHT_M);
      computeCurvedHorizonParams(pos.y, liveRadiusM, liveScaleHeightM, horizonParams);
      uniforms.uSinTheta.value = horizonParams.sinTheta;
      uniforms.uHorizonDip.value = horizonParams.horizonDipRad;
      uniforms.uRayleighBlend.value = horizonParams.rayleighBlend;
      uniforms.uStarfieldBlend.value = horizonParams.starfieldBlend;
      uniforms.uLimbGlow.value = horizonParams.limbGlow;
      uniforms.uKarmanFactor.value = smoothstep(karman * 0.72, karman * 1.15, pos.y);
      uniforms.uHorizonType.value = WORLD_TYPE_INDEX[curWorld] ?? 0;
      if (!hasBaseOverride) {
        uniforms.uHorizonBase.value.setHex(surfaces[curWorld]?.[0] ?? surfaces.calibration[0]);
      }
      if (!hasAccentOverride) {
        uniforms.uHorizonAccent.value.setHex(surfaces[curWorld]?.[1] ?? surfaces.calibration[1]);
      }
      if (!hasAirOverride) {
        const liveAirHex = sim.climate?.config?.skyHorizonHex;
        if (liveAirHex !== undefined && liveAirHex !== lastAirHex) {
          uniforms.uAir.value.set(liveAirHex);
          lastAirHex = liveAirHex;
        }
      }
      if (!hasSunOverride) {
        const liveSun = sim.climate?.config?.sunDir;
        if (liveSun && Number.isFinite(liveSun.x) && Number.isFinite(liveSun.y) && Number.isFinite(liveSun.z)) {
          const lenSq = liveSun.x * liveSun.x + liveSun.y * liveSun.y + liveSun.z * liveSun.z;
          if (lenSq > 1e-8) {
            const invLen = 1 / Math.sqrt(lenSq);
            uniforms.uSunDir.value.set(liveSun.x * invLen, liveSun.y * invLen, liveSun.z * invLen);
          }
        }
      }
      // At 18 m the transit veil can occlude close traffic and reentry plasma.
      // Once the sky is opaque in vacuum (uBlend >= 0.99) for any flight (solo
      // or chorus), push the sphere outward and render it behind transparent
      // reentry plasma (24/25/26), jet plumes, and canopy glass (4). In air,
      // keep the veil at order 20 (still behind reentry plasma 24/25/26) while
      // clearing Chorus space.
      const vacuum = uniforms.uBlend.value >= 0.99;
      mesh.scale.setScalar(vacuum ? 180 : f.chorus ? 12 : 1);
      mesh.renderOrder = vacuum ? -1 : 20;
      mesh.visible = uniforms.uBlend.value > 0;
      return uniforms.uBlend.value;
    },
    horizonParams,
  };
}
