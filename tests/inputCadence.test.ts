import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { flightStepDue, region } from '../src/campaign/expedition';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { FlightKeys, MAX_FLIGHT_STEPS_PER_FRAME } from '../src/sim/flightKeys';
import { flightOf } from '../src/sim/flightMastery';
import { resetCarve } from '../src/sim/propulsion';

type Stroke = readonly [string, number, number];

function fly(strokes: Stroke[], hitchAt = -1, gap = 1, cadence = [1]) {
  const sim = new FluidSimEngine(1979);
  const world = region('calibration');
  sim.initWorld({
    ...world, encounterId: world.id, expedition: true,
    spawns: [{
      id: 'player', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
      upgrades: createDefaultDossier().upgrades, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    }],
  });
  const player = sim.getPlayer()!;
  const judge = new FlightJudge();
  const keys = new FlightKeys();
  const events = strokes.flatMap(([code, start, end]) => [
    { code, down: true, ms: (start + 0.2) * 1000 * FIXED_DT },
    { code, down: false, ms: (end + 0.2) * 1000 * FIXED_DT },
  ]).sort((a, b) => a.ms - b.ms);
  const exits: number[] = [];
  const salutes: number[] = [];
  const burns: number[] = [];
  let earned = -1;
  let pending = 0;
  let elapsed = 0;
  let previousMs = 0;
  for (let frame = 0; elapsed < 600; frame++) {
    const dt = Math.min(600 - elapsed, elapsed === hitchAt ? gap : cadence[frame % cadence.length]);
    elapsed += dt;
    const now = elapsed * (FIXED_DT * 1000);
    while (events.length && events[0].ms <= now) {
      const e = events.shift()!;
      keys.enqueue(e.code, e.down, e.ms);
    }
    const backlog = pending + (now - previousMs) / 1000;
    previousMs = now;
    pending = keys.retainBacklog(backlog, now);
    if (pending < backlog) {
      if (player._propulsion) resetCarve(player._propulsion);
      flightOf(player).carve = 'ready';
    }
    for (let step = 0; step < MAX_FLIGHT_STEPS_PER_FRAME && flightStepDue(pending); step++) {
      const tick = sim.tickCount;
      const sig = sim.step({ player: keys.sample(now - (pending - FIXED_DT) * 1000) });
      judge.step(player, sig);
      if (sig.recentWhipCarve) exits.push(tick);
      if (sig.recentSalute) salutes.push(tick);
      if (player.aero.boostActive) burns.push(tick);
      if (earned < 0 && flightOf(player).chart.qualifications.includes('ridge')) earned = tick;
      pending = Math.max(0, pending - FIXED_DT);
    }
  }
  expect(sim.tickCount).toBe(600);
  return { exits, salutes, burns, earned, pos: player.pos, velocity: player.vel };
}

describe('flight input across display hitches', () => {
  it.each(['KeyD', 'KeyA'])('preserves the %s exit and late miss with the same fuel and trajectory', roll => {
    for (const ignite of [125, 165]) {
      const strokes: Stroke[] = [['KeyS', 0, 70], [roll, 0, 70], ['KeyN', ignite, ignite + 22], ['KeyW', 320, 345]];
      const normal = fly(strokes);
      expect(normal.burns).toHaveLength(22);
      expect(normal.exits).toEqual(ignite === 125 ? [125] : []);
      if (ignite === 125) expect(normal.earned).toBeGreaterThan(0);
      else expect(normal.earned).toBe(-1);
      expect(fly(strokes, 89, 22)).toEqual(normal);
      expect(fly(strokes, 125, 12)).toEqual(normal);
      expect(fly(strokes, -1, 0, [0.5, 4, 2, 15, 1.5, 3])).toEqual(normal);
    }
  });

  it('keeps a 33 ms countersteer inside a 100 ms frame', () => {
    const strokes: Stroke[] = [['KeyD', 0, 21], ['KeyA', 21, 25], ['KeyD', 25, 48]];
    const normal = fly(strokes);
    expect(normal.salutes).toContain(25);
    expect(fly(strokes, 20, 12)).toEqual(normal);
  });

  it('keeps a turn exactly at the 300 ms catch-up boundary despite fractional tick residue', () => {
    const strokes: Stroke[] = [['KeyS', 0, 66], ['KeyA', 0, 66], ['KeyN', 126, 148], ['KeyW', 320, 345]];
    const normal = fly(strokes);
    expect(normal.exits).toEqual([126]);
    expect(fly(strokes, 110, 36)).toEqual(normal);
    expect(fly(strokes, 114, 36)).toEqual(normal);
  });

  it('bounds a suspended frame, preserving held inputs without replaying old taps', () => {
    const keys = new FlightKeys();
    keys.enqueue('KeyN', true, 100);
    keys.enqueue('KeyN', false, 160);
    keys.enqueue('KeyA', true, 500);
    keys.enqueue('KeyA', false, 9950);
    const pending = keys.retainBacklog(10, 10000);
    expect(pending).toBeLessThanOrEqual(0.3);
    expect(keys.sample(10000 - (pending - FIXED_DT) * 1000)).toMatchObject({ boost: false, rollLeft: true });
    expect(keys.sample(10000).rollLeft).toBe(false);
  });
});
