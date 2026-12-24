import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { ridgeApproach } from '../src/sim/liftChain';

function launch() {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = ridgeApproach(enc.shearLayers[0], enc.thermals);
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'ridge';
  p.flight!.chorus = c;
  const keys = createEmptyRawKeys();
  return { sim, c, p, keys };
}

it.each(['bank', 'drift', 'thrust'] as const)('distinguishes slope lift and two thermals · %s', variation => {
  const { sim, c, p, keys } = launch();
  let impulse = 0, wind = 0, drag = 0;
  const bank = variation !== 'drift';
  for (let i = 0; i < 2190; i++) {
    const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleCut: i === 0,
      rollLeft: bank && i >= 880 && i < 1004, pitchUp: bank && i >= 950 && i < 990,
      rollRight: bank && i >= 1090 && i < 1150,
      boost: variation === 'thrust' && i === 1540,
    } });
    chorusStep(sim, signals);
    const b = p.aero.energyBudget!;
    if (p.controls.throttle === 0) {
      impulse += b.poweredImpulse;
      wind += b.wind;
      drag += b.aerodynamics;
    }
    if (i === 810) {
      expect([...c.glide.chain.earned]).toEqual(['ridge']);
      expect(c.netWork).toBeGreaterThan(100);
    }
  }
  expect(c.soaring).toBe(false);
  if (variation === 'bank') {
    expect([...c.glide.chain.earned]).toEqual(['ridge', 'th_2', 'observatory']);
    expect(c.energyCue).toContain('CHAIN ×3');
    expect(c.netWork).toBeGreaterThan(200);
    expect(c.netWork).toBeCloseTo(wind + drag, 7);
    expect(impulse).toBe(0);
  } else if (variation === 'drift') {
    expect([...c.glide.chain.earned]).toEqual(['ridge', 'th_2']);
    expect(c.energyCue).toBe('RETRY · BANK L SOONER');
  } else {
    expect(c.glide.chain.earned.has('ridge')).toBe(false);
    expect(impulse).toBeGreaterThan(0);
  }
});

// Sample the visible call at 30 Hz. Move the first response a full second
// later to verify the turn out of the bank follows the new trajectory.
it.each([[24, 0], [42, 0], [30, 120]])('guides a ridge turn with %i ticks of lag and %i extra on entry',
  (lag, late) => {
    const { sim, c, p, keys } = launch();
    const seen = new Set<string>();
    const tape: { key: string; start: number; end: number }[] = [];
    let impulse = 0;
    for (let i = 0; i < 2190; i++) {
      const held = (key: string) => tape.some(stroke =>
        stroke.key === key && i >= stroke.start && i < stroke.end);
      const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleCut: i === 0,
        rollLeft: held('LEFT'), rollRight: held('RIGHT'), pitchUp: held('PULL'),
      } });
      chorusStep(sim, signals);
      if (p.controls.throttle === 0) impulse += p.aero.energyBudget!.poweredImpulse;
      if ((i + 1) % 4) continue;
      const cue = p.flight!.cue;
      const stroke = cue.match(/(LEFT|RIGHT|PULL) (\d\.\d+)s/);
      if (!stroke || seen.has(cue)) continue;
      seen.add(cue);
      const start = i + lag + (tape.length ? 0 : late);
      tape.push({ key: stroke[1], start, end: start + Math.round(Number(stroke[2]) * 120) });
    }
    expect(tape.map(stroke => stroke.key)).toEqual(['LEFT', 'PULL', 'RIGHT']);
    expect(tape[2].start).toBeGreaterThan(1050 + late);
    expect(c.energyCue).toContain('CHAIN ×3');
    expect(c.netWork).toBeGreaterThan(300);
    expect(impulse).toBe(0);
  }
);
