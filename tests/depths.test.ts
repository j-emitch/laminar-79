import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { retryApproach } from '../src/campaign/flightLessons';
import { instruments } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { HULL_CLEARANCE, waterCurrent } from '../src/sim/depths';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { flightOf } from '../src/sim/flightMastery';
import { bodyAxes, qFromAxisAngle, vec3, vLen, vSub } from '../src/sim/math';
import type { CraftTierId, RawKeyState } from '../src/sim/types';

const stock = ['sol_drifter', 'velvet_saucer', 'stardust'] as const;

function approach(tier: CraftTierId, height = 4, x = 0, z = 400, id = 'twin_mirrors', autoTrim = false, expedition = false) {
  const world = ENCOUNTERS.find(e => e.id === id)!;
  const sim = new FluidSimEngine(1979);
  const surface = world.terrainConfig.waterLevel!;
  sim.initWorld({
    ...world, encounterId: id, expedition,
    spawns: [{
      tier, id: 'pilot', name: 'Pilot', isPlayer: true,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
      autoTrim, pos: vec3(x, surface + height, z), vel: vec3(0, -9, -74),
      quat: autoTrim ? undefined : qFromAxisAngle(vec3(1, 0, 0), -0.1),
    }],
  });
  const p = sim.getPlayer()!;
  const step = (keys: Partial<RawKeyState> = {}) =>
    sim.step({ pilot: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...keys } });
  return { sim, p, step, surface, flight: flightOf(p) };
}

