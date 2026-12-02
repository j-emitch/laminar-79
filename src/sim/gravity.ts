import { clamp, smoothstep, vec3, type Vec3 } from './math';

export const STANDARD_GRAVITY = 9.80665; // m/s^2 (1.00 g standard reference)

export type PlanetAppearanceId =
  | 'aurelia_amber'
  | 'calypso_violet'
  | 'saturnia_crystal'
  | 'hyperion_obsidian'
  | 'disco_moon'
  | 'singularity_gold';

export interface OrbitingBodyDef {
  id: string;
  name: string;
  appearance: PlanetAppearanceId;
  radius: number; // Visual / collision sphere radius (m), e.g. 65..140
  mu: number; // Standard gravitational parameter G*M (m^3/s^2), e.g. 1.8e6..6.5e6
  softeningRadius: number; // Plummer softening radius (m) preventing singularity inside surface
  orbitCenter: Vec3;
  orbitRadius: number; // Circular orbit radius around orbitCenter (m)
  orbitSpeed: number; // Angular orbital velocity (rad/s)
  orbitPhase: number; // Initial orbital phase at simTime = 0 (rad)
  orbitTilt: number; // Orbital plane inclination around X-axis (rad)
  hasRings: boolean;
  ringInnerRatio: number; // Inner ring radius / body radius
  ringOuterRatio: number; // Outer ring radius / body radius
  primaryColor: number; // 0xRRGGBB hex color
  atmosphereColor: number; // 0xRRGGBB hex color
  ringColor: number; // 0xRRGGBB hex color
  periapsisShellRadius: number; // Outer radius (m) of slingshot harvest zone outside surface
}

export interface HorizonPlanetDef {
  name: string;
  appearance: PlanetAppearanceId;
  pos: Vec3;
  radius: number;
  hasRings: boolean;
  primaryColor: number;
  atmosphereColor: number;
  ringColor: number;
  tilt: number;
}

export interface PlanetarySystemDef {
  planetName: string;
  planetSubtitle: string;
  surfaceGravity: number; // Surface g_0 (m/s^2), e.g. 9.80665 Aurelia, 5.6 Saturnia, 12.6 Hyperion
  planetRadiusMeters: number; // Effective planetary radius R (m) for g_0 * (R / (R + y))^2
  atmosphereScaleHeight: number; // Exponential density scale height H (m), e.g. 6500..9500
  seaLevelDensity: number; // Sea-level air density rho_0 (kg/m^3), e.g. 1.225
  skyZenithHex: string;
  skyMidHex: string;
  skyHorizonHex: string;
  skyGlowHex: string;
  horizonPlanet?: HorizonPlanetDef;
  orbitingBodies: OrbitingBodyDef[];
}

export type OrbitingBodyRuntime = OrbitingBodyDef & {
  pos: Vec3;
  vel: Vec3;
};

export interface GravitySample {
  accel: Vec3; // Total composite world gravitational acceleration (m/s^2)
  magnitude: number; // |accel| (m/s^2)
  localG: number; // magnitude / 9.80665
  dominantBodyId: string | null;
  dominantBodyName: string | null;
  dominantBodyDir: Vec3; // Unit vector from query point toward strongest orbiting planetoid
  dominantBodyDist: number; // Surface clearance distance |r| - radius (m); Infinity if no bodies
  gravityWellPull: number; // 0..1 normalized intensity of orbiting planetoid pull
  inPeriapsisSlingshotZone: boolean; // True when skimming inside periapsisShellRadius outside surface
  // Exact dominant planetoid orbital state & potential depth for Oberth / gravity-assist physics
  dominantBodyPos?: Vec3; // World position of dominant orbiting planetoid (m)
  dominantBodyVel?: Vec3; // World orbital velocity of dominant orbiting planetoid (m/s)
  dominantBodyRadius?: number; // Collision sphere radius of dominant planetoid (m)
  dominantBodyShellRadius?: number; // Periapsis slingshot shell outer radius (m)
  dominantBodyPullAccel?: number; // Local gravitational pull magnitude from dominant planetoid (m/s^2)
  dominantBodyPotentialDepth?: number; // Local effective gravitational potential depth ΔΦ = g_well * r (m^2/s^2)
}

/**
 * Standard Earth-like Aurelia baseline with 0 orbiting bodies and large planetary radius,
 * ensuring legacy tests without custom planetary systems experience standard 9.80665 m/s^2 gravity.
 */
