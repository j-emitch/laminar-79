import * as THREE from 'three';
import { WebGLShadowMap } from 'three/src/renderers/webgl/WebGLShadowMap.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createDefaultDossier } from '../src/ai/dossier';
import { WorldRenderer } from '../src/render/worldRenderer';
import { AutoExposureController, AUTO_EXPOSURE_MAX, AUTO_EXPOSURE_MIN, createAutoExposureInput } from '../src/render/autoExposure';
import { FrameGovernor } from '../src/perf/frameGovernor';
import { PlanarReflectionController, REFLECTION_LAYER } from '../src/render/planarReflection';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import { ReentryPlasmaVisual } from '../src/render/reentryPlasma';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import type { QualityTier } from '../src/sim/vehicleMode';
import type { SpeederScene } from '../src/render/speederScene';

function createTestSim(worldId = 'twin_mirrors', pos = vec3(0, 60, 0), vel = vec3(0, 0, -40)) {
  const enc = ENCOUNTERS.find((e) => e.id === worldId) ?? ENCOUNTERS[0];
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...enc,
    encounterId: enc.id,
    expedition: true,
    spawns: [
      {
        id: 'player',
        name: 'Pilot',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
          laminarBoundaryPump: false,
        },
        pos,
        vel,
        autoTrim: true,
      },
    ],
  });
  const signals = sim.step({}, FIXED_DT);
  return { sim, enc, signals, player: sim.getPlayer()! };
}

