import { expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { positionCrew } from '../src/campaign/crewLaunch';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';

it.each(['practice', 'rescue', 'solo'] as const)(
  'retains the live Pelagia survey and only awards the solo chart on its own route in %s', mode => {
    const sim = new FluidSimEngine(1979);
    const dossier = createDefaultDossier();
    const enc = region('twin_mirrors');
    const pickup = new ChorusFlight(mode === 'solo' ? 'practice' : mode, 'twin_mirrors');
    const spawns: CraftSpawnConfig[] = [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', upgrades: dossier.upgrades,
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, autoTrim: true,
    }];
    // Fly the same path through the vent, including in the solo control.
    positionCrew(enc, pickup, spawns);
    sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns });
    const f = hydrateChart(sim.getPlayer()!, enc.id, dossier);
    if (mode !== 'solo') f.chorus = pickup;
    for (let i = 0; i < 590; i++) {
      const signals = sim.step({ player: {
        ...createEmptyRawKeys(), throttleMode: 'persistent',
        throttleUp: i >= 18 && i < 101, pitchDown: i >= 18 && i < 65,
      } });
      chorusStep(sim, signals);
    }
    expect(sim.survey?.available).toBe(true);
    expect(f.medium).toBe('submerged');
    expect(f.chart.discoveries).toEqual(mode === 'solo' ? ['twin_mirrors'] : []);
  },
);
