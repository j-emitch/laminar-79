import { REGION_NAMES } from '../campaign/expedition';
import { FINISH, leg, type Maneuver } from '../campaign/rescueLog';
import type { ChorusFlight } from '../sim/chorus';
import type { FlightWorld } from '../sim/flightMastery';

const TASK: Record<Maneuver, string> = {
  soar: 'GLACIER WAVE', recorder: 'RECORDER', match: 'RENDEZVOUS',
  lift: 'SHARE LIFT', exchange: 'TRADE THE LEAD', divide: 'THE DIVIDE',
  home: 'SALUTE', depart: 'FOLLOW VELVET', follow: 'WATERFALL',
  receive: 'RIDE THE WAKE', drift: 'COAST', lagoon: 'LAGOON', return: 'SALUTE',
};

function exercise(c: ChorusFlight) {
  switch (c.start) {
    case 'calibration':
      if (c.glide.crosswind) return 'CROSSWIND · ' + c.glide.jet.toUpperCase();
      return c.glide.exercise === 'ridge' ? 'LIFT CHAIN' : 'SOAR';
    case 'twin_mirrors':
      if (c.surf) return 'SURF · ' + c.surf.toUpperCase();
      return c.openWater ? 'OFFSHORE · RECORDER' : 'DIVE';
    case 'roche_slingshot': return c.lyraChallenge ? 'LYRA INTERCEPT' : 'MATCH';
    case 'grand_harmonic': return c.glide.exercise === 'column' ? 'SUN COLUMN' : 'LIFT';
    case 'velvet_shear': return 'LEAD';
    case 'free_flight': return 'RETURN';
  }
}

/** The solo flight chart cannot advance in a lesson. Keep the current task
 * visible alongside the live course, even on a wrong-way departure. */
export function crewTitle(c: ChorusFlight, world: FlightWorld, route: string) {
  if (c.mode === 'practice') {
    const name = world === c.start ? exercise(c) : 'FREE FLIGHT';
    return { title: 'PRACTICE • ' + name, detail: route || 'F1 CHECKLIST • Y RETRY' };
  }
  const earned = c.journey?.stamps.length ?? 0;
  const done = earned === FINISH;
  const next = leg(c.mode, earned);
  const task = done ? c.mode === 'rescue' ? 'CHORUS HOME' : 'BOTH WAYS HOME'
    : next.crossing ? 'TO ' + REGION_NAMES[next.destination].toUpperCase() : TASK[next.maneuver];
  const title = c.mode.toUpperCase() + ' • ' + task;
  const detail = earned + '/' + FINISH + (route ? ' • ' + route : ' EARNED');
  return { title, detail };
}
