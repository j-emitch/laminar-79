/**
 * Cohesive Three.js renderer for Item 3 living-sky atmospheric phenomena:
 *  1. Sculpted Multi-Tiered Lenticular Cap Clouds hovering in standing lee-wave crests above
 *     prominent mountain ridges.
 *  2. Circling Soaring Raptors / Seabirds / Macaws / Kestrels banking and spiralling upward
 *     strictly inside live FlowField thermal updraft cores.
 *  3. Swirling Golden Desert Dust Whorls rising inside arid-desert / desert-biome thermals.
 *  4. Thermal-Capped Cumulus Turrets crowning moist convective thermal columns.
 *
 * Strictly zero per-frame heap allocations and zero GLSL ES reserved words.
 */

import * as THREE from 'three';
import type {
  LenticularCloudDef,
  LivingThermalCueDef,
  ThermalBirdKind,
} from '../sim/atmosphereDynamics';
import { clamp } from '../sim/math';
import type { ClimateConfig } from '../sim/types';

const LENTICULAR_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;

  void main() {
    vLocalPos = position;
    vec4 instPos = instanceMatrix * vec4(position, 1.0);
    vec4 worldPos = modelMatrix * instPos;
    vWorldPos = worldPos.xyz;
    vec4 mvPos = viewMatrix * worldPos;
    vViewPos = -mvPos.xyz;
    // Correct normal transform for strongly oblate lenticular lenses
    vec3 sx = vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]);
    vec3 sy = vec3(instanceMatrix[1][0], instanceMatrix[1][1], instanceMatrix[1][2]);
    vec3 sz = vec3(instanceMatrix[2][0], instanceMatrix[2][1], instanceMatrix[2][2]);
    vec3 invScale = vec3(
      1.0 / max(0.001, dot(sx, sx)),
      1.0 / max(0.001, dot(sy, sy)),
      1.0 / max(0.001, dot(sz, sz))
    );
    vec3 nWorld = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * (normal * invScale)));
    vNormalWorld = nWorld;
    vNormalView = normalize(normalMatrix * (mat3(instanceMatrix) * (normal * invScale)));
    gl_Position = projectionMatrix * mvPos;
  }
