import { clamp, type Vec3 } from '../sim/math';

export const VERLET_RELAX_ITERATIONS = 4;

export const DEFAULT_SURFACE_GRAVITY = 9.80665;
export const PELAGIA_GRAVITY = 5.60;
export const AURELIA_GRAVITY = DEFAULT_SURFACE_GRAVITY;
export const SAHARA_GRAVITY = 12.60;
export const MIN_SAFE_GRAVITY = 0.0;
export const MAX_SAFE_GRAVITY = 30.0;

export const DEFAULT_AIR_DENSITY = 1.225;
export const MAX_GUST_SPEED_MS = 100.0;
export const MAX_FRAME_DT_SEC = 0.1;
export const MAX_SUBSTEP_DT_SEC = 1 / 60;
export const MAX_SUBSTEPS_PER_STEP = 6;
export const MAX_NODE_SPEED_MS = 28.0;
export const MAX_TOTAL_ACCEL_MS2 = 160.0;
export const MAX_LANDING_IMPULSE_MS = 40.0;
export const CAPSULE_DEFAULT_MARGIN = 0.012;

const EPSILON = 1e-9;
const TWO_PI = Math.PI * 2;
const DEFAULT_AERO_SPEED_SAT = 26.0;
const SOFT_ACCEL_INERTIA_CLAMP = 42.0;

export const SECONDARY_CHAIN_NAMES = [
  'antenna',
  'scarfTether',
  'strapL',
  'strapR',
  'o2Hose',
] as const;

export type SecondaryChainName = (typeof SECONDARY_CHAIN_NAMES)[number];

export interface BodyCapsule {
  a: Vec3;
  b: Vec3;
  radius: number;
}

export interface BodyAABB {
  min: Vec3;
  max: Vec3;
}

/**
 * Default backpack collision AABB in pilot3dModel.ts spinePivot space.
 * Matches backpack shell + side ribs + dorsal stripe ([±0.175, 0.085..0.44, 0.12..0.268]).
 */
export const DEFAULT_PILOT_BACKPACK_AABB: Readonly<BodyAABB> = {
  min: { x: -0.175, y: 0.085, z: 0.12 },
  max: { x: 0.175, y: 0.44, z: 0.268 },
};

export interface VerletChainConfig {
  readonly name: SecondaryChainName;
  readonly nodeCount: number;
  readonly segmentLength: number;
  readonly dualPinned: boolean;
  /** Velocity retained per 1/60s step (0..1). */
  readonly dampingPer60Hz: number;
  /** Rest-direction / bending spring stiffness (1/s^2). */
  readonly bendStiffness: number;
  /** Relative wind & airspeed drag gain. */
  readonly aeroDragGain: number;
  /** Flutter amplitude acceleration scaling. */
  readonly flutterGain: number;
  /** Flutter temporal frequency (Hz). */
  readonly flutterHz: number;
  /** Inertial acceleration coupling multiplier. */
  readonly inertiaGain: number;
  /** Landing drop velocity impulse coupling multiplier. */
  readonly impulseGain: number;
  /** Gravity multiplier (1.0 = physical g). */
  readonly gravityScale: number;
  /** Maximum stretch ratio allowed relative to rest segment length (or chord-distributed length for dual-pinned). */
  readonly maxStretchRatio: number;
  /** Maximum bend angle (rad) between consecutive segments (or root segment vs rest dir). */
  readonly maxAngleRad: number;
  /** Capsule push-out clearance margin (m). */
  readonly capsuleMargin: number;
  /** Rest direction expressed in (right, up, forward) pilot basis. */
  readonly restDirLocal: readonly [number, number, number];
  /** Outward fallback push direction in (right, up, forward) pilot basis when degenerate inside capsule. */
  readonly fallbackPushLocal: readonly [number, number, number];
  /** Catenary bow offset amplitude (m) for dual-pinned chains along fallbackPushLocal. */
  readonly catenaryBowM: number;
  /** Phase offset (rad) so neighboring chains do not oscillate identically. */
  readonly phaseSeed: number;
}

/**
 * Matches pilot3dModel.ts spinePivot-local coordinates (~1.78 m adult human,
 * facing -Z, +Y up, +X right).
 */
export const DEFAULT_PILOT_ANCHORS: Readonly<Required<PilotSecondaryAnchors>> = {
  antenna: { x: -0.11, y: 0.488, z: 0.205 },
  scarfTether: { x: 0.176, y: 0.438, z: 0.155 },
  strapL: { x: -0.088, y: 0.15, z: -0.148 },
  strapR: { x: 0.088, y: 0.15, z: -0.148 },
  o2HoseStart: { x: 0.072, y: 0.242, z: -0.173 },
  o2HoseEnd: { x: 0.068, y: 0.546, z: -0.102 },
};

/**
 * Default torso/chest/back collision capsule in pilot3dModel.ts spinePivot space.
 */
export const DEFAULT_PILOT_TORSO_CAPSULE: Readonly<BodyCapsule> = {
  a: { x: 0, y: 0.11, z: 0.005 },
  b: { x: 0, y: 0.39, z: 0.01 },
  radius: 0.165,
};

export const PILOT_CHAIN_CONFIGS: Readonly<Record<SecondaryChainName, VerletChainConfig>> = {
  // 4-node stiff dorsal whip antenna (replaces rigid pack stub).
  // Moderate bend stiffness against gravity gives crisp whip overshoot + g-droop scaling.
  antenna: {
    name: 'antenna',
    nodeCount: 4,
    segmentLength: 0.088,
    dualPinned: false,
    dampingPer60Hz: 0.89,
    bendStiffness: 220.0,
    aeroDragGain: 0.68,
    flutterGain: 2.2,
    flutterHz: 6.4,
    inertiaGain: 0.65,
    impulseGain: 0.55,
    gravityScale: 1.0,
    maxStretchRatio: 1.06,
    maxAngleRad: 0.62,
    capsuleMargin: 0.012,
    // Upward with slight backward rake (pilot forward is -Z -> back is -forward).
    restDirLocal: [-0.08, 0.97, -0.22],
    fallbackPushLocal: [0.0, 0.2, -0.98],
    catenaryBowM: 0.0,
    phaseSeed: 0.37,
  },
  // 6-node flexible collar scarf / tether drape.
  scarfTether: {
    name: 'scarfTether',
    nodeCount: 6,
    segmentLength: 0.112,
    dualPinned: false,
    dampingPer60Hz: 0.885,
    bendStiffness: 18.0,
    aeroDragGain: 2.25,
    flutterGain: 7.5,
    flutterHz: 4.1,
    inertiaGain: 1.0,
    impulseGain: 0.95,
    gravityScale: 1.0,
    maxStretchRatio: 1.05,
    maxAngleRad: 1.32,
    capsuleMargin: 0.016,
    // Cleanly routes off right (+X) flank clear of dorsal cyan chevron (pilot forward is -Z -> -0.59 is +Z aft).
    restDirLocal: [0.46, -0.66, -0.59],
    fallbackPushLocal: [0.76, 0.08, -0.64],
    catenaryBowM: 0.0,
    phaseSeed: 1.15,
  },
  // 3-node left chest harness tail.
  strapL: {
    name: 'strapL',
    nodeCount: 3,
    segmentLength: 0.082,
    dualPinned: false,
    dampingPer60Hz: 0.87,
    bendStiffness: 34.0,
    aeroDragGain: 1.45,
    flutterGain: 4.6,
    flutterHz: 5.2,
    inertiaGain: 0.85,
    impulseGain: 0.8,
    gravityScale: 1.0,
    maxStretchRatio: 1.05,
    maxAngleRad: 1.18,
    capsuleMargin: 0.014,
    // Hangs slightly outward-forward so leather tail stiffness opposes gravity cleanly.
    restDirLocal: [-0.24, -0.86, 0.45],
    fallbackPushLocal: [-0.22, 0.0, 0.97],
    catenaryBowM: 0.0,
    phaseSeed: 2.41,
  },
  // 3-node right chest harness tail.
  strapR: {
    name: 'strapR',
    nodeCount: 3,
    segmentLength: 0.082,
    dualPinned: false,
    dampingPer60Hz: 0.87,
    bendStiffness: 34.0,
    aeroDragGain: 1.45,
    flutterGain: 4.6,
    flutterHz: 5.2,
    inertiaGain: 0.85,
    impulseGain: 0.8,
    gravityScale: 1.0,
    maxStretchRatio: 1.05,
    maxAngleRad: 1.18,
    capsuleMargin: 0.014,
    restDirLocal: [0.24, -0.86, 0.45],
    fallbackPushLocal: [0.22, 0.0, 0.97],
    catenaryBowM: 0.0,
    phaseSeed: 3.18,
  },
  // 6-node dual-pinned ribbed O2 breathing hose (chest port <-> helmet chin port).
  // Total arc length 5 * 0.082 = 0.410 m > ~0.312 m rest chord -> natural catenary sag.
  o2Hose: {
    name: 'o2Hose',
    nodeCount: 6,
    segmentLength: 0.082,
    dualPinned: true,
    dampingPer60Hz: 0.86,
    bendStiffness: 26.0,
    aeroDragGain: 0.52,
    flutterGain: 1.0,
    flutterHz: 5.8,
    inertiaGain: 0.65,
    impulseGain: 0.72,
    gravityScale: 1.0,
    maxStretchRatio: 1.08,
    maxAngleRad: 1.45,
    capsuleMargin: 0.016,
    // Gentle outward-right-forward hose arch memory opposing gravity sag.
    restDirLocal: [0.42, 0.15, 0.89],
    fallbackPushLocal: [0.42, 0.0, 0.91],
    catenaryBowM: 0.095,
    phaseSeed: 4.07,
  },
};

