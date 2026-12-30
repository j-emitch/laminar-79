import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WATER_SEGMENTS } from '../src/render/environmentBuilders';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function extractGlslBlock(tsSrc: string, anchor: string): string {
  const idx = tsSrc.indexOf(anchor);
  expect(idx, `Missing GLSL anchor: ${anchor}`).toBeGreaterThan(-1);
  const start = tsSrc.lastIndexOf('`', idx);
  const end = tsSrc.indexOf('`', idx);
  expect(start, `Missing template start for: ${anchor}`).toBeGreaterThan(-1);
  expect(end, `Missing template end for: ${anchor}`).toBeGreaterThan(start);
  return tsSrc.slice(start + 1, end);
}

function extractAllGlslBlocks(tsSrc: string): string[] {
  const blocks: string[] = [];
  const glslMarker = /\b(?:gl_FragColor|gl_Position|gl_FragDepth)\b|#include\s*<|void\s+main\s*\(\s*\)/;
  const templateRegex = /`([\s\S]*?)`/g;
  let m: RegExpExecArray | null;
  while ((m = templateRegex.exec(tsSrc)) !== null) {
    if (glslMarker.test(m[1])) blocks.push(m[1]);
  }
  return blocks;
}

function assertGlslHygiene(label: string, tsSrc: string, fragBlocks: string[]): void {
  expect(tsSrc, `${label}: NUM_*_LIGHTS hazard`).not.toMatch(
    /#if(?:def)?\s+(?:defined\s*\(\s*)?NUM_[A-Z0-9_]*LIGHTS/
  );
  expect(tsSrc, `${label}: defined(NUM_*_LIGHTS) hazard`).not.toMatch(
    /defined\s*\(\s*NUM_[A-Z0-9_]*LIGHTS\s*\)/
  );

  const glslBlocks = extractAllGlslBlocks(tsSrc);
  expect(glslBlocks.length, `${label}: expected embedded GLSL blocks`).toBeGreaterThan(0);

  const ssRegex = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
  for (const rawBlock of glslBlocks) {
    const clean = stripGlslComments(rawBlock);
    ssRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ssRegex.exec(clean)) !== null) {
      const lo = Number(m[1]);
      const hi = Number(m[2]);
      expect(lo, `${label}: GLSL smoothstep(${lo}, ${hi}, ...) must be ascending`).toBeLessThan(hi);
    }
  }

  const ifMatches = tsSrc.match(/^\s*#if(?:def|ndef)?\b/gm) ?? [];
  const endifMatches = tsSrc.match(/^\s*#endif\b/gm) ?? [];
  expect(ifMatches.length, `${label}: balanced #if/#endif`).toBe(endifMatches.length);

  // Check zero dead uniforms and zero GLSL reserved-word variable declarations inside fragment shaders
  const reservedDecl =
    /\b(?:float|vec2|vec3|vec4|int|ivec2|ivec3|ivec4|bool|mat2|mat3|mat4)\s+(sample|filter|flat|centroid|input|output|patch|active|sizeof|cast|namespace|using|union|typedef|enum|template|class|this|public|private|interface|half|fixed|superp)\b/g;

  for (const rawBlock of fragBlocks) {
    const clean = stripGlslComments(rawBlock);
    const reservedHits = clean.match(reservedDecl) ?? [];
    expect(reservedHits, `${label}: reserved GLSL word declarations`).toEqual([]);

    const uniformRegex = /^\s*uniform\s+\w+\s+(\w+)(?:\s*\[[^\]]+\])?\s*;/gm;
    let um: RegExpExecArray | null;
    while ((um = uniformRegex.exec(clean)) !== null) {
      const uName = um[1];
      const refs = clean.match(new RegExp(`\\b${uName}\\b`, 'g')) ?? [];
      expect(refs.length, `${label}: uniform ${uName} should be referenced`).toBeGreaterThanOrEqual(2);
    }
  }
}

