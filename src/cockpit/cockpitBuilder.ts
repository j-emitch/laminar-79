import { jetValve, leverTravel } from './jetValve';
import { gyroPosition, PILLAR } from './stardust';
import { wingLamp } from './formationScope';
import { seatDialDegrees } from './loadForecast';
import { instruments } from './flightInstruments';
import * as THREE from 'three';
import { getClimatePreset, type ClimateConfig } from '../sim/climate';
import { clamp, type Vec3 } from '../sim/math';
import type { AircraftState, CraftTierId, SimSignals, TutorialFocus } from '../sim/types';
import { createCanopyGlass, type CanopyGlassSystem } from './canopyGlass';
import { CockpitCrtDisplay } from './crtDisplay';
import {
  computeHelmetNdcBounds,
  createHelmetVisor,
  type HelmetNdcBounds,
  type HelmetVisorSystem,
} from './helmetVisor';
import { EmbodiedPilotRig, type HandPoseTargets } from './ikHands';
import { getCockpitPbrMaps, type CockpitPbrLibrary, type CwpLampKey } from './pbrTextures';

export { computeHelmetNdcBounds, createHelmetVisor, type HelmetNdcBounds, type HelmetVisorSystem };

const DEFAULT_WORLD_DOWN: Vec3 = { x: 0, y: -1, z: 0 };

interface GravitometerBrowCluster {
  group: THREE.Group;
  update(craft: AircraftState, signals: SimSignals): void;
}

/**
 * Physical 3D Retro-1979 Gravitometer Plumb-Bob Dome + GND EFF / TERRAIN Jewel Micro-Lamp
 * mounted on the left CRT glare-shield brow (x = -0.145, y = -0.138, z = -0.662 — symmetric
 * to T1's right-brow SAS/GOV annunciator, clear of the center Slip/Skid tube & left Airspeed dial).
 */
function createGravitometerBrowCluster(
  root: THREE.Group,
  pbr: CockpitPbrLibrary
): GravitometerBrowCluster {
  const gravGroup = new THREE.Group();
  gravGroup.position.set(-0.145, -0.138, -0.662);
  gravGroup.rotation.set(-0.18, 0.06, 0);
  root.add(gravGroup);

  const recessMat = new THREE.MeshStandardMaterial({
    color: 0x0b0916,
    metalness: 0.48,
    roughness: 0.54,
    envMapIntensity: 0.45,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xaab4c4,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0022,
    metalness: 0.78,
    roughness: 0.32,
    envMapIntensity: 0.58,
  });
  const goldTrimMat = new THREE.MeshStandardMaterial({
    color: 0xc29c4c,
    metalness: 0.80,
    roughness: 0.32,
    envMapIntensity: 0.58,
  });

  // Compact housing plinth holding the Gravitometer Dome + side GND EFF / TERRAIN micro-lamp
  const housingBezel = new THREE.Mesh(
    new THREE.BoxGeometry(0.068, 0.038, 0.011),
    chromeMat
  );
  housingBezel.position.set(-0.009, 0, -0.005);
  const housingPanel = new THREE.Mesh(
    new THREE.BoxGeometry(0.063, 0.033, 0.015),
    recessMat
  );
  housingPanel.position.set(-0.009, 0, -0.001);
  gravGroup.add(housingBezel, housingPanel);

  // 1. Gravitometer Dome (radius ~0.022) centered at local (0.003, 0, 0.004)
  const domePivot = new THREE.Group();
  domePivot.position.set(0.003, 0, 0.004);
  gravGroup.add(domePivot);

  // Deep matte dark backing disc + faint cardinal crosshairs so internal plumb-bob pops with high contrast
  const domeBackMat = new THREE.MeshStandardMaterial({
    color: 0x050814,
    metalness: 0.35,
    roughness: 0.72,
  });
  const domeBackplate = new THREE.Mesh(new THREE.CircleGeometry(0.0196, 20), domeBackMat);
  domeBackplate.position.z = 0.0004;

  const crosshairMat = new THREE.MeshBasicMaterial({
    color: 0x1e5c78,
    transparent: true,
    opacity: 0.55,
  });
  const crossH = new THREE.Mesh(new THREE.PlaneGeometry(0.032, 0.0009), crosshairMat);
  crossH.position.z = 0.0007;
  const crossV = new THREE.Mesh(new THREE.PlaneGeometry(0.0009, 0.032), crosshairMat);
  crossV.position.z = 0.0007;

  // Center gold anchor socket where the magnetic plumb-stem articulates
  const anchorSocket = new THREE.Mesh(new THREE.SphereGeometry(0.0025, 10, 8), goldTrimMat);
  anchorSocket.position.z = 0.0014;

  // Brushed-chrome equatorial gimbal ring + inner gold cardinal reference ring
  const gimbalRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.0215, 0.0022, 8, 24),
    chromeMat
  );
  const innerIndexRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.0185, 0.0011, 6, 20),
    goldTrimMat
  );
  innerIndexRing.position.z = 0.001;
  domePivot.add(domeBackplate, crossH, crossV, anchorSocket, gimbalRing, innerIndexRing);

  // Translucent dark-tinted optical glass hemisphere dome (opacity 0.28 + clean cyan/gold specular highlight)
  const glassDomeMat = new THREE.MeshStandardMaterial({
    color: 0x0f253c,
    emissive: 0x154a6a,
    emissiveIntensity: 0.22,
    metalness: 0.24,
    roughness: 0.08,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const glassDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.0212, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.54),
    glassDomeMat
  );
  glassDome.rotation.x = Math.PI * 0.5;
  glassDome.renderOrder = 2;

  // Crisp upper-left optical specular highlight crescent on the curved dome surface (sub-bloom!)
  const domeSpecMat = new THREE.MeshStandardMaterial({
    color: 0x8efaff,
    emissive: 0x62efff,
    emissiveIntensity: 0.42,
    roughness: 0.08,
    transparent: true,
    opacity: 0.46,
    depthWrite: false,
  });
  const domeSpecularArc = new THREE.Mesh(
    new THREE.TorusGeometry(0.0162, 0.00085, 6, 14, Math.PI * 0.44),
    domeSpecMat
  );
  domeSpecularArc.position.set(0, 0, 0.0138);
  domeSpecularArc.rotation.set(0, 0, Math.PI * 0.58);
  domeSpecularArc.renderOrder = 3;
  domePivot.add(glassDome, domeSpecularArc);

  // Internal Plumb-Bob Pivot (articulated 3D magnetic stem + floating magnetic plumb-bob jewel + halo ring)
  const plumbPivot = new THREE.Group();
  plumbPivot.position.set(0, 0, 0.0014);
  domePivot.add(plumbPivot);

  const stemMat = new THREE.MeshStandardMaterial({
    color: 0xaaf7ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 0.85,
    metalness: 0.65,
    roughness: 0.2,
  });
  // Unit-length stem extending from local origin along +Z toward the floating jewel
  const plumbStemGeo = new THREE.CylinderGeometry(0.0012, 0.0017, 1.0, 8);
  plumbStemGeo.translate(0, 0.5, 0);
  plumbStemGeo.rotateX(Math.PI * 0.5);
  const plumbStem = new THREE.Mesh(plumbStemGeo, stemMat);
  plumbPivot.add(plumbStem);

  const plumbJewelMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.35,
    roughness: 0.14,
    metalness: 0.2,
  });
  const plumbJewel = new THREE.Mesh(
    new THREE.SphereGeometry(0.0056, 14, 12),
    plumbJewelMat
  );
  plumbJewel.position.set(0, 0, 0.0085);

  const jewelCollar = new THREE.Mesh(
    new THREE.TorusGeometry(0.0074, 0.00085, 6, 18),
    goldTrimMat
  );
  plumbJewel.add(jewelCollar);
  plumbPivot.add(plumbJewel);

  // 2. Sleek Miniature GND EFF / TERRAIN Jewel Micro-Lamp tucked right beside the Gravitometer
  const lampCollarGeo = new THREE.CylinderGeometry(0.0076, 0.0088, 0.007, 12);
  lampCollarGeo.rotateX(Math.PI * 0.5);
  const lampCollar = new THREE.Mesh(lampCollarGeo, goldTrimMat);
  lampCollar.position.set(-0.028, 0, 0.005);

  const gndTerrainLampMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 0.25,
    roughness: 0.18,
  });
  const gndTerrainLamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.0062, 10, 10),
    gndTerrainLampMat
  );
  gndTerrainLamp.position.set(-0.028, 0, 0.008);
  gravGroup.add(lampCollar, gndTerrainLamp);

  // Pre-allocated scratch vectors (zero per-frame heap allocations)
  const scratchBodyDir: Vec3 = { x: 0, y: -1, z: 0 };
  const scratchUnitZ = new THREE.Vector3(0, 0, 1);
  const scratchStemDir = new THREE.Vector3(0, 0, 1);

  return {
    group: gravGroup,
    update(craft: AircraftState, signals: SimSignals) {
      const gravityWellPull = clamp(
        craft.aero.gravityWellPull ?? signals.playerGravityPull ?? 0,
        0,
        1
      );
      const slingshotPulse = clamp(
        craft.aero.slingshotPulse ?? signals.playerSlingshotPulse ?? 0,
        0,
        1
      );
      const groundEffectFactor = clamp(
        craft.aero.groundEffectFactor ?? signals.playerGroundEffect ?? 0,
        0,
        1
      );
      const terrainProximityWarn = instruments(signals, craft).near;

      // Zero-allocation inline qInvRotateVec(craft.quat, dominantBodyDir) into scratchBodyDir
      const worldDir = craft.aero.dominantBodyDir ?? DEFAULT_WORLD_DOWN;
      const vx = worldDir.x;
      const vy = worldDir.y;
      const vz = worldDir.z;
      const qx = -craft.quat.x;
      const qy = -craft.quat.y;
      const qz = -craft.quat.z;
      const qw = craft.quat.w;
      const tx = 2 * (qy * vz - qz * vy);
      const ty = 2 * (qz * vx - qx * vz);
      const tz = 2 * (qx * vy - qy * vx);
      scratchBodyDir.x = vx + qw * tx + (qy * tz - qz * ty);
      scratchBodyDir.y = vy + qw * ty + (qz * tx - qx * tz);
      scratchBodyDir.z = vz + qw * tz + (qx * ty - qy * tx);

      // Plumb-bob leans unmistakably in 3D toward body-local dominantBodyDir proportionally to gravityWellPull,
      // strictly radially bounded inside the 0.0212 optical glass dome so it never clips the dome wall!
      const leanGain = clamp(0.18 + gravityWellPull * 0.82, 0, 1);
      let dx = scratchBodyDir.x * leanGain * 0.0106;
      let dy = scratchBodyDir.y * leanGain * 0.0106;
      const latRad = Math.hypot(dx, dy);
      const maxLatRad = 0.0096;
      if (latRad > maxLatRad) {
        const s = maxLatRad / latRad;
        dx *= s;
        dy *= s;
      }
      const dz = clamp(-scratchBodyDir.z * leanGain * 0.0034, -0.0022, 0.0034);
      const jz = 0.0085 + dz;

      plumbJewel.position.set(dx, dy, jz);
      // Articulate the magnetic stem directly from the center gold socket to the floating jewel (pure local math!)
      scratchStemDir.set(dx, dy, jz);
      const stemLen = Math.max(0.003, scratchStemDir.length());
      scratchStemDir.multiplyScalar(1 / stemLen);
      plumbStem.scale.set(1, 1, stemLen);
      plumbStem.quaternion.setFromUnitVectors(scratchUnitZ, scratchStemDir);
      jewelCollar.rotation.x = clamp(dy * 55, -0.7, 0.7);
      jewelCollar.rotation.y = clamp(-dx * 55, -0.7, 0.7);

      // Subtle equatorial gimbal ring response
      gimbalRing.rotation.x = clamp(scratchBodyDir.y * gravityWellPull * 0.32, -0.34, 0.34);
      gimbalRing.rotation.y = clamp(scratchBodyDir.x * gravityWellPull * 0.32, -0.34, 0.34);

      // Gravitometer Plumb-Bob Jewel & optical glass highlight color grammar:
      // Serene Cyan under uniform planetary gravity, shifting to warm Gold when pulling toward an
      // orbiting planetoid (gravityWellPull > 0.15), pulsing luminous Gold during Slingshot (slingshotPulse > 0.2)
      if (slingshotPulse > 0.2) {
        const pulseWave = 0.5 + 0.5 * Math.sin(signals.simTime * 18);
        plumbJewelMat.color.setHex(0xffe599);
        plumbJewelMat.emissive.setHex(0xffd166);
        plumbJewelMat.emissiveIntensity = 1.55 + pulseWave * 0.7 + slingshotPulse * 0.55;
        stemMat.color.setHex(0xffe599);
        stemMat.emissive.setHex(0xffd166);
        stemMat.emissiveIntensity = 1.25;
        glassDomeMat.emissive.setHex(0x523c10);
        domeSpecMat.color.setHex(0xffe799);
        domeSpecMat.emissive.setHex(0xffd166);
      } else if (gravityWellPull > 0.15) {
        plumbJewelMat.color.setHex(0xffd166);
        plumbJewelMat.emissive.setHex(0xffd166);
        plumbJewelMat.emissiveIntensity = 1.35 + gravityWellPull * 0.65;
        stemMat.color.setHex(0xffd166);
        stemMat.emissive.setHex(0xffd166);
        stemMat.emissiveIntensity = 1.05;
        glassDomeMat.emissive.setHex(0x423212);
        domeSpecMat.color.setHex(0xffe28a);
        domeSpecMat.emissive.setHex(0xffd166);
      } else {
        plumbJewelMat.color.setHex(0x00f5ff);
        plumbJewelMat.emissive.setHex(0x00f5ff);
        plumbJewelMat.emissiveIntensity = 1.28;
        stemMat.color.setHex(0xaaf7ff);
        stemMat.emissive.setHex(0x00f5ff);
        stemMat.emissiveIntensity = 0.85;
        glassDomeMat.emissive.setHex(0x154a6a);
        domeSpecMat.color.setHex(0x8efaff);
        domeSpecMat.emissive.setHex(0x62efff);
      }

      // GND EFF / TERRAIN Jewel Micro-Lamp color grammar:
      // Pulsing Hot-Pink when terrainProximityWarn is active;
      // Glowing warm Gold when skimming in Wieselsberger Ground Effect (groundEffectFactor > 0.25);
      // Sub-bloom standby cyan otherwise.
      if (terrainProximityWarn) {
        const warnWave = 0.5 + 0.5 * Math.sin(signals.simTime * 22);
        gndTerrainLampMat.color.setHex(0xff3ea5);
        gndTerrainLampMat.emissive.setHex(0xff3ea5);
        gndTerrainLampMat.emissiveIntensity = 1.35 + warnWave * 1.25;
      } else if (groundEffectFactor > 0.25) {
        gndTerrainLampMat.color.setHex(0xffd166);
        gndTerrainLampMat.emissive.setHex(0xffd166);
        gndTerrainLampMat.emissiveIntensity = 1.15 + groundEffectFactor * 1.05;
      } else {
        gndTerrainLampMat.color.setHex(0x00f5ff);
        gndTerrainLampMat.emissive.setHex(0x00f5ff);
        gndTerrainLampMat.emissiveIntensity = 0.22 + groundEffectFactor * 0.8;
      }
    },
  };
}

export interface ActiveCockpit {
  root: THREE.Group;
  tier: CraftTierId;
  crt: CockpitCrtDisplay;
  pilotRig: EmbodiedPilotRig;
  setMirrorTexture?(tex: THREE.Texture): void;
  setRadioRxActive?(active: boolean): void;
  update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig): void;
}

interface DynamicCockpitSubsystem {
  update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig): void;
}

interface PeripheralHardwareSystem extends DynamicCockpitSubsystem {
  setMirrorTexture(tex: THREE.Texture): void;
  setRadioRxActive(active: boolean): void;
  isRadioRxActive(): boolean;
}

interface SharedCockpitSystems {
  gravitometer: GravitometerBrowCluster;
  masterWarningPanel: DynamicCockpitSubsystem;
  lighting: DynamicCockpitSubsystem;
  canopyGlass: CanopyGlassSystem;
  peripherals: PeripheralHardwareSystem;
  exteriorWings: DynamicCockpitSubsystem;
  pbr: CockpitPbrLibrary;
}

let cachedWhiskeyCompassTex: THREE.CanvasTexture | null = null;

/**
 * Generates crisp retro-1979 illuminated standby magnetic "Whiskey Compass" drum card texture (once).
 * Wraps seamlessly 360° around the internal fluid-damped compass cylinder:
 *   N / 3 / 6 / E / 12 / 15 / S / 21 / 24 / W / 30 / 33
 * Centered with North (0°) at u = 0.5 so zero numerals ever split across the UV seam!
 */
