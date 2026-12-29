import * as THREE from 'three';
import type { ClimateConfig } from '../sim/climate';
import { clamp, lerp, smoothstep } from '../sim/math';
import type { TerrainBiomeId, TerrainField } from '../sim/terrain';
import {
  evaluateRampLocal,
  getCompiledGroundRampsForBiome,
  type CompiledRamp,
  type RampEval,
} from '../sim/surface/groundRampsData';

export {
  getGroundRampsForBiome,
  sampleGroundRamp,
  type GroundRampDef,
  type GroundRampKind,
  type GroundRampSample,
} from '../sim/surface/groundRampsData';

interface BiomeRampPalette {
  baseHex: string;
  deckHex: string;
  crestHex: string;
  skirtHex: string;
  troughHex: string;
  trimHex: string;
  roughness: number;
  metalness: number;
  trimRoughness: number;
  trimMetalness: number;
  fissureEmissiveHex?: string;
  fissureEmissiveIntensity?: number;
}

const SCRATCH_EVAL: RampEval = { heightAdd: 0, boostWeight: 0 };

const BIOME_PALETTES: Record<TerrainBiomeId, BiomeRampPalette> = {
  aurelia_mesa: {
    baseHex: '#c8d6e2',
    deckHex: '#dce8f2',
    crestHex: '#b4d2e8',
    skirtHex: '#596775',
    troughHex: '#a3bad0',
    trimHex: '#7cb8e0',
    roughness: 0.72,
    metalness: 0.04,
    trimRoughness: 0.46,
    trimMetalness: 0.06,
  },
  calypso_canyon: {
    baseHex: '#4f5d47',
    deckHex: '#636a5b',
    crestHex: '#7f8769',
    skirtHex: '#2e3a28',
    troughHex: '#3f4e37',
    trimHex: '#a59e7c',
    roughness: 0.82,
    metalness: 0.03,
    trimRoughness: 0.74,
    trimMetalness: 0.02,
  },
  saturnia_spires: {
    baseHex: '#c8ac82',
    deckHex: '#d8c098',
    crestHex: '#e3d3b4',
    skirtHex: '#8d7558',
    troughHex: '#b59870',
    trimHex: '#5da6a8',
    roughness: 0.78,
    metalness: 0.02,
    trimRoughness: 0.56,
    trimMetalness: 0.04,
  },
  hyperion_trench: {
    baseHex: '#bf8754',
    deckHex: '#cf9a64',
    crestHex: '#d9b180',
    skirtHex: '#8b5732',
    troughHex: '#a87042',
    trimHex: '#d8cbb4',
    roughness: 0.86,
    metalness: 0.02,
    trimRoughness: 0.68,
    trimMetalness: 0.02,
  },
  orrery_lab: {
    baseHex: '#8d969d',
    deckHex: '#adb5bc',
    crestHex: '#c6cfd6',
    skirtHex: '#4e565c',
    troughHex: '#727c84',
    trimHex: '#92b4c8',
    roughness: 0.72,
    metalness: 0.08,
    trimRoughness: 0.46,
    trimMetalness: 0.14,
  },
  obsidian_caldera: {
    baseHex: '#2a2b30',
    deckHex: '#38383f',
    crestHex: '#4a4545',
    skirtHex: '#1c1b20',
    troughHex: '#232227',
    trimHex: '#b54214',
    roughness: 0.64,
    metalness: 0.14,
    trimRoughness: 0.46,
    trimMetalness: 0.08,
    fissureEmissiveHex: '#d64c12',
    fissureEmissiveIntensity: 0.68, // Strictly below bloom threshold for zero blowout
  },
  aurora_fjord: {
    baseHex: '#b6cfe4',
    deckHex: '#d0e3f2',
    crestHex: '#8bc4e2',
    skirtHex: '#3d5e7a',
    troughHex: '#7aa6c8',
    trimHex: '#6cb2d8',
    roughness: 0.48,
    metalness: 0.08,
    trimRoughness: 0.46,
    trimMetalness: 0.12,
  },
  orion_ridge: {
    baseHex: '#3c4866',
    deckHex: '#5a6a8c',
    crestHex: '#b8c8e8',
    skirtHex: '#1f2840',
    troughHex: '#2f3a56',
    trimHex: '#7eb4ff',
    roughness: 0.54,
    metalness: 0.10,
    trimRoughness: 0.42,
    trimMetalness: 0.18,
  },
};