export interface VerletChainState {
  readonly name: SecondaryChainName;
  readonly nodeCount: number;
  readonly segmentLength: number;
  readonly dualPinned: boolean;
  readonly config: VerletChainConfig;
  /** Packed xyz node positions (length = nodeCount * 3). */
  readonly positions: Float64Array;
  /** Packed xyz previous node positions (length = nodeCount * 3). */
  readonly prevPositions: Float64Array;
  /** Packed xyz rest pose reference positions used for hose/whip spring memory (length = nodeCount * 3). */
  readonly restPositions: Float64Array;
}

export interface PilotSecondaryAnchors {
  antenna?: Readonly<Vec3>;
  scarfTether?: Readonly<Vec3>;
  strapL?: Readonly<Vec3>;
  strapR?: Readonly<Vec3>;
  o2HoseStart?: Readonly<Vec3>;
  o2HoseEnd?: Readonly<Vec3>;
}

export interface PilotSecondaryState {
  readonly antenna: VerletChainState;
  readonly scarfTether: VerletChainState;
  readonly strapL: VerletChainState;
  readonly strapR: VerletChainState;
  readonly o2Hose: VerletChainState;
  readonly chains: readonly VerletChainState[];
  simTime: number;
  prevDt: number;
  initialized: boolean;
}

export interface PilotSecondaryInput {
  anchors?: PilotSecondaryAnchors;
  /** Orthonormal pilot basis vectors in the simulation frame (defaults: +X right, +Y up, -Z forward). */
  right?: Readonly<Vec3>;
  up?: Readonly<Vec3>;
  forward?: Readonly<Vec3>;
  /** Ambient wind velocity in m/s (clamped per axis/magnitude against extreme spikes). */
  wind?: Readonly<Vec3>;
  /** Pilot linear velocity in m/s. */
  velocity?: Readonly<Vec3>;
  /** Pilot linear acceleration in m/s^2. */
  acceleration?: Readonly<Vec3>;
  /** Planetary surface gravity in m/s^2 (canonical 5.60..12.60). */
  surfaceGravity?: number;
  /** Air density in kg/m^3 (default 1.225). */
  airDensity?: number;
  /** Optional downward landing speed shock (m/s, >= 0) injected on first substep. */
  landingDropImpulse?: number;
  /** Optional speed scalar override (m/s). Defaults to |velocity|. */
  speed?: number;
  /** Optional Runner's Flow intensity (0..1) modulating trailing flutter & dynamic tautness. */
  flowRatio?: number;
  /**
   * Optional body collision capsule preventing chest/back clipping.
   * Pass `null` or `undefined` to disable collision push-out.
   */
  bodyCapsule?: Readonly<BodyCapsule> | null;
  /**
   * Optional dorsal backpack collision AABB preventing scarf/chain penetration.
   * Defaults to `DEFAULT_PILOT_BACKPACK_AABB` when `bodyCapsule` is active and omitted;
   * pass `null` to disable.
   */
  backpackBox?: Readonly<BodyAABB> | null;
  /**
   * Optional floor plane offset along `input.up` (`dot(p, up) >= floorOffset`).
   * Keeps trailing scarf above ground (e.g., `y >= 0.06m` in root space) during reclined slides.
   */
  floorOffset?: number | null;
  /**
   * Frame coupling mode: `'local'` applies full inertial `-acceleration` (default),
   * `'world'` scales extra acceleration impulse down because moving world anchors already impart inertia.
   */
  frameMode?: 'local' | 'world';
}

// Module-level zero-GC scratch scalars for orthonormal basis & per-substep math.
let _rx = 1, _ry = 0, _rz = 0;
let _ux = 0, _uy = 1, _uz = 0;
let _fx = 0, _fy = 0, _fz = -1;
let _wx = 0, _wy = 0, _wz = 0;
let _vx = 0, _vy = 0, _vz = 0;
let _ax = 0, _ay = 0, _az = 0;
let _spx = 0, _spy = 0, _spz = 0;
let _epx = 0, _epy = 0, _epz = 0;
let _restDirX = 0, _restDirY = 1, _restDirZ = 0;
let _fbX = 0, _fbY = 0, _fbZ = 1;
let _capAx = 0, _capAy = 0, _capAz = 0;
let _capBx = 0, _capBy = 0, _capBz = 0;
let _capRad = 0;
let _capValid = false;
let _boxMinX = 0, _boxMinY = 0, _boxMinZ = 0;
let _boxMaxX = 0, _boxMaxY = 0, _boxMaxZ = 0;
let _boxValid = false;
let _floorOffset = 0;
let _floorValid = false;
let _lastPushAxis = -1; // 0=X, 1=Y, 2=Z
let _lastPushFace = 0;

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

function setBasis(
  right?: Readonly<Vec3>,
  up?: Readonly<Vec3>,
  forward?: Readonly<Vec3>
): void {
  let ux = finiteOr(up?.x, 0);
  let uy = finiteOr(up?.y, 1);
  let uz = finiteOr(up?.z, 0);
  let ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
  if (ul < EPSILON) {
    ux = 0; uy = 1; uz = 0; ul = 1;
  }
  _ux = ux / ul; _uy = uy / ul; _uz = uz / ul;

  let fx = finiteOr(forward?.x, 0);
  let fy = finiteOr(forward?.y, 0);
  let fz = finiteOr(forward?.z, -1);
  // Orthogonalize forward against up via Gram-Schmidt so basis is always valid.
  const fDotU = fx * _ux + fy * _uy + fz * _uz;
  fx -= _ux * fDotU; fy -= _uy * fDotU; fz -= _uz * fDotU;
  let fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  if (fl < EPSILON) {
    // Pick a fallback axis not parallel to up.
    if (Math.abs(_uz) < 0.9) {
      fx = 0; fy = 0; fz = -1;
    } else {
      fx = 1; fy = 0; fz = 0;
    }
    const d = fx * _ux + fy * _uy + fz * _uz;
    fx -= _ux * d; fy -= _uy * d; fz -= _uz * d;
    fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  }
  _fx = fx / fl; _fy = fy / fl; _fz = fz / fl;

  if (right) {
    let rx = finiteOr(right.x, 1);
    let ry = finiteOr(right.y, 0);
    let rz = finiteOr(right.z, 0);
    const rDotU = rx * _ux + ry * _uy + rz * _uz;
    rx -= _ux * rDotU; ry -= _uy * rDotU; rz -= _uz * rDotU;
    const rDotF = rx * _fx + ry * _fy + rz * _fz;
    rx -= _fx * rDotF; ry -= _fy * rDotF; rz -= _fz * rDotF;
    const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (rl >= EPSILON) {
      _rx = rx / rl; _ry = ry / rl; _rz = rz / rl;
      return;
    }
  }
  // Right-handed pilot frame: right = forward x up. (With forward=(0,0,-1), up=(0,1,0) -> (1,0,0)).
  _rx = _fy * _uz - _fz * _uy;
  _ry = _fz * _ux - _fx * _uz;
  _rz = _fx * _uy - _fy * _ux;
}

function localToWorldDir(
  local: readonly [number, number, number],
  out: 'rest' | 'fb'
): void {
  const x = _rx * local[0] + _ux * local[1] + _fx * local[2];
  const y = _ry * local[0] + _uy * local[1] + _fy * local[2];
  const z = _rz * local[0] + _uz * local[1] + _fz * local[2];
  const l = Math.sqrt(x * x + y * y + z * z);
  const inv = l > EPSILON ? 1 / l : 0;
  if (out === 'rest') {
    if (inv > 0) {
      _restDirX = x * inv; _restDirY = y * inv; _restDirZ = z * inv;
    } else {
      _restDirX = _ux; _restDirY = _uy; _restDirZ = _uz;
    }
  } else {
    if (inv > 0) {
      _fbX = x * inv; _fbY = y * inv; _fbZ = z * inv;
    } else {
      _fbX = _fx; _fbY = _fy; _fbZ = _fz;
    }
  }
}

