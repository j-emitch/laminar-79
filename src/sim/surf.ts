import { HULL_CLEARANCE, skim } from './depths';
import { hullSupport } from './hullSupport';
import type { ChorusFlight } from './chorus';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { vDot, vec3, type Vec3 } from './math';
import { angularFrequency, surfaceAt, SWELLS, type SwellSample } from './swell';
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
  vy: number;
  climb: number;
  display: number;
  shortRise: boolean;
  cut: number;
}

const SCAN_TICKS = 6;
const TICK_SECONDS = 1 / 120;
const faces = new WeakMap<AircraftState, Face>();
const diveUntil = new WeakMap<AircraftState, number>();
const flapCall = new WeakMap<AircraftState, { until: number; cue: string; tapped: boolean }>();

// Include both material motion and the climb up the face along the
// predicted ground track. A high wave can already be falling.
function waterlineSpeed({ normal, velocity }: SwellSample, vel: Vec3) {
  return (vDot(normal, velocity) - normal.x * vel.x - normal.z * vel.z) / normal.y;
}

// Compare first-touch impulses on isolated Sol hulls. Reuse the game's
// actual moving-surface restitution, wetted drag and momentum limits.
function rebound(vel: Vec3, sea: SwellSample, signature: number) {
  const hull = {
    tier: 'sol_drifter' as const, vel: { ...vel }, pos: vec3(), omega: vec3(),
    controls: { signature, yaw: 0 },
  };
  skim(hull, sea, false, TICK_SECONDS);
  return hull.vel.y;
}

const motionOf = (rate: number) => rate > 3 ? 'RISING' : rate < 0 ? 'FALLING' : 'SOFT FACE';

/** Project a descending keel through the displaced mesh. A one-point
 * lookahead can see through a narrow rising face into the trough beyond
 * it. Bracket the first contact, then refine within two simulation ticks.
 * The launch label sets the clock only. Steering changes the entire read. */
function forecast(sim: FluidSimEngine, p: AircraftState) {
  const last = faces.get(p);
  if (last && sim.tickCount >= last.tick && sim.tickCount - last.tick < SCAN_TICKS) return last;
  const { pos, vel } = p;
  const keel = pos.y - HULL_CLEARANCE;
  const field = sim.terrain;
  const at = (t: number) => surfaceAt(field, pos.x + t * vel.x, pos.z + t * vel.z, sim.simTime + t);
  // The spectrum cannot displace a vertex more than 6.5 m vertically.
  const clearance = keel - field.waterHeightAt(pos.x, pos.z);
  let lo = Math.max(0, (clearance - 6.5) / -vel.y);
  const face = { tick: sim.tickCount, arrival: Infinity, vy: vel.y, climb: 0, display: 0, shortRise: false, cut: 0 };
  for (let hi = lo; hi <= 2.6; hi += .12) {
    if (keel + hi * vel.y > at(hi).height) {
      lo = hi;
      continue;
    }
    // Two ticks can straddle a diagonal where the slope reverses.
    // Sol's flap decision needs the first face to within 1/8 tick.
    const flapRun = p.tier === 'sol_drifter' && p.flight?.chorus?.surf;
    const refine = flapRun ? 7 : 3;
    for (let step = 0; step < refine; step++) {
      const mid = (lo + hi) / 2;
      if (keel + mid * vel.y > at(mid).height) lo = mid;
      else hi = mid;
    }
    const support = (t: number) => {
      const sea = at(t);
      return hullSupport(field, vec3(pos.x + t * vel.x, 0, pos.z + t * vel.z), sim.simTime + t, p.wingspan, sea);
    };
    let touch = flapRun ? support(hi) : at(hi);
    face.climb = waterlineSpeed(touch, vel);
    const consecutive = last && last.tick + SCAN_TICKS === sim.tickCount && Number.isFinite(last.arrival);
    // A recovering sink rate can clear the shallow face completely.
    // Check the next three ticks with the most recent vertical acceleration.
    if (flapRun && consecutive && face.climb <= 3 && hi < .5) {
      const accel = (vel.y - last.vy) / (SCAN_TICKS * TICK_SECONDS);
      if (.5 * accel * hi * hi > .04) {
        for (let tick = 1; tick <= 3; tick++) {
          const t = hi + tick * TICK_SECONDS;
          const later = at(t);
          if (later.height < keel + t * vel.y + .5 * accel * t * t) continue;
          hi = t;
          touch = support(t);
          face.climb = waterlineSpeed(touch, vel);
          break;
        }
      }
    }
    // Require two consecutive scans to reverse the distant forecast.
    // The final flap call still sees the latest unfiltered intercept.
    face.display = consecutive &&
      motionOf(last.climb) !== motionOf(face.climb) ? last.display : face.climb;
    if (flapRun && face.climb > 3 && hi < .5) {
      // The shoes can delay contact by three ticks. A softer face
      // can cost more rise than the extra impulse from the shoes.
      // A glancing pass within 4 cm of the keel can clear that lip
      // entirely, leaving the shoes free to meet the following water.
      const delayed = hi + 3 * TICK_SECONDS;
      const lip = support(delayed);
      face.shortRise = lip.height - keel - delayed * vel.y > .04 &&
        rebound(vel, lip, 1) < rebound(vel, touch, 0);
    }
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
  else if (sim.tickCount % SCAN_TICKS === 0 || !faces.has(p)) c.surfClear = deepRun(sim, p);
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
  const motion = motionOf(face.display);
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
    if (c.surfClear && lead <= .41 && !s.recentTerrainScrape && !p.decohered) {
      const cue = face.shortRise ? 'SHORT RISE · NO FLAPS' :
        face.climb > 3 ? FLAP_CUE : motionOf(face.climb) + ' · NO FLAPS';
      flapCall.set(p, { cue, until: face.arrival + .08, tapped: false });
      return cue;
    }
    return motion === 'RISING' ? `RISING +${Math.round(face.display)}M/S · WAIT` : motion + ' · NO FLAPS';
  }
  return motion + (p.tier === 'velvet_saucer' ? ' · Q/E SLIDE' : ' · DIVE OR SKIP');
}
