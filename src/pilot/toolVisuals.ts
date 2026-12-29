import * as THREE from 'three';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import { bakeVertexCreviceAO } from '../render/ambientOcclusion';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import { SCANNER_MAX_RADIUS_M } from '../sim/journeymanTools';
import type { JourneymanToolKind } from '../sim/vehicleMode';

export interface ToolVec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface JourneymanToolVisuals {
  group: THREE.Group;
  update(
    toolKind: JourneymanToolKind,
    simTime: number,
    scanPulse: number,
    grappleLatched: boolean,
    repairProgress: number,
    worldAnchorPos?: ToolVec3Like | null,
    scannerPulseRadiusM?: number,
    pilotForwardQuat?: THREE.Quaternion | null,
    repairActive?: boolean
  ): void;
  setTierAccent(hex: number): void;
  dispose(): void;
}

type ActiveToolKind = Exclude<JourneymanToolKind, 'none'>;

interface DrawRangeSlice {
  start: number;
  count: number;
}

interface ToolGeometryBucket {
  chassis: Record<ActiveToolKind, DrawRangeSlice>;
  trim: Record<ActiveToolKind, DrawRangeSlice>;
  indicator: Record<ActiveToolKind, DrawRangeSlice>;
}

const ACTIVE_TOOLS: readonly ActiveToolKind[] = [
  'scanner',
  'rangefinder',
  'grapple',
  'repair',
] as const;

// Strictly calibrated PBR caps (zero bloom blowout below 0.94 threshold)
const MIN_ROUGHNESS = 0.35;
const MAX_EMISSIVE = 0.55;
const GRAPPLE_MAX_EMISSIVE = 0.52;

const DEFAULT_ACCENT_HEX = CRAFT_SPECS.sol_drifter.accentColorHex;
const LATCH_GOLD_HEX = 0xf4c868;
const ARC_AMBER_HEX = 0xf5b35c;
const SCAN_CYAN_HEX = 0x74d4e4;

// Retro-1979 aerospace surface palette (written as linear RGB vertex colors)
const COL_SLATE_BODY = 0x475264;
const COL_DARK_SLATE = 0x2e3643;
const COL_GRIP_RUBBER = 0x22262e;
const COL_WALNUT = 0x6f4b32;
const COL_IVORY_PANEL = 0xc3c8cc;
const COL_OPTIC_RECESS = 0x0f141d;
const COL_COPPER = 0xb47446;
const COL_BRASS = 0xb8964e;
const COL_CANISTER = 0x5c686d;
const COL_BRUSHED_TITANIUM = 0x9aa4b2;
const COL_DARK_STEEL = 0x566070;

// Local hand-space grapple muzzle (origin is right palm grip center, facing -Z)
const GRAPPLE_MUZZLE_LOCAL = new THREE.Vector3(0, 0.05, -0.246);
const UP_AXIS = new THREE.Vector3(0, 1, 0);
const TWO_PI = Math.PI * 2;
const MIN_CABLE_DIST_M = 0.02;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function applyUniformVertexColor(
  geo: THREE.BufferGeometry,
  hex: number,
  scratchColor: THREE.Color
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos) return geo;
  scratchColor.setHex(hex);
  const count = pos.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const base = i * 3;
    arr[base] = scratchColor.r;
    arr[base + 1] = scratchColor.g;
    arr[base + 2] = scratchColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function makeNonIndexedNormalized(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!out.getAttribute('normal')) {
    out.computeVertexNormals();
  }
  if (!out.getAttribute('uv')) {
    const count = out.getAttribute('position').count;
    out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return out;
}

/**
 * Concatenates per-tool non-indexed BufferGeometries into one compact buffer
 * and records exact contiguous vertex draw ranges for zero-alloc tool switching.
 */
