import type { AircraftState } from '../sim/types';
import type { ChorusFlight } from '../sim/chorus';
import type { Vec3 } from '../sim/math';

// Practice builds can omit the orbital provider. In linked flight use
// its metered valve position, including partial flow on a counterpulse.
// A centred, armed manifold is distinct from an unlatched main drive.
type JetFeed = Readonly<ChorusFlight> & {
  readonly orbitJets?: boolean;
  readonly jetFlow?: Readonly<Vec3>;
};

export function jetValve(p?: AircraftState): Readonly<Vec3> | undefined {
  const c: JetFeed | undefined = p?.flight?.chorus;
  return c?.orbitJets && !p?.aero.glocActive ? c.jetFlow : undefined;
}

export function leverTravel(jet: Readonly<Vec3> | undefined, throttle: number): number {
  return jet ? 0.5 + jet.z * 0.45 : throttle;
}
