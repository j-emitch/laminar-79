import { ChorusFlight } from '../sim/chorus';
import { flightOf, supportRating, type FlightChart } from '../sim/flightMastery';
import type { AircraftState, SimSignals } from '../sim/types';
import { condition, FINISH, leg, readRescueLog, type Direction, type Maneuver, type RescueLog, type Route, type Stamp } from './rescueLog';

export const BRIEFING: Record<Maneuver, string> = {
  soar: 'Drive lost. Cross the shear twice at idle and return faster.',
  recorder: 'Find the orange recorder in the vent channel. Surface safely.',
  match: 'Match Velvet in orbit for five seconds. Brake before the pass.',
  lift: 'Ease one span sideways. Give Velvet the rising edge.',
  exchange: 'Rock A–D–A. Follow Velvet into the mist.',
  divide: 'Choose the north pass or the southern coast.',
  home: 'Below 700 m, rock A–D–A. Wait for Velvet and level out.',
  depart: 'Velvet leads. Settle behind her over the lake.',
  follow: 'Trail Velvet below 450 m through the delta.',
  receive: 'Take lift from Velvet’s rising wingtip.',
  drift: 'Coast in formation above 1,200 m. Idle both hands.',
  lagoon: 'Follow Velvet over the lagoon below 250 m.',
  return: 'Rock A–D–A together below 700 m. Level out.',
};

export const TRANSMISSIONS: Record<Maneuver, string> = {
  soar: 'Aurelia control · Last carrier tone came from the Pelagia vent.',
  recorder: 'Tape 01 · “Sheared port drive. Drifting above Castor.”',
  match: 'Velvet · “I can still trim. Give me your right wing.”',
  lift: 'Velvet · “That dust column carried both of us.”',
  exchange: 'Velvet · “I remember this bridge. Follow the spray.”',
  divide: 'Aurelia control · Two signals coming over the divide.',
  home: 'CHORUS HOME · “One last turn around the lake?”',
  depart: 'Velvet · “My turn to show you the way.”',
  follow: 'Velvet · “The spray rises before the trees.”',
  receive: 'Velvet · “Now you know where I was sitting.”',
  drift: 'Velvet · “Hear that? Just the two of us.”',
  lagoon: 'Velvet · “We left a little orange buoy down there.”',
  return: 'BOTH WAYS HOME · Two signatures on the same line.',
};

export function launchRescue(chart: FlightChart, saved: RescueLog, direction: Direction, fresh = false) {
  if (supportRating(chart) !== 15) return;
  const log = readRescueLog(saved, true);
  if (direction === 'reverse' && log.rescue.length !== FINISH) return;
  const stamps = fresh || log[direction].length === FINISH ? [] : log[direction];
  const current = leg(direction, stamps.length);
  const c = new ChorusFlight(direction, current.world);
  c.journey = new Journey(direction, stamps);
  c.joined = direction === 'reverse' || stamps.length >= 5;
  c.matchedSeconds = c.joined && direction === 'rescue' ? 5 : 0;
  c.leading = direction === 'reverse' || stamps.length >= 9;
  c.soaring = direction === 'rescue' && stamps.length >= 1;
  c.recorder = direction === 'rescue' && stamps.length >= 3;
  c.objective = c.journey.guide();
  return c;
}

function healthy(p: AircraftState) {
  return !p.decohered && p.harmony > 0 && !p.aero.glocActive && !p.aero.glocRecovering &&
    (p.aero.blackoutFactor ?? 0) < 0.05 && !p.aero.isStalled && !p.aero.terrainProximityWarn;
}

function passReady(p: AircraftState) {
  return p.harmony >= 40 && (p.flight?.reserve ?? 0) > 0.35 && !p.aero.boostOverheated &&
    Math.hypot(p.vel.x, p.vel.z) >= 65;
}

