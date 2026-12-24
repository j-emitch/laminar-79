import type { ChorusFlight } from './chorus';
/** A world key selects geography. Expedition visits do not complete its campaign sortie. */
export const FLIGHT_WORLDS = [
  'calibration', 'twin_mirrors', 'roche_slingshot', 'grand_harmonic', 'velvet_shear',
  'vulcan_caldera', 'borealis_fjord', 'free_flight',
] as const;
export type FlightWorld = typeof FLIGHT_WORLDS[number];

/** Season II (Bring Chorus Home) operates strictly on the original 6-world rescue circuit. */
export const CHORUS_WORLDS = [
  'calibration', 'twin_mirrors', 'roche_slingshot', 'grand_harmonic', 'velvet_shear', 'free_flight',
] as const;
export type ChorusWorld = typeof CHORUS_WORLDS[number];

export function isFlightWorld(value: unknown): value is FlightWorld {
  return FLIGHT_WORLDS.some(world => world === value);
}

export function adjacentWorld(world: FlightWorld, direction: -1 | 1): FlightWorld {
  const count = FLIGHT_WORLDS.length;
  return FLIGHT_WORLDS[(FLIGHT_WORLDS.indexOf(world) + direction + count) % count];
}

export function adjacentChorusWorld(world: FlightWorld, direction: -1 | 1): FlightWorld {
  const idx = (CHORUS_WORLDS as readonly FlightWorld[]).indexOf(world);
  if (idx === -1) return adjacentWorld(world, direction);
  const count = CHORUS_WORLDS.length;
  return CHORUS_WORLDS[(idx + direction + count) % count];
}

export const QUALIFICATIONS = ['ridge', 'breach', 'binary'] as const;
export type Qualification = typeof QUALIFICATIONS[number];
const RATINGS = [7.5, 9, 12, 15] as const;
export type SupportRating = typeof RATINGS[number];

/** Only validated, permanent achievements belong in the dossier. Never persist a pending maneuver. */
export interface FlightChart {
  discoveries: FlightWorld[];
  qualifications: Qualification[];
}

export function discoverWorld(chart: FlightChart, world: FlightWorld): boolean {
  if (chart.discoveries.includes(world)) return false;
  chart.discoveries.push(world);
  return true;
}

export function nextQualification(chart: FlightChart): Qualification | null {
  return QUALIFICATIONS[chart.qualifications.length] ?? null;
}

/** Call only after the flight judge verifies the complete maneuver and recovery. */
export function qualifyFlight(chart: FlightChart, line: Qualification): boolean {
  if (line !== nextQualification(chart)) return false;
  chart.qualifications.push(line);
  return true;
}

export function supportRating(chart: FlightChart): SupportRating {
  return RATINGS[chart.qualifications.length] ?? RATINGS[0];
}

export function readFlightChart(value: unknown): FlightChart {
  const chart: FlightChart = { discoveries: [], qualifications: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return chart;
  if ('discoveries' in value && Array.isArray(value.discoveries)) {
    for (const world of value.discoveries) {
      if (isFlightWorld(world)) discoverWorld(chart, world);
      if (chart.discoveries.length === FLIGHT_WORLDS.length) break;
    }
  }
  if ('qualifications' in value && Array.isArray(value.qualifications)) {
    // Accept only the valid prefix. A later or forged rating cannot bypass an earlier flight.
    for (const line of QUALIFICATIONS) {
      if (value.qualifications[chart.qualifications.length] !== line) break;
      qualifyFlight(chart, line);
    }
  }
  return chart;
}

/** Mutable fixed-step state. Each producer owns its fields. Presentation only reads them. */
export interface FlightState {
  chorus?: ChorusFlight;
  chart: FlightChart;
  world: FlightWorld;
  expedition: boolean;
  destination: FlightWorld | null;
  transit: number; // 0..1 progress along a steerable passage
  hullG: number; // signed proper acceleration, in standard g
  pilotG: number; // signed acceleration after cradle support
  seatShockG?: number; // decaying impact load, local to the current flight
  reserve: number; // 0..1 remaining support
  carve: 'ready' | 'loaded' | 'released' | 'exit';
  medium: 'air' | 'entering' | 'submerged' | 'breaching';
  ventMps?: number; // measured vertical plume only, absent before an immersion sample
  depthM: number; // below local surface, zero in air
  bottomClearanceM: number | null;
  cue: string; // current lesson, superseded by urgent warnings
  cueAction?: 'dive' | 'counterRoll' | 'steer'; // short windows independent of the lesson label
  // Seamless cross-world breakout, Karman / reentry, and flow chain state
  targetWorld?: FlightWorld | null;
  breakoutProgress?: number; // 0..1 progress through cross-world boundary breakout
  karmanAltitudeM?: number; // effective Karman altitude / orbital interface (m)
  reentryHeat?: number; // 0..1 reentry thermal load
  maxQFactor?: number; // 0..1 normalized Max-Q structural load
  flowChain?: number; // 0..10 active chained skill rank
  flowSequenceLabel?: string; // latest chained skill sequence readout
}

export function createFlight(world: FlightWorld = 'calibration', chart?: FlightChart): FlightState {
  return {
    chart: readFlightChart(chart),
    world, expedition: false, destination: null, transit: 0,
    hullG: 1, pilotG: 1, reserve: 1, carve: 'ready',
    medium: 'air', depthM: 0, bottomClearanceM: null, cue: '',
  };
}

export function flightOf(craft: { flight?: FlightState }): FlightState {
  return craft.flight ??= createFlight();
}

/**
 * Called at an airborne boundary. Pose, controls, propulsion and physiology travel separately.
 * Transient targetWorld, breakoutProgress, reentryHeat, and maxQFactor are cleared cleanly on arrival.
 */
export function carryFlight(from: FlightState, world: FlightWorld): FlightState {
  const next = createFlight(world, from.chart);
  next.expedition = from.expedition;
  next.chorus = from.chorus;
  next.reserve = Number.isFinite(from.reserve) ? Math.max(0, Math.min(1, from.reserve)) : 0;
  next.hullG = from.hullG;
  next.pilotG = from.pilotG;
  return next;
}