describe.each(stock)('%s stock hull', tier => {
  it('can abort or complete the vent line starting the dive 200 ms after retry', () => {
    for (const abort of [true, false]) {
      const { sim, flight, p, step } = approach(tier, 4, 0, 400, 'twin_mirrors', true, true);
      flight.chart.qualifications.push('ridge');
      const judge = new FlightJudge();
      expect(retryApproach(sim, judge)).toBe(true);
      const media = [flight.medium];
      let splash = 0, pull = Infinity, depth = 0, amber = 0;
      for (let i = 0; i < (abort ? 350 : 1250) && flight.chart.qualifications.length === 1; i++) {
        const signals = step({
          throttleUp: i >= 18 && i < 103, pitchDown: i >= 24 && i < 71 && i < pull,
          pitchUp: i >= pull && i < pull + (abort ? 58 : 80),
        });
        judge.step(p, signals);
        // The seabed warning takes priority. React 300 ms after the scope
        // can actually show the vent cue, even on a deep Stardust pass.
        const panel = instruments(signals, p);
        if (panel.wet && panel.lowBed && !panel.near) {
          expect(signals.playerTerrainWarn).toBe(false);
          amber++;
        }
        if (!abort && flight.cue === 'PULL UP AT VENT' && !panel.hazard) {
          pull = Math.min(pull, i + 37);
        }
        if (signals.recentWaterSplash) {
          splash++;
          if (abort) pull = i + 1;
        }
        if (media.at(-1) !== flight.medium) media.push(flight.medium);
        depth = Math.max(depth, flight.depthM);
        expect(signals.recentTerrainScrape).toBe(false);
      }
      expect(splash).toBe(1);
      if (abort) {
        expect(media.at(-1)).toBe('air');
        expect(depth).toBeLessThan(2);
        expect(flight.bottomClearanceM).toBeNull();
        expect(flight.chart.qualifications).toEqual(['ridge']);
      } else {
        if (tier === 'stardust') expect(amber).toBeGreaterThan(120);
        expect(Number.isFinite(pull)).toBe(true);
        expect(media).toEqual(['air', 'entering', 'submerged', 'breaching', 'air']);
        expect(depth).toBeGreaterThan(4);
        expect(flight.chart.qualifications).toEqual(['ridge', 'breach']);
      }
    }
  });

  it.each([false, true])('recovers on heading after a powered vent exit, autoTrim=%s', autoTrim => {
    const { p, flight, sim, step, surface } = approach(tier, 4, 0, 400, 'twin_mirrors', autoTrim);
    const phases = [flight.medium];
    let splash = 0, strikes = 0, depth = 0, plume = 0, clearance = Infinity;
    let pull = Infinity, exit = Infinity;
    for (let i = 0; i < 960 && i < exit + 120; i++) {
      if (p.pos.z < 135) pull = Math.min(i, pull);
      const elapsed = i - pull;
      const signals = step({
        pitchDown: i < 28, throttleUp: i < 85, pitchUp: elapsed >= 0 && elapsed < 48,
        signature: tier !== 'stardust' && elapsed >= 0 && elapsed < 40,
        boost: tier === 'stardust' && elapsed >= 0 && elapsed < 55,
      });
      if (phases.at(-1) !== flight.medium) {
        phases.push(flight.medium);
        if (flight.medium === 'air') exit = i;
      }
      if (signals.recentWaterSplash) splash++;
      if (signals.recentTerrainScrape) strikes++;
      if (flight.medium === 'submerged') {
        plume = Math.max(plume, p.flowSample.velocity.y);
        clearance = Math.min(clearance, flight.bottomClearanceM!);
        depth = Math.max(depth, flight.depthM);
        expect(flight.depthM).toBeCloseTo(surface - p.pos.y);
        expect(flight.bottomClearanceM).toBeCloseTo(p.pos.y - sim.terrain.heightAt(p.pos.x, p.pos.z));
        expect(p.aero.agl).toBe(flight.bottomClearanceM);
        if (i === 300) {
          expect(p.aero.forwardTerrainProfile![0]).toBeLessThan(-5);
          expect(p.aero.terrainProximityWarn).toBe(false);
          expect(p.flowSample.velocity.z).toBeCloseTo(-11);
        }
      }
      expect(p.aero.glocActive).toBe(false);
    }
    expect(phases).toEqual(['air', 'entering', 'submerged', 'breaching', 'air']);
    expect([splash, strikes, flight.depthM, flight.bottomClearanceM]).toEqual([1, 0, 0, null]);
    expect(depth).toBeGreaterThan(10);
    expect(clearance).toBeGreaterThan(8);
    expect(plume).toBeGreaterThan(10);
    expect(p.pos.y - surface).toBeGreaterThan(9);
    expect(Math.abs(p.pos.x)).toBeLessThan(6);
    expect(bodyAxes(p.quat).forward.z).toBeLessThan(-0.92);
    expect(Math.abs(p.omega.x)).toBeLessThan(0.3);
  });

  it('skips on release or coral, emits one splash until clear, and rearms', () => {
    for (const shoal of [false, true]) {
      const { p, step, surface, flight, sim } = approach(tier, 1.4, shoal ? 160 : 0, shoal ? -660 : 400);
      expect(sim.terrain.sample(p.pos).waterDepth < 12).toBe(shoal);
      for (let i = 0; i < 3; i++) {
        p.pos.y = surface + 1.4;
        p.vel.y = -12;
        const s = step({ pitchDown: shoal });
        expect(s.recentWaterSplash).toBe(i === 0);
        expect(s.recentTerrainScrape).toBe(false);
        expect(p.vel.y).toBeGreaterThanOrEqual(2);
        expect(flight.medium).toBe('air');
      }
      expect(p.harmony).toBe(97);
      p.pos.y = surface + 5;
      step();
      p.pos.y = surface + 1;
      expect(step().recentWaterSplash).toBe(true);
    }
  });

  it('rejects brief down pulses at contact and a released stick still returning to centre', () => {
    for (const pulse of [0, 1, 2, 3]) {
      const { step, flight } = approach(tier);
      let splash = 0;
      for (let i = 0; i < 40; i++) {
        const contact = tier === 'stardust' ? 17 : 16;
        const down = pulse ? i > contact - pulse && i <= contact : i < 12;
        if (step({ throttleUp: true, pitchDown: down }).recentWaterSplash) splash++;
        expect(flight.medium).toBe('air');
      }
      expect(splash).toBe(1);
    }
  });

  it('keeps a fully developed dive out of the lagoon shoal', () => {
    const { step, flight, p, sim } = approach(tier, 4, 140, -35);
    let splash = false;
    for (let i = 0; i < 32; i++) {
      if (step({ pitchDown: true }).recentWaterSplash) {
        expect(sim.terrain.sample(p.pos).waterDepth).toBeLessThan(12);
        expect(p.controls.pitch).toBeLessThan(-0.38);
        splash = true;
      }
      expect(flight.medium).toBe('air');
    }
    expect(splash).toBe(true);
  });

  it('banks across the current in either direction without striking the floor', () => {
    for (const right of [true, false]) {
      const { step, p, flight } = approach(tier);
      for (let i = 0; i < 430; i++) {
        const roll = i >= 151 && i < 240;
        const s = step({ throttleUp: i < 85, pitchDown: i < 28, rollLeft: roll && !right, rollRight: roll && right });
        expect(s.recentTerrainScrape).toBe(false);
      }
      expect(flight.medium).toBe('submerged');
      expect((right ? 1 : -1) * p.pos.x).toBeGreaterThan(7);
    }
  });

  it('can clear Gaia’s shelf or scrape it without jumping across the reef', () => {
    for (const pull of [130, Infinity]) {
      const { p, step, flight, sim } = approach(tier, 4, 0, 990, 'free_flight');
      let splashes = 0, scrape = -1, depth = 0;
      for (let i = 0; i < 1350; i++) {
        const before = vLen(p.vel);
        const s = step({ pitchDown: i < 22, throttleUp: i < 85, pitchUp: i >= pull && i < pull + 75 });
        if (s.recentWaterSplash) splashes++;
        if (s.recentTerrainScrape && scrape < 0) scrape = i;
        depth = Math.max(depth, flight.depthM);
        if (scrape >= 0) {
          const travel = vLen(vSub(p.pos, p.prevPos));
          expect(travel).toBeLessThanOrEqual(before * FIXED_DT + 0.01);
          const clearance = p.pos.y - sim.terrain.heightAt(p.pos.x, p.pos.z);
          expect(clearance).toBeGreaterThanOrEqual(HULL_CLEARANCE - 1e-6);
          if (flight.medium === 'air') break;
          expect(flight.bottomClearanceM).toBeCloseTo(clearance);
        }
        if (i > pull + 320) break;
      }
      expect(depth).toBeGreaterThan(8);
      expect(splashes).toBe(1);
      expect(scrape >= 0).toBe(pull === Infinity);
      expect(flight.medium).toBe('air');
    }
  });

  it('distinguishes a low pass from holding the dive through a seabed strike', () => {
    for (const impact of [false, true]) {
      const { p, step, flight, sim } = approach(tier);
      let warned = false, hits = 0, splash = 0;
      const release = impact ? 95 : tier === 'stardust' ? 48 : 60;
      for (let i = 0; i < 360; i++) {
        const s = step({ pitchDown: i < release, throttleUp: i < 85 });
        if (s.recentTerrainScrape) hits++;
        if (s.recentWaterSplash) splash++;
        if (flight.medium === 'submerged') {
          if (p.aero.terrainProximityWarn && !hits) warned = true;
          expect(p.pos.y - sim.terrain.heightAt(p.pos.x, p.pos.z)).toBeGreaterThanOrEqual(2.8 - 1e-6);
        }
      }
      expect(warned).toBe(true);
      expect(hits > 0).toBe(impact);
      expect(splash).toBe(1);
      expect(p.harmony < 100).toBe(impact);
    }
  });

  it.each([false, true])('measures distinct pilot inputs against a matched glide, wet=%s', wet => {
    const run = (active: boolean) => {
      const { step, p, flight } = approach(tier, wet ? 4 : 140);
      if (wet) for (let i = 0; i < 240; i++) step({ pitchDown: i < 28, throttleUp: i < 85 });
      for (let i = 0; i < 54; i++) step({
        signature: active && tier !== 'stardust',
        yawRight: active && tier === 'velvet_saucer',
        boost: active && tier === 'stardust',
      });
      expect(flight.medium).toBe(wet ? 'submerged' : 'air');
      return p;
    };
    const glide = run(false), active = run(true);
    if (tier === 'sol_drifter') {
      expect(active.vel.z - glide.vel.z).toBeGreaterThan(0.6);
      expect(active.vel.y).toBeGreaterThan(glide.vel.y);
    } else if (tier === 'velvet_saucer') {
      expect(active.vel.x - glide.vel.x).toBeGreaterThan(2);
      expect(active.vel.y).toBeGreaterThan(glide.vel.y);
      if (wet) expect(Math.abs(bodyAxes(active.quat).forward.x)).toBeLessThan(0.05);
    } else {
      expect(active.aero.boostCharge!).toBeLessThan(glide.aero.boostCharge!);
      expect(glide.vel.z - active.vel.z).toBeGreaterThan(2);
    }
  });
});