export function getDefaultSystem(): PlanetarySystemDef {
  return {
    planetName: 'AURELIA // 79',
    planetSubtitle: 'Standard Stratospheric Circuit (1.00 g)',
    surfaceGravity: STANDARD_GRAVITY,
    planetRadiusMeters: 6_371_000,
    atmosphereScaleHeight: 8500,
    seaLevelDensity: 1.225,
    skyZenithHex: '#0b0e2d',
    skyMidHex: '#24174c',
    skyHorizonHex: '#7a2c6b',
    skyGlowHex: '#ff8a4c',
    orbitingBodies: [],
  };
}

function cloneSystem(sys: PlanetarySystemDef): PlanetarySystemDef {
  return {
    ...sys,
    horizonPlanet: sys.horizonPlanet
      ? {
          ...sys.horizonPlanet,
          pos: { ...sys.horizonPlanet.pos },
        }
      : undefined,
    orbitingBodies: sys.orbitingBodies.map((b) => ({
      ...b,
      orbitCenter: { ...b.orbitCenter },
    })),
  };
}

export class GravityField {
  public system: PlanetarySystemDef = getDefaultSystem();
  public bodies: OrbitingBodyRuntime[] = [];

  constructor(system?: PlanetarySystemDef) {
    this.reset(system);
  }

  /**
   * Reset gravity field to a planetary system definition (or Earth-like Aurelia default).
   */
  public reset(system?: PlanetarySystemDef): void {
    this.system = cloneSystem(system ?? getDefaultSystem());
    this.bodies = this.system.orbitingBodies.map((b) => ({
      ...b,
      orbitCenter: { ...b.orbitCenter },
      pos: { ...b.orbitCenter },
      vel: vec3(0, 0, 0),
    }));
    this.step(0);
  }

  /**
   * Update exact analytical circular/tilted orbital positions & velocities for all orbiting bodies.
   */
  public step(simTime: number): void {
    const t = Number.isFinite(simTime) ? simTime : 0;
    for (const body of this.bodies) {
      const r = body.orbitRadius;
      const w = body.orbitSpeed;
      const angle = body.orbitPhase + w * t;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const cosTilt = Math.cos(body.orbitTilt);
      const sinTilt = Math.sin(body.orbitTilt);

      body.pos.x = body.orbitCenter.x + r * cosA;
      body.pos.y = body.orbitCenter.y + r * sinA * sinTilt;
      body.pos.z = body.orbitCenter.z + r * sinA * cosTilt;

      body.vel.x = -r * w * sinA;
      body.vel.y = r * w * cosA * sinTilt;
      body.vel.z = r * w * cosA * cosTilt;
    }
  }

  /**
   * Planet-specific exponential atmosphere density rho(y) = rho_0 * exp(-max(0, y) / H).
   */
  public airDensity(altitudeY: number): number {
    const h = Math.max(0, Number.isFinite(altitudeY) ? altitudeY : 0);
    const scaleH = Math.max(500, this.system.atmosphereScaleHeight);
    return Math.max(0.01, this.system.seaLevelDensity) * Math.exp(-h / scaleH);
  }

