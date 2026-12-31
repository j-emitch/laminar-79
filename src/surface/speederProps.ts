import * as THREE from 'three';
import { buildFieldTracks } from '../render/fieldTracks';
import { sampleRenderedInnerGridHeight } from '../sim/surface/surfacePhysicsData';
import type { TerrainField } from '../sim/terrain';
import { CLOUD_WIND_VX, CLOUD_WIND_VZ, type ClimateConfig } from '../sim/climate';
import { clamp, type Vec3 } from '../sim/math';
import type { SpeederPropDef } from '../sim/surface/speederPropsData';

export {
  createSpeederPropRuntime,
  getSpeederPropsForBiome,
  type SpeederPropDef,
  type SpeederPropHit,
  type SpeederPropKind,
  type SpeederPropRuntime,
} from '../sim/surface/speederPropsData';

const MAX_EMISSIVE_INTENSITY = 0.85;
const DEFAULT_WIND_LEN = Math.hypot(CLOUD_WIND_VX, CLOUD_WIND_VZ) || 1;
const DEFAULT_WIND_X = CLOUD_WIND_VX / DEFAULT_WIND_LEN;
const DEFAULT_WIND_Z = CLOUD_WIND_VZ / DEFAULT_WIND_LEN;

function trackDisposable<T extends { dispose(): void }>(
  disposables: Array<{ dispose(): void }>,
  item: T
): T {
  disposables.push(item);
  return item;
}

/**
 * Build the speeder course with animated floating buoys,
 * waving segmented wind socks, restrained emissive intensity (<= 0.85), and clean disposal.
 */
