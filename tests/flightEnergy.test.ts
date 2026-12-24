import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { forceWork, type FlightEnergy } from '../src/sim/flightEnergy';
import { BladeElementAero, blendWaterWrench, evaluateAirfoilPolar } from '../src/sim/aero';
import { vectorInSpace } from '../src/sim/passage';
import { quatIdentity, vDot, vLen, vLerp, vSub, vec3 } from '../src/sim/math';
import type { AircraftState, CraftTierId } from '../src/sim/types';

const cal = ENCOUNTERS.find(world => world.id === 'calibration')!;
const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const };

function lab(tier: CraftTierId, pos = vec3(0, 400, 0), orbitSpeed?: number, shear = false) {
  const sim = new FluidSimEngine(1979);
  const moon = {
    ...cal.planetarySystem.orbitingBodies[0],
    orbitCenter: vec3(0, 360, 350), orbitRadius: 400, orbitSpeed: orbitSpeed ?? 0,
    orbitPhase: -Math.PI / 2, orbitTilt: 0,
  };
  sim.initWorld({
    encounterId: 'work', title: '', subtitle: '', bpm: 120, thermals: [],
    shearLayers: shear ? cal.shearLayers : [],
    planetarySystem: { ...cal.planetarySystem, orbitingBodies: orbitSpeed === undefined ? [] : [moon] },
    spawns: [{
      id: 'player', isPlayer: true, name: 'Pilot', tier, autoTrim: true, pos, vel: vec3(0, 0, -86),
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    }],
  });
  const p = sim.getPlayer()!;
  p.controls.throttle = p.controls.throttleLever = 0;
  return sim;
}

function mechanical(p: AircraftState) {
  const { planetRadiusMeters: r, surfaceGravity: g } = cal.planetarySystem;
  return 0.5 * vDot(p.vel, p.vel) + g * r * p.pos.y / (r + p.pos.y);
}

function fly(sim: FluidSimEngine, seconds: number, hz: number, boost = false) {
  const p = sim.getPlayer()!;
  const start = mechanical(p);
  const work: FlightEnergy = {
    kineticDelta: 0, gravity: 0, wind: 0, aerodynamics: 0, thrust: 0, moonAssist: 0, oberthAssist: 0, constraints: 0,
  };
  let maxError = 0;
  for (let i = 0; i < seconds * hz; i++) {
    const initial = vDot(p.vel, p.vel) / 2;
    sim.step({ player: { ...keys, throttleUp: boost, boost } }, 1 / hz);
    const b = p.aero.energyBudget!;
    const measured = vDot(p.vel, p.vel) / 2 - initial;
    const sum = b.gravity + b.wind + b.aerodynamics + b.thrust + b.moonAssist + b.oberthAssist + b.constraints;
    maxError = Math.max(maxError, Math.abs(measured - sum), Math.abs(measured - b.kineticDelta));
    for (const channel of Object.keys(work) as (keyof FlightEnergy)[]) work[channel] += b[channel];
  }
  expect(maxError).toBeLessThan(1e-8);
  expect(work.constraints).toBe(0);
  return { work, speed: vLen(p.vel), delta: mechanical(p) - start };
}

