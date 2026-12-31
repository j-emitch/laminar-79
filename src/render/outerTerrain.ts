import * as THREE from 'three';
import { finishSampling } from './sampling';
import { clamp } from '../sim/math';
import { getClimatePreset, type WorldClimateId } from '../sim/climate';
import { OUTER_EXTENT, OUTER_ROWS, swellScale } from '../sim/swell';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import { TERRAIN_CENTER_X, TERRAIN_CENTER_Z, TERRAIN_SPAN } from './environmentBuilders';
import { enableReflectionLayer } from './planarReflection';

const BIOME_CLIMATE_FALLBACK: Record<TerrainBiomeId, WorldClimateId> = {
  aurelia_mesa: 'alpine_mountains',
  calypso_canyon: 'tropical_jungle',
  saturnia_spires: 'open_ocean',
  hyperion_trench: 'arid_desert',
  orrery_lab: 'grand_traverse',
  obsidian_caldera: 'volcanic_caldera',
  aurora_fjord: 'polar_aurora',
  orion_ridge: 'twilight_ridge',
};

const OUTER_SUN_VIS_DISTANCES = [160, 420] as const;

function sampleOuterHorizonSunVis(
  field: TerrainField,
  x: number,
  h: number,
  z: number,
  shx: number,
  shz: number,
  sunSlope: number
): number {
  let maxOcc = 0;
  for (let s = 0; s < OUTER_SUN_VIS_DISTANCES.length; s++) {
    const d = OUTER_SUN_VIS_DISTANCES[s];
    const occH = field.heightAt(x + shx * d, z + shz * d);
    const excess = occH - (h + sunSlope * d);
    if (excess > 0) {
      const penumbra = clamp(excess / (5.5 + d * 0.082), 0, 1);
      if (penumbra > maxOcc) maxOcc = penumbra;
    }
  }
  return clamp(1.0 - maxOcc * 0.85, 0.15, 1.0);
}

export function perimeterIndex(i: number, cols: number): number {
  const side = cols - 1;
  const j = i % side;
  return [j, side + j * cols, cols * cols - 1 - j, (side - j) * cols][Math.floor(i / side)];
}

/** Extend the existing clustered land/water grids without sacrificing detail in
 * the central basin. The inner row shares every perimeter sample with its parent.
 * Both meshes use the parent's live lighting, waves, shore and wake uniforms. */
export function outerGrid(
  source: THREE.BufferGeometry,
  field: TerrainField,
  water: boolean,
  sunDirOverride?: { x: number; y: number; z: number }
): THREE.BufferGeometry {
  return finishSampling(outerSteps(source, field, water, sunDirOverride));
}

/** Sets uIsPlanarPass and uWaterClipY on an outer terrain mesh material when declared by the parent shader. */
export function setOuterTerrainPlanarClipPass(
  mesh: THREE.Mesh,
  enabled: boolean,
  clipY: number
): void {
  const mat = mesh.material;
  if (!(mat instanceof THREE.ShaderMaterial) || !mat.uniforms) return;
  if (mat.uniforms.uIsPlanarPass) {
    mat.uniforms.uIsPlanarPass.value = enabled ? 1.0 : 0.0;
  }
  if (mat.uniforms.uWaterClipY && Number.isFinite(clipY)) {
    mat.uniforms.uWaterClipY.value = clipY;
  }
}

/** Toggle visibility across an array of outer terrain meshes (e.g. during Layer-2 planar reflection pass). */
export function setOuterTerrainVisible(
  meshes: readonly THREE.Object3D[],
  visible: boolean
): void {
  const show = Boolean(visible);
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (m) m.visible = show;
  }
}

/** Toggle REFLECTION_LAYER (layer 2) participation on outer terrain meshes. */
export function setOuterTerrainReflectionLayer(
  meshes: readonly THREE.Object3D[],
  enabled: boolean
): void {
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (!m) continue;
    if (enabled) {
      enableReflectionLayer(m, false);
    } else {
      m.layers.disable(2);
    }
  }
}

