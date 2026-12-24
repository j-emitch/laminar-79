import { expect, it } from 'vitest';
import { FlowField } from '../src/sim/flowField';
import { vec3 } from '../src/sim/math';
import { thinAtmosphere } from '../src/sim/passage';
import { FluidSimEngine } from '../src/sim/engine';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { region } from '../src/campaign/expedition';

it('resolves both filaments, rejecting old self wake, sculpted rings and vacuum', () => {
  const field = new FlowField();
  for (const sign of [-1, 1]) {
    field.emitVortexSegment('lead', vec3(4 * sign, 0, -20), vec3(4 * sign, 0, 20), sign * 60);
  }
  const port = field.sample(vec3(-8), 0, 'trail');
  const starboard = field.sample(vec3(8), 0, 'trail');
  const centre = field.sample(vec3(), 0, 'trail');
  expect(port.foreignWake!.y).toBeGreaterThan(1);
  expect(port.foreignWake).toEqual(starboard.foreignWake);
  expect(centre.foreignWake!.y).toBeLessThan(0);
  expect(centre.foreignWake).toEqual(centre.velocity);
  for (const seg of field.segments) seg.age = 2;
  field.spawnSculptedRing('trail', vec3(), vec3(0, 1), 10, 90);
  const self = field.sample(vec3(), 2, 'lead');
  expect(self.foreignWake).toBeUndefined();
  expect(self.velocity.y).not.toBe(0);
  thinAtmosphere(starboard, 1);
  expect(starboard.foreignWake!.y).toBe(0);
});

it('measures the signed share of fluid work and catches an idle lateral drive', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, thermals: [], shearLayers: [],
    spawns: [{ id: 'p', name: 'Pilot', isPlayer: true, tier: 'stardust', autoTrim: true,
      pos: vec3(0, 400), vel: vec3(0, 0, -86),
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false } }] });
  const p = sim.getPlayer()!;
  p.controls.throttle = p.controls.throttleLever = 0;
  sim.flowField.emitVortexSegment('lead', vec3(-5, 400, -20), vec3(-5, 400, 20), 55);
  sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent', yawRight: true } });
  const receipt = p.aero.energyBudget!;
  expect(receipt.poweredImpulse).toBeGreaterThan(0);
  expect(receipt.wakeWork).toBeGreaterThan(0);
  expect(receipt.wakeWork).toBeCloseTo(receipt.wind, 8);
});
