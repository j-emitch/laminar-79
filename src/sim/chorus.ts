import { observeJourney, type Journey } from '../campaign/rescue';
import { FlightTape, type CrewMemory } from '../campaign/rescueLog';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { createEmptyRawKeys } from './controlLaw';
import { bodyAxes, vDot, vLen, vSub } from './math';
import type { FlightWorld } from './flightMastery';
import type { AircraftState, RawKeyState, SimSignals } from './types';

export const CHORUS = 'chorus-01';
export type Mission = 'practice' | 'rescue' | 'reverse';

/** One flight, including passages. No pending maneuver is restored from storage. */
export class ChorusFlight {
  // Position in the player's frame, metres. Positive closure means approaching.
  range = Infinity;
  closing = 0;
  relativeSpeed = Infinity;
  right = 0;
  above = 0;
  ahead = 0;
  // Environmental energy
  soaring = false;
  netWork = 0;
  energyCue = '';
  // Ocean
  recorder = false;
  oceanCue = '';
  // Orbital navigation
  matchedSeconds = 0;
  joined = false;
  pairedTransfers = 0;
  orbitCue = '';
  // Velvet
  leading = false;
  sharedLift = false;
  exchanged = false;
  answered = false;
  wakePower = 0;
  pilotCue = '';
  // Campaign
  journey?: Journey;
  crewMemory?: CrewMemory;
  readonly tape = new FlightTape();
  objective = '';
  constructor(readonly mode: Mission, readonly start: FlightWorld) {}
}

export function wingSpawn(player: CraftSpawnConfig, world: FlightWorld): CraftSpawnConfig {
  const pos = { ...player.pos };
  const vel = { ...player.vel };
  if (world === 'roche_slingshot') {
    pos.z -= 130;
    vel.z += 8;
  } else {
    pos.z += 32;
    pos.x += 6;
  }
  return {
    id: CHORUS, name: 'Velvet Shear', tier: 'velvet_saucer', isPlayer: false,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    pos, vel, harmony: 65, autoTrim: true,
  };
}

export function measureFormation(c: ChorusFlight, player: AircraftState, wing?: AircraftState): void {
  if (!wing || wing.decohered) {
    c.range = c.relativeSpeed = Infinity;
    c.closing = c.ahead = c.right = c.above = 0;
    return;
  }
  const delta = vSub(wing.pos, player.pos);
  const relative = vSub(wing.vel, player.vel);
  const { forward, right, up } = bodyAxes(player.quat);
  c.range = vLen(delta);
  c.closing = c.range > 0 ? -vDot(relative, delta) / c.range : 0;
  c.relativeSpeed = vLen(relative);
  c.right = vDot(delta, right);
  c.above = vDot(delta, up);
  c.ahead = vDot(delta, forward);
}

/** Called before either aircraft advances. Both pilots see the same completed tick. */
export function chorusInputs(sim: FluidSimEngine, inputs: Record<string, RawKeyState>): void {
  const p = sim.getPlayer();
  const c = p?.flight?.chorus;
  if (!p || !c) return;
  const wing = sim.aircraft.find(a => a.id === CHORUS);
  c.journey?.command(inputs[p.id]);
  if (wing) inputs[wing.id] = { ...createEmptyRawKeys(), throttleMode: 'persistent' };
}

export function chorusStep(sim: FluidSimEngine, signals: SimSignals): void {
  const p = sim.getPlayer();
  const c = p?.flight?.chorus;
  if (!p || !c) return;
  const wing = sim.aircraft.find(a => a.id === CHORUS);
  measureFormation(c, p, wing);
  // Energy observation
  // Ocean observation
  // Orbital observation
  // Pilot observation
  // Expedition observation
  observeJourney(c, p, wing, signals, sim.tickCount, sim.survey?.target);
}