const QUADRANT_TINTS: Record<'alpine' | 'jungle' | 'desert' | 'ocean', { deck: string; skirt: string; trim: string }> = {
  alpine: { deck: '#cedde9', skirt: '#56697a', trim: '#82b9dc' },
  jungle: { deck: '#667558', skirt: '#313d2a', trim: '#9ca47e' },
  desert: { deck: '#cca06e', skirt: '#8a5934', trim: '#dcc8a8' },
  ocean: { deck: '#d4c39c', skirt: '#627c84', trim: '#5da6aa' },
};

interface GeometryBuilderArrays {
  positions: number[];
  normals: number[];
  colors: number[];
  uvs: number[];
  indices: number[];
}

function createArrays(): GeometryBuilderArrays {
  return {
    positions: [],
    normals: [],
    colors: [],
    uvs: [],
    indices: [],
  };
}

function finalizeGeometry(arr: GeometryBuilderArrays): THREE.BufferGeometry | null {
  if (arr.positions.length === 0 || arr.indices.length === 0) {
    return null;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(arr.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(arr.normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(arr.colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(arr.uvs, 2));
  geo.setIndex(arr.indices);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Deterministic subtle mineral grain noise in [-1, 1] for crisp natural surface variation */
function surfaceGrain(x: number, z: number): number {
  const s = Math.sin(x * 0.193 + z * 0.137) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

const RAMP_DETAIL_UV_SCALE = 0.08;

/**
 * Tileable procedural CanvasTexture pair (neutral fine mineral/sand/salt grain + bumpMap)
 * so ground ramps blend cleanly with textured terrain under raking sunlight.
 * Guarded for headless Node runs where `document` is undefined.
 */
function buildRampDetailTexture(
  disposables: Array<{ dispose(): void }>
): { map: THREE.CanvasTexture | null; bumpMap: THREE.CanvasTexture | null } {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return { map: null, bumpMap: null };
  }
  const size = 256;
  const cMap = document.createElement('canvas');
  const cBump = document.createElement('canvas');
  cMap.width = cBump.width = size;
  cMap.height = cBump.height = size;
  const mCtx = cMap.getContext('2d');
  const bCtx = cBump.getContext('2d');
  if (!mCtx || !bCtx) {
    return { map: null, bumpMap: null };
  }

  const mImg = mCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);
  const mData = mImg.data;
  const bData = bImg.data;
  const invSize = 1 / size;
  const twoPi = Math.PI * 2;

  // Periodic trigonometric grain + wind-ripple strata keep edges 100% seamless under RepeatWrapping.
  let seed = 791979;
  const nextRand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const ripple =
      Math.sin(v * twoPi * 6) * 0.45 +
      Math.sin(v * twoPi * 14 + 1.1) * 0.25;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;
      const strata =
        Math.sin((u * 2 + v * 6) * twoPi + ripple * 0.65) * 0.35 +
        Math.cos((u * 5 - v * 3) * twoPi) * 0.22 +
        Math.sin((u * 13 + v * 11) * twoPi) * 0.16;
      const fine = (nextRand() - 0.5) * 0.72;
      const coarse = Math.sin((u * 3 + v * 2) * twoPi) * Math.cos((u * 2 - v * 4) * twoPi) * 0.25;

      // Subtle near-white luminance modulation (218..255) preserves biome vertexColors faithfully.
      const shade = clamp(238 + (strata * 10 + coarse * 8 + fine * 14), 212, 255);
      const bump = clamp(128 + (strata * 28 + ripple * 16 + fine * 42 + coarse * 18), 40, 224);

      const idx = (y * size + x) * 4;
      const sv = Math.round(shade);
      const bv = Math.round(bump);
      mData[idx] = sv;
      mData[idx + 1] = sv;
      mData[idx + 2] = sv;
      mData[idx + 3] = 255;

      bData[idx] = bv;
      bData[idx + 1] = bv;
      bData[idx + 2] = bv;
      bData[idx + 3] = 255;
    }
  }

  mCtx.putImageData(mImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = new THREE.CanvasTexture(cMap);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.anisotropy = 2;
  bumpMap.needsUpdate = true;

  disposables.push(map, bumpMap);
  return { map, bumpMap };
}

function appendRampSurface(
  cr: CompiledRamp,
  terrain: TerrainField,
  palette: BiomeRampPalette,
  bounceColor: THREE.Color,
  target: GeometryBuilderArrays
): void {
  const { def, fx, fz, rx, rz, halfL, halfW } = cr;
  const segsX = def.kind === 'halfpipe' || def.kind === 'berm' ? 24 : 18;
  const segsZ = def.length >= 80 ? 32 : 24;
  const cols = segsX + 1;
  const rows = segsZ + 1;

  // Color setup — specialize desert salt-playa ramps using live terrain salt-playa mask
  const isPlayaTable = terrain.saltPlayaMaskAt(def.x, def.z) > 0.45;
  const qTint = def.accentBiome ? QUADRANT_TINTS[def.accentBiome] : null;

  const baseColor = new THREE.Color(isPlayaTable ? '#d2cbbd' : qTint ? qTint.deck : palette.baseHex);
  const deckColor = new THREE.Color(isPlayaTable ? '#dfd8ca' : qTint ? qTint.deck : palette.deckHex);
  const crestColor = new THREE.Color(isPlayaTable ? '#e6e0d4' : qTint ? qTint.trim : palette.crestHex);
  const skirtColor = new THREE.Color(isPlayaTable ? '#a49b8c' : qTint ? qTint.skirt : palette.skirtHex);
  const troughColor = new THREE.Color(isPlayaTable ? '#bdb5a6' : qTint ? qTint.skirt : palette.troughHex);
  const tmpColor = new THREE.Color();

  // Gently blend ambient bounce tint (~9%) so ramps sit organically inside each world's climate light
  baseColor.lerp(bounceColor, 0.09);
  deckColor.lerp(bounceColor, 0.08);
  skirtColor.lerp(bounceColor, 0.12);
  troughColor.lerp(bounceColor, 0.09);

  const baseVertexOffset = target.positions.length / 3;
  const evalOut: RampEval = { heightAdd: 0, boostWeight: 0 };
  const eps = Math.min(0.22, Math.min(halfL, halfW) * 0.015);
  const peakH = Math.max(0.01, def.height);

  // Store grid world coords/heights for the downward perimeter skirt apron
  const gridWx = new Float32Array(cols * rows);
  const gridWy = new Float32Array(cols * rows);
  const gridWz = new Float32Array(cols * rows);

  for (let iz = 0; iz < rows; iz++) {
    const vNorm = iz / segsZ;
    const localZ = lerp(-halfL, halfL, vNorm);
    for (let ix = 0; ix < cols; ix++) {
      const uNorm = ix / segsX;
      const localX = lerp(-halfW, halfW, uNorm);

      const wx = def.x + localX * rx + localZ * fx;
      const wz = def.z + localX * rz + localZ * fz;
      const groundY = terrain.heightAt(wx, wz);

      evaluateRampLocal(cr, localX, localZ, evalOut);
      const safeGroundY = Number.isFinite(groundY) ? groundY : 0;
      const wy = safeGroundY + evalOut.heightAdd;

      const idx = iz * cols + ix;
      gridWx[idx] = wx;
      gridWy[idx] = wy;
      gridWz[idx] = wz;

      // Exact combined terrain + ramp surface normal for seamless shading into surrounding ground
      const groundN = terrain.normalAt(wx, wz);
      evaluateRampLocal(cr, localX - eps, localZ, SCRATCH_EVAL);
      const hXm = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, localX + eps, localZ, SCRATCH_EVAL);
      const hXp = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, localX, localZ - eps, SCRATCH_EVAL);
      const hZm = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, localX, localZ + eps, SCRATCH_EVAL);
      const hZp = SCRATCH_EVAL.heightAdd;

      const dhdlX = (hXp - hXm) / (2 * eps);
      const dhdlZ = (hZp - hZm) / (2 * eps);
      const rDhDx = dhdlX * rx + dhdlZ * fx;
      const rDhDz = dhdlX * rz + dhdlZ * fz;

      // Reconstruct terrain gradient from terrain normal and add exact analytic ramp gradient
      const safeGy = Math.max(0.15, Number.isFinite(groundN.y) ? groundN.y : 1);
      const tDhDx = -groundN.x / safeGy;
      const tDhDz = -groundN.z / safeGy;
      const nx = -(tDhDx + rDhDx);
      const ny = 1;
      const nz = -(tDhDz + rDhDz);
      const nLen = Math.hypot(nx, ny, nz) || 1;

      target.positions.push(wx, wy, wz);
      target.normals.push(nx / nLen, ny / nLen, nz / nLen);
      target.uvs.push(wx * RAMP_DETAIL_UV_SCALE, wz * RAMP_DETAIL_UV_SCALE);

      // Rich procedural vertex shading: height crest, entry trough, skirt shadow, mineral grain
      const hFrac = clamp(evalOut.heightAdd / peakH, 0, 1);
      const lat = Math.abs(localX / halfW);
      const skirtBlend = smoothstep(0.68, 1.0, lat);
      const grain = surfaceGrain(wx, wz) * 0.03;

      tmpColor.copy(baseColor).lerp(deckColor, smoothstep(0.12, 0.72, hFrac));
      if (evalOut.boostWeight > 0.05) {
        tmpColor.lerp(crestColor, evalOut.boostWeight * 0.42);
      } else if (def.kind === 'halfpipe' && lat < 0.28) {
        tmpColor.lerp(troughColor, 0.45);
      }
      if (hFrac < 0.14 || skirtBlend > 0.01) {
        tmpColor.lerp(skirtColor, Math.max(skirtBlend * 0.65, (1 - smoothstep(0.0, 0.18, hFrac)) * 0.42));
      }
      tmpColor.offsetHSL(0, 0, grain);
      target.colors.push(
        clamp(tmpColor.r, 0, 1),
        clamp(tmpColor.g, 0, 1),
        clamp(tmpColor.b, 0, 1)
      );
    }
  }

  // Upward-facing winding (+Y normal): check determinant of (rx,rz) x (fx,fz) = -1, so wind accordingly
  for (let iz = 0; iz < segsZ; iz++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = baseVertexOffset + iz * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      // (c - a) is +forward (+Z local), (b - a) is +right (+X local); (+Z) x (+X) = +Y!
      target.indices.push(a, c, b);
      target.indices.push(b, c, d);
    }
  }

  // Grounding perimeter apron skirt (-2.4m downward strictly outside the active ramp surface)
  const skirtDepth = 2.4;
  const appendSkirtEdge = (edgeIndices: number[], outwardNx: number, outwardNz: number): void => {
    const startIdx = target.positions.length / 3;
    let edgeDist = 0;
    let prevWx = 0;
    let prevWz = 0;
    for (let i = 0; i < edgeIndices.length; i++) {
      const gIdx = edgeIndices[i];
      const wx = gridWx[gIdx];
      const wy = gridWy[gIdx];
      const wz = gridWz[gIdx];
      if (i > 0) {
        edgeDist += Math.hypot(wx - prevWx, wz - prevWz);
      }
      prevWx = wx;
      prevWz = wz;
      const uEdge = edgeDist * RAMP_DETAIL_UV_SCALE;
      target.positions.push(wx, wy, wz);
      target.normals.push(outwardNx, 0.15, outwardNz);
      target.uvs.push(uEdge, wy * RAMP_DETAIL_UV_SCALE);
      target.colors.push(skirtColor.r * 0.85, skirtColor.g * 0.85, skirtColor.b * 0.85);

      target.positions.push(wx, wy - skirtDepth, wz);
      target.normals.push(outwardNx, 0.15, outwardNz);
      target.uvs.push(uEdge, (wy - skirtDepth) * RAMP_DETAIL_UV_SCALE);
      target.colors.push(skirtColor.r * 0.62, skirtColor.g * 0.62, skirtColor.b * 0.62);
    }
    for (let i = 0; i < edgeIndices.length - 1; i++) {
      const top0 = startIdx + i * 2;
      const bot0 = top0 + 1;
      const top1 = top0 + 2;
      const bot1 = top0 + 3;
      target.indices.push(top0, top1, bot0);
      target.indices.push(top1, bot1, bot0);
    }
  };

  const southEdge: number[] = [];
  const northEdge: number[] = [];
  for (let ix = 0; ix < cols; ix++) {
    southEdge.push(ix);
    northEdge.push((rows - 1) * cols + (cols - 1 - ix));
  }
  const westEdge: number[] = [];
  const eastEdge: number[] = [];
  for (let iz = 0; iz < rows; iz++) {
    westEdge.push((rows - 1 - iz) * cols);
    eastEdge.push(iz * cols + (cols - 1));
  }
  appendSkirtEdge(southEdge, -fx, -fz);
  appendSkirtEdge(northEdge, fx, fz);
  appendSkirtEdge(westEdge, -rx, -rz);
  appendSkirtEdge(eastEdge, rx, rz);
}