function getWhiskeyCompassTexture(): THREE.CanvasTexture {
  if (cachedWhiskeyCompassTex) return cachedWhiskeyCompassTex;
  const w = 512;
  const h = 112;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    // Deep optical fluid-chamber black card
    ctx.fillStyle = '#060910';
    ctx.fillRect(0, 0, w, h);

    // Subtle upper/lower warm amber instrument border lines
    ctx.fillStyle = 'rgba(255, 200, 92, 0.36)';
    ctx.fillRect(0, 12, w, 2);
    ctx.fillRect(0, h - 14, w, 2);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Map heading deg [0..360) with 0° (N) at x = w * 0.5 -> seamless wrap!
    for (let deg = 0; deg < 360; deg += 5) {
      const u = ((deg / 360) + 0.5) % 1;
      const x = u * w;
      const isCardinal = deg % 90 === 0;
      const isMajor = deg % 30 === 0;
      const isTen = deg % 10 === 0;
      const tickH = isCardinal ? 20 : isMajor ? 15 : isTen ? 10 : 6;

      ctx.strokeStyle = isCardinal
        ? '#ffd166'
        : isMajor
          ? '#d8f6ff'
          : 'rgba(184, 224, 240, 0.65)';
      ctx.lineWidth = isCardinal ? 2.8 : isMajor ? 2.1 : 1.2;
      ctx.beginPath();
      ctx.moveTo(x, h - 16);
      ctx.lineTo(x, h - 16 - tickH);
      ctx.stroke();

      if (isMajor) {
        const label =
          deg === 0
            ? 'N'
            : deg === 90
              ? 'E'
              : deg === 180
                ? 'S'
                : deg === 270
                  ? 'W'
                  : String(deg / 10);
        ctx.font = isCardinal
          ? 'bold 34px ui-monospace, SFMono-Regular, monospace'
          : 'bold 26px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = isCardinal ? '#ffd166' : '#e6f8ff';
        ctx.fillText(label, x, 46);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  cachedWhiskeyCompassTex = tex;
  return tex;
}

/**
 * Dynamic World-Bounce Cockpit Lighting + Real Live Sweeping Cockpit Shadows:
 * - Shadow-casting interior DirectionalLight (1024x1024 tight cockpit frustum ±1.15m) tracking world
 *   sunDir rotated into craft body-local frame -> bow, A-pillars, mirror, compass, yoke & hands cast
 *   real dynamic sweeping shadows across the glare-shield, leather bolsters & walnut consoles as you bank!
 * - Disciplined radiance (sunBounce <= 1.65) to eliminate specular whiteout bloom blobs.
 */
function createDynamicCockpitLighting(root: THREE.Group, tier: CraftTierId): DynamicCockpitSubsystem {
  // Subtle CRT & interior instrument fill lights (strictly restrained against bloom blowout)
  const dashLight = new THREE.PointLight(0x6de4ff, 0.34, 1.9);
  dashLight.position.set(0, 0.06, -0.38);
  root.add(dashLight);

  const warmAccentLight = new THREE.PointLight(
    tier === 'velvet_saucer' ? 0xc268eb : 0xe88a58,
    0.16,
    1.7
  );
  warmAccentLight.position.set(-0.36, -0.06, -0.28);
  root.add(warmAccentLight);

  // Dynamic sky & terrain world-bounce hemisphere light (balanced so directional sun shadows pop cleanly!)
  const hemiBounce = new THREE.HemisphereLight(0xb0cfe8, 0x5c6e7c, 0.36);
  hemiBounce.position.set(0, 0.8, -0.2);
  root.add(hemiBounce);

  // Real shadow-casting directional sunlight sweeping across brushed aluminum, stitched leather & gloves!
  const sunBounceLight = new THREE.DirectionalLight(0xfff4dc, 1.48);
  sunBounceLight.position.set(-1.1, 1.35, -1.45);
  sunBounceLight.castShadow = true;
  sunBounceLight.shadow.mapSize.set(1024, 1024);
  sunBounceLight.shadow.camera.left = -0.92;
  sunBounceLight.shadow.camera.right = 0.92;
  sunBounceLight.shadow.camera.top = 0.92;
  sunBounceLight.shadow.camera.bottom = -0.92;
  sunBounceLight.shadow.camera.near = 0.22;
  sunBounceLight.shadow.camera.far = 4.2;
  sunBounceLight.shadow.bias = -0.0005;
  sunBounceLight.shadow.normalBias = 0.005;
  sunBounceLight.shadow.camera.updateProjectionMatrix();

  const sunTarget = new THREE.Object3D();
  sunTarget.position.set(0, -0.24, -0.46);
  root.add(sunBounceLight, sunTarget);
  sunBounceLight.target = sunTarget;

  // Volumetric Interior Cockpit Sun-Beam Shafts (ultra-delicate additive grazing rays that stream
  // across the dash in direct sunlight and vanish crisply when diving into cliff/arch shadows!)
  const sunBeamUniforms = {
    uColor: { value: new THREE.Color(0xffe8c0) },
    uIntensity: { value: 0.0 },
  };
  const sunBeamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: sunBeamUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vBeamUv;
      void main() {
        vBeamUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vBeamUv;
      void main() {
        if (uIntensity < 0.004) discard;
        float across = sin(vBeamUv.x * 3.14159265);
        across = across * across;
        float along = smoothstep(0.0, 0.25, vBeamUv.y) * (1.0 - smoothstep(0.45, 1.0, vBeamUv.y));
        float alpha = across * along * uIntensity * 0.085;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
  const sunBeamGroup = new THREE.Group();
  sunBeamGroup.position.set(0, -0.16, -0.44);
  const beamGeo = new THREE.PlaneGeometry(0.44, 0.92);
  const beamPlaneA = new THREE.Mesh(beamGeo, sunBeamMat);
  const beamPlaneB = new THREE.Mesh(beamGeo, sunBeamMat);
  beamPlaneB.rotation.y = Math.PI * 0.5;
  beamPlaneA.renderOrder = 3;
  beamPlaneB.renderOrder = 3;
  sunBeamGroup.add(beamPlaneA, beamPlaneB);
  root.add(sunBeamGroup);

  let cachedClimateId: string | null = null;
  let cachedPreset: ClimateConfig = getClimatePreset('alpine_mountains');
  let sunSmooth = 1.0;
  const targetSunCol = new THREE.Color(0xfff4dc);
  const targetSkyCol = new THREE.Color(0xb0cfe8);
  const targetGroundCol = new THREE.Color(0x5c6e7c);
  const cloudDiffuseSky = new THREE.Color(0xc2d6ea);
  const cloudDiffuseGround = new THREE.Color(0x72869a);
  const canyonShadeSky = new THREE.Color(0x6c8cb0);
  const beamDirScratch = new THREE.Vector3(0, 1, 0);
  const beamUpAxis = new THREE.Vector3(0, 1, 0);

  return {
    update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig) {
      const safeDt = clamp(dt, 0.001, 0.05);
      const activeId = climate?.id ?? signals.climateId ?? craft.aero.climateId ?? 'alpine_mountains';
      if (climate) {
        cachedPreset = climate;
        cachedClimateId = climate.id;
      } else if (activeId !== cachedClimateId) {
        cachedPreset = getClimatePreset(activeId);
        cachedClimateId = activeId;
      }

      // Rotate world sunDir into craft body-local frame (zero-alloc inline conjugate quaternion)
      const sx = cachedPreset.sunDir.x;
      const sy = cachedPreset.sunDir.y;
      const sz = cachedPreset.sunDir.z;
      const qx = -craft.quat.x;
      const qy = -craft.quat.y;
      const qz = -craft.quat.z;
      const qw = craft.quat.w;
      const tx = 2 * (qy * sz - qz * sy);
      const ty = 2 * (qz * sx - qx * sz);
      const tz = 2 * (qx * sy - qy * sx);
      const lx = sx + qw * tx + (qy * tz - qz * ty);
      const ly = sy + qw * ty + (qz * tx - qx * tz);
      const lz = sz + qw * tz + (qx * ty - qy * tx);

      // Keep shadow-casting sun orbit at radius 2.05m around sunTarget (sweet spot inside near=0.25..far=4.5)
      const lightDist = 2.05;
      sunBounceLight.position.set(
        lx * lightDist,
        -0.24 + ly * lightDist,
        -0.46 + lz * lightDist
      );

      // Dynamic Cliff-Shadow & Arch Occlusion Cockpit Contrast!
      // Smoothly attenuates cockpit sun key inside Tepui/Matterhorn/arch shadows so glowing CRT & dials POP!
      const inCloud = clamp(signals.inCloudFactor ?? craft.aero.inCloudFactor ?? 0, 0, 1);
      const directSunRaw = clamp(craft.aero.directSunlight ?? 1 - inCloud * 0.68, 0, 1);
      sunSmooth += (directSunRaw - sunSmooth) * (1 - Math.exp(-safeDt * 10.5));
      const aboveHorizon = clamp((ly + 0.35) / 0.85, 0.16, 1.0);
      const baseSunInt = tier === 'stardust' ? 0.96 : 1.24; // Strictly <= 1.65 -> rich crisp shadows, zero blowout!
      sunBounceLight.intensity = clamp(
        baseSunInt * aboveHorizon * (0.12 + 0.88 * sunSmooth),
        0.08,
        1.62
      );

      // Align & modulate interior volumetric sun-beam shaft along sunLocalDir
      beamDirScratch.set(lx, ly, lz);
      if (beamDirScratch.lengthSq() > 1e-5) {
        beamDirScratch.normalize();
        sunBeamGroup.quaternion.setFromUnitVectors(beamUpAxis, beamDirScratch);
      }
      const beamVis =
        clamp((sunSmooth - 0.35) / 0.65, 0, 1) *
        clamp((ly - 0.04) / 0.24, 0, 1) *
        clamp((0.55 - lz) / 0.9, 0.2, 1.0) *
        (1 - inCloud * 0.85);
      sunBeamUniforms.uIntensity.value = beamVis;
      sunBeamUniforms.uColor.value.copy(sunBounceLight.color);
      sunBeamGroup.visible = beamVis > 0.02;

      // Smoothly blend interior world-bounce colors from climate preset & canyon shadow tone
      const blend = 1 - Math.exp(-safeDt * 3.5);
      targetSunCol.set(cachedPreset.sunColorHex);
      targetSkyCol.set(cachedPreset.skyHorizonHex);
      targetGroundCol.set(cachedPreset.groundBounceHex);
      if (sunSmooth < 0.85) {
        targetSkyCol.lerp(canyonShadeSky, (1 - sunSmooth) * 0.45);
      }
      if (inCloud > 0.05) {
        targetSkyCol.lerp(cloudDiffuseSky, inCloud * 0.65);
        targetGroundCol.lerp(cloudDiffuseGround, inCloud * 0.55);
      }

      sunBounceLight.color.lerp(targetSunCol, blend);
      hemiBounce.color.lerp(targetSkyCol, blend);
      hemiBounce.groundColor.lerp(targetGroundCol, blend);
      hemiBounce.intensity = 0.36 + 0.14 * sunSmooth + inCloud * 0.16;
    },
  };
}

const MIRROR_VERT = /* glsl */ `
  varying vec2 vMirrorUv;
  void main() {
    vMirrorUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MIRROR_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uMirrorTex;
  uniform float uHasTex;
  uniform float uRepeatX;
  uniform float uOffsetX;
  uniform float uRoll;
  uniform float uPitch;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uGroundCol;
  uniform vec3 uSunColor;
  uniform vec3 uSunDirLocal;

  varying vec2 vMirrorUv;

  void main() {
    vec3 col;
    if (uHasTex > 0.5) {
      // Horizontally mirrored live rear-facing WebGLRenderTarget feed
      vec2 mUv = vec2(vMirrorUv.x * uRepeatX + uOffsetX, vMirrorUv.y);
      col = texture2D(uMirrorTex, clamp(mUv, 0.002, 0.998)).rgb;
      // Subtle automotive/aviation silvered optical glass tint
      col = mix(col, col * vec3(0.92, 0.97, 1.02), 0.35);
      col = max(vec3(0.0), (col - 0.18) * 1.12 + 0.18);
    } else {
      // Dynamic horizon-tilting sky/ground/sun reflection fallback shader when unbound
      vec2 p = vMirrorUv * 2.0 - 1.0;
      float cR = cos(-uRoll);
      float sR = sin(-uRoll);
      vec2 rotP = vec2(p.x * cR - p.y * sR, p.x * sR + p.y * cR);
      float horiz = rotP.y + uPitch * 1.15;
      float skyBlend = smoothstep(-0.04, 0.06, horiz);
      vec3 skyGrad = mix(uSkyHorizon, uSkyZenith, clamp(horiz * 0.95 + 0.08, 0.0, 1.0));
      vec3 gndGrad = mix(uGroundCol * 0.72, uSkyHorizon * 0.65, clamp(1.0 + horiz * 1.4, 0.0, 1.0));
      col = mix(gndGrad, skyGrad, skyBlend);

      // Subtle sun reflection glint in rear hemisphere (+Z)
      vec3 rearRay = normalize(vec3(-p.x * 0.55, p.y * 0.28, 1.0));
      float sDot = max(0.0, dot(rearRay, normalize(uSunDirLocal)));
      col += uSunColor * (pow(sDot, 16.0) * 0.24 + pow(sDot, 96.0) * 0.38);
    }

    // Subtle dark metallic bezel edge shadow (contact AO inside mirror frame)
    vec2 edgeD = min(vMirrorUv, 1.0 - vMirrorUv);
    float edgeMask = smoothstep(0.0, 0.085, edgeD.x) * smoothstep(0.0, 0.16, edgeD.y);
    col *= (0.48 + 0.52 * edgeMask);

    // Fine optical Fresnel bevel rim glint + subtle diagonal anti-glare sheen
    float bevelRim = (1.0 - smoothstep(0.0, 0.065, min(edgeD.x * 1.6, edgeD.y))) * 0.16;
    float sheen = smoothstep(0.32, 0.54, vMirrorUv.x * 0.65 + vMirrorUv.y * 0.35)
      * (1.0 - smoothstep(0.52, 0.74, vMirrorUv.x * 0.65 + vMirrorUv.y * 0.35)) * 0.025;
    col += mix(uSkyHorizon, vec3(0.75, 0.85, 0.95), 0.5) * (bevelRim + sheen);

    // Strictly disciplined below 0.74 bloom threshold so mirror never blows out!
    gl_FragColor = vec4(clamp(col, 0.0, 0.70), 1.0);
  }
`;

/** Reusable helper: recessed stainless socket-head Allen bolt for Ron Cobb hardware craft. */
function makeAllenBoltMesh(
  boltMat: THREE.Material,
  socketMat: THREE.Material,
  scale = 1
): THREE.Group {
  const g = new THREE.Group();
  const head = new THREE.Mesh(new THREE.CylinderGeometry(0.0036 * scale, 0.0038 * scale, 0.0024 * scale, 10), boltMat);
  const hex = new THREE.Mesh(new THREE.CylinderGeometry(0.0018 * scale, 0.0018 * scale, 0.0028 * scale, 6), socketMat);
  hex.position.y = 0.0004 * scale;
  g.add(head, hex);
  return g;
}

interface CwpLampBinding {
  key: CwpLampKey;
  mat: THREE.MeshStandardMaterial;
  critical: boolean;
  smoothLevel: number;
}

/**
 * Physical Recessed 10-Lamp 1979 Aerospace Master Caution & Warning Annunciator Panel (CWP)
 * mounted cleanly along the upper-left & upper-right glareshield brow across ALL 3 CRAFT TIERS:
 * - Upper-Left Warning Pod (5 lamps): TERRAIN, STALL, OVER-G (top row) + ICE, SHEAR (bottom row)
 * - Upper-Right Aero-Flow Advisory Pod (5 lamps): GND EFF, SPRAY, VENTURI (top row) + RIDGE, SLING (bottom row)
 * Each lamp rests dark smoked glass when inactive (emissiveIntensity: 0.04) and glows warm 1979
 * tungsten/LED split-legend optics (emissiveIntensity: 0.72 — crisp, zero whiteout bloom!) when triggered.
 */
function createMasterWarningPanel(
  root: THREE.Group,
  tier: CraftTierId,
  pbr: CockpitPbrLibrary
): DynamicCockpitSubsystem {
  const cwpRoot = new THREE.Group();
  root.add(cwpRoot);

  const housingColor =
    tier === 'velvet_saucer' ? 0x2a1f3d : tier === 'stardust' ? 0x161424 : 0x202532;
  const trimColor =
    tier === 'velvet_saucer' ? 0xa494d4 : tier === 'stardust' ? 0xc8a454 : 0xa0aab8;

  const housingMat = new THREE.MeshStandardMaterial({
    color: housingColor,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0032,
    metalness: 0.72,
    roughness: 0.38,
    envMapIntensity: 0.54,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: trimColor,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    metalness: 0.78,
    roughness: 0.32,
    envMapIntensity: 0.56,
  });
  const cavityMat = new THREE.MeshStandardMaterial({
    color: 0x090b10,
    metalness: 0.44,
    roughness: 0.66,
    envMapIntensity: 0.3,
  });

  const bindings: CwpLampBinding[] = [];

  const buildPod = (
    side: -1 | 1,
    topRow: Array<{ key: CwpLampKey; critical: boolean }>,
    botRow: Array<{ key: CwpLampKey; critical: boolean }>
  ) => {
    const pod = new THREE.Group();
    pod.rotation.order = 'YXZ';

    if (tier === 'stardust') {
      // T3 Stardust: seated crisply between CRT/Gravitometer and side Holo Pillars!
      pod.position.set(side * 0.262, -0.156, -0.638);
      pod.rotation.set(-0.22, -side * 0.24, 0);
      pod.scale.setScalar(0.84);
    } else {
      // T1 Sol-Drifter & T2 Velvet Saucer: upper-left & upper-right glareshield wing brow!
      pod.position.set(side * 0.436, -0.158, -0.596);
      pod.rotation.set(-0.22, -side * 0.44, side * 0.04);
    }
    cwpRoot.add(pod);

    const podW = 0.148;
    const podH = 0.058;
    const podD = 0.022;

    // Brushed-aluminum machined main chassis + dark recessed cavity face
    const body = new THREE.Mesh(new THREE.BoxGeometry(podW, podH, podD), housingMat);
    body.castShadow = true;
    body.receiveShadow = true;
    pod.add(body);

    const cavity = new THREE.Mesh(
      new THREE.BoxGeometry(podW - 0.01, podH - 0.01, 0.004),
      cavityMat
    );
    cavity.position.z = podD * 0.5 - 0.0008;
    pod.add(cavity);

    // Machined brushed-aluminum anti-glare upper sun-hood visor + lower accent trim lip
    const sunHood = new THREE.Mesh(new THREE.BoxGeometry(podW + 0.006, 0.005, 0.032), housingMat);
    sunHood.position.set(0, podH * 0.5 + 0.001, 0.008);
    sunHood.rotation.x = 0.08;
    sunHood.castShadow = true;
    const lowerLip = new THREE.Mesh(new THREE.BoxGeometry(podW + 0.004, 0.004, 0.012), trimMat);
    lowerLip.position.set(0, -podH * 0.5 - 0.001, 0.008);
    pod.add(sunHood, lowerLip);

    // Side cheeks framing the sun-hood
    const cheekGeo = new THREE.BoxGeometry(0.0045, podH + 0.004, 0.026);
    const cheekL = new THREE.Mesh(cheekGeo, housingMat);
    cheekL.position.set(-podW * 0.5 - 0.001, 0, 0.005);
    const cheekR = new THREE.Mesh(cheekGeo, housingMat);
    cheekR.position.set(podW * 0.5 + 0.001, 0, 0.005);
    pod.add(cheekL, cheekR);

    // 4 recessed stainless Allen bolts on the CWP faceplate corners
    for (const bx of [-podW * 0.45, podW * 0.45]) {
      for (const by of [-podH * 0.42, podH * 0.42]) {
        const bolt = makeAllenBoltMesh(trimMat, cavityMat, 0.65);
        bolt.rotation.x = Math.PI * 0.5;
        bolt.position.set(bx, by, podD * 0.5 + 0.001);
        pod.add(bolt);
      }
    }

    // Solid machined pedestal mounting bracket descending cleanly into the glareshield coaming
    const mountStalk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0075, 0.0105, 0.095, 10),
      housingMat
    );
    mountStalk.position.set(0, -podH * 0.5 - 0.044, -0.006);
    mountStalk.rotation.x = 0.16;
    mountStalk.castShadow = true;
    pod.add(mountStalk);

    // Helper to mount a recessed split-legend dark-smoked glass annunciator tile
    const addTile = (
      spec: { key: CwpLampKey; critical: boolean },
      tx: number,
      ty: number,
      tw: number,
      th: number
    ) => {
      const pair = pbr.cwpLamps[spec.key];
      const bezel = new THREE.Mesh(new THREE.BoxGeometry(tw + 0.0036, th + 0.0036, 0.004), cavityMat);
      bezel.position.set(tx, ty, podD * 0.5 + 0.0005);
      pod.add(bezel);

      const lampMat = new THREE.MeshStandardMaterial({
        color: 0xd8dce4,
        map: pair.map,
        emissive: 0xffffff,
        emissiveMap: pair.emissiveMap,
        emissiveIntensity: 0.04,
        metalness: 0.05,
        roughness: 0.92,
        envMapIntensity: 0.16,
      });
      const tile = new THREE.Mesh(new THREE.PlaneGeometry(tw, th), lampMat);
      tile.position.set(tx, ty, podD * 0.5 + 0.0028);
      pod.add(tile);

      bindings.push({
        key: spec.key,
        mat: lampMat,
        critical: spec.critical,
        smoothLevel: 0,
      });
    };

    // Top row: 3 split-legend tiles across podW
    const topW = 0.042;
    const tileH = 0.021;
    const topStep = 0.0455;
    for (let i = 0; i < topRow.length; i++) {
      addTile(topRow[i], (i - 1) * topStep, 0.0125, topW, tileH);
    }

    // Bottom row: 2 wider split-legend tiles centered cleanly below top row
    const botW = 0.062;
    const botStep = 0.067;
    for (let i = 0; i < botRow.length; i++) {
      addTile(botRow[i], (i - 0.5) * botStep, -0.0125, botW, tileH);
    }
  };

  // Left Brow Pod (Critical & Weather Hazard Bank): TERRAIN, STALL, OVER-G | ICE, SHEAR
  buildPod(
    -1,
    [
      { key: 'terrain', critical: true },
      { key: 'stall', critical: true },
      { key: 'overG', critical: true },
    ],
    [
      { key: 'ice', critical: false },
      { key: 'shear', critical: false },
    ]
  );

  // Right Brow Pod (Aero & Orbital Phenomenon Bank): GND EFF, SPRAY, VENTURI | RIDGE, SLING
  buildPod(
    1,
    [
      { key: 'gndEff', critical: false },
      { key: 'spray', critical: false },
      { key: 'venturi', critical: false },
    ],
    [
      { key: 'ridge', critical: false },
      { key: 'sling', critical: false },
    ]
  );

  return {
    update(craft: AircraftState, signals: SimSignals, dt: number) {
      const safeDt = clamp(dt, 0.001, 0.05);
      const simTime = signals.simTime ?? 0;
      const panel = instruments(signals, craft);
      const terrainActive = panel.near;
      const stallActive = panel.stalled;
      const iceActive =
        (signals.icingFactor ?? craft.aero.icingFactor ?? 0) > 0.12 ||
        (signals.frostOnGlass ?? craft.aero.frostOnGlass ?? 0) > 0.2 ||
        (craft.aero.pitotIcingFactor ?? 0) > 0.2;
      const overGActive = panel.overload || panel.blackout;
      const shearActive =
        (signals.playerSoarPulse ?? craft.aero.soarBoostPulse ?? 0) > 0.25 ||
        (craft.flowSample?.shearProximity ?? 0) > 0.55;
      const gndEffActive =
        (signals.playerGroundEffect ?? craft.aero.groundEffectFactor ?? 0) > 0.2;
      const sprayActive =
        (signals.seaSprayOnGlass ?? craft.aero.seaSprayOnGlass ?? 0) > 0.15;
      const venturiActive =
        (signals.playerVenturiBoost ?? craft.aero.venturiBoost ?? 0) > 0.2;
      const ridgeActive =
        (signals.playerRidgeLift ?? craft.aero.ridgeLift ?? 0) > 0.8;
      const slingActive =
        (signals.playerSlingshotPulse ?? craft.aero.slingshotPulse ?? 0) > 0.18 ||
        (signals.playerGravityPull ?? craft.aero.gravityWellPull ?? 0) > 0.35 ||
        Boolean(signals.recentSlingshot);

      const riseRate = 1 - Math.exp(-safeDt * 18.0);
      const fallRate = 1 - Math.exp(-safeDt * 10.0);
      const critPulse = 0.88 + 0.12 * Math.sin(simTime * 16.0);

      for (let i = 0; i < bindings.length; i++) {
        const b = bindings[i];
        let active = false;
        switch (b.key) {
          case 'terrain':
            active = terrainActive;
            break;
          case 'stall':
            active = stallActive;
            break;
          case 'ice':
            active = panel.air && iceActive;
            break;
          case 'overG':
            active = overGActive;
            break;
          case 'shear':
            active = panel.air && shearActive;
            break;
          case 'gndEff':
            active = panel.air && gndEffActive;
            break;
          case 'spray':
            active = sprayActive;
            break;
          case 'venturi':
            active = panel.air && venturiActive;
            break;
          case 'ridge':
            active = panel.air && ridgeActive;
            break;
          case 'sling':
            active = slingActive;
            break;
        }

        const target = active ? 1.0 : 0.0;
        b.smoothLevel += (target - b.smoothLevel) * (active ? riseRate : fallRate);
        // Inactive: 0.04 dark smoked glass | Active: crisp 0.72 warm 1979 split-legend glow (ZERO bloom!)
        const peak = b.critical ? 0.74 * critPulse : 0.72;
        b.mat.emissiveIntensity = 0.04 + b.smoothLevel * (peak - 0.04);
      }
    },
  };
}

/**
 * Sculpted Peripheral Cockpit Hardware shared across all 3 tiers:
 * - Left & Right Angled Side Consoles with warm oiled walnut wood-grain inlay strips,
 *   1979 technical stencil silk-screened switch legend faceplates, sculpted hinged translucent
 *   red safety cover over a chrome Master-Arm toggle, recessed Allen bolts, braided cable looms & vents
 * - Unified Continuous Mitered Canopy Frame (ALL 3 tiers!) with curved tubular/faceted A-pillars
 *   terminating inside bolted mitered corner gusset brackets + dark vulcanized rubber weather seals
 * - Live Optical Rear-View Mirror with articulated ball-joint stalk anchored cleanly to bowArch
 * - Open-front matte-black U-shell Whiskey Compass with curved magnifying clear glass dome,
 *   illuminated N/3/6/E/12/15/S/21/24/W/30/33 card behind amber lubber wire + riveted deviation card!
 */
function createPeripheralCockpitHardware(
  root: THREE.Group,
  tier: CraftTierId,
  pbr: CockpitPbrLibrary
): PeripheralHardwareSystem {
  const periphGroup = new THREE.Group();
  root.add(periphGroup);

  const bowColor =
    tier === 'velvet_saucer' ? 0x35264e : tier === 'stardust' ? 0x151224 : 0x222634;
  const trimColor =
    tier === 'velvet_saucer' ? 0xa292d4 : tier === 'stardust' ? 0xc6a252 : 0x9ea8b8;

  const brushedAlloyMat = new THREE.MeshStandardMaterial({
    color: bowColor,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0045,
    metalness: 0.68,
    roughness: 0.42,
    envMapIntensity: 0.56,
  });

  const satinChromeMat = new THREE.MeshStandardMaterial({
    color: trimColor,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0025,
    metalness: 0.78,
    roughness: 0.32,
    envMapIntensity: 0.62,
  });

  const darkAnodizedMat = new THREE.MeshStandardMaterial({
    color: 0x151820,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.003,
    metalness: 0.58,
    roughness: 0.46,
    envMapIntensity: 0.48,
  });

  const rubberGasketMat = new THREE.MeshStandardMaterial({
    color: 0x12141a,
    map: pbr.rubberGasket.map,
    roughnessMap: pbr.rubberGasket.roughnessMap,
    bumpMap: pbr.rubberGasket.bumpMap,
    bumpScale: 0.0055,
    metalness: 0.06,
    roughness: 0.88,
    envMapIntensity: 0.25,
  });

  const leatherBolsterMat = new THREE.MeshStandardMaterial({
    color: tier === 'velvet_saucer' ? 0x2c1442 : 0x252132,
    map: pbr.stitchedLeather.map,
    roughnessMap: pbr.stitchedLeather.roughnessMap,
    bumpMap: pbr.stitchedLeather.bumpMap,
    bumpScale: 0.006,
    metalness: 0.12,
    roughness: 0.78,
    envMapIntensity: 0.34,
  });

  const walnutInlayMat = new THREE.MeshStandardMaterial({
    color: 0x824c2a,
    map: pbr.walnutVeneer.map,
    roughnessMap: pbr.walnutVeneer.roughnessMap,
    bumpMap: pbr.walnutVeneer.bumpMap,
    bumpScale: 0.0038,
    metalness: 0.12,
    roughness: 0.46,
    envMapIntensity: 0.42,
  });

  const darkPanelMat = new THREE.MeshStandardMaterial({
    color: 0x0e1018,
    metalness: 0.42,
    roughness: 0.6,
    envMapIntensity: 0.38,
  });

  const braidedCableMat = new THREE.MeshStandardMaterial({
    color: 0x282c3a,
    map: pbr.silverLameFabric.map,
    roughnessMap: pbr.silverLameFabric.roughnessMap,
    bumpMap: pbr.silverLameFabric.bumpMap,
    bumpScale: 0.008,
    metalness: 0.52,
    roughness: 0.52,
    envMapIntensity: 0.48,
  });

  // Sculpted hinged translucent ruby-red safety guard cover material!
  const redGuardTranslucentMat = new THREE.MeshStandardMaterial({
    color: 0xc21828,
    emissive: 0x38050a,
    emissiveIntensity: 0.25,
    metalness: 0.14,
    roughness: 0.32,
    envMapIntensity: 0.52,
    transparent: true,
    opacity: 0.58,
    side: THREE.DoubleSide,
  });

  const brassHingeMat = new THREE.MeshStandardMaterial({
    color: 0xb8964e,
    metalness: 0.78,
    roughness: 0.34,
    envMapIntensity: 0.54,
  });

  const redSolidAccentMat = new THREE.MeshStandardMaterial({
    color: 0xa41c2c,
    metalness: 0.25,
    roughness: 0.42,
    envMapIntensity: 0.42,
  });

  const toggleNutGeo = new THREE.CylinderGeometry(0.0048, 0.0052, 0.004, 6);
  const toggleBatGeo = new THREE.CylinderGeometry(0.0018, 0.0028, 0.017, 8);
  const breakerGeo = new THREE.CylinderGeometry(0.0042, 0.0042, 0.007, 8);
  const breakerRingGeo = new THREE.TorusGeometry(0.0044, 0.0009, 6, 10);
  breakerRingGeo.rotateX(Math.PI * 0.5);

  const breakerCapMat = new THREE.MeshStandardMaterial({
    color: 0xb2bcc8,
    metalness: 0.32,
    roughness: 0.48,
    envMapIntensity: 0.44,
  });

  const leftLegendMat = new THREE.MeshStandardMaterial({
    map: pbr.leftConsoleLegend,
    metalness: 0.28,
    roughness: 0.62,
    envMapIntensity: 0.36,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const rightLegendMat = new THREE.MeshStandardMaterial({
    map: pbr.rightConsoleLegend,
    metalness: 0.28,
    roughness: 0.62,
    envMapIntensity: 0.36,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  // --- 1. Left & Right Angled Peripheral Side Consoles with Walnut Inlays & Stencil Legends ---
  const climateLedMats: THREE.MeshStandardMaterial[] = [];

  for (const side of [-1, 1] as const) {
    const consoleGroup = new THREE.Group();
    consoleGroup.position.set(side * 0.535, -0.345, -0.43);
    consoleGroup.rotation.set(0.06, -side * 0.14, side * 0.44);
    periphGroup.add(consoleGroup);

    // Machined brushed-aluminum console deck + stitched padded leather outer bolster
    const deck = new THREE.Mesh(new THREE.BoxGeometry(0.148, 0.044, 0.425), brushedAlloyMat);
    deck.receiveShadow = true;
    consoleGroup.add(deck);

    // Sculpted rolled stitched-leather outer armrest bolster
    const bolsterGeo = new THREE.CapsuleGeometry(0.019, 0.39, 6, 12);
    bolsterGeo.rotateX(Math.PI * 0.5);
    const bolster = new THREE.Mesh(bolsterGeo, leatherBolsterMat);
    bolster.position.set(side * 0.062, 0.024, 0);
    bolster.receiveShadow = true;
    bolster.castShadow = true;
    consoleGroup.add(bolster);

    // Warm oiled walnut wood-grain inlay strip flanking each side console!
    const walnutStrip = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.012, 0.408), walnutInlayMat);
    walnutStrip.position.set(-side * 0.065, 0.023, 0);
    walnutStrip.receiveShadow = true;
    consoleGroup.add(walnutStrip);

    const innerLip = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.014, 0.412), satinChromeMat);
    innerLip.position.set(-side * 0.075, 0.024, 0);
    innerLip.receiveShadow = true;
    consoleGroup.add(innerLip);

    // Recessed silk-screened 1979 technical legend faceplate (MASTER ARM / DE-ICE / PITOT / ECS / WARN)
    const facePlate = new THREE.Mesh(new THREE.BoxGeometry(0.094, 0.006, 0.365), darkPanelMat);
    facePlate.position.set(-side * 0.008, 0.022, 0);
    facePlate.receiveShadow = true;
    consoleGroup.add(facePlate);

    const legendPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(0.09, 0.355),
      side === -1 ? leftLegendMat : rightLegendMat
    );
    legendPlane.rotation.x = -Math.PI * 0.5;
    legendPlane.position.set(-side * 0.008, 0.0254, 0);
    legendPlane.receiveShadow = true;
    consoleGroup.add(legendPlane);

    // 4 physical recessed Allen socket-head bolts securing each console faceplate
    for (const bx of [-0.039, 0.039]) {
      for (const bz of [-0.168, 0.168]) {
        const bolt = makeAllenBoltMesh(satinChromeMat, darkPanelMat, 0.9);
        bolt.position.set(-side * 0.008 + bx, 0.0258, bz);
        consoleGroup.add(bolt);
      }
    }

    // Bank of 6 miniature machined chrome toggle switches aligned with DE-ICE / PITOT / AVIONICS legends
    for (let i = 0; i < 6; i++) {
      const row = Math.floor(i / 2);
      const col = i % 2;
      const sx = -side * 0.008 + (col === 0 ? -0.021 : 0.021);
      const sz = -0.118 + row * 0.034;

      const nut = new THREE.Mesh(toggleNutGeo, satinChromeMat);
      nut.position.set(sx, 0.027, sz);
      const bat = new THREE.Mesh(toggleBatGeo, satinChromeMat);
      const flipped = (i + (side > 0 ? 1 : 0)) % 3 === 0 ? -0.32 : 0.32;
      bat.position.set(sx, 0.034, sz + Math.sin(flipped) * 0.004);
      bat.rotation.x = flipped;
      bat.castShadow = true;
      consoleGroup.add(nut, bat);
    }

    if (side === -1) {
      // Left Console: Sculpted Hinged Translucent Red Safety Cover over a real Chrome Master-Arm Toggle!
      const masterGroup = new THREE.Group();
      masterGroup.position.set(0.008, 0.026, 0.008);
      consoleGroup.add(masterGroup);

      // Machined mounting collar + real chrome Master-Arm toggle switch visible INSIDE the translucent cover
      const maBase = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.004, 0.044), darkAnodizedMat);
      const maNut = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.0068, 0.005, 6), satinChromeMat);
      maNut.position.set(0, 0.004, 0.002);
      const maToggleShaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0022, 0.0032, 0.02, 10),
        satinChromeMat
      );
      maToggleShaft.position.set(0, 0.013, 0.005);
      maToggleShaft.rotation.x = 0.28;
      maToggleShaft.castShadow = true;
      const maToggleTip = new THREE.Mesh(new THREE.SphereGeometry(0.0034, 8, 8), satinChromeMat);
      maToggleTip.position.set(0, 0.0225, 0.008);
      masterGroup.add(maBase, maNut, maToggleShaft, maToggleTip);

      // Brass rear hinge barrel + hinged translucent U-channel red safety guard flipped slightly ajar (~18°)
      const hingeBarrel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0032, 0.0032, 0.026, 10),
        brassHingeMat
      );
      hingeBarrel.rotation.z = Math.PI * 0.5;
      hingeBarrel.position.set(0, 0.005, -0.02);
      masterGroup.add(hingeBarrel);

      const guardPivot = new THREE.Group();
      guardPivot.position.set(0, 0.005, -0.02);
      guardPivot.rotation.x = -0.32; // Slightly lifted ajar so pilot sees the chrome toggle inside!

      const guardTop = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.0026, 0.038), redGuardTranslucentMat);
      guardTop.position.set(0, 0.022, 0.02);
      const guardSideGeo = new THREE.BoxGeometry(0.0024, 0.022, 0.038);
      const guardSideL = new THREE.Mesh(guardSideGeo, redGuardTranslucentMat);
      guardSideL.position.set(-0.011, 0.011, 0.02);
      const guardSideR = new THREE.Mesh(guardSideGeo, redGuardTranslucentMat);
      guardSideR.position.set(0.011, 0.011, 0.02);
      const guardFrontLip = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.016, 0.0024), redGuardTranslucentMat);
      guardFrontLip.position.set(0, 0.014, 0.039);
      const guardPullTab = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.003, 0.007), redGuardTranslucentMat);
      guardPullTab.position.set(0, 0.006, 0.042);
      guardPivot.add(guardTop, guardSideL, guardSideR, guardFrontLip, guardPullTab);
      masterGroup.add(guardPivot);

      const armLedMat = new THREE.MeshStandardMaterial({
        color: 0xffc850,
        emissive: 0xffa820,
        emissiveIntensity: 0.56,
        roughness: 0.28,
      });
      const armLed = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.004, 0.006), armLedMat);
      armLed.position.set(0, 0.003, 0.034);
      masterGroup.add(armLed);

      // 2x4 Circuit Breaker Matrix aft of master-arm
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 2; c++) {
          const bx = -0.012 + c * 0.038;
          const bz = 0.072 + r * 0.024;
          const brk = new THREE.Mesh(breakerGeo, darkPanelMat);
          brk.position.set(bx, 0.027, bz);
          const collar = new THREE.Mesh(breakerRingGeo, breakerCapMat);
          collar.position.set(bx, 0.03, bz);
          consoleGroup.add(brk, collar);
        }
      }
    } else {
      // Right Console: Live Subtle Backlit Climate & System Annunciator Strip (4 sub-bloom jewel windows)
      const annHousing = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.01, 0.125), darkAnodizedMat);
      annHousing.position.set(0.004, 0.026, 0.038);
      annHousing.receiveShadow = true;
      consoleGroup.add(annHousing);

      const ledGeo = new THREE.BoxGeometry(0.034, 0.005, 0.018);
      for (let k = 0; k < 4; k++) {
        const lMat = new THREE.MeshStandardMaterial({
          color: 0x0f2d3c,
          emissive: 0x00f5ff,
          emissiveIntensity: 0.08,
          roughness: 0.28,
        });
        const lMesh = new THREE.Mesh(ledGeo, lMat);
        lMesh.position.set(0.004, 0.031, -0.006 + k * 0.029);
        consoleGroup.add(lMesh);
        climateLedMats.push(lMat);
      }

      // Twin machined knurled rotary environmental knobs aft of annunciator strip
      const knobGeo = new THREE.CylinderGeometry(0.0115, 0.0135, 0.015, 14);
      const knobMat = new THREE.MeshStandardMaterial({
        color: 0x1a1d28,
        map: pbr.knurledGrip.map,
        roughnessMap: pbr.knurledGrip.roughnessMap,
        bumpMap: pbr.knurledGrip.bumpMap,
        bumpScale: 0.005,
        metalness: 0.38,
        roughness: 0.66,
        envMapIntensity: 0.4,
      });
      for (let k = 0; k < 2; k++) {
        const knob = new THREE.Mesh(knobGeo, knobMat);
        knob.position.set(-0.008, 0.031, 0.126 + k * 0.036);
        knob.castShadow = true;
        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.003, 0.016), satinChromeMat);
        cap.position.set(-0.008, 0.0395, 0.126 + k * 0.036);
        consoleGroup.add(knob, cap);
      }
    }

    // Curved Braided Aerospace Cable Loom routing along outer sill up toward the A-pillar
    const cableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.585, -0.32, -0.22),
      new THREE.Vector3(side * 0.602, -0.285, -0.38),
      new THREE.Vector3(side * 0.594, -0.235, -0.51),
      new THREE.Vector3(side * 0.592, -0.12, -0.562),
    ]);
    const cableGeo = new THREE.TubeGeometry(cableCurve, 18, 0.0115, 8, false);
    const cableMesh = new THREE.Mesh(cableGeo, braidedCableMat);
    cableMesh.receiveShadow = true;
    periphGroup.add(cableMesh);

    // Secondary thinner avionics wire bundle tucked alongside
    const wireCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.568, -0.33, -0.24),
      new THREE.Vector3(side * 0.584, -0.295, -0.4),
      new THREE.Vector3(side * 0.578, -0.245, -0.52),
    ]);
    const wireMesh = new THREE.Mesh(
      new THREE.TubeGeometry(wireCurve, 14, 0.0058, 6, false),
      satinChromeMat
    );
    periphGroup.add(wireMesh);

    // Machined brushed-aluminum retaining P-clamps along the cable loom
    const clampRingGeo = new THREE.TorusGeometry(0.0135, 0.0024, 6, 12);
    const upZ = new THREE.Vector3(0, 0, 1);
    for (const t of [0.22, 0.55, 0.84]) {
      const pt = cableCurve.getPoint(t);
      const tan = cableCurve.getTangent(t);
      const cl = new THREE.Mesh(clampRingGeo, satinChromeMat);
      cl.position.copy(pt);
      cl.quaternion.setFromUnitVectors(upZ, tan);
      periphGroup.add(cl);
    }

    // Circular Brushed-Metal Cabin Air Louver Vent mounted on outer forward sill (|x| = 0.498)
    const ventGroup = new THREE.Group();
    ventGroup.position.set(side * 0.498, -0.258, -0.575);
    ventGroup.rotation.set(-0.18, -side * 0.52, 0);

    const ventRing = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.0055, 8, 20), satinChromeMat);
    const ventBack = new THREE.Mesh(new THREE.CircleGeometry(0.029, 18), darkPanelMat);
    ventBack.position.z = -0.004;
    ventGroup.add(ventRing, ventBack);

    const slatGeo = new THREE.BoxGeometry(0.052, 0.0028, 0.009);
    for (let s = -1; s <= 1; s++) {
      const slat = new THREE.Mesh(slatGeo, brushedAlloyMat);
      slat.position.set(0, s * 0.011, 0.001);
      slat.rotation.x = 0.25;
      ventGroup.add(slat);
    }
    const ventTab = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.01, 0.012), satinChromeMat);
    ventTab.position.set(0, 0, 0.004);
    ventGroup.add(ventTab);
    periphGroup.add(ventGroup);
  }

  // --- 2. Unified Continuous Mitered Canopy Frame (Bow Arch + Curved A-Pillars + Gussets + Rubber Gaskets) ---
  const bowCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.568, 0.305, -0.495),
    new THREE.Vector3(-0.36, 0.422, -0.456),
    new THREE.Vector3(0, 0.454, -0.436),
    new THREE.Vector3(0.36, 0.422, -0.456),
    new THREE.Vector3(0.568, 0.305, -0.495),
  ]);
  const bowRadialSegs = tier === 'stardust' ? 6 : tier === 'velvet_saucer' ? 8 : 12;
  const bowArch = new THREE.Mesh(
    new THREE.TubeGeometry(bowCurve, 32, 0.0175, bowRadialSegs, false),
    brushedAlloyMat
  );
  bowArch.castShadow = true;
  bowArch.receiveShadow = true;
  periphGroup.add(bowArch);

  // Subtle satin-chrome / gold inner flange trim hugging the canopy bow
  const bowTrimCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.548, 0.295, -0.483),
    new THREE.Vector3(-0.348, 0.408, -0.445),
    new THREE.Vector3(0, 0.438, -0.425),
    new THREE.Vector3(0.348, 0.408, -0.445),
    new THREE.Vector3(0.548, 0.295, -0.483),
  ]);
  const bowTrim = new THREE.Mesh(
    new THREE.TubeGeometry(bowTrimCurve, 26, 0.0042, 8, false),
    satinChromeMat
  );
  bowTrim.castShadow = true;
  bowTrim.receiveShadow = true;
  periphGroup.add(bowTrim);

  // Dark vulcanized rubber weather-seal gaskets flanking BOTH the outer & inner glass edges of bowArch
  const bowGasketOuterCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.576, 0.314, -0.506),
    new THREE.Vector3(-0.365, 0.436, -0.468),
    new THREE.Vector3(0, 0.469, -0.448),
    new THREE.Vector3(0.365, 0.436, -0.468),
    new THREE.Vector3(0.576, 0.314, -0.506),
  ]);
  const bowGasketInnerCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.56, 0.294, -0.504),
    new THREE.Vector3(-0.354, 0.409, -0.466),
    new THREE.Vector3(0, 0.441, -0.446),
    new THREE.Vector3(0.354, 0.409, -0.466),
    new THREE.Vector3(0.56, 0.294, -0.504),
  ]);
  const bowGasketOuter = new THREE.Mesh(
    new THREE.TubeGeometry(bowGasketOuterCurve, 28, 0.0072, 8, false),
    rubberGasketMat
  );
  const bowGasketInner = new THREE.Mesh(
    new THREE.TubeGeometry(bowGasketInnerCurve, 28, 0.0064, 8, false),
    rubberGasketMat
  );
  bowGasketOuter.castShadow = true;
  bowGasketOuter.receiveShadow = true;
  bowGasketInner.castShadow = true;
  bowGasketInner.receiveShadow = true;
  periphGroup.add(bowGasketOuter, bowGasketInner);

  // Continuous Curved Tier-Distinct A-Pillars terminating cleanly inside Bolted Mitered Corner Gusset Brackets!
  const gussetShape = new THREE.Shape();
  gussetShape.moveTo(0, 0);
  gussetShape.lineTo(0.068, 0.044);
  gussetShape.lineTo(0.056, 0.062);
  gussetShape.lineTo(-0.018, 0.016);
  gussetShape.lineTo(-0.022, -0.064);
  gussetShape.lineTo(0.002, -0.068);
  gussetShape.closePath();
  const gussetGeo = new THREE.ExtrudeGeometry(gussetShape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.0028,
    bevelSize: 0.0024,
    bevelSegments: 2,
  });
  gussetGeo.center();

  const pillarSegs = tier === 'stardust' ? 6 : tier === 'velvet_saucer' ? 8 : 12;
  const pillarRad = tier === 'stardust' ? 0.0165 : tier === 'velvet_saucer' ? 0.0175 : 0.017;

  for (const side of [-1, 1] as const) {
    // Sweeps continuously from lower side-console bulkhead socket straight into bowArch shoulder!
    const pillarCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.594, -0.365, -0.576),
      new THREE.Vector3(side * 0.614, -0.155, -0.562),
      new THREE.Vector3(side * 0.606, 0.095, -0.534),
      new THREE.Vector3(side * 0.568, 0.305, -0.495),
    ]);
    const pillarMesh = new THREE.Mesh(
      new THREE.TubeGeometry(pillarCurve, 26, pillarRad, pillarSegs, false),
      brushedAlloyMat
    );
    pillarMesh.castShadow = true;
    pillarMesh.receiveShadow = true;
    periphGroup.add(pillarMesh);

    // Vulcanized rubber weather-seal gaskets running along BOTH inner & outer faces of the A-pillar
    const gasketFrontCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.586, -0.36, -0.591),
      new THREE.Vector3(side * 0.606, -0.152, -0.578),
      new THREE.Vector3(side * 0.598, 0.096, -0.549),
      new THREE.Vector3(side * 0.564, 0.304, -0.509),
    ]);
    const gasketAftCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.608, -0.36, -0.564),
      new THREE.Vector3(side * 0.628, -0.152, -0.55),
      new THREE.Vector3(side * 0.62, 0.096, -0.522),
      new THREE.Vector3(side * 0.58, 0.304, -0.486),
    ]);
    const pGasketFront = new THREE.Mesh(
      new THREE.TubeGeometry(gasketFrontCurve, 22, 0.0068, 8, false),
      rubberGasketMat
    );
    const pGasketAft = new THREE.Mesh(
      new THREE.TubeGeometry(gasketAftCurve, 22, 0.0062, 8, false),
      rubberGasketMat
    );
    pGasketFront.castShadow = true;
    pGasketFront.receiveShadow = true;
    pGasketAft.castShadow = true;
    pGasketAft.receiveShadow = true;
    periphGroup.add(pGasketFront, pGasketAft);

    // Tier-specific accent spine hugging the A-pillar cleanly (terminating inside the miter gusset!)
    const spineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.582, -0.34, -0.566),
      new THREE.Vector3(side * 0.6, -0.145, -0.551),
      new THREE.Vector3(side * 0.592, 0.095, -0.523),
      new THREE.Vector3(side * 0.556, 0.292, -0.486),
    ]);
    const spineMesh = new THREE.Mesh(
      new THREE.TubeGeometry(spineCurve, 20, tier === 'stardust' ? 0.0048 : 0.0038, 6, false),
      satinChromeMat
    );
    spineMesh.castShadow = true;
    spineMesh.receiveShadow = true;
    periphGroup.add(spineMesh);

    // Bolted Mitered Corner Gusset Bracket joining A-pillar solidly into bowArch (ZERO gap or protrusion!)
    const gussetGroup = new THREE.Group();
    gussetGroup.position.set(side * 0.558, 0.298, -0.491);
    gussetGroup.rotation.set(0.16, -side * 0.32, 0);
    if (side === 1) {
      gussetGroup.scale.x = -1;
    }
    const gussetMesh = new THREE.Mesh(gussetGeo, darkAnodizedMat);
    gussetMesh.castShadow = true;
    gussetMesh.receiveShadow = true;
    gussetGroup.add(gussetMesh);

    // Miter seam sleeve collar enveloping the exact bow-pillar joint
    const miterCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0215, 0.0225, 0.036, pillarSegs),
      brushedAlloyMat
    );
    miterCollar.position.set(-0.008, 0.005, -0.002);
    miterCollar.rotation.z = -0.48;
    miterCollar.castShadow = true;
    miterCollar.receiveShadow = true;
    gussetGroup.add(miterCollar);

    // 3 recessed stainless socket-head Allen bolts on the mitered corner gusset
    const boltOffsets: Array<[number, number]> = [
      [0.022, 0.024],
      [-0.008, 0.004],
      [-0.011, -0.036],
    ];
    for (const [bx, by] of boltOffsets) {
      const bolt = makeAllenBoltMesh(satinChromeMat, darkPanelMat, 1.0);
      bolt.rotation.x = Math.PI * 0.5;
      bolt.position.set(bx, by, 0.01);
      gussetGroup.add(bolt);
    }
    periphGroup.add(gussetGroup);

    // Lower bolted bulkhead deck flange anchoring the A-pillar solidly into the side console
    const lowerFlange = new THREE.Mesh(
      new THREE.CylinderGeometry(0.024, 0.028, 0.032, pillarSegs),
      darkAnodizedMat
    );
    lowerFlange.position.set(side * 0.594, -0.352, -0.575);
    lowerFlange.rotation.z = -side * 0.14;
    lowerFlange.castShadow = true;
    lowerFlange.receiveShadow = true;
    periphGroup.add(lowerFlange);
  }

  // --- 3. Live Optical Rear-View Mirror (Solidly anchored to bowArch via articulated ball-joint stalk!) ---
  const mirrorBowPt = bowCurve.getPoint(0.61);
  const mirrorBowTan = bowCurve.getTangent(0.61);

  // Concentric bow mounting clamp collar encircling bowArch (ZERO gap!)
  const mirrorClamp = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.022, 0.024, 14),
    darkAnodizedMat
  );
  mirrorClamp.position.copy(mirrorBowPt);
  mirrorClamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), mirrorBowTan);
  mirrorClamp.castShadow = true;
  periphGroup.add(mirrorClamp);

  // Articulated ball-joint stalk descending solidly from mirrorClamp to mirror housing rear socket
  const mirrorGroup = new THREE.Group();
  mirrorGroup.position.set(mirrorBowPt.x, mirrorBowPt.y - 0.097, mirrorBowPt.z + 0.004);
  mirrorGroup.scale.set(2.12, 2.45, 1);
  mirrorGroup.rotation.set(0.24, -0.22, -0.04);
  periphGroup.add(mirrorGroup);

  const upperStalk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0046, 0.0054, 0.038, 10),
    darkAnodizedMat
  );
  upperStalk.position.set(0, 0.026, -0.008);
  upperStalk.rotation.x = -0.24;
  upperStalk.castShadow = true;

  const ballJoint = new THREE.Mesh(new THREE.SphereGeometry(0.0074, 12, 10), satinChromeMat);
  ballJoint.position.set(0, 0.006, -0.011);
  ballJoint.castShadow = true;

  const rearSocket = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0095, 0.011, 0.012, 12),
    darkAnodizedMat
  );
  rearSocket.rotation.x = Math.PI * 0.5;
  rearSocket.position.set(0, 0.002, -0.008);

  // Sculpted beveled rounded-rectangle dark-anodized aluminum mirror housing
  const mirrorShape = new THREE.Shape();
  const mw = 0.06;
  const mh = 0.021;
  const mr = 0.007;
  mirrorShape.moveTo(-mw + mr, -mh);
  mirrorShape.lineTo(mw - mr, -mh);
  mirrorShape.quadraticCurveTo(mw, -mh, mw, -mh + mr);
  mirrorShape.lineTo(mw, mh - mr);
  mirrorShape.quadraticCurveTo(mw, mh, mw - mr, mh);
  mirrorShape.lineTo(-mw + mr, mh);
  mirrorShape.quadraticCurveTo(-mw, mh, -mw, mh - mr);
  mirrorShape.lineTo(-mw, -mh + mr);
  mirrorShape.quadraticCurveTo(-mw, -mh, -mw + mr, -mh);

  const mirrorCaseGeo = new THREE.ExtrudeGeometry(mirrorShape, {
    depth: 0.011,
    bevelEnabled: true,
    bevelThickness: 0.0032,
    bevelSize: 0.0028,
    bevelSegments: 3,
  });
  mirrorCaseGeo.center();
  const mirrorCase = new THREE.Mesh(mirrorCaseGeo, darkAnodizedMat);
  mirrorCase.castShadow = true;
  mirrorCase.receiveShadow = true;

  // Slim satin bezel trim framing the optical mirror aperture
  const mirrorBezelRim = new THREE.Mesh(
    new THREE.BoxGeometry(0.114, 0.037, 0.004),
    satinChromeMat
  );
  mirrorBezelRim.position.z = 0.0072;

  // Live Rear-View Mirror Optical Glass ShaderMaterial (binds live WebGLRenderTarget + dynamic horizon fallback!)
  const mirrorUniforms: Record<string, THREE.IUniform> = {
    uMirrorTex: { value: null },
    uHasTex: { value: 0.0 },
    uRepeatX: { value: -1.0 },
    uOffsetX: { value: 1.0 },
    uRoll: { value: 0.0 },
    uPitch: { value: 0.0 },
    uSkyZenith: { value: new THREE.Color(0x1b4f9c) },
    uSkyHorizon: { value: new THREE.Color(0xb8d9ee) },
    uGroundCol: { value: new THREE.Color(0x526470) },
    uSunColor: { value: new THREE.Color(0xfff2d6) },
    uSunDirLocal: { value: new THREE.Vector3(0.2, 0.5, 0.8).normalize() },
  };
  const mirrorGlassMat = new THREE.ShaderMaterial({
    vertexShader: MIRROR_VERT,
    fragmentShader: MIRROR_FRAG,
    uniforms: mirrorUniforms,
  });
  const mirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.108, 0.032), mirrorGlassMat);
  mirrorGlass.position.z = 0.0096;
  mirrorGroup.add(upperStalk, ballJoint, rearSocket, mirrorCase, mirrorBezelRim, mirrorGlass);

  const wingLamps = ([-1, 1] as const).map(side => {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.0023, 0.001), new THREE.MeshBasicMaterial());
    lamp.position.set(side * 0.033, -0.0187, 0.0097);
    mirrorGroup.add(lamp);
    return { side, lamp };
  });

  // --- 4. Open-Front Matte-Black U-Shell Whiskey Compass + Curved Magnifying Glass Dome + Deviation Card ---
  const compassBowPt = bowCurve.getPoint(0.39);
  const compassBowTan = bowCurve.getTangent(0.39);

  // Concentric bow clamp collar anchoring compass solidly to bowArch
  const compassClamp = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.022, 0.024, 14),
    darkAnodizedMat
  );
  compassClamp.position.copy(compassBowPt);
  compassClamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), compassBowTan);
  compassClamp.castShadow = true;
  periphGroup.add(compassClamp);

  const compassMount = new THREE.Group();
  compassMount.position.set(compassBowPt.x, compassBowPt.y - 0.048, compassBowPt.z + 0.004);
  // Angled ~14° downward directly toward pilot's eye (0, 0.06, 0.08) + turned inward toward center!
  compassMount.rotation.set(0.245, 0.22, 0);
  periphGroup.add(compassMount);

  const compassStalk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0048, 0.0058, 0.038, 10),
    darkAnodizedMat
  );
  compassStalk.position.set(0, 0.032, -0.006);
  compassStalk.rotation.x = -0.24;
  compassStalk.castShadow = true;

  // Open-front matte-black U-shell housing (leaves wide 136° open front aperture toward +Z pilot eye!)
  const compassShellMat = new THREE.MeshStandardMaterial({
    color: 0x13161e,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0025,
    metalness: 0.45,
    roughness: 0.56,
    envMapIntensity: 0.38,
    side: THREE.DoubleSide,
  });
  const openHalfAngle = 1.18; // ~135° wide unobstructed clear front viewing window!
  const compassUShell = new THREE.Mesh(
    new THREE.CylinderGeometry(
      0.0325,
      0.0335,
      0.044,
      24,
      1,
      true,
      openHalfAngle,
      Math.PI * 2 - openHalfAngle * 2
    ),
    compassShellMat
  );
  compassUShell.castShadow = true;
  compassUShell.receiveShadow = true;

  // Matte-black recessed top & bottom caps sealing the fluid chamber
  const compassTopCap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0335, 0.0342, 0.008, 22),
    darkAnodizedMat
  );
  compassTopCap.position.y = 0.022;
  compassTopCap.castShadow = true;
  const compassBotCap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0342, 0.032, 0.009, 22),
    darkAnodizedMat
  );
  compassBotCap.position.y = -0.0225;
  compassBotCap.castShadow = true;

  // Vertical side bezel cheeks framing the U-shell opening cleanly
  const cheekGeo = new THREE.BoxGeometry(0.0038, 0.042, 0.006);
  for (const s of [-1, 1]) {
    const cheek = new THREE.Mesh(cheekGeo, darkAnodizedMat);
    cheek.position.set(
      s * Math.sin(openHalfAngle) * 0.0322,
      0,
      Math.cos(openHalfAngle) * 0.0322
    );
    cheek.rotation.y = s * (openHalfAngle - Math.PI * 0.5);
    compassMount.add(cheek);
  }

  // Curved magnifying clear-glass front dome spanning the open front window (ZERO occlusion!)
  const compassGlassMat = new THREE.MeshStandardMaterial({
    color: 0xcce8f8,
    emissive: 0x0c2434,
    emissiveIntensity: 0.14,
    metalness: 0.12,
    roughness: 0.08,
    envMapIntensity: 0.45,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });
  const compassGlassDome = new THREE.Mesh(
    new THREE.CylinderGeometry(
      0.0318,
      0.0318,
      0.037,
      20,
      1,
      true,
      -openHalfAngle,
      openHalfAngle * 2
    ),
    compassGlassMat
  );
  compassGlassDome.renderOrder = 2;

  // Crisp glowing amber vertical lubber wire mounted directly in front of the curved glass
  const lubberWire = new THREE.Mesh(
    new THREE.CylinderGeometry(0.00085, 0.00085, 0.036, 8),
    new THREE.MeshStandardMaterial({
      color: 0xffc850,
      emissive: 0xffb720,
      emissiveIntensity: 0.92,
      roughness: 0.25,
    })
  );
  lubberWire.position.set(0, 0, 0.0326);

  // Rotating fluid-suspended illuminated compass card drum (N / 3 / 6 / E / 12 / 15 / S / 21 / 24 / W / 30 / 33)
  const compassPendulumPivot = new THREE.Group();
  const compassCardDrum = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0268, 0.0268, 0.031, 28, 1, true),
    new THREE.MeshBasicMaterial({
      map: getWhiskeyCompassTexture(),
      color: 0xe6f6ff,
    })
  );
  // Central brass jeweled pivot spindle visible subtly inside top/bottom gap
  const compassSpindle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.002, 0.002, 0.04, 8),
    brassHingeMat
  );
  compassPendulumPivot.add(compassCardDrum, compassSpindle);

  // Tiny riveted Compass Deviation Card mounted cleanly directly beneath the Whiskey Compass!
  const devCardHolder = new THREE.Group();
  devCardHolder.position.set(0, -0.0385, 0.014);
  devCardHolder.rotation.x = -0.08;
  const devBacking = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.024, 0.0032), darkAnodizedMat);
  const devFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.054, 0.022),
    new THREE.MeshStandardMaterial({
      map: pbr.compassDeviationCard,
      metalness: 0.22,
      roughness: 0.56,
      envMapIntensity: 0.34,
    })
  );
  devFace.position.z = 0.0018;
  const devBracket = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.012, 0.008), darkAnodizedMat);
  devBracket.position.set(0, 0.011, -0.004);
  devCardHolder.add(devBacking, devFace, devBracket);

  compassMount.add(
    compassStalk,
    compassUShell,
    compassTopCap,
    compassBotCap,
    compassGlassDome,
    lubberWire,
    compassPendulumPivot,
    devCardHolder
  );

  // --- 4B. Overhead Canopy-Bow Interactive Avionics Switch Pod (DE-ICE [I] & LAW [H]) ---
  // Clamped solidly at center of bowCurve (t = 0.50), cleanly between Whiskey Compass (0.39)
  // and Rear-View Mirror (0.61), shared across ALL three craft tiers!
  const avBowPt = bowCurve.getPoint(0.5);
  const avBowTan = bowCurve.getTangent(0.5);
  const avClamp = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0215, 0.0215, 0.026, 14),
    darkAnodizedMat
  );
  avClamp.position.copy(avBowPt);
  avClamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), avBowTan);
  periphGroup.add(avClamp);

  const avPodGroup = new THREE.Group();
  avPodGroup.position.set(avBowPt.x, avBowPt.y - 0.034, avBowPt.z + 0.006);
  avPodGroup.rotation.set(0.26, 0, 0);
  periphGroup.add(avPodGroup);

  const avStalk = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.026, 0.014), darkAnodizedMat);
  avStalk.position.set(0, 0.022, -0.004);
  const avHousing = new THREE.Mesh(new THREE.BoxGeometry(0.138, 0.047, 0.022), darkAnodizedMat);
  avHousing.castShadow = true;
  avHousing.receiveShadow = true;

  const avCanvas = document.createElement('canvas');
  avCanvas.width = 320;
  avCanvas.height = 104;
  const avCtx = avCanvas.getContext('2d');
  const avFaceTex = new THREE.CanvasTexture(avCanvas);
  avFaceTex.colorSpace = THREE.SRGBColorSpace;
  // Annunciators on the outboard edges clear the switch bats at both
  // stops. Repaint the legend only on a real detent change. This leaves
  // direct, damped and trim hold distinguishable without lamp colour.
  let lastIce: boolean | undefined;
  let lastLaw = '';
  const indicateSwitches = (ice: boolean, law: string) => {
    if (!avCtx || (lastIce === ice && lastLaw === law)) return;
    lastIce = ice;
    lastLaw = law;
    avCtx.fillStyle = '#071620';
    avCtx.fillRect(0, 0, 320, 104);
    avCtx.fillStyle = '#496676';
    avCtx.fillRect(158, 0, 4, 104);
    avCtx.font = 'bold 28px monospace';
    avCtx.fillStyle = '#eefaff';
    avCtx.textAlign = 'center';
    avCtx.fillText('ICE [I]', 80, 26);
    avCtx.fillText('LAW [H]', 240, 26);
    avCtx.fillStyle = ice ? '#7dffdc' : '#ffcf72';
    avCtx.fillText(ice ? '−8%' : 'OFF', 43, 98);
    avCtx.fillStyle = law === 'SAS' ? '#83f7ff' : law === 'TRIM_HOLD' ? '#ffcf72' : '#ff9bd8';
    avCtx.fillText(law === 'TRIM_HOLD' ? 'HOLD' : law === 'SAS' ? 'SAS' : 'DIR', 275, 98);
    avFaceTex.needsUpdate = true;
  };
  const avFaceMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.132, 0.043),
    new THREE.MeshBasicMaterial({ map: avFaceTex, transparent: true })
  );
  avFaceMesh.renderOrder = 20;
  avFaceMesh.position.z = 0.0114;

  const buildAvToggle = (xPos: number) => {
    const nut = new THREE.Mesh(toggleNutGeo, satinChromeMat);
    nut.rotation.x = Math.PI * 0.5;
    nut.position.set(xPos, -0.001, 0.012);
    const pivot = new THREE.Group();
    pivot.position.set(xPos, -0.001, 0.013);
    const bat = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0022, 0.0032, 0.018, 10),
      satinChromeMat
    );
    bat.rotation.x = Math.PI * 0.5;
    bat.position.z = 0.009;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.0032, 8, 8), satinChromeMat);
    tip.position.z = 0.018;
    pivot.add(bat, tip);
    const ledMat = new THREE.MeshStandardMaterial({
      color: 0x16222c,
      emissive: 0x00f5ff,
      emissiveIntensity: 0.15,
      roughness: 0.22,
      metalness: 0.15,
    });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.0034, 8, 8), ledMat);
    led.position.set(xPos + (xPos < 0 ? -0.022 : 0.022), -0.001, 0.012);
    avPodGroup.add(nut, pivot, led);
    return { pivot, ledMat };
  };

  const antiIceSwitch = buildAvToggle(-0.032);
  const lawSwitch = buildAvToggle(0.032);
  avPodGroup.add(avStalk, avHousing, avFaceMesh);

  // --- 5. Twin Brushed-Chrome Canopy Locking Latch Handles anchored cleanly on Left & Right A-Pillars ---
  for (const side of [-1, 1] as const) {
    const latchGroup = new THREE.Group();
    latchGroup.position.set(side * 0.572, 0.228, -0.506);
    latchGroup.rotation.set(0.16, -side * 0.45, side * 0.2);

    const strikerPlate = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.064, 0.012), darkAnodizedMat);
    strikerPlate.castShadow = true;
    strikerPlate.receiveShadow = true;
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.01, 0.018, 12), satinChromeMat);
    boss.rotation.z = Math.PI * 0.5;
    boss.position.set(-side * 0.012, 0.006, 0.005);
    boss.castShadow = true;
    boss.receiveShadow = true;

    const handleArm = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0045, 0.0052, 0.066, 10),
      satinChromeMat
    );
    handleArm.position.set(-side * 0.022, -0.024, 0.012);
    handleArm.rotation.z = side * 0.24;
    handleArm.rotation.x = 0.14;
    handleArm.castShadow = true;
    handleArm.receiveShadow = true;

    const lockTip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0064, 0.0058, 0.022, 10),
      tier === 'stardust' ? satinChromeMat : redSolidAccentMat
    );
    lockTip.position.set(-side * 0.029, -0.055, 0.016);
    lockTip.rotation.z = side * 0.24;
    lockTip.castShadow = true;
    lockTip.receiveShadow = true;

    latchGroup.add(strikerPlate, boss, handleArm, lockTip);
    periphGroup.add(latchGroup);
  }

  // --- 6. Physical 1979 Cockpit VHF Headset Radio Stack (Forward-Right Console / Lower A-Pillar Rail) ---
  // On Sol the yoke horn and fingertips sweep higher than the other
  // controls. Carry the radio on a taller starboard post above them.
  const isSolDrifterVhf = tier === 'sol_drifter';
  const vhfGroup = new THREE.Group();
  vhfGroup.rotation.order = 'YXZ';
  vhfGroup.position.set(
    isSolDrifterVhf ? 0.566 : 0.518,
    isSolDrifterVhf ? -0.151 : -0.216,
    -0.448
  );
  vhfGroup.rotation.set(
    isSolDrifterVhf ? -0.24 : -0.22,
    isSolDrifterVhf ? -0.84 : -0.78,
    0.04
  );
  periphGroup.add(vhfGroup);

  const vhfW = 0.138;
  const vhfH = 0.068;
  const vhfD = 0.036;

  // Machined anodized avionics chassis box + brushed rack mounting ears + L-brackets to right A-pillar
  const vhfChassis = new THREE.Mesh(new THREE.BoxGeometry(vhfW, vhfH, vhfD), darkAnodizedMat);
  vhfChassis.castShadow = true;
  vhfChassis.receiveShadow = true;
  const vhfBezelFrame = new THREE.Mesh(
    new THREE.BoxGeometry(vhfW + 0.008, vhfH + 0.006, 0.005),
    satinChromeMat
  );
  vhfBezelFrame.position.z = vhfD * 0.5 - 0.002;
  vhfGroup.add(vhfChassis, vhfBezelFrame);

  // Solid mounting support brackets anchoring VHF radio rack into right sill & A-pillar
  const vhfMountPost = new THREE.Mesh(
    new THREE.BoxGeometry(0.016, isSolDrifterVhf ? 0.158 : 0.088, 0.018),
    darkAnodizedMat
  );
  vhfMountPost.position.set(0.022, isSolDrifterVhf ? -0.086 : -0.052, -0.012);
  vhfMountPost.rotation.z = -0.18;
  const vhfAftBrace = new THREE.Mesh(
    new THREE.BoxGeometry(0.064, 0.014, 0.014),
    brushedAlloyMat
  );
  vhfAftBrace.position.set(0.056, 0.012, -0.016);
  vhfGroup.add(vhfMountPost, vhfAftBrace);

  // Backlit 1979 VHF Radio Faceplate (243.00 CHORUS // 121.50 GRD amber 7-segment LEDs!)
  const vhfFaceMat = new THREE.MeshStandardMaterial({
    color: 0xd8dce4,
    map: pbr.vhfRadioFaceplate.map,
    emissive: 0xffffff,
    emissiveMap: pbr.vhfRadioFaceplate.emissiveMap,
    emissiveIntensity: 0.72,
    metalness: 0.09,
    roughness: 0.84,
    envMapIntensity: 0.24,
  });
  const vhfFace = new THREE.Mesh(new THREE.PlaneGeometry(vhfW - 0.004, vhfH - 0.004), vhfFaceMat);
  vhfFace.position.z = vhfD * 0.5 + 0.0012;
  vhfGroup.add(vhfFace);

  // 4 recessed Allen rack mounting bolts
  for (const bx of [-vhfW * 0.46, vhfW * 0.46]) {
    for (const by of [-vhfH * 0.42, vhfH * 0.42]) {
      const bolt = makeAllenBoltMesh(satinChromeMat, darkPanelMat, 0.62);
      bolt.rotation.x = Math.PI * 0.5;
      bolt.position.set(bx, by, vhfD * 0.5 + 0.0015);
      vhfGroup.add(bolt);
    }
  }

  // Live glowing RX amber headset transmission split-legend lamp (pulses 1:1 with incoming radio comms!)
  const vhfRxLampMat = new THREE.MeshStandardMaterial({
    color: 0xd8dce4,
    map: pbr.vhfRxLamp.map,
    emissive: 0xffffff,
    emissiveMap: pbr.vhfRxLamp.emissiveMap,
    emissiveIntensity: 0.04,
    metalness: 0.14,
    roughness: 0.34,
    envMapIntensity: 0.36,
  });
  const vhfRxBezel = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.016, 0.004), darkPanelMat);
  vhfRxBezel.position.set(0.045, 0.006, vhfD * 0.5 + 0.0015);
  const vhfRxTile = new THREE.Mesh(new THREE.PlaneGeometry(0.024, 0.013), vhfRxLampMat);
  vhfRxTile.position.set(0.045, 0.006, vhfD * 0.5 + 0.0038);

  const vhfRxBeaconMat = new THREE.MeshStandardMaterial({
    color: 0xffaa22,
    emissive: 0xffa618,
    emissiveIntensity: 0.04,
    roughness: 0.28,
  });
  const vhfRxBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.0032, 8, 8), vhfRxBeaconMat);
  vhfRxBeacon.position.set(0.045, 0.019, vhfD * 0.5 + 0.0025);
  vhfGroup.add(vhfRxBezel, vhfRxTile, vhfRxBeacon);

  // Dual Rotary Knurled SQUELCH & VOLUME Knobs + Chrome SQ/MON Toggle Switch
  const vhfKnobGeo = new THREE.CylinderGeometry(0.0068, 0.0082, 0.011, 14);
  vhfKnobGeo.rotateX(Math.PI * 0.5);
  const vhfKnobMat = new THREE.MeshStandardMaterial({
    color: 0x1a1e28,
    map: pbr.knurledGrip.map,
    roughnessMap: pbr.knurledGrip.roughnessMap,
    bumpMap: pbr.knurledGrip.bumpMap,
    bumpScale: 0.0045,
    metalness: 0.38,
    roughness: 0.64,
    envMapIntensity: 0.42,
  });
  for (const [kx, rotZ] of [
    [-0.046, 0.55],
    [-0.016, -0.35],
  ] as Array<[number, number]>) {
    const knob = new THREE.Mesh(vhfKnobGeo, vhfKnobMat);
    knob.position.set(kx, -0.018, vhfD * 0.5 + 0.0055);
    knob.castShadow = true;
    const pointer = new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.0095, 0.0022), satinChromeMat);
    pointer.position.set(kx, -0.018, vhfD * 0.5 + 0.0112);
    pointer.rotation.z = rotZ;
    vhfGroup.add(knob, pointer);
  }

  // Tactile miniature chrome INTERCOM / GUARD toggle switches
  for (const tx of [0.018, 0.046]) {
    const swNut = new THREE.Mesh(toggleNutGeo, satinChromeMat);
    swNut.rotation.x = Math.PI * 0.5;
    swNut.scale.setScalar(0.75);
    swNut.position.set(tx, -0.018, vhfD * 0.5 + 0.002);
    const swBat = new THREE.Mesh(toggleBatGeo, satinChromeMat);
    swBat.scale.setScalar(0.72);
    swBat.rotation.x = Math.PI * 0.5 - 0.32;
    swBat.position.set(tx, -0.016, vhfD * 0.5 + 0.008);
    vhfGroup.add(swNut, swBat);
  }

  // --- 7. Engraved Physical Cockpit Control Reference Rail Placards (Left & Right Console Lips!) ---
  const leftRailMat = new THREE.MeshStandardMaterial({
    color: 0xd8dce4,
    map: pbr.leftControlRailPlacard,
    emissive: 0xc8d8e4,
    emissiveMap: pbr.leftControlRailPlacard,
    emissiveIntensity: 0.18,
    metalness: 0.36,
    roughness: 0.48,
    envMapIntensity: 0.42,
  });
  const rightRailMat = new THREE.MeshStandardMaterial({
    color: 0xd8dce4,
    map: pbr.rightControlRailPlacard,
    emissive: 0xc8d8e4,
    emissiveMap: pbr.rightControlRailPlacard,
    emissiveIntensity: 0.18,
    metalness: 0.36,
    roughness: 0.48,
    envMapIntensity: 0.42,
  });

  for (const side of [-1, 1] as const) {
    const railGroup = new THREE.Group();
    railGroup.rotation.order = 'YXZ';
    // Seated cleanly atop the inboard bevel lip of each side console, angled right at pilot's eye
    // and mathematically oriented left-to-right on BOTH sides!
    railGroup.position.set(side * 0.472, -0.308, -0.422);
    railGroup.rotation.set(-0.52, -side * 1.08, 0);

    const railBacking = new THREE.Mesh(
      new THREE.BoxGeometry(0.322, 0.036, 0.007),
      darkAnodizedMat
    );
    railBacking.receiveShadow = true;
    const railTrimTop = new THREE.Mesh(
      new THREE.BoxGeometry(0.324, 0.0032, 0.0085),
      satinChromeMat
    );
    railTrimTop.position.y = 0.018;
    const railPlacard = new THREE.Mesh(
      new THREE.PlaneGeometry(0.314, 0.031),
      side === -1 ? leftRailMat : rightRailMat
    );
    railPlacard.position.z = 0.0039;
    railPlacard.receiveShadow = true;

    railGroup.add(railBacking, railTrimTop, railPlacard);
    periphGroup.add(railGroup);
  }

  // Zero-allocation runtime state for Whiskey Compass, live Rear-View Mirror & VHF Headset Radio
  let compassYawSmooth = 0;
  let compassRollSmooth = 0;
  let radioRxActive = false;
  let radioRxSmooth = 0;
  let cachedClimateId: string | null = null;
  let cachedPreset: ClimateConfig = getClimatePreset('alpine_mountains');
  const targetSkyZenith = new THREE.Color(0x1b4f9c);
  const targetSkyHorizon = new THREE.Color(0xb8d9ee);
  const targetGroundCol = new THREE.Color(0x526470);
  const targetSunCol = new THREE.Color(0xfff2d6);
  const mirrorZenithUniform = mirrorUniforms.uSkyZenith.value as THREE.Color;
  const mirrorHorizonUniform = mirrorUniforms.uSkyHorizon.value as THREE.Color;
  const mirrorGroundUniform = mirrorUniforms.uGroundCol.value as THREE.Color;
  const mirrorSunUniform = mirrorUniforms.uSunColor.value as THREE.Color;
  const mirrorSunDirUniform = mirrorUniforms.uSunDirLocal.value as THREE.Vector3;

  return {
    setMirrorTexture(tex: THREE.Texture) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.repeat.set(-1, 1);
      tex.offset.set(1, 0);
      mirrorUniforms.uMirrorTex.value = tex;
      mirrorUniforms.uHasTex.value = 1.0;
      mirrorUniforms.uRepeatX.value = tex.repeat.x;
      mirrorUniforms.uOffsetX.value = tex.offset.x;
    },
    setRadioRxActive(active: boolean) {
      radioRxActive = Boolean(active);
    },
    isRadioRxActive() {
      return radioRxActive;
    },
    update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig) {
      const safeDt = clamp(dt, 0.001, 0.05);

      // 0. Pulse physical cockpit VHF Headset Radio RX lamp 1:1 with incoming headset transmissions!
      const rxTarget = radioRxActive ? 1.0 : 0.0;
      radioRxSmooth += (rxTarget - radioRxSmooth) * (1 - Math.exp(-safeDt * 16.0));
      const rxMod = 0.84 + 0.16 * Math.sin((signals.simTime ?? 0) * 18.0);
      vhfRxLampMat.emissiveIntensity = 0.04 + radioRxSmooth * (0.74 * rxMod - 0.04);
      vhfRxBeaconMat.emissiveIntensity = 0.04 + radioRxSmooth * (0.82 * rxMod - 0.04);

      // 1. Live Magnetic Standby Whiskey Compass: extract craft forward vector (0, 0, -1) in world space
      const qx = craft.quat.x;
      const qy = craft.quat.y;
      const qz = craft.quat.z;
      const qw = craft.quat.w;
      const fwdX = -2 * (qx * qz + qw * qy);
      const fwdY = -2 * (qy * qz - qw * qx);
      const fwdZ = -(1 - 2 * (qx * qx + qy * qy));
      const rightY = 2 * (qx * qy + qw * qz);
      const upY = 1 - 2 * (qx * qx + qz * qz);

      // Magnetic heading (0 = North along -Z, +PI/2 = East along +X)
      const targetHeading = Math.atan2(fwdX, -fwdZ);

      let dYaw = targetHeading - compassYawSmooth;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      compassYawSmooth += dYaw * (1 - Math.exp(-safeDt * 6.5));

      // N is centered at u=0.5 (-Z), so Math.PI - compassYawSmooth aligns current heading behind +Z amber lubber wire!
      compassCardDrum.rotation.y = Math.PI - compassYawSmooth;

      // Subtle fluid pendulum tilt during bank/acceleration (kept cleanly inside open-front U-shell!)
      const rollTarget = clamp(craft.controls.roll * 0.14 + (craft.aero.beta ?? 0) * 0.22, -0.18, 0.18);
      compassRollSmooth += (rollTarget - compassRollSmooth) * (1 - Math.exp(-safeDt * 5.0));
      compassPendulumPivot.rotation.z = compassRollSmooth;
      compassPendulumPivot.rotation.x = clamp((craft.aero.gLoad - 1) * 0.035, -0.12, 0.12);

      // 2. Sync rear-view mirror horizon/sky fallback & optical rim tint with active climate & attitude
      const activeId = climate?.id ?? signals.climateId ?? craft.aero.climateId ?? 'alpine_mountains';
      if (climate) {
        cachedPreset = climate;
        cachedClimateId = climate.id;
      } else if (activeId !== cachedClimateId) {
        cachedPreset = getClimatePreset(activeId);
        cachedClimateId = activeId;
      }

      for (const { lamp, side } of wingLamps) {
        lamp.visible = !!craft.flight?.chorus;
        if (lamp.visible) lamp.material.color.setHex(wingLamp(craft.flight?.chorus, side));
      }
      mirrorUniforms.uPitch.value = clamp(Math.asin(clamp(fwdY, -1, 1)), -1.1, 1.1);
      mirrorUniforms.uRoll.value = Math.atan2(rightY, upY);

      targetSkyZenith.set(cachedPreset.skyZenithHex);
      targetSkyHorizon.set(cachedPreset.skyHorizonHex);
      targetGroundCol.set(cachedPreset.groundBounceHex);
      targetSunCol.set(cachedPreset.sunColorHex);
      const colRate = 1 - Math.exp(-safeDt * 3.0);
      mirrorZenithUniform.lerp(targetSkyZenith, colRate);
      mirrorHorizonUniform.lerp(targetSkyHorizon, colRate);
      mirrorGroundUniform.lerp(targetGroundCol, colRate);
      mirrorSunUniform.lerp(targetSunCol, colRate);

      // Rotate sunDir into craft local frame for rear-view sun reflection glint
      const sx = cachedPreset.sunDir.x;
      const sy = cachedPreset.sunDir.y;
      const sz = cachedPreset.sunDir.z;
      const cqx = -qx;
      const cqy = -qy;
      const cqz = -qz;
      const tx = 2 * (cqy * sz - cqz * sy);
      const ty = 2 * (cqz * sx - cqx * sz);
      const tz = 2 * (cqx * sy - cqy * sx);
      mirrorSunDirUniform
        .set(
          sx + qw * tx + (cqy * tz - cqz * ty),
          sy + qw * ty + (cqz * tx - cqx * tz),
          sz + qw * tz + (cqx * ty - cqy * tx)
        )
        .normalize();

      // 3. Subtle Right-Console Climate & System Micro-Annunciator Lamps (strictly sub-bloom!)
      const panel = instruments(signals, craft);
      if (climateLedMats.length === 4) {
        const icing = clamp(signals.icingFactor ?? craft.aero.icingFactor ?? 0, 0, 1);
        const frost = clamp(signals.frostOnGlass ?? craft.aero.frostOnGlass ?? 0, 0, 1);
        const wet = Math.max(
          clamp(signals.rainOnGlass ?? craft.aero.rainOnGlass ?? 0, 0, 1),
          clamp(signals.seaSprayOnGlass ?? craft.aero.seaSprayOnGlass ?? 0, 0, 1)
        );
        const cloud = clamp(signals.inCloudFactor ?? craft.aero.inCloudFactor ?? 0, 0, 1);
        const dust = clamp(signals.dustOnGlass ?? craft.aero.dustOnGlass ?? 0, 0, 1);

        // [0] ICE anti-ice indicator (amber when active icing/frost!)
        const iceOn = panel.air && (icing > 0.08 || frost > 0.12);
        climateLedMats[0].emissive.setHex(iceOn ? 0xffb720 : 0x70d4e8);
        climateLedMats[0].emissiveIntensity = iceOn ? 0.58 + Math.max(icing, frost) * 0.35 : 0.06;

        // [1] RAIN / SPRAY moisture indicator
        climateLedMats[1].emissive.setHex(0x00d8ec);
        climateLedMats[1].emissiveIntensity = wet > 0.08 ? 0.5 + wet * 0.36 : 0.06;

        // [2] IMC / CLOUD indicator
        climateLedMats[2].emissive.setHex(0x8ec4f0);
        climateLedMats[2].emissiveIntensity = cloud > 0.15 ? 0.48 + cloud * 0.34 : 0.06;

        // [3] DUST / GPWS caution indicator
        if (panel.near) {
          climateLedMats[3].emissive.setHex(0xf03898);
          climateLedMats[3].emissiveIntensity = 0.72 + 0.25 * Math.sin(signals.simTime * 18);
        } else {
          climateLedMats[3].emissive.setHex(0xf0be4d);
          climateLedMats[3].emissiveIntensity = dust > 0.1 ? 0.46 + dust * 0.36 : 0.06;
        }
      }

      // 4. Overhead Canopy-Bow Interactive Switch Positions & Status LEDs (DE-ICE [I] & LAW [H])
      const antiIceOn = Boolean(craft.controls.antiIceEnabled);
      const pitotIce = clamp(craft.aero.pitotIcingFactor ?? 0, 0, 1);
      const wingIce = clamp(craft.aero.icingFactor ?? signals.icingFactor ?? 0, 0, 1);
      const targetAntiIceRot = antiIceOn ? -0.42 : 0.38; // -X tilts protruding +Z bat UP toward canopy!
      antiIceSwitch.pivot.rotation.x +=
        (targetAntiIceRot - antiIceSwitch.pivot.rotation.x) * Math.min(1, dt * 16);
      if (antiIceOn) {
        antiIceSwitch.ledMat.emissive.setHex(0x42ffd2);
        antiIceSwitch.ledMat.emissiveIntensity = 0.85;
      } else if (panel.air && (pitotIce > 0.18 || wingIce > 0.12)) {
        const flash = 0.55 + 0.4 * Math.sin(signals.simTime * 14);
        antiIceSwitch.ledMat.emissive.setHex(0xff9f1c);
        antiIceSwitch.ledMat.emissiveIntensity = flash;
      } else {
        antiIceSwitch.ledMat.emissive.setHex(0x203240);
        antiIceSwitch.ledMat.emissiveIntensity = 0.08;
      }

      const lawMode = craft.controls.flightLaw ?? (craft.controls.governorActive ? 'SAS' : 'DIRECT');
      indicateSwitches(antiIceOn, lawMode);
      const targetLawRot = lawMode === 'TRIM_HOLD' ? -0.44 : lawMode === 'SAS' ? 0.0 : 0.44;
      lawSwitch.pivot.rotation.x +=
        (targetLawRot - lawSwitch.pivot.rotation.x) * Math.min(1, dt * 16);
      if (lawMode === 'TRIM_HOLD') {
        lawSwitch.ledMat.emissive.setHex(0xffd166);
        lawSwitch.ledMat.emissiveIntensity = 0.85;
      } else if (lawMode === 'SAS') {
        lawSwitch.ledMat.emissive.setHex(0x00f5ff);
        lawSwitch.ledMat.emissiveIntensity = 0.72;
      } else {
        lawSwitch.ledMat.emissive.setHex(0xff3ea5);
        lawSwitch.ledMat.emissiveIntensity = 0.78;
      }
    },
  };
}

