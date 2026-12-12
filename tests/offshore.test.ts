import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { VENT } from '../src/sim/depths';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { vec3 } from '../src/sim/math';
import { recorderApproach } from '../src/sim/recorder';

it.each([150, 180])('keeps wave heave in the hull flow without mistaking an offshore pull at x=%i for the 12 g vent', x => {
  const sim = new FluidSimEngine(1979), world = region('twin_mirrors');
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
    pos: vec3(x, 53, 850), vel: vec3(0, -6, -64),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!, f = p.flight!, judge = new FlightJudge();
  f.chart.qualifications.push('ridge');
  let range = Infinity, heave = 0, climbed = false;
  for (let i = 1; i <= 1000; i++) {
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: i >= 96 && i < 152,
      throttleUp: i >= 96 && i < 180, pitchUp: i >= 420 && i < 545,
    } });
    judge.step(p, s);
    if (f.medium === 'submerged' && f.depthM >= 4) {
      expect(p.flowSample.thermalUpdraft).toBe(0);
      heave = Math.max(heave, p.flowSample.velocity.y);
      range = Math.min(range, Math.hypot(p.pos.x - VENT.x, p.pos.z - VENT.z));
    }
    if (f.medium === 'breaching') climbed = true;
    expect(f.cue).not.toEqual('PULL UP AT VENT');
  }
  expect(climbed).toBe(true);
  expect(range).toBeGreaterThan(450);
  // The former false qualification sits on a softer shoulder at
  // 0.57 g. The next strong heave is now 30 m to starboard.
  if (x === 150) expect(heave).toBeCloseTo(.867, 3);
  else expect(heave).toBeGreaterThan(1.2);
  expect(f.chart.qualifications).toEqual(['ridge']);
});

it.each([0, 56])('requires real lift on the solo pull inside the approach circle at x=%i', x => {
  const sim = new FluidSimEngine(1979), world = region('twin_mirrors');
  const spawn = {
    id: 'p', name: 'Pilot', isPlayer: true, tier: 'sol_drifter' as const, pos: vec3(), vel: vec3(),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!);
  spawn.pos.x = x;
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  const p = sim.getPlayer()!, f = p.flight!, judge = new FlightJudge();
  f.chart.qualifications.push('ridge');
  let range = Infinity, plume = 0, climbed = false;
  const cues = new Set<string>();
  const pull = x ? 643 : 515;
  for (let i = 0; i < 1250; i++) {
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: i >= 18 && i < 65,
      throttleUp: i >= 18 && i < 101, pitchUp: i >= pull && i < pull + 100,
    } });
    judge.step(p, s);
    cues.add(f.cue);
    if (f.medium === 'submerged') {
      plume = Math.max(plume, f.ventMps ?? 0);
      range = Math.min(range, Math.hypot(p.pos.x - VENT.x, p.pos.z - VENT.z));
    }
    if (f.medium === 'breaching') climbed = true;
  }
  expect(range).toBeLessThan(70);
  expect(climbed).toBe(true);
  expect(plume > 1).toBe(!x);
  expect(cues.has('PULL UP AT VENT')).toBe(!x);
  if (x) expect(cues).toContain('VENT LEFT');
  expect(cues.has('RISE THROUGH SWELL')).toBe(!x);
  expect(f.chart.qualifications.includes('breach')).toBe(!x);
});

it.each([
  ['sol_drifter', 490, 562],
  ['velvet_saucer', 482, 548],
  ['stardust', 470, 535],
] as const)('keeps %s solo pull timing without calling an unsupported rise beside the vent', (tier, first, rise) => {
  for (const offset of [0, 56]) {
    const sim = new FluidSimEngine(682341), world = region('twin_mirrors');
    const spawn = {
      id: 'p', name: 'Pilot', isPlayer: true, tier, pos: vec3(), vel: vec3(),
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    };
    recorderApproach(spawn, world.terrainConfig.waterLevel!);
    spawn.pos.x = offset;
    sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
    const p = sim.getPlayer()!, f = p.flight!, judge = new FlightJudge();
    f.chart.qualifications.push('ridge');
    let pull = Infinity, call = Infinity, correct = false, lifted = false;
    for (let i = 0; i < 1240; i++) {
      const s = sim.step({ p: {
        ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: i >= 20 && i < 69,
        throttleUp: i >= 20 && i < 102, pitchUp: i >= pull && i < pull + 81,
      } });
      judge.step(p, s);
      if (offset ? p.pos.z < 157 : f.cue === 'PULL UP AT VENT') pull = Math.min(pull, i + 33);
      if (f.cue === 'RISE THROUGH SWELL') call = Math.min(call, i);
      if (f.cue === 'VENT LEFT' && p.vel.y > 1 && i > pull) correct = true;
      if ((f.ventMps ?? 0) > 0) lifted = true;
    }
    expect(lifted).toBe(!offset);
    expect(correct).toBe(!!offset);
    if (!offset) expect(pull).toBe(first + 33);
    expect(call).toBe(offset ? Infinity : rise);
    expect(f.chart.qualifications.includes('breach')).toBe(!offset);
  }
});

it.each([[50, 14], [42, 4]])('cannot carry an aborted solo climb to a new pull at z=%i', (z, end) => {
  const sim = new FluidSimEngine(8034), world = region('twin_mirrors');
  const spawn = {
    id: 'p', name: 'Pilot', isPlayer: true, tier: 'stardust' as const, pos: vec3(), vel: vec3(),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!);
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  const p = sim.getPlayer()!, f = p.flight!, judge = new FlightJudge();
  f.chart.qualifications.push('ridge');
  let pull = Infinity, support = 0, descending = 0, second = 0, breach = 0;
  for (let i = 0; i < 1350; i++) {
    if (p.pos.z < 133) pull = Math.min(i, pull);
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', throttleUp: i >= 18 && i < 106,
      pitchDown: (i >= 18 && i < 48) || (i >= 586 && i < 626),
      pitchUp: (i >= pull && i < pull + 9) || (p.pos.z < z && p.pos.z > end),
    } });
    judge.step(p, s);
    if (f.medium === 'submerged') {
      if ((f.ventMps ?? 0) > 1 && p.vel.y > 0) {
        if (descending) second++;
        else support++;
      }
      if (support && p.vel.y < 0) descending++;
    }
    if (!breach && f.medium === 'breaching') breach = Math.hypot(p.pos.x - VENT.x, p.pos.z - VENT.z);
  }
  expect(support).toBeGreaterThan(100);
  expect(descending).toBeGreaterThan(80);
  expect(second).toBe(0);
  expect(breach).toBeGreaterThan(100);
  expect(f.chart.qualifications).toEqual(['ridge']);
});
