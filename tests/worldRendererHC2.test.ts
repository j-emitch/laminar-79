import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createDefaultDossier } from '../src/ai/dossier';
import { WorldRenderer } from '../src/render/worldRenderer';
import { AutoExposureController, AUTO_EXPOSURE_MAX, AUTO_EXPOSURE_MIN, createAutoExposureInput } from '../src/render/autoExposure';
import { PlanarReflectionController } from '../src/render/planarReflection';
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
    shadowRefreshEveryNFrames: initialTier === 'ULTRA' ? 1 : initialTier === 'HIGH' ? 2 : initialTier === 'BALANCED' ? 3 : 4,
    bloomEnabled: initialTier !== 'PERF',
    targetPixelRatio: 1,
    recordFrame: () => false,
    getPerfSnapshot: noop,
  };

  const terrainHandle = {
    mesh: new THREE.Mesh(),
    uniforms: { uMeshCenterXZ: { value: new THREE.Vector2() } },
    update: vi.fn(),
    setSunShadow: vi.fn(),
    setShadowTapCount: vi.fn(),
    setContactOccluders: vi.fn(),
  };
  const waterHandle = {
    mesh: new THREE.Mesh(),
    uniforms: { uMeshCenterXZ: { value: new THREE.Vector2() } },
    update: vi.fn(),
    setSunShadow: vi.fn(),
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

  const visorRoot = new THREE.Group();
  const helmetVisor = {
    root: visorRoot,
    update: vi.fn(),
    updateFromLocomotion: vi.fn(),
    renderPass: vi.fn(),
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
    autoExposure: new AutoExposureController(1.02),
    autoExposureInput: createAutoExposureInput(),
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
    livingEcosystems: null,
    secretSitesVisual: null,
    lastDiscoveredSecretCount: -1,
    speederScene: null,
    fallbackFootprintDecals: null,
    pureFlowMode: false,
    microDetailVisible: true,
    expeditionHorizonOverride: null,
    onFootPilot: null,
    firstPersonPilotEnabled: false,
    pilotLocomotionCtx: null,
    externalOnFootPilotUpdated: false,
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
      exposure: 1.02, cockpitVisible: true, visorVisible: false, kineticStreaksVisible: false,
      nearCascadeActive: false, livingEcosystemDrawables: 0, secretSitesDrawables: 0, microDetailVisible: true,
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
    biomePropsHandle,
    bloomPass: { strength: 0.24, enabled: initialTier !== 'PERF', setSize: noop },
    camera,
    cloudDeckHandle: null,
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
    composer: { render: composerRender, setPixelRatio: noop, setSize: noop, reset: vi.fn(), passes: [], dispose: vi.fn() },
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
    outerTerrainMeshes: [],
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
    reentryBowGroup: new THREE.Group(),
    reentryBowLight: { intensity: 0 },
    reentryBowMat: { uniforms: { uTime: { value: 0 }, uHeat: { value: 0 } } },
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
    scenicLandmarks: null,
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

  it('retargets cockpitSunLight to ±18m texel-snapped Near Cascade exterior and restores ±0.92m Layer-1 in cockpit', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(12, 40, -18));
    signals.playerAgl = 40;
    const baseTotal = rig.sunLight.intensity;

    // Switch to exterior -> near cascade
    rig.wr.setCockpitVisible(false);
    expect(rig.cockpitSunLight.parent).toBe(rig.scene);
    expect(rig.cockpitSunLight.shadow.camera.left).toBe(-18);
    expect(rig.cockpitSunLight.shadow.camera.right).toBe(18);
    expect(rig.cockpitSunLight.shadow.camera.top).toBe(18);
    expect(rig.cockpitSunLight.shadow.camera.bottom).toBe(-18);
    expect(rig.cockpitSunLight.layers.mask).toBe(1); // Layer 0 only
    expect(rig.sunLight.intensity + rig.cockpitSunLight.intensity).toBeCloseTo(baseTotal, 4);

    // Render frame to trigger near-cascade texel snap
    rig.wr.setExternalCameraOverride(true, vec3(14.37, 2.0, -7.83), vec3(14.37, 2.0, -20), 75, 0, undefined, 0.13);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.passLog).toContain('shadowScratchRT');
    expect(rig.cockpitSunLight.shadow.map).not.toBeNull();

    // Switch back to cockpit -> exact Layer-1 ±0.92m restore
    rig.wr.setCockpitVisible(true);
    expect(rig.cockpitSunLight.parent).toBe(rig.cockpitRoot);
    expect(rig.cockpitSunLight.shadow.camera.left).toBeCloseTo(-0.92, 4);
    expect(rig.cockpitSunLight.shadow.camera.right).toBeCloseTo(0.92, 4);
    expect(rig.cockpitSunLight.layers.mask).toBe(2); // Layer 1 only
    expect(rig.sunLight.intensity).toBeCloseTo(baseTotal, 4);
  });

  it('staggers sunShadow, mirrorRT, and planarReflRT into separate frames and bypasses composer on PERF', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 80, 0));
    signals.playerAgl = 80;
    signals.overWater = true;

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

    // Switch to > 260m AGL -> planar reflection disabled
    signals.playerAgl = 320;
    rig.passLog.length = 0;
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.passLog).not.toContain('planarReflRT');
    const lastReflCall = rig.waterHandle.setPlanarReflection.mock.calls.at(-1);
    expect(lastReflCall?.[2]).toBe(false);

    // Switch to PERF -> bypass EffectComposer completely & release planar RT & set 4 shadow taps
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
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);
  });

  it('drives clamped CPU EV100 auto-exposure without readPixels and maps quality tiers to shadow taps & caustics', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 50, 0));
    signals.playerAgl = 50;

    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.raw.renderer && (rig.raw.renderer as { toneMappingExposure: number }).toneMappingExposure).toBeGreaterThanOrEqual(AUTO_EXPOSURE_MIN);
    expect((rig.raw.renderer as { toneMappingExposure: number }).toneMappingExposure).toBeLessThanOrEqual(AUTO_EXPOSURE_MAX);
    expect((rig.raw.renderer as { readPixels: ReturnType<typeof vi.fn> }).readPixels).not.toHaveBeenCalled();
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(9);
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(true);

    rig.frameGovernor.qualityTier = 'HIGH';
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(5);
    expect(rig.waterHandle.setCausticsChromatic).toHaveBeenLastCalledWith(false);

    rig.frameGovernor.qualityTier = 'BALANCED';
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect(rig.terrainHandle.setShadowTapCount).toHaveBeenLastCalledWith(4);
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

  it('reentryPlasma updates cleanly and hides legacy reentryBowGroup', () => {
    const rig = makeHC2RendererRig('ULTRA');
    const { sim, signals } = createTestSim('twin_mirrors', vec3(0, 600, 0));
    rig.wr.updateReentryPlasma({ heatFactor: 0.72, machNumber: 3.4, corridorStatus: 'STEEP', isVhfBlackout: true, dt: FIXED_DT, simTime: 2.0 });
    expect((rig.raw.reentryPlasma as ReentryPlasmaVisual).isVisible()).toBe(true);
    expect((rig.raw.reentryBowGroup as THREE.Group).visible).toBe(false);
    WorldRenderer.prototype.render.call(rig.raw, sim, signals, 1, FIXED_DT);
    expect((rig.raw.reentryBowGroup as THREE.Group).visible).toBe(false);
    (rig.raw.reentryPlasma as ReentryPlasmaVisual).dispose();
  });
});