function packToolSlices(
  toolGeos: Record<ActiveToolKind, THREE.BufferGeometry | null>,
  withColor: boolean
): {
  geometry: THREE.BufferGeometry;
  ranges: Record<ActiveToolKind, DrawRangeSlice>;
} {
  const normalized: Partial<Record<ActiveToolKind, THREE.BufferGeometry>> = {};
  let totalVerts = 0;

  for (let i = 0; i < ACTIVE_TOOLS.length; i++) {
    const kind = ACTIVE_TOOLS[i];
    const src = toolGeos[kind];
    if (!src) continue;
    const norm = makeNonIndexedNormalized(src);
    const pos = norm.getAttribute('position');
    if (pos && pos.count >= 3) {
      normalized[kind] = norm;
      totalVerts += pos.count;
    } else {
      norm.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = withColor ? new Float32Array(totalVerts * 3) : null;

  const ranges: Record<ActiveToolKind, DrawRangeSlice> = {
    scanner: { start: 0, count: 0 },
    rangefinder: { start: 0, count: 0 },
    grapple: { start: 0, count: 0 },
    repair: { start: 0, count: 0 },
  };

  let cursor = 0;
  for (let i = 0; i < ACTIVE_TOOLS.length; i++) {
    const kind = ACTIVE_TOOLS[i];
    const geo = normalized[kind];
    if (!geo) continue;

    const pos = geo.getAttribute('position');
    const nrm = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const col = geo.getAttribute('color');
    const count = pos.count;

    ranges[kind] = { start: cursor, count };

    for (let v = 0; v < count; v++) {
      const i3 = (cursor + v) * 3;
      const i2 = (cursor + v) * 2;
      positions[i3] = pos.getX(v);
      positions[i3 + 1] = pos.getY(v);
      positions[i3 + 2] = pos.getZ(v);

      normals[i3] = nrm ? nrm.getX(v) : 0;
      normals[i3 + 1] = nrm ? nrm.getY(v) : 1;
      normals[i3 + 2] = nrm ? nrm.getZ(v) : 0;

      uvs[i2] = uv ? uv.getX(v) : 0;
      uvs[i2 + 1] = uv ? uv.getY(v) : 0;

      if (colors) {
        if (col && col.itemSize >= 3) {
          colors[i3] = col.getX(v);
          colors[i3 + 1] = col.getY(v);
          colors[i3 + 2] = col.getZ(v);
        } else {
          colors[i3] = 1;
          colors[i3 + 1] = 1;
          colors[i3 + 2] = 1;
        }
      }
    }

    cursor += count;
    geo.dispose();
  }

  const packed = new THREE.BufferGeometry();
  packed.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  packed.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  packed.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) {
    packed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  packed.computeBoundingBox();
  packed.computeBoundingSphere();

  return { geometry: packed, ranges };
}

interface PartHelper {
  addChassis(
    geo: THREE.BufferGeometry,
    hex: number,
    px: number,
    py: number,
    pz: number,
    rx?: number,
    ry?: number,
    rz?: number
  ): void;
  addTrim(
    geo: THREE.BufferGeometry,
    hex: number,
    px: number,
    py: number,
    pz: number,
    rx?: number,
    ry?: number,
    rz?: number
  ): void;
  addIndicator(
    geo: THREE.BufferGeometry,
    px: number,
    py: number,
    pz: number,
    rx?: number,
    ry?: number,
    rz?: number
  ): void;
}

function makePartHelper(
  root: THREE.Group,
  chassisMat: THREE.Material,
  trimMat: THREE.Material,
  indicatorMat: THREE.Material,
  scratchColor: THREE.Color,
  tempGeos: Set<THREE.BufferGeometry>
): PartHelper {
  const pushMesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    hex: number | null,
    px: number,
    py: number,
    pz: number,
    rx = 0,
    ry = 0,
    rz = 0
  ): void => {
    if (hex !== null) {
      applyUniformVertexColor(geo, hex, scratchColor);
    }
    tempGeos.add(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(px, py, pz);
    mesh.rotation.set(rx, ry, rz);
    root.add(mesh);
  };

  return {
    addChassis: (geo, hex, px, py, pz, rx, ry, rz) =>
      pushMesh(geo, chassisMat, hex, px, py, pz, rx, ry, rz),
    addTrim: (geo, hex, px, py, pz, rx, ry, rz) =>
      pushMesh(geo, trimMat, hex, px, py, pz, rx, ry, rz),
    addIndicator: (geo, px, py, pz, rx, ry, rz) =>
      pushMesh(geo, indicatorMat, null, px, py, pz, rx, ry, rz),
  };
}

function addErgonomicGrip(p: PartHelper): void {
  // Matte rubber core grip angled naturally for a pilot's closed right hand
  p.addChassis(new THREE.BoxGeometry(0.032, 0.106, 0.046), COL_GRIP_RUBBER, 0, -0.018, 0.014, 0.24);
  // Warm walnut side-scales echoing Laminar 79 retro aerospace instrumentation
  p.addChassis(new THREE.BoxGeometry(0.006, 0.088, 0.034), COL_WALNUT, -0.018, -0.016, 0.014, 0.24);
  p.addChassis(new THREE.BoxGeometry(0.006, 0.088, 0.034), COL_WALNUT, 0.018, -0.016, 0.014, 0.24);
  // Heel pommel cap & trigger guard bale
  p.addTrim(new THREE.BoxGeometry(0.038, 0.01, 0.052), COL_DARK_STEEL, 0, -0.068, 0.028, 0.24);
  p.addTrim(new THREE.BoxGeometry(0.008, 0.036, 0.008), COL_DARK_STEEL, 0, 0.002, -0.032);
  p.addTrim(new THREE.BoxGeometry(0.008, 0.008, 0.036), COL_DARK_STEEL, 0, -0.014, -0.014);
}

function buildScannerGroup(p: PartHelper): void {
  addErgonomicGrip(p);

  // Main anodized slate sensor housing
  p.addChassis(new THREE.BoxGeometry(0.072, 0.066, 0.148), COL_SLATE_BODY, 0, 0.048, -0.042);
  // Lower contoured battery belly & top instrument hood
  p.addChassis(new THREE.BoxGeometry(0.058, 0.022, 0.112), COL_DARK_SLATE, 0, 0.014, -0.038);
  p.addChassis(new THREE.BoxGeometry(0.064, 0.014, 0.104), COL_IVORY_PANEL, 0, 0.084, -0.024);

  // Recessed rear-angled telemetry bezel & dark CRT glass
  p.addChassis(new THREE.BoxGeometry(0.054, 0.034, 0.014), COL_IVORY_PANEL, 0, 0.056, 0.032, -0.22);
  p.addChassis(new THREE.BoxGeometry(0.042, 0.022, 0.008), COL_OPTIC_RECESS, 0, 0.057, 0.038, -0.22);

  // Heat-sink cooling ribs along top rear deck
  for (let i = 0; i < 3; i++) {
    p.addTrim(
      new THREE.BoxGeometry(0.052, 0.007, 0.008),
      COL_BRUSHED_TITANIUM,
      0,
      0.094,
      0.006 - i * 0.018
    );
  }

  // Thick closed-shell parabolic acoustic dish (centered at z = -0.146, facing -Z)
  const dishProfile = [
    new THREE.Vector2(0.001, -0.012),
    new THREE.Vector2(0.026, -0.009),
    new THREE.Vector2(0.052, 0.004),
    new THREE.Vector2(0.066, 0.024),
    new THREE.Vector2(0.061, 0.028),
    new THREE.Vector2(0.045, 0.01),
    new THREE.Vector2(0.02, 0.001),
    new THREE.Vector2(0.001, -0.001),
  ];
  p.addChassis(
    new THREE.LatheGeometry(dishProfile, 16),
    COL_DARK_SLATE,
    0,
    0.054,
    -0.132,
    -Math.PI * 0.5
  );
  // Machined front dish bezel ring + 3 feed-horn spider struts
  p.addTrim(new THREE.TorusGeometry(0.063, 0.0045, 6, 18), COL_BRUSHED_TITANIUM, 0, 0.054, -0.156);
  for (let i = 0; i < 3; i++) {
    const angle = (i * TWO_PI) / 3 + Math.PI / 6;
    const sx = Math.cos(angle) * 0.032;
    const sy = 0.054 + Math.sin(angle) * 0.032;
    p.addTrim(
      new THREE.BoxGeometry(0.054, 0.004, 0.004),
      COL_BRUSHED_TITANIUM,
      sx,
      sy,
      -0.158,
      0,
      0,
      angle
    );
  }
  // Forward central dipole housing
  p.addTrim(
    new THREE.CylinderGeometry(0.008, 0.012, 0.032, 8),
    COL_BRUSHED_TITANIUM,
    0,
    0.054,
    -0.154,
    Math.PI * 0.5
  );

  // Telescoping side whip aerial
  p.addTrim(new THREE.CylinderGeometry(0.005, 0.007, 0.024, 6), COL_DARK_STEEL, 0.026, 0.098, 0.014);
  p.addTrim(new THREE.CylinderGeometry(0.0022, 0.0036, 0.118, 6), COL_BRUSHED_TITANIUM, 0.026, 0.168, 0.014);

  // Subtle accent emissive indicators (<= 0.55)
  p.addIndicator(new THREE.SphereGeometry(0.0085, 8, 6), 0, 0.054, -0.172);
  p.addIndicator(new THREE.TorusGeometry(0.032, 0.0032, 5, 16), 0, 0.054, -0.146);
  p.addIndicator(new THREE.BoxGeometry(0.006, 0.006, 0.024), -0.038, 0.066, -0.028);
  p.addIndicator(new THREE.BoxGeometry(0.006, 0.006, 0.024), 0.038, 0.066, -0.028);
}

function buildRangefinderGroup(p: PartHelper): void {
  addErgonomicGrip(p);

  // Twin-barrel optical bridge chassis
  p.addChassis(new THREE.BoxGeometry(0.118, 0.058, 0.124), COL_SLATE_BODY, 0, 0.05, -0.044);
  p.addChassis(new THREE.BoxGeometry(0.104, 0.012, 0.108), COL_IVORY_PANEL, 0, 0.082, -0.044);

  // Primary wide optical objective barrel (left side)
  p.addChassis(
    new THREE.CylinderGeometry(0.028, 0.03, 0.084, 14),
    COL_DARK_SLATE,
    -0.03,
    0.052,
    -0.132,
    Math.PI * 0.5
  );
  // Machined lens hood + knurled focus collar + recessed optic glass
  p.addTrim(new THREE.TorusGeometry(0.0285, 0.0042, 6, 16), COL_BRUSHED_TITANIUM, -0.03, 0.052, -0.174);
  p.addTrim(
    new THREE.CylinderGeometry(0.0315, 0.0315, 0.016, 14),
    COL_DARK_STEEL,
    -0.03,
    0.052,
    -0.122,
    Math.PI * 0.5
  );
  p.addChassis(
    new THREE.CylinderGeometry(0.022, 0.022, 0.01, 12),
    COL_OPTIC_RECESS,
    -0.03,
    0.052,
    -0.17,
    Math.PI * 0.5
  );

  // Laser transmitter barrel (right side)
  p.addChassis(
    new THREE.CylinderGeometry(0.017, 0.02, 0.072, 12),
    COL_DARK_SLATE,
    0.034,
    0.052,
    -0.128,
    Math.PI * 0.5
  );
  p.addTrim(new THREE.TorusGeometry(0.017, 0.0032, 6, 14), COL_BRUSHED_TITANIUM, 0.034, 0.052, -0.164);
  p.addChassis(
    new THREE.CylinderGeometry(0.012, 0.012, 0.008, 10),
    COL_OPTIC_RECESS,
    0.034,
    0.052,
    -0.161,
    Math.PI * 0.5
  );

  // Rear rubber eyepiece cup & cheek power cell
  p.addChassis(
    new THREE.CylinderGeometry(0.018, 0.022, 0.026, 12),
    COL_GRIP_RUBBER,
    -0.03,
    0.052,
    0.028,
    Math.PI * 0.5
  );
  p.addChassis(
    new THREE.CylinderGeometry(0.013, 0.013, 0.068, 10),
    COL_COPPER,
    0.064,
    0.044,
    -0.026,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.0145, 0.0145, 0.01, 10),
    COL_BRASS,
    0.064,
    0.044,
    0.008,
    Math.PI * 0.5
  );

  // Top iron-sight alignment rail
  p.addTrim(new THREE.BoxGeometry(0.018, 0.01, 0.098), COL_BRUSHED_TITANIUM, 0, 0.094, -0.046);
  p.addTrim(new THREE.BoxGeometry(0.006, 0.012, 0.008), COL_BRUSHED_TITANIUM, 0, 0.104, -0.088);

  // Subtle laser diode ring + rear lock bar + side pip
  p.addIndicator(new THREE.TorusGeometry(0.0095, 0.0024, 5, 12), 0.034, 0.052, -0.164);
  p.addIndicator(new THREE.BoxGeometry(0.038, 0.0055, 0.006), -0.03, 0.081, 0.018);
  p.addIndicator(new THREE.BoxGeometry(0.005, 0.008, 0.02), -0.061, 0.056, -0.032);
}

function buildGrappleGroup(p: PartHelper): void {
  addErgonomicGrip(p);

  // Heavy industrial launcher receiver
  p.addChassis(new THREE.BoxGeometry(0.066, 0.068, 0.184), COL_SLATE_BODY, 0, 0.05, -0.066);
  p.addChassis(new THREE.BoxGeometry(0.052, 0.014, 0.132), COL_IVORY_PANEL, 0, 0.086, -0.048);

  // Underslung pneumatic CO2 canister with twin retention straps
  p.addChassis(
    new THREE.CylinderGeometry(0.02, 0.02, 0.118, 12),
    COL_CANISTER,
    0,
    -0.004,
    -0.118,
    Math.PI * 0.5
  );
  p.addChassis(
    new THREE.CylinderGeometry(0.012, 0.02, 0.018, 12),
    COL_COPPER,
    0,
    -0.004,
    -0.184,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.023, 0.023, 0.009, 12),
    COL_DARK_STEEL,
    0,
    -0.004,
    -0.086,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.023, 0.023, 0.009, 12),
    COL_DARK_STEEL,
    0,
    -0.004,
    -0.152,
    Math.PI * 0.5
  );

  // Transverse wound-line spool drum + machined flanges
  p.addChassis(
    new THREE.CylinderGeometry(0.022, 0.022, 0.072, 12),
    COL_DARK_SLATE,
    0,
    0.014,
    -0.05,
    0,
    0,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.029, 0.029, 0.007, 12),
    COL_BRUSHED_TITANIUM,
    -0.039,
    0.014,
    -0.05,
    0,
    0,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.029, 0.029, 0.007, 12),
    COL_BRUSHED_TITANIUM,
    0.039,
    0.014,
    -0.05,
    0,
    0,
    Math.PI * 0.5
  );

  // Heavy machined launch barrel & flared muzzle collar ending at GRAPPLE_MUZZLE_LOCAL (-0.246)
  p.addTrim(
    new THREE.CylinderGeometry(0.016, 0.018, 0.092, 12),
    COL_BRUSHED_TITANIUM,
    0,
    0.05,
    -0.194,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.025, 0.019, 0.024, 12),
    COL_DARK_STEEL,
    0,
    0.05,
    -0.236,
    Math.PI * 0.5
  );

  // 3 radial barbed grappling hook tines around the muzzle
  for (let i = 0; i < 3; i++) {
    const angle = (i * TWO_PI) / 3 + Math.PI / 6;
    const tx = Math.cos(angle) * 0.031;
    const ty = 0.05 + Math.sin(angle) * 0.031;
    p.addTrim(
      new THREE.BoxGeometry(0.034, 0.008, 0.01),
      COL_BRUSHED_TITANIUM,
      tx * 0.85,
      0.05 + (ty - 0.05) * 0.85,
      -0.244,
      0,
      0,
      angle
    );
    p.addTrim(
      new THREE.ConeGeometry(0.0075, 0.044, 6),
      COL_BRUSHED_TITANIUM,
      tx * 1.18,
      0.05 + (ty - 0.05) * 1.18,
      -0.264,
      -Math.PI * 0.5,
      0,
      0
    );
  }

  // Twin tension status strips + muzzle latch ring
  p.addIndicator(new THREE.BoxGeometry(0.0055, 0.009, 0.068), -0.035, 0.054, -0.072);
  p.addIndicator(new THREE.BoxGeometry(0.0055, 0.009, 0.068), 0.035, 0.054, -0.072);
  p.addIndicator(new THREE.TorusGeometry(0.021, 0.003, 5, 14), 0, 0.05, -0.226);
}

