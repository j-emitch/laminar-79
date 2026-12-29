import {
  clamp,
  qInvRotateVec,
  qRotateVec,
  smoothstep,
  vAdd,
  vCross,
  vDot,
  vLen,
  vLerp,
  vScale,
  vSub,
  vec3,
  type Vec3,
} from './math';
import {
  cloneAeroelasticWingState,
  computePrandtlGlauertFactor,
  computeSpeedOfSound,
  createAeroelasticWingState,
  stepAeroelasticWings,
  stepTailDownwashLag,
} from './aeroelastic';
import {
  BLEED_ANTI_ICE_THRUST_FRACTION,
  computeFlightLawAugmentation,
  createFlightLawAugmentation,
} from './avionics';
import { CRAFT_SPECS, assertNever } from './craftSpecs';
import { pressureMargin, wetDrag } from './cavitation';
import type { FlowField } from './flowField';
import { computeWieselsbergerFactor } from './terrain';
import type { AircraftState, FlowSample } from './types';

export interface WrenchResult {
  forceWorld: Vec3;
  poweredWorld: Vec3; // Translational thrust included in forceWorld, sampled at the same attitude
  // Extra wind power in watts from the spanwise flow differences actually
  // sampled by the wing. A wet hull or vacuum blend exposes less wing.
  stripPower?: { horizontal: number; vertical: number; wake: number; exposure: number };
  torqueBody: Vec3;
  liftTotal: number;
  dragTotal: number;
  effectiveCl: number;
  effectiveCd: number;
  alpha: number;
  beta: number;
  alphaDot: number;
  separationX: number;
  stallMargin: number;
  buffet: number;
  coandaSectors: number[];
  sculptRingTriggered: boolean;
  machNumber: number;
  speedOfSound: number;
  prandtlGlauertFactor: number;
  tailDownwashRad: number;
  leftWingSepX: number;
  rightWingSepX: number;
  wingBendLeftRad: number;
  wingBendRightRad: number;
  wingFlutterLeftRad: number;
  wingFlutterRightRad: number;
}

export interface AeroModel {
  computeWrench(
    craft: AircraftState,
    field: FlowField,
    centerFlow: FlowSample,
    dt: number,
    simTime: number,
    airTrimPitch?: number,
    isTrial?: boolean
  ): WrenchResult;
}

/**
 * Full ±180 deg airfoil polar with Viterna/flat-plate post-stall extrapolation
 * blended via Goman-Khrabrov attached-flow fraction x in [0, 1].
 */
export function evaluateAirfoilPolar(
  alphaRad: number,
  separationX: number,
  camberCl0: number,
  liftSlope: number,
  cd0: number,
  aspectRatio: number,
  oswaldE = 0.82,
  groundEffectPhi = 1.0
): { cl: number; cd: number; cm: number } {
  const sinA = Math.sin(alphaRad);
  const cosA = Math.cos(alphaRad);

  // Attached-flow thin-airfoil lift (extended smoothly via sin(alpha)*cos(alpha) for large alpha safety)
  const clAttached = camberCl0 + liftSlope * sinA * Math.max(0.25, Math.abs(cosA));
  // Fully separated flat-plate / Viterna post-stall lift: ~ 1.05 * sin(2*alpha)
  const clSeparated = 0.98 * Math.sin(2 * alphaRad);

  // Normalized Kirchhoff-Goman-Khrabrov blending: 0.0 at x=0 (fully separated) -> 1.0 at x=1 (fully attached)
  const sx = clamp(separationX, 0, 1);
  const blend = ((1 + Math.sqrt(sx)) ** 2 - 1) / 3;
  const clBase = clSeparated + (clAttached - clSeparated) * blend;
  const phi = clamp(groundEffectPhi, 0.45, 1.0);
  const cl = clBase * (1 + (1 - phi) * 0.18);

  // Induced drag + parasitic drag + separated form drag (zero at attached x=1, ~2*sin^2(a) when stalled!)
  const cdInduced = ((clBase * clBase) / (Math.PI * oswaldE * Math.max(1.2, aspectRatio))) * phi;
  const cdSep = 1.95 * sinA * sinA * (1 - clamp(separationX, 0, 1));
  const cd = cd0 + cdInduced * blend + cdSep;

  // Pitching moment (subtle nose-down camber moment + stall pitch-break)
  const cm = -0.04 * camberCl0 - 0.14 * (1 - blend) * Math.sign(alphaRad) * Math.abs(sinA);

  return { cl, cd, cm };
}

/**
 * Static separation function x0(alpha_eff) for Goman-Khrabrov dynamic stall model:
 * returns 1.0 for clean attached flow (|alpha| < stallAngle) and drops smoothly to 0 past stall.
 */
export function gomanKhrabrovStaticX0(alphaEffRad: number, stallAngleRad = 0.265): number {
  const absA = Math.abs(alphaEffRad);
  // Smooth sigmoid centered at stallAngleRad (~15.2 deg)
  const k = 18.0;
  return 1 / (1 + Math.exp(k * (absA - stallAngleRad)));
}

/**
 * Step the Goman-Khrabrov ODE:
 *   tau1 * dx/dt = x0(alpha - tau2 * alphaDot) - x
 * Gives real dynamic lift overshoot (~0.25-0.35s) and Cl-alpha hysteresis loops!
 */
export function stepGomanKhrabrov(
  currentX: number,
  alphaRad: number,
  alphaDotRad: number,
  dt: number,
  stallAngleRad = 0.265,
  tau1 = 0.15,
  tau2 = 0.13
): number {
  // Clamp extreme alphaDot spikes from single-tick gusts
  const clampedAlphaDot = clamp(alphaDotRad, -6, 6);
  const alphaEff = alphaRad - tau2 * clampedAlphaDot;
  const x0 = gomanKhrabrovStaticX0(alphaEff, stallAngleRad);
  const dx = (x0 - currentX) / Math.max(0.02, tau1);
  return clamp(currentX + dx * dt, 0.02, 1.0);
}

interface StripSpec {
  posBody: Vec3; // Lever arm from CG in body coordinates (m)
  area: number; // Strip area (m^2)
  spanAxis: Vec3; // Unit span vector in body frame
  chordAxis: Vec3; // Unit forward chord vector in body frame (default 0,0,-1)
  camberCl0: number;
  liftSlope: number;
  cd0: number;
  aspectRatio: number;
  controlType: 'aileron_L' | 'aileron_R' | 'elevator' | 'rudder' | 'wing_inner';
  sampleWake: boolean; // Sample 3D wake at root/mid/tip for real induced-roll moments
}

