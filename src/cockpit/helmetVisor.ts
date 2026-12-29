import { instruments } from './flightInstruments';
import * as THREE from 'three';
import { getClimatePreset, type ClimateConfig } from '../sim/climate';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import { clamp } from '../sim/math';
import type { AircraftState, CraftTierId, SimSignals } from '../sim/types';
import type { LocomotionVisorTelemetry } from '../sim/vehicleMode';
import { getCockpitPbrMaps } from './pbrTextures';

export interface HelmetVisorEnvHints {
  worldAuroraFactor?: number;
  worldVolcanicFactor?: number;
  reentryHeatFactor?: number;
  breathRateHz?: number;
  heartRateBpm?: number;
  cerebralPerfusion?: number;
}

export interface HelmetVisorSystem {
  root: THREE.Group;
  update(
    craft: AircraftState,
    signals: SimSignals,
    dt: number,
    climate?: ClimateConfig,
    radioRxActive?: boolean,
    fovDeg?: number,
    aspect?: number,
    envHints?: HelmetVisorEnvHints
  ): void;
  updateFromLocomotion(
    telemetry: LocomotionVisorTelemetry,
    cameraWorldQuat: THREE.Quaternion,
    sunDir: THREE.Vector3,
    ambientTempC: number,
    dt: number,
    simTime: number,
    fovDeg?: number,
    aspect?: number
  ): void;
  renderPass(renderer: THREE.WebGLRenderer, mainCamera: THREE.PerspectiveCamera): void;
  resetEnvSmoothers(): void;
  dispose(): void;
}

export interface HelmetNdcBounds {
  innerLeftNdc: number;
  innerRightNdc: number;
  innerTopNdc: number;
  innerBottomNdc: number;
  noseCrestNdcY: number;
  warnArcNdcX: number;
  boomTipNdcX: number;
  boomTipNdcY: number;
  openAreaFraction: number;
  hingeBossNdcX: number;
  hingeBossNdcY: number;
  rxLedNdcX: number;
  rxLedNdcY: number;
  visorMinSpanNdc: number;
}

/** Reference baseline frustum constants (86° vertical FOV @ 16:10 aspect = 1.6) */
const BASE_FOV_DEG = 86;
const BASE_ASPECT = 1.6;
const BASE_TAN_V = Math.tan((BASE_FOV_DEG * Math.PI) / 360); // ≈ 0.932515086
const BASE_TAN_H = BASE_TAN_V * BASE_ASPECT; // ≈ 1.492024138

/** Reference inner visor-port seal plane depth in helmet camera space */
const Z_APERTURE = -0.195;
const APERTURE_HALF_W = -Z_APERTURE * BASE_TAN_H; // ≈ 0.290944707
const APERTURE_HALF_H = -Z_APERTURE * BASE_TAN_V; // ≈ 0.181840442

/** Target normalized NDC landmarks for peripheral hardware & optical warning arcs */
const HINGE_BOSS_NDC_X = 0.955;
const HINGE_BOSS_NDC_Y = 0.91;
const HINGE_BOSS_Z = -0.181;

const BOOM_TIP_NDC_X = -0.74;
const BOOM_TIP_NDC_Y = -0.88;
const BOOM_TIP_Z = -0.184;

const RX_LED_NDC_X = -0.84;
const RX_LED_NDC_Y = -0.83;
const RX_LED_Z = -0.175;

const WARN_ARC_NDC_X = 0.915;
const VISOR_NDC_SPAN = 1.15;