function computeTerrainNormalsAndSlope(
  posArr: Float32Array,
  normArr: Float32Array,
  detailArr: Float32Array | null,
  indexArr: Uint32Array,
  vertCount: number,
  preserveCount = 0
): void {
  normArr.fill(0, preserveCount * 3);
  const idxLen = indexArr.length;
  for (let i = 0; i < idxLen; i += 3) {
    const ia = indexArr[i];
    const ib = indexArr[i + 1];
    const ic = indexArr[i + 2];
    const a = ia * 3;
    const b = ib * 3;
    const c = ic * 3;

    const pAx = posArr[a];
    const pAy = posArr[a + 1];
    const pAz = posArr[a + 2];

    const cbX = posArr[c] - posArr[b];
    const cbY = posArr[c + 1] - posArr[b + 1];
    const cbZ = posArr[c + 2] - posArr[b + 2];

    const abX = pAx - posArr[b];
    const abY = pAy - posArr[b + 1];
    const abZ = pAz - posArr[b + 2];

    const nx = cbY * abZ - cbZ * abY;
    const ny = cbZ * abX - cbX * abZ;
    const nz = cbX * abY - cbY * abX;

    if (ia >= preserveCount) {
      normArr[a] += nx;
      normArr[a + 1] += ny;
      normArr[a + 2] += nz;
    }
    if (ib >= preserveCount) {
      normArr[b] += nx;
      normArr[b + 1] += ny;
      normArr[b + 2] += nz;
    }
    if (ic >= preserveCount) {
      normArr[c] += nx;
      normArr[c + 1] += ny;
      normArr[c + 2] += nz;
    }
  }

  for (let i = preserveCount; i < vertCount; i++) {
    const n3 = i * 3;
    const nx = normArr[n3];
    const ny = normArr[n3 + 1];
    const nz = normArr[n3 + 2];
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const invLen = len > 1e-12 ? 1 / len : 0;
    const unitY = ny * invLen;
    normArr[n3] = nx * invLen;
    normArr[n3 + 1] = unitY;
    normArr[n3 + 2] = nz * invLen;
    if (detailArr) {
      detailArr[i * 4 + 1] = 1 - unitY;
    }
  }
}

interface OuterBandSpec {
  readonly endRadius: number;
  readonly rows: number;
  /** Vertex stride multiplier relative to inner perimeter (1, 2, or 4). */
  readonly step: number;
}

function computeOuterValleyAO(
  posArr: Float32Array,
  detailArr: Float32Array,
  indexArr: Uint32Array,
  vertCount: number,
  rowOffsets: readonly number[],
  stride: number
): void {
  const sumH = new Float32Array(vertCount);
  const sumDist = new Float32Array(vertCount);
  const counts = new Uint16Array(vertCount);
  const accumEdge = (ia: number, ib: number): void => {
    const a3 = ia * 3;
    const b3 = ib * 3;
    const dx = posArr[b3] - posArr[a3];
    const dz = posArr[b3 + 2] - posArr[a3 + 2];
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-4) return;
    if (ia >= stride) {
      sumH[ia] += posArr[b3 + 1];
      sumDist[ia] += dist;
      counts[ia]++;
    }
    if (ib >= stride) {
      sumH[ib] += posArr[a3 + 1];
      sumDist[ib] += dist;
      counts[ib]++;
    }
  };
  for (let i = 0; i < indexArr.length; i += 3) {
    const ia = indexArr[i];
    const ib = indexArr[i + 1];
    const ic = indexArr[i + 2];
    accumEdge(ia, ib);
    accumEdge(ib, ic);
    accumEdge(ic, ia);
  }
  const blendEndVert = rowOffsets[Math.min(4, rowOffsets.length - 1)] ?? stride;
  for (let k = stride; k < vertCount; k++) {
    const c = counts[k];
    if (c === 0) continue;
    const avgH = sumH[k] / c;
    const avgDist = sumDist[k] / c;
    const h = posArr[k * 3 + 1];
    const scale = clamp(avgDist * 0.65, 28, 130);
    const shelter = clamp((avgH - h) / scale, -0.35, 1.0);
    const localValleyAo = clamp(1.0 - Math.max(0, shelter * 0.66), 0.34, 1.0);
    const k4 = k * 4;
    if (k < blendEndVert) {
      // Smoothly blend from stored perimeter valleyAO (rows 1..3) into local ridge/basin AO
      const row1 = rowOffsets[1] ?? stride;
      const row2 = rowOffsets[2] ?? blendEndVert;
      const row3 = rowOffsets[3] ?? blendEndVert;
      const rowIdx = k < row2 ? (k < row1 ? 0 : 1) : k < row3 ? 2 : 3;
      const fadeT = rowIdx * 0.25;
      const aoFade = fadeT * fadeT * (3 - 2 * fadeT);
      const row0ValleyAo = detailArr[k4 + 2];
      detailArr[k4 + 2] = row0ValleyAo + (localValleyAo - row0ValleyAo) * aoFade;
    } else {
      detailArr[k4 + 2] = localValleyAo;
    }
  }
}

