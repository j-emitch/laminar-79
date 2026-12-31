import { HULL_CLEARANCE } from './depths';
import { qFromAxisAngle, qMul, type Vec3 } from './math';

/** Preserve the parked heading on a walking or purely vertical transfer. */
export function deckBearing({ x, z }: Vec3, parkedYaw: number, moving: boolean): number {
  return moving && Math.hypot(x, z) >= .1 ? Math.atan2(-x, -z) : parkedYaw;
}

/** Align the aircraft with its launch vector before air loads take over.
 * Keep a little pitch above the flight path and retain a runner's bearing.
 */
export function planDeckLaunch(
  pos: Vec3, incoming: Vec3, parkedYaw: number, moving: boolean,
  floorAt: (x: number, z: number) => number
) {
  const horizontal = Math.hypot(incoming.x, incoming.z);
  const yaw = deckBearing(incoming, parkedYaw, moving);
  let fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const speed = moving ? Math.max(32, horizontal * .92) : 48;
  const minimum = moving ? .92 * Math.hypot(horizontal, incoming.y) : 0;
  const ground = floorAt(pos.x, pos.z);
  const low = pos.y < ground + 15;
  const climb = low ? 10 : moving ? 2 : 4;
  const vy = moving ? Math.max(climb, incoming.y * .92) : climb;
  const forward = Math.max(speed, Math.sqrt(Math.max(0, minimum * minimum - vy * vy)));
  // Account for climb along the corridor. A hill beyond the nose may
  // still require extra clearance, but a flat launch no longer jumps up.
  const reach = Math.max(36, forward * .75);
  const rise = .58 * vy / forward;
  const baseY = Math.max(pos.y, ground + HULL_CLEARANCE + .65);
  let y = baseY;
  for (let i = 1; i <= 6; i++) {
    const d = reach * i / 6;
    const surface = floorAt(pos.x + fx * d, pos.z + fz * d);
    y = Math.max(y, surface + HULL_CLEARANCE + .65 - rise * d);
  }
  // A sustained cliff can put the requested launch above the pilot
  // by several storeys and still leave the aircraft aimed into rock.
  // Look either side for a rising departure parallel to the ridge.
  // Keep the original line across ordinary rises and flat-topped bluffs.
  let turn = 0;
  if (moving && y - baseY > 5 && floorAt(pos.x + fx * reach * 1.5, pos.z + fz * reach * 1.5) > y + vy) {
    // A low shelf can hide a second outcrop. Allow room to steer
    // once the aircraft has cleared the first face.
    const horizon = Math.min(192, Math.max(120, forward * 2.5));
    const probes = Math.ceil(horizon / 6);
    let score = y;
    // Test the smallest departure first. Favor small heading changes
    // and penalize any corridor that would require an abrupt climb.
    for (let step = 1; step <= 8; step++) {
      const deviation = step * Math.PI / 18;
      if (baseY + 2.5 * deviation >= score) break;
      for (let side = -1; side <= 1; side += 2) {
        const angle = yaw + side * deviation;
        const dx = -Math.sin(angle), dz = -Math.cos(angle);
        let altitude = baseY;
        const limit = score - 2.5 * deviation;
        for (let i = 1; i <= probes; i++) {
          const d = horizon * i / probes;
          const x = pos.x + dx * d, z = pos.z + dz * d;
          const clearance = HULL_CLEARANCE + .65 - rise * d;
          altitude = Math.max(altitude, floorAt(x, z) + clearance);
          if (altitude >= limit) break;
          if (d <= 36) continue;
          const span = Math.min(4, (d - 36) * .1);
          const left = floorAt(x + dz * span, z - dx * span);
          const right = floorAt(x - dz * span, z + dx * span);
          altitude = Math.max(altitude, Math.max(left, right) + clearance);
          if (altitude >= limit) break;
        }
        if (altitude + 2.5 * deviation < score) {
          score = altitude + 2.5 * deviation;
          turn = side * deviation;
          fx = dx;
          fz = dz;
          y = altitude;
        }
      }
    }
  }
  const pitch = Math.min(.58, Math.atan2(vy, forward) + .024);
  return {
    y, pitch, turn,
    vel: { x: fx * forward, y: vy, z: fz * forward },
    quat: qMul(qFromAxisAngle({ x: 0, y: 1, z: 0 }, yaw + turn),
               qFromAxisAngle({ x: 1, y: 0, z: 0 }, pitch)),
  };
}
