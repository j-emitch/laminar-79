/**
 * Physical Subsurface Scattering (SSS) & Grazing Fresnel Rim GLSL chunks
 * (@nabushhh Pillars 6 & 9).
 *
 * Self-contained pure functions compatible with both GLSL ES 1.00 and
 * GLSL ES 3.00 (WebGL2) as well as Three.js `onBeforeCompile` patches on
 * `MeshStandardMaterial` / `MeshPhysicalMaterial`.
 *
 * Design guarantees:
 * - Zero declared uniforms (all inputs passed explicitly -> zero dead uniforms).
 * - Zero GLSL ES reserved words (`active`, `input`, `output`, `filter`,
 *   `sample`, `half`, `fixed`).
 * - Zero inverted `smoothstep(a, b, x)` bounds (every literal pair satisfies `a < b`).
 * - Safe `pow` and `normalize` guards against NaN / driver undefined behavior.
 *
 * Vector space convention (shared across every function):
 * - `N`: unit surface normal pointing outward (world or view space, matching `V`/`L`).
 * - `V`: unit surface-to-camera vector (`normalize(cameraPosition - worldPos)`).
 *        Note: `environmentBuilders.ts` / `scenicLandmarks.ts` define
 *        `viewDir = normalize(worldPos - cameraPosition)`, so `V = -viewDir`
 *        and `dot(V, -L) == dot(viewDir, uSunDir)`.
 * - `L`: unit surface-to-light vector (`normalize(uSunDir)`).
 */

export const SSS_FUNCTION_SIGNATURES = {
  sssSafePow: 'float sssSafePow(float base, float exponent)',
  evalSssWrapDiffuse: 'float evalSssWrapDiffuse(vec3 N, vec3 L, float wrapAmount)',
  evalSssForwardScatter:
    'float evalSssForwardScatter(vec3 N, vec3 V, vec3 L, float distortion, float power)',
  evalSssBeerLambert: 'vec3 evalSssBeerLambert(vec3 sigma, float thickness)',
  evalSssSchlickFresnel: 'float evalSssSchlickFresnel(float ndotv, float f0, float power)',
  evalSssSchlickFresnelRough:
    'float evalSssSchlickFresnelRough(float ndotv, float f0, float roughness, float power)',
  evalGlacierIceSSS:
    'vec3 evalGlacierIceSSS(vec3 N, vec3 V, vec3 L, vec3 sunColor, float thickness, float creviceMask, float sunVis, float auroraIntensity)',
  evalFoliageTranslucencySSS:
    'vec3 evalFoliageTranslucencySSS(vec3 N, vec3 V, vec3 L, vec3 albedo, vec3 sunColor, float thickness, float heightFrac, float branchAO, float sunVis)',
  evalWaveCrestBeerLambertSSS:
    'vec3 evalWaveCrestBeerLambertSSS(vec3 N, vec3 V, vec3 L, vec3 sunColor, vec3 shallowTint, float depth, float crestHeight, float sunVis)',
  evalMagmaCrustGlowSSS:
    'vec3 evalMagmaCrustGlowSSS(vec3 N, vec3 V, float crustThickness, float crackMask, float pulse, float emberIntensity)',
  evalSuitVisorFresnelRim:
    'vec3 evalSuitVisorFresnelRim(vec3 N, vec3 V, vec3 L, vec3 skyRimColor, vec3 accentColor, float roughness, float iridescence, float metalness)',
} as const;

