import { instruments } from './flightInstruments';
import * as THREE from 'three';
import { clamp } from '../sim/math';
import type { AircraftState, SimSignals } from '../sim/types';
import { getCockpitPbrMaps } from './pbrTextures';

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
  proxPivot: THREE.Group;
  distPivot: THREE.Group;
  baseSpreadY: number;
  flexBias: number;
}

interface ArmRig {
  side: -1 | 1;
  shoulder: THREE.Vector3;
  poleHint: THREE.Vector3;
  upperArm: THREE.Mesh;
  forearm: THREE.Mesh;
  elbowSeam: THREE.Mesh;
  forearmSeams: THREE.Mesh[];
  handGroup: THREE.Group;
  knuckleLeds: THREE.Mesh[];
  fingers: FingerRig[]; // [0=index, 1=middle, 2=ring, 3=pinky]
  thumbBasePivot: THREE.Group;
  thumbDistPivot: THREE.Group;
  watchBars?: THREE.Mesh[];
}

const UPPER_LEN = 0.34;
const LOWER_LEN = 0.34;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

// Hard cockpit-local ceiling keeping gloves/knuckles strictly inside the lower third (zero FPM occlusion)
const HAND_MAX_Y_LOCAL = -0.155;

/**
 * Single Consistent v1 Operator Body Rig:
 * - Articulated cosmic-disco silver-lame flight sleeves & gloves with elbow/forearm/wrist seams
 * - Segmented 2-phalanx fingers + 2-segment thumb that visibly squeeze on K (fireHeld), F/J (resonanceLock) & Space (signature)
 * - Left-hand reach & tactile flick toward the physical pitch-trim wheel on trimRateDir != 0 (and tap on B auto-trim)
 * - Beat-synced LED knuckle strips (Cyan = laminar, Gold = energy harvest, Magenta = stall)
 * - 70s Red-LED digital wristwatch on left cuff driven by Specific Energy
 * - Pure cockpit-local analytic 2-bone IK with zero per-frame allocations and strict lower-third framing
 */
export class EmbodiedPilotRig {
  public readonly group = new THREE.Group();
  private readonly leftArm: ArmRig;
  private readonly rightArm: ArmRig;
  private readonly ledMatL: THREE.MeshStandardMaterial;
  private readonly ledMatR: THREE.MeshStandardMaterial;
  private readonly watchMat: THREE.MeshStandardMaterial;
  private readonly torsoGroup: THREE.Group;

  // Shared geometries for both arms
  private readonly upperGeo: THREE.CylinderGeometry;
  private readonly foreGeo: THREE.CylinderGeometry;
  private readonly elbowSeamGeo: THREE.TorusGeometry;
  private readonly foreSeamGeo: THREE.TorusGeometry;
  private readonly cuffGeo: THREE.CylinderGeometry;
  private readonly cuffStrapGeo: THREE.TorusGeometry;
  private readonly cuffPipeGeo: THREE.TorusGeometry;
  private readonly wristBellowsGeo: THREE.CylinderGeometry;
  private readonly palmGeo: THREE.ExtrudeGeometry;
  private readonly knuckleGuardGeo: THREE.CapsuleGeometry;
  private readonly knuckleDomeGeo: THREE.SphereGeometry;
  private readonly ledBezelGeo: THREE.CylinderGeometry;
  private readonly ledNodeGeo: THREE.SphereGeometry;
  private readonly jointBeadGeo: THREE.SphereGeometry;

  // Smooth tactile actuation state
  private fireBlend = 0;
  private fireKickTimer = 0;
  private lockBlend = 0;
  private trimReachBlend = 0;
  private trimResetTimer = 0;
  private lastTrimDir = 1;
  private gStrainSmooth = 0;
  private gripEffort = 0;
  private boostPress = 0;
  private breathPhase = 0;
  private glocSlumpBlend = 0;
  private agsmBlend = 0;

  // Zero-allocation scratch math objects
  private readonly tmpLeft = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpLeftRot = new THREE.Euler();
  private readonly tmpRightRot = new THREE.Euler();
  private readonly wrist = new THREE.Vector3();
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

