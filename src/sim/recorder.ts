import { surfCue } from './surf';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import type { ChorusFlight } from './chorus';
import { gaugePressureKPa, VENT } from './depths';
import { bodyAxes, vec3, vLen, vSub } from './math';
import type { AircraftState, SimSignals } from './types';

export const RECORDER = { x: 0, depth: 14, z: 236, radius: 11 };
export const DIVE_CUE = 'SHIFT · DIVE TO SPLASH';

export function recorderApproach(p: CraftSpawnConfig, waterLevel: number) {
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
  locked = false;
  plumeTicks = 0;
  rising = false;
  breached = false;
  airborne = false;
  stable = 0;
}

const attempts = new WeakMap<AircraftState, Pickup>();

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
  if (c.recorder) return cue(c.mode === 'practice' ? 'RECORDER SAFE' : '');
  const { x, z } = p.pos;
  const distance = Math.hypot(x - RECORDER.x, z - RECORDER.z);
  const vent = Math.hypot(x - VENT.x, z - VENT.z);
  // The contact solver validates intent and inward motion. Planing can
  // suppress the vertical speed even as the bow starts to cut the water.
  const entry = f.medium === 'entering' && p.aero.diveHeld;
  const risk = s.recentTerrainScrape || p.aero.glocActive || p.aero.glocRecovering ||
    p.decohered || (p.aero.blackoutFactor ?? 0) > .05 || (s.recentWaterSplash && !entry);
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
      a.airborne = true;
      const axes = bodyAxes(p.quat);
      const clear = (p.aero.agl ?? 0) > 8 && !p.aero.terrainProximityWarn && !p.aero.isStalled;
      const steady = axes.up.y > .86 && vLen(p.omega) < .45 && Math.abs(p.vel.y) < .42 * vLen(p.vel);
      a.stable = clear && steady && Math.abs(p.controls.pitch) < .35 ? a.stable + 1 : 0;
      if (a.stable >= 72) {
        c.recorder = true;
        c.coupled = false;
        attempts.delete(p);
        return cue('RECORDER SAFE');
      }
      return cue('LEVEL OUT · HOLD');
    }
    c.coupled = false;
    attempts.delete(p);
    if (Math.abs(x) < 24 && z > 290 && z < 445 && p.vel.z < -15 && (p.aero.agl ?? 0) < 15) {
      return cue(DIVE_CUE, true);
    }
    const bearing = (Math.round(Math.atan2(-x, z - 400) * 180 / Math.PI) + 360) % 360;
    return cue(`ENTRY ${String(bearing).padStart(3,'0')}° · ${Math.round(Math.hypot(x, z - 400))} M`);
  }
  if (a && entry) a.entry = true;
  if (!a?.entry || a.airborne) {
    c.coupled = false;
    attempts.delete(p);
    return cue('RISE · REJOIN NORTH');
  }
  if (!a.locked) {
    const gap = Math.hypot(distance, f.depthM - RECORDER.depth);
    const speed = vLen(vSub(p.vel, p.flowSample.velocity));
    // The magnetic coupling needs sustained contact. Overspeed tears it free.
    const contact = f.medium === 'submerged' && gap < RECORDER.radius && f.depthM > 5 &&
      (f.bottomClearanceM ?? 0) > 4 && speed < 65 && p.vel.z < -5;
    a.signal = contact ? a.signal + 1 : 0;
    c.coupled = a.locked = a.signal >= 24;
    if (!a.locked) {
      if (z < RECORDER.z - RECORDER.radius) return cue('MISSED · RISE');
      if (a.signal) return cue('COUPLING · HOLD');
      if (distance > 80 && f.depthM < 4) return cue('RELEASE · RIDE CURRENT');
      // Compare projected drift with the capture radius. Correct while there
      // is still room to bank or slide across the jet.
      const ahead = Math.max(0, z - RECORDER.z) / Math.max(1, -p.vel.z);
      const drift = x + p.vel.x * Math.min(1.8, ahead);
      if (Math.abs(drift) > 8) {
        const side = drift > 0 ? 'LEFT' : 'RIGHT';
        return cue((p.tier === 'velvet_saucer' ? 'SLIDE ' : 'BANK ') + side);
      }
      // Hold gauge pressure through final approach. The left value is the
      // target depth, with live range at right and actual depth on the sonar.
      const pressure = gaugePressureKPa(f.depthM, p.aero.localG ?? s.playerLocalG ?? 1);
      if (distance > 80) return cue(`RIDE JET · ${pressure} KPA`);
      if (speed >= 65) return cue('REDUCE POWER');
      return cue(`14M · ${pressure} KPA · ${Math.round(distance)}M`);
    }
  }
  // Count a real assisted climb. The thermal extends beyond the water jet
  // during a breach, so neither an airborne updraft nor proximity suffices.
  const supported = f.medium === 'submerged' && f.depthM >= 2 && vent < VENT.radius &&
    p.flowSample.velocity.y > 1 && p.controls.pitch > .12 && p.vel.y > 0;
  a.plumeTicks = supported ? a.plumeTicks + 1 : 0;
  // A jet can launch the craft clear of its footprint, but a stalled rise,
  // a second dive or coasting a plume radius past its edge ends this ascent.
  // If still in the current, a fresh sustained pull may earn another lift.
  if (p.vel.y <= 0 || vent > VENT.radius * 2 || (a.breached && f.medium === 'submerged')) {
    a.rising = a.breached = false;
    a.plumeTicks = 0;
  }
  if (a.plumeTicks >= 12) a.rising = true;
  if (f.medium === 'breaching' && !a.rising) {
    c.coupled = false;
    attempts.delete(p);
    return cue('MISSED VENT · RISE');
  }
  if (f.medium === 'breaching' && a.rising && p.vel.y > 0) a.breached = true;
  if (a.rising) {
    if (f.medium === 'breaching') return cue('RISE THROUGH SWELL');
    const assist = p.tier === 'stardust' ? 'N + SPACE · VORTEX' :
      p.tier === 'velvet_saucer' ? 'SPACE · VECTOR UP' : 'SPACE · LIFT FLAPS';
    return cue(assist);
  }
  if (vent < 50) return cue('PULL UP AT VENT');
  return cue(`LOCKED · VENT ${Math.round(vent)} M`);
}
