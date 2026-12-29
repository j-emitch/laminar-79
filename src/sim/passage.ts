import type { WrenchResult } from './aero';
import { adjacentChorusWorld, adjacentWorld, FLIGHT_WORLDS, flightOf, type FlightWorld } from './flightMastery';
import type { PlanetarySystemDef } from './gravity';
import { bodyAxes, clamp, smoothstep, vAdd, vAddScaled, vDot, vec3, vLen, vLerp, vScale, vSub, type Vec3 } from './math';
import type { AircraftState, ClimateSample, FlowSample } from './types';

export const SPACE_ALTITUDE = 1200;
export const PASSAGE_LENGTH = 900;
export const REGION_RADIUS = 6400;
// Keep assisted returns near three g even at full bank or an inverted ceiling pass.
const RETURN_ACCEL_LIMIT = 30; // m/s²
const STD_GRAVITY = 9.80665;
const REF_SCALE_HEIGHT = 8500;
const REF_SEA_LEVEL_DENSITY = 1.225;
const AUTO_LOCK_COS = Math.cos((12 * Math.PI) / 180); // ±12° deliberate non-circuit alignment window
const AUTO_LOCK_OMEGA_MAX = 0.04; // rad/s steady heading requirement
const AUTO_LOCK_DWELL_TICKS = 42; // ~0.35 s sustained steady alignment at 120 Hz
const CIRCUIT_ABORT_SUPPRESS_TICKS = 150; // ~1.25 s post-abort turn guard against accidental auto-lock

export interface WorldAtmosphereProfile {
  karmanAltitudeM: number;
  breakoutStartM: number;
  scaleHeightM: number;
  seaLevelDensity: number;
  surfaceGravity: number;
  maxQDynamicPressurePa: number;
}

export interface OrbitalDestinationBearing {
  world: FlightWorld;
  bearingRad: number; // 0 = North (-Z), +PI/2 = East (+X), PI = South (+Z), -PI/2 = West (-X)
  label: string;
  colorHex: number;
  ringColorHex: number;
  hasRings: boolean;
  isCircuitNorth: boolean;
  isCircuitSouth: boolean;
}

const WORLD_ORBITAL_VISUALS: Record<
  FlightWorld,
  { label: string; colorHex: number; ringColorHex: number; hasRings: boolean }
> = {
  calibration: { label: 'Aurelia', colorHex: 0xff9b54, ringColorHex: 0xffd166, hasRings: true },
  twin_mirrors: { label: 'Pelagia', colorHex: 0x48cae4, ringColorHex: 0xffd6f6, hasRings: true },
  roche_slingshot: { label: 'Orion', colorHex: 0x4cc9f0, ringColorHex: 0xffd166, hasRings: true },
  grand_harmonic: { label: 'Sahara', colorHex: 0xe6a15c, ringColorHex: 0xfff3c4, hasRings: true },
  velvet_shear: { label: 'Calypso', colorHex: 0x9b5de5, ringColorHex: 0x00f5d4, hasRings: true },
  vulcan_caldera: { label: 'Vulcan', colorHex: 0xff6a28, ringColorHex: 0xffa85c, hasRings: false },
  borealis_fjord: { label: 'Borealis', colorHex: 0x38f8b0, ringColorHex: 0x8ad8ff, hasRings: true },
  free_flight: { label: 'Gaia', colorHex: 0x5cc48e, ringColorHex: 0xb5d9eb, hasRings: true },
};

const NON_CIRCUIT_BEARINGS = [0.72, Math.PI / 2, 2.38, -0.72, -Math.PI / 2] as const;

/** Compute planet-specific Karman interface, breakout band, and Max-Q structural load reference.
 * On Aurelia-79 baseline (9.80665 m/s², 8500 m, 1.225 kg/m³), returns EXACTLY 1200 m / 760 m. */
