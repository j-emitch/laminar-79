import * as THREE from 'three';
import { getClimatePreset, type ClimateConfig } from '../sim/climate';
import { clamp } from '../sim/math';
import type { AircraftState, CraftTierId, SimSignals } from '../sim/types';

export interface CockpitLightRefs {
  dashLight: THREE.PointLight;
  warmAccentLight: THREE.PointLight;
  hemiBounce: THREE.HemisphereLight;
  sunBounceLight: THREE.DirectionalLight;
}

export interface CanopyMicroSheenUniforms {
  uMicroFrostSheen: THREE.IUniform<number>;
  uMicroRainSheen: THREE.IUniform<number>;
  uMicroScorchSheen: THREE.IUniform<number>;
  uMicroBounceTint: THREE.IUniform<THREE.Color>;
}

export interface TactileSwitchRecoilConfig {
  stiffness?: number;
  damping?: number;
  maxOffset?: number;
  impulseScale?: number;
}

export interface TactileSwitchRecoilState {
  offset: number;
  velocity: number;
  lastTriggerValue: number | boolean | string | null;
  initialized: boolean;
  stiffness: number;
  damping: number;
  maxOffset: number;
  impulseScale: number;
}

export interface AmbientBounceSample {
  skyTint: THREE.Color;
  groundTint: THREE.Color;
  accentTint: THREE.Color;
  bounceMix: number;
  waterFactor: number;
  volcanicFactor: number;
  auroraFactor: number;
  stratosphericFactor: number;
  bankRollRad: number;
}

export interface CockpitMicroRealismOptions {
  tier: CraftTierId;
  canopyMesh?: THREE.Mesh | null;
  lights?: CockpitLightRefs | null;
}

export interface CockpitMicroRealismSystem {
  readonly canopyPatched: boolean;
  readonly uniforms: CanopyMicroSheenUniforms;
  readonly bounceSample: AmbientBounceSample;
  update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig): void;
  resetTransient(): void;
}

const CANOPY_FN_ANCHOR = 'void main() {';
const CANOPY_BODY_ANCHOR =
  '// 7. Dark Vulcanized Rubber Canopy Perimeter Seal Vignette (seats glass naturally into bow & A-pillars)';

const CANOPY_MICRO_FN_GLSL = /* glsl */ `uniform float uMicroFrostSheen;
  uniform float uMicroRainSheen;
  uniform float uMicroScorchSheen;
  uniform vec3 uMicroBounceTint;

  // D5 Micro-Realism Canopy Frost, Rain & Re-Entry Scorch Edge Sheen
  void applyCanopyMicroSheen(
    inout vec3 accumCol,
    inout float accumAlpha,
    vec2 canopyUv,
    float edgeDist,
    float centerClear,
    float fresnel,
    float sunDot,
    float sunAtten,
    float timeSec
  ) {
    float microPerimeter = smoothstep(0.38, 0.96, edgeDist) * (0.14 + 0.86 * centerClear);
    float microBowProx = smoothstep(0.34, 0.50, abs(canopyUv.x - 0.5))
      + smoothstep(0.76, 0.98, canopyUv.y)
      + (1.0 - smoothstep(0.02, 0.24, canopyUv.y)) * 0.72;
    float microEdgeMask = clamp(microPerimeter * 0.72 + microBowProx * 0.34, 0.0, 1.0) * (0.12 + 0.88 * centerClear);
    if (uMicroFrostSheen > 0.01) {
      float fSpark = smoothstep(0.58, 0.94, vnoise(canopyUv * 96.0 + vec2(3.7, 9.1)));
      float frostRim = microEdgeMask * (0.28 + 0.72 * fresnel) * uMicroFrostSheen;
      vec3 frostSheenCol = mix(vec3(0.52, 0.76, 0.90), uMicroBounceTint * 0.92 + vec3(0.24, 0.30, 0.36), 0.42)
        + vec3(0.18, 0.22, 0.26) * fSpark * (0.35 + 0.65 * sunDot * sunAtten);
      blendOver(accumCol, accumAlpha, frostSheenCol, clamp(frostRim * (0.11 + 0.08 * fSpark), 0.0, 0.19));
    }
    if (uMicroRainSheen > 0.01) {
      float rFilm = 0.62 + 0.38 * vnoise(vec2(canopyUv.x * 28.0, canopyUv.y * 14.0 - timeSec * 1.4));
      float rainFilmAlpha = clamp(microPerimeter * (0.22 + 0.78 * fresnel) * uMicroRainSheen * rFilm * 0.13, 0.0, 0.15);
      vec3 rainSheenCol = mix(uMicroBounceTint * 0.86, vec3(0.76, 0.88, 0.96), 0.38 + 0.32 * fresnel);
      blendOver(accumCol, accumAlpha, rainSheenCol, rainFilmAlpha);
    }
    if (uMicroScorchSheen > 0.01) {
      float sootTex = vnoise(canopyUv * vec2(22.0, 14.0) + vec2(5.2, 1.8));
      float scorchFilm = microEdgeMask * (0.45 + 0.55 * sootTex) * uMicroScorchSheen;
      vec3 iridOil = 0.5 + 0.5 * cos(vec3(0.2, 1.9, 3.8) + sootTex * 4.2 + fresnel * 3.4);
      vec3 scorchCol = mix(vec3(0.14, 0.08, 0.06), mix(vec3(0.68, 0.34, 0.16), iridOil * 0.52, 0.42), 0.36 + 0.44 * fresnel);
      blendOver(accumCol, accumAlpha, scorchCol, clamp(scorchFilm * 0.18, 0.0, 0.21));
    }
  }

  void main() {`;

