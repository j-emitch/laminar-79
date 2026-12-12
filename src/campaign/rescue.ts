import { ChorusFlight } from '../sim/chorus';
import { flightOf, supportRating, type FlightChart } from '../sim/flightMastery';
import { bodyAxes, type Vec3 } from '../sim/math';
import type { AircraftState, RawKeyState, SimSignals } from '../sim/types';
import { REGION_NAMES } from './expedition';
import { checkpoints, condition, FINISH, iceLimit, leg, readRescueLog, type Direction, type Maneuver, type RescueLog, type Route, type Stamp, type Tape } from './rescueLog';

export const BRIEFING: Record<Maneuver, string> = {
  soar: 'Drive lost. Cross the shear twice at idle and return faster.',
  recorder: 'Find the orange recorder in the vent channel. Surface safely.',
  match: 'Match Velvet in orbit for five seconds. Brake before the pass.',
  lift: 'Give Velvet the rising edge. Ride a dust column together.',
  exchange: 'Rock A–D–A · 1–2–1. Follow Velvet into the mist.',
  divide: 'Ice arch at 460–620 m or sea arch at 120–220 m.',
  home: 'Below 700 m, rock A–D–A · 1–2–1. Level after the reply.',
  depart: 'Rock A–D–A · 1–2–1. Settle behind Velvet.',
  follow: 'Follow Velvet through the waterfall mist.',
  receive: 'Take lift from Velvet’s rising wingtip.',
  drift: 'Above 1,200 m tap 0. Coast behind Velvet.',
  lagoon: 'Trail Velvet north or south through the lagoon at 100–220 m.',
  return: 'Below 700 m, rock A–D–A · 1–2–1 together. Level out.',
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

// Pelagia's volcanic rim lies west and northwest, with sea arches on
// both sides of the southern channel. Keep the line in the shallow centre
// of the crescent, clear of the offshore trench and the caldera.
const LAGOON = { x: 35, y: 170, z: -380 };

function overLagoon(a: AircraftState) {
  const depth = a.aero.waterDepth ?? 0;
  return !!a.aero.overWater && depth >= 2 && depth <= 16 &&
    Math.hypot(a.pos.x - LAGOON.x, a.pos.z - LAGOON.z) <= 180;
}

function onChannel(a: AircraftState) {
  return Math.abs(a.vel.z) >= 35 && Math.abs(a.vel.x) <= Math.abs(a.vel.z);
}

function inCorridor(a: AircraftState, route: Route) {
  const { x, y, z } = a.pos;
  if (!onChannel(a)) return false;
  return route === 'pass' ?
    Math.abs(x - ICE.x) < 220 && Math.abs(z - ICE.z) < 270 && y >= 460 && y <= 620 :
    Math.abs(x - REEF.x) < 150 && Math.abs(z - REEF.z) < 210 && y >= 120 && y <= 220;
}

export function launchRescue(chart: FlightChart, saved: RescueLog, direction: Direction, fresh = false) {
  if (supportRating(chart) !== 15) return;
  const log = readRescueLog(saved, true);
  if (direction === 'reverse' && log.rescue.length !== FINISH) return;
  const course = checkpoints(log, direction);
  const stamps = fresh || course.length === FINISH ? [] : course;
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
  // Restore only the local maneuver whose passage is still ahead. An
  // earlier flight's trust memory cannot stand in for new wake work.
  c.exchanged = current.crossing && current.maneuver === 'exchange';
  c.sharedLift = current.crossing && (current.maneuver === 'lift' || current.maneuver === 'receive');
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
  const limit = iceLimit(p.harmony, p.flight?.reserve ?? 0, !!p.aero.boostOverheated);
  if (limit) return limit;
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

// In vacuum the rudder jets coast for a fraction of a second after release.
// Call the throttle change on the predicted heading. Once aligned, hold the
// nose steady while the northbound velocity unwinds into a southern track.
function southTurn(p: AircraftState) {
  const { forward, up } = bodyAxes(p.quat);
  if (up.y < 0.6) return 'Level wings · turn 180°';
  const error = Math.atan2(forward.x, forward.z) + 0.32 * p.omega.y;
  if (Math.abs(error) < 0.075) return 'Centre · 180° · 50% power';
  const key = error > 0 ? 'E' : 'Q';
  return key + ' · turn 180° · ' + (Math.abs(error) > 0.5 ? '18%' : '50%') + ' power';
}

function level(p: AircraftState) {
  const axes = bodyAxes(p.quat);
  return axes.up.y > 0.93 && Math.abs(p.vel.y) < 12 && Math.abs(p.controls.roll) < 0.25;
}

function steady(p: AircraftState, verticalReference = 0) {
  return Math.abs(p.flight?.pilotG ?? 10) < 3 && Math.abs(p.vel.y - verticalReference) < 24 &&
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
  finish?: Tape;
  dirty = false;
  message = '';

  constructor(readonly direction: Direction, readonly stamps: Stamp[]) {
    this.current = leg(direction, stamps.length);
  }

  // The world changes before the next physics step certifies the crossing.
  // On that first frame and until the coast is earned, hold orbital height.
  get awaitingDrift() {
    return this.current.crossing ? this.current.maneuver === 'receive' : this.current.maneuver === 'drift';
  }

  get departing() {
    return this.current.crossing;
  }

  get approachingLagoon() {
    return !this.current.crossing && this.current.maneuver === 'lagoon';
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
    // The render frame may run several more steps before reporting. Capture
    // the moment of achievement, before the new formation orders take effect.
    this.finish = crossing ? undefined : p.flight?.chorus?.tape.snapshot(true);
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
    // Retain the achieved half of a two-part leg while the pilots recover.
    // An interruption still clears the hold and the paired plume samples.
    if (!crossing && (gap || !safe || f.transit === 1)) {
      if (maneuver === 'exchange' && c.exchanged) this.prompt = 'Mist · recover level' + vector(p, target);
      if ((maneuver === 'lift' || maneuver === 'receive') && c.sharedLift) {
        this.prompt = 'Dust · recover level' + vector(p, target);
      }
    }
    if (f.transit === 1) {
      if (crossing && f.destination === destination && cleared) {
        this.crossing = { pairedTransfers: c.pairedTransfers };
        return;
      }
      // Refuse an unearned passage. A wrong-way dip still needs the
      // altitude-aware course call below, just like the preceding tick.
      f.transit = 0.99;
      if (!crossing || f.destination === destination) {
        this.prompt = !crossing ? this.prompt || BRIEFING[maneuver] : 'Regroup with Velvet · retry the descent';
        return;
      }
    }
    if (crossing) {
      const course = this.direction === 'rescue' ? '000°' : '180°';
      const to = REGION_NAMES[destination];
      if (f.destination === destination) {
        const status = !cleared ? paired ? 'Ease off · regroup' : 'Recover · hold level'
          : f.transit >= 0.99 ? c.orbitJets ? 'Release Space · dip' : 'Dip nose to cross'
          : Math.floor(f.transit * 100) + '% · hold';
        this.prompt = to + ' · ' + course + ' · ' + status;
      } else if (c.orbitJets) {
        this.prompt = 'Release Space · ' + (p.pos.y >= 1200 ? 'turn ' + course : 'climb');
      } else if (this.direction === 'reverse') {
        this.prompt = p.pos.y < 1250 ? '180° · climb to 1,250 m · 57%' : southTurn(p);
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
      this.prompt = c.orbitJets ? 'Release Space · descend' : 'Descend below 850 m · Y for approach';
      return;
    }
    // Proximity to the moving water is expected on a commanded entry. Keep
    // the fine input cue available to the instrument hazard filter. Continue
    // to withhold the stamp until both the craft and pilot have recovered.
    if (maneuver === 'recorder') this.prompt = c.oceanCue;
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
      case 'lagoon': {
        const water = overLagoon(p) && overLagoon(wing);
        const height = Math.min(p.pos.y, wing.pos.y) > 100 && Math.max(p.pos.y, wing.pos.y) < 220;
        const aligned = onChannel(p) && onChannel(wing);
        const close = c.range >= 15 && c.range < 80;
        good = this.directed >= 12 && follow && aligned && close && height && water;
        // Lead the vertical response. The ship keeps descending after the
        // pilot centres the stick, especially in Pelagia's light gravity.
        const approach = p.pos.z > 280 && p.vel.z < -35 && p.pos.y > 220 && p.pos.y < 260;
        const descending = p.vel.y < -3 || bodyAxes(p.quat).forward.y < -0.24;
        this.prompt = approach ? descending ? 'Lagoon · centre stick' : 'Lagoon · dip 0.6 s'
          : !water ? 'Lagoon · aim 170 m' + vector(p, LAGOON)
          : !height ? 'Both at 100–220 m'
          : !aligned ? 'Lagoon · fly 000° or 180°'
          : !close || c.ahead <= 4 || !c.leading ? 'Trail Velvet · 15–79 m'
          : c.relativeSpeed >= 18 ? 'Match speed · ΔV under 18 m/s'
          : !settled || this.directed < 12 ? 'Trim level with Velvet'
          : 'Lagoon · hold ' + Math.floor(this.held / 1.2) + '%';
        break;
      }
      case 'drift': {
        // Gravity accelerates both ships. Judge motion against Velvet, and
        // check actual translational impulse including spool-down and jets.
        const coasting = !p.controls.boostRequested && p.controls.throttle === 0 &&
          p.aero.energyBudget?.poweredImpulse === 0;
        const matched = c.leading && c.ahead > 4 && c.range >= 16 && c.range <= 75 &&
          c.relativeSpeed <= 3 && steady(p, wing.vel.y) && steady(wing, p.vel.y);
        const high = Math.min(p.pos.y, wing.pos.y) >= 1200;
        good = this.cut && high && matched && coasting;
        this.prompt = !high ? 'Both above 1,200 m' : !this.cut ? BRIEFING.drift
          : !coasting ? c.orbitJets ? 'Release jets · coast' : '0 · wait for idle'
          : !matched ? 'Trail 16–75 m · ΔV ≤3 m/s'
          : 'Coast with Velvet · ' + Math.floor(this.held / 1.2) + '%';
        break;
      }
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
        this.prompt = (c.range >= 92 ? 'Mist · close to 50 m'
          : c.relativeSpeed >= 18 ? 'Mist · ΔV under 18 m/s'
          : 'Mist · alt 180 m' + vector(p, target));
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
        const heightGap = Math.abs(p.pos.y - wing.pos.y);
        const correction = !Number.isFinite(heightGap + c.range + c.relativeSpeed) ? 'Regroup with Velvet'
          : c.range < 15 ? 'Open to 15 m'
          : c.range >= 80 ? 'Close to 15–79 m'
          : heightGap > 30 ? 'Match height · within 30 m'
          : c.relativeSpeed >= 10 ? 'Match speed · ΔV under 10 m/s' : '';
        good = this.directed >= 12 && !correction && settled && !!pick;
        seconds = pass ? 1 : 2;
        const limit = mine || (theirs && 'Velvet · ' + theirs);
        const reef = p.pos.z > 220 || this.coastalApproach && p.pos.z > 0;
        this.prompt = pick ? correction ? correction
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
  if (log[j.direction].length === FINISH && j.stamps.length < FINISH) {
    (log.rerun ??= {})[j.direction] = j.stamps.slice();
  } else if (j.stamps.length >= log[j.direction].length) {
    log[j.direction] = j.stamps.slice();
    if (log.rerun) {
      delete log.rerun[j.direction];
      if (!log.rerun.rescue && !log.rerun.reverse) delete log.rerun;
    }
  }
  // A handoff can save just one frame in the new world. Keep the last
  // earned reel available until another local maneuver has been flown.
  const finish = j.finish;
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
