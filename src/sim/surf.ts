import { HULL_CLEARANCE } from './depths';
import type { ChorusFlight } from './chorus';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { vDot, vec3 } from './math';
import { angularFrequency, surfaceAt, SWELLS } from './swell';
import type { AircraftState, SimSignals } from './types';

/** Two takes of one approach, separated by half a dominant wave period.
 * Neutral hands meet a crest on take one and a trough on take two. The
 * flight model stays live, so different inputs can move either contact. */
export const HALF_SWELL_SECONDS = Math.PI / angularFrequency(SWELLS[0]);

export function surfApproach(p: CraftSpawnConfig, waterLevel: number) {
  p.pos = vec3(350, waterLevel + 18, 790);
  p.vel = vec3(0, -9, -67);
  p.autoTrim = true;
}

export const DIVE_CUE = 'SHIFT · DIVE TO SPLASH';
export const FLAP_CUE = 'TAP SPACE · SKIP';

// The airborne radar follows the nose and sees the waterline. To clear a
// deliberate low pass, check the actual bed along the track too, including
// a reserve for a receding wave. Probe both tips through a full second.
function deepRun(sim: FluidSimEngine, p: AircraftState) {
  const { pos, vel, wingspan } = p;
  const speed = Math.hypot(vel.x, vel.z);
  if (speed < 30 || vel.y < -11 || vel.y < -.2 * speed) return false;
  const dx = vel.x / speed, dz = vel.z / speed;
  const level = sim.terrain.waterHeightAt(pos.x, pos.z);
  for (let d = 0; d <= speed + 10; d += 10) {
    for (let i = -1; i <= 1; i++) {
      const w = i * wingspan / 2;
      const bed = sim.terrain.heightAt(pos.x + d * dx - w * dz, pos.z + d * dz + w * dx);
      if (level - bed < 18) return false;
    }
  }
  return true;
}

interface Face {
  tick: number;
  arrival: number;
  climb: number;
  cut: number;
}

const faces = new WeakMap<AircraftState, Face>();
const diveUntil = new WeakMap<AircraftState, number>();
const flapCall = new WeakMap<AircraftState, { until: number; cue: string; tapped: boolean }>();

/** Project a descending keel through the displaced mesh. A one-point
 * lookahead can see through a narrow rising face into the trough beyond
 * it. Bracket the first contact, then refine within two simulation ticks.
 * The launch label sets the clock only. Steering changes the entire read. */
function forecast(sim: FluidSimEngine, p: AircraftState) {
  const last = faces.get(p);
  if (last && sim.tickCount >= last.tick && sim.tickCount - last.tick < 6) return last;
  const { pos, vel } = p;
  const keel = pos.y - HULL_CLEARANCE;
  const field = sim.terrain;
  const at = (t: number) => surfaceAt(field, pos.x + t * vel.x, pos.z + t * vel.z, sim.simTime + t);
  // The spectrum cannot displace a vertex more than 6.5 m vertically.
  const clearance = keel - field.waterHeightAt(pos.x, pos.z);
  let lo = Math.max(0, (clearance - 6.5) / -vel.y);
  const face = { tick: sim.tickCount, arrival: Infinity, climb: 0, cut: 0 };
  for (let hi = lo; hi <= 2.6; hi += .12) {
    if (keel + hi * vel.y > at(hi).height) {
      lo = hi;
      continue;
    }
    // Two ticks can straddle a diagonal where the slope reverses.
    // Sol's flap decision needs the first face to within 1/8 tick.
    const refine = p.tier === 'sol_drifter' && p.flight?.chorus?.surf ? 7 : 3;
    for (let step = 0; step < refine; step++) {
      const mid = (lo + hi) / 2;
      if (keel + mid * vel.y > at(mid).height) lo = mid;
      else hi = mid;
    }
    const { normal, velocity } = at(hi);
    // Total waterline speed along the track includes both material motion
    // and the distance the pilot is running uphill across the wave.
    face.climb = (vDot(normal, velocity) - normal.x * vel.x - normal.z * vel.z) / normal.y;
    face.arrival = sim.simTime + hi;
    // A grazing intersection can slip aft before the bow cuts through.
    // Probe another stick-response interval into the moving surface.
    if (p.flight?.chorus?.openWater) {
      const through = hi + .12;
      face.cut = at(through).height - keel - through * vel.y;
    }
    break;
  }
  faces.set(p, face);
  return face;
}

interface SkipReading {
  tick: number;
  firstSpeed: string;
  count: number;
  panel: string;
  holdUntil: number;
  pending?: string;
  latest: string;
}

const readings = new WeakMap<AircraftState, SkipReading>();
const PAGE_TICKS = 144; // 1.2 s per reading at 120 Hz
const SERIES_GAP = 240; // Two seconds clear starts a fresh comparison.

