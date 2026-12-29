import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { auditGlslMacroBalance } from '../src/pilot/locomotionLab';
import { createPilot3DModel } from '../src/pilot/pilot3dModel';
import {
  buildClimateWeatherParticles,
  buildHyperRealTerrain,
  buildHyperRealWater,
  buildInstancedBiomeProps,
  buildVolumetricCloudDeck,
  buildVolumetricGodRays,
  buildWaterfallsAndMist,
  createAtmosphericSkyDome,
} from '../src/render/environmentBuilders';
import { expeditionSky } from '../src/render/expeditionSky';
import { ReentryPlasmaVisual } from '../src/render/reentryPlasma';
import { buildScenicLandmarksAndLife } from '../src/render/scenicLandmarks';
import {
  PARKOUR_PIECE_KINDS,
  buildParkourMeshes,
} from '../src/render/surface/parkourMeshes';
import { buildWorldInteractionsVisual } from '../src/render/worldInteractionsVisual';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { resolveCoursePiece, type ParkourPieceDef } from '../src/sim/surface/parkourTypes';
import { getTerrainPreset } from '../src/sim/terrain';
import { buildWorldInteractables } from '../src/sim/worldInteractions';

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function stripCommentsForScan(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function makeStandardShaderStub(): {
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

function auditObject3DMaterials(
  label: string,
  root: THREE.Object3D,
  failures: string[],
  counters: { shaderMats: number; onBeforeCompileHooks: number }
): void {
  const seenMats = new Set<THREE.Material>();
  root.traverse((obj) => {
    const rawMat = (obj as { material?: unknown }).material;
    const mats: THREE.Material[] = Array.isArray(rawMat)
      ? rawMat.filter((m): m is THREE.Material => m instanceof THREE.Material)
      : rawMat instanceof THREE.Material
        ? [rawMat]
        : [];
    for (const mat of mats) {
      if (seenMats.has(mat)) continue;
      seenMats.add(mat);

      if (mat instanceof THREE.ShaderMaterial) {
        counters.shaderMats++;
        const vAudit = auditGlslMacroBalance(mat.vertexShader);
        if (!vAudit.valid) {
          failures.push(`${label} [${mat.name || obj.name || 'ShaderMaterial'}] vertex: ${JSON.stringify(vAudit)}`);
        }
        const fAudit = auditGlslMacroBalance(mat.fragmentShader);
        if (!fAudit.valid) {
          failures.push(`${label} [${mat.name || obj.name || 'ShaderMaterial'}] fragment: ${JSON.stringify(fAudit)}`);
        }
      }

      if (
        typeof mat.onBeforeCompile === 'function' &&
        mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ) {
        counters.onBeforeCompileHooks++;
        const stub = makeStandardShaderStub();
        mat.onBeforeCompile(stub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
        const vAudit = auditGlslMacroBalance(stub.vertexShader);
        if (!vAudit.valid) {
          failures.push(`${label} [${mat.name || obj.name || 'onBeforeCompile'}] vertex: ${JSON.stringify(vAudit)}`);
        }
        const fAudit = auditGlslMacroBalance(stub.fragmentShader);
        if (!fAudit.valid) {
          failures.push(`${label} [${mat.name || obj.name || 'onBeforeCompile'}] fragment: ${JSON.stringify(fAudit)}`);
        }
      }
    }
  });
}

describe('Shader Compile & GLSL Macro Audit', () => {
  it('scans all src/**/*.ts files for forbidden defined(NUM_*_LIGHTS) hazards', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const files = collectTsFiles(srcRoot);
    expect(files.length).toBeGreaterThan(20);

    const hits: string[] = [];
    for (const file of files) {
      const text = stripCommentsForScan(fs.readFileSync(file, 'utf8'));
      const match = text.match(/defined\s*\(\s*NUM_[A-Z0-9_]*LIGHTS\s*\)/g);
      if (match) {
        hits.push(`${path.relative(process.cwd(), file)}: ${match.join(', ')}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('audits all src/**/*.ts embedded GLSL shader blocks for balanced #if/#endif macros', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const files = collectTsFiles(srcRoot);
    const glslMarker = /\b(?:gl_FragColor|gl_Position|gl_FragDepth)\b|#include\s*<|void\s+main\s*\(\s*\)/;
    const directiveMarker = /^\s*#\s*(?:if|ifdef|ifndef|endif)\b/m;
    const templateRegex = /`([\s\S]*?)`/g;

    const failures: string[] = [];
    let auditedBlocks = 0;

    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      let m: RegExpExecArray | null;
      templateRegex.lastIndex = 0;
      while ((m = templateRegex.exec(text)) !== null) {
        const block = m[1];
        if (!glslMarker.test(block) || !directiveMarker.test(block)) continue;
        // Skip template snippets that dynamically interpolate shader fragments only when unbalanced
        const audit = auditGlslMacroBalance(block);
        auditedBlocks++;
        if (!audit.valid) {
          const line = text.slice(0, m.index).split('\n').length;
          failures.push(`${path.relative(process.cwd(), file)}:${line} -> ${JSON.stringify(audit)}`);
        }
      }
    }

    expect(auditedBlocks).toBeGreaterThan(5);
    expect(failures).toEqual([]);
  });

  it('invokes live builders and all onBeforeCompile hooks across pilot, world interactions, parkour, sky, plasma, environment, and landmarks', () => {
    const failures: string[] = [];
    const counters = { shaderMats: 0, onBeforeCompileHooks: 0 };
    const disposables: Array<{ dispose(): void }> = [];

    // 1. Pilot3DModel (exercises suit/visor Fresnel rim onBeforeCompile hooks)
    const pilot = createPilot3DModel();
    auditObject3DMaterials('pilot3dModel', pilot.group, failures, counters);
    pilot.dispose();

    // 2. WorldInteractionsVisual (velvet_shear + borealis_fjord for thin ice, grapple cues, beacons, emissives)
    for (const [worldId, biomeId] of [
      ['velvet_shear', 'calypso_canyon'],
      ['borealis_fjord', 'aurora_fjord'],
    ] as const) {
      const terrain = new RegionTerrain(getTerrainPreset(biomeId));
      const reg = buildWorldInteractables(worldId, (x, z) => terrain.heightAt(x, z));
      const wi = buildWorldInteractionsVisual(reg);
      auditObject3DMaterials(`worldInteractionsVisual:${worldId}`, wi.group, failures, counters);
      wi.dispose();
    }

    // 3. ParkourMeshes (every piece kind, exercising thermal plume ShaderMaterial + cue onBeforeCompile hook)
    const pieceDefs: ParkourPieceDef[] = PARKOUR_PIECE_KINDS.map((kind, i) => ({
      id: `audit_${kind}_${i}`,
      kind,
      biomeTag: 'saturnia_spires',
      x: i * 14,
      z: -20 - i * 8,
      yaw: 0,
      width: kind === 'vault_rail' ? 3.2 : kind === 'chimney_pair' ? 2.8 : kind === 'hex_pillar' ? 3.0 : 4.0,
      depth: kind === 'vault_rail' ? 0.24 : kind === 'wall' || kind === 'ice_wall' ? 0.8 : 3.2,
      chimneyGap: kind === 'chimney_pair' ? 1.35 : undefined,
      wallThickness: kind === 'chimney_pair' ? 0.65 : undefined,
    }));
    const resolvedPieces = pieceDefs.map((p) => resolveCoursePiece(p, () => 10));
    const parkour = buildParkourMeshes(resolvedPieces);
    auditObject3DMaterials('parkourMeshes', parkour.group, failures, counters);
    parkour.dispose();

    // 4. ExpeditionSky
    const enc = ENCOUNTERS.find((e) => e.id === 'twin_mirrors') ?? ENCOUNTERS[0];
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      ...enc,
      encounterId: enc.id,
      expedition: true,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
            laminarBoundaryPump: false,
          },
          pos: vec3(0, 600, 0),
          vel: vec3(0, 0, -60),
          autoTrim: true,
        },
      ],
    });
    sim.step({}, FIXED_DT);
    const expSky = expeditionSky(sim);
    auditObject3DMaterials('expeditionSky', expSky.mesh, failures, counters);
    expSky.mesh.geometry.dispose();
    (expSky.mesh.material as THREE.Material).dispose();

    // 5. ReentryPlasmaVisual
    const plasma = new ReentryPlasmaVisual();
    auditObject3DMaterials('reentryPlasma', plasma.root, failures, counters);
    plasma.dispose();

    // 6. EnvironmentBuilders (skyDome, terrain, water, waterfalls, biomeProps, godRays, cloudDeck, weatherParticles)
    const twinTerrain = new RegionTerrain(getTerrainPreset(enc.terrainConfig.biome));
    const skyDome = createAtmosphericSkyDome(enc.climateConfig);
    auditObject3DMaterials('env:skyDome', skyDome.mesh, failures, counters);
    skyDome.dispose?.();

    const tHandle = buildHyperRealTerrain(twinTerrain, enc.climateConfig, disposables);
    auditObject3DMaterials('env:terrain', tHandle.mesh, failures, counters);

    const wHandle = buildHyperRealWater(twinTerrain, enc.climateConfig, disposables);
    if (wHandle) {
      auditObject3DMaterials('env:water', wHandle.mesh, failures, counters);
    }

    const wfHandle = buildWaterfallsAndMist(
      twinTerrain.placeWaterfallsForBiome(),
      twinTerrain,
      enc.climateConfig,
      disposables
    );
    if (wfHandle) {
      auditObject3DMaterials('env:waterfalls', wfHandle.group, failures, counters);
    }

    const propsHandle = buildInstancedBiomeProps(
      twinTerrain,
      enc.climateConfig,
      enc.calibrationRings ?? [],
      disposables
    );
    if (propsHandle) {
      const grp = new THREE.Group();
      for (const m of propsHandle.meshes) grp.add(m);
      auditObject3DMaterials('env:biomeProps', grp, failures, counters);
    }

    const raysHandle = buildVolumetricGodRays(enc.climateConfig, twinTerrain, disposables);
    if (raysHandle) {
      auditObject3DMaterials('env:godRays', raysHandle.mesh, failures, counters);
    }

    const cloudHandle = buildVolumetricCloudDeck(enc.climateConfig, 1979, disposables);
    if (cloudHandle) {
      auditObject3DMaterials('env:cloudDeck', cloudHandle.mesh, failures, counters);
      if (cloudHandle.strataMeshes) {
        for (const sm of cloudHandle.strataMeshes) {
          auditObject3DMaterials('env:cloudStrata', sm, failures, counters);
        }
      }
      if (cloudHandle.godRaysMesh) {
        auditObject3DMaterials('env:cloudGodRays', cloudHandle.godRaysMesh, failures, counters);
      }
    }

    const weatherHandle = buildClimateWeatherParticles(enc.climateConfig, disposables);
    if (weatherHandle) {
      auditObject3DMaterials('env:weatherParticles', weatherHandle.mesh, failures, counters);
    }

    // 7. ScenicLandmarks (twin_mirrors + vulcan_caldera)
    for (const worldId of ['twin_mirrors', 'vulcan_caldera'] as const) {
      const wEnc = ENCOUNTERS.find((e) => e.id === worldId)!;
      const wTerrain = new RegionTerrain(getTerrainPreset(wEnc.terrainConfig.biome));
      const lm = buildScenicLandmarksAndLife(
        wTerrain.placeLandmarksForBiome(),
        wTerrain,
        wEnc.climateConfig,
        disposables
      );
      if (lm) {
        auditObject3DMaterials(`scenicLandmarks:${worldId}`, lm.group, failures, counters);
      }
    }

    for (const d of disposables) d.dispose();

    expect(counters.shaderMats).toBeGreaterThan(10);
    expect(counters.onBeforeCompileHooks).toBeGreaterThanOrEqual(3);
    expect(failures).toEqual([]);
  });
});
