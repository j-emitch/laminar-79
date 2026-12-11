import { flightOf } from './flightMastery';
import { smoothstep, vec3, vLerp, type Vec3 } from './math';
import type { TerrainBiomeId, TerrainField, TerrainSample } from './terrain';
import type { AircraftState, FlowSample } from './types';

export const VENT = { x: 0, z: 100, radius: 47 };
export const HULL_CLEARANCE = 2.8;
const MIN_COLUMN = 12;

/** One field for transport, vent lift and drifting particles. Velocities in m/s. */
export function waterCurrent(biome: TerrainBiomeId, pos: Vec3, time: number) {
  const { x, z } = pos;
  const tide = Math.sin(time * 0.48 + z * 0.024);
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

/** Decide at the planing plane, before resolving solid contact. A released key cannot start a dive. */
export function waterContact(craft: AircraftState, terrain: TerrainSample, diveHeld: boolean, planing: boolean) {
  const flight = flightOf(craft);
  if (!terrain.overWater || terrain.agl >= 4) {
    flight.medium = 'air';
    return 'clear';
  }
  if (flight.medium !== 'air' || terrain.agl >= HULL_CLEARANCE) return 'clear';
  const minSink = craft.tier === 'velvet_saucer' ? 1.5 : craft.tier === 'stardust' ? 3 : 2;
  // Require developed stick travel as well as the raw key: reject brief pulses
  // and the spring return after release without maintaining a second input timer.
  const committed = diveHeld && craft.controls.pitch < -0.38 && !craft.decohered;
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
  if (!sample.overWater || sample.agl >= 4) flight.medium = 'air';
  if (flight.medium === 'air') {
    flight.depthM = 0;
    flight.bottomClearanceM = null;
    return;
  }
  flight.depthM = Math.max(0, -sample.agl);
  flight.bottomClearanceM = Math.max(0, craft.pos.y - sample.height);
  if (flight.depthM >= 2) flight.medium = 'submerged';
  else if (flight.medium === 'submerged' && flight.depthM < 0.9) flight.medium = 'breaching';
  // A shallow aborted entry never becomes a successful breach.
  else if (flight.medium === 'entering' && sample.agl >= HULL_CLEARANCE && craft.vel.y > 0) {
    flight.medium = 'air';
    flight.bottomClearanceM = null;
  }
}
