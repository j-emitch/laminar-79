import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { buildCockpitForTier, disposeCockpitStaticTextureCaches } from '../src/cockpit/cockpitBuilder';
import { createCanopyGlass } from '../src/cockpit/canopyGlass';
import {
  attachCanopyMicroSheen,
  computeExteriorAmbientBounce,
  createAmbientBounceSample,
  createCockpitMicroRealism,
  createTactileSwitchRecoil,
  resetSwitchRecoil,
  stepSwitchRecoil,
  triggerSwitchRecoil,
} from '../src/cockpit/cockpitMicroRealism';
import { getClimatePreset } from '../src/sim/climate';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FluidSimEngine } from '../src/sim/engine';
import type { AircraftState, CraftTierId, SimSignals } from '../src/sim/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubCanvasDocument(): void {
  const gradient = () => ({ addColorStop() {} });
  const ctx = new Proxy(
    {
      font: '',
      createLinearGradient: gradient,
      createRadialGradient: gradient,
      createImageData(w: number, h: number) {
        return { data: new Uint8ClampedArray(4 * w * h) };
      },
      measureText() {
        return { width: 8 };
      },
    },
    { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }
  );
  vi.stubGlobal('document', {
    createElement: () => ({ width: 256, height: 256, getContext: () => ctx }),
  });
}

function createSimForTier(
  tier: CraftTierId
): { craft: AircraftState; signals: SimSignals } {
  const sim = new FluidSimEngine(1979);
  const world = region('grand_harmonic');
  sim.initWorld({
    ...world,
    encounterId: world.id,
    spawns: [
      {
        id: 'p',
        name: 'P',
        tier,
        isPlayer: true,
        autoTrim: true,
        upgrades: createDefaultDossier().upgrades,
        pos: world.playerSpawnPos,
        vel: world.playerSpawnVel,
      },
    ],
  });
  const signals = sim.step({});
  const craft = sim.getPlayer()!;
  return { craft, signals };
}

function countDrawables(root: THREE.Object3D): { total: number; shadowCasters: number; lights: number } {
  let total = 0;
  let shadowCasters = 0;
  let lights = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Light) lights += 1;
    if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
      total += 1;
      if (obj.castShadow) shadowCasters += 1;
    }
  });
  return { total, shadowCasters, lights };
}

function collectStaticCanvasTextureUuids(root: THREE.Object3D, excludeTex: THREE.Texture): Set<string> {
  const uuids = new Set<string>();
  const addTex = (tex: unknown) => {
    if (tex instanceof THREE.CanvasTexture && tex !== excludeTex) uuids.add(tex.uuid);
  };
  root.traverse((obj) => {
    const rawMat = (obj as { material?: unknown }).material;
    const mats = Array.isArray(rawMat) ? rawMat : rawMat ? [rawMat] : [];
    for (const m of mats) {
      if (m instanceof THREE.ShaderMaterial) {
        for (const u of Object.values(m.uniforms)) addTex(u?.value);
      } else if (m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshBasicMaterial) {
        addTex(m.map);
        if (m instanceof THREE.MeshStandardMaterial) {
          addTex(m.normalMap);
          addTex(m.bumpMap);
          addTex(m.roughnessMap);
          addTex(m.metalnessMap);
          addTex(m.emissiveMap);
          addTex(m.alphaMap);
        }
      }
    }
  });
  return uuids;
}

function disposeCockpitResources(cockpit: ReturnType<typeof buildCockpitForTier>): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const insts = new Set<THREE.InstancedMesh>();
  const lights = new Set<THREE.Light>();
  cockpit.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) insts.add(obj);
    if (obj instanceof THREE.Light) lights.add(obj);
    if ((obj as THREE.Mesh).geometry instanceof THREE.BufferGeometry) geos.add((obj as THREE.Mesh).geometry);
    const rawMat = (obj as { material?: unknown }).material;
    if (Array.isArray(rawMat)) {
      for (const m of rawMat) if (m instanceof THREE.Material) mats.add(m);
    } else if (rawMat instanceof THREE.Material) {
      mats.add(rawMat);
    }
  });
  for (const l of lights) l.dispose();
  for (const i of insts) i.dispose();
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose();
  cockpit.crt.texture.dispose();
  if (cockpit.disposableTextures) {
    for (const t of cockpit.disposableTextures) t.dispose();
  }
  cockpit.pilotRig.dispose();
}

