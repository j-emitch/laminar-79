import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { FlightKeys } from '../src/sim/flightKeys';
import { FluidSimEngine } from '../src/sim/engine';
import { crosswindApproach, type GlacierJet } from '../src/sim/soaring';

/** Follow the two visible lines with actual keyboard events. The pilot
 * chooses a direction and a digit. Only the sustained bank uses a timer.
 * The interval the operator holds a key never selects its stop. */
function school(tier: 'stardust' | 'sol_drifter', jet: GlacierJet, reaction: number, stretch: number,
    error: number, inverted = false, frame = 2, skipFlare = false) {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = crosswindApproach(enc.shearLayers[0], tier, jet);
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  c.glide.jet = jet;
  p.flight!.chorus = c;
  const keys = new FlightKeys();
  const event = (code: string, down: boolean, i: number) => keys.enqueue(code, down, i * 1000 / 120);
  event('Digit0', true, 0);
  const seen = new Set<string>();
  const tape: string[] = [];
  const steer = (dir: string) => dir === 'RIGHT' ? 'KeyD' : 'KeyA';
  let peak = 0, release = Infinity, impulse = 0;
  for (let i = 0; i < 1150; i++) {
    const raw = keys.sample(i * 1000 / 120, inverted, tier);
    const signals = sim.step({ p: raw });
    chorusStep(sim, signals);
    if (p.controls.throttle === 0) impulse += p.aero.energyBudget!.poweredImpulse;
    peak = Math.max(peak, Math.abs(p.aero.gLoad));
    if (c.soaring) break;
    if ((i + 1) % frame) continue;
    const cue = c.energyCue;
    const [first, second] = cue.split(' ');
    const target = c.glide.target;
    if (target.length > 22 || c.glide.receipt.length > 26) throw new Error(target + ' / ' + c.glide.receipt);
    if (seen.has(cue) || skipFlare && cue.startsWith('TAP PULL')) continue;
    if (cue.endsWith('· HOLD')) {
      seen.add(cue);
      event(steer(second), true, i + reaction);
      tape.push([i,cue,target].join(':'));
    }
    const seconds = Number(cue.match(/(0\.\d+)s/)?.[1]);
    if (first === 'ROLL' && second !== '+' && seconds <= 0.24 && release === Infinity) {
      release = i + Math.round(seconds * 120) + error;
      event(steer(second), false, release);
      tape.push([i,cue,target,release].join(':'));
    }
    const stop = target.match(/^\[([4-9])\]/)?.[1];
    if (!stop || first === 'TRK' && seen.has('TRK')) continue;
    seen.add(cue);
    if (first === 'TRK') seen.add('TRK');
    tape.push([i,cue,target].join(':'));
    const press = (key: string) => {
      event(key, true, i + reaction);
      event(key, false, i + reaction + stretch);
    };
    press('Digit' + stop);
    if (cue.includes('PULL')) press(inverted ? 'KeyW' : 'KeyS');
    if (first === 'TAP' && second !== 'PULL' || first === 'TRK') press(steer(second));
    if (first === 'LEFT' || first === 'RIGHT') press(steer(first));
  }
  return { c, peak, tape, impulse };
}

it.each([
  ['sol_drifter', 'east', 30, -3, 5], ['sol_drifter', 'west', 30, 3, 25],
  ['sol_drifter', 'light', 36, 0, 17], ['stardust', 'east', 30, 3, 21],
  ['stardust', 'west', 24, -3, 9], ['stardust', 'light', 30, 0, 4],
] as const)('meters %s in the %s jet with a %i tick response, %i roll error and %i tick press',
  (tier, jet, lag, error, duration) => {
    const { c, peak, tape, impulse } = school(tier, jet, lag, duration, error, jet === 'west');
    expect(c.soaring, tape.join(' / ') + c.energyCue).toBe(true);
    expect(peak).toBeLessThan(8.2);
    expect(impulse).toBe(0);
    expect(c.glide.horizontalWind + c.glide.drag).toBeGreaterThan(100);
    expect(tape.some(row => row.includes('ROLL ' + (jet === 'west' ? 'LEFT' : 'RIGHT') + ' · HOLD:BANK'))).toBe(true);
    expect(c.glide.receipt).toMatch(/^H\+\d+ V[+-]?\d+ D-\d+ J\/kg$/);
  }
);

it('a missed flare stays a miss with the work split still visible', () => {
  const { c } = school('stardust', 'east', 30, 18, 0, false, 2, true);
  expect(c.soaring).toBe(false);
  expect(c.glide.receipt).toContain('D-');
  expect(c.glide.receipt).toContain('H+' + Math.round(c.glide.horizontalWind));
});