function loadCapsule(capsule: Readonly<BodyCapsule> | null | undefined): void {
  if (!capsule) {
    _capValid = false;
    return;
  }
  const ax = finiteOr(capsule.a?.x, NaN);
  const ay = finiteOr(capsule.a?.y, NaN);
  const az = finiteOr(capsule.a?.z, NaN);
  const bx = finiteOr(capsule.b?.x, NaN);
  const by = finiteOr(capsule.b?.y, NaN);
  const bz = finiteOr(capsule.b?.z, NaN);
  const rad = finiteOr(capsule.radius, NaN);
  if (
    !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
    !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
    !Number.isFinite(rad) || rad <= 0
  ) {
    _capValid = false;
    return;
  }
  _capAx = ax; _capAy = ay; _capAz = az;
  _capBx = bx; _capBy = by; _capBz = bz;
  _capRad = clamp(rad, 0.01, 2.0);
  _capValid = true;
}

function loadBackpackBox(box: Readonly<BodyAABB> | null | undefined): void {
  if (!box) {
    _boxValid = false;
    return;
  }
  const minX = finiteOr(box.min?.x, NaN);
  const minY = finiteOr(box.min?.y, NaN);
  const minZ = finiteOr(box.min?.z, NaN);
  const maxX = finiteOr(box.max?.x, NaN);
  const maxY = finiteOr(box.max?.y, NaN);
  const maxZ = finiteOr(box.max?.z, NaN);
  if (
    !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ) ||
    !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ) ||
    maxX <= minX || maxY <= minY || maxZ <= minZ
  ) {
    _boxValid = false;
    return;
  }
  _boxMinX = minX; _boxMinY = minY; _boxMinZ = minZ;
  _boxMaxX = maxX; _boxMaxY = maxY; _boxMaxZ = maxZ;
  _boxValid = true;
}

function sanitizeVec3IntoStart(v: Readonly<Vec3> | undefined, fb: Readonly<Vec3>): void {
  _spx = finiteOr(v?.x, fb.x);
  _spy = finiteOr(v?.y, fb.y);
  _spz = finiteOr(v?.z, fb.z);
}

function sanitizeVec3IntoEnd(v: Readonly<Vec3> | undefined, fb: Readonly<Vec3>): void {
  _epx = finiteOr(v?.x, fb.x);
  _epy = finiteOr(v?.y, fb.y);
  _epz = finiteOr(v?.z, fb.z);
}

function writeRestPose(chain: VerletChainState): void {
  const n = chain.nodeCount;
  const pos = chain.positions;
  const prev = chain.prevPositions;
  const rest = chain.restPositions;
  const segLen = chain.segmentLength;

  localToWorldDir(chain.config.restDirLocal, 'rest');
  localToWorldDir(chain.config.fallbackPushLocal, 'fb');

  if (chain.dualPinned) {
    const dx = _epx - _spx;
    const dy = _epy - _spy;
    const dz = _epz - _spz;
    const chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const totalRest = segLen * (n - 1);
    const slack = totalRest > chord ? Math.sqrt(Math.max(0, totalRest * totalRest - chord * chord)) * 0.35 : 0;
    const bow = Math.max(slack * 0.65, chain.config.catenaryBowM * (totalRest > chord ? 1 : 0.0));
    const gravDrop = totalRest > chord ? slack * 0.55 : 0;

    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const arch = Math.sin(Math.PI * t);
      const x = _spx + dx * t + _fbX * (bow * arch) - _ux * (gravDrop * arch);
      const y = _spy + dy * t + _fbY * (bow * arch) - _uy * (gravDrop * arch);
      const z = _spz + dz * t + _fbZ * (bow * arch) - _uz * (gravDrop * arch);
      const k = i * 3;
      pos[k] = x; pos[k + 1] = y; pos[k + 2] = z;
      prev[k] = x; prev[k + 1] = y; prev[k + 2] = z;
      rest[k] = x; rest[k + 1] = y; rest[k + 2] = z;
    }
    return;
  }

  for (let i = 0; i < n; i++) {
    const d = i * segLen;
    const x = _spx + _restDirX * d;
    const y = _spy + _restDirY * d;
    const z = _spz + _restDirZ * d;
    const k = i * 3;
    pos[k] = x; pos[k + 1] = y; pos[k + 2] = z;
    prev[k] = x; prev[k + 1] = y; prev[k + 2] = z;
    rest[k] = x; rest[k + 1] = y; rest[k + 2] = z;
  }
}

export function createVerletChainState(
  config: VerletChainConfig,
  startAnchor: Readonly<Vec3>,
  endAnchor?: Readonly<Vec3>,
  basisRight?: Readonly<Vec3>,
  basisUp?: Readonly<Vec3>,
  basisForward?: Readonly<Vec3>
): VerletChainState {
  const n = Math.max(2, Math.floor(config.nodeCount));
  const chain: VerletChainState = {
    name: config.name,
    nodeCount: n,
    segmentLength: Math.max(0.01, config.segmentLength),
    dualPinned: config.dualPinned,
    config,
    positions: new Float64Array(n * 3),
    prevPositions: new Float64Array(n * 3),
    restPositions: new Float64Array(n * 3),
  };
  resetVerletChainState(chain, startAnchor, endAnchor, basisRight, basisUp, basisForward);
  return chain;
}

export function resetVerletChainState(
  chain: VerletChainState,
  startAnchor: Readonly<Vec3>,
  endAnchor?: Readonly<Vec3>,
  basisRight?: Readonly<Vec3>,
  basisUp?: Readonly<Vec3>,
  basisForward?: Readonly<Vec3>
): void {
  setBasis(basisRight, basisUp, basisForward);
  sanitizeVec3IntoStart(startAnchor, DEFAULT_PILOT_ANCHORS.antenna);
  if (chain.dualPinned) {
    sanitizeVec3IntoEnd(endAnchor, DEFAULT_PILOT_ANCHORS.o2HoseEnd);
  }
  writeRestPose(chain);
}

export function createPilotSecondaryState(
  anchors?: PilotSecondaryAnchors,
  basisRight?: Readonly<Vec3>,
  basisUp?: Readonly<Vec3>,
  basisForward?: Readonly<Vec3>
): PilotSecondaryState {
  const antenna = createVerletChainState(
    PILOT_CHAIN_CONFIGS.antenna,
    anchors?.antenna ?? DEFAULT_PILOT_ANCHORS.antenna,
    undefined,
    basisRight,
    basisUp,
    basisForward
  );
  const scarfTether = createVerletChainState(
    PILOT_CHAIN_CONFIGS.scarfTether,
    anchors?.scarfTether ?? DEFAULT_PILOT_ANCHORS.scarfTether,
    undefined,
    basisRight,
    basisUp,
    basisForward
  );
  const strapL = createVerletChainState(
    PILOT_CHAIN_CONFIGS.strapL,
    anchors?.strapL ?? DEFAULT_PILOT_ANCHORS.strapL,
    undefined,
    basisRight,
    basisUp,
    basisForward
  );
  const strapR = createVerletChainState(
    PILOT_CHAIN_CONFIGS.strapR,
    anchors?.strapR ?? DEFAULT_PILOT_ANCHORS.strapR,
    undefined,
    basisRight,
    basisUp,
    basisForward
  );
  const o2Hose = createVerletChainState(
    PILOT_CHAIN_CONFIGS.o2Hose,
    anchors?.o2HoseStart ?? DEFAULT_PILOT_ANCHORS.o2HoseStart,
    anchors?.o2HoseEnd ?? DEFAULT_PILOT_ANCHORS.o2HoseEnd,
    basisRight,
    basisUp,
    basisForward
  );
  return {
    antenna,
    scarfTether,
    strapL,
    strapR,
    o2Hose,
    chains: [antenna, scarfTether, strapL, strapR, o2Hose],
    simTime: 0,
    prevDt: MAX_SUBSTEP_DT_SEC,
    initialized: true,
  };
}

export function resetPilotSecondaryState(
  state: PilotSecondaryState,
  anchors?: PilotSecondaryAnchors,
  basisRight?: Readonly<Vec3>,
  basisUp?: Readonly<Vec3>,
  basisForward?: Readonly<Vec3>
): void {
  setBasis(basisRight, basisUp, basisForward);
  sanitizeVec3IntoStart(anchors?.antenna, DEFAULT_PILOT_ANCHORS.antenna);
  writeRestPose(state.antenna);

  sanitizeVec3IntoStart(anchors?.scarfTether, DEFAULT_PILOT_ANCHORS.scarfTether);
  writeRestPose(state.scarfTether);

  sanitizeVec3IntoStart(anchors?.strapL, DEFAULT_PILOT_ANCHORS.strapL);
  writeRestPose(state.strapL);

  sanitizeVec3IntoStart(anchors?.strapR, DEFAULT_PILOT_ANCHORS.strapR);
  writeRestPose(state.strapR);

  sanitizeVec3IntoStart(anchors?.o2HoseStart, DEFAULT_PILOT_ANCHORS.o2HoseStart);
  sanitizeVec3IntoEnd(anchors?.o2HoseEnd, DEFAULT_PILOT_ANCHORS.o2HoseEnd);
  writeRestPose(state.o2Hose);

  state.simTime = 0;
  state.prevDt = MAX_SUBSTEP_DT_SEC;
  state.initialized = true;
}