/**
 * Tier-Specific Physical Exterior Wings / Saucer-Rim Stubs mounted onto activeCockpit.root
 * outside the curved canopy (|x| = 1.05..3.9m), visible when glancing left/right (Z/M) or
 * during bubble-canopy mouse free-look!
 * - T1 Sol-Drifter: Gleaming brushed-aluminum retro-livery swept laminar wings + LIVE deflecting ailerons
 * - T2 Velvet Saucer: Gleaming circular Coandă saucer rim-deck + radial louver vents
 * - T3 Stardust: Sleek swept obsidian-gold plasma-channel delta wings + LIVE deflecting elevons
 * Complete with subtle port (red) and starboard (green) wingtip navigation lights!
 */
function createExteriorWings(
  root: THREE.Group,
  tier: CraftTierId,
  pbr: CockpitPbrLibrary
): DynamicCockpitSubsystem {
  const wingRoot = new THREE.Group();
  root.add(wingRoot);

  // Subtle wingtip navigation light materials (port = red, starboard = green — realistic aviation scale)
  const navRedMat = new THREE.MeshStandardMaterial({
    color: 0xff2c38,
    emissive: 0xff1e2a,
    emissiveIntensity: 0.92,
    roughness: 0.24,
  });
  const navGreenMat = new THREE.MeshStandardMaterial({
    color: 0x20e868,
    emissive: 0x16d458,
    emissiveIntensity: 0.92,
    roughness: 0.24,
  });
  const strobeRedMat = new THREE.MeshStandardMaterial({
    color: 0xff5a68,
    emissive: 0xff3b4c,
    emissiveIntensity: 0.12,
    roughness: 0.22,
  });
  const strobeGreenMat = new THREE.MeshStandardMaterial({
    color: 0x62ffa0,
    emissive: 0x2ef07a,
    emissiveIntensity: 0.12,
    roughness: 0.22,
  });
  const navHousingMat = new THREE.MeshStandardMaterial({
    color: 0x1d202a,
    metalness: 0.65,
    roughness: 0.42,
    envMapIntensity: 0.45,
  });
  const seamAnodizedMat = new THREE.MeshStandardMaterial({
    color: 0x1c212c,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    metalness: 0.62,
    roughness: 0.50,
    envMapIntensity: 0.44,
  });
  const hatchContrastMat = new THREE.MeshStandardMaterial({
    color: 0x7b889c,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0025,
    metalness: 0.80,
    roughness: 0.31,
    envMapIntensity: 0.60,
  });

  // Realistic aviation wingtip double-flash strobe helper (zero allocations)
  const updateWingtipStrobes = (simTime: number) => {
    const cycle = ((simTime % 1.35) + 1.35) % 1.35;
    const flashA = cycle < 0.085 ? Math.sin((cycle / 0.085) * Math.PI) : 0;
    const flashB =
      cycle > 0.16 && cycle < 0.245 ? Math.sin(((cycle - 0.16) / 0.085) * Math.PI) : 0;
    const pulse = Math.max(flashA, flashB);
    strobeRedMat.emissiveIntensity = 0.10 + pulse * 1.15;
    strobeGreenMat.emissiveIntensity = 0.10 + pulse * 1.15;
  };

  if (tier === 'velvet_saucer') {
    // --- TIER 2: Gleaming Circular Coandă Saucer Rim-Deck with Radial Louver Vents ---
    const saucerDeckMat = new THREE.MeshStandardMaterial({
      // Satin enamel along the full ring. Its forward section reflects
      // low sunlight straight across the VHF panel on a slight bank.
      color: 0x716784,
      map: pbr.wingLivery.map,
      bumpMap: pbr.wingLivery.bumpMap,
      bumpScale: 0.004,
      metalness: 0.18,
      roughness: 0.79,
      envMapIntensity: 0.42,
    });
    const plumBandMat = new THREE.MeshStandardMaterial({
      color: 0x3b1f5c,
      map: pbr.brushedAluminum.map,
      roughnessMap: pbr.brushedAluminum.roughnessMap,
      metalness: 0.62,
      roughness: 0.38,
      envMapIntensity: 0.54,
    });
    const louverMat = new THREE.MeshStandardMaterial({
      color: 0x1a1528,
      metalness: 0.72,
      roughness: 0.4,
      envMapIntensity: 0.48,
    });
    const sectorSlitMats: THREE.MeshStandardMaterial[] = [];
    const louverVanes: THREE.Mesh[] = [];

    // Continuous 360° sculpted Coandă saucer hull cowling (dropped cleanly under forward dash nose so
    // ZERO open pie-slice cutout, ZERO floating black rail across the windshield, ZERO silver seam wedge!)
    const rimProfile = [
      new THREE.Vector2(0.86, -0.45),
      new THREE.Vector2(1.22, -0.42),
      new THREE.Vector2(1.68, -0.36),
      new THREE.Vector2(2.48, -0.35),
      new THREE.Vector2(3.26, -0.40),
      new THREE.Vector2(3.56, -0.46),
      new THREE.Vector2(3.44, -0.54),
      new THREE.Vector2(0.92, -0.58),
    ];

    const fullRimGeo = new THREE.LatheGeometry(rimProfile, 64, 0, Math.PI * 2);
    // Gently dip forward -Z nose skirt (-0.09m) so forward sightlines stay sweeping & open while sides rise slightly
    const rimPos = fullRimGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < rimPos.count; i++) {
      const px = rimPos.getX(i);
      const py = rimPos.getY(i);
      const pz = rimPos.getZ(i);
      const rad = Math.hypot(px, pz) || 1;
      const fwdFactor = Math.max(0, -pz / rad); // 1 straight ahead (-Z), 0 flanks
      const sideFactor = Math.abs(px) / rad;
      rimPos.setY(i, py - fwdFactor * fwdFactor * 0.10 + sideFactor * 0.055);
    }
    fullRimGeo.computeVertexNormals();
    const fullRimMesh = new THREE.Mesh(fullRimGeo, saucerDeckMat);
    fullRimMesh.position.set(0, 0, -0.18);
    fullRimMesh.castShadow = true;
    fullRimMesh.receiveShadow = true;
    wingRoot.add(fullRimMesh);

    // Continuous brushed-plum outer bumper collar & recessed accent ring aligned cleanly with the dipped nose
    const fullBandGeo = new THREE.RingGeometry(1.78, 2.22, 64);
    fullBandGeo.rotateX(-Math.PI * 0.5);
    const bPos = fullBandGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < bPos.count; i++) {
      const px = bPos.getX(i);
      const pz = bPos.getZ(i);
      const rad = Math.hypot(px, pz) || 1;
      const fwdFactor = Math.max(0, -pz / rad);
      const sideFactor = Math.abs(px) / rad;
      bPos.setY(i, -0.348 - fwdFactor * fwdFactor * 0.10 + sideFactor * 0.055);
    }
    fullBandGeo.computeVertexNormals();
    const fullBand = new THREE.Mesh(fullBandGeo, plumBandMat);
    fullBand.position.set(0, 0, -0.18);
    fullBand.castShadow = true;
    fullBand.receiveShadow = true;
    wingRoot.add(fullBand);

    const fullLipGeo = new THREE.TorusGeometry(3.55, 0.044, 10, 64);
    fullLipGeo.rotateX(Math.PI * 0.5);
    const lPos = fullLipGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < lPos.count; i++) {
      const px = lPos.getX(i);
      const py = lPos.getY(i);
      const pz = lPos.getZ(i);
      const rad = Math.hypot(px, pz) || 1;
      const fwdFactor = Math.max(0, -pz / rad);
      const sideFactor = Math.abs(px) / rad;
      lPos.setY(i, py - 0.46 - fwdFactor * fwdFactor * 0.10 + sideFactor * 0.055);
    }
    fullLipGeo.computeVertexNormals();
    const fullLip = new THREE.Mesh(fullLipGeo, plumBandMat);
    fullLip.position.set(0, 0, -0.18);
    fullLip.castShadow = true;
    fullLip.receiveShadow = true;
    wingRoot.add(fullLip);

    for (const side of [-1, 1] as const) {
      // 6 Radial Coandă Louver Vents fanning around each saucer flank!
      for (let k = 0; k < 6; k++) {
        const ang = (side === 1 ? 0 : Math.PI) + (-0.65 + k * 0.26);
        const rx = Math.cos(ang) * 2.55;
        const rz = -0.18 + Math.sin(ang) * 2.55;
        const fwdF = Math.max(0, -Math.sin(ang));
        const sideF = Math.abs(Math.cos(ang));
        const ventY = -0.352 - fwdF * fwdF * 0.10 + sideF * 0.055;

        const ventSlot = new THREE.Group();
        ventSlot.position.set(rx, ventY, rz);
        ventSlot.rotation.y = -ang;

        const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.032, 0.16), louverMat);
        bezel.castShadow = true;
        bezel.receiveShadow = true;
        const vane = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.018, 0.11), saucerDeckMat);
        vane.position.y = 0.014;
        vane.castShadow = true;
        vane.receiveShadow = true;
        louverVanes.push(vane);

        const slitMat = new THREE.MeshStandardMaterial({
          color: 0x00d8ec,
          emissive: 0x00d8ec,
          emissiveIntensity: 0.42,
          roughness: 0.26,
        });
        const slit = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.008, 0.028), slitMat);
        slit.position.set(0, 0.012, 0.056);
        sectorSlitMats.push(slitMat);

        ventSlot.add(bezel, vane, slit);
        wingRoot.add(ventSlot);
      }

      // Port red / Starboard green saucer rim-tip navigation light + synchronized anti-collision strobe
      const navGroup = new THREE.Group();
      navGroup.position.set(side * 3.54, -0.36, -0.22);
      const navPod = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.14, 6, 10), navHousingMat);
      navPod.rotation.x = Math.PI * 0.5;
      navPod.castShadow = true;
      navPod.receiveShadow = true;
      const navBulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.044, 10, 8),
        side === -1 ? navRedMat : navGreenMat
      );
      navBulb.position.z = -0.06;
      const strobeBulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.028, 8, 8),
        side === -1 ? strobeRedMat : strobeGreenMat
      );
      strobeBulb.position.set(side * 0.025, 0.02, 0.04);
      navGroup.add(navPod, navBulb, strobeBulb);
      wingRoot.add(navGroup);
    }

    wingRoot.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });

    return {
      update(craft: AircraftState, signals: SimSignals) {
        updateWingtipStrobes(signals.simTime ?? 0);
        const sig = clamp(craft.controls.signature ?? 0, 0, 1);
        const yaw = craft.controls.yaw ?? 0;
        const roll = craft.controls.roll ?? 0;
        const bendL = craft.aero.wingBendLeftRad ?? 0;
        const bendR = craft.aero.wingBendRightRad ?? 0;
        const flutL = craft.aero.wingFlutterLeftRad ?? 0;
        const flutR = craft.aero.wingFlutterRightRad ?? 0;
        // Subtle lenticular monocoque saucer rim flex & buffet micro-shudder
        wingRoot.rotation.z = clamp((bendR - bendL) * 0.45 + (flutR - flutL) * 0.6, -0.04, 0.04);
        wingRoot.position.y = clamp((bendL + bendR) * 0.14 + (flutL + flutR) * 0.08, -0.015, 0.02);
        for (let i = 0; i < louverVanes.length; i++) {
          const isStarboard = i >= 6;
          const sideSign = isStarboard ? 1 : -1;
          louverVanes[i].rotation.x = clamp(0.18 + sig * 0.42 + sideSign * roll * 0.28 + yaw * 0.16, -0.35, 0.72);
          const sectorIdx = Math.min(7, Math.floor((i / louverVanes.length) * 8));
          const att = clamp(craft.aero.coandaSectors[sectorIdx] ?? 1, 0, 1);
          const hex = att > 0.7 ? (sig > 0.25 ? 0xf0be4d : 0x00d8ec) : 0xf03898;
          sectorSlitMats[i].color.setHex(hex);
          sectorSlitMats[i].emissive.setHex(hex);
          sectorSlitMats[i].emissiveIntensity = 0.28 + sig * 0.48 + att * 0.24;
        }
      },
    };
  }

  if (tier === 'stardust') {
    // --- TIER 3: Sleek Swept Obsidian-Gold Plasma-Channel Delta Wings with Live Elevons ---
    const deltaSkinMat = new THREE.MeshStandardMaterial({
      color: 0x201c34,
      map: pbr.brushedAluminum.map,
      roughnessMap: pbr.brushedAluminum.roughnessMap,
      bumpMap: pbr.brushedAluminum.bumpMap,
      bumpScale: 0.0036,
      metalness: 0.76,
      roughness: 0.34,
      envMapIntensity: 0.6,
    });
    const deltaGoldMat = new THREE.MeshStandardMaterial({
      color: 0xc8a452,
      map: pbr.brushedAluminum.map,
      roughnessMap: pbr.brushedAluminum.roughnessMap,
      metalness: 0.82,
      roughness: 0.32,
      envMapIntensity: 0.62,
    });
    const plasmaChannelMat = new THREE.MeshStandardMaterial({
      color: 0x00d8ec,
      emissive: 0x00d8ec,
      emissiveIntensity: 0.56,
      roughness: 0.24,
    });

    const elevons: Array<{ pivot: THREE.Group; side: -1 | 1 }> = [];
    const deltaWingGroups: Array<{ group: THREE.Group; baseDihedral: number; side: -1 | 1 }> = [];

    for (const side of [-1, 1] as const) {
      const wingGroup = new THREE.Group();
      wingGroup.position.set(side * 1.04, -0.34, -0.22);
      const baseDihedral = side * 0.04;
      wingGroup.rotation.z = baseDihedral; // Subtle upward dihedral
      wingRoot.add(wingGroup);
      deltaWingGroups.push({ group: wingGroup, baseDihedral, side });

      // Swept tapered delta planform spanning x = 0..2.82m (world |x| = 1.04..3.86m)
      const deltaShape = new THREE.Shape();
      deltaShape.moveTo(0, -0.92); // Leading root
      deltaShape.lineTo(2.82 * side, 0.38); // Swept wingtip leading edge
      deltaShape.lineTo(2.74 * side, 0.82); // Wingtip trailing edge
      deltaShape.lineTo(0, 0.74); // Trailing root
      deltaShape.closePath();

      const deltaGeo = new THREE.ExtrudeGeometry(deltaShape, {
        depth: 0.075,
        bevelEnabled: true,
        bevelThickness: 0.022,
        bevelSize: 0.028,
        bevelSegments: 2,
      });
      deltaGeo.rotateX(Math.PI * 0.5);
      const deltaMesh = new THREE.Mesh(deltaGeo, deltaSkinMat);
      deltaMesh.castShadow = true;
      deltaMesh.receiveShadow = true;
      wingGroup.add(deltaMesh);

      // Brushed gold leading-edge aerodynamic strake + glowing MHD plasma boundary-layer channel
      const strakeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.04, -0.02, -0.92),
        new THREE.Vector3(side * 1.4, -0.015, -0.28),
        new THREE.Vector3(side * 2.8, -0.01, 0.38),
      ]);
      const strake = new THREE.Mesh(
        new THREE.TubeGeometry(strakeCurve, 16, 0.026, 6, false),
        deltaGoldMat
      );
      strake.castShadow = true;
      strake.receiveShadow = true;
      wingGroup.add(strake);

      // Recessed chordwise MHD plasma channel strips on upper wing skin
      for (let c = 0; c < 2; c++) {
        const cx = side * (0.85 + c * 0.92);
        const cz = -0.08 + c * 0.32;
        const chan = new THREE.Mesh(
          new THREE.BoxGeometry(0.06, 0.012, 0.82 - c * 0.18),
          plasmaChannelMat
        );
        chan.position.set(cx, 0.024, cz);
        wingGroup.add(chan);
      }

      // Crisp riveted anodized panel seams & contrasting flush metallic inspection hatches on T3 delta skin
      const t3SeamA = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.012, 1.38), seamAnodizedMat);
      t3SeamA.position.set(side * 0.46, 0.018, -0.06);
      const t3SeamB = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.012, 0.96), seamAnodizedMat);
      t3SeamB.position.set(side * 1.32, 0.018, 0.24);
      const t3SpanSeam = new THREE.Mesh(new THREE.BoxGeometry(2.38, 0.011, 0.018), seamAnodizedMat);
      t3SpanSeam.position.set(side * 1.24, 0.018, 0.26);
      t3SpanSeam.rotation.y = -side * 0.22;
      wingGroup.add(t3SeamA, t3SeamB, t3SpanSeam);

      for (const [hx, hz] of [
        [0.64, 0.32],
        [1.54, 0.42],
      ] as Array<[number, number]>) {
        const hatch = new THREE.Mesh(
          new THREE.CylinderGeometry(0.14, 0.14, 0.014, 6),
          hatchContrastMat
        );
        hatch.position.set(side * hx, 0.022, hz);
        const hatchRing = new THREE.Mesh(
          new THREE.TorusGeometry(0.145, 0.008, 6, 6),
          deltaGoldMat
        );
        hatchRing.rotation.x = Math.PI * 0.5;
        hatchRing.position.set(side * hx, 0.026, hz);
        wingGroup.add(hatch, hatchRing);
      }

      // Sculpted aerodynamic Elevon Actuator Track Fairings along the trailing edge
      for (const fx of [0.88, 1.98]) {
        const fairing = new THREE.Mesh(
          new THREE.CapsuleGeometry(0.036, 0.42, 6, 10),
          seamAnodizedMat
        );
        fairing.rotation.x = Math.PI * 0.5;
        fairing.position.set(side * fx, -0.048, 0.72);
        fairing.castShadow = true;
        fairing.receiveShadow = true;
        const fairingCap = new THREE.Mesh(
          new THREE.ConeGeometry(0.036, 0.14, 8),
          deltaGoldMat
        );
        fairingCap.rotation.x = Math.PI * 0.5;
        fairingCap.position.set(side * fx, -0.048, 0.98);
        fairingCap.castShadow = true;
        fairingCap.receiveShadow = true;
        wingGroup.add(fairing, fairingCap);
      }

      // Faceted upturned delta wingtip winglet + aerodynamic nav housing + red/green nav light & strobe
      const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.44, 0.52), deltaSkinMat);
      winglet.position.set(side * 2.82, 0.18, 0.58);
      winglet.rotation.z = -side * 0.24;
      winglet.rotation.y = side * 0.12;
      winglet.castShadow = true;
      winglet.receiveShadow = true;
      const wingletEdge = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.45, 0.045), deltaGoldMat);
      wingletEdge.position.set(side * 2.82, 0.18, 0.34);
      wingletEdge.rotation.z = -side * 0.24;
      wingletEdge.castShadow = true;
      wingletEdge.receiveShadow = true;
      wingGroup.add(winglet, wingletEdge);

      const navBezel = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.036, 0.14, 6, 10),
        navHousingMat
      );
      navBezel.rotation.x = Math.PI * 0.5;
      navBezel.position.set(side * 2.85, 0.018, 0.42);
      navBezel.castShadow = true;
      navBezel.receiveShadow = true;
      const navBulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.042, 10, 8),
        side === -1 ? navRedMat : navGreenMat
      );
      navBulb.position.set(side * 2.86, 0.02, 0.36);
      const strobeBulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.028, 8, 8),
        side === -1 ? strobeRedMat : strobeGreenMat
      );
      strobeBulb.position.set(side * 2.88, 0.038, 0.50);
      wingGroup.add(navBezel, navBulb, strobeBulb);

      // Live Articulated Trailing-Edge Elevon (deflects with pitch & roll!)
      const elevonPivot = new THREE.Group();
      elevonPivot.position.set(side * 1.48, -0.02, 0.78);
      const elevonMesh = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.042, 0.24), deltaGoldMat);
      elevonMesh.position.set(0, 0, 0.12);
      elevonMesh.castShadow = true;
      elevonMesh.receiveShadow = true;
      elevonPivot.add(elevonMesh);
      wingGroup.add(elevonPivot);
      elevons.push({ pivot: elevonPivot, side });
    }

    wingRoot.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });

    return {
      update(craft: AircraftState, signals: SimSignals) {
        updateWingtipStrobes(signals.simTime ?? 0);
        const pitch = craft.controls.pitch ?? 0;
        const roll = craft.controls.roll ?? 0;
        const sig = clamp(craft.controls.signature ?? 0, 0, 1);
        const hex = instruments(signals, craft).stalled ? 0xf03898 : sig > 0.25 ? 0xf0be4d : 0x00d8ec;
        plasmaChannelMat.color.setHex(hex);
        plasmaChannelMat.emissive.setHex(hex);
        plasmaChannelMat.emissiveIntensity = 0.44 + sig * 0.48;

        for (const w of deltaWingGroups) {
          const bend = w.side === -1 ? (craft.aero.wingBendLeftRad ?? 0) : (craft.aero.wingBendRightRad ?? 0);
          const flutter = w.side === -1 ? (craft.aero.wingFlutterLeftRad ?? 0) : (craft.aero.wingFlutterRightRad ?? 0);
          w.group.rotation.z = w.baseDihedral + w.side * (bend + flutter);
          w.group.rotation.x = flutter * 0.55;
        }

        for (const e of elevons) {
          // Pitch up raises both trailing edges; roll right raises right elevon & lowers left elevon
          const deflect = clamp(-pitch * 0.34 - e.side * roll * 0.36, -0.52, 0.52);
          e.pivot.rotation.x = deflect;
        }
      },
    };
  }

  // --- TIER 1: Sol-Drifter Brushed-Aluminum Retro-Livery Swept Laminar Wings + Live Ailerons ---
  const wingSkinMat = new THREE.MeshStandardMaterial({
    // Matte silver anti-glare enamel, as on the nose coaming.
    color: 0x778598,
    map: pbr.wingLivery.map,
    bumpMap: pbr.wingLivery.bumpMap,
    bumpScale: 0.0042,
    metalness: 0.18,
    roughness: 1,
    envMapIntensity: 0.4,
  });
  // Non-reflective wing walk. This narrow horizontal strip sits on
  // the eye's specular path to the sun during a low bank.
  const wingWalk = new THREE.MeshStandardMaterial({
    color: 0x262c3a, map: pbr.brushedAluminum.map,
    metalness: 0.08, roughness: 0.96, envMapIntensity: 0.28,
  });
  const wingTrimMat = new THREE.MeshStandardMaterial({
    color: 0x262c3a,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    metalness: 0.68,
    roughness: 0.42,
    envMapIntensity: 0.52,
  });
  const aileronMat = new THREE.MeshStandardMaterial({
    color: 0x9aa6b8,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    metalness: 0.76,
    roughness: 0.36,
    envMapIntensity: 0.58,
  });

  const ailerons: Array<{ pivot: THREE.Group; side: -1 | 1 }> = [];
  const flaps: THREE.Group[] = [];
  const t1WingGroups: Array<{ group: THREE.Group; baseDihedral: number; side: -1 | 1 }> = [];

  for (const side of [-1, 1] as const) {
    const wingGroup = new THREE.Group();
    wingGroup.position.set(side * 1.05, -0.34, -0.18);
    const baseDihedral = side * 0.065;
    wingGroup.rotation.z = baseDihedral; // Classic laminar dihedral (+3.7°)
    wingRoot.add(wingGroup);
    t1WingGroups.push({ group: wingGroup, baseDihedral, side });

    // Swept tapered laminar wing planform spanning x = 0..2.85m (world |x| = 1.05..3.90m!)
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, -0.78); // Root leading edge
    wingShape.lineTo(2.84 * side, -0.02); // Tip leading edge (swept back)
    wingShape.lineTo(2.78 * side, 0.56); // Tip trailing edge
    wingShape.lineTo(0, 0.68); // Root trailing edge
    wingShape.closePath();

    const wingGeo = new THREE.ExtrudeGeometry(wingShape, {
      depth: 0.088,
      bevelEnabled: true,
      bevelThickness: 0.028,
      bevelSize: 0.032,
      bevelSegments: 3,
    });
    wingGeo.rotateX(Math.PI * 0.5);
    const wingMesh = new THREE.Mesh(wingGeo, wingSkinMat);
    wingMesh.castShadow = true;
    wingMesh.receiveShadow = true;
    wingGroup.add(wingMesh);

    // Aerodynamic fuselage wingroot fillet fairing strake
    const rootFillet = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.078, 1.34),
      wingWalk
    );
    rootFillet.position.set(side * 0.06, 0.024, -0.05);
    rootFillet.castShadow = true;
    rootFillet.receiveShadow = true;
    wingGroup.add(rootFillet);

    // Crisp riveted dark-anodized chordwise & spanwise wing panel seams + flush inspection hatches
    const spanSeamFront = new THREE.Mesh(new THREE.BoxGeometry(2.74, 0.012, 0.018), seamAnodizedMat);
    spanSeamFront.position.set(side * 1.38, 0.024, -0.22);
    spanSeamFront.rotation.y = -side * 0.25;
    const spanSeamAft = new THREE.Mesh(new THREE.BoxGeometry(2.70, 0.012, 0.018), seamAnodizedMat);
    spanSeamAft.position.set(side * 1.36, 0.024, 0.34);
    spanSeamAft.rotation.y = -side * 0.06;
    wingGroup.add(spanSeamFront, spanSeamAft);

    for (const [rx, rz, rLen] of [
      [0.64, -0.02, 1.18],
      [1.86, 0.14, 0.78],
      [2.38, 0.22, 0.62],
    ] as Array<[number, number, number]>) {
      const ribSeam = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.012, rLen), seamAnodizedMat);
      ribSeam.position.set(side * rx, 0.024, rz);
      wingGroup.add(ribSeam);
    }

    // Contrasting brushed-alloy flush inspection hatches for rich metallic specular contrast
    for (const [hx, hz, hw, hd] of [
      [0.92, 0.12, 0.26, 0.22],
      [1.56, 0.20, 0.24, 0.18],
    ] as Array<[number, number, number, number]>) {
      const hatchPlate = new THREE.Mesh(new THREE.BoxGeometry(hw, 0.013, hd), hatchContrastMat);
      hatchPlate.position.set(side * hx, 0.025, hz);
      const hatchFrame = new THREE.Mesh(
        new THREE.BoxGeometry(hw + 0.016, 0.011, hd + 0.016),
        seamAnodizedMat
      );
      hatchFrame.position.set(side * hx, 0.023, hz);
      wingGroup.add(hatchFrame, hatchPlate);
    }

    // 3 Sculpted Aerodynamic Teardrop Flap & Aileron Track Fairings along the trailing edge
    for (const [fx, fz] of [
      [0.44, 0.68],
      [1.04, 0.65],
      [1.92, 0.60],
    ] as Array<[number, number]>) {
      const canoe = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.036, 0.44, 6, 10),
        wingTrimMat
      );
      canoe.rotation.x = Math.PI * 0.5;
      canoe.position.set(side * fx, -0.056, fz);
      canoe.castShadow = true;
      canoe.receiveShadow = true;
      const canoeTail = new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.15, 8), hatchContrastMat);
      canoeTail.rotation.x = Math.PI * 0.5;
      canoeTail.position.set(side * fx, -0.056, fz + 0.28);
      canoeTail.castShadow = true;
      canoeTail.receiveShadow = true;
      wingGroup.add(canoe, canoeTail);
    }

    // Aerodynamic boundary-layer wing fence at mid-span (iconic 1970s swept jet craft!)
    const fence = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.12, 0.92), wingTrimMat);
    fence.position.set(side * 1.25, 0.05, 0.04);
    fence.castShadow = true;
    fence.receiveShadow = true;
    wingGroup.add(fence);

    // Sculpted swept upturned wingtip winglet + aerodynamic tip fairing pod
    const tipPod = new THREE.Mesh(new THREE.CapsuleGeometry(0.056, 0.56, 6, 12), wingTrimMat);
    tipPod.rotation.x = Math.PI * 0.5;
    tipPod.position.set(side * 2.84, -0.01, 0.26);
    tipPod.castShadow = true;
    tipPod.receiveShadow = true;
    wingGroup.add(tipPod);

    const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.42, 0.48), wingSkinMat);
    winglet.position.set(side * 2.88, 0.19, 0.34);
    winglet.rotation.z = -side * 0.22;
    winglet.rotation.y = side * 0.08;
    winglet.castShadow = true;
    winglet.receiveShadow = true;
    wingGroup.add(winglet);

    // Recessed wingtip nav housing + steady port (red) / starboard (green) nav lens + synchronized strobe
    const navCollar = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.040, 0.12, 6, 10),
      navHousingMat
    );
    navCollar.rotation.x = Math.PI * 0.5;
    navCollar.position.set(side * 2.86, 0.008, -0.02);
    navCollar.castShadow = true;
    navCollar.receiveShadow = true;
    const navBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.046, 10, 8),
      side === -1 ? navRedMat : navGreenMat
    );
    navBulb.position.set(side * 2.86, 0.01, -0.06);
    const strobeBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.028, 8, 8),
      side === -1 ? strobeRedMat : strobeGreenMat
    );
    strobeBulb.position.set(side * 2.89, 0.032, 0.06);
    wingGroup.add(navCollar, navBulb, strobeBulb);

    // Inboard trailing-edge Flap-Snap panel (droops cleanly on Space signature!)
    const flapPivot = new THREE.Group();
    flapPivot.position.set(side * 0.62, -0.025, 0.66);
    const flapMesh = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.038, 0.24), aileronMat);
    flapMesh.position.set(0, 0, 0.12);
    flapMesh.castShadow = true;
    flapMesh.receiveShadow = true;
    flapPivot.add(flapMesh);
    wingGroup.add(flapPivot);
    flaps.push(flapPivot);

    // Outboard trailing-edge LIVE DEFLECTING AILERON (clearly visible on Z/M glance during banks!)
    const aileronPivot = new THREE.Group();
    aileronPivot.position.set(side * 1.94, -0.022, 0.58);
    aileronPivot.rotation.y = side * 0.05;
    const aileronMesh = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.036, 0.22), aileronMat);
    aileronMesh.position.set(0, 0, 0.11);
    aileronMesh.castShadow = true;
    aileronMesh.receiveShadow = true;
    aileronPivot.add(aileronMesh);
    wingGroup.add(aileronPivot);
    ailerons.push({ pivot: aileronPivot, side });
  }

  wingRoot.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });

  return {
    update(craft: AircraftState, signals: SimSignals) {
      updateWingtipStrobes(signals.simTime ?? 0);
      const roll = craft.controls.roll ?? 0;
      const sig = clamp(craft.controls.signature ?? 0, 0, 1);
      for (const w of t1WingGroups) {
        const bend = w.side === -1 ? (craft.aero.wingBendLeftRad ?? 0) : (craft.aero.wingBendRightRad ?? 0);
        const flutter = w.side === -1 ? (craft.aero.wingFlutterLeftRad ?? 0) : (craft.aero.wingFlutterRightRad ?? 0);
        // Positive bend rotates BOTH wings upward (+Z on starboard, -Z on port) + stall-buffet torsional twist
        w.group.rotation.z = w.baseDihedral + w.side * (bend + flutter);
        w.group.rotation.x = flutter * 0.6;
      }
      for (const a of ailerons) {
        // Right roll (+1): right aileron deflects UP (-X), left aileron deflects DOWN (+X)
        a.pivot.rotation.x = clamp(-a.side * roll * 0.44 + sig * 0.12, -0.52, 0.52);
      }
      for (const f of flaps) {
        f.rotation.x = clamp(sig * 0.52, 0, 0.56);
      }
    },
  };
}

