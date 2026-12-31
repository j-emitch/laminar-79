import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ECO_DRIFT_FRAG,
  ECO_DRIFT_VERT,
  ECO_FLOCK_FRAG,
  ECO_FLOCK_VERT,
  ECO_FLORA_FRAG,
  ECO_FLORA_VERT,
  ECO_MARINE_FRAG,
  ECO_MARINE_VERT,
  ECOSYSTEM_CULL_AGL_M,
  ECOSYSTEM_MAX_DRAWABLES,
  createLivingEcosystems,
} from '../src/render/livingEcosystems';
import { getBiomeRoute } from '../src/render/courseClearance';
import { getWorldLandingDocks } from '../src/sim/surface/shoreDocksData';
import { REFLECTION_LAYER } from '../src/render/planarReflection';
import {
  MICRO_DETAIL_CULL_AGL_M,
  createSpeederScene,
  type SpeederSceneCameraOut,
} from '../src/render/speederScene';
import { getClimatePreset } from '../src/sim/climate';
import { vec3 } from '../src/sim/math';
import { SWELLS, SWELL_EPOCH, oceanGravity, surfaceAt } from '../src/sim/swell';
import {
  TerrainField,
  getClimateIdForBiome,
  getTerrainPreset,
  type TerrainBiomeId,
} from '../src/sim/terrain';
import {
  createEmptyBoardingState,
} from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';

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

function checkShaderHygiene(label: string, src: string): void {
  // Check zero dead uniforms within the same shader unit.
  const uniformRegex = /\buniform\s+\w+\s+(\w+)\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = uniformRegex.exec(src)) !== null) {
    const name = m[1];
    const refs = src.match(new RegExp(`\\b${name}\\b`, 'g')) ?? [];
    expect(refs.length, `${label}: uniform ${name} must be referenced`).toBeGreaterThanOrEqual(2);
  }

  // Check numeric smoothstep(a, b, ...) never inverts edge0 >= edge1.
  const smoothRegex = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
  while ((m = smoothRegex.exec(src)) !== null) {
    const e0 = Number(m[1]);
    const e1 = Number(m[2]);
    expect(e0, `${label}: smoothstep(${e0}, ${e1}, ...) inverted`).toBeLessThan(e1);
  }

  // Guard against common GLSL ES reserved identifier declarations.
  const reservedDecl = /\b(?:attribute|uniform|varying|float|int|vec2|vec3|vec4)\s+(input|output|flat|smooth|sample|filter|patch|active|fixed)\b/;
  expect(reservedDecl.test(src), `${label}: GLSL reserved identifier`).toBe(false);
}

