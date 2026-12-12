import { CHORUS, wingSpawn } from '../sim/chorus';
import { vAdd, vSub } from '../sim/math';
import { pairedApproach } from '../sim/rendezvous';
import type { AircraftState } from '../sim/types';
import { FIXED_DT, type CraftSpawnConfig, type FluidSimEngine } from '../sim/engine';
import { adjacentWorld, carryFlight, flightOf, type FlightWorld } from '../sim/flightMastery';
import { approachPosition } from '../sim/passage';
import { ENCOUNTERS, type EncounterDefinition } from './encounters';

export const REGION_NAMES: Record<FlightWorld, string> = {
  calibration: 'Aurelia', twin_mirrors: 'Pelagia', roche_slingshot: 'Orion',
  grand_harmonic: 'Sahara', velvet_shear: 'Calypso', free_flight: 'Gaia',
};

export function region(world: FlightWorld): EncounterDefinition {
  const enc = ENCOUNTERS.find(e => e.id === world)!;
  return {
    ...enc, title: 'Expedition', actLabel: REGION_NAMES[world],
    rewardXp: 0, rewardCredits: 0, rivals: [], calibrationRings: [], skylabActive: false,
  };
}

/** A nominal 120 Hz frame can fall just below one tick when subtracting
 * timestamps. The boundary and physics loop must agree on the same frame. */
export function flightStepDue(accumulator: number): boolean {
  return accumulator + 1e-9 >= FIXED_DT;
}

/** Called between frames. Only translation changes reference frame. Keep airframe
 * history, re-sample local fields and seed energy in the new gravity datum. */
export function transfer(sim: FluidSimEngine): EncounterDefinition | null {
  const before = sim.getPlayer();
  if (!before || before.decohered || sim.encounter.phase !== 'active') return null;
  const from = flightOf(before);
  if (!from.expedition || !from.destination || from.transit !== 1) return null;
  const destination = from.destination;
  const c = from.chorus;
  const wing = sim.aircraft.find(a => a.id === CHORUS);
  if (c && (c.joined || wing || from.world === 'roche_slingshot') &&
      (!c.joined || !wing || !pairedApproach(before, wing))) {
    from.transit = 0.99;
    return null;
  }
  const enc = region(destination);
  const { id, name, tier, upgrades, harmony, vel, quat } = before;
  const pos = approachPosition(before.pos.y, vel);
  const spawn: CraftSpawnConfig = { id, name, tier, upgrades, harmony, vel, quat, pos, isPlayer: true };
  const spawns = [spawn];
  if (c && wing) {
    // One translation for both craft. No forced alignment, velocity reset
    // or fresh cradle when a close wingman crosses with the leader.
    spawns.push({
      id: wing.id, name: wing.name, tier: wing.tier, upgrades: wing.upgrades,
      harmony: wing.harmony, vel: wing.vel, quat: wing.quat, isPlayer: false,
      pos: vAdd(pos, vSub(wing.pos, before.pos)),
    });
  } else if (c && destination === 'roche_slingshot') {
    if (!c.recorder && c.mode !== 'practice') {
      from.transit = 0.99;
      c.orbitCue = 'RECOVER RECORDER';
      return null;
    }
    spawns.push(wingSpawn(spawn, destination));
  }
  const honor = sim.encounter.honorScore;
  sim.initWorld({
    ...enc, encounterId: enc.id, expedition: true, arrivalTick: sim.tickCount,
    hudDisabledPureFlow: sim.encounter.hudDisabledPureFlow, spawns,
  });
  sim.encounter.honorScore = honor;
  sim.passage.arrivalSign = from.destination === adjacentWorld(from.world, 1) ? -1 : 1;
  carryCraft(before, sim.getPlayer()!, destination);
  if (c && wing) {
    carryCraft(wing, sim.aircraft.find(a => a.id === CHORUS)!, destination);
    c.pairedTransfers++;
  }
  return enc;
}

function carryCraft(before: AircraftState, next: AircraftState, destination: FlightWorld): void {
  const from = flightOf(before);
  const local = next.aero;
  Object.assign(next, {
    flight: carryFlight(from, destination), maxHarmony: before.maxHarmony,
    controls: before.controls, omega: before.omega, discCooldown: before.discCooldown,
    _physiology: before._physiology, _propulsion: before._propulsion,
    _icingFactor: before._icingFactor, _avionics: before._avionics,
    _aeroelastic: before._aeroelastic, _gkSeparationX: before._gkSeparationX,
    _wagnerClLag: before._wagnerClLag, _prevAlpha: before._prevAlpha,
    _stripSeparationX: before._stripSeparationX, _stripPrevAlpha: before._stripPrevAlpha,
    _coandaAttachment: before._coandaAttachment, _tailDownwashRad: before._tailDownwashRad,
  } satisfies Partial<typeof next>);
  // Keep earned momentum and heat. A pending turn cannot complete across a boundary.
  if (next._propulsion) next._propulsion.whipWindowSec = 0;
  const a = before.aero;
  Object.assign(local, {
    dynamicPressure: 0, gLoad: a.gLoad, alpha: a.alpha, beta: a.beta, icingFactor: a.icingFactor,
    throttleLever: a.throttleLever, throttleDetent: a.throttleDetent, flightLawMode: a.flightLawMode,
    antiIceActive: a.antiIceActive, boostCharge: a.boostCharge, boostLevel: a.boostLevel,
    boostActive: a.boostActive, boostOverheated: a.boostOverheated, momentumChain: a.momentumChain,
    cerebralPerfusion: a.cerebralPerfusion, adrenalineIntensity: a.adrenalineIntensity,
    greyoutFactor: a.greyoutFactor, blackoutFactor: a.blackoutFactor, redoutFactor: a.redoutFactor,
    earMuffleFactor: a.earMuffleFactor, glocActive: a.glocActive, glocRecovering: a.glocRecovering,
  } satisfies Partial<typeof local>);
}
