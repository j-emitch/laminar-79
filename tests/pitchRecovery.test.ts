import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { pitchKeys, stallAction } from '../src/hud/pitchGuidance';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightKeys } from '../src/sim/flightKeys';

// Enter direct law with two H taps, depart on either side, then compare
// equal-length corrections from the identical stock calibration launch.
function recover(inverted: boolean, pull: boolean, follow: boolean) {
  const sim = new FluidSimEngine(1979);
  const enc = ENCOUNTERS.find(e => e.id === 'calibration')!;
  sim.initWorld({ ...enc, encounterId: enc.id, spawns: [{
    id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter',
    upgrades: createDefaultDossier().upgrades, autoTrim: true,
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  const keys = new FlightKeys();
  const { up, down } = pitchKeys(inverted);
  const initial = 'Key' + (pull ? up : down);
  keys.enqueue('KeyH', true, 0);
  keys.enqueue('KeyH', false, 1);
  keys.enqueue('KeyH', true, 15);
  keys.enqueue(initial, true, 0);
  let start = -1;
  for (let tick = 0; tick < 180; tick++) {
    const ms = (tick + 1) * FIXED_DT * 1000;
    const signals = sim.step({ player: keys.sample(ms, inverted) });
    if (start >= 0 && !signals.playerStalled) return tick - start;
    if (start >= 0 || !signals.playerStalled) continue;
    start = tick;
    const prompt = stallAction(p.aero.alpha, inverted);
    expect(prompt).toBe(pull ? `NOSE DOWN [${down}]` : `NOSE UP [${up}]`);
    const response = follow ? 'Key' + prompt.match(/\[([WS])\]/)![1] : initial;
    keys.enqueue(initial, false, ms);
    keys.enqueue(response, true, ms);
    keys.enqueue(response, false, ms + 15 * FIXED_DT * 1000);
  }
  throw new Error('Expected a real stall followed by reattachment');
}

describe.each([false, true])('pitch inversion = %s', inverted => {
  it.each([false, true])('shortens a signed stall with the indicated pulse (pull = %s)', pull => {
    const guided = recover(inverted, pull, true);
    const continued = recover(inverted, pull, false);
    expect(guided).toBeLessThan(continued - 10);
  });
});
