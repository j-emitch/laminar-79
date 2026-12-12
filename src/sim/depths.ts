import { STANDARD_GRAVITY } from './gravity';
import { surfaceAt, type SwellSample } from './swell';
import { flightOf } from './flightMastery';
import { bodyAxes, smoothstep, vAddScaled, vCross, vDot, vScale, vec3, vLerp, vNorm, vSub, type Vec3 } from './math';
import { groundProximity, type TerrainBiomeId, type TerrainField, type TerrainSample } from './terrain';
import type { AircraftState, FlowSample } from './types';

export const VENT = { x: 0, z: 100, radius: 47 };
export const HULL_CLEARANCE = 2.8;
export const ROCK_RESTITUTION = 0.35;
const MIN_COLUMN = 12;

/** Hydrostatic gauge pressure, excluding atmospheric pressure. Depth is
 * measured below the moving interface. Use seawater density in t/m³. */
export function gaugePressureKPa(depthM: number, localG: number) {
  return Math.round(1.025 * STANDARD_GRAVITY * localG * Math.max(0, depthM));
}

/** Keep the scope's 35 m range cells, but report the highest actual return in
 * each of its five warning cells. A reef can be narrower than a single hull.
 * Follow ground track, including slip and current, across both tips and keel. */
export function seabedProfile(terrain: TerrainField, craft: AircraftState, forward: Vec3) {
  const { pos, vel, wingspan } = craft;
  const speed = Math.hypot(vel.x, vel.z);
  const track = speed > 1 ? vel : forward;
  const len = Math.max(1e-6, Math.hypot(track.x, track.z));
  const dx = track.x / len, dz = track.z / len;
  const sx = -dz * wingspan * 0.5, sz = dx * wingspan * 0.5;
  const profile = terrain.sampleForwardProfile(pos, track, 24, 35, true);
  for (let i = 0; i < 5; i++) {
    const start = 35 * i, end = start + 35;
    let peak = -Infinity, range = start, side = 0;
    for (let offset = -1; offset <= 1; offset++) {
      const x = pos.x + offset * sx, z = pos.z + offset * sz;
      for (let d = start; d <= end; d += 2.5) {
        const h = terrain.heightAt(x + d * dx, z + d * dz);
        if (h > peak) { peak = h; range = d; side = offset; }
      }
    }
    // Refine only the strongest return so a moving scan doesn't flicker
    // across a sharp crest or pay for sub-metre spacing in open water.
    const x = pos.x + side * sx, z = pos.z + side * sz;
    for (let d = Math.max(start, range - 2.25); d <= Math.min(end, range + 2.25); d += 0.25) {
      peak = Math.max(peak, terrain.heightAt(x + d * dx, z + d * dz));
    }
    profile[i] = peak - pos.y;
  }
  return profile;
}

/** The bed echo is relative to the hull centre, but the keel strikes first.
 * A 12 m amber reading is advisory. Reserve the pull-up for a real threat. */
export function seabedWarning(
  clearance: number, climb: number, profile?: readonly number[], recoveryAccel = 0
): boolean {
  // Project one second of sink. During an observed pull-out, credit only
  // half the measured deceleration, capped at a quarter of current sink.
  const sink = Math.max(0, -climb);
  const projected = sink - 0.25 * Math.min(sink, Math.max(0, recoveryAccel));
  if (clearance < 2 * HULL_CLEARANCE || clearance - HULL_CLEARANCE <= projected) return true;
  if (profile) {
    for (let i = 0; i < 5 && i < profile.length; i++) {
      if (profile[i] >= -HULL_CLEARANCE) return true;
    }
  }
  return false;
}

export const TIDE = { radiansPerSecond: 0.48, radiansPerMetre: 0.024 };

/** One field for transport, vent lift and drifting particles. Velocities in m/s. */
export function waterCurrent(biome: TerrainBiomeId, pos: Vec3, time: number) {
  return currentAtTide(biome, pos, Math.sin(time * TIDE.radiansPerSecond + pos.z * TIDE.radiansPerMetre));
}

/** Linear in tide so rooted plants can cache the local mean and amplitude. */
export function currentAtTide(biome: TerrainBiomeId, pos: Vec3, tide: number) {
  const { x, z } = pos;
  if (biome === 'saturnia_spires') {
    const jet = (1 - smoothstep(14, 62, Math.abs(x))) * smoothstep(40, 140, z)
      * (1 - smoothstep(365, 490, z));
    const plume = 1 - smoothstep(6, VENT.radius, Math.hypot(x - VENT.x, z - VENT.z));
    return vec3(1.45 * tide, 12 * plume + 0.32 * tide, -2 - 9 * jet);
  }
  if (biome === 'calypso_canyon') return vec3(2 * tide, 0.45 * tide, 5 + tide);
  if (biome === 'orrery_lab') return vec3(-4 + tide, -0.32 * tide, 1.8 * tide);
  return vec3(0.7 * tide, 0.12 * tide, -1);
}

