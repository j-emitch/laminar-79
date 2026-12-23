import * as THREE from 'three';
import { finishSampling } from './sampling';
import { clamp } from '../sim/math';
import { REGION_RADIUS } from '../sim/passage';
import type { TerrainField } from '../sim/terrain';
import { TERRAIN_CENTER_X, TERRAIN_CENTER_Z, TERRAIN_SPAN } from './environmentBuilders';

export function perimeterIndex(i: number, cols: number): number {
  const side = cols - 1;
  const j = i % side;
  return [j, side + j * cols, cols * cols - 1 - j, (side - j) * cols][Math.floor(i / side)];
}

/** Extend the existing clustered land/water grids without sacrificing detail in
 * the central basin. The inner row shares every perimeter sample with its parent.
 * Both meshes use the parent's live lighting, waves, shore and wake uniforms. */
export function outerGrid(source: THREE.BufferGeometry, field: TerrainField, water: boolean): THREE.BufferGeometry {
  return finishSampling(outerSteps(source, field, water));
}

export function* outerSteps(source: THREE.BufferGeometry, field: TerrainField, water: boolean) {
  const geo = new THREE.BufferGeometry();
  const positions = source.getAttribute('position');
  const cols = Math.sqrt(positions.count);
  const side = cols - 1;
  const stride = 4 * side;
  const innerBandRows = 92;
  const outerBandRows = 12;
  const rows = innerBandRows + outerBandRows;
  const count = stride * (rows + 1);
  const index = new Uint32Array(rows * stride * 6);
  const attrs: Record<string, THREE.BufferAttribute> = {};
  for (const [name, attr] of Object.entries(source.attributes)) {
    attrs[name] = new THREE.BufferAttribute(new Float32Array(count * attr.itemSize), attr.itemSize);
    geo.setAttribute(name, attrs[name]);
  }

  for (let i = 0; i < stride; i++) {
    const edge = perimeterIndex(i, cols);
    for (const [name, attr] of Object.entries(attrs)) {
      const input = source.getAttribute(name);
      if (input instanceof THREE.BufferAttribute) attr.copyAt(i, input, edge);
    }
  }
  const waterLevel = field.config.waterLevel ?? -999;
  const extent = REGION_RADIUS + 2450; // beyond full shader haze even at the expanded rim
  const half = TERRAIN_SPAN / 2;
  const denseLimit = REGION_RADIUS + 80;
  let cursor = 0;
  for (let row = 1; row <= rows; row++) {
    yield;
    const radius =
      row <= innerBandRows
        ? half + ((denseLimit - half) * row) / innerBandRows
        : denseLimit + ((extent - denseLimit) * (row - innerBandRows)) / outerBandRows;
    const scale = radius / half;
    for (let i = 0; i < stride; i++) {
      const k = row * stride + i;
      const next = row * stride + (i + 1) % stride;
      index[cursor++] = k;
      index[cursor++] = k - stride;
      index[cursor++] = next;
      index[cursor++] = next;
      index[cursor++] = k - stride;
      index[cursor++] = next - stride;
      const x = TERRAIN_CENTER_X + (attrs.position.getX(i) - TERRAIN_CENTER_X) * scale;
      const z = TERRAIN_CENTER_Z + (attrs.position.getZ(i) - TERRAIN_CENTER_Z) * scale;
      const h = field.heightAt(x, z);
      const depth = waterLevel - h;
      const river = field.riverMaskAt(x, z);
      attrs.position.setXYZ(k, x, water ? waterLevel : h, z);
      if (water) {
        attrs.aSignedDepth.setX(k, depth);
        attrs.aShoreDist.setX(k, clamp(depth * 6, 0, 140));
        attrs.aRiverMask.setX(k, river);
        const dx = field.riverCenterX(z + 12) - field.riverCenterX(z - 12);
        const length = Math.hypot(dx, 24);
        attrs.aFlowDir.setXY(k, dx / length, 24 / length);
      } else {
        const b = field.biomeWeightsAt(x, z);
        attrs.aBiome.setXYZW(k, b.alpine, b.jungle, b.desert, b.ocean);
        attrs.aRiver.setX(k, river);
        attrs.aSaltPlaya.setX(k, field.saltPlayaMaskAt(x, z));
        attrs.aSunVis.setX(k, 1);
        attrs.aDetail.setXYZW(k, clamp((h - field.config.baseAltitude) / field.config.maxRelief, 0, 1), 0, 1, depth);
      }
    }
  }
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  if (!water) {
    yield;
    geo.computeVertexNormals();
    for (let i = 0; i < count; i++) attrs.aDetail.setY(i, 1 - attrs.normal.getY(i));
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
      mat.uniforms.uOuterExtent.value = REGION_RADIUS + 2450;
    }
    if (mat.uniforms.uWorldCenterXZ?.value instanceof THREE.Vector2) {
      mat.uniforms.uWorldCenterXZ.value.set(TERRAIN_CENTER_X, TERRAIN_CENTER_Z);
    }
  }
  const mesh = new THREE.Mesh(geo, inner.material);
  mesh.renderOrder = inner.renderOrder;
  return mesh;
}