type FocusKey = Exclude<TutorialFocus, null>;
type FocusMap = Partial<Record<FocusKey, THREE.Object3D>>;

interface FocusController {
  focusMat: THREE.MeshStandardMaterial;
  setFocus(focus: TutorialFocus, simTime: number): void;
}

function createFocusController(map: FocusMap): FocusController {
  const focusMat = new THREE.MeshStandardMaterial({
    color: 0x26e2ec,
    emissive: 0x26e2ec,
    emissiveIntensity: 0.36,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    roughness: 0.22,
    metalness: 0.15,
  });
  const cyanCol = new THREE.Color(0x26e2ec);
  const goldCol = new THREE.Color(0xd4c26e);
  const blendCol = new THREE.Color();

  const keys: FocusKey[] = ['fpm', 'trim', 'roll', 'soar', 'crt', 'disc'];
  for (const k of keys) {
    const obj = map[k];
    if (obj) obj.visible = false;
  }

  return {
    focusMat,
    setFocus(focus: TutorialFocus, simTime: number) {
      const wave = 0.5 + 0.5 * Math.sin(simTime * 5.2);
      blendCol.lerpColors(cyanCol, goldCol, wave * 0.65);
      focusMat.color.copy(blendCol);
      focusMat.emissive.copy(blendCol);
      // Soft translucent optical cyan-gold highlight (peak opacity = 0.42; zero chunky plastic glow!)
      focusMat.emissiveIntensity = 0.28 + wave * 0.16;
      focusMat.opacity = 0.28 + wave * 0.14;

      for (const k of keys) {
        const obj = map[k];
        if (!obj) continue;
        const active = focus === k;
        obj.visible = active;
        if (active) {
          obj.scale.setScalar(1 + wave * 0.035);
        }
      }
    },
  };
}

