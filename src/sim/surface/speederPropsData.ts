import type { ClimateConfig } from '../climate';
import { assertNever } from '../craftSpecs';
import { clamp, type Vec3 } from '../math';
import type { ScenicLandmarkDef, TerrainBiomeId, TerrainField } from '../terrain';

export type SpeederPropKind = 'slalom_buoy' | 'skim_rail' | 'boost_gate' | 'wind_pylon';

export interface SpeederPropDef {
  id: string;
  kind: SpeederPropKind;
  pos: Vec3;
  yawRad: number;
  lengthM: number;
  radiusM: number;
  accentHex: string;
  onWater: boolean;
  cooldownSec: number;
}

export interface SpeederPropHit {
  id: string;
  kind: SpeederPropKind;
  boostGrant: number;
  label: string;
  accentHex: string;
}

export interface SpeederPropRuntime {
  readonly props: readonly SpeederPropDef[];
  checkTrigger(pos: Vec3, prevPos: Vec3, speed: number, simTime: number): SpeederPropHit | null;
  resetCooldowns(): void;
}

interface ExclusionZone {
  x: number;
  z: number;
  rSq: number;
}

interface BiomePalette {
  primary: string;
  secondary: string;
}

const BIOME_PALETTES: Record<TerrainBiomeId, BiomePalette> = {
  aurelia_mesa: { primary: '#38e0d8', secondary: '#ffb347' },
  calypso_canyon: { primary: '#2be49d', secondary: '#ffd166' },
  saturnia_spires: { primary: '#1de5f0', secondary: '#ff7b54' },
  hyperion_trench: { primary: '#ffb84d', secondary: '#2fd4b8' },
  orrery_lab: { primary: '#44e0ff', secondary: '#f7a83b' },
  obsidian_caldera: { primary: '#ff7638', secondary: '#ffd060' },
  aurora_fjord: { primary: '#48f0b8', secondary: '#6ec8ff' },
  orion_ridge: { primary: '#7eb4ff', secondary: '#b99cff' },
};

/** Horizontal aircraft spawn points per terrain biome. */
const BIOME_SPAWN_EXCLUSIONS: Record<TerrainBiomeId, ReadonlyArray<{ x: number; z: number; r: number }>> = {
  aurelia_mesa: [{ x: 0, z: 80, r: 78 }], // Aurelia-79 calibration spawn
  calypso_canyon: [{ x: 0, z: 240, r: 78 }],
  saturnia_spires: [{ x: 0, z: 290, r: 78 }],
  hyperion_trench: [{ x: 0, z: 340, r: 78 }],
  orrery_lab: [{ x: 0, z: 120, r: 78 }],
  obsidian_caldera: [{ x: 0, z: 320, r: 78 }],
  aurora_fjord: [{ x: 0, z: 340, r: 78 }],
  orion_ridge: [{ x: 0, z: 620, r: 78 }], // Orion-79 roche_slingshot spawn
};

/** Airborne calibration gate horizontal centers on Aurelia-79 kept uncluttered below. */
const AURELIA_CALIBRATION_GATES: ReadonlyArray<{ x: number; z: number; r: number }> = [
  { x: 0, z: -240, r: 58 },
  { x: 72, z: -565, r: 58 },
  { x: 124, z: -900, r: 58 },
  { x: 45, z: -1230, r: 58 },
  { x: 5, z: -1500, r: 58 },
];

const DEFAULT_COOLDOWN_SEC: Record<SpeederPropKind, number> = {
  slalom_buoy: 2.2,
  skim_rail: 1.8,
  boost_gate: 2.5,
  wind_pylon: 3.5,
};

const HIT_META: Record<SpeederPropKind, { boostGrant: number; label: string }> = {
  slalom_buoy: { boostGrant: 0.16, label: 'SLALOM CLEAN' },
  skim_rail: { boostGrant: 0.24, label: 'RAIL SKIM' },
  boost_gate: { boostGrant: 0.42, label: 'GATE BOOST' },
  wind_pylon: { boostGrant: 0.18, label: 'WIND READ' },
};

function pushExclusion(zones: ExclusionZone[], x: number, z: number, r: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(r) || r <= 0) return;
  zones.push({ x, z, rSq: r * r });
}

function landmarkExclusionRadius(lm: ScenicLandmarkDef): number {
  switch (lm.kind) {
    case 'ice_arch':
    case 'karst_bridge':
    case 'sea_arch':
    case 'desert_arch':
      return Math.max(70, lm.span * 0.62);
    case 'observatory_dome':
    case 'ocean_rig':
    case 'solar_array':
    case 'volcano_vent':
      return Math.max(60, lm.span * 0.9 + 18);
  }
}

function buildExclusions(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig
): ExclusionZone[] {
  const zones: ExclusionZone[] = [];

  for (const sp of BIOME_SPAWN_EXCLUSIONS[biome]) {
    pushExclusion(zones, sp.x, sp.z, sp.r);
  }
  if (biome === 'aurelia_mesa') {
    for (const g of AURELIA_CALIBRATION_GATES) {
      pushExclusion(zones, g.x, g.z, g.r);
    }
  }

  for (const lm of terrain.placeLandmarksForBiome()) {
    pushExclusion(zones, lm.pos.x, lm.pos.z, landmarkExclusionRadius(lm));
  }

  const allWaterfalls = [...terrain.placeWaterfallsForBiome(), ...climate.waterfalls];
  for (const wf of allWaterfalls) {
    const r = Math.max(68, wf.mistRadius * 0.72);
    pushExclusion(zones, wf.topPos.x, wf.topPos.z, r);
    const fx = Number.isFinite(wf.facingDir.x) ? wf.facingDir.x : 0;
    const fz = Number.isFinite(wf.facingDir.z) ? wf.facingDir.z : 1;
    const fLen = Math.hypot(fx, fz) || 1;
    const plungeX = wf.topPos.x + (fx / fLen) * 36;
    const plungeZ = wf.topPos.z + (fz / fLen) * 36;
    pushExclusion(zones, plungeX, plungeZ, Math.max(66, wf.mistRadius * 0.66));
  }

  return zones;
}

