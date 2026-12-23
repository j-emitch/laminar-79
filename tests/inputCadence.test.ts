import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { flightStepDue, region } from '../src/campaign/expedition';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { FlightKeys } from '../src/sim/flightKeys';
import { flightOf } from '../src/sim/flightMastery';
import { resetCarve } from '../src/sim/propulsion';

type Stroke = readonly [string, number, number];

function fly(strokes: Stroke[], hitchAt = -1, gap = 1, cadence = [1], duration = 600) {
  const sim = new FluidSimEngine(1979);
  const world = region('calibration');
  sim.initWorld({
    ...world, encounterId: world.id, expedition: true,
    spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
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
  const releases: number[] = [];
  const expiredOffers: number[] = [];
  let earned = -1;
  let pending = 0;
  let elapsed = 0;
  let previousMs = 0;
  for (let frame = 0; elapsed < duration; frame++) {
    const dt = Math.min(duration - elapsed, elapsed === hitchAt ? gap : cadence[frame % cadence.length]);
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
    while (flightStepDue(pending)) {
      const tick = sim.tickCount;
      const prior = flightOf(player).carve;
      const sig = sim.step({ player: keys.sample(now - (pending - FIXED_DT) * 1000) });
      judge.step(player, sig);
      if (prior !== 'released' && flightOf(player).carve === 'released') releases.push(tick);
      if (sig.recentWhipCarve) exits.push(tick);
      if (sig.recentSalute) salutes.push(tick);
      if (player.aero.boostActive) burns.push(tick);
      if (earned < 0 && flightOf(player).chart.qualifications.includes('ridge')) earned = tick;
      pending = Math.max(0, pending - FIXED_DT);
    }
    // The next keydown can only reach the tick after all whole pending steps.
    // Neither the instruments nor the coach should invite an expired ignition.
    if ((flightOf(player).cue.includes('TAP N') || player.aero.whipPrimed) &&
        player._propulsion!.whipWindowSec <= pending + FIXED_DT + 1e-9) {
      expiredOffers.push(elapsed);
    }
  }
  expect(sim.tickCount).toBe(duration);
  return { releases, exits, salutes, burns, expiredOffers, earned, pos: player.pos, velocity: player.vel };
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
  }, 20_000);

  it('keeps a 33 ms countersteer inside a 100 ms frame', () => {
    const strokes: Stroke[] = [['KeyD', 0, 21], ['KeyA', 21, 25], ['KeyD', 25, 48]];
    const normal = fly(strokes);
    expect(normal.salutes).toContain(25);
    expect(fly(strokes, 20, 12)).toEqual(normal);
  });

  it('presents the current ignition window after a hitch and honors an in-flight press', () => {
    const turn = (ignite: number): Stroke[] => [
      ['KeyS', 0, 74], ['KeyA', 0, 82], ['KeyN', ignite, ignite + 18],
    ];
    const late = fly(turn(171), 136, 34, [4], 216);
    expect(late.releases).toEqual([111]);
    expect(late.expiredOffers).toEqual([]);
    expect(late.exits).toEqual([]);
    expect(late.burns).toHaveLength(18);
    const timed = fly(turn(158), 136, 34, [4], 216);
    expect(timed.exits).toEqual([158]);
    expect(timed).toEqual(fly(turn(158), -1, 1, [1], 216));
  });

  it('links three left-first exits under timing scatter and distinguishes a missed middle turn from shear', () => {
    // Stagger stick release and vary reaction by 158–208 ms. Shear can
    // contribute momentum, so count actual ignitions instead of the chain HUD.
    const strokes = (middle: number): Stroke[] => [
      ['KeyS', 0, 66], ['KeyA', 0, 55], ['KeyN', 124, 137],
      ['KeyD', 169, 274], ['KeyS', 214, 274], ['KeyN', middle, middle + 9],
      ['KeyA', 354, 472], ['KeyS', 418, 476], ['KeyN', 545, 562],
      ['KeyW', 565, 618], ['KeyW', 650, 702],
    ];
    const goal = fly(strokes(344), -1, 1, [1], 864);
    expect(goal.releases).toEqual([105, 323, 520]);
    expect(goal.exits).toEqual([124, 344, 545]);
    expect(goal.earned).toBeGreaterThan(545);
    expect(goal.burns).toHaveLength(39);
    const uneven = [4, 1, 0.5, 2.5, 14, 2];
    expect(fly(strokes(344), -1, 1, uneven, 864)).toEqual(goal);
    const miss = fly(strokes(377), -1, 1, uneven, 864);
    expect(miss.exits).toEqual([124, 545]);
    expect(miss.burns).toHaveLength(39);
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
