import { pressureMargin, quietLimit } from './cavitation';
import { STANDARD_GRAVITY } from './gravity';
import { DIVE_CUE, surfCue } from './surf';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import type { ChorusFlight } from './chorus';
import { advanceAscent, gaugePressureKPa, VENT, waterCurrent } from './depths';
import { bodyAxes, smoothstep, vec3, vDot, vLen, vSub } from './math';
import type { AircraftState, SimSignals } from './types';

export const RECORDER = { x: 0, depth: 14, z: 236, radius: 11 };
export const COUPLING_SPEED = 65;
export const waterSpeed = (p: AircraftState) => vLen(vSub(p.vel, p.flowSample.velocity));
export { DIVE_CUE };

export function recorderApproach(p: CraftSpawnConfig, waterLevel: number, openWater = false) {
  if (openWater) {
    p.pos = vec3(0, waterLevel + 11, 850);
    p.vel = vec3(0, -6, -64);
    p.autoTrim = true;
    return;
  }
  p.pos = vec3(0, waterLevel + 4.5, 400);
  p.vel = p.tier === 'stardust' ? vec3(0, -7.5, -72) : vec3(0, -4, -62);
  p.autoTrim = true;
}

/** Temporary contact and a secure tow are distinct. No partial recovery is
 * transferable between pilots, world visits, dropped ticks or save slots. */
class Pickup {
  tick = -1;
  entry = false;
  signal = 0;
  quiet = 0;
  longest = 0;
  closest?: { gap: number; offset: number; depth: number; speed: number; limit: number; power: number };
  correction = 0;
  bankRest = 0;
  tape = false;
  safeTick = 0;
  locked = false;
  plumeTicks = 0;
  rising = false;
  breached = false;
  airborne = false;
  stable = 0;
  assist = '';
  jetCall = -1;
  jetRelease?: number;
  sinking = false;
  depthCheck = 0;
  depthCall = false;
  ringLoad = 0;
  release = false;
  exitTick = 0;
  trend = 0;
  lowerUntil = 0;
  report = '';
}

const attempts = new WeakMap<AircraftState, Pickup>();

/** The frame loop can drop time without skipping a simulation tick.
 * Discard the unfinished tow just as on a gap between observations.
 * Preserve a recovered tape and its debrief. */
export function interruptRecovery(player: AircraftState, c: ChorusFlight) {
  if (c.recorder) return;
  c.coupled = false;
  attempts.delete(player);
}

// Give the pilot time to release before the jets spool down or the flaps
// retract. The targets are velocities, so faster entries need earlier taps.
// Missing this optional window never cancels an otherwise sound rescue.
function launchCue(a: Pickup, p: AircraftState) {
  const { signature, yaw } = p.controls;
  const velvet = p.tier === 'velvet_saucer', ring = p.tier === 'stardust';
  const primed = (p._propulsion?.boostLevel ?? 0) > .2;
  if (velvet) {
    // A late vector pulse catches a faster-rising hull. Use the time
    // the pilot took to open the jets to lead the return to neutral.
    // Only the release call moves. Vectoring remains entirely manual.
    if (a.jetCall < 0) a.jetCall = a.tick;
    if (signature > .1 && a.jetRelease === undefined) {
      const response = (a.tick - a.jetCall - 1) / 120;
      a.jetRelease = 16 - 8 * smoothstep(.24, .30, response);
    }
  }
  if (!a.release && signature > .5 && p.flowSample.velocity.y > 1) {
    if (velvet && p.controls.throttle > .1) {
      const slide = vDot(p.vel, bodyAxes(p.quat).right);
      a.assist = 'JETS';
      // A jet-assisted hull can have little forward speed left after
      // listening at idle. Lead the release before the climb steepens.
      const steep = p.vel.y >= .54 * Math.hypot(p.vel.x, p.vel.z);
      a.release = steep || (Math.abs(yaw) > .35 && Math.abs(slide) > 3) || p.vel.y >= (a.jetRelease ?? 16);
    } else if (ring && primed) {
      a.assist = 'RING';
      a.release = p.vel.y >= 14;
    } else if (!velvet && !ring) {
      a.assist = 'FLAPS';
      a.release = p.vel.y >= 12;
    }
  }
  if (ring) {
    // The rim adds hull load, even when pilot protection masks the peak.
    // Hold that peak through the release so the pilot can compare runs.
    if (a.assist) a.ringLoad = Math.max(a.ringLoad, p.aero.gLoad);
    if (a.release) return `RELEASE · RING ${a.ringLoad.toFixed(1)}G`;
    if (p.aero.boostOverheated) return 'EASE OFF · COOL RING';
    if (primed && signature <= .5) return 'SPACE · CATCH JET';
    if (!primed && signature > .5) return 'N · PRIME VORTEX';
    return 'N + SPACE · VORTEX';
  }
  if (a.release) return velvet ? 'RELEASE · CENTER JETS' : 'RELEASE · RETRACT';
  return velvet ? 'Q/E + SPACE · VECTOR UP' : 'SPACE · LIFT FLAPS';
}

