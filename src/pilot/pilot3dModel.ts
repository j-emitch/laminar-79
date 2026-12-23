import * as THREE from 'three';
import { getCockpitPbrMaps, type CockpitPbrLibrary } from '../cockpit/pbrTextures';
import { batchStaticSubtree } from '../perf/geometryOptimizer';
import { CRAFT_SPECS } from '../sim/craftSpecs';
import type { Pilot3DPoseKind } from '../sim/vehicleMode';

export interface Pilot3DPoseParams {
  leanX: number;
  leanZ: number;
  crouch: number;
  armReach: number;
  sailSide: number;
  windPull: number;
  walkPhase: number;
  breathRateHz: number;
  agsmActive: boolean;
  boostLevel: number;
  airborne: boolean;
  tierAccentHex?: number;
  boomLeftLocal?: { x: number; y: number; z: number };
  boomRightLocal?: { x: number; y: number; z: number };
}

export interface Pilot3DModel {
  group: THREE.Group;
  headPivot: THREE.Group;
  update(pose: Pilot3DPoseKind, params: Pilot3DPoseParams, dt: number, simTime: number): void;
  setTierAccent(hex: number): void;
  dispose(): void;
}

// Realistic ~1.78 m adult human proportions (feet soles at y = 0, facing -Z, +Y up, +X right)
const ANKLE_HEIGHT = 0.095;
const SHIN_LEN = 0.39;
const THIGH_LEN = 0.425;
const HIP_HALF_W = 0.102;
const SPINE_OFFSET_Y = 0.095;
const SHOULDER_OFFSET_X = 0.232;
const SHOULDER_OFFSET_Y = 0.372;
const UPPER_ARM_LEN = 0.305;
const FORE_ARM_LEN = 0.275;
const HEAD_PIVOT_Y = 0.478;

// O2 hose anchor ports in local parent spaces
const CHEST_HOSE_PORT_X = 0.072;
const CHEST_HOSE_PORT_Y = 0.242;
const CHEST_HOSE_PORT_Z = -0.145;
const CHIN_HOSE_PORT_X = 0.068;
const CHIN_HOSE_PORT_Y = 0.068;
const CHIN_HOSE_PORT_Z = -0.102;

// Disciplined PBR caps: zero white specular bloom blobs
const MIN_ROUGHNESS = 0.42;
const MAX_EMISSIVE = 0.85;

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const UNIT_X = new THREE.Vector3(1, 0, 0);
const TWO_PI = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return a + d * t;
}

function lerpVec3(out: THREE.Vector3, target: THREE.Vector3, t: number): void {
  out.x += (target.x - out.x) * t;
  out.y += (target.y - out.y) * t;
  out.z += (target.z - out.z) * t;
}

function lerpAngleVec3(out: THREE.Vector3, target: THREE.Vector3, t: number): void {
  out.x = lerpAngle(out.x, target.x, t);
  out.y = lerpAngle(out.y, target.y, t);
  out.z = lerpAngle(out.z, target.z, t);
}

function getSafePbrMaps(): CockpitPbrLibrary | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const probe = document.createElement('canvas');
  if (!probe.getContext || !probe.getContext('2d')) {
    return null;
  }
  return getCockpitPbrMaps();
}

interface PoseState {
  pelvisPos: THREE.Vector3;
  pelvisRot: THREE.Vector3;
  spineRot: THREE.Vector3;
  headRot: THREE.Vector3;
  leftFootPos: THREE.Vector3;
  rightFootPos: THREE.Vector3;
  leftFootRot: THREE.Vector3;
  rightFootRot: THREE.Vector3;
  leftHandPos: THREE.Vector3;
  rightHandPos: THREE.Vector3;
  leftHandRot: THREE.Vector3;
  rightHandRot: THREE.Vector3;
  leftElbowPole: THREE.Vector3;
  rightElbowPole: THREE.Vector3;
  leftKneePole: THREE.Vector3;
  rightKneePole: THREE.Vector3;
  fingerCurlL: number;
  fingerCurlR: number;
}

function createPoseState(): PoseState {
  return {
    pelvisPos: new THREE.Vector3(0, 0.892, 0),
    pelvisRot: new THREE.Vector3(),
    spineRot: new THREE.Vector3(-0.03, 0, 0),
    headRot: new THREE.Vector3(),
    leftFootPos: new THREE.Vector3(-0.138, ANKLE_HEIGHT, -0.02),
    rightFootPos: new THREE.Vector3(0.138, ANKLE_HEIGHT, 0.02),
    leftFootRot: new THREE.Vector3(0, 0.12, 0),
    rightFootRot: new THREE.Vector3(0, -0.12, 0),
    leftHandPos: new THREE.Vector3(-0.31, -0.1, -0.08),
    rightHandPos: new THREE.Vector3(0.31, -0.1, -0.06),
    leftHandRot: new THREE.Vector3(0.08, 0.25, -0.15),
    rightHandRot: new THREE.Vector3(0.08, -0.25, 0.15),
    leftElbowPole: new THREE.Vector3(-0.65, -0.42, 0.62),
    rightElbowPole: new THREE.Vector3(0.65, -0.42, 0.62),
    leftKneePole: new THREE.Vector3(-0.18, 0.05, -0.98),
    rightKneePole: new THREE.Vector3(0.18, 0.05, -0.98),
    fingerCurlL: 0.28,
    fingerCurlR: 0.28,
  };
}

function copyPoseState(dst: PoseState, src: PoseState): void {
  dst.pelvisPos.copy(src.pelvisPos);
  dst.pelvisRot.copy(src.pelvisRot);
  dst.spineRot.copy(src.spineRot);
  dst.headRot.copy(src.headRot);
  dst.leftFootPos.copy(src.leftFootPos);
  dst.rightFootPos.copy(src.rightFootPos);
  dst.leftFootRot.copy(src.leftFootRot);
  dst.rightFootRot.copy(src.rightFootRot);
  dst.leftHandPos.copy(src.leftHandPos);
  dst.rightHandPos.copy(src.rightHandPos);
  dst.leftHandRot.copy(src.leftHandRot);
  dst.rightHandRot.copy(src.rightHandRot);
  dst.leftElbowPole.copy(src.leftElbowPole);
  dst.rightElbowPole.copy(src.rightElbowPole);
  dst.leftKneePole.copy(src.leftKneePole);
  dst.rightKneePole.copy(src.rightKneePole);
  dst.fingerCurlL = src.fingerCurlL;
  dst.fingerCurlR = src.fingerCurlR;
}

function blendPoseState(dst: PoseState, target: PoseState, alpha: number): void {
  lerpVec3(dst.pelvisPos, target.pelvisPos, alpha);
  lerpAngleVec3(dst.pelvisRot, target.pelvisRot, alpha);
  lerpAngleVec3(dst.spineRot, target.spineRot, alpha);
  lerpAngleVec3(dst.headRot, target.headRot, alpha);
  lerpVec3(dst.leftFootPos, target.leftFootPos, alpha);
  lerpVec3(dst.rightFootPos, target.rightFootPos, alpha);
  lerpAngleVec3(dst.leftFootRot, target.leftFootRot, alpha);
  lerpAngleVec3(dst.rightFootRot, target.rightFootRot, alpha);
  lerpVec3(dst.leftHandPos, target.leftHandPos, alpha);
  lerpVec3(dst.rightHandPos, target.rightHandPos, alpha);
  lerpAngleVec3(dst.leftHandRot, target.leftHandRot, alpha);
  lerpAngleVec3(dst.rightHandRot, target.rightHandRot, alpha);
  lerpVec3(dst.leftElbowPole, target.leftElbowPole, alpha);
  lerpVec3(dst.rightElbowPole, target.rightElbowPole, alpha);
  lerpVec3(dst.leftKneePole, target.leftKneePole, alpha);
  lerpVec3(dst.rightKneePole, target.rightKneePole, alpha);
  dst.fingerCurlL = lerp(dst.fingerCurlL, target.fingerCurlL, alpha);
  dst.fingerCurlR = lerp(dst.fingerCurlR, target.fingerCurlR, alpha);
}

interface ArmRig {
  upperGroup: THREE.Group;
  elbowGroup: THREE.Group;
  foreGroup: THREE.Group;
  handGroup: THREE.Group;
  fingerBlockPivot: THREE.Group;
  thumbPivot: THREE.Group;
}

interface LegRig {
  thighGroup: THREE.Group;
  kneeGroup: THREE.Group;
  shinGroup: THREE.Group;
  bootGroup: THREE.Group;
}

/**
 * Builds a ribbed 3D O2 breathing hose geometry stretching from (0,0,0) to (0,1,0)
 * with subtle outward bow so it can be oriented & scaled zero-GC between ports.
 */
function buildRibbedHoseGeometry(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.055, 0.25, -0.058),
    new THREE.Vector3(0.072, 0.56, -0.088),
    new THREE.Vector3(0.044, 0.84, -0.052),
    new THREE.Vector3(0, 1, 0),
  ]);
  const tubularSegments = 48;
  const radialSegments = 10;
  const baseRadius = 0.0145;
  const geo = new THREE.TubeGeometry(curve, tubularSegments, baseRadius, radialSegments, false);
  const pos = geo.attributes.position;
  const p = new THREE.Vector3();
  const c = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const ringCount = 26;

  for (let i = 0; i <= tubularSegments; i++) {
    const u = i / tubularSegments;
    curve.getPointAt(u, c);
    // Taper corrugation smoothly at hose bayonet collars
    const endFade = Math.min(1, Math.min(u, 1 - u) * 8);
    const ribScale = 1 + 0.2 * endFade * Math.sin(u * ringCount * TWO_PI);
    for (let j = 0; j <= radialSegments; j++) {
      const idx = i * (radialSegments + 1) + j;
      p.fromBufferAttribute(pos, idx);
      offset.subVectors(p, c).multiplyScalar(ribScale);
      pos.setXYZ(idx, c.x + offset.x, c.y + offset.y, c.z + offset.z);
    }
  }
  geo.computeVertexNormals();
  return trackGeo(geo);
}

/**
 * Full articulated retro-1979 cosmic aerospace pilot model (~1.78 m tall)
 * with smooth exponential blending across all 5 procedural stances and zero
 * per-frame heap allocations in `update()`.
 */
