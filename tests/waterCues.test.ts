import { describe, expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { retryApproach } from '../src/campaign/flightLessons';
import { instruments, timedAction } from '../src/cockpit/flightInstruments';
import { DirectiveDirector } from '../src/hud/directiveDirector';
import { helmetChannel, RadioCaption } from '../src/hud/helmetChannel';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import type { CraftTierId } from '../src/sim/types';

function channel(tier: CraftTierId, practice = false) {
  const sim = new FluidSimEngine(1979);
  const judge = new FlightJudge();
  const dossier = createDefaultDossier();
  dossier.chart.qualifications.push('ridge');
  if (practice) dossier.chart.qualifications.push('breach');
  const enc = region('twin_mirrors');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'player', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, upgrades: dossier.upgrades,
  }] });
  const p = sim.getPlayer()!;
  hydrateChart(p, 'twin_mirrors', dossier);
  expect(retryApproach(sim, judge)).toBe(true);
  return (i: number, stop: number, pull = Infinity) => {
    const signals = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent',
      pitchDown: i >= 18 && i < stop, throttleUp: i >= 18 && i < 103, pitchUp: i >= pull && i < pull + 80,
    } });
    judge.step(p, signals);
    return { panel: instruments(signals, p), signals };
  };
}

describe.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('%s water instruments', tier => {
  it('shows the run-in and the vent in time for a 300 ms reaction', () => {
    const tick = channel(tier);
    const radio = new RadioCaption();
    const snapshot = new DirectiveDirector().getSnapshot();
    let pull = Infinity, earned = false, amber = false;
    for (let i = 0; i < 1100; i++) {
      const { panel, signals } = tick(i, 71, pull);
      const cue = timedAction(panel);
      if (i < 18) {
        expect(panel.hazard).toBe('');
        expect(cue).toBe('12 G · SHIFT + DIVE');
      }
      if (panel.wet) {
        expect(panel.depth).toBeCloseTo(panel.flight!.depthM);
        expect(panel.clearance).toBeCloseTo(panel.flight!.bottomClearanceM!);
      }
      if (panel.flight?.cue === 'PULL UP AT VENT' && pull === Infinity) {
        expect(cue).toBe('PULL UP AT VENT');
        // Last tick's explicit bearing arrived before this step. A second
        // request in the new context still cannot cover the timed action.
        expect(radio.requested).toBe(true);
        expect(radio.advance(1 / 120, panel.flight)).toBe('');
        radio.tune('Depth report', 4, true, true, panel.flight);
        const fresh = radio.advance(1 / 120, panel.flight);
        expect(helmetChannel(snapshot, panel.hazard, cue, fresh, false, radio.requested, !!cue)).toBe('guidance');
        pull = i + 37;
        amber = panel.lowBed;
      }
      if (panel.flight?.cue === 'FOLLOW THE CURRENT') {
        radio.tune(panel.flight.cue, 4, true, true, panel.flight);
      }
      expect(signals.recentTerrainScrape).toBe(false);
      if (panel.rating === 12) { earned = true; break; }
    }
    expect(earned).toBe(true);
    if (tier === 'stardust') expect(amber).toBe(true);
  });

  it('keeps the practiced entry visible and drops the approach action after commitment', () => {
    const tick = channel(tier, true);
    for (let i = 0; i < 80; i++) {
      const { panel } = tick(i, 71);
      if (i < 18) {
        expect(panel.hazard).toBe('');
        expect(timedAction(panel)).toBe('PRACTICE · SHIFT + DIVE');
      }
      if (panel.wet) expect(panel.flight?.cueAction).toBeUndefined();
    }
  });

  it('preserves actual bed alarms and rejects a sustained dive', () => {
    const tick = channel(tier);
    let warning = Infinity, contact = Infinity;
    for (let i = 0; i < 600; i++) {
      const { panel, signals } = tick(i, 230);
      if (panel.hazard === 'SEABED') {
        warning = Math.min(warning, i);
        expect(timedAction(panel)).toBe('');
      }
      if (signals.recentTerrainScrape) contact = Math.min(contact, i);
      expect(panel.rating).toBe(9);
    }
    expect(Number.isFinite(contact)).toBe(true);
    expect(contact - warning).toBeGreaterThan(36);
  });
});