export function* outerSteps(
  source: THREE.BufferGeometry,
  field: TerrainField,
  water: boolean,
  sunDirOverride?: { x: number; y: number; z: number }
) {
  const geo = new THREE.BufferGeometry();
  const positions = source.getAttribute('position');
  const cols = Math.sqrt(positions.count);
  const side = cols - 1;
  const stride = 4 * side;
  const extent = OUTER_EXTENT; // beyond full shader haze even at the expanded south rim
  const half = TERRAIN_SPAN / 2;
  const invHalf = 1 / half;
  const isOceanSwellBiome =
    field.config.biome === 'saturnia_spires' || field.config.biome === 'orrery_lab';

  // Water rims on ocean swell worlds MUST match swell.ts OUTER_ROWS linear spacing for exact CPU/GPU wave triangle intersection
  // (changing step/rows on ocean-swell outerWater without updating src/sim/swell.ts breaks tests/swell.test.ts 0.001m parity).
  // Non-ocean flat water (swellScale === 0) and outer land use multi-band rings with 2:1 T-junction-free collapse,
  // preserving exact perimeter sharing and <1m terrain sag inside REGION_RADIUS while trimming ~44k tris per world.
  const bands: readonly OuterBandSpec[] = water
    ? isOceanSwellBiome
      ? [{ endRadius: extent, rows: OUTER_ROWS, step: 1 }]
      : [
          { endRadius: Math.min(extent, 2700), rows: 2, step: 1 },
          { endRadius: Math.min(extent, 4800), rows: 4, step: 2 },
          { endRadius: extent, rows: 2, step: 4 },
        ]
    : [
        // Tightest uniform-step band layout keeping outerTerrain centroid sag < 1m across all 8/8 worlds
        // (maxErr = 0.979m vs 1.672m for 28/22/4; saves 14,336 tris/world vs 40/30/1).
        { endRadius: Math.min(extent, 3300), rows: 24, step: 1 },
        { endRadius: Math.min(extent, 3900), rows: 9, step: 1 },
        { endRadius: Math.min(extent, 4100), rows: 2, step: 1 },
        { endRadius: Math.min(extent, 6480), rows: 26, step: 2 },
        { endRadius: extent, rows: 1, step: 4 },
      ];

  const rowRadii: number[] = [half];
  const rowSteps: number[] = [1];
  const rowOffsets: number[] = [0];
  let totalVerts = stride;
  let totalTris = 0;
  let prevBandEnd = half;
  let prevStep = 1;

  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    const span = band.endRadius - prevBandEnd;
    for (let k = 1; k <= band.rows; k++) {
      const radius = prevBandEnd + (span * k) / band.rows;
      const step = band.step;
      const ringVerts = Math.ceil(stride / step);
      rowRadii.push(radius);
      rowSteps.push(step);
      rowOffsets.push(totalVerts);
      totalVerts += ringVerts;
      if (step === prevStep) {
        totalTris += ringVerts * 2;
      } else {
        // 2:1 transition stitches 2 inner segments to 1 outer segment with 3 triangles (zero T-junctions)
        totalTris += ringVerts * 3;
      }
      prevStep = step;
    }
    prevBandEnd = band.endRadius;
  }

  const totalRows = rowRadii.length - 1;
  const index = new Uint32Array(totalTris * 3);
  const attrs: Record<string, THREE.BufferAttribute> = {};
  const attrEntries = Object.entries(source.attributes);
  for (let a = 0; a < attrEntries.length; a++) {
    const [name, attr] = attrEntries[a];
    const dst = new THREE.BufferAttribute(new Float32Array(totalVerts * attr.itemSize), attr.itemSize);
    attrs[name] = dst;
    geo.setAttribute(name, dst);
  }

  // Copy perimeter row attribute-by-attribute via direct typed-array indexing.
  for (let a = 0; a < attrEntries.length; a++) {
    const [name, input] = attrEntries[a];
    if (!(input instanceof THREE.BufferAttribute)) continue;
    const dstArr = attrs[name].array as Float32Array;
    const srcArr = input.array as Float32Array;
    const itemSize = input.itemSize;
    for (let i = 0; i < stride; i++) {
      const srcOffset = perimeterIndex(i, cols) * itemSize;
      const dstOffset = i * itemSize;
      for (let c = 0; c < itemSize; c++) {
        dstArr[dstOffset + c] = srcArr[srcOffset + c];
      }
    }
  }

  const posArr = attrs.position.array as Float32Array;
  const swellArr = water ? (attrs.aSwell?.array as Float32Array | undefined) ?? null : null;
  const signedDepthArr = water ? (attrs.aSignedDepth.array as Float32Array) : null;
  const shoreDistArr = water ? (attrs.aShoreDist.array as Float32Array) : null;
  const riverMaskArr = water ? (attrs.aRiverMask.array as Float32Array) : null;
  const flowDirArr = water ? (attrs.aFlowDir.array as Float32Array) : null;
  const biomeArr = !water ? (attrs.aBiome.array as Float32Array) : null;
  const riverArr = !water ? (attrs.aRiver.array as Float32Array) : null;
  const saltPlayaArr = !water ? (attrs.aSaltPlaya.array as Float32Array) : null;
  const sunVisArr = !water ? (attrs.aSunVis.array as Float32Array) : null;
  const detailArr = !water ? (attrs.aDetail.array as Float32Array) : null;

  const baseDx = new Float64Array(stride);
  const baseDz = new Float64Array(stride);
  for (let i = 0; i < stride; i++) {
    const i3 = i * 3;
    baseDx[i] = posArr[i3] - TERRAIN_CENTER_X;
    baseDz[i] = posArr[i3 + 2] - TERRAIN_CENTER_Z;
  }

  const waterLevel = field.config.waterLevel ?? -999;
  const baseAltitude = field.config.baseAltitude;
  const invMaxRelief = field.config.maxRelief !== 0 ? 1 / field.config.maxRelief : 0;
  const sunDir = sunDirOverride ?? getClimatePreset(field.config.climateId ?? BIOME_CLIMATE_FALLBACK[field.config.biome]).sunDir;
  const sunLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z) || 1;
  const sdx = sunDir.x / sunLen;
  const sdy = Math.max(0.08, sunDir.y / sunLen);
  const sdz = sunDir.z / sunLen;
  const sHoriz = Math.hypot(sdx, sdz) || 1;
  const shx = sdx / sHoriz;
  const shz = sdz / sHoriz;
  const sunSlope = sdy / sHoriz;

  const weights = { alpine: 0, jungle: 0, desert: 0, ocean: 0 };
  let cursor = 0;
  for (let row = 1; row <= totalRows; row++) {
    yield;
    const radius = rowRadii[row];
    const scale = radius * invHalf;
    const curStep = rowSteps[row];
    const prevRowStep = rowSteps[row - 1];
    const rowBase = rowOffsets[row];
    const prevRowBase = rowOffsets[row - 1];
    const curRingVerts = Math.ceil(stride / curStep);
    const prevRingVerts = Math.ceil(stride / prevRowStep);

    if (curStep === prevRowStep) {
      for (let q = 0; q < curRingVerts; q++) {
        const nextQ = q + 1 === curRingVerts ? 0 : q + 1;
        const k = rowBase + q;
        const next = rowBase + nextQ;
        const prevK = prevRowBase + q;
        const prevNext = prevRowBase + nextQ;
        index[cursor++] = k;
        index[cursor++] = prevK;
        index[cursor++] = next;
        index[cursor++] = next;
        index[cursor++] = prevK;
        index[cursor++] = prevNext;
      }
    } else {
      for (let q = 0; q < curRingVerts; q++) {
        const nextQ = q + 1 === curRingVerts ? 0 : q + 1;
        const p0 = prevRowBase + ((q * 2) % prevRingVerts);
        const p1 = prevRowBase + ((q * 2 + 1) % prevRingVerts);
        const p2 = prevRowBase + ((q * 2 + 2) % prevRingVerts);
        const c0 = rowBase + q;
        const c2 = rowBase + nextQ;
        // Upward (+Y) winding matching the uniform band triangles
        index[cursor++] = c0;
        index[cursor++] = p0;
        index[cursor++] = p1;
        index[cursor++] = c0;
        index[cursor++] = p1;
        index[cursor++] = c2;
        index[cursor++] = c2;
        index[cursor++] = p1;
        index[cursor++] = p2;
      }
    }

    for (let q = 0; q < curRingVerts; q++) {
      const i = q * curStep;
      const k = rowBase + q;
      const x = TERRAIN_CENTER_X + baseDx[i] * scale;
      const z = TERRAIN_CENTER_Z + baseDz[i] * scale;
      const h = field.heightAt(x, z);
      const depth = waterLevel - h;
      const river = field.riverMaskAt(x, z);
      const k3 = k * 3;
      posArr[k3] = x;
      posArr[k3 + 1] = water ? waterLevel : h;
      posArr[k3 + 2] = z;

      if (water) {
        if (swellArr) swellArr[k] = swellScale(field, x, z, depth, river);
        signedDepthArr![k] = depth;
        shoreDistArr![k] = clamp(depth * 6, 0, 140);
        riverMaskArr![k] = river;
        const dx = field.riverCenterX(z + 12) - field.riverCenterX(z - 12);
        const invLen = 1 / Math.sqrt(dx * dx + 576);
        const k2 = k * 2;
        flowDirArr![k2] = dx * invLen;
        flowDirArr![k2 + 1] = 24 * invLen;
      } else {
        const b = field.biomeWeightsAt(x, z, weights);
        const k4 = k * 4;
        biomeArr![k4] = b.alpine;
        biomeArr![k4 + 1] = b.jungle;
        biomeArr![k4 + 2] = b.desert;
        biomeArr![k4 + 3] = b.ocean;
        riverArr![k] = river;
        saltPlayaArr![k] = field.saltPlayaMaskAt(x, z);
        const fadeT = row < 4 ? row * 0.25 : 1;
        const aoFade = fadeT * fadeT * (3 - 2 * fadeT);
        const row0SunVis = sunVisArr![i];
        const row0ValleyAo = detailArr![i * 4 + 2];
        const localSunVis = sampleOuterHorizonSunVis(field, x, h, z, shx, shz, sunSlope);
        sunVisArr![k] = row0SunVis + (localSunVis - row0SunVis) * aoFade;
        detailArr![k4] = clamp((h - baseAltitude) * invMaxRelief, 0, 1);
        detailArr![k4 + 1] = 0;
        // Stash perimeter valleyAO here for rows 1..3 blending in computeOuterValleyAO after positions finish
        detailArr![k4 + 2] = row0ValleyAo;
        detailArr![k4 + 3] = depth;
      }
    }
  }
  geo.setIndex(new THREE.BufferAttribute(cursor === index.length ? index : index.subarray(0, cursor), 1));
  if (!water) {
    yield;
    if (detailArr) {
      computeOuterValleyAO(posArr, detailArr, index, totalVerts, rowOffsets, stride);
    }
    const hadSourceNormals = Boolean(attrs.normal);
    let normAttr = attrs.normal;
    if (!normAttr) {
      normAttr = new THREE.BufferAttribute(new Float32Array(totalVerts * 3), 3);
      attrs.normal = normAttr;
      geo.setAttribute('normal', normAttr);
    }
    computeTerrainNormalsAndSlope(
      posArr,
      normAttr.array as Float32Array,
      detailArr,
      index,
      totalVerts,
      hadSourceNormals ? stride : 0
    );
    normAttr.needsUpdate = true;
    attrs.aDetail.needsUpdate = true;
    attrs.aSunVis.needsUpdate = true;
  }
  geo.computeBoundingSphere();
  return geo;
}