export function computePilotTorsoCapsule(
  pelvisPos: Readonly<Vec3>,
  upDir: Readonly<Vec3>,
  out: BodyCapsule,
  radius = DEFAULT_PILOT_TORSO_CAPSULE.radius
): BodyCapsule {
  const px = finiteOr(pelvisPos.x, 0);
  const py = finiteOr(pelvisPos.y, 0);
  const pz = finiteOr(pelvisPos.z, 0);
  let ux = finiteOr(upDir.x, 0);
  let uy = finiteOr(upDir.y, 1);
  let uz = finiteOr(upDir.z, 0);
  const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
  if (ul < EPSILON) {
    ux = 0; uy = 1; uz = 0;
  } else {
    ux /= ul; uy /= ul; uz /= ul;
  }
  out.a.x = px + ux * 0.11;
  out.a.y = py + uy * 0.11;
  out.a.z = pz + uz * 0.11;
  out.b.x = px + ux * 0.39;
  out.b.y = py + uy * 0.39;
  out.b.z = pz + uz * 0.39;
  out.radius = clamp(finiteOr(radius, DEFAULT_PILOT_TORSO_CAPSULE.radius), 0.01, 2.0);
  return out;
}

function pushNodeOutOfScratchCapsule(
  pos: Float64Array,
  idx: number,
  margin: number
): boolean {
  if (!_capValid) return false;
  const px = pos[idx];
  const py = pos[idx + 1];
  const pz = pos[idx + 2];

  const abx = _capBx - _capAx;
  const aby = _capBy - _capAy;
  const abz = _capBz - _capAz;
  const abLenSq = abx * abx + aby * aby + abz * abz;

  let t = 0;
  if (abLenSq > EPSILON) {
    t = ((px - _capAx) * abx + (py - _capAy) * aby + (pz - _capAz) * abz) / abLenSq;
    t = clamp(t, 0, 1);
  }
  const qx = _capAx + abx * t;
  const qy = _capAy + aby * t;
  const qz = _capAz + abz * t;

  const dx = px - qx;
  const dy = py - qy;
  const dz = pz - qz;
  const minR = _capRad + margin;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq >= minR * minR) return false;

  if (distSq > 1e-12) {
    const inv = minR / Math.sqrt(distSq);
    pos[idx] = qx + dx * inv;
    pos[idx + 1] = qy + dy * inv;
    pos[idx + 2] = qz + dz * inv;
  } else {
    pos[idx] = qx + _fbX * minR;
    pos[idx + 1] = qy + _fbY * minR;
    pos[idx + 2] = qz + _fbZ * minR;
  }
  return true;
}

export function pushPointOutOfCapsule(
  px: number,
  py: number,
  pz: number,
  capsule: Readonly<BodyCapsule>,
  margin: number,
  fbX: number,
  fbY: number,
  fbZ: number,
  outPos: Float64Array,
  outIdx: number
): boolean {
  outPos[outIdx] = px;
  outPos[outIdx + 1] = py;
  outPos[outIdx + 2] = pz;
  loadCapsule(capsule);
  const fl = Math.sqrt(fbX * fbX + fbY * fbY + fbZ * fbZ);
  if (fl > EPSILON) {
    _fbX = fbX / fl; _fbY = fbY / fl; _fbZ = fbZ / fl;
  } else {
    _fbX = 0; _fbY = 0; _fbZ = 1;
  }
  return pushNodeOutOfScratchCapsule(outPos, outIdx, Math.max(0, finiteOr(margin, 0)));
}

export function isPointInsideAABB(
  p: Readonly<Vec3>,
  box: Readonly<BodyAABB>,
  margin = 0
): boolean {
  const m = Math.max(0, finiteOr(margin, 0));
  return (
    p.x > box.min.x - m &&
    p.x < box.max.x + m &&
    p.y > box.min.y - m &&
    p.y < box.max.y + m &&
    p.z > box.min.z - m &&
    p.z < box.max.z + m
  );
}

function pushNodeOutOfScratchBox(
  pos: Float64Array,
  idx: number,
  margin: number,
  biasPosX = false
): boolean {
  _lastPushAxis = -1;
  if (!_boxValid) return false;
  const minX = _boxMinX - margin;
  const maxX = _boxMaxX + margin;
  const minY = _boxMinY - margin;
  const maxY = _boxMaxY + margin;
  const minZ = _boxMinZ - margin;
  const maxZ = _boxMaxZ + margin;

  const px = pos[idx];
  const py = pos[idx + 1];
  const pz = pos[idx + 2];

  if (px <= minX || px >= maxX || py <= minY || py >= maxY || pz <= minZ || pz >= maxZ) {
    return false;
  }

  // Compute exit distances to all 6 faces; prefer +X (right flank) for scarf or +Z (aft) otherwise.
  const dPosZ = maxZ - pz;
  const dNegX = px - minX;
  const dPosX = maxX - px;
  const dPosY = maxY - py;
  const dNegY = py - minY;
  const dNegZ = pz - minZ;

  let bestD: number;
  let axis: number;
  let face: number;
  if (biasPosX) {
    bestD = dPosX;
    axis = 0;
    face = maxX;
    if (dPosZ + 0.032 < bestD) { bestD = dPosZ; axis = 2; face = maxZ; }
    if (dPosY + 0.025 < bestD) { bestD = dPosY; axis = 1; face = maxY; }
    if (dNegY + 0.025 < bestD) { bestD = dNegY; axis = 1; face = minY; }
    if (dNegZ + 0.060 < bestD) { bestD = dNegZ; axis = 2; face = minZ; }
    if (dNegX + 0.095 < bestD) { bestD = dNegX; axis = 0; face = minX; }
  } else {
    bestD = dPosZ;
    axis = 2;
    face = maxZ;
    if (dNegX < bestD) { bestD = dNegX; axis = 0; face = minX; }
    if (dPosX < bestD) { bestD = dPosX; axis = 0; face = maxX; }
    if (dPosY < bestD) { bestD = dPosY; axis = 1; face = maxY; }
    if (dNegY < bestD) { bestD = dNegY; axis = 1; face = minY; }
    // Slight preference against pushing forward (-Z) into the torso gap unless strongly closer.
    if (dNegZ + 0.015 < bestD) { bestD = dNegZ; axis = 2; face = minZ; }
  }

  if (axis === 0) pos[idx] = face;
  else if (axis === 1) pos[idx + 1] = face;
  else pos[idx + 2] = face;

  _lastPushAxis = axis;
  _lastPushFace = face;
  return true;
}

/**
 * Slides a node pushed onto an AABB exit face tangentially so it preserves `targetLen`
 * from parent `pIdx` without re-entering the box.
 */
function projectNodeOutsideBoxTangent(
  pos: Float64Array,
  pIdx: number,
  cIdx: number,
  targetLen: number,
  axis: number,
  face: number,
  margin: number
): void {
  const px = pos[pIdx];
  const py = pos[pIdx + 1];
  const pz = pos[pIdx + 2];

  if (axis === 0 && Math.abs(face - px) >= targetLen - 1e-5) {
    axis = 2;
    face = _boxMaxZ + margin;
  } else if (axis === 1 && Math.abs(face - py) >= targetLen - 1e-5) {
    axis = 2;
    face = _boxMaxZ + margin;
  }

  if (axis === 2) {
    const dz = face - pz;
    const remSq = targetLen * targetLen - dz * dz;
    if (remSq <= 1e-10) {
      // Face plane is at or beyond reach from parent; keep node on face as close as possible.
      pos[cIdx] = px;
      pos[cIdx + 1] = py;
      pos[cIdx + 2] = face;
      return;
    }
    const r = Math.sqrt(remSq);
    let tx = pos[cIdx] - px;
    let ty = pos[cIdx + 1] - py;
    const tl = Math.sqrt(tx * tx + ty * ty);
    if (tl > 1e-8) {
      tx /= tl; ty /= tl;
    } else {
      tx = _restDirX; ty = _restDirY;
      const rl = Math.sqrt(tx * tx + ty * ty);
      if (rl > 1e-8) { tx /= rl; ty /= rl; } else { tx = 0; ty = -1; }
    }
    pos[cIdx] = px + tx * r;
    pos[cIdx + 1] = py + ty * r;
    pos[cIdx + 2] = face;
    return;
  }

  if (axis === 0) {
    const dx = face - px;
    const remSq = targetLen * targetLen - dx * dx;
    if (remSq <= 1e-10) {
      pos[cIdx] = face;
      pos[cIdx + 1] = py;
      pos[cIdx + 2] = pz;
      return;
    }
    const r = Math.sqrt(remSq);
    let ty = pos[cIdx + 1] - py;
    let tz = pos[cIdx + 2] - pz;
    const tl = Math.sqrt(ty * ty + tz * tz);
    if (tl > 1e-8) {
      ty /= tl; tz /= tl;
    } else {
      ty = _restDirY; tz = _restDirZ;
      const rl = Math.sqrt(ty * ty + tz * tz);
      if (rl > 1e-8) { ty /= rl; tz /= rl; } else { ty = -1; tz = 0; }
    }
    pos[cIdx] = face;
    pos[cIdx + 1] = py + ty * r;
    pos[cIdx + 2] = pz + tz * r;
    return;
  }

  if (axis === 1) {
    const dy = face - py;
    const remSq = targetLen * targetLen - dy * dy;
    if (remSq <= 1e-10) {
      pos[cIdx] = px;
      pos[cIdx + 1] = face;
      pos[cIdx + 2] = pz;
      return;
    }
    const r = Math.sqrt(remSq);
    let tx = pos[cIdx] - px;
    let tz = pos[cIdx + 2] - pz;
    const tl = Math.sqrt(tx * tx + tz * tz);
    if (tl > 1e-8) {
      tx /= tl; tz /= tl;
    } else {
      tx = _restDirX; tz = _restDirZ;
      const rl = Math.sqrt(tx * tx + tz * tz);
      if (rl > 1e-8) { tx /= rl; tz /= rl; } else { tx = 0; tz = 1; }
    }
    pos[cIdx] = px + tx * r;
    pos[cIdx + 1] = face;
    pos[cIdx + 2] = pz + tz * r;
  }
}

