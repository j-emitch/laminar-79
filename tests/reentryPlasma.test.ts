import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { countSceneDrawables } from '../src/perf/geometryOptimizer';
import { analyzeShaderSource } from '../src/perf/shaderOptimizer';
import {
  REENTRY_CANOPY_EXCLUSION_RADIUS_M,
  REENTRY_CANOPY_EXCLUSION_Z,
  REENTRY_EMBER_FRAG,
  REENTRY_EMBER_VERT,
  REENTRY_INNER_SHELL_FRAG,
  REENTRY_INNER_SHELL_VERT,
  REENTRY_OUTER_SHELL_FRAG,
  REENTRY_OUTER_SHELL_VERT,
  REENTRY_PLASMA_DEFAULT_EMBER_COUNT,
  REENTRY_PLASMA_HEAT_THRESHOLD,
  REENTRY_PLASMA_MAX_DRAWABLES,
  ReentryPlasmaVisual,
  computeShockConeAngleRad,
} from '../src/render/reentryPlasma';

const RESERVED_GLSL_ES_WORDS = [
  'sample',
  'half',
  'fixed',
  'active',
  'input',
  'output',
  'filter',
];

const SHADERS = [
  { name: 'REENTRY_INNER_SHELL_VERT', src: REENTRY_INNER_SHELL_VERT },
  { name: 'REENTRY_INNER_SHELL_FRAG', src: REENTRY_INNER_SHELL_FRAG },
  { name: 'REENTRY_OUTER_SHELL_VERT', src: REENTRY_OUTER_SHELL_VERT },
  { name: 'REENTRY_OUTER_SHELL_FRAG', src: REENTRY_OUTER_SHELL_FRAG },
  { name: 'REENTRY_EMBER_VERT', src: REENTRY_EMBER_VERT },
  { name: 'REENTRY_EMBER_FRAG', src: REENTRY_EMBER_FRAG },
];

function stripGlslComments(glsl: string): string {
  return glsl.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function findInvertedNumericSmoothsteps(glsl: string): string[] {
  const code = stripGlslComments(glsl);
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

function extractDeclaredUniforms(glsl: string): Set<string> {
  const code = stripGlslComments(glsl);
  const out = new Set<string>();
  const re = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z_]\w*\s+([A-Za-z_]\w*)(?:\s*\[[^\]]*\])?\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    out.add(match[1]);
  }
  return out;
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

