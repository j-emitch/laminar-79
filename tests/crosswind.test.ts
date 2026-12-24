import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { kinetic } from '../src/sim/flightEnergy';
import { bodyAxes, vLen } from '../src/sim/math';
import { crosswindApproach } from '../src/sim/soaring';

const lines = {
  sol_drifter: { pull: [[340,397],[500,603],[822,866]], right: [[432,766],[936,963]], left: [[824,867]], end: 1090 },
  stardust: { pull: [[340,351],[520,588],[725,740]], right: [[422,621],[754,777]], left: [], end: 960 },
};
// A second, earlier Stardust pass with a hand-flown 100 ms flare.
// Reproduce the physical durations instead of polling the keyboard at
// non-game rates, with no vertical wind to help at any sample.
const knifeEdge = {
  pull: [[311,322], [492,552], [713,725]], right: [[391,593], [739,758]], left: [], end: 900,
};
// With no load warning, pull before knife-edge while the jet can still
// do more work. Matches the light-jet cam calls at 30 Hz, 250 ms lag.
const light = {
  pull: [[313,324], [485,545], [693,709]], right: [[393,596], [765,788]], left: [], end: 1000,
};
type Change = 'light' | 'knife-edge' | 'no vertical' | 'no horizontal' | 'flat' | 'boost' | 'no bank' | 'mirror' | 'passive' | 'late'
  | 'roll long' | 'correct' | 'yaw held' | 'roll held' | 'pitch held' | 'timeout' | 'restart' | 'gap';

function fly(tier: keyof typeof lines, change?: Change, hz = 120, coast = false) {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  const weather = crosswindApproach(enc.shearLayers[0], tier, change === 'light' ? 'light' : 'east');
  const jet = weather.shearLayers[0];
  if (change === 'flat') jet.upperWind = jet.lowerWind;
  if (change === 'mirror') jet.upperWind.x *= -1;
  sim.initWorld({ ...enc, ...weather, encounterId: enc.id, expedition: true, spawns: [{
    id: 'p', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: weather.playerSpawnPos, vel: weather.playerSpawnVel,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
  }] });
  const sample = sim.flowField.sample.bind(sim.flowField);
  sim.flowField.sample = (...args) => {
    const flow = sample(...args);
    if (change === 'no vertical' || change === 'knife-edge' || change === 'light') flow.velocity.y = 0;
    if (change === 'no horizontal') flow.velocity.x = flow.velocity.z = 0;
    return flow;
  };
  const p = sim.getPlayer()!;
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  p.flight!.chorus = c;
  const heading = () => {
    const f = bodyAxes(p.quat).forward;
    return Math.atan2(f.x, -f.z);
  };
  const line = change === 'light' ? light : change === 'knife-edge' ? knifeEdge : lines[tier];
  const cues = new Set<string>();
  const extended = change === 'roll long' || change === 'correct';
  const end = change === 'late' || change === 'roll long' ? 1140 : change === 'timeout' ? 1260 : line.end;
  const keys = createEmptyRawKeys();
  let altitude = 0, course = 0, speed = 0, start = 0, peak = 0, maxTurn = 0, risk = 0, crossings = 0;
  let idle = false, cost = 0, horizontal = 0, vertical = 0, gravity = 0, prop = 0, assist = 0;
  let quiet = 0;
  for (let i = 0; i < end; i += 120 / hz) {
    const t = change === 'late' ? i - 12 : i;
    const held = (inputs: number[][]) => change !== 'passive' && inputs.some(([a,b]) => t >= a && t < b);
    const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleCut: i === 0,
      pitchUp: held(line.pull) || change === 'pitch held' && i >= 990,
      boost: change === 'boost' && i === 580 || change === 'restart' && i === 1030,
      rollRight: change !== 'no bank' && held(change === 'mirror' ? line.left : line.right) ||
        extended && i >= 621 && i < 627 || change === 'roll held' && i >= 990,
      rollLeft: change !== 'no bank' && held(change === 'mirror' ? line.right : line.left) ||
        change === 'correct' && i >= 792 && i < 810,
      yawRight: change === 'yaw held' && i >= 990,
    } }, 1 / hz);
    if (change === 'gap' && i === 997) c.glide.interrupt();
    const complete = c.soaring;
    chorusStep(sim, signals);
    if (!complete) {
      // The rounded bank readout can say HOLD one sample before the
      // physical wing and angular rate have both settled.
      const { right, up } = bodyAxes(p.quat);
      const stable = Math.abs(right.y) < 0.25 && up.y > 0.9 && vLen(p.omega) < 0.6;
      quiet = stable && (c.soaring || c.energyCue.startsWith('HOLD STEADY')) ? quiet + 1 / hz : 0;
    }
    if (i > 790 && tier === 'stardust') cues.add(c.energyCue);
    if (extended && i === 760) {
      expect(c.energyCue).toContain('TRK LEFT');
      expect(c.energyCue).toContain('0.15s');
    }
    if (change === 'correct' && i === 805) expect(c.energyCue).not.toContain('0.15s');
    if (change === 'roll long' && i >= 800) expect(c.energyCue).toMatch(/^TRK LEFT \d+°/);
    if (change === 'yaw held' && i === 1006) expect(c.energyCue).toContain('RELEASE RUDDER');
    const b = p.aero.energyBudget!;
    if (idle) {
      if ((p.pos.y < jet.altitude) !== (p.prevPos.y < jet.altitude)) crossings++;
      maxTurn = Math.max(maxTurn, Math.abs(Math.atan2(p.vel.x, -p.vel.z)));
      peak = Math.max(peak, Math.abs(p.aero.gLoad));
      risk = Math.max(risk, p.aero.blackoutFactor ?? 0, Number(p.aero.glocActive || p.aero.isStalled));
      prop += b.poweredImpulse;
      assist += Math.abs(b.constraints) + Math.abs(b.moonAssist) + Math.abs(b.oberthAssist) + Math.abs(b.thrust);
      horizontal += b.horizontalWind;
      vertical += b.wind - b.horizontalWind;
      cost += b.aerodynamics;
      gravity += b.gravity;
    } else if (p.controls.throttle === 0) {
      idle = true;
      start = kinetic(p.vel);
      speed = vLen(p.vel);
      altitude = p.pos.y;
      course = heading();
    }
    if (!coast && (change === 'knife-edge' || change === 'light') && c.soaring) break;
  }
  if (tier === 'stardust') expect([...cues].some(cue => cue.includes('PULL'))).toBe(false);
  return { success: c.soaring, cue: c.energyCue, flightCue: p.flight?.cue, gain: kinetic(p.vel) - start, dv: vLen(p.vel) - speed,
    dh: p.pos.y - altitude, heading: heading() - course, course: Math.atan2(p.vel.x, -p.vel.z),
    crossings, maxTurn, peak, risk, prop, assist, horizontal, vertical, gravity, cost, quiet };
}

