import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier, hydrateChart, loadDossier, saveChartChanges } from '../src/ai/dossier';
import { region, transfer } from '../src/campaign/expedition';
import { hangarProgress, retryApproach } from '../src/campaign/flightLessons';
import { instruments, timedAction } from '../src/cockpit/flightInstruments';
import { DirectiveDirector } from '../src/hud/directiveDirector';
import { helmetChannel } from '../src/hud/helmetChannel';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { FlightKeys } from '../src/sim/flightKeys';
import { flightOf, supportRating, type FlightWorld } from '../src/sim/flightMastery';
import { bodyAxes } from '../src/sim/math';
import type { CraftTierId, RawKeyState } from '../src/sim/types';

// Use the same fixed-step judge, Y approaches and passage handoffs as the app.
// No position changes, simulated signals or clock skips after launch.
function expedition(world: FlightWorld, tier: CraftTierId, dossier = createDefaultDossier()) {
  const sim = new FluidSimEngine(1979);
  const judge = new FlightJudge();
  if (!dossier.chart.qualifications.length) {
    if (world === 'twin_mirrors') dossier.chart.qualifications.push('ridge');
    if (world === 'roche_slingshot') dossier.chart.qualifications.push('ridge', 'breach');
  }
  const enc = region(world);
  sim.initWorld({ ...enc, encounterId: world, expedition: true, spawns: [{
    id: 'player', name: 'Operator', isPlayer: true, tier, autoTrim: true,
    upgrades: dossier.upgrades, harmony: 100, pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  hydrateChart(sim.getPlayer()!, world, dossier);

  function tick(input: Partial<RawKeyState>) {
    const s = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...input } });
    const player = sim.getPlayer()!;
    judge.step(player, s);
    const flight = flightOf(player);
    if (flight.cueAction === 'counterRoll' || flight.cueAction === 'steer') {
      const panel = instruments(s, player);
      if (!panel.hazard && !panel.recovering) {
        const action = timedAction(panel);
        expect(action).toBe(flight.cue);
        expect(helmetChannel(new DirectiveDirector().getSnapshot(), '', action, 'Bearing', false, true, !!action))
          .toBe('guidance');
      }
    }
    saveChartChanges(player, dossier);
    return s;
  }

  function flyNorth(turnAltitude: number, destination: FlightWorld) {
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    let descending = false;
    for (let i = 0; i < 5000 && f.transit < 1; i++) {
      if (p.pos.y > turnAltitude) descending = true;
      const { forward, right } = bodyAxes(p.quat);
      const pitch = (descending ? -0.22 : 0.38) - forward.y - (p.pos.y < 1100 ? 0.48 : 0.2) * p.omega.x;
      const bank = right.y + p.omega.z * 0.25;
      const drift = forward.x - p.omega.y * 0.25;
      tick({
        throttleUp: true, boost: i > 10 && i < 260,
        pitchDown: pitch < -0.07, pitchUp: pitch > 0.07,
        rollRight: bank > 0.07, rollLeft: bank < -0.07,
        yawRight: drift < -0.07, yawLeft: drift > 0.07,
      });
    }
    expect(transfer(sim)?.id).toBe(destination);
    expect(flightOf(sim.getPlayer()!).chart).toEqual(dossier.chart);
  }

  function flyChannel() {
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    expect(retryApproach(sim, judge)).toBe(true);
    // Start pitching 150 ms after Y and release shortly after the splash.
    const dive = (i: number) => ({ pitchDown: i >= 18 && i < 71, throttleUp: i >= 18 && i < 103 });
    // Abandon the first dive after the first survey mark, while still submerged.
    for (let i = 0; i < 280; i++) tick(dive(i));
    expect(f.medium).toBe('submerged');
    expect(sim.survey?.index).toBe(1);
    expect(retryApproach(sim, judge)).toBe(true);
    expect(sim.survey?.index).toBe(0);
    expect(f).toMatchObject({ medium: 'air', depthM: 0, bottomClearanceM: null, carve: 'ready' });
    expect(p.aero.agl).toBeCloseTo(4.5);
    expect(p.prevPos).toEqual(p.pos);
    expect(p.prevQuat).toEqual(p.quat);

    const media = [f.medium];
    let pull = Infinity, splashes = 0, scrapes = 0, exit = Infinity;
    for (let i = 0; i < 1300 && supportRating(f.chart) === 9; i++) {
      // Give the pilot 300 ms to react to the vent cue.
      if (f.cue === 'PULL UP AT VENT') pull = Math.min(pull, i + 36);
      const s = tick({ ...dive(i), pitchUp: i >= pull && i < pull + 80 });
      if (s.recentWaterSplash) splashes++;
      if (s.recentTerrainScrape) scrapes++;
      if (f.medium !== media.at(-1)) {
        media.push(f.medium);
        if (f.medium === 'air') exit = sim.tickCount;
      }
    }
    expect(media).toEqual(['air', 'entering', 'submerged', 'breaching', 'air']);
    expect([splashes, scrapes]).toEqual([1, 0]);
    expect(sim.tickCount - exit).toBeGreaterThanOrEqual(108);
    expect(dossier.chart).toEqual({ discoveries: ['twin_mirrors'], qualifications: ['ridge', 'breach'] });
    expect(supportRating(f.chart)).toBe(12);
  }
  return { sim, judge, dossier, tick, flyNorth, flyChannel };
}

describe('ridge recovery in the faster hulls', () => {
  it.each([
    { tier: 'stardust', right: true, delay: 24 },
    { tier: 'stardust', right: false, delay: 18 },
    { tier: 'velvet_saucer', right: true, delay: 24 },
    { tier: 'velvet_saucer', right: false, delay: 18 },
  ] as const)('teaches the counter-roll on $tier, right bank $right', ({ tier, right, delay }) => {
    const { sim, judge, tick, dossier } = expedition('calibration', tier);
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    expect(retryApproach(sim, judge)).toBe(true);
    let release = Infinity, fire = Infinity, level = Infinity, crossing = Infinity;
    for (let i = 0; i < 1200 && !dossier.chart.qualifications.length; i++) {
      if (f.cue === 'EASE OFF') release = Math.min(release, i + delay);
      if (f.cue === 'TAP N · BOOST') fire = Math.min(fire, i + delay);
      if (f.cue === (right ? 'A · ROLL LEVEL' : 'D · ROLL LEVEL')) {
        expect(f.cueAction).toBe('counterRoll');
        level = Math.min(level, i + delay);
      }
      const turn = i >= 120 && i < release;
      // Follow the roll cue, then steer by the horizon and bright layer.
      const correct = i >= level && i < level + 270;
      const axes = bodyAxes(p.quat);
      const bank = Math.atan2(axes.right.y, axes.up.y) + p.omega.z * 0.32;
      const pitch = (i < crossing && p.pos.y < 245 ? 0.24 : 0) - axes.forward.y - p.omega.x * 0.4;
      const s = tick({
        rollRight: (turn && right) || (correct && bank > 0.09),
        rollLeft: (turn && !right) || (correct && bank < -0.09),
        pitchUp: turn || (correct && pitch > 0.09), pitchDown: correct && pitch < -0.09,
        boost: i >= fire && i < fire + 24,
      });
      if (s.playerSoarPulse === 1) crossing = sim.tickCount;
      if (s.hitBurstPos || f.cue.includes('Y RETRY')) break;
    }
    expect(level).toBeLessThan(crossing);
    expect(sim.tickCount - crossing).toBeGreaterThanOrEqual(108);
    expect(supportRating(dossier.chart)).toBe(9);
  }, 15_000);
});

describe('returning pilot with a chartless v1 save', () => {
  const previous = { xp: 380, credits: 10, completedEncounters: ['calibration'] };
  beforeEach(() => {
    const store = new Map([['laminar79_player_dossier_v1', JSON.stringify(previous)]]);
    vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: vi.fn(store.set.bind(store)) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('offers a mirrored practice run after reload, with coaching and no second award or save', () => {
    const first = expedition('calibration', 'sol_drifter', loadDossier());
    const cues = new Set<string>();
    for (let i = 0; i < 1600; i++) {
      first.tick({ pitchUp: i < 70, rollRight: i < 70, boost: i >= 125 && i < 147, pitchDown: i >= 320 && i < 345 });
      cues.add(flightOf(first.sim.getPlayer()!).cue);
    }
    expect(cues).toContain('1/3 · 9 G CRADLE EARNED');
    expect(cues).toContain('NEXT · PELAGIA · BREACH');
    expect(cues).toContain('Y · PRACTICE RIDGE');
    const { sim, judge, tick, dossier } = expedition('calibration', 'sol_drifter', loadDossier());
    const f = flightOf(sim.getPlayer()!);
    for (let i = 0; i < 100; i++) tick({});
    expect(f.cue).toBe('');
    expect(retryApproach(sim, judge)).toBe(true);
    for (let i = 0; i < 180; i++) tick({ pitchUp: i < 70, rollLeft: i < 70, boost: i >= 55 && i < 77 });
    expect(f.cue).toContain('Y RETRY');
    expect(retryApproach(sim, judge)).toBe(true);
    let ignite = Infinity, lower = Infinity, crossing = Infinity;
    for (let i = 0; i < 1200 && !f.cue.includes('CLEAN'); i++) {
      const turn = i >= 120 && i < 210;
      if (f.cue === 'TAP N · BOOST') ignite = Math.min(ignite, i + 24);
      if (f.cue === 'LOWER NOSE GENTLY') lower = Math.min(lower, i + 24);
      const s = tick({ pitchUp: turn, rollLeft: turn, boost: i >= ignite && i < ignite + 24,
        pitchDown: i >= lower && i < lower + 35 });
      if (s.playerSoarPulse === 1) crossing = sim.tickCount;
    }
    expect(sim.tickCount - crossing).toBeGreaterThanOrEqual(108);
    expect(f.cue).toBe('PRACTICE · CLEAN RIDGE');
    expect(dossier).toEqual(first.dossier);
    expect(localStorage.setItem).toHaveBeenCalledTimes(1);
    expect(sim.encounter).toMatchObject({ xpEarned: 0, creditsEarned: 0 });
  }, 15_000);

  it.each([
    { coast: 180, bank: 'KeyD', pull: 'S', inverted: false },
    { coast: 900, bank: 'KeyA', pull: 'W', inverted: true },
  ])('earns and reloads the ridge on $bank with pitch inversion $inverted', ({ coast, bank, pull, inverted }) => {
    const { sim, judge, dossier, tick } = expedition('calibration', 'sol_drifter', loadDossier());
    expect(supportRating(dossier.chart)).toBe(7.5);
    expect(hangarProgress(dossier.chart, inverted)).toContain('pull ' + pull);
    for (let i = 0; i < coast; i++) tick({});
    expect(retryApproach(sim, judge)).toBe(true);
    const keys = new FlightKeys();
    const f = flightOf(sim.getPlayer()!);
    keys.enqueue(bank, true, 1000);
    keys.enqueue('Key' + pull, true, 1000);
    let previousCue = '';
    for (let i = 0; i < 1000 && !dossier.chart.qualifications.length; i++) {
      const ms = i * 1000 / 120;
      if (f.cue !== previousCue) {
        previousCue = f.cue;
        // Respond 200 ms after each visible instruction, in either pitch mode.
        if (f.cue === 'EASE OFF') {
          keys.enqueue(bank, false, ms + 200);
          keys.enqueue('Key' + pull, false, ms + 200);
        } else if (f.cue === 'TAP N · BOOST') {
          keys.enqueue('KeyN', true, ms + 200);
          keys.enqueue('KeyN', false, ms + 400);
        } else if (f.cue === 'LOWER NOSE GENTLY') {
          const down = inverted ? 'KeyS' : 'KeyW';
          keys.enqueue(down, true, ms + 200);
          keys.enqueue(down, false, ms + 490);
        }
      }
      tick(keys.sample(ms, inverted));
    }
    const saved = loadDossier();
    expect(saved).toMatchObject(previous);
    expect(saved.chart.qualifications).toEqual(['ridge']);
    expect(hangarProgress(saved.chart, inverted)).toContain('Pelagia');
  });
});

describe('connected flight qualifications', () => {
  it('keeps the Pelagia dive lesson fresh through a long atmospheric arrival', () => {
    const { sim, tick, dossier, flyNorth } = expedition('calibration', 'sol_drifter');
    for (let i = 0; i < 1000 && !dossier.chart.qualifications.length; i++) {
      const bank = i >= 24 && i < 108;
      tick({ pitchUp: bank, rollRight: bank, boost: i >= 170 && i < 194, pitchDown: i >= 420 && i < 455 });
    }
    expect(supportRating(dossier.chart)).toBe(9);
    flyNorth(1500, 'twin_mirrors');
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    expect(p.pos.y).toBeGreaterThan(1200);
    const cues = new Set<string>();
    for (let i = 0; i < 2400; i++) {
      // A small descent correction after the six-second radio call is not a dive.
      tick({ pitchDown: i >= 750 && i < 810 });
      if (f.cue) cues.add(f.cue);
      if (p.pos.y < Math.round(sim.atmoProfile.karmanAltitudeM * (850 / 1200))) break;
    }
    expect(sim.passage.inbound).toBe(false);
    expect([...cues]).toEqual(['12 G · R FOR CHANNEL']);
    expect(supportRating(dossier.chart)).toBe(9);
  }, 20_000);

  it('cancels an armed turn on retry without granting a whip or recharging the boost', () => {
    const { sim, judge, tick } = expedition('calibration', 'sol_drifter');
    const p = sim.getPlayer()!;
    for (let i = 0; i < 125; i++) tick({ pitchUp: i < 70, rollRight: i < 70 });
    expect(flightOf(p).carve).toBe('released');
    expect(retryApproach(sim, judge)).toBe(true);
    expect(p._propulsion).toMatchObject({ carve: 'ready', whipWindowSec: 0 });
    expect(p.aero.whipPrimed).toBe(false);
    expect(tick({ boost: true }).recentWhipCarve).toBe(false);
    expect(p.aero.boostActive).toBe(true);
    const charge = p._propulsion!.boostCharge;
    expect(retryApproach(sim, judge)).toBe(true);
    expect(p.controls.boostRequested).toBe(false);
    expect(p._propulsion).toMatchObject({ boostActive: false, boostCharge: charge, boostLevel: 0 });
  });

  it.each([
    { tier: 'sol_drifter', delay: 24, burn: 24, expected: 15 },
    { tier: 'velvet_saucer', delay: 30, burn: 26, expected: 15 },
    { tier: 'sol_drifter', delay: 24, burn: 1, expected: 12 },
  ] as const)('teaches the Pollux-first entry without Y on $tier with a $burn tick burn',
    ({ tier, delay, burn, expected }) => {
      const { sim, tick, dossier } = expedition('roche_slingshot', tier);
      const p = sim.getPlayer()!;
      const f = flightOf(p);
      const passes: string[] = [];
      let ignite = Infinity, lower = Infinity;
      for (let i = 0; i < 1850 && supportRating(dossier.chart) === 12; i++) {
        if (f.cue === 'STEER OR HOLD N') {
          expect(f.cueAction).toBe('steer');
          ignite = Math.min(ignite, i + delay);
        }
        if (f.cue === 'LOWER NOSE GENTLY') lower = Math.min(lower, i + delay);
        const s = tick({ boost: i >= ignite && i < ignite + burn, pitchDown: i >= lower && i < lower + 35 });
        if (s.recentSlingshot) passes.push(p.aero.dominantBodyName!);
      }
      expect(ignite).toBeLessThan(850);
      expect(passes).toEqual(['Pollux-79', 'Castor-79']);
      expect(supportRating(dossier.chart)).toBe(expected);
    }, 15_000);

  it('withdraws the burn cue on a first-body strike until clear or retried', () => {
    const { sim, judge, tick, dossier } = expedition('roche_slingshot', 'sol_drifter');
    const f = flightOf(sim.getPlayer()!);
    expect(retryApproach(sim, judge)).toBe(true);
    let hit = Infinity, passes = 0;
    for (let i = 0; i < 520; i++) {
      const s = tick({ pitchUp: i >= 66 && i < 115 });
      if (s.hitBurstPos) hit = Math.min(hit, i);
      if (s.recentSlingshot && i < hit) passes++;
      if (i >= hit) {
        expect(f.cue).toBe('CLEAR RING · Y RETRY');
        expect(f.cueAction).toBeUndefined();
      }
    }
    expect(hit).toBeLessThan(400);
    expect(passes).toBe(0);
    expect(supportRating(dossier.chart)).toBe(12);
    expect(retryApproach(sim, judge)).toBe(true);
    tick({});
    expect(f.cue).toContain('SKIM GOLD RING');
  });

  it('keeps the coached exit clear of Castor after a first-moon retry and a passive pair', () => {
    const { sim, judge, tick, dossier } = expedition('roche_slingshot', 'sol_drifter');
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    for (let i = 0; i < 714; i++) tick({});
    expect(p.aero.slingshotChain).toBe(1);
    expect(retryApproach(sim, judge)).toBe(true);
    for (let i = 0; i < 1682; i++) tick({});
    expect(p.aero.slingshotChain).toBe(2);
    expect(f.cue).toContain('STEER INTO PASS');
    expect(supportRating(dossier.chart)).toBe(12);

    expect(retryApproach(sim, judge)).toBe(true);
    const passes: string[] = [];
    let fire = Infinity, last = Infinity;
    for (let i = 0; i < 2200 && supportRating(f.chart) === 12; i++) {
      if (f.cueAction === 'steer') fire = Math.min(fire, i + 30);
      const s = tick({ boost: i >= fire && i < fire + 33 });
      if (s.hitBurstPos) throw new Error('Impact during the coached exit at ' + sim.tickCount);
      if (s.recentSlingshot) {
        passes.push(p.aero.dominantBodyName!);
        expect(s.playerSlingshotChain).toBe(passes.length);
        last = sim.tickCount;
      }
    }
    expect(passes).toEqual(['Castor-79', 'Pollux-79']);
    expect(sim.tickCount - last).toBeGreaterThanOrEqual(108);
    expect(supportRating(dossier.chart)).toBe(15);
  });

  it('starts a fresh binary chain on Y and saves the refill for the second moon', () => {
    const { sim, judge, tick, dossier } = expedition('roche_slingshot', 'sol_drifter');
    const p = sim.getPlayer()!;
    expect(retryApproach(sim, judge)).toBe(true);
    for (let i = 0; i <= 1157; i++) tick({});
    expect(p.aero.slingshotChain).toBe(2);
    expect(flightOf(p).cue).toContain('STEER INTO PASS');
    expect(supportRating(dossier.chart)).toBe(12);

    expect(retryApproach(sim, judge)).toBe(true);
    expect(sim.encounter.slingshotsCompleted).toBe(2);
    expect(tick({}).playerSlingshotChain).toBe(0);
    expect(p.aero.slingshotChain).toBe(0);
    const passes: string[] = [];
    for (let i = 1; i < 2100 && supportRating(dossier.chart) === 12; i++) {
      const s = tick({ boost: i >= 781 && i <= 969 });
      if (!s.recentSlingshot) continue;
      passes.push(p.aero.dominantBodyName!);
      expect(s.playerSlingshotChain).toBe(passes.length);
      if (passes.length === 1) expect(s.playerBoostCharge).toBeLessThan(0.8);
      else expect(s.playerBoostCharge).toBe(1);
    }
    expect(passes).toEqual(['Castor-79', 'Pollux-79']);
    expect(sim.encounter.honorEvents.filter(e => e.kind === 'orbital_slingshot').map(e => e.delta))
      .toEqual([8, 12, 8, 12]);
    expect(supportRating(dossier.chart)).toBe(15);
    expect(tick({}).playerSlingshotChain).toBe(2);
    expect(retryApproach(sim, judge)).toBe(true);
    expect(tick({}).playerSlingshotChain).toBe(0);
    expect(flightOf(p).cue).toContain('PRACTICE');
    expect(supportRating(dossier.chart)).toBe(15);
  }, 15_000);

  it.each([
    { start: 'retry', coast: 720, delay: 36, burn: 36 },
    { start: 'retry', coast: 1158, delay: 24, burn: 24 },
    { start: 'retry', coast: 1218, delay: 24, burn: 24 },
    { start: 'spawn', coast: 540, delay: 24, burn: 24 }, // overlapping shells
    { start: 'spawn', coast: 2400, delay: 24, burn: 24 }, // high Pollux
    { start: 'spawn', coast: 4800, delay: 24, burn: 24 }, // mountain across the run-in
  ])('clears both moving moons on cue after $coast passive ticks from $start',
    ({ start, coast, delay, burn }) => {
      const { sim, judge, tick, dossier } = expedition('roche_slingshot', 'sol_drifter');
      const p = sim.getPlayer()!;
      if (start === 'retry') expect(retryApproach(sim, judge)).toBe(true);
      for (let i = 0; i < coast; i++) tick({});
      expect(supportRating(dossier.chart)).toBe(12);
      expect(retryApproach(sim, judge)).toBe(true);
      let ignite = Infinity, last = Infinity, impacts = 0;
      const passes: string[] = [];
      for (let i = 0; i < 2350 && supportRating(dossier.chart) === 12; i++) {
        if (flightOf(p).cue === 'STEER OR HOLD N') ignite = Math.min(ignite, i + delay);
        const s = tick({ boost: i >= ignite && i < ignite + burn });
        if (s.hitBurstPos) impacts++;
        if (s.recentSlingshot) {
          passes.push(p.aero.dominantBodyName!);
          last = sim.tickCount;
        }
      }
      expect(impacts).toBe(0);
      expect(passes).toEqual(['Castor-79', 'Pollux-79']);
      expect(sim.tickCount - last).toBeGreaterThanOrEqual(108);
      expect(supportRating(dossier.chart)).toBe(15);
    }, 15_000);

  it.each(['velvet_saucer', 'stardust'] as const)('discovers the vent and earns 12 g on %s', tier => {
    expedition('twin_mirrors', tier).flyChannel();
  });

  it.each([
    { start: 15, delay: 16, duration: 80, correct: false },
    { start: 16, delay: 27, duration: 100, correct: false },
    { start: 16, delay: 27, duration: 122, correct: false },
    { start: 16, delay: 27, duration: 158, correct: true },
  ])('distinguishes settling lift from a steep exit after a $duration tick vent pull', ({
    start, delay, duration, correct,
  }) => {
    const { sim, judge, tick, dossier } = expedition('twin_mirrors', 'stardust');
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    expect(retryApproach(sim, judge)).toBe(true);
    let release = Infinity, pull = Infinity, lower = Infinity;
    let corrections = 0, pushing = false;
    for (let i = 0; i < 1150 && supportRating(f.chart) === 9; i++) {
      const s = tick({
        throttleUp: i >= start && i < start + 86,
        pitchDown: (i >= start && i < release) || (i >= lower && i < lower + 16),
        pitchUp: i >= pull && i < pull + duration,
      });
      const cue = timedAction(instruments(s, p));
      if (cue === 'RELEASE · RIDE CURRENT') release = Math.min(release, i + delay);
      if (cue === 'PULL UP AT VENT') pull = Math.min(pull, i + delay);
      if (cue === 'LOWER NOSE GENTLY') {
        if (!pushing) corrections++;
        lower = Math.min(lower, i + delay);
      }
      pushing = cue === 'LOWER NOSE GENTLY';
    }
    expect(corrections).toBe(correct ? 1 : 0);
    expect(supportRating(dossier.chart)).toBe(12);
  });

  it('earns 9, 12 and 15 g on one stock Sol-Drifter expedition from a fresh chart', () => {
    const { sim, judge, dossier, tick, flyNorth, flyChannel } = expedition('calibration', 'sol_drifter');
    expect(supportRating(dossier.chart)).toBe(7.5);
    for (let i = 0; i < 1000 && !dossier.chart.qualifications.length; i++) {
      tick({ pitchUp: i < 70, rollRight: i < 70, boost: i >= 125 && i < 147, pitchDown: i >= 320 && i < 345 });
    }
    expect(supportRating(dossier.chart)).toBe(9);
    flyNorth(1500, 'twin_mirrors');
    flyChannel();
    flyNorth(1540, 'roche_slingshot');

    const p = sim.getPlayer()!;
    expect(retryApproach(sim, judge)).toBe(true);
    const passes: string[] = [];
    let lastPass = Infinity;
    for (let i = 0; i < 2100 && supportRating(dossier.chart) === 12; i++) {
      const s = tick({ boost: i >= 300 && i < 328 });
      if (s.recentSlingshot) {
        passes.push(p.aero.dominantBodyName!);
        lastPass = sim.tickCount;
      }
    }
    expect(passes).toEqual(['Castor-79', 'Pollux-79']);
    expect(sim.tickCount - lastPass).toBeGreaterThanOrEqual(108);
    expect(dossier.chart.qualifications).toEqual(['ridge', 'breach', 'binary']);
    expect(supportRating(dossier.chart)).toBe(15);
    expect(sim.encounter).toMatchObject({ phase: 'active', xpEarned: 0, creditsEarned: 0 });
  }, 20_000);
});
