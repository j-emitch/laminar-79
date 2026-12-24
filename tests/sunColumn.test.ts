import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { kinetic } from '../src/sim/flightEnergy';
import { sunApproach } from '../src/sim/sunColumn';
import type { CraftTierId } from '../src/sim/types';

type Change = 'no plume' | 'hands off' | 'boost' | 'late' | 'brief push' | 'missed step';

function fly(tier: CraftTierId, change?: Change) {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  if (change === 'no plume') enc.thermals = enc.thermals.map(t => t.id === 'th_5' ? { ...t, peakUpdraft: 0 } : t);
  const { playerSpawnPos: pos, playerSpawnVel: vel } = sunApproach();
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true, pos, vel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'grand_harmonic');
  c.glide.exercise = 'column';
  p.flight!.chorus = c;
  const keys = createEmptyRawKeys();
  let altitude = 0, speed = 0, peak = 0, altitudeGain = 0, retain = 0, start = 0, gravity = 0, assist = 0;
  let idle = false, push = Infinity, pull = Infinity;
  const fast = tier === 'stardust';
  const begin = fast ? 360 : 196;
  const end = fast ? 378 : 376;
  const coast = fast ? 550 : change === 'late' ? 650 : 600;
  for (let i = 0; i < 1130; i++) {
    const before = kinetic(p.vel);
    const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleCut: i === 0,
      pitchUp: tier !== 'sol_drifter' && i >= begin && i < end,
      pitchDown: tier !== 'velvet_saucer' && change !== 'hands off' &&
        i >= coast && i < coast + (fast ? 20 : change === 'brief push' ? 40 : 80),
      boost: change === 'boost' && i === 560,
    } });
    if (change !== 'missed step' || i !== 555) chorusStep(sim, signals);
    if (c.energyCue.includes('PUSH')) push = Math.min(push, i);
    if (c.energyCue.includes('PULL')) pull = Math.min(pull, i);
    if (p.controls.throttle === 0) {
      const b = p.aero.energyBudget!;
      if (!idle) {
        idle = true;
        altitude = p.pos.y;
        speed = Math.hypot(p.vel.x, p.vel.z);
        start = before;
      }
      gravity += b.gravity;
      assist += b.poweredImpulse + Math.abs(b.constraints) + Math.abs(b.moonAssist) + Math.abs(b.oberthAssist);
      peak = Math.max(peak, p.flowSample.thermalUpdraft);
      altitudeGain = p.pos.y - altitude;
      retain = Math.hypot(p.vel.x, p.vel.z) / speed;
    }
    if (c.glide.column.earned) break;
  }
  expect(c.pilotCue).toBe('');
  return { earned: c.glide.column.earned, soaring: c.soaring, cue: c.energyCue, net: c.netWork,
    vertical: c.glide.column.vertical, measured: kinetic(p.vel) - start - gravity, peak, assist, altitudeGain, retain,
    sink: p.vel.y, pushLead: coast - push, pullLead: begin - pull };
}

it.each([
  ['sol_drifter', undefined], ['sol_drifter', 'late'], ['velvet_saucer', undefined], ['stardust', undefined],
] as const)('leaves the natural Sahara column with height and momentum · %s · %s', (tier, change) => {
  const r = fly(tier, change);
  expect(r.earned, JSON.stringify(r)).toBe(true);
  expect(r.soaring).toBe(false);
  expect(r.cue).toContain('COLUMN +');
  expect(r.altitudeGain).toBeGreaterThan(55);
  expect(r.retain).toBeGreaterThan(0.75);
  expect(r.peak).toBeGreaterThan(20);
  expect(r.assist).toBe(0);
  expect(r.vertical).toBeGreaterThan(230);
  expect(r.net).toBeCloseTo(r.measured, 6);
  expect(r.net).toBeGreaterThan(100);
  expect(Math.abs(r.sink)).toBeLessThan(4);
  if (tier !== 'velvet_saucer') expect(r.pushLead).toBeGreaterThan(25);
  if (tier !== 'sol_drifter') expect(r.pullLead).toBeGreaterThan(25);
});

it.each(['hands off', 'brief push', 'boost', 'missed step', 'no plume'] as const)(
  'withholds the level exit · %s', change => {
    const r = fly('sol_drifter', change);
    expect(r.earned).toBe(false);
    if (change === 'boost') expect(r.assist).toBeGreaterThan(0);
    if (change === 'no plume') expect(r.peak).toBeLessThan(3);
  }
);
