import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import { REFLECTION_LAYER } from '../src/render/planarReflection';
import {
  SECRET_SITES_MAX_DRAWABLES,
  SECRET_SITES_MAX_EMISSIVE,
  SECRET_TELL_EMISSIVE_FRAG,
  SECRET_TELL_EMISSIVE_VERT,
  SECRET_TELL_VOLUMETRIC_FRAG,
  SECRET_TELL_VOLUMETRIC_VERT,
  buildSecretSitesVisual,
} from '../src/render/secretSitesVisual';
import {
  SECRET_SITES,
  getSecretsForWorld,
} from '../src/sim/discoveryAtlas';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { getTerrainPreset, type TerrainBiomeId } from '../src/sim/terrain';

const WORLD_TO_BIOME: Record<FlightWorld, TerrainBiomeId> = {
  calibration: 'aurelia_mesa',
  twin_mirrors: 'saturnia_spires',
  roche_slingshot: 'orion_ridge',
  grand_harmonic: 'hyperion_trench',
  velvet_shear: 'calypso_canyon',
  vulcan_caldera: 'obsidian_caldera',
  borealis_fjord: 'aurora_fjord',
  free_flight: 'orrery_lab',
};

const FORBIDDEN_GLSL_ES_WORDS = [
  'active',
  'input',
  'output',
  'filter',
  'sample',
  'half',
  'fixed',
  'texture2D',
  'cast',
  'namespace',
  'using',
  'template',
  'class',
  'union',
  'enum',
  'typedef',
  'this',
  'extern',
  'interface',
  'superp',
  'sizeof',
  'goto',
  'long',
  'short',
  'double',
  'unsigned',
  'static',
  'inline',
  'noinline',
  'public',
  'resource',
  'partition',
];

function stripGlslComments(glsl: string): string {
  return glsl.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function findReservedWordHits(glsl: string): string[] {
  const hits: string[] = [];
  for (const word of FORBIDDEN_GLSL_ES_WORDS) {
    const re = new RegExp(`\\b${word}\\b`, 'g');
    if (re.test(glsl)) hits.push(word);
  }
  return hits;
}

function findInvertedSmoothsteps(glsl: string): string[] {
  const code = stripGlslComments(glsl);
  const bad: string[] = [];
  const re = /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    const lo = Number(match[1]);
    const hi = Number(match[2]);
    if (!(lo < hi)) bad.push(match[0]);
  }
  return bad;
}

function findDeadUniforms(glsl: string): string[] {
  const code = stripGlslComments(glsl);
  const declRe = /uniform\s+(?:(?:lowp|mediump|highp)\s+)?[a-zA-Z_]\w*\s+([a-zA-Z_]\w*)(?:\s*\[[^\]]*\])?\s*;/g;
  const dead: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(code)) !== null) {
    const name = match[1];
    const occRe = new RegExp(`\\b${name}\\b`, 'g');
    const occurrences = code.match(occRe) ?? [];
    if (occurrences.length < 2) dead.push(name);
  }
  return dead;
}

function delimitersBalanced(glsl: string): boolean {
  const code = stripGlslComments(glsl);
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
    if (braces < 0 || parens < 0 || brackets < 0) return false;
  }
  return braces === 0 && parens === 0 && brackets === 0;
}

function makeTerrain(world: FlightWorld): RegionTerrain {
  const t = new RegionTerrain();
  t.config = { ...getTerrainPreset(WORLD_TO_BIOME[world]) };
  t.extended = true;
  return t;
}