/** Mix ambient velocity for instruments. The air model still uses air density, never seawater. */
export function sampleImmersion(craft: AircraftState, terrain: TerrainField, flow: FlowSample, time: number) {
  if (craft.flight?.medium === 'air' || !craft.flight) return null;
  const sea = surfaceAt(terrain, craft.pos.x, craft.pos.z, time);
  const depth = sea.height - craft.pos.y;
  const fraction = smoothstep(-HULL_CLEARANCE, 2, depth);
  const mean = waterCurrent(terrain.config.biome, craft.pos, time);
  // Deep-water orbital motion decays with depth over the dominant wavelength.
  const current = vAddScaled(mean, sea.velocity, Math.exp(-Math.max(0, depth) * (2 * Math.PI / 122)));
  flow.velocity = vLerp(flow.velocity, current, fraction);
  flow.terrainAgl = craft.flight.bottomClearanceM ?? flow.terrainAgl;
  const air = 1 - fraction;
  flow.ridgeLift = (flow.ridgeLift ?? 0) * air;
  flow.leeSink = (flow.leeSink ?? 0) * air;
  flow.venturiBoost = (flow.venturiBoost ?? 0) * air;
  flow.rotorTurbulence = (flow.rotorTurbulence ?? 0) * air;
  flow.shearProximity *= air;
  flow.wakeUpwash *= air;
  flow.wakeCoreHazard *= air;
  flow.thermalUpdraft = flow.thermalUpdraft * air + Math.max(0, current.y) * fraction;
  return { fraction, current };
}

/** A narrow crest can pass completely under the keel between physics ticks.
 * Sweep only immersed hulls. Reuse the end sample and allocate no vectors
 * for a clear segment. Gaia's steep stacks need much finer spacing. */
export function seabedContact(terrain: TerrainField, from: Vec3, to: Vec3, endHeight: number) {
  const dx = to.x - from.x, dz = to.z - from.z, dy = to.y - from.y;
  const spacing = terrain.config.biome === 'orrery_lab' ? 0.025 : 0.2;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / spacing));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const bed = i === steps ? endHeight : terrain.heightAt(from.x + dx * t, from.z + dz * t);
    if (from.y + dy * t >= bed + HULL_CLEARANCE) continue;
    const safe = i === 1 ? from : vLerp(from, to, (i - 1) / steps);
    const inside = i === steps ? to : vLerp(from, to, t);
    // If the endpoint is already beyond a thin crest, don't carry the
    // remaining slide across the far side of the face.
    return resolveBedStrike(terrain, safe, inside, to.y >= endHeight + HULL_CLEARANCE ? inside : to);
  }
  return null;
}

function resolveBedStrike(terrain: TerrainField, safe: Vec3, inside: Vec3, to: Vec3) {
  for (let i = 0; i < 12; i++) {
    const mid = vLerp(safe, inside, 0.5);
    if (mid.y >= terrain.heightAt(mid.x, mid.z) + HULL_CLEARANCE) safe = mid;
    else inside = mid;
  }
  // TerrainSample smooths slopes over 4 m for airflow. On a narrower ledge
  // that normal can point into the wall and pin a sliding hull in place.
  const { x, z } = safe;
  const d = 0.02;
  const normal = vNorm(vec3(
    terrain.heightAt(x - d, z) - terrain.heightAt(x + d, z),
    2 * d,
    terrain.heightAt(x, z - d) - terrain.heightAt(x, z + d)
  ));
  // Carry the tangential part of the remaining step along the face. At a
  // concave corner, keep the safe point but still permit an upward escape.
  const inward = Math.min(0, vDot(vSub(to, safe), normal));
  const slide = vAddScaled(to, normal, -(1 + ROCK_RESTITUTION) * inward);
  const pos = slide.y >= terrain.heightAt(slide.x, slide.z) + HULL_CLEARANCE
    ? slide : vec3(safe.x, Math.max(safe.y, to.y), safe.z);
  return { pos, normal };
}

/** Decide at the planing plane, before resolving solid contact. A released key cannot start a dive. */
export function waterContact(craft: AircraftState, terrain: TerrainSample, diveHeld: boolean, planing: boolean, sea?: SwellSample) {
  const flight = flightOf(craft);
  if (!terrain.overWater || flight.medium !== 'air' || terrain.agl >= HULL_CLEARANCE) return 'clear';
  const minSink = craft.tier === 'velvet_saucer' ? 1.5 : craft.tier === 'stardust' ? 3 : 2;
  // Require developed stick travel as well as the raw key: reject brief pulses
  // and the spring return after release without maintaining a second input timer.
  const committed = diveHeld && craft.controls.pitch < -0.38 && !craft.decohered;
  const inward = sea ? -vDot(vSub(craft.vel, sea.velocity), sea.normal) : -craft.vel.y;
  // Planing cancels most normal velocity on each contact. A pilot can
  // still pitch the bow into the face with enough forward flow over it.
  // Release the contact constraint, leaving all acceleration to the hull.
  let pushingThrough = false;
  if (committed && planing && craft.controls.pitch < -.8) {
    const bow = bodyAxes(craft.quat).forward;
    const surge = Math.max(0, vDot(sea ? vSub(craft.vel, sea.velocity) : craft.vel, bow));
    const incidence = sea ? -vDot(bow, sea.normal) : -bow.y;
    pushingThrough = craft.vel.y < -1 || (inward > 0 && bow.y < -.04 && surge * incidence > minSink);
  }
  if (committed && ((inward > minSink && craft.vel.y < -1) || pushingThrough) && terrain.waterDepth >= MIN_COLUMN) {
    flight.medium = 'entering';
    return 'dive';
  }
  return 'skip';
}

