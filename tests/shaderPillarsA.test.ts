import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  PROCEDURAL_MATERIALS_GLSL,
  PROCEDURAL_MATERIAL_UNIFORM_GLSL,
  PROCEDURAL_NOISE_GLSL,
  SURFACE_CALIBRATION_GLSL,
  TRIPLANAR_NORMAL_GLSL,
  computeShorelineWetnessCpu,
  createProceduralMaterialUniforms,
  updateProceduralMaterialUniforms,
} from '../src/render/proceduralMaterials';
import {
  CONTACT_AO_GLSL,
  CONTACT_AO_SLOT_COUNT,
  bakeVertexCreviceAO,
  createContactAOUniforms,
  setContactOccluderSlot,
  updateContactOccluders,
} from '../src/render/ambientOcclusion';

const FORBIDDEN_GLSL_RESERVED_WORDS = [
  'active',
  'input',
  'output',
  'filter',
  'sample',
  'half',
  'fixed',
  'attribute',
  'varying',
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

function stripComments(glsl: string): string {
  return glsl
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function findReservedWordHits(glsl: string): string[] {
  const hits: string[] = [];
  for (const word of FORBIDDEN_GLSL_RESERVED_WORDS) {
    const re = new RegExp(`\\b${word}\\b`, 'g');
    if (re.test(glsl)) {
      hits.push(word);
    }
  }
  return hits;
}

function findInvertedNumericSmoothsteps(glsl: string): string[] {
  const code = stripComments(glsl);
  const bad: string[] = [];
  const re = /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    const lo = Number(match[1]);
    const hi = Number(match[2]);
    if (!(lo < hi)) {
      bad.push(match[0]);
    }
  }
  return bad;
}

function findDeadUniforms(glsl: string): string[] {
  const code = stripComments(glsl);
  const declRe = /uniform\s+[a-zA-Z0-9_]+\s+([a-zA-Z0-9_]+)(?:\s*\[\s*\d+\s*\])?\s*;/g;
  const dead: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(code)) !== null) {
    const name = match[1];
    const occRe = new RegExp(`\\b${name}\\b`, 'g');
    const occurrences = code.match(occRe) ?? [];
    if (occurrences.length < 2) {
      dead.push(name);
    }
  }
  return dead;
}