function steady(p: AircraftState) {
  return Math.abs(p.flight?.pilotG ?? 10) < 3 && Math.abs(p.vel.y) < 24 &&
    Math.hypot(p.vel.x, p.vel.z) > 35 && Math.hypot(p.omega.x, p.omega.y, p.omega.z) < 0.7;
}

/** Crew progress lives on one ChorusFlight. Never consult saved progress for
 * an active maneuver, even if another launch already completed this route. */
export class Journey {
  private current;
  private held = 0;
  private lastTick = -1;
  private crossing?: { pairedTransfers: number };
  private route?: Route;
  private answeredAt?: number;
  private prompt = '';
  dirty = false;
  message = '';

  constructor(readonly direction: Direction, readonly stamps: Stamp[]) {
    this.current = leg(direction, stamps.length);
  }

  guide() {
    if (this.stamps.length === FINISH) return TRANSMISSIONS[this.current.maneuver];
    if (this.prompt) return this.prompt;
    if (!this.current.crossing) return BRIEFING[this.current.maneuver];
    return this.direction === 'rescue' ? 'Climb above 1,200 m · 000° · dip to cross' :
      'Climb above 1,200 m · 180° · dip together';
  }

  private stamp(p: AircraftState, wing?: AircraftState) {
    const { mark, maneuver, crossing } = this.current;
    this.stamps.push({ mark, player: condition(p), wing: wing && condition(wing), route: this.route });
    this.current = leg(this.direction, this.stamps.length);
    this.dirty = true;
    this.held = 0;
    this.route = this.answeredAt = this.crossing = undefined;
    this.prompt = '';
    this.message = crossing ? this.guide() : TRANSMISSIONS[maneuver];
  }

