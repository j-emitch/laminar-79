import { FLAP_CUE } from '../sim/surf';
import { stallMotion } from '../hud/pitchGuidance';
import { gaugePressureKPa, seabedWarning } from '../sim/depths';
import { supportRating, type FlightState, type FlightWorld } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import { wavePeak } from '../sim/terrain';
import { SPACE_ALTITUDE } from '../sim/passage';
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

export function routeAction(flight: Readonly<FlightState>): string {
  if (flight.transit >= 1) return 'CROSSING';
  return flight.transit >= 0.99 ? 'LOWER NOSE TO CROSS' : 'HOLD COURSE • E/W TO ABORT';
}

// Breaking off a route and arriving at a new world both clear transit while still in space.
export function airWarnings(flight?: Readonly<FlightState>, altitude = 0): boolean {
  return !flight || (flight.medium === 'air' && flight.transit <= 0 &&
    !(flight.expedition && altitude >= SPACE_ALTITUDE));
}

function risingObstacleAhead({ aero }: AircraftState): boolean {
  const profile = aero.forwardTerrainProfile;
  if (!profile) return false;
  for (let i = 0; i < 5 && i < profile.length; i++) {
    if (profile[i] > 2 && !wavePeak(profile, i)) return true;
  }
  return false;
}

function clearWaterSurface(craft: AircraftState): boolean {
  // A positive climb or a commanded dive can take the craft through the waterline.
  // Shoals, high closure and solid obstacles ahead still warrant a pull-up.
  const { aero, vel, flight } = craft;
  // The coached run-in begins just above the water, before the pilot can
  // physically move the stick. Keep the dive instruction on a clear column.
  const approach = flight?.cueAction === 'dive' && vel.y >= -8;
  const c = flight?.chorus;
  const surfing = flight?.world === 'twin_mirrors' && flight.expedition && c?.mode === 'practice' &&
    (c.surf || c.openWater) && c.surfClear && finite(aero.waterDepth, 0) >= 18 && vel.y >= -11 &&
    !aero.isStalled && !aero.glocActive && (aero.forwardTerrainProfile?.length ?? 0) >= 5;
  return !!aero.overWater && finite(aero.waterDepth, 0) >= 12 && !craft.decohered &&
    (surfing || approach || vel.y > 0 || (!!aero.diveHeld && vel.y >= -12)) && !risingObstacleAhead(craft);
}

export function clearanceWarning(flight: Readonly<FlightState> | undefined, terrain: boolean, craft?: AircraftState): boolean {
  if (airWarnings(flight, craft?.pos.y)) return terrain && !(craft && clearWaterSurface(craft));
  const bottom = flight?.bottomClearanceM;
  if (flight?.medium === 'air' || bottom == null || !Number.isFinite(bottom)) return false;
  // Fast deliberate entries naturally exceed the air sink-rate threshold. Warn
  // for the actual bed, a projected strike within a second, or a wall ahead.
  // Within 12 m, keep an amber clearance reading. A level pass can cross
  // the vent there. Red is for less than one spare hull clearance, a strike
  // within a second or rising rock. Without velocity, keep the cautious limit.
  if (!craft) return bottom < 12;
  // The live model also measures unloading between physics ticks.
  return craft.aero.terrainProximityWarn ?? seabedWarning(bottom, craft.vel.y, craft.aero.forwardTerrainProfile);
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
  const air = airWarnings(flight, craft?.pos.y);
  const wet = !!flight && flight.medium !== 'air';
  const depth = Math.max(0, finite(flight?.depthM, 0));
  const pressure = wet ? gaugePressureKPa(depth, finite(aero?.localG, finite(signals.playerLocalG, 1))) : 0;
  const agl = aero?.agl ?? signals.playerAgl ?? craft?.flowSample.terrainAgl;
  const bottom = flight?.bottomClearanceM;
  const clearance = wet ? bottom : air ? agl : null;
  const near = clearanceWarning(flight, !!(signals.playerTerrainWarn || aero?.terrainProximityWarn)
    || (agl != null && agl < 12), craft);
  const stalled = air && !!(aero?.isStalled || signals.playerStalled);
  const icing = air && (signals.icingFactor ?? aero?.icingFactor ?? 0) > 0.25;
  const blackout = !!(signals.playerGlocActive || aero?.glocActive);
  const overload = loadWarning(seat);
  const hazard = blackout ? 'BLACKOUT' : near ? (wet ? 'SEABED' : 'TERRAIN')
    : stalled ? 'STALL' : overload ? (seat < 0 ? 'NEGATIVE G' : 'EASE LOAD') : icing ? 'ICE' : '';
  const recovering = !!(aero?.glocRecovering || signals.recentGlocWakeUp);
  // A signature maneuver may open the propulsion window even though the
  // current lesson rejected the bank. Never invite ignition over a retry.
  const releaseReady = !hazard && !recovering && air && !aero?.boostOverheated &&
    flight?.carve === 'released' && (!flight.cue || flight.cue === 'TAP N · BOOST');
  return {
    flight, hull, seat, air, wet, near, stalled, blackout, overload, hazard,
    // retryApproach replaces the control state while retaining craft, chart
    // and clock. Its identity marks a continuous run even between repaints.
    run: craft?.controls,
    recovering, releaseReady,
    lowBed: wet && clearance != null && clearance < 12,
    windowSec: releaseReady ? finite(craft?._propulsion?.whipWindowSec, 0) : 0,
    alpha: finite(aero?.alpha, finite(signals.playerAlpha, 0)),
    depth, pressure,
    clearance: clearance != null && Number.isFinite(clearance) ? Math.max(0, clearance) : null,
    rating: flight ? supportRating(flight.chart) : null,
    reserve: flight && Number.isFinite(flight.reserve) ? clamp(flight.reserve, 0, 1) : null,
    // Legacy whipPrimed also fires while holding back pressure.
    carve: flight?.carve ?? 'ready',
  };
}

