import { describe, expect, it } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { instruments, recoveryAction } from '../src/cockpit/flightInstruments';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { FlightKeys } from '../src/sim/flightKeys';

function launch() {
  const sim = new FluidSimEngine(1979);
  const judge = new FlightJudge();
  const keys = new FlightKeys();
  const enc = region('calibration');
  const dossier = createDefaultDossier();
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
    upgrades: dossier.upgrades, pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  hydrateChart(p, 'calibration', dossier);
  function tick(...events: string[]) {
    const time = sim.tickCount * FIXED_DT * 1000;
    for (const event of events) keys.enqueue('Key' + event.replace('-', ''), !event.startsWith('-'), time);
    const signals = sim.step({ player: keys.sample(time, true) });
    judge.step(p, signals);
    return { signals, data: instruments(signals, p) };
  }
  return { tick, sim, judge, p, keys };
}

describe('silent flight on the physical panel', () => {
  it('keeps signed stall, blackout, wake and terrain corrections on the glass', () => {
    const { tick } = launch();
    const actions: string[] = [];
    for (let i = 0; i < 950; i++) {
      const events = i === 0 ? ['S', 'N'] : i === 240 ? ['-S', 'W'] : [];
      const { data } = tick(...events);
      const action = recoveryAction(data);
      if (action && action !== actions.at(-1)) actions.push(action);
      if (data.recovering && !data.hazard) expect(action).toContain('LEVEL WINGS');
    }
    expect(actions).toContain('STALL · NOSE UP');
    expect(actions.slice(-3)).toEqual(['G-LOC · STAND BY', 'AWAKE · LEVEL WINGS', 'TERRAIN · PULL UP']);
  });
});