export function buildSpeederPropsGroup(
  props: readonly SpeederPropDef[],
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>,
  terrain?: TerrainField,
  equipmentMaterial?: THREE.MeshStandardMaterial
): { group: THREE.Group; update(simTime: number, windDirXZ?: Vec3): void } {
  const group = new THREE.Group();
  group.name = 'speeder_course_props';

  if (props.length === 0) {
    return {
      group,
      update(): void {
        // Nothing to animate.
      },
    };
  }

  const buoys: SpeederPropDef[] = [];
  const rails: SpeederPropDef[] = [];
  const gates: SpeederPropDef[] = [];
  const pylons: SpeederPropDef[] = [];

  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    switch (p.kind) {
      case 'slalom_buoy':
        buoys.push(p);
        break;
      case 'skim_rail':
        rails.push(p);
        break;
      case 'boost_gate':
        gates.push(p);
        break;
      case 'wind_pylon':
        pylons.push(p);
        break;
    }
  }

  const tmpColor = new THREE.Color();
  const dummy = new THREE.Object3D();

  // Weathered anodized slate hull tone (readable metallic form over water and shadow).
  const isCold = climate.seaLevelTempC <= 4;
  const hullColor = isCold ? 0x5a6878 : 0x646b72;
  const frameColor = isCold ? 0x9ab0c4 : 0x9aa3ad;

  const hullMat = trackDisposable(
    disposables,
    new THREE.MeshStandardMaterial({
      color: hullColor,
      emissiveIntensity: 0,
      roughness: 0.52,
      metalness: 0.38,
    })
  );
  const alloyMat = trackDisposable(
    disposables,
    new THREE.MeshStandardMaterial({
      color: frameColor,
      emissiveIntensity: 0,
      roughness: 0.46,
      metalness: 0.78,
    })
  );

  // Subtle biome-matched emissive glow strictly capped <= 0.85 to avoid bloom blowout.
  const makeGlowMat = (hex: string, baseIntensity: number): THREE.MeshStandardMaterial =>
    trackDisposable(
      disposables,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: new THREE.Color(hex),
        emissiveIntensity: Math.min(MAX_EMISSIVE_INTENSITY, baseIntensity),
        roughness: 0.46,
        metalness: 0.22,
      })
    );

  // Animated handles captured without per-frame allocations.
  let buoyBaseInst: THREE.InstancedMesh | null = null;
  let buoyMastInst: THREE.InstancedMesh | null = null;
  let buoyGlowInst: THREE.InstancedMesh | null = null;
  let buoyFlagInst: THREE.InstancedMesh | null = null;
  let buoyGlowMat: THREE.MeshStandardMaterial | null = null;
  let buoyFlagMat: THREE.MeshStandardMaterial | null = null;

  if (buoys.length > 0) {
    const baseGeo = trackDisposable(disposables, new THREE.CylinderGeometry(1.15, 1.55, 0.9, 12));
    const mastGeo = trackDisposable(disposables, new THREE.CylinderGeometry(0.14, 0.24, 5.2, 8));
    mastGeo.translate(0, 2.9, 0);
    const glowGeo = trackDisposable(disposables, new THREE.CylinderGeometry(0.36, 0.36, 0.85, 12));
    glowGeo.translate(0, 4.9, 0);

    // Sleek tapered retro racing pennant instead of a wide rectangular slab.
    const pennantShape = new THREE.Shape();
    pennantShape.moveTo(0, -0.32);
    pennantShape.lineTo(1.18, -0.04);
    pennantShape.lineTo(1.18, 0.04);
    pennantShape.lineTo(0, 0.32);
    pennantShape.closePath();
    const flagGeo = trackDisposable(
      disposables,
      new THREE.ExtrudeGeometry(pennantShape, { depth: 0.036, bevelEnabled: false })
    );
    flagGeo.translate(0, 0, -0.018);
    flagGeo.rotateY(-Math.PI * 0.5);
    flagGeo.translate(0, 4.08, 0.14);

    buoyGlowMat = makeGlowMat(buoys[0].accentHex, 0.56);
    buoyFlagMat = trackDisposable(
      disposables,
      new THREE.MeshStandardMaterial({
        color: 0xb8c8d0,
        emissive: new THREE.Color(buoys[0].accentHex),
        emissiveIntensity: 0.28,
        roughness: 0.56,
        metalness: 0.16,
      })
    );

    buoyBaseInst = new THREE.InstancedMesh(baseGeo, hullMat, buoys.length);
    buoyMastInst = new THREE.InstancedMesh(mastGeo, alloyMat, buoys.length);
    buoyGlowInst = new THREE.InstancedMesh(glowGeo, buoyGlowMat, buoys.length);
    buoyFlagInst = new THREE.InstancedMesh(flagGeo, buoyFlagMat, buoys.length);

    buoyBaseInst.name = 'speeder_buoy_bases';
    buoyMastInst.name = 'speeder_buoy_masts';
    buoyGlowInst.name = 'speeder_buoy_beacons';
    buoyFlagInst.name = 'speeder_buoy_flags';

    for (let i = 0; i < buoys.length; i++) {
      tmpColor.set(buoys[i].accentHex);
      buoyGlowInst.setColorAt(i, tmpColor);
      buoyFlagInst.setColorAt(i, tmpColor);
    }
    if (buoyGlowInst.instanceColor) buoyGlowInst.instanceColor.needsUpdate = true;
    if (buoyFlagInst.instanceColor) buoyFlagInst.instanceColor.needsUpdate = true;

    group.add(buoyBaseInst, buoyMastInst, buoyGlowInst, buoyFlagInst);
    disposables.push(buoyBaseInst, buoyMastInst, buoyGlowInst, buoyFlagInst);
  }

  const updateTracks = buildFieldTracks(group, rails, gates, disposables, terrain, equipmentMaterial);

  let pylonBaseInst: THREE.InstancedMesh | null = null;
  let pylonMastInst: THREE.InstancedMesh | null = null;
  let pylonBeaconInst: THREE.InstancedMesh | null = null;
  let sockSeg0Inst: THREE.InstancedMesh | null = null;
  let sockSeg1Inst: THREE.InstancedMesh | null = null;
  let sockSeg2Inst: THREE.InstancedMesh | null = null;
  let pylonGlowMat: THREE.MeshStandardMaterial | null = null;

  if (pylons.length > 0) {
    const baseGeo = trackDisposable(disposables, new THREE.CylinderGeometry(1.05, 1.65, 1.1, 10));
    baseGeo.translate(0, 0.2, 0);
    const mastGeo = trackDisposable(disposables, new THREE.CylinderGeometry(0.11, 0.26, 13.5, 8));
    mastGeo.translate(0, 7.1, 0);
    const beaconGeo = trackDisposable(disposables, new THREE.SphereGeometry(0.32, 10, 8));
    beaconGeo.translate(0, 14.1, 0);

    // Open-ended tapered windsock segments oriented along local +Z so wind yaw rotates cleanly.
    const seg0Geo = trackDisposable(
      disposables,
      new THREE.CylinderGeometry(0.62, 0.78, 1.75, 12, 1, true)
    );
    seg0Geo.rotateX(Math.PI * 0.5);
    seg0Geo.translate(0, 0, 0.875);

    const seg1Geo = trackDisposable(
      disposables,
      new THREE.CylinderGeometry(0.46, 0.62, 1.65, 12, 1, true)
    );
    seg1Geo.rotateX(Math.PI * 0.5);
    seg1Geo.translate(0, 0, 0.825);

    const seg2Geo = trackDisposable(
      disposables,
      new THREE.CylinderGeometry(0.28, 0.46, 1.5, 12, 1, true)
    );
    seg2Geo.rotateX(Math.PI * 0.5);
    seg2Geo.translate(0, 0, 0.75);

    pylonGlowMat = makeGlowMat(pylons[0].accentHex, 0.56);
    const sockStripeMat = trackDisposable(
      disposables,
      new THREE.MeshStandardMaterial({
        color: 0xf4f7fa,
        emissive: new THREE.Color(0x3a4a58),
        emissiveIntensity: 0.16,
        roughness: 0.68,
        metalness: 0.05,
        side: THREE.DoubleSide,
      })
    );
    const sockAccentMat = trackDisposable(
      disposables,
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: new THREE.Color(pylons[0].accentHex),
        emissiveIntensity: 0.44,
        roughness: 0.62,
        metalness: 0.06,
        side: THREE.DoubleSide,
      })
    );

    pylonBaseInst = new THREE.InstancedMesh(baseGeo, hullMat, pylons.length);
    pylonMastInst = new THREE.InstancedMesh(mastGeo, alloyMat, pylons.length);
    pylonBeaconInst = new THREE.InstancedMesh(beaconGeo, pylonGlowMat, pylons.length);
    sockSeg0Inst = new THREE.InstancedMesh(seg0Geo, sockAccentMat, pylons.length);
    sockSeg1Inst = new THREE.InstancedMesh(seg1Geo, sockStripeMat, pylons.length);
    sockSeg2Inst = new THREE.InstancedMesh(seg2Geo, sockAccentMat, pylons.length);

    pylonBaseInst.name = 'speeder_wind_bases';
    pylonMastInst.name = 'speeder_wind_masts';
    pylonBeaconInst.name = 'speeder_wind_beacons';
    sockSeg0Inst.name = 'speeder_wind_sock_0';
    sockSeg1Inst.name = 'speeder_wind_sock_1';
    sockSeg2Inst.name = 'speeder_wind_sock_2';

    for (let i = 0; i < pylons.length; i++) {
      tmpColor.set(pylons[i].accentHex);
      pylonBeaconInst.setColorAt(i, tmpColor);
      sockSeg0Inst.setColorAt(i, tmpColor);
      sockSeg2Inst.setColorAt(i, tmpColor);
    }
    if (pylonBeaconInst.instanceColor) pylonBeaconInst.instanceColor.needsUpdate = true;
    if (sockSeg0Inst.instanceColor) sockSeg0Inst.instanceColor.needsUpdate = true;
    if (sockSeg2Inst.instanceColor) sockSeg2Inst.instanceColor.needsUpdate = true;

    group.add(
      pylonBaseInst,
      pylonMastInst,
      pylonBeaconInst,
      sockSeg0Inst,
      sockSeg1Inst,
      sockSeg2Inst
    );
    disposables.push(
      pylonBaseInst,
      pylonMastInst,
      pylonBeaconInst,
      sockSeg0Inst,
      sockSeg1Inst,
      sockSeg2Inst
    );
  }

  const hasFloatingPylon = pylons.some(p => p.onWater);
  let staticInitialized = false;

  const update = (simTime: number, windDirXZ?: Vec3): void => {
    const t = Number.isFinite(simTime) ? simTime : 0;

    // Normalize downwind vector safely for windsock orientation.
    let wx = DEFAULT_WIND_X;
    let wz = DEFAULT_WIND_Z;
    let windSpeedScale = 1.0;
    if (windDirXZ) {
      const len = Math.hypot(
        Number.isFinite(windDirXZ.x) ? windDirXZ.x : 0,
        Number.isFinite(windDirXZ.z) ? windDirXZ.z : 0
      );
      if (len > 1e-4) {
        wx = windDirXZ.x / len;
        wz = windDirXZ.z / len;
        windSpeedScale = clamp(len, 0.4, 1.8);
      }
    }
    const windYaw = Math.atan2(wx, wz);

    // Gentle restrained pulse strictly below 0.85 bloom threshold.
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.6);
    if (buoyGlowMat) buoyGlowMat.emissiveIntensity = 0.52 + pulse * 0.22;
    if (pylonGlowMat) pylonGlowMat.emissiveIntensity = 0.48 + pulse * 0.20;

    // Animated slalom buoys (bob + roll/pitch on water).
    if (buoyBaseInst && buoyMastInst && buoyGlowInst && buoyFlagInst) {
      for (let i = 0; i < buoys.length; i++) {
        const p = buoys[i];
        const phase = i * 1.37 + p.pos.x * 0.02 + p.pos.z * 0.015;
        const bob = p.onWater ? Math.sin(t * 1.9 + phase) * 0.24 : 0;
        const swayX = p.onWater ? Math.sin(t * 1.35 + phase) * 0.07 : 0;
        const swayZ = p.onWater ? Math.cos(t * 1.15 + phase) * 0.07 : 0;

        dummy.position.set(p.pos.x, p.pos.y + bob, p.pos.z);
        dummy.rotation.set(swayX, p.yawRad, swayZ);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();

        buoyBaseInst.setMatrixAt(i, dummy.matrix);
        buoyMastInst.setMatrixAt(i, dummy.matrix);
        buoyGlowInst.setMatrixAt(i, dummy.matrix);

        // Rotate flag downwind on mast while keeping buoy bob.
        dummy.rotation.set(swayX, windYaw, swayZ);
        dummy.updateMatrix();
        buoyFlagInst.setMatrixAt(i, dummy.matrix);
      }
      buoyBaseInst.instanceMatrix.needsUpdate = true;
      buoyMastInst.instanceMatrix.needsUpdate = true;
      buoyGlowInst.instanceMatrix.needsUpdate = true;
      buoyFlagInst.instanceMatrix.needsUpdate = true;
    }

    updateTracks?.(t);

    // Wind pylons with 3-segment articulated waving windsocks aligned to apparent wind.
    if (
      pylonBaseInst &&
      pylonMastInst &&
      pylonBeaconInst &&
      sockSeg0Inst &&
      sockSeg1Inst &&
      sockSeg2Inst
    ) {
      for (let i = 0; i < pylons.length; i++) {
        const p = pylons[i];
        const phase = i * 2.1 + p.pos.x * 0.013;
        const heave = p.onWater ? Math.sin(t * 1.55 + phase) * 0.16 : 0;
        const by = p.pos.y + heave;

        if (!staticInitialized || p.onWater) {
          dummy.position.set(p.pos.x, by, p.pos.z);
          dummy.rotation.set(0, p.yawRad, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          pylonMastInst.setMatrixAt(i, dummy.matrix);
          pylonBeaconInst.setMatrixAt(i, dummy.matrix);
          if (!p.onWater && terrain) {
            // Extend only the foot down a bank. The top and mast stay at
            // their authored heights. Sample once at the ten skirt corners.
            let bottom = by - .35;
            for (let j = 0; j < 10; j++) {
              const a = p.yawRad + j * Math.PI / 5;
              const x = p.pos.x + 1.65 * Math.sin(a), z = p.pos.z + 1.65 * Math.cos(a);
              bottom = Math.min(bottom, sampleRenderedInnerGridHeight(terrain, x, z, true) - .32);
            }
            dummy.scale.y = (by + .75 - bottom) / 1.1;
            dummy.position.y += .75 * (1 - dummy.scale.y);
            dummy.updateMatrix();
          }
          pylonBaseInst.setMatrixAt(i, dummy.matrix);
        }

        const anchorY = by + 12.6;
        const waveRate = 4.6 * windSpeedScale;
        const wag0 = Math.sin(t * waveRate + phase) * 0.1;
        const pitch0 = 0.05 + Math.cos(t * waveRate * 0.8 + phase) * 0.06;
        const startX = p.pos.x + wx * 0.45;
        const startZ = p.pos.z + wz * 0.45;

        // Segment 0
        dummy.position.set(startX, anchorY, startZ);
        dummy.rotation.set(pitch0, windYaw + wag0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sockSeg0Inst.setMatrixAt(i, dummy.matrix);

        const y0 = windYaw + wag0;
        const len0 = 1.65;
        const s1x = startX + Math.sin(y0) * Math.cos(pitch0) * len0;
        const s1y = anchorY - Math.sin(pitch0) * len0;
        const s1z = startZ + Math.cos(y0) * Math.cos(pitch0) * len0;

        // Segment 1
        const wag1 = Math.sin(t * waveRate + phase - 1.15) * 0.2;
        const pitch1 = 0.08 + Math.cos(t * waveRate * 0.9 + phase - 1.0) * 0.1;
        dummy.position.set(s1x, s1y, s1z);
        dummy.rotation.set(pitch1, windYaw + wag1, 0);
        dummy.updateMatrix();
        sockSeg1Inst.setMatrixAt(i, dummy.matrix);

        const y1 = windYaw + wag1;
        const len1 = 1.55;
        const s2x = s1x + Math.sin(y1) * Math.cos(pitch1) * len1;
        const s2y = s1y - Math.sin(pitch1) * len1;
        const s2z = s1z + Math.cos(y1) * Math.cos(pitch1) * len1;

        // Segment 2 (tail flutter)
        const wag2 = Math.sin(t * waveRate + phase - 2.3) * 0.32;
        const pitch2 = 0.1 + Math.cos(t * waveRate + phase - 2.0) * 0.14;
        dummy.position.set(s2x, s2y, s2z);
        dummy.rotation.set(pitch2, windYaw + wag2, 0);
        dummy.updateMatrix();
        sockSeg2Inst.setMatrixAt(i, dummy.matrix);
      }
      if (!staticInitialized || hasFloatingPylon) {
        pylonBaseInst.instanceMatrix.needsUpdate = true;
        pylonMastInst.instanceMatrix.needsUpdate = true;
        pylonBeaconInst.instanceMatrix.needsUpdate = true;
      }
      sockSeg0Inst.instanceMatrix.needsUpdate = true;
      sockSeg1Inst.instanceMatrix.needsUpdate = true;
      sockSeg2Inst.instanceMatrix.needsUpdate = true;
    }

    if (!staticInitialized) {
      staticInitialized = true;
      group.traverse((child) => {
        if (child instanceof THREE.InstancedMesh) {
          child.computeBoundingSphere();
          // An instance can reach the opposite end of a sway cycle before
          // this static bound is tested again. The sock tip swings 5.15 m
          // from the mast, while buoys roll by .07 rad and bob by .24 m.
          const sock = child === sockSeg0Inst || child === sockSeg1Inst || child === sockSeg2Inst;
          child.boundingSphere!.radius += sock ? 11 : 1.7;
        }
      });
    }
  };

  // Populate initial matrices and bounding spheres immediately.
  update(0);

  return { group, update };
}