const CANOPY_MICRO_CALL_GLSL = `// 6F. D5 Micro-Realism Canopy Frost, Rain & Re-Entry Scorch Edge Sheen
    applyCanopyMicroSheen(accumCol, accumAlpha, vCanopyUv, edgeDist, centerClear, fresnel, sunDot, sunAtten, uTime);

    // 7. Dark Vulcanized Rubber Canopy Perimeter Seal Vignette (seats glass naturally into bow & A-pillars)`;

// Module-scoped zero-alloc scratch colors for ambient bounce computation.
const WATER_BOUNCE_FALLBACK = new THREE.Color(0x38c8c5);
const VOLCANIC_BOUNCE_COL = new THREE.Color(0xff6a2b);
const REENTRY_BOUNCE_COL = new THREE.Color(0xff7a34);
const AURORA_SKY_COL = new THREE.Color(0x38e8a8);
const STRATOSPHERE_SKY_COL = new THREE.Color(0x28488a);
const DESERT_GROUND_COL = new THREE.Color(0xc28f52);
const SCRATCH_CLIMATE_COL = new THREE.Color();

export function createTactileSwitchRecoil(
  config: TactileSwitchRecoilConfig = {}
): TactileSwitchRecoilState {
  const stiffness = Math.max(10, config.stiffness ?? 420);
  const damping = Math.max(1, config.damping ?? 20);
  const maxOffset = Math.max(1e-4, config.maxOffset ?? 0.085);
  const impulseScale = Math.max(0, config.impulseScale ?? 2.2);
  return {
    offset: 0,
    velocity: 0,
    lastTriggerValue: null,
    initialized: false,
    stiffness,
    damping,
    maxOffset,
    impulseScale,
  };
}

export function resetSwitchRecoil(state: TactileSwitchRecoilState): void {
  state.offset = 0;
  state.velocity = 0;
  state.lastTriggerValue = null;
  state.initialized = false;
}

export function triggerSwitchRecoil(
  state: TactileSwitchRecoilState,
  direction = 1,
  strength = 1
): void {
  if (!Number.isFinite(direction) || !Number.isFinite(strength)) return;
  const dir = direction === 0 ? 0 : direction > 0 ? 1 : -1;
  if (dir === 0) return;
  const clampedStrength = clamp(strength, 0, 2.5);
  const maxVel = state.maxOffset * Math.sqrt(state.stiffness) * 2.5;
  state.velocity = clamp(
    state.velocity + dir * state.impulseScale * clampedStrength,
    -maxVel,
    maxVel
  );
}

/**
 * Advance a tactile toggle/button damped-spring recoil state without allocating.
 * On the first observed value it only records baseline so startup never kicks.
 */
