import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getHotspotSpecsForTier } from '../src/cockpit/cockpitBuilder';
import { FrameGovernor } from '../src/perf/frameGovernor';
import { vec3 } from '../src/sim/math';
import { buildWaveCrestSpraySystem } from '../src/surface/waterWaves';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('Round-11 polish regressions', () => {
  it('uses non-breaking hyphens for top-left mission titles and calibration labels', () => {
    const hudSrc = readSrc('src/render/hud.ts');
    expect(hudSrc).toContain("sim.encounter.title.replace(/-/g, '\\u2011')");
    expect(hudSrc).toContain("objStr = (objLabel ? `${actTag} • ${objLabel}` : actTag).replace(/-/g, '\\u2011');");
  });

  it('removes the 500ms FrameGovernor cap and resets frame clock on resume/unpause/load', () => {
    const wrSrc = readSrc('src/render/worldRenderer.ts');
    expect(wrSrc).toContain('public resetFrameClock(): void');
    expect(wrSrc).toContain('if (frameMs > 0.1) {');
    expect(wrSrc).not.toContain('frameMs > 0.1 && frameMs < 500');

    const mainSrc = readSrc('src/main.ts');
    expect((mainSrc.match(/this\.renderer\.resetFrameClock(?:\?\.)?\(\)/g) ?? []).length).toBeGreaterThanOrEqual(3);

    const gov = new FrameGovernor({ nativePixelRatio: 2 });
    let changed = false;
    for (let i = 0; i < 40; i++) {
      if (gov.recordFrame(650)) changed = true;
    }
    expect(changed).toBe(true);
    expect(gov.targetPixelRatio).toBeLessThan(2);
  });

  it('applies ascending far-horizon alpine anti-speckle LOD in terrain fragment shader', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');
    expect(envSrc).toContain('float farAlpineLodW = 1.0 - smoothstep(1400.0, 2600.0, distToCam);');
    expect(envSrc).toContain('float alpCouloirCoarse = mix(0.5, triplanarCrag(couloirP, triW, 0.10), farAlpineLodW);');
    expect(envSrc).toContain(
      'float alpStrataA = mix(0.5, triplanarCrag(vec3(alpTiltP.x * 0.46, alpTiltP.y * 1.48, alpTiltP.z * 0.46), triW, 0.10), farAlpineLodW);'
    );
    expect(envSrc).toMatch(/float exposedMidShelf =\s*farAlpineLodW\s*\*/);
  });

  it('supports optional clamped scaleBoost in WaveSpraySystem.emit with finite instance matrices', () => {
    const baseSpray = buildWaveCrestSpraySystem(16);
    const boostedSpray = buildWaveCrestSpraySystem(16);
    const pos = vec3(1, 20, -5);
    const vel = vec3(0, 1.2, -3);

    baseSpray.emit(pos, vel, 0.9, 0x3ecbe0);
    boostedSpray.emit(pos, vel, 0.9, 0x3ecbe0, 1.65);
    baseSpray.update(0.016, 1.0);
    boostedSpray.update(0.016, 1.0);

    expect(baseSpray.mesh.count).toBe(1);
    expect(boostedSpray.mesh.count).toBe(1);

    const mBase = new THREE.Matrix4();
    const mBoost = new THREE.Matrix4();
    baseSpray.mesh.getMatrixAt(0, mBase);
    boostedSpray.mesh.getMatrixAt(0, mBoost);
    const sBase = new THREE.Vector3();
    const sBoost = new THREE.Vector3();
    mBase.decompose(new THREE.Vector3(), new THREE.Quaternion(), sBase);
    mBoost.decompose(new THREE.Vector3(), new THREE.Quaternion(), sBoost);

    expect(Number.isFinite(sBoost.x)).toBe(true);
    expect(sBoost.x).toBeGreaterThan(sBase.x * 1.4);

    // Clamp extreme scaleBoost values safely
    boostedSpray.emit(pos, vel, 0.9, 0xc8f6ff, 99);
    boostedSpray.update(0.016, 1.02);
    boostedSpray.mesh.getMatrixAt(1, mBoost);
    mBoost.decompose(new THREE.Vector3(), new THREE.Quaternion(), sBoost);
    expect(sBoost.x).toBeLessThan(sBase.x * 2.8);

    baseSpray.dispose();
    boostedSpray.dispose();
  });

  it('keeps Chronos-X Mach Shock-Cone dial cleanly clear of MAX-throttle left-hand sightline', () => {
    const ias = getHotspotSpecsForTier('chronos_dart').find((h) => h.id === 'ias');
    const alt = getHotspotSpecsForTier('chronos_dart').find((h) => h.id === 'alt');
    expect(ias).toBeDefined();
    expect(alt).toBeDefined();
    expect(ias!.center).toEqual([-0.268, -0.192, -0.652]);
    expect(alt!.center).toEqual([0.268, -0.192, -0.652]);

    // Perspective ray projection from eye (0, 0, 0) onto z = -1 plane
    const shockFaceBottomX = (-0.268 - 0.043) / 0.652;
    const shockFaceBottomY = (-0.192 - 0.043) / 0.652;
    const gripX = -0.318 / 0.516;
    const gripY = -0.198 / 0.516;
    // Left grip projects cleanly outboard (more negative X) and below (more negative Y) shockFace
    expect(gripX).toBeLessThan(shockFaceBottomX);
    expect(gripY).toBeLessThan(shockFaceBottomY);

    const builderSrc = readSrc('src/cockpit/cockpitBuilder.ts');
    expect(builderSrc).toContain('shockGroup.position.set(-0.268, -0.192, -0.652);');
    expect(builderSrc).toContain('foilGroup.position.set(0.268, -0.192, -0.652);');
    expect(builderSrc).toContain('thrHandle.position.z = -0.37 - thr * 0.17;');
    expect(builderSrc).toContain('gripLeftLocal.set(0, 0.058, 0.048).applyMatrix4(thrHandle.matrix);');
  });
});
