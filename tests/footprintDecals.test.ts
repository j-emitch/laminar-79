import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  ALL_SURFACE_MATERIALS,
  type SurfaceMaterialKind,
} from '../src/sim/vehicleMode';
import {
  DEFAULT_FOOTPRINT_MAX_COUNT,
  FOOTPRINT_DECAL_FRAG,
  FOOTPRINT_DECAL_VERT,
  FOOTPRINT_NORMAL_BIAS_M,
  FOOTPRINT_POLYGON_OFFSET_FACTOR,
  FOOTPRINT_POLYGON_OFFSET_UNITS,
  FOOTPRINT_SURFACE_STYLES,
  FOOTPRINT_TOE_OUT_RAD,
  FOOTPRINT_WATER_WAVE_CLEARANCE_M,
  FootprintDecalSystem,
  createFootprintDecals,
  createFootprintStampInput,
} from '../src/render/footprintDecals';

function luma(rgb: readonly [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function countDrawables(root: THREE.Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) count++;
  });
  return count;
}

describe('FootprintDecalSystem', () => {
  it('uses strictly 1 InstancedMesh drawable (<= 2) with polygon offset and instanceColor', () => {
    const sys = createFootprintDecals();
    expect(sys.maxCount).toBe(DEFAULT_FOOTPRINT_MAX_COUNT);
    expect(sys.maxCount).toBe(256);
    expect(countDrawables(sys.group)).toBe(1);
    expect(countDrawables(sys.group)).toBeLessThanOrEqual(2);
    expect(sys.mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(sys.mesh.count).toBe(256);
    expect(sys.mesh.instanceColor).not.toBeNull();
    expect(sys.mesh.castShadow).toBe(false);
    expect(sys.mesh.receiveShadow).toBe(false);

    expect(sys.material.polygonOffset).toBe(true);
    expect(sys.material.polygonOffsetFactor).toBe(FOOTPRINT_POLYGON_OFFSET_FACTOR);
    expect(sys.material.polygonOffsetUnits).toBe(FOOTPRINT_POLYGON_OFFSET_UNITS);
    expect(sys.material.polygonOffsetFactor).toBe(-2);
    expect(sys.material.polygonOffsetUnits).toBe(-2);
    expect(sys.material.transparent).toBe(true);
    expect(sys.material.depthWrite).toBe(false);
    expect(sys.material.depthTest).toBe(true);
    expect(sys.material.side).toBe(THREE.FrontSide);

    const paramsAttr = sys.geometry.getAttribute('aParams');
    expect(paramsAttr).toBeDefined();
    expect(paramsAttr.itemSize).toBe(4);
    expect(paramsAttr.count).toBe(256);

    sys.dispose();
  });

  it('wraps around cleanly in the 256-slot ring buffer without exceeding capacity', () => {
    const sys = new FootprintDecalSystem();
    const input = createFootprintStampInput();

    for (let i = 0; i < 296; i++) {
      input.x = i * 0.5;
      input.y = 0;
      input.z = -i * 0.2;
      input.headingRad = 0;
      input.surface = 'snow';
      const slot = sys.stamp(input);
      expect(slot).toBe(i % 256);
    }

    expect(sys.getActiveCount()).toBe(256);
    expect(sys.getTotalStamped()).toBe(296);
    expect(sys.getWriteCursor()).toBe(40);

    // Slot 0 was overwritten by stamp #256; slot 39 by stamp #295; slot 40 remains stamp #40.
    expect(sys.getSlotSnapshot(0)?.x).toBeCloseTo(256 * 0.5, 5);
    expect(sys.getSlotSnapshot(39)?.x).toBeCloseTo(295 * 0.5, 5);
    expect(sys.getSlotSnapshot(40)?.x).toBeCloseTo(40 * 0.5, 5);

    sys.dispose();
  });

  it('defines distinct visual styles across all 9 SurfaceMaterialKinds and expands water rings', () => {
    expect(ALL_SURFACE_MATERIALS).toHaveLength(9);
    const sys = new FootprintDecalSystem();
    const seenTints = new Set<string>();
    const colorArr = sys.mesh.instanceColor!.array as Float32Array;

    ALL_SURFACE_MATERIALS.forEach((surface: SurfaceMaterialKind, idx: number) => {
      const style = FOOTPRINT_SURFACE_STYLES[surface];
      expect(style).toBeDefined();
      const tintKey = style.dryColor.map((c) => c.toFixed(3)).join(',');
      expect(seenTints.has(tintKey)).toBe(false);
      seenTints.add(tintKey);

      const slot = sys.stamp({
        x: idx * 2,
        y: 0,
        z: 0,
        headingRad: 0,
        surface,
      });
      expect(slot).toBe(idx);
      expect(colorArr[slot * 3]).toBeCloseTo(style.dryColor[0], 5);
      expect(colorArr[slot * 3 + 1]).toBeCloseTo(style.dryColor[1], 5);
      expect(colorArr[slot * 3 + 2]).toBeCloseTo(style.dryColor[2], 5);
    });

    expect(FOOTPRINT_SURFACE_STYLES.snow.shape).toBe('boot_deep');
    expect(FOOTPRINT_SURFACE_STYLES.sand.shape).toBe('boot_deep');
    expect(FOOTPRINT_SURFACE_STYLES.ice.shape).toBe('crampon');
    expect(FOOTPRINT_SURFACE_STYLES.salt.shape).toBe('salt_crust');
    expect(FOOTPRINT_SURFACE_STYLES.water.shape).toBe('water_ring');

    // Water ring expands in world scale and expires well before solid snow press.
    const waterSlot = ALL_SURFACE_MATERIALS.indexOf('water');
    const waterBefore = sys.getSlotSnapshot(waterSlot)!;
    const snowSlot = ALL_SURFACE_MATERIALS.indexOf('snow');
    const snowBefore = sys.getSlotSnapshot(snowSlot)!;
    expect(waterBefore.alpha).toBeGreaterThan(0);
    expect(snowBefore.alpha).toBeGreaterThan(0);

    sys.update(0.16);
    const waterPeak = sys.getSlotSnapshot(waterSlot)!;
    expect(waterPeak.alpha).toBeGreaterThan(waterBefore.alpha);

    sys.update(0.74);
    const waterMid = sys.getSlotSnapshot(waterSlot)!;
    expect(waterMid.inUse).toBe(true);
    expect(waterMid.scaleX).toBeGreaterThan(waterBefore.scaleX * 1.8);
    expect(waterMid.scaleZ).toBeGreaterThan(waterBefore.scaleZ * 1.8);
    expect(waterMid.alpha).toBeLessThan(waterPeak.alpha);

    sys.update(1.2);
    const waterExpired = sys.getSlotSnapshot(waterSlot)!;
    expect(waterExpired.inUse).toBe(false);
    expect(waterExpired.alpha).toBe(0);
    const matArr = sys.mesh.instanceMatrix.array as Float32Array;
    expect(matArr[waterSlot * 16 + 13]).toBeLessThan(-1000);
    expect(sys.getSlotSnapshot(snowSlot)!.inUse).toBe(true);

    sys.dispose();
  });

  it('produces darker, stronger wet-boot prints when wetStep=true', () => {
    const sys = new FootprintDecalSystem();
    const paramsArr = sys.geometry.getAttribute('aParams').array as Float32Array;
    const colorArr = sys.mesh.instanceColor!.array as Float32Array;

    for (const surface of ALL_SURFACE_MATERIALS) {
      const drySlot = sys.stamp({
        x: 0,
        y: 0,
        z: 0,
        headingRad: 0,
        surface,
        wetStep: false,
      });
      const wetSlot = sys.stamp({
        x: 1,
        y: 0,
        z: 0,
        headingRad: 0,
        surface,
        wetStep: true,
      });

      expect(paramsArr[drySlot * 4 + 2]).toBe(0);
      expect(paramsArr[wetSlot * 4 + 2]).toBe(1);

      const dryRgb: [number, number, number] = [
        colorArr[drySlot * 3],
        colorArr[drySlot * 3 + 1],
        colorArr[drySlot * 3 + 2],
      ];
      const wetRgb: [number, number, number] = [
        colorArr[wetSlot * 3],
        colorArr[wetSlot * 3 + 1],
        colorArr[wetSlot * 3 + 2],
      ];
      const drySnap = sys.getSlotSnapshot(drySlot)!;
      const wetSnap = sys.getSlotSnapshot(wetSlot)!;

      if (surface === 'water') {
        expect(wetSnap.shape).toBe('water_ring');
        expect(wetSnap.alpha).toBeGreaterThan(drySnap.alpha);
      } else {
        expect(luma(wetRgb)).toBeLessThan(luma(dryRgb));
        expect(wetSnap.alpha).toBeGreaterThan(drySnap.alpha);
        expect(wetSnap.scaleX).toBeGreaterThan(drySnap.scaleX);
      }
    }

    sys.dispose();
  });

  it('alternates left/right boot orientation and lateral offset cleanly', () => {
    const sys = new FootprintDecalSystem();
    const paramsArr = sys.geometry.getAttribute('aParams').array as Float32Array;

    const s0 = sys.stamp({ x: 0, y: 0, z: 0, headingRad: 0, surface: 'rock', lateralOffsetM: 0.11 });
    const s1 = sys.stamp({ x: 0, y: 0, z: 0, headingRad: 0, surface: 'rock', lateralOffsetM: 0.11 });
    const s2 = sys.stamp({ x: 0, y: 0, z: 0, headingRad: 0, surface: 'rock', lateralOffsetM: 0.11 });

    const left = sys.getSlotSnapshot(s0)!;
    const right = sys.getSlotSnapshot(s1)!;
    const leftAgain = sys.getSlotSnapshot(s2)!;

    expect(left.side).toBe(-1);
    expect(right.side).toBe(1);
    expect(leftAgain.side).toBe(-1);
    expect(paramsArr[s0 * 4 + 3]).toBe(-1);
    expect(paramsArr[s1 * 4 + 3]).toBe(1);

    // Opposite outward toe splay angles
    expect(left.headingRad).toBeCloseTo(FOOTPRINT_TOE_OUT_RAD, 5);
    expect(right.headingRad).toBeCloseTo(-FOOTPRINT_TOE_OUT_RAD, 5);

    // Opposite lateral offsets along +X when heading = 0 (fwd = -Z, right = +X)
    expect(left.x).toBeCloseTo(-0.11, 5);
    expect(right.x).toBeCloseTo(0.11, 5);

    sys.dispose();
  });

  it('applies +0.015 m terrain-normal bias and builds an orthonormal right-handed basis on slopes', () => {
    const sys = new FootprintDecalSystem();
    const matArr = sys.mesh.instanceMatrix.array as Float32Array;

    // Flat ground
    const flatSlot = sys.stamp({ x: 3, y: 12, z: -5, nx: 0, ny: 1, nz: 0, headingRad: 0, surface: 'dock' });
    expect(matArr[flatSlot * 16 + 12]).toBeCloseTo(3, 5);
    expect(matArr[flatSlot * 16 + 13]).toBeCloseTo(12 + FOOTPRINT_NORMAL_BIAS_M, 5);
    expect(matArr[flatSlot * 16 + 14]).toBeCloseTo(-5, 5);
    expect(FOOTPRINT_NORMAL_BIAS_M).toBe(0.015);
    expect(FOOTPRINT_WATER_WAVE_CLEARANCE_M).toBe(0.045);

    // Water ring stamps add +0.045m wave-crest clearance and boosted 0.60/0.74 opacity
    const waterSlot = sys.stamp({ x: 4, y: 1.5, z: -2, nx: 0, ny: 1, nz: 0, headingRad: 0, surface: 'water' });
    expect(matArr[waterSlot * 16 + 13]).toBeCloseTo(1.5 + FOOTPRINT_NORMAL_BIAS_M + FOOTPRINT_WATER_WAVE_CLEARANCE_M, 5);
    expect(FOOTPRINT_SURFACE_STYLES.water.baseOpacity).toBe(0.60);
    expect(FOOTPRINT_SURFACE_STYLES.water.wetOpacity).toBe(0.74);

    // Tilted slope (unnormalized input normal verifies normalization)
    const rawN = new THREE.Vector3(2, 4, -1);
    const unitN = rawN.clone().normalize();
    const slopeSlot = sys.stamp({
      x: 10,
      y: 20,
      z: 30,
      nx: rawN.x,
      ny: rawN.y,
      nz: rawN.z,
      headingRad: Math.PI * 0.3,
      surface: 'sand',
    });
    const o = slopeSlot * 16;
    const dx = matArr[o + 12] - 10;
    const dy = matArr[o + 13] - 20;
    const dz = matArr[o + 14] - 30;
    const biasLen = Math.hypot(dx, dy, dz);
    expect(biasLen).toBeCloseTo(0.015, 5);
    expect(dx / biasLen).toBeCloseTo(unitN.x, 4);
    expect(dy / biasLen).toBeCloseTo(unitN.y, 4);
    expect(dz / biasLen).toBeCloseTo(unitN.z, 4);

    // Matrix up column equals terrain normal; basis is right-handed (det > 0) and orthogonal.
    const upX = matArr[o + 4];
    const upY = matArr[o + 5];
    const upZ = matArr[o + 6];
    expect(upX).toBeCloseTo(unitN.x, 5);
    expect(upY).toBeCloseTo(unitN.y, 5);
    expect(upZ).toBeCloseTo(unitN.z, 5);

    const m = new THREE.Matrix4().fromArray(matArr, o);
    expect(m.determinant()).toBeGreaterThan(0);

    const right = new THREE.Vector3(matArr[o], matArr[o + 1], matArr[o + 2]).normalize();
    const up = new THREE.Vector3(upX, upY, upZ);
    const back = new THREE.Vector3(matArr[o + 8], matArr[o + 9], matArr[o + 10]).normalize();
    expect(Math.abs(right.dot(up))).toBeLessThan(1e-5);
    expect(Math.abs(up.dot(back))).toBeLessThan(1e-5);
    expect(Math.abs(right.dot(back))).toBeLessThan(1e-5);

    // Degenerate zero normal safely falls back to +Y; NaN coordinates rejected cleanly.
    const fallbackSlot = sys.stamp({ x: 1, y: 2, z: 3, nx: 0, ny: 0, nz: 0, headingRad: 0, surface: 'rock' });
    expect(sys.getSlotSnapshot(fallbackSlot)!.ny).toBe(1);
    expect(sys.stamp({ x: Number.NaN, y: 0, z: 0, headingRad: 0, surface: 'rock' })).toBe(-1);

    sys.dispose();
  });

  it('fades footprints cleanly over age, supports opacity scaling, and handles 1000 zero-GC cycles', () => {
    const sys = new FootprintDecalSystem({ maxCount: 64 });
    const input = createFootprintStampInput();
    input.surface = 'obsidian';
    const first = sys.stamp(input);
    const startAlpha = sys.getSlotSnapshot(first)!.alpha;
    expect(startAlpha).toBeGreaterThan(0.3);

    sys.update(FOOTPRINT_SURFACE_STYLES.obsidian.lifetimeSec * 0.8);
    const lateAlpha = sys.getSlotSnapshot(first)!.alpha;
    expect(lateAlpha).toBeLessThan(startAlpha);
    expect(lateAlpha).toBeGreaterThan(0);

    sys.update(FOOTPRINT_SURFACE_STYLES.obsidian.lifetimeSec * 0.25);
    expect(sys.getSlotSnapshot(first)!.inUse).toBe(false);
    expect(sys.getActiveCount()).toBe(0);

    sys.setOpacityScale(0.4);
    expect((sys.material.uniforms.uOpacityScale as { value: number }).value).toBeCloseTo(0.4, 5);
    sys.setOpacityScale(2.5);
    expect((sys.material.uniforms.uOpacityScale as { value: number }).value).toBe(1);

    for (let i = 0; i < 1000; i++) {
      input.x = i * 0.1;
      input.z = -i * 0.3;
      input.surface = ALL_SURFACE_MATERIALS[i % ALL_SURFACE_MATERIALS.length];
      input.wetStep = i % 5 === 0;
      sys.stamp(input);
      sys.update(1 / 60);
    }
    expect(sys.getActiveCount()).toBeLessThanOrEqual(64);

    sys.clear();
    expect(sys.getActiveCount()).toBe(0);
    expect(sys.getWriteCursor()).toBe(0);

    sys.dispose();
  });

  it('disposes cleanly and idempotently with zero duplicate InstancedMesh.dispose() calls', () => {
    const sys = new FootprintDecalSystem();
    const meshSpy = vi.spyOn(sys.mesh, 'dispose');
    const geoSpy = vi.spyOn(sys.geometry, 'dispose');
    const matSpy = vi.spyOn(sys.material, 'dispose');

    sys.stamp({ x: 0, y: 0, z: 0, headingRad: 0, surface: 'grass' });
    sys.dispose();
    sys.dispose();

    expect(sys.isDisposed()).toBe(true);
    expect(sys.group.children).toHaveLength(0);
    expect(meshSpy).toHaveBeenCalledTimes(1);
    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(sys.stamp({ x: 1, y: 0, z: 0, headingRad: 0, surface: 'grass' })).toBe(-1);
    expect(() => sys.update(0.1)).not.toThrow();
  });

  it('passes static GLSL hygiene checks (no reserved words, no inverted smoothstep, no dead uniforms)', () => {
    const combined = `${FOOTPRINT_DECAL_VERT}\n${FOOTPRINT_DECAL_FRAG}`
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');

    const forbidden = /\b(active|input|output|filter|sample|half|fixed)\b/;
    expect(forbidden.exec(combined)).toBeNull();

    // Ensure no constant smoothstep(a, b, x) has a > b.
    const smoothRe = /\bsmoothstep\s*\(\s*([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*,/g;
    let m: RegExpExecArray | null;
    let count = 0;
    while ((m = smoothRe.exec(combined)) !== null) {
      count++;
      expect(Number(m[1])).toBeLessThanOrEqual(Number(m[2]));
    }
    expect(count).toBeGreaterThan(0);

    // Every declared uniform is referenced more than once (declaration + use).
    const uniformMatches = FOOTPRINT_DECAL_FRAG.matchAll(/uniform\s+\w+\s+(\w+)\s*;/g);
    for (const u of uniformMatches) {
      const refs = FOOTPRINT_DECAL_FRAG.match(new RegExp(`\\b${u[1]}\\b`, 'g')) ?? [];
      expect(refs.length).toBeGreaterThanOrEqual(2);
    }
  });
});
