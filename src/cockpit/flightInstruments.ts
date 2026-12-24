import { COUPLING_SPEED, waterSpeed } from '../sim/recorder';
import { FLAP_CUE } from '../sim/surf';
import { stallMotion } from '../hud/pitchGuidance';
import { gaugePressureKPa, seabedWarning } from '../sim/depths';
import { supportRating, type FlightState, type FlightWorld } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import { wavePeak } from '../sim/terrain';
import { getOrbitalDestinations, SPACE_ALTITUDE } from '../sim/passage';
import type { AircraftState, SimSignals } from '../sim/types';

const destinations: Record<FlightWorld, string> = {
  calibration: 'AURELIA',
  twin_mirrors: 'PELAGIA',
  roche_slingshot: 'ORION',
  grand_harmonic: 'SAHARA',
  velvet_shear: 'CALYPSO',
  vulcan_caldera: 'VULCAN',
  borealis_fjord: 'BOREALIS',
  free_flight: 'GAIA',
};

export function worldShortLabel(world: FlightWorld): string {
  return destinations[world];
}

export function atmosphereLayerLabel(
  craft?: Readonly<AircraftState>,
  karmanAltitudeM?: number
): 'TROPO' | 'STRATO' | 'MESO' | 'EXOSPHERE' {
  const raw = craft?.aero.atmosphereLayer;
  if (raw === 'EXOSPHERE') return 'EXOSPHERE';
  if (raw === 'MESOSPHERE') return 'MESO';
  if (raw === 'STRATOSPHERE') return 'STRATO';
  if (raw === 'TROPOSPHERE') return 'TROPO';
  const karman = Math.max(
    200,
    karmanAltitudeM ?? craft?.flight?.karmanAltitudeM ?? SPACE_ALTITUDE
  );
  const frac = clamp(
    craft?.aero.karmanFraction ?? (craft ? craft.pos.y / karman : 0),
    0,
    2
  );
  if (frac >= 0.95) return 'EXOSPHERE';
  if (frac >= 0.62) return 'MESO';
  if (frac >= 0.3) return 'STRATO';
  return 'TROPO';
}

export function entryCorridorLabel(
  craft?: Readonly<AircraftState>
): 'OPTIMAL' | 'STEEP' | 'SHALLOW' {
  const raw = craft?.aero.entryCorridor;
  if (raw === 'OPTIMAL' || raw === 'STEEP' || raw === 'SHALLOW') return raw;
  if (!craft) return 'OPTIMAL';
  const vy = craft.vel.y;
  if (vy < -4) {
    const vHoriz = Math.max(1, Math.hypot(craft.vel.x, craft.vel.z));
    const fpaDeg = (Math.atan2(-vy, vHoriz) * 180) / Math.PI;
    if (fpaDeg > 34) return 'STEEP';
    if (fpaDeg < 9) return 'SHALLOW';
  }
  return 'OPTIMAL';
}

export function breakoutDeltaVMs(
  craft?: Readonly<AircraftState>,
  karmanAltitudeM?: number
): number {
  const raw = craft?.aero.breakoutDeltaVMs;
  if (raw !== undefined && Number.isFinite(raw)) {
    return Math.max(0, raw);
  }
  if (!craft) return 0;
  const karman = Math.max(
    200,
    karmanAltitudeM ?? craft.flight?.karmanAltitudeM ?? SPACE_ALTITUDE
  );
  const dh = Math.max(0, karman - craft.pos.y);
  if (dh <= 1) return 0;
  const g = Math.max(1.5, finite(craft.aero.localG, 1) * 9.80665);
  const climbCredit = Math.max(0, craft.vel.y) * 0.45;
  return Math.max(0, Math.sqrt(2 * g * dh) - climbCredit);
}

export function breakoutDeltaVLabel(
  craft?: Readonly<AircraftState>,
  karmanAltitudeM?: number
): string {
  return `${Math.round(breakoutDeltaVMs(craft, karmanAltitudeM))} m/s`;
}

export function routeLabel(flight?: Readonly<FlightState>): string {
  const dest = flight?.targetWorld ?? flight?.destination;
  if (!dest) return '';
  const rawProgress = flight?.targetWorld
    ? (flight.breakoutProgress ?? flight.transit)
    : flight?.transit;
  const pct = Math.round(clamp(rawProgress ?? 0, 0, 1) * 100);
  return '→ ' + destinations[dest] + ' ' + pct + '%';
}

export function routeAction(flight: Readonly<FlightState>): string {
  if (flight.transit >= 1) return 'CROSSING';
  if (flight.chorus?.orbitJets) return flight.transit >= 0.99 ? 'RELEASE SPACE · DIP' : 'COAST · LET GO TO TURN';
  if (flight.transit >= 0.99) return 'LOWER NOSE TO CROSS';
  const dest = flight.destination ?? flight.targetWorld;
  const bearing = dest
    ? getOrbitalDestinations(flight.world).find((d) => d.world === dest)?.bearingRad ?? 0
    : 0;
  return Math.abs(Math.sin(bearing)) < 0.5
    ? 'HOLD COURSE • E/W TO ABORT'
    : 'HOLD COURSE • TURN OFF-AXIS TO ABORT';
}