export function computeWorldAtmosphereProfile(system: PlanetarySystemDef): WorldAtmosphereProfile {
  const g =
    Number.isFinite(system.surfaceGravity) && system.surfaceGravity > 0
      ? system.surfaceGravity
      : STD_GRAVITY;
  const scaleHeightM =
    Number.isFinite(system.atmosphereScaleHeight) && system.atmosphereScaleHeight > 0
      ? system.atmosphereScaleHeight
      : REF_SCALE_HEIGHT;
  const seaLevelDensity =
    Number.isFinite(system.seaLevelDensity) && system.seaLevelDensity > 0
      ? system.seaLevelDensity
      : REF_SEA_LEVEL_DENSITY;

  const isAureliaBaseline =
    g === STD_GRAVITY &&
    scaleHeightM === REF_SCALE_HEIGHT &&
    seaLevelDensity === REF_SEA_LEVEL_DENSITY;

  const karmanRaw =
    SPACE_ALTITUDE +
    380 * (g / STD_GRAVITY - 1) +
    160 * (seaLevelDensity / REF_SEA_LEVEL_DENSITY - 1) +
    210 * (scaleHeightM / REF_SCALE_HEIGHT - 1);

  const karmanAltitudeM = isAureliaBaseline
    ? SPACE_ALTITUDE
    : Math.round(clamp(karmanRaw, 920, 1580));
  const breakoutStartM =
    karmanAltitudeM === SPACE_ALTITUDE
      ? 760
      : Math.round(clamp(karmanAltitudeM * (760 / SPACE_ALTITUDE), 580, 1080));
  const maxQDynamicPressurePa = Math.round(
    14500 *
      Math.pow(g / STD_GRAVITY, 0.35) *
      Math.pow(seaLevelDensity / REF_SEA_LEVEL_DENSITY, 0.25)
  );

  return {
    karmanAltitudeM,
    breakoutStartM,
    scaleHeightM,
    seaLevelDensity,
    surfaceGravity: g,
    maxQDynamicPressurePa,
  };
}

const ORBITAL_DESTINATIONS_CACHE = new Map<FlightWorld, readonly OrbitalDestinationBearing[]>();

/** Return the 7 orbital destination bearings relative to `current`.
 * `adjacentWorld(current, +1)` sits strictly at North (0 rad), `adjacentWorld(current, -1)` at South (PI rad).
 * Results are cached per world in a module-level Map so 120 Hz callers allocate zero arrays or objects. */
export function getOrbitalDestinations(current: FlightWorld): OrbitalDestinationBearing[] {
  const cached = ORBITAL_DESTINATIONS_CACHE.get(current);
  if (cached) return cached as OrbitalDestinationBearing[];

  const northWorld = adjacentWorld(current, +1);
  const southWorld = adjacentWorld(current, -1);
  const count = FLIGHT_WORLDS.length;
  const startIdx = FLIGHT_WORLDS.indexOf(current);
  const out: OrbitalDestinationBearing[] = [
    Object.freeze({
      world: northWorld,
      bearingRad: 0,
      ...WORLD_ORBITAL_VISUALS[northWorld],
      isCircuitNorth: true,
      isCircuitSouth: false,
    }),
    Object.freeze({
      world: southWorld,
      bearingRad: Math.PI,
      ...WORLD_ORBITAL_VISUALS[southWorld],
      isCircuitNorth: false,
      isCircuitSouth: true,
    }),
  ];
  let nonCircuitIdx = 0;
  for (let offset = 2; offset < count - 1; offset++) {
    const world = FLIGHT_WORLDS[(startIdx + offset) % count];
    out.push(
      Object.freeze({
        world,
        bearingRad: NON_CIRCUIT_BEARINGS[nonCircuitIdx++],
        ...WORLD_ORBITAL_VISUALS[world],
        isCircuitNorth: false,
        isCircuitSouth: false,
      })
    );
  }
  const frozen = Object.freeze(out);
  ORBITAL_DESTINATIONS_CACHE.set(current, frozen);
  return frozen as OrbitalDestinationBearing[];
}

export function spaceBlendForWorld(y: number, profile: WorldAtmosphereProfile): number {
  return smoothstep(profile.breakoutStartM, profile.karmanAltitudeM, y);
}

/** Centred translation stick, vertical acceleration in m/s². */
export function verticalTrim(rate: number): number {
  return -clamp(rate * 1.4, -12, 12);
}

export function spaceBlend(y: number): number {
  return smoothstep(760, SPACE_ALTITUDE, y);
}

export type AtmosphereLayer = 'TROPOSPHERE' | 'STRATOSPHERE' | 'MESOSPHERE' | 'EXOSPHERE';

export type EntryCorridorStatus = 'OPTIMAL' | 'STEEP' | 'SHALLOW';

