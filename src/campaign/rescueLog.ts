import { FLIGHT_WORLDS, isFlightWorld, type FlightWorld } from '../sim/flightMastery';
import { createPropulsionState } from '../sim/propulsion';
import type { ChorusFlight } from '../sim/chorus';
import type { AircraftState } from '../sim/types';

export type Direction = 'rescue' | 'reverse';
export type Route = 'pass' | 'coast';
const OUT = ['soar', 'recorder', 'match', 'lift', 'exchange', 'divide', 'home'] as const;
const BACK = ['depart', 'divide', 'follow', 'receive', 'drift', 'lagoon', 'return'] as const;
export type Maneuver = (typeof OUT | typeof BACK)[number];
export const FINISH = OUT.length * 2 - 1;

/** Every local maneuver and the crossing after it are separate earned stamps.
 * Reloading after an objective leaves its crossing still to fly. */
export function leg(direction: Direction, stamps: number) {
  const index = Math.floor(stamps / 2);
  const reverse = direction === 'reverse';
  const world = FLIGHT_WORLDS[(reverse ? 6 - index : index) % 6];
  const maneuver = (reverse ? BACK : OUT)[index];
  const crossing = stamps % 2 === 1 && stamps < FINISH;
  const destination = FLIGHT_WORLDS[(reverse ? 11 - index : index + 1) % 6];
  return {
    world, maneuver, crossing, destination,
    mark: crossing ? 'to-' + destination : maneuver,
    paired: reverse || stamps >= 4,
  };
}

interface Condition {
  support: number;
  harmony: number;
  charge: number;
  hot: boolean;
}

// The stamp records both pilots’ condition on the last tick in the arch.
// Height and speed remain live-only gates. Old checkpoints omit both.
export function iceLimit(harmony: number, support: number, hot: boolean) {
  if (harmony < 40) return 'Hull damaged';
  if (support <= 0.35) return 'Support ≤35%';
  return hot ? 'Drive hot' : '';
}

export interface CrewMemory {
  strain: number;
  liftShared: boolean;
  traded: boolean;
  saluted: boolean;
}

function readMemory(value: unknown): CrewMemory | undefined {
  if (!value || typeof value !== 'object') return;
  const { strain, liftShared, traded, saluted } = value as Partial<CrewMemory>;
  if (typeof strain !== 'number' || !(strain >= 0 && strain <= 1) ||
      typeof liftShared !== 'boolean' || typeof traded !== 'boolean' || typeof saluted !== 'boolean') return;
  return { strain, liftShared, traded, saluted };
}

export interface Stamp {
  crewMemory?: CrewMemory;
  mark: string;
  player: Condition;
  wing?: Condition;
  route?: Route;
}

// Store only bounded, integer telemetry, never player input text or live objects.
type Frame = [altitude: number, speed: number, loadTenths: number, supportPct: number,
  throttlePct: number, range: number, closing: number, wakeWatts: number, pitch: number, roll: number];
// Store the original 10 channels unchanged. New formation recordings add
// relative speed in cm/s, current lock ticks, longest lock lost this interval
// and the reason from the failing physics step. -1 means no target/timer.
type Formation = [...Frame, relative: number, lock: number, lost: number, reason: number];
export const LOCK_LIMITS = [
  '', 'Outside 16–75 m', 'Δv over 3 m/s', 'Spin over 0.45 rad/s', 'Below 1,200 m',
  'Contact', 'Collision avoidance', 'Interrupted', 'Pilot recovery', 'No partner',
] as const;

function lockLimit(c: ChorusFlight) {
  if (!Number.isFinite(c.range)) return 9;
  if (c.orbitCue === 'PILOT RECOVERY') return 8;
  if (c.orbitStruck) return 5;
  if (c.orbitCue.includes('CLIMB')) return 4;
  if (c.rimEscape && c.interceptSec <= 2.5) return 6;
  if (c.range < 16 || c.range > 75) return 1;
  if (c.relativeSpeed > 3) return 2;
  return 3;
}

// Crosswind work is cumulative over the same unpowered interval as the CRT.
// 0 before idle, 1 live, 2 last interrupted interval, 3 earned return.
export type Sample = Frame | Formation | [...Frame, horizontal: number, vertical: number,
  drag: number, net: number, phase: number];
