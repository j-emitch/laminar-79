import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { FlightKeys } from '../src/sim/flightKeys';
import { carryFlight, flightOf } from '../src/sim/flightMastery';
import { bodyAxes, vLen } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';

function calibration(withLead = false) {
  const sim = new FluidSimEngine(1979);
  const encounter = ENCOUNTERS.find(e => e.id === 'calibration')!;
  const player: CraftSpawnConfig = {
    id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter',
    upgrades: createDefaultDossier().upgrades, autoTrim: true,
    pos: encounter.playerSpawnPos, vel: encounter.playerSpawnVel,
  };
  const spawns = [player];
  if (withLead) {
    const { x, y, z } = player.pos;
    spawns.push({ ...player, id: 'lead', isPlayer: false, pos: { x: x + 11, y: y + 5, z: z - 40 } });
  }
  sim.initWorld({ ...encounter, encounterId: encounter.id, spawns });
  return sim;
}

function keys(input: Partial<RawKeyState>): RawKeyState {
  return { ...createEmptyRawKeys(), throttleMode: 'persistent', ...input };
}

describe('stock Sol-Drifter, automatic trim, persistent throttle', () => {
  it('keeps the welcome gates without a free carve', () => {
    const sim = calibration();
    const gates: number[] = [];
    let peak = 0;
    for (let i = 0; i < 960; i++) {
      const sig = sim.step({ player: keys({ rollRight: i >= 420 && i <= 473 }) });
      if (sig.recentHitConfirm) gates.push(i);
      peak = Math.max(peak, sig.playerGLoad);
      expect(flightOf(sim.getPlayer()!).carve).toBe('ready');
    }
    expect(gates).toEqual([407, 937]);
    expect(peak).toBeCloseTo(1.14, 2);
  });

  it('pays ordinary boost for all three taps in one uninterrupted pull', () => {
    const sim = calibration();
    let burned = 0;
    for (let i = 0; i < 155; i++) {
      const boost = [53, 83, 113].some(t => i >= t && i < t + 12);
      const sig = sim.step({ player: keys({ pitchUp: true, rollRight: true, boost }) });
      if (sim.getPlayer()!.aero.boostActive) burned++;
      expect(sig.recentWhipCarve).toBe(false);
      expect(sig.playerMomentumChain).toBe(0);
    }
    expect(burned).toBe(36);
  });

  it('cannot multiply ordinary thrust by splitting the same centered burn into taps', () => {
    function fly(period: number) {
      const sim = calibration();
      const p = sim.getPlayer()!;
      let spent = 0;
      let impulse = 0;
      let burning = 0;
      for (let i = 0; i < 550; i++) {
        // Common run-up, then 120 paid ticks centered on the same instant.
        const phase = (i - 250) % period;
        const pulse = i >= 250 && i < 490 && phase >= period / 4 && phase < 3 * period / 4;
        const before = p.aero.boostCharge!;
        sim.step({ player: keys({ throttleUp: i < 120, boost: (i >= 120 && i < 210) || pulse }) });
        spent += Math.max(0, before - p.aero.boostCharge!);
        impulse += p._propulsion!.boostThrustFraction * FIXED_DT;
        if (p.aero.boostActive) burning++;
      }
      expect(burning).toBe(210);
      expect(p.aero.momentumChain).toBe(0);
      return { spent, impulse, speed: vLen(p.vel), charge: p.aero.boostCharge! };
    }
    const continuous = fly(240);
    expect(continuous.impulse).toBeCloseTo(1.68, 4);
    for (const period of [24, 20, 4]) {
      const taps = fly(period);
      expect(taps.spent).toBeCloseTo(continuous.spent, 8);
      expect(taps.charge).toBeCloseTo(continuous.charge, 8);
      expect(taps.impulse).toBeCloseTo(continuous.impulse, 4);
      expect(taps.speed).toBeCloseTo(continuous.speed, 1);
    }
  });

  it.each([true, false])('distinguishes easing off from a sustained opposite push (push = %s)', push => {
    const sim = calibration();
    const exits: number[] = [];
    for (let i = 0; i < 150; i++) {
      const sig = sim.step({ player: keys({
        pitchUp: i < 77, rollLeft: i < 70, pitchDown: push && i >= 90,
        boost: i >= 137,
      }) });
      if (sig.recentWhipCarve) exits.push(i);
    }
    expect(exits).toEqual(push ? [] : [137]);
    expect(sim.getPlayer()!.aero.boostActive).toBe(true);
  });

  it.each(['rollRight', 'rollLeft'] as const)('waits for the pilot to ease %s before offering or awarding the exit', roll => {
    function fly(rollEnd: number, reapply = false) {
      const sim = calibration();
      const p = sim.getPlayer()!;
      const exits: number[] = [];
      const offers: number[] = [];
      let burns = 0;
      for (let i = 0; i < 147; i++) {
        const sig = sim.step({ player: keys({
          pitchUp: i < 70, [roll]: i < rollEnd || (reapply && i >= 111), boost: i >= 125,
        }) });
        if (p.aero.whipPrimed) offers.push(i);
        if (sig.recentWhipCarve) exits.push(i);
        if (p.aero.boostActive) burns++;
      }
      return { offers, exits, burns };
    }
    expect(fly(147)).toEqual({ offers: [], exits: [], burns: 22 });
    const interrupted = fly(70, true);
    expect(interrupted.offers.length).toBeGreaterThan(0);
    expect(interrupted.exits).toEqual([]);
    const staggered = fly(104);
    expect(staggered.offers[0]).toBeGreaterThan(104);
    expect(staggered.exits).toEqual([125]);
  });

  it('offers only usable ignition ticks while the capacitor recovers from a full burn', () => {
    function fly(ignite: number) {
      const sim = calibration();
      const p = sim.getPlayer()!;
      const offers: number[] = [];
      const exits: number[] = [];
      let cooled = -1;
      let overheated = false;
      let relit = false;
      for (let i = 0; i < 600; i++) {
        const sig = sim.step({ player: keys({
          boost: i < 410 || (i >= ignite && i < ignite + 22),
          pitchUp: i >= 410 && i < 480, rollLeft: i >= 410 && i < 480,
        }) });
        if (p.aero.boostOverheated) overheated = true;
        if (overheated && !p.aero.boostOverheated && cooled < 0) cooled = i;
        if (p.aero.whipPrimed) offers.push(i);
        if (i >= ignite && p.aero.boostActive) relit = true;
        if (sig.recentWhipCarve) exits.push(i);
      }
      return { offers, exits, cooled, relit };
    }
    const coast = fly(Infinity);
    expect(coast.cooled).toBeGreaterThan(527); // The wing unloads before the capacitor cools.
    expect(coast.offers[0]).toBe(coast.cooled);
    const firstBurn = coast.cooled + 1;
    expect(fly(firstBurn).exits).toEqual([firstBurn]);
    expect(fly(firstBurn - 1)).toMatchObject({ offers: [], exits: [], relit: true });
  });

  it('cancels a released turn when a world change preserves the propulsion state', () => {
    const sim = calibration();
    const p = sim.getPlayer()!;
    for (let i = 0; i < 120; i++) {
      sim.step({ player: keys({ pitchUp: i < 72, rollRight: i < 65 }) });
    }
    expect(flightOf(p).carve).toBe('released');
    p.flight = carryFlight(flightOf(p), 'twin_mirrors');
    for (let i = 120; i < 137; i++) {
      const sig = sim.step({ player: keys({ boost: i >= 125 }) });
      expect(p.flight.carve).toBe('ready');
      expect(sig.recentWhipCarve).toBe(false);
    }
    expect(p.aero.boostActive).toBe(true);
  });

  it('exits faster for the same measured capacitor draw than early, held-through and late burns', () => {
    function fly(start: number) {
      const sim = calibration();
      const p = sim.getPlayer()!;
      let spent = 0;
      const exits: number[] = [];
      // One second of Shift before the turn keeps flow harvest equal across all four burns.
      for (let i = -120; i < 255; i++) {
        const before = p.aero.boostCharge!;
        const sig = sim.step({ player: keys({
          throttleUp: i < 0, pitchUp: i >= 0 && i < 72, rollRight: i >= 0 && i < 65,
          boost: i >= start && i < start + 48,
        }) });
        spent += Math.max(0, before - p.aero.boostCharge!);
        if (sig.recentWhipCarve) exits.push(i);
      }
      return { exits, spent, speed: vLen(p.vel) };
    }
    const timed = fly(125);
    expect(timed.exits).toEqual([125]);
    expect(timed.spent).toBeGreaterThan(0.1);
    for (const start of [60, 90, 175]) {
      const miss = fly(start);
      expect(miss.spent).toBeCloseTo(timed.spent, 8);
      expect(miss.exits).toEqual([]);
      expect(timed.speed).toBeGreaterThan(miss.speed + 1);
    }
  });

  it('flies the same alternating triple at 30/60/120 fps through a real wingtip wake and shear, then recovers', () => {
    function fly(fps: number) {
      const sim = calibration(true);
      const p = sim.getPlayer()!;
      const input = new FlightKeys();
      // Press slightly inside a step. A frame-wide snapshot would move edges by up to three ticks.
      const changes = [
        ['KeyS', 0, 69], ['KeyD', 0, 58], ['KeyN', 125, 137],
        ['KeyA', 165, 270], ['KeyS', 210, 270], ['KeyN', 330, 342],
        ['KeyD', 365, 470], ['KeyS', 416, 474], ['KeyN', 535, 547],
        ['KeyW', 565, 618], ['KeyW', 650, 702], ['KeyT', 802, 802.3],
      ] as const;
      const events = changes.flatMap(([code, start, end]) => [
        { code, down: true, ms: (start + 0.2) * FIXED_DT * 1000 },
        { code, down: false, ms: (end + 0.2) * FIXED_DT * 1000 },
      ]).sort((a, b) => a.ms - b.ms);
      const phases: string[] = [];
      const exits: number[] = [];
      const banks: number[] = [];
      let upwash = 0;
      let bank = 0;
      let previousMs = 0;
      let accumulator = 0;
      for (let frame = 1; frame <= fps * 7.2; frame++) {
        const now = frame * 1000 / fps;
        while (events.length && events[0].ms <= now) {
          const event = events.shift()!;
          input.enqueue(event.code, event.down, event.ms);
        }
        accumulator += (now - previousMs) / 1000;
        previousMs = now;
        while (accumulator + 1e-9 >= FIXED_DT) {
          const player = input.sample(now - (accumulator - FIXED_DT) * 1000);
          const tick = sim.tickCount;
          const sig = sim.step({ player, lead: keys({ pitchUp: tick < 85 }) });
          const phase = flightOf(p).carve;
          if (phase !== phases.at(-1)) phases.push(phase);
          const axes = bodyAxes(p.quat);
          bank = Math.atan2(-axes.right.y, axes.up.y);
          if (sig.recentWhipCarve) {
            exits.push(tick);
            banks.push(Math.sign(bank));
          }
          if (p.flowSample.wakeOwnerId === 'lead') upwash = Math.max(upwash, p.flowSample.wakeUpwash);
          expect(sig.playerGlocActive || sig.playerStalled || sig.recentTerrainScrape).toBe(false);
          accumulator = Math.max(0, accumulator - FIXED_DT);
        }
      }
      expect(sim.tickCount).toBe(864);
      expect(sim.inputLog.filter(e => e.keys.trimUp).map(e => e.tick)).toEqual([803]);
      expect(phases).toEqual(['ready', ...Array(3).fill(['loaded', 'released', 'exit', 'ready']).flat()]);
      expect(exits).toEqual([125, 330, 535]);
      expect(banks).toEqual([1, -1, 1]);
      expect(upwash).toBeGreaterThan(1);
      expect(sim.encounter.soarCrossingsCompleted).toBeGreaterThan(0);
      expect(p.aero.momentumChain).toBe(3);
      expect(Math.abs(bank)).toBeLessThan(0.08);
      expect(Math.abs(p.vel.y)).toBeLessThan(5);
      expect(Math.abs(p.aero.gLoad - 1)).toBeLessThan(0.2);
      return { log: sim.inputLog, pos: p.pos, velocity: p.vel, orientation: p.quat, charge: p.aero.boostCharge };
    }
    const reference = fly(120);
    expect(fly(30)).toEqual(reference);
    expect(fly(60)).toEqual(reference);
  });
});
