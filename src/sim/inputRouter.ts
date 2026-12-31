import type { CameraMode, JourneymanToolKind, VehicleMode } from './vehicleMode';

export type { CameraMode, JourneymanToolKind, VehicleMode };

export type CrtTargetMode = 'aero' | 'nav' | 'orbit';

export type FlightSchoolDetentStop = 4 | 5 | 6 | 7 | 8 | 9;

/** Grace period (ms) after Pointer Lock exits during which Escape releases lock rather than opening Hangar. */
export const POINTER_LOCK_ESCAPE_GRACE_MS = 120;

export const CAMERA_CYCLE_ORDER: readonly CameraMode[] = [
  'first_person',
  'chase',
  'low_action',
  'orbit',
] as const;

export type InputAction =
  | 'none'
  // Overlays / global camera / optics
  | 'release_pointer_lock'
  | 'open_hangar'
  | 'close_hangar'
  | 'toggle_atlas'
  | 'close_atlas'
  | 'toggle_kneeboard'
  | 'close_kneeboard'
  | 'toggle_first_person'
  | 'toggle_pure_flow'
  | 'cycle_lighting_preset'
  // Mode & camera switches
  | 'deploy_hoverboard'
  | 'deploy_windsurf'
  | 'toggle_on_foot'
  | 'toggle_mount'
  | 'cycle_camera'
  | 'toggle_speeder_cam'
  // Aircraft-only avionics / view / mission actions
  | 'wing_glance_left'
  | 'wing_glance_right'
  | 'canopy_freelook_toggle'
  | 'retry_approach'
  | 'relaunch_chorus'
  | 'rear_mirror_check'
  | 'set_crt_mode'
  | 'cycle_crt_mode'
  | 'cycle_world'
  | 'radio'
  | 'agsm_brace'
  // Aircraft flight / orbital / flight-school keys
  | 'flight_school_detent'
  | 'flight_school_light_throw'
  | 'orbital_rcs_mode'
  | 'orbital_rcs_translate'
  | 'flight_signature'
  | 'flight_boost'
  | 'flight_control'
  | 'flight_yaw_left'
  | 'flight_yaw_right'
  | 'flight_resonance_lock'
  | 'flight_trim_reset'
  | 'flight_throttle_up'
  | 'flight_throttle_down'
  | 'flight_throttle_cut'
  | 'flight_fire_disc'
  | 'flight_toggle_anti_ice'
  | 'flight_cycle_law'
  | 'flight_trim_up'
  | 'flight_trim_down'
  // Speeder (hoverboard / windsurf) actions
  | 'speeder_steer'
  | 'speeder_jump_or_sheet'
  | 'speeder_boost'
  | 'speeder_trick'
  // On-foot Journeyman & parkour actions
  | 'on_foot_move'
  | 'on_foot_sprint'
  | 'parkour_up'
  | 'parkour_down'
  | 'quick_turn_180'
  | 'toggle_scanner'
  | 'interact_context'
  | 'toggle_grapple_tool'
  | 'select_tool'
  | 'cycle_tool'
  | 'cancel_tool'
  | 'craft_recall';

export interface InputRouterContext {
  mode: VehicleMode;
  /** Surface movement can be held as a new mount comes under the pilot. */
  boardingTarget?: VehicleMode;
  liftSchoolDetentsActive: boolean;
  pointerLockActive: boolean;
  atlasOpen: boolean;
  hangarOpen: boolean;
  isAltHeld: boolean;
  isShiftHeld: boolean;
  isCtrlHeld: boolean;
  isSpaceHeld: boolean;
  isAboveKarman: boolean;
  isChorus: boolean;
  isMetaHeld?: boolean;
  kneeboardOpen?: boolean;
  /** Timestamp (ms) when Pointer Lock most recently exited (same clock as `nowMs`). */
  lastPointerLockExitMs?: number;
  /** Current input timestamp (ms) paired with `lastPointerLockExitMs` for Escape race protection. */
  nowMs?: number;
}