// Record the first clear frame only. Later corrections must not inflate the
// result. For Velvet, show signed lateral velocity in the pilot's own frame.
function breachReport(a: Pickup, p: AircraftState) {
  const slide = vDot(p.vel, bodyAxes(p.quat).right);
  const side = a.assist === 'JETS' && Math.abs(slide) > 1;
  const label = side ? slide < 0 ? 'LEFT' : 'RIGHT' : a.assist || 'RISE';
  const speed = side ? Math.abs(slide) : p.vel.y;
  return `SAFE · ${label} ${speed.toFixed(1)}M/S`;
}

function bearing(dx: number, dz: number) {
  const degrees = (Math.round(Math.atan2(dx, -dz) * 180 / Math.PI) + 360) % 360;
  return String(degrees).padStart(3, '0') + '°';
}

// The nose can be crabbing across the channel. Judge the intercept on
// ground track, keeping the compass bearing available for the turn back.
function ventCue(p: AircraftState, range: number) {
  const dx = VENT.x - p.pos.x, dz = VENT.z - p.pos.z;
  const speed = Math.hypot(p.vel.x, p.vel.z);
  const ahead = dx * p.vel.x + dz * p.vel.z;
  const cross = dz * p.vel.x - dx * p.vel.z;
  const aim = bearing(dx, dz);
  if (range < 29) return 'PULL UP AT VENT';
  if (speed < 2) return `VENT ${aim} · ${Math.round(range)} M`;
  if (ahead <= 0) return `TURN BACK · VENT ${aim}`;
  if (Math.abs(cross) > 26 * speed) {
    const side = cross > 0 ? 'RIGHT' : 'LEFT';
    return `VENT ${aim} · ${side} ${Math.round(range)}M`;
  }
  if (range < 50) return 'PULL UP AT VENT';
  return `LOCKED · VENT ${Math.round(range)} M`;
}

// The weak second track is only audible near the centre of the beam,
// free of propulsor noise and bubble collapse. Its quiet speed follows
// ambient pressure. The ordinary magnetic tow is more forgiving.
function listen(a: Pickup, p: AircraftState, gap: number, speed: number, gravity: number) {
  const f = p.flight!;
  const limit = quietLimit(pressureMargin(p, f.depthM, gravity));
  const power = Math.max(p.controls.throttle, p._propulsion?.boostLevel ?? 0);
  const pass = f.medium === 'submerged' && (f.bottomClearanceM ?? 0) > 4 && p.vel.z < -5;
  const quiet = pass && gap < 7 && Math.abs(f.depthM - RECORDER.depth) < 2.5 && speed < limit && power < .05;
  a.quiet = quiet ? a.quiet + 1 : 0;
  a.longest = Math.max(a.longest, a.quiet);
  if (a.quiet >= 24) a.tape = true;
  // Remember the actual fly-by, including the part after the tow catches.
  // The drive will be back under power by the time the pilot can read it.
  if (pass && gap < (a.closest?.gap ?? RECORDER.radius)) {
    a.closest = { gap, offset: p.pos.x - RECORDER.x, depth: f.depthM, speed, limit, power };
  }
  return Math.floor(limit);
}