function makeHC2RendererRig(initialTier: QualityTier = 'ULTRA') {
  const noop = () => {};
  const scene = new THREE.Scene();
  const playerAnchor = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(86, 16 / 9, 0.08, 6500);
  camera.rotation.order = 'YXZ';
  playerAnchor.add(camera);
  scene.add(playerAnchor);

  const cockpitRoot = new THREE.Group();
  const cockpitSunLight = new THREE.DirectionalLight(0xfff4dc, 0.68);
  cockpitSunLight.position.set(-1.1, 1.35, -1.45);
  cockpitSunLight.castShadow = true;
  cockpitSunLight.shadow.mapSize.set(1024, 1024);
  cockpitSunLight.shadow.camera.left = -0.92;
  cockpitSunLight.shadow.camera.right = 0.92;
  cockpitSunLight.shadow.camera.top = 0.92;
  cockpitSunLight.shadow.camera.bottom = -0.92;
  cockpitSunLight.shadow.camera.near = 0.22;
  cockpitSunLight.shadow.camera.far = 4.2;
  cockpitSunLight.shadow.bias = -0.0005;
  cockpitSunLight.shadow.normalBias = 0.005;
  cockpitSunLight.shadow.camera.updateProjectionMatrix();
  const cockpitTarget = new THREE.Object3D();
  cockpitTarget.position.set(0, -0.24, -0.46);
  cockpitRoot.add(cockpitSunLight, cockpitTarget);
  cockpitSunLight.target = cockpitTarget;
  playerAnchor.add(cockpitRoot);

  const sunLight = new THREE.DirectionalLight(0xfff4dc, 1.66);
  sunLight.position.set(-900, 820, -1100);
  sunLight.castShadow = true;
  sunLight.shadow.map = null;
  scene.add(sunLight, sunLight.target);

  const planarReflection = new PlanarReflectionController();
  const reentryPlasma = new ReentryPlasmaVisual();
  playerAnchor.add(reentryPlasma.root);

  const sunShadowMapObj = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
  const cockpitShadowMapObj = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
  const mirrorRT = { tag: 'mirrorRT', dispose: vi.fn() };
  const shadowScratchRT = { tag: 'shadowScratchRT', dispose: vi.fn() };

  const passLog: string[] = [];
  let currentTarget: unknown = null;
  const rendererRender = vi.fn(() => {
    if (currentTarget === mirrorRT) passLog.push('mirrorRT');
    else if (currentTarget === shadowScratchRT) {
      passLog.push('shadowScratchRT');
      if (cockpitSunLight.shadow.map === null) cockpitSunLight.shadow.map = cockpitShadowMapObj;
    } else if (currentTarget === planarReflection.getRenderTarget() && currentTarget !== null) {
      passLog.push('planarReflRT');
    } else {
      passLog.push('mainDirect');
      if (sunLight.shadow.map === null) sunLight.shadow.map = sunShadowMapObj;
    }
  });
  const composerRender = vi.fn(() => {
    passLog.push('composer');
    if (sunLight.shadow.map === null) sunLight.shadow.map = sunShadowMapObj;
  });

  const frameGovernor = {
    qualityTier: initialTier,
    isPinned: false,
    shadowRefreshEveryNFrames: initialTier === 'ULTRA' ? 1 : initialTier === 'HIGH' ? 2 : initialTier === 'BALANCED' ? 3 : 4,
    bloomEnabled: initialTier !== 'PERF',
    targetPixelRatio: 1,
    recordFrame: () => false,
    setQualityTier: vi.fn((tier: QualityTier, pinned?: boolean) => {
      frameGovernor.qualityTier = tier;
      frameGovernor.isPinned = pinned === true;
      frameGovernor.shadowRefreshEveryNFrames =
        tier === 'ULTRA' ? 1 : tier === 'HIGH' ? 2 : tier === 'BALANCED' ? 3 : 4;
      frameGovernor.bloomEnabled = tier !== 'PERF';
      frameGovernor.targetPixelRatio =
        tier === 'ULTRA' ? 1 : tier === 'HIGH' ? 1 : tier === 'BALANCED' ? 1 : 0.85;
    }),
    getPerfSnapshot: noop,
  };

  const terrainHandle = {
    mesh: new THREE.Mesh(),
    uniforms: { uMeshCenterXZ: { value: new THREE.Vector2() } },
    update: vi.fn(),
    setSunShadow: vi.fn(),
    setNearSunShadow: vi.fn(),
    setShadowTapCount: vi.fn(),
    setCausticsChromatic: vi.fn(),
    setPlanarClipPass: vi.fn(),
    setContactOccluders: vi.fn(),
  };
  const waterHandle = {
    mesh: new THREE.Mesh(),
    uniforms: { uMeshCenterXZ: { value: new THREE.Vector2() }, uPlanarReflectionFade: { value: 1 } },
    update: vi.fn(),
    setSunShadow: vi.fn(),
    setNearSunShadow: vi.fn(),
    setShadowTapCount: vi.fn(),
    setCausticsChromatic: vi.fn(),
    setPlanarReflection: vi.fn(),
    setContactOccluders: vi.fn(),
  };
  const biomePropsHandle = {
    meshes: [] as THREE.InstancedMesh[],
    uniformsList: [],
    update: vi.fn(),
    setSunShadow: vi.fn(),
    setShadowTapCount: vi.fn(),
  };
  const scenicLandmarks = {
    group: new THREE.Group(),
    update: vi.fn(),
    setSunShadow: vi.fn(),
    setShadowTapCount: vi.fn(),
    setPlanarClipPass: vi.fn(),
  };
  const cloudDeckHandle = {
    mesh: new THREE.Mesh(),
    strataMeshes: [] as THREE.Mesh[],
    update: vi.fn(),
    setGodRayCount: vi.fn(),
  };
  const arrivals = {
    setAllowPmremBake: vi.fn(),
    setQualityTier: vi.fn(),
    enter: vi.fn(() => undefined),
    stage: vi.fn(),
    dispose: vi.fn(),
  };
  const outerTerrainClipSpy = vi.fn();
  const outerTerrainMesh = new THREE.Mesh();
  outerTerrainMesh.userData.setPlanarClipPass = outerTerrainClipSpy;
  const selectClouds = vi.fn();

  const visorRoot = new THREE.Group();
  const helmetVisor = {
    root: visorRoot,
    update: vi.fn(),
    updateFromLocomotion: vi.fn(),
    renderPass: vi.fn(),
    resetEnvSmoothers: vi.fn(),
    dispose: vi.fn(),
  };
  const kineticStreaksGroup = new THREE.Group();

  const mock = Object.create(WorldRenderer.prototype) as Record<string, unknown>;
  Object.assign(mock, {
    disposed: false,
    lastPerfNowMs: -1,
    viewportWidth: 1280,
    viewportHeight: 720,
    cockpitVisible: true,
    visorVisible: false,
    kineticStreaksVisible: false,
    extCamActive: false,
    extCamPos: new THREE.Vector3(),
    extCamLookAt: new THREE.Vector3(0, 60, -10),
    extCamHasFov: false,
    extCamFovDeg: 72,
    extCamRollRad: 0,
    extCamHasQuat: false,
    extCamQuat: new THREE.Quaternion(),
    extCamNearPlane: null,
    cameraNearOverridden: false,
    prevExtLookAt: new THREE.Vector3(),
    hasPrevExtLookAt: false,
    extFocusVel: new THREE.Vector3(),
    extFocusVelScratch: { x: 0, y: 0, z: 0 },
    extFocusExplicit: false,
    extFocusExplicitPos: new THREE.Vector3(),
    extFocusExplicitVel: new THREE.Vector3(),
    extFocusExplicitAgl: null,
    extFocusExplicitOverWater: null,
    isWebGL2: true,
    maxMsaaSamples: 4,
    activeComposerSamples: initialTier === 'ULTRA' || initialTier === 'HIGH' ? 4 : 0,
    lastAppliedQualityTier: null,
    renderFrameIndex: 0,
    lastRtSlot: 'none',
    sunLightBaseIntensity: 1.66,
    planarReflection,
    planarPrevWeatherVis: false,
    planarPrevWorldInteractVis: false,
    planarPrevCloudStratum1Vis: false,
    planarPrevCloudStratum2Vis: false,
    planarPrevCockpitVis: false,
    aeroSurfaceWakeSuppressed: false,
    planarRenderOpts: null,
    planarOnBeforeRenderFn: null,
    planarOnAfterRenderFn: null,
    lastPlanarFade: 0,
    planarArrivalTime: 0,
    autoExposure: new AutoExposureController(1.02),
    autoExposureInput: createAutoExposureInput(),
    smoothedShadowProbe: 1.0,
    climateAlbedoBrightness: 0.3,
    reentryPlasma,
    externalReentryPlasmaUpdated: false,
    reentryPlasmaScratch: {
      heatFactor: 0,
      machNumber: 0,
      corridorStatus: 'OPTIMAL',
      isVhfBlackout: false,
      dt: FIXED_DT,
      simTime: 0,
      cockpitVisible: true,
    },
    craftWeatheringState: null,
    craftWeatheringInputScratch: null,
    activeParkedCraftMount: null,
    livingEcosystems: null,
    secretSitesVisual: null,
    worldInteractionsVisual: null,
    worldInteractWindScratch: null,
    lastDiscoveredSecretCount: -1,
    speederScene: null,
    fallbackFootprintDecals: null,
    pureFlowMode: false,
    microDetailVisible: true,
    expeditionHorizonScratch: {},
    expeditionHorizonOverride: null,
    planarPrevOuterVisScratch: [],
    activeCanopyUniforms: null,
    renderPaused: false,
    perfMetricsOut: {
      fps: 60, frameMs: 16.67, drawCalls: 120, triangles: 40000,
      pixelRatio: 1, qualityTier: initialTier, geometries: 10, textures: 5,
      renderPaused: false, activeDrawCalls: 120,
      nearCascadeActive: false, planarReflectionActive: false,
    },
    onFootPilot: null,
    firstPersonPilotEnabled: false,
    pilotLocomotionCtx: null,
    externalOnFootPilotUpdated: false,
    lastFallbackWallRunSide: 1,
    defaultPilotPoseParams: {
      leanX: 0, leanZ: 0, crouch: 0, armReach: 0, sailSide: 0, windPull: 0,
      walkPhase: 0, breathRateHz: 0.25, agsmActive: false, boostLevel: 0, airborne: false,
    },
    contactOccludersScratch: {
      leftBoot: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
      rightBoot: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
      craftHull: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
      secondaryBody: { x: 0, y: 0, z: 0, radius: 0, fade: 0 },
    },
    activeStatsScratch: {
      drawCalls: 0, triangles: 0, geometries: 0, textures: 0,
      qualityTier: initialTier, msaaSamples: 4, composerBypassed: false, shadowTapCount: 9,
      planarReflectionActive: false, planarReflectionWidth: 0, planarReflectionHeight: 0,
      planarReflectionFade: 0,
      exposure: 1.02, cockpitVisible: true, visorVisible: false, kineticStreaksVisible: false,
      nearCascadeActive: false, livingEcosystemDrawables: 0, secretSitesDrawables: 0,
      worldInteractionsDrawables: 0, microDetailVisible: true,
    },
    activeClimate: {
      ...ENCOUNTERS.find((e) => e.id === 'twin_mirrors')!.climateConfig,
      hasOcean: true,
      hasRiver: false,
      waterLevel: 0,
    },
    activeCockpit: { root: cockpitRoot, update: noop },
    activeDiscIds: new Set<number>(),
    aeroVisualHints: {},
    aeroVisuals: { update: noop, kineticStreaksGroup },
    ambientWindProbePos: { x: 0, y: 140, z: 0 },
    ambientWindScratch: { x: 0, y: 0, z: 0 },
    arrivals,
    biomePropsHandle,
    bloomPass: { strength: 0.24, enabled: initialTier !== 'PERF', setSize: noop },
    camera,
    cloudDeckHandle,
    cockpitShadowForceRefresh: true,
    cockpitShadowLayerCam: new THREE.PerspectiveCamera(),
    cockpitSunLight,
    cockpitSunLightMode: 'cockpit',
    cockpitSunLightOrigParent: null,
    cockpitSunLightTargetOrigParent: null,
    cockpitSunLightOrigPos: new THREE.Vector3(),
    cockpitSunLightOrigTargetPos: new THREE.Vector3(),
    cockpitSunLightOrigIntensity: 0.68,
    cockpitSunLightOrigColor: new THREE.Color(),
    cockpitSunLightOrigLeft: -0.92,
    cockpitSunLightOrigRight: 0.92,
    cockpitSunLightOrigTop: 0.92,
    cockpitSunLightOrigBottom: -0.92,
    cockpitSunLightOrigNear: 0.22,
    cockpitSunLightOrigFar: 4.2,
    cockpitSunLightOrigBias: -0.0005,
    cockpitSunLightOrigNormalBias: 0.005,
    nearCascadeActive: false,
    nearCascadeHasRendered: false,
    lastNearShadowMatrix: new THREE.Matrix4(),
    lastNearShadowCenter: new THREE.Vector3(),
    nearSunShadowStateOut: {
      shadowMap: null,
      shadowMatrix: new THREE.Matrix4(),
      enabled: false,
      center: { x: 0, y: 0, z: 0 },
      radiusM: 18.0,
    },
    nearOuterVisScratch: [],
    nearStrataVisScratch: [],
    nearPropVisScratch: [],
    composer: { render: composerRender, setPixelRatio: noop, setSize: noop, reset: vi.fn(), passes: [], dispose: vi.fn() },
    composerRtType: THREE.HalfFloatType,
    depths: null,
    discVisualPool: [],
    discVisuals: new Map(),
    dynamicGroup: new THREE.Group(),
    externalMountRoot: new THREE.Group(),
    frameGovernor,
    gateVisuals: new Map(),
    headInput: {},
    headState: {},
    helmetEnvHints: {},
    helmetVisor,
    horizonPlanetVisual: null,
    lastBurstSimTime: -1,
    lastMeasuredDvLongG: 0,
    lastPreparedTargetWorld: null,
    lastPreparedTargetPreset: null,
    lastRenderedSunShadowMatrix: new THREE.Matrix4(),
    lastScrapeBurstTime: -1,
    lastSlingshotBurstTime: -1,
    lastWaterSplashTime: -1,
    leadInRings: [{ group: { visible: false } }, { group: { visible: false } }],
    lerpVec3Into: (out: { x: number; y: number; z: number }, _a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
      out.x = b.x; out.y = b.y; out.z = b.z;
    },
    lockBeamLine: { geometry: new THREE.BufferGeometry() },
    lockBeamMat: { opacity: 0, color: new THREE.Color() },
    mirrorCamera: new THREE.PerspectiveCamera(),
    mirrorFrameCounter: 0,
    mirrorHasRendered: false,
    mirrorOuterVisScratch: [],
    mirrorPropVisScratch: [],
    mirrorRT,
    orbitingPlanetVisuals: [],
    outerTerrainMeshes: [outerTerrainMesh],
    passageSky: null,
    perfSnapshot: {
      fps: 60, frameMs: 16.67, drawCalls: 120, triangles: 40000,
      pixelRatio: 1, qualityTier: initialTier, geometries: 10, textures: 5,
    },
    perfectTimingFovPunch: 0,
    playerAnchor,
    prevHeadSimTime: 0,
    prevHeadVelValid: false,
    prevHeadVelX: 0,
    prevHeadVelY: 0,
    prevHeadVelZ: 0,
    prevTimingGrade: '',
    probeLines: new THREE.Group(),
    radioRxActive: false,
    regions: { prepareTarget: vi.fn() },
    renderer: {
      toneMappingExposure: 1.02,
      shadowMap: { needsUpdate: false },
      info: { reset: vi.fn() },
      getPixelRatio: () => 1,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      getRenderTarget: () => currentTarget,
      setRenderTarget: vi.fn((rt: unknown) => {
        currentTarget = rt;
      }),
      render: rendererRender,
      readPixels: vi.fn(() => {
        throw new Error('gl.readPixels is forbidden in AutoExposure!');
      }),
    },
    ridgeWispUniforms: null,
    rivalVisuals: new Map(),
    scene,
    scenicLandmarks,
    selectClouds,
    scratchCamFwd: new THREE.Vector3(),
    scratchCamWorldPos: new THREE.Vector3(),
    scratchColorA: new THREE.Color(),
    scratchColorB: new THREE.Color(),
    scratchEntityPos: { x: 0, y: 0, z: 0 },
    scratchEntityQuat: { x: 0, y: 0, z: 0, w: 1 },
    scratchFocusPos: new THREE.Vector3(),
    scratchLightRight: new THREE.Vector3(),
    scratchLightUp: new THREE.Vector3(),
    scratchMat4: new THREE.Matrix4(),
    scratchPlayerPos: { x: 0, y: 0, z: 0 },
    scratchPlayerQuat: { x: 0, y: 0, z: 0, w: 1 },
    scratchQuatA: new THREE.Quaternion(),
    scratchQuatB: new THREE.Quaternion(),
    scratchShadowTarget: new THREE.Vector3(),
    scratchVecA: new THREE.Vector3(),
    scratchVecB: new THREE.Vector3(),
    scratchVecC: new THREE.Vector3(),
    scratchVecD: new THREE.Vector3(),
    shadowDummyMat: new THREE.MeshBasicMaterial(),
    shadowForceRefresh: true,
    shadowFrameCounter: 0,
    shadowScratchRT,
    shearMeshes: [],
    skyDome: { update: noop, mesh: { visible: true } },
    skyPhenomena: { update: noop, root: { visible: true } },
    skylabGroup: null,
    slerpQuatInto: (out: { x: number; y: number; z: number; w: number }, _a: unknown, b: { x: number; y: number; z: number; w: number }) => {
      out.x = b.x; out.y = b.y; out.z = b.z; out.w = b.w;
    },
    smoothLongAccelG: 0,
    spawnHitBurst: noop,
    starPoints: null,
    sunDir: new THREE.Vector3(-0.56, 0.48, -0.67).normalize(),
    sunLight,
    surveyVisual: null,
    targetGlanceYaw: 0,
    targetHeadLookPitch: 0,
    targetHeadLookYaw: 0,
    terrainHandle,
    thermalDiamondUniforms: null,
    thermalVisuals: [],
    tidalSaddleGroup: null,
    tidalSaddleHasPos: false,
    tidalSaddleProbe: new THREE.Vector3(),
    tidalSaddleRingMat: null,
    tidalSaddleVisOpacity: 0,
    updateHitBursts: noop,
    updateLocalProbeStreamlines: noop,
    updateVortexVisuals: noop,
    updateWingtipCondensation: noop,
    waterHandle,
    waterfallHandle: null,
    weatherParticlesHandle: null,
    worldGroup: new THREE.Group(),
    worldUp: new THREE.Vector3(0, 1, 0),
    xAxis: new THREE.Vector3(1, 0, 0),
    zAxis: new THREE.Vector3(0, 0, 1),
  });

  // Capture original cockpitSunLight state using the real helper.
  (WorldRenderer.prototype as unknown as {
    configureCockpitShadowLayer: (c: { root: THREE.Group }) => void;
  }).configureCockpitShadowLayer.call(mock, { root: cockpitRoot });

  return {
    wr: mock as unknown as WorldRenderer,
    raw: mock,
    scene,
    camera,
    sunLight,
    cockpitRoot,
    cockpitSunLight,
    planarReflection,
    frameGovernor,
    terrainHandle,
    waterHandle,
    biomePropsHandle,
    scenicLandmarks,
    cloudDeckHandle,
    arrivals,
    outerTerrainClipSpy,
    selectClouds,
    helmetVisor,
    kineticStreaksGroup,
    passLog,
    rendererRender,
    composerRender,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WorldRenderer HC2 Integration', () => {
  it('reduces spray and sparks near the cockpit without changing distant impacts', () => {
    const mesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(.42), new THREE.MeshBasicMaterial(), 256);
    const camera = new THREE.Vector3();
    const mat = new THREE.Matrix4(), centre = new THREE.Vector3(), colour = new THREE.Color();
    const bursts = Object.assign(Object.create(WorldRenderer.prototype), {
      hitBurstMesh: mesh, scratchCamWorldPos: camera,
      scratchEuler: new THREE.Euler(), scratchMat4: new THREE.Matrix4(),
      scratchQuatA: new THREE.Quaternion(), scratchQuatB: new THREE.Quaternion(),
      scratchVecA: new THREE.Vector3(), scratchVecB: new THREE.Vector3(), scratchColorA: new THREE.Color(),
      hitBurstSlots: Array.from({ length: 8 }, () => ({
        active: false, ringMesh: new THREE.Object3D(), ringMat: new THREE.MeshBasicMaterial(),
      })),
      camera: new THREE.PerspectiveCamera(),
    });
    for (const name of ['PosX', 'PosY', 'PosZ', 'VelX', 'VelY', 'VelZ', 'BaseR', 'BaseG', 'BaseB',
      'Size', 'Spin', 'Life', 'MaxLife']) bursts['shard' + name] = new Float32Array(256);
    try {
      // Move the eye through an impact while holding particle time fixed.
      for (const style of ['water_splash', 'terrain_scrape', 'disc_hit']) {
        bursts.spawnHitBurst({ x: 376, y: 43, z: -240 }, style);
        let span = 0;
        for (const d of [0, .6, 2, 3, 5, 8, 12, 16, 30]) {
          camera.set(376, 43 + d, -240);
          bursts.updateHitBursts(0, 1);
          mesh.getMatrixAt(0, mat);
          mesh.getColorAt(0, colour);
          expect(centre.setFromMatrixPosition(mat).toArray()).toEqual([376, 43, -240]);
          expect(mat.getMaxScaleOnAxis()).toBeGreaterThanOrEqual(span);
          span = mat.getMaxScaleOnAxis();
          if (d <= 2) {
            expect(span).toBe(0);
            expect(colour.getHex()).toBe(0);
          }
          for (let i = 0; i < 32; i++) {
            mesh.getMatrixAt(i, mat);
            expect(.42 * mat.getMaxScaleOnAxis()).toBeLessThanOrEqual(.085 * d);
          }
        }
        expect(span).toBeCloseTo(1.45 * bursts.shardSize[0], 5);
        expect(colour.getHex()).not.toBe(0);
        // Cross an expanding ring edge on both horizontal and billboard
        // orientations. The centre and distant views retain full opacity.
        bursts.updateHitBursts(.1, 1.1);
        const { ringMesh, ringMat } = bursts.hitBurstSlots[0];
        const alpha = ringMat.opacity;
        expect(alpha).toBeGreaterThan(.3);
        for (const offset of [0, .7, 1, 1.3, 2]) {
          camera.set(376 + offset * ringMesh.scale.x, 43, -240);
          bursts.updateHitBursts(0, 1.1);
          expect(ringMesh.visible).toBe(offset === 0 || offset === 2);
          expect(ringMat.opacity).toBeCloseTo(ringMesh.visible ? alpha : 0);
        }
        bursts.updateHitBursts(1, 2);
        expect(mesh.visible).toBe(false);
      }
    } finally {
      for (const slot of bursts.hitBurstSlots) slot.ringMat.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
  });

  it.each(['terrain_scrape', 'water_splash'])('consumes a %s position between physics steps', (style) => {
    const rig = makeHC2RendererRig('PERF');
    const { sim, signals, player } = createTestSim('velvet_shear', vec3(101, 162, 14));
    const spawn = vi.fn();
    rig.raw.spawnHitBurst = spawn;
    signals.hitBurstPos = { ...player.pos, z: player.pos.z - 2 };
    signals.recentTerrainScrape = style === 'terrain_scrape';
    signals.recentWaterSplash = style === 'water_splash';
    signals.overWater = true;
    const draw = () => WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 1 / 240);
    draw();
    // A render with no physics step clears edge flags but retains the
    // previous position and timestamp. It must not fire a second effect.
    signals.recentTerrainScrape = false;
    signals.recentWaterSplash = false;
    draw();
    expect(spawn.mock.calls.map(call => call[1])).toEqual([style]);
    // An actual projectile impact at the same place on the next tick still fires.
    signals.simTime += 1 / 120;
    draw();
    expect(spawn.mock.calls.map(call => call[1])).toEqual([style, 'disc_hit']);
  });

  it('uses one local terrain burst and keeps independent disc impacts', () => {
    const rig = makeHC2RendererRig('PERF');
    const { sim, signals, player } = createTestSim('velvet_shear', vec3(101, 162, 14));
    const spawn = vi.fn();
    rig.raw.spawnHitBurst = spawn;
    const hit = { ...player.pos, z: player.pos.z - 2 };
    signals.recentTerrainScrape = true;
    signals.hitBurstPos = hit;
    for (const overWater of [true, false]) {
      spawn.mockClear();
      signals.simTime += .1;
      signals.overWater = overWater;
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, .05);
      expect(spawn.mock.calls).toEqual([[hit, 'terrain_scrape']]);
    }
    for (const kind of ['remote', 'confirmed', 'ring']) {
      spawn.mockClear();
      signals.simTime += .1;
      signals.recentHitConfirm = kind === 'confirmed';
      signals.recentDiscHitRing = kind === 'ring';
      signals.hitBurstPos = kind === 'remote' ? { ...hit, z: 300 } : hit;
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, .05);
      expect(spawn.mock.calls.map(call => call[1])).toEqual([
        kind === 'ring' ? 'ring_target' : 'disc_hit', 'terrain_scrape',
      ]);
    }
  });

  it('supports rollRad, quaternion, and nearPlane clamping (>= 0.12, restore 0.08) in setExternalCameraOverride', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    signals.playerAgl = 50;

    // Tiny nearPlane clamps strictly >= 0.12
    rig.wr.setExternalCameraOverride(true, vec3(10, 8, -20), vec3(10, 8, -40), 90, 0.35, undefined, 0.01);
    expect(rig.camera.near).toBe(0.12);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.camera.near).toBe(0.12);
    const rolledEuler = new THREE.Euler().setFromQuaternion(rig.camera.getWorldQuaternion(new THREE.Quaternion()), 'YXZ');
    expect(rolledEuler.z).toBeCloseTo(0.35, 2);

    // Direct quaternion override applies world orientation verbatim
    const targetQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, -0.45, 0.28, 'YXZ'));
    rig.wr.setExternalCameraOverride(true, vec3(0, 5, 0), undefined, 82, undefined, targetQ, 0.15);
    expect(rig.camera.near).toBe(0.15);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    const appliedQ = rig.camera.getWorldQuaternion(new THREE.Quaternion());
    expect(Math.abs(appliedQ.dot(targetQ))).toBeGreaterThan(0.9999);

    // Clearing restores 0.08 near plane
    rig.wr.setExternalCameraOverride(false);
    expect(rig.camera.near).toBe(0.08);
  });

  it('decouples visorVisible and kineticStreaksVisible from cockpitVisible and delegates updateVisorFromLocomotion', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 30, 0));
    signals.playerAgl = 30;

    rig.wr.setVisorVisible(true);
    rig.wr.setKineticStreaksVisible(true);
    rig.wr.setCockpitVisible(false);

    expect(rig.cockpitRoot.visible).toBe(false);
    expect(rig.helmetVisor.root.visible).toBe(true);
    expect(rig.kineticStreaksGroup.visible).toBe(true);

    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.helmetVisor.update).not.toHaveBeenCalled();
    expect(rig.helmetVisor.renderPass).toHaveBeenCalledTimes(1);

    const tel = sim.getLocomotionVisorTelemetry();
    const camQ = new THREE.Quaternion();
    rig.wr.updateVisorFromLocomotion(tel, camQ, FIXED_DT, signals.simTime, -12);
    expect(rig.helmetVisor.updateFromLocomotion).toHaveBeenCalledWith(
      tel,
      camQ,
      expect.any(THREE.Vector3),
      -12,
      FIXED_DT,
      signals.simTime,
      rig.camera.fov,
      rig.camera.aspect
    );

    rig.wr.setVisorVisible(false);
    rig.wr.setKineticStreaksVisible(false);
    expect(rig.helmetVisor.root.visible).toBe(false);
    expect(rig.kineticStreaksGroup.visible).toBe(false);
  });

  it.each([0, 1])('refreshes Layer %i shadow coverage without a colour view', (layer) => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const renderer = rig.raw.renderer as THREE.WebGLRenderer;
    renderer.sortObjects = true;
    rig.wr.setCockpitVisible(layer === 1);
    rig.sunLight.shadow.map = new THREE.WebGLRenderTarget();
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.raw.lastShadowKind = 'sun';
    rig.raw.mirrorHasRendered = true;
    rig.raw.mirrorFrameCounter = 1;
    rig.raw.cockpitShadowForceRefresh = true;
    vi.spyOn(rig.planarReflection, 'renderIfDue').mockReturnValue(false);

    // Capture the actual scratch camera, including a failure to verify cleanup.
    let view!: THREE.ArrayCamera;
    vi.mocked(renderer.render).mockImplementation((_scene, camera) => {
      if (renderer.getRenderTarget() !== rig.raw.shadowScratchRT) return;
      expect(renderer.sortObjects).toBe(false);
      view = camera as THREE.ArrayCamera;
      throw new Error('interrupt shadow refresh');
    });
    expect(() => rig.wr.render(sim, signals, 1, FIXED_DT)).toThrow('interrupt shadow refresh');
    expect(renderer.sortObjects).toBe(true);
    expect(view.isArrayCamera).toBe(true);
    expect(view.cameras).toHaveLength(0);
    expect(view.layers.mask).toBe(1 << layer);

    // Exercise Three's real shadow transforms, frustum and layer traversal.
    // Only the GPU state and final geometry submission are stubbed.
    const submitted: string[] = [];
    const noop = () => {};
    const renderBufferDirect: THREE.WebGLRenderer['renderBufferDirect'] =
      (_camera, _scene, _geometry, _material, obj) => submitted.push(obj.name);
    const shadowMap = new WebGLShadowMap({
      state: {
        setBlending: noop, setScissorTest: noop, viewport: noop,
        buffers: { color: { setClear: noop }, depth: { setTest: noop } },
      },
      clear: noop, getRenderTarget: () => null, setRenderTarget: noop,
      getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      renderBufferDirect,
    } as unknown as THREE.WebGLRenderer, {
      update: (obj: THREE.Mesh) => obj.geometry,
    } as THREE.WebGLObjects, { maxTextureSize: 1024 } as THREE.WebGLCapabilities);
    shadowMap.enabled = true;
    shadowMap.autoUpdate = false;
    const scene = new THREE.Scene();
    const light = rig.cockpitSunLight;
    light.shadow.autoUpdate = false;
    scene.add(light, light.target);
    const radius = light.shadow.camera.right;
    expect(radius).toBeCloseTo(layer === 0 ? 18 : 0.92);
    const at = (name: string, x: number) => {
      const caster = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
      caster.position.x = x;
      caster.name = name;
      caster.layers.set(layer);
      caster.castShadow = true;
      scene.add(caster);
      return caster;
    };
    at('initial', 0);
    at('other layer', 0).layers.set(1 - layer);
    at('hidden', 0).visible = false;
    at('receiver', 0).castShadow = false;
    at('outside camera', radius * 0.8);
    at('next', radius * 2.5);
    // Face away from every caster. Only the light frustum controls coverage.
    view.position.set(0, 0, -3);
    view.quaternion.identity();
    view.updateMatrixWorld();
    const refresh = (x: number) => {
      light.target.position.set(x, 0, 0);
      light.position.set(x, 0, layer === 0 ? 52 : 2);
      scene.updateMatrixWorld();
      shadowMap.needsUpdate = light.shadow.needsUpdate = true;
      submitted.length = 0;
      shadowMap.render([light], scene, view);
      expect(shadowMap.needsUpdate).toBe(false);
      expect(light.shadow.needsUpdate).toBe(false);
      expect(light.target.position.clone().applyMatrix4(light.shadow.matrix).x).toBeCloseTo(0.5);
    };
    refresh(0);
    expect(submitted).toEqual(['initial', 'outside camera']);
    const first = light.shadow.matrix.clone();
    refresh(radius * 2.5);
    expect(submitted).toEqual(['next']);
    expect(light.shadow.matrix.equals(first)).toBe(false);
    light.shadow.map?.dispose();
    rig.sunLight.shadow.map.dispose();
  });

  it('activates real single-sun dual-cascade ±18m near-CSM (intensity=0) in exterior mode and restores ±0.92m Layer-1 in cockpit', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(12, 40, -18));
    signals.playerAgl = 40;
    const baseTotal = rig.sunLight.intensity;
    const parkourMeshes = {
      setNearSunShadow: vi.fn(),
      setContactOccluders: vi.fn(),
    };
    rig.raw.speederScene = {
      getParkourMeshes: () => parkourMeshes,
      setMicroDetailVisible: vi.fn(),
      getLivingEcosystems: () => null,
    };

    // Switch to exterior -> cockpitSunLight reparents to scene with ±18m Layer-0 frustum & intensity=0 (zero double-lighting!)
    rig.wr.setCockpitVisible(false);
    expect(rig.cockpitSunLight.parent).toBe(rig.scene);
    expect(rig.cockpitSunLight.intensity).toBe(0);
    expect(rig.cockpitSunLight.castShadow).toBe(true);
    expect(rig.cockpitSunLight.layers.mask).toBe(1); // Layer 0 only
    expect(rig.cockpitSunLight.shadow.camera.left).toBeCloseTo(-18, 4);
    expect(rig.cockpitSunLight.shadow.camera.right).toBeCloseTo(18, 4);
    expect(rig.cockpitSunLight.shadow.camera.top).toBeCloseTo(18, 4);
    expect(rig.cockpitSunLight.shadow.camera.bottom).toBeCloseTo(-18, 4);
    expect(rig.sunLight.intensity).toBeCloseTo(baseTotal, 4);
    expect(rig.wr.getActiveSceneStats().nearCascadeActive).toBe(false);
    expect(rig.wr.getPerfMetrics().nearCascadeActive).toBe(false);

    // Frame 0 initializes far sunLight shadow; Frame 1 renders ±18m near-CSM into shadowScratchRT (mutually excluded!)
    rig.wr.setExternalCameraOverride(true, vec3(14.37, 2.0, -7.83), vec3(14.37, 2.0, -20), 75, 0, undefined, 0.13);
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.sunLight.shadow.map).not.toBeNull();
    expect(rig.passLog).not.toContain('shadowScratchRT');

    rig.passLog.length = 0;
    rig.raw.cockpitShadowForceRefresh = true;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.passLog).toContain('shadowScratchRT');
    expect(rig.cockpitSunLight.shadow.map).not.toBeNull();
    expect(rig.cockpitSunLight.intensity).toBe(0);
    expect(rig.wr.getActiveSceneStats().nearCascadeActive).toBe(true);
    expect(rig.wr.getPerfMetrics().nearCascadeActive).toBe(true);

    const nearState = rig.wr.getNearSunShadowState();
    expect(nearState.enabled).toBe(true);
    expect(nearState.shadowMap).toBe(rig.cockpitSunLight.shadow.map!.texture);
    expect(nearState.radiusM).toBe(18);
    expect(rig.terrainHandle.setNearSunShadow).toHaveBeenLastCalledWith(
      rig.cockpitSunLight.shadow.map!.texture,
      expect.any(THREE.Matrix4),
      true,
      expect.objectContaining({ x: expect.any(Number), y: expect.any(Number), z: expect.any(Number) }),
      18
    );
    expect(rig.waterHandle.setNearSunShadow).toHaveBeenLastCalledWith(
      rig.cockpitSunLight.shadow.map!.texture,
      expect.any(THREE.Matrix4),
      true,
      expect.anything(),
      18
    );
    expect(parkourMeshes.setNearSunShadow).toHaveBeenLastCalledWith(
      rig.cockpitSunLight.shadow.map!.texture,
      expect.any(THREE.Matrix4),
      true,
      expect.anything(),
      18
    );
    // Verify uContactOccluders[4] also forwards into parkourMeshes
    expect(parkourMeshes.setContactOccluders).toHaveBeenCalled();

    // Switch back to cockpit -> exact Layer-1 ±0.92m restore and near-cascade disabled cleanly
    rig.wr.setCockpitVisible(true);
    expect(rig.cockpitSunLight.parent).toBe(rig.cockpitRoot);
    expect(rig.cockpitSunLight.shadow.camera.left).toBeCloseTo(-0.92, 4);
    expect(rig.cockpitSunLight.shadow.camera.right).toBeCloseTo(0.92, 4);
    expect(rig.cockpitSunLight.layers.mask).toBe(2); // Layer 1 only
    expect(rig.cockpitSunLight.castShadow).toBe(true);
    expect(rig.sunLight.intensity).toBeCloseTo(baseTotal, 4);
    expect(rig.cockpitSunLight.intensity).toBeCloseTo(0.68, 4);
    expect(rig.wr.getActiveSceneStats().nearCascadeActive).toBe(false);
    expect(rig.wr.getPerfMetrics().nearCascadeActive).toBe(false);
    expect(rig.wr.getNearSunShadowState().enabled).toBe(false);
    expect(parkourMeshes.setNearSunShadow).toHaveBeenLastCalledWith(
      null,
      expect.any(THREE.Matrix4),
      false,
      expect.anything(),
      18
    );
  });

  it('staggers sunShadow, mirrorRT, and planarReflRT, clips Layer-2 targets, uses mean waterLevel, hoists opts, drops selectClouds(reflCam), and obeys tier maxAglM + 40m fade', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 80, 0));
    signals.playerAgl = 80;
    signals.overWater = true;

    const renderIfDueSpy = vi.spyOn(rig.planarReflection, 'renderIfDue');
    const frameRtSets: string[][] = [];
    for (let i = 0; i < 6; i++) {
      rig.passLog.length = 0;
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
      const offscreen = rig.passLog.filter((p) => p !== 'composer' && p !== 'mainDirect');
      // Never run mirrorRT + planarReflRT or shadowScratchRT + planarReflRT together!
      expect(
        !(offscreen.includes('planarReflRT') && (offscreen.includes('mirrorRT') || offscreen.includes('shadowScratchRT')))
      ).toBe(true);
      frameRtSets.push(offscreen);
    }
    expect(frameRtSets.flat()).toContain('planarReflRT');
    expect(frameRtSets.flat()).toContain('mirrorRT');
    expect(frameRtSets.flat()).toContain('shadowScratchRT');
    expect(rig.waterHandle.setPlanarReflection).toHaveBeenCalled();

    // Verify outerTerrainMesh is hidden during planarReflRT and restored afterwards
    const outerMesh = (rig.raw.outerTerrainMeshes as THREE.Mesh[])[0];
    expect(outerMesh.visible).toBe(true);
    let outerVisDuringPlanar: boolean | undefined;
    rig.terrainHandle.setPlanarClipPass.mockImplementation((on: boolean) => {
      if (on) outerVisDuringPlanar = outerMesh.visible;
    });
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(outerVisDuringPlanar).toBe(false);
    expect(outerMesh.visible).toBe(true);

    // Verify Layer-2 clip pass toggled true -> false on terrain, scenicLandmarks, and outerTerrain
    expect(rig.terrainHandle.setPlanarClipPass).toHaveBeenCalledWith(true, -0.5);
    expect(rig.terrainHandle.setPlanarClipPass).toHaveBeenLastCalledWith(false, -0.5);
    expect(rig.scenicLandmarks.setPlanarClipPass).toHaveBeenCalledWith(true, -0.5);
    expect(rig.scenicLandmarks.setPlanarClipPass).toHaveBeenLastCalledWith(false, -0.5);
    expect(rig.outerTerrainClipSpy).toHaveBeenCalledWith(true, -0.5);
    expect(rig.outerTerrainClipSpy).toHaveBeenLastCalledWith(false, -0.5);

    // Verify mean waterLevel (0), NEVER bobbing wave height, passed to renderIfDue
    for (const [opts] of renderIfDueSpy.mock.calls) {
      expect(opts.waterLevel).toBe(0);
    }
    // Verify hoisted opts object reused (zero per-frame heap allocs)
    if (renderIfDueSpy.mock.calls.length >= 2) {
      expect(renderIfDueSpy.mock.calls[0][0]).toBe(renderIfDueSpy.mock.calls[1][0]);
    }
    // Verify selectClouds is NEVER invoked with the planar reflection camera
    for (const [camArg] of rig.selectClouds.mock.calls) {
      expect(camArg).not.toBe(rig.planarReflection.reflectionCamera);
    }

    // ULTRA stays eligible above 260m AGL (maxAglM = Infinity)
    signals.playerAgl = 320;
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.wr.getActiveSceneStats().planarReflectionFade).toBe(1);

    // BALANCED applies 40m fade band [220..260m] and disables above 260m AGL
    rig.frameGovernor.qualityTier = 'BALANCED';
    signals.playerAgl = 240;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    const midFade = rig.wr.getActiveSceneStats().planarReflectionFade ?? 0;
    expect(midFade).toBeGreaterThan(0.2);
    expect(midFade).toBeLessThan(0.8);

    signals.playerAgl = 320;
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.passLog).not.toContain('planarReflRT');
    expect(rig.wr.getActiveSceneStats().planarReflectionFade).toBe(0);
    const lastReflCall = rig.waterHandle.setPlanarReflection.mock.calls.at(-1);
    expect(lastReflCall?.[2]).toBe(false);

    // Switch to PERF -> bypass EffectComposer completely & release planar RT & forward 4 taps to all handles
    rig.frameGovernor.qualityTier = 'PERF';
    signals.playerAgl = 40;
    rig.passLog.length = 0;
    rig.composerRender.mockClear();
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.composerRender).not.toHaveBeenCalled();
    expect(rig.passLog).toContain('mainDirect');
    expect(rig.planarReflection.getRenderTarget()).toBeNull();
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(rig.waterHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(rig.biomePropsHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(rig.scenicLandmarks.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(rig.terrainHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);
  });

  it('blends the first valid planar pass without replaying the fade on resuming flight', () => {
    const rig = makeHC2RendererRig('HIGH');
    const { sim, signals } = createTestSim('velvet_shear', vec3(0, 70, 0));
    signals.overWater = true;
    signals.playerAgl = 46;
    const render = (dt: number) => {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, dt);
      return rig.waterHandle.uniforms.uPlanarReflectionFade.value;
    };
    let valid = 0;
    for (let i = 0; i < 12; i++) {
      const fade = render(1/12);
      if (!rig.planarReflection.hasValidReflection()) {
        expect(fade).toBe(0);
        continue;
      }
      valid++;
      expect(fade).toBeCloseTo(valid === 1 ? 7/27 : valid === 2 ? 20/27 : 1, 6);
    }
    expect(valid).toBeGreaterThan(3);
    rig.wr.resetFrameClock();
    expect(render(0)).toBe(1);
    rig.frameGovernor.qualityTier = 'PERF';
    expect(render(1/60)).toBe(0);
    rig.frameGovernor.qualityTier = 'HIGH';
    let restored = 0;
    for (let i = 0; i < 8 && !restored; i++) restored = render(1/60);
    expect(restored).toBe(1);
  });

  it('drives clamped CPU EV100 auto-exposure from live solar occlusion without readPixels and maps quality tiers to shadow taps & caustics', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 50, 0));
    signals.playerAgl = 50;

    player.aero.directSunlight = 1.0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    const brightExp = (rig.raw.renderer as { toneMappingExposure: number }).toneMappingExposure;
    expect(brightExp).toBeGreaterThanOrEqual(AUTO_EXPOSURE_MIN);
    expect(brightExp).toBeLessThanOrEqual(AUTO_EXPOSURE_MAX);
    expect((rig.raw.renderer as { readPixels: ReturnType<typeof vi.fn> }).readPixels).not.toHaveBeenCalled();
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(9);
    expect(rig.scenicLandmarks.setShadowTapCount).toHaveBeenLastCalledWith(9);
    expect(rig.terrainHandle.setCausticsChromatic).toHaveBeenLastCalledWith(true);
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(true);

    // Move into deep canyon shade -> live shadowProbe adapts exposure upward smoothly
    player.aero.directSunlight = 0.08;
    for (let i = 0; i < 40; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.05);
    }
    const shadedExp = (rig.raw.renderer as { toneMappingExposure: number }).toneMappingExposure;
    expect(shadedExp).toBeGreaterThan(brightExp);
    expect(rig.raw.smoothedShadowProbe as number).toBeLessThan(0.25);

    rig.frameGovernor.qualityTier = 'HIGH';
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(5);
    expect(rig.scenicLandmarks.setShadowTapCount).toHaveBeenLastCalledWith(5);
    expect(rig.terrainHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);

    rig.frameGovernor.qualityTier = 'BALANCED';
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(rig.scenicLandmarks.setShadowTapCount).toHaveBeenLastCalledWith(4);
    expect(rig.terrainHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);
  });

  it('auto-culls speederScene micro detail above 220m AGL in aircraft mode and updates contact occluders & stats', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 260, 0));
    const mockSpeederScene = {
      setPureFlow: vi.fn(),
      setMicroDetailVisible: vi.fn(),
      stampFootprint: vi.fn(() => 7),
      getLivingEcosystems: () => ({ getDrawableCount: () => 4 }),
    } as unknown as SpeederScene;

    rig.wr.attachSpeederScene(mockSpeederScene);
    signals.playerAgl = 260;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mockSpeederScene.setMicroDetailVisible).toHaveBeenLastCalledWith(false);

    signals.playerAgl = 140;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mockSpeederScene.setMicroDetailVisible).toHaveBeenLastCalledWith(true);

    // On-foot boots populate contact occluders & stampFootprint delegates cleanly
    sim.deployOnFoot();
    signals.playerAgl = 1;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    const ocCall = rig.terrainHandle.setContactOccluders.mock.calls.at(-1)?.[0];
    expect(ocCall.leftBoot.radius).toBeGreaterThan(0);
    expect(ocCall.rightBoot.radius).toBeGreaterThan(0);
    expect(rig.wr.stampFootprint({ x: 0, y: 0, z: 0, headingRad: 0, surface: 'sand' })).toBe(7);

    // Pure flow propagation & stats snapshot
    rig.wr.setPureFlowMode(true);
    expect(mockSpeederScene.setPureFlow).toHaveBeenLastCalledWith(true);
    const stats = rig.wr.getActiveSceneStats();
    expect(stats.livingEcosystemDrawables).toBe(4);
    expect(stats.qualityTier).toBe('ULTRA');
    expect(stats.shadowTapCount).toBe(9);
    expect(createDefaultDossier()).toBeTruthy();
  });

  it('reentryPlasma updates cleanly and legacy reentryBow* objects are removed', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 600, 0));
    rig.wr.updateReentryPlasma({ heatFactor: 0.72, machNumber: 3.4, corridorStatus: 'STEEP', isVhfBlackout: true, dt: FIXED_DT, simTime: 2.0 });
    expect((rig.raw.reentryPlasma as ReentryPlasmaVisual).isVisible()).toBe(true);
    expect(rig.raw.reentryBowGroup).toBeUndefined();
    expect(rig.raw.reentryBowMat).toBeUndefined();
    expect(rig.raw.reentryBowLight).toBeUndefined();
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    (rig.raw.reentryPlasma as ReentryPlasmaVisual).dispose();
  });

  it('disposes each light shadow once and releases surviving programs after renderer disposal', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const cockpitLight = rig.cockpitSunLight;
    const cockpitShadowSpy = vi.spyOn(cockpitLight.shadow, 'dispose');
    const cockpitLightSpy = vi.spyOn(cockpitLight, 'dispose');

    (WorldRenderer.prototype as unknown as {
      disposeCockpit: (c: { root: THREE.Group }) => void;
    }).disposeCockpit.call(rig.raw, { root: rig.cockpitRoot });
    expect(cockpitLightSpy).toHaveBeenCalledTimes(1);
    expect(cockpitShadowSpy).toHaveBeenCalledTimes(1);

    const disposeRig = makeHC2RendererRig('ULTRA');
    const cShadowSpy = vi.spyOn(disposeRig.cockpitSunLight.shadow, 'dispose');
    const cLightSpy = vi.spyOn(disposeRig.cockpitSunLight, 'dispose');
    const sShadowSpy = vi.spyOn(disposeRig.sunLight.shadow, 'dispose');
    const sLightSpy = vi.spyOn(disposeRig.sunLight, 'dispose');
    const shadowProgram = { program: {}, destroy: vi.fn() };
    const alreadyReleased = { program: undefined, destroy: vi.fn() };
    const backend = {
      resetState: vi.fn(),
      dispose: vi.fn(),
      info: { programs: [shadowProgram, alreadyReleased] },
    };
    Object.assign(disposeRig.raw, {
      regions: { dispose: vi.fn() },
      arrivals: { dispose: vi.fn() },
      disposeEncounterResources: vi.fn(),
      envMapCache: { disposeAll: vi.fn() },
      aeroVisuals: { dispose: vi.fn() },
      skyDome: { dispose: vi.fn() },
      skyPhenomena: { dispose: vi.fn() },
      bloomPass: { dispose: vi.fn() },
      renderer: backend,
      resonanceRingPool: [],
      hitBurstSlots: [],
      leadInRings: [],
      perimeterPylons: [],
      lockBeamMat: { dispose: vi.fn() },
    });
    WorldRenderer.prototype.dispose.call(disposeRig.raw);
    WorldRenderer.prototype.dispose.call(disposeRig.raw);
    expect(backend.resetState).toHaveBeenCalledExactlyOnceWith();
    expect(backend.dispose).toHaveBeenCalledExactlyOnceWith();
    expect(shadowProgram.destroy).toHaveBeenCalledExactlyOnceWith();
    expect(alreadyReleased.destroy).not.toHaveBeenCalled();
    expect(backend.resetState).toHaveBeenCalledBefore(backend.dispose);
    expect(backend.dispose).toHaveBeenCalledBefore(shadowProgram.destroy);
    expect(cLightSpy).toHaveBeenCalledTimes(1);
    expect(cShadowSpy).toHaveBeenCalledTimes(1);
    expect(sLightSpy).toHaveBeenCalledTimes(1);
    expect(sShadowSpy).toHaveBeenCalledTimes(1);
  });

  it('steps persistent CraftWeatheringState live, pushes to parked craft mounts, and exposes get/set API', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const setWeathering = vi.fn();
    rig.wr.setParkedCraftMount({ setWeathering });

    rig.wr.setCraftWeatheringState({ scorch: 1.4, frost: -0.2, sand: 0.35 });
    expect(rig.wr.getCraftWeatheringState().scorch).toBe(1);
    expect(rig.wr.getCraftWeatheringState().frost).toBe(0);
    expect(rig.wr.getCraftWeatheringState().sand).toBeCloseTo(0.35, 5);
    expect(setWeathering).toHaveBeenLastCalledWith(1, 0, 0, 0.35, 0);

    // Step inside Borealis cold conditions -> frost builds live and pushes to mount
    rig.raw.activeClimate = {
      ...(rig.raw.activeClimate as Record<string, unknown>),
      id: 'polar_aurora',
      seaLevelTempC: -18,
      baseHumidity: 0.85,
      hasOcean: true,
    };
    signals.tempC = -18;
    signals.humidity = 0.85;
    signals.frostOnGlass = 0.8;
    player.aero.reentryHeatFactor = 0;
    for (let i = 0; i < 20; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.2);
    }
    const afterFrost = rig.wr.getCraftWeatheringState();
    expect(afterFrost.frost).toBeGreaterThan(0.25);
    expect(setWeathering.mock.calls.at(-1)?.[1]).toBeCloseTo(afterFrost.frost, 5);
  });

  it('updates mounted worldInteractionsVisual and uses upgraded fallback on-foot pilot pose mapping', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const wiHandle = {
      update: vi.fn(),
      getDrawableCount: () => 5,
      dispose: vi.fn(),
    };
    rig.raw.worldInteractionsVisual = wiHandle;
    const mockPilot = {
      group: new THREE.Group(),
      setFirstPersonMode: vi.fn(),
      setLocomotionContext: vi.fn(),
      update: vi.fn(),
      dispose: vi.fn(),
    };
    rig.raw.onFootPilot = mockPilot;
    sim.deployOnFoot();
    const ofs = sim.getOnFootState() as unknown as Record<string, unknown>;
    ofs.wallRunSide = -1;
    ofs.parkourVerb = 'wall_kick';

    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(wiHandle.update).toHaveBeenCalledTimes(1);
    expect(rig.wr.getActiveSceneStats().worldInteractionsDrawables).toBe(5);
    expect(mockPilot.update).toHaveBeenLastCalledWith(
      'wall_run_left',
      expect.objectContaining({ tierAccentHex: 0x00f5ff }),
      FIXED_DT,
      signals.simTime
    );

    ofs.wallRunSide = 0;
    ofs.parkourVerb = 'none';
    ofs.isCrouching = true;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mockPilot.update).toHaveBeenLastCalledWith(
      'crouching',
      expect.objectContaining({ crouch: 0.85 }),
      FIXED_DT,
      signals.simTime
    );
  });

  it('guards WebGL2 HalfFloat/MSAA composer allocation and forces renderTarget2 samples: 0', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const fakeComposer = {
      renderTarget1: new THREE.WebGLRenderTarget(320, 180, { samples: 4 }),
      renderTarget2: new THREE.WebGLRenderTarget(320, 180, { samples: 4 }),
      readBuffer: null as unknown,
      writeBuffer: null as unknown,
    };
    const rt2Dispose = vi.spyOn(fakeComposer.renderTarget2, 'dispose');
    (WorldRenderer.prototype as unknown as {
      ensureComposerRt2NonMsaa: (c: typeof fakeComposer, w: number, h: number) => void;
    }).ensureComposerRt2NonMsaa.call(rig.raw, fakeComposer, 320, 180);
    expect(rt2Dispose).toHaveBeenCalledTimes(1);
    expect(fakeComposer.renderTarget2.samples).toBe(0);
    expect(fakeComposer.readBuffer).toBe(fakeComposer.renderTarget1);
    expect(fakeComposer.writeBuffer).toBe(fakeComposer.renderTarget2);
    fakeComposer.renderTarget1.dispose();
    fakeComposer.renderTarget2.dispose();

    // Missing EXT_color_buffer_float/half_float falls back to UnsignedByteType
    const glNoFloat = { getExtension: vi.fn(() => null) };
    rig.raw.renderer = {
      ...(rig.raw.renderer as Record<string, unknown>),
      capabilities: { isWebGL2: true, maxSamples: 4 },
      getContext: () => glNoFloat,
    };
    const support = (WorldRenderer.prototype as unknown as {
      probeComposerTargetSupport: () => { isWebGL2: boolean; useHalfFloat: boolean; maxMsaaSamples: number };
    }).probeComposerTargetSupport.call(rig.raw);
    expect(support.useHalfFloat).toBe(false);
    expect(support.isWebGL2).toBe(true);
  });

  it('FrameGovernor fast-steps down on 3 consecutive severe (>100 ms) frames while ignoring isolated hitches', () => {
    const gov = new FrameGovernor({ nativePixelRatio: 2, downCooldownMs: 1500, upCooldownMs: 3500 });
    expect(gov.qualityTier).toBe('ULTRA');

    // Two isolated >100 ms frames followed by a normal frame never drop tier
    expect(gov.recordFrame(180)).toBe(false);
    expect(gov.recordFrame(180)).toBe(false);
    expect(gov.recordFrame(16)).toBe(false);
    expect(gov.qualityTier).toBe('ULTRA');

    // 3 consecutive severe frames step down immediately even during warmup
    expect(gov.recordFrame(150)).toBe(false);
    expect(gov.recordFrame(150)).toBe(false);
    expect(gov.recordFrame(150)).toBe(true);
    expect(gov.qualityTier).toBe('HIGH');

    // Next 3 severe frames step HIGH -> BALANCED, then BALANCED -> PERF (9 total!)
    expect(gov.recordFrame(150)).toBe(false);
    expect(gov.recordFrame(150)).toBe(false);
    expect(gov.recordFrame(150)).toBe(true);
    expect(gov.qualityTier).toBe('BALANCED');

    expect(gov.recordFrame(150)).toBe(false);
    expect(gov.recordFrame(150)).toBe(false);
    expect(gov.recordFrame(150)).toBe(true);
    expect(gov.qualityTier).toBe('PERF');
  });

  it('wires R3-B APIs: zero-alloc horizon scratch, eye/scenery/visor helpers, renderPaused metrics, and spaceTel bloom/collar/moisture', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 180, 0));

    // Zero-alloc horizon params reuse scratch object
    rig.wr.setExpeditionHorizonParams({ sinTheta: 0.97, horizonDipRad: 0.24 });
    const firstRef = rig.raw.expeditionHorizonOverride;
    rig.wr.setExpeditionHorizonParams({ sinTheta: 0.95, karmanFactor: 0.8 });
    expect(rig.raw.expeditionHorizonOverride).toBe(firstRef);
    expect((firstRef as { sinTheta?: number; horizonDipRad?: number }).sinTheta).toBe(0.95);
    expect((firstRef as { horizonDipRad?: number }).horizonDipRad).toBeUndefined();
    rig.wr.setExpeditionHorizonParams(null);
    expect(rig.raw.expeditionHorizonOverride).toBeNull();

    // Visor reset & landing scenery toggle
    rig.wr.resetVisorEnvSmoothers();
    expect(rig.helmetVisor.resetEnvSmoothers).toHaveBeenCalledTimes(1);
    const setVisibleSpy = vi.fn();
    rig.raw.surveyVisual = { setVisible: setVisibleSpy };
    rig.wr.setLandingSceneryVisible(false);
    rig.wr.setLandingSceneryVisible(true);
    expect(setVisibleSpy).toHaveBeenNthCalledWith(1, false);
    expect(setVisibleSpy).toHaveBeenNthCalledWith(2, true);

    // 1P eye helper delegates cleanly when pilot mounted, null otherwise
    const eyeOut = new THREE.Vector3();
    expect(rig.wr.getOnFoot1PEyeWorldPos(eyeOut, -0.3)).toBeNull();
    const getEyeSpy = vi.fn((out: THREE.Vector3) => out.set(1, 2, 3));
    rig.raw.onFootPilot = { group: new THREE.Group(), getFirstPersonEyeWorldPos: getEyeSpy };
    const eyeRes = rig.wr.getOnFoot1PEyeWorldPos(eyeOut, -0.3);
    expect(eyeRes).toBe(eyeOut);
    expect(getEyeSpy).toHaveBeenCalledWith(eyeOut, -0.3);

    // renderPaused / activeDrawCalls reporting
    rig.wr.setRenderPausedFlag(true);
    const pausedMetrics = rig.wr.getPerfMetrics();
    expect(pausedMetrics.renderPaused).toBe(true);
    expect(pausedMetrics.activeDrawCalls).toBe(0);
    rig.wr.setRenderPausedFlag(false);
    const activeMetrics = rig.wr.getPerfMetrics();
    expect(activeMetrics.renderPaused).toBe(false);
    expect(activeMetrics.activeDrawCalls).toBe(activeMetrics.drawCalls);

    // spaceTel wiring: whiteoutBloom -> bloomPass, condensationCollar -> aeroVisuals, canopyMoistureBurst -> canopy uRain/uMist (never uFrost/uIcing)
    const aeroUpdateSpy = vi.fn();
    rig.raw.aeroVisuals = { update: aeroUpdateSpy, kineticStreaksGroup: rig.kineticStreaksGroup };
    const canopyUniforms = {
      uRain: { value: 0.1 },
      uMist: { value: 0.05 },
      uFrost: { value: 0 },
      uIcing: { value: 0 },
    };
    rig.raw.activeCanopyUniforms = canopyUniforms;
    vi.spyOn(sim, 'getSpaceDynamicsTelemetry').mockReturnValue({
      maxQ: { normalizedLoad: 0.95, structuralRumble: 0.4, condensationCollar: 0.77, overstressed: false },
      cloudPunch: {
        initialized: true, prevInCloudFactor: 0.8, prevAltM: 500, inCloudRate: -4,
        whiteoutBloom: 0.9, canopyMoistureBurst: 0.8, breakoutImpulse: 0.9,
        punchedOutThisTick: true, punchedInThisTick: false, lastEvent: 'EXIT_TOP', cooldownSec: 0.1,
      },
      vhfBlackout: { blackoutActive: false, signalLoss: 0, radioStatic: 0, navDrift: 0, plasmaIntensity: 0 },
    } as unknown as ReturnType<typeof sim.getSpaceDynamicsTelemetry>);
    const startBloom = (rig.raw.bloomPass as { strength: number }).strength;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect((rig.raw.bloomPass as { strength: number }).strength).toBeGreaterThan(startBloom);
    expect(aeroUpdateSpy.mock.calls.at(-1)?.[8]).toBeCloseTo(0.77, 5);
    expect(canopyUniforms.uRain.value).toBeCloseTo(0.8 * 0.72, 5);
    expect(canopyUniforms.uMist.value).toBeCloseTo(0.8, 5);
    expect(canopyUniforms.uFrost.value).toBe(0);
    expect(canopyUniforms.uIcing.value).toBe(0);
  });

  it('wires R4-B APIs: setQualityTier, god-rays 20/20/12/0, ArrivalViews PMREM transit gating, orbitLoop troposphere fade, resetOnFootContactPins, planarReflectionActive, and rival emissive cap', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    signals.playerAgl = 60;

    // setQualityTier propagates to FrameGovernor, ArrivalViews, godRays (20/20/12/0), and shadow taps
    rig.wr.setQualityTier('HIGH');
    expect(rig.frameGovernor.setQualityTier).toHaveBeenLastCalledWith('HIGH');
    expect(rig.arrivals.setQualityTier).toHaveBeenLastCalledWith('HIGH');
    expect(rig.cloudDeckHandle.setGodRayCount).toHaveBeenLastCalledWith(20);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(5);

    rig.wr.setQualityTier('BALANCED');
    expect(rig.cloudDeckHandle.setGodRayCount).toHaveBeenLastCalledWith(12);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);

    rig.wr.setQualityTier('PERF');
    expect(rig.cloudDeckHandle.setGodRayCount).toHaveBeenLastCalledWith(0);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);

    rig.wr.setQualityTier('ULTRA');
    expect(rig.cloudDeckHandle.setGodRayCount).toHaveBeenLastCalledWith(20);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(9);

    // ArrivalViews PMREM gating: false on low altitude/grounded, true in upper-atmosphere transit
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.arrivals.setAllowPmremBake).toHaveBeenLastCalledWith(false);
    player.pos.y = 960; // >= 0.65 * 1200
    if (player.flight) {
      player.flight.transit = 1;
      player.flight.targetWorld = 'grand_harmonic';
      player.flight.karmanAltitudeM = 1200;
    }
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.arrivals.setAllowPmremBake).toHaveBeenLastCalledWith(true);

    // orbitLoop fades/hides below 0.65 * karman and fades in above
    const orbitLoop = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ opacity: 0.16, transparent: true }));
    const orbitMat = orbitLoop.material as THREE.LineBasicMaterial;
    rig.raw.orbitingPlanetVisuals = [
      {
        bodyId: 'mock_moon',
        root: new THREE.Group(),
        planetMesh: new THREE.Mesh(),
        planetUniforms: { uTime: { value: 0 }, uPlanetCenter: { value: new THREE.Vector3() } },
        ringUniforms: null,
        shellUniforms: {
          uTime: { value: 0 },
          uBeat: { value: 0 },
          uSlingshotIntensity: { value: 0 },
          uGravityPull: { value: 0 },
        },
        periapsisRingMat: new THREE.MeshBasicMaterial(),
        periapsisRingMesh: new THREE.Mesh(),
        orbitLoop,
        orbitMat,
        radius: 50,
        periapsisShellRadius: 90,
        spinSpeed: 0.1,
      },
    ];
    player.pos.y = 120;
    (rig.raw.scratchCamWorldPos as THREE.Vector3).set(0, 120, 0);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(orbitLoop.visible).toBe(false);
    expect(orbitMat.opacity).toBe(0);

    player.pos.y = 1080;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(orbitLoop.visible).toBe(true);
    expect(orbitMat.opacity).toBeCloseTo(0.16, 4);

    // resetOnFootContactPins delegates safely
    const resetPinSpy = vi.fn();
    rig.wr.resetOnFootContactPins(); // no-op when unmounted
    rig.raw.onFootPilot = { group: new THREE.Group(), resetContactPinState: resetPinSpy };
    rig.wr.resetOnFootContactPins();
    expect(resetPinSpy).toHaveBeenCalledTimes(1);

    // planarReflectionActive exposed honestly on getPerfMetrics()
    expect(rig.wr.getPerfMetrics().planarReflectionActive).toBe(rig.planarReflection.hasValidReflection());

    // createRivalMesh caps legacy emissives <= 0.85 and rim opacity <= 0.85
    const rivalRig = makeHC2RendererRig('ULTRA');
    Object.assign(rivalRig.raw, {
      encounterDisposables: [],
      rivalStrobeGeo: new THREE.TorusGeometry(7.2, 0.34, 4, 8),
      rivalSaucerUpperGeo: new THREE.CylinderGeometry(2.5, 6.1, 1.35, 6),
      rivalSaucerLowerGeo: new THREE.CylinderGeometry(6.1, 2.9, 1.1, 6),
      rivalSaucerDomeGeo: new THREE.IcosahedronGeometry(2.35, 0),
      rivalSaucerCollarGeo: new THREE.TorusGeometry(2.65, 0.24, 4, 8),
      rivalSaucerBumperGeo: new THREE.TorusGeometry(6.1, 0.3, 4, 8),
      rivalSaucerRimTrimGeo: new THREE.TorusGeometry(6.1, 0.1, 4, 8),
      rivalSaucerIntakeGeo: new THREE.TorusGeometry(3.4, 0.2, 4, 8),
      rivalRimLightGeo: new THREE.OctahedronGeometry(0.42, 0),
      rivalPlumeGeo: new THREE.ConeGeometry(1, 1, 6, 2, true),
      rivalChromeMat: new THREE.MeshStandardMaterial(),
      rivalIridescentMat: new THREE.MeshPhysicalMaterial(),
    });
    const rivalVis = (WorldRenderer.prototype as unknown as {
      createRivalMesh: (e: typeof player) => {
        group: THREE.Group;
        rimLightMats: THREE.MeshBasicMaterial[];
      };
    }).createRivalMesh.call(rivalRig.raw, { ...player, id: 'rival_1', tier: 'velvet_saucer' });
    let checkedEmissive = 0;
    rivalVis.group.traverse((obj) => {
      const m = (obj as THREE.Mesh).material;
      if (m instanceof THREE.MeshStandardMaterial && m.emissive.getHex() !== 0) {
        checkedEmissive++;
        expect(m.emissiveIntensity).toBeLessThanOrEqual(0.85);
      }
    });
    expect(checkedEmissive).toBeGreaterThanOrEqual(2);
    for (const rimMat of rivalVis.rimLightMats) {
      expect(rimMat.opacity).toBeLessThanOrEqual(0.85);
    }
  });

  it('gates nearCascadeActive/uHasNearSunShadow on nearCascadeHasRendered and culls large non-occluders during shadowScratchRT pass with exact restore', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 40, 0));
    signals.playerAgl = 40;

    // Pre-populate both shadow maps to simulate returning from cockpit mode with a stale Layer-1 shadow map!
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;

    const nearCasterProp = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    nearCasterProp.castShadow = true;
    nearCasterProp.visible = true;
    const farProp = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    farProp.castShadow = false;
    farProp.visible = true;
    const alreadyHiddenProp = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    alreadyHiddenProp.castShadow = false;
    alreadyHiddenProp.visible = false;
    rig.biomePropsHandle.meshes = [nearCasterProp, farProp, alreadyHiddenProp];

    const cloudStratum = new THREE.Mesh();
    cloudStratum.visible = true;
    rig.cloudDeckHandle.mesh.visible = true;
    rig.cloudDeckHandle.strataMeshes = [cloudStratum];

    const outerMesh = (rig.raw.outerTerrainMeshes as THREE.Mesh[])[0];
    outerMesh.visible = true;
    rig.terrainHandle.mesh.visible = true;
    rig.waterHandle.mesh.visible = true;
    rig.scenicLandmarks.group.visible = true;

    const pilotGroup = new THREE.Group();
    pilotGroup.visible = true;
    rig.raw.onFootPilot = { group: pilotGroup, setFirstPersonMode: vi.fn(), setLocomotionContext: vi.fn(), update: vi.fn(), dispose: vi.fn() };
    sim.deployOnFoot();

    // Capture exact .visible flags during shadowScratchRT render pass
    const visSnapshot: Record<string, boolean> = {};
    rig.rendererRender.mockImplementationOnce(() => {
      visSnapshot.innerTerrain = rig.terrainHandle.mesh.visible;
      visSnapshot.innerWater = rig.waterHandle.mesh.visible;
      visSnapshot.outerTerrain = outerMesh.visible;
      visSnapshot.scenicLandmarks = rig.scenicLandmarks.group.visible;
      visSnapshot.cloudMesh = rig.cloudDeckHandle.mesh.visible;
      visSnapshot.cloudStratum = cloudStratum.visible;
      visSnapshot.farProp = farProp.visible;
      visSnapshot.nearCasterProp = nearCasterProp.visible;
      visSnapshot.pilot = pilotGroup.visible;
      rig.passLog.push('shadowScratchRT');
    });

    // Switching to exterior resets nearCascadeHasRendered -> false even with non-null shadow.map!
    rig.wr.setCockpitVisible(false);
    expect(rig.raw.nearCascadeHasRendered).toBe(false);
    expect(rig.wr.getActiveSceneStats().nearCascadeActive).toBe(false);
    expect(rig.wr.getNearSunShadowState().enabled).toBe(false);

    // Block shadowScratchRT via planar reflection on frame 0 -> nearCascadeActive MUST remain false!
    vi.spyOn(rig.planarReflection, 'renderIfDue').mockReturnValueOnce(true);
    rig.raw.lastRtSlot = 'sunShadow';
    rig.raw.cockpitShadowForceRefresh = false;
    rig.raw.shadowForceRefresh = false;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.nearCascadeHasRendered).toBe(false);
    expect(rig.wr.getActiveSceneStats().nearCascadeActive).toBe(false);
    expect(rig.terrainHandle.setNearSunShadow).toHaveBeenLastCalledWith(
      null,
      expect.any(THREE.Matrix4),
      false,
      expect.anything(),
      18
    );

    // Next frame runs shadowScratchRT -> culls non-occluders, keeps near casters & pilot, restores exact flags, enables near cascade!
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.passLog).toContain('shadowScratchRT');
    expect(visSnapshot).toEqual({
      innerTerrain: false,
      innerWater: false,
      outerTerrain: false,
      scenicLandmarks: false,
      cloudMesh: false,
      cloudStratum: false,
      farProp: false,
      nearCasterProp: true,
      pilot: true,
    });
    expect(rig.terrainHandle.mesh.visible).toBe(true);
    expect(rig.waterHandle.mesh.visible).toBe(true);
    expect(outerMesh.visible).toBe(true);
    expect(rig.scenicLandmarks.group.visible).toBe(true);
    expect(rig.cloudDeckHandle.mesh.visible).toBe(true);
    expect(cloudStratum.visible).toBe(true);
    expect(farProp.visible).toBe(true);
    expect(alreadyHiddenProp.visible).toBe(false);
    expect(nearCasterProp.visible).toBe(true);
    expect(rig.raw.nearCascadeHasRendered).toBe(true);
    expect(rig.wr.getActiveSceneStats().nearCascadeActive).toBe(true);
    expect(rig.wr.getNearSunShadowState().enabled).toBe(true);
  });

  it('uses the local mirror horizon until the first rear view of this world is ready', () => {
    const rig = makeHC2RendererRig('PERF');
    const { sim, signals } = createTestSim('free_flight', vec3(0, 230, 110));
    const uHasTex = { value: 1 };
    const glass = new THREE.ShaderMaterial({ uniforms: { uMirrorTex: { value: null }, uHasTex } });
    rig.cockpitRoot.add(new THREE.Mesh(new THREE.PlaneGeometry(), glass));
    (WorldRenderer.prototype as unknown as { attachMirrorPlasmaVeil: (root: THREE.Group) => void })
      .attachMirrorPlasmaVeil.call(rig.raw, rig.cockpitRoot);
    rig.sunLight.shadow.map = null;
    rig.cockpitSunLight.shadow.map = null;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.mirrorHasRendered).toBe(false);
    expect(uHasTex.value).toBe(0);
    rig.sunLight.shadow.map = new THREE.WebGLRenderTarget(1, 1);
    rig.cockpitSunLight.shadow.map = new THREE.WebGLRenderTarget(1, 1);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.mirrorHasRendered).toBe(true);
    expect(uHasTex.value).toBe(1);
  });

  it('selects the submerged rear view separately before restoring the forward cockpit view', () => {
    const rig = makeHC2RendererRig('HIGH');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 30, 100));
    rig.sunLight.shadow.map = new THREE.WebGLRenderTarget(1, 1);
    rig.cockpitSunLight.shadow.map = new THREE.WebGLRenderTarget(1, 1);
    const shell = new THREE.Sphere(new THREE.Vector3(0, 30, 100), 166);
    const selectView = vi.fn(() => shell);
    const selectGrids = vi.fn();
    rig.raw.depths = { root: new THREE.Group(), update: vi.fn(), selectView };
    rig.raw.selectGrids = selectGrids;
    vi.spyOn(rig.planarReflection, 'renderIfDue').mockReturnValue(false);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.mirrorHasRendered).toBe(true);
    expect(selectView).toHaveBeenNthCalledWith(1, rig.raw.mirrorCamera);
    expect(selectGrids).toHaveBeenNthCalledWith(1, rig.raw.mirrorCamera, shell);
    expect(selectView).toHaveBeenNthCalledWith(2, rig.raw.camera);
    expect(selectGrids).toHaveBeenNthCalledWith(2, rig.raw.camera, shell);
  });

  it('keeps the borrowed water and seabed out of the near-shadow pass and restores the submerged view', () => {
    const rig = makeHC2RendererRig('HIGH');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 30, 100));
    signals.playerAgl = 18;
    sim.deployOnFoot();
    rig.sunLight.shadow.map = new THREE.WebGLRenderTarget(1, 1);
    rig.cockpitSunLight.shadow.map = new THREE.WebGLRenderTarget(1, 1);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(), new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 20));
    rig.raw.depths = { root, update: vi.fn() };
    rig.wr.setCockpitVisible(false);
    rig.raw.nearCascadeHasRendered = false;
    const atShadow: boolean[] = [];
    rig.rendererRender.mockImplementationOnce(() => { atShadow.push(root.visible); });
    vi.spyOn(rig.planarReflection, 'renderIfDue').mockReturnValue(false);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.nearCascadeHasRendered).toBe(true);
    expect(atShadow).toEqual([false]);
    expect(root.visible).toBe(true);
  });

  it('tightens aboveKarmanVacuum to pPos.y > karmanAltitudeM and gates planarReflection off above karmanAltitudeM * 0.85', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 1080, 0));
    if (player.flight) {
      player.flight.karmanAltitudeM = 1200;
    }
    signals.playerAgl = 80;
    signals.overWater = true;
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;

    // 1080m > 0.85 * 1200 (1020m), but <= 1200m: NOT vacuum (sunShadow ready), planar gated OFF!
    rig.raw.lastRtSlot = 'mirrorRT';
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.terrainHandle.setSunShadow).toHaveBeenLastCalledWith(
      rig.sunLight.shadow.map.texture,
      expect.any(THREE.Matrix4),
      true
    );
    expect(rig.passLog).not.toContain('planarReflRT');
    expect(rig.wr.getActiveSceneStats().planarReflectionFade).toBe(0);
    expect(rig.waterHandle.setPlanarReflection.mock.calls.at(-1)?.[2]).toBe(false);

    // 1250m > 1200m (tightened from old 1450m): IS vacuum -> sunShadow disabled cleanly!
    player.pos.y = 1250;
    player.prevPos.y = 1250;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.terrainHandle.setSunShadow).toHaveBeenLastCalledWith(
      rig.sunLight.shadow.map.texture,
      expect.any(THREE.Matrix4),
      false
    );
    expect(rig.wr.getActiveSceneStats().planarReflectionFade).toBe(0);
  });

  it('fades orbital periapsis ring/shell by max(orbitAltFactor, zoneProximity), suppresses calm-cruise probeLines, pins setQualityTier, uses fixed discVisualPool, and forwards reentrySurgeG', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 120, 0));
    if (player.flight) {
      player.flight.karmanAltitudeM = 1200;
    }

    // Attach mock gravity body + orbitingPlanetVisual with shellMesh & uVisibility
    const bodyPos = { x: 0, y: 1200, z: -800 };
    (sim as unknown as { gravity: { bodies: Array<{ id: string; name: string; pos: typeof bodyPos }> } }).gravity = {
      bodies: [{ id: 'pyre_79', name: 'PYRE-79', pos: bodyPos }],
    };
    const shellMesh = new THREE.Mesh();
    const shellUniforms = {
      uTime: { value: 0 },
      uBeat: { value: 0 },
      uSlingshotIntensity: { value: 0 },
      uGravityPull: { value: 0 },
      uVisibility: { value: 1 },
    };
    const periapsisRingMat = new THREE.MeshBasicMaterial({ opacity: 0.5, transparent: true });
    const periapsisRingMesh = new THREE.Mesh(new THREE.BufferGeometry(), periapsisRingMat);
    rig.raw.orbitingPlanetVisuals = [
      {
        bodyId: 'pyre_79',
        root: new THREE.Group(),
        planetMesh: new THREE.Mesh(),
        planetUniforms: { uTime: { value: 0 }, uPlanetCenter: { value: new THREE.Vector3() } },
        ringUniforms: null,
        shellUniforms,
        shellMesh,
        periapsisRingMat,
        periapsisRingMesh,
        radius: 60,
        periapsisShellRadius: 100,
        spinSpeed: 0.1,
      },
    ];

    // Low altitude + far from body -> both ring & shell hidden with 0 opacity/visibility
    (rig.raw.scratchCamWorldPos as THREE.Vector3).set(0, 120, 0);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(shellMesh.visible).toBe(false);
    expect(shellUniforms.uVisibility.value).toBe(0);
    expect(periapsisRingMesh.visible).toBe(false);
    expect(periapsisRingMat.opacity).toBe(0);

    // Low altitude + approaching body inside periapsis shell -> zoneProximity drives smooth fade in
    bodyPos.y = 120;
    bodyPos.z = -50;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(shellMesh.visible).toBe(true);
    expect(shellUniforms.uVisibility.value).toBeCloseTo(1, 3);
    expect(periapsisRingMesh.visible).toBe(true);
    expect(periapsisRingMat.opacity).toBeGreaterThan(0.4);

    // High altitude + far from body -> orbitAltFactor drives full visibility
    bodyPos.y = 2000;
    bodyPos.z = -2000;
    player.pos.y = 1080;
    player.prevPos.y = 1080;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(shellMesh.visible).toBe(true);
    expect(shellUniforms.uVisibility.value).toBeCloseTo(1, 3);
    expect(periapsisRingMesh.visible).toBe(true);
    expect(periapsisRingMat.opacity).toBeGreaterThan(0.14);

    // Calm clear cruise suppresses probeLines; turbulence reveals them smoothly
    const probeGeo = new THREE.BufferGeometry();
    probeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(2 * 3), 3));
    probeGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(2 * 3), 3));
    const probeMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72 });
    const probeLines = new THREE.LineSegments(probeGeo, probeMat);
    rig.raw.probeGeo = probeGeo;
    rig.raw.probeLines = probeLines;
    rig.raw.probeOffsets = [{ angle: 0, radius: 2.5, zPhase: 0.1 }];
    player.flowSample.turbulence = 0.02;
    player.aero.separationX = 1.0;
    player.aero.energyRate = 0.0;
    player.aero.ridgeLift = 0.0;
    player.aero.venturiBoost = 0.0;
    player.aero.slingshotPulse = 0.0;
    player.aero.soarBoostPulse = 0.0;
    player.aero.boostLevel = 0.0;
    player.aero.alpha = 0.02;
    signals.playerRidgeLift = 0;
    signals.playerVenturiBoost = 0;
    signals.playerSlingshotPulse = 0;
    signals.playerBoostLevel = 0;
    (WorldRenderer.prototype as unknown as {
      updateLocalProbeStreamlines: (p: typeof player, s: typeof signals) => void;
    }).updateLocalProbeStreamlines.call(rig.raw, player, signals);
    expect(probeLines.visible).toBe(false);
    expect(probeMat.opacity).toBe(0);

    player.flowSample.turbulence = 0.30;
    player.aero.energyRate = 5.0;
    player.aero.ridgeLift = 4.0;
    signals.playerRidgeLift = 4.0;
    (WorldRenderer.prototype as unknown as {
      updateLocalProbeStreamlines: (p: typeof player, s: typeof signals) => void;
    }).updateLocalProbeStreamlines.call(rig.raw, player, signals);
    expect(probeLines.visible).toBe(false);
    expect(probeMat.opacity).toBe(0);

    player.flowSample.turbulence = 0.55;
    (WorldRenderer.prototype as unknown as {
      updateLocalProbeStreamlines: (p: typeof player, s: typeof signals) => void;
    }).updateLocalProbeStreamlines.call(rig.raw, player, signals);
    expect(probeLines.visible).toBe(true);
    expect(probeMat.opacity).toBeCloseTo(0.36, 4);

    player.flowSample.turbulence = 0.72;
    (WorldRenderer.prototype as unknown as {
      updateLocalProbeStreamlines: (p: typeof player, s: typeof signals) => void;
    }).updateLocalProbeStreamlines.call(rig.raw, player, signals);
    expect(probeLines.visible).toBe(true);
    expect(probeMat.opacity).toBeCloseTo(0.72, 4);

    // setQualityTier forwards pinned flag (both mock spy and real FrameGovernor)
    rig.wr.setQualityTier('ULTRA', true);
    expect(rig.frameGovernor.setQualityTier).toHaveBeenLastCalledWith('ULTRA', true);
    rig.wr.setQualityTier('HIGH', false);
    expect(rig.frameGovernor.setQualityTier).toHaveBeenLastCalledWith('HIGH', false);
    const realGov = new FrameGovernor({ nativePixelRatio: 1 });
    rig.raw.frameGovernor = realGov;
    rig.wr.setQualityTier('ULTRA', true);
    expect(realGov.isPinned).toBe(true);
    for (let i = 0; i < 6; i++) {
      expect(realGov.recordFrame(250)).toBe(false);
    }
    expect(realGov.qualityTier).toBe('ULTRA');

    // Empty fixed discVisualPool never allocates lazy BufferGeometry
    rig.raw.frameGovernor = rig.frameGovernor;
    rig.raw.discVisualPool = [];
    rig.raw.discVisuals = new Map();
    sim.projectiles.push({
      id: 99,
      ownerId: player.id,
      pos: vec3(0, 100, -10),
      prevPos: vec3(0, 100, -10),
      vel: vec3(0, 0, -50),
      spinAxis: vec3(0, 1, 0),
      spinRate: 12,
      radius: 1.5,
      age: 0,
      maxAge: 4,
      overdrive: false,
      trail: [],
    } as unknown as (typeof sim.projectiles)[number]);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect((rig.raw.discVisuals as Map<number, unknown>).size).toBe(0);
    sim.projectiles.length = 0;

    // reentrySurgeG forwarded from spaceTel.reentryForces.gLoadHint into headInput
    vi.spyOn(sim, 'getSpaceDynamicsTelemetry').mockReturnValue({
      maxQ: { normalizedLoad: 0.1, structuralRumble: 0, condensationCollar: 0, overstressed: false },
      cloudPunch: {
        initialized: true, prevInCloudFactor: 0, prevAltM: 500, inCloudRate: 0,
        whiteoutBloom: 0, canopyMoistureBurst: 0, breakoutImpulse: 0,
        punchedOutThisTick: false, punchedInThisTick: false, lastEvent: 'NONE', cooldownSec: 0,
      },
      vhfBlackout: { blackoutActive: false, signalLoss: 0, radioStatic: 0, navDrift: 0, plasmaIntensity: 0 },
      reentryForces: { dragSurgeAccel: 18, skipLiftAccel: 6, heatDelta: 0.2, gLoadHint: 2.35 },
    } as unknown as ReturnType<typeof sim.getSpaceDynamicsTelemetry>);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect((rig.raw.headInput as { reentrySurgeG?: number }).reentrySurgeG).toBeCloseTo(2.35, 5);
  });

  it('prewarms ribbons, leadInRings, aeroVisuals, and reentryPlasma on layer 31 and restores exact visibility/layers', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const aeroVisuals = new AeroVisualsSystem();
    const reentryPlasma = new ReentryPlasmaVisual();
    const leftRibbonMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    leftRibbonMesh.visible = false;
    const rightRibbonMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    rightRibbonMesh.visible = false;
    const leadRing0 = new THREE.Group();
    const leadArc0 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    leadRing0.add(leadArc0);
    leadRing0.visible = false;
    const leadRing1 = new THREE.Group();
    const leadArc1 = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    leadRing1.add(leadArc1);
    leadRing1.visible = false;
    const lockBeamLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    lockBeamLine.visible = false;
    const probeLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    probeLines.visible = false;
    const vortexLineSegments = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    vortexLineSegments.visible = false;
    const hitBurstMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    hitBurstMesh.visible = false;
    const sampleResRing = new THREE.Mesh(new THREE.TorusGeometry(), new THREE.MeshBasicMaterial());
    sampleResRing.visible = false;
    const sampleBurstRing = new THREE.Mesh(new THREE.TorusGeometry(), new THREE.MeshBasicMaterial());
    sampleBurstRing.visible = false;

    rig.scene.add(
      aeroVisuals.craftVaporGroup,
      aeroVisuals.surfaceWakeGroup,
      aeroVisuals.kineticStreaksGroup,
      aeroVisuals.machConeGroup,
      reentryPlasma.root,
      leftRibbonMesh,
      rightRibbonMesh,
      leadRing0,
      leadRing1,
      lockBeamLine,
      probeLines,
      vortexLineSegments,
      hitBurstMesh,
      sampleResRing,
      sampleBurstRing
    );

    Object.assign(rig.raw, {
      aeroVisuals,
      reentryPlasma,
      leftRibbon: { mesh: leftRibbonMesh },
      rightRibbon: { mesh: rightRibbonMesh },
      leadInRings: [{ group: leadRing0 }, { group: leadRing1 }],
      lockBeamLine,
      probeLines,
      vortexLineSegments,
      hitBurstMesh,
      resonanceRingPool: [sampleResRing],
      hitBurstSlots: [{ ringMesh: sampleBurstRing }],
      discVisualPool: [],
      cockpitShadowLayerCam: new THREE.PerspectiveCamera(),
    });

    const prewarmSnapshot: Record<string, { visible: boolean; on31: boolean }> = {};
    const shadowScratchRT = rig.raw.shadowScratchRT;
    const rendererMock = rig.raw.renderer as {
      setRenderTarget: ReturnType<typeof vi.fn>;
      getRenderTarget: ReturnType<typeof vi.fn>;
      render: ReturnType<typeof vi.fn>;
    };
    let currentTarget: unknown = null;
    rendererMock.setRenderTarget.mockImplementation((rt: unknown) => {
      currentTarget = rt;
    });
    rendererMock.getRenderTarget = vi.fn(() => currentTarget);
    rendererMock.render.mockImplementation(() => {
      if (currentTarget !== shadowScratchRT) return;
      const layer31Check = new THREE.Layers();
      layer31Check.set(31);
      const check = (key: string, obj: THREE.Object3D) => {
        prewarmSnapshot[key] = { visible: obj.visible, on31: obj.layers.test(layer31Check) };
      };
      check('leftRibbon', leftRibbonMesh);
      check('rightRibbon', rightRibbonMesh);
      check('leadArc0', leadArc0);
      check('leadArc1', leadArc1);
      check('rcsPuffMesh', aeroVisuals.rcsPuffMesh);
      check('innerShell', reentryPlasma.innerShellMesh);
      check('outerShell', reentryPlasma.outerShellMesh);
      check('emberMesh', reentryPlasma.emberMesh);
    });

    (WorldRenderer.prototype as unknown as { prewarmPooledGpuObjects: () => void }).prewarmPooledGpuObjects.call(rig.raw);

    expect(prewarmSnapshot.leftRibbon).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.rightRibbon).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.leadArc0).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.leadArc1).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.rcsPuffMesh).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.innerShell).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.outerShell).toEqual({ visible: true, on31: true });
    expect(prewarmSnapshot.emberMesh).toEqual({ visible: true, on31: true });

    const layer31 = new THREE.Layers();
    layer31.set(31);
    expect(leftRibbonMesh.visible).toBe(false);
    expect(leftRibbonMesh.layers.test(layer31)).toBe(false);
    expect(rightRibbonMesh.visible).toBe(false);
    expect(leadRing0.visible).toBe(false);
    expect(leadArc0.layers.test(layer31)).toBe(false);
    expect(aeroVisuals.rcsPuffMesh.visible).toBe(false);
    expect(aeroVisuals.rcsPuffMesh.layers.test(layer31)).toBe(false);
    expect(reentryPlasma.innerShellMesh.visible).toBe(false);
    expect(reentryPlasma.outerShellMesh.visible).toBe(false);
    expect(reentryPlasma.emberMesh.visible).toBe(false);
    expect(reentryPlasma.emberMesh.layers.test(layer31)).toBe(false);

    aeroVisuals.dispose();
    reentryPlasma.dispose();
  });

  it('passes real extCam depth to depths.update, hides/restores dry-air layers underwater, swaps reflectionMesh in mirrorRT, and culls biomeProps above 650m AGL', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const reflMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    reflMesh.layers.set(REFLECTION_LAYER);
    reflMesh.visible = true;
    const terrainWithRefl = Object.assign(rig.terrainHandle, { reflectionMesh: reflMesh });
    const skyDomeMesh = new THREE.Mesh();
    skyDomeMesh.visible = true;
    const horizonRoot = new THREE.Group();
    horizonRoot.visible = true;
    const cloudStrata0 = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    cloudStrata0.visible = true;
    const cloudStrata1 = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    cloudStrata1.visible = false;
    const cloudMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    cloudMesh.visible = true;
    const secretGroup = new THREE.Group();
    secretGroup.visible = true;
    const worldInteractGroup = new THREE.Group();
    worldInteractGroup.visible = true;
    const livingEcoGroup = new THREE.Group();
    livingEcoGroup.visible = true;
    const parkourGroup = new THREE.Group();
    parkourGroup.visible = true;
    const speederEcoGroup = new THREE.Group();
    speederEcoGroup.visible = true;
    const speederRoot = new THREE.Group();
    speederRoot.visible = true;
    const prop0 = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    prop0.visible = true;
    const prop1 = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    prop1.visible = false;

    const depthsRoot = new THREE.Group();
    depthsRoot.visible = false;
    const depthsUpdate = vi.fn((_pos, _t, depth: number) => {
      depthsRoot.visible = depth > 0;
    });

    rig.biomePropsHandle.meshes = [prop0, prop1];
    const baseClimate = (rig.raw.activeClimate as Record<string, unknown>) ?? {};
    Object.assign(rig.raw, {
      activeClimate: { ...baseClimate, hasOcean: true, waterLevel: 0 },
      terrainHandle: terrainWithRefl,
      depths: { root: depthsRoot, update: depthsUpdate },
      skyDome: { mesh: skyDomeMesh, update: vi.fn() },
      horizonPlanetVisual: { root: horizonRoot, planetMesh: new THREE.Mesh(), planetUniforms: { uTime: { value: 0 } }, ringUniforms: null, spinSpeed: 0 },
      cloudDeckHandle: { mesh: cloudMesh, strataMeshes: [cloudStrata0, cloudStrata1], update: vi.fn() },
      secretSitesVisual: { group: secretGroup, update: vi.fn(), setDiscoveredMask: vi.fn(), getDrawableCount: () => 1 },
      worldInteractionsVisual: { group: worldInteractGroup, update: vi.fn(), getDrawableCount: () => 1 },
      livingEcosystems: { group: livingEcoGroup, update: vi.fn(), setMicroDetailVisible: vi.fn(), getDrawableCount: () => 1 },
      speederScene: {
        root: speederRoot,
        getParkourMeshes: () => ({ group: parkourGroup }),
        getLivingEcosystems: () => ({ group: speederEcoGroup }),
        setMicroDetailVisible: vi.fn(),
      },
      underwaterHiddenActive: false,
      prevDryCloudStrataVis: [],
      mesoPropsHiddenActive: false,
      prevMesoPropVis: [],
      mirrorCloudStrataVisScratch: [],
    });

    // 1. External camera underwater -> real camDepth passed, dry-air hidden, exact flags restored on surfacing
    const extCamPos = rig.raw.extCamPos as THREE.Vector3;
    const extCamLookAt = rig.raw.extCamLookAt as THREE.Vector3;
    rig.raw.extCamActive = true;
    extCamPos.set(12, -4.5, 8);
    extCamLookAt.set(12, -4.5, 0);
    rig.raw.extCamHasQuat = false;
    rig.raw.extFocusExplicit = false;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(depthsUpdate).toHaveBeenCalled();
    const lastDepthCall = depthsUpdate.mock.calls.at(-1)!;
    expect(lastDepthCall[0].y).toBeCloseTo(-4.5, 3);
    expect(lastDepthCall[2]).toBeGreaterThan(3.5);
    expect(depthsRoot.visible).toBe(true);
    expect(skyDomeMesh.visible).toBe(false);
    expect(horizonRoot.visible).toBe(false);
    expect(cloudMesh.visible).toBe(false);
    expect(cloudStrata0.visible).toBe(false);
    expect(cloudStrata1.visible).toBe(false);
    expect(reflMesh.visible).toBe(false);

    extCamPos.set(12, 12, 8);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(depthsRoot.visible).toBe(false);
    expect(skyDomeMesh.visible).toBe(true);
    expect(horizonRoot.visible).toBe(true);
    expect(cloudMesh.visible).toBe(true);
    expect(cloudStrata0.visible).toBe(true);
    expect(cloudStrata1.visible).toBe(false);
    expect(reflMesh.visible).toBe(true);

    // 2. mirrorRT hides non-essential groups, swaps terrainHandle.mesh -> reflectionMesh (layer 0), restores REFLECTION_LAYER
    rig.raw.extCamActive = false;
    rig.raw.cockpitVisible = true;
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'none';
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.raw.shadowFrameCounter = 1;
    rig.raw.shadowForceRefresh = false;
    const mirrorSnap: Record<string, unknown> = {};
    const layer0 = new THREE.Layers();
    layer0.set(0);
    const refLayer = new THREE.Layers();
    refLayer.set(REFLECTION_LAYER);
    const rendererMock = rig.raw.renderer as {
      setRenderTarget: ReturnType<typeof vi.fn>;
      getRenderTarget: ReturnType<typeof vi.fn>;
      render: ReturnType<typeof vi.fn>;
    };
    let activeRt: unknown = null;
    rendererMock.setRenderTarget.mockImplementation((rt: unknown) => { activeRt = rt; });
    rendererMock.getRenderTarget = vi.fn(() => activeRt);
    rendererMock.render.mockImplementation(() => {
      if (activeRt !== rig.raw.mirrorRT) return;
      mirrorSnap.terrainVis = rig.terrainHandle.mesh.visible;
      mirrorSnap.reflVis = reflMesh.visible;
      mirrorSnap.reflHas0 = reflMesh.layers.test(layer0);
      mirrorSnap.waterVis = rig.waterHandle.mesh.visible;
      mirrorSnap.cloudVis = cloudMesh.visible;
      mirrorSnap.strata0Vis = cloudStrata0.visible;
      mirrorSnap.landmarksVis = rig.scenicLandmarks.group.visible;
      mirrorSnap.secretVis = secretGroup.visible;
      mirrorSnap.interactVis = worldInteractGroup.visible;
      mirrorSnap.ecoVis = livingEcoGroup.visible;
      mirrorSnap.speederRootVis = speederRoot.visible;
      mirrorSnap.parkourVis = parkourGroup.visible;
      mirrorSnap.speederEcoVis = speederEcoGroup.visible;
    });
    signals.playerAgl = 300;
    player.aero.reentryHeatFactor = 0.1;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorSnap).toEqual({
      terrainVis: false,
      reflVis: true,
      reflHas0: true,
      waterVis: false,
      cloudVis: false,
      strata0Vis: false,
      landmarksVis: false,
      secretVis: false,
      interactVis: false,
      ecoVis: false,
      speederRootVis: false,
      parkourVis: false,
      speederEcoVis: false,
    });
    expect(rig.terrainHandle.mesh.visible).toBe(true);
    expect(reflMesh.layers.test(layer0)).toBe(false);
    expect(reflMesh.layers.test(refLayer)).toBe(true);
    expect(cloudStrata1.visible).toBe(false);

    // 3. R11-FIX: mirrorRT stays live during steep reentry (reentryPlasma.root hidden in try/finally)
    rig.raw.mirrorHasRendered = false;
    rendererMock.render.mockClear();
    player.aero.reentryHeatFactor = 0.6;
    signals.playerAgl = 700;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.mirrorHasRendered).toBe(true);
    // 4. Mesosphere reentry (>650m AGL, 1P) hides biomeProps and restores exact prior visibility below 650m
    expect(prop0.visible).toBe(false);
    expect(prop1.visible).toBe(false);
    signals.playerAgl = 200;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(prop0.visible).toBe(true);
    expect(prop1.visible).toBe(false);
  });

  it('builds all 4 rival tiers with PBR/LOD exterior rigs (0 casters, chained clipAirframe, idempotent dispose) and exposes telemetry getters', () => {
    const { player } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const rivalRig = makeHC2RendererRig('ULTRA');
    Object.assign(rivalRig.raw, {
      encounterDisposables: [],
      rivalStrobeGeo: new THREE.TorusGeometry(7.2, 0.34, 4, 8),
      rivalRimLightGeo: new THREE.OctahedronGeometry(0.42, 0),
      rivalPlumeGeo: new THREE.ConeGeometry(1, 1, 6, 2, true),
      aeroVisuals: { getActiveRcsPuffCount: vi.fn(() => 7) },
      nearCascadeHasRendered: true,
    });

    const tiers = ['sol_drifter', 'velvet_saucer', 'stardust', 'chronos_dart'] as const;
    for (const tier of tiers) {
      const vis = (WorldRenderer.prototype as unknown as {
        createRivalMesh: (e: typeof player) => {
          group: THREE.Group;
          exteriorRig?: { dispose(): void };
          dispose: () => void;
        };
      }).createRivalMesh.call(rivalRig.raw, { ...player, id: `r_${tier}`, tier });
      let casters = 0;
      let chainedClip = 0;
      vis.group.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh) return;
        const m = obj as THREE.Mesh;
        if (m.castShadow) casters++;
        const mat = m.material as THREE.Material;
        if (typeof mat.customProgramCacheKey === 'function' && mat.customProgramCacheKey().endsWith('-clip')) {
          chainedClip++;
        }
      });
      expect(casters, `${tier} casters`).toBe(0);
      expect(chainedClip, `${tier} weathered+clipped mats`).toBeGreaterThan(0);
      expect(vis.exteriorRig).toBeDefined();
      vis.dispose();
      vis.dispose();
    }

    expect(rivalRig.wr.getPerfMetrics().nearCascadeHasRendered).toBe(true);
    expect(rivalRig.wr.getActiveRcsPuffCount()).toBe(7);
  });

  it('Wave R7-B: hides heavy meshes in mirrorRT & shadowScratchRT, excludes steady-state sun/cockpit shadow stacking, caps ridge wisps at 180, isolates rival weathering, drives control surfaces, and tints mirror plasma veil', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 60, 0));

    // 1. mirrorRT hides ridgeWisps, thermalDiamonds, skyPhenomena, waterfall, and thermalVisuals with exact restore
    const ridgeWisps = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.55, 0), new THREE.MeshBasicMaterial(), 1);
    const thermalDiamonds = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.42, 0), new THREE.MeshBasicMaterial(), 1);
    const skyPhenomRoot = new THREE.Group();
    const waterfallGroup = new THREE.Group();
    const thermalMeshA = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const thermalMeshB = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    thermalMeshB.visible = false;
    const skyDomeMesh = new THREE.Mesh();
    const horizonRoot = new THREE.Group();
    const ecoGroup = new THREE.Group();
    const surveyRoot = new THREE.Group();
    Object.assign(rig.raw, {
      ridgeWispsMesh: ridgeWisps,
      thermalDiamondsMesh: thermalDiamonds,
      skyPhenomena: { root: skyPhenomRoot, update: vi.fn(), dispose: vi.fn() },
      waterfallHandle: { group: waterfallGroup, update: vi.fn() },
      thermalVisuals: [
        { mesh: thermalMeshA, uniforms: { uTime: { value: 0 } }, spinSpeed: 0 },
        { mesh: thermalMeshB, uniforms: { uTime: { value: 0 } }, spinSpeed: 0 },
      ],
      skyDome: { mesh: skyDomeMesh, update: vi.fn() },
      horizonPlanetVisual: { root: horizonRoot, planetMesh: new THREE.Mesh(), planetUniforms: { uTime: { value: 0 } }, ringUniforms: null, spinSpeed: 0 },
      livingEcosystems: { group: ecoGroup, update: vi.fn(), setMicroDetailVisible: vi.fn(), getDrawableCount: () => 1 },
      surveyVisual: { root: surveyRoot, update: vi.fn(), dispose: vi.fn() },
      mirrorThermalVisScratch: [],
      nearThermalVisScratch: [],
      cockpitShadowHiddenScratch: [],
      lastShadowKind: 'cockpit',
    });

    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'none';
    const rendererMock = rig.raw.renderer as {
      setRenderTarget: ReturnType<typeof vi.fn>;
      getRenderTarget: ReturnType<typeof vi.fn>;
      render: ReturnType<typeof vi.fn>;
    };
    let activeRt: unknown = null;
    rendererMock.setRenderTarget.mockImplementation((rt: unknown) => { activeRt = rt; });
    rendererMock.getRenderTarget = vi.fn(() => activeRt);
    const mirrorVisSnap: Record<string, boolean> = {};
    const shadowVisSnap: Record<string, boolean> = {};
    rendererMock.render.mockImplementation(() => {
      if (activeRt === rig.raw.mirrorRT) {
        mirrorVisSnap.ridgeWisps = ridgeWisps.visible;
        mirrorVisSnap.thermalDiamonds = thermalDiamonds.visible;
        mirrorVisSnap.skyPhenom = skyPhenomRoot.visible;
        mirrorVisSnap.waterfall = waterfallGroup.visible;
        mirrorVisSnap.thermalA = thermalMeshA.visible;
        mirrorVisSnap.thermalB = thermalMeshB.visible;
      } else if (activeRt === rig.raw.shadowScratchRT) {
        shadowVisSnap.ridgeWisps = ridgeWisps.visible;
        shadowVisSnap.thermalDiamonds = thermalDiamonds.visible;
        shadowVisSnap.waterfall = waterfallGroup.visible;
        shadowVisSnap.thermalA = thermalMeshA.visible;
        shadowVisSnap.skyDome = skyDomeMesh.visible;
        shadowVisSnap.horizon = horizonRoot.visible;
        shadowVisSnap.eco = ecoGroup.visible;
        shadowVisSnap.survey = surveyRoot.visible;
      }
    });

    // Attach mirror plasma veil shader and verify reentryHeat <= 0.32 -> 0 vs > 0.32 -> > 0
    const mirrorMat = new THREE.ShaderMaterial({
      uniforms: { uMirrorTex: { value: null } },
      vertexShader: 'varying vec2 vMirrorUv; void main() { vMirrorUv = uv; gl_Position = vec4(position, 1.0); }',
      fragmentShader: 'uniform sampler2D uMirrorTex; varying vec2 vMirrorUv; void main() { vec3 col = vec3(0.2); float edgeMask = 1.0; gl_FragColor = vec4(clamp(col, 0.0, 0.70), 1.0); }',
    });
    const mirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.03), mirrorMat);
    mirrorGlass.layers.set(1);
    const cockpitRoot = (rig.raw.activeCockpit as { root: THREE.Group }).root;
    const casterMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    casterMesh.castShadow = true;
    casterMesh.layers.set(1);
    const nonCasterParent = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    nonCasterParent.castShadow = false;
    nonCasterParent.layers.set(1);
    const nestedCaster = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    nestedCaster.castShadow = true;
    nestedCaster.layers.set(1);
    nonCasterParent.add(nestedCaster);
    const hiddenNonCaster = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    hiddenNonCaster.castShadow = false;
    hiddenNonCaster.layers.set(1);
    hiddenNonCaster.visible = false;
    cockpitRoot.add(mirrorGlass, casterMesh, nonCasterParent, hiddenNonCaster);
    (WorldRenderer.prototype as unknown as { attachMirrorPlasmaVeil: (r: THREE.Group) => void })
      .attachMirrorPlasmaVeil.call(rig.raw, cockpitRoot);
    expect(mirrorMat.fragmentShader).toContain('uReentryVeil');
    expect(mirrorMat.fragmentShader).toContain('clamp(col, 0.0, 0.70)');

    player.aero.reentryHeatFactor = 0.2;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorVisSnap).toEqual({
      ridgeWisps: false,
      thermalDiamonds: false,
      skyPhenom: false,
      waterfall: false,
      thermalA: false,
      thermalB: false,
    });
    expect(ridgeWisps.visible).toBe(true);
    expect(thermalDiamonds.visible).toBe(true);
    expect(skyPhenomRoot.visible).toBe(true);
    expect(waterfallGroup.visible).toBe(true);
    expect(thermalMeshA.visible).toBe(true);
    expect(thermalMeshB.visible).toBe(false);
    expect(mirrorMat.uniforms.uReentryVeil.value).toBe(0);

    // 2. Cockpit shadowScratchRT hides non-castShadow Layer-1 meshes (never parents of casters), restores exact flags, and excludes sunShadow stacking
    const cockpitShadowSnap: Record<string, boolean> = {};
    rendererMock.render.mockImplementation(() => {
      if (activeRt !== rig.raw.shadowScratchRT) return;
      cockpitShadowSnap.mirrorGlass = mirrorGlass.visible;
      cockpitShadowSnap.casterMesh = casterMesh.visible;
      cockpitShadowSnap.nonCasterParent = nonCasterParent.visible;
      cockpitShadowSnap.nestedCaster = nestedCaster.visible;
      cockpitShadowSnap.hiddenNonCaster = hiddenNonCaster.visible;
      cockpitShadowSnap.sunShadowNeedsUpdate = rig.sunLight.shadow.needsUpdate;
    });
    rig.raw.mirrorHasRendered = true;
    rig.raw.mirrorFrameCounter = 1;
    rig.raw.shadowForceRefresh = true;
    rig.raw.cockpitShadowForceRefresh = true;
    rig.raw.lastShadowKind = 'sun';
    rig.raw.lastRtSlot = 'planarReflRT';
    player.aero.reentryHeatFactor = 0.65;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorMat.uniforms.uReentryVeil.value).toBeGreaterThan(0);
    expect(cockpitShadowSnap).toEqual({
      mirrorGlass: false,
      casterMesh: true,
      nonCasterParent: true,
      nestedCaster: true,
      hiddenNonCaster: false,
      sunShadowNeedsUpdate: false,
    });
    expect(mirrorGlass.visible).toBe(true);
    expect(hiddenNonCaster.visible).toBe(false);
    expect(rig.sunLight.shadow.needsUpdate).toBe(false);
    expect(rig.raw.lastShadowKind).toBe('cockpit');

    // Next off-mirror frame updates sunShadow and defers cockpitShadow (mutual exclusion)
    rig.raw.mirrorFrameCounter = 1;
    rig.raw.shadowForceRefresh = true;
    rig.raw.cockpitShadowForceRefresh = true;
    rendererMock.render.mockClear();
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.sunLight.shadow.needsUpdate).toBe(true);
    expect(rig.raw.cockpitShadowForceRefresh).toBe(true);
    expect(rig.raw.lastShadowKind).toBe('sun');

    // 3. isNearCascade shadowScratchRT hides all heavy secondary visuals and restores exact flags
    rig.wr.setCockpitVisible(false);
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.raw.nearCascadeHasRendered = false;
    rendererMock.render.mockImplementation(() => {
      if (activeRt !== rig.raw.shadowScratchRT) return;
      shadowVisSnap.ridgeWisps = ridgeWisps.visible;
      shadowVisSnap.thermalDiamonds = thermalDiamonds.visible;
      shadowVisSnap.waterfall = waterfallGroup.visible;
      shadowVisSnap.thermalA = thermalMeshA.visible;
      shadowVisSnap.skyDome = skyDomeMesh.visible;
      shadowVisSnap.horizon = horizonRoot.visible;
      shadowVisSnap.eco = ecoGroup.visible;
      shadowVisSnap.survey = surveyRoot.visible;
    });
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(shadowVisSnap).toEqual({
      ridgeWisps: false,
      thermalDiamonds: false,
      waterfall: false,
      thermalA: false,
      skyDome: false,
      horizon: false,
      eco: false,
      survey: false,
    });
    expect(ridgeWisps.visible).toBe(true);
    expect(thermalDiamonds.visible).toBe(true);
    expect(waterfallGroup.visible).toBe(true);
    expect(thermalMeshA.visible).toBe(true);
    expect(thermalMeshB.visible).toBe(false);
    expect(skyDomeMesh.visible).toBe(true);
    expect(horizonRoot.visible).toBe(true);
    expect(ecoGroup.visible).toBe(true);
    expect(surveyRoot.visible).toBe(true);

    // 4. buildRidgeLiftWisps caps at 180 instances using OctahedronGeometry (8 tris)
    const wispGeo = new THREE.OctahedronGeometry(0.55, 0);
    const wispHost: Record<string, unknown> = {
      ridgeWispBaseGeo: wispGeo,
      encounterDisposables: [],
      scratchMat4: new THREE.Matrix4(),
      worldGroup: new THREE.Group(),
      ridgeWispsMesh: null,
      ridgeWispUniforms: null,
    };
    const candidates = Array.from({ length: 420 }, (_, i) => ({
      x: i * 10,
      y: 120,
      z: i * -5,
      strength: 0.7,
    }));
    (WorldRenderer.prototype as unknown as {
      buildRidgeLiftWisps: (t: { config: { maxRelief: number; seed: number } }, c: typeof candidates) => void;
    }).buildRidgeLiftWisps.call(wispHost, { config: { maxRelief: 120, seed: 79 } }, candidates);
    const builtWisps = wispHost.ridgeWispsMesh as THREE.InstancedMesh;
    expect(builtWisps.count).toBe(180);
    expect(builtWisps.geometry.attributes.position.count / 3).toBe(8);
    expect(wispHost.encounterDisposables as unknown[]).toContain(builtWisps);

    // 5. Rival control surfaces driven from enemy.controls (zero when decohered) & weathering isolated from player scorchGlow
    const rivalRig = makeHC2RendererRig('ULTRA');
    Object.assign(rivalRig.raw, {
      encounterDisposables: [],
      rivalStrobeGeo: new THREE.TorusGeometry(7.2, 0.34, 4, 8),
      rivalRimLightGeo: new THREE.OctahedronGeometry(0.42, 0),
      rivalPlumeGeo: new THREE.ConeGeometry(1, 1, 6, 2, true),
    });
    const rivalVis = (WorldRenderer.prototype as unknown as {
      createRivalMesh: (e: typeof player) => {
        group: THREE.Group;
        exteriorRig?: { dispose(): void; setControlSurfaces?: (p: number, r: number, y: number) => void };
        dispose: () => void;
      };
    }).createRivalMesh.call(rivalRig.raw, { ...player, id: 'r_iso', isPlayer: false, tier: 'sol_drifter' });
    rivalRig.wr.setCraftWeatheringState({ scorch: 1, scorchGlow: 1, frost: 0.9, wetSalt: 0.7, sand: 0.5 });
    let capturedRivalGlow: number | undefined;
    let capturedRivalWeathering: THREE.Vector4 | undefined;
    rivalVis.group.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh || capturedRivalGlow !== undefined) return;
      const mat = (obj as THREE.Mesh).material as THREE.Material;
      if (typeof mat.customProgramCacheKey === 'function' && mat.customProgramCacheKey().includes('craft-weather')) {
        const shaderStub = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '', fragmentShader: '' };
        mat.onBeforeCompile(shaderStub as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
        if (shaderStub.uniforms.uScorchGlow && shaderStub.uniforms.uWeathering) {
          capturedRivalGlow = shaderStub.uniforms.uScorchGlow.value as number;
          capturedRivalWeathering = shaderStub.uniforms.uWeathering.value as THREE.Vector4;
        }
      }
    });
    expect(capturedRivalGlow).toBe(0);
    expect(capturedRivalWeathering?.toArray()).toEqual([0, 0, 0, 0]);
    rivalVis.dispose();

    const setCtrlSpy = vi.fn();
    const rivalEnemy = {
      ...player,
      id: 'rival_ctrl',
      isPlayer: false,
      decohered: false,
      controls: { ...player.controls, pitch: 0.65, roll: -0.45, yaw: 1.4 },
    };
    sim.aircraft.push(rivalEnemy);
    (rig.raw.rivalVisuals as Map<string, unknown>).set('rival_ctrl', {
      group: new THREE.Group(),
      strobeMat: new THREE.MeshBasicMaterial(),
      strobeHalo: new THREE.Mesh(),
      exteriorRig: { group: new THREE.Group(), update: vi.fn(), setThrottle: vi.fn(), setControlSurfaces: setCtrlSpy, setGearDeploy: vi.fn(), dispose: vi.fn() },
      rimLightMats: [],
      plumes: [],
      plumeUniforms: [],
      basePlumeLengths: [],
      basePlumeRadii: [],
      dispose: vi.fn(),
    });
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(setCtrlSpy).toHaveBeenLastCalledWith(0.65, -0.45, 1);
    rivalEnemy.decohered = true;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(setCtrlSpy).toHaveBeenLastCalledWith(0, 0, 0);
  });

  it('Wave R7-B: runs real constructor-order prewarmPooledGpuObjects() smoke test after ribbons, disc pool, and hit bursts exist', async () => {
    const makeGradient = () => ({ addColorStop: vi.fn() });
    const mockCtx2d = {
      canvas: { width: 512, height: 320 },
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '12px monospace',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      imageSmoothingEnabled: true,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      rect: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      clearRect: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      measureText: (t: string) => ({ width: t.length * 6 }),
      createLinearGradient: vi.fn(makeGradient),
      createRadialGradient: vi.fn(makeGradient),
      createPattern: vi.fn(() => null),
      setLineDash: vi.fn(),
      getLineDash: vi.fn(() => []),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      resetTransform: vi.fn(),
      drawImage: vi.fn(),
      putImageData: vi.fn(),
      createImageData: (w: number, h: number) => ({
        width: Math.max(1, w),
        height: Math.max(1, h),
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: Math.max(1, w),
        height: Math.max(1, h),
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
      }),
    };
    const fakeDom = { style: {}, width: 1280, height: 720, getContext: () => null };
    vi.stubGlobal('document', {
      createElement: () => ({ width: 512, height: 320, style: {}, getContext: () => mockCtx2d }),
    });
    const setRtLog: unknown[] = [];
    const renderSpy = vi.fn();
    let currentRt: unknown = null;
    const FakeWebGLRenderer = class {
      domElement = fakeDom;
      toneMapping = 0;
      toneMappingExposure = 1;
      shadowMap = { enabled: false, autoUpdate: true, needsUpdate: false, type: 0 };
      info = { autoReset: true, render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } };
      capabilities = { isWebGL2: false, maxSamples: 0 };
      autoClear = true;
      setPixelRatio = vi.fn();
      getPixelRatio = vi.fn(() => 1);
      setSize = vi.fn();
      getRenderTarget = vi.fn(() => currentRt);
      setRenderTarget = vi.fn((rt: unknown) => {
        currentRt = rt;
        setRtLog.push(rt);
      });
      getContext = vi.fn(() => ({ getExtension: () => null }));
      render = renderSpy;
      dispose = vi.fn();
    };

    try {
      vi.resetModules();
      vi.doMock('three', async () => {
        const actual = await vi.importActual<typeof import('three')>('three');
        return { ...actual, WebGLRenderer: FakeWebGLRenderer };
      });
      vi.doMock('../src/render/environmentBuilders', async () => {
        const actual = await vi.importActual<typeof import('../src/render/environmentBuilders')>(
          '../src/render/environmentBuilders'
        );
        return {
          ...actual,
          createClimateEnvironmentMap: () => ({ texture: new THREE.Texture(), dispose: vi.fn() }),
        };
      });
      const mod = await import('../src/render/worldRenderer');
      const proto = mod.WorldRenderer.prototype as unknown as { prewarmPooledGpuObjects: () => void };
      const origPrewarm = proto.prewarmPooledGpuObjects;
      let orderSnap: {
        hasLeftRibbon: boolean;
        hasRightRibbon: boolean;
        discPoolLen: number;
        hitBurstLen: number;
        wispTris: number;
        diamondTris: number;
      } | null = null;
      const prewarmSpy = vi.spyOn(proto, 'prewarmPooledGpuObjects').mockImplementation(function (this: Record<string, unknown>) {
        const wispGeo = this.ridgeWispBaseGeo as THREE.BufferGeometry;
        const diamondGeo = this.thermalDiamondBaseGeo as THREE.BufferGeometry;
        orderSnap = {
          hasLeftRibbon: Boolean((this.leftRibbon as { mesh?: unknown } | undefined)?.mesh),
          hasRightRibbon: Boolean((this.rightRibbon as { mesh?: unknown } | undefined)?.mesh),
          discPoolLen: (this.discVisualPool as unknown[]).length,
          hitBurstLen: (this.hitBurstSlots as unknown[]).length,
          wispTris: wispGeo.attributes.position.count / 3,
          diamondTris: diamondGeo.attributes.position.count / 3,
        };
        origPrewarm.call(this);
      });

      const container = { clientWidth: 1280, clientHeight: 720, appendChild: vi.fn() } as unknown as HTMLElement;
      const instance = new mod.WorldRenderer(container);
      expect(prewarmSpy).toHaveBeenCalledTimes(1);
      expect(orderSnap).toEqual({
        hasLeftRibbon: true,
        hasRightRibbon: true,
        discPoolLen: 24,
        hitBurstLen: 8,
        wispTris: 8,
        diamondTris: 8,
      });
      const shadowScratchRT = (instance as unknown as { shadowScratchRT: unknown }).shadowScratchRT;
      expect(setRtLog).toContain(shadowScratchRT);
      expect(setRtLog.at(-1)).toBeNull();
      expect(renderSpy).toHaveBeenCalled();
      instance.dispose();
    } finally {
      vi.doUnmock('three');
      vi.doUnmock('../src/render/environmentBuilders');
      vi.resetModules();
      vi.unstubAllGlobals();
    }
  });

  it('R8-B: disables water downwash wake on on_foot across all branches while preserving depths camera depth', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, -1.5, 0));
    signals.overWater = true;
    signals.playerAgl = 0.5;
    const depthsRoot = new THREE.Group();
    const depthsUpdateSpy = vi.fn();
    rig.raw.depths = { root: depthsRoot, update: depthsUpdateSpy };
    vi.spyOn(sim, 'getVehicleMode').mockReturnValue('on_foot');

    // Branch 1: 1P (!extCamActive)
    rig.wr.setExternalCameraOverride(false);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.waterHandle.update.mock.calls.at(-1)?.[4]).toBe(false);
    expect(depthsUpdateSpy).toHaveBeenCalledTimes(1);

    // Branch 2: extCamActive + explicit focus over water (live camera depth unchanged by wake suppression)
    rig.wr.setExternalCameraOverride(true, vec3(0, -2.0, 0), vec3(0, -2.0, -10), 75);
    rig.wr.setExternalFocusState(vec3(0, 0.5, 0), vec3(0, 0, -2), 0.5, true);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.waterHandle.update.mock.calls.at(-1)?.[4]).toBe(false);
    const camDepth1 = depthsUpdateSpy.mock.calls.at(-1)?.[2] as number;
    expect(camDepth1).toBeGreaterThan(0);
    rig.wr.setExternalCameraOverride(true, vec3(0, -3.5, 0), vec3(0, -3.5, -10), 75);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.waterHandle.update.mock.calls.at(-1)?.[4]).toBe(false);
    expect((depthsUpdateSpy.mock.calls.at(-1)?.[2] as number) - camDepth1).toBeCloseTo(1.5, 4);

    // Branch 3: extCamActive default lookAt branch over water
    rig.wr.setExternalFocusState(undefined);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.waterHandle.update.mock.calls.at(-1)?.[4]).toBe(false);
    expect(depthsUpdateSpy.mock.calls.at(-1)?.[2]).toBeGreaterThan(0);

    // Sanity: aircraft mode still passes overWater=true
    vi.spyOn(sim, 'getVehicleMode').mockReturnValue('aircraft');
    rig.wr.setExternalCameraOverride(false);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.waterHandle.update.mock.calls.at(-1)?.[4]).toBe(true);
  });

  it('R8-B: pauses aero wake spawning and clears/hides residual wake outside aircraft mode', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 8, 0));
    player.aero.surfaceWakeIntensity = 0.95;
    player.aero.surfaceWakeKind = 'water';
    player.aero.surfaceWakeRadiusM = 8;
    player.aero.downwashSpeedMs = 20;

    const realAero = new AeroVisualsSystem();
    const resetSpy = vi.spyOn(realAero, 'reset');
    const updateSpy = vi.spyOn(realAero, 'update');
    rig.raw.aeroVisuals = realAero;
    vi.spyOn(sim, 'getSpaceDynamicsTelemetry').mockReturnValue({
      maxQ: { normalizedLoad: 0.4, structuralRumble: 0, condensationCollar: 0.65, overstressed: false },
      cloudPunch: {
        initialized: false, prevInCloudFactor: 0, prevAltM: 8, inCloudRate: 0,
        whiteoutBloom: 0, canopyMoistureBurst: 0, breakoutImpulse: 0,
        punchedOutThisTick: false, punchedInThisTick: false, lastEvent: 'NONE', cooldownSec: 0,
      },
      vhfBlackout: { blackoutActive: false, signalLoss: 0, radioStatic: 0, navDrift: 0, plasmaIntensity: 0 },
    } as unknown as ReturnType<typeof sim.getSpaceDynamicsTelemetry>);

    try {
      const modeSpy = vi.spyOn(sim, 'getVehicleMode').mockReturnValue('aircraft');
      // Spawn wake puffs while in aircraft mode
      for (let i = 0; i < 6; i++) {
        WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.05);
      }
      expect(realAero.surfaceWakeGroup.visible).toBe(true);
      const wakeMesh = realAero.surfaceWakeGroup.children[0] as THREE.InstancedMesh;
      expect(wakeMesh.visible).toBe(true);

      // Exit to on_foot -> reset called once, surfaceWakeGroup hidden, NaN surfaceY & 0 collar boost
      modeSpy.mockReturnValue('on_foot');
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.05);
      expect(resetSpy).toHaveBeenCalledTimes(1);
      expect(realAero.surfaceWakeGroup.visible).toBe(false);
      expect(wakeMesh.visible).toBe(false);
      expect(Number.isNaN(updateSpy.mock.calls.at(-1)?.[3] as number)).toBe(true);
      expect(updateSpy.mock.calls.at(-1)?.[8]).toBe(0);

      // Repeated hoverboard / windsurf frames do not re-trigger reset or spawn puffs
      modeSpy.mockReturnValue('hoverboard');
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.05);
      modeSpy.mockReturnValue('windsurf');
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.05);
      expect(resetSpy).toHaveBeenCalledTimes(1);
      expect(realAero.surfaceWakeGroup.visible).toBe(false);
      expect(wakeMesh.visible).toBe(false);

      // Returning to aircraft restores surfaceWakeGroup and finite surfaceY
      modeSpy.mockReturnValue('aircraft');
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, 0.05);
      expect(realAero.surfaceWakeGroup.visible).toBe(true);
      expect(Number.isFinite(updateSpy.mock.calls.at(-1)?.[3] as number)).toBe(true);
      expect(updateSpy.mock.calls.at(-1)?.[8]).toBeCloseTo(0.65, 5);
    } finally {
      realAero.dispose();
    }
  });

  it('R8-B: hides worldInteractions, cloud strata 1/2 (keeping cumulus stratum 0), and activeCockpit during planarReflRT and restores exact visibility', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    signals.playerAgl = 60;
    signals.overWater = true;

    const worldInteractGroup = new THREE.Group();
    worldInteractGroup.visible = true;
    rig.raw.worldInteractionsVisual = { group: worldInteractGroup, update: vi.fn() };

    const stratum0 = new THREE.Mesh();
    stratum0.visible = true;
    const stratum1 = new THREE.Mesh();
    stratum1.visible = true;
    const stratum2 = new THREE.Mesh();
    stratum2.visible = false; // preserve false on restore
    rig.cloudDeckHandle.strataMeshes = [stratum0, stratum1, stratum2];
    rig.cockpitRoot.visible = true;

    let snap: Record<string, boolean> | null = null;
    rig.terrainHandle.setPlanarClipPass.mockImplementation((on: boolean) => {
      if (on) {
        snap = {
          worldInteract: worldInteractGroup.visible,
          stratum0: stratum0.visible,
          stratum1: stratum1.visible,
          stratum2: stratum2.visible,
          cockpit: rig.cockpitRoot.visible,
        };
      }
    });

    for (let i = 0; i < 4; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    }
    expect(snap).toEqual({
      worldInteract: false,
      stratum0: true,
      stratum1: false,
      stratum2: false,
      cockpit: false,
    });
    expect(worldInteractGroup.visible).toBe(true);
    expect(stratum0.visible).toBe(true);
    expect(stratum1.visible).toBe(true);
    expect(stratum2.visible).toBe(false);
    expect(rig.cockpitRoot.visible).toBe(true);
  });

  it('R8-B / Wave 11A [D8]: aligns mirror plasma peripheral rim veil (0.32..0.78, max 0.28) with freeze threshold (0.42) and forwards vhfBlackoutActive', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const setVhfSpy = vi.fn();
    const cockpitUpdateSpy = vi.fn();
    rig.raw.activeCockpit = { root: rig.cockpitRoot, update: cockpitUpdateSpy, setVhfBlackoutActive: setVhfSpy };

    const mirrorMat = new THREE.ShaderMaterial({
      uniforms: { uMirrorTex: { value: null } },
      vertexShader: 'varying vec2 vMirrorUv; void main() { vMirrorUv = uv; gl_Position = vec4(position, 1.0); }',
      fragmentShader: 'uniform sampler2D uMirrorTex; varying vec2 vMirrorUv; void main() { vec3 col = vec3(0.2); float edgeMask = 1.0; gl_FragColor = vec4(clamp(col, 0.0, 0.70), 1.0); }',
    });
    const mirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.03), mirrorMat);
    rig.cockpitRoot.add(mirrorGlass);
    (WorldRenderer.prototype as unknown as { attachMirrorPlasmaVeil: (r: THREE.Group) => void })
      .attachMirrorPlasmaVeil.call(rig.raw, rig.cockpitRoot);
    expect(mirrorMat.fragmentShader).toContain('uReentryVeil * 0.28 * (1.0 - edgeMask) * (0.75 + 0.25 * wave)');
    expect(mirrorMat.fragmentShader).toContain('clamp(veilMix, 0.0, 0.28)');

    const spaceTelSpy = vi.spyOn(sim, 'getSpaceDynamicsTelemetry').mockReturnValue({
      maxQ: { normalizedLoad: 0, structuralRumble: 0, condensationCollar: 0, overstressed: false },
      cloudPunch: {
        initialized: false, prevInCloudFactor: 0, prevAltM: 60, inCloudRate: 0,
        whiteoutBloom: 0, canopyMoistureBurst: 0, breakoutImpulse: 0,
        punchedOutThisTick: false, punchedInThisTick: false, lastEvent: 'NONE', cooldownSec: 0,
      },
      vhfBlackout: { blackoutActive: true, signalLoss: 1, radioStatic: 1, navDrift: 0.4, plasmaIntensity: 0.9 },
    } as unknown as ReturnType<typeof sim.getSpaceDynamicsTelemetry>);

    // 0.30 -> veil off, mirror runs, vhfBlackout=true forwarded before update
    rig.raw.mirrorHasRendered = false;
    rig.raw.shadowForceRefresh = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    player.aero.reentryHeatFactor = 0.30;
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorMat.uniforms.uReentryVeil.value).toBe(0);
    expect(rig.passLog).toContain('mirrorRT');
    expect(setVhfSpy).toHaveBeenLastCalledWith(true);
    expect(setVhfSpy.mock.invocationCallOrder[0]).toBeLessThan(cockpitUpdateSpy.mock.invocationCallOrder[0]);

    // 0.38 -> veil already fading in while mirror still runs (<= 0.42)
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    player.aero.reentryHeatFactor = 0.38;
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorMat.uniforms.uReentryVeil.value).toBeGreaterThan(0);
    expect(rig.passLog).toContain('mirrorRT');

    // 0.45 -> R11-FIX: veil active AND mirror stays live (reentryPlasma.root hidden in try/finally)
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    player.aero.reentryHeatFactor = 0.45;
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorMat.uniforms.uReentryVeil.value).toBeGreaterThan(0);
    expect(rig.passLog).toContain('mirrorRT');

    // 0.80 -> veil saturated at 1.0, and missing vhfBlackout forwards null
    spaceTelSpy.mockReturnValue(undefined as unknown as ReturnType<typeof sim.getSpaceDynamicsTelemetry>);
    player.aero.reentryHeatFactor = 0.80;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(mirrorMat.uniforms.uReentryVeil.value).toBe(1);
    expect(setVhfSpy).toHaveBeenLastCalledWith(null);
  });

  it('Wave 9B D10: checks cockpit shadow casters iteratively with pre-allocated stacks (zero traverse closures) and handles Object.create mocks', () => {
    const layer1 = new THREE.Layers();
    layer1.set(1);

    const makeMesh = (castShadow: boolean, layer: number, visible = true) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      m.castShadow = castShadow;
      m.layers.set(layer);
      m.visible = visible;
      return m;
    };

    const nestedRoot = new THREE.Group();
    const midGroup = new THREE.Group();
    const deepCaster = makeMesh(true, 1, true);
    midGroup.add(deepCaster);
    nestedRoot.add(midGroup);

    const hiddenBranch = new THREE.Group();
    const hiddenGroup = new THREE.Group();
    hiddenGroup.visible = false;
    hiddenGroup.add(makeMesh(true, 1, true));
    hiddenBranch.add(hiddenGroup);

    const wrongLayerBranch = new THREE.Group();
    wrongLayerBranch.add(makeMesh(true, 0, true));

    const hasVisibleCasterFn = (WorldRenderer.prototype as unknown as {
      hasVisibleCaster: (node: THREE.Object3D, layers: THREE.Layers) => boolean;
    }).hasVisibleCaster;

    // Bare Object.create mock without casterCheckStack works cleanly
    const bareMock = Object.create(WorldRenderer.prototype) as Record<string, unknown>;
    expect(hasVisibleCasterFn.call(bareMock, nestedRoot, layer1)).toBe(true);
    expect(hasVisibleCasterFn.call(bareMock, hiddenBranch, layer1)).toBe(false);
    expect(hasVisibleCasterFn.call(bareMock, wrongLayerBranch, layer1)).toBe(false);
    expect(hasVisibleCasterFn.call(bareMock, makeMesh(false, 1, true), layer1)).toBe(false);

    // Pre-allocated stack is reused and cleared after both true and false returns
    const rig = makeHC2RendererRig('HIGH');
    const casterCheckStack: THREE.Object3D[] = [];
    const cockpitShadowWalkStack: THREE.Object3D[] = [];
    Object.assign(rig.raw, {
      casterCheckStack,
      cockpitShadowWalkStack,
      cockpitShadowHiddenScratch: [],
      lastShadowKind: 'sun',
      lastRtSlot: 'planarReflRT',
      mirrorHasRendered: true,
      mirrorFrameCounter: 1,
      shadowForceRefresh: false,
      cockpitShadowForceRefresh: true,
    });
    expect(hasVisibleCasterFn.call(rig.raw, nestedRoot, layer1)).toBe(true);
    expect(casterCheckStack.length).toBe(0);
    expect(hasVisibleCasterFn.call(rig.raw, hiddenBranch, layer1)).toBe(false);
    expect(casterCheckStack.length).toBe(0);

    // Full cockpit shadow pass never calls Object3D.traverse and preserves/hides exact meshes
    const cockpitRoot = rig.cockpitRoot;
    const traverseSpy = vi.spyOn(cockpitRoot, 'traverse');
    const parentWithCaster = makeMesh(false, 1, true);
    const childGroup = new THREE.Group();
    const deepVisibleCaster = makeMesh(true, 1, true);
    const siblingNonCaster = makeMesh(false, 1, true);
    childGroup.add(deepVisibleCaster, siblingNonCaster);
    parentWithCaster.add(childGroup);

    const parentWithHiddenCaster = makeMesh(false, 1, true);
    const concealedGroup = new THREE.Group();
    concealedGroup.visible = false;
    concealedGroup.add(makeMesh(true, 1, true));
    parentWithHiddenCaster.add(concealedGroup);

    const layer0NonCaster = makeMesh(false, 0, true);
    const alreadyHidden = makeMesh(false, 1, false);
    cockpitRoot.add(parentWithCaster, parentWithHiddenCaster, layer0NonCaster, alreadyHidden);

    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;

    const rendererMock = rig.raw.renderer as {
      getRenderTarget: () => unknown;
      render: ReturnType<typeof vi.fn>;
    };
    const shadowSnap: Record<string, boolean> = {};
    rendererMock.render.mockImplementation(() => {
      if (rendererMock.getRenderTarget() !== rig.raw.shadowScratchRT) return;
      shadowSnap.parentWithCaster = parentWithCaster.visible;
      shadowSnap.deepVisibleCaster = deepVisibleCaster.visible;
      shadowSnap.siblingNonCaster = siblingNonCaster.visible;
      shadowSnap.parentWithHiddenCaster = parentWithHiddenCaster.visible;
      shadowSnap.layer0NonCaster = layer0NonCaster.visible;
      shadowSnap.alreadyHidden = alreadyHidden.visible;
    });

    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(traverseSpy).not.toHaveBeenCalled();
    expect(shadowSnap).toEqual({
      parentWithCaster: true,
      deepVisibleCaster: true,
      siblingNonCaster: false,
      parentWithHiddenCaster: false,
      layer0NonCaster: true,
      alreadyHidden: false,
    });
    expect(siblingNonCaster.visible).toBe(true);
    expect(parentWithHiddenCaster.visible).toBe(true);
    expect(alreadyHidden.visible).toBe(false);
    expect(casterCheckStack.length).toBe(0);
    expect(cockpitShadowWalkStack.length).toBe(0);
    expect(rig.raw.casterCheckStack).toBe(casterCheckStack);
    expect(rig.raw.cockpitShadowWalkStack).toBe(cockpitShadowWalkStack);
  });

  it('Wave 9B D10: releases composer RTs after 120 consecutive PERF frames and lazily re-allocates on promotion', () => {
    const rig = makeHC2RendererRig('HIGH');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    signals.playerAgl = 60;

    const highPassDispose = vi.fn();
    const bloomPass = {
      strength: 0.24,
      enabled: true,
      setSize: vi.fn(),
      dispose: vi.fn(),
      materialHighPassFilter: { dispose: highPassDispose },
    };
    const outputPass = { dispose: vi.fn() };
    const composerDispose = vi.fn();
    rig.raw.bloomPass = bloomPass;
    rig.raw.composer = {
      render: rig.composerRender,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      reset: vi.fn(),
      passes: [bloomPass, outputPass],
      dispose: composerDispose,
    };
    rig.raw.activeComposerSamples = 4;

    // Steady PERF dwell for 119 frames keeps composer alive; promoting early resets counter with zero dispose
    rig.wr.setQualityTier('PERF');
    for (let i = 0; i < 119; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    }
    expect(composerDispose).not.toHaveBeenCalled();
    expect(bloomPass.dispose).not.toHaveBeenCalled();
    expect(rig.raw.composer).not.toBeNull();
    expect(rig.raw.perfDwellFrames).toBe(119);

    rig.wr.setQualityTier('BALANCED');
    expect(rig.raw.perfDwellFrames).toBe(0);
    expect(composerDispose).not.toHaveBeenCalled();

    // Full 120-frame PERF dwell releases composer, bloomPass (+ materialHighPassFilter), and extra passes once
    rig.wr.setQualityTier('PERF');
    for (let i = 0; i < 119; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    }
    expect(composerDispose).not.toHaveBeenCalled();
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(bloomPass.dispose).toHaveBeenCalledTimes(1);
    expect(highPassDispose).toHaveBeenCalledTimes(1);
    expect(outputPass.dispose).toHaveBeenCalledTimes(1);
    expect(composerDispose).toHaveBeenCalledTimes(1);
    expect(rig.raw.composer).toBeNull();
    expect(rig.raw.bloomPass).toBeNull();
    expect(rig.raw.activeComposerSamples).toBe(0);
    expect(rig.raw.perfDwellFrames).toBe(0);

    // Continued steady-state PERF frames perform zero extra disposals or allocations
    for (let i = 0; i < 10; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    }
    expect(composerDispose).toHaveBeenCalledTimes(1);
    expect(rig.raw.composer).toBeNull();

    // Promoting back to BALANCED lazily re-allocates a fresh EffectComposer + UnrealBloomPass + OutputPass
    rig.wr.setQualityTier('BALANCED');
    const rebuiltComposer = rig.raw.composer as {
      renderTarget1: THREE.WebGLRenderTarget;
      renderTarget2: THREE.WebGLRenderTarget;
      passes: Array<{ dispose?: () => void }>;
      dispose: () => void;
    } | null;
    const rebuiltBloom = rig.raw.bloomPass as {
      enabled: boolean;
      renderTargetBright: THREE.WebGLRenderTarget;
      materialHighPassFilter: { dispose: () => void };
      dispose: () => void;
    } | null;
    expect(rebuiltComposer).not.toBeNull();
    expect(rebuiltBloom).not.toBeNull();
    expect(rebuiltBloom!.enabled).toBe(true);
    expect(rebuiltComposer!.renderTarget2.samples).toBe(0);
    expect(rig.raw.activeComposerSamples).toBe(0);

    const rt1DisposeSpy = vi.spyOn(rebuiltComposer!.renderTarget1, 'dispose');
    const rt2DisposeSpy = vi.spyOn(rebuiltComposer!.renderTarget2, 'dispose');
    const rebuiltBloomDisposeSpy = vi.spyOn(rebuiltBloom!, 'dispose');
    const rebuiltHighPassSpy = vi.spyOn(rebuiltBloom!.materialHighPassFilter, 'dispose');
    const rebuiltBrightSpy = vi.spyOn(rebuiltBloom!.renderTargetBright, 'dispose');
    const rebuiltComposerDisposeSpy = vi.spyOn(rebuiltComposer!, 'dispose');

    // Second 120-frame PERF dwell releases the re-allocated composer cleanly (proves counter & cleanup reset)
    rig.wr.setQualityTier('PERF');
    for (let i = 0; i < 120; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    }
    expect(rebuiltBloomDisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltHighPassSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltBrightSpy).toHaveBeenCalledTimes(1);
    expect(rt1DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rt2DisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltComposerDisposeSpy).toHaveBeenCalledTimes(1);
    expect(rig.raw.composer).toBeNull();
    expect(rig.raw.bloomPass).toBeNull();

    // Subsequent releaseComposer() / dispose() call is completely idempotent (no double-dispose)
    (WorldRenderer.prototype as unknown as { releaseComposer: () => void }).releaseComposer.call(rig.raw);
    expect(rebuiltComposerDisposeSpy).toHaveBeenCalledTimes(1);
    expect(rebuiltBloomDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('Wave 10B D10: releases composer immediately on pinned PERF while keeping 120-frame hysteresis for unpinned drops', () => {
    const rig = makeHC2RendererRig('HIGH');
    const realGov = new FrameGovernor({ nativePixelRatio: 1, initialTier: 'HIGH' });
    rig.raw.frameGovernor = realGov;
    Object.assign((rig.raw.renderer as { info: Record<string, unknown> }).info, {
      render: { calls: 0, triangles: 0 },
      memory: { geometries: 0, textures: 0 },
    });
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    signals.playerAgl = 60;

    const makeComposerMocks = () => {
      const highPassDispose = vi.fn();
      const bloomPass = {
        strength: 0.24,
        enabled: true,
        setSize: vi.fn(),
        dispose: vi.fn(),
        materialHighPassFilter: { dispose: highPassDispose },
      };
      const outputPass = { dispose: vi.fn() };
      const composerDispose = vi.fn();
      const composer = {
        render: rig.composerRender,
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        reset: vi.fn(),
        passes: [bloomPass, outputPass],
        dispose: composerDispose,
      };
      return { bloomPass, highPassDispose, outputPass, composer, composerDispose };
    };

    // Unpinned PERF still honors 120-frame dwell hysteresis
    const first = makeComposerMocks();
    rig.raw.bloomPass = first.bloomPass;
    rig.raw.composer = first.composer;
    rig.wr.setQualityTier('PERF', false);
    expect(realGov.isPinned).toBe(false);
    expect(first.composerDispose).not.toHaveBeenCalled();
    expect(rig.raw.composer).not.toBeNull();
    for (let i = 0; i < 119; i++) {
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    }
    expect(first.composerDispose).not.toHaveBeenCalled();
    expect(rig.raw.perfDwellFrames).toBe(119);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(first.composerDispose).toHaveBeenCalledTimes(1);
    expect(first.bloomPass.dispose).toHaveBeenCalledTimes(1);
    expect(first.highPassDispose).toHaveBeenCalledTimes(1);
    expect(first.outputPass.dispose).toHaveBeenCalledTimes(1);
    expect(rig.raw.composer).toBeNull();
    expect(rig.raw.bloomPass).toBeNull();

    // Pinned PERF releases composer IMMEDIATELY inside setQualityTier (0 frames rendered)
    const second = makeComposerMocks();
    rig.raw.bloomPass = second.bloomPass;
    rig.raw.composer = second.composer;
    rig.raw.activeComposerSamples = 4;
    rig.raw.perfDwellFrames = 7;
    rig.wr.setQualityTier('PERF', true);
    expect(realGov.isPinned).toBe(true);
    expect(second.composerDispose).toHaveBeenCalledTimes(1);
    expect(second.bloomPass.dispose).toHaveBeenCalledTimes(1);
    expect(second.highPassDispose).toHaveBeenCalledTimes(1);
    expect(second.outputPass.dispose).toHaveBeenCalledTimes(1);
    expect(rig.raw.composer).toBeNull();
    expect(rig.raw.bloomPass).toBeNull();
    expect(rig.raw.activeComposerSamples).toBe(0);
    expect(rig.raw.perfDwellFrames).toBe(0);

    // Direct pinned-PERF state before render() also releases immediately without incrementing dwell
    const third = makeComposerMocks();
    rig.raw.bloomPass = third.bloomPass;
    rig.raw.composer = third.composer;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(third.composerDispose).toHaveBeenCalledTimes(1);
    expect(rig.raw.composer).toBeNull();
    expect(rig.raw.perfDwellFrames).toBe(0);
  });

  it('Wave 10B D10: prewarmSubtree guards headless mocks, restores state on success/throw, and prewarms speeder/pilot/mounts once', () => {
    const prewarmFn = (WorldRenderer.prototype as unknown as {
      prewarmSubtree: (root: THREE.Object3D | null | undefined) => boolean;
    }).prewarmSubtree;

    // Headless mocks lacking render / setRenderTarget / getRenderTarget / shadowMap / shadowScratchRT return false safely
    const bareGroup = new THREE.Group();
    const bareMock = Object.create(WorldRenderer.prototype) as Record<string, unknown>;
    expect(prewarmFn.call(bareMock, null)).toBe(false);
    expect(prewarmFn.call(bareMock, bareGroup)).toBe(false);
    expect(() =>
      rigSafeAttach(() =>
        WorldRenderer.prototype.setParkedCraftMount.call(bareMock, {
          group: bareGroup,
          setWeathering: vi.fn(),
        })
      )
    ).not.toThrow();
    expect(() =>
      rigSafeAttach(() =>
        WorldRenderer.prototype.attachSpeederScene.call(bareMock, {
          root: bareGroup,
          setPureFlow: vi.fn(),
          setMicroDetailVisible: vi.fn(),
        } as unknown as SpeederScene)
      )
    ).not.toThrow();

    function rigSafeAttach(fn: () => void): void {
      fn();
    }

    const rig = makeHC2RendererRig('ULTRA');
    const rendererMock = rig.raw.renderer as {
      autoClear: boolean;
      shadowMap: { needsUpdate: boolean };
      getRenderTarget: () => unknown;
      setRenderTarget: (rt: unknown) => void;
      render: { mockImplementation: (fn: () => void) => void; mockClear: () => void };
    };
    rendererMock.autoClear = true;
    rendererMock.shadowMap.needsUpdate = true;
    const prevRt = { tag: 'prevRT' };
    rendererMock.setRenderTarget(prevRt);
    const cam = rig.raw.cockpitShadowLayerCam as THREE.PerspectiveCamera;
    cam.layers.set(2);
    const prevCamMask = cam.layers.mask;

    // Attached subtree under a hidden ancestor: enables hidden ancestor WITHOUT layer 31, enables subtree with layer 31
    const hiddenAncestor = new THREE.Group();
    hiddenAncestor.visible = false;
    const sibling = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    sibling.layers.set(0);
    const root = new THREE.Group();
    root.visible = false;
    const childMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    childMesh.visible = false;
    childMesh.frustumCulled = true;
    childMesh.layers.set(0);
    root.add(childMesh);
    hiddenAncestor.add(sibling, root);
    rig.scene.add(hiddenAncestor);

    const scratchNodes: unknown[] = [];
    rig.raw.prewarmSavedNodesScratch = scratchNodes;

    let snap: Record<string, unknown> | null = null;
    rendererMock.render.mockImplementation(() => {
      snap = {
        rt: rendererMock.getRenderTarget(),
        autoClear: rendererMock.autoClear,
        shadowNeedsUpdate: rendererMock.shadowMap.needsUpdate,
        camMask: cam.layers.mask,
        ancestorVis: hiddenAncestor.visible,
        ancestorHas31: (hiddenAncestor.layers.mask & (1 << 31)) !== 0,
        siblingHas31: (sibling.layers.mask & (1 << 31)) !== 0,
        rootVis: root.visible,
        childVis: childMesh.visible,
        childCulled: childMesh.frustumCulled,
        childHas31: (childMesh.layers.mask & (1 << 31)) !== 0,
      };
    });

    expect(prewarmFn.call(rig.raw, root)).toBe(true);
    expect(snap).toEqual({
      rt: rig.raw.shadowScratchRT,
      autoClear: false,
      shadowNeedsUpdate: false,
      camMask: (1 << 31) >>> 0,
      ancestorVis: true,
      ancestorHas31: false,
      siblingHas31: false,
      rootVis: true,
      childVis: true,
      childCulled: false,
      childHas31: true,
    });
    expect(rendererMock.getRenderTarget()).toBe(prevRt);
    expect(rendererMock.autoClear).toBe(true);
    expect(rendererMock.shadowMap.needsUpdate).toBe(true);
    expect(cam.layers.mask).toBe(prevCamMask);
    expect(hiddenAncestor.visible).toBe(false);
    expect(root.visible).toBe(false);
    expect(childMesh.visible).toBe(false);
    expect(childMesh.frustumCulled).toBe(true);
    expect(childMesh.layers.mask).toBe(1);
    expect(scratchNodes.length).toBe(0);

    // Detached root (parent === null) is temporarily added to scene, then cleanly removed even when render() throws
    const detachedRoot = new THREE.Group();
    detachedRoot.visible = false;
    const detachedChild = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    detachedChild.visible = false;
    detachedChild.frustumCulled = true;
    detachedChild.layers.set(0);
    detachedRoot.add(detachedChild);
    rendererMock.render.mockImplementation(() => {
      expect(detachedRoot.parent).toBe(rig.scene);
      expect(detachedChild.visible).toBe(true);
      expect(detachedChild.frustumCulled).toBe(false);
      throw new Error('simulated WebGL fault');
    });
    expect(() => prewarmFn.call(rig.raw, detachedRoot)).toThrow('simulated WebGL fault');
    expect(detachedRoot.parent).toBeNull();
    expect(detachedRoot.visible).toBe(false);
    expect(detachedChild.visible).toBe(false);
    expect(detachedChild.frustumCulled).toBe(true);
    expect(detachedChild.layers.mask).toBe(1);
    expect(rendererMock.getRenderTarget()).toBe(prevRt);
    expect(rendererMock.autoClear).toBe(true);
    expect(rendererMock.shadowMap.needsUpdate).toBe(true);
    expect(cam.layers.mask).toBe(prevCamMask);
    expect(scratchNodes.length).toBe(0);

    // Root attached to an unrelated external parent returns false without touching renderer state
    const externalParent = new THREE.Group();
    const foreignChild = new THREE.Group();
    externalParent.add(foreignChild);
    rendererMock.render.mockClear();
    expect(prewarmFn.call(rig.raw, foreignChild)).toBe(false);
    expect(rendererMock.render).not.toHaveBeenCalled();

    // attachSpeederScene prewarms speederScene.root (including hidden hoverboard/windsurf/pilot/footprintDecals)
    rendererMock.render.mockImplementation(() => {
      if (rendererMock.getRenderTarget() === rig.raw.shadowScratchRT) {
        rig.passLog.push('shadowScratchRT');
      }
    });
    const speederRoot = new THREE.Group();
    const hiddenHover = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    hiddenHover.visible = false;
    speederRoot.add(hiddenHover);
    (rig.raw.externalMountRoot as THREE.Group).add(speederRoot);
    rig.scene.add(rig.raw.externalMountRoot as THREE.Group);
    rig.passLog.length = 0;
    rig.wr.attachSpeederScene({
      root: speederRoot,
      setPureFlow: vi.fn(),
      setMicroDetailVisible: vi.fn(),
    } as unknown as SpeederScene);
    expect(rig.passLog).toEqual(['shadowScratchRT']);
    expect(hiddenHover.visible).toBe(false);

    // setParkedCraftMount prewarms each distinct mount.group strictly once (WeakSet); failed attempt does not poison cache
    const mount1Group = new THREE.Group();
    const mount1 = { group: mount1Group, setWeathering: vi.fn() };
    const savedScratchRT = rig.raw.shadowScratchRT;
    rig.raw.shadowScratchRT = null;
    rig.passLog.length = 0;
    rig.wr.setParkedCraftMount(mount1);
    expect(rig.passLog).toEqual([]);

    rig.raw.shadowScratchRT = savedScratchRT;
    rig.wr.setParkedCraftMount(mount1);
    rig.wr.setParkedCraftMount(mount1);
    rig.wr.setParkedCraftMount(mount1);
    expect(rig.passLog).toEqual(['shadowScratchRT']);

    const mount2Group = new THREE.Group();
    const mount2 = { group: mount2Group, setWeathering: vi.fn() };
    rig.wr.setParkedCraftMount(mount2);
    rig.wr.setParkedCraftMount(mount2);
    expect(rig.passLog).toEqual(['shadowScratchRT', 'shadowScratchRT']);

    // ensureOnFootPilot prewarms onFootPilot.group once on creation
    rig.passLog.length = 0;
    rig.wr.setFirstPersonPilot(true);
    expect(rig.passLog).toEqual(['shadowScratchRT']);
    rig.wr.setFirstPersonPilot(false);
    rig.wr.setFirstPersonPilot(true);
    expect(rig.passLog).toEqual(['shadowScratchRT']);
  });

  it('Wave 10B: syncs fallback onFootPilot pose mapping for all 4 tools (<3.5 m/s) and 5.5 m/s sprint threshold', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    signals.playerAgl = 1;
    sim.deployOnFoot();

    const updateSpy = vi.fn();
    rig.raw.onFootPilot = {
      group: new THREE.Group(),
      setFirstPersonMode: vi.fn(),
      setLocomotionContext: vi.fn(),
      update: updateSpy,
      dispose: vi.fn(),
    };
    type OnFootStateSnapshot = ReturnType<typeof sim.getOnFootState>;
    const ofs = sim.getOnFootState() as {
      -readonly [K in keyof OnFootStateSnapshot]: OnFootStateSnapshot[K];
    } & { isCrouching?: boolean };
    const samplePose = (tool: OnFootStateSnapshot['activeTool'], speedX: number) => {
      ofs.swimming = false;
      ofs.wading = false;
      ofs.grounded = true;
      ofs.wallRunSide = 0;
      ofs.parkourVerb = 'none';
      ofs.ledgeGrabActive = false;
      ofs.quickTurnTimer = 0;
      ofs.activeTool = tool;
      ofs.vel.x = speedX;
      ofs.vel.y = 0;
      ofs.vel.z = 0;
      ofs.isCrouching = false;
      rig.raw.externalOnFootPilotUpdated = false;
      updateSpy.mockClear();
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
      return updateSpy.mock.calls.at(-1)?.[0];
    };

    for (const tool of ['scanner', 'repair', 'grapple', 'rangefinder'] as const) {
      expect(samplePose(tool, 2.0)).toBe('scanning');
      expect(samplePose(tool, 4.0)).toBe('jogging');
    }

    expect(samplePose('none', 5.49)).toBe('jogging');
    expect(samplePose('none', 5.5)).toBe('sprinting');
    expect(samplePose('none', 6.2)).toBe('sprinting');
  });

  it('reuses secondary-pass transforms for the main pass and restores automatic updates after a render failure', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    rig.raw.shadowForceRefresh = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.sunLight.shadow.map = new THREE.WebGLRenderTarget();
    rig.cockpitSunLight.shadow.map = new THREE.WebGLRenderTarget();
    const parent = new THREE.Group();
    const child = new THREE.Object3D();
    parent.add(child);
    parent.visible = false;
    parent.position.x = 12;
    rig.scene.add(parent);
    const updates = vi.spyOn(rig.scene, 'updateMatrixWorld');
    const update = () => {
      if (rig.scene.matrixWorldAutoUpdate) rig.scene.updateMatrixWorld();
    };
    rig.rendererRender.mockImplementation(update);
    rig.composerRender.mockImplementation(() => {
      update();
      throw new Error('main pass failed');
    });
    expect(() => WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT)).toThrow('main pass failed');
    expect(rig.rendererRender).toHaveBeenCalled();
    expect(updates).toHaveBeenCalledTimes(1);
    expect(child.matrixWorld.elements[12]).toBe(12);
    expect(rig.scene.matrixWorldAutoUpdate).toBe(true);
  });

  it('Wave 11A [D8]: hides reentryPlasma.root during mirrorRT pass and restores visibility in finally (including throw & null guard)', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals, player } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const plasmaRoot = (rig.raw.reentryPlasma as ReentryPlasmaVisual).root;
    rig.raw.shadowForceRefresh = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;

    // 1. prevPlasmaVisible = true -> hidden inside mirrorRT, restored to true after
    player.aero.reentryHeatFactor = 0.25;
    let visDuringMirror: boolean | undefined;
    rig.rendererRender.mockImplementation(() => {
      if ((rig.raw.renderer as { getRenderTarget: () => unknown }).getRenderTarget() === rig.raw.mirrorRT) {
        visDuringMirror = plasmaRoot.visible;
      }
    });
    const origPlasmaUpdate = (rig.raw.reentryPlasma as ReentryPlasmaVisual).update.bind(rig.raw.reentryPlasma);
    vi.spyOn(rig.raw.reentryPlasma as ReentryPlasmaVisual, 'update').mockImplementation((input) => {
      origPlasmaUpdate(input);
      plasmaRoot.visible = true;
    });
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(visDuringMirror).toBe(false);
    expect(plasmaRoot.visible).toBe(true);

    // 2. prevPlasmaVisible = false -> stays false after mirrorRT
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    visDuringMirror = undefined;
    vi.spyOn(rig.raw.reentryPlasma as ReentryPlasmaVisual, 'update').mockImplementation(() => {
      plasmaRoot.visible = false;
    });
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(visDuringMirror).toBe(false);
    expect(plasmaRoot.visible).toBe(false);

    // 3. Restores visibility even if mirrorRT renderer.render throws
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    vi.spyOn(rig.raw.reentryPlasma as ReentryPlasmaVisual, 'update').mockImplementation(() => {
      plasmaRoot.visible = true;
    });
    rig.rendererRender.mockImplementation(() => {
      if ((rig.raw.renderer as { getRenderTarget: () => unknown }).getRenderTarget() === rig.raw.mirrorRT) {
        visDuringMirror = plasmaRoot.visible;
        throw new Error('mirror pass boom');
      }
    });
    expect(() => WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT)).toThrow('mirror pass boom');
    expect(visDuringMirror).toBe(false);
    expect(plasmaRoot.visible).toBe(true);

    // 4. Null reentryPlasma is safely guarded
    rig.raw.reentryPlasma = null;
    rig.raw.mirrorHasRendered = false;
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.rendererRender.mockImplementation(() => {});
    expect(() => WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT)).not.toThrow();
  });

  it.each(['PERF', 'HIGH'] as const)('retains submitted world and cockpit programs through the first %s draw', tier => {
    const rig = makeHC2RendererRig(tier);
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const terrain = new THREE.ShaderMaterial();
    const water = new THREE.ShaderMaterial();
    const map = new THREE.Texture();
    const geometry = new THREE.PlaneGeometry();
    const other = new THREE.ShaderMaterial();
    const rock = new THREE.ShaderMaterial();
    const panel = new THREE.MeshStandardMaterial();
    const unlit = new THREE.MeshBasicMaterial();
    const panelMap = new THREE.Texture();
    const panelGeometry = new THREE.BoxGeometry();
    const deferred = [terrain, water, rock, panel].map(resource => vi.spyOn(resource, 'dispose'));
    const immediate = [map, geometry, other, unlit, panelMap, panelGeometry].map(resource => vi.spyOn(resource, 'dispose'));
    Object.assign(rig.raw.renderer as object, {
      properties: { has: (material: unknown) => material === panel || material === rock },
    });
    rig.raw.terrainHandle = { mesh: new THREE.Mesh(geometry, terrain) };
    rig.raw.waterHandle = { mesh: new THREE.Mesh(geometry, water) };
    rig.raw.encounterDisposables = [terrain, other, rock, map, geometry, water, terrain, water, map, rock];
    const root = new THREE.Group();
    root.add(new THREE.Mesh(panelGeometry, [panel, panel, unlit]));
    const retireCockpit = (WorldRenderer.prototype as unknown as {
      disposeCockpit(cockpit: { root: THREE.Group; disposableTextures: THREE.Texture[] }, reusePrograms: boolean): void;
    }).disposeCockpit;
    retireCockpit.call(rig.raw, { root, disposableTextures: [panelMap] }, true);
    const retire = (WorldRenderer.prototype as unknown as {
      disposeEncounterResources(reuseSurfacePrograms?: boolean): void;
    }).disposeEncounterResources;
    retire.call(rig.raw, true);
    for (const dispose of immediate) expect(dispose).toHaveBeenCalledTimes(1);
    for (const dispose of deferred) expect(dispose).not.toHaveBeenCalled();
    rig.raw.terrainHandle = rig.terrainHandle;
    rig.raw.waterHandle = rig.waterHandle;

    let mainDraw = false;
    const draw = tier === 'PERF' ? rig.rendererRender : rig.composerRender;
    draw.mockImplementation(() => {
      if (tier === 'PERF' && (rig.raw.renderer as THREE.WebGLRenderer).getRenderTarget()) return;
      mainDraw = true;
      for (const dispose of deferred) expect(dispose).not.toHaveBeenCalled();
      if (tier === 'HIGH') throw new Error('main draw interrupted');
    });
    const render = () => WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    if (tier === 'HIGH') expect(render).toThrow('main draw interrupted');
    else render();
    expect(mainDraw).toBe(true);
    for (const dispose of deferred) expect(dispose).toHaveBeenCalledTimes(1);
    retire.call(rig.raw);
    for (const dispose of [...deferred, ...immediate]) expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('releases deferred surface programs on another transition or shutdown without a draw', () => {
    const retire = (WorldRenderer.prototype as unknown as {
      disposeEncounterResources(reuseSurfacePrograms?: boolean): void;
    }).disposeEncounterResources;
    const first = new THREE.ShaderMaterial();
    const second = new THREE.ShaderMaterial();
    const a = vi.spyOn(first, 'dispose');
    const b = vi.spyOn(second, 'dispose');
    const host = { terrainHandle: { mesh: { material: first } }, encounterDisposables: [first] };
    retire.call(host, true);
    host.terrainHandle.mesh.material = second;
    host.encounterDisposables = [second];
    retire.call(host, true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    retire.call(host);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('bounds a paused cockpit handover to one old selection and cleans it up on shutdown', () => {
    const retire = (WorldRenderer.prototype as unknown as {
      disposeCockpit(cockpit: { root: THREE.Group }, reusePrograms?: boolean): void;
    }).disposeCockpit;
    const host = { renderer: { properties: { has: () => true } } };
    const selections = Array.from({ length: 3 }, () => {
      const root = new THREE.Group();
      const material = new THREE.MeshStandardMaterial();
      root.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
      return { root, dispose: vi.spyOn(material, 'dispose') };
    });
    retire.call(host, selections[0], true);
    expect(selections[0].dispose).not.toHaveBeenCalled();
    retire.call(host, selections[1], true);
    expect(selections[0].dispose).toHaveBeenCalledTimes(1);
    expect(selections[1].dispose).not.toHaveBeenCalled();
    retire.call(host, selections[2]);
    for (const { dispose } of selections) expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('Wave 11A [D10]: disposeEncounterResources disposes InstancedMesh instanceMatrix buffers without double-disposing geometry or material', () => {
    const geo = new THREE.OctahedronGeometry(0.5, 0);
    const mat = new THREE.ShaderMaterial();
    const wisps = new THREE.InstancedMesh(geo, mat, 4);
    const diamonds = new THREE.InstancedMesh(geo, mat, 4);
    const geoDispose = vi.spyOn(geo, 'dispose');
    const matDispose = vi.spyOn(mat, 'dispose');
    const wispsDispose = vi.spyOn(wisps, 'dispose');
    const diamondsDispose = vi.spyOn(diamonds, 'dispose');

    const host: Record<string, unknown> = {
      encounterDisposables: [geo, mat, wisps, geo, mat, diamonds, wisps, diamonds],
    };
    (WorldRenderer.prototype as unknown as { disposeEncounterResources: () => void })
      .disposeEncounterResources.call(host);

    expect(wispsDispose).toHaveBeenCalledTimes(1);
    expect(diamondsDispose).toHaveBeenCalledTimes(1);
    expect(geoDispose).toHaveBeenCalledTimes(1);
    expect(matDispose).toHaveBeenCalledTimes(1);
    expect(host.encounterDisposables).toEqual([]);
  });

  it('Wave 11A [D3+D10]: defers resize() GPU buffer reallocation to top of render() without clearing canvas while paused', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 60, 0));
    const rendererMock = rig.raw.renderer as {
      getPixelRatio: () => number;
      setPixelRatio: ReturnType<typeof vi.fn>;
      setSize: ReturnType<typeof vi.fn>;
    };
    let activeDpr = 1;
    rendererMock.getPixelRatio = () => activeDpr;
    rendererMock.setPixelRatio.mockImplementation((dpr: number) => {
      activeDpr = dpr;
    });
    const composerMock = {
      render: rig.composerRender,
      setPixelRatio: vi.fn(),
      setSize: vi.fn(),
      reset: vi.fn(),
      passes: [],
      dispose: vi.fn(),
    };
    const bloomMock = { strength: 0.24, enabled: true, setSize: vi.fn() };
    rig.raw.composer = composerMock;
    rig.raw.bloomPass = bloomMock;
    const setNativeDpr = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    Object.assign(rig.frameGovernor, { setNativePixelRatio: setNativeDpr, shadowRefreshEveryNFrames: 4 });
    rig.raw.shadowForceRefresh = false;
    rig.raw.shadowFrameCounter = 0;
    rig.raw.mirrorHasRendered = true;
    rig.raw.mirrorFrameCounter = 1;
    rig.raw.lastShadowKind = 'cockpit';
    rig.raw.lastRtSlot = 'planarReflRT';
    rig.sunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.cockpitSunLight.shadow.map = { texture: new THREE.Texture(), dispose: vi.fn() } as unknown as THREE.WebGLRenderTarget;
    rig.sunLight.shadow.needsUpdate = false;

    const origWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      value: { devicePixelRatio: 2 },
      configurable: true,
    });
    try {
      const updateProjSpy = vi.spyOn(rig.camera, 'updateProjectionMatrix');
      rig.frameGovernor.targetPixelRatio = 2;

      // First resize detects DPR change (true) -> updates camera immediately, defers all GPU setSize/setPixelRatio
      rig.wr.resize(1600, 900);
      expect(rig.raw.viewportWidth).toBe(1600);
      expect(rig.raw.viewportHeight).toBe(900);
      expect(rig.camera.aspect).toBeCloseTo(1600 / 900, 6);
      expect(updateProjSpy).toHaveBeenCalledTimes(1);
      expect(setNativeDpr).toHaveBeenCalledWith(2);
      expect(rendererMock.setPixelRatio).not.toHaveBeenCalled();
      expect(rendererMock.setSize).not.toHaveBeenCalled();
      expect(composerMock.setPixelRatio).not.toHaveBeenCalled();
      expect(composerMock.setSize).not.toHaveBeenCalled();
      expect(bloomMock.setSize).not.toHaveBeenCalled();
      expect(rig.raw.shadowForceRefresh).toBe(false);

      // Second resize with no DPR change (false) preserves pending DPR change and updates dimensions
      rig.wr.resize(1440, 810);
      rig.frameGovernor.targetPixelRatio = 1.5;
      expect(rendererMock.setSize).not.toHaveBeenCalled();

      // Next render() applies deferred DPR (using latest targetPixelRatio) and sizes once before drawing
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
      expect(rendererMock.setPixelRatio).toHaveBeenCalledWith(1.5);
      expect(composerMock.setPixelRatio).toHaveBeenCalledWith(1.5);
      expect(rendererMock.setSize).toHaveBeenCalledWith(1440, 810);
      expect(composerMock.setSize).toHaveBeenCalledWith(1440, 810);
      expect(bloomMock.setSize).toHaveBeenCalledWith(2160, 1215);
      expect(rendererMock.setSize.mock.invocationCallOrder[0]).toBeLessThan(
        rig.composerRender.mock.invocationCallOrder[0]
      );
      expect(rig.sunLight.shadow.needsUpdate).toBe(true);

      // Subsequent render() does not re-apply resize
      rendererMock.setPixelRatio.mockClear();
      rendererMock.setSize.mockClear();
      composerMock.setPixelRatio.mockClear();
      composerMock.setSize.mockClear();
      bloomMock.setSize.mockClear();
      WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
      expect(rendererMock.setPixelRatio).not.toHaveBeenCalled();
      expect(rendererMock.setSize).not.toHaveBeenCalled();
      expect(composerMock.setPixelRatio).not.toHaveBeenCalled();
      expect(composerMock.setSize).not.toHaveBeenCalled();
      expect(bloomMock.setSize).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: origWindow,
        configurable: true,
      });
    }
  });
});
