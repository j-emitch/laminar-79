import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { CockpitCrtDisplay } from '../src/cockpit/crtDisplay';
import { instruments, recoveryAction, timedAction } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';

describe('the physical display between ordinary repaints', () => {
  let display: CockpitCrtDisplay;
  let glass: string[];
  beforeEach(() => {
    // Keep the last displayed text until the next full backdrop repaint.
    glass = [];
    const gradient = () => ({ addColorStop() {} });
    let backdrop: unknown;
    const ctx = new Proxy({
      createLinearGradient: gradient, createRadialGradient: gradient,
      drawImage(image: unknown) {
        backdrop ??= image;
        if (image === backdrop) glass.length = 0;
      },
      fillText(text: string) { glass.push(text); },
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    display = new CockpitCrtDisplay();
  });
  afterEach(() => {
    display.texture.dispose();
    vi.unstubAllGlobals();
  });

  it.each([1, 2, 4, 6])('withdraws boost and overrides the old cue on the first frame (stride %i)', stride => {
    for (const overload of [false, true]) {
      const sim = new FluidSimEngine(1979);
      const judge = new FlightJudge();
      const enc = region('calibration');
      sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
        id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
        pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, upgrades: createDefaultDossier().upgrades,
      }] });
      const p = sim.getPlayer()!;
      let seen = false, withdrawn = false;
      for (let i = 0; i < (overload ? 640 : 210); i++) {
        const raw = overload ? {
          throttleUp: true, boost: true, pitchUp: (i >= 420 && i < 473) || (i >= 569 && i < 614),
          pitchDown: i >= 473 && i < 569,
        } : { pitchUp: i < 72, rollRight: i < 72, boost: i >= 165 && i < 189 };
        const s = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...raw } });
        judge.step(p, s);
        if (i % stride) continue;
        display.update(p, s.beatPhase, FIXED_DT * stride, s);
        const data = instruments(s, p);
        const recovery = recoveryAction(data);
        if (recovery) {
          expect(glass).toContain(recovery);
          expect(timedAction(data)).toBe('');
          expect(data.releaseReady).toBe(false);
        }
        if (overload) {
          seen ||= data.overload;
          withdrawn ||= data.blackout;
        } else {
          const live = data.carve === 'released';
          expect(data.windowSec > 0).toBe(live);
          expect(data.releaseReady).toBe(live);
          expect(timedAction(data) === 'TAP N · BOOST').toBe(live);
          expect(glass.filter(text => text === 'TAP N · BOOST')).toHaveLength(live ? 1 : 0);
          seen ||= live;
          withdrawn ||= seen && !live;
        }
      }
      expect(seen && withdrawn).toBe(true);
    }
  });
});