export function createPilot3DModel(
  accentHex: number = CRAFT_SPECS.sol_drifter.accentColorHex
): Pilot3DModel {
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.push(m);
    return m;
  };

  const pbr = getSafePbrMaps();

  // Accent color state (zero-alloc mutation via setTierAccent)
  const accentColor = new THREE.Color(accentHex);
  const agsmGoldColor = new THREE.Color(0xf4c868);
  const ledWorkColor = new THREE.Color(accentHex);
  let activeAccentHex = accentHex;
  let disposed = false;

  // ── Disciplined PBR Materials (all roughness >= 0.42, emissiveIntensity <= 0.85) ──
  const suitMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x8e9db5,
      map: pbr?.silverLameFabric.map ?? null,
      roughnessMap: pbr?.silverLameFabric.roughnessMap ?? null,
      bumpMap: pbr?.silverLameFabric.bumpMap ?? null,
      bumpScale: 0.0045,
      metalness: 0.56,
      roughness: 0.48,
      envMapIntensity: 0.5,
      emissive: 0x080c16,
      emissiveIntensity: 0.04,
    })
  );

  const suitRibMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x222334,
      metalness: 0.3,
      roughness: 0.62,
      envMapIntensity: 0.42,
      emissiveIntensity: 0,
    })
  );

  const armorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2c3142,
      map: pbr?.brushedAluminum.map ?? null,
      roughnessMap: pbr?.brushedAluminum.roughnessMap ?? null,
      bumpMap: pbr?.brushedAluminum.bumpMap ?? null,
      bumpScale: 0.0034,
      metalness: 0.54,
      roughness: 0.48,
      envMapIntensity: 0.48,
      emissiveIntensity: 0,
    })
  );

  const leatherMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1f1928,
      map: pbr?.stitchedLeather.map ?? null,
      roughnessMap: pbr?.stitchedLeather.roughnessMap ?? null,
      bumpMap: pbr?.stitchedLeather.bumpMap ?? null,
      bumpScale: 0.005,
      metalness: 0.14,
      roughness: 0.72,
      envMapIntensity: 0.36,
      emissiveIntensity: 0,
    })
  );

  const trimBrassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc8ae78,
      metalness: 0.72,
      roughness: MIN_ROUGHNESS,
      envMapIntensity: 0.52,
      emissiveIntensity: 0,
    })
  );

  const gloveMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9aa9c0,
      map: pbr?.silverLameFabric.map ?? null,
      roughnessMap: pbr?.silverLameFabric.roughnessMap ?? null,
      bumpMap: pbr?.silverLameFabric.bumpMap ?? null,
      bumpScale: 0.004,
      metalness: 0.55,
      roughness: 0.44,
      envMapIntensity: 0.52,
      emissive: 0x090c18,
      emissiveIntensity: 0.05,
    })
  );

  const gripPadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x252436,
      map: pbr?.knurledGrip.map ?? null,
      roughnessMap: pbr?.knurledGrip.roughnessMap ?? null,
      bumpMap: pbr?.knurledGrip.bumpMap ?? null,
      bumpScale: 0.0048,
      metalness: 0.22,
      roughness: 0.76,
      envMapIntensity: 0.35,
      emissiveIntensity: 0,
    })
  );

  const helmetShellMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xc8ced8,
      metalness: 0.4,
      roughness: MIN_ROUGHNESS,
      envMapIntensity: 0.54,
      emissiveIntensity: 0,
    })
  );

  const visorMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x0d1528,
      metalness: 0.7,
      roughness: MIN_ROUGHNESS,
      iridescence: 0.92,
      iridescenceIOR: 1.48,
      iridescenceThicknessRange: [190, 520],
      clearcoat: 0.32,
      clearcoatRoughness: MIN_ROUGHNESS,
      envMapIntensity: 0.6,
      emissive: accentHex,
      emissiveIntensity: 0.08,
    })
  );

  const accentStripeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentHex,
      metalness: 0.32,
      roughness: 0.46,
      envMapIntensity: 0.45,
      emissive: accentHex,
      emissiveIntensity: 0.34,
    })
  );

  const o2LedMats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 4; i++) {
    o2LedMats.push(
      trackMat(
        new THREE.MeshStandardMaterial({
          color: accentHex,
          metalness: 0.2,
          roughness: 0.46,
          emissive: accentHex,
          emissiveIntensity: 0.62,
        })
      )
    );
  }

  const knuckleLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: accentHex,
      metalness: 0.2,
      roughness: 0.44,
      emissive: accentHex,
      emissiveIntensity: 0.54,
    })
  );

  const thrusterGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x1e2433,
      metalness: 0.32,
      roughness: 0.46,
      emissive: accentHex,
      emissiveIntensity: 0.14,
    })
  );

  const hoseMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262b38,
      metalness: 0.24,
      roughness: 0.58,
      envMapIntensity: 0.4,
      emissiveIntensity: 0,
    })
  );

  const group = new THREE.Group();
  group.name = 'pilot3d_root';

  // ── Pelvis / Hips Assembly ───────────────────────────────────────────
  const pelvisPivot = new THREE.Group();
  pelvisPivot.name = 'pilot3d_pelvis';
  pelvisPivot.position.set(0, 0.892, 0);
  group.add(pelvisPivot);

  const pelvisGeo = trackGeo(new THREE.CylinderGeometry(0.152, 0.132, 0.165, 16));
  pelvisGeo.scale(1.12, 1.0, 0.8);
  const pelvisMesh = new THREE.Mesh(pelvisGeo, suitMat);
  pelvisMesh.position.set(0, 0.015, 0);
  pelvisPivot.add(pelvisMesh);

  // Armored hip brief cap + utility belt
  const hipBriefGeo = trackGeo(new THREE.SphereGeometry(0.155, 16, 10, 0, TWO_PI, Math.PI * 0.46, Math.PI * 0.44));
  hipBriefGeo.scale(1.06, 0.82, 0.78);
  const hipBrief = new THREE.Mesh(hipBriefGeo, armorMat);
  hipBrief.position.set(0, 0.025, 0);
  pelvisPivot.add(hipBrief);

  const beltGeo = trackGeo(new THREE.CylinderGeometry(0.166, 0.166, 0.056, 20));
  beltGeo.scale(1.1, 1.0, 0.82);
  const beltMesh = new THREE.Mesh(beltGeo, leatherMat);
  beltMesh.position.set(0, 0.068, 0);
  pelvisPivot.add(beltMesh);

  const beltBuckleGeo = trackGeo(new THREE.BoxGeometry(0.072, 0.062, 0.024));
  const beltBuckle = new THREE.Mesh(beltBuckleGeo, armorMat);
  beltBuckle.position.set(0, 0.068, -0.14);
  pelvisPivot.add(beltBuckle);

  const bucklePinGeo = trackGeo(new THREE.BoxGeometry(0.044, 0.028, 0.016));
  const bucklePin = new THREE.Mesh(bucklePinGeo, trimBrassMat);
  bucklePin.position.set(0, 0.068, -0.15);
  pelvisPivot.add(bucklePin);

  // Side hip utility pouches
  const pouchGeo = trackGeo(new THREE.BoxGeometry(0.05, 0.09, 0.075));
  for (let side = -1; side <= 1; side += 2) {
    const pouch = new THREE.Mesh(pouchGeo, leatherMat);
    pouch.position.set(side * 0.185, 0.042, 0.01);
    pouch.rotation.z = side * 0.1;
    pelvisPivot.add(pouch);
  }

  // ── Spine / Sculpted Torso Assembly ──────────────────────────────────
  const spinePivot = new THREE.Group();
  spinePivot.name = 'pilot3d_spine';
  spinePivot.position.set(0, SPINE_OFFSET_Y, 0);
  pelvisPivot.add(spinePivot);

  // Flexible ribbed waist bellows bridging pelvis to torso cuirass
  const waistBellowsGeo = trackGeo(new THREE.CylinderGeometry(0.148, 0.142, 0.12, 16));
  waistBellowsGeo.scale(1.06, 1.0, 0.78);
  const waistBellows = new THREE.Mesh(waistBellowsGeo, suitRibMat);
  waistBellows.position.set(0, 0.048, 0);
  spinePivot.add(waistBellows);

  const waistRingGeo = trackGeo(new THREE.TorusGeometry(0.146, 0.011, 8, 22));
  waistRingGeo.scale(1.08, 0.78, 1.0);
  waistRingGeo.rotateX(Math.PI * 0.5);
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(waistRingGeo, armorMat);
    ring.position.set(0, 0.018 + i * 0.032, 0);
    spinePivot.add(ring);
  }

  // Contoured anatomical torso shell via LatheGeometry
  const torsoProfile = [
    new THREE.Vector2(0.01, 0.085),
    new THREE.Vector2(0.145, 0.088),
    new THREE.Vector2(0.162, 0.155),
    new THREE.Vector2(0.188, 0.255),
    new THREE.Vector2(0.205, 0.345),
    new THREE.Vector2(0.192, 0.405),
    new THREE.Vector2(0.132, 0.436),
    new THREE.Vector2(0.01, 0.438),
  ];
  const torsoGeo = trackGeo(new THREE.LatheGeometry(torsoProfile, 22));
  torsoGeo.scale(1.13, 1.0, 0.72);
  const torsoMesh = new THREE.Mesh(torsoGeo, suitMat);
  spinePivot.add(torsoMesh);

  // Chest breathing expansion wrapper
  const chestGroup = new THREE.Group();
  chestGroup.name = 'pilot3d_chest_armor';
  spinePivot.add(chestGroup);

  // Front contoured breastplate armor
  const plateShape = new THREE.Shape();
  plateShape.moveTo(-0.125, -0.095);
  plateShape.quadraticCurveTo(0, -0.118, 0.125, -0.095);
  plateShape.lineTo(0.155, 0.03);
  plateShape.quadraticCurveTo(0.14, 0.11, 0.068, 0.115);
  plateShape.quadraticCurveTo(0, 0.085, -0.068, 0.115);
  plateShape.quadraticCurveTo(-0.14, 0.11, -0.155, 0.03);
  plateShape.closePath();
  const chestPlateGeo = trackGeo(
    new THREE.ExtrudeGeometry(plateShape, {
      depth: 0.028,
      bevelEnabled: true,
      bevelThickness: 0.012,
      bevelSize: 0.012,
      bevelSegments: 2,
    })
  );
  const chestPlate = new THREE.Mesh(chestPlateGeo, armorMat);
  chestPlate.position.set(0, 0.278, -0.138);
  chestPlate.rotation.x = 0.08;
  chestGroup.add(chestPlate);

  // Subtle retro G-suit chest bladders
  const chestBladderGeo = trackGeo(new THREE.CapsuleGeometry(0.034, 0.095, 5, 10));
  for (let side = -1; side <= 1; side += 2) {
    const bladder = new THREE.Mesh(chestBladderGeo, suitRibMat);
    bladder.position.set(side * 0.088, 0.265, -0.145);
    bladder.rotation.z = side * 0.12;
    bladder.rotation.x = 0.1;
    bladder.scale.set(1.0, 1.0, 0.56);
    chestGroup.add(bladder);
  }

  // Stitched G-suit shoulder harness straps & sternum buckle
  const strapGeo = trackGeo(new THREE.BoxGeometry(0.044, 0.34, 0.018));
  const topStrapGeo = trackGeo(new THREE.BoxGeometry(0.046, 0.02, 0.22));
  for (let side = -1; side <= 1; side += 2) {
    const frontStrap = new THREE.Mesh(strapGeo, leatherMat);
    frontStrap.position.set(side * 0.116, 0.258, -0.134);
    frontStrap.rotation.z = side * -0.09;
    frontStrap.rotation.x = 0.1;
    chestGroup.add(frontStrap);

    const overStrap = new THREE.Mesh(topStrapGeo, leatherMat);
    overStrap.position.set(side * 0.122, 0.422, -0.005);
    overStrap.rotation.x = 0.06;
    chestGroup.add(overStrap);
  }

  const sternumStrapGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.038, 0.022));
  const sternumStrap = new THREE.Mesh(sternumStrapGeo, leatherMat);
  sternumStrap.position.set(0, 0.295, -0.148);
  chestGroup.add(sternumStrap);

  // Chest life-support mini telemetry pack + 4 glowing O2-pressure LED strips + brass hose port
  const chestBoxGeo = trackGeo(new THREE.BoxGeometry(0.142, 0.092, 0.038));
  const chestBox = new THREE.Mesh(chestBoxGeo, armorMat);
  chestBox.position.set(0, 0.245, -0.158);
  chestGroup.add(chestBox);

  const ledRecessGeo = trackGeo(new THREE.BoxGeometry(0.082, 0.022, 0.01));
  const ledRecess = new THREE.Mesh(ledRecessGeo, suitRibMat);
  ledRecess.position.set(-0.018, 0.262, -0.176);
  chestGroup.add(ledRecess);

  const o2LedSegGeo = trackGeo(new THREE.BoxGeometry(0.014, 0.013, 0.008));
  const o2LedMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const seg = new THREE.Mesh(o2LedSegGeo, o2LedMats[i]);
    seg.position.set(-0.045 + i * 0.018, 0.262, -0.18);
    chestGroup.add(seg);
    o2LedMeshes.push(seg);
  }

  // Brass chest pressure dial bezel & quick-release buckle accent
  const dialRingGeo = trackGeo(new THREE.TorusGeometry(0.017, 0.0038, 8, 16));
  const dialRing = new THREE.Mesh(dialRingGeo, trimBrassMat);
  dialRing.position.set(-0.032, 0.228, -0.178);
  chestGroup.add(dialRing);

  const hosePortGeo = trackGeo(new THREE.CylinderGeometry(0.019, 0.022, 0.03, 12));
  hosePortGeo.rotateX(Math.PI * 0.5);
  const chestHosePort = new THREE.Mesh(hosePortGeo, trimBrassMat);
  chestHosePort.position.set(CHEST_HOSE_PORT_X, CHEST_HOSE_PORT_Y, CHEST_HOSE_PORT_Z - 0.028);
  chestGroup.add(chestHosePort);

  // Subtle horizontal accent trim bar across chest pack
  const chestAccentGeo = trackGeo(new THREE.BoxGeometry(0.128, 0.009, 0.01));
  const chestAccentBar = new THREE.Mesh(chestAccentGeo, accentStripeMat);
  chestAccentBar.position.set(0, 0.211, -0.178);
  chestGroup.add(chestAccentBar);

  // ── Back Thruster / Parachute Pack (heroic rear chase silhouette!) ───
  const packGroup = new THREE.Group();
  packGroup.name = 'pilot3d_backpack';
  packGroup.position.set(0, 0.258, 0.165);
  spinePivot.add(packGroup);

  const packShape = new THREE.Shape();
  packShape.moveTo(-0.125, -0.155);
  packShape.lineTo(0.125, -0.155);
  packShape.lineTo(0.155, 0.045);
  packShape.lineTo(0.122, 0.16);
  packShape.lineTo(-0.122, 0.16);
  packShape.lineTo(-0.155, 0.045);
  packShape.closePath();
  const packGeo = trackGeo(
    new THREE.ExtrudeGeometry(packShape, {
      depth: 0.095,
      bevelEnabled: true,
      bevelThickness: 0.018,
      bevelSize: 0.016,
      bevelSegments: 2,
    })
  );
  const packMesh = new THREE.Mesh(packGeo, armorMat);
  packMesh.position.set(0, 0, -0.02);
  packGroup.add(packMesh);

  // Parachute upper riser canister
  const chuteGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.056, 0.22, 12));
  chuteGeo.rotateZ(Math.PI * 0.5);
  const chuteRoll = new THREE.Mesh(chuteGeo, leatherMat);
  chuteRoll.position.set(0, 0.158, 0.02);
  packGroup.add(chuteRoll);

  // Tier-accent vertical/chevron pack stripe
  const packStripeGeo = trackGeo(new THREE.BoxGeometry(0.048, 0.245, 0.016));
  const packStripe = new THREE.Mesh(packStripeGeo, accentStripeMat);
  packStripe.position.set(0, -0.005, 0.092);
  packGroup.add(packStripe);

  const packChevronGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.018, 0.016));
  for (let side = -1; side <= 1; side += 2) {
    const chev = new THREE.Mesh(packChevronGeo, accentStripeMat);
    chev.position.set(side * 0.055, 0.088, 0.092);
    chev.rotation.z = side * -0.45;
    packGroup.add(chev);
  }

  // Twin side radiator louver slats
  const ventGeo = trackGeo(new THREE.BoxGeometry(0.014, 0.018, 0.068));
  for (let side = -1; side <= 1; side += 2) {
    for (let k = 0; k < 4; k++) {
      const vent = new THREE.Mesh(ventGeo, suitRibMat);
      vent.position.set(side * 0.162, -0.05 + k * 0.036, 0.026);
      packGroup.add(vent);
    }
  }

  // Twin angled micro-RCS thruster pods & glowing nozzles
  const thrusterPodGeo = trackGeo(new THREE.CylinderGeometry(0.034, 0.044, 0.095, 12));
  const thrusterGlowGeo = trackGeo(new THREE.CircleGeometry(0.03, 12));
  thrusterGlowGeo.rotateX(Math.PI * 0.5);
  const thrusterTrimGeo = trackGeo(new THREE.TorusGeometry(0.042, 0.0055, 6, 14));
  thrusterTrimGeo.rotateX(Math.PI * 0.5);
  for (let side = -1; side <= 1; side += 2) {
    const pod = new THREE.Group();
    pod.position.set(side * 0.102, -0.15, 0.055);
    pod.rotation.x = 0.24;
    pod.rotation.z = side * 0.18;
    const nozzle = new THREE.Mesh(thrusterPodGeo, suitRibMat);
    pod.add(nozzle);
    const rim = new THREE.Mesh(thrusterTrimGeo, trimBrassMat);
    rim.position.y = -0.045;
    pod.add(rim);
    const glow = new THREE.Mesh(thrusterGlowGeo, thrusterGlowMat);
    glow.position.y = -0.048;
    pod.add(glow);
    packGroup.add(pod);
  }

  // Tiny dorsal telemetry stub antenna on left shoulder of pack
  const packAntGeo = trackGeo(new THREE.CylinderGeometry(0.004, 0.007, 0.16, 6));
  const packAnt = new THREE.Mesh(packAntGeo, trimBrassMat);
  packAnt.position.set(-0.11, 0.23, 0.04);
  packAnt.rotation.z = 0.14;
  packAnt.rotation.x = 0.16;
  packGroup.add(packAnt);

  // ── Neck Seal Collar ─────────────────────────────────────────────────
  const neckBellowsGeo = trackGeo(new THREE.CylinderGeometry(0.088, 0.106, 0.068, 18));
  const neckBellows = new THREE.Mesh(neckBellowsGeo, suitRibMat);
  neckBellows.position.set(0, 0.452, -0.004);
  spinePivot.add(neckBellows);

  const collarRingGeo = trackGeo(new THREE.TorusGeometry(0.112, 0.016, 10, 24));
  collarRingGeo.rotateX(Math.PI * 0.5);
  const collarRing = new THREE.Mesh(collarRingGeo, armorMat);
  collarRing.position.set(0, 0.436, -0.004);
  spinePivot.add(collarRing);

  const collarTrimGeo = trackGeo(new THREE.TorusGeometry(0.114, 0.0048, 6, 24));
  collarTrimGeo.rotateX(Math.PI * 0.5);
  const collarTrim = new THREE.Mesh(collarTrimGeo, trimBrassMat);
  collarTrim.position.set(0, 0.448, -0.004);
  spinePivot.add(collarTrim);

  // ── Head & Sculpted Retro-1979 Aerospace Helmet (~1.78 m top apex) ───
  const headPivot = new THREE.Group();
  headPivot.name = 'pilot3d_head';
  headPivot.position.set(0, HEAD_PIVOT_Y, 0);
  spinePivot.add(headPivot);

  const helmetCenterY = 0.165;
  const helmetCenterZ = -0.006;

  // Spherical helmet shell scaled slightly for realistic aerospace profile
  const helmetGeo = trackGeo(new THREE.SphereGeometry(0.132, 26, 20));
  helmetGeo.scale(0.95, 1.03, 1.09);
  const helmetShell = new THREE.Mesh(helmetGeo, helmetShellMat);
  helmetShell.position.set(0, helmetCenterY, helmetCenterZ);
  headPivot.add(helmetShell);

  // Lower helmet jaw seal & neck flare ring
  const jawRingGeo = trackGeo(new THREE.TorusGeometry(0.098, 0.016, 8, 20));
  jawRingGeo.rotateX(Math.PI * 0.5);
  const jawRing = new THREE.Mesh(jawRingGeo, armorMat);
  jawRing.position.set(0, 0.044, helmetCenterZ);
  headPivot.add(jawRing);

  // Dark tinted iridescent polycarbonate visor facing -Z (phi centered at 1.5 * PI)
  const visorGeo = trackGeo(
    new THREE.SphereGeometry(0.1355, 24, 16, 1.5 * Math.PI - 0.94, 1.88, 0.72, 1.16)
  );
  visorGeo.scale(0.955, 1.03, 1.095);
  const visorMesh = new THREE.Mesh(visorGeo, visorMat);
  visorMesh.position.set(0, helmetCenterY, helmetCenterZ);
  headPivot.add(visorMesh);

  // Subtle visor brow seal rim & chin guard bar
  const browRimGeo = trackGeo(new THREE.TorusGeometry(0.122, 0.0085, 8, 18, Math.PI * 0.68));
  browRimGeo.rotateX(Math.PI * 0.5 - 0.36);
  browRimGeo.rotateZ(-Math.PI * 0.84);
  const browRim = new THREE.Mesh(browRimGeo, armorMat);
  browRim.position.set(0, helmetCenterY + 0.025, helmetCenterZ - 0.014);
  headPivot.add(browRim);

  const chinGuardGeo = trackGeo(new THREE.BoxGeometry(0.118, 0.036, 0.056));
  const chinGuard = new THREE.Mesh(chinGuardGeo, armorMat);
  chinGuard.position.set(0, helmetCenterY - 0.098, helmetCenterZ - 0.112);
  chinGuard.rotation.x = 0.28;
  headPivot.add(chinGuard);

  // Helmet lower-right chin bayonet port for ribbed O2 breathing hose
  const chinPortGeo = trackGeo(new THREE.CylinderGeometry(0.017, 0.02, 0.032, 12));
  chinPortGeo.rotateX(Math.PI * 0.35);
  const chinPort = new THREE.Mesh(chinPortGeo, trimBrassMat);
  chinPort.position.set(CHIN_HOSE_PORT_X, CHIN_HOSE_PORT_Y, CHIN_HOSE_PORT_Z);
  headPivot.add(chinPort);

  // Tier-accent helmet crest stripe running sagittally over crown
  const crestPoints = [
    new THREE.Vector3(0, helmetCenterY + 0.092, helmetCenterZ - 0.112),
    new THREE.Vector3(0, helmetCenterY + 0.136, helmetCenterZ - 0.048),
    new THREE.Vector3(0, helmetCenterY + 0.145, helmetCenterZ + 0.012),
    new THREE.Vector3(0, helmetCenterY + 0.122, helmetCenterZ + 0.088),
    new THREE.Vector3(0, helmetCenterY + 0.046, helmetCenterZ + 0.138),
  ];
  const crestCurve = new THREE.CatmullRomCurve3(crestPoints);
  const crestGeo = trackGeo(new THREE.TubeGeometry(crestCurve, 18, 0.0115, 6, false));
  crestGeo.scale(1.65, 1.0, 1.0);
  const crestMesh = new THREE.Mesh(crestGeo, accentStripeMat);
  headPivot.add(crestMesh);

  // Acoustic ear-cups (left & right) + retro comm stub antenna on left cup
  const earCupGeo = trackGeo(new THREE.CylinderGeometry(0.046, 0.048, 0.026, 16));
  earCupGeo.rotateZ(Math.PI * 0.5);
  const earRimGeo = trackGeo(new THREE.TorusGeometry(0.046, 0.0055, 6, 18));
  earRimGeo.rotateY(Math.PI * 0.5);
  for (let side = -1; side <= 1; side += 2) {
    const cup = new THREE.Mesh(earCupGeo, armorMat);
    cup.position.set(side * 0.126, helmetCenterY - 0.008, helmetCenterZ + 0.012);
    headPivot.add(cup);

    const rim = new THREE.Mesh(earRimGeo, trimBrassMat);
    rim.position.set(side * 0.138, helmetCenterY - 0.008, helmetCenterZ + 0.012);
    headPivot.add(rim);

    const capDotGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.01, 10));
    capDotGeo.rotateZ(Math.PI * 0.5);
    const capDot = new THREE.Mesh(capDotGeo, accentStripeMat);
    capDot.position.set(side * 0.141, helmetCenterY - 0.008, helmetCenterZ + 0.012);
    headPivot.add(capDot);
  }

  const earAntGeo = trackGeo(new THREE.CylinderGeometry(0.0028, 0.0046, 0.12, 6));
  const earAnt = new THREE.Mesh(earAntGeo, armorMat);
  earAnt.position.set(-0.138, helmetCenterY + 0.068, helmetCenterZ + 0.024);
  earAnt.rotation.x = 0.24;
  headPivot.add(earAnt);

  // ── Dynamic Ribbed O2 Breathing Hose (mounted in spinePivot space) ───
  const hoseGeo = buildRibbedHoseGeometry(trackGeo);
  const hoseMesh = new THREE.Mesh(hoseGeo, hoseMat);
  hoseMesh.name = 'pilot3d_o2_hose';
  spinePivot.add(hoseMesh);

  // ── Shared Limb Geometries ───────────────────────────────────────────
  // Oriented downward from y=0 to y=-len so local +Y points back toward parent joint
  const upperArmGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.047, UPPER_ARM_LEN, 12));
  upperArmGeo.translate(0, -UPPER_ARM_LEN * 0.5, 0);
  const foreArmGeo = trackGeo(new THREE.CylinderGeometry(0.046, 0.036, FORE_ARM_LEN, 12));
  foreArmGeo.translate(0, -FORE_ARM_LEN * 0.5, 0);
  const shoulderCapGeo = trackGeo(new THREE.SphereGeometry(0.066, 12, 10));
  const elbowBallGeo = trackGeo(new THREE.SphereGeometry(0.045, 10, 8));
  const elbowPadGeo = trackGeo(new THREE.BoxGeometry(0.064, 0.072, 0.034));
  const armSeamGeo = trackGeo(new THREE.TorusGeometry(0.048, 0.007, 6, 14));
  armSeamGeo.rotateX(Math.PI * 0.5);
  const wristCuffGeo = trackGeo(new THREE.CylinderGeometry(0.044, 0.04, 0.083, 12));
  const wristPipeGeo = trackGeo(new THREE.TorusGeometry(0.043, 0.0045, 6, 14));
  wristPipeGeo.rotateX(Math.PI * 0.5);
  const watchBezelGeo = trackGeo(new THREE.BoxGeometry(0.034, 0.024, 0.012));
  const watchFaceGeo = trackGeo(new THREE.BoxGeometry(0.026, 0.012, 0.006));

  // Hand palm + fingers silhouette + thumb + non-blooming knuckle LED bead
  const palmGeo = trackGeo(new THREE.BoxGeometry(0.082, 0.084, 0.032));
  const palmPadGeo = trackGeo(new THREE.BoxGeometry(0.072, 0.066, 0.014));
  const fingerGeo = trackGeo(new THREE.CapsuleGeometry(0.0105, 0.056, 4, 6));
  const thumbGeo = trackGeo(new THREE.CapsuleGeometry(0.0125, 0.044, 4, 6));
  const knuckleBeadGeo = trackGeo(new THREE.BoxGeometry(0.054, 0.011, 0.012));

  // Leg geometries (y=0 to y=-len)
  const thighGeo = trackGeo(new THREE.CylinderGeometry(0.084, 0.064, THIGH_LEN, 14));
  thighGeo.translate(0, -THIGH_LEN * 0.5, 0);
  const thighBladderGeo = trackGeo(new THREE.CapsuleGeometry(0.042, 0.16, 4, 8));
  const thighStrapGeo = trackGeo(new THREE.TorusGeometry(0.075, 0.009, 6, 16));
  thighStrapGeo.rotateX(Math.PI * 0.5);
  const kneeBallGeo = trackGeo(new THREE.SphereGeometry(0.062, 12, 10));
  const kneePadGeo = trackGeo(new THREE.CylinderGeometry(0.048, 0.044, 0.034, 8));
  kneePadGeo.rotateX(Math.PI * 0.5);
  const shinGeo = trackGeo(new THREE.CylinderGeometry(0.062, 0.046, SHIN_LEN, 14));
  shinGeo.translate(0, -SHIN_LEN * 0.5, 0);
  const shinGuardGeo = trackGeo(new THREE.BoxGeometry(0.066, 0.23, 0.03));
  const ankleRingGeo = trackGeo(new THREE.TorusGeometry(0.05, 0.0095, 6, 14));
  ankleRingGeo.rotateX(Math.PI * 0.5);

  // Retro-1979 chunky magnetic aerospace boot (ankle at y=0, sole bottom at y=-ANKLE_HEIGHT)
  const bootUpperGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.062, 0.115, 12));
  const bootToeGeo = trackGeo(new THREE.BoxGeometry(0.112, 0.072, 0.185));
  const bootSoleGeo = trackGeo(new THREE.BoxGeometry(0.122, 0.032, 0.258));
  const bootHeelGeo = trackGeo(new THREE.BoxGeometry(0.108, 0.068, 0.088));
  const bootBuckleGeo = trackGeo(new THREE.TorusGeometry(0.059, 0.0085, 6, 14));
  bootBuckleGeo.rotateX(Math.PI * 0.5);
  const bootStripeGeo = trackGeo(new THREE.BoxGeometry(0.124, 0.011, 0.085));

  function buildArm(side: -1 | 1): ArmRig {
    const upperGroup = new THREE.Group();
    upperGroup.name = side < 0 ? 'pilot3d_arm_upper_l' : 'pilot3d_arm_upper_r';
    spinePivot.add(upperGroup);

    const shoulderCap = new THREE.Mesh(shoulderCapGeo, armorMat);
    shoulderCap.scale.set(1.06, 0.94, 1.02);
    upperGroup.add(shoulderCap);

    const upperMesh = new THREE.Mesh(upperArmGeo, suitMat);
    upperGroup.add(upperMesh);

    const bicepSeam = new THREE.Mesh(armSeamGeo, suitRibMat);
    bicepSeam.position.y = -UPPER_ARM_LEN * 0.42;
    upperGroup.add(bicepSeam);

    const elbowGroup = new THREE.Group();
    elbowGroup.name = side < 0 ? 'pilot3d_elbow_l' : 'pilot3d_elbow_r';
    spinePivot.add(elbowGroup);

    const elbowBall = new THREE.Mesh(elbowBallGeo, suitRibMat);
    elbowGroup.add(elbowBall);

    const elbowPad = new THREE.Mesh(elbowPadGeo, armorMat);
    elbowPad.position.set(0, 0, 0.036);
    elbowGroup.add(elbowPad);

    const foreGroup = new THREE.Group();
    foreGroup.name = side < 0 ? 'pilot3d_arm_fore_l' : 'pilot3d_arm_fore_r';
    spinePivot.add(foreGroup);

    const foreMesh = new THREE.Mesh(foreArmGeo, suitMat);
    foreGroup.add(foreMesh);

    const wristCuff = new THREE.Mesh(wristCuffGeo, leatherMat);
    wristCuff.position.y = -FORE_ARM_LEN + 0.0285;
    foreGroup.add(wristCuff);

    const wristPipe = new THREE.Mesh(wristPipeGeo, trimBrassMat);
    wristPipe.position.y = -FORE_ARM_LEN + 0.068;
    foreGroup.add(wristPipe);

    // Subtle 1979 LED wristwatch on left cuff (matching cockpit ikHands.ts)
    if (side < 0) {
      const watch = new THREE.Mesh(watchBezelGeo, armorMat);
      watch.position.set(0, -FORE_ARM_LEN + 0.044, 0.042);
      foreGroup.add(watch);
      const watchFace = new THREE.Mesh(watchFaceGeo, o2LedMats[0]);
      watchFace.position.set(0, -FORE_ARM_LEN + 0.044, 0.048);
      foreGroup.add(watchFace);
    }

    const handGroup = new THREE.Group();
    handGroup.name = side < 0 ? 'pilot3d_hand_l' : 'pilot3d_hand_r';
    spinePivot.add(handGroup);

    const palm = new THREE.Mesh(palmGeo, gloveMat);
    palm.position.set(0, -0.044, 0);
    handGroup.add(palm);

    const palmPad = new THREE.Mesh(palmPadGeo, gripPadMat);
    palmPad.position.set(0, -0.044, -0.015);
    handGroup.add(palmPad);

    // Non-blooming dorsal knuckle LED bead
    const knuckleLed = new THREE.Mesh(knuckleBeadGeo, knuckleLedMat);
    knuckleLed.position.set(0, -0.072, 0.018);
    handGroup.add(knuckleLed);

    // Articulated 4-finger silhouette block
    const fingerBlockPivot = new THREE.Group();
    fingerBlockPivot.position.set(0, -0.084, 0);
    handGroup.add(fingerBlockPivot);
    const fXOffsets = [-0.03, -0.01, 0.01, 0.028];
    const fScaleY = [0.95, 1.06, 0.98, 0.78];
    for (let i = 0; i < 4; i++) {
      const digit = new THREE.Mesh(fingerGeo, gloveMat);
      digit.scale.set(0.95, fScaleY[i], 0.95);
      digit.position.set(fXOffsets[i], -0.032 * fScaleY[i], 0);
      fingerBlockPivot.add(digit);
    }

    // Opposable angled thumb
    const thumbPivot = new THREE.Group();
    thumbPivot.position.set(side * -0.042, -0.044, -0.008);
    thumbPivot.rotation.z = side * -0.58;
    thumbPivot.rotation.x = -0.3;
    handGroup.add(thumbPivot);
    const thumbMesh = new THREE.Mesh(thumbGeo, gloveMat);
    thumbMesh.position.set(0, -0.024, 0);
    thumbPivot.add(thumbMesh);

    return { upperGroup, elbowGroup, foreGroup, handGroup, fingerBlockPivot, thumbPivot };
  }

  function buildLeg(side: -1 | 1): LegRig {
    const thighGroup = new THREE.Group();
    thighGroup.name = side < 0 ? 'pilot3d_thigh_l' : 'pilot3d_thigh_r';
    group.add(thighGroup);

    const thighMesh = new THREE.Mesh(thighGeo, suitMat);
    thighGroup.add(thighMesh);

    const bladder = new THREE.Mesh(thighBladderGeo, suitRibMat);
    bladder.position.set(0, -THIGH_LEN * 0.5, -0.05);
    bladder.scale.set(1.18, 1.0, 0.52);
    thighGroup.add(bladder);

    const strap = new THREE.Mesh(thighStrapGeo, leatherMat);
    strap.position.set(0, -THIGH_LEN * 0.36, 0);
    thighGroup.add(strap);

    const kneeGroup = new THREE.Group();
    kneeGroup.name = side < 0 ? 'pilot3d_knee_l' : 'pilot3d_knee_r';
    group.add(kneeGroup);

    const kneeBall = new THREE.Mesh(kneeBallGeo, suitRibMat);
    kneeGroup.add(kneeBall);

    const kneePad = new THREE.Mesh(kneePadGeo, armorMat);
    kneePad.position.set(0, 0, -0.048);
    kneeGroup.add(kneePad);

    const shinGroup = new THREE.Group();
    shinGroup.name = side < 0 ? 'pilot3d_shin_l' : 'pilot3d_shin_r';
    group.add(shinGroup);

    const shinMesh = new THREE.Mesh(shinGeo, suitMat);
    shinGroup.add(shinMesh);

    const shinGuard = new THREE.Mesh(shinGuardGeo, armorMat);
    shinGuard.position.set(0, -SHIN_LEN * 0.48, -0.044);
    shinGroup.add(shinGuard);

    const ankleRing = new THREE.Mesh(ankleRingGeo, suitRibMat);
    ankleRing.position.set(0, -SHIN_LEN + 0.036, 0);
    shinGroup.add(ankleRing);

    // Chunky magnetic retro-1979 aerospace flight boot (sole strictly at y = -ANKLE_HEIGHT)
    const bootGroup = new THREE.Group();
    bootGroup.name = side < 0 ? 'pilot3d_boot_l' : 'pilot3d_boot_r';
    group.add(bootGroup);

    const bootUpper = new THREE.Mesh(bootUpperGeo, leatherMat);
    bootUpper.position.set(0, 0.015, 0.004);
    bootGroup.add(bootUpper);

    const bootBuckle = new THREE.Mesh(bootBuckleGeo, trimBrassMat);
    bootBuckle.position.set(0, 0.056, 0.004);
    bootGroup.add(bootBuckle);

    const bootToe = new THREE.Mesh(bootToeGeo, armorMat);
    bootToe.position.set(0, -ANKLE_HEIGHT + 0.062, -0.068);
    bootGroup.add(bootToe);

    const bootHeel = new THREE.Mesh(bootHeelGeo, armorMat);
    bootHeel.position.set(0, -ANKLE_HEIGHT + 0.062, 0.042);
    bootGroup.add(bootHeel);

    const bootSole = new THREE.Mesh(bootSoleGeo, gripPadMat);
    bootSole.position.set(0, -ANKLE_HEIGHT + 0.016, -0.04);
    bootGroup.add(bootSole);

    const bootStripe = new THREE.Mesh(bootStripeGeo, accentStripeMat);
    bootStripe.position.set(0, -ANKLE_HEIGHT + 0.042, 0.012);
    bootGroup.add(bootStripe);

    return { thighGroup, kneeGroup, shinGroup, bootGroup };
  }

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);
  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);

  // Batch static same-material sub-meshes within each rigid articulated frame.
  const sharedBootFingerGeos = new Set<THREE.BufferGeometry>([
    bootToeGeo,
    bootHeelGeo,
    fingerGeo,
  ]);
  batchStaticSubtree(pelvisPivot, {
    protectedObjects: new Set([spinePivot]),
    disposableGeometries: ownedGeometries,
  });
  batchStaticSubtree(spinePivot, {
    protectedObjects: new Set([
      chestGroup,
      packGroup,
      headPivot,
      hoseMesh,
      leftArm.upperGroup,
      leftArm.elbowGroup,
      leftArm.foreGroup,
      leftArm.handGroup,
      rightArm.upperGroup,
      rightArm.elbowGroup,
      rightArm.foreGroup,
      rightArm.handGroup,
    ]),
    disposableGeometries: ownedGeometries,
  });
  batchStaticSubtree(chestGroup, {
    protectedObjects: new Set(o2LedMeshes),
    disposableGeometries: ownedGeometries,
  });
  batchStaticSubtree(packGroup, { disposableGeometries: ownedGeometries });
  batchStaticSubtree(headPivot, { disposableGeometries: ownedGeometries });
  batchStaticSubtree(leftLeg.bootGroup, {
    disposableGeometries: ownedGeometries,
    sharedCacheGeometries: sharedBootFingerGeos,
  });
  batchStaticSubtree(rightLeg.bootGroup, { disposableGeometries: ownedGeometries });
  batchStaticSubtree(leftArm.fingerBlockPivot, {
    disposableGeometries: ownedGeometries,
    sharedCacheGeometries: sharedBootFingerGeos,
  });
  batchStaticSubtree(rightArm.fingerBlockPivot, { disposableGeometries: ownedGeometries });

  // ── Zero-GC Animation State & Pre-Allocated Scratch Math ─────────────
  const currentPose = createPoseState();
  const targetPose = createPoseState();
  let firstUpdate = true;

  const tmpQuatPelvis = new THREE.Quaternion();
  const tmpQuatHead = new THREE.Quaternion();
  const tmpPelvisQuatT = new THREE.Quaternion();
  const tmpSpineQuatT = new THREE.Quaternion();
  const tmpSpineWorldQuat = new THREE.Quaternion();
  const tmpSpineInvQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  const tmpHipL = new THREE.Vector3();
  const tmpHipR = new THREE.Vector3();
  const tmpShL = new THREE.Vector3();
  const tmpShR = new THREE.Vector3();
  const tmpBoomL = new THREE.Vector3();
  const tmpBoomR = new THREE.Vector3();
  const tmpBoomMid = new THREE.Vector3();
  const tmpSpineOrigin = new THREE.Vector3();

  const ikDiff = new THREE.Vector3();
  const ikDir = new THREE.Vector3();
  const ikPoleAdjusted = new THREE.Vector3();
  const ikBendDir = new THREE.Vector3();
  const ikJoint = new THREE.Vector3();
  const ikUpAxis = new THREE.Vector3();
  const ikRightAxis = new THREE.Vector3();
  const ikZAxis = new THREE.Vector3();
  const ikBasisMat = new THREE.Matrix4();
  const ikBisector = new THREE.Vector3();
  const ikParentDir = new THREE.Vector3();
  const ikChildDir = new THREE.Vector3();

  const hoseStart = new THREE.Vector3(CHEST_HOSE_PORT_X, CHEST_HOSE_PORT_Y, CHEST_HOSE_PORT_Z - 0.036);
  const hoseEnd = new THREE.Vector3();
  const hoseDelta = new THREE.Vector3();
  const hoseDir = new THREE.Vector3();

  function orientSegment(
    obj: THREE.Object3D,
    parentPos: THREE.Vector3,
    childPos: THREE.Vector3,
    backDirHint: THREE.Vector3
  ): void {
    obj.position.copy(parentPos);
    // Limb mesh runs y=0 down to y=-len, so local +Y points back toward parent
    ikUpAxis.subVectors(parentPos, childPos);
    const len = ikUpAxis.length();
    if (len < 1e-5) return;
    ikUpAxis.multiplyScalar(1 / len);

    const d = ikUpAxis.dot(backDirHint);
    ikZAxis.copy(backDirHint).addScaledVector(ikUpAxis, -d);
    if (ikZAxis.lengthSq() < 1e-6) {
      ikZAxis.crossVectors(UNIT_X, ikUpAxis);
      if (ikZAxis.lengthSq() < 1e-6) {
        ikZAxis.set(0, 0, 1);
      }
    }
    ikZAxis.normalize();
    ikRightAxis.crossVectors(ikUpAxis, ikZAxis).normalize();
    ikZAxis.crossVectors(ikRightAxis, ikUpAxis).normalize();

    ikBasisMat.makeBasis(ikRightAxis, ikUpAxis, ikZAxis);
    obj.quaternion.setFromRotationMatrix(ikBasisMat);
  }

  function solveTwoBoneIK(
    parentJoint: THREE.Vector3,
    targetJoint: THREE.Vector3,
    upperLen: number,
    lowerLen: number,
    poleDir: THREE.Vector3,
    upperObj: THREE.Group,
    midObj: THREE.Group,
    lowerObj: THREE.Group,
    padFacesBack: boolean
  ): void {
    ikDiff.subVectors(targetJoint, parentJoint);
    const rawDist = ikDiff.length();
    const minDist = Math.abs(upperLen - lowerLen) + 0.04;
    const maxDist = upperLen + lowerLen - 0.008;
    const dist = clamp(rawDist, minDist, maxDist);

    if (rawDist > 1e-5) {
      ikDir.copy(ikDiff).multiplyScalar(1 / rawDist);
    } else {
      ikDir.set(0, -1, 0);
    }

    // Law of cosines for elbow / knee distance along limb chord
    const along = (upperLen * upperLen - lowerLen * lowerLen + dist * dist) / (2 * dist);
    const perpSq = Math.max(0, upperLen * upperLen - along * along);
    const perp = Math.sqrt(perpSq);

    const proj = poleDir.dot(ikDir);
    ikPoleAdjusted.copy(poleDir).addScaledVector(ikDir, -proj);
    if (ikPoleAdjusted.lengthSq() < 1e-6) {
      ikPoleAdjusted.set(0, 0, padFacesBack ? 1 : -1);
    }
    ikBendDir.copy(ikPoleAdjusted).normalize();

    ikJoint
      .copy(parentJoint)
      .addScaledVector(ikDir, along)
      .addScaledVector(ikBendDir, perp);

    // Back-side orientation hint (+Z on mesh faces elbow pad rear / away from knee pad front)
    if (padFacesBack) {
      orientSegment(upperObj, parentJoint, ikJoint, ikBendDir);
      orientSegment(lowerObj, ikJoint, targetJoint, ikBendDir);
    } else {
      ikZAxis.copy(ikBendDir).negate();
      orientSegment(upperObj, parentJoint, ikJoint, ikZAxis);
      orientSegment(lowerObj, ikJoint, targetJoint, ikZAxis);
    }

    // Place articulated knee/elbow joint pad along exact outward bend bisector
    midObj.position.copy(ikJoint);
    ikParentDir.subVectors(parentJoint, ikJoint).normalize();
    ikChildDir.subVectors(targetJoint, ikJoint).normalize();
    ikBisector.addVectors(ikParentDir, ikChildDir).negate();
    if (ikBisector.lengthSq() < 1e-5) {
      ikBisector.copy(ikBendDir);
    } else {
      ikBisector.normalize();
    }
    if (padFacesBack) {
      orientSegment(midObj, ikJoint, targetJoint, ikBisector);
    } else {
      ikZAxis.copy(ikBisector).negate();
      orientSegment(midObj, ikJoint, targetJoint, ikZAxis);
    }
  }

  function computeTargetPose(
    pose: Pilot3DPoseKind,
    params: Pilot3DPoseParams,
    simTime: number
  ): void {
    const leanX = clamp(params.leanX, -1, 1);
    const leanZ = clamp(params.leanZ, -1, 1);
    const crouch = clamp(params.crouch, 0, 1);
    const armReach = clamp(params.armReach, 0, 1);
    const windPull = clamp(params.windPull, 0, 1);
    const breathHz = clamp(params.breathRateHz > 0 ? params.breathRateHz : 0.28, 0.12, 1.8);
    const breath = Math.sin(simTime * breathHz * TWO_PI);
    const agsm = params.agsmActive ? 1 : 0;

    switch (pose) {
      case 'seated': {
        targetPose.pelvisPos.set(leanX * 0.02, 0.34, 0.06);
        targetPose.pelvisRot.set(0.16, 0, -leanX * 0.06);
        targetPose.spineRot.set(0.14 + breath * 0.018 - agsm * 0.06, 0, -leanX * 0.14);
        targetPose.headRot.set(-0.2 + breath * 0.01, Math.sin(simTime * 0.45) * 0.08, -leanX * 0.08);

        targetPose.leftFootPos.set(-0.135, 0.12, -0.66);
        targetPose.rightFootPos.set(0.135, 0.12, -0.66);
        targetPose.leftFootRot.set(0.38, 0.08, 0);
        targetPose.rightFootRot.set(0.38, -0.08, 0);

        targetPose.leftHandPos.set(-0.175, 0.19 - agsm * 0.02, -0.43 - armReach * 0.08);
        targetPose.rightHandPos.set(0.175, 0.19 - agsm * 0.02, -0.43 - armReach * 0.08);
        targetPose.leftHandRot.set(1.25, 0.18, -0.25);
        targetPose.rightHandRot.set(1.25, -0.18, 0.25);
        targetPose.leftElbowPole.set(-0.68, -0.52, 0.52);
        targetPose.rightElbowPole.set(0.68, -0.52, 0.52);
        targetPose.leftKneePole.set(-0.22, 0.92, -0.32);
        targetPose.rightKneePole.set(0.22, 0.92, -0.32);
        targetPose.fingerCurlL = agsm ? 1.0 : 0.86;
        targetPose.fingerCurlR = agsm ? 1.0 : 0.86;
        break;
      }

      case 'standing_idle': {
        const sway = Math.sin(simTime * 0.85) * 0.008;
        targetPose.pelvisPos.set(leanX * 0.03 + sway, 0.892 - crouch * 0.18 + breath * 0.004, leanZ * 0.02);
        targetPose.pelvisRot.set(leanZ * 0.06, 0, -leanX * 0.06);
        targetPose.spineRot.set(
          -0.03 + breath * 0.024 + leanZ * 0.08 - agsm * 0.08,
          Math.sin(simTime * 0.42) * 0.04,
          -leanX * 0.08
        );
        targetPose.headRot.set(
          Math.sin(simTime * 0.62) * 0.042 + 0.01,
          Math.sin(simTime * 0.53) * 0.22,
          Math.sin(simTime * 0.31) * 0.03
        );

        targetPose.leftFootPos.set(-0.138, ANKLE_HEIGHT, -0.02);
        targetPose.rightFootPos.set(0.138, ANKLE_HEIGHT, 0.02);
        targetPose.leftFootRot.set(0, 0.12, 0);
        targetPose.rightFootRot.set(0, -0.12, 0);

        targetPose.leftHandPos.set(-0.31, -0.1 + breath * 0.008 + agsm * 0.06, -0.08 - armReach * 0.16);
        targetPose.rightHandPos.set(0.31, -0.1 + breath * 0.008 + agsm * 0.06, -0.06 - armReach * 0.16);
        targetPose.leftHandRot.set(0.08, 0.22, -0.12);
        targetPose.rightHandRot.set(0.08, -0.22, 0.12);
        targetPose.leftElbowPole.set(-0.66, -0.35, 0.66);
        targetPose.rightElbowPole.set(0.66, -0.35, 0.66);
        targetPose.leftKneePole.set(-0.18, 0.06, -0.98);
        targetPose.rightKneePole.set(0.18, 0.06, -0.98);
        targetPose.fingerCurlL = agsm ? 0.96 : 0.28;
        targetPose.fingerCurlR = agsm ? 0.96 : 0.28;
        break;
      }

      case 'boarding_climb': {
        const phase = params.walkPhase;
        const s = Math.sin(phase);
        const liftL = Math.max(0, s);
        const liftR = Math.max(0, -s);
        const reachAmt = Math.max(0.55, armReach);
        const leftArmUp = Math.max(0, -s);
        const rightArmUp = Math.max(0, s);

        targetPose.pelvisPos.set(s * 0.042, 0.785 + Math.abs(s) * 0.045 - crouch * 0.08, -0.05 + leanZ * 0.04);
        targetPose.pelvisRot.set(-0.14, -s * 0.14, -s * 0.06);
        targetPose.spineRot.set(-0.28 - leanZ * 0.06 + breath * 0.025, s * 0.18, s * 0.07);
        targetPose.headRot.set(0.24, -s * 0.08, 0);

        targetPose.leftFootPos.set(-0.145, ANKLE_HEIGHT + liftL * 0.26, -0.16 * s - 0.05 * liftL);
        targetPose.rightFootPos.set(0.145, ANKLE_HEIGHT + liftR * 0.26, 0.16 * s - 0.05 * liftR);
        targetPose.leftFootRot.set(-liftL * 0.22 + 0.05, 0.06, 0);
        targetPose.rightFootRot.set(-liftR * 0.22 + 0.05, -0.06, 0);

        targetPose.leftHandPos.set(-0.20, 0.26 + leftArmUp * 0.24 * reachAmt, -0.35 - leftArmUp * 0.14);
        targetPose.rightHandPos.set(0.20, 0.26 + rightArmUp * 0.24 * reachAmt, -0.35 - rightArmUp * 0.14);
        targetPose.leftHandRot.set(1.08 + leftArmUp * 0.3, 0.12, -0.1);
        targetPose.rightHandRot.set(1.08 + rightArmUp * 0.3, -0.12, 0.1);
        targetPose.leftElbowPole.set(-0.62, -0.58, 0.52);
        targetPose.rightElbowPole.set(0.62, -0.58, 0.52);
        targetPose.leftKneePole.set(-0.15, 0.15, -0.97);
        targetPose.rightKneePole.set(0.15, 0.15, -0.97);
        targetPose.fingerCurlL = 0.86;
        targetPose.fingerCurlR = 0.86;
        break;
      }

      case 'hoverboard_stance': {
        const effCrouch = params.airborne ? Math.max(0.62, crouch) : crouch;
        const pelvisY = params.airborne ? 0.72 : 0.74 - effCrouch * 0.17;
        const pelvisYaw = -1.05;
        const spineYaw = 0.16 - leanX * 0.12;

        targetPose.pelvisPos.set(leanX * 0.16, pelvisY + breath * 0.004, leanZ * 0.11);
        targetPose.pelvisRot.set(leanZ * 0.22, pelvisYaw, -leanX * 0.26);
        targetPose.spineRot.set(
          (params.airborne ? -0.32 : -0.14 - effCrouch * 0.15) + leanZ * 0.22,
          spineYaw,
          -leanX * 0.25
        );
        // Head counter-rotates cleanly to look forward along -Z travel vector
        targetPose.headRot.set(
          params.airborne ? 0.24 : 0.1 + effCrouch * 0.08,
          -(pelvisYaw + spineYaw) + leanX * 0.18,
          leanX * 0.12
        );

        if (params.airborne) {
          // Ollie knee tuck + heroic mid-air board grab
          targetPose.leftFootPos.set(-0.04, 0.36, -0.22);
          targetPose.rightFootPos.set(0.04, 0.34, 0.26);
          targetPose.leftFootRot.set(-0.22, -1.05, 0.12);
          targetPose.rightFootRot.set(0.18, -1.35, -0.14);

          targetPose.leftHandPos.set(-0.56, 0.38, -0.06);
          targetPose.rightHandPos.set(0.28, -0.14, -0.22);
          targetPose.leftHandRot.set(0.42, -0.65, -1.1);
          targetPose.rightHandRot.set(0.68, -0.25, 0.35);
          targetPose.fingerCurlL = 0.22;
          targetPose.fingerCurlR = 0.96;
        } else {
          // Grounded carving duck-stance aligned to board centerline along Z
          targetPose.leftFootPos.set(-0.025, ANKLE_HEIGHT, -0.285);
          targetPose.rightFootPos.set(0.025, ANKLE_HEIGHT, 0.285);
          targetPose.leftFootRot.set(0, -1.05, 0);
          targetPose.rightFootRot.set(0, -1.35, 0);

          // In spine space (-X points down board nose -Z, +X toward tail +Z)
          targetPose.leftHandPos.set(-0.52, 0.15 - effCrouch * 0.06 + leanX * 0.08, -0.18 - armReach * 0.05);
          targetPose.rightHandPos.set(0.54, 0.21 + Math.abs(leanX) * 0.1 - leanX * 0.06, 0.12);
          targetPose.leftHandRot.set(0.32, -0.5, -0.82);
          targetPose.rightHandRot.set(0.22, 0.35, 0.92);
          targetPose.fingerCurlL = agsm ? 0.95 : 0.35;
          targetPose.fingerCurlR = agsm ? 0.95 : 0.32;
        }

        targetPose.leftElbowPole.set(-0.35, -0.78, 0.52);
        targetPose.rightElbowPole.set(0.35, -0.78, 0.52);
        targetPose.leftKneePole.set(0.75, 0.05, -0.65);
        targetPose.rightKneePole.set(0.88, 0.05, 0.45);
        break;
      }

      case 'windsurf_stance': {
        const sideSign = params.sailSide < 0 ? -1 : 1;
        const pull = Math.max(0.15, windPull);
        const hasBoomTargets =
          params.boomLeftLocal !== undefined &&
          params.boomRightLocal !== undefined &&
          Number.isFinite(params.boomLeftLocal.x) &&
          Number.isFinite(params.boomLeftLocal.y) &&
          Number.isFinite(params.boomLeftLocal.z) &&
          Number.isFinite(params.boomRightLocal.x) &&
          Number.isFinite(params.boomRightLocal.y) &&
          Number.isFinite(params.boomRightLocal.z);

        if (hasBoomTargets) {
          tmpBoomL.set(params.boomLeftLocal!.x, params.boomLeftLocal!.y, params.boomLeftLocal!.z);
          tmpBoomR.set(params.boomRightLocal!.x, params.boomRightLocal!.y, params.boomRightLocal!.z);
          tmpBoomMid.addVectors(tmpBoomL, tmpBoomR).multiplyScalar(0.5);

          // Keep pelvis strictly windward (-sideSign * X) while shifting inboard only enough
          // at extreme sheet-out angles (±65°) so both arms stay inside physical reach of the boom.
          const rawHikeX = -sideSign * (0.14 + pull * 0.14) + leanX * 0.06;
          const needX = tmpBoomMid.x - sideSign * 0.36;
          const pelvisX =
            sideSign > 0
              ? clamp(Math.max(rawHikeX, needX), -0.34, -0.02)
              : clamp(Math.min(rawHikeX, needX), 0.02, 0.34);
          const pelvisY = 0.77 - crouch * 0.14 - pull * 0.07 + breath * 0.005;
          const pelvisZ = clamp(tmpBoomMid.z * 0.65 + leanZ * 0.07, -0.18, 0.28);

          const dx = tmpBoomMid.x - pelvisX;
          const dz = tmpBoomMid.z - pelvisZ;
          const facingYaw = Math.atan2(-dx, -dz);

          // Hike back when boom is close; lean smoothly forward when sheeted far out.
          const horizDist = Math.hypot(dx, dz);
          const desiredLeanForward = clamp((horizDist - 0.32) * 2.35, -0.26, 0.92);
          const totalPitch = -desiredLeanForward;
          const pelvisPitch = clamp(totalPitch * 0.28, -0.24, 0.18);
          const spinePitch = clamp(totalPitch - pelvisPitch, -0.74, 0.34);
          // Align shoulders symmetrically parallel to the wishbone boom rail (boomL -> boomR).
          const boomDirX = tmpBoomR.x - tmpBoomL.x;
          const boomDirZ = tmpBoomR.z - tmpBoomL.z;
          const boomLineYaw = Math.atan2(-boomDirZ, boomDirX);
          let rawDelta = (boomLineYaw - facingYaw) % TWO_PI;
          if (rawDelta > Math.PI) rawDelta -= TWO_PI;
          if (rawDelta < -Math.PI) rawDelta += TWO_PI;
          const spineYaw = clamp(rawDelta * 0.72, -0.58, 0.58);

          targetPose.pelvisPos.set(pelvisX, pelvisY, pelvisZ);
          targetPose.pelvisRot.set(pelvisPitch, facingYaw, leanX * 0.06);
          targetPose.spineRot.set(spinePitch + breath * 0.014, spineYaw, -leanX * 0.08);
          targetPose.headRot.set(
            clamp(-totalPitch * 0.55 - 0.06, -0.35, 0.32),
            -(targetPose.pelvisRot.y + targetPose.spineRot.y) + leanX * 0.12,
            sideSign * 0.05
          );

          const windwardFootX = -sideSign * 0.06;
          targetPose.leftFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? -0.32 : 0.32);
          targetPose.rightFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? 0.32 : -0.32);
          targetPose.leftFootRot.set(0, sideSign > 0 ? -1.35 : 1.35, 0);
          targetPose.rightFootRot.set(0, sideSign > 0 ? -1.55 : 1.55, 0);

          // Transform boom grip targets from pilot3d.group local space -> spinePivot local space.
          tmpEuler.set(targetPose.pelvisRot.x, targetPose.pelvisRot.y, targetPose.pelvisRot.z, 'YXZ');
          tmpPelvisQuatT.setFromEuler(tmpEuler);
          tmpEuler.set(targetPose.spineRot.x, targetPose.spineRot.y, targetPose.spineRot.z, 'YXZ');
          tmpSpineQuatT.setFromEuler(tmpEuler);
          tmpSpineOrigin
            .set(0, SPINE_OFFSET_Y, 0)
            .applyQuaternion(tmpPelvisQuatT)
            .add(targetPose.pelvisPos);
          tmpSpineWorldQuat.multiplyQuaternions(tmpPelvisQuatT, tmpSpineQuatT);
          tmpSpineInvQuat.copy(tmpSpineWorldQuat).invert();

          targetPose.leftHandPos.copy(tmpBoomL).sub(tmpSpineOrigin).applyQuaternion(tmpSpineInvQuat);
          targetPose.rightHandPos.copy(tmpBoomR).sub(tmpSpineOrigin).applyQuaternion(tmpSpineInvQuat);
          targetPose.leftHandRot.set(1.48, 0.05, -0.06);
          targetPose.rightHandRot.set(1.48, -0.05, 0.06);
        } else {
          const pelvisYaw = sideSign > 0 ? -1.41 : 1.41;
          const spineYaw = sideSign * -0.12;

          // Pelvis hikes heroically back to windward (-sideSign * X) against sail pull
          targetPose.pelvisPos.set(
            -sideSign * (0.14 + pull * 0.14) + leanX * 0.06,
            0.77 - crouch * 0.14 - pull * 0.07 + breath * 0.005,
            leanZ * 0.07
          );
          targetPose.pelvisRot.set(0.08 + pull * 0.14, pelvisYaw, leanX * 0.08);
          // Spine hikes back (+rotX leans backward away from the sail boom)
          targetPose.spineRot.set(
            0.18 + pull * 0.32 + leanZ * 0.1 + breath * 0.018,
            spineYaw,
            -leanX * 0.12
          );
          // Head turns downrange along -Z while countering hiked-back torso pitch
          targetPose.headRot.set(
            -0.16 - pull * 0.16,
            -(pelvisYaw + spineYaw) + leanX * 0.15,
            sideSign * 0.06
          );

          // Wide braced rail/skate stance
          const windwardFootX = -sideSign * 0.08;
          targetPose.leftFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? -0.34 : 0.34);
          targetPose.rightFootPos.set(windwardFootX, ANKLE_HEIGHT, sideSign > 0 ? 0.34 : -0.34);
          targetPose.leftFootRot.set(0, pelvisYaw + 0.14, 0);
          targetPose.rightFootRot.set(0, pelvisYaw - 0.14, 0);

          // Both arms locked forward gripping wishbone boom in spine space
          const boomZ = -0.46 - pull * 0.08;
          const boomY = 0.27 - pull * 0.04;
          const mastBiasX = -sideSign * 0.035;
          targetPose.leftHandPos.set(-0.185 + mastBiasX, boomY, boomZ);
          targetPose.rightHandPos.set(0.185 + mastBiasX, boomY, boomZ);
          targetPose.leftHandRot.set(1.48, 0.05, -0.08);
          targetPose.rightHandRot.set(1.48, -0.05, 0.08);
        }
        targetPose.leftElbowPole.set(-0.72, -0.58, 0.38);
        targetPose.rightElbowPole.set(0.72, -0.58, 0.38);
        targetPose.leftKneePole.set(sideSign * 0.94, 0.06, -0.32);
        targetPose.rightKneePole.set(sideSign * 0.94, 0.06, 0.32);
        targetPose.fingerCurlL = 0.98;
        targetPose.fingerCurlR = 0.98;
        break;
      }
    }
  }

  function applyPoseAndKinematics(): void {
    pelvisPivot.position.copy(currentPose.pelvisPos);
    pelvisPivot.rotation.order = 'YXZ';
    pelvisPivot.rotation.set(currentPose.pelvisRot.x, currentPose.pelvisRot.y, currentPose.pelvisRot.z);

    spinePivot.rotation.order = 'YXZ';
    spinePivot.rotation.set(currentPose.spineRot.x, currentPose.spineRot.y, currentPose.spineRot.z);

    headPivot.rotation.order = 'YXZ';
    headPivot.rotation.set(currentPose.headRot.x, currentPose.headRot.y, currentPose.headRot.z);

    // Compute hip positions directly in group space (zero allocations, no matrixWorld lag)
    tmpEuler.set(currentPose.pelvisRot.x, currentPose.pelvisRot.y, currentPose.pelvisRot.z, 'YXZ');
    tmpQuatPelvis.setFromEuler(tmpEuler);

    tmpHipL.set(-HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis).add(currentPose.pelvisPos);
    tmpHipR.set(HIP_HALF_W, 0, 0).applyQuaternion(tmpQuatPelvis).add(currentPose.pelvisPos);

    // Solve both legs in group space (boots planted solidly without slipping!)
    solveTwoBoneIK(
      tmpHipL,
      currentPose.leftFootPos,
      THIGH_LEN,
      SHIN_LEN,
      currentPose.leftKneePole,
      leftLeg.thighGroup,
      leftLeg.kneeGroup,
      leftLeg.shinGroup,
      false
    );
    solveTwoBoneIK(
      tmpHipR,
      currentPose.rightFootPos,
      THIGH_LEN,
      SHIN_LEN,
      currentPose.rightKneePole,
      rightLeg.thighGroup,
      rightLeg.kneeGroup,
      rightLeg.shinGroup,
      false
    );

    leftLeg.bootGroup.position.copy(currentPose.leftFootPos);
    leftLeg.bootGroup.rotation.order = 'YXZ';
    leftLeg.bootGroup.rotation.set(currentPose.leftFootRot.x, currentPose.leftFootRot.y, currentPose.leftFootRot.z);

    rightLeg.bootGroup.position.copy(currentPose.rightFootPos);
    rightLeg.bootGroup.rotation.order = 'YXZ';
    rightLeg.bootGroup.rotation.set(currentPose.rightFootRot.x, currentPose.rightFootRot.y, currentPose.rightFootRot.z);

    // Solve both arms in spinePivot space
    tmpShL.set(-SHOULDER_OFFSET_X, SHOULDER_OFFSET_Y, 0);
    tmpShR.set(SHOULDER_OFFSET_X, SHOULDER_OFFSET_Y, 0);

    solveTwoBoneIK(
      tmpShL,
      currentPose.leftHandPos,
      UPPER_ARM_LEN,
      FORE_ARM_LEN,
      currentPose.leftElbowPole,
      leftArm.upperGroup,
      leftArm.elbowGroup,
      leftArm.foreGroup,
      true
    );
    solveTwoBoneIK(
      tmpShR,
      currentPose.rightHandPos,
      UPPER_ARM_LEN,
      FORE_ARM_LEN,
      currentPose.rightElbowPole,
      rightArm.upperGroup,
      rightArm.elbowGroup,
      rightArm.foreGroup,
      true
    );

    leftArm.handGroup.position.copy(currentPose.leftHandPos);
    leftArm.handGroup.rotation.order = 'YXZ';
    leftArm.handGroup.rotation.set(currentPose.leftHandRot.x, currentPose.leftHandRot.y, currentPose.leftHandRot.z);
    leftArm.fingerBlockPivot.rotation.x = currentPose.fingerCurlL * 1.15;
    leftArm.thumbPivot.rotation.x = 0.2 + currentPose.fingerCurlL * 0.45;

    rightArm.handGroup.position.copy(currentPose.rightHandPos);
    rightArm.handGroup.rotation.order = 'YXZ';
    rightArm.handGroup.rotation.set(currentPose.rightHandRot.x, currentPose.rightHandRot.y, currentPose.rightHandRot.z);
    rightArm.fingerBlockPivot.rotation.x = currentPose.fingerCurlR * 1.15;
    rightArm.thumbPivot.rotation.x = 0.2 + currentPose.fingerCurlR * 0.45;

    // Update ribbed O2 breathing hose seamlessly from chest brass port to moving chin port
    tmpEuler.set(currentPose.headRot.x, currentPose.headRot.y, currentPose.headRot.z, 'YXZ');
    tmpQuatHead.setFromEuler(tmpEuler);
    hoseEnd.set(CHIN_HOSE_PORT_X, CHIN_HOSE_PORT_Y, CHIN_HOSE_PORT_Z).applyQuaternion(tmpQuatHead);
    hoseEnd.y += HEAD_PIVOT_Y;

    hoseDelta.subVectors(hoseEnd, hoseStart);
    const hoseLen = Math.max(0.06, hoseDelta.length());
    hoseDir.copy(hoseDelta).multiplyScalar(1 / hoseLen);
    hoseMesh.position.copy(hoseStart);
    hoseMesh.quaternion.setFromUnitVectors(UP_AXIS, hoseDir);
    hoseMesh.scale.set(1.0, hoseLen, 1.0);
  }

  function setTierAccent(hex: number): void {
    activeAccentHex = hex;
    accentColor.setHex(hex);
    accentStripeMat.color.setHex(hex);
    accentStripeMat.emissive.setHex(hex);
    visorMat.emissive.setHex(hex);
    thrusterGlowMat.emissive.setHex(hex);
    knuckleLedMat.color.setHex(hex);
    knuckleLedMat.emissive.setHex(hex);
    for (let i = 0; i < o2LedMats.length; i++) {
      o2LedMats[i].color.setHex(hex);
      o2LedMats[i].emissive.setHex(hex);
    }
  }

  function update(
    pose: Pilot3DPoseKind,
    params: Pilot3DPoseParams,
    dt: number,
    simTime: number
  ): void {
    if (disposed) return;

    if (params.tierAccentHex !== undefined && params.tierAccentHex !== activeAccentHex) {
      setTierAccent(params.tierAccentHex);
    }

    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.25);
    const safeTime = Number.isFinite(simTime) ? simTime : 0;

    computeTargetPose(pose, params, safeTime);

    if (firstUpdate || safeDt <= 0) {
      copyPoseState(currentPose, targetPose);
      firstUpdate = false;
    } else {
      const alpha = 1 - Math.exp(-9.0 * safeDt);
      blendPoseState(currentPose, targetPose, alpha);
    }

    applyPoseAndKinematics();

    // Subtle breathing chest expansion (clamped tiny, realistic aerospace suit)
    const breathHz = clamp(params.breathRateHz > 0 ? params.breathRateHz : 0.28, 0.12, 1.8);
    const breathNorm = 0.5 + 0.5 * Math.sin(safeTime * breathHz * TWO_PI);
    const chestScale = 1 + breathNorm * 0.022 + (params.agsmActive ? 0.026 : 0);
    chestGroup.scale.set(chestScale, 1 + breathNorm * 0.008, chestScale);

    // Chest 4-segment O2-pressure LED strip (subtle pulse, strictly <= 0.85)
    const boost = clamp(params.boostLevel, 0, 1);
    const activeSegs = params.agsmActive ? 4 : boost > 0.5 ? 4 : 3;
    const ledPulse = 0.9 + 0.1 * Math.sin(safeTime * 4.2);
    if (params.agsmActive) {
      ledWorkColor.copy(accentColor).lerp(agsmGoldColor, 0.65);
    } else {
      ledWorkColor.copy(accentColor);
    }
    for (let i = 0; i < o2LedMats.length; i++) {
      const lit = i < activeSegs;
      o2LedMats[i].emissive.copy(ledWorkColor);
      o2LedMats[i].color.copy(ledWorkColor);
      o2LedMats[i].emissiveIntensity = Math.min(MAX_EMISSIVE, lit ? 0.68 * ledPulse : 0.08);
      o2LedMeshes[i].visible = true;
    }

    // Non-blooming knuckle LED bead (shifts warm gold under AGSM brace)
    knuckleLedMat.emissive.copy(ledWorkColor);
    knuckleLedMat.color.copy(ledWorkColor);
    knuckleLedMat.emissiveIntensity = Math.min(
      MAX_EMISSIVE,
      0.42 + boost * 0.22 + (params.agsmActive ? 0.16 : 0)
    );

    // Subtle back thruster nozzle glow responding to boostLevel (clamped <= 0.85)
    thrusterGlowMat.emissiveIntensity = Math.min(
      MAX_EMISSIVE,
      0.08 + boost * 0.72 + (boost > 0.05 ? 0.04 * Math.sin(safeTime * 28.0) : 0)
    );
    accentStripeMat.emissiveIntensity = Math.min(MAX_EMISSIVE, 0.28 + boost * 0.18);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < ownedGeometries.length; i++) {
      ownedGeometries[i].dispose();
    }
    ownedGeometries.length = 0;
    for (let i = 0; i < ownedMaterials.length; i++) {
      ownedMaterials[i].dispose();
    }
    ownedMaterials.length = 0;
  }

  // Initialize resting standing silhouette immediately
  applyPoseAndKinematics();

  return {
    group,
    headPivot,
    update,
    setTierAccent,
    dispose,
  };
}
