import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  FOOTPRINT_DECAL_FRAG,
  FOOTPRINT_SURFACE_STYLES,
} from '../src/render/footprintDecals';
import {
  PARKOUR_MAX_DRAWABLES,
  PARKOUR_MAX_EMISSIVE_INTENSITY,
  PARKOUR_NEAR_SHADOW_AND_AO_PARS,
  buildParkourMeshes,
} from '../src/render/surface/parkourMeshes';
import {
  THIN_ICE_FRAG,
  THIN_ICE_VERT,
  WORLD_INTERACTIONS_MAX_DRAWABLES,
  buildWorldInteractionsVisual,
} from '../src/render/worldInteractionsVisual';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';
import {
  buildWorldInteractables,
  type WorldInteractable,
  type WorldInteractableRegistry,
} from '../src/sim/worldInteractions';

function makeRegistry(
  worldId: WorldInteractableRegistry['worldId'],
  items: WorldInteractable[]
): WorldInteractableRegistry {
  return {
    worldId,
    items,
    grappleAnchors: items.filter((it) => it.grappleable),
    thinIcePatches: items.filter((it) => it.kind === 'thin_ice_patch'),
  };
}

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function assertGlslHygiene(label: string, src: string): void {
  const clean = stripGlslComments(src);
  const reservedRe = /\b(active|input|output|filter|sample|half|fixed|flat|centroid|patch)\b/g;
  expect(clean.match(reservedRe) ?? [], `${label} reserved words`).toEqual([]);
  expect(clean, `${label} NUM_*_LIGHTS`).not.toMatch(/defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);

  const ifs = (clean.match(/^\s*#\s*(?:if|ifdef|ifndef)\b/gm) ?? []).length;
  const endifs = (clean.match(/^\s*#\s*endif\b/gm) ?? []).length;
  expect(ifs, `${label} balanced #if/#endif`).toBe(endifs);

  const smoothRe = /\bsmoothstep\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,/g;
  let sm: RegExpExecArray | null;
  while ((sm = smoothRe.exec(clean)) !== null) {
    expect(Number(sm[1]), `${label} smoothstep(${sm[1]}, ${sm[2]})`).toBeLessThan(Number(sm[2]));
  }

  const uniformRe = /\buniform\s+\w+\s+(\w+)(?:\[\d+\])?\s*;/g;
  let um: RegExpExecArray | null;
  while ((um = uniformRe.exec(clean)) !== null) {
    const name = um[1];
    const refs = clean.match(new RegExp(`\\b${name}\\b`, 'g')) ?? [];
    expect(refs.length, `${label} dead uniform ${name}`).toBeGreaterThan(1);
  }
}

describe('Round 15 Wave 15A props, water rings & parkour visual fixes', () => {
  it('aligns solar_relay strip, mounting stalk, collar, strobe orb, and resolveBeaconAnchor to < 1e-4m and smooths pedestal to 20 segments', () => {
    const relay: WorldInteractable = {
      id: 'r15_solar_relay',
      worldId: 'grand_harmonic',
      kind: 'solar_relay',
      category: 'interact',
      label: 'Relay Test',
      actionVerb: 'EXCAVATE',
      pos: { x: 12, y: 10, z: -8 },
      anchorPos: { x: 12, y: 12.2, z: -8 },
      groundHeight: 10,
      interactRadius: 5.5,
      grappleable: true,
      grappleRangeM: 38,
      requiredDurationSec: 3,
      colorHex: 0xf4a261,
      submerged: false,
      waterHeight: -999,
      active: true,
      completed: false,
      progress: 0,
      fractureState: 'intact',
      fractureLoad: 0,
      stressTimer: 0,
      cooldownSec: 0,
      metaValue: 1,
      requiresTool: 'none',
    };

    const handle = buildWorldInteractionsVisual(makeRegistry('grand_harmonic', [relay]));
    try {
      const solidMesh = handle.group.getObjectByName('world_interactables_solid') as THREE.Mesh;
      const emissiveMesh = handle.group.getObjectByName('world_interactables_emissive') as THREE.Mesh;
      const beaconMesh = handle.group.getObjectByName('world_interactables_beacons') as THREE.InstancedMesh;
      expect(solidMesh).toBeInstanceOf(THREE.Mesh);
      expect(emissiveMesh).toBeInstanceOf(THREE.Mesh);
      expect(beaconMesh).toBeInstanceOf(THREE.InstancedMesh);

      const euler = new THREE.Euler(0.48, 0.3, 0, 'XYZ');
      const panelCenter = new THREE.Vector3(12, 11.85, -8);
      const toWorld = (lx: number, ly: number, lz: number) =>
        new THREE.Vector3(lx, ly, lz).applyEuler(euler).add(panelCenter);

      // 1) Emissive status strip sits flush on top face at local (0, +0.062, 0).
      const ePos = emissiveMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      expect(ePos.count).toBeGreaterThan(36);
      const stripBox = new THREE.Box3();
      const orbBox = new THREE.Box3();
      const tmp = new THREE.Vector3();
      for (let i = 0; i < 36; i++) {
        tmp.fromBufferAttribute(ePos, i);
        stripBox.expandByPoint(tmp);
      }
      for (let i = 36; i < ePos.count; i++) {
        tmp.fromBufferAttribute(ePos, i);
        orbBox.expandByPoint(tmp);
      }
      const stripCenter = stripBox.getCenter(new THREE.Vector3());
      const expectedStrip = toWorld(0, 0.062, 0);
      expect(stripCenter.distanceTo(expectedStrip)).toBeLessThan(1e-4);

      // 2) Strobe orb center and hardware beacon halo instance matrix agree to < 1e-4m.
      const orbCenter = orbBox.getCenter(new THREE.Vector3());
      const expectedOrb = toWorld(0, 0.22, -0.56);
      expect(orbCenter.distanceTo(expectedOrb)).toBeLessThan(1e-4);

      const beaconMat = new THREE.Matrix4();
      beaconMesh.getMatrixAt(0, beaconMat);
      const beaconPos = new THREE.Vector3().setFromMatrixPosition(beaconMat);
      expect(beaconPos.distanceTo(orbCenter)).toBeLessThan(1e-4);

      // 3) Solid physical rear stalk connects panel rear edge into strobe collar.
      const sPos = solidMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const expectedStalkBase = toWorld(0, 0.02, -0.56);
      const expectedCollarCenter = toWorld(0, 0.14, -0.56);
      let nearStalkBase = false;
      let nearCollar = false;
      const pedAngles = new Set<string>();
      for (let i = 0; i < sPos.count; i++) {
        tmp.fromBufferAttribute(sPos, i);
        if (tmp.distanceTo(expectedStalkBase) < 0.05) nearStalkBase = true;
        if (tmp.distanceTo(expectedCollarCenter) < 0.08) nearCollar = true;
        // Pedestal top rim sits at y ~ 10.445 with r = 0.65 around (12, -8).
        const r = Math.hypot(tmp.x - 12, tmp.z + 8);
        if (Math.abs(tmp.y - 10.445) < 0.01 && Math.abs(r - 0.65) < 0.01) {
          pedAngles.add(Math.atan2(tmp.z + 8, tmp.x - 12).toFixed(3));
        }
      }
      expect(nearStalkBase).toBe(true);
      expect(nearCollar).toBe(true);
      expect(pedAngles.size).toBe(20);
    } finally {
      handle.dispose();
    }
  });

  it('subdivides thin_ice_patch to 48 segments, matches disc/skirt join AO & alpha, wires near-sun shadows and solid contact AO', () => {
    const reg = buildWorldInteractables(
      'borealis_fjord',
      () => -8,
      () => 0
    );
    const patch = reg.thinIcePatches[0];
    expect(patch).toBeDefined();

    const handle = buildWorldInteractionsVisual(makeRegistry('borealis_fjord', [patch, reg.items.find((i) => i.kind !== 'thin_ice_patch')!]));
    try {
      expect(handle.drawableCount).toBeLessThanOrEqual(WORLD_INTERACTIONS_MAX_DRAWABLES);
      const iceMesh = handle.group.getObjectByName('world_interactables_thin_ice') as THREE.Mesh;
      expect(iceMesh).toBeInstanceOf(THREE.Mesh);

      const pos = iceMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const ao = iceMesh.geometry.getAttribute('aAO') as THREE.BufferAttribute;
      const uv = iceMesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
      const topY = patch.pos.y + 0.14;
      const discAngles = new Set<string>();
      const skirtTopAngles = new Set<string>();
      const skirtBotAngles = new Set<string>();
      let discAOMismatch = 0;
      let skirtTopAOMismatch = 0;
      let skirtBotAOMismatch = 0;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - patch.pos.x;
        const dy = pos.getY(i);
        const dz = pos.getZ(i) - patch.pos.z;
        const r = Math.hypot(dx, dz);
        const rNorm = Math.hypot(uv.getX(i) - 0.5, uv.getY(i) - 0.5) * 2;
        if (Math.abs(dy - topY) < 0.01) {
          if (r < 1e-3) {
            if (Math.abs(ao.getX(i) - 0.92) > 1e-3) discAOMismatch++;
          } else if (Math.abs(rNorm - 0.82) < 0.02) {
            skirtTopAngles.add(Math.atan2(dz, dx).toFixed(3));
            if (Math.abs(ao.getX(i) - 0.92) > 1e-3) skirtTopAOMismatch++;
          } else {
            discAngles.add(Math.atan2(dz, dx).toFixed(3));
            if (Math.abs(ao.getX(i) - 0.92) > 1e-3) discAOMismatch++;
          }
        } else {
          skirtBotAngles.add(Math.atan2(dz, dx).toFixed(3));
          if (Math.abs(ao.getX(i) - 0.45) > 1e-3) skirtBotAOMismatch++;
        }
      }

      expect(discAngles.size).toBe(48);
      expect(skirtTopAngles.size).toBe(48);
      expect(skirtBotAngles.size).toBe(48);
      expect(discAOMismatch).toBe(0);
      expect(skirtTopAOMismatch).toBe(0);
      expect(skirtBotAOMismatch).toBe(0);

      // Shader assertions: no radial alpha fade gap, vertical skirt fade, sun+hemi shading, near-sun shadows.
      expect(THIN_ICE_FRAG).not.toMatch(/1\.0\s*-\s*smoothstep\(\s*0\.84\s*,\s*1\.0\s*,\s*rNorm\s*\)/);
      expect(THIN_ICE_FRAG).toContain('evalNearSunShadowMap');
      expect(THIN_ICE_FRAG).toContain('uNearSunShadowMap');
      expect(THIN_ICE_FRAG).toContain('uNearSunShadowMatrix');
      expect(THIN_ICE_FRAG).toContain('uHasNearSunShadow');
      expect(THIN_ICE_FRAG).toContain('uShadowTapCount');
      expect(THIN_ICE_FRAG).toContain('uSkyHorizon');
      expect(THIN_ICE_FRAG).toContain('skirtFade');
      assertGlslHygiene('THIN_ICE_VERT', THIN_ICE_VERT);
      assertGlslHygiene('THIN_ICE_FRAG', THIN_ICE_FRAG);

      // Safe dummy shadow defaults & clean updates.
      const mat = handle.thinIceMaterial!;
      expect(mat.uniforms.uNearSunShadowMap.value).toBeInstanceOf(THREE.DataTexture);
      const dummyTex = mat.uniforms.uNearSunShadowMap.value as THREE.DataTexture;
      const texDisposeSpy = vi.spyOn(dummyTex, 'dispose');
      expect(mat.uniforms.uHasNearSunShadow.value).toBe(0);
      expect(mat.uniforms.uShadowTapCount.value).toBe(9);

      const liveTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
      const shadowMat = new THREE.Matrix4().makeTranslation(1, 2, 3);
      handle.setNearSunShadow(liveTex, shadowMat, true, 5);
      expect(mat.uniforms.uHasNearSunShadow.value).toBe(1);
      expect(mat.uniforms.uNearSunShadowMap.value).toBe(liveTex);
      expect(mat.uniforms.uShadowTapCount.value).toBe(5);
      handle.setNearSunShadow(null, shadowMat, false, 99);
      expect(mat.uniforms.uHasNearSunShadow.value).toBe(0);
      expect(mat.uniforms.uNearSunShadowMap.value).toBe(dummyTex);
      expect(mat.uniforms.uShadowTapCount.value).toBe(9);
      liveTex.dispose();

      // Solid contact AO plumbing (uContactOccluders[4] + uContactFade[4]).
      handle.setContactOccluders({
        leftBoot: { x: 1, y: 2, z: 3, radius: 0.18, fade: 0.9 },
      });
      expect(handle.contactAOUniforms.uContactOccluders.value[0].w).toBeCloseTo(0.18, 4);
      expect(handle.contactAOUniforms.uContactFade.value[0]).toBeCloseTo(0.9, 4);

      const solidMat = handle.solidMesh!.material as THREE.MeshStandardMaterial;
      const fakeSolid = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\nvoid main(){}',
        fragmentShader:
          '#include <common>\n#include <clipping_planes_fragment>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>\nvoid main(){}',
      };
      solidMat.onBeforeCompile(fakeSolid as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      expect(fakeSolid.uniforms.uContactOccluders).toBe(handle.contactAOUniforms.uContactOccluders);
      expect(fakeSolid.uniforms.uContactFade).toBe(handle.contactAOUniforms.uContactFade);
      expect(fakeSolid.fragmentShader).toContain('aoEvalContactOccluders');
      assertGlslHygiene('wiSolidVert', fakeSolid.vertexShader);
      assertGlslHygiene('wiSolidFrag', fakeSolid.fragmentShader);

      handle.dispose();
      handle.dispose();
      expect(texDisposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      handle.dispose();
    }
  });

  it('adds dark-teal inner refraction ring contrast to water_ring while preserving opacity gates', () => {
    expect(FOOTPRINT_SURFACE_STYLES.water.baseOpacity).toBe(0.60);
    expect(FOOTPRINT_SURFACE_STYLES.water.wetOpacity).toBe(0.74);
    expect(FOOTPRINT_DECAL_FRAG).toContain('outerTrough');
    expect(FOOTPRINT_DECAL_FRAG).toContain('innerTrough');
    expect(FOOTPRINT_DECAL_FRAG).toContain('darkTealTrough');

    const troughMatch = FOOTPRINT_DECAL_FRAG.match(
      /darkTealTrough\s*=\s*vec3\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/
    );
    expect(troughMatch).not.toBeNull();
    const r = Number(troughMatch![1]);
    const g = Number(troughMatch![2]);
    const b = Number(troughMatch![3]);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // Clearly dark teal against bright white shore foam.
    expect(luma).toBeLessThan(0.2);
    expect(b).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(r);
    assertGlslHygiene('FOOTPRINT_DECAL_FRAG', FOOTPRINT_DECAL_FRAG);
  });

  it('adds organic wood collars and tapered flanking vine tails on vineArchMesh with zero extra drawables', () => {
    const vine = resolveCoursePiece(
      {
        id: 'r15_vine_arch',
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
      () => 10
    );

    const handle = buildParkourMeshes([vine]);
    try {
      // Strictly same 4 drawables (vine_anchor + skirt + vine_arches + vine_ropes) and <= 18.
      expect(handle.drawableCount).toBe(4);
      expect(handle.drawableCount).toBeLessThanOrEqual(PARKOUR_MAX_DRAWABLES);
      expect(handle.vineArchMesh).not.toBeNull();

      const archMat = handle.vineArchMesh!.material as THREE.MeshStandardMaterial;
      expect(archMat.emissiveIntensity).toBeLessThanOrEqual(PARKOUR_MAX_EMISSIVE_INTENSITY);
      expect(handle.uniforms.uPureFlowDim.value).toBe(1.0);
      expect(PARKOUR_NEAR_SHADOW_AND_AO_PARS).toContain('PK_SHADOW_UNPACK');

      const archPos = handle.vineArchMesh!.geometry.getAttribute('position') as THREE.BufferAttribute;
      let minTailY = Infinity;
      let maxTailY = -Infinity;
      let centralSwingIntruders = 0;
      for (let i = 0; i < archPos.count; i++) {
        const px = archPos.getX(i);
        const py = archPos.getY(i);
        if (py < minTailY) minTailY = py;
        if (py > maxTailY) maxTailY = py;
        // Hanging vine tails below knee-brace level must stay clear of the central swing lane (|x| <= 0.34).
        if (py < -2.6 && Math.abs(px) < 0.34) centralSwingIntruders++;
      }
      // Tapered hanging tails descend below the knee-brace floor (-2.56) and stay clear of swing lane.
      expect(minTailY).toBeLessThan(-3.5);
      expect(maxTailY).toBeGreaterThanOrEqual(0.58);
      expect(centralSwingIntruders).toBe(0);
      // Significantly richer geometry than the old bare box gantry (~156 verts).
      expect(archPos.count).toBeGreaterThan(500);

      handle.setPureFlow(true);
      expect(handle.uniforms.uPureFlowDim.value).toBeLessThan(0.5);
    } finally {
      handle.dispose();
    }
  });
});
