import { smoothstep, vAddScaled, vDot, vec3, vNorm, type Vec3 } from './math';
import { surfaceAt, type SwellSample } from './swell';
import type { TerrainField } from './terrain';

const perimeter = Array.from({ length: 8 }, (_, i) => ({
  x: Math.cos(i * Math.PI / 4), z: Math.sin(i * Math.PI / 4),
}));

interface ContactFace { normal: Vec3; weight: number }
export interface HullSupport extends SwellSample {
  faces?: ContactFace[];
}

/** The keel sets touch depth and material velocity. The wetted pad spreads
 * the impulse over a disc. By the divergence theorem the mean gradient of
 * the surface over a disc is its height integrated against the outward
 * normal around the perimeter, divided by the area. Eight samples integrate
 * a planar slope exactly. The shoes span 44% of the wing, giving stock Sol
 * a 15.8 m² contact patch, close to its 16 m² lifting area. */
export function hullSupport(field: TerrainField, pos: Vec3, time: number, span: number, sea: SwellSample): HullSupport {
  if (field.config.biome !== 'saturnia_spires' && field.config.biome !== 'orrery_lab') return sea;
  const radius = .22 * span;
  if (!(radius > 0)) return sea;
  const centre = sea.normal;
  const faces = [{ normal: centre, weight: 1 }];
  let dx = 0, dz = 0;
  for (const dir of perimeter) {
    const x = pos.x + radius * dir.x, z = pos.z + radius * dir.z;
    const { height, normal } = surfaceAt(field, x, z, time);
    // A dry edge carries no water load. Rock contact remains a separate
    // constraint against the analytic bed at the keel.
    const wet = smoothstep(.05, .35, height - field.heightAt(x, z));
    if (!wet) continue;
    const rise = height - sea.height;
    dx += dir.x * rise * wet;
    dz += dir.z * rise * wet;
    // As a crease crosses the keel, both adjacent faces can constrain
    // departure. Find the horizontal distance to the intersection of
    // their two planes. Taper the neighbour's influence toward the rim.
    const sx = normal.x / normal.y, sz = normal.z / normal.y;
    const slope = Math.hypot(sx - centre.x / centre.y, sz - centre.z / centre.y);
    if (slope < 1e-6) continue;
    const gap = rise + radius * (sx * dir.x + sz * dir.z);
    const distance = Math.abs(gap) / slope;
    if (distance < radius) faces.push({ normal, weight: wet * (1 - distance / radius) ** 2 });
  }
  return { ...sea, faces, normal: vNorm(vec3(-dx, radius * perimeter.length / 2, -dz)) };
}

/** Unilateral constraints in the moving water frame. Apply the strongest
 * inward component only once, even when several probes hit the same face.
 * Finish on the keel tangent if necessary. Each projection removes energy. */
export function clearKeel(relative: Vec3, faces: ContactFace[]) {
  const keel = faces[0].normal;
  let active = keel, correction = 0;
  for (const { normal, weight } of faces) {
    const inward = -vDot(relative, normal) * weight;
    if (inward > correction) {
      correction = inward;
      active = normal;
    }
  }
  if (!correction) return relative;
  const projected = vAddScaled(relative, active, correction);
  return vAddScaled(projected, keel, Math.max(0, -vDot(projected, keel)));
}