export interface RouteKeyOptions {
  repeat?: boolean;
  metaKey?: boolean;
  cameraMode?: CameraMode;
  /** Optional per-event timestamp (ms) overriding `ctx.nowMs`. */
  nowMs?: number;
}

export interface InputRouteResult {
  action: InputAction;
  preventDefault: boolean;
  stopPropagation: boolean;
  passToFlightKeys: boolean;
  detent?: FlightSchoolDetentStop;
  crtMode?: CrtTargetMode;
  worldDelta?: -1 | 1;
  nextCameraMode?: CameraMode;
  tool?: JourneymanToolKind;
  toolDelta?: -1 | 1;
}

/**
 * Pure-TS, zero-DOM/Three factory for default router context flags.
 */
export function createDefaultInputRouterContext(
  overrides?: Partial<InputRouterContext>
): InputRouterContext {
  return {
    mode: 'aircraft',
    liftSchoolDetentsActive: false,
    pointerLockActive: false,
    atlasOpen: false,
    hangarOpen: false,
    isAltHeld: false,
    isShiftHeld: false,
    isCtrlHeld: false,
    isSpaceHeld: false,
    isAboveKarman: false,
    isChorus: false,
    ...overrides,
  };
}

/**
 * Reusable empty route result factory for zero-GC callers using `routeKeyDownInto`.
 */
export function createEmptyInputRouteResult(): InputRouteResult {
  return {
    action: 'none',
    preventDefault: false,
    stopPropagation: false,
    passToFlightKeys: false,
  };
}

/**
 * Returns `true` when Pointer Lock is currently active OR exited within `graceMs`,
 * protecting against browsers firing `pointerlockchange(null)` right before `Escape`.
 */
export function isPointerLockEscapeGraceActive(
  ctx: Pick<InputRouterContext, 'pointerLockActive' | 'lastPointerLockExitMs' | 'nowMs'>,
  nowMsOverride?: number,
  graceMs = POINTER_LOCK_ESCAPE_GRACE_MS
): boolean {
  if (ctx.pointerLockActive) return true;
  const exitMs = ctx.lastPointerLockExitMs;
  const nowMs = nowMsOverride ?? ctx.nowMs;
  if (
    typeof exitMs !== 'number' ||
    typeof nowMs !== 'number' ||
    !Number.isFinite(exitMs) ||
    !Number.isFinite(nowMs)
  ) {
    return false;
  }
  const elapsed = nowMs - exitMs;
  return elapsed >= 0 && elapsed <= graceMs;
}

/**
 * Guard for speeder & on-foot mode keys (`Digit4/5/6/7`, `KeyO`).
 * Never steals Formation Flight School detents unless Alt is held.
 */
export function isSpeederKeyAllowed(
  ctx: Pick<InputRouterContext, 'liftSchoolDetentsActive' | 'isAltHeld'>
): boolean {
  return !ctx.liftSchoolDetentsActive || ctx.isAltHeld;
}

/**
 * Cycles camera modes deterministically:
 * `first_person` -> `chase` -> `low_action` -> `orbit` -> `first_person`.
 */
export function cycleCameraMode(current: CameraMode): CameraMode {
  const idx = CAMERA_CYCLE_ORDER.indexOf(current);
  if (idx < 0) return 'chase';
  return CAMERA_CYCLE_ORDER[(idx + 1) % CAMERA_CYCLE_ORDER.length];
}

function resetResult(out: InputRouteResult): InputRouteResult {
  out.action = 'none';
  out.preventDefault = false;
  out.stopPropagation = false;
  out.passToFlightKeys = false;
  out.detent = undefined;
  out.crtMode = undefined;
  out.worldDelta = undefined;
  out.nextCameraMode = undefined;
  out.tool = undefined;
  out.toolDelta = undefined;
  return out;
}

