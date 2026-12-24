import { expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { jetControls, sampleFlapLatch } from '../src/cockpit/jetValve';
import { ChorusFlight } from '../src/sim/chorus';
import { instruments, recoveryAction } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { createPilotPhysiologyState, resetPilotPhysiologyState, stepPilotPhysiology } from '../src/sim/pilotPhysiology';

it('stows the airbrake on jet entry without phantom thrust, a hidden reentry latch or a solo change', () => {
  const sim = new FluidSimEngine(1979);
  const e = region('roche_slingshot');
  sim.initWorld({ ...e, encounterId: e.id, spawns: [{
    id: 'player', isPlayer: true, tier: 'sol_drifter', autoTrim: true, name: 'P',
    pos: e.playerSpawnPos, vel: e.playerSpawnVel, upgrades: createDefaultDossier().upgrades,
  }] });
  const p = sim.getPlayer()!;
  p.pos.y = 1550;
  let latch = true;
  const step = (space = false) => {
    const raw = { signature: space };
    latch = sampleFlapLatch(p, raw, latch);
    return [jetControls(p), raw.signature, latch];
  };
  expect(step()).toEqual([false, true, true]);
  p.flight!.chorus = new ChorusFlight('practice', 'roche_slingshot');
  p.pos.y = 1099.99;
  expect(step()).toEqual([false, true, true]);
  p.pos.y = 1100;
  expect(step()).toEqual([true, false, false]);
  expect(step(true)).toEqual([true, true, false]);
  p.pos.y = 850;
  expect(step()).toEqual([false, false, false]);
  latch = true;
  expect(step(true)).toEqual([false, true, false]);
});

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

it('distinguishes applied counterpressure from a free stick while the yoke is still moving', () => {
  const sim = new FluidSimEngine(1979);
  const e = region('calibration');
  sim.initWorld({ ...e, encounterId: e.id, spawns: [{
    id: 'player', isPlayer: true, tier: 'sol_drifter', autoTrim: true, name: 'P',
    pos: e.playerSpawnPos, vel: e.playerSpawnVel, upgrades: createDefaultDossier().upgrades,
  }] });
  const p = sim.getPlayer()!;
  const read = (pitch: number) => {
    const s = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent',
      pitchDown: pitch < 0, pitchUp: pitch > 0, boost: true } });
    return instruments(s, p);
  };
  let push = read(-1);
  for (let i = 1; i < 60 && !push.overload; i++) push = read(-1);
  expect(recoveryAction(push)).toBe('−G · EASE PUSH');
  const pull = read(1);
  expect(p.controls.pitch).toBeLessThan(0);
  expect(pull.pitchCommand).toBe(1);
  expect(pull.seat).toBeLessThan(-2.6);
  expect(recoveryAction(pull)).toBe('−G · PULL HELD');
  const free = read(0);
  expect(free.pitchCommand).toBe(0);
  expect(recoveryAction(free)).toBe('−G · STICK FREE');
  const loaded = { ...push, hazard: 'EASE LOAD', seat: 9 };
  expect(recoveryAction(loaded)).toBe('+G · PUSH HELD');
  expect(recoveryAction({ ...loaded, pitchCommand: 1 })).toBe('+G · EASE PULL');
  expect(recoveryAction({ ...loaded, pitchCommand: 0 })).toBe('+G · STICK FREE');
});
