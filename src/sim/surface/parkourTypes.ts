import { columnProfile, type ColumnEdge } from './columnProfile';
import type { TerrainBiomeId } from '../terrain';

/**
 * Canonical authored parkour architecture primitives.
 * Pure-TS, zero-Three.js, zero-DOM single source of truth consumed by BOTH
 * the 120 Hz swept-capsule parkour solver and instanced mesh builders.
 */
export type ParkourPieceKind =
  | 'wall'
  | 'vault_block'
  | 'vault_rail'
  | 'ledge'
  | 'springboard'
  | 'hex_pillar'
  | 'vine_anchor'
  | 'snow_cushion'
  | 'thermal_vent'
  | 'ice_wall'
  | 'chimney_pair';

export type ParkourMaterialTag =
  | 'concrete'
  | 'metal'
  | 'ice'
  | 'snow'
  | 'stone'
  | 'wood'
  | 'organic';

/**
 * World-space Y-yawed Oriented Bounding Box (right-handed Y-up).
 * Local +Z maps to (sin(yaw), 0, cos(yaw)), local +X maps to (cos(yaw), 0, -sin(yaw)),
 * matching groundRamps.ts and Three.js Y-axis rotation convention.
 */
export interface WorldOBB {
  /** Exact local outline of a non-rectangular column within these bounds. */
  profile?: readonly ColumnEdge[];
  cx: number;
  cy: number;
  cz: number;
  /** Half extent along local X (right) axis (m). */
  hx: number;
  /** Half extent along local Y (up) axis (m). */
  hy: number;
  /** Half extent along local Z (forward) axis (m). */
  hz: number;
  /** Rotation around world +Y (radians). */
  yaw: number;
  /** Cached local X unit vector X component: cos(yaw). */
  rx: number;
  /** Cached local X unit vector Z component: -sin(yaw). */
  rz: number;
  /** Cached local Z unit vector X component: sin(yaw). */
  fx: number;
  /** Cached local Z unit vector Z component: cos(yaw). */
  fz: number;
}

/**
 * Local authored definition for a parkour course piece before terrain probing.
 */
export interface ParkourPieceDef {
  id: string;
  kind: ParkourPieceKind;
  biomeTag: TerrainBiomeId;
  /** World horizontal center X (m). */
  x: number;
  /** World horizontal center Z (m). */
  z: number;
  /** Yaw orientation around world +Y (radians). */
  yaw: number;
  /** Full local X footprint width (m). For chimney_pair, individual wall thickness if wallThickness unset. */
  width: number;
  /** Full local Z footprint depth / length (m). */
  depth: number;
  /** Structural body height or slab thickness (m). */
  height?: number;
  /**
   * Minimum vertical clearance required between max(corner/center terrain, waterY)
   * and the playable deckY (m). Ensures decks are never buried on slopes or underwater.
   */
  deckClearance?: number;
  /**
   * Optional vertical lift above support surface for elevated ledges, rails, or vine anchors (m).
   */
  elevationOffset?: number;
  /** Optional Runner's Vision chromatic cue override (#RRGGBB). */
  cueColorHex?: string;
  /** Optional material override for foley/surface bonus logic. */
  materialTag?: ParkourMaterialTag;
  /** Optional springboard launch vertical velocity (m/s). */
  springLaunchSpeed?: number;
  /** Optional thermal vent target updraft vertical velocity (m/s). */
  updraftVy?: number;
  /** Optional vine pendulum rope length (m). */
  ropeLength?: number;
  /** Optional interior gap width between opposing chimney_pair walls (m). */
  chimneyGap?: number;
  /** Optional individual wall thickness for chimney_pair (m). */
  wallThickness?: number;
  /** Optional human-readable feature label. */
  label?: string;
}

/**
 * Resolved world-space parkour piece produced by 4-corner + center terrain probing.
 * Guarantees playable deckY >= max(h_corners, h_center, waterY) + deckClearance
 * and structural foundationBottomY <= min(h_corners) - 3.0 (never buried, never floating).
 */