export function pushPointOutOfAABB(
  px: number,
  py: number,
  pz: number,
  box: Readonly<BodyAABB>,
  margin: number,
  outPos: Float64Array,
  outIdx: number
): boolean {
  outPos[outIdx] = px;
  outPos[outIdx + 1] = py;
  outPos[outIdx + 2] = pz;
  loadBackpackBox(box);
  return pushNodeOutOfScratchBox(outPos, outIdx, Math.max(0, finiteOr(margin, 0)));
}

function clampSegmentToCone(
  pos: Float64Array,
  pIdx: number,
  cIdx: number,
  ux: number,
  uy: number,
  uz: number,
  cosMax: number,
  sinMax: number,
  targetLen: number
): void {
  const sx = pos[cIdx] - pos[pIdx];
  const sy = pos[cIdx + 1] - pos[pIdx + 1];
  const sz = pos[cIdx + 2] - pos[pIdx + 2];
  const lenSq = sx * sx + sy * sy + sz * sz;
  if (lenSq < 1e-14) {
    pos[cIdx] = pos[pIdx] + ux * targetLen;
    pos[cIdx + 1] = pos[pIdx + 1] + uy * targetLen;
    pos[cIdx + 2] = pos[pIdx + 2] + uz * targetLen;
    return;
  }
  const len = Math.sqrt(lenSq);
  const dot = (sx * ux + sy * uy + sz * uz) / len;
  if (dot >= cosMax) return;

  // Component orthogonal to parent axis.
  let ox = sx / len - ux * dot;
  let oy = sy / len - uy * dot;
  let oz = sz / len - uz * dot;
  const oLen = Math.sqrt(ox * ox + oy * oy + oz * oz);
  if (oLen > EPSILON) {
    ox /= oLen; oy /= oLen; oz /= oLen;
  } else {
    // Anti-parallel edge case: pick stable fallback perpendicular to u.
    const fbDot = _fbX * ux + _fbY * uy + _fbZ * uz;
    ox = _fbX - ux * fbDot;
    oy = _fbY - uy * fbDot;
    oz = _fbZ - uz * fbDot;
    const fl = Math.sqrt(ox * ox + oy * oy + oz * oz);
    if (fl > EPSILON) {
      ox /= fl; oy /= fl; oz /= fl;
    } else {
      ox = _rx - ux * (_rx * ux + _ry * uy + _rz * uz);
      oy = _ry - uy * (_rx * ux + _ry * uy + _rz * uz);
      oz = _rz - uz * (_rx * ux + _ry * uy + _rz * uz);
      const rl = Math.sqrt(ox * ox + oy * oy + oz * oz);
      if (rl > EPSILON) {
        ox /= rl; oy /= rl; oz /= rl;
      } else {
        ox = 1; oy = 0; oz = 0;
      }
    }
  }

  pos[cIdx] = pos[pIdx] + (ux * cosMax + ox * sinMax) * targetLen;
  pos[cIdx + 1] = pos[pIdx + 1] + (uy * cosMax + oy * sinMax) * targetLen;
  pos[cIdx + 2] = pos[pIdx + 2] + (uz * cosMax + oz * sinMax) * targetLen;
}

function solveDistancePair(
  pos: Float64Array,
  i0: number,
  i1: number,
  w0: number,
  w1: number,
  targetLen: number,
  maxLen: number
): void {
  const wSum = w0 + w1;
  if (wSum <= 0) return;

  const dx = pos[i1] - pos[i0];
  const dy = pos[i1 + 1] - pos[i0 + 1];
  const dz = pos[i1 + 2] - pos[i0 + 2];
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < 1e-14) {
    // Degenerate coincident nodes: separate gently along rest/fallback direction.
    const step = targetLen / wSum;
    pos[i0] -= _restDirX * step * w0;
    pos[i0 + 1] -= _restDirY * step * w0;
    pos[i0 + 2] -= _restDirZ * step * w0;
    pos[i1] += _restDirX * step * w1;
    pos[i1 + 1] += _restDirY * step * w1;
    pos[i1 + 2] += _restDirZ * step * w1;
    return;
  }
  const dist = Math.sqrt(distSq);
  const clampedTarget = dist > maxLen ? Math.min(targetLen, maxLen) : targetLen;
  const diff = (dist - clampedTarget) / (dist * wSum);
  const c0 = diff * w0;
  const c1 = diff * w1;

  pos[i0] += dx * c0;
  pos[i0 + 1] += dy * c0;
  pos[i0 + 2] += dz * c0;
  pos[i1] -= dx * c1;
  pos[i1 + 1] -= dy * c1;
  pos[i1 + 2] -= dz * c1;
}

export function isChainFinite(chain: VerletChainState): boolean {
  const pos = chain.positions;
  const prev = chain.prevPositions;
  for (let i = 0; i < pos.length; i++) {
    if (!Number.isFinite(pos[i]) || !Number.isFinite(prev[i])) return false;
  }
  return true;
}

function updateRestReference(chain: VerletChainState): void {
  const n = chain.nodeCount;
  const rest = chain.restPositions;
  const segLen = chain.segmentLength;

  if (chain.dualPinned) {
    const dx = _epx - _spx;
    const dy = _epy - _spy;
    const dz = _epz - _spz;
    const chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const totalRest = segLen * (n - 1);
    const bow = totalRest > chord ? chain.config.catenaryBowM : 0.0;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const arch = Math.sin(Math.PI * t);
      const k = i * 3;
      rest[k] = _spx + dx * t + _fbX * (bow * arch);
      rest[k + 1] = _spy + dy * t + _fbY * (bow * arch);
      rest[k + 2] = _spz + dz * t + _fbZ * (bow * arch);
    }
    return;
  }

  for (let i = 0; i < n; i++) {
    const d = i * segLen;
    const k = i * 3;
    rest[k] = _spx + _restDirX * d;
    rest[k + 1] = _spy + _restDirY * d;
    rest[k + 2] = _spz + _restDirZ * d;
  }
}