describe('Round-15 Wave 15A environment & landmark D4/D6 polish', () => {
  it('rotates Style 1 KARST BRIDGE close-range triCrag/triFbm octaves with orthonormal mat2(0.8, -0.6, 0.6, 0.8)', () => {
    const landmarksSrc = readSrc('src/render/scenicLandmarks.ts');

    const helperMatch = landmarksSrc.match(/float\s+triCragRot\s*\([\s\S]*?\n\s{6}\}/);
    expect(helperMatch).not.toBeNull();
    const helperBody = helperMatch![0];
    expect(helperBody).toContain('mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);');
    expect(helperBody).toContain('rot * (wp.xy * sc)');
    expect(helperBody).toContain('rot * (wp.zy * sc)');
    expect(helperBody).toContain('rot * (wp.xz * sc)');

    // Verify orthonormality numerically
    const [a, b, c, d] = [0.8, -0.6, 0.6, 0.8];
    expect(a * d - b * c).toBeCloseTo(1.0, 6);
    expect(a * a + c * c).toBeCloseTo(1.0, 6);
    expect(b * b + d * d).toBeCloseTo(1.0, 6);
    expect(a * b + c * d).toBeCloseTo(0.0, 6);

    const karstMatch = landmarksSrc.match(/Style 1: KARST BRIDGE[\s\S]*?Style 2: SEA ARCH/);
    expect(karstMatch).not.toBeNull();
    const karstBlock = karstMatch![0];
    expect(karstBlock).toContain('mat2 karstRot = mat2(0.8, -0.6, 0.6, 0.8);');
    expect(karstBlock).toContain('closeFracA = triCragRot(vWorldPos, triW, 0.58);');
    expect(karstBlock).toContain('closeFracB = triFbm(karstRotP + vec3(7.3, -4.1, 11.7), triW, 1.24);');
  });

  it('adds rotated 2-octave close-range (< 150m) fracture micro-detail & normal relief to Style 3 DESERT ARCH', () => {
    const landmarksSrc = readSrc('src/render/scenicLandmarks.ts');
    const desertMatch = landmarksSrc.match(/Style 3: DESERT ARCH[\s\S]*?Style 4: VOLCANO VENT/);
    expect(desertMatch).not.toBeNull();
    const desertBlock = desertMatch![0];

    expect(desertBlock).toContain('float sandCloseFade = 1.0 - smoothstep(85.0, 150.0, distToCam);');
    expect(desertBlock).toContain('mat2 sandRot = mat2(0.8, -0.6, 0.6, 0.8);');
    expect(desertBlock).toContain('sandCloseA = triCragRot(sandRotA, triW, 0.56);');
    expect(desertBlock).toContain('sandCloseB = triFbm(sandRotB + vec3(-5.7, 3.4, 9.2), triW, 1.28);');
    expect(desertBlock).toContain('sandCol *= mix(1.0, 0.80 + 0.36 * sandCloseFrac, sandCloseFade * 0.78);');
    expect(desertBlock).toContain('sandCol *= 1.0 - sandCloseCrack * 0.26;');
    expect(desertBlock).toContain('roughness = clamp(0.87 + sandMicroRough, 0.74, 0.96);');
    expect(desertBlock).toContain('(sandCloseFrac - 0.5) * 0.58 * sandCloseFade - sandCloseCrack * 0.28');
    expect(desertBlock).toContain('derivStrength = 0.32 + 0.08 * sandCloseFade;');
  });

  it('adds uniform-control-flow dFdx/dFdy pixel-footprint antialiasing to Sahara dune wind ripples', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');

    const rippleBlockMatch = envSrc.match(/float ripplePhase = 0\.0;[\s\S]*?vec3 sandCrest =/);
    expect(rippleBlockMatch).not.toBeNull();
    const rippleBlock = rippleBlockMatch![0];

    // dFdx/dFdy must sit outside the divergent wDesert branch (after its closing brace)
    const closeBraceIdx = rippleBlock.indexOf('}');
    const derivIdx = rippleBlock.indexOf('float rippleFootprint = length(vec2(dFdx(ripplePhase), dFdy(ripplePhase)));');
    expect(closeBraceIdx).toBeGreaterThan(-1);
    expect(derivIdx).toBeGreaterThan(closeBraceIdx);
    expect(rippleBlock).toContain('float rippleAA = 1.0 - smoothstep(0.85, 2.20, rippleFootprint);');
    expect(rippleBlock).toContain('float rippleAA2 = 1.0 - smoothstep(0.85, 2.20, rippleFootprint * 2.15);');
    expect(rippleBlock).toContain('mix(0.4305, pow(max(0.5 + 0.5 * windRipple, 0.0001), 1.45), rippleAA)');

    // Check cycle mean matches 0.4305 within 0.001
    let sum = 0;
    const samples = 4096;
    for (let i = 0; i < samples; i++) {
      const t = (Math.PI * 2 * i) / samples;
      sum += Math.pow(0.5 + 0.5 * Math.sin(t), 1.45);
    }
    expect(sum / samples).toBeCloseTo(0.4305, 3);

    const gradMatch = envSrc.match(/vec2 sandRippleGrad = vec2\(0\.0\);[\s\S]*?\n\s{8}\}/);
    expect(gradMatch).not.toBeNull();
    expect(gradMatch![0]).toContain('rippleAA > 0.005');
    expect(gradMatch![0]).toContain('cos(ripplePhase) * 0.68 * rippleAA');
    expect(gradMatch![0]).toContain('cos(ripplePhase * 2.15 + fFine * 2.8) * 0.30 * rippleAA2');
  });

  it('raises Borealis polarBlend to 0.96 and softens polar rock normal/strata contrast on upper slopes', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');

    expect(envSrc).toContain('float polarBlend = polarSnowShift * 0.96;');
    expect(envSrc).not.toContain('float polarBlend = polarSnowShift * 0.85;');
    expect(envSrc).toContain('alpCrevice = mix(alpCrevice, smoothstep(0.66, 0.96, polarFacet) * 0.42, polarBlend);');
    expect(envSrc).toContain('float polarStrata = mix(alpStrataB, alpCragSharp, polarSnowShift * 0.85);');
    expect(envSrc).toContain('float polarRockReliefScale = mix(1.0, 0.06, polarSnowShift * (0.72 + 0.28 * alpSnowMask));');
  });

  it('lifts Vulcan obsidianJet diffuse floor and adds dark basalt micro-grain while keeping WATER_SEGMENTS = 224', () => {
    const envSrc = readSrc('src/render/environmentBuilders.ts');

    expect(WATER_SEGMENTS).toBe(224);
    expect(envSrc).toContain('vec3 obsidianJet = vec3(0.045, 0.048, 0.062);');
    expect(envSrc).not.toContain('vec3 obsidianJet = vec3(0.024, 0.026, 0.036);');
    expect(envSrc).toContain('vec3 basaltCrevice = vec3(0.042, 0.048, 0.062);');
    expect(envSrc).toContain('float obsMicroGrain =');
    expect(envSrc).toContain('obsCol *= mix(1.0, 0.86 + 0.30 * obsMicroGrain, 0.35 + 0.65 * obsDistDamp);');
  });

  it('maintains GLSL hygiene (0 inverted smoothsteps, 0 dead uniforms, 0 reserved words, 0 NUM_*_LIGHTS) in both files', () => {
    const landmarksSrc = readSrc('src/render/scenicLandmarks.ts');
    const envSrc = readSrc('src/render/environmentBuilders.ts');

    const archFrag = extractGlslBlock(landmarksSrc, 'Style 3: DESERT ARCH');
    const terrainFrag = extractGlslBlock(envSrc, 'float polarBlend = polarSnowShift * 0.96;');

    assertGlslHygiene('scenicLandmarks.ts', landmarksSrc, [archFrag]);
    assertGlslHygiene('environmentBuilders.ts', envSrc, [terrainFrag]);
  });
});