function setResult(
  out: InputRouteResult,
  action: InputAction,
  preventDefault: boolean,
  stopPropagation: boolean,
  passToFlightKeys: boolean
): InputRouteResult {
  out.action = action;
  out.preventDefault = preventDefault;
  out.stopPropagation = stopPropagation;
  out.passToFlightKeys = passToFlightKeys;
  return out;
}

function parseDetentDigit(code: string): FlightSchoolDetentStop | 0 {
  switch (code) {
    case 'Digit4':
    case 'Numpad4':
      return 4;
    case 'Digit5':
    case 'Numpad5':
      return 5;
    case 'Digit6':
    case 'Numpad6':
      return 6;
    case 'Digit7':
    case 'Numpad7':
      return 7;
    case 'Digit8':
    case 'Numpad8':
      return 8;
    case 'Digit9':
    case 'Numpad9':
      return 9;
    default:
      return 0;
  }
}

function parseCrtModeDigit(code: string): CrtTargetMode | null {
  switch (code) {
    case 'Digit1':
    case 'Numpad1':
      return 'aero';
    case 'Digit2':
    case 'Numpad2':
      return 'nav';
    case 'Digit3':
    case 'Numpad3':
      return 'orbit';
    default:
      return null;
  }
}

function isMoveKey(code: string): boolean {
  return (
    code === 'KeyW' ||
    code === 'KeyA' ||
    code === 'KeyS' ||
    code === 'KeyD' ||
    code === 'ArrowUp' ||
    code === 'ArrowDown' ||
    code === 'ArrowLeft' ||
    code === 'ArrowRight'
  );
}

export function isSurfaceMovementKey(code: string): boolean {
  return isMoveKey(code) || code === 'ShiftLeft' || code === 'ShiftRight';
}

function isArrowKey(code: string): boolean {
  return (
    code === 'ArrowUp' ||
    code === 'ArrowDown' ||
    code === 'ArrowLeft' ||
    code === 'ArrowRight'
  );
}

function isCtrlProtectedFlightKey(code: string): boolean {
  return (
    code === 'KeyW' ||
    code === 'KeyA' ||
    code === 'KeyS' ||
    code === 'KeyD' ||
    code === 'KeyQ' ||
    code === 'KeyE' ||
    code === 'KeyX' ||
    code === 'KeyF' ||
    code === 'KeyG' ||
    code === 'KeyT' ||
    code === 'KeyN' ||
    code === 'KeyJ' ||
    code === 'KeyK' ||
    code === 'Equal' ||
    code === 'Minus' ||
    code === 'Digit0' ||
    code === 'Backspace'
  );
}

/**
 * Zero-GC mode-scoped keydown router writing into `out`.
 * Resolves global overlays, pointer-lock Escape safety, Flight School detents,
 * aircraft Wing-Glance `M`, Pure Flow `V`, and mode-scoped speeder/on-foot bindings
 * with zero conflicts across all 5 VehicleModes.
 */
