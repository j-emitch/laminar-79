import type { EncounterDefinition } from './encounters';
import type { CraftSpawnConfig, FluidSimEngine } from '../sim/engine';
import type { AircraftState, CraftTierId } from '../sim/types';
import { type ChorusFlight, wingSpawn } from '../sim/chorus';
import { lyraApproach } from '../sim/highOrbit';
import { surfApproach } from '../sim/surf';
import { DIVE_CUE, recorderApproach } from '../sim/recorder';
import { saharaApproach, calypsoApproach } from '../sim/velvetPilot';
import { restoreCondition, retainCrew } from './rescueLog';

import { sunApproach } from '../sim/sunColumn';
import { ridgeApproach } from '../sim/liftChain';
import { crosswindApproach, soarApproach } from '../sim/soaring';

/** The hangar queue applies on the next new flight. During a retry, the
 * weather card and the spawn must both belong to the pilot's current hull. */
export function crewApproach(
  enc: EncounterDefinition, chorus: ChorusFlight | undefined,
  queued: CraftTierId, active?: Pick<AircraftState, 'tier'>,
) {
  const playerTier = active?.tier ?? queued;
  if (chorus?.glide.exercise === 'column') {
    enc = { ...enc, ...sunApproach() };
    chorus.energyCue = '0 · CUT POWER';
  } else if (chorus?.start === 'calibration' && !chorus.joined) {
    const layer = enc.shearLayers[0];
    const launch = chorus.glide.exercise === 'ridge' ? ridgeApproach(layer, enc.thermals, playerTier) :
      chorus.glide.crosswind ? crosswindApproach(layer, playerTier, chorus.glide.jet) : soarApproach(layer, playerTier);
    enc = { ...enc, ...launch };
    chorus.energyCue = '0 · CUT POWER';
  }
  return { enc, playerTier };
}

/** The local flight line applies to new sorties and retries only.
 * Crossings carry both real flight paths through transfer(). */
export function positionCrew(enc: EncounterDefinition, chorus: ChorusFlight, spawns: CraftSpawnConfig[]) {
  if (chorus.glide.exercise === 'column') return;
  if (chorus.start === 'velvet_shear') calypsoApproach(spawns[0]);
  if (chorus.start === 'grand_harmonic') saharaApproach(spawns[0]);
  if (chorus.mode === 'practice' && chorus.surf) {
    surfApproach(spawns[0], enc.terrainConfig.waterLevel!);
  } else if (chorus.start === 'twin_mirrors' && chorus.mode !== 'reverse') {
    const open = chorus.mode === 'practice' && chorus.openWater;
    recorderApproach(spawns[0], enc.terrainConfig.waterLevel!, open);
    if (!open) chorus.oceanCue = DIVE_CUE;
  }
  if (chorus.start === 'twin_mirrors' && chorus.journey?.approachingLagoon) {
    // Give the pair ten seconds to descend through the southern channel.
    spawns[0].pos = { x: 25, y: 235, z: 580 };
  }
  if (chorus.start === 'free_flight' && chorus.journey?.coastalApproach) {
    spawns[0].pos = { x: 35, y: 235, z: 1250 };
  }
  if (chorus.start === 'roche_slingshot') {
    spawns[0].pos = { x: 0, y: 1550, z: 300 };
    spawns[0].vel = { x: 0, y: 0, z: -80 };
    spawns[0].autoTrim = false;
  }
  if (chorus.joined || (chorus.start !== 'calibration' && chorus.start !== 'twin_mirrors')) {
    if (chorus.start !== 'roche_slingshot') chorus.joined = true;
    const wing = wingSpawn(spawns[0], chorus.start);
    if (chorus.lyraChallenge) lyraApproach(spawns[0], wing);
    if (chorus.joined && (chorus.leading || chorus.start === 'roche_slingshot')) {
      const player = spawns[0];
      const offset = chorus.start === 'grand_harmonic';
      wing.pos = {
        ...player.pos, x: player.pos.x + (offset ? 18 : 10),
        z: player.pos.z + (offset ? -32 : chorus.leading ? -38 : 38),
      };
      wing.vel = { ...player.vel };
    }
    spawns.push(wing);
  }
}

/** Retry retains live crew limits. Relaunch restores the validated checkpoint. */
export function prepareCrew(sim: FluidSimEngine, chorus: ChorusFlight, retry?: AircraftState[]) {
  const launched = sim.getPlayer();
  if (chorus?.crewMemory) Object.assign(chorus.wingmate, chorus.crewMemory);
  if (retry) {
    for (const craft of sim.aircraft) {
      const before = retry.find(a => a.id === craft.id);
      if (before) retainCrew(before, craft);
    }
  } else if (chorus?.journey && launched) {
    const last = chorus.journey.stamps.at(-1);
    restoreCondition(launched, last?.player);
    if (sim.aircraft[1]) restoreCondition(sim.aircraft[1], last?.wing);
  }
}
