import type { AircraftState, RawKeyState } from '../sim/types';
import type { ChorusFlight } from '../sim/chorus';
import type { Vec3 } from '../sim/math';

// Practice builds can omit the orbital provider. In linked flight use
// its metered valve position, including partial flow on a counterpulse.
// A centred, armed manifold is distinct from an unlatched main drive.
type JetFeed = Readonly<ChorusFlight> & {
  readonly orbitJets?: boolean;
  readonly jetFlow?: Readonly<Vec3>;
};

// Authority changes on crossing this altitude, even before Space opens
// a valve. Leave the original atmospheric controls alone in solo flight.
export function jetControls(p?: AircraftState): boolean {
  return !!p?.flight?.chorus && p.pos.y >= 1100;
}

/** A physical Space press releases a previous latch. Crossing into
 * orbital controls also clears it so reentry cannot deploy a stale brake. */
export function sampleFlapLatch(
  p: AircraftState | undefined, raw: Pick<RawKeyState, 'signature'>, latched: boolean,
): boolean {
  if (!latched || raw.signature || jetControls(p)) return false;
  raw.signature = true;
  return true;
}

export function jetValve(p?: AircraftState): Readonly<Vec3> | undefined {
  const c: JetFeed | undefined = p?.flight?.chorus;
  return c?.orbitJets && !p?.aero.glocActive ? c.jetFlow : undefined;
}

export function leverTravel(jet: Readonly<Vec3> | undefined, throttle: number): number {
  return jet ? 0.5 + jet.z * 0.45 : throttle;
}
