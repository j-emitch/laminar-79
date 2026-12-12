import { ChorusFlight } from '../sim/chorus';
import { flightOf, supportRating, type FlightChart } from '../sim/flightMastery';
import { bodyAxes, type Vec3 } from '../sim/math';
import type { AircraftState, RawKeyState, SimSignals } from '../sim/types';
import { REGION_NAMES } from './expedition';
import { condition, FINISH, leg, readRescueLog, type Direction, type Maneuver, type RescueLog, type Route, type Stamp, type Tape } from './rescueLog';

export const BRIEFING: Record<Maneuver, string> = {
  soar: 'Drive lost. Cross the shear twice at idle and return faster.',
  recorder: 'Find the orange recorder in the vent channel. Surface safely.',
  match: 'Match Velvet in orbit for five seconds. Brake before the pass.',
  lift: 'Give Velvet the rising edge. Ride a dust column together.',
  exchange: 'Rock A–D–A. Follow Velvet into the mist.',
  divide: 'Ice arch at 460–620 m or sea arch at 120–220 m.',
  home: 'Below 700 m, rock A–D–A. Wait for Velvet and level out.',
  depart: 'Rock A–D–A and settle behind Velvet.',
  follow: 'Follow Velvet through the waterfall mist.',
  receive: 'Take lift from Velvet’s rising wingtip.',
  drift: 'Above 1,200 m tap 0. Coast behind Velvet.',
  lagoon: 'Descend to 100–220 m over the lagoon.',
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

export function dispatch(maneuver: Maneuver, route?: Route) {
  if (maneuver !== 'divide' || !route) return TRANSMISSIONS[maneuver];
  return route === 'pass' ? 'Velvet · “Two shadows on the snow. We made the pass.”'
    : 'Velvet · “Thanks for taking the coast. I needed that.”';
}

// The same sea arch and glacial cirque seen from the traverse launch.
// A checkpoint can start off the reef, facing the arch. A continuous flight
// approaches either landmark from its own re-entry bearing.
const REEF = { x: 35, y: 175, z: 440 };
const ICE = { x: -30, y: 540, z: -535 };

function inCorridor(a: AircraftState, route: Route) {
  const { x, y, z } = a.pos;
  if (Math.abs(a.vel.z) < 35 || Math.abs(a.vel.x) > Math.abs(a.vel.z)) return false;
  return route === 'pass' ?
    Math.abs(x - ICE.x) < 220 && Math.abs(z - ICE.z) < 270 && y >= 460 && y <= 620 :
    Math.abs(x - REEF.x) < 150 && Math.abs(z - REEF.z) < 210 && y >= 120 && y <= 220;
}

export function launchRescue(chart: FlightChart, saved: RescueLog, direction: Direction, fresh = false) {
  if (supportRating(chart) !== 15) return;
  const log = readRescueLog(saved, true);
  if (direction === 'reverse' && log.rescue.length !== FINISH) return;
  const stamps = fresh || log[direction].length === FINISH ? [] : log[direction];
  const current = leg(direction, stamps.length);
  const c = new ChorusFlight(direction, current.world);
  c.journey = new Journey(direction, stamps);
  // A new reverse expedition begins with a cooled drive, but pilots remember
  // their completed rescue. Continuing a leg also carries the thermal debt.
  const memory = stamps.at(-1)?.crewMemory;
  const home = log.rescue.at(-1)?.crewMemory;
  if (memory) c.crewMemory = { ...memory };
  else if (direction === 'reverse' && !stamps.length && home) c.crewMemory = { ...home, strain: 0 };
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

// The orbital observer has already checked both live craft this tick.
// Detached flight recordings and isolated observer tests can omit its flag.
function pairReady(c: ChorusFlight & { pairReady?: boolean }, p: AircraftState, wing?: AircraftState) {
  return !!wing && c.joined && (c.pairReady ?? (
    Math.min(p.pos.y, wing.pos.y) >= 1200 && c.range >= 12 && c.range <= 140 && c.relativeSpeed < 24
  ));
}

// The northern ridge requires the energy of a 65 m/s escape at 460 m.
// Excess height can pay for speed, down to the handling floor.
function passSpeed(p: AircraftState) {
  return Math.sqrt(Math.max(48 ** 2, 65 ** 2 - 2 * 8.8 * Math.max(0, p.pos.y - 460)));
}

function passLimit(p: AircraftState) {
  if (p.harmony < 40) return 'Hull damaged';
  if ((p.flight?.reserve ?? 0) <= 0.35) return 'Support ≤35%';
  if (p.aero.boostOverheated) return 'Drive hot';
  if (Math.hypot(p.vel.x, p.vel.z) < passSpeed(p)) return `Pass needs ${Math.ceil(passSpeed(p))} m/s`;
  return '';
}

function vector(p: AircraftState, target?: Vec3) {
  if (!target) return '';
  const x = target.x - p.pos.x;
  const z = target.z - p.pos.z;
  const degrees = (Math.round(Math.atan2(x, -z) * 180 / Math.PI) + 360) % 360;
  return ` · ${String(degrees).padStart(3, '0')}° ${Math.round(Math.hypot(x, z))} m`;
}

function level(p: AircraftState) {
  const axes = bodyAxes(p.quat);
  return axes.up.y > 0.93 && Math.abs(p.vel.y) < 12 && Math.abs(p.controls.roll) < 0.25;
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
  private directed = 0;
  private cut = false;
  private salute = -Infinity;
  private lastPlume = -Infinity;
  private lastWingPlume = -Infinity;
  private finishedAt = -Infinity;

  command(input?: RawKeyState) {
    if (!input) return;
    if (input.pitchDown || input.pitchUp || input.yawLeft || input.yawRight ||
        input.rollLeft || input.rollRight) this.directed++;
    if (input.throttleCut) this.cut = true;
  }

  interrupt() {
    this.held = this.directed = 0;
    this.cut = false;
    this.lastPlume = this.lastWingPlume = this.salute = -Infinity;
    this.route = this.answeredAt = undefined;
  }
  coastalApproach = false;
  lastWasCrossing = false;
  opening?: Tape;
  dirty = false;
  message = '';

  constructor(readonly direction: Direction, readonly stamps: Stamp[]) {
    this.current = leg(direction, stamps.length);
  }

  guide() {
    if (this.stamps.length === FINISH) {
      return this.lastTick - this.finishedAt < 960 ? TRANSMISSIONS[this.current.maneuver] : '';
    }
    if (this.prompt) return this.prompt;
    if (!this.current.crossing) return BRIEFING[this.current.maneuver];
    const course = this.direction === 'rescue' ? '000°' : '180°';
    return REGION_NAMES[this.current.destination] + ' · ' + course + ' · climb above 1,200 m';
  }

  private stamp(p: AircraftState, wing?: AircraftState) {
    const { mark, maneuver, crossing } = this.current;
    const memory = wing && p.flight?.chorus?.crewMemory;
    this.lastWasCrossing = crossing;
    if (crossing) this.opening = undefined;
    this.stamps.push({
      mark, player: condition(p), wing: wing && condition(wing), route: this.route,
      crewMemory: memory && { ...memory },
    });
    this.current = leg(this.direction, this.stamps.length);
    this.dirty = true;
    this.interrupt();
    this.crossing = undefined;
    if (this.stamps.length === FINISH) this.finishedAt = this.lastTick;
    this.prompt = '';
    this.message = crossing ? this.guide() : dispatch(maneuver, this.stamps.at(-1)?.route);
  }

  step(c: ChorusFlight, p: AircraftState, wing: AircraftState | undefined, s: SimSignals, tick: number, target?: Vec3) {
    const f = flightOf(p);
    this.prompt = '';
    if (this.stamps.length === FINISH || !f.expedition || supportRating(f.chart) !== 15) {
      this.lastTick = tick;
      return;
    }
    const { world, crossing, destination, paired, maneuver } = this.current;
    const gap = this.lastTick >= 0 && this.lastTick !== tick - 1;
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
    const cleared = safe && (!paired || together && pairReady(c, p, wing));
    if (f.transit === 1) {
      if (crossing && f.destination === destination && cleared) {
        this.crossing = { pairedTransfers: c.pairedTransfers };
      } else {
        // Only the opt-in rescue holds an unearned or unaccompanied passage.
        f.transit = 0.99;
        this.prompt = !crossing ? BRIEFING[maneuver] : f.destination !== destination
          ? this.guide() : 'Regroup with Velvet · retry the descent';
      }
      return;
    }
    if (crossing) {
      const course = this.direction === 'rescue' ? '000°' : '180°';
      const to = REGION_NAMES[destination];
      if (f.destination === destination) {
        const status = !cleared ? paired ? 'Ease off · regroup' : 'Recover · hold level'
          : f.transit >= 0.99 ? 'Dip nose to cross' : Math.floor(f.transit * 100) + '% · hold';
        this.prompt = to + ' · ' + course + ' · ' + status;
      } else if (p.pos.y >= 1200) {
        this.prompt = to + ' · turn ' + course + ' · hold for 900 m';
      } else {
        this.prompt = to + ' · ' + course + ' · climb above 1,200 m';
      }
      return;
    }
    // Arrival re-arms the passage below the cloud deck. Give a usable
    // descent cue before the local close-formation task begins.
    if (p.pos.y >= 850 && maneuver !== 'match' && maneuver !== 'drift' && maneuver !== 'soar') {
      this.interrupt();
      this.prompt = 'Descend below 850 m · Y for approach';
      return;
    }
    if (gap || !safe || paired && !together) {
      this.interrupt();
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
      case 'lagoon':
        good = this.directed >= 12 && follow && p.pos.y > 100 && p.pos.y < 220 && wing.pos.y < 240;
        break;
      case 'drift':
        good = this.cut && follow && p.pos.y >= 1200 && p.controls.throttle < 0.01 && !p.controls.boostRequested;
        break;
      case 'exchange': case 'follow': {
        if (maneuver === 'exchange' && !c.exchanged) {
          this.prompt = c.pilotCue;
          break;
        }
        if (maneuver === 'exchange') this.opening ??= c.tape.snapshot();
        // Both aircraft must encounter real spray in sequence. The broad
        // curtain also supports a high pass above the karst bridge.
        if ((p.aero.waterfallProximity ?? 0) > 0.2) this.lastPlume = tick;
        if ((wing.aero.waterfallProximity ?? 0) > 0.2) this.lastWingPlume = tick;
        this.prompt = 'Mist · trail at 180 m' + vector(p, target);
        good = this.directed >= 12 && follow && tick - Math.min(this.lastPlume, this.lastWingPlume) < 600;
        if (good) this.prompt = 'Mist clear · hold formation';
        break;
      }
      case 'lift': case 'receive':
        if (!c.sharedLift) {
          this.prompt = c.pilotCue;
          break;
        }
        this.opening ??= c.tape.snapshot();
        if (p.flowSample.thermalUpdraft > 4 && p.vel.y > 0) this.lastPlume = tick;
        if (wing.flowSample.thermalUpdraft > 4 && wing.vel.y > 0) this.lastWingPlume = tick;
        this.prompt = 'Dust · aim for 210 m' + vector(p, target);
        good = settled && p.pos.y < 700 && tick - Math.min(this.lastPlume, this.lastWingPlume) < 600;
        if (good) this.prompt = 'Lift shared · steady';
        break;
      case 'divide': {
        const mine = passLimit(p);
        const theirs = passLimit(wing);
        const ready = !mine && !theirs;
        const pass = ready && inCorridor(p, 'pass') && inCorridor(wing, 'pass');
        const coast = inCorridor(p, 'coast') && inCorridor(wing, 'coast');
        const pick = pass ? 'pass' : coast ? 'coast' : undefined;
        if (this.route !== pick) this.held = 0;
        this.route = pick;
        const pairedLine = c.range >= 15 && c.range < 80 && c.relativeSpeed < 10 &&
          Math.abs(p.pos.y - wing.pos.y) <= 30;
        good = this.directed >= 12 && pairedLine && settled && !!pick;
        seconds = pass ? 1 : 2;
        const limit = mine || (theirs && 'Velvet · ' + theirs);
        const reef = p.pos.z > 220 || this.coastalApproach && p.pos.z > 0;
        this.prompt = pick ? !pairedLine ? 'Close to 15–80 m · match height'
          : this.directed < 12 ? 'Trim your line with Velvet'
          : !settled ? 'Ease level with Velvet'
          : (pass ? 'Ice arch' : 'Sea arch') + ' · hold ' + Math.floor(this.held / (1.2 * seconds)) + '%'
          : reef ? 'Sea arch · 120–220 m' + vector(p, REEF)
          : limit ? limit + ' · coast 120–220 m'
          : 'Ice arch · 460–620 m' + vector(p, ICE);
        break;
      }
      case 'depart': case 'home': case 'return': {
        if (p.controls.wingRockSalutePulse) this.salute = tick;
        if (p.pos.y > 700 || wing.pos.y > 700 || c.range > 110 || c.relativeSpeed > 15) {
          this.answeredAt = undefined;
          c.answered = false;
          break;
        }
        if (c.answered && this.answeredAt === undefined && tick - this.salute < 480) this.answeredAt = tick;
        if (this.answeredAt !== undefined && tick - this.answeredAt > 720) {
          this.answeredAt = undefined;
          c.answered = false;
        }
        if (this.answeredAt !== undefined) {
          this.prompt = 'Velvet answered · hold level together';
          good = settled && level(p) && level(wing) && (maneuver !== 'depart' || follow);
        }
        break;
      }
    }
    this.held = good ? this.held + 1 : 0;
    if (this.held >= 120 * seconds) this.stamp(p, wing);
  }
}

export function observeJourney(c: ChorusFlight, p: AircraftState, wing: AircraftState | undefined,
  signals: SimSignals, tick: number, target?: Vec3) {
  c.tape.record(p, tick);
  const journey = c.journey;
  if (!journey) return;
  journey.step(c, p, wing, signals, tick, target);
  flightOf(p).cue = c.objective = journey.guide();
}

/** Called once after the last fixed step of the frame. A replay through an
 * earlier checkpoint cannot remove the full crossing record or reverse route. */
export function reportJourney(c: ChorusFlight, log: RescueLog): boolean {
  const j = c.journey;
  if (!j?.dirty) return false;
  j.dirty = false;
  if (j.stamps.length >= log[j.direction].length) log[j.direction] = j.stamps.slice();
  // A handoff can save just one frame in the new world. Keep the last
  // earned reel available until another local maneuver has been flown.
  const finish = j.lastWasCrossing ? undefined : c.tape.snapshot();
  if (finish && finish.samples.length > 1) {
    const index = j.stamps.length - 1;
    const direction = j.direction;
    const clip = { direction, index, finish, opening: j.opening, route: j.stamps[index].route };
    const archive = log.archive ?? [];
    log.archive = [clip, ...archive.filter(r => r.index !== index || r.direction !== direction)];
    log.tape = finish;
  }
  return true;
}
