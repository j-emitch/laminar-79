import { instruments, mediumReport, timedAction } from '../src/cockpit/flightInstruments';
import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { HALF_SWELL_SECONDS, surfApproach } from '../src/sim/surf';
import { surfaceAt } from '../src/sim/swell';
import { bodyAxes } from '../src/sim/math';
import type { CraftTierId } from '../src/sim/types';

function fly(
  tier: CraftTierId, phase: 'crest' | 'trough', dive = false, reaction = Infinity,
  line?: { dx: number; speed: number; face: string; start?: number; manualTap?: number; pull?: [number, number] }
) {
  const enc = region('twin_mirrors');
  const sim = new FluidSimEngine(8034);
  const spawn: CraftSpawnConfig = {
    id: 'p', isPlayer: true, tier, name: 'Pilot', pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
    upgrades: { governorStripped:false, harmonicCapacitor:false, counterRotatingRotor:false, vortexSculptor:false },
  };
  surfApproach(spawn, enc.terrainConfig.waterLevel!);
  if (line) {
    spawn.pos.x += line.dx;
    spawn.vel.z -= line.speed;
  }
  const practiceTick = line?.start ?? (phase === 'crest' ? undefined : Math.round(HALF_SWELL_SECONDS / FIXED_DT));
  sim.initWorld({ ...enc, expedition: true, spawns: [spawn], encounterId: enc.id, practiceTick });
  expect(sim.passage.inbound).toBe(false);
  expect(sim.tickCount).toBe(practiceTick ?? 0);
  const p = sim.getPlayer()!, f = p.flight!;
  const c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.surf = phase;
  const advice: string[] = [];
  let tick = 0, rise = 0, climb = 0, snapshot = '', depth = 0;
  let warning = 0, tap = Infinity, strongest = -Infinity, error = 0;
  for (let i = 1; i <= 320; i++) {
    const { x: lastX, z: lastZ } = p.pos;
    const flapAt = line?.manualTap ?? tap + reaction;
    const signals = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: dive && i >= 105 && i < 160,
      pitchUp: !!line?.pull && i >= line.pull[0] && i <= line.pull[1],
      signature: i >= flapAt && i < flapAt + 30,
    } });
    chorusStep(sim, signals);
    const panel = instruments(signals, p);
    if (sim.tickCount % 4 === 0 && !tick && !dive) {
      const nose = bodyAxes(p.quat).forward;
      const length = Math.hypot(nose.x, nose.z);
      for (let j = 0; j < 24; j++) {
        const d = (j + 1) * 35 / length;
        const x = p.pos.x + nose.x * d, z = p.pos.z + nose.z * d;
        const water = surfaceAt(sim.terrain, x, z, sim.simTime).height;
        const expected = Math.max(water, sim.terrain.heightAt(x, z)) - p.pos.y;
        const actual = p.aero.forwardTerrainProfile![j];
        error = Math.max(error, Math.abs(expected - actual));
        if (j < 5) strongest = Math.max(strongest, actual);
      }
    }
    if (panel.wet) {
      const pressure = Math.round(f.depthM * 9.80665 * p.aero.localG! * 1.025);
      expect(panel.pressure).toBe(pressure);
      expect(mediumReport(panel)).toContain(pressure + ' kPa');
    }
    if (timedAction(panel).includes('TAP SPACE')) tap = Math.min(i, tap);
    if (!tick && panel.near) warning++;
    if (i === 125 && !dive) {
      // Never grant a blanket exception on a shoal, wall, high sink or a solo flight.
      const waterDepth = p.aero.waterDepth, profile = p.aero.forwardTerrainProfile, vy = p.vel.y;
      p.aero.waterDepth = 10;
      expect(instruments(signals, p).near).toBe(true);
      p.aero.waterDepth = waterDepth;
      p.aero.forwardTerrainProfile = [-4, -4, 3, -4, -4];
      expect(instruments(signals, p).near).toBe(true);
      p.aero.forwardTerrainProfile = profile;
      p.vel.y = -14;
      expect(instruments(signals, p).near).toBe(true);
      p.vel.y = vy;
      f.chorus = undefined;
      expect(instruments(signals, p).near).toBe(true);
      f.chorus = c;
    }
    const face = line?.face ?? (phase === 'crest' ? 'RISING' : 'FALLING');
    if (i === 40) expect(c.oceanCue.startsWith(face)).toBe(true);
    if (!tick && !signals.recentWaterSplash) advice.push(c.oceanCue);
    if (signals.recentWaterSplash && !tick) {
      // Measure the change along the actual ground track independently
      // of the forecast's slope and material velocity.
      const before = surfaceAt(sim.terrain, lastX, lastZ, sim.simTime - FIXED_DT);
      const after = surfaceAt(sim.terrain, p.pos.x, p.pos.z, sim.simTime);
      climb = (after.height - before.height) / FIXED_DT;
      tick = i;
      rise = p.vel.y;
      snapshot = c.oceanCue;
    }
    depth = Math.max(depth, f.depthM);
  }
  expect(c.coupled || c.recorder).toBe(false);
  expect(tick).toBeGreaterThan(0);
  expect(error).toBeLessThan(1e-5);
  return { tick, rise, climb, snapshot, cue: c.oceanCue, depth, warning, tap, strongest, advice };
}

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'separates the two practice takes for %s and retains a readable result after exit', tier => {
    const crest = fly(tier, 'crest'), trough = fly(tier, 'trough');
    expect(crest.warning + trough.warning).toBe(0);
    expect(trough.strongest).toBeGreaterThan(2);
    expect(crest.snapshot).toMatch(/^SEA \+3/);
    expect(trough.snapshot).toMatch(/^SEA -2/);
    expect(crest.cue).toBe(crest.snapshot);
    expect(trough.cue).toBe(trough.snapshot);
    expect(crest.rise - trough.rise).toBeGreaterThan(18);
    expect(trough.tick - crest.tick).toBeGreaterThan(60);
    expect(crest.depth + trough.depth).toBe(0);
  });

