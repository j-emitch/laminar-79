import * as THREE from 'three';
import { lerp, smoothstep } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import type { WaterfallClearProfileSample, WaterfallDef } from '../sim/types';

/**
 * The feeder and the falling sheet share the row at the cliff edge. Negative
 * V is wet channel, zero is the lip and positive V is the fraction of the drop.
 * Spray starts beyond the lip so that wind never moves water on the ground.
 */
export function waterfallCurtain(
  terrain: TerrainField,
  wf: WaterfallDef,
  profile: readonly WaterfallClearProfileSample[],
  seed: number,
  spray: boolean
): THREE.BufferGeometry {
  const segU = 14, segV = 20;
  const upstream = spray ? 0 : 4;
  const cols = segU + 1, rows = segV + upstream + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uv = new Float32Array(cols * rows * 2);
  const indices = new Uint16Array(segU * (rows - 1) * 6);
  const width = Math.max(12, wf.width);
  const fl = Math.hypot(wf.facingDir.x, wf.facingDir.z) || 1;
  const fx = wf.facingDir.x / fl, fz = wf.facingDir.z / fl;
  const lip = wf.topPos;
  let cursor = 0;
  for (let row = 0; row < rows; row++) {
    const v = (row - upstream) / segV;
    const fall = Math.max(0, v);
    const sample = fall * (profile.length - 1);
    const k = Math.min(profile.length - 2, Math.floor(sample));
    const a = profile[k].curtainPos, b = profile[k + 1].curtainPos;
    const x = lerp(a.x, b.x, sample - k);
    const z = lerp(a.z, b.z, sample - k);
    const height = lerp(a.y, b.y, sample - k) - fall * 3.5;
    const span = width * (spray ? 1.02 + fall * 0.34 : 0.94 + v * 0.26);
    for (let col = 0; col < cols; col++) {
      const u = col / segU;
      const lat = (u - 0.5) * span;
      const fold = Math.sin(u * Math.PI * 3 + seed * 1.7) * 1.15 * (1 - fall * 0.35) +
        Math.cos(u * Math.PI * 5 - fall * 4) * 0.45;
      const offset = fold * smoothstep(0, 0.13, fall) + (spray ? 2.4 : 0);
      let vx = x - fz * lat + fx * offset;
      let vz = z + fx * lat + fz * offset;
      let vy = height;
      if (v <= 0) {
        // The cliff has a 16 m level, notched sill behind the lip. Keep
        // the water descending towards the outlet through the whole notch.
        vx = lip.x - fz * lat + fx * (v * 75 + offset);
        vz = lip.z + fx * lat + fz * (v * 75 + offset);
        const bed = terrain.heightAt(vx, vz) + 0.07;
        const bank = smoothstep(0.22, 0.39, Math.abs(u - 0.5));
        const surface = lip.y + 1.61 - v * 1.24 + fold * 0.10;
        vy = lerp(Math.max(bed, surface), bed, spray ? 0 : bank);
      } else if (v < 0.96) {
        // Clear the steepest part of the horseshoe and its stone shoulders.
        const minClear = spray ? 3.2 : 1.75;
        for (let push = 0; push < 12; push++) {
          if (vy - terrain.heightAt(vx, vz) >= minClear) break;
          vx += fx * 1.6;
          vz += fz * 1.6;
        }
      }
      const i = row * cols + col;
      positions[i * 3] = vx;
      positions[i * 3 + 1] = vy;
      positions[i * 3 + 2] = vz;
      uv[i * 2] = u;
      uv[i * 2 + 1] = v;
      if (row < rows - 1 && col < segU) {
        indices[cursor++] = i;
        indices[cursor++] = i + cols;
        indices[cursor++] = i + 1;
        indices[cursor++] = i + 1;
        indices[cursor++] = i + cols;
        indices[cursor++] = i + cols + 1;
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  // computeWaterfallWindDeflection caps drift at 28% of the effective drop.
  // The outer spray shader multiplies that displacement by a further 1.65.
  const drop = Number.isFinite(wf.dropHeight) ? Math.max(8, wf.dropHeight) : 60;
  geo.boundingSphere!.radius += 0.28 * drop * (spray ? 1.65 : 1) + 0.01;
  return geo;
}
