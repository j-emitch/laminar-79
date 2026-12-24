import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { CHORUS, ChorusFlight, chorusInputs, chorusStep, measureFormation, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { qFromAxisAngle, vec3 } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';

function flight() {
  const sim = new FluidSimEngine(1979);
  const world = 'grand_harmonic';
  const enc = region(world);
  const p: CraftSpawnConfig = {
    id: 'player', isPlayer: true, name: 'Pilot', tier: 'sol_drifter', autoTrim: true,
    pos: vec3(340, 220, 2220), vel: vec3(0, 0, -74),
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  };
  const companion = wingSpawn(p, world);
  sim.initWorld({ ...enc, encounterId: world, expedition: true, spawns: [p, companion] });
  const player = sim.getPlayer()!;
  const c = flightOf(player).chorus = new ChorusFlight('practice', world);
  const wing = sim.aircraft.find(a => a.id === CHORUS)!;
  return { sim, player, wing, c };
}

it('tracks the other pilot in body coordinates and clears a lost contact', () => {
  const { player, wing, c } = flight();
  player.quat = qFromAxisAngle(vec3(0, 1, 0), Math.PI / 2);
  player.pos = vec3();
  wing.pos = vec3(-4, 0, -3);
  wing.vel = vec3(4, 0, -71);
  measureFormation(c, player, wing);
  expect(c.closing).toBeCloseTo(5);
  expect(c.right).toBeCloseTo(3);
  expect(c.ahead).toBeCloseTo(4);
  expect(c.relativeSpeed).toBe(5);
  measureFormation(c, player);
  expect(c).toMatchObject({ range: Infinity, relativeSpeed: Infinity, closing: 0, right: 0, ahead: 0 });
});

it('keeps a conscious wingmate in the flight model and out of rival scoring', () => {
  const { sim, player, wing, c } = flight();
  expect(sim.getEnemies()).toEqual([]);
  const harmony = wing.harmony;
  const z = wing.pos.z;
  for (let i = 0; i < 240; i++) {
    const inputs: Record<string, RawKeyState> = {
      player: { ...createEmptyRawKeys(), resonanceLock: true, throttleMode: 'persistent' },
    };
    chorusInputs(sim, inputs);
    expect(inputs[CHORUS]).toBeDefined();
    const signals = sim.step(inputs);
    chorusStep(sim, signals);
    expect(player.lockedTargetId).not.toBe(CHORUS);
  }
  expect(c.range).toBeLessThan(100);
  expect(wing.pos.z).toBeLessThan(z - 100);
  expect(wing.harmony).toBe(harmony);
  expect(sim.encounter.phase).toBe('active');
  expect(wing._physiology).not.toBe(player._physiology);
  expect(wing._propulsion).not.toBe(player._propulsion);
  expect(flightOf(player).chart.qualifications).toEqual([]);
});
