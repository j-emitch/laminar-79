import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAMERA_CYCLE_ORDER,
  InputRouter,
  createDefaultInputRouterContext,
  createEmptyInputRouteResult,
  cycleCameraMode,
  isSpeederKeyAllowed,
  routeKeyDown,
  routeKeyDownInto,
  type CameraMode,
  type VehicleMode,
} from '../src/sim/inputRouter';

const ALL_MODES: readonly VehicleMode[] = [
  'aircraft',
  'hoverboard',
  'windsurf',
  'on_foot',
  'boarding',
];

const NON_AIRCRAFT_MODES: readonly VehicleMode[] = [
  'hoverboard',
  'windsurf',
  'on_foot',
  'boarding',
];

describe('InputRouter purity and contract', () => {
  it('has zero Three.js or DOM runtime references in src/sim/inputRouter.ts', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/sim/inputRouter.ts'), 'utf8');
    expect(src).not.toMatch(/\bfrom\s+['"]three['"]/);
    expect(src).not.toMatch(/\bTHREE\b/);
    expect(src).not.toMatch(/\bwindow\b/);
    expect(src).not.toMatch(/\bdocument\b/);
    expect(src).not.toMatch(/\bKeyboardEvent\b/);
    expect(src).not.toMatch(/\bHTMLElement\b/);
  });

  it('reuses out-param cleanly and clears stale optional payloads', () => {
    const out = createEmptyInputRouteResult();
    const ctxDetent = createDefaultInputRouterContext({
      mode: 'aircraft',
      liftSchoolDetentsActive: true,
    });
    const ctxAir = createDefaultInputRouterContext({ mode: 'aircraft' });
    const ctxFoot = createDefaultInputRouterContext({ mode: 'on_foot' });

    expect(routeKeyDownInto(out, 'Digit7', ctxDetent)).toBe(out);
    expect(out.action).toBe('flight_school_detent');
    expect(out.detent).toBe(7);

    expect(routeKeyDownInto(out, 'Digit2', ctxAir)).toBe(out);
    expect(out.action).toBe('set_crt_mode');
    expect(out.crtMode).toBe('nav');
    expect(out.detent).toBeUndefined();

    expect(routeKeyDownInto(out, 'BracketRight', ctxAir)).toBe(out);
    expect(out.action).toBe('cycle_world');
    expect(out.worldDelta).toBe(1);
    expect(out.crtMode).toBeUndefined();

    expect(routeKeyDownInto(out, 'Digit6', ctxFoot, { cameraMode: 'chase' })).toBe(out);
    expect(out.action).toBe('cycle_camera');
    expect(out.nextCameraMode).toBe('low_action');
    expect(out.worldDelta).toBeUndefined();

    expect(routeKeyDownInto(out, 'KeyY', ctxFoot)).toBe(out);
    expect(out.action).toBe('none');
    expect(out.nextCameraMode).toBeUndefined();
    expect(out.passToFlightKeys).toBe(false);
  });
});

describe('Formation Flight School detents 4-9 & O vs speeder/on-foot keys', () => {
  it('computes speederKeyAllowed = !liftSchoolDetentsActive || isAltHeld', () => {
    expect(isSpeederKeyAllowed({ liftSchoolDetentsActive: false, isAltHeld: false })).toBe(true);
    expect(isSpeederKeyAllowed({ liftSchoolDetentsActive: false, isAltHeld: true })).toBe(true);
    expect(isSpeederKeyAllowed({ liftSchoolDetentsActive: true, isAltHeld: false })).toBe(false);
    expect(isSpeederKeyAllowed({ liftSchoolDetentsActive: true, isAltHeld: true })).toBe(true);
  });

  it('never steals Flight School detents 4-9 or light-throw O when Alt is not held', () => {
    const ctx = createDefaultInputRouterContext({
      mode: 'aircraft',
      liftSchoolDetentsActive: true,
      isAltHeld: false,
      isChorus: true,
    });

    for (const stop of [4, 5, 6, 7, 8, 9] as const) {
      for (const prefix of ['Digit', 'Numpad'] as const) {
        const res = routeKeyDown(`${prefix}${stop}`, ctx);
        expect(res.action).toBe('flight_school_detent');
        expect(res.detent).toBe(stop);
        expect(res.passToFlightKeys).toBe(true);
        expect(res.preventDefault).toBe(false);
      }
    }

    const d7 = routeKeyDown('Digit7', ctx);
    expect(d7.action).not.toBe('toggle_on_foot');

    const keyO = routeKeyDown('KeyO', ctx);
    expect(keyO.action).toBe('flight_school_light_throw');
    expect(keyO.action).not.toBe('toggle_mount');
    expect(keyO.passToFlightKeys).toBe(true);
    expect(keyO.preventDefault).toBe(false);
  });

  it('allows Digit4/5/6/7 and KeyO when Alt is held during Flight School detents', () => {
    const airCtx = createDefaultInputRouterContext({
      mode: 'aircraft',
      liftSchoolDetentsActive: true,
      isAltHeld: true,
    });

    expect(routeKeyDown('Digit4', airCtx).action).toBe('deploy_hoverboard');
    expect(routeKeyDown('Digit5', airCtx).action).toBe('deploy_windsurf');
    expect(routeKeyDown('Digit6', airCtx).action).toBe('toggle_speeder_cam');
    expect(routeKeyDown('Digit7', airCtx).action).toBe('toggle_on_foot');
    expect(routeKeyDown('Numpad7', airCtx).action).toBe('toggle_on_foot');
    expect(routeKeyDown('KeyO', airCtx).action).toBe('toggle_mount');
    expect(routeKeyDown('Digit8', airCtx).action).toBe('none');
    expect(routeKeyDown('Digit9', airCtx).action).toBe('none');

    // Mode swaps must not pass through to FlightKeys once allowed.
    for (const code of ['Digit4', 'Digit5', 'Digit6', 'Digit7', 'KeyO']) {
      expect(routeKeyDown(code, airCtx).passToFlightKeys).toBe(false);
    }
  });

  it('gates Digit4/5/6/7 and KeyO in non-aircraft modes when detents flag is set without Alt', () => {
    for (const mode of ['hoverboard', 'windsurf', 'on_foot'] as const) {
      const blocked = createDefaultInputRouterContext({
        mode,
        liftSchoolDetentsActive: true,
        isAltHeld: false,
      });
      for (const code of ['Digit4', 'Digit5', 'Digit6', 'Digit7', 'KeyO']) {
        const res = routeKeyDown(code, blocked);
        expect(res.action).toBe('none');
        expect(res.passToFlightKeys).toBe(false);
      }

      const allowedWithAlt = createDefaultInputRouterContext({
        mode,
        liftSchoolDetentsActive: true,
        isAltHeld: true,
      });
      expect(routeKeyDown('Digit4', allowedWithAlt).action).toBe('deploy_hoverboard');
      expect(routeKeyDown('Digit5', allowedWithAlt).action).toBe('deploy_windsurf');
      expect(routeKeyDown('Digit6', allowedWithAlt).action).toBe('cycle_camera');
      expect(routeKeyDown('Digit7', allowedWithAlt).action).toBe('toggle_on_foot');
      expect(routeKeyDown('KeyO', allowedWithAlt).action).toBe('toggle_mount');
    }
  });

  it('retains held movement during a surface mount without buffering actions or flight commands', () => {
    for (const target of ['on_foot', 'hoverboard', 'windsurf'] as const) {
      const mid = createDefaultInputRouterContext({ mode: 'boarding', boardingTarget: target });
      const ready = createDefaultInputRouterContext({ mode: target });
      for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowRight', 'ArrowUp', 'ShiftLeft', 'ShiftRight']) {
        const action = routeKeyDown(code, mid).action;
        expect(action).toEqual(routeKeyDown(code, ready).action);
        expect(action).not.toBe('none');
      }
      for (const code of ['Digit4', 'KeyO', 'Digit7', 'Space', 'KeyF', 'KeyC', 'KeyQ', 'ControlLeft']) {
        expect(routeKeyDown(code, mid).action).toBe('none');
      }
      expect(routeKeyDown('KeyW', { ...mid, isMetaHeld: true }).action).toBe('none');
      expect(routeKeyDown('KeyW', { ...mid, boardingTarget: 'aircraft' }).action).toBe('none');
    }
  });

  it('suppresses mode-switch keys during boarding, Ctrl/Meta chords, and key repeats', () => {
    const boarding = createDefaultInputRouterContext({ mode: 'boarding' });
    for (const code of ['Digit4', 'Digit5', 'Digit7', 'KeyO']) {
      expect(routeKeyDown(code, boarding).action).toBe('none');
    }

    const ctrlAir = createDefaultInputRouterContext({ mode: 'aircraft', isCtrlHeld: true });
    for (const code of ['Digit4', 'Digit5', 'Digit6', 'Digit7', 'KeyO']) {
      expect(routeKeyDown(code, ctrlAir).action).toBe('none');
    }

    const foot = createDefaultInputRouterContext({ mode: 'on_foot' });
    for (const code of ['Digit4', 'Digit5', 'Digit6', 'Digit7', 'KeyO']) {
      expect(routeKeyDown(code, foot, { metaKey: true }).action).toBe('none');
      expect(routeKeyDown(code, foot, { repeat: true }).action).toBe('none');
    }
  });

  it('cycles camera first_person -> chase -> low_action -> orbit -> first_person on Digit6 in non-aircraft modes', () => {
    expect(CAMERA_CYCLE_ORDER).toEqual(['first_person', 'chase', 'low_action', 'orbit']);
    expect(cycleCameraMode('first_person')).toBe('chase');
    expect(cycleCameraMode('chase')).toBe('low_action');
    expect(cycleCameraMode('low_action')).toBe('orbit');
    expect(cycleCameraMode('orbit')).toBe('first_person');

    for (const mode of NON_AIRCRAFT_MODES) {
      const router = new InputRouter('first_person');
      const ctx = createDefaultInputRouterContext({ mode });
      const seq: CameraMode[] = [];
      for (let i = 0; i < 4; i++) {
        const res = router.route(i % 2 === 0 ? 'Digit6' : 'Numpad6', ctx);
        expect(res.action).toBe('cycle_camera');
        expect(res.preventDefault).toBe(true);
        expect(res.passToFlightKeys).toBe(false);
        seq.push(res.nextCameraMode!);
      }
      expect(seq).toEqual(['chase', 'low_action', 'orbit', 'first_person']);
    }

    const airRes = routeKeyDown('Digit6', createDefaultInputRouterContext({ mode: 'aircraft' }));
    expect(airRes.action).toBe('toggle_speeder_cam');
    expect(airRes.action).not.toBe('cycle_camera');
  });
});