function playback(a: Pickup, tick: number) {
  const elapsed = tick - a.safeTick;
  if (a.tape) {
    if (elapsed < 270) return 'SAFE · HI-FI TAPE';
    if (elapsed < 600) return '01 · DRIVE LOST AT ORION';
    if (elapsed < 930) return '01 · I CAN STILL GLIDE';
  } else if (a.closest && elapsed < 660) {
    const { gap, offset, depth, speed, limit, power } = a.closest;
    const missed = (reason: string, tip: string) => elapsed < 270 ? 'SAFE · HI-FI ' + reason : tip;
    if (a.longest && elapsed < 270) return `SAFE · HI-FI ${(a.longest / 120).toFixed(2)}/0.20S`;
    if (Math.abs(depth - RECORDER.depth) >= 2.5) {
      return missed(depth > RECORDER.depth ? 'TOO DEEP' : 'SHALLOW', `${depth.toFixed(1)}M · AIM FOR 14M`);
    }
    if (gap >= 7 || (a.longest && Math.abs(offset) > 5)) {
      const side = offset < 0 ? 'LEFT' : 'RIGHT';
      return missed('OFF LINE', `${Math.abs(offset).toFixed(1)}M ${side} · AIM CENTER`);
    }
    if (power >= .05) return missed('POWERED', `${Math.round(power * 100)}% · IDLE + NO BOOST`);
    if (speed < limit) return 'CENTER · HOLD IDLE';
    return missed('TOO FAST', `${speed.toFixed(1)}M/S · AIM ≤${Math.floor(limit)}M/S`);
  }
  return a.report;
}

// Integrate the cross-current through the glide using start, midpoint
// and end tide. Allow existing slip to decay as the hull aligns.
function driftAtRecorder(p: AircraftState, time: number, distance: number) {
  const eta = distance / Math.max(24, Math.min(32, -p.vel.z * .9));
  const flow = (u: number) => waterCurrent('saturnia_spires',
    vec3(0, 0, p.pos.z - u * distance), time + eta * u).x;
  const tide = flow(0);
  return p.pos.x + eta * (tide + 4 * flow(.5) + flow(1)) / 6 +
    (p.vel.x - tide) * Math.min(eta, 3);
}

// A brief bank at entry speed can carry Sol or Stardust across the
// entire beam. Let a tap settle before asking for another.
function bankCue(a: Pickup, p: AircraftState, time: number) {
  const distance = p.pos.z - RECORDER.z;
  if (distance <= 0 || p.vel.z >= -5) return '';
  if (Math.abs(p.controls.roll) > .12) {
    a.bankRest = a.tick + 300;
    return 'EASE ROLL';
  }
  if (a.tick < a.bankRest) return '';
  const drift = driftAtRecorder(p, time, distance);
  // Measured 0.18 s taps shifted a stock pass about 8 m at 200 m out
  // and 16 m at 300 m. Never chase the last few metres of a centred pass.
  const reach = Math.max(6, (distance - 100) * .078);
  if (Math.abs(drift) < reach) return '';
  return drift < 0 ? 'BANK RIGHT' : 'BANK LEFT';
}

// For Velvet's offshore slide, keep the correction up until the track reaches
// the centre. Dropping it at the outer edge can leave the hull still
// moving away. Tighten the aim on final for the narrower quiet beam.
function lineCorrection(a: Pickup, p: AircraftState, drift: number, offshore: boolean, distance: number, time: number) {
  const slide = p.tier === 'velvet_saucer';
  if (!slide || !offshore || a.correction * drift <= .5) a.correction = 0;
  const margin = slide && offshore && distance < 250 ? 6 : 8;
  if (Math.abs(drift) > margin) {
    // Tighten on final only if the incoming tide won't already take
    // Velvet through the centre. Never recall a slide in progress.
    if (Math.abs(drift) <= 8 && !a.correction && p.vel.z < -5 && p.pos.z > RECORDER.z &&
        Math.abs(driftAtRecorder(p, time, p.pos.z - RECORDER.z)) < 3.5) return '';
    a.correction = Math.sign(drift);
  }
  if (!a.correction) return '';
  const side = a.correction > 0 ? 'LEFT' : 'RIGHT';
  return (slide ? 'SLIDE ' : 'BANK ') + side;
}

