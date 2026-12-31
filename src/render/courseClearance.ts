import type { ClimateConfig } from '../sim/climate';
import { PARKOUR_COURSES_A, type ParkourCourse } from '../sim/surface/parkourCoursesA';
import { PARKOUR_COURSES_B } from '../sim/surface/parkourCoursesB';
import { getCompiledGroundRampsForBiome } from '../sim/surface/groundRampsData';
import { withSideRoute } from '../sim/surface/sideRoutes';
import { getSpeederPropsForBiome } from '../sim/surface/speederPropsData';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';

const courses: readonly ParkourCourse[] = [...PARKOUR_COURSES_A, ...PARKOUR_COURSES_B];
type Point = { x: number; z: number };

export function getBiomeParkourAnchors(biome: TerrainBiomeId): Point[] {
  const course = courses.find(c => c.biome === biome);
  return course ? [course.startPos, ...course.pieces, course.finishPos] : [];
}

export function getBiomeRoute(terrain: TerrainField): ParkourCourse | undefined {
  const base = courses.find(c => c.biome === terrain.config.biome);
  return base && withSideRoute(base, terrain);
}

// Ground launch ramps also enter the foot courses. Their entry lips
// approach zero height, so test the entire footprint, including its rim.
export function rampClearance(biome: TerrainBiomeId) {
  const ramps = getCompiledGroundRampsForBiome(biome);
  return (x: number, z: number, margin: number) => {
    for (const p of ramps) {
      const dx = x - p.def.x, dz = z - p.def.z;
      if (dx * dx + dz * dz > (p.boundR + margin) ** 2) continue;
      if (Math.abs(p.rx * dx + p.rz * dz) < p.halfW + margin &&
          Math.abs(p.fx * dx + p.fz * dz) < p.halfL + margin) return false;
    }
    return true;
  };
}

/** Preserve the opening and both approaches, including the ramped rail ends.
 *  Use resolved anchors since shoreline and slope tests can move a gate. */
export function trackClearance(terrain: TerrainField, climate: ClimateConfig) {
  const tracks = getSpeederPropsForBiome(terrain.config.biome, terrain, climate)
    .filter(p => p.kind === 'skim_rail' || p.kind === 'boost_gate')
    .map(p => ({
      x: p.pos.x, z: p.pos.z, sin: Math.sin(p.yawRad), cos: Math.cos(p.yawRad),
      gate: p.kind === 'boost_gate', half: p.lengthM / 2,
    }));
  return (x: number, z: number, radius: number) => {
    for (const p of tracks) {
      const dx = x - p.x, dz = z - p.z;
      if (dx * dx + dz * dz > (p.half + Math.SQRT2 * radius + 18) ** 2) continue;
      const across = Math.abs(p.cos * dx - p.sin * dz);
      const along = Math.abs(p.sin * dx + p.cos * dz);
      if (p.gate && across < p.half + 1.3 + radius && along < 1.8 + radius) return false;
      if (across < (p.gate ? 4 : 2) + radius && along < (p.gate ? 18 : p.half + 8.3) + radius) return false;
    }
    return true;
  };
}

/**
 * Check both the rotated landing surfaces and the space in flight between
 * them. A loose box skips distant trees before testing individual pieces.
 */
export function courseClearance(terrain: TerrainField, startClearance = 6) {
  const course = getBiomeRoute(terrain);
  const clearsRamp = rampClearance(terrain.config.biome);
  if (!course) return clearsRamp;
  const pieces = course.pieces.map(p => p.obb);
  const segments: Array<{ x: number; z: number; dx: number; dz: number; inv: number }> = [];
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  function include(x: number, z: number, radius = 0) {
    x0 = Math.min(x0, x - radius);
    z0 = Math.min(z0, z - radius);
    x1 = Math.max(x1, x + radius);
    z1 = Math.max(z1, z + radius);
  }
  for (const p of pieces) include(p.cx, p.cz, Math.hypot(p.hx, p.hz));
  for (const path of [course.waypoints, course.alternateWaypoints]) {
    if (!path) continue;
    let { x, z } = course.startPos;
    include(x, z, startClearance);
    for (const next of [...path, course.finishPos]) {
      const dx = next.x - x, dz = next.z - z;
      segments.push({ x, z, dx, dz, inv: 1 / Math.max(1e-6, dx * dx + dz * dz) });
      x = next.x;
      z = next.z;
      include(x, z);
    }
  }
  return (x: number, z: number, radius: number) => {
    const margin = radius + 2.5;
    if (!clearsRamp(x, z, margin)) return false;
    if (x < x0 - margin || x > x1 + margin || z < z0 - margin || z > z1 + margin) return true;
    const { startPos } = course;
    if ((x - startPos.x) ** 2 + (z - startPos.z) ** 2 < (startClearance + margin) ** 2) return false;
    const marginSq = margin * margin;
    for (const p of pieces) {
      const dx = x - p.cx, dz = z - p.cz;
      const across = Math.max(0, Math.abs(p.rx * dx + p.rz * dz) - p.hx);
      const along = Math.max(0, Math.abs(p.fx * dx + p.fz * dz) - p.hz);
      if (across * across + along * along < marginSq) return false;
    }
    for (const p of segments) {
      const dx = x - p.x, dz = z - p.z;
      const t = Math.min(1, Math.max(0, (dx * p.dx + dz * p.dz) * p.inv));
      if ((dx - p.dx * t) ** 2 + (dz - p.dz * t) ** 2 < marginSq) return false;
    }
    return true;
  };
}
