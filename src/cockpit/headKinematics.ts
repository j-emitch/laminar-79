/**
 * Cohesive physics-coupled inertial pilot head-kinematics & head-tracked binaural
 * stereo-azimuth projection module (Item 6).
 *
 * Physics implemented (pure TypeScript, zero Three.js / DOM / WebAudio dependencies,
 * strictly zero per-frame heap allocations, full NaN / Infinity guards):
 *  1. Critically/under-damped 2nd-order spring-mass-damper pilot head model:
 *     - Longitudinal acceleration (+G thrust / slingshot) presses head back into headrest (+Z);
 *       braking / airbrake deceleration leans head forward against harness (-Z).
 *     - Normal G-load compresses pilot down into seat cushion under high +G (-Y) and floats
 *       lightly upward against shoulder straps under 0G / negative-G (+Y).
 *     - Coordinated-turn apex lean + lateral sideslip inertia + subtle natural horizon head-roll.
 *     - Multi-harmonic stall buffet & leeward mountain-wave rotor helmet tremor.
 *     - Anatomical neck-pivot glance/free-look parallax (`Z`/`M` & mouse free-look).
 *  2. Exact 360° head-tracked binaural pan projection rotating world/craft-frame acoustic
 *     sources smoothly across pilot headset earcups as the pilot turns their head (`headLookYaw`).
 */

import { clamp } from '../sim/math';

export const BASE_HEAD_Y = 0.06;
export const BASE_HEAD_Z = 0.08;
export const WAKE_JOLT_SEC = 0.42;

export interface PilotHeadState {
  // Final cockpit-local camera pose (meters & radians, YXZ Euler order)
  camX: number;
  camY: number;
  camZ: number;
  rotX: number; // pitch (+ = look up)
  rotY: number; // yaw (+ = look left)
  rotZ: number; // subtle inertial bank-roll lean (rad)
  // Smoothly integrated pilot voluntary look angles (rad)
  currentGlanceYaw: number;
  currentHeadLookYaw: number;
  currentHeadLookPitch: number;
  totalHeadYaw: number; // Combined voluntary + glance yaw (rad, + = looking left)
  // 2nd-order spring-damper inertial offset state (meters) & velocities (m/s)
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  velX: number;
  velY: number;
  velZ: number;
  // Smoothed rotational look-into-turn & pitch reaction
  inertRotX: number;
  inertRotY: number;
  inertRotZ: number;
  // Embodied pilot G-LOC droop, wake jolt, sustained apex turn & respiration phase
  glocDroop: number;
  breathPhase: number;
  sustainedBank: number;
  wakeJoltTimerSec: number;
  prevGlocActive: boolean;
}

export interface PilotHeadInput {
  breathLift?: number;
  exertion?: number;
  gLoad: number; // Normal felt G-load (+1G level, >1 pull-up, <=0 float)
  longAccelG: number; // Longitudinal felt accel in g (+ = accelerating forward -> head pressed back +Z)
  bankRad: number; // Craft bank angle (rad, + = right wing down)
  rollCmd: number; // Pilot roll stick command (-1..+1)
  yawCmd: number; // Pilot yaw/rudder command (-1..+1)
  alphaRad: number; // Angle of attack (rad)
  betaRad: number; // Sideslip angle (rad, + = wind from starboard)
  buffet: number; // 0..1 aerodynamic stall buffet
  rotorTurbulence: number; // 0..1 leeward mountain-wave rotor severity
  targetGlanceYaw: number; // Z/M glance target (rad, + = left)
  targetHeadLookYaw: number; // Mouse free-look yaw target (rad, + = left)
  targetHeadLookPitch: number; // Mouse free-look pitch target (rad, + = up)
  dt: number; // Frame timestep (s)
  simTime: number; // Simulation time (s) for deterministic buffet tremor
  glocActive?: boolean; // Unconscious G-LOC head droop
  glocRecoveryFactor?: number; // 0..1 wake-up recovery progress (1 = just woke up -> crisp lift)
  reentryHeatFactor?: number; // 0..1 atmospheric re-entry high-frequency cabin tremor
  maxQFactor?: number; // 0..1 Max-Q dynamic pressure structural cabin tremor
  agsmActive?: boolean; // Active AGSM brace neck stiffness
  breathRateHz?: number; // Pilot respiration cycle frequency (Hz)
  whipCarvePulse?: number; // 0..1 Apex Whip-Carve anticipation/kickback lean
  machNumber?: number; // Optional Mach number for transonic buffet band (0.85..1.25)
}

