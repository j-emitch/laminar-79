/**
 * D3 batched/instanced 3D visual builder for all world interactables from
 * `src/sim/worldInteractions.ts` across all 8 FlightWorlds.
 *
 * Design guarantees:
 * - Strictly `<= 6` drawables per world (5 on non-ice worlds, 6 on Borealis):
 *   1. `world_interactables_solid` (merged PBR frames, bases, masts, cairns, shelters)
 *   2. `world_interactables_emissive` (merged accents, lamps, petals, throat rings)
 *   3. `world_interactables_grapple_cues` (instanced billboard reticle cues at anchorPos)
 *   4. `world_interactables_beacons` (instanced soft vertical signal halos)
 *   5. `world_interactables_kinetics` (instanced windsock cones, bell clappers, coil rings)
 *   6. `world_interactables_thin_ice` (Borealis-only Voronoi crack fracture discs)
 * - Subtle emissive glow strictly capped at `<= 0.65`.
 * - Zero GLSL ES reserved words, zero dead uniforms, zero inverted smoothstep bounds.
 * - Zero per-frame heap allocations in `update()`.
 * - Clean, idempotent `dispose()`.
 */

import * as THREE from 'three';
import {
  countSceneDrawables,
  mergeStaticGeometries,
} from '../perf/geometryOptimizer';
import { setUniformIfChanged } from '../perf/shaderOptimizer';
import type { FlightWorld } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import type {
  IceFractureState,
  WorldInteractable,
  WorldInteractableRegistry,
} from '../sim/worldInteractions';
import { enableReflectionLayer } from './planarReflection';

export const WORLD_INTERACTIONS_MAX_DRAWABLES = 6;
export const WORLD_INTERACTIONS_MAX_EMISSIVE = 0.65;

const SKIRT_DEPTH_M = 1.4;

export interface WorldInteractionsVisualOptions {
  /** Whether primary solid structures cast shadows (default true). */
  castShadow?: boolean;
  /** Whether primary solid structures receive shadows (default true). */
  receiveShadow?: boolean;
  /** Register solid/emissive props on Layer-2 planar water reflections (default true). */
  enableReflections?: boolean;
  /** Ceiling on emissive intensity, clamped to `<= 0.65` (default `0.65`). */
  maxEmissive?: number;
  /** Optional root group name (default `world_interactions_${registry.worldId}`). */
  name?: string;
  /** Optional shared disposables array; disposal remains idempotent. */
  disposables?: Array<{ dispose(): void }>;
}

export interface WorldInteractionsVisualHandle {
  readonly worldId: FlightWorld;
  readonly group: THREE.Group;
  readonly drawableCount: number;
  readonly itemCount: number;
  readonly grappleCueCount: number;
  readonly thinIceCount: number;
  readonly maxEmissive: number;
  readonly solidMesh: THREE.Mesh | null;
  readonly emissiveMaterial: THREE.ShaderMaterial | null;
  readonly grappleCueMaterial: THREE.ShaderMaterial | null;
  readonly beaconMaterial: THREE.ShaderMaterial | null;
  readonly kineticMesh: THREE.InstancedMesh | null;
  readonly thinIceMaterial: THREE.ShaderMaterial | null;
  update(
    simTime: number,
    playerPos?: { x: number; y: number; z: number } | null,
    activeInteractableId?: string | null,
    activeGrappleAnchorId?: string | null,
    windDirXZ?: { x: number; z: number } | null
  ): void;
  getDrawableCount(): number;
  getThinIceFractureState(id: string): IceFractureState | null;
  isDisposed(): boolean;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// GLSL Shaders (zero reserved words, zero dead uniforms, zero inverted smoothstep)
// ---------------------------------------------------------------------------

export const INTERACTABLE_EMISSIVE_VERT = /* glsl */ `
  attribute vec4 aCueState;

  varying vec3 vTint;
  varying vec4 vCueState;
  varying float vDistToCam;

  void main() {
    vTint = color;
    vCueState = aCueState;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vDistToCam = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const INTERACTABLE_EMISSIVE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;

  varying vec3 vTint;
  varying vec4 vCueState;
  varying float vDistToCam;

  void main() {
    float progress = clamp(vCueState.x, 0.0, 1.0);
    float doneFlag = clamp(vCueState.y, 0.0, 1.0);
    float focusFlag = clamp(vCueState.z, 0.0, 1.0);
    float phaseOffset = vCueState.w;

    float pulse = 0.72 + 0.28 * sin(uTime * 2.6 + phaseOffset * 6.28318);
    float activeLift = mix(0.55, 0.96, max(progress, focusFlag));
    float doneScale = mix(1.0, 0.42, doneFlag);
    float farFade = 1.0 - smoothstep(260.0, 680.0, vDistToCam);

    vec3 doneTint = mix(vTint, vec3(0.45, 0.95, 0.72), doneFlag * 0.65);
    float gain = min(uMaxEmissive, pulse * activeLift * doneScale * uMaxEmissive);
    vec3 outCol = doneTint * mix(0.32, 1.0, farFade) * (0.35 + gain);
    gl_FragColor = vec4(min(outCol, vec3(uMaxEmissive)), 1.0);
  }
`;

export const GRAPPLE_CUE_VERT = /* glsl */ `
  attribute vec4 aInstanceCue;

  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vCueColor;
  varying vec4 vCueMeta;

  void main() {
    vUv = uv;
    vCueColor = aInstanceCue.rgb;
    float cuePower = aInstanceCue.a;
    vCueMeta = vec4(cuePower, 0.0, 0.0, 0.0);

    vec4 centerWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec4 centerView = viewMatrix * centerWorld;
    float dist = max(1.0, length(centerView.xyz));
    float sizeScale = clamp(0.85 + dist * 0.018, 0.85, 2.2) * (1.0 + 0.08 * sin(uTime * 3.8));
    centerView.xy += position.xy * sizeScale;
    gl_Position = projectionMatrix * centerView;
  }
`;

export const GRAPPLE_CUE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;

  varying vec2 vUv;
  varying vec3 vCueColor;
  varying vec4 vCueMeta;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float dia = abs(p.x) + abs(p.y);

    float ring = smoothstep(0.56, 0.62, r) * (1.0 - smoothstep(0.68, 0.74, r));
    float diamond = smoothstep(0.42, 0.48, dia) * (1.0 - smoothstep(0.54, 0.60, dia));
    float dotCore = 1.0 - smoothstep(0.06, 0.14, r);

    float focus = clamp(vCueMeta.x, 0.0, 1.0);
    float angle = atan(p.y, p.x);
    float brackets = smoothstep(0.15, 0.45, abs(sin(angle * 2.0 + uTime * (0.4 + focus * 1.4))));