const VISOR_VERT = /* glsl */ `
  varying vec3 vVisorPos;
  varying vec3 vVisorNorm;
  varying vec2 vVisorUv;
  varying vec2 vVisorAng;

  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vVisorPos = mvPos.xyz;
    vVisorNorm = normalize(normalMatrix * normal);
    vVisorUv = uv;
    float depthZ = max(0.04, -mvPos.z);
    vVisorAng = vec2(mvPos.x / depthZ, mvPos.y / depthZ);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VISOR_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uTanHalfH;
  uniform float uTanHalfV;
  uniform float uPhotochromic;
  uniform float uBreathCondense;
  uniform float uBreathWave;
  uniform float uHeartbeatPulse;
  uniform float uAdrenaline;
  uniform float uGloc;
  uniform float uBlackout;
  uniform float uRedout;
  uniform float uWarnLevel;
  uniform vec3 uWarnColor;
  uniform float uAdvisoryLevel;
  uniform vec3 uAdvisoryColor;
  uniform vec3 uSunDirCam;
  uniform vec3 uSunColor;
  uniform vec3 uSkyBounce;
  uniform float uTierStyle;
  uniform float uAuroraFactor;
  uniform float uVolcanicFactor;
  uniform float uReentryHeat;
  uniform float uFlowStreaks;
  uniform float uFixationDot;
  uniform vec2 uViewportSize;

  varying vec3 vVisorPos;
  varying vec3 vVisorNorm;
  varying vec2 vVisorUv;
  varying vec2 vVisorAng;

  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float valNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm2(vec2 p) {
    float v = 0.0;
    v += 0.62 * valNoise(p);
    p = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.15 + vec2(5.7, 3.1);
    v += 0.38 * valNoise(p);
    return v;
  }

  void blendLayer(inout vec3 dstCol, inout float dstAlpha, vec3 srcCol, float srcAlpha) {
    float a = clamp(srcAlpha, 0.0, 0.92);
    float outA = a + dstAlpha * (1.0 - a);
    if (outA > 0.0005) {
      dstCol = (srcCol * a + dstCol * dstAlpha * (1.0 - a)) / outA;
    }
    dstAlpha = outA;
  }

  void main() {
    vec3 viewRay = normalize(vVisorPos);
    vec3 normN = normalize(vVisorNorm);
    vec3 viewV = -viewRay;
    vec3 sunN = normalize(uSunDirCam);

    // Aspect- & FOV-locked Normalized Device Coordinates across 4:3, 16:10, 16:9, and 21:9 (84°..104° FOV)
    vec2 ndc = vec2(vVisorAng.x / max(0.01, uTanHalfH), vVisorAng.y / max(0.01, uTanHalfV));
    float absNdcX = abs(ndc.x);

    // Elliptical normalized distance from optical center (keeps >90% central field optically pure!)
    float radOval = length(ndc);
    float outerRim = smoothstep(0.72, 1.02, radOval);
    float extremeRim = smoothstep(0.84, 1.04, radOval);

    vec3 accumCol = vec3(0.0);
    float accumAlpha = 0.0;

    // 1. Curved Optical Polycarbonate Visor Rim Reflection & Dichroic AR Sheen
    float ndotv = clamp(abs(dot(normN, viewV)), 0.0, 1.0);
    float fresnel = pow(1.0 - ndotv, 2.8);
    vec3 arTint = vec3(0.24, 0.42, 0.56);
    if (uTierStyle > 0.5 && uTierStyle < 1.5) {
      arTint = vec3(0.46, 0.28, 0.62);
    } else if (uTierStyle >= 2.5) {
      arTint = vec3(0.18, 0.62, 0.48);
    } else if (uTierStyle >= 1.5) {
      arTint = vec3(0.56, 0.44, 0.22);
    }
    vec3 rimCol = mix(uSkyBounce * 0.44, arTint, 0.42);
    float rimAlpha = (fresnel * 0.28 + extremeRim * 0.085) * outerRim;
    if (rimAlpha > 0.002) {
      blendLayer(accumCol, accumAlpha, rimCol, rimAlpha);
    }

    // 1B. Subtle Arterial Heartbeat Rim Pulse when HR > 125 bpm or cerebral perfusion < 0.65
    if (uHeartbeatPulse > 0.01 && radOval > 0.74) {
      float pulseInner = mix(0.82, 0.74, uHeartbeatPulse);
      float pulseRim = smoothstep(pulseInner, 1.05, radOval);
      blendLayer(accumCol, accumAlpha, vec3(0.68, 0.14, 0.18), clamp(pulseRim * uHeartbeatPulse * 0.15, 0.0, 0.15));
    }

    // 1C. Environmental Rim Tint — Emerald-Violet Polar Aurora Shimmer along upper curved visor rim
    if (uAuroraFactor > 0.01 && radOval > 0.68) {
      float aurRim = smoothstep(0.68, 1.04, radOval);
      float aurUpper = 0.45 + 0.55 * smoothstep(-0.25, 0.85, ndc.y);
      float aurWave = 0.5 + 0.5 * sin(ndc.x * 5.2 + uTime * 0.85 + fbm2(vec2(ndc.x * 2.4, ndc.y * 2.0 - uTime * 0.18)) * 2.4);
      vec3 aurCol = mix(vec3(0.14, 0.72, 0.56), vec3(0.52, 0.24, 0.76), smoothstep(0.28, 0.82, aurWave));
      float aurAlpha = clamp(aurRim * aurUpper * (0.45 + 0.55 * aurWave) * uAuroraFactor * 0.15, 0.0, 0.15);
      if (aurAlpha > 0.002) {
        blendLayer(accumCol, accumAlpha, aurCol, aurAlpha);
      }
    }

    // 1D. Environmental Rim Tint — Warm Molten Crimson-Amber Volcanic Rim Glow & Heat Shimmer along lower/outer visor bevel
    if (uVolcanicFactor > 0.01 && radOval > 0.68) {
      float volRim = smoothstep(0.68, 1.04, radOval);
      float volLower = 0.42 + 0.58 * (1.0 - smoothstep(-0.75, 0.65, ndc.y));
      float volShimmer = 0.5 + 0.5 * fbm2(vec2(ndc.x * 7.5 + sin(ndc.y * 8.0 - uTime * 3.6) * 0.45, ndc.y * 5.0 - uTime * 2.4));
      float volFlicker = 0.78 + 0.22 * mix(valNoise(vec2(ndc.x * 4.5 + uTime * 1.4, uTime * 1.9)), volShimmer, 0.65);
      vec3 volCol = mix(vec3(0.76, 0.18, 0.08), vec3(0.86, 0.48, 0.12), smoothstep(0.30, 0.90, volLower * volFlicker));
      float volAlpha = clamp(volRim * volLower * volFlicker * uVolcanicFactor * 0.18, 0.0, 0.18);
      if (volAlpha > 0.002) {
        blendLayer(accumCol, accumAlpha, volCol, volAlpha);
      }
    }

    // 1E. Atmospheric Re-Entry Plasma Incandescent Edge Bloom wrapping outer polycarbonate visor edge
    if (uReentryHeat > 0.01 && radOval > 0.66) {
      float heatRim = smoothstep(0.66, 1.02, radOval);
      float heatHot = smoothstep(0.84, 1.06, radOval);
      float heatWave = 0.72 + 0.28 * fbm2(vec2(atan(ndc.y, ndc.x) * 4.0 + uTime * 3.8, radOval * 5.0 - uTime * 6.5));
      vec3 heatCol = mix(vec3(0.86, 0.34, 0.08), vec3(0.86, 0.74, 0.44), heatHot * 0.75);
      float heatAlpha = clamp(heatRim * heatWave * uReentryHeat * (0.20 + 0.14 * heatHot), 0.0, 0.30);
      if (heatAlpha > 0.002) {
        blendLayer(accumCol, accumAlpha, heatCol, heatAlpha);
      }
    }

    // 2. Photochromic Automatic Glare Adaptation (warm optical gold-smoke tint in desert/snow sun)
    float sunDot = max(0.0, dot(viewRay, sunN));
    if (uPhotochromic > 0.01) {
      // Graduated aviation upper sun-visor band + soft solar-cone adaptation (shadows stay crystal clear!)
      float upperBand = smoothstep(-0.30, 0.72, ndc.y);
      float sunCone = pow(sunDot, 4.5);
      float photoDensity = uPhotochromic * (0.045 + upperBand * 0.088 + sunCone * 0.068);
      vec3 photoTint = mix(vec3(0.16, 0.125, 0.065), vec3(0.26, 0.19, 0.09), upperBand * 0.55 + sunCone * 0.45);
      blendLayer(accumCol, accumAlpha, photoTint, clamp(photoDensity, 0.0, 0.19));

      // Delicate curved visor solar specular sheen grazing outer visor curve
      float visorGlint = pow(sunDot, 28.0) * (0.14 + 0.86 * outerRim) * uPhotochromic * 0.16;
      if (visorGlint > 0.003) {
        blendLayer(accumCol, accumAlpha, uSunColor * 0.72, visorGlint);
      }
    }

    // 3. Oxygen-Mask Breath Micro-Condensation Wave strictly at extreme lower visor rim (ndc.y < -0.58)
    if (uBreathCondense > 0.01 && uBreathWave > 0.005 && ndc.y < -0.58) {
      float lowZone = 1.0 - smoothstep(-0.90, -0.58, ndc.y);
      // Twin subtle nasal-valve exhale lobes flanking bottom nose-bridge, expanding slightly at peak exhale
      float lobeSpan = 0.19 + 0.04 * uBreathWave;
      float dxL = (ndc.x + 0.12) / lobeSpan;
      float dxR = (ndc.x - 0.12) / lobeSpan;
      float lobeL = exp(-(dxL * dxL));
      float lobeR = exp(-(dxR * dxR));
      float lobeShape = clamp((lobeL + lobeR) * 0.78, 0.0, 1.0);
      float mistNoise = fbm2(vec2(ndc.x * 6.5, ndc.y * 6.5 - uTime * 0.14 - uBreathWave * 0.32));
      float microBeads = valNoise(vec2(ndc.x * 30.0, ndc.y * 30.0 + uTime * 0.05));
      float breathMask = lowZone * lobeShape * uBreathCondense * uBreathWave
        * smoothstep(0.24, 0.78, mistNoise * 0.72 + microBeads * 0.28);
      vec3 breathCol = mix(vec3(0.56, 0.64, 0.70), uSkyBounce * 0.72 + vec3(0.16), 0.45);
      blendLayer(accumCol, accumAlpha, breathCol, clamp(breathMask * 0.34, 0.0, 0.34));
    }

    // 4. Peripheral Visor Collimated Optical Warning & Advisory Bezel Micro-Ticks
    // Strictly outboard of IAS/ALT rails & A-pillars along the extreme visor inner bevel edge
    float warnCenterX = 0.915 - ndc.y * ndc.y * 0.022;
    float arcDist = abs(absNdcX - warnCenterX);

    // Primary Hazard / Caution Segmented Light-Pipe Micro-Ticks (Crimson: TERRAIN/STALL/OVER-G | Amber: ICE/SHEAR)
    if (uWarnLevel > 0.01 && absNdcX > 0.85) {
      float vertSpan = (1.0 - smoothstep(0.46, 0.58, abs(ndc.y))) * smoothstep(0.06, 0.14, abs(ndc.y));
      float segPhase = fract(ndc.y * 14.0 + 0.5);
      float segTick = smoothstep(0.18, 0.28, segPhase) * (1.0 - smoothstep(0.74, 0.84, segPhase));
      float thinArc = (1.0 - smoothstep(0.0015, 0.005, arcDist)) * vertSpan * segTick;
      float tightHalo = (1.0 - smoothstep(0.003, 0.018, arcDist)) * vertSpan * (0.35 + 0.65 * segTick) * 0.24;
      float warnAlpha = clamp((thinArc * 0.78 + tightHalo) * uWarnLevel, 0.0, 0.72);
      if (warnAlpha > 0.004) {
        blendLayer(accumCol, accumAlpha, uWarnColor, warnAlpha);
      }
    }

    // Whisper-Subtle Emerald-Cyan Advisory Micro-Ticks parked strictly on extreme visor bevel (abs(ndc.x) = 0.925)
    if (uAdvisoryLevel > 0.01 && absNdcX > 0.86) {
      float advCenterX = 0.925 - ndc.y * ndc.y * 0.020;
      float advArcDist = abs(absNdcX - advCenterX);
      float advVert = (1.0 - smoothstep(0.46, 0.56, abs(ndc.y))) * smoothstep(0.20, 0.28, abs(ndc.y));
      float advSegPhase = fract(ndc.y * 16.0 + 0.25);
      float advTick = smoothstep(0.22, 0.32, advSegPhase) * (1.0 - smoothstep(0.68, 0.78, advSegPhase));
      float advCore = (1.0 - smoothstep(0.0015, 0.005, advArcDist)) * advVert * advTick;
      float advHalo = (1.0 - smoothstep(0.003, 0.018, advArcDist)) * advVert * advTick * 0.18;
      float advAlpha = clamp((advCore * 0.62 + advHalo) * uAdvisoryLevel, 0.0, 0.42);
      if (advAlpha > 0.004) {
        blendLayer(accumCol, accumAlpha, uAdvisoryColor, advAlpha);
      }
    }

    // 5A. Exhilarating High-G Adrenaline Peripheral Energy Rush (3.2G..7.5G — crystal-clear center, zero dimming!)
    if (uAdrenaline > 0.01 && radOval > 0.74) {
      float adrenRim = smoothstep(0.74, 1.04, radOval);
      float streakAngle = atan(ndc.y, ndc.x);
      float streakWave = 0.55 + 0.45 * sin(streakAngle * 18.0 + uTime * 22.0);
      float streakMask = smoothstep(0.45, 0.98, streakWave);
      vec3 adrenCol = mix(vec3(0.18, 0.78, 0.86), vec3(0.86, 0.68, 0.24), clamp(uAdrenaline * 1.15, 0.0, 1.0));
      float adrenAlpha = clamp(adrenRim * (0.06 + 0.14 * streakMask) * uAdrenaline, 0.0, 0.22);
      if (adrenAlpha > 0.002) {
        blendLayer(accumCol, accumAlpha, adrenCol, adrenAlpha);
      }
    }

    // 5B. Ultra-High-G (>7.5G) Peripheral Greyout / Tunnel Vision (strictly 0 in the fun 3.2G..7.5G zone!)
    if (uGloc > 0.005) {
      float tunnelInner = mix(0.92, 0.24, uGloc);
      float tunnelOuter = mix(1.16, 0.72, uGloc);
      float glocRing = smoothstep(tunnelInner, tunnelOuter, radOval);
      float opticGrain = (valNoise(vVisorUv * 90.0 + vec2(uTime * 19.0, -uTime * 13.0)) - 0.5) * 0.06 * uGloc;
      float glocAlpha = clamp(glocRing * (0.30 + uGloc * 0.64) + uGloc * uGloc * 0.22 + opticGrain, 0.0, 0.88);
      vec3 glocCol = vec3(0.055, 0.060, 0.072);
      blendLayer(accumCol, accumAlpha, glocCol, glocAlpha);
    }

    // 5C. Harsh Negative-G (<-2.6G) Venous Redout Peripheral Haze
    if (uRedout > 0.005) {
      float redRing = smoothstep(0.32, 1.08, radOval);
      float redAlpha = clamp((redRing * 0.58 + uRedout * 0.28) * uRedout, 0.0, 0.82);
      vec3 redCol = vec3(0.54, 0.05, 0.07);
      blendLayer(accumCol, accumAlpha, redCol, redAlpha);
    }

    // 5D. True G-LOC Total Blackout & Post-Blackout ALOC Wake-Up Bloom
    float maxOutAlpha = 0.88;
    if (uBlackout > 0.005) {
      float blkEdge = smoothstep(0.0, 0.85, radOval);
      float blkAlpha = clamp(uBlackout * (0.86 + 0.14 * blkEdge) + uBlackout * uBlackout * 0.14, 0.0, 0.985);
      vec3 blkCol = vec3(0.012, 0.014, 0.020);
      float prevA = accumAlpha;
      float outA = blkAlpha + prevA * (1.0 - blkAlpha);
      if (outA > 0.0005) {
        accumCol = (blkCol * blkAlpha + accumCol * prevA * (1.0 - blkAlpha)) / outA;
      }
      accumAlpha = outA;
      maxOutAlpha = mix(0.88, 0.985, clamp(uBlackout * 1.4, 0.0, 1.0));
    }

    // 5E. Peripheral Runner's Flow Speed Streaks (> 9.5 m/s on foot — central 70%+ stays crystal clear)
    if (uFlowStreaks > 0.005 && radOval > 0.76) {
      float flowRim = smoothstep(0.76, 1.05, radOval);
      float flowAngle = atan(ndc.y, ndc.x);
      float rayA = sin(flowAngle * 24.0 + uTime * 11.0);
      float rayB = sin(flowAngle * 39.0 - uTime * 17.5 + 1.4);
      float streakBands = smoothstep(0.35, 0.96, 0.5 + 0.30 * rayA + 0.20 * rayB);
      float radialTail = smoothstep(0.25, 0.92, valNoise(vec2(flowAngle * 14.0, radOval * 6.5 - uTime * 9.5)));
      vec3 flowCol = mix(vec3(0.46, 0.80, 0.86), vec3(0.84, 0.86, 0.82), radialTail * 0.45);
      float flowAlpha = clamp(flowRim * (0.04 + 0.20 * streakBands * (0.45 + 0.55 * radialTail)) * uFlowStreaks, 0.0, 0.24);
      if (flowAlpha > 0.002) {
        blendLayer(accumCol, accumAlpha, flowCol, flowAlpha);
      }
    }

    // 6. Subtle 2-3 px center anti-nausea fixation dot (1P on-foot only)
    if (uFixationDot > 0.5) {
      vec2 halfPx = 0.5 * max(uViewportSize, vec2(320.0, 200.0));
      float rPx = length(ndc * halfPx);
      float dotAlpha = (1.0 - smoothstep(0.85, 1.45, rPx)) * 0.46;
      if (dotAlpha > 0.004) {
        blendLayer(accumCol, accumAlpha, vec3(0.84, 0.86, 0.86), dotAlpha);
      }
    }

    if (accumAlpha < 0.003) discard;

    // Strictly sub-bloom RGB clamp (<= 0.86 < 0.94 threshold -> crisp optics, zero whiteout bloom!)
    vec3 finalRgb = clamp(accumCol, 0.0, 0.86);
    gl_FragColor = vec4(finalRgb, clamp(accumAlpha, 0.0, maxOutAlpha));
  }
`;

