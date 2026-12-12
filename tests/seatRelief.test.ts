import { expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { instruments, recoveryAction } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { createPilotPhysiologyState, resetPilotPhysiologyState, stepPilotPhysiology } from '../src/sim/pilotPhysiology';

it.each([-4, 8])('keeps respiratory effort after %i g and decays over seconds', g => {
  const s = createPilotPhysiologyState();
  const tick = (gLoad: number) => stepPilotPhysiology(s, { gLoad, dt: 1 / 120, bankRad: 0, aglM: 200, decohered: false });
  for (let i = 0; i < 130; i++) tick(g);
  const before = s.exertion;
  expect(before).toBeGreaterThan(0.45);
  const cycle = s.breathCycle;
  for (let i = 0; i < 120; i++) tick(1);
  // Redout persists after the push and delays the onset of unforced decay.
  if (g < 0) expect(s.exertion).toBeGreaterThan(0.6);
  else expect(s.exertion).toBeCloseTo(before * Math.exp(-1 / 2.6), 1);
  expect((s.breathCycle + 1 - cycle) % 1).toBeGreaterThan(0.35);
  for (let i = 0; i < 1200; i++) tick(1);
  expect(s.exertion).toBeLessThan(0.02);
  expect(resetPilotPhysiologyState(s)).toMatchObject({ breathCycle: 0, exertion: 0 });
});

it('withdraws unload advice on the tick the pilot releases negative pressure', () => {
  const sim = new FluidSimEngine(1979);
  const e = region('calibration');
  sim.initWorld({ ...e, encounterId: e.id, spawns: [{
    id: 'player', isPlayer: true, tier: 'sol_drifter', autoTrim: true, name: 'P',
    pos: e.playerSpawnPos, vel: e.playerSpawnVel, upgrades: createDefaultDossier().upgrades,
  }] });
  const p = sim.getPlayer()!;
  for (let i = 0; i < 60; i++) {
    const s = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: true, boost: true } });
    if (recoveryAction(instruments(s, p)) !== '−G · EASE PUSH') continue;
    const next = sim.step({});
    const d = instruments(next, p);
    expect(p.controls.pitch).toBeLessThan(0);
    expect(d.pitchCommand).toBe(0);
    expect(d.seat).toBeLessThan(-2.6);
    expect(recoveryAction(d)).toBe('−G · STICK FREE');
    return;
  }
  throw new Error('did not reproduce negative g');
});
