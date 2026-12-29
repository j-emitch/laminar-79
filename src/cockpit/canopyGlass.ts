import * as THREE from 'three';
import { getClimatePreset, type ClimateConfig } from '../sim/climate';
import { assertNever, CRAFT_SPECS } from '../sim/craftSpecs';
import { clamp } from '../sim/math';
import type { AircraftState, CraftTierId, SimSignals } from '../sim/types';

export interface CanopyGlassSystem {
  mesh: THREE.Mesh;
  update(
    craft: AircraftState,
    signals: SimSignals,
    dt: number,
    climate?: ClimateConfig,
    moistureBurst?: number
  ): void;
}

const CANOPY_VERT = /* glsl */ `
  varying vec3 vLocalPos;
  varying vec3 vLocalNormal;
  varying vec2 vCanopyUv;

  void main() {
    vLocalPos = position;
    vLocalNormal = normalize(normal);
    vCanopyUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CANOPY_FRAG = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uAirspeed;
  uniform float uAlpha;
  uniform float uBeta;
  uniform float uRain;
  uniform float uMist;
  uniform float uSeaSpray;
  uniform float uFrost;
  uniform float uDust;
  uniform float uInCloud;
  uniform float uDirectSun;
  uniform float uHeatShimmer;
  uniform float uReentryHeat;
  uniform float uMachNumber;
  uniform float uIcing;
  uniform float uTierStyle;
  uniform vec3 uSunDirLocal;
  uniform vec3 uSunColor;
  uniform vec3 uSkyBounce;
  uniform vec3 uInternalTint;

  varying vec3 vLocalPos;
  varying vec3 vLocalNormal;
  varying vec2 vCanopyUv;

  // Deterministic 2D hashes for Voronoi droplets & fractal rime frost
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm3(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 3; i++) {
      v += amp * vnoise(p);
      p = rot * p * 2.08 + vec2(7.3, 4.1);
      amp *= 0.5;
    }
    return v;
  }

  // Slow-speed gravity-trickling refractive water micro-beads (aspect-true & ~60% smaller than R6)
  // Returns vec4(bodyMask, darkTopMeniscus, brightBottomCaustic, pinGlint)
  vec4 rainBeadLens(vec2 uv, float scale, float speed, float density, float seedOffset) {
    // Aspect-true canopy angular grid (224 deg azimuth / 102 deg elevation ~= 2.20)
    vec2 gv = uv * vec2(scale * 2.20, scale);
    float colId = floor(gv.x);
    float colRand = hash12(vec2(colId + seedOffset, 19.7));
    gv.y += uTime * speed * (0.58 + colRand * 0.72) + colRand * 17.0;

    vec2 cell = floor(gv);
    vec2 f = fract(gv) - 0.5;
    vec2 rnd = hash22(cell + vec2(seedOffset, seedOffset * 1.7));

    float present = step(1.0 - density, rnd.x);
    if (present < 0.5) return vec4(0.0);

    vec2 dropPos = vec2((rnd.x - 0.5) * 0.56, (rnd.y - 0.5) * 0.44);
    vec2 d = f - dropPos;
    d.y *= 1.18; // Clean teardrop vertical proportion (never fat horizontal commas)
    float dist = length(d);
    // Fine crystal water micro-bead radius (~62% smaller than R6 0.175..0.30)
    float rad = 0.068 + rnd.y * 0.048;

    float bead = (1.0 - smoothstep(rad * 0.38, rad, dist));
    vec2 lensN = d / max(rad, 0.001);
    float rimZone = smoothstep(rad * 0.42, rad * 0.96, dist) * bead;
    // Ultra-thin dark upper refractive meniscus + subtle lower sunlit caustic edge
    float topShadow = smoothstep(0.08, 0.78, lensN.y) * rimZone;
    float botCaustic = (1.0 - smoothstep(-0.80, 0.08, lensN.y)) * rimZone;
    // Delicate upper-left pinpoint sky/sun optical sparkle
    float pinGlint = (1.0 - smoothstep(rad * 0.08, rad * 0.38, length(d - vec2(-rad * 0.24, rad * 0.28)))) * bead;

    // Hair-fine gravity-aligned wet trickle tail above descending micro-bead
    float trailW = rad * 0.34;
    float trailMask = (1.0 - smoothstep(0.0, trailW, abs(d.x)))
      * smoothstep(0.02, 0.16, d.y)
      * (1.0 - smoothstep(0.04, 0.42, d.y)) * 0.24;
    float trailEdge = (1.0 - smoothstep(trailW * 0.35, trailW * 1.15, abs(d.x)))
      * smoothstep(0.0, trailW * 0.45, abs(d.x))
      * smoothstep(0.02, 0.14, d.y) * (1.0 - smoothstep(0.05, 0.40, d.y)) * 0.26;

    return vec4(
      clamp(bead + trailMask, 0.0, 1.0),
      clamp(topShadow + trailEdge * 0.65, 0.0, 1.0),
      clamp(botCaustic + trailEdge * 0.55, 0.0, 1.0),
      pinGlint
    );
  }

  // Physically accurate slipstream-aligned aerodynamic micro-streaks radiating smoothly outward & aft
  // ZERO polar spiral warp; constant physical hair-fine rivulet width across the entire canopy dome!
  // Returns vec4(rivuletMask, darkMeniscus, brightCaustic, headGlint)
  vec4 airflowRivuletLayer(float angle, float rad, float laneCount, float radFreq, float speed, float density, float seed) {
    float streakSpeed = speed * (0.48 + 0.52 * clamp(rad * 1.25, 0.0, 1.0));
    float uLane = (angle / 6.2831853 + 0.5) * laneCount;
    float laneId = mod(floor(uLane), laneCount);
    float laneRand = hash12(vec2(laneId + seed, 41.3));
    vec2 p = vec2(uLane, rad * radFreq - uTime * streakSpeed - laneRand * 23.0);

    vec2 cell = floor(p);
    vec2 f = fract(p) - 0.5;
    vec2 rnd = hash22(vec2(mod(cell.x, laneCount), cell.y) + vec2(seed * 2.1, seed));

    float isDrop = step(1.0 - density, rnd.x);
    if (isDrop < 0.5) return vec4(0.0);

    // Physical arc-length cross-stream coordinate so streaks stay hair-fine at every radius
    float laneArc = (6.2831853 * max(rad, 0.16)) / laneCount;
    float signedDx = f.x - (rnd.x - 0.5) * 0.36;
    float physDx = signedDx * laneArc;
    float absPhysDx = abs(physDx);
    float dy = f.y - (rnd.y - 0.5) * 0.24;
    float physDy = dy / max(radFreq, 1.0);

    // Hair-fine crystal water trail width (~65% thinner than R6; stays crisp 2-3px everywhere)
    float physWidth = min(0.0024 + rnd.y * 0.0017, laneArc * 0.14);
    float streakLen = 0.34 + rnd.x * 0.32;
    float tailEnv = smoothstep(-streakLen, -0.02, dy) * (1.0 - smoothstep(-0.02, 0.08, dy));
    float taper = mix(0.42, 1.0, smoothstep(-streakLen, 0.0, dy));
    float wNow = physWidth * taper;
    float filament = (1.0 - smoothstep(wNow * 0.18, wNow, absPhysDx)) * tailEnv;

    // Tiny crystal leading micro-droplet head streaming along the airflow vector
    float headRad = physWidth * 1.42;
    vec2 headD = vec2(physDx, physDy * 0.72);
    float headDist = length(headD);
    float headMask = (1.0 - smoothstep(headRad * 0.32, headRad, headDist));
    float headRim = smoothstep(headRad * 0.36, headRad * 0.94, headDist) * headMask;

    float darkEdge = smoothstep(0.04, 0.70, headD.y / max(headRad, 0.0005)) * headRim * 0.85
      + smoothstep(0.0, wNow * 0.88, physDx) * (1.0 - smoothstep(wNow * 0.24, wNow * 1.15, physDx)) * tailEnv * 0.44;
    float brightEdge = (1.0 - smoothstep(-0.70, -0.04, headD.y / max(headRad, 0.0005))) * headRim * 0.85
      + (1.0 - smoothstep(-wNow * 0.88, 0.0, physDx)) * smoothstep(-wNow * 1.15, -wNow * 0.24, physDx) * tailEnv * 0.44;
    float headGlint = (1.0 - smoothstep(headRad * 0.08, headRad * 0.44, length(headD - vec2(-headRad * 0.20, -headRad * 0.24)))) * headMask;

    return vec4(
      clamp(filament * 0.68 + headMask, 0.0, 1.0),
      clamp(darkEdge, 0.0, 1.0),
      clamp(brightEdge, 0.0, 1.0),
      headGlint
    );
  }

  // Standard alpha-over compositor (preserves dark refractive menisci AND bright caustics cleanly!)
  void blendOver(inout vec3 dstCol, inout float dstAlpha, vec3 srcCol, float srcAlpha) {
    float a = clamp(srcAlpha, 0.0, 0.92);
    float outA = a + dstAlpha * (1.0 - a);
    if (outA > 0.0005) {
      dstCol = (srcCol * a + dstCol * dstAlpha * (1.0 - a)) / outA;
    }
    dstAlpha = outA;
  }

  void main() {
    // Camera sits at cockpit-local (0, 0.06, 0.08)
    vec3 camPos = vec3(0.0, 0.06, 0.08);
    vec3 viewVec = vLocalPos - camPos;
    vec3 viewDir = normalize(viewVec);
    vec3 N = normalize(vLocalNormal);
    vec3 V = -viewDir;
    vec3 sunDirN = normalize(uSunDirLocal);

    // Clean cutout along the glare-shield & side console horizon so glass never veils the CRT/dials
    float lowerCut = smoothstep(-0.24, -0.07, vLocalPos.y);
    if (lowerCut < 0.004) discard;

    // Angular distance from dead-center flight reticle (0, 0, -1)
    float cosFwd = clamp(dot(viewDir, vec3(0.0, 0.0, -1.0)), -1.0, 1.0);
    float centerAngle = acos(cosFwd);
    // Wide optical clear zone across the pilot's primary forward sightline so the center windshield stays razor-crisp
    float centerClear = smoothstep(0.24, 0.72, centerAngle);
    float edgeDist = clamp(centerAngle / 1.12, 0.0, 1.25);

    // 1. Optically pure center + tangible curved pressurized acrylic Fresnel rim reflection!
    float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);
    float fresnel = pow(1.0 - ndotv, 2.55);
    float edgeBand = smoothstep(0.28, 1.02, edgeDist);
    float acrylicMask = (fresnel * 0.64 + edgeBand * 0.16) * (0.10 + 0.90 * centerClear);

    vec3 glassCol = mix(uSkyBounce * 0.58 + vec3(0.06, 0.10, 0.14), uInternalTint * 0.50, 0.36);
    if (uTierStyle > 0.5 && uTierStyle < 1.5) {
      vec3 irid = 0.5 + 0.5 * cos(vec3(0.0, 2.0, 4.0) + edgeDist * 4.5 + ndotv * 5.0);
      glassCol = mix(glassCol, irid * 0.38, edgeBand * 0.34);
    } else if (uTierStyle >= 2.5) {
      vec3 emeraldSheen = vec3(0.18, 0.72, 0.56);
      glassCol = mix(glassCol, emeraldSheen, edgeBand * (0.18 + fresnel * 0.40));
    } else if (uTierStyle >= 1.5) {
      glassCol = mix(glassCol, vec3(0.62, 0.52, 0.30), edgeBand * fresnel * 0.42);
    }

    vec3 accumCol = glassCol;
    float accumAlpha = acrylicMask * 0.25;

    // 2. Dynamic Solar Glare Bloom + Delicate Micro-Scratch Acrylic Solar Starburst
    //    Attenuated directly by cliff/arch/cloud solar occlusion (uDirectSun) so glare never shines through rock!
    float sunDot = max(0.0, dot(viewDir, sunDirN));
    float sunAtten = clamp(uDirectSun, 0.0, 1.0);
    float sunHalo = pow(sunDot, 14.0) * 0.16 * (0.22 + 0.78 * centerClear);
    float sunCore = pow(sunDot, 76.0) * 0.24 * (0.18 + 0.82 * centerClear);
    vec3 specHalfVec = normalize(V + sunDirN);
    float specSheen = pow(max(0.0, abs(dot(N, specHalfVec))), 44.0) * 0.18 * edgeBand;

    // Fine circular polishing micro-scratches catching grazing sunlight into a subtle aviation starburst
    float starBurst = 0.0;
    if (sunDot > 0.62 && sunAtten > 0.08) {
      vec3 sunOrtho = viewDir - sunDirN * sunDot;
      float sAng = atan(sunOrtho.y, sunOrtho.x);
      float sRad = length(sunOrtho);
      float rayField = pow(0.5 + 0.5 * sin(sAng * 14.0 + vnoise(vCanopyUv * 18.0) * 2.4), 6.0);
      float swirlScratches = smoothstep(0.68, 0.96, vnoise(vec2(sAng * 32.0, sRad * 48.0)));
      float ringScratch = smoothstep(0.76, 0.96, sin(sRad * 115.0 + vnoise(vCanopyUv * 24.0) * 3.5) * 0.5 + 0.5);
      starBurst = (rayField * 0.55 + swirlScratches * ringScratch * 0.85)
        * smoothstep(0.62, 0.985, sunDot) * smoothstep(0.02, 0.26, sRad) * 0.22;
    }
    float solarGlare = (sunHalo + sunCore + specSheen + starBurst) * sunAtten;
    if (solarGlare > 0.002) {
      blendOver(accumCol, accumAlpha, uSunColor * 0.72, solarGlare * 0.34);
    }

    // 3. Optical Acrylic Micro-Beads & Slipstream-Aligned Hair-Fine Rain / Mist / Ocean Sea-Spray Trails
    float wetness = clamp(max(uRain, max(uMist * 0.92, uSeaSpray * 1.15)), 0.0, 1.0);
    if (wetness > 0.015) {
      vec2 stag = vec2(clamp(uBeta * 0.52, -0.28, 0.28), clamp(-uAlpha * 0.48 - 0.04, -0.32, 0.24));
      vec2 flowPlane = vec2(vLocalPos.x / 0.78, (vLocalPos.y - 0.02) / 0.62) - stag;
      float rad = length(flowPlane);
      float ang = atan(flowPlane.y, flowPlane.x);

      float shear = smoothstep(32.0, 125.0, uAirspeed);
      float speedNorm = clamp(uAirspeed / 78.0, 0.28, 2.5);

      // Subtle crystal micro-beads (aspect-true & 60%+ finer than R6)
      float slowWeight = max(0.36, 1.0 - shear * 0.58) * wetness;
      vec4 b1 = rainBeadLens(vCanopyUv, 14.0, 0.22, clamp(0.18 + wetness * 0.52, 0.0, 0.70), 1.3);
      vec4 b2 = rainBeadLens(vCanopyUv, 26.0, 0.14, clamp(0.16 + (uMist + uSeaSpray * 1.15 + uRain * 0.55) * 0.58, 0.0, 0.76), 5.9);

      // Smooth slipstream-aligned hair-fine aerodynamic micro-streaks (ZERO spiral spiderwebs!)
      float fastWeight = (0.28 + shear * 0.72) * wetness;
      float radialFade = smoothstep(0.14, 0.40, rad);
      vec4 s1 = airflowRivuletLayer(ang, rad, 42.0, 5.2, 1.65 * speedNorm, clamp(0.16 + wetness * 0.56, 0.0, 0.72), 2.7);
      vec4 s2 = airflowRivuletLayer(ang, rad, 72.0, 8.4, 2.35 * speedNorm, clamp(0.14 + max(uMist, uSeaSpray * 1.15) * 0.62 + uRain * 0.36, 0.0, 0.76), 9.4);

      // Keep the pilot's primary center sightline optically crisp & clear; build water trails outward
      float reticleKeep = 0.14 + 0.86 * centerClear;
      float lensBody = clamp((b1.x * 0.75 + b2.x * 0.55) * slowWeight + (s1.x * 0.72 + s2.x * 0.54) * fastWeight * radialFade, 0.0, 1.0) * reticleKeep;
      float darkMeniscus = clamp((b1.y * 0.95 + b2.y * 0.78) * slowWeight + (s1.y * 0.92 + s2.y * 0.74) * fastWeight * radialFade, 0.0, 1.0) * reticleKeep;
      float brightCaustic = clamp((b1.z * 0.92 + b2.z * 0.75) * slowWeight + (s1.z * 0.90 + s2.z * 0.72) * fastWeight * radialFade, 0.0, 1.0) * reticleKeep;
      float pinGlint = clamp((b1.w * 1.05 + b2.w * 0.82) * slowWeight + (s1.w * 0.98 + s2.w * 0.78) * fastWeight * radialFade, 0.0, 1.0) * reticleKeep;

      // Fine sparkling ocean sea-spray micro-beads along lower/outer canopy cheeks when skimming < 42m AGL
      float sprayRim = (1.0 - smoothstep(-0.14, 0.48, vLocalPos.y)) * (0.36 + 0.64 * edgeBand) * uSeaSpray;
      float sprayBead = smoothstep(0.72, 0.92, vnoise(flowPlane * 54.0 - vec2(0.0, uTime * 3.4))) * sprayRim;

      // Subtle optical acrylic liquid refraction: strictly <= 0.34 total alpha (ZERO opaque white lines or stamped commas!)
      float meniscusW = clamp(darkMeniscus * 0.22 + lensBody * 0.025 + sprayBead * 0.14, 0.0, 0.22);
      float specularW = clamp(brightCaustic * 0.20 + pinGlint * 0.28 + sprayBead * 0.18, 0.0, 0.30);

      vec3 meniscusDarkCol = mix(vec3(0.025, 0.055, 0.095), uSkyBounce * 0.24, 0.38);
      vec3 causticCol = mix(uSkyBounce * 0.82 + vec3(0.14, 0.18, 0.22), uSunColor * 0.92, 0.52 + sunDot * 0.36);
      vec3 glintCol = mix(causticCol, vec3(0.84, 0.90, 0.96), clamp(pinGlint * 0.72, 0.0, 0.72));

      float liquidAlpha = clamp(meniscusW + specularW * (1.0 - meniscusW * 0.5), 0.0, 0.34);
      if (liquidAlpha > 0.002) {
        float specRatio = specularW / max(meniscusW + specularW, 0.0005);
        vec3 liquidCol = mix(meniscusDarkCol, glintCol, specRatio);
        blendOver(accumCol, accumAlpha, liquidCol, liquidAlpha);
      }
    }

    // 4. Polar Rime-Frost Crystal Edge Creep strictly confined to outer canopy perimeter & corners
    //    Driven by both canopy frost (uFrost) and sub-zero wing/airframe icing (uIcing)
    float frostTotal = clamp(max(uFrost, uIcing * 0.96), 0.0, 1.0);
    if (frostTotal > 0.03) {
      float fNoise = fbm3(vCanopyUv * 15.0 + vec2(3.1, 1.7));
      float fFine = vnoise(vCanopyUv * 72.0);
      // Ridged dendritic ice-crystal needle filaments crawling inward from gasket frame
      float dendriteA = 1.0 - abs(vnoise(vCanopyUv * vec2(44.0, 22.0) + fNoise * 1.4) * 2.0 - 1.0);
      float dendriteB = 1.0 - abs(vnoise(vCanopyUv * vec2(26.0, 52.0) - fNoise * 1.1) * 2.0 - 1.0);
      float crystals = pow(clamp(max(dendriteA, dendriteB), 0.0, 1.0), 3.0);

      float gasketProx = max(
        smoothstep(0.32, 0.50, abs(vCanopyUv.x - 0.5)),
        max(smoothstep(0.76, 0.98, vCanopyUv.y), 1.0 - smoothstep(0.02, 0.24, vCanopyUv.y))
      );
      float cornerBias = edgeDist + abs(vLocalPos.x) * 0.24 + max(0.0, vLocalPos.y - 0.16) * 0.22 + gasketProx * 0.28;
      float frostReach = 1.14 - frostTotal * 0.52;
      float frostMask = smoothstep(frostReach, frostReach + 0.24, cornerBias + fNoise * 0.30 + crystals * 0.18)
        * smoothstep(0.46, 0.88, edgeDist)
        * (0.16 + 0.84 * centerClear);
      float crystalSparkle = smoothstep(0.66, 0.96, fFine * 0.55 + crystals * 0.45) * frostMask * (0.38 + 0.62 * sunDot);
      float iceRidgeEdge = smoothstep(0.35, 0.82, crystals) * smoothstep(frostReach - 0.04, frostReach + 0.14, cornerBias + fNoise * 0.28)
        * smoothstep(0.46, 0.86, edgeDist) * frostTotal;

      vec3 frostCol = mix(vec3(0.40, 0.62, 0.76), vec3(0.70, 0.80, 0.88), fNoise * 0.54 + crystals * 0.32 + crystalSparkle * 0.5)
        + uSunColor * crystalSparkle * 0.14;
      float frostAlpha = clamp(frostMask * 0.42 + iceRidgeEdge * 0.14, 0.0, 0.48);
      blendOver(accumCol, accumAlpha, frostCol, frostAlpha);
    }

    // 5. Fine Desert Airborne Sand/Dust Micro-Streaks grazing the outer curved acrylic perimeter
    if (uDust > 0.04) {
      vec2 stag = vec2(clamp(uBeta * 0.45, -0.28, 0.28), clamp(-uAlpha * 0.42 - 0.04, -0.30, 0.24));
      vec2 flowPlane = vec2(vLocalPos.x / 0.78, (vLocalPos.y - 0.02) / 0.62) - stag;
      float rad = length(flowPlane);
      float dustAng = atan(flowPlane.y, flowPlane.x) / 6.2831853 + 0.5;
      float dustSpeed = 2.4 + clamp(uAirspeed / 60.0, 0.4, 2.6);

      float gritNoise = vnoise(vec2(dustAng * 160.0, rad * 18.0 - uTime * dustSpeed));
      float gritFine = vnoise(vec2(dustAng * 320.0 + 4.2, rad * 34.0 - uTime * dustSpeed * 1.4));
      float gritMask = smoothstep(0.64, 0.94, gritNoise * 0.62 + gritFine * 0.38)
        * smoothstep(0.46, 0.94, edgeDist) * uDust;
      float dustFilm = smoothstep(0.62, 1.10, edgeDist) * uDust * 0.16;

      vec3 dustCol = vec3(0.58, 0.44, 0.26) * (0.76 + 0.30 * sunDot);
      blendOver(accumCol, accumAlpha, dustCol, gritMask * 0.20 + dustFilm * 0.24);
    }

    // 6. Volumetric Cloud-Immersion Mist Wash when punching through cumulus clouds
    if (uInCloud > 0.04) {
      float cloudWisp = fbm3(vCanopyUv * 5.2 + vec2(uTime * 0.14, -uTime * 0.09));
      float cloudMask = uInCloud * (0.28 + 0.72 * edgeBand) * (0.72 + 0.28 * cloudWisp);
      vec3 cloudCol = mix(vec3(0.46, 0.53, 0.60), uSunColor * 0.58, 0.24 + sunDot * 0.20);
      blendOver(accumCol, accumAlpha, cloudCol, cloudMask * 0.34);
    }

    // 6B. Consolidated Fresnel-Weighted Inner-Canopy Instrument Reflection (subtle CRT cyan & CWP amber
    //     ghost on lower-forward curved acrylic dome, naturally brightening in cliff shadows & Alpenglow!)
    //     All smoothstep calls use strictly ascending (edge0 < edge1) per GLSL ES specification.
    float shadeContrast = 0.22 + 0.78 * (1.0 - clamp(uDirectSun, 0.0, 1.0));
    float lowerArc = smoothstep(-0.10, 0.06, vLocalPos.y) * (1.0 - smoothstep(0.16, 0.40, vLocalPos.y));
    float absX = abs(vLocalPos.x);
    float fwdDepth = 1.0 - smoothstep(-0.68, -0.22, vLocalPos.z);
    float sideDepth = 1.0 - smoothstep(-0.60, -0.25, vLocalPos.z);
    float fwdCenter = (1.0 - smoothstep(0.08, 0.48, absX)) * fwdDepth;
    float sidePods = smoothstep(0.14, 0.32, absX) * (1.0 - smoothstep(0.36, 0.56, absX)) * sideDepth;
    float angleGain = (0.24 + fresnel * 0.76) * (1.0 - sunDot * 0.35 * sunAtten);
    float crtScanBar = 0.78 + 0.22 * sin(vLocalPos.y * 140.0 + uTime * 2.5);
    float crtGlowRefl = lowerArc * fwdCenter * shadeContrast * angleGain;
    float cwpGlowRefl = lowerArc * sidePods * shadeContrast * angleGain;
    float reflTotal = (crtGlowRefl * 0.11 + cwpGlowRefl * 0.068) * (1.0 - uInCloud * 0.55);
    if (reflTotal > 0.003) {
      float sideMix = clamp(cwpGlowRefl / max(0.001, crtGlowRefl + cwpGlowRefl), 0.0, 1.0);
      vec3 dashReflCol = mix(vec3(0.08, 0.84, 0.94) * crtScanBar, vec3(0.96, 0.74, 0.30), sideMix);
      blendOver(accumCol, accumAlpha, dashReflCol, clamp(reflTotal, 0.0, 0.13));
    }

    // 6C. Sahara-Prime +42°C Convective Heat-Haze Shimmer (crisscrossing upward-rising buoyancy ripples)
    if (uHeatShimmer > 0.04) {
      float horizBand = smoothstep(0.04, 0.18, vCanopyUv.y) * (1.0 - smoothstep(0.24, 0.48, vCanopyUv.y));
      float waveA = sin(vCanopyUv.x * 58.0 + vCanopyUv.y * 42.0 - uTime * 9.5);
      float waveB = sin(-vCanopyUv.x * 92.0 + vCanopyUv.y * 64.0 - uTime * 13.2);
      float shimmer = (0.5 + 0.5 * (waveA * 0.58 + waveB * 0.42)) * horizBand * uHeatShimmer;
      vec3 mirageCol = mix(uSunColor * 0.86, vec3(0.95, 0.82, 0.62), 0.5);
      blendOver(accumCol, accumAlpha, mirageCol, shimmer * 0.068);
    }

    // 6D. Incandescent Crimson-Amber Re-Entry Plasma Edge Bloom crawling around curved canopy perimeter
    if (uReentryHeat > 0.02) {
      float bowBias = 1.0 - smoothstep(-0.10, 0.44, vLocalPos.y);
      float gasketCrawl = max(
        smoothstep(0.30, 0.495, abs(vCanopyUv.x - 0.5)),
        max(smoothstep(0.74, 0.985, vCanopyUv.y), 1.0 - smoothstep(0.02, 0.28, vCanopyUv.y))
      );
      float pEdge = clamp(
        smoothstep(0.30, 0.96, edgeDist) * 0.78 + gasketCrawl * 0.55 + bowBias * 0.24 * smoothstep(0.28, 0.76, edgeDist),
        0.0,
        1.0
      ) * (0.14 + 0.86 * centerClear);

      float flowT = uTime * (4.8 + uReentryHeat * 5.2);
      float pFlicker = 0.72 + 0.28 * sin(uTime * 19.0 + vCanopyUv.x * 28.0 - vCanopyUv.y * 16.0);
      float pTongue = fbm3(vec2(vCanopyUv.x * 11.0, vCanopyUv.y * 5.5 - flowT * 0.55));
      float pStreak = smoothstep(0.32, 0.90, vnoise(vec2(vCanopyUv.x * 30.0 + pTongue * 1.4, vCanopyUv.y * 9.0 - flowT)));
      float outerHalo = clamp(pEdge * (0.52 + 0.48 * pTongue) * uReentryHeat, 0.0, 1.0);
      float hotFilaments = clamp(pEdge * pStreak * smoothstep(0.22, 0.92, uReentryHeat + gasketCrawl * 0.28), 0.0, 1.0);

      vec3 crimsonPlasma = vec3(0.92, 0.16, 0.08);
      vec3 amberCore = mix(vec3(1.0, 0.48, 0.10), vec3(1.0, 0.80, 0.40), clamp(uReentryHeat * 0.75 + pStreak * 0.35, 0.0, 1.0));
      vec3 plasmaCol = mix(crimsonPlasma, amberCore, clamp(hotFilaments * 0.82 + pFlicker * 0.18, 0.0, 1.0));
      float pAlpha = clamp((outerHalo * 0.26 + hotFilaments * 0.24) * (0.78 + 0.22 * pFlicker), 0.0, 0.46);
      if (pAlpha > 0.003) {
        blendOver(accumCol, accumAlpha, plasmaCol, pAlpha);
      }
    }

    // 6E. Mach-Compression Refractive Glass Shimmer (subtle edge pressure ripples rising past M 0.55)
    float machOnset = smoothstep(0.55, 1.15, uMachNumber);
    if (machOnset > 0.015) {
      vec2 stagM = vec2(clamp(uBeta * 0.38, -0.22, 0.22), clamp(-uAlpha * 0.34, -0.22, 0.22));
      vec2 mPlane = vec2(vLocalPos.x / 0.78, (vLocalPos.y - 0.02) / 0.62) - stagM;
      float mRad = length(mPlane);
      float mWarp = vnoise(vCanopyUv * vec2(18.0, 12.0) - vec2(0.0, uTime * 7.5)) * 0.45;
      float wave1 = sin((mRad * 34.0 - uTime * (12.0 + uMachNumber * 6.5)) + mWarp * 6.0);
      float wave2 = sin((mRad * 58.0 - uTime * (18.0 + uMachNumber * 8.0)) - mWarp * 4.5);
      float rippleBand = (0.5 + 0.5 * (wave1 * 0.62 + wave2 * 0.38));
      float rippleMask = smoothstep(0.42, 0.96, edgeDist) * (0.14 + 0.86 * centerClear) * machOnset;
      vec3 machTint = mix(vec3(0.58, 0.86, 0.96), vec3(0.92, 0.84, 0.68), smoothstep(0.88, 1.35, uMachNumber) * 0.45);
      float machAlpha = clamp(rippleMask * smoothstep(0.48, 0.98, rippleBand) * 0.13 + rippleMask * 0.04, 0.0, 0.15);
      if (machAlpha > 0.002) {
        blendOver(accumCol, accumAlpha, machTint, machAlpha);
      }
    }

    // 7. Dark Vulcanized Rubber Canopy Perimeter Seal Vignette (seats glass naturally into bow & A-pillars)
    float uvEdgeX = smoothstep(0.43, 0.50, abs(vCanopyUv.x - 0.5));
    float uvEdgeTop = smoothstep(0.84, 0.99, vCanopyUv.y);
    float uvEdgeBot = (1.0 - smoothstep(0.01, 0.14, vCanopyUv.y));
    float gasketVignette = clamp(max(uvEdgeX, max(uvEdgeTop, uvEdgeBot * 0.72)) * 0.85 + smoothstep(0.96, 1.22, edgeDist) * 0.35, 0.0, 0.68);
    if (gasketVignette > 0.01) {
      blendOver(accumCol, accumAlpha, vec3(0.03, 0.035, 0.045), gasketVignette * 0.65);
    }

    // Apply clean lower glare-shield fade & strict <0.92 daylight bloom ceiling (crisp pinpoint glints without bloom blowout!)
    float finalAlpha = clamp(accumAlpha * lowerCut, 0.0, 0.86);
    if (finalAlpha < 0.003) discard;

    vec3 finalRgb = clamp(accumCol, 0.0, 0.91);
    gl_FragColor = vec4(finalRgb, finalAlpha);
  }
`;

