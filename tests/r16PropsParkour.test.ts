import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  FOOTPRINT_DECAL_FRAG,
  FOOTPRINT_SURFACE_STYLES,
} from '../src/render/footprintDecals';
import {
  SECRET_SITES_MAX_DRAWABLES,
  buildSecretSitesVisual,
} from '../src/render/secretSitesVisual';
import {
  PARKOUR_MAX_DRAWABLES,
  PARKOUR_NEAR_SHADOW_AND_AO_PARS,
  buildParkourMeshes,
} from '../src/render/surface/parkourMeshes';
import {
  THIN_ICE_FRAG,
  THIN_ICE_VERT,
  WORLD_INTERACTIONS_MAX_DRAWABLES,
  buildWorldInteractionsVisual,
} from '../src/render/worldInteractionsVisual';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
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

describe('Round 16 Wave 16A props, thin-ice, parkour & secret-site upgrades', () => {
  it('wires thin-ice contact AO, localized cracking, softer skirt fade, solid prop shadows/solar grid/desert relief, and dual setNearSunShadow signature', () => {
    const reg = buildWorldInteractables(
      'borealis_fjord',
      () => -8,
      () => 0
    );
    const patch = reg.thinIcePatches[0];
    const solid = reg.items.find((it) => it.kind !== 'thin_ice_patch')!;
    const handle = buildWorldInteractionsVisual(makeRegistry('borealis_fjord', [patch, solid]));
    try {
      expect(handle.drawableCount).toBeLessThanOrEqual(WORLD_INTERACTIONS_MAX_DRAWABLES);
      assertGlslHygiene('THIN_ICE_VERT', THIN_ICE_VERT);
      assertGlslHygiene('THIN_ICE_FRAG', THIN_ICE_FRAG);

      // Contact AO chunk + localized cracking + skirt softening in THIN_ICE_FRAG
      expect(THIN_ICE_FRAG).toContain('uContactOccluders');
      expect(THIN_ICE_FRAG).toContain('uContactFade');
      expect(THIN_ICE_FRAG).toContain('aoEvalContactOccluders(vWorldPos, iceN)');
      expect(THIN_ICE_FRAG).toContain('smoothstep(0.46, 0.92, vVerticalAO)');
      expect(THIN_ICE_FRAG).toContain('crackLoc');
      expect(THIN_ICE_FRAG).toContain('bootLoc');
      expect(THIN_ICE_FRAG).toContain('skyFill');
      expect(THIN_ICE_FRAG).toContain('sunDiff');

      const iceMat = handle.thinIceMaterial!;
      expect(iceMat.uniforms.uContactOccluders).toBe(handle.contactAOUniforms.uContactOccluders);
      expect(iceMat.uniforms.uContactFade).toBe(handle.contactAOUniforms.uContactFade);

      handle.setContactOccluders({
        leftBoot: { x: patch.pos.x + 0.2, y: patch.pos.y + 0.2, z: patch.pos.z - 0.1, radius: 0.19, fade: 0.95 },
      });
      expect(iceMat.uniforms.uContactOccluders.value[0].w).toBeCloseTo(0.19, 4);
      expect(iceMat.uniforms.uContactFade.value[0]).toBeCloseTo(0.95, 4);

      // Supports worldRenderer.ts 5-arg (center, radiusM) signature without corrupting taps, plus setShadowTapCount.
      const shadowTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
      const shadowMat = new THREE.Matrix4().makeTranslation(3, 4, 5);
      handle.setShadowTapCount(5);
      expect(iceMat.uniforms.uShadowTapCount.value).toBe(5);
      handle.setNearSunShadow(shadowTex, shadowMat, true, { x: 1, y: 2, z: 3 }, 18);
      expect(iceMat.uniforms.uHasNearSunShadow.value).toBe(1);
      expect(iceMat.uniforms.uNearSunShadowMap.value).toBe(shadowTex);
      expect(iceMat.uniforms.uShadowTapCount.value).toBe(5);
      handle.setShadowTapCount(100);
      expect(iceMat.uniforms.uShadowTapCount.value).toBe(9);
      handle.setShadowTapCount(0);
      expect(iceMat.uniforms.uShadowTapCount.value).toBe(1);

      // Verify solid interactable shader includes near-sun shadows, contact AO, solar grid, and stone slope shading.
      const solidMat = handle.solidMesh!.material as THREE.MeshStandardMaterial;
      const stub = makeStandardStub();
      solidMat.onBeforeCompile(stub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      expect(stub.uniforms.uNearSunShadowMap).toBe(iceMat.uniforms.uNearSunShadowMap);
      expect(stub.uniforms.uShadowTapCount).toBe(iceMat.uniforms.uShadowTapCount);
      expect(stub.uniforms.uContactOccluders).toBe(handle.contactAOUniforms.uContactOccluders);
      expect(stub.fragmentShader).toContain('wiEvalNearSunShadow');
      expect(stub.fragmentShader).toContain('aoEvalContactOccluders');
      expect(stub.fragmentShader).toContain('wiStoneW');
      expect(stub.fragmentShader).toContain('wiSolarW');
      expect(stub.fragmentShader).not.toMatch(/defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);

      shadowTex.dispose();
    } finally {
      handle.dispose();
    }
  });

  it('upgrades solar_relay pedestal to 20 segments with panel bezel rails and geothermal_vent to 20/24 segments', () => {
    const relay: WorldInteractable = {
      id: 'r16_relay',
      worldId: 'grand_harmonic',
      kind: 'solar_relay',
      category: 'interact',
      label: 'Relay',
      actionVerb: 'EXCAVATE',
      pos: { x: 0, y: 10, z: 0 },
      anchorPos: { x: 0, y: 12.2, z: 0 },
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
    const vent: WorldInteractable = {
      ...relay,
      id: 'r16_vent',
      worldId: 'vulcan_caldera',
      kind: 'geothermal_vent',
      pos: { x: 25, y: 10, z: 0 },
      anchorPos: { x: 25, y: 11.8, z: 0 },
    };

    const handle = buildWorldInteractionsVisual(makeRegistry('grand_harmonic', [relay, vent]));
    try {
      const solidPos = handle.solidMesh!.geometry.getAttribute('position') as THREE.BufferAttribute;
      const pedAngles = new Set<string>();
      const ventAngles = new Set<string>();
      const bezelFore = new THREE.Vector3(0.995, 0.008 + 0.0625, 0.585 + 0.03)
        .applyEuler(new THREE.Euler(0.48, 0.3, 0, 'XYZ'))
        .add(new THREE.Vector3(0, 11.85, 0));
      let sawBezel = false;
      const tmp = new THREE.Vector3();

      for (let i = 0; i < solidPos.count; i++) {
        tmp.fromBufferAttribute(solidPos, i);
        const rRelay = Math.hypot(tmp.x, tmp.z);
        if (Math.abs(tmp.y - 10.445) < 0.01 && Math.abs(rRelay - 0.65) < 0.01) {
          pedAngles.add(Math.atan2(tmp.z, tmp.x).toFixed(3));
        }
        if (tmp.distanceTo(bezelFore) < 0.12) {
          sawBezel = true;
        }
        const rVent = Math.hypot(tmp.x - 25, tmp.z);
        if (Math.abs(tmp.y - 11.85) < 0.02 && Math.abs(rVent - 0.95) < 0.02) {
          ventAngles.add(Math.atan2(tmp.z, tmp.x - 25).toFixed(3));
        }
      }
      expect(pedAngles.size).toBe(20);
      expect(sawBezel).toBe(true);
      expect(ventAngles.size).toBe(20);
    } finally {
      handle.dispose();
    }
  });

  it('gives vineArchMesh dedicated cedar timber material, collar/tail cue masks, thickened tails, 20-seg vent collar, and setShadowTapCount', () => {
    const vine = resolveCoursePiece(
      {
        id: 'r16_vine',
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
    const vent = resolveCoursePiece(
      {
        id: 'r16_thermal',
        kind: 'thermal_vent',
        biomeTag: 'obsidian_caldera',
        x: 18,
        z: 0,
        yaw: 0,
        width: 4.5,
        depth: 4.5,
      },
      () => 10
    );
    const pillar = resolveCoursePiece(
      {
        id: 'r16_pillar',
        kind: 'hex_pillar',
        biomeTag: 'obsidian_caldera',
        x: 28,
        z: 0,
        yaw: 0,
        width: 2.4,
        depth: 2.4,
      },
      () => 10
    );

    const handle = buildParkourMeshes([vine, vent, pillar]);
    try {
      expect(handle.drawableCount).toBeLessThanOrEqual(PARKOUR_MAX_DRAWABLES);
      expect(handle.vineArchMesh).not.toBeNull();
      expect(handle.vinePostMesh).not.toBeNull();
      expect(handle.skirtMesh).toBeNull();
      const archMesh = handle.vineArchMesh!;
      const archMat = archMesh.material as THREE.MeshStandardMaterial;
      const postMat = handle.vinePostMesh!.material as THREE.MeshStandardMaterial;
      const ledgeHandle = buildParkourMeshes([
        resolveCoursePiece({ id: 'r16_skirt_ref', kind: 'ledge', biomeTag: 'aurelia_mesa', x: 40, z: 0, yaw: 0, width: 3, depth: 3, height: 0.4, elevationOffset: 4.0 }, () => 10),
      ]);
      const skirtMat = ledgeHandle.skirtMesh!.material as THREE.MeshStandardMaterial;
      try {
        // Dedicated cedar timber material (distinct from SKIRT_MATERIAL_SPEC, outside vineWeight/ventWeight).
        expect(archMat).not.toBe(skirtMat);
        expect(postMat).not.toBe(skirtMat);
        expect(postMat.color.getHex()).toBe(0x5d4a36);
        expect(archMat.color.getHex()).toBe(0x5d4a36);
        expect(archMat.roughness).toBeCloseTo(0.90, 4);
        expect(archMat.metalness).toBeCloseTo(0.02, 4);
      } finally {
        ledgeHandle.dispose();
      }

      // archCueArray[0] = 0.85 so hanging tails actually receive biome lichen hue.
      const archCueState = archMesh.geometry.getAttribute('aCueState') as THREE.InstancedBufferAttribute;
      expect(archCueState.getX(0)).toBeCloseTo(0.85, 4);

      // instanceColor holds genuine biome lichen green tint (green channel dominates).
      const archCol = new THREE.Color();
      archMesh.getColorAt(0, archCol);
      expect(archCol.g).toBeGreaterThan(archCol.r);
      expect(archCol.g).toBeGreaterThan(archCol.b);

      // Verify aCueMask bands: 0.0 (timber), 0.30 (collars), 0.90 (thickened hanging tails ~5.5cm world radius).
      const aCueMask = archMesh.geometry.getAttribute('aCueMask') as THREE.BufferAttribute;
      const aPos = archMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      let sawTimber = false;
      let sawCollar = false;
      let sawTail = false;
      let tailMinX = Infinity;
      let tailMaxX = -Infinity;
      for (let i = 0; i < aCueMask.count; i++) {
        const m = aCueMask.getX(i);
        if (Math.abs(m - 0.0) < 1e-3) sawTimber = true;
        if (Math.abs(m - 0.30) < 1e-3) sawCollar = true;
        if (Math.abs(m - 0.90) < 1e-3) {
          sawTail = true;
          const x = aPos.getX(i);
          const y = aPos.getY(i);
          // At the top anchor station of the left inner tail (x ≈ -0.372, y ≈ -0.34).
          if (x < -0.35 && x > -0.395 && Math.abs(y + 0.34) < 0.02) {
            if (x < tailMinX) tailMinX = x;
            if (x > tailMaxX) tailMaxX = x;
          }
        }
      }
      expect(sawTimber).toBe(true);
      expect(sawCollar).toBe(true);
      expect(sawTail).toBe(true);
      // Full tail diameter in local X should be ~2 * 0.0124 = 0.0248 (~5.5cm world radius at sx ~ 4.5m).
      expect(tailMaxX - tailMinX).toBeGreaterThan(0.020);

      // Thermal vent collar upgraded to 20 radial segments.
      const ventPos = handle.getMeshForKind('thermal_vent')!.geometry.getAttribute('position') as THREE.BufferAttribute;
      const rimAngles = new Set<string>();
      for (let i = 0; i < ventPos.count; i++) {
        if (Math.abs(ventPos.getY(i) - 0.5) < 1e-4 && Math.hypot(ventPos.getX(i), ventPos.getZ(i)) > 0.35) {
          rimAngles.add(Math.atan2(ventPos.getZ(i), ventPos.getX(i)).toFixed(3));
        }
      }
      expect(rimAngles.size).toBe(20);

      // Lifted basalt side-face material specs on hex_pillar & thermal_vent.
      const pillarMat = handle.getMeshForKind('hex_pillar')!.material as THREE.MeshStandardMaterial;
      expect(pillarMat.color.getHex()).toBe(0x626770);
      const ventMat = handle.getMeshForKind('thermal_vent')!.material as THREE.MeshStandardMaterial;
      expect(ventMat.color.getHex()).toBe(0x353133);

      // setShadowTapCount forwards cleanly into shared parkour uniform used by all parkour materials.
      expect(PARKOUR_NEAR_SHADOW_AND_AO_PARS).toContain('uShadowTapCount');
      expect(handle.uniforms.uShadowTapCount.value).toBe(9);
      handle.setShadowTapCount(5);
      expect(handle.uniforms.uShadowTapCount.value).toBe(5);
      handle.setShadowTapCount(-4);
      expect(handle.uniforms.uShadowTapCount.value).toBe(1);
      handle.setShadowTapCount(42);
      expect(handle.uniforms.uShadowTapCount.value).toBe(9);

      const archStub = makeStandardStub();
      archMat.onBeforeCompile(archStub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      expect(archStub.uniforms.uShadowTapCount).toBe(handle.uniforms.uShadowTapCount);
      assertGlslHygiene('PARKOUR_NEAR_SHADOW_AND_AO_PARS', PARKOUR_NEAR_SHADOW_AND_AO_PARS);
    } finally {
      handle.dispose();
    }
  });

  it('wires secretSitesVisual shadow/occluder/tap methods to solid materials only and upgrades Aurelia chime shards to 6-sided crystal prisms', () => {
    for (const worldId of FLIGHT_WORLDS) {
      const handle = buildSecretSitesVisual(worldId);
      try {
        expect(handle.drawableCount).toBeLessThanOrEqual(SECRET_SITES_MAX_DRAWABLES);
        expect(typeof handle.setNearSunShadow).toBe('function');
        expect(typeof handle.setContactOccluders).toBe('function');
        expect(typeof handle.setShadowTapCount).toBe('function');
      } finally {
        handle.dispose();
      }
    }

    const aurelia = buildSecretSitesVisual('calibration');
    try {
      const liveShadowTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
      const dummyDispose = vi.spyOn(liveShadowTex, 'dispose');
      const mat4 = new THREE.Matrix4().makeTranslation(0, 1, 0);
      aurelia.setContactOccluders({
        leftBoot: { x: 1, y: 2, z: 3, radius: 0.2, fade: 0.85 },
      });
      aurelia.setShadowTapCount(4);
      aurelia.setNearSunShadow(liveShadowTex, mat4, true, { x: 5, y: 6, z: 7 }, 20);

      expect(aurelia.contactAOUniforms.uContactOccluders.value[0].w).toBeCloseTo(0.2, 4);
      const aStatic = aurelia.group.children.find((c) => c.name.endsWith('_static'))!;
      let solidChecked = 0;
      let crystalVertsNearChime = 0;
      const chime = aurelia.sites.find((s) => s.id === 'aurelia_glacier_chime')!;
      aurelia.group.updateMatrixWorld(true);
      const tmp = new THREE.Vector3();

      aStatic.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const std = mesh.material as THREE.MeshStandardMaterial;
        const stub = makeStandardStub();
        std.onBeforeCompile(stub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
        expect(stub.uniforms.uContactOccluders).toBe(aurelia.contactAOUniforms.uContactOccluders);
        expect(stub.uniforms.uNearSunShadowMap.value).toBe(liveShadowTex);
        expect(stub.uniforms.uShadowTapCount.value).toBe(4);
        expect(stub.uniforms.uNearShadowRadius.value).toBe(20);
        expect(stub.fragmentShader).toContain('aoEvalContactOccluders');
        expect(stub.fragmentShader).toContain('secEvalNearSunShadow');
        expect(stub.fragmentShader).not.toMatch(/defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);
        solidChecked++;

        if (std.roughness < 0.25 && std.metalness < 0.3) {
          const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
          for (let i = 0; i < pos.count; i++) {
            tmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
            if (Math.hypot(tmp.x - (chime.pos.x - 1.8 - 1.3), tmp.z - (chime.pos.z - 8.8)) < 2.2) {
              crystalVertsNearChime++;
            }
          }
        }
      });

      expect(solidChecked).toBe(3);
      // 6-sided prism with body quads (12 tris) + pyramidal cap (6 tris) + base cap (6 tris) = 24 tris = 72 verts per shard.
      expect(crystalVertsNearChime).toBeGreaterThanOrEqual(72);

      // Motes must NOT receive boot contact AO or near-sun shadow sampling.
      if (aurelia.tellInstancedMesh) {
        const moteMat = aurelia.tellInstancedMesh.material as THREE.MeshStandardMaterial;
        const moteStub = makeStandardStub();
        moteMat.onBeforeCompile(moteStub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
        expect(moteStub.uniforms.uContactOccluders).toBeUndefined();
        expect(moteStub.uniforms.uNearSunShadowMap).toBeUndefined();
      }

      aurelia.dispose();
      expect(dummyDispose).not.toHaveBeenCalled();
      liveShadowTex.dispose();
    } finally {
      aurelia.dispose();
    }
  });

  it('expands wading water rings (+18% size, later fadeOutStartFrac, 3 concentric ripple wave crests)', () => {
    const water = FOOTPRINT_SURFACE_STYLES.water;
    expect(water.widthM).toBeGreaterThanOrEqual(0.24 * 1.18);
    expect(water.lengthM).toBeGreaterThanOrEqual(0.24 * 1.18);
    expect(water.fadeOutStartFrac).toBeGreaterThan(0.15);
    expect(FOOTPRINT_DECAL_FRAG).toContain('outerRing');
    expect(FOOTPRINT_DECAL_FRAG).toContain('midRing');
    expect(FOOTPRINT_DECAL_FRAG).toContain('innerRing');
    expect(FOOTPRINT_DECAL_FRAG).toContain('outerTrough');
    expect(FOOTPRINT_DECAL_FRAG).toContain('innerTrough');
    assertGlslHygiene('FOOTPRINT_DECAL_FRAG', FOOTPRINT_DECAL_FRAG);
  });
});