function checkDelimitersBalanced(glsl: string): boolean {
  const code = stripComments(glsl);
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

function buildConcaveVTroughGeometry(): THREE.BufferGeometry {
  // Two quads meeting at a concave center crease along (0, 0, z), rising to (x=±1, y=1).
  const positions = new Float32Array([
    // Left wing (CCW from above: normals point toward +x, +y)
    -1, 1, -1,   0, 0, 1,    0, 0, -1,
    -1, 1, -1,  -1, 1, 1,    0, 0, 1,
    // Right wing (CCW from above: normals point toward -x, +y)
    0, 0, -1,    1, 1, 1,    1, 1, -1,
    0, 0, -1,    0, 0, 1,    1, 1, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

describe('shaderPillarsA — GLSL ES 3.00 hygiene (Pillars 1-4)', () => {
  const chunks: Array<[string, string]> = [
    ['PROCEDURAL_NOISE_GLSL', PROCEDURAL_NOISE_GLSL],
    ['TRIPLANAR_NORMAL_GLSL', TRIPLANAR_NORMAL_GLSL],
    ['SURFACE_CALIBRATION_GLSL', SURFACE_CALIBRATION_GLSL],
    ['PROCEDURAL_MATERIALS_GLSL', PROCEDURAL_MATERIALS_GLSL],
    ['PROCEDURAL_MATERIAL_UNIFORM_GLSL', PROCEDURAL_MATERIAL_UNIFORM_GLSL],
    ['CONTACT_AO_GLSL', CONTACT_AO_GLSL],
  ];

  it('contains zero GLSL ES reserved words across all chunks (including comments)', () => {
    for (const [label, chunk] of chunks) {
      expect(findReservedWordHits(chunk), `${label} reserved words`).toEqual([]);
    }
  });

  it('contains zero inverted numeric smoothstep(lo, hi, x) calls', () => {
    for (const [label, chunk] of chunks) {
      expect(findInvertedNumericSmoothsteps(chunk), `${label} inverted smoothstep`).toEqual([]);
    }
    // Verify variable-upper-bound smoothsteps guard lo < hi explicitly
    expect(PROCEDURAL_NOISE_GLSL).toContain('max(fadeEnd, fadeStart + 0.001)');
    expect(TRIPLANAR_NORMAL_GLSL).toContain('max(fadeEnd, fadeStart + 0.001)');
    expect(SURFACE_CALIBRATION_GLSL).toContain('max(bandHeight, 0.05)');
    expect(CONTACT_AO_GLSL).toContain('max(r * 4.5, r * 1.16)');
  });

  it('declares zero dead uniforms and keeps every chunk syntactically balanced', () => {
    for (const [label, chunk] of chunks) {
      expect(findDeadUniforms(chunk), `${label} dead uniforms`).toEqual([]);
      expect(checkDelimitersBalanced(chunk), `${label} balanced delimiters`).toBe(true);
    }
    // Uniform-free core chunks should declare zero uniforms
    expect(PROCEDURAL_MATERIALS_GLSL).not.toMatch(/\buniform\b/);
    // Uniform-backed chunks declare their exact expected uniforms
    expect(PROCEDURAL_MATERIAL_UNIFORM_GLSL).toContain('uPmWaterLevel');
    expect(PROCEDURAL_MATERIAL_UNIFORM_GLSL).toContain('uPmBumpStrength');
    expect(CONTACT_AO_GLSL).toContain('uniform vec4 uContactOccluders[4];');
    expect(CONTACT_AO_GLSL).toContain('uniform float uContactFade[4];');
  });

  it('exports the expected procedural helper signatures and guards pow() bases', () => {
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('float pmFbm2(vec2 p, int octaves)');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('float pmFbm3(vec3 p, int octaves)');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('float pmRidged2(vec2 p, int octaves)');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('vec3 pmTriplanarPerturbNormal(');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('vec3 pmTriplanarStrataNormal(');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('PmSurfaceState pmApplyShorelineWetness(');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('PmSurfaceState pmApplyFrostSheen(');
    expect(PROCEDURAL_MATERIALS_GLSL).toContain('PmSurfaceState pmApplyWearRoughness(');
    // Every pow() base is clamped with max(..., 1e-4) to prevent Adreno/Metal NaN
    const powCalls = PROCEDURAL_MATERIALS_GLSL.match(/pow\s*\([^)]+\)/g) ?? [];
    expect(powCalls.length).toBeGreaterThan(0);
    for (const call of powCalls) {
      expect(call).toContain('max(');
    }
  });
});

describe('shaderPillarsA — proceduralMaterials CPU helpers', () => {
  it('creates and updates procedural material uniforms in place with clamping', () => {
    const u = createProceduralMaterialUniforms({ waterLevel: 2.5, wetBand: 0.001, frostAmount: 2.0 });
    expect(u.uPmWaterLevel.value).toBe(2.5);
    expect(u.uPmWetBand.value).toBe(0.05);
    expect(u.uPmFrostAmount.value).toBe(1);

    const waterRef = u.uPmWaterLevel;
    const same = updateProceduralMaterialUniforms(u, {
      waterLevel: -4,
      wetBand: 1.8,
      frostAmount: -0.5,
      ambientTempC: -12,
      wearAmount: 0.72,
      dustAmount: 1.5,
      microScale: 0,
      bumpStrength: 9,
    });
    expect(same).toBe(u);
    expect(same.uPmWaterLevel).toBe(waterRef);
    expect(u.uPmWaterLevel.value).toBe(-4);
    expect(u.uPmWetBand.value).toBe(1.8);
    expect(u.uPmFrostAmount.value).toBe(0);
    expect(u.uPmAmbientTempC.value).toBe(-12);
    expect(u.uPmWearAmount.value).toBeCloseTo(0.72, 6);
    expect(u.uPmDustAmount.value).toBe(1);
    expect(u.uPmMicroScale.value).toBe(0.001);
    expect(u.uPmBumpStrength.value).toBe(2);
  });

  it('computes monotonic shoreline wetness between submerged shore and dry height', () => {
    const deep = computeShorelineWetnessCpu(0, 2, 1, 1.5, 0.25);
    const shoreline = computeShorelineWetnessCpu(2, 2, 1, 1.5, 0.25);
    const midBand = computeShorelineWetnessCpu(2.9, 2, 1, 1.5, 0.25);
    const highDry = computeShorelineWetnessCpu(8, 2, 1, 1.5, 0.25);
    const cliff = computeShorelineWetnessCpu(2.5, 2, 0, 1.5, 0.25);
    const flat = computeShorelineWetnessCpu(2.5, 2, 1, 1.5, 0.25);

    expect(deep).toBe(1);
    expect(shoreline).toBe(1);
    expect(midBand).toBeGreaterThan(0);
    expect(midBand).toBeLessThan(1);
    expect(highDry).toBe(0);
    expect(cliff).toBeLessThan(flat);
    expect(computeShorelineWetnessCpu(Number.NaN, 2, 1, 1.5)).toBe(0);
  });
});

describe('shaderPillarsA — 4-slot analytical contact AO updater', () => {
  it('writes exact slot assignments (0=L boot, 1=R boot, 2=craft hull, 3=secondary) with zero allocations', () => {
    const uniforms = createContactAOUniforms();
    expect(uniforms.uContactOccluders.value).toHaveLength(CONTACT_AO_SLOT_COUNT);
    expect(uniforms.uContactFade.value).toBeInstanceOf(Float32Array);
    expect(uniforms.uContactFade.value).toHaveLength(CONTACT_AO_SLOT_COUNT);

    const v0 = uniforms.uContactOccluders.value[0];
    const v1 = uniforms.uContactOccluders.value[1];
    const v2 = uniforms.uContactOccluders.value[2];
    const v3 = uniforms.uContactOccluders.value[3];
    const fadeArr = uniforms.uContactFade.value;

    const ret = updateContactOccluders(uniforms, {
      leftBoot: { x: 1.2, y: 0.14, z: -0.35, radius: 0.19, fade: 0.92 },
      rightBoot: { x: 1.65, y: 0.16, z: -0.2, radius: 0.21 },
      craftHull: { x: 4.5, y: 0.95, z: -6.0, radius: 2.35, fade: 0.8 },
      secondaryBody: { x: -2.0, y: 0.5, z: 3.2, radius: 0.75, fade: 1.4 },
    });

    expect(ret).toBe(uniforms);
    expect(uniforms.uContactOccluders.value[0]).toBe(v0);
    expect(uniforms.uContactOccluders.value[1]).toBe(v1);
    expect(uniforms.uContactOccluders.value[2]).toBe(v2);
    expect(uniforms.uContactOccluders.value[3]).toBe(v3);
    expect(uniforms.uContactFade.value).toBe(fadeArr);

    expect([v0.x, v0.y, v0.z, v0.w]).toEqual([1.2, 0.14, -0.35, 0.19]);
    expect(fadeArr[0]).toBeCloseTo(0.92, 6);

    expect([v1.x, v1.y, v1.z, v1.w]).toEqual([1.65, 0.16, -0.2, 0.21]);
    expect(fadeArr[1]).toBe(1);

    expect([v2.x, v2.y, v2.z, v2.w]).toEqual([4.5, 0.95, -6.0, 2.35]);
    expect(fadeArr[2]).toBeCloseTo(0.8, 6);

    expect([v3.x, v3.y, v3.z, v3.w]).toEqual([-2.0, 0.5, 3.2, 0.75]);
    expect(fadeArr[3]).toBe(1); // clamped to 1
  });

  it('clears omitted, negative-radius, or non-finite slots safely without NaN', () => {
    const uniforms = createContactAOUniforms();
    updateContactOccluders(uniforms, {
      leftBoot: { x: 1, y: 2, z: 3, radius: 0.2, fade: 0.7 },
      rightBoot: { x: Number.NaN, y: 0, z: 0, radius: 0.2, fade: 1 },
      craftHull: { x: 0, y: 1, z: 0, radius: -1.5, fade: 0.9 },
      secondaryBody: null,
    });

    expect(uniforms.uContactOccluders.value[0].w).toBeCloseTo(0.2, 6);
    expect(uniforms.uContactFade.value[0]).toBeCloseTo(0.7, 6);

    for (const slot of [1, 2, 3]) {
      const v = uniforms.uContactOccluders.value[slot];
      expect([v.x, v.y, v.z, v.w]).toEqual([0, 0, 0, 0]);
      expect(uniforms.uContactFade.value[slot]).toBe(0);
    }

    // Re-calling with empty object clears previously occupied slot 0
    updateContactOccluders(uniforms, {});
    expect(uniforms.uContactOccluders.value[0].w).toBe(0);
    expect(uniforms.uContactFade.value[0]).toBe(0);

    // Single-slot helper ignores out-of-range indices and clamps valid fade
    setContactOccluderSlot(uniforms, -1, 5, 5, 5, 1, 1);
    setContactOccluderSlot(uniforms, 4, 5, 5, 5, 1, 1);
    setContactOccluderSlot(uniforms, 2, 3, 4, 5, 1.5, -0.3);
    expect(uniforms.uContactOccluders.value[2].toArray()).toEqual([3, 4, 5, 1.5]);
    expect(uniforms.uContactFade.value[2]).toBe(0);
  });
});

describe('shaderPillarsA — bakeVertexCreviceAO', () => {
  it('writes finite aAO (float1) and color (float3) compatible with mergeStaticGeometries', () => {
    const box = new THREE.BoxGeometry(2, 2, 2);
    const out = bakeVertexCreviceAO(box, 0.7);
    expect(out).toBe(box);

    const pos = box.getAttribute('position');
    const aAO = box.getAttribute('aAO');
    const color = box.getAttribute('color');
    expect(aAO).toBeDefined();
    expect(aAO.itemSize).toBe(1);
    expect(aAO.count).toBe(pos.count);
    expect(color).toBeDefined();
    expect(color.itemSize).toBe(3);
    expect(color.count).toBe(pos.count);

    let topSum = 0;
    let topCount = 0;
    let botSum = 0;
    let botCount = 0;
    for (let i = 0; i < pos.count; i++) {
      const ao = aAO.getX(i);
      expect(Number.isFinite(ao)).toBe(true);
      expect(ao).toBeGreaterThanOrEqual(0.22);
      expect(ao).toBeLessThanOrEqual(1);
      expect(color.getX(i)).toBeCloseTo(ao, 6);
      expect(color.getY(i)).toBeCloseTo(ao, 6);
      expect(color.getZ(i)).toBeCloseTo(ao, 6);
      if (pos.getY(i) > 0.5) {
        topSum += ao;
        topCount++;
      } else {
        botSum += ao;
        botCount++;
      }
    }
    expect(topSum / topCount).toBeGreaterThan(botSum / botCount);
    box.dispose();
  });

  it('darkens concave creases more than outer edges without blackening convex spheres', () => {
    const trough = buildConcaveVTroughGeometry();
    bakeVertexCreviceAO(trough, 0.85, { baseWeight: 0 });
    const pos = trough.getAttribute('position');
    const aAO = trough.getAttribute('aAO');

    let creaseMin = 1;
    let rimMin = 1;
    for (let i = 0; i < pos.count; i++) {
      const ao = aAO.getX(i);
      if (Math.abs(pos.getX(i)) < 0.01) creaseMin = Math.min(creaseMin, ao);
      else rimMin = Math.min(rimMin, ao);
    }
    expect(creaseMin).toBeLessThan(rimMin - 0.15);
    trough.dispose();

    const sphere = new THREE.SphereGeometry(1, 12, 8);
    bakeVertexCreviceAO(sphere, 0.8, { baseWeight: 0 });
    const sPos = sphere.getAttribute('position');
    const sAO = sphere.getAttribute('aAO');
    for (let i = 0; i < sPos.count; i++) {
      if (sPos.getY(i) > 0.5) {
        expect(sAO.getX(i)).toBeCloseTo(1, 4);
      }
    }
    sphere.dispose();
  });

  it('treats strength=0 as identity, multiplies existing colors, and handles empty/NaN geometry', () => {
    const plane = new THREE.PlaneGeometry(2, 2);
    const tint = new Float32Array(plane.getAttribute('position').count * 3);
    for (let i = 0; i < plane.getAttribute('position').count; i++) {
      tint[i * 3] = 0.8;
      tint[i * 3 + 1] = 0.4;
      tint[i * 3 + 2] = 0.2;
    }
    plane.setAttribute('color', new THREE.BufferAttribute(tint, 3));
    bakeVertexCreviceAO(plane, 0);
    for (let i = 0; i < plane.getAttribute('position').count; i++) {
      expect(plane.getAttribute('aAO').getX(i)).toBe(1);
      expect(plane.getAttribute('color').getX(i)).toBeCloseTo(0.8, 6);
    }
    bakeVertexCreviceAO(plane, 0.6, { baseWeight: 0 });
    expect(plane.getAttribute('color').getX(0)).toBeCloseTo(0.8 * plane.getAttribute('aAO').getX(0), 6);
    plane.dispose();

    const empty = new THREE.BufferGeometry();
    bakeVertexCreviceAO(empty, 0.8);
    expect(empty.getAttribute('aAO').count).toBe(0);
    expect(empty.getAttribute('color').count).toBe(0);
    empty.dispose();

    const bad = new THREE.BufferGeometry();
    bad.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([Number.NaN, 0, 0, 1, 0, 0, 0, 1, 0]), 3)
    );
    bakeVertexCreviceAO(bad, 0.8);
    for (let i = 0; i < 3; i++) {
      expect(Number.isFinite(bad.getAttribute('aAO').getX(i))).toBe(true);
      expect(Number.isFinite(bad.getAttribute('color').getX(i))).toBe(true);
    }
    bad.dispose();
  });
});
