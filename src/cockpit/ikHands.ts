import { TRIM_TAP, trimReach } from './trimReach';
import { jetValve } from './jetValve';
import { crewSwitch, crewSwitchAvailable } from './formationScope';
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
  private controls?: AircraftState['controls'];
  private fireBlend = 0;
  private fireKickTimer = 0;
  private lockBlend = 0;
  private trimReachBlend = 0;
  private gStrainSmooth = 0;
  private gripEffort = 0;
  private boostPress = 0;

  // Zero-allocation scratch math objects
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
      color: 0xcbd2de,
      map: pbr.silverLameFabric.map,
      roughnessMap: pbr.silverLameFabric.roughnessMap,
      bumpMap: pbr.silverLameFabric.bumpMap,
      bumpScale: 0.0044,
      metalness: 0.15,
      roughness: 0.92,
      envMapIntensity: 0.42,
      emissive: 0x405168,
      emissiveIntensity: 0.18,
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
      color: 0xa99c81,
      metalness: 0.34,
      roughness: 0.74,
      envMapIntensity: 0.4,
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
      roughness: 0.88,
      envMapIntensity: 0.16,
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
    this.ledNodeGeo = new THREE.SphereGeometry(0.0043, 10, 8);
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
          color: 0x57586b,
          metalness: 0.18,
          roughness: 0.88,
          envMapIntensity: 0.3,
        })
      );
      watchCase.position.set(0.011, 0.042, 0.052);
      watchCase.castShadow = true;
      handGroup.add(watchCase);

      const watchFace = new THREE.Mesh(
        new THREE.BoxGeometry(0.027, 0.003, 0.032),
        new THREE.MeshStandardMaterial({ color: 0x1a0508, metalness: 0.04, roughness: 0.9, envMapIntensity: 0.14 })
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
    const bolster = side === 1 ? 0.006 : 0;
    // The yoke glove has a padded palm and a reinforced thumb saddle.
    // Add thickness outward, keeping the inside skin on the grip.
    palm.scale.y = 1 + bolster / 0.0284;
    palm.position.set(0, bolster / 2, -0.023);
    if (side === 1) {
      const saddle = new THREE.Mesh(new THREE.CapsuleGeometry(0.013, 0.022, 6, 10), gloveMat);
      saddle.position.set(-0.032, -0.005, -0.012);
      saddle.rotation.set(1.19, 0.35, 0.12);
      handGroup.add(saddle);
    }
    palm.castShadow = true;
    palm.receiveShadow = true;
    handGroup.add(palm);

    const knuckleGuard = new THREE.Mesh(this.knuckleGuardGeo, cuffMat);
    knuckleGuard.position.set(0, 0.0105 + bolster, -0.052);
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
      const fr = fingerRadii[i] * (side === 1 ? 1.18 : 1);

      // Sculpted rounded MCP knuckle dome + recessed circular non-blooming LED jewel
      const knuckleDome = new THREE.Mesh(this.knuckleDomeGeo, gloveMat);
      knuckleDome.position.set(fx, 0.0075 + bolster, -0.058);
      knuckleDome.scale.set(0.95, 0.78, 0.95);
      knuckleDome.castShadow = true;
      handGroup.add(knuckleDome);

      const bezel = new THREE.Mesh(this.ledBezelGeo, seamMat);
      bezel.position.set(fx, 0.0155 + bolster, -0.052);
      handGroup.add(bezel);

      const led = new THREE.Mesh(this.ledNodeGeo, ledMat);
      led.position.set(fx, 0.0175 + bolster, -0.052);
      led.scale.set(1, 0.6, 1);
      handGroup.add(led);
      knuckleLeds.push(led);

      // Proximal phalanx pivot at MCP knuckle (smooth CapsuleGeometry phalanx!)
      const proxLen = proxLens[i];
      const distLen = distLens[i];

      const proxPivot = new THREE.Group();
      proxPivot.position.set(fx, 0.0025 + bolster / 2, -0.06);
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
    // Pressure piping follows the moving thumb joint. A small strip on
    // the dorsal side remains distinct against the throttle in shadow.
    const welt = new THREE.Mesh(new THREE.CapsuleGeometry(0.0037, 0.012, 4, 8), ledMat);
    welt.rotation.x = Math.PI / 2;
    welt.position.set(-side * 0.003, 0.0075, -0.0135);
    thumbBasePivot.add(welt);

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

    const trimDir = craft.controls.trimRateDir ?? 0;
    const reach = trimReach(craft, signals.simTime);
    this.trimReachBlend = targets.leftTrimTargetPos ? reach?.amount ?? 0 : 0;

    // Tactile aerodynamic stall buffet + stick shaker micro-tremor + high-G isometric forearm strain
    const panel = instruments(signals, craft);
    const gLoad = panel.seat;
    const demand = clamp((Math.abs(panel.hull) - 1.4) / 4, 0, 1);
    const releasing = panel.releaseReady;
    const effort = releasing || panel.blackout ? 0 :
      Math.max(demand, panel.carve === 'loaded' ? 0.75 : 0, 0.35 * panel.exertion);
    this.gripEffort += (effort - this.gripEffort) * (1 - Math.exp(-safeDt * 17));
    const boost = craft.controls.boostRequested ? 1 : craft.aero.boostLevel ?? 0;
    this.boostPress += (boost - this.boostPress) * (1 - Math.exp(-safeDt * 25));
    const gStrainTarget = clamp((gLoad - 1.0) / 4.2, -0.35, 1.0);
    this.gStrainSmooth += (gStrainTarget - this.gStrainSmooth) * (1 - Math.exp(-safeDt * 6.5));
    const gIsometricTremor = panel.blackout ? 0 :
      Math.max(panel.exertion * 0.45, clamp((Math.abs(gLoad) - 3.6) / 3.5, 0, 1)) * 0.0022;

    const breathLift = panel.breathLift * (0.0046 + panel.exertion * 0.0022);
    const breathFwd = panel.breathLift * (0.0022 + panel.exertion * 0.0012);

    const tremor = (panel.air ? craft.controls.stickShaker * 0.0025 : 0) + gIsometricTremor;
    const tx = Math.sin(signals.simTime * 54) * tremor;
    const ty = Math.cos(signals.simTime * 67) * tremor;
    const qPull = craft.controls.qStiffness * 0.002;

    // Planetary gravity + G-load tactile posture bracing:
    // Heavy gravity (1.28g Hyperion) or high-G pull sinks/braces forearms & gloves tighter;
    // Low gravity (0.57g Saturnia) or 0g pushover poises elbows slightly lighter.
    const localG = craft.aero.localG ?? signals.playerLocalG ?? 1.0;
    const gravSink = clamp((localG - 1) * 0.012 + this.gStrainSmooth * 0.016, -0.01, 0.022);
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
    const gripDelta = panel.blackout ? -0.44 : this.gripEffort * 0.26 + craft.controls.qStiffness * 0.06 - (releasing ? 0.15 : 0);

    // Compose left hand target (blending smoothly toward trim wheel with clearance arc + wheel-roll flick!)
    this.tmpLeft.copy(targets.leftPos);
    this.tmpLeftRot.copy(targets.leftRot);

    if (targets.leftTrimTargetPos && this.trimReachBlend > 0.005) {
      const b = this.trimReachBlend;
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
        this.tmpLeftRot.x += flickWave * 0.22 * smoothB * trimDir;
      } else if (reach && reach.until > signals.simTime) {
        // Quick decisive tap gesture on B auto-trim
        const tapWave = Math.sin(((reach.until - signals.simTime) / TRIM_TAP) * Math.PI);
        this.tmpLeft.y -= tapWave * 0.015 * smoothB;
      }
    }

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
    this.tmpLeft.x += tx;
    this.tmpLeft.y = Math.min(this.tmpLeft.y + ty - gravSink * 0.09, HAND_MAX_Y_LOCAL);
    this.tmpLeft.z += qPull;

    this.tmpRight.set(
      targets.rightPos.x - tx,
      Math.min(targets.rightPos.y + ty - gravSink * 0.09, HAND_MAX_Y_LOCAL),
      targets.rightPos.z + qPull
    );
    this.tmpRightRot.copy(targets.rightRot);
    this.curlWrist(this.tmpRight, this.tmpRightRot, 0.13 * brace + 0.13 * valveEffort, 0);
    // Subtle wrist squeeze micro-pitch when firing disc on K
    this.tmpRightRot.x -= this.fireBlend * 0.06;

    // Solve left & right 2-bone IK + articulated phalanx actuation
    this.applyArmIK(
      this.leftArm,
      this.tmpLeft,
      this.tmpLeftRot,
      clamp(targets.leftGrip + (panel.blackout ? 0 : thumbPressure) + gripDelta, 0, 1),
      0,
      squeeze,
      this.lockBlend * 0.55,
      this.trimReachBlend,
      trimDir,
      gravSink,
      breathLift,
      breathFwd,
      this.gStrainSmooth
    );
    this.applyArmIK(
      this.rightArm,
      this.tmpRight,
      this.tmpRightRot,
      clamp(targets.rightGrip + (panel.blackout ? 0 : wristPressure) + gripDelta, 0, 1),
      this.fireBlend,
      0,
      this.lockBlend,
      0,
      0,
      gravSink,
      breathLift,
      breathFwd,
      this.gStrainSmooth
    );
    const thumb = this.leftArm.thumbBasePivot;
    thumb.rotation.x += Math.abs(key) * 0.58;
    thumb.position.y = -0.004 + 0.009 * Math.abs(key);
    thumb.rotation.y += key * 0.46;
    this.leftArm.thumbDistPivot.rotation.x -= Math.abs(key) * 0.36;
    if (craft.tier === 'sol_drifter') {
      // Oppose the thumb across the vertical horn. Straighten the distal joint
      // into the button's 7.5 mm travel instead of curling behind the plunger.
      const thumb = this.rightArm;
      thumb.thumbBasePivot.position.z = 0.004;
      thumb.thumbBasePivot.rotation.set(-0.74 + this.fireBlend * 0.17, 0.26, -0.16);
      thumb.thumbDistPivot.rotation.x = -0.45 + this.fireBlend * 0.17;
    }

    // Beat-synced LED Knuckle Strip color grammar:
    // Cyan = Attached Laminar | Gold = Dynamic Soar / Slingshot / Ground-Effect / Energy Gain | Magenta = Stall Warning
    const slingshotPulse = craft.aero.slingshotPulse ?? signals.playerSlingshotPulse ?? 0;
    const groundEffectFactor = craft.aero.groundEffectFactor ?? signals.playerGroundEffect ?? 0;
    const isSlingshotOrGroundGold = slingshotPulse > 0.2 || groundEffectFactor > 0.45;
    const gravGoldPulse = isSlingshotOrGroundGold
      ? 0.14 + 0.10 * Math.sin(signals.simTime * 16) + slingshotPulse * 0.16
      : 0;

    // Refined non-blooming jewel LED intensities (0.52..0.98) — crisp color, zero white bloom blowout!
    const beatPulse = 0.52 + Math.pow(1 - signals.beatPhase, 2.2) * 0.24 + gravGoldPulse;
    let colorHex = 0x00d8ec;
    if (panel.hazard || panel.recovering) {
      colorHex = 0xf23898;
    } else if (panel.redout > 0.1 || panel.perfusion < 0.9) {
      colorHex = 0xff7440;
    } else if (releasing || panel.flight?.medium === 'breaching') {
      colorHex = 0x58ffae;
    } else if (
      (panel.air && craft.aero.stallMargin < 0.32) ||
      this.gripEffort > 0.42 ||
      craft.aero.soarBoostPulse > 0.2 ||
      craft.aero.energyRate > 5.5 ||
      isSlingshotOrGroundGold
    ) {
      colorHex = 0xf0be4d;
    }

    // Knuckle rings swell in sequence as the hand closes, then flash together on release.
    for (let i = 0; i < 4; i++) {
      // Each strip follows its own finger. A firm squeeze closes the
      // glove bellows over the back of the hand, exposing more light.
      const effort = releasing ? 1 : clamp(this.gripEffort * 4 - i, 0, 1);
      const width = 1 + effort * 0.55;
      const length = 1.5 + effort * 1.55;
      this.leftArm.knuckleLeds[i].scale.set(width, 0.9, length);
      this.rightArm.knuckleLeds[i].scale.set(width, 0.9, length);
      this.leftArm.knuckleLeds[i].position.z = -0.048 + this.leftArm.fingers[i].proxPivot.rotation.x * -0.006;
      this.rightArm.knuckleLeds[i].position.z = -0.048 + this.rightArm.fingers[i].proxPivot.rotation.x * -0.006;
    }
    const leftBoost = Math.max(this.trimReachBlend > 0.3 ? 0.14 : 0, sigVal * 0.18, Math.abs(key) * 0.38);
    const rightBoost = this.fireBlend * 0.2 + this.lockBlend * 0.16;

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
    this.ledMatL.emissiveIntensity = clamp(beatPulse + leftBoost, 0.45, 0.96);

    this.ledMatR.color.setHex(
      this.fireBlend > 0.45 && colorHex === 0x00d8ec ? 0xf0be4d : colorHex
    );
    this.ledMatR.emissive.copy(this.ledMatR.color);
    this.ledMatR.emissiveIntensity = clamp(beatPulse + rightBoost, 0.45, 0.96);

    // Support reserve on the cuff, or specific energy on legacy aircraft.
    const energyNorm = panel.reserve ?? clamp(craft.aero.specificEnergy / 900, 0.15, 1.0);
    this.watchMat.emissiveIntensity = 0.68 + energyNorm * 0.48;
    if (this.leftArm.watchBars) {
      for (let b = 0; b < this.leftArm.watchBars.length; b++) {
        const threshold = b / 3;
        const barFrac = clamp((energyNorm - threshold) * 3, 0, 1.0);
        const bar = this.leftArm.watchBars[b];
        // A flattened LED has a singular normal matrix. Even a single
        // invalid pixel on its end cap can spread across the bloom chain.
        bar.visible = barFrac > 0;
        bar.scale.x = bar.visible ? barFrac : 1;
      }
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