export function stepSwitchRecoil(
  state: TactileSwitchRecoilState,
  dt: number,
  observedValue?: number | boolean | string,
  directionHint?: number
): number {
  if (observedValue !== undefined) {
    if (!state.initialized) {
      state.lastTriggerValue = observedValue;
      state.initialized = true;
    } else if (observedValue !== state.lastTriggerValue) {
      let dir = directionHint;
      if (dir === undefined) {
        if (typeof observedValue === 'number' && typeof state.lastTriggerValue === 'number') {
          dir = Math.sign(observedValue - state.lastTriggerValue) || 1;
        } else if (typeof observedValue === 'boolean') {
          dir = observedValue ? -1 : 1;
        } else {
          dir = 1;
        }
      }
      state.lastTriggerValue = observedValue;
      triggerSwitchRecoil(state, dir, 1);
    }
  }

  if (!Number.isFinite(dt) || dt <= 0) return state.offset;
  if (!Number.isFinite(state.offset) || !Number.isFinite(state.velocity)) {
    state.offset = 0;
    state.velocity = 0;
    return 0;
  }

  const safeDt = clamp(dt, 0, 0.05);
  const substeps = safeDt > 0.016 ? 2 : 1;
  const h = safeDt / substeps;
  for (let i = 0; i < substeps; i++) {
    const accel = -state.stiffness * state.offset - state.damping * state.velocity;
    state.velocity += accel * h;
    state.offset += state.velocity * h;
    if (state.offset > state.maxOffset) {
      state.offset = state.maxOffset;
      if (state.velocity > 0) state.velocity = -state.velocity * 0.2;
    } else if (state.offset < -state.maxOffset) {
      state.offset = -state.maxOffset;
      if (state.velocity < 0) state.velocity = -state.velocity * 0.2;
    }
  }

  const settleEps = Math.min(1e-5, state.maxOffset * 1e-3);
  if (Math.abs(state.offset) < settleEps && Math.abs(state.velocity) < settleEps * 10) {
    state.offset = 0;
    state.velocity = 0;
  }
  return state.offset;
}

export function createAmbientBounceSample(): AmbientBounceSample {
  return {
    skyTint: new THREE.Color(0xb0cfe8),
    groundTint: new THREE.Color(0x5c6e7c),
    accentTint: new THREE.Color(0xb0cfe8),
    bounceMix: 0,
    waterFactor: 0,
    volcanicFactor: 0,
    auroraFactor: 0,
    stratosphericFactor: 0,
    bankRollRad: 0,
  };
}

/**
 * Patch the canopy dome ShaderMaterial in-place with frost/rain/scorch micro-sheen
 * uniforms (zero extra drawables, zero extra overdraw pass, zero dead uniforms).
 */
export function attachCanopyMicroSheen(
  canopyMesh: THREE.Mesh | null | undefined
): { patched: boolean; uniforms: CanopyMicroSheenUniforms } {
  const mat =
    canopyMesh && !Array.isArray(canopyMesh.material) && canopyMesh.material instanceof THREE.ShaderMaterial
      ? canopyMesh.material
      : null;

  if (mat && mat.userData.__microSheenUniforms) {
    return {
      patched: Boolean(mat.userData.__microSheenPatched),
      uniforms: mat.userData.__microSheenUniforms as CanopyMicroSheenUniforms,
    };
  }

  const uniforms: CanopyMicroSheenUniforms = {
    uMicroFrostSheen: { value: 0 },
    uMicroRainSheen: { value: 0 },
    uMicroScorchSheen: { value: 0 },
    uMicroBounceTint: { value: new THREE.Color(0xb8d7f0) },
  };

  let patched = false;
  if (
    mat &&
    typeof mat.fragmentShader === 'string' &&
    mat.fragmentShader.includes(CANOPY_FN_ANCHOR) &&
    mat.fragmentShader.includes(CANOPY_BODY_ANCHOR)
  ) {
    mat.fragmentShader = mat.fragmentShader
      .replace(CANOPY_FN_ANCHOR, CANOPY_MICRO_FN_GLSL)
      .replace(CANOPY_BODY_ANCHOR, CANOPY_MICRO_CALL_GLSL);
    mat.uniforms.uMicroFrostSheen = uniforms.uMicroFrostSheen;
    mat.uniforms.uMicroRainSheen = uniforms.uMicroRainSheen;
    mat.uniforms.uMicroScorchSheen = uniforms.uMicroScorchSheen;
    mat.uniforms.uMicroBounceTint = uniforms.uMicroBounceTint;
    mat.needsUpdate = true;
    patched = true;
  }

  if (mat) {
    mat.userData.__microSheenPatched = patched;
    mat.userData.__microSheenUniforms = uniforms;
  }
  return { patched, uniforms };
}