/**
 * Append a thin flush ribbon strip (+liftY above exact surface) for launch affordance lines,
 * halfpipe coping rails, tabletop takeoff bands, or subtle glowing volcanic basalt fissures.
 */
function appendSurfaceRibbon(
  cr: CompiledRamp,
  terrain: TerrainField,
  localXCenter: number,
  localZStart: number,
  localZEnd: number,
  ribbonHalfWidth: number,
  segments: number,
  color: THREE.Color,
  liftY: number,
  target: GeometryBuilderArrays
): void {
  const { def, fx, fz, rx, rz } = cr;
  const startVert = target.positions.length / 3;
  const evalOut: RampEval = { heightAdd: 0, boostWeight: 0 };
  const eps = Math.min(0.2, Math.min(cr.halfL, cr.halfW) * 0.015);

  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const lz = lerp(localZStart, localZEnd, f);
    for (let s = 0; s < 2; s++) {
      const lx = localXCenter + (s === 0 ? -ribbonHalfWidth : ribbonHalfWidth);
      const wx = def.x + lx * rx + lz * fx;
      const wz = def.z + lx * rz + lz * fz;
      const groundY = terrain.heightAt(wx, wz);
      evaluateRampLocal(cr, lx, lz, evalOut);
      const wy = (Number.isFinite(groundY) ? groundY : 0) + evalOut.heightAdd + liftY;

      const gn = terrain.normalAt(wx, wz);
      evaluateRampLocal(cr, lx, lz - eps, SCRATCH_EVAL);
      const hZm = SCRATCH_EVAL.heightAdd;
      evaluateRampLocal(cr, lx, lz + eps, SCRATCH_EVAL);
      const hZp = SCRATCH_EVAL.heightAdd;
      const dhdlZ = (hZp - hZm) / (2 * eps);
      const nx = gn.x - dhdlZ * fx;
      const ny = Math.max(0.25, gn.y);
      const nz = gn.z - dhdlZ * fz;
      const nLen = Math.hypot(nx, ny, nz) || 1;

      target.positions.push(wx, wy, wz);
      target.normals.push(nx / nLen, ny / nLen, nz / nLen);
      target.uvs.push(s, f);
      // Taper intensity gently at ribbon endpoints so strips never stop harshly
      const endFade = Math.sin(f * Math.PI);
      const brightness = 0.72 + 0.28 * Math.pow(Math.max(0, endFade), 0.35);
      target.colors.push(
        clamp(color.r * brightness, 0, 1),
        clamp(color.g * brightness, 0, 1),
        clamp(color.b * brightness, 0, 1)
      );
    }
  }

  for (let i = 0; i < segments; i++) {
    const a = startVert + i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    target.indices.push(a, c, b);
    target.indices.push(b, c, d);
  }
}

