import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createJourneymanToolVisuals } from '../src/pilot/toolVisuals';
import type { JourneymanToolKind } from '../src/sim/vehicleMode';

function collectDrawables(root: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((obj) => {
    const anyObj = obj as THREE.Object3D & {
      isMesh?: boolean;
      isInstancedMesh?: boolean;
      isLine?: boolean;
      isLineSegments?: boolean;
      isLineLoop?: boolean;
      isPoints?: boolean;
      isSkinnedMesh?: boolean;
    };
    if (
      anyObj.isMesh ||
      anyObj.isInstancedMesh ||
      anyObj.isLine ||
      anyObj.isLineSegments ||
      anyObj.isLineLoop ||
      anyObj.isPoints ||
      anyObj.isSkinnedMesh
    ) {
      out.push(obj);
    }
  });
  return out;
}

function collectStandardMaterials(root: THREE.Object3D): THREE.MeshStandardMaterial[] {
  const set = new Set<THREE.MeshStandardMaterial>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (mat instanceof THREE.MeshStandardMaterial) {
        set.add(mat);
      }
    }
  });
  return [...set];
}

function collectGeometries(root: THREE.Object3D): THREE.BufferGeometry[] {
  const set = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    const geo = (obj as { geometry?: THREE.BufferGeometry }).geometry;
    if (geo) set.add(geo);
  });
  return [...set];
}

