import { CHORUS, wingSpawn } from '../sim/chorus';
import { vAdd, vSub } from '../sim/math';
import { pairedApproach } from '../sim/rendezvous';
import type { AircraftState } from '../sim/types';
import { FIXED_DT, type CraftSpawnConfig, type FluidSimEngine } from '../sim/engine';
import { adjacentWorld, carryFlight, flightOf, type FlightWorld } from '../sim/flightMastery';
import {
  approachPosition,
  classifyAtmosphereLayer,
  computeBreakoutDeltaVRemaining,
  computeWorldAtmosphereProfile,
  evaluateEntryCorridor,
} from '../sim/passage';
import { clamp } from '../sim/math';
import { ENCOUNTERS, type EncounterDefinition } from './encounters';

export const REGION_NAMES: Record<FlightWorld, string> = {
  calibration: 'Aurelia', twin_mirrors: 'Pelagia', roche_slingshot: 'Orion',
  grand_harmonic: 'Sahara', velvet_shear: 'Calypso',
  vulcan_caldera: 'Vulcan', borealis_fjord: 'Borealis',
  free_flight: 'Gaia',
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
  const prevSeq = sim.getSkillSequenceState(id);
  sim.initWorld({
    ...enc, encounterId: enc.id, expedition: true, arrivalTick: sim.tickCount,
    hudDisabledPureFlow: sim.encounter.hudDisabledPureFlow, spawns,
  });
  sim.encounter.honorScore = honor;
  if (prevSeq) sim.restoreSkillSequenceState(id, prevSeq);
  const velBearing = Math.hypot(vel.x, vel.z) > 1e-4 ? Math.atan2(vel.x, -vel.z) : Number.NaN;
  sim.passage.arrivalBearingRad = Number.isFinite(velBearing) ? velBearing : undefined;
  if (destination === adjacentWorld(from.world, 1)) {
    sim.passage.arrivalSign = -1;
  } else if (destination === adjacentWorld(from.world, -1)) {
    sim.passage.arrivalSign = 1;
  } else {
    sim.passage.arrivalSign = vel.z <= 0 ? -1 : 1;
  }
  carryCraft(sim, enc, before, sim.getPlayer()!, destination);
  if (c && wing) {
    carryCraft(sim, enc, wing, sim.aircraft.find(a => a.id === CHORUS)!, destination);
    c.pairedTransfers++;
  }
  return enc;
}

function carryCraft(
  sim: FluidSimEngine,
  enc: EncounterDefinition,
  before: AircraftState,
  next: AircraftState,
  destination: FlightWorld,
): void {
  const from = flightOf(before);
  const local = next.aero;
  const destProfile = computeWorldAtmosphereProfile(sim.gravity.system);
  const carriedFlight = carryFlight(from, destination);
  carriedFlight.karmanAltitudeM = destProfile.karmanAltitudeM;
  if (from.flowChain !== undefined) carriedFlight.flowChain = from.flowChain;
  if (from.flowSequenceLabel !== undefined) carriedFlight.flowSequenceLabel = from.flowSequenceLabel;
  Object.assign(next, {
    flight: carriedFlight, maxHarmony: before.maxHarmony,
    controls: before.controls, omega: before.omega, discCooldown: before.discCooldown,
    _physiology: before._physiology, _propulsion: before._propulsion,
    _icingFactor: before._icingFactor, _avionics: before._avionics,
    _aeroelastic: before._aeroelastic, _aeroThermo: before._aeroThermo,
    _gkSeparationX: before._gkSeparationX,
    _wagnerClLag: before._wagnerClLag, _prevAlpha: before._prevAlpha,
    _stripSeparationX: before._stripSeparationX, _stripPrevAlpha: before._stripPrevAlpha,
    _coandaAttachment: before._coandaAttachment, _tailDownwashRad: before._tailDownwashRad,
  } satisfies Partial<typeof next>);
  // Keep earned momentum and heat. A pending turn cannot complete across a boundary.
  if (next._propulsion) next._propulsion.whipWindowSec = 0;
  const a = before.aero;
  const speed = Math.hypot(next.vel.x, next.vel.y, next.vel.z);
  const karmanFraction = clamp(next.pos.y / Math.max(200, destProfile.karmanAltitudeM), 0, 2);
  const atmosphereLayer = classifyAtmosphereLayer(next.pos.y, destProfile);
  const entryCorridor = evaluateEntryCorridor(next.vel.y, speed, 0);
  const breakoutDeltaVMs = computeBreakoutDeltaVRemaining(next.pos.y, speed, next.vel.y, destProfile);
  const worldVolcanicFactor = enc.climateConfig.volcanicIntensity ?? enc.climateConfig.emberIntensity ?? 0;
  const worldAuroraFactor = enc.climateConfig.auroraIntensity ?? 0;
  Object.assign(local, {
    dynamicPressure: 0, gLoad: a.gLoad, alpha: a.alpha, beta: a.beta, icingFactor: a.icingFactor,
    throttleLever: a.throttleLever, throttleDetent: a.throttleDetent, flightLawMode: a.flightLawMode,
    antiIceActive: a.antiIceActive, boostCharge: a.boostCharge, boostLevel: a.boostLevel,
    boostActive: a.boostActive, boostOverheated: a.boostOverheated, momentumChain: a.momentumChain,
    cerebralPerfusion: a.cerebralPerfusion, adrenalineIntensity: a.adrenalineIntensity,
    greyoutFactor: a.greyoutFactor, blackoutFactor: a.blackoutFactor, redoutFactor: a.redoutFactor,
    earMuffleFactor: a.earMuffleFactor, glocActive: a.glocActive, glocRecovering: a.glocRecovering,
    agsmActive: a.agsmActive, pilotStamina: a.pilotStamina,
    pilotHeartRateBpm: a.pilotHeartRateBpm, pilotBreathRateHz: a.pilotBreathRateHz,
    pilotThermalStress: a.pilotThermalStress, motorSteadiness: a.motorSteadiness,
    flowChainRank: a.flowChainRank, flowChainTimer: a.flowChainTimer,
    lastSkillSequence: a.lastSkillSequence, timingGrade: a.timingGrade,
    suctionPumpActive: a.suctionPumpActive, boundaryLayerSuction: a.boundaryLayerSuction,
    shockCompression: a.shockCompression, hydrofoilTrim: a.hydrofoilTrim,
    reentryHeatFactor: 0, maxQFactor: 0, karmanFraction,
    atmosphereLayer, entryCorridor, breakoutDeltaVMs,
    worldVolcanicFactor, worldAuroraFactor,
  } satisfies Partial<typeof local>);
}
