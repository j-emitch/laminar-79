import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  CRAFT_WEATHERING_CACHE_KEY,
  CRAFT_WEATHERING_FRAGMENT_BODY,
  CRAFT_WEATHERING_FRAGMENT_EMISSIVE,
  CRAFT_WEATHERING_FRAGMENT_PARS,
  CRAFT_WEATHERING_VERTEX_BODY,
  CRAFT_WEATHERING_VERTEX_PARS,
  applyCraftWeathering,
  createCraftWeatheringState,
  createCraftWeatheringUniforms,
  resetCraftWeatheringState,
  stepCraftWeatheringState,
  syncCraftWeatheringUniforms,
} from '../src/render/crafts/craftWeathering';

const GLSL_RESERVED_WORDS = [
  'active',
  'input',
  'output',
  'filter',
  'sample',
  'half',
  'fixed',
  'common',
  'partition',
  'asm',
  'class',
  'union',
  'enum',
  'typedef',
  'template',
  'this',
  'packed',
  'goto',
  'switch',
  'default',
  'inline',
  'noinline',
  'public',
  'static',
  'extern',
  'external',
  'interface',
  'long',
  'short',
  'double',
  'unsigned',
  'superp',
  'sizeof',
  'cast',
  'namespace',
  'using',
  'centroid',
  'patch',
  'subroutine',
  'resource',
  'coherent',
  'volatile',
  'restrict',
  'readonly',
  'writeonly',
  'noperspective',
  'flat',
  'smooth',
  'layout',
  'row_major',
  'column_major',
];