/** Classify flight altitude into planet-relative atmospheric strata against `profile.karmanAltitudeM`. */
export function classifyAtmosphereLayer(
  y: number,
  profile: WorldAtmosphereProfile
): AtmosphereLayer {
  const safeY = Number.isFinite(y) ? Math.max(0, y) : 0;
  const karman =
    Number.isFinite(profile.karmanAltitudeM) && profile.karmanAltitudeM > 0
      ? profile.karmanAltitudeM
      : SPACE_ALTITUDE;
  if (safeY < 0.38 * karman) return 'TROPOSPHERE';
  if (safeY < 0.70 * karman) return 'STRATOSPHERE';
  if (safeY < karman) return 'MESOSPHERE';
  return 'EXOSPHERE';
}

/** Evaluate atmospheric re-entry corridor steepness from sink rate, speed, and thermal load. */
export function evaluateEntryCorridor(
  verticalSpeed: number,
  speed: number,
  reentryHeat: number
): EntryCorridorStatus {
  const safeVy = Number.isFinite(verticalSpeed) ? verticalSpeed : 0;
  const safeV = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  const safeHeat = Number.isFinite(reentryHeat) ? clamp(reentryHeat, 0, 1) : 0;
  if (safeVy < -42 || (safeHeat > 0.58 && safeVy < -20)) return 'STEEP';
  if (safeVy > -8 && safeV > 55) return 'SHALLOW';
  return 'OPTIMAL';
}

/** Estimate planet-specific delta-V (m/s) still required to climb to `profile.karmanAltitudeM`.
 * Returns 0 once `y >= profile.karmanAltitudeM`, scales upward with heavy surface gravity and
 * atmospheric density, and credits upward kinetic energy `0.5 * max(0, vy)^2` directly. */
export function computeBreakoutDeltaVRemaining(
  y: number,
  speed: number,
  verticalSpeed: number,
  profile: WorldAtmosphereProfile
): number {
  const safeY = Number.isFinite(y) ? Math.max(0, y) : 0;
  const karman =
    Number.isFinite(profile.karmanAltitudeM) && profile.karmanAltitudeM > 0
      ? profile.karmanAltitudeM
      : SPACE_ALTITUDE;
  if (safeY >= karman) return 0;

  const g =
    Number.isFinite(profile.surfaceGravity) && profile.surfaceGravity > 0
      ? profile.surfaceGravity
      : STD_GRAVITY;
  const rho0 =
    Number.isFinite(profile.seaLevelDensity) && profile.seaLevelDensity > 0
      ? profile.seaLevelDensity
      : REF_SEA_LEVEL_DENSITY;
  const safeV = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  const vyUp = Number.isFinite(verticalSpeed) ? Math.max(0, verticalSpeed) : 0;

  const remainingAlt = karman - safeY;
  const potEnergy = g * remainingAlt;
  const upwardKe = 0.5 * vyUp * vyUp;
  // Cap zoom-climb transfer from horizontal speed so level flight below Karman still reports positive ΔV
  const excessHorizV2 = Math.max(0, safeV * safeV - vyUp * vyUp);
  const zoomCredit = Math.min(potEnergy * 0.22, 0.08 * excessHorizV2);
  const remainingEnergy = Math.max(0, potEnergy - upwardKe - zoomCredit);
  if (remainingEnergy <= 0) return 0;

  const atmoDragFactor =
    1 + 0.12 * clamp(rho0 / REF_SEA_LEVEL_DENSITY, 0.5, 1.5) * (remainingAlt / karman);
  return Math.sqrt(2 * remainingEnergy) * atmoDragFactor;
}

export interface MaxQReentryResult {
  maxQFactor: number;
  reentryHeatFactor: number;
  karmanFraction: number;
}

/** Evaluate normalized Max-Q structural load, aerothermal reentry heating, and Karman altitude fraction.
 * When `out` is provided, writes directly into it with zero heap allocations. */