export function createPilotHeadState(): PilotHeadState {
  return {
    camX: 0,
    camY: BASE_HEAD_Y,
    camZ: BASE_HEAD_Z,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    currentGlanceYaw: 0,
    currentHeadLookYaw: 0,
    currentHeadLookPitch: 0,
    totalHeadYaw: 0,
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    inertRotX: 0,
    inertRotY: 0,
    inertRotZ: 0,
    glocDroop: 0,
    breathPhase: 0,
    sustainedBank: 0,
    wakeJoltTimerSec: 0,
    prevGlocActive: false,
  };
}

export function resetPilotHeadState(state: PilotHeadState): PilotHeadState {
  state.camX = 0;
  state.camY = BASE_HEAD_Y;
  state.camZ = BASE_HEAD_Z;
  state.rotX = 0;
  state.rotY = 0;
  state.rotZ = 0;
  state.currentGlanceYaw = 0;
  state.currentHeadLookYaw = 0;
  state.currentHeadLookPitch = 0;
  state.totalHeadYaw = 0;
  state.offsetX = 0;
  state.offsetY = 0;
  state.offsetZ = 0;
  state.velX = 0;
  state.velY = 0;
  state.velZ = 0;
  state.inertRotX = 0;
  state.inertRotY = 0;
  state.inertRotZ = 0;
  state.glocDroop = 0;
  state.breathPhase = 0;
  state.sustainedBank = 0;
  state.wakeJoltTimerSec = 0;
  state.prevGlocActive = false;
  return state;
}

/**
 * Exact 360° head-tracked binaural stereo pan projection.
 *
 * Coordinate conventions:
 *  - `bodyRight`: craft-frame starboard projection of unit vector to sound source (+1 = starboard, -1 = port).
 *  - `bodyForward`: craft-frame forward projection of unit vector to sound source (+1 = ahead, -1 = behind).
 *  - `headLookYaw`: pilot head rotation around +Y (rad, + = turning head LEFT toward port).
 *
 * When turning the head LEFT (+yaw), the pilot's right ear rotates toward +bodyForward, so
 * a sound dead ahead (0, +1) shifts into the RIGHT ear (+sin(yaw)), a port sound (-1, 0)
 * centers cleanly at 0 when facing +90° left, and an aft sound (0, -1) shifts into the LEFT ear!
 */
export function rotateBinauralPan(
  bodyRight: number,
  bodyForward: number,
  headLookYaw: number,
  maxAbsPan = 0.92
): number {
  const rx = Number.isFinite(bodyRight) ? bodyRight : 0;
  const fz = Number.isFinite(bodyForward) ? bodyForward : 0;
  const yaw = Number.isFinite(headLookYaw) ? clamp(headLookYaw, -Math.PI, Math.PI) : 0;
  const limit = Number.isFinite(maxAbsPan) ? clamp(maxAbsPan, 0.1, 1.0) : 0.92;
  const hLen = Math.hypot(rx, fz);
  if (hLen < 1e-5) return 0;
  const inv = hLen > 1 ? 1 / hLen : 1;
  const pan = (rx * Math.cos(yaw) + fz * Math.sin(yaw)) * inv;
  return clamp(pan, -limit, limit);
}

/**
 * Convenience helper for forward-hemisphere craft-frame stereo pan values `bodyPan` in [-1, 1]
 * (e.g., port/starboard canopy wind, wake phasers, ridge howl) rotated smoothly by `headLookYaw`.
 */
export function rotateScalarPanByHeadYaw(
  bodyPan: number,
  headLookYaw: number,
  forwardSign: 1 | -1 = 1,
  maxAbsPan = 0.92
): number {
  const p = Number.isFinite(bodyPan) ? clamp(bodyPan, -1, 1) : 0;
  const fwd = Math.sqrt(Math.max(0, 1 - p * p)) * forwardSign;
  return rotateBinauralPan(p, fwd, headLookYaw, maxAbsPan);
}

