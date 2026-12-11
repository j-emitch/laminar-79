import { describe, expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { instruments } from '../src/cockpit/flightInstruments';
import { seatDialDegrees, seatIfHeld } from '../src/cockpit/loadForecast';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { stepInertialSupport } from '../src/sim/inertialSupport';

describe('seat load instruments', () => {
  it('shows the signed travel past both former stops', () => {
    const sweep = [-16, -15.3, -8, -2.6, -2, 0, 7.5, 8, 12, 15, 16].map(seatDialDegrees);
    expect(sweep[0]).toBe(-130);
    expect(sweep.at(-1)).toBe(130);
    expect(sweep.every((angle, i) => !i || angle > sweep[i - 1])).toBe(true);
  });

  it('forecasts half a second of continued load without drawing down the live cradle', () => {
    const sim = new FluidSimEngine(1979);
    const dossier = createDefaultDossier();
    dossier.chart.qualifications.push('ridge', 'breach', 'binary');
    const enc = region('calibration');
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, upgrades: dossier.upgrades,
    }] });
    const p = sim.getPlayer()!;
    hydrateChart(p, 'calibration', dossier);
    let forecasts = 0, warned = 0;
    for (let i = 0; i < 580; i++) {
      const s = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent',
        throttleUp: true, boost: true, pitchUp: i >= 420 } });
      const panel = instruments(s, p);
      const before = structuredClone(p.flight!);
      const held = seatIfHeld(panel);
      expect(p.flight).toEqual(before);
      if (held === null) continue;
      forecasts++;
      for (let j = 0; j < 60; j++) stepInertialSupport(before, panel.hull, FIXED_DT);
      expect(held).toBeCloseTo(before.pilotG, 8);
      if (held > 7.5 && panel.seat <= 7.5) warned++;
    }
    expect(forecasts).toBeGreaterThan(20);
    expect(warned).toBeGreaterThan(0);
  });
});