export function routeKeyDownInto(
  out: InputRouteResult,
  code: string,
  ctx: InputRouterContext,
  options?: RouteKeyOptions
): InputRouteResult {
  resetResult(out);

  const repeat = Boolean(options?.repeat);
  const metaHeld = Boolean(options?.metaKey || ctx.isMetaHeld);
  const ctrlHeld = ctx.isCtrlHeld;
  const altHeld = ctx.isAltHeld;
  const unmodified = !ctrlHeld && !metaHeld && !altHeld;
  const speederKeyAllowed = isSpeederKeyAllowed(ctx);
  const cameraMode: CameraMode = options?.cameraMode ?? 'first_person';

  // 1. Escape & Hangar toggle have absolute top priority.
  //    CRITICAL: When pointerLockActive is true OR exited within the grace period,
  //    Escape MUST emit release_pointer_lock ONLY and NEVER open_hangar or close overlays.
  if (code === 'Escape') {
    if (isPointerLockEscapeGraceActive(ctx, options?.nowMs)) {
      return setResult(out, 'release_pointer_lock', true, true, false);
    }
    if (ctx.atlasOpen) {
      return setResult(out, 'close_atlas', true, true, false);
    }
    if (ctx.kneeboardOpen) {
      return setResult(out, 'close_kneeboard', true, true, false);
    }
    if (ctx.hangarOpen) {
      return setResult(out, 'close_hangar', true, true, false);
    }
    return setResult(out, 'open_hangar', true, true, false);
  }

  if (code === 'KeyP' && !metaHeld && !ctrlHeld) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, ctx.hangarOpen ? 'close_hangar' : 'open_hangar', true, true, false);
  }

  // 2. When Hangar is open, suppress all gameplay/overlay/flight routing.
  if (ctx.hangarOpen) {
    return out;
  }

  // 3. Global atlas toggles (never conflict with aircraft Wing-Glance or Pure Flow).
  if (code === 'F2' && unmodified) {
    if (!ctx.atlasOpen && ctx.mode === 'boarding') {
      return out;
    }
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'toggle_atlas', true, true, false);
  }

  // Unmodified KeyM closes Atlas in any mode (matching footer CLOSE: ESC · F2 · M),
  // and opens Atlas outside aircraft & boarding so aircraft Wing-Glance Right (M) is preserved
  // and modal Atlas cannot open mid-transition.
  if (
    code === 'KeyM' &&
    unmodified &&
    (ctx.atlasOpen || (ctx.mode !== 'aircraft' && ctx.mode !== 'boarding'))
  ) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'toggle_atlas', true, true, false);
  }

  // 4. When Atlas is open, block all remaining camera/gameplay/mode/flight/Pure-Flow keys.
  if (ctx.atlasOpen) {
    return out;
  }

  if (code === 'F3' || (code === 'Backslash' && unmodified)) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'toggle_first_person', true, true, false);
  }

  if (code === 'KeyV' && unmodified) {
    if (repeat) return out;
    return setResult(out, 'toggle_pure_flow', false, false, false);
  }

  if (code === 'F1' || (code === 'Slash' && unmodified)) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'toggle_kneeboard', true, true, false);
  }

  if (code === 'KeyL' && unmodified) {
    if (repeat) return out;
    return setResult(out, 'cycle_lighting_preset', false, false, false);
  }

  // 5. Formation Flight School detents (4..9 + O) vs speeder / on-foot mode keys (4/5/6/7 + O).
  const detentDigit = parseDetentDigit(code);
  if (detentDigit !== 0 || code === 'KeyO') {
    if (!speederKeyAllowed) {
      if (ctx.mode !== 'aircraft') {
        return out;
      }
      if (code === 'KeyO') {
        return setResult(out, 'flight_school_light_throw', false, false, true);
      }
      out.detent = detentDigit as FlightSchoolDetentStop;
      return setResult(out, 'flight_school_detent', false, false, true);
    }

    if (!ctrlHeld && !metaHeld) {
      // Digit8/9 have no speeder/on-foot binding once detents are inactive or Alt is held.
      if (detentDigit === 8 || detentDigit === 9) {
        return out;
      }

      if (detentDigit === 6) {
        if (repeat) return setResult(out, 'none', true, true, false);
        if (ctx.mode !== 'aircraft') {
          out.nextCameraMode = cycleCameraMode(cameraMode);
          return setResult(out, 'cycle_camera', true, true, false);
        }
        return setResult(out, 'toggle_speeder_cam', true, true, false);
      }

      // Suppress mode swaps mid-boarding so transitions run cleanly to completion.
      if (ctx.mode === 'boarding') {
        return out;
      }

      if (repeat) return setResult(out, 'none', true, true, false);
      if (detentDigit === 4) {
        return setResult(out, 'deploy_hoverboard', true, true, false);
      }
      if (detentDigit === 5) {
        return setResult(out, 'deploy_windsurf', true, true, false);
      }
      if (detentDigit === 7) {
        return setResult(out, 'toggle_on_foot', true, true, false);
      }
      if (code === 'KeyO') {
        return setResult(out, 'toggle_mount', true, true, false);
      }
    }
  }

  // 6. Mode-scoped routing.
  switch (ctx.mode) {
    case 'aircraft':
      return routeAircraftKey(out, code, ctx, repeat, unmodified, ctrlHeld, metaHeld);
    case 'hoverboard':
    case 'windsurf':
      return routeSpeederKey(out, code);
    case 'on_foot':
      return routeOnFootKey(out, code, repeat, ctrlHeld, altHeld, metaHeld);
    case 'boarding':
      // Key-up already clears the physical key. Do not queue one-shot
      // actions, tools, or a second swap while the mount is in progress.
      if (!metaHeld && !altHeld && !ctrlHeld && isSurfaceMovementKey(code)) {
        if (ctx.boardingTarget === 'hoverboard' || ctx.boardingTarget === 'windsurf') {
          return routeSpeederKey(out, code);
        }
        if (ctx.boardingTarget === 'on_foot') {
          return routeOnFootKey(out, code, repeat, ctrlHeld, altHeld, metaHeld);
        }
      }
      return out;
  }
}

