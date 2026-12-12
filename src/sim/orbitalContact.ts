import type { ChorusFlight } from './chorus';
import { vAddScaled, vDot, vec3, vLenSq, vNorm, vScale, type Vec3 } from './math';
import { SPACE_ALTITUDE } from './passage';
import type { AircraftState } from './types';
import { rimImpulse, sweepRims, type RimTrack } from './rimContact';

// The orbital plot predicts only the space portion of a pass. Both
// controllers resolve actual contact with the same swept hulls.
export function rimSweep(player: RimTrack, wing: RimTrack, horizon: number) {
  if (Math.min(player.pos.y, wing.pos.y) < SPACE_ALTITUDE) return;
  return sweepRims(player, wing, horizon);
}

export function orbitalContact(player: AircraftState, wing: AircraftState, dt: number) {
  if (Math.min(player.pos.y, wing.pos.y) < SPACE_ALTITUDE) return;
  return rimImpulse(player, wing, dt);
}

export interface Breakaway {
  side: Vec3;
  coast: number;
  ticks: number;
}

// Once Velvet commands the break, her target velocity is available
// to both the pilot controller and the VHF trajectory plot. Plotting
// must never advance or retire a live maneuver.
export function breakawayAim(move: Breakaway, tick: number, desired: Vec3): Vec3 {
  if (tick >= 600) return desired;
  const lateral = move.coast + (tick < 216 ? 8 : 0);
  return vAddScaled(desired, move.side, lateral - vDot(desired, move.side));
}

/** Velvet predicts a rim strike up to 2.5 s ahead. She chooses the
 * shorter lateral exit and asks her own jets to slide across, then
 * return to the old course. No guarantees if the pilot chases her. */
export function avoidContact(c: ChorusFlight, player: AircraftState, wing: AircraftState, desired: Vec3): Vec3 {
  if (!c.breakaway) {
    const hit = rimSweep(player, wing, 2.5);
    if (!hit || hit.time < 0.05) return desired;
    let side = vNorm(vec3(hit.relative.z, 0, -hit.relative.x));
    if (vLenSq(side) < 0.5) side = vec3(1, 0, 0);
    if (vDot(side, hit.offset) < 0) side = vScale(side, -1);
    c.breakaway = { side, coast: vDot(wing.vel, side), ticks: 0 };
  }
  const move = c.breakaway;
  const aim = breakawayAim(move, move.ticks++, desired);
  if (move.ticks >= 600) c.breakaway = undefined;
  return aim;
}