export function computeMaxQAndReentry(
  y: number,
  speed: number,
  verticalSpeed: number,
  density: number,
  profile: WorldAtmosphereProfile,
  out?: MaxQReentryResult,
  isChorus = false
): MaxQReentryResult {
  const safeY = Number.isFinite(y) ? Math.max(0, y) : 0;
  const safeV = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  const safeVy = Number.isFinite(verticalSpeed) ? verticalSpeed : 0;
  const safeRho = Number.isFinite(density) ? Math.max(0, density) : 0;
  const karman = Math.max(200, profile.karmanAltitudeM);
  const karmanFraction = clamp(safeY / karman, 0, 2);
  if (safeRho <= 1e-4) {
    if (out) {
      out.maxQFactor = 0;
      out.reentryHeatFactor = 0;
      out.karmanFraction = karmanFraction;
      return out;
    }
    return { maxQFactor: 0, reentryHeatFactor: 0, karmanFraction };
  }

  const q = 0.5 * safeRho * safeV * safeV;
  const maxQFactor = clamp(q / Math.max(1000, profile.maxQDynamicPressurePa), 0, 1);

  let reentryHeatFactor = 0;
  if (!isChorus) {
    const interfaceBand =
      smoothstep(profile.breakoutStartM * 0.52, profile.breakoutStartM * 0.95, safeY) *
      (1 - smoothstep(karman * 1.02, karman * 1.55, safeY));
    const steepPlungeBoost = 1 + 0.35 * smoothstep(36, 52, -safeVy);
    const descentHeat =
      smoothstep(8, 52, -safeVy) *
      steepPlungeBoost *
      smoothstep(65, 165, safeV) *
      clamp(safeRho / Math.max(0.15, profile.seaLevelDensity * 0.55), 0, 1.4);
    const ascentHeat =
      smoothstep(140, 220, safeV) *
      smoothstep(0.35, 0.85, karmanFraction) *
      clamp(safeRho / Math.max(0.15, profile.seaLevelDensity * 0.7), 0, 1) *
      0.55;
    // Gentle high-speed shallow-entry compression term so solo SHALLOW descents
    // and pull-out vertex arcs (-8 < vy < 3.5, speed >= 110, karmanFrac >= 0.55)
    // reach >= 0.10 heat and hold Apollo skip-rebound cushion without crossing
    // the 0.42 VHF blackout gate.
    const shallowCompressionHeat =
      karmanFraction >= 0.55 && safeV >= 110 && safeVy < 3.5
        ? 0.34 *
          (0.55 + 0.45 * smoothstep(0.55, 0.72, karmanFraction)) *
          (0.55 + 0.45 * smoothstep(110, 195, safeV)) *
          (1 - smoothstep(0.0, 3.5, safeVy)) *
          (1 - smoothstep(10, 20, -safeVy)) *
          clamp(safeRho / Math.max(0.08, profile.seaLevelDensity * 0.18), 0, 1.0)
        : 0;
    reentryHeatFactor = clamp(
      Math.max(descentHeat + ascentHeat, shallowCompressionHeat) * interfaceBand,
      0,
      1
    );
  }

  if (out) {
    out.maxQFactor = maxQFactor;
    out.reentryHeatFactor = reentryHeatFactor;
    out.karmanFraction = karmanFraction;
    return out;
  }
  return { maxQFactor, reentryHeatFactor, karmanFraction };
}

export function thinAtmosphere(flow: FlowSample, blend: number): void {
  flow.density *= 1 - blend;
  flow.velocity = vScale(flow.velocity, 1 - blend);
  const air = 1 - blend;
  flow.turbulence *= air;
  flow.shearDeltaU *= air;
  flow.shearProximity *= air;
  flow.thermalUpdraft *= air;
  flow.wakeCoreHazard *= air;
  flow.wakeUpwash *= air;
  if (flow.foreignWake) flow.foreignWake = vScale(flow.foreignWake, air);
  flow.ridgeLift = (flow.ridgeLift ?? 0) * air;
  flow.leeSink = (flow.leeSink ?? 0) * air;
  flow.venturiBoost = (flow.venturiBoost ?? 0) * air;
  flow.rotorTurbulence = (flow.rotorTurbulence ?? 0) * air;
}

export function thinClimate(sample: ClimateSample, blend: number): void {
  const air = 1 - blend;
  sample.airDensityKgM3 *= air;
  sample.humidity *= air;
  sample.frostOnGlass *= air;
  sample.rainOnGlass *= air;
  sample.mistOnGlass *= air;
  sample.seaSprayOnGlass *= air;
  sample.dustOnGlass *= air;
  sample.inCloudFactor *= air;
  sample.waterfallProximity *= air;
}

/** Powered vectoring damps slip and supports weight. At idle the trajectory is ballistic. */
export function cruiseJets(
  vel: Vec3,
  forward: Vec3,
  thrust: number,
  gravity: number,
  gravityDriveScale = 1.0
): Vec3 {
  const power = Math.min(1, thrust * 2);
  const along = vDot(forward, vel);
  const slip = vSub(vel, vScale(forward, along));
  const jets = vScale(slip, -power * Math.min(0.95, 46 / Math.max(1, vLen(slip))));
  jets.y += gravity * power;
  return vAddScaled(jets, forward, thrust * 14 * gravityDriveScale * clamp((165 - along) / 60, 0, 1));
}