describe('Global camera, optics, Wing-Glance M, and Atlas routing', () => {
  it('binds F3/Backslash to toggle_first_person and keeps KeyV as global toggle_pure_flow', () => {
    for (const mode of ALL_MODES) {
      const ctx = createDefaultInputRouterContext({ mode });
      expect(routeKeyDown('F3', ctx).action).toBe('toggle_first_person');
      expect(routeKeyDown('Backslash', ctx).action).toBe('toggle_first_person');
      expect(routeKeyDown('KeyV', ctx).action).toBe('toggle_pure_flow');
      expect(routeKeyDown('KeyV', ctx).action).not.toBe('toggle_first_person');

      // Pure Flow and F3/Backslash MUST NOT toggle behind open Atlas.
      const atlasCtx = createDefaultInputRouterContext({ mode, atlasOpen: true });
      expect(routeKeyDown('KeyV', atlasCtx).action).toBe('none');
      expect(routeKeyDown('F3', atlasCtx).action).toBe('none');
      expect(routeKeyDown('Backslash', atlasCtx).action).toBe('none');

      // Ctrl/Meta/Alt chords and repeat must not fire Pure Flow.
      expect(routeKeyDown('KeyV', { ...ctx, isCtrlHeld: true }).action).toBe('none');
      expect(routeKeyDown('KeyV', { ...ctx, isAltHeld: true }).action).toBe('none');
      expect(routeKeyDown('KeyV', ctx, { metaKey: true }).action).toBe('none');
      expect(routeKeyDown('KeyV', ctx, { repeat: true }).action).toBe('none');
      expect(routeKeyDown('F3', ctx, { repeat: true }).action).toBe('none');
      expect(routeKeyDown('Backslash', ctx, { repeat: true }).action).toBe('none');
    }
  });

  it('preserves aircraft Wing-Glance Right M while using F2 globally and M outside aircraft/boarding for Atlas', () => {
    for (const mode of ALL_MODES) {
      expect(routeKeyDown('F2', createDefaultInputRouterContext({ mode })).action).toBe(
        mode === 'boarding' ? 'none' : 'toggle_atlas'
      );
      expect(
        routeKeyDown('F2', createDefaultInputRouterContext({ mode, atlasOpen: true })).action
      ).toBe('toggle_atlas');
    }

    const airCtx = createDefaultInputRouterContext({ mode: 'aircraft' });
    const airM = routeKeyDown('KeyM', airCtx);
    expect(airM.action).toBe('wing_glance_right');
    expect(airM.action).not.toBe('toggle_atlas');
    expect(airM.preventDefault).toBe(false);

    // When Atlas was opened with F2 in aircraft, KeyM closes it to match the HUD footer (CLOSE: ESC · F2 · M).
    const airAtlasM = routeKeyDown(
      'KeyM',
      createDefaultInputRouterContext({ mode: 'aircraft', atlasOpen: true })
    );
    expect(airAtlasM.action).toBe('toggle_atlas');

    expect(routeKeyDown('KeyZ', airCtx).action).toBe('wing_glance_left');

    // Boarding MUST NOT open modal Atlas via KeyM mid-transition.
    expect(routeKeyDown('KeyM', createDefaultInputRouterContext({ mode: 'boarding' })).action).toBe(
      'none'
    );
    expect(routeKeyDown('KeyZ', createDefaultInputRouterContext({ mode: 'boarding' })).action).toBe(
      'none'
    );

    for (const mode of ['hoverboard', 'windsurf', 'on_foot'] as const) {
      expect(routeKeyDown('KeyM', createDefaultInputRouterContext({ mode })).action).toBe(
        'toggle_atlas'
      );
      expect(
        routeKeyDown('KeyM', createDefaultInputRouterContext({ mode, atlasOpen: true })).action
      ).toBe('toggle_atlas');
      expect(routeKeyDown('KeyZ', createDefaultInputRouterContext({ mode })).action).toBe('none');
    }
  });
});

