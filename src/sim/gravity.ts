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
  // --- Item C: Expanded Gravity-Well, Tidal Saddle & Oberth Window Telemetry ---
  dominantBodyCircularSpeed?: number; // Local circular orbital speed sqrt(g_well * r) (m/s)
  oberthWindowFactor?: number; // 0..1 live Oberth periapsis burn readiness (peaks near inner periapsis shell)
  tidalSaddleFactor?: number; // 0..1 micro-G / zero-G tidal cancellation pocket (planet vs overhead/binary moons)
  binaryTidalStrength?: number; // 0..1 multi-body competing gravitational gradient intensity (>= 2 active wells)
  activeWellCount?: number; // Number of orbiting bodies exerting > 0.35 m/s^2 local pull
}

export interface TidalSaddleProbe {
  found: boolean;
  x: number;
  y: number;
  z: number;
  factor: number; // 0..1 true GravityField tidalSaddleFactor at (x, y, z)
  localG: number; // Composite local g at (x, y, z)
  binaryStrength: number; // 0..1 competing binary gradient at (x, y, z)
}

export function createTidalSaddleProbe(): TidalSaddleProbe {
  return { found: false, x: 0, y: 0, z: 0, factor: 0, localG: 1, binaryStrength: 0 };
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

/** Per-body acceleration in m/s² for the integrator and optical markers.
 * Keep the original squared separation when sampling the physical field. */
export function bodyPullAtDistance(body: Readonly<OrbitingBodyDef>, r: number, r2 = r * r): number {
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
  return maxBodyAccel * Math.tanh(rawPullMag / maxBodyAccel) * hillEnv;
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
    const scaleH =
      Number.isFinite(this.system.atmosphereScaleHeight) && this.system.atmosphereScaleHeight > 0
        ? Math.max(500, this.system.atmosphereScaleHeight)
        : 8500;
    const rho0 =
      Number.isFinite(this.system.seaLevelDensity) && this.system.seaLevelDensity > 0
        ? Math.max(0.01, this.system.seaLevelDensity)
        : 1.225;
    return rho0 * Math.exp(-h / scaleH);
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
    const R =
      Number.isFinite(this.system.planetRadiusMeters) && this.system.planetRadiusMeters > 0
        ? Math.max(1000, this.system.planetRadiusMeters)
        : 6_371_000;
    const h = Math.max(0, py);
    const altRatio = R / (R + h);
    const surfG =
      Number.isFinite(this.system.surfaceGravity) && this.system.surfaceGravity >= 0
        ? this.system.surfaceGravity
        : STANDARD_GRAVITY;
    const gPlanet = surfG * altRatio * altRatio;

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
    let dominantBodyCircularSpeed = 0;
    let oberthWindowFactor = 0;
    let maxBodyPull = -1;
    let secondBodyPull = 0;
    let activeWellCount = 0;
    let inPeriapsisSlingshotZone = false;

    for (const body of this.bodies) {
      const dx = body.pos.x - px;
      const dy = body.pos.y - py;
      const dz = body.pos.z - pz;
      const r2 = dx * dx + dy * dy + dz * dz;
      const r = Math.sqrt(r2);

      const pullMag = bodyPullAtDistance(body, r, r2);

      if (r > 1e-6 && pullMag > 0) {
        const dirScale = pullMag / r;
        ax += dx * dirScale;
        ay += dy * dirScale;
        az += dz * dirScale;
      }

      const clearance = r - body.radius;
      if (pullMag > 0.35) {
        activeWellCount += 1;
      }

      if (pullMag > maxBodyPull || (pullMag === maxBodyPull && clearance < dominantBodyDist)) {
        if (maxBodyPull > secondBodyPull) {
          secondBodyPull = maxBodyPull;
        }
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
        dominantBodyCircularSpeed = Math.sqrt(Math.max(0, pullMag * Math.max(body.radius, r)));
      } else if (pullMag > secondBodyPull) {
        secondBodyPull = pullMag;
      }

      if (r > body.radius * 0.92 && r <= body.periapsisShellRadius) {
        inPeriapsisSlingshotZone = true;
        const span = Math.max(15, body.periapsisShellRadius - body.radius);
        // Smooth C0-continuous ramp from 0.0 at outer periapsisShellRadius to 1.0 near surface skim
        const depth = clamp(1 - Math.max(0, clearance) / span, 0, 1);
        if (depth > oberthWindowFactor) {
          oberthWindowFactor = depth;
        }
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

    // Binary tidal gradient strength (peaks when >= 2 orbiting bodies exert substantial competing pulls)
    const binaryTidalStrength =
      secondBodyPull > 0.35
        ? clamp((secondBodyPull / Math.max(1.5, gPlanet * 0.65)) * 1.15, 0, 1)
        : 0;

    // Micro-G / Zero-G Tidal Saddle detection:
    // Triggers when orbiting moon(s) substantially cancel planetary downward gravity so net |a_grav|
    // drops well below surface gravity (enabling weightless acrobatic micro-G maneuvers!)
    const surfaceGRef = Math.max(2.0, gPlanet);
    const cancelRatio = maxBodyPull > 0.35 ? clamp(1 - magnitude / surfaceGRef, 0, 1) : 0;
    const tidalSaddleFactor = clamp((cancelRatio - 0.32) / 0.52, 0, 1);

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
      dominantBodyCircularSpeed,
      oberthWindowFactor,
      tidalSaddleFactor,
      binaryTidalStrength,
      activeWellCount,
    };
  }

  /**
   * Zero-GC scalar locator for the strongest physically verified micro-G Tidal Saddle pocket
   * beneath orbiting moons (or their binary midpoint). Mutates `out` in place and returns `out`.
   * Sets `out.found = true` strictly when true `tidalSaddleFactor > 0.25` at `(out.x, out.y, out.z)`.
   * When `terrain` is provided, enforces >= 56m AGL clearance so 3D saddle markers never clip terrain.
   * When `preferX/Y/Z` are provided, breaks strong-saddle ties by proximity to the pilot so the
   * nearest moon's L1 pocket tracks smoothly with zero cross-moon aliasing.
   */
  public findTidalSaddle(
    out: TidalSaddleProbe,
    minAltitudeY = 95,
    terrain?: { heightAt(x: number, z: number): number },
    preferX?: number,
    preferY?: number,
    preferZ?: number
  ): TidalSaddleProbe {
    const prevFound = out.found;
    const prevX = out.x;
    const prevY = out.y;
    const prevZ = out.z;
    out.found = false;
    out.factor = 0;
    out.localG = Number.POSITIVE_INFINITY;
    out.binaryStrength = 0;
    const n = this.bodies.length;
    const surfG = Math.max(0, this.system.surfaceGravity);
    if (n === 0) {
      out.localG = surfG / STANDARD_GRAVITY;
      return out;
    }

    const minY = Number.isFinite(minAltitudeY) ? Math.max(30, minAltitudeY) : 95;
    const R = Math.max(1000, this.system.planetRadiusMeters);
    const maxTotalMag = STANDARD_GRAVITY * 3.12;
    const hasPrefer =
      preferX !== undefined &&
      preferZ !== undefined &&
      Number.isFinite(preferX) &&
      Number.isFinite(preferZ);
    const prefX = hasPrefer ? preferX : 0;
    const prefY = hasPrefer && preferY !== undefined && Number.isFinite(preferY) ? preferY : 240;
    const prefZ = hasPrefer ? preferZ : 0;

    // 1. Scan beneath binary midpoint when >= 2 moons exist
    if (n >= 2) {
      const b0 = this.bodies[0];
      const b1 = this.bodies[1];
      const mx = (b0.pos.x + b1.pos.x) * 0.5;
      const my = (b0.pos.y + b1.pos.y) * 0.5;
      const mz = (b0.pos.z + b1.pos.z) * 0.5;
      const floorY = terrain ? Math.max(minY, terrain.heightAt(mx, mz) + 56) : minY;
      const topY = my - 40;
      if (topY > floorY) {
        this.scanTidalSaddleColumn(
          out,
          mx,
          mz,
          floorY,
          topY,
          floorY,
          R,
          surfG,
          maxTotalMag,
          hasPrefer,
          prefX,
          prefY,
          prefZ,
          prevFound,
          prevX,
          prevY,
          prevZ
        );
      }
    }

    // 2. Scan directly beneath each individual moon for crisp single-moon L1 micro-G pockets
    for (let i = 0; i < n; i++) {
      const b = this.bodies[i];
      const floorY = terrain ? Math.max(minY, terrain.heightAt(b.pos.x, b.pos.z) + 56) : minY;
      const topY = b.pos.y - b.radius - 28;
      const botY = Math.max(floorY, b.pos.y - b.periapsisShellRadius * 1.65);
      if (topY <= botY) continue;
      this.scanTidalSaddleColumn(
        out,
        b.pos.x,
        b.pos.z,
        botY,
        topY,
        floorY,
        R,
        surfG,
        maxTotalMag,
        hasPrefer,
        prefX,
        prefY,
        prefZ,
        prevFound,
        prevX,
        prevY,
        prevZ
      );
    }

    if (!out.found) {
      out.localG = surfG / STANDARD_GRAVITY;
    }
    return out;
  }

  // Zero-GC scratch fields for per-column 2-pass L1 root refinement
  private _colFound = false;
  private _colY = 0;
  private _colFactor = 0;
  private _colLocalG = Number.POSITIVE_INFINITY;
  private _colBinary = 0;

  /**
   * Zero-GC 2-pass vertical column scanner: locks consistently onto the outer/lower flyable
   * L1 micro-G root (preventing upper/lower Plummer root oscillation) and refines it to < 1.5m.
   */
  private scanTidalSaddleColumn(
    out: TidalSaddleProbe,
    px: number,
    pz: number,
    botY: number,
    topY: number,
    minClearY: number,
    R: number,
    surfG: number,
    maxTotalMag: number,
    hasPrefer: boolean,
    prefX: number,
    prefY: number,
    prefZ: number,
    prevFound: boolean,
    prevX: number,
    prevY: number,
    prevZ: number
  ): void {
    this._colFound = false;
    this._colFactor = 0;
    this._colLocalG = Number.POSITIVE_INFINITY;
    this._colBinary = 0;

    const coarseSteps = 16;
    const coarseDz = (topY - botY) / coarseSteps;
    let enteredLowG = false;
    let prevLocalG = Number.POSITIVE_INFINITY;

    // Pass 1: Scan upward from botY to find the first (lowest/outer) L1 micro-G minimum
    for (let step = 0; step <= coarseSteps; step++) {
      const py = botY + coarseDz * step;
      const localG = this.evalTidalSaddleScalar(px, py, pz, minClearY, R, surfG, maxTotalMag);
      if (!Number.isFinite(localG)) continue;
      // Stop once we pass the first strong micro-G minimum and start climbing back up toward the upper Plummer root
      if (enteredLowG && localG > prevLocalG + 0.04) {
        break;
      }
      if (this._colFound && this._colFactor >= 0.75) {
        enteredLowG = true;
      }
      prevLocalG = localG;
    }

    if (!this._colFound) return;

    // Pass 2: Fine 8-step bracket refinement around the coarse minimum (< 1.5m vertical resolution)
    const refineLo = Math.max(botY, this._colY - coarseDz);
    const refineHi = Math.min(topY, this._colY + coarseDz);
    if (refineHi > refineLo + 0.1) {
      const fineDz = (refineHi - refineLo) / 8;
      for (let step = 0; step <= 8; step++) {
        this.evalTidalSaddleScalar(px, refineLo + fineDz * step, pz, minClearY, R, surfG, maxTotalMag);
      }
    }

    // Compare this column's refined root against the global best `out` with spatial hysteresis
    let isBetter = !out.found;
    if (!isBetter) {
      if (hasPrefer) {
        const bothStrong = this._colFactor >= 0.85 && out.factor >= 0.85;
        const closeFactor = Math.abs(this._colFactor - out.factor) <= 0.08;
        if (bothStrong || closeFactor) {
          let candDistSq =
            (px - prefX) * (px - prefX) +
            (this._colY - prefY) * (this._colY - prefY) +
            (pz - prefZ) * (pz - prefZ);
          let curDistSq =
            (out.x - prefX) * (out.x - prefX) +
            (out.y - prefY) * (out.y - prefY) +
            (out.z - prefZ) * (out.z - prefZ);
          if (prevFound) {
            const candPrevSq =
              (px - prevX) * (px - prevX) +
              (this._colY - prevY) * (this._colY - prevY) +
              (pz - prevZ) * (pz - prevZ);
            const curPrevSq =
              (out.x - prevX) * (out.x - prevX) +
              (out.y - prevY) * (out.y - prevY) +
              (out.z - prevZ) * (out.z - prevZ);
            // Sticky hysteresis (~28% distance advantage) prevents equal-distance chatter between moons
            if (candPrevSq < 85 * 85) candDistSq *= 0.52;
            if (curPrevSq < 85 * 85) curDistSq *= 0.52;
          }
          isBetter = candDistSq < curDistSq;
        } else {
          isBetter = this._colFactor > out.factor;
        }
      } else {
        isBetter =
          this._colFactor > out.factor + 1e-4 ||
          (Math.abs(this._colFactor - out.factor) <= 1e-4 && this._colLocalG < out.localG);
      }
    }

    if (isBetter) {
      out.found = true;
      out.x = px;
      out.y = this._colY;
      out.z = pz;
      out.factor = this._colFactor;
      out.localG = this._colLocalG;
      out.binaryStrength = this._colBinary;
    }
  }

  /** Zero-GC helper evaluating one candidate coordinate into column scratch fields; returns localG or NaN. */
  private evalTidalSaddleScalar(
    px: number,
    py: number,
    pz: number,
    minClearY: number,
    R: number,
    surfG: number,
    maxTotalMag: number
  ): number {
    if (py < minClearY) return Number.NaN;
    const n = this.bodies.length;
    const h = Math.max(0, py);
    const altRatio = R / (R + h);
    const gPlanet = surfG * altRatio * altRatio;
    let ax = 0;
    let ay = -gPlanet;
    let az = 0;
    let maxPull = 0;
    let secondPull = 0;

    for (let i = 0; i < n; i++) {
      const body = this.bodies[i];
      const dx = body.pos.x - px;
      const dy = body.pos.y - py;
      const dz = body.pos.z - pz;
      const r2 = dx * dx + dy * dy + dz * dz;
      const r = Math.sqrt(r2);
      // Reject points inside or grazing a moon's surface clearance
      if (r < body.radius + 26) return Number.NaN;
      const eps = Math.max(1, body.softeningRadius, body.radius * 1.15);
      const softDistSq = r2 + eps * eps;
      const softDist = Math.sqrt(softDistSq);
      const rawPull = (r * Math.max(0, body.mu)) / (softDistSq * softDist);
      const shellR = Math.max(body.radius * 1.5, body.periapsisShellRadius);
      const hillEnv = 1 - smoothstep(shellR * 1.55, shellR * 2.45, r);
      const isSing =
        body.id === 'chronos_79' || (body.appearance === 'singularity_gold' && body.id !== 'kepler_b');
      const maxBodyAccel = isSing ? 19.8 : 10.8;
      const pullMag = maxBodyAccel * Math.tanh(rawPull / maxBodyAccel) * hillEnv;
      if (r > 1e-6 && pullMag > 0) {
        const s = pullMag / r;
        ax += dx * s;
        ay += dy * s;
        az += dz * s;
      }
      if (pullMag > maxPull) {
        secondPull = maxPull;
        maxPull = pullMag;
      } else if (pullMag > secondPull) {
        secondPull = pullMag;
      }
    }

    const mag = Math.min(maxTotalMag, Math.hypot(ax, ay, az));
    const localG = mag / STANDARD_GRAVITY;
    const cancelRatio = maxPull > 0.35 ? clamp(1 - mag / Math.max(2.0, gPlanet), 0, 1) : 0;
    const factor = clamp((cancelRatio - 0.32) / 0.52, 0, 1);
    if (factor > 0.25) {
      const colBetter =
        !this._colFound ||
        factor > this._colFactor + 1e-4 ||
        (Math.abs(factor - this._colFactor) <= 1e-4 && localG < this._colLocalG);
      if (colBetter) {
        this._colFound = true;
        this._colY = py;
        this._colFactor = factor;
        this._colLocalG = localG;
        this._colBinary =
          secondPull > 0.35 ? clamp((secondPull / Math.max(1.5, gPlanet * 0.65)) * 1.15, 0, 1) : 0;
      }
    }
    return localG;
  }
}