/** Body-axis nozzle limits and the simultaneous translation budget.
 * Keep the approach plot and the live force calculation on one manifold. */
export function translationJets(axes: ReturnType<typeof bodyAxes>, rcs: Vec3, rate: number, player: boolean): Vec3 {
  const { right, up, forward } = axes;
  const lateral = vScale(right, 12 * clamp(rcs.x, -1, 1));
  const transverse = vAddScaled(lateral, up, 12 * clamp(rcs.y, -1, 1));
  const jets = vAddScaled(transverse, forward, 16 * clamp(rcs.z, -1, 1));
  if (!rcs.y && player) jets.y += verticalTrim(rate);
  const cap = player ? 18 : 15;
  return vScale(jets, Math.min(1, cap / Math.max(1, vLen(jets))));
}

/** Blend from aerodynamic authority to rate-controlled jets. Gravity stays live.
 * Apply to the wrench so physiology sees the actual thrust, including lateral corrections. */
export function vectorInSpace(
  craft: AircraftState,
  wrench: WrenchResult,
  blend: number,
  gravity: number,
  profile?: WorldAtmosphereProfile,
  rcs?: Vec3
): void {
  const { controls, inertia, omega, vel, mass } = craft;
  const axes = bodyAxes(craft.quat);
  let jets: Vec3;
  if (rcs && !craft.decohered) {
    // Translation manifold. Dedicated thrusters replace thrust vectoring. Trim
    // supports the local planet and arrests vertical drift when the rocker
    // centres. Tangential motion and differential lunar gravity remain free.
    jets = translationJets(axes, rcs, vel.y, craft.isPlayer);
    jets.y += gravity;
  } else {
    // Low-g worlds reward slingshot escapes while heavier worlds demand more climb delta-V
    const gravityDriveScale =
      profile && !craft.flight?.chorus
        ? clamp(Math.sqrt(STD_GRAVITY / Math.max(2.0, profile.surfaceGravity)), 0.82, 1.28)
        : 1.0;
    const thrust = controls.throttle + (craft._propulsion?.boostThrustFraction ?? 0);
    jets = cruiseJets(vel, axes.forward, craft.decohered ? 0 : thrust, gravity, gravityDriveScale);
  }
  const powered = vScale(jets, mass);
  // At full vacuum all translational forces come from the thrusters. Avoid
  // leaving a small residual from cancelling two different atmospheric loads.
  wrench.forceWorld = blend === 1 ? powered : vLerp(wrench.forceWorld, powered, blend);
  wrench.poweredWorld = blend === 1 ? powered : vLerp(wrench.poweredWorld, powered, blend);
  if (wrench.stripPower) wrench.stripPower.exposure *= 1 - blend;
  wrench.liftTotal *= 1 - blend;
  wrench.dragTotal *= 1 - blend;
  if (blend === 1) wrench.sculptRingTriggered = false;
  const torque = vec3(
    (controls.pitch * 0.64 - omega.x) * inertia.x * 5,
    (-controls.yaw * 0.72 - omega.y) * inertia.y * 5,
    (-controls.roll * 1.25 - omega.z) * inertia.z * 5
  );
  wrench.torqueBody = vLerp(wrench.torqueBody, torque, blend);
}

/** Project the approach through the central basin. Shallow descents need
 * more runway, but must still start inside the covered landscape. */
export function approachPosition(height: number, vel: Vec3): Vec3 {
  const lead = Math.min(3100 / Math.max(1, Math.hypot(vel.x, vel.z)),
    Math.max(6, (height - 500) / Math.max(1, -vel.y)));
  return vec3(-vel.x * lead, height, -vel.z * lead);
}

/** A soft ceiling is a post-position constraint. Apply the correction
 * after drifting, so the current tick moves on its uncorrected velocity. */
export function applyCeilingReturn(height: number, vel: Vec3, dt: number): void {
  if (height > 3200) {
    vel.y -= Math.min(RETURN_ACCEL_LIMIT, (height - 3200) * 0.25 + Math.max(0, vel.y) * 0.65) * dt;
  }
}

/** Soft return inside an expanded landscape, with a hard guard for extreme speeds.
 * Return the velocity just before a hard impact so the seat can absorb it.
 * Space is unbounded horizontally. Re-enter over a covered approach. */
