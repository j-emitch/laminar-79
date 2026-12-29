import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, GRAVITY } from '../src/sim/engine';
import { kinetic } from '../src/sim/flightEnergy';
import { createFlight, flightOf, QUALIFICATIONS, qualifyFlight } from '../src/sim/flightMastery';
import { stepInertialSupport } from '../src/sim/inertialSupport';
import { bodyAxes, qFromAxisAngle, quatIdentity, vDot, vec3, vLerp, vSub, type Vec3 } from '../src/sim/math';
import { REGION_RADIUS, SPACE_ALTITUDE } from '../src/sim/passage';
import type { AircraftState, CraftTierId, RawKeyState } from '../src/sim/types';

const stock = ['sol_drifter', 'velvet_saucer', 'stardust'] as const;
const pelagia = ENCOUNTERS.find(world => world.id === 'twin_mirrors')!;
const surface = pelagia.terrainConfig.waterLevel!;

function sortie(tier: CraftTierId, pos: Vec3, vel: Vec3, quat = quatIdentity()) {
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...pelagia, encounterId: pelagia.id, expedition: true,
    spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier, pos, vel, quat,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    }],
  });
  const player = sim.getPlayer()!;
  const step = (inputs: Partial<RawKeyState> = {}) =>
    sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...inputs } });
  return { sim, player, flight: flightOf(player), step };
}

function audit(player: AircraftState, before: Vec3) {
  const b = player.aero.energyBudget!;
  const sum = b.gravity + b.thrust + b.wind + b.aerodynamics + b.moonAssist + b.oberthAssist + b.constraints;
  expect(sum).toBeCloseTo(kinetic(player.vel) - kinetic(before), 8);
  expect(b.kineticDelta).toBeCloseTo(sum, 8);
  return b;
}

describe.each(stock)('%s mechanical work and seat exposure', tier => {
  it('records the entire water skip but spreads the contact load across the seat', () => {
    const pos = vec3(0, surface + 1.4, 400);
    const vel = vec3(0, -12, -80);
    const { sim, player, flight, step } = sortie(tier, pos, vel);
    expect(player.aero.waterDepth).toBeCloseTo(sim.terrain.sample(pos).waterDepth);
    const signals = step();
    expect(signals.recentWaterSplash).toBe(true);
    expect(player.aero.diveHeld).toBe(false);
    expect(player.aero.waterDepth).toBeCloseTo(sim.terrain.sample(player.pos).waterDepth);
    expect(flight.medium).toBe('air');
    expect(audit(player, vel).constraints).toBeLessThan(-100);
    const up = bodyAxes(player.quat).up;
    const measured = vDot(vSub(player.vel, vel), up) / FIXED_DT - vDot(sim.gravity.sample(pos).accel, up);
    expect(flight.hullG).toBeCloseTo(measured / GRAVITY, 8);
    expect(flight.hullG).toBeGreaterThan(150);
    expect(flight.pilotG).toBeLessThan(16);
    for (let i = 0; i < 120; i++) {
      expect(step().playerGlocActive).toBe(false);
      if (i === 0) expect(flight.pilotG - flight.hullG).toBeGreaterThan(5);
    }
    expect(Math.abs(flight.pilotG - flight.hullG)).toBeLessThan(0.05);
  });

  it('keeps the hard regional stop in constraint work without instantaneous blackout', () => {
    const vel = vec3(24, 0, -60);
    const bank = qFromAxisAngle(vec3(0, 0, 1), Math.PI / 2);
    const { player, flight, step } = sortie(tier, vec3(REGION_RADIUS - 0.05, 460, 0), vel, bank);
    step();
    expect(Math.hypot(player.pos.x, player.pos.z)).toBeCloseTo(REGION_RADIUS, 8);
    expect(audit(player, vel).constraints).toBeLessThan(-200);
    expect(flight.hullG).toBeGreaterThan(250);
    expect(Math.abs(flight.pilotG)).toBeLessThan(16);
    for (let i = 0; i < 120; i++) expect(step().playerGlocActive).toBe(false);
  });

  it.each([0, 0.8])('attributes all vacuum jet work to thrust at throttle %s', throttle => {
    const vel = vec3(8, 6, -85);
    const { player, step } = sortie(tier, vec3(0, SPACE_ALTITUDE + 100, 0), vel);
    player.controls.throttle = player.controls.throttleLever = throttle;
    for (let i = 0; i < 18; i++) {
      const before = { ...player.vel };
      step({ yawRight: true, signature: throttle > 0 });
      const b = audit(player, before);
      expect(b.aerodynamics).toBeCloseTo(0, 10);
      expect(b.wind).toBeCloseTo(0, 10);
      if (throttle === 0) expect(b.thrust).toBeCloseTo(0, 10);
      else expect(b.thrust).toBeGreaterThan(0);
    }
    if (throttle === 0) {
      const before = { ...player.vel };
      step({ yawRight: true, signature: true });
      const b = audit(player, before);
      expect(b.aerodynamics).toBeCloseTo(0, 10);
      expect(b.wind).toBeCloseTo(0, 10);
      expect(b.thrust).toBeGreaterThan(0);
    }
  });

  it('isolates submerged thrust from drag and buoyancy against an unpowered twin', () => {
    const approach = () => {
      const result = sortie(tier, vec3(0, surface + 4, 400), vec3(0, -9, -74),
        qFromAxisAngle(vec3(1, 0, 0), -0.1));
      for (let i = 0; i < 140; i++) result.step({
        pitchDown: i < 28, throttleUp: i < 85, yawRight: i >= 120, signature: i >= 120,
      });
      expect(result.flight.medium).toBe('submerged');
      expect(result.flight.depthM).toBeGreaterThan(4);
      return result;
    };
    const coast = approach(), burn = approach();
    const before = { ...burn.player.vel };
    coast.player.controls.throttle = coast.player.controls.throttleLever = 0;
    burn.player.controls.throttle = burn.player.controls.throttleLever = 0.8;
    coast.step({ yawRight: true, signature: true });
    burn.step({ yawRight: true, signature: true });
    const added = vSub(burn.player.vel, coast.player.vel);
    expect(audit(coast.player, before).thrust).toBeCloseTo(0, 10);
    const powered = audit(burn.player, before);
    expect(powered.thrust).toBeGreaterThan(0);
    expect(powered.thrust).toBeCloseTo(vDot(added, vLerp(before, burn.player.vel, 0.5)), 8);
  });
});