function makeWorldFixtures(biome: TerrainBiomeId) {
  const terrain = new TerrainField(getTerrainPreset(biome));
  const climate = getClimatePreset(getClimateIdForBiome(biome));
  return { terrain, climate };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('livingEcosystems', () => {
  it('passes static GLSL hygiene checks (zero dead uniforms, inverted smoothstep, or reserved words)', () => {
    const shaders: ReadonlyArray<[string, string]> = [
      ['ECO_FLOCK_VERT', ECO_FLOCK_VERT],
      ['ECO_FLOCK_FRAG', ECO_FLOCK_FRAG],
      ['ECO_MARINE_VERT', ECO_MARINE_VERT],
      ['ECO_MARINE_FRAG', ECO_MARINE_FRAG],
      ['ECO_FLORA_VERT', ECO_FLORA_VERT],
      ['ECO_FLORA_FRAG', ECO_FLORA_FRAG],
      ['ECO_DRIFT_VERT', ECO_DRIFT_VERT],
      ['ECO_DRIFT_FRAG', ECO_DRIFT_FRAG],
    ];
    for (const [label, src] of shaders) {
      checkShaderHygiene(label, src);
    }
  });

  it('fixes backwards motion, inward banking, and uses evalAerialVolumetricFog in all ecosystem shaders', () => {
    expect(ECO_FLOCK_VERT).toContain('speed < 0.0 ? -1.0 : 1.0');
    expect(ECO_FLOCK_VERT).toMatch(/forwardDir\s*=.*dirSign/);
    expect(ECO_FLOCK_VERT).toMatch(/bankAngle\s*=.*dirSign/);
    expect(ECO_MARINE_VERT).toContain('speed < 0.0 ? -1.0 : 1.0');
    expect(ECO_MARINE_VERT).toMatch(/tangentDir\s*=.*dirSign/);
    for (const [label, frag] of [
      ['ECO_FLOCK_FRAG', ECO_FLOCK_FRAG],
      ['ECO_MARINE_FRAG', ECO_MARINE_FRAG],
      ['ECO_FLORA_FRAG', ECO_FLORA_FRAG],
      ['ECO_DRIFT_FRAG', ECO_DRIFT_FRAG],
    ] as const) {
      expect(frag, `${label} must route through evalAerialVolumetricFog`).toContain(
        'evalAerialVolumetricFog('
      );
    }
  });

  it('renders dark-indigo anatomical marine silhouettes without cyan rims and keeps 0/18 Pelagia pods under swells with clear heroPod sightlines', () => {
    // No bright cyan lagoonRim or additive edgeRim halo
    expect(ECO_MARINE_FRAG).not.toContain('lagoonRim');
    expect(ECO_MARINE_FRAG).not.toContain('edgeRim');
    expect(ECO_MARINE_FRAG).toContain('innerCaustic * sunPen * 0.08');
    expect(ECO_MARINE_FRAG).toContain('tailW = 0.022');
    expect(ECO_MARINE_FRAG).toContain('float lobeT = clamp((f - 0.38) / 0.20');
    expect(ECO_MARINE_VERT).toContain('aSwellScale > 0.005 ? 0.32 : 0.24');

    const { terrain, climate } = makeWorldFixtures('saturnia_spires');
    const eco = createLivingEcosystems({ biome: 'saturnia_spires', terrain, climate });
    try {
      expect(eco.counts.marine).toBe(18);
      const geo = eco.marineMesh!.geometry;
      // 4x6 marine quad => 5 * 7 = 35 vertices
      expect(geo.getAttribute('position').count).toBe(35);
      const aSwim = geo.getAttribute('aSwim') as THREE.BufferAttribute;
      const aKin = geo.getAttribute('aSwimKin') as THREE.BufferAttribute;
      const aSwell = geo.getAttribute('aSwellScale') as THREE.BufferAttribute;

      // Verify all 6 heroPod lagoon lanes sit in the sunlit open lagoon with depth >= 6m and unobstructed sightlines
      const cam = { x: 96.5, y: 87.5, z: -45.8 };
      const dashCam = { x: 128.4, y: 84.49, z: -222.04 };
      let downrangeAboveDash = 0;
      for (let i = 0; i < 6; i++) {
        const cx = aSwim.getX(i);
        const cz = aSwim.getZ(i);
        expect(cx, `heroPod[${i}] x in sunlit lagoon`).toBeGreaterThanOrEqual(80);
        expect(cx, `heroPod[${i}] x in sunlit lagoon`).toBeLessThanOrEqual(175);
        expect(cz, `heroPod[${i}] z downrange`).toBeGreaterThanOrEqual(-435);
        expect(cz, `heroPod[${i}] z downrange`).toBeLessThanOrEqual(-295);
        const wY = terrain.waterHeightAt(cx, cz);
        const depth = wY - terrain.heightAt(cx, cz);
        expect(depth, `heroPod[${i}] depth`).toBeGreaterThanOrEqual(6);
        const elevDeg =
          (Math.atan2(wY - dashCam.y, Math.hypot(cx - dashCam.x, cz - dashCam.z)) * 180) / Math.PI;
        if (elevDeg >= -18.0 && elevDeg <= -8.0) {
          downrangeAboveDash++;
        }
        for (const [label, c] of [
          ['cockpit', cam],
          ['dash', dashCam],
        ] as const) {
          const dx = cx - c.x;
          const dy = wY - c.y;
          const dz = cz - c.z;
          for (let step = 1; step < 20; step++) {
            const t = step / 20;
            expect(
              terrain.heightAt(c.x + dx * t, c.z + dz * t),
              `heroPod[${i}] ${label} sightline clear at t=${t.toFixed(2)}`
            ).toBeLessThan(c.y + dy * t);
          }
        }
      }
      expect(downrangeAboveDash, 'downrange heroPod entries above -18 deg dash cutoff').toBeGreaterThanOrEqual(5);

      // Verify 0/18 pods dip below depthWrite ocean swells across full body corners & wave timestamps
      const g = oceanGravity(terrain);
      const dom = SWELLS[0];
      const pktW = dom.length * 7;
      const pktRate = (Math.PI * 2) / pktW;
      const pktOff = 0.16 * pktW;
      const evalLift = (px: number, pz: number, t: number, sw: number) => {
        if (sw <= 0.005) return 0;
        const wt = t + SWELL_EPOCH;
        const groupSpd = Math.sqrt(g * dom.length * 0.15915494) * dom.speed * 0.5;
        const pktPhase = pktRate * (px * dom.dx + pz * dom.dz - pktOff - groupSpd * wt);
        const u = Math.max(0, Math.min(1, (-Math.cos(pktPhase) + 0.35) / 1.2));
        const pkt = u * u * (3 - 2 * u);
        let dispY = 0;
        for (const w of SWELLS) {
          const kw = (Math.PI * 2) / w.length;
          const om = Math.sqrt(g * kw) * w.speed;
          const dirX = w.dx !== 0 ? w.dx : 0.72;
          const dirZ = w.dx !== 0 ? w.dz : 0.69;
          const amp = w.dx !== 0 ? sw : sw * 0.45;
          dispY += (w.steep / kw) * amp * pkt * Math.sin(kw * (px * dirX + pz * dirZ) - om * wt);
        }
        return dispY;
      };

      let clippedPods = 0;
      for (let i = 0; i < aSwim.count; i++) {
        const cx = aSwim.getX(i);
        const baseY = aSwim.getY(i);
        const cz = aSwim.getZ(i);
        const rx = aSwim.getW(i);
        const rz = rx * 0.78;
        const sc = aKin.getZ(i);
        const sw = aSwell.getX(i);
        const clearance = sw > 0.005 ? 0.32 : 0.24;
        let clipped = false;
        for (let t = 0; t <= 40 && !clipped; t += 5) {
          for (let sIdx = 0; sIdx < 16 && !clipped; sIdx++) {
            const ang = (sIdx / 16) * Math.PI * 2;
            const cosA = Math.cos(ang);
            const sinA = Math.sin(ang);
            const ox = cx + cosA * rx;
            const oz = cz + sinA * rz;
            const tx = -sinA * rx;
            const tz = cosA * rz;
            const inv = 1 / Math.hypot(tx, tz);
            const fX = tx * inv;
            const fZ = tz * inv;
            const sX = -fZ;
            const sZ = fX;
            for (const lx of [-0.5, 0, 0.5]) {
              for (const lz of [-0.5, 0, 0.5]) {
                const px = ox + sX * lx * sc + fX * lz * sc;
                const pz = oz + sZ * lx * sc + fZ * lz * sc;
                const surfH = surfaceAt(terrain, px, pz, t).height;
                const marineY = baseY + evalLift(px, pz, t, sw) + clearance;
                if (marineY < surfH) {
                  clipped = true;
                  break;
                }
              }
              if (clipped) break;
            }
          }
        }
        if (clipped) clippedPods++;
      }
      expect(clippedPods).toBe(0);
    } finally {
      eco.dispose();
    }
  });

  it('builds <= 6 instanced drawables across all 8 biomes with marine silhouettes on Pelagia/Gaia, parkour flora coverage, and zero REFLECTION_LAYER flags', () => {
    const reflProbe = new THREE.Layers();
    reflProbe.set(REFLECTION_LAYER);

    for (const biome of ALL_BIOMES) {
      const { terrain, climate } = makeWorldFixtures(biome);
      const eco = createLivingEcosystems({ biome, terrain, climate });
      try {
        expect(eco.drawableCount, `${biome} drawableCount`).toBeGreaterThan(0);
        expect(eco.drawableCount, `${biome} <= ECOSYSTEM_MAX_DRAWABLES`).toBeLessThanOrEqual(
          ECOSYSTEM_MAX_DRAWABLES
        );
        expect(eco.getDrawableCount()).toBe(eco.drawableCount);
        expect(eco.thermalCues.length).toBe(3);
        expect(eco.counts.birds).toBe(36);
        if (biome === 'obsidian_caldera') {
          expect(eco.counts.flora, 'obsidian_caldera zero flora on volcanic obsidian').toBe(0);
          expect(eco.floraMesh).toBeNull();
        } else {
          expect(eco.counts.flora).toBeGreaterThan(0);
        }
        expect(eco.counts.driftShafts).toBeGreaterThan(0);

        if (biome === 'saturnia_spires') {
          // >= 90% of target 120 tufts even on steep sea-stack archipelago
          expect(eco.counts.flora, 'saturnia_spires >= 90% target flora').toBeGreaterThanOrEqual(108);
          expect(eco.counts.marine, `${biome} marine silhouettes`).toBeGreaterThan(0);
          expect(eco.marineMesh).not.toBeNull();
          expect(eco.marineMesh!.renderOrder).toBe(2);
          const aFlora = eco.floraMesh!.geometry.getAttribute('aFlora') as THREE.BufferAttribute;
          let nearParkour = 0;
          for (let i = 0; i < aFlora.count; i++) {
            const dx = aFlora.getX(i) - 388;
            const dz = aFlora.getZ(i) + 385;
            if (Math.hypot(dx, dz) < 160) nearParkour++;
          }
          expect(nearParkour, 'Pelagia parkour flora coverage').toBeGreaterThan(0);
        }
        if (biome === 'calypso_canyon') {
          expect(eco.counts.marine, `${biome} marine silhouettes`).toBeGreaterThan(0);
          expect(eco.marineMesh).not.toBeNull();
        }
        if (biome === 'hyperion_trench' || biome === 'orrery_lab') {
          const roots = eco.floraMesh!.geometry.getAttribute('aFlora');
          for (let i = 0; i < roots.count; i++) {
            expect(terrain.saltPlayaMaskAt(roots.getX(i), roots.getZ(i))).toBeLessThanOrEqual(0.181);
          }
        }
        if (biome === 'hyperion_trench' || biome === 'obsidian_caldera' || biome === 'aurelia_mesa') {
          expect(eco.counts.marine, `${biome} dry marine count`).toBe(0);
          expect(eco.marineMesh).toBeNull();
        }

        let meshCount = 0;
        eco.group.traverse((child) => {
          if (child instanceof THREE.Mesh || child instanceof THREE.InstancedMesh) {
            meshCount++;
            expect(child).toBeInstanceOf(THREE.InstancedMesh);
            expect(child.castShadow).toBe(false);
            expect(child.receiveShadow).toBe(false);
            expect(child.layers.test(reflProbe), `${biome} ${child.name} off REFLECTION_LAYER`).toBe(
              false
            );
          }
        });
        expect(meshCount).toBe(eco.drawableCount);
      } finally {
        eco.dispose();
      }
    }
  });

  it('covers Pelagia’s lower bank with low fans while leaving the launch and runway open', () => {
    const biome = 'saturnia_spires';
    const { terrain, climate } = makeWorldFixtures(biome);
    const docks = getWorldLandingDocks(biome, terrain, climate);
    const { pieces: parkourPieces, startPos } = getBiomeRoute(terrain)!;
    const eco = createLivingEcosystems({ biome, terrain, climate, docks, parkourPieces });
    try {
      const geo = eco.floraMesh!.geometry;
      const roots = geo.getAttribute('aFlora');
      const pos = geo.getAttribute('position');
      expect(roots.count * pos.count / 3).toBeLessThanOrEqual(214 * 16);

      // A common taper lets the shader interpolate a leaf continuously
      // across the two triangles even when the individual fans vary in size.
      const span = (a: number, b: number) =>
        Math.hypot(pos.getX(a) - pos.getX(b), pos.getZ(a) - pos.getZ(b));
      const taper = span(2, 4) / span(0, 1);
      expect(taper).toBeGreaterThan(1);
      for (let i = 0; i < pos.count; i += 6) {
        expect(span(i + 2, i + 4) / span(i, i + 1)).toBeCloseTo(taper, 5);
        expect(pos.getY(i + 2)).toBe(pos.getY(i + 4));
      }
      const decks = [
        ...docks.map(d => ({ x: d.pos.x, z: d.pos.z, w: d.widthM, l: d.lengthM, yaw: d.yawRad })),
        ...parkourPieces.map(p => ({ x: p.x, z: p.z, w: p.width, l: p.depth, yaw: p.yaw })),
      ];
      const bank = [0, 53];
      let low = 0, clearance = Infinity;
      for (let i = 0; i < roots.count; i++) {
        const x = roots.getX(i), z = roots.getZ(i);
        for (const d of decks) {
          const dx = x - d.x, dz = z - d.z;
          const c = Math.cos(d.yaw), s = Math.sin(d.yaw);
          const across = Math.abs(c * dx - s * dz) - d.w / 2;
          const along = Math.abs(s * dx + c * dz) - d.l / 2;
          clearance = Math.min(clearance, Math.max(across, along) / roots.getW(i));
        }
        const ahead = startPos.z - z;
        if (ahead < 0 || ahead > 53 || x < startPos.x || x > startPos.x + 10) continue;
        bank.push(ahead);
        if (roots.getY(i) < climate.waterLevel + 3) low++;
      }
      expect(clearance, 'room for the leaves to lean and sway').toBeGreaterThan(2);
      expect(low).toBeGreaterThanOrEqual(12);
      bank.sort((a, b) => a - b);
      expect(Math.max(...bank.slice(1).map((v, i) => v - bank[i]))).toBeLessThan(10);
    } finally {
      eco.dispose();
    }
  });

  it('seats foliage on both terrain triangles before any visible indices are selected', () => {
    const biome = 'aurelia_mesa';
    const { terrain, climate } = makeWorldFixtures(biome);
    const eco = createLivingEcosystems({ biome, terrain, climate });
    const grid = new THREE.BufferGeometry();
    grid.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 1, 0,  8, 3, 0,
      0, 2, 4,  8, 6, 4,
    ], 3));
    grid.setAttribute('aSunVis', new THREE.Float32BufferAttribute([1, 0.5, 0.5, 0], 1));
    grid.setIndex([]);
    try {
      const mesh = eco.floraMesh!;
      const roots = mesh.geometry.getAttribute('aFlora');
      const slope = mesh.geometry.getAttribute('aSlope');
      const untouchedY = roots.getY(2);
      roots.setXYZ(0, 2, 10, 1);
      roots.setXYZ(1, 6, 10, 3);
      roots.setX(2, -5);
      eco.setGroundGeometry(grid);
      for (const [i, y, dx, dz] of [[0, 1.75, 0.25, 0.25], [1, 4.25, 0.5, 0.75]]) {
        expect(roots.getY(i)).toBeCloseTo(y - 0.032, 5);
        expect(mesh.instanceMatrix.array[16 * i + 13]).toBe(roots.getY(i));
        expect(slope.getX(i)).toBeCloseTo(dx, 6);
        expect(slope.getY(i)).toBeCloseTo(dz, 6);
        expect(slope.getZ(i)).toBeCloseTo(i === 0 ? 0.75 : 0.25, 6);
      }
      expect(roots.getY(2)).toBe(untouchedY);
      expect(mesh.geometry.getAttribute('aSprig').count).toBe(mesh.geometry.getAttribute('position').count);
      expect(grid.index!.count).toBe(0);
    } finally {
      eco.dispose();
      grid.dispose();
    }
  });

  it('toggles visibility/micro-detail culling, updates uniforms safely, and dims drift in Pure Flow', () => {
    const { terrain, climate } = makeWorldFixtures('saturnia_spires');
    const eco = createLivingEcosystems({ biome: 'saturnia_spires', terrain, climate });
    try {
      expect(eco.group.visible).toBe(true);
      expect(eco.flockMesh?.visible).toBe(true);
      expect(eco.marineMesh?.visible).toBe(true);
      expect(eco.floraMesh?.visible).toBe(true);
      expect(eco.driftShaftsMesh?.visible).toBe(true);

      // Micro-detail cull hides flora + weather drift shafts while keeping flocks & marine cues.
      eco.setMicroDetailVisible(false);
      expect(eco.group.visible).toBe(true);
      expect(eco.flockMesh?.visible).toBe(true);
      expect(eco.marineMesh?.visible).toBe(true);
      expect(eco.floraMesh?.visible).toBe(false);
      expect(eco.driftShaftsMesh?.visible).toBe(false);

      eco.setMicroDetailVisible(true);
      expect(eco.floraMesh?.visible).toBe(true);
      expect(eco.driftShaftsMesh?.visible).toBe(true);

      // Full visibility toggle hides entire ecosystem group.
      eco.setVisible(false);
      expect(eco.group.visible).toBe(false);
      eco.setVisible(true);
      expect(eco.group.visible).toBe(true);

      // Update uniforms cleanly (including NaN resilience) and verify Pure Flow dim.
      eco.update(0.016, 4.25, 10, 30, -90, 6, 2, 0.8);
      eco.update(NaN, NaN, NaN, NaN, NaN, NaN, NaN, NaN);
      const driftMat = eco.driftShaftsMesh?.material as THREE.ShaderMaterial;
      expect(Number.isFinite(driftMat.uniforms.uEcoTime.value)).toBe(true);
      expect(driftMat.uniforms.uPureFlowDim.value).toBe(1.0);
      eco.setPureFlow(true);
      expect(driftMat.uniforms.uPureFlowDim.value).toBeLessThan(0.5);
      eco.setPureFlow(false);
      expect(driftMat.uniforms.uPureFlowDim.value).toBe(1.0);
    } finally {
      eco.dispose();
    }
  });

  it('disposes every owned InstancedMesh strictly once (idempotent dispose)', () => {
    const { terrain, climate } = makeWorldFixtures('calypso_canyon');
    const eco = createLivingEcosystems({ biome: 'calypso_canyon', terrain, climate });
    const owned: THREE.InstancedMesh[] = [];
    eco.group.traverse((child) => {
      if (child instanceof THREE.InstancedMesh) owned.push(child);
    });
    expect(owned.length).toBe(eco.drawableCount);

    const disposeCounts = new Map<THREE.InstancedMesh, number>();
    const origDispose = THREE.InstancedMesh.prototype.dispose;
    vi.spyOn(THREE.InstancedMesh.prototype, 'dispose').mockImplementation(function (
      this: THREE.InstancedMesh
    ) {
      disposeCounts.set(this, (disposeCounts.get(this) ?? 0) + 1);
      return origDispose.call(this);
    });

    eco.dispose();
    eco.dispose();
    expect(eco.isDisposed()).toBe(true);
    expect(eco.getDrawableCount()).toBe(0);
    for (const m of owned) {
      expect(disposeCounts.get(m)).toBe(1);
    }
  });
});

