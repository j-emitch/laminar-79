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
  reentrySurgeG?: number; // Atmospheric re-entry deceleration G surge (>=0; smoothly plunges head forward -Z & nose-down)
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
  const reentrySurgeG = Number.isFinite(input.reentrySurgeG)
    ? clamp(input.reentrySurgeG!, 0, 5)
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
      ? -clamp(gDelta * 0.0095, 0, 0.028)
      : clamp(-gDelta * 0.016, 0, 0.034));

  //    - Longitudinal headrest press (+Z back into headrest on +accel & Whip-Carve kickback,
  //      -Z forward into shoulder straps on braking & re-entry plasma deceleration!)
  const decelPress = longAccelG < 0 ? -longAccelG : 0;
  const reentryHarnessPress =
    reentryHeat * (0.008 + clamp(decelPress / 2.0, 0, 1) * 0.014);
  const reentrySurgePlungeZ = reentrySurgeG * 0.0055; // 0..0.0275 m forward at <=5G
  const reentrySurgePitch = -reentrySurgeG * 0.0075; // 0..-0.0375 rad (~-2.15°) nose-down plunge
  const targetOffZ =
    longAccelG >= 0
      ? clamp(
          longAccelG * 0.014 + whipPulse * 0.016 - reentryHeat * 0.004 - reentrySurgePlungeZ,
          -0.036,
          0.046
        )
      : clamp(
          -decelPress * 0.012 - reentryHarnessPress + whipPulse * 0.016 - reentrySurgePlungeZ,
          -0.040,
          0.046
        );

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
      state.offsetY = clamp(state.offsetY + state.velY * h, -0.032, 0.042);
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
      whipPitchKick +
      reentrySurgePitch,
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

// ============================================================================
// On-Foot 1P Journeyman & Parkour Head Kinematics (Mirror's Edge anti-nausea)
// Reuses the 2nd-order semi-implicit spring-damper integration, breathPhase
// progression, and rotateBinauralPan projection from aircraft headKinematics.
// Strictly pure TypeScript, zero heap allocations, full NaN/Infinity guards.
// ============================================================================

export const ON_FOOT_STANDING_EYE_HEIGHT_M = 1.62;
export const ON_FOOT_CROUCH_EYE_HEIGHT_M = 1.08;
export const ON_FOOT_SLIDE_EYE_HEIGHT_M = 0.76; // Mid-range of 0.72–0.82 m target band
export const ON_FOOT_MAX_VERTICAL_BOB_M = 0.025; // Hard anti-nausea cap
export const ON_FOOT_WALK_BOB_AMP_M = 0.004; // 0.004 m half-amp / 0.008 m peak-to-peak
export const ON_FOOT_SPRINT_BOB_MIN_AMP_M = 0.0105; // >= 0.010 m half-amp / 0.021 m p2p
export const ON_FOOT_SPRINT_BOB_MAX_AMP_M = 0.012; // 0.012 m half-amp / 0.024 m p2p (<= 0.025 m)
export const ON_FOOT_WALL_RUN_CANT_MIN_RAD = (9.5 * Math.PI) / 180; // ~0.166 rad (inside 8°–14° / 0.14–0.244 rad)
export const ON_FOOT_WALL_RUN_CANT_MAX_RAD = (13.5 * Math.PI) / 180; // ~0.236 rad (inside 8°–14° / 0.14–0.244 rad)
export const ON_FOOT_MAX_CANT_RATE_RAD_S = (115 * Math.PI) / 180; // ~2.007 rad/s (<= 120°/s / 2.09 rad/s)
export const ON_FOOT_SLIDE_CANT_RAD = (4.5 * Math.PI) / 180;
export const ON_FOOT_COMFORT_ROLL_DIP_RAD = (64 * Math.PI) / 180; // ~1.117 rad (<= 68° / 1.187 rad)
export const ON_FOOT_COMFORT_ROLL_CANT_RAD = (18 * Math.PI) / 180; // ±18°
export const ON_FOOT_VETERAN_ROLL_CANT_RAD = (8 * Math.PI) / 180;
export const ON_FOOT_ROLL_DURATION_SEC = 0.56; // Veteran inverted dwell = ~0.264 * 0.56 = 0.148 s (<= 0.18 s)
export const ON_FOOT_MAX_ROLL_DURATION_SEC = 0.66; // Max allowed duration (~0.174 s inverted dwell <= 0.18 s)
export const ON_FOOT_BASE_FOV_DEG = 86;
export const ON_FOOT_FLOW_FOV_MIN_DEG = 4;
export const ON_FOOT_FLOW_FOV_MAX_DEG = 10;
export const ON_FOOT_MAX_FOV_DEG = 100;
export const ON_FOOT_FOV_PUNCH_MIN_DEG = 2.5;
export const ON_FOOT_FOV_PUNCH_MAX_DEG = 4.0;
export const ON_FOOT_FOV_PUNCH_DECAY_SEC = 0.35;
export const ON_FOOT_VAULT_PITCH_DIP_MIN_RAD = (10 * Math.PI) / 180; // ~0.1745 rad (-10°)
export const ON_FOOT_VAULT_PITCH_DIP_MAX_RAD = (14 * Math.PI) / 180; // ~0.2443 rad (-14°)
export const ON_FOOT_VAULT_PITCH_DIP_SEC = 0.40;
export const ON_FOOT_REFERENCE_GRAVITY = 9.81;