it('requires continued intent on the return from a Stardust skip', () => {
  for (const held of [true, false]) {
    const { sim, flight, p, step } = approach('stardust');
    flight.chart.qualifications.push('ridge');
    expect(retryApproach(sim, new FlightJudge())).toBe(true);
    let splash = 0;
    for (let i = 0; i < 140; i++) {
      const signals = step({ throttleUp: i >= 18 && i < 103, pitchDown: i >= 24 && (held || i < 48) });
      if (signals.recentWaterSplash) splash++;
      if (i === 27) expect(flight.medium).toBe('air');
      if (i === 48) {
        expect(p.controls.pitch).toBeLessThan(-0.38);
        expect(p.aero.diveHeld).toBe(held);
        expect(flight.medium).toBe(held ? 'entering' : 'air');
      }
    }
    expect(flight.medium).toBe(held ? 'submerged' : 'air');
    expect(splash).toBe(1);
  }
});

it.each([['velvet_saucer', 50], ['stardust', 68]] as const)(
  'requires a fresh command after a low %s breach without repeating the splash', (tier, hold) => {
    const { p, flight, step, surface } = approach(tier, 4, 680, 900);
    let lower = Infinity, clear = false, skipped = false, splashes = 0;
    for (let i = 0; i < 1200 && !skipped; i++) {
      // Level off just as the hull emerges, then let it fall back hands-off.
      if (flight.medium === 'breaching' && p.pos.y >= surface + 2.1) lower = Math.min(lower, i);
      const descending = p.vel.y < 0;
      const s = step({
        throttleUp: i < 85, pitchDown: i < 22 || (i >= lower && i < lower + 20),
        pitchUp: i >= 240 && i < 240 + hold,
      });
      if (s.recentWaterSplash) splashes++;
      expect(s.recentTerrainScrape).toBe(false);
      if (i >= lower && p.pos.y >= surface + HULL_CLEARANCE) clear = true;
      if (clear) {
        expect(flight.medium).toBe('air');
        expect(flight.bottomClearanceM).toBeNull();
        expect(p.pos.y - surface).toBeLessThan(4);
        skipped = descending && p.vel.y >= 2 && !p.aero.diveHeld;
      }
    }
    expect(skipped).toBe(true);
    expect(splashes).toBe(1);
  }
);