const STILL = vec3();
const SOL_DRIFTER_STRIPS: StripSpec[] = [
  // Left Wing (3 strips: outer, mid, inner)
  {
    posBody: vec3(-4.2, 0.05, 0.08),
    area: 2.35,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.21,
    liftSlope: 4.85,
    cd0: 0.013,
    aspectRatio: 6.5,
    controlType: 'aileron_L',
    sampleWake: true,
  },
  {
    posBody: vec3(-2.6, 0.02, 0.06),
    area: 2.85,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.23,
    liftSlope: 4.95,
    cd0: 0.013,
    aspectRatio: 6.5,
    controlType: 'wing_inner',
    sampleWake: true,
  },
  {
    posBody: vec3(-1.15, 0.0, 0.04),
    area: 2.8,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.23,
    liftSlope: 4.95,
    cd0: 0.014,
    aspectRatio: 6.5,
    controlType: 'wing_inner',
    sampleWake: false,
  },
  // Right Wing (3 strips: inner, mid, outer)
  {
    posBody: vec3(1.15, 0.0, 0.04),
    area: 2.8,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.23,
    liftSlope: 4.95,
    cd0: 0.014,
    aspectRatio: 6.5,
    controlType: 'wing_inner',
    sampleWake: false,
  },
  {
    posBody: vec3(2.6, 0.02, 0.06),
    area: 2.85,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.23,
    liftSlope: 4.95,
    cd0: 0.013,
    aspectRatio: 6.5,
    controlType: 'wing_inner',
    sampleWake: true,
  },
  {
    posBody: vec3(4.2, 0.05, 0.08),
    area: 2.35,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.21,
    liftSlope: 4.85,
    cd0: 0.013,
    aspectRatio: 6.5,
    controlType: 'aileron_R',
    sampleWake: true,
  },
  // Horizontal Stabilizer (behind CG at +Z = +4.45m -> longitudinal static stability & level cruise trim!)
  {
    posBody: vec3(0, 0.25, 4.45),
    area: 3.3,
    spanAxis: vec3(1, 0, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0.02, // Geometric tail incidence balanced against explicit convective wing downwash eps(Cl)!
    liftSlope: 4.2,
    cd0: 0.012,
    aspectRatio: 4.4,
    controlType: 'elevator',
    sampleWake: false,
  },
  // Vertical Tail Fin (behind CG at +Z = +4.35m -> natural directional weathercock stability!)
  {
    posBody: vec3(0, 1.05, 4.35),
    area: 2.55,
    spanAxis: vec3(0, 1, 0),
    chordAxis: vec3(0, 0, -1),
    camberCl0: 0,
    liftSlope: 4.0,
    cd0: 0.012,
    aspectRatio: 3.2,
    controlType: 'rudder',
    sampleWake: false,
  },
];

/** Elevator trim-tab authority for the Sol-Drifter (rad of tail incidence at trim = ±1). */
export const TRIM_ELEVATOR_RAD = 0.095;
/** Fraction of full stick a full trim wind adds to the T2/T3 pitch channel (rim balance / sheath bias). */
export const TRIM_PITCH_BIAS = 0.3;

/**
 * C1-smooth Wieselsberger ground-effect induced-drag multiplier that tapers cleanly
 * to 1.0 across [1.15 * wingspan, 1.55 * wingspan] (eliminating the C0 step at 1.4 * b).
 */
function computeGroundEffectPhi(agl: number, wingspan: number, chorusExact = false): number {
  const b = Math.max(0.5, wingspan);
  if (chorusExact) {
    if (agl >= 1.4 * b) return 1.0;
    return Math.min(
      computeWieselsbergerFactor(agl, b),
      computeWieselsbergerFactor(Math.max(0.2, (agl - 2.5) * 0.35), b)
    );
  }
  if (agl >= 1.55 * b) return 1.0;
  const rawPhi = Math.min(
    computeWieselsbergerFactor(agl, b),
    computeWieselsbergerFactor(Math.max(0.2, (agl - 2.5) * 0.35), b)
  );
  const fade = smoothstep(1.15 * b, 1.55 * b, agl);
  return rawPhi + (1.0 - rawPhi) * fade;
}

export interface SasAugmentation {
  pitch: number;
  roll: number;
  yaw: number;
  authority: number; // 0..1 magnitude of series-actuator command
}

/**
 * Authentic 1970s hydromechanical Stability Augmentation System (the Sol-Drifter "Mechanical Governor").
 * - Pitch / roll / yaw rate dampers (washout-free, gain-scheduled on dynamic pressure) kill PIO.
 * - Gentle wing-leveller only near neutral stick and moderate bank.
 * - Soft AoA limiter (the original governor) near the stall break.
 * - Limited ±35% series-actuator authority: a determined pilot can always override it.
 * Returns zero augmentation when the governor is disengaged (H / stripped).
 */
export function computeSasAugmentation(craft: AircraftState, alpha: number, qBody: number): SasAugmentation {
  return computeFlightLawAugmentation(createFlightLawAugmentation(), craft, alpha, qBody);
}

/**
 * Wrapper around computeFlightLawAugmentation that preserves craft.controls latch fields
 * when isTrial is true so trial wrench probes never mutate live aircraft state.
 */
function computeTrialAwareLawAug(
  out: SasAugmentation,
  craft: AircraftState,
  alpha: number,
  qBody: number,
  isTrial: boolean
): SasAugmentation {
  if (!isTrial) return computeFlightLawAugmentation(out, craft, alpha, qBody);
  const ctl = craft.controls;
  const hadHoldEngaged = Object.prototype.hasOwnProperty.call(ctl, '_holdEngaged');
  const prevHoldEngaged = ctl._holdEngaged;
  const hadHoldPitch = Object.prototype.hasOwnProperty.call(ctl, '_holdPitchRad');
  const prevHoldPitch = ctl._holdPitchRad;
  const hadHoldBank = Object.prototype.hasOwnProperty.call(ctl, '_holdBankRad');
  const prevHoldBank = ctl._holdBankRad;
  const prevSasAuth = ctl.sasAuthority;
  const res = computeFlightLawAugmentation(out, craft, alpha, qBody);
  // createInitialControlState() seeds all three _hold* keys, so delete never fires on the live hot path;
  // this branch preserves exact property-absence restoration for tests/r8Regressions.test.ts Variant B.
  if (hadHoldEngaged) ctl._holdEngaged = prevHoldEngaged;
  else delete ctl._holdEngaged;
  if (hadHoldPitch) ctl._holdPitchRad = prevHoldPitch;
  else delete ctl._holdPitchRad;
  if (hadHoldBank) ctl._holdBankRad = prevHoldBank;
  else delete ctl._holdBankRad;
  ctl.sasAuthority = prevSasAuth;
  return res;
}

/**
 * Returns a smooth [0, 1] guard factor strictly for solo expedition flights
 * (`expedition && !chorus`) in supersonic/hypersonic upper-atmosphere regimes:
 * - Upper band (`y > 0.38 * karman`): ramps smoothly across Mach 1.0..1.08 (aligned with `computeHighAltMachAssist`).
 * - Mid-upper hypersonic (`y > 0.35 * karman && M > 2.2`): ramps across Mach 2.2..2.5.
 * Returns exact 0 for all low-altitude, subsonic/transonic (M <= 1.0), and Chorus flight
 * so existing aero physics remain 100% bit-identical.
 */
function soloHypersonicGate(craft: AircraftState, machNumber: number): number {
  if (!craft.flight?.expedition || craft.flight?.chorus || machNumber <= 1.0) {
    return 0;
  }
  const rawKarman = craft.flight.karmanAltitudeM;
  const karman =
    typeof rawKarman === 'number' && Number.isFinite(rawKarman) && rawKarman > 200
      ? rawKarman
      : 1200;
  if (craft.pos.y > 0.38 * karman) {
    return smoothstep(1.0, 1.08, machNumber);
  }
  if (craft.pos.y > 0.35 * karman && machNumber > 2.2) {
    return smoothstep(2.2, 2.5, machNumber);
  }
  return 0;
}

/**
 * Caps effective dynamic pressure so peak upper-atmosphere supersonic/hypersonic
 * lift and drag stay in a controllable ~3-6G envelope instead of spiking to >30G G-LOC.
 * Exact no-op when `gate <= 0` or `q <= qCap`.
 */
function applySoloHypersonicQCap(
  q: number,
  gate: number,
  craft: AircraftState
): number {
  if (gate <= 0) return q;
  const qCap = (craft.mass * 9.80665 * 1.6) / Math.max(8, craft.wingArea);
  if (q <= qCap) return q;
  const t = 1 - clamp(gate, 0, 1);
  const t2 = t * t;
  return qCap + (q - qCap) * (t2 * t2);
}

function applySoloHypersonicWaveDragCap(rawWaveDrag: number, gate: number): number {
  if (gate <= 0 || rawWaveDrag <= 0.55) return rawWaveDrag;
  return rawWaveDrag + (0.55 - rawWaveDrag) * gate;
}

/**
 * TIER 1 — MK-I "Sol-Drifter"
 * Multi-element Blade-Element Aerodynamics + Goman-Khrabrov Dynamic Stall
 * + Wagner Unsteady Lift Lag + Strippable Mechanical Yoke Governor.
 */
export class BladeElementAero implements AeroModel {
  private readonly maxThrust = CRAFT_SPECS.sol_drifter.maxThrust;
  private readonly _lawAug = createFlightLawAugmentation();
  private readonly _coandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];
  private readonly _trialCoandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];

  public computeWrench(
    craft: AircraftState,
    field: FlowField,
    centerFlow: FlowSample,
    dt: number,
    simTime: number,
    airTrimPitch = craft.controls.trimPitch ?? 0,
    isTrial = false
  ): WrenchResult {
    const rho = centerFlow.density;
    const vRelWorld = vSub(craft.vel, centerFlow.velocity);
    const vRelBody = qInvRotateVec(craft.quat, vRelWorld);
    const airspeed = vLen(vRelBody);
    const uFwd = -vRelBody.z;
    const alpha = airspeed > 1.5 ? Math.atan2(-vRelBody.y, Math.max(0.5, uFwd)) : 0;
    const beta = airspeed > 1.5 ? Math.asin(clamp(vRelBody.x / airspeed, -1, 1)) : 0;
    const alphaDot = dt > 1e-5 ? (alpha - craft._prevAlpha) / dt : 0;
    if (!isTrial) craft._prevAlpha = alpha;

    // Step Goman-Khrabrov separation state x in [0, 1]
    // Alpine wing icing physically roughens the leading edge, lowering critical stall AoA by up to 3.5° (0.061 rad)
    // and degrading effective Cl_max by up to 16%!
    // Active boundary-layer suction pump delays stall onset by +1.8° (0.0314 rad) and cuts parasitic drag by 10%.
    const aeroGate = smoothstep(0.005, 0.04, rho);
    const icingFactor = clamp(craft._icingFactor ?? craft.aero?.icingFactor ?? 0, 0, 1);
    const pumpOn = Boolean(craft.upgrades.laminarBoundaryPump);
    const cd0Scale = 1 - (pumpOn ? 0.1 * aeroGate : 0);
    const stallAngle = 0.265 - 0.061 * icingFactor + (pumpOn ? 0.0314 * aeroGate : 0); // ~15.2 deg clean (+1.8 deg w/ suction)
    const iceLiftScale = 1 - 0.16 * icingFactor;

    // Local thermodynamics -> exact ideal-gas speed of sound a(T) & Prandtl-Glauert compressibility
    const localTempC = craft.aero?.tempC ?? 15;
    const speedOfSound = computeSpeedOfSound(localTempC);
    const machNumber = (airspeed / speedOfSound) * aeroGate;
    const hyperGate = soloHypersonicGate(craft, machNumber);
    const prandtlGlauertFactor = computePrandtlGlauertFactor(machNumber);
    const waveDragAdd = applySoloHypersonicWaveDragCap(
      machNumber > 0.62 ? 0.42 * (machNumber - 0.62) ** 2 : 0,
      hyperGate
    );

    // Persistent per-strip separation, previous-alpha, downwash & aeroelastic states (zero per-tick alloc once initialized)
    let stripSepArr: number[];
    let stripPrevAlphaArr: number[];
    let elasticState: ReturnType<typeof createAeroelasticWingState>;
    if (isTrial) {
      stripSepArr =
        craft._stripSeparationX && craft._stripSeparationX.length === 6
          ? craft._stripSeparationX.slice()
          : [
              craft._gkSeparationX,
              craft._gkSeparationX,
              craft._gkSeparationX,
              craft._gkSeparationX,
              craft._gkSeparationX,
              craft._gkSeparationX,
            ];
      stripPrevAlphaArr =
        craft._stripPrevAlpha && craft._stripPrevAlpha.length === 6
          ? craft._stripPrevAlpha.slice()
          : [alpha, alpha, alpha, alpha, alpha, alpha];
      elasticState = cloneAeroelasticWingState(craft._aeroelastic);
    } else {
      if (!craft._stripSeparationX || craft._stripSeparationX.length !== 6) {
        craft._stripSeparationX = [
          craft._gkSeparationX,
          craft._gkSeparationX,
          craft._gkSeparationX,
          craft._gkSeparationX,
          craft._gkSeparationX,
          craft._gkSeparationX,
        ];
      }
      if (!craft._stripPrevAlpha || craft._stripPrevAlpha.length !== 6) {
        craft._stripPrevAlpha = [alpha, alpha, alpha, alpha, alpha, alpha];
      }
      if (!craft._aeroelastic) {
        craft._aeroelastic = createAeroelasticWingState();
      }
      stripSepArr = craft._stripSeparationX;
      stripPrevAlphaArr = craft._stripPrevAlpha;
      elasticState = craft._aeroelastic;
    }

    // Convectively lagged wing downwash angle seen by horizontal stabilizer
    const tailDownwashRad = craft._tailDownwashRad ?? 0;

    // Pilot command + 1970s hydromechanical SAS (Mechanical Governor) series-actuator augmentation.
    // The SAS only moves the real control surfaces (limited authority) — every force below still
    // comes from the blade-element airflow, so stall, wake and dynamic soaring stay 100% physical.
    const sas = computeTrialAwareLawAug(
      this._lawAug,
      craft,
      alpha,
      0.5 * rho * airspeed * airspeed,
      isTrial
    );
    const crispMult = 1 + (craft._propulsion?.controlCrispness ?? 0);
    const pitchCmd = clamp(craft.controls.pitch * crispMult + sas.pitch, -1.28, 1.28);
    const rollCmd = clamp(craft.controls.roll * crispMult + sas.roll, -1.28, 1.28);
    const yawCmd = clamp(craft.controls.yaw + sas.yaw, -1.25, 1.25);
    // Elevator trim tab: ±1 trim ≈ ±5.4° of tail incidence (≈ 1/3 of full stick authority)
    const trimIncidence = clamp(airTrimPitch, -1, 1) * TRIM_ELEVATOR_RAD;
    const sig = craft.controls.signature; // Air-brake + flap snap (camber boost + speedbrake drag)

    // True Wieselsberger Ground Effect smoothly tapered to 1.0 across [1.15b, 1.55b]
    const agl = centerFlow.terrainAgl ?? 999;
    const groundEffectPhi = computeGroundEffectPhi(agl, craft.wingspan, Boolean(craft.flight?.chorus));

    let forceBody = vec3(0, 0, 0);
    let torqueBody = vec3(0, 0, 0);
    let wingLiftForceBody = vec3(0, 0, 0);
    let wingLiftTorqueBody = vec3(0, 0, 0);
    let rawWingLift = 0;
    let tailLift = 0;
    let totalDrag = 0;
    let leftSepAreaSum = 0;
    let leftAreaSum = 0;
    let rightSepAreaSum = 0;
    let rightAreaSum = 0;
    let bendMomentLeft = 0;
    let bendMomentRight = 0;

    // Reference ambient+wake velocity at CG so strip queries add ONLY spatial wake/shear delta
    // without erasing terrain ridge lift (+18 m/s), canyon Venturi speedup, or cloud/volcano updrafts!
    const reference = field.segments.length > 0 ? field.sample(craft.pos, simTime, craft.id) : centerFlow;
    let liftH = 0, liftV = 0, liftWake = 0;
    let dragH = 0, dragV = 0, dragWake = 0;

    // Evaluate all 8 lifting strips (0..2 = port wing, 3..5 = starboard wing, 6 = H-tail, 7 = V-fin)
    for (let idx = 0; idx < SOL_DRIFTER_STRIPS.length; idx++) {
      const strip = SOL_DRIFTER_STRIPS[idx];
      let localWindWorld = centerFlow.velocity;
      let local: FlowSample | undefined;
      let difference: Vec3 | undefined;
      if (strip.sampleWake && field.segments.length > 0) {
        const stripWorldPos = vAdd(craft.pos, qRotateVec(craft.quat, strip.posBody));
        local = field.sample(stripWorldPos, simTime, craft.id);
        difference = vSub(local.velocity, reference.velocity);
        localWindWorld = vAdd(centerFlow.velocity, difference);
      }

      const vCgRelBody = qInvRotateVec(craft.quat, vSub(craft.vel, localWindWorld));
      // v_local = v_cg_rel + omega x r_strip
      const vRot = vCross(craft.omega, strip.posBody);
      const vLocal = vAdd(vCgRelBody, vRot);

      const nHat = vCross(strip.spanAxis, strip.chordAxis); // Wing: +Y; Fin: -X
      const vChord = vDot(vLocal, strip.chordAxis);
      const vNorm = vDot(vLocal, nHat);
      const v2d = Math.hypot(vChord, vNorm);
      if (v2d < 0.8) continue;

      let stripAlpha = Math.atan2(-vNorm, Math.max(0.5, vChord));
      const isTail = strip.controlType === 'elevator' || strip.controlType === 'rudder';

      // Swept-wing dihedral sideslip coupling: slipping right (beta > 0) raises windward right-wing AoA
      // (stabilizing Cl_beta at cruise, authentic windward wing-drop & incipient spin when pushed past stall!)
      if (!isTail) {
        stripAlpha += Math.sign(strip.posBody.x) * beta * 0.28;
      }

      // Apply physical control-surface effective incidence deflections & lagged tail downwash
      let camberBoost = 0;
      if (strip.controlType === 'aileron_L') {
        // Roll right (+rollCmd) -> left wing trailing edge down (+alpha) -> lift up on left wing -> -omega_z!
        stripAlpha += rollCmd * 0.24;
      } else if (strip.controlType === 'aileron_R') {
        stripAlpha -= rollCmd * 0.24;
      } else if (strip.controlType === 'wing_inner') {
        // Flap snap on Space boosts camber cleanly for tight flick turns
        camberBoost = sig * 0.28;
      } else if (strip.controlType === 'elevator') {
        // Pitch up (+pitchCmd) -> tail trailing edge UP -> downward lift on tail behind CG -> +omega_x!
        // Plus real convectively lagged wing downwash reducing horizontal tail effective AoA
        stripAlpha -= pitchCmd * 0.27 + trimIncidence + tailDownwashRad;
      } else if (strip.controlType === 'rudder') {
        // nHat is -X (left). Yaw right (+yawCmd) -> push tail LEFT (-X = +nHat) -> -omega_y!
        stripAlpha += yawCmd * 0.25;
      }

      // Independent per-strip Goman-Khrabrov separation state for all 6 main wing strips!
      let stripSep: number;
      if (!isTail && idx < 6) {
        const stripAlphaDot = dt > 1e-5 ? (stripAlpha - stripPrevAlphaArr[idx]) / dt : 0;
        stripPrevAlphaArr[idx] = stripAlpha;
        // Outboard wingtip strips stall slightly earlier under tip vortex loading (~0.8° margin)
        const tipPenalty = idx === 0 || idx === 5 ? 0.014 : 0;
        stripSep = stepGomanKhrabrov(
          stripSepArr[idx],
          stripAlpha,
          stripAlphaDot,
          dt,
          stallAngle - tipPenalty,
          0.15,
          0.13
        );
        stripSepArr[idx] = stripSep;
        if (strip.posBody.x < 0) {
          leftSepAreaSum += stripSep * strip.area;
          leftAreaSum += strip.area;
        } else {
          rightSepAreaSum += stripSep * strip.area;
          rightAreaSum += strip.area;
        }
      } else {
        stripSep = gomanKhrabrovStaticX0(stripAlpha, 0.34 - 0.04 * icingFactor);
      }

      const polar = evaluateAirfoilPolar(
        stripAlpha,
        stripSep,
        strip.camberCl0 + camberBoost,
        strip.liftSlope * prandtlGlauertFactor,
        strip.cd0 * cd0Scale + (isTail ? 0 : waveDragAdd),
        strip.aspectRatio,
        0.82,
        isTail ? 1.0 : groundEffectPhi
      );

      const qLocalBase = applySoloHypersonicQCap(0.5 * rho * v2d * v2d, hyperGate, craft);
      // High-AoA stalled wing wake partially blankets the dorsal vertical fin (physical spin-entry mechanism!)
      const finWakeScale =
        strip.controlType === 'rudder' ? 0.45 + 0.55 * craft._gkSeparationX : 1.0;
      const qLocal = qLocalBase * finWakeScale;
      const stripCl = isTail ? polar.cl : polar.cl * iceLiftScale;
      const liftMag = qLocal * strip.area * stripCl;
      const dragMag = qLocal * strip.area * polar.cd;

      // Lift unit vector perpendicular to v2d in (chordAxis, nHat) plane
      const lHat = vScale(
        vAdd(vScale(strip.chordAxis, -vNorm), vScale(nHat, vChord)),
        1 / v2d
      );
      const dHat = vScale(
        vAdd(vScale(strip.chordAxis, -vChord), vScale(nHat, -vNorm)),
        1 / v2d
      );

      const fLift = vScale(lHat, liftMag);
      const fDrag = vScale(dHat, dragMag);

      // Only outboard wing strips sample a different flow. Retain the
      // separate lift terms until the unsteady circulation factor is known.
      if (local && difference) {
        const lift = qRotateVec(craft.quat, fLift);
        const drag = qRotateVec(craft.quat, fDrag);
        liftH += lift.x * difference.x + lift.z * difference.z;
        dragH += drag.x * difference.x + drag.z * difference.z;
        liftV += lift.y * difference.y;
        dragV += drag.y * difference.y;
        if (local.foreignWake || reference.foreignWake) {
          const wake = vSub(local.foreignWake ?? STILL, reference.foreignWake ?? STILL);
          liftWake += vDot(lift, wake);
          dragWake += vDot(drag, wake);
        }
      }

      if (!isTail) {
        wingLiftForceBody = vAdd(wingLiftForceBody, fLift);
        wingLiftTorqueBody = vAdd(wingLiftTorqueBody, vCross(strip.posBody, fLift));
        rawWingLift += liftMag;
        // Integrate real spanwise root bending moment M_bend = sum(|y_i| * L_i)
        const armM = Math.abs(strip.posBody.x);
        if (strip.posBody.x < 0) {
          bendMomentLeft += armM * liftMag;
        } else {
          bendMomentRight += armM * liftMag;
        }
      } else {
        forceBody = vAdd(forceBody, fLift);
        torqueBody = vAdd(torqueBody, vCross(strip.posBody, fLift));
        if (strip.controlType !== 'rudder') {
          tailLift += liftMag;
        }
      }

      forceBody = vAdd(forceBody, fDrag);
      torqueBody = vAdd(torqueBody, vCross(strip.posBody, fDrag));

      // Local airfoil pitching moment around span axis
      const chordLen = 1.6;
      const mAero = qLocal * strip.area * chordLen * polar.cm;
      torqueBody = vAdd(torqueBody, vScale(strip.spanAxis, mAero));

      totalDrag += dragMag;
    }

    const leftWingSepX =
      leftAreaSum > 0 ? clamp(leftSepAreaSum / leftAreaSum, 0, 1) : craft._gkSeparationX;
    const rightWingSepX =
      rightAreaSum > 0 ? clamp(rightSepAreaSum / rightAreaSum, 0, 1) : craft._gkSeparationX;
    const sepX = clamp(0.5 * (leftWingSepX + rightWingSepX), 0, 1);
    if (!isTrial) craft._gkSeparationX = sepX;

    // Physical Wagner unsteady circulation build-up lag on main wing lift (85%..100% transient build-up on pitch/gust,
    // 1.00 identically in steady level trim/glide when alphaDot === 0)
    const qBody = applySoloHypersonicQCap(0.5 * rho * airspeed * airspeed, hyperGate, craft);
    const qWing = Math.max(10, qBody * craft.wingArea);
    const wingOnlyCl = clamp(rawWingLift / qWing, -2.5, 2.8);
    const rawCl = clamp((rawWingLift + tailLift) / qWing, -2.5, 2.8);
    let wagnerClLag = craft._wagnerClLag;
    if (Math.abs(alphaDot) < 1e-4) {
      wagnerClLag = rawCl;
    } else {
      const wagnerAlpha = 1 - Math.exp(-dt / 0.045);
      wagnerClLag += (rawCl - wagnerClLag) * wagnerAlpha;
    }
    if (!isTrial) craft._wagnerClLag = wagnerClLag;
    const unsteadyGate = clamp(Math.abs(alphaDot) / 0.35, 0, 1);
    const lagRatio =
      Math.abs(rawCl) > 0.08 ? clamp(wagnerClLag / rawCl, 0.85, 1.08) : 1.0;
    const wagnerLiftMult = 1 + (lagRatio - 1) * unsteadyGate;

    // Update convectively lagged tail downwash for next tick (AR = 6.5, tail moment arm l_t = 4.45m)
    const nextTailDownwash = stepTailDownwashLag(
      tailDownwashRad,
      wingOnlyCl * wagnerLiftMult,
      6.5,
      4.45,
      airspeed,
      dt
    );
    if (!isTrial) craft._tailDownwashRad = nextTailDownwash;

    // Step damped 2nd-order aeroelastic wing bending & stall-buffet flutter
    const elastic = stepAeroelasticWings(
      elasticState,
      craft.tier,
      bendMomentLeft * wagnerLiftMult,
      bendMomentRight * wagnerLiftMult,
      leftWingSepX,
      rightWingSepX,
      qBody,
      centerFlow.turbulence,
      dt,
      simTime
    );

    forceBody = vAdd(forceBody, vScale(wingLiftForceBody, wagnerLiftMult));
    torqueBody = vAdd(torqueBody, vScale(wingLiftTorqueBody, wagnerLiftMult));
    const totalLift = rawWingLift * wagnerLiftMult + tailLift;

    // Fuselage parasitic drag + mechanical air-brake (Space)
    if (airspeed > 0.5) {
      const fDragArea = 0.16 * cd0Scale + sig * 1.45; // Sleek retro-interceptor + air-brake petals on Space!
      const fFuseMag = qBody * fDragArea;
      const fFuse = vScale(vRelBody, -fFuseMag / airspeed);
      forceBody = vAdd(forceBody, fFuse);
      totalDrag += fFuseMag;
    }

    // Ducted-fan axial thrust along -Z_body (literally 0 N when throttle === 0 and boost === 0! Bleed-air anti-ice diverts 8% thrust)
    const bleedThrustScale = craft.controls.antiIceEnabled ? 1 - BLEED_ANTI_ICE_THRUST_FRACTION : 1.0;
    const prop = craft._propulsion;
    const boostExtra = prop
      ? Math.max(0, prop.boostThrustFraction + prop.whipBonusThrustFraction)
      : 0;
    const rhoThrustScale = 0.45 + 0.55 * (rho / 1.225);
    const thrust =
      (Math.max(0, craft.controls.throttle) + boostExtra) *
      this.maxThrust *
      rhoThrustScale *
      bleedThrustScale;
    forceBody.z -= thrust;

    // Stall buffet: band-limited deterministic harmonic noise on roll/pitch moments as flow separates
    const minWingSep = Math.min(leftWingSepX, rightWingSepX);
    const buffet = clamp((1 - minWingSep) * 0.95 + centerFlow.turbulence * 0.5, 0, 1);
    if (buffet > 0.05 && airspeed > 12 && qBody > 5) {
      const vibA = Math.sin(simTime * 37.0) + 0.6 * Math.sin(simTime * 61.3);
      const vibB = Math.cos(simTime * 43.7) + 0.5 * Math.sin(simTime * 73.1);
      const scale = buffet * clamp(qBody / 1800, 0, 2.2);
      torqueBody.x += vibA * 290 * scale;
      torqueBody.z += vibB * 480 * scale;
    }

    const effectiveCd = clamp(totalDrag / qWing, 0.01, 2.5);
    const stallRef = Math.max(0.24, stallAngle + 0.075);
    const stallMargin = clamp(
      minWingSep * (1 - clamp(Math.abs(alpha) / stallRef, 0, 0.65)) * (1 - 0.12 * icingFactor),
      0,
      1
    );

    const coandaOut = isTrial ? this._trialCoandaBuf : this._coandaBuf;
    coandaOut[0] = stripSepArr[0];
    coandaOut[1] = stripSepArr[1];
    coandaOut[2] = stripSepArr[2];
    coandaOut[3] = sepX;
    coandaOut[4] = sepX;
    coandaOut[5] = stripSepArr[3];
    coandaOut[6] = stripSepArr[4];
    coandaOut[7] = stripSepArr[5];

    return {
      forceWorld: qRotateVec(craft.quat, forceBody),
      poweredWorld: qRotateVec(craft.quat, vec3(0, 0, -thrust)),
      stripPower: {
        horizontal: liftH * wagnerLiftMult + dragH,
        vertical: liftV * wagnerLiftMult + dragV,
        wake: liftWake * wagnerLiftMult + dragWake,
        exposure: 1,
      },
      torqueBody,
      liftTotal: totalLift,
      dragTotal: totalDrag,
      effectiveCl: wagnerClLag,
      effectiveCd,
      alpha,
      beta,
      alphaDot,
      separationX: sepX,
      stallMargin,
      buffet,
      coandaSectors: coandaOut,
      sculptRingTriggered: false,
      machNumber,
      speedOfSound,
      prandtlGlauertFactor,
      tailDownwashRad: nextTailDownwash,
      leftWingSepX,
      rightWingSepX,
      wingBendLeftRad: elastic.bendLeftRad,
      wingBendRightRad: elastic.bendRightRad,
      wingFlutterLeftRad: elastic.flutterLeftRad,
      wingFlutterRightRad: elastic.flutterRightRad,
    };
  }
}

