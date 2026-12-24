import { TRIM_TAP, trimReach } from './trimReach';
import { jetValve } from './jetValve';
import { crewSwitch, crewSwitchAvailable } from './formationScope';
import { instruments } from './flightInstruments';
import * as THREE from 'three';
import { assertNever } from '../sim/craftSpecs';
import { clamp } from '../sim/math';
import type { AircraftState, SimSignals } from '../sim/types';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import { getCockpitPbrMaps, type CockpitPbrLibrary } from './pbrTextures';

let cachedHasCanvas2d = false;

function getSafePbrMaps(): CockpitPbrLibrary | null {
  if (cachedHasCanvas2d) {
    return getCockpitPbrMaps();
  }
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const probe = document.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d')) {
    return null;
  }
  cachedHasCanvas2d = true;
  return getCockpitPbrMaps();
}

interface RigidSkinnedPart {
  geo: THREE.BufferGeometry;
  localMatrix: THREE.Matrix4;
  bone: THREE.Bone;
  boneIndex: number;
  color?: THREE.Color;
}

/** Merge multiple rigid bone-attached geometries into a single Three.js SkinnedMesh (1 draw call). */
function buildRigidSkinnedMesh(
  parts: readonly RigidSkinnedPart[],
  material: THREE.Material,
  skeleton: THREE.Skeleton,
  castShadow: boolean,
  receiveShadow: boolean,
  useVertexColors = false
): THREE.SkinnedMesh {
  const prepared: Array<{
    pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    norm: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
    index: THREE.BufferAttribute | null;
    triCount: number;
    boneIndex: number;
    color?: THREE.Color;
    tempGeo: THREE.BufferGeometry;
  }> = [];

  let totalTris = 0;
  const bakeMat = new THREE.Matrix4();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const g = p.geo.clone();
    bakeMat.multiplyMatrices(p.bone.matrixWorld, p.localMatrix);
    g.applyMatrix4(bakeMat);
    const pos = g.getAttribute('position');
    const index = g.index;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    totalTris += triCount;
    prepared.push({
      pos,
      norm: g.getAttribute('normal') ?? null,
      uv: g.getAttribute('uv') ?? null,
      index,
      triCount,
      boneIndex: p.boneIndex,
      color: p.color,
      tempGeo: g,
    });
  }

  const outVerts = totalTris * 3;
  const outPos = new Float32Array(outVerts * 3);
  const outNorm = new Float32Array(outVerts * 3);
  const outUv = new Float32Array(outVerts * 2);
  const outCol = useVertexColors ? new Float32Array(outVerts * 3) : null;
  const outSkinIdx = new Uint16Array(outVerts * 4);
  const outSkinWgt = new Float32Array(outVerts * 4);

  let v = 0;
  for (let i = 0; i < prepared.length; i++) {
    const { pos, norm, uv, index, triCount, boneIndex, color, tempGeo } = prepared[i];
    const cr = color?.r ?? 1;
    const cg = color?.g ?? 1;
    const cb = color?.b ?? 1;
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const src = index ? index.getX(t * 3 + k) : t * 3 + k;
        const p3 = v * 3;
        outPos[p3] = pos.getX(src);
        outPos[p3 + 1] = pos.getY(src);
        outPos[p3 + 2] = pos.getZ(src);
        if (norm) {
          outNorm[p3] = norm.getX(src);
          outNorm[p3 + 1] = norm.getY(src);
          outNorm[p3 + 2] = norm.getZ(src);
        } else {
          outNorm[p3 + 1] = 1;
        }
        if (outCol) {
          outCol[p3] = cr;
          outCol[p3 + 1] = cg;
          outCol[p3 + 2] = cb;
        }
        if (uv) {
          const u2 = v * 2;
          outUv[u2] = uv.getX(src);
          outUv[u2 + 1] = uv.getY(src);
        }
        const s4 = v * 4;
        outSkinIdx[s4] = boneIndex;
        outSkinWgt[s4] = 1;
        v++;
      }
    }
    tempGeo.dispose();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  if (outCol) geo.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(outSkinIdx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(outSkinWgt, 4));
  geo.computeBoundingSphere();

  const mesh = new THREE.SkinnedMesh(geo, material);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  mesh.frustumCulled = false;
  mesh.bind(skeleton, new THREE.Matrix4());
  return mesh;
}

export interface HandPoseTargets {
  leftPos: THREE.Vector3;
  leftRot: THREE.Euler;
  leftGrip: number; // 0 = open hover (T3 gyro orb), 1 = tight grip (T1 yoke/throttle)
  rightPos: THREE.Vector3;
  rightRot: THREE.Euler;
  rightGrip: number;
  /** Optional cockpit-local position of the pitch-trim wheel / trim control for left-hand reach & flick. */
  leftTrimTargetPos?: THREE.Vector3;
  /** Optional cockpit-local hand orientation while flicking the trim control. */
  leftTrimTargetRot?: THREE.Euler;
  /** Optional explicit right-thumb trigger depress (0..1); defaults from craft.controls.fireHeld. */
  rightThumbFire?: number;
}

interface FingerRig {
  proxPivot: THREE.Bone;
  distPivot: THREE.Bone;
  baseSpreadY: number;
  flexBias: number;
}

interface ArmRig {
  side: -1 | 1;
  slot: 0 | 1;
  shoulder: THREE.Vector3;
  poleHint: THREE.Vector3;
  handGroup: THREE.Group;
  knuckleLeds: THREE.Mesh[];
  knuckleBaseXs: Float32Array;
  fingers: FingerRig[]; // [0=index, 1=middle, 2=ring, 3=pinky]
  thumbBasePivot: THREE.Bone;
  thumbDistPivot: THREE.Bone;
  watchInst?: THREE.InstancedMesh; // 3 rows x 4 segments = 12 LEDs in 1 draw call
}

const UPPER_LEN = 0.34;
const LOWER_LEN = 0.34;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

// Hard cockpit-local ceiling keeping gloves/knuckles/rig strictly inside the lower third (zero FPM occlusion)
const HAND_MAX_Y_LOCAL = -0.155;

// Segmented 1979 wristwatch bar count per row (3 rows x 4 segments = 12 LEDs)
const WATCH_SEGMENTS = 4;

/**
 * Merge eligible opaque static MeshStandardMaterial descendants inside `root`
 * sharing identical maps, finish bucket, and shadow/render flags by baking each
 * material's linear albedo into a `color` vertex attribute.
 * Preserves protected nodes, SkinnedMeshes, InstancedMeshes, emissive accents,
 * transparent materials, and canvas placards verbatim.
 */
function mergeStaticPilotByVertexColor(
  root: THREE.Object3D,
  protectedObjects: ReadonlySet<THREE.Object3D>,
  protectedMats: ReadonlySet<THREE.Material>
): void {
  root.updateMatrixWorld(true);
  const rootDet = root.matrixWorld.determinant();
  if (!Number.isFinite(rootDet) || Math.abs(rootDet) < 1e-12) return;
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();

  interface Bucket {
    repMat: THREE.MeshStandardMaterial;
    castShadow: boolean;
    receiveShadow: boolean;
    renderOrder: number;
    visible: boolean;
    meshes: THREE.Mesh[];
    relMats: THREE.Matrix4[];
    dets: number[];
  }
  const buckets = new Map<string, Bucket>();

  const walk = (obj: THREE.Object3D, parentVis: boolean): void => {
    if (obj !== root && protectedObjects.has(obj)) return;
    const vis = obj === root ? true : parentVis && obj.visible;
    if (
      obj !== root &&
      (obj as THREE.Mesh).isMesh &&
      !(obj as THREE.InstancedMesh).isInstancedMesh &&
      !(obj as THREE.SkinnedMesh).isSkinnedMesh
    ) {
      const m = obj as THREE.Mesh;
      if (
        !Array.isArray(m.material) &&
        m.material instanceof THREE.MeshStandardMaterial &&
        !protectedMats.has(m.material) &&
        !m.material.transparent &&
        !m.material.emissiveMap &&
        !(m.material.map && m.material.color.getHex() === 0xffffff) &&
        m.children.length === 0 &&
        m.geometry.getAttribute('position')
      ) {
        const mat = m.material;
        const matteBucket = mat.roughness >= 0.8 ? 1 : 0;
        const metalBucket = Math.round(clamp(mat.metalness, 0, 1) * 4);
        const eHex = mat.emissive.getHex();
        const key = [
          mat.map?.uuid ?? '',
          mat.normalMap?.uuid ?? '',
          mat.roughnessMap?.uuid ?? '',
          mat.bumpMap?.uuid ?? '',
          eHex === 0 || mat.emissiveIntensity <= 0.05 ? 0 : eHex,
          eHex === 0 || mat.emissiveIntensity <= 0.05 ? 0 : mat.emissiveIntensity.toFixed(2),
          metalBucket,
          matteBucket,
          mat.side,
          m.castShadow ? 1 : 0,
          m.receiveShadow ? 1 : 0,
          m.renderOrder,
          vis ? 1 : 0,
        ].join('|');
        const relMat = new THREE.Matrix4().multiplyMatrices(rootInv, m.matrixWorld);
        const det = relMat.determinant();
        if (Number.isFinite(det) && Math.abs(det) >= 1e-12) {
          let b = buckets.get(key);
          if (!b) {
            b = {
              repMat: mat,
              castShadow: m.castShadow,
              receiveShadow: m.receiveShadow,
              renderOrder: m.renderOrder,
              visible: vis,
              meshes: [],
              relMats: [],
              dets: [],
            };
            buckets.set(key, b);
          }
          if (m.receiveShadow) b.receiveShadow = true;
          b.meshes.push(m);
          b.relMats.push(relMat);
          b.dets.push(det);
        }
      }
    }
    for (let i = 0; i < obj.children.length; i++) {
      walk(obj.children[i], vis);
    }
  };
  walk(root, true);

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    const cols: THREE.Color[] = [];
    let totalVerts = 0;
    let hasNorm = false;
    let hasUv = false;
    let roughSum = 0;
    let metalSum = 0;
    let minEnv = b.repMat.envMapIntensity;
    for (let i = 0; i < b.meshes.length; i++) {
      const mesh = b.meshes[i];
      const mat = mesh.material as THREE.MeshStandardMaterial;
      roughSum += mat.roughness;
      metalSum += mat.metalness;
      minEnv = Math.min(minEnv, mat.envMapIntensity);
      const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      src.applyMatrix4(b.relMats[i]);
      if (b.dets[i] < 0) {
        const pos = src.getAttribute('position');
        const swapAttrs = [pos, src.getAttribute('normal'), src.getAttribute('uv')];
        for (let t = 0; t + 2 < pos.count; t += 3) {
          for (let a = 0; a < swapAttrs.length; a++) {
            const attr = swapAttrs[a];
            if (!attr) continue;
            const arr = attr.array as Float32Array;
            for (let k = 0; k < attr.itemSize; k++) {
              const idx1 = (t + 1) * attr.itemSize + k;
              const idx2 = (t + 2) * attr.itemSize + k;
              const tmp = arr[idx1];
              arr[idx1] = arr[idx2];
              arr[idx2] = tmp;
            }
          }
        }
      }
      const pos = src.getAttribute('position');
      if (src.getAttribute('normal')) hasNorm = true;
      if (src.getAttribute('uv')) hasUv = true;
      totalVerts += pos.count;
      geos.push(src);
      cols.push(mat.color);
    }
    const posOut = new Float32Array(totalVerts * 3);
    const colOut = new Float32Array(totalVerts * 3);
    const normOut = hasNorm ? new Float32Array(totalVerts * 3) : null;
    const uvOut = hasUv ? new Float32Array(totalVerts * 2) : null;
    let offset = 0;
    for (let i = 0; i < geos.length; i++) {
      const g = geos[i];
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      const u = g.getAttribute('uv');
      const c = cols[i];
      for (let v = 0; v < p.count; v++) {
        const o3 = (offset + v) * 3;
        posOut[o3] = p.getX(v);
        posOut[o3 + 1] = p.getY(v);
        posOut[o3 + 2] = p.getZ(v);
        colOut[o3] = c.r;
        colOut[o3 + 1] = c.g;
        colOut[o3 + 2] = c.b;
        if (normOut) {
          if (n) {
            normOut[o3] = n.getX(v);
            normOut[o3 + 1] = n.getY(v);
            normOut[o3 + 2] = n.getZ(v);
          } else {
            normOut[o3 + 1] = 1;
          }
        }
        if (uvOut && u) {
          const o2 = (offset + v) * 2;
          uvOut[o2] = u.getX(v);
          uvOut[o2 + 1] = u.getY(v);
        }
      }
      offset += p.count;
      g.dispose();
    }
    const mergedGeo = new THREE.BufferGeometry();
    mergedGeo.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
    mergedGeo.setAttribute('color', new THREE.BufferAttribute(colOut, 3));
    if (normOut) mergedGeo.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
    if (uvOut) mergedGeo.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));

    const mergedMat = b.repMat.clone();
    mergedMat.color.setHex(0xffffff);
    mergedMat.vertexColors = true;
    mergedMat.roughness = roughSum / b.meshes.length;
    mergedMat.metalness = metalSum / b.meshes.length;
    mergedMat.envMapIntensity = minEnv;
    if (!b.castShadow && mergedMat.emissiveIntensity <= 0.05) {
      mergedMat.emissive.setHex(0x000000);
      mergedMat.emissiveIntensity = 0;
    }

    const mergedMesh = new THREE.Mesh(mergedGeo, mergedMat);
    mergedMesh.castShadow = b.castShadow;
    mergedMesh.receiveShadow = b.receiveShadow;
    mergedMesh.renderOrder = b.renderOrder;
    mergedMesh.visible = b.visible;
    root.add(mergedMesh);

    for (let i = 0; i < b.meshes.length; i++) {
      b.meshes[i].parent?.remove(b.meshes[i]);
    }
  }
}

/**
 * Single Consistent v1 Operator Body Rig:
 * - Articulated cosmic-disco silver-lame flight sleeves & gloves with elbow/forearm/wrist seams
 * - Sculpted collar, retro-1979 stitched shoulder straps, chest harness plate, G-suit bladders,
 *   illuminated chest O2-pressure & G-suit inflation gauge, and lower thigh harness / knee-pads
 * - Craft-specific hand & finger grip postures across all 4 tiers (assertNever exhaustive switch)
 * - Segmented 2-phalanx fingers + 2-segment thumb with physiological breathing, AGSM clench,
 *   post-G-LOC motorSteadiness recovery tremor, and full G-LOC limp-hand release / ALOC re-grab
 * - Beat-synced & flow-chain LED knuckle strips (Cyan/Emerald/Gold/Magenta; gold pulse on chain>=4 or PERFECT)
 * - Upgraded 3x4 segmented 70s LED wristwatch on left cuff (Perfusion, Stamina, Kinetic Chain pulse)
 * - Pure cockpit-local analytic 2-bone IK with zero per-frame allocations and strict lower-third framing
 */