    float shape = clamp(ring * brackets + diamond * (0.45 + focus * 0.55) + dotCore * 0.65, 0.0, 1.0);
    if (shape < 0.04) discard;

    float alpha = shape * mix(0.26, 0.78, focus);
    float emissiveCap = min(uMaxEmissive, mix(0.32, uMaxEmissive, focus));
    gl_FragColor = vec4(vCueColor * emissiveCap * 1.15, alpha);
  }
`;

export const BEACON_HALO_VERT = /* glsl */ `
  attribute vec4 aInstanceBeacon;

  varying vec2 vUv;
  varying vec3 vBeaconCol;
  varying float vBeaconStrength;

  void main() {
    vUv = uv;
    vBeaconCol = aInstanceBeacon.rgb;
    vBeaconStrength = aInstanceBeacon.a;
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const BEACON_HALO_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;

  varying vec2 vUv;
  varying vec3 vBeaconCol;
  varying float vBeaconStrength;

  void main() {
    float vFade = smoothstep(0.0, 0.18, vUv.y) * (1.0 - smoothstep(0.42, 1.0, vUv.y));
    float shimmer = 0.78 + 0.22 * sin(vUv.y * 14.0 - uTime * 2.4 + vUv.x * 6.28318);
    float alpha = vFade * shimmer * clamp(vBeaconStrength, 0.0, 1.0) * 0.28;
    if (alpha < 0.01) discard;
    float lum = min(uMaxEmissive, 0.58 * clamp(vBeaconStrength, 0.0, 1.0));
    gl_FragColor = vec4(vBeaconCol * lum, alpha);
  }
`;

export const THIN_ICE_VERT = /* glsl */ `
  attribute vec4 aCueState;

  varying vec2 vLocalXZ;
  varying vec3 vTint;
  varying vec4 vIceMeta;
  varying vec3 vWorldPos;

  void main() {
    vLocalXZ = uv * 2.0 - 1.0;
    vTint = color;
    vIceMeta = aCueState;

    float loadVal = clamp(aCueState.x, 0.0, 1.0);
    float stateCode = aCueState.y;
    float stressT = aCueState.z;

    vec3 displaced = position;
    float isWarning = smoothstep(0.5, 1.5, stateCode) * (1.0 - smoothstep(2.5, 3.0, stateCode));
    float jitter = sin(stressT * 26.0 + position.x * 1.9 + position.z * 2.3) * 0.045 * loadVal * isWarning;
    float sag = -0.14 * loadVal * loadVal * (1.0 - clamp(length(vLocalXZ), 0.0, 1.0));
    displaced.y += jitter + sag;

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const THIN_ICE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMaxEmissive;

  varying vec2 vLocalXZ;
  varying vec3 vTint;
  varying vec4 vIceMeta;
  varying vec3 vWorldPos;

  vec2 hash22(vec2 p) {
    vec2 q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(q) * 43758.5453);
  }

  float voronoiEdge(vec2 x) {
    vec2 n = floor(x);
    vec2 f = fract(x);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    return sqrt(max(d2, 0.0001)) - sqrt(max(d1, 0.0001));
  }

  void main() {
    float rNorm = length(vLocalXZ);
    float loadVal = clamp(vIceMeta.x, 0.0, 1.0);
    float stateCode = vIceMeta.y;
    float stressT = vIceMeta.z;

    float cellScale = 3.2;
    vec2 cellUv = vWorldPos.xz * 0.24 + vLocalXZ * cellScale * 0.15;
    float edge = voronoiEdge(cellUv);
    float fineEdge = voronoiEdge(cellUv * 2.2 + vec2(3.7, 1.9));

    // Radial edge mask keeps a soft shelf rim around the floe perimeter.
    float discAlpha = 1.0 - smoothstep(0.84, 1.0, rNorm);
    if (discAlpha < 0.02) discard;

    // Fracture state masks (0 intact, 1 warning, 2 cracking, 3 ruptured).
    float warnMask = smoothstep(0.5, 1.2, stateCode);
    float crackMask = smoothstep(1.5, 2.2, stateCode);
    float ruptMask = smoothstep(2.5, 3.0, stateCode);

    // Ruptured ice drops out the center cavity so real fjord water shows beneath shards.
    float cavityR = rNorm + (edge - 0.15) * 0.28;
    if (ruptMask > 0.5 && cavityR < 0.62) {
      discard;
    }

    float baseCrackWidth = 0.025 + loadVal * 0.085 + crackMask * 0.05;
    float primaryCrack = 1.0 - smoothstep(0.0, baseCrackWidth, edge);
    float secondaryCrack = (1.0 - smoothstep(0.0, 0.03 + loadVal * 0.05, fineEdge)) * max(warnMask * 0.6, crackMask);
    float crackTotal = clamp(primaryCrack + secondaryCrack, 0.0, 1.0);

    vec3 intactCol = mix(vTint * 0.72, vec3(0.76, 0.90, 0.96), smoothstep(0.15, 0.85, rNorm));
    float warnPulse = 0.5 + 0.5 * sin(uTime * 7.5 + stressT * 4.0);
    vec3 crackGlow = mix(vec3(0.86, 0.95, 1.0), vec3(0.95, 0.68, 0.34), warnMask * (1.0 - crackMask) * 0.55 * warnPulse);
    vec3 darkFissure = vec3(0.04, 0.11, 0.18);

    vec3 iceCol = mix(intactCol, crackGlow, crackTotal * (0.45 + 0.45 * loadVal) * min(uMaxEmissive / 0.65, 1.0));
    float fissureCore = (1.0 - smoothstep(0.0, baseCrackWidth * 0.52, edge)) * max(crackMask, ruptMask);
    iceCol = mix(iceCol, darkFissure, fissureCore * 0.85);

    // Broken tilted rim around ruptured cavity.
    float shardRim = ruptMask * smoothstep(0.58, 0.66, cavityR) * (1.0 - smoothstep(0.70, 0.80, cavityR));
    iceCol += vec3(0.72, 0.90, 0.98) * shardRim * min(uMaxEmissive, 0.52);

    float opacity = discAlpha * mix(0.74, 0.92, clamp(0.3 + crackTotal * 0.5 + ruptMask * 0.4, 0.0, 1.0));
    gl_FragColor = vec4(min(iceCol, vec3(0.95)), opacity);
  }
`;

// ---------------------------------------------------------------------------
// Geometry Building Helpers (pure build-time allocations only)
// ---------------------------------------------------------------------------

interface Span {
  itemIndex: number;
  startVert: number;
  vertCount: number;
}

interface KineticSpec {
  item: WorldInteractable;
  role: 'windsock' | 'bell' | 'ring' | 'anemometer' | 'buoy_flash';
  localOffsetY: number;
  scale: number;
  colorHex: number;
}

function paintGeometry(
  rawGeo: THREE.BufferGeometry,
  colorHex: number,
  aoBottom = 0.72,
  aoTop = 1.0,
  cueState?: readonly [number, number, number, number]
): THREE.BufferGeometry {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();
  rawGeo.dispose();
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const pos = geo.getAttribute('position');
  const count = pos.count;
  const col = new THREE.Color(colorHex);
  const colors = new Float32Array(count * 3);
  const ao = new Float32Array(count);

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const y = pos.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spanY = Math.max(0.001, maxY - minY);

  for (let i = 0; i < count; i++) {
    const t = clamp((pos.getY(i) - minY) / spanY, 0, 1);
    const shade = aoBottom + (aoTop - aoBottom) * t;
    colors[i * 3] = col.r * shade;
    colors[i * 3 + 1] = col.g * shade;
    colors[i * 3 + 2] = col.b * shade;
    ao[i] = shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));

  if (cueState) {
    const cue = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      cue[i * 4] = cueState[0];
      cue[i * 4 + 1] = cueState[1];
      cue[i * 4 + 2] = cueState[2];
      cue[i * 4 + 3] = cueState[3];
    }
    geo.setAttribute('aCueState', new THREE.BufferAttribute(cue, 4));
  }
  return geo;
}

function addPart(
  target: THREE.BufferGeometry[],
  rawGeo: THREE.BufferGeometry,
  colorHex: number,
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  aoBottom = 0.68,
  aoTop = 1.0,
  cueState?: readonly [number, number, number, number]
): number {
  const mat = new THREE.Matrix4().compose(
    new THREE.Vector3(px, py, pz),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1)
  );
  rawGeo.applyMatrix4(mat);
  const painted = paintGeometry(rawGeo, colorHex, aoBottom, aoTop, cueState);
  const vertCount = painted.getAttribute('position').count;
  target.push(painted);
  return vertCount;
}

function fractureStateToCode(state: IceFractureState): number {
  switch (state) {
    case 'intact':
      return 0;
    case 'warning':
      return 1;
    case 'cracking':
      return 2;
    case 'ruptured':
      return 3;
  }
}

function deterministicPhase(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

function buildPropGeometry(
  item: WorldInteractable,
  itemIndex: number,
  solidParts: THREE.BufferGeometry[],
  emissiveParts: THREE.BufferGeometry[],
  emissiveSpans: Span[],
  emissiveVertCursor: { value: number },
  kinetics: KineticSpec[]
): void {
  const x = item.pos.x;
  const y = item.pos.y;
  const z = item.pos.z;
  const phase = deterministicPhase(item.id);
  const cue: readonly [number, number, number, number] = [0, 0, 0, phase];
  const baseDrop = SKIRT_DEPTH_M;
  const anchorRelY = item.anchorPos.y - y;
  const emissiveStart = emissiveVertCursor.value;
  let addedEmissiveVerts = 0;

  const pushEmissive = (
    geo: THREE.BufferGeometry,
    colorHex: number,
    px: number,
    py: number,
    pz: number,
    rx = 0,
    ry = 0,
    rz = 0
  ) => {
    addedEmissiveVerts += addPart(
      emissiveParts,
      geo,
      colorHex,
      px,
      py,
      pz,
      rx,
      ry,
      rz,
      0.92,
      1.0,
      cue
    );
  };

  switch (item.kind) {
    case 'crampon_anchor': {
      addPart(solidParts, new THREE.CylinderGeometry(0.14, 0.22, anchorRelY + baseDrop, 6), 0x454f58, x, y + (anchorRelY - baseDrop) * 0.5, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.68, 0.92, baseDrop + 0.35, 6), 0x3a434c, x, y - baseDrop * 0.5 + 0.17, z);
      addPart(solidParts, new THREE.TorusGeometry(0.42, 0.08, 6, 12), 0xb8c2cc, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.TorusGeometry(0.48, 0.05, 5, 12), item.colorHex, x, y + anchorRelY - 0.35, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'ice_core_beacon': {
      addPart(solidParts, new THREE.CylinderGeometry(0.55, 0.95, baseDrop + 0.4, 8), 0x495461, x, y - baseDrop * 0.5 + 0.2, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.16, 0.24, 2.35, 8), 0xc9d3dc, x, y + 1.15, z);
      addPart(solidParts, new THREE.BoxGeometry(0.85, 0.07, 0.42), 0x26466d, x + 0.52, y + 1.45, z, 0.35, 0, -0.25);
      addPart(solidParts, new THREE.OctahedronGeometry(0.32, 0), 0x2b3640, x, y + anchorRelY + 0.28, z);
      pushEmissive(new THREE.TorusGeometry(0.36, 0.055, 5, 14), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.SphereGeometry(0.16, 8, 6), item.colorHex, x, y + anchorRelY + 0.28, z);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 1.0, colorHex: item.colorHex });
      break;
    }

    case 'alpine_windsock': {
      addPart(solidParts, new THREE.CylinderGeometry(0.42, 0.68, baseDrop + 0.3, 8), 0x485058, x, y - baseDrop * 0.5 + 0.15, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.08, 0.13, anchorRelY + 0.25, 8), 0xdbe2e8, x, y + (anchorRelY + 0.25) * 0.5, z);
      addPart(solidParts, new THREE.TorusGeometry(0.24, 0.045, 5, 10), 0x6c757d, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.SphereGeometry(0.13, 6, 5), item.colorHex, x, y + anchorRelY + 0.36, z);
      kinetics.push({ item, role: 'windsock', localOffsetY: anchorRelY - 0.1, scale: 1.0, colorHex: item.colorHex });
      break;
    }

    case 'recorder_buoy': {
      addPart(solidParts, new THREE.CylinderGeometry(0.18, 0.28, 1.85, 6), 0x2d3f4f, x, y - 0.92, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.85, 1.15, 0.85, 8), 0x2d3f4f, x, y - 0.1, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.42, 0.58, 1.45, 8), 0xd4a438, x, y + 0.72, z);
      pushEmissive(new THREE.TorusGeometry(0.54, 0.07, 5, 12), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      kinetics.push({ item, role: 'buoy_flash', localOffsetY: anchorRelY + 0.35, scale: 0.7, colorHex: item.colorHex });
      break;
    }

    case 'sea_stack_hold': {
      addPart(solidParts, new THREE.BoxGeometry(0.95, baseDrop + 1.2, 0.95), 0x3b4856, x, y + (1.2 - baseDrop) * 0.5, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.14, 0.18, anchorRelY - 0.6, 6), 0x7b8a99, x, y + (anchorRelY + 0.6) * 0.5, z);
      addPart(solidParts, new THREE.TorusGeometry(0.52, 0.09, 6, 12), 0x90a4b2, x, y + anchorRelY, z, 0, 0.4, 0);
      pushEmissive(new THREE.TorusGeometry(0.58, 0.05, 5, 12), item.colorHex, x, y + anchorRelY, z, 0, 0.4, 0);
      break;
    }

    case 'tidal_bell': {
      addPart(solidParts, new THREE.TorusGeometry(1.75, 0.32, 6, 12), 0x6f4e37, x, y + 0.05, z, Math.PI * 0.5, 0, 0);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, 3.2, 6), 0x5c4033, x - 1.15, y + 1.55, z, 0, 0, -0.32);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, 3.2, 6), 0x5c4033, x + 1.15, y + 1.55, z, 0, 0, 0.32);
      addPart(solidParts, new THREE.BoxGeometry(1.7, 0.24, 0.3), 0x4b3326, x, y + 3.0, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.32, 0.72, 1.15, 10), 0xc59a3d, x, y + 2.05, z);
      pushEmissive(new THREE.TorusGeometry(0.76, 0.06, 5, 14), item.colorHex, x, y + 1.55, z, Math.PI * 0.5, 0, 0);
      kinetics.push({ item, role: 'bell', localOffsetY: 1.45, scale: 0.9, colorHex: item.colorHex });
      break;
    }

    case 'gravity_monolith': {
      addPart(solidParts, new THREE.CylinderGeometry(1.25, 1.75, baseDrop + 0.6, 6), 0x2a2638, x, y - baseDrop * 0.5 + 0.3, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.55, 1.15, 5.2, 6), 0x352e4f, x, y + 2.8, z);
      addPart(solidParts, new THREE.OctahedronGeometry(0.62, 0), 0x27213d, x, y + 5.75, z);
      pushEmissive(new THREE.TorusGeometry(1.08, 0.08, 5, 16), item.colorHex, x, y + 2.4, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.TorusGeometry(0.78, 0.065, 5, 16), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 1.55, colorHex: item.colorHex });
      break;
    }

    case 'tether_pylon': {
      addPart(solidParts, new THREE.CylinderGeometry(0.72, 1.25, baseDrop + 0.8, 6), 0x3c4354, x, y - baseDrop * 0.5 + 0.4, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.22, 0.48, anchorRelY + 0.4, 6), 0x707b94, x, y + (anchorRelY + 0.4) * 0.5, z);
      addPart(solidParts, new THREE.TorusGeometry(0.58, 0.08, 6, 12), 0xb8c4dc, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.TorusGeometry(0.62, 0.055, 5, 12), item.colorHex, x, y + anchorRelY - 0.9, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.SphereGeometry(0.22, 8, 6), item.colorHex, x, y + anchorRelY + 0.48, z);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 1.05, colorHex: item.colorHex });
      break;
    }

    case 'solar_relay': {
      addPart(solidParts, new THREE.CylinderGeometry(0.65, 0.95, baseDrop + 0.45, 6), 0x6f6254, x, y - baseDrop * 0.5 + 0.22, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.14, 0.22, anchorRelY + 0.2, 6), 0xbab1a4, x, y + (anchorRelY + 0.2) * 0.5, z);
      addPart(solidParts, new THREE.BoxGeometry(1.9, 0.1, 1.15), 0x264463, x, y + anchorRelY - 0.35, z, 0.48, 0.3, 0);
      pushEmissive(new THREE.BoxGeometry(1.72, 0.04, 0.08), item.colorHex, x, y + anchorRelY - 0.12, z, 0.48, 0.3, 0);
      pushEmissive(new THREE.SphereGeometry(0.17, 8, 6), item.colorHex, x, y + anchorRelY + 0.35, z);
      break;
    }

    case 'oasis_well': {
      addPart(solidParts, new THREE.CylinderGeometry(2.15, 2.4, baseDrop + 0.75, 10), 0xa89275, x, y - baseDrop * 0.5 + 0.37, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.11, 0.13, 2.5, 6), 0x7a5c42, x - 1.5, y + 1.25, z - 1.0);
      addPart(solidParts, new THREE.CylinderGeometry(0.11, 0.13, 2.5, 6), 0x7a5c42, x + 1.5, y + 1.25, z + 1.0);
      addPart(solidParts, new THREE.BoxGeometry(3.4, 0.12, 2.8), 0xcab496, x, y + 2.5, z, 0, 0.55, 0);
      pushEmissive(new THREE.CylinderGeometry(1.75, 1.75, 0.12, 12), item.colorHex, x, y + 0.76, z);
      break;
    }

    case 'karst_vine_anchor': {
      const span = 1.9;
      addPart(solidParts, new THREE.CylinderGeometry(0.24, 0.36, anchorRelY + baseDrop, 6), 0x4b3b2c, x - span, y + (anchorRelY - baseDrop) * 0.5, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.24, 0.36, anchorRelY + baseDrop, 6), 0x4b3b2c, x + span, y + (anchorRelY - baseDrop) * 0.5, z);
      addPart(solidParts, new THREE.BoxGeometry(span * 2.2, 0.32, 0.38), 0x5c4632, x, y + anchorRelY + 0.12, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.08, 0.08, Math.max(1.8, anchorRelY * 0.58), 6), 0x497d4d, x, y + anchorRelY * 0.72, z);
      pushEmissive(new THREE.TorusGeometry(0.45, 0.06, 5, 12), item.colorHex, x, y + anchorRelY * 0.45, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'visor_wipe_station': {
      addPart(solidParts, new THREE.CylinderGeometry(0.85, 1.15, baseDrop + 0.35, 8), 0x455863, x, y - baseDrop * 0.5 + 0.17, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.22, 0.32, 1.5, 8), 0x7b96a3, x, y + 0.75, z);
      addPart(solidParts, new THREE.TorusGeometry(0.65, 0.08, 6, 12), 0x3b8ea5, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.TorusGeometry(0.55, 0.055, 5, 12), item.colorHex, x, y + anchorRelY + 0.08, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'biolum_flora': {
      addPart(solidParts, new THREE.CylinderGeometry(0.75, 1.05, baseDrop + 0.3, 8), 0x2f4739, x, y - baseDrop * 0.5 + 0.15, z);
      for (let p = 0; p < 4; p++) {
        const a = (p / 4) * Math.PI * 2 + phase * 3.1;
        addPart(solidParts, new THREE.ConeGeometry(0.28, 1.05, 5), 0x3c6e5b, x + Math.cos(a) * 0.38, y + 0.58, z + Math.sin(a) * 0.38, Math.sin(a) * 0.42, 0, -Math.cos(a) * 0.42);
      }
      pushEmissive(new THREE.SphereGeometry(0.26, 8, 6), item.colorHex, x, y + anchorRelY, z);
      pushEmissive(new THREE.SphereGeometry(0.14, 6, 5), item.colorHex, x + 0.35, y + 0.78, z - 0.18);
      pushEmissive(new THREE.SphereGeometry(0.13, 6, 5), item.colorHex, x - 0.28, y + 0.72, z + 0.24);
      break;
    }

    case 'geothermal_vent': {
      addPart(solidParts, new THREE.CylinderGeometry(0.95, 2.05, baseDrop + 1.85, 8), 0x322b2b, x, y + (1.85 - baseDrop) * 0.5, z);
      pushEmissive(new THREE.TorusGeometry(0.72, 0.14, 6, 12), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.CylinderGeometry(0.62, 0.45, 0.24, 10), 0xff7b29, x, y + anchorRelY - 0.1, z);
      break;
    }

    case 'thermal_shelter': {
      addPart(solidParts, new THREE.BoxGeometry(3.6, baseDrop + 0.45, 3.0), 0x3d3533, x, y - baseDrop * 0.5 + 0.22, z);
      addPart(solidParts, new THREE.TorusGeometry(1.65, 0.18, 6, 12, Math.PI), 0x5d4b44, x, y + 0.4, z - 1.1);
      addPart(solidParts, new THREE.TorusGeometry(1.65, 0.18, 6, 12, Math.PI), 0x5d4b44, x, y + 0.4, z + 1.1);
      addPart(solidParts, new THREE.CylinderGeometry(0.1, 0.14, anchorRelY + 0.6, 6), 0x705d54, x + 1.75, y + (anchorRelY + 0.6) * 0.5, z + 0.9);
      pushEmissive(new THREE.SphereGeometry(0.24, 8, 6), item.colorHex, x + 1.75, y + anchorRelY + 0.65, z + 0.9);
      break;
    }

    case 'basalt_grapple_post': {
      addPart(solidParts, new THREE.CylinderGeometry(0.55, 0.72, anchorRelY + baseDrop, 6), 0x343238, x, y + (anchorRelY - baseDrop) * 0.5, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.32, 0.42, anchorRelY * 0.65 + baseDrop, 6), 0x45414a, x + 0.45, y + (anchorRelY * 0.65 - baseDrop) * 0.5, z + 0.18);
      addPart(solidParts, new THREE.TorusGeometry(0.52, 0.085, 6, 12), 0x9c8f88, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.TorusGeometry(0.56, 0.055, 5, 12), item.colorHex, x, y + anchorRelY - 0.55, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'aurora_beacon_tuner': {
      addPart(solidParts, new THREE.CylinderGeometry(0.82, 1.15, baseDrop + 0.45, 8), 0x3e4c59, x, y - baseDrop * 0.5 + 0.22, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, anchorRelY + 0.6, 6), 0xa9bcc9, x - 0.36, y + (anchorRelY + 0.6) * 0.5, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.18, anchorRelY + 0.6, 6), 0xa9bcc9, x + 0.36, y + (anchorRelY + 0.6) * 0.5, z);
      addPart(solidParts, new THREE.BoxGeometry(0.95, 0.18, 0.22), 0x627d98, x, y + 1.45, z);
      pushEmissive(new THREE.SphereGeometry(0.24, 8, 6), item.colorHex, x, y + anchorRelY, z);
      kinetics.push({ item, role: 'ring', localOffsetY: anchorRelY, scale: 1.05, colorHex: item.colorHex });
      break;
    }

    case 'ice_cavern_scan': {
      addPart(solidParts, new THREE.CylinderGeometry(0.95, 1.35, baseDrop + 0.45, 7), 0x455a6e, x, y - baseDrop * 0.5 + 0.22, z);
      addPart(solidParts, new THREE.ConeGeometry(0.55, 2.8, 5), 0x86adc9, x, y + 1.5, z, 0.12, 0.4, -0.08);
      addPart(solidParts, new THREE.ConeGeometry(0.36, 1.9, 5), 0x9ec4de, x + 0.52, y + 1.05, z - 0.2, -0.2, 0, 0.32);
      pushEmissive(new THREE.TorusGeometry(0.62, 0.055, 5, 12), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'biome_cairn': {
      addPart(solidParts, new THREE.CylinderGeometry(0.85, 1.15, baseDrop + 0.32, 7), 0x5c5b57, x, y - baseDrop * 0.5 + 0.16, z);
      addPart(solidParts, new THREE.DodecahedronGeometry(0.58, 0), 0x76746e, x, y + 0.52, z);
      addPart(solidParts, new THREE.DodecahedronGeometry(0.42, 0), 0x8f8c84, x + 0.05, y + 1.08, z - 0.04);
      addPart(solidParts, new THREE.DodecahedronGeometry(0.28, 0), 0xa8a49c, x - 0.04, y + 1.5, z + 0.03);
      pushEmissive(new THREE.TorusGeometry(0.26, 0.04, 5, 10), item.colorHex, x, y + anchorRelY, z, Math.PI * 0.5, 0, 0);
      break;
    }

    case 'field_repair_beacon': {
      addPart(solidParts, new THREE.BoxGeometry(2.6, baseDrop + 0.4, 1.6), 0x454a52, x, y - baseDrop * 0.5 + 0.2, z);
      addPart(solidParts, new THREE.BoxGeometry(0.24, anchorRelY + 0.4, 0.24), 0xd4a438, x - 1.05, y + (anchorRelY + 0.4) * 0.5, z);
      addPart(solidParts, new THREE.BoxGeometry(0.24, anchorRelY + 0.4, 0.24), 0xd4a438, x + 1.05, y + (anchorRelY + 0.4) * 0.5, z);
      addPart(solidParts, new THREE.BoxGeometry(2.45, 0.24, 0.38), 0x59626e, x, y + anchorRelY + 0.25, z);
      pushEmissive(new THREE.BoxGeometry(1.75, 0.12, 0.14), item.colorHex, x, y + anchorRelY + 0.08, z);
      pushEmissive(new THREE.SphereGeometry(0.18, 8, 6), item.colorHex, x, y + anchorRelY + 0.55, z);
      break;
    }

    case 'weather_relay_mount': {
      addPart(solidParts, new THREE.CylinderGeometry(0.6, 0.9, baseDrop + 0.35, 6), 0x4d535c, x, y - baseDrop * 0.5 + 0.17, z);
      addPart(solidParts, new THREE.CylinderGeometry(0.12, 0.2, anchorRelY + 0.35, 6), 0xb8c1cc, x, y + (anchorRelY + 0.35) * 0.5, z);
      addPart(solidParts, new THREE.BoxGeometry(1.6, 0.08, 0.08), 0x8d99a6, x, y + anchorRelY, z);
      addPart(solidParts, new THREE.TorusGeometry(0.32, 0.06, 5, 10), 0x6c757d, x, y + anchorRelY - 0.55, z, Math.PI * 0.5, 0, 0);
      pushEmissive(new THREE.SphereGeometry(0.16, 8, 6), item.colorHex, x, y + anchorRelY + 0.48, z);
      kinetics.push({ item, role: 'anemometer', localOffsetY: anchorRelY + 0.05, scale: 0.9, colorHex: item.colorHex });
      break;
    }

    case 'thin_ice_patch':
      // Rendered in dedicated Voronoi crack fracture drawable.
      break;
  }

  if (addedEmissiveVerts > 0) {
    emissiveSpans.push({
      itemIndex,
      startVert: emissiveStart,
      vertCount: addedEmissiveVerts,
    });
    emissiveVertCursor.value += addedEmissiveVerts;
  }
}

function buildThinIceGeometry(
  patchItem: WorldInteractable,
  patchIndex: number,
  outGeos: THREE.BufferGeometry[],
  spans: Span[],
  cursor: { value: number }
): void {
  const radius = Math.max(4.0, patchItem.interactRadius * 0.95);
  const raw = new THREE.CircleGeometry(radius, 28);
  raw.rotateX(-Math.PI * 0.5);
  raw.translate(patchItem.pos.x, patchItem.pos.y + 0.06, patchItem.pos.z);

  const stateCode = fractureStateToCode(patchItem.fractureState);
  const painted = paintGeometry(
    raw,
    patchItem.colorHex,
    0.85,
    1.0,
    [patchItem.fractureLoad, stateCode, patchItem.stressTimer, radius]
  );
  const vertCount = painted.getAttribute('position').count;
  outGeos.push(painted);
  spans.push({
    itemIndex: patchIndex,
    startVert: cursor.value,
    vertCount,
  });
  cursor.value += vertCount;
}

// ---------------------------------------------------------------------------
// Public Builder
// ---------------------------------------------------------------------------

export function buildWorldInteractionsVisual(
  registry: WorldInteractableRegistry,
  options: WorldInteractionsVisualOptions = {}
): WorldInteractionsVisualHandle {
  const maxEmissive = clamp(
    options.maxEmissive ?? WORLD_INTERACTIONS_MAX_EMISSIVE,
    0.05,
    WORLD_INTERACTIONS_MAX_EMISSIVE
  );
  const castShadow = options.castShadow ?? true;
  const receiveShadow = options.receiveShadow ?? true;
  const enableReflections = options.enableReflections ?? true;

  const group = new THREE.Group();
  group.name = options.name ?? `world_interactions_${registry.worldId}`;

  const solidParts: THREE.BufferGeometry[] = [];
  const emissiveParts: THREE.BufferGeometry[] = [];
  const thinIceParts: THREE.BufferGeometry[] = [];
  const emissiveSpans: Span[] = [];
  const thinIceSpans: Span[] = [];
  const emissiveCursor = { value: 0 };
  const thinIceCursor = { value: 0 };
  const kinetics: KineticSpec[] = [];
  const grappleItems: WorldInteractable[] = [];
  const beaconItems: WorldInteractable[] = [];
  const thinIceItems: WorldInteractable[] = [];
  const thinIceStateById = new Map<string, IceFractureState>();

  for (let i = 0; i < registry.items.length; i++) {
    const item = registry.items[i];
    if (item.kind === 'thin_ice_patch') {
      const idx = thinIceItems.length;
      thinIceItems.push(item);
      thinIceStateById.set(item.id, item.fractureState);
      buildThinIceGeometry(item, idx, thinIceParts, thinIceSpans, thinIceCursor);
      continue;
    }

    buildPropGeometry(item, i, solidParts, emissiveParts, emissiveSpans, emissiveCursor, kinetics);
    if (item.grappleable) grappleItems.push(item);
    if (item.kind !== 'recorder_buoy') beaconItems.push(item);
  }

  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];

  // 1. Solid batched PBR mesh
  let solidMesh: THREE.Mesh | null = null;
  if (solidParts.length > 0) {
    const mergedSolid = mergeStaticGeometries(solidParts);
    for (const p of solidParts) p.dispose();
    const solidMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.64,
      metalness: 0.28,
      emissiveIntensity: 0,
    });
    solidMesh = new THREE.Mesh(mergedSolid, solidMat);
    solidMesh.name = 'world_interactables_solid';
    solidMesh.castShadow = castShadow;
    solidMesh.receiveShadow = receiveShadow;
    if (enableReflections) enableReflectionLayer(solidMesh);
    group.add(solidMesh);
    ownedGeometries.push(mergedSolid);
    ownedMaterials.push(solidMat);
  }

  // 2. Emissive inlay batched ShaderMaterial mesh
  let emissiveMaterial: THREE.ShaderMaterial | null = null;
  let emissiveCueAttr: THREE.BufferAttribute | null = null;
  if (emissiveParts.length > 0) {
    const mergedEmissive = mergeStaticGeometries(emissiveParts);
    for (const p of emissiveParts) p.dispose();
    emissiveCueAttr = mergedEmissive.getAttribute('aCueState') as THREE.BufferAttribute;
    emissiveMaterial = new THREE.ShaderMaterial({
      vertexShader: INTERACTABLE_EMISSIVE_VERT,
      fragmentShader: INTERACTABLE_EMISSIVE_FRAG,
      vertexColors: true,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
      },
    });
    const emissiveMesh = new THREE.Mesh(mergedEmissive, emissiveMaterial);
    emissiveMesh.name = 'world_interactables_emissive';
    if (enableReflections) enableReflectionLayer(emissiveMesh);
    group.add(emissiveMesh);
    ownedGeometries.push(mergedEmissive);
    ownedMaterials.push(emissiveMaterial);
  }

  // 3. Instanced billboard grapple reticle cues
  let grappleCueMaterial: THREE.ShaderMaterial | null = null;
  let grappleCueMesh: THREE.InstancedMesh | null = null;
  let grappleCueAttr: THREE.InstancedBufferAttribute | null = null;
  if (grappleItems.length > 0) {
    const cueGeo = new THREE.PlaneGeometry(1.4, 1.4);
    const cueData = new Float32Array(grappleItems.length * 4);
    const tmpCol = new THREE.Color();
    grappleCueAttr = new THREE.InstancedBufferAttribute(cueData, 4);
    cueGeo.setAttribute('aInstanceCue', grappleCueAttr);

    grappleCueMaterial = new THREE.ShaderMaterial({
      vertexShader: GRAPPLE_CUE_VERT,
      fragmentShader: GRAPPLE_CUE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
      },
    });

    grappleCueMesh = new THREE.InstancedMesh(cueGeo, grappleCueMaterial, grappleItems.length);
    grappleCueMesh.name = 'world_interactables_grapple_cues';
    grappleCueMesh.frustumCulled = false;

    const m = new THREE.Matrix4();
    for (let i = 0; i < grappleItems.length; i++) {
      const it = grappleItems[i];
      m.makeTranslation(it.anchorPos.x, it.anchorPos.y, it.anchorPos.z);
      grappleCueMesh.setMatrixAt(i, m);
      tmpCol.setHex(it.colorHex);
      cueData[i * 4] = tmpCol.r;
      cueData[i * 4 + 1] = tmpCol.g;
      cueData[i * 4 + 2] = tmpCol.b;
      cueData[i * 4 + 3] = 0.25;
    }
    grappleCueMesh.instanceMatrix.needsUpdate = true;
    group.add(grappleCueMesh);
    ownedGeometries.push(cueGeo);
    ownedMaterials.push(grappleCueMaterial);
  }

  // 4. Instanced subtle vertical beacon signal halos
  let beaconMaterial: THREE.ShaderMaterial | null = null;
  let beaconMesh: THREE.InstancedMesh | null = null;
  let beaconAttr: THREE.InstancedBufferAttribute | null = null;
  if (beaconItems.length > 0) {
    const bGeo = new THREE.CylinderGeometry(0.18, 0.52, 8.5, 10, 1, true);
    bGeo.translate(0, 4.25, 0);
    const bData = new Float32Array(beaconItems.length * 4);
    const tmpCol = new THREE.Color();
    beaconAttr = new THREE.InstancedBufferAttribute(bData, 4);
    bGeo.setAttribute('aInstanceBeacon', beaconAttr);

    beaconMaterial = new THREE.ShaderMaterial({
      vertexShader: BEACON_HALO_VERT,
      fragmentShader: BEACON_HALO_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
      },
    });

    beaconMesh = new THREE.InstancedMesh(bGeo, beaconMaterial, beaconItems.length);
    beaconMesh.name = 'world_interactables_beacons';
    beaconMesh.frustumCulled = false;

    const m = new THREE.Matrix4();
    for (let i = 0; i < beaconItems.length; i++) {
      const it = beaconItems[i];
      m.makeTranslation(it.pos.x, it.pos.y + 0.3, it.pos.z);
      beaconMesh.setMatrixAt(i, m);
      tmpCol.setHex(it.colorHex);
      bData[i * 4] = tmpCol.r;
      bData[i * 4 + 1] = tmpCol.g;
      bData[i * 4 + 2] = tmpCol.b;
      bData[i * 4 + 3] = it.completed ? 0.12 : 0.72;
    }
    beaconMesh.instanceMatrix.needsUpdate = true;
    group.add(beaconMesh);
    ownedGeometries.push(bGeo);
    ownedMaterials.push(beaconMaterial);
  }

  // 5. Instanced kinetic details (windsock cone / ring / clapper / anemometer / strobe)
  let kineticMesh: THREE.InstancedMesh | null = null;
  if (kinetics.length > 0) {
    const kGeo = new THREE.ConeGeometry(0.28, 1.0, 8);
    kGeo.rotateX(Math.PI * 0.5);
    const kMat = new THREE.MeshStandardMaterial({
      roughness: 0.48,
      metalness: 0.35,
      emissive: new THREE.Color(0x222830),
      emissiveIntensity: Math.min(0.45, maxEmissive),
    });
    kineticMesh = new THREE.InstancedMesh(kGeo, kMat, kinetics.length);
    kineticMesh.name = 'world_interactables_kinetics';
    kineticMesh.frustumCulled = false;
    const tmpCol = new THREE.Color();
    for (let i = 0; i < kinetics.length; i++) {
      tmpCol.setHex(kinetics[i].colorHex);
      kineticMesh.setColorAt(i, tmpCol);
    }
    if (kineticMesh.instanceColor) kineticMesh.instanceColor.needsUpdate = true;
    group.add(kineticMesh);
    ownedGeometries.push(kGeo);
    ownedMaterials.push(kMat);
  }

  // 6. Dedicated Borealis thin-ice fracture shader mesh
  let thinIceMaterial: THREE.ShaderMaterial | null = null;
  let thinIceAttr: THREE.BufferAttribute | null = null;
  if (thinIceParts.length > 0) {
    const mergedIce = mergeStaticGeometries(thinIceParts);
    for (const p of thinIceParts) p.dispose();
    thinIceAttr = mergedIce.getAttribute('aCueState') as THREE.BufferAttribute;
    thinIceMaterial = new THREE.ShaderMaterial({
      vertexShader: THIN_ICE_VERT,
      fragmentShader: THIN_ICE_FRAG,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uMaxEmissive: { value: maxEmissive },
      },
    });
    const iceMesh = new THREE.Mesh(mergedIce, thinIceMaterial);
    iceMesh.name = 'world_interactables_thin_ice';
    group.add(iceMesh);
    ownedGeometries.push(mergedIce);
    ownedMaterials.push(thinIceMaterial);
  }

  const drawableCounts = countSceneDrawables(group);
  const drawableCount = drawableCounts.meshes + drawableCounts.instancedMeshes;

  // Preallocated zero-GC scratch objects for update()
  const scratchMat = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3();
  const scratchEuler = new THREE.Euler();

  let disposed = false;

  const update = (
    simTime: number,
    playerPos?: { x: number; y: number; z: number } | null,
    activeInteractableId?: string | null,
    activeGrappleAnchorId?: string | null,
    windDirXZ?: { x: number; z: number } | null
  ): void => {
    if (disposed) return;
    const t = Number.isFinite(simTime) ? simTime : 0;

    if (emissiveMaterial) {
      setUniformIfChanged(emissiveMaterial.uniforms.uTime, t);
    }
    if (grappleCueMaterial) {
      setUniformIfChanged(grappleCueMaterial.uniforms.uTime, t);
    }
    if (beaconMaterial) {
      setUniformIfChanged(beaconMaterial.uniforms.uTime, t);
    }
    if (thinIceMaterial) {
      setUniformIfChanged(thinIceMaterial.uniforms.uTime, t);
    }

    // Update emissive per-item cue states in place.
    if (emissiveCueAttr) {
      const arr = emissiveCueAttr.array as Float32Array;
      let dirty = false;
      for (let s = 0; s < emissiveSpans.length; s++) {
        const span = emissiveSpans[s];
        const it = registry.items[span.itemIndex];
        const prog = clamp(it.progress, 0, 1);
        const done = it.completed ? 1 : 0;
        const focus = it.id === activeInteractableId || it.id === activeGrappleAnchorId ? 1 : 0;
        const base = span.startVert * 4;
        if (
          Math.abs(arr[base] - prog) > 0.002 ||
          arr[base + 1] !== done ||
          arr[base + 2] !== focus
        ) {
          dirty = true;
          for (let v = 0; v < span.vertCount; v++) {
            const idx = (span.startVert + v) * 4;
            arr[idx] = prog;
            arr[idx + 1] = done;
            arr[idx + 2] = focus;
          }
        }
      }
      if (dirty) emissiveCueAttr.needsUpdate = true;
    }

    // Update grapple reticle intensities based on player distance & focus target.
    if (grappleCueAttr) {
      const arr = grappleCueAttr.array as Float32Array;
      let dirty = false;
      for (let i = 0; i < grappleItems.length; i++) {
        const it = grappleItems[i];
        let power = 0.25;
        if (it.id === activeGrappleAnchorId) {
          power = 1.0;
        } else if (playerPos) {
          const dx = it.anchorPos.x - playerPos.x;
          const dy = it.anchorPos.y - playerPos.y;
          const dz = it.anchorPos.z - playerPos.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const range = Math.max(12, it.grappleRangeM);
          power = dist <= range ? 0.62 : clamp(1.0 - (dist - range) / 70, 0.08, 0.45);
        }
        if (Math.abs(arr[i * 4 + 3] - power) > 0.005) {
          arr[i * 4 + 3] = power;
          dirty = true;
        }
      }
      if (dirty) grappleCueAttr.needsUpdate = true;
    }

    // Update beacon halo visibility/brightness.
    if (beaconAttr) {
      const arr = beaconAttr.array as Float32Array;
      let dirty = false;
      for (let i = 0; i < beaconItems.length; i++) {
        const it = beaconItems[i];
        let strength = it.completed ? 0.14 : 0.72;
        if (it.id === activeInteractableId) strength = 1.0;
        if (!it.active) strength = 0;
        if (Math.abs(arr[i * 4 + 3] - strength) > 0.005) {
          arr[i * 4 + 3] = strength;
          dirty = true;
        }
      }
      if (dirty) beaconAttr.needsUpdate = true;
    }

    // Update kinetic windsock/ring/clapper/anemometer/buoy transforms.
    if (kineticMesh) {
      const wx = windDirXZ ? windDirXZ.x : 0.85;
      const wz = windDirXZ ? windDirXZ.z : 0.52;
      const windYaw = Math.atan2(wx, wz);
      for (let i = 0; i < kinetics.length; i++) {
        const k = kinetics[i];
        scratchPos.set(k.item.pos.x, k.item.pos.y + k.localOffsetY, k.item.pos.z);
        if (k.role === 'windsock') {
          scratchEuler.set(0.08 + Math.sin(t * 5.2 + i) * 0.06, windYaw + Math.sin(t * 3.1 + i) * 0.12, 0);
          scratchScale.set(0.95, 0.95, 1.55);
          scratchPos.x += Math.sin(windYaw) * 0.75;
          scratchPos.z += Math.cos(windYaw) * 0.75;
        } else if (k.role === 'bell') {
          scratchEuler.set(Math.sin(t * 2.1 + i) * 0.18, 0, Math.cos(t * 1.7 + i) * 0.12);
          scratchScale.set(0.45, 0.45, 0.45);
        } else if (k.role === 'anemometer') {
          scratchEuler.set(0, t * 2.8 + i, 0);
          scratchScale.set(1.15 * k.scale, 0.35, 0.35);
        } else if (k.role === 'buoy_flash') {
          const pulse = 0.65 + 0.35 * Math.sin(t * 4.5 + i);
          scratchEuler.set(0, t * 1.2, 0);
          scratchScale.set(k.scale * pulse, k.scale * pulse, k.scale * pulse);
        } else {
          // ring / rotor cue
          scratchEuler.set(Math.PI * 0.5, t * 1.15 + i * 0.7, 0);
          scratchScale.set(k.scale, 0.28, k.scale * 0.36);
        }
        scratchQuat.setFromEuler(scratchEuler);
        scratchMat.compose(scratchPos, scratchQuat, scratchScale);
        kineticMesh.setMatrixAt(i, scratchMat);
      }
      kineticMesh.instanceMatrix.needsUpdate = true;
    }

    // Update thin-ice Voronoi fracture shader states in place.
    if (thinIceAttr) {
      const arr = thinIceAttr.array as Float32Array;
      let dirty = false;
      for (let s = 0; s < thinIceSpans.length; s++) {
        const span = thinIceSpans[s];
        const patchItem = thinIceItems[span.itemIndex];
        thinIceStateById.set(patchItem.id, patchItem.fractureState);
        const load = clamp(patchItem.fractureLoad, 0, 1);
        const code = fractureStateToCode(patchItem.fractureState);
        const stress = patchItem.stressTimer;
        const base = span.startVert * 4;
        if (
          Math.abs(arr[base] - load) > 0.002 ||
          arr[base + 1] !== code ||
          Math.abs(arr[base + 2] - stress) > 0.01
        ) {
          dirty = true;
          for (let v = 0; v < span.vertCount; v++) {
            const idx = (span.startVert + v) * 4;
            arr[idx] = load;
            arr[idx + 1] = code;
            arr[idx + 2] = stress;
          }
        }
      }
      if (dirty) thinIceAttr.needsUpdate = true;
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const geo of ownedGeometries) geo.dispose();
    for (const mat of ownedMaterials) mat.dispose();
    group.clear();
  };

  if (options.disposables) {
    options.disposables.push({ dispose });
  }

  return {
    worldId: registry.worldId,
    group,
    drawableCount,
    itemCount: registry.items.length,
    grappleCueCount: grappleItems.length,
    thinIceCount: thinIceItems.length,
    maxEmissive,
    solidMesh,
    emissiveMaterial,
    grappleCueMaterial,
    beaconMaterial,
    kineticMesh,
    thinIceMaterial,
    update,
    getDrawableCount: () => drawableCount,
    getThinIceFractureState: (id: string) => thinIceStateById.get(id) ?? null,
    isDisposed: () => disposed,
    dispose,
  };
}