/**
 * Pure zero-alloc exterior ambient light bounce tint calculator driven by
 * climate palette, water/desert/volcanic/aurora proximity, altitude, and roll.
 */
export function computeExteriorAmbientBounce(
  craft: AircraftState,
  signals: SimSignals,
  climate: ClimateConfig,
  out: AmbientBounceSample
): AmbientBounceSample {
  const qx = craft.quat.x;
  const qy = craft.quat.y;
  const qz = craft.quat.z;
  const qw = craft.quat.w;
  const rightY = 2 * (qx * qy + qw * qz);
  const upY = 1 - 2 * (qx * qx + qz * qz);
  const bankRollRad = Math.atan2(rightY, upY);

  const seaSpray = clamp(Math.max(signals.seaSprayOnGlass ?? 0, craft.aero.seaSprayOnGlass ?? 0), 0, 1);
  const hasWater = Boolean(climate.hasOcean || climate.hasRiver);
  const aglWater = hasWater ? Math.max(0, craft.pos.y - climate.waterLevel) : 9999;
  const lowWater = hasWater ? clamp(1 - aglWater / 140, 0, 1) : 0;
  const waterFactor = clamp(Math.max(lowWater * (climate.hasOcean ? 0.92 : 0.72), seaSpray * 0.85), 0, 1);

  const reentryHeat = clamp(craft.aero.reentryHeatFactor ?? craft.flight?.reentryHeat ?? 0, 0, 1);
  const volcanicEnv = clamp(
    Math.max(climate.volcanicIntensity ?? 0, (climate.emberIntensity ?? 0) * 0.8),
    0,
    1
  );
  const volcanicFactor = clamp(Math.max(volcanicEnv * 0.85, reentryHeat * 0.95), 0, 1);

  const auroraFactor = clamp(climate.auroraIntensity ?? 0, 0, 1);
  const kAlt = craft.flight?.karmanAltitudeM ?? 1400;
  const karmanFrac = clamp(craft.aero.karmanFraction ?? craft.pos.y / Math.max(1, kAlt), 0, 1);
  const stratosphericFactor = clamp((karmanFrac - 0.38) / 0.62, 0, 1);
  const aglTerrain = Number.isFinite(craft.aero.agl) ? Math.max(0, craft.aero.agl as number) : hasWater ? aglWater : Math.max(0, craft.pos.y);
  const desertFactor = clamp(climate.dustIntensity ?? 0, 0, 1) * clamp(1 - aglTerrain / 600, 0.2, 1);

  out.skyTint.set(climate.skyHorizonHex);
  out.groundTint.set(climate.groundBounceHex);

  if (waterFactor > 0.01) {
    SCRATCH_CLIMATE_COL.set(climate.waterShallowHex || WATER_BOUNCE_FALLBACK);
    out.groundTint.lerp(SCRATCH_CLIMATE_COL, waterFactor * 0.56);
    out.skyTint.lerp(SCRATCH_CLIMATE_COL, waterFactor * 0.14);
  }
  if (desertFactor > 0.01) {
    out.groundTint.lerp(DESERT_GROUND_COL, desertFactor * 0.38);
  }
  if (auroraFactor > 0.01) {
    out.skyTint.lerp(AURORA_SKY_COL, auroraFactor * 0.42);
  }
  if (volcanicFactor > 0.01) {
    const heatCol = reentryHeat > volcanicEnv ? REENTRY_BOUNCE_COL : VOLCANIC_BOUNCE_COL;
    out.groundTint.lerp(heatCol, volcanicFactor * 0.58);
    out.skyTint.lerp(heatCol, volcanicFactor * 0.20);
  }
  if (stratosphericFactor > 0.01) {
    out.skyTint.lerp(STRATOSPHERE_SKY_COL, stratosphericFactor * 0.62);
  }

  // Dominant side-wall bounce blends sky and ground according to bank angle.
  const bankGroundBias = clamp(Math.abs(Math.sin(bankRollRad)) * 0.62, 0, 0.62);
  out.accentTint.copy(out.skyTint).lerp(out.groundTint, 0.32 + bankGroundBias * 0.55);

  const bounceMix = clamp(
    Math.max(
      waterFactor * 0.55,
      volcanicFactor * 0.65,
      auroraFactor * 0.48,
      stratosphericFactor * 0.62,
      desertFactor * 0.32
    ),
    0,
    0.72
  );

  out.bounceMix = bounceMix;
  out.waterFactor = waterFactor;
  out.volcanicFactor = volcanicFactor;
  out.auroraFactor = auroraFactor;
  out.stratosphericFactor = stratosphericFactor;
  out.bankRollRad = bankRollRad;
  return out;
}