function stepSingleChainSubstep(
  chain: VerletChainState,
  subDt: number,
  prevSubDt: number,
  simTime: number,
  gravity: number,
  airDensity: number,
  flowRatio: number,
  speedNorm: number,
  inertiaScale: number,
  landingImpulseMs: number
): void {
  const cfg = chain.config;
  const n = chain.nodeCount;
  const pos = chain.positions;
  const prev = chain.prevPositions;
  const rest = chain.restPositions;
  const restSegLen = chain.segmentLength;

  localToWorldDir(cfg.restDirLocal, 'rest');
  localToWorldDir(cfg.fallbackPushLocal, 'fb');

  // Recover seamlessly if caller mutated buffers with NaN/Infinity.
  if (!isChainFinite(chain)) {
    writeRestPose(chain);
  }

  updateRestReference(chain);

  // Determine effective segment length for dual-pinned chains when ports stretch past rest arc length.
  let effectiveSegLen = restSegLen;
  if (chain.dualPinned) {
    const cdx = _epx - _spx;
    const cdy = _epy - _spy;
    const cdz = _epz - _spz;
    const chord = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz);
    const minNeeded = chord / (n - 1);
    if (minNeeded > effectiveSegLen) {
      effectiveSegLen = minNeeded;
    }
  }
  const maxAllowedSegLen = effectiveSegLen * cfg.maxStretchRatio;

  // Relative air velocity (wind minus pilot linear velocity), softly saturated for 100 m/s gusts.
  let rawRelX = _wx - _vx;
  let rawRelY = _wy - _vy;
  let rawRelZ = _wz - _vz;
  const rawRelSq = rawRelX * rawRelX + rawRelY * rawRelY + rawRelZ * rawRelZ;
  const rawRelLen = Math.sqrt(rawRelSq);
  if (rawRelLen > MAX_GUST_SPEED_MS) {
    const s = MAX_GUST_SPEED_MS / rawRelLen;
    rawRelX *= s; rawRelY *= s; rawRelZ *= s;
  }
  const relSpeed = Math.min(rawRelLen, MAX_GUST_SPEED_MS);
  const satSpeed = relSpeed / (1 + relSpeed / DEFAULT_AERO_SPEED_SAT);
  const densityRatio = clamp(airDensity / DEFAULT_AIR_DENSITY, 0, 3.0);
  // Aero acceleration scales smoothly & monotonically with airspeed without numerical explosion.
  const aeroScale = cfg.aeroDragGain * densityRatio * satSpeed * (1 + 0.25 * flowRatio);
  const relDirX = relSpeed > EPSILON ? rawRelX / relSpeed : 0;
  const relDirY = relSpeed > EPSILON ? rawRelY / relSpeed : 0;
  const relDirZ = relSpeed > EPSILON ? rawRelZ / relSpeed : 0;

  // Build flutter axis perpendicular to relative air (or basis right when air is calm).
  let fltX = relDirY * _uz - relDirZ * _uy;
  let fltY = relDirZ * _ux - relDirX * _uz;
  let fltZ = relDirX * _uy - relDirY * _ux;
  const fltLen = Math.sqrt(fltX * fltX + fltY * fltY + fltZ * fltZ);
  if (fltLen > EPSILON) {
    fltX /= fltLen; fltY /= fltLen; fltZ /= fltLen;
  } else {
    fltX = _rx; fltY = _ry; fltZ = _rz;
  }

  // Secondary cross-flutter orthogonal to primary flutter.
  const flt2X = _uy * fltZ - _uz * fltY;
  const flt2Y = _uz * fltX - _ux * fltZ;
  const flt2Z = _ux * fltY - _uy * fltX;

  // Inertial force from pilot linear acceleration (clamped gently).
  let inX = -_ax * cfg.inertiaGain * inertiaScale;
  let inY = -_ay * cfg.inertiaGain * inertiaScale;
  let inZ = -_az * cfg.inertiaGain * inertiaScale;
  const inMag = Math.sqrt(inX * inX + inY * inY + inZ * inZ);
  if (inMag > SOFT_ACCEL_INERTIA_CLAMP) {
    const s = SOFT_ACCEL_INERTIA_CLAMP / inMag;
    inX *= s; inY *= s; inZ *= s;
  }

  // Frame-rate independent damping & dt ratio scaling.
  const damping = Math.pow(clamp(cfg.dampingPer60Hz, 0.05, 0.995), subDt * 60.0);
  const dtRatio = prevSubDt > 1e-6 ? clamp(subDt / prevSubDt, 0.25, 2.5) : 1.0;
  const dtSq = subDt * subDt;
  const maxStepDisp = MAX_NODE_SPEED_MS * subDt;
  const maxStepDispSq = maxStepDisp * maxStepDisp;
  const gravEff = gravity * cfg.gravityScale;
  const flutterEnv =
    cfg.flutterGain *
    densityRatio *
    (clamp(relSpeed / 10.0, 0, 1.35) * (0.85 + 0.65 * flowRatio) + 0.2 * speedNorm);
  const omega = TWO_PI * cfg.flutterHz * (0.85 + 0.45 * clamp(relSpeed / 25.0, 0, 1.2));

  // Pin endpoints before integrating interior nodes.
  pos[0] = _spx; pos[1] = _spy; pos[2] = _spz;
  prev[0] = _spx; prev[1] = _spy; prev[2] = _spz;
  const lastFree = chain.dualPinned ? n - 2 : n - 1;
  if (chain.dualPinned) {
    const endK = (n - 1) * 3;
    pos[endK] = _epx; pos[endK + 1] = _epy; pos[endK + 2] = _epz;
    prev[endK] = _epx; prev[endK + 1] = _epy; prev[endK + 2] = _epz;
  }

  // 1. Damped Verlet integration on free nodes.
  for (let i = 1; i <= lastFree; i++) {
    const k = i * 3;
    const x = pos[k];
    const y = pos[k + 1];
    const z = pos[k + 2];

    let dx = (x - prev[k]) * dtRatio * damping;
    let dy = (y - prev[k + 1]) * dtRatio * damping;
    let dz = (z - prev[k + 2]) * dtRatio * damping;

    // Landing drop velocity shock (downward -up momentum imparted on free nodes).
    if (landingImpulseMs > 0) {
      const tipGain = 0.45 + 0.55 * (i / Math.max(1, n - 1));
      const dv = landingImpulseMs * cfg.impulseGain * tipGain * subDt;
      dx -= _ux * dv;
      dy -= _uy * dv;
      dz -= _uz * dv;
    }

    // Gravity (along -up basis vector).
    let accX = -_ux * gravEff + inX + relDirX * aeroScale;
    let accY = -_uy * gravEff + inY + relDirY * aeroScale;
    let accZ = -_uz * gravEff + inZ + relDirZ * aeroScale;

    // Rest-pose bending / hose-arch spring.
    if (cfg.bendStiffness > 0) {
      // Slightly stiffer near root for whip realism; gentle at free tip.
      const t = i / Math.max(1, n - 1);
      const kStiff = chain.dualPinned
        ? cfg.bendStiffness * (0.65 + 0.7 * Math.sin(Math.PI * t))
        : cfg.bendStiffness * (1.15 - 0.55 * t);
      accX += (rest[k] - x) * kStiff;
      accY += (rest[k + 1] - y) * kStiff;
      accZ += (rest[k + 2] - z) * kStiff;
    }

    // Travelling flutter wave along chain nodes.
    if (flutterEnv > 0) {
      const nodeWeight = chain.dualPinned ? Math.sin((Math.PI * i) / (n - 1)) : i / (n - 1);
      const phase = simTime * omega - i * 1.15 + cfg.phaseSeed;
      const w1 = Math.sin(phase) * flutterEnv * nodeWeight;
      const w2 = Math.cos(phase * 1.37 + 0.6) * flutterEnv * 0.35 * nodeWeight;
      accX += fltX * w1 + flt2X * w2;
      accY += fltY * w1 + flt2Y * w2;
      accZ += fltZ * w1 + flt2Z * w2;
    }

    // Clamp total acceleration before multiplying by dt^2.
    const aSq = accX * accX + accY * accY + accZ * accZ;
    if (aSq > MAX_TOTAL_ACCEL_MS2 * MAX_TOTAL_ACCEL_MS2) {
      const s = MAX_TOTAL_ACCEL_MS2 / Math.sqrt(aSq);
      accX *= s; accY *= s; accZ *= s;
    }

    dx += accX * dtSq;
    dy += accY * dtSq;
    dz += accZ * dtSq;

    // Clamp maximum per-substep displacement to guarantee zero explosion.
    const dispSq = dx * dx + dy * dy + dz * dz;
    if (dispSq > maxStepDispSq) {
      const s = maxStepDisp / Math.sqrt(dispSq);
      dx *= s; dy *= s; dz *= s;
    }

    prev[k] = x; prev[k + 1] = y; prev[k + 2] = z;
    pos[k] = x + dx;
    pos[k + 1] = y + dy;
    pos[k + 2] = z + dz;
  }

  // 2. Fixed distance + angle + body-capsule relaxation iterations (4 iterations).
  const cosMax = Math.cos(cfg.maxAngleRad);
  const sinMax = Math.sin(cfg.maxAngleRad);
  const endK = (n - 1) * 3;

  for (let iter = 0; iter < VERLET_RELAX_ITERATIONS; iter++) {
    // Re-pin endpoints every iteration.
    pos[0] = _spx; pos[1] = _spy; pos[2] = _spz;
    if (chain.dualPinned) {
      pos[endK] = _epx; pos[endK + 1] = _epy; pos[endK + 2] = _epz;
    }

    if (chain.dualPinned) {
      // Gently clamp interior bend angles prior to FABRIK distance solve on non-final passes.
      if (iter < VERLET_RELAX_ITERATIONS - 1) {
        for (let i = 2; i < n - 1; i++) {
          const gp = (i - 2) * 3;
          const p = (i - 1) * 3;
          const c = i * 3;
          const pdx = pos[p] - pos[gp];
          const pdy = pos[p + 1] - pos[gp + 1];
          const pdz = pos[p + 2] - pos[gp + 2];
          const pLen = Math.sqrt(pdx * pdx + pdy * pdy + pdz * pdz);
          if (pLen > EPSILON) {
            clampSegmentToCone(pos, p, c, pdx / pLen, pdy / pLen, pdz / pLen, cosMax, sinMax, effectiveSegLen);
          }
        }
      }

      // Triangle-inequality reachability tether clamp from both pinned ends guarantees
      // zero runaway stretch even under 100 m/s gusts + landing drop impulses.
      for (let i = 1; i < n - 1; i++) {
        const k = i * 3;
        const maxFromStart = i * effectiveSegLen;
        let sx = pos[k] - _spx;
        let sy = pos[k + 1] - _spy;
        let sz = pos[k + 2] - _spz;
        const sDistSq = sx * sx + sy * sy + sz * sz;
        if (sDistSq > maxFromStart * maxFromStart) {
          const sc = maxFromStart / Math.sqrt(sDistSq);
          pos[k] = _spx + sx * sc;
          pos[k + 1] = _spy + sy * sc;
          pos[k + 2] = _spz + sz * sc;
        }
        const maxFromEnd = (n - 1 - i) * effectiveSegLen;
        sx = pos[k] - _epx;
        sy = pos[k + 1] - _epy;
        sz = pos[k + 2] - _epz;
        const eDistSq = sx * sx + sy * sy + sz * sz;
        if (eDistSq > maxFromEnd * maxFromEnd) {
          const sc = maxFromEnd / Math.sqrt(eDistSq);
          pos[k] = _epx + sx * sc;
          pos[k + 1] = _epy + sy * sc;
          pos[k + 2] = _epz + sz * sc;
        }
      }

      // Body-capsule & backpack-AABB push-out before reaching solve on final pass (keeps distance exact when clear).
      if (_capValid) {
        for (let i = 1; i <= lastFree; i++) {
          pushNodeOutOfScratchCapsule(pos, i * 3, cfg.capsuleMargin);
        }
      }
      if (_boxValid) {
        const boxMargin = Math.min(cfg.capsuleMargin, 0.008);
        for (let i = 1; i <= lastFree; i++) {
          pushNodeOutOfScratchBox(pos, i * 3, boxMargin);
        }
      }

      // Symmetric FABRIK pass: forward reach from start pin, then backward reach from end pin.
      pos[0] = _spx; pos[1] = _spy; pos[2] = _spz;
      for (let i = 0; i < n - 1; i++) {
        solveDistancePair(pos, i * 3, (i + 1) * 3, 0, 1, effectiveSegLen, maxAllowedSegLen);
      }
      pos[endK] = _epx; pos[endK + 1] = _epy; pos[endK + 2] = _epz;
      for (let i = n - 2; i >= 0; i--) {
        solveDistancePair(pos, i * 3, (i + 1) * 3, 1, 0, effectiveSegLen, maxAllowedSegLen);
      }
    } else {
      // Forward distance constraint sweep.
      for (let i = 0; i < n - 1; i++) {
        solveDistancePair(pos, i * 3, (i + 1) * 3, 0, 1, effectiveSegLen, maxAllowedSegLen);
      }

      // Joint cone angle clamp (prevents folding/kinking under extreme gusts or impulses).
      clampSegmentToCone(pos, 0, 3, _restDirX, _restDirY, _restDirZ, cosMax, sinMax, effectiveSegLen);
      for (let i = 2; i < n; i++) {
        const gp = (i - 2) * 3;
        const p = (i - 1) * 3;
        const c = i * 3;
        const pdx = pos[p] - pos[gp];
        const pdy = pos[p + 1] - pos[gp + 1];
        const pdz = pos[p + 2] - pos[gp + 2];
        const pLen = Math.sqrt(pdx * pdx + pdy * pdy + pdz * pdz);
        if (pLen > EPSILON) {
          clampSegmentToCone(pos, p, c, pdx / pLen, pdy / pLen, pdz / pLen, cosMax, sinMax, effectiveSegLen);
        }
      }

      // Body-capsule, backpack-AABB, & floor-plane push-out (keeps antenna, scarf, and straps outside body & ground).
      const isScarf = chain.name === 'scarfTether';
      const boxMargin = isScarf ? 0.042 : Math.min(cfg.capsuleMargin, 0.008);
      if (_capValid) {
        for (let i = 1; i <= lastFree; i++) {
          pushNodeOutOfScratchCapsule(pos, i * 3, cfg.capsuleMargin);
        }
      }
      if (_boxValid) {
        for (let i = 1; i <= lastFree; i++) {
          const mI = isScarf ? 0.008 + 0.020 * ((i - 1) / Math.max(1, n - 2)) : boxMargin;
          pushNodeOutOfScratchBox(pos, i * 3, mI, isScarf);
          if (isScarf) {
            const k = i * 3;
            const py = pos[k + 1];
            const pz = pos[k + 2];
            if (py > 0.08 && py < _boxMaxY + 0.05 && pz > _boxMinZ - 0.08) {
              const flankMinX = pz < _boxMaxZ + 0.06 ? _boxMaxX + 0.036 : 0.165;
              if (pos[k] < flankMinX) {
                pos[k] += (flankMinX - pos[k]) * 0.65;
              }
            }
          }
        }
      }
      if (_floorValid && isScarf) {
        for (let i = 1; i <= lastFree; i++) {
          const k = i * 3;
          const dFloor = pos[k] * _ux + pos[k + 1] * _uy + pos[k + 2] * _uz;
          if (dFloor < _floorOffset) {
            const lift = _floorOffset - dFloor;
            pos[k] += _ux * lift;
            pos[k + 1] += _uy * lift;
            pos[k + 2] += _uz * lift;
          }
        }
      }
    }
  }

  // Final exact endpoint pinning + residual distribution (dual-pinned) or forward projection (single-pinned).
  const isScarfFinal = chain.name === 'scarfTether';
  const finalBoxMargin = Math.min(cfg.capsuleMargin, 0.008);
  if (chain.dualPinned) {
    // Distribute tiny residual from last backward FABRIK pass linearly so both pins are exact
    // while segment lengths stay tightly conserved.
    const rxErr = _spx - pos[0];
    const ryErr = _spy - pos[1];
    const rzErr = _spz - pos[2];
    const invSpan = 1 / (n - 1);
    for (let i = 1; i < n - 1; i++) {
      const w = 1 - i * invSpan;
      const k = i * 3;
      pos[k] += rxErr * w;
      pos[k + 1] += ryErr * w;
      pos[k + 2] += rzErr * w;
    }
    pos[0] = _spx; pos[1] = _spy; pos[2] = _spz;
    pos[endK] = _epx; pos[endK + 1] = _epy; pos[endK + 2] = _epz;

    if (_capValid) {
      for (let i = 1; i <= lastFree; i++) {
        pushNodeOutOfScratchCapsule(pos, i * 3, cfg.capsuleMargin);
      }
    }
    if (_boxValid) {
      for (let i = 1; i <= lastFree; i++) {
        pushNodeOutOfScratchBox(pos, i * 3, finalBoxMargin);
      }
    }
  } else {
    pos[0] = _spx; pos[1] = _spy; pos[2] = _spz;
    for (let i = 0; i < n - 1; i++) {
      const pIdx = i * 3;
      const cIdx = (i + 1) * 3;
      const nodeBoxMargin = isScarfFinal ? 0.008 + 0.020 * (i / Math.max(1, n - 2)) : finalBoxMargin;
      solveDistancePair(pos, pIdx, cIdx, 0, 1, effectiveSegLen, maxAllowedSegLen);
      if (_capValid) {
        pushNodeOutOfScratchCapsule(pos, cIdx, cfg.capsuleMargin);
      }
      if (_boxValid) {
        if (isScarfFinal) {
          const py = pos[cIdx + 1];
          const pz = pos[cIdx + 2];
          if (py > 0.08 && py < _boxMaxY + 0.05 && pz > _boxMinZ - 0.08) {
            const flankMinX = pz < _boxMaxZ + 0.06 ? _boxMaxX + 0.036 : 0.165;
            if (pos[cIdx] < flankMinX) {
              pos[cIdx] = flankMinX;
              solveDistancePair(pos, pIdx, cIdx, 0, 1, effectiveSegLen, maxAllowedSegLen);
            }
          }
        }
        if (pushNodeOutOfScratchBox(pos, cIdx, nodeBoxMargin, isScarfFinal)) {
          const axis = _lastPushAxis;
          const face = _lastPushFace;
          projectNodeOutsideBoxTangent(pos, pIdx, cIdx, effectiveSegLen, axis, face, nodeBoxMargin);
          if (_capValid) {
            pushNodeOutOfScratchCapsule(pos, cIdx, cfg.capsuleMargin);
          }
          // Re-guarantee zero AABB penetration if capsule push moved node toward the box.
          pushNodeOutOfScratchBox(pos, cIdx, nodeBoxMargin, isScarfFinal);
        }
        if (isScarfFinal) {
          const mx = 0.5 * (pos[pIdx] + pos[cIdx]);
          const my = 0.5 * (pos[pIdx + 1] + pos[cIdx + 1]);
          const mz = 0.5 * (pos[pIdx + 2] + pos[cIdx + 2]);
          if (mx > _boxMinX && mx < _boxMaxX && my > _boxMinY && my < _boxMaxY && mz > _boxMinZ && mz < _boxMaxZ) {
            pos[cIdx] = Math.max(pos[cIdx], _boxMaxX + Math.max(nodeBoxMargin, 0.032));
            solveDistancePair(pos, pIdx, cIdx, 0, 1, effectiveSegLen, maxAllowedSegLen);
          }
        }
      }
      if (_floorValid && isScarfFinal) {
        const dFloor = pos[cIdx] * _ux + pos[cIdx + 1] * _uy + pos[cIdx + 2] * _uz;
        if (dFloor < _floorOffset) {
          const lift = _floorOffset - dFloor;
          pos[cIdx] += _ux * lift;
          pos[cIdx + 1] += _uy * lift;
          pos[cIdx + 2] += _uz * lift;
          // Project radially onto exact segment sphere above floor when reachable
          const dx = pos[cIdx] - pos[pIdx];
          const dy = pos[cIdx + 1] - pos[pIdx + 1];
          const dz = pos[cIdx + 2] - pos[pIdx + 2];
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist > effectiveSegLen && dist > EPSILON) {
            const pFloor = pos[pIdx] * _ux + pos[pIdx + 1] * _uy + pos[pIdx + 2] * _uz;
            const hDiff = _floorOffset - pFloor;
            if (Math.abs(hDiff) <= effectiveSegLen) {
              const tx = dx - _ux * (dx * _ux + dy * _uy + dz * _uz);
              const ty = dy - _uy * (dx * _ux + dy * _uy + dz * _uz);
              const tz = dz - _uz * (dx * _ux + dy * _uy + dz * _uz);
              const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
              const targetT = Math.sqrt(Math.max(0, effectiveSegLen * effectiveSegLen - hDiff * hDiff));
              if (tLen > EPSILON) {
                const s = targetT / tLen;
                pos[cIdx] = pos[pIdx] + _ux * hDiff + tx * s;
                pos[cIdx + 1] = pos[pIdx + 1] + _uy * hDiff + ty * s;
                pos[cIdx + 2] = pos[pIdx + 2] + _uz * hDiff + tz * s;
              }
            }
          }
          if (_boxValid) pushNodeOutOfScratchBox(pos, cIdx, nodeBoxMargin, isScarfFinal);
        }
      }
    }
  }

  // Final safety net: guarantee strictly finite coordinates even under hostile caller state.
  if (!isChainFinite(chain)) {
    writeRestPose(chain);
  }
}

