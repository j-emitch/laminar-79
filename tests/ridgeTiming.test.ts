import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { FlightKeys } from '../src/sim/flightKeys';
import { flightOf } from '../src/sim/flightMastery';
import type { CraftTierId } from '../src/sim/types';

function turn(tier: CraftTierId, roll: string, rollEnd: number, delay: number,
  { interrupt = false, pitchEnd = 72 } = {}) {
  const world = region('calibration');
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...world, encounterId: world.id, expedition: true,
    spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
      upgrades: createDefaultDossier().upgrades, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    }],
  });
  const p = sim.getPlayer()!;
  const flight = flightOf(p);
  const judge = new FlightJudge();
  const keys = new FlightKeys();
  const ms = FIXED_DT * 1000;
  function press(code: string, start: number, end: number) {
    keys.enqueue(code, true, (start + 0.35) * ms);
    keys.enqueue(code, false, (end + 0.35) * ms);
  }
  press('KeyS', 0, pitchEnd);
  press(roll, 0, rollEnd);
  if (interrupt) {
    press('KeyW', 78, 100);
    press('KeyN', 140, 152);
  }
  const exits: number[] = [];
  const offers: number[] = [];
  const stale: number[] = [];
  const cues: string[] = [];
  let burns = 0;
  let retry = '';
  let climbed = false;
  for (let i = 0; i < 255; i++) {
    const sig = sim.step({ player: keys.sample((i + 1) * ms) });
    judge.step(p, sig);
    if (flight.cue !== cues.at(-1)) cues.push(flight.cue);
    if (flight.cue === 'EASE OFF' && flight.carve !== 'loaded') stale.push(i);
    if (flight.cue === 'WAIT FOR UNLOAD' && flight.carve !== 'loaded') stale.push(i);
    if (flight.cue === 'TAP N · BOOST') {
      if (flight.carve !== 'released' || !p.aero.whipPrimed) stale.push(i);
      if (offers.length === 0 && !interrupt) press('KeyN', i + delay, i + delay + 12);
      offers.push(i);
    }
    if (sig.recentWhipCarve) exits.push(i);
    if (p.aero.boostActive) burns++;
    if (flight.cue.endsWith('Y RETRY')) retry = flight.cue;
    if (flight.cue === 'CLIMB THROUGH SHEAR' || flight.cueAction === 'counterRoll') climbed = true;
  }
  return { offers, exits, stale, burns, retry, climbed, cues };
}

describe('ridge coaching follows physical unloading', () => {
  it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
    'keeps both sides actionable on %s with roll first, simultaneous and pitch first releases', tier => {
      for (const roll of ['KeyA', 'KeyD']) {
        for (const end of [57, 72, 82]) {
          const { offers, exits, stale, burns, retry, climbed } = turn(tier, roll, end, 40);
          expect(stale).toEqual([]);
          expect(offers).toHaveLength(40);
          expect(exits).toEqual([offers[0] + 40]);
          expect(burns).toBe(12);
          expect(retry).toBe('');
          expect(climbed).toBe(true);
        }
      }
    }
  );

  it('expires 450 ms after a slow unload without storing a late ignition', () => {
    const late = turn('velvet_saucer', 'KeyA', 57, 54);
    expect(late.offers[0]).toBe(179);
    expect(late.offers).toHaveLength(53);
    expect(late).toMatchObject({ stale: [], burns: 12, exits: [], retry: 'BOOST SOONER · Y RETRY' });
  });

  it('cancels an interrupted unload without offering the discarded turn later', () => {
    const interrupted = turn('stardust', 'KeyD', 57, 0, { interrupt: true });
    expect(interrupted).toMatchObject({ stale: [], offers: [], burns: 12, exits: [], retry: 'BOOST ON RELEASE · Y RETRY' });
  });

  it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
    'replaces the ease cue immediately when a held roll expires on %s', tier => {
      const held = turn(tier, 'KeyD', 198, 20, { pitchEnd: 70 });
      expect(held).toMatchObject({ stale: [], offers: [], exits: [] });
      expect(held.cues.slice(-2)).toEqual(['EASE OFF', 'RELEASE BOTH SOONER · Y RETRY']);
    }
  );

  it('gives a single correction when the bank ends just before physical loading', () => {
    const short = turn('sol_drifter', 'KeyD', 56, 20, { pitchEnd: 56 });
    expect(short).toMatchObject({ stale: [], offers: [], exits: [] });
    expect(short.cues.slice(1)).toEqual(['HOLD THE BANK', 'HOLD THE BANK · Y RETRY']);
  });
});
