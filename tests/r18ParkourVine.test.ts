import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  VINE_ROPE_RADIUS_M as CONST_VINE_ROPE_RADIUS_M,
  VINE_ROPE_RADIUS_MIN_M as CONST_VINE_ROPE_RADIUS_MIN_M,
} from '../src/pilot/pilotConstants';
import {
  PARKOUR_MAX_DRAWABLES,
  PARKOUR_MAX_EMISSIVE_INTENSITY,
  PARKOUR_PROGRAM_CACHE_KEY,
  VINE_ROPE_RADIUS_M,
  VINE_ROPE_RADIUS_MIN_M,
  VINE_ROPE_TAIL_EXT_M,
  buildParkourMeshes,
} from '../src/render/surface/parkourMeshes';
import { buildParkourCoursesA } from '../src/sim/surface/parkourCoursesA';
import { buildParkourCoursesB, buildVelvetShearCourse } from '../src/sim/surface/parkourCoursesB';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';
import { createParkourOutput, createParkourState, stepParkour } from '../src/sim/parkourEngine';
import { runRealRigChecks } from '../src/pilot/locomotionLab';

function makeStandardStub(): {
  uniforms: Record<string, THREE.IUniform>;
  vertexShader: string;
  fragmentShader: string;
  defines: Record<string, unknown>;
} {
  return {
    uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms),
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    defines: {},
  };
}