describe('Escape pointer-lock safety and overlay suppression', () => {
  it('emits release_pointer_lock ONLY on Escape when pointerLockActive is true', () => {
    for (const mode of ALL_MODES) {
      for (const atlasOpen of [false, true]) {
        for (const hangarOpen of [false, true]) {
          const ctx = createDefaultInputRouterContext({
            mode,
            pointerLockActive: true,
            atlasOpen,
            hangarOpen,
            kneeboardOpen: true,
          });
          const res = routeKeyDown('Escape', ctx);
          expect(res.action).toBe('release_pointer_lock');
          expect(res.action).not.toBe('open_hangar');
          expect(res.preventDefault).toBe(true);
          expect(res.stopPropagation).toBe(true);
          expect(res.passToFlightKeys).toBe(false);
        }
      }
    }
  });

  it('closes Atlas/Kneeboard/Hangar or opens Hangar on Escape when pointer is unlocked', () => {
    expect(
      routeKeyDown('Escape', createDefaultInputRouterContext({ atlasOpen: true })).action
    ).toBe('close_atlas');
    expect(
      routeKeyDown('Escape', createDefaultInputRouterContext({ kneeboardOpen: true })).action
    ).toBe('close_kneeboard');
    expect(
      routeKeyDown('Escape', createDefaultInputRouterContext({ hangarOpen: true })).action
    ).toBe('close_hangar');
    expect(routeKeyDown('Escape', createDefaultInputRouterContext()).action).toBe('open_hangar');
  });

  it('suppresses gameplay keys when hangarOpen or atlasOpen is true', () => {
    const hangarCtx = createDefaultInputRouterContext({ mode: 'aircraft', hangarOpen: true });
    for (const code of ['KeyW', 'Space', 'F2', 'F3', 'KeyV', 'KeyR', 'Digit4', 'Digit7']) {
      const res = routeKeyDown(code, hangarCtx);
      expect(res.action).toBe('none');
      expect(res.passToFlightKeys).toBe(false);
    }
    expect(routeKeyDown('KeyP', hangarCtx).action).toBe('close_hangar');

    const atlasCtx = createDefaultInputRouterContext({ mode: 'on_foot', atlasOpen: true });
    for (const code of ['KeyW', 'Space', 'KeyC', 'KeyR', 'KeyE', 'KeyF', 'KeyB', 'Digit4', 'Digit7']) {
      const res = routeKeyDown(code, atlasCtx);
      expect(res.action).toBe('none');
      expect(res.passToFlightKeys).toBe(false);
    }
  });
});