function routeAircraftKey(
  out: InputRouteResult,
  code: string,
  ctx: InputRouterContext,
  repeat: boolean,
  unmodified: boolean,
  ctrlHeld: boolean,
  metaHeld: boolean
): InputRouteResult {
  // Wing-glance left/right (held axes; KeyM MUST stay aircraft Wing-Glance Right).
  if (code === 'KeyM' && unmodified) {
    return setResult(out, 'wing_glance_right', false, false, false);
  }
  if (code === 'KeyZ' && unmodified) {
    return setResult(out, 'wing_glance_left', false, false, false);
  }

  // Aircraft-only overlay / avionics / mission shortcuts.
  if (code === 'Tab' && unmodified) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'cycle_crt_mode', true, true, false);
  }

  const crtMode = parseCrtModeDigit(code);
  if (crtMode !== null && unmodified) {
    if (repeat) return setResult(out, 'none', true, true, false);
    out.crtMode = crtMode;
    return setResult(out, 'set_crt_mode', true, true, false);
  }

  if (code === 'KeyY' && unmodified) {
    if (repeat) return out;
    return setResult(out, ctx.isChorus ? 'relaunch_chorus' : 'retry_approach', false, false, false);
  }

  if (code === 'Backquote' && unmodified) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'rear_mirror_check', true, true, false);
  }

  if (code === 'KeyR' && unmodified) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'radio', true, true, false);
  }

  if (code === 'KeyC' && unmodified) {
    if (repeat) return out;
    return setResult(out, 'canopy_freelook_toggle', false, false, false);
  }

  if ((code === 'BracketLeft' || code === 'BracketRight') && unmodified) {
    if (repeat) return setResult(out, 'none', true, true, false);
    out.worldDelta = code === 'BracketRight' ? 1 : -1;
    return setResult(out, 'cycle_world', true, true, false);
  }

  const preventFlightDefault =
    code === 'Space' || isArrowKey(code) || (ctrlHeld && !metaHeld && isCtrlProtectedFlightKey(code));

  // Space stays orbital 6-DOF RCS selector above Karman line, signature otherwise.
  if (code === 'Space') {
    return setResult(
      out,
      ctx.isAboveKarman ? 'orbital_rcs_mode' : 'flight_signature',
      true,
      false,
      true
    );
  }

  if (code === 'KeyU') {
    return setResult(out, 'agsm_brace', false, false, true);
  }

  // While above Karman with Space held, translation keys drive orbital 6-DOF RCS.
  if (
    ctx.isAboveKarman &&
    ctx.isSpaceHeld &&
    (isMoveKey(code) ||
      code === 'ShiftLeft' ||
      code === 'ShiftRight' ||
      code === 'KeyX' ||
      code === 'KeyQ' ||
      code === 'KeyE')
  ) {
    return setResult(out, 'orbital_rcs_translate', preventFlightDefault, false, true);
  }

  if (isMoveKey(code)) {
    return setResult(out, 'flight_control', preventFlightDefault, false, true);
  }
  if (code === 'KeyQ') {
    return setResult(out, 'flight_yaw_left', preventFlightDefault, false, true);
  }
  if (code === 'KeyE') {
    return setResult(out, 'flight_yaw_right', preventFlightDefault, false, true);
  }
  if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Equal' || code === 'NumpadAdd') {
    return setResult(out, 'flight_throttle_up', preventFlightDefault, false, true);
  }
  if (code === 'KeyX' || code === 'Minus' || code === 'NumpadSubtract') {
    return setResult(out, 'flight_throttle_down', preventFlightDefault, false, true);
  }
  if (code === 'Digit0' || code === 'Backspace') {
    return setResult(out, 'flight_throttle_cut', preventFlightDefault, false, true);
  }
  if (code === 'ControlLeft' || code === 'ControlRight' || code === 'KeyN') {
    return setResult(out, 'flight_boost', preventFlightDefault, false, true);
  }
  if (code === 'KeyF' || code === 'KeyJ') {
    return setResult(out, 'flight_resonance_lock', preventFlightDefault, false, true);
  }
  if (code === 'KeyK' || code === 'Enter') {
    return setResult(out, 'flight_fire_disc', preventFlightDefault, false, true);
  }
  if (code === 'KeyI') {
    return setResult(out, 'flight_toggle_anti_ice', false, false, true);
  }
  if (code === 'KeyH') {
    return setResult(out, 'flight_cycle_law', false, false, true);
  }
  if (code === 'KeyT') {
    return setResult(out, 'flight_trim_up', preventFlightDefault, false, true);
  }
  if (code === 'KeyG') {
    return setResult(out, 'flight_trim_down', preventFlightDefault, false, true);
  }
  if (code === 'KeyB') {
    return setResult(out, 'flight_trim_reset', false, false, true);
  }

  return out;
}