function isExcluded(zones: readonly ExclusionZone[], x: number, z: number): boolean {
  for (let i = 0; i < zones.length; i++) {
    const zone = zones[i];
    const dx = x - zone.x;
    const dz = z - zone.z;
    if (dx * dx + dz * dz < zone.rSq) return true;
  }
  return false;
}

function tooCloseToExisting(
  out: readonly SpeederPropDef[],
  x: number,
  z: number,
  minSpacing: number
): boolean {
  const minSq = minSpacing * minSpacing;
  for (let i = 0; i < out.length; i++) {
    const p = out[i];
    const dx = x - p.pos.x;
    const dz = z - p.pos.z;
    if (dx * dx + dz * dz < minSq) return true;
  }
  return false;
}

interface PlacementSpec {
  id: string;
  kind: SpeederPropKind;
  x: number;
  z: number;
  yawRad: number;
  lengthM: number;
  radiusM: number;
  accentHex: string;
  surface: 'water' | 'land';
  minSpacing?: number;
  searchRadius?: number;
  maxSlopeCos?: number;
  cooldownSec?: number;
}

/**
 * Resolve Three.js Y-rotation yaw so local `+Z` faces direction `(dirX, dirZ)`.
 * Under rotation.y = yawRad: local +Z -> (sin(yawRad), 0, cos(yawRad)).
 */
function yawToward(dirX: number, dirZ: number): number {
  return Math.atan2(dirX, dirZ);
}

