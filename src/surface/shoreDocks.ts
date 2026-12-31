import { receiveSurfaceLighting, type SurfaceLighting } from '../render/surface/surfaceLighting';
import * as THREE from 'three';
import { CLOUD_WIND_VX, CLOUD_WIND_VZ, type ClimateConfig } from '../sim/climate';
import { clamp } from '../sim/math';
import {
  getDockRampProfile,
  type LandingDockDef,
} from '../sim/surface/shoreDocksData';

export {
  getWorldLandingDocks,
  sampleDockSurface,
  type DockSurfaceSample,
  type LandingDockDef,
  type LandingDockKind,
} from '../sim/surface/shoreDocksData';

interface WindSockHandle {
  pivot: THREE.Object3D;
  hoopMesh: THREE.Mesh;
  tailPivot: THREE.Object3D;
  phaseOffset: number;
  manualUpdated: boolean;
  lastAutoMs: number;
}

interface ShoreDocksUserData {
  docks: readonly LandingDockDef[];
  windSocks: WindSockHandle[];
  updateDocks: (elapsedSec: number, windX?: number, windZ?: number) => void;
  update: (elapsedSec: number, windX?: number, windZ?: number) => void;
}

const DECK_SLAB_THICKNESS = 0.72;
const CURB_WIDTH = 0.56;
const CURB_HEIGHT = 0.16;
const PILING_RADIUS = 0.48;
const PILING_COLLAR_HEIGHT = 0.34;

/**
 * Unit solid ramp wedge spanning x in [-0.5, 0.5], z in [0, 1].
 * Top surface slopes linearly from y = 0 at z = 0 down to y = -1 at z = 1,
 * matching `sampleDockSurface` precisely when scaled by `(widthM, dropM, rampM)`.
 * Solid apron walls extend down to `y = -skirtRatio` so edges never appear paper-thin.
 */