/**
 * TIER 2 — Type-77 "Velvet Saucer"
 * Grounded in the 1959 Avro VZ-9 Avrocar:
 * - N = 8 radial Coandă blowing jet sectors over a convex toroidal rim
 * - Per-sector windward detachment & reattachment hysteresis (real data for cockpit 8-bar disco EQ!)
 * - Holonomic lateral translation via Q/E differential sector blowing (slide without banking!)
 * - Central turborotor gyroscopic precession (cancelled by Counter-Rotating Rotor upgrade)
 * - High-speed transition to low-aspect-ratio lifting body with Polhamus vortex lift:
 *     C_L = Kp*sin(alpha)*cos^2(alpha) + Kv*sin^2(alpha)*cos(alpha)
 */
export class CoandaRadialAero implements AeroModel {
  private readonly numSectors = 8;
  private readonly discRadius = 4.6; // m
  private readonly maxJetThrust = CRAFT_SPECS.velvet_saucer.maxThrust; // N total radial jet momentum flux at full throttle
  private readonly rotorAngMomentum = 1650; // kg*m^2/s (creates authentic Avrocar precession!)
  private readonly _lawAug = createFlightLawAugmentation();
  private readonly _coandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];
  private readonly _trialCoandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];

  public computeWrench(
    craft: AircraftState,
    field: FlowField,
    centerFlow: FlowSample,
    dt: number,
    simTime: number,
    airTrimPitch = craft.controls.trimPitch ?? 0,
    isTrial = false
  ): WrenchResult {
    const rho = centerFlow.density;
    const rhoNorm = clamp(rho / 1.225, 0, 2);
    const aeroGate = smoothstep(0.005, 0.04, rho);
    const vRelWorld = vSub(craft.vel, centerFlow.velocity);
    const vRelBody = qInvRotateVec(craft.quat, vRelWorld);
    const airspeed = vLen(vRelBody);
    const uFwd = -vRelBody.z;
    const alpha = airspeed > 1.5 ? Math.atan2(-vRelBody.y, Math.max(0.5, uFwd)) : 0;
    const beta = airspeed > 1.5 ? Math.asin(clamp(vRelBody.x / airspeed, -1, 1)) : 0;
    const alphaDot = dt > 1e-5 ? (alpha - craft._prevAlpha) / dt : 0;
    if (!isTrial) craft._prevAlpha = alpha;

    // Trim wheel biases the radial rim blowing & aerodynamic elevon balance; optional SAS/TRIM-HOLD augmentation
    const qBodyPre = 0.5 * rho * airspeed * airspeed;
    const lawAug = computeTrialAwareLawAug(this._lawAug, craft, alpha, qBodyPre, isTrial);
    const crispMultT2 = 1 + (craft._propulsion?.controlCrispness ?? 0);
    const pitchCmd = clamp(
      craft.controls.pitch * crispMultT2 + lawAug.pitch + airTrimPitch * TRIM_PITCH_BIAS,
      -1.32,
      1.32
    );
    const rollCmd = clamp(craft.controls.roll * crispMultT2 + lawAug.roll, -1.32, 1.32);
    const slideCmd = craft.controls.yaw; // Q/E = holonomic lateral Coandă vectoring!
    const throttle = Math.max(0, craft.controls.throttle);
    const overblow = craft.controls.signature; // Space = Coandă Rim Overblow Burst!
    const bleedThrustScale = craft.controls.antiIceEnabled ? 1 - BLEED_ANTI_ICE_THRUST_FRACTION : 1.0;
    const blcGate = smoothstep(0.005, 0.04, rho);
    const pumpOn = Boolean(craft.upgrades.laminarBoundaryPump);
    const icingFactor = clamp(craft._icingFactor ?? craft.aero?.icingFactor ?? 0, 0, 1);
    const iceThreshScale = 1 + 0.18 * icingFactor;
    const pumpThreshScale = 1 - (pumpOn ? 0.12 * blcGate : 0);
    const detachThresh = 0.72 * pumpThreshScale * iceThreshScale; // ~12% lower w/ suction pump; icing tightens attachment margin
    const reattachThresh = 0.96 * pumpThreshScale * iceThreshScale; // Easier reattachment w/ pump; harder w/ icing
    const reattachSpan = Math.max(0.1, reattachThresh - 0.45);

    // True Wieselsberger Ground Effect smoothly tapered to 1.0 across [1.15b, 1.55b] & smooth Avrocar air-cushion boost (< 16m AGL)
    const agl = centerFlow.terrainAgl ?? 999;
    const groundEffectPhi = computeGroundEffectPhi(agl, craft.wingspan, Boolean(craft.flight?.chorus));
    const groundLiftBoost = 1 + (1 - groundEffectPhi) * 0.18;
    // C1-smooth ground-cushion ramp (no hard jump at agl === 16m!)
    const hoverCushionBoost = 1 + 0.22 * Math.pow(clamp(1 - agl / 16, 0, 1), 1.5);

    let forceBody = vec3(0, 0, 0);
    let torqueBody = vec3(0, 0, 0);

    // 1. Evaluate N = 8 radial Coandă rim jet sectors
    // Strictly ZERO jet force when throttle === 0, overblow === 0, and boost === 0 (no phantom hover crutch!)
    const prop = craft._propulsion;
    const boostExtra = prop
      ? Math.max(0, prop.boostThrustFraction + prop.whipBonusThrustFraction)
      : 0;
    const jetPower = clamp(throttle + overblow * 0.48, 0, 1.48);
    const rhoRotorScale = 0.55 + 0.45 * (rho / 1.225);
    const baseSectorJet =
      (jetPower * this.maxJetThrust * rhoRotorScale * bleedThrustScale) / this.numSectors;
    if (boostExtra > 0) {
      forceBody.z -= boostExtra * this.maxJetThrust * 0.62 * rhoRotorScale * bleedThrustScale;
    }
    // Hover-to-forward-flight Coandă transition: vertical annular cushion smoothly sweeps into circulation + thrust
    const hoverTransition = 1 / (1 + (airspeed / 58) ** 2);
    const verticalCushionScale = 0.38 + 0.62 * hoverTransition;
    let avgAttach = 0;
    let coandaLiftTotal = 0;
    const sectors = isTrial ? this._trialCoandaBuf : this._coandaBuf;

    for (let k = 0; k < this.numSectors; k++) {
      // Sector angle: k=0 is nose (-Z), rotating clockwise around +Y
      const theta = (k / this.numSectors) * Math.PI * 2;
      const sx = Math.sin(theta);
      const sz = -Math.cos(theta);
      const rSector = vec3(sx * this.discRadius, 0, sz * this.discRadius);

      // Differential sector blowing driven by twin gimbal levers
      // Pitch up (+pitchCmd): boost nose (-Z) lift, reduce aft (+Z) lift
      // Roll right (+rollCmd): boost left (-X) lift, reduce right (+X) lift
      const diffMod = 1 + pitchCmd * (-sz) * 0.34 + rollCmd * (-sx) * 0.36;
      const sectorJet = Math.max(0, baseSectorJet * diffMod);

      // Local freestream & normal AoA inflow opposing this sector's rim boundary layer
      const vLocal = vAdd(vRelBody, vCross(craft.omega, rSector));
      const windwardSpeed = Math.max(0, vLocal.x * sx + vLocal.z * sz);
      const aoaLoad = Math.abs(vLocal.y) * 2.35 + centerFlow.turbulence * 22;
      // Blowing momentum coefficient proxy: tangential jet momentum vs windward + high-AoA boundary-layer load
      const jetVelocityProxy = 28 + throttle * 60 + overblow * 52;
      const blowingRatio = jetVelocityProxy / Math.max(12, windwardSpeed * 0.48 + aoaLoad);

      // Authentic Coandă detachment / reattachment hysteresis!
      // Clean: detaches < 0.72, reattaches > 0.96; w/ laminarBoundaryPump: ~12% more margin!
      const prevAtt = craft._coandaAttachment[k] ?? 1;
      let targetAtt = prevAtt;
      if (overblow > 0.45) {
        targetAtt = 1.0; // Overblow burst forces boundary-layer reattachment!
      } else if (prevAtt > 0.5) {
        targetAtt = blowingRatio < detachThresh ? clamp((blowingRatio - (detachThresh - 0.3)) / 0.3, 0.15, 1) : 1.0;
      } else {
        targetAtt = blowingRatio > reattachThresh ? 1.0 : clamp((blowingRatio - 0.45) / reattachSpan, 0.12, 0.75);
      }
      targetAtt *= aeroGate;
      const nextAtt = clamp(
        prevAtt + (targetAtt - prevAtt) * (1 - Math.exp(-dt / 0.11)),
        0.12 * aeroGate,
        1.0
      );
      if (!isTrial) craft._coandaAttachment[k] = nextAtt;
      sectors[k] = nextAtt;
      avgAttach += nextAtt;

      if (sectorJet > 0) {
        // Coandă turning efficiency: attached jet curves downward over convex rim generating +Y lift
        const liftY =
          sectorJet * (0.48 + 0.52 * nextAtt) * verticalCushionScale * hoverCushionBoost * aeroGate;
        // Forward propulsion vectoring from aft sectors + snappy holonomic lateral slide from side sectors!
        const forwardPush = sectorJet * 0.74 * (0.55 + 0.45 * throttle);
        const lateralPush = slideCmd * sectorJet * 1.65 * (0.4 + 0.6 * nextAtt);

        const fSec = vec3(lateralPush / 2.0, liftY, -forwardPush / 2.2);
        forceBody = vAdd(forceBody, fSec);
        coandaLiftTotal += liftY;

        // Vertical rim lift creates pitch/roll torque (bounded passive imbalance so gimbal & trim retain full authority)
        const torqueLiftY = sectorJet * (0.48 + 0.52 * (0.62 + 0.38 * nextAtt)) * aeroGate;
        torqueBody = vAdd(torqueBody, vCross(rSector, vec3(0, torqueLiftY, 0)));
      }
    }
    // Capture the eight jets and boost before adding passive slide damping and disc lift.
    const poweredWorld = qRotateVec(craft.quat, forceBody);
    avgAttach /= this.numSectors;

    // Holonomic slide arrest: when Q/E is released, radial Coandă curtain / body drag damps residual lateral drift smoothly (0 N in vacuum)
    forceBody.x -= vRelBody.x * 75 * rhoNorm * (1 - Math.abs(slideCmd));

    // 2. High-Speed Low-Aspect-Ratio Lifting Body with Polhamus Vortex Lift:
    //    C_L = Kp * sin(alpha) * cos^2(alpha) + Kv * sin^2(alpha) * cos(alpha)
    //    Unpowered (jetPower = 0), flies purely on real low-AR circular-disc aerodynamics (L/D ~ 4.4-5.2)!
    const qBody = 0.5 * rho * airspeed * airspeed;
    const discArea = craft.wingArea; // 22.5 m^2 lenticular planform
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    const Kp = 1.85; // Potential flow lift constant for circular planform
    const Kv = 2.95; // Polhamus leading-edge vortex lift constant!
    const jetCircBonus = 0.05 * clamp(jetPower, 0, 1) * avgAttach;
    const iceLiftScale = 1 - 0.16 * icingFactor;
    const polhamusClBase =
      (Kp * sinA * cosA * cosA + Kv * sinA * Math.abs(sinA) * cosA + 0.02 + jetCircBonus) *
      iceLiftScale;
    const polhamusCl = polhamusClBase * groundLiftBoost;
    const cd0Coanda = 0.036 * (1 - (pumpOn ? 0.1 * blcGate : 0));
    const polhamusCd =
      cd0Coanda + 0.17 * (polhamusClBase * polhamusClBase) * groundEffectPhi + 0.85 * sinA * sinA;

    const speedOfSound = computeSpeedOfSound(craft.aero?.tempC ?? 15);
    const machNumber = (airspeed / speedOfSound) * smoothstep(0.005, 0.04, rho);
    const hyperGate = soloHypersonicGate(craft, machNumber);
    const prandtlGlauertFactor = computePrandtlGlauertFactor(machNumber);
    // Transonic compressibility wave-drag rise past Mach 0.55 prevents unphysical runaway speed
    const waveDrag = applySoloHypersonicWaveDragCap(
      airspeed > 2.0 && machNumber > 0.55 ? 0.45 * (machNumber - 0.55) ** 2 : 0,
      hyperGate
    );
    const effectiveCd = polhamusCd + waveDrag;
    const effectiveCl = polhamusCl * (1 + (prandtlGlauertFactor - 1) * 0.45);
    const qAero = applySoloHypersonicQCap(qBody, hyperGate, craft);

    let aeroLift = 0;
    let aeroDrag = 0;
    if (airspeed > 2.0) {
      aeroLift = qAero * discArea * effectiveCl;
      aeroDrag = qAero * discArea * effectiveCd;

      const v2d = Math.hypot(uFwd, vRelBody.y) || 1;
      // Exact unit vector orthogonal to vRel2d = (0, vRelBody.y, -uFwd): dot = 0 identically!
      const lHat = vec3(0, uFwd / v2d, vRelBody.y / v2d);
      const dHat = vScale(vRelBody, -1 / airspeed);
      forceBody = vAdd(forceBody, vAdd(vScale(lHat, aeroLift), vScale(dHat, aeroDrag)));

      // Reflex lenticular rim self-trims near 1-G cruise while aerodynamic center behind CG gives restoring pitch stability
      torqueBody.x += qAero * discArea * 0.0042 - aeroLift * 0.095 * cosA;
      // Positive weathervane yaw stability from dorsal disco keel fin (fades during active Q/E holonomic slide)
      torqueBody.y -= qAero * 2.2 * beta * (1 - Math.abs(slideCmd) * 0.72);
    }

    // Physical aerodynamic rim elevons & dorsal louver vanes (real dynamic-pressure control even during 0% glide!)
    const qCtrl = clamp(qBody, 0, 9500);
    torqueBody.x += pitchCmd * qCtrl * 1.15;
    torqueBody.z -= rollCmd * qCtrl * 1.25;
    torqueBody.y -= slideCmd * (620 * clamp(jetPower, 0, 1.2) + qCtrl * 0.28);

    // Natural aerodynamic + active Coandă rate damping
    torqueBody.x -= craft.omega.x * (2100 * aeroGate + qAero * 0.25);
    torqueBody.y -= craft.omega.y * (1900 * aeroGate + qAero * 0.2);
    torqueBody.z -= craft.omega.z * (2100 * aeroGate + qAero * 0.25);

    // 3. Central Turborotor Gyroscopic Precession: tau_gyro = -omega x L_rotor
    // Pitching the saucer couples into roll — cancelled when Counter-Rotating Rotor upgrade is installed!
    if (!craft.upgrades.counterRotatingRotor) {
      const Lrotor = vec3(0, this.rotorAngMomentum * (0.45 + 0.55 * throttle), 0);
      const tauGyro = vScale(vCross(craft.omega, Lrotor), -1);
      torqueBody = vAdd(torqueBody, tauGyro);
    }

    // Wake vortex asymmetric roll sampling across left & right rim edges
    // Add centerFlow delta so both rim edges preserve full terrain ridge lift, Venturi & thermal updrafts!
    let rimWakeAsym = 0;
    if (field.segments.length > 0) {
      const centerWakeY = field.sample(craft.pos, simTime, craft.id).velocity.y;
      const baseDeltaY = centerFlow.velocity.y - centerWakeY;
      const leftRimWorld = vAdd(craft.pos, qRotateVec(craft.quat, vec3(-this.discRadius, 0, 0)));
      const rightRimWorld = vAdd(craft.pos, qRotateVec(craft.quat, vec3(this.discRadius, 0, 0)));
      const wL = field.sample(leftRimWorld, simTime, craft.id).velocity.y + baseDeltaY;
      const wR = field.sample(rightRimWorld, simTime, craft.id).velocity.y + baseDeltaY;
      rimWakeAsym = wR - wL;
      torqueBody.z += rimWakeAsym * 420 * rhoNorm;
    }

    // Derive port/starboard Coandă attachment from starboard (+X: sectors 1,2,3) vs port (-X: sectors 5,6,7)
    // (sector 0 is pure nose -Z and sector 4 is pure tail +Z)
    const rightWingSepX = clamp((sectors[1] + sectors[2] + sectors[3]) / 3, 0, 1);
    const leftWingSepX = clamp((sectors[5] + sectors[6] + sectors[7]) / 3, 0, 1);

    // Update separation state tracking from Coandă attachment
    if (!isTrial) craft._gkSeparationX = avgAttach;
    const buffet = clamp((1 - avgAttach) * 1.1 + centerFlow.turbulence * 0.45, 0, 1);
    if (buffet > 0.08 && qBody > 5) {
      const scale = buffet * clamp(qBody / 1800, 0, 1.5);
      torqueBody.x += Math.sin(simTime * 48) * 320 * scale;
      torqueBody.z += Math.cos(simTime * 53) * 360 * scale;
    }

    const totalLift = aeroLift + coandaLiftTotal;
    const elasticState = isTrial
      ? cloneAeroelasticWingState(craft._aeroelastic)
      : (craft._aeroelastic ?? (craft._aeroelastic = createAeroelasticWingState()));
    const halfRimMoment = totalLift * 0.5 * (this.discRadius * 0.62);
    const elastic = stepAeroelasticWings(
      elasticState,
      craft.tier,
      halfRimMoment - rimWakeAsym * 320,
      halfRimMoment + rimWakeAsym * 320,
      leftWingSepX,
      rightWingSepX,
      qBody,
      centerFlow.turbulence,
      dt,
      simTime
    );
    const stallMargin = clamp(
      avgAttach * (1 - clamp(Math.abs(alpha) / 0.65, 0, 0.5)) * (1 - 0.12 * icingFactor),
      0,
      1
    );

    return {
      forceWorld: qRotateVec(craft.quat, forceBody),
      poweredWorld,
      torqueBody,
      liftTotal: totalLift,
      dragTotal: aeroDrag,
      effectiveCl,
      effectiveCd,
      alpha,
      beta,
      alphaDot,
      separationX: avgAttach,
      stallMargin,
      buffet,
      coandaSectors: sectors,
      sculptRingTriggered: false,
      machNumber,
      speedOfSound,
      prandtlGlauertFactor,
      tailDownwashRad: 0,
      leftWingSepX,
      rightWingSepX,
      wingBendLeftRad: elastic.bendLeftRad,
      wingBendRightRad: elastic.bendRightRad,
      wingFlutterLeftRad: elastic.flutterLeftRad,
      wingFlutterRightRad: elastic.flutterRightRad,
    };
  }
}

