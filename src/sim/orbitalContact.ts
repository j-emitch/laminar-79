import type { ChorusFlight } from './chorus';
import { vAddScaled, vDot, vec3, vLenSq, vNorm, vScale, vSub, type Vec3 } from './math';
import { SPACE_ALTITUDE } from './passage';
import type { AircraftState } from './types';

type RimTrack = Pick<AircraftState, 'pos' | 'vel' | 'wingspan'>;

/** The rim envelope of a freely rotating saucer is a sphere of radius
 * half its span. Sweep in the shared inertial frame, before either ship
 * takes its next step. Only resolve incoming normal motion. */
export function rimSweep(player: RimTrack, wing: RimTrack, horizon: number) {
  if (Math.min(player.pos.y, wing.pos.y) < SPACE_ALTITUDE) return;
  // Reject distant tracks without allocating vectors in the plot loop.
  const radius = (player.wingspan + wing.wingspan) / 2;
  if (Math.abs(wing.pos.z - player.pos.z) > radius + Math.abs(wing.vel.z - player.vel.z) * horizon ||
      Math.abs(wing.pos.x - player.pos.x) > radius + Math.abs(wing.vel.x - player.vel.x) * horizon) return;
  const offset = vSub(wing.pos, player.pos);
  const relative = vSub(wing.vel, player.vel);
  const inward = -vDot(offset, relative);
  if (inward <= 0) return;
  const gap = vLenSq(offset) - radius * radius;
  const determinant = inward * inward - vLenSq(relative) * gap;
  if (determinant <= 0) return;
  // Stable first root, including a shallow overlap left by acceleration.
  const time = Math.max(0, gap / (inward + Math.sqrt(determinant)));
  if (time > horizon) return;
  return { time, offset, relative };
}

/** A central, frictionless impulse. Equal and opposite momentum leaves
 * tangent motion alone and dissipates (1-e²) of normal collision energy. */
export function orbitalContact(player: AircraftState, wing: AircraftState, dt: number) {
  const hit = rimSweep(player, wing, dt);
  if (!hit) return;
  const normal = vNorm(vAddScaled(hit.offset, hit.relative, hit.time));
  const speed = -vDot(normal, hit.relative);
  const impulse = 1.42 * speed / (1 / player.mass + 1 / wing.mass);
  return {
    time: hit.time,
    player: vScale(normal, -impulse / player.mass),
    wing: vScale(normal, impulse / wing.mass),
  };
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