export class EmbodiedPilotRig {
  public readonly group = new THREE.Group();
  private readonly leftArm: ArmRig;
  private readonly rightArm: ArmRig;
  private readonly upperArmInst: THREE.InstancedMesh;
  private readonly forearmInst: THREE.InstancedMesh;
  private readonly foreSeamInst: THREE.InstancedMesh;
  private readonly ledMatL: THREE.MeshStandardMaterial;
  private readonly ledMatR: THREE.MeshStandardMaterial;
  private readonly knuckleMatL: THREE.MeshStandardMaterial;
  private readonly knuckleMatR: THREE.MeshStandardMaterial;
  private readonly watchInstMat: THREE.MeshBasicMaterial;
  private readonly bladderMat: THREE.MeshStandardMaterial;
  private readonly chestLedMat: THREE.MeshStandardMaterial;
  private readonly gSuitBarMat: THREE.MeshStandardMaterial;
  private readonly o2NeedleMat: THREE.MeshStandardMaterial;
  private readonly torsoGroup: THREE.Group;
  private readonly thighGroup: THREE.Group;
  private readonly bladderInst: THREE.InstancedMesh;
  private readonly tmpBladderParentMat4 = new THREE.Matrix4();
  private readonly o2NeedlePivot: THREE.Group;
  private readonly gSuitBarPivot: THREE.Group;
  private readonly gSuitBarMesh: THREE.Mesh;

  // Base neutral material colors cached for zero-alloc lerp tinting
  private readonly gloveBaseColor = new THREE.Color(0x98a6be);
  private readonly agsmKnuckleColor = new THREE.Color(0xf6dfa0);
  private readonly bladderBaseColor = new THREE.Color(0x282638);
  private readonly bladderInflateColor = new THREE.Color(0x4b4764);

  // Shared geometries for both arms
  private readonly upperGeo: THREE.CylinderGeometry;
  private readonly foreGeo: THREE.CylinderGeometry;
  private readonly foreSeamGeo: THREE.TorusGeometry;
  private readonly cuffGeo: THREE.CylinderGeometry;
  private readonly cuffStrapGeo: THREE.TorusGeometry;
  private readonly cuffPipeGeo: THREE.TorusGeometry;
  private readonly wristBellowsGeo: THREE.CylinderGeometry;
  private readonly wristCapGeo: THREE.SphereGeometry;
  private readonly palmGeo: THREE.ExtrudeGeometry;
  private readonly knuckleGuardGeo: THREE.CapsuleGeometry;
  private readonly knuckleDomeGeo: THREE.SphereGeometry;
  private readonly ledBezelGeo: THREE.CylinderGeometry;
  private readonly ledNodeGeo: THREE.SphereGeometry;
  private readonly jointBeadGeo: THREE.SphereGeometry;

  // Smooth tactile actuation & physiology state
  private controls?: AircraftState['controls'];
  private fireBlend = 0;
  private fireKickTimer = 0;
  private lockBlend = 0;
  private trimReachBlend = 0;
  private gStrainSmooth = 0;
  private gripEffort = 0;
  private boostPress = 0;
  private breathPhase = 0;
  private glocSlumpBlend = 0;
  private agsmBlend = 0;
  private tremorSmooth = 0;
  private gSuitInflation = 0.08;
  private o2PressureNorm = 0.96;
  private perfectFlashTimer = 0;
  private disposed = false;
  private readonly localTextures: THREE.Texture[] = [];

  // Zero-allocation scratch math objects & per-tier finger offset buffers
  private readonly tmpLeft = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpLeftRot = new THREE.Euler();
  private readonly tmpRightRot = new THREE.Euler();
  private readonly wrist = new THREE.Vector3();
  private readonly gripPivot = new THREE.Vector3();
  private readonly ikShoulderAdjusted = new THREE.Vector3();
  private readonly ikDiff = new THREE.Vector3();
  private readonly ikDir = new THREE.Vector3();
  private readonly ikPoleVec = new THREE.Vector3();
  private readonly ikPoleAdjusted = new THREE.Vector3();
  private readonly ikBendDir = new THREE.Vector3();
  private readonly ikElbow = new THREE.Vector3();
  private readonly limbMid = new THREE.Vector3();
  private readonly limbDir = new THREE.Vector3();
  private readonly seamPos = new THREE.Vector3();
  private readonly tmpInstMat4 = new THREE.Matrix4();
  private readonly tmpInstPos = new THREE.Vector3();
  private readonly tmpInstQuat = new THREE.Quaternion();
  private readonly tmpInstScale = new THREE.Vector3();
  private readonly tmpWatchCol = new THREE.Color();
  private readonly leftFingerOffsets = new Float32Array(4);
  private readonly rightFingerOffsets = new Float32Array(4);

