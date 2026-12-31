import type * as THREE from 'three';
import { CONTACT_AO_GLSL, type ContactAOUniforms } from '../ambientOcclusion';

export interface ParkourNearShadowUniforms {
  uNearSunShadowMap: { value: THREE.Texture };
  uNearSunShadowMatrix: { value: THREE.Matrix4 };
  uHasNearSunShadow: { value: number };
  uNearShadowRadius: { value: number };
  uNearShadowCenter: { value: THREE.Vector3 };
  uShadowTapCount: { value: number };
}

/**
 * Contact-AO (`uContactOccluders[4]`, `uContactFade[4]`) + optional ±18m near-sun CSM shadow
 * blend chunk matching `environmentBuilders.ts` uniform names (`zero` dead uniforms).
 */
export const PARKOUR_NEAR_SHADOW_AND_AO_PARS = /* glsl */ `
${CONTACT_AO_GLSL}
uniform sampler2D uNearSunShadowMap;
uniform mat4 uNearSunShadowMatrix;
uniform float uHasNearSunShadow;
uniform float uNearShadowRadius;
uniform vec3 uNearShadowCenter;
uniform float uShadowTapCount;

// Exact Three.js ShaderChunk.packing UnpackFactors4 byte order (MSB=R -> LSB=A),
// matching environmentBuilders.ts unpackShadowDepthRGBA.
const vec4 PK_SHADOW_UNPACK = vec4(
  255.0 / 256.0,
  255.0 / 65536.0,
  255.0 / 16777216.0,
  1.0 / 16777216.0
);

float pkEvalNearSunShadow(vec3 worldPos, vec3 worldNormal) {
  if (uHasNearSunShadow < 0.5) return 1.0;
  float rad = max(uNearShadowRadius, 4.0);
  float distXZ = length(worldPos.xz - uNearShadowCenter.xz);
  if (distXZ >= rad) return 1.0;

  // Recover normalized sun direction (+Z axis of the ortho shadow camera) from row 2 of uNearSunShadowMatrix.
  vec3 sunRaw = -vec3(uNearSunShadowMatrix[0].z, uNearSunShadowMatrix[1].z, uNearSunShadowMatrix[2].z);
  float sunLen = length(sunRaw);
  vec3 sunDir = sunLen > 1e-6 ? (sunRaw / sunLen) : vec3(0.0, 1.0, 0.0);

  vec3 wn = normalize(worldNormal + vec3(0.0, 1e-6, 0.0));
  float ndl = clamp(dot(wn, sunDir), 0.0, 1.0);
  float ndlFade = smoothstep(0.06, 0.24, ndl);
  if (ndlFade <= 0.001) return 1.0;

  float safeNdl = clamp(ndl, 0.06, 0.9995);
  float slopeTan = clamp(sqrt(max(0.0, 1.0 - safeNdl * safeNdl)) / safeNdl, 0.0, 5.0);

  float edgeFade = 1.0 - smoothstep(rad * 0.78, rad, distXZ);
  // A near texel spans 35 mm. Bias the filtered footprint into the light by
  // about one texel, so the contact edge meets the shoes on a level runway.
  vec3 offsetPos = worldPos + wn * (0.017 + 0.012 * min(slopeTan, 3.0)) + sunDir * 0.009;
  vec4 sc = uNearSunShadowMatrix * vec4(offsetPos, 1.0);
  vec3 proj = sc.xyz / max(sc.w, 0.0001);
  vec2 ndc = proj.xy * 2.0 - 1.0;
  float maxEdge = max(max(abs(ndc.x), abs(ndc.y)), abs(proj.z * 2.0 - 1.0));
  if (maxEdge >= 0.99) return 1.0;
  float boxFade = 1.0 - smoothstep(0.84, 0.99, maxEdge);

  float bias = 0.00010 + 0.00012 * slopeTan;
  float currentDepth = proj.z - bias;
  float spread = 1.45 / 1024.0;

  // Low-discrepancy interleaved gradient rotation removes fixed-tap checkerboard acne.
  float rotAng = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float tapF = clamp(floor(uShadowTapCount + 0.5), 1.0, 9.0);
  int tapCount = int(tapF);
  float litSum = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= tapCount) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5) / tapF);
    float theta = fi * 2.39996323 + rotAng;
    vec2 offset = vec2(cos(theta), sin(theta)) * (r * spread);
    float d = dot(texture2D(uNearSunShadowMap, proj.xy + offset), PK_SHADOW_UNPACK);
    litSum += step(currentDepth, d);
  }
  return mix(1.0, litSum / tapF, ndlFade * edgeFade * boxFade);
}
`;

export type SurfaceLighting = ContactAOUniforms & ParkourNearShadowUniforms;

/** Share the live footprint and near-sun state across parkour, docks and jumps.
 * Keep the caller's material patches, including their distinct program keys.
 * These meshes use Three's physical lighting model, which already supplies the
 * view-space position and normal for both plain and instanced surfaces. */
export function receiveSurfaceLighting(
  material: THREE.MeshStandardMaterial,
  lighting: SurfaceLighting | undefined,
): void {
  if (!lighting) return;
  const prepare = material.onBeforeCompile;
  const key = material.customProgramCacheKey() + '|surface-light-v1';
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader, renderer) => {
    prepare.call(material, shader, renderer);
    shader.uniforms.uContactOccluders = lighting.uContactOccluders;
    shader.uniforms.uContactFade = lighting.uContactFade;
    shader.uniforms.uBootAxis = lighting.uBootAxis;
    shader.uniforms.uNearSunShadowMap = lighting.uNearSunShadowMap;
    shader.uniforms.uNearSunShadowMatrix = lighting.uNearSunShadowMatrix;
    shader.uniforms.uHasNearSunShadow = lighting.uHasNearSunShadow;
    shader.uniforms.uNearShadowCenter = lighting.uNearShadowCenter;
    shader.uniforms.uNearShadowRadius = lighting.uNearShadowRadius;
    shader.uniforms.uShadowTapCount = lighting.uShadowTapCount;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARKOUR_NEAR_SHADOW_AND_AO_PARS}`)
      .replace('#include <aomap_fragment>', /* glsl */ `#include <aomap_fragment>
        vec3 surfacePoint = cameraPosition - vViewPosition * mat3(viewMatrix);
        vec3 surfaceFacing = inverseTransformDirection(nonPerturbedNormal, viewMatrix);
        float contact = aoEvalContactOccluders(surfacePoint, surfaceFacing);
        float localSun = pkEvalNearSunShadow(surfacePoint, surfaceFacing);
        reflectedLight.indirectDiffuse *= mix(0.26, 1.0, contact);
        reflectedLight.indirectSpecular *= mix(0.34, 1.0, contact);
        reflectedLight.directDiffuse *= mix(0.62, 1.0, contact) * mix(0.20, 1.0, localSun);
        reflectedLight.directSpecular *= mix(0.62, 1.0, contact) * localSun;
      `);
  };
}