function routeSpeederKey(out: InputRouteResult, code: string): InputRouteResult {
  // Aircraft-only keys (KeyC, KeyY, Backquote, Digit1/2/3, Tab, BracketLeft/Right, KeyU, KeyR, KeyZ)
  // deliberately fall through to 'none' on hoverboard and windsurf!
  if (isMoveKey(code)) {
    return setResult(out, 'speeder_steer', isArrowKey(code), false, false);
  }
  if (code === 'Space') {
    return setResult(out, 'speeder_jump_or_sheet', true, false, false);
  }
  if (
    code === 'ShiftLeft' ||
    code === 'ShiftRight' ||
    code === 'KeyN' ||
    code === 'ControlLeft' ||
    code === 'ControlRight'
  ) {
    return setResult(out, 'speeder_boost', false, false, false);
  }
  if (code === 'KeyQ' || code === 'KeyE' || code === 'KeyK') {
    return setResult(out, 'speeder_trick', false, false, false);
  }
  return out;
}

function routeOnFootKey(
  out: InputRouteResult,
  code: string,
  repeat: boolean,
  ctrlHeld: boolean,
  altHeld: boolean,
  metaHeld: boolean
): InputRouteResult {
  if (isMoveKey(code)) {
    return setResult(out, 'on_foot_move', isArrowKey(code), false, false);
  }
  if (code === 'ShiftLeft' || code === 'ShiftRight') {
    return setResult(out, 'on_foot_sprint', false, false, false);
  }
  if (code === 'Space') {
    return setResult(out, 'parkour_up', true, false, false);
  }
  if (
    code === 'ControlLeft' ||
    code === 'ControlRight' ||
    (code === 'KeyC' && !altHeld && !metaHeld)
  ) {
    return setResult(out, 'parkour_down', false, false, false);
  }
  if (code === 'KeyQ' && !altHeld && !metaHeld) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'quick_turn_180', true, true, false);
  }
  if (code === 'KeyR' && !altHeld && !metaHeld) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'toggle_scanner', true, true, false);
  }
  if (code === 'KeyE' && !altHeld && !metaHeld) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'interact_context', true, true, false);
  }
  if (code === 'KeyF' && !altHeld && !metaHeld) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'toggle_grapple_tool', true, true, false);
  }
  if (code === 'KeyB' && !altHeld && !metaHeld) {
    if (repeat) return setResult(out, 'none', true, true, false);
    return setResult(out, 'craft_recall', true, true, false);
  }

  // Conflict-free Journeyman tool selection / cycle / cancel (Digit4 stays hoverboard!).
  if (!ctrlHeld && !altHeld && !metaHeld) {
    if (code === 'Digit1' || code === 'Numpad1') {
      if (repeat) return setResult(out, 'none', true, true, false);
      out.tool = 'scanner';
      return setResult(out, 'select_tool', true, true, false);
    }
    if (code === 'Digit2' || code === 'Numpad2') {
      if (repeat) return setResult(out, 'none', true, true, false);
      out.tool = 'rangefinder';
      return setResult(out, 'select_tool', true, true, false);
    }
    if (code === 'Digit3' || code === 'Numpad3') {
      if (repeat) return setResult(out, 'none', true, true, false);
      out.tool = 'grapple';
      return setResult(out, 'select_tool', true, true, false);
    }
    if (code === 'KeyG') {
      if (repeat) return setResult(out, 'none', true, true, false);
      out.tool = 'repair';
      return setResult(out, 'select_tool', true, true, false);
    }
    if (code === 'BracketLeft' || code === 'BracketRight') {
      if (repeat) return setResult(out, 'none', true, true, false);
      out.toolDelta = code === 'BracketRight' ? 1 : -1;
      return setResult(out, 'cycle_tool', true, true, false);
    }
    if (code === 'KeyX') {
      if (repeat) return setResult(out, 'none', true, true, false);
      out.tool = 'none';
      return setResult(out, 'cancel_tool', true, true, false);
    }
  }

  return out;
}