export type Instruments = ReturnType<typeof instruments>;

// Keep short opportunities above a requested bearing, even on another CRT page.
// The judge owns lesson timing. Free flight gets the same measured release cue.
export function timedAction(data: Instruments): string {
  if (data.hazard || data.recovering) return '';
  const cue = data.flight?.cue.trim();
  if (data.wet && (cue === 'PULL UP AT VENT' || cue === 'RELEASE · RIDE CURRENT' ||
      cue === 'RISE THROUGH SWELL')) return cue;
  // A bearing request must not mask the moment to enter, roll level or steer.
  // Orbital steering also applies above the atmosphere.
  if (cue && data.flight?.cueAction) return cue;
  if (!data.air) return '';
  if (cue === FLAP_CUE) return cue;
  if (cue === 'HOLD TO WATER') return cue;
  // Surfacing starts the recovery. A steep exit needs correction before
  // the judge can start counting a steady heading, even with R held.
  if (cue === 'LOWER NOSE GENTLY' || cue === 'RAISE NOSE GENTLY' ||
      cue === 'LEVEL WINGS · EASE OFF' || cue === 'HOLD HEADING') return cue;
  if (cue === 'EASE OFF' || cue === 'WAIT FOR UNLOAD' || cue === 'BOOST COOLING') return cue;
  if (data.releaseReady) return 'TAP N · BOOST';
  return !cue && data.carve === 'loaded' ? 'EASE OFF' : '';
}

// Physical guidance remains available with both visor and sound off.
export function recoveryAction(data: Instruments): string {
  switch (data.hazard) {
    case 'BLACKOUT': return 'G-LOC · STAND BY';
    case 'TERRAIN': return 'TERRAIN · PULL UP';
    case 'SEABED': return 'SEABED · PULL UP';
    case 'STALL': return 'STALL · ' + stallMotion(data.alpha);
    case 'NEGATIVE G': return '−G · EASE PUSH';
    case 'EASE LOAD': return '+G · EASE PULL';
  }
  if (data.recovering) return 'AWAKE · LEVEL WINGS';
  return data.hazard === 'ICE' ? 'ICE · ANTI-ICE [I]' : '';
}

export function mediumReport(data: Instruments): string {
  if (data.wet) {
    const bed = data.clearance === null ? '—' : Math.round(data.clearance) + 'M';
    return 'DEPTH ' + Math.round(data.depth) + 'M • BED ' + bed + ' • ' + data.pressure + ' kPa';
  }
  return data.flight?.destination ? routeLabel(data.flight) + ' • ' + routeAction(data.flight) : '';
}