// Breaking off a route and arriving at a new world both clear transit while still in space.
export function airWarnings(flight?: Readonly<FlightState>, altitude = 0): boolean {
  const spaceAlt = flight?.karmanAltitudeM ?? SPACE_ALTITUDE;
  return !flight || (flight.medium === 'air' && flight.transit <= 0 &&
    !(flight.expedition && altitude >= spaceAlt));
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
  // Match the recorder’s water frame. Round down at the 65 m/s boundary
  // so the last safe tenth cannot read as an overspeed.
  const speed = wet && craft?.flowSample?.velocity ? waterSpeed(craft) : null;
  const c = flight?.chorus;
  const couplingLimit = wet && flight?.world === 'twin_mirrors' && c && !c.surf &&
    c.mode !== 'reverse' && !c.recorder && !c.coupled ? COUPLING_SPEED : null;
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
  const cycle = clamp(finite(craft?._physiology?.breathCycle, (signals.simTime * 0.22) % 1), 0, 1);
  const exertion = clamp(finite(craft?._physiology?.exertion, 0), 0, 1);
  const perfusion = clamp(finite(aero?.cerebralPerfusion, finite(signals.playerCerebralPerfusion, 1)), 0, 1);
  const redout = clamp(finite(aero?.redoutFactor, finite(signals.playerRedout, 0)), 0, 1);
  const pitchCommand = finite(craft?.controls.pitchCommand, finite(craft?.controls.pitch, 0));
  const hazard = blackout ? 'BLACKOUT' : near ? (wet ? 'SEABED' : 'TERRAIN')
    : stalled ? 'STALL' : overload ? (seat < 0 ? 'NEGATIVE G' : 'EASE LOAD') : icing ? 'ICE' : '';
  const recovering = !!(aero?.glocRecovering || signals.recentGlocWakeUp);
  // A signature maneuver may open the propulsion window even though the
  // current lesson rejected the bank. Never invite ignition over a retry.
  const releaseReady = !hazard && !recovering && air && !aero?.boostOverheated &&
    flight?.carve === 'released' && (!flight.cue || flight.cue === 'TAP N · BOOST');
  const karmanM = flight?.karmanAltitudeM ?? SPACE_ALTITUDE;
  const karmanFraction = clamp(
    finite(aero?.karmanFraction, craft ? craft.pos.y / Math.max(200, karmanM) : 0),
    0,
    1.5
  );
  const reentryHeat = clamp(finite(aero?.reentryHeatFactor, finite(flight?.reentryHeat, 0)), 0, 1);
  return {
    flight, hull, seat, air, wet, near, stalled, blackout, overload, hazard,
    // retryApproach replaces the control state while retaining craft, chart
    // and clock. Its identity marks a continuous run even between repaints.
    run: craft?.controls, pitchCommand,
    cycle, exertion, perfusion, redout,
    // 44% inhale, 56% exhale. The mask closes briefly at each reversal.
    breathLift: -Math.cos(Math.PI * (cycle < 0.44 ? cycle / 0.44 : 1 + (cycle - 0.44) / 0.56)),
    recovering, releaseReady,
    lowBed: wet && clearance != null && clearance < 12,
    windowSec: releaseReady ? finite(craft?._propulsion?.whipWindowSec, 0) : 0,
    alpha: finite(aero?.alpha, finite(signals.playerAlpha, 0)),
    depth, pressure, couplingLimit,
    throughWater: speed == null ? null : Math.floor(speed * 10) / 10,
    tooFast: speed !== null && couplingLimit !== null && speed >= couplingLimit,
    clearance: clearance != null && Number.isFinite(clearance) ? Math.max(0, clearance) : null,
    rating: flight ? supportRating(flight.chart) : null,
    reserve: flight && Number.isFinite(flight.reserve) ? clamp(flight.reserve, 0, 1) : null,
    // Legacy whipPrimed also fires while holding back pressure.
    carve: flight?.carve ?? 'ready',
    agsmActive: !!aero?.agsmActive,
    motorSteadiness: clamp(finite(aero?.motorSteadiness, 1), 0, 1),
    timingGrade: aero?.timingGrade ?? '',
    karmanFraction,
    reentryHeat,
    atmosphereLayer: atmosphereLayerLabel(craft, karmanM),
    entryCorridor: entryCorridorLabel(craft),
    breakoutDeltaV: breakoutDeltaVMs(craft, karmanM),
  };
}

export type Instruments = ReturnType<typeof instruments>;