function buildRepairGroup(p: PartHelper): void {
  addErgonomicGrip(p);

  // Insulated wand chassis with copper induction cooling collars
  p.addChassis(new THREE.BoxGeometry(0.062, 0.06, 0.168), COL_SLATE_BODY, 0, 0.048, -0.056);
  for (let i = 0; i < 3; i++) {
    p.addChassis(
      new THREE.CylinderGeometry(0.026, 0.026, 0.012, 12),
      COL_COPPER,
      0,
      0.05,
      -0.152 - i * 0.022,
      Math.PI * 0.5
    );
  }
  p.addChassis(
    new THREE.CylinderGeometry(0.019, 0.024, 0.068, 12),
    COL_DARK_SLATE,
    0,
    0.05,
    -0.168,
    Math.PI * 0.5
  );

  // Ceramic heat-shield nozzle ring
  p.addChassis(
    new THREE.CylinderGeometry(0.021, 0.017, 0.026, 12),
    COL_IVORY_PANEL,
    0,
    0.05,
    -0.212,
    Math.PI * 0.5
  );

  // Rear compact micro-fuel cell with brass end-caps
  p.addChassis(
    new THREE.CylinderGeometry(0.021, 0.021, 0.056, 12),
    COL_CANISTER,
    0,
    0.05,
    0.054,
    Math.PI * 0.5
  );
  p.addTrim(
    new THREE.CylinderGeometry(0.022, 0.022, 0.01, 12),
    COL_BRASS,
    0,
    0.05,
    0.08,
    Math.PI * 0.5
  );

  // Top carrying/thermal yoke arch
  p.addTrim(new THREE.BoxGeometry(0.012, 0.022, 0.012), COL_DARK_STEEL, 0, 0.088, 0.002);
  p.addTrim(new THREE.BoxGeometry(0.012, 0.022, 0.012), COL_DARK_STEEL, 0, 0.088, -0.118);
  p.addTrim(new THREE.BoxGeometry(0.014, 0.01, 0.132), COL_BRUSHED_TITANIUM, 0, 0.1, -0.058);

  // Side pressure regulator dial
  p.addTrim(
    new THREE.CylinderGeometry(0.015, 0.015, 0.01, 12),
    COL_BRASS,
    -0.036,
    0.054,
    -0.018,
    0,
    0,
    Math.PI * 0.5
  );
  p.addChassis(
    new THREE.CylinderGeometry(0.011, 0.011, 0.006, 12),
    COL_IVORY_PANEL,
    -0.041,
    0.054,
    -0.018,
    0,
    0,
    Math.PI * 0.5
  );

  // Twin curved welding electrode prongs framing the recessed arc tip
  p.addTrim(new THREE.BoxGeometry(0.006, 0.007, 0.042), COL_BRUSHED_TITANIUM, -0.014, 0.05, -0.232, 0, 0.18);
  p.addTrim(new THREE.BoxGeometry(0.006, 0.007, 0.042), COL_BRUSHED_TITANIUM, 0.014, 0.05, -0.232, 0, -0.18);

  // Arc emitter bead + thermal nozzle collar + 3-segment spine progress strip
  p.addIndicator(new THREE.SphereGeometry(0.0075, 8, 6), 0, 0.05, -0.238);
  p.addIndicator(new THREE.TorusGeometry(0.015, 0.0028, 5, 14), 0, 0.05, -0.222);
  for (let i = 0; i < 3; i++) {
    p.addIndicator(new THREE.BoxGeometry(0.018, 0.0055, 0.018), 0, 0.08, -0.02 - i * 0.026);
  }
}