/**
 * Builds a custom sculpted curved ellipsoidal canopy dome wrapping upper, left, and right peripherals
 * outside the cockpit instruments (forward nose z ~ -0.87, clear of CRT at -0.68 and struts at +/-0.59).
 */
function buildCurvedCanopyGeometry(tier: CraftTierId): THREE.BufferGeometry {
  let rx: number;
  let ry: number;
  let rz: number;
  switch (tier) {
    case 'sol_drifter':
      rx = 0.78;
      ry = 0.63;
      rz = 0.85;
      break;
    case 'velvet_saucer':
      rx = 0.81;
      ry = 0.61;
      rz = 0.85;
      break;
    case 'stardust':
      rx = 0.78;
      ry = 0.63;
      rz = 0.88;
      break;
    case 'chronos_dart':
      rx = 0.76;
      ry = 0.60;
      rz = 0.91;
      break;
    default:
      return assertNever(tier, 'CraftTierId');
  }
  const centerY = 0.02;
  const centerZ = -0.02;

  const segAz = 44;
  const segEl = 24;
  const azMin = (-112 * Math.PI) / 180;
  const azMax = (112 * Math.PI) / 180;
  const elMin = (-24 * Math.PI) / 180;
  const elMax = (78 * Math.PI) / 180;

  const vertCount = (segAz + 1) * (segEl + 1);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let vi = 0;
  let ui = 0;
  for (let iy = 0; iy <= segEl; iy++) {
    const v = iy / segEl;
    const el = elMin + v * (elMax - elMin);
    const cosEl = Math.cos(el);
    const sinEl = Math.sin(el);

    for (let ix = 0; ix <= segAz; ix++) {
      const u = ix / segAz;
      const az = azMin + u * (azMax - azMin);
      const sinAz = Math.sin(az);
      const cosAz = Math.cos(az);

      // Forward is -Z, right is +X, up is +Y
      const nx = sinAz * cosEl;
      const ny = sinEl;
      const nz = -cosAz * cosEl;

      positions[vi] = nx * rx;
      positions[vi + 1] = centerY + ny * ry;
      positions[vi + 2] = centerZ + nz * rz;

      // Inward-facing ellipsoid normal (pointing toward pilot inside canopy)
      const inx = -nx / rx;
      const iny = -ny / ry;
      const inz = -nz / rz;
      const invLen = 1 / Math.max(1e-5, Math.hypot(inx, iny, inz));
      normals[vi] = inx * invLen;
      normals[vi + 1] = iny * invLen;
      normals[vi + 2] = inz * invLen;

      uvs[ui] = u;
      uvs[ui + 1] = v;

      vi += 3;
      ui += 2;
    }
  }

  const indices: number[] = [];
  const stride = segAz + 1;
  for (let iy = 0; iy < segEl; iy++) {
    for (let ix = 0; ix < segAz; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // Winding facing inward toward the pilot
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
 * Creates the 3D curved acrylic canopy dome mesh with live aerodynamic weather shader.
 * Zero per-frame heap allocations inside update().
 */
export function createCanopyGlass(tier: CraftTierId): CanopyGlassSystem {
  const spec = CRAFT_SPECS[tier];
  const tierStyle = spec.canopyTierStyle;
  const internalTint = new THREE.Color(spec.canopyTintHex);

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uAirspeed: { value: 65 },
    uAlpha: { value: 0 },
    uBeta: { value: 0 },
    uRain: { value: 0 },
    uMist: { value: 0 },
    uSeaSpray: { value: 0 },
    uFrost: { value: 0 },
    uDust: { value: 0 },
    uInCloud: { value: 0 },
    uDirectSun: { value: 1 },
    uHeatShimmer: { value: 0 },
    uReentryHeat: { value: 0 },
    uMachNumber: { value: 0.2 },
    uIcing: { value: 0 },
    uTierStyle: { value: tierStyle },
    uSunDirLocal: { value: new THREE.Vector3(-0.4, 0.6, -0.7).normalize() },
    uSunColor: { value: new THREE.Color(0xfff4dc) },
    uSkyBounce: { value: new THREE.Color(0xb8d7f0) },
    uInternalTint: { value: internalTint },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: CANOPY_VERT,
    fragmentShader: CANOPY_FRAG,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const geo = buildCurvedCanopyGeometry(tier);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 4;
  mesh.frustumCulled = false;

  // Smoothly damped weather channels so rain, mist, frost & dust accumulate/clear organically
  let rainSmooth = 0;
  let mistSmooth = 0;
  let spraySmooth = 0;
  let frostSmooth = 0;
  let dustSmooth = 0;
  let cloudSmooth = 0;
  let directSunSmooth = 1;
  let heatShimmerSmooth = 0;
  let reentryHeatSmooth = 0;
  let machSmooth = 0.2;
  let icingSmooth = 0;

  let cachedClimateId: string | null = null;
  let cachedPreset: ClimateConfig = getClimatePreset('alpine_mountains');
  const targetSunColor = new THREE.Color(0xfff4dc);
  const targetSkyColor = new THREE.Color(0xb8d7f0);
  const sunLocalVec = uniforms.uSunDirLocal.value as THREE.Vector3;
  const sunColorUniform = uniforms.uSunColor.value as THREE.Color;
  const skyColorUniform = uniforms.uSkyBounce.value as THREE.Color;

  return {
    mesh,
    update(
      craft: AircraftState,
      signals: SimSignals,
      dt: number,
      climate?: ClimateConfig,
      moistureBurst = 0
    ) {
      const safeDt = clamp(dt, 0.001, 0.05);

      // Resolve active climate preset (zero-alloc cache when climateId hasn't changed)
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
        frostSmooth = 0;
        icingSmooth = 0;
        rainSmooth = 0;
        dustSmooth = 0;
        mistSmooth = 0;
        spraySmooth = 0;
        heatShimmerSmooth = 0;
      }

      // Smoothly damp environmental channels
      const airspeed = clamp(craft.aero.airspeed ?? signals.playerAirspeed ?? 65, 0, 260);
      const safeMoistureBurst = Number.isFinite(moistureBurst) ? clamp(moistureBurst, 0, 1) : 0;
      const rainRaw = clamp(
        Math.max(signals.rainOnGlass ?? craft.aero.rainOnGlass ?? 0, safeMoistureBurst * 0.72),
        0,
        1
      );
      const mistRaw = clamp(
        Math.max(signals.mistOnGlass ?? craft.aero.mistOnGlass ?? 0, safeMoistureBurst),
        0,
        1
      );
      const sprayRaw = clamp(signals.seaSprayOnGlass ?? craft.aero.seaSprayOnGlass ?? 0, 0, 1);
      const frostRaw = clamp(signals.frostOnGlass ?? craft.aero.frostOnGlass ?? 0, 0, 1);
      const dustRaw = clamp(signals.dustOnGlass ?? craft.aero.dustOnGlass ?? 0, 0, 1);
      const cloudRaw = clamp(signals.inCloudFactor ?? craft.aero.inCloudFactor ?? 0, 0, 1);
      const sunRaw = clamp(craft.aero.directSunlight ?? 1 - cloudRaw * 0.7, 0, 1);
      const shimmerRaw = clamp(craft.aero.heatShimmer ?? 0, 0, 1);
      const reentryRaw = clamp(craft.aero.reentryHeatFactor ?? craft.flight?.reentryHeat ?? 0, 0, 1);
      const machRaw = clamp(
        craft.aero.machNumber ?? airspeed / Math.max(240, craft.aero.speedOfSound ?? 340.3),
        0,
        3.5
      );
      const tempC = craft.aero.tempC ?? signals.tempC ?? 10;
      const humidity = clamp(craft.aero.humidity ?? signals.humidity ?? 0, 0, 1);
      const coldCreep =
        tempC < -1 && humidity > 0.3
          ? clamp((-1 - tempC) / 28, 0, 0.72) * clamp((humidity - 0.3) / 0.5, 0, 1)
          : 0;
      const icingRaw = clamp(
        Math.max(signals.icingFactor ?? craft.aero.icingFactor ?? 0, coldCreep),
        0,
        1
      );

      const fastRate = 1 - Math.exp(-safeDt * 4.5);
      const frostRate = 1 - Math.exp(-safeDt * 1.4); // Frost creeps/melts realistically slower!

      rainSmooth += (rainRaw - rainSmooth) * fastRate;
      mistSmooth += (mistRaw - mistSmooth) * fastRate;
      spraySmooth += (sprayRaw - spraySmooth) * (1 - Math.exp(-safeDt * 6.0));
      frostSmooth += (frostRaw - frostSmooth) * frostRate;
      dustSmooth += (dustRaw - dustSmooth) * fastRate;
      cloudSmooth += (cloudRaw - cloudSmooth) * (1 - Math.exp(-safeDt * 5.0));
      directSunSmooth += (sunRaw - directSunSmooth) * (1 - Math.exp(-safeDt * 9.0));
      heatShimmerSmooth += (shimmerRaw - heatShimmerSmooth) * fastRate;
      reentryHeatSmooth += (reentryRaw - reentryHeatSmooth) * (1 - Math.exp(-safeDt * 6.5));
      machSmooth += (machRaw - machSmooth) * (1 - Math.exp(-safeDt * 7.5));
      icingSmooth += (icingRaw - icingSmooth) * frostRate;

      uniforms.uTime.value = signals.simTime;
      uniforms.uAirspeed.value = airspeed;
      uniforms.uAlpha.value = clamp(craft.aero.alpha ?? signals.playerAlpha ?? 0, -0.6, 0.6);
      uniforms.uBeta.value = clamp(craft.aero.beta ?? signals.playerBeta ?? 0, -0.6, 0.6);
      uniforms.uRain.value = rainSmooth;
      uniforms.uMist.value = mistSmooth;
      uniforms.uSeaSpray.value = spraySmooth;
      uniforms.uFrost.value = frostSmooth;
      uniforms.uDust.value = dustSmooth;
      uniforms.uInCloud.value = cloudSmooth;
      uniforms.uDirectSun.value = directSunSmooth;
      uniforms.uHeatShimmer.value = heatShimmerSmooth;
      uniforms.uReentryHeat.value = reentryHeatSmooth;
      uniforms.uMachNumber.value = machSmooth;
      uniforms.uIcing.value = icingSmooth;

      // Rotate world sunDir into craft body-local frame via inline conjugate quaternion (zero alloc!)
      const sx = cachedPreset.sunDir.x;
      const sy = cachedPreset.sunDir.y;
      const sz = cachedPreset.sunDir.z;
      const qx = -craft.quat.x;
      const qy = -craft.quat.y;
      const qz = -craft.quat.z;
      const qw = craft.quat.w;
      const tx = 2 * (qy * sz - qz * sy);
      const ty = 2 * (qz * sx - qx * sz);
      const tz = 2 * (qx * sy - qy * sx);
      const lx = sx + qw * tx + (qy * tz - qz * ty);
      const ly = sy + qw * ty + (qz * tx - qx * tz);
      const lz = sz + qw * tz + (qx * ty - qy * tx);
      sunLocalVec.set(lx, ly, lz).normalize();

      // Smoothly update solar & sky bounce tints for the active climate
      targetSunColor.set(cachedPreset.sunColorHex);
      targetSkyColor.set(cachedPreset.skyHorizonHex);
      const colBlend = 1 - Math.exp(-safeDt * 3.0);
      sunColorUniform.lerp(targetSunColor, colBlend);
      skyColorUniform.lerp(targetSkyColor, colBlend);
    },
  };
}
