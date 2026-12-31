import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

const capturedLocCtxCalls: Array<{
  ref: unknown;
  eyePitchRad: number | undefined;
}> = [];
const capturedEventOrder: string[] = [];

vi.mock('../src/pilot/pilot3dModel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/pilot/pilot3dModel')>();
  return {
    ...actual,
    createPilot3DModel: (...args: Parameters<typeof actual.createPilot3DModel>) => {
      const model = actual.createPilot3DModel(...args);
      const origSetCtx = model.setLocomotionContext;
      const origUpdate = model.update;
      model.setLocomotionContext = (ctx) => {
        capturedEventOrder.push('setLocomotionContext');
        capturedLocCtxCalls.push({
          ref: ctx,
          eyePitchRad: ctx?.eyePitchRad,
        });
        origSetCtx(ctx);
      };
      model.update = (...updateArgs) => {
        capturedEventOrder.push('update');
        origUpdate(...updateArgs);
      };
      return model;
    },
  };
});

import { ENCOUNTERS } from '../src/campaign/encounters';
import { createSpeederScene, type SpeederSceneCameraOut } from '../src/render/speederScene';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { createEmptyBoardingState, type VehicleMode } from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';

const REPO_ROOT = path.resolve(__dirname, '..');

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function transpileFn<T>(src: string, fnName: string, args: Record<string, unknown> = {}): T {
  const transpiled = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const keys = Object.keys(args);
  const vals = keys.map((k) => args[k]);
  return new Function(...keys, `${transpiled}\nreturn ${fnName};`)(...vals) as T;
}