/**
 * TIER 3 — Vortex-9 "Stardust"
 * Active Plasma-Sheath Boundary-Layer Separation & Circulation Control:
 * - Directly controls separation point x via Lorentz skin body force
 * - Cancels up to 70% of induced drag in laminar flow
 * - Space triggers Vortex Sculptor: sheds high-circulation neon vortex rings as aerial terrain & traps!
 */
export class PlasmaSheathAero implements AeroModel {
  private readonly maxThrust = CRAFT_SPECS.stardust.maxThrust; // N
  private sculptCooldown = 0;
  private readonly _lawAug = createFlightLawAugmentation();
  private readonly _coandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];
  private readonly _trialCoandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];

  public computeWrench(
    craft: AircraftState,
    field: FlowField,
    centerFlow: FlowSample,
    dt: number,
    simTime: number,
    airTrimPitch = craft.controls.trimPitch ?? 0,
    isTrial = false
  ): WrenchResult {
    const rho = centerFlow.density;
    const rhoNorm = clamp(rho / 1.225, 0, 2);
    const aeroGate = smoothstep(0.005, 0.04, rho);
    const vRelWorld = vSub(craft.vel, centerFlow.velocity);
    const vRelBody = qInvRotateVec(craft.quat, vRelWorld);
    const airspeed = vLen(vRelBody);
    const uFwd = -vRelBody.z;
    const alpha = airspeed > 1.5 ? Math.atan2(-vRelBody.y, Math.max(0.5, uFwd)) : 0;
    const beta = airspeed > 1.5 ? Math.asin(clamp(vRelBody.x / airspeed, -1, 1)) : 0;
    const alphaDot = dt > 1e-5 ? (alpha - craft._prevAlpha) / dt : 0;
    if (!isTrial) craft._prevAlpha = alpha;

    // Active Plasma-Sheath Separation Control: pushes separation point x toward 1.0 even at high AoA!
    const blcGate = smoothstep(0.005, 0.04, rho);
    const icingFactor = clamp(craft._icingFactor ?? craft.aero?.icingFactor ?? 0, 0, 1);
    const pumpOn = Boolean(craft.upgrades.laminarBoundaryPump);
    const stallAngle = 0.44 - 0.061 * icingFactor + (pumpOn ? 0.0314 * blcGate : 0);
    const iceLiftScale = 1 - 0.16 * icingFactor;
    const rawGk = stepGomanKhrabrov(craft._gkSeparationX, alpha, alphaDot, dt, stallAngle, 0.1, 0.16);
    const sheathAuth = 0.72 + 0.28 * craft.controls.signature;
    const sepX = clamp(rawGk + (1 - rawGk) * sheathAuth * 0.78, 0.25, 1.0);
    if (!isTrial) craft._gkSeparationX = sepX;

    const qBody = 0.5 * rho * airspeed * airspeed;
    // True Wieselsberger Ground Effect smoothly tapered to 1.0 across [1.15b, 1.55b]
    const agl = centerFlow.terrainAgl ?? 999;
    const groundEffectPhi = computeGroundEffectPhi(agl, craft.wingspan, Boolean(craft.flight?.chorus));

    // Ultra-clean blended MHD wing with Lorentz induced-drag suppression (70% reduction -> L/D ~ 16-22+ in glide!)
    // Plus real temperature-dependent Mach number, Prandtl-Glauert lift scaling & transonic wave-drag rise
    const speedOfSound = computeSpeedOfSound(craft.aero?.tempC ?? 15);
    const machNumber = (airspeed / speedOfSound) * blcGate;
    const hyperGate = soloHypersonicGate(craft, machNumber);
    const prandtlGlauertFactor = computePrandtlGlauertFactor(machNumber);
    const waveDrag = applySoloHypersonicWaveDragCap(
      machNumber > 0.52 ? 0.55 * (machNumber - 0.52) ** 2 : 0,
      hyperGate
    );
    const cd0Mhd = 0.018 * (1 - (pumpOn ? 0.1 * blcGate : 0));
    const polar = evaluateAirfoilPolar(
      alpha,
      sepX,
      0.14,
      5.2 * (1 + (prandtlGlauertFactor - 1) * 0.55),
      cd0Mhd,
      8.2,
      0.94,
      groundEffectPhi
    );
    const inducedSuppression = 0.3; // Plasma sheath cancels 70% of vortex induced drag!
    const cd = cd0Mhd + Math.max(0, polar.cd - cd0Mhd) * inducedSuppression + waveDrag;
    const cl = clamp(polar.cl * (1 + craft.controls.signature * 0.18) * iceLiftScale, -2.2, 2.4);

    const qAero = applySoloHypersonicQCap(qBody, hyperGate, craft);
    const liftMag = qAero * craft.wingArea * cl;
    const dragMag = qAero * craft.wingArea * cd;

    let forceBody = vec3(0, 0, 0);
    if (airspeed > 1.0) {
      const v2d = Math.hypot(uFwd, vRelBody.y) || 1;
      // Exact unit lift vector strictly orthogonal to vRel2d = (0, vRelBody.y, -uFwd)!
      const lHat = vec3(0, uFwd / v2d, vRelBody.y / v2d);
      const dHat = vScale(vRelBody, -1 / airspeed);
      forceBody = vAdd(vScale(lHat, liftMag), vScale(dHat, dragMag));
    }

    // MHD vector thrust (literally 0 N when throttle === 0 and boost === 0! Bleed-air anti-ice diverts 8% thrust)
    const bleedThrustScale = craft.controls.antiIceEnabled ? 1 - BLEED_ANTI_ICE_THRUST_FRACTION : 1.0;
    const prop = craft._propulsion;
    const boostExtra = prop
      ? Math.max(0, prop.boostThrustFraction + prop.whipBonusThrustFraction)
      : 0;
    const rhoThrustScale = 0.45 + 0.55 * (rho / 1.225);
    const activeThrustFrac = Math.max(0, craft.controls.throttle) + boostExtra;
    const thrust = activeThrustFrac * this.maxThrust * rhoThrustScale * bleedThrustScale;
    const poweredBody = vec3(
      craft.controls.yaw *
        (2800 * activeThrustFrac * rhoThrustScale * bleedThrustScale +
          clamp(qBody, 0, 9000) * 0.35 * aeroGate),
      0,
      -thrust
    );
    forceBody.x -= vRelBody.x * 55 * rhoNorm * (1 - Math.abs(craft.controls.yaw));

    // Sculpted Vortex Ring Shedding (Space)
    let sculptRingTriggered = false;
    if (!isTrial) {
      this.sculptCooldown = Math.max(0, this.sculptCooldown - dt);
      if (rho > 0.005 && craft.controls.signature > 0.72 && this.sculptCooldown <= 0) {
        sculptRingTriggered = true;
        this.sculptCooldown = craft.upgrades.vortexSculptor ? 1.35 : 2.1;
        // Clean reaction impulse forward when shedding a sculpted plasma ring!
        poweredBody.z -= 6500 * smoothstep(0.005, 0.04, rho);
      }
    }
    forceBody = vAdd(forceBody, poweredBody);

    // Differential wake sampling across port/starboard delta wingtips for asymmetric flex & separation
    let wingWakeAsym = 0;
    if (field.segments.length > 0) {
      const centerWakeY = field.sample(craft.pos, simTime, craft.id).velocity.y;
      const baseDeltaY = centerFlow.velocity.y - centerWakeY;
      const halfSpan = craft.wingspan * 0.42;
      const leftTipW = field.sample(vAdd(craft.pos, qRotateVec(craft.quat, vec3(-halfSpan, 0, 0.2))), simTime, craft.id).velocity.y + baseDeltaY;
      const rightTipW = field.sample(vAdd(craft.pos, qRotateVec(craft.quat, vec3(halfSpan, 0, 0.2))), simTime, craft.id).velocity.y + baseDeltaY;
      wingWakeAsym = rightTipW - leftTipW;
    }

    // Razor-sharp control authority with high-G AoA pitch damping & optional SAS/TRIM-HOLD augmentation
    const lawAug = computeTrialAwareLawAug(this._lawAug, craft, alpha, qBody, isTrial);
    const qCapped = clamp(qBody, 0, 12000);
    const authority = (1 + clamp(qCapped / 5000, 0.35, 1.5)) * aeroGate;
    const highAoADamp = 1 + clamp((Math.abs(alpha) - 0.22) * 1.8, 0, 0.55);
    const crispMultT3 = 1 + (craft._propulsion?.controlCrispness ?? 0);
    const pitchCmdT3 = clamp(
      craft.controls.pitch * crispMultT3 + lawAug.pitch + airTrimPitch * TRIM_PITCH_BIAS,
      -1.32,
      1.32
    );
    const rollCmdT3 = clamp(craft.controls.roll * crispMultT3 + lawAug.roll, -1.32, 1.32);
    const yawCmdT3 = clamp(craft.controls.yaw + lawAug.yaw, -1.3, 1.3);
    const torqueBody = vec3(
      pitchCmdT3 * 8200 * authority -
        craft.omega.x * (3600 * aeroGate + qCapped * 0.32) * highAoADamp - alpha * qCapped * 0.85,
      -yawCmdT3 * 6400 * authority - craft.omega.y * (3100 * aeroGate + qCapped * 0.28) - beta * qCapped * 1.2,
      -rollCmdT3 * 10500 * authority -
        craft.omega.z * (3900 * aeroGate + qCapped * 0.34) +
        wingWakeAsym * 310 * rhoNorm
    );

    // Positive beta (right sideslip) & positive wingWakeAsym (rightTipW > leftTipW) both raise starboard AoA,
    // so starboard separation decreases while port stays more attached, and starboard bending increases!
    const asymShift = clamp((beta * 0.25 + wingWakeAsym * 0.015) * (1 - sepX + 0.15), -0.25, 0.25);
    const leftWingSepX = clamp(sepX + asymShift, 0.2, 1.0);
    const rightWingSepX = clamp(sepX - asymShift, 0.2, 1.0);
    const elasticState = isTrial
      ? cloneAeroelasticWingState(craft._aeroelastic)
      : (craft._aeroelastic ?? (craft._aeroelastic = createAeroelasticWingState()));
    const halfSpanArm = craft.wingspan * 0.24;
    const rollLoadShift =
      (craft.controls.roll * 0.18 - wingWakeAsym * 0.02) * Math.abs(liftMag) * halfSpanArm;
    const elastic = stepAeroelasticWings(
      elasticState,
      craft.tier,
      liftMag * 0.5 * halfSpanArm + rollLoadShift,
      liftMag * 0.5 * halfSpanArm - rollLoadShift,
      leftWingSepX,
      rightWingSepX,
      qBody,
      centerFlow.turbulence,
      dt,
      simTime
    );

    const buffet = clamp((1 - Math.min(leftWingSepX, rightWingSepX)) * 0.65 + centerFlow.turbulence * 0.35, 0, 1);
    const stallMargin = clamp(
      sepX * (1 - clamp(Math.abs(alpha) / 0.62, 0, 0.45)) * (1 - 0.12 * icingFactor),
      0,
      1
    );

    const coandaOut = isTrial ? this._trialCoandaBuf : this._coandaBuf;
    coandaOut[0] = sepX;
    coandaOut[1] = sepX;
    coandaOut[2] = sepX;
    coandaOut[3] = sepX;
    coandaOut[4] = sepX;
    coandaOut[5] = sepX;
    coandaOut[6] = sepX;
    coandaOut[7] = sepX;

    return {
      forceWorld: qRotateVec(craft.quat, forceBody),
      poweredWorld: qRotateVec(craft.quat, poweredBody),
      torqueBody,
      liftTotal: liftMag,
      dragTotal: dragMag,
      effectiveCl: cl,
      effectiveCd: cd,
      alpha,
      beta,
      alphaDot,
      separationX: sepX,
      stallMargin,
      buffet,
      coandaSectors: coandaOut,
      sculptRingTriggered,
      machNumber,
      speedOfSound,
      prandtlGlauertFactor,
      tailDownwashRad: 0,
      leftWingSepX,
      rightWingSepX,
      wingBendLeftRad: elastic.bendLeftRad,
      wingBendRightRad: elastic.bendRightRad,
      wingFlutterLeftRad: elastic.flutterLeftRad,
      wingFlutterRightRad: elastic.flutterRightRad,
    };
  }
}