it('separates Pelagia’s jet and vent from open ocean and the volcanic island', () => {
  const { sim } = approach('sol_drifter');
  const vent = sim.landmarks.find(l => l.kind === 'volcano_vent')!;
  expect(sim.terrain.sample(vent.pos).overWater).toBe(false);
  expect(waterCurrent('saturnia_spires', vent.pos, 0).y).toBeLessThan(1);
  expect(waterCurrent('saturnia_spires', vec3(80, 28, 100), 0).y).toBeLessThan(1);
  expect(waterCurrent('saturnia_spires', vec3(80, 28, 250), 0).z).toBeGreaterThan(-3);
});

it.each([['velvet_shear', 160, 800], ['free_flight', 0, 990]] as const)(
  'flies the %s channel with local current', (id, x, z) => {
    const { sim, p, step, flight } = approach('sol_drifter', 4, x, z, id);
    for (let i = 0; i < 150; i++) {
      const s = step({ pitchDown: i < 22 });
      expect(s.recentTerrainScrape).toBe(false);
    }
    expect(flight.medium).toBe('submerged');
    expect(sim.terrain.sample(p.pos).waterDepth).toBeGreaterThan(15);
    if (id === 'velvet_shear') expect(p.flowSample.velocity.z).toBeGreaterThan(3);
    else expect(p.flowSample.velocity.x).toBeLessThan(-2);
  }
);

it('keeps an unloaded Stardust approach clear but warns for a later release before the bed strike', () => {
  for (const release of [68, 90]) {
    const { sim, flight, p, step } = approach('stardust', 4, 0, 400, 'twin_mirrors', true, true);
    flight.chart.qualifications.push('ridge');
    const judge = new FlightJudge();
    expect(retryApproach(sim, judge)).toBe(true);
    let first = Infinity, hit = Infinity, lowest = Infinity;
    for (let i = 0; i < 420; i++) {
      const s = step({ throttleUp: i >= 14 && i < 102, pitchDown: i >= 19 && i < release });
      judge.step(p, s);
      if (s.recentTerrainScrape) { hit = i; break; }
      if (flight.medium !== 'submerged') continue;
      lowest = Math.min(lowest, flight.bottomClearanceM!);
      const panel = instruments(s, p);
      if (panel.hazard === 'SEABED') first = Math.min(first, i);
      expect(s.playerTerrainWarn).toBe(panel.near);
    }
    if (release === 68) {
      expect(lowest).toBeGreaterThan(7);
      expect(lowest).toBeLessThan(9);
      expect([first, hit]).toEqual([Infinity, Infinity]);
    } else {
      expect(hit).toBeLessThan(400);
      expect(hit - first).toBeGreaterThan(60);
    }
  }
});
