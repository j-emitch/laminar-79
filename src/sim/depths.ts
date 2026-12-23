import { CRAFT_SPECS } from './craftSpecs';
import { flightOf } from './flightMastery';
import { smoothstep, vAddScaled, vDot, vec3, vLerp, vNorm, vSub, type Vec3 } from './math';
import type { TerrainBiomeId, TerrainField, TerrainSample } from './terrain';
import type { AircraftState, FlowSample } from './types';

export const VENT = { x: 0, z: 100, radius: 47 };
export const VULCAN_MOAT_VENT = { x: 10, z: -225, radius: 72 };
export const HULL_CLEARANCE = 2.8;
export const ROCK_RESTITUTION = 0.35;
const MIN_COLUMN = 12;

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
  const biomeId = biome as string;
  if (biomeId === 'saturnia_spires') {
    const jet = (1 - smoothstep(14, 62, Math.abs(x))) * smoothstep(40, 140, z)
      * (1 - smoothstep(365, 490, z));
    const plume = 1 - smoothstep(6, VENT.radius, Math.hypot(x - VENT.x, z - VENT.z));
    return vec3(1.45 * tide, 12 * plume + 0.32 * tide, -2 - 9 * jet);
  }
  if (biomeId === 'calypso_canyon') return vec3(2 * tide, 0.45 * tide, 5 + tide);
  if (biomeId === 'orrery_lab') return vec3(-4 + tide, -0.32 * tide, 1.8 * tide);
  if (biomeId === 'obsidian_caldera') {
    const distVent = Math.hypot(x - 10, z + 460);
    // Geothermal upwelling across the submerged crater-lake moat trench (r in [165, 310]),
    // keeping the dry central volcanic island cone (r < 155) strictly free of underwater plume lift.
    const moatPlume = smoothstep(155, 195, distVent) * (1 - smoothstep(285, 325, distVent));
    const hotspot = 1 - smoothstep(14, VULCAN_MOAT_VENT.radius, Math.hypot(x - VULCAN_MOAT_VENT.x, z - VULCAN_MOAT_VENT.z));
    const ringFlow = smoothstep(150, 205, distVent) * (1 - smoothstep(315, 385, distVent));
    return vec3(1.1 * ringFlow * tide, 8.5 * moatPlume + 6.0 * hotspot + 0.38 * tide, 0.9 * ringFlow * tide);
  }
  if (biomeId === 'aurora_fjord') {
    const channel = 1 - smoothstep(26, 95, Math.abs(x));
    return vec3(1.65 * tide, 0.28 * tide, -(5.5 + 4.5 * channel) + 1.8 * tide);
  }
  if (biomeId === 'orion_ridge') {
    const tarnFlow = 1 - smoothstep(40, 260, Math.hypot(x, z + 420));
    return vec3(0.95 * tarnFlow * tide, 0.16 * tide, -1.35 + 0.55 * tide);
  }
  return vec3(0.7 * tide, 0.12 * tide, -1);
}

/** Mix ambient velocity for instruments. The air model still uses air density, never seawater. */
export function sampleImmersion(craft: AircraftState, terrain: TerrainField, flow: FlowSample, time: number) {
  if (craft.flight?.medium === 'air' || !craft.flight) return null;
  const depth = terrain.waterHeightAt(craft.pos.x, craft.pos.z) - craft.pos.y;
  const fraction = smoothstep(-HULL_CLEARANCE, 2, depth);
  const current = waterCurrent(terrain.config.biome, craft.pos, time);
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
export function waterContact(craft: AircraftState, terrain: TerrainSample, diveHeld: boolean, planing: boolean) {
  const flight = flightOf(craft);
  if (!terrain.overWater || flight.medium !== 'air' || terrain.agl >= HULL_CLEARANCE) return 'clear';
  const minSink = CRAFT_SPECS[craft.tier].minDiveSink;
  // Require developed stick travel as well as the raw key: reject brief pulses
  // and the spring return after release without maintaining a second input timer.
  // When chronos_dart locks hydrofoil trim (Space), require slightly deeper dive pitch so carving skims stay crisp.
  const hydrofoilCarving = craft.tier === 'chronos_dart' && craft.controls.signature > 0.5;
  const divePitchCutoff = hydrofoilCarving ? -0.52 : -0.38;
  const committed = diveHeld && craft.controls.pitch < divePitchCutoff && !craft.decohered;
  // A skip rebounds at just 2 m/s. Its damped return can never meet Stardust's
  // first-contact threshold. Require deeper stick travel to push through it.
  const pushingThrough = planing && craft.controls.pitch < -0.8 && craft.vel.y < -1;
  if (committed && (craft.vel.y < -minSink || pushingThrough) && terrain.waterDepth >= MIN_COLUMN) {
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