  constructor() {
    const pbr = getSafePbrMaps();

    // Woven metallic silver-lame retro-70s cosmic flight suit material
    // Disciplined roughness >= 0.50 & envMapIntensity <= 0.42 -> zero white specular bloom blowout!
    const sleeveMat = new THREE.MeshStandardMaterial({
      color: 0x8694ac,
      ...(pbr
        ? {
            map: pbr.silverLameFabric.map,
            roughnessMap: pbr.silverLameFabric.roughnessMap,
            bumpMap: pbr.silverLameFabric.bumpMap,
          }
        : {}),
      bumpScale: 0.0055,
      metalness: 0.42,
      roughness: 0.66,
      envMapIntensity: 0.34,
      emissive: 0x090c16,
      emissiveIntensity: 0.04,
    });
    const gloveMat = new THREE.MeshStandardMaterial({
      color: 0xcbd2de,
      ...(pbr
        ? {
            map: pbr.silverLameFabric.map,
            roughnessMap: pbr.silverLameFabric.roughnessMap,
            bumpMap: pbr.silverLameFabric.bumpMap,
          }
        : {}),
      bumpScale: 0.0044,
      metalness: 0.15,
      roughness: 0.92,
      envMapIntensity: 0.42,
      emissive: 0x405168,
      emissiveIntensity: 0.18,
    });
    // Dedicated MCP knuckle dome materials so AGSM bracing subtly blanches knuckles white-gold tense
    this.knuckleMatL = gloveMat.clone();
    this.knuckleMatR = gloveMat.clone();

    const seamMat = new THREE.MeshStandardMaterial({
      color: 0x222034,
      metalness: 0.36,
      roughness: 0.62,
      envMapIntensity: 0.32,
    });
    // Stitched dark-leather gauntlet cuff, harness straps & knuckle reinforcement leather
    const cuffMat = new THREE.MeshStandardMaterial({
      color: 0x1e1828,
      ...(pbr
        ? {
            map: pbr.stitchedLeather.map,
            roughnessMap: pbr.stitchedLeather.roughnessMap,
            bumpMap: pbr.stitchedLeather.bumpMap,
          }
        : {}),
      bumpScale: 0.0055,
      metalness: 0.12,
      roughness: 0.78,
      envMapIntensity: 0.28,
    });
    const plateMat = new THREE.MeshStandardMaterial({
      color: 0x252834,
      metalness: 0.36,
      roughness: 0.62,
      envMapIntensity: 0.32,
    });
    const pipingMat = new THREE.MeshStandardMaterial({
      color: 0xa99c81,
      metalness: 0.34,
      roughness: 0.74,
      envMapIntensity: 0.4,
    });
    const gripPadMat = new THREE.MeshStandardMaterial({
      color: 0x2c283e,
      ...(pbr
        ? {
            map: pbr.knurledGrip.map,
            roughnessMap: pbr.knurledGrip.roughnessMap,
            bumpMap: pbr.knurledGrip.bumpMap,
          }
        : {}),
      bumpScale: 0.005,
      metalness: 0.2,
      roughness: 0.78,
      envMapIntensity: 0.3,
    });
    const strapStitchMat = new THREE.MeshStandardMaterial({
      color: 0xcab07c,
      metalness: 0.34,
      roughness: 0.62,
      envMapIntensity: 0.32,
    });
    this.bladderMat = new THREE.MeshStandardMaterial({
      color: 0x282638,
      ...(pbr
        ? {
            map: pbr.rubberGasket.map,
            roughnessMap: pbr.rubberGasket.roughnessMap,
            bumpMap: pbr.rubberGasket.bumpMap,
          }
        : {}),
      bumpScale: 0.006,
      metalness: 0.14,
      roughness: 0.68,
      envMapIntensity: 0.28,
      emissive: 0x0b0e18,
      emissiveIntensity: 0.04,
    });

    // Refined non-blooming recessed knuckle indicator LEDs (strictly <= 0.80!)
    this.ledMatL = new THREE.MeshStandardMaterial({
      color: 0x00d8e8,
      emissive: 0x00d8e8,
      emissiveIntensity: 0.64,
      roughness: 0.52,
      metalness: 0.16,
      envMapIntensity: 0.3,
    });
    this.ledMatR = this.ledMatL.clone();
    // Segmented 1979 digital wristwatch material (per-instance RGB tint drives all 3x4 LED segments in 1 draw call)
    this.watchInstMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    });

    // Chest gauge illuminated status, O2 needle & G-suit inflation bar materials
    this.chestLedMat = new THREE.MeshStandardMaterial({
      color: 0x00d8ec,
      emissive: 0x00d8ec,
      emissiveIntensity: 0.68,
      roughness: 0.52,
      metalness: 0.14,
      envMapIntensity: 0.28,
    });
    this.gSuitBarMat = new THREE.MeshStandardMaterial({
      color: 0x38f8b0,
      emissive: 0x38f8b0,
      emissiveIntensity: 0.68,
      roughness: 0.52,
      metalness: 0.12,
      envMapIntensity: 0.26,
    });
    this.o2NeedleMat = new THREE.MeshStandardMaterial({
      color: 0xffd166,
      emissive: 0xffc648,
      emissiveIntensity: 0.74,
      roughness: 0.52,
      metalness: 0.14,
      envMapIntensity: 0.28,
    });

    // Shared sculpted arm/hand geometries
    this.upperGeo = new THREE.CylinderGeometry(0.043, 0.052, 1, 14);
    this.foreGeo = new THREE.CylinderGeometry(0.034, 0.043, 1, 14);
    this.foreSeamGeo = new THREE.TorusGeometry(0.039, 0.0032, 8, 16);
    this.foreSeamGeo.rotateX(Math.PI * 0.5);

    // Flared stitched dark-leather gauntlet cuff (+Y maps to +Z elbow/camera side after rotateX(+PI/2))
    this.cuffGeo = new THREE.CylinderGeometry(0.0445, 0.0385, 0.062, 16);
    this.cuffGeo.rotateX(Math.PI * 0.5);
    this.cuffStrapGeo = new THREE.TorusGeometry(0.0408, 0.0042, 8, 18);
    this.cuffPipeGeo = new THREE.TorusGeometry(0.0445, 0.0024, 6, 18);
    this.wristBellowsGeo = new THREE.CylinderGeometry(0.0378, 0.0335, 0.022, 14);
    this.wristBellowsGeo.rotateX(Math.PI * 0.5);
    this.wristCapGeo = new THREE.SphereGeometry(0.042, 14, 10);

    this.upperArmInst = new THREE.InstancedMesh(this.upperGeo, sleeveMat, 2);
    this.upperArmInst.castShadow = true;
    this.upperArmInst.receiveShadow = true;
    this.upperArmInst.frustumCulled = false;
    this.forearmInst = new THREE.InstancedMesh(this.foreGeo, sleeveMat, 2);
    this.forearmInst.castShadow = true;
    this.forearmInst.receiveShadow = true;
    this.forearmInst.frustumCulled = false;
    const foreSeamMat = seamMat.clone();
    foreSeamMat.color.setHex(0xffffff);
    this.foreSeamInst = new THREE.InstancedMesh(this.foreSeamGeo, foreSeamMat, 6);
    this.foreSeamInst.castShadow = false;
    this.foreSeamInst.frustumCulled = false;
    const seamCol = new THREE.Color(0x222034);
    const pipeCol = new THREE.Color(0xb6a47e);
    this.foreSeamInst.setColorAt(0, seamCol);
    this.foreSeamInst.setColorAt(1, seamCol);
    this.foreSeamInst.setColorAt(2, pipeCol);
    this.foreSeamInst.setColorAt(3, pipeCol);
    this.foreSeamInst.setColorAt(4, seamCol);
    this.foreSeamInst.setColorAt(5, seamCol);
    if (this.foreSeamInst.instanceColor) this.foreSeamInst.instanceColor.needsUpdate = true;
    this.group.add(
      this.upperArmInst,
      this.forearmInst,
      this.foreSeamInst
    );

    // Sculpted beveled rounded-contour palm geometry (replaces boxy prism!)
    const palmShape = new THREE.Shape();
    const pw = 0.031;
    const pl = 0.034;
    const pr = 0.011;
    palmShape.moveTo(-pw + pr, -pl);
    palmShape.lineTo(pw - pr, -pl);
    palmShape.quadraticCurveTo(pw, -pl, pw, -pl + pr);
    palmShape.lineTo(pw, pl - pr);
    palmShape.quadraticCurveTo(pw, pl, pw - pr, pl);
    palmShape.lineTo(-pw + pr, pl);
    palmShape.quadraticCurveTo(-pw, pl, -pw, pl - pr);
    palmShape.lineTo(-pw, -pl + pr);
    palmShape.quadraticCurveTo(-pw, -pl, -pw + pr, -pl);

    this.palmGeo = new THREE.ExtrudeGeometry(palmShape, {
      depth: 0.014,
      bevelEnabled: true,
      bevelThickness: 0.0072,
      bevelSize: 0.0068,
      bevelSegments: 4,
    });
    this.palmGeo.center();
    this.palmGeo.rotateX(Math.PI * 0.5);

    // Rounded leather dorsal knuckle guard bar + anatomical MCP knuckle domes
    this.knuckleGuardGeo = new THREE.CapsuleGeometry(0.0078, 0.056, 6, 12);
    this.knuckleGuardGeo.rotateZ(Math.PI * 0.5);
    this.knuckleDomeGeo = new THREE.SphereGeometry(0.0092, 10, 8);

    // Compact circular recessed knuckle LED bezel & micro jewel lens
    this.ledBezelGeo = new THREE.CylinderGeometry(0.0056, 0.0066, 0.004, 12);
    this.ledNodeGeo = new THREE.SphereGeometry(0.0043, 10, 8);
    this.jointBeadGeo = new THREE.SphereGeometry(0.0066, 9, 8);

    this.leftArm = this.buildArm(
      -1,
      0,
      gloveMat,
      this.knuckleMatL,
      seamMat,
      cuffMat,
      pipingMat,
      gripPadMat,
      this.ledMatL,
      true
    );
    this.rightArm = this.buildArm(
      1,
      1,
      gloveMat,
      this.knuckleMatR,
      seamMat,
      cuffMat,
      pipingMat,
      gripPadMat,
      this.ledMatR,
      false
    );
    gripPadMat.dispose();

    // ---------------------------------------------------------------------------------
    // Lower-frame 3D pilot torso, sculpted collar, chest harness plate, G-suit bladders,
    // stitched shoulder straps & illuminated O2/G-suit chest gauge.
    // Positioned forward/below eye (0, 0.06, 0.08) so at pitch=0° ALL sit off-screen (ndcY < -1.25),
    // and at pitch=-34° (-0.593 rad, FOV=86°) collar, O2/G-suit gauge, bladders & kneeboard
    // all frame cleanly on-screen (ndcY in [-0.80, -0.29], depth > 0.27)!
    // ---------------------------------------------------------------------------------
    this.torsoGroup = new THREE.Group();
    const chestGeo = new THREE.CapsuleGeometry(0.135, 0.16, 8, 16);
    chestGeo.scale(1.18, 1.0, 0.54);
    const chestMesh = new THREE.Mesh(chestGeo, sleeveMat);
    chestMesh.position.set(0, -0.505, -0.102);
    chestMesh.rotation.x = 0.58;
    chestMesh.receiveShadow = true;
    this.torsoGroup.add(chestMesh);

    // Sculpted double-rim pressure-suit collar (dipped coaxially below the O2/G-suit chest plate so it never occludes the gauge at -34°)
    const collarTilt = 0.50;
    const collarMesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.092, 0.02, 10, 22),
      cuffMat
    );
    collarMesh.position.set(0, -0.312, -0.05);
    collarMesh.rotation.x = Math.PI * 0.5 - collarTilt;

    const collarFlange = new THREE.Mesh(
      new THREE.TorusGeometry(0.104, 0.0076, 8, 24),
      pipingMat
    );
    collarFlange.position.set(0, -0.322, -0.055);
    collarFlange.rotation.x = Math.PI * 0.5 - collarTilt;

    const collarLiner = new THREE.Mesh(
      new THREE.CylinderGeometry(0.084, 0.096, 0.036, 18, 1, false),
      seamMat
    );
    collarLiner.position.set(0, -0.332, -0.041);
    collarLiner.rotation.x = -collarTilt;

    const rearCollarBolster = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.024, 0.092, 6, 12),
      cuffMat
    );
    rearCollarBolster.rotation.z = Math.PI * 0.5;
    rearCollarBolster.position.set(0, -0.268, 0.022);
    this.torsoGroup.add(collarMesh, collarFlange, collarLiner, rearCollarBolster);

    // Shoulders & retro-1979 stitched shoulder harness webbing with dual piping & D-rings
    // Tapered deltoid sleeve caps matching the 0.043-0.052m upper-arm cylinder diameter
    const shoulderGeo = new THREE.CapsuleGeometry(0.046, 0.058, 8, 12);
    shoulderGeo.scale(0.96, 1.0, 0.86);
    const epauletteGeo = new THREE.CapsuleGeometry(0.011, 0.058, 6, 10);
    epauletteGeo.rotateZ(Math.PI * 0.5);
    const strapGeo = new THREE.BoxGeometry(0.046, 0.24, 0.015);
    const stitchPipeGeo = new THREE.BoxGeometry(0.0045, 0.23, 0.0175);
    const dRingGeo = new THREE.TorusGeometry(0.014, 0.0032, 6, 14);
    const adjusterGeo = new THREE.BoxGeometry(0.052, 0.018, 0.0175);
    const bladderGeo = new THREE.CapsuleGeometry(0.038, 0.105, 6, 12);
    bladderGeo.scale(1.04, 1.0, 0.45);

    const chestBladders: THREE.Matrix4[] = [];
    for (const side of [-1, 1] as const) {
      const shoulderPad = new THREE.Mesh(shoulderGeo, sleeveMat);
      shoulderPad.position.set(side * 0.268, -0.302, -0.028);
      shoulderPad.rotation.set(0.08, 0, -side * 0.44);
      shoulderPad.receiveShadow = true;
      this.torsoGroup.add(shoulderPad);

      const epaulette = new THREE.Mesh(epauletteGeo, cuffMat);
      epaulette.position.set(side * 0.244, -0.268, -0.03);
      epaulette.rotation.set(0.2, 0, -side * 0.28);
      epaulette.scale.set(1, 0.45, 1);
      this.torsoGroup.add(epaulette);

      const strapGroup = new THREE.Group();
      strapGroup.position.set(side * 0.104, -0.352, -0.145);
      strapGroup.rotation.set(0.58, -side * 0.12, -side * 0.21);

      const strap = new THREE.Mesh(strapGeo, cuffMat);
      const stitchL = new THREE.Mesh(stitchPipeGeo, strapStitchMat);
      stitchL.position.x = -0.018;
      const stitchR = new THREE.Mesh(stitchPipeGeo, strapStitchMat);
      stitchR.position.x = 0.018;
      const adjuster = new THREE.Mesh(adjusterGeo, pipingMat);
      adjuster.position.set(0, 0.052, 0);
      const dRing = new THREE.Mesh(dRingGeo, pipingMat);
      dRing.position.set(side * 0.012, 0.084, -0.008);
      dRing.rotation.x = 0.45;
      strapGroup.add(strap, stitchL, stitchR, adjuster, dRing);
      this.torsoGroup.add(strapGroup);

      // Bilateral G-suit chest inflation bladders flanking sternum on upper anterior chest
      this.tmpInstPos.set(side * 0.112, -0.398, -0.168);
      this.tmpInstQuat.setFromEuler(this.tmpLeftRot.set(0.58, -side * 0.14, -side * 0.08));
      this.tmpInstScale.set(1, 0.88, 1);
      this.tmpInstMat4.compose(this.tmpInstPos, this.tmpInstQuat, this.tmpInstScale);
      chestBladders.push(this.tmpInstMat4.clone());
    }
    this.bladderInst = new THREE.InstancedMesh(bladderGeo, this.bladderMat, 4);
    this.bladderInst.receiveShadow = true;
    this.bladderInst.frustumCulled = false;
    this.bladderInst.setMatrixAt(0, chestBladders[0]);
    this.bladderInst.setMatrixAt(1, chestBladders[1]);
    this.group.add(this.bladderInst);

    // Ribbed pneumatic O2 & G-suit supply hose curving cleanly from lowered collar flange to chest plate side edge
    const hoseCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.078, -0.334, -0.102),
      new THREE.Vector3(0.104, -0.334, -0.142),
      new THREE.Vector3(0.094, -0.318, -0.172),
      new THREE.Vector3(0.072, -0.312, -0.178),
    ]);
    const hoseMesh = new THREE.Mesh(
      new THREE.TubeGeometry(hoseCurve, 14, 0.0082, 8, false),
      seamMat
    );
    const hoseClampA = new THREE.Mesh(new THREE.TorusGeometry(0.0095, 0.0022, 6, 12), pipingMat);
    hoseClampA.position.set(0.078, -0.334, -0.102);
    hoseClampA.rotation.x = 0.6;
    const hoseClampB = new THREE.Mesh(new THREE.TorusGeometry(0.0095, 0.0022, 6, 12), pipingMat);
    hoseClampB.position.set(0.072, -0.312, -0.178);
    hoseClampB.rotation.y = Math.PI * 0.5;
    this.torsoGroup.add(hoseMesh, hoseClampA, hoseClampB);

    // Sculpted chest harness plate & quick-release buckle angled squarely toward eye (0, 0.06, 0.08)
    const chestPlateGroup = new THREE.Group();
    chestPlateGroup.position.set(0, -0.342, -0.18);
    chestPlateGroup.rotation.x = 0.72; // +Y normal tilts squarely toward pilot eye on -34° downward look!

    const chestPlateMount = new THREE.Group();
    chestPlateMount.position.set(0, 0.022, -0.028);
    chestPlateGroup.add(chestPlateMount);

    const plateBody = new THREE.Mesh(new THREE.BoxGeometry(0.148, 0.022, 0.092), plateMat);
    plateBody.receiveShadow = true;
    const plateRimL = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.025, 0.096), pipingMat);
    plateRimL.position.x = -0.071;
    const plateRimR = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.025, 0.096), pipingMat);
    plateRimR.position.x = 0.071;
    const plateBezelBack = new THREE.Mesh(new THREE.BoxGeometry(0.152, 0.024, 0.008), seamMat);
    plateBezelBack.position.z = 0.044;
    const plateBezelFront = new THREE.Mesh(new THREE.BoxGeometry(0.152, 0.024, 0.008), seamMat);
    plateBezelFront.position.z = -0.044;
    chestPlateMount.add(plateBody, plateRimL, plateRimR, plateBezelBack, plateBezelFront);

    // Corner brass rivets on chest harness plate
    const rivetGeo = new THREE.CylinderGeometry(0.0032, 0.0032, 0.004, 8);
    for (const rx of [-0.058, 0.058] as const) {
      for (const rz of [-0.032, 0.032] as const) {
        const rivet = new THREE.Mesh(rivetGeo, pipingMat);
        rivet.position.set(rx, 0.012, rz);
        chestPlateMount.add(rivet);
      }
    }

    // Illuminated chest O2-pressure & G-suit inflation gauge face (zero-alloc procedural dial)
    const gaugeTex = createChestGaugeTexture();
    const gaugeFaceMat = new THREE.MeshStandardMaterial({
      color: gaugeTex ? 0xffffff : 0x101822,
      ...(gaugeTex ? { map: gaugeTex, emissiveMap: gaugeTex } : {}),
      emissive: gaugeTex ? 0x9cecff : 0x143040,
      emissiveIntensity: gaugeTex ? 0.56 : 0.25,
      roughness: 0.54,
      metalness: 0.12,
      envMapIntensity: 0.24,
    });
    const gaugeFace = new THREE.Mesh(new THREE.PlaneGeometry(0.096, 0.06), gaugeFaceMat);
    gaugeFace.rotation.x = -Math.PI * 0.5;
    gaugeFace.position.set(-0.004, 0.0118, -0.002);
    chestPlateMount.add(gaugeFace);

    // Circular bezel lip around O2 pressure dial on the left half of the chest gauge
    const o2Bezel = new THREE.Mesh(new THREE.TorusGeometry(0.0192, 0.0022, 6, 20), pipingMat);
    o2Bezel.rotation.x = Math.PI * 0.5;
    o2Bezel.position.set(-0.022, 0.0126, 0.00025);
    chestPlateMount.add(o2Bezel);

    // Moving O2 pressure needle (rotates around +Y; -Z is 12 o'clock)
    this.o2NeedlePivot = new THREE.Group();
    this.o2NeedlePivot.position.set(-0.022, 0.014, 0.00025);
    const o2Needle = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.0018, 0.016), this.o2NeedleMat);
    o2Needle.position.set(0, 0, -0.0068);
    const o2Cap = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0032, 0.003, 10), pipingMat);
    o2Cap.position.set(-0.022, 0.014, 0.00025);
    this.o2NeedlePivot.add(o2Needle);
    chestPlateMount.add(this.o2NeedlePivot, o2Cap);

    // Physical illuminated G-suit inflation bar slot on right half of the chest gauge
    const gBarSlot = new THREE.Mesh(new THREE.BoxGeometry(0.0108, 0.0015, 0.0385), seamMat);
    gBarSlot.position.set(0.02375, 0.0122, 0.001);
    this.gSuitBarPivot = new THREE.Group();
    this.gSuitBarPivot.position.set(0.02375, 0.0136, 0.01975);
    this.gSuitBarMesh = new THREE.Mesh(new THREE.BoxGeometry(0.0082, 0.0026, 0.0375), this.gSuitBarMat);
    this.gSuitBarMesh.position.set(0, 0, -0.01875);
    this.gSuitBarPivot.add(this.gSuitBarMesh);
    chestPlateMount.add(gBarSlot, this.gSuitBarPivot);

    // Micro status jewel (cyan nominal / gold AGSM+G-suit / emerald flow / magenta G-LOC+low O2)
    const statusBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.0068, 0.003, 10), seamMat);
    statusBezel.position.set(0.052, 0.0122, -0.018);
    const statusLed = new THREE.Mesh(new THREE.SphereGeometry(0.0042, 8, 8), this.chestLedMat);
    statusLed.scale.set(1, 0.58, 1);
    statusLed.position.set(0.052, 0.0138, -0.018);
    chestPlateMount.add(statusBezel, statusLed);

    this.torsoGroup.add(chestPlateGroup);

    // Quick-release central waist/chest harness buckle positioned cleanly beneath chest plate
    const chestBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.052, 0.022), pipingMat);
    chestBuckle.position.set(0, -0.422, -0.205);
    chestBuckle.rotation.x = 0.58;
    const buckleInset = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.034, 0.026), seamMat);
    buckleInset.position.copy(chestBuckle.position);
    buckleInset.rotation.copy(chestBuckle.rotation);
    this.torsoGroup.add(chestBuckle, buckleInset);

    this.group.add(this.torsoGroup);

    // ---------------------------------------------------------------------------------
    // Lower thigh harness / G-suit leg bladders / sculpted knee-pad framing
    // Positioned cleanly below cockpit bolsters (y <= -0.42) and framed brightly at -34° pitch!
    // ---------------------------------------------------------------------------------
    this.thighGroup = new THREE.Group();
    const thighGeo = new THREE.CapsuleGeometry(0.07, 0.22, 8, 14);
    thighGeo.rotateX(Math.PI * 0.5);
    thighGeo.scale(1.06, 0.86, 1.0);
    const thighStrapGeo = new THREE.TorusGeometry(0.069, 0.0082, 8, 18);
    thighStrapGeo.scale(1.08, 0.9, 1.0);
    const kneePadGeo = new THREE.SphereGeometry(0.052, 12, 10);
    kneePadGeo.scale(1.02, 0.72, 1.15);

    const thighBladders: THREE.Matrix4[] = [];
    for (const side of [-1, 1] as const) {
      const txBase = side * 0.142;
      const thigh = new THREE.Mesh(thighGeo, sleeveMat);
      thigh.position.set(txBase, -0.502, -0.295);
      thigh.rotation.set(0.06, -side * 0.08, 0);
      thigh.receiveShadow = true;
      this.thighGroup.add(thigh);

      // Bilateral stitched thigh harness straps + brushed brass D-buckle
      const strapRear = new THREE.Mesh(thighStrapGeo, cuffMat);
      strapRear.position.set(txBase * 0.96, -0.496, -0.235);
      strapRear.rotation.set(0.06, -side * 0.08, 0);
      const strapFront = new THREE.Mesh(thighStrapGeo, cuffMat);
      strapFront.position.set(txBase * 1.03, -0.506, -0.345);
      strapFront.rotation.set(0.06, -side * 0.08, 0);
      const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.008, 0.02), cuffMat);
      buckle.position.set(txBase * 0.96, -0.436, -0.235);
      this.thighGroup.add(strapRear, strapFront, buckle);

      // G-suit thigh inflation bladder pad resting along top of each thigh
      this.tmpInstPos.set(txBase, -0.456, -0.29);
      this.tmpInstQuat.setFromEuler(this.tmpLeftRot.set(0.06 + Math.PI * 0.5, -side * 0.08, 0));
      this.tmpInstScale.set(0.96, 1.12, 1);
      this.tmpInstMat4.compose(this.tmpInstPos, this.tmpInstQuat, this.tmpInstScale);
      thighBladders.push(this.tmpInstMat4.clone());

      // Sculpted dark-leather armored knee-pad capping distal thigh
      const kneePad = new THREE.Mesh(kneePadGeo, cuffMat);
      kneePad.position.set(txBase * 1.06, -0.488, -0.4);
      kneePad.rotation.set(0.22, -side * 0.08, 0);
      this.thighGroup.add(kneePad);
    }
    this.bladderInst.setMatrixAt(2, thighBladders[0]);
    this.bladderInst.setMatrixAt(3, thighBladders[1]);
    this.bladderInst.instanceMatrix.needsUpdate = true;

    // Slim retro-1979 left knee-board chart frame (angled gently upward for crisp legibility at -34°)
    const kneeBoardGroup = new THREE.Group();
    kneeBoardGroup.position.set(-0.142, -0.432, -0.285);
    kneeBoardGroup.rotation.set(0.28, 0.08, 0.1);
    const kbPlate = new THREE.Mesh(new THREE.BoxGeometry(0.084, 0.008, 0.106), cuffMat);
    const kbClip = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.008, 0.012), cuffMat);
    kbClip.position.set(0, 0.006, -0.044);
    const kbTex = createKneeboardTexture();
    const kbMat = new THREE.MeshStandardMaterial({
      color: kbTex ? 0xeaf4f2 : 0x162426,
      ...(kbTex ? { map: kbTex, emissiveMap: kbTex } : {}),
      emissive: kbTex ? 0x22685e : 0x0b2420,
      emissiveIntensity: kbTex ? 0.28 : 0.12,
      roughness: 0.72,
      metalness: 0.06,
      envMapIntensity: 0.2,
    });
    const kbCard = new THREE.Mesh(new THREE.PlaneGeometry(0.072, 0.092), kbMat);
    kbCard.rotation.x = -Math.PI * 0.5;
    kbCard.position.set(0, 0.0046, 0.003);
    kneeBoardGroup.add(kbPlate, kbClip, kbCard);
    this.thighGroup.add(kneeBoardGroup);

    this.group.add(this.thighGroup);

    // Batch static pilot-rig subtrees while preserving all animated bladders, gauges, collar, fingers, thumbs, knuckle LEDs & watch LEDs.
    const pilotDynamicMats = new Set<THREE.Material>([
      this.bladderMat,
      this.knuckleMatL,
      this.knuckleMatR,
      this.ledMatL,
      this.ledMatR,
      this.chestLedMat,
      this.gSuitBarMat,
      this.o2NeedleMat,
    ]);
    const torsoProtected = new Set<THREE.Object3D>([
      collarMesh,
      this.o2NeedlePivot,
      this.gSuitBarPivot,
    ]);
    batchStaticSubtree(this.torsoGroup, { protectedObjects: torsoProtected });
    mergeStaticPilotByVertexColor(this.torsoGroup, torsoProtected, pilotDynamicMats);

    const thighProtected = new Set<THREE.Object3D>();
    batchStaticSubtree(this.thighGroup, { protectedObjects: thighProtected });
    mergeStaticPilotByVertexColor(this.thighGroup, thighProtected, pilotDynamicMats);

    const sharedArmGeos = new Set<THREE.BufferGeometry>([
      this.upperGeo,
      this.foreGeo,
      this.foreSeamGeo,
      this.cuffGeo,
      this.cuffStrapGeo,
      this.cuffPipeGeo,
      this.wristBellowsGeo,
      this.wristCapGeo,
      this.palmGeo,
      this.knuckleGuardGeo,
      this.knuckleDomeGeo,
      this.ledBezelGeo,
      this.ledNodeGeo,
      this.jointBeadGeo,
    ]);
    const buildHandProtected = (arm: ArmRig): Set<THREE.Object3D> => {
      const s = new Set<THREE.Object3D>();
      for (const f of arm.fingers) s.add(f.proxPivot);
      s.add(arm.thumbBasePivot);
      for (const led of arm.knuckleLeds) s.add(led);
      if (arm.watchInst) s.add(arm.watchInst);
      return s;
    };
    const leftHandProtected = buildHandProtected(this.leftArm);
    batchStaticSubtree(this.leftArm.handGroup, {
      protectedObjects: leftHandProtected,
      sharedCacheGeometries: sharedArmGeos,
    });
    mergeStaticPilotByVertexColor(this.leftArm.handGroup, leftHandProtected, pilotDynamicMats);
    const rightHandProtected = buildHandProtected(this.rightArm);
    batchStaticSubtree(this.rightArm.handGroup, {
      protectedObjects: rightHandProtected,
      sharedCacheGeometries: new Set<THREE.BufferGeometry>([this.jointBeadGeo, this.ledNodeGeo]),
    });
    mergeStaticPilotByVertexColor(this.rightArm.handGroup, rightHandProtected, pilotDynamicMats);
  }

  private buildArm(
    side: -1 | 1,
    slot: 0 | 1,
    gloveMat: THREE.Material,
    knuckleMat: THREE.Material,
    seamMat: THREE.Material,
    cuffMat: THREE.Material,
    pipingMat: THREE.Material,
    gripPadMat: THREE.Material,
    ledMat: THREE.Material,
    hasWatch: boolean
  ): ArmRig {
    const handGroup = new THREE.Group();

    // Wrist articulation bellows + rounded inner collar cap sealing cuff mouth around the incoming forearm
    const wristBellows = new THREE.Mesh(this.wristBellowsGeo, seamMat);
    wristBellows.position.set(0, 0, 0.017);
    const wristCap = new THREE.Mesh(this.wristCapGeo, seamMat);
    wristCap.position.set(0, 0, 0.072);
    wristCap.scale.set(1, 1, 0.42);
    handGroup.add(wristBellows, wristCap);

    const cuff = new THREE.Mesh(this.cuffGeo, cuffMat);
    cuff.position.set(0, 0, 0.052);
    cuff.receiveShadow = true;
    handGroup.add(cuff);

    const cuffStrap = new THREE.Mesh(this.cuffStrapGeo, cuffMat);
    cuffStrap.position.set(0, 0, 0.033);
    cuffStrap.receiveShadow = true;
    const cuffBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.007, 0.014), pipingMat);
    cuffBuckle.position.set(side * 0.014, 0.042, 0.033);
    cuffBuckle.rotation.z = -side * 0.25;
    handGroup.add(cuffStrap, cuffBuckle);

    const pipeFront = new THREE.Mesh(this.cuffPipeGeo, pipingMat);
    pipeFront.position.set(0, 0, 0.024);
    pipeFront.scale.setScalar(0.89);
    // The pressure band remains visible even when the yoke hides the fingertips.
    const pipeBackMat = new THREE.MeshStandardMaterial({
      color: 0x00d8e8,
      metalness: 0.36,
      roughness: 0.62,
      envMapIntensity: 0.3,
    });
    const pipeBack = new THREE.Mesh(this.cuffPipeGeo, pipeBackMat);
    pipeBack.position.set(0, 0, 0.081);
    handGroup.add(pipeFront, pipeBack);

    // Upgraded 1979 3x4 Segmented LED Digital Wristwatch on left cuff
    // Row 0: Cerebral Perfusion | Row 1: AGSM Stamina | Row 2: Kinetic Chain Pulse
    let watchInst: THREE.InstancedMesh | undefined;
    if (side === -1 && hasWatch) {
      const watchCase = new THREE.Mesh(
        new THREE.BoxGeometry(0.036, 0.011, 0.043),
        new THREE.MeshStandardMaterial({
          color: 0x57586b,
          metalness: 0.3,
          roughness: 0.78,
          envMapIntensity: 0.3,
        })
      );
      watchCase.position.set(0.011, 0.042, 0.052);
      handGroup.add(watchCase);

      const bezelL = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.0028, 0.035), pipingMat);
      bezelL.position.set(-0.0032, 0.0485, 0.052);
      const bezelR = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.0028, 0.035), pipingMat);
      bezelR.position.set(0.0252, 0.0485, 0.052);
      const bezelF = new THREE.Mesh(new THREE.BoxGeometry(0.0306, 0.0028, 0.0022), pipingMat);
      bezelF.position.set(0.011, 0.0485, 0.0355);
      const bezelB = new THREE.Mesh(new THREE.BoxGeometry(0.0306, 0.0028, 0.0022), pipingMat);
      bezelB.position.set(0.011, 0.0485, 0.0685);
      handGroup.add(bezelL, bezelR, bezelF, bezelB);

      const watchFace = new THREE.Mesh(
        new THREE.BoxGeometry(0.027, 0.003, 0.032),
        new THREE.MeshStandardMaterial({ color: 0x1a0508, metalness: 0.04, roughness: 0.9, envMapIntensity: 0.14 })
      );
      watchFace.position.set(0.011, 0.048, 0.052);
      handGroup.add(watchFace);

      const segGeo = new THREE.BoxGeometry(0.0042, 0.0024, 0.0052);
      watchInst = new THREE.InstancedMesh(segGeo, this.watchInstMat, 3 * WATCH_SEGMENTS);
      const segPitchX = 0.0055;
      const segStartX = 0.011 - ((WATCH_SEGMENTS - 1) * segPitchX) * 0.5;
      const rowHexes = [0x00d6e6, 0x38e8a6, 0xe63535];
      const mat4 = new THREE.Matrix4();
      const col = new THREE.Color();
      for (let r = 0; r < 3; r++) {
        const rz = 0.042 + r * 0.01;
        col.setHex(rowHexes[r]).multiplyScalar(0.7);
        for (let s = 0; s < WATCH_SEGMENTS; s++) {
          const idx = r * WATCH_SEGMENTS + s;
          mat4.makeTranslation(segStartX + s * segPitchX, 0.0499, rz);
          watchInst.setMatrixAt(idx, mat4);
          watchInst.setColorAt(idx, col);
        }
      }
      watchInst.instanceMatrix.needsUpdate = true;
      if (watchInst.instanceColor) watchInst.instanceColor.needsUpdate = true;
      handGroup.add(watchInst);
    }

    // Sculpted beveled palm + stitched-leather knuckle guard bolster + contoured grip pad
    const palm = new THREE.Mesh(this.palmGeo, gloveMat);
    const bolster = side === 1 ? 0.006 : 0;
    // The yoke glove has a padded palm and a reinforced thumb saddle.
    // Add thickness outward, keeping the inside skin on the grip.
    palm.scale.y = 1 + bolster / 0.0284;
    palm.position.set(0, bolster / 2, -0.023);
    if (side === 1) {
      const saddle = new THREE.Mesh(new THREE.CapsuleGeometry(0.013, 0.022, 6, 10), gloveMat);
      saddle.position.set(-0.032, -0.005, -0.012);
      saddle.rotation.set(1.19, 0.35, 0.12);
      saddle.castShadow = true;
      saddle.receiveShadow = true;
      handGroup.add(saddle);
    }
    palm.castShadow = true;
    palm.receiveShadow = true;
    handGroup.add(palm);

    const knuckleGuard = new THREE.Mesh(this.knuckleGuardGeo, cuffMat);
    knuckleGuard.position.set(0, 0.0105 + bolster, -0.052);
    knuckleGuard.scale.set(1, 0.72, 1.05);
    knuckleGuard.receiveShadow = true;
    handGroup.add(knuckleGuard);

    // Sculpted dorsal leather reinforcement patch over back of hand
    const dorsalPatch = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.018, 0.028, 6, 12),
      cuffMat
    );
    dorsalPatch.rotation.z = Math.PI * 0.5;
    dorsalPatch.scale.set(0.32, 1, 0.95);
    dorsalPatch.position.set(0, 0.0115 + bolster, -0.024);
    dorsalPatch.receiveShadow = true;
    handGroup.add(dorsalPatch);
    if (side === 1) {
      // Raised seams break the dark silhouette against a black grip.
      const rib = new THREE.CapsuleGeometry(0.0036, 0.023, 4, 8);
      rib.rotateX(Math.PI / 2);
      for (const x of [-0.019, 0, 0.019]) {
        const stitch = new THREE.Mesh(rib, pipingMat);
        stitch.position.set(x, 0.021, -0.024);
        handGroup.add(stitch);
      }
    }

    // Contoured leather palm grip pad (reuses stitchedLeather cuffMat to stay <= 32 rig drawables)
    const palmPad = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.019, 0.026, 6, 10),
      cuffMat
    );
    palmPad.rotation.z = Math.PI * 0.5;
    palmPad.scale.set(0.28, 1, 1.12);
    palmPad.position.set(0, -0.012, -0.026);
    palmPad.receiveShadow = true;
    handGroup.add(palmPad);

    // 4 Anatomically Ordered Articulated Rounded-Knuckle Fingers: [0=index, 1=middle, 2=ring, 3=pinky]
    const proxLens = [0.028, 0.031, 0.029, 0.023];
    const distLens = [0.022, 0.024, 0.022, 0.018];
    const fingerRadii = [0.0068, 0.0071, 0.0068, 0.0059];
    const baseSpreads = [-0.05, -0.01, 0.03, 0.08];

    const knuckleBaseXs = new Float32Array(4);
    const knuckleLeds: THREE.Mesh[] = [];

    const fingers: FingerRig[] = [];
    const bones: THREE.Bone[] = [];
    const gloveParts: RigidSkinnedPart[] = [];
    const beadParts: RigidSkinnedPart[] = [];
    const padParts: RigidSkinnedPart[] = [];
    const tempGeos: THREE.BufferGeometry[] = [];
    const makeLocalMat = (
      px: number,
      py: number,
      pz: number,
      sx = 1,
      sy = 1,
      sz = 1
    ): THREE.Matrix4 =>
      new THREE.Matrix4().compose(
        new THREE.Vector3(px, py, pz),
        new THREE.Quaternion(),
        new THREE.Vector3(sx, sy, sz)
      );

    for (let i = 0; i < 4; i++) {
      const fx = -side * (0.027 - i * 0.018);
      const fr = fingerRadii[i] * (side === 1 ? 1.18 : 1);
      knuckleBaseXs[i] = fx;

      // Sculpted rounded MCP knuckle dome (dedicated knuckleMat blanches white-gold on AGSM brace!)
      const knuckleDome = new THREE.Mesh(this.knuckleDomeGeo, knuckleMat);
      knuckleDome.position.set(fx, 0.0075 + bolster, -0.058);
      knuckleDome.scale.set(0.95, 0.78, 0.95);
      handGroup.add(knuckleDome);

      const bezel = new THREE.Mesh(this.ledBezelGeo, seamMat);
      bezel.position.set(fx, 0.0155 + bolster, -0.052);
      handGroup.add(bezel);

      const knuckleLed = new THREE.Mesh(this.ledNodeGeo, ledMat);
      knuckleLed.position.set(fx, 0.0175 + bolster, -0.052);
      knuckleLed.scale.set(1, 0.6, 1);
      handGroup.add(knuckleLed);
      knuckleLeds.push(knuckleLed);

      // Proximal phalanx bone at MCP knuckle (smooth CapsuleGeometry phalanx!)
      const proxLen = proxLens[i];
      const distLen = distLens[i];

      const proxPivot = new THREE.Bone();
      proxPivot.position.set(fx, 0.0025 + bolster / 2, -0.06);
      proxPivot.rotation.y = side * baseSpreads[i];
      const proxBoneIdx = bones.length;
      bones.push(proxPivot);

      const proxGeo = new THREE.CapsuleGeometry(fr, Math.max(0.006, proxLen - fr * 1.4), 6, 10);
      proxGeo.rotateX(Math.PI * 0.5);
      tempGeos.push(proxGeo);
      gloveParts.push({
        geo: proxGeo,
        localMatrix: makeLocalMat(0, 0, -proxLen * 0.5),
        bone: proxPivot,
        boneIndex: proxBoneIdx,
      });

      // PIP knuckle joint stitched leather seam bead
      beadParts.push({
        geo: this.jointBeadGeo,
        localMatrix: makeLocalMat(0, 0.001, -proxLen, 1, 0.85, 0.9),
        bone: proxPivot,
        boneIndex: proxBoneIdx,
      });

      // Distal phalanx bone at PIP joint (tapered rounded CapsuleGeometry!)
      const distPivot = new THREE.Bone();
      distPivot.position.set(0, 0, -proxLen);
      const distBoneIdx = bones.length;
      bones.push(distPivot);

      const distR = fr * 0.88;
      const distGeo = new THREE.CapsuleGeometry(distR, Math.max(0.005, distLen - distR * 1.4), 6, 10);
      distGeo.rotateX(Math.PI * 0.5);
      tempGeos.push(distGeo);
      gloveParts.push({
        geo: distGeo,
        localMatrix: makeLocalMat(0, -0.0005, -distLen * 0.5),
        bone: distPivot,
        boneIndex: distBoneIdx,
      });

      // Rounded tactile knurled fingertip grip pad
      const tipPadGeo = new THREE.CapsuleGeometry(distR * 0.72, distLen * 0.35, 4, 8);
      tipPadGeo.rotateX(Math.PI * 0.5);
      tempGeos.push(tipPadGeo);
      padParts.push({
        geo: tipPadGeo,
        localMatrix: makeLocalMat(0, -distR * 0.72, -distLen * 0.62, 1, 0.45, 1),
        bone: distPivot,
        boneIndex: distBoneIdx,
      });

      proxPivot.add(distPivot);
      handGroup.add(proxPivot);

      fingers.push({
        proxPivot,
        distPivot,
        baseSpreadY: side * baseSpreads[i],
        flexBias: 0.92 + i * 0.06,
      });
    }

    // 2-Segment Sculpted Articulated Thumb (rounded CapsuleGeometry phalanges + leather thenar saddle)
    const thumbBasePivot = new THREE.Bone();
    thumbBasePivot.position.set(-side * 0.038, -0.004, -0.018);
    thumbBasePivot.rotation.set(0.08, side * 0.44, -side * 0.18);
    const thumbBaseIdx = bones.length;
    bones.push(thumbBasePivot);

    const thumbProxGeo = new THREE.CapsuleGeometry(0.0082, 0.015, 6, 10);
    thumbProxGeo.rotateX(Math.PI * 0.5);
    tempGeos.push(thumbProxGeo);
    gloveParts.push({
      geo: thumbProxGeo,
      localMatrix: makeLocalMat(0, 0, -0.0135),
      bone: thumbBasePivot,
      boneIndex: thumbBaseIdx,
    });

    beadParts.push({
      geo: this.jointBeadGeo,
      localMatrix: makeLocalMat(0, 0.001, -0.027),
      bone: thumbBasePivot,
      boneIndex: thumbBaseIdx,
    });

    const thumbDistPivot = new THREE.Bone();
    thumbDistPivot.position.set(0, 0, -0.027);
    const thumbDistIdx = bones.length;
    bones.push(thumbDistPivot);

    const thumbDistGeo = new THREE.CapsuleGeometry(0.0072, 0.013, 6, 10);
    thumbDistGeo.rotateX(Math.PI * 0.5);
    tempGeos.push(thumbDistGeo);
    gloveParts.push({
      geo: thumbDistGeo,
      localMatrix: makeLocalMat(0, -0.0005, -0.012),
      bone: thumbDistPivot,
      boneIndex: thumbDistIdx,
    });

    const thumbPadGeo = new THREE.CapsuleGeometry(0.0056, 0.009, 4, 8);
    thumbPadGeo.rotateX(Math.PI * 0.5);
    tempGeos.push(thumbPadGeo);
    padParts.push({
      geo: thumbPadGeo,
      localMatrix: makeLocalMat(0, -0.0055, -0.014, 1, 0.45, 1),
      bone: thumbDistPivot,
      boneIndex: thumbDistIdx,
    });

    thumbBasePivot.add(thumbDistPivot);
    handGroup.add(thumbBasePivot);

    // Compute bone rest matrices in handGroup local space (before attaching handGroup to this.group)
    handGroup.updateMatrixWorld(true);
    const handSkeleton = new THREE.Skeleton(bones);
    const gloveCol = (gloveMat as THREE.MeshStandardMaterial).color;
    const beadCol = (cuffMat as THREE.MeshStandardMaterial).color;
    const padCol = (gripPadMat as THREE.MeshStandardMaterial).color;
    const combinedParts: RigidSkinnedPart[] = [
      ...gloveParts.map((p) => ({ ...p, color: gloveCol })),
      ...beadParts.map((p) => ({ ...p, color: beadCol })),
      ...padParts.map((p) => ({ ...p, color: padCol })),
    ];
    const pbr = getSafePbrMaps();
    const handSkinMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.24,
      envMapIntensity: 0.30,
      ...(pbr
        ? {
            bumpMap: pbr.stitchedLeather.bumpMap,
            bumpScale: 0.0022,
            roughnessMap: pbr.stitchedLeather.roughnessMap,
          }
        : {}),
    });
    handGroup.add(
      buildRigidSkinnedMesh(combinedParts, handSkinMat, handSkeleton, false, false, true)
    );
    for (let i = 0; i < tempGeos.length; i++) {
      tempGeos[i].dispose();
    }

    this.group.add(handGroup);

    return {
      side,
      slot,
      shoulder: new THREE.Vector3(side * 0.285, -0.295, -0.02),
      poleHint: new THREE.Vector3(
        side === -1 ? -0.58 : side * 0.44,
        side === -1 ? -0.45 : -0.54,
        side === -1 ? -0.14 : -0.12
      ),
      handGroup,
      knuckleLeds,
      knuckleBaseXs,
      fingers,
      thumbBasePivot,
      thumbDistPivot,
      watchInst,
    };
  }

  public update(
    targets: HandPoseTargets,
    craft: AircraftState,
    signals: SimSignals,
    dt = 1 / 60
  ): void {
    const safeDt = clamp(dt, 0.001, 0.05);
    const simTime = Number.isFinite(signals.simTime) ? signals.simTime : 0;

    // The same cockpit model is reused on an instant relaunch. A fresh
    // set of controls starts a new gesture, even on a local retry where
    // the aircraft and clock survive. Continuous flight keeps the lag.
    if (this.controls !== craft.controls) {
      this.controls = craft.controls;
      this.fireBlend = this.fireKickTimer = this.lockBlend = 0;
      this.gripEffort = this.gStrainSmooth = this.boostPress = 0;
    }

    // Smooth actuation channels driven by live flight controls
    const fireRaw =
      targets.rightThumbFire !== undefined
        ? targets.rightThumbFire
        : craft.controls.fireHeld
          ? 1
          : 0;
    if (craft.controls.firePressed || signals.recentDiscFire) {
      this.fireKickTimer = 0.14;
    } else if (this.fireKickTimer > 0) {
      this.fireKickTimer = Math.max(0, this.fireKickTimer - safeDt);
    }
    const fireTarget = Math.max(fireRaw, this.fireKickTimer > 0 ? 0.92 : 0);
    const fireTau = fireTarget > this.fireBlend ? 0.032 : 0.075;
    this.fireBlend += (fireTarget - this.fireBlend) * (1 - Math.exp(-safeDt / fireTau));

    const lockTarget = craft.controls.resonanceLock ? 1 : 0;
    this.lockBlend += (lockTarget - this.lockBlend) * (1 - Math.exp(-safeDt / 0.065));

    const sigVal = clamp(craft.controls.signature ?? 0, 0, 1);
    const yawCmd = Number.isFinite(craft.controls.yaw) ? clamp(craft.controls.yaw, -1, 1) : 0;
    const rollCmd = Number.isFinite(craft.controls.roll) ? clamp(craft.controls.roll, -1, 1) : 0;

    const trimDir = craft.controls.trimRateDir ?? 0;
    const reach = trimReach(craft, signals.simTime);
    this.trimReachBlend = targets.leftTrimTargetPos ? reach?.amount ?? 0 : 0;

    // Tactile aerodynamic stall buffet + high-G strain + AGSM brace + G-LOC / ALOC recovery
    const panel = instruments(signals, craft);
    const gLoad = Number.isFinite(panel.seat) ? panel.seat : 1.0;
    const demand = clamp((Math.abs(panel.hull) - 1.4) / 4, 0, 1);
    const releasing = panel.releaseReady;
    const effort = releasing || panel.blackout ? 0 :
      Math.max(demand, panel.carve === 'loaded' ? 0.75 : 0, 0.35 * panel.exertion);
    this.gripEffort += (effort - this.gripEffort) * (1 - Math.exp(-safeDt * 17));
    const boost = craft.controls.boostRequested ? 1 : craft.aero.boostLevel ?? 0;
    this.boostPress += (boost - this.boostPress) * (1 - Math.exp(-safeDt * 25));
    const gStrainTarget = clamp((gLoad - 1.0) / 4.2, -0.35, 1.0);
    this.gStrainSmooth += (gStrainTarget - this.gStrainSmooth) * (1 - Math.exp(-safeDt * 6.5));
    const glocActive = Boolean(craft.aero.glocActive);
    const glocRecovering = Boolean(craft.aero.glocRecovering);
    const agsmTarget = craft.aero.agsmActive && !glocActive ? 1 : 0;
    this.agsmBlend += (agsmTarget - this.agsmBlend) * (1 - Math.exp(-safeDt * 13.5));
    const glocRate = glocActive ? 5.2 : glocRecovering ? 2.4 : 5.8;
    this.glocSlumpBlend +=
      ((glocActive ? 1 : 0) - this.glocSlumpBlend) * (1 - Math.exp(-safeDt * glocRate));
    const slump = this.glocSlumpBlend;

    // Breathing rate & depth driven by pilotBreathRateHz/breathCycle, quickening under AGSM, heat stress & exosphere
    const gExert = Math.max(panel.exertion, clamp((Math.abs(gLoad) - 3.2) / 2.6, 0, 1));
    const thermalStress = Number.isFinite(craft.aero.pilotThermalStress)
      ? clamp(craft.aero.pilotThermalStress!, 0, 1)
      : 0;
    const karmanFrac = Number.isFinite(craft.aero.karmanFraction)
      ? clamp(craft.aero.karmanFraction!, 0, 1.2)
      : 0;
    const atmoLayer = craft.aero.atmosphereLayer;
    const exosphereUrgency =
      atmoLayer === 'EXOSPHERE'
        ? 1.0
        : atmoLayer === 'MESOSPHERE'
          ? 0.55
          : clamp((karmanFrac - 0.7) / 0.35, 0, 1);
    const rawBreathHz = craft.aero.pilotBreathRateHz;
    const baseBreathHz = Number.isFinite(rawBreathHz)
      ? rawBreathHz!
      : 0.24 + gExert * 0.26 + this.agsmBlend * 0.36 + thermalStress * 0.24 + exosphereUrgency * 0.2;
    // Layer subtle extra breathing quickening only if craft is in AGSM, heat stress or exosphere
    const breathUrgencyBoost =
      (this.agsmBlend * 0.14 + thermalStress * 0.1 + exosphereUrgency * 0.12) * (1 - slump * 0.85);
    const breathHz = clamp(baseBreathHz + breathUrgencyBoost, 0.18, 1.75);
    this.breathPhase = (this.breathPhase + safeDt * breathHz * Math.PI * 2) % (Math.PI * 2);
    const breathAmp =
      0.0046 +
      gExert * 0.0022 +
      this.agsmBlend * 0.0022 +
      thermalStress * 0.0014 +
      exosphereUrgency * 0.0012;
    const hasSimCycle = craft._physiology?.breathCycle !== undefined;
    const breathLift = (hasSimCycle ? panel.breathLift : Math.sin(this.breathPhase)) * breathAmp;
    const breathFwd =
      (hasSimCycle ? panel.breathLift : Math.cos(this.breathPhase)) *
      (0.0022 + gExert * 0.0012 + this.agsmBlend * 0.001);

    // Subtle forward crouch during Mach shock-compression on Chronos-Dart
    const shockComp = Number.isFinite(craft.aero.shockCompression)
      ? clamp(craft.aero.shockCompression!, 0, 1)
      : 0;
    const tierCrouch = craft.tier === 'chronos_dart' ? shockComp : 0;

    // Drive lower-frame pilot torso & G-suit harness breathing heave, AGSM brace lift & G-LOC slump
    this.torsoGroup.position.set(
      0,
      breathLift * 1.2 - Math.max(0, this.gStrainSmooth) * 0.009 - slump * 0.026 + this.agsmBlend * 0.006,
      -breathFwd * 0.85 - tierCrouch * 0.012 - slump * 0.016
    );
    this.torsoGroup.rotation.set(
      Math.sin(this.breathPhase) * (0.02 + this.agsmBlend * 0.012) - tierCrouch * 0.04 + slump * 0.11,
      0,
      slump * 0.06
    );
    // Grounded subtle G-load compression on lower thighs / knee-pads (always far below sightlines)
    this.thighGroup.position.set(0, -Math.max(0, this.gStrainSmooth) * 0.007, 0);

    // Animate G-suit chest & thigh inflation bladders + chest O2/G-suit gauge
    const targetSuitInflation = clamp(
      0.08 + clamp((gLoad - 1.6) / 6.2, 0, 0.78) + this.agsmBlend * 0.28 + thermalStress * 0.08,
      0.06,
      1.0
    );
    this.gSuitInflation += (targetSuitInflation - this.gSuitInflation) * (1 - Math.exp(-safeDt * 6.0));
    const bladderExpand = 1 + this.gSuitInflation * 0.36;
    const bladderWidth = 1 + this.gSuitInflation * 0.08;
    this.torsoGroup.updateMatrix();
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const side = sIdx === 0 ? -1 : 1;
      this.tmpInstPos.set(side * 0.112, -0.398, -0.168);
      this.tmpInstQuat.setFromEuler(this.tmpLeftRot.set(0.58, -side * 0.14, -side * 0.08));
      this.tmpInstScale.set(bladderWidth, 0.88, bladderExpand);
      this.tmpInstMat4.compose(this.tmpInstPos, this.tmpInstQuat, this.tmpInstScale);
      this.tmpBladderParentMat4.multiplyMatrices(this.torsoGroup.matrix, this.tmpInstMat4);
      this.bladderInst.setMatrixAt(sIdx, this.tmpBladderParentMat4);

      this.tmpInstPos.set(side * 0.142, -0.456 + this.thighGroup.position.y, -0.29);
      this.tmpInstQuat.setFromEuler(this.tmpLeftRot.set(0.06 + Math.PI * 0.5, -side * 0.08, 0));
      this.tmpInstScale.set(0.96 * bladderWidth, 1.12, bladderExpand);
      this.tmpInstMat4.compose(this.tmpInstPos, this.tmpInstQuat, this.tmpInstScale);
      this.bladderInst.setMatrixAt(sIdx + 2, this.tmpInstMat4);
    }
    this.bladderInst.instanceMatrix.needsUpdate = true;
    this.bladderMat.color.lerpColors(
      this.bladderBaseColor,
      this.bladderInflateColor,
      this.gSuitInflation * 0.85
    );
    this.bladderMat.emissiveIntensity = 0.04 + this.gSuitInflation * 0.12;

    const perfusion = clamp(
      Number.isFinite(craft.aero.cerebralPerfusion)
        ? craft.aero.cerebralPerfusion!
        : (signals.playerCerebralPerfusion ?? 1.0),
      0,
      1
    );
    const stamina = clamp(
      Number.isFinite(craft.aero.pilotStamina) ? craft.aero.pilotStamina! : 1.0,
      0,
      1
    );
    const o2Target = clamp(
      0.96 - exosphereUrgency * 0.22 - thermalStress * 0.12 - this.agsmBlend * 0.08 - (1 - perfusion) * 0.26,
      0.14,
      1.0
    );
    this.o2PressureNorm += (o2Target - this.o2PressureNorm) * (1 - Math.exp(-safeDt * 2.5));
    // Needle sweeps from +2.26 rad (0.78*PI low-left) through 0 (12 o'clock) to -2.26 rad (2.22*PI full-right)
    this.o2NeedlePivot.rotation.y =
      2.26 - this.o2PressureNorm * 4.52 + Math.sin(this.breathPhase) * 0.05 * (1 + this.agsmBlend);
    this.gSuitBarPivot.scale.z = clamp(this.gSuitInflation, 0.06, 1.0);

    const chestGBarHex =
      this.gSuitInflation > 0.72 || this.agsmBlend > 0.35
        ? 0xffd166
        : glocActive
          ? 0xf23898
          : 0x38f8b0;
    this.gSuitBarMat.color.setHex(chestGBarHex);
    this.gSuitBarMat.emissive.setHex(chestGBarHex);
    this.gSuitBarMat.emissiveIntensity = clamp(0.46 + this.gSuitInflation * 0.30, 0.42, 0.76);

    const chestLedHex =
      glocActive || this.o2PressureNorm < 0.45
        ? 0xf23898
        : this.agsmBlend > 0.35
          ? 0xffea9f
          : exosphereUrgency > 0.65 || thermalStress > 0.6
            ? 0xffb84d
            : 0x00d8ec;
    this.chestLedMat.color.setHex(chestLedHex);
    this.chestLedMat.emissive.setHex(chestLedHex);
    this.chestLedMat.emissiveIntensity = clamp(
      0.50 + 0.24 * (0.5 + 0.5 * Math.sin(simTime * (glocActive ? 14 : 4.5))),
      0.40,
      0.76
    );

    // High-G strain micro-tremor + post-G-LOC motorSteadiness recovery hand tremor
    const rawSteadiness = craft.aero.motorSteadiness;
    const motorSteadiness = Number.isFinite(rawSteadiness) ? clamp(rawSteadiness!, 0, 1) : 1;
    const recoveryUnsteadiness = clamp(1 - motorSteadiness, 0, 1);
    const tremorTarget = recoveryUnsteadiness * (1 - slump * 0.85);
    this.tremorSmooth += (tremorTarget - this.tremorSmooth) * (1 - Math.exp(-safeDt * 10.0));

    const gIsometricTremor = panel.blackout
      ? 0
      : (Math.max(panel.exertion * 0.45, clamp((Math.abs(gLoad) - 3.6) / 3.5, 0, 1)) * 0.0022 +
          this.agsmBlend * 0.0016) *
        (1 - slump * 0.78);
    const machTremor = craft.tier === 'chronos_dart' ? shockComp * 0.0011 * (1 - slump) : 0;
    const baseTremor =
      (panel.air ? craft.controls.stickShaker * 0.0025 : 0) + gIsometricTremor + machTremor;
    const recAmp = this.tremorSmooth * 0.0046;
    const recX =
      (Math.sin(simTime * 29.0) * 0.68 + Math.sin(simTime * 43.7 + 1.1) * 0.32) * recAmp;
    const recY =
      (Math.cos(simTime * 34.3) * 0.64 + Math.sin(simTime * 51.2 + 0.7) * 0.36) * recAmp;
    const tx = Math.sin(simTime * 54) * baseTremor + recX;
    const ty = Math.cos(simTime * 67) * baseTremor + recY;
    const recWristJitter = this.tremorSmooth * 0.028;
    const qPull = craft.controls.qStiffness * 0.002;

    // Planetary gravity + G-load tactile posture bracing
    const localG = craft.aero.localG ?? signals.playerLocalG ?? 1.0;
    const gravSink = clamp(
      (localG - 1) * 0.012 + this.gStrainSmooth * 0.016 + this.agsmBlend * 0.006,
      -0.01,
      0.028
    );
    // Sol's split-flap catch, the saucer's sliding vector controls and
    // Stardust's boost detent put effort in different hands.
    // The left hand selects the manifold and meters the axial jets.
    // Right-hand tension follows the vertical valve, even in a coast
    // with no change in pitch attitude or main drive lever.
    const jet = jetValve(craft);
    const valveEffort = jet ? Math.max(Math.abs(jet.x), Math.abs(jet.y), Math.abs(jet.z)) : 0;
    const thumbPressure = jet ? 0.06 + Math.abs(jet.z) * 0.16 :
      craft.tier === 'sol_drifter' ? sigVal * 0.14 :
      craft.tier === 'stardust' ? this.boostPress * 0.18 : 0;
    const wristPressure = jet ? Math.abs(jet.y) * 0.18 + Math.abs(jet.x) * 0.07 :
      craft.tier === 'velvet_saucer' ? Math.abs(craft.controls.yaw) * 0.19 :
      craft.controls.qStiffness * Math.abs(craft.controls.roll) * 0.1;
    const gripDelta = panel.blackout
      ? -0.44
      : this.gripEffort * 0.26 +
        this.agsmBlend * 0.22 +
        craft.controls.qStiffness * 0.06 -
        (releasing ? 0.15 : 0);

    // ---------------------------------------------------------------------------------
    // Craft-specific hand & finger grip postures across ALL 4 tiers (assertNever!)
    // ---------------------------------------------------------------------------------
    this.tmpLeft.copy(targets.leftPos);
    this.tmpLeftRot.copy(targets.leftRot);
    this.tmpRight.copy(targets.rightPos);
    this.tmpRightRot.copy(targets.rightRot);

    let leftGripTierBias = 0;
    let rightGripTierBias = 0;
    let spreadScaleL = 1.0;
    let spreadScaleR = 1.0;
    let thumbZLeft = -0.018;
    let thumbZRight = -0.018;
    let thumbXExtraR = 0;
    let thumbYExtraR = 0;
    let thumbZExtraR = 0;
    let thumbDistExtraR = 0;
    let thumbXExtraL = 0;
    let useSolDrifterThumbOpp = false;
    let sigThumbPressR = 0;

    switch (craft.tier) {
      case 'sol_drifter': {
        // Classic firm yoke/horn wrap; right thumb opposition applied cleanly after IK
        this.leftFingerOffsets[0] = 0.02;
        this.leftFingerOffsets[1] = 0.04;
        this.leftFingerOffsets[2] = 0.05;
        this.leftFingerOffsets[3] = 0.06;
        this.rightFingerOffsets[0] = 0.04;
        this.rightFingerOffsets[1] = 0.06;
        this.rightFingerOffsets[2] = 0.06;
        this.rightFingerOffsets[3] = 0.05;
        spreadScaleL = 0.88;
        spreadScaleR = 0.88;
        useSolDrifterThumbOpp = true;
        break;
      }
      case 'velvet_saucer': {
        // Dual vertical Avrocar gimbal-lever pincer grip + subtle radial hover micro-adjustments on Q/E slide
        // Slight left-wrist outboard/down clearance keeps the left Coanda EQ panel unobstructed.
        const hoverPhase = simTime * 6.2;
        const slideMag = Math.abs(yawCmd);
        const microRadL = Math.sin(hoverPhase) * (0.002 + slideMag * 0.0055);
        const microRadR = Math.cos(hoverPhase * 1.08) * (0.002 + slideMag * 0.0055);
        this.tmpLeft.x += yawCmd * 0.0085 + microRadL - 0.012;
        this.tmpLeft.y -= 0.01;
        this.tmpLeft.z += -yawCmd * 0.0055 + Math.cos(hoverPhase) * 0.0025;
        this.tmpLeftRot.y += yawCmd * 0.14 - 0.08;
        this.tmpLeftRot.z -= yawCmd * 0.08 + rollCmd * 0.04;
        this.tmpRight.x += yawCmd * 0.0085 + microRadR;
        this.tmpRight.z += yawCmd * 0.0055 + Math.sin(hoverPhase) * 0.0025;
        this.tmpRightRot.y += yawCmd * 0.14;
        this.tmpRightRot.z -= yawCmd * 0.08 + rollCmd * 0.04;

        // Pincer grip: index & middle pinch tightly on vertical gimbal collar; ring & pinky feather looser
        leftGripTierBias = -0.06;
        rightGripTierBias = -0.06;
        this.leftFingerOffsets[0] = 0.18;
        this.leftFingerOffsets[1] = 0.08;
        this.leftFingerOffsets[2] = -0.14;
        this.leftFingerOffsets[3] = -0.24;
        this.rightFingerOffsets[0] = 0.18;
        this.rightFingerOffsets[1] = 0.08;
        this.rightFingerOffsets[2] = -0.14;
        this.rightFingerOffsets[3] = -0.24;
        spreadScaleL = 1.24;
        spreadScaleR = 1.24;
        thumbZLeft = -0.011;
        thumbZRight = -0.011;
        thumbXExtraL = -0.22;
        thumbXExtraR = -0.22;
        break;
      }
      case 'stardust': {
        // Sleek hovering magnetic holo-orb spread fingers articulating with MHD signature discharge & yaw
        const mhdWave = sigVal * 0.22;
        const yawSpread = yawCmd * 0.18;
        const orbOsc = simTime * (5.2 + sigVal * 8.5);
        this.leftFingerOffsets[0] = -0.06 + Math.sin(orbOsc) * (0.06 + mhdWave) - yawSpread * 0.6;
        this.leftFingerOffsets[1] = 0.08 + Math.sin(orbOsc + 0.8) * (0.05 + mhdWave * 0.8);
        this.leftFingerOffsets[2] = 0.1 + Math.sin(orbOsc + 1.6) * (0.05 + mhdWave * 0.8);
        this.leftFingerOffsets[3] = -0.08 + Math.sin(orbOsc + 2.4) * (0.07 + mhdWave) + yawSpread * 0.6;
        this.rightFingerOffsets[0] = -0.06 + Math.cos(orbOsc) * (0.06 + mhdWave) + yawSpread * 0.5;
        this.rightFingerOffsets[1] = 0.08 + Math.cos(orbOsc + 0.9) * (0.05 + mhdWave * 0.7);
        this.rightFingerOffsets[2] = 0.1 + Math.cos(orbOsc + 1.7) * (0.05 + mhdWave * 0.7);
        this.rightFingerOffsets[3] = -0.08 + Math.cos(orbOsc + 2.5) * (0.07 + mhdWave) - yawSpread * 0.5;
        this.tmpLeftRot.x -= sigVal * 0.08;
        this.tmpLeftRot.z -= yawCmd * 0.14;
        this.tmpRightRot.x -= sigVal * 0.06;
        this.tmpRightRot.z -= yawCmd * 0.06;
        spreadScaleL = 1.82 - sigVal * 0.38;
        spreadScaleR = 1.82 - this.lockBlend * 0.42;
        thumbZLeft = -0.016;
        thumbZRight = -0.016;
        thumbYExtraR = 0.16;
        break;
      }
      case 'chronos_dart': {
        // Tight forward-swept twin-axis waverider grip leaning forward with Mach shockCompression
        const fwdLean = shockComp * 0.016 * (1 - slump);
        this.tmpLeft.z -= fwdLean;
        this.tmpLeft.y -= shockComp * 0.005 * (1 - slump);
        this.tmpLeftRot.x -= shockComp * 0.12 * (1 - slump);
        this.tmpRight.z -= fwdLean;
        this.tmpRight.y -= shockComp * 0.005 * (1 - slump);
        this.tmpRightRot.x -= shockComp * 0.12 * (1 - slump);

        leftGripTierBias = 0.08 + shockComp * 0.08;
        rightGripTierBias = 0.1 + shockComp * 0.08;
        this.leftFingerOffsets[0] = 0.12;
        this.leftFingerOffsets[1] = 0.1;
        this.leftFingerOffsets[2] = 0.08;
        this.leftFingerOffsets[3] = 0.06;
        this.rightFingerOffsets[0] = 0.18 + this.fireBlend * 0.08;
        this.rightFingerOffsets[1] = 0.12;
        this.rightFingerOffsets[2] = 0.1;
        this.rightFingerOffsets[3] = 0.08;
        spreadScaleL = 0.72;
        spreadScaleR = 0.72;
        thumbZLeft = -0.014;
        // Right thumb seated onto emerald shock-compression trigger & depresses on fire OR signature!
        thumbZRight = -0.008;
        sigThumbPressR = sigVal * 0.65;
        thumbXExtraR = -0.26;
        thumbYExtraR = -0.14;
        thumbZExtraR = -0.16;
        thumbDistExtraR = -0.28;
        break;
      }
      default:
        assertNever(craft.tier, 'craft tier');
    }

    // Left-hand reach & flick toward trim wheel (suppressed during G-LOC slump)
    if (targets.leftTrimTargetPos && this.trimReachBlend > 0.005 && slump < 0.35) {
      const b = this.trimReachBlend * (1 - slump);
      const smoothB = b * b * (3 - 2 * b);
      this.tmpLeft.lerp(targets.leftTrimTargetPos, smoothB);
      this.tmpLeft.y += Math.sin(Math.PI * smoothB) * 0.026;

      if (targets.leftTrimTargetRot) {
        this.tmpLeftRot.x += (targets.leftTrimTargetRot.x - this.tmpLeftRot.x) * smoothB;
        this.tmpLeftRot.y += (targets.leftTrimTargetRot.y - this.tmpLeftRot.y) * smoothB;
        this.tmpLeftRot.z += (targets.leftTrimTargetRot.z - this.tmpLeftRot.z) * smoothB;
      }

      if (trimDir !== 0) {
        const wheelAngle = craft.controls.trimWheelAngle ?? 0;
        const flickWave = Math.sin(wheelAngle * 2.2 + simTime * 14 * trimDir);
        this.tmpLeft.z += flickWave * 0.012 * smoothB;
        this.tmpLeft.y += Math.cos(wheelAngle * 2.2) * 0.006 * smoothB;
        this.tmpLeftRot.x += flickWave * 0.22 * smoothB * trimDir;
      } else if (reach && reach.until > signals.simTime) {
        // Quick decisive tap gesture on B auto-trim
        const tapWave = Math.sin(((reach.until - signals.simTime) / TRIM_TAP) * Math.PI);
        this.tmpLeft.y -= tapWave * 0.015 * smoothB;
      }
    }

    // AGSM inward forearm brace clamp + authentic G-LOC limp-hand release & ALOC wake-up re-grab arc
    const agsmClampIn = this.agsmBlend * 0.006 * (1 - slump);
    const wakeArc = glocRecovering ? Math.sin(Math.PI * slump) * 0.018 : 0;

    // The rocker rides on the glove. A trim reach moves the fulcrum
    // to the wheel but leaves the thumb and wrist free for the call.
    const key = crewSwitchAvailable(panel) ? crewSwitch(panel.flight, signals.simTime) : 0;
    // Pivot the cuff around the grip, not the wrist. The index and
    // middle knuckles stay on the lever as the wrist dips. Opposite
    // wrist rolls expose the thumb for the two ends of the rocker.
    const brace = panel.blackout ? 0 : this.gripEffort;
    const squeeze = jet ? 0.42 + valveEffort * 0.58 : Math.max(sigVal, this.boostPress * 0.8);
    const pull = 0.24 * Math.abs(key) + (1 - this.trimReachBlend) *
      (0.16 * brace + (panel.blackout ? 0 : squeeze * 0.12));
    this.curlWrist(this.tmpLeft, this.tmpLeftRot, pull, key * (0.33 + 0.07 * this.trimReachBlend));

    this.tmpLeft.x += tx + agsmClampIn - slump * 0.068;
    this.tmpLeft.y = Math.min(
      this.tmpLeft.y + ty - gravSink * 0.09 - slump * 0.094 + wakeArc,
      HAND_MAX_Y_LOCAL
    );
    this.tmpLeft.z += qPull + slump * 0.048;
    this.tmpLeftRot.x += -slump * 0.52 + Math.sin(simTime * 31.4) * recWristJitter;
    this.tmpLeftRot.z += slump * 0.4 + Math.cos(simTime * 27.1) * recWristJitter;

    this.curlWrist(this.tmpRight, this.tmpRightRot, 0.13 * brace + 0.13 * valveEffort, 0);

    this.tmpRight.x += -tx - agsmClampIn + slump * 0.072;
    this.tmpRight.y = Math.min(
      this.tmpRight.y + ty - gravSink * 0.09 - slump * 0.098 + wakeArc,
      HAND_MAX_Y_LOCAL
    );
    this.tmpRight.z += qPull + slump * 0.052;
    // Subtle wrist squeeze micro-pitch when firing disc on K, relaxed wrist droop on G-LOC
    this.tmpRightRot.x += -this.fireBlend * 0.06 - slump * 0.54 + Math.cos(simTime * 33.2) * recWristJitter;
    this.tmpRightRot.z += -slump * 0.42 + Math.sin(simTime * 28.5) * recWristJitter;

    const slumpGripScale = 1 - slump * 0.94;
    const braceStrain = this.gStrainSmooth + this.agsmBlend * 0.55;

    // Keep left elbow naturally below the shoulder (-0.295). Throttle-quadrant tiers flare
    // gently outboard on throttle advance (staying <= -0.38) and tuck beneath the shoulder for
    // inboard trim wheels; gimbal/gyro-well tiers keep natural downward symmetry clear of both
    // the port side console and gimbal rings.
    const leftThr = clamp(
      (craft.controls.throttleLever ?? craft.controls.throttle) + (craft.aero.boostLevel ?? 0) * 0.14,
      0,
      1.14
    );
    const thrNorm = clamp(leftThr, 0, 1);
    const trimBlend = this.trimReachBlend * (1 - slump);
    const inboardTrim =
      targets.leftTrimTargetPos !== undefined && targets.leftTrimTargetPos.x > -0.25;
    let basePx = -0.34;
    let basePy = -0.46;
    let basePz = -0.20;
    if (craft.tier === 'sol_drifter') {
      basePx = -0.42 - thrNorm * 0.22;
      basePy = -0.42 + thrNorm * 0.04;
      basePz = -0.14 - thrNorm * 0.12;
    } else if (craft.tier === 'chronos_dart') {
      basePx = -0.44 - thrNorm * 0.13;
      basePy = -0.40 + thrNorm * 0.045;
      basePz = -0.18 - thrNorm * 0.07;
    } else if (craft.tier === 'stardust') {
      basePx = -0.38;
      basePy = -0.36;
      basePz = -0.30;
    } else {
      // velvet_saucer: no side throttle quadrant, tuck comfortably clear of port console
      basePx = -0.34;
      basePy = -0.46;
      basePz = -0.22;
    }
    const trimPx = inboardTrim ? -0.26 : -0.38;
    const trimPy = inboardTrim ? (craft.tier === 'sol_drifter' ? -0.36 : -0.42) : -0.40;
    const trimPz = inboardTrim ? -0.22 : -0.10;
    this.leftArm.poleHint.set(
      basePx + (trimPx - basePx) * trimBlend,
      basePy + (trimPy - basePy) * trimBlend,
      basePz + (trimPz - basePz) * trimBlend
    );
    if (craft.tier === 'stardust') {
      // Gently clear Stardust's right gyro-well outer ring and starboard console simultaneously.
      this.rightArm.poleHint.set(0.32, -0.36, -0.28);
    } else if (craft.tier === 'velvet_saucer') {
      // Mirror leftArm poleHint to clear the starboard console deck symmetrically.
      this.rightArm.poleHint.set(0.34, -0.46, -0.22);
    } else {
      this.rightArm.poleHint.set(0.44, -0.54, -0.12);
    }

    // Solve left & right 2-bone IK + craft-specific phalanx articulation
    this.applyArmIK(
      this.leftArm,
      this.tmpLeft,
      this.tmpLeftRot,
      clamp(
        (targets.leftGrip + leftGripTierBias + (panel.blackout ? 0 : thumbPressure) + gripDelta) *
          slumpGripScale,
        0.02,
        1
      ),
      0,
      squeeze * slumpGripScale,
      this.lockBlend * 0.55 * slumpGripScale,
      this.trimReachBlend * slumpGripScale,
      trimDir,
      gravSink,
      breathLift,
      breathFwd,
      braceStrain,
      this.leftFingerOffsets,
      spreadScaleL,
      thumbZLeft,
      thumbXExtraL,
      0,
      0,
      0,
      slump
    );
    this.applyArmIK(
      this.rightArm,
      this.tmpRight,
      this.tmpRightRot,
      clamp(
        (targets.rightGrip + rightGripTierBias + (panel.blackout ? 0 : wristPressure) + gripDelta) *
          slumpGripScale,
        0.02,
        1
      ),
      Math.max(this.fireBlend, sigThumbPressR) * slumpGripScale,
      0,
      this.lockBlend * slumpGripScale,
      0,
      0,
      gravSink,
      breathLift,
      breathFwd,
      braceStrain,
      this.rightFingerOffsets,
      spreadScaleR,
      thumbZRight,
      thumbXExtraR,
      thumbYExtraR,
      thumbZExtraR,
      thumbDistExtraR,
      slump
    );
    const thumb = this.leftArm.thumbBasePivot;
    thumb.rotation.x += Math.abs(key) * 0.58;
    thumb.position.y = -0.004 + 0.009 * Math.abs(key);
    thumb.rotation.y += key * 0.46;
    this.leftArm.thumbDistPivot.rotation.x -= Math.abs(key) * 0.36;
    if (useSolDrifterThumbOpp) {
      // Preserve exact sol_drifter thumb opposition across vertical horn into 7.5 mm plunger travel,
      // blending limp outward only during G-LOC slump.
      const thumb = this.rightArm;
      const opp = 1 - slump;
      thumb.thumbBasePivot.position.set(
        -0.038,
        -0.004,
        -0.018 + (0.004 - -0.018) * opp
      );
      const fireEff = this.fireBlend * opp;
      thumb.thumbBasePivot.rotation.set(
        (-0.74 + fireEff * 0.17) * opp + 0.14 * slump,
        0.26 * opp + 0.56 * slump,
        -0.16 * opp - 0.24 * slump
      );
      thumb.thumbDistPivot.rotation.x = (-0.45 + fireEff * 0.17) * opp - 0.04 * slump;
    }

    // Subtle white-gold knuckle tension blanching when AGSM anti-G straining maneuver is engaged
    this.knuckleMatL.color.lerpColors(this.gloveBaseColor, this.agsmKnuckleColor, this.agsmBlend * 0.65);
    this.knuckleMatR.color.lerpColors(this.gloveBaseColor, this.agsmKnuckleColor, this.agsmBlend * 0.65);
    this.knuckleMatL.emissiveIntensity = 0.06 + this.agsmBlend * 0.18;
    this.knuckleMatR.emissiveIntensity = 0.06 + this.agsmBlend * 0.18;

    // Beat-synced LED Knuckle Strip color grammar + Kinetic Flow Chain & PERFECT gold pulse
    if (craft.aero.timingGrade === 'PERFECT') {
      this.perfectFlashTimer = 0.42;
    } else if (this.perfectFlashTimer > 0) {
      this.perfectFlashTimer = Math.max(0, this.perfectFlashTimer - safeDt);
    }

    const slingshotPulse = craft.aero.slingshotPulse ?? signals.playerSlingshotPulse ?? 0;
    const groundEffectFactor = craft.aero.groundEffectFactor ?? signals.playerGroundEffect ?? 0;
    const flowChain = clamp(
      craft.aero.flowChainRank ?? craft.flight?.flowChain ?? craft.aero.momentumChain ?? 0,
      0,
      10
    );
    const chainNorm = clamp(flowChain / 5, 0, 1);
    const isGoldenPeak =
      flowChain >= 4 || craft.aero.timingGrade === 'PERFECT' || this.perfectFlashTimer > 0;
    const chainPulse =
      flowChain >= 1 || isGoldenPeak
        ? (0.1 + 0.16 * Math.max(chainNorm, isGoldenPeak ? 1 : 0)) *
          (0.5 + 0.5 * Math.sin(simTime * (8 + flowChain * 2.4)))
        : 0;
    const isSlingshotOrGroundGold = slingshotPulse > 0.2 || groundEffectFactor > 0.45;
    const gravGoldPulse = isSlingshotOrGroundGold
      ? 0.14 + 0.1 * Math.sin(simTime * 16) + slingshotPulse * 0.16
      : 0;

    const beatPulse = 0.52 + Math.pow(1 - signals.beatPhase, 2.2) * 0.24 + gravGoldPulse + chainPulse;
    let colorHex = 0x00d8ec;
    if (panel.hazard || panel.recovering) {
      colorHex = 0xf23898;
    } else if (isGoldenPeak) {
      // Gleaming gold pulse on flowChainRank >= 4 or timingGrade === 'PERFECT'
      colorHex = 0xffd95a;
    } else if (this.agsmBlend > 0.35) {
      // Knuckles lock white-gold tense on active AGSM brace
      colorHex = 0xffea9f;
    } else if (panel.redout > 0.1 || panel.perfusion < 0.9) {
      colorHex = 0xff7440;
    } else if (releasing || panel.flight?.medium === 'breaching' || flowChain >= 3) {
      colorHex = 0x38f8b0;
    } else if (
      (panel.air && craft.aero.stallMargin < 0.32) ||
      this.gripEffort > 0.42 ||
      craft.aero.soarBoostPulse > 0.2 ||
      craft.aero.energyRate > 5.5 ||
      isSlingshotOrGroundGold
    ) {
      colorHex = 0xf0be4d;
    } else if (flowChain >= 1) {
      colorHex = 0x42ffd2;
    }

    // Knuckle rings swell in sequence as hand closes, wave gleaming gold on peak chain/PERFECT
    for (let i = 0; i < 4; i++) {
      const chainScale = flowChain >= 1 ? 0.16 * chainNorm : 0;
      const goldWave = isGoldenPeak
        ? 0.28 * (0.5 + 0.5 * Math.sin(simTime * 16.0 - i * 0.9))
        : 0;
      const agsmSwell = this.agsmBlend * 0.14;
      // Each strip follows its own finger. A firm squeeze closes the
      // glove bellows over the back of the hand, exposing more light.
      const effort = releasing ? 1 : clamp(this.gripEffort * 4 - i, 0, 1);
      const width = releasing
        ? 1.85
        : 1 + effort * 0.55 + chainScale + goldWave + agsmSwell;
      const length = releasing
        ? 1.85
        : 1.5 + effort * 1.55 + chainScale + goldWave + agsmSwell;
      const ledL = this.leftArm.knuckleLeds[i];
      ledL.position.set(
        this.leftArm.knuckleBaseXs[i],
        0.0175,
        -0.048 + this.leftArm.fingers[i].proxPivot.rotation.x * -0.006
      );
      ledL.scale.set(width, 0.9, length);
      const ledR = this.rightArm.knuckleLeds[i];
      ledR.position.set(
        this.rightArm.knuckleBaseXs[i],
        0.0235,
        -0.048 + this.rightArm.fingers[i].proxPivot.rotation.x * -0.006
      );
      ledR.scale.set(width, 0.9, length);
    }
    const leftBoost = Math.max(
      this.trimReachBlend > 0.3 ? 0.14 : 0,
      sigVal * 0.18 + this.agsmBlend * 0.18,
      Math.abs(key) * 0.38
    );
    const rightBoost = this.fireBlend * 0.2 + this.lockBlend * 0.16 + this.agsmBlend * 0.18;
    const peakGoldBoost = isGoldenPeak ? 0.18 : 0;

    // While the manifold is engaged, keep blue for neutral, green for
    // forward thrust and amber for braking. A radio call still rolls
    // the wrist and pulses the lights, without reversing this signal.
    const valveColor = jet && crewSwitchAvailable(panel) && panel.redout <= 0.1 && panel.perfusion >= 0.9
      ? jet.z < 0 ? 0xff9140 : jet.z > 0 ? 0x5affae : 0x62acff
      : undefined;
    const switchColor = key > 0.1 ? 0xffae30 : key < -0.1 ? 0x7ba5ff : 0x00d8ec;
    this.ledMatL.color.setHex(valveColor !== undefined ? valveColor :
      colorHex !== 0x00d8ec ? colorHex : sigVal > 0.35 ? 0xf0be4d : switchColor);
    this.ledMatL.emissive.copy(this.ledMatL.color);
    this.ledMatL.emissiveIntensity = clamp(beatPulse * 0.74 + leftBoost * 0.65 + peakGoldBoost * 0.6, 0.36, 0.76);

    this.ledMatR.color.setHex(
      this.fireBlend > 0.45 && colorHex === 0x00d8ec ? 0xf0be4d : colorHex
    );
    this.ledMatR.emissive.copy(this.ledMatR.color);
    this.ledMatR.emissiveIntensity = clamp(beatPulse * 0.74 + rightBoost * 0.65 + peakGoldBoost * 0.6, 0.36, 0.76);

    // Upgraded 3x4 segmented 70s LED wristwatch: Row 0 Perfusion | Row 1 Stamina | Row 2 Kinetic Chain Pulse
    const energyNorm = panel.reserve ?? clamp(craft.aero.specificEnergy / 900, 0.15, 1.0);
    const perfColor =
      perfusion < 0.45 || glocActive
        ? 0xff2a48
        : perfusion < 0.72
          ? 0xffb84d
          : 0x00d6e6;
    const perfInt =
      perfusion < 0.45 || glocActive
        ? clamp(0.54 + 0.24 * Math.sin(simTime * 15), 0.32, 0.78)
        : 0.7;

    const stamColor =
      this.agsmBlend > 0.35
        ? 0xffea9f
        : stamina < 0.35
          ? 0xff9f43
          : 0x38e8a6;
    const stamInt = this.agsmBlend > 0.35 ? 0.76 : 0.68;

    const chainColor = isGoldenPeak
      ? 0xffd95a
      : flowChain >= 2
        ? 0x38e8a6
        : flowChain >= 1
          ? 0x42ffd2
          : 0xe63535;
    const watchWave =
      flowChain >= 1 || isGoldenPeak
        ? 0.16 * (0.5 + 0.5 * Math.sin(simTime * (10 + flowChain * 2.5)))
        : 0;
    const chainInt = clamp(0.56 + watchWave + peakGoldBoost * 0.5, 0.42, 0.76);

    if (this.leftArm.watchInst) {
      const perfLit = perfusion <= 0.04 ? 0 : Math.max(1, Math.ceil(perfusion * WATCH_SEGMENTS));
      const stamLit = stamina <= 0.04 ? 0 : Math.max(1, Math.ceil(stamina * WATCH_SEGMENTS));
      const chainLevel = Math.max(energyNorm * 0.75, chainNorm);
      const chainLit =
        chainLevel <= 0.08 ? 0 : Math.max(1, Math.ceil(clamp(chainLevel, 0, 1) * WATCH_SEGMENTS));
      const pulseIdx = Math.floor(simTime * (3.5 + flowChain * 1.4)) % WATCH_SEGMENTS;
      const watchInst = this.leftArm.watchInst;

      for (let s = 0; s < WATCH_SEGMENTS; s++) {
        this.tmpWatchCol
          .setHex(s < perfLit ? perfColor : 0x261015)
          .multiplyScalar(s < perfLit ? perfInt : 0.55);
        watchInst.setColorAt(s, this.tmpWatchCol);

        this.tmpWatchCol
          .setHex(s < stamLit ? stamColor : 0x261015)
          .multiplyScalar(s < stamLit ? stamInt : 0.55);
        watchInst.setColorAt(WATCH_SEGMENTS + s, this.tmpWatchCol);

        const chainOn =
          isGoldenPeak || s < chainLit || (flowChain >= 1 && s === pulseIdx);
        this.tmpWatchCol
          .setHex(chainOn ? chainColor : 0x261015)
          .multiplyScalar(chainOn ? chainInt : 0.55);
        watchInst.setColorAt(2 * WATCH_SEGMENTS + s, this.tmpWatchCol);
      }
      if (watchInst.instanceColor) watchInst.instanceColor.needsUpdate = true;
    }
  }

  private solveTwoBoneElbow(
    shoulder: THREE.Vector3,
    target: THREE.Vector3,
    poleHint: THREE.Vector3,
    l1: number,
    l2: number,
    out: THREE.Vector3
  ): THREE.Vector3 {
    this.ikDiff.subVectors(target, shoulder);
    const maxReach = l1 + l2 - 0.005;
    const rawLen = this.ikDiff.length();
    const dist = clamp(rawLen, 0.08, maxReach);
    if (rawLen > 1e-6) {
      this.ikDir.copy(this.ikDiff).multiplyScalar(1 / rawLen);
    } else {
      this.ikDir.set(0, 0, -1);
    }

    const cosA = clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    this.ikPoleVec.subVectors(poleHint, shoulder);
    const proj = this.ikPoleVec.dot(this.ikDir);
    this.ikBendDir.copy(this.ikPoleVec).addScaledVector(this.ikDir, -proj);
    if (this.ikBendDir.lengthSq() < 1e-5) {
      this.ikBendDir.set(0, -1, 0);
    } else {
      this.ikBendDir.normalize();
    }

    out
      .copy(shoulder)
      .addScaledVector(this.ikDir, cosA * l1)
      .addScaledVector(this.ikBendDir, sinA * l1);
    return out;
  }

  private orientLimb(
    inst: THREE.InstancedMesh,
    slot: 0 | 1,
    from: THREE.Vector3,
    to: THREE.Vector3,
    outQuat?: THREE.Quaternion
  ): void {
    this.limbMid.addVectors(from, to).multiplyScalar(0.5);
    this.limbDir.subVectors(to, from);
    const len = Math.max(0.01, this.limbDir.length());
    this.tmpInstScale.set(1, len, 1);
    this.limbDir.multiplyScalar(1 / len);
    this.tmpInstQuat.setFromUnitVectors(UP_AXIS, this.limbDir);
    if (outQuat) outQuat.copy(this.tmpInstQuat);
    this.tmpInstMat4.compose(this.limbMid, this.tmpInstQuat, this.tmpInstScale);
    inst.setMatrixAt(slot, this.tmpInstMat4);
    inst.instanceMatrix.needsUpdate = true;
  }

  private curlWrist(origin: THREE.Vector3, pose: THREE.Euler, pitch: number, roll: number) {
    if (!pitch && !roll) return;
    origin.add(this.gripPivot.set(0, 0, -0.045).applyEuler(pose));
    pose.x += pitch;
    pose.z += roll;
    origin.sub(this.gripPivot.set(0, 0, -0.045).applyEuler(pose));
  }

  private applyArmIK(
    arm: ArmRig,
    handTarget: THREE.Vector3,
    handEuler: THREE.Euler,
    grip: number,
    fireSqueeze: number,
    sigSqueeze: number,
    lockSqueeze: number,
    trimReach: number,
    trimDir: number,
    gravSink: number,
    breathLift: number,
    breathFwd: number,
    gStrain: number,
    fingerOffsets: Float32Array,
    spreadScale: number,
    thumbZ: number,
    thumbXExtra: number,
    thumbYExtra: number,
    thumbZExtra: number,
    thumbDistExtra: number,
    slump: number
  ): void {
    // Breathing shoulder heave, G-load compression, and G-LOC downward shoulder slump
    this.ikShoulderAdjusted.set(
      arm.shoulder.x + arm.side * slump * 0.012,
      Math.min(arm.shoulder.y + breathLift - Math.max(0, gStrain) * 0.011 - slump * 0.022, HAND_MAX_Y_LOCAL),
      arm.shoulder.z - breathFwd + Math.max(0, gStrain) * 0.008 - slump * 0.012
    );
    this.ikPoleAdjusted.copy(arm.poleHint);
    this.ikPoleAdjusted.y += breathLift * 0.65 - gravSink * 1.65 - slump * 0.055;
    // Elbows brace tighter inward under high-G load & AGSM, flare limp outward on G-LOC
    this.ikPoleAdjusted.x -= arm.side * (Math.max(0, gStrain) * 0.032 - slump * 0.04);

    // Seat each sleeve end-cap deep inside the flared cuff & rounded inner collar cap (z=0.072), zero hollow bowl or exposed cap edge.
    const wrist = this.wrist.set(0, 0, 0.072).applyEuler(handEuler).add(handTarget);
    const elbow = this.solveTwoBoneElbow(
      this.ikShoulderAdjusted,
      wrist,
      this.ikPoleAdjusted,
      UPPER_LEN,
      LOWER_LEN,
      this.ikElbow
    );

    this.orientLimb(this.upperArmInst, arm.slot, this.ikShoulderAdjusted, elbow);
    this.orientLimb(this.forearmInst, arm.slot, elbow, wrist, this.tmpInstQuat);

    // Seat elbow seam collar & unscaled forearm ribbed seam rings cleanly along the arm
    this.tmpInstScale.set(1, 1, 1);
    this.seamPos.lerpVectors(elbow, wrist, 0.36);
    this.tmpInstMat4.compose(this.seamPos, this.tmpInstQuat, this.tmpInstScale);
    this.foreSeamInst.setMatrixAt(arm.slot, this.tmpInstMat4);

    this.seamPos.lerpVectors(elbow, wrist, 0.72);
    this.tmpInstScale.setScalar(0.92);
    this.tmpInstMat4.compose(this.seamPos, this.tmpInstQuat, this.tmpInstScale);
    this.foreSeamInst.setMatrixAt(arm.slot + 2, this.tmpInstMat4);

    // Match elbow seam torus (0.043, 0.0045) using scaled foreSeamGeo (0.039, 0.0032)
    this.tmpInstScale.set(0.043 / 0.039, 0.0045 / 0.0032, 0.043 / 0.039);
    this.tmpInstMat4.compose(elbow, this.tmpInstQuat, this.tmpInstScale);
    this.foreSeamInst.setMatrixAt(arm.slot + 4, this.tmpInstMat4);
    this.foreSeamInst.instanceMatrix.needsUpdate = true;

    arm.handGroup.position.copy(handTarget);
    arm.handGroup.rotation.copy(handEuler);

    // Craft-specific + actuation segmented phalanx articulation (relaxing cleanly on G-LOC)
    const baseGrip = clamp(grip, 0, 1);
    const offsetScale = 1 - slump * 0.92;
    const spreadTighten = clamp(baseGrip + sigSqueeze + fireSqueeze, 0, 1) * 0.65 * (1 - slump * 0.8);

    for (let i = 0; i < 4; i++) {
      const f = arm.fingers[i];
      const tierOff = fingerOffsets[i] * offsetScale;
      const triggerExtra = i <= 1 ? fireSqueeze * (i === 0 ? 0.42 : 0.3) : fireSqueeze * 0.14;
      const lockExtra = (i >= 1 ? 0.34 : 0.22) * lockSqueeze;
      const sigExtra = sigSqueeze * 0.42;
      const trimExtra =
        trimReach > 0.1
          ? i <= 1
            ? trimReach * (0.38 + (trimDir !== 0 ? 0.14 : 0))
            : -trimReach * 0.18
          : 0;

      const proxCurl = clamp(
        baseGrip * 0.68 * f.flexBias + tierOff + triggerExtra + lockExtra + sigExtra + trimExtra,
        0.02,
        1.32
      );
      const distCurl = clamp(
        baseGrip * 0.82 * f.flexBias + tierOff * 1.15 + triggerExtra * 1.2 + lockExtra * 1.15 + sigExtra * 1.15 + trimExtra,
        0.04,
        1.45
      );

      f.proxPivot.rotation.x = -proxCurl;
      f.distPivot.rotation.x = -distCurl;
      f.proxPivot.rotation.y = f.baseSpreadY * (spreadScale * (1 - slump * 0.2) + slump * 1.15) * (1 - spreadTighten);
    }

    // Reset & position 2-segment thumb cleanly per tier (zero stale offsets on tier switch!)
    arm.thumbBasePivot.position.set(-arm.side * 0.038, -0.004, thumbZ);
    const thumbCurlBase = baseGrip * 0.32 + sigSqueeze * 0.35 + lockSqueeze * 0.22;
    const thumbFirePress = fireSqueeze * 0.58;
    const thumbTrimPinch = trimReach * 0.42;

    arm.thumbBasePivot.rotation.x =
      0.08 + thumbXExtra * offsetScale - thumbCurlBase * 0.45 - thumbFirePress * 0.72 - thumbTrimPinch * 0.4 + slump * 0.12;
    arm.thumbBasePivot.rotation.y =
      arm.side * (0.44 + thumbYExtra * offsetScale - baseGrip * 0.12 - fireSqueeze * 0.22 - trimReach * 0.16 + slump * 0.24);
    arm.thumbBasePivot.rotation.z =
      -arm.side * (0.18 + thumbZExtra * offsetScale + fireSqueeze * 0.34 + sigSqueeze * 0.18 + slump * 0.14);
    arm.thumbDistPivot.rotation.x =
      -0.12 + thumbDistExtra * offsetScale - thumbCurlBase * 0.65 - thumbFirePress * 0.85 - thumbTrimPinch * 0.55 + slump * 0.08;
  }

  /**
   * Disposes all unique geometries, materials, and any non-cached local textures owned by this rig.
   * Shared PBR maps and module-cached static gauge/kneeboard textures are intentionally preserved.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const geos = new Set<THREE.BufferGeometry>([this.jointBeadGeo, this.wristCapGeo]);
    const mats = new Set<THREE.Material>();
    const insts = new Set<THREE.InstancedMesh>();
    const skels = new Set<THREE.Skeleton>();
    this.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        insts.add(obj);
      }
      if (obj instanceof THREE.SkinnedMesh && obj.skeleton) {
        skels.add(obj.skeleton);
      }
      const geo = (obj as { geometry?: unknown }).geometry;
      if (geo instanceof THREE.BufferGeometry) geos.add(geo);
      const rawMat = (obj as { material?: unknown }).material;
      if (Array.isArray(rawMat)) {
        for (let i = 0; i < rawMat.length; i++) {
          if (rawMat[i] instanceof THREE.Material) mats.add(rawMat[i]);
        }
      } else if (rawMat instanceof THREE.Material) {
        mats.add(rawMat);
      }
    });
    for (const skel of skels) skel.dispose();
    for (const inst of insts) inst.dispose();
    for (const geo of geos) geo.dispose();
    for (const mat of mats) mat.dispose();
    for (const tex of this.localTextures) tex.dispose();
    this.localTextures.length = 0;
  }
}

let cachedChestGaugeTex: THREE.CanvasTexture | null = null;
let cachedKneeboardTex: THREE.CanvasTexture | null = null;

/**
 * Disposes module-scoped static CanvasTexture caches owned by `ikHands.ts` and
 * resets them to `null` for full renderer teardown (`WorldRenderer.dispose()`).
 * In-session tier switches preserve these caches for 0-delta reuse.
 */