  /**
   * Compute composite world gravitational acceleration (m/s^2) from the primary planet
   * (inverse-square altitude falloff) plus all orbiting planetoids (Plummer-softened inverse-square).
   * Guaranteed finite with zero NaN and zero division-by-zero everywhere.
   */
  public sample(pos: Vec3): GravitySample {
    const px = Number.isFinite(pos.x) ? pos.x : 0;
    const py = Number.isFinite(pos.y) ? pos.y : 0;
    const pz = Number.isFinite(pos.z) ? pos.z : 0;

    // 1. Primary planet downward gravity with realistic inverse-square altitude falloff:
    //    g(y) = g_0 * (R / (R + y))^2
    const R = Math.max(1000, this.system.planetRadiusMeters);
    const h = Math.max(0, py);
    const altRatio = R / (R + h);
    const gPlanet = Math.max(0, this.system.surfaceGravity) * altRatio * altRatio;

    let ax = 0;
    let ay = -gPlanet;
    let az = 0;

    // 2. Orbiting planetoid / moon gravity wells (Plummer-softened Newtonian attraction)
    let dominantBodyId: string | null = null;
    let dominantBodyName: string | null = null;
    let dominantBodyDir = vec3(0, 0, 0);
    let dominantBodyDist = Number.POSITIVE_INFINITY;
    let dominantBodyPos = vec3(0, 0, 0);
    let dominantBodyVel = vec3(0, 0, 0);
    let dominantBodyRadius = 0;
    let dominantBodyShellRadius = 0;
    let dominantBodyPullAccel = 0;
    let dominantBodyPotentialDepth = 0;
    let maxBodyPull = -1;
    let inPeriapsisSlingshotZone = false;

    for (const body of this.bodies) {
      const dx = body.pos.x - px;
      const dy = body.pos.y - py;
      const dz = body.pos.z - pz;
      const r2 = dx * dx + dy * dy + dz * dz;
      const r = Math.sqrt(r2);

      const eps = Math.max(1, body.softeningRadius, body.radius * 1.15);
      const softDistSq = r2 + eps * eps;
      const softDist = Math.sqrt(softDistSq);
      const invDenom = 1 / (softDistSq * softDist); // (r^2 + eps^2)^(-3/2)

      const mu = Math.max(0, body.mu);
      const rawPullMag = r * mu * invDenom;

      // Hill-sphere outer envelope: full pull inside 1.55x periapsisShellRadius,
      // tapering smoothly to 0 at 2.45x periapsisShellRadius so spawn corridors
      // feel pure planetary surface gravity before entering the planetoid's gravity well
      const shellR = Math.max(body.radius * 1.5, body.periapsisShellRadius);
      const hillInner = shellR * 1.55;
      const hillOuter = shellR * 2.45;
      const hillEnv = 1 - smoothstep(hillInner, hillOuter, r);

      // Physical gravity-well saturation curve:
      // Dense Singularity (Chronos-79) saturates smoothly around ~19.8 m/s^2 (~2.02g);
      // Standard moonlets saturate smoothly around ~10.8 m/s^2 (~1.10g)
      const isSingularity =
        body.id === 'chronos_79' || (body.appearance === 'singularity_gold' && body.id !== 'kepler_b');
      const maxBodyAccel = isSingularity ? 19.8 : 10.8;
      const pullMag = maxBodyAccel * Math.tanh(rawPullMag / maxBodyAccel) * hillEnv;

      if (r > 1e-6 && pullMag > 0) {
        const dirScale = pullMag / r;
        ax += dx * dirScale;
        ay += dy * dirScale;
        az += dz * dirScale;
      }

      const clearance = r - body.radius;

      if (pullMag > maxBodyPull || (pullMag === maxBodyPull && clearance < dominantBodyDist)) {
        maxBodyPull = pullMag;
        dominantBodyId = body.id;
        dominantBodyName = body.name;
        dominantBodyDist = clearance;
        dominantBodyDir =
          r > 1e-6 ? vec3(dx / r, dy / r, dz / r) : vec3(0, 0, 0);
        dominantBodyPos = vec3(body.pos.x, body.pos.y, body.pos.z);
        dominantBodyVel = vec3(body.vel.x, body.vel.y, body.vel.z);
        dominantBodyRadius = body.radius;
        dominantBodyShellRadius = body.periapsisShellRadius;
        dominantBodyPullAccel = pullMag;
        // Effective local potential depth ΔΦ = |Φ(r)| = g_well(r) * r_eff (m^2/s^2)
        dominantBodyPotentialDepth = pullMag * Math.max(body.radius, r);
      }

      if (r > body.radius * 0.92 && r <= body.periapsisShellRadius) {
        inPeriapsisSlingshotZone = true;
      }
    }

    let magnitude = Math.hypot(ax, ay, az);
    const maxTotalMag = STANDARD_GRAVITY * 3.12; // Strictly <= 3.12g everywhere!
    if (magnitude > maxTotalMag) {
      const capScale = maxTotalMag / magnitude;
      ax *= capScale;
      ay *= capScale;
      az *= capScale;
      magnitude = maxTotalMag;
    }
    const localG = magnitude / STANDARD_GRAVITY;
    const gravityWellPull =
      maxBodyPull > 0
        ? clamp(1 - Math.exp(-maxBodyPull / (STANDARD_GRAVITY * 1.1)), 0, 1)
        : 0;

    return {
      accel: vec3(ax, ay, az),
      magnitude,
      localG,
      dominantBodyId,
      dominantBodyName,
      dominantBodyDir,
      dominantBodyDist,
      gravityWellPull,
      inPeriapsisSlingshotZone,
      dominantBodyPos,
      dominantBodyVel,
      dominantBodyRadius,
      dominantBodyShellRadius,
      dominantBodyPullAccel,
      dominantBodyPotentialDepth,
    };
  }
}