export interface ResolvedParkourPiece {
  id: string;
  kind: ParkourPieceKind;
  biomeTag: TerrainBiomeId;
  materialTag: ParkourMaterialTag;
  cueColorHex: string;
  label: string;
  /** World center X/Z and yaw. */
  x: number;
  z: number;
  yaw: number;
  width: number;
  depth: number;
  /** Top playable/contact surface elevation in world Y (m). */
  deckY: number;
  /** Bottom structural skirt elevation in world Y (m): min(h_corners, h_center) - 3.0. */
  foundationBottomY: number;
  /** Highest probed terrain/water datum beneath the footprint (m). */
  supportSurfaceY: number;
  /** Exact 4 rotated corner terrain heights sampled during resolution (m). */
  cornerHeights: readonly [number, number, number, number];
  /** Terrain height sampled at footprint center (m). */
  centerHeight: number;
  /** Effective highest water surface under the footprint (-999 when dry). */
  waterY: number;
  /** Primary world-space OBB (for chimney_pair, bounding footprint; walls live in extraObbs). */
  obb: WorldOBB;
  /** Extra world-space solid OBBs (the two opposing walls of a chimney_pair). */
  extraObbs: readonly WorldOBB[];
  /** Kind-derived interaction flags. */
  isVaultable: boolean;
  isWallRunnable: boolean;
  isClimbable: boolean;
  isLedgeGrabable: boolean;
  /** Physics parameters derived from kind/overrides. */
  springLaunchSpeed: number;
  updraftVy: number;
  ropeLength: number;
  chimneyGap: number;
  cramponSpeedMult: number;
  snowDampFactor: number;
  deckClearance: number;
}

export const FOUNDATION_EMBED_DEPTH_M = 3.0;

// Octagonal powder bank. Radius is a fraction of the half extent, and
// height is measured from the centre in units of the half height.
export const SNOW_BANK = { crown: 0.54, shoulder: 0.98, shoulderY: 0.24 } as const;

export function snowSurfaceAt(box: WorldOBB, x: number, z: number): number {
  const dx = x - box.cx, dz = z - box.cz;
  const u = Math.abs(dx * box.rx + dz * box.rz) / box.hx;
  const v = Math.abs(dx * box.fx + dz * box.fz) / box.hz;
  const radius = Math.max(u, v, (u + v) * Math.SQRT1_2);
  if (radius > 1) return -Infinity;
  const { crown, shoulder, shoulderY } = SNOW_BANK;
  const height = radius <= crown ? 1 : radius <= shoulder
    ? 1 - (1 - shoulderY) * (radius - crown) / (shoulder - crown)
    : shoulderY - (1 + shoulderY) * (radius - shoulder) / (1 - shoulder);
  return box.cy + box.hy * height;
}

const DEFAULT_CUE_COLOR_HEX: Record<ParkourPieceKind, string> = {
  wall: '#ff4d2e',
  vault_block: '#ff3b1f',
  vault_rail: '#ff5a26',
  ledge: '#ff9e1b',
  springboard: '#00e5ff',
  hex_pillar: '#ffd166',
  vine_anchor: '#3ddc84',
  snow_cushion: '#b8f2ff',
  thermal_vent: '#ff7b00',
  ice_wall: '#7ae7ff',
  chimney_pair: '#ff4d6d',
};

const DEFAULT_MATERIAL_TAG: Record<ParkourPieceKind, ParkourMaterialTag> = {
  wall: 'concrete',
  vault_block: 'concrete',
  vault_rail: 'metal',
  ledge: 'concrete',
  springboard: 'metal',
  hex_pillar: 'stone',
  vine_anchor: 'organic',
  snow_cushion: 'snow',
  thermal_vent: 'stone',
  ice_wall: 'ice',
  chimney_pair: 'concrete',
};

const DEFAULT_DECK_CLEARANCE: Record<ParkourPieceKind, number> = {
  wall: 0.0,
  vault_block: 0.15,
  vault_rail: 0.95,
  ledge: 0.5,
  springboard: 0.25,
  hex_pillar: 0.35,
  vine_anchor: 4.2,
  snow_cushion: 0.2,
  thermal_vent: 0.2,
  ice_wall: 0.0,
  chimney_pair: 0.0,
};

const DEFAULT_HEIGHT: Record<ParkourPieceKind, number> = {
  wall: 4.2,
  vault_block: 1.15,
  vault_rail: 0.16,
  ledge: 0.45,
  springboard: 0.55,
  hex_pillar: 1.8,
  vine_anchor: 0.4,
  snow_cushion: 0.7,
  thermal_vent: 0.65,
  ice_wall: 4.6,
  chimney_pair: 6.5,
};