function findCanopyMaterial(root: THREE.Object3D): THREE.ShaderMaterial {
  let found: THREE.ShaderMaterial | null = null;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) {
      if ('uMicroFrostSheen' in obj.material.uniforms) found = obj.material;
    }
  });
  expect(found, 'patched canopy ShaderMaterial').not.toBeNull();
  return found!;
}

describe('D5 cockpit micro-realism', () => {
  it('enforces drawable, shadow-caster, pilot-rig, light-count, and pass-2 CanvasTexture budgets across all 4 tiers', () => {
    stubCanvasDocument();
    disposeCockpitStaticTextureCaches();

    for (const tier of CRAFT_TIER_IDS) {
      const pass1 = buildCockpitForTier(tier);
      const pass1Tex = collectStaticCanvasTextureUuids(pass1.root, pass1.crt.texture);
      expect(pass1.microRealism?.canopyPatched, `${tier} canopyPatched`).toBe(true);
      disposeCockpitResources(pass1);

      const pass2 = buildCockpitForTier(tier);
      const stats = countDrawables(pass2.root);
      expect(stats.total, `${tier} total drawables`).toBeLessThanOrEqual(145);
      expect(stats.shadowCasters, `${tier} shadow casters`).toBeLessThanOrEqual(24);
      expect(stats.lights, `${tier} interior lights`).toBe(4);

      const pilotStats = countDrawables(pass2.pilotRig.group);
      expect(pilotStats.total, `${tier} pilotRig drawables`).toBeLessThanOrEqual(36);
      expect(pilotStats.shadowCasters, `${tier} pilotRig shadow casters`).toBeLessThanOrEqual(4);

      const pass2Tex = collectStaticCanvasTextureUuids(pass2.root, pass2.crt.texture);
      const delta = [...pass2Tex].filter((u) => !pass1Tex.has(u));
      expect(delta.length, `${tier} pass-2 static CanvasTexture delta`).toBe(0);

      disposeCockpitResources(pass2);
    }
  });

  it('patches canopy micro-sheen idempotently with zero dead uniforms, zero inverted smoothsteps, and zero reserved GLSL words', () => {
    stubCanvasDocument();
    const cockpit = buildCockpitForTier('sol_drifter');
    const canopyMat = findCanopyMaterial(cockpit.root);
    const canopyMesh = (() => {
      let mesh: THREE.Mesh | null = null;
      cockpit.root.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material === canopyMat) mesh = obj;
      });
      return mesh!;
    })();

    const shaderBefore = canopyMat.fragmentShader;
    const secondAttach = attachCanopyMicroSheen(canopyMesh);
    expect(secondAttach.patched).toBe(true);
    expect(canopyMat.fragmentShader).toBe(shaderBefore);

    const microUniforms = ['uMicroFrostSheen', 'uMicroRainSheen', 'uMicroScorchSheen', 'uMicroBounceTint'];
    for (const u of microUniforms) {
      expect(canopyMat.uniforms[u], `uniform ${u} present`).toBeDefined();
      const refs = canopyMat.fragmentShader.match(new RegExp(`\\b${u}\\b`, 'g')) ?? [];
      expect(refs.length, `uniform ${u} declared & referenced`).toBeGreaterThanOrEqual(2);
    }

    const injectedStart = canopyMat.fragmentShader.indexOf('void applyCanopyMicroSheen(');
    const injectedEnd = canopyMat.fragmentShader.indexOf('void main() {');
    expect(injectedStart).toBeGreaterThan(0);
    expect(injectedEnd).toBeGreaterThan(injectedStart);
    const snippet = canopyMat.fragmentShader.slice(injectedStart, injectedEnd);
    expect(canopyMat.fragmentShader).toContain('applyCanopyMicroSheen(accumCol, accumAlpha,');

    const smoothstepRe = /\bsmoothstep\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    let m: RegExpExecArray | null;
    while ((m = smoothstepRe.exec(snippet)) !== null) {
      expect(Number(m[1]), `smoothstep(${m[1]}, ${m[2]})`).toBeLessThan(Number(m[2]));
    }
    const reservedRe = /\b(sample|half|fixed|active|input|output|filter|flat|centroid|patch)\b/;
    expect(reservedRe.test(snippet), 'GLSL reserved words in injected block').toBe(false);

    disposeCockpitResources(cockpit);
  });

  it('computes climate-reactive exterior ambient bounce tints and preserves radiance caps', () => {
    stubCanvasDocument();
    const { craft, signals } = createSimForTier('chronos_dart');
    const sample = createAmbientBounceSample();

    const ocean = getClimatePreset('open_ocean');
    craft.pos.y = ocean.waterLevel + 18;
    craft.aero.seaSprayOnGlass = 0.7;
    craft.aero.reentryHeatFactor = 0;
    craft.aero.karmanFraction = 0.05;
    computeExteriorAmbientBounce(craft, signals, ocean, sample);
    expect(sample.waterFactor).toBeGreaterThan(0.6);
    expect(sample.groundTint.g).toBeGreaterThan(sample.groundTint.r * 0.9);

    const volcano = getClimatePreset('volcanic_caldera');
    craft.pos.y = 180;
    craft.aero.seaSprayOnGlass = 0;
    craft.aero.reentryHeatFactor = 0.85;
    computeExteriorAmbientBounce(craft, signals, volcano, sample);
    expect(sample.volcanicFactor).toBeGreaterThan(0.8);
    expect(sample.groundTint.r).toBeGreaterThan(sample.groundTint.b);

    const aurora = getClimatePreset('polar_aurora');
    craft.aero.reentryHeatFactor = 0;
    craft.aero.karmanFraction = 0.1;
    computeExteriorAmbientBounce(craft, signals, aurora, sample);
    expect(sample.auroraFactor).toBeGreaterThan(0.4);
    expect(sample.skyTint.g).toBeGreaterThan(sample.skyTint.r);

    const desert = getClimatePreset('arid_desert');
    craft.aero.agl = 25;
    const lowDesert = createAmbientBounceSample();
    computeExteriorAmbientBounce(craft, signals, desert, lowDesert);
    craft.aero.agl = 900;
    const highDesert = createAmbientBounceSample();
    computeExteriorAmbientBounce(craft, signals, desert, highDesert);
    expect(lowDesert.bounceMix).toBeGreaterThan(highDesert.bounceMix);

    craft.aero.karmanFraction = 0.95;
    computeExteriorAmbientBounce(craft, signals, aurora, sample);
    expect(sample.stratosphericFactor).toBeGreaterThan(0.85);

    const cockpit = buildCockpitForTier('velvet_saucer');
    const hemi = (() => {
      let l: THREE.HemisphereLight | null = null;
      cockpit.root.traverse((o) => {
        if (o instanceof THREE.HemisphereLight) l = o;
      });
      return l!;
    })();
    const accent = (() => {
      const pts: THREE.PointLight[] = [];
      cockpit.root.traverse((o) => {
        if (o instanceof THREE.PointLight) pts.push(o);
      });
      return pts.find((p) => p.position.x < -0.1)!;
    })();
    const dash = (() => {
      const pts: THREE.PointLight[] = [];
      cockpit.root.traverse((o) => {
        if (o instanceof THREE.PointLight) pts.push(o);
      });
      return pts.find((p) => Math.abs(p.position.x) < 0.05)!;
    })();
    const sun = (() => {
      let l: THREE.DirectionalLight | null = null;
      cockpit.root.traverse((o) => {
        if (o instanceof THREE.DirectionalLight) l = o;
      });
      return l!;
    })();

    const baseAccentX = accent.position.x;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.75);
    craft.quat.x = q.x;
    craft.quat.y = q.y;
    craft.quat.z = q.z;
    craft.quat.w = q.w;
    craft.aero.reentryHeatFactor = 0.9;
    cockpit.update(craft, signals, 1 / 60, volcano);

    expect(hemi.intensity).toBeLessThanOrEqual(0.44);
    expect(accent.intensity).toBeLessThanOrEqual(0.24);
    expect(dash.intensity).toBeLessThanOrEqual(0.42);
    expect(sun.intensity).toBeLessThanOrEqual(0.72);
    expect(Math.abs(accent.position.x - baseAccentX)).toBeGreaterThan(0.01);
    expect(Math.abs(accent.position.x - baseAccentX)).toBeLessThanOrEqual(0.08 + 1e-6);

    disposeCockpitResources(cockpit);
  });

  it('ramps frost/rain sheen smoothly, holds persistent re-entry scorch, and resets on simTime rewind', () => {
    stubCanvasDocument();
    const cockpit = buildCockpitForTier('stardust');
    const { craft, signals } = createSimForTier('stardust');
    const micro = cockpit.microRealism!;

    craft.aero.frostOnGlass = 0.85;
    craft.aero.rainOnGlass = 0.7;
    craft.aero.reentryHeatFactor = 0.95;
    craft.aero.tempC = -24;
    craft.aero.humidity = 0.9;
    for (let i = 0; i < 45; i++) {
      signals.simTime = i * 0.03;
      cockpit.update(craft, signals, 0.03, getClimatePreset('polar_aurora'));
    }
    expect(micro.uniforms.uMicroFrostSheen.value).toBeGreaterThan(0.5);
    expect(micro.uniforms.uMicroRainSheen.value).toBeGreaterThan(0.6);
    const peakScorch = micro.uniforms.uMicroScorchSheen.value;
    expect(peakScorch).toBeGreaterThan(0.8);

    // Cool down for 1.2 s: rain/frost clear faster while scorch lingers visibly.
    craft.aero.reentryHeatFactor = 0;
    craft.aero.machNumber = 0.25;
    craft.aero.frostOnGlass = 0;
    craft.aero.rainOnGlass = 0;
    craft.aero.tempC = 18;
    for (let i = 0; i < 40; i++) {
      signals.simTime += 0.03;
      cockpit.update(craft, signals, 0.03, getClimatePreset('alpine_mountains'));
    }
    expect(micro.uniforms.uMicroRainSheen.value).toBeLessThan(0.15);
    expect(micro.uniforms.uMicroScorchSheen.value).toBeGreaterThan(peakScorch * 0.75);

    // Rewinding simTime (retry/new launch) clears transient scorch cleanly.
    signals.simTime = 0.05;
    cockpit.update(craft, signals, 0.016, getClimatePreset('alpine_mountains'));
    expect(micro.uniforms.uMicroScorchSheen.value).toBeLessThan(0.05);

    disposeCockpitResources(cockpit);
  });

  it('provides zero-alloc bounded damped-spring tactile switch recoil with NaN recovery', () => {
    const state = createTactileSwitchRecoil({
      stiffness: 420,
      damping: 20,
      maxOffset: 0.085,
      impulseScale: 2.2,
    });

    // First observed value sets baseline with zero kick.
    expect(stepSwitchRecoil(state, 1 / 60, false, 1)).toBe(0);

    // Flipping triggers crisp overshoot strictly inside mechanical stop.
    let peakAbs = 0;
    for (let i = 0; i < 30; i++) {
      const off = stepSwitchRecoil(state, 1 / 60, true, -1);
      expect(Number.isFinite(off)).toBe(true);
      expect(Math.abs(off)).toBeLessThanOrEqual(0.085);
      peakAbs = Math.max(peakAbs, Math.abs(off));
    }
    expect(peakAbs).toBeGreaterThan(0.015);

    // Settles cleanly back to exact zero.
    for (let i = 0; i < 90; i++) {
      stepSwitchRecoil(state, 1 / 60, true, -1);
    }
    expect(state.offset).toBe(0);
    expect(state.velocity).toBe(0);

    // Direct trigger + huge dt + NaN recovery.
    triggerSwitchRecoil(state, 1, 2.5);
    expect(Number.isFinite(stepSwitchRecoil(state, 5.0))).toBe(true);
    expect(Math.abs(state.offset)).toBeLessThanOrEqual(0.085);
    state.offset = Number.NaN;
    state.velocity = Number.POSITIVE_INFINITY;
    expect(stepSwitchRecoil(state, 1 / 60)).toBe(0);
    expect(stepSwitchRecoil(state, 0)).toBe(0);

    resetSwitchRecoil(state);
    expect(state.initialized).toBe(false);
    expect(state.offset).toBe(0);
  });

  it('drives tactile overshoot and exact resting angles on live cockpit switches and thumb triggers', () => {
    stubCanvasDocument();
    const cockpit = buildCockpitForTier('sol_drifter');
    const { craft, signals } = createSimForTier('sol_drifter');

    // Locate overhead toggle pivots (position.z === 0.013, position.x === +/-0.032) and Sol triggerBtn.
    let antiIcePivot: THREE.Object3D | null = null;
    let lawPivot: THREE.Object3D | null = null;
    let triggerBtn: THREE.Mesh | null = null;
    cockpit.root.traverse((obj) => {
      if (Math.abs(obj.position.z - 0.013) < 1e-4 && Math.abs(obj.position.y + 0.001) < 1e-4) {
        if (Math.abs(obj.position.x + 0.032) < 1e-4) antiIcePivot = obj;
        if (Math.abs(obj.position.x - 0.032) < 1e-4) lawPivot = obj;
      }
      if (
        obj instanceof THREE.Mesh &&
        obj.geometry instanceof THREE.CylinderGeometry &&
        Math.abs(obj.geometry.parameters.radiusTop - 0.0102) < 1e-4
      ) {
        triggerBtn = obj;
      }
    });
    expect(antiIcePivot).not.toBeNull();
    expect(lawPivot).not.toBeNull();
    expect(triggerBtn).not.toBeNull();

    // Warm up baseline state.
    craft.controls.antiIceEnabled = false;
    craft.controls.flightLaw = 'SAS';
    craft.controls.fireHeld = false;
    for (let i = 0; i < 40; i++) cockpit.update(craft, signals, 1 / 60);
    expect(antiIcePivot!.rotation.x).toBeCloseTo(0.38, 2);
    expect(lawPivot!.rotation.x).toBeCloseTo(0.0, 2);

    // Flip anti-ice & law switch and fire trigger; confirm overshoot & bounded plunger travel.
    craft.controls.antiIceEnabled = true;
    craft.controls.flightLaw = 'TRIM_HOLD';
    craft.controls.fireHeld = true;
    let minAntiIceRot = Infinity;
    let minLawRot = Infinity;
    let minTriggerZ = Infinity;
    for (let i = 0; i < 20; i++) {
      cockpit.update(craft, signals, 1 / 60);
      minAntiIceRot = Math.min(minAntiIceRot, antiIcePivot!.rotation.x);
      minLawRot = Math.min(minLawRot, lawPivot!.rotation.x);
      minTriggerZ = Math.min(minTriggerZ, triggerBtn!.position.z);
    }
    expect(minAntiIceRot).toBeLessThan(-0.425);
    expect(minLawRot).toBeLessThan(-0.445);
    expect(minTriggerZ).toBeLessThan(0.0005);
    expect(minTriggerZ).toBeGreaterThanOrEqual(-0.0015);

    // Let switches settle back onto exact detents.
    for (let i = 0; i < 100; i++) cockpit.update(craft, signals, 1 / 60);
    expect(antiIcePivot!.rotation.x).toBeCloseTo(-0.42, 3);
    expect(lawPivot!.rotation.x).toBeCloseTo(-0.44, 3);

    disposeCockpitResources(cockpit);
  });

  it('converges hemiBounce color and groundColor identically at 60 Hz and 144 Hz', () => {
    const runAtRate = (hz: number) => {
      const { craft, signals } = createSimForTier('sol_drifter');
      const volcano = getClimatePreset('volcanic_caldera');
      craft.aero.reentryHeatFactor = 0.8;
      const lights = {
        dashLight: new THREE.PointLight(0x6de4ff, 0.34, 1.5),
        warmAccentLight: new THREE.PointLight(0xe88a58, 0.16, 1.5),
        hemiBounce: new THREE.HemisphereLight(0xb0cfe8, 0x5c6e7c, 0.3),
        sunBounceLight: new THREE.DirectionalLight(0xfff4dc, 0.5),
      };
      const sys = createCockpitMicroRealism({ tier: 'sol_drifter', lights });
      const steps = hz; // exactly 1.0 s simulated
      const dt = 1 / hz;
      for (let i = 0; i < steps; i++) {
        signals.simTime = i * dt;
        sys.update(craft, signals, dt, volcano);
      }
      return {
        sky: lights.hemiBounce.color.clone(),
        ground: lights.hemiBounce.groundColor.clone(),
      };
    };

    const at60 = runAtRate(60);
    const at144 = runAtRate(144);
    expect(Math.abs(at60.sky.r - at144.sky.r)).toBeLessThan(1e-4);
    expect(Math.abs(at60.sky.g - at144.sky.g)).toBeLessThan(1e-4);
    expect(Math.abs(at60.sky.b - at144.sky.b)).toBeLessThan(1e-4);
    expect(Math.abs(at60.ground.r - at144.ground.r)).toBeLessThan(1e-4);
    expect(Math.abs(at60.ground.g - at144.ground.g)).toBeLessThan(1e-4);
    expect(Math.abs(at60.ground.b - at144.ground.b)).toBeLessThan(1e-4);
    // Starting groundColor 0x5c6e7c has linear r ~ 0.107; 1.0 s exponential blend climbs past 0.35 (~0.453)
    expect(at60.ground.r).toBeGreaterThan(0.35);
  });

  it('resets canopyGlass frost, icing, rain, and dust smoothers immediately on climate change', () => {
    const canopy = createCanopyGlass('sol_drifter');
    const mat = canopy.mesh.material as THREE.ShaderMaterial;
    const { craft, signals } = createSimForTier('sol_drifter');
    const borealis = getClimatePreset('polar_aurora');
    const vulcan = getClimatePreset('volcanic_caldera');

    craft.aero.frostOnGlass = 0.9;
    craft.aero.icingFactor = 0.8;
    craft.aero.rainOnGlass = 0.7;
    craft.aero.dustOnGlass = 0.6;
    craft.aero.tempC = -18;
    craft.aero.humidity = 0.9;
    for (let i = 0; i < 60; i++) {
      signals.simTime = i * 0.04;
      canopy.update(craft, { ...signals, frostOnGlass: 0.9, icingFactor: 0.8, rainOnGlass: 0.7, dustOnGlass: 0.6 }, 0.04, borealis);
    }
    expect(Number(mat.uniforms.uFrost.value)).toBeGreaterThan(0.7);
    expect(Number(mat.uniforms.uIcing.value)).toBeGreaterThan(0.6);
    expect(Number(mat.uniforms.uRain.value)).toBeGreaterThan(0.6);
    expect(Number(mat.uniforms.uDust.value)).toBeGreaterThan(0.5);

    // Switch directly to Vulcan (+48°C, clear glass): zero Borealis frost bleed on frame 1!
    craft.aero.frostOnGlass = 0;
    craft.aero.icingFactor = 0;
    craft.aero.rainOnGlass = 0;
    craft.aero.dustOnGlass = 0;
    craft.aero.tempC = 48;
    craft.aero.humidity = 0.1;
    canopy.update(craft, { ...signals, frostOnGlass: 0, icingFactor: 0, rainOnGlass: 0, dustOnGlass: 0, tempC: 48 }, 0.016, vulcan);
    expect(Number(mat.uniforms.uFrost.value)).toBe(0);
    expect(Number(mat.uniforms.uIcing.value)).toBe(0);
    expect(Number(mat.uniforms.uRain.value)).toBe(0);
    expect(Number(mat.uniforms.uDust.value)).toBe(0);

    canopy.mesh.geometry.dispose();
    mat.dispose();
  });
});