/**
 * Append a transverse launch-lip marker bar spanning across local X at a fixed local Z.
 */
function appendTransverseRibbon(
  cr: CompiledRamp,
  terrain: TerrainField,
  localZCenter: number,
  localXStart: number,
  localXEnd: number,
  ribbonHalfLength: number,
  segments: number,
  color: THREE.Color,
  liftY: number,
  target: GeometryBuilderArrays
): void {
  const { def, fx, fz, rx, rz } = cr;
  const startVert = target.positions.length / 3;
  const evalOut: RampEval = { heightAdd: 0, boostWeight: 0 };

  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const lx = lerp(localXStart, localXEnd, f);
    for (let s = 0; s < 2; s++) {
      const lz = localZCenter + (s === 0 ? -ribbonHalfLength : ribbonHalfLength);
      const wx = def.x + lx * rx + lz * fx;
      const wz = def.z + lx * rz + lz * fz;
      const groundY = terrain.heightAt(wx, wz);
      evaluateRampLocal(cr, lx, lz, evalOut);
      const wy = (Number.isFinite(groundY) ? groundY : 0) + evalOut.heightAdd + liftY;
      target.positions.push(wx, wy, wz);
      target.normals.push(0, 1, 0);
      target.uvs.push(f, s);
      target.colors.push(color.r, color.g, color.b);
    }
  }

  for (let i = 0; i < segments; i++) {
    const a = startVert + i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    target.indices.push(a, b, c);
    target.indices.push(b, d, c);
  }
}