export interface Tape {
  world: FlightWorld;
  samples: Sample[];
  /** A stop between the 4 Hz samples shortens only the last interval. */
  tailTicks?: number;
}
/** One recording per local objective and direction. Keep the wake or lead
 * exchange separately when the flight to the next landmark outlasts the reel. */
export interface Recording {
  direction: Direction;
  index: number;
  finish: Tape;
  opening?: Tape;
  route?: Route;
}

/** An unscored comparison take. Index identifies a checkpoint or, for
 * the six introductory lessons, its station on the flight school board. */
export interface Attempt {
  direction: Direction | 'practice';
  index: number;
  tape: Tape;
}

export interface RescueLog {
  attempt?: Attempt;
  rescue: Stamp[];
  reverse: Stamp[];
  tape?: Tape;
  pinnedGlide?: Tape;
  archive?: Recording[];
  /** A new trip may advance without erasing the original homecoming. */
  rerun?: Partial<Record<Direction, Stamp[]>>;
}

export function checkpoints(log: RescueLog, direction: Direction): Stamp[] {
  return log.rerun?.[direction] ?? log[direction];
}

const CAPACITY = 96;
const SAMPLE_TICKS = 30;

/** Measured from the first sample, including after the ring wraps.
 * Older recordings have no fine stop time and retain their 4 Hz spacing. */
export function sampleTick(tape: Tape, index = tape.samples.length - 1): number {
  if (index > 0 && index === tape.samples.length - 1 && tape.tailTicks !== undefined) {
    return (index - 1) * SAMPLE_TICKS + tape.tailTicks;
  }
  return index * SAMPLE_TICKS;
}

export function condition(p: AircraftState): Condition {
  return {
    support: p.flight?.reserve ?? 1, harmony: p.harmony,
    charge: p._propulsion?.boostCharge ?? 1, hot: p._propulsion?.boostOverheated ?? false,
  };
}

export function restoreCondition(p: AircraftState, saved?: Condition): void {
  if (!saved || !p.flight) return;
  p.flight.reserve = saved.support;
  p.harmony = saved.harmony;
  const drive = p._propulsion ??= createPropulsionState(p.controls.throttle);
  drive.boostCharge = p.aero.boostCharge = saved.charge;
  drive.boostOverheated = p.aero.boostOverheated = saved.hot;
}

function readCondition(raw: unknown): Condition | undefined {
  if (!raw || typeof raw !== 'object') return;
  const { support, harmony, charge, hot } = raw as Partial<Condition>;
  if (typeof support === 'number' && support >= 0 && support <= 1 &&
      typeof harmony === 'number' && harmony > 0 && harmony <= 100 &&
      typeof charge === 'number' && charge >= 0 && charge <= 1 && typeof hot === 'boolean') {
    return { support, harmony, charge, hot };
  }
}

function readRoute(raw: unknown, direction: Direction): Stamp[] {
  const result: Stamp[] = [];
  if (!Array.isArray(raw)) return result;
  for (const entry of raw.slice(0, FINISH)) {
    if (!entry || typeof entry !== 'object') break;
    const expected = leg(direction, result.length);
    const { mark, player, wing, route } = entry as Partial<Stamp>;
    const mine = readCondition(player);
    const theirs = readCondition(wing);
    const needWing = expected.paired || expected.destination === 'roche_slingshot' && expected.crossing;
    if (mark !== expected.mark || !mine || !!theirs !== needWing || (!needWing && wing !== undefined)) break;
    if (!expected.crossing && expected.maneuver === 'divide') {
      if (route !== 'pass' && route !== 'coast') break;
      if (route === 'pass' && (!theirs || iceLimit(mine.harmony, mine.support, mine.hot) ||
          iceLimit(theirs.harmony, theirs.support, theirs.hot))) break;
    } else if (route !== undefined) break;
    const crewMemory = needWing ? readMemory(entry.crewMemory) : undefined;
    if (entry.crewMemory !== undefined && !crewMemory) break;
    result.push({ mark, player: mine, wing: theirs, route, crewMemory });
  }
  return result;
}

