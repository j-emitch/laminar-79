import { supportRating, type FlightState, type FlightWorld } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import type { AircraftState, SimSignals } from '../sim/types';

const destinations: Record<FlightWorld, string> = {
  calibration: 'AURELIA', twin_mirrors: 'PELAGIA', roche_slingshot: 'ORION',
  grand_harmonic: 'SAHARA', velvet_shear: 'CALYPSO', free_flight: 'GAIA',
};

export function routeLabel(flight?: Readonly<FlightState>): string {
  if (!flight?.destination) return '';
  const pct = Math.round(clamp(flight.transit, 0, 1) * 100);
  return '→ ' + destinations[flight.destination] + ' ' + pct + '%';
}

export function airWarnings(flight?: Readonly<FlightState>): boolean {
  return !flight || (flight.medium === 'air' && flight.transit <= 0);
}

export function clearanceWarning(flight: Readonly<FlightState> | undefined, terrain: boolean): boolean {
  if (airWarnings(flight)) return terrain;
  const bottom = flight?.bottomClearanceM;
  return flight?.medium !== 'air' && bottom != null && Number.isFinite(bottom) && bottom < 12;
}

export function loadWarning(g: number): boolean {
  return g > 7.5 || g < -2.6;
}

function finite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

// Read the live contract without allocating a default flight on a legacy craft.
export function instruments(signals: SimSignals, craft?: AircraftState) {
  const flight = craft?.flight ?? signals.flight;
  const aero = craft?.aero;
  const hull = finite(flight?.hullG, finite(aero?.gLoad, finite(signals.playerGLoad, 1)));
  const seat = finite(flight?.pilotG, hull);
  const air = airWarnings(flight);
  const wet = !!flight && flight.medium !== 'air';
  const agl = aero?.agl ?? signals.playerAgl ?? craft?.flowSample.terrainAgl;
  const bottom = flight?.bottomClearanceM;
  const clearance = wet ? bottom : air ? agl : null;
  const near = clearanceWarning(flight, !!(signals.playerTerrainWarn || aero?.terrainProximityWarn)
    || (agl != null && agl < 12));
  const stalled = air && !!(aero?.isStalled || signals.playerStalled);
  const icing = air && (signals.icingFactor ?? aero?.icingFactor ?? 0) > 0.25;
  const blackout = !!(signals.playerGlocActive || aero?.glocActive);
  const overload = loadWarning(seat);
  const hazard = blackout ? 'BLACKOUT' : near ? (wet ? 'SEABED' : 'TERRAIN')
    : stalled ? 'STALL' : overload ? (seat < 0 ? 'NEGATIVE G' : 'EASE LOAD') : icing ? 'ICE' : '';
  return {
    flight, hull, seat, air, wet, near, stalled, blackout, overload, hazard,
    depth: Math.max(0, finite(flight?.depthM, 0)),
    clearance: clearance != null && Number.isFinite(clearance) ? Math.max(0, clearance) : null,
    rating: flight ? supportRating(flight.chart) : null,
    reserve: flight && Number.isFinite(flight.reserve) ? clamp(flight.reserve, 0, 1) : null,
    // Legacy whipPrimed also fires while holding back pressure.
    carve: flight?.carve ?? 'ready',
  };
}

export type Instruments = ReturnType<typeof instruments>;

export function mediumReport(data: Instruments): string {
  if (data.wet) {
    const bed = data.clearance === null ? '—' : Math.round(data.clearance) + 'M';
    return 'DEPTH ' + Math.round(data.depth) + 'M • BED ' + bed;
  }
  return routeLabel(data.flight);
}
