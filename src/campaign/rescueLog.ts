import { FLIGHT_WORLDS, isFlightWorld, type FlightWorld } from '../sim/flightMastery';
import { createPropulsionState } from '../sim/propulsion';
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
export type Sample = [altitude: number, speed: number, loadTenths: number, supportPct: number,
  throttlePct: number, range: number, closing: number, wakeWatts: number, pitch: number, roll: number];
export interface Tape {
  world: FlightWorld;
  samples: Sample[];
}
export interface RescueLog {
  rescue: Stamp[];
  reverse: Stamp[];
  tape?: Tape;
}
const CAPACITY = 96;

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
    } else if (route !== undefined) break;
    const crewMemory = needWing ? readMemory(entry.crewMemory) : undefined;
    if (entry.crewMemory !== undefined && !crewMemory) break;
    result.push({ mark, player: mine, wing: theirs, route, crewMemory });
  }
  return result;
}

export function readRescueLog(raw: unknown, qualified: boolean): RescueLog {
  const value = raw && typeof raw === 'object' ? raw as Partial<RescueLog> : {};
  const rescue = qualified ? readRoute(value.rescue, 'rescue') : [];
  const reverse = rescue.length === FINISH ? readRoute(value.reverse, 'reverse') : [];
  const log: RescueLog = { rescue, reverse };
  const tape = value.tape;
  if (tape && isFlightWorld(tape.world) && Array.isArray(tape.samples) &&
    tape.samples.length > 0 && tape.samples.length <= CAPACITY && tape.samples.every(
      row => Array.isArray(row) && row.length === 10 && row.every(n => Number.isInteger(n) && Math.abs(n) < 1e7)
    )) log.tape = { world: tape.world, samples: tape.samples.map(row => [...row]) };
  return log;
}

/** Last 24 simulation seconds, sampled at 4 Hz. A handoff starts a new tape
 * because two local altitude datums cannot share a continuous trace. */
export class FlightTape {
  private frames: Sample[] = [];
  private head = 0;
  private world?: FlightWorld;

  record(p: AircraftState, tick: number): void {
    const f = p.flight;
    const c = f?.chorus;
    if (!f || !c) return;
    if (this.world !== f.world) {
      this.frames.length = this.head = 0;
      this.world = f.world;
    }
    if (tick % 30) return;
    this.frames[this.head] = [
      Math.round(p.pos.y), Math.round(Math.hypot(p.vel.x, p.vel.y, p.vel.z)),
      Math.round(10 * f.pilotG), Math.round(100 * f.reserve), Math.round(100 * p.controls.throttle),
      Number.isFinite(c.range) ? Math.round(c.range) : -1, Math.round(c.closing), Math.round(c.wakePower),
      Math.round(p.controls.pitch * 100), Math.round(p.controls.roll * 100),
    ];
    this.head = (this.head + 1) % CAPACITY;
  }

  snapshot(): Tape | undefined {
    if (this.world && this.frames.length) return {
      world: this.world, samples: this.frames.slice(this.head).concat(this.frames.slice(0, this.head)),
    };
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