export function outerTerrain(
  inner: THREE.Mesh, field: TerrainField, water: boolean, geo = outerGrid(inner.geometry, field, water)
): THREE.Mesh {
  const mat = inner.material;
  if (mat instanceof THREE.ShaderMaterial && mat.uniforms) {
    if (mat.uniforms.uHasOuterTerrain) {
      mat.uniforms.uHasOuterTerrain.value = 1.0;
    }
    if (mat.uniforms.uOuterExtent) {
      mat.uniforms.uOuterExtent.value = OUTER_EXTENT;
    }
    if (mat.uniforms.uWorldCenterXZ?.value instanceof THREE.Vector2) {
      mat.uniforms.uWorldCenterXZ.value.set(TERRAIN_CENTER_X, TERRAIN_CENTER_Z);
    }
    if (!water && mat.uniforms.uIsPlanarPass) {
      mat.uniforms.uIsPlanarPass.value = 0.0;
    }
  }
  const mesh = new THREE.Mesh(geo, inner.material);
  mesh.name = water ? 'outer_terrain_water' : 'outer_terrain_land';
  mesh.userData.isOuterTerrain = true;
  mesh.userData.isOuterWater = water;
  mesh.renderOrder = inner.renderOrder;
  if (!water) {
    enableReflectionLayer(mesh, false);
    mesh.userData.setPlanarClipPass = (enabled: boolean, clipY: number) => {
      setOuterTerrainPlanarClipPass(mesh, enabled, clipY);
    };
  }
  return mesh;
}