/**
 * TIER 4 — "Chronos-X" (chronos_dart)
 * Forward-swept titanium-emerald waverider & high-speed hydrofoil skimmer:
 * - Active Shock-Wave Compression (Space) trims induced drag (-25%) & energizes lift/separation
 * - Delayed transonic wave-drag onset (M_crit = 0.68, k = 0.36)
 * - Exact orthogonal lift/drag frame, spanwise wake sampling & convectively lagged tail downwash
 * - Supports active laminarBoundaryPump (+1.8 deg AoA margin, -10% cd0Base)
 */
export class WaveriderAero implements AeroModel {
  private readonly maxThrust = CRAFT_SPECS.chronos_dart.maxThrust;
  private readonly _lawAug = createFlightLawAugmentation();
  private readonly _coandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];
  private readonly _trialCoandaBuf: number[] = [1, 1, 1, 1, 1, 1, 1, 1];

  public computeWrench(
    craft: AircraftState,
    field: FlowField,
    centerFlow: FlowSample,
    dt: number,
    simTime: number,
    airTrimPitch = craft.controls.trimPitch ?? 0,
    isTrial = false
  ): WrenchResult {
    const rho = centerFlow.density;
    const rhoNorm = clamp(rho / 1.225, 0, 2);
    const aeroGate = smoothstep(0.005, 0.04, rho);
    const vRelWorld = vSub(craft.vel, centerFlow.velocity);
    const vRelBody = qInvRotateVec(craft.quat, vRelWorld);
    const airspeed = vLen(vRelBody);
    const uFwd = -vRelBody.z;
    const alpha = airspeed > 1.5 ? Math.atan2(-vRelBody.y, Math.max(0.5, uFwd)) : 0;
    const beta = airspeed > 1.5 ? Math.asin(clamp(vRelBody.x / airspeed, -1, 1)) : 0;
    const alphaDot = dt > 1e-5 ? (alpha - craft._prevAlpha) / dt : 0;
    if (!isTrial) craft._prevAlpha = alpha;

    // Icing & active boundary-layer suction pump (+1.8 deg stall delay, -10% cd0Base)
    const blcGate = smoothstep(0.005, 0.04, rho);
    const icingFactor = clamp(craft._icingFactor ?? craft.aero?.icingFactor ?? 0, 0, 1);
    const pumpOn = Boolean(craft.upgrades.laminarBoundaryPump);
    const stallAngle = 0.41 - 0.061 * icingFactor + (pumpOn ? 0.0314 * blcGate : 0);
    const iceLiftScale = 1 - 0.16 * icingFactor;
    const sig = clamp(craft.controls.signature, 0, 1); // Space = Shock-Wave Compression cushion

    const rawGk = stepGomanKhrabrov(craft._gkSeparationX, alpha, alphaDot, dt, stallAngle, 0.095, 0.15);
    const sepX = clamp(rawGk + (1 - rawGk) * (0.28 + 0.52 * sig), 0.15, 1.0);
    if (!isTrial) craft._gkSeparationX = sepX;

    const qBody = 0.5 * rho * airspeed * airspeed;
    // True Wieselsberger Ground Effect smoothly tapered to 1.0 across [1.15b, 1.55b]
    const agl = centerFlow.terrainAgl ?? 999;
    const groundEffectPhi = computeGroundEffectPhi(agl, craft.wingspan);

    // Compressibility & separated drag components:
    // - cd0Base reduced 10% by laminarBoundaryPump (NOT scaled by shock compression!)
    // - induced drag trimmed -25% by Space Shock-Wave Compression cushion
    // - transonic waveDrag onset Mach 0.68, coeff 0.36 * (M - 0.68)^2 (NOT scaled by shock compression!)
    const speedOfSound = computeSpeedOfSound(craft.aero?.tempC ?? 15);
    const machNumber = (airspeed / speedOfSound) * blcGate;
    const hyperGate = soloHypersonicGate(craft, machNumber);
    const prandtlGlauertFactor = computePrandtlGlauertFactor(machNumber);
    const waveDrag = applySoloHypersonicWaveDragCap(
      machNumber > 0.68 ? 0.36 * (machNumber - 0.68) ** 2 : 0,
      hyperGate
    );
    const cd0Base = 0.0155 * (1 - (pumpOn ? 0.1 * blcGate : 0));
    const aspectRatio = 6.4;
    const tailArmM = 4.2;

    const polar = evaluateAirfoilPolar(
      alpha,
      sepX,
      0.15,
      5.45 * (1 + (prandtlGlauertFactor - 1) * 0.65),
      cd0Base,
      aspectRatio,
      0.92,
      groundEffectPhi
    );
    const sinA = Math.sin(alpha);
    const cdSep = 1.95 * sinA * sinA * (1 - clamp(sepX, 0, 1));
    const cdInduced = Math.max(0, polar.cd - cd0Base - cdSep);
    const inducedTrim = 1 - 0.25 * sig;
    const effectiveCd = cd0Base + cdInduced * inducedTrim + cdSep + waveDrag;

    const machTransition = smoothstep(0.35, 0.82, machNumber);
    const transonicTrim = smoothstep(0.62, 0.88, machNumber);
    const shockLiftBoost = 1 + 0.16 * sig * (1 + 0.25 * machTransition) + 0.065 * machTransition;
    const cl = clamp(polar.cl * shockLiftBoost * iceLiftScale, -2.3, 2.5);

    // Airborne low-water hydrofoil cushion & spray-drag stabilization (agl <= 8 m over water).
    // FlowSample has no overWater field, so read craft.aero.overWater updated from terrain sampling.
    const overWater = Boolean(craft.aero?.overWater);
    let hydroCl = 0;
    let hydroCd = 0;
    let hydroCushion = 0;
    if (overWater && agl <= 8.0 && airspeed > 6.0 && aeroGate > 0) {
      const proximity = 1 - smoothstep(0.5, 8.0, Math.max(0, agl));
      const cushion = proximity * (0.28 + 0.72 * sig) * aeroGate;
      if (cushion > 0) {
        const speedFactor = clamp(airspeed / 65, 0, 1.4);
        hydroCushion = cushion;
        hydroCl = 0.14 * cushion * (0.5 + 0.5 * speedFactor);
        hydroCd = 0.012 * proximity * (1 - 0.45 * sig) * aeroGate;
      }
    }
    const totalCl = cl + hydroCl;
    const totalCd = effectiveCd + hydroCd;
    const qAero = applySoloHypersonicQCap(qBody, hyperGate, craft);
    const liftMag = qAero * craft.wingArea * totalCl;
    const dragMag = qAero * craft.wingArea * totalCd;

    // Convectively lagged tail downwash: (prev, polar.cl, aspectRatio=6.4, tailArmM=4.2, airspeed, dt)
    const prevTailDownwash = craft._tailDownwashRad ?? 0;
    const nextTailDownwash = stepTailDownwashLag(
      prevTailDownwash,
      polar.cl,
      aspectRatio,
      tailArmM,
      airspeed,
      dt
    );
    if (!isTrial) craft._tailDownwashRad = nextTailDownwash;

    // Exact orthogonal lift/drag frame (forward is -Z, up +Y, right +X)
    let forceBody = vec3(0, 0, 0);
    if (airspeed > 1.0) {
      const v2d = Math.hypot(uFwd, vRelBody.y) || 1;
      const lHat = vec3(0, uFwd / v2d, vRelBody.y / v2d);
      const dHat = vScale(vRelBody, -1 / airspeed);
      forceBody = vAdd(vScale(lHat, liftMag), vScale(dHat, dragMag));
    }

    // Axial propulsion with density lapse, boost/whip fractions & anti-ice bleed penalty
    // Strictly zero when throttle === 0, boost === 0, and airspeed === 0!
    const bleedThrustScale = craft.controls.antiIceEnabled ? 1 - BLEED_ANTI_ICE_THRUST_FRACTION : 1.0;
    const prop = craft._propulsion;
    const boostExtra = prop
      ? Math.max(0, prop.boostThrustFraction + prop.whipBonusThrustFraction)
      : 0;
    const rhoThrustScale = 0.45 + 0.55 * (rho / 1.225);
    const activeThrustFrac = Math.max(0, craft.controls.throttle) + boostExtra;
    const thrust = activeThrustFrac * this.maxThrust * rhoThrustScale * bleedThrustScale;
    const poweredBody = vec3(
      craft.controls.yaw * 2200 * activeThrustFrac * rhoThrustScale * bleedThrustScale,
      0,
      -thrust
    );
    forceBody.x += craft.controls.yaw * clamp(qBody, 0, 10000) * 0.28;
    forceBody.x -= vRelBody.x * 62 * rhoNorm * (1 - Math.abs(craft.controls.yaw));
    forceBody = vAdd(forceBody, poweredBody);

    // Spanwise FlowField wake sampling across port/starboard wingtips
    let wingWakeAsym = 0;
    if (field.segments.length > 0) {
      const centerWakeY = field.sample(craft.pos, simTime, craft.id).velocity.y;
      const baseDeltaY = centerFlow.velocity.y - centerWakeY;
      const halfSpan = craft.wingspan * 0.44;
      const leftTipW =
        field.sample(
          vAdd(craft.pos, qRotateVec(craft.quat, vec3(-halfSpan, 0, 0.35))),
          simTime,
          craft.id
        ).velocity.y + baseDeltaY;
      const rightTipW =
        field.sample(
          vAdd(craft.pos, qRotateVec(craft.quat, vec3(halfSpan, 0, 0.35))),
          simTime,
          craft.id
        ).velocity.y + baseDeltaY;
      wingWakeAsym = rightTipW - leftTipW;
    }

    // Crisp control authority with propulsion crispness, SAS/TRIM-HOLD law, transonic damping & lagged tail downwash pitch trim
    const lawAug = computeTrialAwareLawAug(this._lawAug, craft, alpha, qBody, isTrial);
    const qCapped = clamp(qBody, 0, 14000);
    const authority = (1 + clamp(qCapped / 5400, 0.38, 1.55)) * aeroGate;
    const highAoADamp = 1 + clamp((Math.abs(alpha) - 0.22) * 1.9, 0, 0.6);
    const transonicDamp = 1 + 0.18 * transonicTrim;
    const crispMult = 1 + (prop?.controlCrispness ?? 0);
    const pitchCmd = clamp(
      craft.controls.pitch * crispMult + lawAug.pitch + airTrimPitch * TRIM_PITCH_BIAS,
      -1.34,
      1.34
    );
    const rollCmd = clamp(craft.controls.roll * crispMult + lawAug.roll, -1.34, 1.34);
    const yawCmd = clamp(craft.controls.yaw + lawAug.yaw, -1.3, 1.3);
    const downwashPitchTrim = nextTailDownwash * qCapped * 0.42;
    const machCenterShift = -0.18 * transonicTrim * alpha * qCapped;

    const torqueBody = vec3(
      pitchCmd * 8800 * authority -
        craft.omega.x * (3900 * aeroGate + qCapped * 0.34) * highAoADamp * transonicDamp -
        alpha * qCapped * 0.92 +
        machCenterShift +
        downwashPitchTrim,
      -yawCmd * 6800 * authority - craft.omega.y * (3300 * aeroGate + qCapped * 0.3) - beta * qCapped * 1.35,
      -rollCmd * 11200 * authority -
        craft.omega.z * (4100 * aeroGate + qCapped * 0.36) * transonicDamp +
        wingWakeAsym * 360 * rhoNorm
    );
    if (hydroCushion > 0) {
      const vertical = qInvRotateVec(craft.quat, vec3(0, 1, 0));
      const speedFactor = clamp(airspeed / 65, 0, 1.4);
      torqueBody.x += hydroCushion * 900 * clamp(1 - Math.abs(alpha) / 0.35, 0, 1) * speedFactor;
      torqueBody.z -= craft.omega.z * hydroCushion * (1800 + qCapped * 0.18) + vertical.x * hydroCushion * 1100;
    }

    // Asymmetric port/starboard wing separation & aeroelastic response
    const asymShift = clamp((beta * 0.26 + wingWakeAsym * 0.016) * (1 - sepX + 0.16), -0.25, 0.25);
    const leftWingSepX = clamp(sepX + asymShift, 0.15, 1.0);
    const rightWingSepX = clamp(sepX - asymShift, 0.15, 1.0);
    const elasticState = isTrial
      ? cloneAeroelasticWingState(craft._aeroelastic)
      : (craft._aeroelastic ?? (craft._aeroelastic = createAeroelasticWingState()));
    const halfSpanArm = craft.wingspan * 0.25;
    const rollLoadShift =
      (craft.controls.roll * 0.19 - wingWakeAsym * 0.022) * Math.abs(liftMag) * halfSpanArm;
    const elastic = stepAeroelasticWings(
      elasticState,
      craft.tier,
      liftMag * 0.5 * halfSpanArm + rollLoadShift,
      liftMag * 0.5 * halfSpanArm - rollLoadShift,
      leftWingSepX,
      rightWingSepX,
      qBody,
      centerFlow.turbulence,
      dt,
      simTime
    );

    // Stall buffet torque harmonics
    const minWingSep = Math.min(leftWingSepX, rightWingSepX);
    const buffet = clamp((1 - minWingSep) * 0.8 + centerFlow.turbulence * 0.4, 0, 1);
    if (buffet > 0.05 && airspeed > 12 && qBody > 5) {
      const vibA = Math.sin(simTime * 42.3) + 0.55 * Math.sin(simTime * 68.9);
      const vibB = Math.cos(simTime * 49.1) + 0.48 * Math.sin(simTime * 79.4);
      const scale = buffet * clamp(qBody / 1800, 0, 2.2);
      torqueBody.x += vibA * 260 * scale;
      torqueBody.z += vibB * 410 * scale;
    }

    const stallRef = Math.max(0.28, stallAngle + 0.14);
    const stallMargin = clamp(
      minWingSep * (1 - clamp(Math.abs(alpha) / stallRef, 0, 0.55)) * (1 - 0.12 * icingFactor),
      0,
      1
    );

    const coandaOut = isTrial ? this._trialCoandaBuf : this._coandaBuf;
    coandaOut[0] = leftWingSepX;
    coandaOut[1] = leftWingSepX;
    coandaOut[2] = sepX;
    coandaOut[3] = sepX;
    coandaOut[4] = sepX;
    coandaOut[5] = sepX;
    coandaOut[6] = rightWingSepX;
    coandaOut[7] = rightWingSepX;

    return {
      forceWorld: qRotateVec(craft.quat, forceBody),
      poweredWorld: qRotateVec(craft.quat, poweredBody),
      torqueBody,
      liftTotal: liftMag,
      dragTotal: dragMag,
      effectiveCl: totalCl,
      effectiveCd: totalCd,
      alpha,
      beta,
      alphaDot,
      separationX: sepX,
      stallMargin,
      buffet,
      coandaSectors: coandaOut,
      sculptRingTriggered: false,
      machNumber,
      speedOfSound,
      prandtlGlauertFactor,
      tailDownwashRad: nextTailDownwash,
      leftWingSepX,
      rightWingSepX,
      wingBendLeftRad: elastic.bendLeftRad,
      wingBendRightRad: elastic.bendRightRad,
      wingFlutterLeftRad: elastic.flutterLeftRad,
      wingFlutterRightRad: elastic.flutterRightRad,
    };
  }
}