/**
 * Generates crisp retro-1979 illuminated analog dial face CanvasTexture (once at build time).
 */
function createAnalogDialTexture(kind: 'ias' | 'energy'): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const cx = size * 0.5;
    const cy = size * 0.5;
    const r = size * 0.44;

    // Deep obsidian dial face
    const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, r + 14);
    bg.addColorStop(0, '#101428');
    bg.addColorStop(0.82, '#070914');
    bg.addColorStop(1, '#03040a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    // Subtle inner chapter ring
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    const drawArc = (degStart: number, degEnd: number, radius: number, width: number, color: string) => {
      const a0 = -Math.PI * 0.5 + (degStart * Math.PI) / 180;
      const a1 = -Math.PI * 0.5 + (degEnd * Math.PI) / 180;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.stroke();
    };

    if (kind === 'ias') {
      // 0..300 KT mapped across -135 deg .. +135 deg
      drawArc(-135, -81, r - 8, 7, 'rgba(255, 62, 165, 0.78)'); // 0..60 KT stall risk
      drawArc(-81, 63, r - 8, 7, 'rgba(0, 245, 255, 0.72)'); // 60..220 KT laminar cruise
      drawArc(63, 135, r - 8, 7, 'rgba(255, 209, 102, 0.85)'); // 220..300 KT overdrive

      ctx.font = 'bold 28px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let kt = 0; kt <= 300; kt += 10) {
        const deg = -135 + (kt / 300) * 270;
        const ang = -Math.PI * 0.5 + (deg * Math.PI) / 180;
        const isMajor = kt % 50 === 0;
        const inner = isMajor ? r - 22 : r - 13;
        ctx.strokeStyle = isMajor ? '#d8f8ff' : 'rgba(180, 225, 255, 0.5)';
        ctx.lineWidth = isMajor ? 4.2 : 2.6;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
        ctx.lineTo(cx + Math.cos(ang) * (r - 2), cy + Math.sin(ang) * (r - 2));
        ctx.stroke();

        if (isMajor) {
          const lr = r - 40;
          ctx.fillStyle = kt <= 50 ? '#ff6ec0' : kt >= 250 ? '#ffd166' : '#c8f6ff';
          ctx.fillText(String(kt), cx + Math.cos(ang) * lr, cy + Math.sin(ang) * lr, 41);
        }
      }

      // Keep the units in the clear sector below the hub. At 720p
      // this entire face occupies only about 70 vertical pixels.
      ctx.fillStyle = '#70faff';
      ctx.font = 'bold 31px monospace';
      ctx.fillText('IAS', cx, cy + 33);
      ctx.fillStyle = '#ffdf88';
      ctx.fillText('KT', cx, cy + 77);
    } else {
      // Right Dual Dial: Outer = Vertical Energy Rate dE/dt (-30..+30 m/s, 0 at 12 o'clock)
      // Inner arc = Protected seat load (±16g)
      drawArc(-130, -18, r - 8, 6.5, 'rgba(255, 62, 165, 0.65)'); // Energy bleed
      drawArc(-18, 18, r - 8, 6.5, 'rgba(0, 245, 255, 0.72)'); // Neutral laminar
      drawArc(18, 130, r - 8, 6.5, 'rgba(255, 209, 102, 0.88)'); // Dynamic soar harvest

      // Use the same signed sweep and warning limits as the live seat needle.
      drawArc(-130, seatDialDegrees(-2.6), r - 63, 6, '#ff5890');
      drawArc(seatDialDegrees(-2.6), seatDialDegrees(3.2), r - 63, 6, '#54ffeb');
      drawArc(seatDialDegrees(3.2), seatDialDegrees(7.5), r - 63, 6, '#ffcf65');
      drawArc(seatDialDegrees(7.5), 130, r - 63, 6, '#ff5890');
      for (const gTick of [-16, -12, -8, -4, 0, 1, 4, 8, 12, 16]) {
        const gDeg = seatDialDegrees(gTick);
        const gAng = -Math.PI * 0.5 + (gDeg * Math.PI) / 180;
        ctx.strokeStyle = gTick === 1 ? '#00f5ff' : '#ffffff';
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(gAng) * (r - 69), cy + Math.sin(gAng) * (r - 69));
        ctx.lineTo(cx + Math.cos(gAng) * (r - 57), cy + Math.sin(gAng) * (r - 57));
        ctx.stroke();
      }

      ctx.font = 'bold 26px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let er = -30; er <= 30; er += 5) {
        const deg = (er / 30) * 130;
        const ang = -Math.PI * 0.5 + (deg * Math.PI) / 180;
        const isMajor = er % 10 === 0;
        const inner = isMajor ? r - 21 : r - 13;
        ctx.strokeStyle = isMajor ? '#ffe9a8' : 'rgba(180, 225, 255, 0.45)';
        ctx.lineWidth = isMajor ? 4.2 : 2.6;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
        ctx.lineTo(cx + Math.cos(ang) * (r - 2), cy + Math.sin(ang) * (r - 2));
        ctx.stroke();

        if (isMajor) {
          const lr = r - 35;
          ctx.fillStyle = er > 0 ? '#ffd166' : er < 0 ? '#ff6ec0' : '#00f5ff';
          const label = er > 0 ? `+${er}` : String(er);
          ctx.fillText(label, cx + Math.cos(ang) * lr, cy + Math.sin(ang) * lr, 36);
        }
      }

      ctx.fillStyle = '#ffd166';
      ctx.font = 'bold 28px monospace';
      ctx.fillText('E m/s', cx, cy + 39, 72);
      ctx.fillStyle = '#70faff';
      ctx.fillText('±16g', cx, cy + 81);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Helper: creates a rectangular glowing highlight bezel frame (4 slim bars) for CRT/panel tutorial pulses.
 */
function makeRectFocusBezel(w: number, h: number, thickness: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const top = new THREE.Mesh(new THREE.BoxGeometry(w + thickness * 2, thickness, thickness), mat);
  top.position.y = h * 0.5 + thickness * 0.5;
  const bot = top.clone();
  bot.position.y = -(h * 0.5 + thickness * 0.5);
  const left = new THREE.Mesh(new THREE.BoxGeometry(thickness, h, thickness), mat);
  left.position.x = -(w * 0.5 + thickness * 0.5);
  const right = left.clone();
  right.position.x = w * 0.5 + thickness * 0.5;
  g.add(top, bot, left, right);
  return g;
}

/**
 * Builds 3 unique, physically grounded 1979 alien-disco cockpits around the shared
 * EmbodiedPilotRig (single consistent pilot gloves/forearms with beat-synced LED knuckles
 * and red-LED wristwatch).
 * All controls and hands are framed cleanly in the lower third so the forward flight-path
 * marker is NEVER occluded.
 */
export function buildCockpitForTier(tier: CraftTierId): ActiveCockpit {
  const root = new THREE.Group();
  const crt = new CockpitCrtDisplay();
  const pilotRig = new EmbodiedPilotRig();
  root.add(pilotRig.group);

  // Cached procedural PBR material maps (brushed aluminum, stitched leather, walnut veneer, knurled grip)
  const pbr = getCockpitPbrMaps();

  // Dynamic world-bounce interior lighting (sweeping local sunlight + climate sky/ground hemisphere bounce)
  const lighting = createDynamicCockpitLighting(root, tier);

  // True 3D curved acrylic canopy dome wrapping upper/left/right peripherals with live weather shader
  const canopyGlass = createCanopyGlass(tier);
  root.add(canopyGlass.mesh);

  // Sculpted peripheral cockpit hardware: angled side consoles with walnut inlays & stencil legends,
  // hinged translucent red master-arm guard, braided cable looms, unified mitered canopy bow & curved
  // A-pillars with rubber gaskets, live optical rear-view mirror & open-front Whiskey Compass!
  const peripherals = createPeripheralCockpitHardware(root, tier, pbr);

  // Tier-specific physical exterior wings / saucer-rim stubs visible on Z/M glance & free-look!
  const exteriorWings = createExteriorWings(root, tier, pbr);

  // Common sculpted 1979 CRT binnacle placed cleanly in lower-center dash (zero reticle occlusion)
  const crtGroup = new THREE.Group();
  const crtBezelMat = new THREE.MeshStandardMaterial({
    color: 0x1e1a30,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0038,
    metalness: 0.66,
    roughness: 0.4,
    envMapIntensity: 0.54,
  });
  const crtHoodMat = new THREE.MeshStandardMaterial({
    color: 0x221d32,
    map: pbr.stitchedLeather.map,
    roughnessMap: pbr.stitchedLeather.roughnessMap,
    bumpMap: pbr.stitchedLeather.bumpMap,
    bumpScale: 0.0055,
    metalness: 0.12,
    roughness: 0.78,
    envMapIntensity: 0.34,
  });
  const crtTrimMat = new THREE.MeshStandardMaterial({
    color: 0xa4aebc,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0024,
    metalness: 0.78,
    roughness: 0.32,
    envMapIntensity: 0.58,
  });
  const crtSocketMat = new THREE.MeshStandardMaterial({
    color: 0x0b0d14,
    metalness: 0.4,
    roughness: 0.6,
  });

  const crtBezel = new THREE.Mesh(new THREE.BoxGeometry(0.356, 0.228, 0.044), crtBezelMat);
  crtBezel.castShadow = true;
  crtBezel.receiveShadow = true;
  // The hood shields the phosphor screen from the additive cabin beam.
  // Composite after the shafts, retaining the depth test for hands and bezel.
  const crtScreenMat = new THREE.MeshBasicMaterial({ map: crt.texture, transparent: true });
  const crtScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.341, 0.211), crtScreenMat);
  crtScreen.position.z = 0.024;
  crtScreen.renderOrder = 20;

  // Anti-glare angled padded leather CRT hood brow + rolled stitched-leather brow lip + side flanges
  const crtHood = new THREE.Mesh(new THREE.BoxGeometry(0.362, 0.012, 0.072), crtHoodMat);
  crtHood.position.set(0, 0.116, 0.024);
  crtHood.rotation.x = 0.12;
  crtHood.castShadow = true;
  crtHood.receiveShadow = true;

  const crtBrowLipGeo = new THREE.CapsuleGeometry(0.0085, 0.352, 6, 12);
  crtBrowLipGeo.rotateZ(Math.PI * 0.5);
  const crtBrowLip = new THREE.Mesh(crtBrowLipGeo, crtHoodMat);
  crtBrowLip.position.set(0, 0.114, 0.058);
  crtBrowLip.castShadow = true;
  crtBrowLip.receiveShadow = true;

  const crtLipBot = new THREE.Mesh(new THREE.BoxGeometry(0.356, 0.008, 0.014), crtTrimMat);
  crtLipBot.position.set(0, -0.114, 0.022);
  crtLipBot.receiveShadow = true;
  const crtSideGeo = new THREE.BoxGeometry(0.007, 0.226, 0.014);
  const crtSideL = new THREE.Mesh(crtSideGeo, crtTrimMat);
  crtSideL.position.set(-0.178, 0, 0.022);
  const crtSideR = new THREE.Mesh(crtSideGeo, crtTrimMat);
  crtSideR.position.set(0.178, 0, 0.022);

  // 4 recessed socket-head Allen bolts framing the CRT bezel corners
  for (const bx of [-0.168, 0.168]) {
    for (const by of [-0.105, 0.105]) {
      const bolt = makeAllenBoltMesh(crtTrimMat, crtSocketMat, 0.9);
      bolt.rotation.x = Math.PI * 0.5;
      bolt.position.set(bx, by, 0.023);
      crtGroup.add(bolt);
    }
  }

  crtGroup.add(crtBezel, crtScreen, crtHood, crtBrowLip, crtLipBot, crtSideL, crtSideR);
  // Bring the tube 9 cm toward the seat and rake it toward the eye.
  // Hold the brow below the slip indicator and the lip above the deck.
  crtGroup.position.set(0, -0.264, -0.59);
  crtGroup.rotation.x = -0.43;
  root.add(crtGroup);

  // Common Retro-1979 Gravitometer Plumb-Bob Dome + GND EFF / TERRAIN Micro-Lamp on left CRT glare-shield brow
  const gravitometer = createGravitometerBrowCluster(root, pbr);

  // Common Physical Recessed 10-Lamp Master Caution & Warning Annunciator Panel (CWP) on upper-left & upper-right brow
  const masterWarningPanel = createMasterWarningPanel(root, tier, pbr);

  const shared: SharedCockpitSystems = {
    gravitometer,
    masterWarningPanel,
    lighting,
    canopyGlass,
    peripherals,
    exteriorWings,
    pbr,
  };

  const cockpit = tier === 'velvet_saucer' ? buildVelvetSaucerCockpit(root, crt, crtGroup, pilotRig, shared)
    : tier === 'stardust' ? buildStardustCockpit(root, crt, crtGroup, pilotRig, shared)
    : buildSolDrifterCockpit(root, crt, crtGroup, pilotRig, shared);
  // The brushed panel texture encodes the measured satin roughness
  // (~0.41). Multiplying by another 0.32 polished it to a mirror and
  // flooded the starboard yoke and VHF panel with desert sunlight.
  root.traverse(part => {
    if (part instanceof THREE.Mesh && part.material instanceof THREE.MeshStandardMaterial &&
        (part.material.roughnessMap === pbr.brushedAluminum.roughnessMap ||
         part.material.roughnessMap === pbr.wingLivery.roughnessMap ||
         part.material.roughnessMap === pbr.stitchedLeather.roughnessMap ||
         part.material.roughnessMap === pbr.silverLameFabric.roughnessMap)) {
      part.material.roughness = 1;
    }
  });
  return cockpit;
}

/**
 * TIER 1 — MK-I "Sol-Drifter"
 * - Ron Cobb (Alien 1979) contoured beveled coaming, rolled stitched-leather brow lip, oiled walnut inlay
 * - Twin deep-hooded brushed-aluminum analog dials with recessed Allen bolts (Airspeed + Energy/G-Load)
 * - Spinning physical Pitch-Trim Wheel + stenciled PITCH TRIM placard & illuminated trim index
 * - Glowing Slip/Skid neon ball tube tucked beneath the CRT (offset by beta)
 * - Left sliding throttle quadrant with 8 illuminated Throttle Detent LEDs + articulated flap lever
 * - Contoured brushed-satin ram-horn yoke with visible red/gold thumb trigger depressing on fireHeld
 * - Dual SAS / GOVERNOR annunciator lamps + live SAS authority needle
 */
