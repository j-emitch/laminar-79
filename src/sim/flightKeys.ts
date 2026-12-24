import { MeteredAxis } from './detents';
import type { CraftTierId, RawKeyState } from './types';

// One catch-up bound for input and physics, equivalent to 36 steps at 120 Hz.
const MAX_BACKLOG_SEC = 0.3;

interface KeyChange {
  code: string;
  down: boolean;
  timeMs: number;
}

/** The browser and the fixed-step clock both use milliseconds from the same time origin. */
export class FlightKeys {
  private readonly changes: KeyChange[] = [];
  private readonly held = new Set<string>();
  private readonly pressed = new Set<string>();
  private lastShiftMs = -Infinity;
  private lastXMs = -Infinity;
  private shiftBoost = false;
  private readonly jetHeld = new Set<string>();
  private readonly pitchCam = new MeteredAxis('pitch');
  private readonly rollCam = new MeteredAxis('roll');

  private clearCams(): void {
    this.pitchCam.clear();
    this.rollCam.clear();
  }

  clear(): void {
    this.clearCams();
    this.changes.length = 0;
    this.held.clear();
    this.pressed.clear();
    this.lastShiftMs = this.lastXMs = -Infinity;
    this.shiftBoost = false;
    this.jetHeld.clear();
  }

  enqueue(code: string, down: boolean, timeMs: number): void {
    if (!Number.isFinite(timeMs)) return;
    // Stable for simultaneous chords, including devices delivering events out of order.
    let at = this.changes.length;
    while (at > 0 && this.changes[at - 1].timeMs > timeMs) at--;
    this.changes.splice(at, 0, { code, down, timeMs });
  }

  retainBacklog(seconds: number, nowMs: number, jets = false): number {
    // Match flightStepDue's tolerance when subtracting absolute frame timestamps.
    if (seconds <= MAX_BACKLOG_SEC + 1e-9) return seconds;
    // Resynchronize held keys, discarding completed taps in time we cannot simulate.
    this.sample(nowMs - MAX_BACKLOG_SEC * 1000, false, jets);
    return MAX_BACKLOG_SEC;
  }

  private shiftHeld(): boolean {
    return this.held.has('ShiftLeft') || this.held.has('ShiftRight');
  }

  private active(code: string): boolean {
    // Keep a down/up inside one physics interval visible for exactly that step.
    return this.held.has(code) || this.pressed.has(code);
  }

  /** The lever and the fore/aft rockers share keys, never a double-tap
   * history. A held rocker stays isolated until its own release. */
  private captureJets(): void {
    this.lastShiftMs = this.lastXMs = -Infinity;
    this.shiftBoost = false;
    for (const code of this.held) {
      if (code !== 'Space') this.jetHeld.add(code);
    }
  }

  sample(untilMs: number, invertPitch = false, jets = false, detents?: CraftTierId): RawKeyState {
    this.pressed.clear();
    let cut = false;
    let shiftTap = false;
    if (jets && this.held.has('Space')) {
      // Include the final sample even if the pilot releases SPACE first.
      this.captureJets();
    }
    while (this.changes.length && this.changes[0].timeMs <= untilMs + 1e-6) {
      const { code, down, timeMs } = this.changes.shift()!;
      const shift = code === 'ShiftLeft' || code === 'ShiftRight';
      if (!down) {
        this.held.delete(code);
        this.jetHeld.delete(code);
        if (shift && !this.shiftHeld()) this.shiftBoost = false;
        continue;
      }
      if (this.held.has(code)) continue;
      if (shift && !this.shiftHeld()) {
        shiftTap = this.shiftBoost = timeMs - this.lastShiftMs <= 320;
        this.lastShiftMs = timeMs;
      } else if (code === 'KeyX') {
        cut ||= timeMs - this.lastXMs <= 320;
        this.lastXMs = timeMs;
      }
      this.held.add(code);
      this.pressed.add(code);
      if (jets && this.held.has('Space')) this.captureJets();
    }

    const translating = jets && this.active('Space');
    if (translating) {
      this.captureJets();
      cut = shiftTap = false;
    }
    const driveKey = (code: string) => this.active(code) && (translating || !this.jetHeld.has(code));
    const forward = this.active('KeyW') || this.active('ArrowUp');
    const back = this.active('KeyS') || this.active('ArrowDown');
    const raw: RawKeyState = {
      pitchUp: invertPitch ? forward : back,
      pitchDown: invertPitch ? back : forward,
      rollLeft: this.active('KeyA') || this.active('ArrowLeft'),
      rollRight: this.active('KeyD') || this.active('ArrowRight'),
      yawLeft: this.active('KeyQ'),
      yawRight: this.active('KeyE'),
      throttleMode: 'persistent',
      throttleUp: driveKey('ShiftLeft') || driveKey('ShiftRight') || driveKey('Equal') || driveKey('NumpadAdd'),
      throttleDown: driveKey('KeyX') || driveKey('Minus') || driveKey('NumpadSubtract'),
      throttleCut: cut || this.pressed.has('Digit0') || this.pressed.has('Backspace'),
      boost: this.active('ControlLeft') || this.active('ControlRight') || this.active('KeyN') ||
        this.active('MouseBoost') || this.shiftBoost || shiftTap,
      signature: this.active('Space'),
      resonanceLock: this.active('KeyF') || this.active('KeyJ'),
      fireDisc: this.active('KeyK') || this.active('Enter'),
      toggleAntiIce: this.pressed.has('KeyI'),
      cycleFlightLaw: this.pressed.has('KeyH'),
      trimUp: this.active('KeyT'),
      trimDown: this.active('KeyG'),
      trimReset: this.pressed.has('KeyB'),
      pilotBrace: this.active('KeyU'),
      mountToggle: !detents && this.pressed.has('KeyO'),
      deployHoverboard: !detents && this.pressed.has('Digit4'),
      deployWindsurf: !detents && this.pressed.has('Digit5'),
      toggleSpeederCam: !detents && this.pressed.has('Digit6'),
    };
    if (!jets && detents && detents !== 'velvet_saucer') {
      let stop = 0;
      for (let key = 4; key <= 9; key++) {
        if (this.active('Digit' + key) || this.active('Numpad' + key)) stop = key;
      }
      const noseDown = this.pressed.has('KeyW') || this.pressed.has('ArrowUp');
      const noseUp = this.pressed.has('KeyS') || this.pressed.has('ArrowDown');
      const pitch = this.pitchCam.sample(detents, stop, raw.pitchDown, raw.pitchUp,
        invertPitch ? noseUp : noseDown, invertPitch ? noseDown : noseUp, this.active('KeyO'));
      const roll = this.rollCam.sample(detents, stop, raw.rollLeft, raw.rollRight,
        this.pressed.has('KeyA') || this.pressed.has('ArrowLeft'),
        this.pressed.has('KeyD') || this.pressed.has('ArrowRight'), this.active('KeyO'));
      if (stop && noseDown !== noseUp && pitch) raw.meteredPitch = true;
      if (this.pitchCam.fine) raw.finePitch = true;
      if (this.rollCam.fine) raw.fineRoll = true;
      raw.pitchDown = pitch < 0;
      raw.pitchUp = pitch > 0;
      raw.rollLeft = roll < 0;
      raw.rollRight = roll > 0;
    } else this.clearCams();
    return raw;
  }
}