/**
 * Coordinates D5 cockpit micro-realism without modifying PRESERVED_MATTE_HEXES,
 * STATIC_EMISSIVE_TRIM_HEXES, drawables, shadow casters, or CanvasTextures.
 */
export function createCockpitMicroRealism(
  options: CockpitMicroRealismOptions
): CockpitMicroRealismSystem {
  const { patched: canopyPatched, uniforms } = attachCanopyMicroSheen(options.canopyMesh);
  const lights = options.lights ?? null;
  const bounceSample = createAmbientBounceSample();

  const baseAccentColor = lights ? lights.warmAccentLight.color.clone() : new THREE.Color(0xe88a58);
  const baseDashColor = lights ? lights.dashLight.color.clone() : new THREE.Color(0x6de4ff);
  const baseAccentPosX = lights ? lights.warmAccentLight.position.x : -0.36;
  const targetBounceTint = new THREE.Color(0xb8d7f0);
  const targetAccentTint = new THREE.Color(baseAccentColor);
  const targetDashTint = new THREE.Color(baseDashColor);

  let cachedClimateId: string | null = null;
  let cachedPreset: ClimateConfig = getClimatePreset('alpine_mountains');
  let frostSheenSmooth = 0;
  let rainSheenSmooth = 0;
  let scorchSheenSmooth = 0;
  let lastSimTime = -Infinity;

  const resetTransient = (): void => {
    frostSheenSmooth = 0;
    rainSheenSmooth = 0;
    scorchSheenSmooth = 0;
    uniforms.uMicroFrostSheen.value = 0;
    uniforms.uMicroRainSheen.value = 0;
    uniforms.uMicroScorchSheen.value = 0;
    lastSimTime = -Infinity;
  };

  return {
    canopyPatched,
    uniforms,
    bounceSample,
    resetTransient,
    update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig) {
      const simTime = Number.isFinite(signals.simTime) ? signals.simTime : 0;
      if (lastSimTime !== -Infinity && simTime < lastSimTime - 0.5) {
        resetTransient();
      }
      lastSimTime = simTime;

      const safeDt = Number.isFinite(dt) ? clamp(dt, 0.001, 0.05) : 0.016;
      const activeId = climate?.id ?? signals.climateId ?? craft.aero.climateId ?? 'alpine_mountains';
      if (climate) {
        cachedPreset = climate;
        cachedClimateId = climate.id;
      } else if (activeId !== cachedClimateId) {
        cachedPreset = getClimatePreset(activeId);
        cachedClimateId = activeId;
      }

      computeExteriorAmbientBounce(craft, signals, cachedPreset, bounceSample);

      // 1. Exterior ambient light bounce tinting (zero extra lights; sub-bloom clamps intact)
      if (lights) {
        const mixStrength = bounceSample.bounceMix;
        const bankShift = Math.sin(bounceSample.bankRollRad);
        if (mixStrength > 0.005) {
          lights.hemiBounce.color.lerp(
            bounceSample.skyTint,
            1 - Math.exp(-safeDt * 4.0 * mixStrength * 0.42)
          );
          lights.hemiBounce.groundColor.lerp(
            bounceSample.groundTint,
            1 - Math.exp(-safeDt * 4.0 * mixStrength * 0.52)
          );

          targetAccentTint.copy(baseAccentColor).lerp(bounceSample.accentTint, mixStrength * 0.34);
          lights.warmAccentLight.color.lerp(targetAccentTint, 1 - Math.exp(-safeDt * 4.0));

          targetDashTint.copy(baseDashColor).lerp(bounceSample.skyTint, mixStrength * 0.18);
          lights.dashLight.color.lerp(targetDashTint, 1 - Math.exp(-safeDt * 3.5));
        } else {
          lights.warmAccentLight.color.lerp(baseAccentColor, 1 - Math.exp(-safeDt * 2.5));
          lights.dashLight.color.lerp(baseDashColor, 1 - Math.exp(-safeDt * 2.5));
        }

        // Subtle lateral sweep of the cabin bounce fill when banking; hard radiance caps preserved.
        lights.warmAccentLight.position.x = baseAccentPosX + clamp(bankShift * 0.08, -0.08, 0.08);
        const warmLift =
          bounceSample.volcanicFactor * 0.05 + Math.abs(bankShift) * 0.02 + bounceSample.waterFactor * 0.02;
        lights.warmAccentLight.intensity = clamp(0.16 + warmLift, 0.1, 0.24);
        lights.dashLight.intensity = clamp(0.34 + bounceSample.stratosphericFactor * 0.04, 0.26, 0.42);

        const stratDim = 1 - bounceSample.stratosphericFactor * 0.28;
        lights.hemiBounce.intensity = clamp(lights.hemiBounce.intensity * stratDim, 0.16, 0.44);
        lights.sunBounceLight.intensity = clamp(lights.sunBounceLight.intensity, 0.06, 0.72);
      }

      // 2. Canopy frost, rain & persistent re-entry scorch micro-sheen uniforms
      const tempC = craft.aero.tempC ?? signals.tempC ?? 10;
      const coldBias = tempC < -1 ? clamp((-1 - tempC) / 26, 0, 0.65) : 0;
      const frostChannel = Math.max(signals.frostOnGlass ?? 0, craft.aero.frostOnGlass ?? 0);
      const icingChannel = Math.max(signals.icingFactor ?? 0, craft.aero.icingFactor ?? 0);
      const frostRaw = clamp(
        Math.max(
          frostChannel,
          icingChannel * 0.95,
          coldBias * clamp(craft.aero.humidity ?? signals.humidity ?? 0.35, 0.15, 1)
        ),
        0,
        1
      );
      const rainChannel = Math.max(signals.rainOnGlass ?? 0, craft.aero.rainOnGlass ?? 0);
      const mistChannel = Math.max(signals.mistOnGlass ?? 0, craft.aero.mistOnGlass ?? 0);
      const sprayChannel = Math.max(signals.seaSprayOnGlass ?? 0, craft.aero.seaSprayOnGlass ?? 0);
      const rainRaw = clamp(
        Math.max(rainChannel, mistChannel * 0.82, sprayChannel * 1.05),
        0,
        1
      );
      const reentryRaw = clamp(craft.aero.reentryHeatFactor ?? craft.flight?.reentryHeat ?? 0, 0, 1);
      const mach = clamp(
        craft.aero.machNumber ?? (craft.aero.airspeed ?? 0) / Math.max(240, craft.aero.speedOfSound ?? 340.3),
        0,
        4.0
      );
      const scorchRaw = clamp(
        Math.max(
          reentryRaw * 1.12,
          Math.max(0, mach - 0.88) * 0.68,
          (cachedPreset.volcanicIntensity ?? 0) * 0.46
        ),
        0,
        1
      );

      const frostAlpha = 1 - Math.exp(-safeDt * 1.6);
      const rainAlpha = 1 - Math.exp(-safeDt * 4.2);
      frostSheenSmooth += (frostRaw - frostSheenSmooth) * frostAlpha;
      rainSheenSmooth += (rainRaw - rainSheenSmooth) * rainAlpha;

      // Scorch builds quickly during intense heat/re-entry and clears slowly as soot cools off.
      if (scorchRaw > scorchSheenSmooth) {
        scorchSheenSmooth += (scorchRaw - scorchSheenSmooth) * (1 - Math.exp(-safeDt * 2.4));
      } else {
        scorchSheenSmooth += (scorchRaw - scorchSheenSmooth) * (1 - Math.exp(-safeDt * 0.08));
      }

      uniforms.uMicroFrostSheen.value = clamp(frostSheenSmooth, 0, 1);
      uniforms.uMicroRainSheen.value = clamp(rainSheenSmooth, 0, 1);
      uniforms.uMicroScorchSheen.value = clamp(scorchSheenSmooth, 0, 1);

      targetBounceTint.copy(bounceSample.skyTint).lerp(bounceSample.groundTint, 0.25);
      uniforms.uMicroBounceTint.value.lerp(targetBounceTint, 1 - Math.exp(-safeDt * 3.2));
    },
  };
}
