import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { JourneymanAudioEngine, MIN_AUDIO_GAIN } from '../src/audio/journeymanAudio';
import { ON_FOOT_NEAR_PLANE_M } from '../src/pilot/pilotConstants';
import {
  buildWorldInteractionsVisual,
  THIN_ICE_FRAG,
  THIN_ICE_VERT,
} from '../src/render/worldInteractionsVisual';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { getTerrainPreset } from '../src/sim/terrain';
import { buildWorldInteractables } from '../src/sim/worldInteractions';

const REPO_ROOT = path.resolve(__dirname, '..');

function createMinimalAudioContext(): AudioContext {
  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime(v: number) {
      this.value = v;
    },
    setTargetAtTime(v: number) {
      this.value = v;
    },
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    cancelScheduledValues() {},
  });
  const makeNode = (extra: Record<string, unknown> = {}) => ({
    connect(dest: unknown) {
      return dest;
    },
    disconnect() {},
    onended: null,
    ...extra,
  });
  const ctx = {
    state: 'running' as AudioContextState,
    sampleRate: 48000,
    currentTime: 10.0,
    destination: makeNode(),
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createGain: () => makeNode({ gain: makeParam(1) }),
    createBiquadFilter: () =>
      makeNode({
        type: 'lowpass',
        frequency: makeParam(800),
        Q: makeParam(1),
        gain: makeParam(0),
      }),
    createOscillator: () =>
      makeNode({
        type: 'sine',
        frequency: makeParam(440),
        start() {},
        stop() {},
      }),
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (c: number) => data[c],
      };
    },
    createBufferSource: () =>
      makeNode({
        buffer: null,
        loop: false,
        start() {},
        stop() {},
      }),
    createStereoPanner: () => makeNode({ pan: makeParam(0) }),
    createConvolver: () => makeNode({ buffer: null }),
    createDynamicsCompressor: () =>
      makeNode({
        threshold: makeParam(-12),
        knee: makeParam(16),
        ratio: makeParam(4),
        attack: makeParam(0.004),
        release: makeParam(0.16),
      }),
  };
  return ctx as unknown as AudioContext;
}

