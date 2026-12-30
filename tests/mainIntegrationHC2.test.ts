import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createDefaultDossier,
  recordParkourBestMs,
  recordSecretDiscovered,
} from '../src/ai/dossier';
import {
  createOnFootHeadOutput,
  createOnFootHeadState,
  ON_FOOT_BASE_FOV_DEG,
  ON_FOOT_MAX_FOV_DEG,
  stepOnFootHeadKinematics,
} from '../src/cockpit/headKinematics';
import { createMountOrchestrator } from '../src/boarding/mountOrchestrator';
import { ON_FOOT_NEAR_PLANE_M } from '../src/pilot/pilotConstants';
import { SECRET_SITE_IDS } from '../src/sim/discoveryAtlas';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import {
  createDefaultInputRouterContext,
  createEmptyInputRouteResult,
  routeKeyDownInto,
} from '../src/sim/inputRouter';

describe('main.ts Hill Climb II integration contracts', () => {
  const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');

  it('wires all required HC2 modules and guards in src/main.ts', () => {
    const requiredPatterns = [
      /routeKeyDownInto\(/,
      /case 'release_pointer_lock':/,
      /case 'toggle_first_person':/,
      /case 'toggle_atlas':/,
      /case 'toggle_pure_flow':/,
      /case 'toggle_on_foot':/,
      /stepOnFootHeadKinematics\(/,
      /setExternalCameraOverride\(/,
      /ON_FOOT_NEAR_PLANE = ON_FOOT_NEAR_PLANE_M/,
      /setFirstPersonPilot\?\.\(/,
      /setVisorVisible\?\.\(/,
      /updateVisorFromLocomotion\?\.\(/,
      /updateJourneymanAudio\?\.\(/,
      /triggerFootstep\?\.\(/,
      /triggerWallRunTap\?\.\(/,
      /triggerVaultSlap\?\.\(/,
      /triggerLandingImpact\?\.\(/,
      /triggerMachBoom\?\.\(/,
      /triggerVhfCarrierPop\?\.\(/,
      /recordSecretDiscovered\(/,
      /recordParkourBestMs\(/,
      /sim\.deployOnFoot\(/,
      /sim\.exitOnFootToSpeeder\(/,
      /sim\.hotBoardAircraft\(/,
      /updateReentryPlasma\?\.\(/,
      /setExpeditionHorizonParams\?\.\(/,
      /attachSpeederScene\?\.\(/,
      /vhfBlackout\.blackoutActive/,
      /createFieldAtlas\(/,
    ];
    for (const pattern of requiredPatterns) {
      expect(mainSource).toMatch(pattern);
    }
    expect(ON_FOOT_NEAR_PLANE_M).toBe(0.13);
    expect(mainSource).not.toMatch(/nearPlane\s*[:=]\s*0\.0[0-7]/);
  });

  it('routes Escape, F3/\\, V, M, and Digit7 cleanly across modes', () => {
    const out = createEmptyInputRouteResult();

    // Pointer lock Escape releases pointer lock ONLY without opening Hangar
    const lockedCtx = createDefaultInputRouterContext({
      mode: 'on_foot',
      pointerLockActive: true,
    });
    expect(routeKeyDownInto(out, 'Escape', lockedCtx).action).toBe('release_pointer_lock');

    // F3 and Backslash flip 1P/3P; V stays Pure Flow ONLY
    expect(routeKeyDownInto(out, 'F3', lockedCtx).action).toBe('toggle_first_person');
    expect(routeKeyDownInto(out, 'Backslash', lockedCtx).action).toBe('toggle_first_person');
    expect(routeKeyDownInto(out, 'KeyV', lockedCtx).action).toBe('toggle_pure_flow');

    // M preserves Wing-Glance Right in aircraft, opens Atlas outside aircraft
    const airCtx = createDefaultInputRouterContext({ mode: 'aircraft' });
    expect(routeKeyDownInto(out, 'KeyM', airCtx).action).toBe('wing_glance_right');
    expect(routeKeyDownInto(out, 'KeyM', lockedCtx).action).toBe('toggle_atlas');
    expect(routeKeyDownInto(out, 'F2', airCtx).action).toBe('toggle_atlas');

    // Digit7 respects liftSchoolDetentsActive unless Alt is held
    const schoolCtx = createDefaultInputRouterContext({
      mode: 'aircraft',
      liftSchoolDetentsActive: true,
    });
    expect(routeKeyDownInto(out, 'Digit7', schoolCtx).action).toBe('flight_school_detent');
    expect(
      routeKeyDownInto(out, 'Digit7', { ...schoolCtx, isAltHeld: true }).action
    ).toBe('toggle_on_foot');

    // Digit6 cycles all 4 non-aircraft camera modes including first_person
    const footCtx = createDefaultInputRouterContext({ mode: 'on_foot' });
    const c1 = routeKeyDownInto(out, 'Digit6', footCtx, { cameraMode: 'orbit' });
    expect(c1.action).toBe('cycle_camera');
    expect(c1.nextCameraMode).toBe('first_person');
    const c2 = routeKeyDownInto(out, 'Digit6', footCtx, { cameraMode: 'first_person' });
    expect(c2.nextCameraMode).toBe('chase');
  });

  it('preserves >= 85% velocity and chainRank across kinetic hot-swaps & 1P orchestrator', () => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'calibration',
      title: 'Test',
      subtitle: 'Test',
      bpm: 120,
      shearLayers: [],
      thermals: [],
      skylabActive: false,
      hudDisabledPureFlow: false,
      calibrationRings: [],
      spawns: [
        {
          id: 'player',
          name: 'Operator',
          isPlayer: true,
          tier: 'sol_drifter',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: { x: 0, y: 12, z: 0 },
          vel: { x: 0, y: 0, z: -30 },
          harmony: 100,
        },
      ],
    });
    const player = sim.getPlayer()!;
    player.aero.flowChainRank = 2;

    const orch = createMountOrchestrator('aircraft');
    orch.startTransition('on_foot', {
      craftTier: player.tier,
      craftPos: { x: 0, y: 10, z: 0 },
      craftYaw: 0,
      targetPos: { x: 0, y: 10, z: -3 },
      targetYaw: 0,
      onWater: false,
      firstPerson: true,
      startCameraPos: { x: 0, y: 11.6, z: 0 },
      startCameraLookAt: { x: 0, y: 11.6, z: -10 },
      startCameraRollRad: 0,
      targetCameraRollRad: 0,
    });
    expect(orch.state.durationSec).toBeLessThanOrEqual(0.95);
    let completed = null;
    for (let i = 0; i < 120 && completed === null; i++) {
      completed = orch.step(FIXED_DT, i * FIXED_DT);
    }
    expect(completed).toBe('on_foot');

    sim.deployOnFoot({ vel: { x: 0, y: 0, z: -30 }, yaw: 0 });
    const footSpeed = Math.hypot(
      sim.getOnFootState().vel.x,
      sim.getOnFootState().vel.y,
      sim.getOnFootState().vel.z
    );
    expect(footSpeed).toBeGreaterThanOrEqual(30 * 0.85);
    const footRank = sim.getPlayer()!.aero.flowChainRank ?? 0;
    expect(footRank).toBeGreaterThanOrEqual(1);

    sim.exitOnFootToSpeeder('hoverboard');
    const hbSpeed = Math.hypot(
      sim.getHoverboardState().vel.x,
      sim.getHoverboardState().vel.y,
      sim.getHoverboardState().vel.z
    );
    expect(hbSpeed).toBeGreaterThanOrEqual(footSpeed * 0.85);

    sim.hotBoardAircraft();
    const airSpeed = Math.hypot(player.vel.x, player.vel.y, player.vel.z);
    expect(airSpeed).toBeGreaterThanOrEqual(hbSpeed * 0.85);
    expect(player.aero.flowChainRank ?? 0).toBeGreaterThanOrEqual(footRank);
  });

  it('persists secrets and parkour PBs without mutating dossier.chart', () => {
    const base = createDefaultDossier();
    const origChartJson = JSON.stringify(base.chart);
    const secretId = SECRET_SITE_IDS[0];
    const withSecret = recordSecretDiscovered(base, secretId, new Set(SECRET_SITE_IDS));
    expect(withSecret.atlas?.secrets).toContain(secretId);
    expect(JSON.stringify(withSecret.chart)).toBe(origChartJson);

    const withPb = recordParkourBestMs(withSecret, 'calibration_flow', 18420);
    expect(withPb.parkourBestMs?.calibration_flow).toBe(18420);
    expect(JSON.stringify(withPb.chart)).toBe(origChartJson);

    // Slower time must not overwrite PB
    const unchanged = recordParkourBestMs(withPb, 'calibration_flow', 22100);
    expect(unchanged).toBe(withPb);
  });

  it('keeps 1P on-foot head kinematics FOV bounded and finite', () => {
    const state = createOnFootHeadState();
    const out = createOnFootHeadOutput();
    stepOnFootHeadKinematics(
      state,
      out,
      {
        speedMs: 11.2,
        walkPhase: 1.5,
        grounded: true,
        isSprinting: true,
        flowFactor: 1,
        vaultKickPulse: 1,
        bodyYawRad: 0.4,
        lookYawRad: 0,
        lookPitchRad: 0.1,
      },
      FIXED_DT
    );
    expect(Number.isFinite(out.fovDeg)).toBe(true);
    expect(out.fovDeg).toBeGreaterThanOrEqual(ON_FOOT_BASE_FOV_DEG);
    expect(out.fovDeg).toBeLessThanOrEqual(ON_FOOT_MAX_FOV_DEG);
    expect(Number.isFinite(out.rollRad)).toBe(true);
  });

  it('wires Round-2 GR1 hub fixes cleanly across main.ts and jevClient.ts', () => {
    const jevSource = readFileSync(resolve(process.cwd(), 'src/ai/jevClient.ts'), 'utf8');
    const r2Patterns = [
      /launchDirectlyIntoOnFoot\(/,
      /mode === 'on_foot'/,
      /cam\.updateMatrixWorld\(true\)/,
      /cam\.getWorldPosition\(/,
      /cam\.getWorldQuaternion\(/,
      /sp\.firstPerson\s*=/,
      /sp\.instantFirstPersonCam\s*=/,
      /setParkedCraftMount\?\.\(/,
      /ON_FOOT_EYE_LOCAL_OFFSET_Z = -0\.125/,
      /ON_FOOT_EYE_PITCH_FORWARD_SHIFT_M = 0\.032/,
      /return 'crouching'/,
      /hi\.dutyFactor\s*=/,
      /hi\.landingEventSeq\s*=/,
      /fp\.lateralOffsetM = 0\.11/,
      /sys\?\.planetRadiusMeters/,
      /sys\?\.atmosphereScaleHeight/,
      /this\.sim\.hotBoardAircraft\(\{/,
      /scannerYawAlreadyApplied\s*=\s*true/,
      /advanceRadioOverlay\?\.\(/,
      /formatSecretDisplayName\(/,
      /recordPoiSpotted\(/,
      /consumeDiscoveryEvents\(/,
      /consumeInteractableEvents\(/,
      /getWrongModeHint\(/,
      /case 'select_tool':/,
      /case 'cycle_tool':/,
      /case 'cancel_tool':/,
      /lastPointerLockExitMs/,
      /computeCavernFactor\(/,
      /worldVolcanicFactor/,
      /worldAuroraFactor/,
      /this\.audio\.isMuted\(\) \|\| this\.paused/,
      /__laminarTestHooks/,
      /setQualityTier\(/,
      /setReentryState\(/,
      /setWeathering\(/,
      /deployOnFootGrounded\(/,
    ];
    for (const pattern of r2Patterns) {
      expect(mainSource).toMatch(pattern);
    }
    expect(mainSource).not.toMatch(/planetRadiusM\s*:/);
    expect(mainSource).not.toMatch(/headOut\.rollRad \* 0\.35/);
    expect(jevSource).toMatch(/\.env\?\.PROD/);
  });

  it('guards Escape within 120ms after pointer lock exit and routes on-foot tool actions', () => {
    const out = createEmptyInputRouteResult();
    const graceCtx = createDefaultInputRouterContext({
      mode: 'on_foot',
      pointerLockActive: false,
      lastPointerLockExitMs: 1000,
      nowMs: 1080,
    });
    expect(routeKeyDownInto(out, 'Escape', graceCtx).action).toBe('release_pointer_lock');

    const expiredCtx = createDefaultInputRouterContext({
      mode: 'on_foot',
      pointerLockActive: false,
      lastPointerLockExitMs: 1000,
      nowMs: 1200,
    });
    expect(routeKeyDownInto(out, 'Escape', expiredCtx).action).toBe('open_hangar');

    expect(routeKeyDownInto(out, 'Digit1', expiredCtx).action).toBe('select_tool');
    expect(routeKeyDownInto(out, 'Digit2', expiredCtx).tool).toBe('rangefinder');
    expect(routeKeyDownInto(out, 'Digit3', expiredCtx).tool).toBe('grapple');
    expect(routeKeyDownInto(out, 'KeyG', expiredCtx).tool).toBe('repair');
    expect(routeKeyDownInto(out, 'BracketRight', expiredCtx).action).toBe('cycle_tool');
    expect(routeKeyDownInto(out, 'KeyX', expiredCtx).action).toBe('cancel_tool');
  });

  it('enforces Wave 10B parking, kinetic transfer, wet-step, loadHistory, sprint, HUD, and zero-delete contracts', () => {
    // [P1-6a] Forward parking blocked near narrow piers / vine anchors with off-corridor fallback
    expect(mainSource).toMatch(/private isNearVineAnchor\(/);
    expect(mainSource).toMatch(/const allowForwardCandidate = !narrowPier && !nearVineAnchor;/);
    expect(mainSource).toMatch(/const offCorridorDist = 12\.5;/);

    // [P2-19a] 0.40m apron wingtip buffer at all three parking sites & setCraftTier re-clamp
    const bufferMatches = mainSource.match(/widthM \* 0\.5 - halfSpan - 0\.40/g) ?? [];
    expect(bufferMatches.length).toBeGreaterThanOrEqual(4);
    expect(mainSource).toMatch(/app\.reclampParkedCraftLateral\(pPos, yHint\);/);
    // Concrete arithmetic sanity: 13m apron with sol_drifter halfSpan=5.1 => 1.0m lateral offset (parkX=201.0)
    expect(Math.min(3.6, Math.max(0, 13 * 0.5 - 5.1 - 0.4))).toBeCloseTo(1.0, 6);

    // [P1-13a / Wave 11B D9] Unified >= 4.0 m/s kinetic launch & haptic gating split from warm-chain preservation
    const kineticLaunchMatches =
      mainSource.match(/const kineticLaunch = this\.pendingHotSwapSpeed >= 4\.0;/g) ?? [];
    expect(kineticLaunchMatches.length).toBe(3);
    expect(mainSource).toMatch(/const preserveChain = this\.pendingHotSwapChainRank > 0;/);
    expect(mainSource).toMatch(/if \(kineticLaunch \|\| preserveChain\)/);
    expect(mainSource).not.toMatch(/this\.pendingHotSwapSpeed >= 4\.0 \|\| this\.pendingHotSwapChainRank > 0/);
    expect(mainSource).not.toMatch(/this\.pendingHotSwapFromMode === 'on_foot' && this\.pendingHotSwapSpeed >= 4/);

    // [P0-3b] loadHistory reset inside teleportAircraft and setReentryState
    expect(mainSource).toMatch(/import \{ loadHistory, recordLoad \} from '\.\/cockpit\/loadHistory';/);
    const resetCalls = mainSource.match(/app\.resetLoadHistoryForPlayer\(player\);/g) ?? [];
    expect(resetCalls.length).toBe(2);

    // [P1-15c] 6th wet boot step event & live wave height sampling for water_ring decals
    expect(mainSource).toMatch(/wetBootPrintThisTick/);
    expect(mainSource).toMatch(/Boolean\(onFootEvents\?\.wetBootPrintThisTick\)/);
    expect(mainSource).toMatch(/const liveWaterY = sampleWaterSurface\(/);

    // [P2-18a] Unified sprint threshold in mapOnFootToPilotPose
    expect(mainSource).toMatch(/if \(horizSpeedMs >= 5\.5\) return 'sprinting';/);
    expect(mainSource).not.toMatch(/if \(horizSpeedMs >= 7\.2\) return 'sprinting';/);

    // [P2-19c] Zero-GC parkedCraftDistM passed to updateOnFootHud when < 25m
    expect(mainSource).toMatch(/hudOut\.parkedCraftDistM =/);
    expect(mainSource).toMatch(/parkedDistM < 25 \? parkedDistM : undefined/);

    // [P2-20a/c] Zero delete on inputsScratch and quiet speeder [F3] camera toggle
    expect(mainSource).not.toMatch(/delete\s+(?:this\.)?inputs/);
    expect(mainSource).toMatch(/this\.setInputScratch\(/);
    expect(mainSource).toMatch(/this\.clearInputsScratch\(\);/);
    expect(mainSource).not.toMatch(/SPEEDER CAM \/\//);
  });
});