/**
 * Builds the curved polycarbonate optical visor dome spanning z = -0.236..-0.208
 * (cleanly behind the z = -0.195 visor seal so real depthTest: true masks the visor behind
 * all opaque helmet hardware, while always spanning [-1.15, +1.15] NDC across 4:3..21:9 @ 84°..104°!).
 */
function buildCurvedVisorGeometry(): THREE.BufferGeometry {
  const segX = 36;
  const segY = 24;
  const vertCount = (segX + 1) * (segY + 1);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let vi = 0;
  let ui = 0;
  for (let iy = 0; iy <= segY; iy++) {
    const tv = iy / segY;
    const v = tv * 2 - 1; // -1..+1
    for (let ix = 0; ix <= segX; ix++) {
      const tu = ix / segX;
      const u = tu * 2 - 1; // -1..+1

      const pz = -0.236 + u * u * 0.016 + v * v * 0.012;
      const depthZ = -pz;
      const px = u * VISOR_NDC_SPAN * depthZ * BASE_TAN_H;
      const py = v * VISOR_NDC_SPAN * depthZ * BASE_TAN_V;

      positions[vi] = px;
      positions[vi + 1] = py;
      positions[vi + 2] = pz;

      // Analytic inward normal pointing toward camera origin (+Z)
      const nx = -0.20 * u;
      const ny = -0.20 * v;
      const nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      normals[vi] = nx * invLen;
      normals[vi + 1] = ny * invLen;
      normals[vi + 2] = nz * invLen;

      uvs[ui] = tu;
      uvs[ui + 1] = tv;
      vi += 3;
      ui += 2;
    }
  }

  const indices: number[] = [];
  const stride = segX + 1;
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // Front face pointing toward +Z (pilot eye)
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Evaluates the sculpted 1979 aerospace helmet visor-port inner aperture curve at angle `theta`
 * on reference plane `z = Z_APERTURE = -0.195`:
 * - Horizontal clear aperture spans ±0.962 NDC (96.2% viewport width open!)
 * - Vertical clear aperture spans +0.962 to -0.952 NDC (>= 88% open viewport area!)
 * - Bottom center oxygen-mask nose-bridge crest sits at -0.902 NDC (strictly <= -0.87 NDC, never touching CRT/yoke!)
 */
function evalHelmetApertureInner(theta: number, out: { x: number; y: number }): void {
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  // Superellipse base (pow = 0.22 -> p ≈ 9.09) for panoramic aerospace visor port with sculpted corners
  const pow = 0.22;
  const sx = Math.sign(c) * Math.pow(Math.abs(c), pow);
  const sy = Math.sign(s) * Math.pow(Math.abs(s), pow);

  let nx = sx * 0.962;
  let ny: number;

  if (s >= 0) {
    ny = sy * 0.962;
    // Subtle top-corner carbon/fiberglass brow curve (tucks inside hinge bosses at ±0.955, +0.91 NDC)
    if (s > 0.25) {
      const cornerFactor = Math.pow(Math.abs(c), 2.2) * Math.pow(s, 1.8);
      ny -= cornerFactor * 0.028;
      nx -= Math.sign(c) * cornerFactor * 0.016;
    }
  } else {
    // Smooth C1 flat lower sill across |c| <= 0.24 so bottom clear aperture reaches exact -0.952 NDC
    const cEff = Math.max(0, Math.abs(c) - 0.24) / 0.76;
    const sEff = Math.sqrt(Math.max(0, 1 - cEff * cEff));
    ny = -0.952 * Math.pow(sEff, pow);

    // Contoured lower acoustic cheek-cup tuck at extreme lower-left & lower-right periphery (|c| > 0.42)
    if (Math.abs(c) > 0.42) {
      const cheekHoriz = (Math.abs(c) - 0.42) / 0.58;
      const lowFactor = Math.pow(cheekHoriz, 1.8) * Math.pow(-s, 1.4);
      nx -= Math.sign(c) * lowFactor * 0.026;
      ny += lowFactor * 0.018;
    }

    // Delicate low-profile rubber oxygen-mask nose-bridge crest right at extreme bottom center (-0.885 NDC <= -0.87!)
    if (Math.abs(c) < 0.16) {
      const noseT = 1 - Math.pow(c / 0.16, 2);
      ny += noseT * noseT * 0.050;
    }
  }

  out.x = nx * APERTURE_HALF_W;
  out.y = ny * APERTURE_HALF_H;
}

/**
 * Pure mathematical verification helper computing the exact projected NDC bounds of the 3D pilot
 * helmet aperture, oxygen-mask nose crest, peripheral optical warning arcs, boom-mic tip, hinge
 * bosses, and total open viewport area fraction at any `fovDeg` (84°..104°) and `aspect` (4:3..21:9).
 */
export function computeHelmetNdcBounds(fovDeg: number, aspect: number): HelmetNdcBounds {
  const safeFov = clamp(fovDeg || BASE_FOV_DEG, 40, 130);
  const safeAspect = clamp(aspect || BASE_ASPECT, 0.5, 4.0);
  const tanHalfV = Math.tan((safeFov * Math.PI) / 360);
  const tanHalfH = tanHalfV * Math.max(1.0, safeAspect);

  const scaleX = tanHalfH / BASE_TAN_H;
  const scaleY = tanHalfV / BASE_TAN_V;

  const projectNdcX = (x3d: number, z3d: number): number => {
    const depthZ = Math.max(0.04, -z3d);
    return ((x3d * scaleX) / depthZ) / tanHalfH;
  };
  const projectNdcY = (y3d: number, z3d: number): number => {
    const depthZ = Math.max(0.04, -z3d);
    return ((y3d * scaleY) / depthZ) / tanHalfV;
  };

  const segments = 360;
  const pt = { x: 0, y: 0 };
  const ndcPtsX = new Float64Array(segments);
  const ndcPtsY = new Float64Array(segments);

  let innerLeftNdc = Infinity;
  let innerRightNdc = -Infinity;
  let innerTopNdc = -Infinity;
  let innerBottomNdc = Infinity;

  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    evalHelmetApertureInner(theta, pt);
    const nx = projectNdcX(pt.x, Z_APERTURE);
    const ny = projectNdcY(pt.y, Z_APERTURE);
    ndcPtsX[i] = nx;
    ndcPtsY[i] = ny;
    if (nx < innerLeftNdc) innerLeftNdc = nx;
    if (nx > innerRightNdc) innerRightNdc = nx;
    if (ny > innerTopNdc) innerTopNdc = ny;
    if (ny < innerBottomNdc) innerBottomNdc = ny;
  }

  // Polygon area inside [-1, 1] x [-1, 1] (total viewport area = 4.0) via shoelace formula
  let doubleArea = 0;
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    doubleArea += ndcPtsX[i] * ndcPtsY[j] - ndcPtsX[j] * ndcPtsY[i];
  }
  const openAreaFraction = clamp(Math.abs(doubleArea) * 0.5 / 4.0, 0, 1);

  // Bottom center nose-bridge crest at theta = -PI / 2
  evalHelmetApertureInner(-Math.PI * 0.5, pt);
  const noseCrestNdcY = projectNdcY(pt.y, Z_APERTURE);

  // Boom-mic capsule tip & RX micro-LED & hinge boss 3D coordinates projected through the exact same rig scale
  const boomTip3dX = BOOM_TIP_NDC_X * (-BOOM_TIP_Z * BASE_TAN_H);
  const boomTip3dY = BOOM_TIP_NDC_Y * (-BOOM_TIP_Z * BASE_TAN_V);
  const boomTipNdcX = projectNdcX(boomTip3dX, BOOM_TIP_Z);
  const boomTipNdcY = projectNdcY(boomTip3dY, BOOM_TIP_Z);

  const hinge3dX = HINGE_BOSS_NDC_X * (-HINGE_BOSS_Z * BASE_TAN_H);
  const hinge3dY = HINGE_BOSS_NDC_Y * (-HINGE_BOSS_Z * BASE_TAN_V);
  const hingeBossNdcX = projectNdcX(hinge3dX, HINGE_BOSS_Z);
  const hingeBossNdcY = projectNdcY(hinge3dY, HINGE_BOSS_Z);

  const rxLed3dX = RX_LED_NDC_X * (-RX_LED_Z * BASE_TAN_H);
  const rxLed3dY = RX_LED_NDC_Y * (-RX_LED_Z * BASE_TAN_V);
  const rxLedNdcX = projectNdcX(rxLed3dX, RX_LED_Z);
  const rxLedNdcY = projectNdcY(rxLed3dY, RX_LED_Z);

  return {
    innerLeftNdc,
    innerRightNdc,
    innerTopNdc,
    innerBottomNdc,
    noseCrestNdcY,
    warnArcNdcX: WARN_ARC_NDC_X,
    boomTipNdcX,
    boomTipNdcY,
    openAreaFraction,
    hingeBossNdcX,
    hingeBossNdcY,
    rxLedNdcX,
    rxLedNdcY,
    visorMinSpanNdc: VISOR_NDC_SPAN,
  };
}

