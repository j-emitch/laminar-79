import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createStardustMount } from '../src/boarding/mountStardust';
import {
  CRAFT_WEATHERING_FRAGMENT_PARS,
} from '../src/render/crafts/craftWeathering';
import { createVelvetExterior } from '../src/render/crafts/velvetExterior';
import { CRAFT_SPECS } from '../src/sim/craftSpecs';
import { lerp, smoothstep } from '../src/sim/math';

function glslSmoothstep(lo: number, hi: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

function evalR15Weathering(nz: number, ny: number, pz: number) {
  const cwForward = glslSmoothstep(0.15, 0.88, -nz);
  const cwAeroForward = glslSmoothstep(0.14, 0.78, -nz);
  const cwNoseGradient = 1.0 - glslSmoothstep(-3.2, 1.2, pz);
  const cwNoseTip = 1.0 - glslSmoothstep(-5.8, -2.5, pz);
  const cwFlatVerticalDamp =
    1.0 - 0.84 * glslSmoothstep(0.86, 0.99, -nz) * glslSmoothstep(-4.4, -3.2, pz);
  const cwScorchForward = Math.max(
    0,
    Math.min(
      1,
      Math.max(
        cwAeroForward * (0.28 + 0.72 * cwNoseGradient),
        cwNoseTip * glslSmoothstep(0.0, 0.3, -nz) * 0.78
      ) * cwFlatVerticalDamp
    )
  );
  const cwScorchBelly = glslSmoothstep(0.68, 0.96, -ny);
  const cwHeatZone = Math.max(
    0,
    Math.min(1, Math.pow(Math.max(cwScorchForward, 0), 1.85) + 0.24 * Math.pow(cwScorchBelly, 2.2))
  );
  const cwMaxEmissive = cwHeatZone * 0.48;
  const cwBelly = glslSmoothstep(0.1, 0.88, -ny);
  const cwFlank = 1.0 - glslSmoothstep(0.32, 0.94, Math.abs(ny));
  const cwSandFactor =
    0.1 + 0.42 * cwForward * cwFlatVerticalDamp + 0.22 * cwFlank + 0.14 * cwBelly;
  const cwSandFactorUndamped = 0.1 + 0.42 * cwForward + 0.22 * cwFlank + 0.14 * cwBelly;
  return {
    cwForward,
    cwAeroForward,
    cwNoseTip,
    cwFlatVerticalDamp,
    cwScorchForward,
    cwMaxEmissive,
    cwSandFactor,
    cwSandFactorUndamped,
  };
}

function wrapAngleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

describe('r15 wave 15A — Velvet strakes, Stardust liftNodeRing, and craftWeathering', () => {
  it('orients all 12 Velvet upper-deck strakes and 24 vent rims downward outward using YXZ Euler order', () => {
    const euler = new THREE.Euler(0.32, 0, 0, 'YXZ');
    const outerOffset = new THREE.Vector3();
    for (const angle of [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5]) {
      euler.set(0.32, angle, 0, 'YXZ');
      outerOffset.set(0, 0, 0.59).applyEuler(euler);
      expect(outerOffset.y).toBeCloseTo(-0.59 * Math.sin(0.32), 5);
    }

    const velvet = createVelvetExterior();
    try {
      velvet.group.updateMatrixWorld(true);
      const staticHull = velvet.group.getObjectByName('velvet_static_hull')!;
      expect(staticHull).toBeDefined();

      const lilacMesh = staticHull.children.find((obj): obj is THREE.Mesh => {
        if (!(obj as THREE.Mesh).isMesh) return false;
        const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
        return mat.color.getHex() === CRAFT_SPECS.velvet_saucer.accentTrimHex;
      });
      expect(lilacMesh).toBeDefined();

      const posAttr = lilacMesh!.geometry.getAttribute('position');
      const v = new THREE.Vector3();
      const verts: THREE.Vector3[] = [];
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(lilacMesh!.matrixWorld);
        verts.push(v.clone());
      }

      // Check all 12 radial strakes (including front near pi and flanks near +/-pi/2).
      const expectedSlope = -Math.tan(0.32);
      for (let i = 0; i < 12; i++) {
        const ribAngle = ((i + 0.5) / 12) * Math.PI * 2;
        let innerSumY = 0;
        let innerSumR = 0;
        let innerN = 0;
        let outerSumY = 0;
        let outerSumR = 0;
        let outerN = 0;

        for (const p of verts) {
          const r = Math.hypot(p.x, p.z);
          if (r < 2.95 || r > 4.1) continue;
          const ang = Math.atan2(p.x, p.z);
          if (Math.abs(wrapAngleDiff(ang, ribAngle)) > 0.03) continue;
          if (r < 3.15) {
            innerSumY += p.y;
            innerSumR += r;
            innerN++;
          } else if (r > 3.92) {
            outerSumY += p.y;
            outerSumR += r;
            outerN++;
          }
        }

        expect(innerN, `strake ${i} inner edge`).toBeGreaterThan(0);
        expect(outerN, `strake ${i} outer edge`).toBeGreaterThan(0);
        const yInner = innerSumY / innerN;
        const rInner = innerSumR / innerN;
        const yOuter = outerSumY / outerN;
        const rOuter = outerSumR / outerN;
        const slope = (yOuter - yInner) / (rOuter - rInner);

        expect(yOuter, `strake ${i} (angle=${ribAngle.toFixed(2)}) outer edge below inner`).toBeLessThan(
          yInner - 0.25
        );
        expect(slope, `strake ${i} slope matches saucer`).toBeCloseTo(expectedSlope, 1);
      }

      // Check all 24 vent plate collar rims sit flush at LOUVER_RING_Y - rOff * 0.31 and slope downward outward.
      const LOUVER_RING_RADIUS = 3.56;
      const LOUVER_RING_Y = 1.7;
      for (let i = 0; i < 12; i++) {
        const pinAngle = (i / 12) * Math.PI * 2;
        const sa = Math.sin(pinAngle);
        const ca = Math.cos(pinAngle);
        for (const rOff of [-0.36, 0.36]) {
          const targetR = LOUVER_RING_RADIUS + rOff;
          const targetY = LOUVER_RING_Y - rOff * 0.31;
          let inSumY = 0;
          let inN = 0;
          let outSumY = 0;
          let outN = 0;
          let allSumY = 0;
          let allN = 0;

          for (const p of verts) {
            const radial = p.x * sa + p.z * ca;
            const tangent = p.x * ca - p.z * sa;
            const dr = radial - targetR;
            if (Math.abs(tangent) > 0.4 || Math.abs(dr) > 0.06) continue;
            if (Math.abs(p.y - targetY) > 0.09) continue;
            allSumY += p.y;
            allN++;
            if (dr < -0.02) {
              inSumY += p.y;
              inN++;
            } else if (dr > 0.02) {
              outSumY += p.y;
              outN++;
            }
          }

          expect(allN, `vent rim ${i} rOff=${rOff}`).toBeGreaterThan(0);
          expect(allSumY / allN).toBeCloseTo(targetY, 1);
          expect(inN).toBeGreaterThan(0);
          expect(outN).toBeGreaterThan(0);
          expect(outSumY / outN).toBeLessThan(inSumY / inN);
        }
      }
    } finally {
      velvet.dispose();
    }
  });

  it('keeps Stardust liftNodeRing hidden at idle walk-around (currentRamp = 0.3806) and clamped inside plasmaDisc', () => {
    const mount = createStardustMount();
    try {
      const padGroup = mount.visual.group.getObjectByName('stardust_plasma_pad') as THREE.Group;
      const ring = mount.visual.group.getObjectByName('stardust_lift_node_ring') as THREE.Mesh;
      expect(padGroup).toBeDefined();
      expect(ring).toBeDefined();
      const mat = ring.material as THREE.MeshStandardMaterial;

      // Exact idle walk-around state at 7.2m (proxCrack = 0.3806)
      const idleRamp = 0.3806;
      expect(smoothstep(0.62, 0.88, idleRamp)).toBe(0);
      mount.visual.setParkedPose({ x: 0, y: 0, z: 0 }, 0, 0.4, idleRamp, false);
      expect(ring.visible).toBe(false);
      expect(mat.opacity).toBe(0);
      expect(mat.emissiveIntensity).toBe(0);

      // Still hidden at ramp boundary 0.62
      mount.visual.setParkedPose({ x: 0, y: 0, z: 0 }, 0, 0.6, 0.62, false);
      expect(ring.visible).toBe(false);
      expect(mat.opacity).toBe(0);

      // Active ramp range [0.65..1.0]: scale clamped inside scaled plasmaDisc (radius 2.45 * padScale)
      const offsetDist = Math.hypot(ring.position.x, ring.position.z);
      const ringBaseOuterR = 0.66 + 0.024;
      const discBaseR = 2.45;
      for (const ramp of [0.65, 0.72, 0.75, 0.88, 1.0]) {
        mount.visual.setParkedPose({ x: 0, y: 0, z: 0 }, 0, 1.0, ramp, false);
        const padScale = lerp(0.18, 1.0, smoothstep(0.0, 0.65, ramp));
        const expectedScale = Math.min(padScale * 0.86, lerp(0.35, 0.86, ramp));
        const expectedRingRamp = smoothstep(0.62, 0.88, ramp);

        expect(ring.scale.x).toBeCloseTo(expectedScale, 5);
        expect(ring.scale.y).toBeCloseTo(expectedScale, 5);
        expect(ring.scale.z).toBeCloseTo(expectedScale, 5);
        expect(offsetDist + ringBaseOuterR * ring.scale.x).toBeLessThan(discBaseR * padScale);
        expect(ring.visible).toBe(expectedRingRamp > 0.01);
        expect(mat.opacity).toBeCloseTo(expectedRingRamp * 0.72, 4);
        expect(mat.emissiveIntensity).toBeLessThanOrEqual(0.85);
      }
    } finally {
      mount.visual.dispose();
    }
  });

  it('heats tapered supersonic nose cones, damps flat intakes/bulkheads for scorch & sand, and preserves GLSL hygiene', () => {
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain(
      'float cwFlatVerticalDamp = 1.0 - 0.84 * smoothstep(0.86, 0.99, -cwN.z) * smoothstep(-4.4, -3.2, cwP.z);'
    );
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain(
      'float cwNoseTip = 1.0 - smoothstep(-5.8, -2.5, cwP.z);'
    );
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain(
      'float cwAeroForward = smoothstep(0.14, 0.78, -cwN.z);'
    );
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('cwForward * cwFlatVerticalDamp');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain(
      'cwScorchEmissive = min(cwEmberColor * cwHotCore * 0.48, vec3(0.65))'
    );

    // Strictly ascending smoothstep edges across the entire fragment block.
    const smoothstepRe = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    let match: RegExpExecArray | null;
    let count = 0;
    while ((match = smoothstepRe.exec(CRAFT_WEATHERING_FRAGMENT_PARS)) !== null) {
      count++;
      expect(Number(match[1])).toBeLessThan(Number(match[2]));
    }
    expect(count).toBeGreaterThanOrEqual(6);

    const chronosTip = evalR15Weathering(-0.95, 0.0, -5.8);
    const chronosCap = evalR15Weathering(-0.95, 0.0, -5.82);
    const chronosDorsal = evalR15Weathering(-0.17, 0.985, -5.4);
    const chronosChine = evalR15Weathering(-0.22, 0.2, -5.4);
    const chronosCheek = evalR15Weathering(-0.98, 0.0, -2.5);
    const solNose = evalR15Weathering(-0.38, 0.2, -4.0);
    const midIntake = evalR15Weathering(-0.98, 0.0, -1.73);
    const stardustNoseBulkhead = evalR15Weathering(-1.0, 0.0, -3.25);
    const stardustFrontFace = evalR15Weathering(-1.0, 0.0, -3.35);
    const stardustBulkhead = evalR15Weathering(-1.0, 0.0, 0.0);
    const rearNose = evalR15Weathering(0.5, 0.2, -5.5);

    expect(chronosTip.cwScorchForward).toBeGreaterThan(0.85);
    expect(chronosCap.cwScorchForward).toBeCloseTo(1.0, 3);
    expect(chronosCap.cwMaxEmissive).toBeLessThanOrEqual(0.48);
    expect(chronosDorsal.cwScorchForward).toBeGreaterThan(0.4);
    expect(chronosChine.cwScorchForward).toBeGreaterThan(0.55);
    expect(solNose.cwScorchForward).toBeGreaterThan(0.32);
    expect(solNose.cwScorchForward).toBeGreaterThan(midIntake.cwScorchForward);

    // Stardust front octagon bulkhead (z ∈ [-3.35, -3.15]), Chronos cheeks (z ∈ [-2.67, -2.33]),
    // mid-body intake (z = -1.73), and interior vertical bulkhead (z = 0) stay cleanly damped.
    expect(stardustNoseBulkhead.cwFlatVerticalDamp).toBeLessThan(0.25);
    expect(stardustNoseBulkhead.cwScorchForward).toBeLessThan(0.25);
    expect(stardustNoseBulkhead.cwMaxEmissive).toBeLessThan(0.03);
    expect(stardustFrontFace.cwFlatVerticalDamp).toBeLessThan(0.25);
    expect(chronosCheek.cwFlatVerticalDamp).toBeLessThan(0.25);
    expect(chronosCheek.cwScorchForward).toBeLessThan(0.25);
    expect(midIntake.cwScorchForward).toBeLessThan(0.3);
    expect(midIntake.cwMaxEmissive).toBeLessThan(0.06);
    expect(stardustBulkhead.cwScorchForward).toBeLessThan(0.08);
    expect(stardustBulkhead.cwMaxEmissive).toBeLessThan(0.01);
    expect(rearNose.cwScorchForward).toBe(0);

    // Sand mask is damped on Stardust's real vertical front nose bulkhead.
    expect(stardustNoseBulkhead.cwSandFactor).toBeLessThan(
      stardustNoseBulkhead.cwSandFactorUndamped * 0.55
    );
    expect(stardustBulkhead.cwSandFactor).toBeLessThan(stardustBulkhead.cwSandFactorUndamped * 0.55);
  });
});
