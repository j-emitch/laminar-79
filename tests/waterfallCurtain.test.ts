import * as THREE from 'three';
import { expect, it } from 'vitest';
import { waterfallCurtain } from '../src/render/waterfallCurtain';
import { TerrainField, getTerrainPreset } from '../src/sim/terrain';

it('joins the feeder to the falling water at the cliff edge and bounds its full wind drift', () => {
  const terrain = new TerrainField(getTerrainPreset('aurelia_mesa'));
  const point = new THREE.Vector3();
  const falls = terrain.placeWaterfallsForBiome();
  expect(falls.length).toBeGreaterThan(0);
  for (const [i, wf] of falls.entries()) {
    const profile = terrain.sampleWaterfallClearProfile(wf, 12);
    for (const spray of [false, true]) {
      const g = waterfallCurtain(terrain, wf, profile, i, spray);
      const { position, uv } = g.attributes;
      const bound = g.boundingSphere!;
      const lip = new Set<number>();
      const feed = new Set<number>();
      const plunge = new Set<number>();
      const corners = g.index!.array;
      for (let j = 0; j < corners.length; j += 3) {
        const t = [corners[j], corners[j + 1], corners[j + 2]];
        const v = t.map(k => uv.getY(k));
        for (const k of t) {
          if (uv.getY(k) !== 0) continue;
          lip.add(k);
          if (Math.min(...v) < 0) feed.add(k);
          if (Math.max(...v) > 0) plunge.add(k);
        }
      }
      expect(lip.size).toBeGreaterThan(1);
      expect(plunge).toEqual(lip);
      if (!spray) expect(feed).toEqual(lip);
      let clearance = Infinity, padding = Infinity;
      for (let j = 0; j < position.count; j++) {
        point.fromBufferAttribute(position, j);
        const v = Math.max(0, uv.getY(j));
        const drift = 0.28 * wf.dropHeight * (spray ? 1.65 : 1) * v * v;
        padding = Math.min(padding, bound.radius - point.distanceTo(bound.center) - drift);
        if (v < 0.96) {
          const margin = v === 0 ? 0 : spray ? 3.2 : 1.75;
          clearance = Math.min(clearance, point.y - terrain.heightAt(point.x, point.z) - margin);
        }
      }
      g.dispose();
      expect(clearance, wf.id).toBeGreaterThan(-0.001);
      expect(padding, wf.id).toBeGreaterThan(-0.001);
    }
  }
});