/**
 * Builds a single-sided seamless radial helmet-frame ring band from `innerOffset` to `outerOffset`
 * around the sculpted aperture with clean monotonic Z depth for real hardware Z-buffering (`depthTest: true`).
 */
function buildHelmetApertureBand(
  innerOffset: number,
  outerOffset: number,
  zInner: number,
  zOuter: number,
  segments = 96
): THREE.BufferGeometry {
  const vertCount = (segments + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const pt = { x: 0, y: 0 };
  let vi = 0;
  let ui = 0;

  for (let i = 0; i <= segments; i++) {
    const frac = i / segments;
    const theta = frac * Math.PI * 2;
    evalHelmetApertureInner(theta, pt);

    const len = Math.max(1e-5, Math.hypot(pt.x, pt.y));
    const dirX = pt.x / len;
    const dirY = pt.y / len;

    // Inner vertex at exact zInner (so innerOffset = 0 lies on z = Z_APERTURE = -0.195)
    const ix = pt.x + dirX * innerOffset;
    const iy = pt.y + dirY * innerOffset;
    const iz = zInner;

    // Outer vertex at exact zOuter
    const ox = pt.x + dirX * outerOffset;
    const oy = pt.y + dirY * outerOffset;
    const oz = zOuter;

    positions[vi] = ix;
    positions[vi + 1] = iy;
    positions[vi + 2] = iz;

    // Smooth chamfered bevel normal facing inward & toward the pilot (+Z) so sunlight catches the helmet lip!
    const nInX = -dirX * 0.42;
    const nInY = -dirY * 0.42;
    const nInZ = 0.907;
    normals[vi] = nInX;
    normals[vi + 1] = nInY;
    normals[vi + 2] = nInZ;

    positions[vi + 3] = ox;
    positions[vi + 4] = oy;
    positions[vi + 5] = oz;

    const nOutX = -dirX * 0.18;
    const nOutY = -dirY * 0.18;
    const nOutZ = 0.983;
    normals[vi + 3] = nOutX;
    normals[vi + 4] = nOutY;
    normals[vi + 5] = nOutZ;

    uvs[ui] = frac * 4.0;
    uvs[ui + 1] = 0.0;
    uvs[ui + 2] = frac * 4.0;
    uvs[ui + 3] = 1.0;

    vi += 6;
    ui += 4;
  }

  const indices: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    // Counter-clockwise facing +Z (pilot eye)
    indices.push(a, b, d);
    indices.push(a, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Creates the Physical 3D Simulated Pilot Aerospace Helmet & Optical HMD Visor system.
 * Uses a dedicated internal `helmetScene` + `helmetCamera` rendered via `renderPass(renderer, mainCamera)`
 * with real `depthTest: true` and `depthWrite: true` on all 3D opaque helmet hardware and dynamic
 * FOV/aspect-locked frustum scaling across 4:3, 16:10, 16:9, and 21:9 viewports.
 */
export function createHelmetVisor(tier: CraftTierId): HelmetVisorSystem {
  // Lightweight compatibility group attached to main camera (tracks visibility & parent camera quaternion)
  const root = new THREE.Group();
  root.name = 'PilotHelmetVisorRoot';

  // Dedicated real-depth 3D helmet scene & camera (near = 0.04, far = 2.0)
  const helmetScene = new THREE.Scene();
  helmetScene.name = 'PilotHelmetDedicatedScene';
  const helmetCamera = new THREE.PerspectiveCamera(BASE_FOV_DEG, BASE_ASPECT, 0.04, 2.0);
  helmetScene.add(helmetCamera);

  // Dynamic FOV & aspect-locked framing rig
  const frameRig = new THREE.Group();
  frameRig.name = 'PilotHelmetFrameRig';
  helmetScene.add(frameRig);

  // Inner inertial sub-group driven by G-load sag, roll lag, buffet & pilot breathing sway
  const inertialRig = new THREE.Group();
  inertialRig.name = 'PilotHelmetInertialRig';
  frameRig.add(inertialRig);

  root.userData = {
    helmetScene,
    helmetCamera,
    frameRig,
    inertialRig,
  };

  // Matched cockpit-synced HemisphereLight + DirectionalLight + subtle CRT instrument bounce
  const helmetHemiLight = new THREE.HemisphereLight(0xb0cfe8, 0x5c6e7c, 0.56);
  helmetHemiLight.position.set(0, 0.8, 0.2);
  helmetScene.add(helmetHemiLight);

  const helmetSunLight = new THREE.DirectionalLight(0xfff4dc, 1.38);
  helmetSunLight.position.set(-0.6, 0.8, 0.75);
  helmetScene.add(helmetSunLight);

  const helmetCrtFill = new THREE.PointLight(0x6de4ff, 0.28, 1.4);
  helmetCrtFill.position.set(0, -0.18, -0.35);
  helmetScene.add(helmetCrtFill);

  const pbr = getCockpitPbrMaps();
  const localGeometries: THREE.BufferGeometry[] = [];
  const localMaterials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    localGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    localMaterials.push(m);
    return m;
  };

  // --- 1. Curved Optical Polycarbonate Visor Glass Shader (depthTest: true, depthWrite: false, renderOrder: 10) ---
  const spec = CRAFT_SPECS[tier];
  const tierStyle = spec.visorTierStyle;
  const visorUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uTanHalfH: { value: BASE_TAN_H },
    uTanHalfV: { value: BASE_TAN_V },
    uPhotochromic: { value: 0 },
    uBreathCondense: { value: 0 },
    uBreathWave: { value: 0 },
    uHeartbeatPulse: { value: 0 },
    uAdrenaline: { value: 0 },
    uGloc: { value: 0 },
    uBlackout: { value: 0 },
    uRedout: { value: 0 },
    uWarnLevel: { value: 0 },
    uWarnColor: { value: new THREE.Color(0xd81c30) },
    uAdvisoryLevel: { value: 0 },
    uAdvisoryColor: { value: new THREE.Color(0x16d8c0) },
    uSunDirCam: { value: new THREE.Vector3(-0.4, 0.5, -0.75).normalize() },
    uSunColor: { value: new THREE.Color(0xfff2d6) },
    uSkyBounce: { value: new THREE.Color(0xb8d9ee) },
    uTierStyle: { value: tierStyle },
    uAuroraFactor: { value: 0 },
    uVolcanicFactor: { value: 0 },
    uReentryHeat: { value: 0 },
    uFlowStreaks: { value: 0 },
    uFixationDot: { value: 0 },
    uViewportSize: { value: new THREE.Vector2(1280, 720) },
  };

  const visorMat = trackMat(
    new THREE.ShaderMaterial({
      vertexShader: VISOR_VERT,
      fragmentShader: VISOR_FRAG,
      uniforms: visorUniforms,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
    })
  );

  const visorGeo = trackGeo(buildCurvedVisorGeometry());
  const visorMesh = new THREE.Mesh(visorGeo, visorMat);
  visorMesh.renderOrder = 10;
  visorMesh.frustumCulled = false;
  inertialRig.add(visorMesh);

  // --- 2. Sculpted 3D Peripheral Helmet Shell, Stitched Brow Liner & Acoustic Cheek Cups (REAL depthTest & depthWrite!) ---
  const shellColor = spec.shellColorHex;
  const accentTrimColor = spec.accentTrimHex;

  const helmetShellMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: shellColor,
      map: pbr.brushedAluminum.map,
      roughnessMap: pbr.brushedAluminum.roughnessMap,
      bumpMap: pbr.brushedAluminum.bumpMap,
      bumpScale: 0.0022,
      emissive: 0x090b10,
      emissiveIntensity: 0.24,
      metalness: 0.36,
      roughness: 0.58,
      envMapIntensity: 0.34,
      depthTest: true,
      depthWrite: true,
    })
  );

  const helmetLinerMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1a1924,
      map: pbr.stitchedLeather.map,
      roughnessMap: pbr.stitchedLeather.roughnessMap,
      bumpMap: pbr.stitchedLeather.bumpMap,
      bumpScale: 0.0042,
      emissive: 0x07080d,
      emissiveIntensity: 0.2,
      metalness: 0.1,
      roughness: 0.82,
      envMapIntensity: 0.24,
      depthTest: true,
      depthWrite: true,
    })
  );

  const helmetRubberMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x111319,
      map: pbr.rubberGasket.map,
      roughnessMap: pbr.rubberGasket.roughnessMap,
      bumpMap: pbr.rubberGasket.bumpMap,
      bumpScale: 0.0036,
      emissive: 0x050609,
      emissiveIntensity: 0.18,
      metalness: 0.08,
      roughness: 0.88,
      envMapIntensity: 0.2,
      depthTest: true,
      depthWrite: true,
    })
  );

  const helmetAccentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentTrimColor,
      emissive: 0x0b0d12,
      emissiveIntensity: 0.18,
      metalness: 0.68,
      roughness: 0.38,
      envMapIntensity: 0.42,
      depthTest: true,
      depthWrite: true,
    })
  );

  // Slim vulcanized rubber visor-seal beading tracing the exact visor port edge (z = -0.1950..-0.1936)
  const sealBeadGeo = trackGeo(buildHelmetApertureBand(0.0, 0.0065, Z_APERTURE, -0.1936, 96));
  const sealBeadMesh = new THREE.Mesh(sealBeadGeo, helmetRubberMat);
  sealBeadMesh.frustumCulled = false;
  inertialRig.add(sealBeadMesh);

  // Contoured inner stitched impact-foam brow & cheek pad liner collar (z = -0.1936..-0.1892)
  const innerLinerGeo = trackGeo(buildHelmetApertureBand(0.0065, 0.0195, -0.1936, -0.1892, 96));
  const innerLinerMesh = new THREE.Mesh(innerLinerGeo, helmetLinerMat);
  innerLinerMesh.frustumCulled = false;
  inertialRig.add(innerLinerMesh);

  // Outer matte-carbon / 1979 fiberglass peripheral shell extending generously past 21:9 edges (z = -0.1892..-0.1680)
  const outerShellGeo = trackGeo(buildHelmetApertureBand(0.0195, 0.28, -0.1892, -0.1680, 96));
  const outerShellMesh = new THREE.Mesh(outerShellGeo, helmetShellMat);
  outerShellMesh.frustumCulled = false;
  inertialRig.add(outerShellMesh);

  // Subtle dark-anodized visor-lock hinge bosses tucked into outer shell rim (±0.955, +0.91 NDC)
  const bossGeo = trackGeo(new THREE.CylinderGeometry(0.0068, 0.0076, 0.005, 12));
  bossGeo.rotateX(Math.PI * 0.5);
  const helmetBossMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x161922,
      emissive: 0x05060a,
      emissiveIntensity: 0.08,
      metalness: 0.42,
      roughness: 0.72,
      envMapIntensity: 0.16,
      depthTest: true,
      depthWrite: true,
    })
  );
  const hingePosX = HINGE_BOSS_NDC_X * (-HINGE_BOSS_Z * BASE_TAN_H);
  const hingePosY = HINGE_BOSS_NDC_Y * (-HINGE_BOSS_Z * BASE_TAN_V);
  for (const side of [-1, 1] as const) {
    const boss = new THREE.Mesh(bossGeo, helmetBossMat);
    boss.position.set(side * hingePosX, hingePosY, HINGE_BOSS_Z);
    boss.rotation.y = -side * 0.35;
    boss.frustumCulled = false;
    inertialRig.add(boss);
  }

  // --- 3. Extreme Bottom-Left Contoured Oxygen-Mask Boom-Mic Silhouette + Live RX Micro-LED ---
  const micGroup = new THREE.Group();
  micGroup.name = 'PilotHelmetBoomMicGroup';
  inertialRig.add(micGroup);

  const boomTipX = BOOM_TIP_NDC_X * (-BOOM_TIP_Z * BASE_TAN_H);
  const boomTipY = BOOM_TIP_NDC_Y * (-BOOM_TIP_Z * BASE_TAN_V);
  const rxLedX = RX_LED_NDC_X * (-RX_LED_Z * BASE_TAN_H);
  const rxLedY = RX_LED_NDC_Y * (-RX_LED_Z * BASE_TAN_V);

  // Machined swivel collar tucked cleanly into extreme lower-left cheek cup (-0.86, -0.82 NDC — zero throttle overlap!)
  const swivelZ = -0.181;
  const swivelX = -0.86 * (-swivelZ * BASE_TAN_H);
  const swivelY = -0.82 * (-swivelZ * BASE_TAN_V);
  const swivelGeo = trackGeo(new THREE.CylinderGeometry(0.0062, 0.0068, 0.010, 10));
  swivelGeo.rotateZ(Math.PI * 0.5);
  const swivelMesh = new THREE.Mesh(swivelGeo, helmetShellMat);
  swivelMesh.position.set(swivelX, swivelY, swivelZ);
  swivelMesh.frustumCulled = false;
  micGroup.add(swivelMesh);

  // Flexible matte-anodized gooseneck arm anchored deep past the lower-left cheek bezel to boom-mic tip (-0.74, -0.88 NDC)
  const boomCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-1.08 * (0.182 * BASE_TAN_H), -0.825 * (0.182 * BASE_TAN_V), -0.182),
    new THREE.Vector3(-0.96 * (0.182 * BASE_TAN_H), -0.82 * (0.182 * BASE_TAN_V), -0.182),
    new THREE.Vector3(swivelX, swivelY, -0.182),
    new THREE.Vector3(-0.80 * (0.184 * BASE_TAN_H), -0.86 * (0.184 * BASE_TAN_V), -0.184),
    new THREE.Vector3(boomTipX, boomTipY, BOOM_TIP_Z),
  ]);
  const boomGeo = trackGeo(new THREE.TubeGeometry(boomCurve, 18, 0.0026, 8, false));
  const boomMesh = new THREE.Mesh(boomGeo, helmetAccentMat);
  boomMesh.frustumCulled = false;
  micGroup.add(boomMesh);

  // Dark acoustic foam wind-muff carbon microphone capsule at extreme lower-left periphery (-0.74, -0.88 NDC)
  const micCapGeo = trackGeo(new THREE.CapsuleGeometry(0.0066, 0.0135, 6, 12));
  micCapGeo.rotateZ(Math.PI * 0.44);
  const micCapMesh = new THREE.Mesh(micCapGeo, helmetRubberMat);
  micCapMesh.position.set(boomTipX, boomTipY, BOOM_TIP_Z);
  micCapMesh.frustumCulled = false;
  micGroup.add(micCapMesh);

  // Recessed headset RX indicator micro-LED pin on the boom swivel (-0.84, -0.83 NDC, real depthTest & depthWrite!)
  const micLedMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x164a44,
      transparent: true,
      opacity: 0.78,
      depthTest: true,
      depthWrite: true,
    })
  );
  const micLedGeo = trackGeo(new THREE.CircleGeometry(0.0021, 10));
  const micLedMesh = new THREE.Mesh(micLedGeo, micLedMat);
  micLedMesh.position.set(rxLedX, rxLedY, RX_LED_Z);
  micLedMesh.frustumCulled = false;
  micGroup.add(micLedMesh);

  // --- Helper: Lock frameRig scale & shader NDC uniforms to live FOV & aspect ---
  let currentFovDeg = BASE_FOV_DEG;
  let currentAspect = BASE_ASPECT;

  const syncProjectionAndScale = (fovDeg: number, aspect: number) => {
    currentFovDeg = clamp(fovDeg || BASE_FOV_DEG, 40, 130);
    currentAspect = clamp(aspect || BASE_ASPECT, 0.5, 4.0);
    const tanHalfV = Math.tan((currentFovDeg * Math.PI) / 360);
    const tanHalfH = tanHalfV * Math.max(1.0, currentAspect);

    frameRig.scale.set(tanHalfH / BASE_TAN_H, tanHalfV / BASE_TAN_V, 1);
    visorUniforms.uTanHalfH.value = tanHalfH;
    visorUniforms.uTanHalfV.value = tanHalfV;
  };

  syncProjectionAndScale(BASE_FOV_DEG, BASE_ASPECT);

  // --- Pre-allocated zero-GC runtime physiological & inertial state ---
  let gSagSmooth = 0;
  let rollLagSmooth = 0;
  let yawLagSmooth = 0;
  let pitchLagSmooth = 0;
  let photochromicSmooth = 0;
  let breathCondenseSmooth = 0;
  let breathPhase = 0;
  let heartbeatPhase = 0;
  let glocLevel = 0;
  let warnLevelSmooth = 0;
  let advisoryLevelSmooth = 0;
  let radioRxSmooth = 0;
  let auroraSmooth = 0;
  let volcanicSmooth = 0;
  let reentrySmooth = 0;
  let breathFogSmooth = 0;
  let flowStreakSmooth = 0;

  const finiteOr = (v: number | undefined, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  let cachedClimateId: string | null = null;
  let cachedPreset: ClimateConfig = getClimatePreset('alpine_mountains');

  const scratchSunDir = new THREE.Vector3(-0.4, 0.5, -0.75);
  const scratchInvCamQuat = new THREE.Quaternion();
  const scratchViewport = new THREE.Vector2(1280, 720);
  const targetSunColor = new THREE.Color(0xfff2d6);
  const targetSkyColor = new THREE.Color(0xb8d9ee);
  const targetGroundColor = new THREE.Color(0x5c6e7c);
  const targetWarnColor = new THREE.Color(0xd81c30);
  const targetAdvisoryColor = new THREE.Color(0x16d8c0);

  const sunDirUniform = visorUniforms.uSunDirCam.value as THREE.Vector3;
  const sunColorUniform = visorUniforms.uSunColor.value as THREE.Color;
  const skyColorUniform = visorUniforms.uSkyBounce.value as THREE.Color;
  const warnColorUniform = visorUniforms.uWarnColor.value as THREE.Color;
  const advisoryColorUniform = visorUniforms.uAdvisoryColor.value as THREE.Color;
  const viewportSizeUniform = visorUniforms.uViewportSize.value as THREE.Vector2;

  const resetEnvSmoothers = (): void => {
    photochromicSmooth = 0;
    breathCondenseSmooth = 0;
    breathFogSmooth = 0;
    auroraSmooth = 0;
    volcanicSmooth = 0;
    reentrySmooth = 0;
    flowStreakSmooth = 0;
    visorUniforms.uPhotochromic.value = 0;
    visorUniforms.uBreathCondense.value = 0;
    visorUniforms.uBreathWave.value = 0;
    visorUniforms.uAuroraFactor.value = 0;
    visorUniforms.uVolcanicFactor.value = 0;
    visorUniforms.uReentryHeat.value = 0;
    visorUniforms.uFlowStreaks.value = 0;
  };

  return {
    root,
    resetEnvSmoothers,
    update(
      craft: AircraftState,
      signals: SimSignals,
      dt: number,
      climate?: ClimateConfig,
      radioRxActive = false,
      fovDeg?: number,
      aspect?: number,
      envHints?: HelmetVisorEnvHints
    ) {
      const safeDt = clamp(dt, 0.001, 0.05);
      const simTime = signals.simTime ?? 0;
      micGroup.visible = true;

      // 0. Lock helmet rig scale & visor shader projection uniforms to live camera FOV & aspect
      const parentCam = (root.parent as THREE.PerspectiveCamera | null)?.isPerspectiveCamera
        ? (root.parent as THREE.PerspectiveCamera)
        : null;
      const resolvedFov = fovDeg ?? parentCam?.fov ?? currentFovDeg;
      const resolvedAspect = aspect ?? parentCam?.aspect ?? currentAspect;
      syncProjectionAndScale(resolvedFov, resolvedAspect);

      // 1. Resolve active climate preset (zero-alloc cache) & clear stale env smoothers on switch
      const prevClimateId = cachedClimateId;
      const activeId = climate?.id ?? signals.climateId ?? craft.aero.climateId ?? 'alpine_mountains';
      if (climate) {
        cachedPreset = climate;
        cachedClimateId = climate.id;
      } else if (activeId !== cachedClimateId) {
        cachedPreset = getClimatePreset(activeId);
        cachedClimateId = activeId;
      }
      if (prevClimateId !== null && cachedClimateId !== prevClimateId) {
        resetEnvSmoothers();
      }

      // 2. Transform world sunDir into body-local frame, then camera head-look frame (zero-alloc!)
      const sx = cachedPreset.sunDir.x;
      const sy = cachedPreset.sunDir.y;
      const sz = cachedPreset.sunDir.z;
      const cqx = -craft.quat.x;
      const cqy = -craft.quat.y;
      const cqz = -craft.quat.z;
      const cqw = craft.quat.w;
      const tx = 2 * (cqy * sz - cqz * sy);
      const ty = 2 * (cqz * sx - cqx * sz);
      const tz = 2 * (cqx * sy - cqy * sx);
      scratchSunDir.set(
        sx + cqw * tx + (cqy * tz - cqz * ty),
        sy + cqw * ty + (cqz * tx - cqx * tz),
        sz + cqw * tz + (cqx * ty - cqy * tx)
      );
      if (root.parent) {
        scratchInvCamQuat.copy(root.parent.quaternion).invert();
        scratchSunDir.applyQuaternion(scratchInvCamQuat);
      }
      scratchSunDir.normalize();
      sunDirUniform.copy(scratchSunDir);

      // Sync dedicated helmetScene HemisphereLight & DirectionalLight with live cockpit sun & climate
      const inCloud = clamp(signals.inCloudFactor ?? craft.aero.inCloudFactor ?? 0, 0, 1);
      const colBlend = 1 - Math.exp(-safeDt * 3.0);
      targetSunColor.set(cachedPreset.sunColorHex);
      targetSkyColor.set(cachedPreset.skyHorizonHex);
      targetGroundColor.set(cachedPreset.groundBounceHex);

      sunColorUniform.lerp(targetSunColor, colBlend);
      skyColorUniform.lerp(targetSkyColor, colBlend);

      helmetSunLight.color.lerp(targetSunColor, colBlend);
      helmetHemiLight.color.lerp(targetSkyColor, colBlend);
      helmetHemiLight.groundColor.lerp(targetGroundColor, colBlend);
      helmetSunLight.position.set(
        scratchSunDir.x * 1.25,
        scratchSunDir.y * 1.25,
        Math.max(0.38, Math.abs(scratchSunDir.z) * 0.85)
      );
      const aboveHorizon = clamp((scratchSunDir.y + 0.35) / 0.85, 0.2, 1.0);
      helmetSunLight.intensity = clamp(1.38 * aboveHorizon * (1 - inCloud * 0.65), 0.18, 1.52);
      helmetHemiLight.intensity = 0.52 + inCloud * 0.16;

      // 3. Physiological Inertial G-Load Sag, Angular Head Inertia & Pilot Breathing Micro-Sway
      const panel = instruments(signals, craft);
      const gLoad = panel.seat;
      const absG = Math.abs(gLoad);
      const gExert = panel.exertion;

      const gSagTarget = clamp((gLoad - 1.0) / 5.0, -0.35, 1.0);
      const inertRate = 1 - Math.exp(-safeDt * 8.5);
      gSagSmooth += (gSagTarget - gSagSmooth) * inertRate;

      const rollTarget = clamp(-(craft.omega.z ?? 0) * 0.012 - (craft.controls.roll ?? 0) * 0.008, -0.022, 0.022);
      const yawTarget = clamp(-(craft.omega.y ?? 0) * 0.010, -0.018, 0.018);
      const pitchTarget = clamp(-(craft.omega.x ?? 0) * 0.012 - gSagSmooth * 0.018, -0.028, 0.022);
      rollLagSmooth += (rollTarget - rollLagSmooth) * inertRate;
      yawLagSmooth += (yawTarget - yawLagSmooth) * inertRate;
      pitchLagSmooth += (pitchTarget - pitchLagSmooth) * inertRate;

      // Physiological breathing cadence (synced to pilotPhysiology breathRateHz & breathCycle when available)
      const breathHz = clamp(
        finiteOr(envHints?.breathRateHz ?? craft.aero.pilotBreathRateHz, 0.22 + gExert * 0.24),
        0.18,
        1.4
      );
      breathPhase = (breathPhase + safeDt * breathHz * Math.PI * 2) % (Math.PI * 2);
      const heartRateBpm = clamp(
        finiteOr(envHints?.heartRateBpm ?? craft.aero.pilotHeartRateBpm, 72 + gExert * 56),
        58,
        195
      );
      heartbeatPhase = (heartbeatPhase + safeDt * (heartRateBpm / 60) * Math.PI * 2) % (Math.PI * 2);
      const hasSimCycle = craft._physiology?.breathCycle !== undefined;
      const breathSwayY =
        (hasSimCycle ? panel.breathLift : Math.sin(breathPhase)) * (0.0012 + gExert * 0.0008);
      const breathSwayPitch =
        (hasSimCycle ? Math.sin(panel.cycle * Math.PI * 2) : Math.cos(breathPhase)) *
        (0.0020 + gExert * 0.0012);

      // Aerodynamic stall buffet & high-G airframe vibration micro-tremor
      const buffet = panel.air ? clamp(Math.max(craft.aero.buffet ?? 0, craft.controls.stickShaker ?? 0), 0, 1) : 0;
      const vibAmp = buffet * 0.0015 + clamp((absG - 4.2) / 3.5, 0, 1) * 0.0006;
      const vibX = Math.sin(simTime * 59.0) * vibAmp;
      const vibY = Math.cos(simTime * 71.0) * vibAmp;

      inertialRig.position.set(
        yawLagSmooth * 0.14 + vibX,
        -gSagSmooth * 0.0055 + breathSwayY + vibY,
        Math.max(0, gSagSmooth) * 0.0024
      );
      inertialRig.rotation.set(
        pitchLagSmooth + breathSwayPitch,
        yawLagSmooth * 0.48,
        rollLagSmooth
      );

      // 4. Photochromic Automatic Glare Adaptation (desert sun / snow glare / direct sun look)
      const tempC = finiteOr(craft.aero.tempC ?? signals.tempC, 8);
      const forwardSunGlare = clamp((-scratchSunDir.z - 0.15) / 0.85, 0, 1);
      const desertGlare = cachedPreset.id === 'arid_desert' ? 0.62 : 0.0;
      const alpineSnowGlare =
        cachedPreset.id === 'alpine_mountains' && tempC < 4.5 ? 0.36 : 0.0;
      const oceanGlintGlare = cachedPreset.id === 'open_ocean' ? 0.26 : 0.0;
      const polarAuroraGlare =
        cachedPreset.id === 'polar_aurora' ? (tempC < 0 ? 0.42 : 0.32) : 0.0;
      const twilightRidgeGlare =
        cachedPreset.id === 'twilight_ridge' ? (tempC < 0 ? 0.34 : 0.24) : 0.0;
      const volcanicCalderaGlare =
        cachedPreset.id === 'volcanic_caldera' ? 0.48 : 0.0;
      const baseClimateGlare = Math.max(
        desertGlare,
        alpineSnowGlare,
        oceanGlintGlare,
        polarAuroraGlare,
        twilightRidgeGlare,
        volcanicCalderaGlare,
        0.12
      );
      const photoTarget = clamp(
        (baseClimateGlare + forwardSunGlare * 0.56) * (1 - inCloud * 0.78),
        0,
        1
      );
      photochromicSmooth += (photoTarget - photochromicSmooth) * (1 - Math.exp(-safeDt * 1.35));

      // 5. Oxygen-Mask Breath Micro-Condensation (high-G > 3.2G, freezing air < 0°C, cold thermal stress, or high altitude)
      //    Strictly gated off at/above 20°C so hot worlds (e.g., Vulcan +48°C) show zero white frost-like mist smears.
      const warmCondenseGate = clamp((20 - tempC) / 2.0, 0, 1);
      const coldFactor = clamp(-tempC / 10.0, 0, 1);
      const highAltFactor = clamp((craft.pos.y - 360) / 260, 0, 1);
      const thermalStress = clamp(craft.aero.pilotThermalStress ?? 0, 0, 1);
      if (warmCondenseGate <= 0) {
        breathCondenseSmooth = 0;
        breathFogSmooth = 0;
      } else {
        const condenseTarget = clamp(
          (Math.max(
            gExert * 0.92,
            coldFactor * 0.72,
            highAltFactor * 0.56,
            thermalStress * 0.48 * coldFactor
          ) +
            coldFactor * gExert * 0.28) *
            warmCondenseGate,
          0,
          1
        );
        breathCondenseSmooth += (condenseTarget - breathCondenseSmooth) * (1 - Math.exp(-safeDt * 1.8));
        const cycleExhale =
          panel.cycle > 0.44 ? Math.sin(((panel.cycle - 0.44) / 0.56) * Math.PI) ** 2 : 0;
        const phaseExhale = Math.pow(Math.max(0, Math.sin(breathPhase)), 1.55);
        const rawExhale = craft._physiology?.breathCycle !== undefined ? cycleExhale : phaseExhale;
        const fogRate = rawExhale > breathFogSmooth ? 9.5 + breathHz * 4.0 : 2.6 + breathHz * 1.4;
        breathFogSmooth += (rawExhale - breathFogSmooth) * (1 - Math.exp(-safeDt * fogRate));
      }
      const breathExhale = clamp(breathFogSmooth, 0, 1);

      // 6. Two-Stage Visceral High-G Adrenaline vs Ultra-High-G (>7.5G) Greyout & Full G-LOC Blackout
      const simAdrenaline = clamp(
        craft.aero.adrenalineIntensity ?? signals.playerAdrenaline ?? clamp((gLoad - 3.2) / 3.8, 0, 1),
        0,
        1
      );
      const simGreyout = clamp(craft.aero.greyoutFactor ?? signals.playerGreyout ?? 0, 0, 1);
      const simBlackout = clamp(craft.aero.blackoutFactor ?? signals.playerBlackout ?? 0, 0, 1);
      const simRedout = clamp(craft.aero.redoutFactor ?? signals.playerRedout ?? 0, 0, 1);
      glocLevel = simGreyout;

      // 7. Peripheral Visor Optical Warning Bezel Glow (Crimson / Amber / Emerald-Cyan)
      const terrainWarn = panel.near;
      const stallWarn = panel.stalled;
      const overGWarn = panel.overload || simGreyout > 0.15 || panel.blackout;
      const icingWarn =
        (signals.icingFactor ?? craft.aero.icingFactor ?? 0) > 0.12 ||
        (signals.frostOnGlass ?? craft.aero.frostOnGlass ?? 0) > 0.18;
      const shearWarn =
        (signals.playerSoarPulse ?? craft.aero.soarBoostPulse ?? 0) > 0.25 ||
        (craft.flowSample?.shearProximity ?? 0) > 0.55;

      let warnTarget = 0;
      if (terrainWarn || stallWarn || overGWarn) {
        const pulseHz = terrainWarn ? 16.0 : 11.0;
        const pulse = 0.55 + 0.45 * Math.sin(simTime * pulseHz);
        warnTarget = 0.65 + pulse * 0.35;
        targetWarnColor.setRGB(0.86, 0.10, 0.18);
      } else if (panel.air && (icingWarn || (shearWarn && !panel.releaseReady))) {
        const pulse = 0.62 + 0.38 * Math.sin(simTime * 6.5);
        warnTarget = 0.48 + pulse * 0.34;
        targetWarnColor.setRGB(0.86, 0.56, 0.10);
      }
      warnLevelSmooth += (warnTarget - warnLevelSmooth) * (1 - Math.exp(-safeDt * 11.0));
      warnColorUniform.lerp(targetWarnColor, 1 - Math.exp(-safeDt * 12.0));

      // Emerald-Cyan Optical Advisory Arcs (VHF RX / SLINGSHOT / FULL FLOW)
      const slingshotActive =
        (signals.playerSlingshotPulse ?? craft.aero.slingshotPulse ?? 0) > 0.2 ||
        Boolean(signals.recentSlingshot);
      const fullFlowActive = Boolean(signals.playerFullFlow);
      const rxTarget = radioRxActive ? 1.0 : 0.0;
      radioRxSmooth += (rxTarget - radioRxSmooth) * (1 - Math.exp(-safeDt * 14.0));

      let advTarget = 0;
      if (warnTarget > 0) {
        advTarget = 0;
      } else if (panel.releaseReady || panel.flight?.medium === 'breaching') {
        advTarget = 0.42 + 0.12 * Math.sin(simTime * 18);
        targetAdvisoryColor.setRGB(0.12, 0.95, 0.76);
      } else if (radioRxActive) {
        const commsPulse = 0.65 + 0.35 * Math.sin(simTime * 12.0);
        // Whisper-subtle 0.24 peak on normal VHF RX so bold bezel lighting stays exclusive to flight hazards
        advTarget = 0.16 + commsPulse * 0.08;
        targetAdvisoryColor.setRGB(0.14, 0.76, 0.64);
      } else if (slingshotActive) {
        const slingPulse = 0.6 + 0.4 * Math.sin(simTime * 10.0);
        advTarget = 0.34 + slingPulse * 0.22;
        targetAdvisoryColor.setRGB(0.18, 0.84, 0.76);
      } else if (fullFlowActive) {
        const flowPulse = 0.5 + 0.5 * Math.cos((signals.beatPhase ?? 0) * Math.PI * 2);
        advTarget = 0.20 + flowPulse * 0.14;
        targetAdvisoryColor.setRGB(0.10, 0.78, 0.74);
      }
      advisoryLevelSmooth += (advTarget - advisoryLevelSmooth) * (1 - Math.exp(-safeDt * 8.5));
      advisoryColorUniform.lerp(targetAdvisoryColor, 1 - Math.exp(-safeDt * 10.0));

      // Pulse subtle boom-mic RX micro-LED pin in sync with VHF headset comms
      if (radioRxSmooth > 0.05) {
        const rxFlicker = 0.72 + 0.28 * Math.sin(simTime * 22.0);
        micLedMat.color.setRGB(
          0.18 + radioRxSmooth * 0.68 * rxFlicker,
          0.32 + radioRxSmooth * 0.52 * rxFlicker,
          0.26 + radioRxSmooth * 0.34 * rxFlicker
        );
        micLedMat.opacity = 0.55 + radioRxSmooth * 0.40;
      } else {
        micLedMat.color.setHex(0x163834);
        micLedMat.opacity = 0.42;
      }

      // 8. Update visor shader uniforms (zero allocations)
      const perfusion = clamp(
        finiteOr(
          envHints?.cerebralPerfusion ?? craft.aero.cerebralPerfusion ?? signals.playerCerebralPerfusion,
          1
        ),
        0,
        1
      );
      const hrHighStress = heartRateBpm > 125 ? clamp((heartRateBpm - 125) / 55, 0, 1) : 0;
      const perfusionStress = perfusion < 0.65 ? clamp((0.65 - perfusion) / 0.50, 0, 1) : 0;
      const pulseDrive = clamp(Math.max(hrHighStress, perfusionStress, simGreyout * 0.85), 0, 1);
      const lub = Math.pow(Math.max(0, Math.sin(heartbeatPhase)), 8.0);
      const dub = Math.pow(Math.max(0, Math.sin(heartbeatPhase - 0.55)), 10.0) * 0.55;

      const auroraTarget = clamp(
        finiteOr(envHints?.worldAuroraFactor ?? craft.aero.worldAuroraFactor ?? cachedPreset.auroraIntensity, 0),
        0,
        1
      );
      const volcanicTarget = clamp(
        finiteOr(envHints?.worldVolcanicFactor ?? craft.aero.worldVolcanicFactor ?? cachedPreset.volcanicIntensity, 0),
        0,
        1
      );
      const reentryTarget = clamp(
        finiteOr(envHints?.reentryHeatFactor ?? craft.aero.reentryHeatFactor, 0),
        0,
        1
      );
      const envBlend = 1 - Math.exp(-safeDt * 2.8);
      auroraSmooth += (auroraTarget - auroraSmooth) * envBlend;
      volcanicSmooth += (volcanicTarget - volcanicSmooth) * envBlend;
      reentrySmooth += (reentryTarget - reentrySmooth) * (1 - Math.exp(-safeDt * 5.2));

      flowStreakSmooth = 0;

      visorUniforms.uTime.value = simTime;
      visorUniforms.uPhotochromic.value = photochromicSmooth;
      visorUniforms.uBreathCondense.value = breathCondenseSmooth;
      visorUniforms.uBreathWave.value = breathExhale;
      visorUniforms.uHeartbeatPulse.value = clamp(pulseDrive * (lub + dub), 0, 1);
      visorUniforms.uAdrenaline.value = simAdrenaline;
      visorUniforms.uGloc.value = glocLevel;
      visorUniforms.uBlackout.value = simBlackout;
      visorUniforms.uRedout.value = simRedout;
      visorUniforms.uWarnLevel.value = warnLevelSmooth;
      visorUniforms.uAdvisoryLevel.value = advisoryLevelSmooth;
      visorUniforms.uAuroraFactor.value = auroraSmooth;
      visorUniforms.uVolcanicFactor.value = volcanicSmooth;
      visorUniforms.uReentryHeat.value = reentrySmooth;
      visorUniforms.uFlowStreaks.value = 0;
      visorUniforms.uFixationDot.value = 0;
    },
    updateFromLocomotion(
      telemetry: LocomotionVisorTelemetry,
      cameraWorldQuat: THREE.Quaternion,
      sunDir: THREE.Vector3,
      ambientTempC: number,
      dt: number,
      simTime: number,
      fovDeg?: number,
      aspect?: number
    ) {
      const safeDt = clamp(finiteOr(dt, 1 / 60), 0.001, 0.05);
      const safeTime = finiteOr(simTime, 0);
      micGroup.visible = telemetry.mode === 'aircraft';

      // 0. Lock helmet rig scale & visor shader projection uniforms to live camera FOV & aspect
      const parentCam = (root.parent as THREE.PerspectiveCamera | null)?.isPerspectiveCamera
        ? (root.parent as THREE.PerspectiveCamera)
        : null;
      const resolvedFov = fovDeg ?? parentCam?.fov ?? currentFovDeg;
      const resolvedAspect = aspect ?? parentCam?.aspect ?? currentAspect;
      syncProjectionAndScale(resolvedFov, resolvedAspect);

      // 1. Transform world sunDir by live cameraWorldQuat (NEVER parked craft.quat!) — zero allocations
      const rawSx = finiteOr(sunDir?.x, -0.4);
      const rawSy = finiteOr(sunDir?.y, 0.5);
      const rawSz = finiteOr(sunDir?.z, -0.75);
      const sunLenSq = rawSx * rawSx + rawSy * rawSy + rawSz * rawSz;
      if (sunLenSq > 1e-8) {
        const invLen = 1 / Math.sqrt(sunLenSq);
        scratchSunDir.set(rawSx * invLen, rawSy * invLen, rawSz * invLen);
      } else {
        scratchSunDir.set(-0.4, 0.5, -0.75).normalize();
      }

      const qx = finiteOr(cameraWorldQuat?.x, 0);
      const qy = finiteOr(cameraWorldQuat?.y, 0);
      const qz = finiteOr(cameraWorldQuat?.z, 0);
      const qw = finiteOr(cameraWorldQuat?.w, 1);
      const qLenSq = qx * qx + qy * qy + qz * qz + qw * qw;
      if (qLenSq > 1e-8) {
        const invQLen = 1 / Math.sqrt(qLenSq);
        scratchInvCamQuat.set(qx * invQLen, qy * invQLen, qz * invQLen, qw * invQLen).invert();
        scratchSunDir.applyQuaternion(scratchInvCamQuat);
      }
      scratchSunDir.normalize();
      sunDirUniform.copy(scratchSunDir);

      // 2. Sync dedicated helmetScene lights to live camera-relative sun & ambient temperature
      const safeTempC = finiteOr(ambientTempC, 15);
      const heatLoad = clamp(finiteOr(telemetry.heatLoad, 0), 0, 1);
      const frostLoad = clamp(finiteOr(telemetry.frostLoad, 0), 0, 1);
      const hotFactor = clamp((safeTempC - 28.0) / 42.0, 0, 1);
      const coldFactor = safeTempC < 0 ? clamp(-safeTempC / 12.0, 0, 1) : 0;

      const colBlend = 1 - Math.exp(-safeDt * 3.0);
      if (hotFactor > coldFactor) {
        targetSunColor.setRGB(1.0, 0.88 - hotFactor * 0.16, 0.72 - hotFactor * 0.24);
        targetSkyColor.setRGB(0.84, 0.72 - hotFactor * 0.12, 0.62 - hotFactor * 0.18);
        targetGroundColor.setRGB(0.42, 0.26, 0.20);
      } else if (coldFactor > 0) {
        targetSunColor.setRGB(0.88, 0.94, 1.0);
        targetSkyColor.setRGB(0.66, 0.82, 0.94);
        targetGroundColor.setRGB(0.46, 0.56, 0.66);
      } else {
        targetSunColor.setHex(0xfff2d6);
        targetSkyColor.setHex(0xb8d9ee);
        targetGroundColor.setHex(0x5c6e7c);
      }
      sunColorUniform.lerp(targetSunColor, colBlend);
      skyColorUniform.lerp(targetSkyColor, colBlend);
      helmetSunLight.color.lerp(targetSunColor, colBlend);
      helmetHemiLight.color.lerp(targetSkyColor, colBlend);
      helmetHemiLight.groundColor.lerp(targetGroundColor, colBlend);
      helmetSunLight.position.set(
        scratchSunDir.x * 1.25,
        scratchSunDir.y * 1.25,
        Math.max(0.38, Math.abs(scratchSunDir.z) * 0.85)
      );
      const aboveHorizon = clamp((scratchSunDir.y + 0.35) / 0.85, 0.2, 1.0);
      helmetSunLight.intensity = clamp(1.38 * aboveHorizon, 0.22, 1.52);
      helmetHemiLight.intensity = 0.54;

      // 3. Relax aircraft inertial G-sag cleanly; apply gentle on-foot physiological breath sway
      const inertRate = 1 - Math.exp(-safeDt * 10.0);
      gSagSmooth += (0 - gSagSmooth) * inertRate;
      rollLagSmooth += (0 - rollLagSmooth) * inertRate;
      yawLagSmooth += (0 - yawLagSmooth) * inertRate;
      pitchLagSmooth += (0 - pitchLagSmooth) * inertRate;

      const breathHz = clamp(finiteOr(telemetry.breathRateHz, 0.25), 0.18, 1.8);
      breathPhase = (breathPhase + safeDt * breathHz * Math.PI * 2) % (Math.PI * 2);
      const heartRateBpm = clamp(finiteOr(telemetry.heartRateBpm, 68), 45, 210);
      heartbeatPhase = (heartbeatPhase + safeDt * (heartRateBpm / 60) * Math.PI * 2) % (Math.PI * 2);

      const exertionFromBreath = clamp((breathHz - 0.30) / 0.90, 0, 1);
      const stamina = clamp(finiteOr(telemetry.stamina, 1), 0, 1);
      const exertionFromStamina = clamp((1 - stamina) * 0.65, 0, 1);
      const swayScale = telemetry.firstPerson && telemetry.mode === 'on_foot' ? 0.45 : 0.75;
      const breathSwayY = Math.sin(breathPhase) * (0.0008 + exertionFromBreath * 0.0006) * swayScale;
      const breathSwayPitch =
        Math.cos(breathPhase) * (0.0012 + exertionFromBreath * 0.0008) * swayScale;

      inertialRig.position.set(
        yawLagSmooth * 0.14,
        -gSagSmooth * 0.0055 + breathSwayY,
        Math.max(0, gSagSmooth) * 0.0024
      );
      inertialRig.rotation.set(
        pitchLagSmooth + breathSwayPitch,
        yawLagSmooth * 0.48,
        rollLagSmooth
      );

      // 4. Photochromic sun glare adaptation driven purely by camera-relative sunDir & ambient temp
      const forwardSunGlare = clamp((-scratchSunDir.z - 0.15) / 0.85, 0, 1);
      const photoTarget = clamp(
        0.10 + forwardSunGlare * 0.68 + hotFactor * 0.18 + coldFactor * 0.16,
        0,
        1
      );
      photochromicSmooth += (photoTarget - photochromicSmooth) * (1 - Math.exp(-safeDt * 1.8));

      // 5. Breath condensation responds to Borealis cold (< 0°C), frostLoad, and breathRateHz
      //    Strictly gated off at/above 20°C so hot worlds (e.g., Vulcan +48°C) show zero white frost-like mist smears.
      const warmCondenseGate = clamp((20 - safeTempC) / 2.0, 0, 1);
      if (warmCondenseGate <= 0) {
        breathCondenseSmooth = 0;
        breathFogSmooth = 0;
      } else {
        const condenseTarget = clamp(
          (Math.max(
            coldFactor * 0.92,
            frostLoad * 0.85,
            exertionFromBreath * 0.78,
            exertionFromStamina * 0.40
          ) +
            coldFactor * exertionFromBreath * 0.25) *
            warmCondenseGate,
          0,
          1
        );
        breathCondenseSmooth += (condenseTarget - breathCondenseSmooth) * (1 - Math.exp(-safeDt * 2.2));
        const rawExhale = Math.pow(Math.max(0, Math.sin(breathPhase)), 1.55);
        const fogRate = rawExhale > breathFogSmooth ? 9.5 + breathHz * 4.0 : 2.6 + breathHz * 1.4;
        breathFogSmooth += (rawExhale - breathFogSmooth) * (1 - Math.exp(-safeDt * fogRate));
      }
      const breathExhale = clamp(breathFogSmooth, 0, 1);

      // 6. Thermal rim shimmer responds to Vulcan heat / heatLoad; preserve optional aurora rim on foot
      const thermalTarget = clamp(Math.max(heatLoad, hotFactor * 0.85), 0, 1);
      const rawAurora = (
        telemetry as LocomotionVisorTelemetry & { worldAuroraFactor?: number }
      ).worldAuroraFactor;
      const auroraTarget = clamp(finiteOr(rawAurora, 0), 0, 1);
      const envBlend = 1 - Math.exp(-safeDt * 3.2);
      volcanicSmooth += (thermalTarget - volcanicSmooth) * envBlend;
      auroraSmooth += (auroraTarget - auroraSmooth) * envBlend;
      reentrySmooth += (0 - reentrySmooth) * (1 - Math.exp(-safeDt * 6.0));

      // 7. Heartbeat vignette pulse reads live heartRateBpm (> 125 bpm stress band)
      const hrStress = heartRateBpm > 125 ? clamp((heartRateBpm - 125) / 55, 0, 1) : 0;
      const lub = Math.pow(Math.max(0, Math.sin(heartbeatPhase)), 8.0);
      const dub = Math.pow(Math.max(0, Math.sin(heartbeatPhase - 0.55)), 10.0) * 0.55;

      // 8. Peripheral Runner's Flow speed streaks activate smoothly strictly above speedMps > 9.5
      const safeSpeed = Math.max(0, finiteOr(telemetry.speedMps, 0));
      let flowStreakTarget = 0;
      if (safeSpeed > 9.5) {
        const speedT = clamp((safeSpeed - 9.5) / 4.5, 0, 1);
        const smoothT = speedT * speedT * (3 - 2 * speedT);
        const flowBoost = 0.72 + 0.28 * clamp(finiteOr(telemetry.flowMeter, 0), 0, 1);
        flowStreakTarget = clamp(smoothT * flowBoost, 0, 1);
      }
      flowStreakSmooth += (flowStreakTarget - flowStreakSmooth) * (1 - Math.exp(-safeDt * 6.5));
      if (safeSpeed <= 9.5 && flowStreakSmooth < 0.002) {
        flowStreakSmooth = 0;
      }

      // 9. Suppress ALL false aircraft STALL / TERRAIN / GLOC / blackout / redout bezel warnings when mode !== 'aircraft'
      warnLevelSmooth = 0;
      advisoryLevelSmooth = 0;
      glocLevel = 0;
      radioRxSmooth = 0;
      micLedMat.color.setHex(0x163834);
      micLedMat.opacity = 0.42;

      visorUniforms.uTime.value = safeTime;
      visorUniforms.uPhotochromic.value = photochromicSmooth;
      visorUniforms.uBreathCondense.value = breathCondenseSmooth;
      visorUniforms.uBreathWave.value = breathExhale;
      visorUniforms.uHeartbeatPulse.value = clamp(hrStress * (lub + dub), 0, 1);
      visorUniforms.uAdrenaline.value = 0;
      visorUniforms.uGloc.value = 0;
      visorUniforms.uBlackout.value = 0;
      visorUniforms.uRedout.value = 0;
      visorUniforms.uWarnLevel.value = 0;
      visorUniforms.uAdvisoryLevel.value = 0;
      visorUniforms.uAuroraFactor.value = auroraSmooth;
      visorUniforms.uVolcanicFactor.value = volcanicSmooth;
      visorUniforms.uReentryHeat.value = reentrySmooth;
      visorUniforms.uFlowStreaks.value = flowStreakSmooth;
      visorUniforms.uFixationDot.value =
        telemetry.firstPerson && telemetry.mode === 'on_foot' ? 1 : 0;
    },
    renderPass(renderer: THREE.WebGLRenderer, mainCamera: THREE.PerspectiveCamera) {
      if (!root.visible) return;

      const fov = mainCamera.fov || currentFovDeg;
      const aspect = mainCamera.aspect || currentAspect;
      syncProjectionAndScale(fov, aspect);
      if (typeof renderer.getDrawingBufferSize === 'function') {
        renderer.getDrawingBufferSize(scratchViewport);
        if (scratchViewport.x > 0 && scratchViewport.y > 0) {
          viewportSizeUniform.copy(scratchViewport);
        }
      }

      helmetCamera.fov = fov;
      helmetCamera.aspect = aspect;
      helmetCamera.near = 0.04;
      helmetCamera.far = 2.0;
      helmetCamera.updateProjectionMatrix();

      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(helmetScene, helmetCamera);
      renderer.autoClear = prevAutoClear;
    },
    dispose() {
      for (let i = 0; i < localGeometries.length; i++) {
        localGeometries[i].dispose();
      }
      for (let i = 0; i < localMaterials.length; i++) {
        localMaterials[i].dispose();
      }
      localGeometries.length = 0;
      localMaterials.length = 0;
    },
  };
}