it('bounds the ceiling return independently of jet thrust on an inverted climb', () => {
  const vel = vec3(0, 130, -10);
  const inverted = qFromAxisAngle(vec3(0, 0, 1), Math.PI);
  const { player, flight, step } = sortie('stardust', vec3(0, 3400, 0), vel, inverted);
  player.controls.throttle = player.controls.throttleLever = 0;
  step();
  const work = audit(player, vel);
  expect(work.thrust).toBeCloseTo(0, 10);
  expect(work.constraints).toBeLessThan(0);
  expect(flight.hullG).toBeCloseTo(30 / GRAVITY, 6);
  expect(flight.pilotG).toBe(flight.hullG);
});

it.each([60, 120, 240])('conserves the signed contact impulse across rebounds at %i Hz', hz => {
  const flight = createFlight();
  let delivered = 0;
  for (let i = 0; i < 5 * hz; i++) {
    // Two opposed hits before the suspension settles, then a smaller skip.
    const hit = i === 0 ? 90 : i === hz / 10 ? -115 : i === hz / 2 ? 12 : 0;
    const contactG = hit * hz / GRAVITY;
    stepInertialSupport(flight, contactG, 1 / hz, contactG);
    delivered += flight.pilotG * GRAVITY / hz;
  }
  expect(flight.seatShockG).toBe(0);
  expect(delivered).toBeCloseTo(90 - 115 + 12, 4);
});

it('transmits a sustained contact load after the initial suspension travel', () => {
  const flight = createFlight();
  for (let i = 0; i < 240; i++) stepInertialSupport(flight, 18, FIXED_DT, 18);
  expect(flight.pilotG).toBeCloseTo(18, 2);
  expect(flight.reserve).toBe(0);
});

it('charges a hard flown Pelagia skip and its rebounds even at the highest rating', () => {
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...pelagia, encounterId: pelagia.id, expedition: true,
    spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'stardust', autoTrim: true,
      pos: pelagia.playerSpawnPos, vel: pelagia.playerSpawnVel,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    }],
  });
  const player = sim.getPlayer()!;
  const flight = flightOf(player);
  for (const line of QUALIFICATIONS) qualifyFlight(flight.chart, line);
  let firstSeat = 0, contacts = 0, minReserve = 1, minPerfusion = 1;
  for (let i = 0; i < 850; i++) {
    const before = { ...player.vel };
    const s = sim.step({ player: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', throttleUp: true, boost: true,
      pitchDown: i >= 100 && i < 145,
    } });
    if (player.aero.energyBudget!.constraints !== 0) contacts++;
    if (s.recentWaterSplash && !firstSeat) {
      expect(before.y).toBeLessThan(-100);
      expect(audit(player, before).constraints).toBeLessThan(0);
      expect(flight.hullG).toBeGreaterThan(1000);
      firstSeat = flight.pilotG;
    }
    minReserve = Math.min(minReserve, flight.reserve);
    minPerfusion = Math.min(minPerfusion, s.playerCerebralPerfusion!);
  }
  expect(contacts).toBeGreaterThan(30);
  expect(firstSeat).toBeGreaterThan(15);
  expect(firstSeat).toBeLessThan(60);
  expect(minReserve).toBeLessThan(0.8);
  expect(minPerfusion).toBeLessThan(0.5);
});