// A long offshore run buys time to correct a deep entry while the hull
// still has speed. Project the next half-second of sink, or give an
// existing pull longer to settle. Keep the compass line during the tap.
// A response starts a settling interval before asking for another one.
function offshoreCue(a: Pickup, p: AircraftState, distance: number, steer: string) {
  const { x, z } = p.pos;
  const course = bearing(RECORDER.x - x, RECORDER.z - z);
  const depth = p.flight!.depthM;
  const projected = depth - p.vel.y * (p.vel.y < 0 ? .45 : 1.6);
  if (p.controls.pitch > .12) {
    a.depthCheck = a.tick + 144;
    a.depthCall = false;
  }
  // A gliding Saucer sheds less depth on its final idle tap. Take
  // half a metre off the early target while the jets still have power.
  if (depth < RECORDER.depth || projected < 19) a.depthCall = false;
  else if (a.tick >= a.depthCheck && projected >= (p.tier === 'velvet_saucer' ? 19.5 : 20)) a.depthCall = true;
  if (!a.depthCall && steer.startsWith('BANK')) return steer + ' · TAP 0.18S';
  if (steer) return a.depthCall ? 'TAP UP · ' + steer : steer + ' · AIM 14M';
  if (a.depthCall) return `TAP UP · 14M · ${course}`;
  return `BEACON ${course} · ${Math.round(distance)}M`;
}

