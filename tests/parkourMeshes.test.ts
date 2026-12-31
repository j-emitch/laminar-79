import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  resolveCoursePiece,
  type ParkourPieceDef,
  type ParkourPieceKind,
  type ResolvedParkourPiece,
} from '../src/sim/surface/parkourTypes';
import type { TerrainBiomeId } from '../src/sim/terrain';
import {
  PARKOUR_BLOOM_THRESHOLD,
  PARKOUR_CUE_FRAGMENT_PARS,
  PARKOUR_CUE_VERTEX_BODY,
  PARKOUR_CUE_VERTEX_PARS,
  PARKOUR_MAX_DRAWABLES,
  PARKOUR_MAX_EMISSIVE_INTENSITY,
  PARKOUR_NEAR_SHADOW_AND_AO_PARS,
  PARKOUR_PIECE_KINDS,
  PARKOUR_PROGRAM_CACHE_KEY,
  PARKOUR_PURE_FLOW_DIM_FACTOR,
  PARKOUR_THERMAL_PLUME_FRAG,
  PARKOUR_THERMAL_PLUME_VERT,
  VINE_ROPE_TAIL_EXT_M,
  buildParkourMeshes,
  resolveDiegeticCue,
  type ActiveVinePendulum,
} from '../src/render/surface/parkourMeshes';
import {
  BEACON_HALO_FRAG,
  BEACON_HALO_VERT,
  GRAPPLE_CUE_FRAG,
  GRAPPLE_CUE_VERT,
  INTERACTABLE_EMISSIVE_FRAG,
  INTERACTABLE_EMISSIVE_VERT,
  THIN_ICE_FRAG,
  THIN_ICE_VERT,
  WORLD_INTERACTIONS_KINETIC_CACHE_KEY,
  WORLD_INTERACTIONS_MAX_DRAWABLES,
  WORLD_INTERACTIONS_SOLID_CACHE_KEY,
  buildWorldInteractionsVisual,
} from '../src/render/worldInteractionsVisual';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { getTerrainPreset } from '../src/sim/terrain';
import { buildWorldInteractables } from '../src/sim/worldInteractions';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';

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

const GLSL_RESERVED_WORDS = [
  'active',
  'input',
  'output',
  'filter',
  'sample',
  'half',
  'fixed',
] as const;

const ALL_BIOMES: readonly TerrainBiomeId[] = [
  'aurelia_mesa',
  'calypso_canyon',
  'saturnia_spires',
  'hyperion_trench',
  'orrery_lab',
  'obsidian_caldera',
  'aurora_fjord',
  'orion_ridge',
];

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function makeAllKindsPieces(options?: {
  slope?: (x: number, z: number) => number;
  water?: (x: number, z: number) => number;
  copies?: number;
}): ResolvedParkourPiece[] {
  const heightAt = options?.slope ?? ((x: number, z: number) => 4 + 0.18 * x - 0.12 * z);
  const waterAt = options?.water ?? (() => -999);
  const copies = options?.copies ?? 1;
  const pieces: ResolvedParkourPiece[] = [];

  for (let c = 0; c < copies; c++) {
    PARKOUR_PIECE_KINDS.forEach((kind, idx) => {
      const def: ParkourPieceDef = {
        id: `${kind}_${c}`,
        kind,
        biomeTag: ALL_BIOMES[(idx + c) % ALL_BIOMES.length],
        x: idx * 14 + c * 4,
        z: c * 18 - 20,
        yaw: ((idx * 0.43 + c * 0.25) % (Math.PI * 2)) - Math.PI,
        width: kind === 'vault_rail' ? 3.2 : kind === 'chimney_pair' ? 2.8 : kind === 'hex_pillar' ? 3.0 : 4.0,
        depth: kind === 'vault_rail' ? 0.24 : kind === 'wall' || kind === 'ice_wall' ? 0.8 : 3.2,
        chimneyGap: kind === 'chimney_pair' ? 1.35 : undefined,
        wallThickness: kind === 'chimney_pair' ? 0.65 : undefined,
      };
      pieces.push(resolveCoursePiece(def, heightAt, waterAt));
    });
  }
  return pieces;
}

/**
 * Compute world-space Y min/max over every vertex of instance `index` inside an InstancedMesh.
 */
function getInstanceWorldYBounds(mesh: THREE.InstancedMesh, index: number): { minY: number; maxY: number } {
  const mat = new THREE.Matrix4();
  mesh.getMatrixAt(index, mat);
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mat);
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  return { minY, maxY };
}

