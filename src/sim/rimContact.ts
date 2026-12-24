import { vAddScaled, vDot, vLenSq, vNorm, vScale, vSub } from './math';
import { SPACE_ALTITUDE } from './passage';
import type { AircraftState } from './types';

export type RimTrack = Pick<AircraftState, 'pos' | 'vel' | 'wingspan'>;

/** The rim envelope of a freely rotating saucer is a sphere of radius
 * half its span. Sweep in the shared inertial frame, before either ship
 * takes its next step. Only resolve incoming normal motion. */
export function sweepRims(player: RimTrack, wing: RimTrack, horizon: number,
  radius = (player.wingspan + wing.wingspan) / 2) {
  // Reject distant tracks without allocating vectors in the plot loop.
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
export function rimImpulse(player: AircraftState, wing: AircraftState, dt: number) {
  const hit = sweepRims(player, wing, dt);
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

/** The engine supplies only the CHORUS wing. Above the boundary the
 * orbital controller owns any contact, including rendezvous resets. */
export function atmosphericContact(player: AircraftState, wing: AircraftState, dt: number) {
  if (!player.flight?.chorus || player.decohered || wing.decohered ||
      Math.min(player.pos.y, wing.pos.y) >= SPACE_ALTITUDE) return;
  return rimImpulse(player, wing, dt);
}