export function recoverRecorder(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, s: SimSignals) {
  const f = p.flight!;
  if (f.world !== 'twin_mirrors' || c.mode === 'reverse') {
    c.oceanCue = '';
    c.coupled = false;
    attempts.delete(p);
    return;
  }
  const cue = (text: string, diving = false) => {
    c.oceanCue = text;
    if (c.mode === 'practice') f.cue = text;
    f.cueAction = diving ? 'dive' : undefined;
  };
  if (c.mode === 'practice' && c.surf) return cue(surfCue(sim, p, c, s));
  if (c.recorder) {
    const saved = attempts.get(p);
    const report = saved ? playback(saved, sim.tickCount) : 'RECORDER SAFE';
    return cue(c.mode === 'practice' ? report : '');
  }
  const { x, z } = p.pos;
  if (c.openWater && c.mode === 'practice') {
    if (f.medium === 'air' && z > 490 && p.vel.z < -12 && Math.abs(x) < 50 && !attempts.has(p)) {
      const advice = surfCue(sim, p, c, s);
      // Lead the release by the last few centimetres of a steep face.
      // A fully developed dive has momentum to spare. Late sticks still
      // need to stay down through contact.
      if (advice === DIVE_CUE && p.tier === 'stardust' && p.aero.diveHeld &&
          p.controls.pitch < -.93 && p.vel.y < -2 && (p.aero.agl ?? Infinity) < 3.5) {
        return cue('RELEASE · RIDE CURRENT', true);
      }
      return cue(advice, advice === DIVE_CUE);
    }
    c.surfClear = false;
  }
  const distance = Math.hypot(x - RECORDER.x, z - RECORDER.z);
  const vent = Math.hypot(x - VENT.x, z - VENT.z);
  // The contact solver validates intent and inward motion. Planing can
  // suppress the vertical speed even as the bow starts to cut the water.
  const entry = f.medium === 'entering' && p.aero.diveHeld;
  // A first skip may be followed by a controlled cut on the same
  // approach. Do not flash a failed pickup before there is one to lose.
  const onLine = Math.abs(x) < 24 && z > 290 && z < 445 && p.vel.z < -15 && (p.aero.agl ?? 0) < 15;
  const skim = onLine && f.medium === 'air' && !attempts.has(p);
  const risk = s.recentTerrainScrape || p.aero.glocActive || p.aero.glocRecovering ||
    p.decohered || (p.aero.blackoutFactor ?? 0) > .05 || (s.recentWaterSplash && !entry && !skim);
  if (risk) {
    c.coupled = false;
    attempts.delete(p);
    return cue('CLEAR · REJOIN NORTH');
  }
  let a = attempts.get(p);
  if (!a || sim.tickCount !== a.tick + 1) {
    c.coupled = false;
    if (f.medium !== 'air') {
      a = new Pickup();
      attempts.set(p, a);
    } else {
      attempts.delete(p);
      a = undefined;
    }
  }
  if (a) a.tick = sim.tickCount;
  if (f.medium === 'air') {
    if (a?.breached && (a.airborne || p.vel.y > 1)) {
      const slope = p.vel.y / Math.max(vLen(p.vel), 1);
      if (!a.airborne) {
        a.report = breachReport(a, p);
        a.exitTick = sim.tickCount;
        a.trend = slope;
        a.airborne = true;
      }
      const axes = bodyAxes(p.quat);
      const clear = (p.aero.agl ?? 0) > 8 && !p.aero.terrainProximityWarn && !p.aero.isStalled;
      const steady = axes.up.y > .86 && vLen(p.omega) < .45 && Math.abs(slope) < .42;
      a.stable = clear && steady && Math.abs(p.controls.pitch) < .35 ? a.stable + 1 : 0;
      if (a.stable >= 72) {
        c.recorder = true;
        c.coupled = false;
        if (c.mode !== 'practice') attempts.delete(p);
        a.safeTick = sim.tickCount;
        return cue(c.mode === 'practice' ? playback(a, sim.tickCount) : 'RECORDER SAFE');
      }
      if (a.stable) {
        a.lowerUntil = 0;
        return cue('HOLD HEADING');
      }
      // Sample the settling trend before prompting a correction. Stardust
      // often trims itself within a second. Velvet's jets can leave it
      // climbing well past that. A falling nose needs time to take effect.
      const age = sim.tickCount - a.exitTick;
      // Exponential smoothing lags a linear trend by twelve ticks.
      const steep = age >= 24 && slope > .42 && slope + (slope - a.trend) * 10 > .42;
      a.trend += (slope - a.trend) / 13;
      // With the jets still spooling down, the nose can start falling
      // well before the flight path does. Give a steep vector exit extra
      // lead, while preserving the same stable heading requirements.
      const vector = a.assist === 'JETS' && age >= 24 && slope > .56;
      // The trend can reverse as the drive spools down. Let a valid
      // correction reach the next panel sweeps and the pilot. Cancel it
      // as soon as the pilot responds or the flight path levels out.
      if (slope <= .42 || axes.forward.y <= .12 || p.controls.pitch <= -.3) a.lowerUntil = 0;
      else if ((steep || vector) && axes.forward.y > .22 && p.omega.x > (vector ? -.32 : -.16)) {
        a.lowerUntil = sim.tickCount + 40;
      }
      if (sim.tickCount < a.lowerUntil) return cue('LOWER NOSE GENTLY');
      if (slope < -.42) return cue('RAISE NOSE GENTLY');
      return cue('LEVEL WINGS · EASE OFF');
    }
    c.coupled = false;
    attempts.delete(p);
    if (onLine) {
      // When the bow has already driven down through a planing skip,
      // start the release as it settles back to the waterline.
      if (p.tier === 'stardust' && p.aero.diveHeld && p.controls.pitch < -.9 &&
          p.vel.y < .5 && (p.aero.agl ?? Infinity) < 3) return cue('RELEASE · RIDE CURRENT', true);
      return cue(DIVE_CUE, true);
    }
    return cue(`ENTRY ${bearing(-x, 400 - z)} · ${Math.round(Math.hypot(x, z - 400))} M`);
  }
  if (a && entry) a.entry = true;
  if (!a?.entry || a.airborne) {
    c.coupled = false;
    attempts.delete(p);
    return cue('RISE · REJOIN NORTH');
  }
  const gap = Math.hypot(distance, f.depthM - RECORDER.depth);
  const speed = waterSpeed(p);
  const offshore = c.openWater && c.mode === 'practice';
  const localG = p.aero.localG ?? s.playerLocalG ?? 1;
  const quiet = offshore && !a.tape && distance < 150
    ? listen(a, p, gap, speed, localG * STANDARD_GRAVITY) : 0;
  if (!a.locked) {
    // The magnetic coupling needs sustained contact. Overspeed tears it free.
    const contact = f.medium === 'submerged' && gap < RECORDER.radius && f.depthM > 5 &&
      (f.bottomClearanceM ?? 0) > 4 && speed < COUPLING_SPEED && p.vel.z < -5;
    a.signal = contact ? a.signal + 1 : 0;
    c.coupled = a.locked = a.signal >= 24;
    if (!a.locked) {
      if (z < RECORDER.z - RECORDER.radius) return cue('MISSED · RISE');
      if (a.signal) return cue('COUPLING · HOLD');
      if (!offshore && f.depthM > 2 && p.vel.y < -20) a.sinking = true;
      if (p.vel.y > -15 || p.controls.pitch > .15) a.sinking = false;
      if (a.sinking) return cue('TAP UP · AIM 14M');
      if (distance > 80 && f.depthM < 4) return cue('RELEASE · RIDE CURRENT');
      const ahead = Math.max(0, z - RECORDER.z) / Math.max(1, -p.vel.z);
      const steer = offshore && p.tier !== 'velvet_saucer' ? bankCue(a, p, sim.simTime)
        : lineCorrection(a, p, x + p.vel.x * Math.min(1.8, ahead), offshore, distance, sim.simTime);
      if (steer && !offshore) return cue(steer);
      // A slide must not hide the idle or tap call. Keep the target
      // depth alongside the steering prompt between corrections.
      if (offshore && distance > 140) return cue(offshoreCue(a, p, distance, steer));
      if (offshore && distance > 80 && p.controls.throttle > .05) return cue((steer || 'HI-FI') + ' · 0 FOR IDLE');
      if (offshore && p.controls.throttle <= .05) {
        // A short correction has time to settle before the beam. Advise
        // on the projected miss, accounting for the hull's existing climb.
        const miss = f.depthM - RECORDER.depth - p.vel.y * ahead;
        if (distance > 35 && Math.abs(miss) > 2.5) {
          if (steer) return cue(steer + (miss > 0 ? ' · TAP UP' : ' · TAP DOWN'));
          return cue(miss > 0 ? 'HI-FI · TAP UP TO 14M' : 'HI-FI · TAP DOWN TO 14M');
        }
        if (steer) return cue(`${steer} · 14M ≤${quiet}M/S`);
        return cue(`AIM 14M · HI-FI ≤${quiet}M/S`);
      }
      if (offshore && steer && speed < COUPLING_SPEED) return cue(steer + ' · AIM 14M');
      const pressure = gaugePressureKPa(f.depthM, localG);
      if (distance > 80) return cue(`RIDE JET · ${pressure} KPA`);
      if (speed >= COUPLING_SPEED) return cue('REDUCE POWER');
      return cue(`AIM 14M · ${pressure} KPA · ${Math.round(distance)}M`);
    }
  }
  // Let the quiet pass finish before asking the pilot to spool up.
  // The current carries the unpowered hull north through the beam.
  if (offshore && z > RECORDER.z - 50 && z < RECORDER.z + RECORDER.radius && p.vel.z < -5) {
    if (!a.tape && z > RECORDER.z - 7 && p.controls.throttle < .05) return cue('HI-FI · HOLD IDLE');
    if ((p.controls.throttleLever ?? p.controls.throttle) < .4 && (a.tape || p.controls.throttle < .1)) {
      return cue((a.tape ? 'HI-FI' : 'LOCKED') + ' · SHIFT TO 50%');
    }
  }
  if (!advanceAscent(a, p, vent)) {
    a.assist = '';
    a.jetCall = -1;
    a.jetRelease = undefined;
    a.ringLoad = 0;
    a.release = false;
  }
  if (f.medium === 'breaching' && !a.rising) {
    c.coupled = false;
    attempts.delete(p);
    return cue('MISSED VENT · RISE');
  }
  if (a.rising) {
    if (f.medium === 'breaching') return cue('RISE THROUGH SWELL');
    return cue(launchCue(a, p));
  }
  return cue(ventCue(p, vent));
}
