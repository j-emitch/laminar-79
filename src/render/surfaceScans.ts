/// <reference types="vite/client" />
import * as THREE from 'three';
import type { TerrainBiomeId } from '../sim/terrain';

// Repeat in metres, mean encoded diffuse, contrast, normal strength and
// mean encoded XY of the normal. A few scans are noticeably off centre,
// especially snow. Re-centre before shading to avoid tilting a whole slope.
const strata = {
  aurelia_mesa: ['rocky_terrain_02', 9.5, [0.313, 0.308, 0.108], 2.4, 1.40, 0.502, 0.496],
  saturnia_spires: ['coast_sand_rocks_02', 5.8, [0.294, 0.269, 0.176], 1.9, 1.04, 0.503, 0.503],
  orion_ridge: ['dark_rock_02', 2.5, [0.230, 0.203, 0.171], 2.6, 1.28, 0.495, 0.511],
  hyperion_trench: ['red_sand', 1.85, [0.503, 0.353, 0.272], 6.0, 0.95, 0.500, 0.501],
  calypso_canyon: ['forest_ground_04', 3.15, [0.417, 0.353, 0.265], 1.9, 1.14, 0.495, 0.500],
  obsidian_caldera: ['burned_ground_01', 1.7, [0.384, 0.336, 0.285], 1.2, 1.40, 0.480, 0.488],
  aurora_fjord: ['snow_02', 2.4, [0.649, 0.648, 0.656], 3.2, 0.76, 0.576, 0.578],
  orrery_lab: ['grass_ground', 2.5, [0.430, 0.379, 0.243], 2.7, 1.45, 0.500, 0.501],
  cliff: ['rock_face_03', 5.6, [0.514, 0.412, 0.316], 2.4, 1.15, 0.510, 0.499],
  deck: ['gravel_concrete_02', 2.1, [0.543, 0.481, 0.405], 1, 1, 0.501, 0.499],
} as const satisfies Record<TerrainBiomeId | 'cliff' | 'deck',
  readonly [string, number, readonly [number, number, number], number, number, number, number]>;

const urls = typeof document === 'undefined' ? {} :
  import.meta.glob<string>('./surfaces/*.webp', { eager: true, query: '?url', import: 'default' });

function createScan(kind: keyof typeof strata) {
  const [id, repeat, [r, g, b], contrast, strength, nx, ny] = strata[kind];
  const mean = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  let disposed = false;
  const settings = new THREE.Vector3(1 / repeat, mean, 0);
  const diffuse = { value: null as THREE.Texture | null };
  const normal = { value: null as THREE.Texture | null };
  function read(suffix: string, target: typeof diffuse) {
    const url = urls['./surfaces/' + id + suffix + '.webp'];
    if (!url) return;
    new THREE.TextureLoader().load(url, texture => {
      if (disposed) { texture.dispose(); return; }
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = 4;
      target.value = texture;
      if (normal.value && diffuse.value) settings.z = 1;
    });
  }
  read('', diffuse);
  read('.n', normal);
  return {
    diffuse, normal, params: { value: settings },
    balance: { value: new THREE.Vector3(r, g, b) },
    response: { value: new THREE.Vector4(contrast, strength, nx, ny) },
    dispose() {
      disposed = true;
      normal.value?.dispose();
      diffuse.value?.dispose();
      normal.value = diffuse.value = null;
      settings.z = 0;
    },
  };
}

// Terrain, landmarks and course pieces can be staged independently. Keep
// shared rock and snow maps alive until the last consumer lets go, including
// across an overlap between the outgoing and incoming worlds.
type SurfaceScan = ReturnType<typeof createScan>;
const shared = new Map<'cliff' | 'aurora_fjord', { maps: SurfaceScan; users: number }>();

export function loadScan(kind: keyof typeof strata): SurfaceScan {
  if (kind !== 'cliff' && kind !== 'aurora_fjord') return createScan(kind);
  const entry = shared.get(kind) ?? { maps: createScan(kind), users: 0 };
  shared.set(kind, entry);
  entry.users++;
  let released = false;
  return {
    ...entry.maps,
    dispose() {
      if (released) return;
      released = true;
      if (--entry.users !== 0) return;
      shared.delete(kind);
      entry.maps.dispose();
    },
  };
}