function buildSolDrifterCockpit(
  root: THREE.Group,
  crt: CockpitCrtDisplay,
  crtGroup: THREE.Group,
  pilotRig: EmbodiedPilotRig,
  shared: SharedCockpitSystems
): ActiveCockpit {
  const { pbr } = shared;

  const hullMat = new THREE.MeshStandardMaterial({
    color: 0x252236,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0048,
    metalness: 0.62,
    roughness: 0.44,
    envMapIntensity: 0.54,
  });
  const leatherDashMat = new THREE.MeshStandardMaterial({
    color: 0x252132,
    map: pbr.stitchedLeather.map,
    roughnessMap: pbr.stitchedLeather.roughnessMap,
    bumpMap: pbr.stitchedLeather.bumpMap,
    bumpScale: 0.0064,
    metalness: 0.12,
    roughness: 0.78,
    envMapIntensity: 0.34,
  });
  const darkRecessMat = new THREE.MeshStandardMaterial({
    color: 0x0d0b16,
    metalness: 0.46,
    roughness: 0.58,
    envMapIntensity: 0.4,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xaab4c2,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0024,
    metalness: 0.78,
    roughness: 0.32,
    envMapIntensity: 0.6,
  });
  const goldTrimMat = new THREE.MeshStandardMaterial({
    color: 0xc29c4c,
    metalness: 0.78,
    roughness: 0.32,
    envMapIntensity: 0.58,
  });
  const woodTrimMat = new THREE.MeshStandardMaterial({
    color: 0x824c2a,
    map: pbr.walnutVeneer.map,
    roughnessMap: pbr.walnutVeneer.roughnessMap,
    bumpMap: pbr.walnutVeneer.bumpMap,
    bumpScale: 0.0038,
    metalness: 0.12,
    roughness: 0.46,
    envMapIntensity: 0.42,
  });
  const gripWrapMat = new THREE.MeshStandardMaterial({
    color: 0x232030,
    map: pbr.knurledGrip.map,
    roughnessMap: pbr.knurledGrip.roughnessMap,
    bumpMap: pbr.knurledGrip.bumpMap,
    bumpScale: 0.0065,
    metalness: 0.24,
    roughness: 0.74,
    envMapIntensity: 0.38,
  });

  // --- Sculpted Contoured Beveled Glare-Shield Coaming + Rolled Stitched-Leather Brow Lip ---
  // Strictly seated below CRT bottom lip (top <= -0.37) so 100% of the CRT remains unobstructed!
  // Continue the non-reflective glare shield under the instruments. The
  // exposed deck beside the starboard yoke catches low, grazing sunlight.
  const dashBase = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.236, 0.44), leatherDashMat);
  dashBase.position.set(0, -0.498, -0.68); // Top = -0.380 <= -0.37!
  dashBase.receiveShadow = true;
  root.add(dashBase);

  // Contoured beveled glare-shield slab (ExtrudeGeometry cross-section replacing raw sharp box!)
  const coamShape = new THREE.Shape();
  coamShape.moveTo(-0.56, -0.01);
  coamShape.lineTo(0.56, -0.01);
  coamShape.quadraticCurveTo(0.58, 0.008, 0.52, 0.012);
  coamShape.lineTo(-0.52, 0.012);
  coamShape.quadraticCurveTo(-0.58, 0.008, -0.56, -0.01);
  const coamGeo = new THREE.ExtrudeGeometry(coamShape, {
    depth: 0.175,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.006,
    bevelSegments: 3,
  });
  coamGeo.center();
  const glareshield = new THREE.Mesh(coamGeo, leatherDashMat);
  glareshield.position.set(0, -0.384, -0.59); // Top = -0.372 <= -0.37!
  glareshield.receiveShadow = true;
  root.add(glareshield);

  // Continuous raised stitched rolled-leather brow lip curving cleanly across the glare-shield edge
  const browLipCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.57, -0.376, -0.525),
    new THREE.Vector3(-0.32, -0.372, -0.502),
    new THREE.Vector3(0, -0.371, -0.496),
    new THREE.Vector3(0.32, -0.372, -0.502),
    new THREE.Vector3(0.57, -0.376, -0.525),
  ]);
  const rolledBrowLip = new THREE.Mesh(
    new THREE.TubeGeometry(browLipCurve, 28, 0.0125, 10, false),
    leatherDashMat
  );
  rolledBrowLip.castShadow = true;
  rolledBrowLip.receiveShadow = true;
  root.add(rolledBrowLip);

  // Warm oiled walnut wood-grain fascia trim + satin brushed aluminum edge bead
  const trimBar = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.018, 0.036), woodTrimMat);
  trimBar.position.set(0, -0.384, -0.515);
  trimBar.receiveShadow = true;
  root.add(trimBar);

  const chromeStrip = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.005, 0.011), chromeMat);
  chromeStrip.position.set(0, -0.374, -0.498);
  chromeStrip.receiveShadow = true;
  root.add(chromeStrip);

  // Riveted 1979 Aerospace Data Placard (SERIAL 79-01 / VNE 280 KT / WARN: BOUNDARY LAYER) on outer right sill
  const dataPlateGroup = new THREE.Group();
  dataPlateGroup.position.set(0.415, -0.369, -0.548);
  dataPlateGroup.rotation.set(-1.32, -0.18, 0);
  const dataPlateBack = new THREE.Mesh(new THREE.BoxGeometry(0.118, 0.038, 0.003), darkRecessMat);
  const dataPlateFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.114, 0.035),
    new THREE.MeshStandardMaterial({
      map: pbr.dashDataPlate,
      metalness: 0.34,
      roughness: 0.54,
      envMapIntensity: 0.4,
    })
  );
  dataPlateFace.position.z = 0.0018;
  dataPlateFace.receiveShadow = true;
  dataPlateGroup.add(dataPlateBack, dataPlateFace);
  root.add(dataPlateGroup);

  // --- Twin Deep-Hooded Brushed-Aluminum Analog Dials flanking the CRT with Recessed Allen Bolts ---
  const dialBezelGeo = new THREE.TorusGeometry(0.072, 0.0095, 10, 28);
  const dialInnerRingGeo = new THREE.TorusGeometry(0.064, 0.0035, 8, 24);
  const dialCaseGeo = new THREE.CylinderGeometry(0.075, 0.079, 0.038, 24);
  dialCaseGeo.rotateX(Math.PI * 0.5);
  // Deep protective anti-glare upper aluminum sun-hood cowl wrapping top 210° of each gauge!
  const dialHoodGeo = new THREE.CylinderGeometry(
    0.0765,
    0.074,
    0.032,
    20,
    1,
    true,
    -Math.PI * 0.58,
    Math.PI * 1.16
  );
  dialHoodGeo.rotateX(Math.PI * 0.5);
  dialHoodGeo.rotateZ(Math.PI);
  const dialFaceGeo = new THREE.CircleGeometry(0.066, 28);
  const dialHubGeo = new THREE.CylinderGeometry(0.0085, 0.0095, 0.01, 12);
  dialHubGeo.rotateX(Math.PI * 0.5);
  const dialHoodMat = new THREE.MeshStandardMaterial({
    color: 0x1b1f2c,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.003,
    metalness: 0.64,
    roughness: 0.44,
    envMapIntensity: 0.48,
    side: THREE.DoubleSide,
  });

  const buildAnalogDial = (
    x: number,
    y: number,
    z: number,
    rotY: number,
    kind: 'ias' | 'energy'
  ) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.set(-0.24, rotY, 0);

    const casing = new THREE.Mesh(dialCaseGeo, darkRecessMat);
    casing.position.z = -0.016;
    casing.castShadow = true;
    casing.receiveShadow = true;
    const bezel = new THREE.Mesh(dialBezelGeo, chromeMat);
    bezel.position.z = 0.005;
    bezel.castShadow = true;
    bezel.receiveShadow = true;
    const innerRing = new THREE.Mesh(dialInnerRingGeo, goldTrimMat);
    innerRing.position.z = 0.006;

    const hood = new THREE.Mesh(dialHoodGeo, dialHoodMat);
    hood.position.z = 0.016;
    hood.castShadow = true;
    hood.receiveShadow = true;

    // 4 recessed Allen flange bolts at 45° corners around the gauge mounting plate
    for (const a of [0.78, 2.36, -0.78, -2.36]) {
      const bolt = makeAllenBoltMesh(chromeMat, darkRecessMat, 0.85);
      bolt.rotation.x = Math.PI * 0.5;
      bolt.position.set(Math.cos(a) * 0.075, Math.sin(a) * 0.075, 0.005);
      g.add(bolt);
    }

    const faceTex = createAnalogDialTexture(kind);
    const face = new THREE.Mesh(
      dialFaceGeo,
      new THREE.MeshBasicMaterial({ map: faceTex, toneMapped: false })
    );
    // Leave 1.5 mm between the printed scale and the case cap. A
    // coplanar front cap occludes alternating sectors as the head moves.
    face.position.z = casing.position.z + dialCaseGeo.parameters.height / 2 + 0.0015;

    const hub = new THREE.Mesh(dialHubGeo, chromeMat);
    hub.position.z = 0.011;

    g.add(casing, bezel, innerRing, hood, face, hub);

    // Primary animated glowing needle (pivots around Z at origin; points +Y at 12 o'clock)
    const primaryNeedleMat = new THREE.MeshStandardMaterial({
      color: kind === 'ias' ? 0x00d8ec : 0xf0be4d,
      emissive: kind === 'ias' ? 0x00d8ec : 0xf0be4d,
      emissiveIntensity: 1.05,
      roughness: 0.28,
    });
    const primaryPivot = new THREE.Group();
    primaryPivot.position.z = 0.009;
    const primaryBlade = new THREE.Mesh(
      new THREE.BoxGeometry(0.0046, 0.056, 0.0025),
      primaryNeedleMat
    );
    primaryBlade.position.y = 0.023;
    primaryPivot.add(primaryBlade);
    g.add(primaryPivot);

    // Secondary shorter G-Load needle for the right Energy/G-load dial
    let secondaryPivot: THREE.Group | undefined;
    let secondaryNeedleMat: THREE.MeshStandardMaterial | undefined;
    if (kind === 'energy') {
      secondaryNeedleMat = new THREE.MeshStandardMaterial({
        color: 0x00d8ec,
        emissive: 0x00d8ec,
        emissiveIntensity: 0.95,
        roughness: 0.28,
      });
      secondaryPivot = new THREE.Group();
      secondaryPivot.position.z = 0.012;
      const secBlade = new THREE.Mesh(
        new THREE.BoxGeometry(0.0038, 0.031, 0.0022),
        secondaryNeedleMat
      );
      secBlade.position.y = 0.012;
      secondaryPivot.add(secBlade);
      g.add(secondaryPivot);
    }

    root.add(g);
    return { group: g, primaryPivot, primaryNeedleMat, secondaryPivot, secondaryNeedleMat };
  };

  // Raised slightly and tucked crisply beside the CRT hood so BOTH dials stay 100% unobstructed above the yoke!
  const iasDial = buildAnalogDial(-0.286, -0.184, -0.675, 0.22, 'ias');
  const energyDial = buildAnalogDial(0.286, -0.184, -0.675, -0.22, 'energy');

  // --- Glowing Slip / Skid Neon Ball Tube + Twin Rudder Bars mounted on CRT Glare-Shield Brow (always visible!) ---
  const slipGroup = new THREE.Group();
  slipGroup.position.set(-0.042, -0.138, -0.662);
  slipGroup.rotation.x = -0.18;
  slipGroup.scale.setScalar(0.86);

  const slipBack = new THREE.Mesh(new THREE.BoxGeometry(0.184, 0.032, 0.024), darkRecessMat);
  slipBack.position.z = -0.008;
  const slipTubeMat = new THREE.MeshStandardMaterial({
    color: 0x16243a,
    metalness: 0.3,
    roughness: 0.14,
    transparent: true,
    opacity: 0.42,
  });
  const slipTube = new THREE.Mesh(
    new THREE.CylinderGeometry(0.014, 0.014, 0.168, 12),
    slipTubeMat
  );
  slipTube.rotation.z = Math.PI * 0.5;
  slipTube.position.z = 0.006;

  const endCapGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.014, 12);
  endCapGeo.rotateZ(Math.PI * 0.5);
  const capL = new THREE.Mesh(endCapGeo, chromeMat);
  capL.position.set(-0.088, 0, 0.006);
  const capR = new THREE.Mesh(endCapGeo, chromeMat);
  capR.position.set(0.088, 0, 0.006);

  // Two crisp center cage wires flanking coordinated zero-slip center
  const cageRingGeo = new THREE.TorusGeometry(0.0155, 0.0018, 6, 14);
  cageRingGeo.rotateY(Math.PI * 0.5);
  const cageL = new THREE.Mesh(cageRingGeo, chromeMat);
  cageL.position.set(-0.0145, 0, 0.006);
  const cageR = new THREE.Mesh(cageRingGeo, chromeMat);
  cageR.position.set(0.0145, 0, 0.006);

  const slipBallMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.85,
    roughness: 0.18,
  });
  const slipBall = new THREE.Mesh(new THREE.SphereGeometry(0.0108, 12, 10), slipBallMat);
  slipBall.position.set(0, 0, 0.006);

  // Twin chrome rudder-pedal linkage slides flanking the slip tube (respond immediately to Q/E yaw!)
  const pedalBarGeo = new THREE.BoxGeometry(0.028, 0.008, 0.016);
  const pedalBarL = new THREE.Mesh(pedalBarGeo, chromeMat);
  pedalBarL.position.set(-0.064, -0.022, 0.004);
  const pedalBarR = new THREE.Mesh(pedalBarGeo, chromeMat);
  pedalBarR.position.set(0.064, -0.022, 0.004);

  slipGroup.add(slipBack, slipTube, capL, capR, cageL, cageR, slipBall, pedalBarL, pedalBarR);
  root.add(slipGroup);

  // --- Left Sliding Throttle Quadrant + 8 Illuminated Throttle Detent LEDs ---
  const throttleConsole = new THREE.Group();
  throttleConsole.position.set(-0.326, -0.312, -0.455);
  root.add(throttleConsole);

  const throttleTrack = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.044, 0.255), hullMat);
  throttleTrack.receiveShadow = true;
  const throttleSlot = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.012, 0.218), darkRecessMat);
  throttleSlot.position.set(0, 0.021, 0);
  throttleSlot.receiveShadow = true;
  const throttleRailL = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.009, 0.228), chromeMat);
  throttleRailL.position.set(-0.022, 0.024, 0);
  throttleRailL.receiveShadow = true;
  const throttleRailR = throttleRailL.clone();
  throttleRailR.position.x = 0.022;
  throttleConsole.add(throttleTrack, throttleSlot, throttleRailL, throttleRailR);

  // 8 Throttle Detent LEDs along the outboard rim of the throttle slot
  const detentLedGeo = new THREE.BoxGeometry(0.011, 0.0055, 0.012);
  const detentMats: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 8; i++) {
    const isOverdrive = i >= 6;
    const mat = new THREE.MeshStandardMaterial({
      color: isOverdrive ? 0xf0be4d : 0x00d8ec,
      emissive: isOverdrive ? 0xf0be4d : 0x00d8ec,
      emissiveIntensity: 0.1,
      roughness: 0.28,
    });
    const led = new THREE.Mesh(detentLedGeo, mat);
    // i=0 at aft idle (+0.088), i=7 at full forward mil/overdrive (-0.088)
    led.position.set(-0.036, 0.024, 0.088 - i * 0.025);
    throttleConsole.add(led);
    detentMats.push(mat);
  }

  // Contoured Throttle Handle + hinged Flap-Snap / Air-Brake trigger lever
  const throttleHandle = new THREE.Group();
  throttleHandle.position.set(-0.326, -0.252, -0.455);
  const tStem = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.068, 0.022), chromeMat);
  tStem.position.y = -0.022;
  tStem.castShadow = true;
  const tGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.094, 12), gripWrapMat);
  tGrip.rotation.z = Math.PI * 0.5;
  tGrip.position.y = 0.013;
  tGrip.castShadow = true;
  tGrip.receiveShadow = true;
  const tCapGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.008, 12);
  tCapGeo.rotateZ(Math.PI * 0.5);
  const tCapL = new THREE.Mesh(tCapGeo, chromeMat);
  tCapL.position.set(-0.048, 0.013, 0);
  const tCapR = new THREE.Mesh(tCapGeo, chromeMat);
  tCapR.position.set(0.048, 0.013, 0);
  const tStripMat = new THREE.MeshStandardMaterial({
    color: 0xf0be4d,
    emissive: 0xf0be4d,
    emissiveIntensity: 0.72,
    roughness: 0.28,
  });
  const tStrip = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.008, 0.01), tStripMat);
  tStrip.position.set(0, 0.026, -0.012);

  // Articulated front flap/signature paddle lever
  const flapPaddle = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.012, 0.02), chromeMat);
  flapPaddle.position.set(0, 0.006, -0.024);
  flapPaddle.castShadow = true;
  throttleHandle.add(tStem, tGrip, tCapL, tCapR, tStrip, flapPaddle);
  root.add(throttleHandle);

  // --- Spinning Physical Pitch-Trim Wheel + Stenciled PITCH TRIM Placard (inboard of throttle, clear of CRT) ---
  const trimConsole = new THREE.Group();
  trimConsole.position.set(-0.228, -0.302, -0.462);
  root.add(trimConsole);

  const trimHousing = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.064, 0.145), hullMat);
  trimHousing.position.y = -0.012;
  trimHousing.receiveShadow = true;
  const trimShroudL = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.036, 0.132), chromeMat);
  trimShroudL.position.set(-0.018, 0.018, 0);
  const trimShroudR = trimShroudL.clone();
  trimShroudR.position.x = 0.018;
  trimConsole.add(trimHousing, trimShroudL, trimShroudR);

  // Rotating physical knurled pitch-trim wheel (rotates around X with trimWheelAngle!)
  const trimWheelGroup = new THREE.Group();
  trimWheelGroup.position.set(0, 0.014, 0);
  const wheelDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(0.054, 0.054, 0.024, 24),
    gripWrapMat
  );
  wheelDisc.rotation.z = Math.PI * 0.5;
  wheelDisc.castShadow = true;
  wheelDisc.receiveShadow = true;
  trimWheelGroup.add(wheelDisc);

  const wheelHubRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.038, 0.003, 6, 20),
    chromeMat
  );
  wheelHubRing.rotation.y = Math.PI * 0.5;
  wheelHubRing.position.x = 0.0125;
  trimWheelGroup.add(wheelHubRing);

  // 12 physical radial traction lugs + alternating gold/cyan rim index ticks (disciplined below bloom threshold!)
  const lugGeo = new THREE.BoxGeometry(0.026, 0.007, 0.009);
  const tickMatGold = new THREE.MeshStandardMaterial({
    color: 0xd9a032,
    emissive: 0xd9a032,
    emissiveIntensity: 0.36,
    roughness: 0.36,
    envMapIntensity: 0.35,
  });
  const tickMatCyan = new THREE.MeshStandardMaterial({
    color: 0x00b8cc,
    emissive: 0x00b8cc,
    emissiveIntensity: 0.34,
    roughness: 0.36,
    envMapIntensity: 0.35,
  });
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2;
    const mat = i % 3 === 0 ? tickMatGold : i % 3 === 1 ? chromeMat : tickMatCyan;
    const lug = new THREE.Mesh(lugGeo, mat);
    lug.position.set(0, Math.cos(ang) * 0.055, Math.sin(ang) * 0.055);
    lug.rotation.x = ang;
    trimWheelGroup.add(lug);
  }
  trimConsole.add(trimWheelGroup);

  // Stenciled PITCH TRIM placard (NOSE DN / PITCH TRIM / NOSE UP) + live Trim Position Pointer
  const trimScalePlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.034, 0.008, 0.118),
    darkRecessMat
  );
  trimScalePlate.position.set(0.036, 0.034, 0);
  trimScalePlate.receiveShadow = true;
  const trimPlacardPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(0.032, 0.112),
    new THREE.MeshStandardMaterial({
      map: pbr.pitchTrimPlacard,
      metalness: 0.24,
      roughness: 0.58,
      envMapIntensity: 0.36,
    })
  );
  trimPlacardPlane.rotation.x = -Math.PI * 0.5;
  trimPlacardPlane.position.set(0.036, 0.0384, 0);
  trimPlacardPlane.receiveShadow = true;

  const trimNeutralTick = new THREE.Mesh(
    new THREE.BoxGeometry(0.014, 0.005, 0.004),
    tickMatCyan
  );
  trimNeutralTick.position.set(0.024, 0.038, 0);

  const trimPointerMat = new THREE.MeshStandardMaterial({
    color: 0xe6ad3e,
    emissive: 0xe6ad3e,
    emissiveIntensity: 0.44,
    roughness: 0.34,
  });
  const trimPointer = new THREE.Mesh(
    new THREE.BoxGeometry(0.016, 0.01, 0.012),
    trimPointerMat
  );
  trimPointer.position.set(0.025, 0.041, 0);
  trimConsole.add(trimScalePlate, trimPlacardPlane, trimNeutralTick, trimPointer);

  // --- Right-Side Contoured Brushed-Satin Aluminum Control Yoke + Red/Gold Thumb Trigger ---
  // Disciplined roughness >= 0.34 & envMapIntensity <= 0.56 -> zero white specular bloom blowout!
  const yokeSatinAlumMat = new THREE.MeshStandardMaterial({
    color: 0xa2acb8,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0032,
    metalness: 0.72,
    roughness: 0.36,
    envMapIntensity: 0.54,
  });

  const yokePivot = new THREE.Group();
  yokePivot.position.set(0.305, -0.492, -0.445);
  root.add(yokePivot);

  const yokeBoot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.026, 0.036, 0.05, 12),
    gripWrapMat
  );
  yokeBoot.position.y = 0.025;
  yokeBoot.receiveShadow = true;
  const yokeStem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.017, 0.021, 0.22, 12),
    yokeSatinAlumMat
  );
  yokeStem.position.set(0, 0.115, 0);
  yokeStem.castShadow = true;
  yokeStem.receiveShadow = true;
  yokePivot.add(yokeBoot, yokeStem);

  const yokeWheelGroup = new THREE.Group();
  yokeWheelGroup.position.set(0, 0.222, 0.02);
  yokePivot.add(yokeWheelGroup);

  // Sculpted yoke crossbar + brushed satin aluminum collar elbows
  const crossbar = new THREE.Mesh(new THREE.BoxGeometry(0.188, 0.024, 0.024), yokeSatinAlumMat);
  crossbar.castShadow = true;
  crossbar.receiveShadow = true;
  yokeWheelGroup.add(crossbar);

  const hornLowerGeo = new THREE.CylinderGeometry(0.0155, 0.0175, 0.064, 12);
  const hornUpperGeo = new THREE.CylinderGeometry(0.0135, 0.016, 0.056, 12);
  const hornRingGeo = new THREE.TorusGeometry(0.0165, 0.0026, 6, 14);
  hornRingGeo.rotateX(Math.PI * 0.5);

  for (const s of [-1, 1]) {
    const hornGroup = new THREE.Group();
    hornGroup.position.set(s * 0.09, 0.006, 0);
    hornGroup.rotation.z = -s * 0.14;

    const lowerGrip = new THREE.Mesh(hornLowerGeo, gripWrapMat);
    lowerGrip.position.y = 0.028;
    lowerGrip.castShadow = true;
    const midCollar = new THREE.Mesh(hornRingGeo, yokeSatinAlumMat);
    midCollar.position.y = 0.056;
    const upperGrip = new THREE.Mesh(hornUpperGeo, gripWrapMat);
    upperGrip.position.set(-s * 0.007, 0.082, -0.004);
    upperGrip.rotation.z = s * 0.22;
    upperGrip.castShadow = true;
    const tipCap = new THREE.Mesh(
      new THREE.SphereGeometry(0.0138, 10, 8),
      yokeSatinAlumMat
    );
    tipCap.position.set(-s * 0.013, 0.109, -0.004);
    if (s < 0) {
      // A shorter inboard horn clears the −30 graduation at full
      // forward travel. The outboard hand, trigger and throw stay fixed.
      upperGrip.scale.y = 0.68;
      upperGrip.position.set(0.005, 0.073, -0.004);
      tipCap.position.set(0.009, 0.091, -0.004);
    }
    hornGroup.add(lowerGrip, midCollar, upperGrip, tipCap);
    yokeWheelGroup.add(hornGroup);
  }

  // Center brushed-satin yoke hub + disciplined sub-bloom flow emblem
  const hubCasing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.028, 0.03, 0.028, 16),
    yokeSatinAlumMat
  );
  hubCasing.rotation.x = Math.PI * 0.5;
  hubCasing.castShadow = true;
  const hubLedMat = new THREE.MeshStandardMaterial({
    color: 0x00cce0,
    emissive: 0x00cce0,
    emissiveIntensity: 0.54,
    roughness: 0.32,
    envMapIntensity: 0.4,
  });
  const hubLed = new THREE.Mesh(
    new THREE.CylinderGeometry(0.018, 0.018, 0.031, 14),
    hubLedMat
  );
  hubLed.rotation.x = Math.PI * 0.5;
  yokeWheelGroup.add(hubCasing, hubLed);

  // Visible Red/Gold Thumb Trigger mounted on inboard shoulder of right yoke horn!
  const triggerPod = new THREE.Group();
  triggerPod.position.set(0.082, 0.104, 0.012);
  triggerPod.rotation.set(0.12, -0.28, -0.18);

  const triggerCollarGeo = new THREE.CylinderGeometry(0.0138, 0.0155, 0.014, 14);
  triggerCollarGeo.rotateX(Math.PI * 0.5);
  const triggerCollar = new THREE.Mesh(triggerCollarGeo, goldTrimMat);

  const triggerBtnMat = new THREE.MeshStandardMaterial({
    color: 0xff3b58,
    emissive: 0xff2a48,
    emissiveIntensity: 0.92,
    metalness: 0.35,
    roughness: 0.24,
  });
  const triggerBtnGeo = new THREE.CylinderGeometry(0.0102, 0.0108, 0.016, 14);
  triggerBtnGeo.rotateX(Math.PI * 0.5);
  const triggerBtn = new THREE.Mesh(triggerBtnGeo, triggerBtnMat);
  triggerBtn.position.z = 0.008;

  const triggerGoldRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.0104, 0.0018, 6, 14),
    goldTrimMat
  );
  triggerGoldRim.position.z = 0.0082;
  triggerBtn.add(triggerGoldRim);
  triggerPod.add(triggerCollar, triggerBtn);
  yokeWheelGroup.add(triggerPod);

  // --- Dual SAS / GOVERNOR Annunciator Cluster (mounted neatly on upper-right CRT brow, clear of both CRT & dial!) ---
  const annuncGroup = new THREE.Group();
  annuncGroup.position.set(0.118, -0.138, -0.662);
  annuncGroup.rotation.set(-0.18, -0.06, 0);
  root.add(annuncGroup);

  const annuncPanel = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.036, 0.016), darkRecessMat);
  const annuncBezel = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.042, 0.01), chromeMat);
  annuncBezel.position.z = -0.004;
  annuncGroup.add(annuncBezel, annuncPanel);

  // GOV Jewel Lamp (left slot)
  const govLampMat = new THREE.MeshStandardMaterial({
    color: 0xffd166,
    emissive: 0xffd166,
    emissiveIntensity: 1.35,
  });
  const govLamp = new THREE.Mesh(new THREE.SphereGeometry(0.0095, 10, 10), govLampMat);
  govLamp.position.set(-0.019, 0.002, 0.008);

  // SAS Lamp + Live SAS Authority Micro-Needle (right slot)
  const sasLampMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 0.9,
  });
  const sasLamp = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 10, 10), sasLampMat);
  sasLamp.position.set(0.018, 0.006, 0.008);

  const sasNeedlePivot = new THREE.Group();
  sasNeedlePivot.position.set(0.018, -0.011, 0.009);
  const sasNeedle = new THREE.Mesh(
    new THREE.BoxGeometry(0.0028, 0.014, 0.002),
    sasLampMat
  );
  sasNeedle.position.y = 0.006;
  sasNeedlePivot.add(sasNeedle);
  annuncGroup.add(govLamp, sasLamp, sasNeedlePivot);

  // --- Tutorial Focus Highlight Bezels (zero cost when hidden) ---
  const focusPlaceholders: FocusMap = {};
  const focusCtrl = createFocusController(focusPlaceholders);
  const fMat = focusCtrl.focusMat;

  const crtFocus = makeRectFocusBezel(0.372, 0.244, 0.008, fMat);
  crtFocus.position.z = 0.028;
  crtGroup.add(crtFocus);
  focusPlaceholders.crt = crtFocus;

  const trimFocus = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.0055, 8, 24), fMat);
  trimFocus.rotation.y = Math.PI * 0.5;
  trimFocus.position.set(0, 0.014, 0);
  trimConsole.add(trimFocus);
  focusPlaceholders.trim = trimFocus;

  const soarFocus = new THREE.Mesh(new THREE.TorusGeometry(0.084, 0.005, 8, 28), fMat);
  soarFocus.position.z = 0.01;
  energyDial.group.add(soarFocus);
  focusPlaceholders.soar = soarFocus;

  const rollFocus = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.0018, 10, 32), fMat);
  rollFocus.position.z = 0.018;
  yokeWheelGroup.add(rollFocus);
  focusPlaceholders.roll = rollFocus;

  const discFocus = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.0038, 8, 18), fMat);
  discFocus.position.z = 0.016;
  triggerPod.add(discFocus);
  focusPlaceholders.disc = discFocus;

  const fpmFocus = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.007, 0.008), fMat);
  fpmFocus.position.set(0, -0.152, -0.69);
  root.add(fpmFocus);
  focusPlaceholders.fpm = fpmFocus;

  // Hide all focus meshes initially
  focusCtrl.setFocus(null, 0);

  // Pre-allocated zero-GC scratch objects for update()
  const gripRightLocal = new THREE.Vector3();
  const palmToHorn = new THREE.Vector3();
  const gripLeftLocal = new THREE.Vector3();
  const trimTargetLocal = new THREE.Vector3(-0.228, -0.205, -0.409);
  const trimTargetRot = new THREE.Euler(-0.32, 0.24, -0.35);
  const leftRot = new THREE.Euler();
  const rightRot = new THREE.Euler();
  const handTargets: HandPoseTargets = {
    leftPos: gripLeftLocal,
    leftRot,
    leftGrip: 0.72,
    rightPos: gripRightLocal,
    rightRot,
    rightGrip: 0.74,
    leftTrimTargetPos: trimTargetLocal,
    leftTrimTargetRot: trimTargetRot,
    rightThumbFire: 0,
  };
  let triggerAnim = 0;

  return {
    root,
    tier: 'sol_drifter',
    crt,
    pilotRig,
    setMirrorTexture(tex: THREE.Texture) {
      shared.peripherals.setMirrorTexture(tex);
    },
    setRadioRxActive(active: boolean) {
      shared.peripherals.setRadioRxActive(active);
    },
    update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig) {
      crt.update(craft, signals.beatPhase, dt, signals, shared.peripherals.isRadioRxActive());
      focusCtrl.setFocus(signals.tutorialFocus ?? null, signals.simTime);
      shared.gravitometer.update(craft, signals);
      shared.masterWarningPanel.update(craft, signals, dt, climate);
      shared.lighting.update(craft, signals, dt, climate);
      shared.canopyGlass.update(craft, signals, dt, climate);
      shared.peripherals.update(craft, signals, dt, climate);
      shared.exteriorWings.update(craft, signals, dt, climate);

      const panel = instruments(signals, craft);
      // 1. Analog Dials: Pitot-Lagged IAS (left) + Vertical Energy & G-Load (right) with Buffet Jitter!
      const pitotIce = clamp(craft.aero.pitotIcingFactor ?? 0, 0, 1);
      const jitterRad = craft.aero.needleJitterRad ?? 0;
      const iasMs = craft.aero.indicatedAirspeedMs ?? craft.aero.airspeed ?? 0;
      const iasKt = clamp(iasMs * 1.94384, 0, 300);
      const iasClockRad = ((-135 + (iasKt / 300) * 270) * Math.PI) / 180;
      iasDial.primaryPivot.rotation.z = -iasClockRad + jitterRad;
      const iasHex =
        !panel.air ? 0x00f5ff : pitotIce > 0.25 ? 0xff9f1c : iasKt < 56 ? 0xff3ea5 : iasKt > 218 ? 0xffd166 : 0x00f5ff;
      iasDial.primaryNeedleMat.color.setHex(iasHex);
      iasDial.primaryNeedleMat.emissive.setHex(iasHex);

      const eRate = clamp(craft.aero.energyRate ?? 0, -30, 30);
      const eClockRad = (((eRate / 30) * 130) * Math.PI) / 180;
      energyDial.primaryPivot.rotation.z = -eClockRad + jitterRad * 0.7;
      const eHex =
        eRate > 2.5 || craft.aero.soarBoostPulse > 0.2
          ? 0xffd166
          : eRate < -8
            ? 0xff3ea5
            : 0x00f5ff;
      energyDial.primaryNeedleMat.color.setHex(eHex);
      energyDial.primaryNeedleMat.emissive.setHex(eHex);
      energyDial.primaryNeedleMat.emissiveIntensity =
        1.35 + (craft.aero.soarBoostPulse ?? 0) * 0.9;

      if (energyDial.secondaryPivot && energyDial.secondaryNeedleMat) {
        const rawGLoad = panel.seat;
        const gClockRad = seatDialDegrees(rawGLoad) * Math.PI / 180;
        energyDial.secondaryPivot.rotation.z = -gClockRad;
        const gHex =
          panel.overload || panel.blackout
            ? 0xff3ea5
            : rawGLoad > 3.2
              ? 0xffd166
              : 0x00f5ff;
        energyDial.secondaryNeedleMat.color.setHex(gHex);
        energyDial.secondaryNeedleMat.emissive.setHex(gHex);
      }

      // 2. Spinning Pitch-Trim Wheel & Trim Position Index
      const trimAngle = craft.controls.trimWheelAngle ?? 0;
      const trimPitch = clamp(craft.controls.trimPitch ?? 0, -1, 1);
      const trimRateDir = craft.controls.trimRateDir ?? 0;
      // Positive X rotation rolls wheel top aft toward pilot on nose-up trim (T)
      trimWheelGroup.rotation.x = trimAngle;
      // Forward (-Z) = NOSE DN (-1), Aft (+Z) = NOSE UP (+1)
      trimPointer.position.z = trimPitch * 0.044;
      trimPointerMat.emissiveIntensity = trimRateDir !== 0 ? 2.1 : 1.25;

      // 3. Glowing Slip / Skid Neon Ball Tube under CRT + Rudder Pedal Linkage Bars (Q/E yaw!)
      const beta = craft.aero.beta ?? 0;
      const jet = jetValve(craft);
      const yawCmd = jet?.x ?? craft.controls.yaw ?? 0;
      const ballX = clamp(beta * 0.26 - yawCmd * 0.015, -0.068, 0.068);
      slipBall.position.x = ballX;
      slipBall.position.y = ballX * ballX * 0.85 - 0.0015;
      const slipHex = Math.abs(beta) > 0.13 ? 0xff3ea5 : 0x00f5ff;
      slipBallMat.color.setHex(slipHex);
      slipBallMat.emissive.setHex(slipHex);
      pedalBarL.position.z = 0.004 - yawCmd * 0.011;
      pedalBarR.position.z = 0.004 + yawCmd * 0.011;

      // 4. Throttle Slide + Detent LEDs (smooth idle cyan glide pulse when thr < 0.04!) + Flap-Snap Lever
      const thr = clamp(
        (craft.controls.throttleLever ?? craft.controls.throttle) + (craft.aero.boostLevel ?? 0) * 0.14,
        0,
        1.14
      );
      const isGliding = thr < 0.04;
      const sig = clamp(craft.controls.signature ?? 0, 0, 1);
      // The selector puts the lever on a spring-centred bidirectional
      // valve. It returns to the saved throttle when Space is released.
      throttleHandle.position.z = -0.365 - leverTravel(jet, thr) * 0.175;
      throttleHandle.rotation.x = -sig * 0.42;
      flapPaddle.rotation.x = -sig * 0.62;

      if (jet) {
        const direction = jet.z < 0 ? 0xff9140 : jet.z > 0 ? 0x5affae : 0x62acff;
        tStripMat.color.setHex(direction);
        tStripMat.emissive.setHex(direction);
        tStripMat.emissiveIntensity = 0.45 + Math.abs(jet.z) * 0.68;
        for (let i = 0; i < 8; i++) {
          const distance = i - 3.5;
          const flowing = Math.sign(distance) === Math.sign(jet.z) && Math.abs(distance) < Math.abs(jet.z) * 4;
          detentMats[i].emissiveIntensity = flowing ? 1.18 : Math.abs(distance) < 1 ? 0.45 : 0.04;
        }
      } else if (isGliding) {
        const glideBreath = 0.5 + 0.5 * Math.sin(signals.simTime * 3.8);
        tStripMat.color.setHex(0x00f5ff);
        tStripMat.emissive.setHex(0x00f5ff);
        tStripMat.emissiveIntensity = 0.34 + glideBreath * 0.22 + sig * 0.9;
        for (let i = 0; i < 8; i++) {
          detentMats[i].emissiveIntensity = i === 0 ? 0.18 + glideBreath * 0.28 : 0.04;
        }
      } else {
        tStripMat.color.setHex(0xffd166);
        tStripMat.emissive.setHex(0xffd166);
        tStripMat.emissiveIntensity = 0.72 + thr * 0.38 + sig * 0.95;
        for (let i = 0; i < 8; i++) {
          const thresh = (i + 0.3) / 8;
          const lit = thr >= thresh;
          detentMats[i].emissiveIntensity = lit ? (i >= 6 ? 1.55 : 1.2) : 0.06;
        }
      }

      // 5. Physical Yoke Pitch/Roll + Rudder-Interconnect Yaw Twist + Stick-Shaker + Red/Gold Thumb Trigger Depress
      const shake = panel.air ? craft.controls.stickShaker * 0.035 * Math.sin(signals.simTime * 58) : 0;
      yokePivot.rotation.x = clamp((jet?.y ?? craft.controls.pitch) * 0.36 + shake, -0.45, 0.45);
      yokePivot.rotation.y = -yawCmd * (jet ? 0.24 : 0.12);
      yokeWheelGroup.rotation.z = clamp(-craft.controls.roll * 0.85 + shake * 1.4, -1.0, 1.0);

      const hubHex = panel.hazard
        ? 0xff3ea5
        : craft.controls.resonanceLock
          ? 0xffd166
          : 0x00f5ff;
      hubLedMat.color.setHex(hubHex);
      hubLedMat.emissive.setHex(hubHex);
      hubLedMat.emissiveIntensity =
        panel.hazard || craft.controls.resonanceLock ? 0.84 : 0.68;

      const fireTarget =
        craft.controls.fireHeld || craft.controls.firePressed || signals.recentDiscFire ? 1 : 0;
      triggerAnim += (fireTarget - triggerAnim) * Math.min(1, dt * 26);
      // Physically depress thumb plunger inward into collar & flare bright gold!
      triggerBtn.position.z = 0.008 - triggerAnim * 0.0075;
      const trigHex = triggerAnim > 0.35 ? 0xffd166 : 0xff3b58;
      triggerBtnMat.color.setHex(trigHex);
      triggerBtnMat.emissive.setHex(trigHex);
      triggerBtnMat.emissiveIntensity = 0.9 + triggerAnim * 1.35;

      // 6. Dual 3-Mode Flight Law / SAS Lamps & SAS Authority Micro-Needle
      const lawMode =
        craft.controls.flightLaw ?? (craft.controls.governorActive ? 'SAS' : 'DIRECT');
      const govHex =
        lawMode === 'TRIM_HOLD' ? 0xffd166 : lawMode === 'SAS' ? 0x00f5ff : 0xff3ea5;
      govLampMat.color.setHex(govHex);
      govLampMat.emissive.setHex(govHex);
      govLampMat.emissiveIntensity = lawMode === 'DIRECT' ? 0.55 : 1.15;

      const sasAuth = clamp(craft.controls.sasAuthority ?? 0, 0, 1);
      sasLampMat.emissiveIntensity = 0.25 + sasAuth * 1.85;
      sasNeedlePivot.rotation.z = 0.78 - sasAuth * 1.56;

      // 7. Pure cockpit-local matrix composition for rock-solid IK hands (zero world-matrix lag!)
      yokePivot.updateMatrix();
      yokeWheelGroup.updateMatrix();
      // Keep the gripping fingers on the horn as the wrist bends around
      // it. The dorsal pressure lights face the pilot instead of the wall.
      rightRot.set(0.29 + yokePivot.rotation.x * 0.48, 0.28 + yokePivot.rotation.y,
        yokeWheelGroup.rotation.z * 0.62 + 0.12);
      gripRightLocal
        .set(0.097, 0.064, -0.003)
        .applyMatrix4(yokeWheelGroup.matrix)
        .applyMatrix4(yokePivot.matrix)
        .sub(palmToHorn.set(0, -0.029, -0.064).applyEuler(rightRot));

      throttleHandle.updateMatrix();
      gripLeftLocal.set(0, 0.048, 0.053).applyMatrix4(throttleHandle.matrix);
      leftRot.set(throttleHandle.rotation.x * 0.45, -0.08, 0);
      handTargets.rightThumbFire = triggerAnim;

      pilotRig.update(handTargets, craft, signals, dt);
    },
  };
}

/**
 * TIER 2 — Type-77 "Velvet Saucer"
 * - Curved iridescent chrome / deep plum velvet dash + faceted octagonal chrome canopy mullions
 * - Twin articulated gimbal levers with animated concentric radial vector rings tilting with Q/E slide
 * - Refined 8-bar Coanda EQ hexagonal crystal columns with mirror-chrome bezels (coandaSectors)
 * - Glowing Avrocar rotor-precession indicator ring below the CRT
 * - Physical Coanda trim wheel & balance indicator on inner left dash
 */
