/**
 * Zero-GC guarded tactile haptics for Web Vibration API and Gamepad dual-rumble actuators.
 * Safe to call in headless Node environments and from high-frequency gameplay event paths.
 */

export type HapticPulseKind =
  | 'mach_boom'
  | 'vault_slap'
  | 'landing_roll'
  | 'landing_slam'
  | 'thin_ice_rupture'
  | 'kinetic_transfer'
  | 'secret_discover'
  | 'wall_kick'
  | 'speeder_trick'
  | 'whip_carve'
  | 'touchdown';

interface GamepadDualRumbleParams {
  readonly startDelay: number;
  readonly duration: number;
  readonly weakMagnitude: number;
  readonly strongMagnitude: number;
}

interface HapticRecipe {
  readonly vibrate: number | readonly number[];
  readonly effectType: 'dual-rumble';
  readonly effect: GamepadDualRumbleParams;
}

interface GamepadHapticActuatorLike {
  playEffect?: (type: string, params: GamepadDualRumbleParams) => unknown;
}

interface GamepadLike {
  vibrationActuator?: GamepadHapticActuatorLike | null;
}

interface NavigatorHapticsLike {
  vibrate?: (pattern: number | readonly number[]) => boolean;
  getGamepads?: () => ArrayLike<GamepadLike | null | undefined>;
}

const HAPTIC_RECIPES: Readonly<Record<HapticPulseKind, HapticRecipe>> = Object.freeze({
  mach_boom: Object.freeze({
    vibrate: Object.freeze([45, 30, 80]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 220,
      weakMagnitude: 0.95,
      strongMagnitude: 1.0,
    }),
  }),
  vault_slap: Object.freeze({
    vibrate: 22,
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 65,
      weakMagnitude: 0.55,
      strongMagnitude: 0.25,
    }),
  }),
  landing_roll: Object.freeze({
    vibrate: 28,
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 110,
      weakMagnitude: 0.35,
      strongMagnitude: 0.4,
    }),
  }),
  landing_slam: Object.freeze({
    vibrate: Object.freeze([65, 25, 45]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 240,
      weakMagnitude: 0.75,
      strongMagnitude: 1.0,
    }),
  }),
  thin_ice_rupture: Object.freeze({
    vibrate: Object.freeze([30, 20, 40, 15, 60]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 190,
      weakMagnitude: 0.9,
      strongMagnitude: 0.7,
    }),
  }),
  kinetic_transfer: Object.freeze({
    vibrate: 35,
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 95,
      weakMagnitude: 0.7,
      strongMagnitude: 0.5,
    }),
  }),
  secret_discover: Object.freeze({
    vibrate: Object.freeze([25, 40, 45]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 200,
      weakMagnitude: 0.45,
      strongMagnitude: 0.3,
    }),
  }),
  wall_kick: Object.freeze({
    vibrate: 26,
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 70,
      weakMagnitude: 0.72,
      strongMagnitude: 0.42,
    }),
  }),
  speeder_trick: Object.freeze({
    vibrate: Object.freeze([20, 22, 36]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 135,
      weakMagnitude: 0.8,
      strongMagnitude: 0.48,
    }),
  }),
  whip_carve: Object.freeze({
    vibrate: Object.freeze([18, 16, 28]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 115,
      weakMagnitude: 0.65,
      strongMagnitude: 0.35,
    }),
  }),
  touchdown: Object.freeze({
    vibrate: Object.freeze([52, 24, 34]),
    effectType: 'dual-rumble',
    effect: Object.freeze({
      startDelay: 0,
      duration: 185,
      weakMagnitude: 0.6,
      strongMagnitude: 0.88,
    }),
  }),
});

const hasOwn = Object.prototype.hasOwnProperty;

function noop(): void {}

/**
 * Trigger a pre-allocated tactile pulse on available vibration and gamepad actuators.
 * Performs zero per-call heap allocations and suppresses missing-API / device errors.
 */
export function triggerHapticPulse(kind: HapticPulseKind): void {
  if (typeof navigator === 'undefined' || !navigator) return;
  if (!hasOwn.call(HAPTIC_RECIPES, kind)) return;

  const recipe = HAPTIC_RECIPES[kind];
  const nav = navigator as unknown as NavigatorHapticsLike;

  try {
    if (typeof nav.vibrate === 'function') {
      nav.vibrate(recipe.vibrate);
    }
  } catch {
    // Ignore unsupported or blocked vibration calls (e.g. before user gesture).
  }

  try {
    if (typeof nav.getGamepads !== 'function') return;
    const gamepads = nav.getGamepads();
    if (!gamepads) return;

    for (let i = 0; i < gamepads.length; i++) {
      const pad = gamepads[i];
      const actuator = pad?.vibrationActuator;
      if (!actuator || typeof actuator.playEffect !== 'function') continue;
      try {
        const result = actuator.playEffect(recipe.effectType, recipe.effect);
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          (result as PromiseLike<unknown>).then(undefined, noop);
        }
      } catch {
        // Ignore individual disconnected/unsupported gamepad actuators.
      }
    }
  } catch {
    // Ignore restricted or throwing navigator.getGamepads implementations.
  }
}
