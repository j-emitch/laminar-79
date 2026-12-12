import type { ChorusFlight } from '../sim/chorus';

// The shared-lift judge is absent in basic formation practice builds.
// Its consecutive counter includes both pilots' condition, the measured
// source of the wake, power and the delivered lateral maneuver.
type WingFeed = Readonly<ChorusFlight> & {
  readonly wingmate?: { readonly world?: string; readonly ticks: number };
};

export function wakePhase(c: WingFeed) {
  const m = c.wingmate;
  if (m?.world !== 'grand_harmonic') return 'work';
  if (c.sharedLift) return m.ticks > 0 && c.wakePower > 0 ? 'shared' : 'earned';
  return m.ticks > 0 ? 'hold' : 'align';
}

/** Keep the signed power even during a rejected pass. Only the pilot's
 * actual hold can advance this clock. A completed award outside the
 * live hold moves to a separate badge beside the current power. */
export function wakeProgress(c: WingFeed): string {
  switch (wakePhase(c)) {
    case 'align': return c.wakePower > 1.1 ? ' · ALIGN' : '';
    case 'hold': return ' · ' + (Math.floor(c.wingmate!.ticks / 12) / 10).toFixed(1) + 's';
    case 'shared': return c.pilotCue === 'CHORUS · COOLING' ? '' :
      c.wingmate?.carry?.earned ? ' · CARRY' : ' · SHARED';
    default: return '';
  }
}

export function greenWake(c: WingFeed): boolean {
  // A gentle, sustained exchange can meet the judge's work integral
  // without ever crossing 2 W/kg. Confirm the actual award immediately.
  const phase = wakePhase(c);
  return phase === 'work' ? c.wakePower > 2 : phase === 'shared';
}