export function containRegion(
  craft: AircraftState,
  dt: number,
  karmanAltitudeM = SPACE_ALTITUDE,
  partner?: AircraftState
): Vec3 | undefined {
  const { pos, vel } = craft;
  const karman = Number.isFinite(karmanAltitudeM) && karmanAltitudeM > 200 ? karmanAltitudeM : SPACE_ALTITUDE;
  applyCeilingReturn(pos.y, vel, dt);
  if (pos.y >= karman) return;
  const radius = Math.hypot(pos.x, pos.z);
  const brakeRadius = REGION_RADIUS - 500;
  // Allow time to descend and turn before reaching the rim, even when the
  // crossing itself falls inside the grid with high outward momentum.
  if (craft.prevPos.y >= karman && (radius > brakeRadius ||
      Math.hypot(pos.x + vel.x * 12, pos.z + vel.z * 12) > brakeRadius)) {
    // Aborting a distant orbit is a change of coordinates, just like an
    // arrival. Rebase under the opaque sky before testing atmospheric walls.
    craft.pos = approachPosition(pos.y, vel);
    if (partner && partner.pos.y > 1000) {
      // Keep a descending pair in one local frame. Never move an aircraft
      // already flying among the terrain to rescue a diverging orbit.
      const shift = vSub(craft.pos, pos);
      partner.pos = vAdd(partner.pos, shift);
      partner.prevPos = vAdd(partner.prevPos, shift);
      partner._prevLeftTip = partner._prevRightTip = null;
    }
    craft.prevPos = { ...craft.pos };
    craft._prevLeftTip = craft._prevRightTip = null;
    return;
  }
  if (radius === 0) return;
  const x = pos.x / radius;
  const z = pos.z / radius;
  const outward = Math.max(0, vel.x * x + vel.z * z);
  // Reserve braking distance v²/(2a) for a powered run-out. Keep the last
  // 500 m for the existing spring and the hard guard for actual impacts.
  const remaining = REGION_RADIUS - radius;
  const stopping = outward * outward / (2 * 10);
  if (remaining >= Math.max(500, stopping)) return;
  const spring = Math.max(0, radius - brakeRadius) * 0.25 + outward * 0.65;
  const pull = radius >= brakeRadius ? spring : (stopping - remaining) * 0.4;
  const beforeImpact = radius >= REGION_RADIUS && outward > 0 ? { ...vel } : undefined;
  const brake = radius >= REGION_RADIUS ? outward : Math.min(RETURN_ACCEL_LIMIT, pull) * dt;
  vel.x -= x * brake;
  vel.z -= z * brake;
  if (radius >= REGION_RADIUS) {
    pos.x = x * REGION_RADIUS;
    pos.z = z * REGION_RADIUS;
    craft.prevPos = { ...pos };
  }
  return beforeImpact;
}

// The route indicator and the distance counter use the same bearing gate.
export function onPassageBearing(nose: Vec3): boolean {
  return Math.abs(nose.z) >= 0.55 && Math.abs(nose.x) <= Math.abs(nose.z);
}

/** North advances the circuit, south retraces it, and all other orbital worlds sit
 * at dedicated E/W bearings above the planet's Karman altitude. Count displacement, never time.
 * A pilot can break away right up to the descent. Arrival re-arms below the clouds. */
export class Passage {
  private meters = 0;
  private nonCircuitDwellTicks = 0;
  private nonCircuitCandidate: FlightWorld | null = null;
  private circuitAbortCooldownTicks = 0;
  // The disc stays on the entry bearing even if the pilot turns in vacuum.
  arrivalSign?: -1 | 1;
  arrivalBearingRad?: number;

  constructor(public inbound = false) {}

  restart(): void {
    this.inbound = false;
    this.meters = 0;
    this.nonCircuitDwellTicks = 0;
    this.nonCircuitCandidate = null;
    this.circuitAbortCooldownTicks = 0;
  }

  private reset(f: ReturnType<typeof flightOf>, fromCircuitAbort = false): void {
    this.meters = 0;
    this.nonCircuitDwellTicks = 0;
    this.nonCircuitCandidate = null;
    if (fromCircuitAbort) {
      this.circuitAbortCooldownTicks = CIRCUIT_ABORT_SUPPRESS_TICKS;
    }
    f.destination = null;
    f.transit = 0;
    f.breakoutProgress = 0;
  }