it.each([
  ['sol_drifter', undefined], ['sol_drifter', 'no vertical'], ['sol_drifter', 'mirror'],
  ['stardust', undefined], ['stardust', 'no vertical'],
] as const)('earns both crossings using horizontal wind alone · %s · %s', (tier, change) => {
  const result = fly(tier, change);
  const { success, gain, dv, dh, heading, course, crossings, maxTurn, risk, peak,
    prop, assist, horizontal, vertical, gravity, cost } = result;
  expect(success, JSON.stringify(result)).toBe(true);
  expect([crossings, prop, assist, risk]).toEqual([2, 0, 0, 0]);
  expect(peak).toBeLessThan(8.2);
  expect(maxTurn).toBeGreaterThan(0.4);
  expect(Math.abs(dh)).toBeLessThan(1);
  expect(Math.abs(heading)).toBeLessThan(0.03);
  expect(Math.abs(course)).toBeLessThan(0.03);
  expect(dv).toBeGreaterThan(1);
  expect(cost).toBeLessThan(0);
  expect(horizontal + cost).toBeGreaterThan(65);
  if (change === 'no vertical') expect(vertical).toBe(0);
  expect(gain).toBeCloseTo(horizontal + vertical + cost + gravity, 7);
});

it.each(['no horizontal', 'flat', 'boost', 'no bank', 'passive'] as const)(
  'withholds the line · %s', change => {
    const r = fly('sol_drifter', change);
    expect(r.success).toBe(false);
    if (change === 'boost') expect(r.prop).toBeGreaterThan(0);
    if (change === 'passive') expect(r.cue).toContain('RETRY');
    if (change === 'no horizontal' || change === 'flat') expect(r.gain - r.gravity).toBeLessThan(0);
  }
);

it('allows a later roll on the same stock controls', () => {
  const r = fly('sol_drifter', 'late');
  expect(r.success).toBe(true);
  expect(r.horizontal + r.cost).toBeGreaterThan(300);
});