function createUnitRampWedgeGeometry(skirtRatio = 1.65): THREE.BufferGeometry {
  const b = -skirtRatio;
  const positions = new Float32Array([
    // Top sloped face (normal +Y/+Z)
    -0.5, 0, 0,  -0.5, -1, 1,   0.5, -1, 1,
    -0.5, 0, 0,   0.5, -1, 1,   0.5, 0, 0,
    // Bottom face (normal -Y)
    -0.5, b, 0,   0.5, b, 0,    0.5, b, 1,
    -0.5, b, 0,   0.5, b, 1,   -0.5, b, 1,
    // Back face at z=0 (normal -Z)
    -0.5, 0, 0,   0.5, 0, 0,    0.5, b, 0,
    -0.5, 0, 0,   0.5, b, 0,   -0.5, b, 0,
    // Tip face at z=1 (normal +Z)
    -0.5, -1, 1, -0.5, b, 1,    0.5, b, 1,
    -0.5, -1, 1,  0.5, b, 1,    0.5, -1, 1,
    // Left flank at x=-0.5 (normal -X)
    -0.5, 0, 0,  -0.5, b, 0,   -0.5, b, 1,
    -0.5, 0, 0,  -0.5, b, 1,   -0.5, -1, 1,
    // Right flank at x=+0.5 (normal +X)
     0.5, 0, 0,   0.5, -1, 1,   0.5, b, 1,
     0.5, 0, 0,   0.5, b, 1,    0.5, b, 0,
  ]);
  const uvs = new Float32Array([
    0, 0,  0, 1,  1, 1,  0, 0,  1, 1,  1, 0,
    0, 0,  1, 0,  1, 1,  0, 0,  1, 1,  0, 1,
    0, 1,  1, 1,  1, 0,  0, 1,  1, 0,  0, 0,
    0, 1,  0, 0,  1, 0,  0, 1,  1, 0,  1, 1,
    0, 1,  0, 0,  1, 0,  0, 1,  1, 0,  1, 1,
    0, 1,  1, 1,  1, 0,  0, 1,  1, 0,  0, 0,
  ]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Striped retro-1979 aviation wind-sock open-ended tapered fabric tube along `+Z`.
 * Collar opens at `z = 0` (`r = 0.34m`), tapering to `r = 0.14m` at `z = length`.
 */
function createStripedWindSockGeometry(
  length: number,
  rStart: number,
  rEnd: number,
  radialSegments = 10,
  bandCount = 5
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(rEnd, rStart, length, radialSegments, bandCount, true);
  // Align cylinder +Y axis to +Z with collar at origin so yaw rotation points downwind.
  geo.rotateX(Math.PI * 0.5);
  geo.translate(0, 0, length * 0.5);

  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const orange = new THREE.Color('#cf5b24');
  const cream = new THREE.Color('#c8beb0');

  for (let i = 0; i < posAttr.count; i++) {
    const z = posAttr.getZ(i);
    const bandIdx = Math.min(bandCount - 1, Math.max(0, Math.floor((z / length) * bandCount)));
    const c = bandIdx % 2 === 0 ? orange : cream;
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createBrushedAlloyDeckTexture(disposables: Array<{ dispose(): void }>): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.scale(4, 4);
  ctx.fillStyle = '#8b96a0';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle brushed-aluminum streaks
  for (let y = 0; y < 256; y += 2) {
    const shade = 132 + ((y * 37) % 14) - 7;
    ctx.fillStyle = `rgb(${shade}, ${shade + 8}, ${shade + 15})`;
    ctx.fillRect(0, y, 256, 1);
  }

  // Temper variation and inset inspection panels. Keep wear deterministic
  // so switching worlds never repaints the same pad.
  let seed = 79;
  function noise(): number {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (let y = 0; y < 256; y += 64) {
    for (let x = 0; x < 256; x += 64) {
      ctx.fillStyle = 'rgba(22,40,42,' + noise() * 0.24 + ')';
      ctx.fillRect(x, y, 64, 64);
      ctx.fillStyle = '#aeb9b9';
      ctx.fillRect(x + 1, y + 1, 62, 0.6);
      ctx.fillRect(x + 1, y + 1, 0.6, 62);
      // Recessed drainage slots, with a narrow highlight on the lip.
      if (noise() > 0.62) {
        for (let row = 0; row < 5; row++) {
          ctx.fillStyle = '#b2b8af';
          ctx.fillRect(x + 15, y + 10.5 + row * 2.3, 34, 1.4);
          ctx.fillStyle = '#273434';
          ctx.fillRect(x + 15, y + 10 + row * 2.3, 34, 1.2);
        }
      }
    }
  }
  for (let i = 0; i < 4200; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(232,229,211,.18)' : 'rgba(35,22,9,.12)';
    ctx.fillRect(noise() * 256, noise() * 256, 0.2 + 5 * noise() ** 5, 0.32);
  }

  // Modular bolted deck-plate grid seams
  ctx.strokeStyle = 'rgba(42, 49, 58, 0.42)';
  ctx.lineWidth = 0.85;
  for (let p = 0; p < 256; p += 64) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(256, p);
    ctx.stroke();
  }

  // Subtle corner rivets
  ctx.fillStyle = 'rgba(54, 62, 72, 0.55)';
  for (let y = 8; y < 256; y += 64) {
    for (let x = 8; x < 256; x += 64) {
      ctx.fillRect(x, y, 2, 2);
      ctx.fillRect(x + 48, y, 2, 2);
      ctx.fillRect(x, y + 48, 2, 2);
      ctx.fillRect(x + 48, y + 48, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

function createPadMarkingTexture(disposables: Array<{ dispose(): void }>): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.scale(4, 4);
  ctx.clearRect(0, 0, 256, 256);

  // Outer hazard-orange ring (sub-bloom)
  ctx.strokeStyle = '#c86a26';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(128, 128, 108, 0, Math.PI * 2);
  ctx.stroke();

  // Inner weathered warm-cream circle
  ctx.strokeStyle = '#cfc7b6';
  ctx.lineWidth = 5;
  ctx.setLineDash([20, 12]);
  ctx.beginPath();
  ctx.arc(128, 128, 86, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp retro-1979 "H" landing stencil
  ctx.fillStyle = '#d4cbb8';
  ctx.fillRect(88, 76, 18, 104);
  ctx.fillRect(150, 76, 18, 104);
  ctx.fillRect(102, 118, 52, 20);
  // Heading index, paired approach bars and worn gaps in the pad paint.
  for (let i = 0; i < 48; i++) {
    const angle = i * Math.PI / 24;
    const r = i % 4 === 0 ? 8 : 3;
    ctx.strokeStyle = i % 4 === 0 ? '#ede1bd' : '#b9b09b';
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(128 + 102 * Math.cos(angle), 128 + 102 * Math.sin(angle));
    ctx.lineTo(128 + (102 - r) * Math.cos(angle), 128 + (102 - r) * Math.sin(angle));
    ctx.stroke();
  }
  for (let i = 0; i < 980; i++) {
    ctx.clearRect((i * 47.51) % 256, (i * i * 0.773) % 256, 0.5 + (i % 14) * 0.45, 0.34);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  disposables.push(tex);
  return tex;
}

function clampSubBloomColor(hex: string): THREE.Color {
  const col = new THREE.Color(hex);
  const maxLinear = Math.max(col.r, col.g, col.b);
  if (maxLinear > 0.72) {
    col.multiplyScalar(0.72 / maxLinear);
  }
  return col;
}

function applyWindSockPose(
  sock: WindSockHandle,
  elapsedSec: number,
  windX: number,
  windZ: number
): void {
  const speed = Math.hypot(windX, windZ);
  const baseYaw = speed > 1e-4 ? Math.atan2(windX, windZ) : Math.atan2(CLOUD_WIND_VX, CLOUD_WIND_VZ);
  // Subtle crosswind eddy sway around the true downwind bearing.
  const gustYaw =
    Math.sin(elapsedSec * 1.15 + sock.phaseOffset) * 0.1 +
    Math.sin(elapsedSec * 2.45 + sock.phaseOffset * 1.7) * 0.04;
  // Wind speed governs inflation droop (calm air droops downward, breezy stays crisp & horizontal).
  const inflation = clamp(speed / 9.0, 0.28, 1.0);
  const droopRad = (1 - inflation) * 0.72 + Math.sin(elapsedSec * 3.1 + sock.phaseOffset) * 0.05;
  const tailFlutterX =
    Math.sin(elapsedSec * 6.2 + sock.phaseOffset) * (0.09 + 0.06 * inflation) +
    (1 - inflation) * 0.28;
  const tailFlutterY =
    Math.cos(elapsedSec * 4.9 + sock.phaseOffset * 1.3) * (0.08 + 0.05 * inflation);

  sock.pivot.rotation.y = baseYaw + gustYaw;
  sock.hoopMesh.rotation.x = droopRad;
  sock.tailPivot.rotation.x = tailFlutterX;
  sock.tailPivot.rotation.y = tailFlutterY;
}

/**
 * Explicitly advance all animated wind-sock posts in a dock group.
 * Defaults to the world cloud-drift vector `(CLOUD_WIND_VX, CLOUD_WIND_VZ)`.
 */
export function updateShoreDocks(
  group: THREE.Group,
  elapsedSec: number,
  windX = CLOUD_WIND_VX,
  windZ = CLOUD_WIND_VZ
): void {
  const data = group.userData as Partial<ShoreDocksUserData> | undefined;
  const windSocks = data?.windSocks;
  if (!windSocks) return;

  for (let i = 0; i < windSocks.length; i++) {
    const sock = windSocks[i];
    sock.manualUpdated = true;
    applyWindSockPose(sock, elapsedSec, windX, windZ);
  }
}

/**
 * Build instanced, low-draw-call retro-1979 brushed-alloy piers, ramps, pilings,
 * sub-bloom guide strip LEDs, tie-down bollards, and live wind-sock posts for all docks.
 */
export function buildShoreDocksGroup(
  docks: readonly LandingDockDef[],
  climate: ClimateConfig,
  disposables: Array<{ dispose(): void }>,
  lighting?: SurfaceLighting,
): THREE.Group {
  const root = new THREE.Group();
  root.name = 'shore_docks';

  const windSocks: WindSockHandle[] = [];
  const updateFn = (elapsedSec: number, windX = CLOUD_WIND_VX, windZ = CLOUD_WIND_VZ): void => {
    updateShoreDocks(root, elapsedSec, windX, windZ);
  };
  const userData: ShoreDocksUserData = {
    docks,
    windSocks,
    updateDocks: updateFn,
    update: updateFn,
  };
  root.userData = userData;

  if (docks.length === 0) {
    return root;
  }

  // Precompute transform counts for single-pass InstancedMesh allocation.
  const deckCount = docks.length;
  const rampCount = docks.length * 2;
  const padCount = docks.filter((d) => d.kind === 'aircraft_pad').length;
  let pilingCount = 0;
  let curbCount = 0;
  let bollardCount = 0;
  let ledCount = 0;

  const profiles = docks.map(getDockRampProfile);
  for (let i = 0; i < docks.length; i++) {
    const p = profiles[i];
    const dock = docks[i];
    const spanRows = Math.max(2, Math.floor(p.flatLen / 11) + 1);
    // Side pairs along flat deck + extra mid-deck stiffening row for wide aircraft pads.
    pilingCount += spanRows * (dock.widthM >= 24 ? 3 : 2);
    // Two rubbing strips, two longitudinal girders and a cap per pile row.
    curbCount += 4 + spanRows;
    const bollardRows = Math.max(2, Math.floor(p.flatLen / 12) + 1);
    bollardCount += bollardRows * 2;
    // Left & right guide strip LEDs along flat deck + ramp edge markers + centerline lead-in ticks.
    const edgeLedRows = Math.max(4, Math.floor(p.flatLen / 4.2));
    ledCount += edgeLedRows * 2 + 4 + (dock.kind === 'aircraft_pad' ? 4 : 3);
  }

  // --- Shared Geometries (pushed into disposables once) ---
  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const rampWedgeGeo = createUnitRampWedgeGeometry(1.65);
  const pilingGeo = new THREE.CylinderGeometry(PILING_RADIUS, PILING_RADIUS * 1.12, 1, 8);
  const collarGeo = new THREE.CylinderGeometry(PILING_RADIUS * 1.48, PILING_RADIUS * 1.32, PILING_COLLAR_HEIGHT, 10);
  const bollardPostGeo = new THREE.CylinderGeometry(0.22, 0.28, 0.78, 8);
  const bollardCapGeo = new THREE.CylinderGeometry(0.32, 0.24, 0.14, 8);
  const ledStripGeo = new THREE.BoxGeometry(0.26, 0.06, 1.55);
  const padDecalGeo = new THREE.PlaneGeometry(1, 1);
  padDecalGeo.rotateX(-Math.PI * 0.5);
  const mastGeo = new THREE.CylinderGeometry(0.08, 0.13, 6.4, 8);
  const sockFrontGeo = createStripedWindSockGeometry(1.7, 0.34, 0.24, 10, 3);
  const sockTailGeo = createStripedWindSockGeometry(1.5, 0.24, 0.12, 10, 2);
  const sockCollarGeo = new THREE.TorusGeometry(0.34, 0.035, 6, 12);

  disposables.push(
    unitBoxGeo,
    rampWedgeGeo,
    pilingGeo,
    collarGeo,
    bollardPostGeo,
    bollardCapGeo,
    ledStripGeo,
    padDecalGeo,
    mastGeo,
    sockFrontGeo,
    sockTailGeo,
    sockCollarGeo
  );

  // --- Shared Materials (strictly sub-bloom, pushed into disposables once) ---
  const deckTex = createBrushedAlloyDeckTexture(disposables);
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0xc3d0ce,
    ...(deckTex ? { map: deckTex, bumpMap: deckTex, bumpScale: 0.012 } : {}),
    roughness: 0.46,
    metalness: 0.68,
  });

  if (deckTex) {
    // Slab dimensions live in the instance transform. Keep panel spacing
    // physical across narrow piers, wide landing decks and angled aprons.
    deckMat.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `
        #include <uv_vertex>
        vec2 plateScale = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz));
        vMapUv = (uv - 0.5) * plateScale / 6.4;
        vBumpMapUv = vMapUv;
      `);
    };
  }

  receiveSurfaceLighting(deckMat, lighting);
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x2f3740,
    roughness: 0.62,
    metalness: 0.58,
  });

  const hazardMat = new THREE.MeshStandardMaterial({
    color: 0xb87b22,
    roughness: 0.48,
    metalness: 0.35,
  });

  // Instance-colored unlit strips clamped to <= 0.72 linear so bloom pass (threshold 0.94) never blows out.
  const ledMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    toneMapped: true,
  });

  const windSockMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  const padTex = createPadMarkingTexture(disposables);
  const padDecalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    ...(padTex ? { map: padTex } : {}),
    transparent: false,
    alphaTest: padTex ? 0.15 : 0,
    roughness: 0.78,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  receiveSurfaceLighting(padDecalMat, lighting);

  disposables.push(deckMat, steelMat, hazardMat, ledMat, windSockMat, padDecalMat);

  // --- Instanced Meshes ---
  const deckMesh = new THREE.InstancedMesh(unitBoxGeo, deckMat, deckCount);
  deckMesh.name = 'shore_dock_decks';
  deckMesh.receiveShadow = true;
  deckMesh.castShadow = true;

  const rampMesh = new THREE.InstancedMesh(rampWedgeGeo, deckMat, rampCount);
  rampMesh.name = 'shore_dock_ramps';
  rampMesh.receiveShadow = true;
  rampMesh.castShadow = true;

  const pilingMesh = new THREE.InstancedMesh(pilingGeo, steelMat, pilingCount);
  pilingMesh.name = 'shore_dock_pilings';
  pilingMesh.receiveShadow = true;
  pilingMesh.castShadow = true;

  const collarMesh = new THREE.InstancedMesh(collarGeo, steelMat, pilingCount);
  collarMesh.name = 'shore_dock_collars';
  collarMesh.receiveShadow = true;

  const curbMesh = new THREE.InstancedMesh(unitBoxGeo, steelMat, curbCount);
  curbMesh.name = 'shore_dock_curbs';
  curbMesh.receiveShadow = true;
  curbMesh.castShadow = true;

  const bollardPostMesh = new THREE.InstancedMesh(bollardPostGeo, steelMat, bollardCount);
  bollardPostMesh.name = 'shore_dock_bollard_posts';
  bollardPostMesh.castShadow = true;
  bollardPostMesh.receiveShadow = true;

  const bollardCapMesh = new THREE.InstancedMesh(bollardCapGeo, hazardMat, bollardCount);
  bollardCapMesh.name = 'shore_dock_bollard_caps';
  bollardCapMesh.castShadow = true;

  const ledMesh = new THREE.InstancedMesh(ledStripGeo, ledMat, ledCount);
  ledMesh.name = 'shore_dock_guide_leds';

  const mastMesh = new THREE.InstancedMesh(mastGeo, steelMat, docks.length);
  mastMesh.name = 'shore_dock_windsock_masts';
  mastMesh.castShadow = true;

  const padDecalMesh =
    padCount > 0 ? new THREE.InstancedMesh(padDecalGeo, padDecalMat, padCount) : null;
  if (padDecalMesh) {
    padDecalMesh.name = 'shore_dock_pad_markings';
    padDecalMesh.receiveShadow = true;
    padDecalMesh.visible = Boolean(padTex);
    disposables.push(padDecalMesh);
  }
  disposables.push(
    deckMesh,
    rampMesh,
    pilingMesh,
    collarMesh,
    curbMesh,
    bollardPostMesh,
    bollardCapMesh,
    ledMesh,
    mastMesh
  );

  root.add(
    deckMesh,
    rampMesh,
    pilingMesh,
    collarMesh,
    curbMesh,
    bollardPostMesh,
    bollardCapMesh,
    ledMesh,
    mastMesh
  );
  if (padDecalMesh) {
    root.add(padDecalMesh);
  }

  // Scratch math objects reused across all docks (zero per-item GC churn).
  const dummy = new THREE.Matrix4();
  const posTmp = new THREE.Vector3();
  const scaleTmp = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);
  const rampFlipQuat = new THREE.Quaternion().setFromAxisAngle(upAxis, Math.PI);
  const dockQuat = new THREE.Quaternion();
  const rampQuat = new THREE.Quaternion();
  const tiltedQuat = new THREE.Quaternion();
  const tiltAxis = new THREE.Vector3(1, 0, 0);

  let rampIdx = 0;
  let pilingIdx = 0;
  let curbIdx = 0;
  let bollardIdx = 0;
  let ledIdx = 0;
  let padIdx = 0;

  const localToWorld = (
    dock: LandingDockDef,
    cosY: number,
    sinY: number,
    lx: number,
    ly: number,
    lz: number
  ): void => {
    posTmp.set(
      dock.pos.x + lx * cosY + lz * sinY,
      ly,
      dock.pos.z - lx * sinY + lz * cosY
    );
  };

  for (let i = 0; i < docks.length; i++) {
    const dock = docks[i];
    const p = profiles[i];
    const cosY = Math.cos(dock.yawRad);
    const sinY = Math.sin(dock.yawRad);
    dockQuat.setFromAxisAngle(upAxis, dock.yawRad);
    const accent = clampSubBloomColor(dock.accentColorHex);
    const flatCenterZ = 0.5 * (p.flatStartZ + p.flatEndZ);

    // 1. Flat main deck slab (top surface strictly at dock.deckY).
    localToWorld(dock, cosY, sinY, 0, dock.deckY - DECK_SLAB_THICKNESS * 0.5, flatCenterZ);
    scaleTmp.set(dock.widthM, DECK_SLAB_THICKNESS, p.flatLen);
    dummy.compose(posTmp, dockQuat, scaleTmp);
    deckMesh.setMatrixAt(i, dummy);

    // 2. Sloped transition ramps at +Z (water/far) and -Z (land/approach) ends.
    // +Z ramp: origin at flatEndZ, slopes downward toward +halfLen.
    localToWorld(dock, cosY, sinY, 0, dock.deckY, p.flatEndZ);
    scaleTmp.set(dock.widthM, p.waterDropM, p.waterRampM);
    dummy.compose(posTmp, dockQuat, scaleTmp);
    rampMesh.setMatrixAt(rampIdx++, dummy);

    // -Z ramp: origin at flatStartZ, rotated 180° around Y so it slopes downward toward -halfLen.
    localToWorld(dock, cosY, sinY, 0, dock.deckY, p.flatStartZ);
    rampQuat.multiplyQuaternions(dockQuat, rampFlipQuat);
    scaleTmp.set(dock.widthM, p.landDropM, p.landRampM);
    dummy.compose(posTmp, rampQuat, scaleTmp);
    rampMesh.setMatrixAt(rampIdx++, dummy);

    // 3. Low brushed-steel side curbs / rub-rails along both deck flanks.
    for (let s = -1; s <= 1; s += 2) {
      localToWorld(
        dock,
        cosY,
        sinY,
        s * (p.halfWid - CURB_WIDTH * 0.5),
        dock.deckY + CURB_HEIGHT * 0.5,
        flatCenterZ
      );
      scaleTmp.set(CURB_WIDTH, CURB_HEIGHT, p.flatLen);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      curbMesh.setMatrixAt(curbIdx++, dummy);

      // The long stringers sit just under the slab and land on the crossheads.
      localToWorld(dock, cosY, sinY, s * (p.halfWid - .62),
        dock.deckY - DECK_SLAB_THICKNESS - .105, flatCenterZ);
      scaleTmp.set(.33, .24, p.flatLen - .38);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      curbMesh.setMatrixAt(curbIdx++, dummy);
    }

    // 4. Support pilings extending deep into lakebed/fjord floor or dry ground.
    const pilingBottomY =
      climate.waterLevel > -900
        ? Math.min(climate.waterLevel - 26, dock.deckY - 28)
        : dock.deckY - 14;
    const pilingTopY = dock.deckY - DECK_SLAB_THICKNESS * 0.5;
    const pilingHeight = Math.max(4, pilingTopY - pilingBottomY);
    const pilingCenterY = pilingBottomY + pilingHeight * 0.5;
    const collarY = dock.deckY - DECK_SLAB_THICKNESS - PILING_COLLAR_HEIGHT * 0.5;

    const spanRows = Math.max(2, Math.floor(p.flatLen / 11) + 1);
    const xCols: number[] =
      dock.widthM >= 24
        ? [-(p.halfWid - 1.6), 0, p.halfWid - 1.6]
        : [-(p.halfWid - 1.4), p.halfWid - 1.4];

    for (let r = 0; r < spanRows; r++) {
      const t = spanRows === 1 ? 0.5 : r / (spanRows - 1);
      const lz = p.flatStartZ + 1.2 + t * Math.max(0.5, p.flatLen - 2.4);
      localToWorld(dock, cosY, sinY, 0, collarY, lz);
      scaleTmp.set(dock.widthM - .64, PILING_COLLAR_HEIGHT + .03, .56);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      curbMesh.setMatrixAt(curbIdx++, dummy);
      for (let c = 0; c < xCols.length; c++) {
        localToWorld(dock, cosY, sinY, xCols[c], pilingCenterY, lz);
        scaleTmp.set(1, pilingHeight, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        pilingMesh.setMatrixAt(pilingIdx, dummy);

        localToWorld(dock, cosY, sinY, xCols[c], collarY, lz);
        scaleTmp.set(1, 1, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        collarMesh.setMatrixAt(pilingIdx, dummy);
        pilingIdx++;
      }
    }

    // 5. Tie-down mooring bollards along deck perimeter curbs.
    const bollardRows = Math.max(2, Math.floor(p.flatLen / 12) + 1);
    for (let r = 0; r < bollardRows; r++) {
      const t = bollardRows === 1 ? 0.5 : r / (bollardRows - 1);
      const lz = p.flatStartZ + 2.0 + t * Math.max(0.5, p.flatLen - 4.0);
      for (let s = -1; s <= 1; s += 2) {
        const lx = s * (p.halfWid - 0.52);
        localToWorld(dock, cosY, sinY, lx, dock.deckY + CURB_HEIGHT + 0.36, lz);
        scaleTmp.set(1, 1, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        bollardPostMesh.setMatrixAt(bollardIdx, dummy);

        localToWorld(dock, cosY, sinY, lx, dock.deckY + CURB_HEIGHT + 0.78, lz);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        bollardCapMesh.setMatrixAt(bollardIdx, dummy);
        bollardIdx++;
      }
    }

    // 6. Recessed non-blooming landing guide strip LEDs (flanks + ramp guides + centerline).
    const edgeLedRows = Math.max(4, Math.floor(p.flatLen / 4.2));
    for (let r = 0; r < edgeLedRows; r++) {
      const t = (r + 0.5) / edgeLedRows;
      const lz = p.flatStartZ + t * p.flatLen;
      for (let s = -1; s <= 1; s += 2) {
        localToWorld(dock, cosY, sinY, s * (p.halfWid - 1.15), dock.deckY + 0.032, lz);
        scaleTmp.set(1, 1, 1);
        dummy.compose(posTmp, dockQuat, scaleTmp);
        ledMesh.setMatrixAt(ledIdx, dummy);
        ledMesh.setColorAt(ledIdx, accent);
        ledIdx++;
      }
    }

    // Sloped ramp edge LED markers tilted exactly along the ramp plane.
    const waterTiltAngle = Math.atan2(p.waterDropM, p.waterRampM);
    tiltedQuat.setFromAxisAngle(tiltAxis, waterTiltAngle);
    rampQuat.multiplyQuaternions(dockQuat, tiltedQuat);
    const wMidZ = p.flatEndZ + p.waterRampM * 0.5;
    const wMidY = dock.deckY - p.waterDropM * 0.5 + 0.035;
    for (let s = -1; s <= 1; s += 2) {
      localToWorld(dock, cosY, sinY, s * (p.halfWid - 1.15), wMidY, wMidZ);
      scaleTmp.set(1.0, 1.0, Math.min(2.2, p.waterRampM * 0.42));
      dummy.compose(posTmp, rampQuat, scaleTmp);
      ledMesh.setMatrixAt(ledIdx, dummy);
      ledMesh.setColorAt(ledIdx, accent);
      ledIdx++;
    }

    const landTiltAngle = -Math.atan2(p.landDropM, p.landRampM);
    tiltedQuat.setFromAxisAngle(tiltAxis, landTiltAngle);
    rampQuat.multiplyQuaternions(dockQuat, tiltedQuat);
    const lMidZ = p.flatStartZ - p.landRampM * 0.5;
    const lMidY = dock.deckY - p.landDropM * 0.5 + 0.035;
    for (let s = -1; s <= 1; s += 2) {
      localToWorld(dock, cosY, sinY, s * (p.halfWid - 1.15), lMidY, lMidZ);
      scaleTmp.set(1.0, 1.0, Math.min(2.0, p.landRampM * 0.4));
      dummy.compose(posTmp, rampQuat, scaleTmp);
      ledMesh.setMatrixAt(ledIdx, dummy);
      ledMesh.setColorAt(ledIdx, accent);
      ledIdx++;
    }

    // Centerline approach guide strips.
    const centerCount = dock.kind === 'aircraft_pad' ? 4 : 3;
    for (let k = 0; k < centerCount; k++) {
      const t = (k + 0.5) / centerCount;
      const lz = p.flatStartZ + t * p.flatLen;
      localToWorld(dock, cosY, sinY, 0, dock.deckY + 0.03, lz);
      scaleTmp.set(1.6, 1, 0.72);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      ledMesh.setMatrixAt(ledIdx, dummy);
      ledMesh.setColorAt(ledIdx, accent);
      ledIdx++;
    }

    // 7. Aircraft pad landing circle decal.
    if (dock.kind === 'aircraft_pad' && padDecalMesh) {
      const decalSize = Math.min(dock.widthM, p.flatLen) * 0.78;
      // Let polygon offset separate the paint at range. A thick layer cuts
      // through a planted boot and breaks contact at the edge of the H.
      localToWorld(dock, cosY, sinY, 0, dock.deckY + 0.003, flatCenterZ);
      scaleTmp.set(decalSize, 1, decalSize);
      dummy.compose(posTmp, dockQuat, scaleTmp);
      padDecalMesh.setMatrixAt(padIdx++, dummy);
    }

    // 8. Live animated retro-1979 wind-sock post at the water-facing flank corner.
    const sockLx = p.halfWid - 1.05;
    const sockLz = p.flatEndZ - 1.8;
    const sockWx = dock.pos.x + sockLx * cosY + sockLz * sinY;
    const sockWz = dock.pos.z - sockLx * sinY + sockLz * cosY;

    posTmp.set(sockWx, dock.deckY + 3.2, sockWz);
    scaleTmp.set(1, 1, 1);
    dummy.compose(posTmp, dockQuat, scaleTmp);
    mastMesh.setMatrixAt(i, dummy);

    const sockPivot = new THREE.Group();
    sockPivot.name = `windsock_${dock.id}`;
    sockPivot.position.set(sockWx, dock.deckY + 6.32, sockWz);

    const hoopMesh = new THREE.Mesh(sockFrontGeo, windSockMat);
    hoopMesh.castShadow = true;

    const collarRing = new THREE.Mesh(sockCollarGeo, steelMat);
    collarRing.rotation.x = 0;
    hoopMesh.add(collarRing);

    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0, 1.7);
    const tailMesh = new THREE.Mesh(sockTailGeo, windSockMat);
    tailMesh.castShadow = true;
    tailPivot.add(tailMesh);
    hoopMesh.add(tailPivot);

    sockPivot.add(hoopMesh);
    root.add(sockPivot);

    const handle: WindSockHandle = {
      pivot: sockPivot,
      hoopMesh,
      tailPivot,
      phaseOffset: i * 1.9 + dock.pos.x * 0.013,
      manualUpdated: false,
      lastAutoMs: -1,
    };
    applyWindSockPose(handle, 0, CLOUD_WIND_VX, CLOUD_WIND_VZ);

    // Fallback self-animation when host render loop does not explicitly call `updateShoreDocks`.
    hoopMesh.onBeforeRender = () => {
      if (handle.manualUpdated || typeof performance === 'undefined') return;
      const nowMs = performance.now();
      if (Math.abs(nowMs - handle.lastAutoMs) < 8) return;
      handle.lastAutoMs = nowMs;
      applyWindSockPose(handle, nowMs * 0.001, CLOUD_WIND_VX, CLOUD_WIND_VZ);
    };

    windSocks.push(handle);
  }

  deckMesh.instanceMatrix.needsUpdate = true;
  rampMesh.instanceMatrix.needsUpdate = true;
  pilingMesh.instanceMatrix.needsUpdate = true;
  collarMesh.instanceMatrix.needsUpdate = true;
  curbMesh.instanceMatrix.needsUpdate = true;
  bollardPostMesh.instanceMatrix.needsUpdate = true;
  bollardCapMesh.instanceMatrix.needsUpdate = true;
  ledMesh.instanceMatrix.needsUpdate = true;
  if (ledMesh.instanceColor) ledMesh.instanceColor.needsUpdate = true;
  mastMesh.instanceMatrix.needsUpdate = true;
  if (padDecalMesh) padDecalMesh.instanceMatrix.needsUpdate = true;

  return root;
}