function buildVelvetSaucerCockpit(
  root: THREE.Group,
  crt: CockpitCrtDisplay,
  crtGroup: THREE.Group,
  pilotRig: EmbodiedPilotRig,
  shared: SharedCockpitSystems
): ActiveCockpit {
  const { pbr } = shared;
  const mirrorChrome = new THREE.MeshStandardMaterial({
    color: 0xa8a4c2,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0024,
    metalness: 0.8,
    roughness: 0.32,
    envMapIntensity: 0.62,
  });
  const iridescentChrome = new THREE.MeshStandardMaterial({
    color: 0x9282c8,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0028,
    metalness: 0.78,
    roughness: 0.34,
    envMapIntensity: 0.6,
    emissive: 0x160a30,
    emissiveIntensity: 0.14,
  });
  const velvetMat = new THREE.MeshStandardMaterial({
    color: 0x2a143e,
    map: pbr.stitchedLeather.map,
    roughnessMap: pbr.stitchedLeather.roughnessMap,
    bumpMap: pbr.stitchedLeather.bumpMap,
    bumpScale: 0.0062,
    metalness: 0.14,
    roughness: 0.76,
    envMapIntensity: 0.34,
  });
  const t2KnurledMat = new THREE.MeshStandardMaterial({
    color: 0x261e3e,
    map: pbr.knurledGrip.map,
    roughnessMap: pbr.knurledGrip.roughnessMap,
    bumpMap: pbr.knurledGrip.bumpMap,
    bumpScale: 0.0062,
    metalness: 0.32,
    roughness: 0.7,
    envMapIntensity: 0.38,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xd0a850,
    emissive: 0x5c3c06,
    emissiveIntensity: 0.24,
    metalness: 0.8,
    roughness: 0.32,
    envMapIntensity: 0.58,
  });
  const eqCapMat = new THREE.MeshStandardMaterial({
    color: 0xdab45c,
    emissive: 0xb88014,
    emissiveIntensity: 0.38,
    metalness: 0.76,
    roughness: 0.3,
    envMapIntensity: 0.54,
  });

  // --- Seamless Curved Velvet & Iridescent Saucer Dash Coaming (ZERO floating ends or gaps!) ---
  // Curves continuously from left side console & A-pillar bulkhead, sweeping cleanly under the CRT
  // (y <= -0.376), and anchoring solidly into the right A-pillar bulkhead & right side console!
  const t2CoamingCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.555, -0.352, -0.26),
    new THREE.Vector3(-0.588, -0.354, -0.545),
    new THREE.Vector3(-0.42, -0.378, -0.685),
    new THREE.Vector3(0, -0.392, -0.715),
    new THREE.Vector3(0.42, -0.378, -0.685),
    new THREE.Vector3(0.588, -0.354, -0.545),
    new THREE.Vector3(0.555, -0.352, -0.26),
  ]);
  const outerArc = new THREE.Mesh(
    new THREE.TubeGeometry(t2CoamingCurve, 36, 0.044, 12, false),
    velvetMat
  );
  outerArc.scale.set(1, 0.72, 1);
  outerArc.position.y = -0.125;
  outerArc.receiveShadow = true;
  outerArc.castShadow = true;
  root.add(outerArc);

  // Lower full-width sealed saucer dash deck & forward coaming apron (seals nose belly 100%, top <= -0.38!)
  const t2DeckSlab = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.22, 0.62), velvetMat);
  t2DeckSlab.position.set(0, -0.495, -0.66);
  t2DeckSlab.receiveShadow = true;
  root.add(t2DeckSlab);

  // Curved forward bulkhead skirt sealing beneath outerArc down into the continuous saucer cowling
  const t2ForwardSkirt = new THREE.Mesh(
    new THREE.CylinderGeometry(0.92, 1.05, 0.24, 32, 1, true, Math.PI * 0.62, Math.PI * 0.76),
    velvetMat
  );
  t2ForwardSkirt.position.set(0, -0.50, -0.14);
  t2ForwardSkirt.receiveShadow = true;
  root.add(t2ForwardSkirt);

  // Upper iridescent satin-chrome saucer coaming rib connecting seamlessly into BOTH side consoles
  const t2UpperRibCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.562, -0.332, -0.28),
    new THREE.Vector3(-0.582, -0.342, -0.555),
    new THREE.Vector3(-0.39, -0.368, -0.66),
    new THREE.Vector3(0, -0.378, -0.678),
    new THREE.Vector3(0.39, -0.368, -0.66),
    new THREE.Vector3(0.582, -0.342, -0.555),
    new THREE.Vector3(0.562, -0.332, -0.28),
  ]);
  const upperRib = new THREE.Mesh(
    new THREE.TubeGeometry(t2UpperRibCurve, 34, 0.011, 10, false),
    iridescentChrome
  );
  upperRib.receiveShadow = true;
  upperRib.castShadow = true;
  root.add(upperRib);

  // Lower brushed-chrome inner trim bead flanking the curved deck
  const t2LowerRibCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.525, -0.362, -0.31),
    new THREE.Vector3(-0.545, -0.372, -0.52),
    new THREE.Vector3(0, -0.392, -0.59),
    new THREE.Vector3(0.545, -0.372, -0.52),
    new THREE.Vector3(0.525, -0.362, -0.31),
  ]);
  const lowerRib = new THREE.Mesh(
    new THREE.TubeGeometry(t2LowerRibCurve, 28, 0.0075, 8, false),
    mirrorChrome
  );
  lowerRib.receiveShadow = true;
  root.add(lowerRib);

  // Sculpted side-coaming transition fairings bridging the saucer dash seamlessly into BOTH side consoles
  for (const side of [-1, 1] as const) {
    const fairing = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.048, 0.24), velvetMat);
    fairing.position.set(side * 0.545, -0.37, -0.545);
    fairing.rotation.set(0.06, -side * 0.22, side * 0.34);
    fairing.receiveShadow = true;
    root.add(fairing);
  }

  // Riveted 1979 Aerospace Data Placard mounted cleanly on right forward saucer coaming sill
  const t2DataPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.112, 0.034),
    new THREE.MeshStandardMaterial({
      map: pbr.dashDataPlate,
      metalness: 0.34,
      roughness: 0.54,
      envMapIntensity: 0.4,
    })
  );
  t2DataPlate.position.set(0.41, -0.374, -0.545);
  t2DataPlate.rotation.set(-1.32, -0.22, 0);
  t2DataPlate.receiveShadow = true;
  root.add(t2DataPlate);

  // (Note: Detached OctahedronGeometry spikes DELETED — T2 now uses continuous curved octagonal
  //  A-pillars terminating solidly inside bolted mitered corner gussets in createPeripheralCockpitHardware!)

  // --- Ron Cobb (1979) Hooded Industrial Alloy Bargraph Housings for 8 Coandă EQ Telemetry Columns ---
  const eqHousingMat = new THREE.MeshStandardMaterial({
    color: 0x1e222a,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0025,
    metalness: 0.78,
    roughness: 0.38,
    envMapIntensity: 0.52,
  });
  const eqWellMat = new THREE.MeshStandardMaterial({
    color: 0x0a0d12,
    metalness: 0.35,
    roughness: 0.84,
    envMapIntensity: 0.2,
  });
  const eqGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0xb8d8e6,
    transparent: true,
    opacity: 0.16,
    roughness: 0.08,
    metalness: 0.05,
    clearcoat: 0.9,
  });

  const eqBaseGeo = new THREE.CylinderGeometry(0.011, 0.013, 0.014, 8);
  const eqCrystalGeo = new THREE.BoxGeometry(0.013, 0.088, 0.009);
  // Shift geometry pivot to bottom so scale.y grows upward cleanly from pedestal!
  eqCrystalGeo.translate(0, 0.044, 0);
  const eqCapGeo = new THREE.BoxGeometry(0.016, 0.0055, 0.012);
  const eqFrameGeo = new THREE.BoxGeometry(0.164, 0.018, 0.046);

  const eqBankL = new THREE.Group();
  eqBankL.position.set(-0.282, -0.292, -0.635);
  eqBankL.rotation.y = 0.28;
  const eqBankR = new THREE.Group();
  eqBankR.position.set(0.282, -0.292, -0.635);
  eqBankR.rotation.y = -0.28;

  for (const bank of [eqBankL, eqBankR]) {
    const basePlinth = new THREE.Mesh(eqFrameGeo, eqHousingMat);
    basePlinth.position.y = -0.008;
    basePlinth.castShadow = true;
    basePlinth.receiveShadow = true;
    const backHood = new THREE.Mesh(new THREE.BoxGeometry(0.164, 0.118, 0.014), eqHousingMat);
    backHood.position.set(0, 0.056, -0.018);
    backHood.castShadow = true;
    backHood.receiveShadow = true;
    const innerWell = new THREE.Mesh(new THREE.BoxGeometry(0.148, 0.106, 0.006), eqWellMat);
    innerWell.position.set(0, 0.056, -0.010);
    const topVisor = new THREE.Mesh(new THREE.BoxGeometry(0.164, 0.012, 0.048), eqHousingMat);
    topVisor.position.set(0, 0.115, 0.0);
    topVisor.castShadow = true;
    const sideL = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.118, 0.044), eqHousingMat);
    sideL.position.set(-0.076, 0.056, 0.0);
    const sideR = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.118, 0.044), eqHousingMat);
    sideR.position.set(0.076, 0.056, 0.0);
    // Subtle dark glass front fascia & calibrated horizontal graduation ticks
    const fasciaGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.146, 0.104), eqGlassMat);
    fasciaGlass.position.set(0, 0.056, 0.016);
    bank.add(basePlinth, backHood, innerWell, topVisor, sideL, sideR, fasciaGlass);
    for (let t = 1; t <= 4; t++) {
      const tick = new THREE.Mesh(new THREE.BoxGeometry(0.144, 0.0018, 0.002), mirrorChrome);
      tick.position.set(0, 0.016 + t * 0.020, 0.013);
      bank.add(tick);
    }
  }
  root.add(eqBankL, eqBankR);

  // Procedural Ron Cobb (1979) Segmented Multi-Zone LED Bargraph Texture (Teal -> Amber -> Crimson Peak Rungs!)
  const ledCanvas = document.createElement('canvas');
  ledCanvas.width = 32;
  ledCanvas.height = 128;
  const lCtx = ledCanvas.getContext('2d');
  if (lCtx) {
    lCtx.fillStyle = '#070a0f';
    lCtx.fillRect(0, 0, 32, 128);
    const totalRungs = 10;
    const rungH = 128 / totalRungs;
    for (let r = 0; r < totalRungs; r++) {
      // Bottom rungs (r = 9..5): deep emerald-teal; mid rungs (4..2): warm 1979 amber; top rungs (1..0): crimson-gold peak!
      const fromBot = totalRungs - 1 - r;
      lCtx.fillStyle =
        fromBot < 5 ? '#00c6b8' : fromBot < 8 ? '#f2a92e' : '#ff4655';
      lCtx.fillRect(3, r * rungH + 2.5, 26, rungH - 4.5);
    }
  }
  const segmentedLedTex = new THREE.CanvasTexture(ledCanvas);
  segmentedLedTex.colorSpace = THREE.SRGBColorSpace;
  segmentedLedTex.magFilter = THREE.NearestFilter;

  const eqBars: THREE.Mesh[] = [];
  const eqCaps: THREE.Mesh[] = [];
  const eqMats: THREE.MeshStandardMaterial[] = [];

  for (let i = 0; i < 8; i++) {
    const isRight = i >= 4;
    const localIdx = isRight ? i - 4 : i;
    const localX = -0.051 + localIdx * 0.034;

    const pedestal = new THREE.Mesh(eqBaseGeo, eqHousingMat);
    pedestal.position.set(localX, 0.005, 0.0);

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: segmentedLedTex,
      emissive: 0xffffff,
      emissiveMap: segmentedLedTex,
      emissiveIntensity: 0.62,
      metalness: 0.22,
      roughness: 0.34,
    });
    const crystal = new THREE.Mesh(eqCrystalGeo, mat);
    crystal.position.set(localX, 0.012, 0.0);

    const cap = new THREE.Mesh(eqCapGeo, eqCapMat);
    cap.position.set(localX, 0.08, 0.001);

    const bank = isRight ? eqBankR : eqBankL;
    bank.add(pedestal, crystal, cap);
    eqBars.push(crystal);
    eqCaps.push(cap);
    eqMats.push(mat);
  }

  // --- Twin Articulated Gimbal Levers + Animated Concentric Radial Vector Rings ---
  const wellBaseGeo = new THREE.CylinderGeometry(0.056, 0.072, 0.036, 16);
  const ringInnerGeo = new THREE.TorusGeometry(0.054, 0.0038, 8, 24);
  ringInnerGeo.rotateX(Math.PI * 0.5);
  const ringMidGeo = new THREE.TorusGeometry(0.074, 0.0042, 8, 28);
  ringMidGeo.rotateX(Math.PI * 0.5);
  const ringOuterGeo = new THREE.TorusGeometry(0.094, 0.0046, 8, 32);
  ringOuterGeo.rotateX(Math.PI * 0.5);
  const stickGeo = new THREE.CylinderGeometry(0.012, 0.0155, 0.148, 12);
  const orbTipGeo = new THREE.IcosahedronGeometry(0.028, 0);

  const buildGimbal = (xPos: number, accentHex: number, hasFireTrigger: boolean) => {
    const wellGroup = new THREE.Group();
    wellGroup.position.set(xPos, -0.375, -0.455);
    root.add(wellGroup);

    const base = new THREE.Mesh(wellBaseGeo, mirrorChrome);
    base.position.y = -0.01;
    wellGroup.add(base);

    // 3 Animated Concentric Radial Vector Rings tilting dynamically with Q/E slide & cant!
    const ringMatA = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 1.15,
      metalness: 0.7,
      roughness: 0.18,
    });
    const ringMatB = new THREE.MeshStandardMaterial({
      color: 0x00f5ff,
      emissive: 0x00f5ff,
      emissiveIntensity: 0.95,
      metalness: 0.75,
      roughness: 0.2,
    });

    const vecRingPivot = new THREE.Group();
    vecRingPivot.position.y = 0.012;
    const rInner = new THREE.Mesh(ringInnerGeo, ringMatA);
    const rMid = new THREE.Mesh(ringMidGeo, ringMatB);
    const rOuter = new THREE.Mesh(ringOuterGeo, iridescentChrome);
    vecRingPivot.add(rInner, rMid, rOuter);
    wellGroup.add(vecRingPivot);

    const pivot = new THREE.Group();
    pivot.position.set(xPos, -0.368, -0.455);
    root.add(pivot);

    const stick = new THREE.Mesh(stickGeo, mirrorChrome);
    stick.position.y = 0.074;
    stick.castShadow = true;
    const orbMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 0.72,
      metalness: 0.68,
      roughness: 0.32,
      envMapIntensity: 0.56,
    });
    const orbTip = new THREE.Mesh(orbTipGeo, orbMat);
    orbTip.position.y = 0.154;
    orbTip.castShadow = true;
    pivot.add(stick, orbTip);

    let triggerCap: THREE.Mesh | undefined;
    let triggerMat: THREE.MeshStandardMaterial | undefined;
    if (hasFireTrigger) {
      triggerMat = new THREE.MeshStandardMaterial({
        color: 0xff3b58,
        emissive: 0xff3b58,
        emissiveIntensity: 1.25,
        metalness: 0.45,
        roughness: 0.2,
      });
      triggerCap = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.013, 0.012, 12), triggerMat);
      triggerCap.position.set(-0.015, 0.174, 0.012);
      triggerCap.rotation.set(0.35, 0, 0.45);
      pivot.add(triggerCap);
    }

    return {
      wellGroup,
      pivot,
      vecRingPivot,
      rInner,
      rMid,
      rOuter,
      ringMatA,
      ringMatB,
      triggerCap,
      triggerMat,
    };
  };

  const leftGimbal = buildGimbal(-0.321, 0xff3ea5, false);
  const rightGimbal = buildGimbal(0.321, 0x00f5ff, true);

  // --- Low-Profile Avrocar Rotor-Precession Indicator Pod resting cleanly on Satin-Brass Deck Collar BELOW CRT bezel ---
  const rotorPod = new THREE.Group();
  rotorPod.position.set(0, -0.362, -0.430);
  rotorPod.rotation.x = -1.08;
  rotorPod.scale.setScalar(0.78);
  root.add(rotorPod);

  // Low-profile satin-brass mounting collar seated flush ON TOP of t2DeckSlab (top = -0.385; zero burial, zero CRT occlusion!)
  const rotorMountCollar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.028, 0.040, 0.015, 18),
    goldMat
  );
  rotorMountCollar.position.set(0, -0.0103, -0.0192);
  rotorMountCollar.rotation.x = 1.08;
  rotorMountCollar.castShadow = true;
  rotorMountCollar.receiveShadow = true;

  const rotorCradleYoke = new THREE.Mesh(
    new THREE.TorusGeometry(0.054, 0.0052, 8, 20, Math.PI * 0.65),
    goldMat
  );
  rotorCradleYoke.rotation.z = -Math.PI * 0.825;
  rotorCradleYoke.position.set(0, -0.002, -0.002);
  rotorCradleYoke.castShadow = true;
  rotorCradleYoke.receiveShadow = true;

  const rotorHousing = new THREE.Mesh(
    new THREE.TorusGeometry(0.052, 0.0075, 10, 28),
    mirrorChrome
  );
  rotorHousing.castShadow = true;
  rotorHousing.receiveShadow = true;
  const rotorBackplate = new THREE.Mesh(
    new THREE.CircleGeometry(0.049, 24),
    velvetMat
  );
  rotorBackplate.position.z = -0.006;
  rotorBackplate.receiveShadow = true;
  rotorPod.add(rotorMountCollar, rotorCradleYoke, rotorHousing, rotorBackplate);

  const rotorGimbalTilt = new THREE.Group();
  rotorGimbalTilt.position.z = 0.004;
  const rotorSpinGroup = new THREE.Group();
  const rotorRingMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.35,
    roughness: 0.18,
  });
  const rotorRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.037, 0.0044, 8, 24),
    rotorRingMat
  );
  rotorSpinGroup.add(rotorRing);

  const vaneGeo = new THREE.BoxGeometry(0.0038, 0.013, 0.0038);
  for (let v = 0; v < 6; v++) {
    const a = (v / 6) * Math.PI * 2;
    const vane = new THREE.Mesh(vaneGeo, goldMat);
    vane.position.set(Math.cos(a) * 0.030, Math.sin(a) * 0.030, 0);
    vane.rotation.z = a;
    rotorSpinGroup.add(vane);
  }
  rotorGimbalTilt.add(rotorSpinGroup);
  rotorPod.add(rotorGimbalTilt);

  // Central slip indicator jewel inside rotor ring
  const slipJewelMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.6,
  });
  const slipJewel = new THREE.Mesh(new THREE.OctahedronGeometry(0.0085, 0), slipJewelMat);
  slipJewel.position.z = 0.01;
  rotorPod.add(slipJewel);

  // --- Physical Coanda Trim Indicator & Drum Wheel (left inner console) ---
  const t2TrimPod = new THREE.Group();
  t2TrimPod.position.set(-0.195, -0.312, -0.49);
  root.add(t2TrimPod);

  const t2TrimBase = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.042, 0.095), velvetMat);
  const t2TrimDrum = new THREE.Group();
  t2TrimDrum.position.set(0, 0.014, 0);
  const t2DrumCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.034, 0.034, 0.02, 18),
    t2KnurledMat
  );
  t2DrumCore.rotation.z = Math.PI * 0.5;
  t2TrimDrum.add(t2DrumCore);
  const t2TickGeo = new THREE.BoxGeometry(0.022, 0.005, 0.006);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const tick = new THREE.Mesh(t2TickGeo, i % 2 === 0 ? goldMat : mirrorChrome);
    tick.position.set(0, Math.cos(a) * 0.035, Math.sin(a) * 0.035);
    tick.rotation.x = a;
    t2TrimDrum.add(tick);
  }

  const t2TrimBarMat = new THREE.MeshStandardMaterial({
    color: 0xffd166,
    emissive: 0xffd166,
    emissiveIntensity: 1.4,
  });
  const t2TrimMarker = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.01, 0.011), t2TrimBarMat);
  t2TrimMarker.position.set(0.022, 0.024, 0);
  t2TrimPod.add(t2TrimBase, t2TrimDrum, t2TrimMarker);

  // Compact GOV/SAS annunciator jewel on upper-right glareshield (clear of CRT bezel)
  const t2SasMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 0.9,
  });
  const t2SasJewel = new THREE.Mesh(new THREE.OctahedronGeometry(0.009, 0), t2SasMat);
  t2SasJewel.position.set(0.225, -0.135, -0.648);
  root.add(t2SasJewel);

  // --- Tutorial Focus Bezels ---
  const focusMap: FocusMap = {};
  const focusCtrl = createFocusController(focusMap);
  const fMat = focusCtrl.focusMat;

  const crtFocus = makeRectFocusBezel(0.372, 0.244, 0.008, fMat);
  crtFocus.position.z = 0.028;
  crtGroup.add(crtFocus);
  focusMap.crt = crtFocus;

  const trimFocus = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.0045, 8, 22), fMat);
  trimFocus.rotation.y = Math.PI * 0.5;
  trimFocus.position.set(0, 0.014, 0);
  t2TrimPod.add(trimFocus);
  focusMap.trim = trimFocus;

  const rollFocus = new THREE.Mesh(new THREE.TorusGeometry(0.104, 0.005, 8, 28), fMat);
  rollFocus.rotation.x = Math.PI * 0.5;
  rollFocus.position.y = 0.012;
  rightGimbal.wellGroup.add(rollFocus);
  focusMap.roll = rollFocus;

  const soarFocus = makeRectFocusBezel(0.156, 0.118, 0.006, fMat);
  soarFocus.position.set(0, 0.052, 0.018);
  eqBankR.add(soarFocus);
  focusMap.soar = soarFocus;

  const discFocus = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.004, 8, 18), fMat);
  discFocus.position.set(-0.015, 0.174, 0.015);
  rightGimbal.pivot.add(discFocus);
  focusMap.disc = discFocus;

  const fpmFocus = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.007, 0.008), fMat);
  fpmFocus.position.set(0, -0.152, -0.69);
  root.add(fpmFocus);
  focusMap.fpm = fpmFocus;

  focusCtrl.setFocus(null, 0);

  // Zero-allocation scratch targets
  const lPos = new THREE.Vector3();
  const rPos = new THREE.Vector3();
  const lRot = new THREE.Euler();
  const rRot = new THREE.Euler();
  const palmOffset = new THREE.Vector3();
  const t2TrimPos = new THREE.Vector3(-0.195, -0.256, -0.478);
  const t2TrimRot = new THREE.Euler(-0.34, 0.22, -0.32);
  const handTargets: HandPoseTargets = {
    leftPos: lPos,
    leftRot: lRot,
    leftGrip: 0.88,
    rightPos: rPos,
    rightRot: rRot,
    rightGrip: 0.88,
    leftTrimTargetPos: t2TrimPos,
    leftTrimTargetRot: t2TrimRot,
    rightThumbFire: 0,
  };
  let fireAnim = 0;

  return {
    root,
    tier: 'velvet_saucer',
    crt,
    pilotRig,
    setMirrorTexture(tex: THREE.Texture) {
      shared.peripherals.setMirrorTexture(tex);
    },
    setRadioRxActive(active: boolean) {
      shared.peripherals.setRadioRxActive(active);
    },
    update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig) {
      crt.update(craft, signals.beatPhase, dt, signals, shared.peripherals.isRadioRxActive());
      focusCtrl.setFocus(signals.tutorialFocus ?? null, signals.simTime);
      shared.gravitometer.update(craft, signals);
      shared.masterWarningPanel.update(craft, signals, dt, climate);
      shared.lighting.update(craft, signals, dt, climate);
      shared.canopyGlass.update(craft, signals, dt, climate);
      shared.peripherals.update(craft, signals, dt, climate);
      shared.exteriorWings.update(craft, signals, dt, climate);

      const jet = jetValve(craft);
      const yaw = jet?.x ?? craft.controls.yaw ?? 0;
      const pitch = jet?.y ?? craft.controls.pitch;
      const sig = clamp(craft.controls.signature ?? 0, 0, 1);
      const thr = clamp(
        (craft.controls.throttleLever ?? craft.controls.throttle) + (craft.aero.boostLevel ?? 0) * 0.14,
        0,
        1.14
      );
      const isGliding = thr < 0.04;

      // 1. Twin Gimbal Levers + Animated Concentric Radial Vector Rings tilting with Q/E slide!
      leftGimbal.pivot.rotation.z = -yaw * 0.54;
      leftGimbal.pivot.rotation.x = -(leverTravel(jet, thr) - 0.5) * 0.65 - sig * 0.25;

      rightGimbal.pivot.rotation.x = pitch * 0.48;
      rightGimbal.pivot.rotation.z = -craft.controls.roll * 0.54;

      // Concentric radial vector rings tilt visibly with Q/E holonomic slide & cant + counter-rotate!
      leftGimbal.vecRingPivot.rotation.z = -yaw * 0.46;
      leftGimbal.vecRingPivot.rotation.x = -(leverTravel(jet, thr) - 0.5) * 0.28 - sig * 0.22;
      leftGimbal.rInner.rotation.y += dt * (isGliding ? 0.65 : 2.2 + thr * 3.5);
      leftGimbal.rMid.rotation.y -= dt * (1.8 + Math.abs(yaw) * 4.0);
      leftGimbal.rOuter.rotation.y += dt * 0.9;

      if (isGliding) {
        const glideBreath = 0.5 + 0.5 * Math.sin(signals.simTime * 3.8);
        leftGimbal.ringMatA.color.setHex(0x00f5ff);
        leftGimbal.ringMatA.emissive.setHex(0x00f5ff);
        leftGimbal.ringMatA.emissiveIntensity = 0.34 + glideBreath * 0.24;
      } else {
        leftGimbal.ringMatA.color.setHex(0xff3ea5);
        leftGimbal.ringMatA.emissive.setHex(0xff3ea5);
        leftGimbal.ringMatA.emissiveIntensity = 0.85 + thr * 0.35;
      }

      rightGimbal.vecRingPivot.rotation.z = -craft.controls.roll * 0.38 - yaw * 0.18;
      rightGimbal.vecRingPivot.rotation.x = pitch * 0.34;
      rightGimbal.rInner.rotation.y -= dt * 2.6;
      rightGimbal.rMid.rotation.y += dt * (1.9 + sig * 4.5);

      const vecHex =
        sig > 0.25 ? 0xffd166 : instruments(signals, craft).stalled ? 0xff3ea5 : 0x00f5ff;
      leftGimbal.ringMatB.color.setHex(vecHex);
      leftGimbal.ringMatB.emissive.setHex(vecHex);
      rightGimbal.ringMatB.color.setHex(vecHex);
      rightGimbal.ringMatB.emissive.setHex(vecHex);

      // Right gimbal thumb firing trigger
      const fireTarget =
        craft.controls.fireHeld || craft.controls.firePressed || signals.recentDiscFire ? 1 : 0;
      fireAnim += (fireTarget - fireAnim) * Math.min(1, dt * 26);
      if (rightGimbal.triggerCap && rightGimbal.triggerMat) {
        rightGimbal.triggerCap.position.y = 0.174 - fireAnim * 0.0065;
        const tHex = fireAnim > 0.35 ? 0xffd166 : 0xff3b58;
        rightGimbal.triggerMat.color.setHex(tHex);
        rightGimbal.triggerMat.emissive.setHex(tHex);
        rightGimbal.triggerMat.emissiveIntensity = 1.15 + fireAnim * 1.3;
      }

      // 2. Live Asymmetric Multi-Zone Segmented LED Coandă EQ Bargraphs (teal -> amber -> crimson peaks!)
      eqCapMat.emissiveIntensity = 0.42 + sig * 0.85 + (1 - signals.beatPhase) * 0.14;
      for (let i = 0; i < 8; i++) {
        const att = clamp(craft.aero.coandaSectors[i] ?? 1, 0.08, 1);
        const isRight = i >= 4;
        const localIdx = isRight ? i - 4 : i;
        // Live asymmetric boundary-layer variance across port/starboard sectors from roll, pitch, yaw & airflow turbulence!
        const sectorWave =
          Math.sin(signals.simTime * (2.6 + i * 0.43) + i * 1.45) * 0.11 +
          Math.cos(signals.simTime * (4.1 - localIdx * 0.35) + (isRight ? 2.2 : 0.4)) * 0.06;
        const aeroBias =
          (isRight ? 1 : -1) * (craft.controls.roll * 0.18 + yaw * 0.14) +
          ((localIdx - 1.5) / 1.5) * (craft.controls.pitch * 0.14 + (thr - 0.35) * 0.16);
        const level = clamp(0.32 + att * 0.46 + aeroBias + sectorWave + sig * 0.18, 0.14, 0.96);
        eqBars[i].scale.y = level;
        eqCaps[i].position.y = Math.min(0.104, 0.012 + level * 0.088 + 0.004);
        // Preserve multi-zone segmented LED palette (teal/amber/crimson) without washing out to flat cyan-white!
        eqMats[i].color.setHex(att > 0.65 ? 0xffffff : 0xff7aa8);
        eqMats[i].emissive.setHex(att > 0.65 ? (sig > 0.28 ? 0xffe4a0 : 0xffffff) : 0xff5a98);
        eqMats[i].emissiveIntensity = 0.52 + (1 - signals.beatPhase) * 0.12 + sig * 0.28;
      }

      // 3. Glowing Avrocar Rotor-Precession Indicator Ring
      const rotorSpeed = isGliding ? 1.35 : 3.5 + thr * 9.5;
      rotorSpinGroup.rotation.z -= dt * rotorSpeed;
      const counterSync = craft.upgrades.counterRotatingRotor;
      const precessScale = counterSync ? 0.12 : 0.65;
      // Gyroscopic precession couples pitch/roll angular rate 90 degrees out of phase
      rotorGimbalTilt.rotation.x = clamp(
        (craft.omega.z * 0.45 + craft.controls.pitch * 0.35) * precessScale,
        -0.62,
        0.62
      );
      rotorGimbalTilt.rotation.y = clamp(
        (-craft.omega.x * 0.45 + craft.controls.roll * 0.35) * precessScale,
        -0.62,
        0.62
      );
      const precessMag =
        Math.abs(rotorGimbalTilt.rotation.x) + Math.abs(rotorGimbalTilt.rotation.y);
      const rotorHex = counterSync
        ? 0x00f5ff
        : precessMag > 0.45
          ? 0xff3ea5
          : precessMag > 0.2
            ? 0xffd166
            : 0x00f5ff;
      rotorRingMat.color.setHex(rotorHex);
      rotorRingMat.emissive.setHex(rotorHex);

      // Slip jewel inside rotor ring
      const beta = craft.aero.beta ?? 0;
      slipJewel.position.x = clamp(beta * 0.085, -0.028, 0.028);
      const slipHex = Math.abs(beta) > 0.13 ? 0xff3ea5 : 0x00f5ff;
      slipJewelMat.color.setHex(slipHex);
      slipJewelMat.emissive.setHex(slipHex);

      // 4. Coanda Trim Drum & SAS Jewel
      t2TrimDrum.rotation.x = craft.controls.trimWheelAngle ?? 0;
      t2TrimMarker.position.z = clamp(craft.controls.trimPitch ?? 0, -1, 1) * 0.032;
      t2TrimBarMat.emissiveIntensity = (craft.controls.trimRateDir ?? 0) !== 0 ? 2.1 : 1.25;
      t2SasMat.emissiveIntensity = 0.3 + clamp(craft.controls.sasAuthority ?? 0, 0, 1) * 1.8;

      // 5. Pure cockpit-local matrix transform for twin-gimbal IK hands
      leftGimbal.pivot.updateMatrix();
      rightGimbal.pivot.updateMatrix();
      // The palm follows the top of the ball. Approach from outboard,
      // allowing the fingers to wrap across the far side while the
      // wrist absorbs the lever angle. The cuff stays below the knuckles.
      lRot.set(0.10 + leftGimbal.pivot.rotation.x * 0.28, -0.58, leftGimbal.pivot.rotation.z * 0.52);
      rRot.set(0.10 + rightGimbal.pivot.rotation.x * 0.28, 0.58, rightGimbal.pivot.rotation.z * 0.52);
      lPos.set(0, 0.195, 0).applyMatrix4(leftGimbal.pivot.matrix);
      rPos.set(0, 0.195, 0).applyMatrix4(rightGimbal.pivot.matrix);
      lPos.add(palmOffset.set(0, 0, 0.037).applyEuler(lRot));
      rPos.add(palmOffset.set(0, 0, 0.037).applyEuler(rRot));
      handTargets.rightThumbFire = fireAnim;

      pilotRig.update(handTargets, craft, signals, dt);
    },
  };
}

/**
 * TIER 3 — Vortex-9 "Stardust"
 * - Multi-ring obsidian-gold magnetic gimbal wells + levitating Gyro-Orbs
 * - Pulsing harmonic plasma filaments connecting gyro-orbs directly to the hovering gloves
 * - Side holographic Trim (left) & Vortex-Charge/Energy (right) pillars
 * - Under-CRT obsidian Slip & SAS prism bar
 */
