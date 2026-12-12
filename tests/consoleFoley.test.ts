import { expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { region } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('sounds the %s control through the cabin exactly once on each edge', tier => {
  const sim = new FluidSimEngine(1979);
  const world = region('grand_harmonic');
  sim.initWorld({ ...world, encounterId: world.id, spawns: [{
    id: 'p', name: 'P', tier, isPlayer: true, autoTrim: true, upgrades: createDefaultDossier().upgrades,
    pos: world.playerSpawnPos, vel: world.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  const audio = new DiscoSynthAudio();
  const hydraulic = vi.fn();
  const cabin = {}, connections: unknown[] = [], starts: number[] = [], levels: number[] = [];
  const param = () => ({
    setValueAtTime(v: number) { if (v >= 1) starts.push(v); },
    linearRampToValueAtTime(v: number) { levels.push(v); },
    exponentialRampToValueAtTime() {},
  });
  const ctx = {
    currentTime: 10, state: 'running',
    createOscillator() { return { frequency: param(), connect() {}, start() {}, stop() {} }; },
    createGain() { return { gain: param(), connect(bus: unknown) { connections.push(bus); } }; },
  };
  Object.assign(audio, { ctx, initialized: true, cabinBus: cabin, triggerFlapAirbrakeActuation: hydraulic });
  const sample = (pressed: boolean) => {
    const s = sim.step({ p: { ...createEmptyRawKeys(), signature: pressed, yawRight: true } });
    ctx.currentTime = 10 + sim.simTime;
    audio.update(s, { craft: p, flapKeyHeld: pressed });
  };
  for (let i = 0; i < 56; i++) sample(i >= 10 && i < 36);
  expect(hydraulic).toHaveBeenCalledTimes(tier === 'sol_drifter' ? 2 : 0);
  const expected = tier === 'sol_drifter' ? [] : tier === 'velvet_saucer'
    ? [143, 191, 333, 397] : [254, 490, 629, 637];
  expect(starts).toEqual(expected);
  if (tier === 'velvet_saucer') expect(levels[1]).toBeGreaterThan(levels[0]);
  if (tier === 'stardust') expect(levels[1]).toBe(levels[0]);
  expect(connections).toEqual(expected.map(() => cabin));
  audio.setMuted(true);
  for (let i = 0; i < 24; i++) sample(true);
  audio.setMuted(false);
  flightOf(p).expedition = true;
  p.pos.y = 1600;
  for (let i = 0; i < 24; i++) sample(false);
  expect(starts).toEqual(expected);
  expect(hydraulic).toHaveBeenCalledTimes(tier === 'sol_drifter' ? 2 : 0);
});