function appendRampTrim(
  cr: CompiledRamp,
  terrain: TerrainField,
  palette: BiomeRampPalette,
  target: GeometryBuilderArrays
): void {
  const { def, halfL, halfW } = cr;
  const qTint = def.accentBiome ? QUADRANT_TINTS[def.accentBiome] : null;
  const trimColor = new THREE.Color(qTint ? qTint.trim : palette.trimHex);
  const liftY = 0.08;

  switch (def.kind) {
    case 'kicker':
    case 'ice_jump':
    case 'rim_lip': {
      const lipT = def.kind === 'rim_lip' ? 0.85 : def.kind === 'ice_jump' ? 0.83 : 0.79;
      const lipZ = lerp(-halfL, halfL, lipT);
      const railOffset = halfW * 0.56;
      const railW = def.hasFissureStrip ? 0.55 : 0.42;
      // Subtle longitudinal edge guide lines / fissure channels
      appendSurfaceRibbon(cr, terrain, -railOffset, -halfL * 0.78, lipZ, railW, 14, trimColor, liftY, target);
      appendSurfaceRibbon(cr, terrain, railOffset, -halfL * 0.78, lipZ, railW, 14, trimColor, liftY, target);
      // Center fissure strip for volcanic basalt wedges & rim lips
      if (def.hasFissureStrip) {
        appendSurfaceRibbon(cr, terrain, 0, -halfL * 0.72, lipZ, 0.78, 16, trimColor, liftY + 0.02, target);
      }
      // Transverse lip bar framing takeoff crest
      appendTransverseRibbon(cr, terrain, lipZ, -railOffset, railOffset, 0.52, 10, trimColor, liftY + 0.02, target);
      break;
    }

    case 'halfpipe': {
      const copingX = halfW * 0.78;
      appendSurfaceRibbon(cr, terrain, -copingX, -halfL * 0.76, halfL * 0.76, 0.55, 18, trimColor, liftY, target);
      appendSurfaceRibbon(cr, terrain, copingX, -halfL * 0.76, halfL * 0.76, 0.55, 18, trimColor, liftY, target);
      if (def.hasFissureStrip) {
        appendSurfaceRibbon(cr, terrain, 0, -halfL * 0.7, halfL * 0.7, 0.65, 16, trimColor, liftY, target);
      }
      break;
    }

    case 'berm': {
      const crestX = halfW * 0.42;
      appendSurfaceRibbon(cr, terrain, crestX, -halfL * 0.68, halfL * 0.68, 0.52, 16, trimColor, liftY, target);
      break;
    }

    case 'table': {
      const deckW = halfW * 0.68;
      const startZ = lerp(-halfL, halfL, 0.3);
      const endZ = lerp(-halfL, halfL, 0.7);
      appendSurfaceRibbon(cr, terrain, -deckW, startZ, endZ, 0.45, 10, trimColor, liftY, target);
      appendSurfaceRibbon(cr, terrain, deckW, startZ, endZ, 0.45, 10, trimColor, liftY, target);
      appendTransverseRibbon(cr, terrain, startZ, -deckW, deckW, 0.48, 10, trimColor, liftY + 0.01, target);
      appendTransverseRibbon(cr, terrain, endZ, -deckW, deckW, 0.48, 10, trimColor, liftY + 0.01, target);
      break;
    }
  }
}

