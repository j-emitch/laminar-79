import type { AircraftState, RawKeyState } from '../sim/types';
import type { ChorusFlight } from '../sim/chorus';
import type { Vec3 } from '../sim/math';

/** Altitude threshold (m) preserving the linked Chorus orbital RCS switchover bit-identically. */
export const CHORUS_RCS_ALTITUDE_M = 1100;
/** Normalized Kármán altitude fraction enabling solo expedition 6-DOF RCS controls. */
export const SOLO_RCS_KARMAN_FRAC = 0.92;
const DEFAULT_KARMAN_ALTITUDE_M = 1200;

// Practice builds can omit the orbital provider. In linked flight use
// its metered valve position, including partial flow on a counterpulse.
// A centred, armed manifold is distinct from an unlatched main drive.
type JetFeed = Readonly<ChorusFlight> & {
  readonly orbitJets?: boolean;
  readonly jetFlow?: Readonly<Vec3>;
};

/**
 * Optional runtime RCS telemetry mirrored onto `craft.flight` for solo expedition
 * flights (when `!flight.chorus`). Mirrors the Chorus `orbitJets` / `jetFlow` contract:
 * - `orbitJets`: `true` while Space routes stick/lever input through `manualJets()` (`rawKeys.jets`).
 * - `jetFlow`: normalized body-axis translation vector `{ x: right, y: up, z: forward }` in `[-1, 1]`.
 *
 * R4-B integration notes:
 * - In `src/sim/engine.ts` before `vectorInSpace()`, when
 *   `craft.flight?.expedition && !craft.flight.chorus && craft.pos.y >= SOLO_RCS_KARMAN_FRAC * karman && rawKeys.signature`,
 *   run `manualJets(rawKeys, prevFlow)` (from `src/sim/rendezvous.ts`) and mirror `orbitJets` / `jetFlow`
 *   onto `craft.flight` (reusing a scratch `{ x, y, z }` object for zero GC).
 * - Consumed by `src/render/aeroVisuals.ts` (single InstancedMesh cold-gas RCS puff emitter) and
 *   binaural pneumatic RCS voice controls in `src/audio/journeymanAudio.ts` (`undefined` when
 *   inactive, below threshold, or during G-LOC).
 */
export type SoloJetFeed = Readonly<NonNullable<AircraftState['flight']>> & {
  readonly orbitJets?: boolean;
  readonly jetFlow?: Readonly<Vec3>;
};

function effectiveKarmanAltitudeM(p: AircraftState): number {
  const raw = p.flight?.karmanAltitudeM;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 200
    ? raw
    : DEFAULT_KARMAN_ALTITUDE_M;
}

/** True strictly for solo expedition flights (`expedition && !chorus`) at or above `0.92 * karman`. */
export function isSoloRcsEnabled(p?: AircraftState): boolean {
  const f = p?.flight;
  if (!f || f.chorus || !f.expedition) return false;
  return p.pos.y >= SOLO_RCS_KARMAN_FRAC * effectiveKarmanAltitudeM(p);
}

// Authority changes on crossing this altitude, even before Space opens
// a valve. Linked Chorus stays at >= 1100 m; solo expedition engages at
// >= 0.92 * karman. Non-expedition atmospheric flights stay untouched.
export function jetControls(p?: AircraftState): boolean {
  if (p?.flight?.chorus) return p.pos.y >= CHORUS_RCS_ALTITUDE_M;
  return isSoloRcsEnabled(p);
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
  if (!p || p.aero.glocActive) return undefined;
  const c: JetFeed | undefined = p.flight?.chorus;
  if (c) return c.orbitJets ? c.jetFlow : undefined;
  if (!isSoloRcsEnabled(p)) return undefined;
  const s: SoloJetFeed | undefined = p.flight;
  return s?.orbitJets ? s.jetFlow : undefined;
}

export function leverTravel(jet: Readonly<Vec3> | undefined, throttle: number): number {
  return jet ? 0.5 + jet.z * 0.45 : throttle;
}