describe('parkourMeshes', () => {
  it('handles empty piece lists safely with 0 drawables and idempotent dispose', () => {
    const handle = buildParkourMeshes([]);
    expect(handle.drawableCount).toBe(0);
    expect(handle.getDrawableCount()).toBe(0);
    expect(handle.instanceCount).toBe(0);
    expect(handle.group.children).toHaveLength(0);
    expect(handle.skirtMesh).toBeNull();
    handle.setPureFlow(true);
    handle.update(0.016);
    handle.dispose();
    handle.dispose();
    expect(handle.isDisposed()).toBe(true);
  });

  it('keeps strict <= 18 drawables using 1 InstancedMesh per archetype across all 11 kinds', () => {
    const pieces = makeAllKindsPieces({ copies: 3 }); // 33 pieces across all 11 kinds
    const handle = buildParkourMeshes(pieces);

    expect(PARKOUR_PIECE_KINDS).toHaveLength(11);
    expect(handle.drawableCount).toBeLessThanOrEqual(PARKOUR_MAX_DRAWABLES);
    expect(handle.drawableCount).toBe(16); // 11 archetypes + skirt + vine_arches + vine_posts + vine_ropes + thermal_plumes
    expect(handle.group.children).toHaveLength(16);
    expect(handle.skirtMesh).not.toBeNull();
    expect(handle.vineArchMesh).not.toBeNull();
    expect(handle.vinePostMesh).not.toBeNull();
    expect(handle.vineRopeMesh).not.toBeNull();
    expect(handle.thermalPlumeMesh).not.toBeNull();

    for (const kind of PARKOUR_PIECE_KINDS) {
      const mesh = handle.getMeshForKind(kind);
      expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
      const expectedCount = kind === 'chimney_pair' ? 6 : 3;
      expect(mesh?.count).toBe(expectedCount);
      expect(mesh?.instanceColor).not.toBeNull();
      expect(mesh?.geometry.getAttribute('aCueMask')?.itemSize).toBe(1);
      expect(mesh?.geometry.getAttribute('aCueState')?.itemSize).toBe(4);
      expect(mesh?.geometry.getAttribute('aGroundOffsetM')?.itemSize).toBe(1);
    }

    // Elevated metallic skirts: ledge (3) + vault_rail (3) => 6 * 2 = 12 stanchions; vine_anchor (3) => 6 warm cedar posts.
    expect(handle.skirtMesh?.count).toBe(12);
    expect(handle.vinePostMesh?.count).toBe(6);
    expect(handle.vineArchMesh?.count).toBe(3);
    expect(handle.vineRopeMesh?.count).toBe(3);
    expect(handle.thermalPlumeMesh?.count).toBe(3);
    expect(handle.instanceCount).toBe(36 + 12 + 3 + 6 + 3 + 3);

    handle.dispose();
  });

  it('renders hanging vine ropes of exact ropeLength, widens narrow vine arch stanchions clear of swing lane, and adds thermal plumes', () => {
    const narrowVine = resolveCoursePiece(
      {
        id: 'vs_vine_test',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: -38,
        z: -89.2,
        yaw: 0,
        width: 1.2,
        depth: 1.2,
        height: 0.45,
        elevationOffset: 10.9,
        ropeLength: 7.2,
      },
      () => 10,
    );
    const vent = resolveCoursePiece(
      {
        id: 'vc_vent_test',
        kind: 'thermal_vent',
        biomeTag: 'obsidian_caldera',
        x: -24,
        z: 320,
        yaw: Math.PI,
        width: 5.8,
        depth: 5.8,
        height: 0.4,
        deckClearance: 0.15,
        updraftVy: 9.0,
      },
      () => 5,
    );
    const handle = buildParkourMeshes([narrowVine, vent]);
    expect(handle.drawableCount).toBe(6); // vine_anchor + thermal_vent + vine_arches + vine_posts + vine_ropes + thermal_plumes
    expect(handle.skirtMesh).toBeNull();
    expect(handle.vinePostMesh?.count).toBe(2);
    expect(handle.vineRopeMesh?.count).toBe(1);
    expect(handle.vineArchMesh?.count).toBe(1);
    expect(handle.thermalPlumeMesh?.count).toBe(1);

    // Rope hangs down by exact ropeLength + VINE_ROPE_TAIL_EXT_M real braided tail from anchor underside
    const ropeBounds = getInstanceWorldYBounds(handle.vineRopeMesh!, 0);
    const beamBottomY = narrowVine.obb.cy - narrowVine.obb.hy;
    expect(ropeBounds.maxY).toBeGreaterThanOrEqual(beamBottomY);
    expect(ropeBounds.maxY).toBeLessThanOrEqual(narrowVine.deckY);
    expect(Math.abs(ropeBounds.maxY - ropeBounds.minY - (narrowVine.ropeLength + VINE_ROPE_TAIL_EXT_M))).toBeLessThanOrEqual(0.02);

    // Widened warm cedar gantry posts clear the swing lane (>= 3.5m inner clear gap)
    const m0 = new THREE.Matrix4();
    const m1 = new THREE.Matrix4();
    handle.vinePostMesh!.getMatrixAt(0, m0);
    handle.vinePostMesh!.getMatrixAt(1, m1);
    const sep = Math.abs(new THREE.Vector3().setFromMatrixPosition(m1).x - new THREE.Vector3().setFromMatrixPosition(m0).x);
    expect(sep).toBeGreaterThanOrEqual(3.8);

    // Thermal plume rises well above the vent deck
    const plumeBounds = getInstanceWorldYBounds(handle.thermalPlumeMesh!, 0);
    expect(plumeBounds.minY).toBeLessThanOrEqual(vent.deckY);
    expect(plumeBounds.maxY - vent.deckY).toBeGreaterThanOrEqual(4.5);

    handle.dispose();
  });

  it('enforces exact <= 2 cm mesh-to-collider deck parity and zero floating skirts on steep slopes & water', () => {
    const slope = (x: number, z: number) => 2.5 + 0.45 * x - 0.32 * z + Math.sin(x * 0.1) * 1.4;
    const water = (x: number) => (x > 60 && x < 110 ? 12.0 : -999);
    const pieces = makeAllKindsPieces({ slope, water, copies: 1 });
    const handle = buildParkourMeshes(pieces);

    const elevatedKinds = new Set<ParkourPieceKind>(['ledge', 'vault_rail', 'vine_anchor']);
    let skirtCursor = 0;
    let vinePostCursor = 0;
    const skirtMesh = handle.skirtMesh!;
    const vinePostMesh = handle.vinePostMesh!;
    expect(skirtMesh).not.toBeNull();
    expect(vinePostMesh).not.toBeNull();

    for (const piece of pieces) {
      const mesh = handle.getMeshForKind(piece.kind)!;
      if (piece.kind === 'chimney_pair') {
        expect(piece.extraObbs).toHaveLength(2);
        const leftBounds = getInstanceWorldYBounds(mesh, 0);
        const rightBounds = getInstanceWorldYBounds(mesh, 1);

        // Top deck parity <= 2 cm
        expect(Math.abs(leftBounds.maxY - piece.deckY)).toBeLessThanOrEqual(0.02);
        expect(Math.abs(rightBounds.maxY - piece.deckY)).toBeLessThanOrEqual(0.02);
        // Zero floating down to foundationBottomY
        expect(Math.abs(leftBounds.minY - piece.foundationBottomY)).toBeLessThanOrEqual(0.02);
        expect(Math.abs(rightBounds.minY - piece.foundationBottomY)).toBeLessThanOrEqual(0.02);

        // Verify opposing walls leave exact chimneyGap open corridor
        const m0 = new THREE.Matrix4();
        const m1 = new THREE.Matrix4();
        mesh.getMatrixAt(0, m0);
        mesh.getMatrixAt(1, m1);
        const p0 = new THREE.Vector3().setFromMatrixPosition(m0);
        const p1 = new THREE.Vector3().setFromMatrixPosition(m1);
        const rx = new THREE.Vector3(Math.cos(piece.yaw), 0, -Math.sin(piece.yaw));
        const centerSep = Math.abs(p1.clone().sub(p0).dot(rx));
        const innerGap = centerSep - (piece.extraObbs[0].hx + piece.extraObbs[1].hx);
        expect(Math.abs(innerGap - piece.chimneyGap)).toBeLessThanOrEqual(0.02);

        // Contact AO offset matches supportSurfaceY - foundationBottomY (not underground bottom)
        const gOff = mesh.geometry.getAttribute('aGroundOffsetM') as THREE.InstancedBufferAttribute;
        expect(gOff.getX(0)).toBeCloseTo(piece.supportSurfaceY - (piece.extraObbs[0].cy - piece.extraObbs[0].hy), 4);
      } else {
        const bounds = getInstanceWorldYBounds(mesh, 0);
        // Deck top parity <= 2 cm
        expect(Math.abs(bounds.maxY - piece.deckY), `${piece.kind} deckY`).toBeLessThanOrEqual(0.02);
        expect(Math.abs(bounds.maxY - (piece.obb.cy + piece.obb.hy)), `${piece.kind} obb top`).toBeLessThanOrEqual(0.02);

        const gOff = mesh.geometry.getAttribute('aGroundOffsetM') as THREE.InstancedBufferAttribute;
        if (elevatedKinds.has(piece.kind)) {
          // Slab underside matches collider obb bottom precisely
          const slabBottom = piece.obb.cy - piece.obb.hy;
          expect(Math.abs(bounds.minY - slabBottom), `${piece.kind} slab bottom`).toBeLessThanOrEqual(0.02);
          expect(gOff.getX(0)).toBeLessThan(0);

          // Twin foundation stanchions span foundationBottomY up into slab underside (no floating, no gap)
          const isVine = piece.kind === 'vine_anchor';
          const stanchionMesh = isVine ? vinePostMesh : skirtMesh;
          const stanchionCount = isVine || piece.obb.hx >= 0.42 ? 2 : 1;
          for (let s = 0; s < stanchionCount; s++) {
            const idx = isVine ? vinePostCursor++ : skirtCursor++;
            const sBounds = getInstanceWorldYBounds(stanchionMesh, idx);
            expect(Math.abs(sBounds.minY - piece.foundationBottomY), `${piece.kind} stanchion bottom`).toBeLessThanOrEqual(0.02);
            expect(sBounds.maxY).toBeGreaterThanOrEqual(slabBottom - 0.001);
            expect(sBounds.maxY).toBeLessThanOrEqual(piece.deckY);
          }
        } else {
          // Full-height piece anchors straight down to foundationBottomY
          expect(Math.abs(bounds.minY - piece.foundationBottomY), `${piece.kind} foundation`).toBeLessThanOrEqual(0.02);
          expect(gOff.getX(0)).toBeCloseTo(piece.supportSurfaceY - (piece.obb.cy - piece.obb.hy), 4);
        }
      }
    }

    expect(skirtCursor).toBe(skirtMesh.count);
    expect(vinePostCursor).toBe(vinePostMesh.count);
    handle.dispose();
  });

  it('caps emissiveIntensity <= 0.45 (< 0.94 bloom) and toggles Pure Flow via single uPureFlowDim (no double dim)', () => {
    const pieces = makeAllKindsPieces();
    const handle = buildParkourMeshes(pieces);

    expect(PARKOUR_MAX_EMISSIVE_INTENSITY).toBeLessThanOrEqual(0.45);
    expect(PARKOUR_MAX_EMISSIVE_INTENSITY).toBeLessThan(PARKOUR_BLOOM_THRESHOLD);
    expect(handle.pureFlowEnabled).toBe(false);
    expect(handle.uniforms.uPureFlowDim.value).toBe(1.0);

    const baseline = new Map<string, number>();
    for (const child of handle.group.children) {
      const mesh = child as THREE.InstancedMesh;
      if (!(mesh.material instanceof THREE.MeshStandardMaterial)) continue;
      expect(mesh.material.emissiveIntensity).toBeLessThanOrEqual(0.45);
      expect(mesh.material.emissiveIntensity).toBeLessThan(PARKOUR_BLOOM_THRESHOLD);
      baseline.set(mesh.name, mesh.material.emissiveIntensity);
    }
    expect((handle.skirtMesh!.material as THREE.MeshStandardMaterial).emissiveIntensity).toBe(0);

    // Activate Pure Flow (V) -> dims once via uPureFlowDim=0.16 without double-multiplying mat.emissiveIntensity
    handle.setPureFlow(true);
    expect(handle.pureFlowEnabled).toBe(true);
    expect(handle.uniforms.uPureFlowDim.value).toBeCloseTo(PARKOUR_PURE_FLOW_DIM_FACTOR, 6);
    for (const child of handle.group.children) {
      const mesh = child as THREE.InstancedMesh;
      if (!(mesh.material instanceof THREE.MeshStandardMaterial)) continue;
      const base = baseline.get(mesh.name)!;
      expect(mesh.material.emissiveIntensity).toBeCloseTo(base, 6);
    }

    // Restore Pure Flow OFF -> uPureFlowDim back to 1.0, emissiveIntensity unchanged
    handle.setPureFlow(false);
    expect(handle.pureFlowEnabled).toBe(false);
    expect(handle.uniforms.uPureFlowDim.value).toBe(1.0);
    for (const child of handle.group.children) {
      const mesh = child as THREE.InstancedMesh;
      if (!(mesh.material instanceof THREE.MeshStandardMaterial)) continue;
      expect(mesh.material.emissiveIntensity).toBeCloseTo(baseline.get(mesh.name)!, 6);
    }

    handle.dispose();

    // Initial pureFlow: true starts dimmed once via uPureFlowDim only
    const dimHandle = buildParkourMeshes(pieces, { pureFlow: true });
    expect(dimHandle.pureFlowEnabled).toBe(true);
    expect(dimHandle.uniforms.uPureFlowDim.value).toBeCloseTo(PARKOUR_PURE_FLOW_DIM_FACTOR, 6);
    const wallMat = dimHandle.getMeshForKind('wall')!.material as THREE.MeshStandardMaterial;
    expect(wallMat.emissiveIntensity).toBeCloseTo(baseline.get('parkour_wall')!, 6);
    dimHandle.dispose();
  });

  it('produces high-contrast Runner Vision cue styles on snow/Aurelia and shares 1 WebGL2 program cache key', () => {
    const pieces = makeAllKindsPieces({ water: () => 5.5 });
    const styles = new Set<string>();
    for (const p of pieces) {
      const cue = resolveDiegeticCue(p);
      styles.add(cue.style);
      expect(cue.colorHex).toMatch(/^#[0-9a-f]{6}$/i);
      expect(cue.cueStrength).toBeGreaterThan(0);
      expect(cue.cueStrength).toBeLessThanOrEqual(1);
      expect(cue.wetness).toBeGreaterThanOrEqual(0);
      expect(cue.wetness).toBeLessThanOrEqual(1);
    }
    expect(styles).toContain('chalk');
    expect(styles).toContain('glacier-sheen');
    expect(styles).toContain('amber-rim');
    expect(styles).toContain('foam');
    expect(styles).toContain('lichen');

    // Verify Aurelia vermilion & snow_cushion glacier-cyan hues stay saturated against snow (not pale white)
    const aureliaWall = resolveCoursePiece(
      { id: 'au_w', kind: 'wall', biomeTag: 'aurelia_mesa', x: 0, z: 0, yaw: 0, width: 3, depth: 0.8 },
      () => 10,
    );
    const auCol = new THREE.Color(resolveDiegeticCue(aureliaWall).colorHex);
    expect(auCol.r).toBeGreaterThan(auCol.b + 0.3);

    const snowPad = resolveCoursePiece(
      { id: 'sn_p', kind: 'snow_cushion', biomeTag: 'aurora_fjord', x: 0, z: 0, yaw: 0, width: 3, depth: 3 },
      () => 10,
    );
    const snCol = new THREE.Color(resolveDiegeticCue(snowPad).colorHex);
    expect(snCol.b).toBeGreaterThan(snCol.r + 0.25);

    // Verify wetness rises sharply when near/above water vs dry ridge
    const dryWall = resolveCoursePiece(
      { id: 'dry', kind: 'wall', biomeTag: 'saturnia_spires', x: 0, z: 0, yaw: 0, width: 3, depth: 0.8 },
      () => 40,
      () => -999,
    );
    const wetWall = resolveCoursePiece(
      { id: 'wet', kind: 'wall', biomeTag: 'saturnia_spires', x: 0, z: 0, yaw: 0, width: 3, depth: 0.8 },
      () => 1.0,
      () => 1.2,
    );
    expect(resolveDiegeticCue(wetWall).wetness).toBeGreaterThan(resolveDiegeticCue(dryWall).wetness + 0.5);

    const handle = buildParkourMeshes(pieces);
    const keys = new Set<string>();
    for (const child of handle.group.children) {
      const mat = (child as THREE.InstancedMesh).material;
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      keys.add(mat.customProgramCacheKey());
      // Exercise onBeforeCompile against Three.js 0.174 MeshStandardMaterial chunks
      const fakeShader = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: '#include <common>\n#include <color_vertex>\nvoid main(){}',
        fragmentShader:
          '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <emissivemap_fragment>\n#include <lights_fragment_begin>\n#include <opaque_fragment>\nvoid main(){}',
      };
      mat.onBeforeCompile(fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      expect(fakeShader.uniforms.uPureFlowDim).toBe(handle.uniforms.uPureFlowDim);
      expect(fakeShader.uniforms.uParkourTime).toBe(handle.uniforms.uParkourTime);
      expect(fakeShader.vertexShader).toContain('vPkInstColor = instanceColor.xyz;');
      expect(fakeShader.vertexShader).toContain('vPkGroundOffsetM = aGroundOffsetM;');
      expect(fakeShader.fragmentShader).toContain('pkEvalTrimColor(');
      expect(fakeShader.fragmentShader).toContain('pkEvalRoughness(');
      expect(fakeShader.fragmentShader).toContain('pkEvalCueEmissive(');
      expect(fakeShader.fragmentShader).toContain('pkEvalEffectiveCueMask(');
      expect(fakeShader.fragmentShader).toContain('reflectedLight.directDiffuse *= mix(0.20, 1.0, pkNearSunVis);');
      expect(fakeShader.fragmentShader).toContain('reflectedLight.directSpecular *= pkNearSunVis;');
      expect(fakeShader.fragmentShader).not.toMatch(/outgoingLight\s*\*=\s*mix\([^)]*pkEvalNearSunShadow/);
    }
    expect(keys.size).toBe(1);
    expect([...keys][0]).toBe(PARKOUR_PROGRAM_CACHE_KEY);

    handle.dispose();
  });

  it('passes strict GLSL hygiene (0 reserved words, 0 inverted smoothsteps, 0 dead uniforms)', () => {
    const blocks = [
      { name: 'PARKOUR_CUE_VERTEX_PARS', src: PARKOUR_CUE_VERTEX_PARS },
      { name: 'PARKOUR_CUE_VERTEX_BODY', src: PARKOUR_CUE_VERTEX_BODY },
      { name: 'PARKOUR_CUE_FRAGMENT_PARS', src: PARKOUR_CUE_FRAGMENT_PARS },
      { name: 'PARKOUR_NEAR_SHADOW_AND_AO_PARS', src: PARKOUR_NEAR_SHADOW_AND_AO_PARS },
      { name: 'PARKOUR_THERMAL_PLUME_VERT', src: PARKOUR_THERMAL_PLUME_VERT },
      { name: 'PARKOUR_THERMAL_PLUME_FRAG', src: PARKOUR_THERMAL_PLUME_FRAG },
    ];
    const reservedRe = new RegExp(`\\b(${GLSL_RESERVED_WORDS.join('|')})\\b`, 'g');
    const smoothstepRe = /\bsmoothstep\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,/g;
    const uniformRe = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z_]\w*\s+([A-Za-z_]\w*)\s*;/g;

    for (const block of blocks) {
      const clean = stripGlslComments(block.src);

      const reservedHits = clean.match(reservedRe) ?? [];
      expect(reservedHits, `${block.name} reserved words`).toEqual([]);

      let sm: RegExpExecArray | null;
      smoothstepRe.lastIndex = 0;
      while ((sm = smoothstepRe.exec(clean)) !== null) {
        const lo = Number(sm[1]);
        const hi = Number(sm[2]);
        expect(lo, `${block.name} smoothstep(${sm[1]}, ${sm[2]}, ...)`).toBeLessThan(hi);
      }

      let um: RegExpExecArray | null;
      uniformRe.lastIndex = 0;
      while ((um = uniformRe.exec(clean)) !== null) {
        const name = um[1];
        const refs = clean.match(new RegExp(`\\b${name}\\b`, 'g')) ?? [];
        expect(refs.length, `${block.name} uniform ${name} must be referenced`).toBeGreaterThan(1);
      }
    }
  });

  it('uses exact UnpackFactors4 shadow unpack order, rotated Vogel PCF, direct-light modulation, fore/aft deep ledge stanchions, world-meter top cues, and smooth ice veining', () => {
    const cleanShadow = stripGlslComments(PARKOUR_NEAR_SHADOW_AND_AO_PARS);
    const unpackMatch = /const\s+vec4\s+PK_SHADOW_UNPACK\s*=\s*vec4\s*\(([^)]+)\)\s*;/.exec(cleanShadow);
    expect(unpackMatch).not.toBeNull();
    const parts = unpackMatch![1].split(',').map((s) => s.trim());
    expect(parts).toHaveLength(4);
    const vals = parts.map((expr) => {
      const m = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(expr);
      expect(m, `expected numeric fraction, got: ${expr}`).not.toBeNull();
      return Number(m![1]) / Number(m![2]);
    });
    // Exact Three.js ShaderChunk.packing UnpackFactors4 order (MSB=R -> LSB=A), summing to 1.0
    const unpackDownscale = 255 / 256;
    const expectedUnpack = [
      unpackDownscale / 1,
      unpackDownscale / 256,
      unpackDownscale / (256 * 256),
      1 / (256 * 256 * 256),
    ];
    for (let i = 0; i < 4; i++) {
      expect(vals[i]).toBeCloseTo(expectedUnpack[i], 12);
    }
    expect(vals[0]).toBeGreaterThan(vals[1]);
    expect(vals[1]).toBeGreaterThan(vals[2]);
    expect(vals[2]).toBeGreaterThan(vals[3]);
    expect(vals.reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 12);

    // Rotated 9-tap Vogel/Poisson PCF + slope-scaled normal/depth bias (no fixed 0.0012 bias)
    expect(cleanShadow).toContain('2.39996323');
    expect(cleanShadow).toContain('52.9829189');
    expect(cleanShadow).toContain('slopeTan');
    expect(cleanShadow).not.toContain('0.0012');

    // No opaque_fragment outgoingLight shadow darkening
    const dummyHandle = buildParkourMeshes(makeAllKindsPieces({ copies: 1 }));
    const wallMat = dummyHandle.getMeshForKind('wall')!.material as THREE.MeshStandardMaterial;
    const stub = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\n#include <color_vertex>\nvoid main(){}',
      fragmentShader:
        '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <emissivemap_fragment>\n#include <lights_fragment_begin>\n#include <opaque_fragment>\nvoid main(){}',
    };
    wallMat.onBeforeCompile(stub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    expect(stub.fragmentShader).toContain('reflectedLight.directDiffuse *= mix(0.20, 1.0, pkNearSunVis);');
    expect(stub.fragmentShader).toContain('reflectedLight.directSpecular *= pkNearSunVis;');
    expect(stub.fragmentShader).not.toContain('outgoingLight *=');

    // Smooth glacial fracture veining without blocky facetMicro hash
    const cleanFrag = stripGlslComments(PARKOUR_CUE_FRAGMENT_PARS);
    expect(cleanFrag).toContain('pkRotFbm3');
    expect(cleanFrag).not.toContain('facetMicro');
    expect(cleanFrag).toContain('1.0 - iceWeight');
    expect(cleanFrag).toContain('smoothstep(0.18, 0.24, topDistM)');

    // World-meter top edge-cue flag (> 1.5) applied strictly to vault_block, wall, and hex_pillar upper sides
    for (const kind of ['vault_block', 'wall', 'hex_pillar'] as const) {
      const geo = dummyHandle.getMeshForKind(kind)!.geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
      const mask = geo.getAttribute('aCueMask') as THREE.BufferAttribute;
      let sawTopBandSide = false;
      for (let i = 0; i < pos.count; i++) {
        const m = mask.getX(i);
        const ny = norm.getY(i);
        if (ny > 0.85) {
          expect(m, `${kind} top face cue stays restrained`).toBeLessThanOrEqual(0.31);
        } else if (m > 1.5) {
          sawTopBandSide = true;
          expect(m - 2.0, `${kind} decoded side cue in [0, 1]`).toBeGreaterThanOrEqual(0);
          expect(m - 2.0, `${kind} decoded side cue in [0, 1]`).toBeLessThanOrEqual(1);
        }
      }
      expect(sawTopBandSide, `${kind} must flag upper side band in world meters`).toBe(true);
    }
    dummyHandle.dispose();

    // Elevated ledges with depth >= 6m emit fore/aft stanchion pairs along yaw forward axis
    const deepLedge = resolveCoursePiece(
      {
        id: 'cal_cat_leap_ledge_test',
        kind: 'ledge',
        biomeTag: 'aurelia_mesa',
        x: 200,
        z: 3,
        yaw: 0,
        width: 6.0,
        depth: 16.0,
        height: 0.55,
        elevationOffset: 1.9,
      },
      () => 10,
      () => 18,
    );
    const rotatedDeepLedge = resolveCoursePiece(
      {
        id: 'rot_deep_ledge_test',
        kind: 'ledge',
        biomeTag: 'aurelia_mesa',
        x: 0,
        z: 0,
        yaw: Math.PI / 3,
        width: 5.0,
        depth: 10.0,
        height: 0.55,
        elevationOffset: 2.0,
      },
      () => 5,
    );
    const shortLedge = resolveCoursePiece(
      {
        id: 'short_ledge_test',
        kind: 'ledge',
        biomeTag: 'aurelia_mesa',
        x: 40,
        z: 0,
        yaw: 0,
        width: 4.0,
        depth: 5.9,
        height: 0.55,
        elevationOffset: 2.0,
      },
      () => 5,
    );
    const ledgeHandle = buildParkourMeshes([deepLedge, rotatedDeepLedge, shortLedge]);
    const skirts = ledgeHandle.skirtMesh!;
    expect(skirts.count).toBe(4 + 4 + 2);

    const checkLedgeStanchions = (piece: ResolvedParkourPiece, startIdx: number, count: number) => {
      const m = new THREE.Matrix4();
      const fx = Math.sin(piece.yaw);
      const fz = Math.cos(piece.yaw);
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let k = 0; k < count; k++) {
        skirts.getMatrixAt(startIdx + k, m);
        const p = new THREE.Vector3().setFromMatrixPosition(m);
        const relZ = (p.x - piece.obb.cx) * fx + (p.z - piece.obb.cz) * fz;
        if (relZ < minZ) minZ = relZ;
        if (relZ > maxZ) maxZ = relZ;
        const sBounds = getInstanceWorldYBounds(skirts, startIdx + k);
        expect(Math.abs(sBounds.minY - piece.foundationBottomY)).toBeLessThanOrEqual(0.02);
      }
      if (count === 4) {
        const overhang = piece.obb.hz - maxZ;
        expect(maxZ).toBeGreaterThan(piece.obb.hz * 0.5);
        expect(minZ).toBeLessThan(-piece.obb.hz * 0.5);
        expect(Math.abs(minZ + maxZ)).toBeLessThanOrEqual(1e-4);
        expect(overhang).toBeLessThanOrEqual(1.5);
      } else {
        expect(Math.abs(minZ)).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(maxZ)).toBeLessThanOrEqual(1e-4);
      }
    };
    checkLedgeStanchions(deepLedge, 0, 4);
    checkLedgeStanchions(rotatedDeepLedge, 4, 4);
    checkLedgeStanchions(shortLedge, 8, 2);
    ledgeHandle.dispose();
  });

  it('keeps outward face normals on vault_rail and thermal_vent and handles chimney_pair fallback', () => {
    const emptyExtraChimney: ResolvedParkourPiece = {
      ...resolveCoursePiece(
        { id: 'c_fallback', kind: 'chimney_pair', biomeTag: 'obsidian_caldera', x: 0, z: 0, yaw: 0, width: 3.0, depth: 4.0, chimneyGap: 1.4 },
        () => 0,
      ),
      extraObbs: [],
    };
    const handle = buildParkourMeshes([
      emptyExtraChimney,
      resolveCoursePiece(
        { id: 'rail', kind: 'vault_rail', biomeTag: 'aurelia_mesa', x: 8, z: 0, yaw: 0, width: 3.0, depth: 0.2 },
        () => 0,
      ),
      resolveCoursePiece(
        { id: 'vent', kind: 'thermal_vent', biomeTag: 'obsidian_caldera', x: 16, z: 0, yaw: 0, width: 3.0, depth: 3.0 },
        () => 0,
      ),
    ]);

    expect(handle.getMeshForKind('chimney_pair')?.count).toBe(2);

    // Check vault_rail top/bottom normals point +Y/-Y cleanly
    const railGeo = handle.getMeshForKind('vault_rail')!.geometry;
    const rPos = railGeo.getAttribute('position') as THREE.BufferAttribute;
    const rNorm = railGeo.getAttribute('normal') as THREE.BufferAttribute;
    let sawTopUp = false;
    let sawBotDown = false;
    for (let i = 0; i < rPos.count; i++) {
      if (Math.abs(rPos.getY(i) - 0.5) < 1e-4 && rNorm.getY(i) > 0.9) sawTopUp = true;
      if (Math.abs(rPos.getY(i) + 0.5) < 1e-4 && rNorm.getY(i) < -0.9) sawBotDown = true;
    }
    expect(sawTopUp).toBe(true);
    expect(sawBotDown).toBe(true);

    // Check thermal_vent has top rim vertices at exact +0.5 pointing +Y, strict [-0.5, +0.5] bounds, and beveled collar facets
    const ventGeo = handle.getMeshForKind('thermal_vent')!.geometry;
    const vPos = ventGeo.getAttribute('position') as THREE.BufferAttribute;
    const vNorm = ventGeo.getAttribute('normal') as THREE.BufferAttribute;
    let sawRimUp = false;
    let sawBevelCollar = false;
    for (let i = 0; i < vPos.count; i++) {
      expect(Math.abs(vPos.getX(i))).toBeLessThanOrEqual(0.5001);
      expect(Math.abs(vPos.getY(i))).toBeLessThanOrEqual(0.5001);
      expect(Math.abs(vPos.getZ(i))).toBeLessThanOrEqual(0.5001);
      const ny = vNorm.getY(i);
      if (Math.abs(vPos.getY(i) - 0.5) < 1e-4 && ny > 0.99) sawRimUp = true;
      if (vPos.getY(i) > 0.14 && vPos.getY(i) < 0.5 && Math.abs(ny) > 0.15 && Math.abs(ny) < 0.95) {
        sawBevelCollar = true;
      }
    }
    expect(sawRimUp).toBe(true);
    expect(sawBevelCollar).toBe(true);

    handle.dispose();
  });

  it('guards update(dt) against non-finite values and executes idempotent dispose() with zero duplicate calls', () => {
    const pieces = makeAllKindsPieces();
    const handle = buildParkourMeshes(pieces);

    handle.update(NaN);
    handle.update(-2);
    handle.update(Infinity);
    expect(handle.uniforms.uParkourTime.value).toBe(0);

    handle.update(0.05);
    expect(handle.uniforms.uParkourTime.value).toBeCloseTo(0.05, 6);
    handle.update(10); // clamped to 0.25s max step
    expect(handle.uniforms.uParkourTime.value).toBeCloseTo(0.30, 6);

    const meshSpies: ReturnType<typeof vi.spyOn>[] = [];
    const geoSpies: ReturnType<typeof vi.spyOn>[] = [];
    const matSpies: ReturnType<typeof vi.spyOn>[] = [];

    for (const child of handle.group.children) {
      const mesh = child as THREE.InstancedMesh;
      meshSpies.push(vi.spyOn(mesh, 'dispose'));
      geoSpies.push(vi.spyOn(mesh.geometry, 'dispose'));
      matSpies.push(vi.spyOn(mesh.material as THREE.Material, 'dispose'));
    }

    handle.dispose();
    handle.dispose();
    handle.dispose();

    expect(handle.isDisposed()).toBe(true);
    expect(handle.drawableCount).toBe(0);
    expect(handle.getDrawableCount()).toBe(0);
    expect(handle.instanceCount).toBe(0);
    expect(handle.skirtMesh).toBeNull();
    expect(handle.group.children).toHaveLength(0);

    for (const spy of meshSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Post-dispose calls are safe no-ops
    const tBefore = handle.uniforms.uParkourTime.value;
    handle.setPureFlow(true);
    handle.update(0.5);
    expect(handle.uniforms.uParkourTime.value).toBe(tBefore);
  });

  it('replaces stretched localPos grain with world-space triplanar detail and neutral slate-concrete ledges', () => {
    expect(PARKOUR_CUE_VERTEX_PARS).toContain('vPkWorldPos');
    expect(PARKOUR_CUE_VERTEX_PARS).toContain('vPkWorldNormal');
    expect(PARKOUR_CUE_VERTEX_BODY).toContain('modelMatrix * instanceMatrix');
    expect(PARKOUR_CUE_FRAGMENT_PARS).not.toContain('localPos.xz');
    expect(PARKOUR_CUE_FRAGMENT_PARS).toContain('pkFbm3');
    expect(PARKOUR_CUE_FRAGMENT_PARS).toContain('pkJointMask1D');
    expect(PARKOUR_CUE_FRAGMENT_PARS).toContain('edgeWear');

    const pieces = makeAllKindsPieces();
    const handle = buildParkourMeshes(pieces);
    const ledgeMat = handle.getMeshForKind('ledge')!.material as THREE.MeshStandardMaterial;
    expect(ledgeMat.color.getHex()).not.toBe(0x948d83);
    // Neutral weathered slate-concrete stays close in RGB channels without warm pink-brown cast.
    expect(Math.abs(ledgeMat.color.r - ledgeMat.color.b)).toBeLessThan(0.08);
    expect(ledgeMat.color.b).toBeGreaterThanOrEqual(ledgeMat.color.r);

    // Check GLSL preprocessor hygiene on parkour shader blocks.
    for (const src of [
      PARKOUR_CUE_VERTEX_PARS,
      PARKOUR_CUE_VERTEX_BODY,
      PARKOUR_CUE_FRAGMENT_PARS,
      PARKOUR_NEAR_SHADOW_AND_AO_PARS,
      PARKOUR_THERMAL_PLUME_VERT,
      PARKOUR_THERMAL_PLUME_FRAG,
    ]) {
      const clean = stripGlslComments(src);
      expect(clean).not.toMatch(/defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);
      const ifs = (clean.match(/^\s*#\s*(?:if|ifdef|ifndef)\b/gm) ?? []).length;
      const endifs = (clean.match(/^\s*#\s*endif\b/gm) ?? []).length;
      expect(ifs).toBe(endifs);
    }

    handle.dispose();
  });

  it('softens thermal_vent fumarole plume with Fresnel edge roll-off, inner fin fade, and segs=14 rings=6', () => {
    expect(PARKOUR_THERMAL_PLUME_VERT).toContain('aPlumePart');
    expect(PARKOUR_THERMAL_PLUME_VERT).toContain('vPlumeViewNormal');
    expect(PARKOUR_THERMAL_PLUME_VERT).toContain('vPlumeViewDir');
    expect(PARKOUR_THERMAL_PLUME_FRAG).toContain('pow(ndotv, 1.6)');
    expect(PARKOUR_THERMAL_PLUME_FRAG).toContain('finEdgeX');
    expect(PARKOUR_THERMAL_PLUME_FRAG).toContain('emberWisp');
    expect(PARKOUR_THERMAL_PLUME_FRAG).toContain('baseGlow');

    const vent = resolveCoursePiece(
      { id: 'plume_vent', kind: 'thermal_vent', biomeTag: 'obsidian_caldera', x: 0, z: 0, yaw: 0, width: 4.5, depth: 4.5 },
      () => 2,
    );
    const handle = buildParkourMeshes([vent]);
    const geo = handle.thermalPlumeMesh!.geometry;
    expect(geo.getAttribute('normal')?.itemSize).toBe(3);
    const partAttr = geo.getAttribute('aPlumePart') as THREE.BufferAttribute;
    expect(partAttr?.itemSize).toBe(1);
    // 14 segs * 6 rings outer shell + 2 crossed inner fins * 6 rings => (168 + 24) * 3 = 576 verts
    expect(geo.getAttribute('position').count).toBe(576);
    let sawShell = false;
    let sawFin = false;
    for (let i = 0; i < partAttr.count; i++) {
      if (partAttr.getX(i) < 0.5) sawShell = true;
      else sawFin = true;
    }
    expect(sawShell).toBe(true);
    expect(sawFin).toBe(true);
    handle.dispose();
  });

  it('verifies worldInteractionsVisual <= 6 drawables, AERIAL_FOG_GLSL, uWaterClipY, multi-role kinetics, PBR separation, low strobes, and GLSL #if balance', () => {
    const checkPreprocessor = (label: string, src: string) => {
      const clean = stripGlslComments(src);
      expect(clean, `${label} defined(NUM_*_LIGHTS)`).not.toMatch(/defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);
      const ifs = (clean.match(/^\s*#\s*(?:if|ifdef|ifndef)\b/gm) ?? []).length;
      const endifs = (clean.match(/^\s*#\s*endif\b/gm) ?? []).length;
      expect(ifs, `${label} balanced #if/#endif`).toBe(endifs);
    };

    const exportedShaders: Array<[string, string]> = [
      ['INTERACTABLE_EMISSIVE_VERT', INTERACTABLE_EMISSIVE_VERT],
      ['INTERACTABLE_EMISSIVE_FRAG', INTERACTABLE_EMISSIVE_FRAG],
      ['GRAPPLE_CUE_VERT', GRAPPLE_CUE_VERT],
      ['GRAPPLE_CUE_FRAG', GRAPPLE_CUE_FRAG],
      ['BEACON_HALO_VERT', BEACON_HALO_VERT],
      ['BEACON_HALO_FRAG', BEACON_HALO_FRAG],
      ['THIN_ICE_VERT', THIN_ICE_VERT],
      ['THIN_ICE_FRAG', THIN_ICE_FRAG],
    ];
    for (const [label, src] of exportedShaders) {
      checkPreprocessor(label, src);
    }

    for (const frag of [INTERACTABLE_EMISSIVE_FRAG, THIN_ICE_FRAG]) {
      expect(frag).toContain('evalAerialVolumetricFog');
      expect(frag).toContain('uIsPlanarPass');
      expect(frag).toContain('uWaterClipY');
    }
    for (const frag of [GRAPPLE_CUE_FRAG, BEACON_HALO_FRAG]) {
      expect(frag).toContain('evalAerialOpticalDepth');
      expect(frag).toContain('uIsPlanarPass');
      expect(frag).toContain('uWaterClipY');
    }

    for (const worldId of FLIGHT_WORLDS) {
      const terrain = new RegionTerrain(getTerrainPreset(WORLD_TO_BIOME[worldId]));
      terrain.extended = true;
      const reg = buildWorldInteractables(
        worldId,
        (x, z) => terrain.heightAt(x, z),
        (x, z) => terrain.waterHeightAt(x, z),
      );
      const handle = buildWorldInteractionsVisual(reg);

      const counts = countSceneDrawables(handle.group);
      const total = counts.meshes + counts.instancedMeshes;
      expect(total, `${worldId} drawables`).toBeLessThanOrEqual(WORLD_INTERACTIONS_MAX_DRAWABLES);
      expect(handle.getDrawableCount()).toBe(total);

      // Verify solid mesh differentiates matte stone/wood vs brushed metal and injects aerial fog + planar clip.
      const solidMat = handle.solidMesh!.material as THREE.MeshStandardMaterial;
      expect(solidMat.customProgramCacheKey()).toBe(WORLD_INTERACTIONS_SOLID_CACHE_KEY);
      const solidCue = handle.solidMesh!.geometry.getAttribute('aCueState') as THREE.BufferAttribute;
      let sawMatte = false;
      let sawMetal = false;
      for (let i = 0; i < solidCue.count; i++) {
        const r = solidCue.getX(i);
        const m = solidCue.getY(i);
        if (r >= 0.85 && m <= 0.1) sawMatte = true;
        if (r <= 0.35 && m >= 0.8) sawMetal = true;
      }
      expect(sawMatte, `${worldId} matte stone/wood`).toBe(true);
      expect(sawMetal, `${worldId} brushed metal`).toBe(true);

      const fakeSolid = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\nvoid main(){}',
        fragmentShader:
          '#include <common>\n#include <clipping_planes_fragment>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>\nvoid main(){}',
      };
      solidMat.onBeforeCompile(fakeSolid as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      expect(fakeSolid.fragmentShader).toContain('evalAerialVolumetricFog');
      expect(fakeSolid.fragmentShader).toContain('uIsPlanarPass');
      expect(fakeSolid.fragmentShader).toContain('uWaterClipY');
      checkPreprocessor(`${worldId} solidVert`, fakeSolid.vertexShader);
      checkPreprocessor(`${worldId} solidFrag`, fakeSolid.fragmentShader);

      // Verify low-profile hardware strobe spindle (<= 1.5m tall, not 8.5m cylinders) + proximity gating.
      const beaconMesh = handle.group.getObjectByName('world_interactables_beacons') as THREE.InstancedMesh | null;
      if (beaconMesh) {
        beaconMesh.geometry.computeBoundingBox();
        const bb = beaconMesh.geometry.boundingBox!;
        expect(bb.max.y - bb.min.y).toBeLessThanOrEqual(1.5);
        handle.update(1.0, { x: 99999, y: 0, z: 99999 });
        const beaconItems = reg.items.filter((it) => it.kind !== 'recorder_buoy' && it.kind !== 'thin_ice_patch');
        const bAttr = beaconMesh.geometry.getAttribute('aInstanceBeacon') as THREE.InstancedBufferAttribute;
        for (let i = 0; i < beaconItems.length; i++) {
          if (beaconItems[i].kind === 'crampon_anchor' || beaconItems[i].kind === 'biome_cairn') {
            expect(bAttr.getW(i), `${beaconItems[i].id} far strobe muted`).toBe(0);
          }
        }
      }

      // Verify kinetic mesh packs all 5 distinct role silhouettes in 1 InstancedMesh.
      if (handle.kineticMesh) {
        const kMat = handle.kineticMesh.material as THREE.MeshStandardMaterial;
        expect(kMat.customProgramCacheKey()).toBe(WORLD_INTERACTIONS_KINETIC_CACHE_KEY);
        const kCue = handle.kineticMesh.geometry.getAttribute('aCueState') as THREE.BufferAttribute;
        const roleSet = new Set<number>();
        for (let i = 0; i < kCue.count; i++) roleSet.add(Math.round(kCue.getZ(i)));
        expect([...roleSet].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
        expect(handle.kineticMesh.geometry.getAttribute('aKineticRole')?.itemSize).toBe(1);

        const fakeKinetic = {
          uniforms: {} as Record<string, THREE.IUniform>,
          vertexShader: '#include <common>\n#include <begin_vertex>\n#include <project_vertex>\nvoid main(){}',
          fragmentShader:
            '#include <common>\n#include <clipping_planes_fragment>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n#include <opaque_fragment>\n#include <fog_fragment>\nvoid main(){}',
        };
        kMat.onBeforeCompile(fakeKinetic as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
        expect(fakeKinetic.fragmentShader).toContain('evalAerialVolumetricFog');
        expect(fakeKinetic.fragmentShader).toContain('uWaterClipY');
        checkPreprocessor(`${worldId} kineticVert`, fakeKinetic.vertexShader);
        checkPreprocessor(`${worldId} kineticFrag`, fakeKinetic.fragmentShader);
      }

      handle.dispose();
    }
  });

  it('syncs grabbed vineRopeMesh rotation to exact activeVine.theta, smoothly returns to idle on null, tapers grabTop, softens ice_wall band, and lifts stanchion albedo', () => {
    const vineA = resolveCoursePiece(
      {
        id: 'vine_a',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: -12,
        z: -40,
        yaw: 0.42,
        width: 1.2,
        depth: 1.2,
        height: 0.45,
        elevationOffset: 10.5,
        ropeLength: 7.2,
      },
      () => 10,
    );
    const vineB = resolveCoursePiece(
      {
        id: 'vine_b',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: -12,
        z: -56,
        yaw: -0.3,
        width: 1.2,
        depth: 1.2,
        height: 0.45,
        elevationOffset: 10.0,
        ropeLength: 6.0,
      },
      () => 10,
    );
    const iceWall = resolveCoursePiece(
      {
        id: 'ice_soft_band',
        kind: 'ice_wall',
        biomeTag: 'aurora_fjord',
        x: 6,
        z: -20,
        yaw: 0,
        width: 6.0,
        depth: 0.8,
        height: 3.6,
      },
      () => 10,
    );

    const handle = buildParkourMeshes([vineA, vineB, iceWall]);
    const control = buildParkourMeshes([vineA, vineB, iceWall]);
    const ropeMesh = handle.vineRopeMesh!;
    const controlRope = control.vineRopeMesh!;
    const mat = new THREE.Matrix4();
    const getTip = (mesh: THREE.InstancedMesh, index: number): THREE.Vector3 => {
      mesh.getMatrixAt(index, mat);
      return new THREE.Vector3(0, -1, 0).applyMatrix4(mat);
    };

    // 1) Slender 10-sided braided liana (shaft r in [0.020, 0.024] m, tapered tip) with muted bark/moss shading.
    const rPos = ropeMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const ropeMat = ropeMesh.material as THREE.MeshStandardMaterial;
    let maxGrabTopR = 0;
    let maxTipRingR = 0;
    let minSideR = Infinity;
    let maxSideR = 0;
    const topRingAngles = new Set<string>();
    for (let i = 0; i < rPos.count; i++) {
      const x = rPos.getX(i);
      const y = rPos.getY(i);
      const z = rPos.getZ(i);
      const r = Math.hypot(x, z);
      if (r < 1e-4) continue;
      if (y >= -0.9401) {
        if (r < minSideR) minSideR = r;
        if (r > maxSideR) maxSideR = r;
      }
      if (Math.abs(y) < 1e-4) {
        topRingAngles.add(Math.atan2(z, x).toFixed(3));
      }
      if (Math.abs(y + 0.92) < 1e-4 && r > maxGrabTopR) maxGrabTopR = r;
      if (Math.abs(y + 0.995) < 1e-4 && r > maxTipRingR) maxTipRingR = r;
    }
    expect(topRingAngles.size).toBe(10);
    expect(minSideR).toBeGreaterThanOrEqual(0.020 - 1e-4);
    expect(maxSideR).toBeLessThanOrEqual(0.024 + 1e-4);
    expect(maxGrabTopR).toBeGreaterThanOrEqual(0.020);
    expect(maxGrabTopR).toBeLessThanOrEqual(0.024 + 1e-4);
    expect(maxTipRingR).toBeGreaterThan(0);
    expect(maxTipRingR).toBeLessThan(0.008);
    expect(ropeMat.roughness).toBeGreaterThanOrEqual(0.90);
    expect(ropeMat.emissiveIntensity).toBeLessThanOrEqual(0.22);

    // 2) Exact physics pendulum sync across unnormalized non-axis-aligned dir and signed theta.
    const anchorAX = vineA.obb.cx;
    const anchorAY = vineA.obb.cy - vineA.obb.hy + 0.04;
    const anchorAZ = vineA.obb.cz;
    const dirX = 1.2;
    const dirZ = -1.6; // length = 2.0 -> unit (0.6, -0.8)
    const ndx = dirX / Math.hypot(dirX, dirZ);
    const ndz = dirZ / Math.hypot(dirX, dirZ);

    for (const theta of [0.72, -0.58]) {
      const active: ActiveVinePendulum = { pieceId: 'vine_a', theta, dirX, dirZ };
      handle.update(0.05, active);
      control.update(0.05);

      const tipA = getTip(ropeMesh, 0);
      const renderedLenA = vineA.ropeLength + VINE_ROPE_TAIL_EXT_M;
      const expX = anchorAX + ndx * renderedLenA * Math.sin(theta);
      const expY = anchorAY - renderedLenA * Math.cos(theta);
      const expZ = anchorAZ + ndz * renderedLenA * Math.sin(theta);
      expect(tipA.x).toBeCloseTo(expX, 4);
      expect(tipA.y).toBeCloseTo(expY, 4);
      expect(tipA.z).toBeCloseTo(expZ, 4);

      // Ungrabbed vine stays strictly in passive idle sway.
      expect(getTip(ropeMesh, 1).distanceTo(getTip(controlRope, 1))).toBeLessThanOrEqual(1e-5);
    }

    // 3) Smooth return to idle when activeVine is cleared to null.
    const lastActiveTip = getTip(ropeMesh, 0);
    handle.update(0.016, null);
    control.update(0.016);
    const midReturnTip = getTip(ropeMesh, 0);
    const idleMidTip = getTip(controlRope, 0);
    const activeToIdle = lastActiveTip.distanceTo(idleMidTip);
    expect(activeToIdle).toBeGreaterThan(2.0);
    expect(midReturnTip.distanceTo(lastActiveTip)).toBeGreaterThan(0.1);
    expect(midReturnTip.distanceTo(idleMidTip)).toBeGreaterThan(0.5);

    for (let i = 0; i < 8; i++) {
      handle.update(0.25, null);
      control.update(0.25);
    }
    expect(getTip(ropeMesh, 0).distanceTo(getTip(controlRope, 0))).toBeLessThanOrEqual(1e-4);

    // 4) Non-finite theta or zero direction never writes NaN matrices.
    handle.update(0.016, { pieceId: 'vine_a', theta: Number.NaN, dirX: 1, dirZ: 0 });
    handle.update(0.016, { pieceId: 'vine_a', theta: 0.4, dirX: 0, dirZ: 0 });
    const safeTip = getTip(ropeMesh, 0);
    expect(Number.isFinite(safeTip.x) && Number.isFinite(safeTip.y) && Number.isFinite(safeTip.z)).toBe(true);

    // 5) ice_wall side aCueMask transitions continuously across 0.30 and 0.40 seams.
    const iceGeo = handle.getMeshForKind('ice_wall')!.geometry;
    const iPos = iceGeo.getAttribute('position') as THREE.BufferAttribute;
    const iNorm = iceGeo.getAttribute('normal') as THREE.BufferAttribute;
    const iCue = iceGeo.getAttribute('aCueMask') as THREE.BufferAttribute;
    for (const seamY of [0.22, 0.30, 0.40]) {
      const sideXMasks = new Set<number>();
      const sideZMasks = new Set<number>();
      for (let i = 0; i < iPos.count; i++) {
        if (Math.abs(iPos.getY(i) - seamY) > 1e-4) continue;
        if (Math.abs(iNorm.getY(i)) >= 0.5) continue;
        const val = Number(iCue.getX(i).toFixed(4));
        if (Math.abs(iNorm.getX(i)) > 0.5) sideXMasks.add(val);
        else sideZMasks.add(val);
      }
      expect(sideXMasks.size, `ice_wall sideX seam y=${seamY}`).toBe(1);
      expect(sideZMasks.size, `ice_wall sideZ seam y=${seamY}`).toBe(1);
    }

    // 6) Water portal stanchion/skirt base albedo lifted above old 0x565c62 charcoal.
    expect(handle.skirtMesh).toBeNull();
    const skirtRef = buildParkourMeshes([
      resolveCoursePiece(
        { id: 'skirt_ref', kind: 'ledge', biomeTag: 'hyperion_trench', x: 0, z: 0, yaw: 0, width: 3, depth: 3, height: 0.4, elevationOffset: 4.0 },
        () => 10,
      ),
    ]);
    try {
      const skirtMat = skirtRef.skirtMesh!.material as THREE.MeshStandardMaterial;
      const oldSkirt = new THREE.Color(0x565c62);
      expect(skirtMat.color.r).toBeGreaterThan(oldSkirt.r);
      expect(skirtMat.color.g).toBeGreaterThan(oldSkirt.g);
      expect(skirtMat.color.b).toBeGreaterThan(oldSkirt.b);
    } finally {
      skirtRef.dispose();
    }

    handle.dispose();
    control.dispose();
  });

  it('avoids interior center-fan cap vertices at (0, y, 0), keeps exact convex cap areas/normals, and guards perspective w≈0', () => {
    const pieces = makeAllKindsPieces({ copies: 1 });
    const handle = buildParkourMeshes(pieces);

    const expectNoCenterCapVertex = (kind: ParkourPieceKind, capY: number, expectedNy: number, expectedTris: number) => {
      const geo = handle.getMeshForKind(kind)!.geometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
      let triCount = 0;
      let area = 0;
      for (let i = 0; i < pos.count; i += 3) {
        const y0 = pos.getY(i);
        const y1 = pos.getY(i + 1);
        const y2 = pos.getY(i + 2);
        const ny = norm.getY(i);
        if (Math.abs(y0 - capY) > 1e-4 || Math.abs(y1 - capY) > 1e-4 || Math.abs(y2 - capY) > 1e-4) continue;
        if (Math.sign(ny) !== Math.sign(expectedNy) || Math.abs(ny) < 0.99) continue;
        triCount++;
        for (let k = 0; k < 3; k++) {
          const x = pos.getX(i + k);
          const z = pos.getZ(i + k);
          expect(Math.hypot(x, z), `${kind} cap y=${capY} must not place a vertex at (0,y,0)`).toBeGreaterThan(0.1);
        }
        const ax = pos.getX(i + 1) - pos.getX(i);
        const az = pos.getZ(i + 1) - pos.getZ(i);
        const bx = pos.getX(i + 2) - pos.getX(i);
        const bz = pos.getZ(i + 2) - pos.getZ(i);
        // Signed area in XZ must have uniform sign (strictly convex, zero flipped/overlapping tris)
        const crossY = az * bx - ax * bz;
        expect(Math.sign(crossY), `${kind} cap y=${capY} winding matches normal`).toBe(Math.sign(expectedNy));
        area += Math.abs(crossY) * 0.5;
      }
      expect(triCount, `${kind} cap y=${capY} triangle count`).toBe(expectedTris);
      expect(area, `${kind} cap y=${capY} positive area`).toBeGreaterThan(0.05);
      return area;
    };

    // ledge top cap: 2 triangles covering exact 0.976 x 0.976 copingTopRing
    const ledgeArea = expectNoCenterCapVertex('ledge', 0.5, 1, 2);
    expect(ledgeArea).toBeCloseTo(0.976 * 0.976, 5);

    // hex_pillar crown & base: 6 - 2 = 4 tris each
    expectNoCenterCapVertex('hex_pillar', 0.5, 1, 4);
    expectNoCenterCapVertex('hex_pillar', -0.5, -1, 4);

    // snow_cushion top & bottom: 8 - 2 = 6 tris each
    expectNoCenterCapVertex('snow_cushion', 0.5, 1, 6);
    expectNoCenterCapVertex('snow_cushion', -0.5, -1, 6);

    // thermal_vent inner throat floor & outer bottom: 16 - 2 = 14 tris each
    expectNoCenterCapVertex('thermal_vent', 0.18, 1, 14);
    expectNoCenterCapVertex('thermal_vent', -0.5, -1, 14);

    // Verify perspective-only w≈0 vertex guard is injected after #include <project_vertex>
    const ledgeMat = handle.getMeshForKind('ledge')!.material as THREE.MeshStandardMaterial;
    const stub = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\n#include <color_vertex>\n#include <project_vertex>\nvoid main(){}',
      fragmentShader:
        '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <emissivemap_fragment>\n#include <lights_fragment_begin>\nvoid main(){}',
    };
    ledgeMat.onBeforeCompile(stub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    expect(stub.vertexShader).toContain('#include <project_vertex>');
    expect(stub.vertexShader).toContain('abs(projectionMatrix[2][3]) > 0.5');
    expect(stub.vertexShader).toContain('abs(gl_Position.w) < 0.004');
    expect(stub.vertexShader).not.toMatch(/defined\s*\(\s*NUM_[A-Z_]*LIGHTS\s*\)/);

    handle.dispose();
  });
});

it('compresses only the launched spring without lifting its foundation or restarting the stroke', () => {
  const springs = makeAllKindsPieces({ copies: 2 }).filter(p => p.kind === 'springboard');
  const handle = buildParkourMeshes(springs);
  try {
    const mesh = handle.getMeshForKind('springboard')!;
    const matrices = mesh.instanceMatrix.array;
    const rest = matrices.slice();
    const bottom = (index: number) => matrices[index * 16 + 13] - matrices[index * 16 + 5] * .5;
    const base = bottom(1);
    handle.update(.016, null, springs[1].id);
    expect(matrices.slice(0, 16)).toEqual(rest.slice(0, 16));
    expect(bottom(1)).toBeCloseTo(base, 4);
    expect(rest[21] - matrices[21]).toBeCloseTo(.135, 4);
    handle.update(.05, null, springs[1].id);
    expect(matrices[21]).toBeGreaterThan(rest[21] - .04);
    for (let frame = 0; frame < 30; frame++) handle.update(.016, null, springs[1].id);
    expect(matrices).toEqual(rest);
    const version = mesh.instanceMatrix.version;
    handle.update(.016);
    expect(mesh.instanceMatrix.version).toBe(version);
    handle.update(.016, null, springs[1].id);
    expect(rest[21] - matrices[21]).toBeCloseTo(.135, 4);
  } finally {
    handle.dispose();
  }
});