const SURFACE_LAYER_GLSL = /* glsl */ `
  // Preserve the palette of the host rock. Let the larger, oblique
  // footprint carry distant relief as individual grains recede.
  void surfaceLayer(sampler2D colors, sampler2D normals, vec3 params,
                    vec3 balance, vec4 response, vec2 plane, vec3 axisU,
                    vec3 axisV, float weight, float fineFraction, float highPass, vec2 weathering,
                    inout vec3 base, inout vec3 n, inout float rough) {
    vec2 uv = plane * params.x + weathering;
    vec2 broad = mat2(0.155, -0.117, 0.117, 0.155) * uv
      + mat2(0.64, 0.21, -0.30, 0.83) * weathering;
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec2 bx = dFdx(broad), by = dFdy(broad);
    float w = params.z * weight;
    if (w > 0.001) {
      vec3 ink = textureGrad(colors, broad, bx, by).rgb - balance;
      // The ash scan carries a strong low-frequency stain. Remove its
      // broad illumination using a 4–8 texel mip, keeping the cinder detail
      // and letting the volcanic flow define the larger colour changes.
      if (highPass > 0.001) {
        vec3 stain = textureLod(colors, broad, 7.55).rgb - balance;
        float fade = 1.0 - smoothstep(0.12, 0.42, max(length(bx), length(by)));
        ink = mix(ink, (ink - stain) * fade, highPass);
      }
      if (fineFraction > 0.001) {
        float foot = max(length(dx), length(dy));
        float grainWeight = fineFraction * (1.0 - smoothstep(0.12, 0.59, foot));
        // A grazing face can cover many grains even close to the camera.
        // Keep its broad colour and skip both unresolved texture samples.
        if (grainWeight > 0.0) {
          vec3 grain = textureGrad(colors, uv, dx, dy).rgb - balance;
          float grainMix = 0.77 - 0.49 * smoothstep(0.018, 0.16, foot);
          ink = mix(ink, grain, grainWeight * grainMix);
          vec2 slope = (textureGrad(normals, uv, dx, dy).rg - response.zw) * (2.0 * response.y);
          vec3 perturb = slope.x * axisU + slope.y * axisV;
          n = normalize(n + (perturb - n * dot(n, perturb)) * (w * grainWeight));
          rough += w * grainWeight * 0.13 * length(slope);
        }
      }
      float luma = dot(ink, vec3(0.2126, 0.7152, 0.0722));
      float relief = clamp(luma * response.x / params.y, -0.78, 1.12);
      base *= mix(vec3(1.0), clamp(vec3(1.0 + relief) + (ink - luma) * 2.1, 0.19, 2.2), w);
      rough = clamp(rough - w * relief * 0.14, 0.05, 0.98);
    }
  }
`;

export const SCAN_GLSL = /* glsl */ `
  uniform sampler2D uSoilColor, uSoilNormal, uStoneColor, uStoneNormal;
  uniform vec3 uSoilParams, uStoneParams;
  uniform vec3 uSoilBalance, uStoneBalance;
  uniform vec4 uSoilResponse, uStoneResponse;
  ${SURFACE_LAYER_GLSL}

  void applyTerrainScans(vec3 worldPos, float scanFade, float fineFraction, float rockMix, float axisMix, float ash,
                         vec2 weathering, inout vec3 base, inout vec3 n, inout float rough) {
    surfaceLayer(uSoilColor, uSoilNormal, uSoilParams, uSoilBalance, uSoilResponse,
      worldPos.xz, vec3(1,0,0), vec3(0,0,1), scanFade * (1.0 - rockMix), fineFraction, ash, weathering, base, n, rough);
    surfaceLayer(uStoneColor, uStoneNormal, uStoneParams, uStoneBalance, uStoneResponse,
      worldPos.xy, vec3(1,0,0), vec3(0,1,0), scanFade * rockMix * (1.0 - axisMix), fineFraction, 0.0, weathering, base, n, rough);
    surfaceLayer(uStoneColor, uStoneNormal, uStoneParams, uStoneBalance, uStoneResponse,
      worldPos.zy, vec3(0,0,1), vec3(0,1,0), scanFade * rockMix * axisMix, fineFraction, 0.0, -weathering.yx, base, n, rough);
  }
`;

export const OUTCROP_GLSL = /* glsl */ `
  uniform sampler2D uStoneColor, uStoneNormal;
  uniform vec3 uStoneParams, uStoneBalance;
  uniform vec4 uStoneResponse;
  ${SURFACE_LAYER_GLSL}

  // Each fractured face has a constant geometric normal. Use the dominant
  // projection to keep the bedrock's grain scale without three sets of taps.
  void weatherOutcrop(vec3 p, vec3 face, float dist, float bedding, inout vec3 base, inout vec3 n) {
    vec3 weights = abs(face);
    bool cap = weights.y > max(weights.x, weights.z);
    vec3 axisU = !cap && weights.x > weights.z ? vec3(0,0,1) : vec3(1,0,0);
    vec3 axisV = cap ? vec3(0,0,1) : vec3(0,1,0);
    vec2 plane = vec2(dot(axisU, p), dot(axisV, p));
    float rough = 0.68;
    float fade = 0.89 * (1.0 - smoothstep(85.0, 330.0, dist));
    surfaceLayer(uStoneColor, uStoneNormal, uStoneParams, uStoneBalance, uStoneResponse,
      plane, axisU, axisV, fade, 1.0, 0.0, vec2(0.08, -0.14) * bedding, base, n, rough);
  }
`;