describe('secretSitesVisual', () => {
  it('builds all 8 worlds covering all 16 Tier-3 secret sites within <= 8 drawables/world and <= 0.90 emissive', () => {
    const seenIds = new Set<string>();
    const mat4 = new THREE.Matrix4();

    for (const world of FLIGHT_WORLDS) {
      const terrain = makeTerrain(world);
      const handle = buildSecretSitesVisual(world, { terrain });
      const expectedSites = getSecretsForWorld(world);

      expect(handle.worldId).toBe(world);
      expect(handle.sites.length).toBe(expectedSites.length);
      expect(handle.sites.length).toBe(2);
      expect(handle.sites.some((s) => s.band === 'inner_mid')).toBe(true);
      expect(handle.sites.some((s) => s.band === 'outer_frontier')).toBe(true);

      for (const s of handle.sites) {
        seenIds.add(s.id);
      }

      const counts = countSceneDrawables(handle.group);
      const totalDrawables = counts.meshes + counts.instancedMeshes;
      expect(totalDrawables, `${world} drawable cap`).toBeGreaterThanOrEqual(4);
      expect(totalDrawables, `${world} drawable cap`).toBeLessThanOrEqual(SECRET_SITES_MAX_DRAWABLES);
      expect(handle.drawableCount).toBe(totalDrawables);
      expect(handle.getDrawableCount()).toBe(totalDrawables);
      expect(handle.shadowCasterCount).toBeLessThanOrEqual(4);

      expect(handle.maxEmissive).toBeLessThanOrEqual(SECRET_SITES_MAX_EMISSIVE);
      expect(handle.emissiveMaterial.uniforms.uMaxEmissive.value).toBeLessThanOrEqual(
        SECRET_SITES_MAX_EMISSIVE
      );
      expect(handle.volumetricMaterial.uniforms.uMaxEmissive.value).toBeLessThanOrEqual(
        SECRET_SITES_MAX_EMISSIVE
      );

      // Finite vertex positions and clamped emissive intensities on every material
      handle.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const pos = mesh.geometry.getAttribute('position');
        expect(pos.count).toBeGreaterThan(0);
        for (let i = 0; i < pos.count; i++) {
          expect(Number.isFinite(pos.getX(i))).toBe(true);
          expect(Number.isFinite(pos.getY(i))).toBe(true);
          expect(Number.isFinite(pos.getZ(i))).toBe(true);
        }
        const std = mesh.material as THREE.MeshStandardMaterial;
        if (typeof std.emissiveIntensity === 'number') {
          expect(std.emissiveIntensity).toBeLessThanOrEqual(SECRET_SITES_MAX_EMISSIVE);
        }
      });

      // Verify animated kinetic tells move cleanly with finite matrices and never frustum-cull dynamically orbiting tells
      expect(handle.tellInstancedMesh).not.toBeNull();
      const inst = handle.tellInstancedMesh!;
      expect(inst.count).toBeGreaterThan(0);
      expect(inst.frustumCulled, `${world} tellInstancedMesh frustumCulled`).toBe(false);

      handle.update(0, new THREE.Vector3(0, 120, 0));
      inst.getMatrixAt(0, mat4);
      const t0 = new THREE.Vector3().setFromMatrixPosition(mat4);

      handle.update(1.5, new THREE.Vector3(0, 120, 0));
      inst.getMatrixAt(0, mat4);
      const t1 = new THREE.Vector3().setFromMatrixPosition(mat4);
      expect(Number.isFinite(t1.x) && Number.isFinite(t1.y) && Number.isFinite(t1.z)).toBe(true);
      expect(t1.distanceTo(t0)).toBeGreaterThan(0.01);

      // NaN time & far playerPos stay safe and finite
      handle.update(Number.NaN, new THREE.Vector3(9000, 100, 9000));
      expect(handle.volumetricMaterial.uniforms.uTime.value).toBe(0);
      const farFade = handle.volumetricMaterial.uniforms.uDistFade.value as THREE.Vector2;
      expect(farFade.x).toBeGreaterThanOrEqual(0.25);
      expect(farFade.x).toBeLessThanOrEqual(1.0);
      expect(farFade.y).toBeGreaterThanOrEqual(0.25);
      expect(farFade.y).toBeLessThanOrEqual(1.0);

      // Per-site uDistFade updates site 0 and site 1 independently
      const p0 = handle.sites[0].pos;
      handle.update(1.0, new THREE.Vector3(p0.x, p0.y, p0.z));
      const nearSite0Fade = handle.volumetricMaterial.uniforms.uDistFade.value as THREE.Vector2;
      expect(nearSite0Fade.x).toBeCloseTo(1.0, 5);
      const d01 = Math.hypot(
        handle.sites[1].pos.x - p0.x,
        handle.sites[1].pos.y - p0.y,
        handle.sites[1].pos.z - p0.z
      );
      if (d01 > 2800) {
        expect(nearSite0Fade.y).toBeLessThan(1.0);
      }

      if (handle.sites.some((s) => s.tellKind === 'sun_glint')) {
        expect(handle.sunGlintMaterial).not.toBeNull();
        expect(handle.sunGlintMaterial!.blending).toBe(THREE.AdditiveBlending);
        expect(handle.sunGlintMaterial!.depthWrite).toBe(false);
        expect(handle.sunGlintMaterial!.uniforms.uMaxEmissive.value).toBeLessThanOrEqual(
          SECRET_SITES_MAX_EMISSIVE
        );
        expect(handle.sunGlintMaterial!.uniforms.uDistFade).toBe(
          handle.volumetricMaterial.uniforms.uDistFade
        );
      }

      // Discovered mask gently calms emissive glow per site via uSiteFade (x = site 0, y = site 1)
      handle.setDiscoveredMask(new Set([expectedSites[0].id]));
      const partialSiteFade = handle.emissiveMaterial.uniforms.uSiteFade.value as THREE.Vector2;
      expect(partialSiteFade.x).toBeCloseTo(0.45, 5);
      expect(partialSiteFade.y).toBeCloseTo(1.0, 5);
      handle.setDiscoveredMask(new Set(expectedSites.map((s) => s.id)));
      const allSiteFade = handle.emissiveMaterial.uniforms.uSiteFade.value as THREE.Vector2;
      expect(allSiteFade.x).toBeCloseTo(0.45, 5);
      expect(allSiteFade.y).toBeCloseTo(0.45, 5);

      handle.dispose();
    }

    expect(seenIds.size).toBe(SECRET_SITES.length);
    expect(seenIds.size).toBe(16);
  });

  it('grounds every foundation skirt mesh strictly below surrounding sampled terrain and keeps submerged monuments underwater', () => {
    const submergedCaps: Record<string, { waterLevel: number; maxTopY: number }> = {
      pelagia_sunken_astrolabe: { waterLevel: 42, maxTopY: 40.5 },
      gaia_pelagic_vault: { waterLevel: 26, maxTopY: 24.5 },
    };

    for (const world of FLIGHT_WORLDS) {
      const terrain = makeTerrain(world);
      const handle = buildSecretSitesVisual(world, { terrain });
      handle.group.updateMatrixWorld(true);

      // Collect all vertices in the static stone/foundation meshes
      const staticGroup = handle.group.children.find((c) => c.name.endsWith('_static'));
      expect(staticGroup).toBeDefined();

      const worldVerts: THREE.Vector3[] = [];
      const tmp = new THREE.Vector3();
      staticGroup!.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) {
          tmp.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
          worldVerts.push(tmp.clone());
        }
      });

      for (const site of handle.sites) {
        let sampledMin = Infinity;
        const centerH = terrain.heightAt(site.pos.x, site.pos.z);
        if (Number.isFinite(centerH)) sampledMin = Math.min(sampledMin, centerH);
        for (const r of [10, 22, 36]) {
          for (let i = 0; i < 16; i++) {
            const a = (i / 16) * Math.PI * 2;
            const h = terrain.heightAt(site.pos.x + Math.cos(a) * r, site.pos.z + Math.sin(a) * r);
            if (Number.isFinite(h)) sampledMin = Math.min(sampledMin, h);
          }
        }

        expect(site.skirtBottomY, `${site.id} skirt metadata`).toBeLessThan(sampledMin);

        // Actual vertex-level check within 60 m XZ of the site
        let actualMinY = Infinity;
        let actualMaxY = -Infinity;
        for (const v of worldVerts) {
          if (Math.hypot(v.x - site.pos.x, v.z - site.pos.z) <= 60) {
            if (v.y < actualMinY) actualMinY = v.y;
            if (v.y > actualMaxY) actualMaxY = v.y;
          }
        }
        expect(actualMinY, `${site.id} actual geometry skirt bottom`).toBeLessThan(sampledMin);

        const sub = submergedCaps[site.id];
        if (sub) {
          expect(site.topY, `${site.id} submerged topY`).toBeLessThanOrEqual(sub.maxTopY);
          expect(actualMaxY, `${site.id} submerged vertex maxY`).toBeLessThanOrEqual(sub.maxTopY);
          expect(actualMaxY, `${site.id} below wave surface`).toBeLessThanOrEqual(
            sub.waterLevel - 1.5
          );
          expect(site.skirtBottomY, `${site.id} seabed embed >= 10m`).toBeLessThanOrEqual(
            site.groundMinY - 10
          );
          expect(actualMaxY, `${site.id} submerged monument rises above pos.y`).toBeGreaterThan(
            site.pos.y + 5.0
          );
        } else {
          expect(actualMaxY, `${site.id} hero silhouette rises above pos.y`).toBeGreaterThan(
            site.pos.y + 12
          );
        }
      }

      handle.dispose();
    }
  });

  it('clamps caller maxEmissive overrides to <= 0.90 and toggles planar reflection layer cleanly', () => {
    const clamped = buildSecretSitesVisual('vulcan_caldera', {
      terrain: makeTerrain('vulcan_caldera'),
      maxEmissive: 4.5,
      enableReflections: true,
    });
    expect(clamped.maxEmissive).toBe(SECRET_SITES_MAX_EMISSIVE);
    expect(clamped.emissiveMaterial.uniforms.uMaxEmissive.value).toBeLessThanOrEqual(
      SECRET_SITES_MAX_EMISSIVE
    );
    expect(clamped.volumetricMaterial.uniforms.uMaxEmissive.value).toBeLessThanOrEqual(
      SECRET_SITES_MAX_EMISSIVE
    );

    const staticGroup = clamped.group.children.find((c) => c.name.endsWith('_static'))!;
    let reflectedMeshCount = 0;
    staticGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj.layers.test(new THREE.Layers())) {
        if ((obj.layers.mask & (1 << REFLECTION_LAYER)) !== 0) reflectedMeshCount++;
      }
    });
    expect(reflectedMeshCount).toBeGreaterThan(0);
    clamped.dispose();

    const noReflect = buildSecretSitesVisual('vulcan_caldera', {
      terrain: makeTerrain('vulcan_caldera'),
      enableReflections: false,
    });
    const noRefGroup = noReflect.group.children.find((c) => c.name.endsWith('_static'))!;
    noRefGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        expect((obj.layers.mask & (1 << REFLECTION_LAYER)) === 0).toBe(true);
      }
    });
    noReflect.dispose();
  });

  it('keeps all exported GLSL shaders free of reserved words, dead uniforms, inverted smoothsteps, and unguarded pow()', () => {
    const shaders: Array<[string, string]> = [
      ['SECRET_TELL_EMISSIVE_VERT', SECRET_TELL_EMISSIVE_VERT],
      ['SECRET_TELL_EMISSIVE_FRAG', SECRET_TELL_EMISSIVE_FRAG],
      ['SECRET_TELL_VOLUMETRIC_VERT', SECRET_TELL_VOLUMETRIC_VERT],
      ['SECRET_TELL_VOLUMETRIC_FRAG', SECRET_TELL_VOLUMETRIC_FRAG],
    ];

    for (const [label, src] of shaders) {
      expect(findReservedWordHits(src), `${label} reserved words`).toEqual([]);
      expect(findInvertedSmoothsteps(src), `${label} inverted smoothstep`).toEqual([]);
      expect(findDeadUniforms(src), `${label} dead uniforms`).toEqual([]);
      expect(delimitersBalanced(src), `${label} delimiters`).toBe(true);

      const powCalls = src.match(/pow\s*\([^)]+\)/g) ?? [];
      for (const call of powCalls) {
        expect(call, `${label} pow guard`).toContain('max(');
      }
    }
  });

  it('disposes cleanly and idempotently, removes itself from parent, and avoids 2:NAV / KeyR wiring', () => {
    const scene = new THREE.Scene();
    const disposables: Array<{ dispose(): void }> = [];
    const handle = buildSecretSitesVisual('twin_mirrors', {
      terrain: makeTerrain('twin_mirrors'),
      disposables,
    });
    scene.add(handle.group);
    expect(handle.group.parent).toBe(scene);
    expect(handle.group.userData.noNav).toBe(true);
    expect(handle.group.userData.tier).toBe(3);
    expect(disposables.length).toBe(1);

    const geoSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const matSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    const seenGeos = new Set<THREE.BufferGeometry>();
    const seenMats = new Set<THREE.Material>();

    handle.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!seenGeos.has(mesh.geometry)) {
        seenGeos.add(mesh.geometry);
        geoSpies.push(vi.spyOn(mesh.geometry, 'dispose'));
      }
      const mat = mesh.material as THREE.Material;
      if (mat && !seenMats.has(mat)) {
        seenMats.add(mat);
        matSpies.push(vi.spyOn(mat, 'dispose'));
      }
    });

    expect(handle.isDisposed()).toBe(false);
    handle.dispose();
    expect(handle.isDisposed()).toBe(true);
    expect(handle.group.parent).toBeNull();

    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Second dispose + shared disposables callback + post-dispose updates are safe no-ops
    expect(() => handle.dispose()).not.toThrow();
    expect(() => disposables[0].dispose()).not.toThrow();
    expect(() => handle.update(10, new THREE.Vector3())).not.toThrow();
    expect(() => handle.setDiscoveredMask(new Set())).not.toThrow();

    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Source never imports nav/KeyR registration modules
    const src = readFileSync(resolve(__dirname, '../src/render/secretSitesVisual.ts'), 'utf8');
    expect(src).not.toMatch(/crtDisplay|filterVisibleForNav|inputRouter|hud\.ts/);
  });

  it('passes valid unit normals for Fresnel-shaded emissive tells, seats astrolabe coral ring on terrace, and clears chime ledge >= 2.25m', () => {
    expect(SECRET_TELL_EMISSIVE_VERT).toContain('varying vec3 vWorldNormal');
    expect(SECRET_TELL_EMISSIVE_FRAG).toContain('varying vec3 vWorldNormal');
    expect(SECRET_TELL_EMISSIVE_FRAG).toContain('fresnel');

    for (const world of FLIGHT_WORLDS) {
      const handle = buildSecretSitesVisual(world, { terrain: makeTerrain(world) });
      const emMesh = handle.group.children.find((c) => c.name.endsWith('_emissive_tells')) as THREE.Mesh | undefined;
      if (emMesh) {
        const norm = emMesh.geometry.getAttribute('normal');
        expect(norm, `${world} emissive normal attribute`).toBeDefined();
        expect(norm.itemSize).toBe(3);
        expect(norm.count).toBe(emMesh.geometry.getAttribute('position').count);
        for (let i = 0; i < norm.count; i++) {
          const len = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
          expect(Number.isFinite(len)).toBe(true);
          expect(len).toBeGreaterThan(0.5);
        }
      }
      handle.dispose();
    }

    // pelagia_sunken_astrolabe coral_beacon ring sits cleanly around terrace pedestal (not slicing bronze armillary)
    const pelagia = buildSecretSitesVisual('twin_mirrors', { terrain: makeTerrain('twin_mirrors') });
    const astro = pelagia.sites.find((s) => s.id === 'pelagia_sunken_astrolabe')!;
    const pEm = pelagia.group.children.find((c) => c.name.endsWith('_emissive_tells')) as THREE.Mesh;
    const pPos = pEm.geometry.getAttribute('position');
    let ringVerts = 0;
    let minRingR = Infinity;
    let maxRingY = -Infinity;
    for (let i = 0; i < pPos.count; i++) {
      const dx = pPos.getX(i) - astro.pos.x;
      const dz = pPos.getZ(i) - astro.pos.z;
      const r = Math.hypot(dx, dz);
      const y = pPos.getY(i);
      if (r < 40) {
        ringVerts++;
        if (r < minRingR) minRingR = r;
        if (y > maxRingY) maxRingY = y;
      }
    }
    expect(ringVerts).toBeGreaterThan(0);
    expect(minRingR).toBeGreaterThan(10.0);
    expect(maxRingY).toBeLessThanOrEqual(27.0);
    pelagia.dispose();

    // aurelia_glacier_chime preserves >= 2.25m clearance from sec_cal_chime_ledge (x = -737),
    // grounds its continuous basalt plinth from >= site.pos.y down past site.pos.y - 0.85 across the dais footprint,
    // and embeds all 4 corner quartz shards <= site.pos.y - 1.30 into the 140.20m crown pad.
    const aurelia = buildSecretSitesVisual('calibration', { terrain: makeTerrain('calibration') });
    const chime = aurelia.sites.find((s) => s.id === 'aurelia_glacier_chime')!;
    const aStatic = aurelia.group.children.find((c) => c.name.endsWith('_static'))!;
    aurelia.group.updateMatrixWorld(true);
    let maxSolidX = -Infinity;
    let plinthSpanMinX = Infinity;
    let plinthSpanMaxX = -Infinity;
    let plinthSpanMinZ = Infinity;
    let plinthSpanMaxZ = -Infinity;
    let plinthSpanMinY = Infinity;
    let plinthSpanMaxY = -Infinity;
    let midStepMinX = Infinity;
    let midStepMaxX = -Infinity;
    let midStepMinZ = Infinity;
    let midStepMaxZ = -Infinity;
    let footingMinYs = [Infinity, Infinity];
    let footingMaxCantilever = 0;
    let bridgingTriCount = 0;
    const shardCenters: Array<[number, number]> = [
      [chime.pos.x - 1.8 - 1.3, chime.pos.z - 8.8],
      [chime.pos.x - 1.8 - 2.1, chime.pos.z + 8.6],
      [chime.pos.x - 1.8 - 1.1, chime.pos.z + 9.2],
      [chime.pos.x - 1.8 - 2.2, chime.pos.z - 9.0],
    ];
    const shardMinYs = [Infinity, Infinity, Infinity, Infinity];
    const tmp = new THREE.Vector3();
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    let stoneMeshFound = false;
    let crystalMeshFound = false;
    aStatic.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const isStone = typeof mat.roughness === 'number' && mat.roughness > 0.7;
      const isCrystal =
        typeof mat.roughness === 'number' && mat.roughness < 0.25 && mat.metalness < 0.3;
      if (isStone) stoneMeshFound = true;
      if (isCrystal) crystalMeshFound = true;
      const pos = mesh.geometry.getAttribute('position');
      const idx = mesh.geometry.getIndex();
      for (let i = 0; i < pos.count; i++) {
        tmp.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
        if (Math.hypot(tmp.x - chime.pos.x, tmp.z - chime.pos.z) <= 30 && tmp.y >= chime.pos.y - 0.80) {
          if (tmp.x > maxSolidX) maxSolidX = tmp.x;
        }
        // Track deepest vertex near each corner quartz shard footprint
        if (isCrystal) {
          for (let s = 0; s < shardCenters.length; s++) {
            const [sx, sz] = shardCenters[s];
            if (Math.hypot(tmp.x - sx, tmp.z - sz) <= 1.8 && tmp.y < shardMinYs[s]) {
              shardMinYs[s] = tmp.y;
            }
          }
        }
      }
      // Verify continuous stone plinth triangles spanning straight across the old [y-0.80, y] air gap
      // and capture the middle step dais footprint for zero-cantilever pylon footing verification
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      if (isStone) {
        for (let t = 0; t < triCount; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3;
          const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          vA.set(pos.getX(i0), pos.getY(i0), pos.getZ(i0)).applyMatrix4(mesh.matrixWorld);
          vB.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(mesh.matrixWorld);
          vC.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(mesh.matrixWorld);
          const cxTri = (vA.x + vB.x + vC.x) / 3;
          const czTri = (vA.z + vB.z + vC.z) / 3;
          if (Math.hypot(cxTri - chime.pos.x, czTri - chime.pos.z) > 20) continue;
          const triMinY = Math.min(vA.y, vB.y, vC.y);
          const triMaxY = Math.max(vA.y, vB.y, vC.y);
          if (triMinY <= chime.pos.y - 0.85 && triMaxY >= chime.pos.y) {
            bridgingTriCount++;
            plinthSpanMinX = Math.min(plinthSpanMinX, vA.x, vB.x, vC.x);
            plinthSpanMaxX = Math.max(plinthSpanMaxX, vA.x, vB.x, vC.x);
            plinthSpanMinZ = Math.min(plinthSpanMinZ, vA.z, vB.z, vC.z);
            plinthSpanMaxZ = Math.max(plinthSpanMaxZ, vA.z, vB.z, vC.z);
            plinthSpanMinY = Math.min(plinthSpanMinY, triMinY);
            plinthSpanMaxY = Math.max(plinthSpanMaxY, triMaxY);
          }
          if (triMinY >= chime.pos.y + 1.90 && triMaxY <= chime.pos.y + 2.95) {
            const maxAbsDz = Math.max(Math.abs(vA.z - chime.pos.z), Math.abs(vB.z - chime.pos.z), Math.abs(vC.z - chime.pos.z));
            if (maxAbsDz >= 9.20 && maxAbsDz <= 9.45) {
              midStepMinX = Math.min(midStepMinX, vA.x, vB.x, vC.x);
              midStepMaxX = Math.max(midStepMaxX, vA.x, vB.x, vC.x);
              midStepMinZ = Math.min(midStepMinZ, vA.z, vB.z, vC.z);
              midStepMaxZ = Math.max(midStepMaxZ, vA.z, vB.z, vC.z);
            }
          }
        }
      }
    });
    // Check both pylon footings sit squarely inside middle step dais with bottom <= y + 1.72m (zero cantilever)
    aStatic.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (!(typeof mat.roughness === 'number' && mat.roughness > 0.7)) return;
      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        tmp.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
        const dz = tmp.z - chime.pos.z;
        if (Math.abs(dz) >= 4.5 && tmp.y >= chime.pos.y + 1.55 && tmp.y <= chime.pos.y + 7.25) {
          // Footing vertices are strictly narrower in Z than the dais/step core (|dz| <= 9.30)
          if (Math.abs(dz) <= 9.28) {
            const sideIdx = dz < 0 ? 0 : 1;
            if (tmp.y < footingMinYs[sideIdx]) footingMinYs[sideIdx] = tmp.y;
          }
          if (tmp.y >= chime.pos.y + 2.95) {
            const overZ = Math.max(midStepMinZ - tmp.z, tmp.z - midStepMaxZ, 0);
            const overX = Math.max(midStepMinX - tmp.x, tmp.x - midStepMaxX, 0);
            footingMaxCantilever = Math.max(footingMaxCantilever, overZ, overX);
          }
        }
      }
    });
    expect(stoneMeshFound).toBe(true);
    expect(crystalMeshFound).toBe(true);
    expect(maxSolidX, 'all solid plinth + abovePlinth vertices <= -739.42').toBeLessThanOrEqual(-739.42);
    expect(-737 - maxSolidX, 'clears sec_cal_chime_ledge >= 2.25m').toBeGreaterThanOrEqual(2.25);
    expect(bridgingTriCount, 'continuous plinth triangles crossing crown-pad gap').toBeGreaterThan(0);
    expect(plinthSpanMaxY, 'plinth top overlaps dais >= site.pos.y').toBeGreaterThanOrEqual(chime.pos.y);
    expect(plinthSpanMinY, 'plinth reaches skirtBottomY').toBeLessThanOrEqual(chime.skirtBottomY + 0.25);
    expect(plinthSpanMaxX - plinthSpanMinX, 'plinth covers dais widthX').toBeGreaterThanOrEqual(4.74);
    expect(plinthSpanMaxZ - plinthSpanMinZ, 'plinth covers extended dais lengthZ').toBeGreaterThanOrEqual(20.30);
    expect(-737 - plinthSpanMaxX, 'plinth clears sec_cal_chime_ledge >= 2.25m').toBeGreaterThanOrEqual(2.25);
    expect(midStepMaxZ - midStepMinZ, 'middle step covers extended 18.6m Z span').toBeGreaterThanOrEqual(18.55);
    expect(footingMinYs[0], 'north pylon footing seated <= y + 1.72').toBeLessThanOrEqual(chime.pos.y + 1.72);
    expect(footingMinYs[1], 'south pylon footing seated <= y + 1.72').toBeLessThanOrEqual(chime.pos.y + 1.72);
    expect(footingMaxCantilever, 'pylon footing zero cantilever outside dais').toBeLessThanOrEqual(0.0);
    for (let s = 0; s < shardMinYs.length; s++) {
      expect(shardMinYs[s], `chime corner shard ${s} embedded <= pos.y - 1.30`).toBeLessThanOrEqual(chime.pos.y - 1.30);
    }

    // aurelia_wind_bell_saddle aurora_pillar uses deep teal-indigo tint readable against bright daytime sky
    const aVol = aurelia.group.children.find((c) => c.name.endsWith('_volumetric_tells')) as THREE.Mesh;
    expect(aVol).toBeDefined();
    const vCol = aVol.geometry.getAttribute('color');
    const vMeta = aVol.geometry.getAttribute('aTellMeta');
    let auroraVerts = 0;
    const expectedAurora = new THREE.Color(0x12789e);
    for (let i = 0; i < vCol.count; i++) {
      if (vMeta.getX(i) < 0.5) {
        auroraVerts++;
        expect(vCol.getX(i)).toBeCloseTo(expectedAurora.r, 2);
        expect(vCol.getY(i)).toBeCloseTo(expectedAurora.g, 2);
        expect(vCol.getZ(i)).toBeCloseTo(expectedAurora.b, 2);
      }
    }
    expect(auroraVerts).toBeGreaterThan(0);
    aurelia.dispose();
  });
});