function sanitizeHeight(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

function sanitizeWater(v: number): number {
  if (!Number.isFinite(v) || v < -500) return -999;
  return v;
}

export function makeWorldOBB(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  yaw: number,
): WorldOBB {
  const safeHx = Math.max(0.05, hx);
  const safeHy = Math.max(0.05, hy);
  const safeHz = Math.max(0.05, hz);
  return {
    cx,
    cy,
    cz,
    hx: safeHx,
    hy: safeHy,
    hz: safeHz,
    yaw,
    rx: Math.cos(yaw),
    rz: -Math.sin(yaw),
    fx: Math.sin(yaw),
    fz: Math.cos(yaw),
  };
}

/**
 * Resolve an authored parkour piece into world-space geometry and physics bounds
 * using 4 rotated corners + center terrain and water probing.
 */
export function resolveCoursePiece(
  def: ParkourPieceDef,
  heightAt: (x: number, z: number) => number,
  waterHeightAt: (x: number, z: number) => number = () => -999,
): ResolvedParkourPiece {
  const yaw = Number.isFinite(def.yaw) ? def.yaw : 0;
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);

  const isChimney = def.kind === 'chimney_pair';
  const chimneyGap = isChimney ? Math.max(0.85, def.chimneyGap ?? 1.25) : 0;
  const wallThickness = isChimney ? Math.max(0.25, def.wallThickness ?? Math.min(0.8, def.width * 0.5)) : 0;
  const totalWidth = isChimney
    ? Math.max(def.width, chimneyGap + wallThickness * 2)
    : Math.max(0.15, def.width);
  const totalDepth = Math.max(0.15, def.depth);
  const halfW = totalWidth * 0.5;
  const halfD = totalDepth * 0.5;

  // 4 rotated footprint corners + center
  const c0x = def.x - rx * halfW - fx * halfD;
  const c0z = def.z - rz * halfW - fz * halfD;
  const c1x = def.x + rx * halfW - fx * halfD;
  const c1z = def.z + rz * halfW - fz * halfD;
  const c2x = def.x + rx * halfW + fx * halfD;
  const c2z = def.z + rz * halfW + fz * halfD;
  const c3x = def.x - rx * halfW + fx * halfD;
  const c3z = def.z - rz * halfW + fz * halfD;

  const h0 = sanitizeHeight(heightAt(c0x, c0z));
  const h1 = sanitizeHeight(heightAt(c1x, c1z));
  const h2 = sanitizeHeight(heightAt(c2x, c2z));
  const h3 = sanitizeHeight(heightAt(c3x, c3z));
  const hc = sanitizeHeight(heightAt(def.x, def.z));

  const w0 = sanitizeWater(waterHeightAt(c0x, c0z));
  const w1 = sanitizeWater(waterHeightAt(c1x, c1z));
  const w2 = sanitizeWater(waterHeightAt(c2x, c2z));
  const w3 = sanitizeWater(waterHeightAt(c3x, c3z));
  const wc = sanitizeWater(waterHeightAt(def.x, def.z));

  const maxCornerH = Math.max(h0, h1, h2, h3);
  const minCornerH = Math.min(h0, h1, h2, h3);
  const maxTerrainH = Math.max(maxCornerH, hc);
  const minTerrainH = Math.min(minCornerH, hc);
  const maxWaterY = Math.max(w0, w1, w2, w3, wc);
  const supportSurfaceY = maxWaterY > -500 ? Math.max(maxTerrainH, maxWaterY) : maxTerrainH;

  const deckClearance = Math.max(0, def.deckClearance ?? DEFAULT_DECK_CLEARANCE[def.kind]);
  const pieceHeight = Math.max(0.1, def.height ?? DEFAULT_HEIGHT[def.kind]);
  const elevOffset = def.elevationOffset ?? 0;

  let deckY: number;
  if (def.kind === 'ledge') {
    const targetTop = elevOffset > 0 ? elevOffset : 2.6;
    deckY = supportSurfaceY + Math.max(deckClearance, targetTop);
  } else if (def.kind === 'vault_rail') {
    const railTop = elevOffset > 0 ? elevOffset : 1.12;
    deckY = supportSurfaceY + Math.max(deckClearance, railTop);
  } else if (def.kind === 'vine_anchor') {
    const anchorTop = elevOffset > 0 ? elevOffset : 5.4;
    deckY = supportSurfaceY + Math.max(deckClearance, anchorTop);
  } else {
    deckY = supportSurfaceY + Math.max(deckClearance, elevOffset + pieceHeight);
  }

  // Structural foundation skirt extends 3.0 m below the lowest terrain probe so nothing floats on steep slopes.
  const foundationBottomY = minTerrainH - FOUNDATION_EMBED_DEPTH_M;

  let obb: WorldOBB;
  let extraObbs: readonly WorldOBB[] = [];

  if (def.kind === 'ledge' || def.kind === 'vault_rail' || def.kind === 'vine_anchor') {
    const slabH = Math.max(0.12, pieceHeight);
    const slabBottomY = deckY - slabH;
    obb = makeWorldOBB(
      def.x,
      (slabBottomY + deckY) * 0.5,
      def.z,
      halfW,
      slabH * 0.5,
      halfD,
      yaw,
    );
  } else if (isChimney) {
    const solidH = Math.max(0.2, deckY - foundationBottomY);
    const cy = (foundationBottomY + deckY) * 0.5;
    const hy = solidH * 0.5;
    const wallOffset = chimneyGap * 0.5 + wallThickness * 0.5;
    const leftWall = makeWorldOBB(
      def.x - rx * wallOffset,
      cy,
      def.z - rz * wallOffset,
      wallThickness * 0.5,
      hy,
      halfD,
      yaw,
    );
    const rightWall = makeWorldOBB(
      def.x + rx * wallOffset,
      cy,
      def.z + rz * wallOffset,
      wallThickness * 0.5,
      hy,
      halfD,
      yaw,
    );
    // Primary OBB bounds the whole chimney footprint for coarse checks; physics uses extraObbs.
    obb = makeWorldOBB(def.x, cy, def.z, halfW, hy, halfD, yaw);
    extraObbs = [leftWall, rightWall];
  } else {
    const solidH = Math.max(0.2, deckY - foundationBottomY);
    obb = makeWorldOBB(
      def.x,
      (foundationBottomY + deckY) * 0.5,
      def.z,
      halfW,
      solidH * 0.5,
      halfD,
      yaw,
    );
  }

  if (def.kind === 'hex_pillar') obb.profile = columnProfile(totalWidth, totalDepth);
  const kind = def.kind;
  return {
    id: def.id,
    kind,
    biomeTag: def.biomeTag,
    materialTag: def.materialTag ?? DEFAULT_MATERIAL_TAG[kind],
    cueColorHex: def.cueColorHex ?? DEFAULT_CUE_COLOR_HEX[kind],
    label: def.label ?? def.id,
    x: def.x,
    z: def.z,
    yaw,
    width: totalWidth,
    depth: totalDepth,
    deckY,
    foundationBottomY,
    supportSurfaceY,
    cornerHeights: [h0, h1, h2, h3],
    centerHeight: hc,
    waterY: maxWaterY,
    obb,
    extraObbs,
    isVaultable: kind === 'vault_block' || kind === 'vault_rail' || kind === 'hex_pillar',
    isWallRunnable: kind === 'wall' || kind === 'ice_wall' || kind === 'chimney_pair',
    isClimbable: kind === 'wall' || kind === 'ice_wall' || kind === 'chimney_pair',
    isLedgeGrabable:
      kind === 'ledge' ||
      kind === 'wall' ||
      kind === 'ice_wall' ||
      kind === 'hex_pillar' ||
      kind === 'chimney_pair' ||
      kind === 'vault_block',
    springLaunchSpeed: kind === 'springboard' ? Math.max(6.0, def.springLaunchSpeed ?? 12.0) : 0,
    updraftVy: kind === 'thermal_vent' ? Math.max(5.5, def.updraftVy ?? 6.8) : 0,
    ropeLength: kind === 'vine_anchor' ? Math.max(2.0, def.ropeLength ?? 3.6) : 0,
    chimneyGap,
    cramponSpeedMult: kind === 'ice_wall' ? 1.25 : 1.0,
    snowDampFactor: kind === 'snow_cushion' ? 0.92 : 0.0,
    deckClearance,
  };
}