// Keep short opportunities above a requested bearing, even on another CRT page.
// The judge owns lesson timing. Free flight gets the same measured release cue.
export function timedAction(data: Instruments): string {
  if (data.hazard || data.recovering) return '';
  const c = data.flight?.chorus;
  // Wave practice uses a full measured stroke label on the fast rim.
  // Keep the manual crest push and the rescue on the ordinary yoke.
  if (data.air && data.flight?.world === 'calibration' && c?.mode === 'practice' && !c.joined &&
      c.glide.exercise === 'wave' && c.energyCue && c.glide.target) return c.glide.target;
  // While crossing the jet the release time can move during a single
  // radio call. Give the pilot one line to read in every display mode.
  if (c?.mode === 'practice' && c.glide.crosswind && data.air && c.energyCue) {
    if (c.glide.preferFine && c.glide.fine) return c.glide.primary(c.energyCue);
    const target = c.glide.target;
    if (target.startsWith('[')) return target.slice(0, 4) + c.energyCue;
    if (c.energyCue.startsWith('ROLL ')) return c.energyCue;
  }
  const cue = data.flight?.cue.trim();
  if (data.wet && (cue === 'PULL UP AT VENT' || cue === 'RELEASE · RIDE CURRENT' ||
      cue === 'RISE THROUGH SWELL')) return cue;
  // A bearing request must not mask the moment to enter, roll level or steer.
  // Orbital steering also applies above the atmosphere.
  if (cue && data.flight?.cueAction) return cue;
  if (!data.air) return '';
  if (cue === FLAP_CUE) return cue;
  // A late release can spoil a good approach while a bearing is up.
  // Only protect the active local maneuver. Ordinary position and
  // route requests still get their full three seconds on the radio.
  const f = data.flight;
  const wing = f?.chorus;
  if (f && !f.destination && wing?.joined && Number.isFinite(wing.range) && Number.isFinite(wing.relativeSpeed)) {
    const steer = wing.pilotCue;
    if (f.world === 'grand_harmonic' && !wing.sharedLift && steer === 'RELEASE · LEVEL WINGS') return steer;
    if (f.world === 'velvet_shear' && !wing.exchanged && wing.mode !== 'reverse' &&
        (steer === 'RELEASE E · HOLD LINE' || steer === 'RELEASE Q · HOLD LINE' ||
          steer === 'BANK · A TO LEVEL' || steer === 'BANK · D TO LEVEL' || steer === 'VELVET · TAP SHIFT' ||
          steer === 'SHIFT · MORE POWER' || steer === 'SHIFT · TAP TO CLOSE' || steer === 'RELEASE SHIFT · WAIT')) return steer;
  }
  if (cue === 'HOLD TO WATER') return cue;
  // Surfacing starts the recovery. A steep exit needs correction before
  // the judge can start counting a steady heading, even with R held.
  if (cue === 'LOWER NOSE GENTLY' || cue === 'RAISE NOSE GENTLY' ||
      cue === 'LEVEL WINGS · EASE OFF' || cue === 'HOLD HEADING') return cue;
  if (cue === 'EASE OFF' || cue === 'WAIT FOR UNLOAD' || cue === 'BOOST COOLING') return cue;
  if (data.releaseReady) return 'TAP N · BOOST';
  return !cue && data.carve === 'loaded' ? 'EASE OFF' : '';
}

// A negative incidence stall can coincide with the pull out of a wave.
// Retain the timing only when the measured recovery calls for exactly
// that motion. A changing stall angle takes precedence every frame.
export function stallStroke(data: Instruments): string {
  const f = data.flight;
  const c = f?.chorus;
  if (data.hazard !== 'STALL' || f?.world !== 'calibration' ||
      !c || c.glide.exercise !== 'wave' || f.cue !== c.energyCue) return '';
  const motion = stallMotion(data.alpha);
  if (motion === 'NOSE UP' && /^PULL 0\.\d{1,2}s$/.test(f.cue)) return f.cue;
  if (motion === 'NOSE DOWN' && /^PUSH 0\.\d{1,2}s$/.test(f.cue)) return f.cue;
  return '';
}

// Physical guidance remains available with both visor and sound off.
export function recoveryAction(data: Instruments): string {
  switch (data.hazard) {
    case 'BLACKOUT': return 'G-LOC · STAND BY';
    case 'TERRAIN': return 'TERRAIN · PULL UP';
    case 'SEABED': return 'SEABED · PULL UP';
    case 'STALL': return 'STALL · ' + (stallStroke(data) || stallMotion(data.alpha));
    // A reversal reaches the hand before it reaches the seat. Acknowledge
    // opposite pressure without asking for more or indicating a release.
    case 'NEGATIVE G': return data.pitchCommand < -0.05 ? '−G · EASE PUSH'
      : data.pitchCommand > 0.05 ? '−G · PULL HELD' : '−G · STICK FREE';
    case 'EASE LOAD': return data.pitchCommand > 0.05 ? '+G · EASE PULL'
      : data.pitchCommand < -0.05 ? '+G · PUSH HELD' : '+G · STICK FREE';
  }
  if (data.recovering) return 'AWAKE · LEVEL WINGS';
  return data.hazard === 'ICE' ? 'ICE · ANTI-ICE [I]' : '';
}

export function mediumReport(data: Instruments): string {
  if (data.wet) {
    const bed = data.clearance === null ? '—' : Math.round(data.clearance) + 'M';
    return 'DEPTH ' + Math.round(data.depth) + 'M • BED ' + bed + ' • ' + data.pressure + ' kPa';
  }
  return (data.flight?.targetWorld || data.flight?.destination)
    ? routeLabel(data.flight) + ' • ' + routeAction(data.flight!)
    : '';
}