const TWO_PI = Math.PI * 2;

function wrapAnglePi(rad: number): number {
  let a = (rad + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

export interface OnFootHeadInput {
  /** Player locomotion speed along ground or wall (m/s). */
  speedMs: number;
  /** Stride cycle phase (rad), matching `pilot3dModel.ts` `walkPhase` (`sin`/`cos` synced). */
  walkPhase: number;
  /** True while grounded on a walkable surface. */
  grounded: boolean;
  /** True while sprinting (selects sprint bob band 0.010–0.024 m). */
  isSprinting?: boolean;
  /** True while crouching (lowers eye and scales bob down). */
  isCrouching?: boolean;
  /** True while sliding (smooth eye drop toward 0.72–0.82 m with subtle cant). */
  isSliding?: boolean;
  /** Optional sign for subtle slide cant (-1 = right tilt, +1 = left tilt). */
  slideCantSign?: number;
  /** Active wall-run side: -1 = wall on left, 0 = none, +1 = wall on right. */
  wallRunSide?: number;
  /** True while swimming (suppresses ground stride bob). */
  isSwimming?: boolean;
  /** True while performing a parkour landing/safety roll. */
  rollActive?: boolean;
  /** Optional explicit normalized roll progress [0, 1]; omits internal timer integration when provided. */
  rollProgress?: number;
  /** Roll duration (s) when integrating internally; clamped <= 0.66 s so Veteran inverted dwell <= 0.18 s. */
  rollDurationSec?: number;
  /** Roll shoulder cant direction (-1 or +1, default +1). */
  rollDirection?: number;
  /** False (default) = Comfort Roll (dipped <= 68° + ±18° cant); true = Veteran 360° Roll. */
  veteranRoll?: boolean;
  /** Vertical speed at landing impact (m/s; magnitude used; 0 when no landing impact). */
  landingImpactVy?: number;
  /** Optional monotonic landing event sequence counter so back-to-back hops fire shock even while impact speed decays. */
  landingEventSeq?: number;
  /** Optional gait duty factor [0, 1] from `gaitBiomechanics.ts` to align sprint bob phase (`-cos(2*(phi - pi*duty))`). */
  dutyFactor?: number;
  /** Local surface gravity (m/s²; default 9.81). Scales landing compression shock. */
  surfaceGravity?: number;
  /** Runner's Flow intensity [0, 1] driving +4°..+10° FOV kick and slight stride energy. */
  flowFactor?: number;
  /** Vault / wall-kick micro-punch trigger (0..1; rising edge fires +2.5°..+4.0° FOV kick over ~0.35 s). */
  vaultKickPulse?: number;
  /** Respiration rate (Hz; defaults to effort-coupled 0.28–0.95 Hz). */
  breathRateHz?: number;
  /** Player body heading yaw around +Y (rad, + = left). */
  bodyYawRad: number;
  /** Voluntary head free-look yaw relative to body (rad, + = left). */
  lookYawRad: number;
  /** Voluntary head look pitch (rad, + = up). */
  lookPitchRad: number;
  /** Optional ambient sound right-axis projection in world/reference frame (default 0). */
  soundRight?: number;
  /** Optional ambient sound forward-axis projection in world/reference frame (default 1). */
  soundForward?: number;
}

export interface OnFootHeadState {
  // 2nd-order spring-damper eye height (m above feet)
  eyeHeightM: number;
  eyeHeightVel: number;
  // 2nd-order spring-damper landing compression shock (m, <= 0 downward flex)
  impactOffsetY: number;
  impactVelY: number;
  // 2nd-order spring-damper landing pitch nod (rad)
  impactPitchRad: number;
  impactPitchVel: number;
  // Rate-limited horizon cant (rad, + = tilt left)
  cantRad: number;
  // Stride bob state (m & rad)
  bobOffsetY: number;
  bobOffsetX: number;
  bobPitchRad: number;
  bobAmpSmooth: number;
  bobBlend: number;
  // Respiration phase (reusing aircraft headKinematics convention, rad in [0, 2π))
  breathPhase: number;
  // Roll progression & current offsets
  rollTimerSec: number;
  rollCompleted: boolean;
  prevRollActive: boolean;
  rollPitchRad: number;
  rollCantRad: number;
  // Dynamic FOV kick state (deg)
  flowFovBoostDeg: number;
  fovPunchPeakDeg: number;
  fovPunchTimerSec: number;
  // Smooth comfort-safe vault pitch dip state (rad, <= 0 downward glance)
  vaultPitchPeakRad: number;
  vaultPitchTimerSec: number;
  vaultPitchRad: number;
  // Edge detection state
  prevLandingImpactSpeed: number;
  prevLandingEventSeq: number;
  prevVaultKickPulse: number;
  // Combined head yaw (rad, wrapped [-π, π])
  totalHeadYawRad: number;
}

export interface OnFootHeadOutput {
  /** Vertical eye offset relative to standing 1.62 m (m). */
  eyeOffsetY: number;
  /** Absolute eye height above feet (m). */
  eyeHeightM: number;
  /** Lateral stride sway offset (m). */
  offsetX: number;
  /** VOR-damped vertical stride bob offset (m; peak-to-peak <= 0.025 m). */
  bobOffsetY: number;
  /** Downward landing compression shock offset (m). */
  impactOffsetY: number;
  /** Total camera pitch (rad, + = look up). */
  pitchRad: number;
  /** Total camera yaw (rad, + = look left; matches totalHeadYawRad). */
  yawRad: number;
  /** Total camera roll/cant (rad, + = tilt left). */
  rollRad: number;
  /** Roll-only pitch tuck offset (rad). */
  rollPitchOffsetRad: number;
  /** True while Veteran 360° roll camera is inverted (cos(rollPitch) < 0). */
  rollInverted: boolean;
  /** Dynamic vertical FOV in degrees (base 86°, clamped <= 100°). */
  fovDeg: number;
  /** Combined body + look yaw wrapped to [-π, π] (rad, + = left). */
  totalHeadYawRad: number;
  /** Right-ear projection computed via rotateBinauralPan(..., totalHeadYawRad, 1.0). */
  binauralRight: number;
  /** Forward projection computed via rotateBinauralPan(..., totalHeadYawRad, 1.0). */
  binauralForward: number;
  /** Stereo pan value in [-0.92, 0.92] from rotateBinauralPan for StereoPannerNode. */
  binauralPan: number;
  /** Respiration phase (rad in [0, 2π)). */
  breathPhase: number;
}

export function createOnFootHeadState(): OnFootHeadState {
  return {
    eyeHeightM: ON_FOOT_STANDING_EYE_HEIGHT_M,
    eyeHeightVel: 0,
    impactOffsetY: 0,
    impactVelY: 0,
    impactPitchRad: 0,
    impactPitchVel: 0,
    cantRad: 0,
    bobOffsetY: 0,
    bobOffsetX: 0,
    bobPitchRad: 0,
    bobAmpSmooth: 0,
    bobBlend: 0,
    breathPhase: 0,
    rollTimerSec: 0,
    rollCompleted: false,
    prevRollActive: false,
    rollPitchRad: 0,
    rollCantRad: 0,
    flowFovBoostDeg: 0,
    fovPunchPeakDeg: 0,
    fovPunchTimerSec: 0,
    vaultPitchPeakRad: 0,
    vaultPitchTimerSec: 0,
    vaultPitchRad: 0,
    prevLandingImpactSpeed: 0,
    prevLandingEventSeq: 0,
    prevVaultKickPulse: 0,
    totalHeadYawRad: 0,
  };
}

export function createOnFootHeadOutput(): OnFootHeadOutput {
  return {
    eyeOffsetY: 0,
    eyeHeightM: ON_FOOT_STANDING_EYE_HEIGHT_M,
    offsetX: 0,
    bobOffsetY: 0,
    impactOffsetY: 0,
    pitchRad: 0,
    yawRad: 0,
    rollRad: 0,
    rollPitchOffsetRad: 0,
    rollInverted: false,
    fovDeg: ON_FOOT_BASE_FOV_DEG,
    totalHeadYawRad: 0,
    binauralRight: 0,
    binauralForward: 1,
    binauralPan: 0,
    breathPhase: 0,
  };
}

export function resetOnFootHeadState(state: OnFootHeadState): OnFootHeadState {
  state.eyeHeightM = ON_FOOT_STANDING_EYE_HEIGHT_M;
  state.eyeHeightVel = 0;
  state.impactOffsetY = 0;
  state.impactVelY = 0;
  state.impactPitchRad = 0;
  state.impactPitchVel = 0;
  state.cantRad = 0;
  state.bobOffsetY = 0;
  state.bobOffsetX = 0;
  state.bobPitchRad = 0;
  state.bobAmpSmooth = 0;
  state.bobBlend = 0;
  state.breathPhase = 0;
  state.rollTimerSec = 0;
  state.rollCompleted = false;
  state.prevRollActive = false;
  state.rollPitchRad = 0;
  state.rollCantRad = 0;
  state.flowFovBoostDeg = 0;
  state.fovPunchPeakDeg = 0;
  state.fovPunchTimerSec = 0;
  state.vaultPitchPeakRad = 0;
  state.vaultPitchTimerSec = 0;
  state.vaultPitchRad = 0;
  state.prevLandingImpactSpeed = 0;
  state.prevLandingEventSeq = 0;
  state.prevVaultKickPulse = 0;
  state.totalHeadYawRad = 0;
  return state;
}

/**
 * Advances anti-nausea Mirror's Edge 1P on-foot & parkour head kinematics strictly in place
 * on `state` and `out` (zero heap allocations, full NaN/Infinity guards) and returns `out`.
 */
export function stepOnFootHeadKinematics(
  state: OnFootHeadState,
  out: OnFootHeadOutput,
  input: OnFootHeadInput,
  dt: number
): OnFootHeadOutput {
  const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0;
  const speedMs = Number.isFinite(input.speedMs) ? clamp(input.speedMs, 0, 40) : 0;
  const walkPhase = Number.isFinite(input.walkPhase) ? input.walkPhase : 0;
  const grounded = Boolean(input.grounded);
  const isSprinting = Boolean(input.isSprinting);
  const isCrouching = Boolean(input.isCrouching);
  const isSliding = Boolean(input.isSliding);
  const isSwimming = Boolean(input.isSwimming);
  const wallSideRaw = Number.isFinite(input.wallRunSide) ? input.wallRunSide! : 0;
  const wallRunSide = wallSideRaw > 0.25 ? 1 : wallSideRaw < -0.25 ? -1 : 0;
  const wallRunning = wallRunSide !== 0;
  const slideSignRaw = Number.isFinite(input.slideCantSign) ? input.slideCantSign! : 1;
  const slideCantSign = slideSignRaw < 0 ? -1 : 1;
  const rollActive = Boolean(input.rollActive);
  const hasExplicitRollProgress =
    input.rollProgress !== undefined && Number.isFinite(input.rollProgress);
  const explicitRollProgress = hasExplicitRollProgress ? clamp(input.rollProgress!, 0, 1) : 0;
  const rollDurationSec = Number.isFinite(input.rollDurationSec)
    ? clamp(input.rollDurationSec!, 0.35, ON_FOOT_MAX_ROLL_DURATION_SEC)
    : ON_FOOT_ROLL_DURATION_SEC;
  const rollDirRaw = Number.isFinite(input.rollDirection) ? input.rollDirection! : 1;
  const rollDirection = rollDirRaw < 0 ? -1 : 1;
  const veteranRoll = Boolean(input.veteranRoll);
  const impactSpeed = Number.isFinite(input.landingImpactVy)
    ? clamp(Math.abs(input.landingImpactVy!), 0, 45)
    : 0;
  const hasLandingSeq =
    input.landingEventSeq !== undefined && Number.isFinite(input.landingEventSeq);
  const landingEventSeq = hasLandingSeq ? Math.floor(input.landingEventSeq!) : 0;
  const hasDutyFactor =
    input.dutyFactor !== undefined && Number.isFinite(input.dutyFactor);
  const dutyFactor = hasDutyFactor ? clamp(input.dutyFactor!, 0, 1) : 1;
  const surfaceGravity = Number.isFinite(input.surfaceGravity)
    ? clamp(input.surfaceGravity!, 1.0, 25.0)
    : ON_FOOT_REFERENCE_GRAVITY;
  const flowFactor = Number.isFinite(input.flowFactor) ? clamp(input.flowFactor!, 0, 1) : 0;
  const vaultKickPulse = Number.isFinite(input.vaultKickPulse)
    ? clamp(input.vaultKickPulse!, 0, 1)
    : 0;
  const bodyYawRad = Number.isFinite(input.bodyYawRad) ? input.bodyYawRad : 0;
  const lookYawRad = Number.isFinite(input.lookYawRad) ? clamp(input.lookYawRad, -1.55, 1.55) : 0;
  const lookPitchRad = Number.isFinite(input.lookPitchRad)
    ? clamp(input.lookPitchRad, -1.45, 1.45)
    : 0;
  const soundRight = Number.isFinite(input.soundRight) ? input.soundRight! : 0;
  const soundForward = Number.isFinite(input.soundForward) ? input.soundForward! : 1;

  const effortBreath = clamp((speedMs / 8.8) * 0.45 + flowFactor * 0.25 + (isSprinting ? 0.15 : 0), 0, 1);
  const breathRateHz = Number.isFinite(input.breathRateHz)
    ? clamp(input.breathRateHz!, 0.15, 1.6)
    : 0.28 + effortBreath * 0.67;

  // Sanitize state in case of external corruption
  if (!Number.isFinite(state.eyeHeightM)) state.eyeHeightM = ON_FOOT_STANDING_EYE_HEIGHT_M;
  if (!Number.isFinite(state.eyeHeightVel)) state.eyeHeightVel = 0;
  if (!Number.isFinite(state.impactOffsetY)) state.impactOffsetY = 0;
  if (!Number.isFinite(state.impactVelY)) state.impactVelY = 0;
  if (!Number.isFinite(state.impactPitchRad)) state.impactPitchRad = 0;
  if (!Number.isFinite(state.impactPitchVel)) state.impactPitchVel = 0;
  if (!Number.isFinite(state.cantRad)) state.cantRad = 0;
  if (!Number.isFinite(state.bobOffsetY)) state.bobOffsetY = 0;
  if (!Number.isFinite(state.bobOffsetX)) state.bobOffsetX = 0;
  if (!Number.isFinite(state.bobPitchRad)) state.bobPitchRad = 0;
  if (!Number.isFinite(state.bobAmpSmooth)) state.bobAmpSmooth = 0;
  if (!Number.isFinite(state.bobBlend)) state.bobBlend = 0;
  if (!Number.isFinite(state.breathPhase)) state.breathPhase = 0;
  if (!Number.isFinite(state.rollTimerSec)) state.rollTimerSec = 0;
  if (!Number.isFinite(state.rollPitchRad)) state.rollPitchRad = 0;
  if (!Number.isFinite(state.rollCantRad)) state.rollCantRad = 0;
  if (!Number.isFinite(state.flowFovBoostDeg)) state.flowFovBoostDeg = 0;
  if (!Number.isFinite(state.fovPunchPeakDeg)) state.fovPunchPeakDeg = 0;
  if (!Number.isFinite(state.fovPunchTimerSec)) state.fovPunchTimerSec = 0;
  if (!Number.isFinite(state.vaultPitchPeakRad)) state.vaultPitchPeakRad = 0;
  if (!Number.isFinite(state.vaultPitchTimerSec)) state.vaultPitchTimerSec = 0;
  if (!Number.isFinite(state.vaultPitchRad)) state.vaultPitchRad = 0;
  if (!Number.isFinite(state.prevLandingImpactSpeed)) state.prevLandingImpactSpeed = 0;
  if (!Number.isFinite(state.prevLandingEventSeq)) state.prevLandingEventSeq = 0;
  if (!Number.isFinite(state.prevVaultKickPulse)) state.prevVaultKickPulse = 0;

  // 1. Respiration phase (exact same formula as aircraft stepPilotHeadKinematics)
  if (safeDt > 0) {
    state.breathPhase = (state.breathPhase + safeDt * breathRateHz * TWO_PI) % TWO_PI;
  }

  // 2. Comfort Roll (default: <= 68° dipped pitch + ±18° cant) vs Veteran 360° Roll (<= 0.18 s inverted dwell)
  let inActiveRoll = false;
  let rollU = 0;
  if (rollActive) {
    if (hasExplicitRollProgress) {
      rollU = explicitRollProgress;
      inActiveRoll = rollU > 0 && rollU < 1;
      state.rollCompleted = rollU >= 1;
    } else {
      if (!state.prevRollActive) {
        state.rollTimerSec = 0;
        state.rollCompleted = false;
      }
      if (!state.rollCompleted) {
        state.rollTimerSec = Math.min(rollDurationSec, state.rollTimerSec + safeDt);
        rollU = clamp(state.rollTimerSec / rollDurationSec, 0, 1);
        inActiveRoll = rollU < 1;
        if (rollU >= 1) state.rollCompleted = true;
      }
    }
  } else {
    state.rollTimerSec = 0;
    state.rollCompleted = false;
  }
  state.prevRollActive = rollActive;

  let targetRollPitch = 0;
  let targetRollCant = 0;
  if (rollActive && !state.rollCompleted && rollU > 0) {
    const tuckSin = Math.sin(Math.PI * rollU);
    if (veteranRoll) {
      // C2 monotonic ease accelerating briskly through [-π/2, -3π/2]: inverted span Δu ≈ 0.264
      const tuck = rollU - Math.sin(TWO_PI * rollU) / TWO_PI;
      targetRollPitch = -TWO_PI * tuck;
      targetRollCant = rollDirection * ON_FOOT_VETERAN_ROLL_CANT_RAD * tuckSin;
    } else {
      // Comfort Roll: dipped horizon strictly <= 68° (-1.187 rad) with ±18° shoulder cant
      targetRollPitch = -ON_FOOT_COMFORT_ROLL_DIP_RAD * tuckSin;
      targetRollCant = rollDirection * ON_FOOT_COMFORT_ROLL_CANT_RAD * tuckSin;
    }
  }

  if (inActiveRoll || (rollActive && hasExplicitRollProgress)) {
    state.rollPitchRad = targetRollPitch;
    state.rollCantRad = targetRollCant;
  } else {
    // At roll completion (u=1 -> -2π equivalent to 0 upright), reset seamlessly without unwinding
    const rollDecayAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * 18.0) : 1;
    if (Math.abs(state.rollPitchRad + TWO_PI) < 0.15 || state.rollCompleted) {
      state.rollPitchRad = 0;
      state.rollCantRad = 0;
    } else {
      state.rollPitchRad += (0 - state.rollPitchRad) * rollDecayAlpha;
      state.rollCantRad += (0 - state.rollCantRad) * rollDecayAlpha;
    }
  }
  const rollInverted = Math.cos(state.rollPitchRad) < 0;

  // 3. Eye height target (standing 1.62 m, slide 0.76 m in [0.72, 0.82] m, crouch 1.08 m, roll tuck)
  //    Uses the same semi-implicit 2nd-order spring-damper integration & 2-substep guard as aircraft.
  let targetEyeHeightM = ON_FOOT_STANDING_EYE_HEIGHT_M;
  if (isSliding) {
    targetEyeHeightM = ON_FOOT_SLIDE_EYE_HEIGHT_M;
  } else if (isCrouching) {
    targetEyeHeightM = ON_FOOT_CROUCH_EYE_HEIGHT_M;
  }
  if (inActiveRoll || (rollActive && hasExplicitRollProgress && rollU < 1)) {
    const rollDropEye = ON_FOOT_STANDING_EYE_HEIGHT_M - (veteranRoll ? 0.72 : 0.78);
    const tuckEyeM = ON_FOOT_STANDING_EYE_HEIGHT_M - rollDropEye * Math.sin(Math.PI * rollU);
    if (tuckEyeM < targetEyeHeightM) targetEyeHeightM = tuckEyeM;
  }

  if (safeDt > 0) {
    // Slightly overdamped (k=165, c=26.8 -> ζ≈1.04) so slide smoothly settles in 0.72–0.82 m with no dip overshoot
    const kEye = 165.0;
    const cEye = 26.8;
    const subSteps = safeDt > 0.025 ? 2 : 1;
    const h = safeDt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      const a = kEye * (targetEyeHeightM - state.eyeHeightM) - cEye * state.eyeHeightVel;
      state.eyeHeightVel += a * h;
      state.eyeHeightM = clamp(state.eyeHeightM + state.eyeHeightVel * h, 0.60, 1.80);
    }
  } else {
    state.eyeHeightM = targetEyeHeightM;
    state.eyeHeightVel = 0;
  }

  // 4. Landing compression shock scaled by impact vy & surfaceGravity (2nd-order spring-damper)
  if (safeDt > 0) {
    let shouldTriggerLanding = false;
    if (hasLandingSeq) {
      if (landingEventSeq > state.prevLandingEventSeq && impactSpeed > 0.25) {
        shouldTriggerLanding = true;
      }
      state.prevLandingEventSeq = landingEventSeq;
    } else if (impactSpeed > 0.25 && state.prevLandingImpactSpeed <= 0.25) {
      shouldTriggerLanding = true;
    }
    if (shouldTriggerLanding) {
      const gravScale = clamp(surfaceGravity / ON_FOOT_REFERENCE_GRAVITY, 0.45, 2.0);
      const speedFactor = clamp(impactSpeed / 10.0, 0, 1.8);
      state.impactVelY -= (0.55 + 1.45 * speedFactor) * gravScale;
      state.impactPitchVel -= (0.28 + 0.85 * speedFactor) * gravScale;
    }
    state.prevLandingImpactSpeed = impactSpeed;

    const kShock = 196.0;
    const cShock = 24.0;
    const kNod = 180.0;
    const cNod = 22.4;
    const subSteps = safeDt > 0.025 ? 2 : 1;
    const h = safeDt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      const ay = kShock * (0 - state.impactOffsetY) - cShock * state.impactVelY;
      state.impactVelY += ay * h;
      state.impactOffsetY = clamp(state.impactOffsetY + state.impactVelY * h, -0.22, 0.03);

      const ap = kNod * (0 - state.impactPitchRad) - cNod * state.impactPitchVel;
      state.impactPitchVel += ap * h;
      state.impactPitchRad = clamp(state.impactPitchRad + state.impactPitchVel * h, -0.22, 0.08);
    }
  } else {
    state.impactOffsetY = 0;
    state.impactVelY = 0;
    state.impactPitchRad = 0;
    state.impactPitchVel = 0;
  }

  // 5. VOR-damped vertical stride bob synced to walkPhase (sin/cos)
  //    Walk: 0.004 m half-amp (0.008 m p2p); Sprint: 0.0105–0.012 m half-amp (0.021–0.024 m p2p, <= 0.025 m)
  const bobEligible = !isSliding && !isSwimming && !inActiveRoll && (grounded || wallRunning) && speedMs > 0.15;
  let targetBobAmp = 0;
  if (bobEligible) {
    if (wallRunning) {
      targetBobAmp = 0.008 * clamp(speedMs / 6.0, 0.4, 1.0);
    } else if (isCrouching) {
      targetBobAmp = 0.0025 * clamp(speedMs / 2.2, 0, 1);
    } else if (isSprinting || speedMs > 5.5) {
      const sprintBlend = clamp((speedMs - 5.5) / 8.0, 0, 1);
      targetBobAmp = clamp(
        ON_FOOT_SPRINT_BOB_MIN_AMP_M + sprintBlend * 0.001 + flowFactor * 0.0005,
        ON_FOOT_SPRINT_BOB_MIN_AMP_M,
        ON_FOOT_SPRINT_BOB_MAX_AMP_M
      );
    } else {
      targetBobAmp = ON_FOOT_WALK_BOB_AMP_M * clamp(speedMs / 3.0, 0, 1);
    }
  }

  const bobAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * 12.0) : 1;
  state.bobAmpSmooth += (targetBobAmp - state.bobAmpSmooth) * bobAlpha;
  const targetBobBlend = bobEligible ? 1 : 0;
  state.bobBlend += (targetBobBlend - state.bobBlend) * bobAlpha;

  const idleBreathScale = 1 - clamp(state.bobBlend, 0, 1);
  const breathSwayY =
    Math.sin(state.breathPhase) * (0.0011 + effortBreath * 0.0009) * idleBreathScale;
  const breathSwayPitch =
    Math.cos(state.breathPhase) * (0.0014 + effortBreath * 0.0012) * idleBreathScale;

  // Match gaitBiomechanics.ts comBobY phase:
  // - duty <= 0: sin(2 * phi)
  // - 0 < duty <= 0.5 (jog/sprint spring-mass bounce): -cos(2 * (phi - pi * duty))
  // - duty > 0.5 or omitted (walk inverted-pendulum): -cos(2 * phi)
  let bobWave: number;
  if (hasDutyFactor && dutyFactor <= 0) {
    bobWave = Math.sin(walkPhase * 2);
  } else if (hasDutyFactor && dutyFactor <= 0.5) {
    bobWave = -Math.cos(2 * (walkPhase - Math.PI * dutyFactor));
  } else {
    bobWave = -Math.cos(walkPhase * 2);
  }
  const rawBobY = bobWave * state.bobAmpSmooth + breathSwayY;
  state.bobOffsetY = clamp(
    rawBobY,
    -ON_FOOT_MAX_VERTICAL_BOB_M * 0.5,
    ON_FOOT_MAX_VERTICAL_BOB_M * 0.5
  );
  state.bobOffsetX = Math.sin(walkPhase) * state.bobAmpSmooth * 0.45;
  // Subtle VOR counter-pitch keeps the horizon retinal image steady (opposes vertical bob)
  state.bobPitchRad = -bobWave * state.bobAmpSmooth * 0.25 + breathSwayPitch;

  // 6. Rate-limited horizon cant (wall-run 8°–14°, slide subtle cant, roll ±18°/±8°, capped <= 120°/s)
  const rollDrivingCant = inActiveRoll || (rollActive && hasExplicitRollProgress && rollU < 1);
  let targetCantRad = 0;
  if (rollDrivingCant) {
    targetCantRad = state.rollCantRad;
  } else if (wallRunning) {
    // Wall on right (+1) -> lean/tilt head left (+rotZ); wall on left (-1) -> tilt head right (-rotZ)
    const wallSpeedT = clamp((speedMs - 5.0) / 8.0, 0, 1);
    const mag =
      ON_FOOT_WALL_RUN_CANT_MIN_RAD +
      (ON_FOOT_WALL_RUN_CANT_MAX_RAD - ON_FOOT_WALL_RUN_CANT_MIN_RAD) *
        clamp(wallSpeedT * 0.65 + flowFactor * 0.35, 0, 1);
    targetCantRad = wallRunSide * mag;
  } else if (isSliding) {
    targetCantRad = slideCantSign * ON_FOOT_SLIDE_CANT_RAD;
  }

  if (safeDt > 0) {
    const maxDelta = ON_FOOT_MAX_CANT_RATE_RAD_S * safeDt;
    const desiredDelta = rollDrivingCant
      ? targetCantRad - state.cantRad
      : (targetCantRad - state.cantRad) * (1 - Math.exp(-safeDt * 12.0));
    state.cantRad += clamp(desiredDelta, -maxDelta, maxDelta);
  } else {
    state.cantRad = targetCantRad;
  }

  // 7. Dynamic FOV kick: base 86°, Flow +4°..+10° (<= 100° max), vault/wall-kick +2.5°..+4.0° over ~0.35 s
  const targetFlowBoostDeg =
    flowFactor > 0.001
      ? ON_FOOT_FLOW_FOV_MIN_DEG +
        (ON_FOOT_FLOW_FOV_MAX_DEG - ON_FOOT_FLOW_FOV_MIN_DEG) * flowFactor
      : 0;
  const fovAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * 6.5) : 1;
  state.flowFovBoostDeg += (targetFlowBoostDeg - state.flowFovBoostDeg) * fovAlpha;

  let triggeredPunchThisTick = false;
  if (vaultKickPulse > 0.05 && state.prevVaultKickPulse <= 0.05) {
    state.fovPunchPeakDeg = clamp(
      ON_FOOT_FOV_PUNCH_MIN_DEG +
        (ON_FOOT_FOV_PUNCH_MAX_DEG - ON_FOOT_FOV_PUNCH_MIN_DEG) * vaultKickPulse,
      ON_FOOT_FOV_PUNCH_MIN_DEG,
      ON_FOOT_FOV_PUNCH_MAX_DEG
    );
    state.fovPunchTimerSec = ON_FOOT_FOV_PUNCH_DECAY_SEC;
    state.vaultPitchPeakRad = clamp(
      ON_FOOT_VAULT_PITCH_DIP_MIN_RAD +
        (ON_FOOT_VAULT_PITCH_DIP_MAX_RAD - ON_FOOT_VAULT_PITCH_DIP_MIN_RAD) * vaultKickPulse,
      ON_FOOT_VAULT_PITCH_DIP_MIN_RAD,
      ON_FOOT_VAULT_PITCH_DIP_MAX_RAD
    );
    state.vaultPitchTimerSec = ON_FOOT_VAULT_PITCH_DIP_SEC;
    triggeredPunchThisTick = true;
  }
  state.prevVaultKickPulse = vaultKickPulse;

  let fovPunchDeg = 0;
  if (state.fovPunchTimerSec > 0) {
    if (safeDt > 0 && !triggeredPunchThisTick) {
      state.fovPunchTimerSec = Math.max(0, state.fovPunchTimerSec - safeDt);
    }
    const rem = clamp(state.fovPunchTimerSec / ON_FOOT_FOV_PUNCH_DECAY_SEC, 0, 1);
    fovPunchDeg = state.fovPunchPeakDeg * rem * rem;
    if (state.fovPunchTimerSec === 0) state.fovPunchPeakDeg = 0;
  }

  let targetVaultPitchRad = 0;
  if (state.vaultPitchTimerSec > 0) {
    if (safeDt > 0 && !triggeredPunchThisTick) {
      state.vaultPitchTimerSec = Math.max(0, state.vaultPitchTimerSec - safeDt);
    }
    const u = clamp(1 - state.vaultPitchTimerSec / ON_FOOT_VAULT_PITCH_DIP_SEC, 0, 1);
    // Asymmetric C1 smoothstep bell: ease-in to peak (-10°..-14°) at u=0.40, ease-out to 0 at u=1.0
    const s = u < 0.4 ? u / 0.4 : (1 - u) / 0.6;
    const dipEnv = s * s * (3 - 2 * s);
    targetVaultPitchRad = inActiveRoll ? 0 : -state.vaultPitchPeakRad * dipEnv;
    if (state.vaultPitchTimerSec === 0) state.vaultPitchPeakRad = 0;
  }
  if (inActiveRoll) {
    const rollSuppressAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt * 18.0) : 1;
    state.vaultPitchRad += (0 - state.vaultPitchRad) * rollSuppressAlpha;
  } else {
    state.vaultPitchRad = targetVaultPitchRad;
  }

  const fovDeg = clamp(
    ON_FOOT_BASE_FOV_DEG + state.flowFovBoostDeg + fovPunchDeg,
    ON_FOOT_BASE_FOV_DEG,
    ON_FOOT_MAX_FOV_DEG
  );

  // 8. Head-tracked binaural pan projection reusing rotateBinauralPan
  const totalHeadYawRad = wrapAnglePi(bodyYawRad + lookYawRad);
  state.totalHeadYawRad = totalHeadYawRad;
  const binauralRight = rotateBinauralPan(soundRight, soundForward, totalHeadYawRad, 1.0);
  const binauralForward = rotateBinauralPan(soundForward, -soundRight, totalHeadYawRad, 1.0);
  const binauralPan = clamp(binauralRight, -0.92, 0.92);

  // 9. Populate pre-allocated output struct in place
  out.eyeHeightM = state.eyeHeightM;
  out.eyeOffsetY = state.eyeHeightM - ON_FOOT_STANDING_EYE_HEIGHT_M;
  out.offsetX = state.bobOffsetX;
  out.bobOffsetY = state.bobOffsetY;
  out.impactOffsetY = state.impactOffsetY;
  out.pitchRad =
    lookPitchRad + state.bobPitchRad + state.impactPitchRad + state.rollPitchRad + state.vaultPitchRad;
  out.yawRad = totalHeadYawRad;
  out.rollRad = state.cantRad;
  out.rollPitchOffsetRad = state.rollPitchRad;
  out.rollInverted = rollInverted;
  out.fovDeg = fovDeg;
  out.totalHeadYawRad = totalHeadYawRad;
  out.binauralRight = binauralRight;
  out.binauralForward = binauralForward;
  out.binauralPan = binauralPan;
  out.breathPhase = state.breathPhase;

  return out;
}