it('allows early penetration and still reports a dive instead of a skip', () => {
  const flight = fly('stardust', 'crest', true);
  expect(flight.depth).toBeGreaterThan(3);
  expect(flight.snapshot).toContain('GLIDE');
});

it('gives Sol time to catch the crest with a late flap tap and keep the trough clean', () => {
  const normal = fly('sol_drifter', 'crest');
  for (const delay of [24, 36]) {
    const flap = fly('sol_drifter', 'crest', false, delay);
    expect(flap.warning).toBe(0);
    expect(flap.rise).toBeGreaterThan(normal.rise + 1);
    expect(flap.tick - flap.tap).toBeGreaterThan(40);
    expect(Math.abs(flap.tick - normal.tick)).toBeLessThan(5);
  }
  const low = fly('sol_drifter', 'trough', false, 24);
  expect(low.tap).toBe(Infinity);
  expect(low.tick).toBeLessThan(245);
});


it('follows the actual moving face when a line change reverses the flap advice', () => {
  const line = { dx: -21, speed: 6, face: 'RISING' };
  const neutral = fly('sol_drifter', 'trough', false, Infinity, line);
  const strong = fly('sol_drifter', 'trough', false, 30, line);
  const gentle = fly('sol_drifter', 'crest', false, 30, { ...line, face: 'SOFT FACE' });
  expect(strong.tick - strong.tap).toBeGreaterThan(40);
  expect(strong.rise).toBeGreaterThan(neutral.rise + 1);
  expect(gentle.tap).toBe(Infinity);
  expect(gentle.rise).toBeLessThan(8);
});

it('calls out motion along the track even when the higher wave is falling', () => {
  const high = fly('sol_drifter', 'crest', false, 30, { start: 201, dx: 4, speed: 1, face: 'FALLING' });
  expect(high.snapshot).toBe('SEA +4.4M · +1.1M/S');
  expect(high.climb).toBeCloseTo(-1.59, 1);
  expect(new Set(high.advice)).toEqual(new Set(['FALLING · NO FLAPS']));
  expect(high.tap).toBe(Infinity);

  const low = fly('sol_drifter', 'crest', false, Infinity, { start: 201, dx: -17, speed: 3, face: 'RISING' });
  expect(low.snapshot).toBe('SEA -3.5M · +19.1M/S');
  expect(low.climb).toBeCloseTo(11.39, 1);
  expect(low.advice[39]).toBe('RISING +11M/S · WAIT');
  expect(low.tap).toBe(198);
  expect(low.tick - low.tap).toBe(49);
});

it('warns Sol when a flap tap would carry the shoes just past a narrow lip', () => {
  const line = { start: 91, dx: 8, speed: 10, face: 'RISING' };
  const clean = fly('sol_drifter', 'crest', false, 29, line);
  expect(clean.tap).toBe(Infinity);
  expect(clean.advice.filter((cue, i) => cue !== clean.advice[i - 1])).toEqual([
    'FALLING · NO FLAPS', 'RISING +14M/S · WAIT', 'SHORT RISE · NO FLAPS',
  ]);
  expect(clean.advice[93]).toBe('SHORT RISE · NO FLAPS');
  expect(clean.tick).toBe(143);
  expect(clean.rise).toBeGreaterThan(21);

  // Ignore the call and extend the shoes anyway. The controls remain live.
  const late = fly('sol_drifter', 'crest', false, Infinity, { ...line, manualTap: 123 });
  expect(late.tick).toBe(clean.tick + 1);
  expect(late.rise).toBeLessThan(3);
});

