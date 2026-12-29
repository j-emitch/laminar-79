import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { expeditionSky } from '../src/render/expeditionSky';
import { FluidSimEngine } from '../src/sim/engine';
import { FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { vec3 } from '../src/sim/math';
import {
  computeCurvedHorizonParams,
  DEFAULT_PLANET_RADIUS_M,
  DEFAULT_SCALE_HEIGHT_M,
} from '../src/sim/spaceDynamics';

function launchExpedition(world: FlightWorld = 'calibration') {
  const sim = new FluidSimEngine(1979);
  const enc = region(world);
  sim.initWorld({
    ...enc,
    encounterId: world,
    expedition: true,
    spawns: [
      {
        id: 'p',
        name: 'Pilot',
        tier: 'sol_drifter',
        isPlayer: true,
        autoTrim: true,
        upgrades: {
          governorStripped: false,
          harmonicCapacitor: false,
          counterRotatingRotor: false,
          vortexSculptor: false,
        },
        pos: enc.playerSpawnPos,
        vel: enc.playerSpawnVel,
      },
    ],
  });
  return sim;
}

function stripGlslComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

function parseGlslUniformNames(cleanGlsl: string): string[] {
  const names: string[] = [];
  const re = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[A-Za-z_]\w*\s+([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleanGlsl)) !== null) {
    for (const raw of match[1].split(',')) {
      const parsed = /^\s*([A-Za-z_]\w*)(?:\s*\[[^\]]*\])?\s*$/.exec(raw);
      if (parsed) names.push(parsed[1]);
    }
  }
  return names;
}

function findInvertedSmoothsteps(cleanGlsl: string): string[] {
  const bad: string[] = [];
  const constNum = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
  const re = /\bsmoothstep\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleanGlsl)) !== null) {
    let idx = match.index + match[0].length;
    let depth = 1;
    const args: string[] = [];
    let cur = '';
    while (idx < cleanGlsl.length && depth > 0) {
      const ch = cleanGlsl[idx];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          args.push(cur.trim());
          break;
        }
      } else if (ch === ',' && depth === 1) {
        args.push(cur.trim());
        cur = '';
        idx++;
        continue;
      }
      cur += ch;
      idx++;
    }
    if (args.length === 3 && constNum.test(args[0]) && constNum.test(args[1])) {
      if (Number(args[0]) > Number(args[1])) {
        bad.push(`smoothstep(${args[0]}, ${args[1]}, ${args[2]})`);
      }
    }
  }
  return bad;
}

function disposeSky(sky: ReturnType<typeof expeditionSky>) {
  sky.mesh.geometry.dispose();
  (sky.mesh.material as THREE.Material).dispose();
}

