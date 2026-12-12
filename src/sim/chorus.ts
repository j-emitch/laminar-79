import { SoaringLine } from './soaring';
import { interruptRecovery, recoverRecorder } from './recorder';
import { observeJourney, type Journey } from '../campaign/rescue';
import { FlightTape, type CrewMemory } from '../campaign/rescueLog';
import type { Breakaway } from './orbitalContact';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { Wingmate, velvetInputs, observeVelvet, resetVelvet } from './velvetPilot';
import { manualJets, rendezvous, velvetOrbit } from './rendezvous';
import { bodyAxes, clamp, vDot, vLen, vSub } from './math';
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
  readonly glide = new SoaringLine();
  soaring = false;
  netWork = 0;
  energyCue = '';
  // Ocean
  surf?: 'crest' | 'trough';
  openWater = false;
  surfClear = false;
  recorder = false;
  coupled = false;
  oceanCue = '';
  // Orbital navigation
  lyraChallenge = false;
  matchedSeconds = 0;
  joined = false;
  pairedTransfers = 0;
  pairReady?: boolean;
  lastOrbitTick = -1;
  interceptSec = 0;
  lyraClearance = Infinity;
  lyraIn = 0;
  wingHitIn?: number;
  lyraEscape = { x: 0, y: 0, z: 0 };
  playerBend = 0;
  gravityDrift = { x: 0, y: 0, z: 0 };
  missM = Infinity;
  burnAhead = 0;
  burnRight = 0;
  burnUp = 0;
  orbitCue = '';
  orbitReport?: string;
  orbitPlot?: string;
  orbitJets = false;
  orbitStruck = false;
  rimEscape?: { x: number; y: number; z: number };
  breakaway?: Breakaway;
  jetFlow = { x: 0, y: 0, z: 0 };
  horizonSec = 12;
  entryDirection: -1 | 0 | 1 = 0;
  settleUntil = 0;
  // Velvet
  readonly wingmate = new Wingmate();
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
  constructor(readonly mode: Mission, readonly start: FlightWorld) {
    this.leading = mode === 'reverse';
  }
}

export function wingSpawn(player: CraftSpawnConfig, world: FlightWorld): CraftSpawnConfig {
  const pos = { ...player.pos };
  const vel = { ...player.vel };
  if (world === 'roche_slingshot') {
    // An orbital contact has its own viable cruise envelope, even on a
    // last-second braking approach. Do not inherit a reversed or parked track.
    const speed = Math.hypot(vel.x, vel.z);
    const courseX = speed > 1 ? vel.x / speed : 0;
    const courseZ = speed > 1 ? vel.z / speed : -1;
    const cruise = clamp(speed - 8, 42, 148);
    pos.z += 130 * courseZ;
    pos.x += 130 * courseX;
    vel.x = cruise * courseX;
    vel.z = cruise * courseZ;
    vel.y = 0;
  } else {
    pos.z += 32;
    pos.x += world === 'grand_harmonic' || world === 'velvet_shear' ? 18 : 12;
  }
  return {
    id: CHORUS, name: 'Velvet Shear', tier: 'velvet_saucer', isPlayer: false,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    pos, vel, harmony: 65, autoTrim: world !== 'roche_slingshot',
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

/** Only for omitted wall time. A normal pause freezes an attempt in place. */
export function interruptChorus(player: AircraftState): void {
  const c = player.flight?.chorus;
  if (!c) return;
  if (!c.joined) c.lastOrbitTick = -1;
  resetVelvet(c);
  interruptRecovery(player, c);
  c.journey?.interrupt();
  c.glide.interrupt();
}

/** Called before either aircraft advances. Both pilots see the same completed tick. */
export function chorusInputs(sim: FluidSimEngine, inputs: Record<string, RawKeyState>): void {
  const p = sim.getPlayer();
  const c = p?.flight?.chorus;
  if (!p || !c) return;
  const wing = sim.aircraft.find(a => a.id === CHORUS);
  c.journey?.command(inputs[p.id]);
  if (p.pos.y >= 1100 && inputs[p.id]?.signature) inputs[p.id] = manualJets(inputs[p.id], c.jetFlow);
  c.orbitJets = !!inputs[p.id]?.jets;
  if (c.orbitJets) c.jetFlow = inputs[p.id].jets!;
  else if (c.jetFlow.x || c.jetFlow.y || c.jetFlow.z) c.jetFlow = { x: 0, y: 0, z: 0 };
  if (c.orbitStruck && (c.jetFlow.x || c.jetFlow.y || c.jetFlow.z)) c.orbitStruck = false;
  if (wing) inputs[wing.id] = wing.pos.y >= 1100
    ? velvetOrbit(c, p, wing)
    : velvetInputs(sim, c, p, wing);
}

export function chorusStep(sim: FluidSimEngine, signals: SimSignals): void {
  const p = sim.getPlayer();
  const c = p?.flight?.chorus;
  if (!p || !c) return;
  const wing = sim.aircraft.find(a => a.id === CHORUS);
  measureFormation(c, p, wing);
  // Energy observation
  const priorEnergyCue = c.glide.primary(c.energyCue);
  c.glide.observe(sim, p, c, signals);
  if (p.flight && (c.energyCue || p.flight.cue === priorEnergyCue)) p.flight.cue = c.glide.primary(c.energyCue);
  // Ocean observation
  recoverRecorder(sim, p, c, signals);
  // Orbital observation
  rendezvous(sim, c, p, wing);
  if (p.flight && (p.flight.world === 'roche_slingshot' || c.joined)) {
    p.flight.cue = c.orbitCue;
  }
  // Sun Column is a solo launch even though it shares the formation region.
  if (c.glide.exercise !== 'column' || wing || c.joined) observeVelvet(c, p, wing, sim.tickCount);
  // Expedition observation
  if (wing) {
    const { strain, liftShared, traded, saluted } = c.wingmate;
    c.crewMemory ??= { strain, liftShared, traded, saluted };
    c.crewMemory.strain = strain;
    c.crewMemory.liftShared = liftShared;
    c.crewMemory.traded = traded;
    c.crewMemory.saluted = saluted;
  }
  observeJourney(c, p, wing, signals, sim.tickCount, sim.survey?.target);
}