it('compares both rebounds when a brief pull puts stock Sol over a rapidly softening rise', () => {
  const line = { dx: 0, speed: 0, face: 'RISING', pull: [50, 63] as [number, number] };
  const clean = fly('sol_drifter', 'crest', false, 29, line);
  expect(clean.advice[116]).toBe('SHORT RISE · NO FLAPS');
  expect(clean.tap).toBe(Infinity);
  expect(clean.tick).toBe(167);
  expect(clean.rise).toBeCloseTo(24.98, 1);
  const late = fly('sol_drifter', 'crest', false, Infinity, { ...line, manualTap: 146 });
  expect(late.tick).toBe(168);
  expect(late.rise).toBeCloseTo(4.87, 1);
});

it('catches a rising face behind a falling one as the sink rate eases', () => {
  const line = { start: 570, dx: 4, speed: -5, face: 'FALLING' };
  const clean = fly('sol_drifter', 'trough', false, Infinity, line);
  const assisted = fly('sol_drifter', 'trough', false, 29, line);
  expect(assisted.tap).toBe(219);
  expect(assisted.tick).toBe(268);
  expect(assisted.rise).toBeGreaterThan(clean.rise + 2);
});

it('protects a short rising face on a slower track as well', () => {
  const line = { start: 195, dx: 0, speed: -5, face: 'FALLING' };
  const clean = fly('sol_drifter', 'crest', false, 29, line);
  expect(clean.advice[214]).toBe('SHORT RISE · NO FLAPS');
  expect(clean.tap).toBe(Infinity);
  expect(clean.rise).toBeGreaterThan(8);
  const late = fly('sol_drifter', 'crest', false, Infinity, { ...line, manualTap: 244 });
  expect(late.rise).toBeLessThan(0);
});

it('keeps one decision through the flap window either side of a displaced triangle edge', () => {
  const line = { dx: -18, speed: 5, face: 'RISING' };
  const low = fly('sol_drifter', 'crest', false, 24, line);
  expect(low.tick).toBe(155);
  expect(low.tap).toBe(Infinity);
  expect(new Set(low.advice.slice(-60))).toEqual(new Set(['FALLING · NO FLAPS']));

  const rising = { ...line, dx: -19 };
  const neutral = fly('sol_drifter', 'crest', false, Infinity, rising);
  for (const delay of [24, 36]) {
    const hop = fly('sol_drifter', 'crest', false, delay, rising);
    expect(hop.tick - hop.tap).toBeGreaterThan(40);
    expect(new Set(hop.advice.slice(hop.tap - 1))).toEqual(new Set(['TAP SPACE · SKIP']));
    expect(hop.rise).toBeGreaterThan(neutral.rise + 1);
  }
});

it.each([24, 30, 36])('holds the skip call when a %i-tick reaction delays contact', delay => {
  const world = region('twin_mirrors'), sim = new FluidSimEngine(814209);
  const spawn: CraftSpawnConfig = {
    id: 'p', tier: 'sol_drifter', isPlayer: true, name: 'Pilot', pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  };
  surfApproach(spawn, world.terrainConfig.waterLevel!);
  spawn.pos.x += 16;
  spawn.vel.z -= 4;
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  sim.tickCount = 145;
  sim.simTime = sim.tickCount * FIXED_DT;
  const p = sim.getPlayer()!, c = p.flight!.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.surf = 'trough';
  let tap = Infinity, contact = 0;
  for (let i = 1; i <= 200; i++) {
    const signals = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', signature: i >= tap && i < tap + 25,
    } });
    chorusStep(sim, signals);
    if (signals.recentWaterSplash) {
      contact = i;
      expect(c.oceanCue).toContain('SEA ');
      break;
    }
    if (c.oceanCue.includes('TAP SPACE')) tap = Math.min(tap, i + delay);
    if (Number.isFinite(tap)) expect(c.oceanCue).toBe('TAP SPACE · SKIP');
  }
  expect(tap).toBe(107 + delay);
  expect(contact).toBeGreaterThan(160);
  expect(contact).toBeLessThan(180);
});