/** Re-sample after rock or skip resolution. Never publish penetration or negative depth. */
export function publishDepth(craft: AircraftState, sample: TerrainSample) {
  const flight = flightOf(craft);
  // Once the whole hull clears the surface, a return needs fresh intent.
  // The engine separately waits for 4 m to rearm splash effects and damage.
  if (!sample.overWater || sample.agl >= HULL_CLEARANCE) flight.medium = 'air';
  if (flight.medium === 'air') {
    flight.depthM = 0;
    flight.bottomClearanceM = null;
    return;
  }
  flight.depthM = Math.max(0, -sample.agl);
  flight.bottomClearanceM = Math.max(0, craft.pos.y - sample.height);
  if (flight.depthM >= 2) flight.medium = 'submerged';
  else if (flight.medium === 'submerged' && flight.depthM < 0.9) flight.medium = 'breaching';
}

/** Update the post-step water readings without changing the solid bed datum. */
export function waveContact(field: TerrainField, pos: Vec3, sample: TerrainSample, time: number, wingspan = 12) {
  if (!sample.overWater) return;
  const sea = surfaceAt(field, pos.x, pos.z, time);
  sample.waterDepth = Math.max(0, sea.height - sample.height);
  sample.overWater = sample.waterDepth > .05;
  sample.agl = pos.y - (sample.overWater ? sea.height : sample.height);
  sample.groundEffectFactor = groundProximity(sample.agl, wingspan);
  return sea;
}

/** Resolve contact in the frame of the moving face. The normal impulse
 * redirects momentum, and wetted drag dissipates tangential relative speed.
 * Continuous planing damps the rebound and pays drag per second, not per tick. */
export function skim(craft: AircraftState, sea: SwellSample, planing: boolean, dt: number) {
  const relative = vSub(craft.vel, sea.velocity);
  const closing = -vDot(relative, sea.normal);
  craft.pos.y = sea.height + HULL_CLEARANCE;
  if (closing <= 0) return;
  const sol = craft.tier === 'sol_drifter', velvet = craft.tier === 'velvet_saucer';
  // Deploying the Drifter's flaps adds wetted area. Its broad shoes catch
  // the crest and trade more forward speed for a stronger, controlled hop.
  const flap = sol ? craft.controls.signature : 0;
  const incidence = smoothstep(1, 8, closing);
  let tangent = vAddScaled(relative, sea.normal, closing);
  // The Saucer can deflect the sheet of water to ride laterally. Rotate
  // momentum in the wave plane so the slide cannot create kinetic energy.
  const face = smoothstep(.02, .17, Math.hypot(sea.normal.x, sea.normal.z));
  if (velvet && face > 0) {
    const turn = craft.controls.yaw * face * Math.min(.135, .013 * closing);
    const across = vCross(tangent, sea.normal);
    tangent = vAddScaled(vScale(tangent, Math.cos(turn)), across, Math.sin(turn));
  }
  const speed = Math.hypot(tangent.x, tangent.y, tangent.z);
  // Shoes and flaps can redirect a sheet sliding along the hull. As the
  // impact steepens from about 22° to 38° the hull slams broadside instead.
  // Retain the original deep-impact restitution and drag in that limit.
  const slam = smoothstep(.4, .78, closing / Math.max(speed, .01));
  const bounce = sol ? .35 + (1 - slam) * (.07 + .21 * flap) : velvet ? .34 : .35;
  // A fast skimming keel redirects up to 2 m/s of tangential momentum.
  // Charge for the lift even at a glancing angle. Below planing speed the
  // hull settles to the surface without receiving an artificial kick.
  const lift = Math.min(2, .035 * speed) * (planing ? smoothstep(.4, 1.5, closing) : 1);
  const rebound = Math.max(lift, closing * bounce * incidence);
  const drag = planing ? dt * (sol ? .12 + flap * .39 : velvet ? .15 : .21)
    : sol ? .04 + (1 - slam) * (-.013 + flap * .049) : velvet ? .035 : .04;
  const loss = Math.max(0, rebound * rebound - closing * closing);
  const retention = Math.min(1 - drag, Math.sqrt(Math.max(0, 1 - loss / Math.max(1e-9, speed*speed))));
  craft.vel = vAddScaled(vAddScaled(sea.velocity, tangent, retention), sea.normal, rebound);
  if (!planing) craft.omega.x = Math.max(craft.omega.x, .32 * smoothstep(0, 30, speed));
  craft.omega.z *= 1 - .35 * incidence;
}