describe('Hill Climb II Round 21 speeder & main fixes', () => {
  it('(a) forwards params.eyePitchRad in 1P and zeros it in 3P using a zero-GC scratch before pilot3d.update', () => {
    capturedLocCtxCalls.length = 0;
    capturedEventOrder.length = 0;

    const enc = ENCOUNTERS.find((e) => e.id === 'calibration');
    if (!enc) throw new Error('calibration encounter missing');
    const terrain = new RegionTerrain(enc.terrainConfig);
    const scene = createSpeederScene();
    scene.syncWorld(enc.terrainConfig.biome, terrain, enc.climateConfig, []);

    const groundY = terrain.heightAt(0, 0);
    const hb = createHoverboardState({ x: 0, y: groundY + 0.5, z: 0 }, 0);
    hb.active = true;
    const ws = createWindsurfState({ x: 0, y: groundY + 0.5, z: 0 }, 0);
    ws.active = true;
    const trans = createEmptyBoardingState();
    const camOut: SpeederSceneCameraOut = {
      active: false,
      pos: { x: 0, y: 0, z: 0 },
      lookAt: { x: 0, y: 0, z: 0 },
      fovDeg: 64,
    };

    const baseParams = {
      mode: 'hoverboard' as VehicleMode,
      transition: trans,
      hoverboard: hb,
      windsurf: ws,
      hoverDeployAlpha: 1,
      windsurfRigRaiseAlpha: 0,
      tierAccentHex: 0x38bdf8,
      biome: enc.terrainConfig.biome,
      terrain,
      climate: enc.climateConfig,
      docks: [],
      cameraMode: 'chase' as const,
      dt: 1 / 60,
      simTime: 1.0,
    };

    try {
      // 1P with live lookdown pitch
      scene.update({ ...baseParams, firstPerson: true, eyePitchRad: -0.52 }, camOut);
      expect(capturedLocCtxCalls.length).toBeGreaterThan(0);
      const firstCall = capturedLocCtxCalls[capturedLocCtxCalls.length - 1];
      expect(firstCall.eyePitchRad).toBeCloseTo(-0.52, 6);
      expect(capturedEventOrder.slice(-2)).toEqual(['setLocomotionContext', 'update']);

      // 1P with non-finite eyePitchRad falls back to 0
      scene.update({ ...baseParams, firstPerson: true, eyePitchRad: Number.NaN }, camOut);
      const nanCall = capturedLocCtxCalls[capturedLocCtxCalls.length - 1];
      expect(nanCall.eyePitchRad).toBe(0);
      expect(nanCall.ref).toBe(firstCall.ref);

      // 1P with undefined eyePitchRad falls back to 0
      scene.update({ ...baseParams, firstPerson: true, eyePitchRad: undefined }, camOut);
      const undefCall = capturedLocCtxCalls[capturedLocCtxCalls.length - 1];
      expect(undefCall.eyePitchRad).toBe(0);
      expect(undefCall.ref).toBe(firstCall.ref);

      // 3P forces eyePitchRad to 0 even if caller passed a pitched value
      scene.update({ ...baseParams, firstPerson: false, eyePitchRad: -0.52 }, camOut);
      const tpCall = capturedLocCtxCalls[capturedLocCtxCalls.length - 1];
      expect(tpCall.eyePitchRad).toBe(0);
      expect(tpCall.ref).toBe(firstCall.ref);
      expect(capturedEventOrder.slice(-2)).toEqual(['setLocomotionContext', 'update']);

      // Windsurf 1P forwards live eyePitchRad as well
      scene.update(
        { ...baseParams, mode: 'windsurf', windsurfRigRaiseAlpha: 1, firstPerson: true, eyePitchRad: -0.37 },
        camOut
      );
      const wsCall = capturedLocCtxCalls[capturedLocCtxCalls.length - 1];
      expect(wsCall.eyePitchRad).toBeCloseTo(-0.37, 6);
      expect(wsCall.ref).toBe(firstCall.ref);
    } finally {
      scene.dispose();
    }
  });

  it('(b) syncSpeederFrame sets sp.eyePitchRad before speederScene.update and reuses speederTotalPitch for getFirstPersonEyeWorldPos', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    const methodStart = mainSrc.indexOf('private syncSpeederFrame(');
    expect(methodStart).toBeGreaterThan(-1);
    const bodyStart = mainSrc.indexOf('{', methodStart);
    const endMarker = 'this.applyCameraBlendAndOverride(';
    const endCall = mainSrc.indexOf(endMarker, bodyStart);
    expect(endCall).toBeGreaterThan(bodyStart);
    const endBlock = mainSrc.indexOf(');', endCall);
    expect(endBlock).toBeGreaterThan(endCall);

    const slice = mainSrc.slice(bodyStart + 1, endBlock + 2);
    const fn = transpileFn<(this: Record<string, unknown>, dt: number, alpha?: number) => void>(
      `function runSyncSpeederFrame(dt: number, alpha = 1): void {\n${slice}\n}\n}`,
      'runSyncSpeederFrame',
      {
        clamp,
        TIER_ACCENT_HEX: { 1: 0x38bdf8 },
        LaminarApp: { ON_FOOT_NEAR_PLANE: 0.05 },
      }
    );

    const makeState = (
      mode: VehicleMode,
      camMode: 'first_person' | 'chase',
      lookPitch: number,
      hbRoll = 0,
      wsHeelRad = 0
    ) => {
      const order: string[] = [];
      let pitchAtUpdate: number | undefined;
      let eyePitchArg: number | undefined;
      const sp: Record<string, unknown> = {};
      const applyCameraBlendAndOverride = vi.fn();
      const onFootCamEuler = new THREE.Euler();
      const speederCamQuatScratch = new THREE.Quaternion();
      const state: Record<string, unknown> = {
        sim: {
          simTime: 2.0,
          terrain: { config: { biome: 'aurora_fjord' } },
          climate: { config: { seaLevelTempC: 10 } },
          encounter: { hudDisabledPureFlow: false },
          getPlayer: () => ({ tier: 1, aero: { agsmActive: false, agl: 0 }, pos: { x: 0, y: 0, z: 0 } }),
          getVehicleMode: () => mode,
          getHoverboardState: () => ({ pos: { x: 0, y: 1, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, roll: hbRoll }),
          getWindsurfState: () => ({ pos: { x: 0, y: 1, z: 0 }, vel: { x: 0, y: 0, z: 0 }, headingRad: 0, heelRad: wsHeelRad }),
          getSpeederPropRuntime: () => null,
          getLandingDocks: () => [],
          getOnFootState: () => ({ pos: { x: 0, y: 0, z: 0 } }),
          getLocomotionVisorTelemetry: () => ({}),
        },
        orchestrator: {
          state: { active: false, parkedCraftPos: { x: 0, y: 0, z: 0 }, parkedCraftYaw: 0, parkedOnWater: false },
          isFirstPerson: camMode === 'first_person',
          hoverDeployAlpha: 1,
          windsurfRigRaiseAlpha: mode === 'windsurf' ? 1 : 0,
          magFlashPulse: 0,
          rollRad: 0,
          getCraftMountVisual: () => null,
        },
        interpolateSpeederHoverboard: (hb: unknown) => hb,
        interpolateSpeederWindsurf: (ws: unknown) => ws,
        nextTier: 1,
        nonAircraftCameraMode: camMode,
        speederCameraMode: 'chase',
        speederLookPitch: lookPitch,
        speederLookYaw: 0,
        speederUpdateParams: sp,
        speederCamOut: { active: true, pos: { x: 0, y: 2, z: 5 }, lookAt: { x: 0, y: 1, z: 0 }, fovDeg: 64 },
        speederEyeScratch: new THREE.Vector3(),
        onFootCamPosScratch: { x: 0, y: 0, z: 0 },
        onFootCamLookAtScratch: { x: 0, y: 0, z: 0 },
        onFootCamEuler,
        speederCamQuatScratch,
        visorTelemetryScratch: {},
        camBlendActive: false,
        pendingSpeederFpEnter: false,
        wasOnFootRendered: false,
        rangefinderZoomBlend: 0,
        renderer: {
          setParkedCraftMount: vi.fn(),
          setFirstPersonPilot: vi.fn(),
          setVisorVisible: vi.fn(),
          updateVisorFromLocomotion: vi.fn(),
          setExternalCameraOverride: vi.fn(),
        },
        speederScene: {
          update: (params: { eyePitchRad?: number }) => {
            order.push('update');
            pitchAtUpdate = params.eyePitchRad;
          },
          getFirstPersonEyeWorldPos: (out: THREE.Vector3, pitchRad: number) => {
            order.push('getFirstPersonEyeWorldPos');
            eyePitchArg = pitchRad;
            return out.set(0, 2.5, 0);
          },
          setFirstPersonMode: vi.fn(),
        },
        hud: { updateOnFootHud: vi.fn(), updateSpeederHud: vi.fn() },
        audio: { setSlideScrape: vi.fn() },
        applyCameraBlendAndOverride,
      };
      return {
        state,
        getResults: () => ({
          order,
          pitchAtUpdate,
          eyePitchArg,
          spEyePitch: sp.eyePitchRad,
          rollArg: applyCameraBlendAndOverride.mock.calls[0]?.[3] as number | undefined,
          eulerZ: onFootCamEuler.z,
          quat: speederCamQuatScratch,
        }),
      };
    };

    // Hoverboard neutral 1P -> -0.26 bias forwarded identically to both calls
    const hbNeutral = makeState('hoverboard', 'first_person', 0);
    fn.call(hbNeutral.state, 1 / 60, 1);
    expect(hbNeutral.getResults().order).toEqual(['update', 'getFirstPersonEyeWorldPos']);
    expect(hbNeutral.getResults().pitchAtUpdate).toBeCloseTo(-0.26, 6);
    expect(hbNeutral.getResults().eyePitchArg).toBe(hbNeutral.getResults().pitchAtUpdate);

    // Windsurf neutral 1P -> -0.12 bias forwarded identically to both calls
    const wsNeutral = makeState('windsurf', 'first_person', 0);
    fn.call(wsNeutral.state, 1 / 60, 1);
    expect(wsNeutral.getResults().pitchAtUpdate).toBeCloseTo(-0.12, 6);
    expect(wsNeutral.getResults().eyePitchArg).toBe(wsNeutral.getResults().pitchAtUpdate);

    // Positive-sign 1P camera roll matches hoverboard deckPivot (+roll) and windsurf boardPivot (+heel) Z tilt
    const hbRollPos = makeState('hoverboard', 'first_person', 0, 0.4, 0);
    fn.call(hbRollPos.state, 1 / 60, 1);
    expect(hbRollPos.getResults().rollArg).toBeCloseTo(0.4 * 0.45, 6);
    expect(hbRollPos.getResults().eulerZ).toBeCloseTo(0.4 * 0.45, 6);
    const expectedHbQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(-0.26, 0, 0.4 * 0.45, 'YXZ')
    );
    expect(hbRollPos.getResults().quat.dot(expectedHbQuat)).toBeCloseTo(1, 6);

    const hbRollNeg = makeState('hoverboard', 'first_person', 0, -0.36, 0);
    fn.call(hbRollNeg.state, 1 / 60, 1);
    expect(hbRollNeg.getResults().rollArg).toBeCloseTo(-0.36 * 0.45, 6);
    expect(hbRollNeg.getResults().eulerZ).toBeCloseTo(-0.36 * 0.45, 6);

    const wsHeelPos = makeState('windsurf', 'first_person', 0, 0, 0.32);
    fn.call(wsHeelPos.state, 1 / 60, 1);
    expect(wsHeelPos.getResults().rollArg).toBeCloseTo(0.32 * 0.45, 6);
    expect(wsHeelPos.getResults().eulerZ).toBeCloseTo(0.32 * 0.45, 6);
    const expectedWsQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(-0.12, 0, 0.32 * 0.45, 'YXZ')
    );
    expect(wsHeelPos.getResults().quat.dot(expectedWsQuat)).toBeCloseTo(1, 6);

    const wsHeelNeg = makeState('windsurf', 'first_person', 0, 0, -0.28);
    fn.call(wsHeelNeg.state, 1 / 60, 1);
    expect(wsHeelNeg.getResults().rollArg).toBeCloseTo(-0.28 * 0.45, 6);
    expect(wsHeelNeg.getResults().eulerZ).toBeCloseTo(-0.28 * 0.45, 6);

    // Source parity guard against opposite-sign camera roll relative to deckPivot/boardPivot +Z
    const hbModelSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/speeders/hoverboardModel.ts'), 'utf8');
    const wsModelSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/speeders/windsurfModel.ts'), 'utf8');
    expect(mainSrc).toContain(
      "const rollRad = vMode === 'windsurf' ? ws.heelRad * 0.45 : hb.roll * 0.45;"
    );
    expect(mainSrc).not.toContain('-ws.heelRad * 0.45');
    expect(mainSrc).not.toContain('-hb.roll * 0.45');
    expect(hbModelSrc).toContain('finite(state.roll) + bobRoll + clamp(carve * 0.10, -0.14, 0.14)');
    expect(wsModelSrc).toContain("boardPivot.rotation.set(pitch, 0, heel, 'YXZ');");

    // Hoverboard deep lookdown (-0.55) -> neutral weight 0, clamped to [-0.66, 0.78]
    const hbDown = makeState('hoverboard', 'first_person', -0.55);
    fn.call(hbDown.state, 1 / 60, 1);
    expect(hbDown.getResults().pitchAtUpdate).toBeCloseTo(-0.55, 6);
    expect(hbDown.getResults().eyePitchArg).toBe(hbDown.getResults().pitchAtUpdate);

    // Lower & upper pitch clamps
    const hbLowClamp = makeState('hoverboard', 'first_person', -1.2);
    fn.call(hbLowClamp.state, 1 / 60, 1);
    expect(hbLowClamp.getResults().pitchAtUpdate).toBeCloseTo(-0.66, 6);
    expect(hbLowClamp.getResults().eyePitchArg).toBeCloseTo(-0.66, 6);

    const hbHighClamp = makeState('hoverboard', 'first_person', 1.2);
    fn.call(hbHighClamp.state, 1 / 60, 1);
    expect(hbHighClamp.getResults().pitchAtUpdate).toBeCloseTo(0.78, 6);
    expect(hbHighClamp.getResults().eyePitchArg).toBeCloseTo(0.78, 6);

    // 3P chase passes 0
    const mainSrcTailCheck = mainSrc.slice(methodStart, endBlock + 2);
    expect(mainSrcTailCheck).toContain('sp.eyePitchRad = speederTotalPitch;');
    expect(mainSrcTailCheck).toContain('const totalPitch = speederTotalPitch;');
    expect(mainSrcTailCheck.indexOf('sp.eyePitchRad = speederTotalPitch;')).toBeLessThan(
      mainSrcTailCheck.indexOf('this.speederScene.update(sp, this.speederCamOut);')
    );

    const hbChaseFn = transpileFn<(this: Record<string, unknown>, dt: number, alpha?: number) => void>(
      `function runSyncSpeederFrameChase(dt: number, alpha = 1): void {\n${mainSrc.slice(
        bodyStart + 1,
        mainSrc.indexOf('if (isTransitioning)', bodyStart)
      )}\n}`,
      'runSyncSpeederFrameChase',
      {
        clamp,
        TIER_ACCENT_HEX: { 1: 0x38bdf8 },
        LaminarApp: { ON_FOOT_NEAR_PLANE: 0.05 },
      }
    );
    const hbChase = makeState('hoverboard', 'chase', -0.55);
    hbChaseFn.call(hbChase.state, 1 / 60, 1);
    expect(hbChase.getResults().pitchAtUpdate).toBe(0);
    expect(hbChase.getResults().eyePitchArg).toBeUndefined();
  });

  it('(c) deployOnFootGrounded clears stale radio toast via app.hud.clearRadio?.()', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    const fnStart = mainSrc.indexOf('deployOnFootGrounded(opts) {');
    expect(fnStart).toBeGreaterThan(-1);
    const tailStart = mainSrc.indexOf('app.syncLandingSceneryVisibility(false);', fnStart);
    expect(tailStart).toBeGreaterThan(fnStart);
    const tailEnd = mainSrc.indexOf('app.syncSpeederFrame(FIXED_DT, 1);', tailStart);
    expect(tailEnd).toBeGreaterThan(tailStart);

    const tailSlice = mainSrc.slice(
      tailStart,
      tailEnd + 'app.syncSpeederFrame(FIXED_DT, 1);'.length
    );
    const runTail = transpileFn<(app: Record<string, unknown>) => void>(
      `function runDeployTail(app: any): void {\n${tailSlice}\n}`,
      'runDeployTail',
      { FIXED_DT: 1 / 60 }
    );

    const callOrder: string[] = [];
    const appWithClear = {
      syncLandingSceneryVisibility: vi.fn(),
      hud: {
        updateSpeederHud: vi.fn((arg: unknown) => {
          expect(arg).toBeNull();
          callOrder.push('updateSpeederHud');
        }),
        clearRadio: vi.fn(() => {
          callOrder.push('clearRadio');
        }),
        setSpeederModeActive: vi.fn(),
      },
      modalFrameRendered: true,
      syncSpeederFrame: vi.fn(),
    };
    runTail(appWithClear);
    expect(appWithClear.hud.updateSpeederHud).toHaveBeenCalledWith(null);
    expect(appWithClear.hud.clearRadio).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['updateSpeederHud', 'clearRadio']);

    // Optional chaining stays safe if clearRadio is absent
    const appNoClear = {
      syncLandingSceneryVisibility: vi.fn(),
      hud: {
        updateSpeederHud: vi.fn(),
        setSpeederModeActive: vi.fn(),
      },
      modalFrameRendered: true,
      syncSpeederFrame: vi.fn(),
    };
    expect(() => runTail(appNoClear)).not.toThrow();
    expect(appNoClear.hud.updateSpeederHud).toHaveBeenCalledWith(null);
  });

  it('(d) beginVehicleTransition resets O2 state on on_foot enter/exit and O2 depth uses pilot head height (ofs.pos.y + 1.55)', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');

    // Part 1: beginVehicleTransition resets onFootBreathHoldSec & lastLowO2WarnTime when fromMode or toMode is on_foot
    const transStart = mainSrc.indexOf('private beginVehicleTransition(');
    expect(transStart).toBeGreaterThan(-1);
    const transBodyStart = mainSrc.indexOf('{', transStart);
    const transGuardEnd = mainSrc.indexOf(
      '// Capture live momentum',
      transBodyStart
    );
    expect(transGuardEnd).toBeGreaterThan(transBodyStart);
    const runTransGuard = transpileFn<
      (this: Record<string, unknown>, toMode: Exclude<VehicleMode, 'boarding'>) => void
    >(
      `function runTransGuard(toMode: string): void {\n${mainSrc.slice(transBodyStart + 1, transGuardEnd)}\n}`,
      'runTransGuard'
    );

    const makeTransState = (fromMode: VehicleMode) => ({
      sim: {
        getPlayer: () => ({ id: 'p1' }),
        getVehicleMode: () => fromMode,
      },
      hud: { clearTransientCameraToast: vi.fn() },
      setKneeboardOpen: vi.fn(),
      clearFlightInput: vi.fn(),
      clearHoverState: vi.fn(),
      releasePointerLockIfActive: vi.fn(),
      parkourRunActive: true,
      parkourRunElapsedSec: 12,
      parkourRunWaypointHit: true,
      lastWallRunSide: 1,
      onFootWallRunYawActive: true,
      prevPilotVelValid: true,
      prevQuickTurnActive: true,
      onFootBreathHoldSec: 42,
      lastLowO2WarnTime: 18,
    });

    const exitState = makeTransState('on_foot');
    runTransGuard.call(exitState, 'hoverboard');
    expect(exitState.onFootBreathHoldSec).toBe(0);
    expect(exitState.lastLowO2WarnTime).toBe(-10);

    const enterState = makeTransState('aircraft');
    runTransGuard.call(enterState, 'on_foot');
    expect(enterState.onFootBreathHoldSec).toBe(0);
    expect(enterState.lastLowO2WarnTime).toBe(-10);

    const unrelatedState = makeTransState('hoverboard');
    runTransGuard.call(unrelatedState, 'windsurf');
    expect(unrelatedState.onFootBreathHoldSec).toBe(42);
    expect(unrelatedState.lastLowO2WarnTime).toBe(18);

    // Part 2: on-foot O2 depth uses pilot head height (ofs.pos.y + 1.55), decoupled from 3P chase cam height
    const onFootMethodStart = mainSrc.indexOf('private updateOnFootFrame(');
    const tailStart = mainSrc.indexOf('const nearest = this.sim.getNearestInteractable();', onFootMethodStart);
    const endMarker = 'this.hud.updateOnFootHud?.(hudOut);';
    const tailEnd = mainSrc.indexOf(endMarker, tailStart);
    const runOnFootTail = transpileFn<
      (this: Record<string, unknown>, dt: number, ofs: unknown, visorTel: unknown, toolOut: unknown) => void
    >(
      `function runOnFootTail(dt: number, ofs: any, visorTel: any, toolOut: any): void {\n${mainSrc.slice(
        tailStart,
        tailEnd + endMarker.length
      )}\n}`,
      'runOnFootTail',
      { getRequiredToolHint: () => '' }
    );

    const makeOnFootState = () => ({
      sim: {
        simTime: 10,
        encounter: { hudDisabledPureFlow: false },
        getNearestInteractable: () => ({ found: false, canInteract: false, distM: Infinity }),
        canMantleThinIce: () => false,
        getScannerOutput: () => null,
        getWrongModeHint: () => '',
        getParkedCraftPos: () => ({ x: 999, y: 0, z: 999 }),
      },
      audio: { playCockpitFoley: vi.fn() },
      transmitRadioBark: vi.fn(),
      hud: { updateOnFootHud: vi.fn() },
      paused: false,
      onFootBreathHoldSec: 0,
      lastLowO2WarnTime: -10,
      onFootCamPosScratch: { x: 0, y: 12, z: 0 }, // 3P chase cam ABOVE waterHeight=10
      onFootHudScratch: {} as Record<string, unknown>,
      nonAircraftCameraMode: 'chase',
      onFootFirstPerson: false,
    });

    const ofsSubmerged = {
      waterHeight: 10,
      swimming: true,
      wading: false,
      groundHeight: 0,
      grounded: false,
      pos: { x: 0, y: 6, z: 0 }, // pilotHeadY = 7.55 -> pilotHeadDepthM = 2.45 > 1.5
      vel: { x: 0, y: 0, z: 0 },
      stamina: 1,
      activeTool: 'none',
    };
    const visorTel = {
      speedMps: 0,
      flowMeter: 0,
      flowSpeed: 0,
      chainRank: 'C',
      chainTimer: 0,
      parkourVerb: 'none',
      verbLabel: '',
      stamina: 1,
      heatLoad: 0,
      frostLoad: 0,
      surfaceKind: 'water',
      wading: false,
      swimming: true,
      hydroSkipping: false,
      wallRunSide: 0,
      activeTool: 'none',
    };
    const toolOut = {
      activePrompt: '',
      scannerPulseAlpha: 0,
      rangefinderHasLock: false,
      rangefinderDistM: 0,
      rangefinderTargetLabel: '',
    };

    const st = makeOnFootState();
    runOnFootTail.call(st, 2.0, ofsSubmerged, visorTel, toolOut);
    expect(st.onFootBreathHoldSec).toBeCloseTo(2.0, 6);
    expect(st.onFootHudScratch.submersionM).toBeCloseTo(2.45, 6);
    expect(st.onFootHudScratch.toolPrompt).toBe('');

    // Camera dipped underwater (camY = 6) while pilot head is <= 1.5m deep (pos.y = 7.05 -> head = 8.6 -> depth = 1.4m)
    st.onFootCamPosScratch.y = 6;
    st.lastLowO2WarnTime = 5;
    const ofsSurfaced = { ...ofsSubmerged, pos: { x: 0, y: 7.05, z: 0 } };
    runOnFootTail.call(st, 0.1, ofsSurfaced, visorTel, toolOut);
    expect(st.onFootBreathHoldSec).toBe(0);
    expect(st.lastLowO2WarnTime).toBe(-10);
    expect(st.onFootHudScratch.submersionM).toBeCloseTo(1.4, 6);
  });
});