function buildStardustCockpit(
  root: THREE.Group,
  crt: CockpitCrtDisplay,
  crtGroup: THREE.Group,
  pilotRig: EmbodiedPilotRig,
  shared: SharedCockpitSystems
): ActiveCockpit {
  const { pbr } = shared;
  const obsidianMat = new THREE.MeshStandardMaterial({
    color: 0x171426,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0038,
    metalness: 0.74,
    roughness: 0.36,
    envMapIntensity: 0.56,
  });
  const t3LeatherMat = new THREE.MeshStandardMaterial({
    color: 0x1f1c2e,
    map: pbr.stitchedLeather.map,
    roughnessMap: pbr.stitchedLeather.roughnessMap,
    bumpMap: pbr.stitchedLeather.bumpMap,
    bumpScale: 0.006,
    metalness: 0.12,
    roughness: 0.78,
    envMapIntensity: 0.34,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xcba656,
    map: pbr.brushedAluminum.map,
    roughnessMap: pbr.brushedAluminum.roughnessMap,
    bumpMap: pbr.brushedAluminum.bumpMap,
    bumpScale: 0.0022,
    emissive: 0x3a2404,
    emissiveIntensity: 0.18,
    metalness: 0.8,
    roughness: 0.32,
    envMapIntensity: 0.58,
  });
  const cyanMat = new THREE.MeshStandardMaterial({
    color: 0x00d8ec,
    emissive: 0x00d8ec,
    emissiveIntensity: 0.48,
    metalness: 0.72,
    roughness: 0.3,
    envMapIntensity: 0.52,
  });

  // Upholster the exposed top of the obsidian cowling, below the CRT lip.
  const deck = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.14, 0.39), t3LeatherMat);
  deck.position.set(0, -0.452, -0.62); // Top = -0.382 <= -0.375!
  deck.receiveShadow = true;
  root.add(deck);

  // Stitched dark-leather rolled brow lip curving cleanly along the obsidian deck edge
  const t3BrowCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.56, -0.384, -0.46),
    new THREE.Vector3(-0.28, -0.38, -0.436),
    new THREE.Vector3(0, -0.379, -0.432),
    new THREE.Vector3(0.28, -0.38, -0.436),
    new THREE.Vector3(0.56, -0.384, -0.46),
  ]);
  const t3BrowLip = new THREE.Mesh(
    new THREE.TubeGeometry(t3BrowCurve, 26, 0.011, 10, false),
    t3LeatherMat
  );
  t3BrowLip.receiveShadow = true;
  t3BrowLip.castShadow = true;
  root.add(t3BrowLip);

  const deckRail = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.007, 0.012), goldMat);
  deckRail.position.set(0, -0.38, -0.435);
  deckRail.receiveShadow = true;
  root.add(deckRail);

  // Riveted 1979 Aerospace Data Placard mounted cleanly on right obsidian deck sill
  const t3DataPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.112, 0.034),
    new THREE.MeshStandardMaterial({
      map: pbr.dashDataPlate,
      metalness: 0.34,
      roughness: 0.54,
      envMapIntensity: 0.4,
    })
  );
  t3DataPlate.position.set(0.415, -0.379, -0.525);
  t3DataPlate.rotation.set(-1.32, -0.2, 0);
  t3DataPlate.receiveShadow = true;
  root.add(t3DataPlate);

  // (Note: T3 hexagonal obsidian-gold curved A-pillars terminating inside bolted mitered corner
  //  gussets are built seamlessly in createPeripheralCockpitHardware!)

  // --- Multi-Ring Obsidian-Gold Magnetic Gimbal Wells + Levitating Gyro-Orbs ---
  const plinthOuterGeo = new THREE.CylinderGeometry(0.095, 0.112, 0.026, 6);
  const plinthInnerGeo = new THREE.CylinderGeometry(0.072, 0.084, 0.022, 6);
  const wellRingOuterGeo = new THREE.TorusGeometry(0.092, 0.0058, 8, 28);
  wellRingOuterGeo.rotateX(Math.PI * 0.5);
  const wellRingMidGeo = new THREE.TorusGeometry(0.072, 0.0046, 8, 24);
  wellRingMidGeo.rotateX(Math.PI * 0.5);
  const wellRingInnerGeo = new THREE.TorusGeometry(0.05, 0.0038, 8, 20);
  wellRingInnerGeo.rotateX(Math.PI * 0.5);
  const emitterLensGeo = new THREE.CylinderGeometry(0.026, 0.032, 0.008, 12);
  const orbCoreGeo = new THREE.OctahedronGeometry(0.036, 1);
  const orbRingAGeo = new THREE.TorusGeometry(0.054, 0.0042, 8, 24);
  const orbRingBGeo = new THREE.TorusGeometry(0.066, 0.0036, 8, 24);
  const orbRingCGeo = new THREE.TorusGeometry(0.044, 0.003, 6, 20);

  const makeGyroWell = (xPos: number, primaryHex: number) => {
    const wellRoot = new THREE.Group();
    wellRoot.position.set(xPos, -0.352, -0.46);
    root.add(wellRoot);

    const plinthOuter = new THREE.Mesh(plinthOuterGeo, obsidianMat);
    plinthOuter.position.y = -0.016;
    plinthOuter.receiveShadow = true;
    const plinthInner = new THREE.Mesh(plinthInnerGeo, obsidianMat);
    plinthInner.position.y = 0.002;
    plinthInner.receiveShadow = true;
    const emitterLens = new THREE.Mesh(
      emitterLensGeo,
      primaryHex === 0x00f5ff ? cyanMat : goldMat
    );
    emitterLens.position.y = 0.014;

    // 3 nested counter-rotating magnetic gimbal well rings
    const wellOuterRing = new THREE.Mesh(wellRingOuterGeo, goldMat);
    wellOuterRing.position.y = 0.018;
    const wellMidRing = new THREE.Mesh(wellRingMidGeo, cyanMat);
    wellMidRing.position.y = 0.028;
    const wellInnerRing = new THREE.Mesh(wellRingInnerGeo, goldMat);
    wellInnerRing.position.y = 0.036;

    wellRoot.add(
      plinthOuter,
      plinthInner,
      emitterLens,
      wellOuterRing,
      wellMidRing,
      wellInnerRing
    );

    // Levitating multi-ring magnetic gyro-orb (disciplined roughness >= 0.30, zero bloom blowout!)
    const orbGroup = new THREE.Group();
    orbGroup.position.set(xPos, -0.22, -0.46);
    const coreMat = new THREE.MeshStandardMaterial({
      color: primaryHex,
      emissive: primaryHex,
      emissiveIntensity: primaryHex === 0xffd166 ? 0.52 : 0.62,
      metalness: 0.72,
      roughness: 0.3,
      envMapIntensity: 0.54,
    });
    const core = new THREE.Mesh(orbCoreGeo, coreMat);
    core.castShadow = true;
    const ringA = new THREE.Mesh(orbRingAGeo, goldMat);
    ringA.castShadow = true;
    const ringB = new THREE.Mesh(orbRingBGeo, cyanMat);
    ringB.rotation.x = Math.PI * 0.5;
    const ringC = new THREE.Mesh(orbRingCGeo, coreMat);
    ringC.rotation.y = Math.PI * 0.5;
    orbGroup.add(core, ringA, ringB, ringC);
    root.add(orbGroup);

    return {
      wellRoot,
      wellOuterRing,
      wellMidRing,
      wellInnerRing,
      orbGroup,
      coreMat,
      ringA,
      ringB,
      ringC,
    };
  };

  const leftWell = makeGyroWell(-0.316, 0x00f5ff);
  const rightWell = makeGyroWell(0.316, 0xffd166);

  // --- Pulsing Harmonic Plasma Filaments connecting Gyro-Orbs directly to Gloves ---
  const FILAMENT_PTS = 10;
  const FILAMENTS_PER_HAND = 3;
  interface FilamentStrand {
    positions: Float32Array;
    attr: THREE.BufferAttribute;
    phase: number;
    arcOffsetX: number;
    arcOffsetY: number;
  }

  const leftFilamentMat = new THREE.LineBasicMaterial({
    color: 0x00f5ff,
    transparent: true,
    opacity: 0.85,
  });
  const rightFilamentMat = new THREE.LineBasicMaterial({
    color: 0xffd166,
    transparent: true,
    opacity: 0.85,
  });

  const makeFilamentSet = (mat: THREE.LineBasicMaterial): FilamentStrand[] => {
    const strands: FilamentStrand[] = [];
    const offsetsX = [-0.022, 0.0, 0.022];
    const offsetsY = [0.016, -0.012, 0.014];
    for (let i = 0; i < FILAMENTS_PER_HAND; i++) {
      const positions = new Float32Array(FILAMENT_PTS * 3);
      const geo = new THREE.BufferGeometry();
      const attr = new THREE.BufferAttribute(positions, 3);
      geo.setAttribute('position', attr);
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      root.add(line);
      strands.push({
        positions,
        attr,
        phase: i * 2.1,
        arcOffsetX: offsetsX[i],
        arcOffsetY: offsetsY[i],
      });
    }
    return strands;
  };

  const leftFilaments = makeFilamentSet(leftFilamentMat);
  const rightFilaments = makeFilamentSet(rightFilamentMat);

  const updateFilaments = (
    strands: FilamentStrand[],
    fromOrb: THREE.Vector3,
    toHand: THREE.Vector3,
    simTime: number,
    amp: number
  ) => {
    for (let s = 0; s < strands.length; s++) {
      const st = strands[s];
      const arr = st.positions;
      for (let p = 0; p < FILAMENT_PTS; p++) {
        const t = p / (FILAMENT_PTS - 1);
        const env = Math.sin(t * Math.PI);
        const wave = Math.sin(t * Math.PI * 3 - simTime * 11 + st.phase);
        const wave2 = Math.cos(t * Math.PI * 2 + simTime * 7.5 + st.phase);

        const px =
          fromOrb.x +
          (toHand.x - fromOrb.x) * t +
          (st.arcOffsetX + wave * amp) * env;
        const py =
          fromOrb.y +
          (toHand.y - fromOrb.y) * t +
          (st.arcOffsetY + wave2 * amp) * env;
        const pz = fromOrb.z + (toHand.z - fromOrb.z) * t;

        const idx = p * 3;
        arr[idx] = px;
        arr[idx + 1] = py;
        arr[idx + 2] = pz;
      }
      st.attr.needsUpdate = true;
    }
  };

  // --- Side Holographic Trim Pillar (Left) & Vortex-Charge Pillar (Right) ---
  // The trim scale sits above the moving gyro, with its datum still
  // visible at full lateral throw. Machined circular obsidian-gold caps,
  // recessed luminous cyan/gold annular bezel rings, translucent sapphire-gold glass (opacity = 0.28),
  // glowing internal graduated scale tick-rings, and active holographic marker discs!
  const pillarCapGeo = new THREE.CylinderGeometry(0.0355, 0.038, 0.012, 20);
  const pillarOuterRimGeo = new THREE.TorusGeometry(0.036, 0.0028, 8, 24);
  pillarOuterRimGeo.rotateX(Math.PI * 0.5);
  const pillarRecessedBezelGeo = new THREE.TorusGeometry(0.0305, 0.0026, 8, 24);
  pillarRecessedBezelGeo.rotateX(Math.PI * 0.5);
  const pillarCrownApertureGeo = new THREE.TorusGeometry(0.0245, 0.0023, 8, 24);
  pillarCrownApertureGeo.rotateX(Math.PI * 0.5);
  const pillarCrownLensGeo = new THREE.CylinderGeometry(0.0225, 0.0225, 0.003, 20);
  const pillarLift = PILLAR.y + 0.242;
  const pillarPedestalStemGeo = new THREE.CylinderGeometry(0.018, 0.024, 0.056 + pillarLift, 16);
  const pillarDeckFlangeGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.012, 20);
  const pillarHoloGeo = new THREE.CylinderGeometry(0.0302, 0.0302, 0.146, 20, 1, true);
  const pillarGuardRodGeo = new THREE.CylinderGeometry(0.0014, 0.0014, 0.148, 8);
  const pillarTickMajorGeo = new THREE.TorusGeometry(0.0258, 0.0019, 6, 24);
  pillarTickMajorGeo.rotateX(Math.PI * 0.5);
  const pillarTickMinorGeo = new THREE.TorusGeometry(0.0248, 0.00125, 6, 22);
  pillarTickMinorGeo.rotateX(Math.PI * 0.5);
  const pillarRingGeo = new THREE.TorusGeometry(0.0318, 0.0028, 8, 24);
  pillarRingGeo.rotateX(Math.PI * 0.5);
  const pillarMarkerDiscGeo = new THREE.CylinderGeometry(0.0246, 0.0246, 0.0032, 20);

  const holoCyanBezelMat = new THREE.MeshStandardMaterial({
    color: 0x3ef6ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.55,
    metalness: 0.45,
    roughness: 0.22,
  });
  const holoGoldBezelMat = new THREE.MeshStandardMaterial({
    color: 0xffe08a,
    emissive: 0xffd166,
    emissiveIntensity: 1.5,
    metalness: 0.5,
    roughness: 0.22,
  });
  const holoCyanTickMat = new THREE.MeshStandardMaterial({
    color: 0x72fbff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.35,
    roughness: 0.2,
  });
  const holoGoldTickMat = new THREE.MeshStandardMaterial({
    color: 0xffe49c,
    emissive: 0xffd166,
    emissiveIntensity: 1.35,
    roughness: 0.2,
  });
  const pillarCrownLensMat = new THREE.MeshStandardMaterial({
    color: 0x0c2440,
    emissive: 0x082a42,
    emissiveIntensity: 0.55,
    metalness: 0.25,
    roughness: 0.12,
  });

  const buildPillarShellHousing = (
    target: THREE.Group,
    bezelMat: THREE.MeshStandardMaterial,
    tickMat: THREE.MeshStandardMaterial
  ) => {
    // Lengthen the stems as the pillar heads rise. Keep the flanges on the deck.
    const deckFlange = new THREE.Mesh(pillarDeckFlangeGeo, obsidianMat);
    deckFlange.position.y = -0.138 - pillarLift;
    const deckRim = new THREE.Mesh(pillarOuterRimGeo, goldMat);
    deckRim.position.y = -0.132 - pillarLift;
    const stem = new THREE.Mesh(pillarPedestalStemGeo, obsidianMat);
    stem.position.y = -0.11 - pillarLift / 2;

    // Circular machined obsidian & brushed-gold top/bottom caps (eliminating flat dark-grey hexagons!)
    const baseCap = new THREE.Mesh(pillarCapGeo, obsidianMat);
    baseCap.position.y = -0.079;
    const topCap = new THREE.Mesh(pillarCapGeo, obsidianMat);
    topCap.position.y = 0.079;
    topCap.rotation.z = Math.PI;

    const baseRim = new THREE.Mesh(pillarOuterRimGeo, goldMat);
    baseRim.position.y = -0.076;
    const topRim = new THREE.Mesh(pillarOuterRimGeo, goldMat);
    topRim.position.y = 0.076;

    // Recessed luminous cyan/gold annular bezel rings seated into both top & bottom collars
    const botBezel = new THREE.Mesh(pillarRecessedBezelGeo, bezelMat);
    botBezel.position.y = -0.0715;
    const topBezel = new THREE.Mesh(pillarRecessedBezelGeo, bezelMat);
    topBezel.position.y = 0.0715;

    // Luminous top aperture ring + sapphire center lens so top view reads as a precision optical gauge
    const crownAperture = new THREE.Mesh(pillarCrownApertureGeo, bezelMat);
    crownAperture.position.y = 0.0852;
    const crownLens = new THREE.Mesh(pillarCrownLensGeo, pillarCrownLensMat);
    crownLens.position.y = 0.0846;

    // Twin slim machined brushed-gold side vernier mullions framing the optical cylinder
    const rodL = new THREE.Mesh(pillarGuardRodGeo, goldMat);
    rodL.position.set(-0.0325, 0, 0);
    const rodR = new THREE.Mesh(pillarGuardRodGeo, goldMat);
    rodR.position.set(0.0325, 0, 0);

    target.add(
      deckFlange,
      deckRim,
      stem,
      baseCap,
      topCap,
      baseRim,
      topRim,
      botBezel,
      topBezel,
      crownAperture,
      crownLens,
      rodL,
      rodR
    );

    // 5 crisp high-contrast glowing internal graduated scale tick-rings
    const tickYs = [-0.056, -0.028, 0, 0.028, 0.056];
    for (const ty of tickYs) {
      const isDatum = ty === 0;
      const tickRing = new THREE.Mesh(
        isDatum ? pillarTickMajorGeo : pillarTickMinorGeo,
        isDatum ? bezelMat : tickMat
      );
      tickRing.position.y = ty;
      target.add(tickRing);
    }
  };

  // Port trim column
  const trimPillar = new THREE.Group();
  trimPillar.position.set(-PILLAR.x, PILLAR.y, PILLAR.z);
  trimPillar.rotation.y = 0.36;
  root.add(trimPillar);

  buildPillarShellHousing(trimPillar, holoCyanBezelMat, holoCyanTickMat);

  const trimHoloMat = new THREE.MeshStandardMaterial({
    color: 0x1ca8ff,
    emissive: 0x1298e8,
    emissiveIntensity: 0.62,
    metalness: 0.16,
    roughness: 0.12,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const trimHoloShell = new THREE.Mesh(pillarHoloGeo, trimHoloMat);

  const trimLevelRingMat = new THREE.MeshStandardMaterial({
    color: 0xffe498,
    emissive: 0xffd166,
    emissiveIntensity: 1.8,
    roughness: 0.18,
  });
  const trimLevelRing = new THREE.Mesh(pillarRingGeo, trimLevelRingMat);

  // Active glowing holographic marker disc riding inside the trim scale cylinder
  const trimMarkerDiscMat = new THREE.MeshStandardMaterial({
    color: 0xffe498,
    emissive: 0xffd166,
    emissiveIntensity: 1.55,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
  });
  const trimMarkerDisc = new THREE.Mesh(pillarMarkerDiscGeo, trimMarkerDiscMat);
  trimLevelRing.add(trimMarkerDisc);

  // Spinning holo wheel ring synced to trimWheelAngle
  const trimSpinHolo = new THREE.Group();
  const trimSpinTorus = new THREE.Mesh(pillarRingGeo, goldMat);
  const trimSpoke = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.0028, 0.0038), goldMat);
  trimSpinHolo.add(trimSpinTorus, trimSpoke);

  trimPillar.add(trimHoloShell, trimLevelRing, trimSpinHolo);

  // Starboard vortex charge
  const vortexPillar = new THREE.Group();
  vortexPillar.position.set(PILLAR.x, PILLAR.y, PILLAR.z);
  vortexPillar.rotation.y = -0.36;
  root.add(vortexPillar);

  buildPillarShellHousing(vortexPillar, holoGoldBezelMat, holoGoldTickMat);

  const vortexHoloMat = new THREE.MeshStandardMaterial({
    color: 0x268ec8,
    emissive: 0xffc858,
    emissiveIntensity: 0.56,
    metalness: 0.16,
    roughness: 0.12,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const vortexHoloShell = new THREE.Mesh(pillarHoloGeo, vortexHoloMat);

  const vortexCoreGeo = new THREE.CylinderGeometry(0.0118, 0.0118, 0.128, 12);
  vortexCoreGeo.translate(0, 0.064, 0);
  const vortexCoreMat = new THREE.MeshStandardMaterial({
    color: 0x00f5ff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.25,
    transparent: true,
    opacity: 0.56,
  });
  const vortexCore = new THREE.Mesh(vortexCoreGeo, vortexCoreMat);
  vortexCore.position.y = -0.064;

  // Active glowing holographic marker disc + bright outer ring tracking live energy/vortex level
  const vortexMarkerDiscMat = new THREE.MeshStandardMaterial({
    color: 0x72fbff,
    emissive: 0x00f5ff,
    emissiveIntensity: 1.65,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
  });
  const vortexMarkerRingMat = new THREE.MeshStandardMaterial({
    color: 0xffe498,
    emissive: 0xffd166,
    emissiveIntensity: 1.75,
    roughness: 0.18,
  });
  const vortexMarkerGroup = new THREE.Group();
  vortexMarkerGroup.position.y = 0;
  const vortexMarkerDisc = new THREE.Mesh(pillarMarkerDiscGeo, vortexMarkerDiscMat);
  const vortexMarkerRing = new THREE.Mesh(pillarRingGeo, vortexMarkerRingMat);
  vortexMarkerGroup.add(vortexMarkerDisc, vortexMarkerRing);

  const vortexSpiralRings: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const r = new THREE.Mesh(pillarTickMinorGeo, i === 1 ? holoGoldBezelMat : holoCyanBezelMat);
    r.position.y = -0.05 + i * 0.05;
    vortexPillar.add(r);
    vortexSpiralRings.push(r);
  }
  vortexPillar.add(vortexHoloShell, vortexCore, vortexMarkerGroup);

  // --- Forward Glareshield Top-Lip Aviation Inclinometer Slip & SAS Prism Bar ---
  const t3SlipBar = new THREE.Group();
  t3SlipBar.position.set(0, -0.352, -0.605);
  t3SlipBar.rotation.x = -0.24;

  // Sculpted obsidian & gold pedestal plinth resting cleanly atop the forward glareshield deck (top = -0.382)
  const t3SlipPlinth = new THREE.Mesh(new THREE.BoxGeometry(0.184, 0.018, 0.026), obsidianMat);
  t3SlipPlinth.position.set(0, -0.018, -0.004);
  t3SlipPlinth.castShadow = true;
  t3SlipPlinth.receiveShadow = true;

  const t3SlipRail = new THREE.Mesh(new THREE.BoxGeometry(0.172, 0.024, 0.020), obsidianMat);
  t3SlipRail.castShadow = true;
  t3SlipRail.receiveShadow = true;

  // Recessed curved optical glass inclinometer fluid tube + brushed-gold end caps & lubber rings
  const t3SlipTubeMat = new THREE.MeshStandardMaterial({
    color: 0x1a283c,
    metalness: 0.26,
    roughness: 0.12,
    transparent: true,
    opacity: 0.38,
  });
  const t3SlipTube = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0102, 0.0102, 0.154, 12),
    t3SlipTubeMat
  );
  t3SlipTube.rotation.z = Math.PI * 0.5;
  t3SlipTube.position.z = 0.007;

  const t3SlipCapGeo = new THREE.CylinderGeometry(0.0124, 0.0124, 0.012, 12);
  t3SlipCapGeo.rotateZ(Math.PI * 0.5);
  const t3SlipCapL = new THREE.Mesh(t3SlipCapGeo, goldMat);
  t3SlipCapL.position.set(-0.080, 0, 0.006);
  t3SlipCapL.castShadow = true;
  const t3SlipCapR = new THREE.Mesh(t3SlipCapGeo, goldMat);
  t3SlipCapR.position.set(0.080, 0, 0.006);
  t3SlipCapR.castShadow = true;

  const t3CageGeo = new THREE.TorusGeometry(0.0112, 0.0015, 6, 14);
  t3CageGeo.rotateY(Math.PI * 0.5);
  const t3CageL = new THREE.Mesh(t3CageGeo, goldMat);
  t3CageL.position.set(-0.013, 0, 0.007);
  const t3CageR = new THREE.Mesh(t3CageGeo, goldMat);
  t3CageR.position.set(0.013, 0, 0.007);

  const t3SlipCenter = new THREE.Mesh(new THREE.BoxGeometry(0.0035, 0.026, 0.022), goldMat);
  const t3SlipBeadMat = new THREE.MeshStandardMaterial({
    color: 0xfff2cf,
    emissive: 0xffd166,
    emissiveIntensity: 1.55,
    roughness: 0.16,
  });
  const t3SlipBead = new THREE.Mesh(new THREE.SphereGeometry(0.0086, 12, 10), t3SlipBeadMat);
  t3SlipBead.position.z = 0.008;
  t3SlipBar.add(
    t3SlipPlinth,
    t3SlipRail,
    t3SlipTube,
    t3SlipCapL,
    t3SlipCapR,
    t3CageL,
    t3CageR,
    t3SlipCenter,
    t3SlipBead
  );
  root.add(t3SlipBar);

  // --- Tutorial Focus Bezels ---
  const focusMap: FocusMap = {};
  const focusCtrl = createFocusController(focusMap);
  const fMat = focusCtrl.focusMat;

  const crtFocus = makeRectFocusBezel(0.372, 0.244, 0.008, fMat);
  crtFocus.position.z = 0.028;
  crtGroup.add(crtFocus);
  focusMap.crt = crtFocus;

  const trimFocus = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.0048, 8, 22), fMat);
  trimFocus.rotation.x = Math.PI * 0.5;
  trimPillar.add(trimFocus);
  focusMap.trim = trimFocus;

  const soarFocus = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.0048, 8, 22), fMat);
  soarFocus.rotation.x = Math.PI * 0.5;
  vortexPillar.add(soarFocus);
  focusMap.soar = soarFocus;

  const rollFocus = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.0052, 8, 28), fMat);
  rollFocus.rotation.x = Math.PI * 0.5;
  rollFocus.position.y = 0.022;
  rightWell.wellRoot.add(rollFocus);
  focusMap.roll = rollFocus;

  const discFocus = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.0048, 8, 24), fMat);
  rightWell.orbGroup.add(discFocus);
  focusMap.disc = discFocus;

  const fpmFocus = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.007, 0.008), fMat);
  fpmFocus.position.set(0, -0.152, -0.69);
  root.add(fpmFocus);
  focusMap.fpm = fpmFocus;

  focusCtrl.setFocus(null, 0);

  // Zero-allocation scratch objects for update()
  const lPos = new THREE.Vector3();
  const rPos = new THREE.Vector3();
  const lRot = new THREE.Euler();
  const rRot = new THREE.Euler();
  const t3TrimPos = new THREE.Vector3(-PILLAR.x + 0.041, PILLAR.y - 0.006, PILLAR.z + 0.114);
  const t3TrimRot = new THREE.Euler(-0.28, 0.36, -0.25);
  const handTargets: HandPoseTargets = {
    leftPos: lPos,
    leftRot: lRot,
    leftGrip: 0.25,
    rightPos: rPos,
    rightRot: rRot,
    rightGrip: 0.25,
    leftTrimTargetPos: t3TrimPos,
    leftTrimTargetRot: t3TrimRot,
    rightThumbFire: 0,
  };
  let fireAnim = 0;
  let vortexPhase = 0;

  return {
    root,
    tier: 'stardust',
    crt,
    pilotRig,
    setMirrorTexture(tex: THREE.Texture) {
      shared.peripherals.setMirrorTexture(tex);
    },
    setRadioRxActive(active: boolean) {
      shared.peripherals.setRadioRxActive(active);
    },
    update(craft: AircraftState, signals: SimSignals, dt: number, climate?: ClimateConfig) {
      crt.update(craft, signals.beatPhase, dt, signals, shared.peripherals.isRadioRxActive());
      focusCtrl.setFocus(signals.tutorialFocus ?? null, signals.simTime);
      shared.gravitometer.update(craft, signals);
      shared.masterWarningPanel.update(craft, signals, dt, climate);
      shared.lighting.update(craft, signals, dt, climate);
      shared.canopyGlass.update(craft, signals, dt, climate);
      shared.peripherals.update(craft, signals, dt, climate);
      shared.exteriorWings.update(craft, signals, dt, climate);

      const sig = clamp(craft.controls.signature ?? 0, 0, 1);
      const thr = clamp(
        (craft.controls.throttleLever ?? craft.controls.throttle) + (craft.aero.boostLevel ?? 0) * 0.14,
        0,
        1.14
      );
      const isGliding = thr < 0.04;
      const jet = jetValve(craft);
      const yaw = jet?.x ?? craft.controls.yaw ?? 0;
      const pitch = jet?.y ?? craft.controls.pitch;
      const lever = leverTravel(jet, thr);
      const hoverBob = Math.sin(signals.simTime * 4.5) * 0.011;
      const sigPulse = 1 + sig * 0.32;

      const fireTarget =
        craft.controls.fireHeld || craft.controls.firePressed || signals.recentDiscFire ? 1 : 0;
      fireAnim += (fireTarget - fireAnim) * Math.min(1, dt * 26);

      // 1. Multi-Ring Magnetic Gimbal Wells & Levitating Gyro-Orbs
      leftWell.wellOuterRing.rotation.y += dt * (isGliding ? 0.75 : 1.4);
      leftWell.wellMidRing.rotation.y -= dt * (isGliding ? 0.95 : 2.5 + thr * 3.5);
      leftWell.wellInnerRing.rotation.y += dt * (3.2 + sig * 5.0);
      leftWell.wellMidRing.rotation.z = -yaw * 0.32;
      leftWell.wellInnerRing.rotation.x = -(lever - 0.5) * 0.28;

      rightWell.wellOuterRing.rotation.y -= dt * 1.5;
      rightWell.wellMidRing.rotation.y += dt * 2.8;
      rightWell.wellInnerRing.rotation.y -= dt * (3.6 + fireAnim * 6.0);
      rightWell.wellMidRing.rotation.z = -craft.controls.roll * 0.32;
      rightWell.wellInnerRing.rotation.x = pitch * 0.28;

      gyroPosition(leftWell.orbGroup.position, signals.simTime, yaw, lever, sig);
      leftWell.ringA.rotation.y += dt * (isGliding ? 0.9 : 2.6 + thr * 4);
      leftWell.ringB.rotation.z -= dt * (3.1 + sig * 8);
      leftWell.ringC.rotation.x += dt * 2.2;
      leftWell.orbGroup.scale.setScalar(sigPulse);
      leftWell.coreMat.emissiveIntensity = isGliding
        ? 0.34 + 0.16 * (0.5 + 0.5 * Math.sin(signals.simTime * 3.8))
        : 0.56 + thr * 0.16;

      rightWell.orbGroup.position.set(
        0.316 + craft.controls.roll * 0.082,
        -0.22 - hoverBob + pitch * 0.062,
        -0.46 - pitch * 0.052
      );
      rightWell.ringA.rotation.x += dt * (3.4 + fireAnim * 6);
      rightWell.ringB.rotation.y += dt * (4.2 + (craft.controls.resonanceLock ? 4 : 0));
      rightWell.ringC.rotation.z -= dt * 3.8;
      rightWell.orbGroup.scale.setScalar(1 + fireAnim * 0.18 - (craft.controls.resonanceLock ? 0.06 : 0));
      rightWell.coreMat.emissiveIntensity = 0.56 + fireAnim * 0.42;

      // 2. Approach the wells from outboard. Maintain a gap from the
      // swelling field so that the fingers and connecting strands read
      // separately even when the pilot closes the left hand completely.
      lPos.set(
        leftWell.orbGroup.position.x - 0.098 - sig * 0.018,
        leftWell.orbGroup.position.y - 0.032,
        leftWell.orbGroup.position.z + 0.062
      );
      rPos.set(
        rightWell.orbGroup.position.x + 0.098 + fireAnim * 0.012,
        rightWell.orbGroup.position.y - 0.032,
        rightWell.orbGroup.position.z + 0.062
      );
      lRot.set(0.12 + sig * 0.1, -0.54, -yaw * 0.35);
      rRot.set(0.12 + pitch * 0.22, 0.54, -craft.controls.roll * 0.43);
      handTargets.leftGrip = 0.24 + sig * 0.48;
      handTargets.rightGrip = 0.24 + (craft.controls.resonanceLock ? 0.48 : 0) + fireAnim * 0.22;
      handTargets.rightThumbFire = fireAnim;

      // 3. Pulsing Harmonic Plasma Filaments connecting orbs directly to gloves!
      const beatAmp = 0.008 + (1 - signals.beatPhase) * 0.011;
      const panel = instruments(signals, craft);
      const stallFlag = panel.stalled || (panel.air && craft.aero.stallMargin < 0.32);
      const leftFilHex = stallFlag
        ? 0xff3ea5
        : sig > 0.28 || craft.aero.soarBoostPulse > 0.2
          ? 0xffd166
          : 0x00f5ff;
      const rightFilHex = stallFlag
        ? 0xff3ea5
        : fireAnim > 0.3 || craft.controls.resonanceLock
          ? 0xffd166
          : 0x00f5ff;

      leftFilamentMat.color.setHex(leftFilHex);
      leftFilamentMat.opacity = 0.65 + (1 - signals.beatPhase) * 0.3 + sig * 0.2;
      rightFilamentMat.color.setHex(rightFilHex);
      rightFilamentMat.opacity = 0.65 + (1 - signals.beatPhase) * 0.3 + fireAnim * 0.25;

      updateFilaments(
        leftFilaments,
        leftWell.orbGroup.position,
        lPos,
        signals.simTime,
        beatAmp + sig * 0.012
      );
      updateFilaments(
        rightFilaments,
        rightWell.orbGroup.position,
        rPos,
        signals.simTime + 1.3,
        beatAmp + fireAnim * 0.012
      );

      // 4. Side Holographic Trim Pillar (Left) & Vortex-Charge Pillar (Right)
      const trimPitch = clamp(craft.controls.trimPitch ?? 0, -1, 1);
      trimLevelRing.position.y = trimPitch * 0.056;
      trimSpinHolo.position.y = trimLevelRing.position.y;
      trimSpinHolo.rotation.y = craft.controls.trimWheelAngle ?? 0;
      const trimActive = (craft.controls.trimRateDir ?? 0) !== 0;
      trimLevelRingMat.emissiveIntensity = trimActive ? 2.25 : 1.55;
      trimMarkerDiscMat.emissiveIntensity = trimActive ? 2.0 : 1.4;

      const energyNorm = clamp(
        0.35 + (craft.aero.energyRate ?? 0) / 36 + craft.aero.laminarFlowScore * 0.45,
        0.15,
        1.0
      );
      const discReady = 1 - clamp((craft.discCooldown ?? 0) / 0.85, 0, 1);
      const vortexFill = clamp(0.2 + energyNorm * 0.65 + discReady * 0.15, 0.15, 1.0);
      vortexCore.scale.y = vortexFill;
      vortexMarkerGroup.position.y = -0.064 + vortexFill * 0.128;
      const vortexHex = stallFlag
        ? 0xff3ea5
        : (craft.aero.energyRate ?? 0) > 3 || sig > 0.25 || craft.aero.soarBoostPulse > 0.2
          ? 0xffd166
          : 0x00f5ff;
      vortexCoreMat.color.setHex(vortexHex);
      vortexCoreMat.emissive.setHex(vortexHex);
      vortexMarkerDiscMat.color.setHex(vortexHex);
      vortexMarkerDiscMat.emissive.setHex(vortexHex);
      vortexMarkerRingMat.color.setHex(stallFlag ? 0xff3ea5 : 0xffe498);
      vortexMarkerRingMat.emissive.setHex(stallFlag ? 0xff3ea5 : 0xffd166);

      vortexPhase =
        (vortexPhase +
          dt * (0.65 + clamp(craft.aero.wakeIntensity ?? 0, 0, 40) * 0.03 + sig * 1.4)) %
        1;
      for (let i = 0; i < vortexSpiralRings.length; i++) {
        const frac = (vortexPhase + i / vortexSpiralRings.length) % 1;
        vortexSpiralRings[i].position.y = -0.062 + frac * 0.124;
        vortexSpiralRings[i].rotation.y += dt * (2.0 + i * 0.8);
      }

      // 5. Glareshield Inclinometer Slip Ball (glowing amber-white, shifting hot-pink on high sideslip)
      const beta = craft.aero.beta ?? 0;
      const t3BallX = clamp(beta * 0.22, -0.062, 0.062);
      t3SlipBead.position.x = t3BallX;
      t3SlipBead.position.y = t3BallX * t3BallX * 0.78 - 0.001;
      const highSlip = Math.abs(beta) > 0.13;
      t3SlipBeadMat.color.setHex(highSlip ? 0xff3ea5 : 0xfff2cf);
      t3SlipBeadMat.emissive.setHex(highSlip ? 0xff3ea5 : 0xffd166);

      pilotRig.update(handTargets, craft, signals, dt);
    },
  };
}