describe('Fixed-step translational work in J/kg', () => {
  it('converges against independent planetary potential in an idle glide', () => {
    const errors = [60, 120, 240].map(hz => {
      const { work, delta } = fly(lab('sol_drifter'), 4, hz);
      expect(work.thrust).toBe(0);
      expect(work.moonAssist).toBe(0);
      expect(work.oberthAssist).toBe(0);
      expect(work.aerodynamics).toBeLessThan(-500);
      expect(delta).toBeLessThan(0);
      return Math.abs(delta - work.aerodynamics - work.wind);
    });
    expect(errors[1]).toBeLessThan(0.06);
    expect(errors[1]).toBeLessThan(errors[0] * 0.55);
    expect(errors[2]).toBeLessThan(errors[1] * 0.55);
  });

  it('accounts for work from moving air separately from dissipative drag', () => {
    const { work } = fly(lab('sol_drifter', vec3(0, 400, 0), undefined, true), 4, 120);
    expect(work.wind).toBeGreaterThan(200);
    expect(work.aerodynamics).toBeLessThan(-work.wind);
    expect(work.thrust).toBe(0);
  });

  it('separates gravity from signed moon assists and the powered periapsis bonus', () => {
    // At 0.75 s the moon travels through x ≈ 42 m. Mirror the two passes about that point.
    const pass = (x: number, orbitSpeed = 0.14, boost = false) =>
      fly(lab('sol_drifter', vec3(x, 360, 20), orbitSpeed), 1.25, 120, boost);
    const behind = pass(-66);
    const ahead = pass(150);
    const fixed = pass(-108, 0);
    const burn = pass(-66, 0.14, true);
    expect(behind.speed).toBeGreaterThan(ahead.speed + 2.5);
    expect(behind.work.moonAssist).toBeGreaterThan(90);
    expect(ahead.work.moonAssist).toBeLessThan(-20);
    expect(fixed.work.gravity).toBeGreaterThan(100);
    expect(fixed.work.moonAssist).toBe(0);
    expect(behind.work.oberthAssist).toBe(0);
    expect(behind.work.thrust).toBe(0);
    expect(burn.work.thrust).toBeGreaterThan(1000);
    expect(burn.work.oberthAssist).toBeGreaterThan(100);
  });

  it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
    'resolves %s boost work against the actual added impulse on the same airframe', tier => {
      const coast = lab(tier);
      const burn = lab(tier);
      const powered = burn.getPlayer()!;
      const before = { ...powered.vel };
      // Boost alone adds axial thrust without changing the saucer's circulation.
      coast.step({ player: { ...keys, toggleAntiIce: true } }, FIXED_DT);
      burn.step({ player: { ...keys, toggleAntiIce: true, boost: true } }, FIXED_DT);
      const idle = coast.getPlayer()!;
      const added = vSub(powered.vel, idle.vel);
      expect(idle.aero.energyBudget!.thrust).toBe(0);
      expect(powered.aero.energyBudget!.thrust).toBeGreaterThan(0);
      expect(powered.aero.energyBudget!.thrust).toBeCloseTo(vDot(added, vLerp(before, powered.vel, 0.5)), 8);
      const { work } = fly(burn, 1, 120, true);
      expect(work.thrust).toBeGreaterThan(0);
    }
  );
});

it.each([2, -2])('accounts for a %i m/s vertical wake on the port tip alone', vertical => {
  const sim = lab('sol_drifter');
  const p = sim.getPlayer()!;
  p.quat = quatIdentity();
  p.omega = vec3();
  p._prevAlpha = 0;
  p._icingFactor = 0;
  const field = sim.flowField;
  const centre = field.sample(p.pos, 0);
  centre.velocity = vec3();
  p.flowSample = centre;
  // Trigger the wing's normal outboard queries. Prescribe a local
  // tailwind and filament on the tip with perfectly still air at CG.
  field.emitVortexSegment('lead', vec3(-4, 400, -20), vec3(-4, 400, 20), 55);
  field.sample = pos => pos.x < -4 ? {
    ...centre, velocity: vec3(0, vertical, -4), foreignWake: vec3(0, vertical),
  } : centre;
  const wrench = new BladeElementAero().computeWrench(p, field, centre, FIXED_DT, 0);
  const sample = () => forceWork(p, wrench, p.vel, wrench.forceWorld, vec3(), FIXED_DT);
  const receipt = sample();

  // Independently integrate the exposed 2.35 m² strip. With zero centre
  // alpha rate the Wagner multiplier is one. The other seven strips
  // contribute force and zero wind work.
  const chord = -p.vel.z - 4;
  const speed = Math.hypot(chord, vertical);
  const polar = evaluateAirfoilPolar(Math.atan2(vertical, chord), p._stripSeparationX![0],
    0.21, 4.85 * wrench.prandtlGlauertFactor, 0.013, 6.5);
  const scale = 0.5 * centre.density * speed * 2.35 * FIXED_DT / p.mass;
  const horizontal = -4 * (chord * polar.cd - vertical * polar.cl) * scale;
  const wake = vertical * (chord * polar.cl + vertical * polar.cd) * scale;
  expect(receipt.horizontalWind).toBeCloseTo(horizontal, 11);
  expect(receipt.wakeWork).toBeCloseTo(wake, 11);
  expect(receipt.wind).toBeCloseTo(horizontal + wake, 11);
  expect(receipt.wind + receipt.aerodynamics).toBeCloseTo(
    vDot(wrench.forceWorld, p.vel) * FIXED_DT / p.mass, 11);
  blendWaterWrench(p, wrench, vec3(), 0.25, -9.81);
  expect(sample().wind).toBeCloseTo(receipt.wind * 0.75, 11);
  vectorInSpace(p, wrench, 1, 9.81);
  expect(sample().wind).toBe(0);
  expect(sample().wakeWork).toBe(0);
});