function readTape(tape?: Tape): Tape | undefined {
  if (!tape || !isFlightWorld(tape.world) || !Array.isArray(tape.samples) ||
    tape.samples.length === 0 || tape.samples.length > CAPACITY || !Array.from(tape.samples).every(
      row => Array.isArray(row) && (row.length === 10 || row.length === 14 || row.length === 15) && row.length === tape.samples[0].length &&
        Array.from(row).every(n => Number.isInteger(n) && Math.abs(n) < 1e7) &&
        (row.length === 10 ||
          (row.length === 14 && row[10] >= -1 && row[11] >= -1 && row[11] <= 600 &&
            row[12] >= 0 && row[12] < 600 && row[13] >= 0 && row[13] < LOCK_LIMITS.length) ||
          (row.length === 15 && tape.world === 'calibration' &&
          row[14] >= 0 && row[14] <= 3 && Math.abs(row[10] + row[11] + row[12] - row[13]) <= 1))
    )) return;
  const restored: Tape = { world: tape.world, samples: tape.samples.map(row => [...row]) };
  const ticks = tape.tailTicks;
  if (ticks !== undefined && Number.isInteger(ticks) && ticks > 0 && ticks < SAMPLE_TICKS &&
      restored.samples.length > 1) restored.tailTicks = ticks;
  return restored;
}

export function readRescueLog(raw: unknown, qualified: boolean): RescueLog {
  const value = raw && typeof raw === 'object' ? raw as Partial<RescueLog> : {};
  const rescue = qualified ? readRoute(value.rescue, 'rescue') : [];
  const reverse = rescue.length === FINISH ? readRoute(value.reverse, 'reverse') : [];
  const log: RescueLog = { rescue, reverse };
  for (const direction of ['rescue', 'reverse'] as const) {
    if (log[direction].length !== FINISH) continue;
    const stamps = readRoute(value.rerun?.[direction], direction);
    if (stamps.length && stamps.length < FINISH) (log.rerun ??= {})[direction] = stamps;
  }
  const tape = readTape(value.tape);
  if (tape) log.tape = tape;
  if (value.attempt) {
    const { direction, index } = value.attempt;
    const reference = readTape(value.attempt.tape);
    const school = direction === 'practice';
    const available = Number.isInteger(index) && index >= 0 && index < FINISH &&
      (school || qualified && (direction === 'rescue' || direction === 'reverse' && rescue.length === FINISH) &&
        index <= log[direction].length);
    if (available &&
        reference && reference.samples.length > 1 && reference.samples[0].length !== 15 &&
        reference.world === (school ? FLIGHT_WORLDS[index] : leg(direction, index).world)) {
      log.attempt = { direction, index, tape: reference };
    }
  }
  const pinned = readTape(value.pinnedGlide);
  if (pinned?.samples.some(row => row.length === 15 && row[14])) log.pinnedGlide = pinned;
  if (Array.isArray(value.archive)) {
    for (const clip of value.archive.slice(0, OUT.length + BACK.length)) {
      if (!clip || typeof clip !== 'object') continue;
      const { direction, index } = clip;
      if ((direction !== 'rescue' && direction !== 'reverse') || !Number.isInteger(index) ||
        index % 2 !== 0 || index < 0 || index >= log[direction].length ||
        log.archive?.some(r => r.index === index && r.direction === direction)) continue;
      const { world, maneuver } = leg(direction, index);
      const finish = readTape(clip.finish);
      if (!finish || finish.world !== world || finish.samples.length < 2) continue;
      const opening = readTape(clip.opening);
      const saved: Recording = { direction, index, finish };
      if (maneuver === 'divide' && (clip.route === 'pass' || clip.route === 'coast')) saved.route = clip.route;
      if (opening?.world === world && opening.samples.length > 1 &&
          (maneuver === 'lift' || maneuver === 'receive' || maneuver === 'exchange')) saved.opening = opening;
      (log.archive ??= []).push(saved);
    }
  }
  return log;
}

// JSON serializes negative zero as zero. Keep the in-flight and restored
// samples exactly equal even while the direction of closure changes.
function sample(value: number) {
  return Math.round(value) + 0;
}

/** Last 24 simulation seconds, sampled at 4 Hz. Preserve the signed seat
 * extreme from all 30 physics steps in each interval. A handoff starts
 * a new tape because two local altitude datums cannot share a trace. */
export class FlightTape {
  private frames: Sample[] = [];
  private head = 0;
  private world?: FlightWorld;
  private seatPeak = 0;
  private formation = false;
  private lock = 0;
  private lost = 0;
  private reason = 0;
  private first?: { reading: Sample; ticks: number };
  private tail?: Sample;
  private tailTicks = 0;