`;

const LENTICULAR_FRAG = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  uniform float uTime;
  uniform vec3 uSunDirWorld;
  uniform vec3 uSunColor;
  uniform vec3 uHazeColor;
  uniform float uOpacity;

  float lentHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float lentNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = lentHash(i);
    float b = lentHash(i + vec2(1.0, 0.0));
    float c = lentHash(i + vec2(0.0, 1.0));
    float d = lentHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float lentFbm2(vec2 p) {
    float v = 0.56 * lentNoise2(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + vec2(7.3, -4.1);
    v += 0.29 * lentNoise2(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + vec2(-5.2, 9.7);
    v += 0.15 * lentNoise2(p);
    return v;
  }

  void main() {
    vec3 nW = normalize(vNormalWorld);
    vec3 nV = normalize(vNormalView);
    vec3 vDir = normalize(vViewPos);
    vec3 sDir = normalize(uSunDirWorld);
    vec3 viewRayWorld = normalize(vWorldPos - cameraPosition);

    // Soft 2D fBm wind-swept wisps feathering both radial skirt and vertical deck/crest
    vec2 flowUv = vLocalPos.xz * 2.35 + vWorldPos.xz * 0.0022 + vec2(-uTime * 0.025, uTime * 0.011);
    float wispMacro = lentFbm2(flowUv);
    float wispFine = lentNoise2(flowUv * 2.7 + vec2(vLocalPos.y * 1.9, -uTime * 0.018));
    float wisp = mix(wispMacro, wispFine, 0.35);

    float radialDist = length(vLocalPos.xz) + (wisp - 0.5) * 0.28;
    float radialFade = 1.0 - smoothstep(0.16, 0.94, radialDist);
    float vertFade =
      smoothstep(-0.88, -0.16, vLocalPos.y + (wisp - 0.5) * 0.14) *
      (1.0 - smoothstep(0.40, 0.96, vLocalPos.y + (wispFine - 0.5) * 0.12));

    float viewSoft = pow(clamp(abs(dot(nV, vDir)), 0.0, 1.0), 1.85);
    float band = 0.78 + 0.22 * sin(vLocalPos.z * 7.2 - uTime * 0.42 + wispMacro * 2.8);

    // Gentle sky sun-scatter & cool condensation under-shadow blending smoothly into horizon haze
    float ndotl = dot(nW, sDir);
    float topLit = smoothstep(-0.46, 0.78, ndotl + vLocalPos.y * 0.34 + (wisp - 0.5) * 0.24);
    float forwardScatter = pow(clamp(dot(viewRayWorld, sDir), 0.0, 1.0), 4.0) * 0.32;
    float edgeSilver = pow(1.0 - clamp(abs(dot(nV, vDir)), 0.0, 1.0), 2.2) * clamp(dot(viewRayWorld, sDir) * 0.5 + 0.5, 0.0, 1.0);

    vec3 shadowCol = mix(uHazeColor * 0.80, vec3(0.56, 0.67, 0.82), 0.46);
    vec3 crestCol = mix(vec3(0.92, 0.93, 0.94), uSunColor * 0.94, 0.46);
    vec3 col = mix(shadowCol, crestCol, topLit) + uSunColor * (forwardScatter + edgeSilver * 0.18);
    // Dissolve feathered outer wisps seamlessly into sky haze to eliminate dark disk rims
    col = mix(uHazeColor, col, clamp(0.45 + 0.55 * radialFade, 0.0, 1.0));
    col = min(col, vec3(0.94));

    float feather = radialFade * radialFade * vertFade * viewSoft;
    float alpha = clamp(feather * (0.58 + 0.42 * wisp) * band * uOpacity * 0.82, 0.0, 0.62);
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const DUST_WHORL_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  uniform float uTime;

  void main() {
    vUv = uv;
    // Apply physical meter-scale helical sway in WORLD space (tapering to 0 at ground base uv.y = 0)
    // so mesh radius scaling never amplifies lateral displacement off the thermal core!
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    float swayAmp = uv.y * (1.2 + uv.y * 3.8);
    worldPos.x += sin(uv.y * 5.2 - uTime * 1.7) * swayAmp;
    worldPos.z += cos(uv.y * 4.4 - uTime * 1.35) * swayAmp;
    vec4 mvPos = viewMatrix * worldPos;
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const DUST_WHORL_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  uniform float uTime;
  uniform vec3 uDustColor;
  uniform vec3 uSunColor;

  void main() {
    // Rising helical sand-ribbons twisting rapidly upward around the vortex core (d(vUv.y)/dt > 0!)
    float angle = vUv.x * 6.2831853;
    float helixA = sin(angle * 3.0 - vUv.y * 16.0 + uTime * 4.2) * 0.5 + 0.5;
    float helixB = sin(angle * 5.0 - vUv.y * 22.0 + uTime * 6.1) * 0.5 + 0.5;
    float strand = mix(helixA, helixB, 0.42);

    float vertEnv = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
    vec3 nV = normalize(vNormalView);
    vec3 vDir = normalize(vViewPos);
    float rimSoft = pow(clamp(abs(dot(nV, vDir)), 0.0, 1.0), 0.72);

    float alpha = clamp(vertEnv * rimSoft * (0.28 + 0.72 * strand) * 0.46, 0.0, 0.52);
    if (alpha < 0.01) discard;
    vec3 col = mix(uDustColor * 0.85, uDustColor * uSunColor * 1.18, 0.5 + 0.5 * strand);
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const CUMULUS_CAP_VERT = /* glsl */ `
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;

  void main() {
    vLocalPos = position;
    vec4 instPos = instanceMatrix * vec4(position, 1.0);
    vec4 mvPos = modelViewMatrix * instPos;
    vViewPos = -mvPos.xyz;
    vec3 sx = vec3(instanceMatrix[0][0], instanceMatrix[0][1], instanceMatrix[0][2]);
    vec3 sy = vec3(instanceMatrix[1][0], instanceMatrix[1][1], instanceMatrix[1][2]);
    vec3 sz = vec3(instanceMatrix[2][0], instanceMatrix[2][1], instanceMatrix[2][2]);
    vec3 invScale = vec3(
      1.0 / max(0.001, dot(sx, sx)),
      1.0 / max(0.001, dot(sy, sy)),
      1.0 / max(0.001, dot(sz, sz))
    );
    vec3 nWorld = normalize(mat3(instanceMatrix) * (normal * invScale));
    vNormalWorld = nWorld;
    vNormalView = normalize(normalMatrix * nWorld);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const CUMULUS_CAP_FRAG = /* glsl */ `
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  uniform vec3 uSunDirWorld;
  uniform vec3 uSunColor;
  uniform vec3 uHazeColor;

  float capHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float capNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = capHash(i);
    float b = capHash(i + vec2(1.0, 0.0));
    float c = capHash(i + vec2(0.0, 1.0));
    float d = capHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float capFbm2(vec2 p) {
    float v = 0.56 * capNoise2(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + vec2(5.1, -3.7);
    v += 0.29 * capNoise2(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + vec2(-4.2, 8.3);
    v += 0.15 * capNoise2(p);
    return v;
  }

  void main() {
    vec3 nW = normalize(vNormalWorld);
    vec3 nV = normalize(vNormalView);
    vec3 vDir = normalize(vViewPos);
    float ndotv = clamp(abs(dot(nV, vDir)), 0.0, 1.0);
    float edgeSoft = pow(ndotv, 2.25);
    float wispMacro = capFbm2(vLocalPos.xz * 1.9 + vec2(vLocalPos.y * 1.1, -vLocalPos.y * 0.7));
    float wispDetail = capNoise2(vLocalPos.xz * 4.1 + vec2(-vLocalPos.y * 1.6, vLocalPos.y * 1.3));
    float wisp = mix(wispMacro, wispDetail, 0.34);
    float bottomFade = smoothstep(-0.85, -0.10, vLocalPos.y + (wisp - 0.5) * 0.22);
    float wispMask = smoothstep(0.18, 0.72, ndotv * (0.58 + 0.62 * wisp));
    float sunWrap = clamp(dot(nW, normalize(uSunDirWorld)) * 0.5 + 0.54 + (wisp - 0.5) * 0.16, 0.20, 1.0);

    vec3 baseShadow = mix(uHazeColor * 0.84, vec3(0.66, 0.73, 0.82), 0.44);
    vec3 litCol = mix(baseShadow, mix(vec3(0.92, 0.93, 0.94), uSunColor * 0.94, 0.40), sunWrap);
    litCol = mix(uHazeColor, litCol, 0.42 + 0.58 * edgeSoft);
    litCol = min(litCol, vec3(0.94));
    float alpha = clamp(edgeSoft * bottomFade * wispMask * 0.44, 0.0, 0.52);
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(litCol, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface SoaringBirdSlot {
  cx: number;
  cz: number;
  baseY: number;
  topY: number;
  orbitRadius: number;
  angularSpeed: number;
  phase: number;
  climbPhase: number;
  climbRate: number;
  flapPhase: number;
  wingSpanScale: number;
  bankSign: number;
}

/**
 * Builds a clean, low-poly soaring raptor / seabird geometry with swept dihedral wings,
 * sleek body, and fanned tail so circling birds read unmistakably at 60–450 m distance.
 */
function buildSoaringBirdGeometry(): THREE.BufferGeometry {
  // Coordinates: -Z forward (beak), +Z tail, +/-X wingspan, +Y dorsal
  const verts = new Float32Array([
    // Left inner wing (root -> mid-wing)
    0.0, 0.0, -0.55,
    -1.15, 0.18, -0.08,
    0.0, 0.0, 0.45,
    // Left outer wing (mid-wing -> swept tip)
    -1.15, 0.18, -0.08,
    -2.25, 0.06, 0.34,
    0.0, 0.0, 0.45,
    // Right inner wing
    0.0, 0.0, -0.55,
    0.0, 0.0, 0.45,
    1.15, 0.18, -0.08,
    // Right outer wing
    1.15, 0.18, -0.08,
    0.0, 0.0, 0.45,
    2.25, 0.06, 0.34,
    // Forward beak & torso keel
    0.0, 0.04, -0.95,
    -0.22, -0.08, 0.15,
    0.22, -0.08, 0.15,
    // Fanned soaring tail
    0.0, 0.0, 0.35,
    -0.46, 0.02, 1.05,
    0.46, 0.02, 1.05,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

function birdColorRgb(kind: ThermalBirdKind, tint: number, out: THREE.Color): void {
  if (kind === 'seabird') {
    out.setRGB(0.92 + tint * 0.06, 0.94 + tint * 0.05, 0.97);
  } else if (kind === 'macaw') {
    if (tint < 0.5) {
      out.setRGB(0.92, 0.24 + tint * 0.2, 0.14);
    } else {
      out.setRGB(0.16, 0.68, 0.38 + (tint - 0.5) * 0.4);
    }
  } else if (kind === 'kestrel') {
    out.setRGB(0.58 + tint * 0.16, 0.36 + tint * 0.12, 0.18 + tint * 0.08);
  } else {
    // Alpine golden eagle silhouette (high contrast against bright snow/sky!)
    out.setRGB(0.2 + tint * 0.1, 0.14 + tint * 0.08, 0.09 + tint * 0.05);
  }
}

export class SkyPhenomenaSystem {
  public readonly root = new THREE.Group();

  // Shared immutable base geometries (reused across encounter rebuilds)
  private readonly lensSphereGeo = new THREE.SphereGeometry(1.0, 14, 8);
  private readonly puffSphereGeo = new THREE.SphereGeometry(1.0, 8, 6);
  private readonly birdGeo = buildSoaringBirdGeometry();
  private readonly dustConeGeo = new THREE.CylinderGeometry(1.35, 0.32, 1.0, 18, 10, true);

  // Per-encounter dynamic meshes & materials (disposed cleanly on rebuild/dispose)
  private lenticularMesh: THREE.InstancedMesh | null = null;
  private lenticularMat: THREE.ShaderMaterial | null = null;
  private birdMesh: THREE.InstancedMesh | null = null;
  private birdMat: THREE.MeshLambertMaterial | null = null;
  private birdSlots: SoaringBirdSlot[] = [];
  private dustWhorlMeshes: THREE.Mesh[] = [];
  private dustWhorlMat: THREE.ShaderMaterial | null = null;
  private cumulusCapMesh: THREE.InstancedMesh | null = null;
  private cumulusCapMat: THREE.ShaderMaterial | null = null;

  // Pre-allocated scratch objects (zero per-frame heap allocations!)
  private readonly scratchDummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();

  constructor() {
    this.root.name = 'SkyPhenomenaSystem';
    // Shift dust cone origin to its base (y in [0, 1]) so scaling Y grows strictly upward from floor
    this.dustConeGeo.translate(0, 0.5, 0);
  }

  public rebuild(
    lenticulars: readonly LenticularCloudDef[],
    thermalCues: readonly LivingThermalCueDef[],
    climate: ClimateConfig
  ): void {
    this.clearEncounterObjects();

    const sunDir = new THREE.Vector3(climate.sunDir.x, climate.sunDir.y, climate.sunDir.z).normalize();
    const sunColor = new THREE.Color(climate.sunColorHex);
    const hazeColor = new THREE.Color(climate.hazeColorHex);

    // 1. Sculpted Multi-Tiered Lenticular Cap Clouds (single InstancedMesh draw call!)
    let totalLenses = 0;
    for (const lc of lenticulars) totalLenses += lc.layers;
    if (totalLenses > 0) {
      this.lenticularMat = new THREE.ShaderMaterial({
        vertexShader: LENTICULAR_VERT,
        fragmentShader: LENTICULAR_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uSunDirWorld: { value: sunDir.clone() },
          uSunColor: { value: sunColor.clone() },
          uHazeColor: { value: hazeColor.clone() },
          uOpacity: { value: clamp(0.42 + climate.cloudDensity * 0.34, 0.38, 0.74) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      });
      this.lenticularMesh = new THREE.InstancedMesh(
        this.lensSphereGeo,
        this.lenticularMat,
        totalLenses
      );
      this.lenticularMesh.frustumCulled = false;
      // Render after background volumetric cumulus strata (renderOrder 3..5) so cap clouds
      // above ridges feather smoothly in front instead of getting cut by distant cloud passes.
      this.lenticularMesh.renderOrder = 6;

      let idx = 0;
      for (const lc of lenticulars) {
        for (let layer = 0; layer < lc.layers; layer++) {
          const frac = layer / Math.max(1, lc.layers - 1);
          const scaleShrink = 1.0 - frac * 0.30;
          const yOff = layer * (lc.thickness * 0.46);
          this.scratchDummy.position.set(lc.x, lc.y + yOff, lc.z);
          this.scratchDummy.rotation.set(0, lc.yawRad + layer * 0.08, 0);
          this.scratchDummy.scale.set(
            lc.radiusX * scaleShrink,
            lc.thickness * (0.68 - frac * 0.14),
            lc.radiusZ * scaleShrink
          );
          this.scratchDummy.updateMatrix();
          this.lenticularMesh.setMatrixAt(idx++, this.scratchDummy.matrix);
        }
      }
      this.lenticularMesh.instanceMatrix.needsUpdate = true;
      this.root.add(this.lenticularMesh);
    }

    // 2. Circling Soaring Raptors / Seabirds / Macaws / Kestrels inside live thermals!
    let totalBirds = 0;
    for (const cue of thermalCues) totalBirds += cue.birdCount;
    if (totalBirds > 0) {
      this.birdMat = new THREE.MeshLambertMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
      });
      this.birdMesh = new THREE.InstancedMesh(this.birdGeo, this.birdMat, totalBirds);
      this.birdMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.birdMesh.frustumCulled = false;

      let bIdx = 0;
      let rng = 79313 >>> 0;
      const rand = (): number => {
        rng = (rng * 1664525 + 1013904223) >>> 0;
        return rng / 4294967296;
      };

      for (const cue of thermalCues) {
        const dirSign = rand() > 0.5 ? 1 : -1;
        for (let b = 0; b < cue.birdCount; b++) {
          const orbitRadius = clamp(cue.radius * (0.28 + rand() * 0.52), 14, 72);
          const speedMs = 15 + rand() * 8;
          const angularSpeed = (speedMs / orbitRadius) * dirSign;
          this.birdSlots.push({
            cx: cue.x,
            cz: cue.z,
            baseY: cue.baseY + 12,
            topY: Math.max(cue.baseY + 60, cue.topY - 12),
            orbitRadius,
            angularSpeed,
            phase: (b / cue.birdCount) * Math.PI * 2 + rand() * 0.9,
            climbPhase: rand(),
            climbRate: clamp((cue.peakUpdraft * 0.45) / Math.max(40, cue.topY - cue.baseY), 0.015, 0.065),
            flapPhase: rand() * Math.PI * 2,
            wingSpanScale: 1.05 + rand() * 0.55,
            bankSign: dirSign,
          });
          birdColorRgb(cue.birdKind, rand(), this.scratchColor);
          this.birdMesh.setColorAt(bIdx, this.scratchColor);
          bIdx++;
        }
      }
      if (this.birdMesh.instanceColor) {
        this.birdMesh.instanceColor.needsUpdate = true;
      }
      this.root.add(this.birdMesh);
    }

    // 3. Swirling Golden Desert Dust Whorls rising inside arid-desert thermals
    const dustCues = thermalCues.filter((c) => c.hasDustWhorl);
    if (dustCues.length > 0) {
      this.dustWhorlMat = new THREE.ShaderMaterial({
        vertexShader: DUST_WHORL_VERT,
        fragmentShader: DUST_WHORL_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uDustColor: { value: new THREE.Color(0xe0b272) },
          uSunColor: { value: sunColor.clone() },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
      });

      for (const cue of dustCues) {
        const mesh = new THREE.Mesh(this.dustConeGeo, this.dustWhorlMat);
        const whorlHeight = clamp((cue.topY - cue.baseY) * 0.72, 95, 290);
        const whorlRadius = clamp(cue.radius * 0.24, 10, 26);
        mesh.position.set(cue.x, cue.baseY - 4, cue.z);
        mesh.scale.set(whorlRadius, whorlHeight, whorlRadius);
        mesh.frustumCulled = false;
        mesh.renderOrder = 2;
        this.dustWhorlMeshes.push(mesh);
        this.root.add(mesh);
      }
    }

    // 4. Thermal-Capped Cumulus Turrets crowning moist convective thermal columns
    const capCues = thermalCues.filter((c) => c.hasCumulusCap);
    const puffsPerCap = 5;
    if (capCues.length > 0) {
      this.cumulusCapMat = new THREE.ShaderMaterial({
        vertexShader: CUMULUS_CAP_VERT,
        fragmentShader: CUMULUS_CAP_FRAG,
        uniforms: {
          uSunDirWorld: { value: sunDir.clone() },
          uSunColor: { value: sunColor.clone() },
          uHazeColor: { value: hazeColor.clone() },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
      });
      this.cumulusCapMesh = new THREE.InstancedMesh(
        this.puffSphereGeo,
        this.cumulusCapMat,
        capCues.length * puffsPerCap
      );
      this.cumulusCapMesh.frustumCulled = false;
      this.cumulusCapMesh.renderOrder = 1;

      // Deterministic 5-lobe cauliflower cumulus turret profile centered on thermal topY
      const lobeOffsets: ReadonlyArray<readonly [number, number, number, number, number]> = [
        [0.0, 0.38, 0.0, 0.62, 0.46], // Tall central convective crown
        [-0.45, 0.02, 0.2, 0.54, 0.34],
        [0.46, 0.04, -0.16, 0.52, 0.34],
        [0.14, 0.0, 0.44, 0.48, 0.32],
        [-0.18, -0.02, -0.42, 0.48, 0.32],
      ];

      let pIdx = 0;
      for (const cue of capCues) {
        const capR = clamp(cue.radius * 0.92, 42, 96);
        const capBaseY = cue.topY + 12;
        for (let k = 0; k < puffsPerCap; k++) {
          const [ox, oy, oz, sx, sy] = lobeOffsets[k];
          this.scratchDummy.position.set(
            cue.x + ox * capR,
            capBaseY + oy * capR * 0.65,
            cue.z + oz * capR
          );
          this.scratchDummy.rotation.set(0, k * 1.1, 0);
          this.scratchDummy.scale.set(capR * sx, capR * sy, capR * sx);
          this.scratchDummy.updateMatrix();
          this.cumulusCapMesh.setMatrixAt(pIdx++, this.scratchDummy.matrix);
        }
      }
      this.cumulusCapMesh.instanceMatrix.needsUpdate = true;
      this.root.add(this.cumulusCapMesh);
    }
  }

  /**
   * Advances animated lenticular wave shimmer, swirling dust whorls, and spiralling soaring
   * birds strictly with zero heap allocations!
   */
  public update(simTime: number): void {
    const t = Number.isFinite(simTime) ? Math.max(0, simTime) : 0;

    if (this.lenticularMat) {
      this.lenticularMat.uniforms.uTime.value = t;
    }
    if (this.dustWhorlMat) {
      this.dustWhorlMat.uniforms.uTime.value = t;
    }

    if (this.birdMesh && this.birdSlots.length > 0) {
      for (let i = 0; i < this.birdSlots.length; i++) {
        const b = this.birdSlots[i];
        const ang = b.phase + t * b.angularSpeed;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const bx = b.cx + cosA * b.orbitRadius;
        const bz = b.cz + sinA * b.orbitRadius;

        // Smooth sawtooth climb inside the thermal column with gentle top-out glide descent
        const cycle = (b.climbPhase + t * b.climbRate) % 1.0;
        const hFrac = cycle < 0.84 ? cycle / 0.84 : 1.0 - (cycle - 0.84) / 0.16;
        const by = b.baseY + (b.topY - b.baseY) * hFrac;

        // Tangent heading along circular orbit (bird mesh nose points along -Z)
        const tx = -sinA * b.angularSpeed;
        const tz = cosA * b.angularSpeed;
        const yaw = Math.atan2(-tx, -tz);
        // Bank cleanly inward toward thermal center (right-handed YXZ: -Z roll banks starboard wing down!)
        const bankRad = -b.bankSign * 0.42;
        const pitchRad = cycle < 0.84 ? 0.08 : -0.14;
        // Occasional gentle wingbeat modulation via vertical Y scale
        const flap = 1.0 + Math.sin(t * 4.5 + b.flapPhase) * 0.22;

        this.scratchDummy.position.set(bx, by, bz);
        this.scratchDummy.rotation.set(pitchRad, yaw, bankRad, 'YXZ');
        this.scratchDummy.scale.set(b.wingSpanScale, b.wingSpanScale * flap, b.wingSpanScale);
        this.scratchDummy.updateMatrix();
        this.birdMesh.setMatrixAt(i, this.scratchDummy.matrix);
      }
      this.birdMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.clearEncounterObjects();
    this.lensSphereGeo.dispose();
    this.puffSphereGeo.dispose();
    this.birdGeo.dispose();
    this.dustConeGeo.dispose();
  }

  private clearEncounterObjects(): void {
    if (this.lenticularMesh) {
      this.root.remove(this.lenticularMesh);
      this.lenticularMesh.dispose();
      this.lenticularMesh = null;
    }
    if (this.lenticularMat) {
      this.lenticularMat.dispose();
      this.lenticularMat = null;
    }
    if (this.birdMesh) {
      this.root.remove(this.birdMesh);
      this.birdMesh.dispose();
      this.birdMesh = null;
    }
    if (this.birdMat) {
      this.birdMat.dispose();
      this.birdMat = null;
    }
    this.birdSlots.length = 0;

    for (const m of this.dustWhorlMeshes) {
      this.root.remove(m);
    }
    this.dustWhorlMeshes.length = 0;
    if (this.dustWhorlMat) {
      this.dustWhorlMat.dispose();
      this.dustWhorlMat = null;
    }
    if (this.cumulusCapMesh) {
      this.root.remove(this.cumulusCapMesh);
      this.cumulusCapMesh.dispose();
      this.cumulusCapMesh = null;
    }
    if (this.cumulusCapMat) {
      this.cumulusCapMat.dispose();
      this.cumulusCapMat = null;
    }
  }
}
