import { clamp } from './math';
import type { AircraftState, EncounterRuntimeState, HonorEvent } from './types';

export interface CombatStepOutcome {
  playerHitConfirmed: boolean;
  playerResonanceLocking: boolean;
  newHonorEvents: HonorEvent[];
}
export type CombatStepResult = CombatStepOutcome;

const EMPTY_HONOR_EVENTS: HonorEvent[] = [];

function recordHonor(
  encounter: EncounterRuntimeState,
  out: HonorEvent[] | null,
  simTime: number,
  kind: HonorEvent['kind'],
  delta: number,
  description: string
): HonorEvent[] {
  encounter.honorScore = clamp(encounter.honorScore + delta, 0, 100);
  const evt: HonorEvent = { time: simTime, kind, delta, description };
  encounter.honorEvents.push(evt);
  if (encounter.honorEvents.length > 32) encounter.honorEvents.shift();
  if (out) {
    out.push(evt);
    return out;
  }
  return [evt];
}

/**
 * Fluid-native combat & Honor system:
 * 1. Resonance Lock: Hold F/J with rival inside forward laminar cone (<= 18 deg, <= 520m)
 *    WHILE your own airflow is cleanly attached (stallMargin > 0.32) to drain their Harmony!
 * 2. Wake-as-Weapon: Draping trailing vortices across a rival's path induces violent roll & drains Harmony.
 * 3. Honor Code: Wing-rock salute (A-D-A), sparing stalled rivals, avoiding cheap shots.
 */