  record(p: AircraftState, tick: number): void {
    const f = p.flight;
    const c = f?.chorus;
    if (!f || !c) return;
    if (this.world !== f.world) {
      this.frames.length = this.head = 0;
      this.first = undefined;
      this.seatPeak = this.lock = this.lost = this.reason = 0;
      this.formation = c.joined || f.world === 'roche_slingshot';
      this.world = f.world;
    }
    if (Math.abs(f.pilotG) > Math.abs(this.seatPeak)) this.seatPeak = f.pilotG;
    const frame: Frame = [
      sample(p.pos.y), sample(Math.hypot(p.vel.x, p.vel.y, p.vel.z)),
      sample(10 * this.seatPeak), sample(100 * f.reserve), sample(100 * p.controls.throttle),
      Number.isFinite(c.range) ? sample(c.range) : -1, sample(c.closing), sample(c.wakePower),
      sample(p.controls.pitch * 100), sample(p.controls.roll * 100),
    ];
    const g = c.glide;
    if (g.crosswind && f.world === 'calibration') {
      const phase = c.soaring ? 3 : g.tracking ? 1 : g.receipt ? 2 : 0;
      this.tail = [...frame, sample(g.horizontalWind), sample(g.wind - g.horizontalWind),
        sample(g.drag), sample(g.wind + g.drag), phase];
    } else if (this.formation) {
      const speed = Number.isFinite(c.relativeSpeed) ? sample(c.relativeSpeed * 100) : -1;
      const lock = f.world === 'roche_slingshot' && (!c.joined || this.lock > 0) ?
        sample(c.matchedSeconds * 120) : -1;
      if (lock >= 0 && lock < this.lock && this.lock < 600 && this.lock > this.lost) {
        this.lost = this.lock;
        this.reason = lock > 0 ? 7 : lockLimit(c);
      }
      this.lock = lock;
      this.tail = [...frame, speed, lock, this.lost, this.reason || (lock === 0 ? lockLimit(c) : 0)];
    } else this.tail = frame;
    this.tailTicks = tick % SAMPLE_TICKS;
    if (this.tailTicks) {
      if (!this.frames.length) this.first ??= { reading: this.tail, ticks: this.tailTicks };
      return;
    }
    this.first = undefined;
    this.frames[this.head] = this.tail;
    this.head = (this.head + 1) % CAPACITY;
    this.seatPeak = this.lost = this.reason = 0;
    this.tail = undefined;
  }

  snapshot(includeTail = false): Tape | undefined {
    if (!this.world) return;
    const samples = this.frames.slice(this.head).concat(this.frames.slice(0, this.head));
    if (includeTail && this.tail) {
      // A very short take can stop before even the first 4 Hz readout.
      // Anchor it to its first observed tick, never to a post-award frame.
      if (this.first && this.tailTicks > this.first.ticks) {
        return { world: this.world, samples: [this.first.reading, this.tail], tailTicks: this.tailTicks - this.first.ticks };
      }
      samples.push(this.tail);
      if (samples.length > CAPACITY) samples.shift();
      if (samples.length > 1) return { world: this.world, samples, tailTicks: this.tailTicks };
    }
    if (samples.length) return { world: this.world, samples };
  }
}

/** A Y approach resets local flight geometry. It is not a checkpoint launch.
 * The seat consumes last tick's exposure before any new control input. */
export function retainCrew(before: AircraftState, next: AircraftState) {
  if (!before.flight || !next.flight || before.id !== next.id) return;
  restoreCondition(next, condition(before));
  next._physiology = before._physiology;
  next._icingFactor = before._icingFactor;
  next.flight.pilotG = before.flight.pilotG;
  next.flight.hullG = before.flight.hullG;
  next.flight.seatShockG = before.flight.seatShockG;
  next.controls.antiIceEnabled = before.controls.antiIceEnabled;
  next.controls.flightLaw = before.controls.flightLaw;
  next.controls.governorActive = before.controls.governorActive;
  next.aero.gLoad = before.aero.gLoad;
  next.aero.blackoutFactor = before.aero.blackoutFactor;
  next.aero.redoutFactor = before.aero.redoutFactor;
  next.aero.greyoutFactor = before.aero.greyoutFactor;
}

export function mayRetry(crew: AircraftState[]) {
  return crew.length > 0 && crew.every(a => !a.decohered && a.harmony > 0 &&
    !a.aero.glocActive && !a.aero.glocRecovering);
}