describe('expeditionSky D8 analytic Rayleigh/Mie curved horizon', () => {
  it('preserves uProgress and uDirection contracts across outbound, inbound, and abort transitions', () => {
    const sim = launchExpedition('calibration');
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    const sky = expeditionSky(sim);
    const mat = sky.mesh.material as THREE.ShaderMaterial;

    expect(mat.uniforms.uProgress).toBeDefined();
    expect(mat.uniforms.uDirection).toBeDefined();

    // Northbound circuit climb
    f.destination = 'twin_mirrors';
    f.transit = 0.64;
    sky.update(vec3(0, 1400, -400));
    expect(mat.uniforms.uDirection.value).toBe(-1);
    expect(mat.uniforms.uProgress.value).toBeCloseTo(0.64, 6);
    expect(mat.uniforms.uOpposite.value).toBe(0);

    // Southbound circuit climb
    f.destination = 'free_flight';
    f.transit = 0.42;
    sky.update(vec3(0, 1400, 400));
    expect(mat.uniforms.uDirection.value).toBe(1);
    expect(mat.uniforms.uProgress.value).toBeCloseTo(0.42, 6);

    // Inbound descent forces uProgress = 1 and respects arrivalSign
    sim.passage.inbound = true;
    sim.passage.arrivalSign = -1;
    sky.update(vec3(0, 1100, 0));
    expect(mat.uniforms.uDirection.value).toBe(-1);
    expect(mat.uniforms.uProgress.value).toBe(1);

    // Solo flight vacuum renderOrder=-1 and scale=180 above Kármán so reentryPlasma (7/8/9) & canopyGlass (4) stay visible
    expect(f.chorus).toBeFalsy();
    sky.update(vec3(0, 1400, 0));
    expect(mat.uniforms.uBlend.value).toBeGreaterThanOrEqual(0.99);
    expect(sky.mesh.renderOrder).toBe(-1);
    expect(sky.mesh.scale.x).toBe(180);

    // Below Kármán (uBlend < 0.99), solo sky stays in veil order=20, scale=1
    sky.update(vec3(0, 800, 0));
    expect(mat.uniforms.uBlend.value).toBeLessThan(0.99);
    expect(sky.mesh.renderOrder).toBe(20);
    expect(sky.mesh.scale.x).toBe(1);

    disposeSky(sky);
  });

  it('drives angular limb contraction and Milky Way/Rayleigh uniforms from computeCurvedHorizonParams', () => {
    const sim = launchExpedition('calibration');
    const sky = expeditionSky(sim);
    const mat = sky.mesh.material as THREE.ShaderMaterial;
    const u = mat.uniforms;
    const initialRef = sky.horizonParams;

    const altitudes = [0, 600, 950, 1200, 1800, 2600];
    let prevSinTheta = Infinity;
    let prevDip = -Infinity;

    for (const alt of altitudes) {
      sky.update(vec3(0, alt, 0));
      const expected = computeCurvedHorizonParams(
        alt,
        sim.gravity.system.planetRadiusMeters,
        sim.atmoProfile.scaleHeightM
      );
      expect(sky.horizonParams).toBe(initialRef);
      expect(u.uSinTheta.value).toBeCloseTo(expected.sinTheta, 12);
      expect(u.uHorizonDip.value).toBeCloseTo(expected.horizonDipRad, 12);
      expect(u.uRayleighBlend.value).toBeCloseTo(expected.rayleighBlend, 12);
      expect(u.uStarfieldBlend.value).toBeCloseTo(expected.starfieldBlend, 12);
      expect(u.uLimbGlow.value).toBeCloseTo(expected.limbGlow, 12);

      expect(u.uSinTheta.value).toBeLessThan(prevSinTheta);
      expect(u.uHorizonDip.value).toBeGreaterThan(prevDip);
      prevSinTheta = u.uSinTheta.value;
      prevDip = u.uHorizonDip.value;
    }

    // Above Karman: Milky Way emerges fully while Rayleigh wash clears toward orbital black
    sky.update(vec3(0, 600, 0));
    expect(u.uKarmanFactor.value).toBe(0);
    expect(u.uStarfieldBlend.value).toBeLessThan(0.5);

    sky.update(vec3(0, 1450, 0));
    expect(u.uKarmanFactor.value).toBe(1);
    expect(u.uStarfieldBlend.value).toBe(1);
    expect(u.uRayleighBlend.value).toBe(0);
    expect(u.uLimbGlow.value).toBeGreaterThan(0.8);

    disposeSky(sky);
  });

  it('supports optional planetRadiusM, scaleHeightM, biome colors, and safe Aurelia fallbacks', () => {
    const sim = launchExpedition('calibration');

    const defaultSky = expeditionSky(sim);
    const defaultU = (defaultSky.mesh.material as THREE.ShaderMaterial).uniforms;
    defaultSky.update(vec3(0, 1200, 0));
    expect(defaultU.uHorizonBase.value.getHex()).toBe(0x35517a);
    expect(defaultU.uHorizonAccent.value.getHex()).toBe(0xe1f8ff);

    const smallSky = expeditionSky(sim, undefined, {
      planetRadiusM: 4_800_000,
      scaleHeightM: 6_200,
      biomeBaseColor: 0x112233,
      biomeAccentColor: 0xffaa44,
      atmosphereColor: 0x4488cc,
      sunDir: vec3(2, 1, -2),
    });
    const smallU = (smallSky.mesh.material as THREE.ShaderMaterial).uniforms;
    smallSky.update(vec3(0, 1200, 0));

    const expectedSmall = computeCurvedHorizonParams(1200, 4_800_000, 6_200);
    expect(smallU.uSinTheta.value).toBeCloseTo(expectedSmall.sinTheta, 12);
    expect(smallU.uSinTheta.value).toBeLessThan(defaultU.uSinTheta.value);
    expect(smallU.uHorizonDip.value).toBeGreaterThan(defaultU.uHorizonDip.value);
    expect(smallU.uHorizonBase.value.getHex()).toBe(0x112233);
    expect(smallU.uHorizonAccent.value.getHex()).toBe(0xffaa44);
    expect(smallU.uAir.value.getHex()).toBe(0x4488cc);
    expect(smallU.uSunDir.value.length()).toBeCloseTo(1, 6);

    // Degenerate/non-finite overrides fall back cleanly to Aurelia defaults
    const badSky = expeditionSky(sim, undefined, {
      planetRadiusM: Number.NaN,
      scaleHeightM: -100,
      sunDir: vec3(0, 0, 0),
    });
    const badU = (badSky.mesh.material as THREE.ShaderMaterial).uniforms;
    badSky.update(vec3(0, 1200, 0));
    const expectedAurelia = computeCurvedHorizonParams(
      1200,
      DEFAULT_PLANET_RADIUS_M,
      DEFAULT_SCALE_HEIGHT_M
    );
    expect(badU.uSinTheta.value).toBeCloseTo(expectedAurelia.sinTheta, 12);
    expect(badU.uSunDir.value.length()).toBeCloseTo(1, 6);
    expect(Number.isFinite(badU.uHorizonDip.value)).toBe(true);

    disposeSky(defaultSky);
    disposeSky(smallSky);
    disposeSky(badSky);
  });

  it('tracks rotating biome palette tints and normalized sunDir across all 8 worlds', () => {
    const seenBaseHex = new Set<number>();
    const seenTypes = new Set<number>();

    for (const world of FLIGHT_WORLDS) {
      const sim = launchExpedition(world);
      const sky = expeditionSky(sim);
      const u = (sky.mesh.material as THREE.ShaderMaterial).uniforms;
      sky.update(vec3(0, 1500, 0));

      expect(Number.isFinite(u.uSinTheta.value)).toBe(true);
      expect(u.uSinTheta.value).toBeGreaterThan(0);
      expect(u.uSinTheta.value).toBeLessThan(1);
      expect(u.uSunDir.value.length()).toBeCloseTo(1, 6);
      seenBaseHex.add(u.uHorizonBase.value.getHex());
      seenTypes.add(u.uHorizonType.value);

      // Lighting preset update refreshes uAir dynamically
      sim.setLightingPreset('alpenglow');
      const prevAir = u.uAir.value.getHex();
      sky.update(vec3(0, 1500, 0));
      expect(u.uAir.value.getHex()).toBe(new THREE.Color(sim.climate.config.skyHorizonHex).getHex());
      expect(Number.isFinite(prevAir)).toBe(true);

      disposeSky(sky);
    }

    expect(seenBaseHex.size).toBe(FLIGHT_WORLDS.length);
    expect(seenTypes.size).toBe(FLIGHT_WORLDS.length);
  });

  it('passes strict GLSL hygiene: zero dead uniforms, zero inverted smoothstep, zero reserved words', () => {
    const sim = launchExpedition('calibration');
    const sky = expeditionSky(sim);
    const mat = sky.mesh.material as THREE.ShaderMaterial;

    const cleanVert = stripGlslComments(mat.vertexShader);
    const cleanFrag = stripGlslComments(mat.fragmentShader);
    const combined = `${cleanVert}\n${cleanFrag}`;

    const vertUniforms = parseGlslUniformNames(cleanVert);
    const fragUniforms = parseGlslUniformNames(cleanFrag);
    const declared = [...vertUniforms, ...fragUniforms];
    expect(declared.length).toBeGreaterThan(25);

    // Every declared uniform must be referenced in executable GLSL
    const dead: string[] = [];
    for (const name of declared) {
      const matches = combined.match(new RegExp(`\\b${name}\\b`, 'g'));
      if (!matches || matches.length <= 1) dead.push(name);
    }
    expect(dead).toEqual([]);

    // Every key registered in material.uniforms must actually be declared in GLSL
    const unusedKeys = Object.keys(mat.uniforms).filter((k) => !declared.includes(k));
    expect(unusedKeys).toEqual([]);

    // Zero inverted smoothstep(a > b)
    expect(findInvertedSmoothsteps(cleanVert)).toEqual([]);
    expect(findInvertedSmoothsteps(cleanFrag)).toEqual([]);

    // Zero GLSL ES reserved words
    const reservedRe = /\b(active|input|output|filter|sample|half|fixed)\b/g;
    expect(cleanVert.match(reservedRe)).toBeNull();
    expect(cleanFrag.match(reservedRe)).toBeNull();

    // Verify D8 analytic curved-horizon equations are wired in GLSL
    expect(cleanFrag).toContain('uSinTheta');
    expect(cleanFrag).toContain('uHorizonDip');
    expect(cleanFrag).toContain('uRayleighBlend');
    expect(cleanFrag).toContain('uStarfieldBlend');
    expect(cleanFrag).toContain('uLimbGlow');
    expect(cleanFrag).toContain('uKarmanFactor');
    expect(cleanFrag).toContain('rayleighPhase');
    expect(cleanFrag).toContain('miePhase');
    expect(cleanFrag).toContain('twilightBand');
    expect(cleanFrag).toContain('mwSpine');

    disposeSky(sky);
  });
});