  constructor() {
    const pbr = getCockpitPbrMaps();

    // Woven metallic silver-lame retro-70s cosmic flight suit material
    // Disciplined roughness >= 0.40 & envMapIntensity <= 0.56 -> zero white specular bloom blowout!
    const sleeveMat = new THREE.MeshStandardMaterial({
      color: 0x8694ac,
      map: pbr.silverLameFabric.map,
      roughnessMap: pbr.silverLameFabric.roughnessMap,
      bumpMap: pbr.silverLameFabric.bumpMap,
      bumpScale: 0.0055,
      metalness: 0.56,
      roughness: 0.48,
      envMapIntensity: 0.52,
      emissive: 0x090c16,
      emissiveIntensity: 0.05,
    });
    const gloveMat = new THREE.MeshStandardMaterial({
      color: 0x98a6be,
      map: pbr.silverLameFabric.map,
      roughnessMap: pbr.silverLameFabric.roughnessMap,
      bumpMap: pbr.silverLameFabric.bumpMap,
      bumpScale: 0.0044,
      metalness: 0.58,
      roughness: 0.42,
      envMapIntensity: 0.55,
      emissive: 0x0b0d18,
      emissiveIntensity: 0.06,
    });
    const seamMat = new THREE.MeshStandardMaterial({
      color: 0x222034,
      metalness: 0.48,
      roughness: 0.52,
      envMapIntensity: 0.45,
    });
    // Stitched dark-leather gauntlet cuff & knuckle reinforcement leather
    const cuffMat = new THREE.MeshStandardMaterial({
      color: 0x1e1828,
      map: pbr.stitchedLeather.map,
      roughnessMap: pbr.stitchedLeather.roughnessMap,
      bumpMap: pbr.stitchedLeather.bumpMap,
      bumpScale: 0.0055,
      metalness: 0.14,
      roughness: 0.74,
      envMapIntensity: 0.36,
    });
    const pipingMat = new THREE.MeshStandardMaterial({
      color: 0xb6a47e,
      metalness: 0.76,
      roughness: 0.34,
      envMapIntensity: 0.56,
    });
    const gripPadMat = new THREE.MeshStandardMaterial({
      color: 0x2c283e,
      map: pbr.knurledGrip.map,
      roughnessMap: pbr.knurledGrip.roughnessMap,
      bumpMap: pbr.knurledGrip.bumpMap,
      bumpScale: 0.005,
      metalness: 0.24,
      roughness: 0.76,
      envMapIntensity: 0.38,
    });

    // Refined non-blooming recessed knuckle indicator LEDs (crisp jeweled color, zero white blowout!)
    this.ledMatL = new THREE.MeshStandardMaterial({
      color: 0x00d8e8,
      emissive: 0x00d8e8,
      emissiveIntensity: 0.68,
      roughness: 0.26,
      metalness: 0.2,
      envMapIntensity: 0.4,
    });
    this.ledMatR = this.ledMatL.clone();
    this.watchMat = new THREE.MeshStandardMaterial({
      color: 0xe63535,
      emissive: 0xe02626,
      emissiveIntensity: 0.85,
      roughness: 0.24,
      envMapIntensity: 0.35,
    });

    // Shared sculpted arm/hand geometries
    this.upperGeo = new THREE.CylinderGeometry(0.043, 0.052, 1, 14);
    this.foreGeo = new THREE.CylinderGeometry(0.034, 0.043, 1, 14);
    this.elbowSeamGeo = new THREE.TorusGeometry(0.043, 0.0045, 8, 16);
    this.elbowSeamGeo.rotateX(Math.PI * 0.5);
    this.foreSeamGeo = new THREE.TorusGeometry(0.039, 0.0032, 8, 16);
    this.foreSeamGeo.rotateX(Math.PI * 0.5);

    // Flared stitched dark-leather gauntlet cuff
    this.cuffGeo = new THREE.CylinderGeometry(0.038, 0.045, 0.062, 16);
    this.cuffGeo.rotateX(Math.PI * 0.5);
    this.cuffStrapGeo = new THREE.TorusGeometry(0.0415, 0.0042, 8, 18);
    this.cuffPipeGeo = new THREE.TorusGeometry(0.0445, 0.0024, 6, 18);
    this.wristBellowsGeo = new THREE.CylinderGeometry(0.034, 0.038, 0.022, 14);
    this.wristBellowsGeo.rotateX(Math.PI * 0.5);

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
    this.ledNodeGeo = new THREE.SphereGeometry(0.0038, 10, 8);
    this.jointBeadGeo = new THREE.SphereGeometry(0.0066, 9, 8);

    this.leftArm = this.buildArm(
      -1,
      sleeveMat,
      gloveMat,
      seamMat,
      cuffMat,
      pipingMat,
      gripPadMat,
      this.ledMatL,
      this.watchMat
    );
    this.rightArm = this.buildArm(
      1,
      sleeveMat,
      gloveMat,
      seamMat,
      cuffMat,
      pipingMat,
      gripPadMat,
      this.ledMatR
    );

    // Subtle lower-frame 3D pilot torso, G-suit shoulders & chest harness strictly below sightlines
    this.torsoGroup = new THREE.Group();
    const chestGeo = new THREE.CapsuleGeometry(0.145, 0.16, 8, 16);
    chestGeo.scale(1.18, 1.0, 0.68);
    const chestMesh = new THREE.Mesh(chestGeo, sleeveMat);
    chestMesh.position.set(0, -0.49, 0.25);
    chestMesh.rotation.x = 0.22;
    chestMesh.receiveShadow = true;

    const collarMesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.095, 0.022, 8, 18),
      cuffMat
    );
    collarMesh.position.set(0, -0.34, 0.22);
    collarMesh.rotation.x = Math.PI * 0.5 + 0.28;

    const shoulderGeo = new THREE.SphereGeometry(0.088, 12, 10);
    shoulderGeo.scale(1.12, 0.85, 0.96);
    const strapGeo = new THREE.BoxGeometry(0.044, 0.24, 0.016);
    for (const side of [-1, 1] as const) {
      const shoulderPad = new THREE.Mesh(shoulderGeo, sleeveMat);
      shoulderPad.position.set(side * 0.285, -0.355, 0.235);
      shoulderPad.receiveShadow = true;
      this.torsoGroup.add(shoulderPad);

      const strap = new THREE.Mesh(strapGeo, cuffMat);
      strap.position.set(side * 0.105, -0.44, 0.155);
      strap.rotation.set(0.28, -side * 0.12, -side * 0.22);
      this.torsoGroup.add(strap);

      const trimPipe = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.22, 0.018), pipingMat);
      trimPipe.position.set(side * 0.122, -0.44, 0.155);
      trimPipe.rotation.set(0.28, -side * 0.12, -side * 0.22);
      this.torsoGroup.add(trimPipe);
    }

    const chestBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.056, 0.024), pipingMat);
    chestBuckle.position.set(0, -0.48, 0.14);
    chestBuckle.rotation.x = 0.26;
    const buckleInset = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.036, 0.028), seamMat);
    buckleInset.position.copy(chestBuckle.position);
    buckleInset.rotation.copy(chestBuckle.rotation);

    this.torsoGroup.add(chestMesh, collarMesh, chestBuckle, buckleInset);
    this.group.add(this.torsoGroup);
  }

  private buildArm(
    side: -1 | 1,
    sleeveMat: THREE.Material,
    gloveMat: THREE.Material,
    seamMat: THREE.Material,
    cuffMat: THREE.Material,
    pipingMat: THREE.Material,
    gripPadMat: THREE.Material,
    ledMat: THREE.Material,
    watchMat?: THREE.Material
  ): ArmRig {
    const upperArm = new THREE.Mesh(this.upperGeo, sleeveMat);
    upperArm.castShadow = true;
    upperArm.receiveShadow = true;
    const forearm = new THREE.Mesh(this.foreGeo, sleeveMat);
    forearm.castShadow = true;
    forearm.receiveShadow = true;
    const elbowSeam = new THREE.Mesh(this.elbowSeamGeo, seamMat);
    elbowSeam.castShadow = true;

    // 2 articulated forearm ribbed seam collars positioned unscaled along forearm axis
    const foreSeamA = new THREE.Mesh(this.foreSeamGeo, seamMat);
    const foreSeamB = new THREE.Mesh(this.foreSeamGeo, pipingMat);
    foreSeamB.scale.setScalar(0.92);
    this.group.add(upperArm, forearm, elbowSeam, foreSeamA, foreSeamB);

    const handGroup = new THREE.Group();

    // Wrist articulation bellows + flared stitched dark-leather gauntlet cuff + buckle strap
    const wristBellows = new THREE.Mesh(this.wristBellowsGeo, seamMat);
    wristBellows.position.set(0, 0, 0.017);
    wristBellows.castShadow = true;
    handGroup.add(wristBellows);

    const cuff = new THREE.Mesh(this.cuffGeo, cuffMat);
    cuff.position.set(0, 0, 0.052);
    cuff.castShadow = true;
    cuff.receiveShadow = true;
    handGroup.add(cuff);

    const cuffStrap = new THREE.Mesh(this.cuffStrapGeo, cuffMat);
    cuffStrap.position.set(0, 0, 0.033);
    cuffStrap.castShadow = true;
    const cuffBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.007, 0.014), pipingMat);
    cuffBuckle.position.set(side * 0.014, 0.042, 0.033);
    cuffBuckle.rotation.z = -side * 0.25;
    handGroup.add(cuffStrap, cuffBuckle);

    const pipeFront = new THREE.Mesh(this.cuffPipeGeo, pipingMat);
    pipeFront.position.set(0, 0, 0.024);
    pipeFront.scale.setScalar(0.89);
    // The pressure band remains visible even when the yoke hides the fingertips.
    const pipeBack = new THREE.Mesh(this.cuffPipeGeo, ledMat);
    pipeBack.position.set(0, 0, 0.081);
    handGroup.add(pipeFront, pipeBack);

    // 70s Red-LED Digital Wristwatch on left cuff (Specific Energy diegetic indicator!)
    let watchBars: THREE.Mesh[] | undefined;
    if (side === -1 && watchMat) {
      const watchCase = new THREE.Mesh(
        new THREE.BoxGeometry(0.034, 0.011, 0.042),
        new THREE.MeshStandardMaterial({
          color: 0x98a2b4,
          metalness: 0.48,
          roughness: 0.62,
          envMapIntensity: 0.52,
        })
      );
      watchCase.position.set(0.011, 0.042, 0.052);
      watchCase.castShadow = true;
      handGroup.add(watchCase);

      const watchFace = new THREE.Mesh(
        new THREE.BoxGeometry(0.027, 0.003, 0.032),
        new THREE.MeshStandardMaterial({ color: 0x1a0508, metalness: 0.32, roughness: 0.32, envMapIntensity: 0.35 })
      );
      watchFace.position.set(0.011, 0.048, 0.052);
      handGroup.add(watchFace);

      watchBars = [];
      const barGeo = new THREE.BoxGeometry(0.02, 0.0028, 0.005);
      for (let b = 0; b < 3; b++) {
        const bar = new THREE.Mesh(barGeo, watchMat);
        bar.position.set(0.011, 0.0498, 0.042 + b * 0.01);
        handGroup.add(bar);
        watchBars.push(bar);
      }
    }

    // Sculpted beveled palm + stitched-leather knuckle guard bolster + contoured grip pad
    const palm = new THREE.Mesh(this.palmGeo, gloveMat);
    palm.position.set(0, 0, -0.023);
    palm.castShadow = true;
    palm.receiveShadow = true;
    handGroup.add(palm);

    const knuckleGuard = new THREE.Mesh(this.knuckleGuardGeo, cuffMat);
    knuckleGuard.position.set(0, 0.0105, -0.052);
    knuckleGuard.scale.set(1, 0.72, 1.05);
    knuckleGuard.castShadow = true;
    knuckleGuard.receiveShadow = true;
    handGroup.add(knuckleGuard);

    // Sculpted dorsal leather reinforcement patch over back of hand
    const dorsalPatch = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.018, 0.028, 6, 12),
      cuffMat
    );
    dorsalPatch.rotation.z = Math.PI * 0.5;
    dorsalPatch.scale.set(0.32, 1, 0.95);
    dorsalPatch.position.set(0, 0.0115, -0.024);
    dorsalPatch.receiveShadow = true;
    handGroup.add(dorsalPatch);

    // Contoured knurled palm grip pad
    const palmPad = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.019, 0.026, 6, 10),
      gripPadMat
    );
    palmPad.rotation.z = Math.PI * 0.5;
    palmPad.scale.set(0.28, 1, 1.12);
    palmPad.position.set(0, -0.012, -0.026);
    handGroup.add(palmPad);

    // 4 Anatomically Ordered Articulated Rounded-Knuckle Fingers: [0=index, 1=middle, 2=ring, 3=pinky]
    const proxLens = [0.028, 0.031, 0.029, 0.023];
    const distLens = [0.022, 0.024, 0.022, 0.018];
    const fingerRadii = [0.0068, 0.0071, 0.0068, 0.0059];
    const baseSpreads = [-0.05, -0.01, 0.03, 0.08];

    const knuckleLeds: THREE.Mesh[] = [];
    const fingers: FingerRig[] = [];

    for (let i = 0; i < 4; i++) {
      const fx = -side * (0.027 - i * 0.018);
      const fr = fingerRadii[i];

      // Sculpted rounded MCP knuckle dome + recessed circular non-blooming LED jewel
      const knuckleDome = new THREE.Mesh(this.knuckleDomeGeo, gloveMat);
      knuckleDome.position.set(fx, 0.0075, -0.058);
      knuckleDome.scale.set(0.95, 0.78, 0.95);
      knuckleDome.castShadow = true;
      handGroup.add(knuckleDome);

      const bezel = new THREE.Mesh(this.ledBezelGeo, seamMat);
      bezel.position.set(fx, 0.0155, -0.052);
      handGroup.add(bezel);

      const led = new THREE.Mesh(this.ledNodeGeo, ledMat);
      led.position.set(fx, 0.0175, -0.052);
      led.scale.set(1, 0.6, 1);
      handGroup.add(led);
      knuckleLeds.push(led);

      // Proximal phalanx pivot at MCP knuckle (smooth CapsuleGeometry phalanx!)
      const proxLen = proxLens[i];
      const distLen = distLens[i];

      const proxPivot = new THREE.Group();
      proxPivot.position.set(fx, 0.0025, -0.06);
      proxPivot.rotation.y = side * baseSpreads[i];

      const proxGeo = new THREE.CapsuleGeometry(fr, Math.max(0.006, proxLen - fr * 1.4), 6, 10);
      proxGeo.rotateX(Math.PI * 0.5);
      const proxMesh = new THREE.Mesh(proxGeo, gloveMat);
      proxMesh.position.set(0, 0, -proxLen * 0.5);
      proxMesh.castShadow = true;
      proxPivot.add(proxMesh);

      // PIP knuckle joint stitched leather seam bead
      const jointBead = new THREE.Mesh(this.jointBeadGeo, cuffMat);
      jointBead.position.set(0, 0.001, -proxLen);
      jointBead.scale.set(1, 0.85, 0.9);
      proxPivot.add(jointBead);

      // Distal phalanx pivot at PIP joint (tapered rounded CapsuleGeometry!)
      const distPivot = new THREE.Group();
      distPivot.position.set(0, 0, -proxLen);

      const distR = fr * 0.88;
      const distGeo = new THREE.CapsuleGeometry(distR, Math.max(0.005, distLen - distR * 1.4), 6, 10);
      distGeo.rotateX(Math.PI * 0.5);
      const distMesh = new THREE.Mesh(distGeo, gloveMat);
      distMesh.position.set(0, -0.0005, -distLen * 0.5);
      distMesh.castShadow = true;
      distPivot.add(distMesh);

      // Rounded tactile knurled fingertip grip pad
      const tipPadGeo = new THREE.CapsuleGeometry(distR * 0.72, distLen * 0.35, 4, 8);
      tipPadGeo.rotateX(Math.PI * 0.5);
      const tipPad = new THREE.Mesh(tipPadGeo, gripPadMat);
      tipPad.scale.set(1, 0.45, 1);
      tipPad.position.set(0, -distR * 0.72, -distLen * 0.62);
      distPivot.add(tipPad);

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
    const thumbBasePivot = new THREE.Group();
    thumbBasePivot.position.set(-side * 0.038, -0.004, -0.018);
    thumbBasePivot.rotation.set(0.08, side * 0.44, -side * 0.18);

    const thumbProxGeo = new THREE.CapsuleGeometry(0.0082, 0.015, 6, 10);
    thumbProxGeo.rotateX(Math.PI * 0.5);
    const thumbProx = new THREE.Mesh(thumbProxGeo, gloveMat);
    thumbProx.position.set(0, 0, -0.0135);
    thumbProx.castShadow = true;
    thumbBasePivot.add(thumbProx);

    const thumbBead = new THREE.Mesh(this.jointBeadGeo, cuffMat);
    thumbBead.position.set(0, 0.001, -0.027);
    thumbBasePivot.add(thumbBead);

    const thumbDistPivot = new THREE.Group();
    thumbDistPivot.position.set(0, 0, -0.027);
    const thumbDistGeo = new THREE.CapsuleGeometry(0.0072, 0.013, 6, 10);
    thumbDistGeo.rotateX(Math.PI * 0.5);
    const thumbDist = new THREE.Mesh(thumbDistGeo, gloveMat);
    thumbDist.position.set(0, -0.0005, -0.012);
    thumbDist.castShadow = true;

    const thumbPadGeo = new THREE.CapsuleGeometry(0.0056, 0.009, 4, 8);
    thumbPadGeo.rotateX(Math.PI * 0.5);
    const thumbPad = new THREE.Mesh(thumbPadGeo, gripPadMat);
    thumbPad.scale.set(1, 0.45, 1);
    thumbPad.position.set(0, -0.0055, -0.014);
    thumbDistPivot.add(thumbDist, thumbPad);

    thumbBasePivot.add(thumbDistPivot);
    handGroup.add(thumbBasePivot);

    this.group.add(handGroup);

    return {
      side,
      shoulder: new THREE.Vector3(side * 0.34, -0.34, 0.24),
      poleHint: new THREE.Vector3(side * 0.48, -0.58, 0.04),
      upperArm,
      forearm,
      elbowSeam,
      forearmSeams: [foreSeamA, foreSeamB],
      handGroup,
      knuckleLeds,
      fingers,
      thumbBasePivot,
      thumbDistPivot,
      watchBars,
    };
  }

  public update(
    targets: HandPoseTargets,
    craft: AircraftState,
    signals: SimSignals,
    dt = 1 / 60
  ): void {
    const safeDt = clamp(dt, 0.001, 0.05);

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

    // Left-hand reach & flick toward trim wheel when trimRateDir != 0 or B auto-trim tapped
    const trimDir = craft.controls.trimRateDir ?? 0;
    if (trimDir !== 0) {
      this.lastTrimDir = trimDir;
    }
    if (craft.controls.trimResetPulse) {
      this.trimResetTimer = 0.34;
    } else if (this.trimResetTimer > 0) {
      this.trimResetTimer = Math.max(0, this.trimResetTimer - safeDt);
    }
    const trimActive = trimDir !== 0 || this.trimResetTimer > 0;
    const trimTarget = trimActive && targets.leftTrimTargetPos ? 1 : 0;
    const trimTau = trimTarget > this.trimReachBlend ? 0.048 : 0.13;
    this.trimReachBlend += (trimTarget - this.trimReachBlend) * (1 - Math.exp(-safeDt / trimTau));

    // Tactile aerodynamic stall buffet + stick shaker micro-tremor + high-G isometric forearm strain
    const panel = instruments(signals, craft);
    const gLoad = panel.seat;
    const demand = clamp((Math.abs(panel.hull) - 1.4) / 4, 0, 1);
    const releasing = panel.releaseReady;
    const effort = releasing ? 0 : Math.max(demand, panel.carve === 'loaded' ? 0.75 : 0);
    this.gripEffort += (effort - this.gripEffort) * (1 - Math.exp(-safeDt * 17));
    const boost = craft.controls.boostRequested ? 1 : craft.aero.boostLevel ?? 0;
    this.boostPress += (boost - this.boostPress) * (1 - Math.exp(-safeDt * 25));
    const gStrainTarget = clamp((gLoad - 1.0) / 4.2, -0.35, 1.0);
    this.gStrainSmooth += (gStrainTarget - this.gStrainSmooth) * (1 - Math.exp(-safeDt * 6.5));
    const agsmTarget = craft.aero.agsmActive ? 1 : 0;
    this.agsmBlend += (agsmTarget - this.agsmBlend) * (1 - Math.exp(-safeDt * 12.0));
    const glocActive = Boolean(craft.aero.glocActive);
    const glocRate = glocActive ? 5.5 : craft.aero.glocRecovering ? 3.2 : 6.0;
    this.glocSlumpBlend +=
      ((glocActive ? 1 : 0) - this.glocSlumpBlend) * (1 - Math.exp(-safeDt * glocRate));

    const gIsometricTremor =
      (clamp((gLoad - 3.6) / 3.5, 0, 1) * 0.0022 + this.agsmBlend * 0.0014) *
      (1 - this.glocSlumpBlend * 0.7);

    // Subtle anatomical pilot breathing cadence synced with pilotPhysiology breathRateHz & helmet visor!
    const gExert = clamp((Math.abs(gLoad) - 3.2) / 2.6, 0, 1);
    const breathHz = clamp(
      craft.aero.pilotBreathRateHz ?? 0.22 + gExert * 0.24,
      0.18,
      1.4
    );
    this.breathPhase = (this.breathPhase + safeDt * breathHz * Math.PI * 2) % (Math.PI * 2);
    const breathAmp = 0.0046 + gExert * 0.0022 + this.agsmBlend * 0.0016;
    const breathLift = Math.sin(this.breathPhase) * breathAmp;
    const breathFwd = Math.cos(this.breathPhase) * (0.0022 + gExert * 0.0012);

    // Drive lower-frame pilot torso & G-suit harness breathing heave, AGSM brace lift & G-LOC slump
    this.torsoGroup.position.set(
      0,
      breathLift * 1.15 - Math.max(0, this.gStrainSmooth) * 0.009 - this.glocSlumpBlend * 0.022 + this.agsmBlend * 0.005,
      -breathFwd * 0.8 - this.glocSlumpBlend * 0.014
    );
    this.torsoGroup.rotation.set(
      Math.sin(this.breathPhase) * 0.018 + this.glocSlumpBlend * 0.095,
      0,
      this.glocSlumpBlend * 0.055
    );

    const tremor = (panel.air ? craft.controls.stickShaker * 0.0025 : 0) + gIsometricTremor;
    const tx = Math.sin(signals.simTime * 54) * tremor;
    const ty = Math.cos(signals.simTime * 67) * tremor;
    const qPull = craft.controls.qStiffness * 0.002;

    // Planetary gravity + G-load tactile posture bracing:
    // Heavy gravity (1.28g Hyperion) or high-G pull sinks/braces forearms & gloves tighter;
    // Low gravity (0.57g Saturnia) or 0g pushover poises elbows slightly lighter.
    const localG = craft.aero.localG ?? signals.playerLocalG ?? 1.0;
    const gravSink = clamp(
      (localG - 1) * 0.012 + this.gStrainSmooth * 0.016 + this.agsmBlend * 0.006,
      -0.01,
      0.028
    );
    const gripDelta =
      this.gripEffort * 0.26 +
      this.agsmBlend * 0.18 +
      craft.controls.qStiffness * 0.06 -
      (releasing ? 0.15 : 0);

    // Compose left hand target (blending smoothly toward trim wheel with clearance arc + wheel-roll flick!)
    this.tmpLeft.copy(targets.leftPos);
    this.tmpLeftRot.copy(targets.leftRot);

    if (targets.leftTrimTargetPos && this.trimReachBlend > 0.005 && this.glocSlumpBlend < 0.35) {
      const b = this.trimReachBlend * (1 - this.glocSlumpBlend);
      const smoothB = b * b * (3 - 2 * b);
      this.tmpLeft.lerp(targets.leftTrimTargetPos, smoothB);
      // Slight upward clearance arc during reach transition so glove never clips throttle rim
      this.tmpLeft.y += Math.sin(Math.PI * smoothB) * 0.026;

      if (targets.leftTrimTargetRot) {
        this.tmpLeftRot.x += (targets.leftTrimTargetRot.x - this.tmpLeftRot.x) * smoothB;
        this.tmpLeftRot.y += (targets.leftTrimTargetRot.y - this.tmpLeftRot.y) * smoothB;
        this.tmpLeftRot.z += (targets.leftTrimTargetRot.z - this.tmpLeftRot.z) * smoothB;
      }

      // Tactile wheel-rolling flick synchronized to trimWheelAngle while actively trimming
      if (trimDir !== 0) {
        const wheelAngle = craft.controls.trimWheelAngle ?? 0;
        const flickWave = Math.sin(wheelAngle * 2.2 + signals.simTime * 14 * trimDir);
        this.tmpLeft.z += flickWave * 0.012 * smoothB;
        this.tmpLeft.y += Math.cos(wheelAngle * 2.2) * 0.006 * smoothB;
        this.tmpLeftRot.x += flickWave * 0.22 * smoothB * this.lastTrimDir;
      } else if (this.trimResetTimer > 0) {
        // Quick decisive tap gesture on B auto-trim
        const tapWave = Math.sin((this.trimResetTimer / 0.34) * Math.PI);
        this.tmpLeft.y -= tapWave * 0.015 * smoothB;
      }
    }

    // True G-LOC limp-hand slump: sag downward/outward off yoke & throttle and relax finger grip
    const slump = this.glocSlumpBlend;
    this.tmpLeft.x += tx - slump * 0.048;
    this.tmpLeft.y = Math.min(this.tmpLeft.y + ty - gravSink * 0.09 - slump * 0.068, HAND_MAX_Y_LOCAL);
    this.tmpLeft.z += qPull + slump * 0.036;
    this.tmpLeftRot.x -= slump * 0.38;
    this.tmpLeftRot.z += slump * 0.28;

    this.tmpRight.set(
      targets.rightPos.x - tx + slump * 0.052,
      Math.min(targets.rightPos.y + ty - gravSink * 0.09 - slump * 0.072, HAND_MAX_Y_LOCAL),
      targets.rightPos.z + qPull + slump * 0.04
    );
    this.tmpRightRot.copy(targets.rightRot);
    // Subtle wrist squeeze micro-pitch when firing disc on K, relaxed wrist droop on G-LOC
    this.tmpRightRot.x -= this.fireBlend * 0.06 + slump * 0.42;
    this.tmpRightRot.z -= slump * 0.32;

    const slumpGripScale = 1 - slump * 0.85;
    // Solve left & right 2-bone IK + articulated phalanx actuation
    this.applyArmIK(
      this.leftArm,
      this.tmpLeft,
      this.tmpLeftRot,
      clamp((targets.leftGrip + gripDelta) * slumpGripScale, 0.04, 1),
      0,
      Math.max(sigVal, this.boostPress * 0.8) * slumpGripScale,
      this.lockBlend * 0.55 * slumpGripScale,
      this.trimReachBlend * slumpGripScale,
      trimDir,
      gravSink,
      breathLift,
      breathFwd,
      this.gStrainSmooth + this.agsmBlend * 0.35
    );
    this.applyArmIK(
      this.rightArm,
      this.tmpRight,
      this.tmpRightRot,
      clamp((targets.rightGrip + gripDelta) * slumpGripScale, 0.04, 1),
      this.fireBlend * slumpGripScale,
      0,
      this.lockBlend * slumpGripScale,
      0,
      0,
      gravSink,
      breathLift,
      breathFwd,
      this.gStrainSmooth + this.agsmBlend * 0.35
    );
    if (craft.tier === 'sol_drifter') {
      // Oppose the thumb across the vertical horn. Straighten the distal joint
      // into the button's 7.5 mm travel instead of curling behind the plunger.
      const thumb = this.rightArm;
      thumb.thumbBasePivot.position.z = 0.004;
      thumb.thumbBasePivot.rotation.set(-0.74 + this.fireBlend * 0.17, 0.26, -0.16);
      thumb.thumbDistPivot.rotation.x = -0.45 + this.fireBlend * 0.17;
    }

    // Beat-synced LED Knuckle Strip color grammar + Kinetic Flow Chain pulse:
    // Cyan = Attached Laminar | Emerald = Flow Chain / Breach | Gold = Energy Gain / AGSM | Magenta = Stall / Hazard
    const slingshotPulse = craft.aero.slingshotPulse ?? signals.playerSlingshotPulse ?? 0;
    const groundEffectFactor = craft.aero.groundEffectFactor ?? signals.playerGroundEffect ?? 0;
    const flowChain = clamp(
      craft.aero.flowChainRank ?? craft.flight?.flowChain ?? craft.aero.momentumChain ?? 0,
      0,
      10
    );
    const chainNorm = clamp(flowChain / 5, 0, 1);
    const chainPulse =
      flowChain >= 1
        ? (0.08 + 0.12 * chainNorm) * (0.5 + 0.5 * Math.sin(signals.simTime * (8 + flowChain * 2.2)))
        : 0;
    const isSlingshotOrGroundGold = slingshotPulse > 0.2 || groundEffectFactor > 0.45;
    const gravGoldPulse = isSlingshotOrGroundGold
      ? 0.14 + 0.10 * Math.sin(signals.simTime * 16) + slingshotPulse * 0.16
      : 0;

    // Refined non-blooming jewel LED intensities (0.45..0.98) — crisp color, zero white bloom blowout!
    const beatPulse = 0.52 + Math.pow(1 - signals.beatPhase, 2.2) * 0.24 + gravGoldPulse + chainPulse;
    let colorHex = 0x00d8ec;
    if (panel.hazard || panel.recovering) {
      colorHex = 0xf23898;
    } else if (releasing || panel.flight?.medium === 'breaching' || flowChain >= 3) {
      colorHex = 0x38f8b0;
    } else if (
      (panel.air && craft.aero.stallMargin < 0.32) ||
      this.gripEffort > 0.42 ||
      this.agsmBlend > 0.35 ||
      craft.aero.soarBoostPulse > 0.2 ||
      craft.aero.energyRate > 5.5 ||
      isSlingshotOrGroundGold
    ) {
      colorHex = 0xf0be4d;
    } else if (flowChain >= 1) {
      colorHex = 0x42ffd2;
    }

    // Knuckle rings swell in sequence as the hand closes, then flash together on release.
    for (let i = 0; i < 4; i++) {
      const chainScale = flowChain >= 1 ? 0.16 * chainNorm : 0;
      const radius = releasing ? 1.85 : 1 + clamp(this.gripEffort * 4 - i, 0, 1) * 0.55 + chainScale;
      this.leftArm.knuckleLeds[i].scale.set(radius, 0.78, radius);
      this.rightArm.knuckleLeds[i].scale.set(radius, 0.78, radius);
    }
    const leftBoost = this.trimReachBlend > 0.3 ? 0.14 : sigVal * 0.18 + this.agsmBlend * 0.14;
    const rightBoost = this.fireBlend * 0.2 + this.lockBlend * 0.16 + this.agsmBlend * 0.14;

    this.ledMatL.color.setHex(sigVal > 0.35 && colorHex === 0x00d8ec ? 0xf0be4d : colorHex);
    this.ledMatL.emissive.copy(this.ledMatL.color);
    this.ledMatL.emissiveIntensity = clamp(beatPulse + leftBoost, 0.45, 0.96);

    this.ledMatR.color.setHex(
      this.fireBlend > 0.45 && colorHex === 0x00d8ec ? 0xf0be4d : colorHex
    );
    this.ledMatR.emissive.copy(this.ledMatR.color);
    this.ledMatR.emissiveIntensity = clamp(beatPulse + rightBoost, 0.45, 0.96);

    // Left-cuff 70s LED wristwatch: bars reflect live perfusion/stamina + momentum-chain pulse
    const perfusion = clamp(craft.aero.cerebralPerfusion ?? signals.playerCerebralPerfusion ?? 1.0, 0, 1);
    const stamina = clamp(craft.aero.pilotStamina ?? 1.0, 0, 1);
    const energyNorm = panel.reserve ?? clamp(craft.aero.specificEnergy / 900, 0.15, 1.0);
    const watchWave =
      flowChain >= 1
        ? 0.12 * Math.sin(signals.simTime * (10 + flowChain * 2))
        : 0;
    const watchColor =
      perfusion < 0.45 || glocActive
        ? 0xff2a48
        : this.agsmBlend > 0.35
          ? 0xffd166
          : flowChain >= 2
            ? 0x38f8b0
            : 0xe63535;
    this.watchMat.color.setHex(watchColor);
    this.watchMat.emissive.setHex(watchColor);
    this.watchMat.emissiveIntensity = clamp(0.62 + perfusion * 0.42 + watchWave, 0.45, 1.18);
    if (this.leftArm.watchBars) {
      // Bar 0: Cerebral Perfusion | Bar 1: AGSM Stamina | Bar 2: Reserve / Momentum Energy
      this.leftArm.watchBars[0].scale.x = clamp(perfusion, 0.06, 1.0);
      this.leftArm.watchBars[1].scale.x = clamp(stamina, 0.06, 1.0);
      this.leftArm.watchBars[2].scale.x = clamp(Math.max(energyNorm, chainNorm), 0.06, 1.0);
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

  private orientLimb(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3): void {
    this.limbMid.addVectors(from, to).multiplyScalar(0.5);
    this.limbDir.subVectors(to, from);
    const len = Math.max(0.01, this.limbDir.length());
    mesh.position.copy(this.limbMid);
    mesh.scale.set(1, len, 1);
    this.limbDir.multiplyScalar(1 / len);
    mesh.quaternion.setFromUnitVectors(UP_AXIS, this.limbDir);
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
    gravSink = 0,
    breathLift = 0,
    breathFwd = 0,
    gStrain = 0
  ): void {
    // Gentle 0.22 Hz chest/shoulder breathing + G-load shoulder compression
    this.ikShoulderAdjusted.set(
      arm.shoulder.x,
      arm.shoulder.y + breathLift - Math.max(0, gStrain) * 0.011,
      arm.shoulder.z - breathFwd + Math.max(0, gStrain) * 0.008
    );
    this.ikPoleAdjusted.copy(arm.poleHint);
    this.ikPoleAdjusted.y += breathLift * 0.65 - gravSink * 1.65;
    // Elbows brace subtly inward under high-G load
    this.ikPoleAdjusted.x -= arm.side * Math.max(0, gStrain) * 0.022;

    // Terminate each sleeve inside the cuff, not through the moving palm.
    const wrist = this.wrist.set(0, 0, 0.063).applyEuler(handEuler).add(handTarget);
    const elbow = this.solveTwoBoneElbow(
      this.ikShoulderAdjusted,
      wrist,
      this.ikPoleAdjusted,
      UPPER_LEN,
      LOWER_LEN,
      this.ikElbow
    );

    this.orientLimb(arm.upperArm, this.ikShoulderAdjusted, elbow);
    this.orientLimb(arm.forearm, elbow, wrist);

    // Seat elbow seam collar & unscaled forearm ribbed seam rings cleanly along the arm
    arm.elbowSeam.position.copy(elbow);
    arm.elbowSeam.quaternion.copy(arm.forearm.quaternion);

    this.seamPos.lerpVectors(elbow, wrist, 0.36);
    arm.forearmSeams[0].position.copy(this.seamPos);
    arm.forearmSeams[0].quaternion.copy(arm.forearm.quaternion);

    this.seamPos.lerpVectors(elbow, wrist, 0.72);
    arm.forearmSeams[1].position.copy(this.seamPos);
    arm.forearmSeams[1].quaternion.copy(arm.forearm.quaternion);

    arm.handGroup.position.copy(handTarget);
    arm.handGroup.rotation.copy(handEuler);

    // Segmented phalanx articulation driven by grip + K fire + F/J lock + Space signature + trim flick
    const baseGrip = clamp(grip, 0, 1);

    for (let i = 0; i < 4; i++) {
      const f = arm.fingers[i];
      // Index & middle curl sharply on K trigger squeeze; middle/ring/pinky tighten on F/J resonance lock;
      // all 4 squeeze on Space signature; index+middle form a pinching wheel roll on trim flick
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
        baseGrip * 0.68 * f.flexBias + triggerExtra + lockExtra + sigExtra + trimExtra,
        0.05,
        1.28
      );
      const distCurl = clamp(
        baseGrip * 0.82 * f.flexBias + triggerExtra * 1.2 + lockExtra * 1.15 + sigExtra * 1.15 + trimExtra,
        0.08,
        1.42
      );

      f.proxPivot.rotation.x = -proxCurl;
      f.distPivot.rotation.x = -distCurl;
      // Fingers draw tightly parallel when squeezing, splay subtly when hovering open
      f.proxPivot.rotation.y = f.baseSpreadY * (1 - clamp(baseGrip + sigSqueeze + fireSqueeze, 0, 1) * 0.65);
    }

    // 2-Segment Articulated Thumb:
    // On right hand: K (fireHeld) visibly depresses thumb downward & inward onto yoke thumb trigger!
    // On left hand: Space squeezes thumb down; trim flick pinches thumb against wheel rim!
    const thumbCurlBase = baseGrip * 0.32 + sigSqueeze * 0.35 + lockSqueeze * 0.22;
    const thumbFirePress = fireSqueeze * 0.58;
    const thumbTrimPinch = trimReach * 0.42;

    arm.thumbBasePivot.rotation.x =
      0.08 - thumbCurlBase * 0.45 - thumbFirePress * 0.72 - thumbTrimPinch * 0.4;
    arm.thumbBasePivot.rotation.y =
      arm.side * (0.44 - baseGrip * 0.12 - fireSqueeze * 0.22 - trimReach * 0.16);
    arm.thumbBasePivot.rotation.z =
      -arm.side * (0.18 + fireSqueeze * 0.34 + sigSqueeze * 0.18);
    arm.thumbDistPivot.rotation.x =
      -0.12 - thumbCurlBase * 0.65 - thumbFirePress * 0.85 - thumbTrimPinch * 0.55;
  }
}