function makeMockShader(isPhysical = false): THREE.WebGLProgramParametersWithUniforms {
  const lib = isPhysical ? THREE.ShaderLib.physical : THREE.ShaderLib.standard;
  return {
    shaderID: isPhysical ? 'physical' : 'standard',
    shaderName: isPhysical ? 'MeshPhysicalMaterial' : 'MeshStandardMaterial',
    vertexShader: lib.vertexShader,
    fragmentShader: lib.fragmentShader,
    uniforms: {},
    defines: {},
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
}

describe('craftWeathering', () => {
  it('shares one WebGL2 cache key, identical GLSL source, and shared uniform refs across all 4 craft', () => {
    const shared = createCraftWeatheringUniforms();
    const craftMaterials = {
      Sol: new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.6, roughness: 0.35 }),
      Velvet: new THREE.MeshStandardMaterial({ color: 0x3b2a6e, metalness: 0.85, roughness: 0.2 }),
      Stardust: new THREE.MeshStandardMaterial({ color: 0xc2d4ff, metalness: 0.78, roughness: 0.22 }),
      'Chronos-X': new THREE.MeshPhysicalMaterial({
        color: 0x202630,
        metalness: 0.9,
        roughness: 0.16,
        clearcoat: 0.85,
      }),
    };

    const dummyRenderer = {} as THREE.WebGLRenderer;
    const vsOutputs: string[] = [];
    const fsOutputs: string[] = [];

    for (const mat of Object.values(craftMaterials)) {
      applyCraftWeathering(mat, shared);
      expect(mat.customProgramCacheKey()).toBe('craft-weather-pbr-v1');
      expect(mat.customProgramCacheKey()).toBe(CRAFT_WEATHERING_CACHE_KEY);

      const shader = makeMockShader(mat instanceof THREE.MeshPhysicalMaterial);
      mat.onBeforeCompile(shader, dummyRenderer);

      expect(shader.uniforms.uWeathering).toBe(shared.uWeathering);
      expect(shader.uniforms.uScorchGlow).toBe(shared.uScorchGlow);
      expect(shader.vertexShader).toContain('varying vec3 vWeatherLocalPos;');
      expect(shader.vertexShader).toContain('vWeatherLocalPos = transformed;');
      expect(shader.fragmentShader).toContain('uniform vec4 uWeathering;');
      expect(shader.fragmentShader).toContain('uniform float uScorchGlow;');
      expect(shader.fragmentShader).toContain('totalEmissiveRadiance += cwScorchEmissive;');

      // Injection order sanity: declarations precede main(), emissive add follows body.
      expect(shader.vertexShader.indexOf('varying vec3 vWeatherLocalPos;')).toBeLessThan(
        shader.vertexShader.indexOf('void main()')
      );
      expect(shader.fragmentShader.indexOf('uniform vec4 uWeathering;')).toBeLessThan(
        shader.fragmentShader.indexOf('void main()')
      );
      expect(shader.fragmentShader.indexOf('vec3 cwScorchEmissive = cwApplyWeathering(')).toBeLessThan(
        shader.fragmentShader.indexOf('totalEmissiveRadiance += cwScorchEmissive;')
      );

      vsOutputs.push(shader.vertexShader);
      fsOutputs.push(shader.fragmentShader);
    }

    // All 4 craft receive byte-identical vertex & fragment patches.
    expect(new Set(vsOutputs).size).toBe(1);
    expect(new Set(fsOutputs).size).toBe(1);

    // Updating state + syncing mutates the shared uniform objects in place (no cloning).
    const vecRef = shared.uWeathering.value;
    const state = createCraftWeatheringState();
    state.scorch = 0.42;
    state.frost = 0.31;
    state.wetSalt = 0.25;
    state.sand = 0.67;
    state.scorchGlow = 0.55;
    syncCraftWeatheringUniforms(shared, state);
    expect(shared.uWeathering.value).toBe(vecRef);
    expect(vecRef.x).toBeCloseTo(0.42, 6);
    expect(vecRef.y).toBeCloseTo(0.31, 6);
    expect(vecRef.z).toBeCloseTo(0.25, 6);
    expect(vecRef.w).toBeCloseTo(0.67, 6);
    expect(shared.uScorchGlow.value).toBeCloseTo(0.55, 6);
  });

  it('is idempotent on repeat calls, rebinds cleanly on new uniform refs, and preserves prior hooks', () => {
    const sharedA = createCraftWeatheringUniforms();
    const sharedB = createCraftWeatheringUniforms();
    const mat = new THREE.MeshStandardMaterial();
    let priorCalled = 0;
    mat.onBeforeCompile = (shader) => {
      priorCalled += 1;
      shader.fragmentShader = shader.fragmentShader.replace(
        /void\s+main\s*\(\s*\)\s*\{/,
        '$&\n  if (gl_FragCoord.w > 1.0 / 1.75) discard;'
      );
    };

    applyCraftWeathering(mat, sharedA);
    const v1 = mat.version;
    applyCraftWeathering(mat, sharedA);
    expect(mat.version).toBe(v1);

    const shaderA = makeMockShader(false);
    mat.onBeforeCompile(shaderA, {} as THREE.WebGLRenderer);
    expect(priorCalled).toBe(1);
    expect(shaderA.fragmentShader).toContain('if (gl_FragCoord.w > 1.0 / 1.75) discard;');
    expect(shaderA.fragmentShader.split('uniform vec4 uWeathering;').length - 1).toBe(1);
    expect(shaderA.uniforms.uWeathering).toBe(sharedA.uWeathering);

    // Calling onBeforeCompile twice on the same shader object must not double-inject.
    mat.onBeforeCompile(shaderA, {} as THREE.WebGLRenderer);
    expect(shaderA.fragmentShader.split('uniform vec4 uWeathering;').length - 1).toBe(1);

    // Rebinding to a distinct uniform container updates the bound reference and marks dirty.
    applyCraftWeathering(mat, sharedB);
    expect(mat.version).toBeGreaterThan(v1);
    const shaderB = makeMockShader(false);
    mat.onBeforeCompile(shaderB, {} as THREE.WebGLRenderer);
    expect(shaderB.uniforms.uWeathering).toBe(sharedB.uWeathering);

    // Material with a prior onBeforeCompile hook keeps a distinct chained cache key.
    expect(mat.customProgramCacheKey()).toContain('gl_FragCoord.w > 1.0 / 1.75');
    expect(mat.customProgramCacheKey()).toContain(CRAFT_WEATHERING_CACHE_KEY);

    // Explicit prior customProgramCacheKey is preserved, receives `this === mat`, and survives repeat calls.
    const keyedMat = new THREE.MeshStandardMaterial();
    keyedMat.name = 'custom-shell';
    keyedMat.customProgramCacheKey = function (this: THREE.Material) {
      return `${this.name}-v2`;
    };
    applyCraftWeathering(keyedMat, sharedA);
    expect(keyedMat.customProgramCacheKey()).toBe(`custom-shell-v2|${CRAFT_WEATHERING_CACHE_KEY}`);
    applyCraftWeathering(keyedMat, sharedB);
    expect(keyedMat.customProgramCacheKey()).toBe(`custom-shell-v2|${CRAFT_WEATHERING_CACHE_KEY}`);

    // Empty prior key collapses to CRAFT_WEATHERING_CACHE_KEY; pre-tagged key is not duplicated.
    const emptyKeyMat = new THREE.MeshStandardMaterial();
    emptyKeyMat.customProgramCacheKey = () => '';
    applyCraftWeathering(emptyKeyMat, sharedA);
    expect(emptyKeyMat.customProgramCacheKey()).toBe(CRAFT_WEATHERING_CACHE_KEY);

    const dupKeyMat = new THREE.MeshStandardMaterial();
    dupKeyMat.customProgramCacheKey = () => `base|${CRAFT_WEATHERING_CACHE_KEY}`;
    applyCraftWeathering(dupKeyMat, sharedA);
    expect(dupKeyMat.customProgramCacheKey()).toBe(`base|${CRAFT_WEATHERING_CACHE_KEY}`);
  });

  it('passes strict GLSL hygiene: zero reserved words, zero inverted smoothsteps, zero dead uniforms', () => {
    const allGlsl = [
      CRAFT_WEATHERING_VERTEX_PARS,
      CRAFT_WEATHERING_VERTEX_BODY,
      CRAFT_WEATHERING_FRAGMENT_PARS,
      CRAFT_WEATHERING_FRAGMENT_BODY,
      CRAFT_WEATHERING_FRAGMENT_EMISSIVE,
    ].join('\n');

    const badWords: string[] = [];
    for (const word of GLSL_RESERVED_WORDS) {
      const re = new RegExp(`\\b${word}\\b`);
      if (re.test(allGlsl)) {
        badWords.push(word);
      }
    }
    expect(badWords).toEqual([]);

    const smoothstepRe = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    let count = 0;
    let match: RegExpExecArray | null;
    while ((match = smoothstepRe.exec(allGlsl)) !== null) {
      count += 1;
      const lo = Number(match[1]);
      const hi = Number(match[2]);
      expect(lo, `smoothstep(${match[1]}, ${match[2]}, ...) must have lo < hi`).toBeLessThan(hi);
    }
    expect(count).toBeGreaterThan(0);

    // All declared uniform lanes and scalar glow must be consumed in the same template block.
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('uWeathering.x');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('uWeathering.y');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('uWeathering.z');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('uWeathering.w');
    expect(CRAFT_WEATHERING_FRAGMENT_PARS).toContain('clamp(uScorchGlow, 0.0, 1.0)');
  });

  it('accumulates and cools reentry scorch and glow with glow decaying faster than char', () => {
    const state = createCraftWeatheringState();
    for (let i = 0; i < 60; i++) {
      const ret = stepCraftWeatheringState(
        state,
        {
          climateId: 'alpine_mountains',
          tempC: -12,
          humidity: 0.4,
          reentryHeatFactor: 0.92,
          speedMs: 1200,
        },
        0.1
      );
      expect(ret).toBe(state);
    }
    expect(state.scorch).toBeGreaterThan(0.75);
    expect(state.scorchGlow).toBeGreaterThan(0.9);

    const scorchPeak = state.scorch;
    const glowPeak = state.scorchGlow;

    for (let i = 0; i < 50; i++) {
      stepCraftWeatheringState(
        state,
        {
          climateId: 'alpine_mountains',
          tempC: 10,
          humidity: 0.4,
          reentryHeatFactor: 0,
          speedMs: 85,
        },
        0.1
      );
    }
    expect(state.scorchGlow).toBeLessThan(glowPeak * 0.25);
    expect(state.scorch).toBeGreaterThan(scorchPeak - 0.1);
    expect(state.scorch).toBeGreaterThan(state.scorchGlow);

    // Rain scrubs scorch char faster than dry air.
    const dryState = { ...state };
    const rainState = { ...state };
    for (let i = 0; i < 100; i++) {
      stepCraftWeatheringState(
        dryState,
        { tempC: 15, humidity: 0.3, reentryHeatFactor: 0, rain: 0 },
        0.1
      );
      stepCraftWeatheringState(
        rainState,
        { tempC: 15, humidity: 0.9, reentryHeatFactor: 0, rain: 1.0 },
        0.1
      );
    }
    expect(rainState.scorch).toBeLessThan(dryState.scorch);
  });

  it('accumulates and clears Borealis frost, Pelagia salt/water streaks, and Sahara sand abrasion', () => {
    // 1. Borealis rime frost
    const frostState = createCraftWeatheringState();
    for (let i = 0; i < 60; i++) {
      stepCraftWeatheringState(
        frostState,
        {
          climateId: 'polar_aurora',
          tempC: -22,
          humidity: 0.8,
          reentryHeatFactor: 0,
          frostCue: 0.7,
          speedMs: 70,
        },
        0.1
      );
    }
    expect(frostState.frost).toBeGreaterThan(0.65);

    for (let i = 0; i < 80; i++) {
      stepCraftWeatheringState(
        frostState,
        {
          climateId: 'arid_desert',
          tempC: 34,
          humidity: 0.15,
          reentryHeatFactor: 0,
          speedMs: 90,
        },
        0.1
      );
    }
    expect(frostState.frost).toBeLessThan(0.15);

    // 2. Pelagia salt / water streaks
    const seaState = createCraftWeatheringState();
    for (let i = 0; i < 60; i++) {
      stepCraftWeatheringState(
        seaState,
        {
          climateId: 'open_ocean',
          tempC: 24,
          humidity: 0.85,
          reentryHeatFactor: 0,
          overWater: true,
          aglMeters: 30,
          seaSpray: 0.75,
          speedMs: 110,
        },
        0.1
      );
    }
    expect(seaState.wetSalt).toBeGreaterThan(0.75);

    // Active reentry bakes off frost & water rapidly.
    const bakeState = { ...seaState, frost: 0.8 };
    for (let i = 0; i < 20; i++) {
      stepCraftWeatheringState(
        bakeState,
        {
          climateId: 'open_ocean',
          tempC: 20,
          humidity: 0.7,
          reentryHeatFactor: 0.9,
          overWater: true,
          aglMeters: 5000,
        },
        0.1
      );
    }
    expect(bakeState.frost).toBeLessThan(0.1);
    expect(bakeState.wetSalt).toBeLessThan(0.1);

    // Dry warm Sahara air dries salt streaks smoothly.
    for (let i = 0; i < 100; i++) {
      stepCraftWeatheringState(
        seaState,
        {
          climateId: 'arid_desert',
          tempC: 38,
          humidity: 0.1,
          reentryHeatFactor: 0,
          overWater: false,
          aglMeters: 500,
        },
        0.1
      );
    }
    expect(seaState.wetSalt).toBeLessThan(0.15);

    // 3. Sahara sand abrasion
    const sandState = createCraftWeatheringState();
    for (let i = 0; i < 60; i++) {
      stepCraftWeatheringState(
        sandState,
        {
          climateId: 'arid_desert',
          tempC: 40,
          humidity: 0.12,
          reentryHeatFactor: 0,
          dust: 0.8,
          aglMeters: 40,
          speedMs: 130,
        },
        0.1
      );
    }
    expect(sandState.sand).toBeGreaterThan(0.7);

    const drySand = { ...sandState };
    const washedSand = { ...sandState };
    for (let i = 0; i < 40; i++) {
      stepCraftWeatheringState(
        drySand,
        { tempC: 22, humidity: 0.35, reentryHeatFactor: 0, rain: 0 },
        0.1
      );
      stepCraftWeatheringState(
        washedSand,
        { tempC: 22, humidity: 0.9, reentryHeatFactor: 0, rain: 1.0 },
        0.1
      );
    }
    expect(washedSand.sand).toBeLessThan(drySand.sand);
  });

  it('halts ambient buildup in vacuum, sanitizes invalid inputs, and resets cleanly', () => {
    const vacState = createCraftWeatheringState();
    vacState.scorchGlow = 0.8;
    vacState.sand = 0.5;
    for (let i = 0; i < 30; i++) {
      stepCraftWeatheringState(
        vacState,
        {
          climateId: 'polar_aurora',
          tempC: -120,
          humidity: 1,
          reentryHeatFactor: 0,
          seaSpray: 1,
          dust: 1,
          frostCue: 1,
          overWater: true,
          aglMeters: 10,
          inVacuum: true,
        },
        0.1
      );
    }
    expect(vacState.frost).toBe(0);
    expect(vacState.wetSalt).toBe(0);
    expect(vacState.sand).toBeGreaterThan(0.45);
    expect(vacState.scorchGlow).toBeLessThan(0.35);

    const badState = {
      scorch: Number.NaN,
      scorchGlow: Number.POSITIVE_INFINITY,
      frost: -4,
      wetSalt: 9,
      sand: Number.NaN,
    };
    stepCraftWeatheringState(
      badState,
      {
        tempC: Number.NaN,
        humidity: Number.NaN,
        reentryHeatFactor: Number.NaN,
        rain: Number.POSITIVE_INFINITY,
      },
      Number.NaN
    );
    expect(badState).toEqual({
      scorch: 0,
      scorchGlow: 0,
      frost: 0,
      wetSalt: 1,
      sand: 0,
    });

    const dtZero = { scorch: 0.5, scorchGlow: 0.4, frost: 0.3, wetSalt: 0.2, sand: 0.1 };
    stepCraftWeatheringState(
      dtZero,
      { tempC: -30, humidity: 1, reentryHeatFactor: 1, dust: 1 },
      0
    );
    expect(dtZero).toEqual({ scorch: 0.5, scorchGlow: 0.4, frost: 0.3, wetSalt: 0.2, sand: 0.1 });

    resetCraftWeatheringState(dtZero);
    expect(dtZero).toEqual({ scorch: 0, scorchGlow: 0, frost: 0, wetSalt: 0, sand: 0 });
  });
});