// Keep the first skip as a reference. Queue just the newest comparison
// so a fast chain cannot crowd the panel or build up a stale backlog.
function logSkip(p: AircraftState, tick: number, height: number) {
  const signed = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(1);
  const speed = signed(p.vel.y);
  const latest = `SEA ${signed(height)}M · ${speed}M/S`;
  const run = readings.get(p);
  if (!run || tick <= run.tick || tick - run.tick >= SERIES_GAP) {
    readings.set(p, {
      tick, firstSpeed: speed, count: 1, panel: latest, holdUntil: tick + PAGE_TICKS, latest,
    });
  } else {
    run.tick = tick;
    run.latest = latest;
    run.count++;
    run.pending = `#1 ${run.firstSpeed} · #${run.count} ${speed}M/S`;
  }
}

/** Capture a waterline and vertical speed at the same instant. Keep them
 * readable through the skip even as the next face passes under the keel. */
export function surfCue(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, s: SimSignals) {
  const f = p.flight!;
  if (f.medium !== 'air' || !p.aero.overWater || (p.aero.agl ?? Infinity) > 25) c.surfClear = false;
  else if (sim.tickCount % 6 === 0 || !faces.has(p)) c.surfClear = deepRun(sim, p);
  if (s.recentTerrainScrape || p.decohered) readings.delete(p);
  if (!c.surfClear || s.recentWaterSplash || p.vel.y >= -1 || s.recentTerrainScrape || p.decohered) {
    diveUntil.delete(p);
    flapCall.delete(p);
  }
  if (f.medium !== 'air') {
    readings.delete(p);
    faces.delete(p);
    if (f.depthM > 12 || (f.bottomClearanceM ?? 30) < 12) return 'PULL UP · CLEAR BED';
    if (f.medium === 'entering') return 'EASE OFF · GLIDE';
    return p.tier === 'stardust' ? 'PULL UP · N FOR SPEED' : 'PULL UP · SPACE';
  }
  if (s.recentWaterSplash) {
    const sea = surfaceAt(sim.terrain, p.pos.x, p.pos.z, sim.simTime);
    const height = sea.height - sim.terrain.waterHeightAt(p.pos.x, p.pos.z);
    logSkip(p, sim.tickCount, height);
  }
  const reading = readings.get(p);
  if (reading && sim.tickCount - reading.tick < 360) {
    if (c.openWater) return 'SKIPPED · EASE OFF';
    if (reading.pending && sim.tickCount >= reading.holdUntil) {
      reading.panel = reading.pending;
      reading.pending = undefined;
      reading.holdUntil = sim.tickCount + PAGE_TICKS;
    }
    return sim.tickCount < reading.holdUntil ? reading.panel : reading.latest;
  }
  if (!p.aero.overWater) return 'RETURN TO SEA';
  if (p.vel.y >= -1) return 'DIVE OR SKIP AGAIN';
  // Once called, allow time for reaction and stick travel even if the next
  // forecast shifts to the following wave. Safety and an abort still win.
  if (c.openWater && sim.simTime <= (diveUntil.get(p) ?? -1)) return DIVE_CUE;
  const flap = flapCall.get(p);
  if (!c.openWater && flap && sim.simTime <= flap.until) {
    // Deploying the shoes can carry Sol past the predicted face. Give
    // one tap time to settle even if it delays the actual splash.
    if (!flap.tapped && flap.cue === FLAP_CUE && p.controls.signature > .1) {
      flap.tapped = true;
      flap.until += .22;
    }
    return flap.cue;
  }
  const face = forecast(sim, p);
  const lead = face.arrival - sim.simTime;
  if (!Number.isFinite(lead)) return 'SCAN · KEEP SHALLOW';
  const steep = face.climb > 3;
  // Crest and Trough name the launch clocks. A high wave can already
  // be falling along the pilot's track when the keel reaches it.
  const motion = steep ? 'RISING' : face.climb < 0 ? 'FALLING' : 'SOFT FACE';
  if (c.openWater) {
    // Penetrate the same face instead of bouncing off it. The faster
    // Stardust pitch response needs less lead than the Saucer.
    const window = p.tier === 'stardust' ? .385 : p.tier === 'velvet_saucer' ? .42 :
      face.cut < .5 ? .59 : .4;
    if (!c.surfClear || lead > window) return motion + ' · WAIT TO DIVE';
    diveUntil.set(p, face.arrival + .12);
    return DIVE_CUE;
  }
  if (p.tier === 'sol_drifter') {
    // Commit to a single decision during reaction and flap travel.
    // A late change of facet cannot recall a tap already in progress.
    const clean = motion + ' · NO FLAPS';
    if (c.surfClear && lead <= .41 && !s.recentTerrainScrape && !p.decohered) {
      const cue = steep ? FLAP_CUE : clean;
      flapCall.set(p, { cue, until: face.arrival + .08, tapped: false });
      return cue;
    }
    return steep ? `${motion} +${Math.round(face.climb)}M/S · WAIT` : clean;
  }
  return motion + (p.tier === 'velvet_saucer' ? ' · Q/E SLIDE' : ' · DIVE OR SKIP');
}
