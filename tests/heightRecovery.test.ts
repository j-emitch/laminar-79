import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { FlightKeys } from '../src/sim/flightKeys';
import { FluidSimEngine } from '../src/sim/engine';
import { crosswindApproach } from '../src/sim/soaring';

const lines = {
  short: [[312, 11], [393, 199], [490, 64], [708, 9], [762, 21]],
  long: [[312, 10], [404, 199], [498, 67], [696, 18], [748, 22]],
};

/** Same gust crossing, same five pilot inputs. Only the sixth pressure,
 * in response to a visible height correction, can change the outcome. */
function fly(line: keyof typeof lines, react: boolean, inverted: boolean, measuredHold = 0, lag = 30) {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = crosswindApproach(enc.shearLayers[0], 'stardust');
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier: 'stardust', autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  p.flight!.chorus = c;
  const keys = new FlightKeys();
  const press = (code: string, tick: number, duration: number) => {
    keys.enqueue(code, true, tick * 1000 / 120);
    keys.enqueue(code, false, (tick + duration) * 1000 / 120);
  };
  const pull = inverted ? 'KeyW' : 'KeyS';
  const push = inverted ? 'KeyS' : 'KeyW';
  press('Digit0', 0, 1);
  lines[line].forEach(([tick, duration], index) => press(index === 1 || index === 4 ? 'KeyD' : pull, tick, duration));
  let call = '', response = Infinity, impulse = 0, cues = 0;
  for (let i = 0; i < 1150; i++) {
    const raw = keys.sample(i * 1000 / 120, inverted, false, 'stardust');
    const signals = sim.step({ p: raw });
    chorusStep(sim, signals);
    if (p.controls.throttle === 0) impulse += p.aero.energyBudget!.poweredImpulse;
    if (c.soaring) break;
    if (i % 2 === 0 || !p.flight!.cue.startsWith('O + ')) continue;
    cues++;
    expect(c.glide.target).toMatch(/^H.*M V/);
    if (!call) {
      call = p.flight!.cue;
      response = i + lag;
      if (react) {
        const duration = Math.round(120 * Number(call.match(/(0\.\d+)s/)?.[1]));
        const stop = call.match(/\[([456])\]$/)?.[1];
        if (measuredHold) {
          expect(stop).toBeDefined();
          press('Digit' + stop, response, measuredHold);
        }
        press('KeyO', response, measuredHold || duration);
        press(call.includes('PULL') ? pull : push, response, measuredHold || duration);
      }
    }
    expect(p.flight!.cue).toBe(call);
    expect(i).toBeLessThan(response + (react ? 6 : 26));
  }
  return { call, cues, c, impulse };
}

it.each(['short', 'long'] as const)('recovers a %s flare by hand with a single light pressure', line => {
  const miss = fly(line, false, false);
  expect(miss.call).toContain(line === 'short' ? 'O + PULL' : 'O + PUSH');
  expect(miss.cues).toBeGreaterThan(15);
  expect(miss.c.soaring).toBe(false);
  const correction = fly(line, true, line === 'long');
  expect(correction.call).toBe(miss.call);
  expect(correction.c.soaring, correction.c.energyCue).toBe(true);
  expect(correction.c.glide.horizontalWind + correction.c.glide.drag).toBeGreaterThan(90);
  expect(correction.impulse).toBe(0);
});

it.each([
  ['short', 27, 3], ['short', 33, 41],
  ['long', 27, 32], ['long', 33, 6],
] as const)('meters a %s flare correction with %i tick response and %i tick hold', (line, lag, duration) => {
  const { call, c, impulse } = fly(line, true, line === 'short', duration, lag);
  expect(call).toContain(line === 'short' ? '[6]' : '[5]');
  expect(c.soaring, call + ' / ' + c.energyCue).toBe(true);
  expect(impulse).toBe(0);
});