  private progressFraction(): number {
    return this.meters >= PASSAGE_LENGTH ? 0.99 : Math.min(0.98, this.meters / PASSAGE_LENGTH);
  }

  step(player: AircraftState, profile?: WorldAtmosphereProfile): void {
    const f = flightOf(player);
    if (!f.expedition || f.transit === 1) return;
    if (this.circuitAbortCooldownTicks > 0) this.circuitAbortCooldownTicks -= 1;

    // Season II (Bring Chorus Home) routes strictly across the 6-world CHORUS_WORLDS ring
    // using the rescue rendezvous altitude thresholds (1200 m / 850 m re-arm).
    if (f.chorus) {
      if (f.world === 'roche_slingshot' && !f.chorus.joined) return;
      if (player.pos.y < 850) this.inbound = false;
      const nose = bodyAxes(player.quat).forward;
      const direction = nose.z < 0 ? 1 : -1;
      const destination = adjacentChorusWorld(f.world, direction);
      const progress = (player.prevPos.z - player.pos.z) * direction;
      if (
        this.inbound ||
        player.pos.y < SPACE_ALTITUDE ||
        player.decohered ||
        player.aero.glocActive ||
        !onPassageBearing(nose) ||
        (f.destination && f.destination !== destination)
      ) {
        this.reset(f);
        return;
      }
      if (progress <= 0 && !f.destination) return;
      f.destination = destination;
      this.meters = clamp(this.meters + progress, 0, PASSAGE_LENGTH);
      const frac = this.progressFraction();
      f.transit = frac;
      f.breakoutProgress = frac;
      if (this.meters >= PASSAGE_LENGTH && progress > 0 && nose.y < -0.12 && player.vel.y < -6) {
        f.transit = 1;
        f.breakoutProgress = 1;
      }
      return;
    }

    const karman = profile?.karmanAltitudeM ?? SPACE_ALTITUDE;
    const rearmAlt = Math.round(karman * (850 / SPACE_ALTITUDE));
    if (player.pos.y < rearmAlt) this.inbound = false;
    if (this.inbound || player.pos.y < karman || player.decohered || player.aero.glocActive) {
      this.reset(f);
      return;
    }

    const nose = bodyAxes(player.quat).forward;
    const horizNoseLen = Math.hypot(nose.x, nose.z);
    const nx = horizNoseLen > 1e-4 ? nose.x / horizNoseLen : 0;
    const nz = horizNoseLen > 1e-4 ? nose.z / horizNoseLen : -1;
    const dx = player.pos.x - player.prevPos.x;
    const dz = player.pos.z - player.prevPos.z;

    const destinations = getOrbitalDestinations(f.world);
    const northWorld = destinations[0].world;
    const southWorld = destinations[1].world;
    const targeted =
      f.targetWorld && f.targetWorld !== f.world
        ? destinations.find((d) => d.world === f.targetWorld)
        : undefined;

    // 1. Explicit targetWorld locked by pilot ([ / ] selector) — track displacement along that bearing
    if (targeted) {
      const bx = Math.sin(targeted.bearingRad);
      const bz = -Math.cos(targeted.bearingRad);
      const dot = nx * bx + nz * bz;
      const isCircuit = targeted.isCircuitNorth || targeted.isCircuitSouth;
      const aligned = isCircuit
        ? Math.abs(nose.z) >= 0.55 && Math.abs(nose.x) <= Math.abs(nose.z) && dot > 0
        : dot >= 0.72 && horizNoseLen >= 0.45;
      if (!aligned || (f.destination && f.destination !== targeted.world)) {
        this.reset(f);
        return;
      }
      const progress = dx * bx + dz * bz;
      if (progress <= 0 && !f.destination) return;
      f.destination = targeted.world;
      this.meters = clamp(this.meters + progress, 0, PASSAGE_LENGTH);
      const frac = this.progressFraction();
      f.transit = frac;
      f.breakoutProgress = frac;
      if (this.meters >= PASSAGE_LENGTH && progress > 0 && nose.y < -0.12 && player.vel.y < -6) {
        f.transit = 1;
        f.breakoutProgress = 1;
      }
      return;
    }

    // 2. Active non-circuit auto-locked passage stays locked while aligned within ~44° (dot >= 0.72)
    //    and not pitching down to abort before reaching PASSAGE_LENGTH
    if (f.destination && f.destination !== northWorld && f.destination !== southWorld) {
      const locked = destinations.find((d) => d.world === f.destination);
      const stillLevelOrReady = this.meters >= PASSAGE_LENGTH || nose.y >= -0.22;
      if (locked && stillLevelOrReady) {
        const bx = Math.sin(locked.bearingRad);
        const bz = -Math.cos(locked.bearingRad);
        const dot = nx * bx + nz * bz;
        if (dot >= 0.72 && horizNoseLen >= 0.45) {
          const progress = dx * bx + dz * bz;
          this.meters = clamp(this.meters + progress, 0, PASSAGE_LENGTH);
          const frac = this.progressFraction();
          f.transit = frac;
          f.breakoutProgress = frac;
          if (this.meters >= PASSAGE_LENGTH && progress > 0 && nose.y < -0.12 && player.vel.y < -6) {
            f.transit = 1;
            f.breakoutProgress = 1;
          }
          return;
        }
      }
      this.reset(f);
      return;
    }

    // 3. Check exact ±12° non-circuit beacon auto-lock FIRST before falling back to N/S circuit cone,
    //    only after steady level alignment and when not in circuit-abort cooldown. Allows superseding
    //    an active N/S circuit lock so turning directly to NE/NW/SE locks the target world cleanly.
    const isCircuitLocked =
      f.destination === northWorld || f.destination === southWorld;
    if (
      (!f.destination || isCircuitLocked) &&
      this.circuitAbortCooldownTicks <= 0 &&
      horizNoseLen >= 0.55 &&
      Math.abs(player.omega.y) < AUTO_LOCK_OMEGA_MAX &&
      nose.y >= -0.22
    ) {
      let best: OrbitalDestinationBearing | undefined;
      let bestDot = AUTO_LOCK_COS;
      for (let i = 2; i < destinations.length; i++) {
        const d = destinations[i];
        const dot = nx * Math.sin(d.bearingRad) + nz * -Math.cos(d.bearingRad);
        if (dot > bestDot) {
          bestDot = dot;
          best = d;
        }
      }
      if (best) {
        if (this.nonCircuitCandidate === best.world) {
          this.nonCircuitDwellTicks += 1;
        } else {
          this.nonCircuitCandidate = best.world;
          this.nonCircuitDwellTicks = 1;
        }
        if (this.nonCircuitDwellTicks >= AUTO_LOCK_DWELL_TICKS) {
          const progress = dx * Math.sin(best.bearingRad) + dz * -Math.cos(best.bearingRad);
          if (progress > 0) {
            f.destination = best.world;
            this.meters = clamp(progress, 0, PASSAGE_LENGTH);
            const frac = this.progressFraction();
            f.transit = frac;
            f.breakoutProgress = frac;
            this.nonCircuitDwellTicks = 0;
            this.nonCircuitCandidate = null;
          }
        }
        return;
      }
    }
    this.nonCircuitDwellTicks = 0;
    this.nonCircuitCandidate = null;

    // 4. Default North / South circuit passage: acquire within ±26° (keeps NE/SE/NW non-circuit worlds clear),
    //    hold active lock within ±45° (preserves returnFlight & late-breakaway > 0.85; Step 3 ±12° dwell supersedes cleanly)
    const direction = nose.z < 0 ? 1 : -1;
    const circuitDest = adjacentWorld(f.world, direction);
    const holdingCircuit = f.destination === circuitDest;
    const circuitMaxTan = holdingCircuit ? 1.0 : 0.49;
    const circuitAligned = Math.abs(nose.z) >= 0.55 && Math.abs(nose.x) <= Math.abs(nose.z) * circuitMaxTan;
    if (circuitAligned) {
      const progress = (player.prevPos.z - player.pos.z) * direction;
      if (f.destination && f.destination !== circuitDest) {
        this.reset(f);
        return;
      }
      if (progress <= 0 && !f.destination) return;
      f.destination = circuitDest;
      this.meters = clamp(this.meters + progress, 0, PASSAGE_LENGTH);
      const frac = this.progressFraction();
      f.transit = frac;
      f.breakoutProgress = frac;
      if (this.meters >= PASSAGE_LENGTH && progress > 0 && nose.y < -0.12 && player.vel.y < -6) {
        f.transit = 1;
        f.breakoutProgress = 1;
      }
      return;
    }

    // 5. Turning off-axis from an active North/South passage aborts immediately
    if (f.destination) {
      this.reset(f, true);
      return;
    }
  }
}