export const SUBSURFACE_SCATTER_GLSL = /* glsl */ `
// ── Pillars 6 & 9: Physical Subsurface Scattering & Grazing Fresnel Rim ──

float sssSafePow(float base, float exponent) {
  float b = max(base, 0.0);
  float e = max(exponent, 0.0);
  return b > 1e-5 ? pow(max(b, 1e-5), e) : 0.0;
}

// Energy-conserving wrap-diffuse (Valve / Green normalization).
// At wrapAmount = 0.0 this matches Lambertian max(dot(N, L), 0.0).
float evalSssWrapDiffuse(vec3 N, vec3 L, float wrapAmount) {
  float w = clamp(wrapAmount, 0.0, 1.0);
  float denom = (1.0 + w) * (1.0 + w);
  return max((dot(N, L) + w) / denom, 0.0);
}

// Fast analytical backlit forward-scatter lobe (Barre-Brisebois approximation).
// V points from surface to camera (-viewDir); L points from surface to light.
float evalSssForwardScatter(vec3 N, vec3 V, vec3 L, float distortion, float power) {
  vec3 rawDir = L + N * distortion;
  float dirLen = length(rawDir);
  vec3 transDir = dirLen > 1e-4 ? rawDir / dirLen : L;
  float vDot = clamp(dot(V, -transDir), 0.0, 1.0);
  return sssSafePow(vDot, max(power, 0.25));
}

// Spectral Beer-Lambert optical transmittance exp(-sigma * thickness).
vec3 evalSssBeerLambert(vec3 sigma, float thickness) {
  return exp(-max(sigma, vec3(0.0)) * max(thickness, 0.0));
}

// Standard Schlick Fresnel approximation.
float evalSssSchlickFresnel(float ndotv, float f0, float power) {
  float safeF0 = clamp(f0, 0.0, 1.0);
  float m = clamp(1.0 - clamp(ndotv, 0.0, 1.0), 0.0, 1.0);
  return clamp(safeF0 + (1.0 - safeF0) * sssSafePow(m, max(power, 1.0)), 0.0, 1.0);
}

// Roughness-attenuated Schlick Fresnel preventing matte dielectric silhouettes from over-glowing.
float evalSssSchlickFresnelRough(float ndotv, float f0, float roughness, float power) {
  float safeF0 = clamp(f0, 0.0, 1.0);
  float maxF = max(1.0 - clamp(roughness, 0.0, 1.0), safeF0);
  float m = clamp(1.0 - clamp(ndotv, 0.0, 1.0), 0.0, 1.0);
  return clamp(safeF0 + (maxF - safeF0) * sssSafePow(m, max(power, 1.0)), 0.0, 1.0);
}

// Borealis glacier ice & tabular iceberg turquoise forward scatter + grazing rim.
// thickness: optical depth proxy (0 = thin translucent ice ridge, 4+ = deep solid core).
// creviceMask: [0..1] fractured/crevice exposure mask boosting internal aquamarine glow.
// sunVis: [0..1] combined cloud * PCF sun visibility.
// auroraIntensity: [0..1+] polar aurora rim shimmer weight.
vec3 evalGlacierIceSSS(
  vec3 N,
  vec3 V,
  vec3 L,
  vec3 sunColor,
  float thickness,
  float creviceMask,
  float sunVis,
  float auroraIntensity
) {
  float safeVis = clamp(sunVis, 0.0, 1.0);
  float litGate = mix(0.30, 1.0, safeVis);
  float safeCrevice = clamp(creviceMask, 0.0, 1.0);
  // Pure glacial ice absorbs red strongly while transmitting cyan/blue wavelengths.
  vec3 iceTrans = evalSssBeerLambert(vec3(1.90, 0.34, 0.16), thickness);
  vec3 aquaScatter = mix(vec3(0.06, 0.56, 0.72), vec3(0.18, 0.92, 0.98), safeCrevice);
  vec3 scatterTint = mix(aquaScatter, aquaScatter * (0.45 + 0.85 * iceTrans), 0.75);
  float wrapTerm = evalSssWrapDiffuse(N, L, 0.42);
  float forwardTerm = evalSssForwardScatter(N, V, L, 0.35, 3.0);
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float iceFresnel = evalSssSchlickFresnel(ndotv, 0.018, 3.0);
  float rimDelta = max(iceFresnel - 0.018, 0.0);
  float thinGlow = mix(0.10, 1.0, clamp(iceTrans.g, 0.0, 1.0));
  vec3 sssCol = scatterTint * (forwardTerm * 0.62 * thinGlow + wrapTerm * 0.26 * (0.40 + 0.60 * safeCrevice)) * sunColor * litGate;
  vec3 rimCol = vec3(0.28, 0.92, 1.00) * rimDelta * (0.28 + 0.42 * litGate);
  vec3 auroraRim = vec3(0.14, 0.90, 0.68) * rimDelta * clamp(auroraIntensity, 0.0, 1.5) * 0.34;
  return sssCol + rimCol + auroraRim;
}

// Calypso sunlit foliage chlorophyll translucency (broadleaf crowns, palms, ferns).
// thickness: [0..3+] leaf-stack depth (0.2 = sunlit thin outer frond, 2+ = dense inner crown).
// heightFrac: [0..1] normalized crown elevation (vHFrac).
// branchAO: [0..1] interior twig/branch ambient occlusion preserving shadowed pockets.
vec3 evalFoliageTranslucencySSS(
  vec3 N,
  vec3 V,
  vec3 L,
  vec3 albedo,
  vec3 sunColor,
  float thickness,
  float heightFrac,
  float branchAO,
  float sunVis
) {
  float safeVis = clamp(sunVis, 0.0, 1.0);
  float crownMask = clamp(heightFrac, 0.0, 1.0) * clamp(branchAO, 0.0, 1.0);
  // Chlorophyll absorbs blue strongly and transmits green/yellow wavelengths.
  vec3 leafTrans = evalSssBeerLambert(vec3(0.85, 0.30, 1.75), thickness);
  vec3 chlorophyllTint = mix(albedo, vec3(0.52, 0.86, 0.16), 0.56);
  float wrapTerm = evalSssWrapDiffuse(N, L, 0.38);
  float forwardTerm = evalSssForwardScatter(N, V, L, 0.28, 3.0);
  float sunBounce = 0.22 * wrapTerm + 0.68 * forwardTerm;
  return chlorophyllTint * leafTrans * sunColor * (sunBounce * crownMask * safeVis);
}

// Pelagia Beer-Lambert sunlit ocean wave crests & shallow turquoise shoal scatter.
// Uses seawater RGB sigma (0.42, 0.14, 0.065) matching environmentBuilders.ts.
// shallowTint: caller's shoal/lagoon color (e.g. Bora-Bora turquoise or glacial shelf cyan).
// depth: vertical water depth in meters (>= 0).
// crestHeight: wave crest elevation in meters above mean water level.
vec3 evalWaveCrestBeerLambertSSS(
  vec3 N,
  vec3 V,
  vec3 L,
  vec3 sunColor,
  vec3 shallowTint,
  float depth,
  float crestHeight,
  float sunVis
) {
  float safeVis = clamp(sunVis, 0.0, 1.0);
  float litGate = mix(0.28, 1.0, safeVis);
  vec3 waterSigma = vec3(0.42, 0.14, 0.065);
  float safeDepth = max(depth, 0.0);
  float safeCrest = max(crestHeight, 0.0);
  vec3 depthTrans = evalSssBeerLambert(waterSigma, safeDepth);
  float crestMask = smoothstep(0.12, 1.35, safeCrest);
  float crestChord = max(0.35, 2.4 - clamp(safeCrest, 0.0, 1.9));
  vec3 crestTrans = evalSssBeerLambert(waterSigma, crestChord * 1.15);
  vec3 oceanSssTint = mix(vec3(0.04, 0.50, 0.58), shallowTint, clamp(depthTrans.g * 0.85, 0.0, 1.0));
  float forwardSharp = evalSssForwardScatter(N, V, L, 0.42, 3.0);
  float forwardBroad = evalSssForwardScatter(N, V, L, 0.62, 1.8);
  float energy = crestMask * (0.34 + 0.56 * forwardBroad) + forwardSharp * (0.20 + 0.55 * crestMask) + depthTrans.r * 0.24;
  return oceanSssTint * mix(vec3(0.35, 0.65, 0.78), crestTrans, 0.55) * sunColor * (energy * litGate);
}

// Vulcan magma subsurface crust glow (thin cooled basalt/obsidian over molten fissures).
// crustThickness: cooling crust thickness proxy (0 = exposed magma, 1.2+ = solid cold rock).
// crackMask: [0..1] open fissure mask exposing full blackbody molten radiance.
// pulse: convective thermal pulse factor (typically 0.70..1.30).
// emberIntensity: [0..2] global volcanic ember/glow gate (0 disables completely).
vec3 evalMagmaCrustGlowSSS(
  vec3 N,
  vec3 V,
  float crustThickness,
  float crackMask,
  float pulse,
  float emberIntensity
) {
  float safeEmber = clamp(emberIntensity, 0.0, 2.0);
  float safePulse = max(pulse, 0.0);
  float safeThick = max(crustThickness, 0.0);
  float safeCrack = clamp(crackMask, 0.0, 1.0);
  // Cooled basalt/obsidian transmits deep red farthest while extinguishing blue immediately.
  vec3 crustTrans = evalSssBeerLambert(vec3(1.15, 2.40, 4.80), safeThick);
  float subsurfaceBleed = 1.0 - smoothstep(0.12, 1.15, safeThick);
  float heat = clamp((safeCrack * 0.88 + subsurfaceBleed * 0.48) * safePulse, 0.0, 1.35);
  vec3 magmaCol = mix(vec3(0.42, 0.05, 0.01), vec3(1.08, 0.22, 0.02), smoothstep(0.08, 0.42, heat));
  magmaCol = mix(magmaCol, vec3(1.44, 0.62, 0.10), smoothstep(0.38, 0.78, heat));
  magmaCol = mix(magmaCol, vec3(1.78, 1.20, 0.38), smoothstep(0.76, 1.18, heat));
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float edgeBoost = 0.78 + 0.38 * evalSssSchlickFresnel(ndotv, 0.04, 3.2);
  vec3 thermalWeight = mix(crustTrans * 0.85, vec3(1.0), safeCrack);
  float mask = clamp(safeCrack + subsurfaceBleed * 0.52, 0.0, 1.0);
  return magmaCol * thermalWeight * (mask * edgeBoost * safeEmber);
}

// Pilot G-suit & polycarbonate iridescent helmet visor grazing Fresnel rim.
// Strictly evaluates to vec3(0.0) head-on (dot(N, V) = 1.0) to prevent center glare.
// roughness: PBR surface roughness [0..1] (suit ~0.48, visor ~0.42).
// iridescence: [0..1] thin-film interference tint blend (0 for fabric/armor, ~0.92 for visor).
// metalness: [0..1] conductor weight (suit ~0.56, visor ~0.70, leather ~0.14).
vec3 evalSuitVisorFresnelRim(
  vec3 N,
  vec3 V,
  vec3 L,
  vec3 skyRimColor,
  vec3 accentColor,
  float roughness,
  float iridescence,
  float metalness
) {
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float safeRough = clamp(roughness, 0.0, 1.0);
  float safeMetal = clamp(metalness, 0.0, 1.0);
  float f0 = mix(0.04, 0.58, safeMetal);
  float fresnelBroad = evalSssSchlickFresnelRough(ndotv, f0, safeRough, 3.0);
  float grazingDelta = max(fresnelBroad - f0, 0.0);
  float edgePower = mix(4.6, 3.0, safeRough);
  float tightRim = sssSafePow(1.0 - ndotv, edgePower) * (1.0 - safeRough * 0.55);
  float filmPhase = (1.0 - ndotv) * 4.4 + 0.65;
  vec3 iridTint = vec3(0.5) + vec3(0.5) * cos(vec3(0.0, 2.094, 4.188) + filmPhase * 2.1);
  vec3 baseTint = mix(skyRimColor, accentColor, 0.32 + 0.24 * safeMetal);
  vec3 rimTint = mix(baseTint, iridTint * (0.55 + 0.45 * skyRimColor), clamp(iridescence, 0.0, 1.0) * 0.68);
  float sunLift = 0.38 + 0.62 * evalSssWrapDiffuse(N, L, 0.55);
  float rimAmp = grazingDelta * (0.48 + 0.42 * safeMetal) + tightRim * (0.42 + 0.32 * safeMetal);
  return rimTint * (rimAmp * sunLift);
}
`;