describe('Round 18 D9 P1 + D8 P2 + D3/D4/D7 P2 fixes', () => {
  it('[D8 P2] suppresses reentry roar when suppressReentryRoar is true while ramping VHF static across 0.24..0.42 up to 0.055 before blackout 0.20', () => {
    const engine = new JourneymanAudioEngine(createMinimalAudioContext());

    // Normal mode (suppressReentryRoar omitted/false): roar is audible at heat 0.35
    engine.update({ reentryHeatFactor: 0.35, isVhfBlackout: false }, 1 / 60);
    expect(engine.getTelemetry().reentryGain).toBeGreaterThan(0.05);

    // Suppressed roar: reentryGain stays at floor while VHF static ramps smoothly across (0.24, 0.42)
    engine.update(
      { reentryHeatFactor: 0.24, suppressReentryRoar: true, isVhfBlackout: false },
      1 / 60
    );
    expect(engine.getTelemetry().reentryGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vhfStaticGain).toBe(MIN_AUDIO_GAIN);

    engine.update(
      { reentryHeatFactor: 0.33, suppressReentryRoar: true, isVhfBlackout: false },
      1 / 60
    );
    expect(engine.getTelemetry().reentryGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vhfStaticGain).toBeCloseTo(0.0275, 4);

    engine.update(
      { reentryHeatFactor: 0.42, suppressReentryRoar: true, isVhfBlackout: false },
      1 / 60
    );
    expect(engine.getTelemetry().reentryGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vhfStaticGain).toBeCloseTo(0.055, 4);

    // Full VHF blackout still jumps to 0.20 while roar stays suppressed
    engine.update(
      { reentryHeatFactor: 0.85, suppressReentryRoar: true, isVhfBlackout: true },
      1 / 60
    );
    expect(engine.getTelemetry().reentryGain).toBe(MIN_AUDIO_GAIN);
    expect(engine.getTelemetry().vhfStaticGain).toBeCloseTo(0.20, 4);

    // Verify main.ts wires heatFactor + suppressReentryRoar=true on aircraft and clears it on all 4 non-aircraft paths
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    expect(mainSrc).toContain('jAudio.reentryHeatFactor = heatFactor;');
    expect(mainSrc).toContain('jAudio.suppressReentryRoar = true;');
    const clearMatches = mainSrc.match(/jAudio\.suppressReentryRoar = false;/g) ?? [];
    expect(clearMatches.length).toBe(4);
  });

  it('[D9 P1] gates mount/dismount foley vs hydraulic gear cue with zero double-stacking and correct exterior direction', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');

    const footStart = mainSrc.indexOf("if (fromMode === 'aircraft' && toMode === 'on_foot')");
    const speederStart = mainSrc.indexOf(
      "if (fromMode === 'aircraft' && (toMode === 'hoverboard' || toMode === 'windsurf'))"
    );
    const completeStart = mainSrc.indexOf('private completeVehicleTransition(');
    expect(footStart).toBeGreaterThan(-1);
    expect(speederStart).toBeGreaterThan(footStart);
    expect(completeStart).toBeGreaterThan(speederStart);

    const airToFoot = mainSrc.slice(footStart, speederStart);
    expect(airToFoot).toContain('this.audio.triggerHydraulicGear?.(true);');
    expect(airToFoot).not.toContain('playMountFoley');

    const remainingStart = mainSrc.indexOf(
      'const activePos =',
      speederStart
    );
    expect(remainingStart).toBeGreaterThan(speederStart);

    const airToSpeeder = mainSrc.slice(speederStart, remainingStart);
    expect(airToSpeeder).toContain('this.audio.triggerHydraulicGear?.(true);');
    expect(airToSpeeder).not.toContain('playMountFoley');

    const exteriorOrBoard = mainSrc.slice(remainingStart, completeStart);
    expect(exteriorOrBoard).toMatch(
      /if\s*\(toMode === 'aircraft'\)\s*\{\s*this\.audio\.triggerHydraulicGear\?\.\(false\);\s*\}\s*else\s*\{\s*this\.audio\.playMountFoley\(toMode === 'on_foot' \? 'dismount' : 'mount', toMode\);\s*\}/
    );
    expect(exteriorOrBoard).not.toContain("triggerHydraulicGear?.(toMode !== 'aircraft')");
  });

  it('[D9 P2] keeps visor-wipe as a single interactable foley cue without redundant CRT click', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    const vwIdx = mainSrc.indexOf('} else if (ev.visorWipe) {');
    expect(vwIdx).toBeGreaterThan(-1);
    const vwEnd = mainSrc.indexOf('} else {', vwIdx + 10);
    expect(vwEnd).toBeGreaterThan(vwIdx);
    const visorBranch = mainSrc.slice(vwIdx, vwEnd);
    expect(visorBranch).toContain("this.audio.triggerInteractableCue?.('generic');");
    expect(visorBranch).not.toContain('playCockpitFoley');
  });

  it('[D7 P2] guards toggleAtlas() against opening during boarding and uses shared ON_FOOT_NEAR_PLANE_M', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    expect(mainSrc).toContain("import { ON_FOOT_NEAR_PLANE_M } from './pilot/pilotConstants';");
    expect(mainSrc).toContain('private static readonly ON_FOOT_NEAR_PLANE = ON_FOOT_NEAR_PLANE_M;');
    expect(ON_FOOT_NEAR_PLANE_M).toBe(0.13);

    const atlasFnIdx = mainSrc.indexOf('private toggleAtlas(): void {');
    expect(atlasFnIdx).toBeGreaterThan(-1);
    const atlasBody = mainSrc.slice(atlasFnIdx, atlasFnIdx + 220);
    expect(atlasBody).toContain("if (!this.atlasOpen && this.sim.getVehicleMode() === 'boarding') return;");
    expect(atlasBody).toContain('this.setAtlasOpen(!this.atlasOpen);');
  });

  it('[D4 P2 & D3 P2] tightens thin-ice waterline skirt fade, suppresses skirt highlights, keeps GLSL clean, and exposes live setSunDir()', () => {
    expect(THIN_ICE_FRAG).toContain('float skirtFade = smoothstep(0.46, 0.92, vVerticalAO);');
    expect(THIN_ICE_FRAG).toContain('vec3 fjordSkirtTint = vec3(0.06, 0.19, 0.27);');
    expect(THIN_ICE_FRAG).toContain('clamp(primaryCrack + secondaryCrack, 0.0, 1.0) * (1.0 - isSkirt);');
    expect(THIN_ICE_FRAG).toContain('litIce += crackGlow * crackTotal * (0.20 + 0.22 * loadVal) * min(uMaxEmissive / 0.65, 1.0) * (1.0 - isSkirt);');
    expect(THIN_ICE_FRAG).toContain('litIce += vec3(0.68, 0.86, 0.94) * shardRim * min(uMaxEmissive, 0.52) * (1.0 - isSkirt);');
    expect(THIN_ICE_FRAG).toContain('litIce = mix(litIce, fjordSkirtTint, isSkirt * (1.0 - skirtFade) * 0.72);');

    const reservedRe = /\b(active|input|output|filter|sample|half|fixed|flat|centroid|patch)\b/g;
    const smoothRe = /\bsmoothstep\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,/g;
    const uniformRe = /\buniform\s+\w+\s+(\w+)\s*;/g;
    for (const [label, src] of [
      ['THIN_ICE_VERT', THIN_ICE_VERT],
      ['THIN_ICE_FRAG', THIN_ICE_FRAG],
    ] as const) {
      const clean = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
      expect(clean.match(reservedRe) ?? [], label).toEqual([]);
      smoothRe.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = smoothRe.exec(clean)) !== null) {
        expect(Number(sm[1]), label).toBeLessThan(Number(sm[2]));
      }
      uniformRe.lastIndex = 0;
      let um: RegExpExecArray | null;
      while ((um = uniformRe.exec(clean)) !== null) {
        const refs = clean.match(new RegExp(`\\b${um[1]}\\b`, 'g')) ?? [];
        expect(refs.length, `${label} dead uniform ${um[1]}`).toBeGreaterThan(1);
      }
    }

    const terrain = new RegionTerrain(getTerrainPreset('aurora_fjord'));
    terrain.extended = true;
    const reg = buildWorldInteractables(
      'borealis_fjord',
      (x, z) => terrain.heightAt(x, z),
      (x, z) => terrain.waterHeightAt(x, z)
    );
    const handle = buildWorldInteractionsVisual(reg);
    expect(typeof handle.setSunDir).toBe('function');
    expect(handle.thinIceMaterial).not.toBeNull();
    expect(handle.emissiveMaterial).not.toBeNull();

    handle.setSunDir?.({ x: 3, y: 4, z: 0 });
    const iceSun = handle.thinIceMaterial!.uniforms.uSunDir.value;
    const emSun = handle.emissiveMaterial!.uniforms.uSunDir.value;
    expect(iceSun).toBe(emSun);
    expect(iceSun.x).toBeCloseTo(0.6, 5);
    expect(iceSun.y).toBeCloseTo(0.8, 5);
    expect(iceSun.z).toBeCloseTo(0.0, 5);

    // Non-finite input preserves prior valid unit vector
    handle.setSunDir?.({ x: Number.NaN, y: 1, z: 0 });
    expect(iceSun.x).toBeCloseTo(0.6, 5);
    expect(iceSun.y).toBeCloseTo(0.8, 5);

    // Zero-length vector falls back cleanly to a normalized non-zero sun direction
    handle.setSunDir?.({ x: 0, y: 0, z: 0 });
    expect(Math.hypot(iceSun.x, iceSun.y, iceSun.z)).toBeCloseTo(1.0, 5);

    // Disposed handle ignores updates
    const prevX = iceSun.x;
    handle.dispose();
    handle.setSunDir?.({ x: -1, y: 0, z: 0 });
    expect(iceSun.x).toBeCloseTo(prevX, 5);
  });
});