/**
 * Advances the damped 2nd-order inertial pilot head-kinematics state strictly in place on `state`
 * and returns `state` (zero heap allocations).
 */
export function stepPilotHeadKinematics(
  state: PilotHeadState,
  input: PilotHeadInput
): PilotHeadState {
  const dt = Number.isFinite(input.dt) ? clamp(input.dt, 0, 0.05) : 0;
  const simTime = Number.isFinite(input.simTime) ? input.simTime : 0;
  const gLoad = Number.isFinite(input.gLoad) ? clamp(input.gLoad, -4.5, 10) : 1;
  const longAccelG = Number.isFinite(input.longAccelG) ? clamp(input.longAccelG, -3.5, 4.5) : 0;
  const bankRad = Number.isFinite(input.bankRad) ? clamp(input.bankRad, -Math.PI, Math.PI) : 0;
  const rollCmd = Number.isFinite(input.rollCmd) ? clamp(input.rollCmd, -1, 1) : 0;
  const yawCmd = Number.isFinite(input.yawCmd) ? clamp(input.yawCmd, -1, 1) : 0;
  const alphaRad = Number.isFinite(input.alphaRad) ? clamp(input.alphaRad, -0.6, 0.6) : 0;
  const betaRad = Number.isFinite(input.betaRad) ? clamp(input.betaRad, -0.6, 0.6) : 0;
  const buffet = Number.isFinite(input.buffet) ? clamp(input.buffet, 0, 1) : 0;
  const rotor = Number.isFinite(input.rotorTurbulence) ? clamp(input.rotorTurbulence, 0, 1) : 0;
  const tgtGlance = Number.isFinite(input.targetGlanceYaw) ? clamp(input.targetGlanceYaw, -1.2, 1.2) : 0;
  const tgtLookYaw = Number.isFinite(input.targetHeadLookYaw) ? clamp(input.targetHeadLookYaw, -1.35, 1.35) : 0;
  const tgtLookPitch = Number.isFinite(input.targetHeadLookPitch) ? clamp(input.targetHeadLookPitch, -0.60, 0.78) : 0;
  const glocActive = Boolean(input.glocActive);
  const glocRecovery = Number.isFinite(input.glocRecoveryFactor)
    ? clamp(input.glocRecoveryFactor!, 0, 1)
    : 0;
  const reentryHeat = Number.isFinite(input.reentryHeatFactor)
    ? clamp(input.reentryHeatFactor!, 0, 1)
    : 0;
  const maxQ = Number.isFinite(input.maxQFactor) ? clamp(input.maxQFactor!, 0, 1) : 0;
  const agsmActive = Boolean(input.agsmActive) && !glocActive;
  const breathRateHz = Number.isFinite(input.breathRateHz)
    ? clamp(input.breathRateHz!, 0.15, 1.6)
    : 0.25;
  const whipPulse = Number.isFinite(input.whipCarvePulse)
    ? clamp(input.whipCarvePulse!, 0, 1)
    : 0;
  const transonicBand =
    input.machNumber !== undefined && Number.isFinite(input.machNumber)
      ? clamp(1 - Math.abs(input.machNumber - 1.0) / 0.22, 0, 1)
      : 0;

  // Sanitize internal state in case of external corruption
  if (!Number.isFinite(state.offsetX)) state.offsetX = 0;
  if (!Number.isFinite(state.offsetY)) state.offsetY = 0;
  if (!Number.isFinite(state.offsetZ)) state.offsetZ = 0;
  if (!Number.isFinite(state.velX)) state.velX = 0;
  if (!Number.isFinite(state.velY)) state.velY = 0;
  if (!Number.isFinite(state.velZ)) state.velZ = 0;
  if (!Number.isFinite(state.currentGlanceYaw)) state.currentGlanceYaw = 0;
  if (!Number.isFinite(state.currentHeadLookYaw)) state.currentHeadLookYaw = 0;
  if (!Number.isFinite(state.currentHeadLookPitch)) state.currentHeadLookPitch = 0;
  if (!Number.isFinite(state.inertRotX)) state.inertRotX = 0;
  if (!Number.isFinite(state.inertRotY)) state.inertRotY = 0;
  if (!Number.isFinite(state.inertRotZ)) state.inertRotZ = 0;
  if (!Number.isFinite(state.glocDroop)) state.glocDroop = 0;
  if (!Number.isFinite(state.breathPhase)) state.breathPhase = 0;
  if (!Number.isFinite(state.sustainedBank)) state.sustainedBank = 0;
  if (!Number.isFinite(state.wakeJoltTimerSec)) state.wakeJoltTimerSec = 0;
  const prevGloc = Boolean(state.prevGlocActive);

  // 1. Smooth voluntary head-look & peripheral wing-glance integration
  const glanceAlpha = dt > 0 ? 1 - Math.exp(-dt * 11.5) : 1;
  const lookAlpha = dt > 0 ? 1 - Math.exp(-dt * 12.5) : 1;
  state.currentGlanceYaw += (tgtGlance - state.currentGlanceYaw) * glanceAlpha;
  state.currentHeadLookYaw += (tgtLookYaw - state.currentHeadLookYaw) * lookAlpha;
  state.currentHeadLookPitch += (tgtLookPitch - state.currentHeadLookPitch) * lookAlpha;
  const totalHeadYaw = clamp(state.currentGlanceYaw + state.currentHeadLookYaw, -1.35, 1.35);
  state.totalHeadYaw = totalHeadYaw;

  // 1B. G-LOC unconscious head droop, brief reflexive ALOC wake-up jolt & respiration cycle
  if (glocActive) {
    state.wakeJoltTimerSec = 0;
  } else if (prevGloc) {
    state.wakeJoltTimerSec = WAKE_JOLT_SEC;
  } else if (state.wakeJoltTimerSec > 0 && dt > 0) {
    state.wakeJoltTimerSec = Math.max(0, state.wakeJoltTimerSec - dt);
  }
  state.prevGlocActive = glocActive;

  const targetDroop = glocActive ? 1.0 : 0.0;
  const droopRate = glocActive ? 3.2 : 6.2 + glocRecovery * 4.5;
  const droopAlpha = dt > 0 ? 1 - Math.exp(-dt * droopRate) : 1;
  state.glocDroop = clamp(state.glocDroop + (targetDroop - state.glocDroop) * droopAlpha, 0, 1);

  if (dt > 0) {
    state.breathPhase = (state.breathPhase + dt * breathRateHz * Math.PI * 2) % (Math.PI * 2);
  }
  const agsmBreathScale = agsmActive ? 0.68 : 1.0;
  const breathExert = clamp((breathRateHz - 0.25) / 0.85, 0, 1);
  const breathSwayY =
    input.breathRateHz !== undefined
      ? Math.sin(state.breathPhase) * (0.0009 + breathExert * 0.0014) * agsmBreathScale
      : 0;
  const breathSwayPitch =
    input.breathRateHz !== undefined
      ? Math.cos(state.breathPhase) * (0.0014 + breathExert * 0.0020) * agsmBreathScale
      : 0;

  // 2. Compute physically grounded inertial equilibrium targets (meters in cockpit-local frame)
  //    - Coordinated-turn apex lean: fighter pilots lean subtly into bank (+X on right bank),
  //      while uncoordinated sideslip (+beta = relative wind striking starboard +X -> aerodynamic
  //      sideforce accelerates airframe port -X -> d'Alembert inertial force throws both the
  //      cockpit slip-skid ball and pilot's head starboard +X!).
  //      Using un-clamped sin(bankRad) keeps a full 360° roll through ±PI inverted 100% continuous!
  const bankSin = Math.sin(bankRad);
  const coordFactor = 1 - clamp(Math.abs(betaRad) / 0.35, 0, 0.7);
  const sustainedAlpha = dt > 0 ? 1 - Math.exp(-dt * 1.6) : 1;
  state.sustainedBank = clamp(
    state.sustainedBank + (bankSin * coordFactor - state.sustainedBank) * sustainedAlpha,
    -1,
    1
  );

  const agsmLatScale = agsmActive ? 0.72 : 1.0;
  const targetOffX = clamp(
    (bankSin * 0.028 + rollCmd * 0.018 + betaRad * 0.032) * agsmLatScale,
    -0.048,
    0.048
  );

  //    - Vertical G-sag under high +G (-Y into seat cushion) & negative-G harness float (+Y!)
  const gDelta = gLoad - 1.0;
  const breath = Number.isFinite(input.breathLift) ? clamp(input.breathLift!, -1, 1) : 0;
  const effort = Number.isFinite(input.exertion) ? clamp(input.exertion!, 0, 1) : 0;
  const targetOffY = breath * (0.0012 + 0.0022 * effort) - 0.003 * effort +
    (gDelta >= 0
      ? -clamp(gDelta * 0.0095, 0, 0.044)
      : clamp(-gDelta * 0.016, 0, 0.034));

  //    - Longitudinal headrest press (+Z back into headrest on +accel & Whip-Carve kickback,
  //      -Z forward into shoulder straps on braking & re-entry plasma deceleration!)
  const decelPress = longAccelG < 0 ? -longAccelG : 0;
  const reentryHarnessPress =
    reentryHeat * (0.008 + clamp(decelPress / 2.0, 0, 1) * 0.014);
  const targetOffZ =
    longAccelG >= 0
      ? clamp(longAccelG * 0.014 + whipPulse * 0.016 - reentryHeat * 0.004, -0.020, 0.046)
      : clamp(-decelPress * 0.012 - reentryHarnessPress + whipPulse * 0.016, -0.036, 0.046);

  // 3. Semi-implicit 2nd-order spring-mass-damper step (stiffened when AGSM neck brace engaged)
  if (dt > 0) {
    const kSpring = agsmActive ? 260.0 : 196.0;
    const cDamp = agsmActive ? 27.6 : 22.4;
    // Sub-step twice if dt > 0.025 for rock-solid unconditional numerical stability
    const subSteps = dt > 0.025 ? 2 : 1;
    const h = dt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      const ax = kSpring * (targetOffX - state.offsetX) - cDamp * state.velX;
      const ay = kSpring * (targetOffY - state.offsetY) - cDamp * state.velY;
      const az = kSpring * (targetOffZ - state.offsetZ) - cDamp * state.velZ;
      state.velX += ax * h;
      state.velY += ay * h;
      state.velZ += az * h;
      state.offsetX = clamp(state.offsetX + state.velX * h, -0.056, 0.056);
      state.offsetY = clamp(state.offsetY + state.velY * h, -0.052, 0.042);
      state.offsetZ = clamp(state.offsetZ + state.velZ * h, -0.044, 0.052);
    }
  } else {
    state.offsetX = targetOffX;
    state.offsetY = targetOffY;
    state.offsetZ = targetOffZ;
    state.velX = 0;
    state.velY = 0;
    state.velZ = 0;
  }

  // 4. Rotational apex look-ahead anticipation, G-chin pitch, and subtle horizon-stabilizing head-roll
  const rotAlpha = dt > 0 ? 1 - Math.exp(-dt * 9.5) : 1;
  // Counter-tilt & turn-apex look-ahead attenuate cleanly when looking far left/right
  const lookForwardFactor = clamp(Math.cos(totalHeadYaw), 0, 1);
  const agsmRotSwayScale = agsmActive ? 0.82 : 1.0;
  const apexLookYaw = -state.sustainedBank * 0.042 * lookForwardFactor;
  const apexLookPitch =
    Math.abs(state.sustainedBank) *
    lookForwardFactor *
    clamp(0.016 + Math.max(0, gDelta) * 0.0032, 0, 0.032);
  const targetInertRotY = clamp(
    (-rollCmd * 0.032 - yawCmd * 0.022 - bankSin * 0.045) * agsmRotSwayScale + apexLookYaw,
    -0.115,
    0.115
  );
  const agsmChinTuck = agsmActive ? -0.014 : 0;
  const whipPitchKick = whipPulse * 0.014;
  const targetInertRotX = clamp(
    alphaRad * 0.105 +
      longAccelG * 0.008 -
      gDelta * 0.004 +
      apexLookPitch +
      agsmChinTuck +
      whipPitchKick,
    -0.065,
    0.085
  );
  const targetInertRotZ = clamp(
    bankSin * 0.052 * lookForwardFactor * agsmRotSwayScale,
    -0.055,
    0.055
  );

  state.inertRotX += (targetInertRotX - state.inertRotX) * rotAlpha;
  state.inertRotY += (targetInertRotY - state.inertRotY) * rotAlpha;
  state.inertRotZ += (targetInertRotZ - state.inertRotZ) * rotAlpha;

  // 5. Deterministic aerodynamic stall buffet, leeward rotor, transonic Mach-buffet, Max-Q & re-entry tremor
  const agsmTremorScale = agsmActive ? 0.65 : 1.0;
  const shakeDrive = clamp(
    Math.max(0, buffet - 0.25) * 0.85 + rotor * 0.55,
    0,
    1
  );
  const reentryDecelDrive = clamp(
    reentryHeat * (0.55 + clamp(decelPress / 1.8, 0, 1) * 0.45),
    0,
    1
  );
  const highFreqDrive = clamp(
    maxQ * 0.55 + reentryDecelDrive * 0.90 + transonicBand * 0.48,
    0,
    1
  );
  const shakePosAmp = shakeDrive * 0.0055 * agsmTremorScale;
  const highFreqPosAmp = highFreqDrive * 0.0038 * agsmTremorScale;
  const shakeRotAmp = (shakeDrive * 0.009 + highFreqDrive * 0.0042) * agsmTremorScale;
  const bufX =
    (shakePosAmp > 0
      ? shakePosAmp * (0.65 * Math.sin(simTime * 59.0) + 0.35 * Math.sin(simTime * 91.0))
      : 0) +
    (highFreqPosAmp > 0 ? highFreqPosAmp * Math.sin(simTime * 117.0) : 0);
  const bufY =
    (shakePosAmp > 0
      ? shakePosAmp * (0.65 * Math.cos(simTime * 71.0) + 0.35 * Math.cos(simTime * 107.0))
      : 0) +
    (highFreqPosAmp > 0 ? highFreqPosAmp * Math.cos(simTime * 139.0) : 0);
  const bufZ =
    highFreqDrive > 0
      ? highFreqDrive * 0.0022 * agsmTremorScale * Math.sin(simTime * 151.0 + 0.4)
      : 0;
  const bufPitch =
    highFreqDrive > 0
      ? highFreqDrive * 0.0028 * agsmTremorScale * Math.cos(simTime * 127.0 + 1.1)
      : 0;
  const bufRoll =
    shakeRotAmp > 0 ? shakeRotAmp * Math.sin(simTime * 63.0 + 0.7) : 0;

  // 6. Anatomical glance parallax (turning head left shifts eye slightly port -X & forward -Z to peek over sill)
  const glanceLateralShift = -Math.sin(totalHeadYaw) * 0.032;
  const glanceForwardShift = -(1 - Math.cos(totalHeadYaw)) * 0.012;

  // 7. G-LOC unconscious head slump + brief reflexive ALOC wake-up head lift/shudder
  const droopSign = bankRad >= 0 ? 1 : -1;
  const droopPosY = -state.glocDroop * 0.026;
  const droopPosZ = -state.glocDroop * 0.018;
  const droopPitch = -state.glocDroop * 0.21;
  const droopRoll = state.glocDroop * droopSign * 0.13;

  let joltPosX = 0;
  let joltPosY = 0;
  let joltPosZ = 0;
  let joltPitch = 0;
  let joltRoll = 0;
  if (state.wakeJoltTimerSec > 0) {
    const u = clamp(1 - state.wakeJoltTimerSec / WAKE_JOLT_SEC, 0, 1);
    const env = Math.sin(u * Math.PI) * (1 - u * 0.45);
    joltPosX = env * Math.sin(u * Math.PI * 7.0) * 0.005 * droopSign;
    joltPosY = env * 0.011;
    joltPosZ = env * 0.008;
    joltPitch = env * 0.055;
    joltRoll = env * Math.sin(u * Math.PI * 5.0) * 0.018 * -droopSign;
  }

  state.camX = state.offsetX + glanceLateralShift + bufX + joltPosX;
  state.camY = BASE_HEAD_Y + state.offsetY + bufY + breathSwayY + droopPosY + joltPosY;
  state.camZ = BASE_HEAD_Z + state.offsetZ + glanceForwardShift + bufZ + droopPosZ + joltPosZ;
  state.rotX =
    state.inertRotX + state.currentHeadLookPitch + breathSwayPitch + bufPitch + droopPitch + joltPitch;
  state.rotY = state.inertRotY + totalHeadYaw;
  state.rotZ = state.inertRotZ + bufRoll + droopRoll + joltRoll;

  return state;
}