export function disposeIkHandStaticCaches(): void {
  if (cachedChestGaugeTex) {
    cachedChestGaugeTex.dispose();
    cachedChestGaugeTex = null;
  }
  if (cachedKneeboardTex) {
    cachedKneeboardTex.dispose();
    cachedKneeboardTex = null;
  }
}

/**
 * Generates a crisp retro-1979 illuminated chest O2-pressure & G-suit inflation gauge face once (cached).
 * Guarded for headless Node test environments without a DOM.
 */
function createChestGaugeTexture(): THREE.CanvasTexture | null {
  if (cachedChestGaugeTex) return cachedChestGaugeTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#0c131a';
  ctx.fillRect(0, 0, 256, 160);

  // Subtle recessed panel border
  ctx.strokeStyle = 'rgba(182, 164, 126, 0.55)';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 152);

  // Left circular O2 pressure dial
  const cx = 80;
  const cy = 86;
  const r = 50;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = '#111c24';
  ctx.fill();

  // Arc zones: low crimson, caution amber, nominal cyan-emerald
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 6, Math.PI * 0.78, Math.PI * 1.15);
  ctx.strokeStyle = '#ff3868';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r - 6, Math.PI * 1.15, Math.PI * 1.48);
  ctx.strokeStyle = '#ffd166';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r - 6, Math.PI * 1.48, Math.PI * 2.22);
  ctx.strokeStyle = '#38f8b0';
  ctx.stroke();

  // Dial tick marks
  ctx.strokeStyle = '#d8eef4';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 8; i++) {
    const ang = Math.PI * 0.78 + (i / 8) * Math.PI * 1.44;
    const x0 = cx + Math.cos(ang) * (r - 17);
    const y0 = cy + Math.sin(ang) * (r - 17);
    const x1 = cx + Math.cos(ang) * (r - 9);
    const y1 = cy + Math.sin(ang) * (r - 9);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  ctx.fillStyle = '#b4e8f4';
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('O2', cx, cy + 28);
  ctx.font = 'bold 12px monospace';
  ctx.fillStyle = '#ffd166';
  ctx.fillText('PSI', cx, 26);

  // Right vertical G-SUIT inflation bar scale
  ctx.fillStyle = '#ffd166';
  ctx.font = 'bold 13px monospace';
  ctx.fillText('G-SUIT', 202, 26);
  ctx.fillStyle = '#070b0f';
  ctx.fillRect(190, 38, 24, 100);
  ctx.strokeStyle = 'rgba(0, 216, 236, 0.5)';
  ctx.lineWidth = 2;
  ctx.strokeRect(190, 38, 24, 100);

  ctx.fillStyle = '#9cdce8';
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const ty = 136 - i * 24;
    ctx.fillRect(181, ty, 8, 2);
    ctx.fillText(String(i * 2.5), 219, ty + 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  cachedChestGaugeTex = tex;
  return tex;
}

/**
 * Generates a slim low-glare retro-1979 pilot knee-board reference card texture once (cached).
 */
function createKneeboardTexture(): THREE.CanvasTexture | null {
  if (cachedKneeboardTex) return cachedKneeboardTex;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#121d20';
  ctx.fillRect(0, 0, 128, 160);
  ctx.strokeStyle = 'rgba(56, 248, 176, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(6, 6, 116, 148);

  ctx.fillStyle = '#7decd0';
  ctx.font = 'bold 12px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('LAMINAR-79', 64, 26);

  ctx.strokeStyle = 'rgba(125, 236, 208, 0.25)';
  ctx.lineWidth = 1;
  for (let y = 38; y < 146; y += 16) {
    ctx.beginPath();
    ctx.moveTo(14, y);
    ctx.lineTo(114, y);
    ctx.stroke();
  }
  ctx.fillStyle = '#c8b482';
  ctx.font = '10px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('U : AGSM BRACE', 16, 51);
  ctx.fillText('T/G: PITCH TRIM', 16, 67);
  ctx.fillText('I : ANTI-ICE', 16, 83);
  ctx.fillText('H : FLIGHT LAW', 16, 99);
  ctx.fillText('CTRL/N: BOOST', 16, 115);
  ctx.fillText('V : PURE FLOW', 16, 131);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  cachedKneeboardTex = tex;
  return tex;
}