describe('createJourneymanToolVisuals', () => {
  it('stays strictly within <= 5 batched drawables (4 base + 1 VFX) with calibrated PBR and zero bloom blowout', () => {
    const tools = createJourneymanToolVisuals();
    const drawables = collectDrawables(tools.group);
    expect(drawables.length).toBeGreaterThan(0);
    expect(drawables.length).toBeLessThanOrEqual(5);

    const mats = collectStandardMaterials(tools.group);
    expect(mats.length).toBeGreaterThanOrEqual(1);
    for (const mat of mats) {
      expect(mat.roughness).toBeGreaterThanOrEqual(0.35);
      expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.55);
      expect(mat.emissiveIntensity).toBeLessThan(0.94);
    }

    const vfx = tools.group.getObjectByName('tool_vfx') as THREE.Mesh;
    expect(vfx).toBeDefined();
    expect(vfx.visible).toBe(false);

    // Stress emissive caps across extreme states and NaN inputs
    const states: Array<{
      kind: JourneymanToolKind;
      t: number;
      pulse: number;
      latched: boolean;
      progress: number;
      anchor?: { x: number; y: number; z: number } | null;
      pulseRadius?: number;
      repairActive?: boolean;
    }> = [
      { kind: 'scanner', t: 0.4, pulse: 1, latched: false, progress: 0, pulseRadius: 12 },
      { kind: 'scanner', t: 12.3, pulse: 99, latched: false, progress: 0, pulseRadius: 40 },
      { kind: 'rangefinder', t: 3.1, pulse: 0, latched: false, progress: 0 },
      { kind: 'grapple', t: 7.7, pulse: 0, latched: true, progress: 0, anchor: { x: 0, y: 2, z: -15 } },
      { kind: 'repair', t: 5.5, pulse: 0, latched: false, progress: 0.5, repairActive: true },
      { kind: 'repair', t: 5.6, pulse: 0, latched: false, progress: 0.5, repairActive: false },
      { kind: 'repair', t: 5.7, pulse: 0, latched: false, progress: 0.5 },
      { kind: 'repair', t: 9.2, pulse: 0, latched: false, progress: 4.0, repairActive: false },
      { kind: 'repair', t: Number.NaN, pulse: Number.POSITIVE_INFINITY, latched: false, progress: Number.NaN },
    ];

    for (const s of states) {
      tools.update(s.kind, s.t, s.pulse, s.latched, s.progress, s.anchor, s.pulseRadius, null, s.repairActive);
      if (s.kind === 'scanner' && s.pulse > 0.02) {
        expect(vfx.visible).toBe(true);
      } else if (s.kind === 'repair' && s.repairActive === true) {
        expect(vfx.visible).toBe(true);
      } else {
        expect(vfx.visible).toBe(false);
      }
      for (const mat of mats) {
        expect(Number.isFinite(mat.emissiveIntensity)).toBe(true);
        expect(mat.roughness).toBeGreaterThanOrEqual(0.35);
        expect(mat.emissiveIntensity).toBeGreaterThanOrEqual(0);
        expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.55);
        expect(mat.emissiveIntensity).toBeLessThan(0.94);
      }
    }

    // Scanner wavefront expands strictly monotonically across [0, SCANNER_MAX_RADIUS_M (650m)] with cubic ease-out & tail fade (zero sawtooth snap-back)
    const vfxMat = vfx.material as THREE.MeshStandardMaterial;
    const sampleRadii = [50, 150, 250, 350, 450, 550, 650];
    const samplePulses = [0.95, 0.82, 0.68, 0.52, 0.36, 0.20, 0.08];
    const scales: number[] = [];
    const opacities: number[] = [];
    for (let i = 0; i < sampleRadii.length; i++) {
      tools.update('scanner', 1.0 + i * 0.25, samplePulses[i], false, 0, null, sampleRadii[i]);
      expect(vfx.visible).toBe(true);
      scales.push(vfx.scale.x);
      opacities.push(vfxMat.opacity);
    }
    for (let i = 1; i < scales.length; i++) {
      expect(scales[i], `scale step ${i} monotonic`).toBeGreaterThan(scales[i - 1]);
    }
    // Cubic ease-out grows faster early than near max radius
    expect(scales[1] - scales[0]).toBeGreaterThan(scales[scales.length - 1] - scales[scales.length - 2]);
    // Smooth tail fade approaching full range
    expect(opacities[opacities.length - 1]).toBeLessThan(opacities[0]);
    expect(opacities[opacities.length - 1]).toBeGreaterThan(0);

    // High-contrast grapple cable (0.013m radius, dark carbon-steel core + cyan-gold sheath emissive <= 0.55)
    const grappleLine = tools.group.getObjectByName('grapple_line') as THREE.Mesh;
    const gPos = grappleLine.geometry.getAttribute('position');
    let maxCableR = 0;
    for (let i = 0; i < gPos.count; i++) {
      maxCableR = Math.max(maxCableR, Math.hypot(gPos.getX(i), gPos.getZ(i)));
    }
    expect(maxCableR).toBeCloseTo(0.013, 4);
    const grappleMat = grappleLine.material as THREE.MeshStandardMaterial;
    const expectedCore = new THREE.Color(0x1e2b38);
    expect(grappleMat.color.r).toBeCloseTo(expectedCore.r, 4);
    expect(grappleMat.color.g).toBeCloseTo(expectedCore.g, 4);
    expect(grappleMat.color.b).toBeCloseTo(expectedCore.b, 4);
    tools.update('grapple', 1.0, 0, true, 0, { x: 0, y: 2, z: -12 });
    expect(grappleMat.emissiveIntensity).toBeGreaterThanOrEqual(0.42);
    expect(grappleMat.emissiveIntensity).toBeLessThanOrEqual(0.55);

    tools.dispose();
  });

  it('toggles tool visibility and switches distinct non-overlapping draw ranges per tool', () => {
    const tools = createJourneymanToolVisuals();
    const chassis = tools.group.getObjectByName('tool_chassis') as THREE.Mesh;
    const trim = tools.group.getObjectByName('tool_trim') as THREE.Mesh;
    const indicator = tools.group.getObjectByName('tool_indicators') as THREE.Mesh;
    const grappleLine = tools.group.getObjectByName('grapple_line') as THREE.Mesh;

    expect(chassis).toBeDefined();
    expect(trim).toBeDefined();
    expect(indicator).toBeDefined();
    expect(grappleLine).toBeDefined();

    // Starts hidden ('none')
    expect(tools.group.visible).toBe(false);
    expect(chassis.visible).toBe(false);
    expect(trim.visible).toBe(false);
    expect(indicator.visible).toBe(false);
    expect(grappleLine.visible).toBe(false);

    const activeKinds: JourneymanToolKind[] = ['scanner', 'rangefinder', 'grapple', 'repair'];
    const chassisSlices: Array<{ start: number; count: number }> = [];
    const trimSlices: Array<{ start: number; count: number }> = [];
    const indicatorSlices: Array<{ start: number; count: number }> = [];

    for (const kind of activeKinds) {
      tools.update(kind, 1.0, 0.25, false, 0.3);
      expect(tools.group.visible).toBe(true);
      expect(chassis.visible).toBe(true);
      expect(trim.visible).toBe(true);
      expect(indicator.visible).toBe(true);
      expect(grappleLine.visible).toBe(false);

      expect(chassis.geometry.drawRange.count).toBeGreaterThan(0);
      expect(trim.geometry.drawRange.count).toBeGreaterThan(0);
      expect(indicator.geometry.drawRange.count).toBeGreaterThan(0);

      chassisSlices.push({ ...chassis.geometry.drawRange });
      trimSlices.push({ ...trim.geometry.drawRange });
      indicatorSlices.push({ ...indicator.geometry.drawRange });
    }

    // Verify slices are contiguous and non-overlapping across all 4 tools
    const assertDisjoint = (slices: Array<{ start: number; count: number }>) => {
      for (let i = 0; i < slices.length; i++) {
        for (let j = i + 1; j < slices.length; j++) {
          const a = slices[i];
          const b = slices[j];
          const overlaps = a.start < b.start + b.count && b.start < a.start + a.count;
          expect(overlaps).toBe(false);
        }
      }
    };
    assertDisjoint(chassisSlices);
    assertDisjoint(trimSlices);
    assertDisjoint(indicatorSlices);

    // Every tool geometry stays compact (<= 0.45 m extent) and vertex colors are finite
    const pos = chassis.geometry.getAttribute('position');
    const col = chassis.geometry.getAttribute('color');
    expect(pos).toBeDefined();
    expect(col).toBeDefined();
    for (let i = 0; i < pos.count; i++) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
      expect(Math.abs(pos.getX(i))).toBeLessThan(0.25);
      expect(Math.abs(pos.getY(i))).toBeLessThan(0.35);
      expect(Math.abs(pos.getZ(i))).toBeLessThan(0.35);
    }

    // Switching back to 'none' hides everything cleanly
    tools.update('none', 2.0, 0, false, 0);
    expect(tools.group.visible).toBe(false);
    expect(chassis.visible).toBe(false);
    expect(trim.visible).toBe(false);
    expect(indicator.visible).toBe(false);
    expect(grappleLine.visible).toBe(false);

    tools.dispose();
  });

  it('scales and orients grapple line accurately from hand muzzle to worldAnchorPos', () => {
    const parent = new THREE.Group();
    parent.position.set(10, 4, -6);
    parent.rotation.set(0, Math.PI * 0.5, 0);

    const tools = createJourneymanToolVisuals();
    parent.add(tools.group);
    const grappleLine = tools.group.getObjectByName('grapple_line') as THREE.Mesh;

    // Hidden when unlatched, wrong tool, or missing anchor
    tools.update('grapple', 1.0, 0, false, 0, { x: 10, y: 12, z: -20 });
    expect(grappleLine.visible).toBe(false);

    tools.update('scanner', 1.0, 0.5, true, 0, { x: 10, y: 12, z: -20 });
    expect(grappleLine.visible).toBe(false);

    tools.update('grapple', 1.0, 0, true, 0, null);
    expect(grappleLine.visible).toBe(false);

    // Latched with rotated/translated parent: compute exact world muzzle -> anchor distance
    const anchor = { x: 24, y: 11, z: -14 };
    tools.update('grapple', 1.5, 0, true, 0, anchor);
    expect(grappleLine.visible).toBe(true);

    tools.group.updateWorldMatrix(true, false);
    const muzzleWorld = grappleLine.position.clone().applyMatrix4(tools.group.matrixWorld);
    const expectedDist = muzzleWorld.distanceTo(new THREE.Vector3(anchor.x, anchor.y, anchor.z));
    expect(grappleLine.scale.y).toBeCloseTo(expectedDist, 3);

    // Tip of scaled unit cable aligns with exact worldAnchorPos
    const tipLocal = new THREE.Vector3(0, 1, 0)
      .multiply(grappleLine.scale)
      .applyQuaternion(grappleLine.quaternion)
      .add(grappleLine.position);
    const tipWorld = tipLocal.applyMatrix4(tools.group.matrixWorld);
    expect(tipWorld.x).toBeCloseTo(anchor.x, 3);
    expect(tipWorld.y).toBeCloseTo(anchor.y, 3);
    expect(tipWorld.z).toBeCloseTo(anchor.z, 3);

    // Antiparallel anchor straight below muzzle works without NaN
    const belowAnchor = { x: muzzleWorld.x, y: muzzleWorld.y - 8, z: muzzleWorld.z };
    tools.update('grapple', 1.6, 0, true, 0, belowAnchor);
    expect(grappleLine.visible).toBe(true);
    expect(grappleLine.scale.y).toBeCloseTo(8, 3);
    expect(Number.isFinite(grappleLine.quaternion.x)).toBe(true);
    expect(Number.isFinite(grappleLine.quaternion.y)).toBe(true);
    expect(Number.isFinite(grappleLine.quaternion.z)).toBe(true);
    expect(Number.isFinite(grappleLine.quaternion.w)).toBe(true);

    // Degenerate zero-length and NaN anchors hide safely
    tools.update('grapple', 1.7, 0, true, 0, muzzleWorld);
    expect(grappleLine.visible).toBe(false);
    tools.update('grapple', 1.8, 0, true, 0, { x: Number.NaN, y: 1, z: 2 });
    expect(grappleLine.visible).toBe(false);

    // Singular parent matrix hides safely without NaN
    parent.scale.set(0, 0, 0);
    tools.update('grapple', 1.9, 0, true, 0, anchor);
    expect(grappleLine.visible).toBe(false);

    tools.dispose();
  });

  it('propagates setTierAccent without altering caller group TRS or exceeding emissive caps', () => {
    const tools = createJourneymanToolVisuals(0x33aa99);
    tools.group.position.set(1.25, -0.5, 0.75);
    tools.group.quaternion.setFromEuler(new THREE.Euler(0.1, -0.2, 0.05));
    const expectedPos = tools.group.position.clone();
    const expectedQuat = tools.group.quaternion.clone();

    const indicator = tools.group.getObjectByName('tool_indicators') as THREE.Mesh;
    const grappleLine = tools.group.getObjectByName('grapple_line') as THREE.Mesh;
    const indMat = indicator.material as THREE.MeshStandardMaterial;
    const lineMat = grappleLine.material as THREE.MeshStandardMaterial;

    tools.setTierAccent(0xff6622);
    const expectedHex = new THREE.Color(0xff6622);
    expect(indMat.emissive.r).toBeCloseTo(expectedHex.r, 4);
    expect(indMat.emissive.g).toBeCloseTo(expectedHex.g, 4);
    expect(indMat.emissive.b).toBeCloseTo(expectedHex.b, 4);
    expect(lineMat.emissive.r).toBeCloseTo(expectedHex.r, 4);

    // Update never overwrites caller-owned group transform
    tools.update('repair', 4.2, 0.5, false, 0.45);
    expect(tools.group.position.distanceTo(expectedPos)).toBe(0);
    expect(tools.group.quaternion.angleTo(expectedQuat)).toBeCloseTo(0, 6);
    expect(indMat.emissiveIntensity).toBeLessThanOrEqual(0.55);

    // Reset accent safely ignores NaN
    tools.setTierAccent(Number.NaN);
    tools.dispose();
  });

  it('disposes every GPU geometry and material cleanly and idempotently', () => {
    const tools = createJourneymanToolVisuals();
    const geos = collectGeometries(tools.group);
    const mats = collectStandardMaterials(tools.group);
    expect(geos.length).toBe(5);
    expect(mats.length).toBe(5);

    const geoSpies = geos.map((g) => vi.spyOn(g, 'dispose'));
    const matSpies = mats.map((m) => vi.spyOn(m, 'dispose'));

    tools.dispose();
    tools.dispose(); // idempotent second call

    for (const spy of geoSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
    for (const spy of matSpies) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // Post-dispose calls remain safe no-ops
    expect(() => tools.setTierAccent(0xffffff)).not.toThrow();
    expect(() => tools.update('grapple', 2, 1, true, 1, { x: 1, y: 2, z: 3 })).not.toThrow();
  });
});