function createPropPlacer(
  terrain: TerrainField,
  exclusions: readonly ExclusionZone[]
): {
  props: SpeederPropDef[];
  place(spec: PlacementSpec): boolean;
  placeLine(
    prefix: string,
    kind: SpeederPropKind,
    points: ReadonlyArray<readonly [number, number]>,
    opts: {
      surface: 'water' | 'land';
      accentHex: string;
      lengthM: number;
      radiusM: number;
      slalomAlternate?: boolean;
      searchRadius?: number;
      minSpacing?: number;
      maxSlopeCos?: number;
    }
  ): void;
} {
  const props: SpeederPropDef[] = [];

  const canPlaceAt = (
    x: number,
    z: number,
    surface: 'water' | 'land',
    kind: SpeederPropKind,
    yawRad: number,
    lengthM: number,
    minSpacing: number,
    maxSlopeCos: number
  ): { ok: boolean; y: number } => {
    if (isExcluded(exclusions, x, z)) return { ok: false, y: 0 };
    if (tooCloseToExisting(props, x, z, minSpacing)) return { ok: false, y: 0 };

    const groundH = terrain.heightAt(x, z);
    const waterH = terrain.waterHeightAt(x, z);
    const hasWater = waterH > -900;

    if (surface === 'water') {
      if (!hasWater) return { ok: false, y: 0 };
      const depth = waterH - groundH;
      if (depth < 1.2) return { ok: false, y: 0 };
      // Check radial clearance so buoys/gates never clip shoreline cliffs or icebergs.
      const margin = kind === 'boost_gate' ? 9 : kind === 'skim_rail' ? Math.max(8, lengthM * 0.42) : 6;
      const sx = Math.sin(yawRad);
      const sz = Math.cos(yawRad);
      const rx = sz;
      const rz = -sx;
      const c1 = waterH - terrain.heightAt(x + sx * margin, z + sz * margin);
      const c2 = waterH - terrain.heightAt(x - sx * margin, z - sz * margin);
      const c3 = waterH - terrain.heightAt(x + rx * margin, z + rz * margin);
      const c4 = waterH - terrain.heightAt(x - rx * margin, z - rz * margin);
      if (Math.min(c1, c2, c3, c4) < 0.45) return { ok: false, y: 0 };
      return { ok: true, y: waterH };
    }

    // Dry land surface check
    if (hasWater && groundH < waterH + 0.5) return { ok: false, y: 0 };
    const n = terrain.normalAt(x, z);
    if (n.y < maxSlopeCos) return { ok: false, y: 0 };

    if (kind === 'skim_rail') {
      const sx = Math.sin(yawRad);
      const sz = Math.cos(yawRad);
      const half = Math.max(6, lengthM * 0.42);
      const hA = terrain.heightAt(x - sx * half, z - sz * half);
      const hB = terrain.heightAt(x + sx * half, z + sz * half);
      if (hasWater && Math.min(hA, hB) < waterH + 0.25) return { ok: false, y: 0 };
      if (Math.abs(hA - groundH) > 4.2 || Math.abs(hB - groundH) > 4.2) {
        return { ok: false, y: 0 };
      }
      // Anchor rail near the lower average so neither end floats awkwardly over a crest.
      return { ok: true, y: (groundH + Math.min(hA, hB) + Math.max(hA, hB)) / 3 };
    }

    if (kind === 'boost_gate') {
      const rx = Math.cos(yawRad);
      const rz = -Math.sin(yawRad);
      const halfSpan = Math.max(6, lengthM * 0.42);
      const hL = terrain.heightAt(x - rx * halfSpan, z - rz * halfSpan);
      const hR = terrain.heightAt(x + rx * halfSpan, z + rz * halfSpan);
      if (hasWater && Math.min(hL, hR) < waterH + 0.2) return { ok: false, y: 0 };
      if (Math.abs(hL - hR) > 4.5) return { ok: false, y: 0 };
      return { ok: true, y: Math.min(groundH, hL, hR) };
    }

    return { ok: true, y: groundH };
  };

  const place = (spec: PlacementSpec): boolean => {
    const minSpacing = spec.minSpacing ?? (spec.kind === 'slalom_buoy' ? 24 : 28);
    const maxSlopeCos = spec.maxSlopeCos ?? 0.87;
    const searchR = spec.searchRadius ?? 42;

    const first = canPlaceAt(
      spec.x,
      spec.z,
      spec.surface,
      spec.kind,
      spec.yawRad,
      spec.lengthM,
      minSpacing,
      maxSlopeCos
    );
    if (first.ok) {
      props.push({
        id: spec.id,
        kind: spec.kind,
        pos: { x: spec.x, y: first.y, z: spec.z },
        yawRad: spec.yawRad,
        lengthM: spec.lengthM,
        radiusM: spec.radiusM,
        accentHex: spec.accentHex,
        onWater: spec.surface === 'water',
        cooldownSec: spec.cooldownSec ?? DEFAULT_COOLDOWN_SEC[spec.kind],
      });
      return true;
    }

    // Bounded deterministic concentric-ring nudge search around the authored anchor.
    const rings = 5;
    const ringStep = Math.max(8, searchR / rings);
    const angleSteps = 12;
    for (let ring = 1; ring <= rings; ring++) {
      const dist = ring * ringStep;
      for (let a = 0; a < angleSteps; a++) {
        const theta = (a / angleSteps) * Math.PI * 2;
        const cx = spec.x + Math.cos(theta) * dist;
        const cz = spec.z + Math.sin(theta) * dist;
        const probe = canPlaceAt(
          cx,
          cz,
          spec.surface,
          spec.kind,
          spec.yawRad,
          spec.lengthM,
          minSpacing,
          maxSlopeCos
        );
        if (probe.ok) {
          props.push({
            id: spec.id,
            kind: spec.kind,
            pos: { x: cx, y: probe.y, z: cz },
            yawRad: spec.yawRad,
            lengthM: spec.lengthM,
            radiusM: spec.radiusM,
            accentHex: spec.accentHex,
            onWater: spec.surface === 'water',
            cooldownSec: spec.cooldownSec ?? DEFAULT_COOLDOWN_SEC[spec.kind],
          });
          return true;
        }
      }
    }

    return false;
  };

  const placeLine = (
    prefix: string,
    kind: SpeederPropKind,
    points: ReadonlyArray<readonly [number, number]>,
    opts: {
      surface: 'water' | 'land';
      accentHex: string;
      lengthM: number;
      radiusM: number;
      slalomAlternate?: boolean;
      searchRadius?: number;
      minSpacing?: number;
      maxSlopeCos?: number;
    }
  ): void => {
    for (let i = 0; i < points.length; i++) {
      const [px, pz] = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const yaw = Math.hypot(dx, dz) > 0.1 ? yawToward(dx, dz) : 0;
      const offsetSign = opts.slalomAlternate ? (i % 2 === 0 ? 1 : -1) : 0;
      const perpX = Math.cos(yaw) * offsetSign * 9;
      const perpZ = -Math.sin(yaw) * offsetSign * 9;
      place({
        id: `${prefix}_${i + 1}`,
        kind,
        x: px + perpX,
        z: pz + perpZ,
        yawRad: yaw,
        lengthM: opts.lengthM,
        radiusM: opts.radiusM,
        accentHex: opts.accentHex,
        surface: opts.surface,
        searchRadius: opts.searchRadius,
        minSpacing: opts.minSpacing,
        maxSlopeCos: opts.maxSlopeCos,
      });
    }
  };

  return { props, place, placeLine };
}

/**
 * Deterministic amphibious speeder courses spanning land, open water, and shoreline
 * transitions across all 7 terrain biomes (covering all 8 playable worlds).
 * Strictly clear of aircraft spawns, calibration gates, waterfalls, and landmark cores.
 */