describe('ReentryPlasmaVisual', () => {
  it('stays within <= 4 drawables with 2 NormalBlending shells, 1 additive instanced ember mesh, and 1 PointLight', () => {
    const visual = new ReentryPlasmaVisual();
    const counts = countSceneDrawables(visual.root);

    expect(counts.meshes).toBe(2);
    expect(counts.instancedMeshes).toBe(1);
    expect(counts.meshes + counts.instancedMeshes).toBeLessThanOrEqual(REENTRY_PLASMA_MAX_DRAWABLES);
    expect(visual.root.children.length).toBeLessThanOrEqual(REENTRY_PLASMA_MAX_DRAWABLES);
    expect(visual.emberMesh.count).toBe(REENTRY_PLASMA_DEFAULT_EMBER_COUNT);
    expect(visual.cockpitLight).toBeInstanceOf(THREE.PointLight);

    for (const mat of [visual.innerMaterial, visual.outerMaterial]) {
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
      expect(mat.blending).toBe(THREE.NormalBlending);
    }
    expect(visual.emberMaterial.transparent).toBe(true);
    expect(visual.emberMaterial.depthWrite).toBe(false);
    expect(visual.emberMaterial.blending).toBe(THREE.AdditiveBlending);

    expect(visual.innerShellMesh.position.z).toBeLessThan(0);
    expect(visual.outerShellMesh.position.z).toBeLessThan(visual.innerShellMesh.position.z);

    visual.dispose();
  });

  it('constructs finite unit normals and valid UVs on both bow-shock shells', () => {
    const visual = new ReentryPlasmaVisual();
    for (const mesh of [visual.innerShellMesh, visual.outerShellMesh]) {
      const pos = mesh.geometry.getAttribute('position');
      const norm = mesh.geometry.getAttribute('normal');
      const uv = mesh.geometry.getAttribute('uv');
      expect(pos.count).toBeGreaterThan(100);
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i))).toBe(true);
        expect(Number.isFinite(pos.getY(i))).toBe(true);
        expect(Number.isFinite(pos.getZ(i))).toBe(true);
        const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
        expect(nLen).toBeCloseTo(1.0, 4);
        expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getX(i)).toBeLessThanOrEqual(1);
        expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getY(i)).toBeLessThanOrEqual(1);
      }
    }
    visual.dispose();
  });

  it('is strictly hidden when heatFactor <= 0.03 and activates cleanly above threshold', () => {
    const visual = new ReentryPlasmaVisual();

    // Initially hidden before first update
    expect(visual.isVisible()).toBe(false);
    expect(visual.cockpitLight.visible).toBe(false);
    expect(visual.cockpitLight.intensity).toBe(0);

    for (const coldHeat of [-0.5, Number.NaN, Number.POSITIVE_INFINITY, 0, 0.01, REENTRY_PLASMA_HEAT_THRESHOLD]) {
      visual.update({ heatFactor: coldHeat, machNumber: 5, corridorStatus: 'STEEP', isVhfBlackout: true });
      expect(visual.root.visible).toBe(false);
      expect(visual.innerShellMesh.visible).toBe(false);
      expect(visual.outerShellMesh.visible).toBe(false);
      expect(visual.emberMesh.visible).toBe(false);
      expect(visual.cockpitLight.visible).toBe(false);
      expect(visual.cockpitLight.intensity).toBe(0);
      expect(visual.innerMaterial.uniforms.uHeat.value).toBe(0);
      expect(visual.outerMaterial.uniforms.uHeat.value).toBe(0);
      expect(visual.emberMaterial.uniforms.uHeat.value).toBe(0);
    }

    // Above threshold becomes visible
    visual.update({ heatFactor: 0.04, machNumber: 2.5, simTime: 0.2 });
    expect(visual.root.visible).toBe(true);
    expect(visual.innerShellMesh.visible).toBe(true);
    expect(visual.outerShellMesh.visible).toBe(true);
    expect(visual.emberMesh.visible).toBe(true);
    expect(visual.cockpitLight.visible).toBe(true);
    expect(visual.cockpitLight.intensity).toBeGreaterThan(0);

    // Returning to <= 0.03 hides everything again
    visual.update({ heatFactor: 0.03, machNumber: 2.5, simTime: 0.4 });
    expect(visual.root.visible).toBe(false);
    expect(visual.innerShellMesh.visible).toBe(false);
    expect(visual.outerShellMesh.visible).toBe(false);
    expect(visual.emberMesh.visible).toBe(false);
    expect(visual.cockpitLight.visible).toBe(false);
    expect(visual.cockpitLight.intensity).toBe(0);

    visual.dispose();
  });

  it('scales light intensity monotonically with heatFactor and dims fill light when cockpit is hidden', () => {
    const visual = new ReentryPlasmaVisual();
    const heats = [0.12, 0.35, 0.65, 0.95];
    const intensities: number[] = [];

    for (const h of heats) {
      visual.update({ heatFactor: h, machNumber: 3.0, corridorStatus: 'OPTIMAL', simTime: 0.5 });
      intensities.push(visual.getLightIntensity());
    }

    for (let i = 1; i < intensities.length; i++) {
      expect(intensities[i]).toBeGreaterThan(intensities[i - 1]);
    }

    // cockpitVisible: false silences interior fill PointLight while external plasma shells stay active
    visual.update({
      heatFactor: 0.85,
      machNumber: 4.0,
      corridorStatus: 'STEEP',
      simTime: 0.5,
      cockpitVisible: false,
    });
    expect(visual.root.visible).toBe(true);
    expect(visual.innerShellMesh.visible).toBe(true);
    expect(visual.cockpitLight.visible).toBe(false);
    expect(visual.cockpitLight.intensity).toBe(0);

    visual.dispose();
  });

  it('distinguishes STEEP crimson-white vs SHALLOW amber-gold and VHF blackout boost/flicker', () => {
    const steep = new ReentryPlasmaVisual();
    const optimal = new ReentryPlasmaVisual();
    const shallow = new ReentryPlasmaVisual();
    const blackout = new ReentryPlasmaVisual();

    steep.update({ heatFactor: 0.72, machNumber: 4.0, corridorStatus: 'STEEP', simTime: 1.0 });
    optimal.update({ heatFactor: 0.72, machNumber: 4.0, corridorStatus: 'OPTIMAL', simTime: 1.0 });
    shallow.update({ heatFactor: 0.72, machNumber: 4.0, corridorStatus: 'SHALLOW', simTime: 1.0 });
    blackout.update({
      heatFactor: 0.72,
      machNumber: 4.0,
      corridorStatus: 'OPTIMAL',
      isVhfBlackout: true,
      simTime: 1.0,
    });

    // Intensity ordering: STEEP > OPTIMAL > SHALLOW
    expect(steep.getLightIntensity()).toBeGreaterThan(optimal.getLightIntensity());
    expect(optimal.getLightIntensity()).toBeGreaterThan(shallow.getLightIntensity());

    // Color temperature distinction: STEEP mid color is redder/lower green than SHALLOW amber-gold
    const steepMid = steep.innerMaterial.uniforms.uMidColor.value as THREE.Color;
    const shallowMid = shallow.innerMaterial.uniforms.uMidColor.value as THREE.Color;
    expect(steepMid.r - steepMid.g).toBeGreaterThan(shallowMid.r - shallowMid.g);
    expect(shallowMid.g).toBeGreaterThan(steepMid.g);

    // Outer wake color is distinctly violet-shifted during VHF blackout
    const optWake = optimal.outerMaterial.uniforms.uWakeColor.value as THREE.Color;
    const boWake = blackout.outerMaterial.uniforms.uWakeColor.value as THREE.Color;
    expect(boWake.b).toBeGreaterThanOrEqual(optWake.b);
    expect(blackout.outerMaterial.uniforms.uBlackout.value).toBe(1);
    expect(optimal.outerMaterial.uniforms.uBlackout.value).toBe(0);

    // VHF blackout increases flicker variance across time samples
    let optMin = Infinity;
    let optMax = -Infinity;
    let boMin = Infinity;
    let boMax = -Infinity;
    for (let i = 0; i < 60; i++) {
      const t = i * 0.025;
      optimal.update({ heatFactor: 0.8, machNumber: 4.0, corridorStatus: 'OPTIMAL', simTime: t });
      blackout.update({
        heatFactor: 0.8,
        machNumber: 4.0,
        corridorStatus: 'OPTIMAL',
        isVhfBlackout: true,
        simTime: t,
      });
      const fo = optimal.innerMaterial.uniforms.uFlicker.value as number;
      const fb = blackout.innerMaterial.uniforms.uFlicker.value as number;
      optMin = Math.min(optMin, fo);
      optMax = Math.max(optMax, fo);
      boMin = Math.min(boMin, fb);
      boMax = Math.max(boMax, fb);
    }
    expect(boMax - boMin).toBeGreaterThan(optMax - optMin);

    steep.dispose();
    optimal.dispose();
    shallow.dispose();
    blackout.dispose();
  });

  it('narrows shock cone opening angle and tightens radial shell scale as Mach increases', () => {
    const visual = new ReentryPlasmaVisual();
    const machs = [0.8, 1.5, 3.0, 6.0, 12.0];
    const angles: number[] = [];
    const innerRadii: number[] = [];
    const outerLengths: number[] = [];

    for (const mach of machs) {
      visual.update({ heatFactor: 0.65, machNumber: mach, simTime: 0.25 });
      angles.push(visual.getShockConeAngleRad());
      innerRadii.push(visual.innerShellMesh.scale.x);
      outerLengths.push(visual.outerShellMesh.scale.z);
    }

    // Subsonic/transonic detached bow stays broad; supersonic narrows monotonically
    expect(angles[0]).toBeCloseTo(computeShockConeAngleRad(1.0), 5);
    for (let i = 2; i < machs.length; i++) {
      expect(angles[i]).toBeLessThan(angles[i - 1]);
      expect(innerRadii[i]).toBeLessThan(innerRadii[i - 1]);
      expect(outerLengths[i]).toBeGreaterThan(outerLengths[i - 1]);
    }
    expect(angles[machs.length - 1]).toBeLessThan(angles[1]);

    visual.dispose();
  });

  it('advects trailing incandescent embers with finite instance matrices and alpha envelopes', () => {
    const visual = new ReentryPlasmaVisual(48);
    expect(visual.emberCount).toBe(48);

    visual.update({ heatFactor: 0.78, machNumber: 5.0, dt: 1 / 60 });
    const matArr = visual.emberMesh.instanceMatrix.array as Float32Array;
    const alphaAttr = visual.emberMesh.geometry.getAttribute('aAlpha') as THREE.InstancedBufferAttribute;
    const alphaArr = alphaAttr.array as Float32Array;

    const z0 = matArr[14];
    let positiveAlphas = 0;
    for (let i = 0; i < matArr.length; i++) {
      expect(Number.isFinite(matArr[i])).toBe(true);
    }
    for (let i = 0; i < alphaArr.length; i++) {
      expect(Number.isFinite(alphaArr[i])).toBe(true);
      expect(alphaArr[i]).toBeGreaterThanOrEqual(0);
      expect(alphaArr[i]).toBeLessThanOrEqual(1);
      if (alphaArr[i] > 0.01) positiveAlphas++;
    }
    expect(positiveAlphas).toBeGreaterThan(20);

    visual.update({ heatFactor: 0.78, machNumber: 5.0, dt: 1 / 60 });
    const z1 = matArr[14];
    expect(z1).not.toBeCloseTo(z0, 4);

    visual.dispose();
  });

  it('passes shader hygiene: zero reserved words, zero inverted smoothsteps, zero dead uniforms, exact uniform binding', () => {
    for (const shader of SHADERS) {
      const code = stripGlslComments(shader.src);

      for (const word of RESERVED_GLSL_ES_WORDS) {
        expect(new RegExp(`\\b${word}\\b`).test(code), `${shader.name} uses reserved word "${word}"`).toBe(
          false
        );
      }

      expect(findInvertedNumericSmoothsteps(shader.src), `${shader.name} inverted smoothstep`).toEqual([]);
      expect(delimitersBalanced(shader.src), `${shader.name} unbalanced delimiters`).toBe(true);

      const stats = analyzeShaderSource(shader.src);
      expect(stats.deadUniforms, `${shader.name} dead uniforms`).toEqual([]);
      expect(stats.loopCount, `${shader.name} unexpected shader loops`).toBe(0);
      expect(stats.textureLookups, `${shader.name} unexpected texture fetches`).toBe(0);
    }

    const visual = new ReentryPlasmaVisual();
    const pairs = [
      {
        name: 'innerMaterial',
        mat: visual.innerMaterial,
        vert: REENTRY_INNER_SHELL_VERT,
        frag: REENTRY_INNER_SHELL_FRAG,
      },
      {
        name: 'outerMaterial',
        mat: visual.outerMaterial,
        vert: REENTRY_OUTER_SHELL_VERT,
        frag: REENTRY_OUTER_SHELL_FRAG,
      },
      {
        name: 'emberMaterial',
        mat: visual.emberMaterial,
        vert: REENTRY_EMBER_VERT,
        frag: REENTRY_EMBER_FRAG,
      },
    ];

    for (const pair of pairs) {
      const declared = new Set([
        ...extractDeclaredUniforms(pair.vert),
        ...extractDeclaredUniforms(pair.frag),
      ]);
      const bound = new Set(Object.keys(pair.mat.uniforms));
      expect(bound, `${pair.name} uniform key mismatch`).toEqual(declared);
    }

    expect(REENTRY_INNER_SHELL_FRAG).toContain('length(vViewPos.xy) / max(length(vViewPos), 1e-4)');
    expect(REENTRY_INNER_SHELL_FRAG).toContain('smoothstep(0.28, 0.72, offAxis)');
    expect(REENTRY_INNER_SHELL_FRAG).toContain('smoothstep(0.18, 0.28, offAxis)');
    expect(REENTRY_INNER_SHELL_FRAG).toContain('plasmaFbm');
    expect(REENTRY_INNER_SHELL_FRAG).toContain('2.85');
    expect(REENTRY_INNER_SHELL_FRAG).toContain('clamp(alpha, 0.0, 0.70)');
    expect(REENTRY_INNER_SHELL_FRAG).not.toContain('37.69911');
    expect(REENTRY_INNER_SHELL_FRAG).not.toContain('62.83185');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('length(vViewPos.xy) / max(length(vViewPos), 1e-4)');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('smoothstep(0.26, 0.70, offAxis)');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('smoothstep(0.17, 0.26, offAxis)');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('smoothstep(0.04, 0.24, vUv.y + uBlackout * 0.14)');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('sheathFbm');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('2.90');
    expect(REENTRY_OUTER_SHELL_FRAG).toContain('clamp(alpha, 0.0, 0.54)');
    expect(REENTRY_OUTER_SHELL_FRAG).not.toContain('37.69911');
    expect(REENTRY_OUTER_SHELL_FRAG).not.toContain('62.83185');

    visual.dispose();
  });

  it('reuses all buffers, colors, and uniform objects across frames (zero per-frame allocations)', () => {
    const visual = new ReentryPlasmaVisual();
    visual.update({ heatFactor: 0.6, machNumber: 3.5, corridorStatus: 'OPTIMAL', dt: 1 / 60 });

    const innerCoreRef = visual.innerMaterial.uniforms.uCoreColor.value;
    const innerMidRef = visual.innerMaterial.uniforms.uMidColor.value;
    const outerLeadRef = visual.outerMaterial.uniforms.uLeadingColor.value;
    const outerWakeRef = visual.outerMaterial.uniforms.uWakeColor.value;
    const lightColorRef = visual.cockpitLight.color;
    const matrixBufRef = visual.emberMesh.instanceMatrix.array;
    const alphaBufRef = (visual.emberMesh.geometry.getAttribute('aAlpha') as THREE.InstancedBufferAttribute)
      .array;
    const instanceColorRef = visual.emberMesh.instanceColor;

    const statsTarget = {
      visible: false,
      heatFactor: 0,
      machNumber: 0,
      corridorStatus: 'OPTIMAL' as const,
      isVhfBlackout: false,
      shockConeAngleRad: 0,
      flicker: 0,
      lightIntensity: 0,
      emberCount: 0,
    };

    for (let i = 0; i < 120; i++) {
      visual.update({
        heatFactor: 0.4 + 0.5 * Math.sin(i * 0.1),
        machNumber: 2.0 + (i % 5),
        corridorStatus: i % 3 === 0 ? 'STEEP' : i % 3 === 1 ? 'SHALLOW' : 'OPTIMAL',
        isVhfBlackout: i % 2 === 0,
        dt: 1 / 120,
      });
    }

    expect(visual.innerMaterial.uniforms.uCoreColor.value).toBe(innerCoreRef);
    expect(visual.innerMaterial.uniforms.uMidColor.value).toBe(innerMidRef);
    expect(visual.outerMaterial.uniforms.uLeadingColor.value).toBe(outerLeadRef);
    expect(visual.outerMaterial.uniforms.uWakeColor.value).toBe(outerWakeRef);
    expect(visual.cockpitLight.color).toBe(lightColorRef);
    expect(visual.emberMesh.instanceMatrix.array).toBe(matrixBufRef);
    expect((visual.emberMesh.geometry.getAttribute('aAlpha') as THREE.InstancedBufferAttribute).array).toBe(
      alphaBufRef
    );
    expect(visual.emberMesh.instanceColor).toBe(instanceColorRef);

    expect(visual.getStats(statsTarget)).toBe(statsTarget);
    visual.dispose();
  });

  it('disposes cleanly and idempotently and ignores update/reset after disposal', () => {
    const visual = new ReentryPlasmaVisual();
    visual.update({ heatFactor: 0.85, machNumber: 6.0, corridorStatus: 'STEEP', dt: 1 / 60 });

    const innerGeoSpy = vi.spyOn(visual.innerShellMesh.geometry, 'dispose');
    const outerGeoSpy = vi.spyOn(visual.outerShellMesh.geometry, 'dispose');
    const emberGeoSpy = vi.spyOn(visual.emberMesh.geometry, 'dispose');
    const innerMatSpy = vi.spyOn(visual.innerMaterial, 'dispose');
    const outerMatSpy = vi.spyOn(visual.outerMaterial, 'dispose');
    const emberMatSpy = vi.spyOn(visual.emberMaterial, 'dispose');
    const emberMeshSpy = vi.spyOn(visual.emberMesh, 'dispose');

    visual.dispose();
    visual.dispose();
    visual.dispose();

    expect(visual.isDisposed()).toBe(true);
    expect(visual.isVisible()).toBe(false);
    expect(visual.root.children.length).toBe(0);
    expect(visual.cockpitLight.intensity).toBe(0);
    expect(visual.cockpitLight.visible).toBe(false);

    expect(innerGeoSpy).toHaveBeenCalledTimes(1);
    expect(outerGeoSpy).toHaveBeenCalledTimes(1);
    expect(emberGeoSpy).toHaveBeenCalledTimes(1);
    expect(innerMatSpy).toHaveBeenCalledTimes(1);
    expect(outerMatSpy).toHaveBeenCalledTimes(1);
    expect(emberMatSpy).toHaveBeenCalledTimes(1);
    expect(emberMeshSpy).toHaveBeenCalledTimes(1);

    // Post-dispose calls must remain safe no-ops
    visual.update({ heatFactor: 1.0, machNumber: 8.0, corridorStatus: 'STEEP', isVhfBlackout: true });
    visual.reset();
    expect(visual.isVisible()).toBe(false);
    expect(visual.cockpitLight.intensity).toBe(0);
  });

  it('keeps both ember endpoints, cylinder walls, and transformed vertices >= 1.70m outside canopy exclusion across all 216 (heat, mach, blackout) configs', () => {
    const visual = new ReentryPlasmaVisual();
    const heats = [0.04, 0.14, 0.28, 0.42, 0.56, 0.70, 0.82, 0.92, 1.0];
    const machs = [0.0, 0.6, 1.0, 1.5, 2.2, 3.0, 4.0, 5.5, 7.0, 9.0, 11.5, 14.0];
    const blackouts = [false, true];
    const corridors: Array<'OPTIMAL' | 'STEEP' | 'SHALLOW'> = ['OPTIMAL', 'STEEP', 'SHALLOW'];

    expect(heats.length * machs.length * blackouts.length).toBe(216);

    const instMat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const samplePt = new THREE.Vector3();
    const localVert = new THREE.Vector3();
    const worldVert = new THREE.Vector3();
    const posAttr = visual.emberMesh.geometry.getAttribute('position') as THREE.BufferAttribute;

    let comboIdx = 0;
    let minWallR = Infinity;
    let minVertexR = Infinity;
    let minShellR = Infinity;
    let wallViolations = 0;
    let vertexViolations = 0;
    let shellViolations = 0;
    let checkedSamples = 0;
    let worstDesc = '';
    let worstShellDesc = '';

    for (const heatFactor of heats) {
      for (const machNumber of machs) {
        for (const isVhfBlackout of blackouts) {
          const corridorStatus = corridors[comboIdx % corridors.length];
          comboIdx++;
          visual.update({
            heatFactor,
            machNumber,
            corridorStatus,
            isVhfBlackout,
            dt: 0.08,
          });

          for (let i = 0; i < visual.emberCount; i++) {
            visual.emberMesh.getMatrixAt(i, instMat);
            instMat.decompose(pos, quat, scale);
            dir.set(0, 0, 1).applyQuaternion(quat).normalize();
            const halfLen = scale.z * 0.5;
            const wallRadius = 0.075 * scale.x;

            // Check fore-tip (-halfLen), aft-tip (+halfLen), and interior axial samples
            for (let sIdx = 0; sIdx <= 10; sIdx++) {
              const s = -1 + (sIdx / 10) * 2;
              samplePt.copy(pos).addScaledVector(dir, s * halfLen);
              if (samplePt.z > REENTRY_CANOPY_EXCLUSION_Z) {
                checkedSamples++;
                const wallR = Math.hypot(samplePt.x, samplePt.y) - wallRadius;
                if (wallR < minWallR) {
                  minWallR = wallR;
                  worstDesc = `heat=${heatFactor} mach=${machNumber} bo=${isVhfBlackout} i=${i} s=${s} z=${samplePt.z.toFixed(3)}`;
                }
                if (wallR < 1.75) wallViolations++;
              }
            }

            // Check every actual transformed cylinder vertex (including tilted fore/aft endcaps)
            for (let v = 0; v < posAttr.count; v++) {
              localVert.fromBufferAttribute(posAttr, v);
              worldVert.copy(localVert).applyMatrix4(instMat);
              if (worldVert.z > REENTRY_CANOPY_EXCLUSION_Z) {
                const vr = Math.hypot(worldVert.x, worldVert.y);
                if (vr < minVertexR) minVertexR = vr;
                if (vr < 1.75) vertexViolations++;
              }
            }
          }

          // Check inner and outer shell vertex clearance across z > REENTRY_CANOPY_EXCLUSION_Z
          for (const [shell, maxDisp] of [
            [visual.innerShellMesh, (0.014 + 0.026 * heatFactor) * 1.2],
            [visual.outerShellMesh, 0.032 + 0.055 * heatFactor + (isVhfBlackout ? 0.028 : 0)],
          ] as const) {
            shell.updateMatrix();
            const sPos = shell.geometry.getAttribute('position') as THREE.BufferAttribute;
            for (let v = 0; v < sPos.count; v++) {
              localVert.fromBufferAttribute(sPos, v);
              worldVert.copy(localVert).applyMatrix4(shell.matrix);
              if (worldVert.z > REENTRY_CANOPY_EXCLUSION_Z) {
                const sr = Math.hypot(worldVert.x, worldVert.y) - maxDisp;
                if (sr < minShellR) {
                  minShellR = sr;
                  worstShellDesc = `${shell.name} heat=${heatFactor} mach=${machNumber} bo=${isVhfBlackout} z=${worldVert.z.toFixed(3)}`;
                }
                if (sr < 1.70) shellViolations++;
              }
            }
          }
        }
      }
    }

    expect(comboIdx).toBe(216);
    expect(checkedSamples).toBeGreaterThan(10000);
    expect(wallViolations, `Worst wall clearance: ${minWallR.toFixed(4)}m at ${worstDesc}`).toBe(0);
    expect(vertexViolations, `Worst vertex clearance: ${minVertexR.toFixed(4)}m`).toBe(0);
    expect(shellViolations, `Worst shell clearance: ${minShellR.toFixed(4)}m at ${worstShellDesc}`).toBe(0);
    expect(minWallR).toBeGreaterThanOrEqual(1.75);
    expect(minWallR).toBeGreaterThan(REENTRY_CANOPY_EXCLUSION_RADIUS_M);
    expect(minVertexR).toBeGreaterThanOrEqual(1.75);
    expect(minShellR).toBeGreaterThanOrEqual(1.70);

    visual.dispose();
  });
});