  step(c: ChorusFlight, p: AircraftState, wing: AircraftState | undefined, s: SimSignals, tick: number) {
    const f = flightOf(p);
    this.prompt = '';
    if (this.stamps.length === FINISH || !f.expedition || supportRating(f.chart) !== 15) return;
    const { world, crossing, destination, paired, maneuver } = this.current;
    const gap = this.lastTick !== tick - 1;
    this.lastTick = tick;
    const safe = healthy(p) && !s.recentTerrainScrape && !s.recentGlocEnter && !s.recentWaterSplash;
    const together = !!wing && healthy(wing) && c.range > 3 && c.range < 180 && c.relativeSpeed < 35;
    if (this.crossing) {
      const joint = !paired || (together && c.joined && c.pairedTransfers === this.crossing.pairedTransfers + 1);
      this.crossing = undefined;
      if (!gap && f.world === destination && joint && safe && (destination !== 'roche_slingshot' || wing)) {
        this.stamp(p, wing);
        c.answered = c.exchanged = c.sharedLift = false;
        return;
      }
    }
    if (f.world !== world) {
      this.prompt = 'Missed crossing · Y to relaunch last checkpoint';
      this.held = 0;
      return;
    }
    if (f.transit === 1) {
      if (crossing && f.destination === destination && safe && (!paired || (c.joined && together))) {
        this.crossing = { pairedTransfers: c.pairedTransfers };
      } else {
        // Only the opt-in rescue holds an unearned or unaccompanied passage.
        f.transit = 0.99;
        this.prompt = !crossing ? BRIEFING[maneuver] : f.destination !== destination
          ? this.guide() : 'Regroup with Velvet · retry the descent';
      }
      return;
    }
    if (crossing) return;
    if (gap || !safe || paired && !together) {
      this.held = 0;
      this.route = this.answeredAt = undefined;
      if (maneuver === 'home' || maneuver === 'return') c.answered = false;
      if (paired && !together && maneuver !== 'match') this.prompt = c.pilotCue || 'Regroup with Velvet · Y retries this leg';
      return;
    }
    if (maneuver === 'soar') {
      this.prompt = c.energyCue;
      if (c.soaring && c.netWork > 0) this.stamp(p);
      return;
    }
    if (maneuver === 'recorder') {
      this.prompt = c.oceanCue;
      if (c.recorder && f.medium === 'air') this.stamp(p);
      return;
    }
    if (!wing) return;
    if (maneuver === 'match') {
      this.prompt = c.orbitCue;
      if (c.joined && c.matchedSeconds >= 5 && p.pos.y >= 1200 && wing.pos.y >= 1200) this.stamp(p, wing);
      return;
    }
    if (!c.joined) return;
    const settled = steady(p) && steady(wing);
    const follow = c.leading && c.ahead > 4 && c.relativeSpeed < 18 && settled;
    let good = false;
    let seconds = 1;
    switch (maneuver) {
      case 'depart': good = follow && p.pos.y < 600; break;
      case 'lagoon': good = follow && p.pos.y < 250 && wing.pos.y < 250; break;
      case 'follow': good = follow && p.pos.y < 450 && wing.pos.y < 450; break;
      case 'drift':
        good = follow && p.pos.y >= 1200 && p.controls.throttle < 0.01 && !p.controls.boostRequested;
        break;
      case 'exchange':
        good = c.exchanged && follow && p.pos.y < 600;
        if (c.exchanged) this.prompt = 'Follow Velvet · below 600 m';
        else this.prompt = c.pilotCue;
        break;
      case 'lift': case 'receive':
        this.prompt = c.pilotCue;
        good = c.sharedLift && settled && p.pos.y < 700;
        break;
      case 'divide': {
        const north = p.pos.z < -200;
        const ready = passReady(p) && passReady(wing);
        const pass = ready && north && wing.pos.z < -200 && p.pos.y > 460 && wing.pos.y > 460 &&
          p.pos.y < 750 && wing.pos.y < 750;
        const coast = p.pos.z > 220 && wing.pos.z > 220 && p.pos.y < 320 && wing.pos.y < 320;
        const pick = pass ? 'pass' : coast ? 'coast' : undefined;
        if (this.route !== pick) this.held = 0;
        this.route = pick;
        good = settled && !!pick;
        seconds = pass ? 1 : 2;
        this.prompt = pick ? (pass ? 'High pass' : 'Coral coast') + ' · hold formation'
          : ready ? 'North at 460–750 m or south below 320 m' : 'Low reserves · south to coral coast below 320 m';
        break;
      }
      case 'home': case 'return': {
        if (p.pos.y > 700 || wing.pos.y > 700 || c.range > 110 || c.relativeSpeed > 15) {
          this.answeredAt = undefined;
          c.answered = false;
          break;
        }
        if (c.answered && this.answeredAt === undefined) this.answeredAt = tick;
        if (this.answeredAt !== undefined && tick - this.answeredAt > 720) {
          this.answeredAt = undefined;
          c.answered = false;
        }
        if (this.answeredAt !== undefined) {
          this.prompt = 'Velvet answered · hold level together';
          good = settled;
        }
        break;
      }
    }
    this.held = good ? this.held + 1 : 0;
    if (this.held >= 120 * seconds) this.stamp(p, wing);
  }
}

export function observeJourney(c: ChorusFlight, p: AircraftState, wing: AircraftState | undefined,
  signals: SimSignals, tick: number) {
  c.tape.record(p, tick);
  const journey = c.journey;
  if (!journey) return;
  journey.step(c, p, wing, signals, tick);
  flightOf(p).cue = c.objective = journey.guide();
}

/** Called once after the last fixed step of the frame. A replay through an
 * earlier checkpoint cannot remove the full crossing record or reverse route. */
export function reportJourney(c: ChorusFlight, log: RescueLog): boolean {
  const j = c.journey;
  if (!j?.dirty) return false;
  j.dirty = false;
  if (j.stamps.length >= log[j.direction].length) log[j.direction] = j.stamps.slice();
  log.tape = c.tape.snapshot() ?? log.tape;
  return true;
}
