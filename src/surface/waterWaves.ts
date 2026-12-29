import * as THREE from 'three';
import type { Vec3 } from '../sim/math';

export {
  WATER_WAVE_DEPTH_ATTEN_M,
  createEmptyWaterSample,
  getWaterWaveProfile,
  sampleWaterSurface,
  type GerstnerComponent,
  type WaterSurfaceSample,
  type WaterWaveProfile,
} from '../sim/surface/waterWavesData';

const TWO_PI = Math.PI * 2;
const GRAVITY = 9.81;

// Strict bloom safety caps (UnrealBloomPass threshold in worldRenderer.ts is 0.94).
const MAX_SPRAY_CHANNEL = 0.72;
const MAX_SPRAY_LUMA = 0.64;
const DEFAULT_SPRAY_COLOR_HEX = 0xd2e8f0;

export interface WaveSpraySystem {
  mesh: THREE.InstancedMesh;
  emit(pos: Vec3, vel: Vec3, intensity: number, colorHex: number, scaleBoost?: number): void;
  update(dt: number, simTime: number): void;
  dispose(): void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampRange(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smooth01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

const SPRAY_PUFF_VERT = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  varying vec3 vColor;
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;

  void main() {
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(0.62, 0.68, 0.72);
    #endif
    vLocalPos = position;
    vec4 instPos = instanceMatrix * vec4(position, 1.0);
    vec4 mvPos = modelViewMatrix * instPos;
    vViewPos = -mvPos.xyz;
    mat3 worldRot = mat3(modelMatrix) * mat3(instanceMatrix);
    vNormalWorld = normalize(worldRot * normal);
    vNormalView = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SPRAY_PUFF_FRAG = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  varying vec3 vNormalWorld;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec3 vLocalPos;
  uniform vec3 uSunDirWorld;
  uniform vec3 uSunColor;
  uniform float uSimTime;

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  void main() {
    if (vAlpha < 0.01) discard;
    vec3 nView = normalize(vNormalView);
    vec3 vDir = normalize(vViewPos);
    float ndotv = clamp(abs(dot(nView, vDir)), 0.0, 1.0);
    float edgeSoft = pow(ndotv, 1.55);

    // Animated wispy mist breakup inside the puff volume
    float cell = hash31(floor(vLocalPos * 4.5 + vec3(0.0, -uSimTime * 0.9, uSimTime * 0.45)));
    float swirl = 0.5 + 0.5 * sin(vLocalPos.y * 6.0 - uSimTime * 3.2 + vLocalPos.x * 4.5);
    float fluff = mix(0.62, 1.0, 0.55 * swirl + 0.45 * cell);

    // Soft wrap-lit mist shading (cool shadowed underside, sunlit upper crest)
    vec3 nWorld = normalize(vNormalWorld);
    float wrapSun = clamp(dot(nWorld, normalize(uSunDirWorld)) * 0.45 + 0.55, 0.25, 1.0);
    vec3 shade = mix(vec3(0.56, 0.64, 0.70), uSunColor, wrapSun);
    vec3 litCol = vColor * shade;

    // Strict bloom safety cap: keep spray strictly below 0.94 UnrealBloomPass threshold.
    litCol = min(litCol, vec3(0.74, 0.76, 0.78));
    float luma = dot(litCol, vec3(0.2126, 0.7152, 0.0722));
    if (luma > 0.66) {
      litCol *= 0.66 / luma;
    }

    float alpha = clamp(edgeSoft * fluff * vAlpha * 0.62, 0.0, 0.62);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(litCol, alpha);
  }
`;

/**
 * Clamp emitted spray color strictly below bloom blowout thresholds while preserving hue.
 * Writes linear RGB into `out` (length 3 Float32Array at offset `idx3`).
 */
function capLinearColor(color: THREE.Color, out: Float32Array, idx3: number): void {
  let r = Number.isFinite(color.r) ? clamp01(color.r) : 0.58;
  let g = Number.isFinite(color.g) ? clamp01(color.g) : 0.64;
  let b = Number.isFinite(color.b) ? clamp01(color.b) : 0.68;

  const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
  if (maxC > MAX_SPRAY_CHANNEL) {
    const s = MAX_SPRAY_CHANNEL / maxC;
    r *= s;
    g *= s;
    b *= s;
  }

  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luma > MAX_SPRAY_LUMA) {
    const s = MAX_SPRAY_LUMA / luma;
    r *= s;
    g *= s;
    b *= s;
  }

  out[idx3] = r;
  out[idx3 + 1] = g;
  out[idx3 + 2] = b;
}

/**
 * Build a pre-allocated zero-GC instanced whitecap / foil-spray / rooster-tail puff pool.
 * Uses SoA typed arrays and direct matrix/color buffer writes (single draw call, zero runtime GC).
 */
export function buildWaveCrestSpraySystem(maxParticles = 320): WaveSpraySystem {
  const capacity = Number.isFinite(maxParticles)
    ? Math.max(16, Math.min(4096, Math.floor(maxParticles)))
    : 320;

  const active = new Uint8Array(capacity);
  const age = new Float32Array(capacity);
  const maxAge = new Float32Array(capacity);
  const posX = new Float32Array(capacity);
  const posY = new Float32Array(capacity);
  const posZ = new Float32Array(capacity);
  const velX = new Float32Array(capacity);
  const velY = new Float32Array(capacity);
  const velZ = new Float32Array(capacity);
  const baseScale = new Float32Array(capacity);
  const growRate = new Float32Array(capacity);
  const spinAngle = new Float32Array(capacity);
  const spinRate = new Float32Array(capacity);
  const dragRate = new Float32Array(capacity);
  const intensityArr = new Float32Array(capacity);
  const colR = new Float32Array(capacity);
  const colG = new Float32Array(capacity);
  const colB = new Float32Array(capacity);

  const alphaArray = new Float32Array(capacity);
  const colorBuffer = new Float32Array(capacity * 3);

  const geometry = new THREE.SphereGeometry(1.0, 8, 6);
  const alphaAttr = new THREE.InstancedBufferAttribute(alphaArray, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aAlpha', alphaAttr);

  const material = new THREE.ShaderMaterial({
    vertexShader: SPRAY_PUFF_VERT,
    fragmentShader: SPRAY_PUFF_FRAG,
    uniforms: {
      uSunDirWorld: { value: new THREE.Vector3(0.32, 0.76, -0.56).normalize() },
      // Softened daylight tint already kept below bloom threshold
      uSunColor: { value: new THREE.Color(0.76, 0.75, 0.72) },
      uSimTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const instanceColorAttr = new THREE.InstancedBufferAttribute(colorBuffer, 3);
  instanceColorAttr.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = instanceColorAttr;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.count = 0;
  mesh.visible = false;

  const scratchColor = new THREE.Color();
  const scratchRgb = new Float32Array(3);
  const matArray = mesh.instanceMatrix.array as Float32Array;
  const colArray = instanceColorAttr.array as Float32Array;

  let writeCursor = 0;
  let emitCounter = 0;
  let disposed = false;

  function emit(pos: Vec3, vel: Vec3, intensity: number, colorHex: number, scaleBoost = 1): void {
    if (disposed) return;
    if (!Number.isFinite(intensity) || intensity <= 0.01) return;
    if (
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Number.isFinite(pos.z) ||
      !Number.isFinite(vel.x) ||
      !Number.isFinite(vel.y) ||
      !Number.isFinite(vel.z)
    ) {
      return;
    }

    const slot = writeCursor;
    writeCursor = (writeCursor + 1) % capacity;
    emitCounter = (emitCounter + 1) | 0;

    // Deterministic lightweight per-particle variance (zero Math.random allocations/overhead)
    const hash = Math.sin(emitCounter * 12.9898 + pos.x * 0.17 + pos.z * 0.23) * 43758.5453;
    const jitter = hash - Math.floor(hash); // [0, 1)
    const clampedIntensity = clamp01(intensity);
    const boost = Number.isFinite(scaleBoost) ? Math.min(2.5, Math.max(0.5, scaleBoost)) : 1.0;

    active[slot] = 1;
    age[slot] = 0;
    maxAge[slot] = 0.42 + clampedIntensity * 0.58 + jitter * 0.26;
    posX[slot] = pos.x;
    posY[slot] = pos.y;
    posZ[slot] = pos.z;
    velX[slot] = vel.x;
    velY[slot] = vel.y;
    velZ[slot] = vel.z;
    baseScale[slot] = (0.07 + clampedIntensity * 0.08 + jitter * 0.04) * boost;
    growRate[slot] = (0.45 + clampedIntensity * 0.35 + jitter * 0.15) * (0.8 + 0.2 * boost);
    spinAngle[slot] = jitter * TWO_PI;
    spinRate[slot] = (jitter - 0.5) * 4.2;
    dragRate[slot] = 1.35 + jitter * 0.75;
    intensityArr[slot] = clampedIntensity;

    const hexInt = Number.isFinite(colorHex) ? Math.floor(colorHex) & 0xffffff : DEFAULT_SPRAY_COLOR_HEX;
    scratchColor.setHex(hexInt);
    capLinearColor(scratchColor, scratchRgb, 0);
    colR[slot] = scratchRgb[0];
    colG[slot] = scratchRgb[1];
    colB[slot] = scratchRgb[2];
  }

  function update(dt: number, simTime: number): void {
    if (disposed) return;
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const safeTime = Number.isFinite(simTime) ? simTime : 0;
    const wrappedTime = safeTime % 1024;
    material.uniforms.uSimTime.value = wrappedTime < 0 ? wrappedTime + 1024 : wrappedTime;

    let drawIdx = 0;
    const gravY = -GRAVITY * 0.78;

    for (let i = 0; i < capacity; i++) {
      if (active[i] === 0) continue;

      const nextAge = age[i] + safeDt;
      const life = maxAge[i];
      if (nextAge >= life) {
        active[i] = 0;
        continue;
      }
      age[i] = nextAge;

      // Integrate ballistic arc with aerodynamic mist drag
      const damp = Math.exp(-dragRate[i] * safeDt);
      const vx = velX[i] * damp;
      const vy = (velY[i] + gravY * safeDt) * damp;
      const vz = velZ[i] * damp;
      velX[i] = vx;
      velY[i] = vy;
      velZ[i] = vz;

      const px = posX[i] + vx * safeDt;
      const py = posY[i] + vy * safeDt;
      const pz = posZ[i] + vz * safeDt;
      posX[i] = px;
      posY[i] = py;
      posZ[i] = pz;

      const spin = spinAngle[i] + spinRate[i] * safeDt;
      spinAngle[i] = spin;

      const lifeFrac = nextAge / life;
      const fadeIn = smooth01(0.0, 0.14, lifeFrac);
      const fadeOut = 1.0 - smooth01(0.42, 1.0, lifeFrac);
      const alpha = fadeIn * fadeOut * intensityArr[i] * 0.72;
      if (alpha < 0.005) continue;

      const scaleLat = Math.min(0.35, baseScale[i] * (1.0 + growRate[i] * lifeFrac));
      const speed = Math.hypot(vx, vy, vz);
      const stretch = clampRange(1.0 + speed * 0.045 * (1.0 - lifeFrac * 0.6), 1.0, 1.65);
      const scaleFwd = Math.min(0.35, scaleLat * stretch);

      // Build column-major TRS matrix directly (zero Object3D / Matrix4 allocations)
      let fx = 0;
      let fy = 1;
      let fz = 0;
      if (speed > 0.05) {
        fx = vx / speed;
        fy = vy / speed;
        fz = vz / speed;
      } else {
        fx = Math.cos(spin);
        fy = 0;
        fz = Math.sin(spin);
      }

      // Orthonormal right = normalize(cross(refUp, fwd))
      let rx = 0;
      let ry = 0;
      let rz = 0;
      if (Math.abs(fy) < 0.92) {
        // cross((0,1,0), fwd) = (fz, 0, -fx)
        const rLen = Math.hypot(fz, fx) || 1;
        rx = fz / rLen;
        ry = 0;
        rz = -fx / rLen;
      } else {
        // cross((1,0,0), fwd) = (0, -fz, fy)
        const rLen = Math.hypot(fz, fy) || 1;
        rx = 0;
        ry = -fz / rLen;
        rz = fy / rLen;
      }
      // Orthonormal up = cross(fwd, right)
      const ux = fy * rz - fz * ry;
      const uy = fz * rx - fx * rz;
      const uz = fx * ry - fy * rx;

      const mIdx = drawIdx * 16;
      matArray[mIdx] = rx * scaleLat;
      matArray[mIdx + 1] = ry * scaleLat;
      matArray[mIdx + 2] = rz * scaleLat;
      matArray[mIdx + 3] = 0;

      matArray[mIdx + 4] = ux * scaleLat;
      matArray[mIdx + 5] = uy * scaleLat;
      matArray[mIdx + 6] = uz * scaleLat;
      matArray[mIdx + 7] = 0;

      matArray[mIdx + 8] = fx * scaleFwd;
      matArray[mIdx + 9] = fy * scaleFwd;
      matArray[mIdx + 10] = fz * scaleFwd;
      matArray[mIdx + 11] = 0;

      matArray[mIdx + 12] = px;
      matArray[mIdx + 13] = py;
      matArray[mIdx + 14] = pz;
      matArray[mIdx + 15] = 1;

      const cIdx = drawIdx * 3;
      colArray[cIdx] = colR[i];
      colArray[cIdx + 1] = colG[i];
      colArray[cIdx + 2] = colB[i];

      alphaArray[drawIdx] = alpha;
      drawIdx++;
    }

    mesh.count = drawIdx;
    mesh.visible = drawIdx > 0;
    if (drawIdx > 0) {
      mesh.instanceMatrix.needsUpdate = true;
      instanceColorAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    mesh.count = 0;
    mesh.visible = false;
    geometry.dispose();
    material.dispose();
    mesh.dispose();
  }

  return {
    mesh,
    emit,
    update,
    dispose,
  };
}