export function getSpeederPropsForBiome(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig
): SpeederPropDef[] {
  const palette = BIOME_PALETTES[biome];
  const exclusions = buildExclusions(biome, terrain, climate);
  const { props, place, placeLine } = createPropPlacer(terrain, exclusions);

  switch (biome) {
    case 'aurelia_mesa': {
      // East alpine tarn slalom course (clear of calibration gates & arches)
      placeLine(
        'aurelia_buoy_e',
        'slalom_buoy',
        [
          [145, 70],
          [175, -20],
          [148, -110],
          [180, -200],
          [158, -285],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.2,
          slalomAlternate: true,
        }
      );
      // South-west tarn buoy run (well clear of Orion spawn at (0, 620) & alpine_wf_1)
      placeLine(
        'aurelia_buoy_sw',
        'slalom_buoy',
        [
          [-130, 210],
          [-145, 110],
          [-132, 15],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.2,
        }
      );
      // Water boost gates welcoming Hoverboard & Windsurf along the tarn lanes
      place({
        id: 'aurelia_gate_tarn_entry',
        kind: 'boost_gate',
        x: 162,
        z: 20,
        yawRad: yawToward(0.25, -1),
        lengthM: 18,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'aurelia_gate_tarn_north',
        kind: 'boost_gate',
        x: 170,
        z: -245,
        yawRad: yawToward(-0.18, -1),
        lengthM: 18,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      // A low shelf north of the hydro-pier. Face along the shore so a
      // rider can pass under the header from either side of the bank.
      place({
        id: 'aurelia_gate_shore_e',
        kind: 'boost_gate',
        x: 169,
        z: 368,
        yawRad: yawToward(0.342, 0.94),
        lengthM: 17,
        radiusM: 9.5,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 48,
        maxSlopeCos: 0.85,
      });
      // East low shore & alpine snow bench skim rails
      place({
        id: 'aurelia_rail_shore_e',
        kind: 'skim_rail',
        x: 194,
        z: 186,
        yawRad: yawToward(0.16, -0.99),
        lengthM: 26,
        radiusM: 2.8,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 50,
        maxSlopeCos: 0.86,
      });
      // Follow the snow bench contours. On the rougher shelves the
      // rendered terrain spans much larger cells than the rail is wide.
      place({
        id: 'aurelia_rail_bench_e1',
        kind: 'skim_rail',
        x: 327,
        z: 222,
        yawRad: yawToward(0.914, 0.407),
        lengthM: 30,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 55,
      });
      place({
        id: 'aurelia_rail_bench_e2',
        kind: 'skim_rail',
        x: 348,
        z: 271,
        yawRad: yawToward(-0.741, 0.672),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 55,
      });
      place({
        id: 'aurelia_rail_bench_w',
        kind: 'skim_rail',
        x: -300,
        z: 325,
        yawRad: yawToward(1, 0),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 55,
      });
      // Tall animated windsock pylons (water + shoreline transition + high bench)
      place({
        id: 'aurelia_wind_tarn_1',
        kind: 'wind_pylon',
        x: 112,
        z: -65,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'aurelia_wind_tarn_2',
        kind: 'wind_pylon',
        x: -102,
        z: 158,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'aurelia_wind_shore_s',
        kind: 'wind_pylon',
        x: -80,
        z: 400,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 55,
      });
      place({
        id: 'aurelia_wind_bench_e',
        kind: 'wind_pylon',
        x: 348,
        z: 242,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 55,
      });
      break;
    }

    case 'calypso_canyon': {
      // North flooded rainforest delta lagoon slalom (clear of jungle_wf_1/2/3 & karst bridges)
      placeLine(
        'calypso_buoy_n',
        'slalom_buoy',
        [
          [-165, -315],
          [-132, -368],
          [-98, -412],
          [-182, -415],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.2,
          searchRadius: 48,
        }
      );
      // South delta lagoon run (clear of spawn (0, 240) & jungle_wf_4 (128, 32))
      placeLine(
        'calypso_buoy_s',
        'slalom_buoy',
        [
          [-12, 82],
          [34, 118],
          [72, 152],
          [118, 162],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.2,
          searchRadius: 48,
        }
      );
      // Water boost gates
      place({
        id: 'calypso_gate_delta_s',
        kind: 'boost_gate',
        x: 18,
        z: 108,
        yawRad: yawToward(0.76, 0.65),
        lengthM: 18,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
        searchRadius: 48,
      });
      place({
        id: 'calypso_gate_delta_n',
        kind: 'boost_gate',
        x: -146,
        z: -355,
        yawRad: yawToward(0.45, -0.89),
        lengthM: 18,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
        searchRadius: 48,
      });
      // Flat Roraima tepui mesa skim-rail parks (east & west tabletop plateaus)
      place({
        id: 'calypso_rail_tepui_e1',
        kind: 'skim_rail',
        x: 215,
        z: -215,
        yawRad: yawToward(0.8, 0.6),
        lengthM: 30,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 60,
      });
      place({
        id: 'calypso_rail_tepui_e2',
        kind: 'skim_rail',
        x: 381,
        z: -163,
        yawRad: yawToward(0.95, 0.3),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 60,
      });
      place({
        id: 'calypso_rail_tepui_w',
        kind: 'skim_rail',
        x: -315,
        z: -185,
        yawRad: yawToward(0.2, 0.98),
        lengthM: 30,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 60,
      });
      place({
        id: 'calypso_gate_tepui_e',
        kind: 'boost_gate',
        x: 305,
        z: -620,
        yawRad: yawToward(0.15, -0.98),
        lengthM: 18,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 65,
      });
      place({
        id: 'calypso_rail_tepui_ne',
        kind: 'skim_rail',
        x: 375,
        z: -645,
        yawRad: yawToward(0.0, 1.0),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 60,
      });
      // Wind pylons on flooded delta + tepui plateau rims
      place({
        id: 'calypso_wind_delta_s',
        kind: 'wind_pylon',
        x: -32,
        z: 162,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'water',
        searchRadius: 48,
      });
      place({
        id: 'calypso_wind_delta_n',
        kind: 'wind_pylon',
        x: -116,
        z: -332,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'water',
        searchRadius: 48,
      });
      place({
        id: 'calypso_wind_tepui_e',
        kind: 'wind_pylon',
        x: 245,
        z: -145,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 55,
      });
      break;
    }

    case 'saturnia_spires': {
      // Sweeping Bora-Bora turquoise coral lagoon slalom into outer ocean corridor
      placeLine(
        'pelagia_buoy_lagoon',
        'slalom_buoy',
        [
          [32, -85],
          [38, -175],
          [35, -265],
          [55, -355],
          [115, -412],
          [215, -438],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.5,
          slalomAlternate: true,
        }
      );
      // Outer eastern ocean windsurf speed run toward the coral motu beach
      placeLine(
        'pelagia_buoy_motu_approach',
        'slalom_buoy',
        [
          [292, -335],
          [332, -382],
        ],
        {
          surface: 'water',
          accentHex: palette.secondary,
          lengthM: 2,
          radiusM: 6.5,
        }
      );
      // Lagoon & shoreline transition boost gates
      place({
        id: 'pelagia_gate_lagoon_1',
        kind: 'boost_gate',
        x: 34,
        z: -130,
        yawRad: yawToward(0.05, -1),
        lengthM: 20,
        radiusM: 10.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'pelagia_gate_lagoon_2',
        kind: 'boost_gate',
        x: 158,
        z: -425,
        yawRad: yawToward(0.95, -0.3),
        lengthM: 20,
        radiusM: 10.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      // The western path along the runway is the chimney wall run. Give
      // riders the palm-side strip east of the apron and the kicker.
      place({
        id: 'pelagia_gate_motu_shore',
        kind: 'boost_gate',
        x: 466,
        z: -394,
        yawRad: yawToward(0.15, -0.99),
        lengthM: 18,
        radiusM: 9.5,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      // Each end of the Motu runway has a clear run beside its jump.
      place({
        id: 'pelagia_rail_motu_1',
        kind: 'skim_rail',
        x: 438,
        z: -480,
        yawRad: yawToward(0.05, 1),
        lengthM: 32,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      place({
        id: 'pelagia_rail_motu_2',
        kind: 'skim_rail',
        x: 416,
        z: -378,
        yawRad: yawToward(-0.1, 0.99),
        lengthM: 30,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 45,
      });
      // Northeast reef islet skim rail
      place({
        id: 'pelagia_rail_islet_ne',
        kind: 'skim_rail',
        x: 295,
        z: -705,
        yawRad: yawToward(0.9, -0.42),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      // Tall animated ocean & beach wind socks for apparent-wind reading
      place({
        id: 'pelagia_wind_lagoon_1',
        kind: 'wind_pylon',
        x: -22,
        z: -145,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'pelagia_wind_lagoon_2',
        kind: 'wind_pylon',
        x: 248,
        z: -355,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'pelagia_wind_motu_1',
        kind: 'wind_pylon',
        x: 456,
        z: -422,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 40,
      });
      place({
        id: 'pelagia_wind_islet_ne',
        kind: 'wind_pylon',
        x: 344,
        z: -656,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      break;
    }

    case 'hyperion_trench': {
      // Artesian spring oasis caldera water slalom (clear of oasis_wf_1/2 & arches)
      placeLine(
        'sahara_buoy_oasis',
        'slalom_buoy',
        [
          [-148, -325],
          [-92, -310],
          [-35, -338],
          [-15, -395],
          [-48, -455],
        ],
        {
          surface: 'water',
          accentHex: palette.secondary,
          lengthM: 2,
          radiusM: 6.0,
          searchRadius: 46,
        }
      );
      place({
        id: 'sahara_gate_oasis',
        kind: 'boost_gate',
        x: -78,
        z: -378,
        yawRad: yawToward(0.6, -0.8),
        lengthM: 17,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'water',
        searchRadius: 48,
      });
      // Shoreline transition gate & windsock leading from oasis toward salt playa
      place({
        id: 'sahara_gate_playa_entry',
        kind: 'boost_gate',
        x: 277,
        z: -281,
        yawRad: yawToward(1.0, 0.08),
        lengthM: 19,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 48,
      });
      // Keep the rails outside the two Bonneville tables. The last
      // two line up through the east gate for a continuous carve.
      place({
        id: 'sahara_rail_playa_1',
        kind: 'skim_rail',
        x: 344,
        z: -312,
        yawRad: yawToward(0.98, 0.2),
        lengthM: 34,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      place({
        id: 'sahara_rail_playa_2',
        kind: 'skim_rail',
        x: 436,
        z: -292,
        yawRad: yawToward(0.6, 0.8),
        lengthM: 34,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 45,
      });
      place({
        id: 'sahara_rail_playa_3',
        kind: 'skim_rail',
        x: 452,
        z: -214,
        yawRad: yawToward(-0.15, 0.99),
        lengthM: 30,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 50,
      });
      place({
        id: 'sahara_gate_playa_east',
        kind: 'boost_gate',
        x: 445,
        z: -252,
        yawRad: yawToward(0.1, 0.99),
        lengthM: 19,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 48,
      });
      // Outer northern dune erg rail
      place({
        id: 'sahara_rail_dune_n',
        kind: 'skim_rail',
        x: 143,
        z: -685,
        yawRad: yawToward(0.88, -0.47),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 55,
      });
      // Wind pylons across oasis shore & salt playa
      place({
        id: 'sahara_wind_oasis_shore',
        kind: 'wind_pylon',
        x: 48,
        z: -392,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 45,
      });
      place({
        id: 'sahara_wind_oasis_water',
        kind: 'wind_pylon',
        x: -115,
        z: -412,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.secondary,
        surface: 'water',
        searchRadius: 48,
      });
      place({
        id: 'sahara_wind_playa_1',
        kind: 'wind_pylon',
        x: 388,
        z: -348,
        yawRad: 0,
        lengthM: 4,
        radiusM: 9.5,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      break;
    }

    case 'orrery_lab': {
      // Southern coral atoll open-water slalom course (clear of gaia_sea_arch_south (35, 340))
      placeLine(
        'gaia_buoy_atoll_sw',
        'slalom_buoy',
        [
          [-265, 470],
          [-185, 475],
          [-105, 470],
          [-20, 465],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.5,
          slalomAlternate: true,
        }
      );
      // Northern alpine tarn/river water pocket
      placeLine(
        'gaia_buoy_north',
        'slalom_buoy',
        [
          [-148, -320],
          [-132, -225],
          [-148, -125],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.2,
          searchRadius: 48,
        }
      );
      place({
        id: 'gaia_gate_atoll_s',
        kind: 'boost_gate',
        x: -125,
        z: 485,
        yawRad: yawToward(1.0, -0.04),
        lengthM: 20,
        radiusM: 10.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'gaia_gate_atoll_e',
        kind: 'boost_gate',
        x: 135,
        z: 465,
        yawRad: yawToward(0.95, -0.3),
        lengthM: 20,
        radiusM: 10.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      // Eastern mirror salt playa skim rails (flat normal.y = 1.00, clear of solar tower at (318, -255))
      place({
        id: 'gaia_rail_playa_1',
        kind: 'skim_rail',
        x: 415,
        z: -248,
        yawRad: yawToward(0.98, 0.2),
        lengthM: 32,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 50,
      });
      place({
        id: 'gaia_rail_playa_2',
        kind: 'skim_rail',
        x: 545,
        z: -232,
        yawRad: yawToward(0.9, -0.44),
        lengthM: 34,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 55,
      });
      place({
        id: 'gaia_gate_playa',
        kind: 'boost_gate',
        x: 454,
        z: -239,
        yawRad: yawToward(0.94, 0.344),
        lengthM: 19,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 50,
      });
      // Central meadow spine skim rails overlooking western river basin
      place({
        id: 'gaia_rail_meadow_1',
        kind: 'skim_rail',
        x: -18,
        z: -255,
        yawRad: yawToward(0.18, 0.98),
        lengthM: 30,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 48,
      });
      place({
        id: 'gaia_rail_meadow_2',
        kind: 'skim_rail',
        x: 24,
        z: -205,
        yawRad: yawToward(0.28, 0.96),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 48,
      });
      // Wind pylons across ocean lagoon, meadow ridge, and eastern salt playa
      place({
        id: 'gaia_wind_atoll',
        kind: 'wind_pylon',
        x: -60,
        z: 502,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'gaia_wind_meadow',
        kind: 'wind_pylon',
        x: -45,
        z: -315,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 48,
      });
      place({
        id: 'gaia_wind_playa',
        kind: 'wind_pylon',
        x: 595,
        z: -258,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 50,
      });
      break;
    }

    case 'obsidian_caldera': {
      // North crater-lake moat arc sweeping past the central obsidian island
      placeLine(
        'vulcan_buoy_moat_n',
        'slalom_buoy',
        [
          [-215, -720],
          [-125, -772],
          [-22, -782],
          [85, -768],
          [182, -718],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.4,
          slalomAlternate: true,
        }
      );
      // South crater-lake moat arc (clear of central vent (10, -460) & spawn (0, 320))
      placeLine(
        'vulcan_buoy_moat_s',
        'slalom_buoy',
        [
          [-195, -210],
          [-95, -162],
          [20, -155],
          [135, -182],
        ],
        {
          surface: 'water',
          accentHex: palette.secondary,
          lengthM: 2,
          radiusM: 6.4,
        }
      );
      // Crater moat boost gates
      place({
        id: 'vulcan_gate_moat_n',
        kind: 'boost_gate',
        x: -72,
        z: -778,
        yawRad: yawToward(0.98, 0.16),
        lengthM: 19,
        radiusM: 10.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'vulcan_gate_moat_s',
        kind: 'boost_gate',
        x: -36,
        z: -158,
        yawRad: yawToward(0.99, 0.1),
        lengthM: 19,
        radiusM: 10.5,
        accentHex: palette.primary,
        surface: 'water',
      });
      // Central obsidian island low-shoreline rail transition (outside vent radius >= 82m)
      place({
        id: 'vulcan_rail_island_shore',
        kind: 'skim_rail',
        x: 98,
        z: -412,
        yawRad: yawToward(0.28, 0.96),
        lengthM: 24,
        radiusM: 2.8,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 42,
      });
      // Wide flat outer basalt shoulders (west & east rim plateaus)
      place({
        id: 'vulcan_rail_basalt_w',
        kind: 'skim_rail',
        x: -608,
        z: -918,
        yawRad: yawToward(0.32, 0.95),
        lengthM: 32,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 60,
      });
      place({
        id: 'vulcan_rail_basalt_e',
        kind: 'skim_rail',
        x: 645,
        z: -935,
        yawRad: yawToward(0.15, 0.99),
        lengthM: 32,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 60,
      });
      place({
        id: 'vulcan_gate_basalt_e',
        kind: 'boost_gate',
        x: 622,
        z: -992,
        yawRad: yawToward(0.2, 0.98),
        lengthM: 19,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 60,
      });
      // Geothermal moat & basalt wind pylons
      place({
        id: 'vulcan_wind_moat_n',
        kind: 'wind_pylon',
        x: 32,
        z: -742,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'vulcan_wind_moat_s',
        kind: 'wind_pylon',
        x: 78,
        z: -205,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'water',
      });
      place({
        id: 'vulcan_wind_island_shore',
        kind: 'wind_pylon',
        x: -36,
        z: -548,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 45,
      });
      break;
    }

    case 'aurora_fjord': {
      // Polar twilight glacial fjord slalom lines (clear of ice arch, oil rig, waterfalls & spawn)
      placeLine(
        'borealis_buoy_mid',
        'slalom_buoy',
        [
          [-35, -445],
          [-22, -525],
          [-45, -605],
          [-18, -685],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.4,
          slalomAlternate: true,
        }
      );
      // South fjord & arctic bay approach run
      placeLine(
        'borealis_buoy_s',
        'slalom_buoy',
        [
          [32, -165],
          [12, -75],
          [-18, 25],
          [10, 120],
        ],
        {
          surface: 'water',
          accentHex: palette.secondary,
          lengthM: 2,
          radiusM: 6.4,
          slalomAlternate: true,
        }
      );
      // Fjord water boost gates
      place({
        id: 'borealis_gate_fjord_n',
        kind: 'boost_gate',
        x: -32,
        z: -565,
        yawRad: yawToward(-0.18, -0.98),
        lengthM: 20,
        radiusM: 10.5,
        accentHex: palette.primary,
        surface: 'water',
      });
      place({
        id: 'borealis_gate_fjord_s',
        kind: 'boost_gate',
        x: -5,
        z: -22,
        yawRad: yawToward(-0.24, 0.97),
        lengthM: 20,
        radiusM: 10.5,
        accentHex: palette.secondary,
        surface: 'water',
      });
      // Flat tabular icebergs rising directly out of the fjord water
      place({
        id: 'borealis_rail_berg_w1',
        kind: 'skim_rail',
        x: -164,
        z: -506,
        yawRad: yawToward(1, 0.07),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 42,
      });
      // Use the east-west shelf above the cavern scan and its launch ramp.
      place({
        id: 'borealis_rail_berg_e1',
        kind: 'skim_rail',
        x: 142,
        z: -126,
        yawRad: yawToward(0.987, 0.159),
        lengthM: 28,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 42,
      });
      // The rail and gate approach opposite sides of the southern kicker.
      place({
        id: 'borealis_rail_ice_s',
        kind: 'skim_rail',
        x: 328,
        z: 762,
        yawRad: yawToward(0.468, 0.884),
        lengthM: 34,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 48,
      });
      // Follow the long diagonal of the flat shelf to keep both low
      // approaches above the lip of the iceberg and clear of the kicker.
      place({
        id: 'borealis_gate_ice_s',
        kind: 'boost_gate',
        x: 286.75,
        z: 766.5,
        yawRad: yawToward(0.755, 0.656),
        lengthM: 19,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 48,
      });
      // Tall animated polar windsock pylons (fjord water + iceberg + south sea-ice shelf)
      place({
        id: 'borealis_wind_fjord_n',
        kind: 'wind_pylon',
        x: 42,
        z: -495,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'water',
      });
      place({
        id: 'borealis_wind_fjord_s',
        kind: 'wind_pylon',
        x: -68,
        z: 65,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      place({
        id: 'borealis_wind_berg_n',
        kind: 'wind_pylon',
        x: -146,
        z: -742,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 45,
      });
      place({
        id: 'borealis_wind_ice_s',
        kind: 'wind_pylon',
        x: 355,
        z: 770,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 45,
      });
      break;
    }

    case 'orion_ridge': {
      // Sapphire glacial crater tarn slalom lanes (clear of Roche spawn (0, 620) & arches)
      placeLine(
        'orion_buoy_e',
        'slalom_buoy',
        [
          [115, 110],
          [140, 15],
          [125, -85],
          [150, -185],
          [130, -285],
        ],
        {
          surface: 'water',
          accentHex: palette.primary,
          lengthM: 2,
          radiusM: 6.4,
          slalomAlternate: true,
        }
      );
      placeLine(
        'orion_buoy_w',
        'slalom_buoy',
        [
          [-135, 220],
          [-160, 115],
          [-145, 10],
          [-165, -95],
        ],
        {
          surface: 'water',
          accentHex: palette.secondary,
          lengthM: 2,
          radiusM: 6.4,
          slalomAlternate: true,
        }
      );
      // Crater tarn boost gates aligned with the twin-spire sightline
      place({
        id: 'orion_gate_tarn_s',
        kind: 'boost_gate',
        x: 132,
        z: -35,
        yawRad: yawToward(-0.15, -0.99),
        lengthM: 19,
        radiusM: 10.2,
        accentHex: palette.primary,
        surface: 'water',
      });
      place({
        id: 'orion_gate_tarn_n',
        kind: 'boost_gate',
        x: -152,
        z: -42,
        yawRad: yawToward(-0.12, -0.99),
        lengthM: 19,
        radiusM: 10.2,
        accentHex: palette.secondary,
        surface: 'water',
      });
      // Twilight shore ice-shelf skim rails & windsock pylons
      place({
        id: 'orion_rail_west',
        kind: 'skim_rail',
        x: -241,
        z: 306,
        yawRad: yawToward(0.18, -0.98),
        lengthM: 32,
        radiusM: 3.0,
        accentHex: palette.primary,
        surface: 'land',
        searchRadius: 56,
      });
      place({
        id: 'orion_rail_east',
        kind: 'skim_rail',
        x: 266,
        z: 274,
        yawRad: yawToward(-0.18, -0.98),
        lengthM: 32,
        radiusM: 3.0,
        accentHex: palette.secondary,
        surface: 'land',
        searchRadius: 56,
      });
      place({
        id: 'orion_wind_tarn_w',
        kind: 'wind_pylon',
        x: -110,
        z: -265,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.primary,
        surface: 'water',
      });
      place({
        id: 'orion_wind_tarn_e',
        kind: 'wind_pylon',
        x: 92,
        z: 185,
        yawRad: 0,
        lengthM: 4,
        radiusM: 10,
        accentHex: palette.secondary,
        surface: 'water',
      });
      break;
    }

    default:
      assertNever(biome, 'TerrainBiomeId');
  }

  return props;
}

/**
 * Closest-point-squared in XZ between point (px, pz) and line segment (ax, az) -> (bx, bz).
 */
function distSqPointToSegmentXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-8) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  const t = clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1);
  const cx = ax + abx * t;
  const cz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

function segmentsIntersectXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): boolean {
  const o1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const o2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const o3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const o4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  return ((o1 >= 0 && o2 <= 0) || (o1 <= 0 && o2 >= 0)) &&
    ((o3 >= 0 && o4 <= 0) || (o3 <= 0 && o4 >= 0));
}

function distSqSegmentToSegmentXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): number {
  if (segmentsIntersectXZ(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  let best = distSqPointToSegmentXZ(ax, az, cx, cz, dx, dz);
  const d2 = distSqPointToSegmentXZ(bx, bz, cx, cz, dx, dz);
  if (d2 < best) best = d2;
  const d3 = distSqPointToSegmentXZ(cx, cz, ax, az, bx, bz);
  if (d3 < best) best = d3;
  const d4 = distSqPointToSegmentXZ(dx, dz, ax, az, bx, bz);
  if (d4 < best) best = d4;
  return best;
}

/**
 * Create a zero-GC collision & cooldown runtime for speeder course props.
 */
export function createSpeederPropRuntime(
  props: readonly SpeederPropDef[]
): SpeederPropRuntime {
  const count = props.length;
  const lastTriggerTime = new Float64Array(count);
  const fwdX = new Float64Array(count);
  const fwdZ = new Float64Array(count);
  const rightX = new Float64Array(count);
  const rightZ = new Float64Array(count);

  for (let i = 0; i < count; i++) {
    const yaw = props[i].yawRad;
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    // Matches Three.js rotation.y = yawRad: local +Z -> (sin, 0, cos), local +X -> (cos, 0, -sin)
    fwdX[i] = sy;
    fwdZ[i] = cy;
    rightX[i] = cy;
    rightZ[i] = -sy;
    lastTriggerTime[i] = -Infinity;
  }

  const reusableHit: SpeederPropHit = {
    id: '',
    kind: 'slalom_buoy',
    boostGrant: 0,
    label: '',
    accentHex: '',
  };

  return {
    props,

    resetCooldowns(): void {
      for (let i = 0; i < count; i++) {
        lastTriggerTime[i] = -Infinity;
      }
    },

    checkTrigger(
      pos: Vec3,
      prevPos: Vec3,
      speed: number,
      simTime: number
    ): SpeederPropHit | null {
      if (count === 0) return null;
      if (!Number.isFinite(speed) || speed < 0.5) return null;
      const tNow = Number.isFinite(simTime) ? simTime : 0;

      const x0 = prevPos.x;
      const y0 = prevPos.y;
      const z0 = prevPos.z;
      const x1 = pos.x;
      const y1 = pos.y;
      const z1 = pos.z;
      const minY = y0 < y1 ? y0 : y1;
      const maxY = y0 > y1 ? y0 : y1;

      for (let i = 0; i < count; i++) {
        const p = props[i];
        if (tNow - lastTriggerTime[i] < p.cooldownSec) continue;

        const py = p.pos.y;
        const fx = fwdX[i];
        const fz = fwdZ[i];
        const rx = rightX[i];
        const rz = rightZ[i];

        let hit = false;

        if (p.kind === 'boost_gate') {
          if (maxY >= py - 2.5 && minY <= py + p.radiusM + 2.5) {
            const d0 = (x0 - p.pos.x) * fx + (z0 - p.pos.z) * fz;
            const d1 = (x1 - p.pos.x) * fx + (z1 - p.pos.z) * fz;
            const halfSpan = Math.max(4, p.lengthM * 0.5);
            const crossesPlane = (d0 <= 0 && d1 >= 0) || (d0 >= 0 && d1 <= 0);
            if (crossesPlane && Math.abs(d1 - d0) > 1e-5) {
              const frac = clamp(-d0 / (d1 - d0), 0, 1);
              const ix = x0 + (x1 - x0) * frac;
              const iz = z0 + (z1 - z0) * frac;
              const lat = (ix - p.pos.x) * rx + (iz - p.pos.z) * rz;
              if (Math.abs(lat) <= halfSpan) hit = true;
            } else if (Math.abs(d1) <= 2.4) {
              const lat = (x1 - p.pos.x) * rx + (z1 - p.pos.z) * rz;
              if (Math.abs(lat) <= halfSpan) hit = true;
            }
          }
        } else if (p.kind === 'skim_rail') {
          if (maxY >= py - 2.5 && minY <= py + 5.8) {
            const halfLen = Math.max(4, p.lengthM * 0.5);
            const ax = p.pos.x - fx * halfLen;
            const az = p.pos.z - fz * halfLen;
            const bx = p.pos.x + fx * halfLen;
            const bz = p.pos.z + fz * halfLen;
            const r = Math.max(1.8, p.radiusM);
            if (distSqSegmentToSegmentXZ(x0, z0, x1, z1, ax, az, bx, bz) <= r * r) {
              hit = true;
            }
          }
        } else if (p.kind === 'slalom_buoy') {
          if (maxY >= py - 3.0 && minY <= py + 8.5) {
            const r = Math.max(2.5, p.radiusM);
            if (distSqPointToSegmentXZ(p.pos.x, p.pos.z, x0, z0, x1, z1) <= r * r) {
              hit = true;
            }
          }
        } else {
          // wind_pylon
          if (maxY >= py - 3.0 && minY <= py + 18.0) {
            const r = Math.max(4.0, p.radiusM);
            if (distSqPointToSegmentXZ(p.pos.x, p.pos.z, x0, z0, x1, z1) <= r * r) {
              hit = true;
            }
          }
        }

        if (hit) {
          lastTriggerTime[i] = tNow;
          const meta = HIT_META[p.kind];
          reusableHit.id = p.id;
          reusableHit.kind = p.kind;
          reusableHit.boostGrant = meta.boostGrant;
          reusableHit.label = meta.label;
          reusableHit.accentHex = p.accentHex;
          return reusableHit;
        }
      }

      return null;
    },
  };
}