describe('speederScene D6/D11/D3 integration', () => {
  it('mounts parkour, footprints, and ecosystems off REFLECTION_LAYER, culls >220m AGL, preserves children[2], and avoids duplicate dispose', () => {
    expect(MICRO_DETAIL_CULL_AGL_M).toBe(ECOSYSTEM_CULL_AGL_M);
    const disposedCounts = new Map<THREE.InstancedMesh, number>();
    const origDispose = THREE.InstancedMesh.prototype.dispose;
    vi.spyOn(THREE.InstancedMesh.prototype, 'dispose').mockImplementation(function (
      this: THREE.InstancedMesh
    ) {
      disposedCounts.set(this, (disposedCounts.get(this) ?? 0) + 1);
      return origDispose.call(this);
    });

    const scene = createSpeederScene();
    const reflProbe = new THREE.Layers();
    reflProbe.set(REFLECTION_LAYER);

    try {
      // Preserve existing root child indexing expected by regression tests.
      expect(scene.root.children[0]?.name).toBe('speeder_biome_env');
      expect(scene.root.children[2]?.name).toBe('windsurf-speeder');

      const calypso = makeWorldFixtures('calypso_canyon');
      scene.syncWorld('calypso_canyon', calypso.terrain, calypso.climate, []);

      const parkour = scene.getParkourMeshes();
      const footprints = scene.getFootprintDecals();
      const eco = scene.getLivingEcosystems();
      expect(parkour).not.toBeNull();
      expect(parkour!.getDrawableCount()).toBeGreaterThan(0);
      expect(eco).not.toBeNull();
      expect(eco!.getDrawableCount()).toBeLessThanOrEqual(ECOSYSTEM_MAX_DRAWABLES);

      // Every micro-detail mesh inside speeder_biome_env stays strictly off REFLECTION_LAYER.
      scene.root.children[0].traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
          expect(obj.layers.test(reflProbe), `${obj.name} must stay off REFLECTION_LAYER`).toBe(
            false
          );
        }
      });

      // Footprint stamping & Pure Flow propagation.
      const slot = scene.stampFootprint({
        x: 12,
        y: 2,
        z: -40,
        headingRad: 0.4,
        surface: 'sand',
        wetStep: true,
      });
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(footprints.getActiveCount()).toBe(1);

      scene.setPureFlow(true);
      expect(parkour!.pureFlowEnabled).toBe(true);
      const driftMat = eco!.driftShaftsMesh?.material as THREE.ShaderMaterial;
      expect(driftMat.uniforms.uPureFlowDim.value).toBeLessThan(0.5);

      // Auto-cull at aircraft AGL > 220m, restore at <= 220m.
      const hb = createHoverboardState(vec3(0, 0, 0), 0);
      const ws = createWindsurfState(vec3(0, 0, 0), 0);
      const camOut: SpeederSceneCameraOut = {
        active: false,
        pos: vec3(0, 0, 0),
        lookAt: vec3(0, 0, 0),
        fovDeg: 64,
      };
      const baseParams = {
        mode: 'aircraft' as const,
        transition: createEmptyBoardingState(),
        hoverboard: hb,
        windsurf: ws,
        hoverDeployAlpha: 0,
        windsurfRigRaiseAlpha: 0,
        tierAccentHex: 0x00f5ff,
        biome: 'calypso_canyon' as const,
        terrain: calypso.terrain,
        climate: calypso.climate,
        docks: [],
        cameraMode: 'chase' as const,
        dt: 0.016,
        simTime: 2.0,
      };

      scene.update({ ...baseParams, aglM: 320 }, camOut);
      expect(camOut.active).toBe(false);
      expect(scene.isMicroDetailVisible()).toBe(false);
      expect(parkour!.group.visible).toBe(false);
      expect(footprints.group.visible).toBe(false);
      expect(eco!.floraMesh?.visible).toBe(false);
      expect(eco!.driftShaftsMesh?.visible).toBe(false);
      expect(eco!.flockMesh?.visible).toBe(true);

      scene.update({ ...baseParams, aglM: 120 }, camOut);
      expect(scene.isMicroDetailVisible()).toBe(true);
      expect(parkour!.group.visible).toBe(true);
      expect(footprints.group.visible).toBe(true);
      expect(eco!.floraMesh?.visible).toBe(true);
      expect(eco!.driftShaftsMesh?.visible).toBe(true);

      // On-foot mode leaves camera inactive and keeps micro detail visible.
      scene.update({ ...baseParams, mode: 'on_foot', aglM: 1.8 }, camOut);
      expect(camOut.active).toBe(false);
      expect(scene.isMicroDetailVisible()).toBe(true);

      // Switch world to verify zero duplicate dispose & cleared footprints.
      const ocean = makeWorldFixtures('saturnia_spires');
      scene.syncWorld('saturnia_spires', ocean.terrain, ocean.climate, []);
      expect(footprints.getActiveCount()).toBe(0);
      expect(scene.getParkourMeshes()?.pureFlowEnabled).toBe(true);
    } finally {
      scene.dispose();
      scene.dispose();
    }

    expect(disposedCounts.size).toBeGreaterThan(0);
    const duplicates = [...disposedCounts.entries()].filter(([, count]) => count > 1);
    expect(duplicates.length).toBe(0);
  });
});