export function stepPilotSecondaryPhysics(
  state: PilotSecondaryState,
  input: PilotSecondaryInput,
  dt: number
): void {
  if (!Number.isFinite(dt) || dt <= 0) {
    // Still honor exact endpoint anchors on dt=0/invalid if initialized, without advancing time.
    if (!state.initialized) {
      resetPilotSecondaryState(state, input.anchors, input.right, input.up, input.forward);
    }
    return;
  }

  if (!state.initialized) {
    resetPilotSecondaryState(state, input.anchors, input.right, input.up, input.forward);
  }

  setBasis(input.right, input.up, input.forward);
  loadCapsule(input.bodyCapsule);
  loadBackpackBox(
    input.backpackBox !== undefined
      ? input.backpackBox
      : input.bodyCapsule
        ? DEFAULT_PILOT_BACKPACK_AABB
        : null
  );
  if (input.floorOffset !== undefined && input.floorOffset !== null && Number.isFinite(input.floorOffset)) {
    _floorValid = true;
    _floorOffset = input.floorOffset;
  } else {
    _floorValid = false;
    _floorOffset = 0;
  }

  const clampedDt = clamp(dt, 0, MAX_FRAME_DT_SEC);
  const substeps = clamp(Math.ceil(clampedDt / MAX_SUBSTEP_DT_SEC), 1, MAX_SUBSTEPS_PER_STEP);
  const subDt = clampedDt / substeps;

  _wx = finiteOr(input.wind?.x, 0);
  _wy = finiteOr(input.wind?.y, 0);
  _wz = finiteOr(input.wind?.z, 0);
  _vx = finiteOr(input.velocity?.x, 0);
  _vy = finiteOr(input.velocity?.y, 0);
  _vz = finiteOr(input.velocity?.z, 0);
  _ax = finiteOr(input.acceleration?.x, 0);
  _ay = finiteOr(input.acceleration?.y, 0);
  _az = finiteOr(input.acceleration?.z, 0);

  const gravity = clamp(
    finiteOr(input.surfaceGravity, DEFAULT_SURFACE_GRAVITY),
    MIN_SAFE_GRAVITY,
    MAX_SAFE_GRAVITY
  );
  const airDensity = clamp(
    finiteOr(input.airDensity, DEFAULT_AIR_DENSITY),
    0,
    4.0
  );
  const rawSpeed = input.speed !== undefined
    ? finiteOr(input.speed, 0)
    : Math.sqrt(_vx * _vx + _vy * _vy + _vz * _vz);
  const speedNorm = clamp(Math.abs(rawSpeed) / 12.0, 0, 2.0);
  const flowRatio = clamp(finiteOr(input.flowRatio, 0), 0, 1);
  const landingImpulse = clamp(
    Math.max(0, finiteOr(input.landingDropImpulse, 0)),
    0,
    MAX_LANDING_IMPULSE_MS
  );
  const inertiaScale = input.frameMode === 'world' ? 0.25 : 1.0;

  const anchors = input.anchors;
  let prevSubDt = state.prevDt > 1e-6 ? state.prevDt : subDt;

  for (let s = 0; s < substeps; s++) {
    state.simTime += subDt;
    const impulseThisSubstep = s === 0 ? landingImpulse : 0;

    sanitizeVec3IntoStart(anchors?.antenna, DEFAULT_PILOT_ANCHORS.antenna);
    stepSingleChainSubstep(
      state.antenna, subDt, prevSubDt, state.simTime,
      gravity, airDensity, flowRatio, speedNorm, inertiaScale, impulseThisSubstep
    );

    sanitizeVec3IntoStart(anchors?.scarfTether, DEFAULT_PILOT_ANCHORS.scarfTether);
    stepSingleChainSubstep(
      state.scarfTether, subDt, prevSubDt, state.simTime,
      gravity, airDensity, flowRatio, speedNorm, inertiaScale, impulseThisSubstep
    );

    sanitizeVec3IntoStart(anchors?.strapL, DEFAULT_PILOT_ANCHORS.strapL);
    stepSingleChainSubstep(
      state.strapL, subDt, prevSubDt, state.simTime,
      gravity, airDensity, flowRatio, speedNorm, inertiaScale, impulseThisSubstep
    );

    sanitizeVec3IntoStart(anchors?.strapR, DEFAULT_PILOT_ANCHORS.strapR);
    stepSingleChainSubstep(
      state.strapR, subDt, prevSubDt, state.simTime,
      gravity, airDensity, flowRatio, speedNorm, inertiaScale, impulseThisSubstep
    );

    sanitizeVec3IntoStart(anchors?.o2HoseStart, DEFAULT_PILOT_ANCHORS.o2HoseStart);
    sanitizeVec3IntoEnd(anchors?.o2HoseEnd, DEFAULT_PILOT_ANCHORS.o2HoseEnd);
    stepSingleChainSubstep(
      state.o2Hose, subDt, prevSubDt, state.simTime,
      gravity, airDensity, flowRatio, speedNorm, inertiaScale, impulseThisSubstep
    );

    prevSubDt = subDt;
  }

  state.prevDt = subDt;
}

