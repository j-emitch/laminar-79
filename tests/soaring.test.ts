import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { kinetic } from '../src/sim/flightEnergy';
import { bodyAxes, vLen } from '../src/sim/math';
import { soarApproach } from '../src/sim/soaring';
import type { CraftTierId } from '../src/sim/types';

function fly(tier: CraftTierId, x: number, pull: number, pause: number, push: number,
    variation?: 'boost' | 'calm' | 'passive', crestShift = 0) {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = soarApproach(enc.shearLayers[0], tier);
  weather.shearLayers[0].billows.crestZ += crestShift;
  if (variation === 'calm') weather.shearLayers[0].billows.peak = 0;
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: { ...weather.playerSpawnPos, x }, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  p.flight!.chorus = c;
  const keys = createEmptyRawKeys();
  const disc = tier === 'velvet_saucer';
  const first = disc ? 400 : 410;
  const dive = first + pull + pause;
  const heading = () => {
    const f = bodyAxes(p.quat).forward;
    return Math.atan2(f.x, -f.z);
  };
  let start = 0, altitude = 0, course = 0, crossings = 0, assist = 0, impulse = 0;
  let idle = false, firstPush = Infinity, firstPull = Infinity;
  for (let i = 0; i < 1000; i++) {
    const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleCut: i === 0,
      pitchUp: variation !== 'passive' && (i >= first && i < first + pull ||
        disc && (i >= 170 && i < 324 || i >= 604 && i < 702)),
      pitchDown: i >= dive && i < dive + push && variation !== 'passive',
      boost: variation === 'boost' && i === 580 } });
    chorusStep(sim, signals);
    if (c.energyCue.includes('PULL')) firstPull = Math.min(firstPull, i);
    if (c.energyCue.includes('PUSH')) firstPush = Math.min(firstPush, i);
    const b = p.aero.energyBudget!;
    if (idle) {
      if ((p.pos.y < 245) !== (p.prevPos.y < 245)) crossings++;
      assist += Math.abs(b.thrust) + Math.abs(b.constraints) + Math.abs(b.moonAssist) + Math.abs(b.oberthAssist);
      impulse += b.poweredImpulse;
    } else if (p.controls.throttle === 0) {
      idle = true;
      start = kinetic(p.vel);
      altitude = p.pos.y;
      course = heading();
    }
    if (c.soaring) break;
  }
  return { c, pullLead: (disc ? 170 : first) - firstPull, pushLead: dive - firstPush, impulse, assist, crossings, gain: kinetic(p.vel) - start,
    dh: p.pos.y - altitude, turn: heading() - course, speed: vLen(p.vel) };
}

it.each([
  ['sol_drifter', 0, 35, 200, 42],
  ['sol_drifter', 18, 35, 200, 41],
  ['stardust', 0, 11, 188, 20],
  ['velvet_saucer', 0, 51, 89, 64],
] as const)('%s harvests two crossings from x = %i m with no propulsion', (tier, x, pull, pause, push) => {
  const { c, pullLead, pushLead, impulse, assist, crossings, gain, dh, turn } = fly(tier, x, pull, pause, push);
  expect(c.soaring).toBe(true);
  expect(pullLead).toBeGreaterThan(27);
  expect(pushLead).toBeGreaterThan(27);
  expect(impulse).toBe(0);
  expect(assist).toBe(0);
  expect(crossings).toBe(2);
  expect(Math.abs(turn)).toBeLessThan(0.03);
  expect(Math.abs(dh)).toBeLessThan(1.5);
  expect(c.glide.drag).toBeLessThan(0);
  expect(c.glide.wind).toBeGreaterThan(-c.glide.drag);
  expect(c.netWork).toBeGreaterThan(80);
  expect(gain).toBeGreaterThan(80);
  expect(gain - c.glide.gravity).toBeCloseTo(c.netWork, 7);
  expect(JSON.stringify(c)).not.toContain('aircraft');
});

it.each(['boost', 'calm', 'passive'] as const)('rejects %s on the same approach', variation => {
  const result = fly('sol_drifter', 0, 35, 200, 42, variation);
  expect(result.c.soaring).toBe(false);
  if (variation === 'calm') expect(result.gain).toBeLessThan(0);
  if (variation === 'passive') expect(result.c.energyCue).toContain('RETRY');
  if (variation === 'boost') expect(result.impulse).toBeGreaterThan(0);
});

it('leads the first pull by ground speed as the crest moves along the approach', () => {
  const early = fly('sol_drifter', 0, 35, 200, 42, 'passive', 15);
  const late = fly('sol_drifter', 0, 35, 200, 42, 'passive', -15);
  expect(early.pullLead - late.pullLead).toBeGreaterThan(50);
  expect(early.pullLead - late.pullLead).toBeLessThan(70);
});