describe('Mode-gated aircraft keys vs speeder vs on-foot Journeyman bindings', () => {
  it('routes KeyC strictly per mode: canopy on aircraft, none on speeder/boarding, parkour_down on foot', () => {
    expect(routeKeyDown('KeyC', createDefaultInputRouterContext({ mode: 'aircraft' })).action).toBe(
      'canopy_freelook_toggle'
    );
    expect(
      routeKeyDown('KeyC', createDefaultInputRouterContext({ mode: 'hoverboard' })).action
    ).toBe('none');
    expect(routeKeyDown('KeyC', createDefaultInputRouterContext({ mode: 'windsurf' })).action).toBe(
      'none'
    );
    expect(routeKeyDown('KeyC', createDefaultInputRouterContext({ mode: 'boarding' })).action).toBe(
      'none'
    );
    expect(routeKeyDown('KeyC', createDefaultInputRouterContext({ mode: 'on_foot' })).action).toBe(
      'parkour_down'
    );
    // Ctrl held during crouch/slide must not break KeyC or ControlLeft/Right in on_foot.
    const crouchCtx = createDefaultInputRouterContext({ mode: 'on_foot', isCtrlHeld: true });
    expect(routeKeyDown('KeyC', crouchCtx).action).toBe('parkour_down');
    expect(routeKeyDown('ControlLeft', crouchCtx).action).toBe('parkour_down');
    expect(routeKeyDown('ControlRight', crouchCtx).action).toBe('parkour_down');
  });

  it('gates KeyY, Backquote, Digit1/2/3, Tab, BracketLeft/Right to aircraft only', () => {
    const airCtx = createDefaultInputRouterContext({ mode: 'aircraft' });
    const chorusCtx = createDefaultInputRouterContext({ mode: 'aircraft', isChorus: true });

    expect(routeKeyDown('KeyY', airCtx).action).toBe('retry_approach');
    expect(routeKeyDown('KeyY', chorusCtx).action).toBe('relaunch_chorus');
    expect(routeKeyDown('Backquote', airCtx).action).toBe('rear_mirror_check');
    expect(routeKeyDown('Tab', airCtx).action).toBe('cycle_crt_mode');
    expect(routeKeyDown('Tab', { ...airCtx, isAltHeld: true }).action).toBe('none');

    expect(routeKeyDown('Digit1', airCtx).crtMode).toBe('aero');
    expect(routeKeyDown('Digit2', airCtx).crtMode).toBe('nav');
    expect(routeKeyDown('Digit3', airCtx).crtMode).toBe('orbit');
    expect(routeKeyDown('Numpad1', airCtx).crtMode).toBe('aero');
    expect(routeKeyDown('Numpad2', airCtx).crtMode).toBe('nav');
    expect(routeKeyDown('Numpad3', airCtx).crtMode).toBe('orbit');

    expect(routeKeyDown('BracketLeft', airCtx).worldDelta).toBe(-1);
    expect(routeKeyDown('BracketRight', airCtx).worldDelta).toBe(1);

    const strictlyAircraftCodes = ['KeyY', 'Backquote', 'Tab'];
    for (const mode of NON_AIRCRAFT_MODES) {
      const ctx = createDefaultInputRouterContext({ mode });
      for (const code of strictlyAircraftCodes) {
        const res = routeKeyDown(code, ctx);
        expect(res.action).toBe('none');
        expect(res.passToFlightKeys).toBe(false);
      }
    }

    const toolHijackedFromAircraft = [
      'Digit1',
      'Digit2',
      'Digit3',
      'Numpad1',
      'Numpad2',
      'Numpad3',
      'BracketLeft',
      'BracketRight',
      'KeyG',
      'KeyX',
    ];
    for (const mode of ['hoverboard', 'windsurf', 'boarding'] as const) {
      const ctx = createDefaultInputRouterContext({ mode });
      for (const code of toolHijackedFromAircraft) {
        const res = routeKeyDown(code, ctx);
        expect(res.action).toBe('none');
        expect(res.passToFlightKeys).toBe(false);
      }
    }
  });

  it('routes all on-foot Journeyman, parkour, and tool select/cycle/cancel verbs without leaking to FlightKeys', () => {
    const footCtx = createDefaultInputRouterContext({ mode: 'on_foot' });
    expect(routeKeyDown('Space', footCtx).action).toBe('parkour_up');
    expect(routeKeyDown('KeyC', footCtx).action).toBe('parkour_down');
    expect(routeKeyDown('ControlLeft', footCtx).action).toBe('parkour_down');
    expect(routeKeyDown('ControlRight', footCtx).action).toBe('parkour_down');
    expect(routeKeyDown('KeyQ', footCtx).action).toBe('quick_turn_180');
    expect(routeKeyDown('KeyR', footCtx).action).toBe('toggle_scanner');
    expect(routeKeyDown('KeyE', footCtx).action).toBe('interact_context');
    expect(routeKeyDown('KeyF', footCtx).action).toBe('toggle_grapple_tool');
    expect(routeKeyDown('KeyB', footCtx).action).toBe('craft_recall');
    expect(routeKeyDown('KeyW', footCtx).action).toBe('on_foot_move');
    expect(routeKeyDown('ShiftLeft', footCtx).action).toBe('on_foot_sprint');

    // Tool select / cycle / cancel (Digit4 remains deploy_hoverboard!)
    const out = createEmptyInputRouteResult();
    expect(routeKeyDownInto(out, 'Digit1', footCtx).action).toBe('select_tool');
    expect(out.tool).toBe('scanner');
    expect(routeKeyDownInto(out, 'Numpad1', footCtx).tool).toBe('scanner');
    expect(routeKeyDownInto(out, 'Digit2', footCtx).tool).toBe('rangefinder');
    expect(routeKeyDownInto(out, 'Numpad2', footCtx).tool).toBe('rangefinder');
    expect(routeKeyDownInto(out, 'Digit3', footCtx).tool).toBe('grapple');
    expect(routeKeyDownInto(out, 'Numpad3', footCtx).tool).toBe('grapple');
    expect(routeKeyDownInto(out, 'KeyG', footCtx).tool).toBe('repair');
    expect(routeKeyDownInto(out, 'BracketLeft', footCtx).action).toBe('cycle_tool');
    expect(out.toolDelta).toBe(-1);
    expect(out.tool).toBeUndefined();
    expect(routeKeyDownInto(out, 'BracketRight', footCtx).action).toBe('cycle_tool');
    expect(out.toolDelta).toBe(1);
    expect(routeKeyDownInto(out, 'KeyX', footCtx).action).toBe('cancel_tool');
    expect(out.tool).toBe('none');
    expect(out.toolDelta).toBeUndefined();
    expect(routeKeyDown('Digit4', footCtx).action).toBe('deploy_hoverboard');

    for (const code of [
      'Space',
      'KeyC',
      'ControlLeft',
      'KeyQ',
      'KeyR',
      'KeyE',
      'KeyF',
      'KeyB',
      'KeyW',
      'ShiftLeft',
      'Digit1',
      'Digit2',
      'Digit3',
      'KeyG',
      'BracketLeft',
      'BracketRight',
      'KeyX',
    ]) {
      expect(routeKeyDown(code, footCtx).passToFlightKeys).toBe(false);
    }

    // Edge-triggered on-foot verbs and tool keys suppress auto-repeat and modifier chords.
    for (const code of [
      'KeyQ',
      'KeyR',
      'KeyE',
      'KeyF',
      'KeyB',
      'Digit1',
      'Digit2',
      'Digit3',
      'KeyG',
      'BracketLeft',
      'BracketRight',
      'KeyX',
    ]) {
      expect(routeKeyDown(code, footCtx, { repeat: true }).action).toBe('none');
    }
    for (const code of ['Digit1', 'Digit2', 'Digit3', 'KeyG', 'BracketLeft', 'BracketRight', 'KeyX']) {
      expect(routeKeyDown(code, { ...footCtx, isCtrlHeld: true }).action).toBe('none');
      expect(routeKeyDown(code, { ...footCtx, isAltHeld: true }).action).toBe('none');
      expect(routeKeyDown(code, footCtx, { metaKey: true }).action).toBe('none');
    }

    // KeyR stays radio in aircraft and none on speeders.
    expect(routeKeyDown('KeyR', createDefaultInputRouterContext({ mode: 'aircraft' })).action).toBe(
      'radio'
    );
    expect(
      routeKeyDown('KeyR', createDefaultInputRouterContext({ mode: 'hoverboard' })).action
    ).toBe('none');
    expect(routeKeyDown('KeyR', createDefaultInputRouterContext({ mode: 'windsurf' })).action).toBe(
      'none'
    );
  });

  it('guards against Pointer Lock Escape race via lastPointerLockExitMs grace window', () => {
    const router = new InputRouter('first_person');
    const raceCtx = createDefaultInputRouterContext({
      mode: 'on_foot',
      pointerLockActive: false,
      lastPointerLockExitMs: 1000,
    });
    expect(router.route('Escape', raceCtx, { nowMs: 1040 }).action).toBe('release_pointer_lock');
    expect(router.route('Escape', raceCtx, { nowMs: 1120 }).action).toBe('release_pointer_lock');
    expect(router.route('Escape', raceCtx, { nowMs: 1160 }).action).toBe('open_hangar');
    expect(router.route('Escape', { ...raceCtx, atlasOpen: true }, { nowMs: 1160 }).action).toBe(
      'close_atlas'
    );
    // Negative delta or missing exit timestamp falls through normally
    expect(router.route('Escape', raceCtx, { nowMs: 950 }).action).toBe('open_hangar');
    expect(
      routeKeyDown('Escape', createDefaultInputRouterContext({ mode: 'on_foot' }), { nowMs: 1040 })
        .action
    ).toBe('open_hangar');
  });

  it('keeps speeder controls isolated from FlightKeys', () => {
    for (const mode of ['hoverboard', 'windsurf'] as const) {
      const ctx = createDefaultInputRouterContext({ mode });
      expect(routeKeyDown('KeyW', ctx).action).toBe('speeder_steer');
      expect(routeKeyDown('Space', ctx).action).toBe('speeder_jump_or_sheet');
      expect(routeKeyDown('ShiftLeft', ctx).action).toBe('speeder_boost');
      expect(routeKeyDown('ControlLeft', ctx).action).toBe('speeder_boost');
      expect(routeKeyDown('KeyQ', ctx).action).toBe('speeder_trick');
      expect(routeKeyDown('KeyE', ctx).action).toBe('speeder_trick');
      expect(routeKeyDown('KeyK', ctx).action).toBe('speeder_trick');
      expect(routeKeyDown('KeyU', ctx).action).toBe('none');
      expect(routeKeyDown('KeyW', ctx).passToFlightKeys).toBe(false);
    }
  });
});