/**
 * Convenience pure wrapper returning a fresh `InputRouteResult`.
 * Prefer `routeKeyDownInto` on hot per-frame / high-frequency paths.
 */
export function routeKeyDown(
  code: string,
  ctx: InputRouterContext,
  options?: RouteKeyOptions
): InputRouteResult {
  const out = createEmptyInputRouteResult();
  return routeKeyDownInto(out, code, ctx, options);
}

/**
 * Optional lightweight stateful wrapper tracking the active non-aircraft `CameraMode`
 * and exposing a reusable zero-GC route result slot.
 */
export class InputRouter {
  private cameraMode: CameraMode;
  private readonly scratch: InputRouteResult = createEmptyInputRouteResult();
  private readonly optsScratch: RouteKeyOptions = {};

  constructor(initialCameraMode: CameraMode = 'first_person') {
    this.cameraMode = initialCameraMode;
  }

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
  }

  route(
    code: string,
    ctx: InputRouterContext,
    options?: Omit<RouteKeyOptions, 'cameraMode'>
  ): InputRouteResult {
    this.optsScratch.repeat = options?.repeat;
    this.optsScratch.metaKey = options?.metaKey;
    this.optsScratch.nowMs = options?.nowMs;
    this.optsScratch.cameraMode = this.cameraMode;
    const res = routeKeyDownInto(this.scratch, code, ctx, this.optsScratch);
    if (res.action === 'cycle_camera' && res.nextCameraMode) {
      this.cameraMode = res.nextCameraMode;
    }
    return res;
  }
}