export function stepCombatAndHonor(
  aircraft: AircraftState[],
  encounter: EncounterRuntimeState,
  dt: number,
  simTime: number,
  recentDiscHits: Array<{ ownerId: string; target: AircraftState; wasTargetStalled: boolean }>,
  honorCooldowns: Map<string, number>,
  salute: boolean,
  out?: CombatStepResult
): CombatStepResult {
  let newHonorEvents: HonorEvent[] | null = null;
  let playerHitConfirmed = false;
  let playerResonanceLocking = false;

  let player: AircraftState | undefined;
  for (let i = 0; i < aircraft.length; i++) {
    if (aircraft[i].isPlayer) {
      player = aircraft[i];
      break;
    }
  }

  // Decay cooldowns
  for (const [k, v] of honorCooldowns.entries()) {
    if (v - dt <= 0) honorCooldowns.delete(k);
    else honorCooldowns.set(k, v - dt);
  }

  // 1. Evaluate Disc Hit Honor Implications
  for (let i = 0; i < recentDiscHits.length; i++) {
    const hit = recentDiscHits[i];
    if (player && hit.ownerId === player.id) {
      playerHitConfirmed = true;
      if (hit.wasTargetStalled && !honorCooldowns.has('struck_stalled')) {
        newHonorEvents = recordHonor(
          encounter,
          newHonorEvents,
          simTime,
          'struck_stalled_rival',
          -9,
          'Struck a stalled rival during recovery (-Honor)'
        );
        honorCooldowns.set('struck_stalled', 4.0);
      }
    }
  }

  // 2. Physical Wing-Rock Salute Detection (rapid A-D-A)
  if (player && salute && !honorCooldowns.has('salute')) {
    encounter.saluteAcknowledged = true;
    newHonorEvents = recordHonor(
      encounter,
      newHonorEvents,
      simTime,
      'wing_rock_salute',
      +12,
      'Wing-Rock Salute accepted by Laminar Wing (+12 Honor)'
    );
    honorCooldowns.set('salute', 8.0);
  }

  // 3. Resonance Lock & Wake-as-Weapon for every active craft
  for (let i = 0; i < aircraft.length; i++) {
    const attacker = aircraft[i];
    if (attacker.decohered) {
      attacker.lockProgress = 0;
      attacker.lockedTargetId = null;
      continue;
    }

    const qx = attacker.quat.x;
    const qy = attacker.quat.y;
    const qz = attacker.quat.z;
    const qw = attacker.quat.w;
    const fwdX = -2 * (qx * qz + qw * qy);
    const fwdY = 2 * (qw * qx - qy * qz);
    const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
    let bestTarget: AircraftState | null = null;
    let bestScore = -1;

    // Must have attached laminar flow to sustain a clean Resonance Lock!
    const laminarReady = attacker.aero.stallMargin > 0.3 && !attacker.aero.isStalled;

    if (attacker.controls.resonanceLock && laminarReady) {
      for (let j = 0; j < aircraft.length; j++) {
        const target = aircraft[j];
        if (target.id === attacker.id || target.decohered) continue;
        if (target.isPlayer === attacker.isPlayer) continue; // Don't lock teammates

        const dx = target.pos.x - attacker.pos.x;
        const dy = target.pos.y - attacker.pos.y;
        const dz = target.pos.z - attacker.pos.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 15 || dist > 540) continue;

        const cosAngle = (fwdX * dx + fwdY * dy + fwdZ * dz) / dist;
        // 19-degree lock cone (cos(19 deg) ≈ 0.9455)
        if (cosAngle >= 0.945) {
          const score = cosAngle * 2 - dist / 600;
          if (score > bestScore) {
            bestScore = score;
            bestTarget = target;
          }
        }
      }
    }

    if (bestTarget) {
      // Honorable aces wait when the player is stalled unless player is faking high-speed stall!
      const isHonorableAiHoldingBack =
        !attacker.isPlayer && bestTarget.isPlayer && bestTarget.aero.isStalled && encounter.honorScore >= 40;

      if (isHonorableAiHoldingBack) {
        attacker.lockProgress = Math.max(0, attacker.lockProgress - dt * 1.4);
        attacker.lockedTargetId = null;
      } else {
        attacker.lockedTargetId = bestTarget.id;
        attacker.lockProgress = clamp(attacker.lockProgress + dt * 1.15, 0, 1);

        // Drain Harmony proportionally to laminar purity and lock strength
        const purityMult = 0.65 + 0.75 * attacker.aero.laminarFlowScore;
        const drainRate = 16.5 * attacker.lockProgress * purityMult;
        bestTarget.harmony = Math.max(0, bestTarget.harmony - drainRate * dt);
        if (bestTarget.harmony <= 0) {
          bestTarget.decohered = true;
        }

        if (attacker.isPlayer) {
          playerResonanceLocking = true;
          if (bestTarget.aero.isStalled && !honorCooldowns.has('struck_stalled')) {
            newHonorEvents = recordHonor(
              encounter,
              newHonorEvents,
              simTime,
              'struck_stalled_rival',
              -6,
              'Held Resonance Lock on a recovering pilot (-Honor)'
            );
            honorCooldowns.set('struck_stalled', 4.5);
          }
        }
      }
    } else {
      attacker.lockProgress = Math.max(0, attacker.lockProgress - dt * 1.8);
      attacker.lockedTargetId = null;
    }

    // 4. Wake-as-Weapon: If a rival gets caught inside player's strong vortex core, tumble their Harmony!
    if (!attacker.isPlayer && player && attacker.flowSample.wakeOwnerId === player.id) {
      const haz = attacker.flowSample.wakeCoreHazard;
      if (haz > 0.35) {
        attacker.harmony = Math.max(0, attacker.harmony - haz * 14 * dt);
        attacker._gkSeparationX = Math.max(0.15, attacker._gkSeparationX - haz * 0.45 * dt);
        if (attacker.harmony <= 0) attacker.decohered = true;

        if (!honorCooldowns.has('wake_tumble')) {
          newHonorEvents = recordHonor(
            encounter,
            newHonorEvents,
            simTime,
            'wake_tumble',
            +6,
            'Wake-as-Weapon: Vortex core disturbed rival harmony (+6 Honor)'
          );
          honorCooldowns.set('wake_tumble', 5.0);
        }
      }
    }

    // 5. Honorable Grace Check: Player flies cleanly near a stalled rival WITHOUT locking or firing
    if (!attacker.isPlayer && player && attacker.aero.isStalled && !attacker.decohered) {
      const dx = attacker.pos.x - player.pos.x;
      const dy = attacker.pos.y - player.pos.y;
      const dz = attacker.pos.z - player.pos.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (
        dist < 240 &&
        !player.controls.resonanceLock &&
        player.discCooldown <= 0 &&
        !honorCooldowns.has('spared_stalled')
      ) {
        newHonorEvents = recordHonor(
          encounter,
          newHonorEvents,
          simTime,
          'spared_stalled_rival',
          +8,
          'Held wing while rival recovered from stall (+8 Honor)'
        );
        honorCooldowns.set('spared_stalled', 9.0);
      }
    }
  }

  if (out) {
    out.playerHitConfirmed = playerHitConfirmed;
    out.playerResonanceLocking = playerResonanceLocking;
    out.newHonorEvents = newHonorEvents ?? EMPTY_HONOR_EVENTS;
    return out;
  }
  return {
    playerHitConfirmed,
    playerResonanceLocking,
    newHonorEvents: newHonorEvents ?? EMPTY_HONOR_EVENTS,
  };
}