it('still earns energy with twice the integration frequency', () => {
  const r = fly('sol_drifter', 'no vertical', 240);
  expect(r.horizontal + r.cost, JSON.stringify(r)).toBeGreaterThan(300);
});

it.each([120, 240, 480])('requires 200 ms of steady exit at %i Hz', hz => {
  const r = fly('sol_drifter', 'no vertical', hz);
  expect(r.success).toBe(true);
  expect(r.quiet).toBeCloseTo(0.2, 8);
  expect(r.horizontal + r.cost).toBeGreaterThan(300);
});

it.each([120, 240, 480, 960])('keeps Stardust above the energy margin at %i Hz', hz => {
  const r = fly('stardust', 'knife-edge', hz);
  expect(r.success, JSON.stringify(r)).toBe(true);
  expect([r.crossings, r.prop, r.assist, r.risk, r.vertical]).toEqual([2, 0, 0, 0, 0]);
  expect(r.quiet).toBeCloseTo(0.2, 8);
  expect(Math.abs(r.dh)).toBeLessThan(2.5);
  expect(Math.abs(r.heading)).toBeLessThan(4 * Math.PI / 180);
  expect(Math.abs(r.course)).toBeLessThan(4 * Math.PI / 180);
  expect(r.gain - r.gravity).toBeCloseTo(r.horizontal + r.cost, 7);
  expect(r.horizontal + r.cost).toBeGreaterThan(180);
  expect(r.dv).toBeGreaterThan(2.8);
}, 20000);

it.each([120, 240, 480, 960])('preserves surplus on the gentler east jet at %i Hz', hz => {
  const r = fly('stardust', 'light', hz);
  expect(r.success, JSON.stringify(r)).toBe(true);
  expect([r.crossings, r.prop, r.assist, r.risk, r.vertical]).toEqual([2, 0, 0, 0, 0]);
  expect(r.peak).toBeLessThan(7.5);
  expect(Math.abs(r.dh)).toBeLessThan(2);
  expect(Math.abs(r.heading)).toBeLessThan(3 * Math.PI / 180);
  expect(Math.abs(r.course)).toBeLessThan(2 * Math.PI / 180);
  expect(r.gain - r.gravity).toBeCloseTo(r.horizontal + r.cost, 7);
  expect(r.horizontal + r.cost).toBeGreaterThan(300);
  expect(r.dv).toBeGreaterThan(4.5);
}, 20000);

it('converges at a common elapsed time after qualifying in the light jet', () => {
  // Keep integrating to 1000/120 s. Comparing the award receipts alone
  // also charges the slower exits for extra time spent coasting in drag.
  const work = [120, 240, 480, 960].map(hz => {
    const r = fly('stardust', 'light', hz, true);
    expect(r.success).toBe(true);
    expect([r.crossings, r.prop, r.assist, r.vertical]).toEqual([2, 0, 0, 0]);
    expect(r.gain - r.gravity).toBeCloseTo(r.horizontal + r.cost, 7);
    return r.horizontal + r.cost;
  });
  expect(Math.min(...work)).toBeGreaterThan(280);
  const deltas = work.slice(1).map((net, i) => Math.abs(net - work[i]));
  expect(deltas[0]).toBeLessThan(32);
  expect(deltas[1]).toBeLessThan(0.6 * deltas[0]);
  expect(deltas[2]).toBeLessThan(0.6 * deltas[1]);
}, 30000);

it('indicates a starboard drift through the missed exit and accepts an early left correction', () => {
  const miss = fly('stardust', 'roll long');
  expect(miss.success).toBe(false);
  expect(miss.course).toBeGreaterThan(0.14);
  expect(fly('stardust', 'correct').success).toBe(true);
});

it.each(['yaw held', 'roll held', 'pitch held'] as const)('requires release through the full quiet interval · %s', change => {
  expect(fly('sol_drifter', change).success).toBe(false);
});

it.each(['timeout', 'restart'] as const)('clears both displays after success · %s', change => {
  const result = fly('sol_drifter', change);
  expect(result.success).toBe(true);
  expect(result.cue).toBe('');
  expect(result.flightCue).not.toContain('SHEAR +');
});

it('does not stitch the final quiet interval across a discarded frame gap', () => {
  expect(fly('sol_drifter', 'gap').success).toBe(false);
});