export function createAeroModel(tier: AircraftState['tier']): AeroModel {
  switch (tier) {
    case 'sol_drifter':
      return new BladeElementAero();
    case 'velvet_saucer':
      return new CoandaRadialAero();
    case 'stardust':
      return new PlasmaSheathAero();
    case 'chronos_dart':
      return new WaveriderAero();
    default:
      return assertNever(tier, 'craft tier in createAeroModel');
  }
}

/**
 * Stardust's deployed sheath catches the rising jet around its rim.
 * Two small wetted patches act as a low-aspect hydrofoil, 0.036 m² in all.
 * Relative velocity and result are body-frame. Positive rise is the jet's
 * upward speed in the world. The cross product can only turn the flow.
 * Any net work on the craft comes from the jet, less profile + induced drag.
 */
export function vortexFoil(rel: Vec3, rise: number, boost: number, signature: number): Vec3 {
  if (rise <= 0 || rel.z >= 0 || boost <= 0 || signature <= 0) return vec3();
  const flow = Math.hypot(rel.y, rel.z);
  const rim = boost * signature * Math.min(1, rise / 10);
  // Ventilation limits circulation above 54 m/s. Project the captured
  // flow onto the nose axis so near-vertical heave cannot drive the foil.
  const cl = rim * (-rel.z / flow) * Math.min(1, 54 / flow);
  const cd = .10 * rim + cl * cl / (Math.PI * 1.8 * .8);
  const qAreaOverSpeed = .5 * 1025 * flow * .036;
  return vec3(
    0,
    qAreaOverSpeed * (-cl * rel.z - cd * rel.y),
    qAreaOverSpeed * (cl * rel.y - cd * rel.z)
  );
}

