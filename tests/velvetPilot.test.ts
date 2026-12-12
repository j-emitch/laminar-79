import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { CHORUS, ChorusFlight, chorusInputs, chorusStep, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { type CraftSpawnConfig, FluidSimEngine } from '../src/sim/engine';
import type { FlightWorld } from '../src/sim/flightMastery';
import { kinetic } from '../src/sim/flightEnergy';
import { bodyAxes, vLen, vSub } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';
import { calypsoApproach, saharaApproach } from '../src/sim/velvetPilot';

function spawn(world: FlightWorld, speed?: number) {
  const p: CraftSpawnConfig = {
    id: 'player', name: 'Operator', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  if (world === 'velvet_shear') calypsoApproach(p);
  else saharaApproach(p);
  if (speed !== undefined) p.vel.z = -speed;
  return p;
}

const trim: RawKeyState = { ...createEmptyRawKeys(), throttleMode: 'persistent' };

/** Move only the leader. Use identical follower position, trim and persistent
 * neutral commands, including the flight without any other aircraft. */
function matched(offset: number | null, speed: number) {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  const p = spawn('grand_harmonic', speed);
  const wing = wingSpawn(p, 'grand_harmonic');
  wing.pos.x = p.pos.x;
  p.pos.x -= offset ?? 0;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: offset === null ? [wing] : [p, wing] });
  if (offset !== null) sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
  const w = sim.aircraft.find(a => a.id === CHORUS)!;
  const initial = kinetic(w.vel);
  let gravity = 0, thrust = 0, assist = 0, wake = 0, hazard = 0;
  for (let i = 0; i < 360; i++) {
    sim.step({ player: trim, [CHORUS]: trim });
    const e = w.aero.energyBudget!;
    gravity += e.gravity;
    thrust += e.thrust;
    wake += e.wakeWork;
    hazard = Math.max(hazard, w.flowSample.wakeCoreHazard);
    assist += Math.abs(e.constraints) + Math.abs(e.moonAssist) + Math.abs(e.oberthAssist);
  }
  expect(assist).toBe(0);
  const energy = kinetic(w.vel) - initial - gravity;
  return { energy, unpowered: energy - thrust, wake, hazard };
}

it.each([74, 79])('transfers signed energy on both sides of the trailing pair at %i m/s', speed => {
  const solo = matched(null, speed);
  const downwash = matched(0, speed);
  expect(solo.wake).toBe(0);
  expect(downwash.wake).toBeLessThan(-10);
  expect(matched(5, speed).hazard).toBeGreaterThan(0.1);
  for (const x of [-10, 10]) {
    const side = matched(x, speed);
    expect(side.wake).toBeGreaterThan(3);
    expect(side.hazard).toBe(0);
    expect(side.energy).toBeGreaterThan(solo.energy + 3);
    expect(side.unpowered).toBeGreaterThan(solo.unpowered + 2);
    expect(side.unpowered).toBeGreaterThan(downwash.unpowered + 10);
  }
});

function fly(world: FlightWorld, ticks: number, roll: (i: number) => number) {
  const sim = new FluidSimEngine(1979);
  const p = spawn(world);
  const enc = region(world);
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, wingSpawn(p, world)] });
  const [lead, wing] = sim.aircraft;
  const c = lead.flight!.chorus = new ChorusFlight('practice', world);
  let minRange = Infinity, maxStep = 0, left = 0, right = 0, peak = 0, power = 0;
  for (let i = 0; i < ticks; i++) {
    const inputs: Record<string, RawKeyState> = {
      player: { ...trim, rollRight: roll(i) > 0, rollLeft: roll(i) < 0, resonanceLock: true },
    };
    chorusInputs(sim, inputs);
    const before = { ...wing.pos };
    chorusStep(sim, sim.step(inputs));
    minRange = Math.min(minRange, c.range);
    maxStep = Math.max(maxStep, vLen(vSub(wing.pos, before)));
    peak = Math.max(peak, c.wakePower);
    power = Math.max(power, wing.controls.throttle);
    if (c.sharedLift) {
      const bank = bodyAxes(wing.quat).right.y;
      left = Math.min(left, bank);
      right = Math.max(right, bank);
    }
  }
  expect(sim.getEnemies()).toEqual([]);
  expect(lead.lockedTargetId).toBeFalsy();
  expect(maxStep).toBeLessThan(1.2);
  expect(power).toBeLessThan(0.83);
  return { c, minRange, peak, left, right };
}

it('lets the leader close the last span, rewards real lift with a physical rock and resists passive completion', () => {
  const wide = fly('grand_harmonic', 720, () => 0);
  const pass = fly('grand_harmonic', 720, i => i < 45 ? 1 : 0);
  expect(wide.c.sharedLift).toBe(false);
  expect(pass.c.sharedLift).toBe(true);
  expect(pass.peak).toBeGreaterThan(wide.peak * 2);
  expect(pass.left).toBeLessThan(-0.15);
  expect(pass.right).toBeGreaterThan(0.03);
  expect(pass.minRange).toBeGreaterThan(20);
  expect(pass.c.answered).toBe(false);
});

it('recognizes a real Calypso lead exchange only after flying the response', () => {
  const taps = fly('velvet_shear', 300, i => i === 0 || i === 2 ? -1 : i === 1 ? 1 : 0);
  expect(taps.c.answered || taps.c.leading || taps.c.exchanged).toBe(false);
  const signal = (i: number) => i < 25 ? -1 : i < 75 ? 1 : i < 100 ? -1 : 0;
  const reply = fly('velvet_shear', 360, signal);
  expect(reply.c.answered && reply.c.leading).toBe(true);
  expect(reply.c.exchanged).toBe(false);
  const pass = fly('velvet_shear', 1680, signal);
  expect(pass.c.exchanged).toBe(true);
  expect(pass.c.ahead).toBeGreaterThan(16);
  expect(pass.minRange).toBeGreaterThan(14);
});