/**
 * Build batched 3D meshes for all ground carve ramps & launch features in `biome`.
 * Every interior vertex matches `terrain.heightAt(x, z) + sampleGroundRamp(biome, x, z).heightAdd`
 * with 1:1 analytic alignment. Renders in at most 2 draw calls per biome (surface + trim/fissure).
 */
export function buildGroundRampsMesh(
  biome: TerrainBiomeId,
  terrain: TerrainField,
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>
): THREE.Group {
  const group = new THREE.Group();
  group.name = `ground_ramps_${biome}`;

  const ramps = getCompiledGroundRampsForBiome(biome);
  group.userData = { biome, rampCount: ramps.length };
  if (ramps.length === 0) {
    return group;
  }

  const palette = BIOME_PALETTES[biome];
  const bounceColor = new THREE.Color(climate?.groundBounceHex ?? palette.deckHex);

  const surfaceArrays = createArrays();
  const trimArrays = createArrays();

  for (let i = 0; i < ramps.length; i++) {
    const cr = ramps[i];
    appendRampSurface(cr, terrain, palette, bounceColor, surfaceArrays);
    appendRampTrim(cr, terrain, palette, trimArrays);
  }

  const surfaceGeo = finalizeGeometry(surfaceArrays);
  if (surfaceGeo) {
    const detailTex = buildRampDetailTexture(disposables);
    const surfaceMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      ...(detailTex.map ? { map: detailTex.map } : {}),
      ...(detailTex.bumpMap ? { bumpMap: detailTex.bumpMap, bumpScale: 0.14 } : {}),
      roughness: palette.roughness,
      metalness: palette.metalness,
      flatShading: false,
      side: THREE.FrontSide,
    });
    const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
    surfaceMesh.name = `ground_ramps_surface_${biome}`;
    surfaceMesh.castShadow = false;
    surfaceMesh.receiveShadow = true;
    group.add(surfaceMesh);
    disposables.push(surfaceGeo, surfaceMat);
  }

  const trimGeo = finalizeGeometry(trimArrays);
  if (trimGeo) {
    const hasEmissive = Boolean(palette.fissureEmissiveHex && (palette.fissureEmissiveIntensity ?? 0) > 0);
    const trimMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: palette.trimRoughness,
      metalness: palette.trimMetalness,
      emissive: hasEmissive ? new THREE.Color(palette.fissureEmissiveHex) : new THREE.Color('#000000'),
      emissiveIntensity: hasEmissive ? clamp(palette.fissureEmissiveIntensity ?? 0, 0, 0.85) : 0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide,
    });
    const trimMesh = new THREE.Mesh(trimGeo, trimMat);
    trimMesh.name = hasEmissive ? `ground_ramps_fissures_${biome}` : `ground_ramps_trim_${biome}`;
    trimMesh.castShadow = false;
    trimMesh.receiveShadow = !hasEmissive;
    group.add(trimMesh);
    disposables.push(trimGeo, trimMat);
  }

  return group;
}
