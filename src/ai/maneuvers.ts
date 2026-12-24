import { createEmptyRawKeys } from '../sim/controlLaw';
import type { GravityField } from '../sim/gravity';
import {
  bodyAxes,
  clamp,
  qInvRotateVec,
  vAdd,
  vDot,
  vLen,
  vNorm,
  vScale,
  vSub,
  vec3,
  type Vec3,
} from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import type { AircraftState, RawKeyState } from '../sim/types';
import { classifyPlayerManeuver } from './dossier';
import type { CounterManeuver, JevContingencyPolicy } from './studentModel';

/**
 * Local 10Hz-60Hz Maneuver Executor & Contingency Selector.
 * CRITICAL FAIRNESS RULE:
 *   Enemies NEVER teleport, cheat physics, or bypass the control law.
 *   They compute a dynamic aerodynamic target point from Jev's active contingency branch
 *   and press VIRTUAL KEYBOARD KEYS (RawKeyState) fed through the EXACT same control law!
 */
export function computeAiVirtualKeys(params: {
  enemy: AircraftState;
  enemyIndex: number;
  player: AircraftState;
  policy: JevContingencyPolicy | null;
  shearAltitude: number;
  beatPhase: number;
  isDownbeatWindow: boolean;
  simTime: number;
  honorScore: number;
  terrain?: TerrainField;
  gravity?: GravityField;
}): RawKeyState {
  const {
    enemy,
    enemyIndex,
    player,
    policy,
    shearAltitude,
    beatPhase,
    isDownbeatWindow,
    simTime,
    honorScore,
    terrain,
    gravity,
  } = params;

  const keys = createEmptyRawKeys();
  if (enemy.decohered) return keys;

  // 1. Pick live contingency branch AT EXECUTION TIME using fresh 120Hz player state!
  //    (This is what hides Jev's 200-500ms network RTT!)
  const livePlayerMove = classifyPlayerManeuver(player);
  let maneuver: CounterManeuver = 'lag_pursuit';

  const isIgnis = enemy.tier === 'chronos_dart' || enemy.name === 'IGNIS-01';
  const isVapor = enemy.tier === 'stardust' || enemy.name === 'VAPOR-79';

  if (policy) {
    if (enemyIndex === 1 && policy.squadRoleC) {
      maneuver = policy.squadRoleC;
    } else if (livePlayerMove === 'break_L') {
      maneuver = policy.counterIfBreakL;
    } else if (livePlayerMove === 'break_R') {
      maneuver = policy.counterIfBreakR;
    } else if (livePlayerMove === 'vertical') {
      maneuver = policy.counterIfVertical;
    } else if (policy.pPlayerReverses > 0.65 && vLen(vSub(player.pos, enemy.pos)) < 220) {
      maneuver = 'high_yoyo';
    } else {
      maneuver = policy.counterIfBreakL;
    }
  } else if (isIgnis) {
    // IGNIS-01 favors high-energy climbs and fast shock-compression dive-pulls
    const roughDist = vLen(vSub(player.pos, enemy.pos));
    if (enemy.pos.y < player.pos.y + 55 && roughDist > 160) {
      maneuver = 'energy_climb';
    } else if (enemy.pos.y >= player.pos.y + 45 && roughDist < 460) {
      maneuver = 'lead_pursuit';
    } else {
      maneuver = Math.sin(simTime * 0.65 + enemyIndex) >= 0 ? 'high_yoyo' : 'low_yoyo';
    }
  } else if (isVapor) {
    // VAPOR-79 cycles vortex-sculpt bow crossings with cold boundary-layer ridge sweeps
    const roughDist = vLen(vSub(player.pos, enemy.pos));
    if (roughDist < 320 && Math.sin(simTime * 0.65 + enemyIndex * 2.1) > -0.15) {
      maneuver = 'wake_trap';
    } else if (roughDist >= 320) {
      maneuver = 'lead_pursuit';
    } else {
      maneuver = 'soar_loop';
    }
  }

  // Honorable Chorus Code: if player is genuinely stalled and honorable, switch to respectful wing standoff!
  if (player.aero.isStalled && honorScore >= 40) {
    maneuver = 'honor_standoff';
  }

  // 2. Translate active maneuver into a 3D aerodynamic aim point
  const toPlayer = vSub(player.pos, enemy.pos);
  const dist = Math.max(1, vLen(toPlayer));
  const pAxes = bodyAxes(player.quat);

  let targetPos: Vec3 = { ...player.pos };
  let desiredSpeed = isIgnis ? 108 : isVapor ? 100 : 92;
  let ignisRidgePassActive = false;

  switch (maneuver) {
    case 'lead_pursuit': {
      // Aim ahead of player's velocity vector for Harmonic Disc intercept
      const leadTime = clamp(dist / (isIgnis ? 225 : 210), 0.25, 1.45);
      targetPos = vAdd(player.pos, vScale(player.vel, leadTime));
      if (isIgnis && enemy.pos.y > player.pos.y + 35 && dist < 440) {
        // Shock-compression dive-pull: dip nose slightly beneath lead point to harvest Mach energy
        targetPos.y -= 18;
        desiredSpeed = 122;
      } else {
        desiredSpeed = isIgnis ? 116 : 104;
      }
      break;
    }
    case 'lag_pursuit': {
      // Smoothly tuck onto player's 6 o'clock (behind player's tail) to hold clean Resonance Lock
      targetPos = vAdd(player.pos, vScale(pAxes.forward, -85));
      desiredSpeed = clamp(player.aero.airspeed + (isIgnis ? 18 : 14), 72, isIgnis ? 126 : 118);
      break;
    }
    case 'high_yoyo': {
      // Trade airspeed for altitude above player before diving cleanly onto their vector
      targetPos = vAdd(player.pos, vec3(0, isIgnis ? 135 : 115, 0));
      desiredSpeed = isIgnis ? 112 : 96;
      break;
    }
    case 'low_yoyo': {
      // Dip below to harvest speed and cut inside player's turn radius
      targetPos = vAdd(player.pos, vec3(0, isIgnis ? -90 : -75, 0));
      desiredSpeed = isIgnis ? 124 : 112;
      break;
    }
    case 'scissors': {
      // Oscillating defensive/offensive crossover synchronized to musical beat
      const side = Math.sin(simTime * 1.4 + enemyIndex * Math.PI) >= 0 ? 1 : -1;
      targetPos = vAdd(
        vAdd(player.pos, vScale(pAxes.right, side * 95)),
        vScale(pAxes.forward, 35)
      );
      desiredSpeed = isIgnis ? 102 : 88;
      break;
    }
    case 'wake_trap': {
      // Sweep right across the player's projected nose to drape Lamb-Oseen neon vortices in their path!
      const crossDir = Math.cos(simTime * 0.9 + enemyIndex) >= 0 ? 1 : -1;
      const bowLead = isVapor
        ? vAdd(vScale(player.vel, 0.45), vScale(pAxes.forward, 105))
        : vScale(pAxes.forward, 115);
      targetPos = vAdd(
        vAdd(player.pos, bowLead),
        vScale(pAxes.right, crossDir * (isVapor ? 52 : 65))
      );
      desiredSpeed = isVapor ? 116 : 108;
      break;
    }
    case 'soar_loop': {
      // Dive & climb across the shear floor / cold ridge boundary to harvest dynamic soaring energy!
      const orbitAngle = simTime * (isVapor ? 0.58 : 0.5);
      const orbitR = isVapor ? 160 : 180;
      const candX = player.pos.x + Math.cos(orbitAngle) * orbitR;
      const candZ = player.pos.z + Math.sin(orbitAngle) * orbitR;
      let waveY = shearAltitude + Math.sin(simTime * 0.95) * 65;
      if (isVapor && terrain && terrain.config.maxRelief > 40) {
        const localRidgeY = terrain.heightAt(candX, candZ);
        waveY = Math.max(waveY, localRidgeY + 75);
      }
      targetPos = vec3(candX, clamp(waveY, 120, 520), candZ);
      desiredSpeed = isVapor ? 112 : 105;
      break;
    }
    case 'energy_climb': {
      targetPos = vec3(
        enemy.pos.x + (player.pos.x - enemy.pos.x) * 0.4,
        isIgnis ? 510 : 460,
        enemy.pos.z + (player.pos.z - enemy.pos.z) * 0.4
      );
      desiredSpeed = isIgnis ? 112 : 100;
      break;
    }
    case 'honor_standoff': {
      // Cruise peacefully 95m off player's wing while waiting for stall recovery
      targetPos = vAdd(player.pos, vAdd(vScale(pAxes.right, 95), vec3(0, 35, 0)));
      desiredSpeed = 76;
      break;
    }
  }

  // IGNIS-01 opportunistic high-energy ridge pass: when relief is steep, flank toward the higher ridge shoulder!
  if (
    isIgnis &&
    maneuver !== 'honor_standoff' &&
    terrain &&
    terrain.config.maxRelief > 40 &&
    dist > 140 &&
    dist < 620 &&
    Math.sin(simTime * 0.42 + enemyIndex * 1.7) > 0.4
  ) {
    const midX = enemy.pos.x + (targetPos.x - enemy.pos.x) * 0.5;
    const midZ = enemy.pos.z + (targetPos.z - enemy.pos.z) * 0.5;
    const perpLen = Math.max(1, Math.hypot(toPlayer.x, toPlayer.z));
    const px = -toPlayer.z / perpLen;
    const pz = toPlayer.x / perpLen;
    const leftX = midX + px * 110;
    const leftZ = midZ + pz * 110;
    const rightX = midX - px * 110;
    const rightZ = midZ - pz * 110;
    const hLeft = terrain.heightAt(leftX, leftZ);
    const hRight = terrain.heightAt(rightX, rightZ);
    const bestH = Math.max(hLeft, hRight);
    const midH = terrain.heightAt(midX, midZ);
    if (bestH > midH + 22) {
      ignisRidgePassActive = true;
      const goLeft = hLeft >= hRight;
      targetPos.x = goLeft ? leftX : rightX;
      targetPos.z = goLeft ? leftZ : rightZ;
      targetPos.y = clamp(bestH + 78, 130, 620);
      desiredSpeed = Math.max(desiredSpeed, 118);
    }
  }

  // Multi-horizon terrain lookahead (0.6s, 1.2s, 1.8s) so AI aces glide smoothly through deep canyons
  const look06 = vAdd(enemy.pos, vScale(enemy.vel, 0.6));
  const look12 = vAdd(enemy.pos, vScale(enemy.vel, 1.2));
  const look18 = vAdd(enemy.pos, vScale(enemy.vel, 1.8));
  const groundNow = terrain ? terrain.heightAt(enemy.pos.x, enemy.pos.z) : 0;
  const ground06 = terrain ? terrain.heightAt(look06.x, look06.z) : 0;
  const ground12 = terrain ? terrain.heightAt(look12.x, look12.z) : 0;
  const ground18 = terrain ? terrain.heightAt(look18.x, look18.z) : 0;
  const groundAtTarget = terrain ? terrain.heightAt(targetPos.x, targetPos.z) : 0;
  const maxLocalGround = Math.max(groundNow, ground06, ground12, ground18);
  const clearanceNow = enemy.pos.y - groundNow;
  const clearance06 = look06.y - ground06;
  const clearance12 = look12.y - ground12;
  const clearance18 = look18.y - ground18;
  const minClearance = Math.min(clearanceNow, clearance06, clearance12, clearance18);

  // Keep AI safely above terrain floor and inside arena bounds
  const minSafeTargetY = Math.max(95, Math.max(groundAtTarget, maxLocalGround) + 65);
  targetPos.y = clamp(targetPos.y, minSafeTargetY, 680);

  if (minClearance < 68) {
    // Smoothly pre-lift aim point & laterally bias away from steep canyon wall normals before clearance gets tight
    const urg = clamp((68 - minClearance) / 42, 0, 1);
    targetPos.y = Math.max(targetPos.y, maxLocalGround + 70 + urg * 45);
    if (terrain && terrain.config.maxRelief > 0) {
      const slopeNorm = terrain.normalAt(look12.x, look12.z);
      targetPos.x += slopeNorm.x * urg * 95;
      targetPos.z += slopeNorm.z * urg * 95;
    }
    if (minClearance < 45) {
      desiredSpeed = Math.max(desiredSpeed, 108);
    }
  }

  // Orbiting planetoid avoidance: steer cleanly around gravity-well cores when clearance < 55m
  let planetoidAvoidActive = false;
  if (gravity && gravity.bodies.length > 0) {
    const gSample = gravity.sample(enemy.pos);
    const gAhead = gravity.sample(look12);
    const minBodyDist = Math.min(gSample.dominantBodyDist, gAhead.dominantBodyDist);
    if (minBodyDist < 55) {
      planetoidAvoidActive = true;
      const avoidDir =
        gSample.dominantBodyDist <= gAhead.dominantBodyDist
          ? gSample.dominantBodyDir
          : gAhead.dominantBodyDir;
      targetPos = vAdd(enemy.pos, vScale(avoidDir, -220));
      targetPos.y = clamp(targetPos.y, minSafeTargetY, 680);
      desiredSpeed = Math.max(desiredSpeed, 114);
    }
  }

  // 3. Stall & Ground Recovery Reflex (local inner safety loop — real aerodynamic recovery!)
  if (enemy.aero.isStalled || enemy.aero.airspeed < 38 || enemy.pos.y < 85 || minClearance < 24) {
    keys.throttleUp = true;
    if (enemy.pos.y < 85 || minClearance < 45) {
      keys.pitchUp = true;
    } else {
      keys.pitchDown = true; // Unload AoA to reattach flow cleanly!
    }
    return keys;
  }

  // 4. Convert world-space aim direction into body-frame virtual key presses!
  const aimWorld = vNorm(vSub(targetPos, enemy.pos));
  const aimBody = qInvRotateVec(enemy.quat, aimWorld);
  // In body frame: forward = -Z, right = +X, up = +Y

  // Bank toward target horizontally, then pull pitch cleanly into the turn (coordinated fluid flight!)
  const targetAhead = -aimBody.z;
  const localRight = aimBody.x;
  const localUp = aimBody.y;

  // Desired bank error: roll right (+roll) if target is to our right (+X) and not directly overhead
  if (enemy.tier === 'velvet_saucer' && Math.abs(localRight) > 0.14 && targetAhead > 0.4) {
    // Velvet Saucer AI uses authentic holonomic Coanda lateral slide (Q/E)!
    if (localRight > 0.14) keys.yawRight = true;
    else if (localRight < -0.14) keys.yawLeft = true;
  }

  // Roll steering
  const desiredRollAngle = clamp(Math.atan2(localRight, Math.max(0.25, Math.abs(localUp) + 0.35)), -1.1, 1.1);
  if (targetAhead < -0.1) {
    // Target is behind us: hard bank into a split-turn
    if (localRight >= 0) keys.rollRight = true;
    else keys.rollLeft = true;
  } else {
    if (desiredRollAngle > 0.16) keys.rollRight = true;
    else if (desiredRollAngle < -0.16) keys.rollLeft = true;
  }

  // Pitch steering (respecting Goman-Khrabrov stall margin so AI doesn't mindlessly stall!)
  if (enemy.aero.stallMargin > 0.38) {
    if (localUp > 0.08 || targetAhead < 0.2) {
      keys.pitchUp = true;
    } else if (localUp < -0.11) {
      keys.pitchDown = true;
    }
  } else if (enemy.aero.stallMargin < 0.25) {
    // Flick-and-release dynamic stall mastery: unload nose right before the cliff!
    keys.pitchDown = true;
  }

  // Gentle rudder / yaw alignment when near target nose
  if (targetAhead > 0.7) {
    if (localRight > 0.1) keys.yawRight = true;
    else if (localRight < -0.1) keys.yawLeft = true;
  }

  // Throttle & level-flight pitch-trim management to match maneuver energy state
  if (minClearance < 45 || planetoidAvoidActive || enemy.aero.airspeed < desiredSpeed - 4) {
    keys.throttleUp = true;
    keys.throttleDown = false;
  } else if (enemy.aero.airspeed > desiredSpeed + 8) {
    keys.throttleDown = true;
  }

  // Smooth terrain-following pull-up when clearance drops below 45m
  if (minClearance < 45) {
    const curAxes = bodyAxes(enemy.quat);
    if (curAxes.right.y < -0.18) {
      keys.rollLeft = true;
      keys.rollRight = false;
    } else if (curAxes.right.y > 0.18) {
      keys.rollRight = true;
      keys.rollLeft = false;
    }
    if (curAxes.up.y > 0.2 && enemy.aero.stallMargin > 0.24) {
      keys.pitchUp = true;
      keys.pitchDown = false;
    }
  }

  if (maneuver === 'honor_standoff' && Math.abs(enemy.omega.x) < 0.25 && Math.abs(enemy.controls.trimPitch) > 0.35) {
    keys.trimReset = true;
  }

  // 5. Signature Craft Verb (Space), Fair Boost & Combat Verbs (Resonance Lock + Beat/Syncopated Harmonic Discs)
  const eAxes = bodyAxes(enemy.quat);
  const cosToPlayer = vDot(eAxes.forward, toPlayer) / dist;

  // - T1: Flap-snap in tight turns; T2: Coanda overblow if sectors detach;
  // - T3 (VAPOR-79): Sculpt vortex ring when crossing ahead/beam + boundary-layer defense;
  // - T4 (IGNIS-01): Shock-Wave Compression during high-speed dives, high-G turns, ridge passes, or separation!
  if (enemy.tier === 'velvet_saucer' && enemy.aero.separationX < 0.65) {
    keys.signature = true;
  } else if (
    isVapor &&
    ((maneuver === 'wake_trap' && dist < 290) ||
      (dist < 220 && Math.abs(cosToPlayer) < 0.55 && enemy.aero.airspeed > 72) ||
      enemy.aero.separationX < 0.6)
  ) {
    keys.signature = true;
  } else if (
    isIgnis &&
    (enemy.aero.separationX < 0.72 ||
      (enemy.aero.airspeed > 82 && (enemy.vel.y < -6 || enemy.aero.gLoad > 2.0)) ||
      (enemy.aero.airspeed > 88 && cosToPlayer > 0.2 && enemy.controls.pitch > 0.45) ||
      (ignisRidgePassActive && enemy.aero.airspeed > 85 && (enemy.aero.ridgeLift ?? 0) > 1.5))
  ) {
    keys.signature = true;
  }

  // Fair rival virtual boost usage (identical propulsion capacitor & overheat rules as player!)
  if (
    maneuver !== 'honor_standoff' &&
    !enemy.aero.boostOverheated &&
    (enemy.aero.boostCharge ?? 0) > 0.35
  ) {
    if (
      isIgnis &&
      (enemy.aero.whipPrimed ||
        ignisRidgePassActive ||
        (maneuver === 'energy_climb' && enemy.aero.airspeed < 105) ||
        (enemy.vel.y < -10 && dist > 180))
    ) {
      keys.boost = true;
    } else if (
      isVapor &&
      (enemy.aero.whipPrimed ||
        (maneuver === 'wake_trap' && dist < 240 && enemy.aero.airspeed < 112))
    ) {
      keys.boost = true;
    }
  }

  const fireTiming = policy?.fireTiming ?? 'on_beat';

  if (maneuver !== 'honor_standoff' && fireTiming !== 'hold' && dist < 440 && cosToPlayer > 0.945) {
    // Hold Resonance Lock when nose is aligned and flow is attached!
    if (enemy.aero.stallMargin > 0.38) {
      keys.resonanceLock = true;
    }

    // Rhythm Intimidation: fire Harmonic Disc either on the 120 BPM downbeat OR syncopated off-beat!
    const isSyncopatedWindow = Math.abs(beatPhase - 0.5) < 0.12;
    const rhythmTrigger =
      fireTiming === 'syncopate' ? isSyncopatedWindow : isDownbeatWindow;

    if (rhythmTrigger && cosToPlayer > 0.968 && dist < 380 && enemy.discCooldown <= 0) {
      keys.fireDisc = true;
    }
  }

  return keys;
}
