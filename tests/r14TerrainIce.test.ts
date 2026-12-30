import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { RegionTerrain } from '../src/sim/regionTerrain';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('Round-14 Aurelia cordillera, far Dolomite breakup, and Borealis ice walls', () => {
  it('replaces Aurelia northWall saucer dome with a full-horizon jagged cordillera while keeping outer arches low', () => {
    const aureliaEnc = ENCOUNTERS.find((e) => e.id === 'calibration');
    expect(aureliaEnc).toBeDefined();
    const terrain = new RegionTerrain(aureliaEnc!.terrainConfig);
    terrain.extended = true;

    const northCenter = terrain.heightAt(0, -3100);
    expect(northCenter).toBeGreaterThan(190);
    expect(terrain.heightAt(-300, -3100)).toBeGreaterThan(220);
    expect(terrain.heightAt(900, -3100)).toBeGreaterThan(220);

    let minCrest = Infinity;
    let maxCrest = -Infinity;
    for (let x = -1200; x <= 1200; x += 150) {
      const h = terrain.heightAt(x, -3100);
      expect(Number.isFinite(h)).toBe(true);
      minCrest = Math.min(minCrest, h);
      maxCrest = Math.max(maxCrest, h);
    }
    expect(maxCrest).toBeGreaterThanOrEqual(265);
    expect(maxCrest).toBeLessThanOrEqual(315);
    expect(maxCrest - minCrest).toBeGreaterThan(65);

    // Full-horizon extension (no saucer cutoff dropping |x|>=2000 into a 19m valley; west side frames Castor Pass at -2450)
    expect(terrain.heightAt(2400, -3100)).toBeGreaterThan(110);
    expect(terrain.heightAt(3600, -3100)).toBeGreaterThan(140);
    expect(terrain.heightAt(-3600, -3100)).toBeGreaterThan(140);
    expect(terrain.heightAt(-4800, -3100)).toBeGreaterThan(140);

    // Outer northern arches remain low on the glacial floor / Castor Pass
    const lms = terrain.placeLandmarksForBiome();
    const archN = lms.find((l) => l.id === 'aurelia_ice_arch_outer_n');
    const archNw = lms.find((l) => l.id === 'aurelia_ice_arch_outer_nw');
    expect(archN).toBeDefined();
    expect(archNw).toBeDefined();
    expect(terrain.heightAt(archN!.pos.x, archN!.pos.z)).toBeLessThan(30);
    expect(terrain.heightAt(archNw!.pos.x, archNw!.pos.z)).toBeLessThan(35);

    // Full-horizon sweep remains finite
    for (let x = -5200; x <= 5200; x += 400) {
      const h = terrain.heightAt(x, -3100);
      expect(Number.isFinite(h)).toBe(true);
    }
    const windBellY = terrain.heightAt(680, -2960);
    expect(windBellY).toBeGreaterThan(150);
    expect(windBellY).toBeLessThan(210);
  });

  it('preserves far-range Dolomite strata & couloir breakup beyond 3400m and strengthens cloud lookdown breakup', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');

    expect(envSrc).toContain('float farMacroW = mix(0.55, 1.0, farAlpineLodW);');
    expect(envSrc).toContain('triplanarCrag(couloirP, triW, 0.032)');
    expect(envSrc).toContain('triplanarFbm(alpTiltP * vec3(0.28, 0.42, 0.30), triW, 0.032)');
    expect(envSrc).toContain('triplanarCrag(vec3(alpTiltP.x * 0.46, alpTiltP.y * 1.48, alpTiltP.z * 0.46), triW, 0.048)');
    expect(envSrc).toContain('float cirqueSnowShift = (fBroad - 0.5) * mix(48.0, 2.0, polarSnowShift);');
    expect(envSrc).toContain(
      'float summitRockRib = smoothstep(mix(0.17, 0.22, polarSnowShift), mix(0.31, 0.48, polarSnowShift), rawSlope + (alpCragSharp - 0.48) * 0.18);'
    );
    expect(envSrc).toContain('float farExposedShelf =');
    expect(envSrc).toContain('scouredSlopeSnow *= 1.0 - farScourCut * 0.58;');

    const topDownMatches =
      envSrc.match(/float\s+topDownView\s*=\s*smoothstep\(0\.02,\s*0\.28,\s*V\.y\);/g) ?? [];
    expect(topDownMatches.length).toBe(2);
    expect(envSrc).not.toContain('smoothstep(0.06, 0.42, V.y)');
  });

  it('uses shear-free triplanarIceFacet and excludes sheared rock crag normals from Borealis glacial walls', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');

    const helperMatch = envSrc.match(/float\s+triplanarIceFacet\s*\([\s\S]*?\n\s{6}\}/);
    expect(helperMatch).not.toBeNull();
    const helperBody = helperMatch![0];
    expect(helperBody).toContain('fbm2Fast');
    expect(helperBody).toContain('- 0.5) * 2.0');
    expect(helperBody).not.toContain('wp.x * sc * 0.35');
    expect(helperBody).not.toContain('wp.z * sc * 0.35');
    expect(helperBody).not.toContain('ridgedNoise2');

    // inIceBand block uses triplanarIceFacet, zero triplanarCrag
    const iceBandMatch = envSrc.match(/if\s*\(inIceBand\)\s*\{[\s\S]*?float\s+iceBands\s*=/);
    expect(iceBandMatch).not.toBeNull();
    expect(iceBandMatch![0]).toContain('triplanarIceFacet(icePos, triW, 0.12)');
    expect(iceBandMatch![0]).toContain('triplanarIceFacet(icePosB, triW, 0.24)');
    expect(iceBandMatch![0]).not.toContain('triplanarCrag');

    // icebergWallMask normal perturbation block uses triplanarIceFacet, zero triplanarCrag
    const iceNormMatch = envSrc.match(/if\s*\(icebergWallMask\s*>\s*0\.08\s*&&\s*midLodW\s*>\s*0\.01\)\s*\{[\s\S]*?\n\s{8}\}/);
    expect(iceNormMatch).not.toBeNull();
    expect(iceNormMatch![0]).toContain('triplanarIceFacet(icePos, triW, 0.14)');
    expect(iceNormMatch![0]).not.toContain('triplanarCrag');

    // cragBase & alpMicroScale masked out by rockCragMask = 1.0 - icebergWallMask
    expect(envSrc).toContain('float rockCragMask = 1.0 - icebergWallMask;');
    expect(envSrc).toContain('cragUp = (triplanarCrag(vWorldPos + vec3(0.0, eps, 0.0), triW, 0.16) - cragBase) * rockCragMask;');
    expect(envSrc).toContain('cragSideX = (triplanarCrag(vWorldPos + vec3(eps, 0.0, 0.0), triW, 0.16) - cragBase) * rockCragMask;');
    expect(envSrc).toContain('cragSideZ = (triplanarCrag(vWorldPos + vec3(0.0, 0.0, eps), triW, 0.16) - cragBase) * rockCragMask;');
    expect(envSrc).toContain(
      'float alpMicroScale = wAlpine * cliffWeight * (1.0 - alpSnowMask * 0.65) * rockCragMask * 0.75 * microLodW;'
    );

    // R14.1 anti-striping guards on steep Borealis walls & tabular icebergs
    expect(envSrc).toContain('sasSlopeMask');
    expect(envSrc).toContain('xzCliffDamp');
    expect(envSrc).toContain('iceGrazingDamp');
    expect(envSrc).toContain('polarRockReliefScale');
    expect(envSrc).toContain('smoothstep(0.54, 0.72, iceTopAlign)');
    const iceWarpMatch = envSrc.match(/vec3\s+iceWarp\s*=\s*[^;]+;/);
    expect(iceWarpMatch).not.toBeNull();
    expect(iceWarpMatch![0]).not.toContain('fFine');
  });

  it('maintains GLSL hygiene in environmentBuilders.ts', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');
    expect(envSrc).not.toMatch(/#if(?:def)?\s+(?:defined\s*\(\s*)?NUM_[A-Z_]*LIGHTS/);

    // Check literal smoothstep(lo, hi, ...) pairs have lo < hi
    const ssRegex = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    let m: RegExpExecArray | null;
    while ((m = ssRegex.exec(envSrc)) !== null) {
      const lo = Number(m[1]);
      const hi = Number(m[2]);
      expect(lo, `smoothstep(${lo}, ${hi}, ...) must be ascending`).toBeLessThan(hi);
    }

    // Check balanced #if / #endif directives across GLSL blocks
    const ifMatches = envSrc.match(/^\s*#if(?:def|ndef)?\b/gm) ?? [];
    const endifMatches = envSrc.match(/^\s*#endif\b/gm) ?? [];
    expect(ifMatches.length).toBe(endifMatches.length);
  });
});