describe('Aircraft AGSM KeyU and orbital 6-DOF RCS Space above Karman', () => {
  it('preserves KeyU agsm_brace in aircraft even while holding boost Ctrl', () => {
    const airCtx = createDefaultInputRouterContext({ mode: 'aircraft', isCtrlHeld: true });
    const res = routeKeyDown('KeyU', airCtx);
    expect(res.action).toBe('agsm_brace');
    expect(res.passToFlightKeys).toBe(true);
  });

  it('preserves Space orbital 6-DOF RCS above Karman line', () => {
    const subKarman = createDefaultInputRouterContext({ mode: 'aircraft', isAboveKarman: false });
    const spaceSub = routeKeyDown('Space', subKarman);
    expect(spaceSub.action).toBe('flight_signature');
    expect(spaceSub.passToFlightKeys).toBe(true);

    const aboveKarman = createDefaultInputRouterContext({ mode: 'aircraft', isAboveKarman: true });
    const spaceOrb = routeKeyDown('Space', aboveKarman);
    expect(spaceOrb.action).toBe('orbital_rcs_mode');
    expect(spaceOrb.passToFlightKeys).toBe(true);
    expect(spaceOrb.preventDefault).toBe(true);

    const rcsChord = createDefaultInputRouterContext({
      mode: 'aircraft',
      isAboveKarman: true,
      isSpaceHeld: true,
    });
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'KeyX']) {
      const res = routeKeyDown(code, rcsChord);
      expect(res.action).toBe('orbital_rcs_translate');
      expect(res.passToFlightKeys).toBe(true);
    }
  });
});