/**
 * Submerged hulls displace their mass in local gravity. Narrow wetted drag areas
 * model a ventilated wake. Crossflow is much harder to push through than surge.
 * Rates are body-relative and the righting moment comes from buoyancy above CG.
 */
export function blendWaterWrench(
  craft: AircraftState, wrench: WrenchResult, current: Vec3, wet: number, gravityY: number
): void {
  const { controls, mass, quat, inertia, omega, tier } = craft;
  const sol = tier === 'sol_drifter';
  const velvet = tier === 'velvet_saucer';
  const stardust = tier === 'stardust';
  const chronos = tier === 'chronos_dart';
  const boost = craft._propulsion?.boostLevel ?? 0;
  const sheath = stardust ? boost : 0;
  const flap = sol ? controls.signature : 0;
  const jets = velvet ? controls.signature : 0;
  const hydrofoil = chronos ? controls.signature : 0;
  const rel = qInvRotateVec(quat, vSub(craft.vel, current));
  const speed = vLen(rel);
  let baseArea: number;
  let baseDrive: number;
  let pitchRate: number;
  switch (tier) {
    case 'sol_drifter':
      baseArea = 0.009;
      baseDrive = 10100;
      pitchRate = 0.83 + flap * 0.35;
      break;
    case 'velvet_saucer':
      baseArea = 0.014;
      baseDrive = 14300;
      pitchRate = 1.03 + jets * 0.42;
      break;
    case 'stardust':
      baseArea = 0.012;
      baseDrive = 13900;
      pitchRate = 1.19 + sheath * 0.4;
      break;
    case 'chronos_dart':
      baseArea = 0.0082;
      baseDrive = CRAFT_SPECS.chronos_dart.maxThrust * 1.15;
      pitchRate = 1.26 + hydrofoil * 0.45;
      break;
    default:
      assertNever(tier, 'craft tier in blendWaterWrench');
  }
  const area = baseArea * (1 + 1.6 * flap - 0.56 * sheath - 0.42 * hydrofoil);
  const margin = pressureMargin(craft, craft.flight?.depthM ?? 0, -gravityY);
  const drag = 0.5 * 1025 * area * speed * wetDrag(margin, speed, sheath);
  const drive = (controls.throttle + boost * 0.85) * baseDrive;
  const sideRate = velvet
    ? 1.15 - 0.7 * Math.abs(controls.yaw)
    : chronos
      ? 1.95 + hydrofoil * 0.85
      : 1.8;
  const normalRate = 1.2 + Math.min(2.4, speed * 0.038) + flap * 1.4 + jets + hydrofoil * 0.9;
  const poweredBody = vec3(
    velvet ? controls.yaw * drive * (1.1 + jets) : 0,
    jets * drive * 0.86,
    -drive * (1 - jets * 0.38)
  );
  const passive = vec3(
    -rel.x * (drag + mass * sideRate),
    -rel.y * (drag + mass * normalRate) +
      flap * Math.min(8500, speed * speed * 4) +
      hydrofoil * Math.min(9800, speed * speed * 3.4),
    -rel.z * drag
  );
  let rimMoment = 0;
  if (sheath > 0 && controls.signature > 0) {
    // The resultant acts just aft of the mass centre. Include pitch motion
    // at this same pressure centre for both the force and righting moment.
    const aft = .05;
    const local = vec3(rel.x + omega.y * aft, rel.y - omega.x * aft, rel.z);
    const foil = vortexFoil(local, current.y, sheath, controls.signature);
    passive.y += foil.y;
    passive.z += foil.z;
    rimMoment = -aft * foil.y;
  }
  const world = qRotateVec(quat, vAdd(passive, poweredBody));
  world.y -= mass * gravityY * 1.015;
  const vertical = qInvRotateVec(quat, vec3(0, 1, 0));
  // The wet trim tab loses authority as flow over the hull dies away.
  // Hold uses the same targets latched by the flight computer above water.
  const tab = controls.trimPitch * TRIM_PITCH_BIAS * Math.min(1, speed / 25);
  const holding = controls.flightLaw === 'TRIM_HOLD' && controls._holdEngaged;
  const pitch = holding ? controls._holdPitchRad ?? 0 : 0;
  const bank = holding ? controls._holdBankRad ?? 0 : 0;
  const pitchError = vertical.z + Math.sin(pitch);
  const bankError = vertical.x + Math.sin(bank) * Math.cos(pitch);
  const yawGain = chronos ? 0.86 + hydrofoil * 0.22 : 0.72;
  const rollGain = chronos ? 1.68 + hydrofoil * 0.34 : 1.48;
  const torque = vec3(
    rimMoment + inertia.x * 8 * (pitchRate * (controls.pitch + tab) + 1.48 * pitchError - omega.x),
    inertia.y * 6 * (-(velvet ? 0 : yawGain * controls.yaw) + 0.55 * vertical.x - omega.y),
    inertia.z * 7 * (-rollGain * controls.roll - 1.25 * bankError - omega.z)
  );
  wrench.forceWorld = vLerp(wrench.forceWorld, world, wet);
  wrench.poweredWorld = vLerp(wrench.poweredWorld, qRotateVec(quat, poweredBody), wet);
  wrench.torqueBody = vLerp(wrench.torqueBody, torque, wet);
  // Atmospheric wake circulation, stall and ring emission fade out with the exposed wing.
  if (wrench.stripPower) wrench.stripPower.exposure *= 1 - wet;
  wrench.liftTotal *= 1 - wet;
  wrench.dragTotal *= 1 - wet;
  wrench.separationX += (1 - wrench.separationX) * wet;
  wrench.stallMargin += (1 - wrench.stallMargin) * wet;
  wrench.buffet *= 1 - wet;
  wrench.sculptRingTriggered = false;
}