export function readChainNode(chain: VerletChainState, index: number, out: Vec3): Vec3 {
  const i = clamp(Math.floor(index), 0, chain.nodeCount - 1) * 3;
  out.x = chain.positions[i];
  out.y = chain.positions[i + 1];
  out.z = chain.positions[i + 2];
  return out;
}

export function computeChainMaxSegmentError(chain: VerletChainState): number {
  const pos = chain.positions;
  const n = chain.nodeCount;
  const target = chain.segmentLength;
  let maxErr = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = i * 3;
    const b = a + 3;
    const dx = pos[b] - pos[a];
    const dy = pos[b + 1] - pos[a + 1];
    const dz = pos[b + 2] - pos[a + 2];
    const err = Math.abs(Math.sqrt(dx * dx + dy * dy + dz * dz) - target);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

export function computeChainTotalLength(chain: VerletChainState): number {
  const pos = chain.positions;
  const n = chain.nodeCount;
  let sum = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = i * 3;
    const b = a + 3;
    const dx = pos[b] - pos[a];
    const dy = pos[b + 1] - pos[a + 1];
    const dz = pos[b + 2] - pos[a + 2];
    sum += Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  return sum;
}

/**
 * Vertical droop (m): for single-pinned chains, rootY - tipY;
 * for dual-pinned chains, maximum vertical drop of interior nodes below the
 * straight chord line connecting the two endpoints (equals classic catenary sag
 * when endpoints are level, and stays accurate for sloped chest-to-chin hoses).
 */
export function computeChainSag(chain: VerletChainState): number {
  const pos = chain.positions;
  const n = chain.nodeCount;
  if (chain.dualPinned) {
    if (n <= 2) return 0;
    const y0 = pos[1];
    const yEnd = pos[(n - 1) * 3 + 1];
    const invSpan = 1 / (n - 1);
    let maxDrop = -Infinity;
    for (let i = 1; i < n - 1; i++) {
      const chordY = y0 + (yEnd - y0) * (i * invSpan);
      const drop = chordY - pos[i * 3 + 1];
      if (drop > maxDrop) maxDrop = drop;
    }
    return maxDrop;
  }
  return pos[1] - pos[(n - 1) * 3 + 1];
}