describe('Round 18 D11 parkour vine gantry, sculpted anchor, tapered rope tip & hand separation', () => {
  it('re-exports VINE_ROPE_RADIUS_M and VINE_ROPE_RADIUS_MIN_M identically from pilotConstants.ts', () => {
    expect(VINE_ROPE_RADIUS_M).toBe(CONST_VINE_ROPE_RADIUS_M);
    expect(VINE_ROPE_RADIUS_MIN_M).toBe(CONST_VINE_ROPE_RADIUS_MIN_M);
    expect(VINE_ROPE_RADIUS_MIN_M).toBeLessThan(VINE_ROPE_RADIUS_M);
  });

  it('routes vine_anchor gantry posts into dedicated warm cedar vinePostMesh with ground AO, shadows, fog/clip support, and clean dispose', () => {
    const course = buildVelvetShearCourse();
    const vinePieces = course.pieces.filter((p) => p.kind === 'vine_anchor');
    const nonVineElevated = course.pieces.filter((p) => p.kind === 'ledge' || p.kind === 'vault_rail');
    expect(vinePieces.length).toBeGreaterThan(0);

    const handle = buildParkourMeshes(course.pieces, { biomeId: 'calypso_canyon' });
    try {
      expect(handle.vinePostMesh).not.toBeNull();
      expect(handle.vineArchMesh).not.toBeNull();
      expect(handle.drawableCount).toBeLessThanOrEqual(PARKOUR_MAX_DRAWABLES);

      const postMesh = handle.vinePostMesh!;
      const archMesh = handle.vineArchMesh!;
      expect(postMesh.name).toBe('parkour_vine_posts');
      expect(postMesh.count).toBe(vinePieces.length * 2);
      expect(postMesh.castShadow).toBe(true);
      expect(postMesh.receiveShadow).toBe(true);

      // Metallic skirtMesh must exclude vine_anchor posts completely.
      const expectedSkirtCount = nonVineElevated.reduce((sum, p) => {
        const slabBot = p.obb.cy - p.obb.hy;
        const skirtTop = Math.min(p.deckY - 0.01, slabBot + 0.02);
        if (skirtTop - p.foundationBottomY <= 0.05) return sum;
        const needsPairs = p.kind === 'ledge' && p.obb.hz * 2 >= 6.0;
        // End rows span 90% of each long ledge. Add intermediate rows
        // wherever a single bay would exceed the 15 m support spacing.
        const zCount = needsPairs ? 1 + Math.ceil(0.9 * p.obb.hz * 2 / 15) : 1;
        const xCount = p.obb.hx >= 0.42 ? 2 : 1;
        return sum + xCount * zCount;
      }, 0);
      if (expectedSkirtCount === 0) {
        expect(handle.skirtMesh).toBeNull();
      } else {
        expect(handle.skirtMesh!.count).toBe(expectedSkirtCount);
      }

      const postMat = postMesh.material as THREE.MeshStandardMaterial;
      const archMat = archMesh.material as THREE.MeshStandardMaterial;
      expect(postMat).not.toBe(archMat);
      expect(postMat.color.getHex()).toBe(archMat.color.getHex());
      expect(postMat.roughness).toBeCloseTo(archMat.roughness, 4);
      expect(postMat.metalness).toBeCloseTo(archMat.metalness, 4);
      expect(postMat.emissiveIntensity).toBeLessThanOrEqual(PARKOUR_MAX_EMISSIVE_INTENSITY);
      expect(postMat.fog).toBe(true);
      expect(postMat.customProgramCacheKey()).toBe(PARKOUR_PROGRAM_CACHE_KEY);

      const postStub = makeStandardStub();
      postMat.onBeforeCompile(postStub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      expect(postStub.uniforms.uNearSunShadowMap).toBe(handle.uniforms.uNearSunShadowMap);
      expect(postStub.uniforms.uPureFlowDim).toBe(handle.uniforms.uPureFlowDim);
      expect(postStub.fragmentShader).toContain('pkEvalNearSunShadow');
      expect(postStub.fragmentShader).toContain('#include <fog_fragment>');
      expect(postStub.fragmentShader).toContain('#include <clipping_planes_fragment>');

      // Chamfered bounds stay strictly in [-0.5, +0.5] and groundOffsetM is non-negative (ground-probed).
      const postPos = postMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < postPos.count; i++) {
        expect(Math.abs(postPos.getX(i))).toBeLessThanOrEqual(0.5001);
        expect(Math.abs(postPos.getY(i))).toBeLessThanOrEqual(0.5001);
        expect(Math.abs(postPos.getZ(i))).toBeLessThanOrEqual(0.5001);
      }
      expect(postPos.count).toBeGreaterThan(200);
      const postGround = postMesh.geometry.getAttribute('aGroundOffsetM') as THREE.InstancedBufferAttribute;
      for (let i = 0; i < postMesh.count; i++) {
        expect(postGround.getX(i)).toBeGreaterThanOrEqual(0);
      }
    } finally {
      handle.dispose();
    }
    expect(handle.isDisposed()).toBe(true);
    expect(handle.vinePostMesh).toBeNull();
    expect(handle.drawableCount).toBe(0);
  });

  it('supports long deck spans with paired posts from footing to slab, including on rotated slopes', () => {
    const courses = [...buildParkourCoursesA(), ...buildParkourCoursesB()];
    const decks = courses.flatMap(c => c.pieces.filter(p => p.kind === 'ledge' && 1.8 * p.obb.hz > 15));
    expect(decks.length).toBeGreaterThan(0);
    // Straddle the first 15 m post span, then exercise multiple interior rows.
    for (const depth of [16.6, 16.7, 82]) {
      decks.push(resolveCoursePiece({
        id: 'rotated_pier_' + depth, kind: 'ledge', biomeTag: 'calypso_canyon',
        x: 22, z: -14, yaw: Math.PI / 5, width: 7, depth, height: .55, elevationOffset: 2,
      }, (x, z) => x * .09 - z * .19));
    }

    for (const piece of decks) {
      const handle = buildParkourMeshes([piece]);
      try {
        const posts = handle.skirtMesh!, o = piece.obb;
        const left: number[] = [], right: number[] = [];
        const matrix = new THREE.Matrix4();
        posts.geometry.computeBoundingBox();
        for (let i = 0; i < posts.count; i++) {
          posts.getMatrixAt(i, matrix);
          const dx = matrix.elements[12] - o.cx, dz = matrix.elements[14] - o.cz;
          const x = dx * o.rx + dz * o.rz, z = dx * o.fx + dz * o.fz;
          const bounds = posts.geometry.boundingBox!.clone().applyMatrix4(matrix);
          expect(bounds.min.y, piece.id).toBeCloseTo(piece.foundationBottomY, 3);
          expect(bounds.max.y, piece.id).toBeGreaterThanOrEqual(o.cy - o.hy);
          expect(bounds.max.y, piece.id).toBeLessThan(piece.deckY);
          expect(Math.abs(x), piece.id).toBeCloseTo(.79 * o.hx, 3);
          (x < 0 ? left : right).push(z);
        }
        left.sort((a, b) => a - b);
        right.sort((a, b) => a - b);
        expect(left, piece.id).toHaveLength(1 + Math.ceil(1.8 * o.hz / 15));
        expect(right, piece.id).toHaveLength(left.length);
        expect(left[0], piece.id).toBeCloseTo(-.9 * o.hz, 3);
        expect(left[left.length - 1], piece.id).toBeCloseTo(.9 * o.hz, 3);
        for (let row = 0; row < left.length; row++) {
          expect(right[row], piece.id).toBeCloseTo(left[row], 3);
          if (row === 0) continue;
          const gap = left[row] - left[row - 1];
          expect(gap, piece.id).toBeGreaterThan(0);
          expect(gap, piece.id).toBeLessThanOrEqual(15.001);
        }
      } finally {
        handle.dispose();
      }
    }
  });

  it('builds a single vine_anchor with zero skirtMesh, sculpted octagonal timber sleeve, twin collars, and compact bottom tie-lug inside [-0.5, +0.5]', () => {
    const vine = resolveCoursePiece(
      {
        id: 'r18_single_vine',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: 0,
        z: 0,
        yaw: 0,
        width: 1.2,
        depth: 1.2,
        height: 0.45,
        elevationOffset: 10.5,
        ropeLength: 7.2,
      },
      () => 10,
    );
    const handle = buildParkourMeshes([vine]);
    try {
      expect(handle.skirtMesh).toBeNull();
      expect(handle.vinePostMesh).not.toBeNull();
      expect(handle.drawableCount).toBe(4); // vine_anchor + vine_posts + vine_arches + vine_ropes

      const geo = handle.getMeshForKind('vine_anchor')!.geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const cue = geo.getAttribute('aCueMask') as THREE.BufferAttribute;

      let minY = Infinity;
      let maxY = -Infinity;
      let maxCue = -Infinity;
      let sawSleeveBark = false;
      let sawCollarLeft = false;
      let sawCollarRight = false;
      let sawBottomLug = false;
      let fullBoundsHighCueVerts = 0;

      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const m = cue.getX(i);

        expect(Math.abs(x)).toBeLessThanOrEqual(0.5001);
        expect(Math.abs(y)).toBeLessThanOrEqual(0.5001);
        expect(Math.abs(z)).toBeLessThanOrEqual(0.5001);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (m > maxCue) maxCue = m;

        if (m >= 0.08 && m <= 0.14 && Math.hypot(y, z) < 0.65) {
          sawSleeveBark = true;
        }
        if (m >= 0.36 && m <= 0.48) {
          if (x >= -0.2101 && x <= -0.1499) sawCollarLeft = true;
          if (x >= 0.1499 && x <= 0.2101) sawCollarRight = true;
          expect(Math.abs(x) >= 0.1499 && Math.abs(x) <= 0.2101).toBe(true);
        }
        if (y < -0.45 && Math.hypot(x, z) <= 0.16 && m <= 0.08) {
          sawBottomLug = true;
        }
        if (m > 0.55) fullBoundsHighCueVerts++;
      }

      expect(minY).toBeCloseTo(-0.5, 4);
      expect(maxY).toBeCloseTo(0.5, 4);
      expect(maxCue).toBeLessThanOrEqual(0.48);
      expect(maxCue).toBeGreaterThanOrEqual(0.36);
      expect(fullBoundsHighCueVerts).toBe(0);
      expect(sawSleeveBark).toBe(true);
      expect(sawCollarLeft).toBe(true);
      expect(sawCollarRight).toBe(true);
      expect(sawBottomLug).toBe(true);
      expect(pos.count).toBeGreaterThan(300);
    } finally {
      handle.dispose();
    }
  });

  it('clamps braided vine rope shaft to [VINE_ROPE_RADIUS_MIN_M, VINE_ROPE_RADIUS_M] and tapers smoothly to knotted apex [0, -1, 0]', () => {
    const vine = resolveCoursePiece(
      {
        id: 'r18_rope_vine',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: 0,
        z: 0,
        yaw: 0,
        width: 1.2,
        depth: 1.2,
        height: 0.45,
        elevationOffset: 10.5,
        ropeLength: 7.2,
      },
      () => 10,
    );
    const handle = buildParkourMeshes([vine]);
    try {
      const geo = handle.vineRopeMesh!.geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const norm = geo.getAttribute('normal') as THREE.BufferAttribute;

      let nearTipMaxR = 0;
      let nearTipVerts = 0;
      let apexVerts = 0;
      let tiltedTipNormals = 0;

      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const r = Math.hypot(x, z);

        if (y >= -0.9401 && r > 1e-6) {
          // Shaft stations (excluding top cap center vertex at r=0) stay inside shared radial bounds.
          expect(r).toBeGreaterThanOrEqual(VINE_ROPE_RADIUS_MIN_M - 1e-5);
          expect(r).toBeLessThanOrEqual(VINE_ROPE_RADIUS_M + 1e-5);
        } else if (Math.abs(y + 0.995) < 1e-4) {
          nearTipVerts++;
          if (r > nearTipMaxR) nearTipMaxR = r;
          const nx = norm.getX(i);
          const ny = norm.getY(i);
          const nz = norm.getZ(i);
          const radialDot = (nx * x + nz * z) / Math.max(1e-6, r);
          if (radialDot > 0.25 && ny < -0.1) tiltedTipNormals++;
        } else if (Math.abs(y + 1.0) < 1e-5) {
          apexVerts++;
          expect(r).toBeLessThan(1e-5);
        }
      }

      expect(nearTipVerts).toBeGreaterThan(0);
      expect(nearTipMaxR).toBeLessThan(0.008);
      expect(nearTipMaxR).toBeGreaterThan(0.003);
      expect(tiltedTipNormals).toBe(nearTipVerts);
      expect(apexVerts).toBe(10);
    } finally {
      handle.dispose();
    }
  });

  it('keeps total parkour drawables/world <= 18 across all 8 worlds', () => {
    const courses = [...buildParkourCoursesA(), ...buildParkourCoursesB()];
    expect(courses.length).toBe(8);
    let maxDrawables = 0;
    for (const course of courses) {
      const handle = buildParkourMeshes(course.pieces);
      try {
        expect(handle.drawableCount, course.id).toBeLessThanOrEqual(PARKOUR_MAX_DRAWABLES);
        if (handle.drawableCount > maxDrawables) maxDrawables = handle.drawableCount;
      } finally {
        handle.dispose();
      }
    }
    expect(maxDrawables).toBeLessThanOrEqual(18);
  });

  it('widens vine swing left-wrist offset for >=0.050m opp-forearm clearance while preserving >=3.4cm rope tail below left wrist', async () => {
    const course = buildVelvetShearCourse();
    const vine = course.pieces.find((p) => p.id === 'vs_vine_anchor_1')!;
    const st = createParkourState();
    const out = createParkourOutput();
    const L = vine.ropeLength || 7.2;
    st.mode = 'vine_swing';
    st.activePieceId = vine.id;
    st.activePieceKind = 'vine_anchor';
    st.vineAnchorX = vine.x;
    st.vineAnchorY = vine.obb.cy - vine.obb.hy + 0.04;
    st.vineAnchorZ = vine.z;
    st.vineDirX = 0;
    st.vineDirZ = -1;
    st.vineLength = L;
    st.vineTheta = 0.55; // sinT = +0.52 -> pullT = 0; test pullT=1 at theta = -0.55 next
    st.vineOmega = 0;
    st.yawRad = 0;
    st.stateTimer = 0.2;
    st.lastUpHeld = true;

    st.vineTheta = -0.55;
    stepParkour(
      st,
      out,
      {
        moveForward: 1,
        moveRight: 0,
        yawRad: 0,
        upHeld: true,
        upPressed: false,
        downHeld: false,
        downPressed: false,
        quickTurnPressed: false,
      },
      course.pieces,
      () => 0,
      () => -500,
      9.81,
      1 / 60,
    );
    const eff = st.vineTheta;
    const anchor = new THREE.Vector3(st.vineAnchorX, st.vineAnchorY, st.vineAnchorZ);
    const ropeEnd = new THREE.Vector3(
      anchor.x,
      anchor.y - L * Math.cos(eff),
      anchor.z - L * Math.sin(eff),
    );
    const u = anchor.clone().sub(ropeEnd).normalize();
    const botTail = ropeEnd.clone().addScaledVector(u, -VINE_ROPE_TAIL_EXT_M);
    const wristL = new THREE.Vector3(out.handTargetLX, out.handTargetLY, out.handTargetLZ);
    const tailBelowWristM = wristL.sub(botTail).dot(u);
    expect(tailBelowWristM).toBeGreaterThanOrEqual(0.0339);

    const rrc = await runRealRigChecks();
    expect(rrc.handTargetIkPassed).toBe(true);
    expect(rrc.vineHandOverlapCount).toBe(0);
    expect(rrc.vineOuterPalmDotMin).toBeGreaterThanOrEqual(0.65);
    expect(rrc.vineFingerCoreClearMinM).toBeGreaterThanOrEqual(0.005);
    expect(rrc.vineFingerMaxDistM).toBeLessThanOrEqual(0.053);
    expect(rrc.vineMinHandToOppForeM).toBeGreaterThanOrEqual(0.050);
  }, 120_000);
});