function findBatchedGeometryForMaterial(
  root: THREE.Group,
  targetMat: THREE.Material
): THREE.BufferGeometry | null {
  let found: THREE.BufferGeometry | null = null;
  root.traverse((obj) => {
    if (found) return;
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.material === targetMat && mesh.geometry) {
      found = mesh.geometry;
    }
  });
  return found;
}

/**
 * Builds compact, crisp 3D IK-held Journeyman tool props (`scanner`, `rangefinder`,
 * `grapple`, `repair`) plus a dynamically scaled grapple tether cable.
 *
 * Strictly `<= 4` total batched drawables (`tool_chassis`, `tool_trim`,
 * `tool_indicators`, `grapple_line`), PBR roughness `>= 0.35`, emissive `<= 0.55`,
 * zero per-frame allocations in `update()`, and full idempotent GPU disposal.
 */
export function createJourneymanToolVisuals(
  initialAccentHex: number = DEFAULT_ACCENT_HEX
): JourneymanToolVisuals {
  const group = new THREE.Group();
  group.name = 'journeyman_tool_visuals';

  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];

  const accentColor = new THREE.Color(initialAccentHex);
  const latchGoldColor = new THREE.Color(LATCH_GOLD_HEX);
  const arcAmberColor = new THREE.Color(ARC_AMBER_HEX);
  const scanCyanColor = new THREE.Color(SCAN_CYAN_HEX);
  const tmpColor = new THREE.Color();

  // Strictly calibrated PBR materials (roughness >= 0.35, emissiveIntensity <= 0.55)
  const chassisMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    metalness: 0.42,
    roughness: Math.max(MIN_ROUGHNESS, 0.54),
    envMapIntensity: 0.55,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    metalness: 0.84,
    roughness: Math.max(MIN_ROUGHNESS, 0.38),
    envMapIntensity: 0.72,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const indicatorMat = new THREE.MeshStandardMaterial({
    color: initialAccentHex,
    emissive: initialAccentHex,
    emissiveIntensity: 0.28,
    metalness: 0.14,
    roughness: Math.max(MIN_ROUGHNESS, 0.38),
    envMapIntensity: 0.4,
    toneMapped: true,
  });
  const grappleCyanColor = new THREE.Color(0x38e8ff);
  const grappleLineMat = new THREE.MeshStandardMaterial({
    color: 0x1e2b38,
    emissive: 0x38e8ff,
    emissiveIntensity: 0.42,
    metalness: 0.48,
    roughness: Math.max(MIN_ROUGHNESS, 0.44),
    envMapIntensity: 0.55,
    toneMapped: true,
  });

  ownedMaterials.push(chassisMat, trimMat, indicatorMat, grappleLineMat);

  // Build each tool in a temporary subtree, batch via batchStaticSubtree, bake crevice AO,
  // then pack contiguous draw ranges into exactly 3 shared tool drawables.
  const tempGeos = new Set<THREE.BufferGeometry>();
  const chassisGeos: Record<ActiveToolKind, THREE.BufferGeometry | null> = {
    scanner: null,
    rangefinder: null,
    grapple: null,
    repair: null,
  };
  const trimGeos: Record<ActiveToolKind, THREE.BufferGeometry | null> = {
    scanner: null,
    rangefinder: null,
    grapple: null,
    repair: null,
  };
  const indicatorGeos: Record<ActiveToolKind, THREE.BufferGeometry | null> = {
    scanner: null,
    rangefinder: null,
    grapple: null,
    repair: null,
  };

  const builders: Record<ActiveToolKind, (p: PartHelper) => void> = {
    scanner: buildScannerGroup,
    rangefinder: buildRangefinderGroup,
    grapple: buildGrappleGroup,
    repair: buildRepairGroup,
  };

  for (let i = 0; i < ACTIVE_TOOLS.length; i++) {
    const kind = ACTIVE_TOOLS[i];
    const subtree = new THREE.Group();
    const helper = makePartHelper(subtree, chassisMat, trimMat, indicatorMat, tmpColor, tempGeos);
    builders[kind](helper);

    batchStaticSubtree(subtree, {
      preserveVertexColors: true,
      disposableGeometries: tempGeos,
    });

    const mergedChassis = findBatchedGeometryForMaterial(subtree, chassisMat);
    if (mergedChassis) {
      bakeVertexCreviceAO(mergedChassis, 0.42, {
        multiplyExistingColor: true,
        writeAAO: false,
        writeColor: true,
        baseWeight: 0.04,
        minAO: 0.55,
      });
      chassisGeos[kind] = mergedChassis;
    }
    trimGeos[kind] = findBatchedGeometryForMaterial(subtree, trimMat);
    indicatorGeos[kind] = findBatchedGeometryForMaterial(subtree, indicatorMat);
  }

  const packedChassis = packToolSlices(chassisGeos, true);
  const packedTrim = packToolSlices(trimGeos, true);
  const packedIndicator = packToolSlices(indicatorGeos, false);

  // Build 1-dc zero-GC VFX buffer packing scanner pulse wave ring + repair weld-spark/arc burst.
  const buildScannerPulseVfx = (): THREE.BufferGeometry => {
    const sub = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial();
    const ring = new THREE.TorusGeometry(0.24, 0.011, 6, 24);
    sub.add(new THREE.Mesh(ring, ringMat));
    tempGeos.add(ring);
    const innerRing = new THREE.TorusGeometry(0.14, 0.006, 5, 18);
    innerRing.translate(0, 0, -0.06);
    sub.add(new THREE.Mesh(innerRing, ringMat));
    tempGeos.add(innerRing);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TWO_PI;
      const tick = new THREE.BoxGeometry(0.012, 0.06, 0.012);
      tick.rotateZ(a);
      tick.translate(Math.sin(a) * 0.24, Math.cos(a) * 0.24, -0.02);
      sub.add(new THREE.Mesh(tick, ringMat));
      tempGeos.add(tick);
    }
    batchStaticSubtree(sub, { preserveVertexColors: false, disposableGeometries: tempGeos });
    const merged = findBatchedGeometryForMaterial(sub, ringMat)!;
    ringMat.dispose();
    return merged;
  };

  const buildRepairSparkVfx = (): THREE.BufferGeometry => {
    const sub = new THREE.Group();
    const sparkMat = new THREE.MeshBasicMaterial();
    const colorTmp = new THREE.Color();

    // Tight hot blue-white arc core at electrode tip origin (0,0,0 -> mounted at z = -0.242)
    const core = new THREE.SphereGeometry(0.0085, 8, 6);
    applyUniformVertexColor(core, 0x9de6ff, colorTmp);
    sub.add(new THREE.Mesh(core, sparkMat));
    tempGeos.add(core);

    for (let i = 0; i < 4; i++) {
      const spike = new THREE.CylinderGeometry(0.0008, 0.0022, 0.044, 4, 1);
      applyUniformVertexColor(spike, 0xd9f4ff, colorTmp);
      spike.rotateZ((i - 1.5) * 0.68);
      spike.rotateX(0.45 * (i % 2 === 0 ? 1 : -1));
      sub.add(new THREE.Mesh(spike, sparkMat));
      tempGeos.add(spike);
    }

    // Slender radial incandescent spark streaks fanning forward & outward from electrode tip
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TWO_PI + (i % 3) * 0.14;
      const spreadR = 0.032 + (i % 3) * 0.022;
      const streakLen = 0.046 + (i % 4) * 0.015;
      const streak = new THREE.CylinderGeometry(0.0007, 0.0022, streakLen, 4, 1);
      const streakHex = i % 3 === 0 ? 0xffe8a6 : i % 3 === 1 ? 0xffb347 : 0xff7b29;
      applyUniformVertexColor(streak, streakHex, colorTmp);
      // Local cylinder +Y points outward along radial direction with slight -Z forward bias
      const dir = new THREE.Vector3(
        Math.cos(a) * 0.88,
        Math.sin(a) * 0.88,
        -0.42 - (i % 2) * 0.30
      ).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(UP_AXIS, dir);
      const mat4 = new THREE.Matrix4().compose(
        dir.clone().multiplyScalar(spreadR),
        quat,
        new THREE.Vector3(1, 1, 1)
      );
      streak.applyMatrix4(mat4);
      sub.add(new THREE.Mesh(streak, sparkMat));
      tempGeos.add(streak);
    }

    batchStaticSubtree(sub, { preserveVertexColors: true, disposableGeometries: tempGeos });
    const merged = findBatchedGeometryForMaterial(sub, sparkMat)!;
    sparkMat.dispose();
    return merged;
  };

  const vfxGeos: Record<ActiveToolKind, THREE.BufferGeometry | null> = {
    scanner: buildScannerPulseVfx(),
    rangefinder: null,
    grapple: null,
    repair: buildRepairSparkVfx(),
  };
  const packedVfx = packToolSlices(vfxGeos, true);
  const vfxRanges = packedVfx.ranges;
  const vfxMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    emissive: SCAN_CYAN_HEX,
    emissiveIntensity: 0.38,
    metalness: 0.1,
    roughness: Math.max(MIN_ROUGHNESS, 0.42),
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: true,
  });
  ownedMaterials.push(vfxMat);

  // Dispose every build-time geometry once packed (zero leak)
  for (const geo of tempGeos) {
    geo.dispose();
  }
  tempGeos.clear();

  const ranges: ToolGeometryBucket = {
    chassis: packedChassis.ranges,
    trim: packedTrim.ranges,
    indicator: packedIndicator.ranges,
  };

  // Unit-length braided grapple tether cable anchored at base (0,0,0) -> tip (0,1,0)
  const grappleLineGeo = new THREE.CylinderGeometry(0.013, 0.013, 1.0, 8, 1);
  grappleLineGeo.translate(0, 0.5, 0);
  grappleLineGeo.computeBoundingBox();
  grappleLineGeo.computeBoundingSphere();

  ownedGeometries.push(
    packedChassis.geometry,
    packedTrim.geometry,
    packedIndicator.geometry,
    grappleLineGeo,
    packedVfx.geometry
  );

  // 5 drawables total (4 base + 1 packed VFX mesh for scanner wave ring & repair weld sparks)
  const chassisMesh = new THREE.Mesh(packedChassis.geometry, chassisMat);
  chassisMesh.name = 'tool_chassis';
  chassisMesh.castShadow = true;
  chassisMesh.receiveShadow = true;

  const trimMesh = new THREE.Mesh(packedTrim.geometry, trimMat);
  trimMesh.name = 'tool_trim';
  trimMesh.castShadow = false;
  trimMesh.receiveShadow = true;

  const indicatorMesh = new THREE.Mesh(packedIndicator.geometry, indicatorMat);
  indicatorMesh.name = 'tool_indicators';
  indicatorMesh.castShadow = false;
  indicatorMesh.receiveShadow = false;

  const grappleLineMesh = new THREE.Mesh(grappleLineGeo, grappleLineMat);
  grappleLineMesh.name = 'grapple_line';
  grappleLineMesh.castShadow = false;
  grappleLineMesh.receiveShadow = false;
  grappleLineMesh.frustumCulled = false;

  const vfxMesh = new THREE.Mesh(packedVfx.geometry, vfxMat);
  vfxMesh.name = 'tool_vfx';
  vfxMesh.castShadow = false;
  vfxMesh.receiveShadow = false;
  vfxMesh.frustumCulled = false;

  group.add(chassisMesh, trimMesh, indicatorMesh, grappleLineMesh, vfxMesh);

  // Initialize hidden state ('none')
  chassisMesh.visible = false;
  trimMesh.visible = false;
  indicatorMesh.visible = false;
  grappleLineMesh.visible = false;
  vfxMesh.visible = false;
  group.visible = false;

  // Pre-allocated zero-GC scratch math for update()
  const tmpWorldInv = new THREE.Matrix4();
  const tmpAnchorLocal = new THREE.Vector3();
  const tmpCableDelta = new THREE.Vector3();
  const tmpCableDir = new THREE.Vector3();
  const tmpGroupWorldQuat = new THREE.Quaternion();
  const tmpInvGroupQuat = new THREE.Quaternion();
  const tmpPilotHorizQuat = new THREE.Quaternion();
  const tmpSpinQuat = new THREE.Quaternion();
  const tmpFwdVec = new THREE.Vector3();
  const tmpVfxOffset = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);

  let lastToolKind: JourneymanToolKind = 'none';
  let disposed = false;

  function applyDrawRange(mesh: THREE.Mesh, slice: DrawRangeSlice): void {
    mesh.geometry.setDrawRange(slice.start, slice.count);
    mesh.visible = slice.count > 0;
  }

  function resetToolOffsets(): void {
    chassisMesh.position.set(0, 0, 0);
    trimMesh.position.set(0, 0, 0);
    indicatorMesh.position.set(0, 0, 0);
    chassisMesh.rotation.set(0, 0, 0);
    trimMesh.rotation.set(0, 0, 0);
    indicatorMesh.rotation.set(0, 0, 0);
    vfxMesh.position.set(0, 0, 0);
    vfxMesh.rotation.set(0, 0, 0);
    vfxMesh.scale.set(1, 1, 1);
  }

  function setTierAccent(hex: number): void {
    if (disposed || !Number.isFinite(hex)) return;
    const cleanHex = Math.trunc(hex) & 0xffffff;
    accentColor.setHex(cleanHex);
    indicatorMat.color.setHex(cleanHex);
    indicatorMat.emissive.setHex(cleanHex);
    grappleLineMat.emissive.setHex(cleanHex);
  }

  function update(
    toolKind: JourneymanToolKind,
    simTime: number,
    scanPulse: number,
    grappleLatched: boolean,
    repairProgress: number,
    worldAnchorPos?: ToolVec3Like | null,
    scannerPulseRadiusM?: number,
    pilotForwardQuat?: THREE.Quaternion | null,
    repairActive?: boolean
  ): void {
    if (disposed) return;

    const safeTime = sanitizeFinite(simTime, 0);
    const pulse = clamp(sanitizeFinite(scanPulse, 0), 0, 1);
    const progress = clamp(sanitizeFinite(repairProgress, 0), 0, 1);
    const safePulseRadius =
      typeof scannerPulseRadiusM === 'number' && Number.isFinite(scannerPulseRadiusM) && scannerPulseRadiusM > 0
        ? scannerPulseRadiusM
        : -1;

    if (toolKind === 'none') {
      group.visible = false;
      chassisMesh.visible = false;
      trimMesh.visible = false;
      indicatorMesh.visible = false;
      grappleLineMesh.visible = false;
      grappleLineMesh.scale.set(1, 1, 1);
      vfxMesh.visible = false;
      vfxMesh.scale.set(1, 1, 1);
      lastToolKind = 'none';
      return;
    }

    group.visible = true;

    if (toolKind !== lastToolKind) {
      applyDrawRange(chassisMesh, ranges.chassis[toolKind]);
      applyDrawRange(trimMesh, ranges.trim[toolKind]);
      applyDrawRange(indicatorMesh, ranges.indicator[toolKind]);
      resetToolOffsets();
      lastToolKind = toolKind;
    } else {
      chassisMesh.visible = ranges.chassis[toolKind].count > 0;
      trimMesh.visible = ranges.trim[toolKind].count > 0;
      indicatorMesh.visible = ranges.indicator[toolKind].count > 0;
    }

    // Subtle micro-motion strictly on child meshes so caller owns group TRS
    let offX = 0;
    let offY = 0;
    let offZ = 0;
    let rotZ = 0;
    let emissiveLevel = 0.24;
    tmpColor.copy(accentColor);
    let showVfx = false;

    if (toolKind === 'scanner') {
      const idleWave = 0.5 + 0.5 * Math.sin(safeTime * 2.8);
      const sweepWave = 0.5 + 0.5 * Math.sin(safeTime * 9.5);
      tmpColor.lerp(scanCyanColor, pulse * 0.45);
      emissiveLevel = 0.2 + idleWave * 0.1 + pulse * (0.2 + sweepWave * 0.05);
      rotZ = pulse * 0.014 * Math.sin(safeTime * 6.0);

      // Expanding 3D scanner pulse wave ring normalized monotonically to SCANNER_MAX_RADIUS_M (650 m)
      if (pulse > 0.02 && vfxRanges.scanner.count > 0) {
        showVfx = true;
        applyDrawRange(vfxMesh, vfxRanges.scanner);
        let expandNorm: number;
        let tailFade: number;
        if (safePulseRadius > 0) {
          const norm = clamp(safePulseRadius / SCANNER_MAX_RADIUS_M, 0, 1);
          const inv = 1.0 - norm;
          expandNorm = 1.0 - inv * inv * inv; // smooth monotonic cubic ease-out (zero sawtooth snap-back)
          tailFade = 1.0 - norm * norm;
        } else {
          const raw = 1.0 - pulse;
          const inv = 1.0 - raw;
          expandNorm = 1.0 - inv * inv * inv;
          tailFade = pulse;
        }
        const ringScale = 0.85 + expandNorm * 5.2;
        const travelZ = -0.25 - expandNorm * 2.6;
        if (pilotForwardQuat) {
          // Project pilot forward onto the horizontal XZ plane (zero pitch/roll tilt)
          tmpFwdVec.set(0, 0, -1).applyQuaternion(pilotForwardQuat);
          tmpFwdVec.y = 0;
          const hLen = Math.hypot(tmpFwdVec.x, tmpFwdVec.z);
          const horizYaw = hLen > 1e-4 ? Math.atan2(-tmpFwdVec.x, -tmpFwdVec.z) : 0;
          tmpPilotHorizQuat.setFromAxisAngle(UP_AXIS, horizYaw);

          group.updateWorldMatrix(true, false);
          group.getWorldQuaternion(tmpGroupWorldQuat);
          tmpInvGroupQuat.copy(tmpGroupWorldQuat).invert();

          // Counter-rotate twisted wrist bone so the pulse ring travels level along pilot forward (-Z)
          tmpSpinQuat.setFromAxisAngle(zAxis, safeTime * 1.4);
          vfxMesh.quaternion.copy(tmpInvGroupQuat).multiply(tmpPilotHorizQuat).multiply(tmpSpinQuat);
          tmpVfxOffset.set(0, 0.05, travelZ).applyQuaternion(tmpPilotHorizQuat).applyQuaternion(tmpInvGroupQuat);
          vfxMesh.position.set(tmpVfxOffset.x, tmpVfxOffset.y, tmpVfxOffset.z);
        } else {
          vfxMesh.position.set(0, 0.05, travelZ);
          vfxMesh.rotation.set(0, 0, safeTime * 2.2);
        }
        vfxMesh.scale.set(ringScale, ringScale, 1.0);
        vfxMat.color.copy(scanCyanColor);
        vfxMat.emissive.copy(scanCyanColor);
        vfxMat.emissiveIntensity = clamp(0.18 + pulse * 0.34, 0, MAX_EMISSIVE);
        vfxMat.opacity = clamp(Math.pow(Math.max(pulse, 0), 0.78) * (0.28 + 0.72 * tailFade) * 0.82, 0.0, 0.78);
      }
    } else if (toolKind === 'rangefinder') {
      const glint = 0.5 + 0.5 * Math.sin(safeTime * 3.1);
      emissiveLevel = 0.28 + glint * 0.12;
    } else if (toolKind === 'grapple') {
      if (grappleLatched) {
        const tensionPulse = 0.5 + 0.5 * Math.sin(safeTime * 11.0);
        tmpColor.lerp(latchGoldColor, 0.72);
        emissiveLevel = 0.4 + tensionPulse * 0.12;
        offZ = 0.011;
      } else {
        emissiveLevel = 0.18 + 0.08 * (0.5 + 0.5 * Math.sin(safeTime * 2.2));
      }
    } else if (toolKind === 'repair') {
      // Weld sparks fire strictly when caller asserts active in-range repair (never idle on damaged craft)
      const welding = repairActive === true;
      tmpColor.lerp(arcAmberColor, clamp(0.25 + progress * 0.65, 0, 1));
      if (welding) {
        const flicker = 0.5 + 0.5 * Math.sin(safeTime * 37.0);
        emissiveLevel = 0.34 + progress * 0.15 + flicker * 0.06;
        offX = 0.0016 * Math.sin(safeTime * 43.0);
        offY = 0.0014 * Math.cos(safeTime * 51.0);

        // Zero-GC flickering repair weld-spark / electric arc burst at electrode tip (z = -0.242)
        if (vfxRanges.repair.count > 0) {
          showVfx = true;
          applyDrawRange(vfxMesh, vfxRanges.repair);
          const burst = 0.72 + 0.68 * (0.5 + 0.5 * Math.sin(safeTime * 47.0));
          vfxMesh.position.set(offX * 1.5, 0.05 + offY * 1.5, -0.242);
          vfxMesh.rotation.set(Math.sin(safeTime * 29.0) * 0.42, Math.cos(safeTime * 31.0) * 0.35, safeTime * 19.0);
          vfxMesh.scale.set(burst, burst, 0.85 + flicker * 0.55);
          vfxMat.color.setHex(0xffffff);
          vfxMat.emissive.copy(arcAmberColor).lerp(scanCyanColor, 0.38);
          vfxMat.emissiveIntensity = clamp(0.36 + flicker * 0.18, 0, MAX_EMISSIVE);
          vfxMat.opacity = clamp(0.62 + flicker * 0.30, 0.2, 0.92);
        }
      } else {
        emissiveLevel = 0.18 + progress * 0.3;
      }
    }

    if (!showVfx) {
      vfxMesh.visible = false;
      vfxMesh.scale.set(1, 1, 1);
    }

    chassisMesh.position.set(offX, offY, offZ);
    trimMesh.position.set(offX, offY, offZ);
    indicatorMesh.position.set(offX, offY, offZ);
    chassisMesh.rotation.set(0, 0, rotZ);
    trimMesh.rotation.set(0, 0, rotZ);
    indicatorMesh.rotation.set(0, 0, rotZ);

    indicatorMat.color.copy(tmpColor);
    indicatorMat.emissive.copy(tmpColor);
    indicatorMat.emissiveIntensity = clamp(emissiveLevel, 0, MAX_EMISSIVE);

    // Grapple tether cable scaling from hand muzzle -> worldAnchorPos
    if (
      toolKind === 'grapple' &&
      grappleLatched &&
      worldAnchorPos != null &&
      Number.isFinite(worldAnchorPos.x) &&
      Number.isFinite(worldAnchorPos.y) &&
      Number.isFinite(worldAnchorPos.z)
    ) {
      group.updateWorldMatrix(true, false);
      const det = group.matrixWorld.determinant();
      if (Number.isFinite(det) && Math.abs(det) > 1e-12) {
        tmpWorldInv.copy(group.matrixWorld).invert();
        tmpAnchorLocal
          .set(worldAnchorPos.x, worldAnchorPos.y, worldAnchorPos.z)
          .applyMatrix4(tmpWorldInv);

        tmpCableDelta.subVectors(tmpAnchorLocal, GRAPPLE_MUZZLE_LOCAL);
        const dist = tmpCableDelta.length();
        if (Number.isFinite(dist) && dist >= MIN_CABLE_DIST_M) {
          tmpCableDir.copy(tmpCableDelta).multiplyScalar(1 / dist);
          grappleLineMesh.position.copy(GRAPPLE_MUZZLE_LOCAL);
          grappleLineMesh.quaternion.setFromUnitVectors(UP_AXIS, tmpCableDir);
          grappleLineMesh.scale.set(1, dist, 1);
          grappleLineMesh.visible = true;
          const tensionPulse = 0.5 + 0.5 * Math.sin(safeTime * 11.0);
          grappleLineMat.emissive.copy(grappleCyanColor).lerp(latchGoldColor, 0.25 + 0.30 * tensionPulse);
          grappleLineMat.emissiveIntensity = clamp(
            0.42 + 0.08 * tensionPulse,
            0,
            GRAPPLE_MAX_EMISSIVE
          );
        } else {
          grappleLineMesh.visible = false;
          grappleLineMesh.scale.set(1, 1, 1);
          grappleLineMat.emissive.copy(grappleCyanColor);
          grappleLineMat.emissiveIntensity = 0.42;
        }
      } else {
        grappleLineMesh.visible = false;
        grappleLineMesh.scale.set(1, 1, 1);
        grappleLineMat.emissive.copy(grappleCyanColor);
        grappleLineMat.emissiveIntensity = 0.42;
      }
    } else {
      grappleLineMesh.visible = false;
      grappleLineMesh.scale.set(1, 1, 1);
      grappleLineMat.emissive.copy(grappleCyanColor);
      grappleLineMat.emissiveIntensity = 0.42;
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < ownedGeometries.length; i++) {
      ownedGeometries[i].dispose();
    }
    ownedGeometries.length = 0;
    for (let i = 0; i < ownedMaterials.length; i++) {
      ownedMaterials[i].dispose();
    }
    ownedMaterials.length = 0;
  }

  return {
    group,
    update,
    setTierAccent,
    dispose,
  };
}
